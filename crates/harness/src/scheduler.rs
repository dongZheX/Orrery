use serde::{Deserialize, Serialize};
use serde_json::Value;

/// A planned execution wave preserving original tool call indices and serial barriers.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum ToolWave {
    /// Contiguous read-only calls that can safely execute concurrently.
    Parallel(Vec<usize>),
    /// A mutating, stateful, approval-gated, or external MCP call that acts as a serial barrier.
    Serial(usize),
}

/// Returns `true` strictly for read-only tools whose concurrent execution has no side effects.
///
/// Mutating, stateful, approval-gated, browser-stateful, and all `mcp__*` tools return `false`.
pub fn is_parallel_safe_tool(name: &str, input: &Value) -> bool {
    if name.starts_with("mcp__") {
        return false;
    }

    match name {
        "workspace_list_files"
        | "workspace_read_file"
        | "workspace_search"
        | "memory_search"
        | "read_skill"
        | "skill_read"
        | "web_search"
        | "office_ppt_inspect_slide"
        | "design_get_directions"
        | "design_critique_artifact" => true,
        "computer_use" => matches!(
            input.get("action").and_then(Value::as_str),
            Some("screenshot" | "list_windows" | "inspect_ax_tree")
        ),
        _ => false,
    }
}

/// Plans tool execution waves while strictly preserving relative ordering:
/// contiguous parallel-safe calls are grouped into `ToolWave::Parallel(indices)`,
/// and each mutating or stateful call becomes a `ToolWave::Serial(index)` barrier.
pub fn plan_tool_waves(calls: &[(String, Value)]) -> Vec<ToolWave> {
    let mut waves: Vec<ToolWave> = Vec::new();
    let mut parallel_batch: Vec<usize> = Vec::new();

    for (idx, (name, input)) in calls.iter().enumerate() {
        if is_parallel_safe_tool(name, input) {
            parallel_batch.push(idx);
        } else {
            if !parallel_batch.is_empty() {
                waves.push(ToolWave::Parallel(std::mem::take(&mut parallel_batch)));
            }
            waves.push(ToolWave::Serial(idx));
        }
    }

    if !parallel_batch.is_empty() {
        waves.push(ToolWave::Parallel(parallel_batch));
    }

    waves
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parallel_safety_classification_respects_readonly_and_mutating_boundaries() {
        for safe in [
            "workspace_list_files",
            "workspace_read_file",
            "workspace_search",
            "memory_search",
            "read_skill",
            "skill_read",
            "web_search",
            "office_ppt_inspect_slide",
            "design_get_directions",
            "design_critique_artifact",
        ] {
            assert!(
                is_parallel_safe_tool(safe, &json!({})),
                "expected {safe} to be parallel-safe"
            );
        }

        // computer_use is parallel-safe ONLY for read-only inspection actions
        for action in ["screenshot", "list_windows", "inspect_ax_tree"] {
            assert!(is_parallel_safe_tool(
                "computer_use",
                &json!({"action": action})
            ));
        }
        for action in ["click", "type_text", "key_combo", "scroll", "drag"] {
            assert!(!is_parallel_safe_tool(
                "computer_use",
                &json!({"action": action})
            ));
        }
        assert!(!is_parallel_safe_tool("computer_use", &json!({})));

        // Mutating, browser-stateful, and MCP tools are strictly serial
        for serial in [
            "workspace_write_file",
            "workspace_run_command",
            "browser_open",
            "browser_click",
            "memory_save",
            "office_write_pptx",
            "mcp__github__list_issues",
            "mcp__filesystem__read_file",
        ] {
            assert!(
                !is_parallel_safe_tool(serial, &json!({})),
                "expected {serial} to require serial execution"
            );
        }
    }

    #[test]
    fn plan_tool_waves_groups_contiguous_readonly_and_preserves_serial_barriers() {
        let calls = vec![
            ("workspace_read_file".into(), json!({"path": "a.rs"})),
            ("workspace_search".into(), json!({"query": "main"})),
            ("workspace_write_file".into(), json!({"path": "a.rs"})),
            ("memory_search".into(), json!({"query": "style"})),
            ("computer_use".into(), json!({"action": "screenshot"})),
            ("computer_use".into(), json!({"action": "click", "x": 10, "y": 20})),
            ("mcp__docs__get".into(), json!({"id": "1"})),
            ("web_search".into(), json!({"query": "rust"})),
        ];

        let waves = plan_tool_waves(&calls);
        assert_eq!(
            waves,
            vec![
                ToolWave::Parallel(vec![0, 1]),
                ToolWave::Serial(2),
                ToolWave::Parallel(vec![3, 4]),
                ToolWave::Serial(5),
                ToolWave::Serial(6),
                ToolWave::Parallel(vec![7]),
            ]
        );
    }

    #[test]
    fn plan_tool_waves_handles_empty_and_all_parallel_batches() {
        assert!(plan_tool_waves(&[]).is_empty());

        let all_ro = vec![
            ("workspace_list_files".into(), json!({})),
            ("skill_read".into(), json!({"slug": "pptx"})),
            ("office_ppt_inspect_slide".into(), json!({"index": 0})),
        ];
        assert_eq!(
            plan_tool_waves(&all_ro),
            vec![ToolWave::Parallel(vec![0, 1, 2])]
        );
    }
}
