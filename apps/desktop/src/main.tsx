import React, { useCallback, useEffect, useRef, useState } from "react";
import ReactDOM from "react-dom/client";
import { open } from "@tauri-apps/plugin-dialog";
import {
  AlertCircle,
  CheckCircle2,
  Code2,
  Download,
  Eye,
  Loader2,
  RefreshCw,
  X,
} from "lucide-react";
import { installGlobalInputSanitizer } from "./utils/inputSanitizer";
import App from "./App";
import { api, isTauriRuntime } from "./api";
import { ArtifactPreview } from "./components/ArtifactPreview";
import { CursorOverlay } from "./components/CursorOverlay";
import {
  DesignStudio,
  parseDesignCanvasDocument,
} from "./components/DesignStudio";
import { DesktopPetWindow } from "./components/DesktopPetWindow";
import {
  OfficeStudio,
  type DocxModel,
  type PresentationModel,
  type WorkbookModel,
} from "./components/OfficeStudio";
import {
  WhiteboardStudio,
  type WhiteboardData,
} from "./components/WhiteboardStudio";
import type { Artifact, ArtifactKind } from "./types";
import { exportArtifactWithDialog } from "./utils/exportHelper";
import "./index.css";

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

function kindBadgeLabel(kind: ArtifactKind): string {
  switch (kind) {
    case "pptx":
      return "PPT";
    case "docx":
      return "Word";
    case "xlsx":
      return "Excel";
    case "whiteboard":
      return "白板";
    case "design":
      return "Orrery Design";
    case "html":
      return "HTML";
    case "react":
      return "React";
    case "svg":
      return "SVG";
    case "mermaid":
      return "Mermaid";
    case "markdown":
      return "Markdown";
    case "browser":
      return "网页快照";
    default:
      return "代码";
  }
}

function StandaloneArtifactApp({ artifactId }: { artifactId: string }) {
  const [artifact, setArtifact] = useState<Artifact | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<"preview" | "code">("preview");
  const [exporting, setExporting] = useState(false);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  const [exportToast, setExportToast] = useState<{
    message: string;
    path?: string;
    isError?: boolean;
  } | null>(null);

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
  const [wbData, setWbData] = useState<WhiteboardData>(() =>
    createEmptyWhiteboard()
  );

  const toastTimerRef = useRef<number | null>(null);
  const saveNoticeTimerRef = useRef<number | null>(null);

  const showToast = useCallback(
    (message: string, opts?: { path?: string; isError?: boolean }) => {
      setExportToast({ message, path: opts?.path, isError: opts?.isError });
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      toastTimerRef.current = window.setTimeout(() => {
        setExportToast(null);
        toastTimerRef.current = null;
      }, 6000);
    },
    []
  );

  const flashSaved = useCallback((msg: string) => {
    setSaveNotice(msg);
    if (saveNoticeTimerRef.current !== null) {
      window.clearTimeout(saveNoticeTimerRef.current);
    }
    saveNoticeTimerRef.current = window.setTimeout(() => {
      setSaveNotice(null);
      saveNoticeTimerRef.current = null;
    }, 2400);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      if (saveNoticeTimerRef.current !== null) {
        window.clearTimeout(saveNoticeTimerRef.current);
      }
    };
  }, []);

  const hydrateFromArtifact = useCallback((art: Artifact) => {
    if (art.kind === "whiteboard") {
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
        setWbData(createEmptyWhiteboard());
      }
    } else if (
      art.kind === "docx" ||
      art.kind === "xlsx" ||
      art.kind === "pptx"
    ) {
      setOfficeKind(art.kind);
      try {
        const parsed = JSON.parse(art.content);
        if (art.kind === "docx") setDocxData(parsed);
        if (art.kind === "xlsx") setXlsxData(parsed);
        if (art.kind === "pptx") setPptxData(parsed);
      } catch {
        // keep default model on malformed json
      }
    }
  }, []);

  const loadArtifact = useCallback(async () => {
    setLoading(true);
    setError(null);
    if (!isTauriRuntime()) {
      setLoading(false);
      setError("独立窗口预览仅在桌面端运行时可用。");
      return;
    }
    try {
      api
        .getSettings()
        .then((cfg) => {
          document.documentElement.classList.toggle("dark", cfg.theme === "dark");
        })
        .catch(() => {});

      const all = await api.listAllArtifacts();
      const found = all.find((a) => a.id === artifactId) ?? null;
      if (!found) {
        setArtifact(null);
        setError("未找到该作品，可能已被删除或会话已移除。");
      } else {
        setArtifact(found);
        hydrateFromArtifact(found);
        document.title = found.title || "Orrery Artifact";
      }
    } catch (e) {
      setArtifact(null);
      setError(`加载作品失败：${String(e)}`);
    } finally {
      setLoading(false);
    }
  }, [artifactId, hydrateFromArtifact]);

  useEffect(() => {
    void loadArtifact();
  }, [loadArtifact]);

  const handleSaveWhiteboard = async () => {
    if (!artifact) return;
    const now = new Date().toISOString();
    const updated: Artifact = {
      ...artifact,
      content: JSON.stringify(wbData, null, 2),
      version: artifact.version + 1,
      updated_at: now,
    };
    try {
      const saved = isTauriRuntime() ? await api.saveArtifact(updated) : updated;
      setArtifact(saved);
      flashSaved("白板已保存");
    } catch (e) {
      showToast(`保存白板失败：${String(e)}`, { isError: true });
    }
  };

  const handleSaveOffice = async () => {
    if (!artifact) return;
    const now = new Date().toISOString();
    const content =
      officeKind === "docx"
        ? JSON.stringify(docxData, null, 2)
        : officeKind === "xlsx"
        ? JSON.stringify(xlsxData, null, 2)
        : JSON.stringify(pptxData, null, 2);
    const title =
      (officeKind === "docx"
        ? docxData.title
        : officeKind === "xlsx"
        ? xlsxData.title
        : pptxData.title) || artifact.title;
    const updated: Artifact = {
      ...artifact,
      kind: officeKind,
      title,
      content,
      version: artifact.version + 1,
      updated_at: now,
    };
    try {
      const saved = isTauriRuntime() ? await api.saveArtifact(updated) : updated;
      setArtifact(saved);
      flashSaved("文档已保存");
    } catch (e) {
      showToast(`保存文档失败：${String(e)}`, { isError: true });
    }
  };

  const handleOpenOfficeFile = async () => {
    if (!artifact || !isTauriRuntime()) return;
    try {
      const selected = await open({
        multiple: false,
        filters: [{ name: "Office 文档", extensions: ["docx", "xlsx", "pptx"] }],
      });
      if (typeof selected === "string") {
        const opened = await api.openOfficeFile(artifact.session_id, selected);
        setArtifact(opened);
        hydrateFromArtifact(opened);
        flashSaved(`已打开 ${opened.title}`);
      }
    } catch (e) {
      showToast(`打开文件失败：${String(e)}`, { isError: true });
    }
  };

  const handleExport = async () => {
    if (!artifact || exporting) return;
    setExporting(true);
    try {
      const isOffice =
        artifact.kind === "pptx" ||
        artifact.kind === "docx" ||
        artifact.kind === "xlsx";
      let contentOverride: string | undefined;
      let targetArtifact = artifact;

      if (isOffice) {
        const liveContent =
          officeKind === "docx"
            ? JSON.stringify(docxData, null, 2)
            : officeKind === "xlsx"
            ? JSON.stringify(xlsxData, null, 2)
            : JSON.stringify(pptxData, null, 2);
        const liveTitle =
          (officeKind === "docx"
            ? docxData.title
            : officeKind === "xlsx"
            ? xlsxData.title
            : pptxData.title) || artifact.title;
        targetArtifact = { ...artifact, kind: officeKind, title: liveTitle };
        contentOverride = liveContent;
      } else if (artifact.kind === "whiteboard") {
        contentOverride = JSON.stringify(wbData, null, 2);
      }

      const res = await exportArtifactWithDialog(targetArtifact, contentOverride);
      if (!res.cancelled) {
        showToast(`已导出 ${res.filename}`, { path: res.path });
      }
    } catch (e) {
      showToast(`导出失败：${String(e)}`, { isError: true });
    } finally {
      setExporting(false);
    }
  };

  if (loading) {
    return (
      <div className="h-screen w-screen flex flex-col items-center justify-center gap-2.5 bg-[var(--bg-main)] text-xs text-[var(--text-secondary)]">
        <Loader2 className="w-5 h-5 animate-spin text-[var(--accent)]" />
        <span>正在加载独立窗口作品…</span>
      </div>
    );
  }

  if (error || !artifact) {
    return (
      <div className="h-screen w-screen flex flex-col items-center justify-center gap-3 p-6 bg-[var(--bg-main)] text-center">
        <AlertCircle className="w-7 h-7 text-amber-500" />
        <div className="text-sm font-medium text-[var(--text-primary)]">
          {error || "未找到该作品"}
        </div>
        <div className="text-xs text-[var(--text-muted)] font-code">
          ID: {artifactId}
        </div>
        <button
          type="button"
          onClick={() => void loadArtifact()}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] text-xs text-[var(--text-primary)] cursor-pointer"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span>重新加载</span>
        </button>
      </div>
    );
  }

  const isOffice =
    artifact.kind === "pptx" ||
    artifact.kind === "docx" ||
    artifact.kind === "xlsx";
  const isWhiteboard = artifact.kind === "whiteboard";
  const isDesign = artifact.kind === "design";
  const showSourceToggle =
    !isOffice && !isWhiteboard && !isDesign && artifact.kind !== "code";

  return (
    <div className="h-screen w-screen flex flex-col overflow-hidden bg-[var(--bg-main)] text-[var(--text-primary)] relative">
      {/* Slim Top Bar */}
      <header className="h-11 shrink-0 flex items-center justify-between gap-2 px-3.5 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)]">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-xs font-semibold text-[var(--text-primary)] truncate">
            {artifact.title || "未命名作品"}
          </span>
          <span className="px-1.5 py-0.5 rounded-md bg-[var(--accent-soft)] text-[var(--accent)] text-[10.5px] font-medium shrink-0">
            {kindBadgeLabel(isOffice ? officeKind : artifact.kind)}
          </span>
          <span className="px-1.5 py-0.5 rounded-md bg-[var(--bg-subtle)] text-[var(--text-muted)] font-code text-[10.5px] shrink-0">
            v{artifact.version}
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {saveNotice && (
            <span className="text-[11px] text-emerald-600 dark:text-emerald-400 font-medium">
              {saveNotice}
            </span>
          )}
          {showSourceToggle && (
            <div className="flex items-center rounded-md border border-[var(--border-subtle)] p-0.5 text-[11px] bg-[var(--bg-elevated)]">
              <button
                type="button"
                onClick={() => setViewMode("preview")}
                className={`flex items-center gap-1 px-2 py-0.5 rounded cursor-pointer ${
                  viewMode === "preview"
                    ? "bg-[var(--bg-subtle)] text-[var(--text-primary)] font-medium"
                    : "text-[var(--text-secondary)]"
                }`}
              >
                <Eye className="w-3 h-3" />
                <span>预览</span>
              </button>
              <button
                type="button"
                onClick={() => setViewMode("code")}
                className={`flex items-center gap-1 px-2 py-0.5 rounded cursor-pointer ${
                  viewMode === "code"
                    ? "bg-[var(--bg-subtle)] text-[var(--text-primary)] font-medium"
                    : "text-[var(--text-secondary)]"
                }`}
              >
                <Code2 className="w-3 h-3" />
                <span>源码</span>
              </button>
            </div>
          )}
          <button
            type="button"
            onClick={() => void handleExport()}
            disabled={exporting}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--text-primary)] cursor-pointer disabled:opacity-50"
            title="导出当前作品到本地文件"
          >
            {exporting ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent)]" />
            ) : (
              <Download className="w-3.5 h-3.5 text-[var(--accent)]" />
            )}
            <span>{exporting ? "导出中…" : "导出"}</span>
          </button>
        </div>
      </header>

      {/* Main Content */}
      <div className="flex-1 min-h-0 overflow-hidden">
        {isOffice ? (
          <OfficeStudio
            officeKind={officeKind}
            onChangeKind={setOfficeKind}
            docxData={docxData}
            onChangeDocx={setDocxData}
            xlsxData={xlsxData}
            onChangeXlsx={setXlsxData}
            pptxData={pptxData}
            onChangePptx={setPptxData}
            onOpenFile={() => void handleOpenOfficeFile()}
            onSave={() => void handleSaveOffice()}
            pptxVersion={officeKind === "pptx" ? artifact.version : undefined}
          />
        ) : isDesign ? (
          <DesignStudio
            document={parseDesignCanvasDocument(artifact.content, artifact.title)}
            onChange={(nextDoc) =>
              setArtifact((prev) =>
                prev
                  ? {
                      ...prev,
                      title: nextDoc.title || prev.title,
                      content: JSON.stringify(nextDoc, null, 2),
                    }
                  : prev
              )
            }
            onSave={(nextDoc) => {
              const target =
                nextDoc ??
                parseDesignCanvasDocument(artifact.content, artifact.title);
              const updated: Artifact = {
                ...artifact,
                title: target.title || artifact.title,
                content: JSON.stringify(target, null, 2),
                version: artifact.version + 1,
                updated_at: new Date().toISOString(),
              };
              setArtifact(updated);
              if (isTauriRuntime()) {
                api
                  .saveArtifact(updated)
                  .then((saved) => {
                    setArtifact(saved);
                    setSaveNotice("设计画布已保存");
                    window.setTimeout(() => setSaveNotice(null), 2400);
                  })
                  .catch(() => {});
              }
            }}
            onNotify={(msg, isErr) => showToast(msg, { isError: isErr })}
          />
        ) : isWhiteboard ? (
          <WhiteboardStudio
            data={wbData}
            onChange={setWbData}
            onSave={() => void handleSaveWhiteboard()}
          />
        ) : (
          <ArtifactPreview artifact={artifact} viewMode={viewMode} />
        )}
      </div>

      {/* Export Toast */}
      {exportToast && (
        <div
          className={`fixed top-12 right-4 z-50 max-w-md px-3.5 py-2 rounded-xl border shadow-xl text-xs flex items-center gap-2.5 ${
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

installGlobalInputSanitizer();

const params = new URLSearchParams(window.location.search);
const isCursorOverlay = params.get("overlay") === "cursor";
const isPetWindow = params.get("pet_window") === "1";
const standaloneArtifactId = params.get("standalone_artifact");

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    {isCursorOverlay ? (
      <CursorOverlay />
    ) : isPetWindow ? (
      <DesktopPetWindow />
    ) : standaloneArtifactId ? (
      <StandaloneArtifactApp artifactId={standaloneArtifactId} />
    ) : (
      <App />
    )}
  </React.StrictMode>
);
