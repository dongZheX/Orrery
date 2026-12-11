use cr_core::CoreError;
use serde::{Deserialize, Serialize};
use std::io::ErrorKind;

/// Structured failure taxonomy guiding retry, compaction, and abort decisions.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ErrorClass {
    RetryableRateLimit,
    RetryableTransient,
    ContextOverflow,
    AuthOrConfig,
    Cancelled,
    Fatal,
}

impl ErrorClass {
    /// Returns `true` when this error class is safe to retry with backoff.
    pub fn is_retryable(self) -> bool {
        matches!(self, Self::RetryableRateLimit | Self::RetryableTransient)
    }
}

/// Checks whether `haystack` contains a standalone HTTP status code (not embedded in a larger number).
fn contains_status_code(haystack: &str, code: &str) -> bool {
    let bytes = haystack.as_bytes();
    let needle = code.as_bytes();
    if needle.is_empty() || bytes.len() < needle.len() {
        return false;
    }
    let mut start = 0;
    while let Some(pos) = haystack[start..].find(code) {
        let abs = start + pos;
        let left_ok = abs == 0 || !bytes[abs - 1].is_ascii_digit();
        let right_idx = abs + needle.len();
        let right_ok = right_idx == bytes.len() || !bytes[right_idx].is_ascii_digit();
        if left_ok && right_ok {
            return true;
        }
        start = abs + 1;
    }
    false
}

/// Classifies a `CoreError` into a structured `ErrorClass` for recovery routing.
pub fn classify_error(err: &CoreError) -> ErrorClass {
    let lower = err.to_string().to_lowercase();

    // 1. Explicit cancellation takes highest priority.
    if lower.contains("cancelled")
        || lower.contains("canceled")
        || lower.contains("aborted")
        || lower.contains("emergency stop")
    {
        return ErrorClass::Cancelled;
    }

    // 2. Context-window / prompt-length overflow (handled by compaction, not blind retry).
    if lower.contains("context_length_exceeded")
        || lower.contains("context length")
        || lower.contains("prompt is too long")
        || lower.contains("prompt too long")
        || lower.contains("maximum context")
        || lower.contains("max context")
        || lower.contains("too many tokens")
        || lower.contains("token limit")
        || lower.contains("context window")
        || lower.contains("input is too long")
        || lower.contains("request too large")
        || lower.contains("payload too large")
        || contains_status_code(&lower, "413")
    {
        return ErrorClass::ContextOverflow;
    }

    // 3. Auth / configuration errors (never retryable).
    if matches!(err, CoreError::Config(_))
        || contains_status_code(&lower, "401")
        || contains_status_code(&lower, "403")
        || lower.contains("invalid api key")
        || lower.contains("invalid_api_key")
        || lower.contains("api key not valid")
        || lower.contains("not configured")
        || lower.contains("missing api key")
        || lower.contains("unauthorized")
        || lower.contains("forbidden")
        || lower.contains("authentication_error")
        || lower.contains("authentication failed")
        || lower.contains("insufficient_quota")
        || lower.contains("credit balance is too low")
    {
        return ErrorClass::AuthOrConfig;
    }

    // 4. Rate limit errors (retryable with elevated base backoff).
    if contains_status_code(&lower, "429")
        || lower.contains("rate limit")
        || lower.contains("rate_limit")
        || lower.contains("ratelimit")
        || lower.contains("too many requests")
        || lower.contains("resource_exhausted")
    {
        return ErrorClass::RetryableRateLimit;
    }

    // 5. Transient server / transport errors.
    if let CoreError::Io(io_err) = err
        && matches!(
            io_err.kind(),
            ErrorKind::TimedOut
                | ErrorKind::ConnectionReset
                | ErrorKind::ConnectionAborted
                | ErrorKind::ConnectionRefused
                | ErrorKind::BrokenPipe
                | ErrorKind::Interrupted
                | ErrorKind::UnexpectedEof
                | ErrorKind::WouldBlock
        )
    {
        return ErrorClass::RetryableTransient;
    }

    if contains_status_code(&lower, "500")
        || contains_status_code(&lower, "502")
        || contains_status_code(&lower, "503")
        || contains_status_code(&lower, "504")
        || contains_status_code(&lower, "529")
        || lower.contains("overloaded")
        || lower.contains("timeout")
        || lower.contains("timed out")
        || lower.contains("connection reset")
        || lower.contains("connection refused")
        || lower.contains("connection closed")
        || lower.contains("broken pipe")
        || lower.contains("unexpected eof")
        || lower.contains(" eof")
        || lower.ends_with("eof")
        || lower.contains("temporarily unavailable")
        || lower.contains("service unavailable")
        || lower.contains("bad gateway")
        || lower.contains("gateway timeout")
        || lower.contains("internal server error")
        || lower.contains("error sending request")
        || lower.contains("error decoding response body")
        || lower.contains("stream read error")
    {
        return ErrorClass::RetryableTransient;
    }

    ErrorClass::Fatal
}

/// Exponential backoff policy with elevated base delay for rate-limited responses.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct RetryPolicy {
    pub max_attempts: usize,
    pub base_delay_ms: u64,
    pub max_delay_ms: u64,
}

impl Default for RetryPolicy {
    fn default() -> Self {
        Self {
            max_attempts: 3,
            base_delay_ms: 600,
            max_delay_ms: 8_000,
        }
    }
}

impl RetryPolicy {
    /// Computes the backoff delay in milliseconds after a failed attempt, or `None` if
    /// the error class is non-retryable or `max_attempts` has been exhausted.
    ///
    /// `attempt_zero_based` is the 0-based index of the attempt that just failed (`0` = first try).
    /// With `max_attempts = 3`, attempts `0` and `1` schedule retries (3 total attempts) and
    /// attempt `2` returns `None`.
    pub fn next_backoff_ms(&self, attempt_zero_based: usize, class: ErrorClass) -> Option<u64> {
        if !class.is_retryable() || self.max_attempts == 0 {
            return None;
        }
        if attempt_zero_based.saturating_add(1) >= self.max_attempts {
            return None;
        }
        let base = match class {
            ErrorClass::RetryableRateLimit => self.base_delay_ms.saturating_mul(2),
            ErrorClass::RetryableTransient => self.base_delay_ms,
            _ => return None,
        };
        let shift = attempt_zero_based.min(16) as u32;
        let multiplier = 1u64.checked_shl(shift).unwrap_or(u64::MAX);
        Some(base.saturating_mul(multiplier).min(self.max_delay_ms))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classify_error_maps_provider_status_and_messages() {
        assert_eq!(
            classify_error(&CoreError::Provider("HTTP 429 Too Many Requests".into())),
            ErrorClass::RetryableRateLimit
        );
        assert_eq!(
            classify_error(&CoreError::Provider("503 Service Unavailable".into())),
            ErrorClass::RetryableTransient
        );
        assert_eq!(
            classify_error(&CoreError::Provider("connection reset by peer".into())),
            ErrorClass::RetryableTransient
        );
        assert_eq!(
            classify_error(&CoreError::Provider(
                "stream read error: error decoding response body".into()
            )),
            ErrorClass::RetryableTransient
        );
        assert_eq!(
            classify_error(&CoreError::Provider(
                "This model's maximum context length is 128000 tokens (context_length_exceeded)"
                    .into()
            )),
            ErrorClass::ContextOverflow
        );
        assert_eq!(
            classify_error(&CoreError::Provider("HTTP 401 invalid_api_key".into())),
            ErrorClass::AuthOrConfig
        );
        assert_eq!(
            classify_error(&CoreError::Config("Anthropic API key is not configured".into())),
            ErrorClass::AuthOrConfig
        );
        assert_eq!(
            classify_error(&CoreError::Tool("user cancelled request".into())),
            ErrorClass::Cancelled
        );
        assert_eq!(
            classify_error(&CoreError::NotFound("session missing".into())),
            ErrorClass::Fatal
        );
        // Numeric substring inside an unrelated ID must not misfire as HTTP 401.
        assert_eq!(
            classify_error(&CoreError::Provider("request id 14019 failed mysteriously".into())),
            ErrorClass::Fatal
        );
    }

    #[test]
    fn retry_policy_backoff_math_and_exhaustion() {
        let policy = RetryPolicy::default();
        assert_eq!(policy.max_attempts, 3);
        assert_eq!(policy.base_delay_ms, 600);
        assert_eq!(policy.max_delay_ms, 8_000);

        // Transient: 600ms -> 1200ms -> exhausted
        assert_eq!(
            policy.next_backoff_ms(0, ErrorClass::RetryableTransient),
            Some(600)
        );
        assert_eq!(
            policy.next_backoff_ms(1, ErrorClass::RetryableTransient),
            Some(1_200)
        );
        assert_eq!(
            policy.next_backoff_ms(2, ErrorClass::RetryableTransient),
            None
        );

        // Rate limit gets higher base delay (2x): 1200ms -> 2400ms -> exhausted
        assert_eq!(
            policy.next_backoff_ms(0, ErrorClass::RetryableRateLimit),
            Some(1_200)
        );
        assert_eq!(
            policy.next_backoff_ms(1, ErrorClass::RetryableRateLimit),
            Some(2_400)
        );
        assert_eq!(
            policy.next_backoff_ms(2, ErrorClass::RetryableRateLimit),
            None
        );

        // Non-retryable classes always return None
        for non_retryable in [
            ErrorClass::ContextOverflow,
            ErrorClass::AuthOrConfig,
            ErrorClass::Cancelled,
            ErrorClass::Fatal,
        ] {
            assert_eq!(policy.next_backoff_ms(0, non_retryable), None);
        }

        // Clamping at max_delay_ms on deeper policies
        let deep = RetryPolicy {
            max_attempts: 8,
            base_delay_ms: 600,
            max_delay_ms: 8_000,
        };
        assert_eq!(
            deep.next_backoff_ms(5, ErrorClass::RetryableRateLimit),
            Some(8_000)
        );
    }
}
