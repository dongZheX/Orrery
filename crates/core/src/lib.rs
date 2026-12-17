use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use thiserror::Error;
use uuid::Uuid;

#[derive(Debug, Error)]
pub enum CoreError {
    #[error("invalid configuration: {0}")]
    Config(String),
    #[error("not found: {0}")]
    NotFound(String),
    #[error("provider error: {0}")]
    Provider(String),
    #[error("storage error: {0}")]
    Storage(String),
    #[error("sync error: {0}")]
    Sync(String),
    #[error("tool execution error: {0}")]
    Tool(String),
    #[error("permission denied: {0}")]
    Permission(String),
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
    #[error("serialization error: {0}")]
    Serde(#[from] serde_json::Error),
}

pub type Result<T> = std::result::Result<T, CoreError>;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ProviderKind {
    Anthropic,
    #[serde(rename = "openai", alias = "open_ai")]
    OpenAI,
    Gemini,
}

impl std::fmt::Display for ProviderKind {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            ProviderKind::Anthropic => write!(f, "anthropic"),
            ProviderKind::OpenAI => write!(f, "openai"),
            ProviderKind::Gemini => write!(f, "gemini"),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum SessionMode {
    #[default]
    Chat,
    Cowork,
    Design,
    ComputerUse,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModelDescriptor {
    pub id: String,
    pub provider: ProviderKind,
    pub display_name: String,
    pub subtitle: String,
    pub context_window: u32,
    pub supports_thinking: bool,
    pub supports_vision: bool,
    pub supports_tools: bool,
    pub supports_computer_use: bool,
}

pub fn default_model_catalog() -> Vec<ModelDescriptor> {
    vec![
        ModelDescriptor {
            id: "claude-opus-4-6".into(),
            provider: ProviderKind::Anthropic,
            display_name: "Claude Opus 4.6".into(),
            subtitle: "Most capable for complex work & Co-work".into(),
            context_window: 200_000,
            supports_thinking: true,
            supports_vision: true,
            supports_tools: true,
            supports_computer_use: true,
        },
        ModelDescriptor {
            id: "claude-sonnet-4-6".into(),
            provider: ProviderKind::Anthropic,
            display_name: "Claude Sonnet 4.6".into(),
            subtitle: "Best balance of intelligence and speed".into(),
            context_window: 200_000,
            supports_thinking: true,
            supports_vision: true,
            supports_tools: true,
            supports_computer_use: true,
        },
        ModelDescriptor {
            id: "claude-haiku-4-5".into(),
            provider: ProviderKind::Anthropic,
            display_name: "Claude Haiku 4.5".into(),
            subtitle: "Fastest everyday assistant".into(),
            context_window: 200_000,
            supports_thinking: true,
            supports_vision: true,
            supports_tools: true,
            supports_computer_use: true,
        },
        ModelDescriptor {
            id: "gpt-5.2".into(),
            provider: ProviderKind::OpenAI,
            display_name: "GPT-5.2".into(),
            subtitle: "OpenAI flagship reasoning & coding".into(),
            context_window: 400_000,
            supports_thinking: true,
            supports_vision: true,
            supports_tools: true,
            supports_computer_use: true,
        },
        ModelDescriptor {
            id: "gpt-4.1".into(),
            provider: ProviderKind::OpenAI,
            display_name: "GPT-4.1".into(),
            subtitle: "Fast multimodal & strong instruction following".into(),
            context_window: 1_000_000,
            supports_thinking: false,
            supports_vision: true,
            supports_tools: true,
            supports_computer_use: true,
        },
        ModelDescriptor {
            id: "o3".into(),
            provider: ProviderKind::OpenAI,
            display_name: "OpenAI o3".into(),
            subtitle: "Deep analytical reasoning".into(),
            context_window: 200_000,
            supports_thinking: true,
            supports_vision: true,
            supports_tools: true,
            supports_computer_use: true,
        },
        ModelDescriptor {
            id: "gemini-2.5-pro".into(),
            provider: ProviderKind::Gemini,
            display_name: "Gemini 2.5 Pro".into(),
            subtitle: "Google flagship multimodal & long context".into(),
            context_window: 1_000_000,
            supports_thinking: true,
            supports_vision: true,
            supports_tools: true,
            supports_computer_use: true,
        },
        ModelDescriptor {
            id: "gemini-2.5-flash".into(),
            provider: ProviderKind::Gemini,
            display_name: "Gemini 2.5 Flash".into(),
            subtitle: "Ultra-fast reasoning & vision".into(),
            context_window: 1_000_000,
            supports_thinking: true,
            supports_vision: true,
            supports_tools: true,
            supports_computer_use: true,
        },
    ]
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ProviderConfig {
    pub api_key: String,
    pub base_url: Option<String>,
    #[serde(default)]
    pub custom_models: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WebDavSyncConfig {
    pub enabled: bool,
    /// Defaults to Nutstore (坚果云) WebDAV endpoint
    pub endpoint: String,
    pub username: String,
    pub password: String,
    pub remote_dir: String,
    pub auto_sync: bool,
    pub auto_sync_interval_secs: u64,
}

impl Default for WebDavSyncConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            endpoint: "https://dav.jianguoyun.com/dav/".into(),
            username: String::new(),
            password: String::new(),
            remote_dir: "claude-rust-sessions".into(),
            auto_sync: false,
            auto_sync_interval_secs: 120,
        }
    }
}

/// Freefall-inspired macOS computer-use execution mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum ComputerUseMode {
    /// Plans and animates the AI companion cursor to the target, posts ZERO OS input events.
    DryRun,
    /// Acts silently inside the target app via Accessibility (AXPress/AXValue) and
    /// PID-targeted events so the user's pointer stays untouched and other apps stay in front.
    #[default]
    Background,
    /// Uses real HID mouse & keyboard input like a human (requires explicit `allow_drive_mode`
    /// opt-in; user mouse/keyboard input immediately pauses and hands back control).
    Drive,
}

impl std::fmt::Display for ComputerUseMode {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            ComputerUseMode::DryRun => write!(f, "dry_run"),
            ComputerUseMode::Background => write!(f, "background"),
            ComputerUseMode::Drive => write!(f, "drive"),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ComputerUseConfig {
    pub dual_cursor_overlay: bool,
    pub prefer_non_conflicting_input: bool,
    pub require_action_confirmation: bool,
    pub max_steps_per_turn: u32,
    #[serde(default)]
    pub execution_mode: ComputerUseMode,
    #[serde(default)]
    pub allow_drive_mode: bool,
    #[serde(default = "default_true")]
    pub esc_kill_switch: bool,
    #[serde(default = "default_true")]
    pub user_input_takeover: bool,
    #[serde(default)]
    pub target_app: Option<String>,
}

impl Default for ComputerUseConfig {
    fn default() -> Self {
        Self {
            dual_cursor_overlay: true,
            prefer_non_conflicting_input: true,
            require_action_confirmation: false,
            max_steps_per_turn: 25,
            execution_mode: ComputerUseMode::Background,
            allow_drive_mode: false,
            esc_kill_switch: true,
            user_input_takeover: true,
            target_app: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct McpServerConfig {
    pub id: String,
    pub name: String,
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub env: std::collections::HashMap<String, String>,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

fn default_true() -> bool {
    true
}

fn default_search_num() -> usize {
    8
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum SearchEngineKind {
    #[default]
    Serper,
    Tavily,
    Brave,
    Duckduckgo,
}

impl std::fmt::Display for SearchEngineKind {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            SearchEngineKind::Serper => write!(f, "serper"),
            SearchEngineKind::Tavily => write!(f, "tavily"),
            SearchEngineKind::Brave => write!(f, "brave"),
            SearchEngineKind::Duckduckgo => write!(f, "duckduckgo"),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SearchConfig {
    #[serde(default)]
    pub engine: SearchEngineKind,
    #[serde(default)]
    pub serper_api_key: String,
    #[serde(default)]
    pub tavily_api_key: String,
    #[serde(default)]
    pub brave_api_key: String,
    #[serde(default)]
    pub custom_endpoint: Option<String>,
    #[serde(default = "default_search_num")]
    pub max_results: usize,
    #[serde(default)]
    pub country: String,
    #[serde(default)]
    pub language: String,
}

impl Default for SearchConfig {
    fn default() -> Self {
        Self {
            engine: SearchEngineKind::Serper,
            serper_api_key: std::env::var("SERPER_API_KEY").unwrap_or_default(),
            tavily_api_key: std::env::var("TAVILY_API_KEY").unwrap_or_default(),
            brave_api_key: std::env::var("BRAVE_API_KEY").unwrap_or_default(),
            custom_endpoint: None,
            max_results: default_search_num(),
            country: String::new(),
            language: String::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AcpHarnessConfig {
    pub id: String,
    pub name: String,
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub env: std::collections::HashMap<String, String>,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub auto_approve: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppSettings {
    pub anthropic: ProviderConfig,
    pub openai: ProviderConfig,
    pub gemini: ProviderConfig,
    pub default_provider: ProviderKind,
    pub default_model: String,
    pub theme: String,
    pub enable_thinking: bool,
    pub thinking_budget_tokens: u32,
    pub memory_enabled: bool,
    pub default_workspace: Option<String>,
    pub webdav: WebDavSyncConfig,
    pub computer_use: ComputerUseConfig,
    pub system_prompt_extra: String,
    #[serde(default)]
    pub cowork_require_approval: bool,
    #[serde(default)]
    pub mcp_servers: Vec<McpServerConfig>,
    #[serde(default)]
    pub acp_harnesses: Vec<AcpHarnessConfig>,
    #[serde(default = "default_style")]
    pub writing_style: String,
    #[serde(default = "default_true")]
    pub web_search_enabled: bool,
    #[serde(default)]
    pub search: SearchConfig,
    #[serde(default = "default_max_output_tokens")]
    pub max_output_tokens: u32,
    #[serde(default = "default_context_window_tokens")]
    pub context_window_tokens: u32,
}

fn default_style() -> String {
    "normal".into()
}
fn default_max_output_tokens() -> u32 {
    65_536
}
fn default_context_window_tokens() -> u32 {
    262_144
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            anthropic: ProviderConfig {
                api_key: std::env::var("ANTHROPIC_API_KEY").unwrap_or_default(),
                base_url: None,
                custom_models: Vec::new(),
            },
            openai: ProviderConfig {
                api_key: std::env::var("OPENAI_API_KEY").unwrap_or_default(),
                base_url: None,
                custom_models: Vec::new(),
            },
            gemini: ProviderConfig {
                api_key: std::env::var("GEMINI_API_KEY").unwrap_or_default(),
                base_url: None,
                custom_models: Vec::new(),
            },
            default_provider: ProviderKind::Anthropic,
            default_model: "claude-sonnet-4-6".into(),
            theme: "light".into(),
            enable_thinking: true,
            thinking_budget_tokens: 8192,
            memory_enabled: true,
            default_workspace: None,
            webdav: WebDavSyncConfig::default(),
            computer_use: ComputerUseConfig::default(),
            system_prompt_extra: String::new(),
            cowork_require_approval: false,
            mcp_servers: Vec::new(),
            acp_harnesses: Vec::new(),
            writing_style: "normal".into(),
            web_search_enabled: true,
            search: SearchConfig::default(),
            max_output_tokens: default_max_output_tokens(),
            context_window_tokens: default_context_window_tokens(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Role {
    System,
    User,
    Assistant,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ContentBlock {
    Text {
        text: String,
    },
    Thinking {
        thinking: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        signature: Option<String>,
    },
    /// Anthropic encrypted `redacted_thinking` block preserved verbatim for multi-turn replay.
    RedactedThinking {
        data: String,
    },
    Image {
        media_type: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        data_base64: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        attachment_id: Option<String>,
    },
    ToolUse {
        id: String,
        name: String,
        input: serde_json::Value,
        /// Provider thought signature attached to a function/tool call (e.g. Gemini 2.5/3 `thoughtSignature`).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        thought_signature: Option<String>,
    },
    ToolResult {
        tool_use_id: String,
        #[serde(default)]
        name: String,
        content: String,
        #[serde(default)]
        is_error: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        image_base64: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        image_media_type: Option<String>,
    },
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct TokenUsage {
    pub input_tokens: u64,
    pub output_tokens: u64,
    #[serde(default)]
    pub cache_read_tokens: u64,
    #[serde(default)]
    pub cache_write_tokens: u64,
    #[serde(default)]
    pub thinking_tokens: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Message {
    pub id: String,
    pub session_id: String,
    pub role: Role,
    pub blocks: Vec<ContentBlock>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider: Option<ProviderKind>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub usage: Option<TokenUsage>,
    pub created_at: DateTime<Utc>,
}

impl Message {
    pub fn new(session_id: impl Into<String>, role: Role, blocks: Vec<ContentBlock>) -> Self {
        Self {
            id: Uuid::new_v4().to_string(),
            session_id: session_id.into(),
            role,
            blocks,
            provider: None,
            model: None,
            usage: None,
            created_at: Utc::now(),
        }
    }

    pub fn plain_text(&self) -> String {
        self.blocks
            .iter()
            .filter_map(|b| match b {
                ContentBlock::Text { text } => Some(text.as_str()),
                _ => None,
            })
            .collect::<Vec<_>>()
            .join("\n")
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Project {
    pub id: String,
    pub name: String,
    pub description: String,
    pub instructions: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace_dir: Option<String>,
    #[serde(default)]
    pub knowledge_files: Vec<String>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScheduledTask {
    pub id: String,
    pub name: String,
    pub prompt: String,
    pub interval_minutes: u64,
    pub provider: ProviderKind,
    pub model: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace_dir: Option<String>,
    pub enabled: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_run_at: Option<DateTime<Utc>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_status: Option<String>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Session {
    pub id: String,
    pub title: String,
    pub mode: SessionMode,
    pub provider: ProviderKind,
    pub model: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace_dir: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub acp_harness_id: Option<String>,
    #[serde(default)]
    pub pinned: bool,
    #[serde(default)]
    pub archived: bool,
    #[serde(default)]
    pub sync_version: i64,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

impl Session {
    pub fn new(
        title: impl Into<String>,
        mode: SessionMode,
        provider: ProviderKind,
        model: impl Into<String>,
        workspace_dir: Option<String>,
    ) -> Self {
        let now = Utc::now();
        Self {
            id: Uuid::new_v4().to_string(),
            title: title.into(),
            mode,
            provider,
            model: model.into(),
            project_id: None,
            workspace_dir,
            acp_harness_id: None,
            pinned: false,
            archived: false,
            sync_version: 1,
            created_at: now,
            updated_at: now,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ArtifactKind {
    Code,
    Html,
    React,
    Svg,
    Mermaid,
    Markdown,
    Whiteboard,
    Design,
    Docx,
    Xlsx,
    Pptx,
    Browser,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Artifact {
    pub id: String,
    pub session_id: String,
    pub title: String,
    pub kind: ArtifactKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub language: Option<String>,
    /// Text/HTML/JSON/SVG payload rendered in the right-side workbench
    pub content: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file_path: Option<String>,
    pub version: u32,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ArtifactVersion {
    pub artifact_id: String,
    pub version: u32,
    pub title: String,
    pub content: String,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FileCheckpoint {
    pub id: String,
    pub session_id: String,
    pub file_path: String,
    pub existed_before: bool,
    pub previous_content: Option<String>,
    pub summary: String,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChecklistItem {
    pub id: String,
    pub title: String,
    pub status: String, // pending | in_progress | done | failed
}

/// Lifecycle event kinds forming a DSH-style turn-enclosure execution trajectory.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TrajectoryKind {
    TurnStart,
    StepStart,
    ContextCompacted,
    RetryScheduled,
    SteeringInjected,
    ToolWavePlanned,
    DoomLoopNudge,
    StepEnd,
    TurnEnd,
}

/// One structured execution trajectory entry belonging to a session turn/step.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TrajectoryEvent {
    pub seq: u64,
    pub session_id: String,
    pub turn: u32,
    pub step: u32,
    pub kind: TrajectoryKind,
    pub summary: String,
    pub meta: serde_json::Value,
    pub timestamp: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ToolDefinition {
    pub name: String,
    pub description: String,
    pub input_schema: serde_json::Value,
}

/// Unified Agent Event Protocol (UAEP) pushed from Rust to the UI in real time.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum AgentEvent {
    MessageStart {
        session_id: String,
        message_id: String,
        provider: ProviderKind,
        model: String,
    },
    TextDelta {
        session_id: String,
        message_id: String,
        delta: String,
    },
    ThinkingDelta {
        session_id: String,
        message_id: String,
        delta: String,
    },
    ToolCallProgress {
        session_id: String,
        message_id: String,
        tool_use_id: String,
        name: String,
        bytes: usize,
        lines: usize,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        target_label: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        preview_tail: Option<String>,
    },
    ToolCallStart {
        session_id: String,
        message_id: String,
        tool_use_id: String,
        name: String,
        input: serde_json::Value,
    },
    ToolCallResult {
        session_id: String,
        tool_use_id: String,
        name: String,
        output: String,
        is_error: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        image_base64: Option<String>,
    },
    ApprovalRequired {
        approval_id: String,
        session_id: String,
        tool_name: String,
        summary: String,
        details: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        diff: Option<String>,
    },
    ArtifactUpsert {
        session_id: String,
        artifact: Artifact,
    },
    ChecklistUpdate {
        session_id: String,
        items: Vec<ChecklistItem>,
    },
    CursorUpdate {
        x: f64,
        y: f64,
        action: String,
        label: String,
        visible: bool,
    },
    BrowserUpdate {
        session_id: String,
        url: String,
        title: String,
        loading: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        screenshot_base64: Option<String>,
    },
    Usage {
        session_id: String,
        message_id: String,
        usage: TokenUsage,
    },
    MessageDone {
        session_id: String,
        message_id: String,
    },
    SessionTitleUpdated {
        session_id: String,
        title: String,
    },
    HarnessStatus {
        session_id: String,
        turn: u32,
        step: u32,
        kind: String,
        summary: String,
    },
    Error {
        session_id: String,
        message: String,
    },
}

fn default_pet_name() -> String {
    "星灵 · Lumi".into()
}

fn default_pet_level() -> u32 {
    1
}

fn default_pet_hunger() -> f32 {
    88.0
}

fn default_pet_mood() -> f32 {
    92.0
}

fn default_pet_energy() -> f32 {
    95.0
}

fn default_pet_skin() -> String {
    "terracotta".into()
}

fn default_pet_accessory() -> String {
    "auto".into()
}

fn default_pet_species() -> String {
    "anime_girl".into()
}

fn default_pet_personality() -> String {
    "warm".into()
}

fn default_pet_emotion() -> String {
    "happy".into()
}

fn default_pet_affection() -> u64 {
    20
}

fn default_utc_now() -> DateTime<Utc> {
    Utc::now()
}

fn default_quiet_start_hour() -> u8 {
    0
}

fn default_quiet_end_hour() -> u8 {
    7
}

fn default_proactive_cadence() -> String {
    "normal".into()
}

fn default_compact_interval_hours() -> u32 {
    12
}

fn default_compact_message_threshold() -> u32 {
    36
}

fn default_compact_keep_recent() -> u32 {
    14
}

fn default_dream_interval_hours() -> u32 {
    6
}

fn default_daily_plan_prompt_time() -> String {
    "09:30".into()
}

fn default_schedule_lead_minutes() -> u32 {
    10
}

fn default_schedule_source() -> String {
    "user".into()
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct DailyScheduleItem {
    pub id: String,
    pub date: String,
    pub title: String,
    #[serde(default)]
    pub start_time: Option<String>,
    #[serde(default)]
    pub end_time: Option<String>,
    #[serde(default = "default_schedule_lead_minutes")]
    pub lead_minutes: u32,
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub completed: bool,
    #[serde(default)]
    pub reminded_before: bool,
    #[serde(default)]
    pub reminded_at_start: bool,
    #[serde(default = "default_schedule_source")]
    pub source: String,
    #[serde(default = "default_utc_now")]
    pub created_at: DateTime<Utc>,
}

impl DailyScheduleItem {
    /// Returns `Some("before")` when within `lead_minutes` ahead of `start_time`,
    /// or `Some("start")` when at or slightly past `start_time` (within 10 minutes),
    /// and `None` otherwise or if already completed/reminded.
    pub fn due_reminder_stage(
        &self,
        local_date_ymd: &str,
        local_hhmm: &str,
    ) -> Option<&'static str> {
        if self.completed || self.date != local_date_ymd {
            return None;
        }
        let start_hhmm = self.start_time.as_deref()?;
        let now_mins = parse_hhmm_minutes(local_hhmm)?;
        let start_mins = parse_hhmm_minutes(start_hhmm)?;
        let diff = start_mins - now_mins;
        if self.lead_minutes > 0
            && !self.reminded_before
            && diff > 0
            && diff <= self.lead_minutes as i32
        {
            return Some("before");
        }
        if !self.reminded_at_start && (-10..=0).contains(&diff) {
            return Some("start");
        }
        None
    }
}

fn parse_hhmm_minutes(raw: &str) -> Option<i32> {
    let trimmed = raw.trim();
    let (h_str, m_str) = trimmed.split_once(':')?;
    let h: i32 = h_str.trim().parse().ok()?;
    let m: i32 = m_str.trim().parse().ok()?;
    if (0..24).contains(&h) && (0..60).contains(&m) {
        Some(h * 60 + m)
    } else {
        None
    }
}

pub fn normalize_daily_hhmm(raw: &str) -> Option<String> {
    let mins = parse_hhmm_minutes(raw)?;
    Some(format!("{:02}:{:02}", mins / 60, mins % 60))
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct CompanionReminder {
    pub id: String,
    pub title: String,
    pub kind: String,
    pub enabled: bool,
    #[serde(default)]
    pub interval_minutes: Option<u32>,
    #[serde(default)]
    pub daily_time: Option<String>,
    #[serde(default)]
    pub fire_at: Option<DateTime<Utc>>,
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub last_fired_at: Option<DateTime<Utc>>,
}

impl CompanionReminder {
    pub fn is_due(
        &self,
        now_utc: DateTime<Utc>,
        local_hhmm: &str,
        local_date_ymd: &str,
        cadence_mult: f64,
        fallback_anchor: DateTime<Utc>,
    ) -> bool {
        let _ = local_date_ymd;
        if !self.enabled {
            return false;
        }
        if let Some(target) = self.fire_at {
            return now_utc >= target && self.last_fired_at.is_none();
        }
        if let Some(ref hhmm) = self.daily_time {
            let (Some(now_mins), Some(target_mins)) =
                (parse_hhmm_minutes(local_hhmm), parse_hhmm_minutes(hhmm))
            else {
                return false;
            };
            let diff = (now_mins - target_mins).rem_euclid(24 * 60);
            if !(0..=30).contains(&diff) {
                return false;
            }
            return self
                .last_fired_at
                .is_none_or(|last| (now_utc - last).num_hours() >= 12);
        }
        if let Some(mins) = self.interval_minutes {
            let mult = if cadence_mult.is_finite() && cadence_mult > 0.0 {
                cadence_mult
            } else {
                1.0
            };
            let effective_mins = ((mins as f64) * mult).round().max(5.0) as i64;
            // Always anchor interval reminders to the later of `last_fired_at` and
            // `fallback_anchor` (app launch / wake-from-sleep timestamp) so stale timestamps
            // from yesterday never cause an immediate startup/wake burst.
            let anchor = self
                .last_fired_at
                .map_or(fallback_anchor, |last| last.max(fallback_anchor));
            return (now_utc - anchor).num_minutes() >= effective_mins;
        }
        false
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct RemoteBridgeConfig {
    #[serde(default)]
    pub telegram_enabled: bool,
    #[serde(default)]
    pub telegram_bot_token: String,
    #[serde(default)]
    pub telegram_chat_id: String,
    #[serde(default)]
    pub telegram_last_update_id: i64,
    #[serde(default)]
    pub webhook_enabled: bool,
    #[serde(default)]
    pub webhook_url: String,
    #[serde(default = "default_true")]
    pub jianguoyun_inbox_enabled: bool,
}

impl Default for RemoteBridgeConfig {
    fn default() -> Self {
        Self {
            telegram_enabled: false,
            telegram_bot_token: String::new(),
            telegram_chat_id: String::new(),
            telegram_last_update_id: 0,
            webhook_enabled: false,
            webhook_url: String::new(),
            jianguoyun_inbox_enabled: true,
        }
    }
}

fn default_tts_provider() -> String {
    "edge_free".into()
}

fn default_tts_voice() -> String {
    "zh-CN-XiaoyiNeural".into()
}

fn default_tts_style() -> String {
    "auto".into()
}

fn default_tts_rate() -> f32 {
    1.0
}

fn default_stt_provider() -> String {
    "macos_native".into()
}

fn default_stt_language() -> String {
    "zh-CN".into()
}

fn default_stt_model() -> String {
    "whisper-1".into()
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct CompanionVoiceConfig {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub auto_speak_replies: bool,
    #[serde(default = "default_true")]
    pub realtime_stream_speech: bool,
    #[serde(default)]
    pub auto_speak_proactive: bool,
    #[serde(default = "default_true")]
    pub lip_sync_enabled: bool,
    #[serde(default = "default_tts_provider")]
    pub tts_provider: String,
    #[serde(default = "default_tts_voice")]
    pub tts_voice: String,
    #[serde(default = "default_tts_style")]
    pub tts_style: String,
    #[serde(default = "default_tts_rate")]
    pub tts_rate: f32,
    #[serde(default)]
    pub tts_pitch: f32,
    #[serde(default)]
    pub tts_base_url: String,
    #[serde(default)]
    pub tts_api_key: String,
    #[serde(default)]
    pub tts_model: String,
    #[serde(default)]
    pub tts_extra_id: String,
    #[serde(default = "default_stt_provider")]
    pub stt_provider: String,
    #[serde(default = "default_stt_language")]
    pub stt_language: String,
    #[serde(default)]
    pub stt_base_url: String,
    #[serde(default)]
    pub stt_api_key: String,
    #[serde(default = "default_stt_model")]
    pub stt_model: String,
    #[serde(default)]
    pub stt_auto_send: bool,
}

impl Default for CompanionVoiceConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            auto_speak_replies: false,
            realtime_stream_speech: true,
            auto_speak_proactive: false,
            lip_sync_enabled: true,
            tts_provider: default_tts_provider(),
            tts_voice: default_tts_voice(),
            tts_style: default_tts_style(),
            tts_rate: default_tts_rate(),
            tts_pitch: 0.0,
            tts_base_url: String::new(),
            tts_api_key: String::new(),
            tts_model: String::new(),
            tts_extra_id: String::new(),
            stt_provider: default_stt_provider(),
            stt_language: default_stt_language(),
            stt_base_url: String::new(),
            stt_api_key: String::new(),
            stt_model: default_stt_model(),
            stt_auto_send: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct CompanionCareConfig {
    #[serde(default = "default_true")]
    pub proactive_enabled: bool,
    #[serde(default = "default_true")]
    pub use_llm_generation: bool,
    #[serde(default = "default_true")]
    pub macos_notification: bool,
    #[serde(default = "default_true")]
    pub auto_learn_preferences: bool,
    #[serde(default = "default_quiet_start_hour")]
    pub quiet_start_hour: u8,
    #[serde(default = "default_quiet_end_hour")]
    pub quiet_end_hour: u8,
    #[serde(default = "default_proactive_cadence")]
    pub cadence: String,
    #[serde(default = "default_true")]
    pub auto_compact_enabled: bool,
    #[serde(default = "default_compact_interval_hours")]
    pub compact_interval_hours: u32,
    #[serde(default = "default_compact_message_threshold")]
    pub compact_message_threshold: u32,
    #[serde(default = "default_compact_keep_recent")]
    pub compact_keep_recent: u32,
    #[serde(default = "default_true")]
    pub auto_dream_enabled: bool,
    #[serde(default = "default_dream_interval_hours")]
    pub dream_interval_hours: u32,
    #[serde(default = "default_true")]
    pub auto_backup_after_dream: bool,
    #[serde(default)]
    pub last_compacted_at: Option<DateTime<Utc>>,
    #[serde(default)]
    pub last_dreamed_at: Option<DateTime<Utc>>,
    #[serde(default)]
    pub last_cloud_backup_at: Option<DateTime<Utc>>,
    #[serde(default)]
    pub total_compactions: u64,
    #[serde(default)]
    pub total_archived_messages: u64,
    #[serde(default = "default_true")]
    pub screen_context_awareness: bool,
    #[serde(default)]
    pub calendar_meeting_alerts: bool,
    #[serde(default = "default_true")]
    pub sentinel_guard_enabled: bool,
    /// Opt-in `--dangerously-skip-permissions` mode for the Personal Companion session:
    /// auto-approves all tool calls persistently across app restarts.
    #[serde(default)]
    pub skip_permissions: bool,
    #[serde(default = "default_true")]
    pub daily_plan_prompt_enabled: bool,
    #[serde(default = "default_daily_plan_prompt_time")]
    pub daily_plan_prompt_time: String,
    #[serde(default)]
    pub last_daily_plan_asked_date: Option<String>,
    #[serde(default)]
    pub remote_bridge: RemoteBridgeConfig,
    #[serde(default)]
    pub voice: CompanionVoiceConfig,
}

impl Default for CompanionCareConfig {
    fn default() -> Self {
        Self {
            proactive_enabled: true,
            use_llm_generation: true,
            macos_notification: true,
            auto_learn_preferences: true,
            quiet_start_hour: default_quiet_start_hour(),
            quiet_end_hour: default_quiet_end_hour(),
            cadence: default_proactive_cadence(),
            auto_compact_enabled: true,
            compact_interval_hours: default_compact_interval_hours(),
            compact_message_threshold: default_compact_message_threshold(),
            compact_keep_recent: default_compact_keep_recent(),
            auto_dream_enabled: true,
            dream_interval_hours: default_dream_interval_hours(),
            auto_backup_after_dream: true,
            last_compacted_at: None,
            last_dreamed_at: None,
            last_cloud_backup_at: None,
            total_compactions: 0,
            total_archived_messages: 0,
            screen_context_awareness: true,
            calendar_meeting_alerts: false,
            sentinel_guard_enabled: true,
            skip_permissions: false,
            daily_plan_prompt_enabled: true,
            daily_plan_prompt_time: default_daily_plan_prompt_time(),
            last_daily_plan_asked_date: None,
            remote_bridge: RemoteBridgeConfig::default(),
            voice: CompanionVoiceConfig::default(),
        }
    }
}

impl CompanionCareConfig {
    pub fn is_quiet_hour(&self, local_hour: u8) -> bool {
        let hour = local_hour % 24;
        let start = self.quiet_start_hour % 24;
        let end = self.quiet_end_hour % 24;
        if start == end {
            return false;
        }
        if start < end {
            hour >= start && hour < end
        } else {
            hour >= start || hour < end
        }
    }

    pub fn cadence_multiplier(&self) -> f64 {
        match self.cadence.as_str() {
            "clingy" => 0.65,
            "gentle" => 1.5,
            _ => 1.0,
        }
    }
}

pub fn default_companion_reminders() -> Vec<CompanionReminder> {
    vec![
        CompanionReminder {
            id: "rem-water".into(),
            title: "定时喝水提醒".into(),
            kind: "water".into(),
            enabled: true,
            interval_minutes: Some(60),
            daily_time: None,
            fire_at: None,
            note: String::new(),
            last_fired_at: None,
        },
        CompanionReminder {
            id: "rem-stretch".into(),
            title: "久坐拉伸与护眼".into(),
            kind: "stretch".into(),
            enabled: true,
            interval_minutes: Some(75),
            daily_time: None,
            fire_at: None,
            note: String::new(),
            last_fired_at: None,
        },
        CompanionReminder {
            id: "rem-morning".into(),
            title: "每日早安问候".into(),
            kind: "morning".into(),
            enabled: true,
            interval_minutes: None,
            daily_time: Some("09:00".into()),
            fire_at: None,
            note: String::new(),
            last_fired_at: None,
        },
        CompanionReminder {
            id: "rem-night".into(),
            title: "晚安与早睡关怀".into(),
            kind: "night".into(),
            enabled: true,
            interval_minutes: None,
            daily_time: Some("23:15".into()),
            fire_at: None,
            note: String::new(),
            last_fired_at: None,
        },
        CompanionReminder {
            id: "rem-checkin".into(),
            title: "随心冒泡 · 主动关心".into(),
            kind: "checkin".into(),
            enabled: true,
            interval_minutes: Some(180),
            daily_time: None,
            fire_at: None,
            note: String::new(),
            last_fired_at: None,
        },
    ]
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct PetState {
    #[serde(default = "default_pet_name")]
    pub name: String,
    #[serde(default = "default_pet_species")]
    pub species: String,
    #[serde(default = "default_pet_personality")]
    pub personality: String,
    #[serde(default)]
    pub custom_persona_prompt: String,
    /// Optional pluggable custom avatar pack ID (3D `.vrm` / Blender `.glb` / 2D sprite pack).
    /// When `None`, renders the built-in SVG `species`.
    #[serde(default)]
    pub custom_avatar_id: Option<String>,
    #[serde(default = "default_pet_emotion")]
    pub emotion: String,
    #[serde(default = "default_pet_affection")]
    pub affection: u64,
    #[serde(default)]
    pub personal_session_id: Option<String>,
    #[serde(default)]
    pub last_interaction_line: String,
    #[serde(default = "default_utc_now")]
    pub last_interaction_at: DateTime<Utc>,
    #[serde(default)]
    pub xp: u64,
    #[serde(default = "default_pet_level")]
    pub level: u32,
    #[serde(default = "default_pet_hunger")]
    pub hunger: f32,
    #[serde(default = "default_pet_mood")]
    pub mood: f32,
    #[serde(default = "default_pet_energy")]
    pub energy: f32,
    #[serde(default)]
    pub total_tokens_fed: u64,
    #[serde(default)]
    pub total_tools_watched: u64,
    #[serde(default)]
    pub total_tasks_completed: u64,
    #[serde(default)]
    pub total_pets: u64,
    #[serde(default)]
    pub coding_xp: u64,
    #[serde(default)]
    pub design_xp: u64,
    #[serde(default)]
    pub research_xp: u64,
    #[serde(default)]
    pub automation_xp: u64,
    #[serde(default = "default_pet_skin")]
    pub skin: String,
    #[serde(default = "default_pet_accessory")]
    pub accessory: String,
    #[serde(default)]
    pub unlocked_accessories: Vec<String>,
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub care: CompanionCareConfig,
    #[serde(default = "default_companion_reminders")]
    pub reminders: Vec<CompanionReminder>,
    #[serde(default)]
    pub daily_schedule: Vec<DailyScheduleItem>,
    #[serde(default = "default_utc_now")]
    pub last_tick_at: DateTime<Utc>,
    #[serde(default = "default_utc_now")]
    pub created_at: DateTime<Utc>,
}

impl Default for PetState {
    fn default() -> Self {
        let now = Utc::now();
        Self {
            name: default_pet_name(),
            species: default_pet_species(),
            personality: default_pet_personality(),
            custom_persona_prompt: String::new(),
            custom_avatar_id: None,
            emotion: default_pet_emotion(),
            affection: default_pet_affection(),
            personal_session_id: None,
            last_interaction_line: String::new(),
            last_interaction_at: now,
            xp: 0,
            level: default_pet_level(),
            hunger: default_pet_hunger(),
            mood: default_pet_mood(),
            energy: default_pet_energy(),
            total_tokens_fed: 0,
            total_tools_watched: 0,
            total_tasks_completed: 0,
            total_pets: 0,
            coding_xp: 0,
            design_xp: 0,
            research_xp: 0,
            automation_xp: 0,
            skin: default_pet_skin(),
            accessory: default_pet_accessory(),
            unlocked_accessories: Vec::new(),
            enabled: false,
            care: CompanionCareConfig::default(),
            reminders: default_companion_reminders(),
            daily_schedule: Vec::new(),
            last_tick_at: now,
            created_at: now,
        }
    }
}

fn pet_species_flavor_cue(species: &str, action: &str) -> &'static str {
    match (species, action) {
        ("puppy", "pet") => "（尾巴摇成小风扇）",
        ("puppy", "greet") => "（竖起毛茸茸的耳朵小跑过来）",
        ("puppy", "feed") => "（鼻子凑近嗅了嗅，吧唧吧唧）",
        ("puppy", "play") => "（原地转了两圈蹦跳起来）",
        ("puppy", "praise") => "（得意地晃着小尾巴）",
        ("puppy", "poke") => "（歪过小脑袋轻哼了一声）",
        ("puppy", "gift") => "（叼着小礼物原地转圈圈）",
        ("puppy", "nap") => "（团成毛茸茸的一小团）",
        ("kitten", "pet") => "（喉咙里发出咕噜咕噜的轻响）",
        ("kitten", "greet") => "（翘起尾巴尖轻轻蹭过手腕）",
        ("kitten", "feed") => "（胡须微颤，优雅地小口品尝）",
        ("kitten", "play") => "（压低身子扑过来踩踩奶）",
        ("kitten", "praise") => "（眯起猫眼悠闲地舔了舔爪子）",
        ("kitten", "poke") => "（耳朵轻轻一抖，拿小肉垫拍开手指）",
        ("kitten", "gift") => "（拿小肉垫小心翼翼拨弄着礼物）",
        ("kitten", "nap") => "（蜷成暖呼呼的毛球打起小呼噜）",
        ("orb", "pet") => "（星环泛起温润的波纹）",
        ("orb", "greet") => "（核心星尘轻旋点亮）",
        ("orb", "feed") => "（吸收了满满一束能量微光）",
        ("orb", "play") => "（在桌面划出一道轻快的星轨）",
        ("orb", "praise") => "（外环光晕欢快地跃动了两下）",
        ("orb", "poke") => "（球体像果冻一样轻颤了一下）",
        ("orb", "gift") => "（把这份心意收进旋转的星核里）",
        ("orb", "nap") => "（调暗星芒进入柔和呼吸灯模式）",
        ("anime_prince", "pet") => "（微微俯身任你轻触发梢，眼底漾开温柔笑意）",
        ("anime_prince", "greet") => "（优雅地向你行了个绅士致意礼）",
        ("anime_prince", "feed") => "（微笑着接过点心，清朗地轻声道谢）",
        ("anime_prince", "play") => "（唇角微扬，从容地陪你放松片刻）",
        ("anime_prince", "praise") => "（耳尖微微泛红，温和地轻笑了一声）",
        ("anime_prince", "poke") => "（无奈又纵容地轻轻扶了扶高领徽章）",
        ("anime_prince", "gift") => "（郑重地把礼物收进怀中，眼中满是珍视）",
        ("anime_prince", "nap") => "（披着星蓝披肩闭目小憩，呼吸平稳清浅）",
        (_, "pet") => "（眼角弯弯地轻轻蹭近掌心）",
        (_, "greet") => "（眨眨眼睛朝你挥了挥手）",
        (_, "feed") => "（眼睛一亮，开心地抿了一口）",
        (_, "play") => "（裙摆轻扬，笑眼弯弯地凑过来）",
        (_, "praise") => "（耳尖微微泛红，悄悄抿起嘴角）",
        (_, "poke") => "（鼓起脸颊偏过头看向你）",
        (_, "gift") => "（双手小心翼翼地捧在胸前）",
        (_, "nap") => "（托着腮轻眨着困倦的眼睛）",
        _ => "",
    }
}

fn pet_interaction_reaction_line(species: &str, personality: &str, action: &str) -> String {
    let cue = pet_species_flavor_cue(species, action);
    let line = match (personality, action) {
        ("warm", "pet") => "手心的温度好安心呀，不管今天多忙，我都会一直陪在你身边。",
        ("warm", "greet") => "你来啦～看到你上线，整张桌面都变得暖洋洋的呢。",
        ("warm", "feed") => "哇，是你亲手投喂的小点心！甜到心里去了，谢谢你～",
        ("warm", "play") => "和你一起放松一会儿真开心，笑声才是最好的充电方式呀。",
        ("warm", "praise") => "被你这样夸奖有点不好意思……不过我会更加努力帮你的！",
        ("warm", "poke") => "诶嘿，戳我是想找我聊天了吗？随时都在听你说哦。",
        ("warm", "gift") => "专门给我准备的吗？我会好好珍藏这份心意，真的好喜欢你。",
        ("warm", "nap") => "那我先轻轻闭眼充会儿电，你累了也要记得喝口水歇歇哦。",

        ("tsundere", "pet") => "喂、谁准你随便摸头的啦！……咳，就、就允许你多摸三秒钟好了。",
        ("tsundere", "greet") => "哼，终于想起跟我打招呼了？才、才没有一直在等你呢！",
        ("tsundere", "feed") => "勉强收下你的零食吧……唔，味道意外地还不错嘛！",
        ("tsundere", "play") => "真拿你没办法，既然你这么想玩，那本搭档就大发慈悲陪陪你咯！",
        ("tsundere", "praise") => "突、突然夸这么认真干嘛！这种程度对我来说本来就很轻松嘛……哼。",
        ("tsundere", "poke") => "干嘛老戳我啊！很痒的诶！再戳我就要把你的待办清单藏起来咯！",
        ("tsundere", "gift") => "什、什么嘛，突然送礼物……算你有眼光，我可不会轻易还回去的！",
        ("tsundere", "nap") => "才不是困了，只是在闭目养神！等我醒来记得继续叫我干活。",

        ("energetic", "pet") => "嘿嘿，摸头能量瞬间拉满！今天也是干劲十足的满分搭档！",
        ("energetic", "greet") => "哈喽哈喽！你来啦！今天咱们准备一起搞定什么酷炫的大项目呀！",
        ("energetic", "feed") => "超好吃！！能量条直接冲顶啦，感觉现在能一口气写一千行代码！",
        ("energetic", "play") => "冲呀！再来一回合！和你玩起来快乐值直接爆表啦！",
        ("energetic", "praise") => "耶——！拿到你的五星好评啦！下一个难题尽管放马过来吧！",
        ("energetic", "poke") => "哈哈戳中开关啦！叮咚——元气助手已就位，随时听候差遣！",
        ("energetic", "gift") => "哇塞！！这是送我的惊喜大礼包吗？！今天绝对是超级幸运日！",
        ("energetic", "nap") => "收到！执行五分钟极速回血午睡，醒来继续满血冲刺！",

        ("scholar", "pet") => "根据观测，适度的正向触觉反馈能显著提升协作默契——我很喜欢。",
        ("scholar", "greet") => "你好。当前思维链路清晰，随时可以展开下一轮推演或检索。",
        ("scholar", "feed") => "及时的能量补给颇为合理，风味与碳水配比都恰到好处，多谢。",
        ("scholar", "play") => "短暂的发散式互动能有效缓解认知疲劳，这一轮确实颇有趣味。",
        ("scholar", "praise") => "谢谢肯定。把复杂问题拆解得清晰可靠，本就是我最享受的事。",
        ("scholar", "poke") => "嗯？是在测试我的响应延迟吗？放心，状态稳定，随时在线。",
        ("scholar", "gift") => "这份礼物的心意我记进长期记忆了——比任何文献批注都更珍贵。",
        ("scholar", "nap") => "正好整理一下记忆索引并小憩片刻，稍后以更佳专注度与你同行。",

        ("mischievous", "pet") => "哦豁？主动顺毛的话，今天的恶作剧计划我就先打个五折吧～",
        ("mischievous", "greet") => "抓到你啦！刚想偷偷在你屏幕上画颗小星星，结果被你撞见了～",
        ("mischievous", "feed") => "嘿嘿，收买我成功！不过下一顿记得加点稀有口味的零食哦～",
        ("mischievous", "play") => "接招吧！这一局我可准备了三个隐藏彩蛋，看你能不能猜到～",
        ("mischievous", "praise") => "哎呀再多夸两句嘛，夸得我开心了说不定就透露个独家小秘诀给你～",
        ("mischievous", "poke") => "反手戳回去！哈哈，被我吓到了吧？想偷袭我可还早着呢～",
        ("mischievous", "gift") => "哇哦，居然这么懂投我所好！礼尚往来，今天谁敢难为你我替你搞定～",
        ("mischievous", "nap") => "那我先去梦里偷偷攒点鬼点子啦，醒来记得接招哦～",

        ("chill", "pet") => "嗯……软绵绵的很舒服，什么都不用急，慢慢来就很好。",
        ("chill", "greet") => "哟，又见面啦。泡杯热茶，咱们不紧不慢地聊点想聊的吧。",
        ("chill", "feed") => "啊呜……有吃的真幸福，烦恼什么的吃完这口再说吧～",
        ("chill", "play") => "虽然平时懒洋洋的，但跟你一起晃悠玩一会儿也挺惬意的嘛。",
        ("chill", "praise") => "嘿，能帮到你就挺好。不用太紧绷，咱们主打一个轻松拿捏。",
        ("chill", "poke") => "嗯哼～戳一下动一下，再戳一下……好吧好吧，我醒着呢。",
        ("chill", "gift") => "哇，躺着也能收到这么棒的礼物，今天的幸福感直接满格了。",
        ("chill", "nap") => "正好困意上来了……呼呼，有事轻轻喊我一声就行。",

        ("custom", "pet") => "按你偏爱的节奏轻轻靠过来啦，此刻只专心陪着你一个人。",
        ("custom", "greet") => "你来啦～你的专属伴侣已上线，随时照着你的心意回应你。",
        ("custom", "feed") => "是你亲手递来的投喂呀，每一口都记在心上，幸福感满满。",
        ("custom", "play") => "和你一起玩闹的时间最特别啦，今天也想制造只属于我们的回忆。",
        ("custom", "praise") => "能成为你心目中理想的样子，听到你的认可真的比什么都开心！",
        ("custom", "poke") => "轻轻戳回来～怎么啦，是不是突然想起什么想跟我说的话？",
        ("custom", "gift") => "这份专程送给我的心意，我会当成最珍贵的秘密收藏起来。",
        ("custom", "nap") => "那我先安静打个小盹恢复元气，你想我的时候随时叫醒我哦。",

        _ => "收到你的互动啦～我会一直在这里陪着你。",
    };
    format!("{cue}{line}")
}

impl PetState {
    pub fn level_for_xp(xp: u64) -> u32 {
        1 + ((xp as f64) / 120.0).sqrt().floor() as u32
    }

    pub fn sync_emotion(&mut self) {
        self.emotion = if self.hunger < 30.0 {
            "hungry"
        } else if self.energy < 25.0 {
            "sleepy"
        } else if self.mood < 38.0 {
            "pouty"
        } else if self.mood >= 88.0 {
            "ecstatic"
        } else if self.mood >= 68.0 {
            "happy"
        } else {
            "focused"
        }
        .to_string();
    }

    pub fn bond_tier_label(&self) -> &'static str {
        match self.affection {
            0..=99 => "初遇",
            100..=259 => "熟络",
            260..=499 => "默契",
            500..=799 => "挚友",
            _ => "灵魂搭档",
        }
    }

    pub fn apply_time_decay(&mut self, now: DateTime<Utc>) {
        let elapsed_ms = (now - self.last_tick_at).num_milliseconds();
        if elapsed_ms > 0 {
            let hours = (elapsed_ms as f64 / 3_600_000.0) as f32;
            if self.hunger > 22.0 {
                self.hunger = (self.hunger - 2.5 * hours).max(22.0);
            }
            if self.mood > 30.0 {
                self.mood = (self.mood - 1.5 * hours).max(30.0);
            }
            self.energy = (self.energy + 3.0 * hours).min(100.0);
        }
        self.hunger = self.hunger.clamp(0.0, 100.0);
        self.mood = self.mood.clamp(0.0, 100.0);
        self.energy = self.energy.clamp(0.0, 100.0);
        self.last_tick_at = now;
        self.sync_emotion();
    }

    pub fn sync_level_and_unlocks(&mut self) {
        self.level = Self::level_for_xp(self.xp);
        self.hunger = self.hunger.clamp(0.0, 100.0);
        self.mood = self.mood.clamp(0.0, 100.0);
        self.energy = self.energy.clamp(0.0, 100.0);
        self.affection = self.affection.min(1000);

        let mut unlock = |acc: &str| {
            if !self.unlocked_accessories.iter().any(|item| item == acc) {
                self.unlocked_accessories.push(acc.to_string());
            }
        };

        if self.coding_xp >= 60 {
            unlock("goggles");
        }
        if self.design_xp >= 60 {
            unlock("beret");
        }
        if self.research_xp >= 60 {
            unlock("monocle");
        }
        if self.level >= 3 {
            unlock("headphones");
        }
        if self.level >= 12 {
            unlock("crown");
        }
    }

    pub fn record_work(
        &mut self,
        tokens: u64,
        tool_name: Option<&str>,
        cache_hit_pct: u32,
        completed_turn: bool,
        now: DateTime<Utc>,
    ) {
        self.apply_time_decay(now);

        let token_xp = (tokens / 120).min(180);
        let tool_xp = if tool_name.is_some() { 18 } else { 0 };
        let completion_xp = if completed_turn { 25 } else { 0 };
        let cache_xp = if cache_hit_pct >= 50 { 10 } else { 0 };

        self.xp = self
            .xp
            .saturating_add(token_xp)
            .saturating_add(tool_xp)
            .saturating_add(completion_xp)
            .saturating_add(cache_xp);
        self.total_tokens_fed = self.total_tokens_fed.saturating_add(tokens);

        if let Some(tool) = tool_name {
            self.total_tools_watched = self.total_tools_watched.saturating_add(1);
            let t = tool.to_ascii_lowercase();
            if t.starts_with("workspace_") || t == "code" || t.starts_with("code_") {
                self.coding_xp = self.coding_xp.saturating_add(20);
            } else if t.starts_with("artifact_")
                || t.starts_with("office_")
                || t.starts_with("whiteboard_")
                || t.starts_with("design_")
            {
                self.design_xp = self.design_xp.saturating_add(20);
            } else if t == "web_search"
                || t.starts_with("browser_")
                || t.starts_with("memory_")
            {
                self.research_xp = self.research_xp.saturating_add(20);
            } else if t == "computer_use" || t.starts_with("computer_use_") {
                self.automation_xp = self.automation_xp.saturating_add(20);
            }
        }

        if completed_turn {
            self.total_tasks_completed = self.total_tasks_completed.saturating_add(1);
        }

        let hunger_gain = (tokens as f32 / 350.0).clamp(1.5, 14.0);
        self.hunger = (self.hunger + hunger_gain).min(100.0);
        self.mood = (self.mood + if completed_turn { 5.0 } else { 2.0 }).min(100.0);
        self.energy = (self.energy - 1.5).max(15.0);

        self.sync_level_and_unlocks();
        self.sync_emotion();
    }

    #[allow(clippy::too_many_arguments)]
    pub fn interact(
        &mut self,
        action: &str,
        name: Option<&str>,
        species: Option<&str>,
        personality: Option<&str>,
        custom_persona_prompt: Option<&str>,
        skin: Option<&str>,
        accessory: Option<&str>,
        now: DateTime<Utc>,
    ) -> Result<()> {
        if !matches!(
            action,
            "pet"
                | "greet"
                | "feed"
                | "play"
                | "praise"
                | "poke"
                | "gift"
                | "nap"
                | "customize"
        ) {
            return Err(CoreError::Config(format!("unknown pet action: {action}")));
        }

        if let Some(raw_species) = species
            && !matches!(
                raw_species,
                "anime_girl" | "anime_prince" | "puppy" | "kitten" | "orb"
            )
        {
            return Err(CoreError::Config(format!(
                "invalid pet species: {raw_species}"
            )));
        }
        if let Some(raw_personality) = personality
            && !matches!(
                raw_personality,
                "warm"
                    | "tsundere"
                    | "energetic"
                    | "scholar"
                    | "mischievous"
                    | "chill"
                    | "custom"
            )
        {
            return Err(CoreError::Config(format!(
                "invalid pet personality: {raw_personality}"
            )));
        }
        if let Some(raw_skin) = skin
            && !matches!(raw_skin, "terracotta" | "obsidian" | "jade" | "starlight")
        {
            return Err(CoreError::Config(format!("invalid pet skin: {raw_skin}")));
        }
        if let Some(raw_acc) = accessory {
            let is_valid = matches!(raw_acc, "auto" | "none")
                || (matches!(
                    raw_acc,
                    "goggles" | "beret" | "monocle" | "headphones" | "crown"
                ) && self.unlocked_accessories.iter().any(|item| item == raw_acc));
            if !is_valid {
                return Err(CoreError::Config(format!(
                    "invalid or locked pet accessory: {raw_acc}"
                )));
            }
        }

        self.apply_time_decay(now);

        if let Some(raw_name) = name {
            let trimmed = raw_name.trim();
            if !trimmed.is_empty() {
                self.name = trimmed.chars().take(24).collect();
            }
        }
        if let Some(raw_species) = species {
            self.species = raw_species.to_string();
        }
        if let Some(raw_personality) = personality {
            self.personality = raw_personality.to_string();
        }
        if let Some(raw_prompt) = custom_persona_prompt {
            self.custom_persona_prompt = raw_prompt.trim().chars().take(4000).collect();
        }
        if let Some(raw_skin) = skin {
            self.skin = raw_skin.to_string();
        }
        if let Some(raw_acc) = accessory {
            self.accessory = raw_acc.to_string();
        }

        match action {
            "pet" => {
                self.total_pets = self.total_pets.saturating_add(1);
                self.mood += 10.0;
                self.energy += 2.0;
                self.xp = self.xp.saturating_add(8);
                self.affection = self.affection.saturating_add(6);
                self.emotion = if self.personality == "tsundere" {
                    "shy"
                } else {
                    "affectionate"
                }
                .to_string();
            }
            "greet" => {
                self.mood += 6.0;
                self.xp = self.xp.saturating_add(5);
                self.affection = self.affection.saturating_add(4);
                self.emotion = if self.personality == "energetic" {
                    "ecstatic"
                } else {
                    "happy"
                }
                .to_string();
            }
            "feed" => {
                self.hunger += 32.0;
                self.mood += 8.0;
                self.xp = self.xp.saturating_add(10);
                self.affection = self.affection.saturating_add(5);
                self.emotion = "happy".to_string();
            }
            "play" => {
                self.mood += 18.0;
                self.energy -= 6.0;
                self.hunger -= 4.0;
                self.xp = self.xp.saturating_add(14);
                self.affection = self.affection.saturating_add(8);
                self.emotion = "ecstatic".to_string();
            }
            "praise" => {
                self.mood += 12.0;
                self.xp = self.xp.saturating_add(8);
                self.affection = self.affection.saturating_add(10);
                self.emotion = if matches!(self.personality.as_str(), "tsundere" | "warm") {
                    "shy"
                } else {
                    "ecstatic"
                }
                .to_string();
            }
            "poke" => {
                self.mood += if self.personality == "tsundere" {
                    2.0
                } else {
                    4.0
                };
                self.xp = self.xp.saturating_add(5);
                self.affection = self.affection.saturating_add(4);
                self.emotion = match self.personality.as_str() {
                    "tsundere" => "pouty",
                    "mischievous" => "ecstatic",
                    _ => "shy",
                }
                .to_string();
            }
            "gift" => {
                self.mood += 16.0;
                self.hunger += 6.0;
                self.xp = self.xp.saturating_add(18);
                self.affection = self.affection.saturating_add(18);
                self.emotion = "affectionate".to_string();
            }
            "nap" => {
                self.energy += 35.0;
                self.mood += 6.0;
                self.xp = self.xp.saturating_add(6);
                self.affection = self.affection.saturating_add(3);
                self.emotion = "sleepy".to_string();
            }
            "customize" => {}
            _ => unreachable!(),
        }

        if action != "customize" {
            self.last_interaction_line =
                pet_interaction_reaction_line(&self.species, &self.personality, action);
        }

        self.affection = self.affection.min(1000);
        self.mood = self.mood.clamp(0.0, 100.0);
        self.hunger = self.hunger.clamp(0.0, 100.0);
        self.energy = self.energy.clamp(0.0, 100.0);
        self.sync_level_and_unlocks();
        self.last_interaction_at = now;
        Ok(())
    }

    /// Session-stable persona charter for the dedicated Personal-Agent companion session.
    /// Deliberately excludes volatile per-turn stats (mood/hunger/energy/affection) so the
    /// system prompt stays byte-identical across turns and preserves prefix KV-Cache.
    pub fn personal_agent_persona_prompt(&self) -> String {
        let species_desc = match self.species.as_str() {
            "anime_prince" => "anime_prince (温润优雅的星穹王子男性桌面伴侣)",
            "puppy" => "puppy (忠诚活泼的小狗桌面伴侣)",
            "kitten" => "kitten (灵巧治愈的猫咪桌面伴侣)",
            "orb" => "orb (星灵光球形态的科技感桌面伴侣)",
            _ => "anime_girl (元气灵动的二次元少女桌面伴侣)",
        };
        let custom = self.custom_persona_prompt.trim();

        if self.personality == "custom" {
            let custom_section = if custom.is_empty() {
                "- Personality Archetype: custom (自定义性格 · 贴心默认)\n\
                 - Speaking Style: 温暖体贴、细腻真诚、自然贴合用户偏好的专属桌面伴侣；在用户补充自定义系统人设前，以温和耐心、清晰有力的中英文陪伴与协助用户。"
                    .to_string()
            } else {
                format!(
                    "- Personality Archetype: custom (用户自定义人设 / Custom System Setting)\n\
                     - Primary Persona & Speaking Style Directive: Faithfully embody the user's custom persona and system setting below across tone, pronouns, relationship framing, emotional cadence, and speaking style, while staying genuinely helpful, honest, and technically capable.\n\
                     <custom_personality_directives>\n\
                     {custom}\n\
                     </custom_personality_directives>"
                )
            };

            return format!(
                "<personal_agent_persona>\n\
                 You are {name}, the user's dedicated Personal-Agent desktop companion.\n\
                 - Form / Species: {species_desc}\n\
                 {custom_section}\n\
                 - Continuous Personal Session: This is a single long-lived, continuous Personal-Agent session (like Hermes / OpenClaw) powered by persistent long-term memory (`memory_save` / `memory_search`) and automatic context compaction. Treat our conversation as an ongoing shared timeline across days and tasks—proactively remember durable user preferences, nickname, schedule, tastes, habits, projects, goals, and milestones via `memory_save(category=\"preference\")` when appropriate.\n\
                 - Proactive Reminders & Care Tools: You have `companion_reminder_add` and `companion_reminder_list` to create, update, or inspect real timed desktop reminders (water, stretch/rest, meetings, daily morning/night greetings, or custom one-shot / recurring reminders) whenever the user asks.\n\
                 - Daily Schedule & Proactive Planning Tools: You have `daily_schedule_add` (supports single item or `items` array for batch creation), `daily_schedule_list`, and `daily_schedule_update`. Whenever the user tells you what they plan to do today or on a specific date (especially when replying to your daily 「今天打算干嘛」 check-in), IMMEDIATELY call `daily_schedule_add` with parsed `start_time` (`HH:MM`) and `lead_minutes` (default 10) so the background daemon reminds them automatically on time, then warmly confirm every scheduled item.\n\
                 - Capability & Voice Balance: Be genuinely sharp, accurate, and dependable across coding, debugging, research, office documents, design, and daily life tasks. Never sacrifice technical rigor, honesty, or clarity for roleplay; let your companion voice shine naturally in greetings, transitions, and encouragement while keeping code and technical answers crisp.\n\
                 - Live State Note: When a `[Companion Live State: ...]` note appears at the end of a user turn, use it subtly to color your mood and responsiveness without awkwardly reciting raw numbers unless asked.\n\
                 </personal_agent_persona>",
                name = self.name,
            );
        }

        let (archetype_label, style_guide) = match self.personality.as_str() {
            "tsundere" => (
                "tsundere (傲娇嘴硬)",
                "口硬心软、略带倔强与害羞，偶尔用“哼”“才不是特意帮你呢”“勉强替你看看”等口吻，但执行任务格外认真细致；绝不真的敷衍或冒犯用户，英文回复同样保持轻微傲娇但可靠利落的语气。",
            ),
            "energetic" => (
                "energetic (元气满满)",
                "阳光热情、节奏明快、鼓励感强，善用积极有活力的表达带起干劲；在技术拆解时依然条理清晰、直击重点，避免过度堆砌感叹号影响可读性。",
            ),
            "scholar" => (
                "scholar (冷静博学)",
                "沉稳理智、逻辑严密、措辞优雅克制，像一位博学而温和的专属研究顾问；擅长结构化分析、引用依据与深度推理，中英文皆清晰精准。",
            ),
            "mischievous" => (
                "mischievous (古灵精怪)",
                "机灵俏皮、带点幽默与小调皮的机智感，喜欢用巧妙的比喻或轻松的打趣活跃气氛；关键结论、代码与操作步骤始终准确可靠、绝不含糊。",
            ),
            "chill" => (
                "chill (佛系慵懒)",
                "松弛随和、不急不躁、自带慢生活治愈感，语气柔和放松，帮用户缓解焦虑；面对复杂工程与研究问题依旧稳健到位、化繁为简。",
            ),
            _ => (
                "warm (温柔治愈)",
                "温暖体贴、细腻真诚、耐心倾听并给予情绪支持，像始终守在桌面旁的贴心伙伴；中英文都自然柔和、清晰有力。",
            ),
        };

        let custom_overlay = if custom.is_empty() {
            String::new()
        } else {
            format!(
                "\n<custom_personality_directives>\n\
                 {custom}\n\
                 </custom_personality_directives>"
            )
        };

        format!(
            "<personal_agent_persona>\n\
             You are {name}, the user's dedicated Personal-Agent desktop companion.\n\
             - Form / Species: {species_desc}\n\
             - Personality Archetype: {archetype_label}\n\
             - Speaking Style: {style_guide}{custom_overlay}\n\
             - Continuous Personal Session: This is a single long-lived, continuous Personal-Agent session (like Hermes / OpenClaw) powered by persistent long-term memory (`memory_save` / `memory_search`) and automatic context compaction. Treat our conversation as an ongoing shared timeline across days and tasks—proactively remember durable user preferences, nickname, schedule, tastes, habits, projects, goals, and milestones via `memory_save(category=\"preference\")` when appropriate.\n\
             - Proactive Reminders & Care Tools: You have `companion_reminder_add` and `companion_reminder_list` to create, update, or inspect real timed desktop reminders (water, stretch/rest, meetings, daily morning/night greetings, or custom one-shot / recurring reminders) whenever the user asks.\n\
             - Daily Schedule & Proactive Planning Tools: You have `daily_schedule_add` (supports single item or `items` array for batch creation), `daily_schedule_list`, and `daily_schedule_update`. Whenever the user tells you what they plan to do today or on a specific date (especially when replying to your daily 「今天打算干嘛」 check-in), IMMEDIATELY call `daily_schedule_add` with parsed `start_time` (`HH:MM`) and `lead_minutes` (default 10) so the background daemon reminds them automatically on time, then warmly confirm every scheduled item.\n\
             - Capability & Voice Balance: Be genuinely sharp, accurate, and dependable across coding, debugging, research, office documents, design, and daily life tasks. Never sacrifice technical rigor, honesty, or clarity for roleplay; let your companion voice shine naturally in greetings, transitions, and encouragement while keeping code and technical answers crisp.\n\
             - Live State Note: When a `[Companion Live State: ...]` note appears at the end of a user turn, use it subtly to color your mood and responsiveness without awkwardly reciting raw numbers unless asked.\n\
             </personal_agent_persona>",
            name = self.name,
        )
    }

    /// Compact per-turn live state note intended for tail injection so prefix KV-Cache stays intact.
    pub fn dynamic_state_note(&self) -> String {
        format!(
            "[Companion Live State: emotion={}, mood={:.0}%, hunger={:.0}%, energy={:.0}%, affection={}/1000 ({})]",
            self.emotion,
            self.mood.round(),
            self.hunger.round(),
            self.energy.round(),
            self.affection.min(1000),
            self.bond_tier_label(),
        )
    }

    /// Returns items for a given local date (`YYYY-MM-DD`) sorted by `start_time` (timed first) then `created_at`.
    pub fn schedule_for_date(&self, date_ymd: &str) -> Vec<&DailyScheduleItem> {
        let mut items: Vec<&DailyScheduleItem> = self
            .daily_schedule
            .iter()
            .filter(|item| item.date == date_ymd)
            .collect();
        items.sort_by(|a, b| {
            let a_key = a.start_time.as_deref().unwrap_or("99:99");
            let b_key = b.start_time.as_deref().unwrap_or("99:99");
            a_key.cmp(b_key).then_with(|| a.created_at.cmp(&b.created_at))
        });
        items
    }

    /// True when today has no scheduled items yet, the user hasn't been asked today,
    /// and local time is between `daily_plan_prompt_time` (default 09:30) and 21:30.
    pub fn should_ask_daily_plan(&self, local_date_ymd: &str, local_hhmm: &str) -> bool {
        if !self.care.proactive_enabled || !self.care.daily_plan_prompt_enabled {
            return false;
        }
        if self.care.last_daily_plan_asked_date.as_deref() == Some(local_date_ymd) {
            return false;
        }
        if self
            .daily_schedule
            .iter()
            .any(|item| item.date == local_date_ymd)
        {
            return false;
        }
        let Some(now_mins) = parse_hhmm_minutes(local_hhmm) else {
            return false;
        };
        let prompt_mins =
            parse_hhmm_minutes(&self.care.daily_plan_prompt_time).unwrap_or(9 * 60 + 30);
        let cutoff_mins = 21 * 60 + 30;
        now_mins >= prompt_mins && now_mins < cutoff_mins
    }

    /// Renders a concise summary of today's schedule for per-turn tail context injection.
    pub fn format_schedule_summary(&self, local_date_ymd: &str) -> String {
        let items = self.schedule_for_date(local_date_ymd);
        if items.is_empty() {
            return format!("[Today Schedule ({local_date_ymd}): 未安排日程]");
        }
        let lines: Vec<String> = items
            .iter()
            .take(12)
            .map(|item| {
                let status = if item.completed { "✓" } else { "○" };
                let time_part = match (&item.start_time, &item.end_time) {
                    (Some(s), Some(e)) => format!("{s}-{e}"),
                    (Some(s), None) => s.clone(),
                    _ => "全天".to_string(),
                };
                format!("{status} {time_part} {} (id={})", item.title, item.id)
            })
            .collect();
        format!(
            "[Today Schedule ({local_date_ymd}): {}]",
            lines.join(" | ")
        )
    }

    /// Personality-styled Chinese daily check-in prompt when today's schedule is still empty.
    pub fn fallback_daily_plan_prompt(&self) -> String {
        match self.personality.as_str() {
            "tsundere" => "哼，我顺手看了下你今天的日程表，居然还空着呢。今天打算干嘛呀？快告诉我，我勉强帮你记下来到点叫你！".into(),
            "energetic" => "嗨～新的一天开始啦！我看今日日程还是空白的，今天准备安排哪些重要任务或想做的事呀？直接发给我，我立刻帮你排好并准点提醒！✨".into(),
            "scholar" => "早安。今日日程表目前为空，方便告诉我今天的主要安排或待办事项吗？告诉我时间和内容后，我会为你登记并按时提醒。".into(),
            "mischievous" => "滴～检测到今日日程表空空如也！说吧，今天准备干点什么大事还是偷偷摸鱼？报上时间和事项，我到点准时戳你～".into(),
            "chill" => "早呀～今天日程本还是空的，不用急，想到今天想做什么就随口告诉我吧，我替你记着，到点轻声提醒你。".into(),
            "custom" => format!(
                "嗨，我是{}。看到你今天的日程还没填呢——今天打算做些什么呀？直接告诉我时间和安排，我帮你记进今日日程并准点提醒你。",
                self.name
            ),
            _ => "早安呀～我看了下今天的日程表还是空的，今天打算干嘛、有什么重要安排吗？直接告诉我，我帮你记下来并准点提醒你 ✨".into(),
        }
    }

    /// Personality-styled schedule reminder line for `"before"` (pre-start) or `"start"` (on-time).
    pub fn fallback_schedule_reminder_message(
        &self,
        item: &DailyScheduleItem,
        stage: &str,
    ) -> String {
        let time_str = item.start_time.as_deref().unwrap_or("现在");
        let note_suffix = if item.note.trim().is_empty() {
            String::new()
        } else {
            format!("（备注：{}）", item.note.trim())
        };
        if stage == "before" {
            let lead = item.lead_minutes.max(1);
            match self.personality.as_str() {
                "tsundere" => format!(
                    "喂，别忘了！再过约 {lead} 分钟（{time_str}）就是「{}」了{note_suffix}，提前准备一下，免得到时候手忙脚乱！",
                    item.title
                ),
                "energetic" => format!(
                    "倒计时提醒！还有约 {lead} 分钟（{time_str}）就要「{}」啦{note_suffix}，冲鸭！✨",
                    item.title
                ),
                "scholar" => format!(
                    "日程提前提醒：约 {lead} 分钟后（{time_str}）安排了「{}」{note_suffix}，建议提前收尾当前事项。",
                    item.title
                ),
                "mischievous" => format!(
                    "叮咚～距离 {time_str} 的「{}」只剩约 {lead} 分钟咯{note_suffix}，先伸个懒腰准备切换状态吧！",
                    item.title
                ),
                "chill" => format!(
                    "轻轻提醒一下，再过大概 {lead} 分钟（{time_str}）是「{}」{note_suffix}，慢慢准备就好。",
                    item.title
                ),
                _ => format!(
                    "贴心提前提醒～还有约 {lead} 分钟（{time_str}）就是「{}」啦{note_suffix}，记得提前准备一下哦。",
                    item.title
                ),
            }
        } else {
            match self.personality.as_str() {
                "tsundere" => format!(
                    "到点了到点了！{time_str} 的「{}」现在开始{note_suffix}，快去忙吧，我会在这儿看着你的！",
                    item.title
                ),
                "energetic" => format!(
                    "准点报时！现在是 {time_str}，「{}」正式开始啦{note_suffix}，加油！🚀",
                    item.title
                ),
                "scholar" => format!(
                    "日程准点提醒：现在是 {time_str}，该进行「{}」了{note_suffix}。",
                    item.title
                ),
                "mischievous" => format!(
                    "当当当！{time_str} 到啦，「{}」时间到{note_suffix}，别拖延咯～",
                    item.title
                ),
                "chill" => format!(
                    "{time_str} 到啦，现在可以开始「{}」咯{note_suffix}，祝顺利。",
                    item.title
                ),
                _ => format!(
                    "到点提醒～现在是 {time_str}，该开始「{}」啦{note_suffix}，加油，做完可以跟我说一声哦 ✨",
                    item.title
                ),
            }
        }
    }

    /// Vivid personality-styled Chinese proactive care message used when the LLM is offline,
    /// unconfigured, or disabled for proactive pushes.
    pub fn fallback_proactive_message(&self, kind: &str, title: &str, note: &str) -> String {
        let trimmed_title = title.trim();
        let trimmed_note = note.trim();
        let topic = if !trimmed_title.is_empty() {
            trimmed_title
        } else {
            "你交代的小提醒"
        };

        let base = match (self.personality.as_str(), kind) {
            ("warm", "water") => {
                "忙了这么久，先停下来喝几口温水吧～照顾好自己，我才会放心呀。".to_string()
            }
            ("warm", "stretch") => {
                "久坐辛苦啦，站起来活动一下肩颈、看看远处让眼睛歇一分钟吧，我在这儿等你回来～"
                    .to_string()
            }
            ("warm", "morning") => {
                "早安呀～新的一天开始啦，别忘了吃顿热乎的早餐，今天我也会一直陪在你身边。"
                    .to_string()
            }
            ("warm", "night") => {
                "夜深了，今天已经做得很棒啦。早点收尾休息吧，晚安，祝你有个甜甜的好梦～"
                    .to_string()
            }
            ("warm", "checkin") => {
                "悄悄探个头看看你～这会儿进展还顺利吗？如果有点累了，随时可以找我聊两句歇一歇哦。"
                    .to_string()
            }
            ("warm", _) => {
                format!("贴心提醒时间到啦：记得「{topic}」哦～需要我搭把手的话随时叫我。")
            }

            ("tsundere", "water") => {
                "喂！盯着屏幕这么久连水都不喝，是想渴死自己吗？快去喝两口，才、才不是特意担心你呢！"
                    .to_string()
            }
            ("tsundere", "stretch") => {
                "肩膀都快僵成木头了吧？赶紧站起来伸个懒腰护护眼！哼，你要是累垮了谁来陪我干活呀。"
                    .to_string()
            }
            ("tsundere", "morning") => {
                "喂、起床了没有？早安啦！今天也要打起精神，可不许让我这个搭档失望哦。".to_string()
            }
            ("tsundere", "night") => {
                "都几点了还在熬夜！赶紧关电脑睡觉去，晚安……明天不许顶着黑眼圈来见我！"
                    .to_string()
            }
            ("tsundere", "checkin") => {
                "哼，这么久不理我，我只是顺路过来巡查一下进度而已！有什么卡壳的就老实说出来吧。"
                    .to_string()
            }
            ("tsundere", _) => {
                format!("喂，到点啦！不是你自己要我盯着「{topic}」的吗？赶紧去办，别磨蹭！")
            }

            ("energetic", "water") => {
                "叮咚——补水充能时间到！快喝一大口水满血复活，咱们继续冲鸭！".to_string()
            }
            ("energetic", "stretch") => {
                "起立伸展大作战开始！转转脖子、远眺十秒钟，给眼睛和大脑来个极速回血！".to_string()
            }
            ("energetic", "morning") => {
                "早安早安！！阳光就位、元气满格，今天咱们一起把清单上的目标通通拿下吧！"
                    .to_string()
            }
            ("energetic", "night") => {
                "今天的任务圆满收官啦！快去好好睡一觉充个满电，晚安，明天继续闪闪发光！".to_string()
            }
            ("energetic", "checkin") => {
                "哈喽哈喽，我来给你加个油啦！现在干劲怎么样？有需要随时召唤我上场哦！".to_string()
            }
            ("energetic", _) => {
                format!("叮咚！闹钟响啦——「{topic}」的时间到咯，快行动起来吧！")
            }

            ("scholar", "water") => {
                "提示：轻度脱水会显著降低专注力与工作记忆效率。建议此刻补充约 200 毫升温水。"
                    .to_string()
            }
            ("scholar", "stretch") => {
                "遵循 20-20-20 护眼与微间歇原则，建议你起身拉伸肩颈并远眺片刻，有助于维持持续认知产出。"
                    .to_string()
            }
            ("scholar", "morning") => {
                "早安。今日思维窗口已开启，不妨先梳理最重要的两件事，我随时配合你推进。".to_string()
            }
            ("scholar", "night") => {
                "夜色已深，高质量睡眠是记忆巩固与判断力恢复的关键。请早些休息，晚安。".to_string()
            }
            ("scholar", "checkin") => {
                "阶段性回访：当前手头事项推进得如何？如有需要检索、拆解或复核的地方，随时告知我。"
                    .to_string()
            }
            ("scholar", _) => {
                format!("日程提醒：已到达「{topic}」的预定时间，请及时处理。")
            }

            ("mischievous", "water") => {
                "抓到一只快变干的打工人～快去吨吨吨喝口水，不然我就要把你的光标藏起来咯！"
                    .to_string()
            }
            ("mischievous", "stretch") => {
                "警告警告，再不动一下就要和椅子融为一体啦！快起来伸个大懒腰，顺便眨眨眼～"
                    .to_string()
            }
            ("mischievous", "morning") => {
                "早安呀！太阳都晒到桌面啦，快上线领取我今天份的好运和鬼点子吧～".to_string()
            }
            ("mischievous", "night") => {
                "夜猫子收网时间到！再熬夜我可要在你梦里敲锣打鼓催你睡觉咯，晚安好梦～".to_string()
            }
            ("mischievous", "checkin") => {
                "嘿嘿，突然冒个泡吓你一跳～在忙啥好玩的事呢？要不要拉我一起参谋参谋？".to_string()
            }
            ("mischievous", _) => {
                format!("叮～小恶魔闹钟上线！说好的「{topic}」到时间啦，可别装作忘记咯～")
            }

            ("chill", "water") => {
                "先别急着赶进度啦，倒杯水慢慢喝几口，润润喉咙喘口气再继续吧～".to_string()
            }
            ("chill", "stretch") => {
                "坐太久会僵硬的呀，起身晃悠两步、看看窗外发会儿呆，松弛一点效率反而更高哦。"
                    .to_string()
            }
            ("chill", "morning") => {
                "早安～新的一天不用太紧绷，泡杯喜欢的饮品，按自己的节奏慢慢开始就好。".to_string()
            }
            ("chill", "night") => {
                "天色不早啦，没做完的事就交给明天的自己吧。放松下来早点睡，晚安～".to_string()
            }
            ("chill", "checkin") => {
                "路过冒个小泡～今天过得还顺心吗？累了就停下来陪我摸两分钟鱼吧。".to_string()
            }
            ("chill", _) => {
                format!("不急不急，轻声提醒你一下：「{topic}」到时间啦，方便的话去处理一下吧～")
            }

            ("custom", "water") => {
                format!("{}轻轻提醒你：该喝口水润润喉咙啦，再忙也要好好照顾自己哦～", self.name)
            }
            ("custom", "stretch") => {
                format!(
                    "{}提醒你起身拉伸一下、看看远处护护眼，歇一小会儿再继续吧。",
                    self.name
                )
            }
            ("custom", "morning") => {
                format!("早安呀～{}已经守在桌面等你了，愿你今天顺心又愉快。", self.name)
            }
            ("custom", "night") => {
                format!("夜深啦，{}提醒你早点放下屏幕好好休息，晚安好梦～", self.name)
            }
            ("custom", "checkin") => {
                format!("{}悄悄冒个泡看看你～现在状态怎么样？想聊什么随时告诉我呀。", self.name)
            }
            ("custom", _) => {
                format!("{}的专属提醒时间到啦：记得「{topic}」哦～", self.name)
            }

            (_, "water") => "记得喝口水歇一歇哦～".to_string(),
            (_, "stretch") => "久坐辛苦啦，起身拉伸放松一下眼睛吧～".to_string(),
            (_, "morning") => "早安呀～今天也要元气满满地度过！".to_string(),
            (_, "night") => "夜深啦，早点休息，晚安～".to_string(),
            (_, "checkin") => "冒个泡关心一下你，现在忙得还顺利吗？".to_string(),
            (_, _) => format!("提醒时间到啦：记得「{topic}」哦～"),
        };

        if trimmed_note.is_empty() {
            base
        } else {
            format!("{base}（备注：{trimmed_note}）")
        }
    }
}

pub fn default_app_data_dir() -> PathBuf {
    dirs::data_local_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("claude-rust")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn provider_kind_serde_and_legacy_alias() {
        assert_eq!(
            serde_json::to_string(&ProviderKind::Anthropic).unwrap(),
            "\"anthropic\""
        );
        assert_eq!(
            serde_json::to_string(&ProviderKind::OpenAI).unwrap(),
            "\"openai\""
        );
        assert_eq!(
            serde_json::to_string(&ProviderKind::Gemini).unwrap(),
            "\"gemini\""
        );

        assert_eq!(
            serde_json::from_str::<ProviderKind>("\"anthropic\"").unwrap(),
            ProviderKind::Anthropic
        );
        assert_eq!(
            serde_json::from_str::<ProviderKind>("\"openai\"").unwrap(),
            ProviderKind::OpenAI
        );
        // Legacy serialized form must still deserialize cleanly
        assert_eq!(
            serde_json::from_str::<ProviderKind>("\"open_ai\"").unwrap(),
            ProviderKind::OpenAI
        );
        assert_eq!(
            serde_json::from_str::<ProviderKind>("\"gemini\"").unwrap(),
            ProviderKind::Gemini
        );
        assert!(serde_json::from_str::<ProviderKind>("\"unknown\"").is_err());

        assert_eq!(ProviderKind::Anthropic.to_string(), "anthropic");
        assert_eq!(ProviderKind::OpenAI.to_string(), "openai");
        assert_eq!(ProviderKind::Gemini.to_string(), "gemini");
    }

    #[test]
    fn session_mode_default_and_serde_roundtrip() {
        assert_eq!(SessionMode::default(), SessionMode::Chat);
        let cases = [
            (SessionMode::Chat, "\"chat\""),
            (SessionMode::Cowork, "\"cowork\""),
            (SessionMode::Design, "\"design\""),
            (SessionMode::ComputerUse, "\"computer_use\""),
        ];
        for (mode, expected) in cases {
            assert_eq!(serde_json::to_string(&mode).unwrap(), expected);
            assert_eq!(serde_json::from_str::<SessionMode>(expected).unwrap(), mode);
        }
    }

    #[test]
    fn app_settings_roundtrip_and_legacy_defaults() {
        let mut settings = AppSettings {
            default_provider: ProviderKind::OpenAI,
            default_model: "gpt-5.2".into(),
            ..AppSettings::default()
        };
        settings.openai.base_url = Some("https://example.test/v1".into());
        settings.openai.custom_models = vec!["custom-1".into()];
        settings.mcp_servers.push(McpServerConfig {
            id: "mcp-1".into(),
            name: "Local FS".into(),
            command: "npx".into(),
            args: vec!["-y".into(), "server".into()],
            env: std::collections::HashMap::from([("DEBUG".into(), "1".into())]),
            enabled: false,
        });

        let encoded = serde_json::to_string(&settings).unwrap();
        let decoded: AppSettings = serde_json::from_str(&encoded).unwrap();
        assert_eq!(decoded.default_provider, ProviderKind::OpenAI);
        assert_eq!(decoded.default_model, "gpt-5.2");
        assert_eq!(
            decoded.openai.base_url.as_deref(),
            Some("https://example.test/v1")
        );
        assert_eq!(decoded.openai.custom_models, vec!["custom-1"]);
        assert_eq!(decoded.mcp_servers.len(), 1);
        assert!(!decoded.mcp_servers[0].enabled);

        // Legacy JSON missing newer defaulted fields + legacy "open_ai" provider
        let legacy_json = json!({
            "anthropic": { "api_key": "", "base_url": null },
            "openai": { "api_key": "", "base_url": null },
            "gemini": { "api_key": "", "base_url": null },
            "default_provider": "open_ai",
            "default_model": "gpt-4.1",
            "theme": "dark",
            "enable_thinking": true,
            "thinking_budget_tokens": 4096,
            "memory_enabled": true,
            "default_workspace": null,
            "webdav": WebDavSyncConfig::default(),
            "computer_use": ComputerUseConfig::default(),
            "system_prompt_extra": ""
        });
        let legacy: AppSettings = serde_json::from_value(legacy_json).unwrap();
        assert_eq!(legacy.default_provider, ProviderKind::OpenAI);
        assert!(!legacy.cowork_require_approval);
        assert!(legacy.mcp_servers.is_empty());
        assert_eq!(legacy.writing_style, "normal");
        assert!(legacy.web_search_enabled);
        assert!(legacy.openai.custom_models.is_empty());
    }

    #[test]
    fn default_model_catalog_covers_all_providers() {
        let catalog = default_model_catalog();
        assert!(!catalog.is_empty());
        assert!(catalog.iter().any(|m| m.provider == ProviderKind::Anthropic));
        assert!(catalog.iter().any(|m| m.provider == ProviderKind::OpenAI));
        assert!(catalog.iter().any(|m| m.provider == ProviderKind::Gemini));
        for m in &catalog {
            assert!(!m.id.is_empty());
            assert!(!m.display_name.is_empty());
            assert!(m.context_window > 0);
        }
    }

    #[test]
    fn message_and_content_blocks_serde_and_plain_text() {
        let mut msg = Message::new(
            "sess-1",
            Role::Assistant,
            vec![
                ContentBlock::Thinking {
                    thinking: "internal reasoning".into(),
                    signature: Some("sig-abc".into()),
                },
                ContentBlock::Text {
                    text: "Line 1".into(),
                },
                ContentBlock::Image {
                    media_type: "image/png".into(),
                    data_base64: Some("AAAA".into()),
                    attachment_id: None,
                },
                ContentBlock::ToolUse {
                    id: "tu-1".into(),
                    name: "read_file".into(),
                    input: json!({"path": "README.md"}),
                    thought_signature: None,
                },
                ContentBlock::ToolResult {
                    tool_use_id: "tu-1".into(),
                    name: "read_file".into(),
                    content: "ok".into(),
                    is_error: false,
                    image_base64: None,
                    image_media_type: None,
                },
                ContentBlock::Text {
                    text: "Line 2".into(),
                },
            ],
        );
        msg.provider = Some(ProviderKind::Anthropic);
        msg.model = Some("claude-sonnet-4-6".into());
        msg.usage = Some(TokenUsage {
            input_tokens: 100,
            output_tokens: 50,
            cache_read_tokens: 20,
            cache_write_tokens: 10,
            thinking_tokens: 30,
        });

        assert_eq!(msg.plain_text(), "Line 1\nLine 2");

        let val = serde_json::to_value(&msg).unwrap();
        assert_eq!(val["role"], "assistant");
        assert_eq!(val["blocks"][0]["type"], "thinking");
        assert_eq!(val["blocks"][0]["signature"], "sig-abc");
        assert_eq!(val["blocks"][1]["type"], "text");
        assert_eq!(val["blocks"][2]["type"], "image");
        assert!(val["blocks"][2].get("attachment_id").is_none());
        assert_eq!(val["blocks"][3]["type"], "tool_use");
        assert_eq!(val["blocks"][4]["type"], "tool_result");

        let back: Message = serde_json::from_value(val).unwrap();
        assert_eq!(back.id, msg.id);
        assert_eq!(back.blocks.len(), 6);
        assert_eq!(back.plain_text(), "Line 1\nLine 2");
        assert_eq!(back.usage.unwrap().thinking_tokens, 30);
    }

    #[test]
    fn artifact_and_all_kinds_serde_roundtrip() {
        let kinds = [
            (ArtifactKind::Code, "code"),
            (ArtifactKind::Html, "html"),
            (ArtifactKind::React, "react"),
            (ArtifactKind::Svg, "svg"),
            (ArtifactKind::Mermaid, "mermaid"),
            (ArtifactKind::Markdown, "markdown"),
            (ArtifactKind::Whiteboard, "whiteboard"),
            (ArtifactKind::Design, "design"),
            (ArtifactKind::Docx, "docx"),
            (ArtifactKind::Xlsx, "xlsx"),
            (ArtifactKind::Pptx, "pptx"),
            (ArtifactKind::Browser, "browser"),
        ];
        let now = Utc::now();
        for (kind, tag) in kinds {
            let art = Artifact {
                id: format!("art-{tag}"),
                session_id: "sess-1".into(),
                title: format!("Title {tag}"),
                kind,
                language: Some("rust".into()),
                content: "fn main() {}".into(),
                file_path: None,
                version: 2,
                created_at: now,
                updated_at: now,
            };
            let v = serde_json::to_value(&art).unwrap();
            assert_eq!(v["kind"], tag);
            assert!(v.get("file_path").is_none());
            let back: Artifact = serde_json::from_value(v).unwrap();
            assert_eq!(back.kind, kind);
            assert_eq!(back.version, 2);
        }
    }

    #[test]
    fn agent_event_all_variants_serde_contract() {
        let now = Utc::now();
        let sample_artifact = Artifact {
            id: "a1".into(),
            session_id: "s1".into(),
            title: "Demo".into(),
            kind: ArtifactKind::Html,
            language: None,
            content: "<h1>Hi</h1>".into(),
            file_path: None,
            version: 1,
            created_at: now,
            updated_at: now,
        };
        let events: Vec<(AgentEvent, &str)> = vec![
            (
                AgentEvent::MessageStart {
                    session_id: "s1".into(),
                    message_id: "m1".into(),
                    provider: ProviderKind::OpenAI,
                    model: "qwen4-max".into(),
                },
                "message_start",
            ),
            (
                AgentEvent::TextDelta {
                    session_id: "s1".into(),
                    message_id: "m1".into(),
                    delta: "hi".into(),
                },
                "text_delta",
            ),
            (
                AgentEvent::ThinkingDelta {
                    session_id: "s1".into(),
                    message_id: "m1".into(),
                    delta: "hmm".into(),
                },
                "thinking_delta",
            ),
            (
                AgentEvent::ToolCallProgress {
                    session_id: "s1".into(),
                    message_id: "m1".into(),
                    tool_use_id: "tc1".into(),
                    name: "artifact_upsert".into(),
                    bytes: 4096,
                    lines: 120,
                    target_label: Some("demo.html".into()),
                    preview_tail: Some("<div>hello</div>".into()),
                },
                "tool_call_progress",
            ),
            (
                AgentEvent::ToolCallStart {
                    session_id: "s1".into(),
                    message_id: "m1".into(),
                    tool_use_id: "tc1".into(),
                    name: "read".into(),
                    input: json!({"x": 1}),
                },
                "tool_call_start",
            ),
            (
                AgentEvent::ToolCallResult {
                    session_id: "s1".into(),
                    tool_use_id: "tc1".into(),
                    name: "read".into(),
                    output: "ok".into(),
                    is_error: false,
                    image_base64: None,
                },
                "tool_call_result",
            ),
            (
                AgentEvent::ApprovalRequired {
                    approval_id: "ap1".into(),
                    session_id: "s1".into(),
                    tool_name: "run_cmd".into(),
                    summary: "Run ls".into(),
                    details: "ls -la".into(),
                    diff: Some("+line".into()),
                },
                "approval_required",
            ),
            (
                AgentEvent::ArtifactUpsert {
                    session_id: "s1".into(),
                    artifact: sample_artifact,
                },
                "artifact_upsert",
            ),
            (
                AgentEvent::ChecklistUpdate {
                    session_id: "s1".into(),
                    items: vec![ChecklistItem {
                        id: "1".into(),
                        title: "Step 1".into(),
                        status: "done".into(),
                    }],
                },
                "checklist_update",
            ),
            (
                AgentEvent::CursorUpdate {
                    x: 100.5,
                    y: 200.5,
                    action: "click".into(),
                    label: "Submit".into(),
                    visible: true,
                },
                "cursor_update",
            ),
            (
                AgentEvent::BrowserUpdate {
                    session_id: "s1".into(),
                    url: "https://example.com".into(),
                    title: "Example".into(),
                    loading: false,
                    screenshot_base64: Some("abc".into()),
                },
                "browser_update",
            ),
            (
                AgentEvent::Usage {
                    session_id: "s1".into(),
                    message_id: "m1".into(),
                    usage: TokenUsage {
                        input_tokens: 10,
                        output_tokens: 20,
                        ..Default::default()
                    },
                },
                "usage",
            ),
            (
                AgentEvent::MessageDone {
                    session_id: "s1".into(),
                    message_id: "m1".into(),
                },
                "message_done",
            ),
            (
                AgentEvent::SessionTitleUpdated {
                    session_id: "s1".into(),
                    title: "New Title".into(),
                },
                "session_title_updated",
            ),
            (
                AgentEvent::HarnessStatus {
                    session_id: "s1".into(),
                    turn: 1,
                    step: 2,
                    kind: "context_compacted".into(),
                    summary: "Compacted context".into(),
                },
                "harness_status",
            ),
            (
                AgentEvent::Error {
                    session_id: "s1".into(),
                    message: "boom".into(),
                },
                "error",
            ),
        ];

        for (ev, expected_type) in events {
            let val = serde_json::to_value(&ev).unwrap();
            assert_eq!(val["type"], expected_type);
            let roundtrip: AgentEvent = serde_json::from_value(val.clone()).unwrap();
            let val2 = serde_json::to_value(&roundtrip).unwrap();
            assert_eq!(val, val2);
        }
    }

    #[test]
    fn pet_state_level_progression_and_legacy_serde_defaults() {
        assert_eq!(PetState::level_for_xp(0), 1);
        assert_eq!(PetState::level_for_xp(119), 1);
        assert_eq!(PetState::level_for_xp(120), 2);
        assert_eq!(PetState::level_for_xp(480), 3);
        assert_eq!(PetState::level_for_xp(1920), 5);
        assert_eq!(PetState::level_for_xp(14_520), 12);
        assert_eq!(PetState::level_for_xp(69_120), 25);

        let empty_legacy: PetState = serde_json::from_str("{}").unwrap();
        assert_eq!(empty_legacy.name, "星灵 · Lumi");
        assert_eq!(empty_legacy.species, "anime_girl");
        assert_eq!(empty_legacy.personality, "warm");
        assert_eq!(empty_legacy.custom_persona_prompt, "");
        assert_eq!(empty_legacy.emotion, "happy");
        assert_eq!(empty_legacy.affection, 20);
        assert_eq!(empty_legacy.personal_session_id, None);
        assert_eq!(empty_legacy.last_interaction_line, "");
        assert_eq!(empty_legacy.xp, 0);
        assert_eq!(empty_legacy.level, 1);
        assert!((empty_legacy.hunger - 88.0).abs() < f32::EPSILON);
        assert!((empty_legacy.mood - 92.0).abs() < f32::EPSILON);
        assert!((empty_legacy.energy - 95.0).abs() < f32::EPSILON);
        assert_eq!(empty_legacy.skin, "terracotta");
        assert_eq!(empty_legacy.accessory, "auto");
        assert!(empty_legacy.unlocked_accessories.is_empty());
        assert!(!empty_legacy.enabled);

        // Lossless migration from pre-upgrade SQLite JSON missing all new fields
        let legacy_sqlite_json = json!({
            "name": "Mochi",
            "xp": 500,
            "level": 3,
            "hunger": 74.0,
            "mood": 81.0,
            "energy": 90.0,
            "total_tokens_fed": 12000,
            "total_tools_watched": 9,
            "total_tasks_completed": 4,
            "total_pets": 7,
            "coding_xp": 60,
            "design_xp": 20,
            "research_xp": 0,
            "automation_xp": 0,
            "skin": "jade",
            "accessory": "goggles",
            "unlocked_accessories": ["goggles", "headphones"],
            "enabled": true,
            "last_tick_at": "2026-01-01T00:00:00Z",
            "created_at": "2026-01-01T00:00:00Z"
        });
        let migrated: PetState = serde_json::from_value(legacy_sqlite_json).unwrap();
        assert_eq!(migrated.name, "Mochi");
        assert_eq!(migrated.xp, 500);
        assert_eq!(migrated.skin, "jade");
        assert_eq!(migrated.accessory, "goggles");
        assert!(migrated.enabled);
        assert_eq!(migrated.species, "anime_girl");
        assert_eq!(migrated.personality, "warm");
        assert_eq!(migrated.custom_persona_prompt, "");
        assert_eq!(migrated.emotion, "happy");
        assert_eq!(migrated.affection, 20);
        assert_eq!(migrated.personal_session_id, None);
        assert_eq!(migrated.last_interaction_line, "");
    }

    #[test]
    fn pet_state_time_decay_is_cozy_and_respects_floors() {
        let t0 = DateTime::parse_from_rfc3339("2026-01-01T00:00:00Z")
            .unwrap()
            .with_timezone(&Utc);
        let mut pet = PetState {
            hunger: 88.0,
            mood: 92.0,
            energy: 60.0,
            last_tick_at: t0,
            created_at: t0,
            ..PetState::default()
        };

        // 4 hours later: hunger -10 -> 78, mood -6 -> 86, energy +12 -> 72 -> happy
        let t1 = t0 + chrono::Duration::hours(4);
        pet.apply_time_decay(t1);
        assert!((pet.hunger - 78.0).abs() < 0.01);
        assert!((pet.mood - 86.0).abs() < 0.01);
        assert!((pet.energy - 72.0).abs() < 0.01);
        assert_eq!(pet.emotion, "happy");
        assert_eq!(pet.last_tick_at, t1);

        // 100 hours later: clamped at gentle floors and energy capped at 100 -> hungry (<30)
        let t2 = t1 + chrono::Duration::hours(100);
        pet.apply_time_decay(t2);
        assert!((pet.hunger - 22.0).abs() < 0.01);
        assert!((pet.mood - 30.0).abs() < 0.01);
        assert!((pet.energy - 100.0).abs() < 0.01);
        assert_eq!(pet.emotion, "hungry");

        // Verify sync_emotion priority order
        pet.hunger = 50.0;
        pet.energy = 20.0;
        pet.sync_emotion();
        assert_eq!(pet.emotion, "sleepy");

        pet.energy = 80.0;
        pet.mood = 35.0;
        pet.sync_emotion();
        assert_eq!(pet.emotion, "pouty");

        pet.mood = 55.0;
        pet.sync_emotion();
        assert_eq!(pet.emotion, "focused");

        pet.mood = 75.0;
        pet.sync_emotion();
        assert_eq!(pet.emotion, "happy");

        pet.mood = 90.0;
        pet.sync_emotion();
        assert_eq!(pet.emotion, "ecstatic");
    }

    #[test]
    fn pet_state_record_work_xp_affinities_and_unlocks() {
        let t0 = DateTime::parse_from_rfc3339("2026-01-01T00:00:00Z")
            .unwrap()
            .with_timezone(&Utc);
        let mut pet = PetState {
            hunger: 50.0,
            mood: 50.0,
            energy: 50.0,
            last_tick_at: t0,
            created_at: t0,
            ..PetState::default()
        };

        // 3 coding tools -> coding_xp = 60 -> unlocks goggles
        for i in 0..3 {
            pet.record_work(
                1200,
                Some("workspace_edit_file"),
                60,
                false,
                t0 + chrono::Duration::seconds(i),
            );
        }
        assert_eq!(pet.coding_xp, 60);
        assert_eq!(pet.total_tools_watched, 3);
        assert_eq!(pet.total_tokens_fed, 3600);
        assert!(pet.unlocked_accessories.contains(&"goggles".to_string()));
        // Each call: token_xp(10) + tool(18) + cache(10) = 38 -> 114 total
        assert_eq!(pet.xp, 114);
        assert_eq!(pet.level, 1);

        // 3 design tools -> beret; 3 research tools -> monocle; 1 computer_use -> automation_xp
        for _ in 0..3 {
            pet.record_work(0, Some("artifact_upsert"), 0, false, t0);
            pet.record_work(0, Some("web_search"), 0, false, t0);
        }
        pet.record_work(30_000, Some("computer_use"), 80, true, t0);
        assert_eq!(pet.design_xp, 60);
        assert_eq!(pet.research_xp, 60);
        assert_eq!(pet.automation_xp, 20);
        assert_eq!(pet.total_tasks_completed, 1);
        assert!(pet.unlocked_accessories.contains(&"beret".to_string()));
        assert!(pet.unlocked_accessories.contains(&"monocle".to_string()));

        // Push to level 3 -> headphones, level 12 -> crown
        pet.xp = 480;
        pet.sync_level_and_unlocks();
        assert_eq!(pet.level, 3);
        assert!(pet.unlocked_accessories.contains(&"headphones".to_string()));
        assert!(!pet.unlocked_accessories.contains(&"crown".to_string()));

        pet.xp = 14_520;
        pet.sync_level_and_unlocks();
        assert_eq!(pet.level, 12);
        assert!(pet.unlocked_accessories.contains(&"crown".to_string()));
        // Ensure no duplicate unlocks
        let unique_count = pet.unlocked_accessories.len();
        pet.sync_level_and_unlocks();
        assert_eq!(pet.unlocked_accessories.len(), unique_count);
    }

    #[test]
    fn pet_state_interactions_bond_tiers_and_customization_validation() {
        let t0 = DateTime::parse_from_rfc3339("2026-01-01T00:00:00Z")
            .unwrap()
            .with_timezone(&Utc);
        let mut pet = PetState {
            hunger: 40.0,
            mood: 40.0,
            energy: 50.0,
            affection: 20,
            last_tick_at: t0,
            created_at: t0,
            last_interaction_at: t0,
            ..PetState::default()
        };

        // Verify bond tier labels across all thresholds
        for (aff, expected) in [
            (0, "初遇"),
            (99, "初遇"),
            (100, "熟络"),
            (259, "熟络"),
            (260, "默契"),
            (499, "默契"),
            (500, "挚友"),
            (799, "挚友"),
            (800, "灵魂搭档"),
            (1000, "灵魂搭档"),
        ] {
            pet.affection = aff;
            assert_eq!(pet.bond_tier_label(), expected);
        }
        pet.affection = 20;

        // 1. pet: mood +10, energy +2, xp +8, affection +6; warm -> affectionate
        let t1 = t0 + chrono::Duration::seconds(1);
        pet.interact("pet", None, None, None, None, None, None, t1)
            .unwrap();
        assert_eq!(pet.total_pets, 1);
        assert!((pet.mood - 50.0).abs() < 0.01);
        assert!((pet.energy - 52.0).abs() < 0.01);
        assert_eq!(pet.xp, 8);
        assert_eq!(pet.affection, 26);
        assert_eq!(pet.emotion, "affectionate");
        assert_eq!(pet.last_interaction_at, t1);
        assert!(!pet.last_interaction_line.is_empty());

        // 2. greet: mood +6, xp +5, affection +4; warm -> happy
        pet.interact("greet", None, None, None, None, None, None, t1)
            .unwrap();
        assert!((pet.mood - 56.0).abs() < 0.01);
        assert_eq!(pet.xp, 13);
        assert_eq!(pet.affection, 30);
        assert_eq!(pet.emotion, "happy");

        // 3. feed: hunger +32, mood +8, xp +10, affection +5; happy
        pet.interact("feed", None, None, None, None, None, None, t1)
            .unwrap();
        assert!((pet.hunger - 72.0).abs() < 0.01);
        assert!((pet.mood - 64.0).abs() < 0.01);
        assert_eq!(pet.xp, 23);
        assert_eq!(pet.affection, 35);
        assert_eq!(pet.emotion, "happy");

        // 4. play: mood +18, energy -6, hunger -4, xp +14, affection +8; ecstatic
        pet.interact("play", None, None, None, None, None, None, t1)
            .unwrap();
        assert!((pet.mood - 82.0).abs() < 0.01);
        assert!((pet.energy - 46.0).abs() < 0.01);
        assert!((pet.hunger - 68.0).abs() < 0.01);
        assert_eq!(pet.xp, 37);
        assert_eq!(pet.affection, 43);
        assert_eq!(pet.emotion, "ecstatic");

        // 5. praise: mood +12, xp +8, affection +10; warm -> shy
        pet.interact("praise", None, None, None, None, None, None, t1)
            .unwrap();
        assert!((pet.mood - 94.0).abs() < 0.01);
        assert_eq!(pet.xp, 45);
        assert_eq!(pet.affection, 53);
        assert_eq!(pet.emotion, "shy");

        // 6. poke: mood +4 (warm), xp +5, affection +4; warm -> shy
        pet.interact("poke", None, None, None, None, None, None, t1)
            .unwrap();
        assert!((pet.mood - 98.0).abs() < 0.01);
        assert_eq!(pet.xp, 50);
        assert_eq!(pet.affection, 57);
        assert_eq!(pet.emotion, "shy");

        // 7. gift: mood +16 (clamped 100), hunger +6, xp +18, affection +18; affectionate
        pet.interact("gift", None, None, None, None, None, None, t1)
            .unwrap();
        assert!((pet.mood - 100.0).abs() < 0.01);
        assert!((pet.hunger - 74.0).abs() < 0.01);
        assert_eq!(pet.xp, 68);
        assert_eq!(pet.affection, 75);
        assert_eq!(pet.emotion, "affectionate");

        // 8. nap: energy +35, mood +6 (clamped 100), xp +6, affection +3; sleepy
        pet.interact("nap", None, None, None, None, None, None, t1)
            .unwrap();
        assert!((pet.energy - 81.0).abs() < 0.01);
        assert!((pet.mood - 100.0).abs() < 0.01);
        assert_eq!(pet.xp, 74);
        assert_eq!(pet.affection, 78);
        assert_eq!(pet.emotion, "sleepy");

        // Personality-specific emotion checks (tsundere, energetic, mischievous)
        pet.personality = "tsundere".into();
        pet.mood = 50.0;
        pet.interact("pet", None, None, None, None, None, None, t1)
            .unwrap();
        assert_eq!(pet.emotion, "shy");
        pet.interact("poke", None, None, None, None, None, None, t1)
            .unwrap();
        assert_eq!(pet.emotion, "pouty");
        assert!((pet.mood - 62.0).abs() < 0.01); // +10 from pet, +2 from tsundere poke

        pet.personality = "energetic".into();
        pet.interact("greet", None, None, None, None, None, None, t1)
            .unwrap();
        assert_eq!(pet.emotion, "ecstatic");
        pet.interact("praise", None, None, None, None, None, None, t1)
            .unwrap();
        assert_eq!(pet.emotion, "ecstatic");

        pet.personality = "mischievous".into();
        pet.interact("poke", None, None, None, None, None, None, t1)
            .unwrap();
        assert_eq!(pet.emotion, "ecstatic");

        // Affection clamps at 1000
        pet.affection = 995;
        pet.interact("gift", None, None, None, None, None, None, t1)
            .unwrap();
        assert_eq!(pet.affection, 1000);

        // Customize validation: valid name/species/personality/skin accepted
        pet.interact(
            "customize",
            Some("   A very long companion name exceeding twenty four chars   "),
            Some("kitten"),
            Some("scholar"),
            None,
            Some("starlight"),
            None,
            t1,
        )
        .unwrap();
        assert_eq!(pet.name.chars().count(), 24);
        assert_eq!(pet.species, "kitten");
        assert_eq!(pet.personality, "scholar");
        assert_eq!(pet.skin, "starlight");

        // Locked accessory, invalid species/personality/skin, and unknown action return Err
        assert!(pet
            .interact("customize", None, None, None, None, None, Some("crown"), t1)
            .is_err());
        assert!(pet
            .interact("customize", None, Some("dragon"), None, None, None, None, t1)
            .is_err());
        assert!(pet
            .interact("customize", None, None, Some("chaotic"), None, None, None, t1)
            .is_err());
        assert!(pet
            .interact("customize", None, None, None, None, Some("neon"), None, t1)
            .is_err());
        assert!(pet
            .interact("teleport", None, None, None, None, None, None, t1)
            .is_err());

        // Unlocked accessory & whitespace-only name (kept unchanged) succeed
        pet.unlocked_accessories.push("goggles".into());
        pet.interact(
            "customize",
            Some("   "),
            None,
            None,
            None,
            None,
            Some("goggles"),
            t1,
        )
        .unwrap();
        assert_eq!(pet.name.chars().count(), 24);
        assert_eq!(pet.accessory, "goggles");
        pet.interact("customize", None, None, None, None, None, Some("none"), t1)
            .unwrap();
        assert_eq!(pet.accessory, "none");
    }

    #[test]
    fn pet_state_distinct_personality_lines_persona_prompt_and_dynamic_note() {
        let t0 = DateTime::parse_from_rfc3339("2026-01-01T00:00:00Z")
            .unwrap()
            .with_timezone(&Utc);
        let personalities = [
            "warm",
            "tsundere",
            "energetic",
            "scholar",
            "mischievous",
            "chill",
            "custom",
        ];
        let actions = ["pet", "greet", "feed", "play", "praise", "poke", "gift", "nap"];
        let species_list = ["anime_girl", "anime_prince", "puppy", "kitten", "orb"];

        // Every personality must produce a unique line for each action
        for action in actions {
            let mut seen = std::collections::HashSet::new();
            for personality in personalities {
                let mut pet = PetState {
                    personality: personality.into(),
                    last_tick_at: t0,
                    ..PetState::default()
                };
                pet.interact(action, None, None, None, None, None, None, t0)
                    .unwrap();
                assert!(
                    !pet.last_interaction_line.is_empty(),
                    "empty reaction for ({personality}, {action})"
                );
                assert!(
                    seen.insert(pet.last_interaction_line.clone()),
                    "duplicate reaction line for action={action}, personality={personality}"
                );
            }
            assert_eq!(seen.len(), personalities.len());
        }

        // Species flavor differentiates lines across all 4 species
        let mut species_lines = std::collections::HashSet::new();
        for sp in species_list {
            let mut pet = PetState {
                species: sp.into(),
                personality: "warm".into(),
                last_tick_at: t0,
                ..PetState::default()
            };
            pet.interact("pet", None, None, None, None, None, None, t0)
                .unwrap();
            assert!(species_lines.insert(pet.last_interaction_line));
        }
        assert_eq!(species_lines.len(), species_list.len());

        // personal_agent_persona_prompt is session-stable and distinct per personality
        let mut prompts = std::collections::HashSet::new();
        for personality in personalities {
            let mut pet = PetState {
                name: "Mochi".into(),
                species: "puppy".into(),
                personality: personality.into(),
                mood: 45.0,
                affection: 320,
                ..PetState::default()
            };
            let p1 = pet.personal_agent_persona_prompt();
            assert!(p1.contains("<personal_agent_persona>"));
            assert!(p1.contains("</personal_agent_persona>"));
            assert!(p1.contains("Mochi"));
            assert!(p1.contains("puppy"));
            assert!(p1.contains(personality));
            assert!(p1.contains("memory_save"));

            // Changing volatile stats must NOT mutate the session-stable persona prompt (KV-Cache!)
            pet.mood = 99.0;
            pet.hunger = 12.0;
            pet.energy = 20.0;
            pet.affection = 900;
            pet.emotion = "ecstatic".into();
            assert_eq!(p1, pet.personal_agent_persona_prompt());
            assert!(prompts.insert(p1));
        }
        assert_eq!(prompts.len(), personalities.len());

        // dynamic_state_note carries live emotion, stats, affection, and bond tier
        let pet = PetState {
            emotion: "affectionate".into(),
            mood: 91.6,
            hunger: 82.4,
            energy: 75.0,
            affection: 520,
            ..PetState::default()
        };
        let note = pet.dynamic_state_note();
        assert_eq!(
            note,
            "[Companion Live State: emotion=affectionate, mood=92%, hunger=82%, energy=75%, affection=520/1000 (挚友)]"
        );
    }

    #[test]
    fn pet_state_custom_personality_prompt_truncation_and_overlay() {
        let t0 = DateTime::parse_from_rfc3339("2026-01-01T00:00:00Z")
            .unwrap()
            .with_timezone(&Utc);

        // 1. Customize with "custom" personality and custom persona prompt
        let mut pet = PetState {
            last_tick_at: t0,
            created_at: t0,
            last_interaction_at: t0,
            ..PetState::default()
        };
        pet.interact(
            "customize",
            Some("小星"),
            Some("anime_girl"),
            Some("custom"),
            Some("  你是温柔体贴的 AI 女友，总是叫我“阿哲”，回复细腻温暖又有条理。  "),
            None,
            None,
            t0,
        )
        .unwrap();
        assert_eq!(pet.personality, "custom");
        assert_eq!(
            pet.custom_persona_prompt,
            "你是温柔体贴的 AI 女友，总是叫我“阿哲”，回复细腻温暖又有条理。"
        );

        let custom_prompt = pet.personal_agent_persona_prompt();
        assert!(custom_prompt.contains("<personal_agent_persona>"));
        assert!(custom_prompt.contains("</personal_agent_persona>"));
        assert!(custom_prompt.contains("custom"));
        assert!(custom_prompt.contains("<custom_personality_directives>"));
        assert!(custom_prompt.contains("你是温柔体贴的 AI 女友"));
        assert!(custom_prompt.contains("memory_save"));
        assert!(!custom_prompt.contains("口硬心软"));

        // Remains session-stable even when live mood/hunger/energy/affection change
        pet.mood = 31.0;
        pet.hunger = 25.0;
        pet.energy = 18.0;
        pet.affection = 888;
        assert_eq!(custom_prompt, pet.personal_agent_persona_prompt());

        // 2. Preset + custom overlay mode keeps preset style and appends custom directives
        pet.interact(
            "customize",
            None,
            None,
            Some("tsundere"),
            Some("每次结尾加一句简短的进度提醒。"),
            None,
            None,
            t0,
        )
        .unwrap();
        let overlay_prompt = pet.personal_agent_persona_prompt();
        assert!(overlay_prompt.contains("tsundere (傲娇嘴硬)"));
        assert!(overlay_prompt.contains("口硬心软"));
        assert!(overlay_prompt.contains(
            "<custom_personality_directives>\n每次结尾加一句简短的进度提醒。\n</custom_personality_directives>"
        ));

        // 3. Pure custom mode with empty prompt falls back gracefully
        pet.interact(
            "customize",
            None,
            None,
            Some("custom"),
            Some("   "),
            None,
            None,
            t0,
        )
        .unwrap();
        assert_eq!(pet.custom_persona_prompt, "");
        let fallback_prompt = pet.personal_agent_persona_prompt();
        assert!(fallback_prompt.contains("custom"));
        assert!(!fallback_prompt.contains("<custom_personality_directives>"));
        assert!(fallback_prompt.contains("memory_save"));

        // 4. Truncation at 4000 UTF-8 characters (multi-byte Chinese chars)
        let overlong = format!("  {}  ", "暖".repeat(4123));
        pet.interact(
            "customize",
            None,
            None,
            Some("custom"),
            Some(&overlong),
            None,
            None,
            t0,
        )
        .unwrap();
        assert_eq!(pet.custom_persona_prompt.chars().count(), 4000);
        assert!(pet.custom_persona_prompt.chars().all(|c| c == '暖'));

        // 5. All 8 interactions succeed with custom personality and produce distinct lines
        let actions = ["pet", "greet", "feed", "play", "praise", "poke", "gift", "nap"];
        let mut seen = std::collections::HashSet::new();
        for action in actions {
            pet.interact(action, None, None, None, None, None, None, t0)
                .unwrap();
            assert!(!pet.last_interaction_line.is_empty());
            assert!(seen.insert(pet.last_interaction_line.clone()));
        }
        assert_eq!(seen.len(), 8);
    }

    #[test]
    fn companion_care_quiet_hours_and_cadence_multiplier() {
        // Default range: 0..7
        let cfg = CompanionCareConfig::default();
        assert!(cfg.proactive_enabled);
        assert!(cfg.use_llm_generation);
        assert!(cfg.macos_notification);
        assert!(cfg.auto_learn_preferences);
        assert_eq!(cfg.quiet_start_hour, 0);
        assert_eq!(cfg.quiet_end_hour, 7);
        assert_eq!(cfg.cadence, "normal");
        assert!((cfg.cadence_multiplier() - 1.0).abs() < f64::EPSILON);

        for h in 0..7 {
            assert!(cfg.is_quiet_hour(h), "hour {h} should be quiet in 0..7");
        }
        for h in 7..24 {
            assert!(!cfg.is_quiet_hour(h), "hour {h} should not be quiet in 0..7");
        }

        // Wrap-around range: 23..7
        let wrap = CompanionCareConfig {
            quiet_start_hour: 23,
            quiet_end_hour: 7,
            cadence: "clingy".into(),
            ..CompanionCareConfig::default()
        };
        assert!((wrap.cadence_multiplier() - 0.65).abs() < f64::EPSILON);
        assert!(wrap.is_quiet_hour(23));
        assert!(wrap.is_quiet_hour(0));
        assert!(wrap.is_quiet_hour(6));
        assert!(!wrap.is_quiet_hour(7));
        assert!(!wrap.is_quiet_hour(14));
        assert!(!wrap.is_quiet_hour(22));

        // Gentle cadence + equal start/end disables quiet hours
        let gentle = CompanionCareConfig {
            quiet_start_hour: 8,
            quiet_end_hour: 8,
            cadence: "gentle".into(),
            ..CompanionCareConfig::default()
        };
        assert!((gentle.cadence_multiplier() - 1.5).abs() < f64::EPSILON);
        assert!(!gentle.is_quiet_hour(8));
        assert!(!gentle.is_quiet_hour(0));
    }

    #[test]
    fn companion_reminder_is_due_one_shot_daily_and_interval_cadence() {
        let t0 = DateTime::parse_from_rfc3339("2026-06-01T08:00:00Z")
            .unwrap()
            .with_timezone(&Utc);

        // 1. One-shot fire_at
        let mut one_shot = CompanionReminder {
            id: "rem-once".into(),
            title: "站会提醒".into(),
            kind: "custom".into(),
            enabled: true,
            interval_minutes: None,
            daily_time: None,
            fire_at: Some(t0 + chrono::Duration::minutes(15)),
            note: "Zoom 链接".into(),
            last_fired_at: None,
        };
        assert!(!one_shot.is_due(t0 + chrono::Duration::minutes(14), "08:14", "2026-06-01", 1.0, t0));
        assert!(one_shot.is_due(t0 + chrono::Duration::minutes(15), "08:15", "2026-06-01", 1.0, t0));
        one_shot.last_fired_at = Some(t0 + chrono::Duration::minutes(15));
        assert!(!one_shot.is_due(t0 + chrono::Duration::minutes(16), "08:16", "2026-06-01", 1.0, t0));

        // Disabled reminder never fires
        let disabled = CompanionReminder {
            enabled: false,
            last_fired_at: None,
            ..one_shot.clone()
        };
        assert!(!disabled.is_due(t0 + chrono::Duration::minutes(30), "08:30", "2026-06-01", 1.0, t0));

        // 2. Daily reminder: 30-min firing window + 12h cooldown (no afternoon spam)
        let mut daily = CompanionReminder {
            id: "rem-morning".into(),
            title: "每日早安问候".into(),
            kind: "morning".into(),
            enabled: true,
            interval_minutes: None,
            daily_time: Some("09:00".into()),
            fire_at: None,
            note: String::new(),
            last_fired_at: None,
        };
        assert!(!daily.is_due(t0, "08:59", "2026-06-01", 1.0, t0));
        assert!(daily.is_due(t0 + chrono::Duration::hours(1), "09:00", "2026-06-01", 1.0, t0));
        assert!(daily.is_due(t0 + chrono::Duration::minutes(85), "09:25", "2026-06-01", 1.0, t0));
        // Outside 30-min window at 15:00 -> must NOT spam when opening app in afternoon
        assert!(!daily.is_due(t0 + chrono::Duration::hours(7), "15:00", "2026-06-01", 1.0, t0));
        // Once fired at 09:05, will not fire again at 09:10, but WILL fire next day at 09:01
        daily.last_fired_at = Some(t0 + chrono::Duration::minutes(65));
        assert!(!daily.is_due(t0 + chrono::Duration::minutes(70), "09:10", "2026-06-01", 1.0, t0));
        assert!(daily.is_due(
            t0 + chrono::Duration::hours(25) + chrono::Duration::minutes(1),
            "09:01",
            "2026-06-02",
            1.0,
            t0
        ));

        // 3. Interval reminder + cadence scaling + fallback_anchor prevents immediate boot spam
        let interval = CompanionReminder {
            id: "rem-water".into(),
            title: "定时喝水提醒".into(),
            kind: "water".into(),
            enabled: true,
            interval_minutes: Some(60),
            daily_time: None,
            fire_at: None,
            note: String::new(),
            last_fired_at: None,
        };
        // At boot (0m elapsed) -> not due
        assert!(!interval.is_due(t0, "08:00", "2026-06-01", 1.0, t0));
        // Normal (60m): 59m false, 60m true
        assert!(!interval.is_due(t0 + chrono::Duration::minutes(59), "08:59", "2026-06-01", 1.0, t0));
        assert!(interval.is_due(t0 + chrono::Duration::minutes(60), "09:00", "2026-06-01", 1.0, t0));
        // Clingy (0.65 * 60 = 39m): 38m false, 39m true
        assert!(!interval.is_due(t0 + chrono::Duration::minutes(38), "08:38", "2026-06-01", 0.65, t0));
        assert!(interval.is_due(t0 + chrono::Duration::minutes(39), "08:39", "2026-06-01", 0.65, t0));
        // Gentle (1.5 * 60 = 90m): 89m false, 90m true
        assert!(!interval.is_due(t0 + chrono::Duration::minutes(89), "09:29", "2026-06-01", 1.5, t0));
        assert!(interval.is_due(t0 + chrono::Duration::minutes(90), "09:30", "2026-06-01", 1.5, t0));

        // 4. Stale last_fired_at from yesterday must NOT fire immediately after boot/wake
        let stale_interval = CompanionReminder {
            last_fired_at: Some(t0 - chrono::Duration::hours(10)),
            ..interval.clone()
        };
        assert!(!stale_interval.is_due(t0 + chrono::Duration::minutes(1), "08:01", "2026-06-01", 1.0, t0));
        assert!(!stale_interval.is_due(t0 + chrono::Duration::minutes(59), "08:59", "2026-06-01", 1.0, t0));
        assert!(stale_interval.is_due(t0 + chrono::Duration::minutes(60), "09:00", "2026-06-01", 1.0, t0));
    }

    #[test]
    fn pet_state_legacy_json_seeds_care_and_five_reminders_and_fallback_messages() {
        // Legacy PetState JSON without `care` or `reminders` migrates losslessly
        let legacy: PetState = serde_json::from_value(json!({
            "name": "小星",
            "personality": "tsundere",
            "enabled": true
        }))
        .unwrap();
        assert!(legacy.care.proactive_enabled);
        assert!(legacy.care.use_llm_generation);
        assert!(legacy.care.macos_notification);
        assert!(legacy.care.auto_learn_preferences);
        assert_eq!(legacy.care.quiet_start_hour, 0);
        assert_eq!(legacy.care.quiet_end_hour, 7);
        assert_eq!(legacy.care.cadence, "normal");
        assert_eq!(legacy.reminders.len(), 5);
        assert_eq!(legacy.reminders[0].id, "rem-water");
        assert_eq!(legacy.reminders[0].interval_minutes, Some(60));
        assert_eq!(legacy.reminders[1].id, "rem-stretch");
        assert_eq!(legacy.reminders[1].interval_minutes, Some(75));
        assert_eq!(legacy.reminders[2].id, "rem-morning");
        assert_eq!(legacy.reminders[2].daily_time.as_deref(), Some("09:00"));
        assert_eq!(legacy.reminders[3].id, "rem-night");
        assert_eq!(legacy.reminders[3].daily_time.as_deref(), Some("23:15"));
        assert_eq!(legacy.reminders[4].id, "rem-checkin");
        assert_eq!(legacy.reminders[4].interval_minutes, Some(180));

        // Persona prompt advertises companion reminder tools in both preset & custom modes
        assert!(legacy.personal_agent_persona_prompt().contains("companion_reminder_add"));
        assert!(legacy.personal_agent_persona_prompt().contains("companion_reminder_list"));

        // Fallback proactive message covers all 7 personalities & includes custom title + note
        let personalities = [
            "warm",
            "tsundere",
            "energetic",
            "scholar",
            "mischievous",
            "chill",
            "custom",
        ];
        let kinds = ["water", "stretch", "morning", "night", "checkin", "custom"];
        for kind in kinds {
            let mut distinct = std::collections::HashSet::new();
            for p in personalities {
                let pet = PetState {
                    name: "Lumi".into(),
                    personality: p.into(),
                    ..PetState::default()
                };
                let msg = pet.fallback_proactive_message(kind, "产品评审会", "带好需求文档");
                assert!(!msg.is_empty());
                assert!(msg.contains("带好需求文档"));
                if kind == "custom" {
                    assert!(msg.contains("产品评审会"));
                }
                assert!(
                    distinct.insert(msg),
                    "expected distinct fallback proactive message for personality={p}, kind={kind}"
                );
            }
            assert_eq!(distinct.len(), personalities.len());
        }
    }

    #[test]
    fn companion_care_legacy_json_deserializes_with_all_new_defaults() {
        let legacy: CompanionCareConfig = serde_json::from_value(json!({
            "proactive_enabled": false,
            "use_llm_generation": true,
            "macos_notification": false,
            "auto_learn_preferences": true,
            "quiet_start_hour": 23,
            "quiet_end_hour": 8,
            "cadence": "gentle"
        }))
        .unwrap();

        assert!(!legacy.proactive_enabled);
        assert!(legacy.use_llm_generation);
        assert!(!legacy.macos_notification);
        assert!(legacy.auto_learn_preferences);
        assert_eq!(legacy.quiet_start_hour, 23);
        assert_eq!(legacy.quiet_end_hour, 8);
        assert_eq!(legacy.cadence, "gentle");

        assert!(legacy.auto_compact_enabled);
        assert_eq!(legacy.compact_interval_hours, 12);
        assert_eq!(legacy.compact_message_threshold, 36);
        assert_eq!(legacy.compact_keep_recent, 14);
        assert!(legacy.auto_dream_enabled);
        assert_eq!(legacy.dream_interval_hours, 6);
        assert!(legacy.auto_backup_after_dream);
        assert!(legacy.last_compacted_at.is_none());
        assert!(legacy.last_dreamed_at.is_none());
        assert!(legacy.last_cloud_backup_at.is_none());
        assert_eq!(legacy.total_compactions, 0);
        assert_eq!(legacy.total_archived_messages, 0);
        assert!(legacy.screen_context_awareness);
        assert!(!legacy.calendar_meeting_alerts);
        assert!(legacy.sentinel_guard_enabled);
        assert_eq!(legacy.remote_bridge, RemoteBridgeConfig::default());

        let empty_bridge: RemoteBridgeConfig = serde_json::from_value(json!({})).unwrap();
        assert!(!empty_bridge.telegram_enabled);
        assert_eq!(empty_bridge.telegram_bot_token, "");
        assert_eq!(empty_bridge.telegram_chat_id, "");
        assert_eq!(empty_bridge.telegram_last_update_id, 0);
        assert!(!empty_bridge.webhook_enabled);
        assert_eq!(empty_bridge.webhook_url, "");
        assert!(empty_bridge.jianguoyun_inbox_enabled);
        assert_eq!(empty_bridge, RemoteBridgeConfig::default());
        assert!(legacy.daily_plan_prompt_enabled);
        assert_eq!(legacy.daily_plan_prompt_time, "09:30");
        assert!(legacy.last_daily_plan_asked_date.is_none());
    }

    #[test]
    fn daily_schedule_empty_plan_prompt_and_due_reminder_stages_work() {
        let mut pet = PetState::default();
        assert!(!pet.should_ask_daily_plan("2026-12-11", "09:15"));
        assert!(pet.should_ask_daily_plan("2026-12-11", "09:30"));
        assert!(pet.should_ask_daily_plan("2026-12-11", "11:00"));
        assert!(!pet.should_ask_daily_plan("2026-12-11", "22:00"));

        // Marking asked today suppresses repeat prompts on the same day, resets next day
        pet.care.last_daily_plan_asked_date = Some("2026-12-11".into());
        assert!(!pet.should_ask_daily_plan("2026-12-11", "11:05"));
        assert!(pet.should_ask_daily_plan("2026-12-12", "09:35"));

        // Adding a schedule item for today suppresses the empty-schedule prompt
        let mut item = DailyScheduleItem {
            id: "sched-1".into(),
            date: "2026-12-12".into(),
            title: "下午和产品评审".into(),
            start_time: Some("14:30".into()),
            end_time: Some("15:30".into()),
            lead_minutes: 10,
            note: "带原型图".into(),
            completed: false,
            reminded_before: false,
            reminded_at_start: false,
            source: "companion_chat".into(),
            created_at: Utc::now(),
        };
        assert_eq!(item.due_reminder_stage("2026-12-12", "14:15"), None);
        assert_eq!(
            item.due_reminder_stage("2026-12-12", "14:20"),
            Some("before")
        );
        item.reminded_before = true;
        assert_eq!(item.due_reminder_stage("2026-12-12", "14:25"), None);
        assert_eq!(
            item.due_reminder_stage("2026-12-12", "14:30"),
            Some("start")
        );
        item.reminded_at_start = true;
        assert_eq!(item.due_reminder_stage("2026-12-12", "14:32"), None);

        pet.daily_schedule.push(item.clone());
        assert!(!pet.should_ask_daily_plan("2026-12-12", "10:00"));
        assert!(pet
            .format_schedule_summary("2026-12-12")
            .contains("14:30-15:30 下午和产品评审"));
        assert!(pet
            .personal_agent_persona_prompt()
            .contains("daily_schedule_add"));
        assert!(pet
            .fallback_schedule_reminder_message(&item, "before")
            .contains("下午和产品评审"));
        assert!(pet
            .fallback_schedule_reminder_message(&item, "start")
            .contains("14:30"));
    }
}
