use crate::{
    shared_stream_http_client, CompletionRequest, CompletionResponse, LlmProvider, SseParser,
    StreamChunk, ToolProgressTracker,
};
use async_trait::async_trait;
use cr_core::{ContentBlock, CoreError, Message, Result, Role, TokenUsage};
use futures::StreamExt;
use reqwest::Client;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use tokio::sync::mpsc;

pub struct OpenAiProvider {
    client: Client,
    api_key: String,
    base_url: String,
}

impl OpenAiProvider {
    pub fn new(api_key: String, base_url: Option<String>) -> Result<Self> {
        let client = shared_stream_http_client()?;
        let base_url = base_url
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "https://api.openai.com/v1".into());
        Ok(Self {
            client,
            api_key,
            base_url: base_url.trim_end_matches('/').to_string(),
        })
    }

    fn convert_messages(system_prompt: &str, messages: &[Message]) -> Vec<Value> {
        let mut out = Vec::new();
        if !system_prompt.trim().is_empty() {
            out.push(json!({ "role": "system", "content": system_prompt }));
        }

        for msg in messages {
            match msg.role {
                Role::System => {
                    let t = msg.plain_text();
                    if !t.is_empty() {
                        out.push(json!({ "role": "system", "content": t }));
                    }
                }
                Role::User => {
                    let mut parts = Vec::new();
                    let mut tool_results = Vec::new();
                    let mut followup_images = Vec::new();

                    for block in &msg.blocks {
                        match block {
                            ContentBlock::Text { text } if !text.is_empty() => {
                                parts.push(json!({ "type": "text", "text": text }));
                            }
                            ContentBlock::Image {
                                media_type,
                                data_base64: Some(b64),
                                ..
                            } => {
                                parts.push(json!({
                                    "type": "image_url",
                                    "image_url": { "url": format!("data:{media_type};base64,{b64}") }
                                }));
                            }
                            ContentBlock::ToolResult {
                                tool_use_id,
                                content,
                                image_base64,
                                image_media_type,
                                ..
                            } => {
                                tool_results.push(json!({
                                    "role": "tool",
                                    "tool_call_id": tool_use_id,
                                    "content": content
                                }));
                                if let Some(b64) = image_base64 {
                                    let media = image_media_type.as_deref().unwrap_or("image/png");
                                    followup_images.push(json!({
                                        "type": "image_url",
                                        "image_url": { "url": format!("data:{media};base64,{b64}") }
                                    }));
                                }
                            }
                            _ => {}
                        }
                    }

                    out.extend(tool_results);
                    if !followup_images.is_empty() {
                        let mut combined_parts = vec![json!({
                            "type": "text",
                            "text": "Visual observation captured from the tool result above:"
                        })];
                        combined_parts.extend(followup_images);
                        combined_parts.extend(parts);
                        out.push(json!({ "role": "user", "content": combined_parts }));
                    } else if !parts.is_empty() {
                        if parts.len() == 1 && parts[0]["type"] == "text" {
                            out.push(json!({ "role": "user", "content": parts[0]["text"] }));
                        } else {
                            out.push(json!({ "role": "user", "content": parts }));
                        }
                    }
                }
                Role::Assistant => {
                    let text = msg.plain_text();
                    let mut tool_calls = Vec::new();
                    for block in &msg.blocks {
                        if let ContentBlock::ToolUse { id, name, input } = block {
                            tool_calls.push(json!({
                                "id": id,
                                "type": "function",
                                "function": {
                                    "name": name,
                                    "arguments": serde_json::to_string(input).unwrap_or_else(|_| "{}".into())
                                }
                            }));
                        }
                    }
                    let mut obj = json!({ "role": "assistant" });
                    if !text.is_empty() {
                        obj["content"] = json!(text);
                    } else if !tool_calls.is_empty() {
                        obj["content"] = Value::Null;
                    }
                    if !tool_calls.is_empty() {
                        obj["tool_calls"] = json!(tool_calls);
                    }
                    if obj.get("content").is_some() || obj.get("tool_calls").is_some() {
                        out.push(obj);
                    }
                }
            }
        }
        out
    }

    fn completions_url(&self) -> String {
        if self.base_url.ends_with("/chat/completions") {
            self.base_url.clone()
        } else {
            format!("{}/chat/completions", self.base_url)
        }
    }

    fn is_reasoning_model(model: &str) -> bool {
        let m = model.to_lowercase();
        m.starts_with("o1")
            || m.starts_with("o3")
            || m.starts_with("o4")
            || m.starts_with("gpt-5")
    }

    fn build_request_body(req: &CompletionRequest) -> Value {
        let mut body = json!({
            "model": req.model,
            "stream": true,
            "stream_options": { "include_usage": true },
            "messages": Self::convert_messages(&req.system_prompt, &req.messages),
        });

        if Self::is_reasoning_model(&req.model) {
            body["max_completion_tokens"] = json!(req.max_tokens);
            if req.enable_thinking {
                body["reasoning_effort"] = json!("medium");
            }
        } else {
            body["max_tokens"] = json!(req.max_tokens);
        }

        if !req.tools.is_empty() {
            let tools: Vec<Value> = req
                .tools
                .iter()
                .map(|t| {
                    json!({
                        "type": "function",
                        "function": {
                            "name": t.name,
                            "description": t.description,
                            "parameters": t.input_schema
                        }
                    })
                })
                .collect();
            body["tools"] = json!(tools);
        }

        body
    }
}

struct OpenAiToolAcc {
    id: String,
    name: String,
    tracker: ToolProgressTracker,
}

#[derive(Default)]
struct OpenAiSseState {
    text_buf: String,
    thinking_buf: String,
    tool_acc: BTreeMap<usize, OpenAiToolAcc>,
    usage: TokenUsage,
}

impl OpenAiSseState {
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

        if let Some(err) = val.get("error").filter(|v| !v.is_null()) {
            let msg = err
                .get("message")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
                .unwrap_or_else(|| err.to_string());
            return Err(CoreError::Provider(format!("OpenAI streaming error: {msg}")));
        }

        if let Some(u) = val.get("usage").filter(|u| !u.is_null()) {
            self.usage.input_tokens = u
                .get("prompt_tokens")
                .and_then(|v| v.as_u64())
                .unwrap_or(self.usage.input_tokens);
            self.usage.output_tokens = u
                .get("completion_tokens")
                .and_then(|v| v.as_u64())
                .unwrap_or(self.usage.output_tokens);
            self.usage.thinking_tokens = u
                .pointer("/completion_tokens_details/reasoning_tokens")
                .and_then(|v| v.as_u64())
                .unwrap_or(self.usage.thinking_tokens);
            self.usage.cache_read_tokens = u
                .pointer("/prompt_tokens_details/cached_tokens")
                .and_then(|v| v.as_u64())
                .unwrap_or(self.usage.cache_read_tokens);
        }

        if let Some(delta) = val.pointer("/choices/0/delta") {
            if let Some(rc) = delta
                .get("reasoning_content")
                .or_else(|| delta.get("reasoning"))
                .and_then(|v| v.as_str())
                && !rc.is_empty()
            {
                self.thinking_buf.push_str(rc);
                let _ = tx.send(StreamChunk::ThinkingDelta(rc.to_string()));
            }
            if let Some(c) = delta.get("content").and_then(|v| v.as_str())
                && !c.is_empty()
            {
                self.text_buf.push_str(c);
                let _ = tx.send(StreamChunk::TextDelta(c.to_string()));
            }
            if let Some(tcs) = delta.get("tool_calls").and_then(|v| v.as_array()) {
                for (pos, tc) in tcs.iter().enumerate() {
                    let idx = tc
                        .get("index")
                        .and_then(|v| v.as_u64())
                        .map(|v| v as usize)
                        .unwrap_or(pos);
                    let entry = self.tool_acc.entry(idx).or_insert_with(|| OpenAiToolAcc {
                        id: format!("call_{}", uuid::Uuid::new_v4().simple()),
                        name: String::new(),
                        tracker: ToolProgressTracker::new(),
                    });
                    let mut just_named = false;
                    if let Some(id) = tc.get("id").and_then(|v| v.as_str())
                        && !id.is_empty()
                    {
                        entry.id = id.to_string();
                    }
                    if let Some(name) = tc.pointer("/function/name").and_then(|v| v.as_str()) {
                        let was_empty = entry.name.is_empty();
                        entry.name.push_str(name);
                        if was_empty && !entry.name.is_empty() {
                            just_named = true;
                        }
                    }
                    if let Some(args) = tc.pointer("/function/arguments").and_then(|v| v.as_str()) {
                        entry.tracker.push_chunk(args);
                    }
                    if !entry.name.is_empty() && (just_named || entry.tracker.should_emit(512)) {
                        let snap = entry.tracker.snapshot_and_mark_emitted();
                        let _ = tx.send(StreamChunk::ToolCallProgress {
                            id: entry.id.clone(),
                            name: entry.name.clone(),
                            bytes: snap.bytes,
                            lines: snap.lines,
                            target_label: snap.target_label,
                            preview_tail: snap.preview_tail,
                        });
                    }
                }
            }
        }
        Ok(())
    }

    fn finish(self, tx: &mpsc::UnboundedSender<StreamChunk>) -> CompletionResponse {
        let _ = tx.send(StreamChunk::Usage(self.usage.clone()));

        let mut blocks = Vec::new();
        if !self.thinking_buf.is_empty() {
            blocks.push(ContentBlock::Thinking {
                thinking: self.thinking_buf,
                signature: None,
            });
        }
        if !self.text_buf.is_empty() {
            blocks.push(ContentBlock::Text {
                text: self.text_buf,
            });
        }
        for (_, acc) in self.tool_acc {
            if acc.name.is_empty() {
                continue;
            }
            let args_str = acc.tracker.into_raw_args();
            let input: Value = serde_json::from_str(&args_str).unwrap_or_else(|_| json!({}));
            let _ = tx.send(StreamChunk::ToolCall {
                id: acc.id.clone(),
                name: acc.name.clone(),
                input: input.clone(),
            });
            blocks.push(ContentBlock::ToolUse {
                id: acc.id,
                name: acc.name,
                input,
            });
        }

        CompletionResponse {
            blocks,
            usage: self.usage,
        }
    }
}

#[async_trait]
impl LlmProvider for OpenAiProvider {
    async fn stream_complete(
        &self,
        req: &CompletionRequest,
        tx: mpsc::UnboundedSender<StreamChunk>,
    ) -> Result<CompletionResponse> {
        let url = self.completions_url();
        let body = Self::build_request_body(req);

        let resp = self
            .client
            .post(&url)
            .bearer_auth(&self.api_key)
            .header("content-type", "application/json")
            .json(&body)
            .send()
            .await
            .map_err(|e| CoreError::Provider(format!("OpenAI request failed: {e}")))?;

        if !resp.status().is_success() {
            let status = resp.status();
            let err_text = resp.text().await.unwrap_or_default();
            return Err(CoreError::Provider(format!(
                "OpenAI API error ({status}): {err_text}"
            )));
        }

        let mut parser = SseParser::new();
        let mut stream = resp.bytes_stream();
        let mut state = OpenAiSseState::default();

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
    fn converts_multimodal_tool_and_system_messages() {
        let messages = vec![
            Message::new("s1", Role::User, vec![ContentBlock::Text { text: "Hello".into() }]),
            Message::new(
                "s1",
                Role::User,
                vec![
                    ContentBlock::Text { text: "Describe".into() },
                    ContentBlock::Image {
                        media_type: "image/png".into(),
                        data_base64: Some("AAA".into()),
                        attachment_id: None,
                    },
                ],
            ),
            Message::new(
                "s1",
                Role::Assistant,
                vec![ContentBlock::ToolUse {
                    id: "call_1".into(),
                    name: "screenshot".into(),
                    input: json!({"full": true}),
                }],
            ),
            Message::new(
                "s1",
                Role::User,
                vec![ContentBlock::ToolResult {
                    tool_use_id: "call_1".into(),
                    name: "screenshot".into(),
                    content: "captured".into(),
                    is_error: false,
                    image_base64: Some("PNGDATA".into()),
                    image_media_type: Some("image/png".into()),
                }],
            ),
        ];

        let out = OpenAiProvider::convert_messages("System prompt", &messages);
        assert_eq!(out[0], json!({"role": "system", "content": "System prompt"}));
        assert_eq!(out[1], json!({"role": "user", "content": "Hello"}));
        assert_eq!(out[2]["content"][1]["image_url"]["url"], "data:image/png;base64,AAA");
        assert_eq!(out[3]["role"], "assistant");
        assert!(out[3]["content"].is_null());
        assert_eq!(out[3]["tool_calls"][0]["function"]["name"], "screenshot");
        assert_eq!(out[4]["role"], "tool");
        assert_eq!(out[4]["tool_call_id"], "call_1");
        assert_eq!(out[5]["role"], "user");
        assert_eq!(out[5]["content"][1]["image_url"]["url"], "data:image/png;base64,PNGDATA");
    }

    #[test]
    fn builds_reasoning_vs_standard_request_body_and_url() {
        let p1 = OpenAiProvider::new("k".into(), Some("http://proxy/v1/chat/completions/".into())).unwrap();
        assert_eq!(p1.completions_url(), "http://proxy/v1/chat/completions");
        let p2 = OpenAiProvider::new("k".into(), Some("http://proxy/v1/".into())).unwrap();
        assert_eq!(p2.completions_url(), "http://proxy/v1/chat/completions");

        let mut req = CompletionRequest {
            provider: ProviderKind::OpenAI,
            model: "o3".into(),
            system_prompt: String::new(),
            messages: vec![],
            tools: vec![ToolDefinition {
                name: "search".into(),
                description: "Search".into(),
                input_schema: json!({"type": "object"}),
            }],
            max_tokens: 1024,
            enable_thinking: true,
            thinking_budget: 2048,
        };
        let b_reason = OpenAiProvider::build_request_body(&req);
        assert_eq!(b_reason["max_completion_tokens"], 1024);
        assert_eq!(b_reason["reasoning_effort"], "medium");
        assert!(b_reason.get("max_tokens").is_none());
        assert_eq!(b_reason["tools"][0]["function"]["name"], "search");

        req.model = "qwen4-max".into();
        let b_std = OpenAiProvider::build_request_body(&req);
        assert_eq!(b_std["max_tokens"], 1024);
        assert!(b_std.get("max_completion_tokens").is_none());
        assert!(b_std.get("reasoning_effort").is_none());
    }

    #[tokio::test]
    async fn streams_reasoning_text_interleaved_tools_and_usage_over_http() {
        let sse = concat!(
            "data: {\"choices\":[{\"delta\":{\"role\":\"assistant\",\"content\":\"\",\"reasoning_content\":\"\"}}]}\n\n",
            "data: {\"choices\":[{\"delta\":{\"reasoning_content\":\"步骤一：\"}}]}\n\n",
            "data: {\"choices\":[{\"delta\":{\"reasoning\":\"分析\"}}]}\n\n",
            "data: {\"choices\":[{\"delta\":{\"content\":\"结果是\"}}]}\n\n",
            "data: {\"choices\":[{\"delta\":{\"content\":\"42\"}}]}\n\n",
            "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"call_a\",\"function\":{\"name\":\"read_file\",\"arguments\":\"{\\\"p\\\":\"}},{\"index\":1,\"id\":\"call_b\",\"function\":{\"name\":\"list_dir\",\"arguments\":\"{}\"}}]}}]}\n\n",
            "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"function\":{\"arguments\":\"\\\"a.txt\\\"}\"}}]}}]}\n\n",
            "data: {\"choices\":[],\"usage\":{\"prompt_tokens\":80,\"completion_tokens\":40,\"prompt_tokens_details\":{\"cached_tokens\":15},\"completion_tokens_details\":{\"reasoning_tokens\":12}}}\n\n",
            "data: [DONE]\n\n"
        );
        // Split across small chunks to test UTF-8 safety
        let chunks: Vec<Vec<u8>> = sse.as_bytes().chunks(5).map(|c| c.to_vec()).collect();
        let (base_url, handle) =
            spawn_mock_http_server("200 OK", "text/event-stream", chunks).await;

        let provider = OpenAiProvider::new("oai-secret".into(), Some(base_url)).unwrap();
        let (tx, mut rx) = mpsc::unbounded_channel();
        let req = CompletionRequest {
            provider: ProviderKind::OpenAI,
            model: "qwen4-max".into(),
            system_prompt: "sys".into(),
            messages: vec![Message::new(
                "s1",
                Role::User,
                vec![ContentBlock::Text { text: "hi".into() }],
            )],
            tools: vec![],
            max_tokens: 256,
            enable_thinking: true,
            thinking_budget: 1024,
        };

        let resp = provider.stream_complete(&req, tx).await.unwrap();
        let captured = handle.await.unwrap();
        assert!(captured.request_line.starts_with("POST /chat/completions "));
        assert!(captured.headers.contains("Bearer oai-secret"));
        assert!(captured.body.contains("\"qwen4-max\""));

        assert_eq!(resp.usage.input_tokens, 80);
        assert_eq!(resp.usage.output_tokens, 40);
        assert_eq!(resp.usage.cache_read_tokens, 15);
        assert_eq!(resp.usage.thinking_tokens, 12);
        assert_eq!(resp.blocks.len(), 4);
        assert!(matches!(&resp.blocks[0], ContentBlock::Thinking { thinking, .. } if thinking == "步骤一：分析"));
        assert!(matches!(&resp.blocks[1], ContentBlock::Text { text } if text == "结果是42"));
        assert!(matches!(&resp.blocks[2], ContentBlock::ToolUse { id, name, input } if id == "call_a" && name == "read_file" && input["p"] == "a.txt"));
        assert!(matches!(&resp.blocks[3], ContentBlock::ToolUse { id, name, .. } if id == "call_b" && name == "list_dir"));

        // Verify empty delta chunks were filtered out and tool progress was emitted
        let mut text_deltas = Vec::new();
        let mut thinking_deltas = Vec::new();
        let mut tool_progress_names = Vec::new();
        while let Ok(ch) = rx.try_recv() {
            match ch {
                StreamChunk::TextDelta(t) => text_deltas.push(t),
                StreamChunk::ThinkingDelta(t) => thinking_deltas.push(t),
                StreamChunk::ToolCallProgress { name, .. } => tool_progress_names.push(name),
                _ => {}
            }
        }
        assert!(text_deltas.iter().all(|s| !s.is_empty()));
        assert!(thinking_deltas.iter().all(|s| !s.is_empty()));
        assert_eq!(text_deltas.concat(), "结果是42");
        assert_eq!(thinking_deltas.concat(), "步骤一：分析");
        assert!(tool_progress_names.contains(&"read_file".to_string()));
        assert!(tool_progress_names.contains(&"list_dir".to_string()));
    }

    #[tokio::test]
    async fn reports_mid_stream_and_http_errors() {
        let err_sse = b"data: {\"error\":{\"message\":\"context_length_exceeded\"}}\n\n".to_vec();
        let (base_url, _h) =
            spawn_mock_http_server("200 OK", "text/event-stream", vec![err_sse]).await;
        let provider = OpenAiProvider::new("k".into(), Some(base_url)).unwrap();
        let (tx, _rx) = mpsc::unbounded_channel();
        let req = CompletionRequest {
            provider: ProviderKind::OpenAI,
            model: "qwen4-max".into(),
            system_prompt: String::new(),
            messages: vec![],
            tools: vec![],
            max_tokens: 64,
            enable_thinking: false,
            thinking_budget: 0,
        };
        let err = provider.stream_complete(&req, tx).await.unwrap_err();
        assert!(err.to_string().contains("context_length_exceeded"));

        let (base_url2, _h2) =
            spawn_mock_http_server("401 Unauthorized", "application/json", vec![b"bad key".to_vec()]).await;
        let provider2 = OpenAiProvider::new("k".into(), Some(base_url2)).unwrap();
        let (tx2, _rx2) = mpsc::unbounded_channel();
        let err2 = provider2.stream_complete(&req, tx2).await.unwrap_err();
        assert!(err2.to_string().contains("401"));
    }

    #[test]
    fn combines_tool_result_image_and_nudge_text_into_single_user_message() {
        let msgs = vec![
            Message::new(
                "s1",
                Role::Assistant,
                vec![ContentBlock::ToolUse {
                    id: "call_img".into(),
                    name: "computer_use".into(),
                    input: json!({"action": "screenshot"}),
                }],
            ),
            Message::new(
                "s1",
                Role::User,
                vec![
                    ContentBlock::ToolResult {
                        tool_use_id: "call_img".into(),
                        name: "computer_use".into(),
                        content: "captured".into(),
                        is_error: false,
                        image_base64: Some("PNGDATA".into()),
                        image_media_type: Some("image/png".into()),
                    },
                    ContentBlock::Text {
                        text: "<harness_nudge>Try another button</harness_nudge>".into(),
                    },
                ],
            ),
        ];
        let out = OpenAiProvider::convert_messages("sys", &msgs);
        // system + assistant + tool + single combined user message (NOT two consecutive user rows)
        assert_eq!(out.len(), 4);
        assert_eq!(out[2]["role"], "tool");
        assert_eq!(out[3]["role"], "user");
        let content_arr = out[3]["content"].as_array().unwrap();
        assert_eq!(content_arr.len(), 3);
        assert_eq!(content_arr[1]["type"], "image_url");
        assert!(content_arr[2]["text"].as_str().unwrap().contains("<harness_nudge>"));
    }
}
