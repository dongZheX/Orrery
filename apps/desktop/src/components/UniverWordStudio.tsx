import { memo, useCallback, useEffect, useRef, useState } from "react";
import { LayoutList, Sparkles } from "lucide-react";
import {
  BooleanNumber,
  createUniver,
  defaultTheme,
  HorizontalAlign,
  LocaleType,
  mergeLocales,
  type IDocumentData,
  type IParagraph,
  type ITextRun,
} from "@univerjs/presets";
import { UniverDocsCorePreset } from "@univerjs/preset-docs-core";
import UniverPresetDocsCoreZhCN from "@univerjs/preset-docs-core/locales/zh-CN";

import "@univerjs/preset-docs-core/lib/index.css";

import {
  WordStudioPane,
  type DocBlock,
  type DocxModel,
} from "./WordStudioPane";

function alignToUniverDoc(align?: string): HorizontalAlign | undefined {
  if (align === "center") return HorizontalAlign.CENTER;
  if (align === "right") return HorizontalAlign.RIGHT;
  if (align === "justify") return HorizontalAlign.JUSTIFIED;
  return HorizontalAlign.LEFT;
}

function appendInlineRuns(
  text: string,
  baseStart: number,
  baseStyle: NonNullable<ITextRun["ts"]>,
  runsOut: ITextRun[]
): string {
  const regex = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*)/g;
  let lastIdx = 0;
  let m: RegExpExecArray | null;
  let plainOut = "";
  let cursor = baseStart;

  while ((m = regex.exec(text)) !== null) {
    if (m.index > lastIdx) {
      const seg = text.slice(lastIdx, m.index);
      runsOut.push({ st: cursor, ed: cursor + seg.length, ts: { ...baseStyle } });
      plainOut += seg;
      cursor += seg.length;
    }
    const token = m[0];
    if (token.startsWith("**") && token.endsWith("**")) {
      const inner = token.slice(2, -2);
      runsOut.push({
        st: cursor,
        ed: cursor + inner.length,
        ts: { ...baseStyle, bl: BooleanNumber.TRUE },
      });
      plainOut += inner;
      cursor += inner.length;
    } else if (token.startsWith("`") && token.endsWith("`")) {
      const inner = token.slice(1, -1);
      runsOut.push({
        st: cursor,
        ed: cursor + inner.length,
        ts: {
          ...baseStyle,
          ff: "Menlo",
          cl: { rgb: "#B45309" },
          bg: { rgb: "#F4F2EC" },
        },
      });
      plainOut += inner;
      cursor += inner.length;
    } else if (token.startsWith("*") && token.endsWith("*")) {
      const inner = token.slice(1, -1);
      runsOut.push({
        st: cursor,
        ed: cursor + inner.length,
        ts: { ...baseStyle, it: BooleanNumber.TRUE },
      });
      plainOut += inner;
      cursor += inner.length;
    }
    lastIdx = m.index + token.length;
  }

  if (lastIdx < text.length) {
    const rest = text.slice(lastIdx);
    runsOut.push({ st: cursor, ed: cursor + rest.length, ts: { ...baseStyle } });
    plainOut += rest;
  }

  return plainOut;
}

function docxModelToUniverDoc(doc: DocxModel): Partial<IDocumentData> {
  let stream = "";
  const textRuns: ITextRun[] = [];
  const paragraphs: IParagraph[] = [];

  const pushPara = (
    rawText: string,
    ts: NonNullable<ITextRun["ts"]>,
    pStyle?: IParagraph["paragraphStyle"],
    parseInline = false
  ) => {
    const start = stream.length;
    const clean = rawText.replace(/\r/g, "");
    if (parseInline) {
      const plain = appendInlineRuns(clean, start, ts, textRuns);
      stream += plain;
    } else {
      if (clean.length > 0) {
        textRuns.push({ st: start, ed: start + clean.length, ts });
      }
      stream += clean;
    }
    const paraEnd = stream.length;
    stream += "\r";
    paragraphs.push({
      paragraphId: `p-${paragraphs.length + 1}`,
      startIndex: paraEnd,
      paragraphStyle: pStyle ?? { spaceBelow: { v: 6 }, lineSpacing: 1.5 },
    });
  };

  // Document title & subtitle
  pushPara(
    doc.title || "未命名文档",
    { fs: 22, bl: BooleanNumber.TRUE, cl: { rgb: "#1F1E1D" } },
    { spaceBelow: { v: 8 }, lineSpacing: 1.3 }
  );

  if (doc.subtitle?.trim()) {
    pushPara(
      doc.subtitle.trim(),
      { fs: 12, cl: { rgb: "#6B6A65" } },
      { spaceBelow: { v: 10 }, lineSpacing: 1.4 }
    );
  }

  const metaParts = [
    doc.author?.trim() ? `作者：${doc.author.trim()}` : "",
    doc.date?.trim() ? `日期：${doc.date.trim()}` : "",
  ].filter(Boolean);
  if (metaParts.length > 0) {
    pushPara(
      metaParts.join("   ·   "),
      { fs: 10, cl: { rgb: "#8C8B85" } },
      { spaceBelow: { v: 14 }, lineSpacing: 1.4 }
    );
  }

  for (const block of doc.blocks) {
    switch (block.type) {
      case "heading": {
        const fs = block.level === 1 ? 17 : block.level === 2 ? 14 : 12;
        pushPara(
          block.text,
          { fs, bl: BooleanNumber.TRUE, cl: { rgb: "#1F1E1D" } },
          { spaceAbove: { v: 12 }, spaceBelow: { v: 6 }, lineSpacing: 1.35 }
        );
        break;
      }
      case "paragraph": {
        const lines = block.text.split("\n");
        for (const line of lines) {
          pushPara(
            line,
            { fs: 11, cl: { rgb: "#1F1E1D" } },
            {
              horizontalAlign: alignToUniverDoc(block.align),
              spaceBelow: { v: 6 },
              lineSpacing: 1.6,
            },
            true
          );
        }
        break;
      }
      case "bullet_list": {
        for (const item of block.items) {
          pushPara(
            `•  ${item}`,
            { fs: 11, cl: { rgb: "#1F1E1D" } },
            { indentStart: { v: 18 }, spaceBelow: { v: 4 }, lineSpacing: 1.5 },
            true
          );
        }
        break;
      }
      case "numbered_list": {
        block.items.forEach((item, i) => {
          pushPara(
            `${i + 1}.  ${item}`,
            { fs: 11, cl: { rgb: "#1F1E1D" } },
            { indentStart: { v: 18 }, spaceBelow: { v: 4 }, lineSpacing: 1.5 },
            true
          );
        });
        break;
      }
      case "callout": {
        const bgMap: Record<string, string> = {
          tip: "#ECFDF5",
          warn: "#FFFBEB",
          note: "#F5F3FF",
          info: "#F4F6FA",
        };
        const bg = bgMap[block.tone ?? "info"] ?? "#F4F6FA";
        const prefix = block.title?.trim() ? `【${block.title.trim()}】` : "【提示】";
        pushPara(
          `${prefix} ${block.text}`,
          { fs: 11, cl: { rgb: "#1F1E1D" }, bg: { rgb: bg } },
          { indentStart: { v: 12 }, spaceAbove: { v: 6 }, spaceBelow: { v: 8 }, lineSpacing: 1.55 },
          true
        );
        break;
      }
      case "quote": {
        const text = block.attribution?.trim()
          ? `“${block.text}” —— ${block.attribution.trim()}`
          : `“${block.text}”`;
        pushPara(
          text,
          { fs: 11, it: BooleanNumber.TRUE, cl: { rgb: "#52514D" } },
          { indentStart: { v: 20 }, spaceAbove: { v: 6 }, spaceBelow: { v: 8 }, lineSpacing: 1.55 }
        );
        break;
      }
      case "code_block": {
        const header = block.language?.trim() ? `[${block.language.trim()}]` : "[code]";
        pushPara(
          header,
          { fs: 9.5, bl: BooleanNumber.TRUE, ff: "Menlo", cl: { rgb: "#6B6A65" }, bg: { rgb: "#F6F5F1" } },
          { indentStart: { v: 10 }, spaceAbove: { v: 6 }, spaceBelow: { v: 2 }, lineSpacing: 1.3 }
        );
        for (const line of block.code.split("\n")) {
          pushPara(
            line || " ",
            { fs: 10, ff: "Menlo", cl: { rgb: "#1F1E1D" }, bg: { rgb: "#F6F5F1" } },
            { indentStart: { v: 10 }, spaceBelow: { v: 1 }, lineSpacing: 1.35 }
          );
        }
        break;
      }
      case "table": {
        if (block.headers.length > 0) {
          pushPara(
            `| ${block.headers.join(" | ")} |`,
            { fs: 10.5, bl: BooleanNumber.TRUE, cl: { rgb: "#1F1E1D" }, bg: { rgb: "#F4F2EC" } },
            { spaceAbove: { v: 6 }, spaceBelow: { v: 2 }, lineSpacing: 1.4 }
          );
        }
        for (const row of block.rows) {
          pushPara(
            `| ${row.join(" | ")} |`,
            { fs: 10.5, cl: { rgb: "#1F1E1D" } },
            { spaceBelow: { v: 2 }, lineSpacing: 1.4 }
          );
        }
        break;
      }
      case "divider": {
        pushPara(
          "────────────────────────────────────────────────",
          { fs: 10, cl: { rgb: "#D1CFC7" } },
          { horizontalAlign: HorizontalAlign.CENTER, spaceAbove: { v: 6 }, spaceBelow: { v: 6 } }
        );
        break;
      }
    }
  }

  if (stream.length === 0) {
    stream = "\r";
    paragraphs.push({ paragraphId: "p-1", startIndex: 0 });
  }
  const sectionEnd = stream.length;
  stream += "\n";

  return {
    id: "orrery-doc",
    title: doc.title || "Word 文档",
    body: {
      dataStream: stream,
      textRuns,
      paragraphs,
      sectionBreaks: [{ sectionId: "sec-1", startIndex: sectionEnd }],
    },
    documentStyle: {
      pageSize: { width: 495, height: 740 }, // Split-pane friendly A4 proportions (no horizontal clip)
      marginTop: 40,
      marginBottom: 40,
      marginLeft: 44,
      marginRight: 44,
      renderConfig: {
        horizontalAlign: HorizontalAlign.UNSPECIFIED,
        vertexAngle: 0,
        centerAngle: 0,
      },
    },
  };
}

function univerDocToDocxModel(snap: IDocumentData, prev: DocxModel): DocxModel {
  const body = snap.body;
  if (!body?.dataStream) return prev;
  const stream = body.dataStream;
  const runs = body.textRuns ?? [];
  const rawParas = (body.paragraphs ?? [])
    .slice()
    .sort((a, b) => a.startIndex - b.startIndex);

  const lines: { text: string; maxFs: number; isBold: boolean; isCode: boolean; align?: "left" | "center" | "right" | "justify" }[] = [];
  let prevStart = 0;

  for (const p of rawParas) {
    const end = p.startIndex;
    if (end < prevStart || end > stream.length) continue;
    const rawSlice = stream.slice(prevStart, end).replace(/[\r\n]/g, "");
    let maxFs = 11;
    let boldChars = 0;
    let totalChars = 0;
    let isCode = false;

    for (const r of runs) {
      const ovStart = Math.max(prevStart, r.st);
      const ovEnd = Math.min(end, r.ed);
      if (ovEnd > ovStart) {
        const len = ovEnd - ovStart;
        totalChars += len;
        if (r.ts?.fs) maxFs = Math.max(maxFs, r.ts.fs);
        if (r.ts?.bl === BooleanNumber.TRUE) boldChars += len;
        if (r.ts?.ff?.toLowerCase().includes("menlo") || r.ts?.ff?.toLowerCase().includes("mono")) {
          isCode = true;
        }
      }
    }

    const align =
      p.paragraphStyle?.horizontalAlign === HorizontalAlign.CENTER
        ? "center"
        : p.paragraphStyle?.horizontalAlign === HorizontalAlign.RIGHT
        ? "right"
        : p.paragraphStyle?.horizontalAlign === HorizontalAlign.JUSTIFIED
        ? "justify"
        : undefined;

    if (rawSlice.trim().length > 0) {
      lines.push({
        text: rawSlice.trim(),
        maxFs,
        isBold: totalChars > 0 && boldChars >= totalChars * 0.6,
        isCode,
        align,
      });
    }
    prevStart = end + 1;
  }

  if (lines.length === 0) {
    return { ...prev, blocks: [] };
  }

  const title = lines[0].text;
  let startIdx = 1;
  let subtitle = prev.subtitle ?? undefined;
  if (
    lines[1] &&
    lines[1].maxFs <= 13 &&
    !lines[1].isBold &&
    !lines[1].text.startsWith("作者：") &&
    !lines[1].text.startsWith("|") &&
    !lines[1].text.startsWith("•") &&
    prev.subtitle
  ) {
    subtitle = lines[1].text;
    startIdx = 2;
  }

  const blocks: DocBlock[] = [];
  for (let i = startIdx; i < lines.length; i++) {
    const ln = lines[i];
    if (ln.text.startsWith("作者：") && ln.maxFs <= 10.5) continue;
    if (/^[─—\-]{10,}$/.test(ln.text)) {
      blocks.push({ type: "divider" });
    } else if (ln.text.startsWith("|") && ln.text.endsWith("|")) {
      const cells = ln.text
        .slice(1, -1)
        .split("|")
        .map((c) => c.trim());
      const last = blocks[blocks.length - 1];
      if (last && last.type === "table") {
        last.rows.push(cells);
      } else {
        blocks.push({ type: "table", headers: cells, rows: [] });
      }
    } else if (ln.isBold && ln.maxFs >= 16) {
      blocks.push({ type: "heading", level: 1, text: ln.text });
    } else if (ln.isBold && ln.maxFs >= 13.5) {
      blocks.push({ type: "heading", level: 2, text: ln.text });
    } else if (ln.isBold && ln.maxFs >= 12) {
      blocks.push({ type: "heading", level: 3, text: ln.text });
    } else if (ln.text.startsWith("•") || ln.text.startsWith("- ")) {
      const clean = ln.text.replace(/^[•\-]\s*/, "").trim();
      const last = blocks[blocks.length - 1];
      if (last && last.type === "bullet_list") {
        last.items.push(clean);
      } else {
        blocks.push({ type: "bullet_list", items: [clean] });
      }
    } else if (/^\d+\.\s+/.test(ln.text)) {
      const clean = ln.text.replace(/^\d+\.\s+/, "").trim();
      const last = blocks[blocks.length - 1];
      if (last && last.type === "numbered_list") {
        last.items.push(clean);
      } else {
        blocks.push({ type: "numbered_list", items: [clean] });
      }
    } else if (ln.isCode) {
      if (/^\[[^\]]+\]$/.test(ln.text)) {
        blocks.push({
          type: "code_block",
          language: ln.text.slice(1, -1),
          code: "",
        });
      } else {
        const last = blocks[blocks.length - 1];
        if (last && last.type === "code_block") {
          last.code = last.code ? `${last.code}\n${ln.text}` : ln.text;
        } else {
          blocks.push({ type: "code_block", language: "text", code: ln.text });
        }
      }
    } else {
      blocks.push({ type: "paragraph", text: ln.text, align: ln.align });
    }
  }

  return {
    ...prev,
    title,
    subtitle,
    blocks,
  };
}

interface Props {
  docxData: DocxModel;
  onChangeDocx: (d: DocxModel) => void;
  onAskAssistant?: (prompt: string) => void;
  docxVersion?: number;
}

export const UniverWordStudio = memo(function UniverWordStudio({
  docxData,
  onChangeDocx,
  onAskAssistant,
  docxVersion,
}: Props) {
  const [engineMode, setEngineMode] = useState<"univer" | "blocks">("univer");
  const [copilotOpen, setCopilotOpen] = useState(false);
  const [copilotPrompt, setCopilotPrompt] = useState("");
  const [agentFlash, setAgentFlash] = useState(false);
  const [initError, setInitError] = useState<string | null>(null);

  const hostRef = useRef<HTMLDivElement>(null);
  const univerApiRef = useRef<ReturnType<typeof createUniver>["univerAPI"] | null>(null);
  const docxDataRef = useRef(docxData);
  docxDataRef.current = docxData;
  const onChangeRef = useRef(onChangeDocx);
  onChangeRef.current = onChangeDocx;

  const lastEmittedSigRef = useRef<string>("");
  const lastAgentVersionRef = useRef<number | undefined>(docxVersion);
  const syncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const suppressEventsRef = useRef(false);

  const flushUniverDocToReact = useCallback(() => {
    const api = univerApiRef.current;
    if (!api) return;
    try {
      const fDoc = api.getActiveDocument();
      if (!fDoc) return;
      const snap = fDoc.getDocumentDataModel().getSnapshot();
      const converted = univerDocToDocxModel(snap, docxDataRef.current);
      const sig = JSON.stringify(converted);
      if (sig !== lastEmittedSigRef.current) {
        lastEmittedSigRef.current = sig;
        onChangeRef.current(converted);
      }
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    if (engineMode !== "univer") return;
    const host = hostRef.current;
    if (!host) return;

    const container = document.createElement("div");
    container.style.width = "100%";
    container.style.height = "100%";
    host.appendChild(container);

    let disposed = false;
    let univerInst: ReturnType<typeof createUniver>["univer"] | null = null;
    let cmdDisposable: { dispose: () => void } | null = null;

    try {
      setInitError(null);
      const { univer, univerAPI } = createUniver({
        locale: LocaleType.ZH_CN,
        locales: {
          [LocaleType.ZH_CN]: mergeLocales(UniverPresetDocsCoreZhCN),
        },
        theme: defaultTheme,
        presets: [
          UniverDocsCorePreset({
            container,
          }),
        ],
      });
      univerInst = univer;
      univerApiRef.current = univerAPI;

      suppressEventsRef.current = true;
      univerAPI.createDocument(docxModelToUniverDoc(docxDataRef.current));
      try {
        const initDoc = univerAPI.getActiveDocument();
        if (initDoc) {
          lastEmittedSigRef.current = JSON.stringify(
            univerDocToDocxModel(
              initDoc.getDocumentDataModel().getSnapshot(),
              docxDataRef.current
            )
          );
        } else {
          lastEmittedSigRef.current = JSON.stringify(docxDataRef.current);
        }
      } catch {
        lastEmittedSigRef.current = JSON.stringify(docxDataRef.current);
      }
      setTimeout(() => {
        suppressEventsRef.current = false;
      }, 650);

      cmdDisposable = univerAPI.addEvent(
        univerAPI.Event.CommandExecuted,
        (cmd: { id?: string }) => {
          if (disposed || suppressEventsRef.current) return;
          const id = (cmd?.id ?? "").toLowerCase();
          const isDocEdit =
            id.includes("rich-text-editing") ||
            id.includes("insert") ||
            id.includes("delete") ||
            id.includes("replace") ||
            id.includes("set-inline-format") ||
            id.includes("set-paragraph") ||
            id.includes("paste") ||
            id.includes("cut") ||
            id.includes("undo") ||
            id.includes("redo");
          if (!isDocEdit) {
            return;
          }
          if (syncTimerRef.current) clearTimeout(syncTimerRef.current);
          syncTimerRef.current = setTimeout(() => {
            flushUniverDocToReact();
          }, 450);
        }
      );
    } catch (e) {
      setInitError(`Univer 原生 Word 引擎初始化失败：${String(e)}`);
    }

    return () => {
      disposed = true;
      if (syncTimerRef.current) clearTimeout(syncTimerRef.current);
      try {
        cmdDisposable?.dispose();
      } catch {
        // ignore
      }
      univerApiRef.current = null;
      const u = univerInst;
      queueMicrotask(() => {
        try {
          u?.dispose();
        } catch {
          // ignore
        }
        container.remove();
      });
    };
  }, [engineMode, flushUniverDocToReact]);

  // Reload Univer Doc on external Agent edits or opening another .docx
  useEffect(() => {
    if (engineMode !== "univer") return;
    const api = univerApiRef.current;
    if (!api) return;
    const incomingSig = JSON.stringify(docxData);
    if (incomingSig === lastEmittedSigRef.current) return;

    suppressEventsRef.current = true;
    try {
      const existing = api.getActiveDocument();
      if (existing) {
        api.disposeUnit(existing.id);
      }
      api.createDocument(docxModelToUniverDoc(docxData));
      lastEmittedSigRef.current = incomingSig;
    } catch {
      // ignore
    }
    setTimeout(() => {
      suppressEventsRef.current = false;
    }, 250);

    if (
      docxVersion !== undefined &&
      lastAgentVersionRef.current !== undefined &&
      docxVersion !== lastAgentVersionRef.current
    ) {
      setAgentFlash(true);
      const t = setTimeout(() => setAgentFlash(false), 3200);
      lastAgentVersionRef.current = docxVersion;
      return () => clearTimeout(t);
    }
    lastAgentVersionRef.current = docxVersion;
  }, [docxData, docxVersion, engineMode]);

  const sendWordCopilot = (instruction: string) => {
    if (!onAskAssistant || !instruction.trim()) return;
    flushUniverDocToReact();
    onAskAssistant(
      `请协同修改当前 Word 文档《${docxDataRef.current.title || "当前文档"}》：\n要求：${instruction.trim()}\n请先调用 office_docx_read 读取我刚才在原生 Word 编辑器里的最新改动，再使用 office_docx_edit 进行精准增量修改（保留其他未改动章节）。`
    );
    setCopilotOpen(false);
    setCopilotPrompt("");
  };

  if (engineMode === "blocks" || initError) {
    return (
      <div className="flex-1 flex flex-col overflow-hidden">
        <div className="flex items-center justify-between px-3 py-1 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] text-[11px]">
          <span className="text-[var(--text-muted)]">
            {initError ?? "当前处于结构块精修模式（支持单块 AI 修改、大纲、表格列增删）"}
          </span>
          <button
            type="button"
            onClick={() => {
              setInitError(null);
              setEngineMode("univer");
            }}
            className="px-2 py-0.5 rounded bg-[var(--accent-soft)] text-[var(--accent)] font-medium cursor-pointer"
          >
            切回原生 Word A4 画布 (Univer)
          </button>
        </div>
        <WordStudioPane
          docxData={docxData}
          onChangeDocx={onChangeDocx}
          onAskAssistant={onAskAssistant}
          docxVersion={docxVersion}
        />
      </div>
    );
  }

  return (
    <div className="flex-1 flex flex-col overflow-hidden bg-[#F6F5F0]">
      {/* Whisper-thin utility strip aligned with Orrery aesthetic */}
      <div className="flex items-center justify-between gap-2 px-3 py-1 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] text-[11px] shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-[var(--text-secondary)] truncate">
            {docxData.title || "未命名文档"} · {docxData.blocks.length} 段
          </span>
          {agentFlash && (
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-500 text-white text-[10px] font-medium animate-pulse">
              <Sparkles className="w-2.5 h-2.5" /> Agent 已同步
            </span>
          )}
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => {
              flushUniverDocToReact();
              setEngineMode("blocks");
            }}
            className="px-2 py-0.5 rounded-md text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer flex items-center gap-1 transition-colors"
            title="切换至大纲与块级精修视图"
          >
            <LayoutList className="w-3 h-3" /> 块级精修
          </button>
          {onAskAssistant && (
            <button
              type="button"
              onClick={() => setCopilotOpen((v) => !v)}
              className="px-2 py-0.5 rounded-md bg-[var(--accent-soft)] text-[var(--accent)] hover:bg-[var(--accent)] hover:text-white font-medium cursor-pointer flex items-center gap-1 transition-colors"
            >
              <Sparkles className="w-3 h-3" /> AI 协同
            </button>
          )}
        </div>
      </div>

      {/* Word Copilot Drawer */}
      {copilotOpen && onAskAssistant && (
        <div className="px-3 py-2 border-b border-[var(--border-subtle)] bg-[var(--accent-soft)]/50 space-y-2 text-xs shrink-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-medium text-[var(--accent)] flex items-center gap-1">
              <Sparkles className="w-3.5 h-3.5" /> Word 协同助手：
            </span>
            {[
              { label: "全文专业润色", prompt: "请对全文进行专业润色，提升逻辑衔接与表达质感，保持核心信息不变。" },
              { label: "审校去 AI 味", prompt: "请审校全文，修正语病与重复套话，让行文更自然克制有专业度。" },
              { label: "文首补执行摘要", prompt: "请在文档开头插入一段核心执行摘要，3 句话概括关键结论与下一步行动。" },
              { label: "提炼结构化对比表", prompt: "请将文中关键指标与对比项提炼为清晰的结构化表格插入合适章节。" },
            ].map((chip) => (
              <button
                key={chip.label}
                type="button"
                onClick={() => sendWordCopilot(chip.prompt)}
                className="px-2 py-0.5 rounded-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] hover:border-[var(--accent)] text-[11px] cursor-pointer"
              >
                {chip.label}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-2">
            <input
              value={copilotPrompt}
              onChange={(e) => setCopilotPrompt(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && copilotPrompt.trim()) {
                  e.preventDefault();
                  sendWordCopilot(copilotPrompt);
                }
              }}
              placeholder="输入对当前 Word 文档的协同修改要求（会自动同步你的最新输入给 Agent）..."
              className="flex-1 px-2.5 py-1 rounded-md bg-[var(--bg-elevated)] border border-[var(--border-subtle)] outline-none focus:border-[var(--accent)] text-xs"
            />
            <button
              type="button"
              onClick={() => sendWordCopilot(copilotPrompt)}
              disabled={!copilotPrompt.trim()}
              className="px-3 py-1 rounded-md bg-[var(--accent)] text-white font-medium disabled:opacity-40 cursor-pointer"
            >
              发送修改
            </button>
          </div>
        </div>
      )}

      {/* Native Univer A4 Word Canvas Host */}
      <div
        ref={hostRef}
        className="orrery-univer-host orrery-univer-doc flex-1 min-h-0 w-full relative overflow-hidden"
      />
    </div>
  );
});
