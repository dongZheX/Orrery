//! Agent Client Protocol (ACP) stdio JSON-RPC 2.0 client, harness registry, and session pool.
//!
//! Enables Orrery to drive external ACP-compatible coding & agent harnesses such as
//! Antigravity (`agy acp`), Gemini CLI (`gemini --acp`), Claude Code (`claude-code-acp`),
//! OpenAI Codex (`codex-acp`), OpenCode (`opencode acp`), or any custom stdio ACP server.

use cr_core::{AcpHarnessConfig, ChecklistItem, TokenUsage};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use std::future::Future;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::process::Stdio;
use std::sync::atomic::{AtomicI64, AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;
use thiserror::Error;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::{mpsc, oneshot, Mutex};
use tracing::{debug, warn};

const CLIENT_NAME: &str = "Orrery";
const CLIENT_VERSION: &str = env!("CARGO_PKG_VERSION");
const PROTOCOL_VERSION: u64 = 1;
const STDERR_RING_CAP: usize = 40;

#[derive(Debug, Error)]
pub enum AcpError {
    #[error("ACP binary not found: {0}")]
    BinaryNotFound(String),
    #[error("Failed to spawn ACP harness `{command}`: {source}")]
    Spawn {
        command: String,
        #[source]
        source: std::io::Error,
    },
    #[error("ACP IO error: {0}")]
    Io(#[from] std::io::Error),
    #[error("ACP protocol error: {0}")]
    Protocol(String),
    #[error("ACP RPC error ({code}): {message}")]
    Rpc { code: i64, message: String },
    #[error("ACP request timed out after {0}s")]
    Timeout(u64),
    #[error("ACP harness process exited unexpectedly{0}")]
    ProcessExited(String),
    #[error("ACP turn cancelled")]
    Cancelled,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AcpHarnessDescriptor {
    pub id: String,
    pub name: String,
    pub description: String,
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub env: HashMap<String, String>,
    pub builtin: bool,
    pub available: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resolved_path: Option<String>,
    pub enabled: bool,
    pub auto_approve: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub install_hint: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AcpModelOption {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AcpModeOption {
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AcpInitializeInfo {
    pub protocol_version: u64,
    pub server_name: String,
    pub server_version: String,
    pub supports_load_session: bool,
    pub supports_images: bool,
    #[serde(default)]
    pub auth_methods: Vec<String>,
    #[serde(default)]
    pub available_models: Vec<AcpModelOption>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub current_model_id: Option<String>,
    #[serde(default)]
    pub available_modes: Vec<AcpModeOption>,
}

#[derive(Debug, Clone)]
pub struct AcpPermissionOption {
    pub option_id: String,
    pub name: String,
    pub kind: String,
}

#[derive(Debug, Clone)]
pub struct AcpPermissionRequest {
    pub tool_name: String,
    pub title: String,
    pub summary: String,
    pub details: String,
    pub options: Vec<AcpPermissionOption>,
}

#[derive(Debug, Clone)]
pub enum AcpPermissionDecision {
    Selected(String),
    Cancelled,
}

pub type AcpPermissionHandler = Arc<
    dyn Fn(AcpPermissionRequest) -> Pin<Box<dyn Future<Output = AcpPermissionDecision> + Send>>
        + Send
        + Sync,
>;

#[derive(Debug, Clone)]
pub enum AcpPromptContent {
    Text(String),
    Image {
        mime_type: String,
        data_base64: String,
    },
}

impl AcpPromptContent {
    fn to_json(&self) -> Value {
        match self {
            AcpPromptContent::Text(text) => json!({
                "type": "text",
                "text": text,
            }),
            AcpPromptContent::Image {
                mime_type,
                data_base64,
            } => json!({
                "type": "image",
                "mimeType": mime_type,
                "data": data_base64,
            }),
        }
    }
}

#[derive(Debug, Clone)]
pub enum AcpEvent {
    TextDelta(String),
    ThoughtDelta(String),
    ToolCallStart {
        id: String,
        name: String,
        kind: Option<String>,
        input: Value,
    },
    ToolCallUpdate {
        id: String,
        name: Option<String>,
        status: Option<String>,
        output: Option<String>,
        is_error: bool,
    },
    PlanUpdate(Vec<ChecklistItem>),
    SessionTitle(String),
    Usage(TokenUsage),
    Status(String),
}

#[derive(Debug, Clone, Default)]
pub struct AcpPromptOutcome {
    pub stop_reason: String,
    pub usage: Option<TokenUsage>,
}

/// Build an enriched PATH suitable for macOS/Linux `.app` bundles launched from Finder/Spotlight.
pub fn enriched_search_dirs() -> Vec<PathBuf> {
    let mut dirs_list: Vec<PathBuf> = Vec::new();
    let mut push_unique = |p: PathBuf| {
        if !p.as_os_str().is_empty() && !dirs_list.iter().any(|existing| existing == &p) {
            dirs_list.push(p);
        }
    };

    if let Ok(path_env) = std::env::var("PATH") {
        for part in std::env::split_paths(&path_env) {
            push_unique(part);
        }
    }

    if let Some(home) = dirs::home_dir() {
        for rel in [
            ".local/bin",
            ".opencode/bin",
            ".cargo/bin",
            ".npm-global/bin",
            ".volta/bin",
            ".bun/bin",
            "bin",
        ] {
            push_unique(home.join(rel));
        }

        // Check NVM node bins if present
        let nvm_dir = home.join(".nvm/versions/node");
        if let Ok(entries) = std::fs::read_dir(nvm_dir) {
            let mut versions: Vec<PathBuf> = entries
                .flatten()
                .map(|e| e.path().join("bin"))
                .filter(|p| p.is_dir())
                .collect();
            versions.sort();
            versions.reverse();
            for v in versions {
                push_unique(v);
            }
        }
    }

    for sys in [
        "/opt/homebrew/bin",
        "/opt/homebrew/sbin",
        "/usr/local/bin",
        "/usr/bin",
        "/bin",
    ] {
        push_unique(PathBuf::from(sys));
    }

    dirs_list
}

pub fn enriched_path_env() -> String {
    let paths = enriched_search_dirs();
    std::env::join_paths(paths)
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|_| std::env::var("PATH").unwrap_or_default())
}

pub fn resolve_binary(cmd: &str) -> Option<PathBuf> {
    let trimmed = cmd.trim();
    if trimmed.is_empty() {
        return None;
    }

    // Expand leading ~/
    let expanded = if let Some(rest) = trimmed.strip_prefix("~/") {
        dirs::home_dir()
            .map(|h| h.join(rest))
            .unwrap_or_else(|| PathBuf::from(trimmed))
    } else {
        PathBuf::from(trimmed)
    };

    if expanded.components().count() > 1 || expanded.is_absolute() {
        return is_executable_file(&expanded).then_some(expanded);
    }

    for dir in enriched_search_dirs() {
        let candidate = dir.join(trimmed);
        if is_executable_file(&candidate) {
            return Some(candidate);
        }
    }

    None
}

fn is_executable_file(path: &Path) -> bool {
    let Ok(meta) = std::fs::metadata(path) else {
        return false;
    };
    if !meta.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        meta.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        true
    }
}

/// Discover built-in ACP harnesses installed on this machine and merge user overrides/custom configs.
pub fn discover_acp_harnesses(custom: &[AcpHarnessConfig]) -> Vec<AcpHarnessDescriptor> {
    let custom_map: HashMap<&str, &AcpHarnessConfig> =
        custom.iter().map(|c| (c.id.as_str(), c)).collect();

    let mut result: Vec<AcpHarnessDescriptor> = Vec::new();
    let mut seen_ids: Vec<String> = Vec::new();

    // 1. Antigravity CLI (`agy acp`)
    let agy_bin = resolve_binary("agy");
    result.push(merge_builtin_preset(
        AcpHarnessDescriptor {
            id: "agy".into(),
            name: "Antigravity (agy)".into(),
            description: "Google Antigravity CLI 原生 ACP 协议引擎（多模型 / 子 Agent / 完整工具链）".into(),
            command: "agy".into(),
            args: vec!["acp".into()],
            env: HashMap::new(),
            builtin: true,
            available: agy_bin.is_some(),
            resolved_path: agy_bin.map(|p| p.to_string_lossy().into_owned()),
            enabled: true,
            auto_approve: false,
            default_model: None,
            install_hint: Some("安装 Antigravity CLI 并确保 `agy` 在 PATH 中".into()),
        },
        custom_map.get("agy").copied(),
    ));
    seen_ids.push("agy".into());

    // 2. Gemini CLI (`gemini --acp`)
    let gemini_bin = resolve_binary("gemini");
    result.push(merge_builtin_preset(
        AcpHarnessDescriptor {
            id: "gemini".into(),
            name: "Gemini CLI".into(),
            description: "Google Gemini CLI 原生 ACP 协议引擎".into(),
            command: "gemini".into(),
            args: vec!["--acp".into()],
            env: HashMap::new(),
            builtin: true,
            available: gemini_bin.is_some(),
            resolved_path: gemini_bin.map(|p| p.to_string_lossy().into_owned()),
            enabled: true,
            auto_approve: false,
            default_model: None,
            install_hint: Some("npm i -g @google/gemini-cli".into()),
        },
        custom_map.get("gemini").copied(),
    ));
    seen_ids.push("gemini".into());

    // 3. Claude Code (`claude-code-acp` or `npx -y @zed-industries/claude-code-acp`)
    let claude_acp_direct = resolve_binary("claude-code-acp");
    let claude_cli = resolve_binary("claude");
    let npx_bin = resolve_binary("npx");
    let (claude_cmd, claude_args, claude_avail, claude_path) = if let Some(bin) = claude_acp_direct
    {
        (
            "claude-code-acp".into(),
            Vec::new(),
            true,
            Some(bin.to_string_lossy().into_owned()),
        )
    } else if claude_cli.is_some() && npx_bin.is_some() {
        (
            "npx".into(),
            vec!["-y".into(), "@zed-industries/claude-code-acp".into()],
            true,
            npx_bin.as_ref().map(|p| p.to_string_lossy().into_owned()),
        )
    } else {
        (
            "npx".into(),
            vec!["-y".into(), "@zed-industries/claude-code-acp".into()],
            false,
            None,
        )
    };
    result.push(merge_builtin_preset(
        AcpHarnessDescriptor {
            id: "claude-code".into(),
            name: "Claude Code".into(),
            description: "Anthropic Claude Code 通过 ACP 适配器接入（完整文件/终端工具链）".into(),
            command: claude_cmd,
            args: claude_args,
            env: HashMap::new(),
            builtin: true,
            available: claude_avail,
            resolved_path: claude_path,
            enabled: true,
            auto_approve: false,
            default_model: None,
            install_hint: Some("npm i -g @anthropic-ai/claude-code @zed-industries/claude-code-acp".into()),
        },
        custom_map.get("claude-code").copied(),
    ));
    seen_ids.push("claude-code".into());

    // 4. OpenAI Codex (`codex-acp` or `npx -y @zed-industries/codex-acp`)
    let codex_acp_direct = resolve_binary("codex-acp");
    let codex_cli = resolve_binary("codex");
    let (codex_cmd, codex_args, codex_avail, codex_path) = if let Some(bin) = codex_acp_direct {
        (
            "codex-acp".into(),
            Vec::new(),
            true,
            Some(bin.to_string_lossy().into_owned()),
        )
    } else if codex_cli.is_some() && npx_bin.is_some() {
        (
            "npx".into(),
            vec!["-y".into(), "@zed-industries/codex-acp".into()],
            true,
            npx_bin.as_ref().map(|p| p.to_string_lossy().into_owned()),
        )
    } else {
        (
            "npx".into(),
            vec!["-y".into(), "@zed-industries/codex-acp".into()],
            false,
            None,
        )
    };
    result.push(merge_builtin_preset(
        AcpHarnessDescriptor {
            id: "codex".into(),
            name: "Codex CLI".into(),
            description: "OpenAI Codex CLI 通过 ACP 协议适配器接入".into(),
            command: codex_cmd,
            args: codex_args,
            env: HashMap::new(),
            builtin: true,
            available: codex_avail,
            resolved_path: codex_path,
            enabled: true,
            auto_approve: false,
            default_model: None,
            install_hint: Some("npm i -g @openai/codex @zed-industries/codex-acp".into()),
        },
        custom_map.get("codex").copied(),
    ));
    seen_ids.push("codex".into());

    // 5. OpenCode (`opencode acp`)
    let opencode_bin = resolve_binary("opencode");
    result.push(merge_builtin_preset(
        AcpHarnessDescriptor {
            id: "opencode".into(),
            name: "OpenCode".into(),
            description: "OpenCode 开源多模型编码 Harness（原生 ACP）".into(),
            command: "opencode".into(),
            args: vec!["acp".into()],
            env: HashMap::new(),
            builtin: true,
            available: opencode_bin.is_some(),
            resolved_path: opencode_bin.map(|p| p.to_string_lossy().into_owned()),
            enabled: true,
            auto_approve: false,
            default_model: None,
            install_hint: Some("curl -fsSL https://opencode.ai/install | bash".into()),
        },
        custom_map.get("opencode").copied(),
    ));
    seen_ids.push("opencode".into());

    // 6. User-defined custom harnesses
    for cfg in custom {
        if seen_ids.iter().any(|id| id == &cfg.id) {
            continue;
        }
        let resolved = resolve_binary(&cfg.command);
        result.push(AcpHarnessDescriptor {
            id: cfg.id.clone(),
            name: if cfg.name.trim().is_empty() {
                cfg.id.clone()
            } else {
                cfg.name.clone()
            },
            description: cfg
                .description
                .clone()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| format!("自定义 ACP Harness ({})", cfg.command)),
            command: cfg.command.clone(),
            args: cfg.args.clone(),
            env: cfg.env.clone(),
            builtin: false,
            available: resolved.is_some(),
            resolved_path: resolved.map(|p| p.to_string_lossy().into_owned()),
            enabled: cfg.enabled,
            auto_approve: cfg.auto_approve,
            default_model: cfg.default_model.clone(),
            install_hint: None,
        });
    }

    result
}

fn merge_builtin_preset(
    mut base: AcpHarnessDescriptor,
    override_cfg: Option<&AcpHarnessConfig>,
) -> AcpHarnessDescriptor {
    if let Some(cfg) = override_cfg {
        if !cfg.name.trim().is_empty() {
            base.name = cfg.name.clone();
        }
        if !cfg.command.trim().is_empty() {
            base.command = cfg.command.clone();
            let resolved = resolve_binary(&cfg.command);
            base.available = resolved.is_some();
            base.resolved_path = resolved.map(|p| p.to_string_lossy().into_owned());
        }
        if !cfg.args.is_empty() {
            base.args = cfg.args.clone();
        }
        if !cfg.env.is_empty() {
            base.env = cfg.env.clone();
        }
        base.enabled = cfg.enabled;
        base.auto_approve = cfg.auto_approve;
        if cfg.default_model.is_some() {
            base.default_model = cfg.default_model.clone();
        }
        if let Some(desc) = &cfg.description {
            if !desc.trim().is_empty() {
                base.description = desc.clone();
            }
        }
    }
    base
}

/// Live stdio JSON-RPC 2.0 ACP client connected to a single child process.
pub struct AcpClient {
    stdin: Arc<Mutex<ChildStdin>>,
    pending: Arc<Mutex<HashMap<i64, oneshot::Sender<Result<Value, AcpError>>>>>,
    active_events: Arc<Mutex<Option<mpsc::UnboundedSender<AcpEvent>>>>,
    permission_handler: Arc<Mutex<Option<AcpPermissionHandler>>>,
    auto_approve: Arc<AtomicBool>,
    next_id: AtomicI64,
    stderr_tail: Arc<Mutex<VecDeque<String>>>,
    alive: Arc<AtomicBool>,
    _child: Mutex<Child>,
}

impl AcpClient {
    pub async fn connect(
        descriptor: &AcpHarnessDescriptor,
        cwd: &Path,
        auto_approve: bool,
        permission_handler: Option<AcpPermissionHandler>,
    ) -> Result<(Arc<Self>, AcpInitializeInfo), AcpError> {
        let resolved_bin = resolve_binary(&descriptor.command)
            .ok_or_else(|| AcpError::BinaryNotFound(descriptor.command.clone()))?;

        let mut cmd = Command::new(&resolved_bin);
        cmd.args(&descriptor.args)
            .current_dir(cwd)
            .env("PATH", enriched_path_env())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);

        for (k, v) in &descriptor.env {
            cmd.env(k, v);
        }

        let mut child = cmd.spawn().map_err(|source| AcpError::Spawn {
            command: resolved_bin.to_string_lossy().into_owned(),
            source,
        })?;

        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| AcpError::Protocol("failed to capture ACP child stdin".into()))?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| AcpError::Protocol("failed to capture ACP child stdout".into()))?;
        let stderr = child
            .stderr
            .take()
            .ok_or_else(|| AcpError::Protocol("failed to capture ACP child stderr".into()))?;

        let stdin_arc = Arc::new(Mutex::new(stdin));
        let pending: Arc<Mutex<HashMap<i64, oneshot::Sender<Result<Value, AcpError>>>>> =
            Arc::new(Mutex::new(HashMap::new()));
        let active_events: Arc<Mutex<Option<mpsc::UnboundedSender<AcpEvent>>>> =
            Arc::new(Mutex::new(None));
        let perm_arc = Arc::new(Mutex::new(permission_handler));
        let auto_approve_arc = Arc::new(AtomicBool::new(auto_approve || descriptor.auto_approve));
        let stderr_tail = Arc::new(Mutex::new(VecDeque::with_capacity(STDERR_RING_CAP)));
        let alive = Arc::new(AtomicBool::new(true));

        // Drain stderr into bounded ring buffer
        {
            let tail = stderr_tail.clone();
            tokio::spawn(async move {
                let mut reader = BufReader::new(stderr).lines();
                while let Ok(Some(line)) = reader.next_line().await {
                    let trimmed = line.trim();
                    if !trimmed.is_empty() {
                        debug!(target: "cr_acp::stderr", "{trimmed}");
                        let mut guard = tail.lock().await;
                        if guard.len() >= STDERR_RING_CAP {
                            guard.pop_front();
                        }
                        guard.push_back(trimmed.to_string());
                    }
                }
            });
        }

        // Main stdout JSON-RPC reader loop
        {
            let pending_clone = pending.clone();
            let events_clone = active_events.clone();
            let stdin_clone = stdin_arc.clone();
            let perm_clone = perm_arc.clone();
            let auto_clone = auto_approve_arc.clone();
            let stderr_clone = stderr_tail.clone();
            let alive_clone = alive.clone();
            let cwd_buf = cwd.to_path_buf();

            tokio::spawn(async move {
                let mut lines = BufReader::new(stdout).lines();
                while let Ok(Some(line)) = lines.next_line().await {
                    let trimmed = line.trim();
                    if trimmed.is_empty() {
                        continue;
                    }
                    let msg: Value = match serde_json::from_str(trimmed) {
                        Ok(v) => v,
                        Err(_) => {
                            debug!(target: "cr_acp::stdout", "non-JSON stdout line: {}", trimmed);
                            continue;
                        }
                    };

                    let has_method = msg.get("method").and_then(|v| v.as_str()).is_some();
                    let has_id = msg.get("id").is_some() && !msg["id"].is_null();

                    if has_method && has_id {
                        // Bidirectional server -> client JSON-RPC request!
                        let req_id = msg["id"].clone();
                        let method = msg["method"].as_str().unwrap_or_default().to_string();
                        let params = msg.get("params").cloned().unwrap_or(Value::Null);
                        let stdin_reply = stdin_clone.clone();
                        let perm_reply = perm_clone.clone();
                        let auto_reply = auto_clone.clone();
                        let cwd_reply = cwd_buf.clone();

                        tokio::spawn(async move {
                            let response = handle_server_request(
                                &method,
                                params,
                                &cwd_reply,
                                auto_reply.load(Ordering::Relaxed),
                                perm_reply,
                            )
                            .await;
                            let frame = match response {
                                Ok(result) => json!({
                                    "jsonrpc": "2.0",
                                    "id": req_id,
                                    "result": result,
                                }),
                                Err((code, message)) => json!({
                                    "jsonrpc": "2.0",
                                    "id": req_id,
                                    "error": {
                                        "code": code,
                                        "message": message,
                                    },
                                }),
                            };
                            if let Err(err) = write_json_line(&stdin_reply, &frame).await {
                                warn!("Failed writing ACP response for `{method}`: {err}");
                            }
                        });
                    } else if has_id {
                        // Response to a client -> server request
                        if let Some(id) = msg["id"].as_i64() {
                            let tx = pending_clone.lock().await.remove(&id);
                            if let Some(tx) = tx {
                                if let Some(err) = msg.get("error").filter(|v| !v.is_null()) {
                                    let code = err
                                        .get("code")
                                        .and_then(|v| v.as_i64())
                                        .unwrap_or(-32000);
                                    let message = err
                                        .get("message")
                                        .and_then(|v| v.as_str())
                                        .unwrap_or("Unknown ACP error")
                                        .to_string();
                                    let _ = tx.send(Err(AcpError::Rpc { code, message }));
                                } else {
                                    let res = msg.get("result").cloned().unwrap_or(Value::Null);
                                    let _ = tx.send(Ok(res));
                                }
                            }
                        }
                    } else if has_method {
                        // Notification from server
                        let method = msg["method"].as_str().unwrap_or_default();
                        if method == "session/update" {
                            if let Some(params) = msg.get("params") {
                                let events = parse_session_update(params);
                                if !events.is_empty() {
                                    let guard = events_clone.lock().await;
                                    if let Some(tx) = guard.as_ref() {
                                        for ev in events {
                                            let _ = tx.send(ev);
                                        }
                                    }
                                }
                            }
                        }
                    }
                }

                alive_clone.store(false, Ordering::SeqCst);
                let tail_text = {
                    let guard = stderr_clone.lock().await;
                    if guard.is_empty() {
                        String::new()
                    } else {
                        let joined: Vec<String> = guard.iter().cloned().collect();
                        format!(": {}", joined.join(" | "))
                    }
                };

                let mut map = pending_clone.lock().await;
                for (_, tx) in map.drain() {
                    let _ = tx.send(Err(AcpError::ProcessExited(tail_text.clone())));
                }
            });
        }

        let client = Arc::new(Self {
            stdin: stdin_arc,
            pending,
            active_events,
            permission_handler: perm_arc,
            auto_approve: auto_approve_arc,
            next_id: AtomicI64::new(1),
            stderr_tail,
            alive,
            _child: Mutex::new(child),
        });

        let init_res = client
            .request(
                "initialize",
                json!({
                    "protocolVersion": PROTOCOL_VERSION,
                    "clientCapabilities": {
                        "fs": {
                            "readTextFile": true,
                            "writeTextFile": true,
                        },
                        "terminal": false,
                    },
                    "clientInfo": {
                        "name": CLIENT_NAME,
                        "version": CLIENT_VERSION,
                    },
                }),
                Duration::from_secs(25),
            )
            .await?;

        let init_info = parse_initialize_result(&init_res);
        Ok((client, init_info))
    }

    pub fn is_alive(&self) -> bool {
        self.alive.load(Ordering::SeqCst)
    }

    pub fn set_auto_approve(&self, allow: bool) {
        self.auto_approve.store(allow, Ordering::Relaxed);
    }

    pub async fn set_permission_handler(&self, handler: Option<AcpPermissionHandler>) {
        *self.permission_handler.lock().await = handler;
    }

    pub async fn stderr_summary(&self) -> String {
        let guard = self.stderr_tail.lock().await;
        guard.iter().cloned().collect::<Vec<_>>().join("\n")
    }

    pub async fn request(
        &self,
        method: &str,
        params: Value,
        timeout: Duration,
    ) -> Result<Value, AcpError> {
        let id = self.next_id.fetch_add(1, Ordering::SeqCst);
        let (tx, rx) = oneshot::channel();
        self.pending.lock().await.insert(id, tx);

        let frame = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params,
        });

        if let Err(err) = write_json_line(&self.stdin, &frame).await {
            self.pending.lock().await.remove(&id);
            return Err(err);
        }

        match tokio::time::timeout(timeout, rx).await {
            Ok(Ok(res)) => res,
            Ok(Err(_)) => Err(AcpError::ProcessExited(format!(
                ": {}",
                self.stderr_summary().await
            ))),
            Err(_) => {
                self.pending.lock().await.remove(&id);
                Err(AcpError::Timeout(timeout.as_secs()))
            }
        }
    }

    pub async fn notify(&self, method: &str, params: Value) -> Result<(), AcpError> {
        let frame = json!({
            "jsonrpc": "2.0",
            "method": method,
            "params": params,
        });
        write_json_line(&self.stdin, &frame).await
    }

    pub async fn new_session(
        &self,
        cwd: &Path,
        model_override: Option<&str>,
    ) -> Result<(String, Vec<AcpModelOption>, Option<String>, Vec<AcpModeOption>), AcpError> {
        let res = self
            .request(
                "session/new",
                json!({
                    "cwd": cwd.to_string_lossy(),
                    "mcpServers": [],
                }),
                Duration::from_secs(30),
            )
            .await?;

        let session_id = res
            .get("sessionId")
            .or_else(|| res.get("session_id"))
            .and_then(|v| v.as_str())
            .ok_or_else(|| AcpError::Protocol("session/new response missing sessionId".into()))?
            .to_string();

        let (models, current_model_id) = parse_models(&res);
        let modes = parse_modes(&res);

        if let Some(model_id) = model_override.map(str::trim).filter(|s| !s.is_empty()) {
            // Optional best-effort model switch via ACP `session/set_model`
            let _ = self
                .request(
                    "session/set_model",
                    json!({
                        "sessionId": session_id,
                        "modelId": model_id,
                    }),
                    Duration::from_secs(10),
                )
                .await;
        }

        Ok((session_id, models, current_model_id, modes))
    }

    pub async fn prompt(
        &self,
        acp_session_id: &str,
        prompt: Vec<AcpPromptContent>,
        event_tx: mpsc::UnboundedSender<AcpEvent>,
    ) -> Result<AcpPromptOutcome, AcpError> {
        *self.active_events.lock().await = Some(event_tx);

        let prompt_json: Vec<Value> = prompt.iter().map(AcpPromptContent::to_json).collect();
        let res = self
            .request(
                "session/prompt",
                json!({
                    "sessionId": acp_session_id,
                    "prompt": prompt_json,
                }),
                Duration::from_secs(1800),
            )
            .await;

        *self.active_events.lock().await = None;

        let val = res?;
        let stop_reason = val
            .get("stopReason")
            .or_else(|| val.get("stop_reason"))
            .and_then(|v| v.as_str())
            .unwrap_or("end_turn")
            .to_string();

        let usage = val.get("usage").and_then(parse_usage_obj);

        if stop_reason.eq_ignore_ascii_case("cancelled") {
            return Err(AcpError::Cancelled);
        }

        Ok(AcpPromptOutcome { stop_reason, usage })
    }

    pub async fn cancel(&self, acp_session_id: &str) -> Result<(), AcpError> {
        self.notify(
            "session/cancel",
            json!({
                "sessionId": acp_session_id,
            }),
        )
        .await
    }
}

async fn write_json_line(stdin: &Arc<Mutex<ChildStdin>>, value: &Value) -> Result<(), AcpError> {
    let mut line = serde_json::to_string(value)
        .map_err(|e| AcpError::Protocol(format!("JSON serialize failed: {e}")))?;
    line.push('\n');
    let mut guard = stdin.lock().await;
    guard.write_all(line.as_bytes()).await?;
    guard.flush().await?;
    Ok(())
}

async fn handle_server_request(
    method: &str,
    params: Value,
    cwd: &Path,
    auto_approve: bool,
    permission_handler: Arc<Mutex<Option<AcpPermissionHandler>>>,
) -> Result<Value, (i64, String)> {
    match method {
        "session/request_permission" => {
            let options = parse_permission_options(params.get("options"));
            if auto_approve {
                if let Some(opt_id) = pick_allow_option(&options) {
                    return Ok(json!({
                        "outcome": {
                            "outcome": "selected",
                            "optionId": opt_id,
                        }
                    }));
                }
            }

            let req = parse_permission_request(&params, options);
            let handler = permission_handler.lock().await.clone();
            if let Some(cb) = handler {
                match cb(req).await {
                    AcpPermissionDecision::Selected(option_id) => Ok(json!({
                        "outcome": {
                            "outcome": "selected",
                            "optionId": option_id,
                        }
                    })),
                    AcpPermissionDecision::Cancelled => Ok(json!({
                        "outcome": {
                            "outcome": "cancelled",
                        }
                    })),
                }
            } else {
                // No interactive UI callback attached; fall back to cancelled for safety
                Ok(json!({
                    "outcome": {
                        "outcome": "cancelled",
                    }
                }))
            }
        }
        "fs/read_text_file" => {
            let path_str = params
                .get("path")
                .and_then(|v| v.as_str())
                .ok_or_else(|| (-32602, "fs/read_text_file missing `path`".to_string()))?;
            let path = resolve_fs_path(cwd, path_str);
            let content = tokio::fs::read_to_string(&path)
                .await
                .map_err(|e| (-32001, format!("Failed to read `{}`: {e}", path.display())))?;

            let line_opt = params.get("line").and_then(|v| v.as_u64());
            let limit_opt = params.get("limit").and_then(|v| v.as_u64());
            let sliced = if line_opt.is_some() || limit_opt.is_some() {
                let start = line_opt.unwrap_or(1).saturating_sub(1) as usize;
                let lines: Vec<&str> = content.lines().collect();
                let end = match limit_opt {
                    Some(lim) => (start + lim as usize).min(lines.len()),
                    None => lines.len(),
                };
                if start >= lines.len() {
                    String::new()
                } else {
                    lines[start..end].join("\n")
                }
            } else {
                content
            };

            Ok(json!({ "content": sliced }))
        }
        "fs/write_text_file" => {
            let path_str = params
                .get("path")
                .and_then(|v| v.as_str())
                .ok_or_else(|| (-32602, "fs/write_text_file missing `path`".to_string()))?;
            let content = params
                .get("content")
                .and_then(|v| v.as_str())
                .ok_or_else(|| (-32602, "fs/write_text_file missing `content`".to_string()))?;
            let path = resolve_fs_path(cwd, path_str);
            if let Some(parent) = path.parent() {
                let _ = tokio::fs::create_dir_all(parent).await;
            }
            tokio::fs::write(&path, content)
                .await
                .map_err(|e| (-32002, format!("Failed to write `{}`: {e}", path.display())))?;
            Ok(json!({}))
        }
        other => Err((-32601, format!("Method not supported by Orrery ACP client: {other}"))),
    }
}

fn resolve_fs_path(cwd: &Path, raw: &str) -> PathBuf {
    let p = PathBuf::from(raw);
    if p.is_absolute() {
        p
    } else {
        cwd.join(p)
    }
}

fn parse_permission_options(val: Option<&Value>) -> Vec<AcpPermissionOption> {
    let Some(arr) = val.and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    arr.iter()
        .filter_map(|item| {
            let option_id = item
                .get("optionId")
                .or_else(|| item.get("option_id"))
                .or_else(|| item.get("id"))
                .and_then(|v| v.as_str())?
                .to_string();
            let name = item
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or(&option_id)
                .to_string();
            let kind = item
                .get("kind")
                .and_then(|v| v.as_str())
                .unwrap_or("allow_once")
                .to_string();
            Some(AcpPermissionOption {
                option_id,
                name,
                kind,
            })
        })
        .collect()
}

pub fn pick_allow_option(options: &[AcpPermissionOption]) -> Option<String> {
    options
        .iter()
        .find(|o| o.kind == "allow_once")
        .or_else(|| options.iter().find(|o| o.kind == "allow_always"))
        .or_else(|| {
            options
                .iter()
                .find(|o| o.kind.to_lowercase().contains("allow"))
        })
        .or_else(|| options.first())
        .map(|o| o.option_id.clone())
}

pub fn pick_reject_option(options: &[AcpPermissionOption]) -> Option<String> {
    options
        .iter()
        .find(|o| o.kind == "reject_once")
        .or_else(|| options.iter().find(|o| o.kind == "reject_always"))
        .or_else(|| {
            options
                .iter()
                .find(|o| o.kind.to_lowercase().contains("reject") || o.kind.to_lowercase().contains("deny"))
        })
        .map(|o| o.option_id.clone())
}

fn parse_permission_request(params: &Value, options: Vec<AcpPermissionOption>) -> AcpPermissionRequest {
    let tool_call = params
        .get("toolCall")
        .or_else(|| params.get("tool_call"))
        .unwrap_or(&Value::Null);

    let title = tool_call
        .get("title")
        .and_then(|v| v.as_str())
        .unwrap_or("ACP 工具权限请求")
        .to_string();
    let kind = tool_call
        .get("kind")
        .and_then(|v| v.as_str())
        .unwrap_or("tool");
    let tool_name = format!("acp:{kind}");

    let raw_input = tool_call
        .get("rawInput")
        .or_else(|| tool_call.get("raw_input"));
    let details = match raw_input {
        Some(v) if !v.is_null() => serde_json::to_string_pretty(v).unwrap_or_else(|_| v.to_string()),
        _ => serde_json::to_string_pretty(tool_call).unwrap_or_default(),
    };

    AcpPermissionRequest {
        tool_name,
        title: title.clone(),
        summary: title,
        details,
        options,
    }
}

fn parse_initialize_result(val: &Value) -> AcpInitializeInfo {
    let protocol_version = val
        .get("protocolVersion")
        .or_else(|| val.get("protocol_version"))
        .and_then(|v| v.as_u64())
        .unwrap_or(PROTOCOL_VERSION);

    let agent_info = val
        .get("agentInfo")
        .or_else(|| val.get("agent_info"))
        .unwrap_or(&Value::Null);
    let server_name = agent_info
        .get("name")
        .and_then(|v| v.as_str())
        .unwrap_or("ACP Agent")
        .to_string();
    let server_version = agent_info
        .get("version")
        .and_then(|v| v.as_str())
        .unwrap_or("unknown")
        .to_string();

    let caps = val
        .get("agentCapabilities")
        .or_else(|| val.get("agent_capabilities"))
        .unwrap_or(&Value::Null);
    let supports_load_session = caps
        .get("loadSession")
        .or_else(|| caps.get("load_session"))
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let supports_images = caps
        .get("promptCapabilities")
        .or_else(|| caps.get("prompt_capabilities"))
        .and_then(|p| p.get("image"))
        .and_then(|v| v.as_bool())
        .unwrap_or(false);

    let auth_methods = val
        .get("authMethods")
        .or_else(|| val.get("auth_methods"))
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|m| {
                    m.get("name")
                        .or_else(|| m.get("id"))
                        .and_then(|v| v.as_str())
                        .map(String::from)
                })
                .collect()
        })
        .unwrap_or_default();

    AcpInitializeInfo {
        protocol_version,
        server_name,
        server_version,
        supports_load_session,
        supports_images,
        auth_methods,
        available_models: Vec::new(),
        current_model_id: None,
        available_modes: Vec::new(),
    }
}

fn parse_models(val: &Value) -> (Vec<AcpModelOption>, Option<String>) {
    let models_obj = val.get("models").unwrap_or(&Value::Null);
    let current = models_obj
        .get("currentModelId")
        .or_else(|| models_obj.get("current_model_id"))
        .and_then(|v| v.as_str())
        .map(String::from);

    let list = models_obj
        .get("availableModels")
        .or_else(|| models_obj.get("available_models"))
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|m| {
                    let id = m
                        .get("modelId")
                        .or_else(|| m.get("model_id"))
                        .or_else(|| m.get("id"))
                        .and_then(|v| v.as_str())?
                        .to_string();
                    let name = m
                        .get("name")
                        .and_then(|v| v.as_str())
                        .unwrap_or(&id)
                        .to_string();
                    Some(AcpModelOption { id, name })
                })
                .collect()
        })
        .unwrap_or_default();

    (list, current)
}

fn parse_modes(val: &Value) -> Vec<AcpModeOption> {
    val.get("modes")
        .and_then(|m| m.get("availableModes").or_else(|| m.get("available_modes")))
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|m| {
                    let id = m.get("id").and_then(|v| v.as_str())?.to_string();
                    let name = m
                        .get("name")
                        .and_then(|v| v.as_str())
                        .unwrap_or(&id)
                        .to_string();
                    let description = m
                        .get("description")
                        .and_then(|v| v.as_str())
                        .map(String::from);
                    Some(AcpModeOption {
                        id,
                        name,
                        description,
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

fn parse_usage_obj(u: &Value) -> Option<TokenUsage> {
    let input = u
        .get("inputTokens")
        .or_else(|| u.get("input_tokens"))
        .or_else(|| u.get("used"))
        .and_then(|v| v.as_u64())
        .unwrap_or(0);
    let output = u
        .get("outputTokens")
        .or_else(|| u.get("output_tokens"))
        .and_then(|v| v.as_u64())
        .unwrap_or(0);
    let cache_read = u
        .get("cachedReadTokens")
        .or_else(|| u.get("cached_read_tokens"))
        .and_then(|v| v.as_u64())
        .unwrap_or(0);
    let cache_write = u
        .get("cachedWriteTokens")
        .or_else(|| u.get("cached_write_tokens"))
        .and_then(|v| v.as_u64())
        .unwrap_or(0);
    let thinking = u
        .get("thoughtTokens")
        .or_else(|| u.get("thought_tokens"))
        .and_then(|v| v.as_u64())
        .unwrap_or(0);

    if input == 0 && output == 0 && thinking == 0 {
        return None;
    }

    Some(TokenUsage {
        input_tokens: input,
        output_tokens: output,
        cache_read_tokens: cache_read,
        cache_write_tokens: cache_write,
        thinking_tokens: thinking,
    })
}

fn extract_content_text(content: &Value) -> String {
    if let Some(s) = content.as_str() {
        return s.to_string();
    }
    if let Some(obj) = content.as_object() {
        if let Some(text) = obj.get("text").and_then(|v| v.as_str()) {
            return text.to_string();
        }
        if let Some(inner) = obj.get("content") {
            return extract_content_text(inner);
        }
    }
    if let Some(arr) = content.as_array() {
        let parts: Vec<String> = arr
            .iter()
            .map(extract_content_text)
            .filter(|s| !s.is_empty())
            .collect();
        return parts.join("\n");
    }
    String::new()
}

fn parse_session_update(params: &Value) -> Vec<AcpEvent> {
    let update = params.get("update").unwrap_or(params);
    let kind = update
        .get("sessionUpdate")
        .or_else(|| update.get("session_update"))
        .or_else(|| update.get("type"))
        .and_then(|v| v.as_str())
        .unwrap_or_default();

    let mut out = Vec::new();
    match kind {
        "agent_message_chunk" => {
            if let Some(content) = update.get("content") {
                let text = extract_content_text(content);
                if !text.is_empty() {
                    out.push(AcpEvent::TextDelta(text));
                }
            }
        }
        "agent_thought_chunk" => {
            if let Some(content) = update.get("content") {
                let text = extract_content_text(content);
                if !text.is_empty() {
                    out.push(AcpEvent::ThoughtDelta(text));
                }
            }
        }
        "tool_call" => {
            let id = update
                .get("toolCallId")
                .or_else(|| update.get("tool_call_id"))
                .and_then(|v| v.as_str())
                .unwrap_or("acp-tool")
                .to_string();
            let title = update
                .get("title")
                .or_else(|| update.get("name"))
                .and_then(|v| v.as_str())
                .unwrap_or("tool")
                .to_string();
            let tool_kind = update
                .get("kind")
                .and_then(|v| v.as_str())
                .map(String::from);
            let input = update
                .get("rawInput")
                .or_else(|| update.get("raw_input"))
                .cloned()
                .unwrap_or_else(|| json!({}));
            out.push(AcpEvent::ToolCallStart {
                id,
                name: title,
                kind: tool_kind,
                input,
            });
        }
        "tool_call_update" => {
            let id = update
                .get("toolCallId")
                .or_else(|| update.get("tool_call_id"))
                .and_then(|v| v.as_str())
                .unwrap_or("acp-tool")
                .to_string();
            let name = update
                .get("title")
                .or_else(|| update.get("name"))
                .and_then(|v| v.as_str())
                .map(String::from);
            let status = update
                .get("status")
                .and_then(|v| v.as_str())
                .map(String::from);
            let is_error = matches!(
                status.as_deref(),
                Some("failed") | Some("error") | Some("cancelled")
            );
            let output = update
                .get("rawOutput")
                .or_else(|| update.get("raw_output"))
                .and_then(|v| {
                    if v.is_null() {
                        None
                    } else if let Some(s) = v.as_str() {
                        Some(s.to_string())
                    } else {
                        Some(serde_json::to_string_pretty(v).unwrap_or_else(|_| v.to_string()))
                    }
                })
                .or_else(|| {
                    update
                        .get("content")
                        .map(extract_content_text)
                        .filter(|s| !s.is_empty())
                });

            out.push(AcpEvent::ToolCallUpdate {
                id,
                name,
                status,
                output,
                is_error,
            });
        }
        "plan" => {
            if let Some(entries) = update.get("entries").and_then(|v| v.as_array()) {
                let items: Vec<ChecklistItem> = entries
                    .iter()
                    .enumerate()
                    .filter_map(|(idx, entry)| {
                        let title = entry
                            .get("content")
                            .or_else(|| entry.get("title"))
                            .and_then(|v| v.as_str())?
                            .to_string();
                        let raw_status = entry
                            .get("status")
                            .and_then(|v| v.as_str())
                            .unwrap_or("pending");
                        let status = match raw_status {
                            "completed" | "done" => "done",
                            "in_progress" | "running" => "in_progress",
                            "failed" | "error" => "failed",
                            _ => "pending",
                        }
                        .to_string();
                        Some(ChecklistItem {
                            id: format!("acp-plan-{idx}"),
                            title,
                            status,
                        })
                    })
                    .collect();
                if !items.is_empty() {
                    out.push(AcpEvent::PlanUpdate(items));
                }
            }
        }
        "session_info_update" => {
            if let Some(title) = update.get("title").and_then(|v| v.as_str()) {
                let trimmed = title.trim();
                if !trimmed.is_empty() {
                    out.push(AcpEvent::SessionTitle(trimmed.to_string()));
                }
            }
        }
        "usage_update" => {
            if let Some(usage) = parse_usage_obj(update) {
                out.push(AcpEvent::Usage(usage));
            }
        }
        "current_mode_update" => {
            if let Some(mode_id) = update
                .get("currentModeId")
                .or_else(|| update.get("current_mode_id"))
                .and_then(|v| v.as_str())
            {
                out.push(AcpEvent::Status(format!("ACP 模式已切换：{mode_id}")));
            }
        }
        _ => {}
    }

    out
}

/// Persistent warm ACP session bound to a single Orrery `session_id`.
pub struct AcpManagedSession {
    pub harness_id: String,
    pub workspace_dir: PathBuf,
    pub client: Arc<AcpClient>,
    pub acp_session_id: String,
    pub init_info: AcpInitializeInfo,
    pub turn_lock: Mutex<()>,
}

/// Pool keeping warm ACP child processes per Orrery session so multi-turn chats keep full context.
#[derive(Default)]
pub struct AcpSessionPool {
    sessions: Mutex<HashMap<String, Arc<AcpManagedSession>>>,
}

impl AcpSessionPool {
    pub fn new() -> Self {
        Self {
            sessions: Mutex::new(HashMap::new()),
        }
    }

    /// Reuse an existing warm ACP process for `orrery_session_id`, or spawn & initialize a fresh one.
    pub async fn get_or_spawn(
        &self,
        orrery_session_id: &str,
        descriptor: &AcpHarnessDescriptor,
        workspace_dir: &Path,
        auto_approve: bool,
        permission_handler: Option<AcpPermissionHandler>,
    ) -> Result<Arc<AcpManagedSession>, AcpError> {
        {
            let guard = self.sessions.lock().await;
            if let Some(existing) = guard.get(orrery_session_id) {
                if existing.harness_id == descriptor.id
                    && existing.workspace_dir == workspace_dir
                    && existing.client.is_alive()
                {
                    existing.client.set_auto_approve(auto_approve || descriptor.auto_approve);
                    existing
                        .client
                        .set_permission_handler(permission_handler)
                        .await;
                    return Ok(existing.clone());
                }
            }
        }

        // Drop stale/different session if any
        self.close_session(orrery_session_id).await;

        let (client, mut init_info) =
            AcpClient::connect(descriptor, workspace_dir, auto_approve, permission_handler).await?;
        let (acp_session_id, models, current_model, modes) = client
            .new_session(workspace_dir, descriptor.default_model.as_deref())
            .await?;

        init_info.available_models = models;
        init_info.current_model_id = current_model;
        init_info.available_modes = modes;

        let managed = Arc::new(AcpManagedSession {
            harness_id: descriptor.id.clone(),
            workspace_dir: workspace_dir.to_path_buf(),
            client,
            acp_session_id,
            init_info,
            turn_lock: Mutex::new(()),
        });

        self.sessions
            .lock()
            .await
            .insert(orrery_session_id.to_string(), managed.clone());

        Ok(managed)
    }

    pub async fn cancel_session(&self, orrery_session_id: &str) -> Result<bool, AcpError> {
        let managed = {
            let guard = self.sessions.lock().await;
            guard.get(orrery_session_id).cloned()
        };
        if let Some(m) = managed {
            m.client.cancel(&m.acp_session_id).await?;
            Ok(true)
        } else {
            Ok(false)
        }
    }

    pub async fn close_session(&self, orrery_session_id: &str) {
        let _removed = self.sessions.lock().await.remove(orrery_session_id);
        // Dropping `AcpManagedSession` -> `AcpClient` -> `Child` with `kill_on_drop(true)` kills the child cleanly.
    }

    /// Run a one-shot handshake + `session/new` probe to verify an ACP harness works end-to-end.
    pub async fn probe_harness(
        descriptor: &AcpHarnessDescriptor,
        cwd: &Path,
    ) -> Result<AcpInitializeInfo, AcpError> {
        let (client, mut init_info) = AcpClient::connect(descriptor, cwd, true, None).await?;
        if let Ok((_sid, models, current_model, modes)) = client.new_session(cwd, None).await {
            init_info.available_models = models;
            init_info.current_model_id = current_model;
            init_info.available_modes = modes;
        }
        drop(client);
        Ok(init_info)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;

    fn mock_acp_descriptor(script_path: &Path) -> AcpHarnessDescriptor {
        AcpHarnessDescriptor {
            id: "mock-acp".into(),
            name: "Mock ACP".into(),
            description: "Test mock ACP server".into(),
            command: "python3".into(),
            args: vec!["-u".into(), script_path.to_string_lossy().into_owned()],
            env: HashMap::new(),
            builtin: false,
            available: true,
            resolved_path: None,
            enabled: true,
            auto_approve: false,
            default_model: None,
            install_hint: None,
        }
    }

    fn write_mock_acp_server(dir: &Path) -> PathBuf {
        let script = dir.join("mock_acp.py");
        let code = r#"
import json, sys

for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    msg = json.loads(line)
    method = msg.get("method")
    req_id = msg.get("id")
    params = msg.get("params") or {}

    def send(obj):
        sys.stdout.write(json.dumps(obj) + "\n")
        sys.stdout.flush()

    if method == "initialize":
        send({
            "jsonrpc": "2.0",
            "id": req_id,
            "result": {
                "protocolVersion": 1,
                "agentInfo": {"name": "Mock ACP Server", "version": "1.2.3"},
                "agentCapabilities": {"loadSession": True, "promptCapabilities": {"image": True}},
            }
        })
    elif method == "session/new":
        send({
            "jsonrpc": "2.0",
            "id": req_id,
            "result": {
                "sessionId": "acp-sess-42",
                "models": {
                    "availableModels": [{"modelId": "mock-pro", "name": "Mock Pro"}],
                    "currentModelId": "mock-pro",
                },
            }
        })
    elif method == "session/prompt":
        sid = params.get("sessionId")
        prompt_text = params.get("prompt", [{}])[0].get("text", "")

        # 1. Thought chunk
        send({
            "jsonrpc": "2.0",
            "method": "session/update",
            "params": {
                "sessionId": sid,
                "update": {
                    "sessionUpdate": "agent_thought_chunk",
                    "content": {"type": "text", "text": "Thinking about " + prompt_text},
                }
            }
        })

        # 2. Plan update
        send({
            "jsonrpc": "2.0",
            "method": "session/update",
            "params": {
                "sessionId": sid,
                "update": {
                    "sessionUpdate": "plan",
                    "entries": [
                        {"content": "Inspect workspace", "status": "completed"},
                        {"content": "Answer user", "status": "in_progress"},
                    ]
                }
            }
        })

        # 3. Request permission from client
        send({
            "jsonrpc": "2.0",
            "id": 9001,
            "method": "session/request_permission",
            "params": {
                "sessionId": sid,
                "toolCall": {
                    "toolCallId": "tc-1",
                    "title": "Read greeting file",
                    "kind": "read",
                    "rawInput": {"path": "hello.txt"}
                },
                "options": [
                    {"optionId": "allow-1", "name": "Allow once", "kind": "allow_once"},
                    {"optionId": "reject-1", "name": "Reject", "kind": "reject_once"},
                ]
            }
        })
        perm_resp = json.loads(sys.stdin.readline())
        outcome = perm_resp.get("result", {}).get("outcome", {})
        chosen = outcome.get("optionId", "cancelled")

        # 4. Call fs/read_text_file on client
        send({
            "jsonrpc": "2.0",
            "id": 9002,
            "method": "fs/read_text_file",
            "params": {"path": "hello.txt"}
        })
        fs_resp = json.loads(sys.stdin.readline())
        file_content = fs_resp.get("result", {}).get("content", "")

        # 5. Tool call start & update
        send({
            "jsonrpc": "2.0",
            "method": "session/update",
            "params": {
                "sessionId": sid,
                "update": {
                    "sessionUpdate": "tool_call",
                    "toolCallId": "tc-1",
                    "title": "read_file",
                    "kind": "read",
                    "rawInput": {"path": "hello.txt"}
                }
            }
        })
        send({
            "jsonrpc": "2.0",
            "method": "session/update",
            "params": {
                "sessionId": sid,
                "update": {
                    "sessionUpdate": "tool_call_update",
                    "toolCallId": "tc-1",
                    "status": "completed",
                    "rawOutput": file_content
                }
            }
        })

        # 6. Message chunks
        send({
            "jsonrpc": "2.0",
            "method": "session/update",
            "params": {
                "sessionId": sid,
                "update": {
                    "sessionUpdate": "agent_message_chunk",
                    "content": {"type": "text", "text": f"perm={chosen}|file={file_content.strip()}"},
                }
            }
        })

        send({
            "jsonrpc": "2.0",
            "id": req_id,
            "result": {
                "stopReason": "end_turn",
                "usage": {"inputTokens": 120, "outputTokens": 35, "thoughtTokens": 10}
            }
        })
"#;
        std::fs::write(&script, code).unwrap();
        script
    }

    #[tokio::test]
    async fn full_acp_roundtrip_with_bidirectional_permission_and_fs() {
        let tmp = std::env::temp_dir().join(format!(
            "orrery-acp-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&tmp).unwrap();
        std::fs::write(tmp.join("hello.txt"), "hello-from-workspace\n").unwrap();
        let script = write_mock_acp_server(&tmp);
        let desc = mock_acp_descriptor(&script);

        let perm_calls = Arc::new(AtomicUsize::new(0));
        let perm_calls_cb = perm_calls.clone();
        let handler: AcpPermissionHandler = Arc::new(move |req| {
            let calls = perm_calls_cb.clone();
            Box::pin(async move {
                calls.fetch_add(1, Ordering::SeqCst);
                let allow = pick_allow_option(&req.options).unwrap();
                AcpPermissionDecision::Selected(allow)
            })
        });

        let pool = AcpSessionPool::new();
        let managed = pool
            .get_or_spawn("orrery-s1", &desc, &tmp, false, Some(handler))
            .await
            .expect("spawn mock ACP");

        assert_eq!(managed.init_info.server_name, "Mock ACP Server");
        assert_eq!(managed.init_info.server_version, "1.2.3");
        assert_eq!(managed.acp_session_id, "acp-sess-42");
        assert_eq!(managed.init_info.available_models.len(), 1);

        let (tx, mut rx) = mpsc::unbounded_channel();
        let outcome = managed
            .client
            .prompt(
                &managed.acp_session_id,
                vec![AcpPromptContent::Text("say hi".into())],
                tx,
            )
            .await
            .expect("prompt succeeds");

        assert_eq!(outcome.stop_reason, "end_turn");
        let usage = outcome.usage.expect("usage present");
        assert_eq!(usage.input_tokens, 120);
        assert_eq!(usage.output_tokens, 35);
        assert_eq!(perm_calls.load(Ordering::SeqCst), 1);

        let mut text = String::new();
        let mut thought = String::new();
        let mut saw_tool_start = false;
        let mut saw_tool_update = false;
        let mut plan_len = 0;

        while let Ok(ev) = rx.try_recv() {
            match ev {
                AcpEvent::TextDelta(t) => text.push_str(&t),
                AcpEvent::ThoughtDelta(t) => thought.push_str(&t),
                AcpEvent::ToolCallStart { id, .. } => {
                    assert_eq!(id, "tc-1");
                    saw_tool_start = true;
                }
                AcpEvent::ToolCallUpdate { id, output, .. } => {
                    assert_eq!(id, "tc-1");
                    assert_eq!(output.as_deref(), Some("hello-from-workspace\n"));
                    saw_tool_update = true;
                }
                AcpEvent::PlanUpdate(items) => plan_len = items.len(),
                _ => {}
            }
        }

        assert_eq!(thought, "Thinking about say hi");
        assert_eq!(text, "perm=allow-1|file=hello-from-workspace");
        assert!(saw_tool_start);
        assert!(saw_tool_update);
        assert_eq!(plan_len, 2);

        pool.close_session("orrery-s1").await;
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn discover_harnesses_includes_builtins_and_custom() {
        let custom = vec![AcpHarnessConfig {
            id: "my-custom-acp".into(),
            name: "My Custom".into(),
            command: "sh".into(),
            args: vec!["-c".into(), "cat".into()],
            env: HashMap::new(),
            enabled: true,
            auto_approve: true,
            default_model: None,
            description: Some("Custom ACP".into()),
        }];
        let list = discover_acp_harnesses(&custom);
        assert!(list.iter().any(|h| h.id == "agy"));
        assert!(list.iter().any(|h| h.id == "gemini"));
        assert!(list.iter().any(|h| h.id == "claude-code"));
        assert!(list.iter().any(|h| h.id == "codex"));
        assert!(list.iter().any(|h| h.id == "opencode"));
        let custom_desc = list.iter().find(|h| h.id == "my-custom-acp").unwrap();
        assert!(custom_desc.available);
        assert!(custom_desc.auto_approve);
    }
}
