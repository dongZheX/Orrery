import { useEffect, useRef, useState } from "react";
import {
  Code2,
  Eye,
  FileCode2,
  FileSpreadsheet,
  FileText,
  Layers,
  LayoutGrid,
  Presentation,
  Sparkles,
} from "lucide-react";

interface LiveBuildStageProps {
  id: string;
  toolName: string;
  bytes: number;
  lines: number;
  targetLabel?: string | null;
  previewTail?: string | null;
  hasExistingArtifact: boolean;
  onViewExistingArtifact?: () => void;
}

function resolveStageMeta(toolName: string) {
  switch (toolName) {
    case "artifact_upsert":
      return {
        title: "正在构建交互作品",
        fileHint: "artifact.html · 实时构建",
        subtitle: "单文件交互作品流式写入中，完成后将自动编译并渲染实时预览",
        Icon: Sparkles,
        accentText: "text-[var(--accent)]",
      };
    case "office_ppt_upsert_slide":
    case "office_create_pptx":
    case "office_create_pptx_from_svgs":
    case "office_ppt_create":
      return {
        title: "正在绘制演示幻灯片",
        fileHint: "presentation.pptx · SVG 矢量引擎",
        subtitle: "正在生成 16:9 高保真演示页面，完成后将自动更新右侧幻灯片工作台",
        Icon: Presentation,
        accentText: "text-orange-600 dark:text-orange-400",
      };
    case "office_create_docx":
    case "office_docx_create":
      return {
        title: "正在撰写 Word 文档",
        fileHint: "document.docx · 结构化排版",
        subtitle: "正在流式写入文档章节，完成后可直接编辑与导出 .docx",
        Icon: FileText,
        accentText: "text-blue-600 dark:text-blue-400",
      };
    case "office_create_xlsx":
    case "office_xlsx_create":
      return {
        title: "正在生成数据表格",
        fileHint: "workbook.xlsx · 公式引擎",
        subtitle: "正在写入工作表与公式，完成后可直接交互计算与导出",
        Icon: FileSpreadsheet,
        accentText: "text-emerald-600 dark:text-emerald-400",
      };
    case "whiteboard_update":
    case "whiteboard_upsert":
      return {
        title: "正在绘制协作白板",
        fileHint: "canvas.whiteboard · 矢量节点",
        subtitle: "正在生成节点与连线拓扑，完成后自动同步到白板画布",
        Icon: LayoutGrid,
        accentText: "text-[var(--accent)]",
      };
    default:
      return {
        title: "正在流式写入代码文件",
        fileHint: "workspace · 实时同步",
        subtitle: "正在写入内容，完成后将自动同步至右侧工作台",
        Icon: Code2,
        accentText: "text-[var(--accent)]",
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

// Deterministic pseudo-code skeleton pattern per line number so the rolling gutter looks genuinely alive
function lineSegments(lineNo: number): { indent: number; widths: { w: number; tone: string }[] } {
  const mod = lineNo % 9;
  const tones = [
    "bg-[var(--accent)]/45",
    "bg-sky-500/35 dark:bg-sky-400/35",
    "bg-emerald-500/35 dark:bg-emerald-400/35",
    "bg-[var(--text-muted)]/28",
  ];
  switch (mod) {
    case 0:
      return { indent: 0, widths: [{ w: 18, tone: tones[0] }, { w: 32, tone: tones[1] }, { w: 14, tone: tones[3] }] };
    case 1:
      return { indent: 16, widths: [{ w: 12, tone: tones[0] }, { w: 46, tone: tones[2] }] };
    case 2:
      return { indent: 16, widths: [{ w: 22, tone: tones[1] }, { w: 38, tone: tones[3] }, { w: 16, tone: tones[2] }] };
    case 3:
      return { indent: 32, widths: [{ w: 15, tone: tones[0] }, { w: 28, tone: tones[3] }, { w: 24, tone: tones[1] }] };
    case 4:
      return { indent: 32, widths: [{ w: 42, tone: tones[2] }, { w: 18, tone: tones[3] }] };
    case 5:
      return { indent: 16, widths: [{ w: 26, tone: tones[1] }, { w: 30, tone: tones[3] }] };
    case 6:
      return { indent: 0, widths: [{ w: 10, tone: tones[3] }] };
    case 7:
      return { indent: 16, widths: [{ w: 18, tone: tones[0] }, { w: 34, tone: tones[1] }, { w: 20, tone: tones[2] }] };
    default:
      return { indent: 32, widths: [{ w: 36, tone: tones[3] }, { w: 22, tone: tones[0] }] };
  }
}

export function LiveBuildStage({
  id,
  toolName,
  bytes,
  lines,
  targetLabel = null,
  previewTail = null,
  hasExistingArtifact,
  onViewExistingArtifact,
}: LiveBuildStageProps) {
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

  const meta = resolveStageMeta(toolName);
  const Icon = meta.Icon;
  const elapsedSec = Math.max(0, Math.floor((now - startedAtRef.current) / 1000));
  const elapsedFloat = Math.max(0.5, (now - startedAtRef.current) / 1000);
  const kbPerSec = bytes >= 1024 && elapsedSec >= 2 ? bytes / 1024 / elapsedFloat : null;

  const realLines = previewTail ? previewTail.split("\n") : [];
  const hasRealPreview = realLines.length > 0;
  const visibleCount = hasRealPreview ? realLines.length : 11;
  const endLine = Math.max(visibleCount, lines);
  const startLine = Math.max(1, endLine - visibleCount + 1);
  const gutterLines = Array.from({ length: visibleCount }, (_, i) => startLine + i);

  return (
    <div className="h-full w-full flex flex-col bg-[var(--bg-sidebar)]">
      {/* Slim Live Sub-bar matching Workbench Artifact Sub-bar */}
      <div className="shrink-0 flex items-center justify-between px-3.5 py-2 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)]/80 gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <span className="relative flex h-2 w-2 shrink-0">
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[var(--accent)] opacity-60" />
            <span className="relative inline-flex rounded-full h-2 w-2 bg-[var(--accent)]" />
          </span>
          <span className="text-xs font-medium text-[var(--text-primary)] truncate">
            {meta.title}
          </span>
          <span className="px-2 py-0.5 rounded-full text-[10.5px] font-medium bg-[var(--accent-soft)] text-[var(--accent)] shrink-0">
            实时同步
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <span className="text-[11px] text-[var(--text-muted)] tabular-nums">
            {formatBytes(bytes)} · 约 {lines} 行
          </span>
          {hasExistingArtifact && onViewExistingArtifact && (
            <button
              type="button"
              onClick={onViewExistingArtifact}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
            >
              <Eye className="w-3 h-3" />
              <span>查看已有作品</span>
            </button>
          )}
        </div>
      </div>

      {/* Centered Live Builder Canvas */}
      <div
        className="flex-1 min-h-0 overflow-auto flex items-center justify-center p-6"
        style={{
          backgroundImage:
            "radial-gradient(var(--border-strong) 1px, transparent 1px)",
          backgroundSize: "20px 20px",
        }}
      >
        <div className="w-full max-w-lg rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] shadow-sm overflow-hidden">
          {/* Mock Window Chrome */}
          <div className="flex items-center justify-between px-4 py-2.5 border-b border-[var(--border-subtle)] bg-[var(--bg-card)]/80">
            <div className="flex items-center gap-2 min-w-0">
              <div className="w-7 h-7 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)] flex items-center justify-center shrink-0">
                <Icon className={`w-3.5 h-3.5 ${meta.accentText}`} />
              </div>
              <div className="min-w-0">
                <div className="text-xs font-medium text-[var(--text-primary)] truncate">
                  {meta.title}
                </div>
                <div className="text-[10.5px] text-[var(--text-muted)] font-code truncate">
                  {targetLabel ? `${targetLabel} · 实时构建` : meta.fileHint}
                </div>
              </div>
            </div>

            <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] text-[11px] font-medium shrink-0">
              <span className="inline-flex items-end gap-[2px] h-2.5" aria-hidden="true">
                <span className="w-[2px] rounded-full bg-[var(--accent)] stream-eq-1" />
                <span className="w-[2px] rounded-full bg-[var(--accent)] stream-eq-2" />
                <span className="w-[2px] rounded-full bg-[var(--accent)] stream-eq-3" />
              </span>
              <span>写入中</span>
            </div>
          </div>

          {/* Rolling Live Code-Line Viewport (real decoded code when available, smooth skeleton before content starts) */}
          <div className="px-4 py-3.5 bg-[var(--bg-main)] border-b border-[var(--border-subtle)] font-code text-[11px] space-y-1 overflow-x-hidden">
            {hasRealPreview
              ? realLines.map((codeLine, idx) => {
                  const lineNo = startLine + idx;
                  const isActiveLine = idx === realLines.length - 1;
                  return (
                    <div
                      key={`${lineNo}-${idx}`}
                      className={`flex items-start gap-3 rounded px-1.5 py-0.5 ${
                        isActiveLine ? "bg-[var(--accent-soft)]/55" : ""
                      }`}
                    >
                      <span
                        className={`w-9 text-right tabular-nums shrink-0 text-[10.5px] select-none ${
                          isActiveLine
                            ? "text-[var(--accent)] font-semibold"
                            : "text-[var(--text-muted)]/65"
                        }`}
                      >
                        {lineNo}
                      </span>
                      <span className="flex-1 min-w-0 whitespace-pre truncate text-[var(--text-primary)]/90 leading-snug">
                        {codeLine || " "}
                        {isActiveLine && (
                          <span className="inline-block w-[5px] h-3 ml-0.5 align-middle rounded-[1px] bg-[var(--accent)] animate-pulse" />
                        )}
                      </span>
                    </div>
                  );
                })
              : gutterLines.map((lineNo, idx) => {
                  const isActiveLine = idx === gutterLines.length - 1;
                  const seg = lineSegments(lineNo);
                  return (
                    <div
                      key={lineNo}
                      className={`flex items-center gap-3 rounded px-1.5 py-0.5 transition-colors select-none ${
                        isActiveLine ? "bg-[var(--accent-soft)]/55" : ""
                      }`}
                    >
                      <span
                        className={`w-9 text-right tabular-nums shrink-0 text-[10.5px] ${
                          isActiveLine
                            ? "text-[var(--accent)] font-semibold"
                            : "text-[var(--text-muted)]/65"
                        }`}
                      >
                        {lineNo}
                      </span>
                      <div
                        style={{ paddingLeft: seg.indent }}
                        className="flex items-center gap-1.5 flex-1 min-w-0"
                      >
                        {seg.widths.map((w, wi) => (
                          <span
                            key={wi}
                            style={{ width: `${w.w}%` }}
                            className={`h-[6px] rounded-full ${w.tone} ${
                              isActiveLine ? "animate-pulse" : ""
                            }`}
                          />
                        ))}
                        {isActiveLine && (
                          <span className="inline-block w-[5px] h-3 rounded-[1px] bg-[var(--accent)] animate-pulse shrink-0" />
                        )}
                      </div>
                    </div>
                  );
                })}
          </div>

          {/* 3 Live Telemetry Metrics */}
          <div className="grid grid-cols-3 divide-x divide-[var(--border-subtle)] bg-[var(--bg-card)]/55">
            <div className="px-3.5 py-2.5">
              <div className="text-[10.5px] text-[var(--text-muted)] flex items-center gap-1">
                <FileCode2 className="w-3 h-3" />
                <span>已写入体积</span>
              </div>
              <div className="mt-0.5 text-sm font-semibold text-[var(--text-primary)] tabular-nums font-code">
                {formatBytes(bytes)}
              </div>
            </div>
            <div className="px-3.5 py-2.5">
              <div className="text-[10.5px] text-[var(--text-muted)] flex items-center gap-1">
                <Layers className="w-3 h-3" />
                <span>累计代码行</span>
              </div>
              <div className="mt-0.5 text-sm font-semibold text-[var(--text-primary)] tabular-nums font-code">
                {lines.toLocaleString()} 行
              </div>
            </div>
            <div className="px-3.5 py-2.5">
              <div className="text-[10.5px] text-[var(--text-muted)]">
                速率 / 耗时
              </div>
              <div className="mt-0.5 text-sm font-semibold text-[var(--text-primary)] tabular-nums font-code">
                {kbPerSec !== null && kbPerSec >= 0.05
                  ? `${kbPerSec.toFixed(1)} KB/s`
                  : formatElapsed(elapsedSec)}
                {kbPerSec !== null && kbPerSec >= 0.05 && elapsedSec >= 2 && (
                  <span className="text-[10.5px] font-normal text-[var(--text-muted)] ml-1">
                    {formatElapsed(elapsedSec)}
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Footer explanation + Razor-thin shimmer bar */}
          <div className="px-4 py-2 text-[11px] text-[var(--text-muted)] bg-[var(--bg-elevated)] border-t border-[var(--border-subtle)]">
            {meta.subtitle}
          </div>
          <div className="h-[2.5px] w-full bg-[var(--border-subtle)]/70 overflow-hidden">
            <div className="h-full w-2/5 rounded-full bg-gradient-to-r from-transparent via-[var(--accent)] to-transparent artifact-shimmer-bar" />
          </div>
        </div>
      </div>
    </div>
  );
}
