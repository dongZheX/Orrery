import { memo, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Code2,
  Copy,
  Download,
  Eye,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  Globe,
  Loader2,
  MessageCircle,
  Minimize2,
  Play,
  Plus,
  Presentation,
  Save,
  SlidersHorizontal,
  Sparkles,
  Square,
  StickyNote,
  Table2,
  Trash2,
  Type,
} from "lucide-react";
import { api, isTauriRuntime } from "../api";
import {
  exportOfficeDocumentWithDialog,
  exportPresentationWithDialog,
  saveTextWithDialog,
  type PptExportFormat,
} from "../utils/exportHelper";

export interface DocxModel {
  title: string;
  subtitle?: string | null;
  blocks: Array<
    | { type: "heading"; level: number; text: string }
    | { type: "paragraph"; text: string }
    | { type: "bullet_list"; items: string[] }
    | { type: "table"; headers: string[]; rows: string[][] }
  >;
}

export interface WorkbookModel {
  title: string;
  sheets: { name: string; rows: string[][] }[];
}

export interface SlideItem {
  title: string;
  subtitle?: string | null;
  bullets: string[];
  notes?: string | null;
}

export interface PresentationModel {
  title: string;
  theme_bg: string;
  theme_accent: string;
  slides: SlideItem[];
  svg_slides?: string[] | null;
}

const SLIDE_THEMES = [
  {
    id: "obsidian",
    name: "暗夜星际 Obsidian",
    bg: "#0F1117",
    accent: "#D97757",
    dark: true,
  },
  {
    id: "editorial",
    name: "杂志纯白 Editorial",
    bg: "#FFFFFF",
    accent: "#1A1A18",
    dark: false,
  },
  {
    id: "warm-paper",
    name: "暖纸稿笺 Warm Paper",
    bg: "#FAF9F5",
    accent: "#D97757",
    dark: false,
  },
  {
    id: "midnight",
    name: "科技深蓝 Midnight",
    bg: "#0B1528",
    accent: "#38BDF8",
    dark: true,
  },
  {
    id: "emerald",
    name: "极简翠绿 Emerald",
    bg: "#0D1F1A",
    accent: "#34D399",
    dark: true,
  },
] as const;

interface SlideTemplate {
  id: string;
  name: string;
  desc: string;
  create: (index: number) => SlideItem;
}

const SLIDE_TEMPLATES: SlideTemplate[] = [
  {
    id: "cover",
    name: "封面页",
    desc: "大标题开场与演讲信息",
    create: (index) => ({
      title: index === 1 ? "演示文稿核心主题" : `章节 ${index} · 核心议题`,
      subtitle: "主讲人 · 部门 / 2026",
      bullets: ["一句话概括本页或本场汇报的核心价值"],
      notes: "开场用 30 秒交代背景，引出接下来要讨论的关键问题。",
    }),
  },
  {
    id: "bullets",
    name: "核心要点页",
    desc: "3–5 条结构化论点",
    create: () => ({
      title: "核心洞察与关键要点",
      subtitle: "结构化梳理关键结论",
      bullets: [
        "要点一：清晰界定当前业务瓶颈与核心机会",
        "要点二：提出可验证的架构与产品升级方案",
        "要点三：量化阶段性交付目标与风险预案",
      ],
      notes: "逐条展开论点，配合案例增强说服力。",
    }),
  },
  {
    id: "comparison",
    name: "双栏对比页",
    desc: "现状痛点 vs 目标方案",
    create: () => ({
      title: "方案对比与权衡分析",
      subtitle: "传统工作流 vs 新一代智能工作流",
      bullets: [
        "【传统方案】手动排版与跨工具切换，周期长",
        "【传统方案】缺乏实时质检，易出现文字溢出",
        "【升级方案】AI 增量生成与实时排版 QA",
        "【升级方案】端到端一体化协作，交付提速 5 倍",
      ],
      notes: "左右对比强化升级价值，突出关键指标差异。",
    }),
  },
  {
    id: "metrics",
    name: "数据指标页",
    desc: "关键 KPI 与量化表现",
    create: () => ({
      title: "核心增长与性能指标",
      subtitle: "本季度关键量化成果",
      bullets: [
        "99.95% | 系统可用性 · 稳定可靠运行",
        "3.8x | 团队交付效率 · 较上季度显著提升",
        "< 120ms | 平均交互延迟 · 原生本地引擎",
        "94% | 用户满意度 · 持续正向反馈",
      ],
      notes: "重点解读增长最快的核心指标及其驱动因素。",
    }),
  },
  {
    id: "quote",
    name: "金句引言页",
    desc: "观点聚焦与过渡金句",
    create: () => ({
      title: "“卓越的产品体验，源于对每一个交互细节的克制与打磨。”",
      subtitle: "— 团队设计原则",
      bullets: ["以终为始，围绕真实工作流打造高密度生产力工具"],
      notes: "在章节切换处停顿 3 秒，让听众吸收核心观点。",
    }),
  },
];

function parseColorLuminance(raw: string): number | null {
  const s = raw.trim().toLowerCase();
  if (s === "black") return 0;
  if (s === "white") return 1;
  const hexMatch = s.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (hexMatch) {
    let hex = hexMatch[1];
    if (hex.length === 3) {
      hex = hex
        .split("")
        .map((c) => c + c)
        .join("");
    }
    const r = parseInt(hex.slice(0, 2), 16);
    const g = parseInt(hex.slice(2, 4), 16);
    const b = parseInt(hex.slice(4, 6), 16);
    return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  }
  const rgbMatch = s.match(
    /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})/
  );
  if (rgbMatch) {
    const r = Math.min(255, parseInt(rgbMatch[1], 10));
    const g = Math.min(255, parseInt(rgbMatch[2], 10));
    const b = Math.min(255, parseInt(rgbMatch[3], 10));
    return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  }
  return null;
}

function isDarkColor(color: string): boolean {
  const lum = parseColorLuminance(color);
  return lum !== null ? lum < 0.42 : false;
}

function countDensityUnits(text: string): number {
  const cjk = (text.match(/[\u4e00-\u9fff\u3400-\u4dbf]/g) ?? []).length;
  const nonCjkWords = text
    .replace(/[\u4e00-\u9fff\u3400-\u4dbf]/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean).length;
  return cjk + nonCjkWords;
}

interface SlideQaIssue {
  code: string;
  label: string;
  detail: string;
}

function analyzeSlideLayout(
  slide: SlideItem | undefined,
  svgSlide: string | undefined,
  themeBg: string
): SlideQaIssue[] {
  const issues: SlideQaIssue[] = [];
  const title = (slide?.title ?? "").trim();
  const subtitle = (slide?.subtitle ?? "").trim();
  const bullets = (slide?.bullets ?? [])
    .map((b) => b.trim())
    .filter(Boolean);

  if (svgSlide) {
    const strippedText = svgSlide
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim();

    if (!strippedText && !title && bullets.length === 0) {
      issues.push({
        code: "empty",
        label: "空白页面",
        detail: "当前 SVG 幻灯片缺少可见文字内容，建议补充标题与核心要点。",
      });
    } else {
      const density = countDensityUnits(strippedText);
      if (density > 140) {
        issues.push({
          code: "density",
          label: "文字密度过高",
          detail: `当前页面约含 ${density} 字/词（建议 ≤ 140），阅读负担较重，建议精简为短句。`,
        });
      }
    }

    // Check dark-on-dark contrast on SVG
    const rectFillMatch = svgSlide.match(
      /<rect[^>]*\bfill\s*=\s*["']([^"']+)["']/i
    );
    const bgLum =
      (rectFillMatch ? parseColorLuminance(rectFillMatch[1]) : null) ??
      parseColorLuminance(themeBg);
    if (bgLum !== null && bgLum < 0.3) {
      const textTags = svgSlide.match(/<text\b[^>]*>/gi) ?? [];
      let darkTextHits = 0;
      for (const tag of textTags) {
        const fillMatch = tag.match(/\bfill\s*=\s*["']([^"']+)["']/i);
        if (fillMatch) {
          const textLum = parseColorLuminance(fillMatch[1]);
          if (textLum !== null && textLum < 0.35) {
            darkTextHits += 1;
          }
        }
      }
      if (darkTextHits > 0) {
        issues.push({
          code: "contrast",
          label: "深底深字对比度不足",
          detail: `检测到深色背景上存在 ${darkTextHits} 处低亮度文字（深底深字），建议改用高对比度浅色字。`,
        });
      }
    }

    // Check very long single <text> line overflow risk
    const textContents = Array.from(
      svgSlide.matchAll(/<text\b[^>]*>([\s\S]*?)<\/text>/gi)
    ).map((m) => m[1].replace(/<[^>]+>/g, "").trim());
    const longLines = textContents.filter((t) => countDensityUnits(t) > 52);
    if (longLines.length > 0) {
      issues.push({
        code: "overflow",
        label: "文本溢出风险",
        detail: `SVG 中有 ${longLines.length} 行单行文字过长，可能超出画布边界或发生裁切。`,
      });
    }

    return issues;
  }

  // Structured slide checks
  if (!title && bullets.length === 0) {
    issues.push({
      code: "empty",
      label: "空白页面",
      detail: "当前页面没有标题和要点内容，建议补充主题或删除空白页。",
    });
    return issues;
  }

  if (bullets.length > 6) {
    issues.push({
      code: "too_many_bullets",
      label: "要点条数过多",
      detail: `当前有 ${bullets.length} 条要点（建议 ≤ 6 条），建议拆分为两页或合并提炼。`,
    });
  }

  const combinedText = [title, subtitle, ...bullets].join(" ");
  const density = countDensityUnits(combinedText);
  if (density > 140) {
    issues.push({
      code: "density",
      label: "单页字数偏高",
      detail: `当前页面约 ${density} 字/词（建议 ≤ 140），信息密度过高，建议精简文案。`,
    });
  }

  const titleUnits = countDensityUnits(title);
  const overflowBullets = bullets.filter((b) => countDensityUnits(b) > 55);
  if (titleUnits > 45 || overflowBullets.length > 0) {
    issues.push({
      code: "overflow",
      label: "文本换行溢出风险",
      detail:
        titleUnits > 45
          ? `主标题偏长（约 ${titleUnits} 字/词），建议控制在两行以内。`
          : `有 ${overflowBullets.length} 条要点文字过长，易造成排版拥挤或裁切。`,
    });
  }

  return issues;
}

function colLetter(idx: number): string {
  let s = "";
  let n = idx + 1;
  while (n > 0) {
    const rem = (n - 1) % 26;
    s = String.fromCharCode(65 + rem) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

function colIndex(col: string): number {
  return (
    col
      .toUpperCase()
      .split("")
      .reduce((acc, ch) => acc * 26 + (ch.charCodeAt(0) - 64), 0) - 1
  );
}

function evaluateArithmetic(expr: string): number {
  let pos = 0;
  const len = expr.length;

  const skipWs = () => {
    while (
      pos < len &&
      (expr[pos] === " " ||
        expr[pos] === "\t" ||
        expr[pos] === "\n" ||
        expr[pos] === "\r")
    ) {
      pos++;
    }
  };

  const parseExpression = (): number => {
    let left = parseTerm();
    for (;;) {
      skipWs();
      const ch = expr[pos];
      if (ch === "+" || ch === "-") {
        pos++;
        const right = parseTerm();
        left = ch === "+" ? left + right : left - right;
      } else {
        break;
      }
    }
    return left;
  };

  const parseTerm = (): number => {
    let left = parseUnary();
    for (;;) {
      skipWs();
      const ch = expr[pos];
      if (ch === "*" || ch === "/") {
        pos++;
        const right = parseUnary();
        left = ch === "*" ? left * right : left / right;
      } else {
        break;
      }
    }
    return left;
  };

  const parseUnary = (): number => {
    skipWs();
    const ch = expr[pos];
    if (ch === "+") {
      pos++;
      return parseUnary();
    }
    if (ch === "-") {
      pos++;
      return -parseUnary();
    }
    return parsePrimary();
  };

  const parsePrimary = (): number => {
    skipWs();
    if (pos < len && expr[pos] === "(") {
      pos++;
      const val = parseExpression();
      skipWs();
      if (expr[pos] !== ")") {
        throw new Error("Unclosed parenthesis");
      }
      pos++;
      return val;
    }
    return parseNumber();
  };

  const parseNumber = (): number => {
    skipWs();
    const start = pos;
    let hasDigit = false;
    while (pos < len && expr[pos] >= "0" && expr[pos] <= "9") {
      hasDigit = true;
      pos++;
    }
    if (pos < len && expr[pos] === ".") {
      pos++;
      while (pos < len && expr[pos] >= "0" && expr[pos] <= "9") {
        hasDigit = true;
        pos++;
      }
    }
    if (!hasDigit) {
      throw new Error(`Unexpected token at ${pos}`);
    }
    if (pos < len && (expr[pos] === "e" || expr[pos] === "E")) {
      const expStart = pos;
      pos++;
      if (pos < len && (expr[pos] === "+" || expr[pos] === "-")) {
        pos++;
      }
      let hasExpDigit = false;
      while (pos < len && expr[pos] >= "0" && expr[pos] <= "9") {
        hasExpDigit = true;
        pos++;
      }
      if (!hasExpDigit) {
        pos = expStart;
      }
    }
    const num = Number(expr.slice(start, pos));
    if (Number.isNaN(num)) {
      throw new Error("Invalid number");
    }
    return num;
  };

  const result = parseExpression();
  skipWs();
  if (pos !== len) {
    throw new Error(`Unexpected trailing character at ${pos}`);
  }
  return result;
}

/**
 * 递归 Excel 公式求值引擎，支持 SUM、AVERAGE/AVG、MIN、MAX、COUNT、
 * 区间（B2:D2）、逗号列表（B2,C2,10）、单元格引用（B2）与算术运算（=B2*C2）。
 */
export function evalFormula(
  raw: string,
  rows: string[][],
  depth = 0,
  visited: Set<string> = new Set()
): string {
  if (!raw.startsWith("=")) return raw;
  if (depth > 10) return "#CIRC!";

  const resolveCell = (ci: number, ri: number): string => {
    const key = `${ci}:${ri}`;
    if (visited.has(key)) return "#CIRC!";
    const nextVisited = new Set(visited);
    nextVisited.add(key);
    const cellRaw = rows[ri]?.[ci] ?? "";
    return cellRaw.startsWith("=")
      ? evalFormula(cellRaw, rows, depth + 1, nextVisited)
      : cellRaw;
  };

  try {
    let expr = raw.slice(1).trim();
    let sawCirc = false;

    expr = expr.replace(
      /\b(SUM|AVERAGE|AVG|MIN|MAX|COUNT)\(([^()]+)\)/gi,
      (_, fnRaw: string, argsStr: string) => {
        const nums: number[] = [];
        for (const token of argsStr.split(",").map((t) => t.trim())) {
          if (!token) continue;
          const rangeMatch = token.match(/^([A-Z]+)(\d+):([A-Z]+)(\d+)$/i);
          if (rangeMatch) {
            const c1 = colIndex(rangeMatch[1]);
            const r1 = parseInt(rangeMatch[2], 10) - 1;
            const c2 = colIndex(rangeMatch[3]);
            const r2 = parseInt(rangeMatch[4], 10) - 1;
            for (let r = Math.min(r1, r2); r <= Math.max(r1, r2); r++) {
              for (let c = Math.min(c1, c2); c <= Math.max(c1, c2); c++) {
                const valStr = resolveCell(c, r);
                if (valStr === "#CIRC!") {
                  sawCirc = true;
                  return "0";
                }
                const n = parseFloat(valStr);
                if (!Number.isNaN(n)) nums.push(n);
              }
            }
          } else {
            const cellMatch = token.match(/^([A-Z]+)(\d+)$/i);
            if (cellMatch) {
              const valStr = resolveCell(
                colIndex(cellMatch[1]),
                parseInt(cellMatch[2], 10) - 1
              );
              if (valStr === "#CIRC!") {
                sawCirc = true;
                return "0";
              }
              const n = parseFloat(valStr);
              if (!Number.isNaN(n)) nums.push(n);
            } else {
              const n = parseFloat(token);
              if (!Number.isNaN(n)) nums.push(n);
            }
          }
        }
        const fn = fnRaw.toUpperCase();
        if (fn === "COUNT") return String(nums.length);
        if (nums.length === 0) return "0";
        if (fn === "MIN") return `(${Math.min(...nums)})`;
        if (fn === "MAX") return `(${Math.max(...nums)})`;
        const sum = nums.reduce((a, b) => a + b, 0);
        if (fn === "SUM") return `(${sum})`;
        return `(${sum / nums.length})`;
      }
    );

    if (sawCirc) return "#CIRC!";

    expr = expr.replace(/\b([A-Z]+)(\d+)\b/gi, (_, c: string, r: string) => {
      const valStr = resolveCell(colIndex(c), parseInt(r, 10) - 1);
      if (valStr === "#CIRC!") {
        sawCirc = true;
        return "0";
      }
      const n = parseFloat(valStr);
      return Number.isNaN(n) ? "0" : `(${n})`;
    });

    if (sawCirc) return "#CIRC!";

    if (!/^[0-9eE+\-*/().\s]+$/.test(expr)) {
      return "#ERR";
    }
    const result = evaluateArithmetic(expr);
    if (!Number.isFinite(result)) return "#DIV/0!";
    return Number.isInteger(result) ? String(result) : result.toFixed(2);
  } catch {
    return "#ERR";
  }
}

interface Props {
  officeKind: "docx" | "xlsx" | "pptx";
  onChangeKind: (k: "docx" | "xlsx" | "pptx") => void;
  docxData: DocxModel;
  onChangeDocx: (d: DocxModel) => void;
  xlsxData: WorkbookModel;
  onChangeXlsx: (w: WorkbookModel) => void;
  pptxData: PresentationModel;
  onChangePptx: (p: PresentationModel) => void;
  onOpenFile: () => void;
  onSave: () => void;
  onAskAssistant?: (prompt: string) => void;
  pptxVersion?: number;
}

export const OfficeStudio = memo(function OfficeStudio({
  officeKind,
  onChangeKind,
  docxData,
  onChangeDocx,
  xlsxData,
  onChangeXlsx,
  pptxData,
  onChangePptx,
  onOpenFile,
  onSave,
  onAskAssistant,
  pptxVersion,
}: Props) {
  const [activeSheetIdx, setActiveSheetIdx] = useState(0);
  const [selectedCell, setSelectedCell] = useState<{ r: number; c: number }>({
    r: 1,
    c: 1,
  });
  const [activeSlideIdx, setActiveSlideIdx] = useState(0);
  const [presenting, setPresenting] = useState(false);
  const [showSlideRail, setShowSlideRail] = useState(true);
  const [themeMenuOpen, setThemeMenuOpen] = useState(false);
  const [templateMenuOpen, setTemplateMenuOpen] = useState(false);
  const [qaMenuOpen, setQaMenuOpen] = useState(false);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [exportingFormat, setExportingFormat] = useState<PptExportFormat | null>(
    null
  );
  const [exportingOfficeDoc, setExportingOfficeDoc] = useState<
    "docx" | "xlsx" | null
  >(null);
  const [exportFeedback, setExportFeedback] = useState<{
    message: string;
    path?: string;
    isError?: boolean;
  } | null>(null);
  const [askSlideOpen, setAskSlideOpen] = useState(false);
  const [askSlideText, setAskSlideText] = useState("");
  const [showSpeakerNotes, setShowSpeakerNotes] = useState(false);
  const [presenterOverview, setPresenterOverview] = useState(false);
  const [presenterNotes, setPresenterNotes] = useState(false);
  const [svgViewMode, setSvgViewMode] = useState<"visual" | "source">("visual");
  const [deckJustUpdated, setDeckJustUpdated] = useState(false);
  const [recentlyUpdatedSlides, setRecentlyUpdatedSlides] = useState<
    Set<number>
  >(new Set());

  const toolbarRef = useRef<HTMLDivElement>(null);
  const prevSlideSigsRef = useRef<string[]>([]);
  const lastVersionRef = useRef<number | undefined>(pptxVersion);

  const totalSlides = Math.max(
    pptxData.slides.length,
    pptxData.svg_slides?.length ?? 0
  );

  // Close open slide popovers on outside click or Escape
  useEffect(() => {
    if (!themeMenuOpen && !templateMenuOpen && !qaMenuOpen && !exportMenuOpen)
      return;
    const onDown = (e: MouseEvent) => {
      if (
        toolbarRef.current &&
        !toolbarRef.current.contains(e.target as Node)
      ) {
        setThemeMenuOpen(false);
        setTemplateMenuOpen(false);
        setQaMenuOpen(false);
        setExportMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setThemeMenuOpen(false);
        setTemplateMenuOpen(false);
        setQaMenuOpen(false);
        setExportMenuOpen(false);
      }
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [themeMenuOpen, templateMenuOpen, qaMenuOpen, exportMenuOpen]);

  // Highlight newly added/updated slides on incremental AI updates without changing activeSlideIdx
  useEffect(() => {
    const nextSigs: string[] = [];
    for (let i = 0; i < totalSlides; i++) {
      const sl = pptxData.slides[i];
      const svg = pptxData.svg_slides?.[i];
      const svgSig = svg
        ? `${svg.length}:${svg.slice(0, 24)}:${svg.slice(-24)}`
        : "0";
      nextSigs.push(
        `${sl?.title ?? ""}|${sl?.subtitle ?? ""}|${sl?.bullets?.length ?? 0}|${svgSig}`
      );
    }

    const versionChanged =
      pptxVersion !== undefined &&
      lastVersionRef.current !== undefined &&
      pptxVersion !== lastVersionRef.current;

    if (versionChanged) {
      const changed = new Set<number>();
      for (let i = 0; i < nextSigs.length; i++) {
        if (prevSlideSigsRef.current[i] !== nextSigs[i]) {
          changed.add(i);
        }
      }
      setDeckJustUpdated(true);
      if (changed.size > 0) {
        setRecentlyUpdatedSlides(changed);
      }
      const timer = setTimeout(() => {
        setDeckJustUpdated(false);
        setRecentlyUpdatedSlides(new Set());
      }, 3600);
      prevSlideSigsRef.current = nextSigs;
      lastVersionRef.current = pptxVersion;
      return () => clearTimeout(timer);
    }

    prevSlideSigsRef.current = nextSigs;
    lastVersionRef.current = pptxVersion;
  }, [pptxData, pptxVersion, totalSlides]);

  const safeSheetIdx = Math.min(
    activeSheetIdx,
    Math.max(0, xlsxData.sheets.length - 1)
  );
  const activeSheet = xlsxData.sheets[safeSheetIdx] ?? {
    name: "工作表1",
    rows: [[""]],
  };
  const evaluatedSheetMatrix = useMemo(
    () =>
      activeSheet.rows.map((row) =>
        row.map((cell) =>
          cell.startsWith("=") ? evalFormula(cell, activeSheet.rows) : cell
        )
      ),
    [activeSheet.rows]
  );
  const safeSlideIdx = Math.min(
    activeSlideIdx,
    Math.max(0, totalSlides - 1)
  );

  // Reset SVG source view if switching to a slide without SVG
  const currentSvg = pptxData.svg_slides?.[safeSlideIdx];
  useEffect(() => {
    if (!currentSvg && svgViewMode === "source") {
      setSvgViewMode("visual");
    }
  }, [currentSvg, svgViewMode]);

  // Presenter mode keyboard controls: Esc exits, ArrowLeft/Right navigate, N notes, O overview
  useEffect(() => {
    if (!presenting) {
      setPresenterOverview(false);
      setPresenterNotes(false);
      return;
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        if (presenterOverview) {
          setPresenterOverview(false);
        } else {
          setPresenting(false);
        }
      } else if (e.key === "o" || e.key === "O") {
        e.preventDefault();
        setPresenterOverview((v) => !v);
      } else if (e.key === "n" || e.key === "N") {
        e.preventDefault();
        setPresenterNotes((v) => !v);
      } else if (
        e.key === "ArrowRight" ||
        e.key === "ArrowDown" ||
        e.key === "PageDown" ||
        e.key === " "
      ) {
        e.preventDefault();
        setActiveSlideIdx((i) =>
          Math.min(Math.max(0, totalSlides - 1), i + 1)
        );
      } else if (
        e.key === "ArrowLeft" ||
        e.key === "ArrowUp" ||
        e.key === "PageUp"
      ) {
        e.preventDefault();
        setActiveSlideIdx((i) => Math.max(0, i - 1));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [presenting, presenterOverview, totalSlides]);

  const exportCsv = async () => {
    const sheet = xlsxData.sheets[safeSheetIdx];
    if (!sheet) return;
    const csv = sheet.rows
      .map((r, ri) =>
        r
          .map(
            (c, ci) =>
              `"${(evaluatedSheetMatrix[ri]?.[ci] ?? evalFormula(c, sheet.rows)).replace(/"/g, '""')}"`
          )
          .join(",")
      )
      .join("\n");
    try {
      const res = await saveTextWithDialog({
        suggestedName: sheet.name || "工作表",
        extension: "csv",
        filterLabel: "CSV 表格 (.csv)",
        content: csv,
        mime: "text/csv;charset=utf-8",
      });
      if (!res.cancelled) {
        setExportFeedback({
          message: `已导出 ${res.filename}`,
          path: res.path,
        });
      }
    } catch (e) {
      setExportFeedback({
        message: `导出 CSV 失败：${String(e)}`,
        isError: true,
      });
    }
  };

  const handleExportOfficeDoc = async (kind: "docx" | "xlsx") => {
    setExportingOfficeDoc(kind);
    setExportFeedback(null);
    try {
      const title =
        kind === "docx"
          ? docxData.title || "Word文档"
          : xlsxData.title || "Excel工作簿";
      const modelJson =
        kind === "docx" ? JSON.stringify(docxData) : JSON.stringify(xlsxData);
      const res = await exportOfficeDocumentWithDialog({
        title,
        kind,
        modelJson,
      });
      if (!res.cancelled) {
        setExportFeedback({
          message: `已导出 ${res.filename}`,
          path: res.path,
        });
      }
    } catch (e) {
      setExportFeedback({
        message: `导出失败：${String(e)}`,
        isError: true,
      });
    } finally {
      setExportingOfficeDoc(null);
    }
  };

  const handleExportDeck = async (format: PptExportFormat) => {
    setExportMenuOpen(false);
    setExportingFormat(format);
    setExportFeedback(null);
    try {
      const res = await exportPresentationWithDialog({
        title: pptxData.title || "演示文稿",
        modelJson: JSON.stringify(pptxData),
        format,
      });
      if (!res.cancelled) {
        setExportFeedback({
          message: `已导出 ${res.filename}`,
          path: res.path,
        });
      }
    } catch (e) {
      setExportFeedback({
        message: `导出失败：${String(e)}`,
        isError: true,
      });
    } finally {
      setExportingFormat(null);
    }
  };

  const wordCount = useMemo(() => {
    const allText = docxData.blocks
      .map((b) =>
        b.type === "heading" || b.type === "paragraph"
          ? b.text
          : b.type === "bullet_list"
          ? b.items.join(" ")
          : b.rows.flat().join(" ")
      )
      .join(" ");
    return countDensityUnits(allText);
  }, [docxData.blocks]);

  const isDarkSlide = isDarkColor(pptxData.theme_bg || "#FAF9F5");

  const currentSlide = pptxData.slides[safeSlideIdx];
  const slideQaIssues = useMemo(
    () =>
      analyzeSlideLayout(
        currentSlide,
        currentSvg,
        pptxData.theme_bg || "#FAF9F5"
      ),
    [currentSlide, currentSvg, pptxData.theme_bg]
  );

  // Slide manipulation helpers (preserving svg_slides alignment when present)
  const addSlideFromTemplate = (tpl: SlideTemplate) => {
    const nextIdx = pptxData.slides.length;
    const newSlide = tpl.create(nextIdx + 1);
    const nextSvgs = pptxData.svg_slides ? [...pptxData.svg_slides, ""] : null;
    onChangePptx({
      ...pptxData,
      slides: [...pptxData.slides, newSlide],
      ...(nextSvgs ? { svg_slides: nextSvgs } : {}),
    });
    setActiveSlideIdx(nextIdx);
    setTemplateMenuOpen(false);
  };

  const duplicateCurrentSlide = () => {
    const source = pptxData.slides[safeSlideIdx] ?? {
      title: `幻灯片 ${safeSlideIdx + 1}`,
      subtitle: "",
      bullets: [],
    };
    const cloned: SlideItem = {
      ...source,
      bullets: [...source.bullets],
    };
    const nextSlides = [...pptxData.slides];
    nextSlides.splice(safeSlideIdx + 1, 0, cloned);

    let nextSvgs = pptxData.svg_slides;
    if (nextSvgs) {
      const copySvgs = [...nextSvgs];
      copySvgs.splice(safeSlideIdx + 1, 0, copySvgs[safeSlideIdx] ?? "");
      nextSvgs = copySvgs;
    }

    onChangePptx({
      ...pptxData,
      slides: nextSlides,
      ...(nextSvgs ? { svg_slides: nextSvgs } : {}),
    });
    setActiveSlideIdx(safeSlideIdx + 1);
  };

  const moveCurrentSlide = (direction: -1 | 1) => {
    const targetIdx = safeSlideIdx + direction;
    if (targetIdx < 0 || targetIdx >= totalSlides) return;

    const nextSlides = [...pptxData.slides];
    if (safeSlideIdx < nextSlides.length && targetIdx < nextSlides.length) {
      const [moved] = nextSlides.splice(safeSlideIdx, 1);
      nextSlides.splice(targetIdx, 0, moved);
    }

    let nextSvgs = pptxData.svg_slides;
    if (nextSvgs && safeSlideIdx < nextSvgs.length && targetIdx < nextSvgs.length) {
      const copySvgs = [...nextSvgs];
      const [movedSvg] = copySvgs.splice(safeSlideIdx, 1);
      copySvgs.splice(targetIdx, 0, movedSvg);
      nextSvgs = copySvgs;
    }

    onChangePptx({
      ...pptxData,
      slides: nextSlides,
      ...(nextSvgs ? { svg_slides: nextSvgs } : {}),
    });
    setActiveSlideIdx(targetIdx);
  };

  const deleteCurrentSlide = () => {
    if (totalSlides <= 1) return;
    const nextSlides = pptxData.slides.filter((_, i) => i !== safeSlideIdx);
    const nextSvgs = pptxData.svg_slides
      ? pptxData.svg_slides.filter((_, i) => i !== safeSlideIdx)
      : null;
    onChangePptx({
      ...pptxData,
      slides: nextSlides,
      ...(nextSvgs ? { svg_slides: nextSvgs } : {}),
    });
    setActiveSlideIdx(Math.max(0, safeSlideIdx - 1));
  };

  const requestQaFix = () => {
    if (!onAskAssistant || slideQaIssues.length === 0) return;
    const slideTitle = currentSlide?.title || `第 ${safeSlideIdx + 1} 页`;
    const issueBullets = slideQaIssues
      .map((item, idx) => `${idx + 1}. 【${item.label}】${item.detail}`)
      .join("\n");
    onAskAssistant(
      `请优化演示文稿《${pptxData.title}》第 ${safeSlideIdx + 1} 页（标题：“${slideTitle}”）的排版问题：\n${issueBullets}\n请在保留核心信息的前提下精简文本、改善层次与对比度，并更新该页内容。`
    );
    setQaMenuOpen(false);
  };

  return (
    <div className="h-full flex flex-col">
      {/* Top Kind Switcher Bar */}
      <div className="flex items-center justify-between px-3 py-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-main)]">
        <div className="flex items-center gap-1">
          {(
            [
              { id: "docx", label: "Word 文档", hint: ".docx", icon: FileText },
              {
                id: "xlsx",
                label: "Excel 表格",
                hint: ".xlsx",
                icon: FileSpreadsheet,
              },
              {
                id: "pptx",
                label: "Slides 幻灯片",
                hint: ".pptx",
                icon: Presentation,
              },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                onClick={() => onChangeKind(item.id)}
                title={`${item.label} (${item.hint})`}
                className={`flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer ${
                  officeKind === item.id
                    ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                    : "text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>
        <div className="flex items-center gap-1.5">
          {officeKind === "docx" && (
            <button
              type="button"
              onClick={() => void handleExportOfficeDoc("docx")}
              disabled={exportingOfficeDoc !== null}
              className="flex items-center gap-1 px-2 py-1 rounded-md text-xs border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] text-[var(--text-primary)] cursor-pointer disabled:opacity-50"
              title="将当前 Word 文档导出为 .docx 文件"
            >
              {exportingOfficeDoc === "docx" ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent)]" />
              ) : (
                <Download className="w-3.5 h-3.5 text-blue-500" />
              )}
              <span>导出 .docx</span>
            </button>
          )}
          {officeKind === "xlsx" && (
            <>
              <button
                type="button"
                onClick={() => void handleExportOfficeDoc("xlsx")}
                disabled={exportingOfficeDoc !== null}
                className="flex items-center gap-1 px-2 py-1 rounded-md text-xs border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] text-[var(--text-primary)] cursor-pointer disabled:opacity-50"
                title="将当前工作簿导出为 .xlsx 文件"
              >
                {exportingOfficeDoc === "xlsx" ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent)]" />
                ) : (
                  <Download className="w-3.5 h-3.5 text-emerald-600" />
                )}
                <span>导出 .xlsx</span>
              </button>
              <button
                type="button"
                onClick={exportCsv}
                className="flex items-center gap-1 px-2 py-1 rounded-md text-xs border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] cursor-pointer"
                title="将当前工作表导出为 CSV 文件"
              >
                <Download className="w-3.5 h-3.5" /> 导出 CSV
              </button>
            </>
          )}
          <button
            onClick={onOpenFile}
            className="flex items-center gap-1 px-2.5 py-1 rounded-md text-xs border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] cursor-pointer"
            title="打开本地 Office 文档"
          >
            <FolderOpen className="w-3.5 h-3.5" /> 打开文件
          </button>
          <button
            onClick={onSave}
            className="flex items-center gap-1 px-2.5 py-1 rounded-md text-xs bg-[var(--accent)] text-white hover:bg-[var(--accent-hover)] cursor-pointer"
            title="保存当前文档"
          >
            <Save className="w-3.5 h-3.5" /> 保存
          </button>
        </div>
      </div>

      {exportFeedback && !presenting && (
        <div
          className={`px-3 py-1.5 border-b border-[var(--border-subtle)] text-[11.5px] flex items-center justify-between gap-2 ${
            exportFeedback.isError
              ? "bg-red-500/8 text-red-600 dark:text-red-400"
              : "bg-emerald-500/8 text-emerald-700 dark:text-emerald-300"
          }`}
        >
          <span className="truncate">{exportFeedback.message}</span>
          <div className="flex items-center gap-2 shrink-0">
            {exportFeedback.path && isTauriRuntime() && (
              <button
                type="button"
                onClick={() =>
                  api.revealInFinder(exportFeedback.path!).catch(() => {})
                }
                className="underline font-medium cursor-pointer"
              >
                在访达中显示
              </button>
            )}
            <button
              type="button"
              onClick={() => setExportFeedback(null)}
              className="opacity-70 hover:opacity-100 cursor-pointer"
            >
              关闭
            </button>
          </div>
        </div>
      )}

      {/* WORD STUDIO */}
      {officeKind === "docx" && (
        <div className="flex-1 flex flex-col overflow-hidden">
          <div className="flex items-center justify-between px-3 py-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] text-[11px]">
            <div className="flex items-center gap-1.5">
              <button
                onClick={() =>
                  onChangeDocx({
                    ...docxData,
                    blocks: [
                      ...docxData.blocks,
                      { type: "heading", level: 2, text: "新章节标题" },
                    ],
                  })
                }
                className="px-2 py-0.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                + 标题
              </button>
              <button
                onClick={() =>
                  onChangeDocx({
                    ...docxData,
                    blocks: [
                      ...docxData.blocks,
                      { type: "paragraph", text: "" },
                    ],
                  })
                }
                className="px-2 py-0.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                + 段落
              </button>
              <button
                onClick={() =>
                  onChangeDocx({
                    ...docxData,
                    blocks: [
                      ...docxData.blocks,
                      {
                        type: "bullet_list",
                        items: ["第一条要点", "第二条要点"],
                      },
                    ],
                  })
                }
                className="px-2 py-0.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                + 列表
              </button>
              <button
                onClick={() =>
                  onChangeDocx({
                    ...docxData,
                    blocks: [
                      ...docxData.blocks,
                      {
                        type: "table",
                        headers: ["指标", "数值"],
                        rows: [["响应延迟", "< 100ms"]],
                      },
                    ],
                  })
                }
                className="px-2 py-0.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                + 表格
              </button>
            </div>
            <span className="text-[var(--text-muted)]">约 {wordCount} 字</span>
          </div>

          <div className="flex-1 overflow-auto p-6 bg-[var(--bg-sidebar)]">
            <div className="max-w-[680px] mx-auto bg-white text-[#1F1E1D] rounded-xl shadow-sm border border-black/10 p-8 space-y-4">
              <input
                value={docxData.title}
                placeholder="文档标题..."
                onChange={(e) =>
                  onChangeDocx({ ...docxData, title: e.target.value })
                }
                className="w-full font-editorial text-2xl font-bold outline-none bg-transparent"
              />
              <input
                value={docxData.subtitle ?? ""}
                placeholder="文档副标题..."
                onChange={(e) =>
                  onChangeDocx({ ...docxData, subtitle: e.target.value })
                }
                className="w-full text-sm text-[#6B6A65] outline-none bg-transparent"
              />
              <hr className="border-[#E5E3DC]" />
              {docxData.blocks.length === 0 && (
                <div className="py-10 text-center text-xs text-[#8C8B85] select-none">
                  空白文档 · 点击上方按钮添加标题、段落、列表或表格，也可以让 AI 直接起草
                </div>
              )}
              {docxData.blocks.map((block, idx) => (
                <div key={idx} className="group relative pr-6">
                  <button
                    onClick={() =>
                      onChangeDocx({
                        ...docxData,
                        blocks: docxData.blocks.filter((_, i) => i !== idx),
                      })
                    }
                    className="opacity-0 group-hover:opacity-100 absolute right-0 top-1 p-1 text-red-400 hover:text-red-600 cursor-pointer"
                    title="删除此区块"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                  {block.type === "heading" && (
                    <input
                      value={block.text}
                      placeholder="输入章节标题..."
                      onChange={(e) => {
                        const next = [...docxData.blocks];
                        next[idx] = { ...block, text: e.target.value };
                        onChangeDocx({ ...docxData, blocks: next });
                      }}
                      className="w-full font-editorial text-lg font-semibold outline-none bg-transparent"
                    />
                  )}
                  {block.type === "paragraph" && (
                    <textarea
                      value={block.text}
                      rows={3}
                      placeholder="在此输入段落正文..."
                      onChange={(e) => {
                        const next = [...docxData.blocks];
                        next[idx] = { ...block, text: e.target.value };
                        onChangeDocx({ ...docxData, blocks: next });
                      }}
                      className="w-full text-sm leading-relaxed outline-none bg-transparent resize-y"
                    />
                  )}
                  {block.type === "bullet_list" && (
                    <div className="space-y-1">
                      <ul className="list-disc pl-5 space-y-1 text-sm">
                        {block.items.map((it, i) => (
                          <li key={i}>
                            <input
                              value={it}
                              onChange={(e) => {
                                const next = [...docxData.blocks];
                                const items = [...block.items];
                                items[i] = e.target.value;
                                next[idx] = { type: "bullet_list", items };
                                onChangeDocx({ ...docxData, blocks: next });
                              }}
                              className="w-full outline-none bg-transparent"
                            />
                          </li>
                        ))}
                      </ul>
                      <button
                        onClick={() => {
                          const next = [...docxData.blocks];
                          next[idx] = {
                            type: "bullet_list",
                            items: [...block.items, "新增列表项"],
                          };
                          onChangeDocx({ ...docxData, blocks: next });
                        }}
                        className="text-[11px] text-[#6B6A65] hover:text-[#1F1E1D] pl-5 cursor-pointer"
                      >
                        + 添加条目
                      </button>
                    </div>
                  )}
                  {block.type === "table" && (
                    <div className="space-y-1.5">
                      <table className="w-full text-xs border-collapse border border-[#E5E3DC]">
                        <thead>
                          <tr className="bg-[#F4F3EE]">
                            {block.headers.map((h, i) => (
                              <th
                                key={i}
                                className="border border-[#E5E3DC] p-1.5 text-left font-semibold"
                              >
                                <input
                                  value={h}
                                  onChange={(e) => {
                                    const next = [...docxData.blocks];
                                    const headers = [...block.headers];
                                    headers[i] = e.target.value;
                                    next[idx] = { ...block, headers };
                                    onChangeDocx({ ...docxData, blocks: next });
                                  }}
                                  className="w-full outline-none bg-transparent font-semibold"
                                />
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {block.rows.map((r, ri) => (
                            <tr key={ri}>
                              {r.map((c, ci) => (
                                <td
                                  key={ci}
                                  className="border border-[#E5E3DC] p-1.5"
                                >
                                  <input
                                    value={c}
                                    onChange={(e) => {
                                      const next = [...docxData.blocks];
                                      const nr = block.rows.map((row, rj) =>
                                        rj === ri
                                          ? row.map((cell, cj) =>
                                              cj === ci ? e.target.value : cell
                                            )
                                          : row
                                      );
                                      next[idx] = { ...block, rows: nr };
                                      onChangeDocx({
                                        ...docxData,
                                        blocks: next,
                                      });
                                    }}
                                    className="w-full outline-none bg-transparent"
                                  />
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                      <button
                        onClick={() => {
                          const next = [...docxData.blocks];
                          next[idx] = {
                            ...block,
                            rows: [
                              ...block.rows,
                              block.headers.map(() => ""),
                            ],
                          };
                          onChangeDocx({ ...docxData, blocks: next });
                        }}
                        className="text-[11px] text-[#6B6A65] hover:text-[#1F1E1D] cursor-pointer"
                      >
                        + 新增行
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* EXCEL STUDIO WITH FORMULA BAR & ENGINE */}
      {officeKind === "xlsx" &&
        (() => {
          const sheet = activeSheet;
          const colCount = Math.max(6, ...sheet.rows.map((r) => r.length));
          const activeRaw = sheet.rows[selectedCell.r]?.[selectedCell.c] ?? "";
          const activeComputed =
            evaluatedSheetMatrix[selectedCell.r]?.[selectedCell.c] ?? activeRaw;

          const updateCell = (ri: number, ci: number, val: string) => {
            onChangeXlsx({
              ...xlsxData,
              sheets: xlsxData.sheets.map((s, si) => {
                if (si !== safeSheetIdx) return s;
                const nextRows = s.rows.map((r, rj) => {
                  if (rj !== ri) return r;
                  const copy = [...r];
                  while (copy.length <= ci) copy.push("");
                  copy[ci] = val;
                  return copy;
                });
                return { ...s, rows: nextRows };
              }),
            });
          };

          return (
            <div className="flex-1 flex flex-col overflow-hidden bg-[var(--bg-main)]">
              {/* Formula Bar */}
              <div className="flex items-center gap-2 px-3 py-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] text-xs font-code">
                <span className="px-2 py-0.5 rounded bg-[var(--bg-elevated)] border border-[var(--border-subtle)] font-semibold min-w-[44px] text-center">
                  {colLetter(selectedCell.c)}
                  {selectedCell.r + 1}
                </span>
                <span className="text-[var(--text-muted)]">fx</span>
                <input
                  value={activeRaw}
                  onChange={(e) =>
                    updateCell(selectedCell.r, selectedCell.c, e.target.value)
                  }
                  placeholder="输入数值或公式，例如 =SUM(B2:D2) 或 =B2*1.2"
                  className="flex-1 px-2 py-0.5 rounded bg-[var(--bg-elevated)] border border-[var(--border-subtle)] outline-none focus:border-[var(--accent)]"
                />
                {activeRaw.startsWith("=") && (
                  <span className="text-[var(--accent)] font-semibold shrink-0">
                    → {activeComputed}
                  </span>
                )}
              </div>

              <div className="flex-1 overflow-auto">
                <table className="w-full border-collapse text-xs font-code">
                  <thead>
                    <tr className="bg-[var(--bg-sidebar)] text-[var(--text-secondary)]">
                      <th className="w-10 border border-[var(--border-subtle)] py-1.5">
                        #
                      </th>
                      {Array.from({ length: colCount }).map((_, ci) => (
                        <th
                          key={ci}
                          className="border border-[var(--border-subtle)] px-2 py-1.5 font-medium min-w-[96px]"
                        >
                          {colLetter(ci)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {sheet.rows.map((row, ri) => (
                      <tr
                        key={ri}
                        className={
                          ri === 0
                            ? "bg-[var(--bg-subtle)]/70 font-semibold"
                            : ""
                        }
                      >
                        <td className="border border-[var(--border-subtle)] text-center text-[var(--text-muted)] bg-[var(--bg-sidebar)]">
                          {ri + 1}
                        </td>
                        {Array.from({ length: colCount }).map((_, ci) => {
                          const raw = row[ci] ?? "";
                          const isSel =
                            selectedCell.r === ri && selectedCell.c === ci;
                          const display = isSel
                            ? raw
                            : evaluatedSheetMatrix[ri]?.[ci] ?? raw;
                          return (
                            <td
                              key={ci}
                              onClick={() => setSelectedCell({ r: ri, c: ci })}
                              className={`border border-[var(--border-subtle)] p-0 ${
                                isSel
                                  ? "ring-2 ring-inset ring-[var(--accent)]"
                                  : ""
                              }`}
                            >
                              <input
                                value={display}
                                onFocus={() =>
                                  setSelectedCell({ r: ri, c: ci })
                                }
                                onChange={(e) =>
                                  updateCell(ri, ci, e.target.value)
                                }
                                className={`w-full px-2 py-1.5 bg-transparent outline-none ${
                                  raw.startsWith("=") && !isSel
                                    ? "text-[var(--accent)] font-medium"
                                    : ""
                                }`}
                              />
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="flex items-center justify-between px-3 py-1.5 border-t border-[var(--border-subtle)] bg-[var(--bg-sidebar)] text-xs">
                <div className="flex items-center gap-1 overflow-x-auto">
                  {xlsxData.sheets.map((s, idx) => (
                    <button
                      key={idx}
                      onClick={() => {
                        setActiveSheetIdx(idx);
                        setSelectedCell({ r: 0, c: 0 });
                      }}
                      className={`px-2.5 py-1 rounded cursor-pointer whitespace-nowrap ${
                        idx === safeSheetIdx
                          ? "bg-[var(--bg-elevated)] font-medium border border-[var(--border-subtle)]"
                          : "text-[var(--text-secondary)]"
                      }`}
                    >
                      {s.name}
                    </button>
                  ))}
                  <button
                    onClick={() => {
                      onChangeXlsx({
                        ...xlsxData,
                        sheets: [
                          ...xlsxData.sheets,
                          {
                            name: `工作表${xlsxData.sheets.length + 1}`,
                            rows: [
                              ["项目", "数值"],
                              ["示例项", "100"],
                            ],
                          },
                        ],
                      });
                      setActiveSheetIdx(xlsxData.sheets.length);
                      setSelectedCell({ r: 1, c: 1 });
                    }}
                    className="px-2 py-1 text-[var(--accent)] hover:underline cursor-pointer whitespace-nowrap"
                  >
                    + 新建工作表
                  </button>
                </div>
                <button
                  onClick={() =>
                    onChangeXlsx({
                      ...xlsxData,
                      sheets: xlsxData.sheets.map((s, idx) =>
                        idx === safeSheetIdx
                          ? {
                              ...s,
                              rows: [...s.rows, Array(colCount).fill("")],
                            }
                          : s
                      ),
                    })
                  }
                  className="text-[var(--accent)] hover:underline cursor-pointer shrink-0"
                >
                  + 新增行
                </button>
              </div>
            </div>
          );
        })()}

      {/* NEXT-GEN LIVE SLIDES STUDIO (.pptx) */}
      {officeKind === "pptx" &&
        (() => {
          const slide = currentSlide ?? {
            title: "未命名幻灯片",
            bullets: [],
          };
          const hasSvg = Boolean(currentSvg && currentSvg.trim().length > 0);

          return (
            <div
              className={`flex flex-col overflow-hidden ${
                presenting
                  ? "fixed inset-0 z-[70] bg-[#08090C] text-white select-none"
                  : "flex-1 relative bg-[#F5F5F4] dark:bg-[var(--bg-sidebar)]"
              }`}
            >
              {/* Cinema Top Strip for Presenter Mode (clears macOS traffic lights!) */}
              {presenting ? (
                <div
                  data-tauri-drag-region
                  className="h-11 shrink-0 flex items-center justify-between pl-24 pr-4 text-xs text-white/65"
                >
                  <div
                    data-tauri-drag-region
                    className="flex items-center gap-2 min-w-0"
                  >
                    <span className="font-medium text-white/85 truncate">
                      {pptxData.title}
                    </span>
                    <span className="text-white/40 font-code text-[11px] shrink-0">
                      {safeSlideIdx + 1} / {totalSlides}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setPresenting(false)}
                    className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/10 hover:bg-white/20 text-white/90 border border-white/12 transition-colors cursor-pointer shrink-0"
                    title="退出演示模式 (Esc)"
                  >
                    <Minimize2 className="w-3.5 h-3.5" />
                    <span>退出演示 (Esc)</span>
                  </button>
                </div>
              ) : (
              /* Slides Sub-Toolbar (Editing mode only) */
              <div
                ref={toolbarRef}
                className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-main)] text-xs relative"
              >
                <div className="flex items-center gap-1.5 flex-wrap">
                  {!presenting && (
                    <>
                      <button
                        onClick={() => setShowSlideRail((v) => !v)}
                        className="flex items-center gap-1 px-2 py-1 rounded-md hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                        title="显示 / 隐藏左侧缩略图大纲"
                      >
                        <span>大纲</span>
                        <ChevronDown
                          className={`w-3 h-3 transition-transform ${
                            showSlideRail ? "" : "-rotate-90"
                          }`}
                        />
                      </button>

                      {/* Rich Slide Template Picker Dropdown */}
                      <div className="relative">
                        <button
                          onClick={() => {
                            setTemplateMenuOpen((v) => !v);
                            setThemeMenuOpen(false);
                            setQaMenuOpen(false);
                            setExportMenuOpen(false);
                          }}
                          className="flex items-center gap-1 px-2 py-1 rounded-md hover:bg-[var(--bg-hover)] text-[var(--text-primary)] font-medium cursor-pointer"
                        >
                          <Plus className="w-3.5 h-3.5 text-[var(--accent)]" />
                          <span>添加幻灯片</span>
                          <ChevronDown className="w-3 h-3 text-[var(--text-muted)]" />
                        </button>
                        {templateMenuOpen && (
                          <div className="absolute left-0 top-full mt-1.5 w-60 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] shadow-2xl p-1.5 z-40 space-y-0.5">
                            <div className="px-2 py-1 text-[10px] font-semibold tracking-wider text-[var(--text-muted)]">
                              选择幻灯片版式模板
                            </div>
                            {SLIDE_TEMPLATES.map((tpl) => (
                              <button
                                key={tpl.id}
                                onClick={() => addSlideFromTemplate(tpl)}
                                className="w-full flex flex-col items-start px-2.5 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-left cursor-pointer"
                              >
                                <span className="font-medium text-[var(--text-primary)]">
                                  {tpl.name}
                                </span>
                                <span className="text-[10.5px] text-[var(--text-muted)]">
                                  {tpl.desc}
                                </span>
                              </button>
                            ))}
                          </div>
                        )}
                      </div>

                      {/* Page Count & Live Update Pill */}
                      <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-[var(--bg-subtle)] text-[11px] text-[var(--text-secondary)]">
                        {deckJustUpdated && (
                          <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                        )}
                        <span>
                          第 {safeSlideIdx + 1} / {totalSlides} 页
                        </span>
                        {deckJustUpdated && (
                          <span className="text-emerald-600 dark:text-emerald-400 font-medium">
                            刚更新
                          </span>
                        )}
                      </span>

                      {/* Live Per-Slide Layout QA Badge + 1-Click AI Fix */}
                      <div className="relative">
                        {slideQaIssues.length === 0 ? (
                          <span
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20 text-[11px] font-medium"
                            title="当前页面排版密度、条目数量与对比度检查通过"
                          >
                            <CheckCircle2 className="w-3 h-3" />
                            <span>排版正常</span>
                          </span>
                        ) : (
                          <>
                            <button
                              onClick={() => {
                                setQaMenuOpen((v) => !v);
                                setThemeMenuOpen(false);
                                setTemplateMenuOpen(false);
                                setExportMenuOpen(false);
                              }}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500/12 text-amber-600 dark:text-amber-400 border border-amber-500/30 hover:bg-amber-500/20 text-[11px] font-medium cursor-pointer transition-colors"
                              title="点击查看本页排版质检建议并一键优化"
                            >
                              <AlertTriangle className="w-3 h-3" />
                              <span>{slideQaIssues.length} 项排版建议</span>
                            </button>
                            {qaMenuOpen && (
                              <div className="absolute left-0 top-full mt-1.5 w-72 rounded-xl bg-[var(--bg-elevated)] border border-amber-500/30 shadow-2xl p-3 z-40 space-y-2.5 text-xs">
                                <div className="flex items-center justify-between">
                                  <span className="font-semibold text-amber-600 dark:text-amber-400 flex items-center gap-1.5">
                                    <AlertTriangle className="w-3.5 h-3.5" />
                                    第 {safeSlideIdx + 1} 页排版质检
                                  </span>
                                  <span className="text-[10px] text-[var(--text-muted)]">
                                    实时检测
                                  </span>
                                </div>
                                <ul className="space-y-1.5">
                                  {slideQaIssues.map((iss) => (
                                    <li
                                      key={iss.code}
                                      className="p-2 rounded-lg bg-amber-500/8 border border-amber-500/15 space-y-0.5"
                                    >
                                      <div className="font-medium text-[var(--text-primary)]">
                                        {iss.label}
                                      </div>
                                      <div className="text-[11px] text-[var(--text-secondary)] leading-relaxed">
                                        {iss.detail}
                                      </div>
                                    </li>
                                  ))}
                                </ul>
                                {onAskAssistant && (
                                  <button
                                    onClick={requestQaFix}
                                    className="w-full flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-[var(--accent)] text-white font-medium hover:bg-[var(--accent-hover)] transition-colors cursor-pointer"
                                  >
                                    <Sparkles className="w-3.5 h-3.5" />
                                    <span>一键让 AI 优化此页</span>
                                  </button>
                                )}
                              </div>
                            )}
                          </>
                        )}
                      </div>
                    </>
                  )}

                  {presenting && (
                    <div className="flex items-center gap-2 text-[var(--text-secondary)]">
                      <button
                        onClick={() =>
                          setActiveSlideIdx((i) => Math.max(0, i - 1))
                        }
                        disabled={safeSlideIdx === 0}
                        className="p-1 rounded hover:bg-[var(--bg-hover)] disabled:opacity-30 cursor-pointer"
                        title="上一页 (←)"
                      >
                        <ChevronLeft className="w-4 h-4" />
                      </button>
                      <span className="font-code text-[11px]">
                        {safeSlideIdx + 1} / {totalSlides}
                      </span>
                      <button
                        onClick={() =>
                          setActiveSlideIdx((i) =>
                            Math.min(totalSlides - 1, i + 1)
                          )
                        }
                        disabled={safeSlideIdx >= totalSlides - 1}
                        className="p-1 rounded hover:bg-[var(--bg-hover)] disabled:opacity-30 cursor-pointer"
                        title="下一页 (→)"
                      >
                        <ChevronRight className="w-4 h-4" />
                      </button>
                      <span className="text-[11px] text-[var(--text-muted)] ml-2">
                        按 ESC 退出演示模式
                      </span>
                    </div>
                  )}
                </div>

                <div className="flex items-center gap-1">
                  {!presenting && hasSvg && (
                    <button
                      onClick={() =>
                        setSvgViewMode((m) =>
                          m === "visual" ? "source" : "visual"
                        )
                      }
                      className={`flex items-center gap-1 px-2 py-1 rounded-md text-[11px] cursor-pointer ${
                        svgViewMode === "source"
                          ? "bg-[var(--accent-soft)] text-[var(--accent)] font-medium"
                          : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                      }`}
                      title="在 SVG 视觉预览与源码之间切换"
                    >
                      {svgViewMode === "visual" ? (
                        <>
                          <Code2 className="w-3.5 h-3.5" />
                          <span>SVG 源码</span>
                        </>
                      ) : (
                        <>
                          <Eye className="w-3.5 h-3.5" />
                          <span>视觉预览</span>
                        </>
                      )}
                    </button>
                  )}

                  {!presenting && (
                    <button
                      onClick={() => setShowSpeakerNotes((v) => !v)}
                      className={`flex items-center gap-1 px-2 py-1 rounded-md text-[11px] cursor-pointer ${
                        showSpeakerNotes
                          ? "bg-[var(--bg-subtle)] text-[var(--text-primary)] font-medium"
                          : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                      }`}
                      title="展开或收起演讲备注"
                    >
                      <StickyNote className="w-3.5 h-3.5" />
                      <span>演讲备注</span>
                    </button>
                  )}

                  <button
                    onClick={() => setPresenting(!presenting)}
                    className="px-2 py-1 rounded-md hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer flex items-center gap-1"
                    title={presenting ? "退出演示模式 (Esc)" : "全屏演示模式"}
                  >
                    {presenting ? (
                      <>
                        <Minimize2 className="w-3.5 h-3.5" />
                        <span>退出演示</span>
                      </>
                    ) : (
                      <>
                        <Play className="w-3.5 h-3.5" />
                        <span>演示模式</span>
                      </>
                    )}
                  </button>

                  {!presenting && (
                    <>
                      {/* Multi-format PPT Export Dropdown (.pptx / .pdf / .html / .md) */}
                      <div className="relative">
                        <button
                          onClick={() => {
                            setExportMenuOpen((v) => !v);
                            setThemeMenuOpen(false);
                            setTemplateMenuOpen(false);
                            setQaMenuOpen(false);
                          }}
                          disabled={exportingFormat !== null}
                          className={`flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium cursor-pointer transition-colors ${
                            exportMenuOpen
                              ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                              : "border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                          }`}
                          title="导出为 PowerPoint / PDF / HTML / Markdown"
                        >
                          {exportingFormat ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent)]" />
                          ) : (
                            <Download className="w-3.5 h-3.5 text-[var(--accent)]" />
                          )}
                          <span>{exportingFormat ? "导出中…" : "导出"}</span>
                          <ChevronDown className="w-3 h-3 text-[var(--text-muted)]" />
                        </button>
                        {exportMenuOpen && (
                          <div className="absolute right-0 top-full mt-1.5 w-60 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] shadow-2xl p-1.5 z-40 space-y-0.5 text-xs">
                            <div className="px-2 py-1 text-[10px] font-semibold tracking-wider text-[var(--text-muted)]">
                              导出演示文稿格式
                            </div>
                            <button
                              onClick={() => handleExportDeck("pptx")}
                              className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg hover:bg-[var(--bg-hover)] text-left cursor-pointer"
                            >
                              <Presentation className="w-4 h-4 text-orange-500 shrink-0" />
                              <div className="min-w-0">
                                <div className="font-medium text-[var(--text-primary)]">
                                  PowerPoint (.pptx)
                                </div>
                                <div className="text-[10px] text-[var(--text-muted)]">
                                  原生可编辑矢量幻灯片，兼容 Keynote/WPS
                                </div>
                              </div>
                            </button>
                            <button
                              onClick={() => handleExportDeck("pdf")}
                              className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg hover:bg-[var(--bg-hover)] text-left cursor-pointer"
                            >
                              <FileText className="w-4 h-4 text-rose-500 shrink-0" />
                              <div className="min-w-0">
                                <div className="font-medium text-[var(--text-primary)]">
                                  PDF 文档 (.pdf)
                                </div>
                                <div className="text-[10px] text-[var(--text-muted)]">
                                  16:9 矢量高清排版，适合直接发送分享
                                </div>
                              </div>
                            </button>
                            <button
                              onClick={() => handleExportDeck("html")}
                              className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg hover:bg-[var(--bg-hover)] text-left cursor-pointer"
                            >
                              <Globe className="w-4 h-4 text-sky-500 shrink-0" />
                              <div className="min-w-0">
                                <div className="font-medium text-[var(--text-primary)]">
                                  独立网页演示 (.html)
                                </div>
                                <div className="text-[10px] text-[var(--text-muted)]">
                                  单文件离线可播放，支持键盘翻页与全屏
                                </div>
                              </div>
                            </button>
                            <button
                              onClick={() => handleExportDeck("markdown")}
                              className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg hover:bg-[var(--bg-hover)] text-left cursor-pointer"
                            >
                              <Code2 className="w-4 h-4 text-emerald-500 shrink-0" />
                              <div className="min-w-0">
                                <div className="font-medium text-[var(--text-primary)]">
                                  Markdown 大纲 (.md)
                                </div>
                                <div className="text-[10px] text-[var(--text-muted)]">
                                  兼容 Marp / Slidev / Notion 文档格式
                                </div>
                              </div>
                            </button>
                          </div>
                        )}
                      </div>

                      <div className="relative">
                        <button
                          onClick={() => {
                            setThemeMenuOpen((v) => !v);
                            setTemplateMenuOpen(false);
                            setQaMenuOpen(false);
                            setExportMenuOpen(false);
                          }}
                          className={`p-1.5 rounded-md cursor-pointer ${
                            themeMenuOpen
                              ? "bg-[var(--bg-subtle)] text-[var(--text-primary)]"
                              : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                          }`}
                          title="切换演示主题配色（5 套精选主题）"
                        >
                          <SlidersHorizontal className="w-3.5 h-3.5" />
                        </button>
                        {themeMenuOpen && (
                          <div className="absolute right-0 top-full mt-1.5 w-52 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] shadow-2xl p-1.5 z-40 space-y-0.5">
                            <div className="px-2 py-1 text-[10px] font-semibold tracking-wider text-[var(--text-muted)]">
                              精选幻灯片主题
                            </div>
                            {SLIDE_THEMES.map((th) => {
                              const isActive =
                                pptxData.theme_bg.toLowerCase() ===
                                th.bg.toLowerCase();
                              return (
                                <button
                                  key={th.id}
                                  onClick={() => {
                                    onChangePptx({
                                      ...pptxData,
                                      theme_bg: th.bg,
                                      theme_accent: th.accent,
                                    });
                                    setThemeMenuOpen(false);
                                  }}
                                  className={`w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg text-left cursor-pointer ${
                                    isActive
                                      ? "bg-[var(--accent-soft)] text-[var(--accent)] font-medium"
                                      : "hover:bg-[var(--bg-hover)] text-[var(--text-primary)]"
                                  }`}
                                >
                                  <span className="flex items-center gap-2 min-w-0">
                                    <span
                                      style={{ background: th.bg }}
                                      className="w-4 h-4 rounded-full border border-black/20 shrink-0 relative flex items-center justify-center"
                                    >
                                      <span
                                        style={{ background: th.accent }}
                                        className="w-1.5 h-1.5 rounded-full"
                                      />
                                    </span>
                                    <span className="truncate text-[11.5px]">
                                      {th.name}
                                    </span>
                                  </span>
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>

                      <button
                        onClick={() => setAskSlideOpen((v) => !v)}
                        className={`p-1.5 rounded-md cursor-pointer ${
                          askSlideOpen
                            ? "bg-[var(--bg-subtle)] text-[var(--accent)]"
                            : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                        }`}
                        title="针对当前页向 AI 提出修改指令"
                      >
                        <MessageCircle className="w-3.5 h-3.5" />
                      </button>
                    </>
                  )}
                </div>
              </div>
              )}

              {/* Body: Left Numbered Thumbnail Rail + Center 16:9 Canvas */}
              {totalSlides === 0 && !presenting ? (
                <div className="flex-1 flex flex-col items-center justify-center text-center p-8 text-[var(--text-secondary)]">
                  <Presentation className="w-8 h-8 text-[var(--accent)] mb-3 opacity-75" />
                  <p className="font-editorial text-base text-[var(--text-primary)] mb-1">
                    空白演示文稿
                  </p>
                  <p className="text-xs text-[var(--text-muted)] max-w-xs leading-relaxed mb-4">
                    直接在左侧对话中让 AI 生成整套幻灯片，或点击下方手动添加第一页。
                  </p>
                  <button
                    type="button"
                    onClick={() => addSlideFromTemplate(SLIDE_TEMPLATES[0])}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-[var(--accent)] text-white text-xs font-medium hover:opacity-90 transition-opacity cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>新建封面页</span>
                  </button>
                </div>
              ) : (
              <div className="flex-1 flex min-h-0 overflow-hidden relative">
                {!presenting && showSlideRail && (
                  <div className="w-[144px] shrink-0 overflow-y-auto px-2.5 py-3 space-y-2.5 border-r border-[var(--border-subtle)]/70 bg-[var(--bg-sidebar)]">
                    {Array.from({ length: totalSlides }).map((_, idx) => {
                      const sl = pptxData.slides[idx];
                      const svgThumb = pptxData.svg_slides?.[idx];
                      const active = idx === safeSlideIdx;
                      const isJustUpdated = recentlyUpdatedSlides.has(idx);
                      return (
                        <div
                          key={idx}
                          onClick={() => setActiveSlideIdx(idx)}
                          className="group flex items-start gap-1.5 cursor-pointer relative [content-visibility:auto]"
                        >
                          <span
                            className={`text-[10px] font-code w-3.5 text-right pt-0.5 shrink-0 ${
                              active
                                ? "text-[var(--accent)] font-semibold"
                                : "text-[var(--text-muted)]"
                            }`}
                          >
                            {idx + 1}
                          </span>
                          <div className="flex-1 relative">
                            {svgThumb ? (
                              <div
                                className={`w-full aspect-[16/9] rounded-md overflow-hidden bg-white [&_svg]:w-full [&_svg]:h-full [&_svg]:block transition-all ${
                                  active
                                    ? "border-2 border-[var(--accent)] ring-2 ring-[var(--accent)]/20 shadow-xs"
                                    : isJustUpdated
                                    ? "border-2 border-emerald-500/70 shadow-xs"
                                    : "border border-black/15 opacity-85 group-hover:opacity-100"
                                }`}
                                dangerouslySetInnerHTML={{ __html: svgThumb }}
                              />
                            ) : (
                              <div
                                style={{
                                  background: pptxData.theme_bg || "#FAF9F5",
                                }}
                                className={`w-full aspect-[16/9] rounded-md p-1.5 overflow-hidden relative transition-all ${
                                  active
                                    ? "border-2 border-[var(--accent)] ring-2 ring-[var(--accent)]/20 shadow-xs"
                                    : isJustUpdated
                                    ? "border-2 border-emerald-500/70 shadow-xs"
                                    : "border border-black/15 opacity-85 group-hover:opacity-100"
                                } ${
                                  isDarkSlide
                                    ? "text-[#FAF9F5]"
                                    : "text-[#1F1E1D]"
                                }`}
                              >
                                <div
                                  style={{
                                    background:
                                      pptxData.theme_accent || "#D97757",
                                  }}
                                  className="w-3 h-0.5 rounded-full mb-1"
                                />
                                <div className="text-[7px] font-semibold leading-tight line-clamp-2">
                                  {sl?.title || `第 ${idx + 1} 页`}
                                </div>
                                {sl?.bullets?.[0] && (
                                  <div className="text-[5.5px] opacity-60 mt-0.5 line-clamp-1">
                                    • {sl.bullets[0]}
                                  </div>
                                )}
                              </div>
                            )}

                            {isJustUpdated && (
                              <span className="absolute -top-1.5 -right-1 px-1.5 py-0.2 rounded-full bg-emerald-500 text-white text-[8.5px] font-medium shadow-xs">
                                刚更新
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                    <button
                      onClick={() => addSlideFromTemplate(SLIDE_TEMPLATES[1])}
                      className="ml-5 w-[calc(100%-20px)] py-1.5 rounded-md border border-dashed border-[var(--border-strong)] text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] flex items-center justify-center gap-1 cursor-pointer"
                    >
                      <Plus className="w-3 h-3" /> 新建页
                    </button>
                  </div>
                )}

                {/* Center 16:9 Slide Canvas + Optional Speaker Notes Drawer */}
                <div className="flex-1 flex flex-col min-w-0 overflow-hidden relative">
                  <div
                    className={`flex-1 flex flex-col items-center justify-center relative ${
                      presenting ? "px-6 pt-2 pb-16 overflow-hidden" : "p-6 pb-16 overflow-auto"
                    }`}
                  >
                    {presenting && !presenterOverview && (
                      <>
                        {safeSlideIdx > 0 && (
                          <button
                            type="button"
                            onClick={() =>
                              setActiveSlideIdx((i) => Math.max(0, i - 1))
                            }
                            className="fixed left-4 top-1/2 -translate-y-1/2 z-20 p-2.5 rounded-full bg-white/8 hover:bg-white/18 text-white/75 hover:text-white border border-white/10 backdrop-blur-xs opacity-60 hover:opacity-100 transition-all cursor-pointer"
                            title="上一页 (←)"
                          >
                            <ChevronLeft className="w-5 h-5" />
                          </button>
                        )}
                        {safeSlideIdx < totalSlides - 1 && (
                          <button
                            type="button"
                            onClick={() =>
                              setActiveSlideIdx((i) =>
                                Math.min(totalSlides - 1, i + 1)
                              )
                            }
                            className="fixed right-4 top-1/2 -translate-y-1/2 z-20 p-2.5 rounded-full bg-white/8 hover:bg-white/18 text-white/75 hover:text-white border border-white/10 backdrop-blur-xs opacity-60 hover:opacity-100 transition-all cursor-pointer"
                            title="下一页 (→)"
                          >
                            <ChevronRight className="w-5 h-5" />
                          </button>
                        )}
                      </>
                    )}
                    {hasSvg && currentSvg ? (
                      svgViewMode === "source" && !presenting ? (
                        <div className="w-full max-w-[740px] aspect-[16/9] rounded-xl shadow-lg border border-[var(--border-subtle)] overflow-hidden bg-[var(--bg-main)] flex flex-col">
                          <div className="flex items-center justify-between px-3 py-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] text-[11px] text-[var(--text-secondary)]">
                            <span>第 {safeSlideIdx + 1} 页 SVG 源码</span>
                            <button
                              onClick={() => setSvgViewMode("visual")}
                              className="text-[var(--accent)] hover:underline cursor-pointer"
                            >
                              返回视觉预览
                            </button>
                          </div>
                          <textarea
                            value={currentSvg}
                            onChange={(e) => {
                              const nextSvgs = [
                                ...(pptxData.svg_slides ?? []),
                              ];
                              nextSvgs[safeSlideIdx] = e.target.value;
                              onChangePptx({
                                ...pptxData,
                                svg_slides: nextSvgs,
                              });
                            }}
                            className="flex-1 w-full p-3 font-code text-[11.5px] leading-relaxed bg-transparent outline-none resize-none text-[var(--text-primary)]"
                          />
                        </div>
                      ) : (
                        <div
                          style={
                            presenting
                              ? {
                                  width:
                                    "min(94vw, calc((100vh - 116px) * 16 / 9))",
                                }
                              : undefined
                          }
                          className={`${
                            presenting
                              ? "rounded-xl shadow-[0_24px_80px_rgba(0,0,0,0.75)] ring-1 ring-white/10 bg-[#0E1117]"
                              : "w-full max-w-[720px] rounded-xl shadow-lg border border-black/10 bg-white"
                          } aspect-[16/9] overflow-hidden [&_svg]:w-full [&_svg]:h-full [&_svg]:block`}
                          dangerouslySetInnerHTML={{
                            __html: currentSvg,
                          }}
                        />
                      )
                    ) : (
                      <div
                        style={{
                          background: pptxData.theme_bg || "#FAF9F5",
                          ...(presenting
                            ? {
                                width:
                                  "min(94vw, calc((100vh - 116px) * 16 / 9))",
                              }
                            : {}),
                        }}
                        className={`${
                          presenting
                            ? "p-12 rounded-xl shadow-[0_24px_80px_rgba(0,0,0,0.75)] ring-1 ring-white/10"
                            : "w-full max-w-[720px] p-6 rounded-xl shadow-lg border border-black/10"
                        } aspect-[16/9] flex flex-col justify-between overflow-hidden ${
                          isDarkSlide ? "text-[#FAF9F5]" : "text-[#1A1A18]"
                        }`}
                      >
                        <div className="min-h-0 flex-1 flex flex-col">
                          <div
                            style={{
                              background: pptxData.theme_accent || "#D97757",
                            }}
                            className="w-10 h-1 rounded-full mb-3.5 shrink-0"
                          />
                          <textarea
                            rows={2}
                            readOnly={presenting}
                            value={slide.title}
                            placeholder="输入本页主标题..."
                            onChange={(e) => {
                              const val = e.target.value;
                              onChangePptx({
                                ...pptxData,
                                slides: pptxData.slides.map((sl, i) =>
                                  i === safeSlideIdx
                                    ? { ...sl, title: val }
                                    : sl
                                ),
                              });
                            }}
                            className={`w-full font-editorial font-bold bg-transparent outline-none resize-none leading-snug ${
                              presenting ? "text-3xl" : "text-xl"
                            }`}
                          />
                          <input
                            readOnly={presenting}
                            value={slide.subtitle ?? ""}
                            placeholder="输入副标题..."
                            onChange={(e) => {
                              const val = e.target.value;
                              onChangePptx({
                                ...pptxData,
                                slides: pptxData.slides.map((sl, i) =>
                                  i === safeSlideIdx
                                    ? { ...sl, subtitle: val }
                                    : sl
                                ),
                              });
                            }}
                            className={`w-full bg-transparent outline-none mt-1 ${
                              presenting ? "text-base" : "text-xs"
                            } ${
                              isDarkSlide ? "text-[#A8B0C2]" : "text-[#6B6A65]"
                            }`}
                          />
                          <ul
                            className={`mt-3.5 space-y-1.5 overflow-y-auto ${
                              presenting ? "text-base" : "text-xs"
                            }`}
                          >
                            {slide.bullets.map((b, bi) => (
                              <li
                                key={bi}
                                className="group/bullet flex items-start gap-2"
                              >
                                <span
                                  style={{
                                    color: pptxData.theme_accent || "#D97757",
                                  }}
                                  className="shrink-0 mt-0.5"
                                >
                                  ●
                                </span>
                                <input
                                  readOnly={presenting}
                                  value={b}
                                  onChange={(e) => {
                                    const val = e.target.value;
                                    onChangePptx({
                                      ...pptxData,
                                      slides: pptxData.slides.map((sl, i) => {
                                        if (i !== safeSlideIdx) return sl;
                                        const nb = [...sl.bullets];
                                        nb[bi] = val;
                                        return { ...sl, bullets: nb };
                                      }),
                                    });
                                  }}
                                  className="flex-1 min-w-0 bg-transparent outline-none"
                                />
                                {!presenting && (
                                  <button
                                    onClick={() => {
                                      onChangePptx({
                                        ...pptxData,
                                        slides: pptxData.slides.map((sl, i) =>
                                          i === safeSlideIdx
                                            ? {
                                                ...sl,
                                                bullets: sl.bullets.filter(
                                                  (_, j) => j !== bi
                                                ),
                                              }
                                            : sl
                                        ),
                                      });
                                    }}
                                    className="opacity-0 group-hover/bullet:opacity-70 hover:!opacity-100 p-0.5 text-red-400 cursor-pointer"
                                    title="删除此条要点"
                                  >
                                    <Trash2 className="w-3 h-3" />
                                  </button>
                                )}
                              </li>
                            ))}
                          </ul>
                        </div>
                        <div className="flex items-center justify-between text-[11px] opacity-60">
                          <span>{pptxData.title}</span>
                          <span>
                            {safeSlideIdx + 1} / {totalSlides}
                          </span>
                        </div>
                      </div>
                    )}

                    {/* Floating Ask Claude popover for current slide */}
                    {!presenting && askSlideOpen && (
                      <div className="absolute bottom-16 left-1/2 -translate-x-1/2 w-80 rounded-2xl bg-[var(--bg-elevated)] border border-[var(--border-strong)] shadow-2xl p-3 space-y-2 text-xs z-30">
                        <div className="font-medium text-[var(--text-primary)] truncate">
                          修改第 {safeSlideIdx + 1} 页：{slide.title}
                        </div>
                        <input
                          autoFocus
                          value={askSlideText}
                          onChange={(e) => setAskSlideText(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Escape") setAskSlideOpen(false);
                            if (e.key === "Enter" && askSlideText.trim()) {
                              onAskAssistant?.(
                                `请优化演示文稿《${pptxData.title}》第 ${safeSlideIdx + 1} 页（标题：“${slide.title}”）：${askSlideText.trim()}`
                              );
                              setAskSlideText("");
                              setAskSlideOpen(false);
                            }
                          }}
                          placeholder="输入修改指令，如：精简文案并加入数据对比..."
                          className="w-full px-2.5 py-1.5 rounded-lg bg-[var(--bg-main)] border border-[var(--border-subtle)] outline-none focus:border-[var(--accent)]"
                        />
                        <div className="flex justify-end gap-1.5">
                          <button
                            onClick={() => setAskSlideOpen(false)}
                            className="px-2 py-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
                          >
                            取消
                          </button>
                          <button
                            onClick={() => {
                              if (!askSlideText.trim()) return;
                              onAskAssistant?.(
                                `请优化演示文稿《${pptxData.title}》第 ${safeSlideIdx + 1} 页（标题：“${slide.title}”）：${askSlideText.trim()}`
                              );
                              setAskSlideText("");
                              setAskSlideOpen(false);
                            }}
                            className="px-2.5 py-1 rounded bg-[var(--accent)] text-white font-medium cursor-pointer"
                          >
                            发送给 AI
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Bottom Centered Floating Pill Toolbar with Full Slide Manipulation */}
                    {!presenting && (
                      <div className="absolute bottom-3.5 left-1/2 -translate-x-1/2 flex items-center gap-0.5 px-2.5 py-1 rounded-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] shadow-lg text-xs whitespace-nowrap">
                        <button
                          onClick={() => moveCurrentSlide(-1)}
                          disabled={safeSlideIdx === 0}
                          className="p-1.5 rounded-full hover:bg-[var(--bg-hover)] disabled:opacity-30 text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                          title="上移当前幻灯片"
                        >
                          <ArrowUp className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={() => moveCurrentSlide(1)}
                          disabled={safeSlideIdx >= totalSlides - 1}
                          className="p-1.5 rounded-full hover:bg-[var(--bg-hover)] disabled:opacity-30 text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                          title="下移当前幻灯片"
                        >
                          <ArrowDown className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={duplicateCurrentSlide}
                          className="p-1.5 rounded-full hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                          title="复制当前幻灯片"
                        >
                          <Copy className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={deleteCurrentSlide}
                          disabled={totalSlides <= 1}
                          className="p-1.5 rounded-full hover:bg-red-500/10 disabled:opacity-30 text-[var(--text-secondary)] hover:text-red-500 cursor-pointer"
                          title="删除当前幻灯片"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>

                        <span className="w-px h-4 bg-[var(--border-subtle)] mx-1" />

                        <button
                          onClick={() =>
                            onChangePptx({
                              ...pptxData,
                              slides: pptxData.slides.map((sl, i) =>
                                i === safeSlideIdx
                                  ? {
                                      ...sl,
                                      bullets: [...sl.bullets, "新增核心要点"],
                                    }
                                  : sl
                              ),
                            })
                          }
                          className="p-1.5 rounded-full hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                          title="添加文本要点"
                        >
                          <Type className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={() =>
                            onChangePptx({
                              ...pptxData,
                              slides: pptxData.slides.map((sl, i) =>
                                i === safeSlideIdx
                                  ? {
                                      ...sl,
                                      bullets: [
                                        ...sl.bullets,
                                        "关键指标 | 当前值 vs 目标值",
                                      ],
                                    }
                                  : sl
                              ),
                            })
                          }
                          className="p-1.5 rounded-full hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                          title="插入数据对比行"
                        >
                          <Table2 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={() => {
                            const curIdx = SLIDE_THEMES.findIndex(
                              (t) =>
                                t.bg.toLowerCase() ===
                                pptxData.theme_bg.toLowerCase()
                            );
                            const nextTheme =
                              SLIDE_THEMES[(curIdx + 1) % SLIDE_THEMES.length];
                            onChangePptx({
                              ...pptxData,
                              theme_bg: nextTheme.bg,
                              theme_accent: nextTheme.accent,
                            });
                          }}
                          className="p-1.5 rounded-full hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                          title="快速轮换 5 套精选主题"
                        >
                          <Square className="w-3.5 h-3.5" />
                        </button>

                        <span className="w-px h-4 bg-[var(--border-subtle)] mx-1" />

                        <button
                          onClick={() => setAskSlideOpen((v) => !v)}
                          className="flex items-center gap-1.5 px-2.5 py-1 rounded-full hover:bg-[var(--bg-hover)] text-[var(--text-primary)] font-medium whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          <MessageCircle className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                          <span>询问 AI</span>
                        </button>
                      </div>
                    )}

                    {/* Cinema Floating HUD Pill in Presenter Mode */}
                    {presenting && (
                      <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-30 flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white/10 hover:bg-white/16 backdrop-blur-md border border-white/15 shadow-2xl text-xs text-white/90 transition-colors">
                        <button
                          type="button"
                          onClick={() =>
                            setActiveSlideIdx((i) => Math.max(0, i - 1))
                          }
                          disabled={safeSlideIdx === 0}
                          className="px-2 py-0.5 rounded-full hover:bg-white/15 disabled:opacity-30 cursor-pointer inline-flex items-center gap-1"
                          title="上一页 (←)"
                        >
                          <ChevronLeft className="w-3.5 h-3.5" />
                          <span>上一页</span>
                        </button>
                        <span className="px-2 font-code text-[11px] text-white/75">
                          {safeSlideIdx + 1} / {totalSlides}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setActiveSlideIdx((i) =>
                              Math.min(totalSlides - 1, i + 1)
                            )
                          }
                          disabled={safeSlideIdx >= totalSlides - 1}
                          className="px-2 py-0.5 rounded-full hover:bg-white/15 disabled:opacity-30 cursor-pointer inline-flex items-center gap-1"
                          title="下一页 (→)"
                        >
                          <span>下一页</span>
                          <ChevronRight className="w-3.5 h-3.5" />
                        </button>
                        <span className="w-px h-3.5 bg-white/20 mx-0.5" />
                        <button
                          type="button"
                          onClick={() => setPresenterNotes((v) => !v)}
                          className={`px-2 py-0.5 rounded-full cursor-pointer transition-colors ${
                            presenterNotes
                              ? "bg-[var(--accent)] text-white"
                              : "hover:bg-white/15 text-white/80"
                          }`}
                          title="显示/隐藏演讲备注 (N)"
                        >
                          备注 (N)
                        </button>
                        <button
                          type="button"
                          onClick={() => setPresenterOverview((v) => !v)}
                          className={`px-2 py-0.5 rounded-full cursor-pointer transition-colors ${
                            presenterOverview
                              ? "bg-[var(--accent)] text-white"
                              : "hover:bg-white/15 text-white/80"
                          }`}
                          title="缩略图总览 (O)"
                        >
                          总览 (O)
                        </button>
                      </div>
                    )}

                    {/* Presenter Floating Speaker Notes Card */}
                    {presenting && presenterNotes && (
                      <div className="fixed right-5 bottom-16 z-30 w-80 max-w-[85vw] p-3.5 rounded-xl bg-[#14161D]/92 backdrop-blur-md border border-white/15 shadow-2xl text-xs text-white/85 space-y-1">
                        <div className="text-[10.5px] font-medium text-white/55">
                          第 {safeSlideIdx + 1} 页 · 演讲备注
                        </div>
                        <div className="leading-relaxed whitespace-pre-wrap">
                          {slide.notes?.trim() || "本页暂无演讲备注。"}
                        </div>
                      </div>
                    )}

                    {/* Presenter Slide Grid Overview Overlay (O) */}
                    {presenting && presenterOverview && (
                      <div
                        onClick={() => setPresenterOverview(false)}
                        className="fixed inset-0 z-40 bg-black/80 backdrop-blur-sm p-10 overflow-y-auto"
                      >
                        <div
                          onClick={(e) => e.stopPropagation()}
                          className="max-w-5xl mx-auto space-y-4"
                        >
                          <div className="flex items-center justify-between text-sm text-white/85">
                            <span className="font-medium">
                              全部幻灯片总览（{totalSlides} 页）
                            </span>
                            <button
                              type="button"
                              onClick={() => setPresenterOverview(false)}
                              className="px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/20 text-xs cursor-pointer"
                            >
                              关闭 (Esc)
                            </button>
                          </div>
                          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3.5">
                            {Array.from({ length: totalSlides }).map((_, idx) => {
                              const sl = pptxData.slides[idx];
                              const svgThumb = pptxData.svg_slides?.[idx];
                              const isActive = idx === safeSlideIdx;
                              return (
                                <button
                                  key={idx}
                                  type="button"
                                  onClick={() => {
                                    setActiveSlideIdx(idx);
                                    setPresenterOverview(false);
                                  }}
                                  className={`group rounded-xl overflow-hidden border text-left transition-all cursor-pointer ${
                                    isActive
                                      ? "border-[var(--accent)] ring-2 ring-[var(--accent)]/50"
                                      : "border-white/15 hover:border-white/40"
                                  }`}
                                >
                                  <div className="aspect-[16/9] w-full bg-[#0E1117] overflow-hidden [&_svg]:w-full [&_svg]:h-full [&_svg]:block">
                                    {svgThumb ? (
                                      <div
                                        className="w-full h-full"
                                        dangerouslySetInnerHTML={{
                                          __html: svgThumb,
                                        }}
                                      />
                                    ) : (
                                      <div
                                        style={{
                                          background:
                                            pptxData.theme_bg || "#0F1117",
                                        }}
                                        className="w-full h-full p-2.5 text-[10px] font-semibold text-white/90"
                                      >
                                        {sl?.title || `第 ${idx + 1} 页`}
                                      </div>
                                    )}
                                  </div>
                                  <div className="px-2.5 py-1.5 bg-[#151821] text-[11px] text-white/80 truncate">
                                    {idx + 1}. {sl?.title || `第 ${idx + 1} 页`}
                                  </div>
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Collapsible Speaker Notes Drawer */}
                  {!presenting && showSpeakerNotes && (
                    <div className="h-28 shrink-0 border-t border-[var(--border-subtle)] bg-[var(--bg-main)] px-4 py-2 flex flex-col gap-1">
                      <div className="flex items-center justify-between text-[11px] text-[var(--text-secondary)]">
                        <span className="font-medium flex items-center gap-1.5">
                          <StickyNote className="w-3.5 h-3.5 text-[var(--accent)]" />
                          第 {safeSlideIdx + 1} 页 · 演讲备注
                        </span>
                        <button
                          onClick={() => setShowSpeakerNotes(false)}
                          className="text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                        >
                          收起
                        </button>
                      </div>
                      <textarea
                        value={slide.notes ?? ""}
                        onChange={(e) => {
                          const val = e.target.value;
                          onChangePptx({
                            ...pptxData,
                            slides: pptxData.slides.map((sl, i) =>
                              i === safeSlideIdx ? { ...sl, notes: val } : sl
                            ),
                          });
                        }}
                        placeholder="在此记录本页的口播讲稿、数据来源或演示节奏提示..."
                        className="flex-1 w-full text-xs leading-relaxed bg-transparent outline-none resize-none text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
                      />
                    </div>
                  )}
                </div>
              </div>
              )}
            </div>
          );
        })()}
    </div>
  );
});
