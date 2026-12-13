import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BarChart3,
  Sparkles,
  Table2,
  X,
} from "lucide-react";
import {
  BooleanNumber,
  createUniver,
  defaultTheme,
  HorizontalAlign,
  LocaleType,
  mergeLocales,
  type ICellData,
  type IStyleData,
  type IWorkbookData,
  type IWorksheetData,
} from "@univerjs/presets";
import { UniverSheetsCorePreset } from "@univerjs/preset-sheets-core";
import UniverPresetSheetsCoreZhCN from "@univerjs/preset-sheets-core/locales/zh-CN";
import { UniverSheetsSortPreset } from "@univerjs/preset-sheets-sort";
import UniverPresetSheetsSortZhCN from "@univerjs/preset-sheets-sort/locales/zh-CN";
import { UniverSheetsFilterPreset } from "@univerjs/preset-sheets-filter";
import UniverPresetSheetsFilterZhCN from "@univerjs/preset-sheets-filter/locales/zh-CN";

import "@univerjs/preset-sheets-core/lib/index.css";
import "@univerjs/preset-sheets-sort/lib/index.css";
import "@univerjs/preset-sheets-filter/lib/index.css";

import {
  cellKey,
  colLetter,
  evalSheetFormula,
  resolveEffectiveCellStyle,
  type SheetCellStyle,
  type SheetChartSpec,
  type SheetModel,
  type WorkbookModel,
} from "../utils/officeFormula";
import { ExcelStudioPane } from "./ExcelStudioPane";

const NUM_FMT_TO_PATTERN: Record<NonNullable<SheetCellStyle["num_fmt"]>, string> = {
  general: "General",
  number: "#,##0.00",
  integer: "#,##0",
  currency_cny: "¥#,##0.00",
  currency_usd: "$#,##0.00",
  percent: "0.0%",
  date: "yyyy-mm-dd",
};

function patternToNumFmt(pattern?: string): SheetCellStyle["num_fmt"] | undefined {
  if (!pattern || pattern === "General") return undefined;
  if (pattern.includes("¥") || pattern.includes("￥")) return "currency_cny";
  if (pattern.includes("$")) return "currency_usd";
  if (pattern.includes("%")) return "percent";
  if (pattern.toLowerCase().includes("yyyy")) return "date";
  if (pattern.includes("0.00")) return "number";
  if (pattern.includes("#,##0")) return "integer";
  return undefined;
}

function alignToUniver(align?: string): HorizontalAlign | undefined {
  if (align === "left") return HorizontalAlign.LEFT;
  if (align === "center") return HorizontalAlign.CENTER;
  if (align === "right") return HorizontalAlign.RIGHT;
  return undefined;
}

function univerToAlign(ht?: HorizontalAlign | null | void): SheetCellStyle["align"] | undefined {
  if (ht === HorizontalAlign.LEFT) return "left";
  if (ht === HorizontalAlign.CENTER) return "center";
  if (ht === HorizontalAlign.RIGHT) return "right";
  return undefined;
}

function workbookModelToUniverData(wb: WorkbookModel): Partial<IWorkbookData> {
  const sheetsInput =
    wb.sheets.length > 0
      ? wb.sheets
      : [{ name: "工作表1", rows: [["项目", "数值"], ["示例", "100"]] }];

  const sheetOrder: string[] = [];
  const sheets: Record<string, Partial<IWorksheetData>> = {};

  sheetsInput.forEach((sheet, sIdx) => {
    const id = `sheet-${sIdx + 1}`;
    sheetOrder.push(id);

    const cellData: Record<number, Record<number, ICellData>> = {};
    let maxCol = 10;

    sheet.rows.forEach((row, ri) => {
      maxCol = Math.max(maxCol, row.length + 2);
      const rowMap: Record<number, ICellData> = {};
      row.forEach((rawVal, ci) => {
        const effStyle = resolveEffectiveCellStyle(sheet, ri, ci);
        const styleObj: IStyleData = {};
        let hasStyle = false;

        if (ri === 0) {
          styleObj.bl = BooleanNumber.TRUE;
          styleObj.bg = { rgb: "#F4F2EC" };
          hasStyle = true;
        }
        if (effStyle) {
          if (effStyle.bold !== undefined) {
            styleObj.bl = effStyle.bold ? BooleanNumber.TRUE : BooleanNumber.FALSE;
            hasStyle = true;
          }
          if (effStyle.italic !== undefined) {
            styleObj.it = effStyle.italic ? BooleanNumber.TRUE : BooleanNumber.FALSE;
            hasStyle = true;
          }
          const ht = alignToUniver(effStyle.align);
          if (ht !== undefined) {
            styleObj.ht = ht;
            hasStyle = true;
          }
          if (effStyle.bg) {
            styleObj.bg = { rgb: effStyle.bg };
            hasStyle = true;
          }
          if (effStyle.fg) {
            styleObj.cl = { rgb: effStyle.fg };
            hasStyle = true;
          }
          if (effStyle.num_fmt && effStyle.num_fmt !== "general") {
            styleObj.n = { pattern: NUM_FMT_TO_PATTERN[effStyle.num_fmt] };
            hasStyle = true;
          }
        }

        const cell: ICellData = {};
        if (rawVal.startsWith("=") && rawVal.trim().length > 1) {
          cell.f = rawVal;
        } else if (rawVal.trim() !== "") {
          const num = Number(rawVal.trim());
          if (Number.isFinite(num) && !rawVal.trim().startsWith("0") || rawVal.trim() === "0" || rawVal.trim().startsWith("0.")) {
            if (Number.isFinite(num) && rawVal.trim() !== "") {
              cell.v = num;
            } else {
              cell.v = rawVal;
            }
          } else {
            cell.v = rawVal;
          }
        } else {
          cell.v = "";
        }
        if (hasStyle) {
          cell.s = styleObj;
        }
        if (cell.f !== undefined || cell.v !== "" || hasStyle) {
          rowMap[ci] = cell;
        }
      });
      if (Object.keys(rowMap).length > 0) {
        cellData[ri] = rowMap;
      }
    });

    const columnData: Record<number, { w?: number }> = {};
    if (sheet.col_widths && sheet.col_widths.length > 0) {
      sheet.col_widths.forEach((w, ci) => {
        if (w > 0) columnData[ci] = { w: Math.round(w * 8) };
      });
    } else {
      for (let c = 0; c < Math.min(maxCol, 20); c++) {
        columnData[c] = { w: 120 };
      }
    }

    sheets[id] = {
      id,
      name: sheet.name || `工作表${sIdx + 1}`,
      rowCount: Math.max(60, sheet.rows.length + 25),
      columnCount: Math.max(20, maxCol + 6),
      cellData,
      columnData,
      freeze: {
        xSplit: 0,
        ySplit: sheet.freeze_header === false ? 0 : 1,
        startRow: sheet.freeze_header === false ? 0 : 1,
        startColumn: 0,
      },
    };
  });

  return {
    id: "orrery-workbook",
    name: wb.title || "Excel 工作簿",
    appVersion: "3.0.0-alpha",
    locale: LocaleType.ZH_CN,
    sheetOrder,
    sheets,
    styles: {},
  };
}

function univerSnapshotToWorkbookModel(
  snapshot: IWorkbookData,
  prev: WorkbookModel
): WorkbookModel {
  const globalStyles = snapshot.styles ?? {};
  const orderedIds =
    snapshot.sheetOrder && snapshot.sheetOrder.length > 0
      ? snapshot.sheetOrder
      : Object.keys(snapshot.sheets ?? {});

  const sheets: SheetModel[] = orderedIds
    .map((sid, idx) => {
      const ws = snapshot.sheets?.[sid];
      if (!ws) return null;
      const cellData = ws.cellData ?? {};
      let maxRow = 0;
      let maxCol = 0;

      for (const rKey of Object.keys(cellData)) {
        const r = Number(rKey);
        const rowObj = cellData[r];
        if (!rowObj) continue;
        for (const cKey of Object.keys(rowObj)) {
          const c = Number(cKey);
          const cell = rowObj[c];
          if (!cell) continue;
          const hasContent =
            (cell.f !== undefined && cell.f !== null && String(cell.f).trim() !== "") ||
            (cell.v !== undefined && cell.v !== null && String(cell.v).trim() !== "");
          if (hasContent) {
            maxRow = Math.max(maxRow, r);
            maxCol = Math.max(maxCol, c);
          }
        }
      }

      const rows: string[][] = [];
      const styles: Record<string, SheetCellStyle> = {};
      const rowCount = Math.min(maxRow + 1, 500);
      const colCount = Math.max(1, Math.min(maxCol + 1, 50));

      for (let r = 0; r < rowCount; r++) {
        const rowArr: string[] = [];
        const rowObj = cellData[r];
        for (let c = 0; c < colCount; c++) {
          const cell = rowObj?.[c];
          if (cell?.f && String(cell.f).trim().length > 0) {
            const fStr = String(cell.f).trim();
            rowArr.push(fStr.startsWith("=") ? fStr : `=${fStr}`);
          } else if (cell?.v !== undefined && cell?.v !== null) {
            rowArr.push(String(cell.v));
          } else {
            rowArr.push("");
          }

          const rawStyle =
            typeof cell?.s === "string" ? globalStyles[cell.s] : cell?.s;
          if (rawStyle) {
            const st: SheetCellStyle = {};
            if (rawStyle.bl === BooleanNumber.TRUE) st.bold = true;
            if (rawStyle.it === BooleanNumber.TRUE) st.italic = true;
            const align = univerToAlign(rawStyle.ht);
            if (align) st.align = align;
            if (rawStyle.bg?.rgb && !(r === 0 && rawStyle.bg.rgb.toUpperCase() === "#F4F2EC")) {
              st.bg = rawStyle.bg.rgb;
            }
            if (rawStyle.cl?.rgb) st.fg = rawStyle.cl.rgb;
            const nf = patternToNumFmt(rawStyle.n?.pattern);
            if (nf) st.num_fmt = nf;
            if (Object.keys(st).length > 0) {
              styles[cellKey(r, c)] = st;
            }
          }
        }
        rows.push(rowArr);
      }

      const prevSheet =
        prev.sheets.find((ps) => ps.name === ws.name) ?? prev.sheets[idx];
      return {
        name: ws.name || `工作表${idx + 1}`,
        rows: rows.length > 0 ? rows : [[""]],
        ...(Object.keys(styles).length > 0 ? { styles } : {}),
        freeze_header: (ws.freeze?.ySplit ?? 0) > 0,
        ...(prevSheet?.chart ? { chart: prevSheet.chart } : {}),
      } as SheetModel;
    })
    .filter((s): s is SheetModel => s !== null);

  return {
    title: snapshot.name || prev.title || "Excel 工作簿",
    sheets: sheets.length > 0 ? sheets : prev.sheets,
  };
}

interface Props {
  xlsxData: WorkbookModel;
  onChangeXlsx: (w: WorkbookModel) => void;
  onAskAssistant?: (prompt: string) => void;
  xlsxVersion?: number;
}

export const UniverExcelStudio = memo(function UniverExcelStudio({
  xlsxData,
  onChangeXlsx,
  onAskAssistant,
  xlsxVersion,
}: Props) {
  const [engineMode, setEngineMode] = useState<"univer" | "lite">("univer");
  const [copilotOpen, setCopilotOpen] = useState(false);
  const [copilotPrompt, setCopilotPrompt] = useState("");
  const [showChart, setShowChart] = useState(false);
  const [activeSelection, setActiveSelection] = useState<{
    sheetName: string;
    rangeA1: string;
  }>({
    sheetName: xlsxData.sheets[0]?.name || "工作表1",
    rangeA1: "A1",
  });
  const [agentFlash, setAgentFlash] = useState(false);
  const [initError, setInitError] = useState<string | null>(null);

  const hostRef = useRef<HTMLDivElement>(null);
  const univerApiRef = useRef<ReturnType<typeof createUniver>["univerAPI"] | null>(null);
  const xlsxDataRef = useRef(xlsxData);
  xlsxDataRef.current = xlsxData;
  const onChangeRef = useRef(onChangeXlsx);
  onChangeRef.current = onChangeXlsx;

  // Signature of the last snapshot pushed FROM Univer -> React so we never loop
  const lastEmittedSigRef = useRef<string>("");
  const lastAgentVersionRef = useRef<number | undefined>(xlsxVersion);
  const syncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const suppressEventsRef = useRef(false);

  const flushUniverToReact = useCallback(() => {
    const api = univerApiRef.current;
    if (!api) return;
    try {
      const wb = api.getActiveWorkbook();
      if (!wb) return;
      const snap = wb.save();
      const converted = univerSnapshotToWorkbookModel(snap, xlsxDataRef.current);
      const sig = JSON.stringify(converted);
      if (sig !== lastEmittedSigRef.current) {
        lastEmittedSigRef.current = sig;
        onChangeRef.current(converted);
      }
    } catch {
      // ignore transient dispose states
    }
  }, []);

  // Mount Univer Sheets Core + Sort + Filter once in native engine mode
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
          [LocaleType.ZH_CN]: mergeLocales(
            UniverPresetSheetsCoreZhCN,
            UniverPresetSheetsSortZhCN,
            UniverPresetSheetsFilterZhCN
          ),
        },
        theme: defaultTheme,
        presets: [
          UniverSheetsCorePreset({ container }),
          UniverSheetsSortPreset(),
          UniverSheetsFilterPreset(),
        ],
      });
      univerInst = univer;
      univerApiRef.current = univerAPI;

      suppressEventsRef.current = true;
      const initialData = workbookModelToUniverData(xlsxDataRef.current);
      univerAPI.createWorkbook(initialData);
      try {
        const initWb = univerAPI.getActiveWorkbook();
        if (initWb) {
          lastEmittedSigRef.current = JSON.stringify(
            univerSnapshotToWorkbookModel(initWb.save(), xlsxDataRef.current)
          );
        } else {
          lastEmittedSigRef.current = JSON.stringify(xlsxDataRef.current);
        }
      } catch {
        lastEmittedSigRef.current = JSON.stringify(xlsxDataRef.current);
      }
      setTimeout(() => {
        suppressEventsRef.current = false;
      }, 650);

      cmdDisposable = univerAPI.addEvent(
        univerAPI.Event.CommandExecuted,
        (cmd: { id?: string }) => {
          if (disposed || suppressEventsRef.current) return;
          const id = (cmd?.id ?? "").toLowerCase();
          // Update active range indicator on selection changes
          try {
            const activeWb = univerAPI.getActiveWorkbook();
            const activeWs = activeWb?.getActiveSheet();
            if (activeWs) {
              const sel = activeWs.getSelection()?.getActiveRange();
              const rangeA1 = sel?.getA1Notation?.() || "A1";
              const sheetName = activeWs.getSheetName?.() || "工作表1";
              setActiveSelection((prev) =>
                prev.sheetName === sheetName && prev.rangeA1 === rangeA1
                  ? prev
                  : { sheetName, rangeA1 }
              );
            }
          } catch {
            // ignore
          }

          // Only sync back on genuine data/structure/style edit mutations (ignore layout/auto-height/init/viewport commands)
          const isDataEdit =
            id.includes("set-range-values") ||
            id.includes("set-style") ||
            id.includes("insert-row") ||
            id.includes("insert-col") ||
            id.includes("remove-row") ||
            id.includes("remove-col") ||
            id.includes("merge") ||
            id.includes("sort") ||
            id.includes("filter") ||
            id.includes("insert-sheet") ||
            id.includes("remove-sheet") ||
            id.includes("set-worksheet-name") ||
            id.includes("clear") ||
            id.includes("paste") ||
            id.includes("cut") ||
            id.includes("autofill") ||
            id.includes("undo") ||
            id.includes("redo");
          if (!isDataEdit) {
            return;
          }

          if (syncTimerRef.current) clearTimeout(syncTimerRef.current);
          syncTimerRef.current = setTimeout(() => {
            flushUniverToReact();
          }, 350);
        }
      );
    } catch (e) {
      setInitError(`Univer 原生表格引擎初始化失败：${String(e)}`);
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
  }, [engineMode, flushUniverToReact]);

  // Reload Univer workbook when external changes arrive (Agent `office_xlsx_edit`, switching files, opening .xlsx)
  useEffect(() => {
    if (engineMode !== "univer") return;
    const api = univerApiRef.current;
    if (!api) return;
    const incomingSig = JSON.stringify(xlsxData);
    if (incomingSig === lastEmittedSigRef.current) return;

    suppressEventsRef.current = true;
    try {
      const existing = api.getActiveWorkbook();
      if (existing) {
        api.disposeUnit(existing.getId());
      }
      api.createWorkbook(workbookModelToUniverData(xlsxData));
      lastEmittedSigRef.current = incomingSig;
    } catch {
      // ignore
    }
    setTimeout(() => {
      suppressEventsRef.current = false;
    }, 250);

    if (
      xlsxVersion !== undefined &&
      lastAgentVersionRef.current !== undefined &&
      xlsxVersion !== lastAgentVersionRef.current
    ) {
      setAgentFlash(true);
      const t = setTimeout(() => setAgentFlash(false), 3200);
      lastAgentVersionRef.current = xlsxVersion;
      return () => clearTimeout(t);
    }
    lastAgentVersionRef.current = xlsxVersion;
  }, [xlsxData, xlsxVersion, engineMode]);

  const activeSheetForChart = useMemo(
    () =>
      xlsxData.sheets.find((s) => s.name === activeSelection.sheetName) ??
      xlsxData.sheets[0],
    [xlsxData.sheets, activeSelection.sheetName]
  );

  useEffect(() => {
    if (activeSheetForChart?.chart) setShowChart(true);
  }, [activeSheetForChart?.chart]);

  const sendExcelCopilot = (instruction: string) => {
    if (!onAskAssistant || !instruction.trim()) return;
    flushUniverToReact();
    onAskAssistant(
      `请协同修改 Excel 工作簿《${xlsxDataRef.current.title}》的工作表「${activeSelection.sheetName}」，我当前在原生表格中选中的区域是 ${activeSelection.rangeA1}：\n要求：${instruction.trim()}\n请先调用 office_xlsx_read 确认我刚才在表格中的最新编辑，再使用 office_xlsx_edit 进行精准增量更新（保留其他未改动的数据与格式）。`
    );
    setCopilotOpen(false);
    setCopilotPrompt("");
  };

  if (engineMode === "lite" || initError) {
    return (
      <div className="flex-1 flex flex-col overflow-hidden">
        <div className="flex items-center justify-between px-3 py-1 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] text-[11px]">
          <span className="text-[var(--text-muted)]">
            {initError ?? "当前处于轻量网格模式"}
          </span>
          <button
            type="button"
            onClick={() => {
              setInitError(null);
              setEngineMode("univer");
            }}
            className="px-2 py-0.5 rounded bg-[var(--accent-soft)] text-[var(--accent)] font-medium cursor-pointer"
          >
            切回原生 Excel 引擎 (Univer)
          </button>
        </div>
        <ExcelStudioPane
          xlsxData={xlsxData}
          onChangeXlsx={onChangeXlsx}
          onAskAssistant={onAskAssistant}
          xlsxVersion={xlsxVersion}
        />
      </div>
    );
  }

  return (
    <div className="flex-1 flex flex-col overflow-hidden bg-[var(--bg-main)]">
      {/* Whisper-thin utility strip aligned with Orrery aesthetic */}
      <div className="flex items-center justify-between gap-2 px-3 py-1 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] text-[11px] shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-[var(--text-secondary)] truncate font-code">
            {activeSelection.sheetName} · {activeSelection.rangeA1}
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
              flushUniverToReact();
              setShowChart((v) => !v);
            }}
            className={`px-2 py-0.5 rounded-md cursor-pointer flex items-center gap-1 transition-colors ${
              showChart
                ? "bg-[var(--accent)] text-white"
                : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
            title="预览与配置原生图表"
          >
            <BarChart3 className="w-3 h-3" /> 图表
          </button>
          <button
            type="button"
            onClick={() => {
              flushUniverToReact();
              setEngineMode("lite");
            }}
            className="px-2 py-0.5 rounded-md text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer flex items-center gap-1 transition-colors"
            title="切换至轻量网格视图"
          >
            <Table2 className="w-3 h-3" /> 轻量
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

      {/* Excel Copilot Drawer */}
      {copilotOpen && onAskAssistant && (
        <div className="px-3 py-2 border-b border-[var(--border-subtle)] bg-[var(--accent-soft)]/50 space-y-2 text-xs shrink-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-medium text-[var(--accent)] flex items-center gap-1">
              <Sparkles className="w-3.5 h-3.5" /> Excel 协同（{activeSelection.sheetName} ·{" "}
              {activeSelection.rangeA1}）：
            </span>
            {[
              { label: "补全汇总与占比公式", prompt: "请为当前工作表添加合计行与占比公式列，并设置合理的货币/百分比数字格式。" },
              { label: "数据分析与异常洞察", prompt: "请分析当前表数据，识别最大值、最小值与异常波动项，并在新工作表「分析结论」中整理核心洞察。" },
              { label: "清洗规范并降序排列", prompt: "请规范当前表数据格式，统一空值与数值格式，按主数值列降序排列并美化表头。" },
              { label: "自动配置可视化图表", prompt: "请根据当前表核心数据列配置一张合适的图表（bar/line/pie），让图表立即渲染并可导出到 .xlsx。" },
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
              placeholder="输入对当前选区或整表的协同修改要求（如：在 E 列用 IF 标记是否达标、新增汇总表）..."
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

      {/* Optional Compact Chart Preview synced with .xlsx native chart */}
      {showChart && activeSheetForChart && (
        <CompactChartBar
          sheet={activeSheetForChart}
          allSheets={xlsxData.sheets}
          sheetIdx={Math.max(0, xlsxData.sheets.indexOf(activeSheetForChart))}
          onUpdateChart={(chart) => {
            const idx = Math.max(0, xlsxData.sheets.indexOf(activeSheetForChart));
            onChangeXlsx({
              ...xlsxData,
              sheets: xlsxData.sheets.map((s, i) => (i === idx ? { ...s, chart } : s)),
            });
          }}
          onClose={() => setShowChart(false)}
        />
      )}

      {/* Native Univer Canvas Host */}
      <div
        ref={hostRef}
        className="orrery-univer-host flex-1 min-h-0 w-full relative overflow-hidden"
      />
    </div>
  );
});

const CHART_PALETTE = ["#D97757", "#2563EB", "#059669", "#7C3AED", "#D97706"];

function CompactChartBar({
  sheet,
  allSheets,
  sheetIdx,
  onUpdateChart,
  onClose,
}: {
  sheet: SheetModel;
  allSheets: SheetModel[];
  sheetIdx: number;
  onUpdateChart: (c: SheetChartSpec) => void;
  onClose: () => void;
}) {
  const evaluated = useMemo(
    () =>
      sheet.rows.map((r) =>
        r.map((c) => (c.startsWith("=") ? evalSheetFormula(c, allSheets, sheetIdx) : c))
      ),
    [sheet.rows, allSheets, sheetIdx]
  );

  const spec: SheetChartSpec = useMemo(() => {
    if (sheet.chart) return sheet.chart;
    const cols = Math.max(2, ...(sheet.rows.map((r) => r.length)));
    const numCols: number[] = [];
    for (let c = 1; c < cols; c++) {
      for (let r = 1; r < evaluated.length; r++) {
        const cleaned = (evaluated[r]?.[c] ?? "").replace(/[,¥$%]/g, "").trim();
        if (cleaned && Number.isFinite(Number(cleaned))) {
          numCols.push(c);
          break;
        }
      }
    }
    return {
      kind: "bar",
      title: `${sheet.name} 数据图表`,
      label_col: 0,
      value_cols: numCols.length > 0 ? numCols.slice(0, 3) : [1],
    };
  }, [sheet, evaluated]);

  const items = useMemo(() => {
    const out: { label: string; values: number[] }[] = [];
    for (let r = spec.start_row ?? 1; r < evaluated.length; r++) {
      const label = (evaluated[r]?.[spec.label_col] ?? `行${r + 1}`).trim();
      const values = spec.value_cols.map((vc) => {
        const n = Number((evaluated[r]?.[vc] ?? "").replace(/[,¥$%]/g, "").trim());
        return Number.isFinite(n) ? n : 0;
      });
      if (values.some((v) => v !== 0)) out.push({ label, values });
    }
    return out;
  }, [evaluated, spec]);

  const maxVal = Math.max(1, ...items.flatMap((it) => it.values.map(Math.abs)));
  const W = 540;
  const H = 136;
  const padL = 42;
  const padB = 24;
  const plotW = W - padL - 12;
  const plotH = H - 14 - padB;
  const groupW = items.length > 0 ? plotW / items.length : plotW;

  return (
    <div className="px-4 py-2 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-xs shrink-0">
      <div className="flex items-center justify-between mb-1.5">
        <div className="flex items-center gap-2">
          <span className="font-semibold">📊 {spec.title}</span>
          {(["bar", "line", "pie"] as const).map((k) => (
            <button
              key={k}
              type="button"
              onClick={() => onUpdateChart({ ...spec, kind: k })}
              className={`px-2 py-0.5 rounded text-[11px] cursor-pointer ${
                spec.kind === k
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
          onClick={onClose}
          className="text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
      {items.length === 0 ? (
        <div className="text-[11px] text-[var(--text-muted)] py-3 text-center">
          暂无可绘制的数值列
        </div>
      ) : (
        <div className="flex items-center gap-4 overflow-x-auto">
          <svg viewBox={`0 0 ${W} ${H}`} className="w-full max-w-[540px] h-32 shrink-0">
            {items.map((it, gi) => {
              const barW = Math.min(24, (groupW * 0.7) / Math.max(1, spec.value_cols.length));
              const sx = padL + gi * groupW + (groupW - barW * spec.value_cols.length) / 2;
              return (
                <g key={gi}>
                  {it.values.map((v, si) => {
                    const h = (Math.max(0, v) / maxVal) * plotH;
                    return (
                      <rect
                        key={si}
                        x={sx + si * barW}
                        y={14 + plotH - h}
                        width={Math.max(4, barW - 2)}
                        height={h}
                        rx={2}
                        fill={CHART_PALETTE[si % CHART_PALETTE.length]}
                      />
                    );
                  })}
                  <text
                    x={padL + gi * groupW + groupW / 2}
                    y={H - 6}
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
          </svg>
          <div className="space-y-1 text-[11px] shrink-0">
            {spec.value_cols.map((vc, si) => (
              <div key={vc} className="flex items-center gap-1.5">
                <span
                  className="w-2.5 h-2.5 rounded-xs"
                  style={{ backgroundColor: CHART_PALETTE[si % CHART_PALETTE.length] }}
                />
                <span>{sheet.rows[0]?.[vc] || `列 ${colLetter(vc)}`}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
