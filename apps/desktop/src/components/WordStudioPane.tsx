import { memo, useEffect, useMemo, useRef, useState } from "react";
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  ArrowDown,
  ArrowUp,
  Bold,
  Code2,
  Eye,
  FileCode,
  FileText,
  Heading1,
  Info,
  Italic,
  List,
  ListOrdered,
  Minus,
  PanelLeft,
  Pencil,
  Plus,
  Quote,
  Redo2,
  Sparkles,
  Table2,
  Trash2,
  Undo2,
} from "lucide-react";

export type DocBlock =
  | { type: "heading"; level: number; text: string }
  | { type: "paragraph"; text: string; align?: "left" | "center" | "right" | "justify" }
  | { type: "bullet_list"; items: string[] }
  | { type: "numbered_list"; items: string[] }
  | {
      type: "callout";
      tone?: "info" | "tip" | "warn" | "note";
      title?: string | null;
      text: string;
    }
  | { type: "quote"; text: string; attribution?: string | null }
  | { type: "code_block"; language?: string | null; code: string }
  | { type: "table"; headers: string[]; rows: string[][] }
  | { type: "divider" };

export interface DocxModel {
  title: string;
  subtitle?: string | null;
  author?: string | null;
  date?: string | null;
  header?: string | null;
  footer?: string | null;
  blocks: DocBlock[];
}

function countWords(doc: DocxModel): number {
  const parts: string[] = [doc.title, doc.subtitle ?? ""];
  for (const b of doc.blocks) {
    switch (b.type) {
      case "heading":
      case "paragraph":
        parts.push(b.text);
        break;
      case "bullet_list":
      case "numbered_list":
        parts.push(b.items.join(" "));
        break;
      case "callout":
        parts.push(b.title ?? "", b.text);
        break;
      case "quote":
        parts.push(b.text, b.attribution ?? "");
        break;
      case "code_block":
        parts.push(b.code);
        break;
      case "table":
        parts.push(b.headers.join(" "), b.rows.flat().join(" "));
        break;
      case "divider":
        break;
    }
  }
  const joined = parts.join(" ");
  const cjk = (joined.match(/[\u4e00-\u9fff\u3400-\u4dbf]/g) ?? []).length;
  const words = joined
    .replace(/[\u4e00-\u9fff\u3400-\u4dbf]/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean).length;
  return cjk + words;
}

function renderInlineFormatted(text: string): React.ReactNode {
  const tokens: React.ReactNode[] = [];
  const regex = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*)/g;
  let lastIdx = 0;
  let m: RegExpExecArray | null;
  let k = 0;
  while ((m = regex.exec(text)) !== null) {
    if (m.index > lastIdx) {
      tokens.push(text.slice(lastIdx, m.index));
    }
    const seg = m[0];
    if (seg.startsWith("**") && seg.endsWith("**")) {
      tokens.push(
        <strong key={k++} className="font-semibold text-[#111]">
          {seg.slice(2, -2)}
        </strong>
      );
    } else if (seg.startsWith("`") && seg.endsWith("`")) {
      tokens.push(
        <code
          key={k++}
          className="px-1 py-0.5 rounded bg-[#F4F2EC] text-[#B45309] font-code text-[0.9em]"
        >
          {seg.slice(1, -1)}
        </code>
      );
    } else if (seg.startsWith("*") && seg.endsWith("*")) {
      tokens.push(
        <em key={k++} className="italic">
          {seg.slice(1, -1)}
        </em>
      );
    }
    lastIdx = m.index + seg.length;
  }
  if (lastIdx < text.length) {
    tokens.push(text.slice(lastIdx));
  }
  return tokens;
}

function blockSignature(b: DocBlock): string {
  return JSON.stringify(b);
}

interface Props {
  docxData: DocxModel;
  onChangeDocx: (d: DocxModel) => void;
  onAskAssistant?: (prompt: string) => void;
  docxVersion?: number;
}

export const WordStudioPane = memo(function WordStudioPane({
  docxData,
  onChangeDocx,
  onAskAssistant,
  docxVersion,
}: Props) {
  const [showOutline, setShowOutline] = useState(true);
  const [readingPreview, setReadingPreview] = useState(false);
  const [showMeta, setShowMeta] = useState(
    Boolean(docxData.author || docxData.date || docxData.header || docxData.footer)
  );
  const [undoStack, setUndoStack] = useState<DocxModel[]>([]);
  const [redoStack, setRedoStack] = useState<DocxModel[]>([]);
  const [copilotBlockIdx, setCopilotBlockIdx] = useState<number | null>(null);
  const [copilotDocOpen, setCopilotDocOpen] = useState(false);
  const [copilotPrompt, setCopilotPrompt] = useState("");
  const [recentlyUpdatedBlocks, setRecentlyUpdatedBlocks] = useState<Set<number>>(
    new Set()
  );

  const prevSigsRef = useRef<string[]>([]);
  const lastVersionRef = useRef<number | undefined>(docxVersion);
  const blockRefs = useRef<Record<number, HTMLDivElement | null>>({});

  // Track Agent-driven updates and flash changed blocks
  useEffect(() => {
    const nextSigs = docxData.blocks.map(blockSignature);
    const versionChanged =
      docxVersion !== undefined &&
      lastVersionRef.current !== undefined &&
      docxVersion !== lastVersionRef.current;

    if (versionChanged) {
      const changed = new Set<number>();
      for (let i = 0; i < nextSigs.length; i++) {
        if (prevSigsRef.current[i] !== nextSigs[i]) {
          changed.add(i);
        }
      }
      if (changed.size > 0) {
        setRecentlyUpdatedBlocks(changed);
        const timer = setTimeout(() => setRecentlyUpdatedBlocks(new Set()), 3600);
        prevSigsRef.current = nextSigs;
        lastVersionRef.current = docxVersion;
        return () => clearTimeout(timer);
      }
    }
    prevSigsRef.current = nextSigs;
    lastVersionRef.current = docxVersion;
  }, [docxData.blocks, docxVersion]);

  const commitChange = (next: DocxModel) => {
    setUndoStack((prev) => [...prev.slice(-24), docxData]);
    setRedoStack([]);
    onChangeDocx(next);
  };

  const handleUndo = () => {
    if (undoStack.length === 0) return;
    const prev = undoStack[undoStack.length - 1];
    setUndoStack((s) => s.slice(0, -1));
    setRedoStack((r) => [...r.slice(-24), docxData]);
    onChangeDocx(prev);
  };

  const handleRedo = () => {
    if (redoStack.length === 0) return;
    const next = redoStack[redoStack.length - 1];
    setRedoStack((r) => r.slice(0, -1));
    setUndoStack((s) => [...s.slice(-24), docxData]);
    onChangeDocx(next);
  };

  const wordCount = useMemo(() => countWords(docxData), [docxData]);
  const outlineItems = useMemo(
    () =>
      docxData.blocks
        .map((b, idx) => (b.type === "heading" ? { idx, level: b.level, text: b.text } : null))
        .filter((x): x is { idx: number; level: number; text: string } => x !== null),
    [docxData.blocks]
  );

  const insertBlock = (block: DocBlock, atIndex?: number) => {
    const next = [...docxData.blocks];
    if (atIndex === undefined) {
      next.push(block);
    } else {
      next.splice(atIndex, 0, block);
    }
    commitChange({ ...docxData, blocks: next });
  };

  const moveBlock = (idx: number, dir: -1 | 1) => {
    const target = idx + dir;
    if (target < 0 || target >= docxData.blocks.length) return;
    const next = [...docxData.blocks];
    const [moved] = next.splice(idx, 1);
    next.splice(target, 0, moved);
    commitChange({ ...docxData, blocks: next });
  };

  const deleteBlock = (idx: number) => {
    commitChange({
      ...docxData,
      blocks: docxData.blocks.filter((_, i) => i !== idx),
    });
  };

  const updateBlock = (idx: number, block: DocBlock) => {
    const next = [...docxData.blocks];
    next[idx] = block;
    onChangeDocx({ ...docxData, blocks: next });
  };

  const sendDocCopilot = (instruction: string, blockIdx?: number) => {
    if (!onAskAssistant || !instruction.trim()) return;
    const docTitle = docxData.title || "当前 Word 文档";
    if (blockIdx !== undefined) {
      const b = docxData.blocks[blockIdx];
      const preview = JSON.stringify(b).slice(0, 180);
      onAskAssistant(
        `请协同修改 Word 文档《${docTitle}》的第 ${blockIdx} 号区块（0-based index=${blockIdx}，当前内容预览：${preview}）：\n要求：${instruction.trim()}\n请先调用 office_docx_read 确认最新内容，再使用 office_docx_edit 精准修改对应区块（保留其他区块不变）。`
      );
      setCopilotBlockIdx(null);
    } else {
      onAskAssistant(
        `请协同修改当前 Word 文档《${docTitle}》：\n要求：${instruction.trim()}\n请先调用 office_docx_read 读取我刚才的最新编辑内容，再使用 office_docx_edit 进行增量精准修改（不要覆盖无关段落）。`
      );
      setCopilotDocOpen(false);
    }
    setCopilotPrompt("");
  };

  const wrapParagraphSyntax = (idx: number, markerLeft: string, markerRight = markerLeft) => {
    const b = docxData.blocks[idx];
    if (!b || b.type !== "paragraph") return;
    const sample = b.text.trim()
      ? `${b.text} ${markerLeft}重点文本${markerRight}`
      : `${markerLeft}重点文本${markerRight}`;
    updateBlock(idx, { ...b, text: sample });
  };

  return (
    <div
      className="flex-1 flex flex-col overflow-hidden"
      onKeyDown={(e) => {
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
          if (e.shiftKey) {
            e.preventDefault();
            handleRedo();
          } else if (undoStack.length > 0 && document.activeElement?.tagName !== "TEXTAREA" && document.activeElement?.tagName !== "INPUT") {
            e.preventDefault();
            handleUndo();
          }
        }
      }}
    >
      {/* Word Rich Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] text-[11px]">
        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            onClick={() => setShowOutline((v) => !v)}
            className={`px-1.5 py-1 rounded border cursor-pointer flex items-center gap-1 ${
              showOutline
                ? "border-[var(--accent)]/40 bg-[var(--accent-soft)] text-[var(--accent)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)]"
            }`}
            title="显示/隐藏文档大纲"
          >
            <PanelLeft className="w-3.5 h-3.5" />
            <span>大纲</span>
          </button>

          <button
            type="button"
            onClick={handleUndo}
            disabled={undoStack.length === 0}
            className="p-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] disabled:opacity-35 cursor-pointer"
            title="撤销"
          >
            <Undo2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={handleRedo}
            disabled={redoStack.length === 0}
            className="p-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] disabled:opacity-35 cursor-pointer"
            title="重做"
          >
            <Redo2 className="w-3.5 h-3.5" />
          </button>

          <span className="h-4 w-px bg-[var(--border-subtle)] mx-0.5" />

          <button
            type="button"
            onClick={() => insertBlock({ type: "heading", level: 2, text: "新章节标题" })}
            className="px-2 py-0.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] cursor-pointer flex items-center gap-1"
          >
            <Heading1 className="w-3 h-3" /> 标题
          </button>
          <button
            type="button"
            onClick={() => insertBlock({ type: "paragraph", text: "" })}
            className="px-2 py-0.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] cursor-pointer flex items-center gap-1"
          >
            <FileText className="w-3 h-3" /> 段落
          </button>
          <button
            type="button"
            onClick={() =>
              insertBlock({ type: "bullet_list", items: ["第一条要点", "第二条要点"] })
            }
            className="px-2 py-0.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] cursor-pointer flex items-center gap-1"
          >
            <List className="w-3 h-3" /> 列表
          </button>
          <button
            type="button"
            onClick={() =>
              insertBlock({ type: "numbered_list", items: ["第一步", "第二步"] })
            }
            className="px-2 py-0.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] cursor-pointer flex items-center gap-1"
          >
            <ListOrdered className="w-3 h-3" /> 编号
          </button>
          <button
            type="button"
            onClick={() =>
              insertBlock({
                type: "callout",
                tone: "info",
                title: "核心提示",
                text: "在此补充关键结论、注意事项或背景说明。",
              })
            }
            className="px-2 py-0.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] cursor-pointer flex items-center gap-1"
          >
            <Info className="w-3 h-3 text-blue-500" /> 提示框
          </button>
          <button
            type="button"
            onClick={() =>
              insertBlock({ type: "quote", text: "在此输入金句或原文引用。", attribution: "" })
            }
            className="px-2 py-0.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] cursor-pointer flex items-center gap-1"
          >
            <Quote className="w-3 h-3" /> 引用
          </button>
          <button
            type="button"
            onClick={() =>
              insertBlock({ type: "code_block", language: "ts", code: "// 代码示例\n" })
            }
            className="px-2 py-0.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] cursor-pointer flex items-center gap-1"
          >
            <FileCode className="w-3 h-3" /> 代码
          </button>
          <button
            type="button"
            onClick={() =>
              insertBlock({
                type: "table",
                headers: ["指标", "数值", "说明"],
                rows: [
                  ["响应延迟", "< 100ms", "本地原生引擎"],
                  ["完成率", "99.5%", "季度目标"],
                ],
              })
            }
            className="px-2 py-0.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] cursor-pointer flex items-center gap-1"
          >
            <Table2 className="w-3 h-3" /> 表格
          </button>
          <button
            type="button"
            onClick={() => insertBlock({ type: "divider" })}
            className="px-1.5 py-0.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] cursor-pointer"
            title="插入分割线"
          >
            <Minus className="w-3 h-3" />
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setShowMeta((v) => !v)}
            className={`px-2 py-0.5 rounded border cursor-pointer ${
              showMeta
                ? "border-[var(--accent)]/40 bg-[var(--accent-soft)] text-[var(--accent)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)]"
            }`}
          >
            页眉/信息
          </button>
          <button
            type="button"
            onClick={() => setReadingPreview((v) => !v)}
            className={`px-2 py-0.5 rounded border cursor-pointer flex items-center gap-1 ${
              readingPreview
                ? "border-[var(--accent)] bg-[var(--accent)] text-white"
                : "border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)]"
            }`}
            title="切换编辑模式 / 排版预览模式"
          >
            {readingPreview ? <Pencil className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
            <span>{readingPreview ? "返回编辑" : "排版预览"}</span>
          </button>
          {onAskAssistant && (
            <button
              type="button"
              onClick={() => setCopilotDocOpen((v) => !v)}
              className="px-2 py-0.5 rounded border border-[var(--accent)]/40 bg-[var(--accent-soft)] text-[var(--accent)] hover:bg-[var(--accent)] hover:text-white font-medium cursor-pointer flex items-center gap-1 transition-colors"
            >
              <Sparkles className="w-3 h-3" /> AI 协同修改
            </button>
          )}
          <span className="text-[var(--text-muted)] tabular-nums">约 {wordCount} 字</span>
        </div>
      </div>

      {/* Document-level AI Copilot Bar */}
      {copilotDocOpen && onAskAssistant && (
        <div className="px-3 py-2 border-b border-[var(--border-subtle)] bg-[var(--accent-soft)]/50 space-y-2 text-xs">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-medium text-[var(--accent)] flex items-center gap-1">
              <Sparkles className="w-3.5 h-3.5" /> Word 协同助手：
            </span>
            {[
              { label: "全文专业润色", prompt: "请对全文进行专业润色，提升逻辑衔接与书面表达流畅度，保持核心事实不变。" },
              { label: "纠错与去 AI 味", prompt: "请审校全文，修正语病与重复表达，去除套话和机械感，让行文更自然克制。" },
              { label: "文首补充执行摘要", prompt: "请在文档开头插入一个 Callout 执行摘要提示框，3 句话概括核心结论与行动建议。" },
              { label: "提炼关键数据表", prompt: "请将文中关键指标或对比信息提炼为一张清晰的结构化表格，插入到合适章节。" },
            ].map((chip) => (
              <button
                key={chip.label}
                type="button"
                onClick={() => sendDocCopilot(chip.prompt)}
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
                  sendDocCopilot(copilotPrompt);
                }
              }}
              placeholder="输入协同修改指令（会自动同步你的最新手动编辑给 Agent，精准局部更新）..."
              className="flex-1 px-2.5 py-1 rounded-md bg-[var(--bg-elevated)] border border-[var(--border-subtle)] outline-none focus:border-[var(--accent)] text-xs"
            />
            <button
              type="button"
              onClick={() => sendDocCopilot(copilotPrompt)}
              disabled={!copilotPrompt.trim()}
              className="px-3 py-1 rounded-md bg-[var(--accent)] text-white font-medium disabled:opacity-40 cursor-pointer"
            >
              发送修改
            </button>
          </div>
        </div>
      )}

      {/* Body: Optional Outline + Paper Canvas */}
      <div className="flex-1 flex overflow-hidden bg-[var(--bg-sidebar)]">
        {showOutline && (
          <aside className="w-48 shrink-0 border-r border-[var(--border-subtle)] bg-[var(--bg-main)]/70 p-2.5 overflow-y-auto hidden sm:block">
            <div className="text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)] mb-2 px-1">
              文档大纲 ({outlineItems.length})
            </div>
            {outlineItems.length === 0 ? (
              <div className="text-[11px] text-[var(--text-muted)] px-1 leading-relaxed">
                添加标题块后，此处自动生成可跳转目录。
              </div>
            ) : (
              <div className="space-y-0.5">
                {outlineItems.map((item) => (
                  <button
                    key={item.idx}
                    type="button"
                    onClick={() => {
                      blockRefs.current[item.idx]?.scrollIntoView({
                        behavior: "smooth",
                        block: "center",
                      });
                    }}
                    style={{ paddingLeft: `${Math.max(0, item.level - 1) * 10 + 6}px` }}
                    className="w-full text-left py-1 pr-1.5 rounded text-[11.5px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] truncate cursor-pointer"
                    title={item.text}
                  >
                    {item.text || "(未命名标题)"}
                  </button>
                ))}
              </div>
            )}
            <div className="mt-4 pt-3 border-t border-[var(--border-subtle)] px-1 space-y-1 text-[10.5px] text-[var(--text-muted)]">
              <div>区块总数：{docxData.blocks.length}</div>
              <div>表格数：{docxData.blocks.filter((b) => b.type === "table").length}</div>
              <div>行内语法：**加粗** *斜体* `代码`</div>
            </div>
          </aside>
        )}

        <div className="flex-1 overflow-auto p-5 md:p-6">
          <div className="max-w-[740px] mx-auto bg-white text-[#1F1E1D] rounded-xl shadow-sm border border-black/10 p-7 md:p-9 space-y-4">
            {showMeta && (
              <div className="grid grid-cols-2 gap-2 p-2.5 rounded-lg bg-[#FAF9F5] border border-[#E8E6DE] text-xs">
                <input
                  value={docxData.author ?? ""}
                  placeholder="作者（可选）"
                  onChange={(e) =>
                    onChangeDocx({ ...docxData, author: e.target.value || undefined })
                  }
                  className="px-2 py-1 rounded bg-white border border-[#E5E3DC] outline-none"
                />
                <input
                  value={docxData.date ?? ""}
                  placeholder="日期，如 2026-12-11"
                  onChange={(e) =>
                    onChangeDocx({ ...docxData, date: e.target.value || undefined })
                  }
                  className="px-2 py-1 rounded bg-white border border-[#E5E3DC] outline-none"
                />
                <input
                  value={docxData.header ?? ""}
                  placeholder="页眉文案（导出 .docx / PDF 显示）"
                  onChange={(e) =>
                    onChangeDocx({ ...docxData, header: e.target.value || undefined })
                  }
                  className="px-2 py-1 rounded bg-white border border-[#E5E3DC] outline-none"
                />
                <input
                  value={docxData.footer ?? ""}
                  placeholder="页脚文案（导出 .docx / PDF 显示）"
                  onChange={(e) =>
                    onChangeDocx({ ...docxData, footer: e.target.value || undefined })
                  }
                  className="px-2 py-1 rounded bg-white border border-[#E5E3DC] outline-none"
                />
              </div>
            )}

            {docxData.header && readingPreview && (
              <div className="text-right text-[11px] text-[#8C8B85] border-b border-[#ECEAE3] pb-1">
                {docxData.header}
              </div>
            )}

            <input
              value={docxData.title}
              placeholder="文档标题..."
              onChange={(e) => onChangeDocx({ ...docxData, title: e.target.value })}
              className="w-full font-editorial text-2xl font-bold outline-none bg-transparent"
            />
            <input
              value={docxData.subtitle ?? ""}
              placeholder="文档副标题..."
              onChange={(e) => onChangeDocx({ ...docxData, subtitle: e.target.value })}
              className="w-full text-sm text-[#6B6A65] outline-none bg-transparent"
            />
            {(docxData.author || docxData.date) && (
              <div className="text-xs text-[#8C8B85]">
                {[
                  docxData.author ? `作者：${docxData.author}` : "",
                  docxData.date ? `日期：${docxData.date}` : "",
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </div>
            )}
            <hr className="border-[#E5E3DC]" />

            {docxData.blocks.length === 0 && (
              <div className="py-12 text-center text-xs text-[#8C8B85] space-y-2 select-none">
                <div>空白文档 · 点击上方工具栏插入标题、段落、提示框、代码块或表格</div>
                <div>也可以直接点击「AI 协同修改」让 Agent 起草或与你逐段共创</div>
              </div>
            )}

            {docxData.blocks.map((block, idx) => {
              const justUpdated = recentlyUpdatedBlocks.has(idx);
              return (
                <div
                  key={idx}
                  ref={(el) => {
                    blockRefs.current[idx] = el;
                  }}
                  className={`group relative rounded-lg transition-all ${
                    justUpdated
                      ? "ring-2 ring-emerald-500/60 bg-emerald-50/50 p-2 -mx-2"
                      : "hover:bg-[#FAF9F5]/70 px-1.5 py-1 -mx-1.5"
                  }`}
                >
                  {/* Floating Block Actions */}
                  {!readingPreview && (
                    <div className="opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity absolute -top-2.5 right-1 flex items-center gap-0.5 bg-white border border-[#E5E3DC] rounded-md shadow-xs px-1 py-0.5 z-10 text-[10.5px]">
                      <span className="text-[#9A9890] px-1 font-code">#{idx}</span>
                      {onAskAssistant && (
                        <button
                          type="button"
                          onClick={() =>
                            setCopilotBlockIdx(copilotBlockIdx === idx ? null : idx)
                          }
                          className="px-1.5 py-0.5 rounded bg-[#FDF3EF] text-[#C85A34] hover:bg-[#D97757] hover:text-white cursor-pointer flex items-center gap-0.5"
                          title="让 AI 协同修改此区块"
                        >
                          <Sparkles className="w-3 h-3" /> AI改
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => moveBlock(idx, -1)}
                        disabled={idx === 0}
                        className="p-0.5 text-[#6B6A65] hover:text-[#1F1E1D] disabled:opacity-30 cursor-pointer"
                        title="上移"
                      >
                        <ArrowUp className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => moveBlock(idx, 1)}
                        disabled={idx === docxData.blocks.length - 1}
                        className="p-0.5 text-[#6B6A65] hover:text-[#1F1E1D] disabled:opacity-30 cursor-pointer"
                        title="下移"
                      >
                        <ArrowDown className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => insertBlock({ type: "paragraph", text: "" }, idx + 1)}
                        className="p-0.5 text-[#6B6A65] hover:text-[#1F1E1D] cursor-pointer"
                        title="在下方插入段落"
                      >
                        <Plus className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => deleteBlock(idx)}
                        className="p-0.5 text-red-400 hover:text-red-600 cursor-pointer"
                        title="删除此区块"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  )}

                  {justUpdated && (
                    <div className="mb-1 inline-flex items-center gap-1 text-[10px] font-medium text-emerald-700 bg-emerald-100 px-1.5 py-0.5 rounded">
                      <Sparkles className="w-2.5 h-2.5" /> Agent 刚更新
                    </div>
                  )}

                  {/* HEADING */}
                  {block.type === "heading" && (
                    <div className="flex items-center gap-2">
                      {!readingPreview && (
                        <select
                          value={block.level}
                          onChange={(e) =>
                            updateBlock(idx, { ...block, level: Number(e.target.value) })
                          }
                          className="text-[10.5px] font-semibold px-1 py-0.5 rounded border border-[#E5E3DC] bg-[#FAF9F5] text-[#6B6A65] outline-none cursor-pointer"
                        >
                          <option value={1}>H1</option>
                          <option value={2}>H2</option>
                          <option value={3}>H3</option>
                        </select>
                      )}
                      <input
                        value={block.text}
                        readOnly={readingPreview}
                        placeholder="输入章节标题..."
                        onChange={(e) => updateBlock(idx, { ...block, text: e.target.value })}
                        className={`w-full font-editorial font-bold outline-none bg-transparent ${
                          block.level === 1
                            ? "text-xl pb-1 border-b-2 border-[#D97757]/70"
                            : block.level === 2
                            ? "text-lg"
                            : "text-base text-[#3F3E3B]"
                        }`}
                      />
                    </div>
                  )}

                  {/* PARAGRAPH */}
                  {block.type === "paragraph" && (
                    <div className="space-y-1">
                      {!readingPreview && (
                        <div className="opacity-0 group-hover:opacity-100 flex items-center gap-1 text-[10px] text-[#8C8B85]">
                          <button
                            type="button"
                            onClick={() => wrapParagraphSyntax(idx, "**")}
                            className="p-0.5 rounded hover:bg-[#ECEAE3] cursor-pointer"
                            title="插入加粗标记 **...**"
                          >
                            <Bold className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => wrapParagraphSyntax(idx, "*")}
                            className="p-0.5 rounded hover:bg-[#ECEAE3] cursor-pointer"
                            title="插入斜体标记 *...*"
                          >
                            <Italic className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => wrapParagraphSyntax(idx, "`")}
                            className="p-0.5 rounded hover:bg-[#ECEAE3] cursor-pointer"
                            title="插入行内代码 `...`"
                          >
                            <Code2 className="w-3 h-3" />
                          </button>
                          <span className="mx-0.5">|</span>
                          {(["left", "center", "right"] as const).map((al) => {
                            const Icon =
                              al === "left"
                                ? AlignLeft
                                : al === "center"
                                ? AlignCenter
                                : AlignRight;
                            return (
                              <button
                                key={al}
                                type="button"
                                onClick={() => updateBlock(idx, { ...block, align: al })}
                                className={`p-0.5 rounded cursor-pointer ${
                                  (block.align ?? "left") === al
                                    ? "bg-[#ECEAE3] text-[#1F1E1D]"
                                    : "hover:bg-[#ECEAE3]"
                                }`}
                              >
                                <Icon className="w-3 h-3" />
                              </button>
                            );
                          })}
                        </div>
                      )}
                      {readingPreview ? (
                        <p
                          style={{ textAlign: block.align ?? "left" }}
                          className="text-sm leading-relaxed whitespace-pre-wrap"
                        >
                          {renderInlineFormatted(block.text)}
                        </p>
                      ) : (
                        <textarea
                          value={block.text}
                          rows={Math.max(2, Math.min(10, block.text.split("\n").length + 1))}
                          placeholder="在此输入段落正文（支持 **加粗**、*斜体*、`代码`）..."
                          style={{ textAlign: block.align ?? "left" }}
                          onChange={(e) => updateBlock(idx, { ...block, text: e.target.value })}
                          className="w-full text-sm leading-relaxed outline-none bg-transparent resize-y"
                        />
                      )}
                    </div>
                  )}

                  {/* BULLET / NUMBERED LIST */}
                  {(block.type === "bullet_list" || block.type === "numbered_list") && (
                    <div className="space-y-1">
                      {block.type === "bullet_list" ? (
                        <ul className="list-disc pl-5 space-y-1 text-sm">
                          {block.items.map((it, i) => (
                            <li key={i} className="group/item">
                              {readingPreview ? (
                                <span>{renderInlineFormatted(it)}</span>
                              ) : (
                                <div className="flex items-center gap-1">
                                  <input
                                    value={it}
                                    onChange={(e) => {
                                      const items = [...block.items];
                                      items[i] = e.target.value;
                                      updateBlock(idx, { type: "bullet_list", items });
                                    }}
                                    className="w-full outline-none bg-transparent"
                                  />
                                  {block.items.length > 1 && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        updateBlock(idx, {
                                          type: "bullet_list",
                                          items: block.items.filter((_, j) => j !== i),
                                        })
                                      }
                                      className="opacity-0 group-hover/item:opacity-100 text-red-400 hover:text-red-600 text-[11px] px-1 cursor-pointer"
                                    >
                                      ×
                                    </button>
                                  )}
                                </div>
                              )}
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <ol className="list-decimal pl-5 space-y-1 text-sm">
                          {block.items.map((it, i) => (
                            <li key={i} className="group/item">
                              {readingPreview ? (
                                <span>{renderInlineFormatted(it)}</span>
                              ) : (
                                <div className="flex items-center gap-1">
                                  <input
                                    value={it}
                                    onChange={(e) => {
                                      const items = [...block.items];
                                      items[i] = e.target.value;
                                      updateBlock(idx, { type: "numbered_list", items });
                                    }}
                                    className="w-full outline-none bg-transparent"
                                  />
                                  {block.items.length > 1 && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        updateBlock(idx, {
                                          type: "numbered_list",
                                          items: block.items.filter((_, j) => j !== i),
                                        })
                                      }
                                      className="opacity-0 group-hover/item:opacity-100 text-red-400 hover:text-red-600 text-[11px] px-1 cursor-pointer"
                                    >
                                      ×
                                    </button>
                                  )}
                                </div>
                              )}
                            </li>
                          ))}
                        </ol>
                      )}
                      {!readingPreview && (
                        <button
                          type="button"
                          onClick={() =>
                            updateBlock(idx, {
                              ...block,
                              items: [...block.items, "新增列表项"],
                            })
                          }
                          className="text-[11px] text-[#6B6A65] hover:text-[#1F1E1D] pl-5 cursor-pointer"
                        >
                          + 添加条目
                        </button>
                      )}
                    </div>
                  )}

                  {/* CALLOUT */}
                  {block.type === "callout" && (() => {
                    const tone = block.tone ?? "info";
                    const toneClass =
                      tone === "tip"
                        ? "bg-[#ECFDF5] border-l-[#059669]"
                        : tone === "warn"
                        ? "bg-[#FFFBEB] border-l-[#D97706]"
                        : tone === "note"
                        ? "bg-[#F5F3FF] border-l-[#7C3AED]"
                        : "bg-[#F4F6FA] border-l-[#2563EB]";
                    return (
                      <div className={`rounded-r-lg border-l-4 p-3 space-y-1 ${toneClass}`}>
                        <div className="flex items-center justify-between gap-2">
                          <input
                            value={block.title ?? ""}
                            readOnly={readingPreview}
                            placeholder="提示框标题（可选）"
                            onChange={(e) =>
                              updateBlock(idx, { ...block, title: e.target.value })
                            }
                            className="flex-1 text-xs font-semibold outline-none bg-transparent"
                          />
                          {!readingPreview && (
                            <select
                              value={tone}
                              onChange={(e) =>
                                updateBlock(idx, {
                                  ...block,
                                  tone: e.target.value as "info" | "tip" | "warn" | "note",
                                })
                              }
                              className="text-[10.5px] bg-white/80 border border-black/10 rounded px-1 py-0.5 outline-none cursor-pointer"
                            >
                              <option value="info">信息 Info</option>
                              <option value="tip">建议 Tip</option>
                              <option value="warn">警告 Warn</option>
                              <option value="note">备注 Note</option>
                            </select>
                          )}
                        </div>
                        {readingPreview ? (
                          <div className="text-sm leading-relaxed">
                            {renderInlineFormatted(block.text)}
                          </div>
                        ) : (
                          <textarea
                            value={block.text}
                            rows={2}
                            onChange={(e) =>
                              updateBlock(idx, { ...block, text: e.target.value })
                            }
                            className="w-full text-sm leading-relaxed outline-none bg-transparent resize-y"
                          />
                        )}
                      </div>
                    );
                  })()}

                  {/* QUOTE */}
                  {block.type === "quote" && (
                    <blockquote className="border-l-4 border-[#D1CFC7] pl-4 py-1 space-y-1">
                      <textarea
                        value={block.text}
                        readOnly={readingPreview}
                        rows={2}
                        placeholder="输入引用文字..."
                        onChange={(e) => updateBlock(idx, { ...block, text: e.target.value })}
                        className="w-full text-sm italic text-[#52514D] outline-none bg-transparent resize-y"
                      />
                      <input
                        value={block.attribution ?? ""}
                        readOnly={readingPreview}
                        placeholder="— 出处 / 作者（可选）"
                        onChange={(e) =>
                          updateBlock(idx, { ...block, attribution: e.target.value })
                        }
                        className="w-full text-xs text-[#8C8B85] outline-none bg-transparent"
                      />
                    </blockquote>
                  )}

                  {/* CODE BLOCK */}
                  {block.type === "code_block" && (
                    <div className="rounded-lg bg-[#F6F5F1] border border-[#E5E3DC] p-3 space-y-1.5">
                      <div className="flex items-center justify-between">
                        <input
                          value={block.language ?? ""}
                          readOnly={readingPreview}
                          placeholder="language (e.g. rust, ts, python)"
                          onChange={(e) =>
                            updateBlock(idx, { ...block, language: e.target.value })
                          }
                          className="text-[11px] font-code font-semibold uppercase text-[#8C8B85] outline-none bg-transparent w-48"
                        />
                      </div>
                      <textarea
                        value={block.code}
                        readOnly={readingPreview}
                        rows={Math.max(3, Math.min(14, block.code.split("\n").length + 1))}
                        onChange={(e) => updateBlock(idx, { ...block, code: e.target.value })}
                        className="w-full font-code text-xs leading-relaxed outline-none bg-transparent resize-y"
                      />
                    </div>
                  )}

                  {/* TABLE (with add/remove rows & columns) */}
                  {block.type === "table" && (
                    <div className="space-y-1.5 overflow-x-auto">
                      <table className="w-full text-xs border-collapse border border-[#E5E3DC]">
                        <thead>
                          <tr className="bg-[#F4F3EE]">
                            {block.headers.map((h, ci) => (
                              <th
                                key={ci}
                                className="border border-[#E5E3DC] p-1.5 text-left font-semibold group/col relative"
                              >
                                <div className="flex items-center gap-1">
                                  <input
                                    value={h}
                                    readOnly={readingPreview}
                                    onChange={(e) => {
                                      const headers = [...block.headers];
                                      headers[ci] = e.target.value;
                                      updateBlock(idx, { ...block, headers });
                                    }}
                                    className="w-full outline-none bg-transparent font-semibold"
                                  />
                                  {!readingPreview && block.headers.length > 1 && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        updateBlock(idx, {
                                          ...block,
                                          headers: block.headers.filter((_, j) => j !== ci),
                                          rows: block.rows.map((r) =>
                                            r.filter((_, j) => j !== ci)
                                          ),
                                        })
                                      }
                                      className="opacity-0 group-hover/col:opacity-100 text-red-400 hover:text-red-600 cursor-pointer"
                                      title="删除此列"
                                    >
                                      ×
                                    </button>
                                  )}
                                </div>
                              </th>
                            ))}
                            {!readingPreview && <th className="w-7 border border-[#E5E3DC]" />}
                          </tr>
                        </thead>
                        <tbody>
                          {block.rows.map((r, ri) => (
                            <tr
                              key={ri}
                              className={ri % 2 === 1 ? "bg-[#FAF9F6]" : "bg-white"}
                            >
                              {block.headers.map((_, ci) => (
                                <td key={ci} className="border border-[#E5E3DC] p-1.5">
                                  <input
                                    value={r[ci] ?? ""}
                                    readOnly={readingPreview}
                                    onChange={(e) => {
                                      const nr = block.rows.map((row, rj) => {
                                        if (rj !== ri) return row;
                                        const copy = [...row];
                                        while (copy.length < block.headers.length) copy.push("");
                                        copy[ci] = e.target.value;
                                        return copy;
                                      });
                                      updateBlock(idx, { ...block, rows: nr });
                                    }}
                                    className="w-full outline-none bg-transparent"
                                  />
                                </td>
                              ))}
                              {!readingPreview && (
                                <td className="border border-[#E5E3DC] text-center">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      updateBlock(idx, {
                                        ...block,
                                        rows: block.rows.filter((_, rj) => rj !== ri),
                                      })
                                    }
                                    className="text-red-400 hover:text-red-600 text-xs px-1 cursor-pointer"
                                    title="删除此行"
                                  >
                                    ×
                                  </button>
                                </td>
                              )}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                      {!readingPreview && (
                        <div className="flex items-center gap-3 text-[11px] text-[#6B6A65]">
                          <button
                            type="button"
                            onClick={() =>
                              updateBlock(idx, {
                                ...block,
                                rows: [...block.rows, block.headers.map(() => "")],
                              })
                            }
                            className="hover:text-[#1F1E1D] cursor-pointer"
                          >
                            + 新增行
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              updateBlock(idx, {
                                ...block,
                                headers: [
                                  ...block.headers,
                                  `列 ${block.headers.length + 1}`,
                                ],
                                rows: block.rows.map((r) => [...r, ""]),
                              })
                            }
                            className="hover:text-[#1F1E1D] cursor-pointer"
                          >
                            + 新增列
                          </button>
                        </div>
                      )}
                    </div>
                  )}

                  {/* DIVIDER */}
                  {block.type === "divider" && <hr className="border-[#D8D5CC] my-3" />}

                  {/* Per-block Inline AI Copilot Popover */}
                  {copilotBlockIdx === idx && onAskAssistant && (
                    <div className="mt-2 p-2.5 rounded-lg bg-[#FDF8F5] border border-[#D97757]/40 space-y-2 text-xs">
                      <div className="flex flex-wrap items-center gap-1">
                        <span className="font-medium text-[#C85A34]">
                          修改区块 #{idx}：
                        </span>
                        {["润色更专业", "扩写细节", "精简50%", "转为对比表格"].map((q) => (
                          <button
                            key={q}
                            type="button"
                            onClick={() => sendDocCopilot(q, idx)}
                            className="px-2 py-0.5 rounded-full bg-white border border-[#E5E3DC] hover:border-[#D97757] text-[11px] cursor-pointer"
                          >
                            {q}
                          </button>
                        ))}
                      </div>
                      <div className="flex items-center gap-1.5">
                        <input
                          autoFocus
                          value={copilotPrompt}
                          onChange={(e) => setCopilotPrompt(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" && copilotPrompt.trim()) {
                              e.preventDefault();
                              sendDocCopilot(copilotPrompt, idx);
                            } else if (e.key === "Escape") {
                              setCopilotBlockIdx(null);
                            }
                          }}
                          placeholder="描述希望 Agent 如何修改此区块..."
                          className="flex-1 px-2 py-1 rounded bg-white border border-[#E5E3DC] outline-none focus:border-[#D97757]"
                        />
                        <button
                          type="button"
                          onClick={() => sendDocCopilot(copilotPrompt, idx)}
                          disabled={!copilotPrompt.trim()}
                          className="px-2.5 py-1 rounded bg-[#D97757] text-white font-medium disabled:opacity-40 cursor-pointer"
                        >
                          发送
                        </button>
                        <button
                          type="button"
                          onClick={() => setCopilotBlockIdx(null)}
                          className="px-1.5 py-1 text-[#6B6A65] cursor-pointer"
                        >
                          取消
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}

            {docxData.footer && readingPreview && (
              <div className="text-center text-[11px] text-[#8C8B85] border-t border-[#ECEAE3] pt-2 mt-6">
                {docxData.footer}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
});
