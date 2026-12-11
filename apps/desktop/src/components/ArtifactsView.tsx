import { useMemo, useState } from "react";
import {
  AppWindow,
  Code2,
  Download,
  FileSpreadsheet,
  FileText,
  Globe,
  LayoutGrid,
  Presentation,
  Search,
  Sparkles,
  X,
} from "lucide-react";
import { api, isTauriRuntime } from "../api";
import type { Artifact } from "../types";
import { exportArtifactWithDialog } from "../utils/exportHelper";

interface Props {
  artifacts: Artifact[];
  onOpenArtifact: (art: Artifact) => void;
}

function artifactKindLabel(kind: Artifact["kind"]): string {
  switch (kind) {
    case "react":
      return "React 应用";
    case "html":
      return "HTML 原型";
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
      return "浏览器快照";
    case "markdown":
      return "Markdown";
    case "code":
      return "代码片段";
  }
}

export function ArtifactsView({ artifacts, onOpenArtifact }: Props) {
  const [filter, setFilter] = useState<string>("all");
  const [query, setQuery] = useState<string>("");
  const [exportToast, setExportToast] = useState<{
    message: string;
    path?: string;
    isError?: boolean;
  } | null>(null);

  const handleExportCard = async (
    e: React.MouseEvent,
    art: Artifact
  ) => {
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

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return artifacts.filter((a) => {
      const matchesType =
        filter === "all"
          ? true
          : filter === "office"
          ? a.kind === "docx" || a.kind === "xlsx" || a.kind === "pptx"
          : filter === "design"
          ? a.kind === "react" ||
            a.kind === "html" ||
            a.kind === "svg" ||
            a.kind === "mermaid"
          : a.kind === filter;
      if (!matchesType) return false;
      if (!q) return true;
      return (
        a.title.toLowerCase().includes(q) ||
        a.kind.toLowerCase().includes(q) ||
        artifactKindLabel(a.kind).toLowerCase().includes(q)
      );
    });
  }, [artifacts, filter, query]);

  const kindIcon = (k: Artifact["kind"]) => {
    switch (k) {
      case "whiteboard":
        return <LayoutGrid className="w-4 h-4 text-[var(--accent)]" />;
      case "docx":
        return <FileText className="w-4 h-4 text-blue-600" />;
      case "xlsx":
        return <FileSpreadsheet className="w-4 h-4 text-emerald-600" />;
      case "pptx":
        return <Presentation className="w-4 h-4 text-orange-600" />;
      case "browser":
        return <Globe className="w-4 h-4 text-indigo-600" />;
      case "code":
        return <Code2 className="w-4 h-4 text-[var(--text-secondary)]" />;
      default:
        return <Sparkles className="w-4 h-4 text-[var(--accent)]" />;
    }
  };

  return (
    <div className="flex-1 overflow-y-auto px-8 py-8">
      <div className="max-w-4xl mx-auto space-y-6">
        <div className="flex items-start justify-between flex-wrap gap-3">
          <div>
            <h1 className="font-editorial text-3xl font-normal">
              Artifacts 画廊
            </h1>
            <p className="text-xs text-[var(--text-secondary)] mt-1">
              集中查看所有生成的应用原型、演示文稿、协作白板与 Office 文档，点击即可在右侧工作台打开或弹出独立窗口。
            </p>
          </div>
          <div className="relative w-full sm:w-56">
            <Search className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索标题或类型..."
              className="w-full pl-8 pr-7 py-1.5 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-xs outline-none focus:border-[var(--border-strong)]"
            />
            {query && (
              <button
                onClick={() => setQuery("")}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                title="清空搜索"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        <div className="flex items-center justify-between flex-wrap gap-2">
          <div className="flex items-center gap-1 rounded-xl bg-[var(--bg-sidebar)] p-1 border border-[var(--border-subtle)] text-xs flex-wrap">
            {[
              { id: "all", label: "全部" },
              { id: "design", label: "设计与应用" },
              { id: "whiteboard", label: "白板" },
              { id: "office", label: "Office 文档" },
              { id: "browser", label: "浏览器" },
              { id: "code", label: "代码" },
            ].map((f) => (
              <button
                key={f.id}
                onClick={() => setFilter(f.id)}
                className={`px-2.5 py-1 rounded-lg cursor-pointer transition-colors ${
                  filter === f.id
                    ? "bg-[var(--bg-elevated)] text-[var(--text-primary)] font-medium shadow-xs"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
          <span className="text-[11px] text-[var(--text-muted)]">
            共 {filtered.length} 项
          </span>
        </div>

        {filtered.length === 0 ? (
          <div className="py-16 text-center rounded-2xl border border-dashed border-[var(--border-strong)]">
            <Sparkles className="w-8 h-8 mx-auto text-[var(--text-muted)] mb-2" />
            <p className="text-sm text-[var(--text-secondary)]">
              {query.trim()
                ? `未找到包含「${query.trim()}」的 Artifact。`
                : "当前分类下暂无作品。可以在对话中让模型生成交互原型、PPT、协作白板或 Office 文档。"}
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
            {filtered.map((a) => (
              <div
                key={a.id}
                onClick={() => onOpenArtifact(a)}
                className="group p-4 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--border-strong)] transition-all cursor-pointer flex flex-col justify-between min-h-[136px]"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    {kindIcon(a.kind)}
                    <span className="text-sm font-medium truncate">
                      {a.title}
                    </span>
                  </div>
                  <span className="text-[10px] font-code px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] text-[var(--text-secondary)] shrink-0">
                    v{a.version}
                  </span>
                </div>

                <div className="mt-3 text-[11px] font-code text-[var(--text-muted)] line-clamp-2">
                  {a.content.slice(0, 120)}
                </div>

                <div className="mt-3 pt-2.5 border-t border-[var(--border-subtle)]/60 flex items-center justify-between text-[11px]">
                  <span className="text-[var(--text-muted)]">
                    {artifactKindLabel(a.kind)}
                  </span>
                  <div className="flex items-center gap-2.5">
                    <span className="text-[var(--text-secondary)] group-hover:text-[var(--text-primary)]">
                      工作台打开
                    </span>
                    <button
                      type="button"
                      onClick={(e) => void handleExportCard(e, a)}
                      className="flex items-center gap-1 text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                      title="导出此作品到本地文件"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>导出</span>
                    </button>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        if (isTauriRuntime()) {
                          api.openArtifactWindow(a.id, a.title).catch(() => {});
                        } else {
                          onOpenArtifact(a);
                        }
                      }}
                      className="flex items-center gap-1 text-[var(--accent)] hover:underline cursor-pointer"
                      title="以独立桌面窗口打开"
                    >
                      <AppWindow className="w-3.5 h-3.5" />
                      <span>独立窗口</span>
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
      {exportToast && (
        <div
          className={`fixed bottom-5 right-5 z-50 flex items-center gap-2.5 px-3.5 py-2 rounded-xl border shadow-lg text-xs ${
            exportToast.isError
              ? "bg-red-50 dark:bg-red-950/90 border-red-300 dark:border-red-800 text-red-700 dark:text-red-200"
              : "bg-[var(--bg-elevated)] border-[var(--border-subtle)] text-[var(--text-primary)]"
          }`}
        >
          <span>{exportToast.message}</span>
          {exportToast.path && isTauriRuntime() && (
            <button
              type="button"
              onClick={() => api.revealInFinder(exportToast.path!).catch(() => {})}
              className="text-[var(--accent)] font-medium hover:underline cursor-pointer"
            >
              在访达中显示
            </button>
          )}
        </div>
      )}
    </div>
  );
}
