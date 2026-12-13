import { memo, useEffect, useMemo, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import {
  AlertCircle,
  AlertTriangle,
  AppWindow,
  Award,
  Check,
  CheckCircle2,
  ChevronDown,
  Code2,
  Download,
  Eye,
  FileSpreadsheet,
  FileText,
  FolderTree,
  Globe,
  Layers,
  LayoutGrid,
  Loader2,
  Monitor,
  Palette,
  Pin,
  Plus,
  Presentation,
  RefreshCw,
  RotateCcw,
  Scale,
  Smartphone,
  Sparkles,
  Tablet,
  X,
} from "lucide-react";
import {
  api,
  DEFAULT_DESIGN_DIRECTIONS,
  evaluateDesignArtifactFallback,
  isTauriRuntime,
} from "../api";
import type {
  Artifact,
  ArtifactKind,
  ArtifactVersion,
  BrowserPageSnapshot,
  DesignCanvasDocument,
  DesignCritiqueReport,
  DesignDirection,
  PanelistScore,
} from "../types";
import { ArtifactPreview } from "./ArtifactPreview";
import { BrowserStudio } from "./BrowserStudio";
import { CoworkPanel } from "./CoworkPanel";
import {
  createStarterDesignCanvas,
  DesignStudio,
  parseDesignCanvasDocument,
} from "./DesignStudio";
import { LiveBuildStage } from "./LiveBuildStage";
import {
  exportOfficeDocumentWithDialog,
  exportPresentationWithDialog,
  saveTextWithDialog,
  type PptExportFormat,
} from "../utils/exportHelper";
import {
  DocxModel,
  OfficeStudio,
  PresentationModel,
  WorkbookModel,
} from "./OfficeStudio";
import {
  buildWhiteboardSvg,
  WhiteboardData,
  WhiteboardStudio,
} from "./WhiteboardStudio";

export interface StreamingToolInfo {
  id: string;
  name: string;
  bytes: number;
  lines: number;
  targetLabel?: string | null;
  previewTail?: string | null;
  focusCount?: number;
}

interface Props {
  sessionId: string;
  workspaceDir: string | null;
  artifacts: Artifact[];
  activeArtifactId: string | null;
  artifactSelectNonce?: number;
  browserForceNativeNonce?: number;
  pendingBrowserUrl?: string | null;
  streamingTool?: StreamingToolInfo | null;
  obscuredByModal: boolean;
  onSelectArtifact: (id: string) => void;
  onArtifactSaved: (artifact: Artifact) => void;
  onSurgicalEdit?: (prompt: string) => void;
  onClose: () => void;
}

function streamingToolTargetTab(toolName: string): StudioTab | null {
  if (toolName === "artifact_upsert") return "artifact";
  if (
    toolName === "office_create_docx" ||
    toolName === "office_create_xlsx" ||
    toolName === "office_create_pptx" ||
    toolName === "office_create_pptx_from_svgs" ||
    toolName === "office_ppt_upsert_slide" ||
    toolName.startsWith("office_ppt") ||
    toolName.startsWith("office_docx") ||
    toolName.startsWith("office_xlsx")
  ) {
    return "office";
  }
  if (
    toolName === "design_canvas_upsert" ||
    toolName === "design_artboard_patch"
  ) {
    return "design";
  }
  if (
    toolName === "whiteboard_update" ||
    toolName === "whiteboard_upsert" ||
    toolName.startsWith("whiteboard")
  ) {
    return "whiteboard";
  }
  if (
    toolName === "workspace_write_file" ||
    toolName === "workspace_edit_file" ||
    toolName === "workspace_run_command" ||
    toolName === "shell_exec"
  ) {
    return "files";
  }
  if (toolName.startsWith("browser_")) return "browser";
  return null;
}

function artifactBadgeMeta(kind: ArtifactKind) {
  switch (kind) {
    case "pptx":
      return { label: "PPT", Icon: Presentation, color: "text-orange-500" };
    case "xlsx":
      return { label: "Excel", Icon: FileSpreadsheet, color: "text-emerald-600" };
    case "docx":
      return { label: "Word", Icon: FileText, color: "text-blue-500" };
    case "whiteboard":
      return { label: "白板", Icon: LayoutGrid, color: "text-[var(--accent)]" };
    case "design":
      return { label: "Design", Icon: Palette, color: "text-violet-500" };
    case "browser":
      return { label: "网页", Icon: Globe, color: "text-indigo-500" };
    case "html":
      return { label: "HTML", Icon: Globe, color: "text-sky-500" };
    case "react":
      return { label: "React", Icon: Sparkles, color: "text-[var(--accent)]" };
    case "svg":
      return { label: "SVG", Icon: Palette, color: "text-purple-500" };
    case "mermaid":
      return { label: "图表", Icon: Layers, color: "text-violet-500" };
    case "markdown":
      return { label: "MD", Icon: FileText, color: "text-[var(--text-secondary)]" };
    default:
      return { label: "代码", Icon: Code2, color: "text-[var(--text-secondary)]" };
  }
}

type StudioTab = "artifact" | "design" | "whiteboard" | "office" | "browser" | "files";

const STARTER_ARTIFACTS: Record<
  "react" | "html" | "svg" | "mermaid",
  { title: string; language: string; content: string }
> = {
  react: {
    title: "未命名 React 作品",
    language: "tsx",
    content: `import React from "react";

export default function App() {
  return (
    <div className="p-6 font-sans text-neutral-800">
      <h1>新建 React 空白画布</h1>
    </div>
  );
}`,
  },
  html: {
    title: "未命名 HTML 页面",
    language: "html",
    content: `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>未命名页面</title>
</head>
<body>
</body>
</html>`,
  },
  svg: {
    title: "未命名 SVG 图形",
    language: "svg",
    content: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 200" width="320" height="200">
</svg>`,
  },
  mermaid: {
    title: "未命名流程图",
    language: "mermaid",
    content: `graph LR
  A[开始] --> B[结束]`,
  },
};

function panelistDisplayLabel(panelist: PanelistScore): string {
  switch (panelist.role) {
    case "critic":
      return "审美与布局 Critic";
    case "brand":
      return "品牌与 Token";
    case "a11y":
      return "无障碍 A11y";
    case "copy":
      return "文案真实度 Copy";
    default:
      return panelist.label;
  }
}

function roleTagLabel(role: PanelistScore["role"]): string {
  switch (role) {
    case "critic":
      return "Critic";
    case "brand":
      return "Brand";
    case "a11y":
      return "A11y";
    case "copy":
      return "Copy";
  }
}

function buildCritiqueIterationPrompt(
  artifact: Artifact,
  report: DesignCritiqueReport,
  direction: DesignDirection | null
): string {
  const scoreSummary = report.panelists
    .map(
      (p) =>
        `- ${panelistDisplayLabel(p)}（权重 ${Math.round(p.weight * 100)}%）：${p.score}/100 — ${p.summary}`
    )
    .join("\n");

  const mustFix = report.issues.filter((i) => i.severity === "must_fix");
  const shouldFix = report.issues.filter((i) => i.severity === "should_fix");

  const formatIssue = (
    item: DesignCritiqueReport["issues"][number],
    idx: number
  ) =>
    `${idx + 1}. [${roleTagLabel(item.role)}] ${item.title}\n   - 问题详情：${item.detail}\n   - 改进建议：${item.suggestion}`;

  const mustFixSection =
    mustFix.length > 0
      ? `【必改项 Must-Fix（${mustFix.length}）】\n${mustFix.map(formatIssue).join("\n")}`
      : "【必改项 Must-Fix】无";

  const shouldFixSection =
    shouldFix.length > 0
      ? `【建议优化项 Should-Fix（${shouldFix.length}）】\n${shouldFix.map(formatIssue).join("\n")}`
      : "【建议优化项 Should-Fix】无";

  const directionSection = direction
    ? `\n【目标设计方向令牌：${direction.label}（${direction.id}）】\n\`\`\`css\n${direction.root_css}\n\`\`\``
    : "";

  return `请根据 OpenDesign Design Jury 第 ${report.round} 轮评审报告，对作品《${artifact.title}》（id=${artifact.id}, kind=${artifact.kind}）进行针对性迭代升级：

当前综合得分：${report.composite}/100（交付阈值 ${report.threshold}，决策：${report.decision.toUpperCase()}）
${scoreSummary}

${mustFixSection}

${shouldFixSection}${directionSection}

请通过 \`artifact_upsert\` 保留相同 \`id="${artifact.id}"\` 更新优化后的完整代码，逐项解决所有必改与高优先级建议，完成后再次调用 \`design_critique_artifact\` 复检，确保综合评分达到交付标准（SHIP）。`;
}

const NON_CREATIVE_ARTIFACT_KINDS = new Set<ArtifactKind>([
  "whiteboard",
  "design",
  "docx",
  "xlsx",
  "pptx",
  "browser",
]);

export const Workbench = memo(function Workbench({
  sessionId,
  workspaceDir,
  artifacts,
  activeArtifactId,
  artifactSelectNonce = 0,
  browserForceNativeNonce = 0,
  pendingBrowserUrl = null,
  streamingTool = null,
  obscuredByModal,
  onSelectArtifact,
  onArtifactSaved,
  onSurgicalEdit,
  onClose,
}: Props) {
  const [closedArtifactIds, setClosedArtifactIds] = useState<Set<string>>(
    () => new Set()
  );

  const openArtifacts = useMemo(
    () => artifacts.filter((a) => !closedArtifactIds.has(a.id)),
    [artifacts, closedArtifactIds]
  );

  const activeArtifact = useMemo(() => {
    if (activeArtifactId && !closedArtifactIds.has(activeArtifactId)) {
      const exact = openArtifacts.find((a) => a.id === activeArtifactId);
      if (exact) return exact;
    }
    return openArtifacts[0] ?? null;
  }, [openArtifacts, activeArtifactId, closedArtifactIds]);

  const creativeArtifact = useMemo(() => {
    if (activeArtifact && !NON_CREATIVE_ARTIFACT_KINDS.has(activeArtifact.kind)) {
      return activeArtifact;
    }
    return (
      openArtifacts.find((a) => !NON_CREATIVE_ARTIFACT_KINDS.has(a.kind)) ??
      null
    );
  }, [activeArtifact, openArtifacts]);

  const browserArtifact = useMemo(
    () => artifacts.find((a) => a.kind === "browser") ?? null,
    [artifacts]
  );
  const officeArtifact = useMemo(
    () =>
      artifacts.find(
        (a) => a.kind === "pptx" || a.kind === "docx" || a.kind === "xlsx"
      ) ?? null,
    [artifacts]
  );
  const whiteboardArtifact = useMemo(
    () => artifacts.find((a) => a.kind === "whiteboard") ?? null,
    [artifacts]
  );
  const designArtifact = useMemo(
    () =>
      (activeArtifact?.kind === "design" ? activeArtifact : null) ??
      artifacts.find((a) => a.kind === "design") ??
      null,
    [activeArtifact, artifacts]
  );
  const [designDoc, setDesignDoc] = useState<DesignCanvasDocument>(() =>
    createStarterDesignCanvas("Orrery Design 画布")
  );
  const lastDesignSyncKeyRef = useRef<string>("");
  useEffect(() => {
    if (!designArtifact) return;
    const syncKey = `${designArtifact.id}:${designArtifact.version}`;
    if (lastDesignSyncKeyRef.current === syncKey) return;
    lastDesignSyncKeyRef.current = syncKey;
    setDesignDoc(parseDesignCanvasDocument(designArtifact.content, designArtifact.title));
  }, [designArtifact]);

  const [studioTab, setStudioTab] = useState<StudioTab>("artifact");
  const [viewMode, setViewMode] = useState<"preview" | "code">("preview");
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  const [versions, setVersions] = useState<ArtifactVersion[]>([]);
  const [selectedVersion, setSelectedVersion] = useState<number | null>(null);
  const [viewport, setViewport] = useState<"desktop" | "tablet" | "mobile">(
    "desktop"
  );
  const [commentMode, setCommentMode] = useState(false);
  const [pinDraft, setPinDraft] = useState<{
    xPct: number;
    yPct: number;
    note: string;
  } | null>(null);
  const [quickNewOpen, setQuickNewOpen] = useState(false);
  const quickNewRef = useRef<HTMLDivElement>(null);
  const [worksMenuOpen, setWorksMenuOpen] = useState(false);
  const worksMenuRef = useRef<HTMLDivElement>(null);
  const [liveBrowserArtifactId, setLiveBrowserArtifactId] = useState<
    string | null
  >(null);

  // OpenDesign Direction Token Tweaks & Design Jury Critique Theater state
  const [directions, setDirections] = useState<DesignDirection[]>(
    DEFAULT_DESIGN_DIRECTIONS
  );
  const [activeDirectionId, setActiveDirectionId] = useState<string | null>(
    null
  );
  const [tweaksOpen, setTweaksOpen] = useState(false);
  const tweaksRef = useRef<HTMLDivElement>(null);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const exportMenuRef = useRef<HTMLDivElement>(null);

  const [critiqueOpen, setCritiqueOpen] = useState(false);
  const [critiqueLoading, setCritiqueLoading] = useState(false);
  const [critiqueRound, setCritiqueRound] = useState(0);
  const [critiqueReport, setCritiqueReport] =
    useState<DesignCritiqueReport | null>(null);
  const [critiqueArtifactKey, setCritiqueArtifactKey] = useState<string | null>(
    null
  );

  // Hydrate OpenDesign directions from Rust backend in Tauri runtime
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let active = true;
    api
      .listDesignDirections()
      .then((list) => {
        if (active && Array.isArray(list) && list.length > 0) {
          setDirections(list);
        }
      })
      .catch(() => {
        // Keep built-in directions fallback
      });
    return () => {
      active = false;
    };
  }, []);

  const activeDirection = useMemo(
    () =>
      activeDirectionId
        ? directions.find((d) => d.id === activeDirectionId) ?? null
        : null,
    [directions, activeDirectionId]
  );

  // Reset critique panel state when switching to another creative artifact
  useEffect(() => {
    setCritiqueReport(null);
    setCritiqueRound(0);
    setCritiqueOpen(false);
    setCritiqueArtifactKey(null);
    setTweaksOpen(false);
  }, [creativeArtifact?.id]);

  // Close dropdowns / popovers / comment mode on outside click or Escape
  useEffect(() => {
    if (!quickNewOpen && !commentMode && !tweaksOpen && !exportMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (
        quickNewOpen &&
        quickNewRef.current &&
        !quickNewRef.current.contains(e.target as Node)
      ) {
        setQuickNewOpen(false);
      }
      if (
        tweaksOpen &&
        tweaksRef.current &&
        !tweaksRef.current.contains(e.target as Node)
      ) {
        setTweaksOpen(false);
      }
      if (
        exportMenuOpen &&
        exportMenuRef.current &&
        !exportMenuRef.current.contains(e.target as Node)
      ) {
        setExportMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setQuickNewOpen(false);
        setTweaksOpen(false);
        setExportMenuOpen(false);
        setPinDraft(null);
        setCommentMode(false);
      }
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [quickNewOpen, commentMode, tweaksOpen, exportMenuOpen]);

function createEmptyWhiteboard(): WhiteboardData {
  return { nodes: [], edges: [], strokes: [] };
}

function createEmptyDocx(): DocxModel {
  return { title: "", subtitle: "", blocks: [] };
}

function createEmptyXlsx(): WorkbookModel {
  return {
    title: "",
    sheets: [
      {
        name: "Sheet1",
        rows: [
          ["", "", "", "", ""],
          ["", "", "", "", ""],
          ["", "", "", "", ""],
          ["", "", "", "", ""],
          ["", "", "", "", ""],
        ],
      },
    ],
  };
}

function createEmptyPptx(): PresentationModel {
  return {
    title: "",
    theme_bg: "#0F1117",
    theme_accent: "#D97757",
    slides: [],
  };
}

// Whiteboard state (blank by default for fresh sessions)
  const [wbData, setWbData] = useState<WhiteboardData>(() =>
    createEmptyWhiteboard()
  );

  // Office state (blank by default for fresh sessions)
  const [officeKind, setOfficeKind] = useState<"docx" | "xlsx" | "pptx">(
    "pptx"
  );
  const [docxData, setDocxData] = useState<DocxModel>(() => createEmptyDocx());
  const [xlsxData, setXlsxData] = useState<WorkbookModel>(() =>
    createEmptyXlsx()
  );
  const [pptxData, setPptxData] = useState<PresentationModel>(() =>
    createEmptyPptx()
  );

  // Browser state (blank by default for fresh sessions)
  const [browserUrl, setBrowserUrl] = useState("");
  const [browserSnap, setBrowserSnap] = useState<BrowserPageSnapshot | null>(
    null
  );

  // Reset per-session studio canvases when switching to a different conversation
  useEffect(() => {
    setClosedArtifactIds(new Set());
    setWbData(createEmptyWhiteboard());
    setDesignDoc(createStarterDesignCanvas("Orrery Design 画布"));
    setDocxData(createEmptyDocx());
    setXlsxData(createEmptyXlsx());
    setPptxData(createEmptyPptx());
    setBrowserUrl("");
    setBrowserSnap(null);
    setLiveBrowserArtifactId(null);
    setStudioTab("artifact");
    setViewingLiveBuild(true);
  }, [sessionId]);

  const versionedArtifact =
    studioTab === "artifact" ? creativeArtifact : activeArtifact;

  // Load version history when versionedArtifact changes & reset surgical pin state
  useEffect(() => {
    setPinDraft(null);
    setCommentMode(false);
    if (!versionedArtifact) {
      setVersions([]);
      setSelectedVersion(null);
      return;
    }
    setSelectedVersion(versionedArtifact.version);
    if (isTauriRuntime()) {
      api
        .listArtifactVersions(versionedArtifact.id)
        .then(setVersions)
        .catch(() => setVersions([]));
    } else {
      setVersions([
        {
          artifact_id: versionedArtifact.id,
          version: versionedArtifact.version,
          title: versionedArtifact.title,
          content: versionedArtifact.content,
          created_at: versionedArtifact.updated_at,
        },
      ]);
    }
  }, [versionedArtifact?.id, versionedArtifact?.version]);

  useEffect(() => {
    if (!worksMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (
        worksMenuRef.current &&
        !worksMenuRef.current.contains(e.target as Node)
      ) {
        setWorksMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setWorksMenuOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [worksMenuOpen]);

  const lastLocalOfficeSaveKeyRef = useRef<string>("");
  const [agentOfficeVer, setAgentOfficeVer] = useState<{
    docx: number;
    xlsx: number;
    pptx: number;
  }>({ docx: 0, xlsx: 0, pptx: 0 });

  const routeArtifactIntoStudio = (art: Artifact) => {
    if (art.kind === "design") {
      setStudioTab("design");
      setDesignDoc(parseDesignCanvasDocument(art.content, art.title));
    } else if (art.kind === "whiteboard") {
      setStudioTab("whiteboard");
      try {
        const parsed = JSON.parse(art.content);
        if (Array.isArray(parsed.nodes)) {
          setWbData({
            nodes: parsed.nodes,
            edges: Array.isArray(parsed.edges) ? parsed.edges : [],
            strokes: Array.isArray(parsed.strokes) ? parsed.strokes : [],
          });
        }
      } catch {
        // ignore malformed json
      }
    } else if (
      art.kind === "docx" ||
      art.kind === "xlsx" ||
      art.kind === "pptx"
    ) {
      const saveKey = `${art.id}:${art.version}`;
      if (lastLocalOfficeSaveKeyRef.current === saveKey) {
        return;
      }
      setStudioTab("office");
      setOfficeKind(art.kind);
      try {
        const parsed = JSON.parse(art.content);
        if (art.kind === "docx") {
          setDocxData(parsed);
          setAgentOfficeVer((v) => ({ ...v, docx: art.version }));
        }
        if (art.kind === "xlsx") {
          setXlsxData(parsed);
          setAgentOfficeVer((v) => ({ ...v, xlsx: art.version }));
        }
        if (art.kind === "pptx") {
          setPptxData(parsed);
          setAgentOfficeVer((v) => ({ ...v, pptx: art.version }));
        }
      } catch {
        // ignore
      }
    } else if (art.kind === "browser") {
      setStudioTab("browser");
      let rawUrl = "";
      try {
        const snap = JSON.parse(art.content) as BrowserPageSnapshot;
        setBrowserSnap(snap);
        rawUrl = snap.url || "";
      } catch {
        rawUrl = art.file_path || "";
      }
      if (rawUrl) {
        if (
          isTauriRuntime() &&
          /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i.test(
            rawUrl
          )
        ) {
          api
            .resolveLocalPreviewUrl(rawUrl, workspaceDir)
            .then((resolved) => {
              setBrowserUrl(resolved);
              if (resolved !== rawUrl) {
                flashSaved("已自动从本地文件恢复实时网页预览");
              }
            })
            .catch(() => setBrowserUrl(rawUrl));
        } else {
          setBrowserUrl(rawUrl);
        }
      }
    } else {
      setStudioTab("artifact");
    }
  };

  const [viewingLiveBuild, setViewingLiveBuild] = useState(true);
  const lastStreamToolIdRef = useRef<string | null>(null);
  const lastStreamFocusRef = useRef<number>(0);

  const streamingTab = streamingTool
    ? streamingToolTargetTab(streamingTool.name)
    : null;

  useEffect(() => {
    if (!streamingTool) {
      lastStreamToolIdRef.current = null;
      return;
    }
    const target = streamingToolTargetTab(streamingTool.name);
    const isNewTool = lastStreamToolIdRef.current !== streamingTool.id;
    const focusBump =
      (streamingTool.focusCount ?? 0) > lastStreamFocusRef.current;
    if (isNewTool || focusBump) {
      lastStreamToolIdRef.current = streamingTool.id;
      lastStreamFocusRef.current = streamingTool.focusCount ?? 0;
      if (target) {
        setStudioTab(target);
      }
      if (
        streamingTool.name === "office_create_pptx" ||
        streamingTool.name === "office_create_pptx_from_svgs" ||
        streamingTool.name === "office_ppt_upsert_slide" ||
        streamingTool.name.startsWith("office_ppt")
      ) {
        setOfficeKind("pptx");
      } else if (
        streamingTool.name === "office_create_docx" ||
        streamingTool.name.startsWith("office_docx")
      ) {
        setOfficeKind("docx");
      } else if (
        streamingTool.name === "office_create_xlsx" ||
        streamingTool.name.startsWith("office_xlsx")
      ) {
        setOfficeKind("xlsx");
      }
      setViewingLiveBuild(true);
    }
  }, [streamingTool?.id, streamingTool?.name, streamingTool?.focusCount]);

  const selectAndRouteArtifact = (art: Artifact) => {
    setWorksMenuOpen(false);
    setViewingLiveBuild(false);
    setClosedArtifactIds((prev) => {
      if (!prev.has(art.id)) return prev;
      const next = new Set(prev);
      next.delete(art.id);
      return next;
    });
    onSelectArtifact(art.id);
    routeArtifactIntoStudio(art);
  };

  const closeWorkTab = (art: Artifact) => {
    const nextClosed = new Set(closedArtifactIds);
    nextClosed.add(art.id);
    setClosedArtifactIds(nextClosed);

    const remaining = artifacts.filter((a) => !nextClosed.has(a.id));
    if (activeArtifact?.id === art.id) {
      if (art.kind === "browser") {
        setBrowserUrl("");
        setBrowserSnap(null);
      }
      if (remaining.length > 0) {
        onSelectArtifact(remaining[0].id);
        routeArtifactIntoStudio(remaining[0]);
      } else {
        setStudioTab("artifact");
      }
    }
  };

  // Re-open an explicitly selected artifact when user clicks it from chat card or sidebar
  useEffect(() => {
    if (!activeArtifactId || artifactSelectNonce === 0) return;
    setClosedArtifactIds((prev) => {
      if (!prev.has(activeArtifactId)) return prev;
      const next = new Set(prev);
      next.delete(activeArtifactId);
      return next;
    });
  }, [activeArtifactId, artifactSelectNonce]);

  const lastBrowserForceNonceRef = useRef<number>(browserForceNativeNonce);
  useEffect(() => {
    if (browserForceNativeNonce === lastBrowserForceNonceRef.current) return;
    lastBrowserForceNonceRef.current = browserForceNativeNonce;
    const browserArtId = `browser-${sessionId}`;
    setClosedArtifactIds((prev) => {
      if (!prev.has(browserArtId)) return prev;
      const next = new Set(prev);
      next.delete(browserArtId);
      return next;
    });
    if (pendingBrowserUrl && pendingBrowserUrl.trim()) {
      setBrowserUrl(pendingBrowserUrl.trim());
    }
    setStudioTab("browser");
    setViewingLiveBuild(false);
  }, [browserForceNativeNonce, pendingBrowserUrl, sessionId]);

  const studioTabRef = useRef<StudioTab>(studioTab);
  studioTabRef.current = studioTab;
  const liveBrowserArtifactIdRef = useRef<string | null>(liveBrowserArtifactId);
  liveBrowserArtifactIdRef.current = liveBrowserArtifactId;
  const lastArtifactSelectNonceRef = useRef<number>(artifactSelectNonce);

  // Route incoming artifact into the right studio tab (including re-clicks via artifactSelectNonce)
  useEffect(() => {
    const nonceChanged = artifactSelectNonce !== lastArtifactSelectNonceRef.current;
    lastArtifactSelectNonceRef.current = artifactSelectNonce;
    if (!activeArtifact) return;
    if (
      !nonceChanged &&
      studioTabRef.current === "browser" &&
      liveBrowserArtifactIdRef.current &&
      activeArtifact.id === liveBrowserArtifactIdRef.current
    ) {
      return;
    }
    routeArtifactIntoStudio(activeArtifact);
  }, [activeArtifact, artifactSelectNonce]);

  const saveNoticeTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (saveNoticeTimerRef.current !== null) {
        window.clearTimeout(saveNoticeTimerRef.current);
      }
    };
  }, []);

  const flashSaved = (msg: string) => {
    if (saveNoticeTimerRef.current !== null) {
      window.clearTimeout(saveNoticeTimerRef.current);
    }
    setSaveNotice(msg);
    saveNoticeTimerRef.current = window.setTimeout(() => {
      setSaveNotice(null);
      saveNoticeTimerRef.current = null;
    }, 2200);
  };

  const createStarterArtifact = async (
    kind: "react" | "html" | "svg" | "mermaid"
  ) => {
    setQuickNewOpen(false);
    const tpl = STARTER_ARTIFACTS[kind];
    const now = new Date().toISOString();
    const art: Artifact = {
      id: `art-${kind}-${Date.now()}`,
      session_id: sessionId,
      title: tpl.title,
      kind: kind as ArtifactKind,
      language: tpl.language,
      content: tpl.content,
      file_path: null,
      version: 1,
      created_at: now,
      updated_at: now,
    };
    const saved = isTauriRuntime() ? await api.saveArtifact(art) : art;
    onArtifactSaved(saved);
    onSelectArtifact(saved.id);
    setStudioTab("artifact");
    setViewMode("preview");
    flashSaved(`已新建 ${tpl.title}`);
  };

  const saveWhiteboard = async () => {
    const now = new Date().toISOString();
    const existing = artifacts.find(
      (a) =>
        (activeArtifact?.kind === "whiteboard" && a.id === activeArtifact.id) ||
        a.id === `wb-${sessionId}`
    );
    const art: Artifact = {
      id: existing?.id ?? `wb-${sessionId}`,
      session_id: sessionId,
      title: existing?.title || "实时协作白板",
      kind: "whiteboard",
      language: "json",
      content: JSON.stringify(wbData, null, 2),
      file_path: null,
      version: (existing?.version ?? 0) + 1,
      created_at: existing?.created_at ?? now,
      updated_at: now,
    };
    const saved = isTauriRuntime() ? await api.saveArtifact(art) : art;
    onArtifactSaved(saved);
    flashSaved("白板已保存");
  };

  const saveDesign = async (docOverride?: DesignCanvasDocument) => {
    const targetDoc = docOverride ?? designDoc;
    const now = new Date().toISOString();
    const existing = artifacts.find(
      (a) =>
        (activeArtifact?.kind === "design" && a.id === activeArtifact.id) ||
        a.id === `design-${sessionId}` ||
        a.kind === "design"
    );
    const art: Artifact = {
      id: existing?.id ?? `design-${sessionId}`,
      session_id: sessionId,
      title: targetDoc.title || existing?.title || "Orrery Design 画布",
      kind: "design",
      language: "json",
      content: JSON.stringify(targetDoc, null, 2),
      file_path: null,
      version: (existing?.version ?? 0) + 1,
      created_at: existing?.created_at ?? now,
      updated_at: now,
    };
    const saved = isTauriRuntime() ? await api.saveArtifact(art) : art;
    onArtifactSaved(saved);
    flashSaved("设计画布已保存");
  };

  const createStarterDesign = async () => {
    setQuickNewOpen(false);
    const starter = createStarterDesignCanvas("Orrery Design 画布");
    setDesignDoc(starter);
    setStudioTab("design");
    await saveDesign(starter);
  };

  const officeDirtyKindRef = useRef<"docx" | "xlsx" | "pptx" | null>(null);
  const officeSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const persistOfficeSnapshot = async (silent = false) => {
    const now = new Date().toISOString();
    const content =
      officeKind === "docx"
        ? JSON.stringify(docxData, null, 2)
        : officeKind === "xlsx"
        ? JSON.stringify(xlsxData, null, 2)
        : JSON.stringify(pptxData, null, 2);
    const title =
      officeKind === "docx"
        ? docxData.title
        : officeKind === "xlsx"
        ? xlsxData.title
        : pptxData.title;
    const existing = artifacts.find(
      (a) =>
        (activeArtifact?.kind === officeKind && a.id === activeArtifact.id) ||
        a.id === `${officeKind}-${sessionId}` ||
        a.kind === officeKind
    );
    // Silent auto-save only updates an existing Office artifact; never auto-create
    // blank ghost artifacts just because the user switched tabs to inspect Word/Excel/Slides.
    if (silent && !existing) {
      officeDirtyKindRef.current = null;
      return;
    }
    const art: Artifact = {
      id: existing?.id ?? `${officeKind}-${sessionId}`,
      session_id: sessionId,
      title: title || (officeKind === "docx" ? "未命名文档" : officeKind === "xlsx" ? "未命名工作簿" : "未命名演示"),
      kind: officeKind,
      language: "json",
      content,
      file_path: existing?.file_path ?? null,
      version: (existing?.version ?? 0) + 1,
      created_at: existing?.created_at ?? now,
      updated_at: now,
    };
    const saved = isTauriRuntime() ? await api.saveArtifact(art) : art;
    officeDirtyKindRef.current = null;
    lastLocalOfficeSaveKeyRef.current = `${saved.id}:${saved.version}`;
    onArtifactSaved(saved);
    if (!silent) {
      const kindLabel =
        officeKind === "docx"
          ? "Word"
          : officeKind === "xlsx"
          ? "Excel"
          : "幻灯片";
      flashSaved(
        saved.file_path ? `${kindLabel} 已写入磁盘` : `${kindLabel} 已保存`
      );
    }
  };

  const saveOffice = async () => {
    if (officeSaveTimerRef.current) {
      clearTimeout(officeSaveTimerRef.current);
      officeSaveTimerRef.current = null;
    }
    await persistOfficeSnapshot(false);
  };

  // Debounced auto-save when the user manually edits an existing Word / Excel / PPT artifact
  useEffect(() => {
    if (officeDirtyKindRef.current !== officeKind || studioTab !== "office") return;
    if (officeSaveTimerRef.current) clearTimeout(officeSaveTimerRef.current);
    officeSaveTimerRef.current = setTimeout(() => {
      officeSaveTimerRef.current = null;
      if (officeDirtyKindRef.current === officeKind) {
        void persistOfficeSnapshot(true);
      }
    }, 800);
    return () => {
      if (officeSaveTimerRef.current) {
        clearTimeout(officeSaveTimerRef.current);
        officeSaveTimerRef.current = null;
      }
    };
  }, [docxData, xlsxData, pptxData, officeKind, studioTab]);

  const handleOfficeAskAssistant = async (prompt: string) => {
    if (!onSurgicalEdit) return;
    if (officeSaveTimerRef.current) {
      clearTimeout(officeSaveTimerRef.current);
      officeSaveTimerRef.current = null;
    }
    // Always flush the current Office canvas into SQLite/disk before asking Agent to co-edit
    try {
      await persistOfficeSnapshot(true);
    } catch {
      // Non-fatal; still forward prompt
    }
    onSurgicalEdit(prompt);
  };

  const handleOpenOfficeFile = async () => {
    if (!isTauriRuntime()) {
      flashSaved("桌面端支持直接打开本地 Office 文件");
      return;
    }
    const selected = await open({
      multiple: false,
      filters: [{ name: "Office 文档", extensions: ["docx", "xlsx", "pptx"] }],
    });
    if (typeof selected === "string") {
      const art = await api.openOfficeFile(sessionId, selected);
      onArtifactSaved(art);
      onSelectArtifact(art.id);
    }
  };

  const versionContent =
    selectedVersion !== null
      ? versions.find((v) => v.version === selectedVersion)?.content
      : undefined;

  const exportPptArtifact = async (format: PptExportFormat) => {
    const useLiveOfficePpt = studioTab === "office" && officeKind === "pptx";
    const fallbackArt =
      activeArtifact?.kind === "pptx"
        ? activeArtifact
        : artifacts.find((a) => a.kind === "pptx") ?? activeArtifact;
    if (!useLiveOfficePpt && !fallbackArt) return;
    setExportMenuOpen(false);
    setExporting(true);
    try {
      const contentToExport = useLiveOfficePpt
        ? JSON.stringify(pptxData)
        : fallbackArt!.id === versionedArtifact?.id && versionContent !== undefined
        ? versionContent
        : fallbackArt!.content;
      const titleToExport = useLiveOfficePpt
        ? pptxData.title || fallbackArt?.title || "演示文稿"
        : fallbackArt?.title || "演示文稿";
      const res = await exportPresentationWithDialog({
        title: titleToExport,
        modelJson: contentToExport,
        format,
      });
      if (!res.cancelled) {
        flashSaved(`已导出 ${res.filename}`);
      }
    } catch (e) {
      flashSaved(`导出失败：${String(e)}`);
    } finally {
      setExporting(false);
    }
  };

  const downloadActiveArtifact = async (
    targetArtifact: Artifact | null = versionedArtifact ?? activeArtifact
  ) => {
    if (!targetArtifact) return;
    const contentToExport =
      targetArtifact.id === versionedArtifact?.id && versionContent !== undefined
        ? versionContent
        : targetArtifact.content;
    setExporting(true);
    try {
      if (
        targetArtifact.kind === "docx" ||
        targetArtifact.kind === "xlsx"
      ) {
        const res = await exportOfficeDocumentWithDialog({
          title: targetArtifact.title || "document",
          kind: targetArtifact.kind,
          modelJson: contentToExport,
        });
        if (!res.cancelled) {
          flashSaved(`已导出 ${res.filename}`);
        }
        return;
      }

      if (targetArtifact.kind === "pptx") {
        const res = await exportPresentationWithDialog({
          title: targetArtifact.title || "演示文稿",
          modelJson: contentToExport,
          format: "pptx",
        });
        if (!res.cancelled) {
          flashSaved(`已导出 ${res.filename}`);
        }
        return;
      }

      const ext =
        targetArtifact.kind === "html"
          ? "html"
          : targetArtifact.kind === "react"
          ? "tsx"
          : targetArtifact.kind === "svg"
          ? "svg"
          : targetArtifact.kind === "mermaid"
          ? "mmd"
          : targetArtifact.kind === "markdown"
          ? "md"
          : targetArtifact.kind === "whiteboard" ||
            targetArtifact.kind === "design" ||
            targetArtifact.kind === "browser"
          ? "json"
          : targetArtifact.language?.trim() || "txt";
      const mime =
        targetArtifact.kind === "html"
          ? "text/html;charset=utf-8"
          : targetArtifact.kind === "svg"
          ? "image/svg+xml;charset=utf-8"
          : targetArtifact.kind === "markdown"
          ? "text/markdown;charset=utf-8"
          : targetArtifact.kind === "whiteboard" ||
            targetArtifact.kind === "design" ||
            targetArtifact.kind === "browser"
          ? "application/json;charset=utf-8"
          : "text/plain;charset=utf-8";
      const res = await saveTextWithDialog({
        suggestedName: targetArtifact.title || "artifact",
        extension: ext,
        filterLabel: `${ext.toUpperCase()} 文件 (.${ext})`,
        content: contentToExport,
        mime,
      });
      if (!res.cancelled) {
        flashSaved(`已导出 ${res.filename}`);
      }
    } catch (e) {
      flashSaved(`导出失败：${String(e)}`);
    } finally {
      setExporting(false);
    }
  };

  const handleTopBarDownload = async () => {
    if (studioTab === "whiteboard") {
      setExporting(true);
      try {
        const hasDrawable =
          wbData.nodes.length > 0 || (wbData.strokes?.length ?? 0) > 0;
        const wbTitle = whiteboardArtifact?.title || "whiteboard";
        const res = hasDrawable
          ? await saveTextWithDialog({
              suggestedName: wbTitle,
              extension: "svg",
              filterLabel: "SVG 矢量图 (.svg)",
              content: buildWhiteboardSvg(wbData),
              mime: "image/svg+xml;charset=utf-8",
            })
          : await saveTextWithDialog({
              suggestedName: wbTitle,
              extension: "json",
              filterLabel: "白板数据 (.json)",
              content: JSON.stringify(wbData, null, 2),
              mime: "application/json;charset=utf-8",
            });
        if (!res.cancelled) {
          flashSaved(`已导出 ${res.filename}`);
        }
      } catch (e) {
        flashSaved(`导出失败：${String(e)}`);
      } finally {
        setExporting(false);
      }
      return;
    }

    if (studioTab === "office") {
      if (officeKind === "pptx") {
        setExportMenuOpen((v) => !v);
        return;
      }
      setExporting(true);
      try {
        const title =
          officeKind === "docx"
            ? docxData.title || "Word文档"
            : xlsxData.title || "Excel工作簿";
        const modelJson =
          officeKind === "docx"
            ? JSON.stringify(docxData)
            : JSON.stringify(xlsxData);
        const res = await exportOfficeDocumentWithDialog({
          title,
          kind: officeKind,
          modelJson,
        });
        if (!res.cancelled) {
          flashSaved(`已导出 ${res.filename}`);
        }
      } catch (e) {
        flashSaved(`导出失败：${String(e)}`);
      } finally {
        setExporting(false);
      }
      return;
    }

    if (studioTab === "artifact") {
      if (!creativeArtifact) return;
      await downloadActiveArtifact(creativeArtifact);
      return;
    }

    if (studioTab === "browser") {
      if (browserArtifact) {
        await downloadActiveArtifact(browserArtifact);
        return;
      }
      if (browserSnap) {
        setExporting(true);
        try {
          const res = await saveTextWithDialog({
            suggestedName: browserSnap.title || "webpage-snapshot",
            extension: "json",
            filterLabel: "网页快照 (.json)",
            content: JSON.stringify(browserSnap, null, 2),
            mime: "application/json;charset=utf-8",
          });
          if (!res.cancelled) {
            flashSaved(`已导出 ${res.filename}`);
          }
        } catch (e) {
          flashSaved(`导出失败：${String(e)}`);
        } finally {
          setExporting(false);
        }
      }
    }
  };

  const buildArtifactPreviewHtml = (art: Artifact, rawContent: string): string => {
    const dirCss =
      supportsDirectionTweaks && activeDirection
        ? `<style id="orrery-direction-override">${activeDirection.root_css}</style>`
        : "";

    if (art.kind === "svg") {
      return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"/><meta name="viewport" content="width=device-width,initial-scale=1.0"/><title>${art.title}</title><style>html,body{margin:0;height:100%;display:flex;align-items:center;justify-content:center;background:#f7f7f5;}svg{max-width:96vw;max-height:96vh;}</style></head><body>${rawContent}</body></html>`;
    }
    if (
      art.kind === "html" ||
      (art.kind === "react" && /^\s*<!doctype html|^\s*<html/i.test(rawContent))
    ) {
      if (/<html[\s>]/i.test(rawContent)) {
        return dirCss && /<\/head>/i.test(rawContent)
          ? rawContent.replace(/<\/head>/i, `${dirCss}</head>`)
          : rawContent;
      }
      return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"/><meta name="viewport" content="width=device-width,initial-scale=1.0"/><title>${art.title}</title>${dirCss}</head><body>${rawContent}</body></html>`;
    }
    // React / Markdown / Code fallback preview wrapper
    const escaped = rawContent
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
    return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"/><meta name="viewport" content="width=device-width,initial-scale=1.0"/><title>${art.title}</title><style>body{font-family:-apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;max-width:860px;margin:24px auto;padding:0 20px;line-height:1.65;color:#1a1a18;}pre{background:#f5f4f0;padding:16px;border-radius:12px;overflow:auto;font-size:12.5px;}</style></head><body><h2>${art.title}</h2><pre><code>${escaped}</code></pre></body></html>`;
  };

  const openActiveArtifactInBrowser = async () => {
    if (!creativeArtifact) return;
    const contentToRender =
      creativeArtifact.id === versionedArtifact?.id && versionContent !== undefined
        ? versionContent
        : creativeArtifact.content;
    const html = buildArtifactPreviewHtml(creativeArtifact, contentToRender);
    if (isTauriRuntime()) {
      try {
        const liveUrl = await api.publishBrowserPreview(
          creativeArtifact.id,
          html
        );
        setLiveBrowserArtifactId(creativeArtifact.id);
        setBrowserUrl(liveUrl);
        setStudioTab("browser");
        flashSaved("已在内置浏览器中实时打开");
      } catch (e) {
        flashSaved(`内置浏览器打开失败：${String(e)}`);
      }
    } else {
      const blob = new Blob([html], { type: "text/html;charset=utf-8" });
      const blobUrl = URL.createObjectURL(blob);
      setLiveBrowserArtifactId(creativeArtifact.id);
      setBrowserUrl(blobUrl);
      setStudioTab("browser");
      flashSaved("已在内置浏览器中打开预览");
    }
  };

  // Auto-refresh built-in browser whenever the previewed webpage artifact is updated by AI
  useEffect(() => {
    if (
      studioTab !== "browser" ||
      !liveBrowserArtifactId ||
      !activeArtifact ||
      activeArtifact.id !== liveBrowserArtifactId
    ) {
      return;
    }
    if (!isTauriRuntime()) return;
    const html = buildArtifactPreviewHtml(
      activeArtifact,
      versionContent ?? activeArtifact.content
    );
    api
      .publishBrowserPreview(activeArtifact.id, html)
      .then((liveUrl) => setBrowserUrl(liveUrl))
      .catch(() => {});
  }, [activeArtifact?.content, activeArtifact?.version, activeDirectionId]);

  const supportsDirectionTweaks =
    creativeArtifact !== null &&
    (creativeArtifact.kind === "html" || creativeArtifact.kind === "react");

  const supportsDesignJury =
    creativeArtifact !== null &&
    (creativeArtifact.kind === "html" ||
      creativeArtifact.kind === "react" ||
      creativeArtifact.kind === "svg");

  const currentArtifactKey = creativeArtifact
    ? `${creativeArtifact.id}:v${selectedVersion ?? creativeArtifact.version}:${activeDirectionId ?? "orig"}`
    : null;

  const runDesignCritique = async (incrementRound = true) => {
    if (!creativeArtifact || !supportsDesignJury) return;
    const contentToReview =
      creativeArtifact.id === versionedArtifact?.id && versionContent !== undefined
        ? versionContent
        : creativeArtifact.content;
    const nextRound = incrementRound ? critiqueRound + 1 : Math.max(1, critiqueRound);
    setCritiqueOpen(true);
    setCritiqueLoading(true);
    try {
      let report: DesignCritiqueReport;
      if (isTauriRuntime()) {
        try {
          report = await api.critiqueDesignArtifact({
            content: contentToReview,
            kind: creativeArtifact.kind,
            directionId: activeDirectionId,
            round: nextRound,
          });
        } catch {
          report = evaluateDesignArtifactFallback({
            content: contentToReview,
            kind: creativeArtifact.kind,
            directionId: activeDirectionId,
            round: nextRound,
          });
        }
      } else {
        report = evaluateDesignArtifactFallback({
          content: contentToReview,
          kind: creativeArtifact.kind,
          directionId: activeDirectionId,
          round: nextRound,
        });
      }
      setCritiqueReport(report);
      setCritiqueRound(report.round);
      setCritiqueArtifactKey(currentArtifactKey);
    } finally {
      setCritiqueLoading(false);
    }
  };

  const handleToggleCritique = () => {
    if (!creativeArtifact || !supportsDesignJury) return;
    if (critiqueOpen && critiqueReport && critiqueArtifactKey === currentArtifactKey) {
      setCritiqueOpen(false);
      return;
    }
    if (!critiqueReport || critiqueArtifactKey !== currentArtifactKey) {
      void runDesignCritique(true);
    } else {
      setCritiqueOpen(true);
    }
  };

  const sendCritiqueIteration = () => {
    if (!creativeArtifact || !critiqueReport || !onSurgicalEdit) return;
    onSurgicalEdit(
      buildCritiqueIterationPrompt(creativeArtifact, critiqueReport, activeDirection)
    );
    flashSaved("已将 Design Jury 评审意见发送给 AI 迭代");
  };

  const isLightPreviewBg =
    viewMode === "preview" &&
    creativeArtifact &&
    (creativeArtifact.kind === "html" || creativeArtifact.kind === "svg");

  const creativeSourceContent = creativeArtifact
    ? creativeArtifact.id === versionedArtifact?.id &&
      versionContent !== undefined
      ? versionContent
      : creativeArtifact.content
    : "";

  const canOpenCreativeInBrowser = Boolean(
    creativeArtifact &&
      (creativeArtifact.kind === "html" ||
        creativeArtifact.kind === "svg" ||
        (creativeArtifact.kind === "react" &&
          /^\s*<!doctype html|^\s*<html/i.test(creativeSourceContent)))
  );

  const canTopBarExport =
    studioTab === "whiteboard" ||
    studioTab === "office" ||
    (studioTab === "artifact" && Boolean(creativeArtifact)) ||
    (studioTab === "browser" && Boolean(browserArtifact || browserSnap));

  const standaloneTargetArtifact: Artifact | null =
    studioTab === "artifact"
      ? creativeArtifact
      : studioTab === "office"
      ? (activeArtifact?.kind === officeKind
          ? activeArtifact
          : artifacts.find((a) => a.kind === officeKind)) ?? officeArtifact
      : studioTab === "design"
      ? activeArtifact?.kind === "design"
        ? activeArtifact
        : designArtifact
      : studioTab === "whiteboard"
      ? activeArtifact?.kind === "whiteboard"
        ? activeArtifact
        : whiteboardArtifact
      : studioTab === "browser"
      ? activeArtifact?.kind === "browser"
        ? activeArtifact
        : browserArtifact
      : null;

  return (
    <div className="h-full flex flex-col border-l border-[var(--border-subtle)] bg-[var(--bg-elevated)]">
      {/* Multi-Tab Top Strip (h-11) */}
      <div className="h-11 shrink-0 flex items-center justify-between px-2 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] gap-1">
        <div className="flex items-center gap-1 min-w-0 flex-1">
          <div className="flex items-center gap-1 overflow-x-auto min-w-0 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            {(
              [
                {
                  id: "artifact",
                  label: creativeArtifact ? creativeArtifact.title : "智能作品",
                  icon: Sparkles,
                },
                {
                  id: "design",
                  label: designArtifact ? designArtifact.title : "Design 画布",
                  icon: Palette,
                },
                { id: "whiteboard", label: "协作白板", icon: LayoutGrid },
                {
                  id: "office",
                  label:
                    officeKind === "pptx"
                      ? pptxData.title || "幻灯片"
                      : officeKind === "xlsx"
                      ? xlsxData.title || "电子表格"
                      : docxData.title || "Word 文档",
                  icon:
                    officeKind === "pptx"
                      ? Presentation
                      : officeKind === "xlsx"
                      ? FileSpreadsheet
                      : FileText,
                },
                { id: "browser", label: "内置浏览器", icon: Globe },
                { id: "files", label: "本地工作区", icon: FolderTree },
              ] as const
            ).map((t) => {
              const Icon = t.icon;
              const active = studioTab === t.id;
              const isStreamingHere = streamingTab === t.id;
              return (
                <button
                  key={t.id}
                  onClick={() => setStudioTab(t.id)}
                  className={`flex items-center gap-1.5 px-2 py-1 rounded-lg text-xs font-medium whitespace-nowrap transition-colors cursor-pointer max-w-[132px] ${
                    active
                      ? "bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-2xs border border-[var(--border-subtle)]"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  }`}
                  title={t.label}
                >
                  <Icon
                    className={`w-3.5 h-3.5 shrink-0 ${
                      isStreamingHere ? "text-[var(--accent)]" : ""
                    }`}
                  />
                  <span className="truncate">{t.label}</span>
                  {isStreamingHere && (
                    <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent)] animate-pulse shrink-0" />
                  )}
                </button>
              );
            })}
          </div>

          {/* `+` Quick-New Tab Dropdown */}
          <div ref={quickNewRef} className="relative shrink-0">
            <button
              onClick={() => setQuickNewOpen((v) => !v)}
              className="p-1.5 rounded-lg text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              title="新建作品 / Office 文档 / 协作白板"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
            {quickNewOpen && (
              <div className="absolute right-0 top-full mt-1.5 w-48 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] shadow-2xl p-1.5 z-40 text-xs space-y-0.5">
                <div className="px-2 py-1 text-[10px] font-semibold tracking-wider text-[var(--text-muted)]">
                  新建工作台标签
                </div>
                <button
                  onClick={() => void createStarterDesign()}
                  className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-left cursor-pointer"
                >
                  <Palette className="w-3.5 h-3.5 text-violet-500" />
                  <span>Design 多画板画布</span>
                </button>
                <button
                  onClick={() => createStarterArtifact("react")}
                  className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-left cursor-pointer"
                >
                  <Sparkles className="w-3.5 h-3.5 text-[var(--accent)]" />
                  <span>React 交互原型</span>
                </button>
                <button
                  onClick={() => createStarterArtifact("html")}
                  className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-left cursor-pointer"
                >
                  <Code2 className="w-3.5 h-3.5 text-blue-500" />
                  <span>HTML 页面预览</span>
                </button>
                <button
                  onClick={() => createStarterArtifact("svg")}
                  className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-left cursor-pointer"
                >
                  <Sparkles className="w-3.5 h-3.5 text-purple-500" />
                  <span>SVG 矢量图形</span>
                </button>
                <button
                  onClick={() => createStarterArtifact("mermaid")}
                  className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-left cursor-pointer"
                >
                  <LayoutGrid className="w-3.5 h-3.5 text-emerald-600" />
                  <span>Mermaid 流程图</span>
                </button>
                <div className="my-1 border-t border-[var(--border-subtle)]" />
                <button
                  onClick={() => {
                    setQuickNewOpen(false);
                    setOfficeKind("pptx");
                    setStudioTab("office");
                  }}
                  className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-left cursor-pointer"
                >
                  <Presentation className="w-3.5 h-3.5 text-orange-500" />
                  <span>Slides 演示文稿</span>
                </button>
                <button
                  onClick={() => {
                    setQuickNewOpen(false);
                    setOfficeKind("xlsx");
                    setStudioTab("office");
                  }}
                  className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-left cursor-pointer"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600" />
                  <span>Excel 电子表格</span>
                </button>
                <button
                  onClick={() => {
                    setQuickNewOpen(false);
                    setOfficeKind("docx");
                    setStudioTab("office");
                  }}
                  className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-left cursor-pointer"
                >
                  <FileText className="w-3.5 h-3.5 text-blue-600" />
                  <span>Word 文档</span>
                </button>
                <button
                  onClick={() => {
                    setQuickNewOpen(false);
                    setStudioTab("whiteboard");
                  }}
                  className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-left cursor-pointer"
                >
                  <LayoutGrid className="w-3.5 h-3.5 text-[var(--accent)]" />
                  <span>实时协作白板</span>
                </button>
                <button
                  onClick={() => {
                    setQuickNewOpen(false);
                    setStudioTab("browser");
                  }}
                  className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-left cursor-pointer"
                >
                  <Globe className="w-3.5 h-3.5 text-indigo-500" />
                  <span>原生嵌入式浏览器</span>
                </button>
              </div>
            )}
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {saveNotice && (
            <span className="text-[11px] text-emerald-600 dark:text-emerald-400 font-medium px-1">
              {saveNotice}
            </span>
          )}
          {canTopBarExport && (
            <div ref={exportMenuRef} className="relative">
              <button
                type="button"
                onClick={() => void handleTopBarDownload()}
                disabled={exporting}
                className="p-1.5 rounded-lg text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer disabled:opacity-50"
                title="导出当前内容到本地文件"
              >
                {exporting ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent)]" />
                ) : (
                  <Download className="w-3.5 h-3.5" />
                )}
              </button>
              {exportMenuOpen && (
                <div className="absolute right-0 top-full mt-1.5 w-52 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] shadow-2xl p-1.5 z-50 text-xs space-y-0.5">
                  <div className="px-2.5 py-1 text-[10px] font-semibold tracking-wider text-[var(--text-muted)]">
                    选择演示文稿导出格式
                  </div>
                  <button
                    type="button"
                    onClick={() => void exportPptArtifact("pptx")}
                    className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-left cursor-pointer"
                  >
                    <Presentation className="w-3.5 h-3.5 text-orange-500 shrink-0" />
                    <span>PowerPoint (.pptx)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void exportPptArtifact("pdf")}
                    className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-left cursor-pointer"
                  >
                    <FileText className="w-3.5 h-3.5 text-rose-500 shrink-0" />
                    <span>16:9 矢量 PDF (.pdf)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void exportPptArtifact("html")}
                    className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-left cursor-pointer"
                  >
                    <Globe className="w-3.5 h-3.5 text-sky-500 shrink-0" />
                    <span>独立网页演示 (.html)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void exportPptArtifact("markdown")}
                    className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-left cursor-pointer"
                  >
                    <Code2 className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                    <span>Markdown 大纲 (.md)</span>
                  </button>
                </div>
              )}
            </div>
          )}
          {standaloneTargetArtifact && (
            <button
              type="button"
              onClick={() => {
                if (isTauriRuntime()) {
                  api
                    .openArtifactWindow(
                      standaloneTargetArtifact.id,
                      standaloneTargetArtifact.title
                    )
                    .catch(() => {});
                } else {
                  flashSaved("独立窗口仅在桌面端可用");
                }
              }}
              className="p-1.5 rounded-lg text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
              title="独立窗口打开"
            >
              <AppWindow className="w-3.5 h-3.5" />
            </button>
          )}
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
            title="关闭工作台"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Persistent Multi-Work Switcher Bar — hidden in Office studio to avoid stacking extra chrome above the Univer ribbon */}
      {artifacts.length > 0 && studioTab !== "office" && (
        <div className="shrink-0 flex items-center gap-1.5 px-2.5 py-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-main)] relative z-35">
          {(artifacts.length > 1 || openArtifacts.length < artifacts.length) && (
            <div ref={worksMenuRef} className="relative shrink-0">
              <button
                type="button"
                onClick={() => setWorksMenuOpen((v) => !v)}
                className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium border transition-colors cursor-pointer ${
                  worksMenuOpen
                    ? "border-[var(--accent)]/50 bg-[var(--accent-soft)] text-[var(--accent)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                }`}
                title="选择或重新打开本对话作品"
              >
                <Layers className="w-3 h-3 shrink-0" />
                <span>作品 ({artifacts.length})</span>
                <ChevronDown className="w-3 h-3 opacity-70" />
              </button>
              {worksMenuOpen && (
                <div className="absolute left-0 top-full mt-1.5 w-72 max-h-80 overflow-y-auto rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] shadow-2xl p-1.5 z-50 text-xs space-y-0.5">
                  <div className="px-2 py-1 text-[10px] font-semibold tracking-wider text-[var(--text-muted)]">
                    本对话全部作品（{artifacts.length}）
                  </div>
                  {artifacts.map((art) => {
                    const { label, Icon, color } = artifactBadgeMeta(art.kind);
                    const isSelected = activeArtifact?.id === art.id;
                    const isClosed = closedArtifactIds.has(art.id);
                    return (
                      <button
                        key={art.id}
                        type="button"
                        onClick={() => selectAndRouteArtifact(art)}
                        className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-left transition-colors cursor-pointer ${
                          isSelected
                            ? "bg-[var(--accent-soft)] text-[var(--accent)] font-medium"
                            : "hover:bg-[var(--bg-hover)] text-[var(--text-primary)]"
                        }`}
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <Icon className={`w-3.5 h-3.5 shrink-0 ${color}`} />
                          <span className="truncate">{art.title}</span>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {isClosed && (
                            <span className="px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] text-[10px] text-[var(--text-muted)]">
                              已关闭
                            </span>
                          )}
                          <span className="px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] text-[10px] text-[var(--text-muted)]">
                            {label} · v{art.version}
                          </span>
                          {isSelected && <Check className="w-3.5 h-3.5" />}
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          <div className="flex items-center gap-1 overflow-x-auto min-w-0 flex-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            {openArtifacts.length === 0 ? (
              <span className="text-[11px] text-[var(--text-muted)] px-1.5">
                已关闭全部作品标签，可从左侧「作品」下拉重新打开
              </span>
            ) : (
              openArtifacts.map((art) => {
                const { label, Icon, color } = artifactBadgeMeta(art.kind);
                const isSelected = activeArtifact?.id === art.id;
                return (
                  <div
                    key={art.id}
                    onClick={() => selectAndRouteArtifact(art)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        selectAndRouteArtifact(art);
                      }
                    }}
                    className={`group/workpill inline-flex items-center gap-1.5 pl-2.5 pr-1.5 py-1 rounded-lg text-[11.5px] whitespace-nowrap border transition-all cursor-pointer max-w-[205px] shrink-0 ${
                      isSelected
                        ? "border-[var(--accent)]/50 bg-[var(--accent-soft)] text-[var(--accent)] font-medium shadow-2xs"
                        : "border-transparent bg-[var(--bg-card)]/70 text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    }`}
                    title={`${art.title}（${label} · v${art.version}）`}
                  >
                    <Icon className={`w-3 h-3 shrink-0 ${color}`} />
                    <span className="truncate">{art.title}</span>
                    <span className="text-[10px] opacity-65 shrink-0">
                      v{art.version}
                    </span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        closeWorkTab(art);
                      }}
                      className="ml-0.5 p-0.5 rounded hover:bg-black/10 dark:hover:bg-white/15 opacity-55 group-hover/workpill:opacity-100 transition-opacity cursor-pointer shrink-0"
                      title="关闭此作品标签（不删除作品）"
                      aria-label={`关闭 ${art.title}`}
                    >
                      <X className="w-2.5 h-2.5" />
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* Live Streaming Sync Strip when user is viewing another tab or older artifact while a new work streams */}
      {streamingTool &&
        streamingTab &&
        !(
          studioTab === "artifact" &&
          streamingTool.name === "artifact_upsert" &&
          viewingLiveBuild
        ) && (
          <div className="shrink-0 flex items-center justify-between gap-2 px-3 py-1.5 border-b border-[var(--border-subtle)] bg-[var(--accent-soft)]/55 text-[11px]">
            <div className="flex items-center gap-2 min-w-0 text-[var(--text-primary)]">
              <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent)] animate-pulse shrink-0" />
              <span className="font-medium truncate">
                {streamingTool.name === "artifact_upsert"
                  ? "正在实时构建新作品"
                  : streamingTool.name === "office_create_pptx" ||
                    streamingTool.name === "office_create_pptx_from_svgs" ||
                    streamingTool.name === "office_ppt_upsert_slide" ||
                    streamingTool.name.startsWith("office_ppt")
                  ? "正在实时绘制新幻灯片"
                  : streamingTool.name === "office_create_docx" ||
                    streamingTool.name.startsWith("office_docx")
                  ? "正在实时撰写 Word 文档"
                  : streamingTool.name === "office_create_xlsx" ||
                    streamingTool.name.startsWith("office_xlsx")
                  ? "正在实时生成数据表格"
                  : streamingTool.name === "whiteboard_update" ||
                    streamingTool.name === "whiteboard_upsert"
                  ? "正在实时绘制协作白板"
                  : "正在实时写入内容"}
              </span>
              <span className="text-[var(--text-muted)] tabular-nums shrink-0">
                {streamingTool.bytes >= 1024
                  ? `${(streamingTool.bytes / 1024).toFixed(1)} KB`
                  : `${streamingTool.bytes} B`}
                {streamingTool.lines > 1 ? ` · 约 ${streamingTool.lines} 行` : ""}
              </span>
            </div>
            <button
              type="button"
              onClick={() => {
                setStudioTab(streamingTab);
                setViewingLiveBuild(true);
              }}
              className="px-2 py-0.5 rounded-md bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[var(--accent)] font-medium hover:bg-[var(--bg-hover)] transition-colors shrink-0 cursor-pointer"
            >
              查看构建中
            </button>
          </div>
        )}

      {/* Artifacts Sub-bar with Version History, Viewport, Tweaks, Design Jury, Pin Mode & Export */}
      {studioTab === "artifact" &&
        creativeArtifact &&
        !(streamingTool?.name === "artifact_upsert" && viewingLiveBuild) && (
        <div className="flex items-center justify-between flex-wrap px-3 py-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)]/60 gap-2 relative z-30">
          <div className="flex items-center gap-1.5 min-w-0 text-xs text-[var(--text-secondary)]">
            <span className="font-medium text-[var(--text-primary)] truncate max-w-[180px]">
              {creativeArtifact.title}
            </span>
          </div>

          <div className="flex items-center gap-1.5 flex-wrap shrink-0">
            {/* OpenDesign Live Direction Token Tweaks Popover (html & react) */}
            {viewMode === "preview" && supportsDirectionTweaks && (
              <div ref={tweaksRef} className="relative">
                <button
                  type="button"
                  onClick={() => setTweaksOpen((v) => !v)}
                  title="实时切换 OpenDesign 方向 :root 色彩与排版令牌（无需重新生成）"
                  className={`flex items-center gap-1.5 px-2 py-1 rounded-md text-[11px] border transition-colors cursor-pointer ${
                    activeDirection
                      ? "border-[var(--accent)]/60 bg-[var(--accent-soft)] text-[var(--accent)] font-medium"
                      : tweaksOpen
                      ? "border-[var(--border-strong)] bg-[var(--bg-hover)] text-[var(--text-primary)]"
                      : "border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  <Palette className="w-3 h-3 shrink-0" />
                  <span>{activeDirection ? activeDirection.label : "风格调色"}</span>
                  {activeDirection && (
                    <span
                      style={{ backgroundColor: activeDirection.palette.accent }}
                      className="w-2 h-2 rounded-full border border-black/15 shrink-0"
                    />
                  )}
                </button>

                {tweaksOpen && (
                  <div className="absolute right-0 top-full mt-1.5 w-64 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] shadow-2xl p-2 z-50 text-xs space-y-1">
                    <div className="px-2 py-1 flex items-center justify-between">
                      <div>
                        <div className="text-[11px] font-semibold text-[var(--text-primary)]">
                          OpenDesign 风格调色
                        </div>
                        <div className="text-[10px] text-[var(--text-muted)]">
                          即时注入 :root 令牌预览，不重新生成
                        </div>
                      </div>
                      {activeDirection && (
                        <button
                          type="button"
                          onClick={() => {
                            setActiveDirectionId(null);
                            setTweaksOpen(false);
                            flashSaved("已恢复原稿配色");
                          }}
                          className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                          title="还原原稿"
                        >
                          <RotateCcw className="w-3 h-3" />
                        </button>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={() => {
                        setActiveDirectionId(null);
                        setTweaksOpen(false);
                      }}
                      className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-left transition-colors cursor-pointer ${
                        activeDirectionId === null
                          ? "bg-[var(--accent-soft)] text-[var(--accent)] font-medium"
                          : "hover:bg-[var(--bg-hover)] text-[var(--text-primary)]"
                      }`}
                    >
                      <div className="flex items-center gap-2">
                        <span className="w-3.5 h-3.5 rounded-md border border-dashed border-[var(--border-strong)] bg-[var(--bg-subtle)] shrink-0" />
                        <span>原稿（无覆盖）</span>
                      </div>
                      {activeDirectionId === null && (
                        <Check className="w-3.5 h-3.5 shrink-0" />
                      )}
                    </button>

                    <div className="my-1 border-t border-[var(--border-subtle)]" />

                    {directions.map((dir) => {
                      const isActive = activeDirectionId === dir.id;
                      const swatches = [
                        dir.palette.bg,
                        dir.palette.surface,
                        dir.palette.fg,
                        dir.palette.accent,
                      ];
                      return (
                        <button
                          key={dir.id}
                          type="button"
                          onClick={() => {
                            setActiveDirectionId(dir.id);
                            setTweaksOpen(false);
                            flashSaved(`已实时套用「${dir.label}」令牌`);
                          }}
                          className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-left transition-colors cursor-pointer ${
                            isActive
                              ? "bg-[var(--accent-soft)] text-[var(--accent)] font-medium"
                              : "hover:bg-[var(--bg-hover)] text-[var(--text-primary)]"
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="text-xs leading-tight truncate">
                              {dir.label}
                            </div>
                            <div className="text-[10px] text-[var(--text-muted)] truncate">
                              {dir.references.slice(0, 2).join(" · ")}
                            </div>
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            {swatches.map((hex, i) => (
                              <span
                                key={i}
                                style={{ backgroundColor: hex }}
                                className="w-3 h-3 rounded-sm border border-black/15 dark:border-white/20"
                              />
                            ))}
                            {isActive && (
                              <Check className="w-3.5 h-3.5 ml-0.5 text-[var(--accent)]" />
                            )}
                          </div>
                        </button>
                      );
                    })}

                    {activeDirection && onSurgicalEdit && creativeArtifact && (
                      <>
                        <div className="my-1 border-t border-[var(--border-subtle)]" />
                        <button
                          type="button"
                          onClick={() => {
                            setTweaksOpen(false);
                            onSurgicalEdit(
                              `请将作品《${creativeArtifact.title}》（id=${creativeArtifact.id}）的视觉令牌正式升级为 OpenDesign 方向「${activeDirection.label}（${activeDirection.id}）」，写入以下 :root 令牌并遵循其设计姿态：\n\`\`\`css\n${activeDirection.root_css}\n\`\`\`\n请使用 artifact_upsert 保留相同 id 更新源码。`
                            );
                            flashSaved(`已发送「${activeDirection.label}」固化请求`);
                          }}
                          className="w-full flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[11px] font-medium cursor-pointer transition-colors"
                        >
                          <Sparkles className="w-3 h-3" />
                          <span>让 AI 固化此方向到源码</span>
                        </button>
                      </>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* OpenDesign Critique Theater / Design Jury Button (html, react, svg) */}
            {supportsDesignJury && (
              <button
                type="button"
                onClick={handleToggleCritique}
                disabled={critiqueLoading}
                title="运行 OpenDesign 4 评审团质检（审美 Critic / 品牌 Token / 无障碍 A11y / 文案 Copy）"
                className={`flex items-center gap-1.5 px-2 py-1 rounded-md text-[11px] border transition-colors cursor-pointer ${
                  critiqueOpen
                    ? "border-[var(--accent)] bg-[var(--accent)] text-white font-medium"
                    : "border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                {critiqueLoading ? (
                  <Loader2 className="w-3 h-3 animate-spin" />
                ) : (
                  <Scale className="w-3 h-3" />
                )}
                <span>Design Jury 评审</span>
                {critiqueReport && !critiqueLoading && (
                  <span
                    className={`text-[10px] font-code px-1 py-0 rounded ${
                      critiqueOpen
                        ? "bg-white/20 text-white"
                        : critiqueReport.decision === "ship"
                        ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                        : "bg-amber-500/15 text-amber-600 dark:text-amber-400"
                    }`}
                  >
                    {critiqueReport.composite}
                  </span>
                )}
              </button>
            )}

            {/* OpenDesign Responsive Viewport Switcher */}
            {viewMode === "preview" && (
              <div className="flex items-center rounded-md border border-[var(--border-subtle)] p-0.5">
                {(
                  [
                    { id: "desktop", icon: Monitor, title: "桌面视图 (100%)" },
                    { id: "tablet", icon: Tablet, title: "平板视图 (768px)" },
                    {
                      id: "mobile",
                      icon: Smartphone,
                      title: "手机视图 (390px)",
                    },
                  ] as const
                ).map((vp) => {
                  const Icon = vp.icon;
                  return (
                    <button
                      key={vp.id}
                      onClick={() => setViewport(vp.id)}
                      title={vp.title}
                      className={`p-1 rounded cursor-pointer ${
                        viewport === vp.id
                          ? "bg-[var(--bg-subtle)] text-[var(--text-primary)]"
                          : "text-[var(--text-muted)]"
                      }`}
                    >
                      <Icon className="w-3 h-3" />
                    </button>
                  );
                })}
              </div>
            )}

            {/* OpenDesign Comment-Mode Surgical Pin Edit */}
            {viewMode === "preview" && onSurgicalEdit && (
              <button
                onClick={() => {
                  setCommentMode(!commentMode);
                  setPinDraft(null);
                }}
                title="定点批注模式（点击预览任意位置，让 AI 精准修改）"
                className={`flex items-center gap-1 px-2 py-1 rounded-md text-[11px] cursor-pointer ${
                  commentMode
                    ? "bg-[var(--accent)] text-white font-medium"
                    : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                <Pin className="w-3 h-3" />
                <span>批注</span>
              </button>
            )}

            {versions.length > 1 && (
              <select
                value={selectedVersion ?? creativeArtifact.version ?? 1}
                onChange={(e) => setSelectedVersion(Number(e.target.value))}
                title="切换作品历史版本"
                className="text-[11px] px-1.5 py-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] font-code"
              >
                {versions.map((v) => (
                  <option key={v.version} value={v.version}>
                    版本 v{v.version}
                  </option>
                ))}
              </select>
            )}

            <div className="flex items-center rounded-md border border-[var(--border-subtle)] p-0.5 text-[11px]">
              <button
                onClick={() => setViewMode("preview")}
                className={`flex items-center gap-1 px-1.5 py-0.5 rounded cursor-pointer ${
                  viewMode === "preview"
                    ? "bg-[var(--bg-subtle)] text-[var(--text-primary)] font-medium"
                    : "text-[var(--text-secondary)]"
                }`}
                title="实时预览"
              >
                <Eye className="w-3 h-3" />
                <span>预览</span>
              </button>
              <button
                onClick={() => setViewMode("code")}
                className={`flex items-center gap-1 px-1.5 py-0.5 rounded cursor-pointer ${
                  viewMode === "code"
                    ? "bg-[var(--bg-subtle)] text-[var(--text-primary)] font-medium"
                    : "text-[var(--text-secondary)]"
                }`}
                title="查看源码"
              >
                <Code2 className="w-3 h-3" />
                <span>源码</span>
              </button>
            </div>

            {canOpenCreativeInBrowser && (
              <button
                type="button"
                onClick={openActiveArtifactInBrowser}
                className="flex items-center gap-1 px-2 py-1 rounded-md text-[11px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                title="通过本地实时预览服务在内置浏览器（WKWebView）中打开此网页，并随 AI 修改自动刷新"
              >
                <Globe className="w-3 h-3 text-sky-500" />
                <span>内置浏览器打开</span>
              </button>
            )}

            <div className="relative">
              <button
                onClick={() => void downloadActiveArtifact(creativeArtifact)}
                disabled={exporting}
                className="flex items-center gap-1 px-2 py-1 rounded-md text-[11px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer disabled:opacity-60"
                title="将当前作品保存到本地文件"
              >
                {exporting ? (
                  <Loader2 className="w-3 h-3 animate-spin" />
                ) : (
                  <Download className="w-3 h-3" />
                )}
                <span>{exporting ? "导出中…" : "下载导出"}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Design Jury 4-Panelist Scoreboard Drawer */}
      {studioTab === "artifact" &&
        creativeArtifact &&
        supportsDesignJury &&
        critiqueOpen && (
          <div className="shrink-0 max-h-[52%] overflow-y-auto border-b border-[var(--border-subtle)] bg-[var(--bg-card)] px-4 py-3.5 space-y-3 text-xs">
            <div className="flex items-start justify-between gap-3 flex-wrap">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-7 h-7 rounded-xl bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center shrink-0">
                  <Award className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-semibold text-[var(--text-primary)]">
                      Design Jury · 4 评审团评分面板
                    </span>
                    {critiqueReport && (
                      <span className="text-[10px] font-code px-1.5 py-0.5 rounded bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[var(--text-muted)]">
                        Round {critiqueReport.round}
                      </span>
                    )}
                    {activeDirection && (
                      <span className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[var(--text-secondary)]">
                        <span
                          style={{
                            backgroundColor: activeDirection.palette.accent,
                          }}
                          className="w-2 h-2 rounded-full"
                        />
                        {activeDirection.label}
                      </span>
                    )}
                  </div>
                  {critiqueReport && (
                    <p className="text-[11px] text-[var(--text-secondary)] mt-0.5">
                      {critiqueReport.summary}
                    </p>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => void runDesignCritique(true)}
                  disabled={critiqueLoading}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] text-[11px] text-[var(--text-secondary)] cursor-pointer disabled:opacity-50"
                  title="重新运行 Design Jury 评审"
                >
                  <RefreshCw
                    className={`w-3 h-3 ${critiqueLoading ? "animate-spin" : ""}`}
                  />
                  <span>重新评审</span>
                </button>
                <button
                  type="button"
                  onClick={() => setCritiqueOpen(false)}
                  className="p-1 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                  title="收起评审面板"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {critiqueLoading ? (
              <div className="py-6 flex items-center justify-center gap-2 text-[var(--text-secondary)]">
                <Loader2 className="w-4 h-4 animate-spin text-[var(--accent)]" />
                <span>正在由 4 位评审团（Critic / Brand / A11y / Copy）联合打分...</span>
              </div>
            ) : critiqueReport ? (
              <>
                {/* Composite Score + SHIP / CONTINUE Decision Header */}
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3.5 py-2.5 flex items-center justify-between flex-wrap gap-3">
                  <div className="flex items-baseline gap-2">
                    <span className="text-2xl font-bold font-code tracking-tight text-[var(--text-primary)]">
                      {critiqueReport.composite}
                    </span>
                    <span className="text-xs font-code text-[var(--text-muted)]">
                      / 100
                    </span>
                    <span className="text-[11px] text-[var(--text-muted)] ml-1">
                      交付线 {critiqueReport.threshold}
                    </span>
                  </div>

                  <div className="flex items-center gap-2 flex-wrap">
                    {critiqueReport.decision === "ship" ? (
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border border-emerald-500/30 text-[11px] font-semibold">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        SHIP ✓ 达到交付标准
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-400 border border-amber-500/30 text-[11px] font-semibold">
                        <AlertTriangle className="w-3.5 h-3.5" />
                        CONTINUE · 建议迭代
                      </span>
                    )}
                  </div>
                </div>

                {/* 4 Weighted Panelist Score Bars */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {critiqueReport.panelists.map((panelist) => {
                    const barColor =
                      panelist.score >= 85
                        ? "bg-emerald-500"
                        : panelist.score >= 70
                        ? "bg-amber-500"
                        : "bg-rose-500";
                    const scoreTextColor =
                      panelist.score >= 85
                        ? "text-emerald-600 dark:text-emerald-400"
                        : panelist.score >= 70
                        ? "text-amber-600 dark:text-amber-400"
                        : "text-rose-600 dark:text-rose-400";
                    return (
                      <div
                        key={panelist.role}
                        className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-2.5 space-y-1.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11.5px] font-medium text-[var(--text-primary)] truncate">
                            {panelistDisplayLabel(panelist)} ({Math.round(panelist.weight * 100)}%)
                          </span>
                          <span
                            className={`text-xs font-code font-semibold shrink-0 ${scoreTextColor}`}
                          >
                            {panelist.score}
                          </span>
                        </div>
                        <div className="w-full h-1.5 rounded-full bg-[var(--bg-subtle)] overflow-hidden">
                          <div
                            style={{
                              width: `${Math.max(0, Math.min(100, panelist.score))}%`,
                            }}
                            className={`h-full rounded-full transition-all duration-300 ${barColor}`}
                          />
                        </div>
                        <p className="text-[10.5px] text-[var(--text-secondary)] leading-snug">
                          {panelist.summary}
                        </p>
                      </div>
                    );
                  })}
                </div>

                {/* Must-Fix & Should-Fix Issue Cards */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-[11px] font-medium text-[var(--text-secondary)]">
                      <span>评审意见清单</span>
                      <span className="px-1.5 py-0.5 rounded bg-rose-500/12 text-rose-600 dark:text-rose-400 font-code text-[10px]">
                        必改 (Must-Fix) {critiqueReport.must_fix_count}
                      </span>
                      <span className="px-1.5 py-0.5 rounded bg-amber-500/12 text-amber-700 dark:text-amber-400 font-code text-[10px]">
                        建议 (Should-Fix){" "}
                        {Math.max(
                          0,
                          critiqueReport.issues.length -
                            critiqueReport.must_fix_count
                        )}
                      </span>
                    </div>
                  </div>

                  {critiqueReport.issues.length === 0 ? (
                    <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/8 px-3 py-2.5 text-[11.5px] text-emerald-700 dark:text-emerald-300 flex items-center gap-2">
                      <CheckCircle2 className="w-4 h-4 shrink-0" />
                      <span>
                        四位评审均未发现阻塞或待优化项，当前作品已具备直接交付水准。
                      </span>
                    </div>
                  ) : (
                    <div className="space-y-1.5">
                      {[...critiqueReport.issues]
                        .sort((a, b) =>
                          a.severity === b.severity
                            ? 0
                            : a.severity === "must_fix"
                            ? -1
                            : 1
                        )
                        .map((issue, idx) => {
                          const isMust = issue.severity === "must_fix";
                          return (
                            <div
                              key={`${issue.role}-${idx}`}
                              className={`rounded-xl border p-2.5 space-y-1 ${
                                isMust
                                  ? "border-rose-500/30 bg-rose-500/6"
                                  : "border-amber-500/30 bg-amber-500/6"
                              }`}
                            >
                              <div className="flex items-center justify-between gap-2 flex-wrap">
                                <div className="flex items-center gap-1.5 min-w-0">
                                  {isMust ? (
                                    <AlertCircle className="w-3.5 h-3.5 text-rose-500 shrink-0" />
                                  ) : (
                                    <AlertTriangle className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                                  )}
                                  <span
                                    className={`text-[10px] font-semibold px-1.5 py-0.5 rounded shrink-0 ${
                                      isMust
                                        ? "bg-rose-500/15 text-rose-700 dark:text-rose-300"
                                        : "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                                    }`}
                                  >
                                    {isMust ? "必改 (Must-Fix)" : "建议 (Should-Fix)"}
                                  </span>
                                  <span className="font-semibold text-[11.5px] text-[var(--text-primary)] truncate">
                                    {issue.title}
                                  </span>
                                </div>
                                <span className="text-[10px] font-code px-1.5 py-0.5 rounded bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[var(--text-muted)] shrink-0">
                                  {roleTagLabel(issue.role)}
                                </span>
                              </div>
                              <p className="text-[11px] text-[var(--text-secondary)] leading-relaxed">
                                {issue.detail}
                              </p>
                              <div className="text-[11px] text-[var(--text-primary)] bg-[var(--bg-elevated)]/80 rounded-lg px-2 py-1 border border-[var(--border-subtle)]/70">
                                <span className="font-medium text-[var(--accent)]">
                                  优化建议：
                                </span>
                                {issue.suggestion}
                              </div>
                            </div>
                          );
                        })}
                    </div>
                  )}
                </div>

                {/* Prominent 1-Click Iterate Action */}
                {onSurgicalEdit && (
                  <div className="pt-1 flex items-center justify-between gap-2 flex-wrap">
                    <span className="text-[10.5px] text-[var(--text-muted)]">
                      将结构化评分、必改与建议项打包发给 AI 原位更新当前作品
                    </span>
                    <button
                      type="button"
                      onClick={sendCritiqueIteration}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-xs font-medium shadow-xs cursor-pointer transition-colors"
                    >
                      <Sparkles className="w-3.5 h-3.5" />
                      <span>一键让 AI 按评审意见迭代</span>
                    </button>
                  </div>
                )}
              </>
            ) : null}
          </div>
        )}

      {/* Comment-mode subtle guide banner */}
      {studioTab === "artifact" &&
        creativeArtifact &&
        viewMode === "preview" &&
        commentMode && (
          <div className="flex items-center justify-between px-3 py-1 bg-[var(--accent-soft)] border-b border-[var(--accent)]/25 text-[11px] text-[var(--accent)]">
            <span>
              批注模式已开启：点击预览区任意位置添加定点修改意见，按 Esc 退出。
            </span>
            <button
              onClick={() => {
                setCommentMode(false);
                setPinDraft(null);
              }}
              className="hover:underline font-medium cursor-pointer"
            >
              退出批注
            </button>
          </div>
        )}

      {/* Active Studio Body */}
      <div className="flex-1 min-h-0 overflow-hidden relative">
        {studioTab === "artifact" &&
          (streamingTool?.name === "artifact_upsert" && viewingLiveBuild ? (
            <LiveBuildStage
              id={streamingTool.id}
              toolName={streamingTool.name}
              bytes={streamingTool.bytes}
              lines={streamingTool.lines}
              targetLabel={streamingTool.targetLabel}
              previewTail={streamingTool.previewTail}
              hasExistingArtifact={!!creativeArtifact}
              onViewExistingArtifact={() => setViewingLiveBuild(false)}
            />
          ) : creativeArtifact ? (
            <div className="h-full w-full flex justify-center bg-[var(--bg-sidebar)] overflow-auto relative">
              <div
                style={{
                  width:
                    viewport === "mobile"
                      ? 390
                      : viewport === "tablet"
                      ? 768
                      : "100%",
                }}
                className={`h-full transition-all relative shadow-xs ${
                  isLightPreviewBg ? "bg-white" : "bg-[var(--bg-main)]"
                }`}
              >
                <ArtifactPreview
                  artifact={creativeArtifact}
                  contentOverride={
                    creativeArtifact.id === versionedArtifact?.id
                      ? versionContent
                      : undefined
                  }
                  viewMode={viewMode}
                  directionOverride={
                    supportsDirectionTweaks ? activeDirection : null
                  }
                  onSurgicalEdit={onSurgicalEdit}
                />

                {/* OpenDesign Pin-to-Comment Surgical Overlay */}
                {commentMode && viewMode === "preview" && (
                  <div
                    onClick={(e) => {
                      const r = e.currentTarget.getBoundingClientRect();
                      const xPct = Math.round(
                        ((e.clientX - r.left) / r.width) * 100
                      );
                      const yPct = Math.round(
                        ((e.clientY - r.top) / r.height) * 100
                      );
                      setPinDraft({ xPct, yPct, note: "" });
                    }}
                    className="absolute inset-0 cursor-crosshair bg-[var(--accent)]/5 z-20"
                  >
                    {pinDraft && (
                      <div
                        onClick={(e) => e.stopPropagation()}
                        style={{
                          left: `${Math.min(
                            pinDraft.xPct,
                            viewport === "mobile" ? 24 : 65
                          )}%`,
                          top: `${Math.min(pinDraft.yPct, 75)}%`,
                        }}
                        className="absolute w-64 max-w-[calc(100%-16px)] rounded-xl bg-[var(--bg-elevated)] border border-[var(--accent)] shadow-xl p-3 space-y-2 text-xs z-30"
                      >
                        <div className="font-semibold text-[var(--accent)]">
                          定点批注 ({pinDraft.xPct}%, {pinDraft.yPct}%)
                        </div>
                        <textarea
                          rows={2}
                          autoFocus
                          value={pinDraft.note}
                          onChange={(e) =>
                            setPinDraft({ ...pinDraft, note: e.target.value })
                          }
                          placeholder="描述此处需要调整的视觉样式或交互逻辑..."
                          className="w-full p-2 rounded-lg bg-[var(--bg-main)] border border-[var(--border-subtle)] outline-none resize-none"
                        />
                        <div className="flex justify-end gap-1.5">
                          <button
                            onClick={() => setPinDraft(null)}
                            className="px-2 py-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
                          >
                            取消
                          </button>
                          <button
                            onClick={() => {
                              if (!pinDraft.note.trim() || !onSurgicalEdit)
                                return;
                              onSurgicalEdit(
                                `请对作品《${creativeArtifact.title}》（id=${creativeArtifact.id}）坐标 (${pinDraft.xPct}%, ${pinDraft.yPct}%) 位置进行精准修改：${pinDraft.note.trim()}。请使用 artifact_upsert 保留相同 id 更新该作品。`
                              );
                              setPinDraft(null);
                              setCommentMode(false);
                            }}
                            className="px-2.5 py-1 rounded bg-[var(--accent)] text-white font-medium cursor-pointer"
                          >
                            发送修改
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="h-full flex flex-col items-center justify-center text-center p-8 text-[var(--text-secondary)]">
              <Sparkles className="w-8 h-8 text-[var(--accent)] mb-3 opacity-80" />
              <p className="font-editorial text-base text-[var(--text-primary)] mb-1">
                当前对话暂无作品
              </p>
              <p className="text-xs text-[var(--text-muted)] max-w-xs leading-relaxed mb-4">
                在左侧输入需求，AI 生成的网页、交互原型、SVG 或图表将在此实时呈现。
              </p>
              {(browserArtifact || officeArtifact || whiteboardArtifact) && (
                <div className="flex flex-wrap items-center justify-center gap-2 text-xs">
                  {browserArtifact && (
                    <button
                      type="button"
                      onClick={() => selectAndRouteArtifact(browserArtifact)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--accent)]/35 bg-[var(--accent-soft)] text-[var(--accent)] font-medium hover:bg-[var(--accent)] hover:text-white cursor-pointer transition-colors"
                    >
                      <Globe className="w-3.5 h-3.5" />
                      <span>查看「内置浏览器」快照</span>
                    </button>
                  )}
                  {officeArtifact && (
                    <button
                      type="button"
                      onClick={() => selectAndRouteArtifact(officeArtifact)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--accent)]/35 bg-[var(--accent-soft)] text-[var(--accent)] font-medium hover:bg-[var(--accent)] hover:text-white cursor-pointer transition-colors"
                    >
                      {officeArtifact.kind === "pptx" ? (
                        <Presentation className="w-3.5 h-3.5" />
                      ) : officeArtifact.kind === "xlsx" ? (
                        <FileSpreadsheet className="w-3.5 h-3.5" />
                      ) : (
                        <FileText className="w-3.5 h-3.5" />
                      )}
                      <span>
                        查看「
                        {officeArtifact.kind === "pptx"
                          ? "幻灯片"
                          : officeArtifact.kind === "xlsx"
                          ? "电子表格"
                          : "Word 文档"}
                        」
                      </span>
                    </button>
                  )}
                  {whiteboardArtifact && (
                    <button
                      type="button"
                      onClick={() => selectAndRouteArtifact(whiteboardArtifact)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--accent)]/35 bg-[var(--accent-soft)] text-[var(--accent)] font-medium hover:bg-[var(--accent)] hover:text-white cursor-pointer transition-colors"
                    >
                      <LayoutGrid className="w-3.5 h-3.5" />
                      <span>查看「协作白板」</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          ))}

        {studioTab === "design" && (
          <DesignStudio
            document={designDoc}
            onChange={setDesignDoc}
            onSave={(next) => void saveDesign(next)}
            onAskAssistant={onSurgicalEdit}
            onNotify={(msg) => flashSaved(msg)}
          />
        )}

        {studioTab === "whiteboard" && (
          <WhiteboardStudio
            data={wbData}
            onChange={setWbData}
            onSave={saveWhiteboard}
          />
        )}

        {studioTab === "office" && (
          <OfficeStudio
            officeKind={officeKind}
            onChangeKind={(nextKind) => {
              if (officeSaveTimerRef.current) {
                clearTimeout(officeSaveTimerRef.current);
                officeSaveTimerRef.current = null;
              }
              officeDirtyKindRef.current = null;
              setOfficeKind(nextKind);
            }}
            docxData={docxData}
            onChangeDocx={(next) => {
              officeDirtyKindRef.current = "docx";
              setDocxData(next);
            }}
            xlsxData={xlsxData}
            onChangeXlsx={(next) => {
              officeDirtyKindRef.current = "xlsx";
              setXlsxData(next);
            }}
            pptxData={pptxData}
            onChangePptx={(next) => {
              officeDirtyKindRef.current = "pptx";
              setPptxData(next);
            }}
            onOpenFile={handleOpenOfficeFile}
            onSave={saveOffice}
            onAskAssistant={
              onSurgicalEdit
                ? (prompt) => void handleOfficeAskAssistant(prompt)
                : undefined
            }
            docxVersion={agentOfficeVer.docx || undefined}
            xlsxVersion={agentOfficeVer.xlsx || undefined}
            pptxVersion={agentOfficeVer.pptx || undefined}
          />
        )}

        {studioTab === "browser" && (
          <BrowserStudio
            url={browserUrl}
            snapshot={browserSnap}
            active={studioTab === "browser"}
            forceNativeNonce={browserForceNativeNonce}
            obscuredByModal={
              obscuredByModal || quickNewOpen || worksMenuOpen || exportMenuOpen
            }
            workspaceDir={workspaceDir}
            onUrlChange={setBrowserUrl}
            onSnapshotChange={setBrowserSnap}
            onSurgicalEdit={onSurgicalEdit}
          />
        )}

        {studioTab === "files" && (
          <CoworkPanel
            sessionId={sessionId}
            workspaceDir={workspaceDir}
            streamingTool={streamingTool}
            onPreviewUrlInBrowser={(url, title) => {
              setBrowserUrl(url);
              setBrowserSnap(null);
              setStudioTab("browser");
              flashSaved(`已在内置浏览器打开「${title}」`);
            }}
          />
        )}
      </div>
    </div>
  );
});
