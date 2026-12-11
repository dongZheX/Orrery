pub mod anthropic;
pub mod gemini;
pub mod openai;

use async_trait::async_trait;
use cr_core::{
    AppSettings, ContentBlock, CoreError, Message, ProviderKind, Result, TokenUsage, ToolDefinition,
};
use std::sync::OnceLock;
use std::time::Duration;
use tokio::sync::mpsc;

static STREAM_HTTP_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();

/// Returns a process-wide shared HTTP client for streaming LLM provider calls so
/// multi-step agent turns reuse HTTP/2 & TLS connection pools instead of rebuilding
/// TLS root stores and handshakes on every request.
pub(crate) fn shared_stream_http_client() -> Result<reqwest::Client> {
    if let Some(client) = STREAM_HTTP_CLIENT.get() {
        return Ok(client.clone());
    }
    let built = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(30))
        .read_timeout(Duration::from_secs(300))
        .tcp_keepalive(Duration::from_secs(30))
        .pool_max_idle_per_host(8)
        .build()
        .map_err(|e| CoreError::Provider(e.to_string()))?;
    Ok(STREAM_HTTP_CLIENT.get_or_init(|| built).clone())
}

#[derive(Debug, Clone)]
pub struct CompletionRequest {
    pub provider: ProviderKind,
    pub model: String,
    pub system_prompt: String,
    pub messages: Vec<Message>,
    pub tools: Vec<ToolDefinition>,
    pub max_tokens: u32,
    pub enable_thinking: bool,
    pub thinking_budget: u32,
}

#[derive(Debug, Clone)]
pub enum StreamChunk {
    TextDelta(String),
    ThinkingDelta(String),
    ToolCallProgress {
        id: String,
        name: String,
        bytes: usize,
        lines: usize,
        target_label: Option<String>,
        preview_tail: Option<String>,
    },
    ToolCall {
        id: String,
        name: String,
        input: serde_json::Value,
    },
    Usage(TokenUsage),
}

#[derive(Debug, Clone)]
pub struct CompletionResponse {
    pub blocks: Vec<ContentBlock>,
    pub usage: TokenUsage,
}

#[async_trait]
pub trait LlmProvider: Send + Sync {
    async fn stream_complete(
        &self,
        req: &CompletionRequest,
        tx: mpsc::UnboundedSender<StreamChunk>,
    ) -> Result<CompletionResponse>;
}

pub struct UnifiedRouter {
    settings: AppSettings,
}

impl UnifiedRouter {
    pub fn new(settings: AppSettings) -> Self {
        Self { settings }
    }

    pub async fn stream_complete(
        &self,
        req: &CompletionRequest,
        tx: mpsc::UnboundedSender<StreamChunk>,
    ) -> Result<CompletionResponse> {
        match req.provider {
            ProviderKind::Anthropic => {
                if self.settings.anthropic.api_key.trim().is_empty() {
                    return Err(CoreError::Config(
                        "Anthropic API key is not configured. Open Settings to add your API key."
                            .into(),
                    ));
                }
                let client = anthropic::AnthropicProvider::new(
                    self.settings.anthropic.api_key.clone(),
                    self.settings.anthropic.base_url.clone(),
                )?;
                client.stream_complete(req, tx).await
            }
            ProviderKind::OpenAI => {
                if self.settings.openai.api_key.trim().is_empty() {
                    return Err(CoreError::Config(
                        "OpenAI API key is not configured. Open Settings to add your API key."
                            .into(),
                    ));
                }
                let client = openai::OpenAiProvider::new(
                    self.settings.openai.api_key.clone(),
                    self.settings.openai.base_url.clone(),
                )?;
                client.stream_complete(req, tx).await
            }
            ProviderKind::Gemini => {
                if self.settings.gemini.api_key.trim().is_empty() {
                    return Err(CoreError::Config(
                        "Gemini API key is not configured. Open Settings to add your API key."
                            .into(),
                    ));
                }
                let client = gemini::GeminiProvider::new(
                    self.settings.gemini.api_key.clone(),
                    self.settings.gemini.base_url.clone(),
                )?;
                client.stream_complete(req, tx).await
            }
        }
    }
}

/// Shared SSE line buffer parser that yields complete `data:` payloads.
/// Buffers raw bytes until `\n` so multi-byte UTF-8 sequences split across
/// HTTP chunks are never corrupted.
pub(crate) struct SseParser {
    buffer: Vec<u8>,
}

impl SseParser {
    pub fn new() -> Self {
        Self { buffer: Vec::new() }
    }

    pub fn push(&mut self, bytes: &[u8]) -> Vec<String> {
        self.buffer.extend_from_slice(bytes);
        let mut events = Vec::new();
        let mut cursor = 0;
        while let Some(rel_pos) = self.buffer[cursor..].iter().position(|&b| b == b'\n') {
            let end = cursor + rel_pos;
            let line_end = if end > cursor && self.buffer[end - 1] == b'\r' {
                end - 1
            } else {
                end
            };
            if let Some(payload) = Self::extract_data_line(&self.buffer[cursor..line_end]) {
                events.push(payload);
            }
            cursor = end + 1;
        }
        if cursor > 0 {
            self.buffer.drain(..cursor);
        }
        events
    }

    /// Flush any remaining buffered line when the underlying stream reaches EOF
    /// without a trailing newline.
    pub fn finish(&mut self) -> Vec<String> {
        if self.buffer.is_empty() {
            return Vec::new();
        }
        let mut line_bytes = std::mem::take(&mut self.buffer);
        if line_bytes.last() == Some(&b'\r') {
            line_bytes.pop();
        }
        Self::extract_data_line(&line_bytes).into_iter().collect()
    }

    fn extract_data_line(line_bytes: &[u8]) -> Option<String> {
        let line = String::from_utf8_lossy(line_bytes);
        let data = line.strip_prefix("data:")?;
        let trimmed = data.trim();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        }
    }
}

/// Decode a possibly-truncated JSON string literal starting immediately after the opening `"`.
/// Returns `(decoded, closed)` where `closed` is `true` if an unescaped closing `"` was reached.
fn decode_partial_json_string_with_status(raw: &str) -> (String, bool) {
    let mut out = String::with_capacity(raw.len().min(2048));
    let mut chars = raw.chars();
    let mut closed = false;
    while let Some(c) = chars.next() {
        match c {
            '"' => {
                closed = true;
                break;
            }
            '\\' => match chars.next() {
                Some('n') => out.push('\n'),
                Some('r') => out.push('\r'),
                Some('t') => out.push('\t'),
                Some('"') => out.push('"'),
                Some('\\') => out.push('\\'),
                Some('/') => out.push('/'),
                Some('u') => {
                    let hex: String = chars.by_ref().take(4).collect();
                    if hex.len() == 4
                        && let Ok(code) = u32::from_str_radix(&hex, 16)
                        && let Some(ch) = char::from_u32(code)
                    {
                        out.push(ch);
                    }
                }
                Some(other) => out.push(other),
                None => break,
            },
            other => out.push(other),
        }
    }
    (out, closed)
}

/// Decode a possibly-truncated JSON string literal starting immediately after the opening `"`.
/// Stops at an unescaped closing `"` or at end-of-input, safely handling escape sequences.
fn decode_partial_json_string(raw: &str) -> String {
    decode_partial_json_string_with_status(raw).0
}

const TARGET_LABEL_KEYS: &[&str] = &["path", "file_path", "title", "filename"];
const CONTENT_PREVIEW_KEYS: &[&str] = &["content", "html", "svg", "code", "new_str", "markdown"];
const KEY_SCAN_OVERLAP_BYTES: usize = 32;
const TARGET_LABEL_MAX_RAW_BYTES: usize = 256;
const PREVIEW_TAIL_WINDOW_BYTES: usize = 3072;

/// Find the byte offset immediately after `"<key>"\s*:\s*"` inside `raw_args[scan_from..]`.
fn find_json_string_field_offset(
    raw_args: &str,
    scan_from: usize,
    keys: &[&str],
) -> Option<usize> {
    let start = raw_args.floor_char_boundary(scan_from.min(raw_args.len()));
    let haystack = &raw_args[start..];
    for key in keys {
        let needle = format!("\"{key}\"");
        let mut search_pos = 0;
        while let Some(rel) = haystack[search_pos..].find(&needle) {
            let key_end = search_pos + rel + needle.len();
            let after_key = &haystack[key_end..];
            let trimmed = after_key.trim_start();
            if let Some(after_colon) = trimmed.strip_prefix(':') {
                let val_start = after_colon.trim_start();
                if let Some(rest) = val_start.strip_prefix('"') {
                    let rest_offset = raw_args.len() - rest.len();
                    return Some(rest_offset);
                }
            }
            search_pos = key_end;
        }
    }
    None
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ToolProgressSnapshot {
    pub bytes: usize,
    pub lines: usize,
    pub target_label: Option<String>,
    pub preview_tail: Option<String>,
}

/// Incremental O(Δ) accumulator for streaming tool-call JSON arguments.
/// Tracks line counts incrementally across chunk boundaries and caches the
/// extracted target label and content-value offset so progress snapshots stay O(1).
#[derive(Debug)]
pub(crate) struct ToolProgressTracker {
    buf: String,
    last_emitted_bytes: usize,
    line_count: usize,
    trailing_backslash: bool,
    target_scan_cursor: usize,
    target_value_start: Option<usize>,
    target_label: Option<String>,
    target_label_complete: bool,
    content_scan_cursor: usize,
    content_value_start: Option<usize>,
}

impl Default for ToolProgressTracker {
    fn default() -> Self {
        Self::new()
    }
}

impl ToolProgressTracker {
    pub fn new() -> Self {
        Self {
            buf: String::new(),
            last_emitted_bytes: 0,
            line_count: 1,
            trailing_backslash: false,
            target_scan_cursor: 0,
            target_value_start: None,
            target_label: None,
            target_label_complete: false,
            content_scan_cursor: 0,
            content_value_start: None,
        }
    }

    pub fn push_chunk(&mut self, chunk: &str) {
        if chunk.is_empty() {
            return;
        }
        self.buf.push_str(chunk);

        let bytes = chunk.as_bytes();
        let mut i = 0;
        if self.trailing_backslash {
            self.trailing_backslash = false;
            if bytes[0] == b'n' {
                self.line_count += 1;
                i = 1;
            } else if bytes[0] == b'\\' {
                // Completed an escaped `\\` pair across the chunk boundary.
                i = 1;
            }
        }

        while i < bytes.len() {
            match bytes[i] {
                b'\n' => {
                    self.line_count += 1;
                    i += 1;
                }
                b'\\' => {
                    if i + 1 < bytes.len() {
                        match bytes[i + 1] {
                            b'n' => {
                                self.line_count += 1;
                                i += 2;
                            }
                            b'\\' => {
                                i += 2;
                            }
                            _ => {
                                i += 1;
                            }
                        }
                    } else {
                        self.trailing_backslash = true;
                        i += 1;
                    }
                }
                _ => {
                    i += 1;
                }
            }
        }
    }

    pub fn should_emit(&self, min_delta_bytes: usize) -> bool {
        self.buf.len().saturating_sub(self.last_emitted_bytes) >= min_delta_bytes
    }

    pub fn snapshot_and_mark_emitted(&mut self) -> ToolProgressSnapshot {
        self.last_emitted_bytes = self.buf.len();
        let target_label = self.resolve_target_label();
        let preview_tail = self.resolve_preview_tail();
        ToolProgressSnapshot {
            bytes: self.buf.len(),
            lines: self.line_count,
            target_label,
            preview_tail,
        }
    }

    pub fn into_raw_args(self) -> String {
        self.buf
    }

    fn resolve_target_label(&mut self) -> Option<String> {
        if self.target_label_complete {
            return self.target_label.clone();
        }
        if self.target_value_start.is_none() {
            if let Some(offset) =
                find_json_string_field_offset(&self.buf, self.target_scan_cursor, TARGET_LABEL_KEYS)
            {
                self.target_value_start = Some(offset);
            } else {
                self.target_scan_cursor = self.buf.len().saturating_sub(KEY_SCAN_OVERLAP_BYTES);
                return None;
            }
        }
        let start = self.target_value_start?;
        let rest = &self.buf[start..];
        let limit = rest.floor_char_boundary(rest.len().min(TARGET_LABEL_MAX_RAW_BYTES));
        let (decoded, closed) = decode_partial_json_string_with_status(&rest[..limit]);
        let trimmed = decoded.trim().to_string();
        self.target_label = if trimmed.is_empty() {
            None
        } else {
            Some(trimmed)
        };
        if closed || rest.len() >= TARGET_LABEL_MAX_RAW_BYTES {
            self.target_label_complete = true;
        }
        self.target_label.clone()
    }

    fn resolve_preview_tail(&mut self) -> Option<String> {
        if self.content_value_start.is_none() {
            if let Some(offset) = find_json_string_field_offset(
                &self.buf,
                self.content_scan_cursor,
                CONTENT_PREVIEW_KEYS,
            ) {
                self.content_value_start = Some(offset);
            } else {
                self.content_scan_cursor = self.buf.len().saturating_sub(KEY_SCAN_OVERLAP_BYTES);
                return None;
            }
        }
        let start = self.content_value_start?;
        let raw_val = &self.buf[start..];
        let mut tail_start = if raw_val.len() > PREVIEW_TAIL_WINDOW_BYTES {
            raw_val.ceil_char_boundary(raw_val.len() - PREVIEW_TAIL_WINDOW_BYTES)
        } else {
            0
        };
        if tail_start > 0 {
            let backslashes = raw_val.as_bytes()[..tail_start]
                .iter()
                .rev()
                .take_while(|&&b| b == b'\\')
                .count();
            if backslashes % 2 == 1 {
                tail_start -= 1;
            }
        }
        let decoded = decode_partial_json_string(&raw_val[tail_start..]);
        let lines: Vec<&str> = decoded.lines().collect();
        let take_from = lines.len().saturating_sub(14);
        let tail = lines[take_from..].join("\n");
        if tail.trim().is_empty() {
            None
        } else {
            Some(tail)
        }
    }
}

/// Extract `(target_label, preview_tail)` from a partial streaming tool-call JSON buffer
/// so the UI can show the real filename/title and live trailing code lines while writing.
#[cfg(test)]
pub(crate) fn extract_streaming_tool_preview(raw_args: &str) -> (Option<String>, Option<String>) {
    let mut tracker = ToolProgressTracker::new();
    tracker.push_chunk(raw_args);
    let snap = tracker.snapshot_and_mark_emitted();
    (snap.target_label, snap.preview_tail)
}

#[cfg(test)]
pub(crate) mod test_support {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    pub struct CapturedRequest {
        pub request_line: String,
        pub headers: String,
        pub body: String,
    }

    /// Spawn a one-shot local HTTP server that captures the incoming request and
    /// replies with the given status line and body chunks (with optional yields
    /// between chunks to exercise streaming).
    pub async fn spawn_mock_http_server(
        status: &'static str,
        content_type: &'static str,
        chunks: Vec<Vec<u8>>,
    ) -> (String, tokio::task::JoinHandle<CapturedRequest>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let handle = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut raw = Vec::new();
            let mut buf = [0u8; 4096];
            let mut header_end = None;
            let mut content_length = 0usize;

            loop {
                let n = socket.read(&mut buf).await.unwrap();
                if n == 0 {
                    break;
                }
                raw.extend_from_slice(&buf[..n]);
                if header_end.is_none()
                    && let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n")
                {
                    header_end = Some(pos + 4);
                    let hdr_str = String::from_utf8_lossy(&raw[..pos]);
                    for line in hdr_str.lines() {
                        if let Some((k, v)) = line.split_once(':')
                            && k.trim().eq_ignore_ascii_case("content-length")
                        {
                            content_length = v.trim().parse().unwrap_or(0);
                        }
                    }
                }
                if let Some(end) = header_end
                    && raw.len() >= end + content_length
                {
                    break;
                }
            }

            let end = header_end.unwrap_or(raw.len());
            let head = String::from_utf8_lossy(&raw[..end]).to_string();
            let request_line = head.lines().next().unwrap_or("").to_string();
            let body = String::from_utf8_lossy(&raw[end..]).to_string();

            let resp_head = format!(
                "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n"
            );
            socket.write_all(resp_head.as_bytes()).await.unwrap();
            for chunk in chunks {
                if chunk.is_empty() {
                    continue;
                }
                let size = format!("{:x}\r\n", chunk.len());
                socket.write_all(size.as_bytes()).await.unwrap();
                socket.write_all(&chunk).await.unwrap();
                socket.write_all(b"\r\n").await.unwrap();
                socket.flush().await.unwrap();
                tokio::task::yield_now().await;
            }
            socket.write_all(b"0\r\n\r\n").await.unwrap();
            socket.flush().await.unwrap();

            CapturedRequest {
                request_line,
                headers: head,
                body,
            }
        });
        (format!("http://127.0.0.1:{}", addr.port()), handle)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use cr_core::{ProviderConfig, Role};

    #[test]
    fn sse_parser_handles_split_utf8_crlf_and_eof_finish() {
        let mut parser = SseParser::new();
        // Multi-byte UTF-8 Chinese + emoji payload split byte-by-byte
        let wire = b": keepalive\r\nevent: delta\r\ndata: {\"text\":\"\xe4\xb8\xad\xe6\x96\x87\xf0\x9f\x9a\x80\"}\r\n\r\ndata: {\"tail\":true}";
        let mut collected = Vec::new();
        for b in wire {
            collected.extend(parser.push(&[*b]));
        }
        assert_eq!(collected.len(), 1);
        assert_eq!(collected[0], "{\"text\":\"中文🚀\"}");

        let flushed = parser.finish();
        assert_eq!(flushed, vec!["{\"tail\":true}"]);
        assert!(parser.finish().is_empty());
    }

    #[tokio::test]
    async fn unified_router_rejects_missing_api_keys() {
        let settings = AppSettings {
            anthropic: ProviderConfig::default(),
            openai: ProviderConfig::default(),
            gemini: ProviderConfig::default(),
            ..AppSettings::default()
        };
        let router = UnifiedRouter::new(settings);
        for provider in [
            ProviderKind::Anthropic,
            ProviderKind::OpenAI,
            ProviderKind::Gemini,
        ] {
            let (tx, _rx) = mpsc::unbounded_channel();
            let req = CompletionRequest {
                provider,
                model: "test-model".into(),
                system_prompt: String::new(),
                messages: vec![Message::new(
                    "s1",
                    Role::User,
                    vec![ContentBlock::Text { text: "hi".into() }],
                )],
                tools: Vec::new(),
                max_tokens: 128,
                enable_thinking: false,
                thinking_budget: 0,
            };
            let err = router.stream_complete(&req, tx).await.unwrap_err();
            assert!(matches!(err, CoreError::Config(_)), "expected Config error for {provider:?}, got {err:?}");
        }
    }

    #[tokio::test]
    async fn unified_router_dispatches_to_configured_provider() {
        let sse = b"data: {\"choices\":[{\"delta\":{\"content\":\"Routed!\"}}]}\n\ndata: [DONE]\n\n".to_vec();
        let (base_url, handle) =
            test_support::spawn_mock_http_server("200 OK", "text/event-stream", vec![sse]).await;

        let settings = AppSettings {
            openai: ProviderConfig {
                api_key: "test-key".into(),
                base_url: Some(base_url),
                custom_models: vec![],
            },
            ..AppSettings::default()
        };
        let router = UnifiedRouter::new(settings);
        let (tx, _rx) = mpsc::unbounded_channel();
        let req = CompletionRequest {
            provider: ProviderKind::OpenAI,
            model: "gpt-4.1".into(),
            system_prompt: "sys".into(),
            messages: vec![Message::new(
                "s1",
                Role::User,
                vec![ContentBlock::Text { text: "hello".into() }],
            )],
            tools: Vec::new(),
            max_tokens: 64,
            enable_thinking: false,
            thinking_budget: 0,
        };
        let resp = router.stream_complete(&req, tx).await.unwrap();
        let captured = handle.await.unwrap();
        assert!(captured.request_line.starts_with("POST /chat/completions "));
        assert!(matches!(&resp.blocks[0], ContentBlock::Text { text } if text == "Routed!"));
    }

    #[test]
    fn extract_streaming_tool_preview_decodes_partial_json_safely() {
        let partial = r#"{"path": "tlbs/part5.html", "content": "<!DOCTYPE html>\n<html>\n<body>\n  <h1>Hello \"Orrery\"</h1>\n  <p>中文内容"#;
        let (label, tail) = extract_streaming_tool_preview(partial);
        assert_eq!(label.as_deref(), Some("tlbs/part5.html"));
        let tail = tail.expect("should decode partial content");
        assert!(tail.contains("<h1>Hello \"Orrery\"</h1>"));
        assert!(tail.contains("<p>中文内容"));
    }

    #[test]
    fn tool_progress_tracker_counts_split_newlines_caches_label_and_tails_content() {
        let mut tracker = ToolProgressTracker::new();

        // Split `"path"` value and a `\n` escape across chunk boundaries, plus escaped `\\n`
        tracker.push_chunk(r#"{"path": "src/ma"#);
        let snap1 = tracker.snapshot_and_mark_emitted();
        assert_eq!(snap1.target_label.as_deref(), Some("src/ma"));
        assert!(!tracker.target_label_complete);
        assert_eq!(snap1.lines, 1);

        tracker.push_chunk(r#"in.rs", "content": "line1\"#);
        let snap2 = tracker.snapshot_and_mark_emitted();
        assert_eq!(snap2.target_label.as_deref(), Some("src/main.rs"));
        assert!(tracker.target_label_complete);
        assert!(tracker.content_value_start.is_some());
        assert_eq!(snap2.lines, 1);

        // Next chunk starts with `n`, completing the split `\n`, followed by escaped `\\n`
        // (not a newline), another `\n`, and a literal newline.
        tracker.push_chunk("nline2\\\\not_nl\\nline3\nline4");
        let snap3 = tracker.snapshot_and_mark_emitted();
        assert_eq!(snap3.lines, 4);
        assert_eq!(snap3.target_label.as_deref(), Some("src/main.rs"));

        // Verify cached target label is not overwritten even if later content mentions `"path"`
        let content_start = tracker.content_value_start;
        for i in 0..200 {
            tracker.push_chunk(&format!(
                "\\nline_{i}: {{\\\"path\\\": \\\"fake.rs\\\"}} {}",
                "x".repeat(40)
            ));
        }
        assert_eq!(tracker.content_value_start, content_start);
        assert!(tracker.should_emit(512));
        let snap4 = tracker.snapshot_and_mark_emitted();
        assert_eq!(snap4.target_label.as_deref(), Some("src/main.rs"));
        assert_eq!(snap4.lines, 204);
        let tail = snap4.preview_tail.expect("should produce bounded tail preview");
        assert!(tail.contains("line_199"));
        assert!(!tail.contains("line_0:"));
        assert!(tail.lines().count() <= 14);
        assert!(!tracker.should_emit(1));
    }

    #[test]
    fn sse_parser_handles_multi_event_batch_in_single_push() {
        let mut parser = SseParser::new();
        let batch = b"data: {\"n\":1}\r\n\r\ndata: {\"n\":2}\n\ndata: {\"n\":3}";
        let out = parser.push(batch);
        assert_eq!(out, vec!["{\"n\":1}", "{\"n\":2}"]);
        assert_eq!(parser.finish(), vec!["{\"n\":3}"]);
    }
}
