import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { save } from "@tauri-apps/plugin-dialog";
import {
  Check,
  Copy,
  Download,
  FileCode,
  Folder,
  FolderOpen,
  Globe,
  History,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
  X,
} from "lucide-react";
import { api, isTauriRuntime } from "../api";
import type { AgentEvent, FileCheckpoint, FileEntry } from "../types";
import { saveTextWithDialog } from "../utils/exportHelper";

interface StreamingWorkspaceTool {
  id: string;
  name: string;
  bytes: number;
  lines: number;
  targetLabel?: string | null;
  previewTail?: string | null;
}

interface Props {
  sessionId: string;
  workspaceDir: string | null;
  streamingTool?: StreamingWorkspaceTool | null;
  onPreviewUrlInBrowser?: (url: string, title: string) => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Derive an absolute workspace root from full file paths returned by checkpoints
 * or tool outputs when a session has no explicit `workspace_dir` mounted yet.
 */
function inferWorkspaceRootFromPaths(paths: string[]): string | null {
  const valid = paths.filter((p) => p.startsWith("/") && p.length > 1);
  if (valid.length === 0) return null;

  // Prefer known default workspace folder root if present
  for (const p of valid) {
    const isolatedMatch = p.match(/^(.*\/Orrery-Workspaces\/[^/]+)\//);
    if (isolatedMatch) {
      return isolatedMatch[1];
    }
    const marker = "/claude-rust-workspace/";
    const idx = p.indexOf(marker);
    if (idx !== -1) {
      return p.slice(0, idx + marker.length - 1);
    }
    const orreryMarker = "/orrery-workspace/";
    const oIdx = p.indexOf(orreryMarker);
    if (oIdx !== -1) {
      return p.slice(0, oIdx + orreryMarker.length - 1);
    }
  }

  // Otherwise take the longest common parent directory
  const segs = valid.map((p) => p.split("/").slice(0, -1));
  const first = segs[0];
  let commonLen = first.length;
  for (let i = 1; i < segs.length; i++) {
    commonLen = Math.min(commonLen, segs[i].length);
    for (let j = 0; j < commonLen; j++) {
      if (segs[i][j] !== first[j]) {
        commonLen = j;
        break;
      }
    }
  }
  const root = first.slice(0, commonLen).join("/");
  return root.length > 1 ? root : null;
}

function extractPathFromToolOutput(output: string): string | null {
  const match = output.match(/['"](\/[^'"]+)['"]/);
  return match ? match[1] : null;
}

function toRelativePath(root: string, pathOrFull: string): string {
  const cleanRoot = root.replace(/\/+$/, "");
  if (pathOrFull.startsWith(`${cleanRoot}/`)) {
    return pathOrFull.slice(cleanRoot.length + 1);
  }
  return pathOrFull.replace(/^\/+/, "");
}

export function CoworkPanel({
  sessionId,
  workspaceDir,
  streamingTool = null,
  onPreviewUrlInBrowser,
}: Props) {
  const [subTab, setSubTab] = useState<"files" | "checkpoints">("files");
  const [files, setFiles] = useState<FileEntry[]>([]);
  const [checkpoints, setCheckpoints] = useState<FileCheckpoint[]>([]);
  const [inferredDir, setInferredDir] = useState<string | null>(null);
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [filePreview, setFilePreview] = useState<string>("");
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [lastExportedPath, setLastExportedPath] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [copiedPath, setCopiedPath] = useState(false);
  const [writingFile, setWritingFile] = useState<string | null>(null);
  const [recentWrittenFiles, setRecentWrittenFiles] = useState<Set<string>>(
    () => new Set()
  );

  const effectiveWorkspaceDir = workspaceDir || inferredDir;
  const effectiveDirRef = useRef<string | null>(effectiveWorkspaceDir);
  effectiveDirRef.current = effectiveWorkspaceDir;
  const selectedFileRef = useRef<string | null>(selectedFile);
  selectedFileRef.current = selectedFile;
  const pendingToolPathByIdRef = useRef<Map<string, string>>(new Map());
  const timersRef = useRef<Set<number>>(new Set());

  const scheduleTimeout = useCallback((fn: () => void, ms: number) => {
    const id = window.setTimeout(() => {
      timersRef.current.delete(id);
      fn();
    }, ms);
    timersRef.current.add(id);
    return id;
  }, []);

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      for (const id of timers) {
        window.clearTimeout(id);
      }
      timers.clear();
    };
  }, []);

  const openFileInDir = useCallback(async (dir: string, relPath: string) => {
    if (!dir || !isTauriRuntime()) return;
    setSelectedFile(relPath);
    try {
      const content = await api.readWorkspaceFile(dir, relPath);
      setFilePreview(content);
    } catch (e) {
      setFilePreview(`无法预览该文件：${String(e)}`);
    }
  }, []);

  const refresh = useCallback(
    async (opts?: { autoOpenPath?: string | null; fallbackDir?: string | null }) => {
      if (!isTauriRuntime()) return;
      let cps: FileCheckpoint[] = [];
      try {
        cps = await api.listCheckpoints(sessionId);
        setCheckpoints(cps);
      } catch {
        // ignore
      }

      const detected =
        workspaceDir ||
        opts?.fallbackDir ||
        inferWorkspaceRootFromPaths(cps.map((c) => c.file_path)) ||
        effectiveDirRef.current;

      if (!workspaceDir && detected && detected !== effectiveDirRef.current) {
        effectiveDirRef.current = detected;
        setInferredDir(detected);
      }

      if (!detected) return;

      try {
        const listed = await api.listWorkspaceFiles(detected);
        setFiles(listed);

        const targetRel = opts?.autoOpenPath
          ? toRelativePath(detected, opts.autoOpenPath)
          : null;
        if (targetRel && listed.some((f) => !f.is_dir && f.path === targetRel)) {
          await openFileInDir(detected, targetRel);
          return;
        }
        // Keep currently open file content fresh when modified on disk
        const cur = selectedFileRef.current;
        if (cur && listed.some((f) => !f.is_dir && f.path === cur)) {
          const content = await api.readWorkspaceFile(detected, cur);
          setFilePreview(content);
        } else if (!cur && listed.some((f) => !f.is_dir)) {
          // Auto-open the most recently checkpointed file on first load if available
          const latestCp = cps[0];
          const latestRel = latestCp
            ? toRelativePath(detected, latestCp.file_path)
            : null;
          if (
            latestRel &&
            listed.some((f) => !f.is_dir && f.path === latestRel)
          ) {
            await openFileInDir(detected, latestRel);
          }
        }
      } catch {
        // ignore
      }
    },
    [sessionId, workspaceDir, openFileInDir]
  );

  // Reset per-session workspace view and load initial files & checkpoints
  useEffect(() => {
    setSelectedFile(null);
    setFilePreview("");
    setWritingFile(null);
    setRecentWrittenFiles(new Set());
    setInferredDir(null);
    pendingToolPathByIdRef.current.clear();
    void refresh();
  }, [sessionId, workspaceDir]);

  // Real-time workspace file sync via agent-event stream
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let active = true;
    const unlistenPromise = listen<AgentEvent>("agent-event", (ev) => {
      if (!active) return;
      const e = ev.payload;
      if (!("session_id" in e) || e.session_id !== sessionId) return;

      if (e.type === "tool_call_start") {
        if (
          e.name === "workspace_write_file" ||
          e.name === "workspace_edit_file" ||
          e.name === "workspace_delete_file"
        ) {
          const rawPath =
            typeof e.input.path === "string"
              ? e.input.path
              : typeof e.input.file_path === "string"
              ? e.input.file_path
              : null;
          if (rawPath) {
            pendingToolPathByIdRef.current.set(e.tool_use_id, rawPath);
            setWritingFile(rawPath);
          }
        }
      } else if (e.type === "tool_call_result") {
        const isWorkspaceMutation =
          e.name === "workspace_write_file" ||
          e.name === "workspace_edit_file" ||
          e.name === "workspace_delete_file" ||
          e.name === "workspace_run_command" ||
          e.name === "shell_exec" ||
          e.name.startsWith("office_");
        if (!isWorkspaceMutation) return;

        const recordedPath =
          pendingToolPathByIdRef.current.get(e.tool_use_id) ?? null;
        pendingToolPathByIdRef.current.delete(e.tool_use_id);
        setWritingFile(null);

        const fullFromOut = extractPathFromToolOutput(e.output);
        const inferredFromOut = fullFromOut
          ? inferWorkspaceRootFromPaths([fullFromOut])
          : null;
        const targetPath = fullFromOut || recordedPath;
        const rootForRel =
          workspaceDir || inferredFromOut || effectiveDirRef.current;

        if (targetPath && rootForRel && !e.is_error && e.name !== "workspace_delete_file") {
          const rel = toRelativePath(rootForRel, targetPath);
          setRecentWrittenFiles((prev) => {
            const next = new Set(prev);
            next.add(rel);
            return next;
          });
          setStatusMsg(`已实时写入 ${rel}`);
          scheduleTimeout(() => setStatusMsg(null), 3200);
        }

        void refresh({
          autoOpenPath:
            !e.is_error && e.name !== "workspace_delete_file" ? targetPath : null,
          fallbackDir: inferredFromOut,
        });
      }
    });

    return () => {
      active = false;
      unlistenPromise.then((fn) => fn());
    };
  }, [sessionId, workspaceDir, refresh, scheduleTimeout]);

  // Gentle 3s refresh while a workspace tool is streaming so disk changes show up promptly
  const isStreamingWorkspace =
    streamingTool?.name === "workspace_write_file" ||
    streamingTool?.name === "workspace_edit_file";

  useEffect(() => {
    if (!isStreamingWorkspace || !isTauriRuntime()) return;
    const timer = window.setInterval(() => {
      void refresh();
    }, 3000);
    return () => window.clearInterval(timer);
  }, [isStreamingWorkspace, streamingTool?.id, refresh]);

  const filteredFiles = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return files;
    return files.filter((f) => f.path.toLowerCase().includes(q));
  }, [files, searchQuery]);

  const selectedEntry = useMemo(
    () => files.find((f) => f.path === selectedFile) ?? null,
    [files, selectedFile]
  );

  const lineCount = useMemo(() => {
    if (!filePreview) return 0;
    return filePreview.split("\n").length;
  }, [filePreview]);

  const openFile = async (relPath: string) => {
    if (!effectiveWorkspaceDir) return;
    await openFileInDir(effectiveWorkspaceDir, relPath);
  };

  const copySelectedPath = async () => {
    if (!selectedFile) return;
    const fullPath = effectiveWorkspaceDir
      ? `${effectiveWorkspaceDir.replace(/\/$/, "")}/${selectedFile}`
      : selectedFile;
    try {
      await navigator.clipboard.writeText(fullPath);
      setCopiedPath(true);
      scheduleTimeout(() => setCopiedPath(false), 1800);
    } catch {
      setStatusMsg("复制路径失败，请检查剪贴板权限");
      scheduleTimeout(() => setStatusMsg(null), 2400);
    }
  };

  const exportSelectedFile = async () => {
    if (!selectedFile) return;
    const baseName = selectedFile.split("/").pop() || selectedFile;
    const dotIdx = baseName.lastIndexOf(".");
    const stem = dotIdx > 0 ? baseName.slice(0, dotIdx) : baseName;
    const ext = dotIdx > 0 ? baseName.slice(dotIdx + 1) : "";
    try {
      if (isTauriRuntime() && effectiveWorkspaceDir) {
        const picked = await save({
          defaultPath: baseName,
          ...(ext
            ? {
                filters: [
                  { name: `${ext.toUpperCase()} 文件 (.${ext})`, extensions: [ext] },
                ],
              }
            : {}),
        });
        if (!picked) return;
        const report = await api.copyWorkspaceFile(
          effectiveWorkspaceDir,
          selectedFile,
          picked
        );
        const savedName = report.path.split(/[/\\]/).pop() || baseName;
        setLastExportedPath(report.path);
        setStatusMsg(`已导出 ${savedName}`);
        scheduleTimeout(() => {
          setStatusMsg(null);
          setLastExportedPath(null);
        }, 5000);
        return;
      }

      const fallbackExt = ext || "txt";
      const res = await saveTextWithDialog({
        suggestedName: stem,
        extension: fallbackExt,
        filterLabel: `${fallbackExt.toUpperCase()} 文件 (.${fallbackExt})`,
        content: filePreview,
      });
      if (!res.cancelled) {
        setLastExportedPath(res.path ?? null);
        setStatusMsg(`已导出 ${res.filename}`);
        scheduleTimeout(() => {
          setStatusMsg(null);
          setLastExportedPath(null);
        }, 5000);
      }
    } catch (e) {
      setStatusMsg(`导出失败：${String(e)}`);
      scheduleTimeout(() => setStatusMsg(null), 3500);
    }
  };

  const revealSelectedFile = async () => {
    if (!selectedFile || !effectiveWorkspaceDir || !isTauriRuntime()) return;
    const fullPath = `${effectiveWorkspaceDir.replace(/\/$/, "")}/${selectedFile}`;
    try {
      await api.revealInFinder(fullPath);
    } catch (e) {
      setStatusMsg(`打开访达失败：${String(e)}`);
      scheduleTimeout(() => setStatusMsg(null), 3000);
    }
  };

  const previewSelectedHtmlInBrowser = async () => {
    if (!selectedFile || !effectiveWorkspaceDir || !isTauriRuntime()) return;
    try {
      const baseName = selectedFile.split("/").pop() || selectedFile;
      const url = await api.publishWorkspaceFilePreview(
        effectiveWorkspaceDir,
        selectedFile
      );
      onPreviewUrlInBrowser?.(url, baseName);
    } catch (e) {
      setStatusMsg(`浏览器预览失败：${String(e)}`);
      scheduleTimeout(() => setStatusMsg(null), 3000);
    }
  };

  const isHtmlOrSvgFile = Boolean(
    selectedFile && /\.(html?|svg)$/i.test(selectedFile)
  );

  const rollback = async (id: string) => {
    try {
      const res = await api.rollbackCheckpoint(id);
      setStatusMsg(res || "已成功回滚至所选检查点");
      scheduleTimeout(() => setStatusMsg(null), 3000);
      await refresh();
    } catch (e) {
      setStatusMsg(`回滚失败：${String(e)}`);
    }
  };

  return (
    <div className="h-full flex flex-col">
      <div className="flex items-center justify-between px-3 py-2 border-b border-[var(--border-subtle)] bg-[var(--bg-main)] text-xs">
        <div className="flex items-center gap-1">
          <button
            onClick={() => setSubTab("files")}
            className={`flex items-center gap-1 px-2.5 py-1 rounded-md cursor-pointer ${
              subTab === "files"
                ? "bg-[var(--accent-soft)] text-[var(--accent)] font-medium"
                : "text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
            }`}
          >
            <Folder className="w-3.5 h-3.5" />
            <span>工作区文件 ({files.length})</span>
          </button>
          <button
            onClick={() => setSubTab("checkpoints")}
            className={`flex items-center gap-1 px-2.5 py-1 rounded-md cursor-pointer ${
              subTab === "checkpoints"
                ? "bg-[var(--accent-soft)] text-[var(--accent)] font-medium"
                : "text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
            }`}
          >
            <History className="w-3.5 h-3.5" />
            <span>回滚检查点 ({checkpoints.length})</span>
          </button>
        </div>
        <button
          onClick={() => void refresh()}
          className="p-1.5 rounded-md hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
          title="刷新工作区与检查点"
        >
          <RefreshCw className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Live Streaming Workspace File Write Banner */}
      {(isStreamingWorkspace || writingFile) && (
        <div className="shrink-0 relative overflow-hidden border-b border-[var(--border-subtle)] bg-[var(--bg-card)]">
          <div className="flex items-center justify-between gap-2 px-3 py-2 text-xs">
            <div className="flex items-center gap-2 min-w-0">
              <span className="relative flex h-2 w-2 shrink-0">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[var(--accent)] opacity-60" />
                <span className="relative inline-flex rounded-full h-2 w-2 bg-[var(--accent)]" />
              </span>
              <Sparkles className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
              <span className="font-medium text-[var(--text-primary)] truncate">
                {writingFile || streamingTool?.targetLabel
                  ? `正在写入 ${writingFile || streamingTool?.targetLabel}`
                  : "正在流式写入工作区文件"}
              </span>
            </div>
            {streamingTool && (
              <div className="flex items-center gap-2 shrink-0">
                <span className="text-[11px] text-[var(--text-muted)] tabular-nums font-code">
                  {formatBytes(streamingTool.bytes)}
                  {streamingTool.lines > 1
                    ? ` · 约 ${streamingTool.lines} 行`
                    : ""}
                </span>
                <span className="inline-flex items-end gap-[2px] h-2.5" aria-hidden="true">
                  <span className="w-[2px] rounded-full bg-[var(--accent)] stream-eq-1" />
                  <span className="w-[2px] rounded-full bg-[var(--accent)] stream-eq-2" />
                  <span className="w-[2px] rounded-full bg-[var(--accent)] stream-eq-3" />
                </span>
              </div>
            )}
          </div>
          <div className="h-[2px] w-full bg-[var(--border-subtle)]/70 overflow-hidden">
            <div className="h-full w-2/5 rounded-full bg-gradient-to-r from-transparent via-[var(--accent)] to-transparent artifact-shimmer-bar" />
          </div>
          {isStreamingWorkspace && streamingTool?.previewTail && (
            <pre className="px-3 py-2 bg-[var(--bg-main)] border-t border-[var(--border-subtle)] font-code text-[10.5px] leading-snug text-[var(--text-secondary)] max-h-28 overflow-hidden whitespace-pre-wrap break-all">
              {streamingTool.previewTail}
            </pre>
          )}
        </div>
      )}

      {statusMsg && (
        <div className="px-3 py-1.5 text-xs bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-b border-emerald-500/20 flex items-center justify-between gap-2">
          <span className="truncate">{statusMsg}</span>
          {lastExportedPath && isTauriRuntime() && (
            <button
              type="button"
              onClick={() => api.revealInFinder(lastExportedPath).catch(() => {})}
              className="shrink-0 underline font-medium hover:opacity-80 cursor-pointer"
            >
              在访达中显示
            </button>
          )}
        </div>
      )}

      {subTab === "files" ? (
        <div className="flex-1 flex min-h-0">
          {/* Left File Tree with Live Search */}
          <div className="w-56 shrink-0 border-r border-[var(--border-subtle)] flex flex-col bg-[var(--bg-sidebar)]">
            {effectiveWorkspaceDir && (
              <div className="p-2 border-b border-[var(--border-subtle)] space-y-1">
                <div
                  className="px-1 text-[10px] font-code text-[var(--text-muted)] truncate"
                  title={effectiveWorkspaceDir}
                >
                  {effectiveWorkspaceDir.replace(/^\/Users\/[^/]+/, "~")}
                </div>
                <div className="flex items-center gap-1.5 px-2 py-1 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)] focus-within:border-[var(--accent)]">
                  <Search className="w-3 h-3 text-[var(--text-muted)] shrink-0" />
                  <input
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="筛选文件..."
                    className="flex-1 min-w-0 bg-transparent text-[11px] outline-none text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
                  />
                  {searchQuery && (
                    <button
                      onClick={() => setSearchQuery("")}
                      className="text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                      title="清除筛选"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  )}
                </div>
                {searchQuery && (
                  <div className="px-1 text-[10px] text-[var(--text-muted)]">
                    匹配 {filteredFiles.length} / {files.length} 项
                  </div>
                )}
              </div>
            )}

            <div className="flex-1 overflow-y-auto p-2 space-y-0.5 text-xs">
              {!effectiveWorkspaceDir ? (
                <p className="text-[var(--text-muted)] p-2 leading-relaxed">
                  当前会话尚未挂载本地目录。点击输入框左下角 &quot;+&quot; →
                  &quot;挂载本地工作区目录&quot;，或让 AI 写入文件后将自动实时同步至此。
                </p>
              ) : files.length === 0 ? (
                <p className="text-[var(--text-muted)] p-2">工作区暂无文件。</p>
              ) : filteredFiles.length === 0 ? (
                <p className="text-[var(--text-muted)] p-2">
                  未找到包含「{searchQuery}」的文件。
                </p>
              ) : (
                filteredFiles.map((f) => {
                  const isJustWritten = recentWrittenFiles.has(f.path);
                  return (
                    <button
                      key={f.path}
                      disabled={f.is_dir}
                      onClick={() => openFile(f.path)}
                      title={f.path}
                      className={`w-full flex items-center justify-between gap-1.5 px-2 py-1 rounded text-left cursor-pointer ${
                        selectedFile === f.path
                          ? "bg-[var(--accent-soft)] text-[var(--accent)] font-medium"
                          : f.is_dir
                          ? "text-[var(--text-muted)] cursor-default"
                          : "hover:bg-[var(--bg-hover)] text-[var(--text-secondary)]"
                      }`}
                    >
                      <span className="flex items-center gap-1.5 min-w-0">
                        {f.is_dir ? (
                          <Folder className="w-3.5 h-3.5 shrink-0 text-amber-600" />
                        ) : (
                          <FileCode className="w-3.5 h-3.5 shrink-0" />
                        )}
                        <span className="truncate">{f.path}</span>
                      </span>
                      <span className="flex items-center gap-1 shrink-0">
                        {isJustWritten && (
                          <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0" title="本会话刚刚写入" />
                        )}
                        {!f.is_dir && f.size_bytes > 0 && (
                          <span className="text-[10px] text-[var(--text-muted)] font-code">
                            {formatBytes(f.size_bytes)}
                          </span>
                        )}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </div>

          {/* Right File Preview Pane */}
          <div className="flex-1 flex flex-col min-w-0 bg-[var(--bg-main)]">
            {selectedFile ? (
              <>
                <div className="flex items-center justify-between gap-2 px-3 py-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] text-[11px]">
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className="font-code text-[var(--text-primary)] truncate"
                      title={selectedFile}
                    >
                      {selectedFile}
                    </span>
                    {selectedEntry && (
                      <span className="px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] text-[var(--text-muted)] font-code shrink-0">
                        {formatBytes(selectedEntry.size_bytes)}
                      </span>
                    )}
                    <span className="text-[var(--text-muted)] shrink-0">
                      {lineCount} 行
                    </span>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    {isHtmlOrSvgFile &&
                      onPreviewUrlInBrowser &&
                      isTauriRuntime() &&
                      effectiveWorkspaceDir && (
                      <button
                        type="button"
                        onClick={previewSelectedHtmlInBrowser}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] shrink-0 cursor-pointer"
                        title="在内置浏览器中打开实时预览"
                      >
                        <Globe className="w-3 h-3 text-sky-500" />
                        <span>浏览器打开</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={exportSelectedFile}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] shrink-0 cursor-pointer"
                      title="另存导出此文件到任意位置"
                    >
                      <Download className="w-3 h-3 text-[var(--accent)]" />
                      <span>导出</span>
                    </button>
                    {isTauriRuntime() && effectiveWorkspaceDir && (
                      <button
                        type="button"
                        onClick={revealSelectedFile}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] shrink-0 cursor-pointer"
                        title="在 macOS 访达中定位此文件"
                      >
                        <FolderOpen className="w-3 h-3" />
                        <span>访达</span>
                      </button>
                    )}
                    <button
                      onClick={copySelectedPath}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] shrink-0 cursor-pointer"
                      title="复制文件完整路径"
                    >
                      {copiedPath ? (
                        <>
                          <Check className="w-3 h-3 text-emerald-500" />
                          <span className="text-emerald-600 dark:text-emerald-400">
                            已复制
                          </span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3 h-3" />
                          <span>复制路径</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>
                <div className="flex-1 overflow-auto p-4">
                  <pre className="font-code text-xs leading-relaxed whitespace-pre-wrap break-words">
                    {filePreview}
                  </pre>
                </div>
              </>
            ) : (
              <div className="flex-1 flex items-center justify-center p-4">
                <p className="text-xs text-[var(--text-muted)]">
                  点击左侧文件以预览内容，AI 写入新文件时也会在此实时展开。
                </p>
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="flex-1 overflow-y-auto p-4 space-y-2">
          {checkpoints.length === 0 ? (
            <p className="text-xs text-[var(--text-secondary)] text-center py-8 leading-relaxed">
              每次工作区文件修改都会自动在此保存修改前快照，支持随时一键回滚。
            </p>
          ) : (
            checkpoints.map((cp) => (
              <div
                key={cp.id}
                className="flex items-center justify-between gap-3 p-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-main)] text-xs"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="font-medium truncate text-[var(--text-primary)]">
                    {cp.summary}
                  </div>
                  <div className="font-code text-[11px] text-[var(--text-muted)] truncate">
                    {cp.file_path}
                  </div>
                  {cp.created_at && (
                    <div className="text-[10px] text-[var(--text-muted)]">
                      快照时间：{new Date(cp.created_at).toLocaleString("zh-CN")}
                    </div>
                  )}
                </div>
                <button
                  onClick={() => rollback(cp.id)}
                  className="flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] text-[var(--accent)] shrink-0 cursor-pointer font-medium"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>一键回滚</span>
                </button>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}
