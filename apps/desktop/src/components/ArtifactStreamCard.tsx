import { useEffect, useRef, useState } from "react";
import {
  ChevronRight,
  Code2,
  FileSpreadsheet,
  FileText,
  Globe,
  LayoutGrid,
  Palette,
  Presentation,
  Sparkles,
  Wrench,
} from "lucide-react";

interface ArtifactStreamCardProps {
  id: string;
  toolName: string;
  fallbackLabel: string;
  bytes: number;
  lines: number;
  targetLabel?: string | null;
  onOpenWorkbench?: () => void;
}

function resolveStreamMeta(toolName: string, fallbackLabel: string) {
  switch (toolName) {
    case "artifact_upsert":
      return {
        title: "正在构建交互作品",
        badge: "Artifact",
        Icon: Sparkles,
        color: "text-[var(--accent)]",
      };
    case "office_ppt_upsert_slide":
    case "office_create_pptx":
    case "office_create_pptx_from_svgs":
    case "office_ppt_create":
      return {
        title: "正在绘制演示幻灯片",
        badge: "PPT",
        Icon: Presentation,
        color: "text-orange-600 dark:text-orange-400",
      };
    case "office_create_docx":
    case "office_docx_create":
      return {
        title: "正在撰写 Word 文档",
        badge: "DOCX",
        Icon: FileText,
        color: "text-blue-600 dark:text-blue-400",
      };
    case "office_create_xlsx":
    case "office_xlsx_create":
      return {
        title: "正在生成数据表格",
        badge: "XLSX",
        Icon: FileSpreadsheet,
        color: "text-emerald-600 dark:text-emerald-400",
      };
    case "workspace_write_file":
    case "workspace_edit_file":
      return {
        title: "正在写入代码文件",
        badge: "代码",
        Icon: Code2,
        color: "text-[var(--accent)]",
      };
    case "workspace_run_command":
    case "shell_exec":
      return {
        title: "正在执行终端命令",
        badge: "终端",
        Icon: Wrench,
        color: "text-[var(--text-secondary)]",
      };
    case "whiteboard_update":
    case "whiteboard_upsert":
      return {
        title: "正在绘制协作白板",
        badge: "白板",
        Icon: LayoutGrid,
        color: "text-[var(--accent)]",
      };
    case "design_canvas_upsert":
      return {
        title: "正在绘制 Design 多画板画布",
        badge: "Design",
        Icon: Palette,
        color: "text-violet-600 dark:text-violet-400",
      };
    case "design_artboard_patch":
      return {
        title: "正在精准微调设计画板",
        badge: "Design",
        Icon: Palette,
        color: "text-violet-600 dark:text-violet-400",
      };
    case "browser_navigate":
    case "browser_open":
      return {
        title: "正在加载网页内容",
        badge: "网页",
        Icon: Globe,
        color: "text-indigo-600 dark:text-indigo-400",
      };
    default:
      return {
        title: fallbackLabel.startsWith("正在")
          ? fallbackLabel
          : `正在${fallbackLabel}`,
        badge: "写入中",
        Icon: Wrench,
        color: "text-[var(--text-secondary)]",
      };
  }
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

function formatElapsed(sec: number): string {
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}m${s < 10 ? "0" : ""}${s}s`;
}

export function ArtifactStreamCard({
  id,
  toolName,
  fallbackLabel,
  bytes,
  lines,
  targetLabel = null,
  onOpenWorkbench,
}: ArtifactStreamCardProps) {
  const startedAtRef = useRef<number>(Date.now());
  const lastIdRef = useRef<string>(id);
  const [now, setNow] = useState<number>(() => Date.now());

  useEffect(() => {
    if (lastIdRef.current !== id) {
      lastIdRef.current = id;
      startedAtRef.current = Date.now();
    }
  }, [id]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const { title, Icon, color } = resolveStreamMeta(toolName, fallbackLabel);
  const elapsedSec = Math.max(0, Math.floor((now - startedAtRef.current) / 1000));
  const elapsedFloat = Math.max(0.5, (now - startedAtRef.current) / 1000);
  const kbPerSec = bytes >= 1024 && elapsedSec >= 2 ? bytes / 1024 / elapsedFloat : null;

  return (
    <button
      type="button"
      onClick={onOpenWorkbench}
      title="点击在右侧工作台查看实时构建进度"
      className="group/stream relative overflow-hidden w-full max-w-md rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]/65 shadow-[0_1px_2px_rgba(0,0,0,0.03)] my-1.5 text-left transition-all cursor-pointer block"
    >
      <div className="flex items-center gap-3 px-3.5 py-2.5">
        <div className="relative w-9 h-9 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] flex items-center justify-center shrink-0">
          <Icon className={`w-4 h-4 ${color}`} />
          <span className="absolute -top-0.5 -right-0.5 flex h-2 w-2">
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[var(--accent)] opacity-60" />
            <span className="relative inline-flex rounded-full h-2 w-2 bg-[var(--accent)]" />
          </span>
        </div>

        <div className="min-w-0 flex-1">
          <div className="text-[13px] font-medium text-[var(--text-primary)] truncate leading-snug">
            {targetLabel ? `${title} · ${targetLabel}` : title}
          </div>
          <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-[var(--text-muted)] tabular-nums truncate">
            <span>{formatBytes(bytes)}</span>
            {lines > 1 && (
              <>
                <span className="opacity-40">·</span>
                <span>约 {lines} 行</span>
              </>
            )}
            {kbPerSec !== null && kbPerSec >= 0.05 && (
              <>
                <span className="opacity-40">·</span>
                <span>{kbPerSec.toFixed(1)} KB/s</span>
              </>
            )}
            {elapsedSec >= 2 && (
              <>
                <span className="opacity-40">·</span>
                <span>{formatElapsed(elapsedSec)}</span>
              </>
            )}
          </div>
        </div>

        <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] text-[11px] font-medium shrink-0">
          <span className="inline-flex items-end gap-[2px] h-2.5" aria-hidden="true">
            <span className="w-[2px] rounded-full bg-[var(--accent)] stream-eq-1" />
            <span className="w-[2px] rounded-full bg-[var(--accent)] stream-eq-2" />
            <span className="w-[2px] rounded-full bg-[var(--accent)] stream-eq-3" />
          </span>
          <span>写入中</span>
          <ChevronRight className="w-3 h-3 opacity-60 group-hover/stream:translate-x-0.5 transition-transform" />
        </div>
      </div>

      {/* Razor-thin bottom indeterminate shimmer track */}
      <div className="h-[2px] w-full bg-[var(--border-subtle)]/70 overflow-hidden">
        <div className="h-full w-2/5 rounded-full bg-gradient-to-r from-transparent via-[var(--accent)] to-transparent artifact-shimmer-bar" />
      </div>
    </button>
  );
}
