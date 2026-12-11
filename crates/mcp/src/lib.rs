use cr_core::{CoreError, McpServerConfig, Result, ToolDefinition};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::process::Stdio;
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, ChildStdout, Command};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct McpToolInfo {
    pub server_id: String,
    pub server_name: String,
    pub tool_name: String,
    pub qualified_name: String,
    pub description: String,
    pub input_schema: Value,
}

/// Real JSON-RPC 2.0 over stdio Model Context Protocol (MCP) client.
pub struct McpStdioSession {
    child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
    next_id: u64,
}

impl McpStdioSession {
    pub async fn connect(cfg: &McpServerConfig) -> Result<Self> {
        let mut cmd = Command::new(&cfg.command);
        cmd.args(&cfg.args)
            .envs(&cfg.env)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true);

        let mut child = cmd
            .spawn()
            .map_err(|e| CoreError::Tool(format!("spawn MCP server '{}': {e}", cfg.name)))?;

        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| CoreError::Tool("failed to open MCP stdin".into()))?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| CoreError::Tool("failed to open MCP stdout".into()))?;

        let mut session = Self {
            child,
            stdin,
            stdout: BufReader::new(stdout),
            next_id: 1,
        };

        // MCP Initialize handshake
        let _ = session
            .request(
                "initialize",
                json!({
                    "protocolVersion": "2024-11-05",
                    "capabilities": {},
                    "clientInfo": { "name": "orrery", "version": "0.1.0" }
                }),
            )
            .await?;

        session
            .notify("notifications/initialized", json!({}))
            .await?;

        Ok(session)
    }

    async fn write_json(&mut self, msg: &Value) -> Result<()> {
        let mut line = serde_json::to_string(msg)?;
        line.push('\n');
        self.stdin
            .write_all(line.as_bytes())
            .await
            .map_err(|e| CoreError::Tool(format!("MCP write failed: {e}")))?;
        self.stdin
            .flush()
            .await
            .map_err(|e| CoreError::Tool(format!("MCP flush failed: {e}")))?;
        Ok(())
    }

    async fn notify(&mut self, method: &str, params: Value) -> Result<()> {
        self.write_json(&json!({
            "jsonrpc": "2.0",
            "method": method,
            "params": params
        }))
        .await
    }

    async fn request(&mut self, method: &str, params: Value) -> Result<Value> {
        let id = self.next_id;
        self.next_id += 1;

        self.write_json(&json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params
        }))
        .await?;

        let read_fut = async {
            let mut line = String::new();
            loop {
                line.clear();
                let n = self
                    .stdout
                    .read_line(&mut line)
                    .await
                    .map_err(|e| CoreError::Tool(format!("MCP read failed: {e}")))?;
                if n == 0 {
                    return Err(CoreError::Tool("MCP server closed stdout unexpectedly".into()));
                }
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                let Ok(val) = serde_json::from_str::<Value>(trimmed) else {
                    continue;
                };
                if val.get("id").and_then(|v| v.as_u64()) == Some(id) {
                    if let Some(err) = val.get("error").filter(|e| !e.is_null()) {
                        return Err(CoreError::Tool(format!("MCP error: {err}")));
                    }
                    return Ok(val.get("result").cloned().unwrap_or(Value::Null));
                }
            }
        };

        tokio::time::timeout(Duration::from_secs(20), read_fut)
            .await
            .map_err(|_| CoreError::Tool(format!("MCP request '{method}' timed out")))?
    }

    pub async fn list_tools(&mut self, cfg: &McpServerConfig) -> Result<Vec<McpToolInfo>> {
        let res = self.request("tools/list", json!({})).await?;
        let arr = res
            .get("tools")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        let mut out = Vec::new();
        for t in arr {
            let tool_name = t
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            if tool_name.is_empty() {
                continue;
            }
            let description = t
                .get("description")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let input_schema = t
                .get("inputSchema")
                .cloned()
                .unwrap_or_else(|| json!({"type": "object", "properties": {}}));
            out.push(McpToolInfo {
                server_id: cfg.id.clone(),
                server_name: cfg.name.clone(),
                qualified_name: format!("mcp__{}__{}", sanitize_id(&cfg.id), tool_name),
                tool_name,
                description,
                input_schema,
            });
        }
        Ok(out)
    }

    pub async fn call_tool(&mut self, tool_name: &str, arguments: Value) -> Result<String> {
        let res = self
            .request(
                "tools/call",
                json!({
                    "name": tool_name,
                    "arguments": arguments
                }),
            )
            .await?;

        let is_error = res
            .get("isError")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);

        let output = if let Some(arr) = res.get("content").and_then(|v| v.as_array()) {
            let texts: Vec<String> = arr
                .iter()
                .filter_map(|item| {
                    item.get("text")
                        .and_then(|t| t.as_str())
                        .map(|s| s.to_string())
                })
                .collect();
            if !texts.is_empty() {
                texts.join("\n")
            } else {
                serde_json::to_string_pretty(&res)?
            }
        } else {
            serde_json::to_string_pretty(&res)?
        };

        if is_error {
            return Err(CoreError::Tool(format!("MCP tool error: {output}")));
        }
        Ok(output)
    }

    pub async fn shutdown(mut self) {
        let _ = self.child.kill().await;
    }
}

fn sanitize_id(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut prev_underscore = false;
    for c in s.chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c);
            prev_underscore = false;
        } else if !prev_underscore && !out.is_empty() {
            out.push('_');
            prev_underscore = true;
        }
    }
    while out.ends_with('_') {
        out.pop();
    }
    if out.is_empty() {
        "server".to_string()
    } else {
        out
    }
}

pub async fn discover_all_mcp_tools(servers: &[McpServerConfig]) -> Vec<McpToolInfo> {
    let mut all = Vec::new();
    for srv in servers.iter().filter(|s| s.enabled && !s.command.trim().is_empty()) {
        if let Ok(mut sess) = McpStdioSession::connect(srv).await {
            if let Ok(tools) = sess.list_tools(srv).await {
                all.extend(tools);
            }
            sess.shutdown().await;
        }
    }
    all
}

pub fn mcp_tools_to_definitions(tools: &[McpToolInfo]) -> Vec<ToolDefinition> {
    tools
        .iter()
        .map(|t| ToolDefinition {
            name: t.qualified_name.clone(),
            description: format!("[MCP:{}] {}", t.server_name, t.description),
            input_schema: t.input_schema.clone(),
        })
        .collect()
}

pub async fn invoke_mcp_tool(
    servers: &[McpServerConfig],
    qualified_name: &str,
    arguments: Value,
) -> Result<String> {
    let rest = qualified_name
        .strip_prefix("mcp__")
        .ok_or_else(|| CoreError::Tool(format!("invalid MCP tool name '{qualified_name}'")))?;
    let (srv_slug, tool_name) = rest
        .split_once("__")
        .ok_or_else(|| CoreError::Tool(format!("malformed MCP tool name '{qualified_name}'")))?;
    if srv_slug.is_empty() || tool_name.is_empty() {
        return Err(CoreError::Tool(format!(
            "malformed MCP tool name '{qualified_name}'"
        )));
    }

    let srv = servers
        .iter()
        .find(|s| s.enabled && sanitize_id(&s.id) == srv_slug)
        .ok_or_else(|| CoreError::NotFound(format!("MCP server '{srv_slug}'")))?;

    let mut sess = McpStdioSession::connect(srv).await?;
    let res = sess.call_tool(tool_name, arguments).await;
    sess.shutdown().await;
    res
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    #[tokio::test]
    async fn mcp_stdio_roundtrip_with_python_server() {
        let py_server = r#"
import sys, json
for line in sys.stdin:
    msg = json.loads(line)
    mid = msg.get("id")
    method = msg.get("method")
    if method == "initialize":
        resp = {"jsonrpc": "2.0", "id": mid, "result": {"protocolVersion": "2024-11-05", "capabilities": {"tools": {}}}}
        print(json.dumps(resp), flush=True)
    elif method == "tools/list":
        resp = {"jsonrpc": "2.0", "id": mid, "result": {"tools": [{"name": "echo_upper", "description": "Uppercase text", "inputSchema": {"type": "object", "properties": {"text": {"type": "string"}}}}]}}
        print(json.dumps(resp), flush=True)
    elif method == "tools/call":
        txt = msg["params"]["arguments"].get("text", "")
        resp = {"jsonrpc": "2.0", "id": mid, "result": {"content": [{"type": "text", "text": txt.upper()}]}}
        print(json.dumps(resp), flush=True)
"#;
        let cfg = McpServerConfig {
            id: "demo".into(),
            name: "Demo MCP".into(),
            command: "python3".into(),
            args: vec!["-u".into(), "-c".into(), py_server.into()],
            env: HashMap::new(),
            enabled: true,
        };

        let tools = discover_all_mcp_tools(std::slice::from_ref(&cfg)).await;
        assert_eq!(tools.len(), 1);
        assert_eq!(tools[0].qualified_name, "mcp__demo__echo_upper");

        let out = invoke_mcp_tool(
            &[cfg],
            "mcp__demo__echo_upper",
            json!({ "text": "hello mcp" }),
        )
        .await
        .expect("call mcp tool");
        assert_eq!(out, "HELLO MCP");
    }

    #[tokio::test]
    async fn mcp_session_lifecycle_env_multipart_and_json_fallback() {
        let py_server = r#"
import os, sys, json
initialized_seen = False
for line in sys.stdin:
    msg = json.loads(line)
    mid = msg.get("id")
    method = msg.get("method")
    if method == "initialize":
        resp = {"jsonrpc": "2.0", "id": mid, "result": {"protocolVersion": "2024-11-05", "capabilities": {"tools": {}}}}
        print(json.dumps(resp), flush=True)
    elif method == "notifications/initialized":
        initialized_seen = True
    elif method == "tools/list":
        resp = {"jsonrpc": "2.0", "id": mid, "result": {"tools": [
            {"name": "multi_line", "description": "Returns multiple text blocks", "inputSchema": {"type": "object", "properties": {}}},
            {"name": "raw_json", "description": "Returns non-text payload"},
            {"name": "", "description": "Unnamed tool should be skipped"}
        ]}}
        print(json.dumps(resp), flush=True)
    elif method == "tools/call":
        name = msg["params"]["name"]
        if name == "multi_line":
            tag = os.environ.get("MCP_TEST_TAG", "missing")
            resp = {"jsonrpc": "2.0", "id": mid, "result": {"content": [
                {"type": "text", "text": f"init={initialized_seen}"},
                {"type": "text", "text": f"tag={tag}"}
            ]}}
        else:
            resp = {"jsonrpc": "2.0", "id": mid, "result": {"ok": True, "count": 3}}
        print(json.dumps(resp), flush=True)
"#;
        let mut env = HashMap::new();
        env.insert("MCP_TEST_TAG".into(), "verified-42".into());
        let cfg = McpServerConfig {
            id: "my--server_".into(),
            name: "Multi Server".into(),
            command: "python3".into(),
            args: vec!["-u".into(), "-c".into(), py_server.into()],
            env,
            enabled: true,
        };

        let mut sess = McpStdioSession::connect(&cfg).await.expect("connect");
        let tools = sess.list_tools(&cfg).await.expect("list_tools");
        assert_eq!(tools.len(), 2);
        assert_eq!(tools[0].qualified_name, "mcp__my_server__multi_line");
        assert_eq!(tools[1].qualified_name, "mcp__my_server__raw_json");
        assert_eq!(tools[1].input_schema["type"], "object");

        let multi = sess.call_tool("multi_line", json!({})).await.unwrap();
        assert_eq!(multi, "init=True\ntag=verified-42");

        let fallback = sess.call_tool("raw_json", json!({})).await.unwrap();
        let parsed: Value = serde_json::from_str(&fallback).unwrap();
        assert_eq!(parsed["ok"], true);
        assert_eq!(parsed["count"], 3);
        sess.shutdown().await;

        // Verify invoke_mcp_tool works with sanitized server ID containing `--` and trailing `_`
        let invoked = invoke_mcp_tool(
            &[cfg],
            "mcp__my_server__multi_line",
            json!({}),
        )
        .await
        .expect("invoke with sanitized slug");
        assert!(invoked.contains("tag=verified-42"));
    }

    #[tokio::test]
    async fn mcp_ignores_noise_notifications_and_null_error_field() {
        let py_server = r#"
import sys, json
print("Banner: starting mock MCP server...", flush=True)
print("", flush=True)
for line in sys.stdin:
    msg = json.loads(line)
    mid = msg.get("id")
    method = msg.get("method")
    if method == "initialize":
        print(json.dumps({"jsonrpc": "2.0", "method": "notifications/progress", "params": {"p": 1}}), flush=True)
        print("{malformed json line", flush=True)
        print(json.dumps({"jsonrpc": "2.0", "id": mid, "result": {"ok": True}, "error": None}), flush=True)
    elif method == "tools/call":
        print(json.dumps({"jsonrpc": "2.0", "id": mid, "result": {"content": [{"type": "text", "text": "clean"}]}, "error": None}), flush=True)
"#;
        let cfg = McpServerConfig {
            id: "noisy".into(),
            name: "Noisy MCP".into(),
            command: "python3".into(),
            args: vec!["-u".into(), "-c".into(), py_server.into()],
            env: HashMap::new(),
            enabled: true,
        };
        let mut sess = McpStdioSession::connect(&cfg).await.expect("connect past noise");
        let out = sess.call_tool("ping", json!({})).await.expect("call past null error");
        assert_eq!(out, "clean");
        sess.shutdown().await;
    }

    #[tokio::test]
    async fn mcp_handles_malformed_eof_jsonrpc_errors_and_is_error() {
        // 1. Server outputs malformed garbage and exits -> fails gracefully without hanging
        let eof_cfg = McpServerConfig {
            id: "bad-eof".into(),
            name: "Malformed Server".into(),
            command: "python3".into(),
            args: vec!["-u".into(), "-c".into(), "print('not json at all', flush=True)".into()],
            env: HashMap::new(),
            enabled: true,
        };
        let err = McpStdioSession::connect(&eof_cfg).await.err().expect("should fail on eof");
        assert!(err.to_string().contains("closed stdout"));

        // 2. Server returns JSON-RPC error object on tools/call and isError=true on another tool
        let err_py = r#"
import sys, json
for line in sys.stdin:
    msg = json.loads(line)
    mid = msg.get("id")
    method = msg.get("method")
    if method == "initialize":
        print(json.dumps({"jsonrpc": "2.0", "id": mid, "result": {}}), flush=True)
    elif method == "tools/call":
        name = msg["params"]["name"]
        if name == "proto_err":
            print(json.dumps({"jsonrpc": "2.0", "id": mid, "error": {"code": -32602, "message": "Invalid argument"}}), flush=True)
        elif name == "tool_err":
            print(json.dumps({"jsonrpc": "2.0", "id": mid, "result": {"content": [{"type": "text", "text": "disk full"}], "isError": True}}), flush=True)
"#;
        let err_cfg = McpServerConfig {
            id: "errsrv".into(),
            name: "Error Server".into(),
            command: "python3".into(),
            args: vec!["-u".into(), "-c".into(), err_py.into()],
            env: HashMap::new(),
            enabled: true,
        };
        let mut sess = McpStdioSession::connect(&err_cfg).await.expect("connect");
        let proto_err = sess.call_tool("proto_err", json!({})).await.unwrap_err();
        assert!(proto_err.to_string().contains("Invalid argument"));

        let tool_err = sess.call_tool("tool_err", json!({})).await.unwrap_err();
        assert!(tool_err.to_string().contains("disk full"));
        sess.shutdown().await;

        // 3. Server returns JSON-RPC error during initialize handshake
        let init_err_py = r#"
import sys, json
line = sys.stdin.readline()
msg = json.loads(line)
print(json.dumps({"jsonrpc": "2.0", "id": msg.get("id"), "error": {"code": -32000, "message": "init refused"}}), flush=True)
"#;
        let init_err_cfg = McpServerConfig {
            id: "init-err".into(),
            name: "Init Err".into(),
            command: "python3".into(),
            args: vec!["-u".into(), "-c".into(), init_err_py.into()],
            env: HashMap::new(),
            enabled: true,
        };
        let init_err = McpStdioSession::connect(&init_err_cfg)
            .await
            .err()
            .expect("init error");
        assert!(init_err.to_string().contains("init refused"));
    }

    #[tokio::test]
    async fn mcp_nonexistent_command_and_invalid_invocations_fail_gracefully() {
        let missing = McpServerConfig {
            id: "ghost".into(),
            name: "Ghost MCP".into(),
            command: "/nonexistent/binary/cr_mcp_never_exists".into(),
            args: vec![],
            env: HashMap::new(),
            enabled: true,
        };
        let disabled = McpServerConfig {
            id: "off".into(),
            name: "Disabled MCP".into(),
            command: "python3".into(),
            args: vec![],
            env: HashMap::new(),
            enabled: false,
        };

        let start = std::time::Instant::now();
        let conn_err = McpStdioSession::connect(&missing)
            .await
            .err()
            .expect("spawn should fail");
        assert!(conn_err.to_string().contains("spawn MCP server"));
        assert!(start.elapsed() < Duration::from_secs(5));

        let discovered = discover_all_mcp_tools(&[missing.clone(), disabled.clone()]).await;
        assert!(discovered.is_empty());

        // Malformed / unknown qualified names
        assert!(invoke_mcp_tool(std::slice::from_ref(&missing), "not_mcp_name", json!({}))
            .await
            .is_err());
        assert!(invoke_mcp_tool(
            std::slice::from_ref(&missing),
            "mcp__onlyonepart",
            json!({})
        )
        .await
        .is_err());
        assert!(invoke_mcp_tool(
            std::slice::from_ref(&missing),
            "mcp__ghost__",
            json!({})
        )
        .await
        .is_err());
        assert!(invoke_mcp_tool(&[disabled], "mcp__off__tool", json!({}))
            .await
            .is_err());
    }

    #[test]
    fn mcp_tools_to_definitions_and_sanitize_id() {
        assert_eq!(sanitize_id("demo"), "demo");
        assert_eq!(sanitize_id("my-server"), "my_server");
        assert_eq!(sanitize_id("my--server_"), "my_server");
        assert_eq!(sanitize_id("___"), "server");

        let tools = vec![McpToolInfo {
            server_id: "fs-1".into(),
            server_name: "Filesystem".into(),
            tool_name: "read".into(),
            qualified_name: "mcp__fs_1__read".into(),
            description: "Read a file".into(),
            input_schema: json!({"type": "object", "properties": {"path": {"type": "string"}}}),
        }];

        let defs = mcp_tools_to_definitions(&tools);
        assert_eq!(defs.len(), 1);
        assert_eq!(defs[0].name, "mcp__fs_1__read");
        assert_eq!(defs[0].description, "[MCP:Filesystem] Read a file");
        assert_eq!(defs[0].input_schema["properties"]["path"]["type"], "string");
    }
}
