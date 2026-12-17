import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowUpRight,
  BookOpen,
  Brain,
  CheckCircle2,
  Cloud,
  Database,
  Download,
  Globe,
  KeyRound,
  Keyboard,
  Loader2,
  Monitor,
  Moon,
  Plug,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Tag,
  Trash2,
  Wrench,
  X,
  Zap,
} from "lucide-react";
import { api, isTauriRuntime } from "../api";
import type {
  AcpHarnessConfig,
  AcpHarnessDescriptor,
  AcpInitializeInfo,
  AppSettings,
  ComputerUseDoctorStatus,
  ComputerUseMode,
  ComputerUseWindowInfo,
  DreamCandidate,
  DreamDiaryEntry,
  DreamSweepReport,
  McpServerConfig,
  McpToolInfo,
  MemoryItem,
  ProviderKind,
  SearchConfig,
  SearchEngineKind,
  SkillDescriptor,
} from "../types";

type SkillCategory = "all" | "deai" | "design" | "coding" | "office" | "custom";

const SKILL_CATEGORY_TABS: { id: SkillCategory; label: string }[] = [
  { id: "all", label: "全部" },
  { id: "deai", label: "去 AI 味" },
  { id: "design", label: "设计" },
  { id: "coding", label: "编码" },
  { id: "office", label: "办公与效率" },
  { id: "custom", label: "自定义" },
];

function classifySkillCategory(skill: SkillDescriptor): Exclude<SkillCategory, "all"> {
  if (skill.source !== "builtin") return "custom";
  switch (skill.id) {
    case "humanizer-writing":
    case "anti-ai-slop-ui":
    case "anti-ai-code-slop":
    case "terse-direct":
      return "deai";
    case "frontend-design":
    case "opendesign-ui":
    case "ppt-master":
    case "whiteboard-architect":
    case "impeccable-ui-audit":
    case "motion-craft":
    case "editorial-data-viz":
    case "design-token-architect":
      return "design";
    case "code-reviewer":
    case "systematic-debugging":
    case "karpathy-minimal-coding":
    case "tdd-verification":
    case "perf-profiler":
    case "rfc-architecture-plan":
      return "coding";
    default:
      return "office";
  }
}

function skillCategoryBadge(cat: Exclude<SkillCategory, "all">): {
  label: string;
  cls: string;
} {
  switch (cat) {
    case "deai":
      return {
        label: "去 AI 味",
        cls: "bg-rose-500/12 text-rose-700 dark:text-rose-300",
      };
    case "design":
      return {
        label: "设计",
        cls: "bg-[var(--accent-soft)] text-[var(--accent)]",
      };
    case "coding":
      return {
        label: "编码",
        cls: "bg-sky-500/12 text-sky-700 dark:text-sky-300",
      };
    case "office":
      return {
        label: "办公与效率",
        cls: "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300",
      };
    case "custom":
      return {
        label: "自定义",
        cls: "bg-[var(--bg-subtle)] text-[var(--text-secondary)]",
      };
  }
}

export interface UiPrefs {
  fontSize: 12 | 13 | 14 | 15;
  chatFontStyle: "sans" | "serif";
  sendKeyMode: "enter" | "mod_enter";
  autoScroll: boolean;
  completionSound: boolean;
}

export const DEFAULT_UI_PREFS: UiPrefs = {
  fontSize: 13,
  chatFontStyle: "sans",
  sendKeyMode: "enter",
  autoScroll: true,
  completionSound: false,
};

export type SettingsTab =
  | "providers"
  | "search"
  | "memory"
  | "skills"
  | "mcp"
  | "acp"
  | "computer_use"
  | "sync"
  | "general"
  | "shortcuts"
  | "data";

interface SettingsModalProps {
  settings: AppSettings;
  initialTab?: SettingsTab;
  uiPrefs?: UiPrefs;
  onUpdateUiPrefs?: (next: UiPrefs) => void;
  sessionCount?: number;
  onExportBackup?: () => Promise<boolean>;
  memories?: MemoryItem[];
  skills?: SkillDescriptor[];
  onRefreshMemories?: () => Promise<void>;
  onRefreshSkills?: () => Promise<void>;
  onSyncCompleted?: () => Promise<void> | void;
  onLocalToggleSkill?: (id: string, enabled: boolean) => void;
  onOpenMemoryStudio?: () => void;
  onOpenSkillsStudio?: () => void;
  onSave: (next: AppSettings) => Promise<void>;
  onClose: () => void;
}

interface ProviderTestState {
  status: "idle" | "testing" | "ok" | "error";
  message?: string;
  latencyMs?: number;
}

const DEFAULT_SEARCH_CONFIG: SearchConfig = {
  engine: "serper",
  serper_api_key: "",
  tavily_api_key: "",
  brave_api_key: "",
  custom_endpoint: null,
  max_results: 8,
  country: "",
  language: "",
};

export function SettingsModal({
  settings,
  initialTab = "providers",
  uiPrefs = DEFAULT_UI_PREFS,
  onUpdateUiPrefs,
  sessionCount = 0,
  onExportBackup,
  memories = [],
  skills = [],
  onRefreshMemories,
  onRefreshSkills,
  onSyncCompleted,
  onLocalToggleSkill,
  onOpenMemoryStudio,
  onOpenSkillsStudio,
  onSave,
  onClose,
}: SettingsModalProps) {
  const [draft, setDraft] = useState<AppSettings>({
    ...settings,
    search: { ...DEFAULT_SEARCH_CONFIG, ...(settings.search ?? {}) },
  });
  const [customModelText, setCustomModelText] = useState<
    Record<ProviderKind, string>
  >({
    anthropic: settings.anthropic.custom_models.join(", "),
    openai: settings.openai.custom_models.join(", "),
    gemini: settings.gemini.custom_models.join(", "),
  });
  const [prefsDraft, setPrefsDraft] = useState<UiPrefs>(uiPrefs);
  const initialUiPrefsRef = useRef<UiPrefs>(uiPrefs);
  const [cursorNotice, setCursorNotice] = useState<string | null>(null);
  const [cuWindows, setCuWindows] = useState<ComputerUseWindowInfo[]>([]);
  const [cuLoadingWindows, setCuLoadingWindows] = useState(false);
  const [cuPreviewShot, setCuPreviewShot] = useState<{
    base64: string;
    window: ComputerUseWindowInfo;
  } | null>(null);
  const [cuCapturingId, setCuCapturingId] = useState<number | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  const [syncStatus, setSyncStatus] = useState<string | null>(null);
  const [keychainStatus, setKeychainStatus] = useState<string | null>(null);
  const [sealingKeychain, setSealingKeychain] = useState(false);
  const [dreamStatus, setDreamStatus] = useState<string | null>(null);
  const [searchTestStatus, setSearchTestStatus] = useState<string | null>(null);
  const [searchTestQuery, setSearchTestQuery] = useState("Rust Tauri 2026");
  const [dataNotice, setDataNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [providerTests, setProviderTests] = useState<
    Record<ProviderKind, ProviderTestState>
  >({
    anthropic: { status: "idle" },
    openai: { status: "idle" },
    gemini: { status: "idle" },
  });

  // MCP server add form
  const [mcpName, setMcpName] = useState("");
  const [mcpCmd, setMcpCmd] = useState("");
  const [mcpArgs, setMcpArgs] = useState("");
  const [mcpTools, setMcpTools] = useState<McpToolInfo[]>([]);
  const [mcpNotice, setMcpNotice] = useState<string | null>(null);

  // ACP external harness registry & probe state
  const [acpHarnesses, setAcpHarnesses] = useState<AcpHarnessDescriptor[]>([]);
  const [acpLoading, setAcpLoading] = useState(false);
  const [acpTests, setAcpTests] = useState<
    Record<
      string,
      {
        status: "idle" | "testing" | "ok" | "error";
        message?: string;
        info?: AcpInitializeInfo;
      }
    >
  >({});
  const [acpCustomName, setAcpCustomName] = useState("");
  const [acpCustomCmd, setAcpCustomCmd] = useState("");
  const [acpCustomArgs, setAcpCustomArgs] = useState("");
  const [acpCustomModel, setAcpCustomModel] = useState("");

  // Accessibility trust & Freefall Permissions Doctor status
  const [axTrusted, setAxTrusted] = useState<boolean | null>(null);
  const [cuDoctor, setCuDoctor] = useState<ComputerUseDoctorStatus | null>(null);
  const [cuLoadingDoctor, setCuLoadingDoctor] = useState(false);
  const [cuPermNotice, setCuPermNotice] = useState<string | null>(null);
  const cuDoctorPollRef = useRef<number | null>(null);
  const [settingsSkillCategory, setSettingsSkillCategory] =
    useState<SkillCategory>("all");
  const [settingsSkillQuery, setSettingsSkillQuery] = useState("");

  const filteredSettingsSkills = useMemo(() => {
    const q = settingsSkillQuery.trim().toLowerCase();
    return skills.filter((sk) => {
      if (
        settingsSkillCategory !== "all" &&
        classifySkillCategory(sk) !== settingsSkillCategory
      ) {
        return false;
      }
      if (!q) return true;
      return (
        sk.name.toLowerCase().includes(q) ||
        sk.id.toLowerCase().includes(q) ||
        sk.description.toLowerCase().includes(q)
      );
    });
  }, [skills, settingsSkillCategory, settingsSkillQuery]);

  const handleCancel = useCallback(() => {
    onUpdateUiPrefs?.(initialUiPrefsRef.current);
    onClose();
  }, [onClose, onUpdateUiPrefs]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        handleCancel();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [handleCancel]);

  const refreshCuWindows = useCallback(() => {
    if (!isTauriRuntime()) return;
    setCuLoadingWindows(true);
    api
      .computerUseInfo()
      .then(([, wins]) => setCuWindows(wins))
      .catch(() => setCuWindows([]))
      .finally(() => setCuLoadingWindows(false));
  }, []);

  const refreshCuDoctor = useCallback((probeLive = false) => {
    if (!isTauriRuntime()) return;
    setCuLoadingDoctor(true);
    api
      .computerUseDoctor(probeLive)
      .then((doc) => {
        setCuDoctor(doc);
        setAxTrusted(doc.accessibility);
      })
      .catch(() => {
        api
          .computerUseAccessibilityStatus()
          .then(setAxTrusted)
          .catch(() => setAxTrusted(false));
      })
      .finally(() => setCuLoadingDoctor(false));
  }, []);

  const stopCuDoctorPolling = useCallback(() => {
    if (cuDoctorPollRef.current !== null) {
      window.clearInterval(cuDoctorPollRef.current);
      cuDoctorPollRef.current = null;
    }
  }, []);

  const startCuDoctorPolling = useCallback(() => {
    if (!isTauriRuntime()) return;
    stopCuDoctorPolling();
    let ticks = 0;
    cuDoctorPollRef.current = window.setInterval(() => {
      ticks += 1;
      if (ticks > 30) {
        stopCuDoctorPolling();
        return;
      }
      api
        .computerUseDoctor(false)
        .then((doc) => {
          setCuDoctor(doc);
          setAxTrusted(doc.accessibility);
          if (doc.accessibility && doc.screen_recording && doc.input_monitoring) {
            setCuPermNotice(null);
            stopCuDoctorPolling();
          }
        })
        .catch(() => {});
    }, 1500);
  }, [stopCuDoctorPolling]);

  useEffect(() => {
    return () => stopCuDoctorPolling();
  }, [stopCuDoctorPolling]);

  useEffect(() => {
    if (tab === "computer_use" && isTauriRuntime()) {
      refreshCuDoctor();
      refreshCuWindows();
    } else {
      stopCuDoctorPolling();
    }
  }, [tab, refreshCuDoctor, refreshCuWindows, stopCuDoctorPolling]);

  // Auto-refresh permissions when switching back from macOS System Settings
  useEffect(() => {
    if (tab !== "computer_use" || !isTauriRuntime()) return;
    const onResume = () => {
      if (document.visibilityState === "hidden") return;
      refreshCuDoctor(true);
    };
    window.addEventListener("focus", onResume);
    document.addEventListener("visibilitychange", onResume);
    return () => {
      window.removeEventListener("focus", onResume);
      document.removeEventListener("visibilitychange", onResume);
    };
  }, [tab, refreshCuDoctor]);

  const refreshAcpHarnesses = useCallback(async () => {
    if (!isTauriRuntime()) return;
    setAcpLoading(true);
    try {
      const list = await api.listAcpHarnesses();
      setAcpHarnesses(list);
    } catch (e) {
      console.error("Failed to list ACP harnesses:", e);
    } finally {
      setAcpLoading(false);
    }
  }, []);

  useEffect(() => {
    if (tab === "acp" && isTauriRuntime()) {
      refreshAcpHarnesses();
    }
  }, [tab, refreshAcpHarnesses]);

  const upsertAcpOverride = (
    desc: AcpHarnessDescriptor,
    patch: Partial<AcpHarnessConfig>
  ) => {
    const list = draft.acp_harnesses ?? [];
    const idx = list.findIndex((h) => h.id === desc.id);
    const nextItem: AcpHarnessConfig =
      idx >= 0
        ? { ...list[idx], ...patch }
        : {
            id: desc.id,
            name: desc.name,
            command: desc.command,
            args: desc.args,
            env: desc.env ?? {},
            enabled: desc.enabled,
            auto_approve: desc.auto_approve,
            default_model: desc.default_model ?? null,
            description: desc.description,
            ...patch,
          };
    const nextList =
      idx >= 0
        ? list.map((h, i) => (i === idx ? nextItem : h))
        : [...list, nextItem];
    setDraft({ ...draft, acp_harnesses: nextList });
    setAcpHarnesses((prev) =>
      prev.map((h) =>
        h.id === desc.id
          ? {
              ...h,
              enabled: nextItem.enabled,
              auto_approve: nextItem.auto_approve,
              default_model: nextItem.default_model ?? null,
            }
          : h
      )
    );
  };

  const handleAddCustomAcp = async () => {
    if (!acpCustomName.trim() || !acpCustomCmd.trim()) return;
    const baseId =
      acpCustomName
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, "-")
        .replace(/^-+|-+$/g, "") || `acp-${Date.now()}`;
    const existingIds = new Set([
      ...acpHarnesses.map((h) => h.id),
      ...(draft.acp_harnesses ?? []).map((h) => h.id),
    ]);
    let id = baseId;
    let n = 2;
    while (existingIds.has(id)) {
      id = `${baseId}-${n++}`;
    }
    const cfg: AcpHarnessConfig = {
      id,
      name: acpCustomName.trim(),
      command: acpCustomCmd.trim(),
      args: acpCustomArgs
        .split(/\s+/)
        .map((s) => s.trim())
        .filter(Boolean),
      env: {},
      enabled: true,
      auto_approve: false,
      default_model: acpCustomModel.trim() || null,
      description: `自定义 ACP Harness (${acpCustomCmd.trim()})`,
    };
    const normalized: AppSettings = {
      ...buildNormalizedDraft(),
      acp_harnesses: [...(draft.acp_harnesses ?? []), cfg],
    };
    setDraft(normalized);
    setAcpCustomName("");
    setAcpCustomCmd("");
    setAcpCustomArgs("");
    setAcpCustomModel("");
    if (isTauriRuntime()) {
      await onSave(normalized);
      await refreshAcpHarnesses();
    }
  };

  const handleDeleteCustomAcp = async (id: string) => {
    const normalized: AppSettings = {
      ...buildNormalizedDraft(),
      acp_harnesses: (draft.acp_harnesses ?? []).filter((h) => h.id !== id),
    };
    setDraft(normalized);
    if (isTauriRuntime()) {
      await onSave(normalized);
      await refreshAcpHarnesses();
    }
  };

  const handleTestAcp = async (desc: AcpHarnessDescriptor) => {
    if (!isTauriRuntime()) return;
    setAcpTests((prev) => ({
      ...prev,
      [desc.id]: { status: "testing", message: "正在执行 ACP initialize 握手..." },
    }));
    try {
      await onSave(buildNormalizedDraft());
      const info = await api.testAcpHarness(
        desc.id,
        draft.default_workspace || null
      );
      setAcpTests((prev) => ({
        ...prev,
        [desc.id]: {
          status: "ok",
          info,
          message: `${info.server_name} v${info.server_version}${
            info.available_models.length > 0
              ? ` · ${info.available_models.length} 个模型`
              : ""
          }`,
        },
      }));
    } catch (e) {
      setAcpTests((prev) => ({
        ...prev,
        [desc.id]: { status: "error", message: String(e) },
      }));
    }
  };

  const parseModelList = (raw: string): string[] =>
    raw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);

  const buildNormalizedDraft = (): AppSettings => ({
    ...draft,
    anthropic: {
      ...draft.anthropic,
      base_url: draft.anthropic.base_url?.trim() || null,
      custom_models: parseModelList(customModelText.anthropic),
    },
    openai: {
      ...draft.openai,
      base_url: draft.openai.base_url?.trim() || null,
      custom_models: parseModelList(customModelText.openai),
    },
    gemini: {
      ...draft.gemini,
      base_url: draft.gemini.base_url?.trim() || null,
      custom_models: parseModelList(customModelText.gemini),
    },
    default_workspace: draft.default_workspace?.trim() || null,
    search: {
      ...draft.search,
      custom_endpoint: draft.search.custom_endpoint?.trim() || null,
    },
  });

  const handleSave = async () => {
    setBusy(true);
    setSaveError(null);
    try {
      const normalized = buildNormalizedDraft();
      initialUiPrefsRef.current = prefsDraft;
      onUpdateUiPrefs?.(prefsDraft);
      await onSave(normalized);
      onClose();
    } catch (e) {
      setSaveError(`保存失败：${String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleTestProvider = async (provider: ProviderKind) => {
    if (!isTauriRuntime()) {
      setProviderTests((prev) => ({
        ...prev,
        [provider]: {
          status: "error",
          message: "模型连接测试仅在桌面端运行时可用。",
        },
      }));
      return;
    }

    setProviderTests((prev) => ({
      ...prev,
      [provider]: { status: "testing", message: "正在测试连接..." },
    }));

    const startedAt = performance.now();
    try {
      const normalized = buildNormalizedDraft();
      await onSave(normalized);
      const customModels = normalized[provider].custom_models;
      const modelToTest =
        customModels[0] ??
        (normalized.default_provider === provider
          ? normalized.default_model
          : null);
      const res = await api.testProviderConnection(provider, modelToTest);
      const latencyMs = Math.max(1, Math.round(performance.now() - startedAt));
      setProviderTests((prev) => ({
        ...prev,
        [provider]: {
          status: "ok",
          latencyMs,
          message: res || "连接成功",
        },
      }));
    } catch (e) {
      const latencyMs = Math.max(1, Math.round(performance.now() - startedAt));
      setProviderTests((prev) => ({
        ...prev,
        [provider]: {
          status: "error",
          latencyMs,
          message: String(e),
        },
      }));
    }
  };

  const testNutstore = async () => {
    if (!isTauriRuntime()) {
      setSyncStatus("WebDAV 连接测试仅在桌面端运行时可用。");
      return;
    }
    setBusy(true);
    setSyncStatus("正在测试坚果云 WebDAV 连接...");
    try {
      await onSave(draft);
      const res = await api.testWebdavConnection();
      setSyncStatus(`连接成功：${res}`);
    } catch (e) {
      setSyncStatus(`连接失败：${String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const runSyncNow = async () => {
    if (!isTauriRuntime()) {
      setSyncStatus("坚果云同步仅在桌面端运行时可用。");
      return;
    }
    setBusy(true);
    setSyncStatus("正在与坚果云 WebDAV 增量同步会话、工作区产物、分组、任务、技能、记忆与伴侣档案...");
    try {
      await onSave(draft);
      const report = await api.syncSessionsWebdav();
      const extras: string[] = [];
      if (typeof report.workspaces_synced === "number") {
        const delta =
          (report.workspaces_uploaded ?? 0) > 0 || (report.workspaces_downloaded ?? 0) > 0
            ? ` ↑${report.workspaces_uploaded ?? 0} ↓${report.workspaces_downloaded ?? 0}`
            : "";
        extras.push(`工作区产物 ${report.workspaces_synced} 个${delta}`);
      }
      if (typeof report.projects_synced === "number" && report.projects_synced > 0) {
        extras.push(`分组 ${report.projects_synced} 个`);
      }
      if (typeof report.tasks_synced === "number" && report.tasks_synced > 0) {
        extras.push(`定时任务 ${report.tasks_synced} 个`);
      }
      if (typeof report.skills_synced === "number" && report.skills_synced > 0) {
        extras.push(`技能 ${report.skills_synced} 个`);
      }
      if (typeof report.avatars_synced === "number" && report.avatars_synced > 0) {
        extras.push(`自定义形象 ${report.avatars_synced} 个`);
      }
      if (typeof report.attachments_synced === "number" && report.attachments_synced > 0) {
        extras.push(`附件 ${report.attachments_synced} 个`);
      }
      if (typeof report.memories_synced === "number") {
        extras.push(`长期记忆 ${report.memories_synced} 条`);
      }
      if (typeof report.diary_synced === "number") {
        extras.push(`手账日记 ${report.diary_synced} 篇`);
      }
      if (report.settings_synced) {
        extras.push("通用配置与文件夹已同步");
      }
      if (typeof report.companion_synced === "boolean") {
        extras.push(
          report.companion_synced ? "伴侣档案已同步" : "伴侣档案无变更"
        );
      }
      if (
        typeof report.skipped_oversize_files === "number" &&
        report.skipped_oversize_files > 0
      ) {
        extras.push(`跳过超大文件 ${report.skipped_oversize_files} 个`);
      }
      setSyncStatus(
        extras.length > 0
          ? `同步完成：会话 ↑${report.uploaded} ↓${report.downloaded} ⇄${report.merged}（${extras.join(" · ")}）`
          : report.message
      );
      await onSyncCompleted?.();
    } catch (e) {
      setSyncStatus(`同步失败：${String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleSealSecretsToKeychain = async () => {
    if (sealingKeychain) return;
    if (!isTauriRuntime()) {
      setKeychainStatus("macOS Keychain 凭据封存仅在桌面端运行时可用。");
      return;
    }
    setSealingKeychain(true);
    setKeychainStatus("正在将 API / WebDAV / 通道凭据安全封存至 macOS Keychain...");
    try {
      await onSave(buildNormalizedDraft());
      const res = await api.sealSecretsToKeychain();
      setKeychainStatus(res || "已将敏感凭据安全封存至 macOS Keychain ✓");
    } catch (e) {
      setKeychainStatus(`封存失败：${String(e)}`);
    } finally {
      setSealingKeychain(false);
    }
  };

  const addMcpServer = () => {
    if (!mcpName.trim() || !mcpCmd.trim()) return;
    const baseId = mcpName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_|_$/g, "");
    const existingIds = new Set((draft.mcp_servers ?? []).map((s) => s.id));
    const uniqueId =
      !baseId || existingIds.has(baseId)
        ? `${baseId || "mcp"}_${Date.now()}`
        : baseId;
    const srv: McpServerConfig = {
      id: uniqueId,
      name: mcpName.trim(),
      command: mcpCmd.trim(),
      args: mcpArgs.trim().split(/\s+/).filter(Boolean),
      env: {},
      enabled: true,
    };
    setDraft({
      ...draft,
      mcp_servers: [...(draft.mcp_servers ?? []), srv],
    });
    setMcpName("");
    setMcpCmd("");
    setMcpArgs("");
  };

  const discoverMcp = async () => {
    setMcpNotice(null);
    if (!isTauriRuntime()) {
      setMcpNotice("MCP 工具探测仅在桌面端运行时可用。");
      return;
    }
    setBusy(true);
    try {
      await onSave(draft);
      const list = await api.listMcpTools();
      setMcpTools(list);
      if (list.length === 0) {
        setMcpNotice("未探测到启用的外部 MCP 工具。");
      }
    } catch (e) {
      setMcpNotice(`探测失败：${String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const renderProviderTestBadge = (provider: ProviderKind) => {
    const state = providerTests[provider];
    if (state.status === "idle") return null;
    if (state.status === "testing") {
      return (
        <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[var(--bg-subtle)] text-[11px] text-[var(--text-secondary)]">
          <Loader2 className="w-3 h-3 animate-spin text-[var(--accent)]" />
          <span>{state.message}</span>
        </div>
      );
    }
    if (state.status === "ok") {
      return (
        <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-emerald-500/10 border border-emerald-500/25 text-[11px] text-emerald-700 dark:text-emerald-400 break-words">
          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
          <span>
            连接成功{state.latencyMs ? ` · ${state.latencyMs}ms` : ""}
            {state.message ? ` · ${state.message}` : ""}
          </span>
        </div>
      );
    }
    return (
      <div className="flex items-start gap-1.5 px-2.5 py-1.5 rounded-lg bg-red-500/10 border border-red-500/25 text-[11px] text-red-600 dark:text-red-400 break-words">
        <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
        <span>
          连接失败{state.latencyMs ? ` (${state.latencyMs}ms)` : ""}：
          {state.message}
        </span>
      </div>
    );
  };

  return (
    <div
      onClick={handleCancel}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-xs p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-2xl rounded-2xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] shadow-2xl overflow-hidden flex flex-col max-h-[86vh]"
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-[var(--border-subtle)]">
          <h2 className="font-editorial text-lg font-semibold">设置</h2>
          <button
            onClick={handleCancel}
            className="p-1.5 rounded-lg hover:bg-[var(--bg-hover)] cursor-pointer"
            title="关闭 (Esc)"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex flex-1 min-h-0">
          {/* 左侧导航 */}
          <div className="w-44 border-r border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-2 space-y-1 shrink-0 overflow-y-auto">
            {(
              [
                { id: "providers", label: "模型与 API", icon: KeyRound },
                { id: "search", label: "联网搜索", icon: Globe },
                { id: "general", label: "外观与交互", icon: Wrench },
                { id: "memory", label: "记忆与做梦", icon: Brain },
                { id: "skills", label: "Skills 技能", icon: Sparkles },
                { id: "mcp", label: "MCP 服务", icon: Plug },
                { id: "acp", label: "ACP 外部引擎", icon: Zap },
                { id: "computer_use", label: "计算机使用", icon: Monitor },
                { id: "sync", label: "坚果云 / WebDAV", icon: Cloud },
                { id: "shortcuts", label: "快捷键", icon: Keyboard },
                { id: "data", label: "数据与备份", icon: Database },
              ] as const
            ).map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  onClick={() => setTab(item.id)}
                  className={`w-full flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-medium cursor-pointer ${
                    tab === item.id
                      ? "bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-xs"
                      : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>

          {/* 右侧内容 */}
          <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
            {tab === "providers" && (
              <>
                <p className="text-[var(--text-secondary)] leading-relaxed">
                  配置各模型服务商的 API 密钥、自定义接口地址与模型 ID（如{" "}
                  <code className="font-code">qwen4-max</code>
                  ），点击「测试连接」即可实时验证连通性与延迟。
                </p>

                {/* Anthropic */}
                <div className="p-3.5 rounded-xl border border-[var(--border-subtle)] space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="font-semibold flex items-center gap-2">
                      <span className="w-2 h-2 rounded-full bg-[#D97757]" />
                      <span>Anthropic Claude</span>
                    </div>
                    <button
                      onClick={() => handleTestProvider("anthropic")}
                      disabled={providerTests.anthropic.status === "testing"}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] text-[11px] font-medium cursor-pointer disabled:opacity-50"
                    >
                      {providerTests.anthropic.status === "testing" ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        <Zap className="w-3 h-3 text-[var(--accent)]" />
                      )}
                      <span>测试连接</span>
                    </button>
                  </div>
                  <input
                    type="password"
                    value={draft.anthropic.api_key}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        anthropic: { ...draft.anthropic, api_key: e.target.value },
                      })
                    }
                    placeholder="API 密钥（sk-ant-...）"
                    className="w-full px-3 py-2 rounded-lg bg-[var(--bg-main)] border border-[var(--border-subtle)] outline-none focus:border-[var(--accent)]"
                  />
                  <input
                    value={draft.anthropic.base_url ?? ""}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        anthropic: {
                          ...draft.anthropic,
                          base_url: e.target.value || null,
                        },
                      })
                    }
                    placeholder="自定义接口地址（选填，默认 https://api.anthropic.com）"
                    className="w-full px-3 py-1.5 rounded-lg bg-[var(--bg-main)] border border-[var(--border-subtle)] outline-none"
                  />
                  <input
                    value={customModelText.anthropic}
                    onChange={(e) => {
                      const raw = e.target.value;
                      setCustomModelText((prev) => ({ ...prev, anthropic: raw }));
                      setDraft({
                        ...draft,
                        anthropic: {
                          ...draft.anthropic,
                          custom_models: parseModelList(raw),
                        },
                      });
                    }}
                    placeholder="自定义模型 ID（英文逗号分隔）"
                    className="w-full px-3 py-1.5 rounded-lg bg-[var(--bg-main)] border border-[var(--border-subtle)] outline-none"
                  />
                  {renderProviderTestBadge("anthropic")}
                </div>

                {/* OpenAI */}
                <div className="p-3.5 rounded-xl border border-[var(--border-subtle)] space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="font-semibold flex items-center gap-2">
                      <span className="w-2 h-2 rounded-full bg-emerald-500" />
                      <span>OpenAI 及兼容接口（GPT / o 系列 / Qwen / DeepSeek）</span>
                    </div>
                    <button
                      onClick={() => handleTestProvider("openai")}
                      disabled={providerTests.openai.status === "testing"}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] text-[11px] font-medium cursor-pointer disabled:opacity-50 shrink-0"
                    >
                      {providerTests.openai.status === "testing" ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        <Zap className="w-3 h-3 text-emerald-500" />
                      )}
                      <span>测试连接</span>
                    </button>
                  </div>
                  <input
                    type="password"
                    value={draft.openai.api_key}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        openai: { ...draft.openai, api_key: e.target.value },
                      })
                    }
                    placeholder="API 密钥（sk-...）"
                    className="w-full px-3 py-2 rounded-lg bg-[var(--bg-main)] border border-[var(--border-subtle)] outline-none focus:border-[var(--accent)]"
                  />
                  <input
                    value={draft.openai.base_url ?? ""}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        openai: {
                          ...draft.openai,
                          base_url: e.target.value || null,
                        },
                      })
                    }
                    placeholder="自定义接口地址（选填，默认 https://api.openai.com/v1）"
                    className="w-full px-3 py-1.5 rounded-lg bg-[var(--bg-main)] border border-[var(--border-subtle)] outline-none"
                  />
                  <input
                    value={customModelText.openai}
                    onChange={(e) => {
                      const raw = e.target.value;
                      setCustomModelText((prev) => ({ ...prev, openai: raw }));
                      setDraft({
                        ...draft,
                        openai: {
                          ...draft.openai,
                          custom_models: parseModelList(raw),
                        },
                      });
                    }}
                    placeholder="自定义模型 ID，例如 qwen4-max, deepseek-r1（英文逗号分隔）"
                    className="w-full px-3 py-1.5 rounded-lg bg-[var(--bg-main)] border border-[var(--border-subtle)] outline-none"
                  />
                  {renderProviderTestBadge("openai")}
                </div>

                {/* Gemini */}
                <div className="p-3.5 rounded-xl border border-[var(--border-subtle)] space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="font-semibold flex items-center gap-2">
                      <span className="w-2 h-2 rounded-full bg-blue-500" />
                      <span>Google Gemini</span>
                    </div>
                    <button
                      onClick={() => handleTestProvider("gemini")}
                      disabled={providerTests.gemini.status === "testing"}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] text-[11px] font-medium cursor-pointer disabled:opacity-50"
                    >
                      {providerTests.gemini.status === "testing" ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        <Zap className="w-3 h-3 text-blue-500" />
                      )}
                      <span>测试连接</span>
                    </button>
                  </div>
                  <input
                    type="password"
                    value={draft.gemini.api_key}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        gemini: { ...draft.gemini, api_key: e.target.value },
                      })
                    }
                    placeholder="API 密钥（AIza...）"
                    className="w-full px-3 py-2 rounded-lg bg-[var(--bg-main)] border border-[var(--border-subtle)] outline-none focus:border-[var(--accent)]"
                  />
                  <input
                    value={draft.gemini.base_url ?? ""}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        gemini: {
                          ...draft.gemini,
                          base_url: e.target.value || null,
                        },
                      })
                    }
                    placeholder="自定义接口地址（选填，默认 https://generativelanguage.googleapis.com）"
                    className="w-full px-3 py-1.5 rounded-lg bg-[var(--bg-main)] border border-[var(--border-subtle)] outline-none"
                  />
                  <input
                    value={customModelText.gemini}
                    onChange={(e) => {
                      const raw = e.target.value;
                      setCustomModelText((prev) => ({ ...prev, gemini: raw }));
                      setDraft({
                        ...draft,
                        gemini: {
                          ...draft.gemini,
                          custom_models: parseModelList(raw),
                        },
                      });
                    }}
                    placeholder="自定义模型 ID（英文逗号分隔）"
                    className="w-full px-3 py-1.5 rounded-lg bg-[var(--bg-main)] border border-[var(--border-subtle)] outline-none"
                  />
                  {renderProviderTestBadge("gemini")}
                </div>
              </>
            )}

            {tab === "sync" && (
              <div className="space-y-3">
                <div className="p-3 rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] space-y-1 text-[11px] text-[var(--text-secondary)] leading-relaxed">
                  <div className="font-semibold text-[var(--text-primary)]">
                    坚果云 (Nutstore) 全量双向同步与离线收件箱
                  </div>
                  <p>
                    坚果云 WebDAV 现已支持全量备份与双向合并：
                    <strong>
                      全部会话（含永恒私人伴侣会话）+ 长期 Memory + 梦境手账日记 + 伴侣性格/提醒档案
                    </strong>
                    ，并支持 <code className="font-code">inbox/mobile_commands.json</code>{" "}
                    手机端离线收件箱指令轮询。
                  </p>
                  <p>
                    1. 登录坚果云网页版 → 点击右上角头像进入「账户信息」→「安全选项」→「第三方应用管理」。
                  </p>
                  <p>
                    2. 点击「添加应用」，输入名称（如 Orrery）并生成<strong>应用专用密码</strong>（非登录密码）。
                  </p>
                  <p>
                    3. 服务器地址保持默认{" "}
                    <code className="font-code">
                      https://dav.jianguoyun.com/dav/
                    </code>
                    ，填入账号邮箱与应用密码后即可测试并同步。
                  </p>
                </div>

                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={draft.webdav.enabled}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        webdav: { ...draft.webdav, enabled: e.target.checked },
                      })
                    }
                    className="accent-[#D97757]"
                  />
                  <span>启用 WebDAV 会话云端增量同步</span>
                </label>

                <div className="space-y-1">
                  <div className="text-[var(--text-secondary)]">
                    WebDAV 服务器地址
                  </div>
                  <input
                    value={draft.webdav.endpoint}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        webdav: { ...draft.webdav, endpoint: e.target.value },
                      })
                    }
                    placeholder="https://dav.jianguoyun.com/dav/"
                    className="w-full px-3 py-2 rounded-lg bg-[var(--bg-main)] border border-[var(--border-subtle)] outline-none focus:border-[var(--accent)]"
                  />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <div className="text-[var(--text-secondary)]">
                      坚果云账号邮箱
                    </div>
                    <input
                      value={draft.webdav.username}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          webdav: { ...draft.webdav, username: e.target.value },
                        })
                      }
                      placeholder="you@example.com"
                      className="w-full px-3 py-2 rounded-lg bg-[var(--bg-main)] border border-[var(--border-subtle)] outline-none focus:border-[var(--accent)]"
                    />
                  </div>
                  <div className="space-y-1">
                    <div className="text-[var(--text-secondary)]">
                      应用专用密码
                    </div>
                    <input
                      type="password"
                      value={draft.webdav.password}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          webdav: { ...draft.webdav, password: e.target.value },
                        })
                      }
                      placeholder="请输入坚果云应用密码"
                      className="w-full px-3 py-2 rounded-lg bg-[var(--bg-main)] border border-[var(--border-subtle)] outline-none focus:border-[var(--accent)]"
                    />
                  </div>
                </div>
                <div className="space-y-1">
                  <div className="text-[var(--text-secondary)]">
                    远程同步目录名称
                  </div>
                  <input
                    value={draft.webdav.remote_dir}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        webdav: { ...draft.webdav, remote_dir: e.target.value },
                      })
                    }
                    placeholder="orrery-sessions"
                    className="w-full px-3 py-2 rounded-lg bg-[var(--bg-main)] border border-[var(--border-subtle)] outline-none focus:border-[var(--accent)]"
                  />
                </div>
                <div className="flex items-center justify-between gap-3 pt-1">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={draft.webdav.auto_sync}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          webdav: { ...draft.webdav, auto_sync: e.target.checked },
                        })
                      }
                      className="accent-[#D97757]"
                    />
                    <span>后台定时自动同步</span>
                  </label>
                  <select
                    value={draft.webdav.auto_sync_interval_secs}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        webdav: {
                          ...draft.webdav,
                          auto_sync_interval_secs: Number(e.target.value),
                        },
                      })
                    }
                    disabled={!draft.webdav.auto_sync}
                    className="px-2.5 py-1 rounded-lg bg-[var(--bg-main)] border border-[var(--border-subtle)] disabled:opacity-45"
                  >
                    <option value={60}>每 1 分钟</option>
                    <option value={120}>每 2 分钟</option>
                    <option value={300}>每 5 分钟</option>
                    <option value={900}>每 15 分钟</option>
                  </select>
                </div>
                <div className="flex items-center gap-2 pt-1">
                  <button
                    onClick={testNutstore}
                    disabled={busy}
                    className="px-3 py-1.5 rounded-lg border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] cursor-pointer"
                  >
                    测试连接
                  </button>
                  <button
                    onClick={runSyncNow}
                    disabled={busy}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[var(--accent)] text-white hover:bg-[var(--accent-hover)] cursor-pointer"
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 ${busy ? "animate-spin" : ""}`}
                    />
                    <span>立即同步</span>
                  </button>
                </div>
                {syncStatus && (
                  <div className="p-2.5 rounded-lg bg-[var(--bg-subtle)] text-[var(--text-primary)] break-words">
                    {syncStatus}
                  </div>
                )}

                <div className="p-3 rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="inline-flex items-center gap-1.5 font-semibold text-[var(--text-primary)]">
                      <ShieldCheck className="w-3.5 h-3.5 text-[#D97757] shrink-0" />
                      <span>Muse Sentinel · macOS Keychain 凭据封存</span>
                    </div>
                    <button
                      type="button"
                      disabled={sealingKeychain || busy}
                      onClick={() => void handleSealSecretsToKeychain()}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] hover:border-[#D97757]/45 text-[11px] font-medium text-[var(--text-primary)] transition-colors cursor-pointer disabled:opacity-50 shrink-0"
                    >
                      {sealingKeychain ? (
                        <Loader2 className="w-3 h-3 animate-spin text-[#D97757]" />
                      ) : (
                        <KeyRound className="w-3 h-3 text-[#D97757]" />
                      )}
                      <span>
                        {sealingKeychain
                          ? "封存中…"
                          : "一键封存凭据到 macOS Keychain"}
                      </span>
                    </button>
                  </div>
                  <p className="text-[11px] text-[var(--text-secondary)] leading-relaxed">
                    将模型 API Key、坚果云应用密码与远程通道 Token 迁移至 macOS 系统钥匙串加密托管，减少本地明文凭据暴露风险。
                  </p>
                  {keychainStatus && (
                    <div className="p-2 rounded-lg bg-[var(--bg-subtle)] text-[11px] text-[var(--text-primary)] break-words">
                      {keychainStatus}
                    </div>
                  )}
                </div>
              </div>
            )}

            {tab === "mcp" && (
              <div className="space-y-3">
                <p className="text-[var(--text-secondary)] leading-relaxed">
                  接入标准 Model Context Protocol (MCP) Stdio 服务。探测到的工具会自动赋能所有已配置的 Claude、OpenAI 与 Gemini 模型。
                </p>
                <div className="p-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-main)] space-y-2">
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      value={mcpName}
                      onChange={(e) => setMcpName(e.target.value)}
                      placeholder="服务名称（如 filesystem）"
                      className="px-2.5 py-1.5 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)] outline-none"
                    />
                    <input
                      value={mcpCmd}
                      onChange={(e) => setMcpCmd(e.target.value)}
                      placeholder="启动命令（如 npx / uvx / python3）"
                      className="px-2.5 py-1.5 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)] outline-none"
                    />
                  </div>
                  <div className="flex gap-2">
                    <input
                      value={mcpArgs}
                      onChange={(e) => setMcpArgs(e.target.value)}
                      placeholder="命令行参数（空格分隔，如 -y @modelcontextprotocol/server-filesystem /tmp）"
                      className="flex-1 px-2.5 py-1.5 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)] outline-none"
                    />
                    <button
                      onClick={addMcpServer}
                      disabled={!mcpName.trim() || !mcpCmd.trim()}
                      className="px-3 py-1.5 rounded-lg bg-[var(--accent)] text-white disabled:opacity-40 cursor-pointer"
                    >
                      添加
                    </button>
                  </div>
                </div>

                <div className="space-y-2">
                  {(draft.mcp_servers ?? []).map((srv) => (
                    <div
                      key={srv.id}
                      className="flex items-center justify-between gap-3 p-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-main)]"
                    >
                      <div className="min-w-0">
                        <div className="font-semibold">{srv.name}</div>
                        <div className="font-code text-[11px] text-[var(--text-muted)] truncate">
                          {srv.command} {srv.args.join(" ")}
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <input
                          type="checkbox"
                          checked={srv.enabled}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              mcp_servers: draft.mcp_servers.map((s) =>
                                s.id === srv.id
                                  ? { ...s, enabled: e.target.checked }
                                  : s
                              ),
                            })
                          }
                          className="accent-[#D97757] cursor-pointer"
                        />
                        <button
                          onClick={() =>
                            setDraft({
                              ...draft,
                              mcp_servers: draft.mcp_servers.filter(
                                (s) => s.id !== srv.id
                              ),
                            })
                          }
                          className="p-1 text-[var(--text-muted)] hover:text-red-500 cursor-pointer"
                          title="删除服务"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>

                <button
                  onClick={discoverMcp}
                  disabled={busy}
                  className="px-3 py-1.5 rounded-lg border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] cursor-pointer"
                >
                  探测已启用的 MCP 工具
                </button>
                {mcpNotice && (
                  <div className="p-2.5 rounded-lg bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                    {mcpNotice}
                  </div>
                )}
                {mcpTools.length > 0 && (
                  <div className="p-3 rounded-xl bg-[var(--bg-sidebar)] space-y-1">
                    <div className="font-semibold">
                      已探测到的工具 ({mcpTools.length})
                    </div>
                    {mcpTools.map((t) => (
                      <div
                        key={t.qualified_name}
                        className="font-code text-[11px]"
                      >
                        • {t.qualified_name}：{t.description}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {tab === "acp" && (
              <div className="space-y-4">
                <div className="flex items-start justify-between gap-3">
                  <p className="text-[var(--text-secondary)] leading-relaxed">
                    通过标准 <strong>ACP（Agent Client Protocol）</strong> 协议直接接入本地开源 Agent Harness，例如{" "}
                    <code className="font-code text-[11px]">agy acp</code>、
                    <code className="font-code text-[11px]">gemini --acp</code>、
                    <code className="font-code text-[11px]">claude-code-acp</code>、
                    <code className="font-code text-[11px]">codex-acp</code> 或{" "}
                    <code className="font-code text-[11px]">opencode acp</code>。
                    在对话输入框右下角的模型菜单中即可一键切换。
                  </p>
                  <button
                    onClick={refreshAcpHarnesses}
                    disabled={acpLoading}
                    className="shrink-0 flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] text-xs cursor-pointer"
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 ${acpLoading ? "animate-spin" : ""}`}
                    />
                    重新探测
                  </button>
                </div>

                <div className="space-y-2.5">
                  {acpHarnesses.map((h) => {
                    const testState = acpTests[h.id];
                    return (
                      <div
                        key={h.id}
                        className="p-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-main)] space-y-2"
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <span
                                className={`w-2 h-2 rounded-full shrink-0 ${
                                  h.available
                                    ? "bg-emerald-500"
                                    : "bg-[var(--text-muted)]/40"
                                }`}
                              />
                              <span className="font-semibold text-[var(--text-primary)]">
                                {h.name}
                              </span>
                              <span
                                className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${
                                  h.available
                                    ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
                                    : "bg-[var(--bg-subtle)] text-[var(--text-muted)]"
                                }`}
                              >
                                {h.available ? "已就绪" : "未检测到"}
                              </span>
                            </div>
                            <p className="text-[11px] text-[var(--text-secondary)] mt-0.5">
                              {h.description}
                            </p>
                            <div className="font-code text-[10.5px] text-[var(--text-muted)] mt-1 truncate">
                              {h.command} {h.args.join(" ")}
                              {h.resolved_path ? `  (${h.resolved_path})` : ""}
                            </div>
                            {!h.available && h.install_hint && (
                              <div className="text-[10.5px] text-amber-700 dark:text-amber-300 mt-1">
                                安装提示：<span className="font-code">{h.install_hint}</span>
                              </div>
                            )}
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            <label
                              className="flex items-center gap-1 text-[11px] text-[var(--text-secondary)] cursor-pointer select-none"
                              title="自动批准该 ACP Harness 的工具权限请求"
                            >
                              <input
                                type="checkbox"
                                checked={h.auto_approve}
                                onChange={(e) =>
                                  upsertAcpOverride(h, {
                                    auto_approve: e.target.checked,
                                  })
                                }
                                className="accent-[#D97757] cursor-pointer"
                              />
                              自动审批
                            </label>
                            <button
                              onClick={() => handleTestAcp(h)}
                              disabled={
                                !h.available || testState?.status === "testing"
                              }
                              className="px-2.5 py-1 rounded-lg border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] text-[11px] disabled:opacity-40 cursor-pointer"
                            >
                              {testState?.status === "testing"
                                ? "握手中..."
                                : "测试握手"}
                            </button>
                            {!h.builtin && (
                              <button
                                onClick={() => handleDeleteCustomAcp(h.id)}
                                className="p-1 text-[var(--text-muted)] hover:text-red-500 cursor-pointer"
                                title="删除自定义 ACP"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </div>

                        {testState && testState.status !== "idle" && (
                          <div
                            className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11px] ${
                              testState.status === "ok"
                                ? "bg-emerald-500/10 border border-emerald-500/25 text-emerald-700 dark:text-emerald-400"
                                : testState.status === "error"
                                ? "bg-red-500/10 border border-red-500/25 text-red-600 dark:text-red-400"
                                : "bg-[var(--bg-subtle)] text-[var(--text-secondary)]"
                            }`}
                          >
                            {testState.status === "testing" && (
                              <Loader2 className="w-3 h-3 animate-spin shrink-0" />
                            )}
                            {testState.status === "ok" && (
                              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                            )}
                            {testState.status === "error" && (
                              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                            )}
                            <span className="break-words">{testState.message}</span>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                {/* 添加自定义 ACP Harness */}
                <div className="p-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] space-y-2">
                  <div className="font-semibold text-xs">添加自定义 ACP Harness</div>
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      value={acpCustomName}
                      onChange={(e) => setAcpCustomName(e.target.value)}
                      placeholder="名称（如 Goose ACP）"
                      className="px-2.5 py-1.5 rounded-lg bg-[var(--bg-main)] border border-[var(--border-subtle)] outline-none"
                    />
                    <input
                      value={acpCustomCmd}
                      onChange={(e) => setAcpCustomCmd(e.target.value)}
                      placeholder="命令（如 goose 或 npx）"
                      className="px-2.5 py-1.5 rounded-lg bg-[var(--bg-main)] border border-[var(--border-subtle)] font-code text-xs outline-none"
                    />
                  </div>
                  <div className="flex gap-2">
                    <input
                      value={acpCustomArgs}
                      onChange={(e) => setAcpCustomArgs(e.target.value)}
                      placeholder="参数（空格分隔，如 acp --stdio）"
                      className="flex-1 px-2.5 py-1.5 rounded-lg bg-[var(--bg-main)] border border-[var(--border-subtle)] font-code text-xs outline-none"
                    />
                    <input
                      value={acpCustomModel}
                      onChange={(e) => setAcpCustomModel(e.target.value)}
                      placeholder="可选默认模型 ID"
                      className="w-40 px-2.5 py-1.5 rounded-lg bg-[var(--bg-main)] border border-[var(--border-subtle)] font-code text-xs outline-none"
                    />
                    <button
                      onClick={handleAddCustomAcp}
                      disabled={!acpCustomName.trim() || !acpCustomCmd.trim()}
                      className="px-3 py-1.5 rounded-lg bg-[var(--accent)] text-white disabled:opacity-40 cursor-pointer shrink-0"
                    >
                      添加
                    </button>
                  </div>
                </div>
              </div>
            )}

            {tab === "computer_use" && (
              <div className="space-y-3.5">
                <p className="text-[var(--text-secondary)] leading-relaxed">
                  <strong>Orrery Freefall 语音屏控引擎</strong>：基于 macOS 原生{" "}
                  <code className="font-code text-[11px]">AXUIElement</code> 语义定位 +{" "}
                  <code className="font-code text-[11px]">CGWindowID</code> 独立视窗视觉接地，支持{" "}
                  <strong>预演（Dry-run）/ 后台（Background）/ 接管（Drive）</strong> 三档操控模式、全局{" "}
                  <code className="font-code text-[11px]">Esc × 2</code> 急停与 3 层安全门禁。
                </p>

                {/* Freefall Three-Mode Execution Switcher */}
                <div className="space-y-1.5">
                  <div className="text-xs font-medium text-[var(--text-primary)]">
                    操控执行模式（也可在桌宠语音条中随时一键切换）
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    {(
                      [
                        {
                          id: "dry_run" as ComputerUseMode,
                          title: "预演 Dry-run",
                          badge: "零点击",
                          desc: "仅规划并飞出AI光标指示目标，绝不发送真实键鼠事件",
                          accent: "border-amber-500/60 bg-amber-500/10",
                        },
                        {
                          id: "background" as ComputerUseMode,
                          title: "后台 Background",
                          badge: "推荐",
                          desc: "优先 AXPress / 进程定向投递，不抢鼠标与前台焦点",
                          accent: "border-sky-500/60 bg-sky-500/10",
                        },
                        {
                          id: "drive" as ComputerUseMode,
                          title: "接管 Drive",
                          badge: "需授权",
                          desc: "使用真实键鼠操作；你一动鼠标或按键立即自动让权",
                          accent: "border-[#D97757]/70 bg-[#D97757]/10",
                        },
                      ] as const
                    ).map((m) => {
                      const active =
                        (draft.computer_use.execution_mode ?? "background") ===
                        m.id;
                      return (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() =>
                            setDraft({
                              ...draft,
                              computer_use: {
                                ...draft.computer_use,
                                execution_mode: m.id,
                                prefer_non_conflicting_input:
                                  m.id !== "drive"
                                    ? true
                                    : draft.computer_use.prefer_non_conflicting_input,
                              },
                            })
                          }
                          className={`p-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                            active
                              ? `${m.accent} ring-1 ring-inset ring-current/20`
                              : "border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)]"
                          }`}
                        >
                          <div className="flex items-center justify-between gap-1 mb-1">
                            <span className="text-xs font-semibold text-[var(--text-primary)]">
                              {m.title}
                            </span>
                            <span className="px-1.5 py-0.2 rounded-full text-[9.5px] bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                              {m.badge}
                            </span>
                          </div>
                          <p className="text-[10.5px] leading-snug text-[var(--text-muted)]">
                            {m.desc}
                          </p>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Freefall Permissions Doctor */}
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 p-3 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-xs font-medium text-[var(--text-primary)]">
                      <ShieldCheck className="w-3.5 h-3.5 text-[#D97757]" />
                      <span>macOS 权限诊断（Freefall Doctor）</span>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {isTauriRuntime() &&
                        cuDoctor &&
                        (!cuDoctor.accessibility ||
                          !cuDoctor.screen_recording ||
                          !cuDoctor.input_monitoring) && (
                          <button
                            type="button"
                            onClick={() => {
                              setCuLoadingDoctor(true);
                              api
                                .computerUseRequestPermissions(false)
                                .then((doc) => {
                                  setCuDoctor(doc);
                                  setAxTrusted(doc.accessibility);
                                  const resetMsg =
                                    doc.reset_services &&
                                    doc.reset_services.length > 0
                                      ? `已清理失效旧记录（${doc.reset_services.join("、")}）并打开系统设置，勾选 Orrery 后将自动刷新状态。`
                                      : "已触发系统授权并打开对应设置面板，勾选 Orrery 后将自动刷新状态。";
                                  setCuPermNotice(resetMsg);
                                  startCuDoctorPolling();
                                })
                                .catch(() => {})
                                .finally(() => setCuLoadingDoctor(false));
                            }}
                            disabled={cuLoadingDoctor}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#D97757] text-white hover:bg-[#c56747] text-[11px] font-medium cursor-pointer disabled:opacity-50"
                          >
                            <span>一键申请权限</span>
                          </button>
                        )}
                      {isTauriRuntime() &&
                        cuDoctor &&
                        cuDoctor.adhoc_signed &&
                        (!cuDoctor.screen_recording || !cuDoctor.input_monitoring) && (
                          <button
                            type="button"
                            onClick={() => {
                              setCuLoadingDoctor(true);
                              api
                                .computerUseRequestPermissions(true)
                                .then((doc) => {
                                  setCuDoctor(doc);
                                  setAxTrusted(doc.accessibility);
                                  setCuPermNotice(
                                    "已重置所有未生效权限的旧签名缓存并打开系统设置，请重新勾选 Orrery（录屏勾选后点「重启生效」）。"
                                  );
                                  startCuDoctorPolling();
                                })
                                .catch(() => {})
                                .finally(() => setCuLoadingDoctor(false));
                            }}
                            disabled={cuLoadingDoctor}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-amber-500/40 bg-amber-500/12 text-amber-700 dark:text-amber-300 hover:bg-amber-500/20 text-[11px] font-medium cursor-pointer disabled:opacity-50"
                            title="清理所有未生效权限中残留的旧 ad-hoc CDHash 记录并重新申请"
                          >
                            <span>重置旧授权</span>
                          </button>
                        )}
                      {isTauriRuntime() &&
                        cuDoctor &&
                        !cuDoctor.screen_recording && (
                          <button
                            type="button"
                            onClick={() =>
                              api.computerUseRelaunchApp().catch(() => {})
                            }
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-600 text-white hover:bg-emerald-700 text-[11px] font-medium cursor-pointer"
                            title="已在系统设置勾选录屏？macOS 需要重启进程才能刷新权限状态"
                          >
                            <span>重启生效</span>
                          </button>
                        )}
                      <button
                        type="button"
                        onClick={() => refreshCuDoctor(true)}
                        disabled={cuLoadingDoctor}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] text-[11px] cursor-pointer disabled:opacity-50"
                      >
                        <RefreshCw
                          className={`w-3 h-3 ${cuLoadingDoctor ? "animate-spin" : ""}`}
                        />
                        <span>重新检测</span>
                      </button>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    {(
                      [
                        {
                          pane: "screen_recording" as const,
                          label: "屏幕录制",
                          ok: cuDoctor ? cuDoctor.screen_recording : null,
                          why: "截取目标窗口画面",
                        },
                        {
                          pane: "accessibility" as const,
                          label: "辅助功能",
                          ok: cuDoctor ? cuDoctor.accessibility : axTrusted,
                          why: "AX语义定位与后台点击",
                        },
                        {
                          pane: "input_monitoring" as const,
                          label: "输入监控",
                          ok: cuDoctor ? cuDoctor.input_monitoring : null,
                          why: "全局 Esc×2 与手动让权",
                        },
                        {
                          pane: "microphone" as const,
                          label: "麦克风",
                          ok:
                            cuDoctor && typeof cuDoctor.microphone === "boolean"
                              ? cuDoctor.microphone
                              : null,
                          why: "语音指令（说即点）",
                        },
                      ] as const
                    ).map((item) => (
                      <div
                        key={item.pane}
                        className="p-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] flex flex-col justify-between gap-1.5"
                      >
                        <div className="flex items-center justify-between gap-1">
                          <span className="text-[11px] font-medium text-[var(--text-primary)]">
                            {item.label}
                          </span>
                          {item.ok === true ? (
                            <span className="inline-flex items-center gap-0.5 text-[10px] text-emerald-600 dark:text-emerald-400 font-medium">
                              <CheckCircle2 className="w-3 h-3" />
                              已就绪
                            </span>
                          ) : item.ok === false ? (
                            <span className="inline-flex items-center gap-0.5 text-[10px] text-amber-600 dark:text-amber-400 font-medium">
                              <AlertCircle className="w-3 h-3" />
                              未开启
                            </span>
                          ) : (
                            <span className="text-[10px] text-[var(--text-muted)]">
                              待检测
                            </span>
                          )}
                        </div>
                        <div className="flex items-center justify-between gap-1">
                          <span className="text-[10px] text-[var(--text-muted)] truncate">
                            {item.why}
                          </span>
                          {isTauriRuntime() && item.ok === false && (
                            <button
                              type="button"
                              onClick={() => {
                                api.openMacosPrivacyPane(item.pane).catch(() => {});
                                startCuDoctorPolling();
                              }}
                              className="inline-flex items-center gap-0.5 text-[10px] text-[#D97757] hover:underline shrink-0 cursor-pointer"
                            >
                              <span>去开启</span>
                              <ArrowUpRight className="w-2.5 h-2.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                  {cuPermNotice && (
                    <div className="text-[11px] text-emerald-700 dark:text-emerald-300 bg-emerald-500/10 border border-emerald-500/25 rounded-lg px-2.5 py-1.5">
                      {cuPermNotice}
                    </div>
                  )}
                  {cuDoctor && cuDoctor.hints.length > 0 && (
                    <div className="text-[11px] text-amber-700 dark:text-amber-300 space-y-0.5 pt-0.5">
                      {cuDoctor.hints.map((h, i) => (
                        <div key={i}>• {h}</div>
                      ))}
                      <div className="text-[10.5px] text-[var(--text-muted)] pt-0.5">
                        提示：
                        {cuDoctor.adhoc_signed
                          ? "当前为临时 ad-hoc 签名，仅关掉再打开开关无法更新旧哈希；请使用上方「一键申请权限」自动清理旧记录，或运行 ./scripts/setup-dev-cert.sh 配置固定本地签名证书以永久保留授权。"
                          : "若更新版本后某项权限仍显示未开启，请点上方「一键申请权限」或在列表移除(-) Orrery 后重新勾选。"}
                      </div>
                    </div>
                  )}
                </div>

                {/* Safety Gate & Drive Opt-In Controls */}
                <div className="space-y-2 text-xs">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={Boolean(draft.computer_use.allow_drive_mode)}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          computer_use: {
                            ...draft.computer_use,
                            allow_drive_mode: e.target.checked,
                          },
                        })
                      }
                      className="accent-[#D97757]"
                    />
                    <span>
                      允许 <strong>接管（Drive）实操模式</strong>（未勾选时切到 Drive 也会自动降级为后台安全执行）
                    </span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={draft.computer_use.esc_kill_switch ?? true}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          computer_use: {
                            ...draft.computer_use,
                            esc_kill_switch: e.target.checked,
                          },
                        })
                      }
                      className="accent-[#D97757]"
                    />
                    <span>
                      开启全局 <code className="font-code text-[11px]">Esc × 2</code> 急停开关（1 秒内连按两次 Esc 立即终止所有模式下的屏控操作）
                    </span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={draft.computer_use.user_input_takeover ?? true}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          computer_use: {
                            ...draft.computer_use,
                            user_input_takeover: e.target.checked,
                          },
                        })
                      }
                      className="accent-[#D97757]"
                    />
                    <span>
                      用户优先让权（接管/预演模式下检测到真实鼠标移动或按键立即暂停并移交控制权）
                    </span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={draft.computer_use.dual_cursor_overlay}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          computer_use: {
                            ...draft.computer_use,
                            dual_cursor_overlay: e.target.checked,
                          },
                        })
                      }
                      className="accent-[#D97757]"
                    />
                    <span>显示 7 态悬浮 AI 光标浮层（倾听光环 / 思考脉冲 / 点击波纹 / 延迟遥测）</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={draft.computer_use.prefer_non_conflicting_input}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          computer_use: {
                            ...draft.computer_use,
                            prefer_non_conflicting_input: e.target.checked,
                          },
                        })
                      }
                      className="accent-[#D97757]"
                    />
                    <span>
                      优先使用后台定向窗口输入（AXPress + CGEventPostToPid，不抢占用户鼠标与桌面焦点）
                    </span>
                  </label>
                </div>
                <div className="pt-1 flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      if (!isTauriRuntime()) {
                        setCursorNotice("独立 7 态光标浮层预览仅在 macOS 桌面端运行时可用。");
                        return;
                      }
                      setCursorNotice("已触发预演光标滑行预览（1.6 秒后自动隐藏）。");
                      api.testDualCursor(620, 340, "预演 · 点击目标", true).catch((e) =>
                        setCursorNotice(`触发预览失败：${String(e)}`)
                      );
                    }}
                    className="px-3 py-1.5 rounded-lg border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] cursor-pointer text-xs"
                  >
                    预览预演光标
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (!isTauriRuntime()) {
                        setCursorNotice("仅在 macOS 桌面端运行时可用。");
                        return;
                      }
                      setCursorNotice("已展示语音倾听光环态（2 秒后自动隐藏）。");
                      api
                        .setCursorOverlayState({
                          overlayState: "listening",
                          label: "正在倾听指令…",
                          x: 620,
                          y: 300,
                          mode: draft.computer_use.execution_mode ?? "background",
                          visible: true,
                        })
                        .then(() => {
                          window.setTimeout(() => {
                            api
                              .setCursorOverlayState({
                                overlayState: "idle",
                                label: "",
                                visible: false,
                              })
                              .catch(() => {});
                          }, 2000);
                        })
                        .catch((e) => setCursorNotice(`预览失败：${String(e)}`));
                    }}
                    className="px-3 py-1.5 rounded-lg border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] cursor-pointer text-xs"
                  >
                    预览倾听光环
                  </button>
                  <button
                    type="button"
                    onClick={refreshCuWindows}
                    disabled={cuLoadingWindows}
                    className="px-3 py-1.5 rounded-lg border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] cursor-pointer disabled:opacity-50 text-xs"
                  >
                    {cuLoadingWindows ? "扫描窗口中..." : `刷新本机窗口 (${cuWindows.length})`}
                  </button>
                </div>
                {cursorNotice && (
                  <div className="p-2.5 rounded-lg bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                    {cursorNotice}
                  </div>
                )}

                {/* Live Desktop-Independent Window Capture Verifier */}
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 p-3 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-[var(--text-primary)]">
                      独立窗口截屏测试（含后台 / 被遮挡 / 其他桌面空间窗口）
                    </span>
                    <span className="text-[11px] text-[var(--text-muted)]">
                      点击任意窗口即时验证无遮挡独立截屏
                    </span>
                  </div>
                  {cuWindows.length === 0 ? (
                    <div className="text-xs text-[var(--text-muted)] py-2">
                      {cuLoadingWindows ? "正在通过 CoreGraphics 枚举窗口..." : "未检测到可用应用窗口"}
                    </div>
                  ) : (
                    <div className="max-h-44 overflow-y-auto space-y-1 pr-1">
                      {cuWindows.slice(0, 18).map((w) => (
                        <div
                          key={w.window_id}
                          className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-xs"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5 truncate">
                              <span className="font-medium text-[var(--text-primary)] truncate">
                                {w.app_name}
                              </span>
                              <span
                                className={`px-1.5 py-0.2 rounded text-[10px] shrink-0 ${
                                  w.onscreen
                                    ? "bg-emerald-500/12 text-emerald-700 dark:text-emerald-400"
                                    : "bg-sky-500/12 text-sky-700 dark:text-sky-300"
                                }`}
                              >
                                {w.onscreen ? "当前桌面" : "后台/其他桌面"}
                              </span>
                              <span className="text-[10px] font-code text-[var(--text-muted)] shrink-0">
                                #{w.window_id} · {Math.round(w.width)}×{Math.round(w.height)}
                              </span>
                            </div>
                            {w.title && (
                              <div className="text-[11px] text-[var(--text-muted)] truncate">
                                {w.title}
                              </div>
                            )}
                          </div>
                          <button
                            type="button"
                            disabled={cuCapturingId === w.window_id}
                            onClick={() => {
                              setCuCapturingId(w.window_id);
                              setCursorNotice(null);
                              api
                                .computerUseCaptureWindow(w.window_id)
                                .then(([b64, win]) => {
                                  setCuPreviewShot({ base64: b64, window: win });
                                  setCursorNotice(
                                    `已独立截取「${win.app_name}」窗口 #${win.window_id}（${Math.round(win.width)}×${Math.round(win.height)}，${win.onscreen ? "当前桌面" : "后台/其他桌面"}），未切换当前桌面。`
                                  );
                                })
                                .catch((e) =>
                                  setCursorNotice(`独立截屏失败：${String(e)}`)
                                )
                                .finally(() => setCuCapturingId(null));
                            }}
                            className="px-2 py-1 rounded-md border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] text-[11px] text-[var(--text-primary)] shrink-0 cursor-pointer disabled:opacity-50"
                          >
                            {cuCapturingId === w.window_id ? "截取中..." : "独立截屏"}
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                  {cuPreviewShot && (
                    <div className="pt-2 border-t border-[var(--border-subtle)] space-y-1.5">
                      <div className="flex items-center justify-between text-[11px] text-[var(--text-secondary)]">
                        <span>
                          独立窗口预览：{cuPreviewShot.window.app_name}
                          {cuPreviewShot.window.title ? ` — ${cuPreviewShot.window.title}` : ""} (#
                          {cuPreviewShot.window.window_id})
                        </span>
                        <button
                          type="button"
                          onClick={() => setCuPreviewShot(null)}
                          className="text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                        >
                          关闭预览
                        </button>
                      </div>
                      <img
                        src={`data:image/png;base64,${cuPreviewShot.base64}`}
                        alt={cuPreviewShot.window.app_name}
                        className="w-full max-h-56 object-contain rounded-lg border border-[var(--border-subtle)] bg-black/5"
                      />
                    </div>
                  )}
                </div>
              </div>
            )}

            {tab === "search" && (
              <div className="space-y-4">
                <div className="p-3.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)]/60 flex items-center justify-between gap-3">
                  <div>
                    <div className="font-semibold text-[var(--text-primary)]">
                      启用联网搜索（Web Search）
                    </div>
                    <p className="text-[11px] text-[var(--text-secondary)] mt-0.5 leading-relaxed">
                      开启后，Agent 在查询实时资讯、文档或事实时可自动调用指定搜索引擎（默认使用{" "}
                      <strong>Serper API</strong>）。
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={draft.web_search_enabled}
                    onClick={() =>
                      setDraft({
                        ...draft,
                        web_search_enabled: !draft.web_search_enabled,
                      })
                    }
                    className={`w-10 h-5.5 rounded-full transition-colors p-0.5 shrink-0 cursor-pointer ${
                      draft.web_search_enabled
                        ? "bg-[var(--accent)]"
                        : "bg-[var(--border-strong)]"
                    }`}
                  >
                    <span
                      className={`block w-4.5 h-4.5 rounded-full bg-white shadow-xs transition-transform ${
                        draft.web_search_enabled
                          ? "translate-x-4.5"
                          : "translate-x-0"
                      }`}
                    />
                  </button>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <span className="text-[var(--text-secondary)]">
                      默认搜索引擎
                    </span>
                    <select
                      value={draft.search.engine}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          search: {
                            ...draft.search,
                            engine: e.target.value as SearchEngineKind,
                          },
                        })
                      }
                      className="w-full px-2.5 py-1.5 rounded-lg bg-[var(--bg-main)] border border-[var(--border-subtle)]"
                    >
                      <option value="serper">
                        Serper API（Google 搜索 · 默认推荐）
                      </option>
                      <option value="tavily">Tavily AI Search</option>
                      <option value="brave">Brave Search API</option>
                      <option value="duckduckgo">
                        DuckDuckGo HTML（免费免密钥）
                      </option>
                    </select>
                  </div>

                  <div className="space-y-1">
                    <span className="text-[var(--text-secondary)]">
                      每次返回结果条数
                    </span>
                    <select
                      value={draft.search.max_results}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          search: {
                            ...draft.search,
                            max_results: Number(e.target.value),
                          },
                        })
                      }
                      className="w-full px-2.5 py-1.5 rounded-lg bg-[var(--bg-main)] border border-[var(--border-subtle)]"
                    >
                      <option value={5}>5 条（精简省 Token）</option>
                      <option value={8}>8 条（标准推荐）</option>
                      <option value={10}>10 条（深度调研）</option>
                      <option value={15}>15 条（全面检索）</option>
                    </select>
                  </div>
                </div>

                {draft.search.engine === "serper" && (
                  <div className="p-3.5 rounded-xl border border-[var(--border-subtle)] space-y-2.5">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold">
                        Serper API 密钥（google.serper.dev）
                      </span>
                      <span
                        className={`text-[10px] px-2 py-0.5 rounded-full ${
                          draft.search.serper_api_key.trim()
                            ? "bg-emerald-500/12 text-emerald-700 dark:text-emerald-400"
                            : "bg-amber-500/12 text-amber-700 dark:text-amber-300"
                        }`}
                      >
                        {draft.search.serper_api_key.trim()
                          ? "已配置"
                          : "未配置（将回退 DuckDuckGo）"}
                      </span>
                    </div>
                    <input
                      type="password"
                      value={draft.search.serper_api_key}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          search: {
                            ...draft.search,
                            serper_api_key: e.target.value,
                          },
                        })
                      }
                      placeholder="输入 Serper X-API-KEY"
                      className="w-full px-3 py-2 rounded-lg bg-[var(--bg-main)] border border-[var(--border-subtle)] font-code text-[11px] outline-none focus:border-[var(--accent)]"
                    />
                    <div className="grid grid-cols-2 gap-3">
                      <div className="space-y-1">
                        <span className="text-[var(--text-secondary)]">
                          地区代码 gl（选填，如 cn / us）
                        </span>
                        <input
                          value={draft.search.country}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              search: {
                                ...draft.search,
                                country: e.target.value,
                              },
                            })
                          }
                          placeholder="自动"
                          className="w-full px-2.5 py-1.5 rounded-lg bg-[var(--bg-main)] border border-[var(--border-subtle)] outline-none focus:border-[var(--accent)]"
                        />
                      </div>
                      <div className="space-y-1">
                        <span className="text-[var(--text-secondary)]">
                          语言代码 hl（选填，如 zh-cn / en）
                        </span>
                        <input
                          value={draft.search.language}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              search: {
                                ...draft.search,
                                language: e.target.value,
                              },
                            })
                          }
                          placeholder="自动"
                          className="w-full px-2.5 py-1.5 rounded-lg bg-[var(--bg-main)] border border-[var(--border-subtle)] outline-none focus:border-[var(--accent)]"
                        />
                      </div>
                    </div>
                  </div>
                )}

                {draft.search.engine === "tavily" && (
                  <div className="p-3.5 rounded-xl border border-[var(--border-subtle)] space-y-2">
                    <div className="font-semibold">Tavily API Key</div>
                    <input
                      type="password"
                      value={draft.search.tavily_api_key}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          search: {
                            ...draft.search,
                            tavily_api_key: e.target.value,
                          },
                        })
                      }
                      placeholder="tvly-..."
                      className="w-full px-3 py-2 rounded-lg bg-[var(--bg-main)] border border-[var(--border-subtle)] font-code text-[11px] outline-none focus:border-[var(--accent)]"
                    />
                  </div>
                )}

                {draft.search.engine === "brave" && (
                  <div className="p-3.5 rounded-xl border border-[var(--border-subtle)] space-y-2">
                    <div className="font-semibold">
                      Brave Search Subscription Token
                    </div>
                    <input
                      type="password"
                      value={draft.search.brave_api_key}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          search: {
                            ...draft.search,
                            brave_api_key: e.target.value,
                          },
                        })
                      }
                      placeholder="BSA..."
                      className="w-full px-3 py-2 rounded-lg bg-[var(--bg-main)] border border-[var(--border-subtle)] font-code text-[11px] outline-none focus:border-[var(--accent)]"
                    />
                  </div>
                )}

                <div className="space-y-1">
                  <span className="text-[var(--text-secondary)]">
                    自定义搜索接口地址（选填，留空使用官方默认端点）
                  </span>
                  <input
                    value={draft.search.custom_endpoint ?? ""}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        search: {
                          ...draft.search,
                          custom_endpoint: e.target.value || null,
                        },
                      })
                    }
                    placeholder="https://google.serper.dev/search"
                    className="w-full px-3 py-2 rounded-lg bg-[var(--bg-main)] border border-[var(--border-subtle)] font-code text-[11px] outline-none focus:border-[var(--accent)]"
                  />
                </div>

                <div className="p-3.5 rounded-xl border border-[var(--border-subtle)] space-y-2">
                  <div className="font-medium text-[var(--text-primary)]">
                    实时搜索测试
                  </div>
                  <div className="flex gap-2">
                    <input
                      value={searchTestQuery}
                      onChange={(e) => setSearchTestQuery(e.target.value)}
                      placeholder="输入测试关键词..."
                      className="flex-1 px-3 py-1.5 rounded-lg bg-[var(--bg-main)] border border-[var(--border-subtle)] outline-none focus:border-[var(--accent)]"
                    />
                    <button
                      type="button"
                      disabled={busy}
                      onClick={async () => {
                        if (!isTauriRuntime()) {
                          setSearchTestStatus(
                            "搜索引擎连通性测试仅在桌面端运行时可用。"
                          );
                          return;
                        }
                        setBusy(true);
                        setSearchTestStatus("正在调用搜索引擎测试...");
                        try {
                          await onSave(draft);
                          const res = await api.testWebSearch(searchTestQuery);
                          setSearchTestStatus(res);
                        } catch (e) {
                          setSearchTestStatus(`搜索失败：${String(e)}`);
                        } finally {
                          setBusy(false);
                        }
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[var(--accent)] text-white hover:bg-[var(--accent-hover)] font-medium cursor-pointer disabled:opacity-50 shrink-0"
                    >
                      <Zap className="w-3.5 h-3.5" />
                      <span>测试搜索</span>
                    </button>
                  </div>
                  {searchTestStatus && (
                    <pre className="p-2.5 rounded-lg bg-[var(--bg-subtle)] text-[11px] text-[var(--text-secondary)] whitespace-pre-wrap break-words font-code max-h-40 overflow-y-auto">
                      {searchTestStatus}
                    </pre>
                  )}
                </div>
              </div>
            )}

            {tab === "memory" && (
              <div className="space-y-4">
                <div className="p-3.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)]/60 flex items-center justify-between gap-3">
                  <div>
                    <div className="font-semibold text-[var(--text-primary)]">
                      启用跨会话长期记忆（Memory）
                    </div>
                    <p className="text-[11px] text-[var(--text-secondary)] mt-0.5 leading-relaxed">
                      开启后，模型会在对话中自动召回相关长期事实，并允许调用{" "}
                      <code className="font-code">memory_save</code> /{" "}
                      <code className="font-code">memory_search</code> 沉淀个人偏好。
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={draft.memory_enabled}
                    onClick={() =>
                      setDraft({ ...draft, memory_enabled: !draft.memory_enabled })
                    }
                    className={`w-10 h-5.5 rounded-full transition-colors p-0.5 shrink-0 cursor-pointer ${
                      draft.memory_enabled ? "bg-[var(--accent)]" : "bg-[var(--border-strong)]"
                    }`}
                  >
                    <span
                      className={`block w-4.5 h-4.5 rounded-full bg-white shadow-xs transition-transform ${
                        draft.memory_enabled ? "translate-x-4.5" : "translate-x-0"
                      }`}
                    />
                  </button>
                </div>

                <div className="p-3.5 rounded-xl border border-[var(--border-subtle)] space-y-2.5">
                  <div className="flex items-center justify-between">
                    <div className="font-semibold flex items-center gap-1.5">
                      <Moon className="w-3.5 h-3.5 text-[var(--accent)]" />
                      <span>OpenClaw 三阶段做梦巩固（Dreaming）</span>
                    </div>
                    <span className="text-[11px] px-2 py-0.5 rounded-full bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                      当前长期记忆：{memories.length} 条
                    </span>
                  </div>
                  <p className="text-[11px] text-[var(--text-secondary)] leading-relaxed">
                    通过 <strong>Light 暂存去重 → REM 主题反思 → Deep 6维打分晋升</strong>{" "}
                    自动提炼高价值记忆并写入 <code className="font-code">DREAMS.md</code>，同时开启
                    Recall-Loop 防护与报错污点隔离。
                  </p>
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={async () => {
                        if (!isTauriRuntime()) {
                          setDreamStatus("桌面端运行模式下可执行真实三阶段做梦整理。");
                          return;
                        }
                        setBusy(true);
                        setDreamStatus("正在执行 Light → REM → Deep 做梦整理...");
                        try {
                          const report = await api.runMemoryDreamCycle();
                          await onRefreshMemories?.();
                          setDreamStatus(
                            `整理完成：Light 暂存 ${report.diary_entry.light_staged} 条，Deep 晋升 ${report.diary_entry.deep_promoted} 条，合并 ${report.diary_entry.deep_merged} 条。`
                          );
                        } catch (e) {
                          setDreamStatus(`整理失败：${String(e)}`);
                        } finally {
                          setBusy(false);
                        }
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[var(--accent)] text-white hover:bg-[var(--accent-hover)] font-medium cursor-pointer disabled:opacity-50"
                    >
                      <Moon className="w-3.5 h-3.5" />
                      <span>立即执行做梦整理</span>
                    </button>
                    {onOpenMemoryStudio && (
                      <button
                        type="button"
                        onClick={() => {
                          onClose();
                          onOpenMemoryStudio();
                        }}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] cursor-pointer"
                      >
                        <span>打开记忆与梦境日记工作台</span>
                        <ArrowUpRight className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                  {dreamStatus && (
                    <div className="p-2 rounded-lg bg-[var(--bg-subtle)] text-[11px] text-[var(--text-secondary)]">
                      {dreamStatus}
                    </div>
                  )}
                </div>
              </div>
            )}

            {tab === "skills" && (
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="font-semibold text-[var(--text-primary)]">
                      已发现的 Skills（{skills.filter((s) => s.enabled).length} / {skills.length} 已启用）
                    </div>
                    <p className="text-[11px] text-[var(--text-secondary)] mt-0.5">
                      自动扫描应用目录、<code className="font-code">~/.agents/skills</code>、
                      <code className="font-code">~/.claude/skills</code> 与当前工作区。在对话框输入{" "}
                      <code className="font-code">/</code> 即可快速调用。
                    </p>
                  </div>
                  {onOpenSkillsStudio && (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenSkillsStudio();
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[var(--accent)] text-white hover:bg-[var(--accent-hover)] text-[11px] font-medium shrink-0 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>新建 / 管理全部</span>
                    </button>
                  )}
                </div>

                {skills.length === 0 ? (
                  <div className="p-6 text-center rounded-xl border border-dashed border-[var(--border-strong)] text-[var(--text-muted)]">
                    暂未发现任何 <code className="font-code">SKILL.md</code>，点击右上角即可创建自定义 Skill。
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div className="flex items-center gap-1 flex-wrap">
                        {SKILL_CATEGORY_TABS.map((cat) => (
                          <button
                            key={cat.id}
                            type="button"
                            onClick={() => setSettingsSkillCategory(cat.id)}
                            className={`px-2 py-1 rounded-lg text-[11px] transition-colors cursor-pointer ${
                              settingsSkillCategory === cat.id
                                ? "bg-[var(--accent-soft)] text-[var(--accent)] font-medium"
                                : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                            }`}
                          >
                            {cat.label}
                          </button>
                        ))}
                      </div>
                      <div className="relative w-44">
                        <Search className="w-3 h-3 text-[var(--text-muted)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                          value={settingsSkillQuery}
                          onChange={(e) => setSettingsSkillQuery(e.target.value)}
                          placeholder="搜索技能..."
                          className="w-full pl-7 pr-2 py-1 rounded-lg bg-[var(--bg-card)] border border-[var(--border-subtle)] text-[11px] outline-none focus:border-[var(--border-strong)]"
                        />
                      </div>
                    </div>

                    {filteredSettingsSkills.length === 0 ? (
                      <div className="p-5 text-center rounded-xl border border-dashed border-[var(--border-subtle)] text-[11px] text-[var(--text-muted)]">
                        当前分类或搜索词下暂无匹配技能。
                      </div>
                    ) : (
                      <div className="space-y-2">
                        {filteredSettingsSkills.map((sk) => {
                          const badge = skillCategoryBadge(
                            classifySkillCategory(sk)
                          );
                          return (
                            <div
                              key={sk.id}
                              className="p-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)]/50 flex items-center justify-between gap-3"
                            >
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <span className="font-medium text-[var(--text-primary)] truncate">
                                    {sk.name}
                                  </span>
                                  <code className="text-[10px] font-code px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] text-[var(--text-muted)]">
                                    /{sk.id}
                                  </code>
                                  <span
                                    className={`text-[10px] px-1.5 py-0.5 rounded-full ${badge.cls}`}
                                  >
                                    {badge.label}
                                  </span>
                                </div>
                                <div className="text-[11px] text-[var(--text-secondary)] line-clamp-2 mt-0.5 leading-relaxed">
                                  {sk.description}
                                </div>
                              </div>
                              <button
                                type="button"
                                role="switch"
                                aria-checked={sk.enabled}
                                onClick={async () => {
                                  const nextEnabled = !sk.enabled;
                                  if (isTauriRuntime()) {
                                    await api.setSkillEnabled(sk.id, nextEnabled);
                                    await onRefreshSkills?.();
                                  } else {
                                    onLocalToggleSkill?.(sk.id, nextEnabled);
                                  }
                                }}
                                className={`w-9 h-5 rounded-full transition-colors p-0.5 shrink-0 cursor-pointer ${
                                  sk.enabled
                                    ? "bg-[var(--accent)]"
                                    : "bg-[var(--border-strong)]"
                                }`}
                                title={sk.enabled ? "点击停用" : "点击启用"}
                              >
                                <span
                                  className={`block w-4 h-4 rounded-full bg-white shadow-xs transition-transform ${
                                    sk.enabled ? "translate-x-4" : "translate-x-0"
                                  }`}
                                />
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {tab === "general" && (
              <div className="space-y-3.5">
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <span className="text-[var(--text-secondary)]">界面外观</span>
                    <select
                      value={draft.theme}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          theme: e.target.value as "light" | "dark",
                        })
                      }
                      className="w-full px-2.5 py-1.5 rounded-lg bg-[var(--bg-main)] border border-[var(--border-subtle)]"
                    >
                      <option value="light">浅色经典（暖白）</option>
                      <option value="dark">深色外观（暖灰夜览）</option>
                    </select>
                  </div>
                  <div className="space-y-1">
                    <span className="text-[var(--text-secondary)]">对话字号</span>
                    <select
                      value={prefsDraft.fontSize}
                      onChange={(e) => {
                        const next = {
                          ...prefsDraft,
                          fontSize: Number(e.target.value) as 12 | 13 | 14 | 15,
                        };
                        setPrefsDraft(next);
                        onUpdateUiPrefs?.(next);
                      }}
                      className="w-full px-2.5 py-1.5 rounded-lg bg-[var(--bg-main)] border border-[var(--border-subtle)]"
                    >
                      <option value={12}>极紧凑（12px）</option>
                      <option value={13}>标准 macOS（13px · 推荐）</option>
                      <option value={14}>偏大舒适（14px）</option>
                      <option value={15}>大号阅读（15px）</option>
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <span className="text-[var(--text-secondary)]">正文字体</span>
                    <select
                      value={prefsDraft.chatFontStyle}
                      onChange={(e) => {
                        const next = {
                          ...prefsDraft,
                          chatFontStyle: e.target.value as "sans" | "serif",
                        };
                        setPrefsDraft(next);
                        onUpdateUiPrefs?.(next);
                      }}
                      className="w-full px-2.5 py-1.5 rounded-lg bg-[var(--bg-main)] border border-[var(--border-subtle)]"
                    >
                      <option value="sans">苹方无衬线（清晰现代）</option>
                      <option value="serif">衬线阅读体（杂志感）</option>
                    </select>
                  </div>
                  <div className="space-y-1">
                    <span className="text-[var(--text-secondary)]">发送快捷键</span>
                    <select
                      value={prefsDraft.sendKeyMode}
                      onChange={(e) => {
                        const next = {
                          ...prefsDraft,
                          sendKeyMode: e.target.value as "enter" | "mod_enter",
                        };
                        setPrefsDraft(next);
                        onUpdateUiPrefs?.(next);
                      }}
                      className="w-full px-2.5 py-1.5 rounded-lg bg-[var(--bg-main)] border border-[var(--border-subtle)]"
                    >
                      <option value="enter">Enter 发送 · Shift+Enter 换行</option>
                      <option value="mod_enter">⌘+Enter 发送 · Enter 换行</option>
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <span className="text-[var(--text-secondary)]">回复风格</span>
                    <select
                      value={draft.writing_style}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          writing_style: e.target.value as AppSettings["writing_style"],
                        })
                      }
                      className="w-full px-2.5 py-1.5 rounded-lg bg-[var(--bg-main)] border border-[var(--border-subtle)]"
                    >
                      <option value="normal">标准自然</option>
                      <option value="concise">简洁直给</option>
                      <option value="explanatory">详尽讲解</option>
                      <option value="formal">正式专业</option>
                    </select>
                  </div>
                  <div className="space-y-1">
                    <span className="text-[var(--text-secondary)]">深度思考预算（Tokens）</span>
                    <select
                      value={draft.thinking_budget_tokens}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          thinking_budget_tokens: Number(e.target.value),
                        })
                      }
                      className="w-full px-2.5 py-1.5 rounded-lg bg-[var(--bg-main)] border border-[var(--border-subtle)]"
                    >
                      <option value={4096}>轻量（4,096）</option>
                      <option value={8192}>标准（8,192）</option>
                      <option value={16384}>深度（16,384）</option>
                      <option value={32768}>极限推理（32,768）</option>
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <span className="text-[var(--text-secondary)]">
                      单次最大输出长度（max_tokens）
                    </span>
                    <select
                      value={draft.max_output_tokens ?? 65536}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          max_output_tokens: Number(e.target.value),
                        })
                      }
                      className="w-full px-2.5 py-1.5 rounded-lg bg-[var(--bg-main)] border border-[var(--border-subtle)]"
                    >
                      <option value={16384}>16K（16,384）</option>
                      <option value={32768}>32K（32,768）</option>
                      <option value={65536}>64K（65,536 · Agent 推荐）</option>
                      <option value={131072}>128K（131,072 · 超长代码）</option>
                    </select>
                  </div>
                  <div className="space-y-1">
                    <span className="text-[var(--text-secondary)]">
                      模型上下文上限（max_model_len）
                    </span>
                    <select
                      value={draft.context_window_tokens ?? 262144}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          context_window_tokens: Number(e.target.value),
                        })
                      }
                      className="w-full px-2.5 py-1.5 rounded-lg bg-[var(--bg-main)] border border-[var(--border-subtle)]"
                    >
                      <option value={131072}>128K（131,072）</option>
                      <option value={262144}>256K（262,144 · 推荐）</option>
                      <option value={524288}>512K（524,288）</option>
                      <option value={1000000}>1M（1,000,000）</option>
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3 items-end">
                  <div className="space-y-1">
                    <span className="text-[var(--text-secondary)]">
                      Harness 单轮最大步数（{draft.computer_use.max_steps_per_turn} 步）
                    </span>
                    <input
                      type="range"
                      min={8}
                      max={40}
                      step={2}
                      value={draft.computer_use.max_steps_per_turn}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          computer_use: {
                            ...draft.computer_use,
                            max_steps_per_turn: Number(e.target.value),
                          },
                        })
                      }
                      className="w-full accent-[#D97757] mt-1.5"
                    />
                  </div>
                  <div className="space-y-1">
                    <span className="text-[var(--text-secondary)]">默认本地工作区目录</span>
                    <input
                      value={draft.default_workspace ?? ""}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          default_workspace: e.target.value || null,
                        })
                      }
                      placeholder="~/Documents/claude-rust-workspace"
                      className="w-full px-2.5 py-1.5 rounded-lg bg-[var(--bg-main)] border border-[var(--border-subtle)] font-code text-[11px] outline-none focus:border-[var(--accent)]"
                    />
                  </div>
                </div>

                <div className="space-y-2 pt-1">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={draft.cowork_require_approval}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          cowork_require_approval: e.target.checked,
                        })
                      }
                      className="accent-[#D97757]"
                    />
                    <span>
                      Co-work 修改文件或执行常规 Bash 命令前弹窗确认（关闭即默认 --dangerously-skip-permissions 免审，但 rm -rf / sudo / mkfs / git push --force 等高危毁坏命令仍受 Sentinel 安全护栏保护）
                    </span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={draft.enable_thinking}
                      onChange={(e) =>
                        setDraft({ ...draft, enable_thinking: e.target.checked })
                      }
                      className="accent-[#D97757]"
                    />
                    <span>默认开启深度思考（Extended Thinking）</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={draft.web_search_enabled}
                      onChange={(e) =>
                        setDraft({ ...draft, web_search_enabled: e.target.checked })
                      }
                      className="accent-[#D97757]"
                    />
                    <span>允许 Agent 自主调用联网搜索（web_search）</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={prefsDraft.autoScroll}
                      onChange={(e) => {
                        const next = { ...prefsDraft, autoScroll: e.target.checked };
                        setPrefsDraft(next);
                        onUpdateUiPrefs?.(next);
                      }}
                      className="accent-[#D97757]"
                    />
                    <span>流式回复时自动跟随滚动到底部（手动上滑时自动暂停）</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={prefsDraft.completionSound}
                      onChange={(e) => {
                        const next = {
                          ...prefsDraft,
                          completionSound: e.target.checked,
                        };
                        setPrefsDraft(next);
                        onUpdateUiPrefs?.(next);
                      }}
                      className="accent-[#D97757]"
                    />
                    <span>长任务回复完成后播放轻提示音</span>
                  </label>
                </div>

                <div className="space-y-1">
                  <div className="text-[var(--text-secondary)]">
                    全局自定义系统指令
                  </div>
                  <textarea
                    rows={3}
                    value={draft.system_prompt_extra}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        system_prompt_extra: e.target.value,
                      })
                    }
                    placeholder="填写希望附加到每轮对话的个人偏好、输出格式或语言习惯（选填）..."
                    className="w-full p-2.5 rounded-lg bg-[var(--bg-main)] border border-[var(--border-subtle)] outline-none focus:border-[var(--accent)]"
                  />
                </div>
              </div>
            )}

            {tab === "shortcuts" && (
              <div className="space-y-2.5">
                <p className="text-[var(--text-secondary)]">
                  常用桌面端键盘快捷键一览（可在「外观与交互」中自定义发送键）。
                </p>
                <div className="rounded-xl border border-[var(--border-subtle)] divide-y divide-[var(--border-subtle)] overflow-hidden">
                  {[
                    ["新建对话", "⌘ N"],
                    ["全局搜索对话 / 项目 / 作品", "⌘ K"],
                    ["打开设置", "⌘ ,"],
                    ["呼出 / 聚焦私人伴侣工作台", "⌘ ⇧ L / ⌥ Space"],
                    ["展开 / 收起右侧工作台", "⌘ \\"],
                    [
                      "发送消息 / 运行中注入中途纠偏",
                      prefsDraft.sendKeyMode === "enter" ? "Enter" : "⌘ Enter",
                    ],
                    [
                      "输入框换行",
                      prefsDraft.sendKeyMode === "enter" ? "Shift + Enter" : "Enter",
                    ],
                    ["插入 Skill 技能", "/"],
                    ["关闭弹窗 / 退出幻灯片全屏演示", "Esc"],
                  ].map(([label, key]) => (
                    <div
                      key={label}
                      className="flex items-center justify-between px-3.5 py-2.5 bg-[var(--bg-main)]"
                    >
                      <span className="text-[var(--text-primary)]">{label}</span>
                      <kbd className="px-2 py-0.5 rounded-md bg-[var(--bg-subtle)] border border-[var(--border-subtle)] font-code text-[11px] text-[var(--text-secondary)]">
                        {key}
                      </kbd>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {tab === "data" && (
              <div className="space-y-3.5">
                <div className="p-3.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)]/60 space-y-1.5">
                  <div className="font-semibold text-[var(--text-primary)]">
                    本地优先存储（SQLite WAL + FTS5）
                  </div>
                  <p className="text-[11px] text-[var(--text-secondary)] leading-relaxed">
                    所有会话、作品版本、长期记忆、梦境日记与配置均保存在本机，不上传任何第三方账号服务器（除非你主动启用坚果云 WebDAV 同步）。
                  </p>
                  <div className="font-code text-[11px] px-2.5 py-1.5 rounded-lg bg-[var(--bg-main)] border border-[var(--border-subtle)] text-[var(--text-secondary)] select-all">
                    ~/Library/Application Support/claude-rust/
                  </div>
                </div>

                <div className="p-3.5 rounded-xl border border-[var(--border-subtle)] space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="font-medium">本地备份与缓存管理</span>
                    <span className="text-[11px] text-[var(--text-muted)]">
                      {sessionCount} 个会话 · {memories.length} 条记忆 · {skills.length} 个技能
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {onExportBackup && (
                      <button
                        type="button"
                        onClick={async () => {
                          const exported = await onExportBackup();
                          if (exported) {
                            setDataNotice("已导出本地会话与记忆 JSON 备份文件。");
                          }
                        }}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>导出本地 JSON 备份</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        try {
                          localStorage.removeItem("cr_ui_prefs");
                          initialUiPrefsRef.current = DEFAULT_UI_PREFS;
                          setPrefsDraft(DEFAULT_UI_PREFS);
                          onUpdateUiPrefs?.(DEFAULT_UI_PREFS);
                          setDataNotice("已恢复默认界面与字号偏好设置。");
                        } catch {
                          setDataNotice("重置偏好失败。");
                        }
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] cursor-pointer"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>重置界面与字号偏好</span>
                    </button>
                  </div>
                  {dataNotice && (
                    <div className="p-2 rounded-lg bg-[var(--bg-subtle)] text-[11px] text-[var(--text-secondary)]">
                      {dataNotice}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>

        <div className="flex items-center justify-between gap-2 px-5 py-3 border-t border-[var(--border-subtle)] bg-[var(--bg-sidebar)]">
          <div className="text-[11px] text-red-500 truncate min-w-0">
            {saveError ?? ""}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              onClick={handleCancel}
              className="px-3.5 py-1.5 rounded-lg text-xs hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              取消
            </button>
            <button
              onClick={handleSave}
              disabled={busy}
              className="px-4 py-1.5 rounded-lg text-xs font-medium bg-[var(--accent)] text-white hover:bg-[var(--accent-hover)] cursor-pointer disabled:opacity-50"
            >
              保存更改
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

interface MemoryDrawerProps {
  memories: MemoryItem[];
  onRefresh: () => Promise<void>;
  onLocalAdd?: (item: MemoryItem) => void;
  onLocalDelete?: (id: string) => void;
  onClose: () => void;
}

function memoryCategoryLabel(category: string): string {
  switch (category) {
    case "preference":
      return "偏好";
    case "profile":
      return "个人资料";
    case "project":
      return "项目背景";
    case "workflow":
      return "工作流";
    case "general":
      return "通用";
    case "untrusted":
      return "隔离信号";
    default:
      return category;
  }
}

function dreamRejectionLabel(reason: string | null): string {
  switch (reason) {
    case "tainted":
      return "污点隔离（系统提示/异常/密钥）";
    case "insufficient_recalls":
      return "召回次数不足";
    case "insufficient_query_diversity":
      return "查询场景多样性不足";
    case "below_score_threshold":
      return "综合得分未达阈值";
    case "sweep_limit_reached":
      return "已达单次晋升上限";
    default:
      return reason ?? "等待下一轮巩固";
  }
}

function formatDreamTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString("zh-CN", {
    hour12: false,
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function scorePct(val: number): number {
  return Math.round(Math.max(0, Math.min(1, val)) * 100);
}

function buildDemoDreamSweep(): {
  report: DreamSweepReport;
  candidates: DreamCandidate[];
} {
  const now = new Date().toISOString();
  const promotedMem: MemoryItem = {
    id: `demo-mem-${Date.now()}`,
    category: "preference",
    content: "代码评审与技术回复默认使用简洁中文，优先给出可直接落地的 Rust/TypeScript 示例。",
    tags: ["rust", "typescript", "简体中文"],
    importance: 5,
    source_session_id: "demo-session",
    created_at: now,
    updated_at: now,
  };
  const diaryEntry: DreamDiaryEntry = {
    id: `demo-diary-${Date.now()}`,
    swept_at: now,
    light_staged: 3,
    rem_themes: ["rust", "typescript", "工作流"],
    deep_promoted: 1,
    deep_merged: 0,
    deep_skipped: 2,
    narrative:
      "Light 阶段从近期对话去重暂存 3 条候选信号；REM 阶段识别出高频主题「rust」「typescript」「工作流」；Deep 阶段按 6 维加权打分自动晋升 1 条高置信长期记忆，拦截 1 条污点堆栈信号，另有 1 条待积累更多跨场景召回。",
  };
  const candidates: DreamCandidate[] = [
    {
      id: `cand-promoted-${Date.now()}`,
      category: "preference",
      content: promotedMem.content,
      concept_tags: ["rust", "typescript", "简体中文"],
      source_session_id: "demo-session",
      tainted: false,
      recall_count: 4,
      unique_queries: ["代码评审", "Rust 规范", "TS 类型"],
      light_hits: 3,
      rem_hits: 2,
      score: 0.84,
      score_breakdown: {
        relevance: 0.9,
        frequency: 0.88,
        query_diversity: 1.0,
        recency: 0.96,
        consolidation: 0.67,
        conceptual_richness: 0.75,
        phase_boost: 0.08,
        total: 0.84,
      },
      promoted_memory_id: promotedMem.id,
      rejection_reason: null,
      first_seen_at: now,
      last_seen_at: now,
    },
    {
      id: `cand-pending-${Date.now()}`,
      category: "workflow",
      content: "前端改动完成后始终执行 pnpm exec tsc --noEmit 检查并保持代码整洁无遗留占位。",
      concept_tags: ["pnpm", "typescript", "工程规范"],
      source_session_id: "demo-session",
      tainted: false,
      recall_count: 1,
      unique_queries: ["类型检查"],
      light_hits: 2,
      rem_hits: 1,
      score: 0.39,
      score_breakdown: {
        relevance: 0.58,
        frequency: 0.45,
        query_diversity: 0.33,
        recency: 0.98,
        consolidation: 0.33,
        conceptual_richness: 0.75,
        phase_boost: 0.04,
        total: 0.39,
      },
      promoted_memory_id: null,
      rejection_reason: "below_score_threshold",
      first_seen_at: now,
      last_seen_at: now,
    },
    {
      id: `cand-tainted-${Date.now()}`,
      category: "untrusted",
      content: "stack backtrace: panicked at worker.rs:42 (已由结构化污点门控隔离，不会进入长期记忆)",
      concept_tags: ["rust"],
      source_session_id: "demo-session",
      tainted: true,
      recall_count: 0,
      unique_queries: [],
      light_hits: 1,
      rem_hits: 0,
      score: 0.14,
      score_breakdown: {
        relevance: 0.0,
        frequency: 0.36,
        query_diversity: 0.0,
        recency: 0.98,
        consolidation: 0.33,
        conceptual_richness: 0.25,
        phase_boost: 0.0,
        total: 0.14,
      },
      promoted_memory_id: null,
      rejection_reason: "tainted",
      first_seen_at: now,
      last_seen_at: now,
    },
  ];
  return {
    report: {
      diary_entry: diaryEntry,
      promoted_memories: [promotedMem],
      rejection_counts: {
        below_score_threshold: 1,
        tainted: 1,
      },
      dreams_md_path: "~/.orrery/DREAMS.md",
    },
    candidates,
  };
}

export function MemoryModal({
  memories,
  onRefresh,
  onLocalAdd,
  onLocalDelete,
  onClose,
}: MemoryDrawerProps) {
  const [tab, setTab] = useState<"memories" | "dreaming" | "diary">("memories");
  const [content, setContent] = useState("");
  const [category, setCategory] = useState("preference");

  const [candidates, setCandidates] = useState<DreamCandidate[]>([]);
  const [diaryEntries, setDiaryEntries] = useState<DreamDiaryEntry[]>([]);
  const [latestReport, setLatestReport] = useState<DreamSweepReport | null>(
    null
  );
  const [loadingDream, setLoadingDream] = useState(false);
  const [sweeping, setSweeping] = useState(false);
  const [busyCandidateId, setBusyCandidateId] = useState<string | null>(null);
  const [dreamError, setDreamError] = useState<string | null>(null);

  const loadDreamData = async () => {
    if (!isTauriRuntime()) return;
    setLoadingDream(true);
    setDreamError(null);
    try {
      const [cands, diary] = await Promise.all([
        api.listDreamCandidates(100),
        api.listDreamDiary(30),
      ]);
      setCandidates(cands);
      setDiaryEntries(diary);
    } catch (e) {
      setDreamError(`加载梦境巩固数据失败：${String(e)}`);
    } finally {
      setLoadingDream(false);
    }
  };

  useEffect(() => {
    loadDreamData();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const add = async () => {
    if (!content.trim()) return;
    if (isTauriRuntime()) {
      await api.addMemory(category, content.trim(), [], 4);
      await onRefresh();
    } else if (onLocalAdd) {
      const now = new Date().toISOString();
      onLocalAdd({
        id: `mem-${Date.now()}`,
        category,
        content: content.trim(),
        tags: [],
        importance: 4,
        created_at: now,
        updated_at: now,
      });
    }
    setContent("");
  };

  const handleRunDreamCycle = async () => {
    if (sweeping) return;
    setSweeping(true);
    setDreamError(null);
    try {
      if (isTauriRuntime()) {
        const report = await api.runMemoryDreamCycle();
        setLatestReport(report);
        const [cands, diary] = await Promise.all([
          api.listDreamCandidates(100),
          api.listDreamDiary(30),
          onRefresh(),
        ]);
        setCandidates(cands);
        setDiaryEntries(diary);
      } else {
        const demo = buildDemoDreamSweep();
        setLatestReport(demo.report);
        setCandidates(demo.candidates);
        setDiaryEntries((prev) => [demo.report.diary_entry, ...prev]);
        for (const mem of demo.report.promoted_memories) {
          onLocalAdd?.(mem);
        }
      }
    } catch (e) {
      setDreamError(`执行做梦整理失败：${String(e)}`);
    } finally {
      setSweeping(false);
    }
  };

  const handlePromoteCandidate = async (cand: DreamCandidate) => {
    if (busyCandidateId) return;
    setBusyCandidateId(cand.id);
    setDreamError(null);
    try {
      if (isTauriRuntime()) {
        const promoted = await api.promoteDreamCandidate(cand.id);
        setCandidates((prev) =>
          prev.map((c) =>
            c.id === cand.id
              ? {
                  ...c,
                  promoted_memory_id: promoted.id,
                  rejection_reason: null,
                }
              : c
          )
        );
        await onRefresh();
      } else {
        const now = new Date().toISOString();
        const memId = `mem-promoted-${Date.now()}`;
        onLocalAdd?.({
          id: memId,
          category: cand.category === "untrusted" ? "general" : cand.category,
          content: cand.content,
          tags: cand.concept_tags,
          importance: Math.max(3, Math.round(cand.score * 5)),
          source_session_id: cand.source_session_id,
          created_at: now,
          updated_at: now,
        });
        setCandidates((prev) =>
          prev.map((c) =>
            c.id === cand.id
              ? { ...c, promoted_memory_id: memId, rejection_reason: null }
              : c
          )
        );
      }
    } catch (e) {
      setDreamError(`手动晋升失败：${String(e)}`);
    } finally {
      setBusyCandidateId(null);
    }
  };

  const handleDismissCandidate = async (candId: string) => {
    if (busyCandidateId) return;
    setBusyCandidateId(candId);
    setDreamError(null);
    try {
      if (isTauriRuntime()) {
        await api.dismissDreamCandidate(candId);
      }
      setCandidates((prev) => prev.filter((c) => c.id !== candId));
    } catch (e) {
      setDreamError(`忽略候选记忆失败：${String(e)}`);
    } finally {
      setBusyCandidateId(null);
    }
  };

  const pendingCandidateCount = candidates.filter(
    (c) => !c.promoted_memory_id
  ).length;

  const totalRejectedInReport = latestReport
    ? Object.values(latestReport.rejection_counts).reduce((a, b) => a + b, 0)
    : 0;

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-xs p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-[720px] max-w-[calc(100vw-2rem)] rounded-2xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] shadow-2xl overflow-hidden flex flex-col max-h-[82vh]"
      >
        {/* Modal Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-[var(--border-subtle)]">
          <div className="flex items-center gap-2.5">
            <Brain className="w-4 h-4 text-[var(--accent)]" />
            <h2 className="font-editorial text-lg font-semibold">
              长期记忆与做梦巩固
            </h2>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-[var(--bg-hover)] cursor-pointer"
            title="关闭 (Esc)"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 3-Tab Studio Switcher */}
        <div className="px-5 pt-2.5 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)]/60 flex items-center gap-1">
          <button
            onClick={() => setTab("memories")}
            className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium border-b-2 transition-colors cursor-pointer ${
              tab === "memories"
                ? "border-[var(--accent)] text-[var(--text-primary)]"
                : "border-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            <Brain className="w-3.5 h-3.5" />
            <span>长期记忆 ({memories.length})</span>
          </button>
          <button
            onClick={() => setTab("dreaming")}
            className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium border-b-2 transition-colors cursor-pointer ${
              tab === "dreaming"
                ? "border-[var(--accent)] text-[var(--text-primary)]"
                : "border-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            <Moon className="w-3.5 h-3.5 text-[var(--accent)]" />
            <span>做梦巩固 (Dreaming)</span>
            {pendingCandidateCount > 0 && (
              <span className="px-1.5 py-0 rounded-full text-[10px] bg-[var(--accent-soft)] text-[var(--accent)]">
                {pendingCandidateCount}
              </span>
            )}
          </button>
          <button
            onClick={() => setTab("diary")}
            className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium border-b-2 transition-colors cursor-pointer ${
              tab === "diary"
                ? "border-[var(--accent)] text-[var(--text-primary)]"
                : "border-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            <BookOpen className="w-3.5 h-3.5" />
            <span>梦境日记 (DREAMS.md)</span>
            {diaryEntries.length > 0 && (
              <span className="px-1.5 py-0 rounded-full text-[10px] bg-[var(--bg-subtle)] text-[var(--text-muted)]">
                {diaryEntries.length}
              </span>
            )}
          </button>
        </div>

        {/* TAB 1: Durable Long-Term Memories */}
        {tab === "memories" && (
          <>
            <div className="p-4 border-b border-[var(--border-subtle)] flex gap-2">
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                className="px-2.5 py-1.5 rounded-lg text-xs bg-[var(--bg-main)] border border-[var(--border-subtle)]"
              >
                <option value="preference">偏好</option>
                <option value="profile">个人资料</option>
                <option value="project">项目背景</option>
                <option value="workflow">工作流</option>
              </select>
              <input
                value={content}
                onChange={(e) => setContent(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && add()}
                placeholder="添加一条跨 Claude、OpenAI 与 Gemini 生效的长期记忆..."
                className="flex-1 px-3 py-1.5 rounded-lg text-xs bg-[var(--bg-main)] border border-[var(--border-subtle)] outline-none focus:border-[var(--accent)]"
              />
              <button
                onClick={add}
                disabled={!content.trim()}
                className="px-3 py-1.5 rounded-lg text-xs bg-[var(--accent)] text-white hover:bg-[var(--accent-hover)] disabled:opacity-40 cursor-pointer"
                title="添加记忆"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-2">
              {memories.length === 0 ? (
                <p className="text-xs text-[var(--text-secondary)] text-center py-8">
                  暂无长期记忆。你可以在上方手动添加，或切换到「做梦巩固」自动从历史对话提炼。
                </p>
              ) : (
                memories.map((m) => (
                  <div
                    key={m.id}
                    className="flex items-start justify-between gap-3 p-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-main)]"
                  >
                    <div className="space-y-1.5 min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="inline-block px-2 py-0.5 rounded-full text-[10px] font-medium bg-[var(--accent-soft)] text-[var(--accent)]">
                          {memoryCategoryLabel(m.category)}
                        </span>
                        {m.tags.map((t) => (
                          <span
                            key={t}
                            className="inline-block px-1.5 py-0.5 rounded text-[10px] bg-[var(--bg-subtle)] text-[var(--text-muted)]"
                          >
                            #{t}
                          </span>
                        ))}
                      </div>
                      <p className="text-xs leading-relaxed break-words">
                        {m.content}
                      </p>
                    </div>
                    <button
                      onClick={async () => {
                        if (isTauriRuntime()) {
                          await api.deleteMemory(m.id);
                          await onRefresh();
                        } else if (onLocalDelete) {
                          onLocalDelete(m.id);
                        }
                      }}
                      className="p-1 text-[var(--text-muted)] hover:text-red-500 cursor-pointer shrink-0"
                      title="删除记忆"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))
              )}
            </div>
          </>
        )}

        {/* TAB 2: OpenClaw 3-Phase Memory Dreaming */}
        {tab === "dreaming" && (
          <div className="flex-1 overflow-y-auto p-4 space-y-3.5 text-xs">
            {/* OpenClaw 3-Phase Pipeline Header Card */}
            <div className="p-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] space-y-3">
              <div className="flex items-start justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <Sparkles className="w-4 h-4 text-[var(--accent)]" />
                    <span className="font-semibold text-[13px] text-[var(--text-primary)]">
                      OpenClaw 三阶段做梦巩固引擎
                    </span>
                  </div>
                  <p className="text-[11.5px] text-[var(--text-secondary)] leading-relaxed">
                    自动剥离已注入回忆以防回环，并执行污点门控，将跨会话高价值信号巩固为长期记忆。
                  </p>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    onClick={loadDreamData}
                    disabled={loadingDream}
                    className="p-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer disabled:opacity-40"
                    title="刷新候选记忆"
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 ${
                        loadingDream ? "animate-spin" : ""
                      }`}
                    />
                  </button>
                  <button
                    onClick={handleRunDreamCycle}
                    disabled={sweeping}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[var(--accent)] text-white font-medium hover:bg-[var(--accent-hover)] disabled:opacity-50 cursor-pointer shadow-xs"
                  >
                    {sweeping ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="w-3.5 h-3.5" />
                    )}
                    <span>{sweeping ? "正在做梦整理..." : "立即做梦整理"}</span>
                  </button>
                </div>
              </div>

              {/* 3-Phase Flow Strip */}
              <div className="grid grid-cols-3 gap-2 pt-0.5 text-[11px]">
                <div className="px-2.5 py-2 rounded-lg bg-[var(--bg-main)] border border-[var(--border-subtle)]">
                  <div className="font-semibold text-[var(--text-primary)]">
                    1. Light 暂存去重
                  </div>
                  <div className="text-[var(--text-muted)] mt-0.5">
                    剥离回环 · 污点隔离 · 相似度合并
                  </div>
                </div>
                <div className="px-2.5 py-2 rounded-lg bg-[var(--bg-main)] border border-[var(--border-subtle)]">
                  <div className="font-semibold text-[var(--text-primary)]">
                    2. REM 主题反思
                  </div>
                  <div className="text-[var(--text-muted)] mt-0.5">
                    聚合跨会话概念主题与强化信号
                  </div>
                </div>
                <div className="px-2.5 py-2 rounded-lg bg-[var(--bg-main)] border border-[var(--border-subtle)]">
                  <div className="font-semibold text-[var(--text-primary)]">
                    3. Deep 6维打分晋升
                  </div>
                  <div className="text-[var(--text-muted)] mt-0.5">
                    6维加权门控 · 晋升长期记忆并写日记
                  </div>
                </div>
              </div>
            </div>

            {dreamError && (
              <div className="p-2.5 rounded-xl bg-red-500/10 border border-red-500/25 text-red-600 dark:text-red-400 flex items-center gap-2">
                <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                <span className="break-words">{dreamError}</span>
              </div>
            )}

            {/* Latest Sweep Summary Strip */}
            {latestReport && (
              <div className="px-3.5 py-2.5 rounded-xl bg-emerald-500/8 border border-emerald-500/25 flex flex-wrap items-center justify-between gap-2 text-[11.5px]">
                <div className="flex items-center gap-2 flex-wrap text-emerald-800 dark:text-emerald-300 font-medium">
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                  <span>
                    Light 暂存 {latestReport.diary_entry.light_staged} · Deep 晋升{" "}
                    {latestReport.diary_entry.deep_promoted} · 合并{" "}
                    {latestReport.diary_entry.deep_merged} · 拦截{" "}
                    {totalRejectedInReport}
                  </span>
                </div>
                {latestReport.dreams_md_path && (
                  <span
                    className="font-code text-[10.5px] text-[var(--text-muted)] truncate max-w-[260px]"
                    title={latestReport.dreams_md_path}
                  >
                    {latestReport.dreams_md_path}
                  </span>
                )}
              </div>
            )}

            {/* Staged Dream Candidates */}
            {loadingDream && candidates.length === 0 ? (
              <div className="flex items-center justify-center gap-2 py-10 text-[var(--text-muted)]">
                <Loader2 className="w-4 h-4 animate-spin text-[var(--accent)]" />
                <span>正在加载暂存候选记忆...</span>
              </div>
            ) : candidates.length === 0 ? (
              <div className="text-center py-10 px-4 rounded-xl border border-dashed border-[var(--border-subtle)] text-[var(--text-secondary)] space-y-1.5">
                <Moon className="w-5 h-5 mx-auto text-[var(--text-muted)]" />
                <div className="font-medium text-[var(--text-primary)]">
                  暂无做梦候选信号
                </div>
                <p className="text-[11.5px] text-[var(--text-muted)]">
                  点击右上角「立即做梦整理」扫描近期对话，提炼可晋升的长期记忆候选。
                </p>
              </div>
            ) : (
              <div className="space-y-2.5">
                {candidates.map((cand) => {
                  const totalPct = scorePct(cand.score_breakdown.total);
                  const isPromoted = Boolean(cand.promoted_memory_id);
                  const isTainted =
                    cand.tainted || cand.rejection_reason === "tainted";
                  const isBusy = busyCandidateId === cand.id;
                  const bd = cand.score_breakdown;

                  const signalPills = [
                    { label: "相关性", value: bd.relevance, weight: "30%" },
                    { label: "频次", value: bd.frequency, weight: "24%" },
                    { label: "多样性", value: bd.query_diversity, weight: "15%" },
                    { label: "时效", value: bd.recency, weight: "15%" },
                    { label: "跨天", value: bd.consolidation, weight: "10%" },
                    { label: "概念", value: bd.conceptual_richness, weight: "6%" },
                  ];

                  return (
                    <div
                      key={cand.id}
                      className={`p-3.5 rounded-xl border bg-[var(--bg-main)] space-y-2.5 ${
                        isTainted
                          ? "border-red-500/25"
                          : isPromoted
                          ? "border-emerald-500/30"
                          : "border-[var(--border-subtle)]"
                      }`}
                    >
                      {/* Top Status & Category Row */}
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-[var(--accent-soft)] text-[var(--accent)]">
                            {memoryCategoryLabel(cand.category)}
                          </span>
                          {isPromoted ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25">
                              <CheckCircle2 className="w-3 h-3" />
                              已晋升
                            </span>
                          ) : isTainted ? (
                            <span
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-red-500/12 text-red-600 dark:text-red-400 border border-red-500/25"
                              title={dreamRejectionLabel(cand.rejection_reason)}
                            >
                              <ShieldAlert className="w-3 h-3" />
                              污点隔离
                            </span>
                          ) : (
                            <span
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-amber-500/12 text-amber-800 dark:text-amber-300 border border-amber-500/25"
                              title={dreamRejectionLabel(cand.rejection_reason)}
                            >
                              待达阈值 ·{" "}
                              {dreamRejectionLabel(cand.rejection_reason)}
                            </span>
                          )}
                        </div>
                        <span className="text-[10.5px] text-[var(--text-muted)]">
                          最近出现 {formatDreamTimestamp(cand.last_seen_at)}
                        </span>
                      </div>

                      {/* Candidate Content */}
                      <p className="text-xs leading-relaxed text-[var(--text-primary)] break-words">
                        {cand.content}
                      </p>

                      {/* Concept Tags & Recall Telemetry */}
                      <div className="flex items-center justify-between gap-2 flex-wrap text-[11px] text-[var(--text-muted)]">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          {cand.concept_tags.map((tag) => (
                            <span
                              key={tag}
                              className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] text-[10px] text-[var(--text-secondary)]"
                            >
                              <Tag className="w-2.5 h-2.5 opacity-60" />
                              {tag}
                            </span>
                          ))}
                        </div>
                        <div className="flex items-center gap-2 shrink-0 text-[10.5px]">
                          <span>召回 {cand.recall_count} 次</span>
                          <span>·</span>
                          <span>{cand.unique_queries.length} 类场景</span>
                          <span>·</span>
                          <span>
                            Light {cand.light_hits} / REM {cand.rem_hits}
                          </span>
                        </div>
                      </div>

                      {/* OpenClaw 6-Signal Score Breakdown */}
                      <div className="p-2.5 rounded-lg bg-[var(--bg-card)] border border-[var(--border-subtle)]/80 space-y-2">
                        <div className="flex items-center gap-2.5">
                          <span className="text-[11px] font-semibold text-[var(--text-primary)] shrink-0">
                            总分 {totalPct}%
                          </span>
                          <div className="flex-1 h-1.5 rounded-full bg-[var(--bg-subtle)] overflow-hidden">
                            <div
                              className={`h-full rounded-full transition-all ${
                                isTainted
                                  ? "bg-red-500/70"
                                  : isPromoted || totalPct >= 42
                                  ? "bg-emerald-500"
                                  : "bg-[var(--accent)]"
                              }`}
                              style={{ width: `${Math.max(4, totalPct)}%` }}
                            />
                          </div>
                          {bd.phase_boost > 0.005 && (
                            <span
                              className="text-[10px] font-medium text-[var(--accent)] shrink-0"
                              title="Light + REM 阶段强化加成（含时间衰减）"
                            >
                              +{scorePct(bd.phase_boost)}% 加成
                            </span>
                          )}
                        </div>
                        <div className="grid grid-cols-6 gap-1">
                          {signalPills.map((sig) => (
                            <div
                              key={sig.label}
                              title={`${sig.label}（权重 ${sig.weight}）：${scorePct(
                                sig.value
                              )}%`}
                              className="px-1.5 py-1 rounded bg-[var(--bg-elevated)] border border-[var(--border-subtle)]/70 flex items-center justify-between text-[10px]"
                            >
                              <span className="text-[var(--text-muted)]">
                                {sig.label}
                              </span>
                              <span className="font-code font-medium text-[var(--text-primary)]">
                                {scorePct(sig.value)}%
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>

                      {/* One-click Actions */}
                      {!isPromoted && (
                        <div className="flex items-center justify-end gap-2 pt-0.5">
                          <button
                            onClick={() => handleDismissCandidate(cand.id)}
                            disabled={isBusy}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[var(--border-subtle)] text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-red-500 disabled:opacity-40 cursor-pointer"
                          >
                            <Trash2 className="w-3 h-3" />
                            <span>忽略</span>
                          </button>
                          <button
                            onClick={() => handlePromoteCandidate(cand)}
                            disabled={isBusy}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[var(--text-primary)] text-[var(--bg-main)] text-[11px] font-medium hover:opacity-90 disabled:opacity-40 cursor-pointer"
                            title={
                              isTainted
                                ? "该候选被标记为污点信号，点击可人工复核并强制晋升"
                                : "手动晋升为长期记忆"
                            }
                          >
                            {isBusy ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : (
                              <ArrowUpRight className="w-3 h-3" />
                            )}
                            <span>手动晋升</span>
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* TAB 3: Dream Diary (DREAMS.md) */}
        {tab === "diary" && (
          <div className="flex-1 overflow-y-auto p-4 space-y-3 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11.5px] text-[var(--text-secondary)]">
                每次做梦整理都会将 Light / REM / Deep 巩固摘要持久化至本地{" "}
                <code className="font-code">DREAMS.md</code> 梦境日记。
              </span>
              <button
                onClick={loadDreamData}
                disabled={loadingDream}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] text-[11px] text-[var(--text-secondary)] cursor-pointer shrink-0"
              >
                <RefreshCw
                  className={`w-3 h-3 ${loadingDream ? "animate-spin" : ""}`}
                />
                <span>刷新</span>
              </button>
            </div>

            {diaryEntries.length === 0 ? (
              <div className="text-center py-10 px-4 rounded-xl border border-dashed border-[var(--border-subtle)] text-[var(--text-secondary)] space-y-2">
                <BookOpen className="w-5 h-5 mx-auto text-[var(--text-muted)]" />
                <div className="font-medium text-[var(--text-primary)]">
                  尚无梦境日记记录
                </div>
                <p className="text-[11.5px] text-[var(--text-muted)]">
                  在「做梦巩固」页点击「立即做梦整理」后，主题反思与巩固叙事将按时间线归档于此。
                </p>
                <button
                  onClick={() => setTab("dreaming")}
                  className="mt-1 px-3 py-1.5 rounded-lg bg-[var(--accent)] text-white text-xs font-medium hover:bg-[var(--accent-hover)] cursor-pointer"
                >
                  前往做梦巩固
                </button>
              </div>
            ) : (
              <div className="space-y-3">
                {diaryEntries.map((entry) => (
                  <div
                    key={entry.id}
                    className="p-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-main)] space-y-2.5"
                  >
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div className="flex items-center gap-2">
                        <span className="w-2 h-2 rounded-full bg-[var(--accent)]" />
                        <span className="font-semibold text-[var(--text-primary)]">
                          {formatDreamTimestamp(entry.swept_at)} · 做梦巩固扫描
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5 text-[10.5px] flex-wrap">
                        <span className="px-2 py-0.5 rounded-full bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                          Light 暂存 {entry.light_staged}
                        </span>
                        <span className="px-2 py-0.5 rounded-full bg-emerald-500/12 text-emerald-700 dark:text-emerald-300">
                          晋升 {entry.deep_promoted}
                        </span>
                        <span className="px-2 py-0.5 rounded-full bg-sky-500/12 text-sky-700 dark:text-sky-300">
                          合并 {entry.deep_merged}
                        </span>
                        {entry.deep_skipped > 0 && (
                          <span className="px-2 py-0.5 rounded-full bg-amber-500/12 text-amber-800 dark:text-amber-300">
                            跳过 {entry.deep_skipped}
                          </span>
                        )}
                      </div>
                    </div>

                    {entry.rem_themes.length > 0 && (
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-[10.5px] text-[var(--text-muted)]">
                          REM 主题：
                        </span>
                        {entry.rem_themes.map((theme) => (
                          <span
                            key={theme}
                            className="px-2 py-0.5 rounded-full text-[10.5px] font-medium bg-[var(--accent-soft)] text-[var(--accent)]"
                          >
                            #{theme}
                          </span>
                        ))}
                      </div>
                    )}

                    <p className="text-xs leading-relaxed text-[var(--text-secondary)] whitespace-pre-wrap break-words">
                      {entry.narrative}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

interface SkillsModalProps {
  skills: SkillDescriptor[];
  onRefresh: () => Promise<void>;
  onLocalToggle?: (id: string, enabled: boolean) => void;
  onLocalCreate?: (skill: SkillDescriptor) => void;
  onClose: () => void;
}

export function SkillsModal({
  skills,
  onRefresh,
  onLocalToggle,
  onLocalCreate,
  onClose,
}: SkillsModalProps) {
  const [creating, setCreating] = useState(false);
  const [slug, setSlug] = useState("");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [instructions, setInstructions] = useState("");
  const [skillError, setSkillError] = useState<string | null>(null);
  const [category, setCategory] = useState<SkillCategory>("all");
  const [query, setQuery] = useState("");

  const filteredSkills = useMemo(() => {
    const q = query.trim().toLowerCase();
    return skills.filter((s) => {
      if (category !== "all" && classifySkillCategory(s) !== category) {
        return false;
      }
      if (!q) return true;
      return (
        s.name.toLowerCase().includes(q) ||
        s.id.toLowerCase().includes(q) ||
        s.description.toLowerCase().includes(q)
      );
    });
  }, [skills, category, query]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const handleCreate = async () => {
    const cleanSlug = slug.trim();
    const cleanName = name.trim();
    if (!cleanSlug || !cleanName) return;
    if (skills.some((s) => s.id.toLowerCase() === cleanSlug.toLowerCase())) {
      setSkillError(`技能标识 "${cleanSlug}" 已存在，请更换其他标识。`);
      return;
    }
    setSkillError(null);
    try {
      if (isTauriRuntime()) {
        await api.createSkill(cleanSlug, cleanName, description, instructions);
        await onRefresh();
      } else if (onLocalCreate) {
        onLocalCreate({
          id: cleanSlug,
          name: cleanName,
          description: description.trim(),
          path: `~/.claude/skills/${cleanSlug}/SKILL.md`,
          source: "local",
          enabled: true,
          body_preview: instructions.trim().slice(0, 140),
        });
      }
      setCreating(false);
      setSlug("");
      setName("");
      setDescription("");
      setInstructions("");
    } catch (e) {
      setSkillError(`创建技能失败：${String(e)}`);
    }
  };

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-xs p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-xl rounded-2xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] shadow-2xl overflow-hidden flex flex-col max-h-[82vh]"
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-[var(--border-subtle)]">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-[var(--accent)]" />
            <h2 className="font-editorial text-lg font-semibold">
              Skills 技能管理 (SKILL.md)
            </h2>
            <span className="text-[11px] px-2 py-0.5 rounded-full bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
              已启用 {skills.filter((s) => s.enabled).length} / {skills.length}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => setCreating(!creating)}
              className="px-2.5 py-1 rounded-lg text-xs bg-[var(--accent)] text-white hover:bg-[var(--accent-hover)] cursor-pointer"
            >
              + 新建 Skill
            </button>
            <button
              onClick={onClose}
              className="p-1.5 rounded-lg hover:bg-[var(--bg-hover)] cursor-pointer"
              title="关闭 (Esc)"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {creating && (
          <div className="p-4 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] space-y-2 text-xs">
            <div className="grid grid-cols-2 gap-2">
              <input
                value={slug}
                onChange={(e) => setSlug(e.target.value)}
                placeholder="技能标识（如 ppt-reviewer）"
                className="px-2.5 py-1.5 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)] outline-none"
              />
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="显示名称（如 PPT 质检专家）"
                className="px-2.5 py-1.5 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)] outline-none"
              />
            </div>
            <input
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="简要描述何时应触发该技能..."
              className="w-full px-2.5 py-1.5 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)] outline-none"
            />
            <textarea
              rows={3}
              value={instructions}
              onChange={(e) => setInstructions(e.target.value)}
              placeholder="输入写入 SKILL.md 的详细 Markdown 执行指令..."
              className="w-full p-2.5 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)] outline-none"
            />
            {skillError && (
              <div className="p-2 rounded-lg bg-red-500/10 border border-red-500/25 text-red-600 dark:text-red-400 text-[11px]">
                {skillError}
              </div>
            )}
            <div className="flex justify-end gap-2">
              <button
                onClick={() => {
                  setCreating(false);
                  setSkillError(null);
                }}
                className="px-3 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                取消
              </button>
              <button
                onClick={handleCreate}
                disabled={!slug.trim() || !name.trim()}
                className="px-3 py-1.5 rounded-lg bg-[var(--accent)] text-white disabled:opacity-40 cursor-pointer"
              >
                创建 SKILL.md
              </button>
            </div>
          </div>
        )}

        <div className="px-4 py-2.5 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)]/60 flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-1 flex-wrap">
            {SKILL_CATEGORY_TABS.map((cat) => (
              <button
                key={cat.id}
                type="button"
                onClick={() => setCategory(cat.id)}
                className={`px-2.5 py-1 rounded-lg text-[11px] transition-colors cursor-pointer ${
                  category === cat.id
                    ? "bg-[var(--accent-soft)] text-[var(--accent)] font-medium"
                    : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                {cat.label}
              </button>
            ))}
          </div>
          <div className="relative w-44">
            <Search className="w-3 h-3 text-[var(--text-muted)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索技能..."
              className="w-full pl-7 pr-2 py-1 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[11px] outline-none focus:border-[var(--border-strong)]"
            />
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-2.5">
          {filteredSkills.length === 0 ? (
            <p className="text-xs text-[var(--text-secondary)] text-center py-8">
              {skills.length === 0
                ? "暂未发现本地 Skills，点击右上角「+ 新建 Skill」创建一个自定义技能。"
                : "当前分类或搜索词下暂无匹配技能。"}
            </p>
          ) : (
            filteredSkills.map((s) => {
              const catBadge = skillCategoryBadge(classifySkillCategory(s));
              return (
                <div
                  key={s.id}
                  className="flex items-start justify-between gap-3 p-3.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-main)]"
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="text-xs font-semibold">{s.name}</span>
                      <span className="text-[10px] font-code px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                        /{s.id}
                      </span>
                      <span
                        className={`text-[10px] px-1.5 py-0.5 rounded-full ${catBadge.cls}`}
                      >
                        {catBadge.label}
                      </span>
                      {s.source === "workspace" && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-emerald-500/12 text-emerald-700 dark:text-emerald-300">
                          工作区
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                      {s.description || s.body_preview}
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    checked={s.enabled}
                    onChange={async (e) => {
                      const checked = e.target.checked;
                      if (isTauriRuntime()) {
                        await api.setSkillEnabled(s.id, checked);
                        await onRefresh();
                      } else if (onLocalToggle) {
                        onLocalToggle(s.id, checked);
                      }
                    }}
                    className="mt-1 accent-[#D97757] cursor-pointer shrink-0"
                    title={s.enabled ? "禁用此 Skill" : "启用此 Skill"}
                  />
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
