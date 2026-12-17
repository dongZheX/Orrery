import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { emit, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { MarkdownView } from "./MarkdownView";
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronRight,
  Cookie,
  ExternalLink,
  EyeOff,
  Hand,
  Heart,
  Loader2,
  Maximize2,
  MessageSquare,
  Mic,
  Minimize2,
  Send,
  ShieldAlert,
  ShieldCheck,
  Shuffle,
  SlidersHorizontal,
  Sparkles,
  Square,
  Volume2,
  Wrench,
  X,
  Zap,
} from "lucide-react";
import {
  resolveVoiceConfig,
  speakCompanionText,
  startVoiceRecording,
  stopCompanionSpeech,
  subscribeVoiceSpeaking,
  type VoiceRecorderHandle,
} from "../utils/voicePlayer";
import { sanitizeInputText } from "../utils/inputSanitizer";
import { AI_CHARACTER_3D_AVATARS } from "../utils/aiCharacterAvatars";
import {
  AUTONOMOUS_MOTION_CADENCES,
  getAutonomousActionLine,
  inferReplyAvatarAction,
  loadAutonomousMotionCadence,
  mapPetInteractionToAction,
  mapToolToAvatarAction,
  MOTION_PACKS,
  nextClickReactionAction,
  saveAutonomousMotionCadence,
  THREE_AVATAR_ACTIONS,
  type AutonomousMotionCadence,
  type MotionPackId,
  type ThreeAvatarAction,
} from "../utils/avatarMotionEngine";
import { api, isTauriRuntime } from "../api";
import type {
  AgentEvent,
  AppSettings,
  ApprovalRequest,
  CompanionProactiveEventPayload,
  ComputerUseMode,
  ComputerUseSafetyEvent,
  ComputerUseDoctorStatus,
  ComputerUseTelemetryEvent,
  ComputerUseWindowInfo,
  Message,
  PetAccessory,
  PetInteractionAction,
  PetPersonality,
  PetSkin,
  PetSpecies,
  PetState,
  Preset3DAvatar,
} from "../types";
import {
  computePetXpProgress,
  DEFAULT_PET_STATE,
  getPersonalityBubble,
  PET_3D_ANIMAL_BREEDS,
  PET_ACCESSORIES,
  PET_EMOTIONS,
  PET_INTERACTIONS,
  PET_PERSONALITIES,
  PET_SKINS,
  PET_SPECIES,
  PetAvatar,
  petBondTier,
  petEvolutionStage,
  useCustomAvatars,
  type PetBubbleEventKind,
  type PetCareAction,
  type PetMoodPose,
} from "./PetAvatar";

interface FloatingPop {
  id: number;
  text: string;
}

interface MiniToolStep {
  id: string;
  name: string;
  label: string;
  detail?: string;
  status: "preparing" | "running" | "done" | "error";
  outputPreview?: string;
  startedAt: number;
  durationMs?: number;
  bytes?: number;
  lines?: number;
}

interface MiniChatTurn {
  id: string;
  role: "user" | "assistant";
  text: string;
  streaming?: boolean;
  statusText?: string | null;
  thinkingSnippet?: string | null;
  harnessSummary?: string | null;
  tools?: MiniToolStep[];
  error?: string | null;
}

const MINI_TOOL_LABELS: Record<string, string> = {
  daily_schedule_add: "写入今日日程",
  daily_schedule_list: "查看今日日程",
  daily_schedule_update: "更新今日日程",
  companion_reminder_add: "设置定时提醒",
  companion_reminder_list: "查看提醒列表",
  memory_save: "写入长期记忆",
  memory_search: "检索长期记忆",
  macos_calendar_today: "查看系统日历",
  macos_reminders_list: "查看 Apple 提醒",
  macos_reminders_add: "同步 Apple 提醒",
  web_search: "联网搜索",
  workspace_read_file: "读取文件",
  read_file: "读取文件",
  workspace_write_file: "写入文件",
  write_file: "写入文件",
  workspace_edit_file: "编辑文件",
  edit_file: "编辑文件",
  workspace_list_dir: "浏览目录",
  list_dir: "浏览目录",
  workspace_search: "搜索代码",
  shell_exec: "执行终端命令",
  artifact_create: "创建成果卡片",
  artifact_update: "更新成果卡片",
  browser_open: "打开网页",
  browser_navigate: "跳转网页",
  browser_click: "点击网页元素",
  browser_screenshot: "截取网页画面",
  browser_extract: "提取网页内容",
};

function truncateInline(raw: unknown, max = 38): string {
  if (typeof raw !== "string") return "";
  const compact = raw.replace(/\s+/g, " ").trim();
  if (!compact) return "";
  return compact.length > max ? `${compact.slice(0, max - 1)}…` : compact;
}

function formatMiniToolCall(
  name: string,
  input?: Record<string, unknown> | null,
  targetLabel?: string | null
): { label: string; detail?: string } {
  const inp = input ?? {};
  const lower = name.toLowerCase();

  if (lower === "computer_use") {
    const action = typeof inp.action === "string" ? inp.action : "";
    const appName = truncateInline(inp.app_name ?? inp.target_app, 18);
    const x = typeof inp.x === "number" ? Math.round(inp.x) : null;
    const y = typeof inp.y === "number" ? Math.round(inp.y) : null;
    const coord = x !== null && y !== null ? `(${x}, ${y})` : "";
    switch (action) {
      case "list_windows":
        return { label: "扫描桌面窗口", detail: appName || undefined };
      case "screenshot":
        return { label: "截取屏幕画面", detail: appName || undefined };
      case "inspect_region":
        return { label: "放大审视局部区域", detail: coord || appName || undefined };
      case "left_click":
        return { label: "点击屏幕", detail: [appName, coord].filter(Boolean).join(" ") || undefined };
      case "double_click":
        return { label: "双击屏幕", detail: [appName, coord].filter(Boolean).join(" ") || undefined };
      case "right_click":
        return { label: "右键点击", detail: [appName, coord].filter(Boolean).join(" ") || undefined };
      case "type_text":
        return {
          label: "输入文本",
          detail: truncateInline(inp.text, 26) || appName || undefined,
        };
      case "key_press":
        return {
          label: "按下按键",
          detail: truncateInline(inp.key ?? inp.keys, 22) || undefined,
        };
      case "drag":
        return { label: "拖拽操作", detail: coord || appName || undefined };
      case "scroll":
        return { label: "滚动画面", detail: appName || coord || undefined };
      case "find_element":
        return {
          label: "定位界面元素",
          detail: truncateInline(inp.query ?? inp.title ?? inp.role, 24) || undefined,
        };
      case "focus_app":
      case "open_app":
        return { label: "切换应用窗口", detail: appName || undefined };
      case "send_to_back":
        return { label: "将窗口退回后台", detail: appName || undefined };
      case "hide_cursor":
        return { label: "收起虚拟光标" };
      default:
        return {
          label: action ? `屏控 · ${action}` : "操控桌面界面",
          detail: [appName, coord].filter(Boolean).join(" ") || undefined,
        };
    }
  }

  const mapped = MINI_TOOL_LABELS[name];
  const label =
    mapped ??
    (lower.startsWith("browser_")
      ? `浏览器 · ${name.slice(8)}`
      : lower.startsWith("office_")
        ? `文档处理 · ${name.slice(7)}`
        : lower.startsWith("design_")
          ? `设计画板 · ${name.slice(7)}`
          : lower.startsWith("artifact_")
            ? `工作台 · ${name.slice(9)}`
            : lower.startsWith("workspace_")
              ? `工作区 · ${name.slice(10)}`
              : name);

  const detail =
    truncateInline(targetLabel, 30) ||
    basenameShort(inp.path ?? inp.file_path ?? inp.target_path, 26) ||
    truncateInline(
      inp.query ?? inp.command ?? inp.url ?? inp.title ?? inp.content ?? inp.text,
      32
    ) ||
    undefined;

  return { label, detail };
}

function formatMiniToolBytes(bytes?: number, lines?: number): string {
  if (!bytes && !lines) return "构建参数…";
  const parts: string[] = [];
  if (bytes && bytes > 0) {
    parts.push(
      bytes >= 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${bytes} B`
    );
  }
  if (lines && lines > 0) {
    parts.push(`${lines} 行`);
  }
  return parts.join(" · ");
}

function formatMiniToolDuration(ms?: number): string {
  if (ms === undefined || ms < 0) return "";
  if (ms < 1000) return `${Math.max(1, Math.round(ms))}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function MiniToolTimeline({
  tools,
  streaming,
}: {
  tools: MiniToolStep[];
  streaming?: boolean;
}) {
  const [userToggle, setUserToggle] = useState<boolean | null>(null);
  const [expandedStepId, setExpandedStepId] = useState<string | null>(null);

  if (tools.length === 0) return null;

  const hasActive = tools.some(
    (t) => t.status === "preparing" || t.status === "running"
  );
  const errorCount = tools.filter((t) => t.status === "error").length;
  const doneCount = tools.filter((t) => t.status === "done").length;
  const isOpen = userToggle !== null ? userToggle : Boolean(streaming || hasActive);
  const latest = tools[tools.length - 1];

  return (
    <div className="mb-1.5 rounded-xl bg-[var(--bg-subtle)]/75 dark:bg-white/[0.04] border border-[var(--border-subtle)]/80 overflow-hidden">
      <button
        type="button"
        onClick={() => setUserToggle((prev) => (prev === null ? !isOpen : !prev))}
        className="w-full px-2 py-1 flex items-center justify-between gap-1.5 text-[10px] hover:bg-[var(--bg-hover)]/60 transition-colors cursor-pointer"
        title={isOpen ? "收起工具执行过程" : "展开工具执行过程"}
      >
        <div className="flex items-center gap-1.5 min-w-0">
          {hasActive ? (
            <Loader2 className="w-3 h-3 animate-spin text-[#D97757] shrink-0" />
          ) : errorCount > 0 ? (
            <AlertCircle className="w-3 h-3 text-amber-500 shrink-0" />
          ) : (
            <Check className="w-3 h-3 text-emerald-500 shrink-0" />
          )}
          <span className="font-medium text-[var(--text-primary)] truncate">
            {hasActive
              ? `${latest.label}${latest.detail ? ` · ${latest.detail}` : ""}…`
              : errorCount > 0
                ? `已执行 ${tools.length} 步工具（${errorCount} 步异常）`
                : `已执行 ${tools.length} 步工具`}
          </span>
        </div>
        <div className="flex items-center gap-1 shrink-0 text-[9.5px] text-[var(--text-muted)]">
          {hasActive && tools.length > 1 && (
            <span className="font-code tabular-nums">
              {doneCount}/{tools.length}
            </span>
          )}
          {isOpen ? (
            <ChevronDown className="w-3 h-3" />
          ) : (
            <ChevronRight className="w-3 h-3" />
          )}
        </div>
      </button>

      {isOpen && (
        <div className="px-2 pb-1.5 pt-0.5 space-y-1 border-t border-[var(--border-subtle)]/60">
          {tools.map((step, idx) => {
            const isStepOpen = expandedStepId === step.id;
            const canPreview = Boolean(step.outputPreview);
            return (
              <div
                key={step.id}
                className="pl-2 border-l-2 border-[#D97757]/35 space-y-0.5"
              >
                <div
                  onClick={
                    canPreview
                      ? () =>
                          setExpandedStepId((cur) =>
                            cur === step.id ? null : step.id
                          )
                      : undefined
                  }
                  className={`flex items-center justify-between gap-1.5 text-[10px] leading-snug ${
                    canPreview ? "cursor-pointer hover:text-[var(--text-primary)]" : ""
                  }`}
                >
                  <div className="flex items-center gap-1 min-w-0">
                    {step.status === "preparing" || step.status === "running" ? (
                      <Loader2 className="w-2.5 h-2.5 animate-spin text-[#D97757] shrink-0" />
                    ) : step.status === "error" ? (
                      <AlertCircle className="w-2.5 h-2.5 text-red-500 shrink-0" />
                    ) : (
                      <Check className="w-2.5 h-2.5 text-emerald-500 shrink-0" />
                    )}
                    <span className="font-code text-[9px] text-[var(--text-muted)] shrink-0">
                      {idx + 1}.
                    </span>
                    <span className="font-medium text-[var(--text-primary)] shrink-0">
                      {step.label}
                    </span>
                    {step.detail && (
                      <span className="text-[var(--text-muted)] truncate">
                        {step.detail}
                      </span>
                    )}
                  </div>
                  <span className="font-code text-[9px] text-[var(--text-muted)] shrink-0 tabular-nums">
                    {step.status === "preparing"
                      ? formatMiniToolBytes(step.bytes, step.lines)
                      : step.status === "running"
                        ? "执行中"
                        : formatMiniToolDuration(step.durationMs)}
                  </span>
                </div>
                {(step.status === "error" || isStepOpen) && step.outputPreview && (
                  <div
                    className={`mt-0.5 px-1.5 py-1 rounded-md text-[9.5px] font-code leading-snug break-all ${
                      step.status === "error"
                        ? "bg-red-500/10 text-red-600 dark:text-red-300"
                        : "bg-[var(--bg-card)]/90 text-[var(--text-secondary)]"
                    }`}
                  >
                    {step.outputPreview}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function extractMessageText(msg: Message): string {
  return msg.blocks
    .filter((b): b is { type: "text"; text: string } => b.type === "text")
    .map((b) => b.text.trim())
    .filter(Boolean)
    .join("\n")
    .trim();
}

function messagesToMiniTurns(msgs: Message[]): MiniChatTurn[] {
  const resultMap = new Map<string, { output: string; isError: boolean }>();
  for (const m of msgs) {
    for (const b of m.blocks) {
      if (b.type === "tool_result") {
        resultMap.set(b.tool_use_id, {
          output: truncateInline(b.content, 110),
          isError: Boolean(b.is_error),
        });
      }
    }
  }

  const turns: MiniChatTurn[] = [];
  for (const m of msgs) {
    if (m.role === "system") continue;
    const onlyToolResults =
      m.role === "user" && m.blocks.every((b) => b.type === "tool_result");
    if (onlyToolResults) continue;
    const text = extractMessageText(m);
    // Hide internal memory-compaction system summaries from the pet chat UI
    if (text.trimStart().startsWith("<eternal_memory_summary>")) continue;

    const stepTools: MiniToolStep[] =
      m.role === "assistant"
        ? m.blocks
            .filter(
              (
                b
              ): b is {
                type: "tool_use";
                id: string;
                name: string;
                input: Record<string, unknown>;
              } => b.type === "tool_use"
            )
            .map((b) => {
              const fmt = formatMiniToolCall(b.name, b.input);
              const res = resultMap.get(b.id);
              return {
                id: b.id,
                name: b.name,
                label: fmt.label,
                detail: fmt.detail,
                status: res ? (res.isError ? "error" : "done") : "done",
                outputPreview: res?.output || undefined,
                startedAt: 0,
              };
            })
        : [];

    if (!text && stepTools.length === 0) continue;

    const prev = turns[turns.length - 1];
    if (m.role === "assistant" && prev && prev.role === "assistant") {
      if (text) {
        prev.text = prev.text ? `${prev.text}\n\n${text}` : text;
      }
      if (stepTools.length > 0) {
        prev.tools = [...(prev.tools ?? []), ...stepTools];
      }
      prev.id = m.id;
    } else {
      turns.push({
        id: m.id,
        role: m.role === "user" ? "user" : "assistant",
        text,
        tools: stepTools.length > 0 ? stepTools : undefined,
      });
    }
  }
  return turns.slice(-14);
}

function basenameShort(raw: unknown, max = 14): string {
  if (typeof raw !== "string" || !raw.trim()) return "";
  const segs = raw.trim().split(/[/\\]/);
  const name = segs[segs.length - 1] || raw.trim();
  return name.length > max ? `${name.slice(0, max - 1)}…` : name;
}

function classifyToolActivity(
  name: string,
  personality: PetPersonality,
  targetHint?: string
): { pose: PetMoodPose; bubble: string } {
  const lower = name.toLowerCase();
  let kind: PetBubbleEventKind = "thinking";
  let pose: PetMoodPose = "thinking";
  if (lower.startsWith("workspace_") || lower === "shell_exec") {
    kind = "coding";
    pose = "coding";
  } else if (
    lower.startsWith("artifact_") ||
    lower.startsWith("office_") ||
    lower.startsWith("whiteboard_") ||
    lower.startsWith("design_")
  ) {
    kind = "designing";
    pose = "designing";
  } else if (lower === "web_search" || lower.startsWith("browser_")) {
    kind = "browsing";
    pose = "browsing";
  } else if (lower === "computer_use") {
    kind = "automating";
    pose = "automating";
  }
  const fallback = targetHint ? `· ${targetHint}` : undefined;
  return {
    pose,
    bubble: getPersonalityBubble(personality, kind, fallback),
  };
}

export function DesktopPetWindow() {
  const [pet, setPet] = useState<PetState>(DEFAULT_PET_STATE);
  const customAvatars = useCustomAvatars();
  const [presetGenderById, setPresetGenderById] = useState<
    Record<string, Preset3DAvatar["gender"]>
  >({});
  const [agentPose, setAgentPose] = useState<PetMoodPose | null>(null);
  const [overridePose, setOverridePose] = useState<PetMoodPose | null>(null);
  const [avatarAction, setAvatarAction] = useState<ThreeAvatarAction | null>(
    null
  );
  const [avatarActionNonce, setAvatarActionNonce] = useState(0);
  const trigger3DAction = useCallback((act: ThreeAvatarAction) => {
    setAvatarAction(act);
    setAvatarActionNonce((n) => n + 1);
  }, []);
  const [bubble, setBubble] = useState<string | null>(null);
  const [proactiveBubble, setProactiveBubble] = useState(false);
  const [approvals, setApprovals] = useState<ApprovalRequest[]>([]);
  const [resolvingApprovalId, setResolvingApprovalId] = useState<string | null>(
    null
  );

  const [hovered, setHovered] = useState(false);
  const [miniChatOpen, setMiniChatOpen] = useState(false);
  const [miniChatExpanded, setMiniChatExpanded] = useState(false);
  const [miniChatInput, setMiniChatInput] = useState("");
  const [sendingAsk, setSendingAsk] = useState(false);
  const [miniChatLoading, setMiniChatLoading] = useState(false);
  const [miniTurns, setMiniTurns] = useState<MiniChatTurn[]>([]);
  const [miniStreaming, setMiniStreaming] = useState(false);

  const [panelOpen, setPanelOpen] = useState(false);
  const [motionPickerOpen, setMotionPickerOpen] = useState(false);
  const [activeMotionPack, setActiveMotionPack] = useState<MotionPackId>("daily");
  const [autoMotionCadence, setAutoMotionCadence] =
    useState<AutonomousMotionCadence>(() => loadAutonomousMotionCadence());
  const updateAutoMotionCadence = useCallback(
    (next: AutonomousMotionCadence) => {
      setAutoMotionCadence(next);
      saveAutonomousMotionCadence(next);
      if (isTauriRuntime()) {
        emit("auto-motion-cadence-changed", { cadence: next }).catch(() => {});
      }
    },
    []
  );
  const [activeLiveToolLabel, setActiveLiveToolLabel] = useState<string | null>(
    null
  );
  const [isSleepingIdle, setIsSleepingIdle] = useState(false);
  const [eyeOffset, setEyeOffset] = useState<{ x: number; y: number }>({
    x: 0,
    y: 0,
  });
  const [pops, setPops] = useState<FloatingPop[]>([]);

  const mascotAnchorRef = useRef<HTMLDivElement>(null);
  const overlayStackRef = useRef<HTMLDivElement>(null);
  const actionPillRef = useRef<HTMLDivElement>(null);
  const draggingLockRef = useRef(false);
  const showActionsRef = useRef(false);
  const syncHitRegionsRef = useRef<() => void>(() => {});
  const chatInputRef = useRef<HTMLInputElement>(null);
  const miniChatScrollRef = useRef<HTMLDivElement>(null);
  const miniUserScrolledUpRef = useRef(false);
  const miniPrevScrollTopRef = useRef(0);
  const bubbleTimerRef = useRef<number | null>(null);
  const overridePoseTimerRef = useRef<number | null>(null);
  const agentResetTimerRef = useRef<number | null>(null);
  const lastActivityRef = useRef<number>(Date.now());
  const dragStartRef = useRef<{ x: number; y: number; dragged: boolean } | null>(
    null
  );
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const clickTimerRef = useRef<number | null>(null);
  const popIdRef = useRef(0);
  const agentPoseRef = useRef<PetMoodPose | null>(null);
  const eyePendingRef = useRef<{ x: number; y: number } | null>(null);
  const eyeRafRef = useRef<number | null>(null);
  const eyeLastRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const miniDeltaRef = useRef<{
    delta: string;
    messageId: string | null;
    rafId: number | null;
  }>({ delta: "", messageId: null, rafId: null });
  const roundHadToolsRef = useRef(false);
  const needParagraphBreakRef = useRef(false);
  const roundTriggeredThinkRef = useRef(false);
  const roundToolsSettleTimerRef = useRef<number | null>(null);
  const sessionRoundHadToolsRef = useRef<Record<string, boolean>>({});
  const roundReplyTextRef = useRef<string>("");
  const uiOverlayOpenRef = useRef(false);
  const hasActiveBubbleRef = useRef(false);
  const hasLiveToolRef = useRef(false);

  const [voiceRecording, setVoiceRecording] = useState(false);
  const [voiceTranscribing, setVoiceTranscribing] = useState(false);
  const [voiceNotice, setVoiceNotice] = useState<{
    text: string;
    pane?: "microphone" | "speech_recognition";
  } | null>(null);
  const [speakingId, setSpeakingId] = useState<string | null>(null);
  const [miniPendingImages, setMiniPendingImages] = useState<
    { media_type: string; data_base64: string; name: string }[]
  >([]);
  const voiceRecorderRef = useRef<VoiceRecorderHandle | null>(null);

  // Orrery Freefall "Talk, It Clicks" Voice + Screen Control state
  const [screenControlMode, setScreenControlMode] = useState(false);
  const [cuMode, setCuMode] = useState<ComputerUseMode>("background");
  const [cuAllowDrive, setCuAllowDrive] = useState(false);
  const [cuTargetApp, setCuTargetApp] = useState<string>("");
  const [cuWindows, setCuWindows] = useState<ComputerUseWindowInfo[]>([]);
  const [cuDoctor, setCuDoctor] = useState<ComputerUseDoctorStatus | null>(null);
  const [cuRequestingPerm, setCuRequestingPerm] = useState(false);
  const [cuPermNotice, setCuPermNotice] = useState<string | null>(null);
  const cuPermPollRef = useRef<number | null>(null);
  const [cuTelemetry, setCuTelemetry] = useState<ComputerUseTelemetryEvent | null>(
    null
  );
  const [cuSafetyBanner, setCuSafetyBanner] =
    useState<ComputerUseSafetyEvent | null>(null);
  const [approvalCountdown, setApprovalCountdown] = useState<number | null>(null);
  const cachedSettingsRef = useRef<AppSettings | null>(null);
  const screenControlModeRef = useRef(false);
  screenControlModeRef.current = screenControlMode;
  const cuModeRef = useRef<ComputerUseMode>("background");
  cuModeRef.current = cuMode;
  const cuTargetAppRef = useRef<string>("");
  cuTargetAppRef.current = cuTargetApp;
  const dispatchFreefallTextRef = useRef<((text: string) => void) | null>(null);

  const refreshFreefallState = useCallback(async (probeLive = false) => {
    if (!isTauriRuntime()) return;
    try {
      const [settings, [, wins], doctor] = await Promise.all([
        api.getSettings(),
        api.computerUseInfo().catch(() => [null, [] as ComputerUseWindowInfo[]] as const),
        api.computerUseDoctor(probeLive).catch(() => null),
      ]);
      cachedSettingsRef.current = settings;
      setCuMode(settings.computer_use?.execution_mode ?? "background");
      setCuAllowDrive(Boolean(settings.computer_use?.allow_drive_mode));
      setCuTargetApp(settings.computer_use?.target_app ?? "");
      setCuWindows(wins);
      if (doctor) setCuDoctor(doctor);
    } catch {
      // ignore
    }
  }, []);

  const persistFreefallConfig = useCallback(
    async (patch: {
      execution_mode?: ComputerUseMode;
      target_app?: string | null;
      allow_drive_mode?: boolean;
    }) => {
      if (!isTauriRuntime()) return;
      try {
        const base = cachedSettingsRef.current ?? (await api.getSettings());
        const next: AppSettings = {
          ...base,
          computer_use: {
            ...base.computer_use,
            ...patch,
            prefer_non_conflicting_input:
              patch.execution_mode && patch.execution_mode !== "drive"
                ? true
                : base.computer_use.prefer_non_conflicting_input,
          },
        };
        cachedSettingsRef.current = next;
        await api.saveSettings(next);
        if (patch.execution_mode) setCuMode(patch.execution_mode);
        if (typeof patch.allow_drive_mode === "boolean") {
          setCuAllowDrive(patch.allow_drive_mode);
        }
        if (patch.target_app !== undefined) {
          setCuTargetApp(patch.target_app ?? "");
        }
      } catch (err) {
        console.warn("Failed to save Freefall mode:", err);
      }
    },
    []
  );

  const stopPermPolling = useCallback(() => {
    if (cuPermPollRef.current !== null) {
      window.clearInterval(cuPermPollRef.current);
      cuPermPollRef.current = null;
    }
  }, []);

  const startPermPolling = useCallback(() => {
    if (!isTauriRuntime()) return;
    stopPermPolling();
    let ticks = 0;
    cuPermPollRef.current = window.setInterval(() => {
      ticks += 1;
      if (ticks > 30) {
        stopPermPolling();
        return;
      }
      api
        .computerUseDoctor(false)
        .then((doc) => {
          setCuDoctor(doc);
          if (doc.accessibility && doc.screen_recording) {
            setCuPermNotice(null);
            stopPermPolling();
          }
        })
        .catch(() => {});
    }, 1500);
  }, [stopPermPolling]);

  useEffect(() => {
    return () => stopPermPolling();
  }, [stopPermPolling]);

  useEffect(() => {
    if (miniChatOpen && screenControlMode) {
      void refreshFreefallState();
    }
  }, [miniChatOpen, screenControlMode, refreshFreefallState]);

  // Auto-refresh permission doctor when the user returns from macOS System Settings
  useEffect(() => {
    if (!miniChatOpen || !screenControlMode || !isTauriRuntime()) return;
    const onResume = () => {
      if (document.visibilityState === "hidden") return;
      api
        .computerUseDoctor(true)
        .then((doc) => {
          setCuDoctor(doc);
          if (doc.accessibility && doc.screen_recording) {
            setCuPermNotice(null);
            stopPermPolling();
          }
        })
        .catch(() => {});
    };
    window.addEventListener("focus", onResume);
    document.addEventListener("visibilitychange", onResume);
    return () => {
      window.removeEventListener("focus", onResume);
      document.removeEventListener("visibilitychange", onResume);
    };
  }, [miniChatOpen, screenControlMode, stopPermPolling]);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    const unTelemetry = listen<ComputerUseTelemetryEvent>(
      "computer-use-telemetry",
      (ev) => {
        setCuTelemetry(ev.payload);
      }
    );
    const unSafety = listen<ComputerUseSafetyEvent>(
      "computer-use-safety",
      (ev) => {
        setCuSafetyBanner(ev.payload);
        setMiniStreaming(false);
        setSendingAsk(false);
      }
    );
    return () => {
      unTelemetry.then((u) => u());
      unSafety.then((u) => u());
    };
  }, []);

  useEffect(() => {
    return subscribeVoiceSpeaking((id) => setSpeakingId(id));
  }, []);

  const attachMiniImageFiles = useCallback((files: File[]) => {
    for (const file of files) {
      if (!file.type.startsWith("image/")) continue;
      const reader = new FileReader();
      reader.onload = () => {
        const res = String(reader.result || "");
        const b64 = res.split(",")[1];
        if (b64) {
          setMiniPendingImages((prev) => [
            ...prev,
            {
              media_type: file.type,
              data_base64: b64,
              name: file.name || `image-${Date.now()}.png`,
            },
          ]);
        }
      };
      reader.readAsDataURL(file);
    }
  }, []);

  const handleToggleFloatingMic = useCallback(async () => {
    if (voiceTranscribing) return;
    setVoiceNotice(null);
    const voiceCfg = resolveVoiceConfig(pet.care?.voice);
    if (voiceRecorderRef.current) {
      const handle = voiceRecorderRef.current;
      voiceRecorderRef.current = null;
      setVoiceRecording(false);
      setVoiceTranscribing(true);
      if (isTauriRuntime() && screenControlModeRef.current) {
        api
          .setCursorOverlayState({
            overlayState: "thinking",
            label: "识别语音指令…",
            mode: cuModeRef.current,
            visible: true,
          })
          .catch(() => {});
      }
      try {
        const text = await handle.stop();
        if (text) {
          if (screenControlModeRef.current && dispatchFreefallTextRef.current) {
            dispatchFreefallTextRef.current(text);
          } else {
            setMiniChatInput((prev) =>
              prev.trim() ? `${prev.trim()} ${text}` : text
            );
            chatInputRef.current?.focus();
          }
        } else {
          setVoiceNotice({ text: "未识别到清晰语音，请靠近麦克风重试" });
          if (isTauriRuntime() && screenControlModeRef.current) {
            api
              .setCursorOverlayState({
                overlayState: "idle",
                label: "",
                visible: false,
              })
              .catch(() => {});
          }
        }
      } catch (err) {
        const msg = String(err instanceof Error ? err.message : err);
        console.warn("Floating pet STT failed:", msg);
        const pane = msg.includes("语音识别")
          ? "speech_recognition"
          : msg.includes("麦克风")
            ? "microphone"
            : undefined;
        setVoiceNotice({
          text: msg || "当前未配置可用语音识别引擎，请检查语音设置",
          pane,
        });
        if (isTauriRuntime() && screenControlModeRef.current) {
          api
            .setCursorOverlayState({
              overlayState: "error",
              label: "语音识别不可用",
              mode: cuModeRef.current,
              visible: true,
            })
            .catch(() => {});
        }
      } finally {
        setVoiceTranscribing(false);
      }
      return;
    }
    try {
      stopCompanionSpeech();
      const handle = await startVoiceRecording(voiceCfg, (partial) => {
        if (partial) setMiniChatInput(partial);
      });
      voiceRecorderRef.current = handle;
      setVoiceRecording(true);
      if (isTauriRuntime() && screenControlModeRef.current) {
        api
          .setCursorOverlayState({
            overlayState: "listening",
            label: "正在倾听 · 说完即执行",
            mode: cuModeRef.current,
            visible: true,
          })
          .catch(() => {});
      }
    } catch (err) {
      const msg = String(err instanceof Error ? err.message : err);
      console.warn("Floating pet mic failed:", msg);
      const pane = msg.includes("语音识别")
        ? "speech_recognition"
        : msg.includes("麦克风")
          ? "microphone"
          : undefined;
      setVoiceNotice({
        text: msg || "麦克风启动失败，请检查 macOS 麦克风权限",
        pane,
      });
    }
  }, [pet.care?.voice, voiceTranscribing]);

  // Support Ctrl+Space push/toggle voice shortcut while companion window is focused (Freefall UX)
  useEffect(() => {
    if (!miniChatOpen) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.ctrlKey && ev.code === "Space" && !ev.repeat) {
        ev.preventDefault();
        if (!screenControlModeRef.current) {
          setScreenControlMode(true);
        }
        void handleToggleFloatingMic();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [miniChatOpen, handleToggleFloatingMic]);

  const updateAgentPose = useCallback((next: PetMoodPose | null) => {
    agentPoseRef.current = next;
    setAgentPose(next);
  }, []);

  const flushMiniDelta = useCallback(() => {
    const buf = miniDeltaRef.current;
    if (buf.rafId !== null) {
      cancelAnimationFrame(buf.rafId);
      buf.rafId = null;
    }
    if (!buf.delta) return;
    const chunk = buf.delta;
    const msgId = buf.messageId;
    buf.delta = "";
    buf.messageId = null;
    const needBreak = needParagraphBreakRef.current;
    needParagraphBreakRef.current = false;
    setMiniTurns((prev) => {
      const last = prev[prev.length - 1];
      if (
        last &&
        last.role === "assistant" &&
        (last.streaming || (!last.text.trim() && !last.error))
      ) {
        const sep =
          needBreak && last.text.trim() && !last.text.endsWith("\n")
            ? "\n\n"
            : "";
        return [
          ...prev.slice(0, -1),
          {
            ...last,
            text: last.text + sep + chunk,
            streaming: true,
            statusText: null,
            thinkingSnippet: null,
          },
        ];
      }
      return [
        ...prev.slice(-14),
        {
          id: msgId || `stream-${Date.now()}`,
          role: "assistant",
          text: chunk,
          streaming: true,
        },
      ];
    });
  }, []);

  // Refs synced with latest state for Tauri event listeners
  const personalityRef = useRef<PetPersonality>(pet.personality);
  const activePersonalSessionIdRef = useRef<string | null>(
    pet.personal_session_id
  );
  const miniChatOpenRef = useRef<boolean>(miniChatOpen);

  useEffect(() => {
    personalityRef.current = pet.personality ?? "warm";
  }, [pet.personality]);

  useEffect(() => {
    if (pet.personal_session_id) {
      activePersonalSessionIdRef.current = pet.personal_session_id;
    }
  }, [pet.personal_session_id]);

  useEffect(() => {
    miniChatOpenRef.current = miniChatOpen;
  }, [miniChatOpen]);

  const currentApproval = approvals[0] ?? null;

  // Load recent turns from persistent personal session when opening mini-chat
  const loadMiniChatHistory = useCallback(async () => {
    if (!isTauriRuntime()) return;
    const sid = activePersonalSessionIdRef.current ?? pet.personal_session_id;
    if (!sid) return;
    setMiniChatLoading(true);
    try {
      const msgs = await api.listMessages(sid);
      const loaded = messagesToMiniTurns(msgs);
      setMiniTurns((prev) => {
        // Preserve an active streaming assistant turn if already in flight
        const activeStream = prev.find((t) => t.streaming);
        if (activeStream) {
          return [...loaded, activeStream];
        }
        return loaded;
      });
    } catch {
      // ignore load failure
    } finally {
      setMiniChatLoading(false);
    }
  }, [pet.personal_session_id]);

  useEffect(() => {
    if (miniChatOpen) {
      miniUserScrolledUpRef.current = false;
      miniPrevScrollTopRef.current = 0;
      void loadMiniChatHistory();
      window.setTimeout(() => chatInputRef.current?.focus(), 60);
    }
  }, [miniChatOpen, loadMiniChatHistory]);

  useEffect(() => {
    if (!panelOpen || !isTauriRuntime()) return;
    if (Object.keys(presetGenderById).length > 0) return;
    api
      .listPreset3dAvatars()
      .then((list) => {
        if (!Array.isArray(list)) return;
        const map: Record<string, Preset3DAvatar["gender"]> = {};
        for (const p of list) {
          map[p.id] = p.gender;
        }
        setPresetGenderById(map);
      })
      .catch(() => {});
  }, [panelOpen, presetGenderById]);

  // Smoothly auto-scroll mini-chat to bottom whenever messages or streaming deltas update
  useEffect(() => {
    const el = miniChatScrollRef.current;
    if (el && miniChatOpen && !miniUserScrolledUpRef.current) {
      el.scrollTop = el.scrollHeight;
      miniPrevScrollTopRef.current = el.scrollTop;
    }
  }, [miniTurns, miniChatOpen, miniChatExpanded]);

  const spawnPop = useCallback((text: string) => {
    const id = ++popIdRef.current;
    setPops((prev) => [...prev.slice(-3), { id, text }]);
    window.setTimeout(() => {
      setPops((prev) => prev.filter((p) => p.id !== id));
    }, 1350);
  }, []);

  const flashBubble = useCallback(
    (text: string, durationMs = 4200, isProactive = false) => {
      setBubble(text);
      setProactiveBubble(isProactive);
      if (bubbleTimerRef.current !== null) {
        window.clearTimeout(bubbleTimerRef.current);
        bubbleTimerRef.current = null;
      }
      if (durationMs > 0) {
        bubbleTimerRef.current = window.setTimeout(() => {
          setBubble(null);
          setProactiveBubble(false);
          bubbleTimerRef.current = null;
        }, durationMs);
      }
    },
    []
  );

  const flashOverridePose = useCallback(
    (pose: PetMoodPose, durationMs = 2600) => {
      setOverridePose(pose);
      if (overridePoseTimerRef.current !== null) {
        window.clearTimeout(overridePoseTimerRef.current);
      }
      overridePoseTimerRef.current = window.setTimeout(() => {
        setOverridePose(null);
        overridePoseTimerRef.current = null;
      }, durationMs);
    },
    []
  );

  // Mount transparent window mode on BOTH <html> and <body> (macOS WebView fix)
  useEffect(() => {
    document.documentElement.classList.add("pet-window-mode");
    document.body.classList.add("pet-window-mode");

    if (isTauriRuntime()) {
      api
        .getSettings()
        .then((cfg) => {
          document.documentElement.classList.toggle(
            "dark",
            cfg.theme === "dark"
          );
        })
        .catch(() => {});
      api
        .getPetState()
        .then((st) => {
          setPet(st);
          if (st.personal_session_id) {
            activePersonalSessionIdRef.current = st.personal_session_id;
          }
        })
        .catch(() => {});
    }

    return () => {
      document.documentElement.classList.remove("pet-window-mode");
      document.body.classList.remove("pet-window-mode");
      dragCleanupRef.current?.();
      if (eyeRafRef.current !== null) {
        cancelAnimationFrame(eyeRafRef.current);
        eyeRafRef.current = null;
      }
      if (miniDeltaRef.current.rafId !== null) {
        cancelAnimationFrame(miniDeltaRef.current.rafId);
        miniDeltaRef.current.rafId = null;
      }
      if (bubbleTimerRef.current !== null) {
        window.clearTimeout(bubbleTimerRef.current);
      }
      if (overridePoseTimerRef.current !== null) {
        window.clearTimeout(overridePoseTimerRef.current);
      }
      if (agentResetTimerRef.current !== null) {
        window.clearTimeout(agentResetTimerRef.current);
      }
      if (clickTimerRef.current !== null) {
        window.clearTimeout(clickTimerRef.current);
      }
      if (roundToolsSettleTimerRef.current !== null) {
        window.clearTimeout(roundToolsSettleTimerRef.current);
      }
    };
  }, []);

  // Listen for live pet-state, pet-quick-ask-sent, and global agent-event stream
  useEffect(() => {
    if (!isTauriRuntime()) return;

    const unlistenPet = listen<PetState>("pet-state-updated", (ev) => {
      setPet(ev.payload);
      if (ev.payload.personal_session_id) {
        activePersonalSessionIdRef.current = ev.payload.personal_session_id;
      }
    });

    const unlistenQuickAsk = listen<{ session_id: string }>(
      "pet-quick-ask-sent",
      (ev) => {
        if (ev.payload?.session_id) {
          activePersonalSessionIdRef.current = ev.payload.session_id;
        }
      }
    );

    const unlistenTheme = listen<{ theme?: string }>("theme-changed", (ev) => {
      const nextTheme = ev.payload?.theme;
      if (nextTheme === "dark" || nextTheme === "light") {
        document.documentElement.classList.toggle("dark", nextTheme === "dark");
      }
    });

    const unlistenAutoCadence = listen<{ cadence?: AutonomousMotionCadence }>(
      "auto-motion-cadence-changed",
      (ev) => {
        const next = ev.payload?.cadence;
        if (
          next === "off" ||
          next === "calm" ||
          next === "lively" ||
          next === "playful"
        ) {
          setAutoMotionCadence(next);
        }
      }
    );

    const unlistenApprovalResolved = listen<{ approval_id?: string }>(
      "approval-resolved",
      (ev) => {
        const resolvedId = ev.payload?.approval_id;
        if (!resolvedId) return;
        setApprovals((prev) => prev.filter((a) => a.approval_id !== resolvedId));
      }
    );

    const clearRoundSettleTimer = () => {
      if (roundToolsSettleTimerRef.current !== null) {
        window.clearTimeout(roundToolsSettleTimerRef.current);
        roundToolsSettleTimerRef.current = null;
      }
    };

    const ensureStreamingAssistantTurn = (
      prev: MiniChatTurn[],
      fallbackId: string,
      updater: (turn: MiniChatTurn) => MiniChatTurn
    ): MiniChatTurn[] => {
      const last = prev[prev.length - 1];
      if (
        last &&
        last.role === "assistant" &&
        (last.streaming ||
          (!last.text.trim() && !last.error && !(last.tools && last.tools.length > 0)))
      ) {
        return [...prev.slice(0, -1), updater({ ...last, streaming: true })];
      }
      const created = updater({
        id: fallbackId,
        role: "assistant",
        text: "",
        streaming: true,
      });
      return [...prev.slice(-14), created];
    };

    const upsertMiniTool = (
      tools: MiniToolStep[] | undefined,
      step: MiniToolStep
    ): MiniToolStep[] => {
      const list = tools ?? [];
      const idx = list.findIndex((t) => t.id === step.id);
      if (idx >= 0) {
        const existing = list[idx];
        const merged: MiniToolStep = {
          ...existing,
          ...step,
          startedAt: existing.startedAt || step.startedAt,
        };
        return [...list.slice(0, idx), merged, ...list.slice(idx + 1)];
      }
      return [...list, step];
    };

    const unlistenAgent = listen<AgentEvent>("agent-event", (ev) => {
      const e = ev.payload;
      const personality = personalityRef.current;
      const personalSid = activePersonalSessionIdRef.current;
      const evSid =
        "session_id" in e && typeof e.session_id === "string"
          ? e.session_id
          : "__global__";
      const isPersonalSession =
        "session_id" in e &&
        Boolean(personalSid) &&
        e.session_id === personalSid;

      lastActivityRef.current = Date.now();
      setIsSleepingIdle(false);

      if (agentResetTimerRef.current !== null) {
        window.clearTimeout(agentResetTimerRef.current);
        agentResetTimerRef.current = null;
      }

      // Live stream Personal-Agent multi-turn replies + tool process into the persistent mini-chat drawer
      if (isPersonalSession) {
        if (e.type === "message_start") {
          clearRoundSettleTimer();
          roundHadToolsRef.current = false;
          roundTriggeredThinkRef.current = false;
          roundReplyTextRef.current = "";
          flushMiniDelta();
          setMiniStreaming(true);
          setMiniTurns((prev) =>
            ensureStreamingAssistantTurn(
              prev,
              e.message_id || `stream-${Date.now()}`,
              (turn) => ({
                ...turn,
                streaming: true,
                statusText:
                  turn.tools && turn.tools.length > 0
                    ? "正在综合工具结果继续推理…"
                    : turn.statusText || "正在思考…",
              })
            )
          );
        } else if (e.type === "harness_status") {
          setMiniStreaming(true);
          setMiniTurns((prev) =>
            ensureStreamingAssistantTurn(prev, `stream-${Date.now()}`, (turn) => ({
              ...turn,
              harnessSummary: e.summary,
              statusText: e.summary || turn.statusText,
            }))
          );
        } else if (e.type === "thinking_delta") {
          setMiniStreaming(true);
          const snippet = truncateInline(e.delta, 44);
          if (snippet) {
            setMiniTurns((prev) =>
              ensureStreamingAssistantTurn(
                prev,
                e.message_id || `stream-${Date.now()}`,
                (turn) => ({
                  ...turn,
                  thinkingSnippet: snippet,
                  statusText: `思考中：${snippet}`,
                })
              )
            );
          }
        } else if (e.type === "tool_call_progress") {
          clearRoundSettleTimer();
          roundHadToolsRef.current = true;
          flushMiniDelta();
          const fmt = formatMiniToolCall(e.name, null, e.target_label);
          const liveDesc = `${fmt.label}${fmt.detail ? ` · ${fmt.detail}` : ""}`;
          setActiveLiveToolLabel(liveDesc);
          setMiniStreaming(true);
          setMiniTurns((prev) =>
            ensureStreamingAssistantTurn(
              prev,
              e.message_id || `stream-${Date.now()}`,
              (turn) => ({
                ...turn,
                statusText: `正在准备：${liveDesc}…`,
                tools: upsertMiniTool(turn.tools, {
                  id: e.tool_use_id,
                  name: e.name,
                  label: fmt.label,
                  detail: fmt.detail,
                  status: "preparing",
                  startedAt: Date.now(),
                  bytes: e.bytes,
                  lines: e.lines,
                }),
              })
            )
          );
        } else if (e.type === "tool_call_start") {
          clearRoundSettleTimer();
          roundHadToolsRef.current = true;
          flushMiniDelta();
          const fmt = formatMiniToolCall(e.name, e.input);
          const liveDesc = `${fmt.label}${fmt.detail ? ` · ${fmt.detail}` : ""}`;
          setActiveLiveToolLabel(liveDesc);
          setMiniStreaming(true);
          setMiniTurns((prev) =>
            ensureStreamingAssistantTurn(
              prev,
              e.message_id || `stream-${Date.now()}`,
              (turn) => ({
                ...turn,
                statusText: `正在${liveDesc}…`,
                tools: upsertMiniTool(turn.tools, {
                  id: e.tool_use_id,
                  name: e.name,
                  label: fmt.label,
                  detail: fmt.detail,
                  status: "running",
                  startedAt: Date.now(),
                }),
              })
            )
          );
        } else if (e.type === "tool_call_result") {
          clearRoundSettleTimer();
          const fmt = formatMiniToolCall(e.name, null);
          const preview = truncateInline(e.output, 110);
          const now = Date.now();
          setMiniTurns((prev) =>
            ensureStreamingAssistantTurn(prev, `stream-${now}`, (turn) => {
              const existing = (turn.tools ?? []).find(
                (t) => t.id === e.tool_use_id
              );
              const startedAt = existing?.startedAt || now;
              const nextStep: MiniToolStep = {
                id: e.tool_use_id,
                name: e.name,
                label: existing?.label ?? fmt.label,
                detail: existing?.detail ?? fmt.detail,
                status: e.is_error ? "error" : "done",
                outputPreview: preview || undefined,
                startedAt,
                durationMs: existing?.startedAt ? now - startedAt : undefined,
              };
              const nextTools = upsertMiniTool(turn.tools, nextStep);
              const stillRunning = nextTools.find(
                (t) => t.status === "running" || t.status === "preparing"
              );
              if (stillRunning) {
                setActiveLiveToolLabel(
                  `${stillRunning.label}${stillRunning.detail ? ` · ${stillRunning.detail}` : ""}`
                );
              } else {
                setActiveLiveToolLabel("工具已返回，正在整理结果…");
              }
              return {
                ...turn,
                tools: nextTools,
                statusText: stillRunning
                  ? `正在${stillRunning.label}${stillRunning.detail ? ` · ${stillRunning.detail}` : ""}…`
                  : "工具执行完成，继续分析…",
              };
            })
          );
        } else if (e.type === "text_delta") {
          clearRoundSettleTimer();
          roundReplyTextRef.current = (roundReplyTextRef.current + e.delta).slice(-400);
          setMiniStreaming(true);
          const buf = miniDeltaRef.current;
          buf.delta += e.delta;
          if (e.message_id) buf.messageId = e.message_id;
          if (buf.rafId === null) {
            buf.rafId = requestAnimationFrame(flushMiniDelta);
          }
        } else if (
          e.type === "message_done" ||
          (e as { type: string }).type === "message_complete"
        ) {
          flushMiniDelta();
          if (roundHadToolsRef.current) {
            // Intermediate tool-execution round: keep the streaming turn open across the next LLM round!
            roundHadToolsRef.current = false;
            needParagraphBreakRef.current = true;
            setMiniStreaming(true);
            setActiveLiveToolLabel("工具完成，继续思考下一步…");
            setMiniTurns((prev) =>
              prev.map((t) => {
                if (!t.streaming) return t;
                const finalizedTools = t.tools?.map((step) =>
                  step.status === "running" || step.status === "preparing"
                    ? { ...step, status: "done" as const }
                    : step
                );
                return {
                  ...t,
                  tools: finalizedTools,
                  statusText: "工具执行完成，正在继续推理…",
                };
              })
            );
            // Safety fallback in case the agent loop terminated on a tool round (cancelled / max steps)
            clearRoundSettleTimer();
            roundToolsSettleTimerRef.current = window.setTimeout(() => {
              roundToolsSettleTimerRef.current = null;
              needParagraphBreakRef.current = false;
              setActiveLiveToolLabel(null);
              setMiniStreaming(false);
              setMiniTurns((prev) =>
                prev.map((t) =>
                  t.streaming
                    ? { ...t, streaming: false, statusText: null, thinkingSnippet: null }
                    : t
                )
              );
            }, 9000);
          } else {
            clearRoundSettleTimer();
            needParagraphBreakRef.current = false;
            setActiveLiveToolLabel(null);
            setMiniStreaming(false);
            setMiniTurns((prev) =>
              prev
                .map((t) =>
                  t.streaming
                    ? {
                        ...t,
                        streaming: false,
                        statusText: null,
                        thinkingSnippet: null,
                      }
                    : t
                )
                .filter(
                  (t) =>
                    t.role === "user" ||
                    Boolean(t.text.trim()) ||
                    Boolean(t.error) ||
                    Boolean(t.tools && t.tools.length > 0)
                )
            );
          }
        } else if (e.type === "error") {
          clearRoundSettleTimer();
          roundHadToolsRef.current = false;
          needParagraphBreakRef.current = false;
          setActiveLiveToolLabel(null);
          flushMiniDelta();
          setMiniStreaming(false);
          setMiniTurns((prev) => {
            const last = prev[prev.length - 1];
            if (last && last.role === "assistant" && last.streaming) {
              return [
                ...prev.slice(0, -1),
                {
                  ...last,
                  streaming: false,
                  statusText: null,
                  thinkingSnippet: null,
                  tools: last.tools?.map((step) =>
                    step.status === "running" || step.status === "preparing"
                      ? { ...step, status: "error" as const }
                      : step
                  ),
                  error: e.message,
                },
              ];
            }
            return [
              ...prev.slice(-14),
              {
                id: `err-${Date.now()}`,
                role: "assistant",
                text: "",
                streaming: false,
                error: e.message,
              },
            ];
          });
        }
      }

      switch (e.type) {
        case "message_start": {
          sessionRoundHadToolsRef.current[evSid] = false;
          const wasThinking = agentPoseRef.current === "thinking";
          if (!wasThinking) {
            updateAgentPose("thinking");
            if (!miniChatOpenRef.current) {
              flashBubble(getPersonalityBubble(personality, "thinking"), 4200);
            }
          }
          break;
        }
        case "thinking_delta": {
          const wasThinking = agentPoseRef.current === "thinking";
          if (!wasThinking) {
            updateAgentPose("thinking");
            if (!miniChatOpenRef.current) {
              flashBubble(getPersonalityBubble(personality, "thinking"), 4200);
            }
          }
          if (!roundTriggeredThinkRef.current) {
            roundTriggeredThinkRef.current = true;
            trigger3DAction("think");
          }
          break;
        }
        case "tool_call_progress": {
          sessionRoundHadToolsRef.current[evSid] = true;
          const fmt = formatMiniToolCall(e.name, null, e.target_label);
          const hint = fmt.detail || basenameShort(e.target_label);
          const { pose, bubble: msg } = classifyToolActivity(
            e.name,
            personality,
            hint
          );
          updateAgentPose(pose);
          setActiveLiveToolLabel(
            `${fmt.label}${fmt.detail ? ` · ${fmt.detail}` : ""}`
          );
          if (!miniChatOpenRef.current) flashBubble(msg, 4200);
          break;
        }
        case "tool_call_start": {
          sessionRoundHadToolsRef.current[evSid] = true;
          const fmt = formatMiniToolCall(e.name, e.input);
          const hint =
            fmt.detail || basenameShort(e.input?.path ?? e.input?.file_path);
          const { pose, bubble: msg } = classifyToolActivity(
            e.name,
            personality,
            hint
          );
          updateAgentPose(pose);
          setActiveLiveToolLabel(
            `${fmt.label}${fmt.detail ? ` · ${fmt.detail}` : ""}`
          );
          trigger3DAction(mapToolToAvatarAction(e.name, e.input));
          if (!miniChatOpenRef.current) flashBubble(msg, 4200);
          break;
        }
        case "tool_call_result": {
          setApprovals((prev) =>
            prev.filter(
              (a) => !(a.session_id === e.session_id && a.tool_name === e.name)
            )
          );
          break;
        }
        case "approval_required": {
          const req: ApprovalRequest = {
            approval_id: e.approval_id,
            session_id: e.session_id,
            tool_name: e.tool_name,
            summary: e.summary,
            details: e.details,
            diff: e.diff,
          };
          setApprovals((prev) =>
            prev.some((a) => a.approval_id === req.approval_id)
              ? prev
              : [...prev, req]
          );
          updateAgentPose("approval");
          trigger3DAction("think");
          // Keep mini-chat open when user is already chatting; show approval inline inside the chat drawer!
          setPanelOpen(false);
          setMotionPickerOpen(false);
          break;
        }
        case "error": {
          sessionRoundHadToolsRef.current[evSid] = false;
          setActiveLiveToolLabel(null);
          setApprovals((prev) =>
            prev.filter((a) => a.session_id !== e.session_id)
          );
          updateAgentPose("error");
          trigger3DAction("surprised");
          if (!miniChatOpenRef.current) {
            flashBubble(getPersonalityBubble(personality, "error"), 4500);
          }
          agentResetTimerRef.current = window.setTimeout(() => {
            updateAgentPose(null);
            agentResetTimerRef.current = null;
          }, 5000);
          break;
        }
        case "message_done": {
          setApprovals((prev) =>
            prev.filter((a) => a.session_id !== e.session_id)
          );
          const wasIntermediateTools = Boolean(
            sessionRoundHadToolsRef.current[evSid]
          );
          sessionRoundHadToolsRef.current[evSid] = false;
          if (wasIntermediateTools) {
            // Still in multi-step tool loop — keep thinking pose until true final answer
            updateAgentPose("thinking");
            break;
          }
          setActiveLiveToolLabel(null);
          updateAgentPose("celebrate");
          trigger3DAction(
            isPersonalSession && roundReplyTextRef.current.trim()
              ? inferReplyAvatarAction(roundReplyTextRef.current)
              : Math.random() < 0.5
              ? "cheer"
              : "wink"
          );
          roundReplyTextRef.current = "";
          if (!miniChatOpenRef.current) {
            flashBubble(getPersonalityBubble(personality, "celebrate"), 4500);
          }
          agentResetTimerRef.current = window.setTimeout(() => {
            updateAgentPose(null);
            agentResetTimerRef.current = null;
          }, 4500);
          break;
        }
        default: {
          if ((e as { type: string }).type === "message_complete") {
            const doneSid =
              "session_id" in e ? (e as { session_id?: string }).session_id : null;
            if (doneSid) {
              sessionRoundHadToolsRef.current[doneSid] = false;
              setApprovals((prev) =>
                prev.filter((a) => a.session_id !== doneSid)
              );
            }
            setActiveLiveToolLabel(null);
            updateAgentPose("celebrate");
            trigger3DAction("cheer");
            if (!miniChatOpenRef.current) {
              flashBubble(getPersonalityBubble(personality, "celebrate"), 4500);
            }
            agentResetTimerRef.current = window.setTimeout(() => {
              updateAgentPose(null);
              agentResetTimerRef.current = null;
            }, 4500);
          }
          break;
        }
      }
    });

    const unlistenProactive = listen<CompanionProactiveEventPayload>(
      "companion-proactive-message",
      (ev) => {
        const payload = ev.payload;
        if (!payload) return;
        lastActivityRef.current = Date.now();
        setIsSleepingIdle(false);

        if (payload.session_id) {
          activePersonalSessionIdRef.current = payload.session_id;
        }

        const pose: PetMoodPose =
          payload.reminder_kind === "night"
            ? "sleeping"
            : payload.reminder_kind === "stretch"
            ? "happy"
            : "happy";
        flashOverridePose(pose, 9000);
        const proactiveAction: ThreeAvatarAction =
          payload.reminder_kind === "night"
            ? "sleepy"
            : payload.reminder_kind === "stretch"
            ? "stretch"
            : payload.reminder_kind === "morning"
            ? "wave"
            : payload.reminder_kind === "water"
            ? "encourage"
            : Math.random() < 0.5
            ? "wink"
            : "blow_kiss";
        trigger3DAction(proactiveAction);

        const text =
          (payload.message ? extractMessageText(payload.message) : "") ||
          payload.title ||
          "我来轻轻关心你一下啦 ✨";

        if (payload.message && text) {
          const msgId = payload.message.id || `proactive-${Date.now()}`;
          setMiniTurns((prev) => {
            if (prev.some((t) => t.id === msgId)) return prev;
            return [
              ...prev.slice(-14),
              {
                id: msgId,
                role: "assistant",
                text,
              },
            ];
          });
        }

        if (!miniChatOpenRef.current) {
          flashBubble(text, 9000, true);
        }
      }
    );

    return () => {
      clearRoundSettleTimer();
      if (miniDeltaRef.current.rafId !== null) {
        cancelAnimationFrame(miniDeltaRef.current.rafId);
        miniDeltaRef.current.rafId = null;
      }
      miniDeltaRef.current.delta = "";
      miniDeltaRef.current.messageId = null;
      unlistenPet.then((u) => u());
      unlistenQuickAsk.then((u) => u());
      unlistenTheme.then((u) => u());
      unlistenAutoCadence.then((u) => u());
      unlistenApprovalResolved.then((u) => u());
      unlistenAgent.then((u) => u());
      unlistenProactive.then((u) => u());
    };
  }, [flashBubble, flashOverridePose, flushMiniDelta, trigger3DAction, updateAgentPose]);

  // Idle timer (> 3 minutes without agent/user activity -> sleeping)
  useEffect(() => {
    const id = window.setInterval(() => {
      const idleMs = Date.now() - lastActivityRef.current;
      if (idleMs > 3 * 60 * 1000 && !agentPose && approvals.length === 0) {
        setIsSleepingIdle(true);
      }
    }, 15000);
    return () => window.clearInterval(id);
  }, [agentPose, approvals.length]);

  const handleWindowMouseMove = useCallback(
    (e: ReactMouseEvent<HTMLDivElement>) => {
      const rect = mascotAnchorRef.current?.getBoundingClientRect();
      if (!rect) return;
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const dx = (e.clientX - cx) / 52;
      const dy = (e.clientY - cy) / 52;
      eyePendingRef.current = {
        x: Math.max(-3, Math.min(3, dx * 2.4)),
        y: Math.max(-2.2, Math.min(2.2, dy * 2.1)),
      };
      if (eyeRafRef.current === null) {
        eyeRafRef.current = requestAnimationFrame(() => {
          eyeRafRef.current = null;
          const next = eyePendingRef.current;
          if (!next) return;
          const prev = eyeLastRef.current;
          if (
            Math.abs(next.x - prev.x) > 0.06 ||
            Math.abs(next.y - prev.y) > 0.06
          ) {
            eyeLastRef.current = next;
            setEyeOffset(next);
          }
        });
      }
    },
    []
  );

  const handleWindowMouseLeave = useCallback(() => {
    setHovered(false);
    if (eyeRafRef.current !== null) {
      cancelAnimationFrame(eyeRafRef.current);
      eyeRafRef.current = null;
    }
    eyePendingRef.current = null;
    if (eyeLastRef.current.x !== 0 || eyeLastRef.current.y !== 0) {
      eyeLastRef.current = { x: 0, y: 0 };
      setEyeOffset({ x: 0, y: 0 });
    }
  }, []);

  const effectivePose: PetMoodPose = useMemo(() => {
    if (currentApproval) return "approval";
    if (overridePose) return overridePose;
    if (agentPose) return agentPose;
    if (isSleepingIdle) return "sleeping";
    if (pet.hunger < 35) return "hungry";
    return "idle";
  }, [currentApproval, overridePose, agentPose, isSleepingIdle, pet.hunger]);

  // Open the pet's dedicated persistent Personal-Agent Companion Studio inside the main window
  const handleOpenPersonalSession = useCallback(async () => {
    try {
      let sid = activePersonalSessionIdRef.current ?? pet.personal_session_id;
      if (isTauriRuntime()) {
        if (!sid) {
          const sess = await api.getOrCreatePetSession();
          sid = sess.id;
          activePersonalSessionIdRef.current = sid;
        }
        // Single atomic backend call: restores/recreates main window, brings it to front on macOS,
        // and emits `pet-open-personal-session` directly to `"main"` without frontend event ACL races.
        await api.focusMainWindow(sid || "");
      }
      setPanelOpen(false);
      setMotionPickerOpen(false);
      setMiniChatOpen(false);
      setMiniChatExpanded(false);
    } catch (err) {
      flashBubble(`无法展开伴侣工作台：${String(err)}`, 3400);
    }
  }, [flashBubble, pet.personal_session_id]);

  // Care & Customize interactions (all 8 actions + species/personality/skin/accessory/customAvatarId)
  const handleInteract = useCallback(
    async (
      opts: {
        action: PetInteractionAction;
        species?: PetSpecies;
        personality?: PetPersonality;
        skin?: PetSkin;
        accessory?: PetAccessory;
        customAvatarId?: string | null;
      },
      feedback?: { pop?: string; bubble?: string; pose?: PetMoodPose }
    ) => {
      lastActivityRef.current = Date.now();
      setIsSleepingIdle(false);
      if (feedback?.pop) spawnPop(feedback.pop);
      if (feedback?.pose) flashOverridePose(feedback.pose, 2600);
      if (feedback?.bubble) flashBubble(feedback.bubble, 3800);

      try {
        if (isTauriRuntime()) {
          const updated = await api.interactPet(opts);
          setPet(updated);
          if (updated.last_interaction_line?.trim()) {
            flashBubble(updated.last_interaction_line.trim(), 4200);
          }
        } else {
          setPet((prev) => {
            const clamp = (v: number) => Math.max(0, Math.min(100, Math.round(v)));
            const clampAff = (v: number) =>
              Math.max(0, Math.min(1000, Math.round(v)));
            if (opts.action === "customize") {
              return {
                ...prev,
                species: opts.species ?? prev.species,
                personality: opts.personality ?? prev.personality,
                skin: opts.skin ?? prev.skin,
                accessory: opts.accessory ?? prev.accessory,
                custom_avatar_id:
                  opts.customAvatarId !== undefined &&
                  opts.customAvatarId !== null
                    ? opts.customAvatarId === ""
                      ? null
                      : opts.customAvatarId
                    : prev.custom_avatar_id ?? null,
              };
            }
            const meta = PET_INTERACTIONS.find((i) => i.action === opts.action);
            return {
              ...prev,
              xp:
                prev.xp +
                (opts.action === "play" ? 12 : opts.action === "gift" ? 18 : 8),
              hunger:
                opts.action === "feed"
                  ? clamp(prev.hunger + 25)
                  : opts.action === "play"
                  ? clamp(prev.hunger - 5)
                  : prev.hunger,
              mood: clamp(prev.mood + (opts.action === "poke" ? 4 : 10)),
              energy:
                opts.action === "nap"
                  ? clamp(prev.energy + 30)
                  : opts.action === "play"
                  ? clamp(prev.energy - 8)
                  : prev.energy,
              affection: clampAff(
                prev.affection +
                  (opts.action === "gift"
                    ? 28
                    : opts.action === "praise"
                    ? 16
                    : 8)
              ),
              emotion:
                opts.action === "praise"
                  ? "shy"
                  : opts.action === "poke"
                  ? "pouty"
                  : opts.action === "gift"
                  ? "ecstatic"
                  : opts.action === "pet"
                  ? "affectionate"
                  : opts.action === "nap"
                  ? "sleepy"
                  : "happy",
              total_pets:
                opts.action === "pet" ? prev.total_pets + 1 : prev.total_pets,
              last_interaction_line:
                meta?.fallbackLine ?? prev.last_interaction_line,
            };
          });
        }
      } catch (err) {
        console.error("Pet interact error:", err);
      }
    },
    [flashBubble, flashOverridePose, spawnPop]
  );

  const triggerCareAction = useCallback(
    (action: PetCareAction, custom3DAction?: ThreeAvatarAction) => {
      const meta = PET_INTERACTIONS.find((i) => i.action === action);
      trigger3DAction(custom3DAction ?? mapPetInteractionToAction(action));
      void handleInteract(
        { action },
        {
          pop: meta?.vfx ?? "+8 XP",
          bubble: meta?.fallbackLine,
          pose: meta?.pose ?? "happy",
        }
      );
    },
    [handleInteract, trigger3DAction]
  );

  // Mascot drag (>4px threshold) + click/double-click handling
  const handleMascotMouseDown = useCallback(
    (e: ReactMouseEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      dragCleanupRef.current?.();
      dragStartRef.current = { x: e.clientX, y: e.clientY, dragged: false };
      draggingLockRef.current = true;
      syncHitRegionsRef.current();

      const cleanup = () => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
        window.removeEventListener("blur", onUp);
        if (draggingLockRef.current) {
          draggingLockRef.current = false;
          syncHitRegionsRef.current();
        }
        if (dragCleanupRef.current === cleanup) {
          dragCleanupRef.current = null;
        }
      };

      const onMove = (ev: MouseEvent) => {
        const start = dragStartRef.current;
        if (!start || start.dragged) return;
        const dist = Math.hypot(ev.clientX - start.x, ev.clientY - start.y);
        if (dist > 4) {
          start.dragged = true;
          if (clickTimerRef.current !== null) {
            window.clearTimeout(clickTimerRef.current);
            clickTimerRef.current = null;
          }
          cleanup();
          if (isTauriRuntime()) {
            draggingLockRef.current = true;
            syncHitRegionsRef.current();
            getCurrentWindow()
              .startDragging()
              .catch(() => {})
              .finally(() => {
                draggingLockRef.current = false;
                syncHitRegionsRef.current();
              });
          }
        }
      };

      const onUp = () => {
        cleanup();
      };

      dragCleanupRef.current = cleanup;
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
      window.addEventListener("blur", onUp);
    },
    []
  );

  const handleMascotClick = useCallback(() => {
    if (dragStartRef.current?.dragged) {
      dragStartRef.current = null;
      return;
    }
    if (clickTimerRef.current !== null) {
      window.clearTimeout(clickTimerRef.current);
      clickTimerRef.current = null;
      return;
    }
    clickTimerRef.current = window.setTimeout(() => {
      clickTimerRef.current = null;
      triggerCareAction("pet", nextClickReactionAction());
    }, 220);
  }, [triggerCareAction]);

  const handleMascotDoubleClick = useCallback(() => {
    if (clickTimerRef.current !== null) {
      window.clearTimeout(clickTimerRef.current);
      clickTimerRef.current = null;
    }
    if (isTauriRuntime()) {
      api.focusMainWindow().catch(() => {});
    }
    flashBubble("回到 Orrery 主窗口 ✦", 2200);
  }, [flashBubble]);

  // In-place Co-work approval decision
  const handleResolveApproval = useCallback(
    async (decision: "approve_once" | "approve_session" | "deny") => {
      if (!currentApproval || resolvingApprovalId) return;
      const targetId = currentApproval.approval_id;
      setResolvingApprovalId(targetId);
      try {
        if (isTauriRuntime()) {
          await api.resolveApproval(targetId, decision);
          emit("approval-resolved", { approval_id: targetId }).catch(() => {});
        }
        setApprovals((prev) => prev.filter((a) => a.approval_id !== targetId));
        if (decision === "deny") {
          flashOverridePose("idle", 1600);
          flashBubble("已拒绝该操作", 2600);
        } else {
          spawnPop("已批准 ✓");
          flashOverridePose("happy", 1800);
          flashBubble(
            decision === "approve_session"
              ? "本会话已授权，继续协作 ✨"
              : "已批准执行 ✓",
            2800
          );
        }
      } catch (err) {
        flashBubble(`审批处理失败：${String(err)}`, 3600);
      } finally {
        setResolvingApprovalId(null);
      }
    },
    [
      currentApproval,
      flashBubble,
      flashOverridePose,
      resolvingApprovalId,
      spawnPop,
    ]
  );

  // Freefall 30s safety confirmation countdown for computer_use approvals (auto-cancels safely on 0)
  useEffect(() => {
    if (!currentApproval || currentApproval.tool_name !== "computer_use") {
      setApprovalCountdown(null);
      return;
    }
    setApprovalCountdown(30);
    const id = window.setInterval(() => {
      setApprovalCountdown((prev) => {
        if (prev === null) return null;
        if (prev <= 1) {
          window.clearInterval(id);
          void handleResolveApproval("deny");
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [currentApproval?.approval_id, currentApproval?.tool_name, handleResolveApproval]);

  // Shared sender supporting both Companion Chat & Freefall "Talk, It Clicks" Screen Control
  const sendMiniPrompt = useCallback(
    async (
      rawText: string,
      imagesToSend: { media_type: string; data_base64: string; name: string }[] = [],
      forceScreenControl?: boolean
    ) => {
      const prompt = sanitizeInputText(rawText).trim();
      if ((!prompt && imagesToSend.length === 0) || sendingAsk) return;
      const isScreenCmd = forceScreenControl ?? screenControlModeRef.current;
      stopCompanionSpeech();
      setSendingAsk(true);
      setCuSafetyBanner(null);
      lastActivityRef.current = Date.now();
      setIsSleepingIdle(false);
      setMiniChatInput("");
      setMiniPendingImages([]);
      setPanelOpen(false);
      setMotionPickerOpen(false);
      setMiniChatOpen(true);
      miniUserScrolledUpRef.current = false;

      const modeLabel =
        cuModeRef.current === "dry_run"
          ? "预演 Dry-run"
          : cuModeRef.current === "drive"
            ? "接管 Drive"
            : "后台 Background";
      const targetSuffix = cuTargetAppRef.current
        ? ` · 目标应用「${cuTargetAppRef.current}」`
        : "";
      const wirePrompt = isScreenCmd
        ? `[Freefall 语音屏控 · ${modeLabel}${targetSuffix}] 请立即调用 computer_use 工具在 macOS 屏幕上执行以下操作（以视觉截屏为主：先 list_windows → screenshot 看图上带坐标标尺的画面，小图标用 inspect_region 放大读精准坐标，直接点击/输入并看回传图上的红十字 ⊕ 校准落点；不要对 QQ音乐/如流/微信/Chrome 等应用依赖 AX Tree）：${prompt}`
        : prompt;

      const userTurnId = `local-user-${Date.now()}`;
      const streamPlaceholderId = `local-stream-${Date.now() + 1}`;
      const displayPrompt = isScreenCmd
        ? `⚡ [${modeLabel}${targetSuffix}] ${prompt}`
        : imagesToSend.length > 0
          ? `${prompt}${prompt ? "\n" : ""}[已附带 ${imagesToSend.length} 张图片]`
          : prompt;
      setMiniTurns((prev) => [
        ...prev.slice(-14),
        { id: userTurnId, role: "user", text: displayPrompt },
        { id: streamPlaceholderId, role: "assistant", text: "", streaming: true },
      ]);
      setMiniStreaming(true);

      try {
        if (isTauriRuntime()) {
          if (isScreenCmd) {
            await api.computerUseEmergencyStop(false).catch(() => {});
            api
              .setCursorOverlayState({
                overlayState: "thinking",
                label: `规划中 · ${prompt.slice(0, 14)}`,
                mode: cuModeRef.current,
                visible: true,
              })
              .catch(() => {});
          }
          const returnedSessionId = await api.petQuickAsk(
            wirePrompt,
            activePersonalSessionIdRef.current ?? pet.personal_session_id,
            imagesToSend.map(({ media_type, data_base64 }) => ({
              media_type,
              data_base64,
            }))
          );
          if (returnedSessionId) {
            activePersonalSessionIdRef.current = returnedSessionId;
          }
        } else {
          window.setTimeout(() => {
            setMiniStreaming(false);
            setMiniTurns((prev) =>
              prev.map((t) =>
                t.id === streamPlaceholderId
                  ? {
                      ...t,
                      streaming: false,
                      text: "（本地预览）我收到啦！在桌面端我会通过专属持久记忆会话持续陪你多轮聊天 ✨",
                    }
                  : t
              )
            );
          }, 480);
        }
        flashOverridePose(isScreenCmd ? "automating" : "thinking", 2600);
      } catch (err) {
        setMiniStreaming(false);
        setMiniTurns((prev) =>
          prev.map((t) =>
            t.id === streamPlaceholderId
              ? { ...t, streaming: false, error: String(err) }
              : t
          )
        );
      } finally {
        setSendingAsk(false);
        window.setTimeout(() => chatInputRef.current?.focus(), 30);
      }
    },
    [flashOverridePose, pet.personal_session_id, sendingAsk]
  );

  dispatchFreefallTextRef.current = (spoken: string) => {
    void sendMiniPrompt(spoken, [], true);
  };

  // Persistent Multi-Turn Personal-Agent Mini-Chat Submit (sticky input NEVER vanishes!)
  const handleMiniChatSubmit = useCallback(
    async (e: FormEvent) => {
      e.preventDefault();
      await sendMiniPrompt(miniChatInput, miniPendingImages);
    },
    [miniChatInput, miniPendingImages, sendMiniPrompt]
  );

  const handleHidePetWindow = useCallback(() => {
    setPanelOpen(false);
    setMotionPickerOpen(false);
    setMiniChatOpen(false);
    if (isTauriRuntime()) {
      api.togglePetWindow(false).catch(() => {});
    }
  }, []);

  const stage = petEvolutionStage(pet.level);
  const xpProg = computePetXpProgress(pet.xp, pet.level);
  const bond = petBondTier(pet.affection);
  const emotionMeta = PET_EMOTIONS[pet.emotion ?? "happy"] ?? PET_EMOTIONS.happy;
  const personalityMeta =
    PET_PERSONALITIES.find((p) => p.id === pet.personality) ??
    PET_PERSONALITIES[0];
  const personalityTag =
    pet.personality === "custom" ? "自定义人设" : personalityMeta.label;

  const showActions = hovered || miniChatOpen || panelOpen || motionPickerOpen;
  showActionsRef.current = showActions;
  const hasTallOverlay = Boolean(
    currentApproval || panelOpen || miniChatOpen || motionPickerOpen
  );

  const ambientBubble =
    !bubble && !currentApproval && !panelOpen && !miniChatOpen && !motionPickerOpen
      ? effectivePose === "sleeping"
        ? getPersonalityBubble(pet.personality, "sleeping")
        : effectivePose === "hungry"
        ? getPersonalityBubble(pet.personality, "hungry")
        : null
      : null;

  const hasLiveToolPill = Boolean(
    activeLiveToolLabel &&
      !currentApproval &&
      !panelOpen &&
      !miniChatOpen &&
      !motionPickerOpen
  );

  const displayBubble = bubble ?? ambientBubble;
  const hasVisibleBubble = Boolean(
    displayBubble &&
      !currentApproval &&
      !panelOpen &&
      !miniChatOpen &&
      !motionPickerOpen &&
      !hasLiveToolPill
  );

  uiOverlayOpenRef.current = Boolean(
    currentApproval || panelOpen || miniChatOpen || motionPickerOpen
  );
  hasActiveBubbleRef.current = Boolean(bubble);
  hasLiveToolRef.current = Boolean(activeLiveToolLabel);

  const handleAutonomousAction = useCallback(
    (act: ThreeAvatarAction) => {
      const meta = THREE_AVATAR_ACTIONS.find((a) => a.id === act);
      if (meta) {
        spawnPop(`${meta.emoji} ${meta.label}`);
      }
      // When collapsed & quiet, occasionally accompany random actions with a short playful micro-line
      if (
        !uiOverlayOpenRef.current &&
        !hasActiveBubbleRef.current &&
        !hasLiveToolRef.current &&
        Math.random() < 0.58
      ) {
        flashBubble(getAutonomousActionLine(act, personalityRef.current), 4400);
      }
    },
    [flashBubble, spawnPop]
  );

  // Report exact pixel-tight interactive DOM rects to Rust so all surrounding transparent
  // regions of the floating pet window pass mouse clicks straight through to apps underneath!
  const syncPetHitRegions = useCallback(() => {
    if (!isTauriRuntime()) return;
    const rects: { x: number; y: number; w: number; h: number }[] = [];

    const overlayStack = overlayStackRef.current;
    if (overlayStack) {
      for (const child of Array.from(overlayStack.children)) {
        const r = child.getBoundingClientRect();
        if (r.width > 2 && r.height > 2) {
          rects.push({
            x: Math.max(0, r.left - 3),
            y: Math.max(0, r.top - 3),
            w: r.width + 6,
            h: r.height + 6,
          });
        }
      }
    }

    const mascot = mascotAnchorRef.current;
    if (mascot) {
      const r = mascot.getBoundingClientRect();
      if (r.width > 4 && r.height > 4) {
        // Inset horizontally so transparent canvas margins beside the standing figure stay click-through
        const insetX = Math.min(18, Math.round(r.width * 0.14));
        rects.push({
          x: r.left + insetX,
          y: r.top + 2,
          w: Math.max(48, r.width - insetX * 2),
          h: Math.max(48, r.height - 2),
        });
      }
    }

    if (showActionsRef.current && actionPillRef.current) {
      const r = actionPillRef.current.getBoundingClientRect();
      if (r.width > 4 && r.height > 4) {
        // Bridge 10px upward to mascot bottom so cursor glides smoothly onto the quick-action pill
        rects.push({
          x: Math.max(0, r.left - 4),
          y: Math.max(0, r.top - 10),
          w: r.width + 8,
          h: r.height + 14,
        });
      }
    }

    api.setPetHitRegions(rects, draggingLockRef.current).catch(() => {});
  }, []);
  syncHitRegionsRef.current = syncPetHitRegions;

  // Clear hover state cleanly when Rust switches the window into click-through mode
  useEffect(() => {
    if (!isTauriRuntime()) return;
    const unlisten = listen<boolean>("pet-cursor-passthrough", (ev) => {
      if (ev.payload === true) {
        handleWindowMouseLeave();
      }
    });
    return () => {
      unlisten.then((u) => u());
    };
  }, [handleWindowMouseLeave]);

  // Auto-sync floating pet window size anchored at bottom-center (zero clipping for bubbles & drawers!)
  useEffect(() => {
    if (!isTauriRuntime()) return;
    const mode: "compact" | "bubble" | "popover" | "chat" | "expanded" =
      miniChatOpen && miniChatExpanded
        ? "expanded"
        : miniChatOpen
        ? "chat"
        : panelOpen || motionPickerOpen || Boolean(currentApproval)
        ? "popover"
        : hasVisibleBubble || hasLiveToolPill
        ? "bubble"
        : "compact";
    api
      .setPetWindowMode(mode)
      .then(() => {
        requestAnimationFrame(() => {
          syncPetHitRegions();
          window.setTimeout(syncPetHitRegions, 60);
        });
      })
      .catch(() => {});
  }, [
    miniChatOpen,
    miniChatExpanded,
    panelOpen,
    motionPickerOpen,
    currentApproval,
    hasVisibleBubble,
    hasLiveToolPill,
    syncPetHitRegions,
  ]);

  // Keep transparent click-through hit regions synced on layout/hover/bubble changes & resizes
  useEffect(() => {
    if (!isTauriRuntime()) return;
    const raf = requestAnimationFrame(syncPetHitRegions);
    const onResize = () => requestAnimationFrame(syncPetHitRegions);
    window.addEventListener("resize", onResize);
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined" && overlayStackRef.current) {
      ro = new ResizeObserver(() => requestAnimationFrame(syncPetHitRegions));
      ro.observe(overlayStackRef.current);
    }
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", onResize);
      ro?.disconnect();
    };
  }, [
    showActions,
    hasTallOverlay,
    hasVisibleBubble,
    hasLiveToolPill,
    displayBubble,
    activeLiveToolLabel,
    miniChatOpen,
    miniChatExpanded,
    panelOpen,
    motionPickerOpen,
    currentApproval,
    syncPetHitRegions,
  ]);

  return (
    <div
      className="h-screen w-screen flex flex-col justify-end items-center p-2 bg-transparent select-none overflow-hidden"
      onMouseMove={handleWindowMouseMove}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={handleWindowMouseLeave}
    >
      {/* TOP OVERLAY STACK — uses flex-1 min-h-0 whenever a drawer OR speech bubble is visible so NOTHING ever clips! */}
      <div
        ref={overlayStackRef}
        className={`w-full flex flex-col items-center justify-end min-h-0 ${
          hasTallOverlay
            ? "flex-1 overflow-hidden mb-1.5"
            : hasVisibleBubble || hasLiveToolPill
            ? "flex-1 overflow-visible mb-2"
            : "mb-1"
        }`}
      >
        {/* 1. STANDALONE CO-WORK PERMISSION APPROVAL CARD (only when mini-chat is closed) */}
        {currentApproval && !miniChatOpen && (
          <div className="w-full max-w-[330px] rounded-2xl bg-[#FFFDFA]/96 dark:bg-[#232220]/96 backdrop-blur-xl border border-amber-500/45 shadow-[0_12px_32px_rgba(24,20,16,0.22)] p-3 text-[var(--text-primary)]">
            <div className="flex items-center justify-between gap-2 mb-1.5">
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="w-5 h-5 rounded-full bg-amber-500/18 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
                  <ShieldAlert className="w-3.5 h-3.5" />
                </span>
                <span className="text-xs font-semibold truncate">
                  需要权限确认
                </span>
              </div>
              {approvals.length > 1 && (
                <span className="px-1.5 py-0.5 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[10px] font-medium shrink-0">
                  +{approvals.length - 1}
                </span>
              )}
            </div>

            <div className="text-[11px] font-code text-[#D97757] truncate mb-1">
              {currentApproval.tool_name}
            </div>
            <div className="text-[11.5px] leading-relaxed text-[var(--text-secondary)] max-h-[140px] overflow-y-auto mb-2.5">
              {currentApproval.summary || currentApproval.details}
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={resolvingApprovalId === currentApproval.approval_id}
                onClick={() => void handleResolveApproval("approve_session")}
                className="flex-1 inline-flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#D97757] hover:bg-[#C56546] text-white text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-50"
                title="批准当前操作并在本次会话中不再重复询问"
              >
                <ShieldCheck className="w-3.5 h-3.5" />
                <span>批准（本会话免审）</span>
              </button>
              <button
                type="button"
                disabled={resolvingApprovalId === currentApproval.approval_id}
                onClick={() => void handleResolveApproval("approve_once")}
                className="px-2.5 py-1.5 rounded-lg bg-[var(--bg-subtle)] hover:bg-[var(--bg-hover)] text-[var(--text-primary)] border border-[var(--border-subtle)] text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-50"
              >
                仅这次
              </button>
              <button
                type="button"
                disabled={resolvingApprovalId === currentApproval.approval_id}
                onClick={() => void handleResolveApproval("deny")}
                className="px-2.5 py-1.5 rounded-lg bg-red-500/10 hover:bg-red-500/18 text-red-600 dark:text-red-400 text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-50"
              >
                拒绝
              </button>
            </div>
          </div>
        )}

        {/* 2. PERSISTENT MULTI-TURN COMPANION MINI-CHAT DRAWER (stays open during approvals + renders full GFM Markdown!) */}
        {miniChatOpen && (
          <div className="w-full flex-1 min-h-0 flex flex-col overflow-hidden rounded-2xl bg-[#FFFDFA]/96 dark:bg-[#22211F]/96 backdrop-blur-xl border border-[#D97757]/35 shadow-[0_14px_34px_rgba(24,20,16,0.22)] text-[var(--text-primary)]">
            {/* Sticky Header */}
            <div className="shrink-0 px-3 py-2 border-b border-[var(--border-subtle)]/80 flex items-center justify-between gap-2 bg-[var(--bg-sidebar)]/70">
              <div className="flex items-center gap-1.5 min-w-0">
                {miniStreaming ? (
                  <Loader2 className="w-3.5 h-3.5 text-[#D97757] animate-spin shrink-0" />
                ) : (
                  <Sparkles className="w-3.5 h-3.5 text-[#D97757] shrink-0" />
                )}
                <span className="text-[11.5px] font-semibold truncate">
                  {pet.name}
                </span>
                <span
                  className={`inline-flex items-center gap-0.5 px-1.5 py-0.2 rounded-full border text-[9.5px] font-medium shrink-0 ${emotionMeta.pillClass}`}
                >
                  <span>{emotionMeta.glyph}</span>
                  <span>{miniStreaming ? "思考中" : emotionMeta.label}</span>
                </span>
                <span className="hidden sm:inline-block px-1.5 py-0.2 rounded-full bg-[var(--bg-subtle)] text-[var(--text-secondary)] text-[9.5px] truncate max-w-[72px]">
                  {personalityTag}
                </span>
              </div>

              <div className="flex items-center gap-0.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setScreenControlMode((v) => !v)}
                  className={`inline-flex items-center gap-0.5 px-1.5 py-1 rounded-lg text-[10px] font-medium cursor-pointer transition-colors ${
                    screenControlMode
                      ? "bg-amber-500/20 text-amber-700 dark:text-amber-300 ring-1 ring-amber-500/40"
                      : "hover:bg-[var(--bg-hover)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  }`}
                  title="切换 Freefall 语音屏控模式（⌃Space 开口即点）"
                >
                  <Zap className="w-3 h-3" />
                  <span>{screenControlMode ? "屏控中" : "屏控"}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setMiniChatExpanded((v) => !v)}
                  className="p-1 rounded-lg hover:bg-[var(--bg-hover)] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer transition-colors"
                  title={miniChatExpanded ? "还原窗口尺寸" : "放大聊天视窗"}
                >
                  {miniChatExpanded ? (
                    <Minimize2 className="w-3.5 h-3.5" />
                  ) : (
                    <Maximize2 className="w-3.5 h-3.5" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => void handleOpenPersonalSession()}
                  className="inline-flex items-center gap-1 px-1.5 py-1 rounded-lg bg-[#D97757]/12 hover:bg-[#D97757]/22 text-[#D97757] text-[10px] font-medium cursor-pointer transition-colors"
                  title="在主窗口展开完整私人伴侣工作台"
                >
                  <ExternalLink className="w-3 h-3" />
                  <span>主窗展开</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMiniChatOpen(false);
                    setMiniChatExpanded(false);
                  }}
                  className="p-1 rounded-lg hover:bg-[var(--bg-hover)] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer transition-colors"
                  title="收起对话"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {/* Freefall Voice + Screen Control Strip (3 modes + target app + telemetry + Escx2 stop) */}
            {screenControlMode && (
              <div className="shrink-0 px-2.5 py-1.5 border-b border-[var(--border-subtle)]/70 bg-amber-500/[0.06] space-y-1.5">
                <div className="flex items-center justify-between gap-1.5">
                  <div className="inline-flex items-center rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)] p-0.5 text-[10px]">
                    {(
                      [
                        { id: "dry_run" as ComputerUseMode, label: "预演" },
                        { id: "background" as ComputerUseMode, label: "后台" },
                        { id: "drive" as ComputerUseMode, label: "接管" },
                      ] as const
                    ).map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => {
                          if (m.id === "drive" && !cuAllowDrive) {
                            void persistFreefallConfig({
                              execution_mode: "drive",
                              allow_drive_mode: true,
                            });
                          } else {
                            void persistFreefallConfig({ execution_mode: m.id });
                          }
                        }}
                        className={`px-1.5 py-0.5 rounded-md font-medium cursor-pointer transition-colors ${
                          cuMode === m.id
                            ? m.id === "dry_run"
                              ? "bg-amber-500 text-white"
                              : m.id === "drive"
                                ? "bg-[#D97757] text-white"
                                : "bg-sky-600 text-white"
                            : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>
                  <select
                    value={cuTargetApp}
                    onChange={(e) =>
                      void persistFreefallConfig({
                        target_app: e.target.value || null,
                      })
                    }
                    className="flex-1 min-w-0 max-w-[110px] px-1.5 py-0.5 rounded-md bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[10px] text-[var(--text-primary)] focus:outline-none truncate"
                    title="锁定目标应用（后台模式仅操作该应用）"
                  >
                    <option value="">自动目标</option>
                    {Array.from(
                      new Set(
                        cuWindows
                          .map((w) => w.app_name)
                          .filter((n) => n && n !== "Orrery")
                      )
                    )
                      .slice(0, 14)
                      .map((name) => (
                        <option key={name} value={name}>
                          {name}
                        </option>
                      ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => {
                      if (isTauriRuntime()) {
                        api.computerUseEmergencyStop(true).catch(() => {});
                        setMiniStreaming(false);
                        setCuSafetyBanner({
                          decision: "kill_all",
                          reason: "已手动触发屏控急停",
                          mode: cuMode,
                        });
                      }
                    }}
                    className="px-1.5 py-0.5 rounded-md bg-red-500/12 hover:bg-red-500/22 text-red-600 dark:text-red-400 text-[10px] font-medium cursor-pointer shrink-0"
                    title="紧急停止一切桌面操控（也可随时连按两次 Esc）"
                  >
                    急停
                  </button>
                </div>
                <div className="flex items-center justify-between gap-1 text-[9.5px] text-[var(--text-muted)]">
                  <span>⌃Space / 🎤 说完即点 · 连按 Esc×2 急停</span>
                  {cuTelemetry && (
                    <span className="font-code text-[#D97757] truncate max-w-[115px]">
                      {cuTelemetry.via} · {cuTelemetry.total_ms}ms
                    </span>
                  )}
                </div>
                {cuDoctor && (!cuDoctor.accessibility || !cuDoctor.screen_recording) && (
                  <div className="flex flex-col gap-1 px-2 py-1.5 rounded-lg bg-amber-500/12 border border-amber-500/30 text-[10px] text-amber-800 dark:text-amber-200">
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <span className="truncate">
                        需要授权：
                        {!cuDoctor.accessibility && "辅助功能"}
                        {!cuDoctor.accessibility && !cuDoctor.screen_recording && "、"}
                        {!cuDoctor.screen_recording && "屏幕录制"}
                      </span>
                      <div className="inline-flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          disabled={cuRequestingPerm}
                          onClick={() => {
                            if (!isTauriRuntime()) return;
                            setCuRequestingPerm(true);
                            api
                              .computerUseRequestPermissions(false)
                              .then((doc) => {
                                setCuDoctor(doc);
                                if (doc.accessibility && doc.screen_recording) {
                                  setCuPermNotice(null);
                                  stopPermPolling();
                                } else {
                                  const resetHint =
                                    doc.reset_services && doc.reset_services.length > 0
                                      ? "已自动清理旧签名缓存并打开系统设置，勾选 Orrery 即可生效。"
                                      : "已触发授权并打开系统设置，勾选 Orrery 后将自动刷新。";
                                  setCuPermNotice(resetHint);
                                  startPermPolling();
                                }
                              })
                              .catch(() => {})
                              .finally(() => setCuRequestingPerm(false));
                          }}
                          className="px-1.5 py-0.5 rounded bg-amber-500 text-white hover:bg-amber-600 font-medium cursor-pointer disabled:opacity-50"
                        >
                          {cuRequestingPerm ? "申请中…" : "一键申请"}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            if (!isTauriRuntime()) return;
                            const pane = !cuDoctor.accessibility
                              ? "accessibility"
                              : "screen_recording";
                            api.openMacosPrivacyPane(pane).catch(() => {});
                            startPermPolling();
                          }}
                          className="px-1.5 py-0.5 rounded bg-amber-500/20 hover:bg-amber-500/30 font-medium cursor-pointer"
                        >
                          去设置
                        </button>
                        <button
                          type="button"
                          onClick={() => void refreshFreefallState(true)}
                          className="px-1 py-0.5 rounded hover:bg-amber-500/20 cursor-pointer"
                          title="实时探测当前权限状态"
                        >
                          刷新
                        </button>
                        {!cuDoctor.screen_recording && (
                          <button
                            type="button"
                            onClick={() => {
                              if (!isTauriRuntime()) return;
                              api.computerUseRelaunchApp().catch(() => {});
                            }}
                            className="px-1.5 py-0.5 rounded bg-emerald-600 text-white hover:bg-emerald-700 font-medium cursor-pointer"
                            title="macOS 勾选屏幕录制后必须重启 Orrery 进程才会刷新生效"
                          >
                            重启生效
                          </button>
                        )}
                      </div>
                    </div>
                    {cuPermNotice && (
                      <div className="text-[9.5px] leading-snug text-amber-900/90 dark:text-amber-100/90">
                        {cuPermNotice}
                      </div>
                    )}
                    {!cuPermNotice && cuDoctor.adhoc_signed && (
                      <div className="text-[9.5px] leading-snug opacity-85">
                        临时签名构建：若列表已有勾选仍拦截，请点「一键申请」清理旧记录后再勾选（勿仅关开开关）。
                      </div>
                    )}
                  </div>
                )}
                {cuSafetyBanner && (
                  <div className="flex items-center justify-between gap-1.5 px-2 py-1 rounded-lg bg-red-500/12 border border-red-500/30 text-[10px] text-red-700 dark:text-red-300">
                    <span className="truncate">{cuSafetyBanner.reason}</span>
                    <button
                      type="button"
                      onClick={() => {
                        setCuSafetyBanner(null);
                        if (isTauriRuntime()) {
                          api.computerUseEmergencyStop(false).catch(() => {});
                        }
                      }}
                      className="px-1.5 py-0.2 rounded bg-red-500/20 hover:bg-red-500/30 font-medium cursor-pointer shrink-0"
                    >
                      恢复
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Scrollable Multi-Turn History */}
            <div
              ref={miniChatScrollRef}
              onScroll={() => {
                const el = miniChatScrollRef.current;
                if (!el) return;
                const curTop = el.scrollTop;
                const prevTop = miniPrevScrollTopRef.current;
                miniPrevScrollTopRef.current = curTop;
                const dist = el.scrollHeight - curTop - el.clientHeight;
                if (curTop < prevTop - 2) {
                  miniUserScrolledUpRef.current = true;
                } else if (dist <= 24) {
                  miniUserScrolledUpRef.current = false;
                }
              }}
              className="flex-1 min-h-0 overflow-y-auto px-3 py-2.5 space-y-2 select-text"
            >
              {miniChatLoading && miniTurns.length === 0 ? (
                <div className="h-full flex items-center justify-center gap-1.5 text-[11px] text-[var(--text-muted)]">
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-[#D97757]" />
                  <span>同步持久伴侣对话…</span>
                </div>
              ) : miniTurns.length === 0 ? (
                <div className="h-full flex flex-col items-center justify-center text-center px-3 py-4 space-y-1.5">
                  <span className="text-[11.5px] font-medium text-[var(--text-primary)]">
                    {pet.last_interaction_line?.trim() ||
                      getPersonalityBubble(pet.personality, "idle")}
                  </span>
                  <span className="text-[10.5px] text-[var(--text-muted)]">
                    随时直接输入聊天，所有记录持久记忆并与主窗口同步 ✨
                  </span>
                </div>
              ) : (
                miniTurns
                  .filter(
                    (turn) =>
                      turn.role === "user" ||
                      Boolean(turn.text.trim()) ||
                      Boolean(turn.error) ||
                      Boolean(turn.streaming) ||
                      Boolean(turn.tools && turn.tools.length > 0)
                  )
                  .map((turn) => {
                  const hasRunningTool = Boolean(
                    turn.tools?.some(
                      (step) =>
                        step.status === "preparing" || step.status === "running"
                    )
                  );
                  return turn.role === "user" ? (
                    <div key={turn.id} className="flex justify-end">
                      <div className="max-w-[84%] px-2.5 py-1.5 rounded-2xl rounded-br-md bg-[#D97757] text-white text-[11.5px] leading-relaxed whitespace-pre-wrap break-words shadow-2xs">
                        {turn.text}
                      </div>
                    </div>
                  ) : (
                    <div key={turn.id} className="flex justify-start">
                      <div className="max-w-[94%] min-w-0 px-2.5 py-1.5 rounded-2xl rounded-bl-md bg-[var(--bg-card)] border border-[var(--border-subtle)]/90 text-[var(--text-primary)] text-[11.5px] leading-relaxed break-words">
                        {turn.tools && turn.tools.length > 0 && (
                          <MiniToolTimeline
                            tools={turn.tools}
                            streaming={turn.streaming}
                          />
                        )}
                        {turn.error ? (
                          <span className="text-red-500">
                            发送出错：{turn.error}
                          </span>
                        ) : turn.text ? (
                          <div
                            style={
                              {
                                "--chat-font-size": "11.5px",
                              } as CSSProperties
                            }
                            className="pet-mini-markdown min-w-0 max-w-full overflow-x-auto"
                          >
                            <MarkdownView
                              content={turn.text}
                              isStreaming={Boolean(turn.streaming)}
                            />
                            {turn.streaming && !hasRunningTool && (
                              <div className="mt-1 inline-flex items-center gap-1 text-[10px] text-[var(--text-muted)]">
                                <Loader2 className="w-2.5 h-2.5 animate-spin text-[#D97757] shrink-0" />
                                <span className="truncate">
                                  {turn.statusText ||
                                    turn.harnessSummary ||
                                    "正在继续思考…"}
                                </span>
                              </div>
                            )}
                            {!turn.streaming && (
                              <div className="flex justify-end mt-1">
                                <button
                                  type="button"
                                  onClick={() => {
                                    if (speakingId === turn.id) {
                                      stopCompanionSpeech();
                                    } else {
                                      void speakCompanionText({
                                        text: turn.text,
                                        speakingId: turn.id,
                                        emotion: pet.emotion,
                                        voiceConfig: pet.care?.voice,
                                      }).catch(() => {});
                                    }
                                  }}
                                  className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md text-[9.5px] cursor-pointer transition-colors ${
                                    speakingId === turn.id
                                      ? "bg-rose-500/15 text-rose-600 dark:text-rose-300 font-semibold"
                                      : "text-[var(--text-muted)] hover:text-[#D97757] hover:bg-[var(--bg-hover)]"
                                  }`}
                                  title={
                                    speakingId === turn.id
                                      ? "点击立即停止朗读"
                                      : "语音朗读（支持 3D 口型同步）"
                                  }
                                >
                                  {speakingId === turn.id ? (
                                    <>
                                      <Square className="w-2.5 h-2.5 fill-current" />
                                      <span>停止</span>
                                    </>
                                  ) : (
                                    <>
                                      <Volume2 className="w-2.5 h-2.5" />
                                      <span>朗读</span>
                                    </>
                                  )}
                                </button>
                              </div>
                            )}
                          </div>
                        ) : turn.streaming && !hasRunningTool ? (
                          <span className="text-[var(--text-muted)] inline-flex items-center gap-1 text-[11px]">
                            <Loader2 className="w-3 h-3 animate-spin text-[#D97757] shrink-0" />
                            <span className="truncate">
                              {turn.statusText ||
                                turn.harnessSummary ||
                                getPersonalityBubble(pet.personality, "thinking")}
                            </span>
                          </span>
                        ) : null}
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {/* Inline Permission Approval Card inside open Mini-Chat (never closes chat!) */}
            {currentApproval && (
              <div className="shrink-0 mx-2 mb-1.5 rounded-xl bg-[#FFF9F2] dark:bg-[#2A241E] border border-amber-500/45 shadow-xs p-2.5 text-[var(--text-primary)]">
                <div className="flex items-center justify-between gap-2 mb-1">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="w-4 h-4 rounded-full bg-amber-500/18 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
                      <ShieldAlert className="w-3 h-3" />
                    </span>
                    <span className="text-[11px] font-semibold truncate">
                      {currentApproval.tool_name === "computer_use"
                        ? "屏控安全确认"
                        : "需要权限确认"}
                    </span>
                    <span className="text-[10px] font-code text-[#D97757] truncate">
                      {currentApproval.tool_name}
                    </span>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    {approvalCountdown !== null && (
                      <span className="px-1.5 py-0.2 rounded-full bg-amber-500/20 text-amber-700 dark:text-amber-300 text-[9.5px] font-code font-semibold">
                        {approvalCountdown}s
                      </span>
                    )}
                    {approvals.length > 1 && (
                      <span className="px-1.5 py-0.2 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[9.5px] font-medium">
                        +{approvals.length - 1}
                      </span>
                    )}
                  </div>
                </div>
                <div className="text-[10.5px] leading-snug text-[var(--text-secondary)] max-h-[68px] overflow-y-auto mb-2 break-words">
                  {currentApproval.summary || currentApproval.details}
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={resolvingApprovalId === currentApproval.approval_id}
                    onClick={() => void handleResolveApproval("approve_session")}
                    className="flex-1 inline-flex items-center justify-center gap-1 px-2 py-1 rounded-lg bg-[#D97757] hover:bg-[#C56546] text-white text-[10.5px] font-medium transition-colors cursor-pointer disabled:opacity-50"
                    title="批准当前操作并在本次会话不再重复弹出"
                  >
                    <ShieldCheck className="w-3 h-3" />
                    <span>批准（本会话免审）</span>
                  </button>
                  <button
                    type="button"
                    disabled={resolvingApprovalId === currentApproval.approval_id}
                    onClick={() => void handleResolveApproval("approve_once")}
                    className="px-2 py-1 rounded-lg bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] text-[var(--text-primary)] border border-[var(--border-subtle)] text-[10.5px] font-medium transition-colors cursor-pointer disabled:opacity-50"
                  >
                    仅这次
                  </button>
                  <button
                    type="button"
                    disabled={resolvingApprovalId === currentApproval.approval_id}
                    onClick={() => void handleResolveApproval("deny")}
                    className="px-2 py-1 rounded-lg bg-red-500/10 hover:bg-red-500/18 text-red-600 dark:text-red-400 text-[10.5px] font-medium transition-colors cursor-pointer disabled:opacity-50"
                  >
                    拒绝
                  </button>
                </div>
              </div>
            )}

            {/* Pending pasted image preview strip for floating companion mini-chat */}
            {miniPendingImages.length > 0 && (
              <div className="shrink-0 px-2 pt-1.5 flex items-center gap-1.5 flex-wrap border-t border-[var(--border-subtle)]/60 bg-[var(--bg-sidebar)]/50">
                {miniPendingImages.map((img, idx) => (
                  <div
                    key={`${img.name}-${idx}`}
                    className="relative group w-11 h-11 rounded-lg overflow-hidden border border-[var(--border-subtle)] bg-[var(--bg-card)] shrink-0"
                  >
                    <img
                      src={`data:${img.media_type};base64,${img.data_base64}`}
                      alt={img.name}
                      className="w-full h-full object-cover"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setMiniPendingImages((prev) =>
                          prev.filter((_, i) => i !== idx)
                        )
                      }
                      className="absolute top-0.5 right-0.5 w-4 h-4 rounded-full bg-black/65 text-white flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer"
                      title="移除图片"
                    >
                      <X className="w-2.5 h-2.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            {/* Live Voice Recording / Transcribing / Actionable Error Strip (NEVER silent!) */}
            {(voiceRecording || voiceTranscribing || voiceNotice) && (
              <div
                className={`shrink-0 mx-2 mb-1.5 px-2.5 py-1.5 rounded-xl border text-[10.5px] flex items-center justify-between gap-2 ${
                  voiceRecording
                    ? "bg-rose-500/10 border-rose-500/35 text-rose-700 dark:text-rose-300"
                    : voiceTranscribing
                      ? "bg-amber-500/10 border-amber-500/35 text-amber-700 dark:text-amber-300"
                      : "bg-red-500/10 border-red-500/35 text-red-700 dark:text-red-300"
                }`}
              >
                <span className="truncate">
                  {voiceRecording
                    ? "● 正在录音… 说完再点一次 🎤 停止并识别"
                    : voiceTranscribing
                      ? "正在将语音转为文字…"
                      : voiceNotice?.text}
                </span>
                <div className="flex items-center gap-1 shrink-0">
                  {voiceNotice?.pane && isTauriRuntime() && (
                    <button
                      type="button"
                      onClick={() =>
                        api.openMacosPrivacyPane(voiceNotice.pane!).catch(() => {})
                      }
                      className="px-1.5 py-0.5 rounded bg-red-500/20 hover:bg-red-500/30 font-medium cursor-pointer"
                    >
                      去开启
                    </button>
                  )}
                  {!voiceRecording && !voiceTranscribing && voiceNotice && (
                    <button
                      type="button"
                      onClick={() => setVoiceNotice(null)}
                      className="p-0.5 rounded hover:bg-black/10 cursor-pointer"
                      title="关闭提示"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Always-Visible Sticky Bottom Input Bar (NO "继续追问" button!) */}
            <form
              onSubmit={handleMiniChatSubmit}
              className="shrink-0 p-2 border-t border-[var(--border-subtle)]/80 bg-[var(--bg-sidebar)]/65 flex items-center gap-1.5"
            >
              <input
                ref={chatInputRef}
                type="text"
                value={miniChatInput}
                onChange={(e) => setMiniChatInput(sanitizeInputText(e.target.value))}
                onPaste={(e) => {
                  const dt = e.clipboardData;
                  const extracted: File[] = [];
                  if (dt?.files && dt.files.length > 0) {
                    for (const f of Array.from(dt.files)) extracted.push(f);
                  }
                  if (extracted.length === 0 && dt?.items) {
                    for (const item of Array.from(dt.items)) {
                      if (item.kind === "file") {
                        const f = item.getAsFile();
                        if (f) extracted.push(f);
                      }
                    }
                  }
                  const imgs = extracted.filter((f) =>
                    f.type.startsWith("image/")
                  );
                  if (imgs.length > 0) {
                    if (!dt.getData("text/plain")) e.preventDefault();
                    attachMiniImageFiles(imgs);
                    return;
                  }
                  const plainText = dt?.getData("text/plain") ?? "";
                  if (!plainText && isTauriRuntime()) {
                    void api
                      .readClipboardImage()
                      .then((img) => {
                        if (!img) return;
                        setMiniPendingImages((prev) => [...prev, img]);
                      })
                      .catch(() => {});
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    setMiniChatOpen(false);
                    setMiniChatExpanded(false);
                  }
                }}
                placeholder={
                  screenControlMode
                    ? `说或输入要操控的事（${cuMode === "dry_run" ? "预演" : cuMode === "drive" ? "接管" : "后台"} · ⌃Space 开口即点）`
                    : `对 ${pet.name} 说点什么… (支持粘贴图片 · Enter 发送)`
                }
                className="flex-1 min-w-0 px-2.5 py-1.5 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] focus:border-[#D97757] text-[11.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none select-text transition-colors"
              />
              <button
                type="button"
                disabled={voiceTranscribing}
                onClick={() => void handleToggleFloatingMic()}
                className={`w-7 h-7 rounded-xl flex items-center justify-center shrink-0 transition-colors cursor-pointer ${
                  voiceRecording
                    ? "bg-rose-500 text-white animate-pulse"
                    : "border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[#D97757]"
                }`}
                title={voiceRecording ? "停止录音并识别" : "语音输入"}
              >
                {voiceTranscribing ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : voiceRecording ? (
                  <Square className="w-3 h-3 fill-current" />
                ) : (
                  <Mic className="w-3.5 h-3.5" />
                )}
              </button>
              <button
                type="submit"
                disabled={
                  (!miniChatInput.trim() && miniPendingImages.length === 0) ||
                  sendingAsk
                }
                className="w-7 h-7 rounded-xl bg-[#D97757] hover:bg-[#C56546] text-white flex items-center justify-center shrink-0 transition-colors cursor-pointer disabled:opacity-40"
                title="发送消息"
              >
                {sendingAsk ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Send className="w-3.5 h-3.5" />
                )}
              </button>
            </form>
          </div>
        )}

        {/* 3. SPACIOUS CARE / STATUS / QUICK-CUSTOMIZE POPOVER (flex-1 min-h-0, NEVER cramped!) */}
        {!currentApproval && !miniChatOpen && panelOpen && (
          <div className="w-full flex-1 min-h-0 flex flex-col overflow-hidden rounded-2xl bg-[#FFFDFA]/96 dark:bg-[#22211F]/96 backdrop-blur-xl border border-[var(--border-subtle)] shadow-[0_14px_36px_rgba(24,20,16,0.22)] text-[var(--text-primary)]">
            {/* Sticky Popover Header */}
            <div className="shrink-0 px-3 py-2 border-b border-[var(--border-subtle)]/80 flex items-start justify-between gap-2 bg-[var(--bg-sidebar)]/70">
              <div className="min-w-0">
                <div className="text-xs font-semibold truncate flex items-center gap-1.5">
                  <span className="truncate">{pet.name}</span>
                  <span className="px-1.5 py-0.2 rounded-full bg-[#D97757]/15 text-[#D97757] text-[10px] font-semibold shrink-0">
                    Lv.{pet.level}
                  </span>
                </div>
                <div className="flex items-center gap-1 mt-1 flex-wrap">
                  <span
                    className={`inline-flex items-center gap-0.5 px-1.5 py-0.2 rounded-full border text-[10px] font-medium ${emotionMeta.pillClass}`}
                  >
                    <span>{emotionMeta.glyph}</span>
                    <span>{emotionMeta.label}</span>
                  </span>
                  <span className="px-1.5 py-0.2 rounded-full bg-[var(--bg-subtle)] text-[var(--text-secondary)] text-[10px]">
                    {personalityTag}
                  </span>
                  <span className="text-[10px] text-[var(--text-muted)]">
                    {stage.title}
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setPanelOpen(false)}
                className="p-1 rounded-lg hover:bg-[var(--bg-hover)] text-[var(--text-muted)] cursor-pointer shrink-0"
                title="关闭面板"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>

            {/* Scrollable Body showing all stats, 8 interactions, species, personality, skin, accessories */}
            <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-2.5">
              {/* Affection Bond + XP + 3 Vitals */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-[10.5px]">
                  <span className="text-rose-600 dark:text-rose-400 font-medium">
                    羁绊 · {bond.tier} ({Math.round(pet.affection ?? 0)}/{bond.nextAt})
                  </span>
                  <span className="text-[var(--text-muted)] font-code tabular-nums">
                    {pet.xp} XP
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  <div className="h-1.5 rounded-full bg-[var(--bg-subtle)] overflow-hidden">
                    <div
                      className="h-full rounded-full bg-gradient-to-r from-rose-400 to-[#D97757] transition-all duration-300"
                      style={{ width: `${bond.pct}%` }}
                    />
                  </div>
                  <div className="h-1.5 rounded-full bg-[var(--bg-subtle)] overflow-hidden">
                    <div
                      className="h-full rounded-full bg-gradient-to-r from-[#E8B87D] to-[#D97757] transition-all duration-300"
                      style={{ width: `${xpProg.percent}%` }}
                    />
                  </div>
                </div>
                <div className="grid grid-cols-3 gap-1.5 text-[10px]">
                  {[
                    { label: "饱食", val: pet.hunger, bar: "bg-amber-500" },
                    { label: "心情", val: pet.mood, bar: "bg-[#D97757]" },
                    { label: "精力", val: pet.energy, bar: "bg-emerald-500" },
                  ].map((stat) => (
                    <div
                      key={stat.label}
                      className="rounded-lg bg-[var(--bg-card)] border border-[var(--border-subtle)]/70 px-2 py-1"
                    >
                      <div className="flex items-center justify-between mb-0.5">
                        <span className="text-[var(--text-muted)]">
                          {stat.label}
                        </span>
                        <span className="font-semibold tabular-nums">
                          {Math.round(stat.val)}
                        </span>
                      </div>
                      <div className="h-1 rounded-full bg-[var(--bg-subtle)] overflow-hidden">
                        <div
                          className={`h-full rounded-full ${stat.bar} transition-all duration-300`}
                          style={{
                            width: `${Math.max(0, Math.min(100, stat.val))}%`,
                          }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* All 8 Interaction Actions Grid */}
              <div className="space-y-1">
                <div className="text-[10px] font-medium text-[var(--text-muted)]">
                  互动动作（8 种）
                </div>
                <div className="grid grid-cols-4 gap-1.5">
                  {PET_INTERACTIONS.map((item) => (
                    <button
                      key={item.action}
                      type="button"
                      onClick={() => triggerCareAction(item.action)}
                      className="flex flex-col items-center justify-center gap-0.5 py-1.5 px-1 rounded-xl bg-[var(--bg-card)] hover:bg-[#D97757]/12 border border-[var(--border-subtle)]/80 hover:border-[#D97757]/35 transition-colors cursor-pointer"
                      title={`${item.label}（${item.hint}）`}
                    >
                      <span className="text-[13px] leading-none">
                        {item.glyph}
                      </span>
                      <span className="text-[10px] leading-tight text-[var(--text-primary)]">
                        {item.shortLabel}
                      </span>
                    </button>
                  ))}
                </div>
              </div>

              {/* Species Quick-Switcher */}
              <div className="space-y-1">
                <div className="text-[10px] font-medium text-[var(--text-muted)]">
                  基础形象（5 选 1）
                </div>
                <div className="grid grid-cols-5 gap-1">
                  {PET_SPECIES.map((sp) => (
                    <button
                      key={sp.id}
                      type="button"
                      onClick={() =>
                        void handleInteract(
                          {
                            action: "customize",
                            species: sp.id,
                            customAvatarId: "",
                          },
                          { pop: sp.label, pose: "happy" }
                        )
                      }
                      className={`px-1 py-1 rounded-lg text-[10px] border truncate transition-colors cursor-pointer ${
                        pet.species === sp.id
                          ? "bg-[#D97757]/16 border-[#D97757]/45 text-[#D97757] font-semibold"
                          : "bg-[var(--bg-card)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                      }`}
                    >
                      {sp.label.slice(0, 4)}
                    </button>
                  ))}
                </div>
                {/* AI Model Girls 3D Cast Quick Switcher */}
                <div className="space-y-1 pt-1">
                  <div className="text-[9.5px] font-medium text-[var(--text-muted)]">
                    AI 大模型娘 3D 天团（{AI_CHARACTER_3D_AVATARS.length} 款）
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {AI_CHARACTER_3D_AVATARS.map((charMeta) => {
                      const active = pet.custom_avatar_id === charMeta.id;
                      return (
                        <button
                          key={charMeta.id}
                          type="button"
                          onClick={() => {
                            trigger3DAction(
                              (charMeta.defaultAction as ThreeAvatarAction) ||
                                "wave"
                            );
                            void handleInteract(
                              {
                                action: "customize",
                                species: "anime_girl",
                                customAvatarId: charMeta.id,
                              },
                              { pop: `${charMeta.shortName} 登场 ✨`, pose: "happy" }
                            );
                          }}
                          className={`inline-flex items-center gap-1 max-w-full px-2 py-0.5 rounded-full text-[10px] border transition-colors cursor-pointer ${
                            active
                              ? "bg-[#D97757]/16 border-[#D97757]/45 text-[#D97757] font-semibold"
                              : "bg-[var(--bg-card)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                          }`}
                          title={`${charMeta.name} · ${charMeta.tagline}`}
                        >
                          <span
                            className="w-2 h-2 rounded-full shrink-0 ring-1 ring-black/10"
                            style={{ backgroundColor: charMeta.accentColor }}
                          />
                          <span className="truncate max-w-[84px]">
                            {charMeta.shortName}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Rich Portable 3D Motion Modules (all 18 actions across 4 packs) */}
                <div className="space-y-1.5 pt-1">
                  <div className="flex items-center justify-between gap-1">
                    <div className="text-[9.5px] font-medium text-[var(--text-muted)]">
                      通用 3D 动作模组（{THREE_AVATAR_ACTIONS.length} 种 · 全形象通用）
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        const pick =
                          THREE_AVATAR_ACTIONS[
                            Math.floor(Math.random() * THREE_AVATAR_ACTIONS.length)
                          ];
                        trigger3DAction(pick.id);
                        spawnPop(`${pick.emoji} ${pick.label}`);
                      }}
                      className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full text-[9px] text-[#D97757] bg-[#D97757]/10 hover:bg-[#D97757]/18 cursor-pointer transition-colors"
                      title="随机播放一个通用 3D 动作"
                    >
                      <Shuffle className="w-2.5 h-2.5" />
                      <span>随机</span>
                    </button>
                  </div>
                  <div className="flex items-center gap-1">
                    {MOTION_PACKS.map((pack) => (
                      <button
                        key={pack.id}
                        type="button"
                        onClick={() => setActiveMotionPack(pack.id)}
                        className={`flex-1 px-1.5 py-0.5 rounded-lg text-[9.5px] font-medium transition-colors cursor-pointer ${
                          activeMotionPack === pack.id
                            ? "bg-[#D97757]/16 text-[#D97757] border border-[#D97757]/40"
                            : "bg-[var(--bg-card)] text-[var(--text-muted)] border border-[var(--border-subtle)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        {pack.emoji} {pack.label.slice(0, 2)}
                      </button>
                    ))}
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {THREE_AVATAR_ACTIONS.filter(
                      (act) => act.pack === activeMotionPack
                    ).map((act) => (
                      <button
                        key={act.id}
                        type="button"
                        onClick={() => {
                          trigger3DAction(act.id);
                          spawnPop(`${act.emoji} ${act.label}`);
                        }}
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9.5px] border transition-colors cursor-pointer ${
                          avatarAction === act.id
                            ? "border-[#D97757] bg-[#D97757]/15 text-[#D97757] font-medium"
                            : "border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--text-secondary)] hover:border-[#D97757]/45 hover:text-[#D97757]"
                        }`}
                        title={act.description}
                      >
                        <span>{act.emoji}</span>
                        <span>{act.label}</span>
                      </button>
                    ))}
                  </div>
                  <div className="flex items-center justify-between gap-1.5 pt-1 border-t border-[var(--border-subtle)]/50">
                    <span className="text-[9.5px] text-[var(--text-muted)] shrink-0">
                      定时随机互动
                    </span>
                    <div className="flex items-center gap-1">
                      {AUTONOMOUS_MOTION_CADENCES.map((c) => (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() => {
                            updateAutoMotionCadence(c.id);
                            spawnPop(`自主互动 · ${c.label}`);
                          }}
                          className={`px-1.5 py-0.5 rounded-md text-[9px] font-medium transition-colors cursor-pointer ${
                            autoMotionCadence === c.id
                              ? "bg-[#D97757] text-white"
                              : "bg-[var(--bg-card)] text-[var(--text-muted)] border border-[var(--border-subtle)] hover:text-[var(--text-primary)]"
                          }`}
                          title={c.hint}
                        >
                          {c.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                {(pet.species === "puppy" || pet.species === "kitten") && (
                  <div className="space-y-1 pt-1">
                    <div className="text-[9.5px] font-medium text-[var(--text-muted)]">
                      {pet.species === "puppy"
                        ? `3D 萌犬品种（${PET_3D_ANIMAL_BREEDS.filter((b) => b.species === "puppy").length} 款）`
                        : `3D 萌猫品种（${PET_3D_ANIMAL_BREEDS.filter((b) => b.species === "kitten").length} 款）`}
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {PET_3D_ANIMAL_BREEDS.filter(
                        (b) => b.species === pet.species
                      ).map((breed) => {
                        const active = pet.custom_avatar_id === breed.id;
                        return (
                          <button
                            key={breed.id}
                            type="button"
                            onClick={() =>
                              void handleInteract(
                                {
                                  action: "customize",
                                  species: breed.species,
                                  customAvatarId: breed.id,
                                },
                                { pop: `${breed.name} ✨`, pose: "happy" }
                              )
                            }
                            className={`inline-flex items-center gap-1 max-w-full px-2 py-0.5 rounded-full text-[10px] border transition-colors cursor-pointer ${
                              active
                                ? "bg-[#D97757]/16 border-[#D97757]/45 text-[#D97757] font-semibold"
                                : "bg-[var(--bg-card)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                            }`}
                            title={`${breed.name} · ${breed.description}`}
                          >
                            <span
                              className="w-2 h-2 rounded-full shrink-0 ring-1 ring-black/10"
                              style={{ backgroundColor: breed.accentColor }}
                            />
                            <span className="truncate max-w-[116px]">
                              {breed.name}
                            </span>
                            <span className="font-code text-[8.5px] opacity-75 shrink-0">
                              3D
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
                {(() => {
                  const visibleCustomAvatars = customAvatars.filter((av) => {
                    const g = presetGenderById[av.id];
                    if (!g) return true; // user custom import
                    if (pet.species === "anime_girl") return g === "female";
                    if (pet.species === "anime_prince") return g === "male";
                    return false;
                  });
                  if (visibleCustomAvatars.length === 0) return null;
                  return (
                    <div className="space-y-1 pt-1">
                      <div className="text-[9.5px] font-medium text-[var(--text-muted)]">
                        {pet.species === "puppy" ||
                        pet.species === "kitten" ||
                        pet.species === "orb"
                          ? `我的自定义导入（${visibleCustomAvatars.length}）`
                          : `已安装 3D / 自定义形象（${visibleCustomAvatars.length}）`}
                      </div>
                      <div className="flex flex-wrap gap-1">
                        {visibleCustomAvatars.map((av) => {
                          const active = pet.custom_avatar_id === av.id;
                          const kindTag =
                            av.kind === "vrm"
                              ? "VRM"
                              : av.kind === "glb"
                              ? "GLB"
                              : "2D";
                          const presetGender = presetGenderById[av.id];
                          const syncedSpecies: PetSpecies | undefined =
                            presetGender === "male"
                              ? "anime_prince"
                              : presetGender === "female"
                              ? "anime_girl"
                              : undefined;
                          return (
                            <button
                              key={av.id}
                              type="button"
                              onClick={() =>
                                void handleInteract(
                                  {
                                    action: "customize",
                                    ...(syncedSpecies
                                      ? { species: syncedSpecies }
                                      : {}),
                                    customAvatarId: av.id,
                                  },
                                  { pop: `${av.name} ✨`, pose: "happy" }
                                )
                              }
                              className={`inline-flex items-center gap-1 max-w-full px-2 py-0.5 rounded-full text-[10px] border transition-colors cursor-pointer ${
                                active
                                  ? "bg-[#D97757]/16 border-[#D97757]/45 text-[#D97757] font-semibold"
                                  : "bg-[var(--bg-card)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                              }`}
                              title={`切换到 ${av.name} (${kindTag})`}
                            >
                              <span className="truncate max-w-[100px]">
                                {av.name}
                              </span>
                              <span className="font-code text-[8.5px] opacity-75 shrink-0">
                                {kindTag}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })()}
              </div>

              {/* Personality Quick-Switcher (all 7 including custom) */}
              <div className="space-y-1">
                <div className="text-[10px] font-medium text-[var(--text-muted)]">
                  性格风格
                </div>
                <div className="flex flex-wrap gap-1">
                  {PET_PERSONALITIES.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() =>
                        void handleInteract(
                          { action: "customize", personality: p.id },
                          { pop: p.label, pose: "happy" }
                        )
                      }
                      className={`px-2 py-0.5 rounded-full text-[10px] border transition-colors cursor-pointer ${
                        pet.personality === p.id
                          ? "bg-[#D97757]/16 border-[#D97757]/45 text-[#D97757] font-medium"
                          : "bg-[var(--bg-card)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                      }`}
                    >
                      {p.id === "custom" ? "自定义人设" : p.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Skin + Unlocked Accessories */}
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] text-[var(--text-muted)] shrink-0">
                  配色风格
                </span>
                <div className="flex items-center gap-2">
                  {PET_SKINS.map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() =>
                        void handleInteract(
                          { action: "customize", skin: s.id },
                          { pop: s.label, pose: "happy" }
                        )
                      }
                      className={`w-5 h-5 rounded-full transition-transform cursor-pointer ${
                        pet.skin === s.id
                          ? "ring-2 ring-[#D97757] ring-offset-1 ring-offset-[var(--bg-elevated)] scale-110"
                          : "opacity-80 hover:opacity-100 hover:scale-105"
                      }`}
                      style={{ background: s.swatch }}
                      title={s.label}
                    />
                  ))}
                </div>
              </div>

              <div className="flex flex-wrap gap-1">
                {PET_ACCESSORIES.filter(
                  (a) =>
                    a.id === "auto" ||
                    a.id === "none" ||
                    pet.unlocked_accessories.includes(a.id)
                ).map((acc) => (
                  <button
                    key={acc.id}
                    type="button"
                    onClick={() =>
                      void handleInteract(
                        { action: "customize", accessory: acc.id },
                        { pop: acc.label }
                      )
                    }
                    className={`px-2 py-0.5 rounded-full text-[10px] border transition-colors cursor-pointer ${
                      pet.accessory === acc.id
                        ? "bg-[#D97757]/16 border-[#D97757]/45 text-[#D97757] font-medium"
                        : "bg-[var(--bg-card)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    {acc.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Sticky Bottom Footer Actions */}
            <div className="shrink-0 p-2.5 border-t border-[var(--border-subtle)]/80 bg-[var(--bg-sidebar)]/65 space-y-1.5">
              <button
                type="button"
                onClick={() => void handleOpenPersonalSession()}
                className="w-full inline-flex items-center justify-center gap-1.5 py-1.5 rounded-xl bg-[#D97757] hover:bg-[#C56546] text-white text-[11px] font-medium cursor-pointer transition-colors"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>打开私人伴侣专属工作台</span>
              </button>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setPanelOpen(false);
                    if (isTauriRuntime()) {
                      api.focusMainWindow().catch(() => {});
                    }
                  }}
                  className="flex-1 inline-flex items-center justify-center gap-1 py-1 rounded-lg bg-[var(--bg-subtle)] hover:bg-[var(--bg-hover)] text-[10.5px] font-medium text-[var(--text-primary)] cursor-pointer transition-colors"
                >
                  <ExternalLink className="w-3 h-3 text-[#D97757]" />
                  <span>主窗口</span>
                </button>
                <button
                  type="button"
                  onClick={handleHidePetWindow}
                  className="flex-1 inline-flex items-center justify-center gap-1 py-1 rounded-lg bg-[var(--bg-subtle)] hover:bg-[var(--bg-hover)] text-[10.5px] font-medium text-[var(--text-secondary)] cursor-pointer transition-colors"
                >
                  <EyeOff className="w-3 h-3" />
                  <span>收起</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* 3.5 QUICK PORTABLE 3D MOTION PACK POPOVER (one-click universal actions for any 3D avatar!) */}
        {motionPickerOpen && !miniChatOpen && !panelOpen && !currentApproval && (
          <div className="w-full max-w-[300px] rounded-2xl bg-[#FFFDFA]/96 dark:bg-[#22211F]/96 backdrop-blur-xl border border-[#D97757]/35 shadow-[0_14px_34px_rgba(24,20,16,0.22)] p-2.5 text-[var(--text-primary)] space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 min-w-0">
                <Sparkles className="w-3.5 h-3.5 text-[#D97757] shrink-0" />
                <span className="text-[11px] font-semibold truncate">
                  3D 通用动作模组
                </span>
                <span className="px-1.5 py-0.2 rounded-full bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 text-[9px] font-medium shrink-0">
                  全形象通用
                </span>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    const pick =
                      THREE_AVATAR_ACTIONS[
                        Math.floor(Math.random() * THREE_AVATAR_ACTIONS.length)
                      ];
                    trigger3DAction(pick.id);
                    spawnPop(`${pick.emoji} ${pick.label}`);
                  }}
                  className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-lg bg-[#D97757]/12 hover:bg-[#D97757]/22 text-[#D97757] text-[9.5px] font-medium cursor-pointer transition-colors"
                  title="随机表演一个动作"
                >
                  <Shuffle className="w-2.5 h-2.5" />
                  <span>随机</span>
                </button>
                <button
                  type="button"
                  onClick={() => setMotionPickerOpen(false)}
                  className="p-0.5 rounded-lg hover:bg-[var(--bg-hover)] text-[var(--text-muted)] cursor-pointer"
                  title="收起动作面板"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            <div className="grid grid-cols-4 gap-1">
              {MOTION_PACKS.map((pack) => (
                <button
                  key={pack.id}
                  type="button"
                  onClick={() => setActiveMotionPack(pack.id)}
                  className={`px-1.5 py-1 rounded-xl text-[10px] font-medium transition-colors cursor-pointer ${
                    activeMotionPack === pack.id
                      ? "bg-[#D97757] text-white shadow-2xs"
                      : "bg-[var(--bg-card)] text-[var(--text-secondary)] border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  {pack.emoji} {pack.label.slice(0, 2)}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-2 gap-1.5 max-h-[176px] overflow-y-auto pr-0.5">
              {THREE_AVATAR_ACTIONS.filter(
                (act) => act.pack === activeMotionPack
              ).map((act) => (
                <button
                  key={act.id}
                  type="button"
                  onClick={() => {
                    trigger3DAction(act.id);
                    spawnPop(`${act.emoji} ${act.label}`);
                  }}
                  className={`flex items-center gap-1.5 px-2 py-1.5 rounded-xl border text-left transition-all cursor-pointer ${
                    avatarAction === act.id
                      ? "border-[#D97757] bg-[#D97757]/14 text-[#D97757] font-semibold"
                      : "border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--text-primary)] hover:border-[#D97757]/45 hover:bg-[#D97757]/6"
                  }`}
                  title={act.description}
                >
                  <span className="text-[13px] shrink-0">{act.emoji}</span>
                  <div className="min-w-0">
                    <div className="text-[10.5px] leading-tight truncate">
                      {act.label}
                    </div>
                    <div className="text-[8.5px] text-[var(--text-muted)] truncate">
                      {act.description}
                    </div>
                  </div>
                </button>
              ))}
            </div>

            <div className="flex items-center justify-between gap-1.5 pt-1.5 border-t border-[var(--border-subtle)]/70">
              <span className="text-[9.5px] text-[var(--text-muted)] shrink-0">
                定时随机动作
              </span>
              <div className="flex items-center gap-1">
                {AUTONOMOUS_MOTION_CADENCES.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => {
                      updateAutoMotionCadence(c.id);
                      spawnPop(`自主互动 · ${c.label}`);
                    }}
                    className={`px-1.5 py-0.5 rounded-md text-[9.5px] font-medium transition-colors cursor-pointer ${
                      autoMotionCadence === c.id
                        ? "bg-[#D97757] text-white"
                        : "bg-[var(--bg-card)] text-[var(--text-muted)] border border-[var(--border-subtle)] hover:text-[var(--text-primary)]"
                    }`}
                    title={c.hint}
                  >
                    {c.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* 3.8 PERSISTENT LIVE TOOL-CALL ACTIVITY PILL (stays visible while collapsed so process is never invisible!) */}
        {hasLiveToolPill && activeLiveToolLabel && (
          <button
            type="button"
            onClick={() => {
              setPanelOpen(false);
              setMotionPickerOpen(false);
              setMiniChatOpen(true);
            }}
            className="relative max-w-[288px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[#FFFDFA]/96 dark:bg-[#242321]/96 backdrop-blur-xl border border-[#D97757]/45 shadow-[0_8px_22px_rgba(24,20,16,0.18)] text-[11px] font-medium text-[var(--text-primary)] hover:border-[#D97757] transition-colors cursor-pointer"
            title="点击展开查看实时工具执行过程"
          >
            <Loader2 className="w-3.5 h-3.5 animate-spin text-[#D97757] shrink-0" />
            <Wrench className="w-3 h-3 text-[#D97757]/80 shrink-0" />
            <span className="truncate">{activeLiveToolLabel}</span>
            <span className="text-[9.5px] text-[#D97757] font-semibold shrink-0">
              过程 →
            </span>
          </button>
        )}

        {/* 4. PERSONALITY-STYLED SPEECH BUBBLE (window auto-expands to "bubble" 316x360 so top NEVER clips!) */}
        {hasVisibleBubble && displayBubble && (
          <div className="relative w-full max-w-[288px] max-h-[168px] flex flex-col rounded-2xl bg-[#FFFDFA]/96 dark:bg-[#242321]/96 backdrop-blur-lg border border-[#D97757]/32 shadow-[0_8px_22px_rgba(24,20,16,0.16)] text-[11.5px] font-medium text-[var(--text-primary)] leading-relaxed">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                if (bubbleTimerRef.current !== null) {
                  window.clearTimeout(bubbleTimerRef.current);
                  bubbleTimerRef.current = null;
                }
                setProactiveBubble(false);
                setBubble(null);
              }}
              className="absolute top-1.5 right-1.5 w-5 h-5 rounded-full flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer z-10"
              title="关闭气泡"
            >
              <X className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={() => {
                setPanelOpen(false);
                setProactiveBubble(false);
                setBubble(null);
                setMiniChatOpen(true);
              }}
              className="w-full px-3.5 pt-2.5 pb-2 pr-7 text-left cursor-pointer flex flex-col min-h-0"
              title="点击打开私人伴侣聊天"
            >
              <span
                className={
                  proactiveBubble
                    ? "block max-h-[112px] overflow-y-auto whitespace-pre-wrap break-words"
                    : "block max-h-[92px] overflow-y-auto text-center break-words"
                }
              >
                {displayBubble}
              </span>
              {proactiveBubble && (
                <span className="mt-1.5 flex items-center justify-end gap-1 text-[10.5px] font-medium text-[#D97757] shrink-0">
                  <span>回复她</span>
                  <span aria-hidden="true">→</span>
                </span>
              )}
            </button>
            <span className="pointer-events-none absolute left-1/2 -bottom-1.5 -translate-x-1/2 w-2.5 h-2.5 rotate-45 bg-[#FFFDFA]/96 dark:bg-[#242321]/96 border-r border-b border-[#D97757]/32" />
          </div>
        )}
      </div>

      {/* MASCOT STAGE */}
      <div
        ref={mascotAnchorRef}
        onMouseDown={handleMascotMouseDown}
        onClick={handleMascotClick}
        onDoubleClick={handleMascotDoubleClick}
        className="shrink-0 relative flex items-center justify-center cursor-grab active:cursor-grabbing group"
        title="拖动移动 · 单击抚摸 · 双击唤起 Orrery 主窗口"
      >
        {/* Subtle live emotion + personality pill on hover (when drawers closed) */}
        {hovered && !panelOpen && !miniChatOpen && !currentApproval && (
          <div
            className={`pointer-events-none absolute -top-2.5 right-0 z-10 inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full border backdrop-blur-md text-[9.5px] font-medium shadow-xs ${emotionMeta.pillClass}`}
          >
            <span>{emotionMeta.glyph}</span>
            <span>{emotionMeta.label}</span>
          </div>
        )}

        {/* Floating feedback popups */}
        {pops.map((p) => (
          <span
            key={p.id}
            className="pet-popup pointer-events-none absolute -top-2 left-1/2 z-20 whitespace-nowrap px-2 py-0.5 rounded-full bg-[#D97757] text-white text-[10px] font-semibold shadow-md"
          >
            {p.text}
          </span>
        ))}

        <div className="drop-shadow-[0_10px_20px_rgba(26,20,15,0.22)] transition-transform duration-200 group-hover:scale-[1.03]">
          <PetAvatar
            pet={pet}
            pose={effectivePose}
            size={hasTallOverlay ? 104 : 122}
            eyeOffset={eyeOffset}
            action={avatarAction}
            actionNonce={avatarActionNonce}
            autoMotionCadence={autoMotionCadence}
            onAutonomousAction={handleAutonomousAction}
          />
        </div>
      </div>

      {/* HOVER QUICK ACTION PILL: 抚摸 / 打招呼 / 喂食 / 动作 / 屏控 / 聊天 / 更多 */}
      <div
        ref={actionPillRef}
        className={`shrink-0 mt-1 flex items-center gap-0.5 px-1.5 py-1 rounded-full bg-[#FFFDFA]/90 dark:bg-[#232220]/90 backdrop-blur-xl border border-[var(--border-subtle)]/90 shadow-[0_8px_22px_rgba(20,18,16,0.16)] transition-all duration-200 ${
          showActions
            ? "opacity-100 translate-y-0 pointer-events-auto"
            : "opacity-0 translate-y-1.5 pointer-events-none"
        }`}
      >
        <button
          type="button"
          onClick={() => triggerCareAction("pet")}
          className="w-7 h-7 rounded-full flex items-center justify-center text-[#D97757] hover:bg-[#D97757]/14 transition-colors cursor-pointer"
          title="抚摸"
        >
          <Heart className="w-3.5 h-3.5" />
        </button>

        <button
          type="button"
          onClick={() => triggerCareAction("greet")}
          className="w-7 h-7 rounded-full flex items-center justify-center text-sky-600 dark:text-sky-400 hover:bg-sky-500/14 transition-colors cursor-pointer"
          title="打招呼"
        >
          <Hand className="w-3.5 h-3.5" />
        </button>

        <button
          type="button"
          onClick={() => triggerCareAction("feed")}
          className="w-7 h-7 rounded-full flex items-center justify-center text-amber-600 dark:text-amber-400 hover:bg-amber-500/14 transition-colors cursor-pointer"
          title="喂食"
        >
          <Cookie className="w-3.5 h-3.5" />
        </button>

        <button
          type="button"
          onClick={() => {
            setPanelOpen(false);
            setMiniChatOpen(false);
            setMiniChatExpanded(false);
            setMotionPickerOpen((v) => !v);
          }}
          className={`w-7 h-7 rounded-full flex items-center justify-center transition-colors cursor-pointer ${
            motionPickerOpen
              ? "bg-[#D97757] text-white"
              : "text-violet-600 dark:text-violet-400 hover:bg-violet-500/14"
          }`}
          title="3D 通用动作模组（全形象适用）"
        >
          <Sparkles className="w-3.5 h-3.5" />
        </button>

        <button
          type="button"
          onClick={() => {
            setPanelOpen(false);
            setMotionPickerOpen(false);
            setScreenControlMode(true);
            setMiniChatOpen(true);
          }}
          className={`w-7 h-7 rounded-full flex items-center justify-center transition-colors cursor-pointer ${
            miniChatOpen && screenControlMode
              ? "bg-amber-500 text-white"
              : "text-amber-600 dark:text-amber-400 hover:bg-amber-500/14"
          }`}
          title="Freefall 语音屏控（开口即点）"
        >
          <Zap className="w-3.5 h-3.5" />
        </button>

        <button
          type="button"
          onClick={() => {
            setPanelOpen(false);
            setMotionPickerOpen(false);
            setMiniChatOpen((v) => {
              const next = !v;
              if (!next) setMiniChatExpanded(false);
              return next;
            });
          }}
          className={`w-7 h-7 rounded-full flex items-center justify-center transition-colors cursor-pointer ${
            miniChatOpen
              ? "bg-[#D97757] text-white"
              : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
          title="私人伴侣聊天"
        >
          <MessageSquare className="w-3.5 h-3.5" />
        </button>

        <button
          type="button"
          onClick={() => {
            setMiniChatOpen(false);
            setMiniChatExpanded(false);
            setMotionPickerOpen(false);
            setPanelOpen((v) => !v);
          }}
          className={`w-7 h-7 rounded-full flex items-center justify-center transition-colors cursor-pointer ${
            panelOpen
              ? "bg-[#D97757] text-white"
              : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
          title="更多互动与设置"
        >
          <SlidersHorizontal className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
}
