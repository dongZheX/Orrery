import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { open as openFileDialog } from "@tauri-apps/plugin-dialog";
import { emit, listen } from "@tauri-apps/api/event";
import {
  Bell,
  BellRing,
  BookOpen,
  Box,
  Brain,
  Calendar,
  CalendarCheck,
  Check,
  ChevronDown,
  ChevronRight,
  Clipboard,
  Clock,
  Cloud,
  Download,
  Edit3,
  FolderOpen,
  Heart,
  Loader2,
  MessageCircle,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Radio,
  RefreshCw,
  Save,
  ShieldOff,
  SlidersHorizontal,
  Sparkles,
  Square,
  Trash2,
  Upload,
  Volume2,
  VolumeX,
  Wand2,
  X,
  Zap,
} from "lucide-react";
import { api, isTauriRuntime } from "../api";
import type {
  AgentEvent,
  CompanionCareConfig,
  CompanionMaintenanceReport,
  CompanionReminder,
  CompanionReminderKind,
  CustomAvatarDescriptor,
  DailyScheduleItem,
  DreamDiaryEntry,
  MacCalendarEvent,
  MemoryItem,
  Message,
  PetAccessory,
  PetInteractionAction,
  PetPersonality,
  PetSkin,
  PetSpecies,
  PetState,
  Preset3DAvatar,
  ProactiveCadence,
  RemoteBridgeConfig,
} from "../types";
import { CompanionVoicePanel } from "./CompanionVoicePanel";
import {
  resolveVoiceConfig,
  stopCompanionSpeech,
  subscribeVoiceSpeaking,
} from "../utils/voicePlayer";
import {
  CUSTOM_PERSONA_PRESETS,
  DEFAULT_COMPANION_CARE,
  DEFAULT_COMPANION_REMINDERS,
  getAvatarThumbnailUrl,
  getPersonalityBubble,
  inferSpeciesForCustomAvatar,
  PET_3D_ANIMAL_BREEDS,
  PET_EMOTIONS,
  PET_INTERACTIONS,
  PET_PERSONALITIES,
  PET_SKINS,
  PET_SPECIES,
  PetAvatar,
  petBondTier,
  petEvolutionStage,
  refreshCustomAvatars,
  useCustomAvatars,
  type PetCareAction,
  type PetMoodPose,
} from "./PetAvatar";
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

export interface PersonalAgentViewProps {
  pet: PetState;
  livePose: PetMoodPose;
  isStreaming: boolean;
  workbenchOpen?: boolean;
  memoryCount: number;
  memories?: MemoryItem[];
  turnsCompleted: number;
  onPetChange: (next: PetState) => void;
  onOpenSanctuary: () => void;
  onOpenAvatarLibrary?: () => void;
  onOpenMemory?: () => void;
  onOpenSyncSettings?: () => void;
  onAskClipboardText?: (prompt: string) => void;
  onPrefillComposer?: (text: string) => void;
  onMaintenanceDone?: (report: CompanionMaintenanceReport) => Promise<void> | void;
  onRefreshMemories?: () => Promise<void> | void;
  onLocalAddMemory?: (item: MemoryItem) => void;
  onLocalDeleteMemory?: (id: string) => void;
  onProactiveMessage?: (msg: Message) => void;
  onNotice?: (msg: string, isError?: boolean) => void;
  children: ReactNode;
}

const REMINDER_KIND_META: Record<
  CompanionReminderKind,
  { glyph: string; shortLabel: string }
> = {
  water: { glyph: "💧", shortLabel: "喝水" },
  stretch: { glyph: "🧘", shortLabel: "拉伸" },
  morning: { glyph: "☀️", shortLabel: "早安" },
  night: { glyph: "🌙", shortLabel: "晚安" },
  checkin: { glyph: "✨", shortLabel: "冒泡" },
  custom: { glyph: "⏰", shortLabel: "自定义" },
};

const CADENCE_OPTIONS: {
  id: ProactiveCadence;
  label: string;
  hint: string;
}[] = [
  { id: "gentle", label: "克制", hint: "低频安静，只在重要时打招呼" },
  { id: "normal", label: "适中", hint: "日常贴心提醒，张弛有度" },
  { id: "clingy", label: "粘人", hint: "更常主动冒泡，时刻陪着你" },
];

const HOURS_24 = Array.from({ length: 24 }, (_, i) => i);

function localTodayStr(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function formatTodayHeading(): string {
  const now = new Date();
  const weekdays = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
  return `${now.getMonth() + 1}月${now.getDate()}日 · ${weekdays[now.getDay()]}`;
}

function sortDailySchedule(items: DailyScheduleItem[]): DailyScheduleItem[] {
  return [...items].sort((a, b) => {
    const ta = a.start_time?.trim() || "";
    const tb = b.start_time?.trim() || "";
    if (ta && tb) {
      return ta.localeCompare(tb) || a.created_at.localeCompare(b.created_at);
    }
    if (ta) return -1;
    if (tb) return 1;
    return a.created_at.localeCompare(b.created_at);
  });
}

function scheduleReminderStatusText(item: DailyScheduleItem): string {
  if (item.completed) return "已完成";
  if (item.reminded_at_start) return "已到点提醒";
  if (item.reminded_before) return "已提前提醒";
  if (item.start_time?.trim()) {
    return item.lead_minutes > 0
      ? `提前 ${item.lead_minutes} 分钟提醒`
      : "准点提醒";
  }
  return "全天事项";
}

function formatHour(h: number): string {
  const safe = Math.max(0, Math.min(23, Math.floor(h)));
  return `${String(safe).padStart(2, "0")}:00`;
}

function formatOneShotTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "一次性提醒";
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  const hm = d.toLocaleTimeString("zh-CN", {
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
  });
  if (sameDay) return `今天 ${hm}`;
  return `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
}

function formatJournalTimestamp(iso?: string | null): string {
  if (!iso) return "尚未记录";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("zh-CN", {
    hour12: false,
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatCalendarWindow(start: string, end: string): string {
  const s = new Date(start);
  const e = new Date(end);
  if (Number.isNaN(s.getTime())) {
    return end ? `${start} – ${end}` : start;
  }
  const now = new Date();
  const isToday =
    s.getFullYear() === now.getFullYear() &&
    s.getMonth() === now.getMonth() &&
    s.getDate() === now.getDate();
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  const isTomorrow =
    s.getFullYear() === tomorrow.getFullYear() &&
    s.getMonth() === tomorrow.getMonth() &&
    s.getDate() === tomorrow.getDate();
  const dayLabel = isToday
    ? "今天"
    : isTomorrow
    ? "明天"
    : `${s.getMonth() + 1}/${s.getDate()}`;
  const hm = (d: Date) =>
    d.toLocaleTimeString("zh-CN", {
      hour12: false,
      hour: "2-digit",
      minute: "2-digit",
    });
  if (Number.isNaN(e.getTime())) return `${dayLabel} ${hm(s)}`;
  return `${dayLabel} ${hm(s)}–${hm(e)}`;
}

const DEFAULT_REMOTE_BRIDGE: RemoteBridgeConfig = {
  telegram_enabled: false,
  telegram_bot_token: "",
  telegram_chat_id: "",
  telegram_last_update_id: 0,
  webhook_enabled: false,
  webhook_url: "",
  jianguoyun_inbox_enabled: true,
};

function buildPreviewProactiveLine(
  petName: string,
  kind: CompanionReminderKind,
  customHint?: string | null
): string {
  if (customHint?.trim()) {
    return `${customHint.trim()} — ${petName} 在旁边轻轻提醒你一下喔 ✨`;
  }
  switch (kind) {
    case "water":
      return "忙了这么久，记得停下来喝两口温水润润喉喔 💧";
    case "stretch":
      return "肩膀是不是有点紧啦？起身伸个懒腰，看看远处让眼睛歇一分钟吧 🧘";
    case "morning":
      return "早安呀～新的一天开始咯，今天也让我安安静静陪着你吧 ☀️";
    case "night":
      return "夜深啦，手头的事可以慢慢收尾了，早点休息明天会更有精神 🌙";
    case "checkin":
      return "偷偷冒个泡看看你～现在心情怎么样，有没有什么想和我聊聊的？✨";
    default:
      return "到点啦，记得照顾一下刚才定好的小事项喔 ⏰";
  }
}

interface FloatingHeartPop {
  id: number;
  text: string;
}

const CARE_ORDER: PetCareAction[] = [
  "pet",
  "greet",
  "feed",
  "praise",
  "poke",
  "play",
  "gift",
  "nap",
];

function applyLocalFallback(
  prev: PetState,
  opts: {
    action: PetInteractionAction;
    name?: string | null;
    species?: PetSpecies | null;
    personality?: PetPersonality | null;
    customPersonaPrompt?: string | null;
    skin?: PetSkin | null;
    accessory?: PetAccessory | null;
    customAvatarId?: string | null;
  }
): PetState {
  const clamp = (v: number) => Math.max(0, Math.min(100, Math.round(v)));
  const clampAff = (v: number) => Math.max(0, Math.min(1000, Math.round(v)));

  if (opts.action === "customize") {
    return {
      ...prev,
      name: opts.name != null ? opts.name : prev.name,
      species: opts.species != null ? opts.species : prev.species,
      personality:
        opts.personality != null ? opts.personality : prev.personality,
      custom_persona_prompt:
        opts.customPersonaPrompt != null
          ? opts.customPersonaPrompt
          : prev.custom_persona_prompt,
      skin: opts.skin != null ? opts.skin : prev.skin,
      accessory: opts.accessory != null ? opts.accessory : prev.accessory,
      custom_avatar_id:
        opts.customAvatarId !== undefined && opts.customAvatarId !== null
          ? opts.customAvatarId === ""
            ? null
            : opts.customAvatarId
          : prev.custom_avatar_id ?? null,
    };
  }

  const meta = PET_INTERACTIONS.find((i) => i.action === opts.action);
  switch (opts.action) {
    case "pet":
      return {
        ...prev,
        xp: prev.xp + 8,
        mood: clamp(prev.mood + 10),
        affection: clampAff((prev.affection ?? 0) + 10),
        emotion: "affectionate",
        total_pets: prev.total_pets + 1,
        last_interaction_line: meta?.fallbackLine ?? prev.last_interaction_line,
      };
    case "greet":
      return {
        ...prev,
        xp: prev.xp + 5,
        mood: clamp(prev.mood + 8),
        affection: clampAff((prev.affection ?? 0) + 6),
        emotion: "happy",
        last_interaction_line: meta?.fallbackLine ?? prev.last_interaction_line,
      };
    case "feed":
      return {
        ...prev,
        xp: prev.xp + 6,
        hunger: clamp(prev.hunger + 25),
        mood: clamp(prev.mood + 6),
        affection: clampAff((prev.affection ?? 0) + 6),
        emotion: "happy",
        last_interaction_line: meta?.fallbackLine ?? prev.last_interaction_line,
      };
    case "play":
      return {
        ...prev,
        xp: prev.xp + 12,
        mood: clamp(prev.mood + 16),
        energy: clamp(prev.energy - 10),
        hunger: clamp(prev.hunger - 6),
        affection: clampAff((prev.affection ?? 0) + 12),
        emotion: "ecstatic",
        last_interaction_line: meta?.fallbackLine ?? prev.last_interaction_line,
      };
    case "praise":
      return {
        ...prev,
        xp: prev.xp + 10,
        mood: clamp(prev.mood + 14),
        affection: clampAff((prev.affection ?? 0) + 18),
        emotion: "shy",
        last_interaction_line: meta?.fallbackLine ?? prev.last_interaction_line,
      };
    case "poke":
      return {
        ...prev,
        xp: prev.xp + 4,
        mood: clamp(prev.mood + 3),
        affection: clampAff((prev.affection ?? 0) + 4),
        emotion: "pouty",
        last_interaction_line: meta?.fallbackLine ?? prev.last_interaction_line,
      };
    case "gift":
      return {
        ...prev,
        xp: prev.xp + 18,
        mood: clamp(prev.mood + 20),
        affection: clampAff((prev.affection ?? 0) + 28),
        emotion: "ecstatic",
        last_interaction_line: meta?.fallbackLine ?? prev.last_interaction_line,
      };
    case "nap":
      return {
        ...prev,
        xp: prev.xp + 4,
        energy: clamp(prev.energy + 30),
        mood: clamp(prev.mood + 6),
        emotion: "sleepy",
        last_interaction_line: meta?.fallbackLine ?? prev.last_interaction_line,
      };
  }
}

export function PersonalAgentView({
  pet,
  livePose,
  isStreaming,
  workbenchOpen = false,
  memoryCount,
  memories = [],
  turnsCompleted,
  onPetChange,
  onOpenSanctuary,
  onOpenAvatarLibrary,
  onOpenMemory,
  onOpenSyncSettings,
  onAskClipboardText,
  onPrefillComposer,
  onMaintenanceDone,
  onRefreshMemories,
  onLocalAddMemory,
  onLocalDeleteMemory,
  onProactiveMessage,
  onNotice,
  children,
}: PersonalAgentViewProps) {
  const rootContainerRef = useRef<HTMLDivElement | null>(null);
  const [containerWidth, setContainerWidth] = useState<number>(960);
  const [stageOpen, setStageOpen] = useState<boolean>(() => !workbenchOpen);
  const stageBeforeWorkbenchRef = useRef<boolean | null>(null);

  useEffect(() => {
    const el = rootContainerRef.current;
    if (!el) return;
    const update = () => setContainerWidth(el.clientWidth);
    update();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      if (typeof w === "number" && w > 0) setContainerWidth(w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Automatically collapse the 330px companion panel when the Right Workbench opens so chat never crushes!
  useEffect(() => {
    if (workbenchOpen) {
      setStageOpen((prev) => {
        if (stageBeforeWorkbenchRef.current === null) {
          stageBeforeWorkbenchRef.current = prev;
        }
        return false;
      });
    } else if (stageBeforeWorkbenchRef.current !== null) {
      const restore = stageBeforeWorkbenchRef.current;
      stageBeforeWorkbenchRef.current = null;
      setStageOpen(restore);
    }
  }, [workbenchOpen]);

  const isOverlayDrawer =
    workbenchOpen || (containerWidth > 0 && containerWidth < 760);
  const isCompactHeader = containerWidth > 0 && containerWidth < 600;
  const isWideHeader = containerWidth >= 820;
  const [leftTab, setLeftTab] = useState<
    "interact" | "schedule" | "care" | "journal" | "persona"
  >("interact");
  const [tempPose, setTempPose] = useState<PetMoodPose | null>(null);
  const [avatarAction, setAvatarAction] = useState<ThreeAvatarAction | null>(
    null
  );
  const [avatarActionNonce, setAvatarActionNonce] = useState(0);
  const [motionPack, setMotionPack] = useState<MotionPackId>("daily");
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
  const trigger3DAction = useCallback((act: ThreeAvatarAction) => {
    setAvatarAction(act);
    setAvatarActionNonce((n) => n + 1);
  }, []);

  // Sync autonomous motion cadence changes from floating pet window
  useEffect(() => {
    if (!isTauriRuntime()) return;
    const unlisten = listen<{ cadence?: AutonomousMotionCadence }>(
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
    return () => {
      unlisten.then((u) => u());
    };
  }, []);

  // Drive expressive 3D motions on the studio portrait during live agent tool calls & completions
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let hadToolsInRound = false;
    let triggeredThinkInRound = false;
    let replyBuf = "";
    const unlisten = listen<AgentEvent>("agent-event", (ev) => {
      const e = ev.payload;
      if (
        pet.personal_session_id &&
        "session_id" in e &&
        e.session_id &&
        e.session_id !== pet.personal_session_id
      ) {
        return;
      }
      if (e.type === "message_start") {
        hadToolsInRound = false;
        triggeredThinkInRound = false;
        replyBuf = "";
      } else if (e.type === "thinking_delta") {
        if (!triggeredThinkInRound) {
          triggeredThinkInRound = true;
          trigger3DAction("think");
        }
      } else if (e.type === "text_delta") {
        replyBuf = (replyBuf + e.delta).slice(-400);
      } else if (e.type === "tool_call_start") {
        hadToolsInRound = true;
        trigger3DAction(mapToolToAvatarAction(e.name, e.input));
      } else if (e.type === "message_done") {
        if (!hadToolsInRound) {
          trigger3DAction(
            replyBuf.trim()
              ? inferReplyAvatarAction(replyBuf)
              : Math.random() < 0.5
              ? "cheer"
              : "wink"
          );
          replyBuf = "";
        }
        hadToolsInRound = false;
      } else if (e.type === "error") {
        hadToolsInRound = false;
        replyBuf = "";
        trigger3DAction("surprised");
      }
    });
    return () => {
      unlisten.then((u) => u());
    };
  }, [pet.personal_session_id, trigger3DAction]);
  const [speechLine, setSpeechLine] = useState<string>(
    pet.last_interaction_line?.trim() ||
      getPersonalityBubble(pet.personality, "idle")
  );
  const [pops, setPops] = useState<FloatingHeartPop[]>([]);
  const [eyeOffset, setEyeOffset] = useState<{ x: number; y: number }>({
    x: 0,
    y: 0,
  });
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [togglingFloat, setTogglingFloat] = useState(false);
  const [readingClipboard, setReadingClipboard] = useState(false);

  // Companion Care & Reminders state
  const [savingCare, setSavingCare] = useState(false);
  const [triggeringKind, setTriggeringKind] = useState<string | null>(null);
  const [newReminderTitle, setNewReminderTitle] = useState("");
  const [newReminderMode, setNewReminderMode] = useState<
    "delay" | "interval" | "daily"
  >("delay");
  const [newReminderMinutes, setNewReminderMinutes] = useState("30");
  const [newReminderTime, setNewReminderTime] = useState("15:00");
  const [addingReminder, setAddingReminder] = useState(false);

  // Daily Schedule state
  const [scheduleTitle, setScheduleTitle] = useState("");
  const [scheduleTime, setScheduleTime] = useState("");
  const [scheduleLeadMinutes, setScheduleLeadMinutes] = useState<number>(10);
  const [scheduleNote, setScheduleNote] = useState("");
  const [addingSchedule, setAddingSchedule] = useState(false);
  const [busyScheduleId, setBusyScheduleId] = useState<string | null>(null);
  const [triggeringDailyCheckin, setTriggeringDailyCheckin] = useState(false);
  const [scheduleRefreshing, setScheduleRefreshing] = useState(false);

  // macOS Calendar preview state
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [calendarLoading, setCalendarLoading] = useState(false);
  const [calendarEvents, setCalendarEvents] = useState<MacCalendarEvent[]>([]);
  const [calendarLoaded, setCalendarLoaded] = useState(false);
  const [calendarError, setCalendarError] = useState<string | null>(null);

  // Remote Offline Bridge state
  const [bridgeOpen, setBridgeOpen] = useState(false);
  const [bridgeDraft, setBridgeDraft] = useState<RemoteBridgeConfig>({
    ...DEFAULT_REMOTE_BRIDGE,
    ...(pet.care?.remote_bridge ?? {}),
  });
  const [testingBridge, setTestingBridge] = useState(false);
  const [bridgeStatus, setBridgeStatus] = useState<string | null>(null);

  // Eternal Memory Compaction + Dream Diary Journal state
  const [runningMaintenance, setRunningMaintenance] = useState(false);
  const [maintenanceReport, setMaintenanceReport] =
    useState<CompanionMaintenanceReport | null>(null);
  const [diaryEntries, setDiaryEntries] = useState<DreamDiaryEntry[]>([]);
  const [diaryLoading, setDiaryLoading] = useState(false);
  const [generatingDiary, setGeneratingDiary] = useState(false);
  const [editingDiaryId, setEditingDiaryId] = useState<string | null>(null);
  const [editingDiaryDraft, setEditingDiaryDraft] = useState("");
  const [savingDiaryId, setSavingDiaryId] = useState<string | null>(null);

  // Learned user preferences quick-add state
  const [prefDraft, setPrefDraft] = useState("");
  const [addingPref, setAddingPref] = useState(false);
  const [deletingPrefId, setDeletingPrefId] = useState<string | null>(null);

  // Persona & System Setting drafts
  const [nameDraft, setNameDraft] = useState(pet.name);
  const [speciesDraft, setSpeciesDraft] = useState<PetSpecies>(
    pet.species ?? "anime_girl"
  );
  const [skinDraft, setSkinDraft] = useState<PetSkin>(pet.skin ?? "terracotta");
  const [personalityDraft, setPersonalityDraft] = useState<PetPersonality>(
    pet.personality ?? "warm"
  );
  const [customPromptDraft, setCustomPromptDraft] = useState(
    pet.custom_persona_prompt ?? ""
  );
  const [savingPersona, setSavingPersona] = useState(false);
  const [savedBanner, setSavedBanner] = useState<string | null>(null);

  // Custom 3D / Sprite Avatars state
  const customAvatars = useCustomAvatars();
  const [importingAvatar, setImportingAvatar] = useState(false);
  const [deletingAvatarId, setDeletingAvatarId] = useState<string | null>(null);

  // Curated 10-Character 3D Preset Avatar Gallery state
  const [presetAvatars, setPresetAvatars] = useState<Preset3DAvatar[]>([]);
  const [presetAvatarsLoading, setPresetAvatarsLoading] = useState(false);
  const [presetAvatarsError, setPresetAvatarsError] = useState<string | null>(
    null
  );
  const [presetGalleryOpen, setPresetGalleryOpen] = useState(true);
  const [installingPresetId, setInstallingPresetId] = useState<string | null>(
    null
  );
  const [liveSpeakingId, setLiveSpeakingId] = useState<string | null>(null);

  useEffect(() => {
    return subscribeVoiceSpeaking((id) => setLiveSpeakingId(id));
  }, []);

  const stageCardRef = useRef<HTMLDivElement>(null);
  const poseTimerRef = useRef<number | null>(null);
  const savedTimerRef = useRef<number | null>(null);
  const popIdRef = useRef(0);

  // Sync drafts when pet updates externally (e.g. from PetSanctuaryModal or floating window)
  useEffect(() => {
    setNameDraft(pet.name);
  }, [pet.name]);

  useEffect(() => {
    const nextSpecies = pet.species ?? "anime_girl";
    setSpeciesDraft(nextSpecies);
  }, [pet.species]);

  useEffect(() => {
    setSkinDraft(pet.skin ?? "terracotta");
  }, [pet.skin]);

  useEffect(() => {
    setPersonalityDraft(pet.personality ?? "warm");
  }, [pet.personality]);

  useEffect(() => {
    setCustomPromptDraft(pet.custom_persona_prompt ?? "");
  }, [pet.custom_persona_prompt]);

  useEffect(() => {
    if (pet.last_interaction_line?.trim()) {
      setSpeechLine(pet.last_interaction_line.trim());
    }
  }, [pet.last_interaction_line]);

  useEffect(() => {
    setBridgeDraft({
      ...DEFAULT_REMOTE_BRIDGE,
      ...(pet.care?.remote_bridge ?? {}),
    });
  }, [pet.care?.remote_bridge]);

  const loadDiaryEntries = useCallback(async () => {
    if (!isTauriRuntime()) return;
    setDiaryLoading(true);
    try {
      const list = await api.getDreamDiary(30);
      setDiaryEntries(list);
    } catch {
      // ignore diary load errors
    } finally {
      setDiaryLoading(false);
    }
  }, []);

  const loadPresetAvatars = useCallback(async () => {
    if (!isTauriRuntime()) return;
    setPresetAvatarsLoading(true);
    setPresetAvatarsError(null);
    try {
      const list = await api.listPreset3dAvatars();
      setPresetAvatars(Array.isArray(list) ? list : []);
    } catch (err) {
      setPresetAvatarsError(String(err));
    } finally {
      setPresetAvatarsLoading(false);
    }
  }, []);

  useEffect(() => {
    if ((leftTab === "care" || leftTab === "journal") && onRefreshMemories) {
      void onRefreshMemories();
    }
    if (leftTab === "journal") {
      void loadDiaryEntries();
    }
  }, [leftTab, loadDiaryEntries, onRefreshMemories]);

  useEffect(() => {
    if (leftTab === "persona") {
      void loadPresetAvatars();
    }
  }, [leftTab, customAvatars, loadPresetAvatars]);

  useEffect(() => {
    return () => {
      if (poseTimerRef.current !== null) window.clearTimeout(poseTimerRef.current);
      if (savedTimerRef.current !== null)
        window.clearTimeout(savedTimerRef.current);
    };
  }, []);

  const spawnPop = useCallback((text: string) => {
    const id = ++popIdRef.current;
    setPops((prev) => [...prev.slice(-4), { id, text }]);
    window.setTimeout(() => {
      setPops((prev) => prev.filter((p) => p.id !== id));
    }, 1350);
  }, []);

  const flashPose = useCallback((pose: PetMoodPose, durationMs = 2400) => {
    setTempPose(pose);
    if (poseTimerRef.current !== null) {
      window.clearTimeout(poseTimerRef.current);
    }
    poseTimerRef.current = window.setTimeout(() => {
      setTempPose(null);
      poseTimerRef.current = null;
    }, durationMs);
  }, []);

  const flashSavedBanner = useCallback((msg: string) => {
    setSavedBanner(msg);
    if (savedTimerRef.current !== null) {
      window.clearTimeout(savedTimerRef.current);
    }
    savedTimerRef.current = window.setTimeout(() => {
      setSavedBanner(null);
      savedTimerRef.current = null;
    }, 3000);
  }, []);

  const runPetInteract = useCallback(
    async (
      opts: {
        action: PetInteractionAction;
        name?: string | null;
        species?: PetSpecies | null;
        personality?: PetPersonality | null;
        customPersonaPrompt?: string | null;
        skin?: PetSkin | null;
        accessory?: PetAccessory | null;
        customAvatarId?: string | null;
      },
      ui?: { pop?: string; pose?: PetMoodPose; line?: string }
    ): Promise<PetState | null> => {
      if (ui?.pop) spawnPop(ui.pop);
      if (ui?.pose) flashPose(ui.pose);
      if (ui?.line) setSpeechLine(ui.line);
      setBusyAction(opts.action);
      try {
        if (isTauriRuntime()) {
          const updated = await api.interactPet(opts);
          onPetChange(updated);
          if (updated.last_interaction_line?.trim()) {
            setSpeechLine(updated.last_interaction_line.trim());
          }
          return updated;
        }
        const updated = applyLocalFallback(pet, opts);
        onPetChange(updated);
        if (updated.last_interaction_line?.trim()) {
          setSpeechLine(updated.last_interaction_line.trim());
        }
        return updated;
      } catch (err) {
        onNotice?.(`伴侣互动失败：${String(err)}`, true);
        return null;
      } finally {
        setBusyAction(null);
      }
    },
    [flashPose, onNotice, onPetChange, pet, spawnPop]
  );

  const handleCareAction = useCallback(
    (action: PetCareAction, custom3DAction?: ThreeAvatarAction) => {
      const meta = PET_INTERACTIONS.find((i) => i.action === action);
      trigger3DAction(custom3DAction ?? mapPetInteractionToAction(action));
      void runPetInteract(
        { action },
        {
          pop: action === "pet" ? "♥ +8 XP" : meta?.vfx ?? "+8 XP",
          pose: meta?.pose ?? "happy",
          line: meta?.fallbackLine,
        }
      );
    },
    [runPetInteract, trigger3DAction]
  );

  const handleSavePersona = useCallback(async () => {
    if (savingPersona) return;
    setSavingPersona(true);
    const cleanedName = nameDraft.trim() || pet.name;
    const cleanedPrompt = customPromptDraft.slice(0, 4000);
    try {
      const updated = await runPetInteract(
        {
          action: "customize",
          name: cleanedName,
          species: speciesDraft,
          personality: personalityDraft,
          customPersonaPrompt: cleanedPrompt,
          skin: skinDraft,
        },
        {
          pop: "设定已保存 ✨",
          pose: "happy",
          line:
            personalityDraft === "custom"
              ? "专属人设已生效，我会按你的设定陪你聊天 ♥"
              : (
                  PET_PERSONALITIES.find((p) => p.id === personalityDraft)
                    ?.sampleLine ?? ""
                ).replace(/[「」]/g, ""),
        }
      );
      if (updated) {
        flashSavedBanner("已保存性格设定并即时生效 ✨");
        onNotice?.(`已保存「${cleanedName}」性格设定 ✨`);
      }
    } finally {
      setSavingPersona(false);
    }
  }, [
    customPromptDraft,
    flashSavedBanner,
    nameDraft,
    onNotice,
    personalityDraft,
    pet.name,
    runPetInteract,
    savingPersona,
    skinDraft,
    speciesDraft,
  ]);

  const handleImportCustomAvatar = useCallback(async () => {
    if (importingAvatar) return;
    if (!isTauriRuntime()) {
      onNotice?.("预览模式暂不支持导入本地 3D / 立绘文件，请在桌面端使用", true);
      return;
    }
    setImportingAvatar(true);
    try {
      const selected = await openFileDialog({
        multiple: false,
        filters: [
          {
            name: "Companion Avatars",
            extensions: [
              "vrm",
              "glb",
              "gltf",
              "png",
              "webp",
              "gif",
              "jpg",
              "jpeg",
              "svg",
            ],
          },
        ],
      });
      const sourcePath = Array.isArray(selected) ? selected[0] : selected;
      if (!sourcePath || typeof sourcePath !== "string") return;

      const imported = await api.importCustomAvatar(sourcePath);
      await refreshCustomAvatars();
      await runPetInteract(
        { action: "customize", customAvatarId: imported.id },
        {
          pop: `已切换 · ${imported.name} ✨`,
          pose: "happy",
          line: `新形象「${imported.name}」已就绪，以后就用这个样子陪你啦 ✨`,
        }
      );
      onNotice?.(`已导入并启用自定义形象「${imported.name}」✨`);
    } catch (err) {
      onNotice?.(`导入自定义形象失败：${String(err)}`, true);
    } finally {
      setImportingAvatar(false);
    }
  }, [importingAvatar, onNotice, runPetInteract]);

  const handleOpenAvatarsFolder = useCallback(async () => {
    if (!isTauriRuntime()) {
      onNotice?.("预览模式暂不支持打开本地形象目录", true);
      return;
    }
    try {
      await api.openAvatarsFolder();
      void refreshCustomAvatars();
    } catch (err) {
      onNotice?.(`打开形象目录失败：${String(err)}`, true);
    }
  }, [onNotice]);

  const handleSelectCustomAvatar = useCallback(
    async (avatar: CustomAvatarDescriptor) => {
      const inferredSpecies = inferSpeciesForCustomAvatar(avatar);
      if (inferredSpecies) {
        setSpeciesDraft(inferredSpecies);
      }
      const updated = await runPetInteract(
        {
          action: "customize",
          ...(inferredSpecies ? { species: inferredSpecies } : {}),
          customAvatarId: avatar.id,
        },
        {
          pop: `${avatar.name} ✨`,
          pose: "happy",
          line: `已切换到形象「${avatar.name}」，怎么样呀？✨`,
        }
      );
      if (updated) {
        onNotice?.(`已切换自定义形象「${avatar.name}」`);
      }
    },
    [onNotice, runPetInteract]
  );

  const handleDeleteCustomAvatar = useCallback(
    async (avatar: Pick<CustomAvatarDescriptor, "id" | "name">) => {
      if (deletingAvatarId) return;
      if (!isTauriRuntime()) return;
      setDeletingAvatarId(avatar.id);
      try {
        await api.deleteCustomAvatar(avatar.id);
        await Promise.all([refreshCustomAvatars(), loadPresetAvatars()]);
        if (pet.custom_avatar_id === avatar.id) {
          await runPetInteract(
            { action: "customize", customAvatarId: "" },
            { pop: "已恢复内置形象" }
          );
        }
        onNotice?.(`已移除形象「${avatar.name}」`);
      } catch (err) {
        onNotice?.(`删除自定义形象失败：${String(err)}`, true);
      } finally {
        setDeletingAvatarId(null);
      }
    },
    [
      deletingAvatarId,
      loadPresetAvatars,
      onNotice,
      pet.custom_avatar_id,
      runPetInteract,
    ]
  );

  const customAvatarIdSet = useMemo(
    () => new Set(customAvatars.map((a) => a.id)),
    [customAvatars]
  );

  const presetAvatarIdSet = useMemo(
    () => new Set(presetAvatars.map((p) => p.id)),
    [presetAvatars]
  );

  const userCustomAvatars = useMemo(
    () => customAvatars.filter((av) => !presetAvatarIdSet.has(av.id)),
    [customAvatars, presetAvatarIdSet]
  );

  const activeSpecies: PetSpecies = pet.species ?? "anime_girl";

  const filteredPresetAvatars = useMemo(() => {
    if (activeSpecies === "anime_girl") {
      return presetAvatars.filter((p) => p.gender === "female");
    }
    if (activeSpecies === "anime_prince") {
      return presetAvatars.filter((p) => p.gender === "male");
    }
    return [];
  }, [activeSpecies, presetAvatars]);

  const speciesAnimalBreeds = useMemo(() => {
    if (activeSpecies === "puppy" || activeSpecies === "kitten") {
      return PET_3D_ANIMAL_BREEDS.filter((b) => b.species === activeSpecies);
    }
    return [];
  }, [activeSpecies]);

  const handleSwitchPresetAvatar = useCallback(
    async (preset: Preset3DAvatar) => {
      if (!customAvatarIdSet.has(preset.id)) {
        void refreshCustomAvatars();
      }
      const syncedSpecies: PetSpecies =
        preset.gender === "male" ? "anime_prince" : "anime_girl";
      setSpeciesDraft(syncedSpecies);
      const updated = await runPetInteract(
        {
          action: "customize",
          species: syncedSpecies,
          customAvatarId: preset.id,
        },
        {
          pop: `${preset.name} ✨`,
          pose: "happy",
          line: `已切换到 3D 形象「${preset.name}」，怎么样呀？✨`,
        }
      );
      if (updated) {
        onNotice?.(`已切换至「${preset.name}」`);
      }
    },
    [customAvatarIdSet, onNotice, runPetInteract]
  );

  const handleInstallPresetAvatar = useCallback(
    async (preset: Preset3DAvatar) => {
      if (installingPresetId) return;
      if (!isTauriRuntime()) {
        onNotice?.("预览模式暂不支持下载 3D 形象，请在桌面端使用", true);
        return;
      }
      setInstallingPresetId(preset.id);
      try {
        const installed = await api.installPreset3dAvatar(preset.id);
        await Promise.all([refreshCustomAvatars(), loadPresetAvatars()]);
        const syncedSpecies: PetSpecies =
          preset.gender === "male" ? "anime_prince" : "anime_girl";
        setSpeciesDraft(syncedSpecies);
        const updated = await runPetInteract(
          {
            action: "customize",
            species: syncedSpecies,
            customAvatarId: installed.id,
          },
          {
            pop: `${preset.name} ✨`,
            pose: "happy",
            line: `新 3D 形象「${preset.name}」已就绪，以后就用这个样子陪你啦 ✨`,
          }
        );
        if (updated) {
          onNotice?.(`已安装并切换至 ${preset.name}`);
        }
      } catch (err) {
        onNotice?.(`下载「${preset.name}」失败：${String(err)}`, true);
      } finally {
        setInstallingPresetId(null);
      }
    },
    [installingPresetId, loadPresetAvatars, onNotice, runPetInteract]
  );

  const handleToggleFloating = useCallback(async () => {
    if (togglingFloat) return;
    const next = !pet.enabled;
    setTogglingFloat(true);
    try {
      if (isTauriRuntime()) {
        const updated = await api.togglePetWindow(next);
        onPetChange(updated);
        onNotice?.(next ? "桌面悬浮陪伴已开启 ✨" : "已收起桌面悬浮陪伴");
      } else {
        onPetChange({ ...pet, enabled: next });
        onNotice?.(
          next
            ? "预览模式：桌面悬浮陪伴仅在桌面端显示"
            : "已关闭桌面悬浮陪伴"
        );
      }
    } catch (err) {
      onNotice?.(`切换桌面悬浮失败：${String(err)}`, true);
    } finally {
      setTogglingFloat(false);
    }
  }, [onNotice, onPetChange, pet, togglingFloat]);

  const handleStageMouseMove = useCallback(
    (e: ReactMouseEvent<HTMLDivElement>) => {
      const rect = stageCardRef.current?.getBoundingClientRect();
      if (!rect) return;
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const dx = (e.clientX - cx) / 80;
      const dy = (e.clientY - cy) / 80;
      setEyeOffset({
        x: Math.max(-3.1, Math.min(3.1, dx * 2.5)),
        y: Math.max(-2.3, Math.min(2.3, dy * 2.1)),
      });
    },
    []
  );

  // Resolved care config & reminder list (falls back cleanly to defaults if backend hasn't populated yet)
  const careConfig: CompanionCareConfig = useMemo(
    () => ({
      ...DEFAULT_COMPANION_CARE,
      ...(pet.care ?? {}),
      remote_bridge: {
        ...DEFAULT_REMOTE_BRIDGE,
        ...(pet.care?.remote_bridge ?? {}),
      },
      voice: resolveVoiceConfig(pet.care?.voice),
    }),
    [pet.care]
  );

  const reminders: CompanionReminder[] = useMemo(() => {
    if (Array.isArray(pet.reminders) && pet.reminders.length > 0) {
      return pet.reminders;
    }
    return DEFAULT_COMPANION_REMINDERS;
  }, [pet.reminders]);

  const preferenceMemories = useMemo(
    () => memories.filter((m) => m.category === "preference"),
    [memories]
  );

  const persistCareUpdate = useCallback(
    async (
      nextCare: CompanionCareConfig,
      nextReminders: CompanionReminder[],
      successMsg?: string
    ) => {
      // Optimistically update local pet state for snappy UX
      const optimistic: PetState = {
        ...pet,
        care: nextCare,
        reminders: nextReminders,
      };
      onPetChange(optimistic);
      setSavingCare(true);
      try {
        if (isTauriRuntime()) {
          const updated = await api.updateCompanionCare(
            nextCare,
            nextReminders
          );
          onPetChange(updated);
        }
        if (successMsg) {
          onNotice?.(successMsg);
        }
      } catch (err) {
        onPetChange(pet);
        onNotice?.(`保存关怀设置失败：${String(err)}`, true);
      } finally {
        setSavingCare(false);
      }
    },
    [onNotice, onPetChange, pet]
  );

  const handleToggleCareField = useCallback(
    (
      field:
        | "proactive_enabled"
        | "use_llm_generation"
        | "macos_notification"
        | "auto_learn_preferences"
        | "screen_context_awareness"
        | "calendar_meeting_alerts"
        | "sentinel_guard_enabled"
        | "skip_permissions"
        | "auto_compact_enabled"
        | "auto_dream_enabled"
        | "auto_backup_after_dream"
        | "daily_plan_prompt_enabled"
    ) => {
      const currentValue =
        field === "daily_plan_prompt_enabled"
          ? careConfig.daily_plan_prompt_enabled ?? true
          : Boolean(careConfig[field]);
      const nextCare: CompanionCareConfig = {
        ...careConfig,
        [field]: !currentValue,
      };
      const toastMsg =
        field === "skip_permissions"
          ? !currentValue
            ? "已开启私人伴侣全自动免审批（--dangerously-skip-permissions），重启后持续生效"
            : "已关闭全自动免审批，恢复常规权限确认"
          : undefined;
      void persistCareUpdate(nextCare, reminders, toastMsg);
    },
    [careConfig, persistCareUpdate, reminders]
  );

  const handleDailyPlanTimeChange = useCallback(
    (timeStr: string) => {
      if (!/^\d{2}:\d{2}$/.test(timeStr)) return;
      const nextCare: CompanionCareConfig = {
        ...careConfig,
        daily_plan_prompt_time: timeStr,
      };
      void persistCareUpdate(nextCare, reminders);
    },
    [careConfig, persistCareUpdate, reminders]
  );

  const handleRefreshDailySchedule = useCallback(async () => {
    if (!isTauriRuntime() || scheduleRefreshing) return;
    setScheduleRefreshing(true);
    try {
      const today = localTodayStr();
      const todayItems = await api.listDailySchedule(today);
      const otherDays = (pet.daily_schedule ?? []).filter(
        (item) => item.date !== today
      );
      onPetChange({
        ...pet,
        daily_schedule: [...otherDays, ...todayItems],
      });
    } catch {
      // ignore background refresh errors
    } finally {
      setScheduleRefreshing(false);
    }
  }, [onPetChange, pet, scheduleRefreshing]);

  const handleTriggerDailyPlanCheckin = useCallback(async () => {
    if (triggeringDailyCheckin) return;
    setTriggeringDailyCheckin(true);
    try {
      const today = localTodayStr();
      if (isTauriRuntime()) {
        const reply = await api.triggerDailyPlanCheckinNow();
        if (reply?.trim()) {
          setSpeechLine(reply.trim());
        }
        const fresh = await api.getPetState().catch(() => null);
        if (fresh) {
          onPetChange(fresh);
        }
        flashPose("happy", 2800);
        spawnPop("已询问今日安排");
        onNotice?.("已发送今日日程询问，可以直接在右侧回复伴侣");
        setLeftTab("interact");
      } else {
        const previewLine =
          "早安呀，今天还没有安排日程呢～打算做些什么？直接告诉我，我帮你记下来并准点提醒 ✨";
        const previewMsg: Message = {
          id: `daily-plan-preview-${Date.now()}`,
          session_id: pet.personal_session_id ?? "personal-agent-preview",
          role: "assistant",
          blocks: [{ type: "text", text: previewLine }],
          created_at: new Date().toISOString(),
        };
        onProactiveMessage?.(previewMsg);
        onPetChange({
          ...pet,
          care: {
            ...careConfig,
            last_daily_plan_asked_date: today,
          },
        });
        setSpeechLine(previewLine);
        flashPose("happy", 2800);
        spawnPop("已询问今日安排");
        onNotice?.("预览模式：已模拟发送今日安排询问");
        setLeftTab("interact");
      }
    } catch (err) {
      onNotice?.(`触发今日日程询问失败：${String(err)}`, true);
    } finally {
      setTriggeringDailyCheckin(false);
    }
  }, [
    careConfig,
    flashPose,
    onNotice,
    onPetChange,
    onProactiveMessage,
    pet,
    spawnPop,
    triggeringDailyCheckin,
  ]);

  const handleAddScheduleItem = useCallback(
    async (e: FormEvent) => {
      e.preventDefault();
      const cleanedTitle = scheduleTitle.trim();
      if (!cleanedTitle || addingSchedule) return;

      const today = localTodayStr();
      const newItem: DailyScheduleItem = {
        id: `sched-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        date: today,
        title: cleanedTitle,
        start_time: scheduleTime.trim() || null,
        end_time: null,
        lead_minutes: scheduleLeadMinutes,
        note: scheduleNote.trim(),
        completed: false,
        reminded_before: false,
        reminded_at_start: false,
        source: "user",
        created_at: new Date().toISOString(),
      };

      setAddingSchedule(true);
      try {
        if (isTauriRuntime()) {
          const updated = await api.upsertDailyScheduleItem(newItem);
          onPetChange(updated);
        } else {
          onPetChange({
            ...pet,
            daily_schedule: [...(pet.daily_schedule ?? []), newItem],
          });
        }
        setScheduleTitle("");
        setScheduleTime("");
        setScheduleNote("");
        onNotice?.(`已添加今日日程「${cleanedTitle}」`);
      } catch (err) {
        onNotice?.(`添加日程失败：${String(err)}`, true);
      } finally {
        setAddingSchedule(false);
      }
    },
    [
      addingSchedule,
      onNotice,
      onPetChange,
      pet,
      scheduleLeadMinutes,
      scheduleNote,
      scheduleTime,
      scheduleTitle,
    ]
  );

  const handleToggleScheduleItem = useCallback(
    async (item: DailyScheduleItem) => {
      if (busyScheduleId === item.id) return;
      const nextCompleted = !item.completed;
      const prevSchedule = pet.daily_schedule ?? [];
      const optimistic = prevSchedule.map((s) =>
        s.id === item.id ? { ...s, completed: nextCompleted } : s
      );
      onPetChange({ ...pet, daily_schedule: optimistic });
      setBusyScheduleId(item.id);
      try {
        if (isTauriRuntime()) {
          const updated = await api.toggleDailyScheduleItem(
            item.id,
            nextCompleted
          );
          onPetChange(updated);
        }
      } catch (err) {
        onPetChange({ ...pet, daily_schedule: prevSchedule });
        onNotice?.(`更新日程状态失败：${String(err)}`, true);
      } finally {
        setBusyScheduleId(null);
      }
    },
    [busyScheduleId, onNotice, onPetChange, pet]
  );

  const handleDeleteScheduleItem = useCallback(
    async (id: string) => {
      if (busyScheduleId === id) return;
      const prevSchedule = pet.daily_schedule ?? [];
      const filtered = prevSchedule.filter((s) => s.id !== id);
      onPetChange({ ...pet, daily_schedule: filtered });
      setBusyScheduleId(id);
      try {
        if (isTauriRuntime()) {
          const updated = await api.deleteDailyScheduleItem(id);
          onPetChange(updated);
        }
        onNotice?.("已删除该日程");
      } catch (err) {
        onPetChange({ ...pet, daily_schedule: prevSchedule });
        onNotice?.(`删除日程失败：${String(err)}`, true);
      } finally {
        setBusyScheduleId(null);
      }
    },
    [busyScheduleId, onNotice, onPetChange, pet]
  );

  const handleDictateSchedule = useCallback(() => {
    const prompt = "帮我记一下今天的日程：";
    if (onPrefillComposer) {
      onPrefillComposer(prompt);
    } else if (onAskClipboardText) {
      onAskClipboardText(prompt);
    }
    setLeftTab("interact");
  }, [onAskClipboardText, onPrefillComposer]);

  const handleUpdateCareNumber = useCallback(
    (
      field:
        | "compact_interval_hours"
        | "compact_message_threshold"
        | "dream_interval_hours",
      value: number
    ) => {
      if (!Number.isFinite(value) || value <= 0) return;
      const nextCare: CompanionCareConfig = {
        ...careConfig,
        [field]: Math.round(value),
      };
      void persistCareUpdate(nextCare, reminders);
    },
    [careConfig, persistCareUpdate, reminders]
  );

  const handleAskClipboard = useCallback(async () => {
    if (readingClipboard) return;
    setReadingClipboard(true);
    try {
      let clip = "";
      if (isTauriRuntime()) {
        clip = await api.readClipboardForCompanion();
      } else if (navigator.clipboard?.readText) {
        clip = await navigator.clipboard.readText();
      } else {
        onNotice?.("剪贴板读取仅在桌面端运行时可用");
        return;
      }
      const trimmed = clip.trim();
      if (!trimmed) {
        onNotice?.("剪贴板里暂时没有文本内容");
        return;
      }
      const bounded =
        trimmed.length > 4000 ? `${trimmed.slice(0, 4000)}\n…（已截断）` : trimmed;
      const prompt = `帮我看看剪贴板里的这段内容：\n\n${bounded}`;
      if (onAskClipboardText) {
        onAskClipboardText(prompt);
        spawnPop("已读取剪贴板");
      } else {
        onNotice?.("已读取剪贴板内容");
      }
    } catch (err) {
      onNotice?.(`读取剪贴板失败：${String(err)}`, true);
    } finally {
      setReadingClipboard(false);
    }
  }, [onAskClipboardText, onNotice, readingClipboard, spawnPop]);

  const handleFetchCalendarEvents = useCallback(async () => {
    if (calendarLoading) return;
    setCalendarOpen(true);
    setCalendarLoading(true);
    setCalendarError(null);
    try {
      if (isTauriRuntime()) {
        const events = await api.getMacosCalendarEvents(2);
        setCalendarEvents(events);
        setCalendarLoaded(true);
      } else {
        setCalendarEvents([]);
        setCalendarLoaded(true);
        setCalendarError("预览模式：macOS 日历读取仅在桌面端运行时可用。");
      }
    } catch (err) {
      setCalendarError(`读取日历失败：${String(err)}`);
    } finally {
      setCalendarLoading(false);
    }
  }, [calendarLoading]);

  const handleSaveAndTestBridge = useCallback(async () => {
    if (testingBridge) return;
    setTestingBridge(true);
    setBridgeStatus(null);
    const nextCare: CompanionCareConfig = {
      ...careConfig,
      remote_bridge: { ...bridgeDraft },
    };
    try {
      await persistCareUpdate(nextCare, reminders);
      if (isTauriRuntime()) {
        const res = await api.testRemoteBridge();
        setBridgeStatus(res || "远程离线通道连接正常 ✓");
        onNotice?.("已保存并测试远程离线通道");
      } else {
        setBridgeStatus("预览模式：已保存配置（通道测试仅在桌面端运行时可用）。");
      }
    } catch (err) {
      const msg = `通道测试失败：${String(err)}`;
      setBridgeStatus(msg);
      onNotice?.(msg, true);
    } finally {
      setTestingBridge(false);
    }
  }, [bridgeDraft, careConfig, onNotice, persistCareUpdate, reminders, testingBridge]);

  const handleRunMaintenanceNow = useCallback(async () => {
    if (runningMaintenance) return;
    setRunningMaintenance(true);
    try {
      if (isTauriRuntime()) {
        const report = await api.runCompanionMaintenanceNow({
          compact: true,
          dream: true,
          backup: true,
        });
        setMaintenanceReport(report);
        const [freshPet] = await Promise.all([
          api.getPetState().catch(() => null),
          loadDiaryEntries(),
          onRefreshMemories ? Promise.resolve(onRefreshMemories()) : Promise.resolve(),
        ]);
        if (freshPet) {
          onPetChange(freshPet);
        }
        await onMaintenanceDone?.(report);
        onNotice?.(report.summary || "伴侣做梦、压缩与云端备份已完成");
      } else {
        const mock: CompanionMaintenanceReport = {
          dreamed: true,
          promoted_memories: 1,
          compacted: true,
          archived_messages: 12,
          remaining_messages: 14,
          backed_up_cloud: false,
          backup_summary: "预览模式未配置坚果云",
          diary_entry_id: null,
          summary: "预览模式：已完成模拟做梦整理与上下文压缩。",
        };
        setMaintenanceReport(mock);
        onNotice?.(mock.summary);
      }
    } catch (err) {
      onNotice?.(`整理与备份失败：${String(err)}`, true);
    } finally {
      setRunningMaintenance(false);
    }
  }, [
    loadDiaryEntries,
    onMaintenanceDone,
    onNotice,
    onPetChange,
    onRefreshMemories,
    runningMaintenance,
  ]);

  const handleGenerateDiaryToday = useCallback(async () => {
    if (generatingDiary) return;
    setGeneratingDiary(true);
    try {
      if (isTauriRuntime()) {
        const entry = await api.generateCompanionDiaryToday();
        setDiaryEntries((prev) => {
          const rest = prev.filter((item) => item.id !== entry.id);
          return [entry, ...rest];
        });
        onNotice?.("已生成今日伴侣手账 ✨");
      } else {
        const now = new Date().toISOString();
        const previewEntry: DreamDiaryEntry = {
          id: `preview-diary-${Date.now()}`,
          swept_at: now,
          light_staged: 2,
          rem_themes: ["日常陪伴", "偏好记忆"],
          deep_promoted: 1,
          deep_merged: 0,
          deep_skipped: 0,
          narrative:
            "今天陪你梳理了手头的工作节奏，记下了新的沟通偏好，希望明天也能安安静静陪在你身旁。",
        };
        setDiaryEntries((prev) => [previewEntry, ...prev]);
        onNotice?.("预览模式：已生成今日手账示例");
      }
    } catch (err) {
      onNotice?.(`生成今日手账失败：${String(err)}`, true);
    } finally {
      setGeneratingDiary(false);
    }
  }, [generatingDiary, onNotice]);

  const handleSaveDiaryNote = useCallback(
    async (entryId: string) => {
      const cleaned = editingDiaryDraft.trim();
      if (!cleaned || savingDiaryId) return;
      setSavingDiaryId(entryId);
      try {
        if (isTauriRuntime()) {
          const updated = await api.saveDiaryEntryNote(entryId, cleaned);
          setDiaryEntries((prev) =>
            prev.map((item) => (item.id === updated.id ? updated : item))
          );
        } else {
          setDiaryEntries((prev) =>
            prev.map((item) =>
              item.id === entryId ? { ...item, narrative: cleaned } : item
            )
          );
        }
        setEditingDiaryId(null);
        setEditingDiaryDraft("");
        onNotice?.("手账已保存");
      } catch (err) {
        onNotice?.(`保存手账失败：${String(err)}`, true);
      } finally {
        setSavingDiaryId(null);
      }
    },
    [editingDiaryDraft, onNotice, savingDiaryId]
  );

  const handleCadenceChange = useCallback(
    (cadence: ProactiveCadence) => {
      if (careConfig.cadence === cadence) return;
      void persistCareUpdate({ ...careConfig, cadence }, reminders);
    },
    [careConfig, persistCareUpdate, reminders]
  );

  const handleQuietHourChange = useCallback(
    (which: "quiet_start_hour" | "quiet_end_hour", hour: number) => {
      const clamped = Math.max(0, Math.min(23, Math.floor(hour)));
      void persistCareUpdate({ ...careConfig, [which]: clamped }, reminders);
    },
    [careConfig, persistCareUpdate, reminders]
  );

  const handleToggleReminder = useCallback(
    (id: string) => {
      const nextReminders = reminders.map((r) =>
        r.id === id ? { ...r, enabled: !r.enabled } : r
      );
      void persistCareUpdate(careConfig, nextReminders);
    },
    [careConfig, persistCareUpdate, reminders]
  );

  const handleUpdateReminderInterval = useCallback(
    (id: string, minutes: number) => {
      const safe = Math.max(5, Math.min(720, Math.round(minutes || 60)));
      const nextReminders = reminders.map((r) =>
        r.id === id ? { ...r, interval_minutes: safe } : r
      );
      void persistCareUpdate(careConfig, nextReminders);
    },
    [careConfig, persistCareUpdate, reminders]
  );

  const handleUpdateReminderDailyTime = useCallback(
    (id: string, dailyTime: string) => {
      if (!/^\d{2}:\d{2}$/.test(dailyTime)) return;
      const nextReminders = reminders.map((r) =>
        r.id === id ? { ...r, daily_time: dailyTime } : r
      );
      void persistCareUpdate(careConfig, nextReminders);
    },
    [careConfig, persistCareUpdate, reminders]
  );

  const handleDeleteReminder = useCallback(
    async (reminderId: string) => {
      const prevReminders = reminders;
      const filtered = reminders.filter((r) => r.id !== reminderId);
      onPetChange({ ...pet, care: careConfig, reminders: filtered });
      try {
        if (isTauriRuntime()) {
          const updated = await api.deleteCompanionReminder(reminderId);
          onPetChange(updated);
        }
        onNotice?.("已删除自定义提醒");
      } catch (err) {
        onPetChange({ ...pet, care: careConfig, reminders: prevReminders });
        onNotice?.(`删除提醒失败：${String(err)}`, true);
      }
    },
    [careConfig, onNotice, onPetChange, pet, reminders]
  );

  const handleAddReminder = useCallback(
    async (e: FormEvent) => {
      e.preventDefault();
      const title = newReminderTitle.trim();
      if (!title || addingReminder) return;

      const parsedMins = Math.max(
        1,
        Math.min(1440, Math.round(Number(newReminderMinutes) || 30))
      );

      setAddingReminder(true);
      try {
        if (isTauriRuntime()) {
          const updated = await api.addCompanionReminder({
            title,
            kind: "custom",
            delayMinutes: newReminderMode === "delay" ? parsedMins : null,
            intervalMinutes: newReminderMode === "interval" ? parsedMins : null,
            dailyTime: newReminderMode === "daily" ? newReminderTime : null,
            note: title,
          });
          onPetChange(updated);
        } else {
          const fireAt =
            newReminderMode === "delay"
              ? new Date(Date.now() + parsedMins * 60 * 1000).toISOString()
              : null;
          const nextItem: CompanionReminder = {
            id: `custom-${Date.now()}`,
            title,
            kind: "custom",
            enabled: true,
            interval_minutes:
              newReminderMode === "interval" ? parsedMins : null,
            daily_time: newReminderMode === "daily" ? newReminderTime : null,
            fire_at: fireAt,
            note: title,
            last_fired_at: null,
          };
          onPetChange({
            ...pet,
            care: careConfig,
            reminders: [...reminders, nextItem],
          });
        }
        setNewReminderTitle("");
        onNotice?.(`已添加提醒「${title}」`);
      } catch (err) {
        onNotice?.(`添加提醒失败：${String(err)}`, true);
      } finally {
        setAddingReminder(false);
      }
    },
    [
      addingReminder,
      careConfig,
      newReminderMinutes,
      newReminderMode,
      newReminderTime,
      newReminderTitle,
      onNotice,
      onPetChange,
      pet,
      reminders,
    ]
  );

  const handleTriggerProactive = useCallback(
    async (kind: CompanionReminderKind, customHint?: string | null) => {
      if (triggeringKind) return;
      setTriggeringKind(kind);
      try {
        if (isTauriRuntime()) {
          const msg = await api.triggerCompanionProactiveNow(
            kind,
            customHint ?? null
          );
          onProactiveMessage?.(msg);
          const firstText = msg.blocks
            .filter(
              (b): b is { type: "text"; text: string } => b.type === "text"
            )
            .map((b) => b.text.trim())
            .filter(Boolean)
            .join(" ");
          if (firstText) {
            setSpeechLine(firstText);
          }
          flashPose(kind === "night" ? "sleeping" : "happy", 3200);
          spawnPop("主动推送 ✓");
          onNotice?.("已触发伴侣主动推送");
        } else {
          const text = buildPreviewProactiveLine(pet.name, kind, customHint);
          const previewMsg: Message = {
            id: `proactive-preview-${Date.now()}`,
            session_id: pet.personal_session_id ?? "personal-agent-preview",
            role: "assistant",
            blocks: [{ type: "text", text }],
            created_at: new Date().toISOString(),
          };
          onProactiveMessage?.(previewMsg);
          setSpeechLine(text);
          flashPose(kind === "night" ? "sleeping" : "happy", 3200);
          spawnPop("主动推送 ✓");
          onNotice?.("预览模式：已模拟伴侣主动推送");
        }
      } catch (err) {
        onNotice?.(`触发主动推送失败：${String(err)}`, true);
      } finally {
        setTriggeringKind(null);
      }
    },
    [
      flashPose,
      onNotice,
      onProactiveMessage,
      pet.name,
      pet.personal_session_id,
      spawnPop,
      triggeringKind,
    ]
  );

  const handleAddPreference = useCallback(
    async (e: FormEvent) => {
      e.preventDefault();
      const content = prefDraft.trim();
      if (!content || addingPref) return;
      setAddingPref(true);
      try {
        if (isTauriRuntime()) {
          const created = await api.addMemory(
            "preference",
            content,
            ["companion", "preference"],
            4
          );
          if (onRefreshMemories) {
            await onRefreshMemories();
          } else {
            onLocalAddMemory?.(created);
          }
        } else {
          const now = new Date().toISOString();
          onLocalAddMemory?.({
            id: `pref-${Date.now()}`,
            category: "preference",
            content,
            tags: ["companion", "preference"],
            importance: 4,
            created_at: now,
            updated_at: now,
          });
        }
        setPrefDraft("");
        onNotice?.("已记入伴侣偏好记忆");
      } catch (err) {
        onNotice?.(`添加偏好失败：${String(err)}`, true);
      } finally {
        setAddingPref(false);
      }
    },
    [addingPref, onLocalAddMemory, onNotice, onRefreshMemories, prefDraft]
  );

  const handleDeletePreference = useCallback(
    async (id: string) => {
      if (deletingPrefId) return;
      setDeletingPrefId(id);
      try {
        if (isTauriRuntime()) {
          await api.deleteMemory(id);
          if (onRefreshMemories) {
            await onRefreshMemories();
          } else {
            onLocalDeleteMemory?.(id);
          }
        } else {
          onLocalDeleteMemory?.(id);
        }
      } catch (err) {
        onNotice?.(`删除偏好失败：${String(err)}`, true);
      } finally {
        setDeletingPrefId(null);
      }
    },
    [deletingPrefId, onLocalDeleteMemory, onNotice, onRefreshMemories]
  );

  const stage = petEvolutionStage(pet.level);
  const bond = petBondTier(pet.affection);
  const emotionMeta = PET_EMOTIONS[pet.emotion ?? "happy"] ?? PET_EMOTIONS.happy;
  const personalityMeta =
    PET_PERSONALITIES.find((p) => p.id === pet.personality) ??
    PET_PERSONALITIES[0];
  const personalityPillLabel =
    pet.personality === "custom" ? "自定义人设" : personalityMeta.label;
  const effectivePose: PetMoodPose =
    tempPose ?? (pet.hunger < 35 && livePose === "idle" ? "hungry" : livePose);

  const orderedInteractions = CARE_ORDER.map(
    (act) => PET_INTERACTIONS.find((i) => i.action === act)!
  ).filter(Boolean);

  const enabledReminderCount = reminders.filter((r) => r.enabled).length;

  const todayDateStr = localTodayStr();
  const todayScheduleItems = useMemo(
    () =>
      sortDailySchedule(
        (pet.daily_schedule ?? []).filter((item) => item.date === todayDateStr)
      ),
    [pet.daily_schedule, todayDateStr]
  );
  const completedScheduleCount = useMemo(
    () => todayScheduleItems.filter((item) => item.completed).length,
    [todayScheduleItems]
  );
  const totalScheduleCount = todayScheduleItems.length;
  const dailyPlanPromptEnabled = careConfig.daily_plan_prompt_enabled ?? true;
  const dailyPlanPromptTime = careConfig.daily_plan_prompt_time ?? "09:30";

  const scheduleTabSyncedRef = useRef(false);
  useEffect(() => {
    if (leftTab !== "schedule") {
      scheduleTabSyncedRef.current = false;
      return;
    }
    if (scheduleTabSyncedRef.current) return;
    scheduleTabSyncedRef.current = true;
    if (isTauriRuntime()) {
      void handleRefreshDailySchedule();
      if (!calendarLoaded && !calendarLoading) {
        void handleFetchCalendarEvents();
      }
    }
  }, [
    calendarLoaded,
    calendarLoading,
    handleFetchCalendarEvents,
    handleRefreshDailySchedule,
    leftTab,
  ]);

  const isPersonaDirty =
    nameDraft.trim() !== pet.name ||
    speciesDraft !== (pet.species ?? "anime_girl") ||
    skinDraft !== (pet.skin ?? "terracotta") ||
    personalityDraft !== (pet.personality ?? "warm") ||
    customPromptDraft !== (pet.custom_persona_prompt ?? "");

  return (
    <div
      ref={rootContainerRef}
      className="relative flex-1 min-w-0 min-h-0 flex overflow-hidden bg-gradient-to-br from-[#FFF9F6]/70 via-[var(--bg-main)] to-[#FDF4EE]/55 dark:from-[#26201E]/65 dark:via-[var(--bg-main)] dark:to-[#1E1B1A]/60"
    >
      {/* Click-outside backdrop when companion studio opens as a slide-over drawer on narrow/workbench widths */}
      {stageOpen && isOverlayDrawer && (
        <div
          onClick={() => setStageOpen(false)}
          className="absolute inset-0 z-20 bg-black/18 backdrop-blur-[1px] transition-opacity"
        />
      )}

      {/* LEFT COMPANION STAGE & PERSONA STUDIO COLUMN (kept mounted via CSS hidden so 3D VRM stays warm & pauses RAF instead of reloading) */}
      <aside
        className={`${
          !stageOpen
            ? "hidden"
            : isOverlayDrawer
            ? "absolute inset-y-0 left-0 z-30 w-[316px] max-w-[92%] shadow-2xl flex flex-col"
            : "w-[316px] shrink-0 flex flex-col"
        } h-full border-r border-[var(--border-subtle)]/90 bg-[var(--bg-sidebar)]/96 backdrop-blur-md overflow-hidden`}
      >
          {/* Top 5-Tab Compact Pill Switcher: 陪伴 / 日程 / 关怀 / 记忆手账 / 性格 */}
          <div className="shrink-0 px-2 pt-3 pb-2 border-b border-[var(--border-subtle)]/70">
            <div className="flex items-center gap-0.5 p-0.5 rounded-xl bg-[var(--bg-subtle)]/90">
              <button
                type="button"
                onClick={() => setLeftTab("interact")}
                className={`flex-1 min-w-0 inline-flex items-center justify-center gap-0.5 py-1.5 px-1 rounded-lg text-[10.5px] font-medium whitespace-nowrap transition-all cursor-pointer ${
                  leftTab === "interact"
                    ? "bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-2xs"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                <Heart className="w-3 h-3 text-[#D97757] shrink-0" />
                <span>陪伴</span>
              </button>
              <button
                type="button"
                onClick={() => setLeftTab("schedule")}
                className={`relative flex-1 min-w-0 inline-flex items-center justify-center gap-0.5 py-1.5 px-1 rounded-lg text-[10.5px] font-medium whitespace-nowrap transition-all cursor-pointer ${
                  leftTab === "schedule"
                    ? "bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-2xs"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                <CalendarCheck className="w-3 h-3 text-[#D97757] shrink-0" />
                <span>日程</span>
                {totalScheduleCount > completedScheduleCount && (
                  <span className="w-1.5 h-1.5 rounded-full bg-[#D97757] shrink-0" />
                )}
              </button>
              <button
                type="button"
                onClick={() => setLeftTab("care")}
                className={`relative flex-1 min-w-0 inline-flex items-center justify-center gap-0.5 py-1.5 px-1 rounded-lg text-[10.5px] font-medium whitespace-nowrap transition-all cursor-pointer ${
                  leftTab === "care"
                    ? "bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-2xs"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                <Bell className="w-3 h-3 text-[#D97757] shrink-0" />
                <span>关怀</span>
                {careConfig.proactive_enabled && (
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-500/85 shrink-0" />
                )}
              </button>
              <button
                type="button"
                onClick={() => setLeftTab("journal")}
                className={`relative shrink-0 inline-flex items-center justify-center gap-0.5 py-1.5 px-1.5 rounded-lg text-[10.5px] font-medium whitespace-nowrap transition-all cursor-pointer ${
                  leftTab === "journal"
                    ? "bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-2xs"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                <BookOpen className="w-3 h-3 text-[#D97757] shrink-0" />
                <span>记忆手账</span>
              </button>
              <button
                type="button"
                onClick={() => setLeftTab("persona")}
                className={`relative flex-1 min-w-0 inline-flex items-center justify-center gap-0.5 py-1.5 px-1 rounded-lg text-[10.5px] font-medium whitespace-nowrap transition-all cursor-pointer ${
                  leftTab === "persona"
                    ? "bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-2xs"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                <Wand2 className="w-3 h-3 text-[#D97757] shrink-0" />
                <span>性格</span>
                {(pet.personality === "custom" || isPersonaDirty) && (
                  <span className="w-1.5 h-1.5 rounded-full bg-[#D97757] shrink-0" />
                )}
              </button>
            </div>
          </div>

          {/* TAB 1: HERO INTERACTIVE PORTRAIT + 8 INTERACTIONS + VITALS & MEMORY (kept mounted via CSS hidden to avoid tearing down 3D WebGL context) */}
          <div
            className={
              leftTab === "interact"
                ? "flex-1 min-h-0 overflow-y-auto p-3 space-y-3"
                : "hidden"
            }
          >
              {/* 1. Hero Interactive Portrait Card */}
              <div
                ref={stageCardRef}
                onMouseMove={handleStageMouseMove}
                onMouseLeave={() => setEyeOffset({ x: 0, y: 0 })}
                className="relative rounded-2xl border border-[#E8CFC2]/70 dark:border-[#D97757]/22 bg-gradient-to-b from-[#FFF6F1] via-[#FFFBF8] to-[#F9ECE4] dark:from-[#2B2220] dark:via-[#231F1E] dark:to-[#1C1918] p-3.5 flex flex-col items-center overflow-hidden shadow-2xs"
              >
                {/* Ambient radial aura */}
                <div
                  className="pointer-events-none absolute -top-10 left-1/2 -translate-x-1/2 w-56 h-56 rounded-full opacity-55 dark:opacity-35 blur-2xl"
                  style={{
                    background:
                      "radial-gradient(circle, rgba(217,119,87,0.34) 0%, rgba(244,162,158,0.16) 48%, rgba(217,119,87,0) 76%)",
                  }}
                />

                {/* Top Status Pills: Emotion + Avatar Library + Personality */}
                <div className="relative z-10 w-full flex items-center justify-between gap-1.5 mb-2">
                  <span
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10.5px] font-medium backdrop-blur-xs shrink-0 ${emotionMeta.pillClass}`}
                  >
                    <span>{emotionMeta.glyph}</span>
                    <span>{emotionMeta.label}</span>
                  </span>
                  <div className="flex items-center gap-1 min-w-0">
                    {onOpenAvatarLibrary && (
                      <button
                        type="button"
                        onClick={onOpenAvatarLibrary}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#D97757]/14 hover:bg-[#D97757]/24 border border-[#D97757]/35 text-[10.5px] font-medium text-[#B95738] dark:text-[#F09A7B] transition-colors cursor-pointer shrink-0"
                        title="打开 3D 形象库（DeepSeek / Qwen / Kimi / Codex / Claude / GLM / 文心一言 / 豆包）"
                      >
                        <Sparkles className="w-2.5 h-2.5 shrink-0" />
                        <span>形象库</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setLeftTab("persona")}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[var(--bg-elevated)]/85 hover:bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[10.5px] text-[var(--text-secondary)] hover:text-[var(--accent)] transition-colors cursor-pointer truncate max-w-[100px]"
                      title="点击编辑性格与 System Setting"
                    >
                      <span className="truncate">{personalityPillLabel}</span>
                    </button>
                  </div>
                </div>

                {/* Live Speech Bubble */}
                <div className="relative z-10 w-full px-3 py-1.5 rounded-xl bg-[var(--bg-elevated)]/92 border border-[#D97757]/22 shadow-2xs text-[11.5px] text-[var(--text-primary)] text-center leading-snug mb-1">
                  <span className="line-clamp-2">{speechLine}</span>
                  <span className="absolute left-1/2 -bottom-1.5 -translate-x-1/2 w-2.5 h-2.5 rotate-45 bg-[var(--bg-elevated)]/92 border-r border-b border-[#D97757]/22" />
                </div>

                {/* Clickable 188px Live Portrait */}
                <button
                  type="button"
                  onClick={() =>
                    handleCareAction("pet", nextClickReactionAction())
                  }
                  className="relative z-10 mt-0.5 cursor-pointer focus:outline-none group"
                  title="点击与伴侣互动（触发随机 3D 动作 · ♥ +8 XP）"
                >
                  {pops.map((p) => (
                    <span
                      key={p.id}
                      className="pet-popup pointer-events-none absolute top-1 left-1/2 z-20 whitespace-nowrap px-2.5 py-0.5 rounded-full bg-gradient-to-r from-rose-500 to-[#D97757] text-white text-[11px] font-semibold shadow-md"
                    >
                      {p.text}
                    </span>
                  ))}
                  <div className="transition-transform duration-200 group-hover:scale-[1.03] group-active:scale-[0.97] drop-shadow-[0_12px_22px_rgba(180,96,68,0.16)]">
                    <PetAvatar
                      pet={pet}
                      pose={effectivePose}
                      size={188}
                      eyeOffset={eyeOffset}
                      animate={stageOpen && leftTab === "interact"}
                      action={avatarAction}
                      actionNonce={avatarActionNonce}
                      autoMotionCadence={autoMotionCadence}
                      onAutonomousAction={(act) => {
                        const meta = THREE_AVATAR_ACTIONS.find(
                          (a) => a.id === act
                        );
                        if (meta) {
                          spawnPop(`${meta.emoji} ${meta.label}`);
                        }
                        if (!isStreaming) {
                          setSpeechLine(
                            getAutonomousActionLine(act, pet.personality)
                          );
                        }
                      }}
                    />
                  </div>
                </button>

                {/* Portable 3D Motion Pack Switcher + Quick Action Chips */}
                <div className="relative z-10 w-full mt-1 mb-0.5 space-y-1.5">
                  <div className="flex items-center justify-center gap-1">
                    {MOTION_PACKS.map((pack) => (
                      <button
                        key={pack.id}
                        type="button"
                        onClick={() => setMotionPack(pack.id)}
                        className={`px-1.5 py-0.5 rounded-md text-[9.5px] font-medium transition-colors cursor-pointer ${
                          motionPack === pack.id
                            ? "bg-[#D97757]/16 text-[#D97757] border border-[#D97757]/35"
                            : "text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] border border-transparent"
                        }`}
                        title={`${pack.label} · ${pack.description}`}
                      >
                        {pack.emoji} {pack.label.slice(0, 2)}
                      </button>
                    ))}
                  </div>
                  <div className="w-full flex items-center justify-center flex-wrap gap-1">
                    {THREE_AVATAR_ACTIONS.filter(
                      (act) => act.pack === motionPack
                    ).map((act) => (
                      <button
                        key={act.id}
                        type="button"
                        onClick={() => {
                          trigger3DAction(act.id);
                          spawnPop(`${act.emoji} ${act.label}`);
                        }}
                        className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full border text-[10px] transition-colors cursor-pointer ${
                          avatarAction === act.id
                            ? "bg-[#D97757]/15 border-[#D97757]/50 text-[#D97757] font-medium"
                            : "bg-[var(--bg-elevated)]/85 hover:bg-[#D97757]/12 border-[var(--border-subtle)] hover:border-[#D97757]/40 text-[var(--text-secondary)] hover:text-[#D97757]"
                        }`}
                        title={act.description}
                      >
                        <span>{act.emoji}</span>
                        <span>{act.label}</span>
                      </button>
                    ))}
                  </div>
                  <div className="flex items-center justify-center gap-1 pt-0.5">
                    <span className="text-[9.5px] text-[var(--text-muted)] mr-0.5">
                      随机互动:
                    </span>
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
                            : "bg-[var(--bg-elevated)]/85 text-[var(--text-muted)] border border-[var(--border-subtle)] hover:text-[var(--text-primary)]"
                        }`}
                        title={c.hint}
                      >
                        {c.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Bond Tier Progress Strip inside Portrait Card */}
                <div className="relative z-10 w-full mt-1 pt-2.5 border-t border-[#D97757]/15">
                  <div className="flex items-center justify-between text-[11px] mb-1">
                    <span className="font-semibold text-rose-600 dark:text-rose-400 inline-flex items-center gap-1">
                      <Heart className="w-3 h-3 fill-current" />
                      <span>羁绊 · {bond.tier}</span>
                    </span>
                    <span className="font-code text-[10.5px] text-[var(--text-muted)] tabular-nums">
                      Lv.{pet.level} · {Math.round(pet.affection ?? 0)}/{bond.nextAt}
                    </span>
                  </div>
                  <div className="h-1.5 rounded-full bg-[var(--bg-subtle)]/90 overflow-hidden">
                    <div
                      className="h-full rounded-full bg-gradient-to-r from-pink-400 via-rose-400 to-[#D97757] transition-all duration-500"
                      style={{ width: `${bond.pct}%` }}
                    />
                  </div>
                  <div className="flex items-center justify-between text-[9.5px] text-[var(--text-muted)] mt-1">
                    <span>初遇 → 灵魂搭档</span>
                    <span>{stage.title}</span>
                  </div>
                </div>
              </div>

              {/* Quiet 1-line Daily Schedule Strip */}
              <button
                type="button"
                onClick={() => setLeftTab("schedule")}
                className="w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/85 hover:bg-[var(--bg-elevated)] hover:border-[#D97757]/40 transition-colors cursor-pointer text-left"
                title="查看或安排今日日程"
              >
                <span className="inline-flex items-center gap-1.5 min-w-0">
                  <CalendarCheck className="w-3.5 h-3.5 text-[#D97757] shrink-0" />
                  <span className="text-[11px] font-medium text-[var(--text-primary)] truncate tabular-nums">
                    {totalScheduleCount > 0
                      ? `今日日程 · 已完成 ${completedScheduleCount}/${totalScheduleCount}`
                      : "今日尚未安排日程 · 去排一下"}
                  </span>
                </span>
                <ChevronRight className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
              </button>

              {/* 2. Quick 8-Interaction Strip (4x2 Compact Grid) */}
              <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/85 p-2.5">
                <div className="flex items-center justify-between mb-2 px-0.5">
                  <span className="text-[11px] font-semibold text-[var(--text-secondary)]">
                    快捷互动
                  </span>
                  <span className="text-[10px] text-[var(--text-muted)]">
                    点击实时反馈表情
                  </span>
                </div>
                <div className="grid grid-cols-4 gap-1.5">
                  {orderedInteractions.map((item) => (
                    <button
                      key={item.action}
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => handleCareAction(item.action)}
                      className="flex flex-col items-center justify-center gap-0.5 py-2 px-1 rounded-xl border border-[var(--border-subtle)]/85 bg-[var(--bg-card)] hover:bg-[var(--accent-soft)] hover:border-[#D97757]/40 transition-all cursor-pointer disabled:opacity-50 active:scale-95"
                      title={`${item.label} · ${item.hint}`}
                    >
                      <span className="text-[14px] leading-none">
                        {item.glyph}
                      </span>
                      <span className="text-[10.5px] font-medium text-[var(--text-primary)] leading-tight mt-0.5">
                        {item.shortLabel}
                      </span>
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  disabled={readingClipboard}
                  onClick={() => void handleAskClipboard()}
                  className="mt-2 w-full inline-flex items-center justify-center gap-1.5 py-1.5 px-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] hover:bg-[var(--accent-soft)] hover:border-[#D97757]/45 text-[11px] font-medium text-[var(--text-primary)] transition-colors cursor-pointer disabled:opacity-55"
                  title="读取 macOS 剪贴板文本并快速向伴侣提问"
                >
                  {readingClipboard ? (
                    <Loader2 className="w-3.5 h-3.5 text-[#D97757] animate-spin" />
                  ) : (
                    <Clipboard className="w-3.5 h-3.5 text-[#D97757]" />
                  )}
                  <span>{readingClipboard ? "正在读取剪贴板…" : "读剪贴板问她"}</span>
                </button>
              </div>

              {/* 3. Compact Vitals & Hermes/OpenClaw Memory Status */}
              <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/85 p-3 space-y-2.5">
                {/* 3 Mini Vital Bars */}
                <div className="grid grid-cols-3 gap-2">
                  {[
                    {
                      label: "心情",
                      value: pet.mood,
                      color: "from-rose-400 to-[#D97757]",
                    },
                    {
                      label: "饱食",
                      value: pet.hunger,
                      color: "from-amber-400 to-amber-500",
                    },
                    {
                      label: "精力",
                      value: pet.energy,
                      color: "from-emerald-400 to-emerald-500",
                    },
                  ].map((vital) => (
                    <div
                      key={vital.label}
                      className="rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)]/70 px-2 py-1.5"
                    >
                      <div className="flex items-center justify-between text-[10px] mb-1">
                        <span className="text-[var(--text-muted)]">
                          {vital.label}
                        </span>
                        <span className="font-code font-semibold tabular-nums text-[var(--text-primary)]">
                          {Math.round(vital.value)}
                        </span>
                      </div>
                      <div className="h-1.5 rounded-full bg-[var(--bg-subtle)] overflow-hidden">
                        <div
                          className={`h-full rounded-full bg-gradient-to-r ${vital.color} transition-all duration-400`}
                          style={{
                            width: `${Math.max(0, Math.min(100, vital.value))}%`,
                          }}
                        />
                      </div>
                    </div>
                  ))}
                </div>

                {/* Persistent Single-Session Memory & Auto-Compaction Status */}
                <div className="rounded-xl bg-[var(--bg-card)]/90 border border-[var(--border-subtle)]/80 px-2.5 py-2 space-y-1.5">
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="inline-flex items-center gap-1 text-[10.5px] font-medium text-[#B95738] dark:text-[#F09A7B]">
                      <Brain className="w-3 h-3 shrink-0" />
                      <span>持久单会话 · Memory + 自动压缩</span>
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-[10.5px] text-[var(--text-secondary)]">
                    <button
                      type="button"
                      onClick={() => onOpenMemory?.()}
                      disabled={!onOpenMemory}
                      className="hover:text-[var(--accent)] transition-colors cursor-pointer disabled:cursor-default tabular-nums"
                      title="查看长期记忆库"
                    >
                      {memoryCount} 条长期记忆
                    </button>
                    <span className="text-[var(--text-muted)] tabular-nums">
                      累计陪伴 {turnsCompleted} 轮
                    </span>
                  </div>
                </div>

                {/* Quick Toggle: Floating Desktop Companion */}
                <button
                  type="button"
                  role="switch"
                  aria-checked={pet.enabled}
                  disabled={togglingFloat}
                  onClick={() => void handleToggleFloating()}
                  className={`w-full flex items-center justify-between px-3 py-2 rounded-xl border text-xs font-medium transition-all cursor-pointer disabled:opacity-60 ${
                    pet.enabled
                      ? "border-[#D97757]/45 bg-[var(--accent-soft)] text-[var(--text-primary)]"
                      : "border-[var(--border-subtle)] bg-[var(--bg-card)] hover:bg-[var(--bg-hover)] text-[var(--text-secondary)]"
                  }`}
                >
                  <span className="inline-flex items-center gap-1.5">
                    <Sparkles
                      className={`w-3.5 h-3.5 ${
                        pet.enabled ? "text-[#D97757]" : "text-[var(--text-muted)]"
                      }`}
                    />
                    <span>桌面悬浮陪伴</span>
                  </span>
                  <span
                    className={`relative inline-flex h-4 w-7 items-center rounded-full transition-colors ${
                      pet.enabled ? "bg-[#D97757]" : "bg-[var(--border-strong)]"
                    }`}
                  >
                    <span
                      className={`inline-block h-3 w-3 transform rounded-full bg-white shadow-xs transition-transform ${
                        pet.enabled ? "translate-x-3.5" : "translate-x-0.5"
                      }`}
                    />
                  </span>
                </button>
              </div>
            </div>

          {leftTab === "schedule" ? (
            /* TAB 2: DAILY SCHEDULE (今日日程 · 空日程主动询问 + 准点提醒) */
            <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-3">
              {/* 1. Daily Proactive Plan Check-in Card */}
              <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/90 p-3 space-y-2.5">
                <div className="flex items-start justify-between gap-2.5">
                  <div className="min-w-0">
                    <div className="text-[11.5px] font-semibold text-[var(--text-primary)] leading-snug">
                      每日主动问我「今天干嘛？」
                    </div>
                    <p className="text-[10px] text-[var(--text-muted)] leading-relaxed mt-0.5">
                      当天日程为空时，到点自动在伴侣对话与桌面气泡中温柔询问并记录你的安排
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={dailyPlanPromptEnabled}
                    onClick={() =>
                      handleToggleCareField("daily_plan_prompt_enabled")
                    }
                    className={`relative mt-0.5 inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                      dailyPlanPromptEnabled
                        ? "bg-[#D97757]"
                        : "bg-[var(--border-strong)]"
                    }`}
                  >
                    <span
                      className={`inline-block h-3 w-3 transform rounded-full bg-white shadow-xs transition-transform ${
                        dailyPlanPromptEnabled
                          ? "translate-x-3.5"
                          : "translate-x-0.5"
                      }`}
                    />
                  </button>
                </div>

                <div className="pt-2 border-t border-[var(--border-subtle)]/70 flex items-center justify-between gap-2">
                  <label className="inline-flex items-center gap-1.5 text-[11px] text-[var(--text-secondary)]">
                    <Clock className="w-3 h-3 text-[var(--text-muted)] shrink-0" />
                    <span>询问时间</span>
                    <input
                      type="time"
                      value={dailyPlanPromptTime}
                      disabled={!dailyPlanPromptEnabled}
                      onChange={(e) =>
                        handleDailyPlanTimeChange(e.target.value)
                      }
                      className="px-1.5 py-0.5 rounded-lg bg-[var(--bg-card)] border border-[var(--border-subtle)] focus:border-[var(--accent)] font-code text-[11px] text-[var(--text-primary)] tabular-nums outline-none cursor-pointer disabled:opacity-50"
                    />
                  </label>
                  {careConfig.last_daily_plan_asked_date === todayDateStr ? (
                    <span className="text-[10px] text-emerald-600 dark:text-emerald-400">
                      今日已询问
                    </span>
                  ) : (
                    <span className="text-[10px] text-[var(--text-muted)]">
                      {dailyPlanPromptEnabled ? "空日程触发" : "已关闭"}
                    </span>
                  )}
                </div>

                <button
                  type="button"
                  disabled={triggeringDailyCheckin}
                  onClick={() => void handleTriggerDailyPlanCheckin()}
                  className="w-full inline-flex items-center justify-center gap-1.5 py-1.5 px-3 rounded-xl border border-[#D97757]/35 bg-[var(--accent-soft)]/75 hover:bg-[var(--accent-soft)] text-[11px] font-medium text-[#B95738] dark:text-[#F09A7B] transition-colors cursor-pointer disabled:opacity-55"
                >
                  {triggeringDailyCheckin ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <MessageCircle className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {triggeringDailyCheckin
                      ? "正在发送询问…"
                      : "现在问我今天安排"}
                  </span>
                </button>
              </div>

              {/* 2. Quick Add Today's Schedule Form */}
              <form
                onSubmit={(e) => void handleAddScheduleItem(e)}
                className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/90 p-3 space-y-2"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11.5px] font-semibold text-[var(--text-primary)]">
                    快速新增今日日程
                  </span>
                  <button
                    type="button"
                    onClick={handleDictateSchedule}
                    className="inline-flex items-center gap-1 text-[10px] font-medium text-[#B95738] dark:text-[#F09A7B] hover:underline cursor-pointer shrink-0"
                  >
                    <MessageCircle className="w-2.5 h-2.5" />
                    <span>直接口述给伴侣排日程</span>
                  </button>
                </div>

                <input
                  type="text"
                  maxLength={100}
                  value={scheduleTitle}
                  onChange={(e) => setScheduleTitle(e.target.value)}
                  placeholder="例如：14:30 和产品开会 / 写周报"
                  className="w-full px-2.5 py-1.5 rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] focus:border-[var(--accent)] text-[11.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none transition-colors"
                />

                <div className="grid grid-cols-2 gap-1.5">
                  <div className="flex items-center gap-1 px-2 py-1 rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] focus-within:border-[var(--accent)]">
                    <Clock className="w-3 h-3 text-[var(--text-muted)] shrink-0" />
                    <input
                      type="time"
                      aria-label="开始时间（可选）"
                      value={scheduleTime}
                      onChange={(e) => setScheduleTime(e.target.value)}
                      className="flex-1 min-w-0 bg-transparent font-code text-[11px] text-[var(--text-primary)] tabular-nums outline-none cursor-pointer"
                    />
                    {scheduleTime && (
                      <button
                        type="button"
                        onClick={() => setScheduleTime("")}
                        className="text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                        title="清除时间（设为全天）"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    )}
                  </div>

                  <select
                    aria-label="提前提醒时间"
                    value={scheduleLeadMinutes}
                    onChange={(e) =>
                      setScheduleLeadMinutes(Number(e.target.value))
                    }
                    className="px-2 py-1 rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] focus:border-[var(--accent)] text-[11px] text-[var(--text-primary)] outline-none cursor-pointer"
                  >
                    <option value={10}>提前 10 分钟</option>
                    <option value={5}>提前 5 分钟</option>
                    <option value={30}>提前 30 分钟</option>
                    <option value={0}>仅准点提醒</option>
                  </select>
                </div>

                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    maxLength={140}
                    value={scheduleNote}
                    onChange={(e) => setScheduleNote(e.target.value)}
                    placeholder="备注（可选，如会议链接或准备事项）"
                    className="flex-1 min-w-0 px-2.5 py-1.5 rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] focus:border-[var(--accent)] text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none transition-colors"
                  />
                  <button
                    type="submit"
                    disabled={!scheduleTitle.trim() || addingSchedule}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-[#D97757] hover:bg-[#C66647] text-white text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-45 shrink-0"
                  >
                    {addingSchedule ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <Plus className="w-3 h-3" />
                    )}
                    <span>添加日程</span>
                  </button>
                </div>
              </form>

              {/* 3. Today's Schedule Timeline */}
              <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/90 p-3 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-[11.5px] font-semibold text-[var(--text-primary)]">
                      今日日程
                    </div>
                    <div className="text-[10px] text-[var(--text-muted)] mt-0.5">
                      {formatTodayHeading()}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <span className="text-[10px] font-code text-[var(--text-muted)] tabular-nums">
                      已完成 {completedScheduleCount} / {totalScheduleCount} 项
                    </span>
                    {isTauriRuntime() && (
                      <button
                        type="button"
                        disabled={scheduleRefreshing}
                        onClick={() => void handleRefreshDailySchedule()}
                        className="p-1 rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer disabled:opacity-50"
                        title="刷新今日日程"
                      >
                        <RefreshCw
                          className={`w-3 h-3 ${
                            scheduleRefreshing ? "animate-spin" : ""
                          }`}
                        />
                      </button>
                    )}
                  </div>
                </div>

                {todayScheduleItems.length === 0 ? (
                  <div className="rounded-xl bg-[var(--bg-card)]/80 border border-dashed border-[var(--border-subtle)] px-3 py-3 text-[10.5px] text-[var(--text-muted)] leading-relaxed space-y-1.5">
                    <p>今天还没有安排日程。</p>
                    <p>
                      可以在上方直接添加，或在右侧对话里随口告诉伴侣（如「我下午两点半开会，晚上七点健身」），她会自动帮你记下并准点提醒。
                    </p>
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {todayScheduleItems.map((item) => {
                      const statusText = scheduleReminderStatusText(item);
                      const isBusy = busyScheduleId === item.id;
                      return (
                        <div
                          key={item.id}
                          className={`group flex items-start gap-2 rounded-xl border px-2.5 py-2 transition-colors ${
                            item.completed
                              ? "border-[var(--border-subtle)]/65 bg-[var(--bg-card)]/60"
                              : "border-[var(--border-subtle)] bg-[var(--bg-card)]"
                          }`}
                        >
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleToggleScheduleItem(item)}
                            aria-label={
                              item.completed
                                ? `标记「${item.title}」为未完成`
                                : `标记「${item.title}」为已完成`
                            }
                            className={`mt-0.5 w-4 h-4 rounded-md border flex items-center justify-center shrink-0 transition-colors cursor-pointer disabled:opacity-50 ${
                              item.completed
                                ? "border-[#D97757] bg-[#D97757] text-white"
                                : "border-[var(--border-strong)] bg-[var(--bg-elevated)] hover:border-[#D97757]"
                            }`}
                          >
                            {item.completed && <Check className="w-2.5 h-2.5" />}
                          </button>

                          <div className="min-w-0 flex-1 space-y-0.5">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <span
                                className={`px-1.5 py-0.2 rounded-md font-code text-[10px] tabular-nums shrink-0 ${
                                  item.start_time?.trim()
                                    ? "bg-[var(--accent-soft)]/80 text-[#B95738] dark:text-[#F09A7B]"
                                    : "bg-[var(--bg-subtle)] text-[var(--text-muted)]"
                                }`}
                              >
                                {item.start_time?.trim() || "全天"}
                              </span>
                              <span
                                className={`text-[11.5px] font-medium truncate ${
                                  item.completed
                                    ? "line-through text-[var(--text-muted)]"
                                    : "text-[var(--text-primary)]"
                                }`}
                              >
                                {item.title}
                              </span>
                            </div>

                            {item.note && (
                              <div className="text-[10px] text-[var(--text-secondary)] leading-snug break-words">
                                {item.note}
                              </div>
                            )}

                            <div className="flex items-center gap-1.5 text-[9.5px] text-[var(--text-muted)]">
                              <span>{statusText}</span>
                              {item.source === "companion_chat" && (
                                <span>· 伴侣记录</span>
                              )}
                            </div>
                          </div>

                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleDeleteScheduleItem(item.id)}
                            className="p-1 rounded-md text-[var(--text-muted)] opacity-0 group-hover:opacity-100 focus:opacity-100 hover:text-red-500 hover:bg-red-500/10 transition-all cursor-pointer shrink-0 disabled:opacity-40"
                            title="删除该日程"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* 4. macOS System Calendar Compact Read-only Preview */}
              <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/90 p-3 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold text-[var(--text-primary)]">
                    <Calendar className="w-3.5 h-3.5 text-[#D97757] shrink-0" />
                    <span>macOS 系统日历</span>
                  </span>
                  <button
                    type="button"
                    disabled={calendarLoading}
                    onClick={() => void handleFetchCalendarEvents()}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] hover:border-[#D97757]/50 hover:text-[var(--accent)] text-[10px] font-medium text-[var(--text-secondary)] transition-colors cursor-pointer disabled:opacity-50 shrink-0"
                  >
                    {calendarLoading ? (
                      <Loader2 className="w-2.5 h-2.5 animate-spin text-[#D97757]" />
                    ) : (
                      <RefreshCw className="w-2.5 h-2.5 text-[#D97757]" />
                    )}
                    <span>{calendarLoading ? "同步中…" : "同步日历"}</span>
                  </button>
                </div>

                {calendarError ? (
                  <div className="rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] px-2.5 py-2 text-[10.5px] text-[var(--text-muted)] leading-relaxed">
                    {calendarError}
                  </div>
                ) : !calendarLoaded ? (
                  <div className="rounded-xl bg-[var(--bg-card)]/80 border border-dashed border-[var(--border-subtle)] px-2.5 py-2 text-[10.5px] text-[var(--text-muted)] leading-relaxed">
                    点击右上角「同步日历」查看 Apple 日历近两日会议，与个人日程对照参考。
                  </div>
                ) : calendarEvents.length === 0 ? (
                  <div className="rounded-xl bg-[var(--bg-card)]/80 border border-dashed border-[var(--border-subtle)] px-2.5 py-2 text-[10.5px] text-[var(--text-muted)]">
                    近两日系统日历暂无事件。
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {calendarEvents.slice(0, 6).map((ev, idx) => (
                      <div
                        key={`sched-cal-${ev.title}-${ev.start}-${idx}`}
                        className="rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)]/80 px-2.5 py-1.5 space-y-0.5"
                      >
                        <div className="flex items-center justify-between gap-1.5">
                          <span className="text-[11px] font-medium text-[var(--text-primary)] truncate">
                            {ev.title || "未命名日程"}
                          </span>
                          {ev.calendar && (
                            <span className="px-1.5 py-0.2 rounded-full bg-[var(--bg-subtle)] text-[9.5px] text-[var(--text-muted)] shrink-0 max-w-[80px] truncate">
                              {ev.calendar}
                            </span>
                          )}
                        </div>
                        <div className="text-[10px] font-code text-[var(--text-muted)] tabular-nums">
                          {formatCalendarWindow(ev.start, ev.end)}
                        </div>
                        {ev.location && (
                          <div className="text-[10px] text-[var(--text-secondary)] truncate">
                            地点：{ev.location}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ) : leftTab === "care" ? (
            /* TAB 2: PROACTIVE COMPANION CARE, REMINDERS & LEARNED PREFERENCES */
            <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-3">
              {/* 1. Proactive Care Master Settings */}
              <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/90 p-3 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11.5px] font-semibold text-[var(--text-primary)]">
                    主动关怀设置
                  </span>
                  <span className="text-[10px] text-[var(--text-muted)] inline-flex items-center gap-1">
                    {savingCare ? (
                      <>
                        <Loader2 className="w-2.5 h-2.5 animate-spin text-[#D97757]" />
                        <span>保存中</span>
                      </>
                    ) : careConfig.proactive_enabled ? (
                      <>
                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                        <span>守护中</span>
                      </>
                    ) : (
                      <span>已暂停</span>
                    )}
                  </span>
                </div>

                {/* Clean Proactive & Awareness Switches */}
                <div className="divide-y divide-[var(--border-subtle)]/65">
                  {(
                    [
                      {
                        key: "proactive_enabled" as const,
                        label: "主动关怀总开关",
                        desc: "按计划主动提醒喝水、拉伸与早晚问候",
                      },
                      {
                        key: "use_llm_generation" as const,
                        label: "AI 大模型自然生成",
                        desc: "结合性格与近况写出自然贴心的提醒语",
                      },
                      {
                        key: "macos_notification" as const,
                        label: "macOS 系统通知",
                        desc: "切到其他窗口时也轻声推送系统通知",
                      },
                      {
                        key: "auto_learn_preferences" as const,
                        label: "自动记住你的偏好",
                        desc: "聊天时悄悄记住称呼、饮品与作息习惯",
                      },
                      {
                        key: "screen_context_awareness" as const,
                        label: "感知当前前台应用状态",
                        desc: "了解当前活跃窗口，更自然地把握打扰时机",
                      },
                      {
                        key: "calendar_meeting_alerts" as const,
                        label: "macOS 日历会前 10 分钟提醒",
                        desc: "自动关注今日会议，提前 10 分钟轻声提醒",
                      },
                      {
                        key: "sentinel_guard_enabled" as const,
                        label: "Sentinel 高危红线拦截",
                        desc: "拦截高危命令与敏感外泄风险，守住本机安全",
                      },
                      {
                        key: "skip_permissions" as const,
                        label: "全自动免审批（--dangerously-skip-permissions）",
                        desc: "开启后私人伴侣执行文件、终端与桌面操作均不再弹窗确认（重启后持续生效）",
                      },
                    ] as const
                  ).map((item) => {
                    const checked = Boolean(careConfig[item.key]);
                    return (
                      <div
                        key={item.key}
                        className="flex items-center justify-between gap-2.5 py-2 first:pt-0.5 last:pb-0.5"
                      >
                        <div className="min-w-0">
                          <div className="text-[11.5px] font-medium text-[var(--text-primary)] leading-tight">
                            {item.label}
                          </div>
                          <div className="text-[10px] text-[var(--text-muted)] leading-snug mt-0.5">
                            {item.desc}
                          </div>
                        </div>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={checked}
                          onClick={() => handleToggleCareField(item.key)}
                          className={`relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                            checked
                              ? "bg-[#D97757]"
                              : "bg-[var(--border-strong)]"
                          }`}
                        >
                          <span
                            className={`inline-block h-3 w-3 transform rounded-full bg-white shadow-xs transition-transform ${
                              checked ? "translate-x-3.5" : "translate-x-0.5"
                            }`}
                          />
                        </button>
                      </div>
                    );
                  })}
                </div>

                {/* Proactive Cadence 3-way selector */}
                <div className="pt-2 border-t border-[var(--border-subtle)]/70 space-y-1.5">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="font-medium text-[var(--text-secondary)]">
                      主动频率
                    </span>
                    <span className="text-[10px] text-[var(--text-muted)]">
                      {
                        CADENCE_OPTIONS.find((c) => c.id === careConfig.cadence)
                          ?.hint
                      }
                    </span>
                  </div>
                  <div className="grid grid-cols-3 gap-1 p-0.5 rounded-xl bg-[var(--bg-subtle)]/90">
                    {CADENCE_OPTIONS.map((opt) => {
                      const active = careConfig.cadence === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => handleCadenceChange(opt.id)}
                          className={`py-1 rounded-lg text-[11px] font-medium transition-all cursor-pointer ${
                            active
                              ? "bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-2xs"
                              : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                          }`}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Quiet Hours */}
                <div className="pt-2 border-t border-[var(--border-subtle)]/70 flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--text-secondary)] shrink-0">
                    <Moon className="w-3 h-3 text-[var(--text-muted)]" />
                    <span>勿扰时段</span>
                  </span>
                  <div className="flex items-center gap-1.5 text-[11px] font-code tabular-nums">
                    <select
                      aria-label="勿扰开始时间"
                      value={careConfig.quiet_start_hour}
                      onChange={(e) =>
                        handleQuietHourChange(
                          "quiet_start_hour",
                          Number(e.target.value)
                        )
                      }
                      className="px-1.5 py-0.5 rounded-lg bg-[var(--bg-card)] border border-[var(--border-subtle)] text-[11px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)] cursor-pointer"
                    >
                      {HOURS_24.map((h) => (
                        <option key={h} value={h}>
                          {formatHour(h)}
                        </option>
                      ))}
                    </select>
                    <span className="text-[var(--text-muted)]">–</span>
                    <select
                      aria-label="勿扰结束时间"
                      value={careConfig.quiet_end_hour}
                      onChange={(e) =>
                        handleQuietHourChange(
                          "quiet_end_hour",
                          Number(e.target.value)
                        )
                      }
                      className="px-1.5 py-0.5 rounded-lg bg-[var(--bg-card)] border border-[var(--border-subtle)] text-[11px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)] cursor-pointer"
                    >
                      {HOURS_24.map((h) => (
                        <option key={h} value={h}>
                          {formatHour(h)}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              </div>

              {/* 2. Reminders List */}
              <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/90 p-3 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[11.5px] font-semibold text-[var(--text-primary)]">
                    关怀提醒清单
                  </span>
                  <span className="text-[10px] font-code text-[var(--text-muted)] tabular-nums">
                    {enabledReminderCount}/{reminders.length} 开启
                  </span>
                </div>

                <div className="space-y-1.5">
                  {reminders.map((rem) => {
                    const kindMeta =
                      REMINDER_KIND_META[rem.kind] ?? REMINDER_KIND_META.custom;
                    const showQuickTrigger =
                      rem.kind === "water" || rem.kind === "checkin";
                    const isTriggeringThis = triggeringKind === rem.kind;

                    return (
                      <div
                        key={rem.id}
                        className={`rounded-xl border px-2.5 py-2 transition-colors ${
                          rem.enabled
                            ? "border-[var(--border-subtle)] bg-[var(--bg-card)]"
                            : "border-[var(--border-subtle)]/60 bg-[var(--bg-card)]/50 opacity-75"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="text-[13px] leading-none shrink-0">
                              {kindMeta.glyph}
                            </span>
                            <span className="text-[11.5px] font-medium text-[var(--text-primary)] truncate">
                              {rem.title}
                            </span>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            {rem.kind === "custom" && (
                              <button
                                type="button"
                                onClick={() => void handleDeleteReminder(rem.id)}
                                className="p-1 rounded-md text-[var(--text-muted)] hover:text-red-500 hover:bg-red-500/10 transition-colors cursor-pointer"
                                title="删除此提醒"
                              >
                                <Trash2 className="w-3 h-3" />
                              </button>
                            )}
                            <button
                              type="button"
                              role="switch"
                              aria-checked={rem.enabled}
                              onClick={() => handleToggleReminder(rem.id)}
                              className={`relative inline-flex h-4 w-7 items-center rounded-full transition-colors cursor-pointer ${
                                rem.enabled
                                  ? "bg-[#D97757]"
                                  : "bg-[var(--border-strong)]"
                              }`}
                            >
                              <span
                                className={`inline-block h-3 w-3 transform rounded-full bg-white shadow-xs transition-transform ${
                                  rem.enabled
                                    ? "translate-x-3.5"
                                    : "translate-x-0.5"
                                }`}
                              />
                            </button>
                          </div>
                        </div>

                        {/* Inline schedule editor + 1-click test trigger */}
                        <div className="mt-1.5 flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1 text-[10.5px] text-[var(--text-muted)] min-w-0">
                            {rem.interval_minutes != null ? (
                              <label className="inline-flex items-center gap-1">
                                <span>每</span>
                                <input
                                  type="number"
                                  min={5}
                                  max={720}
                                  step={5}
                                  defaultValue={rem.interval_minutes}
                                  key={`${rem.id}-${rem.interval_minutes}`}
                                  onBlur={(e) => {
                                    const val = Number(e.target.value);
                                    if (
                                      !Number.isNaN(val) &&
                                      val !== rem.interval_minutes
                                    ) {
                                      handleUpdateReminderInterval(rem.id, val);
                                    }
                                  }}
                                  onKeyDown={(e) => {
                                    if (e.key === "Enter") {
                                      (e.target as HTMLInputElement).blur();
                                    }
                                  }}
                                  className="w-11 px-1 py-0.2 rounded-md bg-[var(--bg-elevated)] border border-[var(--border-subtle)] focus:border-[var(--accent)] text-center font-code text-[10.5px] text-[var(--text-primary)] tabular-nums outline-none"
                                />
                                <span>分钟</span>
                              </label>
                            ) : rem.daily_time ? (
                              <label className="inline-flex items-center gap-1">
                                <span>每天</span>
                                <input
                                  type="time"
                                  value={rem.daily_time}
                                  onChange={(e) =>
                                    handleUpdateReminderDailyTime(
                                      rem.id,
                                      e.target.value
                                    )
                                  }
                                  className="px-1.5 py-0.2 rounded-md bg-[var(--bg-elevated)] border border-[var(--border-subtle)] focus:border-[var(--accent)] font-code text-[10.5px] text-[var(--text-primary)] tabular-nums outline-none cursor-pointer"
                                />
                              </label>
                            ) : rem.fire_at ? (
                              <span className="font-code tabular-nums truncate">
                                一次性 · {formatOneShotTime(rem.fire_at)}
                              </span>
                            ) : (
                              <span className="truncate">{rem.note}</span>
                            )}
                          </div>

                          {showQuickTrigger && (
                            <button
                              type="button"
                              disabled={triggeringKind !== null}
                              onClick={() =>
                                void handleTriggerProactive(
                                  rem.kind,
                                  rem.note || null
                                )
                              }
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[#D97757]/50 hover:text-[var(--accent)] text-[10px] font-medium text-[var(--text-secondary)] transition-colors cursor-pointer disabled:opacity-50 shrink-0"
                              title={`立即测试「${rem.title}」主动推送`}
                            >
                              {isTriggeringThis ? (
                                <Loader2 className="w-2.5 h-2.5 animate-spin text-[#D97757]" />
                              ) : (
                                <Sparkles className="w-2.5 h-2.5 text-[#D97757]" />
                              )}
                              <span>
                                {isTriggeringThis ? "推送中…" : "立即触发"}
                              </span>
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* 3. Quick Add Custom Reminder Form */}
              <form
                onSubmit={(e) => void handleAddReminder(e)}
                className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/90 p-3 space-y-2"
              >
                <div className="text-[11.5px] font-semibold text-[var(--text-primary)]">
                  快速新增提醒
                </div>
                <input
                  type="text"
                  maxLength={60}
                  value={newReminderTitle}
                  onChange={(e) => setNewReminderTitle(e.target.value)}
                  placeholder="例如：喝杯热茶、准备 3 点例会…"
                  className="w-full px-2.5 py-1.5 rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] focus:border-[var(--accent)] text-[11.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none transition-colors"
                />
                <div className="grid grid-cols-3 gap-1 p-0.5 rounded-xl bg-[var(--bg-subtle)]/90">
                  {(
                    [
                      { id: "delay", label: "N 分钟后" },
                      { id: "interval", label: "每 N 分钟" },
                      { id: "daily", label: "每天 HH:MM" },
                    ] as const
                  ).map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => setNewReminderMode(m.id)}
                      className={`py-1 rounded-lg text-[10.5px] font-medium transition-all cursor-pointer ${
                        newReminderMode === m.id
                          ? "bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-2xs"
                          : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
                <div className="flex items-center gap-1.5">
                  {newReminderMode === "daily" ? (
                    <input
                      type="time"
                      value={newReminderTime}
                      onChange={(e) => setNewReminderTime(e.target.value)}
                      className="flex-1 min-w-0 px-2.5 py-1.5 rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] focus:border-[var(--accent)] font-code text-[11.5px] text-[var(--text-primary)] tabular-nums outline-none"
                    />
                  ) : (
                    <div className="flex-1 min-w-0 flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] focus-within:border-[var(--accent)]">
                      <span className="text-[11px] text-[var(--text-muted)] shrink-0">
                        {newReminderMode === "delay" ? "延迟" : "每隔"}
                      </span>
                      <input
                        type="number"
                        min={1}
                        max={1440}
                        value={newReminderMinutes}
                        onChange={(e) => setNewReminderMinutes(e.target.value)}
                        className="w-full min-w-0 bg-transparent font-code text-[11.5px] text-[var(--text-primary)] tabular-nums outline-none"
                      />
                      <span className="text-[11px] text-[var(--text-muted)] shrink-0">
                        分钟
                      </span>
                    </div>
                  )}
                  <button
                    type="submit"
                    disabled={!newReminderTitle.trim() || addingReminder}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-[#D97757] hover:bg-[#C66647] text-white text-[11.5px] font-medium transition-colors cursor-pointer disabled:opacity-45 shrink-0"
                  >
                    {addingReminder ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <Plus className="w-3 h-3" />
                    )}
                    <span>添加提醒</span>
                  </button>
                </div>
              </form>

              {/* 4. Today macOS Calendar Preview */}
              <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/90 p-3 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => setCalendarOpen((v) => !v)}
                    className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold text-[var(--text-primary)] cursor-pointer"
                  >
                    <Calendar className="w-3.5 h-3.5 text-[#D97757] shrink-0" />
                    <span>今日 macOS 日程预览</span>
                    {calendarOpen ? (
                      <ChevronDown className="w-3 h-3 text-[var(--text-muted)]" />
                    ) : (
                      <ChevronRight className="w-3 h-3 text-[var(--text-muted)]" />
                    )}
                  </button>
                  <button
                    type="button"
                    disabled={calendarLoading}
                    onClick={() => void handleFetchCalendarEvents()}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] hover:border-[#D97757]/50 hover:text-[var(--accent)] text-[10px] font-medium text-[var(--text-secondary)] transition-colors cursor-pointer disabled:opacity-50 shrink-0"
                  >
                    {calendarLoading ? (
                      <Loader2 className="w-2.5 h-2.5 animate-spin text-[#D97757]" />
                    ) : (
                      <Calendar className="w-2.5 h-2.5 text-[#D97757]" />
                    )}
                    <span>{calendarLoading ? "读取中…" : "读取今日日历"}</span>
                  </button>
                </div>

                {calendarOpen && (
                  <div className="space-y-1.5 pt-0.5">
                    {calendarError ? (
                      <div className="rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] px-2.5 py-2 text-[10.5px] text-[var(--text-muted)] leading-relaxed">
                        {calendarError}
                      </div>
                    ) : !calendarLoaded ? (
                      <div className="rounded-xl bg-[var(--bg-card)]/80 border border-dashed border-[var(--border-subtle)] px-2.5 py-2 text-[10.5px] text-[var(--text-muted)] leading-relaxed">
                        点击右上角「读取今日日历」查看近两日 macOS 日程安排。
                      </div>
                    ) : calendarEvents.length === 0 ? (
                      <div className="rounded-xl bg-[var(--bg-card)]/80 border border-dashed border-[var(--border-subtle)] px-2.5 py-2 text-[10.5px] text-[var(--text-muted)]">
                        近两日暂无日程安排，节奏很松弛。
                      </div>
                    ) : (
                      calendarEvents.slice(0, 8).map((ev, idx) => (
                        <div
                          key={`${ev.title}-${ev.start}-${idx}`}
                          className="rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)]/80 px-2.5 py-1.5 space-y-0.5"
                        >
                          <div className="flex items-center justify-between gap-1.5">
                            <span className="text-[11px] font-medium text-[var(--text-primary)] truncate">
                              {ev.title || "未命名日程"}
                            </span>
                            {ev.calendar && (
                              <span className="px-1.5 py-0.2 rounded-full bg-[var(--bg-subtle)] text-[9.5px] text-[var(--text-muted)] shrink-0 max-w-[80px] truncate">
                                {ev.calendar}
                              </span>
                            )}
                          </div>
                          <div className="text-[10px] font-code text-[var(--text-muted)] tabular-nums">
                            {formatCalendarWindow(ev.start, ev.end)}
                          </div>
                          {ev.location && (
                            <div className="text-[10px] text-[var(--text-secondary)] truncate">
                              地点：{ev.location}
                            </div>
                          )}
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>

              {/* 5. Remote Offline Bridge ("远程离线通道（无需常开 Mac）") */}
              <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/90 p-3 space-y-2">
                <button
                  type="button"
                  onClick={() => setBridgeOpen((v) => !v)}
                  className="w-full flex items-center justify-between gap-2 text-left cursor-pointer"
                >
                  <span className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold text-[var(--text-primary)] min-w-0">
                    <Radio className="w-3.5 h-3.5 text-[#D97757] shrink-0" />
                    <span className="truncate">远程离线通道（无需常开 Mac）</span>
                  </span>
                  <span className="inline-flex items-center gap-1 text-[10px] text-[var(--text-muted)] shrink-0">
                    {(bridgeDraft.telegram_enabled ||
                      bridgeDraft.webhook_enabled ||
                      bridgeDraft.jianguoyun_inbox_enabled) && (
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                    )}
                    {bridgeOpen ? (
                      <ChevronDown className="w-3.5 h-3.5" />
                    ) : (
                      <ChevronRight className="w-3.5 h-3.5" />
                    )}
                  </span>
                </button>

                {bridgeOpen && (
                  <div className="space-y-2.5 pt-1 border-t border-[var(--border-subtle)]/70">
                    {/* Telegram Bot */}
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-medium text-[var(--text-primary)]">
                          Telegram Bot 双向离线队列
                        </span>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={bridgeDraft.telegram_enabled}
                          onClick={() =>
                            setBridgeDraft((prev) => ({
                              ...prev,
                              telegram_enabled: !prev.telegram_enabled,
                            }))
                          }
                          className={`relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                            bridgeDraft.telegram_enabled
                              ? "bg-[#D97757]"
                              : "bg-[var(--border-strong)]"
                          }`}
                        >
                          <span
                            className={`inline-block h-3 w-3 transform rounded-full bg-white shadow-xs transition-transform ${
                              bridgeDraft.telegram_enabled
                                ? "translate-x-3.5"
                                : "translate-x-0.5"
                            }`}
                          />
                        </button>
                      </div>
                      <input
                        type="password"
                        value={bridgeDraft.telegram_bot_token}
                        onChange={(e) =>
                          setBridgeDraft((prev) => ({
                            ...prev,
                            telegram_bot_token: e.target.value,
                          }))
                        }
                        placeholder="Telegram Bot Token"
                        className="w-full px-2.5 py-1.5 rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] focus:border-[var(--accent)] font-code text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none"
                      />
                      <input
                        type="text"
                        value={bridgeDraft.telegram_chat_id}
                        onChange={(e) =>
                          setBridgeDraft((prev) => ({
                            ...prev,
                            telegram_chat_id: e.target.value,
                          }))
                        }
                        placeholder="Telegram Chat ID"
                        className="w-full px-2.5 py-1.5 rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] focus:border-[var(--accent)] font-code text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none"
                      />
                      <p className="text-[10px] text-[var(--text-muted)] leading-snug">
                        Telegram 官方队列自动缓存离线消息，Mac 开机后自动拉取处理并回复到手机。
                      </p>
                    </div>

                    {/* Webhook Push */}
                    <div className="space-y-1.5 pt-2 border-t border-[var(--border-subtle)]/65">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-medium text-[var(--text-primary)]">
                          Webhook 机器人推送
                        </span>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={bridgeDraft.webhook_enabled}
                          onClick={() =>
                            setBridgeDraft((prev) => ({
                              ...prev,
                              webhook_enabled: !prev.webhook_enabled,
                            }))
                          }
                          className={`relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                            bridgeDraft.webhook_enabled
                              ? "bg-[#D97757]"
                              : "bg-[var(--border-strong)]"
                          }`}
                        >
                          <span
                            className={`inline-block h-3 w-3 transform rounded-full bg-white shadow-xs transition-transform ${
                              bridgeDraft.webhook_enabled
                                ? "translate-x-3.5"
                                : "translate-x-0.5"
                            }`}
                          />
                        </button>
                      </div>
                      <input
                        type="text"
                        value={bridgeDraft.webhook_url}
                        onChange={(e) =>
                          setBridgeDraft((prev) => ({
                            ...prev,
                            webhook_url: e.target.value,
                          }))
                        }
                        placeholder="飞书 / 钉钉 / 如流机器人 Webhook URL"
                        className="w-full px-2.5 py-1.5 rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] focus:border-[var(--accent)] font-code text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none"
                      />
                    </div>

                    {/* Jianguoyun Offline Inbox */}
                    <div className="flex items-center justify-between gap-2 pt-2 border-t border-[var(--border-subtle)]/65">
                      <div className="min-w-0">
                        <div className="text-[11px] font-medium text-[var(--text-primary)] leading-tight">
                          坚果云离线收件箱
                        </div>
                        <div className="text-[10px] font-code text-[var(--text-muted)] truncate mt-0.5">
                          inbox/mobile_commands.json
                        </div>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={bridgeDraft.jianguoyun_inbox_enabled}
                        onClick={() =>
                          setBridgeDraft((prev) => ({
                            ...prev,
                            jianguoyun_inbox_enabled:
                              !prev.jianguoyun_inbox_enabled,
                          }))
                        }
                        className={`relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                          bridgeDraft.jianguoyun_inbox_enabled
                            ? "bg-[#D97757]"
                            : "bg-[var(--border-strong)]"
                        }`}
                      >
                        <span
                          className={`inline-block h-3 w-3 transform rounded-full bg-white shadow-xs transition-transform ${
                            bridgeDraft.jianguoyun_inbox_enabled
                              ? "translate-x-3.5"
                              : "translate-x-0.5"
                          }`}
                        />
                      </button>
                    </div>

                    <button
                      type="button"
                      disabled={testingBridge || savingCare}
                      onClick={() => void handleSaveAndTestBridge()}
                      className="w-full inline-flex items-center justify-center gap-1.5 py-1.5 px-3 rounded-xl border border-[#D97757]/40 bg-[var(--accent-soft)] hover:bg-[#D97757]/18 text-[11px] font-medium text-[#B95738] dark:text-[#F09A7B] transition-colors cursor-pointer disabled:opacity-55"
                    >
                      {testingBridge ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        <Radio className="w-3 h-3" />
                      )}
                      <span>
                        {testingBridge ? "保存并测试中…" : "保存并测试通道"}
                      </span>
                    </button>

                    {bridgeStatus && (
                      <div className="rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] px-2.5 py-1.5 text-[10.5px] text-[var(--text-secondary)] leading-snug break-words">
                        {bridgeStatus}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* 6. Learned User Preferences ("她记住的你") */}
              <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/90 p-3 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold text-[var(--text-primary)]">
                    <Brain className="w-3.5 h-3.5 text-[#D97757] shrink-0" />
                    <span>她记住的你</span>
                  </span>
                  <div className="flex items-center gap-2">
                    <span className="text-[10px] font-code text-[var(--text-muted)] tabular-nums">
                      {preferenceMemories.length} 条偏好
                    </span>
                    {onOpenMemory && (
                      <button
                        type="button"
                        onClick={onOpenMemory}
                        className="text-[10px] text-[var(--text-muted)] hover:text-[var(--accent)] transition-colors cursor-pointer"
                      >
                        全部记忆
                      </button>
                    )}
                  </div>
                </div>

                {preferenceMemories.length === 0 ? (
                  <div className="rounded-xl bg-[var(--bg-card)]/80 border border-dashed border-[var(--border-subtle)] px-2.5 py-2.5 text-[10.5px] text-[var(--text-muted)] leading-relaxed">
                    聊着聊着她会自动记住你的称呼、爱喝的饮品与作息习惯，也可以直接在这里告诉她。
                  </div>
                ) : (
                  <div className="space-y-1">
                    {preferenceMemories.map((mem) => (
                      <div
                        key={mem.id}
                        className="group flex items-start justify-between gap-2 px-2.5 py-1.5 rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)]/80 text-[11px] text-[var(--text-primary)] leading-snug"
                      >
                        <span className="min-w-0 break-words">{mem.content}</span>
                        <button
                          type="button"
                          disabled={deletingPrefId === mem.id}
                          onClick={() => void handleDeletePreference(mem.id)}
                          className="p-0.5 rounded text-[var(--text-muted)] opacity-60 group-hover:opacity-100 hover:text-red-500 hover:bg-red-500/10 transition-all cursor-pointer shrink-0 mt-0.5"
                          title="忘记这条偏好"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                <form
                  onSubmit={(e) => void handleAddPreference(e)}
                  className="flex items-center gap-1.5 pt-0.5"
                >
                  <input
                    type="text"
                    maxLength={120}
                    value={prefDraft}
                    onChange={(e) => setPrefDraft(e.target.value)}
                    placeholder="+ 告诉她一个偏好（如：喜欢温美式）"
                    className="flex-1 min-w-0 px-2.5 py-1.5 rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] focus:border-[var(--accent)] text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none transition-colors"
                  />
                  <button
                    type="submit"
                    disabled={!prefDraft.trim() || addingPref}
                    className="p-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] hover:border-[#D97757]/50 hover:text-[var(--accent)] text-[var(--text-secondary)] transition-colors cursor-pointer disabled:opacity-40 shrink-0"
                    title="添加偏好记忆"
                  >
                    {addingPref ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Plus className="w-3.5 h-3.5" />
                    )}
                  </button>
                </form>
              </div>
            </div>
          ) : leftTab === "journal" ? (
            /* TAB 3: 记忆手账 (ETERNAL COMPACTION + DREAMING + DIARY + CLOUD BACKUP) */
            <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-3">
              {/* 1. Eternal Memory · Auto Compaction · Jianguoyun Cloud Backup Card */}
              <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/90 p-3 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold text-[var(--text-primary)]">
                    <Cloud className="w-3.5 h-3.5 text-[#D97757] shrink-0" />
                    <span>永恒记忆 · 自动压缩 · 云备份</span>
                  </span>
                  {onOpenSyncSettings && (
                    <button
                      type="button"
                      onClick={onOpenSyncSettings}
                      className="text-[10px] text-[var(--text-muted)] hover:text-[var(--accent)] transition-colors cursor-pointer shrink-0"
                    >
                      坚果云同步设置
                    </button>
                  )}
                </div>

                {/* 3-Stat Strip */}
                <div className="grid grid-cols-3 gap-1.5">
                  <div className="rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)]/75 px-2 py-1.5 text-center">
                    <div className="font-code text-[12.5px] font-semibold tabular-nums text-[var(--text-primary)]">
                      {careConfig.total_compactions ?? 0}
                    </div>
                    <div className="text-[9.5px] text-[var(--text-muted)]">
                      已压缩 (次)
                    </div>
                  </div>
                  <div className="rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)]/75 px-2 py-1.5 text-center">
                    <div className="font-code text-[12.5px] font-semibold tabular-nums text-[var(--text-primary)]">
                      {careConfig.total_archived_messages ?? 0}
                    </div>
                    <div className="text-[9.5px] text-[var(--text-muted)]">
                      已归档 (条)
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onOpenMemory?.()}
                    disabled={!onOpenMemory}
                    className="rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)]/75 hover:border-[#D97757]/45 px-2 py-1.5 text-center transition-colors cursor-pointer disabled:cursor-default"
                    title="查看全部长期记忆"
                  >
                    <div className="font-code text-[12.5px] font-semibold tabular-nums text-[#B95738] dark:text-[#F09A7B]">
                      {memoryCount}
                    </div>
                    <div className="text-[9.5px] text-[var(--text-muted)]">
                      长期记忆 (条)
                    </div>
                  </button>
                </div>

                {/* Last Dream & Cloud Backup Timestamps */}
                <div className="flex items-center justify-between gap-2 text-[10px] text-[var(--text-muted)] font-code tabular-nums px-0.5">
                  <span className="truncate">
                    做梦：{formatJournalTimestamp(careConfig.last_dreamed_at)}
                  </span>
                  <span className="truncate">
                    备份：{formatJournalTimestamp(careConfig.last_cloud_backup_at)}
                  </span>
                </div>

                {/* 3 Maintenance Switches */}
                <div className="divide-y divide-[var(--border-subtle)]/65 pt-0.5">
                  {(
                    [
                      {
                        key: "auto_compact_enabled" as const,
                        label: "定时自动压缩上下文",
                        desc: "将早期长对话蒸馏为永恒记忆锚点，保持回复轻快",
                      },
                      {
                        key: "auto_dream_enabled" as const,
                        label: "定时做梦丰富记忆",
                        desc: "定期沉淀重要事实、情绪脉络与每日手账",
                      },
                      {
                        key: "auto_backup_after_dream" as const,
                        label: "整理后自动备份坚果云",
                        desc: "同步会话、记忆、手账与伴侣档案至 WebDAV",
                      },
                    ] as const
                  ).map((item) => {
                    const checked = Boolean(careConfig[item.key]);
                    return (
                      <div
                        key={item.key}
                        className="flex items-center justify-between gap-2.5 py-2 first:pt-0.5 last:pb-0.5"
                      >
                        <div className="min-w-0">
                          <div className="text-[11px] font-medium text-[var(--text-primary)] leading-tight">
                            {item.label}
                          </div>
                          <div className="text-[9.5px] text-[var(--text-muted)] leading-snug mt-0.5">
                            {item.desc}
                          </div>
                        </div>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={checked}
                          onClick={() => handleToggleCareField(item.key)}
                          className={`relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                            checked
                              ? "bg-[#D97757]"
                              : "bg-[var(--border-strong)]"
                          }`}
                        >
                          <span
                            className={`inline-block h-3 w-3 transform rounded-full bg-white shadow-xs transition-transform ${
                              checked ? "translate-x-3.5" : "translate-x-0.5"
                            }`}
                          />
                        </button>
                      </div>
                    );
                  })}
                </div>

                {/* Compact Numeric / Select Controls */}
                <div className="grid grid-cols-3 gap-1.5 pt-1 border-t border-[var(--border-subtle)]/65">
                  <label className="space-y-1">
                    <span className="block text-[9.5px] text-[var(--text-muted)]">
                      压缩周期 (h)
                    </span>
                    <select
                      value={careConfig.compact_interval_hours ?? 12}
                      onChange={(e) =>
                        handleUpdateCareNumber(
                          "compact_interval_hours",
                          Number(e.target.value)
                        )
                      }
                      className="w-full px-1.5 py-1 rounded-lg bg-[var(--bg-card)] border border-[var(--border-subtle)] font-code text-[10.5px] text-[var(--text-primary)] tabular-nums outline-none focus:border-[var(--accent)] cursor-pointer"
                    >
                      {[4, 6, 12, 24, 48].map((h) => (
                        <option key={h} value={h}>
                          {h}h
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="space-y-1">
                    <span className="block text-[9.5px] text-[var(--text-muted)]">
                      触发阈值 (条)
                    </span>
                    <select
                      value={careConfig.compact_message_threshold ?? 36}
                      onChange={(e) =>
                        handleUpdateCareNumber(
                          "compact_message_threshold",
                          Number(e.target.value)
                        )
                      }
                      className="w-full px-1.5 py-1 rounded-lg bg-[var(--bg-card)] border border-[var(--border-subtle)] font-code text-[10.5px] text-[var(--text-primary)] tabular-nums outline-none focus:border-[var(--accent)] cursor-pointer"
                    >
                      {[24, 36, 48, 64, 80].map((n) => (
                        <option key={n} value={n}>
                          {n} 条
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="space-y-1">
                    <span className="block text-[9.5px] text-[var(--text-muted)]">
                      做梦周期 (h)
                    </span>
                    <select
                      value={careConfig.dream_interval_hours ?? 6}
                      onChange={(e) =>
                        handleUpdateCareNumber(
                          "dream_interval_hours",
                          Number(e.target.value)
                        )
                      }
                      className="w-full px-1.5 py-1 rounded-lg bg-[var(--bg-card)] border border-[var(--border-subtle)] font-code text-[10.5px] text-[var(--text-primary)] tabular-nums outline-none focus:border-[var(--accent)] cursor-pointer"
                    >
                      {[3, 6, 12, 24].map((h) => (
                        <option key={h} value={h}>
                          {h}h
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                {/* Primary Maintenance CTA */}
                <button
                  type="button"
                  disabled={runningMaintenance}
                  onClick={() => void handleRunMaintenanceNow()}
                  className="w-full inline-flex items-center justify-center gap-1.5 py-2 px-3 rounded-xl bg-gradient-to-r from-[#D97757] to-[#C86445] hover:from-[#CC6B4B] hover:to-[#BA583A] text-white text-[11.5px] font-semibold shadow-2xs transition-all cursor-pointer disabled:opacity-60"
                >
                  {runningMaintenance ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {runningMaintenance
                      ? "正在整理记忆并备份…"
                      : "立即做梦 + 压缩 + 备份"}
                  </span>
                </button>

                {maintenanceReport && (
                  <div className="rounded-xl bg-[var(--bg-card)] border border-[#D97757]/25 px-2.5 py-2 space-y-1 text-[10.5px] text-[var(--text-secondary)]">
                    <div className="font-medium text-[var(--text-primary)] leading-snug">
                      {maintenanceReport.summary}
                    </div>
                    <div className="flex flex-wrap gap-1.5 text-[9.5px] font-code text-[var(--text-muted)]">
                      {maintenanceReport.dreamed && (
                        <span>晋升 {maintenanceReport.promoted_memories} 条记忆</span>
                      )}
                      {maintenanceReport.compacted && (
                        <span>
                          归档 {maintenanceReport.archived_messages} 条 · 保留{" "}
                          {maintenanceReport.remaining_messages} 条
                        </span>
                      )}
                      {maintenanceReport.backup_summary && (
                        <span>{maintenanceReport.backup_summary}</span>
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* 2. Daily Editable Companion Diary Timeline */}
              <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/90 p-3 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold text-[var(--text-primary)]">
                    <BookOpen className="w-3.5 h-3.5 text-[#D97757] shrink-0" />
                    <span>每日伴侣手账</span>
                  </span>
                  <button
                    type="button"
                    disabled={generatingDiary}
                    onClick={() => void handleGenerateDiaryToday()}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] hover:border-[#D97757]/50 hover:text-[var(--accent)] text-[10px] font-medium text-[var(--text-secondary)] transition-colors cursor-pointer disabled:opacity-50 shrink-0"
                  >
                    {generatingDiary ? (
                      <Loader2 className="w-2.5 h-2.5 animate-spin text-[#D97757]" />
                    ) : (
                      <Sparkles className="w-2.5 h-2.5 text-[#D97757]" />
                    )}
                    <span>{generatingDiary ? "生成中…" : "生成今日手账"}</span>
                  </button>
                </div>

                {diaryLoading ? (
                  <div className="py-5 flex items-center justify-center gap-1.5 text-[11px] text-[var(--text-muted)]">
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-[#D97757]" />
                    <span>翻阅记忆手账中…</span>
                  </div>
                ) : diaryEntries.length === 0 ? (
                  <div className="rounded-xl bg-[var(--bg-card)]/80 border border-dashed border-[var(--border-subtle)] px-3 py-3 text-[10.5px] text-[var(--text-muted)] leading-relaxed">
                    还没有手账记录。点击上方「生成今日手账」或执行一次记忆整理，她就会把今天的点滴写进共同手账里。
                  </div>
                ) : (
                  <div className="space-y-2">
                    {diaryEntries.map((entry) => {
                      const isEditing = editingDiaryId === entry.id;
                      const isSaving = savingDiaryId === entry.id;
                      return (
                        <div
                          key={entry.id}
                          className="rounded-xl border border-[var(--border-subtle)]/85 bg-[var(--bg-card)] p-2.5 space-y-1.5"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-code text-[10px] font-medium text-[#B95738] dark:text-[#F09A7B] tabular-nums">
                              {formatJournalTimestamp(entry.swept_at)}
                            </span>
                            {!isEditing && (
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingDiaryId(entry.id);
                                  setEditingDiaryDraft(entry.narrative);
                                }}
                                className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md text-[10px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
                                title="编辑这条手账内容"
                              >
                                <Edit3 className="w-2.5 h-2.5" />
                                <span>编辑</span>
                              </button>
                            )}
                          </div>

                          <div className="flex flex-wrap items-center gap-1">
                            <span className="px-1.5 py-0.2 rounded-full bg-[var(--bg-subtle)] text-[9.5px] text-[var(--text-muted)] font-code">
                              暂存 {entry.light_staged} · 晋升 {entry.deep_promoted}
                            </span>
                            {entry.rem_themes.slice(0, 3).map((theme) => (
                              <span
                                key={theme}
                                className="px-1.5 py-0.2 rounded-full bg-[var(--accent-soft)] text-[9.5px] text-[#B95738] dark:text-[#F09A7B]"
                              >
                                #{theme}
                              </span>
                            ))}
                          </div>

                          {isEditing ? (
                            <div className="space-y-1.5 pt-0.5">
                              <textarea
                                rows={4}
                                value={editingDiaryDraft}
                                onChange={(e) =>
                                  setEditingDiaryDraft(e.target.value)
                                }
                                className="w-full px-2 py-1.5 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)] focus:border-[var(--accent)] text-[11px] leading-relaxed text-[var(--text-primary)] outline-none resize-y"
                              />
                              <div className="flex items-center justify-end gap-1.5">
                                <button
                                  type="button"
                                  disabled={isSaving}
                                  onClick={() => {
                                    setEditingDiaryId(null);
                                    setEditingDiaryDraft("");
                                  }}
                                  className="px-2 py-1 rounded-lg text-[10.5px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                                >
                                  取消
                                </button>
                                <button
                                  type="button"
                                  disabled={!editingDiaryDraft.trim() || isSaving}
                                  onClick={() => void handleSaveDiaryNote(entry.id)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#D97757] hover:bg-[#C66647] text-white text-[10.5px] font-medium cursor-pointer disabled:opacity-50"
                                >
                                  {isSaving ? (
                                    <Loader2 className="w-2.5 h-2.5 animate-spin" />
                                  ) : (
                                    <Save className="w-2.5 h-2.5" />
                                  )}
                                  <span>保存</span>
                                </button>
                              </div>
                            </div>
                          ) : (
                            <p className="text-[11px] leading-relaxed text-[var(--text-primary)] whitespace-pre-wrap break-words">
                              {entry.narrative}
                            </p>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          ) : leftTab === "persona" ? (
            /* TAB 4: INLINE 性格 & SYSTEM SETTING DRAWER */
            <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-3.5">
              {/* Entry Card to Dedicated Full-Page Avatar Library */}
              {onOpenAvatarLibrary && (
                <button
                  type="button"
                  onClick={onOpenAvatarLibrary}
                  className="w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-2xl bg-gradient-to-r from-[#FFF3EB] via-[#FDF2F8] to-[#EFF6FF] dark:from-[#2C211D] dark:via-[#261E27] dark:to-[#1D2430] border border-[#D97757]/30 hover:border-[#D97757]/60 shadow-2xs transition-all cursor-pointer text-left group"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 text-[11.5px] font-semibold text-[var(--text-primary)]">
                      <Sparkles className="w-3.5 h-3.5 text-[#D97757] shrink-0" />
                      <span>打开 3D 形象库管理中心</span>
                      <span className="px-1.5 py-0.2 rounded-full bg-[#D97757] text-white text-[9px] font-semibold">
                        +{AI_CHARACTER_3D_AVATARS.length} 大模型娘
                      </span>
                    </div>
                    <div className="text-[10px] text-[var(--text-muted)] mt-0.5 truncate">
                      360° 试演 14 种丰富动作 · 一键切换 DeepSeek / Qwen / Claude / 豆包等
                    </div>
                  </div>
                  <ChevronRight className="w-4 h-4 text-[#D97757] shrink-0 group-hover:translate-x-0.5 transition-transform" />
                </button>
              )}

              {/* Name Input */}
              <div className="space-y-1">
                <label className="block text-[11px] font-semibold text-[var(--text-secondary)]">
                  伴侣昵称
                </label>
                <input
                  type="text"
                  maxLength={24}
                  value={nameDraft}
                  onChange={(e) => setNameDraft(e.target.value)}
                  placeholder="给你的专属伴侣起个名字…"
                  className="w-full px-2.5 py-1.5 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] focus:border-[var(--accent)] text-xs text-[var(--text-primary)] outline-none transition-colors"
                />
              </div>

              {/* 5-Species Switcher (immediate switch, consistent with PetSanctuaryModal) */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold text-[var(--text-secondary)]">
                    基础形象 · 5 选 1
                  </span>
                  {pet.custom_avatar_id && (
                    <span className="text-[9.5px] text-[#B95738] dark:text-[#F09A7B]">
                      点击可切回内置形态
                    </span>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  {PET_SPECIES.map((sp) => {
                    const isGroupActive =
                      (pet.species ?? "anime_girl") === sp.id;
                    const isExactBuiltin =
                      isGroupActive && !pet.custom_avatar_id;
                    return (
                      <button
                        key={sp.id}
                        type="button"
                        onClick={() => {
                          setSpeciesDraft(sp.id);
                          void runPetInteract(
                            {
                              action: "customize",
                              species: sp.id,
                              customAvatarId: "",
                            },
                            { pop: sp.label, pose: "happy" }
                          );
                        }}
                        className={`relative flex items-center gap-2 p-1.5 rounded-xl border text-left transition-all cursor-pointer ${
                          isGroupActive
                            ? "border-[var(--accent)] bg-[var(--accent-soft)] shadow-2xs"
                            : "border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)]"
                        }`}
                      >
                        {isGroupActive && !isExactBuiltin && (
                          <span className="absolute top-1 right-1 px-1 py-0.2 rounded-full bg-[var(--accent)] text-white font-code text-[8px] font-semibold leading-tight">
                            3D
                          </span>
                        )}
                        <PetAvatar
                          pet={{ ...pet, custom_avatar_id: null }}
                          speciesOverride={sp.id}
                          skinOverride={skinDraft}
                          pose="idle"
                          size={34}
                          animate={false}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="text-[11px] font-semibold truncate">
                            {sp.label}
                          </div>
                          <div className="text-[9.5px] text-[var(--text-muted)] truncate">
                            {sp.tag}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* AI Model Girls 3D Cast Inline Section (always visible in anime_girl) */}
              {activeSpecies === "anime_girl" && (
                <div className="rounded-2xl border border-[#D97757]/25 bg-[var(--bg-elevated)]/95 p-2.5 space-y-2">
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-[var(--text-primary)]">
                      <Sparkles className="w-3.5 h-3.5 text-[#D97757] shrink-0" />
                      <span>AI 大模型娘 3D 天团（{AI_CHARACTER_3D_AVATARS.length} 款）</span>
                    </span>
                    {onOpenAvatarLibrary && (
                      <button
                        type="button"
                        onClick={onOpenAvatarLibrary}
                        className="text-[10px] text-[#D97757] hover:underline cursor-pointer shrink-0"
                      >
                        全屏试演 →
                      </button>
                    )}
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    {AI_CHARACTER_3D_AVATARS.map((c) => {
                      const isActive = pet.custom_avatar_id === c.id;
                      return (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() => {
                            trigger3DAction(
                              (c.defaultAction as ThreeAvatarAction) || "wave"
                            );
                            void runPetInteract(
                              {
                                action: "customize",
                                species: "anime_girl",
                                customAvatarId: c.id,
                              },
                              { pop: `${c.shortName} 登场 ✨`, pose: "happy" }
                            );
                          }}
                          className={`flex items-center gap-2 p-1.5 rounded-xl border text-left transition-all cursor-pointer ${
                            isActive
                              ? "border-[var(--accent)] bg-[var(--accent-soft)] shadow-2xs"
                              : "border-[var(--border-subtle)] bg-[var(--bg-card)] hover:border-[#D97757]/45"
                          }`}
                          title={`${c.name} · ${c.tagline}`}
                        >
                          <img
                            src={c.imageUrl}
                            alt={c.shortName}
                            className="w-8 h-8 rounded-lg object-cover shrink-0 border border-[var(--border-subtle)]"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="text-[11px] font-semibold truncate text-[var(--text-primary)]">
                              {c.shortName}
                            </div>
                            <div className="text-[9.5px] text-[var(--text-muted)] truncate">
                              {c.archetype}
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Context-Aware 3D Gallery strictly following active base species */}
              {activeSpecies === "anime_girl" ||
              activeSpecies === "anime_prince" ? (
                <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/90 p-2.5 space-y-2">
                  <button
                    type="button"
                    onClick={() => setPresetGalleryOpen((v) => !v)}
                    className="w-full flex items-center justify-between gap-1.5 text-left cursor-pointer group"
                  >
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-[var(--text-primary)] min-w-0">
                      <Sparkles className="w-3.5 h-3.5 text-[#D97757] shrink-0" />
                      <span className="truncate">
                        {activeSpecies === "anime_girl"
                          ? `女生 3D 伴侣图鉴（${filteredPresetAvatars.length || 8} 款）`
                          : `男生 3D 伴侣图鉴（${filteredPresetAvatars.length || 2} 款）`}
                      </span>
                    </span>
                    <span className="inline-flex items-center gap-1 text-[var(--text-muted)] group-hover:text-[var(--text-primary)] transition-colors shrink-0">
                      {presetGalleryOpen ? (
                        <ChevronDown className="w-3.5 h-3.5" />
                      ) : (
                        <ChevronRight className="w-3.5 h-3.5" />
                      )}
                    </span>
                  </button>

                  {presetGalleryOpen && (
                    <div className="space-y-2">
                      {/* Gallery List */}
                      {presetAvatarsLoading && presetAvatars.length === 0 ? (
                        <div className="py-4 flex items-center justify-center gap-1.5 text-[10.5px] text-[var(--text-muted)]">
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-[#D97757]" />
                          <span>加载精选 3D 形象库…</span>
                        </div>
                      ) : presetAvatarsError && presetAvatars.length === 0 ? (
                        <div className="rounded-xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-card)] px-2.5 py-2.5 flex items-center justify-between gap-2 text-[10px] text-[var(--text-muted)]">
                          <span className="truncate">形象库加载失败</span>
                          <button
                            type="button"
                            onClick={() => void loadPresetAvatars()}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[#D97757]/50 text-[var(--text-primary)] cursor-pointer shrink-0"
                          >
                            <RefreshCw className="w-2.5 h-2.5" />
                            <span>重试</span>
                          </button>
                        </div>
                      ) : filteredPresetAvatars.length === 0 ? (
                        <div className="rounded-xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-card)]/70 px-2.5 py-2.5 text-[10px] text-[var(--text-muted)] text-center">
                          {isTauriRuntime()
                            ? "暂无匹配的 3D 伴侣形象"
                            : "桌面端可浏览并一键下载精选 3D 形象"}
                        </div>
                      ) : (
                        <div className="space-y-1.5">
                          {filteredPresetAvatars.map((preset) => {
                            const isActive = pet.custom_avatar_id === preset.id;
                            const isInstalled =
                              preset.installed ||
                              customAvatarIdSet.has(preset.id);
                            const isInstalling =
                              installingPresetId === preset.id;
                            return (
                              <div
                                key={preset.id}
                                title={`${preset.name} · ${preset.archetype}（${preset.author} / ${preset.license}）`}
                                className={`group flex items-center gap-2 px-2.5 py-2 rounded-xl border transition-all ${
                                  isActive
                                    ? "border-[var(--accent)] bg-[var(--accent-soft)]/70 shadow-2xs"
                                    : "border-[var(--border-subtle)] bg-[var(--bg-card)] hover:border-[#D97757]/35"
                                }`}
                              >
                                <div className="flex items-center gap-2 min-w-0 flex-1">
                                  {(() => {
                                    const thumb = getAvatarThumbnailUrl(
                                      preset.id
                                    );
                                    return thumb ? (
                                      <img
                                        src={thumb}
                                        alt={preset.name}
                                        className="w-8 h-8 rounded-lg object-cover shrink-0 border border-[var(--border-subtle)]"
                                      />
                                    ) : (
                                      <span
                                        className="w-2.5 h-2.5 rounded-full shrink-0 ring-1 ring-black/10 dark:ring-white/15"
                                        style={{
                                          backgroundColor: preset.accent_color,
                                        }}
                                      />
                                    );
                                  })()}
                                  <div className="min-w-0 flex-1 space-y-0.5">
                                    <div className="flex items-center gap-1 min-w-0">
                                      <span className="text-[11px] font-semibold text-[var(--text-primary)] truncate">
                                        {preset.name}
                                      </span>
                                      <span className="px-1.5 py-0.2 rounded-full text-[9px] font-medium shrink-0 border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)]">
                                        {preset.archetype}
                                      </span>
                                    </div>
                                    <div className="flex items-center gap-1.5 min-w-0">
                                      <span className="text-[10px] text-[var(--text-muted)] truncate flex-1">
                                        {preset.description}
                                      </span>
                                      <span className="font-code text-[9px] text-[var(--text-muted)] tabular-nums shrink-0">
                                        {preset.size_mb.toFixed(1)} MB
                                      </span>
                                    </div>
                                  </div>
                                </div>

                                <div className="flex items-center gap-1 shrink-0">
                                  {isActive ? (
                                    <span className="inline-flex items-center gap-0.5 px-2 py-1 rounded-lg bg-[#D97757]/15 text-[#B95738] dark:text-[#F09A7B] border border-[#D97757]/30 text-[10px] font-semibold">
                                      <Check className="w-2.5 h-2.5" />
                                      <span>使用中</span>
                                    </span>
                                  ) : isInstalled ? (
                                    <button
                                      type="button"
                                      disabled={
                                        busyAction === "customize" ||
                                        installingPresetId !== null
                                      }
                                      onClick={() =>
                                        void handleSwitchPresetAvatar(preset)
                                      }
                                      className="inline-flex items-center justify-center px-2 py-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[#D97757]/55 hover:bg-[var(--accent-soft)] hover:text-[#B95738] dark:hover:text-[#F09A7B] text-[10px] font-semibold text-[var(--text-primary)] transition-colors cursor-pointer disabled:opacity-50"
                                    >
                                      切换
                                    </button>
                                  ) : (
                                    <button
                                      type="button"
                                      disabled={installingPresetId !== null}
                                      onClick={() =>
                                        void handleInstallPresetAvatar(preset)
                                      }
                                      className="inline-flex items-center justify-center gap-1 px-2 py-1 rounded-lg bg-[#D97757] hover:bg-[#C66647] text-white text-[10px] font-semibold shadow-2xs transition-colors cursor-pointer disabled:opacity-60"
                                    >
                                      {isInstalling ? (
                                        <>
                                          <Loader2 className="w-2.5 h-2.5 animate-spin" />
                                          <span>下载中…</span>
                                        </>
                                      ) : (
                                        <>
                                          <Download className="w-2.5 h-2.5" />
                                          <span>下载启用</span>
                                        </>
                                      )}
                                    </button>
                                  )}
                                  {isInstalled && (
                                    <button
                                      type="button"
                                      disabled={deletingAvatarId === preset.id}
                                      onClick={() =>
                                        void handleDeleteCustomAvatar({
                                          id: preset.id,
                                          name: preset.name,
                                        })
                                      }
                                      className="p-1 rounded-lg text-[var(--text-muted)] hover:text-red-500 hover:bg-red-500/10 opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity cursor-pointer disabled:opacity-50"
                                      title={`移除「${preset.name}」`}
                                    >
                                      {deletingAvatarId === preset.id ? (
                                        <Loader2 className="w-3 h-3 animate-spin" />
                                      ) : (
                                        <Trash2 className="w-3 h-3" />
                                      )}
                                    </button>
                                  )}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              ) : activeSpecies === "puppy" || activeSpecies === "kitten" ? (
                <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/90 p-2.5 space-y-2">
                  <button
                    type="button"
                    onClick={() => setPresetGalleryOpen((v) => !v)}
                    className="w-full flex items-center justify-between gap-1.5 text-left cursor-pointer group"
                  >
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-[var(--text-primary)] min-w-0">
                      <Sparkles className="w-3.5 h-3.5 text-[#D97757] shrink-0" />
                      <span className="truncate">
                        {activeSpecies === "puppy"
                          ? `3D 萌犬品种库（${speciesAnimalBreeds.length} 款）`
                          : `3D 萌猫品种库（${speciesAnimalBreeds.length} 款）`}
                      </span>
                    </span>
                    <span className="inline-flex items-center gap-1 text-[var(--text-muted)] group-hover:text-[var(--text-primary)] transition-colors shrink-0">
                      {presetGalleryOpen ? (
                        <ChevronDown className="w-3.5 h-3.5" />
                      ) : (
                        <ChevronRight className="w-3.5 h-3.5" />
                      )}
                    </span>
                  </button>

                  {presetGalleryOpen && (
                    <div className="space-y-1.5">
                      {speciesAnimalBreeds.map((breed) => {
                        const isActive = pet.custom_avatar_id === breed.id;
                        return (
                          <div
                            key={breed.id}
                            title={`${breed.name} · ${breed.description}`}
                            className={`flex items-center gap-2 px-2.5 py-2 rounded-xl border transition-all ${
                              isActive
                                ? "border-[var(--accent)] bg-[var(--accent-soft)]/70 shadow-2xs"
                                : "border-[var(--border-subtle)] bg-[var(--bg-card)] hover:border-[#D97757]/35"
                            }`}
                          >
                            <img
                              src={breed.imageUrl}
                              alt={breed.name}
                              className="w-8 h-8 rounded-lg object-cover shrink-0 border border-[var(--border-subtle)]"
                            />
                            <div className="min-w-0 flex-1 space-y-0.5">
                              <div className="flex items-center gap-1 min-w-0">
                                <span className="text-[11px] font-semibold text-[var(--text-primary)] truncate">
                                  {breed.name}
                                </span>
                                <span className="px-1.5 py-0.2 rounded-full text-[9px] font-medium shrink-0 border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)]">
                                  {breed.tag}
                                </span>
                              </div>
                              <div className="text-[10px] text-[var(--text-muted)] truncate">
                                {breed.description}
                              </div>
                            </div>

                            <div className="shrink-0">
                              {isActive ? (
                                <span className="inline-flex items-center gap-0.5 px-2 py-1 rounded-lg bg-[#D97757]/15 text-[#B95738] dark:text-[#F09A7B] border border-[#D97757]/30 text-[10px] font-semibold">
                                  <Check className="w-2.5 h-2.5" />
                                  <span>使用中</span>
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  disabled={busyAction === "customize"}
                                  onClick={() => {
                                    setSpeciesDraft(breed.species);
                                    void runPetInteract(
                                      {
                                        action: "customize",
                                        species: breed.species,
                                        customAvatarId: breed.id,
                                      },
                                      {
                                        pop: `${breed.name} ✨`,
                                        pose: "happy",
                                        line: `已切换到 3D「${breed.name}」，快摸摸我吧 ✨`,
                                      }
                                    );
                                  }}
                                  className="inline-flex items-center justify-center px-2 py-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[#D97757]/55 hover:bg-[var(--accent-soft)] hover:text-[#B95738] dark:hover:text-[#F09A7B] text-[10px] font-semibold text-[var(--text-primary)] transition-colors cursor-pointer disabled:opacity-50"
                                >
                                  切换
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              ) : (
                <div className="rounded-2xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-elevated)]/70 px-3 py-2 text-[10.5px] leading-relaxed text-[var(--text-muted)]">
                  星轨星灵使用下方的 4 款星穹配色与星灵小屋配饰，也可直接导入自己的 3D 模型或立绘。
                </div>
              )}

              {/* User Custom 3D / Avatar Pack Importer Card (ONLY non-preset user imports) */}
              <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/90 p-2.5 space-y-2">
                <div className="flex items-center justify-between gap-1.5">
                  <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--text-primary)]">
                    <Box className="w-3.5 h-3.5 text-[#D97757] shrink-0" />
                    <span>
                      我的自定义导入
                      {userCustomAvatars.length > 0
                        ? `（${userCustomAvatars.length}）`
                        : ""}
                    </span>
                  </span>
                </div>
                <p className="text-[10px] leading-relaxed text-[var(--text-muted)]">
                  支持直接导入 VRoid Studio / Blender 导出的 .vrm / .glb 3D
                  模型，或自定义立绘图片（PNG/WebP/GIF）
                </p>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={importingAvatar}
                    onClick={() => void handleImportCustomAvatar()}
                    className="flex-1 inline-flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-xl bg-[#D97757] hover:bg-[#C66647] text-white text-[10.5px] font-semibold shadow-2xs transition-colors cursor-pointer disabled:opacity-60"
                  >
                    {importingAvatar ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <Upload className="w-3 h-3" />
                    )}
                    <span>{importingAvatar ? "导入中…" : "导入 3D / 形象"}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleOpenAvatarsFolder()}
                    className="inline-flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] hover:bg-[var(--bg-hover)] hover:border-[#D97757]/45 text-[10.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors cursor-pointer shrink-0"
                    title="打开本地形象包目录（可放置含 avatar.json 与多表情立绘的文件夹）"
                  >
                    <FolderOpen className="w-3 h-3 text-[#D97757]" />
                    <span>打开形象目录</span>
                  </button>
                </div>

                {userCustomAvatars.length > 0 && (
                  <div className="space-y-1 pt-0.5">
                    {userCustomAvatars.map((av) => {
                      const active = pet.custom_avatar_id === av.id;
                      const badgeLabel =
                        av.kind === "vrm"
                          ? "3D VRM"
                          : av.kind === "glb"
                          ? "3D GLB"
                          : "2D 立绘";
                      return (
                        <div
                          key={av.id}
                          className={`flex items-center gap-1.5 px-2 py-1.5 rounded-xl border transition-all ${
                            active
                              ? "border-[var(--accent)] bg-[var(--accent-soft)] shadow-2xs"
                              : "border-[var(--border-subtle)] bg-[var(--bg-card)] hover:bg-[var(--bg-hover)]"
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => void handleSelectCustomAvatar(av)}
                            className="flex-1 min-w-0 flex items-center gap-2 text-left cursor-pointer"
                          >
                            {(() => {
                              const thumb = getAvatarThumbnailUrl(av.id, av);
                              return thumb ? (
                                <img
                                  src={thumb}
                                  alt={av.name}
                                  className="w-6 h-6 rounded-md object-cover shrink-0 border border-[var(--border-subtle)]"
                                />
                              ) : null;
                            })()}
                            <span className="text-[11px] font-medium text-[var(--text-primary)] truncate">
                              {av.name}
                            </span>
                            <span
                              className={`px-1.5 py-0.2 rounded-full font-code text-[9px] shrink-0 border ${
                                av.kind === "sprite"
                                  ? "bg-amber-500/12 text-amber-700 dark:text-amber-300 border-amber-500/25"
                                  : "bg-[#D97757]/12 text-[#B95738] dark:text-[#F09A7B] border-[#D97757]/25"
                              }`}
                            >
                              {badgeLabel}
                            </span>
                            {active && (
                              <Check className="w-3 h-3 text-[var(--accent)] shrink-0 ml-auto" />
                            )}
                          </button>
                          <button
                            type="button"
                            disabled={deletingAvatarId === av.id}
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleDeleteCustomAvatar(av);
                            }}
                            className="p-1 rounded-lg text-[var(--text-muted)] hover:text-red-500 hover:bg-red-500/10 transition-colors cursor-pointer shrink-0 disabled:opacity-50"
                            title={`删除「${av.name}」`}
                          >
                            {deletingAvatarId === av.id ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : (
                              <Trash2 className="w-3 h-3" />
                            )}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Multi-Engine Companion Voice Studio (¥0 Free + Paid Cloud TTS & STT + 3D Lip-Sync) */}
              <CompanionVoicePanel
                voice={resolveVoiceConfig(careConfig.voice)}
                species={pet.species ?? "anime_girl"}
                emotion={pet.emotion ?? "happy"}
                petName={pet.name}
                onChange={(nextVoice) => {
                  void persistCareUpdate(
                    { ...careConfig, voice: nextVoice },
                    reminders
                  );
                }}
                onNotice={onNotice}
              />

              {/* 4-Skin Colorway Switcher */}
              <div className="space-y-1.5">
                <div className="text-[11px] font-semibold text-[var(--text-secondary)]">
                  配色风格
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  {PET_SKINS.map((sk) => {
                    const active = skinDraft === sk.id;
                    return (
                      <button
                        key={sk.id}
                        type="button"
                        onClick={() => setSkinDraft(sk.id)}
                        className={`flex items-center gap-2 px-2 py-1.5 rounded-xl border text-left transition-all cursor-pointer ${
                          active
                            ? "border-[var(--accent)] bg-[var(--accent-soft)]"
                            : "border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)]"
                        }`}
                      >
                        <span
                          className="w-4 h-4 rounded-full shrink-0 ring-1 ring-black/10"
                          style={{ background: sk.swatch }}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="text-[11px] font-medium truncate">
                            {sk.label}
                          </div>
                        </div>
                        {active && (
                          <Check className="w-3 h-3 text-[var(--accent)] shrink-0" />
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* 7-Personality Selector */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold text-[var(--text-secondary)]">
                    性格与说话风格（7 选 1）
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  {PET_PERSONALITIES.map((p) => {
                    const active = personalityDraft === p.id;
                    const isCustom = p.id === "custom";
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => setPersonalityDraft(p.id)}
                        className={`flex flex-col gap-0.5 px-2.5 py-2 rounded-xl border text-left transition-all cursor-pointer ${
                          isCustom ? "col-span-2" : ""
                        } ${
                          active
                            ? "border-[var(--accent)] bg-[var(--accent-soft)] shadow-2xs"
                            : "border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)]"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1">
                          <span className="text-[11.5px] font-semibold truncate">
                            {p.label}
                          </span>
                          <span className="px-1.5 py-0.2 rounded-full bg-[var(--bg-card)] border border-[var(--border-subtle)] text-[9px] text-[var(--text-muted)] shrink-0">
                            {p.tag}
                          </span>
                        </div>
                        <span className="text-[10px] text-[var(--text-muted)] line-clamp-1">
                          {p.summary}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Custom Personality System Setting Textarea + 4 One-Click Templates */}
              <div className="space-y-2 rounded-2xl border border-[#D97757]/28 bg-[var(--bg-elevated)] p-2.5">
                <div className="flex items-center justify-between gap-1">
                  <span className="text-[11px] font-semibold text-[var(--text-primary)] inline-flex items-center gap-1">
                    <Wand2 className="w-3 h-3 text-[#D97757]" />
                    <span>自定义性格 System Setting</span>
                  </span>
                  <span className="font-code text-[9.5px] text-[var(--text-muted)] tabular-nums">
                    {customPromptDraft.length}/4000
                  </span>
                </div>

                {/* 4 One-Click Girlfriend/Companion Presets */}
                <div className="flex flex-wrap gap-1">
                  {CUSTOM_PERSONA_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => {
                        setPersonalityDraft("custom");
                        setCustomPromptDraft(preset.prompt);
                      }}
                      className="px-2 py-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] hover:border-[#D97757]/50 hover:bg-[var(--accent-soft)] text-[10px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                      title={`一键载入「${preset.label}」模板`}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>

                <textarea
                  rows={6}
                  maxLength={4000}
                  value={customPromptDraft}
                  onChange={(e) => {
                    setCustomPromptDraft(e.target.value);
                    if (e.target.value.trim() && personalityDraft !== "custom") {
                      setPersonalityDraft("custom");
                    }
                  }}
                  placeholder="在这里编写专属 AI 女友/伴侣的性格、称呼方式、说话语气、相处边界与协作风格…（选择「自定义性格」后将在每一轮对话中注入）"
                  className="w-full px-2.5 py-2 rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] focus:border-[var(--accent)] text-[11.5px] leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none resize-y"
                />

                {savedBanner && (
                  <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-emerald-500/12 border border-emerald-500/25 text-[11px] text-emerald-700 dark:text-emerald-300 font-medium">
                    <Check className="w-3.5 h-3.5 shrink-0" />
                    <span>{savedBanner}</span>
                  </div>
                )}

                <button
                  type="button"
                  disabled={savingPersona}
                  onClick={() => void handleSavePersona()}
                  className="w-full inline-flex items-center justify-center gap-1.5 py-2 px-3 rounded-xl bg-gradient-to-r from-[#D97757] to-[#C86445] hover:from-[#CC6B4B] hover:to-[#BA583A] text-white text-xs font-semibold shadow-xs transition-all cursor-pointer disabled:opacity-60"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>{savingPersona ? "保存中…" : "保存性格设定"}</span>
                </button>
              </div>
            </div>
          ) : null}
        </aside>

      {/* RIGHT MAIN CONVERSATION COLUMN (wraps real Orrery live chat + composer) */}
      <div className="flex-1 min-w-0 h-full flex flex-col overflow-hidden">
        {/* Dedicated Sleek Companion Header Bar (container-width aware so buttons never clip!) */}
        <div className="shrink-0 h-12 px-3 border-b border-[var(--border-subtle)]/80 bg-[var(--bg-main)]/85 backdrop-blur-md flex items-center justify-between gap-2 overflow-hidden">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <button
              type="button"
              onClick={() => setStageOpen((v) => !v)}
              className="p-1.5 rounded-lg text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer shrink-0"
              title={stageOpen ? "收起伴侣面板" : "展开伴侣面板"}
            >
              {stageOpen ? (
                <PanelLeftClose className="w-4 h-4" />
              ) : (
                <PanelLeftOpen className="w-4 h-4" />
              )}
            </button>

            <div className="w-7 h-7 rounded-xl bg-[var(--accent-soft)] border border-[#D97757]/25 flex items-center justify-center shrink-0">
              <PetAvatar
                pet={pet}
                pose={effectivePose}
                size={26}
                animate={false}
              />
            </div>

            <div className="min-w-0">
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="text-[13px] font-semibold text-[var(--text-primary)] truncate">
                  {pet.name}
                </span>
                <span className="inline-flex items-center gap-1 text-[11px] text-[var(--text-muted)] shrink-0">
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${
                      isStreaming
                        ? "bg-[#D97757] animate-pulse"
                        : "bg-emerald-500"
                    }`}
                  />
                  {!isCompactHeader && (
                    <span>{isStreaming ? "思考中..." : "在线"}</span>
                  )}
                </span>
                {isWideHeader && (
                  <span className="inline-flex items-center px-2 py-0.2 rounded-full bg-[var(--accent-soft)] text-[#B95738] dark:text-[#F09A7B] border border-[#D97757]/25 text-[10.5px] font-medium shrink-0">
                    {personalityPillLabel}
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              disabled={triggeringKind !== null}
              onClick={() => void handleTriggerProactive("water")}
              className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] hover:border-[#D97757]/45 text-[11.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors cursor-pointer disabled:opacity-55"
              title="立即测试一条伴侣主动关怀推送"
            >
              {triggeringKind !== null ? (
                <Loader2 className="w-3.5 h-3.5 text-[#D97757] animate-spin" />
              ) : (
                <BellRing className="w-3.5 h-3.5 text-[#D97757]" />
              )}
              {isWideHeader && (
                <span>
                  {triggeringKind !== null ? "推送中…" : "测试推送"}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => {
                setStageOpen(true);
                setLeftTab("schedule");
              }}
              className={`inline-flex items-center gap-1 px-2 py-1.5 rounded-lg border text-[11.5px] font-medium transition-colors cursor-pointer ${
                stageOpen && leftTab === "schedule"
                  ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                  : "border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
              title="打开今日日程与准点提醒"
            >
              <CalendarCheck className="w-3.5 h-3.5 text-[#D97757]" />
              {!isCompactHeader && <span>日程</span>}
            </button>

            <button
              type="button"
              onClick={() => {
                setStageOpen(true);
                setLeftTab("care");
              }}
              className={`inline-flex items-center gap-1 px-2 py-1.5 rounded-lg border text-[11.5px] font-medium transition-colors cursor-pointer ${
                stageOpen && leftTab === "care"
                  ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                  : "border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
              title="打开关怀提醒、日历与远程离线通道面板"
            >
              <Bell className="w-3.5 h-3.5 text-[#D97757]" />
              {!isCompactHeader && <span>关怀</span>}
            </button>

            <button
              type="button"
              onClick={() => {
                setStageOpen(true);
                setLeftTab("journal");
              }}
              className={`inline-flex items-center gap-1 px-2 py-1.5 rounded-lg border text-[11.5px] font-medium transition-colors cursor-pointer ${
                stageOpen && leftTab === "journal"
                  ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                  : "border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
              title="打开永恒记忆手账、自动压缩与坚果云备份"
            >
              <BookOpen className="w-3.5 h-3.5 text-[#D97757]" />
              {isWideHeader && <span>记忆手账</span>}
            </button>

            <button
              type="button"
              onClick={() => {
                setStageOpen(true);
                setLeftTab("persona");
              }}
              className={`inline-flex items-center gap-1 px-2 py-1.5 rounded-lg border text-[11.5px] font-medium transition-colors cursor-pointer ${
                stageOpen && leftTab === "persona"
                  ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                  : "border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
              title="打开性格与 System Setting 面板"
            >
              <Wand2 className="w-3.5 h-3.5 text-[#D97757]" />
              {!isCompactHeader && <span>性格</span>}
            </button>

            {liveSpeakingId && (
              <button
                type="button"
                onClick={() => stopCompanionSpeech()}
                className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg border border-rose-500/50 bg-rose-500/15 hover:bg-rose-500/25 text-rose-600 dark:text-rose-300 text-[11.5px] font-semibold transition-colors cursor-pointer animate-pulse"
                title="立即停止当前语音朗读"
              >
                <Square className="w-3 h-3 fill-current" />
                <span>停止说话</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                const curVoice = resolveVoiceConfig(careConfig.voice);
                const nextAuto = !curVoice.auto_speak_replies;
                if (!nextAuto) {
                  stopCompanionSpeech();
                }
                void persistCareUpdate(
                  {
                    ...careConfig,
                    voice: {
                      ...curVoice,
                      enabled: nextAuto ? true : curVoice.enabled,
                      auto_speak_replies: nextAuto,
                      realtime_stream_speech: true,
                    },
                  },
                  reminders,
                  nextAuto
                    ? "已开启实时边说边播 ✨（可在「性格 → 语音互动」切换声线与风格）"
                    : "已关闭自动实时语音"
                );
              }}
              className={`inline-flex items-center gap-1 px-2 py-1.5 rounded-lg border text-[11.5px] font-medium transition-colors cursor-pointer ${
                careConfig.voice?.auto_speak_replies
                  ? "border-emerald-500/55 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 shadow-2xs"
                  : "border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
              title={
                careConfig.voice?.auto_speak_replies
                  ? "实时语音说话已开启（边生成边播报 + 3D 口型同步），点击关闭"
                  : "一键开启伴侣实时说话（边生成边开口，支持多风格与 3D 口型同步）"
              }
            >
              {careConfig.voice?.auto_speak_replies ? (
                <Volume2 className="w-3.5 h-3.5 text-emerald-500" />
              ) : (
                <VolumeX className="w-3.5 h-3.5 text-[var(--text-muted)]" />
              )}
              {!isCompactHeader && (
                <span>
                  {careConfig.voice?.auto_speak_replies ? "实时说话中" : "实时说话"}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => handleToggleCareField("skip_permissions")}
              className={`inline-flex items-center gap-1 px-2 py-1.5 rounded-lg border text-[11.5px] font-medium transition-colors cursor-pointer ${
                careConfig.skip_permissions
                  ? "border-amber-500/60 bg-amber-500/15 text-amber-700 dark:text-amber-300 shadow-2xs"
                  : "border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
              title={
                careConfig.skip_permissions
                  ? "当前已开启全自动免审批（--dangerously-skip-permissions），点击恢复弹窗确认"
                  : "开启私人伴侣全自动免审批（类似 --dangerously-skip-permissions，重启持续生效）"
              }
            >
              {careConfig.skip_permissions ? (
                <Zap className="w-3.5 h-3.5 text-amber-500 fill-amber-500/30" />
              ) : (
                <ShieldOff className="w-3.5 h-3.5 text-[var(--text-muted)]" />
              )}
              {!isCompactHeader && (
                <span>{careConfig.skip_permissions ? "免审批中" : "免审批"}</span>
              )}
            </button>

            <button
              type="button"
              onClick={onOpenSanctuary}
              className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] text-[11.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
              title="打开星灵小屋衣橱与四阶进化图鉴"
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Real Live Continuous Personal-Agent Chat Thread + Composer */}
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
          {children}
        </div>
      </div>
    </div>
  );
}
