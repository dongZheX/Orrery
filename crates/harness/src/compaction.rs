use cr_core::{ContentBlock, Message, Role};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use std::ops::Range;

/// Approximate token cost of a base64-encoded image payload.
const IMAGE_TOKEN_ESTIMATE: usize = 1_600;
/// Base per-message structural framing overhead.
const MESSAGE_OVERHEAD_TOKENS: usize = 4;
/// Default number of trailing messages protected when no turn anchor is supplied.
const DEFAULT_PROTECTED_TAIL_MESSAGES: usize = 4;
/// Maximum character budget for the synthetic folded history summary.
const MAX_SUMMARY_CHARS: usize = 1_400;

/// Configuration governing zero-LLM proactive pruning and hard-ceiling exchange folding.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CompactionConfig {
    pub context_window: usize,
    pub prune_trigger_ratio: f64,
    pub hard_ceiling_ratio: f64,
    pub excerpt_edge_chars: usize,
    pub max_tool_result_chars: usize,
}

impl Default for CompactionConfig {
    fn default() -> Self {
        Self {
            context_window: 128_000,
            prune_trigger_ratio: 0.65,
            hard_ceiling_ratio: 0.85,
            excerpt_edge_chars: 600,
            max_tool_result_chars: 1_600,
        }
    }
}

/// Summary and output of running context compaction before an LLM step.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CompactionOutcome {
    pub messages: Vec<Message>,
    pub tokens_before: usize,
    pub tokens_after: usize,
    pub pruned_tool_results: usize,
    pub stripped_images: usize,
    pub folded_messages: usize,
    pub compacted: bool,
}

fn is_cjk_char(c: char) -> bool {
    matches!(
        c as u32,
        0x3000..=0x303F
            | 0x3040..=0x309F
            | 0x30A0..=0x30FF
            | 0x3400..=0x4DBF
            | 0x4E00..=0x9FFF
            | 0xAC00..=0xD7AF
            | 0xF900..=0xFAFF
            | 0xFF00..=0xFFEF
            | 0x20000..=0x2FA1F
    )
}

fn accumulate_str_chars(text: &str, cjk_chars: &mut usize, other_chars: &mut usize) {
    for ch in text.chars() {
        if is_cjk_char(ch) {
            *cjk_chars += 1;
        } else {
            *other_chars += 1;
        }
    }
}

fn count_u64_digits(n: u64) -> usize {
    if n == 0 {
        1
    } else {
        (n.ilog10() as usize) + 1
    }
}

fn accumulate_json_value_chars(
    value: &serde_json::Value,
    cjk_chars: &mut usize,
    other_chars: &mut usize,
) {
    match value {
        serde_json::Value::Null => *other_chars += 4,
        serde_json::Value::Bool(b) => *other_chars += if *b { 4 } else { 5 },
        serde_json::Value::Number(n) => {
            if let Some(u) = n.as_u64() {
                *other_chars += count_u64_digits(u);
            } else if let Some(i) = n.as_i64() {
                *other_chars += count_u64_digits(i.unsigned_abs()) + 1;
            } else {
                *other_chars += 8;
            }
        }
        serde_json::Value::String(s) => {
            *other_chars += 2;
            accumulate_str_chars(s, cjk_chars, other_chars);
        }
        serde_json::Value::Array(items) => {
            *other_chars += 2 + items.len().saturating_sub(1);
            for item in items {
                accumulate_json_value_chars(item, cjk_chars, other_chars);
            }
        }
        serde_json::Value::Object(map) => {
            *other_chars += 2 + map.len().saturating_sub(1);
            for (k, v) in map {
                *other_chars += 3;
                accumulate_str_chars(k, cjk_chars, other_chars);
                accumulate_json_value_chars(v, cjk_chars, other_chars);
            }
        }
    }
}

/// Recursively estimates the serialized character counts `(cjk_chars, other_chars)`
/// of a `serde_json::Value` directly without allocating an intermediate JSON string.
fn estimate_json_value_chars(value: &serde_json::Value) -> (usize, usize) {
    let mut cjk_chars = 0usize;
    let mut other_chars = 0usize;
    accumulate_json_value_chars(value, &mut cjk_chars, &mut other_chars);
    (cjk_chars, other_chars)
}

/// CJK-aware token estimator (~1.5 CJK chars/token, ~4 non-CJK chars/token).
pub fn estimate_text_tokens(text: &str) -> usize {
    if text.is_empty() {
        return 0;
    }
    let mut cjk_chars: usize = 0;
    let mut other_chars: usize = 0;
    accumulate_str_chars(text, &mut cjk_chars, &mut other_chars);
    let estimated = ((cjk_chars as f64) / 1.5 + (other_chars as f64) / 4.0).ceil() as usize;
    estimated.max(1)
}

fn estimate_block_tokens(block: &ContentBlock) -> usize {
    match block {
        ContentBlock::Text { text } => estimate_text_tokens(text),
        ContentBlock::Thinking { thinking, .. } => estimate_text_tokens(thinking),
        ContentBlock::RedactedThinking { data } => (data.len() / 4).max(16),
        ContentBlock::Image { data_base64, .. } => {
            if data_base64.is_some() {
                IMAGE_TOKEN_ESTIMATE
            } else {
                16
            }
        }
        ContentBlock::ToolUse { name, input, .. } => {
            let (cjk_chars, other_chars) = estimate_json_value_chars(input);
            let input_tokens = if cjk_chars == 0 && other_chars == 0 {
                0
            } else {
                (((cjk_chars as f64) / 1.5 + (other_chars as f64) / 4.0).ceil() as usize).max(1)
            };
            estimate_text_tokens(name) + input_tokens + 8
        }
        ContentBlock::ToolResult {
            name,
            content,
            image_base64,
            ..
        } => {
            let image_cost = if image_base64.is_some() {
                IMAGE_TOKEN_ESTIMATE
            } else {
                0
            };
            estimate_text_tokens(name) + estimate_text_tokens(content) + image_cost + 6
        }
    }
}

/// Estimates total prompt tokens across system prompt and all message blocks,
/// accounting for text, thinking, tool-use JSON, tool results, and base64 images.
pub fn estimate_messages_tokens(system_prompt: &str, messages: &[Message]) -> usize {
    let mut total = estimate_text_tokens(system_prompt);
    for msg in messages {
        total += MESSAGE_OVERHEAD_TOKENS;
        for block in &msg.blocks {
            total += estimate_block_tokens(block);
        }
    }
    total
}

fn has_tool_result_block(msg: &Message) -> bool {
    msg.role == Role::User
        && msg
            .blocks
            .iter()
            .any(|b| matches!(b, ContentBlock::ToolResult { .. }))
}

fn has_tool_use_block(msg: &Message) -> bool {
    msg.role == Role::Assistant
        && msg
            .blocks
            .iter()
            .any(|b| matches!(b, ContentBlock::ToolUse { .. }))
}

/// Finds the index of the latest real human user message (excluding any row that
/// contains `ToolResult` blocks, even when a `<harness_nudge>` text block is attached).
pub fn find_current_turn_start(messages: &[Message]) -> Option<usize> {
    messages.iter().rposition(|msg| {
        msg.role == Role::User && !msg.blocks.is_empty() && !has_tool_result_block(msg)
    })
}

/// Moves a candidate split boundary backward if it lands on a `ToolResult` row,
/// ensuring an Assistant `ToolUse` is never separated from its matching User `ToolResult`.
fn align_boundary_backward(messages: &[Message], mut idx: usize) -> usize {
    if idx >= messages.len() {
        return messages.len();
    }
    while idx > 0 && has_tool_result_block(&messages[idx]) {
        idx -= 1;
    }
    idx
}

fn take_first_chars(text: &str, max_chars: usize) -> &str {
    if max_chars == 0 {
        return "";
    }
    match text.char_indices().nth(max_chars) {
        Some((byte_idx, _)) => &text[..byte_idx],
        None => text,
    }
}

fn take_last_chars(text: &str, max_chars: usize) -> &str {
    if max_chars == 0 {
        return "";
    }
    let total_chars = text.chars().count();
    if total_chars <= max_chars {
        return text;
    }
    let skip = total_chars - max_chars;
    match text.char_indices().nth(skip) {
        Some((byte_idx, _)) => &text[byte_idx..],
        None => text,
    }
}

fn build_excerpt_stub(tool_name: &str, content: &str, edge_chars: usize) -> Option<String> {
    let total_chars = content.chars().count();
    let effective_edge = if edge_chars == 0 {
        0
    } else if total_chars > edge_chars.saturating_mul(2) {
        edge_chars
    } else {
        total_chars / 3
    };
    let head = take_first_chars(content, effective_edge);
    let tail = take_last_chars(content, effective_edge);
    let omitted = total_chars.saturating_sub(effective_edge.saturating_mul(2));
    if omitted == 0 {
        return None;
    }
    let line_count = content.lines().count().max(1);
    let label = if tool_name.trim().is_empty() {
        "tool"
    } else {
        tool_name.trim()
    };

    let stub = format!(
        "[pruned {label} output: {total_chars} chars, {line_count} lines; omitted {omitted} middle chars. Re-read from the source or run a narrower query if you need the omitted section.]\n--- begin excerpt ---\n{head}\n--- ... ({omitted} chars omitted) ... ---\n{tail}\n--- end excerpt ---"
    );

    if stub.chars().count() < total_chars {
        Some(stub)
    } else {
        None
    }
}

/// Partitions `messages[0..limit]` into atomic foldable units that never split an
/// Assistant `ToolUse` from its matching User `ToolResult`.
fn partition_atomic_units(messages: &[Message], limit: usize) -> Vec<Range<usize>> {
    let mut units = Vec::new();
    let mut i = 0;
    while i < limit {
        let start = i;
        if messages[i].role == Role::User && !has_tool_result_block(&messages[i]) {
            i += 1;
            if i < limit && messages[i].role == Role::Assistant {
                let had_tool_use = has_tool_use_block(&messages[i]);
                i += 1;
                while i < limit && has_tool_result_block(&messages[i]) {
                    i += 1;
                }
                if had_tool_use
                    && i < limit
                    && messages[i].role == Role::Assistant
                    && !has_tool_use_block(&messages[i])
                {
                    i += 1;
                }
            }
        } else if messages[i].role == Role::Assistant {
            i += 1;
            while i < limit && has_tool_result_block(&messages[i]) {
                i += 1;
            }
        } else {
            i += 1;
        }
        units.push(start..i);
    }
    units
}

fn truncate_inline(text: &str, max_chars: usize) -> String {
    let collapsed = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.chars().count() <= max_chars {
        collapsed
    } else {
        let prefix = take_first_chars(&collapsed, max_chars.saturating_sub(3));
        format!("{prefix}...")
    }
}

fn build_compacted_summary_message(session_id: &str, folded: &[Message]) -> Message {
    let mut user_snippets: Vec<String> = Vec::new();
    let mut assistant_snippets: Vec<String> = Vec::new();
    let mut tools_used: BTreeSet<String> = BTreeSet::new();
    let mut tool_call_count: usize = 0;

    for msg in folded {
        match msg.role {
            Role::User => {
                if !has_tool_result_block(msg) {
                    let text = msg.plain_text();
                    let trimmed = text.trim();
                    if !trimmed.is_empty()
                        && !trimmed.starts_with("<compacted_history_summary>")
                        && user_snippets.len() < 6
                    {
                        user_snippets.push(truncate_inline(trimmed, 120));
                    }
                }
            }
            Role::Assistant => {
                for block in &msg.blocks {
                    if let ContentBlock::ToolUse { name, .. } = block {
                        tool_call_count += 1;
                        if !name.is_empty() {
                            tools_used.insert(name.clone());
                        }
                    }
                }
                let text = msg.plain_text();
                let trimmed = text.trim();
                if !trimmed.is_empty() && assistant_snippets.len() < 4 {
                    assistant_snippets.push(truncate_inline(trimmed, 120));
                }
            }
            Role::System => {}
        }
    }

    let mut body = format!(
        "<compacted_history_summary>\nCompacted {} earlier messages ({} user requests, {} tool calls) to stay within context budget.",
        folded.len(),
        user_snippets.len(),
        tool_call_count
    );

    if !user_snippets.is_empty() {
        body.push_str("\nEarlier user requests:");
        for snippet in &user_snippets {
            body.push_str("\n- ");
            body.push_str(snippet);
        }
    }

    if !tools_used.is_empty() {
        body.push_str("\nTools invoked: ");
        body.push_str(&tools_used.into_iter().collect::<Vec<_>>().join(", "));
    }

    if !assistant_snippets.is_empty() {
        body.push_str("\nEarlier assistant conclusions:");
        for snippet in &assistant_snippets {
            body.push_str("\n- ");
            body.push_str(snippet);
        }
    }

    if body.chars().count() > MAX_SUMMARY_CHARS {
        let clipped = take_first_chars(&body, MAX_SUMMARY_CHARS.saturating_sub(35));
        body = format!("{clipped}\n...(truncated)");
    }
    body.push_str("\n</compacted_history_summary>");

    Message::new(session_id, Role::User, vec![ContentBlock::Text { text: body }])
}

fn assemble_with_folded_prefix(
    session_id: &str,
    folded_slice: &[Message],
    remaining_slice: &[Message],
) -> Vec<Message> {
    let summary_msg = build_compacted_summary_message(session_id, folded_slice);
    let mut combined = Vec::with_capacity(remaining_slice.len() + 2);
    combined.push(summary_msg);

    // Maintain strict User/Assistant role alternation required by Anthropic and Gemini.
    if let Some(first_remaining) = remaining_slice.first()
        && first_remaining.role == Role::User
    {
        combined.push(Message::new(
            session_id,
            Role::Assistant,
            vec![ContentBlock::Text {
                text: "Understood. Continuing from the compacted history summary.".into(),
            }],
        ));
    }

    combined.extend_from_slice(remaining_slice);
    combined
}

/// Performs deterministic, zero-LLM two-pass context compaction before an LLM step:
/// - Pass 1 strips older base64 images and prunes oversized older tool results into
///   UTF-8-safe head+tail excerpt summaries outside the protected active turn tail.
/// - Pass 2 folds oldest complete exchanges into a concise `<compacted_history_summary>`
///   message if the prompt still exceeds `hard_ceiling_ratio * context_window`, strictly
///   preserving role alternation and `ToolUse`/`ToolResult` pairing invariants.
pub fn compact_history_for_step(
    system_prompt: &str,
    messages: &[Message],
    current_turn_start_idx: Option<usize>,
    cfg: &CompactionConfig,
) -> CompactionOutcome {
    let tokens_before = estimate_messages_tokens(system_prompt, messages);
    let prune_trigger = ((cfg.context_window as f64) * cfg.prune_trigger_ratio).floor() as usize;
    let hard_ceiling = ((cfg.context_window as f64) * cfg.hard_ceiling_ratio).floor() as usize;

    if messages.is_empty() || (tokens_before <= prune_trigger && tokens_before <= hard_ceiling) {
        return CompactionOutcome {
            messages: messages.to_vec(),
            tokens_before,
            tokens_after: tokens_before,
            pruned_tool_results: 0,
            stripped_images: 0,
            folded_messages: 0,
            compacted: false,
        };
    }

    let raw_protected_start = match current_turn_start_idx {
        Some(idx) => idx.min(messages.len()),
        None => messages.len().saturating_sub(DEFAULT_PROTECTED_TAIL_MESSAGES),
    };
    let protected_start = align_boundary_backward(messages, raw_protected_start);

    let mut working = messages.to_vec();
    let mut pruned_tool_results: usize = 0;
    let mut stripped_images: usize = 0;

    // Pass 1: Protected-tail proactive prune across working[0..protected_start]
    for msg in working.iter_mut().take(protected_start) {
        for block in &mut msg.blocks {
            match block {
                ContentBlock::Image {
                    media_type,
                    data_base64,
                    ..
                } => {
                    if data_base64.is_some() {
                        let media = media_type.clone();
                        *block = ContentBlock::Text {
                            text: format!(
                                "[omitted earlier image ({media}) to preserve context budget]"
                            ),
                        };
                        stripped_images += 1;
                    }
                }
                ContentBlock::ToolResult {
                    name,
                    content,
                    image_base64,
                    image_media_type,
                    ..
                } => {
                    if image_base64.is_some() {
                        let media = image_media_type
                            .take()
                            .unwrap_or_else(|| "image".to_string());
                        *image_base64 = None;
                        let note =
                            format!("[omitted earlier tool image ({media}) to preserve context budget]");
                        if content.trim().is_empty() {
                            *content = note;
                        } else {
                            content.push('\n');
                            content.push_str(&note);
                        }
                        stripped_images += 1;
                    }

                    if content.chars().count() > cfg.max_tool_result_chars
                        && let Some(excerpt) =
                            build_excerpt_stub(name, content, cfg.excerpt_edge_chars)
                    {
                        *content = excerpt;
                        pruned_tool_results += 1;
                    }
                }
                _ => {}
            }
        }
    }

    // Pass 2: Hard-ceiling atomic exchange folding across working[0..protected_start]
    let mut folded_messages: usize = 0;
    let tokens_after_pass1 = estimate_messages_tokens(system_prompt, &working);
    if tokens_after_pass1 > hard_ceiling && protected_start > 0 {
        let session_id = working
            .first()
            .map(|m| m.session_id.clone())
            .unwrap_or_default();
        let units = partition_atomic_units(&working, protected_start);

        let mut best_candidate: Option<(Vec<Message>, usize, usize)> = None;

        for unit in units {
            let cut = unit.end;
            if cut == 0 {
                continue;
            }
            let candidate =
                assemble_with_folded_prefix(&session_id, &working[..cut], &working[cut..]);
            let candidate_tokens = estimate_messages_tokens(system_prompt, &candidate);
            best_candidate = Some((candidate, cut, candidate_tokens));
            if candidate_tokens <= hard_ceiling {
                break;
            }
        }

        if let Some((candidate, folded_count, candidate_tokens)) = best_candidate
            && candidate_tokens < tokens_after_pass1
        {
            working = candidate;
            folded_messages = folded_count;
        }
    }

    let tokens_after = estimate_messages_tokens(system_prompt, &working);
    let compacted = pruned_tool_results > 0 || stripped_images > 0 || folded_messages > 0;

    CompactionOutcome {
        messages: working,
        tokens_before,
        tokens_after,
        pruned_tool_results,
        stripped_images,
        folded_messages,
        compacted,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn user_text(text: &str) -> Message {
        Message::new("s1", Role::User, vec![ContentBlock::Text { text: text.into() }])
    }

    fn assistant_text(text: &str) -> Message {
        Message::new(
            "s1",
            Role::Assistant,
            vec![ContentBlock::Text { text: text.into() }],
        )
    }

    fn assistant_tool_use(id: &str, name: &str, input: serde_json::Value) -> Message {
        Message::new(
            "s1",
            Role::Assistant,
            vec![ContentBlock::ToolUse {
                id: id.into(),
                name: name.into(),
                input,
                thought_signature: None,
            }],
        )
    }

    fn user_tool_result(
        id: &str,
        name: &str,
        content: &str,
        image_base64: Option<&str>,
    ) -> Message {
        Message::new(
            "s1",
            Role::User,
            vec![ContentBlock::ToolResult {
                tool_use_id: id.into(),
                name: name.into(),
                content: content.into(),
                is_error: false,
                image_base64: image_base64.map(String::from),
                image_media_type: image_base64.map(|_| "image/png".to_string()),
            }],
        )
    }

    #[test]
    fn estimate_text_tokens_is_cjk_aware() {
        assert_eq!(estimate_text_tokens(""), 0);
        let ascii = "a".repeat(400);
        let cjk = "中".repeat(300);
        assert_eq!(estimate_text_tokens(&ascii), 100);
        assert_eq!(estimate_text_tokens(&cjk), 200);
        // CJK density must cost significantly more tokens per char than ASCII.
        assert!(estimate_text_tokens(&"中文测试".repeat(25)) > estimate_text_tokens(&"abcd".repeat(25)));
    }

    #[test]
    fn estimate_json_value_chars_matches_serialized_length_without_allocation() {
        let payload = json!({
            "path": "src/main.rs",
            "title": "中文标题",
            "count": 42,
            "offset": -100,
            "zero": 0,
            "enabled": true,
            "disabled": false,
            "missing": null,
            "tags": ["rust", "性能", 12.75]
        });
        let (cjk, other) = estimate_json_value_chars(&payload);
        assert_eq!(cjk, 6, "expected 6 CJK chars ('中文标题' + '性能')");
        let exact_serialized_chars = serde_json::to_string(&payload).unwrap().chars().count();
        let estimated_total = cjk + other;
        assert!(
            estimated_total.abs_diff(exact_serialized_chars) <= 8,
            "estimated={estimated_total}, exact={exact_serialized_chars}"
        );
    }

    #[test]
    fn estimate_messages_tokens_counts_images_and_blocks() {
        let msgs = vec![
            Message::new(
                "s1",
                Role::User,
                vec![
                    ContentBlock::Text {
                        text: "Inspect this screenshot".into(),
                    },
                    ContentBlock::Image {
                        media_type: "image/png".into(),
                        data_base64: Some("AAAA".repeat(50)),
                        attachment_id: None,
                    },
                ],
            ),
            assistant_tool_use("tu-1", "computer_use", json!({"action": "screenshot"})),
            user_tool_result("tu-1", "computer_use", "ok", Some("BBBB")),
        ];
        let total = estimate_messages_tokens("System prompt", &msgs);
        // Two base64 images (~3200 tokens) plus text/tool overhead.
        assert!(total >= 3_200, "expected >= 3200 tokens, got {total}");
    }

    #[test]
    fn find_current_turn_start_skips_tool_result_only_user_rows() {
        let msgs = vec![
            user_text("Turn 1"),
            assistant_tool_use("t1", "workspace_read_file", json!({"path": "a.rs"})),
            user_tool_result("t1", "workspace_read_file", "contents", None),
            assistant_text("Done turn 1"),
            user_text("Turn 2"),
            assistant_tool_use("t2", "workspace_search", json!({"query": "foo"})),
            user_tool_result("t2", "workspace_search", "hit 1", None),
        ];
        assert_eq!(find_current_turn_start(&msgs), Some(4));
    }

    #[test]
    fn pass1_prunes_old_images_and_utf8_cjk_tool_results_while_protecting_active_turn() {
        // Multi-byte UTF-8 (Chinese + emoji) oversized old tool result AND oversized active-turn result.
        let huge_old = (0..180)
            .map(|i| format!("第{i}行：这是需要保留首尾摘要的中文日志条目 🚀"))
            .collect::<Vec<_>>()
            .join("\n");
        let huge_active = (0..180)
            .map(|i| format!("active line {i} must stay untouched"))
            .collect::<Vec<_>>()
            .join("\n");

        let msgs = vec![
            Message::new(
                "s1",
                Role::User,
                vec![
                    ContentBlock::Text {
                        text: "Old question".into(),
                    },
                    ContentBlock::Image {
                        media_type: "image/png".into(),
                        data_base64: Some("OLD_IMG_DATA".into()),
                        attachment_id: None,
                    },
                ],
            ),
            assistant_tool_use("t1", "workspace_read_file", json!({"path": "log.txt"})),
            user_tool_result("t1", "workspace_read_file", &huge_old, Some("TOOL_IMG")),
            assistant_text("Analyzed old log"),
            // Active turn starts at index 4
            user_text("Now read current file"),
            assistant_tool_use("t2", "workspace_read_file", json!({"path": "active.rs"})),
            user_tool_result("t2", "workspace_read_file", &huge_active, Some("ACTIVE_IMG")),
        ];

        let cfg = CompactionConfig {
            context_window: 5_000,
            prune_trigger_ratio: 0.40,
            hard_ceiling_ratio: 0.99,
            excerpt_edge_chars: 150,
            max_tool_result_chars: 500,
        };

        let turn_start = find_current_turn_start(&msgs);
        assert_eq!(turn_start, Some(4));

        let out = compact_history_for_step("sys", &msgs, turn_start, &cfg);
        assert!(out.compacted);
        assert_eq!(out.stripped_images, 2);
        assert_eq!(out.pruned_tool_results, 1);
        assert_eq!(out.folded_messages, 0);
        assert!(out.tokens_after < out.tokens_before);

        // Old user image replaced by descriptive text placeholder
        assert!(matches!(
            &out.messages[0].blocks[1],
            ContentBlock::Text { text } if text.contains("omitted earlier image")
        ));

        // Old tool result pruned with head & tail preserved safely in UTF-8
        match &out.messages[2].blocks[0] {
            ContentBlock::ToolResult {
                content,
                image_base64,
                ..
            } => {
                assert!(image_base64.is_none());
                assert!(content.contains("第0行"));
                assert!(content.contains("第179行"));
                assert!(content.contains("chars omitted"));
                assert!(content.chars().count() < huge_old.chars().count());
            }
            other => panic!("expected ToolResult, got {other:?}"),
        }

        // Protected active turn (indices 4..7) is 100% untouched including its image & long output
        match &out.messages[6].blocks[0] {
            ContentBlock::ToolResult {
                content,
                image_base64,
                ..
            } => {
                assert_eq!(content, &huge_active);
                assert_eq!(image_base64.as_deref(), Some("ACTIVE_IMG"));
            }
            other => panic!("expected active ToolResult, got {other:?}"),
        }
    }

    #[test]
    fn pass2_hard_ceiling_folds_complete_exchanges_preserving_alternation_and_tool_pairs() {
        let filler = "detailed reasoning output ".repeat(120);
        let msgs = vec![
            // Exchange 1 (with tool_use + tool_result)
            user_text("Step 1: inspect module A"),
            assistant_tool_use("tu-1", "workspace_read_file", json!({"path": "a.rs"})),
            user_tool_result("tu-1", "workspace_read_file", &filler, None),
            assistant_text(&format!("Module A summary: {filler}")),
            // Exchange 2 (with tool_use + tool_result)
            user_text("Step 2: inspect module B"),
            assistant_tool_use("tu-2", "workspace_read_file", json!({"path": "b.rs"})),
            user_tool_result("tu-2", "workspace_read_file", &filler, None),
            assistant_text(&format!("Module B summary: {filler}")),
            // Active turn (protected)
            user_text("Step 3: compare A and B"),
            assistant_tool_use("tu-3", "workspace_search", json!({"query": "diff"})),
            user_tool_result("tu-3", "workspace_search", "short match", None),
        ];

        let cfg = CompactionConfig {
            context_window: 1_200,
            prune_trigger_ratio: 0.50,
            hard_ceiling_ratio: 0.70,
            excerpt_edge_chars: 120,
            max_tool_result_chars: 300,
        };

        let turn_start = find_current_turn_start(&msgs);
        assert_eq!(turn_start, Some(8));

        let out = compact_history_for_step("sys", &msgs, turn_start, &cfg);
        assert!(out.compacted);
        assert!(out.folded_messages >= 4, "expected at least one exchange folded");
        assert!(out.tokens_after < out.tokens_before);

        // Must contain a single <compacted_history_summary> message
        let summary_count = out
            .messages
            .iter()
            .filter(|m| m.plain_text().contains("<compacted_history_summary>"))
            .count();
        assert_eq!(summary_count, 1);

        // Strict User/Assistant role alternation invariant
        for pair in out.messages.windows(2) {
            assert_ne!(
                pair[0].role, pair[1].role,
                "role alternation violated between {:?} and {:?}",
                pair[0].role, pair[1].role
            );
        }

        // Every remaining ToolUse has its matching ToolResult immediately after, and vice versa
        for (idx, msg) in out.messages.iter().enumerate() {
            for block in &msg.blocks {
                if let ContentBlock::ToolUse { id, .. } = block {
                    let next = out.messages.get(idx + 1).expect("ToolUse must be followed by ToolResult");
                    assert_eq!(next.role, Role::User);
                    assert!(next.blocks.iter().any(|b| matches!(
                        b,
                        ContentBlock::ToolResult { tool_use_id, .. } if tool_use_id == id
                    )));
                }
                if let ContentBlock::ToolResult { tool_use_id, .. } = block {
                    assert!(idx > 0, "orphan ToolResult at index 0");
                    let prev = &out.messages[idx - 1];
                    assert_eq!(prev.role, Role::Assistant);
                    assert!(prev.blocks.iter().any(|b| matches!(
                        b,
                        ContentBlock::ToolUse { id, .. } if id == tool_use_id
                    )));
                }
            }
        }

        // Active turn's tool call tu-3 survived intact
        assert!(out.messages.iter().any(|m| {
            m.blocks
                .iter()
                .any(|b| matches!(b, ContentBlock::ToolUse { id, .. } if id == "tu-3"))
        }));
    }

    #[test]
    fn noop_when_below_prune_threshold() {
        let msgs = vec![user_text("hi"), assistant_text("hello")];
        let cfg = CompactionConfig::default();
        let out = compact_history_for_step("sys", &msgs, Some(0), &cfg);
        assert!(!out.compacted);
        assert_eq!(out.tokens_before, out.tokens_after);
        assert_eq!(out.messages.len(), 2);
    }

    #[test]
    fn none_turn_start_aligns_protected_tail_backward_off_tool_result_boundary() {
        // 7 messages: default protected tail len - 4 = index 3, which is a ToolResult row!
        // Alignment must back up to index 2 (Assistant ToolUse) so tu-1 and its ToolResult stay together.
        let huge = "x".repeat(4_000);
        let msgs = vec![
            user_text("Start"),
            assistant_text("Sure"),
            assistant_tool_use("tu-1", "workspace_read_file", json!({"path": "big.txt"})),
            user_tool_result("tu-1", "workspace_read_file", &huge, None),
            assistant_tool_use("tu-2", "workspace_read_file", json!({"path": "b.txt"})),
            user_tool_result("tu-2", "workspace_read_file", "short b", None),
            assistant_text("Still working"),
        ];

        let cfg = CompactionConfig {
            context_window: 1_000,
            prune_trigger_ratio: 0.40,
            hard_ceiling_ratio: 0.99,
            excerpt_edge_chars: 100,
            max_tool_result_chars: 300,
        };

        let out = compact_history_for_step("sys", &msgs, None, &cfg);
        // Because index 3 was aligned backward into the protected tail (starting at index 2),
        // tu-1's ToolResult at index 3 must NOT be pruned.
        match &out.messages[3].blocks[0] {
            ContentBlock::ToolResult { content, .. } => assert_eq!(content, &huge),
            other => panic!("expected protected ToolResult, got {other:?}"),
        }
    }

    #[test]
    fn pass2_folding_long_single_turn_preserves_tool_pairs_without_duplicate_roles() {
        let bulk = "long intermediate output ".repeat(80);
        let msgs = vec![
            user_text("Analyze repository"),
            assistant_tool_use("t1", "workspace_read_file", json!({"path": "1.rs"})),
            user_tool_result("t1", "workspace_read_file", &bulk, None),
            assistant_tool_use("t2", "workspace_read_file", json!({"path": "2.rs"})),
            user_tool_result("t2", "workspace_read_file", &bulk, None),
            assistant_tool_use("t3", "workspace_read_file", json!({"path": "3.rs"})),
            user_tool_result("t3", "workspace_read_file", &bulk, None),
            // Protected tail (last 4 messages when current_turn_start_idx is None -> starts at index 5)
            assistant_tool_use("t4", "workspace_read_file", json!({"path": "4.rs"})),
            user_tool_result("t4", "workspace_read_file", "tail result", None),
        ];

        let cfg = CompactionConfig {
            context_window: 700,
            prune_trigger_ratio: 0.40,
            hard_ceiling_ratio: 0.65,
            excerpt_edge_chars: 80,
            max_tool_result_chars: 250,
        };

        let out = compact_history_for_step("sys", &msgs, None, &cfg);
        assert!(out.compacted);
        assert!(out.folded_messages > 0);
        assert_eq!(out.messages[0].role, Role::User);
        assert!(out.messages[0].plain_text().contains("<compacted_history_summary>"));

        // Strict alternation across the entire output
        for pair in out.messages.windows(2) {
            assert_ne!(pair[0].role, pair[1].role);
        }

        // t4 and its tail result survive untouched at the end
        let last_two = &out.messages[out.messages.len() - 2..];
        assert!(matches!(
            &last_two[0].blocks[0],
            ContentBlock::ToolUse { id, .. } if id == "t4"
        ));
        assert!(matches!(
            &last_two[1].blocks[0],
            ContentBlock::ToolResult { tool_use_id, content, .. }
            if tool_use_id == "t4" && content == "tail result"
        ));
    }

    #[test]
    fn find_current_turn_start_skips_tool_result_with_injected_nudge_text() {
        let mut tool_msg_with_nudge =
            user_tool_result("t2", "workspace_search", "no match", None);
        tool_msg_with_nudge.blocks.push(ContentBlock::Text {
            text: "<harness_nudge>\nStop repeating the same call.\n</harness_nudge>".into(),
        });
        let msgs = vec![
            user_text("Turn 1"),
            assistant_text("Reply 1"),
            user_text("Turn 2"),
            assistant_tool_use("t2", "workspace_search", json!({"query": "x"})),
            tool_msg_with_nudge,
        ];
        // Must resolve to index 2 ("Turn 2"), NOT index 4 (ToolResult + nudge text).
        assert_eq!(find_current_turn_start(&msgs), Some(2));
    }
}
