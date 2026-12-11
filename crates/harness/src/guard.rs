use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

/// Decision returned by `LoopGuard` after observing a tool execution batch.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "action", content = "reason", rename_all = "snake_case")]
pub enum GuardAction {
    Continue,
    Nudge(String),
    Abort(String),
}

/// Doom-loop and stagnation detector tracking repeated identical tool invocations
/// and consecutive tool error streaks within an agent turn.
#[derive(Debug, Clone)]
pub struct LoopGuard {
    repeat_nudge_threshold: usize,
    repeat_abort_threshold: usize,
    error_nudge_threshold: usize,
    error_abort_threshold: usize,
    last_fingerprint: Option<String>,
    last_tool_name: Option<String>,
    consecutive_repeats: usize,
    consecutive_errors: usize,
}

impl Default for LoopGuard {
    fn default() -> Self {
        Self::new()
    }
}

fn canonicalize_value(value: &Value) -> Value {
    match value {
        Value::Object(map) => {
            let sorted: BTreeMap<String, Value> = map
                .iter()
                .map(|(k, v)| (k.clone(), canonicalize_value(v)))
                .collect();
            let mut out = serde_json::Map::with_capacity(sorted.len());
            for (k, v) in sorted {
                out.insert(k, v);
            }
            Value::Object(out)
        }
        Value::Array(items) => Value::Array(items.iter().map(canonicalize_value).collect()),
        other => other.clone(),
    }
}

fn call_fingerprint(tool_name: &str, input: &Value) -> String {
    let canonical = canonicalize_value(input);
    let encoded = serde_json::to_string(&canonical).unwrap_or_default();
    format!("{tool_name}:{encoded}")
}

impl LoopGuard {
    /// Creates a `LoopGuard` with production thresholds:
    /// - Repeat identical call: nudge at 3, hard abort at 6
    /// - Consecutive tool errors: nudge at 4, hard abort at 8
    pub fn new() -> Self {
        Self {
            repeat_nudge_threshold: 3,
            repeat_abort_threshold: 6,
            error_nudge_threshold: 4,
            error_abort_threshold: 8,
            last_fingerprint: None,
            last_tool_name: None,
            consecutive_repeats: 0,
            consecutive_errors: 0,
        }
    }

    pub fn consecutive_repeats(&self) -> usize {
        self.consecutive_repeats
    }

    pub fn consecutive_errors(&self) -> usize {
        self.consecutive_errors
    }

    pub fn reset(&mut self) {
        self.last_fingerprint = None;
        self.last_tool_name = None;
        self.consecutive_repeats = 0;
        self.consecutive_errors = 0;
    }

    /// Observes a completed batch of tool calls `(tool_name, input)` and their
    /// corresponding results `(is_error, output_text)` and returns the guard action.
    pub fn observe_batch(
        &mut self,
        calls: &[(String, Value)],
        results: &[(bool, &str)],
    ) -> GuardAction {
        for (idx, (tool_name, input)) in calls.iter().enumerate() {
            let fp = call_fingerprint(tool_name, input);
            if self.last_fingerprint.as_deref() == Some(fp.as_str()) {
                self.consecutive_repeats += 1;
            } else {
                self.last_fingerprint = Some(fp);
                self.last_tool_name = Some(tool_name.clone());
                self.consecutive_repeats = 1;
            }

            if let Some((is_error, _)) = results.get(idx) {
                if *is_error {
                    self.consecutive_errors += 1;
                } else {
                    self.consecutive_errors = 0;
                }
            }
        }

        // Handle any trailing results if caller provided more results than calls.
        if results.len() > calls.len() {
            for (is_error, _) in &results[calls.len()..] {
                if *is_error {
                    self.consecutive_errors += 1;
                } else {
                    self.consecutive_errors = 0;
                }
            }
        }

        let tool_label = self.last_tool_name.as_deref().unwrap_or("tool");

        // Hard circuit-breaker checks take priority over nudges.
        if self.consecutive_repeats >= self.repeat_abort_threshold {
            return GuardAction::Abort(format!(
                "Doom-loop circuit breaker tripped: `{tool_label}` was called with identical arguments {} consecutive times.",
                self.consecutive_repeats
            ));
        }

        if self.consecutive_errors >= self.error_abort_threshold {
            return GuardAction::Abort(format!(
                "Stagnation circuit breaker tripped: {} consecutive tool calls failed.",
                self.consecutive_errors
            ));
        }

        // Soft nudge checks give the model a chance to pivot strategy.
        if self.consecutive_repeats >= self.repeat_nudge_threshold {
            return GuardAction::Nudge(format!(
                "You have called `{tool_label}` with identical arguments {} times in a row. Stop repeating the same call; change your approach, use the output you already have, or ask the user for clarification.",
                self.consecutive_repeats
            ));
        }

        if self.consecutive_errors >= self.error_nudge_threshold {
            return GuardAction::Nudge(format!(
                "The last {} consecutive tool calls returned errors. Re-evaluate your assumptions, inspect the error messages carefully, and try a different strategy.",
                self.consecutive_errors
            ));
        }

        GuardAction::Continue
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn identical_calls_with_reordered_json_keys_trigger_nudge_then_abort() {
        let mut guard = LoopGuard::new();

        // Key order differs between calls, yet canonical fingerprint matches.
        let c1 = vec![(
            "workspace_search".to_string(),
            json!({"query": "foo", "subdir": "src"}),
        )];
        let c2 = vec![(
            "workspace_search".to_string(),
            json!({"subdir": "src", "query": "foo"}),
        )];

        assert_eq!(guard.observe_batch(&c1, &[(false, "ok")]), GuardAction::Continue);
        assert_eq!(guard.observe_batch(&c2, &[(false, "ok")]), GuardAction::Continue);
        assert!(matches!(
            guard.observe_batch(&c1, &[(false, "ok")]),
            GuardAction::Nudge(msg) if msg.contains("workspace_search") && msg.contains("3 times")
        ));
        assert!(matches!(
            guard.observe_batch(&c2, &[(false, "ok")]),
            GuardAction::Nudge(_)
        ));
        assert!(matches!(
            guard.observe_batch(&c1, &[(false, "ok")]),
            GuardAction::Nudge(_)
        ));
        assert!(matches!(
            guard.observe_batch(&c2, &[(false, "ok")]),
            GuardAction::Abort(msg) if msg.contains("6 consecutive times")
        ));
    }

    #[test]
    fn consecutive_errors_trigger_nudge_at_4_abort_at_8_and_reset_on_success() {
        let mut guard = LoopGuard::new();

        for i in 1..=3 {
            let call = vec![("shell_exec".to_string(), json!({"cmd": format!("try-{i}")}))];
            assert_eq!(
                guard.observe_batch(&call, &[(true, "failed")]),
                GuardAction::Continue
            );
        }

        // 4th consecutive error -> Nudge
        let call4 = vec![("shell_exec".to_string(), json!({"cmd": "try-4"}))];
        assert!(matches!(
            guard.observe_batch(&call4, &[(true, "failed")]),
            GuardAction::Nudge(msg) if msg.contains("4 consecutive")
        ));

        // 5, 6, 7 -> Nudge
        for i in 5..=7 {
            let call = vec![("shell_exec".to_string(), json!({"cmd": format!("try-{i}")}))];
            assert!(matches!(
                guard.observe_batch(&call, &[(true, "failed")]),
                GuardAction::Nudge(_)
            ));
        }

        // 8th consecutive error -> Abort
        let call8 = vec![("shell_exec".to_string(), json!({"cmd": "try-8"}))];
        assert!(matches!(
            guard.observe_batch(&call8, &[(true, "failed")]),
            GuardAction::Abort(msg) if msg.contains("8 consecutive")
        ));

        // A single success resets the error streak
        let ok_call = vec![("workspace_list_files".to_string(), json!({}))];
        assert_eq!(
            guard.observe_batch(&ok_call, &[(false, "ok")]),
            GuardAction::Continue
        );
        assert_eq!(guard.consecutive_errors(), 0);
    }

    #[test]
    fn changing_arguments_or_resetting_clears_repeat_streak() {
        let mut guard = LoopGuard::new();
        let a = vec![("workspace_read_file".to_string(), json!({"path": "a.rs"}))];
        let b = vec![("workspace_read_file".to_string(), json!({"path": "b.rs"}))];

        assert_eq!(guard.observe_batch(&a, &[(false, "ok")]), GuardAction::Continue);
        assert_eq!(guard.observe_batch(&a, &[(false, "ok")]), GuardAction::Continue);
        assert_eq!(guard.consecutive_repeats(), 2);

        // Switching arguments breaks the streak
        assert_eq!(guard.observe_batch(&b, &[(false, "ok")]), GuardAction::Continue);
        assert_eq!(guard.consecutive_repeats(), 1);

        guard.reset();
        assert_eq!(guard.consecutive_repeats(), 0);
        assert_eq!(guard.consecutive_errors(), 0);
    }
}
