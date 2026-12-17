import { invoke } from "@tauri-apps/api/core";
import type {
  AcpHarnessDescriptor,
  AcpInitializeInfo,
  AppSettings,
  Artifact,
  ArtifactVersion,
  BrowserPageSnapshot,
  ChecklistItem,
  CompanionCareConfig,
  CompanionMaintenanceReport,
  CompanionReminder,
  CompanionReminderKind,
  CompanionVoiceConfig,
  CustomAvatarDescriptor,
  DailyScheduleItem,
  DesignCritiqueIssue,
  ComputerUseDoctorStatus,
  ComputerUseScreenInfo,
  ComputerUseWindowInfo,
  CursorOverlayVisualState,
  DesignCritiqueReport,
  DesignDirection,
  DreamCandidate,
  DreamDiaryEntry,
  DreamSweepReport,
  ExportReport,
  FileCheckpoint,
  FileEntry,
  LocalCliInfo,
  MacCalendarEvent,
  McpToolInfo,
  MemoryItem,
  Message,
  ModelDescriptor,
  PanelistScore,
  PetAccessory,
  PetInteractionAction,
  PetPersonality,
  PetSkin,
  PetSpecies,
  PetState,
  Preset3DAvatar,
  Project,
  ProviderKind,
  ScheduledTask,
  Session,
  SessionMode,
  SkillDescriptor,
  SlideInspectionReport,
  SttTranscribeResult,
  SyncReport,
  TtsSynthesizeResult,
  VoiceCapabilities,
  TrajectoryEvent,
} from "./types";

export const isTauriRuntime = () =>
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export const api = {
  getModelCatalog: () => invoke<ModelDescriptor[]>("get_model_catalog"),
  getSettings: () => invoke<AppSettings>("get_settings"),
  saveSettings: (settings: AppSettings) =>
    invoke<void>("save_settings", { settings }),

  listSessions: (query?: string) =>
    invoke<Session[]>("list_sessions", { query: query ?? null }),
  createSession: (input: {
    title?: string;
    mode?: SessionMode;
    provider?: ProviderKind;
    model?: string;
    project_id?: string | null;
    workspace_dir?: string | null;
    acp_harness_id?: string | null;
  }) => invoke<Session>("create_session", { input }),
  updateSession: (input: {
    id: string;
    title?: string;
    mode?: SessionMode;
    provider?: ProviderKind;
    model?: string;
    workspace_dir?: string;
    acp_harness_id?: string;
    pinned?: boolean;
  }) => invoke<Session>("update_session", { input }),
  deleteSession: (sessionId: string) =>
    invoke<void>("delete_session", { sessionId }),

  listMessages: (sessionId: string) =>
    invoke<Message[]>("list_messages", { sessionId }),
  deleteMessagesFrom: (sessionId: string, fromMessageId: string) =>
    invoke<number>("delete_messages_from", { sessionId, fromMessageId }),
  listArtifacts: (sessionId: string) =>
    invoke<Artifact[]>("list_artifacts", { sessionId }),
  listAllArtifacts: () => invoke<Artifact[]>("list_all_artifacts"),
  openArtifactWindow: (artifactId: string, title: string) =>
    invoke<void>("open_artifact_window", { artifactId, title }),
  listProjects: () => invoke<Project[]>("list_projects"),
  saveProject: (project: Project) =>
    invoke<Project>("save_project", { project }),
  deleteProject: (projectId: string) =>
    invoke<void>("delete_project", { projectId }),
  listScheduledTasks: () => invoke<ScheduledTask[]>("list_scheduled_tasks"),
  saveScheduledTask: (task: ScheduledTask) =>
    invoke<ScheduledTask>("save_scheduled_task", { task }),
  deleteScheduledTask: (taskId: string) =>
    invoke<void>("delete_scheduled_task", { taskId }),
  captureScreenAttachment: () => invoke<string>("capture_screen_attachment"),
  listArtifactVersions: (artifactId: string) =>
    invoke<ArtifactVersion[]>("list_artifact_versions", { artifactId }),
  saveArtifact: (artifact: Artifact) =>
    invoke<Artifact>("save_artifact", { artifact }),

  sendMessage: (
    sessionId: string,
    text: string,
    attachments?: { media_type: string; data_base64: string }[]
  ) =>
    invoke<void>("send_message", {
      sessionId,
      text,
      attachments: attachments ?? null,
    }),
  stopGeneration: (sessionId: string) =>
    invoke<void>("stop_generation", { sessionId }),
  steerSession: (
    sessionId: string,
    text: string,
    attachments?: { media_type: string; data_base64: string }[]
  ) =>
    invoke<number>("steer_session", {
      sessionId,
      text,
      attachments: attachments ?? null,
    }),
  getSessionTrajectory: (sessionId: string, limit = 60) =>
    invoke<TrajectoryEvent[]>("get_session_trajectory", { sessionId, limit }),
  clearSessionTrajectory: (sessionId: string) =>
    invoke<void>("clear_session_trajectory", { sessionId }),
  getSessionChecklist: (sessionId: string) =>
    invoke<ChecklistItem[]>("get_session_checklist", { sessionId }),
  getClientUiState: () =>
    invoke<Record<string, unknown>>("get_client_ui_state"),
  saveClientUiState: (uiState: Record<string, unknown>) =>
    invoke<void>("save_client_ui_state", { uiState }),
  resolveApproval: (
    approvalId: string,
    decision: "approve_once" | "approve_session" | "deny"
  ) => invoke<void>("resolve_approval", { approvalId, decision }),

  listCheckpoints: (sessionId: string) =>
    invoke<FileCheckpoint[]>("list_checkpoints", { sessionId }),
  rollbackCheckpoint: (checkpointId: string) =>
    invoke<string>("rollback_checkpoint", { checkpointId }),
  listWorkspaceFiles: (workspaceDir: string) =>
    invoke<FileEntry[]>("list_workspace_files", { workspaceDir }),
  readWorkspaceFile: (workspaceDir: string, path: string) =>
    invoke<string>("read_workspace_file", { workspaceDir, path }),
  copyWorkspaceFile: (
    workspaceDir: string,
    path: string,
    outputPath: string
  ) =>
    invoke<ExportReport>("copy_workspace_file", {
      workspaceDir,
      path,
      outputPath,
    }),
  publishWorkspaceFilePreview: (workspaceDir: string, path: string) =>
    invoke<string>("publish_workspace_file_preview", { workspaceDir, path }),

  listMcpTools: () => invoke<McpToolInfo[]>("list_mcp_tools"),
  listAcpHarnesses: () => invoke<AcpHarnessDescriptor[]>("list_acp_harnesses"),
  testAcpHarness: (harnessId: string, workspaceDir?: string | null) =>
    invoke<AcpInitializeInfo>("test_acp_harness", {
      harnessId,
      workspaceDir: workspaceDir ?? null,
    }),
  closeAcpSession: (sessionId: string) =>
    invoke<void>("close_acp_session", { sessionId }),

  testWebdavConnection: () => invoke<string>("test_webdav_connection"),
  syncSessionsWebdav: () => invoke<SyncReport>("sync_sessions_webdav"),

  listMemories: () => invoke<MemoryItem[]>("list_memories"),
  addMemory: (
    category: string,
    content: string,
    tags: string[],
    importance: number
  ) => invoke<MemoryItem>("add_memory", { category, content, tags, importance }),
  deleteMemory: (id: string) => invoke<void>("delete_memory", { id }),
  runMemoryDreamCycle: () => invoke<DreamSweepReport>("run_memory_dream_cycle"),
  listDreamCandidates: (limit = 100) =>
    invoke<DreamCandidate[]>("list_dream_candidates", { limit }),
  listDreamDiary: (limit = 30) =>
    invoke<DreamDiaryEntry[]>("list_dream_diary", { limit }),
  getDreamDiary: (limit = 30) =>
    invoke<DreamDiaryEntry[]>("list_dream_diary", { limit }),
  promoteDreamCandidate: (candidateId: string) =>
    invoke<MemoryItem>("promote_dream_candidate", { candidateId }),
  dismissDreamCandidate: (candidateId: string) =>
    invoke<void>("dismiss_dream_candidate", { candidateId }),

  listSkills: (workspaceDir?: string | null) =>
    invoke<SkillDescriptor[]>("list_skills", {
      workspaceDir: workspaceDir ?? null,
    }),
  setSkillEnabled: (skillId: string, enabled: boolean) =>
    invoke<void>("set_skill_enabled", { skillId, enabled }),
  createSkill: (
    slug: string,
    name: string,
    description: string,
    instructions: string
  ) =>
    invoke<SkillDescriptor>("create_skill", {
      slug,
      name,
      description,
      instructions,
    }),

  openOfficeFile: (sessionId: string, filePath: string) =>
    invoke<Artifact>("open_office_file", { sessionId, filePath }),

  browserWebviewOpen: (
    url: string,
    x: number,
    y: number,
    width: number,
    height: number,
    zoom?: number
  ) =>
    invoke<void>("browser_webview_open", {
      url,
      x,
      y,
      width,
      height,
      zoom: zoom ?? null,
    }),
  browserWebviewResize: (x: number, y: number, width: number, height: number) =>
    invoke<void>("browser_webview_resize", { x, y, width, height }),
  browserWebviewHide: () => invoke<void>("browser_webview_hide"),
  browserWebviewEval: (script: string) =>
    invoke<void>("browser_webview_eval", { script }),
  browserWebviewSetZoom: (zoom: number) =>
    invoke<void>("browser_webview_set_zoom", { zoom }),
  publishBrowserPreview: (previewId: string, html: string) =>
    invoke<string>("publish_browser_preview", { previewId, html }),
  resolveLocalPreviewUrl: (url: string, workspaceDir?: string | null) =>
    invoke<string>("resolve_local_preview_url", {
      url,
      workspaceDir: workspaceDir ?? null,
    }),
  openExternalUrl: (url: string) => invoke<void>("open_external_url", { url }),
  browserFetch: (url: string) =>
    invoke<BrowserPageSnapshot>("browser_fetch", { url }),
  testWebSearch: (query?: string | null) =>
    invoke<string>("test_web_search", { query: query ?? null }),

  computerUseInfo: () =>
    invoke<[ComputerUseScreenInfo, ComputerUseWindowInfo[]]>(
      "computer_use_info"
    ),
  computerUseCaptureWindow: (windowId: number) =>
    invoke<[string, ComputerUseWindowInfo]>("computer_use_capture_window", {
      windowId,
    }),
  computerUseAccessibilityStatus: () =>
    invoke<boolean>("computer_use_accessibility_status"),
  computerUseDoctor: (probeLive?: boolean) =>
    invoke<ComputerUseDoctorStatus>("computer_use_doctor", {
      probeLive: probeLive ?? false,
    }),
  computerUseRequestPermissions: (resetStale = false) =>
    invoke<ComputerUseDoctorStatus>("computer_use_request_permissions", {
      resetStale,
    }),
  computerUseRelaunchApp: () => invoke<void>("computer_use_relaunch_app"),
  openMacosPrivacyPane: (
    pane:
      | "accessibility"
      | "screen_recording"
      | "microphone"
      | "speech_recognition"
      | "input_monitoring"
  ) => invoke<void>("open_macos_privacy_pane", { pane }),
  setCursorOverlayState: (input: {
    overlayState: CursorOverlayVisualState;
    label: string;
    x?: number;
    y?: number;
    mode?: string;
    visible: boolean;
  }) =>
    invoke<void>("set_cursor_overlay_state", {
      overlayState: input.overlayState,
      label: input.label,
      x: input.x ?? null,
      y: input.y ?? null,
      mode: input.mode ?? null,
      visible: input.visible,
    }),
  computerUseEmergencyStop: (stop: boolean) =>
    invoke<void>("computer_use_emergency_stop", { stop }),
  testDualCursor: (x: number, y: number, label: string, visible: boolean) =>
    invoke<void>("test_dual_cursor", { x, y, label, visible }),

  detectLocalClis: () => invoke<LocalCliInfo[]>("detect_local_clis"),
  testProviderConnection: (provider: ProviderKind, model?: string | null) =>
    invoke<string>("test_provider_connection", {
      provider,
      model: model ?? null,
    }),
  inspectPptSlide: (slide: Record<string, unknown>, slideIndex: number) =>
    invoke<SlideInspectionReport>("inspect_ppt_slide", { slide, slideIndex }),

  listDesignDirections: () =>
    invoke<DesignDirection[]>("list_design_directions"),
  critiqueDesignArtifact: (input: {
    content: string;
    kind: string;
    directionId?: string | null;
    round?: number;
  }) =>
    invoke<DesignCritiqueReport>("critique_design_artifact", {
      content: input.content,
      kind: input.kind,
      directionId: input.directionId ?? null,
      round: input.round ?? 1,
    }),

  exportTextFile: (outputPath: string, content: string) =>
    invoke<ExportReport>("export_text_file", { outputPath, content }),
  exportBinaryFile: (outputPath: string, dataBase64: string) =>
    invoke<ExportReport>("export_binary_file", { outputPath, dataBase64 }),
  exportDesignPngBatch: (
    dirPath: string,
    files: Array<{ filename: string; data_base64: string }>
  ) =>
    invoke<{
      dir_path: string;
      exported_files: string[];
      total_bytes: number;
    }>("export_design_png_batch", { dirPath, files }),
  fetchImageAsDataUrl: (urlOrPath: string) =>
    invoke<string>("fetch_image_as_data_url", { urlOrPath }),
  exportPresentationFile: (
    modelJson: string,
    format: "pptx" | "html" | "markdown" | "pdf",
    outputPath: string
  ) =>
    invoke<ExportReport>("export_presentation_file", {
      modelJson,
      format,
      outputPath,
    }),
  exportOfficeDocument: (
    kind: "docx" | "docx_pdf" | "docx_html" | "docx_md" | "xlsx" | "pptx",
    modelJson: string,
    outputPath: string
  ) =>
    invoke<ExportReport>("export_office_document", {
      kind,
      modelJson,
      outputPath,
    }),
  exportSessionFile: (
    sessionId: string,
    format: "markdown" | "html" | "pdf" | "json",
    outputPath: string
  ) =>
    invoke<ExportReport>("export_session_file", {
      sessionId,
      format,
      outputPath,
    }),
  revealInFinder: (path: string) =>
    invoke<void>("reveal_in_finder", { path }),

  getPetState: () => invoke<PetState>("get_pet_state"),
  interactPet: (opts: {
    action: PetInteractionAction;
    name?: string | null;
    species?: PetSpecies | null;
    personality?: PetPersonality | null;
    customPersonaPrompt?: string | null;
    skin?: PetSkin | null;
    accessory?: PetAccessory | null;
    customAvatarId?: string | null;
  }) =>
    invoke<PetState>("interact_pet", {
      action: opts.action,
      name: opts.name ?? null,
      species: opts.species ?? null,
      personality: opts.personality ?? null,
      customPersonaPrompt: opts.customPersonaPrompt ?? null,
      skin: opts.skin ?? null,
      accessory: opts.accessory ?? null,
      customAvatarId: opts.customAvatarId ?? null,
    }),
  listCustomAvatars: () =>
    invoke<CustomAvatarDescriptor[]>("list_custom_avatars"),
  importCustomAvatar: (sourcePath: string, name?: string | null) =>
    invoke<CustomAvatarDescriptor>("import_custom_avatar", {
      sourcePath,
      name: name ?? null,
    }),
  deleteCustomAvatar: (id: string) =>
    invoke<void>("delete_custom_avatar", { id }),
  openAvatarsFolder: () => invoke<string>("open_avatars_folder"),
  listPreset3dAvatars: () => invoke<Preset3DAvatar[]>("list_preset_3d_avatars"),
  installPreset3dAvatar: (presetId: string) =>
    invoke<CustomAvatarDescriptor>("install_preset_3d_avatar", { presetId }),
  getOrCreatePetSession: () => invoke<Session>("get_or_create_pet_session"),
  togglePetWindow: (show: boolean) =>
    invoke<PetState>("toggle_pet_window", { show }),
  setPetWindowMode: (
    mode: "compact" | "bubble" | "popover" | "chat" | "expanded"
  ) => invoke<void>("set_pet_window_mode", { mode }),
  setPetHitRegions: (
    rects: { x: number; y: number; w: number; h: number }[],
    interactiveLock = false
  ) =>
    invoke<void>("set_pet_hit_regions", {
      rects,
      interactiveLock,
    }),
  focusMainWindow: (openPersonalSessionId?: string | null) =>
    invoke<void>("focus_main_window", {
      openPersonalSessionId: openPersonalSessionId ?? null,
    }),
  petQuickAsk: (
    prompt: string,
    sessionId?: string | null,
    attachments?: { media_type: string; data_base64: string }[]
  ) =>
    invoke<string>("pet_quick_ask", {
      prompt,
      sessionId: sessionId ?? null,
      attachments: attachments ?? [],
    }),
  updateCompanionCare: (
    care: CompanionCareConfig,
    reminders: CompanionReminder[]
  ) => invoke<PetState>("update_companion_care", { care, reminders }),
  addCompanionReminder: (params: {
    title: string;
    kind?: CompanionReminderKind;
    intervalMinutes?: number | null;
    dailyTime?: string | null;
    delayMinutes?: number | null;
    note?: string | null;
  }) =>
    invoke<PetState>("add_companion_reminder", {
      title: params.title,
      kind: params.kind ?? "custom",
      intervalMinutes: params.intervalMinutes ?? null,
      dailyTime: params.dailyTime ?? null,
      delayMinutes: params.delayMinutes ?? null,
      note: params.note ?? null,
    }),
  deleteCompanionReminder: (reminderId: string) =>
    invoke<PetState>("delete_companion_reminder", { reminderId }),
  triggerCompanionProactiveNow: (
    kind: CompanionReminderKind,
    customHint?: string | null
  ) =>
    invoke<Message>("trigger_companion_proactive_now", {
      kind,
      customHint: customHint ?? null,
    }),
  runCompanionMaintenanceNow: (opts?: {
    compact?: boolean;
    dream?: boolean;
    backup?: boolean;
  }) =>
    invoke<CompanionMaintenanceReport>("run_companion_maintenance_now", {
      compact: opts?.compact ?? true,
      dream: opts?.dream ?? true,
      backup: opts?.backup ?? true,
    }),
  generateCompanionDiaryToday: () =>
    invoke<DreamDiaryEntry>("generate_companion_diary_today"),
  saveDiaryEntryNote: (entryId: string, narrative: string) =>
    invoke<DreamDiaryEntry>("save_diary_entry_note", { entryId, narrative }),
  getMacosCalendarEvents: (daysAhead?: number) =>
    invoke<MacCalendarEvent[]>("get_macos_calendar_events", {
      daysAhead: daysAhead ?? 2,
    }),
  listDailySchedule: (date?: string): Promise<DailyScheduleItem[]> =>
    invoke<DailyScheduleItem[]>("list_daily_schedule", { date: date ?? null }),
  upsertDailyScheduleItem: (item: DailyScheduleItem): Promise<PetState> =>
    invoke<PetState>("upsert_daily_schedule_item", { item }),
  toggleDailyScheduleItem: (
    id: string,
    completed: boolean
  ): Promise<PetState> =>
    invoke<PetState>("toggle_daily_schedule_item", { id, completed }),
  deleteDailyScheduleItem: (id: string): Promise<PetState> =>
    invoke<PetState>("delete_daily_schedule_item", { id }),
  triggerDailyPlanCheckinNow: (): Promise<string> =>
    invoke<string>("trigger_daily_plan_checkin_now"),
  readClipboardForCompanion: () =>
    invoke<string>("read_clipboard_for_companion"),
  readClipboardImage: () =>
    invoke<{ media_type: string; data_base64: string; name: string } | null>(
      "read_clipboard_image"
    ),
  testRemoteBridge: () => invoke<string>("test_remote_bridge"),
  sealSecretsToKeychain: () => invoke<string>("seal_secrets_to_keychain"),
  getVoiceCapabilities: () =>
    invoke<VoiceCapabilities>("companion_voice_capabilities"),
  synthesizeVoice: (params: {
    text: string;
    emotion?: string | null;
    overrideConfig?: CompanionVoiceConfig | null;
  }) =>
    invoke<TtsSynthesizeResult>("companion_tts_synthesize", {
      text: params.text,
      emotion: params.emotion ?? null,
      overrideConfig: params.overrideConfig ?? null,
    }),
  transcribeVoice: (params: {
    audioBase64: string;
    mimeType: string;
    overrideConfig?: CompanionVoiceConfig | null;
  }) =>
    invoke<SttTranscribeResult>("companion_stt_transcribe", {
      audioBase64: params.audioBase64,
      mimeType: params.mimeType,
      overrideConfig: params.overrideConfig ?? null,
    }),
  companionMicStart: (overrideConfig?: CompanionVoiceConfig | null) =>
    invoke<void>("companion_mic_start", {
      overrideConfig: overrideConfig ?? null,
    }),
  companionMicLevel: () => invoke<number>("companion_mic_level"),
  companionMicCancel: () => invoke<void>("companion_mic_cancel"),
  companionMicStopAndTranscribe: (
    overrideConfig?: CompanionVoiceConfig | null
  ) =>
    invoke<SttTranscribeResult>("companion_mic_stop_and_transcribe", {
      overrideConfig: overrideConfig ?? null,
    }),
};

export const DEFAULT_DESIGN_DIRECTIONS: DesignDirection[] = [
  {
    id: "modern-minimal",
    name: "Modern Minimal",
    label: "现代极简",
    mood: "克制留白、冷调精确、高密度信息层次",
    references: ["Linear", "Vercel", "Raycast"],
    display_font:
      '"Inter", -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif',
    body_font:
      '"Inter", -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif',
    mono_font: '"JetBrains Mono", "SF Mono", ui-monospace, monospace',
    palette: {
      bg: "#FAFAFA",
      surface: "#FFFFFF",
      fg: "#111113",
      muted: "#6E6E77",
      border: "#E4E4E7",
      accent: "#18181B",
    },
    posture: [
      "单色中性底板配 1px 精密描边，避免大面积重阴影与彩色渐变背景",
      "严格 8px 空间网格与清晰字号阶梯，关键数字启用 tabular-nums 对齐",
      "强调克制与负空间，每屏仅保留一个视觉焦点与主要 CTA",
    ],
    root_css: `:root {
  --bg: #FAFAFA;
  --surface: #FFFFFF;
  --fg: #111113;
  --muted: #6E6E77;
  --border: #E4E4E7;
  --accent: #18181B;
  --font-display: "Inter", -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif;
  --font-body: "Inter", -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif;
  --font-mono: "JetBrains Mono", "SF Mono", ui-monospace, monospace;
  --radius: 10px;
}`,
  },
  {
    id: "editorial-monocle",
    name: "Editorial Monocle",
    label: "杂志编辑",
    mood: "纸张肌理、衬线权威、报刊网格韵律",
    references: ["Monocle", "FT", "New Yorker"],
    display_font:
      '"Newsreader", "Iowan Old Style", "Songti SC", Georgia, serif',
    body_font: '"Source Sans 3", -apple-system, "PingFang SC", sans-serif',
    mono_font: '"IBM Plex Mono", "SF Mono", ui-monospace, monospace',
    palette: {
      bg: "#F7F3EB",
      surface: "#FCF9F2",
      fg: "#1C1917",
      muted: "#6B6258",
      border: "#DDD4C4",
      accent: "#9E2A2B",
    },
    posture: [
      "暖米纸张底色搭配深墨文字与朱红强调色，以细横线构建报刊版面节奏",
      "大字号衬线标题配合小号宽字距眉题，拉开鲜明的编辑级视觉层级",
      "优先非对称双栏与引语模块，避免千篇一律的通用圆角卡片堆砌",
    ],
    root_css: `:root {
  --bg: #F7F3EB;
  --surface: #FCF9F2;
  --fg: #1C1917;
  --muted: #6B6258;
  --border: #DDD4C4;
  --accent: #9E2A2B;
  --font-display: "Newsreader", "Iowan Old Style", "Songti SC", Georgia, serif;
  --font-body: "Source Sans 3", -apple-system, "PingFang SC", sans-serif;
  --font-mono: "IBM Plex Mono", "SF Mono", ui-monospace, monospace;
  --radius: 4px;
}`,
  },
  {
    id: "human-approachable",
    name: "Human Approachable",
    label: "温润人文",
    mood: "陶土暖意、自然呼吸、温和亲和力",
    references: ["Claude", "Notion", "Craft"],
    display_font: '"New York", "Iowan Old Style", "PingFang SC", Georgia, serif',
    body_font:
      '-apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", sans-serif',
    mono_font: '"SF Mono", ui-monospace, Menlo, monospace',
    palette: {
      bg: "#FAF8F4",
      surface: "#FFFFFF",
      fg: "#1F1E1C",
      muted: "#6E6A63",
      border: "#E8E3D9",
      accent: "#D97757",
    },
    posture: [
      "暖白画布搭配陶土橙强调色与柔和圆角，建立亲切可信赖的阅读氛围",
      "正文行高保持 1.65 以上、段落宽度克制，减少长文阅读视觉疲劳",
      "交互状态温和自然，避免高饱和霓虹色或冰冷的纯黑纯白硬切",
    ],
    root_css: `:root {
  --bg: #FAF8F4;
  --surface: #FFFFFF;
  --fg: #1F1E1C;
  --muted: #6E6A63;
  --border: #E8E3D9;
  --accent: #D97757;
  --font-display: "New York", "Iowan Old Style", "PingFang SC", Georgia, serif;
  --font-body: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", sans-serif;
  --font-mono: "SF Mono", ui-monospace, Menlo, monospace;
  --radius: 14px;
}`,
  },
  {
    id: "tech-utility",
    name: "Tech Utility",
    label: "极客数据",
    mood: "深空暗底、等宽精度、高信噪比仪表盘",
    references: ["Grafana", "Stripe CLI", "Bloomberg"],
    display_font: '"Space Grotesk", -apple-system, "PingFang SC", sans-serif',
    body_font: '"Inter", -apple-system, "PingFang SC", sans-serif',
    mono_font: '"JetBrains Mono", "SF Mono", ui-monospace, monospace',
    palette: {
      bg: "#0B0E14",
      surface: "#121722",
      fg: "#E6EDF7",
      muted: "#8B97AD",
      border: "#232C3D",
      accent: "#38BDF8",
    },
    posture: [
      "低眩光深空底板配合高对比等宽数据指标，所有数值启用 tabular-nums",
      "以明确语义状态色区分正常、预警与异常，去除无信息量的装饰图形",
      "高密度有序排布，配备清晰的筛选条、时间窗切换与可扫描表格结构",
    ],
    root_css: `:root {
  --bg: #0B0E14;
  --surface: #121722;
  --fg: #E6EDF7;
  --muted: #8B97AD;
  --border: #232C3D;
  --accent: #38BDF8;
  --font-display: "Space Grotesk", -apple-system, "PingFang SC", sans-serif;
  --font-body: "Inter", -apple-system, "PingFang SC", sans-serif;
  --font-mono: "JetBrains Mono", "SF Mono", ui-monospace, monospace;
  --radius: 8px;
}`,
  },
  {
    id: "brutalist-experimental",
    name: "Brutalist Experimental",
    label: "先锋粗野",
    mood: "粗框硬影、高张力撞色、反模板张扬",
    references: ["Gumroad", "Figma Config", "Poolsuite"],
    display_font: '"Syne", "Arial Black", "PingFang SC", sans-serif',
    body_font: '"Space Grotesk", -apple-system, "PingFang SC", sans-serif',
    mono_font: '"Space Mono", "SF Mono", ui-monospace, monospace',
    palette: {
      bg: "#F4F1EA",
      surface: "#FFFFFF",
      fg: "#0D0D0D",
      muted: "#4A4A4A",
      border: "#0D0D0D",
      accent: "#FF4D00",
    },
    posture: [
      "2px 实黑描边搭配硬偏移投影（4px 4px 0 #0D0D0D），拒绝柔光模糊阴影",
      "超粗显示字体、大字号序数与紧凑分区边框形成鲜明视觉张力",
      "高纯度荧光橙作为点睛强调色，同时确保文字高对比度与操作清晰",
    ],
    root_css: `:root {
  --bg: #F4F1EA;
  --surface: #FFFFFF;
  --fg: #0D0D0D;
  --muted: #4A4A4A;
  --border: #0D0D0D;
  --accent: #FF4D00;
  --font-display: "Syne", "Arial Black", "PingFang SC", sans-serif;
  --font-body: "Space Grotesk", -apple-system, "PingFang SC", sans-serif;
  --font-mono: "Space Mono", "SF Mono", ui-monospace, monospace;
  --radius: 2px;
}`,
  },
];

export function evaluateDesignArtifactFallback(input: {
  content: string;
  kind: string;
  directionId?: string | null;
  round?: number;
}): DesignCritiqueReport {
  const src = input.content || "";
  const lower = src.toLowerCase();
  const kind = input.kind.toLowerCase();
  const round = input.round ?? 1;
  const directionId = input.directionId ?? null;
  const issues: DesignCritiqueIssue[] = [];

  // 1. Critic (40%): Layout, visual hierarchy, responsiveness
  let criticScore = 88;
  const hasLayout =
    kind === "svg"
      ? /viewbox=/i.test(src) && /<(rect|path|g|circle|text)\b/i.test(src)
      : /(display:\s*(flex|grid)|className=["'][^"']*\b(flex|grid)\b|class=["'][^"']*\b(flex|grid)\b)/i.test(
          src
        );
  if (!hasLayout) {
    criticScore -= 16;
    issues.push({
      role: "critic",
      severity: "must_fix",
      title: "缺少清晰的网格或弹性布局骨架",
      detail:
        kind === "svg"
          ? "SVG 缺少规范的 viewBox 与分层结构，缩放时容易裁剪错位。"
          : "当前作品未检测到 Grid/Flex 布局体系，模块间难以保持稳定对齐与视觉节奏。",
      suggestion:
        kind === "svg"
          ? "添加明确的 viewBox 坐标画布并用 <g> 分组组织标题、图表与标注。"
          : "引入 12 列或自适应 CSS Grid / Flex 布局并统一 8px 间距阶梯。",
    });
  }

  const hasHierarchy =
    kind === "svg"
      ? (src.match(/<text\b/gi)?.length ?? 0) >= 2
      : /<h1\b|<h2\b|text-(2xl|3xl|4xl|5xl)|font-size:\s*(2[4-9]|[3-9]\d)px/i.test(
          src
        );
  if (!hasHierarchy) {
    criticScore -= 10;
    issues.push({
      role: "critic",
      severity: "should_fix",
      title: "标题与正文的视觉层级对比偏弱",
      detail: "未检测到显著的主标题字号阶梯，首屏第一眼重点不够突出。",
      suggestion:
        "拉开主标题（28px–44px）、次标题与正文字号差距，并强化字重与留白对比。",
    });
  }

  if (
    kind !== "svg" &&
    !/@media|\b(sm|md|lg|xl):|minmax\(|auto-fit|max-w-/i.test(src)
  ) {
    criticScore -= 8;
    issues.push({
      role: "critic",
      severity: "should_fix",
      title: "缺少响应式断点适配规则",
      detail: "在平板（768px）或手机（390px）视口下可能出现横向溢出或拥挤。",
      suggestion:
        "补充响应式容器宽度（max-w / grid auto-fit / @media 断点）以适配多端视口。",
    });
  }

  if (src.trim().length < 280) {
    criticScore -= 12;
    issues.push({
      role: "critic",
      severity: "must_fix",
      title: "内容完整度偏低，画面显得单薄",
      detail: "当前源码体量过小，缺少足够的信息结构与交互状态细节。",
      suggestion:
        "补充完整的首屏结构、核心数据/内容区块与悬停/选中反馈态。",
    });
  }

  // 2. Brand & Tokens (20%)
  let brandScore = 88;
  const hasCssVars = /:root\s*\{|var\(--/i.test(src);
  if (kind !== "svg" && !hasCssVars) {
    brandScore -= 14;
    issues.push({
      role: "brand",
      severity: "should_fix",
      title: "尚未使用 :root 设计 Token 变量统一管理色彩",
      detail: "色彩与圆角直接硬编码在元素中，难以一键切换主题或保证全局一致性。",
      suggestion:
        "在 :root 中声明 --bg、--surface、--fg、--muted、--border、--accent 变量并全局复用。",
    });
  }

  const matchedDir = directionId
    ? DEFAULT_DESIGN_DIRECTIONS.find((d) => d.id === directionId)
    : null;
  if (matchedDir) {
    const usesAccent = lower.includes(matchedDir.palette.accent.toLowerCase());
    const usesBg = lower.includes(matchedDir.palette.bg.toLowerCase());
    if (!usesAccent && !usesBg && !hasCssVars) {
      brandScore -= 12;
      issues.push({
        role: "brand",
        severity: "must_fix",
        title: `视觉令牌与锁定方向「${matchedDir.label}」存在偏差`,
        detail: `未检测到方向 ${matchedDir.id} 的核心画布色（${matchedDir.palette.bg}）或强调色（${matchedDir.palette.accent}）。`,
        suggestion: `将 ${matchedDir.label} 的 :root 色彩与字体令牌注入样式系统，并严格遵循其构图姿态。`,
      });
    }
  }

  // 3. Accessibility A11y (20%)
  let a11yScore = 90;
  if (kind === "svg") {
    if (!/aria-label|role=["']img["']|<title>/i.test(src)) {
      a11yScore -= 14;
      issues.push({
        role: "a11y",
        severity: "should_fix",
        title: "SVG 缺少无障碍语义标题",
        detail: "未检测到 <title> 或 aria-label，屏幕阅读器无法理解矢量图形含义。",
        suggestion: "为根 <svg> 添加 role=\"img\" 与 aria-label 或 <title> 标签。",
      });
    }
  } else {
    const hasSemantics =
      /<(main|header|nav|section|article|button|footer)\b/i.test(src);
    if (!hasSemantics) {
      a11yScore -= 15;
      issues.push({
        role: "a11y",
        severity: "must_fix",
        title: "缺少语义化地标或可交互按钮标签",
        detail: "大量使用裸露 div 替代 header/main/section/button，会影响键盘导航与可读性。",
        suggestion:
          "使用 <header>、<main>、<section> 划分页面结构，所有可点击操作使用原生 <button>。",
      });
    }
    if (/<img\b(?![^>]*\balt=)/i.test(src)) {
      a11yScore -= 12;
      issues.push({
        role: "a11y",
        severity: "must_fix",
        title: "存在缺少 alt 替代文本的图片元素",
        detail: "部分 <img> 未提供 alt 属性，导致图片加载失败或辅助阅读时丢失信息。",
        suggestion: "为所有 <img> 补充准确描述内容意图的 alt 文本。",
      });
    }
    if (
      /<button\b/i.test(src) &&
      !/aria-label|title=|focus:|focus-visible/i.test(src)
    ) {
      a11yScore -= 6;
      issues.push({
        role: "a11y",
        severity: "should_fix",
        title: "交互控件缺少显式焦点态或辅助标注",
        detail: "未检测到 focus-visible 焦点环或 aria-label 标注。",
        suggestion:
          "为图标按钮补充 aria-label，并为交互元素添加清晰的 focus-visible 轮廓。",
      });
    }
  }

  // 4. Copy Realism (20%)
  let copyScore = 90;
  const placeholderPatterns = [
    "lorem ipsum",
    "placeholder",
    "sample text",
    "foo bar",
    "asdf",
    "coming soon",
  ];
  const hitPlaceholder = placeholderPatterns.find((p) => lower.includes(p));
  if (hitPlaceholder) {
    copyScore -= 24;
    issues.push({
      role: "copy",
      severity: "must_fix",
      title: `检测到占位假文案（"${hitPlaceholder}"）`,
      detail: "设计稿中残留通用占位符会显著降低产品真实感与决策可信度。",
      suggestion:
        "将所有占位文本替换为贴合具体业务场景的真实标题、指标单位与行动按钮文案。",
    });
  }

  const hasNumbersOrMetrics = /\d+(%|\+|x|ms|s|k|M|¥|\$|元|万)?/.test(src);
  if (!hasNumbersOrMetrics) {
    copyScore -= 8;
    issues.push({
      role: "copy",
      severity: "should_fix",
      title: "内容缺乏具体量化锚点",
      detail: "界面文字偏抽象，缺少具体数据、价格或状态时间戳作为真实支撑。",
      suggestion: "补充真实可信的量化指标、时间标签或业务状态文案。",
    });
  }

  const clamp = (n: number) => Math.max(40, Math.min(100, Math.round(n)));
  const cScore = clamp(criticScore);
  const bScore = clamp(brandScore);
  const aScore = clamp(a11yScore);
  const kScore = clamp(copyScore);

  const panelists: PanelistScore[] = [
    {
      role: "critic",
      label: "审美与布局 Critic",
      weight: 0.4,
      score: cScore,
      summary:
        cScore >= 85
          ? "版式骨架清晰，层级节奏与留白控制良好。"
          : "建议进一步强化视觉层级、网格对齐与多端响应式适配。",
    },
    {
      role: "brand",
      label: "品牌与 Token",
      weight: 0.2,
      score: bScore,
      summary:
        bScore >= 85
          ? "色彩、字体与语义变量体系一致度较高。"
          : "建议抽离 :root 令牌并与选定 OpenDesign 方向保持严格对齐。",
    },
    {
      role: "a11y",
      label: "无障碍 A11y",
      weight: 0.2,
      score: aScore,
      summary:
        aScore >= 85
          ? "语义化标签与基础可访问性表现稳健。"
          : "需补齐语义地标、焦点态及图标/图片无障碍标注。",
    },
    {
      role: "copy",
      label: "文案真实度 Copy",
      weight: 0.2,
      score: kScore,
      summary:
        kScore >= 85
          ? "文案语境真实自然，无明显占位符痕迹。"
          : "需清理占位文本并补充具象化业务数据与清晰 CTA。",
    },
  ];

  const composite = Math.round(
    cScore * 0.4 + bScore * 0.2 + aScore * 0.2 + kScore * 0.2
  );
  const threshold = 82;
  const mustFixCount = issues.filter((i) => i.severity === "must_fix").length;
  const decision: "ship" | "continue" =
    composite >= threshold && mustFixCount === 0 ? "ship" : "continue";

  const summary =
    decision === "ship"
      ? `第 ${round} 轮评审综合得分 ${composite}/100，无必改项，已达到交付标准。`
      : `第 ${round} 轮评审综合得分 ${composite}/100（必改 ${mustFixCount} 项），建议按评审意见继续迭代打磨。`;

  return {
    round,
    direction_id: directionId,
    composite,
    threshold,
    must_fix_count: mustFixCount,
    decision,
    panelists,
    issues,
    summary,
  };
}
