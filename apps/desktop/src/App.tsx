import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { emit, listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import {
  Activity,
  AlertCircle,
  ArrowDown,
  Brain,
  Camera,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  Cloud,
  Code2,
  Compass,
  Copy,
  CornerDownLeft,
  Edit3,
  FileSpreadsheet,
  FileText,
  Folder,
  FolderKanban,
  FolderOpen,
  Globe,
  ImagePlus,
  Layers,
  LayoutGrid,
  ListTodo,
  Loader2,
  Maximize2,
  MessageCircle,
  Mic,
  Monitor,
  Moon,
  MoreHorizontal,
  Palette,
  PanelLeft,
  PanelRight,
  Plug,
  Plus,
  Presentation,
  RefreshCw,
  RotateCw,
  Search,
  Settings,
  Share,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Square,
  Star,
  Sun,
  Terminal,
  ThumbsDown,
  ThumbsUp,
  Trash2,
  Users,
  Volume2,
  VolumeX,
  Wrench,
  X,
  Zap,
} from "lucide-react";
import { sanitizeInputText } from "./utils/inputSanitizer";
import { api, isTauriRuntime } from "./api";
import { ArtifactStreamCard } from "./components/ArtifactStreamCard";
import { ArtifactsView, type LibraryCreateKind } from "./components/ArtifactsView";
import { AvatarLibraryView } from "./components/AvatarLibraryView";
import {
  countDesignArtboards,
  createStarterDesignCanvas,
  extractDesignArtboardTitles,
} from "./components/DesignStudio";
import { CommandPalette } from "./components/CommandPalette";
import { ComputerUseCard } from "./components/ComputerUseCard";
import { DesignView, ExploreView, PluginsView } from "./components/HubViews";
import { MarkdownView } from "./components/MarkdownView";
import {
  DEFAULT_UI_PREFS,
  MemoryModal,
  SettingsModal,
  SkillsModal,
  type SettingsTab,
  type UiPrefs,
} from "./components/Modals";
import {
  buildConversationMarkdown,
  exportPresentationWithDialog,
  exportSessionWithDialog,
  saveTextWithDialog,
  type PptExportFormat,
  type SessionExportFormat,
} from "./utils/exportHelper";
import { ProjectsView } from "./components/ProjectsView";
import { PersonalAgentView } from "./components/PersonalAgentView";
import {
  flushStreamingSpeech,
  isStreamingSpeechActiveFor,
  pushStreamingSpeechDelta,
  resolveVoiceConfig,
  speakCompanionText,
  startVoiceRecording,
  stopCompanionSpeech,
  subscribeVoiceSpeaking,
  type VoiceRecorderHandle,
} from "./utils/voicePlayer";
import {
  DEFAULT_PET_STATE,
  getPersonalityBubble,
  PET_EMOTIONS,
  PET_PERSONALITIES,
  PetAvatar,
  type PetMoodPose,
} from "./components/PetAvatar";
import { PetSanctuaryModal } from "./components/PetSanctuaryModal";
import { ScheduledView } from "./components/ScheduledView";
import { Workbench } from "./components/Workbench";
import type {
  AcpHarnessDescriptor,
  AgentEvent,
  AppSettings,
  ApprovalRequest,
  Artifact,
  ChecklistItem,
  CompanionMaintenanceReport,
  CompanionProactiveEventPayload,
  ComputerUseMode,
  ComputerUseSafetyEvent,
  ContentBlock,
  MemoryItem,
  Message,
  ModelDescriptor,
  PetState,
  Project,
  ProviderKind,
  ScheduledTask,
  Session,
  SkillDescriptor,
  TrajectoryEvent,
} from "./types";

function ClaudeStarburst({ className = "w-7 h-7" }: { className?: string }) {
  return (
    <svg viewBox="0 0 36 36" className={className} fill="none">
      <defs>
        <linearGradient id="orreryRingGrad" x1="6" y1="5" x2="30" y2="31" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#EC8B68" />
          <stop offset="52%" stopColor="#D97757" />
          <stop offset="100%" stopColor="#B85334" />
        </linearGradient>
        <linearGradient id="orreryOrbitGrad" x1="3" y1="26" x2="33" y2="10" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#D97757" stopOpacity="0.45" />
          <stop offset="55%" stopColor="#E69A7B" stopOpacity="0.92" />
          <stop offset="100%" stopColor="#F5C9AE" stopOpacity="0.98" />
        </linearGradient>
      </defs>
      {/* Back half of tilted planetary orbit */}
      <path
        d="M5.2 24.4C3.5 21.8 7.5 16.5 14.3 12.6C21.1 8.7 28.2 7.6 30.8 10.2"
        stroke="url(#orreryOrbitGrad)"
        strokeWidth="1.35"
        strokeLinecap="round"
        strokeOpacity="0.65"
      />
      {/* Sculptural terracotta Orrery "O" ring */}
      <circle
        cx="18"
        cy="18"
        r="9.8"
        stroke="url(#orreryRingGrad)"
        strokeWidth="4.4"
      />
      {/* Front sweep of tilted planetary orbit */}
      <path
        d="M30.8 10.2C32.5 12.8 28.5 18.1 21.7 22.0C14.9 25.9 7.8 27.0 5.2 24.4"
        stroke="url(#orreryOrbitGrad)"
        strokeWidth="1.55"
        strokeLinecap="round"
      />
      {/* Orbiting ivory-coral satellite sphere */}
      <circle cx="29.4" cy="12.1" r="2.6" fill="#D97757" />
      <circle cx="28.8" cy="11.5" r="1.05" fill="#FFF7EE" fillOpacity="0.92" />
    </svg>
  );
}

function providerDot(p: ProviderKind) {
  switch (p) {
    case "anthropic":
      return "bg-[#D97757]";
    case "openai":
      return "bg-emerald-500";
    case "gemini":
      return "bg-blue-500";
  }
}

function providerLabel(p: ProviderKind) {
  switch (p) {
    case "anthropic":
      return "Claude";
    case "openai":
      return "OpenAI";
    case "gemini":
      return "Gemini";
  }
}

function truncateLabel(val: unknown, max = 18): string {
  if (typeof val !== "string") return "";
  const clean = val.trim().replace(/\s+/g, " ");
  if (!clean) return "";
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

function basenameOf(val: unknown): string {
  if (typeof val !== "string" || !val.trim()) return "";
  const parts = val.trim().split(/[/\\]/);
  return truncateLabel(parts[parts.length - 1] || val, 24);
}

function friendlyToolName(
  name: string,
  input?: Record<string, unknown>
): string {
  if (name === "computer_use") {
    const action = typeof input?.action === "string" ? input.action : "";
    const wid =
      typeof input?.window_id === "number" && input.window_id > 0
        ? input.window_id
        : undefined;
    const appTarget = truncateLabel(input?.app_name, 14);
    const targetSuffix = appTarget
      ? ` · ${appTarget}`
      : wid
      ? ` · 窗口 #${wid}`
      : "";
    const actionMap: Record<string, string> = {
      screenshot: wid || appTarget ? "独立窗口截屏" : "桌面截图",
      click: wid || appTarget ? "窗口点击" : "桌面点击",
      left_click: wid || appTarget ? "窗口点击" : "桌面点击",
      right_click: "右键点击",
      double_click: "双击",
      triple_click: "三击选中",
      move_cursor: "移动光标",
      mouse_move: "移动光标",
      drag: "拖拽操作",
      type_text: "键盘输入",
      type: "键盘输入",
      key_press: "执行快捷键",
      key: "执行快捷键",
      scroll: "滚动画面",
      list_windows: "枚举应用窗口",
      inspect_ax_tree: "解析界面控件",
      ax_press: "点击界面控件",
      ax_set_value: "填写控件内容",
      hide_cursor: "收起代理光标",
      wait: "等待画面稳定",
    };
    return `${actionMap[action] ?? "桌面操控"}${targetSuffix}`;
  }

  if (name === "office_ppt_upsert_slide") {
    const idx =
      typeof input?.slide_index === "number" ? input.slide_index : undefined;
    const title = truncateLabel(input?.title, 14);
    if (idx && title) return `更新第 ${idx} 页「${title}」`;
    if (idx) return `更新第 ${idx} 页幻灯片`;
    return "更新幻灯片";
  }

  if (name === "office_ppt_inspect_slide") {
    const idx =
      typeof input?.slide_index === "number" ? input.slide_index : undefined;
    return idx ? `质检第 ${idx} 页排版` : "幻灯片排版质检";
  }

  if (name === "web_search") {
    const q = truncateLabel(input?.query, 16);
    return q ? `联网搜索「${q}」` : "联网搜索";
  }

  if (name === "read_skill") {
    const id = truncateLabel(input?.skill_id, 20);
    return id ? `加载技能 ${id}` : "加载 Skill";
  }

  if (
    name === "workspace_read_file" ||
    name === "workspace_write_file" ||
    name === "workspace_edit_file"
  ) {
    const file = basenameOf(input?.path);
    const verb =
      name === "workspace_read_file"
        ? "读取"
        : name === "workspace_write_file"
        ? "写入"
        : "编辑";
    return file ? `${verb} ${file}` : `${verb}文件`;
  }

  if (name === "companion_reminder_add") {
    const title = truncateLabel(input?.title, 16);
    return title ? `设置伴侣提醒「${title}」` : "设置伴侣提醒";
  }

  const map: Record<string, string> = {
    workspace_list_files: "浏览目录",
    workspace_search: "代码搜索",
    workspace_run_command: "终端执行",
    shell_exec: "终端执行",
    artifact_upsert: "生成 Artifact",
    whiteboard_update: "更新白板",
    whiteboard_upsert: "更新白板",
    office_create_docx: "生成 Word 文档",
    office_create_xlsx: "生成 Excel 表格",
    office_create_pptx: "生成 PPT 演示文稿",
    office_create_pptx_from_svgs: "生成矢量 PPT",
    design_get_directions: "读取设计方向",
    design_critique_artifact: "Design Jury 评审",
    design_canvas_upsert: "绘制 Design 多画板画布",
    design_artboard_patch: "微调 Design 单张画板",
    update_checklist: "更新任务清单",
    browser_open: "打开网页",
    browser_interact: "网页交互",
    memory_save: "保存记忆",
    memory_search: "检索记忆",
    companion_reminder_add: "设置伴侣提醒",
    companion_reminder_list: "查看提醒清单",
    daily_schedule_add: "写入今日日程",
    daily_schedule_list: "查看今日日程",
    daily_schedule_update: "更新日程状态",
    macos_calendar_today: "查看 macOS 日历",
    macos_reminders_list: "查看提醒事项",
    macos_reminders_add: "创建苹果提醒事项",
  };
  return map[name] ?? name;
}

function formatRelativeTime(iso: string): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return "刚刚";
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return "刚刚";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}分钟前`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}小时前`;
  const diffDay = Math.floor(diffHr / 24);
  return `${diffDay}天前`;
}

function formatClockTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "--:--:--";
  return date.toLocaleTimeString("zh-CN", {
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function harnessKindMeta(kind: string): {
  label: string;
  glyph: string;
  badgeClass: string;
  pillClass: string;
} {
  switch (kind) {
    case "turn_start":
      return {
        label: "回合开始",
        glyph: "▶",
        badgeClass:
          "bg-[var(--bg-subtle)] text-[var(--text-secondary)] border-[var(--border-subtle)]",
        pillClass:
          "bg-[var(--bg-card)] text-[var(--text-secondary)] border-[var(--border-subtle)]",
      };
    case "step_start":
      return {
        label: "步骤",
        glyph: "⚡",
        badgeClass:
          "bg-[var(--accent-soft)] text-[var(--accent)] border-[var(--accent)]/25",
        pillClass:
          "bg-[var(--accent-soft)]/70 text-[var(--accent)] border-[var(--accent)]/25",
      };
    case "context_compacted":
      return {
        label: "上下文压缩",
        glyph: "🗜",
        badgeClass:
          "bg-violet-500/12 text-violet-700 dark:text-violet-300 border-violet-500/25",
        pillClass:
          "bg-violet-500/10 text-violet-700 dark:text-violet-300 border-violet-500/25",
      };
    case "tool_wave_planned":
      return {
        label: "并发波次",
        glyph: "⚡",
        badgeClass:
          "bg-sky-500/12 text-sky-700 dark:text-sky-300 border-sky-500/25",
        pillClass:
          "bg-sky-500/10 text-sky-700 dark:text-sky-300 border-sky-500/25",
      };
    case "retry_scheduled":
      return {
        label: "自动重试",
        glyph: "↻",
        badgeClass:
          "bg-amber-500/12 text-amber-800 dark:text-amber-300 border-amber-500/25",
        pillClass:
          "bg-amber-500/10 text-amber-800 dark:text-amber-300 border-amber-500/25",
      };
    case "steering_injected":
      return {
        label: "中途纠偏",
        glyph: "🧭",
        badgeClass:
          "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/25",
        pillClass:
          "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/25",
      };
    case "doom_loop_nudge":
      return {
        label: "防循环提醒",
        glyph: "🛡",
        badgeClass:
          "bg-rose-500/12 text-rose-700 dark:text-rose-300 border-rose-500/25",
        pillClass:
          "bg-rose-500/10 text-rose-700 dark:text-rose-300 border-rose-500/25",
      };
    case "design_critique":
      return {
        label: "Design Jury 评审",
        glyph: "🎨",
        badgeClass:
          "bg-fuchsia-500/12 text-fuchsia-700 dark:text-fuchsia-300 border-fuchsia-500/25",
        pillClass:
          "bg-fuchsia-500/10 text-fuchsia-700 dark:text-fuchsia-300 border-fuchsia-500/25",
      };
    case "step_end":
      return {
        label: "步骤完成",
        glyph: "✓",
        badgeClass:
          "bg-[var(--bg-subtle)] text-[var(--text-muted)] border-[var(--border-subtle)]",
        pillClass:
          "bg-[var(--bg-card)] text-[var(--text-secondary)] border-[var(--border-subtle)]",
      };
    case "turn_end":
      return {
        label: "回合结束",
        glyph: "●",
        badgeClass:
          "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/25",
        pillClass:
          "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/25",
      };
    default:
      return {
        label: kind,
        glyph: "⚡",
        badgeClass:
          "bg-[var(--bg-subtle)] text-[var(--text-secondary)] border-[var(--border-subtle)]",
        pillClass:
          "bg-[var(--bg-card)] text-[var(--text-secondary)] border-[var(--border-subtle)]",
      };
  }
}

interface StreamingState {
  messageId: string;
  provider: ProviderKind;
  model: string;
  startedAt: number;
  text: string;
  thinking: string;
  harnessStatus?: {
    kind: string;
    summary: string;
    step: number;
    turn?: number;
  };
  tools: {
    id: string;
    name: string;
    input: Record<string, unknown>;
    output?: string;
    isError?: boolean;
    imageBase64?: string | null;
  }[];
  toolProgress?: {
    id: string;
    name: string;
    bytes: number;
    lines: number;
    targetLabel?: string | null;
    previewTail?: string | null;
    focusCount?: number;
  } | null;
}

interface ThinkingMilestone {
  label: string;
  tag: string;
}

function classifyMilestoneTag(text: string): string {
  const lower = text.toLowerCase();
  if (/修复|bug|报错|错误|冲突|问题|warn|error|fix|debug|wait|等等|不对|发现/.test(lower)) {
    return "排障";
  }
  if (/验证|检查|核对|测试|对比|质检|verify|check|test|inspect|audit|review/.test(lower)) {
    return "核查";
  }
  if (/设计|排版|布局|配色|视觉|样式|动画|渲染|canvas|webgl|svg|html|css|ui|design|layout/.test(lower)) {
    return "设计";
  }
  if (/实现|编写|代码|函数|组件|接口|工具|调用|write|implement|code|build|create|tool/.test(lower)) {
    return "构建";
  }
  if (/规划|步骤|方案|结构|架构|拆解|大纲|首先|接下来|然后|plan|step|structure|architect|first|next/.test(lower)) {
    return "规划";
  }
  if (/总结|结论|完成|最终|汇总|最后|summary|conclude|final|done|ready/.test(lower)) {
    return "收敛";
  }
  return "思考";
}

function cleanMilestoneText(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/^([#>*`\-•·]+|\d+[.)、:：]|第[一二三四五六七八九十\d]+[步页点节][:：]?|step\s*\d+[:.)]?)\s*/i, "")
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  const firstClause = cleaned.split(/[。！？!?；;\n]/)[0]?.trim() || cleaned;
  if (firstClause.length <= 36) return firstClause;
  return `${firstClause.slice(0, 36)}…`;
}

function isFillerThinking(text: string): boolean {
  const t = text.trim().toLowerCase();
  if (t.length < 4) return true;
  return /^(okay|ok|hmm+|um+|well|alright|sure|let me see|let's see|好的|嗯|好吧|让我看看|我来看看)[.。,，!！?？]*$/.test(
    t
  );
}

/**
 * Zero-LLM, real-time key milestone extractor for streaming reasoning traces
 * (works across Chinese & English traces from Claude, Qwen, DeepSeek, OpenAI, Gemini).
 */
function extractThinkingMilestones(thinking: string): ThinkingMilestone[] {
  if (!thinking.trim()) return [];
  const rawLines = thinking.split("\n");
  const milestones: ThinkingMilestone[] = [];
  let charsSinceLast = 0;

  const pushMilestone = (candidateRaw: string) => {
    const label = cleanMilestoneText(candidateRaw);
    if (isFillerThinking(label)) return;
    const norm = label.toLowerCase().replace(/[\s\p{P}]+/gu, "");
    if (norm.length < 3) return;
    const prev = milestones[milestones.length - 1];
    if (prev) {
      const prevNorm = prev.label.toLowerCase().replace(/[\s\p{P}]+/gu, "");
      if (
        prevNorm === norm ||
        prevNorm.startsWith(norm.slice(0, 10)) ||
        norm.startsWith(prevNorm.slice(0, 10))
      ) {
        // Update active tail milestone in place as the current sentence streams in
        if (label.length >= prev.label.length) {
          milestones[milestones.length - 1] = {
            label,
            tag: classifyMilestoneTag(label),
          };
        }
        return;
      }
    }
    milestones.push({
      label,
      tag: classifyMilestoneTag(label),
    });
    charsSinceLast = 0;
  };

  let prevWasBlank = true;
  for (const rawLine of rawLines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      prevWasBlank = true;
      continue;
    }

    const isHeading =
      /^#{1,4}\s+/.test(trimmed) ||
      /^\*\*[^*]{2,48}\*\*[:：]?$/.test(trimmed);
    const isNumberedOrStep =
      /^(\d+[.)、]|第[一二三四五六七八九十\d]+[步点阶段]|step\s*\d+[:.)])/i.test(
        trimmed
      );
    const isSemanticPivot =
      /^(首先|接下来|然后|现在|等等|注意|关键|核心|检查|验证|优化|修复|设计|规划|总结|最后|first[, ]|next[, ]|now[, ]|wait[, ]|let's |let me |need to |check |verify |design |implement |finally[, ])/i.test(
        trimmed
      );

    if (
      milestones.length === 0 ||
      isHeading ||
      isNumberedOrStep ||
      (prevWasBlank && (isSemanticPivot || charsSinceLast >= 140)) ||
      (isSemanticPivot && charsSinceLast >= 180)
    ) {
      pushMilestone(trimmed);
    } else {
      charsSinceLast += trimmed.length;
    }

    prevWasBlank = false;
  }

  return milestones.slice(-12);
}

function extractThinkingTopicFallback(thinking: string): string {
  const firstMeaningfulLine = thinking
    .split("\n")
    .map((l) =>
      l
        .trim()
        .replace(/^([#>*`\-•]+|\d+[.)、])\s*/, "")
        .replace(/\*\*/g, "")
        .trim()
    )
    .find((l) => l.length >= 2);
  if (!firstMeaningfulLine) return "思考过程";
  const firstSentence = firstMeaningfulLine.split(/[。！？!?；;]/)[0].trim();
  const candidate = firstSentence || firstMeaningfulLine;
  if (candidate.length <= 22) return candidate;
  return `${candidate.slice(0, 22)}…`;
}

function artifactKindMeta(kind: Artifact["kind"]) {
  switch (kind) {
    case "react":
      return { label: "React 应用", Icon: Sparkles, color: "text-[var(--accent)]" };
    case "html":
      return { label: "网页原型", Icon: Globe, color: "text-[var(--accent)]" };
    case "svg":
      return { label: "SVG 矢量图", Icon: Palette, color: "text-[var(--accent)]" };
    case "mermaid":
      return {
        label: "Mermaid 图表",
        Icon: Layers,
        color: "text-violet-600 dark:text-violet-400",
      };
    case "pptx":
      return {
        label: "PPT 演示文稿",
        Icon: Presentation,
        color: "text-orange-600 dark:text-orange-400",
      };
    case "xlsx":
      return {
        label: "Excel 表格",
        Icon: FileSpreadsheet,
        color: "text-emerald-600 dark:text-emerald-400",
      };
    case "docx":
      return {
        label: "Word 文档",
        Icon: FileText,
        color: "text-blue-600 dark:text-blue-400",
      };
    case "whiteboard":
      return { label: "协作白板", Icon: LayoutGrid, color: "text-[var(--accent)]" };
    case "design":
      return {
        label: "Orrery Design",
        Icon: Palette,
        color: "text-violet-600 dark:text-violet-400",
      };
    case "browser":
      return {
        label: "网页快照",
        Icon: Globe,
        color: "text-indigo-600 dark:text-indigo-400",
      };
    case "markdown":
      return {
        label: "Markdown 文档",
        Icon: FileText,
        color: "text-[var(--text-secondary)]",
      };
    default:
      return {
        label: "代码片段",
        Icon: Code2,
        color: "text-[var(--text-secondary)]",
      };
  }
}

/** Live heartbeat pill shown when a model is streaming long tool-call arguments silently */
function StreamingHeartbeatRow({
  startedAt,
  textLength,
  hasRunningTool,
}: {
  startedAt: number;
  textLength: number;
  hasRunningTool: boolean;
}) {
  const [now, setNow] = useState(() => Date.now());
  const lastTextChangeRef = useRef<{ len: number; at: number }>({
    len: textLength,
    at: Date.now(),
  });

  useEffect(() => {
    if (textLength !== lastTextChangeRef.current.len) {
      lastTextChangeRef.current = { len: textLength, at: Date.now() };
    }
  }, [textLength]);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  const elapsedSec = Math.max(1, Math.floor((now - startedAt) / 1000));
  const quietSec = Math.max(
    0,
    Math.floor((now - lastTextChangeRef.current.at) / 1000)
  );
  const mins = Math.floor(elapsedSec / 60);
  const secs = elapsedSec % 60;
  const timeStr = mins > 0 ? `${mins}m ${secs}s` : `${secs}s`;

  if (hasRunningTool) return null;

  return (
    <div className="pt-1.5 inline-flex items-center gap-2 text-[11.5px] text-[var(--text-muted)]">
      <Loader2 className="w-3.5 h-3.5 text-[var(--accent)] animate-spin shrink-0" />
      <span>
        {quietSec >= 2
          ? `模型正在后台流式生成工具内容 / 长代码…（${timeStr}）`
          : `正在流式输出…（${timeStr}）`}
      </span>
    </div>
  );
}

/** Claude Desktop thinking row with real-time extracted key reasoning milestones */
const MinimalThinkingRow = memo(function MinimalThinkingRow({
  thinking,
  isStreaming = false,
  startedAt,
}: {
  thinking: string;
  isStreaming?: boolean;
  startedAt?: number;
}) {
  const [expanded, setExpanded] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);

  useEffect(() => {
    if (!isStreaming || !startedAt) return;
    const tick = () =>
      setElapsedSec(Math.max(1, Math.floor((Date.now() - startedAt) / 1000)));
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [isStreaming, startedAt]);

  const milestones = useMemo(
    () => extractThinkingMilestones(thinking),
    [thinking]
  );
  const topic = useMemo(() => {
    const first = milestones[0];
    if (first) {
      const best = first.label;
      return best.length <= 24 ? best : `${best.slice(0, 24)}…`;
    }
    return extractThinkingTopicFallback(thinking);
  }, [milestones, thinking]);
  const activeMilestone = milestones[milestones.length - 1];
  const liveVisibleMilestones = milestones.slice(-4);

  return (
    <div className="mb-2">
      <button
        type="button"
        onClick={() => setExpanded(!expanded)}
        className="inline-flex items-center gap-1.5 text-[12px] text-[var(--text-muted)] hover:text-[var(--text-secondary)] transition-colors cursor-pointer max-w-full"
      >
        {isStreaming && (
          <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent)] animate-pulse shrink-0" />
        )}
        <span className="truncate">
          {isStreaming
            ? activeMilestone
              ? `正在思考 · ${activeMilestone.label}${elapsedSec > 0 ? ` (${elapsedSec}s)` : ""}`
              : `正在思考...${elapsedSec > 0 ? ` ${elapsedSec}s` : ""}`
            : topic}
        </span>
        {!isStreaming && milestones.length > 1 && (
          <span className="px-1.5 py-0.2 rounded-full bg-[var(--bg-subtle)] text-[10px] text-[var(--text-muted)] shrink-0">
            {milestones.length} 节点
          </span>
        )}
        {expanded ? (
          <ChevronDown className="w-3.5 h-3.5 shrink-0" />
        ) : (
          <ChevronRight className="w-3.5 h-3.5 shrink-0" />
        )}
      </button>

      {/* Live real-time reasoning milestones timeline while streaming */}
      {isStreaming && !expanded && liveVisibleMilestones.length > 0 && (
        <div className="mt-1.5 ml-0.5 pl-3 border-l border-[var(--border-subtle)] space-y-1">
          {liveVisibleMilestones.map((ms, idx) => {
            const isCurrent = idx === liveVisibleMilestones.length - 1;
            return (
              <div
                key={`${idx}-${ms.label.slice(0, 12)}`}
                className={`flex items-center gap-1.5 text-[11.5px] leading-snug ${
                  isCurrent
                    ? "text-[var(--text-primary)] font-medium"
                    : "text-[var(--text-muted)]"
                }`}
              >
                {isCurrent ? (
                  <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent)] animate-pulse shrink-0" />
                ) : (
                  <Check className="w-3 h-3 text-emerald-600/75 dark:text-emerald-400/75 shrink-0" />
                )}
                <span className="px-1 py-0 rounded bg-[var(--bg-subtle)] text-[9.5px] text-[var(--text-secondary)] shrink-0">
                  {ms.tag}
                </span>
                <span className="truncate">{ms.label}</span>
              </div>
            );
          })}
        </div>
      )}

      {expanded && (
        <div className="mt-1.5 pl-3 border-l-2 border-[var(--border-subtle)] space-y-2">
          {milestones.length > 1 && (
            <div className="flex flex-wrap gap-1.5">
              {milestones.map((ms, idx) => (
                <span
                  key={idx}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[var(--bg-card)] border border-[var(--border-subtle)] text-[10.5px] text-[var(--text-secondary)] max-w-full"
                >
                  <span className="text-[9.5px] text-[var(--accent)] font-medium shrink-0">
                    {idx + 1}. {ms.tag}
                  </span>
                  <span className="truncate max-w-[200px]">{ms.label}</span>
                </span>
              ))}
            </div>
          )}
          <div className="text-xs leading-relaxed text-[var(--text-secondary)] whitespace-pre-wrap max-h-60 overflow-y-auto">
            {thinking}
          </div>
        </div>
      )}
    </div>
  );
});

function compactToolInputForDisplay(input: Record<string, unknown>): string {
  const sanitized: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input)) {
    if (typeof v === "string" && v.length > 260) {
      sanitized[k] = `${v.slice(0, 140)}… (${v.length} chars)`;
    } else {
      sanitized[k] = v;
    }
  }
  return JSON.stringify(sanitized, null, 2);
}

interface InlineSlidePreviewItem {
  id: string;
  slideIndex: number;
  title: string;
  subtitle: string;
  bullets: string[];
  svg?: string;
  output?: string;
  isError?: boolean;
  running: boolean;
}

function extractInlineSlidePreviews(
  tools: {
    id: string;
    name: string;
    input: Record<string, unknown>;
    output?: string;
    isError?: boolean;
  }[]
): InlineSlidePreviewItem[] {
  const out: InlineSlidePreviewItem[] = [];
  for (const t of tools) {
    if (t.name !== "office_ppt_upsert_slide") continue;
    const rawIdx = t.input?.slide_index;
    const slideIndex =
      typeof rawIdx === "number" && Number.isFinite(rawIdx) ? rawIdx : out.length + 1;
    const title =
      typeof t.input?.title === "string" && t.input.title.trim()
        ? t.input.title.trim()
        : `第 ${slideIndex} 页`;
    const subtitle =
      typeof t.input?.subtitle === "string" ? t.input.subtitle.trim() : "";
    const bullets = Array.isArray(t.input?.bullets)
      ? t.input.bullets.filter((b): b is string => typeof b === "string").slice(0, 4)
      : [];
    const svg =
      typeof t.input?.svg === "string" && t.input.svg.includes("<svg")
        ? t.input.svg
        : undefined;
    out.push({
      id: t.id,
      slideIndex,
      title,
      subtitle,
      bullets,
      svg,
      output: t.output,
      isError: t.isError,
      running: t.output === undefined,
    });
  }
  return out;
}

function parseSlideQaBadge(item: InlineSlidePreviewItem): {
  label: string;
  toneClass: string;
} {
  if (item.running) {
    return {
      label: "渲染中…",
      toneClass: "bg-[var(--accent-soft)] text-[var(--accent)]",
    };
  }
  if (item.isError) {
    return {
      label: "渲染失败",
      toneClass: "bg-red-500/12 text-red-600 dark:text-red-400",
    };
  }
  const out = item.output ?? "";
  if (
    /status["']?\s*[:=]\s*["']?fail/i.test(out) ||
    /error|overflow|overlap|对比度|溢出|警告|warning/i.test(out)
  ) {
    if (
      /warnings["']?\s*:\s*\[\s*\]/i.test(out) &&
      !/fail/i.test(out)
    ) {
      return {
        label: "✓ 质检通过",
        toneClass: "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300",
      };
    }
    return {
      label: "⚠ 建议微调",
      toneClass: "bg-amber-500/12 text-amber-700 dark:text-amber-300",
    };
  }
  return {
    label: "✓ 已渲染",
    toneClass: "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300",
  };
}

/** Compact horizontal scrollable 16:9 slide gallery with click-to-lightbox stepping */
const InlineSlidePreviewStrip = memo(function InlineSlidePreviewStrip({
  slides,
  onOpenPptWorkbench,
  onLightboxChange,
}: {
  slides: InlineSlidePreviewItem[];
  onOpenPptWorkbench?: () => void;
  onLightboxChange?: (open: boolean) => void;
}) {
  const [zoomIdx, setZoomIdx] = useState<number | null>(null);
  const railRef = useRef<HTMLDivElement>(null);
  const zoomOpenRef = useRef(false);

  useEffect(() => {
    const isOpen = zoomIdx !== null;
    if (isOpen !== zoomOpenRef.current) {
      zoomOpenRef.current = isOpen;
      onLightboxChange?.(isOpen);
    }
  }, [zoomIdx, onLightboxChange]);

  useEffect(() => {
    return () => {
      if (zoomOpenRef.current) {
        zoomOpenRef.current = false;
        onLightboxChange?.(false);
      }
    };
  }, [onLightboxChange]);

  useEffect(() => {
    if (zoomIdx === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setZoomIdx(null);
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        e.stopPropagation();
        setZoomIdx((i) => {
          if (i === null) return null;
          const cur = Math.min(i, Math.max(0, slides.length - 1));
          return Math.max(0, cur - 1);
        });
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        e.stopPropagation();
        setZoomIdx((i) => {
          if (i === null) return null;
          const cur = Math.min(i, Math.max(0, slides.length - 1));
          return Math.min(slides.length - 1, cur + 1);
        });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [zoomIdx, slides.length]);

  if (slides.length === 0) return null;

  const isMulti = slides.length > 1;
  const safeZoomIdx =
    zoomIdx !== null ? Math.min(zoomIdx, Math.max(0, slides.length - 1)) : null;
  const zoomed = safeZoomIdx !== null ? slides[safeZoomIdx] : null;

  return (
    <>
      <div className="my-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)]/75 overflow-hidden">
        <div className="flex items-center justify-between px-3 py-1.5 text-[11.5px] text-[var(--text-secondary)]">
          <div className="flex items-center gap-1.5">
            <Presentation className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
            <span className="font-medium text-[var(--text-primary)]">
              幻灯片预览
            </span>
            <span className="px-1.5 py-0.2 rounded-full bg-[var(--bg-subtle)] text-[10px] text-[var(--text-muted)]">
              {slides.length} 页
            </span>
          </div>
          <div className="flex items-center gap-1">
            {isMulti && (
              <>
                <button
                  type="button"
                  onClick={() =>
                    railRef.current?.scrollBy({ left: -240, behavior: "smooth" })
                  }
                  className="p-1 rounded-md hover:bg-[var(--bg-hover)] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                  title="向左滚动"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() =>
                    railRef.current?.scrollBy({ left: 240, behavior: "smooth" })
                  }
                  className="p-1 rounded-md hover:bg-[var(--bg-hover)] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                  title="向右滚动"
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </>
            )}
            {onOpenPptWorkbench && (
              <button
                type="button"
                onClick={onOpenPptWorkbench}
                className="px-2 py-0.5 rounded-md hover:bg-[var(--bg-hover)] text-[10.5px] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                打开工作台
              </button>
            )}
          </div>
        </div>

        <div
          ref={railRef}
          className="px-3 pb-2.5 flex items-stretch gap-2 overflow-x-auto snap-x scroll-smooth"
        >
          {slides.map((slide, idx) => {
            const qa = parseSlideQaBadge(slide);
            const svgSrc = slide.svg
              ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(slide.svg)}`
              : null;
            return (
              <div
                key={slide.id}
                className={`group/slide shrink-0 snap-start rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] overflow-hidden hover:border-[var(--accent)]/70 transition-colors ${
                  isMulti ? "w-[200px]" : "w-[244px]"
                }`}
              >
                <div
                  onClick={() => setZoomIdx(idx)}
                  className="relative aspect-video w-full bg-[#11141B] overflow-hidden cursor-zoom-in"
                  title="点击放大查看幻灯片预览"
                >
                  {svgSrc ? (
                    <img
                      src={svgSrc}
                      alt={slide.title}
                      className="w-full h-full object-contain group-hover/slide:scale-[1.02] transition-transform duration-200"
                    />
                  ) : (
                    <div className="w-full h-full p-3 flex flex-col justify-center bg-gradient-to-br from-[#141923] to-[#1D2433] text-white">
                      <div className="text-[9px] uppercase tracking-wider text-orange-300/80 mb-0.5">
                        SLIDE {slide.slideIndex}
                      </div>
                      <div className="text-[11.5px] font-semibold leading-snug line-clamp-2">
                        {slide.title}
                      </div>
                      {slide.subtitle && (
                        <div className="text-[9.5px] text-white/70 mt-0.5 line-clamp-1">
                          {slide.subtitle}
                        </div>
                      )}
                    </div>
                  )}
                  <span className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded bg-black/60 text-white font-code text-[9.5px] leading-none">
                    P{slide.slideIndex}
                  </span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setZoomIdx(idx);
                    }}
                    className="absolute top-1.5 right-1.5 p-1 rounded-md bg-black/55 text-white opacity-0 group-hover/slide:opacity-100 transition-opacity cursor-pointer"
                    title="放大查看"
                  >
                    <Maximize2 className="w-3 h-3" />
                  </button>
                </div>
                <div className="px-2 py-1.5 flex items-center justify-between gap-1.5 text-[10.5px]">
                  <span className="font-medium text-[var(--text-primary)] truncate">
                    {slide.title}
                  </span>
                  <span
                    className={`px-1.5 py-0.5 rounded-full text-[9.5px] shrink-0 ${qa.toneClass}`}
                  >
                    {qa.label}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {safeZoomIdx !== null && zoomed && (
        <div
          onClick={() => setZoomIdx(null)}
          className="fixed inset-0 z-[60] bg-black/72 backdrop-blur-xs p-6 flex items-center justify-center"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-5xl max-h-[90vh] rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] overflow-hidden shadow-2xl flex flex-col"
          >
            <div className="flex items-center justify-between px-4 py-2.5 border-b border-[var(--border-subtle)] text-xs">
              <div className="flex items-center gap-2 min-w-0">
                <Presentation className="w-4 h-4 text-[var(--accent)] shrink-0" />
                <span className="font-medium truncate">
                  第 {zoomed.slideIndex} 页 · {zoomed.title}
                </span>
                {isMulti && (
                  <span className="text-[11px] font-code text-[var(--text-muted)] shrink-0">
                    {safeZoomIdx + 1} / {slides.length}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {onOpenPptWorkbench && (
                  <button
                    type="button"
                    onClick={() => {
                      setZoomIdx(null);
                      onOpenPptWorkbench();
                    }}
                    className="px-2.5 py-1 rounded-lg bg-[var(--bg-subtle)] hover:bg-[var(--bg-hover)] text-[var(--text-primary)] cursor-pointer"
                  >
                    在右侧工作台编辑
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setZoomIdx(null)}
                  className="p-1.5 rounded-lg hover:bg-[var(--bg-hover)] cursor-pointer"
                  title="关闭 (Esc)"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <div className="relative flex-1 min-h-0 p-5 bg-[#0E1117] flex items-center justify-center">
              {isMulti && safeZoomIdx > 0 && (
                <button
                  type="button"
                  onClick={() =>
                    setZoomIdx((i) => {
                      if (i === null) return null;
                      const cur = Math.min(i, Math.max(0, slides.length - 1));
                      return Math.max(0, cur - 1);
                    })
                  }
                  className="absolute left-3 z-10 p-2 rounded-full bg-black/60 hover:bg-black/80 text-white border border-white/15 cursor-pointer"
                  title="上一页 (←)"
                >
                  <ChevronLeft className="w-5 h-5" />
                </button>
              )}
              {zoomed.svg ? (
                <img
                  src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(zoomed.svg)}`}
                  alt={zoomed.title}
                  className="w-full max-h-[70vh] object-contain rounded-lg"
                />
              ) : (
                <div className="aspect-video w-full max-w-3xl p-10 rounded-xl bg-gradient-to-br from-[#141923] to-[#1D2433] text-white flex flex-col justify-center">
                  <div className="text-xs uppercase tracking-widest text-orange-300/80 mb-2">
                    SLIDE {zoomed.slideIndex}
                  </div>
                  <h3 className="text-xl font-semibold">{zoomed.title}</h3>
                  {zoomed.subtitle && (
                    <p className="text-xs text-white/75 mt-2">{zoomed.subtitle}</p>
                  )}
                  {zoomed.bullets.length > 0 && (
                    <ul className="mt-4 space-y-1.5 text-xs text-white/85 list-disc pl-5">
                      {zoomed.bullets.map((b, i) => (
                        <li key={i}>{b}</li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
              {isMulti && safeZoomIdx < slides.length - 1 && (
                <button
                  type="button"
                  onClick={() =>
                    setZoomIdx((i) => {
                      if (i === null) return null;
                      const cur = Math.min(i, Math.max(0, slides.length - 1));
                      return Math.min(slides.length - 1, cur + 1);
                    })
                  }
                  className="absolute right-3 z-10 p-2 rounded-full bg-black/60 hover:bg-black/80 text-white border border-white/15 cursor-pointer"
                  title="下一页 (→)"
                >
                  <ChevronRight className="w-5 h-5" />
                </button>
              )}
            </div>
            {isMulti && (
              <div className="px-4 py-2 border-t border-[var(--border-subtle)] bg-[var(--bg-card)] overflow-x-auto">
                <div className="mx-auto w-fit flex items-center gap-2">
                  {slides.map((s, idx) => (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => setZoomIdx(idx)}
                      className={`px-2 py-1 rounded-md text-[11px] font-code border cursor-pointer shrink-0 transition-colors ${
                        idx === safeZoomIdx
                          ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)] font-medium"
                          : "border-[var(--border-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                      }`}
                    >
                      P{s.slideIndex}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
});

/** Minimal 1:1 Claude Desktop grouped tool summary ("已使用 7 个工具，桌面截图 ›") */
const GroupedToolsRow = memo(function GroupedToolsRow({
  tools,
  live = false,
  onLightboxChange,
}: {
  tools: {
    id: string;
    name: string;
    input: Record<string, unknown>;
    output?: string;
    isError?: boolean;
    imageBase64?: string | null;
  }[];
  live?: boolean;
  toolProgress?: {
    id: string;
    name: string;
    bytes: number;
    lines: number;
    targetLabel?: string | null;
    previewTail?: string | null;
    focusCount?: number;
  } | null;
  onLightboxChange?: (open: boolean) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [zoomImg, setZoomImg] = useState<{ label: string; base64: string } | null>(
    null
  );
  const zoomOpenRef = useRef(false);

  useEffect(() => {
    const isOpen = zoomImg !== null;
    if (isOpen !== zoomOpenRef.current) {
      zoomOpenRef.current = isOpen;
      onLightboxChange?.(isOpen);
    }
  }, [zoomImg, onLightboxChange]);

  useEffect(() => {
    return () => {
      if (zoomOpenRef.current) {
        zoomOpenRef.current = false;
        onLightboxChange?.(false);
      }
    };
  }, [onLightboxChange]);

  useEffect(() => {
    if (!zoomImg) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setZoomImg(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [zoomImg]);

  if (tools.length === 0) return null;

  const toImgSrc = (raw: string) =>
    raw.startsWith("data:") ? raw : `data:image/png;base64,${raw}`;

  const running = tools.some((t) => t.output === undefined);
  const lastTool = tools[tools.length - 1];
  const lastLabel = friendlyToolName(lastTool.name, lastTool.input);

  return (
    <div className="my-1.5">
      <button
        onClick={() => setExpanded(!expanded)}
        className="inline-flex items-center gap-1.5 text-[12px] text-[var(--text-muted)] hover:text-[var(--text-secondary)] transition-colors cursor-pointer"
      >
        {running && (
          <Loader2 className="w-3.5 h-3.5 text-[var(--accent)] animate-spin" />
        )}
        <span>
          {running
            ? `正在调用 ${lastLabel}...`
            : tools.length === 1
            ? `已执行 ${lastLabel}`
            : `已使用 ${tools.length} 个工具，${lastLabel}`}
        </span>
        {expanded ? (
          <ChevronDown className="w-3.5 h-3.5" />
        ) : (
          <ChevronRight className="w-3.5 h-3.5" />
        )}
      </button>

      {live && !expanded && (
        <div className="mt-1.5 pl-3 border-l-2 border-[var(--accent)]/35 space-y-1">
          {tools.map((t, idx) => {
            const label = friendlyToolName(t.name, t.input);
            const inp = t.input ?? {};
            const hintRaw =
              (typeof inp.path === "string" && inp.path) ||
              (typeof inp.file_path === "string" && inp.file_path) ||
              (typeof inp.query === "string" && inp.query) ||
              (typeof inp.command === "string" && inp.command) ||
              (typeof inp.url === "string" && inp.url) ||
              (typeof inp.app_name === "string" && inp.app_name) ||
              (typeof inp.text === "string" && inp.text) ||
              "";
            const hint =
              hintRaw.length > 44 ? `${hintRaw.slice(0, 43)}…` : hintRaw;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setExpanded(true)}
                className="w-full flex items-center justify-between gap-2 px-2 py-1 rounded-lg bg-[var(--bg-card)]/80 hover:bg-[var(--bg-hover)]/75 border border-[var(--border-subtle)]/70 text-[11.5px] text-left transition-colors cursor-pointer"
                title="点击展开查看完整工具参数与返回内容"
              >
                <span className="flex items-center gap-1.5 min-w-0">
                  {t.output === undefined ? (
                    <Loader2 className="w-3 h-3 text-[var(--accent)] animate-spin shrink-0" />
                  ) : t.isError ? (
                    <AlertCircle className="w-3 h-3 text-red-500 shrink-0" />
                  ) : (
                    <CheckCircle2 className="w-3 h-3 text-emerald-600 dark:text-emerald-400 shrink-0" />
                  )}
                  <span className="font-code text-[10px] text-[var(--text-muted)] shrink-0">
                    {idx + 1}.
                  </span>
                  <span className="font-medium text-[var(--text-primary)] shrink-0">
                    {label}
                  </span>
                  {hint && (
                    <span className="font-code text-[10.5px] text-[var(--text-muted)] truncate">
                      {hint}
                    </span>
                  )}
                </span>
                <span
                  className={`text-[10px] shrink-0 ${
                    t.output === undefined
                      ? "text-[var(--accent)]"
                      : t.isError
                      ? "text-red-500"
                      : "text-emerald-600 dark:text-emerald-400"
                  }`}
                >
                  {t.output === undefined
                    ? "执行中"
                    : t.isError
                    ? "失败"
                    : "完成"}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {expanded && (
        <div className="mt-2 space-y-1.5 pl-3 border-l-2 border-[var(--border-subtle)]">
          {tools.map((t) => {
            const label = friendlyToolName(t.name, t.input);
            return (
              <div
                key={t.id}
                className="p-2.5 rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] text-xs space-y-1.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium flex items-center gap-1.5 min-w-0">
                    <Terminal className="w-3 h-3 text-[var(--text-muted)] shrink-0" />
                    <span className="truncate">{label}</span>
                    {label !== t.name && (
                      <span className="font-code text-[10px] text-[var(--text-muted)] shrink-0">
                        {t.name}
                      </span>
                    )}
                  </span>
                  <span
                    className={`inline-flex items-center gap-1 text-[10px] shrink-0 ${
                      t.output === undefined
                        ? "text-[var(--accent)]"
                        : t.isError
                        ? "text-red-500"
                        : "text-emerald-600 dark:text-emerald-400"
                    }`}
                  >
                    {t.output === undefined ? (
                      <>
                        <Loader2 className="w-3 h-3 animate-spin" /> 执行中
                      </>
                    ) : t.isError ? (
                      <>
                        <AlertCircle className="w-3 h-3" /> 失败
                      </>
                    ) : (
                      <>
                        <CheckCircle2 className="w-3 h-3" /> 完成
                      </>
                    )}
                  </span>
                </div>
                <pre className="font-code text-[11px] text-[var(--text-secondary)] overflow-x-auto max-h-24 whitespace-pre-wrap">
                  {compactToolInputForDisplay(t.input)}
                </pre>
                {t.imageBase64 && (
                  <button
                    type="button"
                    onClick={() =>
                      setZoomImg({ label, base64: t.imageBase64! })
                    }
                    className="block rounded-lg overflow-hidden border border-[var(--border-subtle)] hover:border-[var(--accent)] cursor-zoom-in transition-colors"
                    title="点击放大查看截图"
                  >
                    <img
                      src={toImgSrc(t.imageBase64)}
                      alt={label}
                      className="max-h-40 object-contain bg-white"
                    />
                  </button>
                )}
                {t.output && (
                  <pre className="font-code text-[11px] text-[var(--text-muted)] overflow-x-auto max-h-28 whitespace-pre-wrap">
                    {t.output.slice(0, 600)}
                  </pre>
                )}
              </div>
            );
          })}
        </div>
      )}

      {zoomImg && (
        <div
          onClick={() => setZoomImg(null)}
          className="fixed inset-0 z-[60] bg-black/60 backdrop-blur-xs p-8 flex items-center justify-center"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="max-w-5xl max-h-[88vh] rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] overflow-hidden shadow-2xl flex flex-col"
          >
            <div className="flex items-center justify-between px-4 py-2.5 border-b border-[var(--border-subtle)] text-xs">
              <span className="font-medium">{zoomImg.label}</span>
              <button
                type="button"
                onClick={() => setZoomImg(null)}
                className="p-1 rounded-lg hover:bg-[var(--bg-hover)] cursor-pointer"
                title="关闭 (Esc)"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 flex items-center justify-center overflow-auto">
              <img
                src={toImgSrc(zoomImg.base64)}
                alt={zoomImg.label}
                className="max-h-[76vh] max-w-full object-contain rounded-lg"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
});

function ApprovalCard({
  req,
  onResolve,
}: {
  req: ApprovalRequest;
  onResolve: (decision: "approve_once" | "approve_session" | "deny") => void;
}) {
  return (
    <div className="my-3 rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-card)] shadow-sm overflow-hidden text-xs">
      <div className="flex items-center gap-2 px-4 py-2.5 border-b border-[var(--border-subtle)]">
        <ShieldCheck className="w-4 h-4 text-[var(--accent)]" />
        <span className="font-medium text-[var(--text-primary)]">
          需要确认操作
        </span>
        <span className="font-code text-[11px] text-[var(--text-muted)] ml-auto">
          {req.tool_name}
        </span>
      </div>
      <div className="p-4 space-y-2.5">
        <div className="font-medium text-sm">{req.summary}</div>
        <div className="text-[11px] text-[var(--text-secondary)]">
          {req.details}
        </div>
        {req.diff && (
          <pre className="p-3 rounded-xl bg-[var(--bg-main)] border border-[var(--border-subtle)] font-code text-[11px] overflow-x-auto max-h-56 leading-relaxed">
            {req.diff.split("\n").map((line, i) => (
              <div
                key={i}
                className={
                  line.startsWith("+") && !line.startsWith("+++")
                    ? "text-emerald-700 dark:text-emerald-400 bg-emerald-500/10 px-1"
                    : line.startsWith("-") && !line.startsWith("---")
                    ? "text-red-600 dark:text-red-400 bg-red-500/10 px-1"
                    : "text-[var(--text-secondary)] px-1"
                }
              >
                {line}
              </div>
            ))}
          </pre>
        )}
        <div className="flex items-center gap-2 pt-1">
          <button
            onClick={() => onResolve("approve_session")}
            className="px-3.5 py-1.5 rounded-lg bg-[var(--text-primary)] text-[var(--bg-main)] font-medium hover:opacity-90 cursor-pointer"
          >
            允许（本会话不再询问）
          </button>
          <button
            onClick={() => onResolve("approve_once")}
            className="px-3.5 py-1.5 rounded-lg border border-[var(--border-strong)] hover:bg-[var(--bg-hover)] font-medium cursor-pointer"
          >
            仅这次
          </button>
          <button
            onClick={() => onResolve("deny")}
            className="px-3.5 py-1.5 rounded-lg text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            拒绝
          </button>
        </div>
      </div>
    </div>
  );
}

const FALLBACK_SETTINGS: AppSettings = {
  anthropic: { api_key: "", base_url: null, custom_models: [] },
  openai: { api_key: "", base_url: null, custom_models: ["qwen4-max"] },
  gemini: { api_key: "", base_url: null, custom_models: [] },
  default_provider: "openai",
  default_model: "qwen4-max",
  theme: "light",
  enable_thinking: true,
  thinking_budget_tokens: 8192,
  memory_enabled: true,
  default_workspace: null,
  webdav: {
    enabled: false,
    endpoint: "https://dav.jianguoyun.com/dav/",
    username: "",
    password: "",
    remote_dir: "claude-rust-sessions",
    auto_sync: false,
    auto_sync_interval_secs: 120,
  },
  computer_use: {
    dual_cursor_overlay: true,
    prefer_non_conflicting_input: true,
    require_action_confirmation: false,
    max_steps_per_turn: 25,
    execution_mode: "background",
    allow_drive_mode: false,
    esc_kill_switch: true,
    user_input_takeover: true,
    target_app: null,
  },
  system_prompt_extra: "",
  cowork_require_approval: true,
  mcp_servers: [],
  writing_style: "normal",
  web_search_enabled: true,
  search: {
    engine: "serper",
    serper_api_key: "",
    tavily_api_key: "",
    brave_api_key: "",
    custom_endpoint: null,
    max_results: 8,
    country: "",
    language: "",
  },
  max_output_tokens: 65536,
  context_window_tokens: 262144,
};

const FALLBACK_CATALOG: ModelDescriptor[] = [
  {
    id: "qwen4-max",
    provider: "openai",
    display_name: "qwen4-max",
    subtitle: "已配置模型",
    context_window: 128000,
    supports_thinking: true,
    supports_vision: true,
    supports_tools: true,
    supports_computer_use: true,
  },
];

type NavView =
  | "chat"
  | "personal_agent"
  | "projects"
  | "artifacts"
  | "avatars"
  | "scheduled"
  | "design"
  | "explore"
  | "plugins";

interface CustomFolder {
  id: string;
  name: string;
  color?: string;
  sessionIds: string[];
  expanded: boolean;
}

const FOLDER_COLORS = [
  "#D97757", // Terracotta
  "#3B82F6", // Ocean
  "#10B981", // Emerald
  "#8B5CF6", // Violet
  "#F59E0B", // Amber
  "#64748B", // Slate
] as const;

export function App() {
  const [catalog, setCatalog] = useState<ModelDescriptor[]>([]);
  const [acpHarnesses, setAcpHarnesses] = useState<AcpHarnessDescriptor[]>([]);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [allArtifacts, setAllArtifacts] = useState<Artifact[]>([]);
  const [scheduledTasks, setScheduledTasks] = useState<ScheduledTask[]>([]);

  const [navView, setNavView] = useState<NavView>("chat");
  const [navHistory, setNavHistory] = useState<NavView[]>(["chat"]);
  const [navIdx, setNavIdx] = useState(0);

  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [artifacts, setArtifacts] = useState<Artifact[]>([]);
  const [activeArtifactId, setActiveArtifactId] = useState<string | null>(null);
  const [artifactSelectNonce, setArtifactSelectNonce] = useState(0);
  const [browserForceNativeNonce, setBrowserForceNativeNonce] = useState(0);
  const [pendingBrowserUrl, setPendingBrowserUrl] = useState<string | null>(null);
  const [checklist, setChecklist] = useState<ChecklistItem[]>([]);
  const [memories, setMemories] = useState<MemoryItem[]>([]);
  const [skills, setSkills] = useState<SkillDescriptor[]>([]);
  const [pendingApproval, setPendingApproval] =
    useState<ApprovalRequest | null>(null);

  // UI reading & interaction preferences (font size, serif/sans, send key, auto-scroll, completion chime)
  const [uiPrefs, setUiPrefs] = useState<UiPrefs>(() => {
    try {
      const rawV2 = localStorage.getItem("cr_ui_prefs_v2");
      if (rawV2) return { ...DEFAULT_UI_PREFS, ...JSON.parse(rawV2) };
      const rawV1 = localStorage.getItem("cr_ui_prefs");
      if (rawV1) {
        const legacy = JSON.parse(rawV1) as Partial<UiPrefs>;
        return {
          ...DEFAULT_UI_PREFS,
          chatFontStyle: legacy.chatFontStyle ?? DEFAULT_UI_PREFS.chatFontStyle,
          sendKeyMode: legacy.sendKeyMode ?? DEFAULT_UI_PREFS.sendKeyMode,
          autoScroll: legacy.autoScroll ?? DEFAULT_UI_PREFS.autoScroll,
          completionSound:
            legacy.completionSound ?? DEFAULT_UI_PREFS.completionSound,
          fontSize: DEFAULT_UI_PREFS.fontSize,
        };
      }
    } catch {
      // ignore
    }
    return DEFAULT_UI_PREFS;
  });

  useEffect(() => {
    document.documentElement.style.setProperty(
      "--chat-font-size",
      `${uiPrefs.fontSize}px`
    );
    document.documentElement.style.setProperty(
      "--chat-font-family",
      uiPrefs.chatFontStyle === "serif" ? "var(--font-serif)" : "var(--font-sans)"
    );
    try {
      localStorage.setItem("cr_ui_prefs_v2", JSON.stringify(uiPrefs));
    } catch {
      // ignore
    }
  }, [uiPrefs]);

  // Background Nutstore WebDAV auto-sync timer
  useEffect(() => {
    if (!isTauriRuntime() || !settings?.webdav.enabled || !settings?.webdav.auto_sync) {
      return;
    }
    const intervalMs = Math.max(30, settings.webdav.auto_sync_interval_secs || 120) * 1000;
    const timer = setInterval(() => {
      api.syncSessionsWebdav().catch(() => {
        // silent background retry on next tick
      });
    }, intervalMs);
    return () => clearInterval(timer);
  }, [
    settings?.webdav.enabled,
    settings?.webdav.auto_sync,
    settings?.webdav.auto_sync_interval_secs,
  ]);

  const completionSoundRef = useRef(false);
  const audioCtxRef = useRef<AudioContext | null>(null);
  useEffect(() => {
    completionSoundRef.current = uiPrefs.completionSound;
  }, [uiPrefs.completionSound]);

  useEffect(() => {
    return () => {
      const ctx = audioCtxRef.current;
      audioCtxRef.current = null;
      if (ctx && ctx.state !== "closed") {
        void ctx.close().catch(() => {});
      }
    };
  }, []);

  const playCompletionChime = () => {
    if (!completionSoundRef.current) return;
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext;
      if (!AudioCtx) return;
      let ctx = audioCtxRef.current;
      if (!ctx || ctx.state === "closed") {
        ctx = new AudioCtx();
        audioCtxRef.current = ctx;
      }
      if (ctx.state === "suspended") {
        void ctx.resume().catch(() => {});
      }
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(587.33, ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.14);
      gain.gain.setValueAtTime(0.06, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.28);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.28);
    } catch {
      // ignore audio context restrictions
    }
  };

  // Custom collapsible folders (matching Claude Desktop sidebar folders like ENV >, Learning-Infra >)
  const [folders, setFolders] = useState<CustomFolder[]>(() => {
    try {
      const raw = localStorage.getItem("cr_custom_folders");
      if (raw) return JSON.parse(raw);
    } catch {
      // ignore
    }
    return [];
  });
  const [addingFolder, setAddingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");
  const [newFolderColor, setNewFolderColor] = useState<string>(FOLDER_COLORS[0]);
  const [includeActiveInNewFolder, setIncludeActiveInNewFolder] = useState(false);
  const [renamingFolderId, setRenamingFolderId] = useState<string | null>(null);
  const [renamingFolderName, setRenamingFolderName] = useState("");
  const [draggingSessionId, setDraggingSessionId] = useState<string | null>(null);
  const [dragOverFolderId, setDragOverFolderId] = useState<string | null>(null);
  const [moveMenuSessionId, setMoveMenuSessionId] = useState<string | null>(null);
  const [recentsOpen, setRecentsOpen] = useState(true);

  const assignSessionToFolder = (sessionId: string, targetFolderId: string | null) => {
    setFolders((prev) =>
      prev.map((f) => {
        const without = f.sessionIds.filter((id) => id !== sessionId);
        if (targetFolderId && f.id === targetFolderId) {
          return {
            ...f,
            expanded: true,
            sessionIds: [sessionId, ...without],
          };
        }
        return { ...f, sessionIds: without };
      })
    );
    setMoveMenuSessionId(null);
  };

  const handleCreateFolder = (e?: React.FormEvent) => {
    e?.preventDefault();
    const trimmed = newFolderName.trim();
    if (!trimmed) return;
    const newId = `f-${Date.now()}`;
    const initIds =
      includeActiveInNewFolder && activeSessionId ? [activeSessionId] : [];
    setFolders((prev) => {
      const cleaned =
        initIds.length > 0
          ? prev.map((f) => ({
              ...f,
              sessionIds: f.sessionIds.filter((id) => !initIds.includes(id)),
            }))
          : prev;
      return [
        ...cleaned,
        {
          id: newId,
          name: trimmed,
          color: newFolderColor,
          sessionIds: initIds,
          expanded: true,
        },
      ];
    });
    setNewFolderName("");
    setIncludeActiveInNewFolder(false);
    setAddingFolder(false);
    showExportToast(`已创建分组「${trimmed}」`);
  };

  const handleRenameFolder = (folderId: string) => {
    const trimmed = renamingFolderName.trim();
    if (trimmed) {
      setFolders((prev) =>
        prev.map((f) => (f.id === folderId ? { ...f, name: trimmed } : f))
      );
    }
    setRenamingFolderId(null);
    setRenamingFolderName("");
  };

  const handleCreateChatInFolder = async (folderId: string) => {
    const created = await createNewChat();
    if (created) {
      assignSessionToFolder(created.id, folderId);
    }
  };

  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [workbenchOpen, setWorkbenchOpen] = useState(false);
  const [workbenchWidth, setWorkbenchWidth] = useState(560);
  const [viewportWidth, setViewportWidth] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth : 1380
  );
  const [resizingSplit, setResizingSplit] = useState(false);
  const [cuMenuOpen, setCuMenuOpen] = useState(false);
  const [cuMenuAlignRight, setCuMenuAlignRight] = useState(false);
  const [cuAxGranted, setCuAxGranted] = useState<boolean | null>(null);
  const cuMenuRef = useRef<HTMLDivElement>(null);
  const [sessionMenuOpen, setSessionMenuOpen] = useState(false);
  const sessionMenuRef = useRef<HTMLDivElement>(null);
  const [renamingSession, setRenamingSession] = useState<{
    id: string;
    location: "header" | "sidebar";
  } | null>(null);
  const [renamingTitle, setRenamingTitle] = useState("");
  const [showChecklistDrawer, setShowChecklistDrawer] = useState(false);
  const [activityDrawerTab, setActivityDrawerTab] = useState<
    "checklist" | "trajectory"
  >("checklist");
  const [trajectory, setTrajectory] = useState<TrajectoryEvent[]>([]);
  const [trajectoryLoading, setTrajectoryLoading] = useState(false);

  const [composerText, setComposerText] = useState("");
  const [pendingImages, setPendingImages] = useState<
    { media_type: string; data_base64: string; name: string }[]
  >([]);
  const [steerToast, setSteerToast] = useState<string | null>(null);
  const [steeringBusy, setSteeringBusy] = useState(false);
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [plusMenuOpen, setPlusMenuOpen] = useState(false);
  const [toolsMenuOpen, setToolsMenuOpen] = useState(false);
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const [skillPopoverOpen, setSkillPopoverOpen] = useState(false);
  const [showScrollBtn, setShowScrollBtn] = useState(false);

  const [editingMsgId, setEditingMsgId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState("");
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);
  const [speakingMsgId, setSpeakingMsgId] = useState<string | null>(null);
  const [voiceRecording, setVoiceRecording] = useState(false);
  const [voiceTranscribing, setVoiceTranscribing] = useState(false);
  const voiceRecorderRef = useRef<VoiceRecorderHandle | null>(null);
  const [msgFeedback, setMsgFeedback] = useState<
    Record<string, "up" | "down" | undefined>
  >({});

  const [streamingBySession, setStreamingBySession] = useState<
    Record<string, StreamingState>
  >({});
  const streamingBySessionRef = useRef<Record<string, StreamingState>>({});
  const streaming = activeSessionId
    ? streamingBySession[activeSessionId] ?? null
    : null;
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [lastUserPrompt, setLastUserPrompt] = useState<string>("");
  const [shareMenuOpen, setShareMenuOpen] = useState(false);
  const [shareBusy, setShareBusy] = useState(false);
  const [exportToast, setExportToast] = useState<{
    message: string;
    path?: string;
    isError?: boolean;
  } | null>(null);
  const shareMenuRef = useRef<HTMLDivElement>(null);
  const exportToastTimerRef = useRef<number | null>(null);

  const showExportToast = (
    message: string,
    opts?: { path?: string; isError?: boolean }
  ) => {
    setExportToast({ message, path: opts?.path, isError: opts?.isError });
    if (exportToastTimerRef.current) {
      window.clearTimeout(exportToastTimerRef.current);
    }
    exportToastTimerRef.current = window.setTimeout(() => {
      setExportToast(null);
    }, 6500);
  };

  useEffect(() => {
    if (!shareMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (
        shareMenuRef.current &&
        !shareMenuRef.current.contains(e.target as Node)
      ) {
        setShareMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setShareMenuOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [shareMenuOpen]);
  useEffect(() => {
    if (!sessionMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (
        sessionMenuRef.current &&
        !sessionMenuRef.current.contains(e.target as Node)
      ) {
        setSessionMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSessionMenuOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [sessionMenuOpen]);

  const [emergencyStopped, setEmergencyStopped] = useState(false);

  const [showSettings, setShowSettings] = useState(false);
  const [settingsInitialTab, setSettingsInitialTab] =
    useState<SettingsTab>("providers");
  const [showMemory, setShowMemory] = useState(false);
  const [showSkills, setShowSkills] = useState(false);
  const [showCmdK, setShowCmdK] = useState(false);
  const [showPetModal, setShowPetModal] = useState(false);
  const [petState, setPetState] = useState<PetState>(DEFAULT_PET_STATE);
  const [hasCompanionUnread, setHasCompanionUnread] = useState(false);
  const [proactiveBanner, setProactiveBanner] = useState<{
    senderName: string;
    preview: string;
    sessionId: string;
  } | null>(null);
  const [anyLightboxOpen, setAnyLightboxOpen] = useState(false);

  const scrollBoxRef = useRef<HTMLDivElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const composerAreaRef = useRef<HTMLDivElement>(null);
  const profileAreaRef = useRef<HTMLDivElement>(null);
  const activeSessionIdRef = useRef<string | null>(activeSessionId);
  const navViewRef = useRef<NavView>(navView);
  const petNameRef = useRef<string>(petState.name);
  const petStateRef = useRef<PetState>(petState);
  petStateRef.current = petState;
  const petPersonalSessionIdRef = useRef<string | null>(
    petState.personal_session_id
  );
  const openPersonalAgentStudioRef = useRef<() => Promise<void>>(
    async () => {}
  );
  const proactiveBannerTimerRef = useRef<number | null>(null);
  const justCreatedSessionIdRef = useRef<string | null>(null);
  const userScrolledUpRef = useRef(false);
  const prevScrollTopRef = useRef(0);
  const stopFallbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const steerToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const trajectoryDrawerOpenRef = useRef(false);
  const pendingArtifactIdRef = useRef<string | null>(null);
  const browserMessagesRef = useRef<Map<string, Message[]>>(new Map());
  const createNewChatRef = useRef<() => void>(() => {});
  const artifactsRef = useRef<Artifact[]>(artifacts);
  artifactsRef.current = artifacts;
  const handleSendRef = useRef<
    (overrideText?: string, overrideSessionId?: string) => Promise<void>
  >(async () => {});

  useEffect(() => {
    navViewRef.current = navView;
    if (navView === "personal_agent") {
      setHasCompanionUnread(false);
      setProactiveBanner(null);
      if (proactiveBannerTimerRef.current !== null) {
        window.clearTimeout(proactiveBannerTimerRef.current);
        proactiveBannerTimerRef.current = null;
      }
    }
  }, [navView]);

  useEffect(() => {
    petNameRef.current = petState.name;
  }, [petState.name]);

  useEffect(() => {
    petPersonalSessionIdRef.current = petState.personal_session_id;
  }, [petState.personal_session_id]);

  useEffect(() => {
    return subscribeVoiceSpeaking((id) => setSpeakingMsgId(id));
  }, []);

  const refreshMemories = useCallback(async () => {
    if (!isTauriRuntime()) return;
    try {
      setMemories(await api.listMemories());
    } catch {
      // ignore memory refresh errors
    }
  }, []);

  const appendProactiveMessage = useCallback((msg: Message) => {
    setMessages((prev) =>
      prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]
    );
  }, []);

  useEffect(() => {
    trajectoryDrawerOpenRef.current =
      showChecklistDrawer && activityDrawerTab === "trajectory";
  }, [showChecklistDrawer, activityDrawerTab]);

  useEffect(() => {
    return () => {
      if (steerToastTimerRef.current) {
        clearTimeout(steerToastTimerRef.current);
      }
      if (stopFallbackTimerRef.current) {
        clearTimeout(stopFallbackTimerRef.current);
      }
      if (exportToastTimerRef.current) {
        window.clearTimeout(exportToastTimerRef.current);
      }
      if (proactiveBannerTimerRef.current !== null) {
        window.clearTimeout(proactiveBannerTimerRef.current);
      }
    };
  }, []);

  const showSteerNotice = (msg: string) => {
    setSteerToast(msg);
    if (steerToastTimerRef.current) {
      clearTimeout(steerToastTimerRef.current);
    }
    steerToastTimerRef.current = setTimeout(() => {
      setSteerToast(null);
      steerToastTimerRef.current = null;
    }, 3000);
  };

  const refreshTrajectory = async (sid?: string | null) => {
    const targetSid = sid ?? activeSessionIdRef.current;
    if (!targetSid) {
      setTrajectory([]);
      return;
    }
    if (!isTauriRuntime()) return;
    setTrajectoryLoading(true);
    try {
      const items = await api.getSessionTrajectory(targetSid, 60);
      if (activeSessionIdRef.current === targetSid) {
        setTrajectory(items);
      }
    } catch (e) {
      console.error("Failed to fetch trajectory:", e);
    } finally {
      setTrajectoryLoading(false);
    }
  };

  const handleClearTrajectory = async () => {
    const sid = activeSessionIdRef.current;
    if (!sid) return;
    if (isTauriRuntime()) {
      try {
        await api.clearSessionTrajectory(sid);
      } catch (e) {
        console.error("Failed to clear trajectory:", e);
      }
    }
    setTrajectory([]);
  };

  const updateSessionStreaming = useCallback(
    (
      sid: string,
      updater:
        | StreamingState
        | null
        | ((prev: StreamingState | null) => StreamingState | null)
    ) => {
      const prevRefVal = streamingBySessionRef.current[sid] ?? null;
      const nextRefVal =
        typeof updater === "function" ? updater(prevRefVal) : updater;
      if (nextRefVal !== prevRefVal) {
        if (nextRefVal === null) {
          const nextRefMap = { ...streamingBySessionRef.current };
          delete nextRefMap[sid];
          streamingBySessionRef.current = nextRefMap;
        } else {
          streamingBySessionRef.current = {
            ...streamingBySessionRef.current,
            [sid]: nextRefVal,
          };
        }
      }
      setStreamingBySession((prevMap) => {
        const prev = prevMap[sid] ?? null;
        const next = typeof updater === "function" ? updater(prev) : updater;
        if (next === prev) return prevMap;
        if (next === null) {
          if (!(sid in prevMap)) return prevMap;
          const nextMap = { ...prevMap };
          delete nextMap[sid];
          return nextMap;
        }
        return { ...prevMap, [sid]: next };
      });
    },
    []
  );

  const deltaBufferRef = useRef<{
    bySession: Record<string, { text: string; thinking: string }>;
    rafId: number | null;
  }>({ bySession: {}, rafId: null });

  const flushDeltaBuffer = useCallback(() => {
    const buf = deltaBufferRef.current;
    if (buf.rafId !== null) {
      cancelAnimationFrame(buf.rafId);
      buf.rafId = null;
    }
    const pending = buf.bySession;
    const sids = Object.keys(pending);
    if (sids.length === 0) return;
    buf.bySession = {};

    const nextRefMap = { ...streamingBySessionRef.current };
    let refChanged = false;
    for (const sid of sids) {
      const chunk = pending[sid];
      const cur = nextRefMap[sid];
      if (!cur || (!chunk.text && !chunk.thinking)) continue;
      nextRefMap[sid] = {
        ...cur,
        text: chunk.text ? cur.text + chunk.text : cur.text,
        thinking: chunk.thinking ? cur.thinking + chunk.thinking : cur.thinking,
      };
      refChanged = true;
    }
    if (refChanged) {
      streamingBySessionRef.current = nextRefMap;
    }

    setStreamingBySession((prevMap) => {
      let changed = false;
      const nextMap = { ...prevMap };
      for (const sid of sids) {
        const chunk = pending[sid];
        const cur = nextMap[sid];
        if (!cur || (!chunk.text && !chunk.thinking)) continue;
        nextMap[sid] = {
          ...cur,
          text: chunk.text ? cur.text + chunk.text : cur.text,
          thinking: chunk.thinking
            ? cur.thinking + chunk.thinking
            : cur.thinking,
        };
        changed = true;
      }
      return changed ? nextMap : prevMap;
    });
  }, []);

  const toolProgressBufferRef = useRef<{
    bySession: Record<
      string,
      {
        id: string;
        name: string;
        bytes: number;
        lines: number;
        targetLabel?: string | null;
        previewTail?: string | null;
      }
    >;
    timerId: ReturnType<typeof setTimeout> | null;
    lastFlushAt: number;
  }>({ bySession: {}, timerId: null, lastFlushAt: 0 });

  const flushToolProgressBuffer = useCallback(() => {
    const tpBuf = toolProgressBufferRef.current;
    if (tpBuf.timerId !== null) {
      clearTimeout(tpBuf.timerId);
      tpBuf.timerId = null;
    }
    const pending = tpBuf.bySession;
    const sids = Object.keys(pending);
    if (sids.length === 0) return;
    tpBuf.bySession = {};
    tpBuf.lastFlushAt = Date.now();

    const applyUpdates = (
      prevMap: Record<string, StreamingState>
    ): Record<string, StreamingState> => {
      let changed = false;
      const nextMap = { ...prevMap };
      for (const sid of sids) {
        const p = pending[sid];
        if (!p) continue;
        const cur: StreamingState = nextMap[sid] ?? {
          messageId: `live-${Date.now()}`,
          provider: "anthropic",
          model: "",
          startedAt: Date.now(),
          text: "",
          thinking: "",
          tools: [],
        };
        const isFirstForTool = cur.toolProgress?.id !== p.id;
        nextMap[sid] = {
          ...cur,
          toolProgress: {
            id: p.id,
            name: p.name,
            bytes: p.bytes,
            lines: p.lines,
            targetLabel: p.targetLabel ?? cur.toolProgress?.targetLabel ?? null,
            previewTail: p.previewTail ?? cur.toolProgress?.previewTail ?? null,
            focusCount: isFirstForTool ? 0 : cur.toolProgress?.focusCount ?? 0,
          },
        };
        changed = true;
      }
      return changed ? nextMap : prevMap;
    };

    streamingBySessionRef.current = applyUpdates(streamingBySessionRef.current);
    setStreamingBySession(applyUpdates);
  }, []);

  const selectSession = (id: string | null) => {
    flushDeltaBuffer();
    if (stopFallbackTimerRef.current) {
      clearTimeout(stopFallbackTimerRef.current);
      stopFallbackTimerRef.current = null;
    }
    activeSessionIdRef.current = id;
    setActiveSessionId(id);
  };

  const closeAllPopovers = () => {
    setModelMenuOpen(false);
    setPlusMenuOpen(false);
    setToolsMenuOpen(false);
    setProfileMenuOpen(false);
    setSkillPopoverOpen(false);
    setShareMenuOpen(false);
    setCuMenuOpen(false);
    setSessionMenuOpen(false);
  };

  const showToast = (msg: string, isError = false) => {
    showExportToast(msg, { isError });
  };

  const navigateTo = (next: NavView) => {
    if (next === navView) return;
    setNavView(next);
    setNavHistory((prev) => [...prev.slice(0, navIdx + 1), next]);
    setNavIdx((i) => i + 1);
  };

  const goBack = () => {
    if (navIdx > 0) {
      const ni = navIdx - 1;
      setNavIdx(ni);
      setNavView(navHistory[ni]);
    }
  };

  const goForward = () => {
    if (navIdx < navHistory.length - 1) {
      const ni = navIdx + 1;
      setNavIdx(ni);
      setNavView(navHistory[ni]);
    }
  };

  // Mirror client-side UI preferences & sidebar folders to SQLite so WebDAV sync restores them across devices
  const clientUiHydratedRef = useRef(false);
  const clientUiApplyingRemoteRef = useRef(false);
  const clientUiSaveTimerRef = useRef<number | null>(null);

  const applyHydratedClientUiState = useCallback((raw: Record<string, unknown> | null | undefined) => {
    if (!raw || typeof raw !== "object") return;
    clientUiApplyingRemoteRef.current = true;
    try {
      if (raw.ui_prefs_v2 && typeof raw.ui_prefs_v2 === "object") {
        const mergedPrefs = { ...DEFAULT_UI_PREFS, ...(raw.ui_prefs_v2 as Partial<UiPrefs>) };
        setUiPrefs(mergedPrefs);
        try {
          localStorage.setItem("cr_ui_prefs_v2", JSON.stringify(mergedPrefs));
        } catch {
          // ignore
        }
      }
      if (Array.isArray(raw.custom_folders)) {
        const nextFolders = raw.custom_folders as CustomFolder[];
        setFolders(nextFolders);
        try {
          localStorage.setItem("cr_custom_folders", JSON.stringify(nextFolders));
        } catch {
          // ignore
        }
      }
      if (typeof raw.auto_motion_cadence === "string" && raw.auto_motion_cadence.trim()) {
        try {
          localStorage.setItem("orrery.auto_motion_cadence", raw.auto_motion_cadence);
        } catch {
          // ignore
        }
      }
      if (typeof raw.browser_zoom === "number" && Number.isFinite(raw.browser_zoom)) {
        try {
          localStorage.setItem("cr_browser_zoom", String(raw.browser_zoom));
        } catch {
          // ignore
        }
      }
    } finally {
      window.setTimeout(() => {
        clientUiApplyingRemoteRef.current = false;
      }, 150);
    }
  }, []);

  const buildCurrentClientUiState = useCallback(
    (nextPrefs: UiPrefs, nextFolders: CustomFolder[]): Record<string, unknown> => {
      let autoCadence: string | undefined;
      let browserZoom: number | undefined;
      try {
        autoCadence = localStorage.getItem("orrery.auto_motion_cadence") ?? undefined;
        const z = Number(localStorage.getItem("cr_browser_zoom"));
        if (Number.isFinite(z) && z > 0) browserZoom = z;
      } catch {
        // ignore
      }
      return {
        ui_prefs_v2: nextPrefs,
        custom_folders: nextFolders,
        ...(autoCadence ? { auto_motion_cadence: autoCadence } : {}),
        ...(browserZoom ? { browser_zoom: browserZoom } : {}),
      };
    },
    []
  );

  // Hydrate persisted client UI state once on startup (or seed SQLite from existing localStorage)
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let cancelled = false;
    api
      .getClientUiState()
      .then((remote) => {
        if (cancelled) return;
        const hasRemote =
          remote &&
          typeof remote === "object" &&
          (Boolean(remote.ui_prefs_v2) ||
            (Array.isArray(remote.custom_folders) && remote.custom_folders.length > 0) ||
            typeof remote.auto_motion_cadence === "string" ||
            typeof remote.browser_zoom === "number");
        if (hasRemote) {
          applyHydratedClientUiState(remote);
        } else {
          const snapshot = buildCurrentClientUiState(uiPrefs, folders);
          api.saveClientUiState(snapshot).catch(() => {});
        }
        clientUiHydratedRef.current = true;
      })
      .catch(() => {
        clientUiHydratedRef.current = true;
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem("cr_custom_folders", JSON.stringify(folders));
    } catch {
      // ignore
    }
  }, [folders]);

  useEffect(() => {
    if (!isTauriRuntime() || !clientUiHydratedRef.current || clientUiApplyingRemoteRef.current) {
      return;
    }
    if (clientUiSaveTimerRef.current) {
      window.clearTimeout(clientUiSaveTimerRef.current);
    }
    clientUiSaveTimerRef.current = window.setTimeout(() => {
      const snapshot = buildCurrentClientUiState(uiPrefs, folders);
      api.saveClientUiState(snapshot).catch(() => {});
    }, 400);
    return () => {
      if (clientUiSaveTimerRef.current) {
        window.clearTimeout(clientUiSaveTimerRef.current);
      }
    };
  }, [uiPrefs, folders, buildCurrentClientUiState]);

  // Also persist autonomous motion cadence changes into SQLite client UI state
  useEffect(() => {
    if (!isTauriRuntime()) return;
    const unlisten = listen<string>("auto-motion-cadence-changed", () => {
      if (!clientUiHydratedRef.current || clientUiApplyingRemoteRef.current) return;
      const snapshot = buildCurrentClientUiState(uiPrefs, folders);
      api.saveClientUiState(snapshot).catch(() => {});
    });
    return () => {
      unlisten.then((u) => u());
    };
  }, [uiPrefs, folders, buildCurrentClientUiState]);

  const activeSession = useMemo(
    () => sessions.find((s) => s.id === activeSessionId) ?? null,
    [sessions, activeSessionId]
  );

  const anyModalOpen =
    showSettings || showMemory || showSkills || showCmdK || showPetModal;

  const livePetPose: PetMoodPose = useMemo(() => {
    if (pendingApproval) return "approval";
    if (errorBanner) return "error";
    if (streaming) {
      const activeTool = [...streaming.tools]
        .reverse()
        .find((t) => t.output === undefined);
      if (activeTool) {
        const n = activeTool.name.toLowerCase();
        if (n.startsWith("workspace_") || n === "shell_exec") return "coding";
        if (
          n.startsWith("artifact_") ||
          n.startsWith("office_") ||
          n.startsWith("whiteboard_") ||
          n.startsWith("design_")
        ) {
          return "designing";
        }
        if (n === "web_search" || n.startsWith("browser_")) return "browsing";
        if (n === "computer_use") return "automating";
      }
      return "thinking";
    }
    return "idle";
  }, [pendingApproval, errorBanner, streaming]);
  const isChatSurface = navView === "chat" || navView === "personal_agent";
  const isEmptyChat = isChatSurface && messages.length === 0 && !streaming;

  const sessionPrimaryArtifactKind = useMemo(() => {
    const map = new Map<string, Artifact["kind"]>();
    const priority = (k: Artifact["kind"]) =>
      k === "design"
        ? 5
        : k === "pptx" || k === "xlsx" || k === "docx"
        ? 4
        : k === "whiteboard"
        ? 3
        : k === "react" || k === "html" || k === "svg"
        ? 2
        : 1;
    for (const a of allArtifacts) {
      const prev = map.get(a.session_id);
      if (!prev || priority(a.kind) > priority(prev)) {
        map.set(a.session_id, a.kind);
      }
    }
    return map;
  }, [allArtifacts]);

  // Close open popovers on outside click or Escape
  useEffect(() => {
    const anyPop =
      modelMenuOpen ||
      plusMenuOpen ||
      toolsMenuOpen ||
      profileMenuOpen ||
      skillPopoverOpen;
    if (!anyPop) return;

    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      const insideComposer = composerAreaRef.current?.contains(target);
      const insideProfile = profileAreaRef.current?.contains(target);
      if (!insideComposer) {
        setModelMenuOpen(false);
        setPlusMenuOpen(false);
        setToolsMenuOpen(false);
        setSkillPopoverOpen(false);
      }
      if (!insideProfile) {
        setProfileMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        closeAllPopovers();
      }
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [
    modelMenuOpen,
    plusMenuOpen,
    toolsMenuOpen,
    profileMenuOpen,
    skillPopoverOpen,
  ]);

  // Smoothly auto-resize composer textarea height up to 160px
  useEffect(() => {
    const el = composerRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [composerText, isEmptyChat, navView]);

  // Auto-focus composer on new chat / session switch when no modal is open
  useEffect(() => {
    if (isChatSurface && !anyModalOpen) {
      requestAnimationFrame(() => composerRef.current?.focus());
    }
  }, [activeSessionId, isChatSurface, anyModalOpen]);

  // Global keyboard shortcuts (registered once; uses ref for createNewChat)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setShowCmdK((v) => !v);
      } else if ((e.metaKey || e.ctrlKey) && e.key === ",") {
        e.preventDefault();
        setShowSettings(true);
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "n") {
        e.preventDefault();
        createNewChatRef.current();
      } else if ((e.metaKey || e.ctrlKey) && e.key === "\\") {
        e.preventDefault();
        setWorkbenchOpen((v) => !v);
      } else if (
        (e.metaKey && e.shiftKey && e.key.toLowerCase() === "l") ||
        (e.altKey && e.code === "Space")
      ) {
        e.preventDefault();
        void openPersonalAgentStudioRef.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Boot sequence
  useEffect(() => {
    if (!isTauriRuntime()) {
      setCatalog(FALLBACK_CATALOG);
      setSettings(FALLBACK_SETTINGS);
      const demo: Session = {
        id: "demo-session",
        title: "新对话",
        mode: "chat",
        provider: "openai",
        model: "qwen4-max",
        project_id: null,
        workspace_dir: null,
        pinned: false,
        archived: false,
        sync_version: 1,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      setSessions([demo]);
      selectSession(demo.id);
      return;
    }

    (async () => {
      try {
        const [cat, cfg, sessList, mems, sks, projs, allArts, scheds, petSt, acps] =
          await Promise.all([
            api.getModelCatalog(),
            api.getSettings(),
            api.listSessions(),
            api.listMemories(),
            api.listSkills(),
            api.listProjects(),
            api.listAllArtifacts(),
            api.listScheduledTasks(),
            api.getPetState().catch(() => null),
            api.listAcpHarnesses().catch(() => [] as AcpHarnessDescriptor[]),
          ]);
        setCatalog(cat);
        setAcpHarnesses(acps);
        setSettings(cfg);
        setMemories(mems);
        setSkills(sks);
        setProjects(projs);
        setAllArtifacts(allArts);
        setScheduledTasks(scheds);
        if (petSt) {
          setPetState(petSt);
        }
        document.documentElement.classList.toggle("dark", cfg.theme === "dark");

        const personalSid = petSt?.personal_session_id ?? null;
        const firstNormalSession = sessList.find((s) => s.id !== personalSid);
        if (firstNormalSession) {
          setSessions(sessList);
          selectSession(firstNormalSession.id);
        } else {
          const created = await api.createSession({
            title: "新对话",
            mode: "chat",
            provider: cfg.default_provider,
            model: cfg.default_model,
          });
          setSessions([created, ...sessList]);
          selectSession(created.id);
        }
      } catch (err) {
        console.error("Bootstrap failed:", err);
        setErrorBanner(`初始化失败：${String(err)}`);
      }
    })();
  }, []);

  // Keep browser-preview messages map synchronized per session
  useEffect(() => {
    if (!isTauriRuntime() && activeSessionId) {
      browserMessagesRef.current.set(activeSessionId, messages);
    }
  }, [activeSessionId, messages]);

  // Load messages & artifacts on session change
  useEffect(() => {
    flushDeltaBuffer();
    if (stopFallbackTimerRef.current) {
      clearTimeout(stopFallbackTimerRef.current);
      stopFallbackTimerRef.current = null;
    }
    activeSessionIdRef.current = activeSessionId;
    if (
      activeSessionId &&
      activeSessionId === justCreatedSessionIdRef.current
    ) {
      justCreatedSessionIdRef.current = null;
      return;
    }
    setTrajectory([]);
    setSteerToast(null);
    setSessionMenuOpen(false);
    setRenamingSession(null);
    if (!activeSessionId) return;
    if (!isTauriRuntime()) {
      setErrorBanner(null);
      setMessages(browserMessagesRef.current.get(activeSessionId) ?? []);
      return;
    }
    setErrorBanner(null);
    setChecklist([]);
    setPendingApproval(null);
    userScrolledUpRef.current = false;
    prevScrollTopRef.current = 0;
    (async () => {
      try {
        const [msgs, arts, savedChecklist, savedTrajectory] = await Promise.all([
          api.listMessages(activeSessionId),
          api.listArtifacts(activeSessionId),
          api.getSessionChecklist(activeSessionId).catch(() => [] as ChecklistItem[]),
          api.getSessionTrajectory(activeSessionId, 120).catch(() => [] as TrajectoryEvent[]),
        ]);
        if (activeSessionIdRef.current !== activeSessionId) return;
        setMessages(msgs);
        setArtifacts(arts);
        setChecklist(savedChecklist);
        setTrajectory(savedTrajectory);
        const requestedArtId = pendingArtifactIdRef.current;
        pendingArtifactIdRef.current = null;
        if (requestedArtId && arts.some((a) => a.id === requestedArtId)) {
          setActiveArtifactId(requestedArtId);
        } else {
          setActiveArtifactId(arts[0]?.id ?? null);
          if (arts.length === 0) {
            setWorkbenchOpen(false);
          }
        }
      } catch (err) {
        console.error("Failed to load session data:", err);
      }
    })();
  }, [activeSessionId]);

  // Load persisted Harness trajectory when opening the Trajectory tab
  useEffect(() => {
    if (showChecklistDrawer && activityDrawerTab === "trajectory" && activeSessionId) {
      refreshTrajectory(activeSessionId);
    }
  }, [showChecklistDrawer, activityDrawerTab, activeSessionId]);

  // Track viewport width so narrowing the window never squishes the chat column
  useEffect(() => {
    const onResize = () => {
      const w = window.innerWidth;
      setViewportWidth(w);
      if (w < 980 && workbenchOpen && sidebarOpen) {
        setSidebarOpen(false);
      }
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [workbenchOpen, sidebarOpen]);

  // Close Computer-Use popover on outside click / Esc & probe macOS Accessibility status
  useEffect(() => {
    if (!cuMenuOpen) return;
    if (cuMenuRef.current) {
      const rect = cuMenuRef.current.getBoundingClientRect();
      setCuMenuAlignRight(rect.left + 296 > window.innerWidth);
    }
    const probeAx = () => {
      if (!isTauriRuntime()) return;
      api
        .computerUseAccessibilityStatus()
        .then((ok) => setCuAxGranted(ok))
        .catch(() => setCuAxGranted(null));
    };
    probeAx();
    const onDown = (e: MouseEvent) => {
      if (cuMenuRef.current && !cuMenuRef.current.contains(e.target as Node)) {
        setCuMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setCuMenuOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    window.addEventListener("focus", probeAx);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("focus", probeAx);
    };
  }, [cuMenuOpen]);

  // Split-pane resize (respects sidebar + minimum chat width >= 360px)
  useEffect(() => {
    if (!resizingSplit) return;
    const onMove = (e: MouseEvent) => {
      const sidebarReserve = sidebarOpen ? 252 : 0;
      const maxW = Math.max(300, window.innerWidth - sidebarReserve - 360);
      const next = Math.max(300, Math.min(maxW, window.innerWidth - e.clientX));
      setWorkbenchWidth(next);
    };
    const onUp = () => setResizingSplit(false);
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [resizingSplit, sidebarOpen]);

  const effectiveWorkbenchWidth = useMemo(() => {
    const sidebarReserve = sidebarOpen ? 252 : 0;
    const maxW = Math.max(280, viewportWidth - sidebarReserve - 360);
    return Math.min(workbenchWidth, maxW);
  }, [workbenchWidth, viewportWidth, sidebarOpen]);

  const openPersonalAgentStudio = useCallback(async () => {
    try {
      if (isTauriRuntime()) {
        const sess = await api.getOrCreatePetSession();
        const list = await api.listSessions().catch(() => null);
        if (list) {
          setSessions(list);
        } else {
          setSessions((prev) =>
            prev.some((item) => item.id === sess.id) ? prev : [sess, ...prev]
          );
        }
        setPetState((prev) =>
          prev.personal_session_id === sess.id
            ? prev
            : { ...prev, personal_session_id: sess.id }
        );
        selectSession(sess.id);
        navigateTo("personal_agent");
        setShowPetModal(false);
        requestAnimationFrame(() => composerRef.current?.focus());
        showSteerNotice(`已进入「${petState.name}」私人伴侣工作台 ✨`);
      } else {
        const previewId =
          petState.personal_session_id || "personal-agent-preview";
        setSessions((prev) => {
          if (prev.some((item) => item.id === previewId)) return prev;
          const now = new Date().toISOString();
          return [
            {
              id: previewId,
              title: `${petState.name} · 私人伴侣`,
              mode: "chat",
              provider: settings?.default_provider ?? "openai",
              model: settings?.default_model ?? "qwen4-max",
              project_id: null,
              workspace_dir: null,
              pinned: false,
              archived: false,
              sync_version: 1,
              created_at: now,
              updated_at: now,
            },
            ...prev,
          ];
        });
        setPetState((prev) =>
          prev.personal_session_id === previewId
            ? prev
            : { ...prev, personal_session_id: previewId }
        );
        selectSession(previewId);
        navigateTo("personal_agent");
        setShowPetModal(false);
        requestAnimationFrame(() => composerRef.current?.focus());
      }
    } catch (err) {
      showToast(`打开私人伴侣工作台失败：${String(err)}`, true);
    }
  }, [
    petState.name,
    petState.personal_session_id,
    settings?.default_model,
    settings?.default_provider,
  ]);

  useEffect(() => {
    openPersonalAgentStudioRef.current = openPersonalAgentStudio;
  }, [openPersonalAgentStudio]);

  // If the main window was recreated specifically to open Personal Agent Studio (`?open_personal=1`)
  const openedFromQueryRef = useRef(false);
  useEffect(() => {
    if (openedFromQueryRef.current) return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("open_personal") === "1") {
      openedFromQueryRef.current = true;
      const t = window.setTimeout(() => {
        void openPersonalAgentStudioRef.current();
      }, 180);
      return () => window.clearTimeout(t);
    }
  }, []);

  // Listen for live pet state, floating pet quick-ask, & open-personal-session events
  useEffect(() => {
    if (!isTauriRuntime()) return;
    const unlistenPetState = listen<PetState>("pet-state-updated", (ev) => {
      setPetState(ev.payload);
    });
    const unlistenPetQuickAsk = listen<{ session_id: string; prompt?: string }>(
      "pet-quick-ask-sent",
      (ev) => {
        const sid = ev.payload.session_id;
        if (!sid) return;
        api
          .listSessions()
          .then((list) => setSessions(list))
          .catch(() => {});
        setPetState((prev) =>
          prev.personal_session_id === sid
            ? prev
            : { ...prev, personal_session_id: sid }
        );
        if (activeSessionIdRef.current === sid) {
          api
            .listMessages(sid)
            .then((fresh) => {
              if (activeSessionIdRef.current === sid) {
                setMessages(fresh);
              }
            })
            .catch(() => {});
          showSteerNotice("已同步桌面伴侣对话 ✨");
        }
      }
    );
    const unlistenApprovalResolved = listen<{ approval_id?: string }>(
      "approval-resolved",
      (ev) => {
        const resolvedId = ev.payload?.approval_id;
        if (!resolvedId) return;
        setPendingApproval((prev) =>
          prev?.approval_id === resolvedId ? null : prev
        );
      }
    );
    const unlistenOpenPersonal = listen<{ session_id?: string }>(
      "pet-open-personal-session",
      (ev) => {
        const sid = ev.payload?.session_id?.trim();
        if (!sid) {
          void openPersonalAgentStudioRef.current();
          return;
        }
        api
          .listSessions()
          .then((list) => setSessions(list))
          .catch(() => {});
        api
          .listMessages(sid)
          .then((fresh) => {
            if (activeSessionIdRef.current === sid) {
              setMessages(fresh);
            }
          })
          .catch(() => {});
        setPetState((prev) =>
          prev.personal_session_id === sid
            ? prev
            : { ...prev, personal_session_id: sid }
        );
        selectSession(sid);
        setNavView("personal_agent");
        setShowPetModal(false);
        showSteerNotice("已展开私人伴侣工作台 ✨");
      }
    );
    const unlistenProactive = listen<CompanionProactiveEventPayload>(
      "companion-proactive-message",
      (ev) => {
        const payload = ev.payload;
        if (!payload?.message) return;

        if (
          payload.session_id &&
          activeSessionIdRef.current === payload.session_id
        ) {
          appendProactiveMessage(payload.message);
        }

        const proactiveVoice = resolveVoiceConfig(
          petStateRef.current.care?.voice
        );
        if (proactiveVoice.auto_speak_proactive) {
          const spokenProactive = payload.message.blocks
            .filter(
              (b): b is { type: "text"; text: string } => b.type === "text"
            )
            .map((b) => b.text.trim())
            .filter(Boolean)
            .join(" ");
          if (spokenProactive) {
            void speakCompanionText({
              text: spokenProactive,
              speakingId: payload.message.id,
              emotion: petStateRef.current.emotion,
              voiceConfig: proactiveVoice,
            }).catch(() => {});
          }
        }

        if (navViewRef.current !== "personal_agent") {
          setHasCompanionUnread(true);
          const preview =
            payload.message.blocks
              .filter(
                (b): b is { type: "text"; text: string } => b.type === "text"
              )
              .map((b) => b.text.trim())
              .filter(Boolean)
              .join(" ") ||
            payload.title ||
            "发来了一条关怀提醒";
          setProactiveBanner({
            senderName: petNameRef.current || "伴侣",
            preview,
            sessionId: payload.session_id,
          });
          if (proactiveBannerTimerRef.current !== null) {
            window.clearTimeout(proactiveBannerTimerRef.current);
          }
          proactiveBannerTimerRef.current = window.setTimeout(() => {
            setProactiveBanner(null);
            proactiveBannerTimerRef.current = null;
          }, 11000);
        }
      }
    );

    const unlistenMaintenance = listen<CompanionMaintenanceReport>(
      "companion-maintenance-completed",
      (ev) => {
        const report = ev.payload;
        const personalSid = petPersonalSessionIdRef.current;
        if (personalSid && activeSessionIdRef.current === personalSid) {
          api
            .listMessages(personalSid)
            .then((fresh) => {
              if (activeSessionIdRef.current === personalSid) {
                setMessages(fresh);
              }
            })
            .catch(() => {});
        }
        api
          .listMemories()
          .then((mems) => setMemories(mems))
          .catch(() => {});
        api
          .getPetState()
          .then((freshPet) => setPetState(freshPet))
          .catch(() => {});
        if (report?.summary) {
          showSteerNotice(report.summary);
        } else {
          showSteerNotice("伴侣记忆整理与备份已完成");
        }
      }
    );

    const unlistenCloudSync = listen("cloud-sync-completed", () => {
      void (async () => {
        const [
          freshSessions,
          freshMemories,
          freshPet,
          freshProjects,
          freshTasks,
          freshSettings,
          freshClientUi,
        ] = await Promise.all([
          api.listSessions().catch(() => null),
          api.listMemories().catch(() => null),
          api.getPetState().catch(() => null),
          api.listProjects().catch(() => null),
          api.listScheduledTasks().catch(() => null),
          api.getSettings().catch(() => null),
          api.getClientUiState().catch(() => null),
        ]);
        if (freshSessions) setSessions(freshSessions);
        if (freshMemories) setMemories(freshMemories);
        if (freshPet) setPetState(freshPet);
        if (freshProjects) setProjects(freshProjects);
        if (freshTasks) setScheduledTasks(freshTasks);
        if (freshSettings) setSettings(freshSettings);
        if (freshClientUi) applyHydratedClientUiState(freshClientUi);

        const currentSid = activeSessionIdRef.current;
        if (currentSid && !streamingBySessionRef.current[currentSid]) {
          const [freshMsgs, freshArts, freshChecklist, freshTrajectory] =
            await Promise.all([
              api.listMessages(currentSid).catch(() => null),
              api.listArtifacts(currentSid).catch(() => null),
              api.getSessionChecklist(currentSid).catch(() => null),
              api.getSessionTrajectory(currentSid, 120).catch(() => null),
            ]);
          if (activeSessionIdRef.current === currentSid) {
            if (freshMsgs) setMessages(freshMsgs);
            if (freshArts) setArtifacts(freshArts);
            if (freshChecklist) setChecklist(freshChecklist);
            if (freshTrajectory) setTrajectory(freshTrajectory);
          }
        }
      })();
    });

    return () => {
      unlistenPetState.then((u) => u());
      unlistenPetQuickAsk.then((u) => u());
      unlistenApprovalResolved.then((u) => u());
      unlistenOpenPersonal.then((u) => u());
      unlistenProactive.then((u) => u());
      unlistenMaintenance.then((u) => u());
      unlistenCloudSync.then((u) => u());
    };
  }, [appendProactiveMessage, openPersonalAgentStudio, applyHydratedClientUiState]);

  // Listen to Freefall Esc x2 global kill switch & user-input takeover safety events
  useEffect(() => {
    if (!isTauriRuntime()) return;
    const unlisten = listen<ComputerUseSafetyEvent>(
      "computer-use-safety",
      (ev) => {
        if (ev.payload.decision === "kill_all") {
          setEmergencyStopped(true);
        }
        showExportToast(ev.payload.reason);
      }
    );
    return () => {
      unlisten.then((u) => u());
    };
  }, [showExportToast]);

  // Single persistent UAEP stream subscription (per-session streaming map preserves live deltas across session switches)
  useEffect(() => {
    if (!isTauriRuntime()) return;
    const unlistenPromise = listen<AgentEvent>("agent-event", (ev) => {
      const e = ev.payload;
      if (e.type === "session_title_updated") {
        setSessions((prev) =>
          prev.map((s) =>
            s.id === e.session_id ? { ...s, title: e.title } : s
          )
        );
        return;
      }

      const evSid = "session_id" in e ? e.session_id : activeSessionIdRef.current;
      const isCurrent = Boolean(evSid && evSid === activeSessionIdRef.current);

      switch (e.type) {
        case "message_start": {
          if (!evSid) break;
          flushDeltaBuffer();
          delete toolProgressBufferRef.current.bySession[evSid];
          if (isCurrent && stopFallbackTimerRef.current) {
            clearTimeout(stopFallbackTimerRef.current);
            stopFallbackTimerRef.current = null;
          }
          if (isCurrent) {
            setErrorBanner(null);
          }
          updateSessionStreaming(evSid, (prev) => ({
            messageId: e.message_id,
            provider: e.provider,
            model: e.model,
            startedAt: prev?.startedAt ?? Date.now(),
            text: "",
            thinking: "",
            harnessStatus: prev?.harnessStatus,
            tools: [],
          }));
          break;
        }
        case "harness_status":
          if (!evSid) break;
          updateSessionStreaming(evSid, (prev) => {
            const base: StreamingState = prev ?? {
              messageId: `live-${Date.now()}`,
              provider: "anthropic",
              model: "",
              startedAt: Date.now(),
              text: "",
              thinking: "",
              tools: [],
            };
            return {
              ...base,
              harnessStatus: {
                kind: e.kind,
                summary: e.summary,
                step: e.step,
                turn: e.turn,
              },
            };
          });
          if (isCurrent) {
            setTrajectory((prev) => {
              const nextSeq = (prev[prev.length - 1]?.seq ?? 0) + 1;
              return [
                ...prev.slice(-59),
                {
                  seq: nextSeq,
                  session_id: e.session_id,
                  turn: e.turn,
                  step: e.step,
                  kind: e.kind,
                  summary: e.summary,
                  meta: {},
                  timestamp: new Date().toISOString(),
                },
              ];
            });
          }
          break;
        case "text_delta": {
          if (!evSid) break;
          const buf = deltaBufferRef.current;
          const entry = buf.bySession[evSid] ?? (buf.bySession[evSid] = { text: "", thinking: "" });
          entry.text += e.delta;
          if (buf.rafId === null) {
            buf.rafId = requestAnimationFrame(flushDeltaBuffer);
          }
          const liveVoice = resolveVoiceConfig(petStateRef.current.care?.voice);
          const isCompanionDelta =
            evSid === petPersonalSessionIdRef.current ||
            (isCurrent && navViewRef.current === "personal_agent");
          if (
            isCompanionDelta &&
            liveVoice.auto_speak_replies &&
            liveVoice.realtime_stream_speech !== false
          ) {
            pushStreamingSpeechDelta(e.delta, {
              turnId: e.message_id || evSid,
              emotion: petStateRef.current.emotion,
              voiceConfig: liveVoice,
            });
          }
          break;
        }
        case "thinking_delta": {
          if (!evSid) break;
          const buf = deltaBufferRef.current;
          const entry = buf.bySession[evSid] ?? (buf.bySession[evSid] = { text: "", thinking: "" });
          entry.thinking += e.delta;
          if (buf.rafId === null) {
            buf.rafId = requestAnimationFrame(flushDeltaBuffer);
          }
          break;
        }
        case "tool_call_progress": {
          if (!evSid) break;
          const isVisualWork =
            e.name === "artifact_upsert" ||
            e.name === "office_create_docx" ||
            e.name === "office_create_xlsx" ||
            e.name === "office_create_pptx" ||
            e.name === "office_create_pptx_from_svgs" ||
            e.name === "office_ppt_upsert_slide" ||
            e.name.startsWith("office_ppt") ||
            e.name.startsWith("office_docx") ||
            e.name.startsWith("office_xlsx") ||
            e.name === "whiteboard_update" ||
            e.name === "whiteboard_upsert" ||
            e.name.startsWith("whiteboard") ||
            e.name === "design_canvas_upsert" ||
            e.name === "design_artboard_patch" ||
            e.name === "workspace_write_file" ||
            e.name === "workspace_edit_file";
          const tpBuf = toolProgressBufferRef.current;
          const prevQueued = tpBuf.bySession[evSid];
          const prevState = streamingBySessionRef.current[evSid];
          const isFirstProgressForTool =
            prevState?.toolProgress?.id !== e.tool_use_id &&
            prevQueued?.id !== e.tool_use_id;
          if (isCurrent && isVisualWork && isFirstProgressForTool) {
            setWorkbenchOpen(true);
          }
          tpBuf.bySession[evSid] = {
            id: e.tool_use_id,
            name: e.name,
            bytes: e.bytes,
            lines: e.lines,
            targetLabel:
              e.target_label ??
              (prevQueued?.id === e.tool_use_id ? prevQueued.targetLabel : null) ??
              (prevState?.toolProgress?.id === e.tool_use_id
                ? prevState.toolProgress.targetLabel
                : null),
            previewTail:
              e.preview_tail ??
              (prevQueued?.id === e.tool_use_id ? prevQueued.previewTail : null) ??
              (prevState?.toolProgress?.id === e.tool_use_id
                ? prevState.toolProgress.previewTail
                : null),
          };
          const elapsedMs = Date.now() - tpBuf.lastFlushAt;
          if (isFirstProgressForTool || elapsedMs >= 80) {
            flushToolProgressBuffer();
          } else if (tpBuf.timerId === null) {
            tpBuf.timerId = setTimeout(
              flushToolProgressBuffer,
              Math.max(16, 80 - elapsedMs)
            );
          }
          break;
        }
        case "tool_call_start":
          if (!evSid) break;
          flushDeltaBuffer();
          delete toolProgressBufferRef.current.bySession[evSid];
          updateSessionStreaming(evSid, (prev) => {
            const base: StreamingState = prev ?? {
              messageId: e.message_id || `live-${Date.now()}`,
              provider: "anthropic",
              model: "",
              startedAt: Date.now(),
              text: "",
              thinking: "",
              tools: [],
            };
            const exists = base.tools.some((t) => t.id === e.tool_use_id);
            return {
              ...base,
              toolProgress: null,
              tools: exists
                ? base.tools.map((t) =>
                    t.id === e.tool_use_id
                      ? { ...t, name: e.name, input: e.input }
                      : t
                  )
                : [
                    ...base.tools,
                    { id: e.tool_use_id, name: e.name, input: e.input },
                  ],
            };
          });
          break;
        case "tool_call_result":
          if (!evSid) break;
          flushDeltaBuffer();
          updateSessionStreaming(evSid, (prev) => {
            const base: StreamingState = prev ?? {
              messageId: `live-${Date.now()}`,
              provider: "anthropic",
              model: "",
              startedAt: Date.now(),
              text: "",
              thinking: "",
              tools: [],
            };
            const exists = base.tools.some((t) => t.id === e.tool_use_id);
            return {
              ...base,
              tools: exists
                ? base.tools.map((t) =>
                    t.id === e.tool_use_id
                      ? {
                          ...t,
                          output: e.output,
                          isError: e.is_error,
                          imageBase64: e.image_base64,
                        }
                      : t
                  )
                : [
                    ...base.tools,
                    {
                      id: e.tool_use_id,
                      name: e.name,
                      input: {},
                      output: e.output,
                      isError: e.is_error,
                      imageBase64: e.image_base64,
                    },
                  ],
            };
          });
          if (isCurrent) {
            setPendingApproval((prev) =>
              prev && prev.session_id === evSid && prev.tool_name === e.name
                ? null
                : prev
            );
          }
          if (
            !e.is_error &&
            isTauriRuntime() &&
            (e.name === "daily_schedule_add" ||
              e.name === "daily_schedule_update")
          ) {
            api
              .getPetState()
              .then((fresh) => setPetState(fresh))
              .catch(() => {});
          }
          break;
        case "approval_required":
          if (isCurrent) {
            setPendingApproval({
              approval_id: e.approval_id,
              session_id: e.session_id,
              tool_name: e.tool_name,
              summary: e.summary,
              details: e.details,
              diff: e.diff,
            });
          }
          break;
        case "browser_update":
          if (isCurrent) {
            if (e.url) setPendingBrowserUrl(e.url);
            setActiveArtifactId(`browser-${e.session_id}`);
            setArtifactSelectNonce((n) => n + 1);
            setBrowserForceNativeNonce((n) => n + 1);
            setWorkbenchOpen(true);
          }
          break;
        case "artifact_upsert":
          setAllArtifacts((prev) => {
            const exists = prev.some((a) => a.id === e.artifact.id);
            return exists
              ? prev.map((a) => (a.id === e.artifact.id ? e.artifact : a))
              : [e.artifact, ...prev];
          });
          if (isCurrent) {
            setArtifacts((prev) => {
              const exists = prev.some((a) => a.id === e.artifact.id);
              return exists
                ? prev.map((a) => (a.id === e.artifact.id ? e.artifact : a))
                : [e.artifact, ...prev];
            });
            setActiveArtifactId(e.artifact.id);
            if (e.artifact.kind === "browser") {
              setArtifactSelectNonce((n) => n + 1);
            }
            setWorkbenchOpen(true);
          }
          break;
        case "checklist_update":
          if (isCurrent) {
            setChecklist(e.items);
          }
          break;
        case "message_done": {
          if (!evSid) break;
          flushDeltaBuffer();
          delete toolProgressBufferRef.current.bySession[evSid];
          if (isCurrent && stopFallbackTimerRef.current) {
            clearTimeout(stopFallbackTimerRef.current);
            stopFallbackTimerRef.current = null;
          }
          const doneMsgId = e.message_id;
          const wasToolRound = Boolean(
            streamingBySessionRef.current[evSid]?.tools.length
          );
          const clearDoneStream = () =>
            updateSessionStreaming(evSid, (prev) =>
              prev && (prev.messageId === doneMsgId || prev.messageId === "__pending__")
                ? null
                : prev
            );
          if (isCurrent) {
            setPendingApproval((prev) =>
              prev?.session_id === evSid ? null : prev
            );
            api
              .listMessages(evSid)
              .then((fresh) => {
                if (activeSessionIdRef.current === evSid) {
                  setMessages(fresh);
                }
                clearDoneStream();
                const voiceCfg = resolveVoiceConfig(
                  petStateRef.current.care?.voice
                );
                const isCompanionSession =
                  evSid === petPersonalSessionIdRef.current ||
                  navViewRef.current === "personal_agent";
                if (
                  !wasToolRound &&
                  isCompanionSession &&
                  voiceCfg.auto_speak_replies
                ) {
                  const streamTurnKey = doneMsgId || evSid;
                  if (
                    voiceCfg.realtime_stream_speech !== false &&
                    isStreamingSpeechActiveFor(streamTurnKey)
                  ) {
                    flushStreamingSpeech({
                      turnId: streamTurnKey,
                      emotion: petStateRef.current.emotion,
                      voiceConfig: voiceCfg,
                    });
                  } else {
                    const lastAssistant = [...fresh]
                      .reverse()
                      .find((m) => m.role === "assistant");
                    const spokenText = lastAssistant?.blocks
                      .filter(
                        (b): b is { type: "text"; text: string } =>
                          b.type === "text"
                      )
                      .map((b) => b.text.trim())
                      .filter(Boolean)
                      .join("\n");
                    if (lastAssistant && spokenText) {
                      void speakCompanionText({
                        text: spokenText,
                        speakingId: lastAssistant.id,
                        emotion: petStateRef.current.emotion,
                        voiceConfig: voiceCfg,
                      }).catch(() => {});
                    }
                  }
                }
              })
              .catch((err) => {
                console.error("Failed to refresh messages after turn:", err);
                clearDoneStream();
              });
            if (trajectoryDrawerOpenRef.current) {
              api
                .getSessionTrajectory(evSid, 60)
                .then((items) => {
                  if (activeSessionIdRef.current === evSid) {
                    setTrajectory(items);
                  }
                })
                .catch(() => {});
            }
            if (navViewRef.current === "personal_agent") {
              api
                .listMemories()
                .then((mems) => setMemories(mems))
                .catch(() => {});
            }
            if (!wasToolRound) {
              playCompletionChime();
            }
          } else {
            clearDoneStream();
          }
          break;
        }
        case "error":
          if (!evSid) break;
          flushDeltaBuffer();
          delete toolProgressBufferRef.current.bySession[evSid];
          if (isCurrent && stopFallbackTimerRef.current) {
            clearTimeout(stopFallbackTimerRef.current);
            stopFallbackTimerRef.current = null;
          }
          updateSessionStreaming(evSid, null);
          if (isCurrent) {
            setPendingApproval((prev) =>
              prev?.session_id === evSid ? null : prev
            );
            setErrorBanner(e.message);
          }
          break;
      }
    });
    return () => {
      const buf = deltaBufferRef.current;
      if (buf.rafId !== null) {
        cancelAnimationFrame(buf.rafId);
        buf.rafId = null;
      }
      buf.bySession = {};
      const tpBuf = toolProgressBufferRef.current;
      if (tpBuf.timerId !== null) {
        clearTimeout(tpBuf.timerId);
        tpBuf.timerId = null;
      }
      tpBuf.bySession = {};
      unlistenPromise.then((u) => u());
    };
  }, [flushDeltaBuffer, flushToolProgressBuffer, updateSessionStreaming]);

  // Smart auto-scroll: only follow bottom when user has not scrolled up to read
  useEffect(() => {
    if (!uiPrefs.autoScroll || userScrolledUpRef.current) return;
    const rafId = requestAnimationFrame(() => {
      const el = scrollBoxRef.current;
      if (el && !userScrolledUpRef.current) {
        el.scrollTop = el.scrollHeight;
        prevScrollTopRef.current = el.scrollTop;
      }
    });
    return () => cancelAnimationFrame(rafId);
  }, [
    uiPrefs.autoScroll,
    messages,
    streaming?.text,
    streaming?.thinking,
    streaming?.tools.length,
    pendingApproval,
  ]);

  const createNewChat = async (
    project?: Project,
    overrides?: {
      title?: string;
      provider?: ProviderKind;
      model?: string;
      workspace_dir?: string | null;
    }
  ): Promise<Session | null> => {
    if (!settings) return null;
    navigateTo("chat");
    const resolvedTitle = overrides?.title ?? "新对话";
    const resolvedProvider =
      overrides?.provider ?? activeSession?.provider ?? settings.default_provider;
    const resolvedModel =
      overrides?.model ?? activeSession?.model ?? settings.default_model;
    const resolvedWorkspaceDir =
      overrides?.workspace_dir !== undefined
        ? overrides.workspace_dir
        : project?.workspace_dir ?? null;

    if (!isTauriRuntime()) {
      const s: Session = {
        id: `demo-${Date.now()}`,
        title: resolvedTitle,
        mode: "chat",
        provider: resolvedProvider,
        model: resolvedModel,
        project_id: project?.id ?? null,
        workspace_dir: resolvedWorkspaceDir,
        pinned: false,
        archived: false,
        sync_version: 1,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      browserMessagesRef.current.set(s.id, []);
      setSessions((prev) => [s, ...prev]);
      setTrajectory([]);
      setSteerToast(null);
      setSessionMenuOpen(false);
      setRenamingSession(null);
      setErrorBanner(null);
      setChecklist([]);
      setPendingApproval(null);
      setMessages([]);
      setArtifacts([]);
      setActiveArtifactId(null);
      setWorkbenchOpen(false);
      userScrolledUpRef.current = false;
      prevScrollTopRef.current = 0;
      justCreatedSessionIdRef.current = s.id;
      selectSession(s.id);
      return s;
    }
    const s = await api.createSession({
      title: resolvedTitle,
      mode: "chat",
      provider: resolvedProvider,
      model: resolvedModel,
      project_id: project?.id ?? null,
      workspace_dir: resolvedWorkspaceDir,
    });
    setSessions((prev) => [s, ...prev]);
    setTrajectory([]);
    setSteerToast(null);
    setSessionMenuOpen(false);
    setRenamingSession(null);
    setErrorBanner(null);
    setChecklist([]);
    setPendingApproval(null);
    setMessages([]);
    setArtifacts([]);
    setActiveArtifactId(null);
    setWorkbenchOpen(false);
    userScrolledUpRef.current = false;
    prevScrollTopRef.current = 0;
    justCreatedSessionIdRef.current = s.id;
    selectSession(s.id);
    return s;
  };
  createNewChatRef.current = () => {
    void createNewChat();
  };

  const handleTogglePin = async (s: Session) => {
    const nextPinned = !s.pinned;
    if (isTauriRuntime()) {
      const updated = await api.updateSession({ id: s.id, pinned: nextPinned });
      setSessions((prev) =>
        prev.map((x) => (x.id === updated.id ? updated : x))
      );
    } else {
      setSessions((prev) =>
        prev.map((x) => (x.id === s.id ? { ...x, pinned: nextPinned } : x))
      );
    }
  };

  const handleRenameSession = async (id: string, nextTitleRaw: string) => {
    const title = nextTitleRaw.trim();
    setRenamingSession(null);
    setRenamingTitle("");
    if (!title) return;
    if (isTauriRuntime()) {
      try {
        const updated = await api.updateSession({ id, title });
        setSessions((prev) =>
          prev.map((x) => (x.id === updated.id ? updated : x))
        );
      } catch (e) {
        showExportToast(`重命名失败：${String(e)}`, { isError: true });
      }
    } else {
      setSessions((prev) =>
        prev.map((x) => (x.id === id ? { ...x, title } : x))
      );
    }
  };

  const handleDeleteSession = async (id: string) => {
    if (isTauriRuntime()) await api.deleteSession(id);
    browserMessagesRef.current.delete(id);
    setAllArtifacts((prev) => prev.filter((a) => a.session_id !== id));
    setFolders((prev) =>
      prev.map((f) => ({
        ...f,
        sessionIds: f.sessionIds.filter((sid) => sid !== id),
      }))
    );
    const remaining = sessions.filter((s) => s.id !== id);
    setSessions(remaining);
    if (activeSessionId === id) {
      if (remaining.length > 0) {
        selectSession(remaining[0].id);
      } else {
        await createNewChat();
      }
    }
  };

  const handleTestDualCursor = async () => {
    setCuMenuOpen(false);
    if (isTauriRuntime()) {
      try {
        await api.testDualCursor(480, 320, "AI 协同光标已就绪", true);
        window.setTimeout(() => {
          api.testDualCursor(480, 320, "", false).catch(() => {});
        }, 2200);
      } catch (e) {
        showExportToast(`双光标测试失败：${String(e)}`, { isError: true });
      }
    } else {
      showExportToast("双光标测试仅在桌面端运行时可用");
    }
  };

  const openArtifactInWorkbench = (art: Artifact) => {
    pendingArtifactIdRef.current = art.id;
    navigateTo("chat");
    selectSession(art.session_id);
    setArtifacts((prev) =>
      prev.some((a) => a.id === art.id) ? prev : [art, ...prev]
    );
    setActiveArtifactId(art.id);
    setArtifactSelectNonce((n) => n + 1);
    setWorkbenchOpen(true);
  };

  const handleLibraryCreateNew = async (kind: LibraryCreateKind) => {
    const created = await createNewChat();
    if (kind === "chat") {
      setTimeout(() => composerRef.current?.focus(), 60);
      return;
    }
    if (kind === "design" && created) {
      const now = new Date().toISOString();
      const starterDoc = createStarterDesignCanvas("Orrery Design 画布");
      const art: Artifact = {
        id: `design-${created.id}`,
        session_id: created.id,
        title: starterDoc.title,
        kind: "design",
        language: "json",
        content: JSON.stringify(starterDoc, null, 2),
        file_path: null,
        version: 1,
        created_at: now,
        updated_at: now,
      };
      const saved = isTauriRuntime() ? await api.saveArtifact(art) : art;
      setArtifacts([saved]);
      setAllArtifacts((prev) => [saved, ...prev.filter((x) => x.id !== saved.id)]);
      setActiveArtifactId(saved.id);
      setArtifactSelectNonce((n) => n + 1);
      setWorkbenchOpen(true);
      setComposerText("帮我用 Orrery Design 多画板画布设计一套配图：");
      setTimeout(() => composerRef.current?.focus(), 80);
      return;
    }
    if (kind === "whiteboard" && created) {
      const now = new Date().toISOString();
      const art: Artifact = {
        id: `wb-${created.id}`,
        session_id: created.id,
        title: "实时协作白板",
        kind: "whiteboard",
        language: "json",
        content: JSON.stringify({ nodes: [], edges: [], strokes: [] }, null, 2),
        file_path: null,
        version: 1,
        created_at: now,
        updated_at: now,
      };
      const saved = isTauriRuntime() ? await api.saveArtifact(art) : art;
      setArtifacts([saved]);
      setAllArtifacts((prev) => [saved, ...prev.filter((x) => x.id !== saved.id)]);
      setActiveArtifactId(saved.id);
      setArtifactSelectNonce((n) => n + 1);
      setWorkbenchOpen(true);
      setTimeout(() => composerRef.current?.focus(), 80);
      return;
    }
    const starterPrompts: Record<string, string> = {
      doc: "帮我撰写一份结构清晰的文档（使用 Word 文档生成）：",
      slides: "帮我制作一套高质感演示文稿 PPT：",
      sheet: "帮我创建一份带公式与图表的 Excel 电子表格：",
      data: "帮我做一个交互式数据分析可视化看板：",
    };
    setComposerText(starterPrompts[kind] ?? "");
    setTimeout(() => composerRef.current?.focus(), 60);
  };

  const handleModelSelect = async (m: ModelDescriptor) => {
    setModelMenuOpen(false);
    if (!activeSession) return;
    if (isTauriRuntime()) {
      const updated = await api.updateSession({
        id: activeSession.id,
        provider: m.provider,
        model: m.id,
        acp_harness_id: "",
      });
      setSessions((prev) =>
        prev.map((s) => (s.id === updated.id ? updated : s))
      );
    } else {
      setSessions((prev) =>
        prev.map((s) =>
          s.id === activeSession.id
            ? { ...s, provider: m.provider, model: m.id, acp_harness_id: null }
            : s
        )
      );
    }
  };

  const handleAcpHarnessSelect = async (h: AcpHarnessDescriptor) => {
    setModelMenuOpen(false);
    if (!activeSession) return;
    if (!h.available) {
      setSettingsInitialTab("acp");
      setShowSettings(true);
      showToast(`${h.name} 尚未在本机检测到，请在设置中查看安装或自定义路径`);
      return;
    }
    if (isTauriRuntime()) {
      const updated = await api.updateSession({
        id: activeSession.id,
        acp_harness_id: h.id,
      });
      setSessions((prev) =>
        prev.map((s) => (s.id === updated.id ? updated : s))
      );
      showToast(`已切换当前会话为 ACP 引擎：${h.name}`);
    } else {
      setSessions((prev) =>
        prev.map((s) =>
          s.id === activeSession.id ? { ...s, acp_harness_id: h.id } : s
        )
      );
    }
  };

  const handlePickWorkspace = async () => {
    setPlusMenuOpen(false);
    if (!activeSession) return;
    if (!isTauriRuntime()) {
      showToast("本地工作区目录挂载仅在桌面端运行时可用");
      return;
    }
    const dir = await open({ directory: true, multiple: false });
    if (typeof dir === "string") {
      const updated = await api.updateSession({
        id: activeSession.id,
        workspace_dir: dir,
      });
      setSessions((prev) =>
        prev.map((s) => (s.id === updated.id ? updated : s))
      );
      const sks = await api.listSkills(dir);
      setSkills(sks);
    }
  };

  const handleCaptureScreenshotIntoChat = async () => {
    setPlusMenuOpen(false);
    if (!isTauriRuntime()) {
      showToast("桌面截屏附件仅在桌面端运行时可用");
      return;
    }
    try {
      const b64 = await api.captureScreenAttachment();
      setPendingImages((prev) => [
        ...prev,
        {
          media_type: "image/png",
          data_base64: b64,
          name: `screenshot-${Date.now()}.png`,
        },
      ]);
    } catch (e) {
      setErrorBanner(String(e));
    }
  };

  const handleSend = async (
    overrideText?: string,
    overrideSessionId?: string
  ) => {
    const text = (overrideText ?? composerText).trim();
    const initialSid = overrideSessionId ?? activeSessionIdRef.current;
    if (
      (!text && pendingImages.length === 0) ||
      (initialSid && streamingBySessionRef.current[initialSid])
    ) {
      return;
    }
    stopCompanionSpeech();
    let sid = initialSid;
    if (!sid) {
      if (isTauriRuntime()) {
        try {
          const created = await api.createSession({
            title: "新对话",
            mode: "chat",
            provider: settings?.default_provider ?? "openai",
            model: settings?.default_model ?? "qwen4-max",
          });
          setSessions((prev) => [created, ...prev]);
          justCreatedSessionIdRef.current = created.id;
          selectSession(created.id);
          sid = created.id;
        } catch (e) {
          setErrorBanner(`创建会话失败：${String(e)}`);
          return;
        }
      } else {
        const created = await createNewChat();
        if (!created) return;
        sid = created.id;
      }
    }
    if (!isChatSurface) navigateTo("chat");
    const imgs = pendingImages.map(({ media_type, data_base64 }) => ({
      media_type,
      data_base64,
    }));
    setComposerText("");
    if (composerRef.current) {
      composerRef.current.style.height = "auto";
    }
    setPendingImages([]);
    closeAllPopovers();
    setErrorBanner(null);
    if (text) setLastUserPrompt(text);
    userScrolledUpRef.current = false;

    const tempUser: Message = {
      id: `local-${Date.now()}`,
      session_id: sid,
      role: "user",
      blocks: [
        ...imgs.map((im) => ({
          type: "image" as const,
          media_type: im.media_type,
          data_base64: im.data_base64,
        })),
        ...(text ? [{ type: "text" as const, text }] : []),
      ],
      created_at: new Date().toISOString(),
    };
    if (activeSessionIdRef.current === sid) {
      setMessages((prev) => [...prev, tempUser]);
    }

    if (!isTauriRuntime()) return;

    // Optimistic zero-gap waiting state before first token arrives
    updateSessionStreaming(sid, {
      messageId: "__pending__",
      provider:
        activeSession?.provider ?? settings?.default_provider ?? "openai",
      model: activeSession?.model ?? settings?.default_model ?? "qwen4-max",
      startedAt: Date.now(),
      text: "",
      thinking: "",
      tools: [],
    });

    try {
      await api.sendMessage(sid, text, imgs);
      if (activeSessionIdRef.current !== sid) return;
    } catch (e) {
      updateSessionStreaming(sid, null);
      if (activeSessionIdRef.current !== sid) return;
      setErrorBanner(String(e));
    }
  };
  handleSendRef.current = handleSend;

  const handleSteer = async () => {
    const text = composerText.trim();
    const sid = activeSessionIdRef.current;
    const activeStream = sid ? streamingBySessionRef.current[sid] : null;
    if (
      (!text && pendingImages.length === 0) ||
      !activeStream ||
      !sid ||
      steeringBusy
    ) {
      return;
    }
    const imgs = pendingImages.map(({ media_type, data_base64 }) => ({
      media_type,
      data_base64,
    }));
    setComposerText("");
    if (composerRef.current) {
      composerRef.current.style.height = "auto";
    }
    setPendingImages([]);
    closeAllPopovers();
    setSteeringBusy(true);
    try {
      let pendingCount = 1;
      if (isTauriRuntime()) {
        pendingCount = await api.steerSession(sid, text, imgs);
      } else {
        setTrajectory((prev) => [
          ...prev.slice(-59),
          {
            seq: (prev[prev.length - 1]?.seq ?? 0) + 1,
            session_id: sid,
            turn: activeStream.harnessStatus?.turn ?? 1,
            step: activeStream.harnessStatus?.step ?? 1,
            kind: "steering_injected",
            summary: text || "附带图片纠偏指令",
            meta: {},
            timestamp: new Date().toISOString(),
          },
        ]);
      }
      updateSessionStreaming(sid, (prev) =>
        prev
          ? {
              ...prev,
              harnessStatus: {
                kind: "steering_injected",
                summary:
                  pendingCount > 1
                    ? `已排队 ${pendingCount} 条中途纠偏指令`
                    : "已注入下一步纠偏指令",
                step: prev.harnessStatus?.step ?? 1,
                turn: prev.harnessStatus?.turn,
              },
            }
          : prev
      );
      if (activeSessionIdRef.current === sid) {
        showSteerNotice(
          pendingCount > 1
            ? `已注入下一步纠偏指令（队列 ${pendingCount}）`
            : "已注入下一步纠偏指令"
        );
      }
    } catch (e) {
      if (activeSessionIdRef.current === sid) {
        setErrorBanner(`中途纠偏注入失败：${String(e)}`);
      }
    } finally {
      setSteeringBusy(false);
    }
  };

  const handleStopGeneration = async () => {
    stopCompanionSpeech();
    const sid = activeSessionIdRef.current;
    if (!sid) return;
    flushDeltaBuffer();
    const partial = streamingBySessionRef.current[sid];
    if (!partial) return;
    const targetMessageId = partial.messageId;
    if (isTauriRuntime()) {
      api.stopGeneration(sid).catch(() => {});
    }
    // Preserve partial output cleanly if backend does not emit message_done within 800ms
    if (stopFallbackTimerRef.current) {
      clearTimeout(stopFallbackTimerRef.current);
    }
    stopFallbackTimerRef.current = setTimeout(() => {
      stopFallbackTimerRef.current = null;
      flushDeltaBuffer();
      const cur = streamingBySessionRef.current[sid];
      if (!cur || cur.messageId !== targetMessageId) return;
      const blocks: ContentBlock[] = [];
      if (cur.thinking) {
        blocks.push({ type: "thinking", thinking: cur.thinking });
      }
      for (const t of cur.tools) {
        blocks.push({
          type: "tool_use",
          id: t.id,
          name: t.name,
          input: t.input,
        });
      }
      if (cur.text) {
        blocks.push({ type: "text", text: cur.text });
      }
      updateSessionStreaming(sid, null);
      if (blocks.length > 0 && activeSessionIdRef.current === sid) {
        const stoppedMsg: Message = {
          id:
            cur.messageId === "__pending__"
              ? `stopped-${Date.now()}`
              : cur.messageId,
          session_id: sid,
          role: "assistant",
          blocks,
          provider: cur.provider,
          model: cur.model,
          created_at: new Date().toISOString(),
        };
        setMessages((prev) =>
          prev.some((m) => m.id === stoppedMsg.id) ? prev : [...prev, stoppedMsg]
        );
      }
    }, 800);
  };

  const handleReadAloud = (msgId: string, text: string) => {
    if (speakingMsgId === msgId) {
      stopCompanionSpeech();
      return;
    }
    const voiceCfg = resolveVoiceConfig(petStateRef.current.care?.voice);
    void speakCompanionText({
      text,
      speakingId: msgId,
      emotion: petStateRef.current.emotion,
      voiceConfig: voiceCfg,
    })
      .then((res) => {
        if (res?.fallback_note) {
          showSteerNotice(res.fallback_note);
        }
      })
      .catch((err) => {
        showToast(`语音朗读失败：${String(err)}`);
      });
  };

  const handleToggleVoiceDictation = async () => {
    if (voiceTranscribing) return;
    const voiceCfg = resolveVoiceConfig(petStateRef.current.care?.voice);
    if (voiceRecorderRef.current) {
      const handle = voiceRecorderRef.current;
      voiceRecorderRef.current = null;
      setVoiceRecording(false);
      setVoiceTranscribing(true);
      try {
        const transcript = await handle.stop();
        if (!transcript) {
          showToast("未识别到语音内容，请重试");
          return;
        }
        if (voiceCfg.stt_auto_send && !streaming) {
          void handleSend(transcript);
        } else {
          setComposerText((prev) =>
            prev.trim() ? `${prev.trim()} ${transcript}` : transcript
          );
          composerRef.current?.focus();
        }
      } catch (err) {
        showToast(`语音识别失败：${String(err)}`);
      } finally {
        setVoiceTranscribing(false);
      }
      return;
    }
    try {
      stopCompanionSpeech();
      const handle = await startVoiceRecording(voiceCfg, (partial) => {
        if (partial) {
          setComposerText(partial);
        }
      });
      voiceRecorderRef.current = handle;
      setVoiceRecording(true);
    } catch (err) {
      showToast(`无法开启麦克风：${String(err)}`);
    }
  };

  const handleEditAndRegenerate = async (msgId: string) => {
    const sid = activeSessionIdRef.current;
    const text = editingText.trim();
    if (!sid || !text) return;
    if (isTauriRuntime()) {
      await api.deleteMessagesFrom(sid, msgId);
      if (activeSessionIdRef.current !== sid) return;
      const fresh = await api.listMessages(sid);
      if (activeSessionIdRef.current !== sid) return;
      setMessages(fresh);
    } else {
      setMessages((prev) => {
        const idx = prev.findIndex((m) => m.id === msgId);
        return idx >= 0 ? prev.slice(0, idx) : prev;
      });
    }
    setEditingMsgId(null);
    setEditingText("");
    await handleSend(text, sid);
  };

  const handleRegenerateAssistant = async (assistantMsgId: string) => {
    const sid = activeSessionIdRef.current;
    if (!sid || streamingBySessionRef.current[sid]) return;
    if (!isTauriRuntime()) {
      showToast("重新生成仅在桌面端连接模型时可用");
      return;
    }
    await api.deleteMessagesFrom(sid, assistantMsgId);
    if (activeSessionIdRef.current !== sid) return;
    const fresh = await api.listMessages(sid);
    if (activeSessionIdRef.current !== sid) return;
    setMessages(fresh);
    updateSessionStreaming(sid, {
      messageId: "__pending__",
      provider:
        activeSession?.provider ?? settings?.default_provider ?? "openai",
      model: activeSession?.model ?? settings?.default_model ?? "qwen4-max",
      startedAt: Date.now(),
      text: "",
      thinking: "",
      tools: [],
    });
    try {
      await api.sendMessage(sid, "", []);
      if (activeSessionIdRef.current !== sid) return;
    } catch (e) {
      updateSessionStreaming(sid, null);
      if (activeSessionIdRef.current !== sid) return;
      setErrorBanner(String(e));
    }
  };

  const handleOpenCodeAsArtifact = useCallback(async (lang: string, code: string) => {
    const sid = activeSessionIdRef.current;
    if (!sid) return;
    const kind =
      lang === "html"
        ? "html"
        : lang === "svg"
        ? "svg"
        : lang === "mermaid"
        ? "mermaid"
        : ["jsx", "tsx", "react"].includes(lang)
        ? "react"
        : "code";
    const now = new Date().toISOString();
    const art: Artifact = {
      id: `code-art-${Date.now()}`,
      session_id: sid,
      title: `${kind.toUpperCase()} 实时预览`,
      kind,
      language: lang,
      content: code,
      file_path: null,
      version: 1,
      created_at: now,
      updated_at: now,
    };
    const saved = isTauriRuntime() ? await api.saveArtifact(art) : art;
    if (activeSessionIdRef.current !== sid) return;
    setArtifacts((prev) => [saved, ...prev]);
    setAllArtifacts((prev) => [saved, ...prev]);
    setActiveArtifactId(saved.id);
    setWorkbenchOpen(true);
  }, []);

  const openPptWorkbench = useCallback(() => {
    const curArtifacts = artifactsRef.current;
    const pptArt = curArtifacts.find((a) => a.kind === "pptx");
    if (pptArt) {
      setActiveArtifactId(pptArt.id);
      setWorkbenchOpen(true);
    } else if (curArtifacts.length > 0) {
      setActiveArtifactId(curArtifacts[0].id);
      setWorkbenchOpen(true);
    }
  }, []);

  const handleWorkbenchArtifactSaved = useCallback((saved: Artifact) => {
    setArtifacts((prev) => {
      const exists = prev.some((a) => a.id === saved.id);
      return exists
        ? prev.map((a) => (a.id === saved.id ? saved : a))
        : [saved, ...prev];
    });
    setAllArtifacts((prev) => {
      const exists = prev.some((a) => a.id === saved.id);
      return exists
        ? prev.map((a) => (a.id === saved.id ? saved : a))
        : [saved, ...prev];
    });
    setActiveArtifactId(saved.id);
  }, []);

  const handleWorkbenchSurgicalEdit = useCallback((prompt: string) => {
    void handleSendRef.current(prompt);
  }, []);

  const handleWorkbenchClose = useCallback(() => {
    setWorkbenchOpen(false);
  }, []);

  const handleCopyConversationMarkdown = async () => {
    setShareMenuOpen(false);
    if (!activeSession || messages.length === 0) {
      showExportToast("当前会话暂无可复制的内容", { isError: true });
      return;
    }
    const md = buildConversationMarkdown(activeSession.title, messages);
    try {
      await navigator.clipboard.writeText(md);
      showExportToast("已复制完整对话（Markdown）到剪贴板");
    } catch (e) {
      showExportToast(`复制失败：${String(e)}`, { isError: true });
    }
  };

  const handleExportSession = async (format: SessionExportFormat) => {
    setShareMenuOpen(false);
    if (!activeSession) {
      showExportToast("请先打开或创建一个会话再导出", { isError: true });
      return;
    }
    setShareBusy(true);
    try {
      const res = await exportSessionWithDialog({
        sessionId: activeSession.id,
        title: activeSession.title || "对话记录",
        messages,
        format,
      });
      if (!res.cancelled) {
        showExportToast(`已导出 ${res.filename}`, { path: res.path });
      }
    } catch (e) {
      showExportToast(`导出失败：${String(e)}`, { isError: true });
    } finally {
      setShareBusy(false);
    }
  };

  const handleExportSessionPpt = async (format: PptExportFormat) => {
    setShareMenuOpen(false);
    const pptArt =
      artifacts.find((a) => a.id === activeArtifactId && a.kind === "pptx") ??
      artifacts.find((a) => a.kind === "pptx");
    if (!pptArt) {
      showExportToast("当前会话暂无 PPT 作品可导出", { isError: true });
      return;
    }
    setShareBusy(true);
    try {
      const res = await exportPresentationWithDialog({
        title: pptArt.title || "演示文稿",
        modelJson: pptArt.content,
        format,
      });
      if (!res.cancelled) {
        showExportToast(`已导出 ${res.filename}`, { path: res.path });
      }
    } catch (e) {
      showExportToast(`导出 PPT 失败：${String(e)}`, { isError: true });
    } finally {
      setShareBusy(false);
    }
  };

  const handleQuickSync = async () => {
    setProfileMenuOpen(false);
    if (!isTauriRuntime()) {
      showToast("坚果云 WebDAV 同步仅在桌面端运行时可用");
      return;
    }
    showToast("正在同步坚果云...");
    try {
      const r = await api.syncSessionsWebdav();
      showToast(r.message);
      const fresh = await api.listSessions();
      setSessions(fresh);
    } catch (e) {
      showToast(`同步失败: ${String(e)}`, true);
    }
  };

  const handleDroppedOrSelectedFiles = (files: FileList | null) => {
    if (!files) return;
    Array.from(files).forEach((file) => {
      if (file.type.startsWith("image/")) {
        const reader = new FileReader();
        reader.onload = () => {
          const res = String(reader.result || "");
          const b64 = res.split(",")[1];
          if (b64) {
            setPendingImages((prev) => [
              ...prev,
              { media_type: file.type, data_base64: b64, name: file.name },
            ]);
          }
        };
        reader.readAsDataURL(file);
      } else if (file.size < 256_000) {
        const reader = new FileReader();
        reader.onload = () => {
          const content = String(reader.result || "");
          setComposerText(
            (prev) =>
              `${prev}${prev ? "\n\n" : ""}[附件: ${file.name}]\n\`\`\`\n${content}\n\`\`\``
          );
        };
        reader.readAsText(file);
      } else {
        showExportToast(
          `文件 ${file.name} 超过 256 KB，暂不支持直接作为文本附件`,
          { isError: true }
        );
      }
    });
  };

  const updateSettingsImmediate = async (patch: Partial<AppSettings>) => {
    if (!settings) return;
    const prevTheme = settings.theme;
    const next = { ...settings, ...patch };
    setSettings(next);
    document.documentElement.classList.toggle("dark", next.theme === "dark");
    if (isTauriRuntime()) {
      if (patch.theme !== undefined && next.theme !== prevTheme) {
        emit("theme-changed", { theme: next.theme }).catch(() => {});
      }
      await api.saveSettings(next);
    }
  };

  const activeModelDesc = useMemo(() => {
    if (!activeSession) return catalog[0];
    return (
      catalog.find((m) => m.id === activeSession.model) ?? {
        id: activeSession.model,
        provider: activeSession.provider,
        display_name: activeSession.model,
        subtitle: "",
        context_window: 128000,
        supports_thinking: true,
        supports_vision: true,
        supports_tools: true,
        supports_computer_use: true,
      }
    );
  }, [catalog, activeSession]);

  const toolResultById = useMemo(() => {
    const map = new Map<
      string,
      { content: string; isError: boolean; imageBase64?: string | null }
    >();
    for (const m of messages) {
      for (const b of m.blocks) {
        if (b.type === "tool_result") {
          map.set(b.tool_use_id, {
            content: b.content,
            isError: Boolean(b.is_error),
            imageBase64: b.image_base64,
          });
        }
      }
    }
    return map;
  }, [messages]);

  const hasComputerUseActivity = useMemo(() => {
    const inMsgs = messages.some((m) =>
      m.blocks.some((b) => b.type === "tool_use" && b.name === "computer_use")
    );
    const inStream = Boolean(
      streaming?.tools.some((t) => t.name === "computer_use")
    );
    return inMsgs || inStream;
  }, [messages, streaming]);

  const lastAssistantMsgId = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === "assistant") return messages[i].id;
    }
    return null;
  }, [messages]);

  const greetingText = useMemo(() => {
    const hr = new Date().getHours();
    if (hr < 12) return "早上好";
    if (hr < 18) return "下午好";
    return "晚上好";
  }, []);

  const effortLabel = settings?.enable_thinking
    ? settings.thinking_budget_tokens >= 8192
      ? "超高"
      : "高"
    : "普通";

  const sortedSessions = useMemo(
    () => [...sessions].sort((a, b) => Number(b.pinned) - Number(a.pinned)),
    [sessions]
  );

  // 1:1 Claude Desktop bottom composer + footer controls
  const renderBottomComposer = (centered: boolean) => {
    const enabledSkills = skills.filter((s) => s.enabled);
    const mainStageWidth =
      viewportWidth -
      (sidebarOpen ? 252 : 0) -
      (workbenchOpen && activeSessionId ? effectiveWorkbenchWidth : 0);
    const compactDisclaimer = workbenchOpen || mainStageWidth < 680;
    const compactDisclaimerAbove = !centered && compactDisclaimer;

    return (
      <div
        ref={composerAreaRef}
        className={`w-full ${
          centered ? "max-w-[680px]" : "max-w-[760px]"
        } mx-auto relative`}
      >
        {/* Floating scroll-to-bottom arrow matching Claude Desktop */}
        {!centered && showScrollBtn && (
          <button
            onClick={() => {
              userScrolledUpRef.current = false;
              setShowScrollBtn(false);
              messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
            }}
            className="absolute -top-11 left-1/2 -translate-x-1/2 w-8 h-8 rounded-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] shadow-md flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer z-20"
            title="滚动到底部"
          >
            <ArrowDown className="w-4 h-4" />
          </button>
        )}

        {/* Slash Skills Popover */}
        {skillPopoverOpen && (
          <div className="absolute bottom-full mb-2 left-0 w-72 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] shadow-xl p-1.5 z-30">
            <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              Skills
            </div>
            {enabledSkills.length === 0 ? (
              <div className="px-2.5 py-2.5 text-xs text-[var(--text-secondary)] space-y-1.5">
                <div>暂无已启用的 Skill</div>
                <button
                  onClick={() => {
                    setSkillPopoverOpen(false);
                    setShowSkills(true);
                  }}
                  className="text-[var(--accent)] hover:underline cursor-pointer"
                >
                  打开 Skills 管理 →
                </button>
              </div>
            ) : (
              enabledSkills.map((s) => (
                <button
                  key={s.id}
                  onClick={() => {
                    setComposerText(
                      (prev) => `${prev.replace(/\/$/, "")}使用 skill \`${s.id}\`：`
                    );
                    setSkillPopoverOpen(false);
                    composerRef.current?.focus();
                  }}
                  className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-xs cursor-pointer"
                >
                  <div className="font-medium">/{s.id}</div>
                  <div className="text-[11px] text-[var(--text-secondary)] truncate">
                    {s.description}
                  </div>
                </button>
              ))
            )}
          </div>
        )}

        {/* `+` Attach / Screenshot / Workspace Popover */}
        {plusMenuOpen && (
          <div className="absolute bottom-full mb-2 left-0 w-56 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] shadow-xl p-1.5 z-30 text-xs">
            <button
              onClick={() => {
                setPlusMenuOpen(false);
                fileInputRef.current?.click();
              }}
              className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              <ImagePlus className="w-4 h-4 text-[var(--text-secondary)]" />
              <span>添加文件或图片</span>
            </button>
            <button
              onClick={handleCaptureScreenshotIntoChat}
              className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              <Camera className="w-4 h-4 text-[var(--text-secondary)]" />
              <span>截取桌面画面</span>
            </button>
            <button
              onClick={handlePickWorkspace}
              className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              <FolderOpen className="w-4 h-4 text-[var(--text-secondary)]" />
              <span>挂载本地工作区目录</span>
            </button>
            <button
              onClick={() => {
                setPlusMenuOpen(false);
                setSkillPopoverOpen(true);
              }}
              className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              <Wrench className="w-4 h-4 text-[var(--text-secondary)]" />
              <span>插入 Skill (/)</span>
            </button>
          </div>
        )}

        {/* Tools / Thinking / Style Popover */}
        {toolsMenuOpen && settings && (
          <div className="absolute bottom-full mb-2 left-8 w-64 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] shadow-xl p-2 z-30 text-xs space-y-2">
            <button
              onClick={() =>
                updateSettingsImmediate({
                  enable_thinking: !settings.enable_thinking,
                })
              }
              className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              <span className="flex items-center gap-2">
                <Brain className="w-3.5 h-3.5 text-[var(--accent)]" />
                深度思考 (Thinking)
              </span>
              <span className="text-[11px] text-[var(--accent)]">
                {settings.enable_thinking ? "开启" : "关闭"}
              </span>
            </button>
            <button
              onClick={() =>
                updateSettingsImmediate({
                  web_search_enabled: !settings.web_search_enabled,
                })
              }
              className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              <span className="flex items-center gap-2">
                <Globe className="w-3.5 h-3.5 text-blue-500" />
                联网搜索
              </span>
              <span className="text-[11px] text-[var(--accent)]">
                {settings.web_search_enabled ? "开启" : "关闭"}
              </span>
            </button>
            <div className="border-t border-[var(--border-subtle)] pt-2 px-2">
              <div className="text-[10px] font-medium text-[var(--text-muted)] mb-1.5">
                回复风格
              </div>
              <div className="grid grid-cols-2 gap-1">
                {(
                  [
                    ["normal", "标准"],
                    ["concise", "简洁"],
                    ["explanatory", "详尽"],
                    ["formal", "正式"],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    onClick={() => updateSettingsImmediate({ writing_style: id })}
                    className={`px-2 py-1 rounded-md text-left cursor-pointer ${
                      settings.writing_style === id
                        ? "bg-[var(--bg-subtle)] text-[var(--text-primary)] font-medium"
                        : "hover:bg-[var(--bg-hover)] text-[var(--text-secondary)]"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* Transient Mid-Turn Steering Confirmation Pill */}
        {steerToast && (
          <div className="mb-1.5 flex justify-center">
            <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-500/12 border border-emerald-500/30 text-[11.5px] font-medium text-emerald-700 dark:text-emerald-300 shadow-xs">
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
              <span>{steerToast}</span>
            </div>
          </div>
        )}

        {/* Narrow split-pane disclaimer ABOVE input box (matches Claude Desktop Images 2 & 3) */}
        {compactDisclaimerAbove && (
          <div className="text-center text-[11px] text-[var(--text-muted)] pb-1.5">
            Orrery 是本地多模型 AI 工作台，可能会犯错。
          </div>
        )}

        {/* Sleek Claude Desktop Rounded Input Box */}
        <div
          className={`rounded-2xl bg-[var(--bg-elevated)] border shadow-[0_1px_8px_rgba(0,0,0,0.03)] transition-colors ${
            streaming
              ? "border-[var(--accent)]/40 focus-within:border-[var(--accent)]"
              : "border-[var(--border-subtle)] focus-within:border-[var(--border-strong)]"
          }`}
        >
          {pendingImages.length > 0 && (
            <div className="flex items-center gap-2 px-3.5 pt-3 flex-wrap">
              {pendingImages.map((img, i) => (
                <div key={i} className="relative">
                  <img
                    src={`data:${img.media_type};base64,${img.data_base64}`}
                    alt={img.name}
                    className="h-12 w-12 object-cover rounded-lg border border-[var(--border-subtle)]"
                  />
                  <button
                    onClick={() =>
                      setPendingImages((prev) => prev.filter((_, idx) => idx !== i))
                    }
                    className="absolute -top-1.5 -right-1.5 bg-black/75 text-white rounded-full w-4 h-4 text-[10px] flex items-center justify-center cursor-pointer"
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
          )}

          <div className="flex items-end gap-2 px-3.5 py-2.5">
            <textarea
              ref={composerRef}
              rows={centered ? 2 : 1}
              value={composerText}
              onChange={(e) => {
                const v = sanitizeInputText(e.target.value);
                setComposerText(v);
                setSkillPopoverOpen(v.endsWith("/") && v.length <= 2);
              }}
              onPaste={(e) => {
                const dt = e.clipboardData;
                const extractedFiles: File[] = [];
                if (dt?.files && dt.files.length > 0) {
                  for (const f of Array.from(dt.files)) {
                    extractedFiles.push(f);
                  }
                }
                if (extractedFiles.length === 0 && dt?.items) {
                  for (const item of Array.from(dt.items)) {
                    if (item.kind === "file") {
                      const f = item.getAsFile();
                      if (f) extractedFiles.push(f);
                    }
                  }
                }
                const hasImage = extractedFiles.some((f) =>
                  f.type.startsWith("image/")
                );
                if (extractedFiles.length > 0) {
                  if (hasImage && !dt.getData("text/plain")) {
                    e.preventDefault();
                  }
                  const list = new DataTransfer();
                  for (const f of extractedFiles) list.items.add(f);
                  handleDroppedOrSelectedFiles(list.files);
                  return;
                }
                // macOS WKWebView often hides screenshot/copied images from clipboardData;
                // fall back to native NSPasteboard image reader when plain text is empty.
                const plainText = dt?.getData("text/plain") ?? "";
                if (!plainText && isTauriRuntime()) {
                  void api
                    .readClipboardImage()
                    .then((img) => {
                      if (!img) return;
                      setPendingImages((prev) => [
                        ...prev,
                        {
                          media_type: img.media_type,
                          data_base64: img.data_base64,
                          name: img.name,
                        },
                      ]);
                    })
                    .catch(() => {});
                }
              }}
              onKeyDown={(e) => {
                const triggerSend =
                  uiPrefs.sendKeyMode === "mod_enter"
                    ? e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing
                    : e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing;
                if (triggerSend) {
                  e.preventDefault();
                  if (streaming) {
                    handleSteer();
                  } else {
                    handleSend();
                  }
                } else if (e.key === "Escape") {
                  closeAllPopovers();
                }
              }}
              placeholder={
                streaming
                  ? "任务运行中，输入指令随时在下一步边界中途纠偏..."
                  : centered
                  ? "今天想一起做什么？"
                  : "回复"
              }
              style={{ fontSize: "var(--chat-font-size)" }}
              className="flex-1 bg-transparent outline-none resize-none leading-relaxed placeholder:text-[var(--text-muted)] max-h-40 overflow-y-auto py-0.5"
            />

            {streaming ? (
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  onClick={handleSteer}
                  disabled={
                    steeringBusy ||
                    (!composerText.trim() && pendingImages.length === 0)
                  }
                  className="inline-flex items-center gap-1 h-7 px-2.5 rounded-lg text-xs font-medium bg-[var(--accent)] text-white hover:bg-[var(--accent-hover)] disabled:opacity-35 disabled:bg-[var(--bg-subtle)] disabled:text-[var(--text-muted)] transition-colors cursor-pointer"
                  title="中途纠偏：将指令注入下一步执行边界 (Enter)"
                >
                  {steeringBusy ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <CornerDownLeft className="w-3.5 h-3.5" />
                  )}
                  <span>中途纠偏</span>
                </button>
                <button
                  onClick={handleStopGeneration}
                  className="w-7 h-7 rounded-lg flex items-center justify-center bg-[var(--text-primary)] text-[var(--bg-main)] hover:opacity-90 shrink-0 cursor-pointer"
                  title="停止生成"
                >
                  <Square className="w-3 h-3 fill-current" />
                </button>
              </div>
            ) : (
              <div className="flex items-center gap-1 shrink-0">
                {speakingMsgId && (
                  <button
                    type="button"
                    onClick={() => stopCompanionSpeech()}
                    className="inline-flex items-center gap-1 h-7 px-2 rounded-lg text-[11px] font-medium bg-rose-500/15 text-rose-600 dark:text-rose-300 border border-rose-500/35 hover:bg-rose-500/25 shrink-0 transition-colors cursor-pointer"
                    title="停止当前语音朗读"
                  >
                    <Square className="w-2.5 h-2.5 fill-current" />
                    <span>停止朗读</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void handleToggleVoiceDictation()}
                  disabled={voiceTranscribing}
                  className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 transition-colors cursor-pointer ${
                    voiceRecording
                      ? "bg-rose-500 text-white animate-pulse shadow-xs"
                      : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--accent)]"
                  }`}
                  title={
                    voiceTranscribing
                      ? "正在识别语音…"
                      : voiceRecording
                      ? "点击结束录音并转文字"
                      : "语音输入（点击说话，支持免费原生/Whisper与云端引擎）"
                  }
                >
                  {voiceTranscribing ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : voiceRecording ? (
                    <Square className="w-3 h-3 fill-current" />
                  ) : (
                    <Mic className="w-4 h-4" />
                  )}
                </button>
                <button
                  onClick={() => handleSend()}
                  disabled={!composerText.trim() && pendingImages.length === 0}
                  className="w-7 h-7 rounded-lg flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] disabled:opacity-30 shrink-0 cursor-pointer"
                  title="发送 (Enter)"
                >
                  <CornerDownLeft className="w-4 h-4" />
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Exact 1:1 Claude Desktop Footer Row below Input */}
        <div className="flex items-center justify-between gap-2 pt-2 px-1 text-xs text-[var(--text-secondary)]">
          <div className="flex items-center gap-1 shrink-0">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*,.txt,.md,.json,.ts,.tsx,.rs,.py,.csv"
              multiple
              className="hidden"
              onChange={(e) => {
                handleDroppedOrSelectedFiles(e.target.files);
                e.target.value = "";
              }}
            />
            <button
              onClick={() => {
                const next = !plusMenuOpen;
                closeAllPopovers();
                setPlusMenuOpen(next);
              }}
              className="p-1.5 rounded-lg hover:bg-[var(--bg-hover)] cursor-pointer"
              title="添加文件 / 截屏 / 工作区 / Skill"
            >
              <Plus className="w-4 h-4" />
            </button>
            <button
              onClick={() => {
                const next = !toolsMenuOpen;
                closeAllPopovers();
                setToolsMenuOpen(next);
              }}
              className="p-1.5 rounded-lg hover:bg-[var(--bg-hover)] cursor-pointer"
              title="思考、联网搜索与风格设置"
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
            </button>
            {activeSession?.workspace_dir && (
              <button
                onClick={handlePickWorkspace}
                className="hidden sm:inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[var(--bg-subtle)] text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                title={`当前会话工作区：${activeSession.workspace_dir}（点击可切换目录）`}
              >
                <FolderOpen className="w-3 h-3" />
                <span className="truncate max-w-[110px]">
                  {activeSession.workspace_dir.endsWith("/Orrery-Workspaces/companion")
                    ? "伴侣工作区"
                    : /\/Orrery-Workspaces\/s-[A-Za-z0-9_-]+$/.test(
                        activeSession.workspace_dir
                      )
                    ? "独立工作区"
                    : activeSession.workspace_dir.split("/").pop()}
                </span>
              </button>
            )}
          </div>

          {!compactDisclaimer && (
            <div className="hidden md:block text-[11px] text-[var(--text-muted)] truncate min-w-0">
              Orrery 是本地多模型 AI 工作台，可能会犯错。
            </div>
          )}

          <div className="flex items-center gap-1.5 shrink-0">
            {/* Model + Effort / ACP Harness selector */}
            <div className="relative">
              {(() => {
                const activeAcp = activeSession?.acp_harness_id
                  ? acpHarnesses.find((h) => h.id === activeSession.acp_harness_id) ?? {
                      id: activeSession.acp_harness_id,
                      name: activeSession.acp_harness_id,
                    }
                  : null;
                return (
                  <button
                    onClick={() => {
                      const next = !modelMenuOpen;
                      closeAllPopovers();
                      setModelMenuOpen(next);
                    }}
                    className={`flex items-center gap-1.5 px-2 py-1 rounded-lg text-xs font-medium whitespace-nowrap cursor-pointer ${
                      activeAcp
                        ? "bg-[#D97757]/12 text-[#B85738] dark:text-[#F09A7B] hover:bg-[#D97757]/20"
                        : "hover:bg-[var(--bg-hover)] text-[var(--text-primary)]"
                    }`}
                    title={
                      activeAcp
                        ? `当前会话由 ACP 外部引擎「${activeAcp.name}」驱动`
                        : "切换模型或 ACP 外部 Harness"
                    }
                  >
                    {activeAcp ? (
                      <>
                        <Zap className="w-3 h-3 shrink-0" />
                        <span className="max-w-[150px] truncate">
                          ACP · {activeAcp.name}
                        </span>
                      </>
                    ) : (
                      <>
                        <span className="max-w-[140px] truncate">
                          {activeModelDesc?.display_name || "qwen4-max"}
                        </span>
                        <span className="font-normal text-[var(--text-secondary)] shrink-0">
                          {effortLabel}
                        </span>
                      </>
                    )}
                  </button>
                );
              })()}

              {modelMenuOpen && (
                <div className="absolute bottom-full right-0 mb-2 w-72 max-h-[65vh] overflow-y-auto rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] shadow-2xl p-1.5 z-40">
                  {catalog.length === 0 ? (
                    <div className="p-2.5 text-xs text-[var(--text-secondary)]">
                      尚未配置内置 API 模型
                    </div>
                  ) : (
                    (["anthropic", "openai", "gemini"] as ProviderKind[])
                      .filter((prov) => catalog.some((m) => m.provider === prov))
                      .map((prov) => (
                        <div key={prov} className="mb-1 last:mb-0">
                          <div className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)] flex items-center gap-1.5">
                            <span
                              className={`w-1.5 h-1.5 rounded-full ${providerDot(
                                prov
                              )}`}
                            />
                            {providerLabel(prov)}
                          </div>
                          {catalog
                            .filter((m) => m.provider === prov)
                            .map((m) => (
                              <button
                                key={`${m.provider}-${m.id}`}
                                onClick={() => handleModelSelect(m)}
                                className={`w-full text-left px-2.5 py-1.5 rounded-lg text-xs cursor-pointer ${
                                  !activeSession?.acp_harness_id &&
                                  activeSession?.model === m.id
                                    ? "bg-[var(--bg-subtle)] font-medium text-[var(--text-primary)]"
                                    : "hover:bg-[var(--bg-hover)]"
                                }`}
                              >
                                {m.display_name}
                              </button>
                            ))}
                        </div>
                      ))
                  )}

                  {/* ACP External Harnesses section */}
                  <div className="mt-1.5 pt-1.5 border-t border-[var(--border-subtle)]">
                    <div className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)] flex items-center justify-between">
                      <span className="flex items-center gap-1.5">
                        <Zap className="w-3 h-3 text-[#D97757]" />
                        ACP 外部 Harness
                      </span>
                      <button
                        onClick={() => {
                          setModelMenuOpen(false);
                          setSettingsInitialTab("acp");
                          setShowSettings(true);
                        }}
                        className="text-[10px] font-normal normal-case text-[#D97757] hover:underline cursor-pointer"
                      >
                        配置
                      </button>
                    </div>
                    {acpHarnesses
                      .filter((h) => h.enabled)
                      .map((h) => {
                        const isSelected = activeSession?.acp_harness_id === h.id;
                        return (
                          <button
                            key={h.id}
                            onClick={() => handleAcpHarnessSelect(h)}
                            className={`w-full flex items-center justify-between gap-2 text-left px-2.5 py-1.5 rounded-lg text-xs cursor-pointer ${
                              isSelected
                                ? "bg-[#D97757]/12 font-medium text-[#B85738] dark:text-[#F09A7B]"
                                : h.available
                                ? "hover:bg-[var(--bg-hover)] text-[var(--text-primary)]"
                                : "hover:bg-[var(--bg-hover)] text-[var(--text-muted)]"
                            }`}
                            title={
                              h.available
                                ? `${h.command} ${h.args.join(" ")}`
                                : h.install_hint || "本机未检测到该 CLI"
                            }
                          >
                            <span className="flex items-center gap-1.5 min-w-0">
                              <span
                                className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                                  h.available
                                    ? "bg-emerald-500"
                                    : "bg-[var(--text-muted)]/35"
                                }`}
                              />
                              <span className="truncate">{h.name}</span>
                            </span>
                            <span className="text-[10px] shrink-0 opacity-75">
                              {h.available ? "ACP" : "未安装"}
                            </span>
                          </button>
                        );
                      })}
                  </div>

                  <button
                    onClick={() => {
                      setModelMenuOpen(false);
                      setSettingsInitialTab("providers");
                      setShowSettings(true);
                    }}
                    className="w-full mt-1 pt-1.5 border-t border-[var(--border-subtle)] text-left px-2.5 py-1.5 rounded-lg text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                  >
                    + 在设置中配置更多模型 / ACP...
                  </button>
                </div>
              )}
            </div>

            {/* Permission mode toggle (matches "手动" in real Claude Desktop!) */}
            {settings && (
              <button
                onClick={() =>
                  updateSettingsImmediate({
                    cowork_require_approval: !settings.cowork_require_approval,
                  })
                }
                className="px-2 py-1 rounded-lg hover:bg-[var(--bg-hover)] text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] whitespace-nowrap shrink-0 cursor-pointer"
                title="切换本地操作审批模式（手动确认 / 自动执行）"
              >
                {settings.cowork_require_approval ? "手动" : "自动"}
              </button>
            )}
          </div>
        </div>
        {centered && compactDisclaimer && (
          <div className="text-center text-[11px] text-[var(--text-muted)] pt-2">
            Orrery 是本地多模型 AI 工作台，可能会犯错。
          </div>
        )}
      </div>
    );
  };

  return (
    <div
      className="h-screen w-screen flex flex-col overflow-hidden bg-[var(--bg-main)] text-[var(--text-primary)]"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        handleDroppedOrSelectedFiles(e.dataTransfer.files);
      }}
    >
      {/* EXACT 1:1 UNIFIED macOS TOP CHROME BAR */}
      <header
        data-tauri-drag-region
        className="h-11 shrink-0 flex items-center border-b border-[var(--border-subtle)] bg-[var(--bg-main)] select-none"
      >
        {/* Left Sidebar Chrome Segment */}
        <div
          data-tauri-drag-region
          className={`${
            sidebarOpen ? "w-[252px] border-r border-[var(--border-subtle)] bg-[var(--bg-sidebar)]" : "w-auto"
          } h-full flex items-center justify-between pl-[76px] pr-3 shrink-0`}
        >
          <div className="flex items-center gap-1">
            <button
              onClick={() => setSidebarOpen(!sidebarOpen)}
              className="p-1.5 rounded-md text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              title="切换侧边栏"
            >
              <PanelLeft className="w-4 h-4" />
            </button>
            <button
              onClick={goBack}
              disabled={navIdx <= 0}
              className="p-1 rounded-md text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] disabled:opacity-30 cursor-pointer"
              title="后退"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <button
              onClick={goForward}
              disabled={navIdx >= navHistory.length - 1}
              className="p-1 rounded-md text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] disabled:opacity-30 cursor-pointer"
              title="前进"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>

          {/* Mini Segmented Pill [Chat | Code/Workspace] matching real Claude Desktop */}
          {sidebarOpen && (
            <div className="flex items-center rounded-lg bg-[var(--bg-subtle)] p-0.5 border border-[var(--border-subtle)]">
              <button
                onClick={() => {
                  navigateTo("chat");
                  setWorkbenchOpen(false);
                }}
                className={`p-1 rounded-md cursor-pointer ${
                  !workbenchOpen
                    ? "bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-2xs"
                    : "text-[var(--text-muted)]"
                }`}
                title="对话视图"
              >
                <MessageCircle className="w-3.5 h-3.5" />
              </button>
              <button
                onClick={() => {
                  if (viewportWidth < 900 && sidebarOpen) {
                    setSidebarOpen(false);
                  }
                  setWorkbenchOpen(true);
                }}
                className={`p-1 rounded-md cursor-pointer ${
                  workbenchOpen
                    ? "bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-2xs"
                    : "text-[var(--text-muted)]"
                }`}
                title="展开工作台"
              >
                <Code2 className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </div>

        {/* Main Header Segment — empty space & title remain natively draggable on macOS */}
        <div
          data-tauri-drag-region
          className="flex-1 h-full flex items-center justify-between px-4 min-w-0 gap-2"
        >
          <div className="flex items-center gap-2 min-w-0">
            {navView === "chat" &&
            activeSession &&
            renamingSession?.id === activeSession.id &&
            renamingSession.location === "header" ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleRenameSession(activeSession.id, renamingTitle);
                }}
                className="min-w-0"
              >
                <input
                  autoFocus
                  value={renamingTitle}
                  onChange={(e) => setRenamingTitle(e.target.value)}
                  onBlur={() =>
                    void handleRenameSession(activeSession.id, renamingTitle)
                  }
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      setRenamingSession(null);
                      setRenamingTitle("");
                    }
                  }}
                  aria-label="重命名对话"
                  className="px-2 py-0.5 rounded-md text-[13px] font-medium bg-[var(--bg-elevated)] border border-[var(--border-strong)] text-[var(--text-primary)] outline-none w-48 max-w-[40vw]"
                />
              </form>
            ) : (
              <span
                data-tauri-drag-region
                className="text-[13px] font-medium text-[var(--text-secondary)] truncate"
              >
                {navView === "chat"
                  ? activeSession?.title || "新对话"
                  : navView === "personal_agent"
                  ? `${petState.name} · 私人伴侣`
                  : navView === "projects"
                  ? "项目"
                  : navView === "artifacts"
                  ? "您的资料库"
                  : navView === "avatars"
                  ? "形象库"
                  : navView === "scheduled"
                  ? "定时任务"
                  : navView === "design"
                  ? "设计工作室"
                  : navView === "explore"
                  ? "探索"
                  : "插件"}
              </span>
            )}

            {navView === "chat" && activeSession && (
              <div ref={sessionMenuRef} className="relative shrink-0">
                <button
                  onClick={() => setSessionMenuOpen((v) => !v)}
                  className={`p-1 rounded-md cursor-pointer transition-colors ${
                    sessionMenuOpen
                      ? "bg-[var(--bg-subtle)] text-[var(--text-primary)]"
                      : activeSession.pinned
                      ? "text-[var(--accent)] hover:bg-[var(--bg-hover)]"
                      : "text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  }`}
                  title="对话操作（收藏 / 重命名 / 删除）"
                >
                  <MoreHorizontal className="w-4 h-4" />
                </button>
                {sessionMenuOpen && (
                  <div className="absolute left-0 top-full mt-1.5 w-44 max-w-[calc(100vw-2rem)] rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] shadow-2xl p-1.5 z-50 text-xs space-y-0.5">
                    <button
                      onClick={() => {
                        setSessionMenuOpen(false);
                        void handleTogglePin(activeSession);
                      }}
                      className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-left cursor-pointer"
                    >
                      <Star
                        className={`w-3.5 h-3.5 shrink-0 ${
                          activeSession.pinned
                            ? "text-[var(--accent)] fill-current"
                            : "text-[var(--text-secondary)]"
                        }`}
                      />
                      <span>
                        {activeSession.pinned ? "取消收藏" : "收藏对话"}
                      </span>
                    </button>
                    <button
                      onClick={() => {
                        setSessionMenuOpen(false);
                        setRenamingSession({
                          id: activeSession.id,
                          location: "header",
                        });
                        setRenamingTitle(activeSession.title);
                      }}
                      className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-left cursor-pointer"
                    >
                      <Edit3 className="w-3.5 h-3.5 text-[var(--text-secondary)] shrink-0" />
                      <span>重命名对话</span>
                    </button>
                    <button
                      onClick={() => {
                        setSessionMenuOpen(false);
                        void handleDeleteSession(activeSession.id);
                      }}
                      className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg hover:bg-red-500/10 text-red-600 dark:text-red-400 text-left cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5 shrink-0" />
                      <span>删除对话</span>
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Computer-Use status monitor button + interactive control popover */}
            <div ref={cuMenuRef} className="relative shrink-0">
              <button
                onClick={() => setCuMenuOpen((v) => !v)}
                className={`relative p-1.5 rounded-md cursor-pointer transition-colors ${
                  cuMenuOpen
                    ? "bg-[var(--bg-subtle)] text-[var(--text-primary)]"
                    : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                }`}
                title="计算机使用（桌面操控状态与急停开关）"
              >
                <Monitor className="w-4 h-4" />
                <span
                  className={`absolute top-1 right-1 w-2 h-2 rounded-full border border-[var(--bg-main)] ${
                    emergencyStopped
                      ? "bg-red-500"
                      : hasComputerUseActivity
                      ? "bg-emerald-500 animate-pulse"
                      : "bg-emerald-500"
                  }`}
                />
              </button>

              {cuMenuOpen && (
                <div
                  className={`absolute ${
                    cuMenuAlignRight ? "right-0" : "left-0"
                  } top-full mt-1.5 w-72 max-w-[calc(100vw-2rem)] rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] shadow-2xl p-3 z-50 text-xs space-y-2.5`}
                >
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2 font-medium text-[var(--text-primary)]">
                      <Monitor className="w-4 h-4 text-[var(--accent)]" />
                      <span>计算机使用（Computer Use）</span>
                    </div>
                    <span
                      className={`px-1.5 py-0.5 rounded-full text-[10px] font-medium ${
                        emergencyStopped
                          ? "bg-red-500/12 text-red-600 dark:text-red-400"
                          : hasComputerUseActivity
                          ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                          : "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300"
                      }`}
                    >
                      {emergencyStopped
                        ? "已急停"
                        : hasComputerUseActivity
                        ? "操控中"
                        : "就绪"}
                    </span>
                  </div>

                  <p className="text-[11px] text-[var(--text-secondary)] leading-relaxed">
                    <strong>Orrery Freefall 语音屏控</strong>：支持预演 / 后台无打扰 / 接管三档模式，任何模式下<strong>连按两次 Esc</strong> 立即急停。
                  </p>

                  {/* Freefall Three-Mode Quick Switcher */}
                  <div className="grid grid-cols-3 gap-1 p-1 rounded-lg bg-[var(--bg-card)] border border-[var(--border-subtle)]">
                    {(
                      [
                        { id: "dry_run" as ComputerUseMode, label: "预演", hint: "仅指示不点击" },
                        { id: "background" as ComputerUseMode, label: "后台", hint: "不抢鼠标焦点" },
                        { id: "drive" as ComputerUseMode, label: "接管", hint: "真实键鼠操作" },
                      ] as const
                    ).map((m) => {
                      const active =
                        (settings?.computer_use.execution_mode ?? "background") ===
                        m.id;
                      return (
                        <button
                          key={m.id}
                          type="button"
                          onClick={async () => {
                            const base = settings ?? FALLBACK_SETTINGS;
                            const next: AppSettings = {
                              ...base,
                              computer_use: {
                                ...base.computer_use,
                                execution_mode: m.id,
                                allow_drive_mode:
                                  m.id === "drive"
                                    ? true
                                    : base.computer_use.allow_drive_mode,
                                prefer_non_conflicting_input:
                                  m.id !== "drive"
                                    ? true
                                    : base.computer_use.prefer_non_conflicting_input,
                              },
                            };
                            setSettings(next);
                            if (isTauriRuntime()) {
                              await api.saveSettings(next).catch(() => {});
                            }
                            showExportToast(`屏控模式已切换为「${m.label} · ${m.hint}」`);
                          }}
                          className={`px-2 py-1 rounded-md text-center cursor-pointer transition-colors ${
                            active
                              ? m.id === "dry_run"
                                ? "bg-amber-500 text-white font-semibold"
                                : m.id === "drive"
                                  ? "bg-[#D97757] text-white font-semibold"
                                  : "bg-sky-600 text-white font-semibold"
                              : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                          }`}
                          title={m.hint}
                        >
                          <div className="text-[11px] leading-tight">{m.label}</div>
                        </button>
                      );
                    })}
                  </div>

                  {cuAxGranted !== null && (
                    <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-[var(--bg-card)] border border-[var(--border-subtle)] text-[11px]">
                      <span className="text-[var(--text-secondary)]">
                        macOS 辅助功能权限
                      </span>
                      <div className="inline-flex items-center gap-1.5">
                        <span
                          className={
                            cuAxGranted
                              ? "text-emerald-600 dark:text-emerald-400 font-medium"
                              : "text-amber-600 dark:text-amber-400 font-medium"
                          }
                        >
                          {cuAxGranted ? "✓ 已授权" : "⚠ 待授权"}
                        </span>
                        {!cuAxGranted && isTauriRuntime() && (
                          <button
                            type="button"
                            onClick={() => {
                              api
                                .computerUseRequestPermissions(false)
                                .then((doc) => {
                                  setCuAxGranted(doc.accessibility);
                                  showExportToast(
                                    doc.accessibility
                                      ? "辅助功能权限已就绪"
                                      : "已清理旧授权记录并打开系统设置，请勾选 Orrery"
                                  );
                                })
                                .catch(() => {});
                            }}
                            className="px-1.5 py-0.5 rounded bg-amber-500 text-white hover:bg-amber-600 text-[10px] font-medium cursor-pointer"
                          >
                            一键申请
                          </button>
                        )}
                      </div>
                    </div>
                  )}

                  <div className="flex flex-col gap-1.5 pt-0.5">
                    <button
                      onClick={async () => {
                        const next = !emergencyStopped;
                        setEmergencyStopped(next);
                        if (isTauriRuntime()) {
                          await api.computerUseEmergencyStop(next);
                        }
                        showExportToast(
                          next
                            ? "已紧急暂停 AI 计算机使用"
                            : "已恢复 AI 计算机使用"
                        );
                      }}
                      className={`w-full px-3 py-1.5 rounded-lg font-medium cursor-pointer transition-colors ${
                        emergencyStopped
                          ? "bg-emerald-600 text-white hover:bg-emerald-700"
                          : "bg-red-500/12 text-red-600 dark:text-red-400 hover:bg-red-500/20"
                      }`}
                    >
                      {emergencyStopped
                        ? "恢复计算机使用"
                        : "紧急停止计算机使用"}
                    </button>
                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        onClick={handleTestDualCursor}
                        className="px-2.5 py-1.5 rounded-lg border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                      >
                        测试双光标
                      </button>
                      <button
                        onClick={() => {
                          setCuMenuOpen(false);
                          setShowSettings(true);
                        }}
                        className="px-2.5 py-1.5 rounded-lg border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                      >
                        打开设置
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Dedicated native window drag handle zone */}
          <div data-tauri-drag-region className="flex-1 h-full min-w-[24px]" />

          {/* Right Action Icons matching real Claude Desktop: [↑ 分享] [≡ 计划] [◫ 工作台] */}
          <div className="flex items-center gap-1.5 shrink-0">
            <div ref={shareMenuRef} className="relative">
              <button
                onClick={() => setShareMenuOpen((v) => !v)}
                disabled={shareBusy}
                className={`flex items-center gap-1.5 px-2 py-1 rounded-md text-xs cursor-pointer transition-colors ${
                  shareMenuOpen
                    ? "bg-[var(--bg-subtle)] text-[var(--text-primary)]"
                    : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
                title="分享或导出对话 / PPT（Markdown、HTML、PowerPoint、PDF）"
              >
                {shareBusy ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent)]" />
                ) : (
                  <Share className="w-3.5 h-3.5" />
                )}
                <span>{shareBusy ? "导出中…" : "分享"}</span>
              </button>
              {shareMenuOpen && (() => {
                const sessionPpt =
                  artifacts.find(
                    (a) => a.id === activeArtifactId && a.kind === "pptx"
                  ) ?? artifacts.find((a) => a.kind === "pptx");
                return (
                  <div className="absolute right-0 top-full mt-1.5 w-64 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] shadow-2xl p-1.5 z-50 text-xs space-y-0.5">
                    <div className="px-2.5 py-1 text-[10px] font-semibold tracking-wider text-[var(--text-muted)]">
                      分享与导出对话
                    </div>
                    <button
                      onClick={handleCopyConversationMarkdown}
                      className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-left cursor-pointer"
                    >
                      <Copy className="w-3.5 h-3.5 text-[var(--text-secondary)] shrink-0" />
                      <span>复制对话内容（Markdown）</span>
                    </button>
                    <button
                      onClick={() => handleExportSession("markdown")}
                      className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-left cursor-pointer"
                    >
                      <FileText className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                      <span>导出对话为 Markdown (.md)</span>
                    </button>
                    <button
                      onClick={() => handleExportSession("html")}
                      className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-left cursor-pointer"
                    >
                      <Globe className="w-3.5 h-3.5 text-sky-500 shrink-0" />
                      <span>导出对话为网页 (.html)</span>
                    </button>
                    <button
                      onClick={() => handleExportSession("pdf")}
                      className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-left cursor-pointer"
                    >
                      <FileText className="w-3.5 h-3.5 text-rose-500 shrink-0" />
                      <span>导出对话为 PDF (.pdf)</span>
                    </button>
                    <button
                      onClick={() => handleExportSession("json")}
                      className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-left cursor-pointer"
                    >
                      <Code2 className="w-3.5 h-3.5 text-[var(--text-secondary)] shrink-0" />
                      <span>导出会话数据 (.json)</span>
                    </button>

                    {sessionPpt && (
                      <>
                        <div className="my-1 border-t border-[var(--border-subtle)]" />
                        <div className="px-2.5 py-1 text-[10px] font-semibold tracking-wider text-[var(--text-muted)] truncate">
                          导出当前 PPT · {sessionPpt.title}
                        </div>
                        <button
                          onClick={() => handleExportSessionPpt("pptx")}
                          className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-left cursor-pointer"
                        >
                          <Presentation className="w-3.5 h-3.5 text-orange-500 shrink-0" />
                          <span>PowerPoint 幻灯片 (.pptx)</span>
                        </button>
                        <button
                          onClick={() => handleExportSessionPpt("pdf")}
                          className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-left cursor-pointer"
                        >
                          <FileText className="w-3.5 h-3.5 text-rose-500 shrink-0" />
                          <span>16:9 矢量 PDF (.pdf)</span>
                        </button>
                        <button
                          onClick={() => handleExportSessionPpt("html")}
                          className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-left cursor-pointer"
                        >
                          <Globe className="w-3.5 h-3.5 text-sky-500 shrink-0" />
                          <span>独立网页演示 (.html)</span>
                        </button>
                        <button
                          onClick={() => handleExportSessionPpt("markdown")}
                          className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-left cursor-pointer"
                        >
                          <Code2 className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                          <span>Markdown 大纲 (.md)</span>
                        </button>
                      </>
                    )}
                  </div>
                );
              })()}
            </div>
            <button
              onClick={() => setShowChecklistDrawer(!showChecklistDrawer)}
              className={`relative inline-flex items-center gap-1.5 px-2 py-1 rounded-md text-xs cursor-pointer transition-colors ${
                showChecklistDrawer
                  ? "bg-[var(--bg-subtle)] text-[var(--text-primary)]"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
              title="任务计划与 Harness 执行轨迹"
            >
              <ListTodo className="w-4 h-4 shrink-0" />
              {checklist.length > 0 && (
                <span className="font-code text-[11px] tabular-nums">
                  {checklist.filter((c) => c.status === "done").length}/
                  {checklist.length}
                </span>
              )}
              {(streaming?.harnessStatus ||
                checklist.some((c) => c.status === "in_progress")) && (
                <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent)] animate-pulse shrink-0" />
              )}
            </button>
            <button
              onClick={() => {
                const next = !workbenchOpen;
                if (next && viewportWidth < 900 && sidebarOpen) {
                  setSidebarOpen(false);
                }
                setWorkbenchOpen(next);
              }}
              className={`p-1.5 rounded-md cursor-pointer ${
                workbenchOpen
                  ? "bg-[var(--bg-subtle)] text-[var(--text-primary)]"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              }`}
              title="切换工作台（Artifacts、白板、Office 与浏览器）"
            >
              <PanelRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      </header>

      {/* BODY: SIDEBAR + MAIN STAGE + RIGHT WORKBENCH */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        {/* EXACT 1:1 CLAUDE DESKTOP SIDEBAR */}
        {sidebarOpen && (
          <aside className="w-[252px] shrink-0 flex flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-sidebar)] select-none">
            {/* 8 Clean Navigation Rows matching real Claude Desktop */}
            <div className="px-2.5 pt-2.5 pb-2 space-y-0.5 text-[13.5px]">
              <button
                onClick={() => createNewChat()}
                className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
              >
                <Plus className="w-4 h-4 text-[var(--text-secondary)]" />
                <span>新建</span>
              </button>

              <button
                onClick={() => setShowCmdK(true)}
                className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <Search className="w-4 h-4" />
                <span>搜索</span>
              </button>

              {(
                [
                  { id: "projects", label: "项目", icon: FolderKanban },
                  { id: "artifacts", label: "您的资料库", icon: Layers },
                  { id: "design", label: "Design", icon: Palette },
                  { id: "avatars", label: "形象库", icon: Users, badge: "3D" },
                  { id: "scheduled", label: "定时任务", icon: Clock },
                  { id: "explore", label: "探索", icon: Compass, badge: "测试版" },
                  { id: "plugins", label: "插件", icon: Plug },
                ] as const
              ).map((item) => {
                const Icon = item.icon;
                const active = navView === item.id;
                return (
                  <button
                    key={item.id}
                    onClick={() => navigateTo(item.id)}
                    className={`w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg cursor-pointer ${
                      active
                        ? "bg-[var(--bg-hover)] text-[var(--text-primary)] font-medium"
                        : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    <Icon className="w-4 h-4" />
                    <span>{item.label}</span>
                    {"badge" in item && (
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] text-[var(--text-muted)]">
                        {item.badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            {/* DEDICATED SECTION: 私人伴侣 (Calm, native sidebar rhythm matching 分组 / 未分组对话) */}
            {(() => {
              const emotionMeta =
                PET_EMOTIONS[petState.emotion ?? "happy"] ?? PET_EMOTIONS.happy;
              const personalityMeta =
                PET_PERSONALITIES.find((p) => p.id === petState.personality) ??
                PET_PERSONALITIES[0];
              const personalityLabel =
                petState.personality === "custom"
                  ? "自定义性格"
                  : personalityMeta.label;
              const isCompanionActive = navView === "personal_agent";
              const toggleFloating = () => {
                const next = !petState.enabled;
                if (isTauriRuntime()) {
                  api
                    .togglePetWindow(next)
                    .then((updated) => {
                      setPetState(updated);
                      showSteerNotice(
                        next ? "已开启桌面悬浮伴侣" : "已收起桌面悬浮伴侣"
                      );
                    })
                    .catch((err) =>
                      showToast(`切换桌宠失败：${String(err)}`, true)
                    );
                } else {
                  setPetState((prev) => ({ ...prev, enabled: next }));
                }
              };
              return (
                <div className="px-2.5 pt-2 pb-1.5 border-t border-[var(--border-subtle)]/60">
                  <div className="flex items-center justify-between px-2 pb-1">
                    <span className="text-[11px] font-medium tracking-wide text-[var(--text-muted)]">
                      私人伴侣
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => navigateTo("avatars")}
                        className={`text-[11px] transition-colors cursor-pointer ${
                          navView === "avatars"
                            ? "text-[var(--accent)] font-medium"
                            : "text-[var(--text-muted)] hover:text-[var(--accent)]"
                        }`}
                        title="管理 3D 形象库（含 8 位 AI 大模型娘与 14 种动作试演）"
                      >
                        形象库
                      </button>
                      <button
                        type="button"
                        onClick={toggleFloating}
                        className="inline-flex items-center gap-1 text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                        title={
                          petState.enabled
                            ? "桌面悬浮陪伴已开启（点击收起）"
                            : "开启桌面悬浮陪伴窗口"
                        }
                      >
                        <span
                          className={`w-1.5 h-1.5 rounded-full transition-colors ${
                            petState.enabled
                              ? "bg-[var(--accent)]"
                              : "bg-[var(--text-muted)]/40"
                          }`}
                        />
                        <span>{petState.enabled ? "悬浮中" : "悬浮窗"}</span>
                      </button>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => void openPersonalAgentStudio()}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      toggleFloating();
                    }}
                    className={`w-full flex items-center gap-2.5 px-2 py-1.5 rounded-lg text-left transition-colors cursor-pointer ${
                      isCompanionActive
                        ? "bg-[var(--bg-hover)] text-[var(--text-primary)]"
                        : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    }`}
                    title="进入专属私人伴侣空间（持久记忆 · 右键开关桌面悬浮）"
                  >
                    <div className="relative w-7 h-7 rounded-full bg-[var(--bg-subtle)] flex items-center justify-center shrink-0 overflow-hidden">
                      <PetAvatar
                        pet={petState}
                        emotionOverride={petState.emotion}
                        pose={livePetPose}
                        size={28}
                        animate={false}
                      />
                      <span
                        className={`absolute bottom-0 right-0 w-1.5 h-1.5 rounded-full ring-1 ring-[var(--bg-sidebar)] ${
                          petState.personal_session_id &&
                          streamingBySession[petState.personal_session_id]
                            ? "bg-[var(--accent)] animate-pulse"
                            : "bg-emerald-500/90"
                        }`}
                      />
                    </div>

                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-1.5">
                        <span className="text-[13px] font-medium text-[var(--text-primary)] truncate leading-tight">
                          {petState.name}
                        </span>
                        {hasCompanionUnread && !isCompanionActive && (
                          <span
                            className="w-2 h-2 rounded-full bg-[#D97757] shrink-0"
                            title="伴侣发来了新消息"
                          />
                        )}
                      </div>
                      <div className="text-[11px] text-[var(--text-muted)] truncate leading-tight mt-0.5">
                        {personalityLabel} · {emotionMeta.label}
                      </div>
                    </div>
                  </button>
                </div>
              );
            })()}

            {/* Custom Collapsible Folders + Recents */}
            <div
              onClick={() => moveMenuSessionId && setMoveMenuSessionId(null)}
              className="flex-1 overflow-y-auto px-2.5 py-1 space-y-2.5"
            >
              {/* Custom Folders Section (Arc / Linear style: color dots, inline rename, drag-drop & 1-click move) */}
              <div className="space-y-1">
                <div className="flex items-center justify-between px-2 pt-1 pb-0.5">
                  <span className="text-[11px] font-medium tracking-wide text-[var(--text-muted)]">
                    分组{folders.length > 0 ? ` (${folders.length})` : ""}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setAddingFolder((v) => !v);
                      setNewFolderName("");
                    }}
                    className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md text-[11px] transition-colors cursor-pointer ${
                      addingFolder
                        ? "bg-[var(--accent-soft)] text-[var(--accent)] font-medium"
                        : "text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    }`}
                    title="新建对话分组"
                  >
                    <Plus className="w-3 h-3" />
                    <span>新建</span>
                  </button>
                </div>

                {addingFolder && (
                  <form
                    onSubmit={handleCreateFolder}
                    className="p-2.5 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-strong)] shadow-sm space-y-2"
                  >
                    <input
                      autoFocus
                      value={newFolderName}
                      onChange={(e) => setNewFolderName(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Escape") {
                          setNewFolderName("");
                          setAddingFolder(false);
                        }
                      }}
                      placeholder="输入分组名称（如：论文调研）"
                      className="w-full px-2 py-1 rounded-lg text-xs bg-[var(--bg-main)] border border-[var(--border-subtle)] focus:border-[var(--accent)] outline-none"
                    />
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        {FOLDER_COLORS.map((hex) => (
                          <button
                            key={hex}
                            type="button"
                            onClick={() => setNewFolderColor(hex)}
                            style={{ backgroundColor: hex }}
                            className={`w-3.5 h-3.5 rounded-full cursor-pointer transition-transform ${
                              newFolderColor === hex
                                ? "ring-2 ring-offset-1 ring-[var(--text-primary)] scale-110"
                                : "opacity-75 hover:opacity-100"
                            }`}
                            title="选择分组颜色"
                          />
                        ))}
                      </div>
                    </div>
                    {activeSessionId && (
                      <label className="flex items-center gap-1.5 text-[11px] text-[var(--text-secondary)] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={includeActiveInNewFolder}
                          onChange={(e) =>
                            setIncludeActiveInNewFolder(e.target.checked)
                          }
                          className="accent-[#D97757]"
                        />
                        <span>将当前对话移入此分组</span>
                      </label>
                    )}
                    <div className="flex items-center justify-end gap-1.5 pt-0.5 text-[11px]">
                      <button
                        type="button"
                        onClick={() => {
                          setNewFolderName("");
                          setAddingFolder(false);
                        }}
                        className="px-2 py-1 rounded-md text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                      >
                        取消
                      </button>
                      <button
                        type="submit"
                        disabled={!newFolderName.trim()}
                        className="px-2.5 py-1 rounded-md bg-[var(--accent)] text-white font-medium hover:bg-[var(--accent-hover)] disabled:opacity-40 cursor-pointer"
                      >
                        创建
                      </button>
                    </div>
                  </form>
                )}

                {folders.map((folder) => {
                  const folderSessions = sortedSessions.filter(
                    (s) =>
                      s.id !== petState.personal_session_id &&
                      folder.sessionIds.includes(s.id)
                  );
                  const isDragOver = dragOverFolderId === folder.id;
                  const dotColor = folder.color || FOLDER_COLORS[0];
                  const isRenamingThis = renamingFolderId === folder.id;
                  return (
                    <div
                      key={folder.id}
                      onDragOver={(e) => {
                        if (!draggingSessionId) return;
                        e.preventDefault();
                        setDragOverFolderId(folder.id);
                      }}
                      onDragLeave={() => {
                        if (dragOverFolderId === folder.id) {
                          setDragOverFolderId(null);
                        }
                      }}
                      onDrop={(e) => {
                        e.preventDefault();
                        const sid =
                          e.dataTransfer.getData("text/x-session-id") ||
                          draggingSessionId;
                        if (sid) assignSessionToFolder(sid, folder.id);
                        setDragOverFolderId(null);
                        setDraggingSessionId(null);
                      }}
                      className={`rounded-xl transition-all ${
                        isDragOver
                          ? "bg-[var(--accent-soft)] ring-1 ring-[var(--accent)]"
                          : ""
                      }`}
                    >
                      <div className="group flex items-center justify-between gap-1 px-2 py-1.5 rounded-lg text-[12.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]">
                        {isRenamingThis ? (
                          <form
                            onSubmit={(e) => {
                              e.preventDefault();
                              handleRenameFolder(folder.id);
                            }}
                            className="flex-1 min-w-0 flex items-center gap-1.5"
                          >
                            <span
                              style={{ backgroundColor: dotColor }}
                              className="w-2 h-2 rounded-full shrink-0"
                            />
                            <input
                              autoFocus
                              value={renamingFolderName}
                              onChange={(e) =>
                                setRenamingFolderName(e.target.value)
                              }
                              onBlur={() => handleRenameFolder(folder.id)}
                              onKeyDown={(e) => {
                                if (e.key === "Escape") {
                                  setRenamingFolderId(null);
                                  setRenamingFolderName("");
                                }
                              }}
                              className="flex-1 min-w-0 px-1.5 py-0.5 rounded bg-[var(--bg-elevated)] border border-[var(--accent)] text-xs outline-none"
                            />
                          </form>
                        ) : (
                          <button
                            type="button"
                            onClick={() =>
                              setFolders((prev) =>
                                prev.map((f) =>
                                  f.id === folder.id
                                    ? { ...f, expanded: !f.expanded }
                                    : f
                                )
                              )
                            }
                            className="flex-1 flex items-center gap-1.5 min-w-0 text-left cursor-pointer"
                          >
                            {folder.expanded ? (
                              <ChevronDown className="w-3 h-3 text-[var(--text-muted)] shrink-0" />
                            ) : (
                              <ChevronRight className="w-3 h-3 text-[var(--text-muted)] shrink-0" />
                            )}
                            <span
                              style={{ backgroundColor: dotColor }}
                              className="w-2 h-2 rounded-full shrink-0"
                            />
                            <span className="truncate">{folder.name}</span>
                            <span className="text-[10px] text-[var(--text-muted)] font-normal shrink-0">
                              {folderSessions.length}
                            </span>
                          </button>
                        )}
                        {!isRenamingThis && (
                          <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity shrink-0">
                            <button
                              type="button"
                              onClick={() =>
                                void handleCreateChatInFolder(folder.id)
                              }
                              className="p-0.5 rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] cursor-pointer"
                              title="在此分组中新建对话"
                            >
                              <Plus className="w-3 h-3" />
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setRenamingFolderId(folder.id);
                                setRenamingFolderName(folder.name);
                              }}
                              className="p-0.5 rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] cursor-pointer"
                              title="重命名分组"
                            >
                              <Edit3 className="w-3 h-3" />
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setFolders((prev) =>
                                  prev.filter((f) => f.id !== folder.id)
                                );
                                showExportToast(
                                  `已删除分组「${folder.name}」（对话保留在最近使用中）`
                                );
                              }}
                              className="p-0.5 rounded text-[var(--text-muted)] hover:text-red-500 hover:bg-red-500/10 cursor-pointer"
                              title="删除分组（不删除对话）"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          </div>
                        )}
                      </div>

                      {folder.expanded && (
                        <div className="ml-3 pl-2 border-l border-[var(--border-subtle)]/80 space-y-0.5 py-0.5">
                          {folderSessions.length === 0 ? (
                            <div className="px-2 py-1.5 rounded-lg border border-dashed border-[var(--border-subtle)] text-[10.5px] text-[var(--text-muted)] text-center">
                              拖拽对话到此处归类
                            </div>
                          ) : (
                            folderSessions.map((s) => {
                              const isActive =
                                navView === "chat" && s.id === activeSessionId;
                              return (
                                <div
                                  key={s.id}
                                  draggable
                                  onDragStart={(e) => {
                                    setDraggingSessionId(s.id);
                                    e.dataTransfer.setData(
                                      "text/x-session-id",
                                      s.id
                                    );
                                  }}
                                  onDragEnd={() => {
                                    setDraggingSessionId(null);
                                    setDragOverFolderId(null);
                                  }}
                                  onClick={() => {
                                    navigateTo("chat");
                                    selectSession(s.id);
                                  }}
                                  className={`group/fitem flex items-center justify-between gap-1 px-2 py-1 rounded-lg text-[12.5px] cursor-pointer transition-colors ${
                                    isActive
                                      ? "bg-[var(--bg-subtle)] text-[var(--text-primary)] font-medium"
                                      : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]/70"
                                  }`}
                                >
                                  <span className="truncate flex-1 flex items-center gap-1.5 min-w-0">
                                    <span className="truncate">{s.title}</span>
                                    {petState.personal_session_id === s.id && (
                                      <span className="px-1.5 py-0.2 rounded-full bg-[#D97757]/14 text-[#D97757] border border-[#D97757]/25 text-[9.5px] font-medium shrink-0">
                                        伴侣
                                      </span>
                                    )}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      assignSessionToFolder(s.id, null);
                                    }}
                                    className="opacity-0 group-hover/fitem:opacity-100 p-0.5 rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer shrink-0"
                                    title="移出分组"
                                  >
                                    <X className="w-3 h-3" />
                                  </button>
                                </div>
                              );
                            })
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {/* 最近使用 (Recents — shows ungrouped conversations cleanly; drop here to ungroup) */}
              {(() => {
                const groupedSessionIds = new Set(
                  folders.flatMap((f) => f.sessionIds)
                );
                const ungroupedSessions = sortedSessions.filter(
                  (s) =>
                    s.id !== petState.personal_session_id &&
                    !groupedSessionIds.has(s.id)
                );
                const isDroppingRecents = dragOverFolderId === "__recents__";
                return (
                  <div
                    onDragOver={(e) => {
                      if (!draggingSessionId) return;
                      e.preventDefault();
                      setDragOverFolderId("__recents__");
                    }}
                    onDragLeave={() => {
                      if (dragOverFolderId === "__recents__") {
                        setDragOverFolderId(null);
                      }
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      const sid =
                        e.dataTransfer.getData("text/x-session-id") ||
                        draggingSessionId;
                      if (sid) assignSessionToFolder(sid, null);
                      setDragOverFolderId(null);
                      setDraggingSessionId(null);
                    }}
                    className={`rounded-xl transition-all ${
                      isDroppingRecents
                        ? "bg-[var(--bg-subtle)] ring-1 ring-[var(--border-strong)]"
                        : ""
                    }`}
                  >
                    <button
                      onClick={() => setRecentsOpen(!recentsOpen)}
                      className="w-full flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-[var(--text-muted)] hover:text-[var(--text-secondary)] cursor-pointer"
                    >
                      <span>
                        {folders.length > 0 ? "未分组对话" : "最近使用"}
                      </span>
                      {recentsOpen ? (
                        <ChevronDown className="w-3 h-3" />
                      ) : (
                        <ChevronRight className="w-3 h-3" />
                      )}
                    </button>

                    {recentsOpen && (
                      <div className="space-y-0.5">
                        {ungroupedSessions.map((s) => {
                          const active =
                            navView === "chat" && s.id === activeSessionId;
                          const primaryArtKind = sessionPrimaryArtifactKind.get(s.id);
                          const isRenamingRow =
                            renamingSession?.id === s.id &&
                            renamingSession.location === "sidebar";
                          const isMoveOpen = moveMenuSessionId === s.id;
                          return (
                            <div
                              key={s.id}
                              draggable={!isRenamingRow}
                              onDragStart={(e) => {
                                setDraggingSessionId(s.id);
                                e.dataTransfer.setData(
                                  "text/x-session-id",
                                  s.id
                                );
                              }}
                              onDragEnd={() => {
                                setDraggingSessionId(null);
                                setDragOverFolderId(null);
                              }}
                              onClick={() => {
                                if (isRenamingRow) return;
                                navigateTo("chat");
                                selectSession(s.id);
                              }}
                              className={`group relative flex items-center justify-between gap-1.5 px-2.5 py-1.5 rounded-lg text-[12.5px] cursor-pointer transition-colors ${
                                active
                                  ? "bg-[var(--bg-subtle)] text-[var(--text-primary)] font-medium"
                                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]/70"
                              }`}
                            >
                              {isRenamingRow ? (
                                <form
                                  onSubmit={(e) => {
                                    e.preventDefault();
                                    void handleRenameSession(
                                      s.id,
                                      renamingTitle
                                    );
                                  }}
                                  onClick={(e) => e.stopPropagation()}
                                  className="flex-1 min-w-0"
                                >
                                  <input
                                    autoFocus
                                    value={renamingTitle}
                                    onChange={(e) =>
                                      setRenamingTitle(e.target.value)
                                    }
                                    onBlur={() =>
                                      void handleRenameSession(
                                        s.id,
                                        renamingTitle
                                      )
                                    }
                                    onKeyDown={(e) => {
                                      if (e.key === "Escape") {
                                        setRenamingSession(null);
                                        setRenamingTitle("");
                                      }
                                    }}
                                    aria-label="重命名会话"
                                    className="w-full px-1.5 py-0.5 rounded bg-[var(--bg-elevated)] border border-[var(--border-strong)] text-xs text-[var(--text-primary)] outline-none"
                                  />
                                </form>
                              ) : (
                                <span className="truncate flex-1 flex items-center gap-1.5 min-w-0">
                                  <span className="truncate">{s.title}</span>
                                  {petState.personal_session_id === s.id && (
                                    <span className="px-1.5 py-0.2 rounded-full bg-[#D97757]/14 text-[#D97757] border border-[#D97757]/25 text-[9.5px] font-medium shrink-0">
                                      伴侣
                                    </span>
                                  )}
                                </span>
                              )}
                              {!isRenamingRow && (
                                <div className="flex items-center gap-0.5 shrink-0">
                                  {primaryArtKind && (
                                    primaryArtKind === "design" ? (
                                      <Palette className="w-3.5 h-3.5 text-violet-500/80 group-hover:hidden" />
                                    ) : primaryArtKind === "pptx" ? (
                                      <Presentation className="w-3.5 h-3.5 text-orange-500/80 group-hover:hidden" />
                                    ) : primaryArtKind === "xlsx" ? (
                                      <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600/80 group-hover:hidden" />
                                    ) : primaryArtKind === "whiteboard" ? (
                                      <LayoutGrid className="w-3.5 h-3.5 text-[var(--text-muted)] group-hover:hidden" />
                                    ) : (
                                      <FileText className="w-3.5 h-3.5 text-[var(--text-muted)] group-hover:hidden" />
                                    )
                                  )}
                                  {folders.length > 0 && (
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setMoveMenuSessionId(
                                          isMoveOpen ? null : s.id
                                        );
                                      }}
                                      className={`hidden group-hover:block p-0.5 rounded hover:text-[var(--accent)] cursor-pointer ${
                                        isMoveOpen
                                          ? "!block text-[var(--accent)]"
                                          : ""
                                      }`}
                                      title="移动到分组"
                                    >
                                      <Folder className="w-3 h-3" />
                                    </button>
                                  )}
                                  <button
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setRenamingSession({
                                        id: s.id,
                                        location: "sidebar",
                                      });
                                      setRenamingTitle(s.title);
                                    }}
                                    className="hidden group-hover:block p-0.5 rounded hover:text-[var(--text-primary)] cursor-pointer"
                                    title="重命名"
                                  >
                                    <Edit3 className="w-3 h-3" />
                                  </button>
                                  <button
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      void handleTogglePin(s);
                                    }}
                                    className={`hidden group-hover:block p-0.5 rounded hover:text-[var(--accent)] cursor-pointer ${
                                      s.pinned
                                        ? "!block text-[var(--accent)]"
                                        : ""
                                    }`}
                                    title={s.pinned ? "取消收藏" : "收藏"}
                                  >
                                    <Star
                                      className={`w-3 h-3 ${
                                        s.pinned ? "fill-current" : ""
                                      }`}
                                    />
                                  </button>
                                  <button
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      void handleDeleteSession(s.id);
                                    }}
                                    className="hidden group-hover:block p-0.5 rounded hover:text-red-500 cursor-pointer"
                                    title="删除"
                                  >
                                    <Trash2 className="w-3 h-3" />
                                  </button>
                                </div>
                              )}

                              {/* One-click Move-to-Folder popover */}
                              {isMoveOpen && (
                                <div
                                  onClick={(e) => e.stopPropagation()}
                                  className="absolute right-1 top-full mt-1 w-44 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] shadow-xl p-1 z-40 text-xs space-y-0.5"
                                >
                                  <div className="px-2 py-0.5 text-[10px] text-[var(--text-muted)]">
                                    移动到分组
                                  </div>
                                  {folders.map((f) => (
                                    <button
                                      key={f.id}
                                      type="button"
                                      onClick={() =>
                                        assignSessionToFolder(s.id, f.id)
                                      }
                                      className="w-full flex items-center gap-2 px-2 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-left cursor-pointer"
                                    >
                                      <span
                                        style={{
                                          backgroundColor:
                                            f.color || FOLDER_COLORS[0],
                                        }}
                                        className="w-2 h-2 rounded-full shrink-0"
                                      />
                                      <span className="truncate">{f.name}</span>
                                    </button>
                                  ))}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })()}
            </div>

            {/* Bottom Profile & Computer-Use Anchor (Matches real Claude Desktop bottom bar) */}
            <div
              ref={profileAreaRef}
              className="px-2.5 py-2 border-t border-[var(--border-subtle)]/70 flex items-center justify-between relative"
            >
              {profileMenuOpen && settings && (
                <div className="absolute bottom-full left-2.5 right-2.5 mb-2 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] shadow-2xl p-1.5 z-40 text-xs space-y-0.5">
                  <button
                    onClick={() => {
                      setProfileMenuOpen(false);
                      setShowSettings(true);
                    }}
                    className="w-full flex items-center justify-between px-2.5 py-2 rounded-lg hover:bg-[var(--bg-hover)] cursor-pointer"
                  >
                    <span className="flex items-center gap-2">
                      <Settings className="w-3.5 h-3.5" /> 设置
                    </span>
                    <kbd className="text-[10px] font-code text-[var(--text-muted)]">
                      ⌘,
                    </kbd>
                  </button>
                  <button
                    onClick={() => {
                      setProfileMenuOpen(false);
                      setShowMemory(true);
                    }}
                    className="w-full flex items-center justify-between px-2.5 py-2 rounded-lg hover:bg-[var(--bg-hover)] cursor-pointer"
                  >
                    <span className="flex items-center gap-2">
                      <Brain className="w-3.5 h-3.5" /> 长期记忆
                    </span>
                    <span className="text-[10px] text-[var(--text-muted)]">
                      {memories.length}
                    </span>
                  </button>
                  <button
                    onClick={() => {
                      setProfileMenuOpen(false);
                      setShowSkills(true);
                    }}
                    className="w-full flex items-center justify-between px-2.5 py-2 rounded-lg hover:bg-[var(--bg-hover)] cursor-pointer"
                  >
                    <span className="flex items-center gap-2">
                      <Wrench className="w-3.5 h-3.5" /> Skills 管理
                    </span>
                    <span className="text-[10px] text-[var(--text-muted)]">
                      {skills.filter((s) => s.enabled).length}
                    </span>
                  </button>
                  <button
                    onClick={handleQuickSync}
                    className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg hover:bg-[var(--bg-hover)] cursor-pointer"
                  >
                    <Cloud className="w-3.5 h-3.5" />
                    <span>同步坚果云 WebDAV</span>
                  </button>
                  <button
                    onClick={() =>
                      updateSettingsImmediate({
                        theme: settings.theme === "dark" ? "light" : "dark",
                      })
                    }
                    className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg hover:bg-[var(--bg-hover)] cursor-pointer"
                  >
                    {settings.theme === "dark" ? (
                      <Sun className="w-3.5 h-3.5" />
                    ) : (
                      <Moon className="w-3.5 h-3.5" />
                    )}
                    <span>
                      {settings.theme === "dark" ? "浅色外观" : "深色外观"}
                    </span>
                  </button>
                </div>
              )}

              <button
                onClick={() => {
                  const next = !profileMenuOpen;
                  closeAllPopovers();
                  setProfileMenuOpen(next);
                }}
                className="flex items-center gap-2 px-2 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] transition-colors cursor-pointer min-w-0"
              >
                <img
                  src="/agent-logo.png"
                  alt="AI Agent"
                  className="w-6 h-6 rounded-md shrink-0 shadow-2xs object-cover"
                />
                <span className="text-xs font-medium truncate">
                  local · {activeModelDesc?.display_name || "qwen4-max"}
                </span>
                <ChevronDown className="w-3 h-3 text-[var(--text-muted)] shrink-0" />
              </button>

              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => setShowPetModal(true)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    const next = !petState.enabled;
                    if (isTauriRuntime()) {
                      api
                        .togglePetWindow(next)
                        .then((updated) => {
                          setPetState(updated);
                          showSteerNotice(
                            next ? "已开启桌面悬浮星灵 ✨" : "已收起桌面悬浮星灵"
                          );
                        })
                        .catch((err) => showToast(`切换桌宠失败：${String(err)}`, true));
                    } else {
                      setPetState((prev) => ({ ...prev, enabled: next }));
                    }
                  }}
                  className={`relative flex items-center gap-1 px-1.5 py-1 rounded-lg border transition-colors cursor-pointer ${
                    petState.enabled
                      ? "border-[var(--accent)]/40 bg-[var(--accent-soft)] text-[var(--text-primary)]"
                      : "border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                  }`}
                  title={`${petState.name} (Lv.${petState.level}) · 左键打开星灵小屋 · 右键开关桌面悬浮陪伴`}
                >
                  <PetAvatar
                    pet={petState}
                    emotionOverride={petState.emotion}
                    pose={livePetPose}
                    size={22}
                    animate={false}
                  />
                  <span className="text-[10.5px] font-semibold font-code tabular-nums">
                    Lv.{petState.level}
                  </span>
                  {petState.enabled && (
                    <span
                      className="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0"
                      title="桌面悬浮陪伴运行中"
                    />
                  )}
                </button>

                <button
                  onClick={handleTestDualCursor}
                  className="p-1.5 rounded-lg text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                  title="测试独立双光标浮层"
                >
                  <Monitor className="w-4 h-4" />
                </button>
              </div>
            </div>
          </aside>
        )}

        {/* MAIN STAGE */}
        <main className="relative flex-1 flex flex-col min-w-[340px] bg-[var(--bg-main)] overflow-hidden">
          {/* Minimal Single-Line Linear-Style Progress Ribbon (when checklist exists & popover closed) */}
          {isChatSurface && checklist.length > 0 && !showChecklistDrawer && (() => {
            const doneCount = checklist.filter((c) => c.status === "done").length;
            const totalCount = checklist.length;
            const pct = Math.round((doneCount / Math.max(1, totalCount)) * 100);
            const activeItem =
              checklist.find((c) => c.status === "in_progress") ??
              checklist.find((c) => c.status !== "done") ??
              checklist[checklist.length - 1];
            const allDone = doneCount === totalCount;
            return (
              <div className="shrink-0 border-b border-[var(--border-subtle)]/70 bg-[var(--bg-main)]/90 backdrop-blur-xs">
                <button
                  type="button"
                  onClick={() => {
                    setActivityDrawerTab("checklist");
                    setShowChecklistDrawer(true);
                  }}
                  className="w-full max-w-[760px] mx-auto px-6 h-8 flex items-center justify-between gap-3 text-[11.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                  title="点击展开完整任务计划与执行轨迹"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    {allDone ? (
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                    ) : (
                      <span className="w-2 h-2 rounded-full bg-[var(--accent)] animate-pulse shrink-0" />
                    )}
                    <span className="truncate text-[var(--text-primary)] font-medium">
                      {allDone
                        ? `全部 ${totalCount} 项任务已完成`
                        : activeItem?.title || "执行任务计划中"}
                    </span>
                  </div>
                  <div className="flex items-center gap-2.5 shrink-0">
                    <div className="w-16 h-1 rounded-full bg-[var(--bg-subtle)] overflow-hidden">
                      <div
                        style={{ width: `${pct}%` }}
                        className={`h-full rounded-full transition-all duration-300 ${
                          allDone ? "bg-emerald-500" : "bg-[var(--accent)]"
                        }`}
                      />
                    </div>
                    <span className="font-code text-[10.5px] text-[var(--text-muted)] tabular-nums">
                      {doneCount}/{totalCount}
                    </span>
                    <ChevronDown className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                  </div>
                </button>
              </div>
            );
          })()}

          {/* Refined Floating Glass Task Plan & Harness Trajectory Popover */}
          {showChecklistDrawer && isChatSurface && (() => {
            const doneCount = checklist.filter((c) => c.status === "done").length;
            const totalCount = checklist.length;
            const pct =
              totalCount > 0 ? Math.round((doneCount / totalCount) * 100) : 0;
            return (
              <div className="absolute top-2.5 right-4 z-30 w-[376px] max-w-[calc(100%-2rem)] rounded-2xl bg-[var(--bg-elevated)]/96 backdrop-blur-xl border border-[var(--border-subtle)] shadow-2xl overflow-hidden text-xs">
                {/* Subtle hairline top progress bar */}
                {totalCount > 0 && (
                  <div className="h-[2px] w-full bg-[var(--bg-subtle)]">
                    <div
                      style={{ width: `${pct}%` }}
                      className={`h-full transition-all duration-300 ${
                        doneCount === totalCount
                          ? "bg-emerald-500"
                          : "bg-[var(--accent)]"
                      }`}
                    />
                  </div>
                )}

                {/* Popover Header */}
                <div className="px-3 py-2 flex items-center justify-between gap-2 border-b border-[var(--border-subtle)]/80">
                  <div className="flex items-center gap-1 rounded-lg bg-[var(--bg-subtle)] p-0.5">
                    <button
                      type="button"
                      onClick={() => setActivityDrawerTab("checklist")}
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                        activityDrawerTab === "checklist"
                          ? "bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-2xs"
                          : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      <ListTodo className="w-3.5 h-3.5" />
                      <span>任务计划</span>
                      {totalCount > 0 && (
                        <span className="font-code text-[10px] text-[var(--text-muted)]">
                          {doneCount}/{totalCount}
                        </span>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => setActivityDrawerTab("trajectory")}
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                        activityDrawerTab === "trajectory"
                          ? "bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-2xs"
                          : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      <Activity className="w-3.5 h-3.5 text-[var(--accent)]" />
                      <span>执行轨迹</span>
                      {trajectory.length > 0 && (
                        <span className="font-code text-[10px] text-[var(--accent)]">
                          {trajectory.length}
                        </span>
                      )}
                    </button>
                  </div>

                  <div className="flex items-center gap-0.5 shrink-0">
                    {activityDrawerTab === "trajectory" && (
                      <>
                        <button
                          type="button"
                          onClick={() => refreshTrajectory(activeSessionId)}
                          disabled={trajectoryLoading}
                          className="p-1.5 rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40 cursor-pointer"
                          title="刷新轨迹"
                        >
                          <RefreshCw
                            className={`w-3.5 h-3.5 ${
                              trajectoryLoading ? "animate-spin" : ""
                            }`}
                          />
                        </button>
                        <button
                          type="button"
                          onClick={handleClearTrajectory}
                          disabled={trajectory.length === 0}
                          className="p-1.5 rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-red-500 disabled:opacity-35 cursor-pointer"
                          title="清空轨迹"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      onClick={() => setShowChecklistDrawer(false)}
                      className="p-1.5 rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                      title="收起 (Esc)"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {/* Popover Body */}
                {activityDrawerTab === "checklist" ? (
                  <div className="max-h-[52vh] overflow-y-auto p-3 space-y-1.5">
                    {checklist.length === 0 ? (
                      <div className="py-5 px-2 text-center text-[11.5px] text-[var(--text-muted)] leading-relaxed">
                        当 Agent 执行多步骤任务时，计划进度会以清晰清单展示在这里。
                      </div>
                    ) : (
                      checklist.map((item, idx) => {
                        const isDone = item.status === "done";
                        const isRunning = item.status === "in_progress";
                        return (
                          <div
                            key={item.id}
                            className={`flex items-start gap-2.5 px-2.5 py-2 rounded-xl border transition-colors ${
                              isRunning
                                ? "bg-[var(--accent-soft)]/50 border-[var(--accent)]/30"
                                : "bg-[var(--bg-card)]/60 border-transparent"
                            }`}
                          >
                            <div className="mt-0.5 shrink-0">
                              {isDone ? (
                                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                              ) : isRunning ? (
                                <Loader2 className="w-3.5 h-3.5 text-[var(--accent)] animate-spin" />
                              ) : (
                                <span className="inline-flex w-3.5 h-3.5 rounded-full border border-[var(--border-strong)] items-center justify-center text-[9px] text-[var(--text-muted)] font-code">
                                  {idx + 1}
                                </span>
                              )}
                            </div>
                            <span
                              className={`flex-1 leading-snug text-[12px] break-words ${
                                isDone
                                  ? "text-[var(--text-muted)] line-through decoration-[var(--border-strong)]"
                                  : isRunning
                                  ? "text-[var(--text-primary)] font-medium"
                                  : "text-[var(--text-secondary)]"
                              }`}
                            >
                              {item.title}
                            </span>
                          </div>
                        );
                      })
                    )}
                  </div>
                ) : (
                  <div className="max-h-[52vh] overflow-y-auto p-3 space-y-1.5">
                    {trajectoryLoading && trajectory.length === 0 ? (
                      <div className="flex items-center justify-center gap-2 py-6 text-[var(--text-muted)]">
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent)]" />
                        <span>正在加载执行轨迹...</span>
                      </div>
                    ) : trajectory.length === 0 ? (
                      <div className="py-5 px-2 text-center text-[11.5px] text-[var(--text-muted)] leading-relaxed">
                        暂无轨迹记录。执行工具调用、并发波次、上下文压缩或重试事件后将按时间线展示。
                      </div>
                    ) : (
                      trajectory.map((ev) => {
                        const meta = harnessKindMeta(ev.kind);
                        return (
                          <div
                            key={`${ev.seq}-${ev.timestamp}`}
                            className="flex items-start gap-2 px-2.5 py-2 rounded-xl bg-[var(--bg-card)]/75 border border-[var(--border-subtle)]/70"
                          >
                            <span className="font-code text-[10px] px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] text-[var(--text-muted)] shrink-0 mt-0.5">
                              T{ev.turn}
                              {ev.step > 0 ? `·S${ev.step}` : ""}
                            </span>
                            <div className="flex-1 min-w-0 space-y-0.5">
                              <div className="flex items-center justify-between gap-2">
                                <span
                                  className={`inline-flex items-center gap-1 px-1.5 py-0 rounded-full text-[10px] font-medium border ${meta.badgeClass}`}
                                >
                                  <span>{meta.glyph}</span>
                                  <span>{meta.label}</span>
                                </span>
                                <span className="font-code text-[10px] text-[var(--text-muted)] shrink-0">
                                  {formatClockTime(ev.timestamp)}
                                </span>
                              </div>
                              <div className="text-[11.5px] text-[var(--text-primary)] leading-snug break-words">
                                {ev.summary || meta.label}
                              </div>
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                )}
              </div>
            );
          })()}

          {/* ROUTED VIEWS */}
          {navView === "projects" ? (
            <ProjectsView
              projects={projects}
              sessions={sessions}
              onSaveProject={async (p) => {
                if (isTauriRuntime()) await api.saveProject(p);
                setProjects((prev) =>
                  prev.some((x) => x.id === p.id)
                    ? prev.map((x) => (x.id === p.id ? p : x))
                    : [p, ...prev]
                );
              }}
              onDeleteProject={async (id) => {
                if (isTauriRuntime()) await api.deleteProject(id);
                setProjects((prev) => prev.filter((x) => x.id !== id));
              }}
              onStartProjectChat={async (p) => {
                await createNewChat(p);
              }}
              onSelectSession={(id) => {
                selectSession(id);
                navigateTo("chat");
              }}
            />
          ) : navView === "artifacts" ? (
            <ArtifactsView
              artifacts={allArtifacts}
              sessions={sessions}
              scheduledTasks={scheduledTasks}
              personalSessionId={petState.personal_session_id}
              onOpenArtifact={openArtifactInWorkbench}
              onSelectSession={(id) => {
                selectSession(id);
                navigateTo("chat");
              }}
              onCreateNew={(kind) => void handleLibraryCreateNew(kind)}
              onOpenScheduledView={() => navigateTo("scheduled")}
            />
          ) : navView === "avatars" ? (
            <AvatarLibraryView
              pet={petState}
              onPetChange={setPetState}
              onOpenPersonalAgent={() => void openPersonalAgentStudio()}
              onNotice={(msg, isErr) => {
                if (isErr) showToast(msg, true);
                else showSteerNotice(msg);
              }}
            />
          ) : navView === "scheduled" ? (
            <ScheduledView
              tasks={scheduledTasks}
              defaultProvider={settings?.default_provider ?? "openai"}
              defaultModel={settings?.default_model ?? "qwen4-max"}
              defaultWorkspace={activeSession?.workspace_dir ?? null}
              onSave={async (task) => {
                if (isTauriRuntime()) await api.saveScheduledTask(task);
                setScheduledTasks((prev) =>
                  prev.some((x) => x.id === task.id)
                    ? prev.map((x) => (x.id === task.id ? task : x))
                    : [task, ...prev]
                );
              }}
              onDelete={async (id) => {
                if (isTauriRuntime()) await api.deleteScheduledTask(id);
                setScheduledTasks((prev) => prev.filter((x) => x.id !== id));
              }}
              onRunNow={async (task) => {
                const updatedTask: ScheduledTask = {
                  ...task,
                  last_run_at: new Date().toISOString(),
                  last_status: "running",
                };
                setScheduledTasks((prev) =>
                  prev.map((x) => (x.id === task.id ? updatedTask : x))
                );
                if (isTauriRuntime()) {
                  api.saveScheduledTask(updatedTask).catch(() => {});
                }
                const created = await createNewChat(undefined, {
                  title: task.name || "定时任务",
                  provider: task.provider,
                  model: task.model,
                  workspace_dir: task.workspace_dir,
                });
                if (created) {
                  await handleSend(task.prompt, created.id);
                }
              }}
            />
          ) : navView === "design" ? (
            <DesignView
              artifacts={allArtifacts}
              onStartDesign={async (prompt) => {
                const created = await createNewChat();
                setWorkbenchOpen(true);
                if (created) {
                  await handleSend(prompt, created.id);
                }
              }}
              onOpenArtifact={openArtifactInWorkbench}
            />
          ) : navView === "explore" ? (
            <ExploreView
              skills={skills}
              onUsePrompt={async (prompt) => {
                await createNewChat();
                setComposerText(prompt);
              }}
              onOpenSkills={() => setShowSkills(true)}
            />
          ) : navView === "plugins" && settings ? (
            <PluginsView
              settings={settings}
              onUpdateSettings={async (next) => {
                if (isTauriRuntime()) await api.saveSettings(next);
                setSettings(next);
              }}
            />
          ) : (() => {
            const companionStarters = [
              "今天好累，陪我聊会儿吧",
              "帮我复盘今天的工作并记住重点",
              "早安！今天有什么计划建议？",
              "帮我写一段代码/梳理一个想法",
            ];
            const companionEmotion =
              PET_EMOTIONS[petState.emotion ?? "happy"] ?? PET_EMOTIONS.happy;
            const companionPersonality =
              PET_PERSONALITIES.find((p) => p.id === petState.personality) ??
              PET_PERSONALITIES[0];

            const chatSurfaceNode = isEmptyChat ? (
              navView === "personal_agent" ? (
                /* WARM PERSONALIZED COMPANION GREETING + 4 QUICK STARTERS */
                <div className="flex-1 flex flex-col items-center justify-center px-6 -mt-4">
                  <div className="w-full max-w-[680px] flex flex-col items-center text-center mb-5">
                    <div className="w-14 h-14 rounded-2xl bg-gradient-to-b from-[#FFF5EE] to-[#F7E5DA] dark:from-[#2C2320] dark:to-[#211C1A] border border-[#D97757]/25 shadow-sm flex items-center justify-center mb-3">
                      <PetAvatar
                        pet={petState}
                        pose={livePetPose}
                        size={52}
                        animate={false}
                      />
                    </div>
                    <div className="flex items-center gap-2 mb-1.5 flex-wrap justify-center">
                      <h1 className="font-editorial text-[22px] font-normal tracking-[-0.02em] text-[var(--text-primary)]">
                        {petState.name}，随时陪在你身旁
                      </h1>
                      <span
                        className={`inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full border text-[10.5px] font-medium ${companionEmotion.pillClass}`}
                      >
                        <span>{companionEmotion.glyph}</span>
                        <span>{companionEmotion.label}</span>
                      </span>
                    </div>
                    <p className="text-xs text-[var(--text-secondary)] max-w-md leading-relaxed">
                      {petState.last_interaction_line?.trim() ||
                        getPersonalityBubble(petState.personality, "idle")}
                      {" · "}
                      <span className="text-[var(--text-muted)]">
                        {petState.personality === "custom"
                          ? "当前使用自定义人设"
                          : companionPersonality.label}
                      </span>
                    </p>

                    {/* 4 Quick Companion Starter Prompt Chips */}
                    <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                      {companionStarters.map((prompt) => (
                        <button
                          key={prompt}
                          type="button"
                          onClick={() => void handleSend(prompt)}
                          className="px-3 py-1.5 rounded-full border border-[#D97757]/28 bg-[var(--bg-elevated)]/90 hover:bg-[var(--accent-soft)] hover:border-[#D97757]/55 text-xs text-[var(--text-primary)] transition-all cursor-pointer shadow-2xs"
                        >
                          「{prompt}」
                        </button>
                      ))}
                    </div>
                  </div>

                  {renderBottomComposer(true)}
                  {errorBanner && (
                    <div className="mt-4 w-full max-w-[680px] p-3 rounded-xl bg-red-500/8 border border-red-500/25 text-xs text-red-500 dark:text-red-400 flex items-center justify-between gap-3">
                      <span className="min-w-0 break-words">{errorBanner}</span>
                      <div className="flex items-center gap-2 shrink-0">
                        {lastUserPrompt && (
                          <button
                            onClick={() => handleSend(lastUserPrompt)}
                            className="px-2 py-0.5 rounded bg-red-500/15 hover:bg-red-500/25 font-medium cursor-pointer"
                          >
                            重试
                          </button>
                        )}
                        <button
                          onClick={() => setShowSettings(true)}
                          className="underline font-medium cursor-pointer"
                        >
                          打开设置
                        </button>
                        <button
                          onClick={() => setErrorBanner(null)}
                          className="p-0.5 rounded hover:bg-red-500/15 cursor-pointer"
                          title="关闭"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                /* CALM CENTERED NEW CHAT */
                <div className="flex-1 flex flex-col items-center justify-center px-6 -mt-8">
                  <div className="flex items-center gap-3.5 mb-6">
                    <img
                      src="/agent-logo.png"
                      alt="AI Agent Logo"
                      className="w-10 h-10 rounded-xl shadow-md object-cover ring-1 ring-black/10 dark:ring-white/15"
                    />
                    <h1 className="font-editorial text-[24px] font-normal tracking-[-0.02em] text-[var(--text-primary)]">
                      {greetingText}
                    </h1>
                  </div>

                  {renderBottomComposer(true)}
                  {errorBanner && (
                    <div className="mt-4 w-full max-w-[680px] p-3 rounded-xl bg-red-500/8 border border-red-500/25 text-xs text-red-500 dark:text-red-400 flex items-center justify-between gap-3">
                      <span className="min-w-0 break-words">{errorBanner}</span>
                      <div className="flex items-center gap-2 shrink-0">
                        {lastUserPrompt && (
                          <button
                            onClick={() => handleSend(lastUserPrompt)}
                            className="px-2 py-0.5 rounded bg-red-500/15 hover:bg-red-500/25 font-medium cursor-pointer"
                          >
                            重试
                          </button>
                        )}
                        <button
                          onClick={() => setShowSettings(true)}
                          className="underline font-medium cursor-pointer"
                        >
                          打开设置
                        </button>
                        <button
                          onClick={() => setErrorBanner(null)}
                          className="p-0.5 rounded hover:bg-red-500/15 cursor-pointer"
                          title="关闭"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )
            ) : (
              /* EXACT 1:1 CLAUDE DESKTOP CONVERSATION STREAM */
              <>
              <div
                ref={scrollBoxRef}
                onScroll={() => {
                  const el = scrollBoxRef.current;
                  if (!el) return;
                  const curTop = el.scrollTop;
                  const prevTop = prevScrollTopRef.current;
                  prevScrollTopRef.current = curTop;
                  const dist = el.scrollHeight - curTop - el.clientHeight;
                  if (curTop < prevTop - 2) {
                    userScrolledUpRef.current = true;
                  } else if (dist <= 28) {
                    userScrolledUpRef.current = false;
                  }
                  setShowScrollBtn(dist > 140);
                }}
                className="flex-1 overflow-y-auto px-6"
              >
                <div className="max-w-[760px] mx-auto py-7 space-y-6">
                  {(() => {
                    type StreamItem =
                      | { kind: "user"; msg: Message }
                      | { kind: "assistant_turn"; id: string; steps: Message[] };

                    const streamItems: StreamItem[] = [];
                    for (const msg of messages) {
                      const onlyToolResults =
                        msg.role === "user" &&
                        msg.blocks.every((b) => b.type === "tool_result");
                      if (onlyToolResults) continue;
                      const isHiddenMemorySummary =
                        msg.role === "assistant" &&
                        msg.blocks.every(
                          (b) =>
                            b.type === "text" &&
                            b.text.trimStart().startsWith("<eternal_memory_summary>")
                        );
                      if (isHiddenMemorySummary) continue;

                      if (msg.role === "user") {
                        streamItems.push({ kind: "user", msg });
                      } else {
                        const prev = streamItems[streamItems.length - 1];
                        if (prev && prev.kind === "assistant_turn") {
                          prev.steps.push(msg);
                          prev.id = msg.id;
                        } else {
                          streamItems.push({
                            kind: "assistant_turn",
                            id: msg.id,
                            steps: [msg],
                          });
                        }
                      }
                    }

                    const extractStepToolBlocks = (step: Message) =>
                      step.blocks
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
                          const res = toolResultById.get(b.id);
                          return {
                            id: b.id,
                            name: b.name,
                            input: b.input,
                            output: res?.content,
                            isError: res?.isError,
                            imageBase64: res?.imageBase64,
                          };
                        });

                    // If currently streaming and the last persisted item is an assistant_turn
                    // belonging to this same active turn, carry its screenshots & slides into the live galleries
                    const lastItem = streamItems[streamItems.length - 1];
                    const activeTurnPersistedShots: {
                      label: string;
                      base64: string;
                    }[] = [];
                    const activeTurnPersistedSlides = new Map<
                      number,
                      InlineSlidePreviewItem
                    >();
                    if (streaming && lastItem?.kind === "assistant_turn") {
                      for (const st of lastItem.steps) {
                        const tbs = extractStepToolBlocks(st);
                        for (const tb of tbs) {
                          if (tb.imageBase64) {
                            activeTurnPersistedShots.push({
                              label: friendlyToolName(tb.name, tb.input),
                              base64: tb.imageBase64,
                            });
                          }
                        }
                        for (const sl of extractInlineSlidePreviews(tbs)) {
                          activeTurnPersistedSlides.set(sl.slideIndex, sl);
                        }
                      }
                    }

                    return (
                      <>
                        {streamItems.map((item, itemIdx) => {
                          if (item.kind === "user") {
                            const msg = item.msg;
                            const plain = msg.blocks
                              .filter(
                                (b): b is { type: "text"; text: string } =>
                                  b.type === "text"
                              )
                              .map((b) => b.text)
                              .join("\n");
                            const isEditing = editingMsgId === msg.id;

                            return (
                              <div
                                key={msg.id}
                                className="group flex flex-col items-end"
                              >
                                <div
                                  style={{
                                    fontSize: "var(--chat-font-size)",
                                    fontFamily: "var(--chat-font-family)",
                                  }}
                                  className={`${
                                    isEditing ? "w-full max-w-[92%]" : "max-w-[82%]"
                                  } rounded-2xl bg-[#F3F2EE] dark:bg-[var(--bg-subtle)] px-4 py-2.5 leading-[1.64]`}
                                >
                                  {isEditing ? (
                                    <div className="space-y-2 w-full">
                                      <textarea
                                        rows={3}
                                        value={editingText}
                                        onChange={(e) =>
                                          setEditingText(e.target.value)
                                        }
                                        className="w-full bg-[var(--bg-elevated)] p-2 rounded-lg border border-[var(--border-subtle)] text-sm outline-none"
                                      />
                                      <div className="flex justify-end gap-2 text-xs">
                                        <button
                                          onClick={() => setEditingMsgId(null)}
                                          className="px-2.5 py-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
                                        >
                                          取消
                                        </button>
                                        <button
                                          onClick={() =>
                                            handleEditAndRegenerate(msg.id)
                                          }
                                          className="px-3 py-1 rounded bg-[var(--text-primary)] text-[var(--bg-main)] cursor-pointer"
                                        >
                                          保存并重发
                                        </button>
                                      </div>
                                    </div>
                                  ) : (
                                    (() => {
                                      const userImages = msg.blocks
                                        .filter(
                                          (
                                            b
                                          ): b is {
                                            type: "image";
                                            media_type: string;
                                            data_base64: string;
                                          } =>
                                            b.type === "image" &&
                                            Boolean(b.data_base64)
                                        )
                                        .map((b, idx) => ({
                                          label: `附件图片 #${idx + 1}`,
                                          base64: b.data_base64,
                                          mediaType: b.media_type,
                                        }));
                                      const userTexts = msg.blocks.filter(
                                        (b): b is { type: "text"; text: string } =>
                                          b.type === "text"
                                      );
                                      return (
                                        <>
                                          {userImages.length > 0 && (
                                            <div className="mb-1.5">
                                              <ComputerUseCard
                                                screenshots={userImages}
                                                title="已附加图片"
                                                variant="images"
                                                onLightboxChange={
                                                  setAnyLightboxOpen
                                                }
                                              />
                                            </div>
                                          )}
                                          {userTexts.map((b, i) => (
                                            <p
                                              key={i}
                                              className="whitespace-pre-wrap"
                                            >
                                              {b.text}
                                            </p>
                                          ))}
                                        </>
                                      );
                                    })()
                                  )}
                                </div>
                                {!isEditing && plain && (
                                  <div className="flex items-center gap-1.5 mt-1.5 pr-1 text-[11px] text-[var(--text-muted)] opacity-75 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                                    <span>
                                      {formatRelativeTime(msg.created_at)}
                                    </span>
                                    <button
                                      onClick={() => handleSend(plain)}
                                      className="p-1 rounded hover:text-[var(--text-primary)] cursor-pointer"
                                      title="重新发送"
                                    >
                                      <RotateCw className="w-3.5 h-3.5" />
                                    </button>
                                    <button
                                      onClick={() => {
                                        setEditingMsgId(msg.id);
                                        setEditingText(plain);
                                      }}
                                      className="p-1 rounded hover:text-[var(--text-primary)] cursor-pointer"
                                      title="编辑并重新生成"
                                    >
                                      <Edit3 className="w-3.5 h-3.5" />
                                    </button>
                                    <button
                                      onClick={() => {
                                        navigator.clipboard
                                          ?.writeText(plain)
                                          .catch(() => {});
                                        setCopiedMsgId(msg.id);
                                        setTimeout(
                                          () => setCopiedMsgId(null),
                                          1500
                                        );
                                      }}
                                      className="p-1 rounded hover:text-[var(--text-primary)] cursor-pointer"
                                      title="复制"
                                    >
                                      {copiedMsgId === msg.id ? (
                                        <Check className="w-3.5 h-3.5 text-emerald-600" />
                                      ) : (
                                        <Copy className="w-3.5 h-3.5" />
                                      )}
                                    </button>
                                  </div>
                                )}
                              </div>
                            );
                          }

                          // Unified multi-step Assistant Turn — cohesive Claude Desktop trace
                          const { steps } = item;
                          const finalStep = steps[steps.length - 1];
                          const isContinuingIntoStream =
                            Boolean(streaming) &&
                            itemIdx === streamItems.length - 1;

                          const turnScreenshots: {
                            label: string;
                            base64: string;
                          }[] = [];
                          const turnSlidesByIdx = new Map<
                            number,
                            InlineSlidePreviewItem
                          >();
                          const turnTextParts: string[] = [];
                          let totalOutputTokens = 0;
                          let lastInputTokens = 0;
                          let totalCacheReadTokens = 0;
                          let totalInputTokensForCache = 0;
                          let hasComputerUseShot = false;

                          const renderedSteps = steps.map((step) => {
                            const thinkingBlocks = step.blocks.filter(
                              (b): b is { type: "thinking"; thinking: string } =>
                                b.type === "thinking" && Boolean(b.thinking)
                            );
                            const toolBlocks = extractStepToolBlocks(step);
                            for (const tb of toolBlocks) {
                              if (tb.imageBase64) {
                                if (tb.name === "computer_use") {
                                  hasComputerUseShot = true;
                                }
                                turnScreenshots.push({
                                  label: friendlyToolName(tb.name, tb.input),
                                  base64: tb.imageBase64,
                                });
                              }
                            }
                            for (const sl of extractInlineSlidePreviews(toolBlocks)) {
                              turnSlidesByIdx.set(sl.slideIndex, sl);
                            }
                            const stepText = step.blocks
                              .filter(
                                (b): b is { type: "text"; text: string } =>
                                  b.type === "text"
                              )
                              .map((b) => b.text)
                              .join("\n");
                            if (stepText.trim()) {
                              turnTextParts.push(stepText.trim());
                            }
                            if (step.usage) {
                              totalOutputTokens += step.usage.output_tokens;
                              if (step.usage.input_tokens > 0) {
                                lastInputTokens = step.usage.input_tokens;
                              }
                              totalCacheReadTokens +=
                                step.usage.cache_read_tokens ?? 0;
                              totalInputTokensForCache +=
                                step.usage.input_tokens +
                                (step.usage.cache_read_tokens ?? 0);
                            }

                            return (
                              <div key={step.id} className="space-y-1">
                                {thinkingBlocks.map((tb, idx) => (
                                  <MinimalThinkingRow
                                    key={idx}
                                    thinking={tb.thinking}
                                  />
                                ))}

                                {toolBlocks.length > 0 && (
                                  <GroupedToolsRow
                                    tools={toolBlocks}
                                    onLightboxChange={setAnyLightboxOpen}
                                  />
                                )}

                                {stepText && (
                                  <MarkdownView
                                    content={stepText}
                                    onOpenAsArtifact={handleOpenCodeAsArtifact}
                                  />
                                )}
                              </div>
                            );
                          });

                          const turnSlides = Array.from(
                            turnSlidesByIdx.values()
                          ).sort((a, b) => a.slideIndex - b.slideIndex);

                          const copyableText = turnTextParts.join("\n\n");
                          const feedback = msgFeedback[finalStep.id];
                          const isSpeaking = speakingMsgId === finalStep.id;
                          const containsLastAssistant = steps.some(
                            (s) => s.id === lastAssistantMsgId
                          );

                          return (
                            <div key={item.id} className="group space-y-2">
                              {renderedSteps}

                              {/* Unified turn-level horizontal slide gallery */}
                              {!isContinuingIntoStream &&
                                turnSlides.length > 0 && (
                                  <InlineSlidePreviewStrip
                                    slides={turnSlides}
                                    onOpenPptWorkbench={openPptWorkbench}
                                    onLightboxChange={setAnyLightboxOpen}
                                  />
                                )}

                              {/* Unified turn-level horizontal screenshot gallery */}
                              {!isContinuingIntoStream &&
                                turnScreenshots.length > 0 && (
                                  <ComputerUseCard
                                    screenshots={turnScreenshots}
                                    title={
                                      hasComputerUseShot
                                        ? "计算机使用"
                                        : "截图结果"
                                    }
                                    onLightboxChange={setAnyLightboxOpen}
                                  />
                                )}

                              {containsLastAssistant &&
                                !streaming &&
                                (() => {
                                  const sid = activeSession?.id ?? "";
                                  const scratchIds = new Set([
                                    `docx-${sid}`,
                                    `xlsx-${sid}`,
                                    `pptx-${sid}`,
                                    `wb-${sid}`,
                                  ]);
                                  const visibleArts = artifacts.filter(
                                    (art) => !scratchIds.has(art.id)
                                  );
                                  if (visibleArts.length === 0) return null;
                                  return (
                                    <div className="pt-1.5 space-y-2">
                                      {visibleArts.map((art) => {
                                        const { label, Icon, color } =
                                          artifactKindMeta(art.kind);
                                        const isActive =
                                          workbenchOpen &&
                                          activeArtifactId === art.id;
                                        const isDesign = art.kind === "design";
                                        const designCount = isDesign
                                          ? countDesignArtboards(art.content)
                                          : 0;
                                        const designTitles = isDesign
                                          ? extractDesignArtboardTitles(art.content, 4)
                                          : [];
                                        return (
                                          <button
                                            key={art.id}
                                            onClick={() => {
                                              setActiveArtifactId(art.id);
                                              setArtifactSelectNonce(
                                                (n) => n + 1
                                              );
                                              setWorkbenchOpen(true);
                                            }}
                                            className={`group/art w-full max-w-md flex items-center gap-3 px-3.5 py-2.5 rounded-2xl border text-left transition-all cursor-pointer ${
                                              isDesign
                                                ? isActive
                                                  ? "border-violet-400/70 bg-violet-500/12 dark:bg-violet-500/18 shadow-2xs"
                                                  : "border-violet-300/60 dark:border-violet-500/35 bg-violet-50/90 dark:bg-violet-950/35 hover:border-violet-400/80 hover:bg-violet-100/70 dark:hover:bg-violet-950/50"
                                                : isActive
                                                ? "border-[var(--accent)]/60 bg-[var(--accent-soft)]/50 shadow-2xs"
                                                : "border-[var(--border-subtle)] bg-[var(--bg-card)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]/70"
                                            }`}
                                          >
                                            <div
                                              className={`w-9 h-9 rounded-xl border flex items-center justify-center shrink-0 ${
                                                isDesign
                                                  ? "bg-violet-100/90 dark:bg-violet-900/50 border-violet-300/60 dark:border-violet-500/40"
                                                  : "bg-[var(--bg-elevated)] border-[var(--border-subtle)]"
                                              }`}
                                            >
                                              <Icon
                                                className={`w-4 h-4 ${color}`}
                                              />
                                            </div>
                                            <div className="min-w-0 flex-1">
                                              <div className="text-[13.5px] font-medium text-[var(--text-primary)] truncate">
                                                {art.title}
                                              </div>
                                              <div className="text-[11px] text-[var(--text-muted)] truncate">
                                                {isDesign
                                                  ? `Orrery Design · ${designCount} 张画板${
                                                      designTitles.length > 0
                                                        ? ` · ${designTitles.join(" / ")}`
                                                        : ""
                                                    }`
                                                  : label}
                                              </div>
                                            </div>
                                            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-medium bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[var(--text-secondary)] group-hover/art:text-[var(--text-primary)] shrink-0">
                                              <span>
                                                v{art.version} · 点击查看
                                              </span>
                                              <ChevronRight className="w-3 h-3" />
                                            </span>
                                          </button>
                                        );
                                      })}
                                    </div>
                                  );
                                })()}

                              {/* Single unified 1:1 Claude Desktop 5-icon footer per turn */}
                              {!isContinuingIntoStream && (
                                <div className="pt-1 flex items-center gap-1 text-[11px] text-[var(--text-muted)]">
                                  {copyableText && (
                                    <>
                                      <button
                                        onClick={() => {
                                          navigator.clipboard
                                            ?.writeText(copyableText)
                                            .catch(() => {});
                                          setCopiedMsgId(finalStep.id);
                                          setTimeout(
                                            () => setCopiedMsgId(null),
                                            1500
                                          );
                                        }}
                                        className="p-1.5 rounded-md hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer transition-colors"
                                        title="复制"
                                      >
                                        {copiedMsgId === finalStep.id ? (
                                          <Check className="w-3.5 h-3.5 text-emerald-600" />
                                        ) : (
                                          <Copy className="w-3.5 h-3.5" />
                                        )}
                                      </button>
                                      <button
                                        onClick={() =>
                                          handleReadAloud(
                                            finalStep.id,
                                            copyableText
                                          )
                                        }
                                        className={`p-1.5 rounded-md hover:bg-[var(--bg-hover)] cursor-pointer transition-colors ${
                                          isSpeaking
                                            ? "text-[var(--accent)]"
                                            : "hover:text-[var(--text-primary)]"
                                        }`}
                                        title={
                                          isSpeaking ? "停止朗读" : "语音朗读"
                                        }
                                      >
                                        {isSpeaking ? (
                                          <VolumeX className="w-3.5 h-3.5" />
                                        ) : (
                                          <Volume2 className="w-3.5 h-3.5" />
                                        )}
                                      </button>
                                    </>
                                  )}
                                  <button
                                    onClick={() =>
                                      setMsgFeedback((prev) => ({
                                        ...prev,
                                        [finalStep.id]:
                                          prev[finalStep.id] === "up"
                                            ? undefined
                                            : "up",
                                      }))
                                    }
                                    className={`p-1.5 rounded-md hover:bg-[var(--bg-hover)] cursor-pointer transition-colors ${
                                      feedback === "up"
                                        ? "text-[var(--accent)]"
                                        : "hover:text-[var(--text-primary)]"
                                    }`}
                                    title="赞同回答"
                                  >
                                    <ThumbsUp className="w-3.5 h-3.5" />
                                  </button>
                                  <button
                                    onClick={() =>
                                      setMsgFeedback((prev) => ({
                                        ...prev,
                                        [finalStep.id]:
                                          prev[finalStep.id] === "down"
                                            ? undefined
                                            : "down",
                                      }))
                                    }
                                    className={`p-1.5 rounded-md hover:bg-[var(--bg-hover)] cursor-pointer transition-colors ${
                                      feedback === "down"
                                        ? "text-[var(--accent)]"
                                        : "hover:text-[var(--text-primary)]"
                                    }`}
                                    title="需要改进"
                                  >
                                    <ThumbsDown className="w-3.5 h-3.5" />
                                  </button>
                                  <button
                                    onClick={() =>
                                      handleRegenerateAssistant(steps[0].id)
                                    }
                                    className="p-1.5 rounded-md hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer transition-colors"
                                    title="重新生成"
                                  >
                                    <RotateCw className="w-3.5 h-3.5" />
                                  </button>
                                  {totalOutputTokens > 0 && (
                                    <span className="ml-2 text-[11px] text-[var(--text-muted)] inline-flex items-center gap-1.5 flex-wrap">
                                      <span>
                                        {finalStep.model}
                                        {steps.length > 1
                                          ? ` · 共 ${steps.length} 步`
                                          : ""}
                                        {" · "}输入 {lastInputTokens} / 输出{" "}
                                        {totalOutputTokens}
                                      </span>
                                      {totalCacheReadTokens > 0 &&
                                        totalInputTokensForCache > 0 && (
                                          <span
                                            className="px-1.5 py-0.2 rounded-full bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 text-[10px]"
                                            title={`KV-Cache 复用 ${totalCacheReadTokens} tokens`}
                                          >
                                            KV缓存{" "}
                                            {Math.min(
                                              99,
                                              Math.round(
                                                (totalCacheReadTokens /
                                                  totalInputTokensForCache) *
                                                  100
                                              )
                                            )}
                                            %
                                          </span>
                                        )}
                                    </span>
                                  )}
                                </div>
                              )}
                            </div>
                          );
                        })}

                        {/* Live Streaming Turn — zero-gap instant response feedback */}
                        {streaming &&
                          (() => {
                            const liveNewShots = streaming.tools
                              .filter((t) => t.imageBase64)
                              .map((t) => ({
                                label: friendlyToolName(t.name, t.input),
                                base64: t.imageBase64!,
                              }));
                            const combinedLiveShots = [
                              ...activeTurnPersistedShots,
                              ...liveNewShots,
                            ];
                            const liveSlidesMap = new Map(
                              activeTurnPersistedSlides
                            );
                            for (const sl of extractInlineSlidePreviews(
                              streaming.tools
                            )) {
                              liveSlidesMap.set(sl.slideIndex, sl);
                            }
                            const liveSlidePreviews = Array.from(
                              liveSlidesMap.values()
                            ).sort((a, b) => a.slideIndex - b.slideIndex);
                            const isStillThinking =
                              !streaming.text &&
                              streaming.tools.length === 0 &&
                              !streaming.toolProgress;
                            const isWaitingFirstToken =
                              !streaming.thinking &&
                              !streaming.text &&
                              streaming.tools.length === 0 &&
                              !streaming.toolProgress;
                            const harnessMeta = streaming.harnessStatus
                              ? harnessKindMeta(streaming.harnessStatus.kind)
                              : null;
                            return (
                              <div className="space-y-1.5">
                                {streaming.harnessStatus && harnessMeta && (
                                  <div className="pb-1">
                                    <button
                                      onClick={() => {
                                        setShowChecklistDrawer(true);
                                        setActivityDrawerTab("trajectory");
                                      }}
                                      className={`inline-flex items-center gap-1.5 max-w-full px-2.5 py-1 rounded-full border text-[11.5px] font-medium transition-opacity hover:opacity-90 cursor-pointer ${harnessMeta.pillClass}`}
                                      title="点击查看完整 Harness 执行轨迹"
                                    >
                                      <span className="shrink-0">
                                        {harnessMeta.glyph}
                                      </span>
                                      {streaming.harnessStatus.step > 0 && (
                                        <span className="shrink-0">
                                          第 {streaming.harnessStatus.step} 步
                                        </span>
                                      )}
                                      {streaming.harnessStatus.step > 0 && (
                                        <span className="opacity-50 shrink-0">
                                          ·
                                        </span>
                                      )}
                                      <span className="truncate">
                                        {streaming.harnessStatus.summary ||
                                          harnessMeta.label}
                                      </span>
                                    </button>
                                  </div>
                                )}
                                {isWaitingFirstToken && (
                                  <div className="inline-flex items-center gap-2 py-1 text-[13px] text-[var(--text-muted)]">
                                    <ClaudeStarburst className="w-4 h-4 animate-spin" />
                                    <span className="animate-pulse">
                                      正在思考...
                                    </span>
                                  </div>
                                )}
                                {streaming.thinking && (
                                  <MinimalThinkingRow
                                    thinking={streaming.thinking}
                                    isStreaming={isStillThinking}
                                    startedAt={streaming.startedAt}
                                  />
                                )}
                                {streaming.tools.length > 0 && (
                                  <GroupedToolsRow
                                    tools={streaming.tools}
                                    live
                                    onLightboxChange={setAnyLightboxOpen}
                                  />
                                )}
                                {liveSlidePreviews.length > 0 && (
                                  <InlineSlidePreviewStrip
                                    slides={liveSlidePreviews}
                                    onOpenPptWorkbench={openPptWorkbench}
                                    onLightboxChange={setAnyLightboxOpen}
                                  />
                                )}
                                {combinedLiveShots.length > 0 && (
                                  <ComputerUseCard
                                    screenshots={combinedLiveShots}
                                    activeStatus="实时操控中"
                                    onLightboxChange={setAnyLightboxOpen}
                                  />
                                )}
                                {pendingApproval && (
                                  <ApprovalCard
                                    req={pendingApproval}
                                    onResolve={async (decision) => {
                                      const id = pendingApproval.approval_id;
                                      setPendingApproval(null);
                                      if (isTauriRuntime()) {
                                        await api.resolveApproval(id, decision);
                                        emit("approval-resolved", {
                                          approval_id: id,
                                        }).catch(() => {});
                                      }
                                    }}
                                  />
                                )}
                                {streaming.text ? (
                                  <MarkdownView
                                    content={streaming.text}
                                    isStreaming
                                    onOpenAsArtifact={handleOpenCodeAsArtifact}
                                  />
                                ) : !isWaitingFirstToken &&
                                  !streaming.toolProgress ? (
                                  <span className="inline-block w-2 h-4 bg-[var(--accent)] animate-pulse rounded-xs" />
                                ) : null}
                                {streaming.toolProgress ? (
                                  <ArtifactStreamCard
                                    id={streaming.toolProgress.id}
                                    toolName={streaming.toolProgress.name}
                                    fallbackLabel={friendlyToolName(
                                      streaming.toolProgress.name
                                    )}
                                    bytes={streaming.toolProgress.bytes}
                                    lines={streaming.toolProgress.lines}
                                    targetLabel={streaming.toolProgress.targetLabel}
                                    onOpenWorkbench={() => {
                                      setWorkbenchOpen(true);
                                      const curSid = activeSessionIdRef.current;
                                      if (curSid) {
                                        updateSessionStreaming(curSid, (prev) =>
                                          prev?.toolProgress
                                            ? {
                                                ...prev,
                                                toolProgress: {
                                                  ...prev.toolProgress,
                                                  focusCount:
                                                    (prev.toolProgress
                                                      .focusCount ?? 0) + 1,
                                                },
                                              }
                                            : prev
                                        );
                                      }
                                    }}
                                  />
                                ) : streaming.text ? (
                                  <StreamingHeartbeatRow
                                    startedAt={streaming.startedAt}
                                    textLength={streaming.text.length}
                                    hasRunningTool={streaming.tools.some(
                                      (t) => t.output === undefined
                                    )}
                                  />
                                ) : null}
                              </div>
                            );
                          })()}
                      </>
                    );
                  })()}

                  {errorBanner && (
                    <div className="p-3.5 rounded-xl bg-red-500/8 border border-red-500/25 text-xs text-red-500 dark:text-red-400 flex items-center justify-between gap-3">
                      <span className="min-w-0 break-words">{errorBanner}</span>
                      <div className="flex items-center gap-2 shrink-0">
                        {lastUserPrompt && (
                          <button
                            onClick={() => handleSend(lastUserPrompt)}
                            className="px-2 py-0.5 rounded bg-red-500/15 hover:bg-red-500/25 font-medium cursor-pointer"
                          >
                            重试
                          </button>
                        )}
                        <button
                          onClick={() => setShowSettings(true)}
                          className="underline font-medium cursor-pointer"
                        >
                          打开设置
                        </button>
                        <button
                          onClick={() => setErrorBanner(null)}
                          className="p-0.5 rounded hover:bg-red-500/15 cursor-pointer"
                          title="关闭"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  )}
                  <div ref={messagesEndRef} />
                </div>
              </div>

              <div className="px-6 pb-3 pt-1">
                {renderBottomComposer(false)}
              </div>
            </>
            );

            if (navView === "personal_agent") {
              return (
                <PersonalAgentView
                  pet={petState}
                  livePose={livePetPose}
                  isStreaming={Boolean(streaming)}
                  workbenchOpen={workbenchOpen}
                  memoryCount={memories.length}
                  memories={memories}
                  turnsCompleted={Math.max(
                    petState.total_tasks_completed,
                    messages.filter((m) => m.role === "assistant").length
                  )}
                  onPetChange={setPetState}
                  onOpenSanctuary={() => setShowPetModal(true)}
                  onOpenAvatarLibrary={() => navigateTo("avatars")}
                  onOpenMemory={() => setShowMemory(true)}
                  onOpenSyncSettings={() => {
                    setSettingsInitialTab("sync");
                    setShowSettings(true);
                  }}
                  onAskClipboardText={(prompt) => {
                    if (streaming) {
                      setComposerText(prompt);
                      requestAnimationFrame(() => composerRef.current?.focus());
                      showSteerNotice("当前回复进行中，已将剪贴板内容填入输入框");
                      return;
                    }
                    void handleSend(
                      prompt,
                      petState.personal_session_id ?? undefined
                    );
                  }}
                  onPrefillComposer={(text) => {
                    setComposerText(text);
                    requestAnimationFrame(() => composerRef.current?.focus());
                  }}
                  onMaintenanceDone={async () => {
                    const personalSid = petState.personal_session_id;
                    if (
                      isTauriRuntime() &&
                      personalSid &&
                      activeSessionIdRef.current === personalSid
                    ) {
                      try {
                        const fresh = await api.listMessages(personalSid);
                        if (activeSessionIdRef.current === personalSid) {
                          setMessages(fresh);
                        }
                      } catch {
                        // ignore refresh errors
                      }
                    }
                  }}
                  onRefreshMemories={refreshMemories}
                  onLocalAddMemory={(item) =>
                    setMemories((prev) => [item, ...prev])
                  }
                  onLocalDeleteMemory={(id) =>
                    setMemories((prev) => prev.filter((m) => m.id !== id))
                  }
                  onProactiveMessage={(msg) => {
                    if (
                      !activeSessionIdRef.current ||
                      msg.session_id === activeSessionIdRef.current
                    ) {
                      appendProactiveMessage(msg);
                    }
                  }}
                  onNotice={(msg, isErr) =>
                    isErr ? showToast(msg, true) : showSteerNotice(msg)
                  }
                >
                  {chatSurfaceNode}
                </PersonalAgentView>
              );
            }
            return chatSurfaceNode;
          })()}
        </main>

        {/* RESIZABLE RIGHT WORKBENCH */}
        {isChatSurface && workbenchOpen && activeSessionId && (
          <>
            <div
              onMouseDown={(e) => {
                e.preventDefault();
                setResizingSplit(true);
              }}
              className={`group/split w-2 -mx-0.5 cursor-col-resize flex items-center justify-center shrink-0 z-10 transition-colors ${
                resizingSplit ? "bg-[var(--accent)]/20" : "hover:bg-[var(--accent)]/15"
              }`}
              title="左右拖拽调整对话与工作台宽度"
            >
              <div
                className={`w-0.5 h-10 rounded-full transition-colors ${
                  resizingSplit
                    ? "bg-[var(--accent)]"
                    : "bg-[var(--border-subtle)] group-hover/split:bg-[var(--accent)]/70"
                }`}
              />
            </div>
            <section
              style={{ width: effectiveWorkbenchWidth }}
              className={`shrink-0 h-full min-w-[280px] ${
                resizingSplit ? "pointer-events-none select-none" : ""
              }`}
            >
              <Workbench
                sessionId={activeSessionId}
                workspaceDir={activeSession?.workspace_dir ?? null}
                artifacts={artifacts}
                activeArtifactId={activeArtifactId}
                artifactSelectNonce={artifactSelectNonce}
                browserForceNativeNonce={browserForceNativeNonce}
                pendingBrowserUrl={pendingBrowserUrl}
                streamingTool={streaming?.toolProgress ?? null}
                obscuredByModal={
                  anyModalOpen ||
                  shareMenuOpen ||
                  cuMenuOpen ||
                  sessionMenuOpen ||
                  showChecklistDrawer ||
                  resizingSplit ||
                  Boolean(exportToast) ||
                  Boolean(proactiveBanner) ||
                  anyLightboxOpen
                }
                onSelectArtifact={setActiveArtifactId}
                onArtifactSaved={handleWorkbenchArtifactSaved}
                onSurgicalEdit={handleWorkbenchSurgicalEdit}
                onClose={handleWorkbenchClose}
              />
            </section>
          </>
        )}
      </div>

      {/* MODALS */}
      {showCmdK && (
        <CommandPalette
          sessions={sessions}
          projects={projects}
          artifacts={allArtifacts}
          onSelectSession={(id) => {
            if (petState.personal_session_id && id === petState.personal_session_id) {
              navigateTo("personal_agent");
            } else {
              navigateTo("chat");
            }
            selectSession(id);
          }}
          onSelectProjects={() => navigateTo("projects")}
          onSelectArtifact={openArtifactInWorkbench}
          onClose={() => setShowCmdK(false)}
        />
      )}
      {showSettings && settings && (
        <SettingsModal
          settings={settings}
          initialTab={settingsInitialTab}
          uiPrefs={uiPrefs}
          onUpdateUiPrefs={setUiPrefs}
          sessionCount={sessions.length}
          onExportBackup={async () => {
            const payload = {
              exported_at: new Date().toISOString(),
              sessions,
              memories,
              projects,
              scheduled_tasks: scheduledTasks,
            };
            try {
              const res = await saveTextWithDialog({
                suggestedName: `orrery-backup-${new Date().toISOString().slice(0, 10)}`,
                extension: "json",
                filterLabel: "JSON 备份文件 (.json)",
                content: JSON.stringify(payload, null, 2),
                mime: "application/json;charset=utf-8",
              });
              if (res.cancelled) {
                return false;
              }
              showExportToast(`已导出备份 ${res.filename}`, { path: res.path });
              return true;
            } catch (e) {
              showExportToast(`导出备份失败：${String(e)}`, { isError: true });
              return false;
            }
          }}
          memories={memories}
          skills={skills}
          onRefreshMemories={async () => {
            if (isTauriRuntime()) setMemories(await api.listMemories());
          }}
          onRefreshSkills={async () => {
            if (isTauriRuntime()) {
              setSkills(await api.listSkills(activeSession?.workspace_dir));
            }
          }}
          onSyncCompleted={async () => {
            if (!isTauriRuntime()) return;
            const [
              freshSessions,
              freshMemories,
              freshPet,
              freshProjects,
              freshTasks,
              freshSkills,
              freshSettings,
              freshClientUi,
            ] = await Promise.all([
              api.listSessions().catch(() => null),
              api.listMemories().catch(() => null),
              api.getPetState().catch(() => null),
              api.listProjects().catch(() => null),
              api.listScheduledTasks().catch(() => null),
              api.listSkills(activeSession?.workspace_dir).catch(() => null),
              api.getSettings().catch(() => null),
              api.getClientUiState().catch(() => null),
            ]);
            if (freshSessions) setSessions(freshSessions);
            if (freshMemories) setMemories(freshMemories);
            if (freshPet) setPetState(freshPet);
            if (freshProjects) setProjects(freshProjects);
            if (freshTasks) setScheduledTasks(freshTasks);
            if (freshSkills) setSkills(freshSkills);
            if (freshSettings) setSettings(freshSettings);
            if (freshClientUi) applyHydratedClientUiState(freshClientUi);
            const currentSid =
              activeSessionIdRef.current ?? freshPet?.personal_session_id ?? null;
            if (
              navViewRef.current === "personal_agent" &&
              freshPet?.personal_session_id &&
              activeSessionIdRef.current !== freshPet.personal_session_id
            ) {
              selectSession(freshPet.personal_session_id);
            } else if (currentSid) {
              Promise.all([
                api.listMessages(currentSid).catch(() => null),
                api.listArtifacts(currentSid).catch(() => null),
                api.getSessionChecklist(currentSid).catch(() => null),
                api.getSessionTrajectory(currentSid, 120).catch(() => null),
              ]).then(([freshMsgs, freshArts, freshChecklist, freshTrajectory]) => {
                if (activeSessionIdRef.current === currentSid) {
                  if (freshMsgs) setMessages(freshMsgs);
                  if (freshArts) setArtifacts(freshArts);
                  if (freshChecklist) setChecklist(freshChecklist);
                  if (freshTrajectory) setTrajectory(freshTrajectory);
                }
              });
            }
          }}
          onLocalToggleSkill={(id, enabled) =>
            setSkills((prev) =>
              prev.map((s) => (s.id === id ? { ...s, enabled } : s))
            )
          }
          onOpenMemoryStudio={() => setShowMemory(true)}
          onOpenSkillsStudio={() => setShowSkills(true)}
          onSave={async (next) => {
            if (isTauriRuntime()) {
              await api.saveSettings(next);
              const [updatedCatalog, updatedAcps] = await Promise.all([
                api.getModelCatalog(),
                api.listAcpHarnesses().catch(() => acpHarnesses),
              ]);
              setCatalog(updatedCatalog);
              setAcpHarnesses(updatedAcps);
            } else {
              const localCatalog: ModelDescriptor[] = [];
              (["anthropic", "openai", "gemini"] as ProviderKind[]).forEach(
                (prov) => {
                  next[prov].custom_models.forEach((m) => {
                    localCatalog.push({
                      id: m,
                      provider: prov,
                      display_name: m,
                      subtitle: "已配置模型",
                      context_window: 128000,
                      supports_thinking: true,
                      supports_vision: true,
                      supports_tools: true,
                      supports_computer_use: true,
                    });
                  });
                }
              );
              if (localCatalog.length > 0) setCatalog(localCatalog);
            }
            const prevTheme = settings?.theme;
            setSettings(next);
            document.documentElement.classList.toggle(
              "dark",
              next.theme === "dark"
            );
            if (isTauriRuntime() && next.theme !== prevTheme) {
              emit("theme-changed", { theme: next.theme }).catch(() => {});
            }
          }}
          onClose={() => {
            setShowSettings(false);
            setSettingsInitialTab("providers");
          }}
        />
      )}
      {showMemory && (
        <MemoryModal
          memories={memories}
          onRefresh={async () => {
            if (isTauriRuntime()) setMemories(await api.listMemories());
          }}
          onLocalAdd={(item) => setMemories((prev) => [item, ...prev])}
          onLocalDelete={(id) =>
            setMemories((prev) => prev.filter((m) => m.id !== id))
          }
          onClose={() => setShowMemory(false)}
        />
      )}
      {showSkills && (
        <SkillsModal
          skills={skills}
          onRefresh={async () => {
            if (isTauriRuntime()) {
              setSkills(await api.listSkills(activeSession?.workspace_dir));
            }
          }}
          onLocalToggle={(id, enabled) =>
            setSkills((prev) =>
              prev.map((s) => (s.id === id ? { ...s, enabled } : s))
            )
          }
          onLocalCreate={(skill) => setSkills((prev) => [skill, ...prev])}
          onClose={() => setShowSkills(false)}
        />
      )}
      {showPetModal && (
        <PetSanctuaryModal
          pet={petState}
          livePose={livePetPose}
          onPetChange={setPetState}
          onOpenPersonalSession={openPersonalAgentStudio}
          onOpenAvatarLibrary={() => {
            setShowPetModal(false);
            navigateTo("avatars");
          }}
          onClose={() => setShowPetModal(false)}
        />
      )}
      {proactiveBanner && navView !== "personal_agent" && (
        <div className="fixed bottom-5 right-5 z-50 w-[320px] max-w-[calc(100vw-2rem)] rounded-2xl border border-[#D97757]/30 bg-[var(--bg-elevated)]/96 backdrop-blur-md shadow-[0_12px_32px_rgba(24,20,16,0.16)] p-3 flex items-start gap-2.5">
          <button
            type="button"
            onClick={() => {
              setProactiveBanner(null);
              void openPersonalAgentStudio();
            }}
            className="flex items-start gap-2.5 flex-1 min-w-0 text-left cursor-pointer group"
            title="点击进入私人伴侣查看消息"
          >
            <div className="w-8 h-8 rounded-full bg-[var(--accent-soft)] border border-[#D97757]/25 flex items-center justify-center shrink-0 overflow-hidden mt-0.5">
              <PetAvatar
                pet={petState}
                pose="happy"
                size={30}
                animate={false}
              />
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-[12px] font-semibold text-[var(--text-primary)] group-hover:text-[var(--accent)] transition-colors truncate">
                「{proactiveBanner.senderName} 发来了一条消息」
              </div>
              <div className="text-[11.5px] text-[var(--text-secondary)] line-clamp-2 leading-snug mt-0.5">
                {proactiveBanner.preview}
              </div>
              <div className="text-[10.5px] font-medium text-[#D97757] mt-1">
                去看看 →
              </div>
            </div>
          </button>
          <button
            type="button"
            onClick={() => setProactiveBanner(null)}
            className="p-1 rounded-lg hover:bg-[var(--bg-hover)] text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-colors cursor-pointer shrink-0"
            title="关闭提示"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
      {exportToast && (
        <div
          className={`fixed top-12 right-5 z-50 max-w-md px-3.5 py-2 rounded-xl border shadow-xl text-xs flex items-center gap-2.5 ${
            exportToast.isError
              ? "bg-[var(--bg-elevated)] border-red-500/35 text-red-600 dark:text-red-400"
              : "bg-[var(--bg-elevated)] border-emerald-500/35 text-[var(--text-primary)]"
          }`}
        >
          {exportToast.isError ? (
            <AlertCircle className="w-4 h-4 shrink-0 text-red-500" />
          ) : (
            <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-500" />
          )}
          <span className="truncate">{exportToast.message}</span>
          {exportToast.path && isTauriRuntime() && (
            <button
              type="button"
              onClick={() =>
                api.revealInFinder(exportToast.path!).catch(() => {})
              }
              className="px-2 py-0.5 rounded-md bg-[var(--bg-subtle)] hover:bg-[var(--bg-hover)] text-[var(--accent)] font-medium shrink-0 cursor-pointer"
            >
              在访达中显示
            </button>
          )}
          <button
            type="button"
            onClick={() => setExportToast(null)}
            className="p-0.5 rounded hover:bg-[var(--bg-hover)] text-[var(--text-muted)] cursor-pointer shrink-0"
            title="关闭"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}

export default App;
