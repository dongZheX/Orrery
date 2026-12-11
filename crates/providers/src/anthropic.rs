use crate::{
    shared_stream_http_client, CompletionRequest, CompletionResponse, LlmProvider, SseParser,
    StreamChunk, ToolProgressTracker,
};
use async_trait::async_trait;
use cr_core::{ContentBlock, CoreError, Message, ProviderKind, Result, Role, TokenUsage};
use futures::StreamExt;
use reqwest::Client;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use tokio::sync::mpsc;

pub struct AnthropicProvider {
    client: Client,
    api_key: String,
    base_url: String,
}

impl AnthropicProvider {
    pub fn new(api_key: String, base_url: Option<String>) -> Result<Self> {
        let client = shared_stream_http_client()?;
        let base_url = base_url
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "https://api.anthropic.com".into());
        Ok(Self {
            client,
            api_key,
            base_url: base_url.trim_end_matches('/').to_string(),
        })
    }

    fn messages_url(&self) -> String {
        if self.base_url.ends_with("/v1") {
            format!("{}/messages", self.base_url)
        } else {
            format!("{}/v1/messages", self.base_url)
        }
    }

    fn convert_messages(messages: &[Message]) -> Vec<Value> {
        let mut out: Vec<Value> = Vec::new();
        for msg in messages {
            if msg.role == Role::System {
                continue;
            }
            let role = match msg.role {
                Role::User => "user",
                Role::Assistant => "assistant",
                Role::System => continue,
            };
            let is_anthropic_origin = matches!(msg.provider, None | Some(ProviderKind::Anthropic));
            let mut content = Vec::new();
            for block in &msg.blocks {
                match block {
                    ContentBlock::Text { text } if !text.is_empty() => {
                        content.push(json!({ "type": "text", "text": text }));
                    }
                    ContentBlock::Thinking {
                        thinking,
                        signature: Some(sig),
                    } if is_anthropic_origin && !thinking.is_empty() && !sig.is_empty() => {
                        // Anthropic rejects thinking blocks without a valid Anthropic signature
                        // (e.g. unsigned blocks or thoughtSignatures from Gemini/OpenAI).
                        content.push(json!({
                            "type": "thinking",
                            "thinking": thinking,
                            "signature": sig
                        }));
                    }
                    ContentBlock::RedactedThinking { data }
                        if is_anthropic_origin && !data.is_empty() =>
                    {
                        content.push(json!({
                            "type": "redacted_thinking",
                            "data": data
                        }));
                    }
                    ContentBlock::Image {
                        media_type,
                        data_base64: Some(b64),
                        ..
                    } => {
                        content.push(json!({
                            "type": "image",
                            "source": {
                                "type": "base64",
                                "media_type": media_type,
                                "data": b64
                            }
                        }));
                    }
                    ContentBlock::ToolUse {
                        id, name, input, ..
                    } => {
                        content.push(json!({
                            "type": "tool_use",
                            "id": id,
                            "name": name,
                            "input": input
                        }));
                    }
                    ContentBlock::ToolResult {
                        tool_use_id,
                        content: text,
                        is_error,
                        image_base64,
                        image_media_type,
                        ..
                    } => {
                        if let Some(img) = image_base64 {
                            let media = image_media_type.as_deref().unwrap_or("image/png");
                            content.push(json!({
                                "type": "tool_result",
                                "tool_use_id": tool_use_id,
                                "is_error": is_error,
                                "content": [
                                    { "type": "text", "text": text },
                                    {
                                        "type": "image",
                                        "source": {
                                            "type": "base64",
                                            "media_type": media,
                                            "data": img
                                        }
                                    }
                                ]
                            }));
                        } else {
                            content.push(json!({
                                "type": "tool_result",
                                "tool_use_id": tool_use_id,
                                "is_error": is_error,
                                "content": text
                            }));
                        }
                    }
                    _ => {}
                }
            }
            if !content.is_empty() {
                // Anthropic Messages API requires strict role alternation; merge consecutive
                // same-role messages (e.g. User ToolResult followed by mid-turn User steer).
                if let Some(prev) = out.last_mut()
                    && prev.get("role").and_then(|r| r.as_str()) == Some(role)
                    && let Some(prev_blocks) = prev.get_mut("content").and_then(|c| c.as_array_mut())
                {
                    prev_blocks.extend(content);
                } else {
                    out.push(json!({ "role": role, "content": content }));
                }
            }
        }
        out
    }

    fn build_request_body(req: &CompletionRequest) -> Value {
        let max_tokens = if req.enable_thinking {
            req.max_tokens.max(req.thinking_budget + 2048)
        } else {
            req.max_tokens
        };

        let mut converted_messages = Self::convert_messages(&req.messages);
        // KV-Cache Breakpoint #3: mark the penultimate message's last cacheable block
        // ephemeral so multi-step tool loops and multi-turn conversations reuse the
        // cached history prefix. Anthropic forbids `cache_control` on `thinking` /
        // `redacted_thinking` blocks, so walk backward to the latest cacheable block.
        if converted_messages.len() >= 2 {
            let target_idx = converted_messages.len() - 2;
            'outer: for msg in converted_messages[..=target_idx].iter_mut().rev() {
                if let Some(blocks) = msg.get_mut("content").and_then(|c| c.as_array_mut()) {
                    for block in blocks.iter_mut().rev() {
                        let block_type = block.get("type").and_then(|v| v.as_str()).unwrap_or("");
                        if matches!(block_type, "thinking" | "redacted_thinking" | "") {
                            continue;
                        }
                        if block_type == "text"
                            && block
                                .get("text")
                                .and_then(|v| v.as_str())
                                .is_none_or(|t| t.is_empty())
                        {
                            continue;
                        }
                        if let Some(obj) = block.as_object_mut() {
                            obj.insert("cache_control".into(), json!({ "type": "ephemeral" }));
                            break 'outer;
                        }
                    }
                }
            }
        }

        let mut body = json!({
            "model": req.model,
            "max_tokens": max_tokens,
            "stream": true,
            "messages": converted_messages,
        });

        // KV-Cache Breakpoint #1: cache the session-stable system prompt block
        if !req.system_prompt.trim().is_empty() {
            body["system"] = json!([
                {
                    "type": "text",
                    "text": req.system_prompt,
                    "cache_control": { "type": "ephemeral" }
                }
            ]);
        }

        if req.enable_thinking {
            body["thinking"] = json!({
                "type": "enabled",
                "budget_tokens": req.thinking_budget.max(1024)
            });
        }

        // KV-Cache Breakpoint #2: cache the deterministically ordered tool schemas
        if !req.tools.is_empty() {
            let mut tools: Vec<Value> = req
                .tools
                .iter()
                .map(|t| {
                    json!({
                        "name": t.name,
                        "description": t.description,
                        "input_schema": t.input_schema
                    })
                })
                .collect();
            if let Some(last_tool) = tools.last_mut()
                && let Some(obj) = last_tool.as_object_mut()
            {
                obj.insert("cache_control".into(), json!({ "type": "ephemeral" }));
            }
            body["tools"] = json!(tools);
        }

        body
    }
}

enum AnthropicBlockAcc {
    Text(String),
    Thinking {
        thinking: String,
        signature: Option<String>,
    },
    RedactedThinking(String),
    ToolUse {
        id: String,
        name: String,
        tracker: ToolProgressTracker,
        initial_input: Option<Value>,
        completed_input: Option<Value>,
    },
}

#[derive(Default)]
struct AnthropicSseState {
    blocks: BTreeMap<usize, AnthropicBlockAcc>,
    usage: TokenUsage,
}

impl AnthropicSseState {
    fn handle_payload(
        &mut self,
        payload: &str,
        tx: &mpsc::UnboundedSender<StreamChunk>,
    ) -> Result<()> {
        if payload == "[DONE]" {
            return Ok(());
        }
        let Ok(val) = serde_json::from_str::<Value>(payload) else {
            return Ok(());
        };
        match val.get("type").and_then(|v| v.as_str()).unwrap_or("") {
            "message_start" => {
                if let Some(u) = val.pointer("/message/usage") {
                    self.usage.input_tokens =
                        u.get("input_tokens").and_then(|v| v.as_u64()).unwrap_or(0);
                    self.usage.cache_read_tokens = u
                        .get("cache_read_input_tokens")
                        .and_then(|v| v.as_u64())
                        .unwrap_or(0);
                    self.usage.cache_write_tokens = u
                        .get("cache_creation_input_tokens")
                        .and_then(|v| v.as_u64())
                        .unwrap_or(0);
                }
            }
            "content_block_start" => {
                let idx = val.get("index").and_then(|v| v.as_u64()).unwrap_or(0) as usize;
                if let Some(cb) = val.get("content_block") {
                    match cb.get("type").and_then(|v| v.as_str()).unwrap_or("") {
                        "thinking" => {
                            let initial_thinking = cb
                                .get("thinking")
                                .and_then(|v| v.as_str())
                                .unwrap_or("")
                                .to_string();
                            let initial_sig = cb
                                .get("signature")
                                .and_then(|v| v.as_str())
                                .filter(|s| !s.is_empty())
                                .map(ToString::to_string);
                            if !initial_thinking.is_empty() {
                                let _ = tx.send(StreamChunk::ThinkingDelta(initial_thinking.clone()));
                            }
                            self.blocks.insert(
                                idx,
                                AnthropicBlockAcc::Thinking {
                                    thinking: initial_thinking,
                                    signature: initial_sig,
                                },
                            );
                        }
                        "redacted_thinking" => {
                            let data = cb
                                .get("data")
                                .and_then(|v| v.as_str())
                                .unwrap_or("")
                                .to_string();
                            if !data.is_empty() {
                                self.blocks
                                    .insert(idx, AnthropicBlockAcc::RedactedThinking(data));
                            }
                        }
                        "text" => {
                            let initial_text = cb
                                .get("text")
                                .and_then(|v| v.as_str())
                                .unwrap_or("")
                                .to_string();
                            if !initial_text.is_empty() {
                                let _ = tx.send(StreamChunk::TextDelta(initial_text.clone()));
                            }
                            self.blocks
                                .insert(idx, AnthropicBlockAcc::Text(initial_text));
                        }
                        "tool_use" => {
                            let id = cb
                                .get("id")
                                .and_then(|v| v.as_str())
                                .unwrap_or("")
                                .to_string();
                            let name = cb
                                .get("name")
                                .and_then(|v| v.as_str())
                                .unwrap_or("")
                                .to_string();
                            let initial_input = cb
                                .get("input")
                                .filter(|v| v.as_object().is_some_and(|m| !m.is_empty()))
                                .cloned();
                            if !name.is_empty() {
                                let _ = tx.send(StreamChunk::ToolCallProgress {
                                    id: id.clone(),
                                    name: name.clone(),
                                    bytes: 0,
                                    lines: 1,
                                    target_label: None,
                                    preview_tail: None,
                                });
                            }
                            self.blocks.insert(
                                idx,
                                AnthropicBlockAcc::ToolUse {
                                    id,
                                    name,
                                    tracker: ToolProgressTracker::new(),
                                    initial_input,
                                    completed_input: None,
                                },
                            );
                        }
                        _ => {}
                    }
                }
            }
            "content_block_delta" => {
                let idx = val.get("index").and_then(|v| v.as_u64()).unwrap_or(0) as usize;
                if let Some(delta) = val.get("delta") {
                    match delta.get("type").and_then(|v| v.as_str()).unwrap_or("") {
                        "text_delta" => {
                            if let Some(t) = delta.get("text").and_then(|v| v.as_str())
                                && !t.is_empty()
                            {
                                let entry = self
                                    .blocks
                                    .entry(idx)
                                    .or_insert_with(|| AnthropicBlockAcc::Text(String::new()));
                                if let AnthropicBlockAcc::Text(buf) = entry {
                                    buf.push_str(t);
                                }
                                let _ = tx.send(StreamChunk::TextDelta(t.to_string()));
                            }
                        }
                        "thinking_delta" => {
                            if let Some(t) = delta.get("thinking").and_then(|v| v.as_str())
                                && !t.is_empty()
                            {
                                let entry = self.blocks.entry(idx).or_insert_with(|| {
                                    AnthropicBlockAcc::Thinking {
                                        thinking: String::new(),
                                        signature: None,
                                    }
                                });
                                if let AnthropicBlockAcc::Thinking { thinking, .. } = entry {
                                    thinking.push_str(t);
                                }
                                let _ = tx.send(StreamChunk::ThinkingDelta(t.to_string()));
                            }
                        }
                        "signature_delta" => {
                            if let Some(s) = delta.get("signature").and_then(|v| v.as_str()) {
                                let entry = self.blocks.entry(idx).or_insert_with(|| {
                                    AnthropicBlockAcc::Thinking {
                                        thinking: String::new(),
                                        signature: None,
                                    }
                                });
                                if let AnthropicBlockAcc::Thinking { signature, .. } = entry {
                                    signature.get_or_insert_with(String::new).push_str(s);
                                }
                            }
                        }
                        "input_json_delta" => {
                            if let Some(pj) = delta.get("partial_json").and_then(|v| v.as_str())
                                && let Some(AnthropicBlockAcc::ToolUse {
                                    id,
                                    name,
                                    tracker,
                                    ..
                                }) = self.blocks.get_mut(&idx)
                            {
                                tracker.push_chunk(pj);
                                if tracker.should_emit(512) {
                                    let snap = tracker.snapshot_and_mark_emitted();
                                    let _ = tx.send(StreamChunk::ToolCallProgress {
                                        id: id.clone(),
                                        name: name.clone(),
                                        bytes: snap.bytes,
                                        lines: snap.lines,
                                        target_label: snap.target_label,
                                        preview_tail: snap.preview_tail,
                                    });
                                }
                            }
                        }
                        _ => {}
                    }
                }
            }
            "content_block_stop" => {
                let idx = val.get("index").and_then(|v| v.as_u64()).unwrap_or(0) as usize;
                if let Some(AnthropicBlockAcc::ToolUse {
                    id,
                    name,
                    tracker,
                    initial_input,
                    completed_input,
                }) = self.blocks.get_mut(&idx)
                {
                    let raw_json = std::mem::replace(tracker, ToolProgressTracker::new())
                        .into_raw_args();
                    let input: Value = if raw_json.trim().is_empty() {
                        initial_input.take().unwrap_or_else(|| json!({}))
                    } else {
                        serde_json::from_str(&raw_json).unwrap_or_else(|_| json!({}))
                    };
                    let _ = tx.send(StreamChunk::ToolCall {
                        id: id.clone(),
                        name: name.clone(),
                        input: input.clone(),
                    });
                    *completed_input = Some(input);
                }
            }
            "message_delta" => {
                if let Some(u) = val.get("usage") {
                    self.usage.output_tokens = u
                        .get("output_tokens")
                        .and_then(|v| v.as_u64())
                        .unwrap_or(self.usage.output_tokens);
                }
            }
            "error" => {
                let msg = val
                    .pointer("/error/message")
                    .and_then(|v| v.as_str())
                    .unwrap_or("Anthropic streaming error");
                return Err(CoreError::Provider(msg.to_string()));
            }
            _ => {}
        }
        Ok(())
    }

    fn finish(self, tx: &mpsc::UnboundedSender<StreamChunk>) -> CompletionResponse {
        let _ = tx.send(StreamChunk::Usage(self.usage.clone()));

        let mut blocks = Vec::new();
        for (_, acc) in self.blocks {
            match acc {
                AnthropicBlockAcc::Thinking {
                    thinking,
                    signature,
                } if !thinking.is_empty() => {
                    blocks.push(ContentBlock::Thinking {
                        thinking,
                        signature,
                    });
                }
                AnthropicBlockAcc::RedactedThinking(data) if !data.is_empty() => {
                    blocks.push(ContentBlock::RedactedThinking { data });
                }
                AnthropicBlockAcc::Text(text) if !text.is_empty() => {
                    blocks.push(ContentBlock::Text { text });
                }
                AnthropicBlockAcc::ToolUse {
                    id,
                    name,
                    tracker,
                    initial_input,
                    completed_input,
                } if !name.is_empty() => {
                    let input = completed_input.unwrap_or_else(|| {
                        let raw_json = tracker.into_raw_args();
                        if raw_json.trim().is_empty() {
                            initial_input.unwrap_or_else(|| json!({}))
                        } else {
                            serde_json::from_str(&raw_json).unwrap_or_else(|_| json!({}))
                        }
                    });
                    blocks.push(ContentBlock::ToolUse {
                        id,
                        name,
                        input,
                        thought_signature: None,
                    });
                }
                _ => {}
            }
        }

        CompletionResponse {
            blocks,
            usage: self.usage,
        }
    }
}

#[async_trait]
impl LlmProvider for AnthropicProvider {
    async fn stream_complete(
        &self,
        req: &CompletionRequest,
        tx: mpsc::UnboundedSender<StreamChunk>,
    ) -> Result<CompletionResponse> {
        let url = self.messages_url();
        let body = Self::build_request_body(req);

        let resp = self
            .client
            .post(&url)
            .header("x-api-key", &self.api_key)
            .header("anthropic-version", "2023-06-01")
            .header("anthropic-beta", "prompt-caching-2024-07-31")
            .header("content-type", "application/json")
            .json(&body)
            .send()
            .await
            .map_err(|e| CoreError::Provider(format!("Anthropic request failed: {e}")))?;

        if !resp.status().is_success() {
            let status = resp.status();
            let err_text = resp.text().await.unwrap_or_default();
            return Err(CoreError::Provider(format!(
                "Anthropic API error ({status}): {err_text}"
            )));
        }

        let mut parser = SseParser::new();
        let mut stream = resp.bytes_stream();
        let mut state = AnthropicSseState::default();

        while let Some(chunk) = stream.next().await {
            let bytes = chunk.map_err(|e| CoreError::Provider(format!("stream read error: {e}")))?;
            for payload in parser.push(&bytes) {
                state.handle_payload(&payload, &tx)?;
            }
        }
        for payload in parser.finish() {
            state.handle_payload(&payload, &tx)?;
        }

        Ok(state.finish(&tx))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::spawn_mock_http_server;
    use cr_core::{ProviderKind, ToolDefinition};

    #[test]
    fn converts_messages_and_skips_unsigned_thinking_and_system() {
        let messages = vec![
            Message::new("s1", Role::System, vec![ContentBlock::Text { text: "sys".into() }]),
            Message::new(
                "s1",
                Role::User,
                vec![
                    ContentBlock::Text { text: "Look".into() },
                    ContentBlock::Image {
                        media_type: "image/png".into(),
                        data_base64: Some("iVBOR".into()),
                        attachment_id: None,
                    },
                ],
            ),
            Message::new(
                "s1",
                Role::Assistant,
                vec![
                    ContentBlock::Thinking {
                        thinking: "from openai no sig".into(),
                        signature: None,
                    },
                    ContentBlock::Thinking {
                        thinking: "signed claude thought".into(),
                        signature: Some("sig-123".into()),
                    },
                    ContentBlock::ToolUse {
                        id: "tu_1".into(),
                        name: "read".into(),
                        input: json!({"path": "a.rs"}),
                        thought_signature: None,
                    },
                ],
            ),
            Message::new(
                "s1",
                Role::User,
                vec![ContentBlock::ToolResult {
                    tool_use_id: "tu_1".into(),
                    name: "read".into(),
                    content: "file body".into(),
                    is_error: false,
                    image_base64: Some("IMGDATA".into()),
                    image_media_type: Some("image/jpeg".into()),
                }],
            ),
        ];

        let converted = AnthropicProvider::convert_messages(&messages);
        assert_eq!(converted.len(), 3);
        assert_eq!(converted[0]["role"], "user");
        assert_eq!(converted[0]["content"][1]["source"]["media_type"], "image/png");

        // Unsigned thinking block must be dropped; signed one kept
        assert_eq!(converted[1]["role"], "assistant");
        assert_eq!(converted[1]["content"].as_array().unwrap().len(), 2);
        assert_eq!(converted[1]["content"][0]["type"], "thinking");
        assert_eq!(converted[1]["content"][0]["signature"], "sig-123");
        assert_eq!(converted[1]["content"][1]["type"], "tool_use");

        // ToolResult with image expands to content array
        assert_eq!(converted[2]["content"][0]["type"], "tool_result");
        assert_eq!(
            converted[2]["content"][0]["content"][1]["source"]["media_type"],
            "image/jpeg"
        );
    }

    #[test]
    fn builds_request_body_and_normalizes_v1_url() {
        let p1 = AnthropicProvider::new("k".into(), Some("https://proxy.test/v1/".into())).unwrap();
        assert_eq!(p1.messages_url(), "https://proxy.test/v1/messages");
        let p2 = AnthropicProvider::new("k".into(), Some("https://api.anthropic.com".into())).unwrap();
        assert_eq!(p2.messages_url(), "https://api.anthropic.com/v1/messages");

        let req = CompletionRequest {
            provider: ProviderKind::Anthropic,
            model: "claude-sonnet-4-6".into(),
            system_prompt: "Be helpful".into(),
            messages: vec![Message::new(
                "s1",
                Role::User,
                vec![ContentBlock::Text { text: "hi".into() }],
            )],
            tools: vec![ToolDefinition {
                name: "calc".into(),
                description: "Calculate".into(),
                input_schema: json!({"type": "object"}),
            }],
            max_tokens: 1000,
            enable_thinking: true,
            thinking_budget: 2048,
        };
        let body = AnthropicProvider::build_request_body(&req);
        assert_eq!(body["max_tokens"], 4096);
        assert_eq!(body["thinking"]["budget_tokens"], 2048);
        assert_eq!(body["system"][0]["text"], "Be helpful");
        assert_eq!(body["system"][0]["cache_control"]["type"], "ephemeral");
        assert_eq!(body["tools"][0]["name"], "calc");
        assert_eq!(body["tools"][0]["cache_control"]["type"], "ephemeral");
    }

    #[tokio::test]
    async fn streams_thinking_text_tool_calls_and_usage_over_http() {
        let sse = concat!(
            "data: {\"type\":\"message_start\",\"message\":{\"usage\":{\"input_tokens\":120,\"cache_read_input_tokens\":30,\"cache_creation_input_tokens\":10}}}\n\n",
            "data: {\"type\":\"content_block_start\",\"index\":0,\"content_block\":{\"type\":\"thinking\",\"thinking\":\"\"}}\n\n",
            "data: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"thinking_delta\",\"thinking\":\"Let me think...\"}}\n\n",
            "data: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"signature_delta\",\"signature\":\"sig-part1\"}}\n\n",
            "data: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"signature_delta\",\"signature\":\"-part2\"}}\n\n",
            "data: {\"type\":\"content_block_stop\",\"index\":0}\n\n",
            "data: {\"type\":\"content_block_delta\",\"index\":1,\"delta\":{\"type\":\"text_delta\",\"text\":\"你好\"}}\n\n",
            "data: {\"type\":\"content_block_delta\",\"index\":1,\"delta\":{\"type\":\"text_delta\",\"text\":\"世界\"}}\n\n",
            "data: {\"type\":\"content_block_start\",\"index\":2,\"content_block\":{\"type\":\"tool_use\",\"id\":\"toolu_01\",\"name\":\"read_file\",\"input\":{}}}\n\n",
            "data: {\"type\":\"content_block_delta\",\"index\":2,\"delta\":{\"type\":\"input_json_delta\",\"partial_json\":\"{\\\"path\\\":\"}}\n\n",
            "data: {\"type\":\"content_block_delta\",\"index\":2,\"delta\":{\"type\":\"input_json_delta\",\"partial_json\":\"\\\"src/main.rs\\\"}\"}}\n\n",
            "data: {\"type\":\"content_block_stop\",\"index\":2}\n\n",
            "data: {\"type\":\"message_delta\",\"usage\":{\"output_tokens\":77}}\n\n"
        );
        // Split into tiny 7-byte chunks to force UTF-8 boundary splits
        let chunks: Vec<Vec<u8>> = sse.as_bytes().chunks(7).map(|c| c.to_vec()).collect();
        let (base_url, handle) =
            spawn_mock_http_server("200 OK", "text/event-stream", chunks).await;

        let provider = AnthropicProvider::new("ant-key".into(), Some(base_url)).unwrap();
        let (tx, mut rx) = mpsc::unbounded_channel();
        let req = CompletionRequest {
            provider: ProviderKind::Anthropic,
            model: "claude-sonnet-4-6".into(),
            system_prompt: String::new(),
            messages: vec![Message::new(
                "s1",
                Role::User,
                vec![ContentBlock::Text { text: "go".into() }],
            )],
            tools: Vec::new(),
            max_tokens: 512,
            enable_thinking: false,
            thinking_budget: 0,
        };

        let resp = provider.stream_complete(&req, tx).await.unwrap();
        let captured = handle.await.unwrap();
        assert!(captured.request_line.starts_with("POST /v1/messages "));
        assert!(captured.headers.to_lowercase().contains("x-api-key: ant-key"));
        assert!(captured.body.contains("\"claude-sonnet-4-6\""));

        assert_eq!(resp.usage.input_tokens, 120);
        assert_eq!(resp.usage.output_tokens, 77);
        assert_eq!(resp.usage.cache_read_tokens, 30);
        assert_eq!(resp.usage.cache_write_tokens, 10);
        assert_eq!(resp.blocks.len(), 3);
        assert!(matches!(
            &resp.blocks[0],
            ContentBlock::Thinking { thinking, signature }
            if thinking == "Let me think..." && signature.as_deref() == Some("sig-part1-part2")
        ));
        assert!(matches!(&resp.blocks[1], ContentBlock::Text { text } if text == "你好世界"));
        assert!(matches!(
            &resp.blocks[2],
            ContentBlock::ToolUse { id, name, input, .. }
            if id == "toolu_01" && name == "read_file" && input["path"] == "src/main.rs"
        ));

        let mut saw_text = String::new();
        let mut saw_tool = false;
        while let Ok(ch) = rx.try_recv() {
            match ch {
                StreamChunk::TextDelta(t) => saw_text.push_str(&t),
                StreamChunk::ToolCall { name, .. } if name == "read_file" => saw_tool = true,
                _ => {}
            }
        }
        assert_eq!(saw_text, "你好世界");
        assert!(saw_tool);
    }

    #[tokio::test]
    async fn handles_mid_stream_and_http_errors() {
        let err_sse = b"data: {\"type\":\"error\",\"error\":{\"message\":\"overloaded_error\"}}\n\n".to_vec();
        let (base_url, _h) =
            spawn_mock_http_server("200 OK", "text/event-stream", vec![err_sse]).await;
        let provider = AnthropicProvider::new("k".into(), Some(base_url)).unwrap();
        let (tx, _rx) = mpsc::unbounded_channel();
        let req = CompletionRequest {
            provider: ProviderKind::Anthropic,
            model: "claude-sonnet-4-6".into(),
            system_prompt: String::new(),
            messages: vec![],
            tools: vec![],
            max_tokens: 64,
            enable_thinking: false,
            thinking_budget: 0,
        };
        let err = provider.stream_complete(&req, tx).await.unwrap_err();
        assert!(err.to_string().contains("overloaded_error"));

        let (base_url2, _h2) =
            spawn_mock_http_server("429 Too Many Requests", "application/json", vec![b"rate limit".to_vec()]).await;
        let provider2 = AnthropicProvider::new("k".into(), Some(base_url2)).unwrap();
        let (tx2, _rx2) = mpsc::unbounded_channel();
        let err2 = provider2.stream_complete(&req, tx2).await.unwrap_err();
        assert!(err2.to_string().contains("429"));
    }

    #[test]
    fn merges_consecutive_same_role_messages_and_never_caches_thinking_blocks() {
        // Case 1: Penultimate assistant message has ONLY a signed thinking block.
        // cache_control MUST NOT attach to thinking; it must walk back to the prior user block.
        let req_thinking_only = CompletionRequest {
            provider: ProviderKind::Anthropic,
            model: "claude-sonnet-4-6".into(),
            system_prompt: "sys".into(),
            messages: vec![
                Message::new("s1", Role::User, vec![ContentBlock::Text { text: "turn 1".into() }]),
                Message::new(
                    "s1",
                    Role::Assistant,
                    vec![ContentBlock::Thinking {
                        thinking: "deep thought".into(),
                        signature: Some("sig-abc".into()),
                    }],
                ),
                Message::new("s1", Role::User, vec![ContentBlock::Text { text: "turn 2".into() }]),
            ],
            tools: vec![],
            max_tokens: 512,
            enable_thinking: true,
            thinking_budget: 1024,
        };
        let body = AnthropicProvider::build_request_body(&req_thinking_only);
        let msgs = body["messages"].as_array().unwrap();
        assert_eq!(msgs.len(), 3);
        assert!(
            msgs[1]["content"][0].get("cache_control").is_none(),
            "thinking block must NEVER have cache_control"
        );
        assert_eq!(msgs[0]["content"][0]["cache_control"]["type"], "ephemeral");

        // Case 2: Consecutive User messages (ToolResult + mid-turn steer) merge cleanly.
        let req_steer = CompletionRequest {
            provider: ProviderKind::Anthropic,
            model: "claude-sonnet-4-6".into(),
            system_prompt: "sys".into(),
            messages: vec![
                Message::new("s1", Role::User, vec![ContentBlock::Text { text: "go".into() }]),
                Message::new(
                    "s1",
                    Role::Assistant,
                    vec![
                        ContentBlock::Thinking {
                            thinking: "plan".into(),
                            signature: Some("sig-1".into()),
                        },
                        ContentBlock::ToolUse {
                            id: "tu_1".into(),
                            name: "read".into(),
                            input: json!({"path": "a.rs"}),
                            thought_signature: None,
                        },
                    ],
                ),
                Message::new(
                    "s1",
                    Role::User,
                    vec![ContentBlock::ToolResult {
                        tool_use_id: "tu_1".into(),
                        name: "read".into(),
                        content: "ok".into(),
                        is_error: false,
                        image_base64: None,
                        image_media_type: None,
                    }],
                ),
                Message::new(
                    "s1",
                    Role::User,
                    vec![ContentBlock::Text { text: "also check b.rs".into() }],
                ),
            ],
            tools: vec![],
            max_tokens: 512,
            enable_thinking: true,
            thinking_budget: 1024,
        };
        let body2 = AnthropicProvider::build_request_body(&req_steer);
        let msgs2 = body2["messages"].as_array().unwrap();
        assert_eq!(msgs2.len(), 3, "consecutive user messages must merge");
        assert_eq!(msgs2[2]["role"], "user");
        assert_eq!(msgs2[2]["content"][0]["type"], "tool_result");
        assert_eq!(msgs2[2]["content"][1]["type"], "text");
        // Penultimate assistant message has [thinking, tool_use] -> caches tool_use, NOT thinking
        assert!(msgs2[1]["content"][0].get("cache_control").is_none());
        assert_eq!(msgs2[1]["content"][1]["cache_control"]["type"], "ephemeral");
    }

    #[tokio::test]
    async fn preserves_redacted_thinking_interleaved_order_and_filters_foreign_signatures() {
        let sse = concat!(
            "data: {\"type\":\"content_block_start\",\"index\":0,\"content_block\":{\"type\":\"thinking\",\"thinking\":\"\"}}\n\n",
            "data: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"thinking_delta\",\"thinking\":\"step 1\"}}\n\n",
            "data: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"signature_delta\",\"signature\":\"ant-sig-1\"}}\n\n",
            "data: {\"type\":\"content_block_stop\",\"index\":0}\n\n",
            "data: {\"type\":\"content_block_start\",\"index\":1,\"content_block\":{\"type\":\"redacted_thinking\",\"data\":\"ENC_BLOB_XYZ\"}}\n\n",
            "data: {\"type\":\"content_block_stop\",\"index\":1}\n\n",
            "data: {\"type\":\"content_block_start\",\"index\":2,\"content_block\":{\"type\":\"text\",\"text\":\"\"}}\n\n",
            "data: {\"type\":\"content_block_delta\",\"index\":2,\"delta\":{\"type\":\"text_delta\",\"text\":\"done\"}}\n\n",
            "data: {\"type\":\"content_block_stop\",\"index\":2}\n\n",
            "data: {\"type\":\"content_block_start\",\"index\":3,\"content_block\":{\"type\":\"thinking\",\"thinking\":\"\"}}\n\n",
            "data: {\"type\":\"content_block_delta\",\"index\":3,\"delta\":{\"type\":\"thinking_delta\",\"thinking\":\"step 2\"}}\n\n",
            "data: {\"type\":\"content_block_delta\",\"index\":3,\"delta\":{\"type\":\"signature_delta\",\"signature\":\"ant-sig-2\"}}\n\n",
            "data: {\"type\":\"content_block_stop\",\"index\":3}\n\n"
        );
        let (base_url, _h) =
            spawn_mock_http_server("200 OK", "text/event-stream", vec![sse.as_bytes().to_vec()])
                .await;
        let provider = AnthropicProvider::new("ant-key".into(), Some(base_url)).unwrap();
        let (tx, _rx) = mpsc::unbounded_channel();
        let req = CompletionRequest {
            provider: ProviderKind::Anthropic,
            model: "claude-sonnet-4-6".into(),
            system_prompt: String::new(),
            messages: vec![],
            tools: vec![],
            max_tokens: 512,
            enable_thinking: true,
            thinking_budget: 1024,
        };
        let resp = provider.stream_complete(&req, tx).await.unwrap();
        assert_eq!(resp.blocks.len(), 4);
        assert!(matches!(
            &resp.blocks[0],
            ContentBlock::Thinking { thinking, signature }
            if thinking == "step 1" && signature.as_deref() == Some("ant-sig-1")
        ));
        assert!(matches!(
            &resp.blocks[1],
            ContentBlock::RedactedThinking { data } if data == "ENC_BLOB_XYZ"
        ));
        assert!(matches!(&resp.blocks[2], ContentBlock::Text { text } if text == "done"));
        assert!(matches!(
            &resp.blocks[3],
            ContentBlock::Thinking { thinking, signature }
            if thinking == "step 2" && signature.as_deref() == Some("ant-sig-2")
        ));

        // Replay: Anthropic-origin thinking + redacted_thinking kept; Gemini-origin signature dropped!
        let mut ant_msg = Message::new("s1", Role::Assistant, resp.blocks);
        ant_msg.provider = Some(ProviderKind::Anthropic);
        let mut gem_msg = Message::new(
            "s1",
            Role::Assistant,
            vec![
                ContentBlock::Thinking {
                    thinking: "gemini thought".into(),
                    signature: Some("GEM_SIG_123".into()),
                },
                ContentBlock::Text { text: "from gemini".into() },
            ],
        );
        gem_msg.provider = Some(ProviderKind::Gemini);

        let converted = AnthropicProvider::convert_messages(&[
            Message::new("s1", Role::User, vec![ContentBlock::Text { text: "q1".into() }]),
            ant_msg,
            Message::new("s1", Role::User, vec![ContentBlock::Text { text: "q2".into() }]),
            gem_msg,
        ]);
        assert_eq!(converted[1]["content"][0]["type"], "thinking");
        assert_eq!(converted[1]["content"][0]["signature"], "ant-sig-1");
        assert_eq!(converted[1]["content"][1]["type"], "redacted_thinking");
        assert_eq!(converted[1]["content"][1]["data"], "ENC_BLOB_XYZ");
        assert_eq!(converted[1]["content"][3]["signature"], "ant-sig-2");

        // Gemini-origin thinking block MUST NOT leak into Anthropic request
        assert_eq!(converted[3]["content"].as_array().unwrap().len(), 1);
        assert_eq!(converted[3]["content"][0]["type"], "text");
    }
}
