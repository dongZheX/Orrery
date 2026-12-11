use crate::{
    shared_stream_http_client, CompletionRequest, CompletionResponse, LlmProvider, SseParser,
    StreamChunk,
};
use async_trait::async_trait;
use cr_core::{ContentBlock, CoreError, Message, Result, Role, TokenUsage};
use futures::StreamExt;
use reqwest::Client;
use serde_json::{json, Value};
use tokio::sync::mpsc;

pub struct GeminiProvider {
    client: Client,
    api_key: String,
    base_url: String,
}

impl GeminiProvider {
    pub fn new(api_key: String, base_url: Option<String>) -> Result<Self> {
        let client = shared_stream_http_client()?;
        let base_url = base_url
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "https://generativelanguage.googleapis.com".into());
        Ok(Self {
            client,
            api_key,
            base_url: base_url.trim_end_matches('/').to_string(),
        })
    }

    fn convert_contents(messages: &[Message]) -> Vec<Value> {
        let mut out: Vec<Value> = Vec::new();
        for msg in messages {
            let role = match msg.role {
                Role::User => "user",
                Role::Assistant => "model",
                Role::System => continue,
            };
            let mut parts = Vec::new();
            for block in &msg.blocks {
                match block {
                    ContentBlock::Text { text } if !text.is_empty() => {
                        parts.push(json!({ "text": text }));
                    }
                    ContentBlock::Image {
                        media_type,
                        data_base64: Some(b64),
                        ..
                    } => {
                        parts.push(json!({
                            "inlineData": {
                                "mimeType": media_type,
                                "data": b64
                            }
                        }));
                    }
                    ContentBlock::ToolUse { name, input, .. } => {
                        parts.push(json!({
                            "functionCall": {
                                "name": name,
                                "args": input
                            }
                        }));
                    }
                    ContentBlock::ToolResult {
                        name,
                        content,
                        image_base64,
                        image_media_type,
                        ..
                    } => {
                        let fn_name = if name.is_empty() { "tool" } else { name.as_str() };
                        parts.push(json!({
                            "functionResponse": {
                                "name": fn_name,
                                "response": { "result": content }
                            }
                        }));
                        if let Some(b64) = image_base64 {
                            let mime = image_media_type.as_deref().unwrap_or("image/png");
                            parts.push(json!({
                                "inlineData": {
                                    "mimeType": mime,
                                    "data": b64
                                }
                            }));
                        }
                    }
                    _ => {}
                }
            }
            if !parts.is_empty() {
                // Gemini requires strict user/model alternation; merge consecutive same-role rows.
                if let Some(prev) = out.last_mut()
                    && prev.get("role").and_then(|r| r.as_str()) == Some(role)
                    && let Some(prev_parts) = prev.get_mut("parts").and_then(|p| p.as_array_mut())
                {
                    prev_parts.extend(parts);
                } else {
                    out.push(json!({ "role": role, "parts": parts }));
                }
            }
        }
        out
    }

    fn stream_url(&self, model: &str) -> String {
        if self.base_url.ends_with("/v1beta") {
            format!(
                "{}/models/{model}:streamGenerateContent?alt=sse&key={}",
                self.base_url, self.api_key
            )
        } else {
            format!(
                "{}/v1beta/models/{model}:streamGenerateContent?alt=sse&key={}",
                self.base_url, self.api_key
            )
        }
    }

    fn sanitize_schema_for_gemini(schema: &Value) -> Value {
        match schema {
            Value::Object(map) => {
                let mut out = serde_json::Map::new();
                for (k, v) in map {
                    if k == "additionalProperties" || k == "$schema" {
                        continue;
                    }
                    out.insert(k.clone(), Self::sanitize_schema_for_gemini(v));
                }
                Value::Object(out)
            }
            Value::Array(arr) => Value::Array(
                arr.iter()
                    .map(Self::sanitize_schema_for_gemini)
                    .collect(),
            ),
            other => other.clone(),
        }
    }

    fn build_request_body(req: &CompletionRequest) -> Value {
        let mut gen_config = json!({
            "maxOutputTokens": req.max_tokens
        });
        let model_lc = req.model.to_lowercase();
        if req.enable_thinking && (model_lc.contains("2.5") || model_lc.contains("thinking")) {
            gen_config["thinkingConfig"] = json!({
                "includeThoughts": true,
                "thinkingBudget": req.thinking_budget
            });
        }

        let mut body = json!({
            "contents": Self::convert_contents(&req.messages),
            "generationConfig": gen_config,
        });

        if !req.system_prompt.trim().is_empty() {
            body["systemInstruction"] = json!({
                "parts": [{ "text": req.system_prompt }]
            });
        }

        if !req.tools.is_empty() {
            let decls: Vec<Value> = req
                .tools
                .iter()
                .map(|t| {
                    json!({
                        "name": t.name,
                        "description": t.description,
                        "parameters": Self::sanitize_schema_for_gemini(&t.input_schema)
                    })
                })
                .collect();
            body["tools"] = json!([{ "functionDeclarations": decls }]);
        }

        body
    }
}

#[derive(Default)]
struct GeminiSseState {
    text_buf: String,
    thinking_buf: String,
    tool_blocks: Vec<ContentBlock>,
    usage: TokenUsage,
}

impl GeminiSseState {
    fn handle_payload(
        &mut self,
        payload: &str,
        tx: &mpsc::UnboundedSender<StreamChunk>,
    ) -> Result<()> {
        let Ok(val) = serde_json::from_str::<Value>(payload) else {
            return Ok(());
        };

        if let Some(err) = val.get("error").filter(|v| !v.is_null()) {
            let msg = err
                .get("message")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
                .unwrap_or_else(|| err.to_string());
            return Err(CoreError::Provider(format!("Gemini streaming error: {msg}")));
        }

        if let Some(u) = val.get("usageMetadata") {
            self.usage.input_tokens = u
                .get("promptTokenCount")
                .and_then(|v| v.as_u64())
                .unwrap_or(self.usage.input_tokens);
            self.usage.output_tokens = u
                .get("candidatesTokenCount")
                .and_then(|v| v.as_u64())
                .unwrap_or(self.usage.output_tokens);
            self.usage.thinking_tokens = u
                .get("thoughtsTokenCount")
                .and_then(|v| v.as_u64())
                .unwrap_or(self.usage.thinking_tokens);
            self.usage.cache_read_tokens = u
                .get("cachedContentTokenCount")
                .and_then(|v| v.as_u64())
                .unwrap_or(self.usage.cache_read_tokens);
        }

        if let Some(parts) = val
            .pointer("/candidates/0/content/parts")
            .and_then(|v| v.as_array())
        {
            for part in parts {
                let is_thought = part
                    .get("thought")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false);
                if let Some(text) = part.get("text").and_then(|v| v.as_str())
                    && !text.is_empty()
                {
                    if is_thought {
                        self.thinking_buf.push_str(text);
                        let _ = tx.send(StreamChunk::ThinkingDelta(text.to_string()));
                    } else {
                        self.text_buf.push_str(text);
                        let _ = tx.send(StreamChunk::TextDelta(text.to_string()));
                    }
                }
                if let Some(fc) = part.get("functionCall") {
                    let name = fc
                        .get("name")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string();
                    if name.is_empty() {
                        continue;
                    }
                    let input = fc.get("args").cloned().unwrap_or_else(|| json!({}));
                    let id = format!("gemini_call_{}", uuid::Uuid::new_v4().simple());
                    let _ = tx.send(StreamChunk::ToolCall {
                        id: id.clone(),
                        name: name.clone(),
                        input: input.clone(),
                    });
                    self.tool_blocks
                        .push(ContentBlock::ToolUse { id, name, input });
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
        blocks.extend(self.tool_blocks);

        CompletionResponse {
            blocks,
            usage: self.usage,
        }
    }
}

#[async_trait]
impl LlmProvider for GeminiProvider {
    async fn stream_complete(
        &self,
        req: &CompletionRequest,
        tx: mpsc::UnboundedSender<StreamChunk>,
    ) -> Result<CompletionResponse> {
        let url = self.stream_url(&req.model);
        let body = Self::build_request_body(req);

        let resp = self
            .client
            .post(&url)
            .header("content-type", "application/json")
            .json(&body)
            .send()
            .await
            .map_err(|e| CoreError::Provider(format!("Gemini request failed: {e}")))?;

        if !resp.status().is_success() {
            let status = resp.status();
            let err_text = resp.text().await.unwrap_or_default();
            return Err(CoreError::Provider(format!(
                "Gemini API error ({status}): {err_text}"
            )));
        }

        let mut parser = SseParser::new();
        let mut stream = resp.bytes_stream();
        let mut state = GeminiSseState::default();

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
    fn converts_contents_and_sanitizes_schema() {
        let messages = vec![
            Message::new("s1", Role::System, vec![ContentBlock::Text { text: "ignored".into() }]),
            Message::new(
                "s1",
                Role::User,
                vec![
                    ContentBlock::Text { text: "Inspect".into() },
                    ContentBlock::Image {
                        media_type: "image/webp".into(),
                        data_base64: Some("WEBP".into()),
                        attachment_id: None,
                    },
                ],
            ),
            Message::new(
                "s1",
                Role::Assistant,
                vec![ContentBlock::ToolUse {
                    id: "g1".into(),
                    name: "get_weather".into(),
                    input: json!({"city": "Beijing"}),
                }],
            ),
            Message::new(
                "s1",
                Role::User,
                vec![ContentBlock::ToolResult {
                    tool_use_id: "g1".into(),
                    name: String::new(),
                    content: "Sunny 22C".into(),
                    is_error: false,
                    image_base64: Some("SHOT".into()),
                    image_media_type: None,
                }],
            ),
        ];

        let contents = GeminiProvider::convert_contents(&messages);
        assert_eq!(contents.len(), 3);
        assert_eq!(contents[0]["role"], "user");
        assert_eq!(contents[0]["parts"][1]["inlineData"]["mimeType"], "image/webp");
        assert_eq!(contents[1]["role"], "model");
        assert_eq!(contents[1]["parts"][0]["functionCall"]["name"], "get_weather");
        assert_eq!(contents[2]["parts"][0]["functionResponse"]["name"], "tool");
        assert_eq!(contents[2]["parts"][1]["inlineData"]["mimeType"], "image/png");

        let dirty_schema = json!({
            "$schema": "http://json-schema.org/draft-07/schema#",
            "type": "object",
            "additionalProperties": false,
            "properties": {
                "nested": {
                    "type": "object",
                    "additionalProperties": true
                },
                "items": [{ "$schema": "drop", "type": "string" }]
            }
        });
        let clean = GeminiProvider::sanitize_schema_for_gemini(&dirty_schema);
        assert!(clean.get("$schema").is_none());
        assert!(clean.get("additionalProperties").is_none());
        assert!(clean["properties"]["nested"].get("additionalProperties").is_none());
        assert!(clean["properties"]["items"][0].get("$schema").is_none());
    }

    #[test]
    fn builds_request_body_and_normalizes_v1beta_url() {
        let g1 = GeminiProvider::new("key1".into(), Some("https://proxy.test/v1beta/".into())).unwrap();
        assert_eq!(
            g1.stream_url("gemini-2.5-pro"),
            "https://proxy.test/v1beta/models/gemini-2.5-pro:streamGenerateContent?alt=sse&key=key1"
        );
        let g2 = GeminiProvider::new("key2".into(), None).unwrap();
        assert_eq!(
            g2.stream_url("gemini-2.5-flash"),
            "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse&key=key2"
        );

        let mut req = CompletionRequest {
            provider: ProviderKind::Gemini,
            model: "gemini-2.5-pro".into(),
            system_prompt: "Be concise".into(),
            messages: vec![],
            tools: vec![ToolDefinition {
                name: "lookup".into(),
                description: "Lookup".into(),
                input_schema: json!({"type": "object", "additionalProperties": false}),
            }],
            max_tokens: 512,
            enable_thinking: true,
            thinking_budget: 4096,
        };
        let b25 = GeminiProvider::build_request_body(&req);
        assert_eq!(b25["generationConfig"]["thinkingConfig"]["thinkingBudget"], 4096);
        assert_eq!(b25["systemInstruction"]["parts"][0]["text"], "Be concise");
        assert!(b25["tools"][0]["functionDeclarations"][0]["parameters"].get("additionalProperties").is_none());

        req.model = "gemini-2.0-flash".into();
        let b20 = GeminiProvider::build_request_body(&req);
        assert!(b20["generationConfig"].get("thinkingConfig").is_none());
    }

    #[tokio::test]
    async fn streams_thoughts_text_function_calls_and_usage_over_http() {
        let sse = concat!(
            "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"先思考\",\"thought\":true}]}}]}\n\n",
            "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"最终答案\"},{\"functionCall\":{\"name\":\"memory_save\",\"args\":{\"content\":\"Rust\"}}}]}}],\"usageMetadata\":{\"promptTokenCount\":50,\"candidatesTokenCount\":25,\"thoughtsTokenCount\":10,\"cachedContentTokenCount\":5}}\n\n"
        );
        let chunks: Vec<Vec<u8>> = sse.as_bytes().chunks(6).map(|c| c.to_vec()).collect();
        let (base_url, handle) =
            spawn_mock_http_server("200 OK", "text/event-stream", chunks).await;

        let provider = GeminiProvider::new("gem-key".into(), Some(base_url)).unwrap();
        let (tx, mut rx) = mpsc::unbounded_channel();
        let req = CompletionRequest {
            provider: ProviderKind::Gemini,
            model: "gemini-2.5-pro".into(),
            system_prompt: String::new(),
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
        assert!(captured.request_line.contains("/v1beta/models/gemini-2.5-pro:streamGenerateContent?alt=sse&key=gem-key"));
        assert!(captured.body.contains("\"thinkingConfig\""));

        assert_eq!(resp.usage.input_tokens, 50);
        assert_eq!(resp.usage.output_tokens, 25);
        assert_eq!(resp.usage.thinking_tokens, 10);
        assert_eq!(resp.usage.cache_read_tokens, 5);
        assert_eq!(resp.blocks.len(), 3);
        assert!(matches!(&resp.blocks[0], ContentBlock::Thinking { thinking, .. } if thinking == "先思考"));
        assert!(matches!(&resp.blocks[1], ContentBlock::Text { text } if text == "最终答案"));
        assert!(matches!(&resp.blocks[2], ContentBlock::ToolUse { name, input, .. } if name == "memory_save" && input["content"] == "Rust"));

        let mut saw_thought = false;
        let mut saw_text = false;
        let mut saw_tool = false;
        while let Ok(ch) = rx.try_recv() {
            match ch {
                StreamChunk::ThinkingDelta(t) if t == "先思考" => saw_thought = true,
                StreamChunk::TextDelta(t) if t == "最终答案" => saw_text = true,
                StreamChunk::ToolCall { name, .. } if name == "memory_save" => saw_tool = true,
                _ => {}
            }
        }
        assert!(saw_thought && saw_text && saw_tool);
    }

    #[tokio::test]
    async fn handles_mid_stream_and_http_errors() {
        let err_sse = b"data: {\"error\":{\"code\":429,\"message\":\"quota exhausted\"}}\n\n".to_vec();
        let (base_url, _h) =
            spawn_mock_http_server("200 OK", "text/event-stream", vec![err_sse]).await;
        let provider = GeminiProvider::new("k".into(), Some(base_url)).unwrap();
        let (tx, _rx) = mpsc::unbounded_channel();
        let req = CompletionRequest {
            provider: ProviderKind::Gemini,
            model: "gemini-2.5-flash".into(),
            system_prompt: String::new(),
            messages: vec![],
            tools: vec![],
            max_tokens: 64,
            enable_thinking: false,
            thinking_budget: 0,
        };
        let err = provider.stream_complete(&req, tx).await.unwrap_err();
        assert!(err.to_string().contains("quota exhausted"));

        let (base_url2, _h2) =
            spawn_mock_http_server("400 Bad Request", "application/json", vec![b"bad req".to_vec()]).await;
        let provider2 = GeminiProvider::new("k".into(), Some(base_url2)).unwrap();
        let (tx2, _rx2) = mpsc::unbounded_channel();
        let err2 = provider2.stream_complete(&req, tx2).await.unwrap_err();
        assert!(err2.to_string().contains("400"));
    }

    #[test]
    fn merges_consecutive_same_role_contents_for_strict_alternation() {
        let msgs = vec![
            Message::new("s1", Role::User, vec![ContentBlock::Text { text: "go".into() }]),
            Message::new(
                "s1",
                Role::Assistant,
                vec![ContentBlock::ToolUse {
                    id: "g1".into(),
                    name: "read".into(),
                    input: json!({"path": "a.rs"}),
                }],
            ),
            Message::new(
                "s1",
                Role::User,
                vec![ContentBlock::ToolResult {
                    tool_use_id: "g1".into(),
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
                vec![ContentBlock::Text { text: "steer text".into() }],
            ),
        ];
        let contents = GeminiProvider::convert_contents(&msgs);
        assert_eq!(contents.len(), 3);
        assert_eq!(contents[2]["role"], "user");
        let parts = contents[2]["parts"].as_array().unwrap();
        assert_eq!(parts.len(), 2);
        assert!(parts[0].get("functionResponse").is_some());
        assert_eq!(parts[1]["text"], "steer text");
    }
}
