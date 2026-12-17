export type ProviderKind = "anthropic" | "openai" | "gemini";
export type SessionMode = "chat" | "cowork" | "design" | "computer_use";
export type ArtifactKind =
  | "code"
  | "html"
  | "react"
  | "svg"
  | "mermaid"
  | "markdown"
  | "whiteboard"
  | "design"
  | "docx"
  | "xlsx"
  | "pptx"
  | "browser";

export interface DesignTweakTokens {
  accent?: string;
  background?: string;
  surface?: string;
  text?: string;
  radiusPx?: number;
  fontScale?: number;
  paddingScale?: number;
  theme?: "auto" | "light" | "dark" | "editorial" | "midnight";
}

export interface DesignCommentPin {
  id: string;
  artboardId?: string;
  x: number;
  y: number;
  text: string;
  resolved?: boolean;
  createdAt?: string;
}

export interface DesignOverlayElement {
  id: string;
  type: "text" | "rect" | "ellipse" | "sticky" | "stroke";
  artboardId?: string;
  x: number;
  y: number;
  w?: number;
  h?: number;
  text?: string;
  color?: string;
  fontSize?: number;
  points?: [number, number][];
}

export interface DesignArtboard {
  id: string;
  title: string;
  width: number;
  height: number;
  x: number;
  y: number;
  preset?: string;
  background?: string;
  html: string;
  css?: string;
  tweaks?: DesignTweakTokens;
}

export interface DesignPage {
  id: string;
  name: string;
  sectionLabel?: string;
  artboards: DesignArtboard[];
  comments?: DesignCommentPin[];
  overlays?: DesignOverlayElement[];
}

export interface DesignCanvasDocument {
  version: 1;
  title: string;
  subtitle?: string;
  activePageId?: string;
  globalCss?: string;
  tokens?: DesignTweakTokens;
  pages: DesignPage[];
}

export interface ModelDescriptor {
  id: string;
  provider: ProviderKind;
  display_name: string;
  subtitle: string;
  context_window: number;
  supports_thinking: boolean;
  supports_vision: boolean;
  supports_tools: boolean;
  supports_computer_use: boolean;
}

export interface ProviderConfig {
  api_key: string;
  base_url: string | null;
  custom_models: string[];
}

export interface WebDavSyncConfig {
  enabled: boolean;
  endpoint: string;
  username: string;
  password: string;
  remote_dir: string;
  auto_sync: boolean;
  auto_sync_interval_secs: number;
}

export type ComputerUseMode = "dry_run" | "background" | "drive";

export type CursorOverlayVisualState =
  | "idle"
  | "listening"
  | "thinking"
  | "working"
  | "paused"
  | "error"
  | "done";

export interface ComputerUseConfig {
  dual_cursor_overlay: boolean;
  prefer_non_conflicting_input: boolean;
  require_action_confirmation: boolean;
  max_steps_per_turn: number;
  execution_mode?: ComputerUseMode;
  allow_drive_mode?: boolean;
  esc_kill_switch?: boolean;
  user_input_takeover?: boolean;
  target_app?: string | null;
}

export interface ComputerUseDoctorStatus {
  accessibility: boolean;
  screen_recording: boolean;
  input_monitoring: boolean;
  microphone?: boolean;
  speech_recognition?: boolean;
  event_tap_active: boolean;
  screen: ComputerUseScreenInfo;
  window_count: number;
  hints: string[];
  adhoc_signed?: boolean;
  is_app_bundle?: boolean;
  bundle_id?: string;
  app_path?: string;
  reset_services?: string[];
}

export interface ComputerUseTelemetryEvent {
  session_id: string;
  action: string;
  mode: ComputerUseMode | string;
  via: string;
  observe_ms: number;
  dispatch_ms: number;
  verify_ms: number;
  total_ms: number;
  summary: string;
}

export interface ComputerUseSafetyEvent {
  decision: "ignore" | "interrupt" | "kill_all";
  reason: string;
  mode: string;
}

export interface ComputerUseScreenInfo {
  logical_width: number;
  logical_height: number;
}

export interface ComputerUseWindowInfo {
  window_id: number;
  pid: number;
  app_name: string;
  title: string;
  x: number;
  y: number;
  width: number;
  height: number;
  onscreen: boolean;
}

export interface McpServerConfig {
  id: string;
  name: string;
  command: string;
  args: string[];
  env: Record<string, string>;
  enabled: boolean;
}

export interface McpToolInfo {
  server_id: string;
  server_name: string;
  tool_name: string;
  qualified_name: string;
  description: string;
  input_schema?: Record<string, unknown>;
}

export interface AcpHarnessConfig {
  id: string;
  name: string;
  command: string;
  args: string[];
  env: Record<string, string>;
  enabled: boolean;
  auto_approve: boolean;
  default_model?: string | null;
  description?: string | null;
}

export interface AcpHarnessDescriptor {
  id: string;
  name: string;
  description: string;
  command: string;
  args: string[];
  env: Record<string, string>;
  builtin: boolean;
  available: boolean;
  resolved_path?: string | null;
  enabled: boolean;
  auto_approve: boolean;
  default_model?: string | null;
  install_hint?: string | null;
}

export interface AcpModelOption {
  id: string;
  name: string;
}

export interface AcpModeOption {
  id: string;
  name: string;
  description?: string | null;
}

export interface AcpInitializeInfo {
  protocol_version: number;
  server_name: string;
  server_version: string;
  supports_load_session: boolean;
  supports_images: boolean;
  auth_methods: string[];
  available_models: AcpModelOption[];
  current_model_id?: string | null;
  available_modes: AcpModeOption[];
}

export type SearchEngineKind = "serper" | "tavily" | "brave" | "duckduckgo";

export interface SearchConfig {
  engine: SearchEngineKind;
  serper_api_key: string;
  tavily_api_key: string;
  brave_api_key: string;
  custom_endpoint: string | null;
  max_results: number;
  country: string;
  language: string;
}

export interface AppSettings {
  anthropic: ProviderConfig;
  openai: ProviderConfig;
  gemini: ProviderConfig;
  default_provider: ProviderKind;
  default_model: string;
  theme: "light" | "dark";
  enable_thinking: boolean;
  thinking_budget_tokens: number;
  memory_enabled: boolean;
  default_workspace: string | null;
  webdav: WebDavSyncConfig;
  computer_use: ComputerUseConfig;
  system_prompt_extra: string;
  cowork_require_approval: boolean;
  mcp_servers: McpServerConfig[];
  acp_harnesses?: AcpHarnessConfig[];
  writing_style: "normal" | "concise" | "explanatory" | "formal";
  web_search_enabled: boolean;
  search: SearchConfig;
  max_output_tokens?: number;
  context_window_tokens?: number;
}

export interface Project {
  id: string;
  name: string;
  description: string;
  instructions: string;
  workspace_dir: string | null;
  knowledge_files: string[];
  created_at: string;
  updated_at: string;
}

export interface ScheduledTask {
  id: string;
  name: string;
  prompt: string;
  interval_minutes: number;
  provider: ProviderKind;
  model: string;
  workspace_dir: string | null;
  enabled: boolean;
  last_run_at?: string | null;
  last_status?: string | null;
  created_at: string;
}

export interface Session {
  id: string;
  title: string;
  mode: SessionMode;
  provider: ProviderKind;
  model: string;
  project_id?: string | null;
  workspace_dir: string | null;
  acp_harness_id?: string | null;
  pinned: boolean;
  archived: boolean;
  sync_version: number;
  created_at: string;
  updated_at: string;
}

export type ContentBlock =
  | { type: "text"; text: string }
  | { type: "thinking"; thinking: string; signature?: string | null }
  | { type: "redacted_thinking"; data: string }
  | {
      type: "image";
      media_type: string;
      data_base64?: string | null;
      attachment_id?: string | null;
    }
  | {
      type: "tool_use";
      id: string;
      name: string;
      input: Record<string, unknown>;
      thought_signature?: string | null;
    }
  | {
      type: "tool_result";
      tool_use_id: string;
      name?: string;
      content: string;
      is_error?: boolean;
      image_base64?: string | null;
      image_media_type?: string | null;
    };

export interface TokenUsage {
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens?: number;
  cache_write_tokens?: number;
  thinking_tokens?: number;
}

export interface Message {
  id: string;
  session_id: string;
  role: "system" | "user" | "assistant";
  blocks: ContentBlock[];
  provider?: ProviderKind | null;
  model?: string | null;
  usage?: TokenUsage | null;
  created_at: string;
}

export interface Artifact {
  id: string;
  session_id: string;
  title: string;
  kind: ArtifactKind;
  language?: string | null;
  content: string;
  file_path?: string | null;
  version: number;
  created_at: string;
  updated_at: string;
}

export interface ArtifactVersion {
  artifact_id: string;
  version: number;
  title: string;
  content: string;
  created_at: string;
}

export interface FileCheckpoint {
  id: string;
  session_id: string;
  file_path: string;
  existed_before: boolean;
  previous_content?: string | null;
  summary: string;
  created_at: string;
}

export interface ExportReport {
  path: string;
  format: string;
  size_bytes: number;
}

export interface FileEntry {
  path: string;
  is_dir: boolean;
  size_bytes: number;
}

export interface ApprovalRequest {
  approval_id: string;
  session_id: string;
  tool_name: string;
  summary: string;
  details: string;
  diff?: string | null;
}

export interface ChecklistItem {
  id: string;
  title: string;
  status: "pending" | "in_progress" | "done" | "failed";
}

export interface MemoryItem {
  id: string;
  category: string;
  content: string;
  tags: string[];
  importance: number;
  source_session_id?: string | null;
  created_at: string;
  updated_at: string;
}

export type TrajectoryKind =
  | "turn_start"
  | "step_start"
  | "context_compacted"
  | "retry_scheduled"
  | "steering_injected"
  | "tool_wave_planned"
  | "doom_loop_nudge"
  | "step_end"
  | "turn_end";

export interface TrajectoryEvent {
  seq: number;
  session_id: string;
  turn: number;
  step: number;
  kind: string;
  summary: string;
  meta: Record<string, unknown>;
  timestamp: string;
}

export interface DreamScoreBreakdown {
  relevance: number;
  frequency: number;
  query_diversity: number;
  recency: number;
  consolidation: number;
  conceptual_richness: number;
  phase_boost: number;
  total: number;
}

export interface DreamCandidate {
  id: string;
  category: string;
  content: string;
  concept_tags: string[];
  source_session_id: string | null;
  tainted: boolean;
  recall_count: number;
  unique_queries: string[];
  light_hits: number;
  rem_hits: number;
  score: number;
  score_breakdown: DreamScoreBreakdown;
  promoted_memory_id: string | null;
  rejection_reason: string | null;
  first_seen_at: string;
  last_seen_at: string;
}

export interface DreamDiaryEntry {
  id: string;
  swept_at: string;
  light_staged: number;
  rem_themes: string[];
  deep_promoted: number;
  deep_merged: number;
  deep_skipped: number;
  narrative: string;
}

export interface DreamSweepReport {
  diary_entry: DreamDiaryEntry;
  promoted_memories: MemoryItem[];
  rejection_counts: Record<string, number>;
  dreams_md_path: string | null;
}

export interface SkillDescriptor {
  id: string;
  name: string;
  description: string;
  path: string;
  source: string;
  enabled: boolean;
  body_preview: string;
}

export interface SyncReport {
  uploaded: number;
  downloaded: number;
  merged: number;
  skipped: number;
  synced_at: string;
  message: string;
  memories_synced?: number;
  diary_synced?: number;
  companion_synced?: boolean;
  projects_synced?: number;
  tasks_synced?: number;
  skills_synced?: number;
  workspaces_synced?: number;
  workspaces_uploaded?: number;
  workspaces_downloaded?: number;
  avatars_synced?: number;
  attachments_synced?: number;
  settings_synced?: boolean;
  skipped_oversize_files?: number;
}

export interface BrowserPageSnapshot {
  url: string;
  title: string;
  status: number;
  text_excerpt: string;
  links: { text: string; href: string }[];
}

export interface LocalCliInfo {
  name: string;
  command: string;
  available: boolean;
  version?: string | null;
}

export interface SlideModel {
  title: string;
  subtitle?: string | null;
  bullets: string[];
  notes?: string | null;
  svg?: string | null;
}

export interface SlideInspectionReport {
  slide_index: number;
  title: string;
  has_svg: boolean;
  element_count: number;
  text_node_count: number;
  warnings: string[];
  passed: boolean;
  summary: string;
}

export interface DesignPalette {
  bg: string;
  surface: string;
  fg: string;
  muted: string;
  border: string;
  accent: string;
}

export interface DesignDirection {
  id: string;
  name: string;
  label: string;
  mood: string;
  references: string[];
  display_font: string;
  body_font: string;
  mono_font: string;
  palette: DesignPalette;
  posture: string[];
  root_css: string;
}

export interface PanelistScore {
  role: "critic" | "brand" | "a11y" | "copy";
  label: string;
  weight: number;
  score: number;
  summary: string;
}

export interface DesignCritiqueIssue {
  role: "critic" | "brand" | "a11y" | "copy";
  severity: "must_fix" | "should_fix";
  title: string;
  detail: string;
  suggestion: string;
}

export interface DesignCritiqueReport {
  round: number;
  direction_id: string | null;
  composite: number;
  threshold: number;
  must_fix_count: number;
  decision: "ship" | "continue";
  panelists: PanelistScore[];
  issues: DesignCritiqueIssue[];
  summary: string;
}

export type AgentEvent =
  | {
      type: "message_start";
      session_id: string;
      message_id: string;
      provider: ProviderKind;
      model: string;
    }
  | {
      type: "text_delta";
      session_id: string;
      message_id: string;
      delta: string;
    }
  | {
      type: "thinking_delta";
      session_id: string;
      message_id: string;
      delta: string;
    }
  | {
      type: "tool_call_progress";
      session_id: string;
      message_id: string;
      tool_use_id: string;
      name: string;
      bytes: number;
      lines: number;
      target_label?: string | null;
      preview_tail?: string | null;
    }
  | {
      type: "tool_call_start";
      session_id: string;
      message_id: string;
      tool_use_id: string;
      name: string;
      input: Record<string, unknown>;
    }
  | {
      type: "tool_call_result";
      session_id: string;
      tool_use_id: string;
      name: string;
      output: string;
      is_error: boolean;
      image_base64?: string | null;
    }
  | {
      type: "approval_required";
      approval_id: string;
      session_id: string;
      tool_name: string;
      summary: string;
      details: string;
      diff?: string | null;
    }
  | {
      type: "artifact_upsert";
      session_id: string;
      artifact: Artifact;
    }
  | {
      type: "checklist_update";
      session_id: string;
      items: ChecklistItem[];
    }
  | {
      type: "cursor_update";
      x: number;
      y: number;
      action: string;
      label: string;
      visible: boolean;
    }
  | {
      type: "browser_update";
      session_id: string;
      url: string;
      title: string;
      loading: boolean;
      screenshot_base64?: string | null;
    }
  | {
      type: "usage";
      session_id: string;
      message_id: string;
      usage: TokenUsage;
    }
  | {
      type: "message_done";
      session_id: string;
      message_id: string;
    }
  | {
      type: "session_title_updated";
      session_id: string;
      title: string;
    }
  | {
      type: "harness_status";
      session_id: string;
      turn: number;
      step: number;
      kind: string;
      summary: string;
    }
  | {
      type: "error";
      session_id: string;
      message: string;
    };

export type PetSkin = "terracotta" | "obsidian" | "jade" | "starlight";

export type PetSpecies =
  | "anime_girl"
  | "anime_prince"
  | "puppy"
  | "kitten"
  | "orb";

export type PetPersonality =
  | "warm"
  | "tsundere"
  | "energetic"
  | "scholar"
  | "mischievous"
  | "chill"
  | "custom";

export type PetEmotion =
  | "ecstatic"
  | "happy"
  | "affectionate"
  | "focused"
  | "shy"
  | "pouty"
  | "hungry"
  | "sleepy"
  | "concerned";

export type PetInteractionAction =
  | "pet"
  | "greet"
  | "feed"
  | "play"
  | "praise"
  | "poke"
  | "gift"
  | "nap"
  | "customize";

export type PetAccessory =
  | "auto"
  | "none"
  | "goggles"
  | "beret"
  | "monocle"
  | "headphones"
  | "crown";

export type CompanionReminderKind =
  | "water"
  | "stretch"
  | "morning"
  | "night"
  | "checkin"
  | "custom";

export type ProactiveCadence = "gentle" | "normal" | "clingy";

export interface CompanionReminder {
  id: string;
  title: string;
  kind: CompanionReminderKind;
  enabled: boolean;
  interval_minutes?: number | null;
  daily_time?: string | null;
  fire_at?: string | null;
  note: string;
  last_fired_at?: string | null;
}

export interface RemoteBridgeConfig {
  telegram_enabled: boolean;
  telegram_bot_token: string;
  telegram_chat_id: string;
  telegram_last_update_id: number;
  webhook_enabled: boolean;
  webhook_url: string;
  jianguoyun_inbox_enabled: boolean;
}

export interface DailyScheduleItem {
  id: string;
  date: string; // "YYYY-MM-DD"
  title: string;
  start_time?: string | null; // "HH:MM"
  end_time?: string | null; // "HH:MM"
  lead_minutes: number; // default 10
  note: string;
  completed: boolean;
  reminded_before: boolean;
  reminded_at_start: boolean;
  source: string; // "user" | "companion_chat" | "calendar"
  created_at: string;
}

export type CompanionTtsProvider =
  | "edge_free"
  | "macos_native"
  | "local_server"
  | "openai_compat"
  | "minimax"
  | "fish_audio"
  | "elevenlabs";

export type CompanionSttProvider =
  | "web_speech"
  | "macos_native"
  | "local_whisper"
  | "openai_whisper";

export type CompanionVoiceStyle =
  | "auto"
  | "sweet_gf"
  | "tsundere"
  | "energetic"
  | "gentle_heal"
  | "cool_senior"
  | "playful"
  | "whisper";

export interface CompanionVoiceConfig {
  enabled: boolean;
  auto_speak_replies: boolean;
  realtime_stream_speech?: boolean;
  auto_speak_proactive: boolean;
  lip_sync_enabled: boolean;
  tts_provider: CompanionTtsProvider;
  tts_voice: string;
  tts_style?: CompanionVoiceStyle;
  tts_rate: number;
  tts_pitch: number;
  tts_base_url: string;
  tts_api_key: string;
  tts_model: string;
  tts_extra_id: string;
  stt_provider: CompanionSttProvider;
  stt_language: string;
  stt_base_url: string;
  stt_api_key: string;
  stt_model: string;
  stt_auto_send: boolean;
}

export interface TtsSynthesizeResult {
  audio_base64: string;
  mime_type: string;
  provider_used: string;
  voice_used: string;
  fallback_note?: string | null;
}

export interface SttTranscribeResult {
  text: string;
  provider_used: string;
}

export interface VoicePresetOption {
  id: string;
  label: string;
  gender: "female" | "male" | "neutral";
  tag: string;
  provider: CompanionTtsProvider;
}

export interface VoiceCapabilities {
  macos_voices: string[];
  has_swift_speech: boolean;
  local_whisper_bin: string | null;
  presets: VoicePresetOption[];
}

export interface CompanionCareConfig {
  proactive_enabled: boolean;
  use_llm_generation: boolean;
  macos_notification: boolean;
  auto_learn_preferences: boolean;
  quiet_start_hour: number;
  quiet_end_hour: number;
  cadence: ProactiveCadence;
  auto_compact_enabled?: boolean;
  compact_interval_hours?: number;
  compact_message_threshold?: number;
  compact_keep_recent?: number;
  auto_dream_enabled?: boolean;
  dream_interval_hours?: number;
  auto_backup_after_dream?: boolean;
  last_compacted_at?: string | null;
  last_dreamed_at?: string | null;
  last_cloud_backup_at?: string | null;
  total_compactions?: number;
  total_archived_messages?: number;
  screen_context_awareness?: boolean;
  calendar_meeting_alerts?: boolean;
  sentinel_guard_enabled?: boolean;
  skip_permissions?: boolean;
  daily_plan_prompt_enabled?: boolean;
  daily_plan_prompt_time?: string;
  last_daily_plan_asked_date?: string | null;
  remote_bridge?: RemoteBridgeConfig;
  voice?: CompanionVoiceConfig;
}

export interface CompanionMaintenanceReport {
  dreamed: boolean;
  promoted_memories: number;
  compacted: boolean;
  archived_messages: number;
  remaining_messages: number;
  backed_up_cloud: boolean;
  backup_summary: string;
  diary_entry_id?: string | null;
  summary: string;
}

export interface MacCalendarEvent {
  calendar: string;
  title: string;
  start: string;
  end: string;
  location: string;
}

export interface CompanionProactiveEventPayload {
  session_id: string;
  message: Message;
  reminder_kind: string;
  title: string;
}

export type CustomAvatarKind = "vrm" | "glb" | "sprite";

export interface CustomAvatarDescriptor {
  id: string;
  name: string;
  kind: CustomAvatarKind;
  model_url: string;
  emotion_urls: Record<string, string>;
  camera_offset_y: number;
  camera_zoom: number;
  author: string;
  license: string;
  file_size_bytes: number;
  rig_profile?: "anime" | "chibi" | null;
}

export interface Preset3DAvatar {
  id: string;
  name: string;
  gender: "female" | "male";
  archetype: string;
  description: string;
  accent_color: string;
  size_mb: number;
  download_url: string;
  file_name: string;
  author: string;
  license: string;
  installed: boolean;
}

export interface PetState {
  name: string;
  xp: number;
  level: number;
  hunger: number;
  mood: number;
  energy: number;
  total_tokens_fed: number;
  total_tools_watched: number;
  total_tasks_completed: number;
  total_pets: number;
  coding_xp: number;
  design_xp: number;
  research_xp: number;
  automation_xp: number;
  species: PetSpecies;
  personality: PetPersonality;
  custom_persona_prompt: string;
  emotion: PetEmotion;
  affection: number;
  personal_session_id: string | null;
  last_interaction_line: string;
  skin: PetSkin;
  accessory: PetAccessory;
  unlocked_accessories: string[];
  custom_avatar_id?: string | null;
  enabled: boolean;
  care?: CompanionCareConfig;
  reminders?: CompanionReminder[];
  daily_schedule?: DailyScheduleItem[];
  last_tick_at: string;
  created_at: string;
}
