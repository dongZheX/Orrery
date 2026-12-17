mod agent;
mod voice;

use agent::{
    animate_cursor_overlay_rich, run_agent_turn, update_cursor_overlay_window,
    update_cursor_overlay_window_rich, AgentContext, ApprovalDecision, ApprovalMap,
    BrowserPaneRect, CancelHandle, EvalCallbackMap,
};
use chrono::Timelike;
use cr_acp::{
    discover_acp_harnesses, AcpHarnessDescriptor, AcpInitializeInfo, AcpSessionPool,
};
use cr_browser::{BrowserController, BrowserPageSnapshot};
use cr_computer_use::{
    input_tap::UserInputMonitor, safety::InputDecision, AxNodeInfo, DoctorStatus, MacComputerUse,
    ScreenInfo, WindowInfo,
};
use cr_core::{
    default_app_data_dir, default_model_catalog, normalize_daily_hhmm, AgentEvent, AppSettings,
    Artifact, ArtifactKind, ArtifactVersion, ChecklistItem, CompanionCareConfig, CompanionReminder,
    CompanionVoiceConfig, DailyScheduleItem, FileCheckpoint, ModelDescriptor, PetState, Project,
    ProviderKind, ScheduledTask, Session, SessionMode,
};
use cr_cowork::{detect_local_agent_clis, CoworkExecutor, FileEntry, LocalCliInfo};
use cr_harness::{
    SessionInbox, TrajectoryEvent, TrajectoryPersistence, TrajectoryStore, MAX_EVENTS_PER_SESSION,
};
use cr_mcp::{discover_all_mcp_tools, McpToolInfo};
use cr_memory::{
    DreamCandidate, DreamConfig, DreamDiaryEntry, DreamSweepReport, DreamTranscriptTurn,
    MemoryItem, MemoryStore,
};
use cr_office::{
    export_docx, export_presentation, export_presentation_pptx, read_docx, read_pptx, read_xlsx,
    render_html_to_pdf, write_docx, write_xlsx, DocxExportFormat, DocxModel,
    PresentationExportFormat, PresentationModel, WorkbookModel,
};
use cr_providers::{CompletionRequest, UnifiedRouter};
use cr_skills::{SkillDescriptor, SkillRegistry};
use cr_storage::Storage;
use cr_sync::{SyncReport, WebDavSyncEngine};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{
    webview::WebviewBuilder, AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, State,
    WebviewUrl,
};

#[derive(Debug, Clone, Deserialize)]
pub struct PetHitRect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

#[derive(Debug, Default)]
pub struct PetHitRegionsState {
    pub rects: Vec<PetHitRect>,
    pub interactive_lock: bool,
}

pub struct AppState {
    pub data_dir: PathBuf,
    pub storage: Storage,
    pub memory: MemoryStore,
    pub skills: SkillRegistry,
    pub computer_use: MacComputerUse,
    pub input_monitor: UserInputMonitor,
    pub inbox: SessionInbox,
    pub trajectory: TrajectoryStore,
    pub acp_pool: Arc<AcpSessionPool>,
    pub active_cancels: Arc<Mutex<HashMap<String, Arc<CancelHandle>>>>,
    pub pending_approvals: ApprovalMap,
    pub auto_approve_sessions: Arc<Mutex<HashSet<String>>>,
    pub last_cursor_pos: Arc<Mutex<(f64, f64)>>,
    pub preview_pages: Arc<Mutex<HashMap<String, String>>>,
    pub mounted_dirs: Arc<Mutex<HashMap<String, PathBuf>>>,
    pub preview_port: Arc<Mutex<Option<u16>>>,
    pub eval_callbacks: EvalCallbackMap,
    pub browser_pane_rect: BrowserPaneRect,
    pub browser_page_loaded: Arc<AtomicBool>,
    pub browser_load_notify: Arc<tokio::sync::Notify>,
    pub pet_hit_regions: Arc<Mutex<PetHitRegionsState>>,
}

struct StorageTrajectoryPersistence {
    storage: Storage,
}

impl TrajectoryPersistence for StorageTrajectoryPersistence {
    fn load_events(&self, session_id: &str) -> Vec<TrajectoryEvent> {
        self.storage
            .list_trajectory_events(session_id, None)
            .unwrap_or_default()
    }

    fn save_event(&self, event: &TrajectoryEvent) {
        if let Err(err) = self.storage.append_trajectory_event(event) {
            tracing::warn!("failed to persist trajectory event: {err}");
        }
    }

    fn clear_events(&self, session_id: &str) {
        let _ = self.storage.clear_trajectory_events(session_id);
    }
}

fn err_str(e: impl std::fmt::Display) -> String {
    e.to_string()
}

// ---- Settings & Catalog ----

fn build_model_catalog_from_settings(settings: &AppSettings) -> Vec<ModelDescriptor> {
    let defaults = default_model_catalog();
    let mut catalog = Vec::new();
    let providers = [
        (ProviderKind::Anthropic, &settings.anthropic),
        (ProviderKind::OpenAI, &settings.openai),
        (ProviderKind::Gemini, &settings.gemini),
    ];
    for (provider, cfg) in providers {
        let valid_custom: Vec<&str> = cfg
            .custom_models
            .iter()
            .map(|m| m.trim())
            .filter(|m| !m.is_empty())
            .collect();
        if cfg.api_key.trim().is_empty() && valid_custom.is_empty() {
            continue;
        }
        if !valid_custom.is_empty() {
            for id in valid_custom {
                catalog.push(ModelDescriptor {
                    id: id.to_string(),
                    provider,
                    display_name: id.to_string(),
                    subtitle: "Configured model".into(),
                    context_window: settings.context_window_tokens.max(32_768),
                    supports_thinking: true,
                    supports_vision: true,
                    supports_tools: true,
                    supports_computer_use: true,
                });
            }
        } else {
            // Only expose standard provider models when that provider's API key is configured
            catalog.extend(defaults.iter().filter(|d| d.provider == provider).cloned());
        }
    }
    catalog
}

#[tauri::command]
fn get_model_catalog(state: State<'_, AppState>) -> Vec<ModelDescriptor> {
    state
        .storage
        .load_settings()
        .map(|s| build_model_catalog_from_settings(&s))
        .unwrap_or_default()
}

#[tauri::command]
fn get_settings(state: State<'_, AppState>) -> Result<AppSettings, String> {
    state.storage.load_settings().map_err(err_str)
}

#[tauri::command]
fn save_settings(state: State<'_, AppState>, settings: AppSettings) -> Result<(), String> {
    state.storage.save_settings(&settings).map_err(err_str)
}

fn resolve_probe_model(
    settings: &AppSettings,
    provider: ProviderKind,
    model: Option<&str>,
) -> String {
    if let Some(m) = model.map(str::trim).filter(|m| !m.is_empty()) {
        return m.to_string();
    }
    let cfg = match provider {
        ProviderKind::Anthropic => &settings.anthropic,
        ProviderKind::OpenAI => &settings.openai,
        ProviderKind::Gemini => &settings.gemini,
    };
    if let Some(custom) = cfg
        .custom_models
        .iter()
        .map(|m| m.trim())
        .find(|m| !m.is_empty())
    {
        return custom.to_string();
    }
    if settings.default_provider == provider && !settings.default_model.trim().is_empty() {
        return settings.default_model.trim().to_string();
    }
    default_model_catalog()
        .into_iter()
        .find(|d| d.provider == provider)
        .map(|d| d.id)
        .unwrap_or_else(|| match provider {
            ProviderKind::Anthropic => "claude-haiku-4-5".into(),
            ProviderKind::OpenAI => "gpt-4.1".into(),
            ProviderKind::Gemini => "gemini-2.5-flash".into(),
        })
}

async fn probe_provider_connection(
    settings: AppSettings,
    provider: ProviderKind,
    model: Option<String>,
) -> Result<String, String> {
    let target_model = resolve_probe_model(&settings, provider, model.as_deref());
    let router = UnifiedRouter::new(settings);
    let (tx, _rx) = tokio::sync::mpsc::unbounded_channel();
    let req = CompletionRequest {
        provider,
        model: target_model.clone(),
        system_prompt: String::new(),
        messages: vec![cr_core::Message::new(
            "connection-probe",
            cr_core::Role::User,
            vec![cr_core::ContentBlock::Text {
                text: "Reply with OK".into(),
            }],
        )],
        tools: Vec::new(),
        max_tokens: 16,
        enable_thinking: false,
        thinking_budget: 0,
    };

    let started = std::time::Instant::now();
    let result = tokio::time::timeout(
        std::time::Duration::from_secs(20),
        router.stream_complete(&req, tx),
    )
    .await
    .map_err(|_| format!("连接超时 · {target_model} (>20s)"))?;

    let resp = result.map_err(err_str)?;
    let elapsed_ms = started.elapsed().as_millis();
    if resp.blocks.is_empty() {
        return Err(format!(
            "连接失败 · {target_model} 返回空响应 ({elapsed_ms}ms)"
        ));
    }
    Ok(format!("连接成功 · {target_model} ({elapsed_ms}ms)"))
}

#[tauri::command]
async fn test_provider_connection(
    state: State<'_, AppState>,
    provider: ProviderKind,
    model: Option<String>,
) -> Result<String, String> {
    let settings = state.storage.load_settings().map_err(err_str)?;
    probe_provider_connection(settings, provider, model).await
}

// ---- Sessions, Messages & Artifacts ----

#[tauri::command]
async fn list_sessions(
    state: State<'_, AppState>,
    query: Option<String>,
) -> Result<Vec<Session>, String> {
    let storage = state.storage.clone();
    tauri::async_runtime::spawn_blocking(move || match query {
        Some(q) if !q.trim().is_empty() => storage.search_sessions(&q).map_err(err_str),
        _ => storage.list_sessions(false).map_err(err_str),
    })
    .await
    .map_err(err_str)?
}

#[derive(Deserialize)]
struct CreateSessionInput {
    title: Option<String>,
    mode: Option<SessionMode>,
    provider: Option<ProviderKind>,
    model: Option<String>,
    project_id: Option<String>,
    workspace_dir: Option<String>,
    acp_harness_id: Option<String>,
}

pub(crate) fn default_workspaces_root() -> PathBuf {
    default_app_data_dir().join("Orrery-Workspaces")
}

pub(crate) fn default_session_workspace_dir(session_id: &str) -> PathBuf {
    let clean: String = session_id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .take(12)
        .collect();
    let slug = if clean.is_empty() {
        "default".to_string()
    } else {
        format!("s-{clean}")
    };
    default_workspaces_root().join(slug)
}

pub(crate) fn default_companion_workspace_dir() -> PathBuf {
    default_workspaces_root().join("companion")
}

#[tauri::command]
fn create_session(
    state: State<'_, AppState>,
    input: CreateSessionInput,
) -> Result<Session, String> {
    let settings = state.storage.load_settings().map_err(err_str)?;
    let explicit_ws = input
        .workspace_dir
        .filter(|s| !s.trim().is_empty())
        .or_else(|| settings.default_workspace.filter(|s| !s.trim().is_empty()));
    let mut session = Session::new(
        input.title.unwrap_or_else(|| "New Chat".into()),
        input.mode.unwrap_or(SessionMode::Chat),
        input.provider.unwrap_or(settings.default_provider),
        input.model.unwrap_or(settings.default_model),
        explicit_ws,
    );
    if session.workspace_dir.is_none() {
        let isolated_ws = default_session_workspace_dir(&session.id);
        let _ = std::fs::create_dir_all(&isolated_ws);
        session.workspace_dir = Some(isolated_ws.to_string_lossy().to_string());
    }
    session.project_id = input.project_id;
    session.acp_harness_id = input
        .acp_harness_id
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    state.storage.create_session(&session).map_err(err_str)?;
    Ok(session)
}

#[derive(Deserialize)]
struct UpdateSessionInput {
    id: String,
    title: Option<String>,
    mode: Option<SessionMode>,
    provider: Option<ProviderKind>,
    model: Option<String>,
    workspace_dir: Option<String>,
    acp_harness_id: Option<String>,
    pinned: Option<bool>,
}

#[tauri::command]
fn update_session(
    state: State<'_, AppState>,
    input: UpdateSessionInput,
) -> Result<Session, String> {
    let ws = input.workspace_dir.as_deref().map(Some);
    let mut updated = state
        .storage
        .update_session_meta(
            &input.id,
            input.title.as_deref(),
            input.mode,
            input.provider,
            input.model.as_deref(),
            ws,
            input.pinned,
        )
        .map_err(err_str)?;

    if let Some(ref acp_raw) = input.acp_harness_id {
        let next_acp = if acp_raw.trim().is_empty() {
            None
        } else {
            Some(acp_raw.trim())
        };
        if updated.acp_harness_id.as_deref() != next_acp {
            let pool = state.acp_pool.clone();
            let sid = input.id.clone();
            tauri::async_runtime::spawn(async move {
                pool.close_session(&sid).await;
            });
        }
        updated = state
            .storage
            .set_session_acp_harness(&input.id, next_acp)
            .map_err(err_str)?;
    }

    Ok(updated)
}

#[tauri::command]
fn delete_session(state: State<'_, AppState>, session_id: String) -> Result<(), String> {
    state.inbox.clear(&session_id);
    state.trajectory.clear(&session_id);
    {
        let pool = state.acp_pool.clone();
        let sid = session_id.clone();
        tauri::async_runtime::spawn(async move {
            pool.close_session(&sid).await;
        });
    }
    if let Ok(mut pages) = state.preview_pages.lock() {
        pages.retain(|k, _| !k.contains(&session_id));
    }
    state.storage.delete_session(&session_id).map_err(err_str)
}

#[tauri::command]
async fn list_messages(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<Vec<cr_core::Message>, String> {
    let storage = state.storage.clone();
    tauri::async_runtime::spawn_blocking(move || storage.list_messages(&session_id).map_err(err_str))
        .await
        .map_err(err_str)?
}

#[tauri::command]
fn delete_messages_from(
    state: State<'_, AppState>,
    session_id: String,
    from_message_id: String,
) -> Result<usize, String> {
    state
        .storage
        .delete_messages_from(&session_id, &from_message_id)
        .map_err(err_str)
}

#[tauri::command]
async fn list_artifacts(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<Vec<Artifact>, String> {
    let storage = state.storage.clone();
    tauri::async_runtime::spawn_blocking(move || storage.list_artifacts(&session_id).map_err(err_str))
        .await
        .map_err(err_str)?
}

#[tauri::command]
async fn list_all_artifacts(state: State<'_, AppState>) -> Result<Vec<Artifact>, String> {
    let storage = state.storage.clone();
    tauri::async_runtime::spawn_blocking(move || storage.list_all_artifacts().map_err(err_str))
        .await
        .map_err(err_str)?
}

#[tauri::command]
fn open_artifact_window(app: AppHandle, artifact_id: String, title: String) -> Result<(), String> {
    let label = format!(
        "artifact-{}",
        artifact_id
            .chars()
            .filter(|c| c.is_ascii_alphanumeric())
            .take(16)
            .collect::<String>()
    );
    if let Some(existing) = app.get_webview_window(&label) {
        let _ = existing.show();
        let _ = existing.set_focus();
        return Ok(());
    }
    let url = format!("index.html?standalone_artifact={artifact_id}");
    tauri::WebviewWindowBuilder::new(&app, label, WebviewUrl::App(url.into()))
        .title(title)
        .inner_size(960.0, 700.0)
        .resizable(true)
        .build()
        .map_err(err_str)?;
    Ok(())
}

// ---- Projects ----

#[tauri::command]
fn list_projects(state: State<'_, AppState>) -> Result<Vec<Project>, String> {
    state.storage.list_projects().map_err(err_str)
}

#[tauri::command]
fn save_project(state: State<'_, AppState>, project: Project) -> Result<Project, String> {
    state.storage.upsert_project(&project).map_err(err_str)?;
    Ok(project)
}

#[tauri::command]
fn delete_project(state: State<'_, AppState>, project_id: String) -> Result<(), String> {
    state.storage.delete_project(&project_id).map_err(err_str)
}

// ---- Scheduled Cowork Tasks ----

#[tauri::command]
fn list_scheduled_tasks(state: State<'_, AppState>) -> Result<Vec<ScheduledTask>, String> {
    state.storage.list_scheduled_tasks().map_err(err_str)
}

#[tauri::command]
fn save_scheduled_task(
    state: State<'_, AppState>,
    task: ScheduledTask,
) -> Result<ScheduledTask, String> {
    state.storage.upsert_scheduled_task(&task).map_err(err_str)?;
    Ok(task)
}

#[tauri::command]
fn delete_scheduled_task(state: State<'_, AppState>, task_id: String) -> Result<(), String> {
    state.storage.delete_scheduled_task(&task_id).map_err(err_str)
}

#[tauri::command]
async fn capture_screen_attachment(state: State<'_, AppState>) -> Result<String, String> {
    let cu = state.computer_use.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let (b64, _) = cu.capture_screenshot().map_err(err_str)?;
        Ok(b64)
    })
    .await
    .map_err(err_str)?
}

#[tauri::command]
async fn list_artifact_versions(
    state: State<'_, AppState>,
    artifact_id: String,
) -> Result<Vec<ArtifactVersion>, String> {
    let storage = state.storage.clone();
    tauri::async_runtime::spawn_blocking(move || {
        storage.list_artifact_versions(&artifact_id).map_err(err_str)
    })
    .await
    .map_err(err_str)?
}

#[tauri::command]
async fn save_artifact(state: State<'_, AppState>, artifact: Artifact) -> Result<Artifact, String> {
    let storage = state.storage.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(ref path) = artifact.file_path {
            match artifact.kind {
                ArtifactKind::Docx => {
                    if let Ok(model) = serde_json::from_str::<DocxModel>(&artifact.content) {
                        write_docx(path, &model).map_err(err_str)?;
                    }
                }
                ArtifactKind::Xlsx => {
                    if let Ok(model) = serde_json::from_str::<WorkbookModel>(&artifact.content) {
                        write_xlsx(path, &model).map_err(err_str)?;
                    }
                }
                ArtifactKind::Pptx => {
                    if let Ok(model) = serde_json::from_str::<PresentationModel>(&artifact.content) {
                        export_presentation_pptx(path, &model).map_err(err_str)?;
                    }
                }
                _ => {}
            }
        }
        storage.upsert_artifact(&artifact).map_err(err_str)
    })
    .await
    .map_err(err_str)?
}

// ---- Agent Chat / Co-work / Approvals / Checkpoints ----

#[derive(Deserialize)]
struct AttachmentPayload {
    media_type: String,
    data_base64: String,
}

struct ActiveTurnGuard {
    app: AppHandle,
    active_cancels: Arc<Mutex<HashMap<String, Arc<CancelHandle>>>>,
    cancel_handle: Arc<CancelHandle>,
    session_id: String,
    completed: bool,
}

impl ActiveTurnGuard {
    fn disarm(&mut self) {
        self.completed = true;
    }
}

impl Drop for ActiveTurnGuard {
    fn drop(&mut self) {
        if let Ok(mut map) = self.active_cancels.lock()
            && map
                .get(&self.session_id)
                .is_some_and(|existing| Arc::ptr_eq(existing, &self.cancel_handle))
        {
            map.remove(&self.session_id);
        }
        if !self.completed {
            let _ = self.app.emit(
                "agent-event",
                &AgentEvent::Error {
                    session_id: self.session_id.clone(),
                    message: "Agent task terminated unexpectedly. Please retry.".into(),
                },
            );
        }
    }
}

fn dispatch_agent_message(
    app: AppHandle,
    state: &AppState,
    session_id: String,
    text: String,
    att_vec: Vec<(String, String)>,
) -> Result<(), String> {
    let cancel_handle = Arc::new(CancelHandle::new());
    {
        let mut map = state.active_cancels.lock().map_err(err_str)?;
        if let Some(existing) = map.get(&session_id)
            && !existing.is_cancelled()
        {
            state.inbox.enqueue_steer(&session_id, text, att_vec);
            return Ok(());
        }
        map.insert(session_id.clone(), cancel_handle.clone());
    }

    let app_guard = app.clone();
    let ctx = AgentContext {
        app,
        storage: state.storage.clone(),
        memory: state.memory.clone(),
        skills: state.skills.clone(),
        computer_use: state.computer_use.clone(),
        input_monitor: state.input_monitor.clone(),
        inbox: state.inbox.clone(),
        trajectory: state.trajectory.clone(),
        acp_pool: state.acp_pool.clone(),
        cancel_handle,
        pending_approvals: state.pending_approvals.clone(),
        auto_approve_sessions: state.auto_approve_sessions.clone(),
        last_cursor_pos: state.last_cursor_pos.clone(),
        preview_pages: state.preview_pages.clone(),
        mounted_dirs: state.mounted_dirs.clone(),
        preview_port: state.preview_port.clone(),
        eval_callbacks: state.eval_callbacks.clone(),
        browser_pane_rect: state.browser_pane_rect.clone(),
        browser_page_loaded: state.browser_page_loaded.clone(),
        browser_load_notify: state.browser_load_notify.clone(),
    };

    let cancels_cleanup = state.active_cancels.clone();
    let cancel_handle_cleanup = ctx.cancel_handle.clone();
    let sid_cleanup = session_id.clone();

    tokio::spawn(async move {
        let mut guard = ActiveTurnGuard {
            app: app_guard,
            active_cancels: cancels_cleanup,
            cancel_handle: cancel_handle_cleanup,
            session_id: sid_cleanup,
            completed: false,
        };
        if let Err(e) = run_agent_turn(ctx, session_id, text, att_vec).await {
            tracing::error!("agent turn error: {e}");
        }
        guard.disarm();
    });

    Ok(())
}

/// Strips stray non-printable C0 control chars (except `\t`, `\n`, `\r`), DEL (`0x7F`),
/// and macOS AppKit Function-Key Private-Use-Area chars (`U+F700..=U+F8FF`) that
/// WKWebView can occasionally leak when pressing arrow/navigation keys in borderless
/// windows or during IME transitions (e.g. `0x1C`..`0x1F` rendering as `□`).
fn sanitize_user_text(raw: &str) -> String {
    if !raw.chars().any(|c| {
        let code = c as u32;
        ((code < 0x20) && !matches!(c, '\t' | '\n' | '\r'))
            || code == 0x7F
            || (0xF700..=0xF8FF).contains(&code)
    }) {
        return raw.to_string();
    }
    raw.chars()
        .filter(|&c| {
            let code = c as u32;
            !(((code < 0x20) && !matches!(c, '\t' | '\n' | '\r'))
                || code == 0x7F
                || (0xF700..=0xF8FF).contains(&code))
        })
        .collect()
}

#[tauri::command]
async fn send_message(
    app: AppHandle,
    state: State<'_, AppState>,
    session_id: String,
    text: String,
    attachments: Option<Vec<AttachmentPayload>>,
) -> Result<(), String> {
    let text = sanitize_user_text(&text);
    let att_vec: Vec<(String, String)> = attachments
        .unwrap_or_default()
        .into_iter()
        .map(|a| (a.media_type, a.data_base64))
        .collect();

    dispatch_agent_message(app, &state, session_id, text, att_vec)
}

#[tauri::command]
fn steer_session(
    state: State<'_, AppState>,
    session_id: String,
    text: String,
    attachments: Option<Vec<AttachmentPayload>>,
) -> Result<usize, String> {
    let text = sanitize_user_text(&text);
    let att_vec: Vec<(String, String)> = attachments
        .unwrap_or_default()
        .into_iter()
        .map(|a| (a.media_type, a.data_base64))
        .collect();
    state.inbox.enqueue_steer(&session_id, text, att_vec);
    Ok(state.inbox.pending_count(&session_id))
}

#[tauri::command]
fn get_session_trajectory(
    state: State<'_, AppState>,
    session_id: String,
    limit: Option<usize>,
) -> Vec<TrajectoryEvent> {
    state.trajectory.list(&session_id, limit)
}

#[tauri::command]
fn clear_session_trajectory(state: State<'_, AppState>, session_id: String) {
    state.trajectory.clear(&session_id);
}

#[tauri::command]
fn get_session_checklist(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<Vec<ChecklistItem>, String> {
    state
        .storage
        .get_session_checklist(&session_id)
        .map_err(err_str)
}

#[tauri::command]
fn get_client_ui_state(state: State<'_, AppState>) -> Result<serde_json::Value, String> {
    Ok(state
        .storage
        .load_client_ui_state()
        .map_err(err_str)?
        .map(|s| s.data)
        .unwrap_or_else(|| serde_json::json!({})))
}

#[tauri::command]
fn save_client_ui_state(
    state: State<'_, AppState>,
    ui_state: serde_json::Value,
) -> Result<(), String> {
    state
        .storage
        .save_client_ui_state(ui_state)
        .map(|_| ())
        .map_err(err_str)
}

#[tauri::command]
fn stop_generation(state: State<'_, AppState>, session_id: String) -> Result<(), String> {
    state.inbox.clear(&session_id);
    let map = state.active_cancels.lock().map_err(err_str)?;
    if let Some(handle) = map.get(&session_id) {
        handle.cancel();
    }
    let pool = state.acp_pool.clone();
    let sid = session_id.clone();
    tauri::async_runtime::spawn(async move {
        let _ = pool.cancel_session(&sid).await;
    });
    Ok(())
}

#[tauri::command]
fn resolve_approval(
    state: State<'_, AppState>,
    approval_id: String,
    decision: ApprovalDecision,
) -> Result<(), String> {
    let mut map = state.pending_approvals.lock().map_err(err_str)?;
    if let Some(tx) = map.remove(&approval_id) {
        let _ = tx.send(decision);
    }
    Ok(())
}

#[tauri::command]
fn list_checkpoints(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<Vec<FileCheckpoint>, String> {
    state.storage.list_checkpoints(&session_id).map_err(err_str)
}

fn apply_checkpoint_rollback(cp: &FileCheckpoint) -> Result<String, String> {
    if cp.existed_before {
        if let Some(ref content) = cp.previous_content {
            if let Some(parent) = std::path::Path::new(&cp.file_path).parent() {
                std::fs::create_dir_all(parent).map_err(err_str)?;
            }
            std::fs::write(&cp.file_path, content).map_err(err_str)?;
            return Ok(format!("Restored '{}'", cp.file_path));
        }
    } else if std::path::Path::new(&cp.file_path).exists() {
        std::fs::remove_file(&cp.file_path).map_err(err_str)?;
        return Ok(format!("Removed newly created '{}'", cp.file_path));
    }
    Ok(format!("Rolled back '{}'", cp.file_path))
}

#[tauri::command]
fn rollback_checkpoint(state: State<'_, AppState>, checkpoint_id: String) -> Result<String, String> {
    let cp = state
        .storage
        .get_checkpoint(&checkpoint_id)
        .map_err(err_str)?
        .ok_or_else(|| "Checkpoint not found".to_string())?;
    apply_checkpoint_rollback(&cp)
}

// ---- MCP ----

#[tauri::command]
async fn list_mcp_tools(state: State<'_, AppState>) -> Result<Vec<McpToolInfo>, String> {
    let settings = state.storage.load_settings().map_err(err_str)?;
    Ok(discover_all_mcp_tools(&settings.mcp_servers).await)
}

#[tauri::command]
async fn detect_local_clis() -> Vec<LocalCliInfo> {
    tauri::async_runtime::spawn_blocking(detect_local_agent_clis)
        .await
        .unwrap_or_default()
}

// ---- ACP (Agent Client Protocol) ----

#[tauri::command]
async fn list_acp_harnesses(
    state: State<'_, AppState>,
) -> Result<Vec<AcpHarnessDescriptor>, String> {
    let custom = state
        .storage
        .load_settings()
        .map(|s| s.acp_harnesses)
        .unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || discover_acp_harnesses(&custom))
        .await
        .map_err(err_str)
}

#[tauri::command]
async fn test_acp_harness(
    state: State<'_, AppState>,
    harness_id: String,
    workspace_dir: Option<String>,
) -> Result<AcpInitializeInfo, String> {
    let settings = state.storage.load_settings().map_err(err_str)?;
    let custom = settings.acp_harnesses.clone();
    let list = tauri::async_runtime::spawn_blocking(move || discover_acp_harnesses(&custom))
        .await
        .map_err(err_str)?;
    let desc = list
        .into_iter()
        .find(|h| h.id == harness_id)
        .ok_or_else(|| format!("未找到 ACP Harness `{harness_id}`"))?;
    let cwd = workspace_dir
        .filter(|w| !w.trim().is_empty())
        .or_else(|| settings.default_workspace.filter(|w| !w.trim().is_empty()))
        .map(PathBuf::from)
        .unwrap_or_else(|| dirs::home_dir().unwrap_or_else(|| PathBuf::from(".")));
    AcpSessionPool::probe_harness(&desc, &cwd)
        .await
        .map_err(err_str)
}

#[tauri::command]
async fn close_acp_session(state: State<'_, AppState>, session_id: String) -> Result<(), String> {
    state.acp_pool.close_session(&session_id).await;
    Ok(())
}

// ---- Nutstore / WebDAV Sync ----

#[tauri::command]
async fn test_webdav_connection(state: State<'_, AppState>) -> Result<String, String> {
    let settings = state.storage.load_settings().map_err(err_str)?;
    let engine = WebDavSyncEngine::new(settings.webdav).map_err(err_str)?;
    engine.test_connection().await.map_err(err_str)
}

#[tauri::command]
async fn sync_sessions_webdav(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<SyncReport, String> {
    let settings = state.storage.load_settings().map_err(err_str)?;
    let engine = WebDavSyncEngine::new(settings.webdav).map_err(err_str)?;
    let ws_root = default_workspaces_root();
    let report = engine
        .sync_everything_with_workspaces(&state.storage, &state.memory, Some(&ws_root))
        .await
        .map_err(err_str)?;
    state.trajectory.invalidate_cache(None);
    let storage = state.storage.clone();
    if let Ok(Ok(pet)) = tauri::async_runtime::spawn_blocking(move || {
        storage
            .update_pet_state(|pet| {
                pet.care.last_cloud_backup_at = Some(chrono::Utc::now());
                Ok(pet.clone())
            })
            .map_err(err_str)
    })
    .await
    {
        let _ = app.emit("pet-state-updated", &pet);
    }
    let _ = app.emit("cloud-sync-completed", &report);
    Ok(report)
}

// ---- Memory & Skills ----

#[tauri::command]
fn list_memories(state: State<'_, AppState>) -> Result<Vec<MemoryItem>, String> {
    state.memory.list().map_err(err_str)
}

#[tauri::command]
fn add_memory(
    state: State<'_, AppState>,
    category: String,
    content: String,
    tags: Vec<String>,
    importance: u8,
) -> Result<MemoryItem, String> {
    state
        .memory
        .add(category, content, tags, importance, None)
        .map_err(err_str)
}

#[tauri::command]
fn delete_memory(state: State<'_, AppState>, id: String) -> Result<(), String> {
    state.memory.delete(&id).map_err(err_str)
}

fn message_has_tool_error(msg: &cr_core::Message) -> bool {
    msg.blocks
        .iter()
        .any(|b| matches!(b, cr_core::ContentBlock::ToolResult { is_error: true, .. }))
}

fn is_tool_result_only_message(msg: &cr_core::Message) -> bool {
    !msg.blocks.is_empty()
        && msg
            .blocks
            .iter()
            .all(|b| matches!(b, cr_core::ContentBlock::ToolResult { .. }))
}

fn collect_dream_transcript_turns(storage: &Storage) -> Result<Vec<DreamTranscriptTurn>, String> {
    let mut sessions = storage.list_sessions(false).map_err(err_str)?;
    if let Ok(pet) = storage.load_pet_state()
        && let Some(ref pid) = pet.personal_session_id
        && let Some(pos) = sessions.iter().position(|s| &s.id == pid)
    {
        let personal = sessions.remove(pos);
        sessions.insert(0, personal);
    }
    let mut turns: Vec<DreamTranscriptTurn> = Vec::new();

    for session in sessions.into_iter().take(15) {
        let msgs = storage.list_messages(&session.id).map_err(err_str)?;
        for (idx, msg) in msgs.iter().enumerate() {
            let contained_err = message_has_tool_error(msg);
            let prev_err = idx > 0 && message_has_tool_error(&msgs[idx - 1]);
            let next_err = msgs.get(idx + 1).is_some_and(message_has_tool_error);
            let has_tool_error = contained_err || prev_err || next_err;

            let is_tool_only = is_tool_result_only_message(msg);
            let role = if is_tool_only {
                "tool"
            } else {
                match msg.role {
                    cr_core::Role::User => "user",
                    cr_core::Role::Assistant => "assistant",
                    cr_core::Role::System => "system",
                }
            };

            let text = if is_tool_only {
                msg.blocks
                    .iter()
                    .filter_map(|b| match b {
                        cr_core::ContentBlock::ToolResult { content, .. } => {
                            Some(content.as_str())
                        }
                        _ => None,
                    })
                    .collect::<Vec<_>>()
                    .join("\n")
            } else {
                msg.plain_text()
            };

            if text.trim().is_empty() {
                continue;
            }

            turns.push(DreamTranscriptTurn {
                session_id: session.id.clone(),
                role: role.to_string(),
                text,
                has_tool_error,
                created_at: msg.created_at,
            });
        }
    }

    turns.sort_by_key(|t| t.created_at);
    if turns.len() > 200 {
        let drain_count = turns.len() - 200;
        turns.drain(..drain_count);
    }
    Ok(turns)
}

#[tauri::command]
async fn run_memory_dream_cycle(state: State<'_, AppState>) -> Result<DreamSweepReport, String> {
    let storage = state.storage.clone();
    let memory = state.memory.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let turns = collect_dream_transcript_turns(&storage)?;
        memory
            .run_dream_cycle(&turns, &DreamConfig::default())
            .map_err(err_str)
    })
    .await
    .map_err(err_str)?
}

#[tauri::command]
fn list_dream_candidates(
    state: State<'_, AppState>,
    limit: Option<usize>,
) -> Result<Vec<DreamCandidate>, String> {
    state
        .memory
        .list_dream_candidates(limit.unwrap_or(50))
        .map_err(err_str)
}

#[tauri::command]
fn list_dream_diary(
    state: State<'_, AppState>,
    limit: Option<usize>,
) -> Result<Vec<DreamDiaryEntry>, String> {
    state
        .memory
        .list_dream_diary(limit.unwrap_or(20))
        .map_err(err_str)
}

#[tauri::command]
fn promote_dream_candidate(
    state: State<'_, AppState>,
    candidate_id: String,
) -> Result<MemoryItem, String> {
    state
        .memory
        .promote_dream_candidate(&candidate_id)
        .map_err(err_str)
}

#[tauri::command]
fn dismiss_dream_candidate(
    state: State<'_, AppState>,
    candidate_id: String,
) -> Result<(), String> {
    state
        .memory
        .dismiss_dream_candidate(&candidate_id)
        .map_err(err_str)
}

#[tauri::command]
fn list_skills(
    state: State<'_, AppState>,
    workspace_dir: Option<String>,
) -> Vec<SkillDescriptor> {
    let path = workspace_dir.map(PathBuf::from);
    state.skills.discover(path.as_deref())
}

#[tauri::command]
fn set_skill_enabled(
    state: State<'_, AppState>,
    skill_id: String,
    enabled: bool,
) -> Result<(), String> {
    state
        .skills
        .set_enabled(&skill_id, enabled)
        .map_err(err_str)
}

#[tauri::command]
fn create_skill(
    state: State<'_, AppState>,
    slug: String,
    name: String,
    description: String,
    instructions: String,
) -> Result<SkillDescriptor, String> {
    state
        .skills
        .create_skill(&slug, &name, &description, &instructions)
        .map_err(err_str)
}

// ---- Workspace & Office Direct Open/Read ----

#[tauri::command]
async fn list_workspace_files(workspace_dir: String) -> Result<Vec<FileEntry>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let exec = CoworkExecutor::new(&workspace_dir);
        exec.list_files(None, 3).map_err(err_str)
    })
    .await
    .map_err(err_str)?
}

#[tauri::command]
async fn read_workspace_file(workspace_dir: String, path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let exec = CoworkExecutor::new(&workspace_dir);
        exec.read_file(&path, None, None).map_err(err_str)
    })
    .await
    .map_err(err_str)?
}

fn copy_workspace_file_core(
    workspace_dir: &str,
    path: &str,
    output_path: &str,
) -> Result<ExportReport, String> {
    let exec = CoworkExecutor::new(workspace_dir);
    let src = exec.resolve_path(path).map_err(err_str)?;
    if !src.is_file() {
        return Err(format!("源文件不存在或不是文件: {path}"));
    }
    let dst = PathBuf::from(output_path);
    if let Some(parent) = dst.parent()
        && !parent.as_os_str().is_empty()
    {
        std::fs::create_dir_all(parent).map_err(err_str)?;
    }
    let size_bytes = std::fs::copy(&src, &dst).map_err(err_str)?;
    let format = dst
        .extension()
        .or_else(|| src.extension())
        .and_then(|e| e.to_str())
        .unwrap_or("bin")
        .to_ascii_lowercase();
    Ok(ExportReport {
        path: output_path.to_string(),
        format,
        size_bytes,
    })
}

#[tauri::command]
async fn copy_workspace_file(
    workspace_dir: String,
    path: String,
    output_path: String,
) -> Result<ExportReport, String> {
    tauri::async_runtime::spawn_blocking(move || {
        copy_workspace_file_core(&workspace_dir, &path, &output_path)
    })
    .await
    .map_err(err_str)?
}

#[tauri::command]
async fn open_office_file(
    state: State<'_, AppState>,
    session_id: String,
    file_path: String,
) -> Result<Artifact, String> {
    let storage = state.storage.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let lower = file_path.to_lowercase();
        let now = chrono::Utc::now();
        let (kind, title, content) = if lower.ends_with(".docx") {
            let model = read_docx(&file_path).map_err(err_str)?;
            (
                ArtifactKind::Docx,
                model.title.clone(),
                serde_json::to_string_pretty(&model).map_err(err_str)?,
            )
        } else if lower.ends_with(".xlsx") || lower.ends_with(".xls") {
            let model = read_xlsx(&file_path).map_err(err_str)?;
            (
                ArtifactKind::Xlsx,
                model.title.clone(),
                serde_json::to_string_pretty(&model).map_err(err_str)?,
            )
        } else if lower.ends_with(".pptx") {
            let model = read_pptx(&file_path).map_err(err_str)?;
            (
                ArtifactKind::Pptx,
                model.title.clone(),
                serde_json::to_string_pretty(&model).map_err(err_str)?,
            )
        } else {
            return Err("Unsupported Office format. Use .docx, .xlsx, or .pptx.".into());
        };

        let art = Artifact {
            id: format!("file-{}", uuid::Uuid::new_v4()),
            session_id,
            title,
            kind,
            language: Some("json".into()),
            content,
            file_path: Some(file_path),
            version: 1,
            created_at: now,
            updated_at: now,
        };
        storage.upsert_artifact(&art).map_err(err_str)
    })
    .await
    .map_err(err_str)?
}

#[tauri::command]
fn inspect_ppt_slide(
    slide: cr_office::SlideModel,
    slide_index: usize,
) -> cr_office::SlideInspectionReport {
    let mut report = cr_office::inspect_slide_layout(&slide);
    report.slide_index = slide_index;
    report
}

// ---- OpenDesign Harness ----

#[tauri::command]
fn list_design_directions() -> Vec<cr_harness::DesignDirection> {
    cr_harness::built_in_design_directions()
}

#[tauri::command]
fn critique_design_artifact(
    content: String,
    kind: String,
    direction_id: Option<String>,
    round: Option<u32>,
) -> cr_harness::DesignCritiqueReport {
    cr_harness::critique_design_artifact(
        &content,
        &kind,
        direction_id.as_deref(),
        round.unwrap_or(1).max(1),
    )
}

// ---- Native Tauri Child-WebView Browser (Zero iframe restrictions!) ----

fn normalize_webview_url(raw_url: &str) -> Result<url::Url, String> {
    let trimmed = raw_url.trim();
    if trimmed.is_empty() {
        return Err("URL cannot be empty".into());
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("javascript:") || lower.starts_with("data:") || lower.starts_with("file:")
    {
        return Err(format!(
            "Unsupported URL scheme in '{raw_url}': only http and https are allowed"
        ));
    }
    if let Some(idx) = lower.find("://") {
        let scheme = &lower[..idx];
        if scheme != "http" && scheme != "https" {
            return Err(format!(
                "Unsupported URL scheme '{scheme}': only http and https are allowed"
            ));
        }
    }
    let normalized = if lower.starts_with("http://") || lower.starts_with("https://") {
        trimmed.to_string()
    } else {
        format!("https://{trimmed}")
    };
    let parsed = url::Url::parse(&normalized).map_err(err_str)?;
    if parsed.host_str().is_none_or(|h| h.is_empty()) {
        return Err(format!("Invalid URL '{raw_url}': missing host"));
    }
    Ok(parsed)
}

static MOUNT_DIR_SEQ: AtomicU64 = AtomicU64::new(1);

pub(crate) fn percent_decode_path(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%'
            && i + 2 < bytes.len()
            && let (Some(hi), Some(lo)) = (hex_nibble(bytes[i + 1]), hex_nibble(bytes[i + 2]))
        {
            out.push((hi << 4) | lo);
            i += 3;
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn hex_nibble(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

pub(crate) fn percent_encode_path_segment(segment: &str) -> String {
    let mut out = String::with_capacity(segment.len());
    for &b in segment.as_bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            use std::fmt::Write;
            let _ = write!(out, "%{b:02X}");
        }
    }
    out
}

pub(crate) fn encode_url_rel_path(rel_path: &Path) -> String {
    rel_path
        .components()
        .filter_map(|c| match c {
            Component::Normal(os) => Some(percent_encode_path_segment(&os.to_string_lossy())),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("/")
}

fn mime_type_for_path(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .as_deref()
    {
        Some("html" | "htm") => "text/html; charset=utf-8",
        Some("js" | "mjs") => "application/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("svg") => "image/svg+xml",
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        Some("vrm" | "glb") => "model/gltf-binary",
        Some("gltf") => "model/gltf+json",
        Some("bin") => "application/octet-stream",
        Some("json") => "application/json",
        Some("woff2") => "font/woff2",
        Some("woff") => "font/woff",
        Some("wasm") => "application/wasm",
        _ => "application/octet-stream",
    }
}

fn wrap_svg_in_html(title: &str, svg: &str) -> String {
    let safe_title = escape_html_doc(title);
    format!(
        "<!DOCTYPE html><html><head><meta charset=\"UTF-8\"/><title>{safe_title}</title><style>body{{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#fff;padding:20px;box-sizing:border-box}}svg{{max-width:100%;height:auto}}</style></head><body>{svg}</body></html>"
    )
}

pub(crate) fn register_mounted_dir(
    mounted_dirs: &Arc<Mutex<HashMap<String, PathBuf>>>,
    dir: &Path,
) -> Result<String, String> {
    let canon_dir = std::fs::canonicalize(dir).map_err(err_str)?;
    if !canon_dir.is_dir() {
        return Err(format!("挂载路径不是目录: {}", dir.display()));
    }
    let mut map = mounted_dirs.lock().map_err(err_str)?;
    if let Some((existing_id, _)) = map.iter().find(|(_, p)| *p == &canon_dir) {
        return Ok(existing_id.clone());
    }
    const MAX_MOUNTED_DIRS: usize = 24;
    let dynamic_count = map
        .keys()
        .filter(|k| k.as_str() != AVATARS_MOUNT_ID)
        .count();
    if dynamic_count >= MAX_MOUNTED_DIRS
        && let Some(oldest_key) = map
            .keys()
            .filter(|k| k.as_str() != AVATARS_MOUNT_ID)
            .min()
            .cloned()
    {
        map.remove(&oldest_key);
    }
    let seq = MOUNT_DIR_SEQ.fetch_add(1, Ordering::Relaxed);
    let short_id = &uuid::Uuid::new_v4().simple().to_string()[..8];
    let mount_id = format!("m-{seq:012}-{short_id}");
    map.insert(mount_id.clone(), canon_dir);
    Ok(mount_id)
}

fn resolve_mounted_file(mount_root: &Path, raw_rel: &str) -> Result<PathBuf, u16> {
    let decoded = percent_decode_path(raw_rel);
    if decoded.contains('\0')
        || decoded.starts_with('/')
        || decoded.starts_with('\\')
        || decoded.split(['/', '\\']).any(|seg| seg == "..")
    {
        return Err(403);
    }
    let rel_path = Path::new(&decoded);
    for comp in rel_path.components() {
        if matches!(
            comp,
            Component::ParentDir | Component::RootDir | Component::Prefix(_)
        ) {
            return Err(403);
        }
    }

    let canon_root = std::fs::canonicalize(mount_root).map_err(|_| 404u16)?;
    let trimmed = decoded.trim_matches('/');
    let mut candidate = if trimmed.is_empty() {
        canon_root.join("index.html")
    } else {
        canon_root.join(trimmed)
    };
    if candidate.is_dir() {
        candidate = candidate.join("index.html");
    }

    let canon_target = std::fs::canonicalize(&candidate).map_err(|_| 404u16)?;
    if !canon_target.starts_with(&canon_root) {
        return Err(403);
    }
    if !canon_target.is_file() {
        return Err(404);
    }
    Ok(canon_target)
}

fn append_query_and_fragment(
    mut base_url: String,
    orig_query: Option<&str>,
    ts: u128,
    fragment: Option<&str>,
) -> String {
    let mut query_parts: Vec<&str> = orig_query
        .unwrap_or("")
        .split('&')
        .filter(|part| !part.is_empty() && !part.starts_with("v="))
        .collect();
    let ts_param = format!("v={ts}");
    query_parts.push(&ts_param);
    base_url.push('?');
    base_url.push_str(&query_parts.join("&"));
    if let Some(frag) = fragment
        && !frag.is_empty()
    {
        base_url.push('#');
        base_url.push_str(frag);
    }
    base_url
}

pub(crate) fn decode_chunked_body(raw: &[u8], max_len: usize) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    let mut pos = 0usize;
    loop {
        let rest = raw.get(pos..)?;
        let line_end_rel = rest.windows(2).position(|w| w == b"\r\n")?;
        let size_line = std::str::from_utf8(&rest[..line_end_rel]).ok()?;
        let size_hex = size_line.split(';').next()?.trim();
        let chunk_size = usize::from_str_radix(size_hex, 16).ok()?;
        pos += line_end_rel + 2;
        if chunk_size == 0 {
            let trailer = raw.get(pos..)?;
            if trailer.starts_with(b"\r\n")
                || trailer.windows(4).any(|w| w == b"\r\n\r\n")
            {
                return Some(out);
            }
            return None;
        }
        let data_end = pos.checked_add(chunk_size)?;
        if raw.len() < data_end + 2 {
            return None;
        }
        let remaining_cap = max_len.saturating_sub(out.len());
        let to_copy = chunk_size.min(remaining_cap);
        out.extend_from_slice(&raw[pos..pos + to_copy]);
        pos = data_end + 2;
    }
}

pub(crate) async fn ensure_preview_server(
    pages: Arc<Mutex<HashMap<String, String>>>,
    mounted_dirs: Arc<Mutex<HashMap<String, PathBuf>>>,
    port_slot: Arc<Mutex<Option<u16>>>,
    eval_callbacks: EvalCallbackMap,
) -> Result<u16, String> {
    if let Ok(guard) = port_slot.lock()
        && let Some(port) = *guard
    {
        return Ok(port);
    }

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| format!("启动本地网页预览服务失败: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("读取本地预览端口失败: {e}"))?
        .port();

    {
        let mut guard = port_slot.lock().map_err(err_str)?;
        if let Some(existing) = *guard {
            return Ok(existing);
        }
        *guard = Some(port);
    }

    tokio::spawn(async move {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        const MAX_EVAL_BODY: usize = 2 * 1024 * 1024;
        loop {
            let Ok((mut stream, _)) = listener.accept().await else {
                continue;
            };
            let pages_clone = pages.clone();
            let mounts_clone = mounted_dirs.clone();
            let cbs_clone = eval_callbacks.clone();
            tokio::spawn(async move {
                let mut raw = Vec::with_capacity(4096);
                let mut buf = [0u8; 4096];
                let mut header_end: Option<usize> = None;
                let mut content_length: usize = 0;
                let mut is_chunked = false;
                let mut if_none_match: Option<String> = None;
                let mut decoded_chunked: Option<Vec<u8>> = None;

                loop {
                    let read_res = tokio::time::timeout(
                        std::time::Duration::from_millis(1500),
                        stream.read(&mut buf),
                    )
                    .await;
                    let Ok(Ok(n)) = read_res else {
                        break;
                    };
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
                            if let Some((k, v)) = line.split_once(':') {
                                if k.trim().eq_ignore_ascii_case("content-length") {
                                    content_length =
                                        v.trim().parse::<usize>().unwrap_or(0).min(MAX_EVAL_BODY);
                                } else if k.trim().eq_ignore_ascii_case("transfer-encoding")
                                    && v.to_ascii_lowercase().contains("chunked")
                                {
                                    is_chunked = true;
                                } else if k.trim().eq_ignore_ascii_case("if-none-match") {
                                    if_none_match = Some(v.trim().to_string());
                                }
                            }
                        }
                    }
                    if let Some(hend) = header_end {
                        if is_chunked {
                            if let Some(decoded) = decode_chunked_body(&raw[hend..], MAX_EVAL_BODY)
                            {
                                decoded_chunked = Some(decoded);
                                break;
                            }
                        } else if raw.len() >= hend.saturating_add(content_length) {
                            break;
                        }
                    }
                    if raw.len() > MAX_EVAL_BODY + 65_536 {
                        break;
                    }
                }

                if raw.is_empty() {
                    return;
                }
                let hend = header_end.unwrap_or(raw.len());
                let header_str = String::from_utf8_lossy(&raw[..hend]);
                let mut first_line = header_str
                    .lines()
                    .next()
                    .unwrap_or("GET / HTTP/1.1")
                    .split_whitespace();
                let method = first_line.next().unwrap_or("GET");
                let raw_path = first_line.next().unwrap_or("/");
                let path_no_query = raw_path.split('?').next().unwrap_or("/");

                if path_no_query.starts_with("/__orrery_eval_cb/") {
                    if method.eq_ignore_ascii_case("OPTIONS") {
                        let resp = "HTTP/1.1 204 No Content\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Methods: POST, OPTIONS\r\nAccess-Control-Allow-Headers: Content-Type\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
                        let _ = stream.write_all(resp.as_bytes()).await;
                        return;
                    }
                    let call_id = path_no_query
                        .strip_prefix("/__orrery_eval_cb/")
                        .unwrap_or("");
                    let body_str = if is_chunked {
                        let bytes = decoded_chunked
                            .or_else(|| {
                                raw.get(hend..)
                                    .and_then(|s| decode_chunked_body(s, MAX_EVAL_BODY))
                            })
                            .unwrap_or_default();
                        String::from_utf8_lossy(&bytes).into_owned()
                    } else {
                        let body_slice = if hend <= raw.len() {
                            let end = raw.len().min(hend.saturating_add(content_length));
                            &raw[hend..end]
                        } else {
                            &[]
                        };
                        String::from_utf8_lossy(body_slice).into_owned()
                    };
                    if let Ok(mut map) = cbs_clone.lock()
                        && let Some(tx) = map.remove(call_id)
                    {
                        let _ = tx.send(body_str);
                    }
                    let resp = "HTTP/1.1 200 OK\r\nAccess-Control-Allow-Origin: *\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok";
                    let _ = stream.write_all(resp.as_bytes()).await;
                    return;
                }

                if let Some(local_rest) = path_no_query.strip_prefix("/local/") {
                    if method.eq_ignore_ascii_case("OPTIONS") {
                        let resp = "HTTP/1.1 204 No Content\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Methods: GET, HEAD, OPTIONS\r\nAccess-Control-Allow-Headers: *\r\nCache-Control: no-cache\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
                        let _ = stream.write_all(resp.as_bytes()).await;
                        return;
                    }
                    let (mount_id, rel_raw) = match local_rest.split_once('/') {
                        Some((id, rel)) => (id, rel),
                        None => (local_rest, ""),
                    };
                    let mount_root = mounts_clone
                        .lock()
                        .ok()
                        .and_then(|m| m.get(mount_id).cloned());
                    let Some(mount_root) = mount_root else {
                        let body = b"Not Found";
                        let header = format!(
                            "HTTP/1.1 404 Not Found\r\nContent-Type: text/plain; charset=utf-8\r\nCache-Control: no-cache\r\nAccess-Control-Allow-Origin: *\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                            body.len()
                        );
                        let _ = stream.write_all(header.as_bytes()).await;
                        let _ = stream.write_all(body).await;
                        return;
                    };
                    let rel_owned = rel_raw.to_string();
                    let resolved = tokio::task::spawn_blocking(move || {
                        let target_path = resolve_mounted_file(&mount_root, &rel_owned)?;
                        let meta = std::fs::metadata(&target_path).map_err(|_| 404u16)?;
                        let file_len = meta.len();
                        let mtime_ns = meta
                            .modified()
                            .ok()
                            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                            .map(|d| d.as_nanos())
                            .unwrap_or(0);
                        Ok::<(PathBuf, u64, u128), u16>((target_path, file_len, mtime_ns))
                    })
                    .await
                    .unwrap_or(Err(404));

                    match resolved {
                        Ok((target_path, file_len, mtime_ns)) => {
                            let etag = format!("\"{file_len:x}-{mtime_ns:x}\"");
                            let cache_control = if mount_id == AVATARS_MOUNT_ID {
                                "public, max-age=3600"
                            } else {
                                "no-cache"
                            };
                            let matches_etag = if_none_match.as_deref().is_some_and(|hdr| {
                                hdr.split(',').any(|part| {
                                    let tok = part.trim();
                                    let stripped = tok
                                        .strip_prefix("W/")
                                        .or_else(|| tok.strip_prefix("w/"))
                                        .unwrap_or(tok);
                                    tok == "*" || stripped == etag
                                })
                            });
                            if matches_etag {
                                let header = format!(
                                    "HTTP/1.1 304 Not Modified\r\nETag: {etag}\r\nCache-Control: {cache_control}\r\nAccess-Control-Allow-Origin: *\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                                );
                                let _ = stream.write_all(header.as_bytes()).await;
                                return;
                            }
                            let mime = mime_type_for_path(&target_path);
                            if method.eq_ignore_ascii_case("HEAD") {
                                let header = format!(
                                    "HTTP/1.1 200 OK\r\nContent-Type: {mime}\r\nETag: {etag}\r\nCache-Control: {cache_control}\r\nAccess-Control-Allow-Origin: *\r\nContent-Length: {file_len}\r\nConnection: close\r\n\r\n"
                                );
                                let _ = stream.write_all(header.as_bytes()).await;
                                return;
                            }
                            match tokio::fs::File::open(&target_path).await {
                                Ok(mut file) => {
                                    let header = format!(
                                        "HTTP/1.1 200 OK\r\nContent-Type: {mime}\r\nETag: {etag}\r\nCache-Control: {cache_control}\r\nAccess-Control-Allow-Origin: *\r\nContent-Length: {file_len}\r\nConnection: close\r\n\r\n"
                                    );
                                    if stream.write_all(header.as_bytes()).await.is_ok() {
                                        let _ = tokio::io::copy(&mut file, &mut stream).await;
                                    }
                                }
                                Err(_) => {
                                    let body = b"Not Found";
                                    let header = format!(
                                        "HTTP/1.1 404 Not Found\r\nContent-Type: text/plain; charset=utf-8\r\nCache-Control: no-cache\r\nAccess-Control-Allow-Origin: *\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                                        body.len()
                                    );
                                    let _ = stream.write_all(header.as_bytes()).await;
                                    let _ = stream.write_all(body).await;
                                }
                            }
                        }
                        Err(code) => {
                            let (status, body): (&str, &[u8]) = if code == 403 {
                                ("403 Forbidden", b"Forbidden")
                            } else {
                                ("404 Not Found", b"Not Found")
                            };
                            let header = format!(
                                "HTTP/1.1 {status}\r\nContent-Type: text/plain; charset=utf-8\r\nCache-Control: no-cache\r\nAccess-Control-Allow-Origin: *\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                                body.len()
                            );
                            let _ = stream.write_all(header.as_bytes()).await;
                            let _ = stream.write_all(body).await;
                        }
                    }
                    return;
                }

                let id = path_no_query.strip_prefix("/preview/").unwrap_or("");
                let html = pages_clone
                    .lock()
                    .ok()
                    .and_then(|m| m.get(id).cloned());

                let (status, body) = match html {
                    Some(doc) => ("200 OK", doc),
                    None => (
                        "404 Not Found",
                        "<!DOCTYPE html><html><body style='font-family:sans-serif;padding:24px'><h3>预览页面未找到</h3></body></html>".to_string(),
                    ),
                };
                let body_bytes = body.as_bytes();
                let header = format!(
                    "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nCache-Control: no-store\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body_bytes.len()
                );
                let _ = stream.write_all(header.as_bytes()).await;
                let _ = stream.write_all(body_bytes).await;
            });
        }
    });

    Ok(port)
}

#[tauri::command]
async fn publish_browser_preview(
    state: State<'_, AppState>,
    preview_id: String,
    html: String,
) -> Result<String, String> {
    let clean_id: String = preview_id
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '-'
            }
        })
        .collect();
    let id = if clean_id.is_empty() {
        "page".to_string()
    } else {
        clean_id
    };

    let port = ensure_preview_server(
        state.preview_pages.clone(),
        state.mounted_dirs.clone(),
        state.preview_port.clone(),
        state.eval_callbacks.clone(),
    )
    .await?;
    {
        let mut map = state.preview_pages.lock().map_err(err_str)?;
        // Cap in-memory preview cache to 24 entries to bound RAM growth across long sessions
        const MAX_PREVIEW_PAGES: usize = 24;
        if !map.contains_key(&id) && map.len() >= MAX_PREVIEW_PAGES
            && let Some(evict_key) = map.keys().next().cloned()
        {
            map.remove(&evict_key);
        }
        map.insert(id.clone(), html);
    }
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    Ok(format!("http://127.0.0.1:{port}/preview/{id}?v={ts}"))
}

#[tauri::command]
async fn publish_workspace_file_preview(
    state: State<'_, AppState>,
    workspace_dir: String,
    path: String,
) -> Result<String, String> {
    let ws_clone = workspace_dir.clone();
    let path_clone = path.clone();
    let (mount_root, rel_path) = tauri::async_runtime::spawn_blocking(move || {
        let exec = CoworkExecutor::new(&ws_clone);
        let resolved = exec.resolve_path(&path_clone).map_err(err_str)?;
        if !resolved.is_file() {
            return Err(format!("文件不存在或不是文件: {path_clone}"));
        }
        let canon_file = std::fs::canonicalize(&resolved).map_err(err_str)?;
        let canon_ws = std::fs::canonicalize(&ws_clone).ok();
        if let Some(ws_root) = canon_ws
            && let Ok(rel) = canon_file.strip_prefix(&ws_root)
            && !rel.as_os_str().is_empty()
        {
            return Ok((ws_root, rel.to_path_buf()));
        }
        let parent = canon_file
            .parent()
            .ok_or_else(|| "无法确定文件所在目录".to_string())?
            .to_path_buf();
        let filename = canon_file
            .file_name()
            .ok_or_else(|| "无法确定文件名".to_string())?;
        Ok((parent, PathBuf::from(filename)))
    })
    .await
    .map_err(err_str)??;

    let mount_id = register_mounted_dir(&state.mounted_dirs, &mount_root)?;
    let port = ensure_preview_server(
        state.preview_pages.clone(),
        state.mounted_dirs.clone(),
        state.preview_port.clone(),
        state.eval_callbacks.clone(),
    )
    .await?;
    let encoded_rel = encode_url_rel_path(&rel_path);
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    Ok(format!(
        "http://127.0.0.1:{port}/local/{mount_id}/{encoded_rel}?v={ts}"
    ))
}

fn find_local_file_in_roots(roots: &[PathBuf], raw_path: &str) -> Option<PathBuf> {
    let trimmed = raw_path.trim_start_matches('/');
    if trimmed.is_empty() || trimmed.contains("..") {
        return None;
    }
    let basename = std::path::Path::new(trimmed)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or(trimmed);

    for root in roots {
        if !root.exists() {
            continue;
        }
        let direct = root.join(trimmed);
        if direct.is_file() {
            return Some(direct);
        }
        // Shallow recursive search (max depth 4) for matching basename
        let mut stack: Vec<(PathBuf, usize)> = vec![(root.clone(), 0)];
        while let Some((dir, depth)) = stack.pop() {
            if depth > 4 {
                continue;
            }
            let Ok(entries) = std::fs::read_dir(&dir) else {
                continue;
            };
            for entry in entries.flatten() {
                let p = entry.path();
                if p.is_file() {
                    if p.file_name().and_then(|s| s.to_str()) == Some(basename) {
                        return Some(p);
                    }
                } else if p.is_dir() && depth < 4 {
                    let name = p.file_name().and_then(|s| s.to_str()).unwrap_or("");
                    if !name.starts_with('.') && name != "node_modules" && name != "target" {
                        stack.push((p, depth + 1));
                    }
                }
            }
        }
    }
    None
}

#[tauri::command]
async fn resolve_local_preview_url(
    state: State<'_, AppState>,
    url: String,
    workspace_dir: Option<String>,
) -> Result<String, String> {
    resolve_local_preview_url_core(&state, url, workspace_dir).await
}

async fn resolve_local_preview_url_core(
    state: &AppState,
    url: String,
    workspace_dir: Option<String>,
) -> Result<String, String> {
    let Ok(parsed) = url::Url::parse(url.trim()) else {
        return Ok(url);
    };
    let host = parsed.host_str().unwrap_or("");
    let is_local = host.eq_ignore_ascii_case("localhost") || host == "127.0.0.1" || host == "::1";
    if !is_local {
        return Ok(url);
    }

    let port = parsed.port_or_known_default().unwrap_or(80);
    let addr = format!("127.0.0.1:{port}");
    if tokio::time::timeout(
        std::time::Duration::from_millis(150),
        tokio::net::TcpStream::connect(&addr),
    )
    .await
    .is_ok_and(|r| r.is_ok())
    {
        return Ok(url);
    }

    let decoded_path = percent_decode_path(parsed.path());
    let orig_query = parsed.query().map(str::to_string);
    let fragment = parsed.fragment().map(str::to_string);

    // Case 1: Dead ephemeral `/preview/<id>` URL -> re-publish from saved artifact in SQLite
    if let Some(preview_id) = decoded_path.strip_prefix("/preview/") {
        let storage = state.storage.clone();
        let pid = preview_id.to_string();
        let found_art = tauri::async_runtime::spawn_blocking(move || {
            let direct = storage.get_artifact(&pid).ok().flatten();
            direct.or_else(|| {
                pid.strip_prefix("art-")
                    .and_then(|s| storage.get_artifact(s).ok().flatten())
            })
        })
        .await
        .ok()
        .flatten();
        if let Some(artifact) = found_art {
            let html = if artifact.kind == ArtifactKind::Svg {
                wrap_svg_in_html(&artifact.title, &artifact.content)
            } else {
                artifact.content
            };
            let live_port = ensure_preview_server(
                state.preview_pages.clone(),
                state.mounted_dirs.clone(),
                state.preview_port.clone(),
                state.eval_callbacks.clone(),
            )
            .await?;
            if let Ok(mut map) = state.preview_pages.lock() {
                const MAX_PREVIEW_PAGES: usize = 24;
                if !map.contains_key(preview_id)
                    && map.len() >= MAX_PREVIEW_PAGES
                    && let Some(evict_key) = map.keys().next().cloned()
                {
                    map.remove(&evict_key);
                }
                map.insert(preview_id.to_string(), html);
            }
            let ts = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis())
                .unwrap_or(0);
            let encoded_id = percent_encode_path_segment(preview_id);
            let base = format!("http://127.0.0.1:{live_port}/preview/{encoded_id}");
            return Ok(append_query_and_fragment(
                base,
                orig_query.as_deref(),
                ts,
                fragment.as_deref(),
            ));
        }
    }

    // Case 2: Dead local dev server URL (e.g. http://localhost:8931/the-last-boring-slide.html,
    // http://localhost:5173/, http://localhost:3000/dashboard, or dead /local/<old_mount_id>/<rel_path>)
    // Locate the HTML/SVG file (or built dist/index.html / index.html) in workspace roots and mount it live.
    let stripped_path = if let Some(rest) = decoded_path.strip_prefix("/local/") {
        match rest.split_once('/') {
            Some((_, rel)) => format!("/{rel}"),
            None => "/".to_string(),
        }
    } else {
        decoded_path
    };
    let last_seg = stripped_path.rsplit('/').next().unwrap_or("");
    let has_ext = last_seg.contains('.');
    let lookup_candidates: Vec<String> = if stripped_path.is_empty() || stripped_path.ends_with('/') {
        vec![
            format!("{stripped_path}dist/index.html"),
            format!("{stripped_path}index.html"),
        ]
    } else if !has_ext {
        vec![
            format!("{stripped_path}.html"),
            "dist/index.html".to_string(),
            "index.html".to_string(),
        ]
    } else {
        vec![stripped_path]
    };

    let should_search = lookup_candidates.iter().any(|c| {
        let l = c.to_ascii_lowercase();
        l.ends_with(".html") || l.ends_with(".htm") || l.ends_with(".svg")
    });
    if should_search {
        let settings_ws = state
            .storage
            .load_settings()
            .ok()
            .and_then(|s| s.default_workspace);
        let mut roots = Vec::new();
        if let Some(ws) = workspace_dir
            && !ws.trim().is_empty()
        {
            roots.push(PathBuf::from(ws));
        }
        if let Some(sws) = settings_ws
            && !sws.trim().is_empty()
        {
            roots.push(PathBuf::from(sws));
        }
        roots.push(default_workspaces_root());

        let found = tauri::async_runtime::spawn_blocking(move || {
            for cand in &lookup_candidates {
                if let Some(file_path) = find_local_file_in_roots(&roots, cand)
                    && let (Some(parent), Some(filename)) = (
                        file_path.parent().map(Path::to_path_buf),
                        file_path.file_name().and_then(|s| s.to_str()).map(str::to_string),
                    )
                {
                    return Some((parent, filename));
                }
            }
            None
        })
        .await
        .ok()
        .flatten();

        if let Some((parent_dir, filename)) = found {
            let mount_id = register_mounted_dir(&state.mounted_dirs, &parent_dir)?;
            let live_port = ensure_preview_server(
                state.preview_pages.clone(),
                state.mounted_dirs.clone(),
                state.preview_port.clone(),
                state.eval_callbacks.clone(),
            )
            .await?;
            let encoded_name = percent_encode_path_segment(&filename);
            let ts = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis())
                .unwrap_or(0);
            let base = format!("http://127.0.0.1:{live_port}/local/{mount_id}/{encoded_name}");
            return Ok(append_query_and_fragment(
                base,
                orig_query.as_deref(),
                ts,
                fragment.as_deref(),
            ));
        }
    }

    Ok(url)
}

const BROWSER_ERROR_CAPTURE_INIT_SCRIPT: &str = r#"
(() => {
  if (window.__orrery_err_hooked) return;
  window.__orrery_err_hooked = true;
  window.__orrery_errors = [];
  window.__orrery_dialogs = [];
  const pushDialog = (type, message) => {
    try {
      window.__orrery_dialogs.push({
        type,
        message: String(message == null ? '' : message).slice(0, 300),
        ts: Date.now()
      });
      if (window.__orrery_dialogs.length > 30) window.__orrery_dialogs.shift();
    } catch {}
  };
  try {
    window.alert = (msg) => { pushDialog('alert', msg); };
    window.confirm = (msg) => { pushDialog('confirm', msg); return true; };
    window.prompt = (msg, defVal) => { pushDialog('prompt', msg); return defVal != null ? String(defVal) : ''; };
  } catch {}
  try {
    if (typeof BeforeUnloadEvent !== 'undefined' && BeforeUnloadEvent.prototype) {
      BeforeUnloadEvent.prototype.preventDefault = function() {
        pushDialog('beforeunload', 'preventDefault suppressed');
      };
      Object.defineProperty(BeforeUnloadEvent.prototype, 'returnValue', {
        configurable: true,
        get() { return ''; },
        set(v) { if (v) pushDialog('beforeunload', v); }
      });
    }
  } catch {}
  window.addEventListener('error', (e) => {
    window.__orrery_errors.push(String(e.message || e.error || 'Runtime error').slice(0, 300));
    if (window.__orrery_errors.length > 30) window.__orrery_errors.shift();
  });
  window.addEventListener('unhandledrejection', (e) => {
    window.__orrery_errors.push('UnhandledRejection: ' + String(e.reason || '').slice(0, 300));
    if (window.__orrery_errors.length > 30) window.__orrery_errors.shift();
  });
})();
"#;

#[cfg_attr(target_os = "macos", allow(dead_code))]
pub(crate) struct EvalServerFallback {
    pub preview_pages: Arc<Mutex<HashMap<String, String>>>,
    pub mounted_dirs: Arc<Mutex<HashMap<String, PathBuf>>>,
    pub preview_port: Arc<Mutex<Option<u16>>>,
    pub eval_callbacks: EvalCallbackMap,
}

/// Evaluates an async JS function body directly inside the live embedded WebView and returns its
/// resolved JSON string.
///
/// On macOS this invokes `WKWebView.callAsyncJavaScript:arguments:inFrame:inContentWorld:completionHandler:`
/// in `WKContentWorld.pageWorld`, bypassing CSP (`connect-src 'none'`, `script-src 'self'`), CORS,
/// and mixed-content restrictions with zero loopback HTTP fetch.
pub(crate) async fn eval_browser_webview_json(
    wv: &tauri::Webview,
    async_fn_body: &str,
    timeout_dur: std::time::Duration,
    fallback: EvalServerFallback,
) -> Result<String, String> {
    #[cfg(target_os = "macos")]
    {
        let _ = fallback;
        let (tx, rx) = tokio::sync::oneshot::channel::<Result<String, String>>();
        let tx_cell = Arc::new(Mutex::new(Some(tx)));
        let tx_dispatch_err = tx_cell.clone();
        let body_owned = async_fn_body.to_string();

        let dispatch_res = wv.with_webview(move |platform_wv| {
            let tx_cb = tx_cell.clone();
            cr_computer_use::eval_wkwebview_async(platform_wv.inner(), &body_owned, move |res| {
                if let Ok(mut guard) = tx_cb.lock()
                    && let Some(sender) = guard.take()
                {
                    let _ = sender.send(res);
                }
            });
        });

        if let Err(e) = dispatch_res {
            if let Ok(mut guard) = tx_dispatch_err.lock() {
                guard.take();
            }
            return Err(format!("Failed to dispatch native WKWebView eval: {e}"));
        }

        match tokio::time::timeout(timeout_dur, rx).await {
            Ok(Ok(res)) => res,
            Ok(Err(_)) => Err("Native WKWebView evaluation channel closed before completion.".into()),
            Err(_) => Err(format!(
                "Browser JS evaluation timed out after {}ms.",
                timeout_dur.as_millis()
            )),
        }
    }

    #[cfg(not(target_os = "macos"))]
    {
        let port = ensure_preview_server(
            fallback.preview_pages,
            fallback.mounted_dirs,
            fallback.preview_port,
            fallback.eval_callbacks.clone(),
        )
        .await?;

        let call_id = uuid::Uuid::new_v4().to_string();
        let (cb_tx, cb_rx) = tokio::sync::oneshot::channel::<String>();
        if let Ok(mut map) = fallback.eval_callbacks.lock() {
            map.insert(call_id.clone(), cb_tx);
        }

        let cb_url = format!("http://127.0.0.1:{port}/__orrery_eval_cb/{call_id}");
        let cb_url_json = serde_json::to_string(&cb_url).map_err(err_str)?;
        let wrapped = format!(
            r#"(async () => {{
  let __payload;
  try {{
    const __res = await (async () => {{
{async_fn_body}
    }})();
    __payload = typeof __res === 'string' ? __res : JSON.stringify({{ ok: true, value: __res === undefined ? null : __res }});
  }} catch (__err) {{
    __payload = JSON.stringify({{ ok: false, error: (__err && __err.stack) ? String(__err.stack) : String(__err) }});
  }}
  const __url = {cb_url_json};
  try {{
    await fetch(__url, {{ method: 'POST', mode: 'cors', body: __payload, keepalive: true }});
  }} catch {{
    try {{ navigator.sendBeacon(__url, __payload); }} catch {{}}
  }}
}})();"#,
        );

        wv.eval(&wrapped)
            .map_err(|e| format!("browser eval failed: {e}"))?;

        match tokio::time::timeout(timeout_dur, cb_rx).await {
            Ok(Ok(raw_result)) => Ok(raw_result),
            _ => {
                if let Ok(mut map) = fallback.eval_callbacks.lock() {
                    map.remove(&call_id);
                }
                Err(format!(
                    "Browser JS evaluation timed out after {}ms (no loopback callback received).",
                    timeout_dur.as_millis()
                ))
            }
        }
    }
}

pub fn capture_browser_pane_screenshot(
    computer_use: &MacComputerUse,
    pane_rect: Option<(f64, f64, f64, f64)>,
) -> cr_core::Result<String> {
    let self_pid = std::process::id() as i32;
    let wins = computer_use.list_windows()?;
    let main_win = wins
        .into_iter()
        .filter(|w| w.pid == self_pid && w.width >= 600.0 && w.height >= 400.0)
        .max_by(|a, b| {
            (a.width * a.height)
                .partial_cmp(&(b.width * b.height))
                .unwrap_or(std::cmp::Ordering::Equal)
        })
        .ok_or_else(|| {
            cr_core::CoreError::Tool(
                "Could not locate main Orrery window for browser screenshot.".into(),
            )
        })?;
    computer_use.capture_window_region_screenshot(&main_win, pane_rect)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn browser_webview_open(
    app: AppHandle,
    state: State<'_, AppState>,
    url: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    zoom: Option<f64>,
) -> Result<(), String> {
    let resolved_url = resolve_local_preview_url_core(&state, url, None).await?;
    let parsed = normalize_webview_url(&resolved_url)?;
    let scale = zoom.unwrap_or(0.8).clamp(0.5, 1.5);
    if let Ok(mut guard) = state.browser_pane_rect.lock() {
        *guard = Some((x, y, width.max(100.0), height.max(100.0)));
    }

    if let Some(existing) = app.get_webview("browser-pane") {
        state.browser_page_loaded.store(false, Ordering::SeqCst);
        existing.navigate(parsed).map_err(err_str)?;
        let _ = existing.set_position(LogicalPosition::new(x, y));
        let _ = existing.set_size(LogicalSize::new(width.max(100.0), height.max(100.0)));
        let _ = existing.set_zoom(scale);
        let _ = existing.show();
        return Ok(());
    }

    let main_win = app
        .get_window("main")
        .ok_or_else(|| "main window not found".to_string())?;

    state.browser_page_loaded.store(false, Ordering::SeqCst);
    let loaded_flag = state.browser_page_loaded.clone();
    let load_notify = state.browser_load_notify.clone();
    let builder = WebviewBuilder::new("browser-pane", WebviewUrl::External(parsed))
        .initialization_script_for_all_frames(BROWSER_ERROR_CAPTURE_INIT_SCRIPT)
        .on_page_load(move |_wv, payload| match payload.event() {
            tauri::webview::PageLoadEvent::Started => {
                loaded_flag.store(false, Ordering::SeqCst);
            }
            tauri::webview::PageLoadEvent::Finished => {
                loaded_flag.store(true, Ordering::SeqCst);
                load_notify.notify_waiters();
            }
        })
        .user_agent("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15");
    let created = main_win
        .add_child(
            builder,
            LogicalPosition::new(x, y),
            LogicalSize::new(width.max(100.0), height.max(100.0)),
        )
        .map_err(err_str)?;
    let _ = created.set_zoom(scale);
    Ok(())
}

#[tauri::command]
fn browser_webview_set_zoom(app: AppHandle, zoom: f64) -> Result<(), String> {
    if let Some(existing) = app.get_webview("browser-pane") {
        existing.set_zoom(zoom.clamp(0.5, 1.5)).map_err(err_str)?;
    }
    Ok(())
}

#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
    let parsed = normalize_webview_url(&url)?;
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(parsed.as_str())
            .spawn()
            .map_err(err_str)?;
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = parsed;
    }
    Ok(())
}

#[tauri::command]
fn browser_webview_resize(
    app: AppHandle,
    state: State<'_, AppState>,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    if let Ok(mut guard) = state.browser_pane_rect.lock() {
        *guard = Some((x, y, width.max(100.0), height.max(100.0)));
    }
    if let Some(existing) = app.get_webview("browser-pane") {
        let _ = existing.set_position(LogicalPosition::new(x, y));
        let _ = existing.set_size(LogicalSize::new(width.max(100.0), height.max(100.0)));
    }
    Ok(())
}

#[tauri::command]
fn browser_webview_hide(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    if let Ok(mut guard) = state.browser_pane_rect.lock() {
        *guard = None;
    }
    if let Some(existing) = app.get_webview("browser-pane") {
        let _ = existing.hide();
    }
    Ok(())
}

#[tauri::command]
fn browser_webview_eval(app: AppHandle, script: String) -> Result<(), String> {
    if let Some(existing) = app.get_webview("browser-pane") {
        existing.eval(&script).map_err(err_str)?;
    }
    Ok(())
}

#[tauri::command]
async fn browser_fetch(url: String) -> Result<BrowserPageSnapshot, String> {
    let ctrl = BrowserController::new().map_err(err_str)?;
    ctrl.fetch_page(&url).await.map_err(err_str)
}

#[tauri::command]
async fn test_web_search(
    state: State<'_, AppState>,
    query: Option<String>,
) -> Result<String, String> {
    let settings = state.storage.load_settings().map_err(err_str)?;
    let q = query
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Rust Tauri 2026");
    let ctrl = BrowserController::new().map_err(err_str)?;
    let started = std::time::Instant::now();
    let results = ctrl
        .web_search_with_config(q, &settings.search)
        .await
        .map_err(err_str)?;
    let elapsed_ms = started.elapsed().as_millis();
    let preview: String = results.lines().take(4).collect::<Vec<_>>().join("\n");
    Ok(format!(
        "搜索成功 · 引擎: {} ({elapsed_ms}ms)\n{preview}",
        settings.search.engine
    ))
}

// ---- Computer-Use Direct Controls, AX Tree & Smooth Dual-Cursor ----

#[tauri::command]
fn computer_use_info(state: State<'_, AppState>) -> Result<(ScreenInfo, Vec<WindowInfo>), String> {
    let screen = state.computer_use.screen_info();
    let windows = state.computer_use.list_windows().unwrap_or_default();
    Ok((screen, windows))
}

#[tauri::command]
async fn computer_use_capture_window(
    state: State<'_, AppState>,
    window_id: u32,
) -> Result<(String, WindowInfo), String> {
    let cu = state.computer_use.clone();
    tauri::async_runtime::spawn_blocking(move || {
        cu.capture_window_screenshot_by_id(window_id).map_err(err_str)
    })
    .await
    .map_err(err_str)?
}

#[tauri::command]
fn computer_use_accessibility_status(state: State<'_, AppState>) -> bool {
    state.computer_use.is_accessibility_trusted()
}

#[derive(serde::Serialize)]
struct DoctorReport {
    #[serde(flatten)]
    base: DoctorStatus,
    microphone: bool,
    speech_recognition: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    reset_services: Vec<String>,
}

async fn build_doctor_report(
    state: &State<'_, AppState>,
    probe_live: bool,
    reset_services: Vec<String>,
) -> Result<DoctorReport, String> {
    let cu = state.computer_use.clone();
    let monitor = state.input_monitor.clone();
    let base = tauri::async_runtime::spawn_blocking(move || {
        if probe_live {
            let _ = cu.probe_screen_recording_live();
        }
        let mut tap_active = monitor.is_active();
        if !tap_active && cu.is_input_monitoring_granted() {
            tap_active = monitor.ensure_started();
        }
        cu.doctor_status(tap_active)
    })
    .await
    .map_err(err_str)?;
    let microphone = voice::native_mic_auth_status() == 3;
    let speech_recognition = voice::native_speech_auth_status() == 3;
    Ok(DoctorReport {
        base,
        microphone,
        speech_recognition,
        reset_services,
    })
}

#[tauri::command]
async fn computer_use_doctor(
    state: State<'_, AppState>,
    probe_live: Option<bool>,
) -> Result<DoctorReport, String> {
    build_doctor_report(&state, probe_live.unwrap_or(false), Vec::new()).await
}

#[tauri::command]
async fn computer_use_request_permissions(
    state: State<'_, AppState>,
    reset_stale: Option<bool>,
) -> Result<DoctorReport, String> {
    let cu = state.computer_use.clone();
    let reset_all = reset_stale.unwrap_or(false);
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        cu.request_permissions_with_reset(reset_all)
    })
    .await
    .map_err(err_str)?;

    // Also open the exact macOS Privacy pane for the highest-priority missing permission
    // so the user always lands directly on the toggle even if macOS suppresses a repeat prompt.
    #[cfg(target_os = "macos")]
    {
        if !outcome.accessibility {
            let _ = open_macos_privacy_pane("accessibility".into());
        } else if !outcome.screen_recording {
            let _ = open_macos_privacy_pane("screen_recording".into());
        } else if !outcome.input_monitoring {
            let _ = open_macos_privacy_pane("input_monitoring".into());
        }
    }

    build_doctor_report(&state, true, outcome.reset_services).await
}

#[tauri::command]
fn computer_use_relaunch_app(app: AppHandle) {
    #[cfg(target_os = "macos")]
    {
        if let Ok(exe) = std::env::current_exe() {
            // If running from `<Bundle>.app/Contents/MacOS/<bin>`, relaunch via LaunchServices
            // (`open -n <Bundle>.app`) so TCC attribution & NSRunningApplication state stay clean.
            if let Some(bundle_dir) = exe
                .parent()
                .and_then(|macos| macos.parent())
                .and_then(|contents| contents.parent())
                .filter(|p| {
                    p.extension()
                        .and_then(|e| e.to_str())
                        .is_some_and(|e| e.eq_ignore_ascii_case("app"))
                })
            {
                let bundle_str = bundle_dir.to_string_lossy().to_string();
                if std::process::Command::new("/bin/sh")
                    .args(["-c", "sleep 0.35; /usr/bin/open -n \"$1\"", "_", &bundle_str])
                    .stdin(std::process::Stdio::null())
                    .stdout(std::process::Stdio::null())
                    .stderr(std::process::Stdio::null())
                    .spawn()
                    .is_ok()
                {
                    app.exit(0);
                    return;
                }
            }
        }
    }
    app.restart();
}

#[tauri::command]
fn open_macos_privacy_pane(pane: String) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let target = match pane.trim().to_ascii_lowercase().as_str() {
            "accessibility" => {
                "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"
            }
            "screen_recording" | "screen" => {
                "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture"
            }
            "microphone" | "mic" => {
                "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone"
            }
            "speech_recognition" | "speech" => {
                "x-apple.systempreferences:com.apple.preference.security?Privacy_SpeechRecognition"
            }
            "input_monitoring" | "input" | "listen_event" => {
                "x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent"
            }
            _ => "x-apple.systempreferences:com.apple.preference.security?Privacy",
        };
        std::process::Command::new("open")
            .arg(target)
            .spawn()
            .map_err(err_str)?;
        Ok(())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = pane;
        Ok(())
    }
}

#[tauri::command]
async fn set_cursor_overlay_state(
    app: AppHandle,
    state: State<'_, AppState>,
    overlay_state: String,
    label: String,
    x: Option<f64>,
    y: Option<f64>,
    mode: Option<String>,
    visible: bool,
) -> Result<(), String> {
    let (cx, cy) = match (x, y) {
        (Some(px), Some(py)) if px.is_finite() && py.is_finite() => (px, py),
        _ => state
            .last_cursor_pos
            .lock()
            .ok()
            .map(|g| *g)
            .unwrap_or((560.0, 260.0)),
    };
    let mode_str = mode.unwrap_or_default();
    if visible {
        animate_cursor_overlay_rich(
            &app,
            &state.last_cursor_pos,
            cx,
            cy,
            &overlay_state,
            &label,
            true,
            &overlay_state,
            &mode_str,
            None,
            None,
        )
        .await;
    } else {
        update_cursor_overlay_window_rich(
            &app,
            0.0,
            0.0,
            "idle",
            "",
            false,
            "idle",
            &mode_str,
            None,
            None,
        );
    }
    Ok(())
}

#[tauri::command]
async fn computer_use_ax_tree(
    state: State<'_, AppState>,
    pid: i32,
) -> Result<Vec<AxNodeInfo>, String> {
    let cu = state.computer_use.clone();
    tauri::async_runtime::spawn_blocking(move || cu.inspect_ui_tree(pid, 100).map_err(err_str))
        .await
        .map_err(err_str)?
}

#[tauri::command]
fn computer_use_emergency_stop(app: AppHandle, state: State<'_, AppState>, stop: bool) {
    if stop {
        state.computer_use.trigger_emergency_stop();
        state.input_monitor.set_agent_busy(false);
        if let Ok(cancels) = state.active_cancels.lock() {
            for handle in cancels.values() {
                handle.cancel();
            }
        }
        update_cursor_overlay_window_rich(
            &app,
            520.0,
            240.0,
            "error",
            "已触发紧急停止",
            false,
            "error",
            "",
            Some("kill-switch"),
            None,
        );
    } else {
        state.computer_use.reset_emergency_stop();
    }
}

#[tauri::command]
async fn test_dual_cursor(
    app: AppHandle,
    state: State<'_, AppState>,
    x: f64,
    y: f64,
    label: String,
    visible: bool,
) -> Result<(), String> {
    animate_cursor_overlay_rich(
        &app,
        &state.last_cursor_pos,
        x,
        y,
        "left_click",
        &label,
        visible,
        "working",
        "dry_run",
        Some("dry-run"),
        Some(18),
    )
    .await;
    if visible {
        let app_hide = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(1600)).await;
            update_cursor_overlay_window(&app_hide, 0.0, 0.0, "idle", "", false);
        });
    }
    Ok(())
}

#[derive(Debug, Clone, serde::Serialize)]
struct ExportReport {
    path: String,
    format: String,
    size_bytes: u64,
}

fn escape_html_doc(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

fn truncate_export_text(s: &str, max_chars: usize) -> String {
    let char_count = s.chars().count();
    if char_count <= max_chars {
        s.to_string()
    } else {
        let prefix: String = s.chars().take(max_chars).collect();
        format!("{prefix}\n...（已截断，完整内容共 {char_count} 字符，如需原始无损数据请导出 JSON）")
    }
}

fn friendly_export_tool_name(name: &str) -> &str {
    match name {
        "artifact_upsert" => "生成/更新 Artifact",
        "workspace_write_file" => "写入工作区文件",
        "workspace_edit_file" => "编辑工作区文件",
        "workspace_read_file" => "读取工作区文件",
        "workspace_list_files" => "浏览工作区目录",
        "workspace_delete_file" => "删除工作区文件",
        "workspace_run_command" | "shell_exec" => "执行终端命令",
        "update_checklist" => "更新任务清单",
        "office_ppt_upsert_slide" => "绘制/更新 PPT 页面",
        "office_ppt_inspect_slide" => "PPT 页面质检",
        "office_create_docx" => "生成 Word 文档",
        "office_create_xlsx" => "生成 Excel 表格",
        "web_search" => "联网搜索",
        "browser_open" => "打开网页",
        "browser_interact" => "操作浏览器",
        "memory_save" => "保存长期记忆",
        "computer_use" => "桌面自动化操控",
        "design_critique_artifact" => "Design Jury 评审",
        other => other,
    }
}

fn build_session_markdown(title: &str, messages: &[cr_core::Message]) -> String {
    let mut out = format!("# {title}\n\n");
    for msg in messages {
        let has_non_tool_result = msg.blocks.iter().any(|b| {
            !matches!(b, cr_core::ContentBlock::ToolResult { .. })
        });
        let has_tool_result = msg
            .blocks
            .iter()
            .any(|b| matches!(b, cr_core::ContentBlock::ToolResult { .. }));

        let mut sections: Vec<String> = Vec::new();
        for block in &msg.blocks {
            match block {
                cr_core::ContentBlock::Text { text } if !text.trim().is_empty() => {
                    sections.push(text.clone());
                }
                cr_core::ContentBlock::Thinking { thinking, .. }
                    if !thinking.trim().is_empty() =>
                {
                    let count = thinking.chars().count();
                    let clipped = truncate_export_text(thinking.trim(), 4000);
                    sections.push(format!(
                        "<details>\n<summary>思考过程（{count} 字）</summary>\n\n{clipped}\n\n</details>"
                    ));
                }
                cr_core::ContentBlock::ToolUse { name, input, .. } => {
                    let label = friendly_export_tool_name(name);
                    let pretty = serde_json::to_string_pretty(input)
                        .unwrap_or_else(|_| input.to_string());
                    let clipped = truncate_export_text(&pretty, 2400);
                    sections.push(format!(
                        "<details>\n<summary>调用工具：{label} (<code>{name}</code>)</summary>\n\n```json\n{clipped}\n```\n\n</details>"
                    ));
                }
                cr_core::ContentBlock::ToolResult {
                    name,
                    content,
                    is_error,
                    image_base64,
                    ..
                } => {
                    let tool_name = if name.is_empty() { "tool" } else { name.as_str() };
                    let label = friendly_export_tool_name(tool_name);
                    let status = if *is_error { "失败" } else { "成功" };
                    let mut body = truncate_export_text(content.trim(), 3000);
                    if image_base64.is_some() {
                        if !body.is_empty() {
                            body.push_str("\n\n");
                        }
                        body.push_str("[包含工具截图附件]");
                    }
                    sections.push(format!(
                        "<details>\n<summary>工具返回：{label}（{status}）</summary>\n\n```text\n{body}\n```\n\n</details>"
                    ));
                }
                cr_core::ContentBlock::Image { media_type, .. } => {
                    sections.push(format!("*[图片附件：{media_type}]*"));
                }
                _ => {}
            }
        }
        if sections.is_empty() {
            continue;
        }
        let role_label = if msg.role == cr_core::Role::User && has_tool_result && !has_non_tool_result
        {
            "工具执行结果"
        } else {
            match msg.role {
                cr_core::Role::User => "用户",
                cr_core::Role::Assistant => "助手",
                cr_core::Role::System => "系统",
            }
        };
        let meta = match (&msg.model, &msg.usage) {
            (Some(model), Some(u)) => format!(
                "\n\n> `{model}` · 输入 {} / 输出 {}{}",
                u.input_tokens,
                u.output_tokens,
                if u.cache_read_tokens > 0 && u.input_tokens > 0 {
                    format!(
                        " · KV缓存 {}%",
                        ((u.cache_read_tokens as f64 / u.input_tokens as f64) * 100.0).round()
                            as u64
                    )
                } else {
                    String::new()
                }
            ),
            _ => String::new(),
        };
        out.push_str(&format!(
            "### {role_label}\n\n{}{meta}\n\n---\n\n",
            sections.join("\n\n")
        ));
    }
    out
}

fn build_session_html(title: &str, messages: &[cr_core::Message]) -> String {
    let mut body = String::new();
    for msg in messages {
        let has_non_tool_result = msg
            .blocks
            .iter()
            .any(|b| !matches!(b, cr_core::ContentBlock::ToolResult { .. }));
        let has_tool_result = msg
            .blocks
            .iter()
            .any(|b| matches!(b, cr_core::ContentBlock::ToolResult { .. }));

        let mut fragments = Vec::new();
        for block in &msg.blocks {
            match block {
                cr_core::ContentBlock::Text { text } if !text.trim().is_empty() => {
                    fragments.push(format!(
                        r#"<div class="content">{}</div>"#,
                        escape_html_doc(text)
                    ));
                }
                cr_core::ContentBlock::Thinking { thinking, .. }
                    if !thinking.trim().is_empty() =>
                {
                    let count = thinking.chars().count();
                    let clipped = truncate_export_text(thinking.trim(), 4000);
                    fragments.push(format!(
                        r#"<details class="block thinking"><summary>思考过程（{count} 字）</summary><pre>{}</pre></details>"#,
                        escape_html_doc(&clipped)
                    ));
                }
                cr_core::ContentBlock::ToolUse { name, input, .. } => {
                    let label = friendly_export_tool_name(name);
                    let pretty = serde_json::to_string_pretty(input)
                        .unwrap_or_else(|_| input.to_string());
                    let clipped = truncate_export_text(&pretty, 2400);
                    fragments.push(format!(
                        r#"<details class="block tool-use" open><summary>调用工具：{} <code>{}</code></summary><pre>{}</pre></details>"#,
                        escape_html_doc(label),
                        escape_html_doc(name),
                        escape_html_doc(&clipped)
                    ));
                }
                cr_core::ContentBlock::ToolResult {
                    name,
                    content,
                    is_error,
                    image_base64,
                    ..
                } => {
                    let tool_name = if name.is_empty() { "tool" } else { name.as_str() };
                    let label = friendly_export_tool_name(tool_name);
                    let status_cls = if *is_error { "err" } else { "ok" };
                    let status_txt = if *is_error { "失败" } else { "成功" };
                    let mut text_body = truncate_export_text(content.trim(), 3000);
                    if image_base64.is_some() {
                        if !text_body.is_empty() {
                            text_body.push_str("\n\n");
                        }
                        text_body.push_str("[包含工具截图附件]");
                    }
                    fragments.push(format!(
                        r#"<details class="block tool-result {status_cls}"><summary>工具返回：{} <span class="badge {status_cls}">{status_txt}</span></summary><pre>{}</pre></details>"#,
                        escape_html_doc(label),
                        escape_html_doc(&text_body)
                    ));
                }
                cr_core::ContentBlock::Image { media_type, .. } => {
                    fragments.push(format!(
                        r#"<div class="attachment">[图片附件：{}]</div>"#,
                        escape_html_doc(media_type)
                    ));
                }
                _ => {}
            }
        }
        if fragments.is_empty() {
            continue;
        }
        let (cls, role_label) =
            if msg.role == cr_core::Role::User && has_tool_result && !has_non_tool_result {
                ("tool-step", "工具执行结果")
            } else {
                match msg.role {
                    cr_core::Role::User => ("user", "用户"),
                    cr_core::Role::Assistant => ("assistant", "助手"),
                    cr_core::Role::System => ("system", "系统"),
                }
            };
        let meta_html = match (&msg.model, &msg.usage) {
            (Some(model), Some(u)) => format!(
                r#"<div class="meta">{} · 输入 {} / 输出 {}</div>"#,
                escape_html_doc(model),
                u.input_tokens,
                u.output_tokens
            ),
            _ => String::new(),
        };
        body.push_str(&format!(
            r#"<article class="msg {cls}"><div class="role">{role_label}</div>{}{meta_html}</article>"#,
            fragments.join("\n")
        ));
    }

    format!(
        r##"<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>{title}</title>
<style>
  body {{
    max-width: 860px;
    margin: 32px auto;
    padding: 0 24px 48px;
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", sans-serif;
    font-size: 13.5px;
    line-height: 1.68;
    color: #1A1A18;
    background: #FFFFFF;
  }}
  h1 {{ font-size: 22px; margin-bottom: 24px; border-bottom: 1px solid #EAE9E5; padding-bottom: 12px; }}
  .msg {{ margin-bottom: 14px; padding: 14px 16px; border-radius: 12px; border: 1px solid #EAE9E5; }}
  .msg.user {{ background: #F5F4F0; }}
  .msg.assistant {{ background: #FFFFFF; }}
  .msg.tool-step {{ background: #FAF9F6; border-style: dashed; }}
  .role {{ font-size: 11px; font-weight: 600; color: #8C8B85; margin-bottom: 6px; letter-spacing: 0.04em; }}
  .content {{ white-space: pre-wrap; word-break: break-word; margin-bottom: 8px; }}
  .content:last-child {{ margin-bottom: 0; }}
  .block {{ margin: 8px 0; border-radius: 8px; border: 1px solid #EAE9E5; background: #FBFBF9; padding: 8px 10px; }}
  .block summary {{ cursor: pointer; font-size: 12px; font-weight: 500; color: #5C5B57; }}
  .block code {{ font-family: "SF Mono", ui-monospace, Menlo, monospace; font-size: 11px; background: #EFEFEC; padding: 1px 4px; border-radius: 4px; }}
  .block pre {{ margin: 8px 0 0; font-family: "SF Mono", ui-monospace, Menlo, monospace; font-size: 11.5px; line-height: 1.5; white-space: pre-wrap; word-break: break-word; color: #2D2D2A; background: #FFFFFF; border: 1px solid #EFEFEC; border-radius: 6px; padding: 8px 10px; }}
  .block.thinking summary {{ color: #8C8B85; }}
  .badge {{ display: inline-block; margin-left: 6px; padding: 1px 6px; border-radius: 999px; font-size: 10.5px; }}
  .badge.ok {{ background: #DCFCE7; color: #166534; }}
  .badge.err {{ background: #FEE2E2; color: #991B1B; }}
  .attachment {{ font-size: 12px; color: #8C8B85; font-style: italic; }}
  .meta {{ margin-top: 8px; font-size: 11px; color: #8C8B85; }}
  @page {{ margin: 16mm; }}
  @media print {{ body {{ margin: 0; padding: 0; -webkit-print-color-adjust: exact; print-color-adjust: exact; }} }}
</style>
</head>
<body>
  <h1>{title}</h1>
  {body}
</body>
</html>"##,
        title = escape_html_doc(title),
    )
}

#[derive(Debug, Clone, Deserialize)]
struct DesignExportFile {
    filename: String,
    data_base64: String,
}

#[derive(Debug, Clone, Serialize)]
struct DesignBatchExportReport {
    dir_path: String,
    exported_files: Vec<String>,
    total_bytes: u64,
}

fn decode_data_or_base64(raw: &str) -> Result<Vec<u8>, String> {
    use base64::Engine as _;
    let stripped = raw
        .trim()
        .split_once(";base64,")
        .map(|(_, b64)| b64)
        .unwrap_or(raw.trim());
    base64::engine::general_purpose::STANDARD
        .decode(stripped)
        .map_err(|e| format!("Base64 解码失败: {e}"))
}

fn guess_image_mime(bytes: &[u8], hint: &str) -> &'static str {
    if bytes.starts_with(&[0x89, b'P', b'N', b'G']) {
        return "image/png";
    }
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return "image/jpeg";
    }
    if bytes.starts_with(b"GIF8") {
        return "image/gif";
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return "image/webp";
    }
    let lower = hint.to_lowercase();
    if lower.ends_with(".svg") || bytes.starts_with(b"<svg") || bytes.starts_with(b"<?xml") {
        return "image/svg+xml";
    }
    if lower.ends_with(".jpg") || lower.ends_with(".jpeg") {
        return "image/jpeg";
    }
    if lower.ends_with(".webp") {
        return "image/webp";
    }
    "image/png"
}

#[tauri::command]
fn export_binary_file(output_path: String, data_base64: String) -> Result<ExportReport, String> {
    let bytes = decode_data_or_base64(&data_base64)?;
    let path = PathBuf::from(&output_path);
    if let Some(parent) = path.parent()
        && !parent.as_os_str().is_empty()
    {
        std::fs::create_dir_all(parent).map_err(err_str)?;
    }
    std::fs::write(&path, &bytes).map_err(err_str)?;
    let size_bytes = bytes.len() as u64;
    let format = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("png")
        .to_string();
    Ok(ExportReport {
        path: output_path,
        format,
        size_bytes,
    })
}

#[tauri::command]
fn export_design_png_batch(
    dir_path: String,
    files: Vec<DesignExportFile>,
) -> Result<DesignBatchExportReport, String> {
    if files.is_empty() {
        return Err("没有可导出的画板图片".into());
    }
    let dir = PathBuf::from(&dir_path);
    std::fs::create_dir_all(&dir).map_err(err_str)?;
    let mut exported_files = Vec::with_capacity(files.len());
    let mut total_bytes = 0u64;
    for file in files {
        let safe_name = PathBuf::from(&file.filename)
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("artboard.png")
            .to_string();
        let bytes = decode_data_or_base64(&file.data_base64)?;
        let out_path = dir.join(&safe_name);
        std::fs::write(&out_path, &bytes).map_err(err_str)?;
        total_bytes += bytes.len() as u64;
        exported_files.push(out_path.to_string_lossy().to_string());
    }
    Ok(DesignBatchExportReport {
        dir_path,
        exported_files,
        total_bytes,
    })
}

#[tauri::command]
async fn fetch_image_as_data_url(url_or_path: String) -> Result<String, String> {
    use base64::Engine as _;
    let trimmed = url_or_path.trim();
    if trimmed.is_empty() {
        return Err("空的图片地址".into());
    }
    if trimmed.starts_with("data:image/") {
        return Ok(trimmed.to_string());
    }

    const MAX_BYTES: usize = 15 * 1024 * 1024;

    if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(15))
            .user_agent("Orrery-Design/0.2")
            .build()
            .map_err(err_str)?;
        let resp = client.get(trimmed).send().await.map_err(err_str)?;
        if !resp.status().is_success() {
            return Err(format!("下载图片失败: HTTP {}", resp.status()));
        }
        let header_ct = resp
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .map(|s| s.split(';').next().unwrap_or("").trim().to_string());
        let bytes = resp.bytes().await.map_err(err_str)?;
        if bytes.len() > MAX_BYTES {
            return Err("图片体积超过 15 MB 上限".into());
        }
        let mime = header_ct
            .filter(|ct| ct.starts_with("image/"))
            .unwrap_or_else(|| guess_image_mime(&bytes, trimmed).to_string());
        let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
        return Ok(format!("data:{mime};base64,{b64}"));
    }

    let path_str = trimmed.strip_prefix("file://").unwrap_or(trimmed);
    let path = PathBuf::from(path_str);
    let bytes = std::fs::read(&path).map_err(err_str)?;
    if bytes.len() > MAX_BYTES {
        return Err("本地图片体积超过 15 MB 上限".into());
    }
    let mime = guess_image_mime(&bytes, path_str);
    let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Ok(format!("data:{mime};base64,{b64}"))
}

#[tauri::command]
fn export_text_file(output_path: String, content: String) -> Result<ExportReport, String> {
    let path = PathBuf::from(&output_path);
    if let Some(parent) = path.parent()
        && !parent.as_os_str().is_empty()
    {
        std::fs::create_dir_all(parent).map_err(err_str)?;
    }
    std::fs::write(&path, content.as_bytes()).map_err(err_str)?;
    let size_bytes = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
    let format = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("txt")
        .to_string();
    Ok(ExportReport {
        path: output_path,
        format,
        size_bytes,
    })
}

#[tauri::command]
async fn export_presentation_file(
    model_json: String,
    format: String,
    output_path: String,
) -> Result<ExportReport, String> {
    let deck: PresentationModel =
        serde_json::from_str(&model_json).map_err(|e| format!("解析 PPT 数据失败: {e}"))?;
    let fmt = PresentationExportFormat::parse(&format).map_err(err_str)?;
    let out_clone = output_path.clone();
    let size_bytes = tauri::async_runtime::spawn_blocking(move || {
        export_presentation(&deck, fmt, &out_clone)
    })
    .await
    .map_err(|e| format!("导出任务失败: {e}"))?
    .map_err(err_str)?;

    Ok(ExportReport {
        path: output_path,
        format: fmt.extension().to_string(),
        size_bytes,
    })
}

fn export_office_document_core(
    kind: &str,
    model_json: &str,
    output_path: &str,
) -> cr_core::Result<u64> {
    let p = PathBuf::from(output_path);
    if let Some(parent) = p.parent()
        && !parent.as_os_str().is_empty()
    {
        std::fs::create_dir_all(parent)?;
    }
    match kind.trim().to_ascii_lowercase().as_str() {
        "docx" => {
            let model: DocxModel = serde_json::from_str(model_json)
                .map_err(|e| cr_core::CoreError::Tool(format!("Word 数据解析失败: {e}")))?;
            write_docx(&p, &model)?;
        }
        "docx_pdf" | "docx_html" | "docx_md" | "docx_markdown" => {
            let model: DocxModel = serde_json::from_str(model_json)
                .map_err(|e| cr_core::CoreError::Tool(format!("Word 数据解析失败: {e}")))?;
            let fmt = match kind.trim().to_ascii_lowercase().as_str() {
                "docx_pdf" => DocxExportFormat::Pdf,
                "docx_html" => DocxExportFormat::Html,
                _ => DocxExportFormat::Markdown,
            };
            return export_docx(&model, fmt, &p);
        }
        "xlsx" => {
            let model: WorkbookModel = serde_json::from_str(model_json)
                .map_err(|e| cr_core::CoreError::Tool(format!("Excel 数据解析失败: {e}")))?;
            write_xlsx(&p, &model)?;
        }
        "pptx" => {
            let model: PresentationModel = serde_json::from_str(model_json)
                .map_err(|e| cr_core::CoreError::Tool(format!("PPT 数据解析失败: {e}")))?;
            export_presentation_pptx(&p, &model)?;
        }
        other => {
            return Err(cr_core::CoreError::Tool(format!(
                "不支持的 Office 导出类型: {other}"
            )));
        }
    }
    Ok(std::fs::metadata(&p).map(|m| m.len()).unwrap_or(0))
}

#[tauri::command]
async fn export_office_document(
    kind: String,
    model_json: String,
    output_path: String,
) -> Result<ExportReport, String> {
    let out_clone = output_path.clone();
    let kind_clean = kind.trim().to_ascii_lowercase();
    let fmt_out = kind_clean.clone();
    let size_bytes = tauri::async_runtime::spawn_blocking(move || {
        export_office_document_core(&kind_clean, &model_json, &out_clone)
    })
    .await
    .map_err(|e| format!("导出任务失败: {e}"))?
    .map_err(err_str)?;

    Ok(ExportReport {
        path: output_path,
        format: fmt_out,
        size_bytes,
    })
}

fn export_session_file_core(
    session: &Session,
    messages: &[cr_core::Message],
    format: &str,
    output_path: &str,
) -> cr_core::Result<u64> {
    let fmt = format.trim().to_ascii_lowercase();
    let title = if session.title.trim().is_empty() {
        "对话记录".to_string()
    } else {
        session.title.clone()
    };
    let p = PathBuf::from(output_path);
    if let Some(parent) = p.parent()
        && !parent.as_os_str().is_empty()
    {
        std::fs::create_dir_all(parent)?;
    }
    match fmt.as_str() {
        "md" | "markdown" => {
            std::fs::write(&p, build_session_markdown(&title, messages))?;
        }
        "html" | "htm" => {
            std::fs::write(&p, build_session_html(&title, messages))?;
        }
        "pdf" => {
            let html = build_session_html(&title, messages);
            render_html_to_pdf(&html, &p)?;
        }
        "json" => {
            let payload = serde_json::json!({
                "session": session,
                "messages": messages,
            });
            std::fs::write(&p, serde_json::to_string_pretty(&payload)?)?;
        }
        other => {
            return Err(cr_core::CoreError::Tool(format!(
                "不支持的会话导出格式: {other}"
            )));
        }
    }
    Ok(std::fs::metadata(&p).map(|m| m.len()).unwrap_or(0))
}

#[tauri::command]
async fn export_session_file(
    state: State<'_, AppState>,
    session_id: String,
    format: String,
    output_path: String,
) -> Result<ExportReport, String> {
    let session = state
        .storage
        .get_session(&session_id)
        .map_err(err_str)?
        .ok_or_else(|| "会话不存在".to_string())?;
    let messages = state.storage.list_messages(&session_id).map_err(err_str)?;
    let fmt = format.trim().to_ascii_lowercase();

    let out_clone = output_path.clone();
    let fmt_clone = fmt.clone();
    let size_bytes = tauri::async_runtime::spawn_blocking(move || {
        export_session_file_core(&session, &messages, &fmt_clone, &out_clone)
    })
    .await
    .map_err(|e| format!("会话导出失败: {e}"))?
    .map_err(err_str)?;

    Ok(ExportReport {
        path: output_path,
        format: fmt,
        size_bytes,
    })
}

#[tauri::command]
fn reveal_in_finder(path: String) -> Result<(), String> {
    let p = PathBuf::from(&path);
    if !p.exists() {
        return Err(format!("文件不存在: {path}"));
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .args(["-R", &path])
            .spawn()
            .map_err(err_str)?;
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = p;
    }
    Ok(())
}

// ---- Desktop Pet Companion ----

fn pet_window_logical_size(mode: &str) -> (f64, f64) {
    match mode {
        "compact" => (240.0, 240.0),
        "bubble" => (316.0, 360.0),
        "popover" => (350.0, 520.0),
        "chat" => (380.0, 540.0),
        "expanded" => (440.0, 640.0),
        _ => (240.0, 240.0),
    }
}

/// Computes the new physical `(x, y, width, height)` for `"pet-companion"`,
/// keeping its bottom-center anchor pinned while clamping inside monitor bounds
/// (with a top margin below the macOS menu bar so expanded headers never clip).
#[allow(clippy::too_many_arguments)]
fn compute_pet_window_rect(
    cur_x: i32,
    cur_y: i32,
    cur_w: u32,
    cur_h: u32,
    logical_w: f64,
    logical_h: f64,
    scale: f64,
    monitor_bounds: Option<(i32, i32, u32, u32)>,
) -> (i32, i32, u32, u32) {
    let scale = scale.max(1.0);
    let new_pw = (logical_w * scale).round().max(1.0) as i32;
    let new_ph = (logical_h * scale).round().max(1.0) as i32;

    let bottom_y = cur_y + cur_h as i32;
    let center_x = cur_x + (cur_w as i32) / 2;

    let mut new_x = center_x - new_pw / 2;
    let mut new_y = bottom_y - new_ph;

    if let Some((mon_x, mon_y, mon_w, mon_h)) = monitor_bounds {
        let top_margin = (28.0 * scale).round() as i32;
        let min_x = mon_x;
        let max_x = (mon_x + mon_w as i32 - new_pw).max(min_x);
        let min_y = mon_y + top_margin;
        let max_y = (mon_y + mon_h as i32 - new_ph).max(min_y);
        new_x = new_x.clamp(min_x, max_x);
        new_y = new_y.clamp(min_y, max_y);
    }

    (new_x, new_y, new_pw as u32, new_ph as u32)
}

fn ensure_pet_window(app: &AppHandle, show: bool) -> Result<(), String> {
    if let Some(existing) = app.get_webview_window("pet-companion") {
        if show {
            let _ = existing.unminimize();
            existing.show().map_err(err_str)?;
        } else {
            existing.hide().map_err(err_str)?;
        }
        return Ok(());
    }

    if !show {
        return Ok(());
    }

    let (win_w, win_h) = pet_window_logical_size("compact");
    let (pos_x, pos_y) = app
        .primary_monitor()
        .ok()
        .flatten()
        .map(|monitor| {
            let scale = monitor.scale_factor().max(1.0);
            let origin = monitor.position();
            let size = monitor.size();
            let origin_x = origin.x as f64 / scale;
            let origin_y = origin.y as f64 / scale;
            let width = size.width as f64 / scale;
            let height = size.height as f64 / scale;
            let x = (origin_x + width - win_w - 28.0).max(origin_x + 16.0);
            let y = (origin_y + height - win_h - 64.0).max(origin_y + 16.0);
            (x, y)
        })
        .unwrap_or((980.0, 480.0));

    let mut builder = tauri::WebviewWindowBuilder::new(
        app,
        "pet-companion",
        WebviewUrl::App("index.html?pet_window=1".into()),
    )
    .title("Orrery Pet")
    .inner_size(win_w, win_h)
    .position(pos_x, pos_y)
    .transparent(true)
    .decorations(false)
    .shadow(false)
    .always_on_top(true)
    .resizable(false)
    .skip_taskbar(true);

    #[cfg(target_os = "macos")]
    {
        builder = builder.visible_on_all_workspaces(true);
    }

    builder.build().map_err(err_str)?;
    Ok(())
}

fn pet_personal_session_title(name: &str) -> String {
    format!("✨ {name} · 私人伴侣")
}

fn pick_pet_session_provider_and_model(settings: &AppSettings) -> (ProviderKind, String) {
    let catalog = build_model_catalog_from_settings(settings);
    let default_model = settings.default_model.trim();
    if catalog.is_empty() {
        let model = if !default_model.is_empty() {
            default_model.to_string()
        } else {
            resolve_probe_model(settings, settings.default_provider, None)
        };
        return (settings.default_provider, model);
    }

    if let Some(exact) = catalog
        .iter()
        .find(|m| m.provider == settings.default_provider && m.id == default_model)
    {
        return (exact.provider, exact.id.clone());
    }

    if let Some(first_for_default) = catalog
        .iter()
        .find(|m| m.provider == settings.default_provider)
    {
        return (first_for_default.provider, first_for_default.id.clone());
    }

    // Prefer the first actually configured provider/model (e.g., OpenAI qwen4-max)
    let first = &catalog[0];
    (first.provider, first.id.clone())
}

fn ensure_pet_personal_session(storage: &Storage, pet: &mut PetState) -> cr_core::Result<Session> {
    let stale_sid = pet
        .personal_session_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);

    if let Some(ref sid) = stale_sid
        && let Some(mut sess) = storage.get_session(sid)?
    {
        if sess.workspace_dir.as_deref().map(str::trim).unwrap_or("").is_empty() {
            let ws = default_companion_workspace_dir();
            let _ = std::fs::create_dir_all(&ws);
            let ws_str = ws.to_string_lossy().to_string();
            let _ = storage.update_session_meta(
                &sess.id,
                None,
                None,
                None,
                None,
                Some(Some(ws_str.as_str())),
                None,
            );
            sess.workspace_dir = Some(ws_str);
        }
        return Ok(sess);
    }

    let settings = storage.load_settings()?;
    let (provider, model) = pick_pet_session_provider_and_model(&settings);
    let companion_ws = settings
        .default_workspace
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| {
            let ws = default_companion_workspace_dir();
            let _ = std::fs::create_dir_all(&ws);
            ws.to_string_lossy().to_string()
        });
    let mut session = Session::new(
        pet_personal_session_title(&pet.name),
        SessionMode::Chat,
        provider,
        model,
        Some(companion_ws),
    );
    session.pinned = true;
    storage.create_session(&session)?;

    let new_sid = session.id.clone();
    let persisted_sid = storage.update_pet_state(|latest| {
        let latest_sid = latest
            .personal_session_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());
        if latest_sid.is_none() || latest_sid == stale_sid.as_deref() {
            latest.personal_session_id = Some(new_sid.clone());
            Ok(new_sid.clone())
        } else {
            Ok(latest_sid.unwrap_or(&new_sid).to_string())
        }
    })?;
    pet.personal_session_id = Some(persisted_sid.clone());
    if persisted_sid != session.id
        && let Some(existing_sess) = storage.get_session(&persisted_sid)?
    {
        return Ok(existing_sess);
    }
    Ok(session)
}

fn ensure_pet_personal_session_atomic(storage: &Storage) -> cr_core::Result<(Session, PetState)> {
    let mut pet = storage.load_pet_state()?;
    let session = ensure_pet_personal_session(storage, &mut pet)?;
    Ok((session, pet))
}

#[tauri::command]
async fn get_pet_state(state: State<'_, AppState>) -> Result<PetState, String> {
    let storage = state.storage.clone();
    tauri::async_runtime::spawn_blocking(move || {
        storage
            .update_pet_state(|pet| {
                pet.apply_time_decay(chrono::Utc::now());
                pet.sync_level_and_unlocks();
                Ok(pet.clone())
            })
            .map_err(err_str)
    })
    .await
    .map_err(err_str)?
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
async fn interact_pet(
    app: AppHandle,
    state: State<'_, AppState>,
    action: String,
    name: Option<String>,
    species: Option<String>,
    personality: Option<String>,
    custom_persona_prompt: Option<String>,
    skin: Option<String>,
    accessory: Option<String>,
    custom_avatar_id: Option<String>,
) -> Result<PetState, String> {
    let storage = state.storage.clone();
    let (pet, updated_title_event) = tauri::async_runtime::spawn_blocking(move || {
        let (pet, old_name) = storage
            .update_pet_state(|pet| {
                let old_name = pet.name.clone();
                pet.interact(
                    &action,
                    name.as_deref(),
                    species.as_deref(),
                    personality.as_deref(),
                    custom_persona_prompt.as_deref(),
                    skin.as_deref(),
                    accessory.as_deref(),
                    chrono::Utc::now(),
                )?;
                if action == "customize"
                    && let Some(raw_avatar_id) = custom_avatar_id.as_deref()
                {
                    let trimmed = raw_avatar_id.trim();
                    pet.custom_avatar_id = if trimmed.is_empty() {
                        None
                    } else {
                        Some(trimmed.to_string())
                    };
                }
                Ok((pet.clone(), old_name))
            })
            .map_err(err_str)?;

        let title_update = if action == "customize" && pet.name != old_name {
            if let Some(ref sid) = pet.personal_session_id {
                let new_title = pet_personal_session_title(&pet.name);
                if storage
                    .update_session_meta(sid, Some(&new_title), None, None, None, None, None)
                    .is_ok()
                {
                    Some((sid.clone(), new_title))
                } else {
                    None
                }
            } else {
                None
            }
        } else {
            None
        };

        Ok::<(PetState, Option<(String, String)>), String>((pet, title_update))
    })
    .await
    .map_err(err_str)??;

    if let Some((sid, title)) = updated_title_event {
        let _ = app.emit(
            "agent-event",
            &cr_core::AgentEvent::SessionTitleUpdated {
                session_id: sid,
                title,
            },
        );
    }
    let _ = app.emit("pet-state-updated", &pet);
    Ok(pet)
}

// ---- Pluggable Companion Avatar Packs (VRM / GLB / 2D Sprite) ----

const AVATARS_MOUNT_ID: &str = "orrery-avatars";
const MAX_AVATAR_IMPORT_BYTES: u64 = 150 * 1024 * 1024;
const AVATAR_EMOTION_NAMES: &[&str] = &[
    "happy",
    "affectionate",
    "ecstatic",
    "sleepy",
    "pouty",
    "hungry",
    "focused",
    "excited",
    "lonely",
];

fn default_avatar_camera_zoom() -> f32 {
    1.0
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AvatarPackManifest {
    pub name: String,
    /// "vrm" | "glb" | "sprite"
    pub kind: String,
    /// Relative path inside the pack folder (e.g. "model.vrm", "model.glb", "idle.png")
    pub entry_file: String,
    /// Optional per-emotion sprite filenames (e.g. { "happy": "happy.png", "sleepy": "sleepy.png" })
    #[serde(default)]
    pub emotion_files: HashMap<String, String>,
    #[serde(default)]
    pub camera_offset_y: f32,
    #[serde(default = "default_avatar_camera_zoom")]
    pub camera_zoom: f32,
    #[serde(default)]
    pub author: String,
    #[serde(default)]
    pub license: String,
    /// Optional humanoid auto-rigging profile for static A-pose GLB figurines ("anime" | "chibi")
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rig_profile: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CustomAvatarDescriptor {
    pub id: String,
    pub name: String,
    /// "vrm" | "glb" | "sprite"
    pub kind: String,
    pub model_url: String,
    pub emotion_urls: HashMap<String, String>,
    pub camera_offset_y: f32,
    pub camera_zoom: f32,
    pub author: String,
    pub license: String,
    pub file_size_bytes: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rig_profile: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Preset3DAvatar {
    pub id: String,
    pub name: String,
    /// "female" | "male"
    pub gender: String,
    pub archetype: String,
    pub description: String,
    pub accent_color: String,
    pub size_mb: f32,
    pub download_url: String,
    pub file_name: String,
    pub author: String,
    pub license: String,
    pub installed: bool,
}

struct Preset3DAvatarSpec {
    id: &'static str,
    name: &'static str,
    gender: &'static str,
    archetype: &'static str,
    description: &'static str,
    accent_color: &'static str,
    size_mb: f32,
    download_url: &'static str,
    file_name: &'static str,
    author: &'static str,
    license: &'static str,
}

const PRESET_3D_AVATAR_SPECS: &[Preset3DAvatarSpec] = &[
    Preset3DAvatarSpec {
        id: "vroid-chinatsu",
        name: "千夏 · 紫发酷妹",
        gender: "female",
        archetype: "街头甜酷",
        description: "紫黑挑染发夹街头甜酷少女，表情灵动可爱",
        accent_color: "#A855F7",
        size_mb: 20.0,
        download_url: "https://raw.githubusercontent.com/pixiv/ChatVRM/main/public/AvatarSample_B.vrm",
        file_name: "AvatarSample_B.vrm",
        author: "Pixiv VRoid / ChatVRM",
        license: "CC0 1.0",
    },
    Preset3DAvatarSpec {
        id: "vroid-hoshiri",
        name: "星璃 · 温柔短发",
        gender: "female",
        archetype: "温柔治愈",
        description: "暖棕短发蝴蝶结针织衫系治愈少女，温柔贴心",
        accent_color: "#6366F1",
        size_mb: 14.4,
        download_url: "https://raw.githubusercontent.com/madjin/vrm-samples/master/vroid/stable/AvatarSample_A.vrm",
        file_name: "AvatarSample_A.vrm",
        author: "Pixiv VRoid",
        license: "CC0 1.0",
    },
    Preset3DAvatarSpec {
        id: "vroid-shino",
        name: "千駄谷筱 · 黑长直学姐",
        gender: "female",
        archetype: "知性学姐",
        description: "绀蓝长直发蓝领结学院系美少女，沉静知性",
        accent_color: "#10B981",
        size_mb: 14.4,
        download_url: "https://raw.githubusercontent.com/madjin/vrm-samples/master/vroid/beta/Sendagaya_Shino.vrm",
        file_name: "Sendagaya_Shino.vrm",
        author: "Pixiv VRoid",
        license: "CC0 1.0",
    },
    Preset3DAvatarSpec {
        id: "vroid-victoria",
        name: "维多利亚 · 金发公主",
        gender: "female",
        archetype: "优雅公主",
        description: "金发薄荷缎带优雅少女，精致灵动气质出众",
        accent_color: "#F472B6",
        size_mb: 14.8,
        download_url: "https://raw.githubusercontent.com/madjin/vrm-samples/master/vroid/beta/Victoria_Rubin.vrm",
        file_name: "Victoria_Rubin.vrm",
        author: "Pixiv VRoid",
        license: "CC0 1.0",
    },
    Preset3DAvatarSpec {
        id: "vroid-vita",
        name: "维塔 · 银发异瞳",
        gender: "female",
        archetype: "赛博机能",
        description: "银白短发异色瞳未来机能少女，飒爽灵动",
        accent_color: "#06B6D4",
        size_mb: 13.7,
        download_url: "https://raw.githubusercontent.com/madjin/vrm-samples/master/vroid/beta/Vita.vrm",
        file_name: "Vita.vrm",
        author: "Pixiv VRoid",
        license: "CC0 1.0",
    },
    Preset3DAvatarSpec {
        id: "vroid-vivi",
        name: "薇薇 · 甜美森系",
        gender: "female",
        archetype: "森系甜妹",
        description: "暖棕齐肩短发清澈青眸少女，软萌治愈",
        accent_color: "#F59E0B",
        size_mb: 17.3,
        download_url: "https://raw.githubusercontent.com/madjin/vrm-samples/master/vroid/beta/Vivi.vrm",
        file_name: "Vivi.vrm",
        author: "Pixiv VRoid",
        license: "CC0 1.0",
    },
    Preset3DAvatarSpec {
        id: "vroid-shibu",
        name: "千駄谷涩 · 学院少女",
        gender: "female",
        archetype: "元气学院",
        description: "利落绀蓝短发橙领结活力女生，明朗直率",
        accent_color: "#3B82F6",
        size_mb: 16.3,
        download_url: "https://raw.githubusercontent.com/madjin/vrm-samples/master/vroid/beta/Sendagaya_Shibu.vrm",
        file_name: "Sendagaya_Shibu.vrm",
        author: "Pixiv VRoid",
        license: "CC0 1.0",
    },
    Preset3DAvatarSpec {
        id: "vroid-darkness-shibu",
        name: "暗夜涩 · 哥特女王",
        gender: "female",
        archetype: "哥特御姐",
        description: "绯红短发暗黑蕾丝哥特系御姐，冷艳护短",
        accent_color: "#9F1239",
        size_mb: 19.5,
        download_url: "https://raw.githubusercontent.com/madjin/vrm-samples/master/vroid/beta/Darkness_Shibu.vrm",
        file_name: "Darkness_Shibu.vrm",
        author: "Pixiv VRoid",
        license: "CC0 1.0",
    },
    Preset3DAvatarSpec {
        id: "vroid-ren",
        name: "凛 · 潮酷男神",
        gender: "male",
        archetype: "高冷酷哥",
        description: "黑发绯眸街头机能风冷峻帅哥，松弛护短",
        accent_color: "#0EA5E9",
        size_mb: 12.5,
        download_url: "https://raw.githubusercontent.com/madjin/vrm-samples/master/vroid/stable/AvatarSample_C.vrm",
        file_name: "AvatarSample_C.vrm",
        author: "Pixiv VRoid",
        license: "CC0 1.0",
    },
    Preset3DAvatarSpec {
        id: "vroid-fumiriya",
        name: "樱田芙米 · 学院学长",
        gender: "male",
        archetype: "阳光学长",
        description: "暖棕短发橙领带清爽日系学长，温润可靠",
        accent_color: "#EC4899",
        size_mb: 18.4,
        download_url: "https://raw.githubusercontent.com/madjin/vrm-samples/master/vroid/beta/Sakurada_Fumiriya.vrm",
        file_name: "Sakurada_Fumiriya.vrm",
        author: "Pixiv VRoid",
        license: "CC0 1.0",
    },
];

pub fn preset_3d_avatar_catalog(avatars_dir: &Path) -> Vec<Preset3DAvatar> {
    PRESET_3D_AVATAR_SPECS
        .iter()
        .map(|spec| {
            let id = spec.id.to_string();
            let file_name = spec.file_name.to_string();
            let installed = avatars_dir.join(&id).join(&file_name).is_file();
            Preset3DAvatar {
                id,
                name: spec.name.to_string(),
                gender: spec.gender.to_string(),
                archetype: spec.archetype.to_string(),
                description: spec.description.to_string(),
                accent_color: spec.accent_color.to_string(),
                size_mb: spec.size_mb,
                download_url: spec.download_url.to_string(),
                file_name,
                author: spec.author.to_string(),
                license: spec.license.to_string(),
                installed,
            }
        })
        .collect()
}

fn classify_avatar_extension(path: &Path) -> Option<&'static str> {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .as_deref()
    {
        Some("vrm") => Some("vrm"),
        Some("glb" | "gltf") => Some("glb"),
        Some("png" | "webp" | "gif" | "jpg" | "jpeg" | "svg") => Some("sprite"),
        _ => None,
    }
}

fn is_supported_dropin_avatar_file(path: &Path) -> bool {
    matches!(
        path.extension()
            .and_then(|e| e.to_str())
            .map(|s| s.to_ascii_lowercase())
            .as_deref(),
        Some("vrm" | "glb" | "png" | "webp" | "gif" | "jpg" | "jpeg" | "svg")
    )
}

fn is_sprite_image_file(path: &Path) -> bool {
    classify_avatar_extension(path) == Some("sprite")
}

fn safe_rel_path_within(base_dir: &Path, raw_rel: &str) -> Option<PathBuf> {
    let trimmed = raw_rel.trim();
    if trimmed.is_empty()
        || trimmed.contains('\0')
        || trimmed.starts_with('/')
        || trimmed.starts_with('\\')
    {
        return None;
    }
    let rel = Path::new(trimmed);
    let mut has_normal = false;
    for comp in rel.components() {
        match comp {
            Component::Normal(_) => has_normal = true,
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => return None,
        }
    }
    if !has_normal {
        return None;
    }
    let candidate = base_dir.join(rel);
    let sym = std::fs::symlink_metadata(&candidate).ok()?;
    if sym.file_type().is_symlink() || !sym.is_file() {
        return None;
    }
    let canon_base = std::fs::canonicalize(base_dir).ok()?;
    let canon_target = std::fs::canonicalize(&candidate).ok()?;
    if !canon_target.starts_with(&canon_base) {
        return None;
    }
    Some(candidate)
}

fn folder_size_bytes(dir: &Path, depth: usize) -> u64 {
    if depth > 8 {
        return 0;
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return 0;
    };
    let mut total: u64 = 0;
    for entry in entries.flatten() {
        let name = entry.file_name();
        if name.to_string_lossy().starts_with('.') {
            continue;
        }
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if ft.is_symlink() {
            continue;
        }
        if ft.is_file() {
            total = total.saturating_add(entry.metadata().map(|m| m.len()).unwrap_or(0));
        } else if ft.is_dir() {
            total = total.saturating_add(folder_size_bytes(&entry.path(), depth + 1));
        }
    }
    total
}

fn scan_emotion_images_in_dir(dir: &Path, rel_prefix: &Path) -> HashMap<String, String> {
    let mut emotions = HashMap::new();
    let Ok(entries) = std::fs::read_dir(dir) else {
        return emotions;
    };
    let mut files: Vec<(String, PathBuf)> = Vec::new();
    for entry in entries.flatten() {
        let fname = entry.file_name().to_string_lossy().into_owned();
        if fname.starts_with('.') {
            continue;
        }
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if ft.is_symlink() || !ft.is_file() {
            continue;
        }
        files.push((fname, entry.path()));
    }
    files.sort_by_key(|a| a.0.to_ascii_lowercase());

    for (fname, path) in files {
        if !is_sprite_image_file(&path) {
            continue;
        }
        let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        let lower_stem = stem.to_ascii_lowercase();
        if AVATAR_EMOTION_NAMES.contains(&lower_stem.as_str()) {
            let rel = if rel_prefix.as_os_str().is_empty() {
                fname
            } else {
                format!("{}/{fname}", rel_prefix.to_string_lossy())
            };
            emotions.entry(lower_stem).or_insert(rel);
        }
    }
    emotions
}

fn detect_entry_in_dir(dir: &Path, rel_prefix: &Path) -> Option<(String, String)> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return None;
    };
    let mut files: Vec<(String, PathBuf)> = Vec::new();
    for entry in entries.flatten() {
        let fname = entry.file_name().to_string_lossy().into_owned();
        if fname.starts_with('.') {
            continue;
        }
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if ft.is_symlink() || !ft.is_file() {
            continue;
        }
        files.push((fname, entry.path()));
    }
    files.sort_by_key(|a| a.0.to_ascii_lowercase());

    let make_rel = |fname: &str| {
        if rel_prefix.as_os_str().is_empty() {
            fname.to_string()
        } else {
            format!("{}/{fname}", rel_prefix.to_string_lossy())
        }
    };

    if let Some((fname, _)) = files
        .iter()
        .find(|(_, p)| classify_avatar_extension(p) == Some("vrm"))
    {
        return Some(("vrm".to_string(), make_rel(fname)));
    }
    if let Some((fname, _)) = files
        .iter()
        .find(|(_, p)| classify_avatar_extension(p) == Some("glb"))
    {
        return Some(("glb".to_string(), make_rel(fname)));
    }
    if let Some((fname, _)) = files.iter().find(|(_, p)| {
        is_sprite_image_file(p)
            && p.file_stem()
                .and_then(|s| s.to_str())
                .is_some_and(|stem| {
                    let lower = stem.to_ascii_lowercase();
                    lower == "idle" || lower == "default"
                })
    }) {
        return Some(("sprite".to_string(), make_rel(fname)));
    }
    if let Some((fname, _)) = files.iter().find(|(_, p)| is_sprite_image_file(p)) {
        return Some(("sprite".to_string(), make_rel(fname)));
    }
    None
}

fn auto_detect_folder_pack(folder: &Path) -> Option<(String, String, HashMap<String, String>)> {
    if let Some((kind, entry_rel)) = detect_entry_in_dir(folder, Path::new("")) {
        let emotions = scan_emotion_images_in_dir(folder, Path::new(""));
        return Some((kind, entry_rel, emotions));
    }
    // Fall back to one level of non-hidden subdirectories for nested exports
    let Ok(entries) = std::fs::read_dir(folder) else {
        return None;
    };
    let mut subdirs: Vec<(String, PathBuf)> = Vec::new();
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') {
            continue;
        }
        if let Ok(ft) = entry.file_type()
            && !ft.is_symlink()
            && ft.is_dir()
        {
            subdirs.push((name, entry.path()));
        }
    }
    subdirs.sort_by_key(|a| a.0.to_ascii_lowercase());
    for (sub_name, sub_path) in subdirs {
        let prefix = PathBuf::from(&sub_name);
        if let Some((kind, entry_rel)) = detect_entry_in_dir(&sub_path, &prefix) {
            let emotions = scan_emotion_images_in_dir(&sub_path, &prefix);
            return Some((kind, entry_rel, emotions));
        }
    }
    None
}

fn build_folder_avatar_descriptor(
    folder: &Path,
    slug: &str,
    base_url: &str,
) -> Option<CustomAvatarDescriptor> {
    let base = base_url.trim_end_matches('/');
    let manifest_path = folder.join("avatar.json");
    if let Ok(sym) = std::fs::symlink_metadata(&manifest_path)
        && !sym.file_type().is_symlink()
        && sym.is_file()
        && let Ok(raw) = std::fs::read_to_string(&manifest_path)
    {
        match serde_json::from_str::<AvatarPackManifest>(&raw) {
            Ok(manifest) => {
                if let Some(entry_abs) = safe_rel_path_within(folder, &manifest.entry_file) {
                    let kind_lower = manifest.kind.trim().to_ascii_lowercase();
                    let kind = match kind_lower.as_str() {
                        "vrm" | "glb" | "sprite" => kind_lower,
                        _ => classify_avatar_extension(&entry_abs)
                            .unwrap_or("sprite")
                            .to_string(),
                    };
                    let display_name = if manifest.name.trim().is_empty() {
                        slug.to_string()
                    } else {
                        manifest.name.trim().to_string()
                    };
                    let model_url = format!(
                        "{base}/{}",
                        encode_url_rel_path(&Path::new(slug).join(&manifest.entry_file))
                    );
                    let mut emotion_urls = HashMap::new();
                    for (emotion, rel_file) in &manifest.emotion_files {
                        if safe_rel_path_within(folder, rel_file).is_some() {
                            let url = format!(
                                "{base}/{}",
                                encode_url_rel_path(&Path::new(slug).join(rel_file))
                            );
                            emotion_urls.insert(emotion.trim().to_ascii_lowercase(), url);
                        }
                    }
                    let camera_offset_y = if manifest.camera_offset_y.is_finite() {
                        manifest.camera_offset_y
                    } else {
                        0.0
                    };
                    let camera_zoom = if manifest.camera_zoom.is_finite()
                        && manifest.camera_zoom > 0.0
                    {
                        manifest.camera_zoom
                    } else {
                        default_avatar_camera_zoom()
                    };
                    let rig_profile = manifest
                        .rig_profile
                        .as_deref()
                        .map(|s| s.trim().to_ascii_lowercase())
                        .filter(|s| s == "anime" || s == "chibi");
                    return Some(CustomAvatarDescriptor {
                        id: slug.to_string(),
                        name: display_name,
                        kind,
                        model_url,
                        emotion_urls,
                        camera_offset_y,
                        camera_zoom,
                        author: manifest.author.trim().to_string(),
                        license: manifest.license.trim().to_string(),
                        file_size_bytes: folder_size_bytes(folder, 0),
                        rig_profile,
                    });
                }
            }
            Err(err) => {
                tracing::warn!(
                    "failed to parse avatar manifest {}: {err}",
                    manifest_path.display()
                );
            }
        }
    }

    let (kind, entry_rel, emotion_files) = auto_detect_folder_pack(folder)?;
    let model_url = format!(
        "{base}/{}",
        encode_url_rel_path(&Path::new(slug).join(&entry_rel))
    );
    let mut emotion_urls = HashMap::new();
    for (emotion, rel_file) in emotion_files {
        let url = format!(
            "{base}/{}",
            encode_url_rel_path(&Path::new(slug).join(&rel_file))
        );
        emotion_urls.insert(emotion, url);
    }
    Some(CustomAvatarDescriptor {
        id: slug.to_string(),
        name: slug.to_string(),
        kind,
        model_url,
        emotion_urls,
        camera_offset_y: 0.0,
        camera_zoom: default_avatar_camera_zoom(),
        author: String::new(),
        license: String::new(),
        file_size_bytes: folder_size_bytes(folder, 0),
        rig_profile: None,
    })
}

pub(crate) fn seed_bundled_avatars_from(source_dir: &Path, avatars_dir: &Path) -> usize {
    if !source_dir.is_dir() {
        return 0;
    }
    if std::fs::create_dir_all(avatars_dir).is_err() {
        return 0;
    }
    let Ok(entries) = std::fs::read_dir(source_dir) else {
        return 0;
    };
    let mut seeded = 0usize;
    for entry in entries.flatten() {
        let fname = entry.file_name();
        let name_str = fname.to_string_lossy();
        if name_str.starts_with('.') {
            continue;
        }
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if !ft.is_dir() {
            continue;
        }
        let src_pack = entry.path();
        let dst_pack = avatars_dir.join(&fname);
        if std::fs::create_dir_all(&dst_pack).is_err() {
            continue;
        }
        let Ok(files) = std::fs::read_dir(&src_pack) else {
            continue;
        };
        let mut pack_copied = false;
        for file_entry in files.flatten() {
            let file_name = file_entry.file_name();
            if file_name.to_string_lossy().starts_with('.') {
                continue;
            }
            let Ok(file_ft) = file_entry.file_type() else {
                continue;
            };
            if !file_ft.is_file() {
                continue;
            }
            let dst_file = dst_pack.join(&file_name);
            if dst_file.is_file() {
                continue;
            }
            if std::fs::copy(file_entry.path(), &dst_file).is_ok() {
                pack_copied = true;
            }
        }
        if pack_copied {
            seeded += 1;
        }
    }
    seeded
}

fn seed_bundled_avatars(app: &tauri::AppHandle, avatars_dir: &Path) -> usize {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(res_dir) = app.path().resource_dir() {
        // Tauri 2 bundle places "resources/avatars/**/*" under resource_dir/resources/avatars,
        // while standalone macOS packaging copies directly to resource_dir/avatars.
        candidates.push(res_dir.join("resources").join("avatars"));
        candidates.push(res_dir.join("avatars"));
    }
    candidates.push(
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("resources")
            .join("avatars"),
    );

    for candidate in candidates {
        if candidate.is_dir() {
            let seeded = seed_bundled_avatars_from(&candidate, avatars_dir);
            if seeded > 0 {
                tracing::info!(
                    "seeded {seeded} bundled 3D avatar pack(s) from {}",
                    candidate.display()
                );
            }
            return seeded;
        }
    }
    0
}

pub(crate) fn discover_custom_avatars(
    avatars_dir: &Path,
    base_url: &str,
) -> Vec<CustomAvatarDescriptor> {
    let _ = std::fs::create_dir_all(avatars_dir);
    let base = base_url.trim_end_matches('/');
    let mut descriptors = Vec::new();
    let Ok(entries) = std::fs::read_dir(avatars_dir) else {
        return descriptors;
    };
    for entry in entries.flatten() {
        let file_name = entry.file_name().to_string_lossy().into_owned();
        if file_name.starts_with('.') {
            continue;
        }
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if ft.is_symlink() {
            continue;
        }
        let path = entry.path();
        if ft.is_dir() {
            if let Some(desc) = build_folder_avatar_descriptor(&path, &file_name, base) {
                descriptors.push(desc);
            }
        } else if ft.is_file() && is_supported_dropin_avatar_file(&path) {
            let Some(kind) = classify_avatar_extension(&path) else {
                continue;
            };
            let display_name = path
                .file_stem()
                .and_then(|s| s.to_str())
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| file_name.clone());
            let model_url = format!("{base}/{}", percent_encode_path_segment(&file_name));
            let file_size_bytes = entry.metadata().map(|m| m.len()).unwrap_or(0);
            descriptors.push(CustomAvatarDescriptor {
                id: format!("file:{file_name}"),
                name: display_name,
                kind: kind.to_string(),
                model_url,
                emotion_urls: HashMap::new(),
                camera_offset_y: 0.0,
                camera_zoom: default_avatar_camera_zoom(),
                author: String::new(),
                license: String::new(),
                file_size_bytes,
                rig_profile: None,
            });
        }
    }

    descriptors.sort_by(|a, b| {
        a.name
            .to_ascii_lowercase()
            .cmp(&b.name.to_ascii_lowercase())
            .then_with(|| a.id.cmp(&b.id))
    });
    descriptors
}

fn slugify_avatar_name(raw: &str) -> String {
    let mut slug = String::new();
    let mut prev_dash = false;
    for ch in raw.chars() {
        if ch.is_ascii_alphanumeric() {
            slug.push(ch.to_ascii_lowercase());
            prev_dash = false;
        } else if (ch == '-' || ch == '_' || ch.is_whitespace()) && !prev_dash && !slug.is_empty() {
            slug.push('-');
            prev_dash = true;
        }
    }
    let trimmed = slug.trim_matches('-').to_string();
    if trimmed.is_empty() {
        format!("avatar-{}", &uuid::Uuid::new_v4().simple().to_string()[..8])
    } else {
        trimmed
    }
}

fn allocate_unique_avatar_slug(avatars_dir: &Path, base_slug: &str) -> String {
    if !avatars_dir.join(base_slug).exists() {
        return base_slug.to_string();
    }
    for n in 2..10_000 {
        let candidate = format!("{base_slug}-{n}");
        if !avatars_dir.join(&candidate).exists() {
            return candidate;
        }
    }
    format!(
        "{base_slug}-{}",
        &uuid::Uuid::new_v4().simple().to_string()[..8]
    )
}

fn copy_dir_contents_bounded(
    src_dir: &Path,
    dest_dir: &Path,
    copied_bytes: &mut u64,
    depth: usize,
) -> Result<(), String> {
    if depth > 8 {
        return Err("头像包目录层级过深（超过 8 层）".into());
    }
    std::fs::create_dir_all(dest_dir).map_err(err_str)?;
    let entries = std::fs::read_dir(src_dir).map_err(err_str)?;
    for entry in entries {
        let entry = entry.map_err(err_str)?;
        let fname = entry.file_name();
        if fname.to_string_lossy().starts_with('.') {
            continue;
        }
        let ft = entry.file_type().map_err(err_str)?;
        if ft.is_symlink() {
            continue;
        }
        let src_path = entry.path();
        let dst_path = dest_dir.join(&fname);
        if ft.is_file() {
            let meta = entry.metadata().map_err(err_str)?;
            *copied_bytes = copied_bytes.saturating_add(meta.len());
            if *copied_bytes > MAX_AVATAR_IMPORT_BYTES {
                return Err("头像包总大小超过 150 MB 上限".into());
            }
            std::fs::copy(&src_path, &dst_path).map_err(err_str)?;
        } else if ft.is_dir() {
            copy_dir_contents_bounded(&src_path, &dst_path, copied_bytes, depth + 1)?;
        }
    }
    Ok(())
}

pub(crate) fn import_custom_avatar_into_dir(
    avatars_dir: &Path,
    base_url: &str,
    source_path: &Path,
    display_name: Option<&str>,
) -> Result<CustomAvatarDescriptor, String> {
    if !source_path.exists() {
        return Err(format!("源文件或文件夹不存在: {}", source_path.display()));
    }
    std::fs::create_dir_all(avatars_dir).map_err(err_str)?;

    let explicit_name = display_name
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);
    let inferred_name = if source_path.is_file() {
        source_path
            .file_stem()
            .and_then(|s| s.to_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("Custom Avatar")
            .to_string()
    } else {
        source_path
            .file_name()
            .and_then(|s| s.to_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("Custom Avatar")
            .to_string()
    };
    let resolved_name = explicit_name.clone().unwrap_or(inferred_name);

    let slug = allocate_unique_avatar_slug(avatars_dir, &slugify_avatar_name(&resolved_name));
    let dest_dir = avatars_dir.join(&slug);

    if source_path.is_file() {
        let Some(kind) = classify_avatar_extension(source_path) else {
            return Err(
                "不支持的头像文件格式（支持 .vrm / .glb / .gltf / .png / .webp / .gif / .jpg / .jpeg / .svg）"
                    .into(),
            );
        };
        let meta = std::fs::metadata(source_path).map_err(err_str)?;
        if meta.len() > MAX_AVATAR_IMPORT_BYTES {
            return Err("头像文件大小超过 150 MB 上限".into());
        }
        let file_name = source_path
            .file_name()
            .and_then(|s| s.to_str())
            .filter(|s| !s.is_empty() && !s.starts_with('.'))
            .ok_or_else(|| "无法读取源文件名".to_string())?
            .to_string();

        std::fs::create_dir_all(&dest_dir).map_err(err_str)?;
        let copy_res = (|| -> Result<(), String> {
            std::fs::copy(source_path, dest_dir.join(&file_name)).map_err(err_str)?;
            let manifest = AvatarPackManifest {
                name: resolved_name.clone(),
                kind: kind.to_string(),
                entry_file: file_name,
                emotion_files: HashMap::new(),
                camera_offset_y: 0.0,
                camera_zoom: default_avatar_camera_zoom(),
                author: String::new(),
                license: String::new(),
                rig_profile: None,
            };
            let manifest_json = serde_json::to_string_pretty(&manifest).map_err(err_str)?;
            std::fs::write(dest_dir.join("avatar.json"), manifest_json).map_err(err_str)?;
            Ok(())
        })();
        if let Err(err) = copy_res {
            let _ = std::fs::remove_dir_all(&dest_dir);
            return Err(err);
        }
    } else if source_path.is_dir() {
        let canon_src = std::fs::canonicalize(source_path).map_err(err_str)?;
        let canon_avatars = std::fs::canonicalize(avatars_dir).map_err(err_str)?;
        if canon_avatars.starts_with(&canon_src) {
            return Err("不能导入包含头像库自身的目录".into());
        }
        std::fs::create_dir_all(&dest_dir).map_err(err_str)?;
        let copy_res = (|| -> Result<(), String> {
            let mut copied_bytes = 0u64;
            copy_dir_contents_bounded(source_path, &dest_dir, &mut copied_bytes, 0)?;
            let manifest_path = dest_dir.join("avatar.json");
            if manifest_path.is_file() {
                let raw = std::fs::read_to_string(&manifest_path).map_err(err_str)?;
                let mut manifest: AvatarPackManifest =
                    serde_json::from_str(&raw).map_err(|e| format!("avatar.json 解析失败: {e}"))?;
                if safe_rel_path_within(&dest_dir, &manifest.entry_file).is_none() {
                    return Err(format!(
                        "avatar.json 中的入口文件不存在或路径非法: {}",
                        manifest.entry_file
                    ));
                }
                if let Some(ref custom_name) = explicit_name {
                    manifest.name = custom_name.clone();
                    let updated = serde_json::to_string_pretty(&manifest).map_err(err_str)?;
                    std::fs::write(&manifest_path, updated).map_err(err_str)?;
                }
            } else {
                let Some((kind, entry_file, emotion_files)) = auto_detect_folder_pack(&dest_dir)
                else {
                    return Err(
                        "所选文件夹中未找到支持的模型或立绘文件（.vrm / .glb / .gltf / 图片）"
                            .into(),
                    );
                };
                let manifest = AvatarPackManifest {
                    name: resolved_name.clone(),
                    kind,
                    entry_file,
                    emotion_files,
                    camera_offset_y: 0.0,
                    camera_zoom: default_avatar_camera_zoom(),
                    author: String::new(),
                    license: String::new(),
                    rig_profile: None,
                };
                let manifest_json = serde_json::to_string_pretty(&manifest).map_err(err_str)?;
                std::fs::write(&manifest_path, manifest_json).map_err(err_str)?;
            }
            Ok(())
        })();
        if let Err(err) = copy_res {
            let _ = std::fs::remove_dir_all(&dest_dir);
            return Err(err);
        }
    } else {
        return Err("仅支持导入普通文件或文件夹".into());
    }

    build_folder_avatar_descriptor(&dest_dir, &slug, base_url)
        .ok_or_else(|| "导入完成但未能读取头像包描述信息".to_string())
}

fn validate_avatar_id_segment(seg: &str) -> Result<(), String> {
    if seg.is_empty()
        || seg == "."
        || seg == ".."
        || seg.contains("..")
        || seg.contains('/')
        || seg.contains('\\')
        || seg.contains('\0')
    {
        return Err(format!("非法的头像包标识: {seg}"));
    }
    Ok(())
}

pub(crate) fn delete_custom_avatar_in_dir(avatars_dir: &Path, id: &str) -> Result<(), String> {
    let canon_avatars = std::fs::canonicalize(avatars_dir)
        .map_err(|_| format!("头像库目录不存在: {}", avatars_dir.display()))?;

    if let Some(filename) = id.strip_prefix("file:") {
        validate_avatar_id_segment(filename)?;
        let target = avatars_dir.join(filename);
        let sym = std::fs::symlink_metadata(&target)
            .map_err(|_| format!("未找到头像文件: {filename}"))?;
        if sym.file_type().is_symlink() || !sym.is_file() {
            return Err(format!("目标不是可删除的头像文件: {filename}"));
        }
        let canon_target = std::fs::canonicalize(&target).map_err(err_str)?;
        if !canon_target.starts_with(&canon_avatars) {
            return Err("拒绝删除头像库目录之外的文件".into());
        }
        std::fs::remove_file(&canon_target).map_err(err_str)?;
    } else {
        validate_avatar_id_segment(id)?;
        let target = avatars_dir.join(id);
        let sym = std::fs::symlink_metadata(&target)
            .map_err(|_| format!("未找到头像包目录: {id}"))?;
        if sym.file_type().is_symlink() || !sym.is_dir() {
            return Err(format!("目标不是可删除的头像包目录: {id}"));
        }
        let canon_target = std::fs::canonicalize(&target).map_err(err_str)?;
        if !canon_target.starts_with(&canon_avatars) || canon_target == canon_avatars {
            return Err("拒绝删除头像库目录之外的目录".into());
        }
        std::fs::remove_dir_all(&canon_target).map_err(err_str)?;
    }
    Ok(())
}

async fn ensure_avatars_mounted(state: &AppState) -> Result<(PathBuf, String), String> {
    let avatars_dir = state.data_dir.join("avatars");
    std::fs::create_dir_all(&avatars_dir).map_err(err_str)?;
    let canon_dir = std::fs::canonicalize(&avatars_dir).unwrap_or_else(|_| avatars_dir.clone());
    {
        let mut map = state.mounted_dirs.lock().map_err(err_str)?;
        map.insert(AVATARS_MOUNT_ID.to_string(), canon_dir);
    }
    let port = ensure_preview_server(
        state.preview_pages.clone(),
        state.mounted_dirs.clone(),
        state.preview_port.clone(),
        state.eval_callbacks.clone(),
    )
    .await?;
    let base_url = format!("http://127.0.0.1:{port}/local/{AVATARS_MOUNT_ID}");
    Ok((avatars_dir, base_url))
}

#[tauri::command]
async fn list_custom_avatars(
    state: State<'_, AppState>,
) -> Result<Vec<CustomAvatarDescriptor>, String> {
    let (avatars_dir, base_url) = ensure_avatars_mounted(&state).await?;
    tauri::async_runtime::spawn_blocking(move || discover_custom_avatars(&avatars_dir, &base_url))
        .await
        .map_err(err_str)
}

#[tauri::command]
async fn import_custom_avatar(
    app: AppHandle,
    state: State<'_, AppState>,
    source_path: String,
    name: Option<String>,
) -> Result<CustomAvatarDescriptor, String> {
    let (avatars_dir, base_url) = ensure_avatars_mounted(&state).await?;
    let src = PathBuf::from(source_path.trim());
    let descriptor = tauri::async_runtime::spawn_blocking(move || {
        import_custom_avatar_into_dir(&avatars_dir, &base_url, &src, name.as_deref())
    })
    .await
    .map_err(err_str)??;

    let _ = app.emit("custom-avatars-updated", ());
    Ok(descriptor)
}

#[tauri::command]
async fn delete_custom_avatar(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<(), String> {
    let avatars_dir = state.data_dir.join("avatars");
    let storage = state.storage.clone();
    let id_clone = id.clone();
    let updated_pet = tauri::async_runtime::spawn_blocking(move || {
        delete_custom_avatar_in_dir(&avatars_dir, &id_clone)?;
        storage
            .update_pet_state(|pet| {
                if pet.custom_avatar_id.as_deref() == Some(id_clone.as_str()) {
                    pet.custom_avatar_id = None;
                    Ok(Some(pet.clone()))
                } else {
                    Ok(None)
                }
            })
            .map_err(err_str)
    })
    .await
    .map_err(err_str)??;

    if let Some(pet) = updated_pet {
        let _ = app.emit("pet-state-updated", &pet);
    }
    let _ = app.emit("custom-avatars-updated", ());
    Ok(())
}

#[tauri::command]
async fn open_avatars_folder(state: State<'_, AppState>) -> Result<String, String> {
    let avatars_dir = state.data_dir.join("avatars");
    std::fs::create_dir_all(&avatars_dir).map_err(err_str)?;
    let path_str = avatars_dir.to_string_lossy().into_owned();
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&avatars_dir)
            .spawn()
            .map_err(err_str)?;
    }
    Ok(path_str)
}

#[tauri::command]
fn list_preset_3d_avatars(state: State<'_, AppState>) -> Result<Vec<Preset3DAvatar>, String> {
    let avatars_dir = state.data_dir.join("avatars");
    Ok(preset_3d_avatar_catalog(&avatars_dir))
}

#[tauri::command]
async fn install_preset_3d_avatar(
    app: AppHandle,
    state: State<'_, AppState>,
    preset_id: String,
) -> Result<CustomAvatarDescriptor, String> {
    let avatars_dir = state.data_dir.join("avatars");
    let trimmed_id = preset_id.trim();
    let preset = preset_3d_avatar_catalog(&avatars_dir)
        .into_iter()
        .find(|item| item.id == trimmed_id)
        .ok_or_else(|| format!("未找到内置 3D 形象预设: {preset_id}"))?;

    let pack_dir = avatars_dir.join(&preset.id);
    tokio::fs::create_dir_all(&pack_dir)
        .await
        .map_err(err_str)?;

    let target_file = pack_dir.join(&preset.file_name);
    if !target_file.is_file() {
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(120))
            .user_agent("OrreryDesktop/0.1")
            .build()
            .map_err(err_str)?;
        let resp = client
            .get(&preset.download_url)
            .send()
            .await
            .map_err(|e| format!("下载 3D 形象模型失败 ({}): {e}", preset.name))?;
        if !resp.status().is_success() {
            return Err(format!(
                "下载 3D 形象模型失败 ({}): HTTP {}",
                preset.name,
                resp.status()
            ));
        }
        let bytes = resp
            .bytes()
            .await
            .map_err(|e| format!("读取 3D 形象模型数据失败 ({}): {e}", preset.name))?;
        if bytes.len() <= 4096 || !bytes.starts_with(b"glTF") {
            return Err(format!(
                "下载的 3D 形象模型校验失败 ({}): 文件大小 {} 字节或缺少 glTF 文件头",
                preset.name,
                bytes.len()
            ));
        }

        let part_file = target_file.with_extension("vrm.part");
        if let Err(err) = tokio::fs::write(&part_file, &bytes).await {
            let _ = tokio::fs::remove_file(&part_file).await;
            return Err(err_str(err));
        }
        if let Err(err) = tokio::fs::rename(&part_file, &target_file).await {
            let _ = tokio::fs::remove_file(&part_file).await;
            return Err(err_str(err));
        }
    }

    let manifest = AvatarPackManifest {
        name: preset.name.clone(),
        kind: "vrm".to_string(),
        entry_file: preset.file_name.clone(),
        emotion_files: HashMap::new(),
        camera_offset_y: 0.0,
        camera_zoom: 1.0,
        author: preset.author.clone(),
        license: preset.license.clone(),
        rig_profile: None,
    };
    let manifest_json = serde_json::to_string_pretty(&manifest).map_err(err_str)?;
    tokio::fs::write(pack_dir.join("avatar.json"), manifest_json)
        .await
        .map_err(err_str)?;

    let (_mounted_dir, base_url) = ensure_avatars_mounted(&state).await?;
    let slug = preset.id.clone();
    let descriptor = tauri::async_runtime::spawn_blocking(move || {
        build_folder_avatar_descriptor(&pack_dir, &slug, &base_url)
            .ok_or_else(|| "安装完成但未能读取 3D 形象包描述信息".to_string())
    })
    .await
    .map_err(err_str)??;

    let _ = app.emit("custom-avatars-updated", ());
    Ok(descriptor)
}

#[tauri::command]
async fn get_or_create_pet_session(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Session, String> {
    let storage = state.storage.clone();
    let (session, pet) = tauri::async_runtime::spawn_blocking(move || {
        ensure_pet_personal_session_atomic(&storage).map_err(err_str)
    })
    .await
    .map_err(err_str)??;

    let _ = app.emit("pet-state-updated", &pet);
    Ok(session)
}

fn pet_cursor_hits_any_rect(
    lx: f64,
    ly: f64,
    lw: f64,
    lh: f64,
    rects: &[PetHitRect],
    interactive_lock: bool,
) -> bool {
    if interactive_lock {
        return true;
    }
    if lx < 0.0 || ly < 0.0 || lx > lw || ly > lh {
        return false;
    }
    if rects.is_empty() {
        // Fallback tight mascot body box before frontend reports first DOM rects
        let fx = (lw * 0.5 - 46.0).max(0.0);
        let fy = (lh - 154.0).max(0.0);
        return lx >= fx && lx <= fx + 92.0 && ly >= fy && ly <= fy + 128.0;
    }
    rects
        .iter()
        .any(|r| r.w > 0.0 && r.h > 0.0 && lx >= r.x && lx <= r.x + r.w && ly >= r.y && ly <= r.y + r.h)
}

fn spawn_pet_clickthrough_daemon(
    app: AppHandle,
    pet_hit_regions: Arc<Mutex<PetHitRegionsState>>,
) {
    tauri::async_runtime::spawn(async move {
        let mut last_ignored: Option<bool> = None;
        loop {
            let Some(win) = app.get_webview_window("pet-companion") else {
                last_ignored = None;
                tokio::time::sleep(std::time::Duration::from_millis(400)).await;
                continue;
            };
            if !win.is_visible().unwrap_or(false) {
                last_ignored = None;
                tokio::time::sleep(std::time::Duration::from_millis(400)).await;
                continue;
            }

            if let (Ok(cursor), Ok(outer_pos), Ok(outer_size)) = (
                win.cursor_position(),
                win.outer_position(),
                win.outer_size(),
            ) {
                let scale = win.scale_factor().unwrap_or(2.0).max(1.0);
                let lx = (cursor.x - outer_pos.x as f64) / scale;
                let ly = (cursor.y - outer_pos.y as f64) / scale;
                let lw = outer_size.width as f64 / scale;
                let lh = outer_size.height as f64 / scale;

                let hit = if let Ok(guard) = pet_hit_regions.lock() {
                    pet_cursor_hits_any_rect(
                        lx,
                        ly,
                        lw,
                        lh,
                        &guard.rects,
                        guard.interactive_lock,
                    )
                } else {
                    true
                };

                let should_ignore = !hit;
                if last_ignored != Some(should_ignore) {
                    if win.set_ignore_cursor_events(should_ignore).is_ok() {
                        last_ignored = Some(should_ignore);
                        let _ = app.emit_to("pet-companion", "pet-cursor-passthrough", should_ignore);
                    }
                }
            }

            tokio::time::sleep(std::time::Duration::from_millis(26)).await;
        }
    });
}

#[tauri::command]
fn set_pet_hit_regions(
    app: AppHandle,
    state: State<'_, AppState>,
    rects: Vec<PetHitRect>,
    interactive_lock: bool,
) -> Result<(), String> {
    if let Ok(mut guard) = state.pet_hit_regions.lock() {
        guard.rects = rects;
        guard.interactive_lock = interactive_lock;
    }
    if interactive_lock
        && let Some(win) = app.get_webview_window("pet-companion")
    {
        let _ = win.set_ignore_cursor_events(false);
    }
    Ok(())
}

#[tauri::command]
async fn set_pet_window_mode(app: AppHandle, mode: String) -> Result<(), String> {
    let Some(win) = app.get_webview_window("pet-companion") else {
        return Ok(());
    };
    let (logical_w, logical_h) = pet_window_logical_size(mode.as_str());
    let cur_pos = win.outer_position().map_err(err_str)?;
    let cur_size = win.outer_size().map_err(err_str)?;
    let scale = win.scale_factor().unwrap_or(2.0).max(1.0);
    let monitor_bounds = win
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| app.primary_monitor().ok().flatten())
        .map(|mon| {
            let pos = mon.position();
            let size = mon.size();
            (pos.x, pos.y, size.width, size.height)
        });

    let (new_x, new_y, new_pw, new_ph) = compute_pet_window_rect(
        cur_pos.x,
        cur_pos.y,
        cur_size.width,
        cur_size.height,
        logical_w,
        logical_h,
        scale,
        monitor_bounds,
    );

    if cur_size.width != new_pw || cur_size.height != new_ph || cur_pos.x != new_x || cur_pos.y != new_y
    {
        win.set_size(tauri::PhysicalSize::new(new_pw, new_ph))
            .map_err(err_str)?;
        win.set_position(tauri::PhysicalPosition::new(new_x, new_y))
            .map_err(err_str)?;
    }

    Ok(())
}

#[tauri::command]
async fn toggle_pet_window(
    app: AppHandle,
    state: State<'_, AppState>,
    show: bool,
) -> Result<PetState, String> {
    ensure_pet_window(&app, show)?;
    let storage = state.storage.clone();
    let pet = tauri::async_runtime::spawn_blocking(move || {
        storage
            .update_pet_state(|pet| {
                pet.apply_time_decay(chrono::Utc::now());
                pet.enabled = show;
                pet.sync_level_and_unlocks();
                Ok(pet.clone())
            })
            .map_err(err_str)
    })
    .await
    .map_err(err_str)??;

    let _ = app.emit("pet-state-updated", &pet);
    Ok(pet)
}

fn ensure_main_window(
    app: &AppHandle,
    open_personal: bool,
) -> Result<tauri::WebviewWindow, String> {
    if let Some(existing) = app.get_webview_window("main") {
        return Ok(existing);
    }
    let url = if open_personal {
        WebviewUrl::App("index.html?open_personal=1".into())
    } else {
        WebviewUrl::App("index.html".into())
    };
    let mut builder = tauri::WebviewWindowBuilder::new(app, "main", url)
        .title("Orrery")
        .inner_size(1380.0, 880.0)
        .min_inner_size(960.0, 640.0)
        .resizable(true);
    #[cfg(target_os = "macos")]
    {
        builder = builder
            .title_bar_style(tauri::TitleBarStyle::Overlay)
            .hidden_title(true);
    }
    builder.build().map_err(err_str)
}

fn bring_main_window_to_front(app: &AppHandle, main: &tauri::WebviewWindow) -> Result<(), String> {
    let _ = main.unminimize();
    main.show().map_err(err_str)?;
    #[cfg(target_os = "macos")]
    {
        let _ = app.show();
    }
    // Brief always-on-top pulse reliably orders the main window above other apps on macOS
    // even when invoked from a floating visible-on-all-workspaces pet window.
    let _ = main.set_always_on_top(true);
    let _ = main.set_focus();
    let _ = main.set_always_on_top(false);
    let _ = main.set_focus();
    Ok(())
}

#[tauri::command]
fn focus_main_window(
    app: AppHandle,
    open_personal_session_id: Option<String>,
) -> Result<(), String> {
    let wants_personal = open_personal_session_id.is_some();
    let main = ensure_main_window(&app, wants_personal)?;
    bring_main_window_to_front(&app, &main)?;

    if let Some(sid) = open_personal_session_id {
        let payload = serde_json::json!({ "session_id": sid });
        let _ = app.emit_to("main", "pet-open-personal-session", &payload);
        let _ = app.emit("pet-open-personal-session", &payload);
    }
    Ok(())
}

#[tauri::command]
async fn pet_quick_ask(
    app: AppHandle,
    state: State<'_, AppState>,
    prompt: String,
    session_id: Option<String>,
    attachments: Option<Vec<AttachmentPayload>>,
) -> Result<String, String> {
    let _ = session_id;
    let att_vec: Vec<(String, String)> = attachments
        .unwrap_or_default()
        .into_iter()
        .map(|a| (a.media_type, a.data_base64))
        .collect();
    let cleaned_prompt = sanitize_user_text(&prompt);
    let trimmed = cleaned_prompt.trim().to_string();
    if trimmed.is_empty() && att_vec.is_empty() {
        return Err("Prompt cannot be empty".into());
    }
    let effective_prompt = if trimmed.is_empty() {
        "请查看我发送的图片。".to_string()
    } else {
        trimmed
    };

    let storage = state.storage.clone();
    let (sid, pet) = tauri::async_runtime::spawn_blocking(move || {
        let (session, _) = ensure_pet_personal_session_atomic(&storage).map_err(err_str)?;
        let pet = storage
            .update_pet_state(|pet| {
                let now = chrono::Utc::now();
                pet.apply_time_decay(now);
                pet.last_interaction_at = now;
                pet.affection = pet.affection.saturating_add(3).min(1000);
                pet.sync_level_and_unlocks();
                Ok(pet.clone())
            })
            .map_err(err_str)?;
        Ok::<(String, PetState), String>((session.id, pet))
    })
    .await
    .map_err(err_str)??;

    let _ = app.emit("pet-state-updated", &pet);
    let _ = app.emit(
        "pet-quick-ask-sent",
        serde_json::json!({
            "session_id": sid,
            "prompt": effective_prompt,
        }),
    );

    dispatch_agent_message(app, &state, sid.clone(), effective_prompt, att_vec)?;
    Ok(sid)
}

#[derive(Debug, Clone, Serialize)]
struct ClipboardImagePayload {
    media_type: String,
    data_base64: String,
    name: String,
}

#[tauri::command]
async fn read_clipboard_image() -> Result<Option<ClipboardImagePayload>, String> {
    #[cfg(target_os = "macos")]
    {
        tauri::async_runtime::spawn_blocking(|| {
            let script = r#"
ObjC.import("AppKit");
const pb = $.NSPasteboard.generalPasteboard;
let img = $.NSImage.alloc.initWithPasteboard(pb);
if (!img || img.isNil()) {
  "";
} else {
  const tiff = img.TIFFRepresentation;
  if (!tiff || tiff.isNil()) {
    "";
  } else {
    const rep = $.NSBitmapImageRep.imageRepWithData(tiff);
    if (!rep || rep.isNil()) {
      "";
    } else {
      const png = rep.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $({}));
      if (!png || png.isNil()) {
        "";
      } else {
        ObjC.unwrap(png.base64EncodedStringWithOptions(0));
      }
    }
  }
}
"#;
            let output = run_command_with_timeout(
                "/usr/bin/osascript",
                &["-l", "JavaScript", "-e", script],
                std::time::Duration::from_secs(4),
            )
            .map_err(|e| format!("读取系统剪贴板图片失败: {e}"))?;
            if !output.status.success() {
                return Ok(None);
            }
            let b64 = String::from_utf8_lossy(&output.stdout).trim().to_string();
            if b64.is_empty() || b64.len() > 16_000_000 {
                return Ok(None);
            }
            Ok(Some(ClipboardImagePayload {
                media_type: "image/png".into(),
                data_base64: b64,
                name: format!(
                    "clipboard-{}.png",
                    chrono::Local::now().format("%H%M%S")
                ),
            }))
        })
        .await
        .map_err(err_str)?
    }
    #[cfg(not(target_os = "macos"))]
    {
        Ok(None)
    }
}

// ---- Proactive Companion Care, Reminders & Push Engine ----

fn default_reminder_title_for_kind(kind: &str) -> &'static str {
    match kind {
        "water" => "定时喝水提醒",
        "stretch" => "久坐拉伸与护眼",
        "morning" => "每日早安问候",
        "night" => "晚安与早睡关怀",
        "checkin" => "随心冒泡 · 主动关心",
        _ => "主动提醒",
    }
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn upsert_companion_reminder_on_pet(
    pet: &mut PetState,
    title: &str,
    kind: &str,
    interval_minutes: Option<u32>,
    daily_time: Option<&str>,
    delay_minutes: Option<u32>,
    note: Option<&str>,
    now: chrono::DateTime<chrono::Utc>,
) -> cr_core::Result<(CompanionReminder, bool)> {
    let trimmed_title = title.trim();
    if trimmed_title.is_empty() {
        return Err(cr_core::CoreError::Config(
            "Reminder title cannot be empty".into(),
        ));
    }

    let normalized_kind = match kind.trim().to_ascii_lowercase().as_str() {
        "water" => "water",
        "stretch" => "stretch",
        "morning" => "morning",
        "night" => "night",
        "checkin" => "checkin",
        _ => "custom",
    };

    let normalized_daily = match daily_time.map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => Some(cr_core::normalize_daily_hhmm(raw).ok_or_else(|| {
            cr_core::CoreError::Config(format!(
                "Invalid daily_time '{raw}'. Expected local 24h HH:MM format (e.g. '09:00')."
            ))
        })?),
        None => None,
    };

    let fire_at = delay_minutes
        .filter(|&m| m > 0)
        .map(|m| now + chrono::Duration::minutes(m as i64));
    let clamped_interval = interval_minutes.filter(|&m| m > 0).map(|m| m.max(5));
    let clean_title: String = trimmed_title.chars().take(60).collect();
    let clean_note: String = note.unwrap_or("").trim().chars().take(240).collect();

    let is_builtin = matches!(
        normalized_kind,
        "water" | "stretch" | "morning" | "night" | "checkin"
    );

    if is_builtin
        && fire_at.is_none()
        && let Some(existing) = pet
            .reminders
            .iter_mut()
            .find(|r| r.kind == normalized_kind && r.fire_at.is_none())
    {
        existing.title = clean_title;
        existing.enabled = true;
        if let Some(dt) = normalized_daily {
            existing.daily_time = Some(dt);
            existing.interval_minutes = None;
            existing.fire_at = None;
            existing.last_fired_at = None;
        } else if let Some(mins) = clamped_interval {
            existing.interval_minutes = Some(mins);
            existing.daily_time = None;
            existing.fire_at = None;
            existing.last_fired_at = Some(now);
        }
        if !clean_note.is_empty() {
            existing.note = clean_note;
        }
        return Ok((existing.clone(), true));
    }

    if fire_at.is_none() && normalized_daily.is_none() && clamped_interval.is_none() {
        return Err(cr_core::CoreError::Config(
            "Please specify at least one of delay_minutes, interval_minutes, or daily_time.".into(),
        ));
    }

    let (rem_interval, rem_daily, rem_fire_at, rem_last_fired) = if fire_at.is_some() {
        (None, None, fire_at, None)
    } else if normalized_daily.is_some() {
        (None, normalized_daily, None, None)
    } else {
        (clamped_interval, None, None, Some(now))
    };

    let reminder = CompanionReminder {
        id: format!("rem-{}", &uuid::Uuid::new_v4().to_string()[..8]),
        title: clean_title,
        kind: normalized_kind.to_string(),
        enabled: true,
        interval_minutes: rem_interval,
        daily_time: rem_daily,
        fire_at: rem_fire_at,
        note: clean_note,
        last_fired_at: rem_last_fired,
    };
    pet.reminders.push(reminder.clone());
    Ok((reminder, false))
}

fn sanitize_care_config(mut care: CompanionCareConfig) -> CompanionCareConfig {
    care.quiet_start_hour %= 24;
    care.quiet_end_hour %= 24;
    if !matches!(care.cadence.as_str(), "gentle" | "normal" | "clingy") {
        care.cadence = "normal".into();
    }
    care.compact_interval_hours = care.compact_interval_hours.clamp(1, 168);
    care.compact_message_threshold = care.compact_message_threshold.clamp(12, 200);
    care.compact_keep_recent = care.compact_keep_recent.clamp(6, 40);
    care.dream_interval_hours = care.dream_interval_hours.clamp(1, 168);
    care.daily_plan_prompt_time =
        normalize_daily_hhmm(&care.daily_plan_prompt_time).unwrap_or_else(|| "09:30".into());
    care
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct CompanionMaintenanceReport {
    pub dreamed: bool,
    pub promoted_memories: usize,
    pub compacted: bool,
    pub archived_messages: usize,
    pub remaining_messages: usize,
    pub backed_up_cloud: bool,
    pub backup_summary: String,
    pub diary_entry_id: Option<String>,
    pub summary: String,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize, PartialEq, Eq)]
pub struct MacCalendarEvent {
    pub calendar: String,
    pub title: String,
    pub start: String,
    pub end: String,
    pub location: String,
}

#[cfg(target_os = "macos")]
fn run_command_with_timeout(
    program: &str,
    args: &[&str],
    timeout: std::time::Duration,
) -> std::io::Result<std::process::Output> {
    let mut child = std::process::Command::new(program)
        .args(args)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .spawn()?;
    let deadline = std::time::Instant::now() + timeout;
    loop {
        if let Some(_status) = child.try_wait()? {
            return child.wait_with_output();
        }
        if std::time::Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            return Err(std::io::Error::new(
                std::io::ErrorKind::TimedOut,
                format!("{program} timed out after {}ms", timeout.as_millis()),
            ));
        }
        std::thread::sleep(std::time::Duration::from_millis(25));
    }
}

/// Reads lightweight foreground application name + window title on macOS (zero screenshots),
/// excluding Orrery itself so the companion stays aware of the user's current work context.
/// Reads the currently focused macOS application name using `lsappinfo` (zero TCC/Automation
/// permission prompts — never triggers the "wants to control System Events" dialog).
pub fn read_frontmost_app_context() -> Option<String> {
    #[cfg(target_os = "macos")]
    {
        let front = run_command_with_timeout(
            "/usr/bin/lsappinfo",
            &["front"],
            std::time::Duration::from_millis(500),
        )
        .ok()?;
        if !front.status.success() {
            return None;
        }
        let asn = String::from_utf8_lossy(&front.stdout).trim().to_string();
        if asn.is_empty() {
            return None;
        }
        let info = run_command_with_timeout(
            "/usr/bin/lsappinfo",
            &["info", "-only", "name", &asn],
            std::time::Duration::from_millis(500),
        )
        .ok()?;
        if !info.status.success() {
            return None;
        }
        let raw = String::from_utf8_lossy(&info.stdout);
        // Output format: `"LSDisplayName"="iTerm2"`
        let app_clean = raw
            .split_once('=')
            .map(|(_, rhs)| rhs.trim().trim_matches('"').trim())
            .unwrap_or("")
            .trim();
        let lower = app_clean.to_ascii_lowercase();
        if app_clean.is_empty()
            || lower.contains("orrery")
            || lower.contains("claude-rust")
            || lower == "electron"
        {
            return None;
        }
        if app_clean.chars().count() > 120 {
            let prefix: String = app_clean.chars().take(119).collect();
            Some(format!("{prefix}…"))
        } else {
            Some(app_clean.to_string())
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        None
    }
}

static CALENDAR_AUTOMATION_DENIED: AtomicBool = AtomicBool::new(false);

/// Fetches upcoming macOS Calendar events for the next `days_ahead` days (clamped 1..7).
/// Fails gracefully returning an empty list if Calendar permission is denied or times out.
pub fn fetch_macos_calendar_events(days_ahead: u32) -> cr_core::Result<Vec<MacCalendarEvent>> {
    if CALENDAR_AUTOMATION_DENIED.load(Ordering::Relaxed) {
        return Ok(Vec::new());
    }
    let days = days_ahead.clamp(1, 7);
    #[cfg(target_os = "macos")]
    {
        const JXA_SCRIPT: &str = r#"
function run(argv) {
  var days = parseInt(argv[0] || "2", 10);
  if (isNaN(days) || days < 1) days = 1;
  if (days > 7) days = 7;
  var now = new Date();
  var windowStart = new Date(now.getTime() - 3600000);
  var windowEnd = new Date(now.getTime() + days * 86400000);
  var calApp = Application("Calendar");
  var cals = calApp.calendars();
  var eventsOut = [];
  for (var i = 0; i < cals.length; i++) {
    var cal = cals[i];
    var calName = "";
    try { calName = String(cal.name() || ""); } catch (e) {}
    var evs = [];
    try {
      evs = cal.events.whose({
        _and: [
          { startDate: { _greaterThanEquals: windowStart } },
          { startDate: { _lessThanEquals: windowEnd } }
        ]
      })();
    } catch (e) {
      evs = [];
    }
    for (var j = 0; j < evs.length && eventsOut.length < 40; j++) {
      var ev = evs[j];
      try {
        var sd = ev.startDate();
        var ed = ev.endDate();
        var title = String(ev.summary() || "");
        var loc = "";
        try { var l = ev.location(); if (l) loc = String(l); } catch (e2) {}
        eventsOut.push({
          calendar: calName,
          title: title,
          start: sd ? sd.toISOString() : "",
          end: ed ? ed.toISOString() : "",
          location: loc
        });
      } catch (e3) {}
    }
  }
  eventsOut.sort(function(a, b) {
    return a.start < b.start ? -1 : (a.start > b.start ? 1 : 0);
  });
  return JSON.stringify(eventsOut);
}
"#;
        let days_str = days.to_string();
        let output = match run_command_with_timeout(
            "/usr/bin/osascript",
            &["-l", "JavaScript", "-e", JXA_SCRIPT, "--", &days_str],
            std::time::Duration::from_secs(6),
        ) {
            Ok(out) => out,
            Err(err) => {
                CALENDAR_AUTOMATION_DENIED.store(true, Ordering::Relaxed);
                tracing::warn!("macOS Calendar read skipped ({err})");
                return Ok(Vec::new());
            }
        };
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            let trimmed = stderr.trim();
            if trimmed.contains("-1743")
                || trimmed.to_ascii_lowercase().contains("not authorized")
                || trimmed.to_ascii_lowercase().contains("not permitted")
            {
                CALENDAR_AUTOMATION_DENIED.store(true, Ordering::Relaxed);
            }
            tracing::warn!("macOS Calendar osascript failed: {}", trimmed);
            return Ok(Vec::new());
        }
        let raw = String::from_utf8_lossy(&output.stdout).trim().to_string();
        if raw.is_empty() {
            return Ok(Vec::new());
        }
        match serde_json::from_str::<Vec<MacCalendarEvent>>(&raw) {
            Ok(mut events) => {
                events.sort_by(|a, b| a.start.cmp(&b.start));
                Ok(events)
            }
            Err(err) => {
                tracing::warn!("failed to parse macOS Calendar JSON: {err}");
                Ok(Vec::new())
            }
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = days;
        Ok(Vec::new())
    }
}

/// Lists incomplete Apple Reminders (syncs with iPhone/iPad via iCloud).
pub fn list_macos_reminders(limit: usize) -> cr_core::Result<Vec<serde_json::Value>> {
    let capped = limit.clamp(1, 50);
    #[cfg(target_os = "macos")]
    {
        const JXA_SCRIPT: &str = r#"
function run(argv) {
  var limit = parseInt(argv[0] || "20", 10);
  if (isNaN(limit) || limit < 1) limit = 20;
  if (limit > 50) limit = 50;
  var app = Application("Reminders");
  var lists = app.lists();
  var out = [];
  for (var i = 0; i < lists.length && out.length < limit; i++) {
    var lst = lists[i];
    var listName = "";
    try { listName = String(lst.name() || ""); } catch (e) {}
    var rems = [];
    try { rems = lst.reminders.whose({ completed: false })(); } catch (e) { rems = []; }
    for (var j = 0; j < rems.length && out.length < limit; j++) {
      var r = rems[j];
      try {
        var title = String(r.name() || "");
        var notes = "";
        try { var b = r.body(); if (b) notes = String(b); } catch (e2) {}
        var due = "";
        try {
          var d = r.remindMeDate() || r.dueDate();
          if (d) due = d.toISOString();
        } catch (e3) {}
        out.push({ list: listName, title: title, notes: notes, due: due });
      } catch (e4) {}
    }
  }
  return JSON.stringify(out);
}
"#;
        let lim_str = capped.to_string();
        let output = match run_command_with_timeout(
            "/usr/bin/osascript",
            &["-l", "JavaScript", "-e", JXA_SCRIPT, "--", &lim_str],
            std::time::Duration::from_secs(6),
        ) {
            Ok(out) => out,
            Err(err) => {
                tracing::warn!("macOS Reminders list skipped ({err})");
                return Ok(Vec::new());
            }
        };
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            tracing::warn!("macOS Reminders list failed: {}", stderr.trim());
            return Ok(Vec::new());
        }
        let raw = String::from_utf8_lossy(&output.stdout).trim().to_string();
        if raw.is_empty() {
            return Ok(Vec::new());
        }
        Ok(serde_json::from_str::<Vec<serde_json::Value>>(&raw).unwrap_or_default())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = capped;
        Ok(Vec::new())
    }
}

/// Creates a real Apple Reminder in the user's default macOS Reminders list via safely-passed
/// `argv` (zero string interpolation), syncing straight to iPhone/iPad via iCloud.
pub fn add_macos_reminder(
    title: &str,
    notes: Option<&str>,
    due_minutes: Option<u32>,
) -> cr_core::Result<String> {
    let clean_title = title.trim();
    if clean_title.is_empty() {
        return Err(cr_core::CoreError::Tool(
            "Reminder title cannot be empty".into(),
        ));
    }
    #[cfg(target_os = "macos")]
    {
        const JXA_SCRIPT: &str = r#"
function run(argv) {
  var title = argv[0] || "";
  var notes = argv[1] || "";
  var dueMins = parseInt(argv[2] || "0", 10);
  var app = Application("Reminders");
  var props = { name: title };
  if (notes.length > 0) props.body = notes;
  var dueIso = null;
  if (!isNaN(dueMins) && dueMins > 0) {
    var dt = new Date(Date.now() + dueMins * 60000);
    props.remindMeDate = dt;
    props.dueDate = dt;
    dueIso = dt.toISOString();
  }
  var targetList = app.defaultList();
  var rem;
  try {
    rem = app.Reminder(props);
    targetList.reminders.push(rem);
  } catch (e) {
    delete props.dueDate;
    rem = app.Reminder(props);
    targetList.reminders.push(rem);
  }
  return JSON.stringify({
    ok: true,
    list: String(targetList.name() || ""),
    title: title,
    notes: notes,
    due: dueIso
  });
}
"#;
        let clean_notes = notes.unwrap_or("").trim();
        let due_str = due_minutes.unwrap_or(0).to_string();
        let output = run_command_with_timeout(
            "/usr/bin/osascript",
            &[
                "-l",
                "JavaScript",
                "-e",
                JXA_SCRIPT,
                "--",
                clean_title,
                clean_notes,
                &due_str,
            ],
            std::time::Duration::from_secs(6),
        )
        .map_err(|e| cr_core::CoreError::Tool(format!("failed to invoke Reminders.app: {e}")))?;
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            return Err(cr_core::CoreError::Tool(format!(
                "Failed to add Apple Reminder (check macOS Reminders permission): {}",
                stderr.trim()
            )));
        }
        let raw = String::from_utf8_lossy(&output.stdout).trim().to_string();
        if raw.is_empty() {
            Ok(format!(
                "Created Apple Reminder '{clean_title}' (syncs via iCloud)."
            ))
        } else {
            Ok(raw)
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (notes, due_minutes);
        Err(cr_core::CoreError::Tool(
            "Apple Reminders is only available on macOS.".into(),
        ))
    }
}

#[tauri::command]
async fn get_macos_calendar_events(days_ahead: Option<u32>) -> Result<Vec<MacCalendarEvent>, String> {
    let days = days_ahead.unwrap_or(2).clamp(1, 7);
    tauri::async_runtime::spawn_blocking(move || fetch_macos_calendar_events(days).map_err(err_str))
        .await
        .map_err(err_str)?
}

#[tauri::command]
async fn read_clipboard_for_companion() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(target_os = "macos")]
        {
            let output = run_command_with_timeout(
                "/usr/bin/pbpaste",
                &[],
                std::time::Duration::from_secs(2),
            )
            .map_err(err_str)?;
            if !output.status.success() {
                return Err("读取 macOS 剪贴板失败".into());
            }
            let raw = String::from_utf8_lossy(&output.stdout).trim().to_string();
            if raw.chars().count() > 6000 {
                let prefix: String = raw.chars().take(6000).collect();
                Ok(format!("{prefix}…"))
            } else {
                Ok(raw)
            }
        }
        #[cfg(not(target_os = "macos"))]
        {
            Err("剪贴板读取仅支持 macOS".into())
        }
    })
    .await
    .map_err(err_str)?
}

#[tauri::command]
async fn seal_secrets_to_keychain(state: State<'_, AppState>) -> Result<String, String> {
    let storage = state.storage.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let settings = storage.load_settings().map_err(err_str)?;
        let pet = storage.load_pet_state().map_err(err_str)?;

        let candidates: Vec<(&str, String)> = vec![
            ("anthropic_api_key", settings.anthropic.api_key),
            ("openai_api_key", settings.openai.api_key),
            ("gemini_api_key", settings.gemini.api_key),
            ("serper_api_key", settings.search.serper_api_key),
            ("tavily_api_key", settings.search.tavily_api_key),
            ("brave_api_key", settings.search.brave_api_key),
            ("webdav_password", settings.webdav.password),
            (
                "telegram_bot_token",
                pet.care.remote_bridge.telegram_bot_token,
            ),
            ("companion_tts_api_key", pet.care.voice.tts_api_key),
            ("companion_stt_api_key", pet.care.voice.stt_api_key),
        ];

        let non_empty: Vec<(&str, String)> = candidates
            .into_iter()
            .filter(|(_, val)| !val.trim().is_empty())
            .collect();

        if non_empty.is_empty() {
            return Ok("当前未检测到已配置的 API Key、WebDAV 密码或 Telegram Token。".into());
        }

        #[cfg(target_os = "macos")]
        {
            let mut sealed = 0usize;
            for (account, secret) in &non_empty {
                let output = run_command_with_timeout(
                    "/usr/bin/security",
                    &[
                        "add-generic-password",
                        "-U",
                        "-s",
                        "com.orrery.desktop",
                        "-a",
                        account,
                        "-w",
                        secret.trim(),
                    ],
                    std::time::Duration::from_secs(5),
                )
                .map_err(|e| format!("调用 macOS Keychain 失败 ({account}): {e}"))?;
                if !output.status.success() {
                    let stderr = String::from_utf8_lossy(&output.stderr);
                    return Err(format!(
                        "写入 macOS Keychain 失败 ({account}): {}",
                        stderr.trim()
                    ));
                }
                sealed += 1;
            }
            Ok(format!(
                "已将 {sealed} 项敏感凭据安全封存至 macOS Keychain（服务名: com.orrery.desktop）。"
            ))
        }
        #[cfg(not(target_os = "macos"))]
        {
            Err("macOS Keychain 封存仅在 macOS 上可用".into())
        }
    })
    .await
    .map_err(err_str)?
}

// ---- Async Remote Bridge (Telegram Bot Queue / Webhook / Jianguoyun Inbox) ----

async fn http_get_text(url: &str, timeout_secs: u64) -> Result<(u16, String), String> {
    let mut cmd = tokio::process::Command::new("/usr/bin/curl");
    cmd.args([
        "-sS",
        "--max-time",
        &timeout_secs.to_string(),
        "-w",
        "\n%{http_code}",
        url,
    ])
    .stdin(std::process::Stdio::null())
    .stdout(std::process::Stdio::piped())
    .stderr(std::process::Stdio::piped());

    let output = tokio::time::timeout(
        std::time::Duration::from_secs(timeout_secs + 3),
        cmd.output(),
    )
    .await
    .map_err(|_| format!("HTTP GET 超时 (>{timeout_secs}s)"))?
    .map_err(|e| format!("执行 curl 失败: {e}"))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("HTTP GET 请求失败: {}", stderr.trim()));
    }
    let full = String::from_utf8_lossy(&output.stdout).into_owned();
    let (body, code_str) = full.rsplit_once('\n').unwrap_or((&full, "0"));
    let status = code_str.trim().parse::<u16>().unwrap_or(0);
    Ok((status, body.to_string()))
}

async fn http_post_json(
    url: &str,
    payload: &serde_json::Value,
    timeout_secs: u64,
) -> Result<(u16, String), String> {
    use tokio::io::AsyncWriteExt;

    let body_bytes = serde_json::to_vec(payload).map_err(err_str)?;
    let mut child = tokio::process::Command::new("/usr/bin/curl")
        .args([
            "-sS",
            "--max-time",
            &timeout_secs.to_string(),
            "-X",
            "POST",
            "-H",
            "Content-Type: application/json; charset=utf-8",
            "--data-binary",
            "@-",
            "-w",
            "\n%{http_code}",
            url,
        ])
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .map_err(|e| format!("启动 curl 失败: {e}"))?;

    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(&body_bytes).await;
        let _ = stdin.shutdown().await;
    }

    let output = tokio::time::timeout(
        std::time::Duration::from_secs(timeout_secs + 3),
        child.wait_with_output(),
    )
    .await
    .map_err(|_| format!("HTTP POST 超时 (>{timeout_secs}s)"))?
    .map_err(|e| format!("等待 curl 响应失败: {e}"))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("HTTP POST 请求失败: {}", stderr.trim()));
    }
    let full = String::from_utf8_lossy(&output.stdout).into_owned();
    let (body, code_str) = full.rsplit_once('\n').unwrap_or((&full, "0"));
    let status = code_str.trim().parse::<u16>().unwrap_or(0);
    Ok((status, body.to_string()))
}

async fn send_telegram_message(token: &str, chat_id: &str, text: &str) -> Result<(), String> {
    let clean_token = token.trim();
    let clean_chat = chat_id.trim();
    if clean_token.is_empty() || clean_chat.is_empty() {
        return Err("Telegram Bot Token 或 Chat ID 为空".into());
    }
    let url = format!("https://api.telegram.org/bot{clean_token}/sendMessage");
    let clipped: String = if text.chars().count() > 3800 {
        let prefix: String = text.chars().take(3799).collect();
        format!("{prefix}…")
    } else {
        text.to_string()
    };
    let payload = serde_json::json!({
        "chat_id": clean_chat,
        "text": clipped,
    });
    let (status, body) = http_post_json(&url, &payload, 12).await?;
    if !(200..300).contains(&status) {
        return Err(format!("Telegram sendMessage HTTP {status}: {body}"));
    }
    Ok(())
}

async fn push_to_remote_channels(pet: &PetState, title: &str, text: &str) {
    let bridge = &pet.care.remote_bridge;
    if bridge.telegram_enabled {
        let token = bridge.telegram_bot_token.trim();
        let chat_id = bridge.telegram_chat_id.trim();
        if !token.is_empty() && !chat_id.is_empty() {
            let msg_text = if title.trim().is_empty() {
                text.to_string()
            } else {
                format!("✨ {}\n\n{}", title.trim(), text.trim())
            };
            if let Err(err) = send_telegram_message(token, chat_id, &msg_text).await {
                tracing::warn!("Telegram remote push failed: {err}");
            }
        }
    }

    if bridge.webhook_enabled {
        let webhook_url = bridge.webhook_url.trim();
        if webhook_url.starts_with("http://") || webhook_url.starts_with("https://") {
            let combined = if title.trim().is_empty() {
                text.trim().to_string()
            } else {
                format!("{} · {}", title.trim(), text.trim())
            };
            let payload = serde_json::json!({
                "msg_type": "text",
                "msgtype": "text",
                "content": { "text": combined },
                "text": { "content": combined },
                "title": title,
                "message": text,
            });
            match http_post_json(webhook_url, &payload, 10).await {
                Ok((status, _)) if (200..300).contains(&status) => {}
                Ok((status, body)) => {
                    tracing::warn!("Webhook push returned HTTP {status}: {body}");
                }
                Err(err) => {
                    tracing::warn!("Webhook push failed: {err}");
                }
            }
        }
    }
}

async fn poll_remote_inboxes(app: &AppHandle, state: &AppState, poll_jianguoyun: bool) {
    let bridge_cfg_opt = {
        let storage = state.storage.clone();
        tauri::async_runtime::spawn_blocking(move || {
            storage.load_pet_state().ok().map(|pet| {
                (
                    pet.name,
                    pet.care.remote_bridge.telegram_enabled,
                    pet.care.remote_bridge.telegram_bot_token,
                    pet.care.remote_bridge.telegram_last_update_id,
                    pet.care.remote_bridge.telegram_chat_id,
                    pet.care.remote_bridge.jianguoyun_inbox_enabled,
                )
            })
        })
        .await
        .ok()
        .flatten()
    };
    let Some((
        pet_name,
        telegram_enabled,
        raw_token,
        initial_last_uid,
        mut expected_chat_id,
        jianguoyun_inbox_enabled,
    )) = bridge_cfg_opt
    else {
        return;
    };

    // 1. Telegram Bot Offline Queue
    if telegram_enabled {
        let token = raw_token.trim().to_string();
        if !token.is_empty() {
            let offset = initial_last_uid.saturating_add(1);
            let url = format!(
                "https://api.telegram.org/bot{token}/getUpdates?offset={offset}&timeout=0&limit=5"
            );
            if let Ok((status, body)) = http_get_text(&url, 10).await
                && (200..300).contains(&status)
                && let Ok(parsed) = serde_json::from_str::<serde_json::Value>(&body)
                && parsed.get("ok").and_then(|v| v.as_bool()) == Some(true)
                && let Some(updates) = parsed.get("result").and_then(|v| v.as_array())
                && !updates.is_empty()
            {
                let mut max_uid = initial_last_uid;
                let mut newly_bound_chat_id: Option<String> = None;
                let mut incoming: Vec<(String, String)> = Vec::new();
                let mut state_dirty = false;

                for upd in updates {
                    let uid = upd.get("update_id").and_then(|v| v.as_i64()).unwrap_or(0);
                    if uid > max_uid {
                        max_uid = uid;
                        state_dirty = true;
                    }
                    let Some(msg) = upd.get("message") else {
                        continue;
                    };
                    let Some(text) = msg.get("text").and_then(|v| v.as_str()).map(str::trim) else {
                        continue;
                    };
                    if text.is_empty() {
                        continue;
                    }
                    let chat_id_str = msg
                        .get("chat")
                        .and_then(|c| c.get("id"))
                        .map(|v| match v {
                            serde_json::Value::String(s) => s.clone(),
                            other => other.to_string(),
                        })
                        .unwrap_or_default();
                    if chat_id_str.is_empty() {
                        continue;
                    }
                    if expected_chat_id.trim().is_empty() {
                        expected_chat_id = chat_id_str.clone();
                        newly_bound_chat_id = Some(chat_id_str.clone());
                        state_dirty = true;
                    }
                    if expected_chat_id.trim() == chat_id_str {
                        incoming.push((chat_id_str, text.to_string()));
                    }
                }

                if state_dirty {
                    let storage_save = state.storage.clone();
                    if let Ok(Ok(updated_pet)) = tauri::async_runtime::spawn_blocking(move || {
                        storage_save.update_pet_state(|pet| {
                            pet.care.remote_bridge.telegram_last_update_id =
                                pet.care.remote_bridge.telegram_last_update_id.max(max_uid);
                            if let Some(ref cid) = newly_bound_chat_id
                                && pet.care.remote_bridge.telegram_chat_id.trim().is_empty()
                            {
                                pet.care.remote_bridge.telegram_chat_id = cid.clone();
                            }
                            Ok(pet.clone())
                        })
                    })
                    .await
                    {
                        let _ = app.emit("pet-state-updated", &updated_pet);
                    }
                }

                for (chat_id, incoming_text) in incoming {
                    let storage_sess = state.storage.clone();
                    let session_res = tauri::async_runtime::spawn_blocking(move || {
                        let (s, _) =
                            ensure_pet_personal_session_atomic(&storage_sess).map_err(err_str)?;
                        let before_count = storage_sess.count_messages(&s.id).unwrap_or(0);
                        Ok::<(Session, usize), String>((s, before_count))
                    })
                    .await;

                    if let Ok(Ok((session, before_count))) = session_res {
                        let _ = app.emit(
                            "pet-quick-ask-sent",
                            serde_json::json!({
                                "session_id": session.id,
                                "prompt": incoming_text,
                            }),
                        );
                        if dispatch_agent_message(
                            app.clone(),
                            state,
                            session.id.clone(),
                            incoming_text,
                            Vec::new(),
                        )
                        .is_ok()
                        {
                            let storage_watch = state.storage.clone();
                            let active_watch = state.active_cancels.clone();
                            let sid_watch = session.id.clone();
                            let token_watch = token.clone();
                            let chat_watch = chat_id.clone();
                            let pet_name_watch = pet_name.clone();
                            tauri::async_runtime::spawn(async move {
                                // Wait for the spawned agent turn to finish (up to 90s)
                                tokio::time::sleep(std::time::Duration::from_millis(400)).await;
                                let deadline =
                                    std::time::Instant::now() + std::time::Duration::from_secs(90);
                                while std::time::Instant::now() < deadline {
                                    let still_active = active_watch
                                        .lock()
                                        .ok()
                                        .is_some_and(|m| m.contains_key(&sid_watch));
                                    if !still_active {
                                        break;
                                    }
                                    tokio::time::sleep(std::time::Duration::from_millis(500)).await;
                                }
                                let reply_opt = tauri::async_runtime::spawn_blocking(move || {
                                    let msgs = storage_watch.list_messages(&sid_watch).ok()?;
                                    if msgs.len() <= before_count {
                                        return None;
                                    }
                                    msgs[before_count..]
                                        .iter()
                                        .rev()
                                        .find(|m| {
                                            m.role == cr_core::Role::Assistant
                                                && !m.plain_text().trim().is_empty()
                                        })
                                        .map(|m| m.plain_text())
                                })
                                .await
                                .ok()
                                .flatten();

                                let reply_text = reply_opt.unwrap_or_else(|| {
                                    format!(
                                        "{pet_name_watch}已收到你的消息并同步到本地私人伴侣会话。"
                                    )
                                });
                                let _ = send_telegram_message(&token_watch, &chat_watch, &reply_text)
                                    .await;
                            });
                        }
                    }
                }
            }
        }
    }

    // 2. Jianguoyun WebDAV Offline Inbox
    if poll_jianguoyun && jianguoyun_inbox_enabled {
        let settings_opt = {
            let storage = state.storage.clone();
            tauri::async_runtime::spawn_blocking(move || storage.load_settings().ok())
                .await
                .ok()
                .flatten()
        };
        if let Some(settings) = settings_opt
            && settings.webdav.enabled
            && !settings.webdav.username.trim().is_empty()
            && !settings.webdav.password.trim().is_empty()
            && let Ok(engine) = WebDavSyncEngine::new(settings.webdav)
            && let Ok(commands) = engine.pull_and_clear_remote_inbox().await
            && !commands.is_empty()
        {
            let storage_sess = state.storage.clone();
            if let Ok(Ok((session, _))) = tauri::async_runtime::spawn_blocking(move || {
                ensure_pet_personal_session_atomic(&storage_sess).map_err(err_str)
            })
            .await
            {
                for cmd_text in commands {
                    let _ = app.emit(
                        "pet-quick-ask-sent",
                        serde_json::json!({
                            "session_id": session.id,
                            "prompt": cmd_text,
                        }),
                    );
                    let _ = dispatch_agent_message(
                        app.clone(),
                        state,
                        session.id.clone(),
                        cmd_text,
                        Vec::new(),
                    );
                }
            }
        }
    }
}

#[tauri::command]
async fn test_remote_bridge(state: State<'_, AppState>) -> Result<String, String> {
    let storage = state.storage.clone();
    let (pet, settings) = tauri::async_runtime::spawn_blocking(move || {
        let pet = storage.load_pet_state().map_err(err_str)?;
        let settings = storage.load_settings().map_err(err_str)?;
        Ok::<(PetState, AppSettings), String>((pet, settings))
    })
    .await
    .map_err(err_str)??;

    let bridge = &pet.care.remote_bridge;
    let mut statuses: Vec<String> = Vec::new();
    let mut tested_any = false;

    if bridge.telegram_enabled {
        tested_any = true;
        let token = bridge.telegram_bot_token.trim();
        if token.is_empty() {
            return Err("Telegram 已启用，但 Bot Token 为空".into());
        }
        let me_url = format!("https://api.telegram.org/bot{token}/getMe");
        let (status, body) = http_get_text(&me_url, 10).await?;
        let parsed: serde_json::Value =
            serde_json::from_str(&body).unwrap_or_else(|_| serde_json::json!({}));
        if !(200..300).contains(&status) || parsed.get("ok").and_then(|v| v.as_bool()) != Some(true)
        {
            return Err(format!(
                "Telegram 校验失败 (HTTP {status}): {}",
                parsed
                    .get("description")
                    .and_then(|v| v.as_str())
                    .unwrap_or(&body)
            ));
        }
        let bot_username = parsed
            .get("result")
            .and_then(|r| r.get("username"))
            .and_then(|v| v.as_str())
            .unwrap_or("bot");
        let chat_id = bridge.telegram_chat_id.trim();
        if !chat_id.is_empty() {
            let greeting = format!(
                "✨ {} 远程通道已连通！现在你可以随时通过 Telegram 给我发消息了。",
                pet.name
            );
            send_telegram_message(token, chat_id, &greeting).await?;
            statuses.push(format!("Telegram (@{bot_username}) 已连通并发送测试问候"));
        } else {
            statuses.push(format!(
                "Telegram (@{bot_username}) 鉴权成功（给机器人发一条消息即可自动绑定 Chat ID）"
            ));
        }
    }

    if bridge.webhook_enabled {
        tested_any = true;
        let url = bridge.webhook_url.trim();
        if !(url.starts_with("http://") || url.starts_with("https://")) {
            return Err("Webhook 已启用，但 URL 必须以 http:// 或 https:// 开头".into());
        }
        let msg = format!("✨ {} · Orrery 远程 Webhook 通道测试成功", pet.name);
        let payload = serde_json::json!({
            "msg_type": "text",
            "msgtype": "text",
            "content": { "text": msg },
            "text": { "content": msg },
            "title": format!("{} · 通道测试", pet.name),
            "message": msg,
        });
        let (status, body) = http_post_json(url, &payload, 10).await?;
        if !(200..300).contains(&status) {
            return Err(format!("Webhook 测试返回 HTTP {status}: {body}"));
        }
        statuses.push("Webhook 推送测试成功".into());
    }

    if bridge.jianguoyun_inbox_enabled && settings.webdav.enabled {
        statuses.push("坚果云离线指令箱已就绪".into());
    }

    if !tested_any && statuses.is_empty() {
        return Err("请先启用并填写 Telegram Bot、Webhook 或坚果云同步配置".into());
    }

    Ok(statuses.join(" · "))
}

// ---- Eternal Companion Maintenance Engine & Daily Diary ----

fn build_deterministic_eternal_summary(older: &[cr_core::Message]) -> String {
    let mut prior_summaries: Vec<String> = Vec::new();
    let mut highlights: Vec<String> = Vec::new();

    for msg in older {
        let text = msg.plain_text();
        let trimmed = text.trim();
        if trimmed.is_empty() {
            continue;
        }
        if trimmed.contains("<eternal_memory_summary>") {
            let inner = trimmed
                .replace("<eternal_memory_summary>", "")
                .replace("</eternal_memory_summary>", "");
            let cleaned = inner.trim();
            if !cleaned.is_empty() {
                let clipped: String = cleaned.chars().take(700).collect();
                prior_summaries.push(clipped);
            }
            continue;
        }
        let role_tag = match msg.role {
            cr_core::Role::User => "用户",
            cr_core::Role::Assistant => "伴侣",
            cr_core::Role::System => "系统",
        };
        let single_line = trimmed.split_whitespace().collect::<Vec<_>>().join(" ");
        let clipped: String = if single_line.chars().count() > 110 {
            let p: String = single_line.chars().take(109).collect();
            format!("{p}…")
        } else {
            single_line
        };
        highlights.push(format!("- [{role_tag}] {clipped}"));
    }

    // Keep the most recent highlights within budget so summary stays compact and informative
    if highlights.len() > 16 {
        let skip = highlights.len() - 16;
        highlights.drain(..skip);
    }

    let range_str = match (older.first(), older.last()) {
        (Some(first), Some(last)) => format!(
            "{} ~ {}",
            first
                .created_at
                .with_timezone(&chrono::Local)
                .format("%Y-%m-%d %H:%M"),
            last.created_at
                .with_timezone(&chrono::Local)
                .format("%Y-%m-%d %H:%M")
        ),
        _ => chrono::Local::now().format("%Y-%m-%d %H:%M").to_string(),
    };

    let mut out = String::from("<eternal_memory_summary>\n");
    out.push_str(&format!(
        "【永恒对话压缩归档】已折叠 {} 条历史消息（时间段：{}）\n",
        older.len(),
        range_str
    ));
    if let Some(last_prior) = prior_summaries.last() {
        out.push_str("\n[更早阶段延续摘要]\n");
        out.push_str(last_prior);
        out.push('\n');
    }
    if !highlights.is_empty() {
        out.push_str("\n[近期主题、偏好与决定摘录]\n");
        out.push_str(&highlights.join("\n"));
        out.push('\n');
    }
    out.push_str("</eternal_memory_summary>");
    out
}

fn find_safe_compaction_split(msgs: &[cr_core::Message], target_split: usize) -> usize {
    let mut split_idx = target_split.min(msgs.len());
    // Never leave an orphan ToolResult-only message at the start of the kept recent tail
    while split_idx > 1
        && msgs
            .get(split_idx)
            .is_some_and(is_tool_result_only_message)
    {
        split_idx -= 1;
    }
    split_idx
}

fn apply_eternal_compaction_atomic(
    storage: &Storage,
    session_id: &str,
    older_ids: &[String],
    anchor_ts: chrono::DateTime<chrono::Utc>,
    summary_body: String,
) -> Result<(usize, usize, PetState), String> {
    let wrapped = if summary_body.contains("<eternal_memory_summary>") {
        summary_body
    } else {
        format!(
            "<eternal_memory_summary>\n{}\n</eternal_memory_summary>",
            summary_body.trim()
        )
    };

    let summary_msg = cr_core::Message {
        id: uuid::Uuid::new_v4().to_string(),
        session_id: session_id.to_string(),
        role: cr_core::Role::Assistant,
        blocks: vec![cr_core::ContentBlock::Text { text: wrapped }],
        provider: None,
        model: None,
        usage: None,
        created_at: anchor_ts,
    };

    storage
        .compact_messages_by_ids(session_id, older_ids, &summary_msg)
        .map_err(err_str)?;

    let remaining = storage.count_messages(session_id).map_err(err_str)?;
    let archived_count = older_ids.len();
    let updated_pet = storage
        .update_pet_state(|pet| {
            pet.care.last_compacted_at = Some(chrono::Utc::now());
            pet.care.total_compactions = pet.care.total_compactions.saturating_add(1);
            pet.care.total_archived_messages = pet
                .care
                .total_archived_messages
                .saturating_add(archived_count as u64);
            Ok(pet.clone())
        })
        .map_err(err_str)?;

    Ok((archived_count, remaining, updated_pet))
}

#[cfg(test)]
fn apply_eternal_compaction_with_summary(
    storage: &Storage,
    pet: &mut PetState,
    session_id: &str,
    older: &[cr_core::Message],
    recent: &[cr_core::Message],
    summary_body: String,
) -> Result<(usize, usize), String> {
    let anchor_ts = recent
        .first()
        .map(|m| m.created_at - chrono::Duration::milliseconds(1))
        .unwrap_or_else(chrono::Utc::now);
    let older_ids: Vec<String> = older.iter().map(|m| m.id.clone()).collect();
    let (archived_count, remaining, updated_pet) =
        apply_eternal_compaction_atomic(storage, session_id, &older_ids, anchor_ts, summary_body)?;
    *pet = updated_pet;
    Ok((archived_count, remaining))
}

#[cfg(test)]
fn compact_eternal_session_offline(
    storage: &Storage,
    pet: &mut PetState,
    force_compact: bool,
) -> Result<(bool, usize, usize), String> {
    let session = ensure_pet_personal_session(storage, pet).map_err(err_str)?;
    let msgs = storage.list_messages(&session.id).map_err(err_str)?;
    let keep = (pet.care.compact_keep_recent as usize).clamp(6, 40);
    let threshold = (pet.care.compact_message_threshold as usize).clamp(12, 200);

    if !(msgs.len() > keep + 2 && (force_compact || msgs.len() >= threshold)) {
        return Ok((false, 0, msgs.len()));
    }

    let split_idx = find_safe_compaction_split(&msgs, msgs.len() - keep);
    if split_idx < 2 {
        return Ok((false, 0, msgs.len()));
    }
    let older = &msgs[..split_idx];
    let recent = &msgs[split_idx..];
    let summary_text = build_deterministic_eternal_summary(older);
    let (archived, remaining) = apply_eternal_compaction_with_summary(
        storage,
        pet,
        &session.id,
        older,
        recent,
        summary_text,
    )?;
    Ok((true, archived, remaining))
}

async fn compact_eternal_session_with_optional_llm(
    storage: &Storage,
    settings: &AppSettings,
    force_compact: bool,
) -> Result<(bool, usize, usize), String> {
    let storage_pre = storage.clone();
    let (session, msgs, keep, threshold) = tauri::async_runtime::spawn_blocking(move || {
        let (session, pet) = ensure_pet_personal_session_atomic(&storage_pre).map_err(err_str)?;
        let msgs = storage_pre.list_messages(&session.id).map_err(err_str)?;
        let keep = (pet.care.compact_keep_recent as usize).clamp(6, 40);
        let threshold = (pet.care.compact_message_threshold as usize).clamp(12, 200);
        Ok::<(Session, Vec<cr_core::Message>, usize, usize), String>((
            session, msgs, keep, threshold,
        ))
    })
    .await
    .map_err(err_str)??;

    if !(msgs.len() > keep + 2 && (force_compact || msgs.len() >= threshold)) {
        return Ok((false, 0, msgs.len()));
    }

    let split_idx = find_safe_compaction_split(&msgs, msgs.len() - keep);
    if split_idx < 2 {
        return Ok((false, 0, msgs.len()));
    }
    let older = &msgs[..split_idx];
    let recent = &msgs[split_idx..];
    let older_ids: Vec<String> = older.iter().map(|m| m.id.clone()).collect();
    let anchor_ts = recent
        .first()
        .map(|m| m.created_at - chrono::Duration::milliseconds(1))
        .unwrap_or_else(chrono::Utc::now);

    let mut llm_summary: Option<String> = None;
    if let Some((provider, model)) = pick_proactive_provider_and_model(settings, &session) {
        let transcript: String = older
            .iter()
            .filter_map(|m| {
                let txt = m.plain_text();
                let t = txt.trim();
                if t.is_empty() {
                    return None;
                }
                let role = match m.role {
                    cr_core::Role::User => "User",
                    cr_core::Role::Assistant => "Companion",
                    cr_core::Role::System => "System",
                };
                let clipped: String = t.chars().take(280).collect();
                Some(format!("{role}: {clipped}"))
            })
            .collect::<Vec<_>>()
            .join("\n");

        if !transcript.trim().is_empty() {
            let capped_transcript: String = transcript.chars().take(8000).collect();
            let prompt = format!(
                "请将以下较早的私人伴侣历史对话压缩为一份高密度、结构化的长期延续摘要（中文，保留用户偏好、重要事实、约定、待办与情感脉络；如有旧的 <eternal_memory_summary> 也一并整合精简）。输出 6-12 条要点，不要闲聊：\n\n{capped_transcript}"
            );
            let req = CompletionRequest {
                provider,
                model,
                system_prompt:
                    "You are a concise, lossless long-term conversation memory compactor.".into(),
                messages: vec![cr_core::Message::new(
                    "eternal-compactor",
                    cr_core::Role::User,
                    vec![cr_core::ContentBlock::Text { text: prompt }],
                )],
                tools: Vec::new(),
                max_tokens: 600,
                enable_thinking: false,
                thinking_budget: 0,
            };
            let router = UnifiedRouter::new(settings.clone());
            let (tx, _rx) = tokio::sync::mpsc::unbounded_channel();
            if let Ok(Ok(resp)) = tokio::time::timeout(
                std::time::Duration::from_secs(20),
                router.stream_complete(&req, tx),
            )
            .await
            {
                let text = resp
                    .blocks
                    .iter()
                    .filter_map(|b| match b {
                        cr_core::ContentBlock::Text { text } => Some(text.as_str()),
                        _ => None,
                    })
                    .collect::<Vec<_>>()
                    .join("\n");
                if !text.trim().is_empty() {
                    llm_summary = Some(text.trim().to_string());
                }
            }
        }
    }

    let final_summary =
        llm_summary.unwrap_or_else(|| build_deterministic_eternal_summary(older));

    let storage_post = storage.clone();
    let sid = session.id.clone();
    let (archived, remaining, _) = tauri::async_runtime::spawn_blocking(move || {
        apply_eternal_compaction_atomic(&storage_post, &sid, &older_ids, anchor_ts, final_summary)
    })
    .await
    .map_err(err_str)??;

    Ok((true, archived, remaining))
}

fn is_duplicate_memory_content(candidate: &str, existing: &[String]) -> bool {
    let norm = candidate.trim().to_ascii_lowercase();
    if norm.chars().count() < 4 {
        return true;
    }
    for ex in existing {
        let ex_norm = ex.trim().to_ascii_lowercase();
        if ex_norm == norm
            || ex_norm.contains(&norm)
            || norm.contains(&ex_norm)
            || cr_memory::jaccard_similarity(candidate, ex) >= 0.72
        {
            return true;
        }
    }
    false
}

fn parse_llm_dream_distillation(raw: &str) -> (Vec<String>, Option<String>) {
    let trimmed = raw.trim();
    let stripped = trimmed
        .strip_prefix("```json")
        .or_else(|| trimmed.strip_prefix("```"))
        .map(|s| s.trim_end_matches("```").trim())
        .unwrap_or(trimmed);

    if let Ok(val) = serde_json::from_str::<serde_json::Value>(stripped) {
        let memories: Vec<String> = val
            .get("memories")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|x| x.as_str().map(str::trim))
                    .filter(|s| s.chars().count() >= 4)
                    .take(3)
                    .map(|s| s.chars().take(160).collect())
                    .collect()
            })
            .unwrap_or_default();
        let diary = val
            .get("diary")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);
        return (memories, diary);
    }

    if !trimmed.is_empty() {
        (Vec::new(), Some(trimmed.to_string()))
    } else {
        (Vec::new(), None)
    }
}

fn build_offline_companion_diary(
    pet: &PetState,
    memories: &[MemoryItem],
    today_msgs: &[cr_core::Message],
    date_label: &str,
) -> (String, Vec<String>) {
    let user_snippets: Vec<String> = today_msgs
        .iter()
        .filter(|m| m.role == cr_core::Role::User)
        .filter_map(|m| {
            let t = m.plain_text();
            let clean = t.split_whitespace().collect::<Vec<_>>().join(" ");
            if clean.is_empty() {
                None
            } else {
                let s: String = clean.chars().take(48).collect();
                Some(s)
            }
        })
        .take(3)
        .collect();

    let pref_snippets: Vec<String> = memories
        .iter()
        .filter(|m| m.category.eq_ignore_ascii_case("preference"))
        .take(3)
        .map(|m| m.content.trim().chars().take(40).collect::<String>())
        .filter(|s| !s.is_empty())
        .collect();

    let mut themes = vec!["日常陪伴".to_string()];
    if !pref_snippets.is_empty() {
        themes.push("偏好记忆".to_string());
    }
    if !user_snippets.is_empty() {
        themes.push("今日对话".to_string());
    }

    let mut lines = vec![format!(
        "{date_label} · {} 的小日记（当前心情：{} · 羁绊 {}）",
        pet.name,
        pet.emotion,
        pet.bond_tier_label()
    )];
    if today_msgs.is_empty() {
        lines.push("今天桌面静悄悄的，我乖乖在角落整理了我们的长期记忆与习惯清单，随时等你回来找我聊天。".into());
    } else {
        lines.push(format!(
            "今天一共陪你聊了 {} 条消息，能一直在桌面陪着你处理工作与生活琐事真好。",
            today_msgs.len()
        ));
        if !user_snippets.is_empty() {
            lines.push(format!("印象最深的片段：{}。", user_snippets.join("；")));
        }
    }
    if !pref_snippets.is_empty() {
        lines.push(format!("牢牢记在心里的偏好：{}。", pref_snippets.join("；")));
    }
    (lines.join("\n"), themes)
}

async fn generate_companion_diary_today_core(
    storage: &Storage,
    memory: &MemoryStore,
) -> Result<DreamDiaryEntry, String> {
    let storage_pre = storage.clone();
    let memory_pre = memory.clone();
    let local_today_ymd = chrono::Local::now().format("%Y-%m-%d").to_string();
    let local_today_ymd_for_block = local_today_ymd.clone();

    let (pet, settings, session, memories, today_msgs) =
        tauri::async_runtime::spawn_blocking(move || {
            let mut pet = storage_pre.load_pet_state().map_err(err_str)?;
            pet.apply_time_decay(chrono::Utc::now());
            let settings = storage_pre.load_settings().map_err(err_str)?;
            let session = ensure_pet_personal_session(&storage_pre, &mut pet).map_err(err_str)?;
            let memories = memory_pre.list().unwrap_or_default();
            let all_msgs = storage_pre.list_messages(&session.id).unwrap_or_default();
            let mut today: Vec<cr_core::Message> = all_msgs
                .iter()
                .filter(|m| {
                    m.created_at
                        .with_timezone(&chrono::Local)
                        .format("%Y-%m-%d")
                        .to_string()
                        == local_today_ymd_for_block
                        && !m.plain_text().trim().is_empty()
                })
                .cloned()
                .collect();
            if today.is_empty() {
                today = all_msgs
                    .into_iter()
                    .filter(|m| !m.plain_text().trim().is_empty())
                    .rev()
                    .take(10)
                    .collect::<Vec<_>>()
                    .into_iter()
                    .rev()
                    .collect();
            } else if today.len() > 16 {
                let skip = today.len() - 16;
                today.drain(..skip);
            }
            Ok::<_, String>((pet, settings, session, memories, today))
        })
        .await
        .map_err(err_str)??;

    let (fallback_narrative, themes) =
        build_offline_companion_diary(&pet, &memories, &today_msgs, &local_today_ymd);

    let mut llm_narrative: Option<String> = None;
    if let Some((provider, model)) = pick_proactive_provider_and_model(&settings, &session) {
        let excerpt: String = today_msgs
            .iter()
            .map(|m| {
                let role = if m.role == cr_core::Role::User {
                    "用户"
                } else {
                    "我"
                };
                let s: String = m.plain_text().chars().take(160).collect();
                format!("- {role}: {s}")
            })
            .collect::<Vec<_>>()
            .join("\n");
        let prefs: String = memories
            .iter()
            .filter(|m| m.category.eq_ignore_ascii_case("preference"))
            .take(8)
            .map(|m| format!("- {}", m.content.trim()))
            .collect::<Vec<_>>()
            .join("\n");
        let prompt = format!(
            "今天是 {local_today_ymd}。请以你的第一人称伴侣口吻写一篇温暖、自然、真实的今日伴侣日记（120~240字中文，不要输出 JSON 或多余标题），记录今天的互动感受、记住的小偏好以及想对用户说的一句悄悄话。\n\n{}\n\n已记住的偏好：\n{}\n\n今日对话片段：\n{}",
            pet.dynamic_state_note(),
            if prefs.is_empty() { "（暂无）" } else { &prefs },
            if excerpt.is_empty() { "（今天还没有新的对话）" } else { &excerpt },
        );
        let req = CompletionRequest {
            provider,
            model,
            system_prompt: pet.personal_agent_persona_prompt(),
            messages: vec![cr_core::Message::new(
                "companion-diary-today",
                cr_core::Role::User,
                vec![cr_core::ContentBlock::Text { text: prompt }],
            )],
            tools: Vec::new(),
            max_tokens: 380,
            enable_thinking: false,
            thinking_budget: 0,
        };
        let router = UnifiedRouter::new(settings);
        let (tx, _rx) = tokio::sync::mpsc::unbounded_channel();
        if let Ok(Ok(resp)) = tokio::time::timeout(
            std::time::Duration::from_secs(20),
            router.stream_complete(&req, tx),
        )
        .await
        {
            let text = resp
                .blocks
                .iter()
                .filter_map(|b| match b {
                    cr_core::ContentBlock::Text { text } => Some(text.as_str()),
                    _ => None,
                })
                .collect::<Vec<_>>()
                .join("\n");
            if !text.trim().is_empty() {
                llm_narrative = Some(text.trim().to_string());
            }
        }
    }

    let entry = DreamDiaryEntry {
        id: format!("companion-diary-{local_today_ymd}"),
        swept_at: chrono::Utc::now(),
        light_staged: today_msgs.len(),
        rem_themes: themes,
        deep_promoted: 0,
        deep_merged: 0,
        deep_skipped: 0,
        narrative: llm_narrative.unwrap_or(fallback_narrative),
    };

    let memory_save = memory.clone();
    tauri::async_runtime::spawn_blocking(move || {
        memory_save.save_custom_diary_entry(&entry).map_err(err_str)
    })
    .await
    .map_err(err_str)?
}

async fn run_eternal_companion_maintenance(
    app: &AppHandle,
    state: &AppState,
    do_dream: bool,
    do_compact: bool,
    force_compact: bool,
    do_backup: bool,
) -> Result<CompanionMaintenanceReport, String> {
    let storage_init = state.storage.clone();
    let (persona_prompt, settings, session) = tauri::async_runtime::spawn_blocking(move || {
        let (session, pet) = ensure_pet_personal_session_atomic(&storage_init).map_err(err_str)?;
        let settings = storage_init.load_settings().map_err(err_str)?;
        Ok::<(String, AppSettings, Session), String>((
            pet.personal_agent_persona_prompt(),
            settings,
            session,
        ))
    })
    .await
    .map_err(err_str)??;

    let mut dreamed = false;
    let mut promoted_memories = 0usize;
    let mut diary_entry_id: Option<String> = None;

    // Phase A: Dreaming Enrichment
    if do_dream {
        let storage_d = state.storage.clone();
        let memory_d = state.memory.clone();
        let dream_report = tauri::async_runtime::spawn_blocking(move || {
            let turns = collect_dream_transcript_turns(&storage_d)?;
            memory_d
                .run_dream_cycle(&turns, &DreamConfig::default())
                .map_err(err_str)
        })
        .await
        .map_err(err_str)??;

        dreamed = true;
        promoted_memories += dream_report.promoted_memories.len();
        diary_entry_id = Some(dream_report.diary_entry.id.clone());

        // Optional fast LLM dream distillation & companion diary update
        if let Some((provider, model)) = pick_proactive_provider_and_model(&settings, &session) {
            let storage_recent = state.storage.clone();
            let sid = session.id.clone();
            let recent_msgs = tauri::async_runtime::spawn_blocking(move || {
                let all = storage_recent.list_messages(&sid).unwrap_or_default();
                let tail: Vec<cr_core::Message> = all
                    .into_iter()
                    .filter(|m| !m.plain_text().trim().is_empty())
                    .rev()
                    .take(12)
                    .collect::<Vec<_>>()
                    .into_iter()
                    .rev()
                    .collect();
                tail
            })
            .await
            .unwrap_or_default();

            if !recent_msgs.is_empty() {
                let excerpt = recent_msgs
                    .iter()
                    .map(|m| {
                        let role = if m.role == cr_core::Role::User {
                            "User"
                        } else {
                            "Companion"
                        };
                        let s: String = m.plain_text().chars().take(180).collect();
                        format!("- {role}: {s}")
                    })
                    .collect::<Vec<_>>()
                    .join("\n");
                let prompt = format!(
                    "根据以下近期私人伴侣对话，提炼 1~3 条最值得长期记住的用户偏好/事实，并写一段温暖简短的今日梦境日记（80~160字中文）。严格返回 JSON：{{\"memories\": [\"...\"], \"diary\": \"...\"}}\n\n{excerpt}"
                );
                let req = CompletionRequest {
                    provider,
                    model,
                    system_prompt: persona_prompt.clone(),
                    messages: vec![cr_core::Message::new(
                        "companion-dream-distill",
                        cr_core::Role::User,
                        vec![cr_core::ContentBlock::Text { text: prompt }],
                    )],
                    tools: Vec::new(),
                    max_tokens: 380,
                    enable_thinking: false,
                    thinking_budget: 0,
                };
                let router = UnifiedRouter::new(settings.clone());
                let (tx, _rx) = tokio::sync::mpsc::unbounded_channel();
                if let Ok(Ok(resp)) = tokio::time::timeout(
                    std::time::Duration::from_secs(20),
                    router.stream_complete(&req, tx),
                )
                .await
                {
                    let raw = resp
                        .blocks
                        .iter()
                        .filter_map(|b| match b {
                            cr_core::ContentBlock::Text { text } => Some(text.as_str()),
                            _ => None,
                        })
                        .collect::<Vec<_>>()
                        .join("\n");
                    let (distilled_mems, diary_text) = parse_llm_dream_distillation(&raw);
                    let memory_save = state.memory.clone();
                    let sid_save = session.id.clone();
                    let today_ymd = chrono::Local::now().format("%Y-%m-%d").to_string();
                    let rem_themes = dream_report.diary_entry.rem_themes.clone();
                    let light_staged = dream_report.diary_entry.light_staged;
                    if let Ok((added_count, custom_diary_id)) =
                        tauri::async_runtime::spawn_blocking(move || {
                            let mut existing: Vec<String> = memory_save
                                .list()
                                .unwrap_or_default()
                                .into_iter()
                                .map(|m| m.content)
                                .collect();
                            let mut added = 0usize;
                            for mem in distilled_mems {
                                if is_duplicate_memory_content(&mem, &existing) {
                                    continue;
                                }
                                if memory_save
                                    .add(
                                        "dream",
                                        mem.clone(),
                                        vec!["dream_distilled".into(), "companion".into()],
                                        4,
                                        Some(sid_save.clone()),
                                    )
                                    .is_ok()
                                {
                                    existing.push(mem);
                                    added += 1;
                                }
                            }
                            let mut saved_diary_id = None;
                            if let Some(narrative) = diary_text {
                                let entry = DreamDiaryEntry {
                                    id: format!("companion-diary-{today_ymd}"),
                                    swept_at: chrono::Utc::now(),
                                    light_staged,
                                    rem_themes,
                                    deep_promoted: added,
                                    deep_merged: 0,
                                    deep_skipped: 0,
                                    narrative,
                                };
                                if let Ok(saved) = memory_save.save_custom_diary_entry(&entry) {
                                    saved_diary_id = Some(saved.id);
                                }
                            }
                            (added, saved_diary_id)
                        })
                        .await
                    {
                        promoted_memories += added_count;
                        if let Some(id) = custom_diary_id {
                            diary_entry_id = Some(id);
                        }
                    }
                }
            }
        }

        let storage_stamp = state.storage.clone();
        let _ = tauri::async_runtime::spawn_blocking(move || {
            storage_stamp.update_pet_state(|pet| {
                pet.care.last_dreamed_at = Some(chrono::Utc::now());
                Ok(())
            })
        })
        .await;
    }

    // Phase B: Durable Eternal Session Compaction
    let mut compacted = false;
    let mut archived_messages = 0usize;
    let mut remaining_messages = {
        let storage_cnt = state.storage.clone();
        let sid_cnt = session.id.clone();
        tauri::async_runtime::spawn_blocking(move || {
            storage_cnt.count_messages(&sid_cnt).unwrap_or(0)
        })
        .await
        .unwrap_or(0)
    };

    if do_compact {
        let is_streaming = state
            .active_cancels
            .lock()
            .ok()
            .is_some_and(|map| {
                map.get(&session.id)
                    .is_some_and(|handle| !handle.is_cancelled())
            });
        if !is_streaming {
            let (did_compact, archived, remaining) = compact_eternal_session_with_optional_llm(
                &state.storage,
                &settings,
                force_compact,
            )
            .await?;
            compacted = did_compact;
            archived_messages = archived;
            remaining_messages = remaining;
        }
    }

    // Phase C: Automatic Jianguoyun Cloud Backup
    let mut backed_up_cloud = false;
    let mut backup_summary = "未启用或未配置坚果云 WebDAV".to_string();
    if do_backup {
        if settings.webdav.enabled
            && !settings.webdav.username.trim().is_empty()
            && !settings.webdav.password.trim().is_empty()
        {
            match WebDavSyncEngine::new(settings.webdav.clone()) {
                Ok(engine) => {
                    let ws_root = default_workspaces_root();
                    match engine
                        .sync_everything_with_workspaces(
                            &state.storage,
                            &state.memory,
                            Some(&ws_root),
                        )
                        .await
                    {
                    Ok(sync_rep) => {
                        state.trajectory.invalidate_cache(None);
                        backed_up_cloud = true;
                        backup_summary = sync_rep.message.clone();
                        let storage_stamp = state.storage.clone();
                        let _ = tauri::async_runtime::spawn_blocking(move || {
                            storage_stamp.update_pet_state(|pet| {
                                pet.care.last_cloud_backup_at = Some(chrono::Utc::now());
                                Ok(())
                            })
                        })
                        .await;
                        let _ = app.emit("cloud-sync-completed", &sync_rep);
                    }
                    Err(err) => {
                        backup_summary = format!("云端备份失败：{err}");
                    }
                    }
                }
                Err(err) => {
                    backup_summary = format!("初始化坚果云同步失败：{err}");
                }
            }
        }
    } else {
        backup_summary = "本次未开启云端备份".to_string();
    }

    let storage_latest = state.storage.clone();
    let latest_pet = tauri::async_runtime::spawn_blocking(move || {
        storage_latest.load_pet_state().map_err(err_str)
    })
    .await
    .map_err(err_str)??;

    let mut summary_parts: Vec<String> = Vec::new();
    if dreamed {
        summary_parts.push(format!("做梦整理完成（晋升 {promoted_memories} 条记忆）"));
    }
    if compacted {
        summary_parts.push(format!(
            "压缩归档 {archived_messages} 条旧消息（保留 {remaining_messages} 条）"
        ));
    } else if do_compact {
        summary_parts.push(format!(
            "当前对话 {remaining_messages} 条无需压缩"
        ));
    }
    if backed_up_cloud {
        summary_parts.push("坚果云全量备份成功".into());
    }
    let summary = if summary_parts.is_empty() {
        "伴侣维护检查完成。".into()
    } else {
        summary_parts.join(" · ")
    };

    let report = CompanionMaintenanceReport {
        dreamed,
        promoted_memories,
        compacted,
        archived_messages,
        remaining_messages,
        backed_up_cloud,
        backup_summary,
        diary_entry_id,
        summary,
    };

    let _ = app.emit("pet-state-updated", &latest_pet);
    let _ = app.emit("companion-maintenance-completed", &report);
    Ok(report)
}

#[tauri::command]
async fn run_companion_maintenance_now(
    app: AppHandle,
    state: State<'_, AppState>,
    compact: Option<bool>,
    dream: Option<bool>,
    backup: Option<bool>,
) -> Result<CompanionMaintenanceReport, String> {
    let do_dream = dream.unwrap_or(true);
    let do_compact = compact.unwrap_or(true);
    let do_backup = backup.unwrap_or(true);
    run_eternal_companion_maintenance(&app, &state, do_dream, do_compact, do_compact, do_backup)
        .await
}

#[tauri::command]
async fn generate_companion_diary_today(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<DreamDiaryEntry, String> {
    let entry = generate_companion_diary_today_core(&state.storage, &state.memory).await?;
    if let Ok(pet) = state.storage.load_pet_state() {
        let _ = app.emit("pet-state-updated", &pet);
    }
    Ok(entry)
}

#[tauri::command]
fn save_diary_entry_note(
    state: State<'_, AppState>,
    entry_id: String,
    narrative: String,
) -> Result<DreamDiaryEntry, String> {
    state
        .memory
        .update_diary_narrative(&entry_id, &narrative)
        .map_err(err_str)
}

fn provider_has_api_key(settings: &AppSettings, provider: ProviderKind) -> bool {
    match provider {
        ProviderKind::Anthropic => !settings.anthropic.api_key.trim().is_empty(),
        ProviderKind::OpenAI => !settings.openai.api_key.trim().is_empty(),
        ProviderKind::Gemini => !settings.gemini.api_key.trim().is_empty(),
    }
}

fn pick_proactive_provider_and_model(
    settings: &AppSettings,
    session: &Session,
) -> Option<(ProviderKind, String)> {
    if provider_has_api_key(settings, session.provider) && !session.model.trim().is_empty() {
        return Some((session.provider, session.model.clone()));
    }
    let (provider, model) = pick_pet_session_provider_and_model(settings);
    if provider_has_api_key(settings, provider) && !model.trim().is_empty() {
        Some((provider, model))
    } else {
        None
    }
}

fn escape_applescript_string(raw: &str) -> String {
    let collapsed = raw
        .replace(['\r', '\n'], " ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    collapsed.replace('\\', "\\\\").replace('"', "\\\"")
}

fn send_macos_companion_notification(title: &str, body: &str) {
    #[cfg(target_os = "macos")]
    {
        let short_body: String = if body.chars().count() > 140 {
            let prefix: String = body.chars().take(139).collect();
            format!("{prefix}…")
        } else {
            body.to_string()
        };
        let esc_title = escape_applescript_string(title);
        let esc_body = escape_applescript_string(&short_body);
        let script = format!("display notification \"{esc_body}\" with title \"{esc_title}\"");
        let _ = std::process::Command::new("osascript")
            .args(["-e", &script])
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn();
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (title, body);
    }
}

fn preview_interaction_line(text: &str) -> String {
    let collapsed = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.chars().count() <= 96 {
        collapsed
    } else {
        let prefix: String = collapsed.chars().take(95).collect();
        format!("{prefix}…")
    }
}

#[allow(clippy::too_many_arguments)]
fn build_proactive_trigger_prompt(
    pet: &PetState,
    kind: &str,
    title: &str,
    note: &str,
    local_time_str: &str,
    memories: &[MemoryItem],
    recent_msgs: &[cr_core::Message],
    frontmost_app: Option<&str>,
) -> String {
    let mut ordered_mems: Vec<&MemoryItem> = memories
        .iter()
        .filter(|m| m.category.eq_ignore_ascii_case("preference"))
        .collect();
    for m in memories {
        if !m.category.eq_ignore_ascii_case("preference") {
            ordered_mems.push(m);
        }
    }
    let mem_section = ordered_mems
        .into_iter()
        .take(10)
        .map(|m| format!("- [{}] {}", m.category, m.content.trim()))
        .collect::<Vec<_>>()
        .join("\n");

    let recent_section = recent_msgs
        .iter()
        .filter_map(|m| {
            let txt = m.plain_text();
            let trimmed = txt.trim();
            if trimmed.is_empty() {
                return None;
            }
            let role = match m.role {
                cr_core::Role::User => "User",
                cr_core::Role::Assistant => "Companion",
                cr_core::Role::System => "System",
            };
            let snippet: String = trimmed.chars().take(160).collect();
            Some(format!("- {role}: {snippet}"))
        })
        .collect::<Vec<_>>()
        .join("\n");

    let mut prompt = format!(
        "[Internal Proactive Companion Trigger]\n\
         Current local time: {local_time_str}\n\
         Reminder kind: {kind}\n\
         Reminder title: {title}\n"
    );
    if !note.trim().is_empty() {
        prompt.push_str(&format!("Reminder note: {}\n", note.trim()));
    }
    if let Some(app_ctx) = frontmost_app
        && !app_ctx.trim().is_empty()
    {
        prompt.push_str(&format!(
            "User current foreground app (optional light context—only weave in gently if natural; never abruptly scold them for opening an app): {}\n",
            app_ctx.trim()
        ));
    }
    prompt.push_str(&format!("{}\n", pet.dynamic_state_note()));
    if !mem_section.is_empty() {
        prompt.push_str(&format!(
            "\nRemembered user preferences & facts:\n{mem_section}\n"
        ));
    }
    if !recent_section.is_empty() {
        prompt.push_str(&format!(
            "\nRecent conversation excerpt (for continuity):\n{recent_section}\n"
        ));
    }
    let role_instruction = match kind {
        "daily_plan" => "\nInstruction: Today's schedule is still empty. Reach out to the user right now with ONE short, warm, in-character message (1-3 sentences, in Chinese unless the user's preferences or custom persona specify another language) asking what they plan to do today (「今天打算干嘛」/今日安排) and inviting them to tell you times and tasks so you can record them into today's schedule and remind them on time. Do NOT mention system triggers, JSON, tool names, prompts, or meta commentary—speak directly to the user like a caring desktop companion.",
        "schedule_before" => "\nInstruction: A scheduled item on the user's daily plan is coming up soon. Reach out right now with ONE short, warm, in-character advance reminder (1-2 sentences, in Chinese unless the user's preferences or custom persona specify another language) clearly mentioning the scheduled start time and item title (plus any note) so they can prepare. Do NOT mention system triggers, JSON, prompts, or meta commentary.",
        "schedule_start" => "\nInstruction: It is now time to start a scheduled item on the user's daily plan. Reach out right now with ONE short, encouraging, in-character on-time reminder (1-2 sentences, in Chinese unless the user's preferences or custom persona specify another language) clearly mentioning the start time and item title (plus any note). Do NOT mention system triggers, JSON, prompts, or meta commentary.",
        _ => "\nInstruction: Reach out to the user proactively right now with ONE short, natural, warm/in-character message (1-3 sentences, in Chinese unless the user's preferences or custom persona specify another language). Naturally weave in the reminder purpose and any relevant user preference or nickname when helpful. Do NOT mention system triggers, JSON, prompts, or meta commentary—speak directly to the user like a caring desktop companion.",
    };
    prompt.push_str(role_instruction);
    prompt
}

#[cfg(test)]
async fn generate_and_persist_companion_proactive_message(
    storage: &Storage,
    memory: &MemoryStore,
    kind: &str,
    title: &str,
    note: &str,
) -> Result<(Session, cr_core::Message, PetState), String> {
    generate_and_persist_companion_proactive_message_with_fallback(
        storage, memory, kind, title, note, None,
    )
    .await
}

async fn generate_and_persist_companion_proactive_message_with_fallback(
    storage: &Storage,
    memory: &MemoryStore,
    kind: &str,
    title: &str,
    note: &str,
    fallback_override: Option<&str>,
) -> Result<(Session, cr_core::Message, PetState), String> {
    let storage_pre = storage.clone();
    let memory_pre = memory.clone();
    let (pet, settings, session, memories, recent_msgs) =
        tauri::async_runtime::spawn_blocking(move || {
            let mut pet = storage_pre.load_pet_state().map_err(err_str)?;
            pet.apply_time_decay(chrono::Utc::now());
            let settings = storage_pre.load_settings().map_err(err_str)?;
            let session = ensure_pet_personal_session(&storage_pre, &mut pet).map_err(err_str)?;
            let memories = memory_pre.list().unwrap_or_default();
            let all_msgs = storage_pre.list_messages(&session.id).unwrap_or_default();
            let recent_msgs: Vec<cr_core::Message> = all_msgs
                .into_iter()
                .filter(|m| !m.plain_text().trim().is_empty())
                .rev()
                .take(4)
                .collect::<Vec<_>>()
                .into_iter()
                .rev()
                .collect();
            Ok::<_, String>((pet, settings, session, memories, recent_msgs))
        })
        .await
        .map_err(err_str)??;

    let mut generated_text: Option<String> = None;
    let mut used_provider: Option<(ProviderKind, String)> = None;

    if pet.care.use_llm_generation
        && let Some((provider, model)) = pick_proactive_provider_and_model(&settings, &session)
    {
        let local_hour = chrono::Local::now().hour() as u8;
        // Only include foreground app context for long-session care check-ins
        // (water/stretch/checkin), never for morning/night/daily_plan/schedule reminders.
        let frontmost_app = if matches!(kind, "water" | "stretch" | "checkin")
            && pet.care.screen_context_awareness
            && !pet.care.is_quiet_hour(local_hour)
        {
            tokio::time::timeout(
                std::time::Duration::from_millis(1200),
                tauri::async_runtime::spawn_blocking(read_frontmost_app_context),
            )
            .await
            .ok()
            .and_then(|res| res.ok())
            .flatten()
        } else {
            None
        };
        let local_time_str = chrono::Local::now().format("%Y-%m-%d %H:%M (%A)").to_string();
        let trigger_prompt = build_proactive_trigger_prompt(
            &pet,
            kind,
            title,
            note,
            &local_time_str,
            &memories,
            &recent_msgs,
            frontmost_app.as_deref(),
        );
        let req = CompletionRequest {
            provider,
            model: model.clone(),
            system_prompt: pet.personal_agent_persona_prompt(),
            messages: vec![cr_core::Message::new(
                "companion-proactive-trigger",
                cr_core::Role::User,
                vec![cr_core::ContentBlock::Text {
                    text: trigger_prompt,
                }],
            )],
            tools: Vec::new(),
            max_tokens: 240,
            enable_thinking: false,
            thinking_budget: 0,
        };
        let router = UnifiedRouter::new(settings);
        let (tx, _rx) = tokio::sync::mpsc::unbounded_channel();
        match tokio::time::timeout(
            std::time::Duration::from_secs(18),
            router.stream_complete(&req, tx),
        )
        .await
        {
            Ok(Ok(resp)) => {
                let text = resp
                    .blocks
                    .iter()
                    .filter_map(|b| match b {
                        cr_core::ContentBlock::Text { text } => Some(text.as_str()),
                        _ => None,
                    })
                    .collect::<Vec<_>>()
                    .join("\n");
                let trimmed = text.trim();
                if !trimmed.is_empty() {
                    generated_text = Some(trimmed.to_string());
                    used_provider = Some((provider, model));
                }
            }
            Ok(Err(e)) => {
                tracing::warn!("companion proactive LLM generation failed, using fallback: {e}");
            }
            Err(_) => {
                tracing::warn!("companion proactive LLM generation timed out (>18s), using fallback");
            }
        }
    }

    let final_text = generated_text.unwrap_or_else(|| {
        if let Some(custom_fallback) = fallback_override
            && !custom_fallback.trim().is_empty()
        {
            custom_fallback.to_string()
        } else if kind == "daily_plan" {
            pet.fallback_daily_plan_prompt()
        } else {
            pet.fallback_proactive_message(kind, title, note)
        }
    });

    let mut msg = cr_core::Message::new(
        &session.id,
        cr_core::Role::Assistant,
        vec![cr_core::ContentBlock::Text {
            text: final_text.clone(),
        }],
    );
    if let Some((provider, model)) = used_provider {
        msg.provider = Some(provider);
        msg.model = Some(model);
    }

    let storage_post = storage.clone();
    let msg_to_save = msg.clone();
    let interaction_line = preview_interaction_line(&final_text);
    let session_id_for_pet = session.id.clone();
    let pet = tauri::async_runtime::spawn_blocking(move || {
        storage_post.save_message(&msg_to_save).map_err(err_str)?;
        storage_post
            .update_pet_state(|latest_pet| {
                if latest_pet.personal_session_id.is_none() {
                    latest_pet.personal_session_id = Some(session_id_for_pet);
                }
                latest_pet.last_interaction_line = interaction_line;
                latest_pet.last_interaction_at = chrono::Utc::now();
                Ok(latest_pet.clone())
            })
            .map_err(err_str)
    })
    .await
    .map_err(err_str)??;

    Ok((session, msg, pet))
}

async fn deliver_companion_proactive_message(
    app: &AppHandle,
    storage: &Storage,
    memory: &MemoryStore,
    kind: &str,
    title: &str,
    note: &str,
) -> Result<cr_core::Message, String> {
    deliver_companion_proactive_message_with_fallback(app, storage, memory, kind, title, note, None)
        .await
}

async fn deliver_companion_proactive_message_with_fallback(
    app: &AppHandle,
    storage: &Storage,
    memory: &MemoryStore,
    kind: &str,
    title: &str,
    note: &str,
    fallback_override: Option<&str>,
) -> Result<cr_core::Message, String> {
    let (session, msg, pet) = generate_and_persist_companion_proactive_message_with_fallback(
        storage,
        memory,
        kind,
        title,
        note,
        fallback_override,
    )
    .await?;

    let _ = app.emit("pet-state-updated", &pet);
    let _ = app.emit(
        "companion-proactive-message",
        serde_json::json!({
            "session_id": session.id,
            "message": msg,
            "reminder_kind": kind,
            "title": title,
        }),
    );

    let notif_title = if title.trim().is_empty() {
        pet.name.clone()
    } else {
        format!("{} · {}", pet.name, title.trim())
    };
    let plain_body = msg.plain_text();

    if pet.care.macos_notification {
        send_macos_companion_notification(&notif_title, &plain_body);
    }

    push_to_remote_channels(&pet, &notif_title, &plain_body).await;

    Ok(msg)
}

/// Minimum wall-clock jump between 30s daemon ticks treated as macOS sleep/wake.
const PROACTIVE_WAKE_GAP_MINUTES: i64 = 10;
/// Calm grace window right after app launch or system wake before non-urgent proactive messages.
const PROACTIVE_STARTUP_GRACE_MINUTES: i64 = 5;
/// Minimum spacing between any two non-urgent proactive messages (prevents back-to-back bursts).
const PROACTIVE_GLOBAL_COOLDOWN_MINUTES: i64 = 20;
/// Defer non-urgent proactive messages while the user is actively chatting with the companion.
const PROACTIVE_ACTIVE_CHAT_BACKOFF_MINUTES: i64 = 10;

fn non_urgent_proactive_allowed(
    pet: &PetState,
    now_utc: chrono::DateTime<chrono::Utc>,
    active_since: chrono::DateTime<chrono::Utc>,
    recent_chat_at: Option<chrono::DateTime<chrono::Utc>>,
    last_non_urgent_proactive_at: Option<chrono::DateTime<chrono::Utc>>,
) -> bool {
    // 1. Startup / wake-from-sleep calm window
    if now_utc >= active_since
        && (now_utc - active_since).num_minutes() < PROACTIVE_STARTUP_GRACE_MINUTES
    {
        return false;
    }

    // 2. Do not interrupt an active companion conversation
    if let Some(chat_ts) = recent_chat_at
        && now_utc >= chat_ts
        && (now_utc - chat_ts).num_minutes() < PROACTIVE_ACTIVE_CHAT_BACKOFF_MINUTES
    {
        return false;
    }

    // 3. Enforce minimum global cooldown between non-urgent proactive pushes
    let latest_recurring_fire = pet
        .reminders
        .iter()
        .filter(|r| r.fire_at.is_none())
        .filter_map(|r| r.last_fired_at)
        .max();
    let effective_last_proactive = match (last_non_urgent_proactive_at, latest_recurring_fire) {
        (Some(a), Some(b)) => Some(a.max(b)),
        (a, b) => a.or(b),
    };
    if let Some(last_ts) = effective_last_proactive
        && now_utc >= last_ts
        && (now_utc - last_ts).num_minutes() < PROACTIVE_GLOBAL_COOLDOWN_MINUTES
    {
        return false;
    }

    true
}

#[cfg(test)]
fn pick_due_companion_reminder(
    pet: &mut PetState,
    now_utc: chrono::DateTime<chrono::Utc>,
    local_hour: u8,
    local_hhmm: &str,
    local_date_ymd: &str,
    active_since: chrono::DateTime<chrono::Utc>,
) -> Option<(String, String, String)> {
    pick_due_companion_reminder_with_policy(
        pet,
        now_utc,
        local_hour,
        local_hhmm,
        local_date_ymd,
        active_since,
        None,
        None,
    )
    .map(|(kind, title, note, _is_urgent)| (kind, title, note))
}

#[allow(clippy::too_many_arguments)]
fn pick_due_companion_reminder_with_policy(
    pet: &mut PetState,
    now_utc: chrono::DateTime<chrono::Utc>,
    local_hour: u8,
    local_hhmm: &str,
    local_date_ymd: &str,
    active_since: chrono::DateTime<chrono::Utc>,
    recent_chat_at: Option<chrono::DateTime<chrono::Utc>>,
    last_non_urgent_proactive_at: Option<chrono::DateTime<chrono::Utc>>,
) -> Option<(String, String, String, bool)> {
    if !pet.care.proactive_enabled {
        return None;
    }
    let quiet = pet.care.is_quiet_hour(local_hour);
    let cadence_mult = pet.care.cadence_multiplier();

    // 1. Explicit user-scheduled one-shot reminders fire on time even during quiet hours,
    // startup grace, or active chat.
    let one_shot_idx = pet.reminders.iter().position(|r| {
        r.fire_at.is_some()
            && r.is_due(now_utc, local_hhmm, local_date_ymd, cadence_mult, active_since)
    });

    // 2. Recurring & daily reminders fire outside quiet hours, subject to startup/wake grace,
    // active-chat backoff, and global cooldown (at most one per tick).
    let (chosen_idx, is_urgent) = if let Some(idx) = one_shot_idx {
        (idx, true)
    } else {
        if quiet
            || !non_urgent_proactive_allowed(
                pet,
                now_utc,
                active_since,
                recent_chat_at,
                last_non_urgent_proactive_at,
            )
        {
            return None;
        }
        let idx = pet.reminders.iter().position(|r| {
            r.fire_at.is_none()
                && r.is_due(now_utc, local_hhmm, local_date_ymd, cadence_mult, active_since)
        })?;
        (idx, false)
    };

    let rem = &mut pet.reminders[chosen_idx];
    rem.last_fired_at = Some(now_utc);
    if rem.fire_at.is_some() {
        rem.enabled = false;
    }
    Some((rem.kind.clone(), rem.title.clone(), rem.note.clone(), is_urgent))
}

struct DueDailyScheduleTriggers {
    ask_daily_plan: bool,
    due_items: Vec<(DailyScheduleItem, &'static str, String)>,
}

#[cfg(test)]
fn collect_due_daily_schedule_triggers(
    pet: &mut PetState,
    local_hour: u8,
    local_date_ymd: &str,
    local_hhmm: &str,
) -> DueDailyScheduleTriggers {
    collect_due_daily_schedule_triggers_with_policy(pet, local_hour, local_date_ymd, local_hhmm, true)
}

fn collect_due_daily_schedule_triggers_with_policy(
    pet: &mut PetState,
    local_hour: u8,
    local_date_ymd: &str,
    local_hhmm: &str,
    allow_daily_plan_prompt: bool,
) -> DueDailyScheduleTriggers {
    if pet.care.is_quiet_hour(local_hour) {
        return DueDailyScheduleTriggers {
            ask_daily_plan: false,
            due_items: Vec::new(),
        };
    }

    let ask_daily_plan =
        allow_daily_plan_prompt && pet.should_ask_daily_plan(local_date_ymd, local_hhmm);
    if ask_daily_plan {
        pet.care.last_daily_plan_asked_date = Some(local_date_ymd.to_string());
    }

    let mut due_indices: Vec<(usize, &'static str)> = Vec::new();
    for (idx, item) in pet.daily_schedule.iter().enumerate() {
        if let Some(stage) = item.due_reminder_stage(local_date_ymd, local_hhmm) {
            due_indices.push((idx, stage));
        }
    }

    let mut due_items = Vec::with_capacity(due_indices.len());
    for (idx, stage) in due_indices {
        let fallback = pet.fallback_schedule_reminder_message(&pet.daily_schedule[idx], stage);
        let item = &mut pet.daily_schedule[idx];
        if stage == "before" {
            item.reminded_before = true;
        } else {
            item.reminded_at_start = true;
        }
        due_items.push((item.clone(), stage, fallback));
    }

    DueDailyScheduleTriggers {
        ask_daily_plan,
        due_items,
    }
}

fn list_daily_schedule_core(
    storage: &Storage,
    date: Option<&str>,
) -> Result<Vec<DailyScheduleItem>, String> {
    let today = chrono::Local::now().format("%Y-%m-%d").to_string();
    let target_date = date
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&today);
    let pet = storage.load_pet_state().map_err(err_str)?;
    Ok(pet
        .schedule_for_date(target_date)
        .into_iter()
        .cloned()
        .collect())
}

fn normalize_optional_schedule_hhmm(
    raw: Option<String>,
    field_name: &str,
) -> Result<Option<String>, String> {
    let Some(s) = raw else {
        return Ok(None);
    };
    let trimmed = s.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    normalize_daily_hhmm(trimmed)
        .map(Some)
        .ok_or_else(|| format!("Invalid {field_name} '{trimmed}'; expected 24-hour HH:MM"))
}

fn upsert_daily_schedule_item_core(
    storage: &Storage,
    mut item: DailyScheduleItem,
) -> Result<PetState, String> {
    item.title = item.title.trim().to_string();
    if item.title.is_empty() {
        return Err("Schedule item title cannot be empty".into());
    }
    item.date = item.date.trim().to_string();
    if item.date.is_empty() {
        item.date = chrono::Local::now().format("%Y-%m-%d").to_string();
    }
    item.id = item.id.trim().to_string();
    if item.id.is_empty() {
        item.id = format!("sched-{}", uuid::Uuid::new_v4().simple());
    }
    item.start_time = normalize_optional_schedule_hhmm(item.start_time, "start_time")?;
    item.end_time = normalize_optional_schedule_hhmm(item.end_time, "end_time")?;
    item.lead_minutes = item.lead_minutes.min(120);
    item.note = item.note.trim().to_string();
    if item.source.trim().is_empty() {
        item.source = "user".into();
    }

    storage
        .update_pet_state(|pet| {
            if let Some(existing) = pet.daily_schedule.iter_mut().find(|it| it.id == item.id) {
                let time_changed =
                    existing.start_time != item.start_time || existing.date != item.date;
                item.created_at = existing.created_at;
                if time_changed {
                    item.reminded_before = false;
                    item.reminded_at_start = false;
                } else {
                    item.reminded_before = existing.reminded_before;
                    item.reminded_at_start = existing.reminded_at_start;
                }
                *existing = item;
            } else {
                item.reminded_before = false;
                item.reminded_at_start = false;
                pet.daily_schedule.push(item);
            }
            Ok(pet.clone())
        })
        .map_err(err_str)
}

fn toggle_daily_schedule_item_core(
    storage: &Storage,
    id: &str,
    completed: bool,
) -> Result<PetState, String> {
    let clean_id = id.trim();
    storage
        .update_pet_state(|pet| {
            let item = pet
                .daily_schedule
                .iter_mut()
                .find(|it| it.id == clean_id)
                .ok_or_else(|| {
                    cr_core::CoreError::NotFound(format!("Schedule item not found: {clean_id}"))
                })?;
            item.completed = completed;
            Ok(pet.clone())
        })
        .map_err(err_str)
}

fn delete_daily_schedule_item_core(storage: &Storage, id: &str) -> Result<PetState, String> {
    let clean_id = id.trim();
    storage
        .update_pet_state(|pet| {
            pet.daily_schedule.retain(|it| it.id != clean_id);
            Ok(pet.clone())
        })
        .map_err(err_str)
}

struct CompanionDaemonTickSnapshot {
    due_reminder: Option<(String, String, String, bool)>,
    sched_triggers: DueDailyScheduleTriggers,
    updated_pet_for_sched: Option<PetState>,
    maint_plan: Option<(bool, bool, bool)>,
    webdav: cr_core::WebDavSyncConfig,
    should_poll_calendar: bool,
}

fn spawn_companion_proactive_daemon(app: AppHandle, storage: Storage, memory: MemoryStore) {
    tauri::async_runtime::spawn(async move {
        let boot_time = chrono::Utc::now();
        let mut active_since = boot_time;
        let mut prev_tick_utc = boot_time;
        let mut last_non_urgent_proactive_at: Option<chrono::DateTime<chrono::Utc>> = None;

        let mut ticker = tokio::time::interval(std::time::Duration::from_secs(30));
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        // Wait one interval after launch before the first proactive check
        ticker.tick().await;

        let mut tick_count: u64 = 0;
        let mut last_auto_sync: Option<chrono::DateTime<chrono::Utc>> = None;
        let mut alerted_meetings: HashSet<String> = HashSet::new();

        loop {
            ticker.tick().await;
            tick_count = tick_count.saturating_add(1);
            let now_utc = chrono::Utc::now();

            // Detect system sleep / lid-close wake jumps so interval reminders (water/stretch/checkin)
            // and startup grace reset cleanly instead of bursting immediately upon waking the Mac.
            let tick_gap_mins = (now_utc - prev_tick_utc).num_minutes();
            if tick_gap_mins >= PROACTIVE_WAKE_GAP_MINUTES {
                tracing::info!(
                    "companion proactive daemon detected system wake gap ({tick_gap_mins}m); resetting active_since anchor"
                );
                active_since = now_utc;
            }
            prev_tick_utc = now_utc;

            let check_maint = (now_utc - boot_time).num_minutes() >= 5;
            let check_calendar_tick = tick_count % 10 == 1;
            let active_since_snap = active_since;
            let last_proactive_snap = last_non_urgent_proactive_at;

            // Single consolidated SQLite snapshot + atomic reminder/schedule state transition per tick
            let storage_tick = storage.clone();
            let tick_snap = tauri::async_runtime::spawn_blocking(move || {
                let local_now = chrono::Local::now();
                let local_hour = local_now.hour() as u8;
                let local_hhmm = local_now.format("%H:%M").to_string();
                let local_date_ymd = local_now.format("%Y-%m-%d").to_string();

                // Read latest message timestamp in the personal companion session before acquiring
                // the pet_state update lock so we never interrupt an active conversation.
                let recent_chat_at = storage_tick
                    .load_pet_state()
                    .ok()
                    .and_then(|p| p.personal_session_id)
                    .and_then(|sid| storage_tick.latest_message_time(&sid).ok().flatten());

                let (
                    due_reminder,
                    sched_triggers,
                    updated_pet_for_sched,
                    personal_sid,
                    care_snapshot,
                    quiet_hour,
                ) = storage_tick
                    .update_pet_state(|pet| {
                        let due_rem = pick_due_companion_reminder_with_policy(
                            pet,
                            now_utc,
                            local_hour,
                            &local_hhmm,
                            &local_date_ymd,
                            active_since_snap,
                            recent_chat_at,
                            last_proactive_snap,
                        );
                        // Never fire `daily_plan` on the same tick as another reminder, and apply
                        // the same startup/wake grace + active-chat backoff + global cooldown.
                        let allow_daily_plan = due_rem.is_none()
                            && non_urgent_proactive_allowed(
                                pet,
                                now_utc,
                                active_since_snap,
                                recent_chat_at,
                                last_proactive_snap,
                            );
                        let triggers = collect_due_daily_schedule_triggers_with_policy(
                            pet,
                            local_hour,
                            &local_date_ymd,
                            &local_hhmm,
                            allow_daily_plan,
                        );
                        let updated_sched_pet =
                            if triggers.ask_daily_plan || !triggers.due_items.is_empty() {
                                Some(pet.clone())
                            } else {
                                None
                            };
                        let quiet = pet.care.is_quiet_hour(local_hour);
                        Ok((
                            due_rem,
                            triggers,
                            updated_sched_pet,
                            pet.personal_session_id.clone(),
                            pet.care.clone(),
                            quiet,
                        ))
                    })
                    .ok()?;

                let maint_plan = if check_maint
                    && (care_snapshot.auto_dream_enabled || care_snapshot.auto_compact_enabled)
                {
                    let personal_msg_count = personal_sid
                        .as_deref()
                        .and_then(|sid| storage_tick.count_messages(sid).ok())
                        .unwrap_or(0);

                    let dream_hours = care_snapshot.dream_interval_hours.clamp(1, 168) as i64;
                    let due_dream = care_snapshot.auto_dream_enabled
                        && personal_msg_count >= 4
                        && care_snapshot
                            .last_dreamed_at
                            .is_none_or(|last| (now_utc - last).num_hours() >= dream_hours);

                    let compact_hours = care_snapshot.compact_interval_hours.clamp(1, 168) as i64;
                    let threshold = care_snapshot.compact_message_threshold.clamp(12, 200) as usize;
                    let due_compact = care_snapshot.auto_compact_enabled
                        && personal_msg_count >= threshold
                        && care_snapshot
                            .last_compacted_at
                            .is_none_or(|last| (now_utc - last).num_hours() >= compact_hours);

                    let backup_after_dream = due_dream && care_snapshot.auto_backup_after_dream;
                    Some((due_dream, due_compact, backup_after_dream))
                } else {
                    None
                };

                let webdav = storage_tick
                    .load_settings()
                    .ok()
                    .map(|s| s.webdav)
                    .unwrap_or_default();

                let should_poll_calendar = check_calendar_tick
                    && !quiet_hour
                    && care_snapshot.proactive_enabled
                    && care_snapshot.calendar_meeting_alerts;

                Some(CompanionDaemonTickSnapshot {
                    due_reminder,
                    sched_triggers,
                    updated_pet_for_sched,
                    maint_plan,
                    webdav,
                    should_poll_calendar,
                })
            })
            .await
            .ok()
            .flatten();

            let Some(snap) = tick_snap else {
                continue;
            };

            // 1. Existing proactive care reminders (water, stretch, morning, night, checkin, custom)
            if let Some((kind, title, note, is_urgent)) = snap.due_reminder {
                if !is_urgent {
                    last_non_urgent_proactive_at = Some(now_utc);
                }
                if let Err(err) = deliver_companion_proactive_message(
                    &app, &storage, &memory, &kind, &title, &note,
                )
                .await
                {
                    tracing::warn!("companion proactive delivery failed ({kind}): {err}");
                }
            }

            // 1b. Daily empty-schedule proactive prompt & schedule item advance/on-time reminders
            if let Some(updated_pet) = snap.updated_pet_for_sched {
                let _ = app.emit("pet-state-updated", &updated_pet);
                if snap.sched_triggers.ask_daily_plan {
                    last_non_urgent_proactive_at = Some(now_utc);
                    if let Err(err) = deliver_companion_proactive_message(
                        &app,
                        &storage,
                        &memory,
                        "daily_plan",
                        "今日日程规划",
                        "今天日程表还空着，主动询问用户今天打算干嘛，并提示可以直接回复时间和安排以便自动登记与准点提醒。",
                    )
                    .await
                    {
                        tracing::warn!("daily plan prompt delivery failed: {err}");
                    }
                }
                for (item, stage, fallback) in snap.sched_triggers.due_items {
                    let kind = if stage == "before" {
                        "schedule_before"
                    } else {
                        "schedule_start"
                    };
                    let time_str = item.start_time.as_deref().unwrap_or("现在");
                    let title = if stage == "before" {
                        format!("日程提前提醒 · {}", item.title)
                    } else {
                        format!("日程准点提醒 · {}", item.title)
                    };
                    let note_extra = if item.note.trim().is_empty() {
                        String::new()
                    } else {
                        format!("；备注：{}", item.note.trim())
                    };
                    let note = if stage == "before" {
                        format!(
                            "时间：{}（提前 {} 分钟提醒）{}",
                            time_str,
                            item.lead_minutes.max(1),
                            note_extra
                        )
                    } else {
                        format!("时间：{}（准点开始）{}", time_str, note_extra)
                    };
                    if let Err(err) = deliver_companion_proactive_message_with_fallback(
                        &app,
                        &storage,
                        &memory,
                        kind,
                        &title,
                        &note,
                        Some(&fallback),
                    )
                    .await
                    {
                        tracing::warn!(
                            "daily schedule reminder delivery failed ({kind}, {}): {err}",
                            item.id
                        );
                    }
                }
            }

            let app_state = app.state::<AppState>();

            // 2. Auto-Dreaming & Auto-Compaction (at least 5 minutes after boot)
            if let Some((due_dream, due_compact, do_backup)) = snap.maint_plan
                && (due_dream || due_compact)
            {
                if let Err(err) = run_eternal_companion_maintenance(
                    &app,
                    &app_state,
                    due_dream,
                    due_compact,
                    false,
                    do_backup,
                )
                .await
                {
                    tracing::warn!("auto companion maintenance failed: {err}");
                } else if do_backup {
                    last_auto_sync = Some(chrono::Utc::now());
                }
            }

            // 3. Periodic Auto Jianguoyun Cloud Sync
            let webdav = snap.webdav;
            if webdav.enabled
                && webdav.auto_sync
                && !webdav.username.trim().is_empty()
                && !webdav.password.trim().is_empty()
            {
                let interval_secs = webdav.auto_sync_interval_secs.max(60) as i64;
                if last_auto_sync.is_none_or(|t| (now_utc - t).num_seconds() >= interval_secs) {
                    last_auto_sync = Some(now_utc);
                    if let Ok(engine) = WebDavSyncEngine::new(webdav) {
                        let ws_root = default_workspaces_root();
                        match engine
                            .sync_everything_with_workspaces(&storage, &memory, Some(&ws_root))
                            .await
                        {
                            Ok(sync_rep) => {
                                app.state::<AppState>().trajectory.invalidate_cache(None);
                                let storage_stamp = storage.clone();
                                if let Ok(Ok(pet)) = tauri::async_runtime::spawn_blocking(move || {
                                    storage_stamp
                                        .update_pet_state(|pet| {
                                            pet.care.last_cloud_backup_at =
                                                Some(chrono::Utc::now());
                                            Ok(pet.clone())
                                        })
                                        .map_err(err_str)
                                })
                                .await
                                {
                                    let _ = app.emit("pet-state-updated", &pet);
                                }
                                let _ = app.emit("cloud-sync-completed", &sync_rep);
                            }
                            Err(err) => {
                                tracing::warn!("periodic auto Jianguoyun sync failed: {err}");
                            }
                        }
                    }
                }
            }

            // 4. macOS Calendar Meeting Pre-Alert (~10 minutes before meeting, every ~5 minutes, outside quiet hours)
            // Only runs when the user explicitly opted into `calendar_meeting_alerts`; if macOS TCC denies or times out,
            // auto-disable the toggle in SQLite so subsequent app launches never re-prompt for Calendar permission.
            if snap.should_poll_calendar {
                let cal_res =
                    tauri::async_runtime::spawn_blocking(|| fetch_macos_calendar_events(1)).await;
                if CALENDAR_AUTOMATION_DENIED.load(Ordering::Relaxed) {
                    let storage_disable = storage.clone();
                    let _ = tauri::async_runtime::spawn_blocking(move || {
                        let _ = storage_disable.update_pet_state(|pet| {
                            pet.care.calendar_meeting_alerts = false;
                            Ok(())
                        });
                    })
                    .await;
                } else if let Ok(Ok(events)) = cal_res {
                    if alerted_meetings.len() > 200 {
                        alerted_meetings.clear();
                    }
                    for ev in events {
                        let Ok(start_dt) = chrono::DateTime::parse_from_rfc3339(&ev.start) else {
                            continue;
                        };
                        let mins_until =
                            (start_dt.with_timezone(&chrono::Utc) - now_utc).num_minutes();
                        if (1..=12).contains(&mins_until) {
                            let dedup_key = format!("{}|{}", ev.title, ev.start);
                            if alerted_meetings.insert(dedup_key) {
                                let title = format!("日程提醒 · {}", ev.title);
                                let loc_suffix = if ev.location.trim().is_empty() {
                                    String::new()
                                } else {
                                    format!("（地点：{}）", ev.location.trim())
                                };
                                let note = format!(
                                    "距离「{}」还有约 {} 分钟{}，提前准备一下吧。",
                                    ev.title, mins_until, loc_suffix
                                );
                                let _ = deliver_companion_proactive_message(
                                    &app, &storage, &memory, "custom", &title, &note,
                                )
                                .await;
                            }
                        }
                    }
                }
            }

            // 5. Remote Inbox Polling (Telegram every 30s, Jianguoyun inbox every ~3 minutes)
            poll_remote_inboxes(&app, &app_state, tick_count.is_multiple_of(6)).await;
        }
    });
}

#[tauri::command]
async fn update_companion_care(
    app: AppHandle,
    state: State<'_, AppState>,
    care: CompanionCareConfig,
    reminders: Vec<CompanionReminder>,
) -> Result<PetState, String> {
    let storage = state.storage.clone();
    let pet = tauri::async_runtime::spawn_blocking(move || {
        storage
            .update_pet_state(|pet| {
                let mut merged_care = sanitize_care_config(care);
                merged_care.last_compacted_at =
                    merged_care.last_compacted_at.or(pet.care.last_compacted_at);
                merged_care.last_dreamed_at =
                    merged_care.last_dreamed_at.or(pet.care.last_dreamed_at);
                merged_care.last_cloud_backup_at = merged_care
                    .last_cloud_backup_at
                    .or(pet.care.last_cloud_backup_at);
                merged_care.total_compactions =
                    merged_care.total_compactions.max(pet.care.total_compactions);
                merged_care.total_archived_messages = merged_care
                    .total_archived_messages
                    .max(pet.care.total_archived_messages);
                merged_care.remote_bridge.telegram_last_update_id = merged_care
                    .remote_bridge
                    .telegram_last_update_id
                    .max(pet.care.remote_bridge.telegram_last_update_id);
                merged_care.last_daily_plan_asked_date = merged_care
                    .last_daily_plan_asked_date
                    .or_else(|| pet.care.last_daily_plan_asked_date.clone());
                if merged_care.calendar_meeting_alerts && !pet.care.calendar_meeting_alerts {
                    CALENDAR_AUTOMATION_DENIED.store(false, Ordering::Relaxed);
                }
                pet.care = merged_care;
                pet.reminders = reminders;
                Ok(pet.clone())
            })
            .map_err(err_str)
    })
    .await
    .map_err(err_str)??;

    let _ = app.emit("pet-state-updated", &pet);
    Ok(pet)
}

#[tauri::command]
async fn companion_voice_capabilities() -> Result<voice::VoiceCapabilities, String> {
    Ok(voice::detect_voice_capabilities().await)
}

#[tauri::command]
async fn companion_tts_synthesize(
    state: State<'_, AppState>,
    text: String,
    emotion: Option<String>,
    override_config: Option<CompanionVoiceConfig>,
) -> Result<voice::TtsSynthesizeResult, String> {
    let cfg = match override_config {
        Some(c) => c,
        None => {
            let storage = state.storage.clone();
            tauri::async_runtime::spawn_blocking(move || storage.load_pet_state())
                .await
                .map_err(err_str)?
                .map_err(err_str)?
                .care
                .voice
        }
    };
    let http = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(45))
        .build()
        .map_err(err_str)?;
    voice::synthesize_speech(&http, &text, emotion.as_deref(), &cfg).await
}

#[tauri::command]
async fn companion_stt_transcribe(
    state: State<'_, AppState>,
    audio_base64: String,
    mime_type: String,
    override_config: Option<CompanionVoiceConfig>,
) -> Result<voice::SttTranscribeResult, String> {
    let cfg = match override_config {
        Some(c) => c,
        None => {
            let storage = state.storage.clone();
            tauri::async_runtime::spawn_blocking(move || storage.load_pet_state())
                .await
                .map_err(err_str)?
                .map_err(err_str)?
                .care
                .voice
        }
    };
    let http = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(45))
        .build()
        .map_err(err_str)?;
    voice::transcribe_audio(&http, &audio_base64, &mime_type, &cfg).await
}

#[tauri::command]
async fn companion_mic_start(
    state: State<'_, AppState>,
    override_config: Option<CompanionVoiceConfig>,
) -> Result<(), String> {
    let cfg = match override_config {
        Some(c) => c,
        None => {
            let storage = state.storage.clone();
            tauri::async_runtime::spawn_blocking(move || storage.load_pet_state())
                .await
                .map_err(err_str)?
                .map_err(err_str)?
                .care
                .voice
        }
    };
    voice::check_stt_readiness(&cfg)?;
    tauri::async_runtime::spawn_blocking(voice::start_native_mic_recording)
        .await
        .map_err(err_str)?
}

#[tauri::command]
fn companion_mic_level() -> f32 {
    voice::native_mic_level()
}

#[tauri::command]
fn companion_mic_cancel() {
    voice::cancel_native_mic_recording();
}

#[tauri::command]
async fn companion_mic_stop_and_transcribe(
    state: State<'_, AppState>,
    override_config: Option<CompanionVoiceConfig>,
) -> Result<voice::SttTranscribeResult, String> {
    let wav_bytes = tauri::async_runtime::spawn_blocking(voice::stop_native_mic_wav_bytes)
        .await
        .map_err(err_str)??;
    let audio_base64 = {
        use base64::Engine as _;
        base64::engine::general_purpose::STANDARD.encode(&wav_bytes)
    };
    let cfg = match override_config {
        Some(c) => c,
        None => {
            let storage = state.storage.clone();
            tauri::async_runtime::spawn_blocking(move || storage.load_pet_state())
                .await
                .map_err(err_str)?
                .map_err(err_str)?
                .care
                .voice
        }
    };
    let http = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(45))
        .build()
        .map_err(err_str)?;
    voice::transcribe_audio(&http, &audio_base64, "audio/wav", &cfg).await
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
async fn add_companion_reminder(
    app: AppHandle,
    state: State<'_, AppState>,
    title: String,
    kind: String,
    interval_minutes: Option<u32>,
    daily_time: Option<String>,
    delay_minutes: Option<u32>,
    note: Option<String>,
) -> Result<PetState, String> {
    let storage = state.storage.clone();
    let pet = tauri::async_runtime::spawn_blocking(move || {
        storage
            .update_pet_state(|pet| {
                upsert_companion_reminder_on_pet(
                    pet,
                    &title,
                    &kind,
                    interval_minutes,
                    daily_time.as_deref(),
                    delay_minutes,
                    note.as_deref(),
                    chrono::Utc::now(),
                )?;
                Ok(pet.clone())
            })
            .map_err(err_str)
    })
    .await
    .map_err(err_str)??;

    let _ = app.emit("pet-state-updated", &pet);
    Ok(pet)
}

#[tauri::command]
async fn delete_companion_reminder(
    app: AppHandle,
    state: State<'_, AppState>,
    reminder_id: String,
) -> Result<PetState, String> {
    let storage = state.storage.clone();
    let pet = tauri::async_runtime::spawn_blocking(move || {
        storage
            .update_pet_state(|pet| {
                pet.reminders.retain(|r| r.id != reminder_id);
                Ok(pet.clone())
            })
            .map_err(err_str)
    })
    .await
    .map_err(err_str)??;

    let _ = app.emit("pet-state-updated", &pet);
    Ok(pet)
}

#[tauri::command]
async fn trigger_companion_proactive_now(
    app: AppHandle,
    state: State<'_, AppState>,
    kind: String,
    custom_hint: Option<String>,
) -> Result<cr_core::Message, String> {
    let normalized_kind = match kind.trim().to_ascii_lowercase().as_str() {
        "water" => "water",
        "stretch" => "stretch",
        "morning" => "morning",
        "night" => "night",
        "checkin" => "checkin",
        _ => "custom",
    };
    let title = default_reminder_title_for_kind(normalized_kind);
    let note = custom_hint.unwrap_or_default();
    deliver_companion_proactive_message(
        &app,
        &state.storage,
        &state.memory,
        normalized_kind,
        title,
        &note,
    )
    .await
}

#[tauri::command]
async fn list_daily_schedule(
    state: State<'_, AppState>,
    date: Option<String>,
) -> Result<Vec<DailyScheduleItem>, String> {
    let storage = state.storage.clone();
    tauri::async_runtime::spawn_blocking(move || list_daily_schedule_core(&storage, date.as_deref()))
        .await
        .map_err(err_str)?
}

#[tauri::command]
async fn upsert_daily_schedule_item(
    app: AppHandle,
    state: State<'_, AppState>,
    item: DailyScheduleItem,
) -> Result<PetState, String> {
    let storage = state.storage.clone();
    let pet = tauri::async_runtime::spawn_blocking(move || {
        upsert_daily_schedule_item_core(&storage, item)
    })
    .await
    .map_err(err_str)??;

    let _ = app.emit("pet-state-updated", &pet);
    Ok(pet)
}

#[tauri::command]
async fn toggle_daily_schedule_item(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    completed: bool,
) -> Result<PetState, String> {
    let storage = state.storage.clone();
    let pet = tauri::async_runtime::spawn_blocking(move || {
        toggle_daily_schedule_item_core(&storage, &id, completed)
    })
    .await
    .map_err(err_str)??;

    let _ = app.emit("pet-state-updated", &pet);
    Ok(pet)
}

#[tauri::command]
async fn delete_daily_schedule_item(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<PetState, String> {
    let storage = state.storage.clone();
    let pet = tauri::async_runtime::spawn_blocking(move || {
        delete_daily_schedule_item_core(&storage, &id)
    })
    .await
    .map_err(err_str)??;

    let _ = app.emit("pet-state-updated", &pet);
    Ok(pet)
}

#[tauri::command]
async fn trigger_daily_plan_checkin_now(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let today = chrono::Local::now().format("%Y-%m-%d").to_string();
    let storage = state.storage.clone();
    let pet = tauri::async_runtime::spawn_blocking(move || {
        storage
            .update_pet_state(|pet| {
                pet.care.last_daily_plan_asked_date = Some(today);
                Ok(pet.clone())
            })
            .map_err(err_str)
    })
    .await
    .map_err(err_str)??;
    let _ = app.emit("pet-state-updated", &pet);

    let msg = deliver_companion_proactive_message(
        &app,
        &state.storage,
        &state.memory,
        "daily_plan",
        "今日日程规划",
        "主动询问用户今天打算干嘛、有什么重要安排，方便立刻记进今日日程并准点提醒。",
    )
    .await?;
    Ok(msg.plain_text())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "info".into()),
        )
        .init();

    let data_dir = default_app_data_dir();
    let storage = Storage::open(&data_dir).expect("failed to open local sqlite storage");
    let memory = MemoryStore::open(&data_dir).expect("failed to open memory store");
    let skills = SkillRegistry::new(&data_dir).expect("failed to init skills registry");

    let trajectory = TrajectoryStore::with_persistence(
        MAX_EVENTS_PER_SESSION,
        Arc::new(StorageTrajectoryPersistence {
            storage: storage.clone(),
        }),
    );

    let app_state = AppState {
        data_dir,
        storage,
        memory,
        skills,
        computer_use: MacComputerUse::new(),
        input_monitor: UserInputMonitor::new(),
        inbox: SessionInbox::new(),
        trajectory,
        acp_pool: Arc::new(AcpSessionPool::new()),
        active_cancels: Arc::new(Mutex::new(HashMap::new())),
        pending_approvals: Arc::new(Mutex::new(HashMap::new())),
        auto_approve_sessions: Arc::new(Mutex::new(HashSet::new())),
        last_cursor_pos: Arc::new(Mutex::new((500.0, 340.0))),
        preview_pages: Arc::new(Mutex::new(HashMap::new())),
        mounted_dirs: Arc::new(Mutex::new(HashMap::new())),
        preview_port: Arc::new(Mutex::new(None)),
        eval_callbacks: Arc::new(Mutex::new(HashMap::new())),
        browser_pane_rect: Arc::new(Mutex::new(None)),
        browser_page_loaded: Arc::new(AtomicBool::new(false)),
        browser_load_notify: Arc::new(tokio::sync::Notify::new()),
        pet_hit_regions: Arc::new(Mutex::new(PetHitRegionsState::default())),
    };

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(app_state)
        .on_window_event(|window, event| {
            // On macOS, clicking the red close button on the main window hides it instead of
            // destroying it while the floating pet companion stays active (Cmd+Q still quits).
            #[cfg(target_os = "macos")]
            if window.label() == "main"
                && let tauri::WindowEvent::CloseRequested { api, .. } = event
            {
                api.prevent_close();
                let _ = window.hide();
            }
            let _ = (window, event);
        })
        .setup(|app| {
            let state = app.state::<AppState>();
            let avatars_dir = state.data_dir.join("avatars");
            let _ = seed_bundled_avatars(app.handle(), &avatars_dir);

            // Wire Freefall-style Esc x2 global kill switch & user-input priority takeover callback
            {
                let app_cb = app.handle().clone();
                let cu_cb = state.computer_use.clone();
                let cancels_cb = state.active_cancels.clone();
                let last_pos_cb = state.last_cursor_pos.clone();
                state.input_monitor.set_callback(move |ev| {
                    if ev.decision == InputDecision::KillAll {
                        cu_cb.trigger_emergency_stop();
                    }
                    if let Ok(cancels) = cancels_cb.lock() {
                        for handle in cancels.values() {
                            handle.cancel();
                        }
                    }
                    let (lx, ly) = last_pos_cb
                        .lock()
                        .ok()
                        .map(|g| *g)
                        .unwrap_or((520.0, 260.0));
                    let overlay_state = match ev.decision {
                        InputDecision::KillAll => "error",
                        InputDecision::Interrupt => "paused",
                        InputDecision::Ignore => return,
                    };
                    let mode_str = ev.mode.to_string();
                    update_cursor_overlay_window_rich(
                        &app_cb,
                        lx,
                        ly,
                        overlay_state,
                        &ev.reason,
                        true,
                        overlay_state,
                        &mode_str,
                        Some(if ev.decision == InputDecision::KillAll {
                            "esc-kill"
                        } else {
                            "user-takeover"
                        }),
                        None,
                    );
                    let _ = app_cb.emit(
                        "computer-use-safety",
                        serde_json::json!({
                            "decision": ev.decision,
                            "reason": ev.reason,
                            "mode": mode_str,
                        }),
                    );
                    let app_hide = app_cb.clone();
                    tauri::async_runtime::spawn(async move {
                        tokio::time::sleep(std::time::Duration::from_millis(1900)).await;
                        update_cursor_overlay_window(&app_hide, 0.0, 0.0, "idle", "", false);
                    });
                });
            }
            if let Ok(pet) = state.storage.load_pet_state()
                && pet.enabled
                && let Err(err) = ensure_pet_window(app.handle(), true)
            {
                tracing::warn!("failed to auto-show pet companion window on launch: {err}");
            }
            spawn_companion_proactive_daemon(
                app.handle().clone(),
                state.storage.clone(),
                state.memory.clone(),
            );
            spawn_pet_clickthrough_daemon(app.handle().clone(), state.pet_hit_regions.clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_model_catalog,
            get_settings,
            save_settings,
            test_provider_connection,
            list_sessions,
            create_session,
            update_session,
            delete_session,
            list_messages,
            delete_messages_from,
            list_artifacts,
            list_all_artifacts,
            open_artifact_window,
            list_projects,
            save_project,
            delete_project,
            list_scheduled_tasks,
            save_scheduled_task,
            delete_scheduled_task,
            capture_screen_attachment,
            list_artifact_versions,
            save_artifact,
            send_message,
            steer_session,
            get_session_trajectory,
            clear_session_trajectory,
            get_session_checklist,
            get_client_ui_state,
            save_client_ui_state,
            stop_generation,
            resolve_approval,
            list_checkpoints,
            rollback_checkpoint,
            list_mcp_tools,
            detect_local_clis,
            list_acp_harnesses,
            test_acp_harness,
            close_acp_session,
            test_webdav_connection,
            sync_sessions_webdav,
            list_memories,
            add_memory,
            delete_memory,
            run_memory_dream_cycle,
            list_dream_candidates,
            list_dream_diary,
            promote_dream_candidate,
            dismiss_dream_candidate,
            list_skills,
            set_skill_enabled,
            create_skill,
            list_workspace_files,
            read_workspace_file,
            copy_workspace_file,
            open_office_file,
            inspect_ppt_slide,
            export_text_file,
            export_binary_file,
            export_design_png_batch,
            fetch_image_as_data_url,
            export_presentation_file,
            export_office_document,
            export_session_file,
            reveal_in_finder,
            list_design_directions,
            critique_design_artifact,
            browser_webview_open,
            browser_webview_resize,
            browser_webview_hide,
            browser_webview_eval,
            browser_webview_set_zoom,
            publish_browser_preview,
            publish_workspace_file_preview,
            resolve_local_preview_url,
            open_external_url,
            browser_fetch,
            test_web_search,
            computer_use_info,
            computer_use_capture_window,
            computer_use_accessibility_status,
            computer_use_doctor,
            computer_use_request_permissions,
            computer_use_relaunch_app,
            open_macos_privacy_pane,
            set_cursor_overlay_state,
            computer_use_ax_tree,
            computer_use_emergency_stop,
            test_dual_cursor,
            get_pet_state,
            interact_pet,
            list_custom_avatars,
            import_custom_avatar,
            delete_custom_avatar,
            open_avatars_folder,
            list_preset_3d_avatars,
            install_preset_3d_avatar,
            get_or_create_pet_session,
            set_pet_hit_regions,
            set_pet_window_mode,
            toggle_pet_window,
            focus_main_window,
            pet_quick_ask,
            update_companion_care,
            add_companion_reminder,
            delete_companion_reminder,
            trigger_companion_proactive_now,
            list_daily_schedule,
            upsert_daily_schedule_item,
            toggle_daily_schedule_item,
            delete_daily_schedule_item,
            trigger_daily_plan_checkin_now,
            run_companion_maintenance_now,
            generate_companion_diary_today,
            save_diary_entry_note,
            get_macos_calendar_events,
            read_clipboard_for_companion,
            read_clipboard_image,
            test_remote_bridge,
            seal_secrets_to_keychain,
            companion_voice_capabilities,
            companion_tts_synthesize,
            companion_stt_transcribe,
            companion_mic_start,
            companion_mic_level,
            companion_mic_cancel,
            companion_mic_stop_and_transcribe,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Orrery desktop application")
        .run(|app_handle, event| {
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = event
                && let Ok(main_win) = ensure_main_window(app_handle, false)
            {
                let _ = bring_main_window_to_front(app_handle, &main_win);
            }
            let _ = (app_handle, event);
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn model_catalog_respects_configured_providers_and_custom_models() {
        let mut settings = AppSettings::default();
        settings.anthropic.api_key = String::new();
        settings.openai.api_key = String::new();
        settings.gemini.api_key = String::new();
        settings.anthropic.custom_models.clear();
        settings.openai.custom_models.clear();
        settings.gemini.custom_models.clear();

        assert!(build_model_catalog_from_settings(&settings).is_empty());

        // Whitespace-only custom models must fall back to standard models when api_key is set
        settings.openai.api_key = "test-openai-key-placeholder".into();
        settings.openai.custom_models = vec!["   ".into(), "".into()];
        let cat = build_model_catalog_from_settings(&settings);
        assert!(cat.iter().all(|m| m.provider == ProviderKind::OpenAI));
        assert!(!cat.is_empty());

        // Non-empty custom models override defaults for that provider
        settings.anthropic.custom_models = vec![" claude-custom-1 ".into()];
        let cat = build_model_catalog_from_settings(&settings);
        let anth: Vec<_> = cat
            .iter()
            .filter(|m| m.provider == ProviderKind::Anthropic)
            .collect();
        assert_eq!(anth.len(), 1);
        assert_eq!(anth[0].id, "claude-custom-1");
    }

    #[test]
    fn normalize_webview_url_validates_schemes() {
        assert_eq!(
            normalize_webview_url("  example.com/docs  ").unwrap().as_str(),
            "https://example.com/docs"
        );
        assert_eq!(
            normalize_webview_url("http://localhost:3000").unwrap().as_str(),
            "http://localhost:3000/"
        );
        assert!(normalize_webview_url("").is_err());
        assert!(normalize_webview_url("file:///etc/passwd").is_err());
        assert!(normalize_webview_url("javascript:alert(1)").is_err());
        assert!(normalize_webview_url("ftp://example.com").is_err());
    }

    #[test]
    fn checkpoint_rollback_restores_overwritten_and_deletes_new_files() {
        let dir = std::env::temp_dir().join(format!("cr_cp_test_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();

        // Case 1: Restore overwritten file
        let existing_file = dir.join("notes.txt");
        std::fs::write(&existing_file, "modified").unwrap();
        let cp_restore = FileCheckpoint {
            id: "cp-1".into(),
            session_id: "s1".into(),
            file_path: existing_file.to_string_lossy().to_string(),
            existed_before: true,
            previous_content: Some("original content".into()),
            summary: "Before edit".into(),
            created_at: chrono::Utc::now(),
        };
        let msg = apply_checkpoint_rollback(&cp_restore).unwrap();
        assert!(msg.contains("Restored"));
        assert_eq!(std::fs::read_to_string(&existing_file).unwrap(), "original content");

        // Case 2: Delete newly created file
        let new_file = dir.join("created.txt");
        std::fs::write(&new_file, "new").unwrap();
        let cp_delete = FileCheckpoint {
            id: "cp-2".into(),
            session_id: "s1".into(),
            file_path: new_file.to_string_lossy().to_string(),
            existed_before: false,
            previous_content: None,
            summary: "Before create".into(),
            created_at: chrono::Utc::now(),
        };
        let msg = apply_checkpoint_rollback(&cp_delete).unwrap();
        assert!(msg.contains("Removed"));
        assert!(!new_file.exists());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn inspect_ppt_slide_reports_pass_on_clean_slide_and_fail_on_contrast_or_overflow() {
        let clean_slide = cr_office::SlideModel {
            title: "Q4 Architecture Overview".into(),
            subtitle: None,
            bullets: Vec::new(),
            notes: None,
            svg: Some(
                r##"<svg viewBox="0 0 1280 720" xmlns="http://www.w3.org/2000/svg"><rect x="0" y="0" width="1280" height="720" fill="#FAF9F5"/><text x="80" y="140" font-size="48" fill="#1F1E1D">Q4 Architecture Overview</text><text x="80" y="210" font-size="24" fill="#4A4946">Clean spacing and accessible contrast</text></svg>"##
                    .into(),
            ),
        };
        let clean_report = inspect_ppt_slide(clean_slide, 3);
        assert_eq!(clean_report.slide_index, 3);
        assert!(clean_report.has_svg);
        assert!(
            clean_report.passed,
            "expected clean slide to pass, warnings: {:?}",
            clean_report.warnings
        );
        assert!(clean_report.warnings.is_empty());

        let bad_slide = cr_office::SlideModel {
            title: "Broken Layout Slide".into(),
            subtitle: None,
            bullets: Vec::new(),
            notes: None,
            svg: Some(
                r##"<svg viewBox="0 0 1280 720" xmlns="http://www.w3.org/2000/svg"><rect x="0" y="0" width="1280" height="720" fill="#FFFFFF"/><text x="1150" y="140" font-size="48" fill="#F2F2F2">This text has low contrast and overflows past the right edge</text></svg>"##
                    .into(),
            ),
        };
        let bad_report = inspect_ppt_slide(bad_slide, 2);
        assert_eq!(bad_report.slide_index, 2);
        assert!(bad_report.has_svg);
        assert!(!bad_report.passed);
        assert!(
            bad_report
                .warnings
                .iter()
                .any(|w| w.contains("Low contrast")),
            "expected low contrast warning, got: {:?}",
            bad_report.warnings
        );
        assert!(
            bad_report
                .warnings
                .iter()
                .any(|w| w.contains("overflow")),
            "expected overflow warning, got: {:?}",
            bad_report.warnings
        );
    }

    #[test]
    fn resolve_probe_model_uses_override_then_custom_then_default() {
        let mut settings = AppSettings::default();
        settings.openai.custom_models = vec!["  qwen4-max  ".into()];
        assert_eq!(
            resolve_probe_model(&settings, ProviderKind::OpenAI, Some("gpt-5.2")),
            "gpt-5.2"
        );
        assert_eq!(
            resolve_probe_model(&settings, ProviderKind::OpenAI, Some("   ")),
            "qwen4-max"
        );
        assert_eq!(
            resolve_probe_model(&settings, ProviderKind::OpenAI, None),
            "qwen4-max"
        );
    }

    #[tokio::test]
    async fn probe_provider_connection_rejects_missing_api_key() {
        let mut settings = AppSettings::default();
        settings.openai.api_key = String::new();
        let err = probe_provider_connection(settings, ProviderKind::OpenAI, Some("qwen4-max".into()))
            .await
            .unwrap_err();
        assert!(err.contains("OpenAI API key is not configured"));
    }

    #[test]
    fn dream_transcript_collection_flags_tool_errors_and_integrates_with_dream_cycle() {
        let dir = std::env::temp_dir().join(format!("cr_dream_backend_{}", uuid::Uuid::new_v4()));
        let storage = Storage::open(&dir).expect("open storage");
        let memory = MemoryStore::open(&dir).expect("open memory");

        let s1 = Session::new(
            "Active Session",
            SessionMode::Chat,
            ProviderKind::Anthropic,
            "claude-sonnet-4-6",
            None,
        );
        storage.create_session(&s1).unwrap();

        let mut archived = Session::new(
            "Archived Session",
            SessionMode::Chat,
            ProviderKind::Anthropic,
            "claude-sonnet-4-6",
            None,
        );
        archived.archived = true;
        storage.create_session(&archived).unwrap();

        // Archived session message should be excluded
        storage
            .save_message(&cr_core::Message::new(
                &archived.id,
                cr_core::Role::User,
                vec![cr_core::ContentBlock::Text {
                    text: "Always use archived-only-preference-xyz".into(),
                }],
            ))
            .unwrap();

        // Clean preference message in active session
        storage
            .save_message(&cr_core::Message::new(
                &s1.id,
                cr_core::Role::User,
                vec![cr_core::ContentBlock::Text {
                    text: "Please always use Rust with tokio for backend services.".into(),
                }],
            ))
            .unwrap();
        storage
            .save_message(&cr_core::Message::new(
                &s1.id,
                cr_core::Role::Assistant,
                vec![cr_core::ContentBlock::Text {
                    text: "Noted!".into(),
                }],
            ))
            .unwrap();

        // Adjacent tool error sequence
        storage
            .save_message(&cr_core::Message::new(
                &s1.id,
                cr_core::Role::User,
                vec![cr_core::ContentBlock::ToolResult {
                    tool_use_id: "tu-err".into(),
                    name: "workspace_run_command".into(),
                    content: "command failed with exit code 1".into(),
                    is_error: true,
                    image_base64: None,
                    image_media_type: None,
                }],
            ))
            .unwrap();
        storage
            .save_message(&cr_core::Message::new(
                &s1.id,
                cr_core::Role::User,
                vec![cr_core::ContentBlock::Text {
                    text: "Always prefer broken-tool-adjacent-setting.".into(),
                }],
            ))
            .unwrap();

        let turns = collect_dream_transcript_turns(&storage).unwrap();
        assert!(turns.iter().all(|t| !t.text.contains("archived-only-preference-xyz")));
        let clean_turn = turns
            .iter()
            .find(|t| t.text.contains("Rust with tokio"))
            .expect("clean user turn present");
        assert!(!clean_turn.has_tool_error);

        let adjacent_turn = turns
            .iter()
            .find(|t| t.text.contains("broken-tool-adjacent-setting"))
            .expect("adjacent user turn present");
        assert!(adjacent_turn.has_tool_error);

        let report = memory
            .run_dream_cycle(&turns, &DreamConfig::default())
            .expect("dream cycle succeeds");
        assert!(report.diary_entry.light_staged >= 1);

        let candidates = memory.list_dream_candidates(50).unwrap();
        let clean_cand = candidates
            .iter()
            .find(|c| c.content.contains("Rust with tokio"))
            .expect("clean candidate staged");
        assert!(!clean_cand.tainted);

        let tainted_cand = candidates
            .iter()
            .find(|c| c.content.contains("broken-tool-adjacent-setting"))
            .expect("tainted candidate quarantined");
        assert!(tainted_cand.tainted);

        let promoted = memory.promote_dream_candidate(&clean_cand.id).unwrap();
        assert!(promoted.content.contains("Rust with tokio"));
        memory.dismiss_dream_candidate(&tainted_cand.id).unwrap();

        let diary = memory.list_dream_diary(10).unwrap();
        assert_eq!(diary.len(), 1);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn opendesign_tauri_commands_list_directions_and_critique_artifacts() {
        let directions = list_design_directions();
        assert_eq!(directions.len(), 5);
        assert!(directions.iter().any(|d| d.id == "modern-minimal"));
        assert!(directions.iter().any(|d| d.id == "brutalist-experimental"));

        let bad = critique_design_artifact(
            r#"<div><img src="a.png"><p>Lorem ipsum placeholder text</p><button></button></div>"#
                .into(),
            "html".into(),
            Some("modern-minimal".into()),
            None,
        );
        assert_eq!(bad.round, 1);
        assert_eq!(bad.decision, cr_harness::RoundDecision::Continue);
        assert!(bad.must_fix_count >= 3);

        let good = critique_design_artifact(
            r##"<!doctype html><html><head><style>
                :root { --bg: #0D1117; --surface: #161B22; --fg: #E6EDF3; --muted: #8B949E; --border: #30363D; --accent: #2EA043; }
                main { max-width: 1200px; margin: 0 auto; display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); }
                button:hover, button:focus-visible { outline: 2px solid var(--accent); }
            </style></head><body><main><header><h1>生产集群观测控制台</h1></header><section><p>核心网关 P99 延迟 14.2ms，错误率 0.01%。</p><button>查看链路追踪</button></section></main></body></html>"##
                .into(),
            "html".into(),
            Some("tech-utility".into()),
            Some(2),
        );
        assert_eq!(good.round, 2);
        assert_eq!(good.must_fix_count, 0);
        assert_eq!(good.decision, cr_harness::RoundDecision::Ship);
    }

    #[test]
    fn export_office_document_and_session_files_produce_valid_outputs() {
        let dir = std::env::temp_dir().join(format!("cr_export_qa_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();

        // 1. Office exports: .docx, .xlsx, .pptx
        let docx_model = DocxModel {
            title: "Architecture Spec".into(),
            subtitle: Some("Q4 Review".into()),
            blocks: vec![
                cr_office::DocBlock::Heading {
                    level: 1,
                    text: "Overview".into(),
                },
                cr_office::DocBlock::Paragraph {
                    text: "Local-first Rust desktop agent.".into(),
                    align: None,
                },
            ],
            ..DocxModel::default()
        };
        let docx_path = dir.join("spec.docx");
        let docx_sz = export_office_document_core(
            "docx",
            &serde_json::to_string(&docx_model).unwrap(),
            docx_path.to_str().unwrap(),
        )
        .unwrap();
        assert!(docx_sz > 200);
        assert_eq!(&std::fs::read(&docx_path).unwrap()[0..2], b"PK");
        assert_eq!(read_docx(&docx_path).unwrap().title, "Architecture Spec");

        let xlsx_model = WorkbookModel {
            title: "Metrics".into(),
            sheets: vec![cr_office::SheetModel {
                name: "Summary".into(),
                rows: vec![
                    vec!["Quarter".into(), "Revenue".into()],
                    vec!["Q3".into(), "120".into()],
                    vec!["Q4".into(), "180".into()],
                    vec!["Total".into(), "=SUM(B2:B3)".into()],
                ],
                ..cr_office::SheetModel::default()
            }],
        };
        let xlsx_path = dir.join("metrics.xlsx");
        let xlsx_sz = export_office_document_core(
            "xlsx",
            &serde_json::to_string(&xlsx_model).unwrap(),
            xlsx_path.to_str().unwrap(),
        )
        .unwrap();
        assert!(xlsx_sz > 500);
        assert_eq!(&std::fs::read(&xlsx_path).unwrap()[0..2], b"PK");
        let rb = read_xlsx(&xlsx_path).unwrap();
        assert_eq!(rb.sheets[0].rows[3][1], "=SUM(B2:B3)");

        let pptx_model = PresentationModel {
            title: "Launch Deck".into(),
            theme_bg: "#FAF9F5".into(),
            theme_accent: "#D97757".into(),
            slides: vec![
                cr_office::SlideModel {
                    title: "Cover".into(),
                    subtitle: Some("Claude Rust".into()),
                    bullets: vec![],
                    notes: Some("Welcome".into()),
                    svg: Some(
                        r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720"><rect width="1280" height="720" fill="#FAF9F5"/><text x="80" y="160" font-size="48" fill="#1F1E1D">Launch Deck</text></svg>"##
                            .into(),
                    ),
                },
                cr_office::SlideModel {
                    title: "Highlights".into(),
                    subtitle: None,
                    bullets: vec!["KV-Cache stable".into(), "Vector-crisp PDF".into()],
                    notes: None,
                    svg: None,
                },
            ],
            svg_slides: None,
        };
        let pptx_path = dir.join("launch.pptx");
        let pptx_sz = export_office_document_core(
            "pptx",
            &serde_json::to_string(&pptx_model).unwrap(),
            pptx_path.to_str().unwrap(),
        )
        .unwrap();
        assert!(pptx_sz > 1000);
        assert_eq!(&std::fs::read(&pptx_path).unwrap()[0..2], b"PK");
        assert_eq!(read_pptx(&pptx_path).unwrap().slides.len(), 2);

        // 2. Session exports: .md, .html, .json, and .pdf
        let session = Session::new(
            "QA Session <2026>",
            SessionMode::Chat,
            ProviderKind::OpenAI,
            "qwen4-max",
            None,
        );
        let msgs = vec![
            cr_core::Message::new(
                &session.id,
                cr_core::Role::User,
                vec![cr_core::ContentBlock::Text {
                    text: "Summarize KV-Cache".into(),
                }],
            ),
            cr_core::Message::new(
                &session.id,
                cr_core::Role::Assistant,
                vec![
                    cr_core::ContentBlock::Thinking {
                        thinking: "Check workspace files first.".into(),
                        signature: None,
                    },
                    cr_core::ContentBlock::ToolUse {
                        id: "tc_1".into(),
                        name: "workspace_write_file".into(),
                        input: serde_json::json!({"path": "demo.html", "content": "<h1>Hi</h1>"}),
                        thought_signature: None,
                    },
                ],
            ),
            cr_core::Message::new(
                &session.id,
                cr_core::Role::User,
                vec![cr_core::ContentBlock::ToolResult {
                    tool_use_id: "tc_1".into(),
                    name: "workspace_write_file".into(),
                    content: "Created '/tmp/demo.html'".into(),
                    is_error: false,
                    image_base64: None,
                    image_media_type: None,
                }],
            ),
            cr_core::Message::new(
                &session.id,
                cr_core::Role::Assistant,
                vec![cr_core::ContentBlock::Text {
                    text: "Prefix stays stable across turns.".into(),
                }],
            ),
        ];

        let md_path = dir.join("session.md");
        export_session_file_core(&session, &msgs, "md", md_path.to_str().unwrap()).unwrap();
        let md_body = std::fs::read_to_string(&md_path).unwrap();
        assert!(md_body.contains("# QA Session <2026>"));
        assert!(md_body.contains("Summarize KV-Cache"));
        assert!(md_body.contains("思考过程"));
        assert!(md_body.contains("workspace_write_file"));
        assert!(md_body.contains("Created '/tmp/demo.html'"));

        let html_path = dir.join("session.html");
        export_session_file_core(&session, &msgs, "html", html_path.to_str().unwrap()).unwrap();
        let html_body = std::fs::read_to_string(&html_path).unwrap();
        assert!(html_body.contains("<!DOCTYPE html>"));
        assert!(html_body.contains("QA Session &lt;2026&gt;"));
        assert!(html_body.contains("workspace_write_file"));
        assert!(html_body.contains("工具执行结果"));

        let json_path = dir.join("session.json");
        export_session_file_core(&session, &msgs, "json", json_path.to_str().unwrap()).unwrap();
        let parsed: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(&json_path).unwrap()).unwrap();
        assert_eq!(parsed["messages"].as_array().unwrap().len(), 4);

        let pdf_path = dir.join("session.pdf");
        if let Ok(pdf_sz) =
            export_session_file_core(&session, &msgs, "pdf", pdf_path.to_str().unwrap())
        {
            assert!(pdf_sz > 1000);
            assert_eq!(&std::fs::read(&pdf_path).unwrap()[0..4], b"%PDF");
        }

        assert!(export_office_document_core("invalid", "{}", dir.join("x").to_str().unwrap()).is_err());
        assert!(export_session_file_core(&session, &msgs, "xml", dir.join("y").to_str().unwrap()).is_err());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn preview_server_delivers_eval_callback_and_preview_html() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let pages = Arc::new(Mutex::new(HashMap::new()));
        pages
            .lock()
            .unwrap()
            .insert("hello".to_string(), "<h1>Hello Orrery</h1>".to_string());
        let port_slot = Arc::new(Mutex::new(None));
        let mounted_dirs = Arc::new(Mutex::new(HashMap::new()));
        let eval_cbs: EvalCallbackMap = Arc::new(Mutex::new(HashMap::new()));

        let port = ensure_preview_server(
            pages.clone(),
            mounted_dirs.clone(),
            port_slot.clone(),
            eval_cbs.clone(),
        )
        .await
        .unwrap();

        // 1. Register a callback and POST JSON result to /__orrery_eval_cb/<id>
        let (tx, rx) = tokio::sync::oneshot::channel();
        eval_cbs.lock().unwrap().insert("cb-test-1".to_string(), tx);
        let payload = r#"{"ok":true,"value":{"scenes":13,"status":"pass"}}"#;
        let mut s = tokio::net::TcpStream::connect(("127.0.0.1", port))
            .await
            .unwrap();
        let req = format!(
            "POST /__orrery_eval_cb/cb-test-1 HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: {}\r\n\r\n{payload}",
            payload.len()
        );
        s.write_all(req.as_bytes()).await.unwrap();
        let mut resp_buf = Vec::new();
        s.read_to_end(&mut resp_buf).await.unwrap();
        let resp_str = String::from_utf8_lossy(&resp_buf);
        assert!(resp_str.contains("200 OK"));
        assert!(resp_str.contains("Access-Control-Allow-Origin: *"));
        let received = rx.await.unwrap();
        assert_eq!(received, payload);

        // 2. Verify GET /preview/hello still serves the registered HTML
        let mut s2 = tokio::net::TcpStream::connect(("127.0.0.1", port))
            .await
            .unwrap();
        s2.write_all(b"GET /preview/hello HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n")
            .await
            .unwrap();
        let mut resp2 = Vec::new();
        s2.read_to_end(&mut resp2).await.unwrap();
        assert!(String::from_utf8_lossy(&resp2).contains("<h1>Hello Orrery</h1>"));
    }

    #[tokio::test]
    async fn preview_server_decodes_chunked_eval_callbacks() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let pages = Arc::new(Mutex::new(HashMap::new()));
        let mounted_dirs = Arc::new(Mutex::new(HashMap::new()));
        let port_slot = Arc::new(Mutex::new(None));
        let eval_cbs: EvalCallbackMap = Arc::new(Mutex::new(HashMap::new()));

        let port = ensure_preview_server(
            pages.clone(),
            mounted_dirs.clone(),
            port_slot.clone(),
            eval_cbs.clone(),
        )
        .await
        .unwrap();

        let (tx, rx) = tokio::sync::oneshot::channel();
        eval_cbs
            .lock()
            .unwrap()
            .insert("cb-chunked-1".to_string(), tx);

        let part1 = r#"{"ok":true,"value":{"msg":"#;
        let part2 = r#""hello chunked world"}}"#;
        let chunked_body = format!(
            "{:x}\r\n{}\r\n{:x}\r\n{}\r\n0\r\n\r\n",
            part1.len(),
            part1,
            part2.len(),
            part2
        );
        let req = format!(
            "POST /__orrery_eval_cb/cb-chunked-1 HTTP/1.1\r\nHost: 127.0.0.1\r\nTransfer-Encoding: chunked\r\n\r\n{chunked_body}"
        );

        let mut s = tokio::net::TcpStream::connect(("127.0.0.1", port))
            .await
            .unwrap();
        // Send in two separate TCP writes to verify incremental chunked reassembly
        let mid = req.len() / 2;
        s.write_all(&req.as_bytes()[..mid]).await.unwrap();
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        s.write_all(&req.as_bytes()[mid..]).await.unwrap();

        let mut resp_buf = Vec::new();
        s.read_to_end(&mut resp_buf).await.unwrap();
        assert!(String::from_utf8_lossy(&resp_buf).contains("200 OK"));

        let received = rx.await.unwrap();
        assert_eq!(received, format!("{part1}{part2}"));

        // Unit check decode_chunked_body directly with chunk extension and incomplete input
        assert_eq!(
            decode_chunked_body(b"5;ext=1\r\nhello\r\n0\r\n\r\n", 1024),
            Some(b"hello".to_vec())
        );
        assert_eq!(decode_chunked_body(b"5\r\nhel", 1024), None);
    }

    #[test]
    fn find_local_file_in_roots_matches_relpath_and_basename() {
        let dir = std::env::temp_dir().join(format!("cr_find_html_{}", uuid::Uuid::new_v4()));
        let sub = dir.join("tlbs");
        std::fs::create_dir_all(&sub).unwrap();
        let target = sub.join("the-last-boring-slide.html");
        std::fs::write(&target, "<h1>Slide</h1>").unwrap();

        assert_eq!(
            find_local_file_in_roots(std::slice::from_ref(&dir), "/the-last-boring-slide.html"),
            Some(target.clone())
        );
        assert_eq!(
            find_local_file_in_roots(std::slice::from_ref(&dir), "tlbs/the-last-boring-slide.html"),
            Some(target)
        );
        assert_eq!(
            find_local_file_in_roots(std::slice::from_ref(&dir), "../etc/passwd"),
            None
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn copy_workspace_file_core_copies_binary_and_large_text_losslessly_and_blocks_traversal() {
        let dir = std::env::temp_dir().join(format!("cr_copy_ws_{}", uuid::Uuid::new_v4()));
        let ws = dir.join("ws");
        let out = dir.join("out");
        std::fs::create_dir_all(&ws).unwrap();

        // 1. Binary file with NUL bytes & arbitrary octets (e.g. PNG/PPTX payload)
        let mut bin_bytes = vec![0x50, 0x4B, 0x03, 0x04, 0x00, 0xFF, 0x89, b'P', b'N', b'G'];
        bin_bytes.extend((0u8..=255u8).cycle().take(65_536));
        std::fs::write(ws.join("deck.pptx"), &bin_bytes).unwrap();
        let out_bin = out.join("nested").join("deck.pptx");
        let rep_bin = copy_workspace_file_core(
            ws.to_str().unwrap(),
            "deck.pptx",
            out_bin.to_str().unwrap(),
        )
        .unwrap();
        assert_eq!(rep_bin.format, "pptx");
        assert_eq!(rep_bin.size_bytes, bin_bytes.len() as u64);
        assert_eq!(std::fs::read(&out_bin).unwrap(), bin_bytes);

        // 2. Large (>48KB) text file copied losslessly with ZERO line-number prefixes
        let mut big_text = String::new();
        for i in 0..2000 {
            big_text.push_str(&format!("line-{i}: alpha beta gamma delta epsilon zeta\n"));
        }
        assert!(big_text.len() > 60_000);
        std::fs::write(ws.join("big.html"), &big_text).unwrap();
        let out_text = out.join("big.html");
        let rep_text = copy_workspace_file_core(
            ws.to_str().unwrap(),
            "big.html",
            out_text.to_str().unwrap(),
        )
        .unwrap();
        assert_eq!(rep_text.format, "html");
        assert_eq!(rep_text.size_bytes, big_text.len() as u64);
        let copied_text = std::fs::read_to_string(&out_text).unwrap();
        assert_eq!(copied_text, big_text);
        assert!(!copied_text.contains("    1 | "));

        // 3. Reject `..` path traversal outside workspace
        std::fs::write(dir.join("secret.txt"), "top-secret").unwrap();
        let out_escape = out.join("escape.txt");
        assert!(copy_workspace_file_core(
            ws.to_str().unwrap(),
            "../secret.txt",
            out_escape.to_str().unwrap(),
        )
        .is_err());
        assert!(!out_escape.exists());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn preview_server_serves_local_static_mounts_with_mime_types_and_blocks_traversal() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let root = std::env::temp_dir().join(format!("cr_local_mount_{}", uuid::Uuid::new_v4()));
        let site = root.join("site");
        std::fs::create_dir_all(&site).unwrap();
        std::fs::write(root.join("secret.txt"), "SHOULD_NEVER_LEAK").unwrap();
        std::fs::write(
            site.join("index.html"),
            "<!doctype html><html><body><h1>Home</h1><script src=\"app.js\"></script></body></html>",
        )
        .unwrap();
        std::fs::write(site.join("app.js"), "console.log('orrery-ok');").unwrap();
        std::fs::write(site.join("style.css"), "body { color: #1A1A18; }").unwrap();
        std::fs::write(site.join("中文 演示.html"), "<h1>中文标题</h1>").unwrap();

        let pages = Arc::new(Mutex::new(HashMap::new()));
        let mounted_dirs = Arc::new(Mutex::new(HashMap::new()));
        let port_slot = Arc::new(Mutex::new(None));
        let eval_cbs: EvalCallbackMap = Arc::new(Mutex::new(HashMap::new()));

        let mount_id = register_mounted_dir(&mounted_dirs, &site).unwrap();
        let port = ensure_preview_server(
            pages.clone(),
            mounted_dirs.clone(),
            port_slot.clone(),
            eval_cbs.clone(),
        )
        .await
        .unwrap();

        async fn http_get(port: u16, path: &str) -> String {
            let mut s = tokio::net::TcpStream::connect(("127.0.0.1", port))
                .await
                .unwrap();
            let req = format!("GET {path} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n");
            s.write_all(req.as_bytes()).await.unwrap();
            let mut buf = Vec::new();
            s.read_to_end(&mut buf).await.unwrap();
            String::from_utf8_lossy(&buf).into_owned()
        }

        // Directory root -> index.html with text/html
        let resp_root = http_get(port, &format!("/local/{mount_id}/")).await;
        assert!(resp_root.starts_with("HTTP/1.1 200 OK"));
        assert!(resp_root.contains("Content-Type: text/html; charset=utf-8"));
        assert!(resp_root.contains("<h1>Home</h1>"));

        // JavaScript asset -> application/javascript
        let resp_js = http_get(port, &format!("/local/{mount_id}/app.js")).await;
        assert!(resp_js.starts_with("HTTP/1.1 200 OK"));
        assert!(resp_js.contains("Content-Type: application/javascript; charset=utf-8"));
        assert!(resp_js.contains("orrery-ok"));

        // CSS asset -> text/css
        let resp_css = http_get(port, &format!("/local/{mount_id}/style.css")).await;
        assert!(resp_css.starts_with("HTTP/1.1 200 OK"));
        assert!(resp_css.contains("Content-Type: text/css; charset=utf-8"));
        assert!(resp_css.contains("#1A1A18"));

        // Percent-encoded Chinese + space filename
        let encoded_zh = percent_encode_path_segment("中文 演示.html");
        let resp_zh = http_get(port, &format!("/local/{mount_id}/{encoded_zh}")).await;
        assert!(resp_zh.starts_with("HTTP/1.1 200 OK"));
        assert!(resp_zh.contains("<h1>中文标题</h1>"));

        // Raw `..` traversal blocked with 403/404 and zero secret leakage
        let resp_trav1 = http_get(port, &format!("/local/{mount_id}/../secret.txt")).await;
        assert!(
            resp_trav1.starts_with("HTTP/1.1 403") || resp_trav1.starts_with("HTTP/1.1 404"),
            "unexpected status: {resp_trav1}"
        );
        assert!(!resp_trav1.contains("SHOULD_NEVER_LEAK"));

        // ETag + 304 Not Modified + HEAD without body + Cache-Control for orrery-avatars
        let etag_line = resp_js
            .lines()
            .find(|l| l.to_ascii_lowercase().starts_with("etag:"))
            .expect("ETag header should be present");
        let etag_val = etag_line.split_once(':').unwrap().1.trim();

        let mut s_304 = tokio::net::TcpStream::connect(("127.0.0.1", port))
            .await
            .unwrap();
        let req_304 = format!(
            "GET /local/{mount_id}/app.js HTTP/1.1\r\nHost: 127.0.0.1\r\nIf-None-Match: {etag_val}\r\n\r\n"
        );
        s_304.write_all(req_304.as_bytes()).await.unwrap();
        let mut buf_304 = Vec::new();
        s_304.read_to_end(&mut buf_304).await.unwrap();
        let resp_304 = String::from_utf8_lossy(&buf_304);
        assert!(resp_304.starts_with("HTTP/1.1 304 Not Modified"), "{resp_304}");
        assert!(!resp_304.contains("orrery-ok"));

        let mut s_head = tokio::net::TcpStream::connect(("127.0.0.1", port))
            .await
            .unwrap();
        let req_head = format!("HEAD /local/{mount_id}/app.js HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n");
        s_head.write_all(req_head.as_bytes()).await.unwrap();
        let mut buf_head = Vec::new();
        s_head.read_to_end(&mut buf_head).await.unwrap();
        let resp_head = String::from_utf8_lossy(&buf_head);
        assert!(resp_head.starts_with("HTTP/1.1 200 OK"), "{resp_head}");
        assert!(resp_head.contains("Content-Length: 25"), "{resp_head}");
        assert!(!resp_head.contains("orrery-ok"));

        {
            let mut m = mounted_dirs.lock().unwrap();
            m.insert(AVATARS_MOUNT_ID.to_string(), site.clone());
        }
        let resp_avatar = http_get(port, "/local/orrery-avatars/app.js").await;
        assert!(resp_avatar.starts_with("HTTP/1.1 200 OK"));
        assert!(
            resp_avatar.contains("Cache-Control: public, max-age=3600"),
            "{resp_avatar}"
        );
        {
            let mut m = mounted_dirs.lock().unwrap();
            m.remove(AVATARS_MOUNT_ID);
        }

        // Percent-encoded `%2e%2e` traversal blocked with 403/404
        let resp_trav2 = http_get(port, &format!("/local/{mount_id}/%2e%2e/secret.txt")).await;
        assert!(
            resp_trav2.starts_with("HTTP/1.1 403") || resp_trav2.starts_with("HTTP/1.1 404"),
            "unexpected status: {resp_trav2}"
        );
        assert!(!resp_trav2.contains("SHOULD_NEVER_LEAK"));

        // Cap mounted_dirs at 24 entries (evicting oldest)
        let cap_root = root.join("cap");
        let mut ids = Vec::new();
        for i in 0..26 {
            let sub = cap_root.join(format!("d{i}"));
            std::fs::create_dir_all(&sub).unwrap();
            ids.push(register_mounted_dir(&mounted_dirs, &sub).unwrap());
        }
        let guard = mounted_dirs.lock().unwrap();
        assert_eq!(guard.len(), 24);
        assert!(!guard.contains_key(&mount_id), "oldest mount should be evicted");
        assert!(guard.contains_key(ids.last().unwrap()));

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn percent_decode_path_handles_chinese_and_spaces_cleanly() {
        let encoded = percent_encode_path_segment("项目 报告/2026年+总结.html");
        assert_eq!(
            percent_decode_path(&encoded),
            "项目 报告/2026年+总结.html"
        );
        assert_eq!(
            percent_decode_path("/%E4%B8%AD%E6%96%87%20%E6%BC%94%E7%A4%BA/index%20page.html"),
            "/中文 演示/index page.html"
        );
        // Preserves literal '+' and malformed '%' sequences
        assert_eq!(percent_decode_path("a+b%20c%ZZ%2"), "a+b c%ZZ%2");

        // Query & fragment preservation helper
        let rebuilt = append_query_and_fragment(
            "http://127.0.0.1:9000/local/m1/index.html".into(),
            Some("slide=3&v=111&theme=dark"),
            999,
            Some("sec-2"),
        );
        assert_eq!(
            rebuilt,
            "http://127.0.0.1:9000/local/m1/index.html?slide=3&theme=dark&v=999#sec-2"
        );
    }

    #[test]
    fn ensure_pet_personal_session_reuses_dedicated_session_and_recreates_if_deleted() {
        let dir = std::env::temp_dir().join(format!("cr_pet_sess_{}", uuid::Uuid::new_v4()));
        let storage = Storage::open(&dir).expect("open storage");

        let mut settings = AppSettings {
            default_provider: ProviderKind::Anthropic,
            default_model: "claude-sonnet-4-6".into(),
            ..AppSettings::default()
        };
        settings.anthropic.api_key = String::new();
        settings.openai.api_key = "test-openai-key".into();
        settings.openai.custom_models = vec!["qwen4-max".into()];
        storage.save_settings(&settings).unwrap();

        let mut pet = PetState {
            name: "小橘".into(),
            ..PetState::default()
        };

        // 1. First call creates ONE pinned Chat session using configured provider/model
        let first = ensure_pet_personal_session(&storage, &mut pet).unwrap();
        assert_eq!(first.title, "✨ 小橘 · 私人伴侣");
        assert_eq!(first.mode, SessionMode::Chat);
        assert!(first.pinned);
        assert_eq!(first.provider, ProviderKind::OpenAI);
        assert_eq!(first.model, "qwen4-max");
        assert_eq!(pet.personal_session_id.as_deref(), Some(first.id.as_str()));
        let persisted_pet = storage.load_pet_state().unwrap();
        assert_eq!(
            persisted_pet.personal_session_id.as_deref(),
            Some(first.id.as_str())
        );

        // 2. Even after newer sessions are created, repeated calls always reuse the same personal session
        let mut newer = Session::new(
            "Other Newer Session",
            SessionMode::Chat,
            ProviderKind::Anthropic,
            "claude-sonnet-4-6",
            None,
        );
        newer.updated_at = first.updated_at + chrono::Duration::seconds(30);
        storage.create_session(&newer).unwrap();

        let reused = ensure_pet_personal_session(&storage, &mut pet).unwrap();
        assert_eq!(reused.id, first.id);

        // 3. If the personal session is deleted, next call cleanly recreates and re-pins a new one
        storage.delete_session(&first.id).unwrap();
        let recreated = ensure_pet_personal_session(&storage, &mut pet).unwrap();
        assert_ne!(recreated.id, first.id);
        assert!(recreated.pinned);
        assert_eq!(recreated.title, "✨ 小橘 · 私人伴侣");
        assert_eq!(
            pet.personal_session_id.as_deref(),
            Some(recreated.id.as_str())
        );
        let reloaded_pet = storage.load_pet_state().unwrap();
        assert_eq!(
            reloaded_pet.personal_session_id.as_deref(),
            Some(recreated.id.as_str())
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn pet_window_mode_sizing_anchors_bottom_center_and_clamps_to_monitor() {
        assert_eq!(pet_window_logical_size("compact"), (240.0, 240.0));
        assert_eq!(pet_window_logical_size("popover"), (350.0, 520.0));
        assert_eq!(pet_window_logical_size("chat"), (380.0, 540.0));
        assert_eq!(pet_window_logical_size("expanded"), (440.0, 640.0));
        assert_eq!(pet_window_logical_size("unknown"), (240.0, 240.0));

        // 2x Retina display: 3024x1964 physical px
        let monitor = Some((0, 0, 3024, 1964));
        // Compact window at bottom-right area: (2000, 1300), size 480x480
        // bottom_y = 1780, center_x = 2240
        let (x, y, w, h) =
            compute_pet_window_rect(2000, 1300, 480, 480, 400.0, 560.0, 2.0, monitor);
        assert_eq!((w, h), (800, 1120));
        // Bottom-center stays pinned: center_x - 400 = 1840, bottom_y - 1120 = 660
        assert_eq!((x, y), (1840, 660));
        assert_eq!(x + (w as i32) / 2, 2240);
        assert_eq!(y + h as i32, 1780);

        // Near top edge: expanding must clamp y to top_margin (28 * 2 = 56) so header never clips
        let (x_top, y_top, w_top, h_top) =
            compute_pet_window_rect(1000, 200, 480, 480, 400.0, 560.0, 2.0, monitor);
        assert_eq!((w_top, h_top), (800, 1120));
        assert_eq!(x_top, 840);
        assert_eq!(y_top, 56);

        // Near right edge: expanding must clamp x to monitor right edge (3024 - 800 = 2224)
        let (x_right, y_right, _, _) =
            compute_pet_window_rect(2544, 1300, 480, 480, 400.0, 560.0, 2.0, monitor);
        assert_eq!(x_right, 2224);
        assert_eq!(y_right, 660);

        // Transparent area click-through hit testing
        let rects = vec![PetHitRect {
            x: 76.0,
            y: 90.0,
            w: 88.0,
            h: 118.0,
        }];
        // Inside mascot body -> interactive (hit = true)
        assert!(pet_cursor_hits_any_rect(120.0, 150.0, 240.0, 240.0, &rects, false));
        // Transparent margin beside/above mascot -> click-through (hit = false)
        assert!(!pet_cursor_hits_any_rect(30.0, 150.0, 240.0, 240.0, &rects, false));
        assert!(!pet_cursor_hits_any_rect(120.0, 40.0, 240.0, 240.0, &rects, false));
        // Drag lock keeps window interactive even if cursor briefly leads window
        assert!(pet_cursor_hits_any_rect(30.0, 40.0, 240.0, 240.0, &rects, true));
    }

    #[test]
    fn companion_reminder_upsert_and_scheduler_selection_respect_quiet_hours_and_one_shot() {
        let t0 = chrono::DateTime::parse_from_rfc3339("2026-06-01T08:00:00Z")
            .unwrap()
            .with_timezone(&chrono::Utc);
        let mut pet = PetState::default();
        assert_eq!(pet.reminders.len(), 5);

        // Updating built-in water reminder modifies in-place instead of duplicating
        let (water, updated) = upsert_companion_reminder_on_pet(
            &mut pet,
            "定时喝水提醒",
            "water",
            Some(45),
            None,
            None,
            Some("喝温水"),
            t0,
        )
        .unwrap();
        assert!(updated);
        assert_eq!(water.id, "rem-water");
        assert_eq!(water.interval_minutes, Some(45));
        assert_eq!(water.note, "喝温水");
        assert_eq!(pet.reminders.len(), 5);

        // Adding a one-shot reminder adds a new entry without clobbering built-in water
        let (once, updated_once) = upsert_companion_reminder_on_pet(
            &mut pet,
            "产品评审会",
            "custom",
            None,
            None,
            Some(15),
            Some("准备原型图"),
            t0,
        )
        .unwrap();
        assert!(!updated_once);
        assert!(once.fire_at.is_some());
        assert_eq!(pet.reminders.len(), 6);

        // Invalid daily_time and empty title are rejected
        assert!(upsert_companion_reminder_on_pet(&mut pet, "   ", "custom", Some(10), None, None, None, t0).is_err());
        assert!(upsert_companion_reminder_on_pet(&mut pet, "Bad time", "custom", None, Some("25:99"), None, None, t0).is_err());

        // Quiet hour (03:00 inside 0..7): recurring water due at +60m is skipped,
        // BUT explicit user one-shot fire_at still fires and disables itself!
        let picked_quiet = pick_due_companion_reminder(
            &mut pet,
            t0 + chrono::Duration::minutes(60),
            3,
            "03:00",
            "2026-06-01",
            t0,
        )
        .expect("explicit one-shot must fire during quiet hours");
        assert_eq!(picked_quiet.0, "custom");
        assert_eq!(picked_quiet.1, "产品评审会");
        let saved_once = pet.reminders.iter().find(|r| r.id == once.id).unwrap();
        assert!(!saved_once.enabled);
        assert!(saved_once.last_fired_at.is_some());

        // Still quiet at 03:01 -> recurring water stays suppressed
        assert!(pick_due_companion_reminder(
            &mut pet,
            t0 + chrono::Duration::minutes(61),
            3,
            "03:01",
            "2026-06-01",
            t0,
        )
        .is_none());

        // Outside quiet hours (10:00) -> water fires, and only ONE reminder per tick
        let picked_day = pick_due_companion_reminder(
            &mut pet,
            t0 + chrono::Duration::minutes(120),
            10,
            "10:00",
            "2026-06-01",
            t0,
        )
        .expect("water reminder should fire outside quiet hours");
        assert_eq!(picked_day.0, "water");

        // Disabled proactive care suppresses everything
        pet.care.proactive_enabled = false;
        assert!(pick_due_companion_reminder(
            &mut pet,
            t0 + chrono::Duration::minutes(300),
            14,
            "14:00",
            "2026-06-01",
            t0,
        )
        .is_none());

        // AppleScript escaping safety
        assert_eq!(
            escape_applescript_string("说 \"喝水\" \\ 休息\n马上!"),
            r#"说 \"喝水\" \\ 休息 马上!"#
        );
    }

    #[test]
    fn sanitize_user_text_strips_macos_arrow_control_and_pua_leaks() {
        assert_eq!(
            sanitize_user_text("下午 2 点开始\x1d\x1d\x1c\x1e\x1f\u{F700}\u{F701}\u{F702}\u{F703}\x7f"),
            "下午 2 点开始"
        );
        // Preserves newlines, tabs, Chinese, ASCII, and emoji
        assert_eq!(
            sanitize_user_text("第一行\n\t第二行 ✨\r\nOK"),
            "第一行\n\t第二行 ✨\r\nOK"
        );
    }

    #[test]
    fn proactive_startup_wake_anti_burst_and_active_chat_policy() {
        let mut pet = PetState::default();
        pet.care.proactive_enabled = true;
        pet.care.quiet_start_hour = 0;
        pet.care.quiet_end_hour = 7;

        let wake_time = chrono::DateTime::parse_from_rfc3339("2026-12-12T02:56:00Z")
            .unwrap()
            .with_timezone(&chrono::Utc);
        let yesterday = wake_time - chrono::Duration::hours(10);

        // Simulate stale last_fired_at from yesterday night on water/stretch/checkin
        for r in &mut pet.reminders {
            if r.interval_minutes.is_some() {
                r.last_fired_at = Some(yesterday);
            }
        }

        // 1. 1 minute after boot/wake: none of water/stretch/checkin fire (stale yesterday anchor ignored)
        assert!(pick_due_companion_reminder_with_policy(
            &mut pet,
            wake_time + chrono::Duration::minutes(1),
            10,
            "10:57",
            "2026-12-12",
            wake_time,
            None,
            None,
        )
        .is_none());

        // 2. Startup grace (< 5 min): even daily_plan / morning are deferred right after boot/wake
        assert!(!non_urgent_proactive_allowed(
            &pet,
            wake_time + chrono::Duration::minutes(2),
            wake_time,
            None,
            None,
        ));
        assert!(non_urgent_proactive_allowed(
            &pet,
            wake_time + chrono::Duration::minutes(5),
            wake_time,
            None,
            None,
        ));

        // 3. Active conversation (< 10 min since last chat): non-urgent proactive deferred
        let recent_chat = wake_time + chrono::Duration::minutes(55);
        assert!(pick_due_companion_reminder_with_policy(
            &mut pet,
            wake_time + chrono::Duration::minutes(60),
            11,
            "11:56",
            "2026-12-12",
            wake_time,
            Some(recent_chat),
            None,
        )
        .is_none());

        // 4. After chat goes quiet (>= 10 min) and >= 60 min active: water fires
        let picked_water = pick_due_companion_reminder_with_policy(
            &mut pet,
            wake_time + chrono::Duration::minutes(75),
            12,
            "12:11",
            "2026-12-12",
            wake_time,
            Some(recent_chat),
            None,
        )
        .expect("water should fire after 75m active and 20m quiet chat");
        assert_eq!(picked_water.0, "water");
        assert!(!picked_water.3);

        // 5. Global 20m cooldown prevents stretch (due at 75m) from firing 1 minute after water!
        assert!(pick_due_companion_reminder_with_policy(
            &mut pet,
            wake_time + chrono::Duration::minutes(76),
            12,
            "12:12",
            "2026-12-12",
            wake_time,
            None,
            Some(wake_time + chrono::Duration::minutes(75)),
        )
        .is_none());

        // 6. After 20m cooldown passes (+95m), stretch can fire cleanly
        let picked_stretch = pick_due_companion_reminder_with_policy(
            &mut pet,
            wake_time + chrono::Duration::minutes(95),
            12,
            "12:31",
            "2026-12-12",
            wake_time,
            None,
            Some(wake_time + chrono::Duration::minutes(75)),
        )
        .expect("stretch should fire after 20m global cooldown");
        assert_eq!(picked_stretch.0, "stretch");

        // 7. Explicit one-shot fire_at STILL fires immediately even during startup grace & active chat!
        let _ = upsert_companion_reminder_on_pet(
            &mut pet,
            "紧急会议",
            "custom",
            None,
            None,
            Some(1),
            None,
            wake_time,
        )
        .unwrap();
        let urgent = pick_due_companion_reminder_with_policy(
            &mut pet,
            wake_time + chrono::Duration::minutes(1),
            10,
            "10:57",
            "2026-12-12",
            wake_time,
            Some(wake_time),
            Some(wake_time),
        )
        .expect("explicit one-shot must bypass startup grace & cooldown");
        assert_eq!(urgent.1, "紧急会议");
        assert!(urgent.3);
    }

    #[tokio::test]
    async fn companion_proactive_message_persists_assistant_message_with_fallback_when_offline() {
        let dir = std::env::temp_dir().join(format!("cr_proactive_{}", uuid::Uuid::new_v4()));
        let storage = Storage::open(&dir).expect("open storage");
        let memory = MemoryStore::open(&dir).expect("open memory");

        // Ensure no API keys configured so LLM cleanly falls back
        let mut settings = AppSettings::default();
        settings.anthropic.api_key = String::new();
        settings.openai.api_key = String::new();
        settings.gemini.api_key = String::new();
        storage.save_settings(&settings).unwrap();

        let mut pet = PetState {
            name: "小星".into(),
            personality: "warm".into(),
            ..PetState::default()
        };
        pet.care.macos_notification = false;
        storage.save_pet_state(&pet).unwrap();
        memory
            .add("preference", "叫我阿哲，喜欢喝温水", vec!["auto_learned".into()], 4, None)
            .unwrap();

        let (session, msg, updated_pet) = generate_and_persist_companion_proactive_message(
            &storage,
            &memory,
            "water",
            "定时喝水提醒",
            "记得加片柠檬",
        )
        .await
        .expect("proactive fallback message succeeds");

        assert_eq!(msg.role, cr_core::Role::Assistant);
        assert_eq!(msg.session_id, session.id);
        assert!(msg.plain_text().contains("记得加片柠檬"));
        assert!(!updated_pet.last_interaction_line.is_empty());
        assert_eq!(
            updated_pet.personal_session_id.as_deref(),
            Some(session.id.as_str())
        );

        let saved_msgs = storage.list_messages(&session.id).unwrap();
        assert_eq!(saved_msgs.len(), 1);
        assert_eq!(saved_msgs[0].id, msg.id);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn eternal_session_compaction_offline_preserves_recent_messages_and_tracks_stats() {
        let dir = std::env::temp_dir().join(format!("cr_eternal_compact_{}", uuid::Uuid::new_v4()));
        let storage = Storage::open(&dir).expect("open storage");

        let mut pet = PetState {
            name: "星灵".into(),
            ..PetState::default()
        };
        pet.care.compact_keep_recent = 6;
        pet.care.compact_message_threshold = 12;
        storage.save_pet_state(&pet).unwrap();

        let session = ensure_pet_personal_session(&storage, &mut pet).unwrap();
        let base_ts = chrono::Utc::now() - chrono::Duration::minutes(40);
        for i in 0..20 {
            let role = if i % 2 == 0 {
                cr_core::Role::User
            } else {
                cr_core::Role::Assistant
            };
            let mut m = cr_core::Message::new(
                &session.id,
                role,
                vec![cr_core::ContentBlock::Text {
                    text: format!("message-{i:02}: 讨论日程与记忆归档 #{i}"),
                }],
            );
            m.created_at = base_ts + chrono::Duration::minutes(i as i64);
            storage.save_message(&m).unwrap();
        }

        let (compacted, archived, remaining) =
            compact_eternal_session_offline(&storage, &mut pet, false).unwrap();
        assert!(compacted);
        assert_eq!(archived, 14);
        assert_eq!(remaining, 7);
        assert_eq!(pet.care.total_compactions, 1);
        assert_eq!(pet.care.total_archived_messages, 14);
        assert!(pet.care.last_compacted_at.is_some());

        let persisted = storage.list_messages(&session.id).unwrap();
        assert_eq!(persisted.len(), 7);
        assert_eq!(persisted[0].role, cr_core::Role::Assistant);
        assert!(persisted[0].plain_text().contains("<eternal_memory_summary>"));
        assert!(persisted[0].plain_text().contains("已折叠 14 条历史消息"));
        // Exact last 6 messages preserved verbatim in chronological order
        assert!(persisted[1].plain_text().contains("message-14:"));
        assert!(persisted[6].plain_text().contains("message-19:"));

        // Second non-forced call below threshold (7 < 12) does not compact again
        let (compacted2, archived2, remaining2) =
            compact_eternal_session_offline(&storage, &mut pet, false).unwrap();
        assert!(!compacted2);
        assert_eq!(archived2, 0);
        assert_eq!(remaining2, 7);
        assert_eq!(pet.care.total_compactions, 1);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn companion_diary_creation_offline_and_narrative_editing_persist_cleanly() {
        let dir = std::env::temp_dir().join(format!("cr_diary_test_{}", uuid::Uuid::new_v4()));
        let storage = Storage::open(&dir).expect("open storage");
        let memory = MemoryStore::open(&dir).expect("open memory");

        let mut settings = AppSettings::default();
        settings.anthropic.api_key = String::new();
        settings.openai.api_key = String::new();
        settings.gemini.api_key = String::new();
        storage.save_settings(&settings).unwrap();

        let mut pet = PetState {
            name: "小星".into(),
            ..PetState::default()
        };
        storage.save_pet_state(&pet).unwrap();
        let session = ensure_pet_personal_session(&storage, &mut pet).unwrap();
        storage
            .save_message(&cr_core::Message::new(
                &session.id,
                cr_core::Role::User,
                vec![cr_core::ContentBlock::Text {
                    text: "今天完成了 Rust 桌面端守护进程升级！".into(),
                }],
            ))
            .unwrap();
        memory
            .add("preference", "喜欢喝热乌龙茶", vec!["auto_learned".into()], 4, None)
            .unwrap();

        let created = generate_companion_diary_today_core(&storage, &memory)
            .await
            .expect("offline diary generation succeeds");
        assert!(created.id.starts_with("companion-diary-"));
        assert!(created.narrative.contains("小星"));
        assert!(created.narrative.contains("热乌龙茶"));

        let edited = memory
            .update_diary_narrative(&created.id, "今天一起完成了重要里程碑，奖励自己一杯乌龙茶！")
            .expect("diary narrative edit succeeds");
        assert_eq!(
            edited.narrative,
            "今天一起完成了重要里程碑，奖励自己一杯乌龙茶！"
        );

        let diary_list = memory.list_dream_diary(10).unwrap();
        assert_eq!(diary_list.len(), 1);
        assert_eq!(diary_list[0].narrative, edited.narrative);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn sentinel_guardrail_flags_high_risk_calls_and_permits_normal_calls() {
        assert!(
            agent::is_sentinel_high_risk(
                "workspace_run_command",
                &serde_json::json!({ "command": "rm -rf ./data" })
            )
            .is_some()
        );
        assert!(
            agent::is_sentinel_high_risk(
                "workspace_read_file",
                &serde_json::json!({ "path": "~/.ssh/id_rsa" })
            )
            .is_some()
        );
        assert!(
            agent::is_sentinel_high_risk(
                "workspace_run_command",
                &serde_json::json!({ "command": "cargo test -p claude-rust-desktop" })
            )
            .is_none()
        );
    }

    #[test]
    fn daily_schedule_upsert_toggle_delete_and_reminder_stage_transitions_persist() {
        let dir =
            std::env::temp_dir().join(format!("cr_daily_sched_test_{}", uuid::Uuid::new_v4()));
        let storage = Storage::open(&dir).expect("open storage");

        let mut pet = PetState::default();
        pet.care.quiet_start_hour = 23;
        pet.care.quiet_end_hour = 7;
        pet.care.daily_plan_prompt_time = "09:30".into();
        storage.save_pet_state(&pet).unwrap();

        // Empty schedule at 09:35 outside quiet hours triggers daily plan prompt once
        let mut loaded = storage.load_pet_state().unwrap();
        let triggers = collect_due_daily_schedule_triggers(&mut loaded, 9, "2026-12-11", "09:35");
        assert!(triggers.ask_daily_plan);
        assert!(triggers.due_items.is_empty());
        assert_eq!(
            loaded.care.last_daily_plan_asked_date.as_deref(),
            Some("2026-12-11")
        );
        let triggers_again =
            collect_due_daily_schedule_triggers(&mut loaded, 10, "2026-12-11", "10:00");
        assert!(!triggers_again.ask_daily_plan);

        // Upsert new item (blank id -> generated sched-..., normalized start_time)
        let new_item = DailyScheduleItem {
            id: String::new(),
            date: "2026-12-11".into(),
            title: "  产品评审会  ".into(),
            start_time: Some("14:30".into()),
            end_time: Some("15:30".into()),
            lead_minutes: 10,
            note: "  准备 PRD  ".into(),
            completed: false,
            reminded_before: false,
            reminded_at_start: false,
            source: "user".into(),
            created_at: chrono::Utc::now(),
        };
        let pet_after_add =
            upsert_daily_schedule_item_core(&storage, new_item).expect("upsert succeeds");
        assert_eq!(pet_after_add.daily_schedule.len(), 1);
        let saved = &pet_after_add.daily_schedule[0];
        assert!(saved.id.starts_with("sched-"));
        assert_eq!(saved.title, "产品评审会");
        assert_eq!(saved.start_time.as_deref(), Some("14:30"));
        assert_eq!(saved.note, "准备 PRD");
        let item_id = saved.id.clone();

        // List returns persisted item for that date
        let listed = list_daily_schedule_core(&storage, Some("2026-12-11")).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].id, item_id);

        // Transition: before -> none -> start -> none via collect_due_daily_schedule_triggers
        let mut pet_state = storage.load_pet_state().unwrap();
        assert_eq!(
            pet_state.daily_schedule[0].due_reminder_stage("2026-12-11", "14:15"),
            None
        );
        let before_triggers =
            collect_due_daily_schedule_triggers(&mut pet_state, 14, "2026-12-11", "14:20");
        assert!(!before_triggers.ask_daily_plan);
        assert_eq!(before_triggers.due_items.len(), 1);
        assert_eq!(before_triggers.due_items[0].1, "before");
        assert!(pet_state.daily_schedule[0].reminded_before);
        assert!(!pet_state.daily_schedule[0].reminded_at_start);
        assert_eq!(
            pet_state.daily_schedule[0].due_reminder_stage("2026-12-11", "14:25"),
            None
        );

        let start_triggers =
            collect_due_daily_schedule_triggers(&mut pet_state, 14, "2026-12-11", "14:30");
        assert_eq!(start_triggers.due_items.len(), 1);
        assert_eq!(start_triggers.due_items[0].1, "start");
        assert!(pet_state.daily_schedule[0].reminded_at_start);
        assert_eq!(
            pet_state.daily_schedule[0].due_reminder_stage("2026-12-11", "14:32"),
            None
        );
        storage.save_pet_state(&pet_state).unwrap();

        // Changing start_time resets reminded_before and reminded_at_start
        let mut rescheduled = pet_state.daily_schedule[0].clone();
        rescheduled.start_time = Some("16:00".into());
        let pet_rescheduled =
            upsert_daily_schedule_item_core(&storage, rescheduled).expect("reschedule succeeds");
        assert!(!pet_rescheduled.daily_schedule[0].reminded_before);
        assert!(!pet_rescheduled.daily_schedule[0].reminded_at_start);
        assert_eq!(
            pet_rescheduled.daily_schedule[0].due_reminder_stage("2026-12-11", "15:52"),
            Some("before")
        );

        // Toggle completed persists and suppresses reminders
        let pet_toggled = toggle_daily_schedule_item_core(&storage, &item_id, true)
            .expect("toggle succeeds");
        assert!(pet_toggled.daily_schedule[0].completed);
        assert_eq!(
            pet_toggled.daily_schedule[0].due_reminder_stage("2026-12-11", "15:52"),
            None
        );

        // Delete persists removal
        let pet_deleted =
            delete_daily_schedule_item_core(&storage, &item_id).expect("delete succeeds");
        assert!(pet_deleted.daily_schedule.is_empty());
        assert!(
            list_daily_schedule_core(&storage, Some("2026-12-11"))
                .unwrap()
                .is_empty()
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn custom_avatar_discovery_and_import_support_vrm_glb_and_sprite_packs() {
        let root = std::env::temp_dir().join(format!(
            "orrery-avatar-test-{}",
            uuid::Uuid::new_v4().simple()
        ));
        let avatars_dir = root.join("avatars");
        std::fs::create_dir_all(&avatars_dir).unwrap();
        let base_url = "http://127.0.0.1:41234/local/orrery-avatars";

        // 1. Direct drop-in .vrm and .glb files
        std::fs::write(avatars_dir.join("sakura.vrm"), b"glTF-vrm-bytes").unwrap();
        std::fs::write(avatars_dir.join("mecha.glb"), b"glTF-glb-bytes").unwrap();
        // Hidden files should be ignored
        std::fs::write(avatars_dir.join(".hidden.vrm"), b"ignored").unwrap();

        // 2. Folder pack with avatar.json + per-emotion emotion_files
        let sprite_pack_dir = avatars_dir.join("luna-pack");
        std::fs::create_dir_all(&sprite_pack_dir).unwrap();
        std::fs::write(sprite_pack_dir.join("idle.png"), b"png-idle").unwrap();
        std::fs::write(sprite_pack_dir.join("happy.png"), b"png-happy").unwrap();
        std::fs::write(sprite_pack_dir.join("sleepy.png"), b"png-sleepy").unwrap();
        let mut emotion_files = HashMap::new();
        emotion_files.insert("happy".into(), "happy.png".into());
        emotion_files.insert("sleepy".into(), "sleepy.png".into());
        let manifest = AvatarPackManifest {
            name: "Luna 2D".into(),
            kind: "sprite".into(),
            entry_file: "idle.png".into(),
            emotion_files,
            camera_offset_y: 0.15,
            camera_zoom: 1.25,
            author: "Orrery".into(),
            license: "MIT".into(),
            rig_profile: None,
        };
        std::fs::write(
            sprite_pack_dir.join("avatar.json"),
            serde_json::to_string_pretty(&manifest).unwrap(),
        )
        .unwrap();

        // 3. Zero-config folder pack without avatar.json
        let auto_pack_dir = avatars_dir.join("auto-chibi");
        std::fs::create_dir_all(&auto_pack_dir).unwrap();
        std::fs::write(auto_pack_dir.join("idle.webp"), b"webp-idle").unwrap();
        std::fs::write(auto_pack_dir.join("excited.webp"), b"webp-excited").unwrap();

        let discovered = discover_custom_avatars(&avatars_dir, base_url);
        assert_eq!(discovered.len(), 4);
        // Sorted case-insensitively by name: auto-chibi, Luna 2D, mecha, sakura
        let names: Vec<&str> = discovered.iter().map(|d| d.name.as_str()).collect();
        assert_eq!(names, vec!["auto-chibi", "Luna 2D", "mecha", "sakura"]);

        let vrm_dropin = discovered
            .iter()
            .find(|d| d.id == "file:sakura.vrm")
            .expect("drop-in .vrm discovered");
        assert_eq!(vrm_dropin.kind, "vrm");
        assert_eq!(
            vrm_dropin.model_url,
            "http://127.0.0.1:41234/local/orrery-avatars/sakura.vrm"
        );
        assert_eq!(vrm_dropin.file_size_bytes, b"glTF-vrm-bytes".len() as u64);

        let glb_dropin = discovered
            .iter()
            .find(|d| d.id == "file:mecha.glb")
            .expect("drop-in .glb discovered");
        assert_eq!(glb_dropin.kind, "glb");
        assert_eq!(
            glb_dropin.model_url,
            "http://127.0.0.1:41234/local/orrery-avatars/mecha.glb"
        );

        let luna = discovered
            .iter()
            .find(|d| d.id == "luna-pack")
            .expect("manifest folder pack discovered");
        assert_eq!(luna.kind, "sprite");
        assert_eq!(luna.name, "Luna 2D");
        assert_eq!(
            luna.model_url,
            "http://127.0.0.1:41234/local/orrery-avatars/luna-pack/idle.png"
        );
        assert_eq!(
            luna.emotion_urls.get("happy").map(String::as_str),
            Some("http://127.0.0.1:41234/local/orrery-avatars/luna-pack/happy.png")
        );
        assert_eq!(
            luna.emotion_urls.get("sleepy").map(String::as_str),
            Some("http://127.0.0.1:41234/local/orrery-avatars/luna-pack/sleepy.png")
        );
        assert!((luna.camera_offset_y - 0.15).abs() < 1e-6);
        assert!((luna.camera_zoom - 1.25).abs() < 1e-6);
        assert_eq!(luna.author, "Orrery");
        assert_eq!(luna.license, "MIT");

        let auto_chibi = discovered
            .iter()
            .find(|d| d.id == "auto-chibi")
            .expect("auto-detected folder pack discovered");
        assert_eq!(auto_chibi.kind, "sprite");
        assert_eq!(
            auto_chibi.emotion_urls.get("excited").map(String::as_str),
            Some("http://127.0.0.1:41234/local/orrery-avatars/auto-chibi/excited.webp")
        );

        // 4. Import a .vrm file creates avatar.json and returns a valid CustomAvatarDescriptor
        let import_src = root.join("Starlight Girl.vrm");
        std::fs::write(&import_src, b"VRM0-binary-payload").unwrap();
        let imported = import_custom_avatar_into_dir(
            &avatars_dir,
            base_url,
            &import_src,
            Some("Starlight"),
        )
        .expect("import .vrm succeeds");
        assert_eq!(imported.id, "starlight");
        assert_eq!(imported.name, "Starlight");
        assert_eq!(imported.kind, "vrm");
        assert!(
            imported
                .model_url
                .starts_with("http://127.0.0.1:41234/local/orrery-avatars/starlight/")
        );
        assert!(avatars_dir.join("starlight").join("avatar.json").is_file());
        let saved_manifest: AvatarPackManifest = serde_json::from_str(
            &std::fs::read_to_string(avatars_dir.join("starlight").join("avatar.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(saved_manifest.kind, "vrm");
        assert_eq!(saved_manifest.entry_file, "Starlight Girl.vrm");

        // 5. MIME type table covers VRM / GLB / GLTF / BIN
        assert_eq!(mime_type_for_path(Path::new("model.vrm")), "model/gltf-binary");
        assert_eq!(mime_type_for_path(Path::new("model.glb")), "model/gltf-binary");
        assert_eq!(mime_type_for_path(Path::new("scene.gltf")), "model/gltf+json");
        assert_eq!(
            mime_type_for_path(Path::new("buffers.bin")),
            "application/octet-stream"
        );

        // 6. Path traversal rejection & safe deletion
        assert!(delete_custom_avatar_in_dir(&avatars_dir, "../avatars").is_err());
        assert!(delete_custom_avatar_in_dir(&avatars_dir, "file:../secret.vrm").is_err());
        assert!(delete_custom_avatar_in_dir(&avatars_dir, "luna-pack/idle.png").is_err());
        delete_custom_avatar_in_dir(&avatars_dir, "file:sakura.vrm").expect("delete drop-in");
        assert!(!avatars_dir.join("sakura.vrm").exists());
        delete_custom_avatar_in_dir(&avatars_dir, "starlight").expect("delete folder pack");
        assert!(!avatars_dir.join("starlight").exists());

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn preset_3d_avatar_catalog_covers_male_and_female_archetypes_and_detects_installed() {
        let root = std::env::temp_dir().join(format!(
            "orrery-preset-3d-test-{}",
            uuid::Uuid::new_v4().simple()
        ));
        let avatars_dir = root.join("avatars");
        std::fs::create_dir_all(&avatars_dir).unwrap();

        let catalog = preset_3d_avatar_catalog(&avatars_dir);
        assert_eq!(catalog.len(), 10);

        let female_count = catalog.iter().filter(|item| item.gender == "female").count();
        let male_count = catalog.iter().filter(|item| item.gender == "male").count();
        assert_eq!(female_count, 8);
        assert_eq!(male_count, 2);

        let mut unique_ids = HashSet::new();
        for item in &catalog {
            assert!(
                unique_ids.insert(item.id.clone()),
                "duplicate preset id: {}",
                item.id
            );
            assert!(
                item.download_url.starts_with("https://"),
                "expected HTTPS URL for {}: {}",
                item.id,
                item.download_url
            );
            assert!(
                url::Url::parse(&item.download_url).is_ok(),
                "invalid URL for {}: {}",
                item.id,
                item.download_url
            );
            assert!(item.file_name.ends_with(".vrm"));
            assert!(!item.name.is_empty());
            assert!(!item.archetype.is_empty());
            assert!(!item.description.is_empty());
            assert!(item.accent_color.starts_with('#'));
            assert!(item.size_mb > 0.0);
            assert!(!item.installed);
        }

        // Simulate installing one female and one male preset
        let chinatsu_dir = avatars_dir.join("vroid-chinatsu");
        std::fs::create_dir_all(&chinatsu_dir).unwrap();
        std::fs::write(chinatsu_dir.join("AvatarSample_B.vrm"), b"glTF-dummy").unwrap();

        let shibu_dir = avatars_dir.join("vroid-shibu");
        std::fs::create_dir_all(&shibu_dir).unwrap();
        std::fs::write(shibu_dir.join("Sendagaya_Shibu.vrm"), b"glTF-dummy").unwrap();

        let updated = preset_3d_avatar_catalog(&avatars_dir);
        let installed_ids: HashSet<String> = updated
            .iter()
            .filter(|item| item.installed)
            .map(|item| item.id.clone())
            .collect();
        assert_eq!(installed_ids.len(), 2);
        assert!(installed_ids.contains("vroid-chinatsu"));
        assert!(installed_ids.contains("vroid-shibu"));

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn seed_bundled_avatars_copies_missing_packs_idempotently() {
        let root = std::env::temp_dir().join(format!(
            "orrery-seed-avatars-test-{}",
            uuid::Uuid::new_v4().simple()
        ));
        let bundled = root.join("bundled");
        let dest = root.join("user-avatars");

        let pack_a = bundled.join("vroid-chinatsu");
        std::fs::create_dir_all(&pack_a).unwrap();
        std::fs::write(pack_a.join("AvatarSample_B.vrm"), b"glTF-vrm-a").unwrap();
        std::fs::write(pack_a.join("avatar.json"), r#"{"name":"Chinatsu"}"#).unwrap();

        let pack_b = bundled.join("vroid-ren");
        std::fs::create_dir_all(&pack_b).unwrap();
        std::fs::write(pack_b.join("AvatarSample_C.vrm"), b"glTF-vrm-b").unwrap();

        let first = seed_bundled_avatars_from(&bundled, &dest);
        assert_eq!(first, 2);
        assert!(dest.join("vroid-chinatsu").join("AvatarSample_B.vrm").is_file());
        assert!(dest.join("vroid-ren").join("AvatarSample_C.vrm").is_file());

        // Customize an existing file and verify second run is idempotent and preserves user edits
        std::fs::write(dest.join("vroid-chinatsu").join("avatar.json"), r#"{"name":"Custom"}"#)
            .unwrap();
        let second = seed_bundled_avatars_from(&bundled, &dest);
        assert_eq!(second, 0);
        let preserved =
            std::fs::read_to_string(dest.join("vroid-chinatsu").join("avatar.json")).unwrap();
        assert_eq!(preserved, r#"{"name":"Custom"}"#);

        let _ = std::fs::remove_dir_all(&root);
    }
}
