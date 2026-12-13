import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  BarChart3,
  CheckCircle2,
  ChevronDown,
  Clock,
  Code2,
  Download,
  ExternalLink,
  FileSpreadsheet,
  FileText,
  Globe,
  LayoutGrid,
  List,
  MessageSquare,
  Palette,
  Plus,
  Presentation,
  Search,
  Shapes,
  SlidersHorizontal,
  Sparkles,
  X,
} from "lucide-react";
import { api, isTauriRuntime } from "../api";
import type { Artifact, ScheduledTask, Session } from "../types";
import { exportArtifactWithDialog } from "../utils/exportHelper";
import { sanitizeInputText } from "../utils/inputSanitizer";
import {
  buildArtboardSrcDoc,
  parseDesignCanvasDocument,
} from "./DesignStudio";
import { buildWhiteboardSvg, type WhiteboardData } from "./WhiteboardStudio";

export type LibraryCreateKind =
  | "doc"
  | "slides"
  | "sheet"
  | "design"
  | "data"
  | "whiteboard"
  | "chat";

interface Props {
  artifacts: Artifact[];
  sessions: Session[];
  scheduledTasks: ScheduledTask[];
  personalSessionId?: string | null;
  onOpenArtifact: (art: Artifact) => void;
  onSelectSession: (sessionId: string) => void;
  onCreateNew: (kind: LibraryCreateKind) => void;
  onOpenScheduledView: () => void;
}

type LibraryTab = "recent" | "artifacts" | "chats" | "scheduled";
type TypeFilter =
  | "all"
  | "doc"
  | "slides"
  | "sheet"
  | "design"
  | "data"
  | "whiteboard"
  | "code";

function formatRelativeTimeZh(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return "刚刚";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}分钟前`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour}小时前`;
  const now = new Date();
  const dt = new Date(ts);
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfYesterday = startOfToday - 86_400_000;
  if (ts >= startOfYesterday && ts < startOfToday) return "昨天";
  const diffDays = Math.floor(diffHour / 24);
  if (diffDays < 7) return `${diffDays}天前`;
  return `${dt.getMonth() + 1}月${dt.getDate()}日`;
}

function artifactKindLabel(kind: Artifact["kind"]): string {
  switch (kind) {
    case "design":
      return "Orrery Design";
    case "react":
      return "React 应用";
    case "html":
      return "网页原型";
    case "svg":
      return "SVG 矢量";
    case "mermaid":
      return "Mermaid 图表";
    case "whiteboard":
      return "协作白板";
    case "docx":
      return "Word 文档";
    case "xlsx":
      return "Excel 表格";
    case "pptx":
      return "PPT 演示";
    case "browser":
      return "网页快照";
    case "markdown":
      return "Markdown";
    case "code":
      return "代码片段";
  }
}

function matchesTypeFilter(kind: Artifact["kind"], filter: TypeFilter): boolean {
  switch (filter) {
    case "all":
      return true;
    case "doc":
      return kind === "docx" || kind === "markdown";
    case "slides":
      return kind === "pptx";
    case "sheet":
      return kind === "xlsx";
    case "design":
      return kind === "design" || kind === "svg";
    case "data":
      return kind === "react" || kind === "html" || kind === "mermaid";
    case "whiteboard":
      return kind === "whiteboard";
    case "code":
      return kind === "code" || kind === "browser";
  }
}

function kindIcon(k: Artifact["kind"], className = "w-4 h-4") {
  switch (k) {
    case "design":
      return <Palette className={`${className} text-violet-600 dark:text-violet-400`} />;
    case "whiteboard":
      return <Shapes className={`${className} text-pink-600 dark:text-pink-400`} />;
    case "docx":
    case "markdown":
      return <FileText className={`${className} text-blue-600 dark:text-blue-400`} />;
    case "xlsx":
      return <FileSpreadsheet className={`${className} text-emerald-600 dark:text-emerald-400`} />;
    case "pptx":
      return <Presentation className={`${className} text-orange-600 dark:text-orange-400`} />;
    case "browser":
      return <Globe className={`${className} text-indigo-600 dark:text-indigo-400`} />;
    case "code":
      return <Code2 className={`${className} text-[var(--text-secondary)]`} />;
    default:
      return <Sparkles className={`${className} text-[var(--accent)]`} />;
  }
}

/** Miniature live thumbnail renderer for the 3-column Library Gallery */
function ArtifactThumbnail({ artifact }: { artifact: Artifact }) {
  // 1. Multi-artboard Orrery Design Canvas thumbnail (shows real artboards side-by-side!)
  if (artifact.kind === "design") {
    const doc = parseDesignCanvasDocument(artifact.content, artifact.title);
    const page = doc.pages[0];
    const boards = page?.artboards?.slice(0, 5) ?? [];
    return (
      <div className="w-full h-full rounded-xl bg-[#F8F7F4] dark:bg-[#1B1A18] border border-black/6 dark:border-white/8 shadow-xs flex flex-col justify-center px-3 py-3 overflow-hidden">
        {page?.sectionLabel && (
          <div className="text-[7px] text-zinc-400 truncate mb-1.5">
            {page.sectionLabel}
          </div>
        )}
        <div className="flex items-center justify-center gap-1.5 w-full overflow-hidden">
          {boards.map((ab) => {
            const thumbW = boards.length >= 4 ? 46 : boards.length === 3 ? 62 : 84;
            const scale = thumbW / ab.width;
            const thumbH = Math.min(96, Math.max(44, Math.round(ab.height * scale)));
            const srcDoc = buildArtboardSrcDoc(ab, doc.globalCss, doc.tokens);
            return (
              <div key={ab.id} className="shrink-0 flex flex-col gap-0.5">
                <div
                  className="text-[6px] text-zinc-500 truncate"
                  style={{ width: thumbW }}
                >
                  {ab.title}
                </div>
                <div
                  style={{
                    width: thumbW,
                    height: thumbH,
                    background: ab.background || "#111318",
                  }}
                  className="rounded-[3px] overflow-hidden shadow-xs border border-black/10 relative"
                >
                  <iframe
                    title={ab.title}
                    srcDoc={srcDoc}
                    sandbox="allow-same-origin"
                    loading="lazy"
                    style={{
                      width: ab.width,
                      height: ab.height,
                      transform: `scale(${scale})`,
                      transformOrigin: "0 0",
                      border: 0,
                      pointerEvents: "none",
                    }}
                  />
                </div>
              </div>
            );
          })}
          {boards.length === 0 && (
            <Palette className="w-7 h-7 text-violet-400/70" />
          )}
        </div>
      </div>
    );
  }

  // 2. HTML / SVG live miniature preview
  if (artifact.kind === "html") {
    return (
      <div className="w-full h-full rounded-xl bg-white dark:bg-zinc-900 border border-black/6 dark:border-white/8 shadow-xs overflow-hidden relative">
        <iframe
          title={artifact.title}
          srcDoc={artifact.content}
          sandbox="allow-same-origin"
          loading="lazy"
          style={{
            width: 1120,
            height: 700,
            transform: "scale(0.24)",
            transformOrigin: "0 0",
            border: 0,
            pointerEvents: "none",
          }}
        />
      </div>
    );
  }

  if (artifact.kind === "svg") {
    return (
      <div
        className="w-full h-full rounded-xl bg-white dark:bg-zinc-900 border border-black/6 dark:border-white/8 shadow-xs flex items-center justify-center p-3 overflow-hidden [&>svg]:max-w-full [&>svg]:max-h-full"
        dangerouslySetInnerHTML={{ __html: artifact.content }}
      />
    );
  }

  // 3. Whiteboard miniature SVG
  if (artifact.kind === "whiteboard") {
    let svg = "";
    try {
      const parsed = JSON.parse(artifact.content) as WhiteboardData;
      if (Array.isArray(parsed.nodes)) {
        svg = buildWhiteboardSvg(parsed);
      }
    } catch {
      svg = "";
    }
    if (svg) {
      return (
        <div
          className="w-full h-full rounded-xl bg-white dark:bg-zinc-900 border border-black/6 dark:border-white/8 shadow-xs flex items-center justify-center p-2 overflow-hidden [&>svg]:w-full [&>svg]:h-full"
          dangerouslySetInnerHTML={{ __html: svg }}
        />
      );
    }
  }

  // 4. Word / Markdown miniature paper preview (matches right card in screenshot!)
  if (artifact.kind === "docx" || artifact.kind === "markdown") {
    let heading = artifact.title;
    let bodyLines: string[] = [];
    if (artifact.kind === "docx") {
      try {
        const parsed = JSON.parse(artifact.content) as {
          title?: string;
          sections?: Array<{ heading?: string; paragraphs?: string[] }>;
        };
        if (parsed.title) heading = parsed.title;
        if (Array.isArray(parsed.sections)) {
          for (const sec of parsed.sections.slice(0, 3)) {
            if (sec.heading) bodyLines.push(sec.heading);
            if (Array.isArray(sec.paragraphs)) {
              bodyLines.push(...sec.paragraphs.slice(0, 2));
            }
          }
        }
      } catch {
        // ignore
      }
    } else {
      bodyLines = artifact.content
        .split("\n")
        .map((l) => l.replace(/^[#>*`\-•\s]+/, "").trim())
        .filter(Boolean)
        .slice(0, 5);
    }
    return (
      <div className="w-full h-full rounded-xl bg-white dark:bg-[#232220] border border-black/8 dark:border-white/10 shadow-xs px-4 py-3.5 overflow-hidden text-left">
        <div className="text-[11px] font-bold text-zinc-900 dark:text-zinc-100 leading-snug line-clamp-2 mb-1">
          {heading}
        </div>
        <div className="text-[8px] text-zinc-400 mb-2">
          {formatRelativeTimeZh(artifact.updated_at)}
        </div>
        <div className="space-y-1">
          {bodyLines.slice(0, 4).map((line, i) => (
            <p
              key={i}
              className={`text-[8.5px] leading-relaxed line-clamp-2 ${
                i === 0
                  ? "font-semibold text-zinc-700 dark:text-zinc-200"
                  : "text-zinc-500 dark:text-zinc-400"
              }`}
            >
              {line}
            </p>
          ))}
        </div>
      </div>
    );
  }

  // 5. PPT Slides miniature cover preview
  if (artifact.kind === "pptx") {
    let slideTitle = artifact.title;
    let bullets: string[] = [];
    let slideCount = 0;
    let bg = "#141720";
    let accent = "#D97757";
    try {
      const parsed = JSON.parse(artifact.content) as {
        title?: string;
        theme_bg?: string;
        theme_accent?: string;
        slides?: Array<{ title?: string; bullets?: string[] }>;
      };
      if (parsed.title) slideTitle = parsed.title;
      if (parsed.theme_bg) bg = parsed.theme_bg;
      if (parsed.theme_accent) accent = parsed.theme_accent;
      if (Array.isArray(parsed.slides)) {
        slideCount = parsed.slides.length;
        const first = parsed.slides[0];
        if (first?.title) slideTitle = first.title;
        if (Array.isArray(first?.bullets)) bullets = first.bullets.slice(0, 2);
      }
    } catch {
      // ignore
    }
    return (
      <div
        style={{ background: bg }}
        className="w-full h-full rounded-xl border border-black/10 shadow-xs p-4 flex flex-col justify-between text-left overflow-hidden text-white"
      >
        <div className="flex items-center justify-between">
          <span
            style={{ background: accent }}
            className="w-6 h-1 rounded-full inline-block"
          />
          {slideCount > 0 && (
            <span className="text-[8.5px] px-1.5 py-0.5 rounded bg-white/12 text-white/80 tabular-nums">
              {slideCount} 页
            </span>
          )}
        </div>
        <div>
          <div className="text-[11px] font-bold leading-snug line-clamp-2 mb-1">
            {slideTitle}
          </div>
          {bullets.map((b, i) => (
            <div key={i} className="text-[8px] text-white/65 truncate">
              · {b}
            </div>
          ))}
        </div>
      </div>
    );
  }

  // 6. Excel miniature spreadsheet grid
  if (artifact.kind === "xlsx") {
    let headers: string[] = [];
    let rows: string[][] = [];
    try {
      const parsed = JSON.parse(artifact.content) as {
        sheets?: Array<{ headers?: string[]; rows?: unknown[][] }>;
      };
      const first = parsed.sheets?.[0];
      if (Array.isArray(first?.headers)) headers = first.headers.slice(0, 4);
      if (Array.isArray(first?.rows)) {
        rows = first.rows
          .slice(0, 4)
          .map((r) => (Array.isArray(r) ? r.slice(0, 4).map(String) : []));
      }
    } catch {
      // ignore
    }
    return (
      <div className="w-full h-full rounded-xl bg-white dark:bg-[#232220] border border-black/8 dark:border-white/10 shadow-xs p-2.5 overflow-hidden flex flex-col gap-1">
        <div className="flex items-center gap-1 text-[8px] font-semibold text-emerald-700 dark:text-emerald-400">
          <FileSpreadsheet className="w-3 h-3 shrink-0" />
          <span className="truncate">{artifact.title}</span>
        </div>
        {headers.length > 0 ? (
          <div className="flex-1 overflow-hidden rounded border border-zinc-200 dark:border-zinc-700 text-[7.5px]">
            <div
              className="grid bg-emerald-50/80 dark:bg-emerald-950/40 font-semibold text-zinc-700 dark:text-zinc-200 border-b border-zinc-200 dark:border-zinc-700"
              style={{ gridTemplateColumns: `repeat(${headers.length}, minmax(0, 1fr))` }}
            >
              {headers.map((h, i) => (
                <div key={i} className="px-1.5 py-1 truncate border-r last:border-r-0 border-zinc-200 dark:border-zinc-700">
                  {h}
                </div>
              ))}
            </div>
            {rows.map((r, ri) => (
              <div
                key={ri}
                className="grid border-b last:border-b-0 border-zinc-100 dark:border-zinc-800 text-zinc-600 dark:text-zinc-400"
                style={{ gridTemplateColumns: `repeat(${headers.length}, minmax(0, 1fr))` }}
              >
                {headers.map((_, ci) => (
                  <div key={ci} className="px-1.5 py-0.5 truncate border-r last:border-r-0 border-zinc-100 dark:border-zinc-800 tabular-nums">
                    {r[ci] ?? ""}
                  </div>
                ))}
              </div>
            ))}
          </div>
        ) : (
          <div className="flex-1 flex items-center justify-center text-emerald-500/50">
            <FileSpreadsheet className="w-7 h-7" />
          </div>
        )}
      </div>
    );
  }

  // 7. React / Code / Mermaid / Browser preview card
  const snippet = artifact.content
    .split("\n")
    .filter((l) => l.trim().length > 0)
    .slice(0, 6)
    .join("\n");
  return (
    <div className="w-full h-full rounded-xl bg-white dark:bg-[#1E1E22] border border-black/8 dark:border-white/10 shadow-xs p-3 overflow-hidden text-left flex flex-col justify-between">
      <div className="flex items-center justify-between gap-1.5 mb-1.5">
        <span className="inline-flex items-center gap-1 text-[9px] font-semibold text-[var(--text-secondary)]">
          {kindIcon(artifact.kind, "w-3 h-3")}
          <span>{artifactKindLabel(artifact.kind)}</span>
        </span>
        <span className="text-[8px] font-code text-[var(--text-muted)]">
          v{artifact.version}
        </span>
      </div>
      <pre className="flex-1 overflow-hidden text-[7.5px] leading-relaxed font-code text-zinc-500 dark:text-zinc-400 whitespace-pre-wrap break-all">
        {snippet || artifact.title}
      </pre>
    </div>
  );
}

const CREATE_TILES: Array<{
  kind: LibraryCreateKind;
  label: string;
  badge?: string;
  bgClass: string;
  iconColorClass: string;
  Icon: typeof FileText;
}> = [
  {
    kind: "doc",
    label: "文档",
    bgClass: "bg-[#DCEAFE] hover:bg-[#CDE1FD] dark:bg-sky-500/18 dark:hover:bg-sky-500/26",
    iconColorClass: "text-[#1D4ED8] dark:text-sky-300",
    Icon: FileText,
  },
  {
    kind: "slides",
    label: "幻灯片",
    bgClass: "bg-[#F5DFD3] hover:bg-[#F0D2C2] dark:bg-orange-500/18 dark:hover:bg-orange-500/26",
    iconColorClass: "text-[#9A3412] dark:text-orange-300",
    Icon: Presentation,
  },
  {
    kind: "sheet",
    label: "电子表格",
    badge: "测试版",
    bgClass: "bg-[#D3EED9] hover:bg-[#C3E6CB] dark:bg-emerald-500/18 dark:hover:bg-emerald-500/26",
    iconColorClass: "text-[#15803D] dark:text-emerald-300",
    Icon: FileSpreadsheet,
  },
  {
    kind: "design",
    label: "设计",
    bgClass: "bg-[#E4DDFE] hover:bg-[#D7CCFD] dark:bg-violet-500/18 dark:hover:bg-violet-500/26",
    iconColorClass: "text-[#5B21B6] dark:text-violet-300",
    Icon: Palette,
  },
  {
    kind: "data",
    label: "数据",
    bgClass: "bg-[#F7D6D6] hover:bg-[#F2C4C4] dark:bg-rose-500/18 dark:hover:bg-rose-500/26",
    iconColorClass: "text-[#9F1239] dark:text-rose-300",
    Icon: BarChart3,
  },
  {
    kind: "whiteboard",
    label: "白板",
    badge: "测试版",
    bgClass: "bg-[#F6D7E5] hover:bg-[#F1C5D9] dark:bg-pink-500/18 dark:hover:bg-pink-500/26",
    iconColorClass: "text-[#9D174D] dark:text-pink-300",
    Icon: Shapes,
  },
];

export function ArtifactsView({
  artifacts,
  sessions,
  scheduledTasks,
  personalSessionId,
  onOpenArtifact,
  onSelectSession,
  onCreateNew,
  onOpenScheduledView,
}: Props) {
  const [activeTab, setActiveTab] = useState<LibraryTab>("artifacts");
  const [typeFilter, setTypeFilter] = useState<TypeFilter>("all");
  const [viewMode, setViewMode] = useState<"grid" | "list">("grid");
  const [sortBy, setSortBy] = useState<"updated" | "title">("updated");
  const [query, setQuery] = useState("");
  const [typeMenuOpen, setTypeMenuOpen] = useState(false);
  const [newMenuOpen, setNewMenuOpen] = useState(false);
  const [exportToast, setExportToast] = useState<{
    message: string;
    path?: string;
    isError?: boolean;
  } | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  // Cmd/Ctrl+F focuses Library search bar cleanly
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f") {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const handleExportCard = async (e: React.MouseEvent, art: Artifact) => {
    e.stopPropagation();
    try {
      const res = await exportArtifactWithDialog(art);
      if (!res.cancelled) {
        setExportToast({
          message: `已导出 ${res.filename}`,
          path: res.path,
        });
        window.setTimeout(() => setExportToast(null), 5000);
      }
    } catch (err) {
      setExportToast({
        message: `导出失败：${String(err)}`,
        isError: true,
      });
      window.setTimeout(() => setExportToast(null), 4000);
    }
  };

  const filteredArtifacts = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = artifacts.filter((a) => {
      if (!matchesTypeFilter(a.kind, typeFilter)) return false;
      if (!q) return true;
      return (
        a.title.toLowerCase().includes(q) ||
        a.kind.toLowerCase().includes(q) ||
        artifactKindLabel(a.kind).toLowerCase().includes(q)
      );
    });
    return [...list].sort((a, b) =>
      sortBy === "title"
        ? a.title.localeCompare(b.title, "zh-CN")
        : Date.parse(b.updated_at) - Date.parse(a.updated_at)
    );
  }, [artifacts, query, sortBy, typeFilter]);

  const filteredSessions = useMemo(() => {
    const q = query.trim().toLowerCase();
    return sessions
      .filter((s) => s.id !== personalSessionId)
      .filter((s) => !q || s.title.toLowerCase().includes(q))
      .sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at));
  }, [personalSessionId, query, sessions]);

  const filteredTasks = useMemo(() => {
    const q = query.trim().toLowerCase();
    return scheduledTasks.filter(
      (t) =>
        !q ||
        t.name.toLowerCase().includes(q) ||
        t.prompt.toLowerCase().includes(q)
    );
  }, [query, scheduledTasks]);

  const typeFilterLabels: Record<TypeFilter, string> = {
    all: "全部类型",
    doc: "文档",
    slides: "幻灯片",
    sheet: "电子表格",
    design: "设计",
    data: "数据与交互",
    whiteboard: "白板",
    code: "代码与网页",
  };

  const renderArtifactCards = (items: Artifact[]) => {
    if (items.length === 0) {
      return (
        <div className="rounded-2xl border border-dashed border-[var(--border-subtle)] p-12 text-center text-sm text-[var(--text-muted)]">
          {artifacts.length === 0
            ? "还没有生成过作品。点击上方彩色卡片（文档 / 幻灯片 / 设计 / 白板）立即创作。"
            : "当前筛选条件下没有匹配的作品。"}
        </div>
      );
    }

    if (viewMode === "list") {
      return (
        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] divide-y divide-[var(--border-subtle)] overflow-hidden">
          {items.map((a) => (
            <div
              key={a.id}
              onClick={() => onOpenArtifact(a)}
              className="group flex items-center justify-between gap-3 px-4 py-3 hover:bg-[var(--bg-hover)] cursor-pointer transition-colors"
            >
              <div className="flex items-center gap-3 min-w-0 flex-1">
                <div className="w-8 h-8 rounded-lg bg-[var(--bg-subtle)] flex items-center justify-center shrink-0">
                  {kindIcon(a.kind)}
                </div>
                <div className="min-w-0">
                  <div className="text-[13.5px] font-medium text-[var(--text-primary)] truncate">
                    {a.title}
                  </div>
                  <div className="text-[11px] text-[var(--text-muted)]">
                    {artifactKindLabel(a.kind)} · v{a.version}
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <span className="text-xs text-[var(--text-muted)]">
                  打开于 {formatRelativeTimeZh(a.updated_at)}
                </span>
                <button
                  type="button"
                  onClick={(e) => void handleExportCard(e, a)}
                  className="opacity-0 group-hover:opacity-100 p-1.5 rounded-lg hover:bg-[var(--bg-subtle)] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer transition-opacity"
                  title="导出到本地"
                >
                  <Download className="w-3.5 h-3.5" />
                </button>
                {isTauriRuntime() && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      api.openArtifactWindow(a.id, a.title).catch(() => {});
                    }}
                    className="opacity-0 group-hover:opacity-100 p-1.5 rounded-lg hover:bg-[var(--bg-subtle)] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer transition-opacity"
                    title="独立窗口打开"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      );
    }

    return (
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
        {items.map((a) => (
          <div
            key={a.id}
            onClick={() => onOpenArtifact(a)}
            className="group flex flex-col text-left cursor-pointer"
          >
            {/* Visual Thumbnail Stage */}
            <div className="relative aspect-[16/10] w-full rounded-2xl bg-[#F3F2EE] dark:bg-[#1E1D1B] border border-[var(--border-subtle)]/80 group-hover:border-[var(--border-strong)] p-3.5 overflow-hidden transition-all group-hover:shadow-md">
              <ArtifactThumbnail artifact={a} />
              {/* Hover quick actions */}
              <div className="absolute top-2.5 right-2.5 flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                <button
                  type="button"
                  onClick={(e) => void handleExportCard(e, a)}
                  className="p-1.5 rounded-lg bg-[var(--bg-elevated)]/95 border border-[var(--border-subtle)] shadow-sm text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                  title="导出到本地"
                >
                  <Download className="w-3.5 h-3.5" />
                </button>
                {isTauriRuntime() && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      api.openArtifactWindow(a.id, a.title).catch(() => {});
                    }}
                    className="p-1.5 rounded-lg bg-[var(--bg-elevated)]/95 border border-[var(--border-subtle)] shadow-sm text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                    title="独立窗口打开"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>

            {/* Clean Title + Relative Timestamp below thumbnail */}
            <div className="pt-2.5 px-0.5 space-y-0.5">
              <div className="text-[13.5px] font-medium text-[var(--text-primary)] truncate">
                {a.title}
              </div>
              <div className="text-[11.5px] text-[var(--text-muted)] flex items-center gap-1.5">
                <span>打开于 {formatRelativeTimeZh(a.updated_at)}</span>
              </div>
            </div>
          </div>
        ))}
      </div>
    );
  };

  return (
    <div className="flex-1 overflow-y-auto px-6 sm:px-10 py-7 bg-[var(--bg-main)]">
      <div className="max-w-5xl mx-auto space-y-6">
        {/* Header Row: 您的资料库 + Search (⌘F) */}
        <div className="flex items-center justify-between gap-4 flex-wrap">
          <h1 className="font-editorial text-[26px] sm:text-[28px] font-medium text-[var(--text-primary)] tracking-tight">
            您的资料库
          </h1>
          <div className="relative w-full sm:w-64">
            <Search className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              ref={searchInputRef}
              value={query}
              onChange={(e) => setQuery(sanitizeInputText(e.target.value))}
              placeholder="搜索"
              className="w-full pl-8 pr-12 py-1.5 rounded-xl bg-[var(--bg-subtle)]/75 border border-[var(--border-subtle)] text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--border-strong)] focus:bg-[var(--bg-elevated)] transition-colors"
            />
            {query ? (
              <button
                type="button"
                onClick={() => setQuery("")}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                title="清空搜索"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            ) : (
              <span className="absolute right-2.5 top-1/2 -translate-y-1/2 px-1.5 py-0.5 rounded bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[10px] text-[var(--text-muted)] font-mono pointer-events-none">
                ⌘ F
              </span>
            )}
          </div>
        </div>

        {/* Sub-nav Tabs + Right Controls */}
        <div className="flex items-center justify-between gap-3 flex-wrap border-b border-[var(--border-subtle)] pb-2.5">
          <div className="flex items-center gap-5 text-[13.5px]">
            {(
              [
                { id: "recent", label: "最近" },
                { id: "artifacts", label: "Artifacts" },
                { id: "chats", label: "对话" },
                { id: "scheduled", label: "定时任务" },
              ] as const
            ).map((t) => {
              const active = activeTab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setActiveTab(t.id)}
                  className={`relative pb-2.5 -mb-2.5 cursor-pointer transition-colors ${
                    active
                      ? "text-[var(--text-primary)] font-medium after:content-[''] after:absolute after:left-0 after:right-0 after:bottom-0 after:h-[2px] after:bg-[var(--text-primary)] after:rounded-full"
                      : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {t.label}
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-2">
            {/* Type Filter Dropdown */}
            {(activeTab === "artifacts" || activeTab === "recent") && (
              <div className="relative">
                <button
                  type="button"
                  onClick={() => {
                    setTypeMenuOpen((v) => !v);
                    setNewMenuOpen(false);
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer transition-colors"
                >
                  <span>{typeFilterLabels[typeFilter]}</span>
                  <ChevronDown className="w-3.5 h-3.5 opacity-70" />
                </button>
                {typeMenuOpen && (
                  <div className="absolute right-0 top-full mt-1 w-36 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] shadow-xl py-1 z-40">
                    {(Object.keys(typeFilterLabels) as TypeFilter[]).map((k) => (
                      <button
                        key={k}
                        type="button"
                        onClick={() => {
                          setTypeFilter(k);
                          setTypeMenuOpen(false);
                        }}
                        className={`w-full px-3 py-1.5 text-left text-xs hover:bg-[var(--bg-hover)] cursor-pointer ${
                          typeFilter === k
                            ? "text-[var(--accent)] font-medium"
                            : "text-[var(--text-primary)]"
                        }`}
                      >
                        {typeFilterLabels[k]}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Grid / List Toggle */}
            <div className="inline-flex items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-0.5">
              <button
                type="button"
                onClick={() => setViewMode("grid")}
                className={`p-1 rounded-md cursor-pointer transition-colors ${
                  viewMode === "grid"
                    ? "bg-[var(--bg-subtle)] text-[var(--text-primary)]"
                    : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                }`}
                title="网格视图"
              >
                <LayoutGrid className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setViewMode("list")}
                className={`p-1 rounded-md cursor-pointer transition-colors ${
                  viewMode === "list"
                    ? "bg-[var(--bg-subtle)] text-[var(--text-primary)]"
                    : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                }`}
                title="列表视图"
              >
                <List className="w-3.5 h-3.5" />
              </button>
            </div>

            {/* Sort Toggle */}
            <button
              type="button"
              onClick={() =>
                setSortBy((prev) => (prev === "updated" ? "title" : "updated"))
              }
              className="p-1.5 rounded-lg text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer transition-colors"
              title={sortBy === "updated" ? "当前：按最近打开排序（点击切换按名称）" : "当前：按名称排序（点击切换按时间）"}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
            </button>

            {/* Primary Dark "新建 ⌄" Button */}
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setNewMenuOpen((v) => !v);
                  setTypeMenuOpen(false);
                }}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-[var(--text-primary)] text-[var(--bg-main)] text-xs font-medium hover:opacity-90 cursor-pointer transition-opacity"
              >
                <span>新建</span>
                <ChevronDown className="w-3.5 h-3.5 opacity-80" />
              </button>
              {newMenuOpen && (
                <div className="absolute right-0 top-full mt-1.5 w-44 rounded-2xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] shadow-2xl py-1.5 z-40">
                  {CREATE_TILES.map((tile) => {
                    const Icon = tile.Icon;
                    return (
                      <button
                        key={tile.kind}
                        type="button"
                        onClick={() => {
                          setNewMenuOpen(false);
                          onCreateNew(tile.kind);
                        }}
                        className="w-full px-3 py-1.5 text-left text-xs hover:bg-[var(--bg-hover)] flex items-center gap-2 text-[var(--text-primary)] cursor-pointer"
                      >
                        <Icon className={`w-3.5 h-3.5 ${tile.iconColorClass}`} />
                        <span>新建{tile.label}</span>
                      </button>
                    );
                  })}
                  <div className="my-1 border-t border-[var(--border-subtle)]" />
                  <button
                    type="button"
                    onClick={() => {
                      setNewMenuOpen(false);
                      onCreateNew("chat");
                    }}
                    className="w-full px-3 py-1.5 text-left text-xs hover:bg-[var(--bg-hover)] flex items-center gap-2 text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    <MessageSquare className="w-3.5 h-3.5" />
                    <span>新建空白对话</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* "创建新内容" 6 Pastel Tiles Strip + "+" Tile (Matches screenshot 1:1!) */}
        {(activeTab === "artifacts" || activeTab === "recent") && (
          <div className="space-y-2.5">
            <div className="text-xs font-medium text-[var(--text-muted)]">
              创建新内容
            </div>
            <div className="flex items-start gap-3 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              {CREATE_TILES.map((tile) => {
                const Icon = tile.Icon;
                return (
                  <button
                    key={tile.kind}
                    type="button"
                    onClick={() => onCreateNew(tile.kind)}
                    className="group flex flex-col items-start gap-1.5 shrink-0 cursor-pointer"
                  >
                    <div
                      className={`relative w-[108px] h-[76px] rounded-2xl flex items-center justify-center transition-all group-hover:-translate-y-0.5 group-hover:shadow-sm ${tile.bgClass}`}
                    >
                      {tile.badge && (
                        <span className="absolute top-1.5 left-1.5 px-1.5 py-0.2 rounded-md bg-white/80 dark:bg-black/35 text-[9.5px] font-medium text-zinc-700 dark:text-zinc-200 backdrop-blur-xs">
                          {tile.badge}
                        </span>
                      )}
                      <Icon
                        className={`w-7 h-7 stroke-[1.7] transition-transform group-hover:scale-105 ${tile.iconColorClass}`}
                      />
                    </div>
                    <span className="text-xs font-medium text-[var(--text-secondary)] group-hover:text-[var(--text-primary)] px-0.5">
                      {tile.label}
                    </span>
                  </button>
                );
              })}

              {/* "+" Quick New Chat Tile */}
              <button
                type="button"
                onClick={() => onCreateNew("chat")}
                className="group flex flex-col items-start gap-1.5 shrink-0 cursor-pointer"
                title="新建自由对话"
              >
                <div className="w-[46px] h-[76px] rounded-2xl bg-[var(--bg-subtle)]/80 hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)]/60 flex items-center justify-center text-[var(--text-secondary)] group-hover:text-[var(--text-primary)] transition-colors">
                  <Plus className="w-4 h-4" />
                </div>
              </button>
            </div>
          </div>
        )}

        {/* Tab Content */}
        {activeTab === "artifacts" && renderArtifactCards(filteredArtifacts)}

        {activeTab === "recent" && (
          <div className="space-y-6">
            {filteredArtifacts.length > 0 && (
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-[var(--text-muted)]">
                    最近的 Artifacts
                  </span>
                  {filteredArtifacts.length > 6 && (
                    <button
                      type="button"
                      onClick={() => setActiveTab("artifacts")}
                      className="text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                    >
                      查看全部 ({filteredArtifacts.length})
                    </button>
                  )}
                </div>
                {renderArtifactCards(filteredArtifacts.slice(0, 6))}
              </div>
            )}

            <div className="space-y-2.5">
              <div className="text-xs font-medium text-[var(--text-muted)]">
                最近对话
              </div>
              <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] divide-y divide-[var(--border-subtle)] overflow-hidden">
                {filteredSessions.slice(0, 8).map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => onSelectSession(s.id)}
                    className="w-full px-4 py-3 flex items-center justify-between gap-3 hover:bg-[var(--bg-hover)] text-left cursor-pointer transition-colors"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <MessageSquare className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                      <span className="text-[13px] font-medium text-[var(--text-primary)] truncate">
                        {s.title}
                      </span>
                    </div>
                    <span className="text-xs text-[var(--text-muted)] shrink-0">
                      {formatRelativeTimeZh(s.updated_at)}
                    </span>
                  </button>
                ))}
                {filteredSessions.length === 0 && (
                  <div className="px-4 py-8 text-center text-xs text-[var(--text-muted)]">
                    暂无匹配的对话
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {activeTab === "chats" && (
          <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] divide-y divide-[var(--border-subtle)] overflow-hidden">
            {filteredSessions.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => onSelectSession(s.id)}
                className="w-full px-4 py-3 flex items-center justify-between gap-3 hover:bg-[var(--bg-hover)] text-left cursor-pointer transition-colors"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <MessageSquare className="w-4 h-4 text-[var(--text-muted)] shrink-0" />
                  <div className="min-w-0">
                    <div className="text-[13.5px] font-medium text-[var(--text-primary)] truncate">
                      {s.title}
                    </div>
                    <div className="text-[11px] text-[var(--text-muted)] truncate">
                      {s.model}
                    </div>
                  </div>
                </div>
                <span className="text-xs text-[var(--text-muted)] shrink-0">
                  {formatRelativeTimeZh(s.updated_at)}
                </span>
              </button>
            ))}
            {filteredSessions.length === 0 && (
              <div className="px-4 py-10 text-center text-xs text-[var(--text-muted)]">
                暂无匹配的对话
              </div>
            )}
          </div>
        )}

        {activeTab === "scheduled" && (
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs text-[var(--text-muted)]">
                共 {filteredTasks.length} 个定时任务
              </span>
              <button
                type="button"
                onClick={onOpenScheduledView}
                className="px-3 py-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--text-primary)] cursor-pointer"
              >
                管理与新建定时任务
              </button>
            </div>
            <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] divide-y divide-[var(--border-subtle)] overflow-hidden">
              {filteredTasks.map((t) => (
                <div
                  key={t.id}
                  onClick={onOpenScheduledView}
                  className="px-4 py-3 flex items-center justify-between gap-3 hover:bg-[var(--bg-hover)] cursor-pointer transition-colors"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Clock className="w-4 h-4 text-[var(--accent)] shrink-0" />
                    <div className="min-w-0">
                      <div className="text-[13.5px] font-medium text-[var(--text-primary)] truncate">
                        {t.name}
                      </div>
                      <div className="text-[11px] text-[var(--text-muted)] truncate">
                        每 {t.interval_minutes} 分钟 · {t.prompt}
                      </div>
                    </div>
                  </div>
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10.5px] font-medium shrink-0 ${
                      t.enabled
                        ? "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300"
                        : "bg-[var(--bg-subtle)] text-[var(--text-muted)]"
                    }`}
                  >
                    {t.enabled ? "运行中" : "已暂停"}
                  </span>
                </div>
              ))}
              {filteredTasks.length === 0 && (
                <div className="px-4 py-10 text-center text-xs text-[var(--text-muted)]">
                  暂无定时任务，点击右上角「管理与新建定时任务」创建。
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Export Toast */}
      {exportToast && (
        <div
          className={`fixed bottom-5 right-5 z-50 max-w-md px-3.5 py-2.5 rounded-xl border shadow-2xl text-xs flex items-center gap-2.5 ${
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
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}
