import { memo, useEffect, useMemo, useRef, useState } from "react";
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  ArrowDownAZ,
  ArrowUpZA,
  BarChart3,
  Bold,
  Copy,
  Italic,
  Lock,
  Plus,
  Redo2,
  Search,
  Sparkles,
  Trash2,
  Undo2,
  X,
} from "lucide-react";
import {
  cellKey,
  colLetter,
  computeSelectionStats,
  evalSheetFormula,
  formatCellDisplayValue,
  formatRangeLabel,
  parseTsvClipboard,
  resolveEffectiveCellStyle,
  serializeRangeTsv,
  type SheetCellStyle,
  type SheetChartSpec,
  type SheetModel,
  type WorkbookModel,
} from "../utils/officeFormula";

const BG_SWATCHES = [
  { label: "无填充", value: "" },
  { label: "暖米", value: "#FEF3C7" },
  { label: "翠绿", value: "#DCFCE7" },
  { label: "天蓝", value: "#DBEAFE" },
  { label: "浅红", value: "#FEE2E2" },
  { label: "浅紫", value: "#F3E8FF" },
  { label: "柔灰", value: "#F3F4F6" },
];

const CHART_COLORS = ["#D97757", "#2563EB", "#059669", "#7C3AED", "#D97706", "#0891B2"];

interface Props {
  xlsxData: WorkbookModel;
  onChangeXlsx: (w: WorkbookModel) => void;
  onAskAssistant?: (prompt: string) => void;
  xlsxVersion?: number;
}

export const ExcelStudioPane = memo(function ExcelStudioPane({
  xlsxData,
  onChangeXlsx,
  onAskAssistant,
  xlsxVersion,
}: Props) {
  const [activeSheetIdx, setActiveSheetIdx] = useState(0);
  const [selStart, setSelStart] = useState<{ r: number; c: number }>({ r: 1, c: 1 });
  const [selEnd, setSelEnd] = useState<{ r: number; c: number }>({ r: 1, c: 1 });
  const [dragging, setDragging] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [showChart, setShowChart] = useState(false);
  const [copilotOpen, setCopilotOpen] = useState(false);
  const [copilotPrompt, setCopilotPrompt] = useState("");
  const [renamingSheetIdx, setRenamingSheetIdx] = useState<number | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [undoStack, setUndoStack] = useState<WorkbookModel[]>([]);
  const [redoStack, setRedoStack] = useState<WorkbookModel[]>([]);
  const [recentlyUpdatedCells, setRecentlyUpdatedCells] = useState<Set<string>>(
    new Set()
  );

  const prevCellsRef = useRef<Map<string, string>>(new Map());
  const lastVersionRef = useRef<number | undefined>(xlsxVersion);

  const safeSheetIdx = Math.min(activeSheetIdx, Math.max(0, xlsxData.sheets.length - 1));
  const activeSheet: SheetModel = xlsxData.sheets[safeSheetIdx] ?? {
    name: "工作表1",
    rows: [[""]],
  };

  // Auto-open chart drawer when sheet has a chart spec from Agent
  useEffect(() => {
    if (activeSheet.chart) {
      setShowChart(true);
    }
  }, [activeSheet.chart]);

  // Stop drag selection on global mouseup
  useEffect(() => {
    if (!dragging) return;
    const onUp = () => setDragging(false);
    window.addEventListener("mouseup", onUp);
    return () => window.removeEventListener("mouseup", onUp);
  }, [dragging]);

  // Highlight cells changed by Agent updates
  useEffect(() => {
    const nextMap = new Map<string, string>();
    activeSheet.rows.forEach((row, ri) =>
      row.forEach((val, ci) => nextMap.set(cellKey(ri, ci), val))
    );
    const versionChanged =
      xlsxVersion !== undefined &&
      lastVersionRef.current !== undefined &&
      xlsxVersion !== lastVersionRef.current;

    if (versionChanged) {
      const changed = new Set<string>();
      for (const [k, v] of nextMap) {
        if (prevCellsRef.current.get(k) !== v) {
          changed.add(k);
        }
      }
      if (changed.size > 0) {
        setRecentlyUpdatedCells(changed);
        const timer = setTimeout(() => setRecentlyUpdatedCells(new Set()), 3600);
        prevCellsRef.current = nextMap;
        lastVersionRef.current = xlsxVersion;
        return () => clearTimeout(timer);
      }
    }
    prevCellsRef.current = nextMap;
    lastVersionRef.current = xlsxVersion;
  }, [activeSheet.rows, xlsxVersion]);

  const evaluatedMatrix = useMemo(
    () =>
      activeSheet.rows.map((row) =>
        row.map((cell) =>
          cell.startsWith("=")
            ? evalSheetFormula(cell, xlsxData.sheets, safeSheetIdx)
            : cell
        )
      ),
    [activeSheet.rows, xlsxData.sheets, safeSheetIdx]
  );

  const colCount = Math.max(6, ...activeSheet.rows.map((r) => r.length));
  const loR = Math.min(selStart.r, selEnd.r);
  const hiR = Math.max(selStart.r, selEnd.r);
  const loC = Math.min(selStart.c, selEnd.c);
  const hiC = Math.max(selStart.c, selEnd.c);
  const rangeLabel = formatRangeLabel(loR, loC, hiR, hiC);

  const selectionStats = useMemo(
    () => computeSelectionStats(evaluatedMatrix, loR, loC, hiR, hiC),
    [evaluatedMatrix, loR, loC, hiR, hiC]
  );

  const commitWorkbook = (next: WorkbookModel, pushUndo = true) => {
    if (pushUndo) {
      setUndoStack((s) => [...s.slice(-24), xlsxData]);
      setRedoStack([]);
    }
    onChangeXlsx(next);
  };

  const updateActiveSheet = (updater: (s: SheetModel) => SheetModel, pushUndo = true) => {
    commitWorkbook(
      {
        ...xlsxData,
        sheets: xlsxData.sheets.map((s, idx) => (idx === safeSheetIdx ? updater(s) : s)),
      },
      pushUndo
    );
  };

  const handleUndo = () => {
    if (undoStack.length === 0) return;
    const prev = undoStack[undoStack.length - 1];
    setUndoStack((s) => s.slice(0, -1));
    setRedoStack((r) => [...r.slice(-24), xlsxData]);
    onChangeXlsx(prev);
  };

  const handleRedo = () => {
    if (redoStack.length === 0) return;
    const next = redoStack[redoStack.length - 1];
    setRedoStack((r) => r.slice(0, -1));
    setUndoStack((s) => [...s.slice(-24), xlsxData]);
    onChangeXlsx(next);
  };

  const updateCell = (ri: number, ci: number, val: string) => {
    updateActiveSheet(
      (s) => {
        const nextRows = s.rows.map((r) => [...r]);
        while (nextRows.length <= ri) nextRows.push([]);
        while (nextRows[ri].length <= ci) nextRows[ri].push("");
        nextRows[ri][ci] = val;
        return { ...s, rows: nextRows };
      },
      false
    );
  };

  const applyStyleToSelection = (patch: Partial<SheetCellStyle>) => {
    updateActiveSheet((s) => {
      const nextStyles = { ...(s.styles ?? {}) };
      for (let r = loR; r <= hiR; r++) {
        for (let c = loC; c <= hiC; c++) {
          const k = cellKey(r, c);
          const merged: SheetCellStyle = { ...(nextStyles[k] ?? {}), ...patch };
          if (patch.bg === "") delete merged.bg;
          if (patch.fg === "") delete merged.fg;
          nextStyles[k] = merged;
        }
      }
      return { ...s, styles: nextStyles };
    });
  };

  const activeCellStyle = resolveEffectiveCellStyle(activeSheet, selStart.r, selStart.c);
  const activeRaw = activeSheet.rows[selStart.r]?.[selStart.c] ?? "";
  const activeComputed = evaluatedMatrix[selStart.r]?.[selStart.c] ?? activeRaw;

  const insertRowAt = (ri: number) => {
    updateActiveSheet((s) => {
      const nextRows = [...s.rows];
      nextRows.splice(ri, 0, Array(colCount).fill(""));
      return { ...s, rows: nextRows };
    });
  };

  const deleteRowAt = (ri: number) => {
    if (activeSheet.rows.length <= 1) return;
    updateActiveSheet((s) => ({
      ...s,
      rows: s.rows.filter((_, idx) => idx !== ri),
    }));
    setSelStart((p) => ({ ...p, r: Math.max(0, Math.min(p.r, activeSheet.rows.length - 2)) }));
    setSelEnd((p) => ({ ...p, r: Math.max(0, Math.min(p.r, activeSheet.rows.length - 2)) }));
  };

  const insertColAt = (ci: number) => {
    updateActiveSheet((s) => ({
      ...s,
      rows: s.rows.map((r, ri) => {
        const copy = [...r];
        while (copy.length < ci) copy.push("");
        copy.splice(ci, 0, ri === 0 ? `列 ${colLetter(ci)}` : "");
        return copy;
      }),
    }));
  };

  const deleteColAt = (ci: number) => {
    if (colCount <= 1) return;
    updateActiveSheet((s) => ({
      ...s,
      rows: s.rows.map((r) => r.filter((_, idx) => idx !== ci)),
    }));
    setSelStart((p) => ({ ...p, c: Math.max(0, p.c - 1) }));
    setSelEnd((p) => ({ ...p, c: Math.max(0, p.c - 1) }));
  };

  const sortBySelectedCol = (ascending: boolean) => {
    const ci = selStart.c;
    updateActiveSheet((s) => {
      if (s.rows.length <= 2) return s;
      const [header, ...body] = s.rows;
      const sorted = [...body].sort((a, b) => {
        const va = (a[ci] ?? "").trim();
        const vb = (b[ci] ?? "").trim();
        const na = Number(va.replace(/[,¥$%]/g, ""));
        const nb = Number(vb.replace(/[,¥$%]/g, ""));
        const cmp =
          va !== "" && vb !== "" && Number.isFinite(na) && Number.isFinite(nb)
            ? na - nb
            : va.localeCompare(vb, "zh-CN");
        return ascending ? cmp : -cmp;
      });
      return { ...s, rows: [header, ...sorted] };
    });
  };

  const handlePasteTsv = (e: React.ClipboardEvent) => {
    const text = e.clipboardData.getData("text/plain");
    if (!text.includes("\t") && !text.includes("\n")) return;
    e.preventDefault();
    const grid = parseTsvClipboard(text);
    if (grid.length === 0) return;
    updateActiveSheet((s) => {
      const nextRows = s.rows.map((r) => [...r]);
      grid.forEach((pRow, dr) => {
        const tr = selStart.r + dr;
        while (nextRows.length <= tr) nextRows.push([]);
        pRow.forEach((val, dc) => {
          const tc = selStart.c + dc;
          while (nextRows[tr].length <= tc) nextRows[tr].push("");
          nextRows[tr][tc] = val;
        });
      });
      return { ...s, rows: nextRows };
    });
  };

  const handleCopyRange = () => {
    const tsv = serializeRangeTsv(evaluatedMatrix, loR, loC, hiR, hiC);
    navigator.clipboard?.writeText(tsv).catch(() => {});
  };

  const moveSelection = (dr: number, dc: number) => {
    const nr = Math.max(0, Math.min(activeSheet.rows.length - 1, selStart.r + dr));
    const nc = Math.max(0, Math.min(colCount - 1, selStart.c + dc));
    setSelStart({ r: nr, c: nc });
    setSelEnd({ r: nr, c: nc });
  };

  // Auto-detect or use configured chart spec
  const effectiveChartSpec: SheetChartSpec | null = useMemo(() => {
    if (activeSheet.chart) return activeSheet.chart;
    if (!showChart) return null;
    const numericCols: number[] = [];
    for (let c = 1; c < colCount; c++) {
      let numHits = 0;
      for (let r = 1; r < activeSheet.rows.length; r++) {
        const v = (evaluatedMatrix[r]?.[c] ?? "").replace(/[,¥$%]/g, "").trim();
        if (v && Number.isFinite(Number(v))) numHits++;
      }
      if (numHits >= 1) numericCols.push(c);
    }
    if (numericCols.length === 0) return null;
    return {
      kind: "bar",
      title: `${activeSheet.name} 数据图表`,
      label_col: 0,
      value_cols: numericCols.slice(0, 3),
    };
  }, [activeSheet, colCount, evaluatedMatrix, showChart]);

  const sendExcelCopilot = (instruction: string) => {
    if (!onAskAssistant || !instruction.trim()) return;
    const sampleRows: string[] = [];
    for (let r = loR; r <= Math.min(hiR, loR + 8); r++) {
      const rowCells: string[] = [];
      for (let c = loC; c <= Math.min(hiC, loC + 8); c++) {
        const raw = activeSheet.rows[r]?.[c] ?? "";
        const val = evaluatedMatrix[r]?.[c] ?? raw;
        rowCells.push(`${cellKey(r, c)}=${raw}${raw.startsWith("=") ? ` (=${val})` : ""}`);
      }
      sampleRows.push(rowCells.join(", "));
    }
    onAskAssistant(
      `请协同修改 Excel 工作簿《${xlsxData.title}》的工作表「${activeSheet.name}」，我当前选中的区域是 ${rangeLabel}（内容：${sampleRows.join(" | ")}）：\n要求：${instruction.trim()}\n请先调用 office_xlsx_read 确认我刚才的最新手动编辑，再使用 office_xlsx_edit 精准增量更新（保留其他未改动的数据）。`
    );
    setCopilotOpen(false);
    setCopilotPrompt("");
  };

  const visibleRowIndices = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return activeSheet.rows.map((_, i) => i);
    return activeSheet.rows
      .map((row, ri) => {
        if (ri === 0) return ri;
        const hit = row.some(
          (cell, ci) =>
            cell.toLowerCase().includes(q) ||
            (evaluatedMatrix[ri]?.[ci] ?? "").toLowerCase().includes(q)
        );
        return hit ? ri : -1;
      })
      .filter((i) => i >= 0);
  }, [activeSheet.rows, evaluatedMatrix, searchQuery]);

  return (
    <div
      className="flex-1 flex flex-col overflow-hidden bg-[var(--bg-main)]"
      onPaste={handlePasteTsv}
    >
      {/* Formatting & Structure Ribbon */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 px-3 py-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] text-[11px]">
        <div className="flex flex-wrap items-center gap-1">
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
            onClick={() => applyStyleToSelection({ bold: !activeCellStyle?.bold })}
            className={`p-1 rounded border cursor-pointer ${
              activeCellStyle?.bold
                ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-elevated)]"
            }`}
            title="加粗"
          >
            <Bold className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => applyStyleToSelection({ italic: !activeCellStyle?.italic })}
            className={`p-1 rounded border cursor-pointer ${
              activeCellStyle?.italic
                ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-elevated)]"
            }`}
            title="斜体"
          >
            <Italic className="w-3.5 h-3.5" />
          </button>

          {(["left", "center", "right"] as const).map((al) => {
            const Icon =
              al === "left" ? AlignLeft : al === "center" ? AlignCenter : AlignRight;
            return (
              <button
                key={al}
                type="button"
                onClick={() => applyStyleToSelection({ align: al })}
                className={`p-1 rounded border cursor-pointer ${
                  activeCellStyle?.align === al
                    ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-elevated)]"
                }`}
                title={`对齐：${al}`}
              >
                <Icon className="w-3.5 h-3.5" />
              </button>
            );
          })}

          <select
            value={activeCellStyle?.num_fmt ?? "general"}
            onChange={(e) =>
              applyStyleToSelection({
                num_fmt: e.target.value as SheetCellStyle["num_fmt"],
              })
            }
            className="px-1.5 py-0.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] outline-none cursor-pointer"
            title="数字格式"
          >
            <option value="general">常规</option>
            <option value="currency_cny">¥ 人民币</option>
            <option value="currency_usd">$ 美元</option>
            <option value="percent">% 百分比</option>
            <option value="number">千分位 0.00</option>
            <option value="integer">整数</option>
          </select>

          <div className="flex items-center gap-0.5 px-1">
            {BG_SWATCHES.map((sw) => (
              <button
                key={sw.label}
                type="button"
                onClick={() => applyStyleToSelection({ bg: sw.value })}
                title={`背景色：${sw.label}`}
                style={{ backgroundColor: sw.value || "transparent" }}
                className="w-3.5 h-3.5 rounded-sm border border-black/20 cursor-pointer hover:scale-110 transition-transform"
              />
            ))}
          </div>

          <span className="h-4 w-px bg-[var(--border-subtle)] mx-0.5" />

          <button
            type="button"
            onClick={() => insertRowAt(selStart.r + 1)}
            className="px-1.5 py-0.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] cursor-pointer"
            title="在当前行下方插入一行"
          >
            + 行
          </button>
          <button
            type="button"
            onClick={() => deleteRowAt(selStart.r)}
            disabled={activeSheet.rows.length <= 1}
            className="px-1.5 py-0.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-red-500/10 hover:text-red-500 disabled:opacity-35 cursor-pointer"
            title="删除当前行"
          >
            - 行
          </button>
          <button
            type="button"
            onClick={() => insertColAt(selStart.c + 1)}
            className="px-1.5 py-0.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] cursor-pointer"
            title="在当前列右侧插入一列"
          >
            + 列
          </button>
          <button
            type="button"
            onClick={() => deleteColAt(selStart.c)}
            disabled={colCount <= 1}
            className="px-1.5 py-0.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-red-500/10 hover:text-red-500 disabled:opacity-35 cursor-pointer"
            title="删除当前列"
          >
            - 列
          </button>
          <button
            type="button"
            onClick={() => sortBySelectedCol(true)}
            className="p-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] cursor-pointer"
            title={`按 ${colLetter(selStart.c)} 列升序排列`}
          >
            <ArrowDownAZ className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => sortBySelectedCol(false)}
            className="p-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] cursor-pointer"
            title={`按 ${colLetter(selStart.c)} 列降序排列`}
          >
            <ArrowUpZA className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() =>
              updateActiveSheet((s) => ({ ...s, freeze_header: !s.freeze_header }))
            }
            className={`px-1.5 py-0.5 rounded border cursor-pointer flex items-center gap-0.5 ${
              activeSheet.freeze_header
                ? "border-[var(--accent)]/40 bg-[var(--accent-soft)] text-[var(--accent)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-elevated)]"
            }`}
            title="冻结/取消冻结首行"
          >
            <Lock className="w-3 h-3" /> 冻结首行
          </button>
          <button
            type="button"
            onClick={() => {
              const next = !showChart;
              setShowChart(next);
              if (next && !activeSheet.chart && effectiveChartSpec) {
                updateActiveSheet((s) => ({ ...s, chart: effectiveChartSpec }));
              }
            }}
            className={`px-1.5 py-0.5 rounded border cursor-pointer flex items-center gap-1 ${
              showChart
                ? "border-[var(--accent)] bg-[var(--accent)] text-white"
                : "border-[var(--border-subtle)] bg-[var(--bg-elevated)]"
            }`}
            title="显示/隐藏数据图表（同步导出到 .xlsx）"
          >
            <BarChart3 className="w-3.5 h-3.5" /> 图表
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          <div className="relative">
            <Search className="w-3 h-3 absolute left-1.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)]" />
            <input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="筛选行..."
              className="pl-5 pr-5 py-0.5 w-28 rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] outline-none focus:border-[var(--accent)]"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                className="absolute right-1 top-1/2 -translate-y-1/2 text-[var(--text-muted)] cursor-pointer"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={handleCopyRange}
            className="p-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] cursor-pointer"
            title="复制选中区域 (TSV，可直接粘贴到 Excel)"
          >
            <Copy className="w-3.5 h-3.5" />
          </button>
          {onAskAssistant && (
            <button
              type="button"
              onClick={() => setCopilotOpen((v) => !v)}
              className="px-2 py-0.5 rounded border border-[var(--accent)]/40 bg-[var(--accent-soft)] text-[var(--accent)] hover:bg-[var(--accent)] hover:text-white font-medium cursor-pointer flex items-center gap-1 transition-colors"
            >
              <Sparkles className="w-3 h-3" /> AI 协同修改
            </button>
          )}
        </div>
      </div>

      {/* Excel Copilot Bar */}
      {copilotOpen && onAskAssistant && (
        <div className="px-3 py-2 border-b border-[var(--border-subtle)] bg-[var(--accent-soft)]/50 space-y-2 text-xs">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-medium text-[var(--accent)] flex items-center gap-1">
              <Sparkles className="w-3.5 h-3.5" /> Excel 协同（{activeSheet.name} · {rangeLabel}）：
            </span>
            {[
              { label: "自动补全汇总公式", prompt: "请为当前工作表添加合计行与占比/同比公式列，并设置合理的货币/百分比数字格式。" },
              { label: "洞察与异常分析", prompt: "请分析当前表数据，识别最大值、最小值与异常波动项，并在新工作表「分析结论」中整理核心洞察。" },
              { label: "数据清洗与规范化", prompt: "请清洗规范当前表的数据格式，统一空值与数值格式，按主数值列降序排列并美化表头。" },
              { label: "生成可视化图表", prompt: "请根据当前表最核心的指标列配置一张最合适的图表（bar/line/pie），让图表立即渲染并可导出到 .xlsx。" },
            ].map((chip) => (
              <button
                key={chip.label}
                type="button"
                onClick={() => sendExcelCopilot(chip.prompt)}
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
                  sendExcelCopilot(copilotPrompt);
                }
              }}
              placeholder="描述对当前选区或工作表的修改要求（如：在 D 列加 IF 判断是否达标、按营收降序）..."
              className="flex-1 px-2.5 py-1 rounded-md bg-[var(--bg-elevated)] border border-[var(--border-subtle)] outline-none focus:border-[var(--accent)] text-xs"
            />
            <button
              type="button"
              onClick={() => sendExcelCopilot(copilotPrompt)}
              disabled={!copilotPrompt.trim()}
              className="px-3 py-1 rounded-md bg-[var(--accent)] text-white font-medium disabled:opacity-40 cursor-pointer"
            >
              发送修改
            </button>
          </div>
        </div>
      )}

      {/* Formula Bar */}
      <div className="flex items-center gap-2 px-3 py-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] text-xs font-code">
        <span className="px-2 py-0.5 rounded bg-[var(--bg-elevated)] border border-[var(--border-subtle)] font-semibold min-w-[54px] text-center">
          {rangeLabel}
        </span>
        <span className="text-[var(--text-muted)] font-semibold">fx</span>
        <input
          value={activeRaw}
          onChange={(e) => updateCell(selStart.r, selStart.c, e.target.value)}
          placeholder={'输入数值或公式：=SUM(B2:D2)、=IF(B2>100,"达标","待提升")、=VLOOKUP(...)、=Sheet2!B2'}
          className="flex-1 px-2 py-0.5 rounded bg-[var(--bg-elevated)] border border-[var(--border-subtle)] outline-none focus:border-[var(--accent)]"
        />
        {activeRaw.startsWith("=") && (
          <span className="text-[var(--accent)] font-semibold shrink-0">
            → {formatCellDisplayValue(activeComputed, activeCellStyle)}
          </span>
        )}
      </div>

      {/* Optional Live Chart Drawer */}
      {showChart && effectiveChartSpec && (
        <div className="px-4 py-3 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)]/60">
          <div className="flex items-center justify-between mb-2 text-xs">
            <div className="flex items-center gap-2">
              <span className="font-semibold text-[var(--text-primary)]">
                📊 {effectiveChartSpec.title}
              </span>
              {(["bar", "line", "pie"] as const).map((k) => (
                <button
                  key={k}
                  type="button"
                  onClick={() =>
                    updateActiveSheet((s) => ({
                      ...s,
                      chart: { ...effectiveChartSpec, kind: k },
                    }))
                  }
                  className={`px-2 py-0.5 rounded text-[11px] cursor-pointer ${
                    effectiveChartSpec.kind === k
                      ? "bg-[var(--accent)] text-white"
                      : "bg-[var(--bg-sidebar)] text-[var(--text-secondary)]"
                  }`}
                >
                  {k === "bar" ? "柱状图" : k === "line" ? "折线图" : "饼图"}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => setShowChart(false)}
              className="text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <SheetSvgChart
            spec={effectiveChartSpec}
            rows={evaluatedMatrix}
            headers={activeSheet.rows[0] ?? []}
          />
        </div>
      )}

      {/* Spreadsheet Grid */}
      <div className="flex-1 overflow-auto select-none">
        <table className="w-full border-collapse text-xs font-code">
          <thead className="sticky top-0 z-10">
            <tr className="bg-[var(--bg-sidebar)] text-[var(--text-secondary)]">
              <th className="w-10 border border-[var(--border-subtle)] py-1.5 sticky left-0 bg-[var(--bg-sidebar)] z-20">
                #
              </th>
              {Array.from({ length: colCount }).map((_, ci) => (
                <th
                  key={ci}
                  onClick={() => {
                    setSelStart({ r: 0, c: ci });
                    setSelEnd({ r: Math.max(0, activeSheet.rows.length - 1), c: ci });
                  }}
                  className={`border border-[var(--border-subtle)] px-2 py-1.5 font-medium min-w-[104px] cursor-pointer ${
                    ci >= loC && ci <= hiC ? "bg-[var(--accent-soft)] text-[var(--accent)]" : ""
                  }`}
                >
                  {colLetter(ci)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {visibleRowIndices.map((ri) => {
              const row = activeSheet.rows[ri] ?? [];
              const isFrozenHeader = ri === 0 && activeSheet.freeze_header;
              return (
                <tr
                  key={ri}
                  className={`${
                    ri === 0 ? "bg-[var(--bg-subtle)]/80 font-semibold" : ""
                  } ${isFrozenHeader ? "sticky top-[29px] z-10 shadow-[0_1px_0_var(--border-subtle)]" : ""}`}
                >
                  <td
                    onClick={() => {
                      setSelStart({ r: ri, c: 0 });
                      setSelEnd({ r: ri, c: colCount - 1 });
                    }}
                    className={`border border-[var(--border-subtle)] text-center text-[var(--text-muted)] bg-[var(--bg-sidebar)] cursor-pointer sticky left-0 ${
                      ri >= loR && ri <= hiR ? "text-[var(--accent)] font-semibold" : ""
                    }`}
                  >
                    {ri + 1}
                  </td>
                  {Array.from({ length: colCount }).map((_, ci) => {
                    const raw = row[ci] ?? "";
                    const key = cellKey(ri, ci);
                    const isPrimary = selStart.r === ri && selStart.c === ci;
                    const inSelection =
                      ri >= loR && ri <= hiR && ci >= loC && ci <= hiC;
                    const style = resolveEffectiveCellStyle(activeSheet, ri, ci);
                    const computed = evaluatedMatrix[ri]?.[ci] ?? raw;
                    const display = isPrimary
                      ? raw
                      : formatCellDisplayValue(computed, style);
                    const isError = !isPrimary && computed.startsWith("#");
                    const justUpdated = recentlyUpdatedCells.has(key);

                    return (
                      <td
                        key={ci}
                        onMouseDown={(e) => {
                          if (e.shiftKey) {
                            setSelEnd({ r: ri, c: ci });
                          } else {
                            setSelStart({ r: ri, c: ci });
                            setSelEnd({ r: ri, c: ci });
                            setDragging(true);
                          }
                        }}
                        onMouseEnter={() => {
                          if (dragging) setSelEnd({ r: ri, c: ci });
                        }}
                        style={{
                          backgroundColor: justUpdated
                            ? "rgba(16, 185, 129, 0.16)"
                            : style?.bg || undefined,
                        }}
                        className={`border border-[var(--border-subtle)] p-0 transition-colors ${
                          isPrimary
                            ? "ring-2 ring-inset ring-[var(--accent)]"
                            : inSelection
                            ? "bg-[var(--accent)]/10"
                            : ""
                        }`}
                      >
                        <input
                          value={display}
                          onFocus={() => {
                            setSelStart({ r: ri, c: ci });
                            setSelEnd({ r: ri, c: ci });
                          }}
                          onChange={(e) => updateCell(ri, ci, e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              moveSelection(e.shiftKey ? -1 : 1, 0);
                            } else if (e.key === "Tab") {
                              e.preventDefault();
                              moveSelection(0, e.shiftKey ? -1 : 1);
                            } else if (e.key === "ArrowDown" && !e.altKey) {
                              e.preventDefault();
                              moveSelection(1, 0);
                            } else if (e.key === "ArrowUp" && !e.altKey) {
                              e.preventDefault();
                              moveSelection(-1, 0);
                            }
                          }}
                          style={{
                            textAlign: style?.align ?? (ri > 0 && !Number.isNaN(Number(computed)) && computed.trim() !== "" ? "right" : "left"),
                            fontWeight: style?.bold ? 700 : undefined,
                            fontStyle: style?.italic ? "italic" : undefined,
                            color: isError ? "#DC2626" : style?.fg || undefined,
                          }}
                          className={`w-full px-2 py-1.5 bg-transparent outline-none ${
                            raw.startsWith("=") && !isPrimary && !isError
                              ? "text-[var(--accent)] font-medium"
                              : ""
                          }`}
                        />
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Bottom Sheet Tabs + Live Range Stats Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 border-t border-[var(--border-subtle)] bg-[var(--bg-sidebar)] text-xs">
        <div className="flex items-center gap-1 overflow-x-auto">
          {xlsxData.sheets.map((s, idx) => (
            <div
              key={idx}
              className={`group flex items-center gap-1 px-2 py-0.5 rounded whitespace-nowrap ${
                idx === safeSheetIdx
                  ? "bg-[var(--bg-elevated)] font-medium border border-[var(--border-subtle)]"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              {renamingSheetIdx === idx ? (
                <input
                  autoFocus
                  value={renameDraft}
                  onChange={(e) => setRenameDraft(e.target.value)}
                  onBlur={() => {
                    const clean = renameDraft.trim();
                    if (clean) {
                      commitWorkbook({
                        ...xlsxData,
                        sheets: xlsxData.sheets.map((sh, i) =>
                          i === idx ? { ...sh, name: clean } : sh
                        ),
                      });
                    }
                    setRenamingSheetIdx(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                    if (e.key === "Escape") setRenamingSheetIdx(null);
                  }}
                  className="w-20 bg-transparent outline-none border-b border-[var(--accent)]"
                />
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setActiveSheetIdx(idx);
                    setSelStart({ r: 0, c: 0 });
                    setSelEnd({ r: 0, c: 0 });
                  }}
                  onDoubleClick={() => {
                    setRenamingSheetIdx(idx);
                    setRenameDraft(s.name);
                  }}
                  className="cursor-pointer"
                  title="双击重命名工作表"
                >
                  {s.name}
                </button>
              )}
              {xlsxData.sheets.length > 1 && idx === safeSheetIdx && (
                <button
                  type="button"
                  onClick={() => {
                    commitWorkbook({
                      ...xlsxData,
                      sheets: xlsxData.sheets.filter((_, i) => i !== idx),
                    });
                    setActiveSheetIdx(Math.max(0, idx - 1));
                  }}
                  className="text-[var(--text-muted)] hover:text-red-500 cursor-pointer"
                  title="删除工作表"
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              )}
            </div>
          ))}
          <button
            type="button"
            onClick={() => {
              commitWorkbook({
                ...xlsxData,
                sheets: [
                  ...xlsxData.sheets,
                  {
                    name: `工作表${xlsxData.sheets.length + 1}`,
                    rows: [
                      ["项目", "Q1", "Q2", "合计"],
                      ["示例项", "100", "150", "=SUM(B2:C2)"],
                    ],
                    freeze_header: true,
                  },
                ],
              });
              setActiveSheetIdx(xlsxData.sheets.length);
              setSelStart({ r: 1, c: 1 });
              setSelEnd({ r: 1, c: 1 });
            }}
            className="px-2 py-0.5 text-[var(--accent)] hover:underline cursor-pointer whitespace-nowrap flex items-center gap-0.5"
          >
            <Plus className="w-3 h-3" /> 新建表
          </button>
        </div>

        <div className="flex items-center gap-3 text-[11px] text-[var(--text-muted)] tabular-nums">
          <span>计数: {selectionStats.count}</span>
          {selectionStats.numericCount > 0 && (
            <>
              <span>求和: {selectionStats.sum.toLocaleString("zh-CN", { maximumFractionDigits: 2 })}</span>
              <span>均值: {selectionStats.avg.toLocaleString("zh-CN", { maximumFractionDigits: 2 })}</span>
              {selectionStats.numericCount > 1 && (
                <span>
                  区间: {selectionStats.min.toLocaleString("zh-CN", { maximumFractionDigits: 2 })} ~{" "}
                  {selectionStats.max.toLocaleString("zh-CN", { maximumFractionDigits: 2 })}
                </span>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
});

function SheetSvgChart({
  spec,
  rows,
  headers,
}: {
  spec: SheetChartSpec;
  rows: string[][];
  headers: string[];
}) {
  const startRow = spec.start_row ?? 1;
  const endRow = Math.min(spec.end_row ?? rows.length - 1, rows.length - 1);
  const items: { label: string; values: number[] }[] = [];
  for (let r = startRow; r <= endRow; r++) {
    const label = (rows[r]?.[spec.label_col] ?? `行${r + 1}`).trim() || `行${r + 1}`;
    const values = spec.value_cols.map((vc) => {
      const cleaned = (rows[r]?.[vc] ?? "").replace(/[,¥$%]/g, "").trim();
      const n = Number(cleaned);
      return Number.isFinite(n) ? n : 0;
    });
    if (values.some((v) => v !== 0)) {
      items.push({ label, values });
    }
  }

  if (items.length === 0) {
    return (
      <div className="text-[11px] text-[var(--text-muted)] py-4 text-center">
        当前选定数据列暂无可绘制的数值
      </div>
    );
  }

  const maxVal = Math.max(1, ...items.flatMap((it) => it.values.map(Math.abs)));
  const W = 560;
  const H = 160;

  if (spec.kind === "pie") {
    const total = items.reduce((acc, it) => acc + Math.max(0, it.values[0] ?? 0), 0) || 1;
    let angle = -Math.PI / 2;
    const cx = 95;
    const cy = 78;
    const radius = 62;
    return (
      <div className="flex items-center gap-4 overflow-x-auto">
        <svg width={190} height={H} className="shrink-0">
          {items.map((it, idx) => {
            const val = Math.max(0, it.values[0] ?? 0);
            const slice = (val / total) * Math.PI * 2;
            const x1 = cx + radius * Math.cos(angle);
            const y1 = cy + radius * Math.sin(angle);
            angle += slice;
            const x2 = cx + radius * Math.cos(angle);
            const y2 = cy + radius * Math.sin(angle);
            const large = slice > Math.PI ? 1 : 0;
            const d = `M ${cx} ${cy} L ${x1} ${y1} A ${radius} ${radius} 0 ${large} 1 ${x2} ${y2} Z`;
            return (
              <path
                key={idx}
                d={d}
                fill={CHART_COLORS[idx % CHART_COLORS.length]}
                stroke="white"
                strokeWidth={1.5}
              />
            );
          })}
        </svg>
        <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-[11px]">
          {items.slice(0, 8).map((it, idx) => {
            const val = Math.max(0, it.values[0] ?? 0);
            const pct = ((val / total) * 100).toFixed(1);
            return (
              <div key={idx} className="flex items-center gap-1.5">
                <span
                  className="w-2.5 h-2.5 rounded-xs shrink-0"
                  style={{ backgroundColor: CHART_COLORS[idx % CHART_COLORS.length] }}
                />
                <span className="truncate max-w-[110px]">{it.label}</span>
                <span className="text-[var(--text-muted)] tabular-nums">{pct}%</span>
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  const padL = 44;
  const padR = 14;
  const padT = 14;
  const padB = 28;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const groupW = plotW / items.length;
  const seriesCount = Math.max(1, spec.value_cols.length);

  return (
    <div className="space-y-1 overflow-x-auto">
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full max-w-[600px] h-40">
        {[0, 0.5, 1].map((t) => {
          const y = padT + plotH * (1 - t);
          return (
            <g key={t}>
              <line
                x1={padL}
                y1={y}
                x2={W - padR}
                y2={y}
                stroke="currentColor"
                strokeOpacity={0.1}
              />
              <text
                x={padL - 6}
                y={y + 3}
                textAnchor="end"
                fontSize={9}
                fill="currentColor"
                opacity={0.55}
              >
                {Math.round(maxVal * t)}
              </text>
            </g>
          );
        })}

        {spec.kind === "bar" &&
          items.map((it, gi) => {
            const barW = Math.min(26, (groupW * 0.72) / seriesCount);
            const startX = padL + gi * groupW + (groupW - barW * seriesCount) / 2;
            return (
              <g key={gi}>
                {it.values.map((val, si) => {
                  const h = (Math.max(0, val) / maxVal) * plotH;
                  return (
                    <rect
                      key={si}
                      x={startX + si * barW}
                      y={padT + plotH - h}
                      width={Math.max(4, barW - 2)}
                      height={h}
                      rx={3}
                      fill={CHART_COLORS[si % CHART_COLORS.length]}
                    />
                  );
                })}
                <text
                  x={padL + gi * groupW + groupW / 2}
                  y={H - 8}
                  textAnchor="middle"
                  fontSize={9.5}
                  fill="currentColor"
                  opacity={0.7}
                >
                  {it.label.slice(0, 8)}
                </text>
              </g>
            );
          })}

        {spec.kind === "line" && (
          <>
            {spec.value_cols.map((_, si) => {
              const pts = items
                .map((it, gi) => {
                  const x = padL + gi * groupW + groupW / 2;
                  const y = padT + plotH - (Math.max(0, it.values[si] ?? 0) / maxVal) * plotH;
                  return `${x},${y}`;
                })
                .join(" ");
              return (
                <g key={si}>
                  <polyline
                    fill="none"
                    stroke={CHART_COLORS[si % CHART_COLORS.length]}
                    strokeWidth={2.2}
                    points={pts}
                  />
                  {items.map((it, gi) => {
                    const x = padL + gi * groupW + groupW / 2;
                    const y = padT + plotH - (Math.max(0, it.values[si] ?? 0) / maxVal) * plotH;
                    return (
                      <circle
                        key={gi}
                        cx={x}
                        cy={y}
                        r={3.2}
                        fill={CHART_COLORS[si % CHART_COLORS.length]}
                      />
                    );
                  })}
                </g>
              );
            })}
            {items.map((it, gi) => (
              <text
                key={gi}
                x={padL + gi * groupW + groupW / 2}
                y={H - 8}
                textAnchor="middle"
                fontSize={9.5}
                fill="currentColor"
                opacity={0.7}
              >
                {it.label.slice(0, 8)}
              </text>
            ))}
          </>
        )}
      </svg>

      <div className="flex flex-wrap items-center gap-3 text-[10.5px] text-[var(--text-secondary)]">
        {spec.value_cols.map((vc, si) => (
          <span key={vc} className="inline-flex items-center gap-1">
            <span
              className="w-2.5 h-2.5 rounded-xs"
              style={{ backgroundColor: CHART_COLORS[si % CHART_COLORS.length] }}
            />
            {headers[vc] || `列 ${colLetter(vc)}`}
          </span>
        ))}
      </div>
    </div>
  );
}
