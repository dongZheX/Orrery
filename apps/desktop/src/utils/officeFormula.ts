export interface SheetCellStyle {
  bold?: boolean;
  italic?: boolean;
  align?: "left" | "center" | "right";
  bg?: string;
  fg?: string;
  num_fmt?:
    | "general"
    | "number"
    | "integer"
    | "currency_cny"
    | "currency_usd"
    | "percent"
    | "date";
}

export interface SheetChartSpec {
  kind: "bar" | "line" | "pie";
  title: string;
  label_col: number;
  value_cols: number[];
  start_row?: number;
  end_row?: number;
}

export interface SheetModel {
  name: string;
  rows: string[][];
  styles?: Record<string, SheetCellStyle>;
  col_widths?: number[];
  freeze_header?: boolean;
  chart?: SheetChartSpec | null;
}

export interface WorkbookModel {
  title: string;
  sheets: SheetModel[];
}

export function colLetter(idx: number): string {
  let s = "";
  let n = idx + 1;
  while (n > 0) {
    const rem = (n - 1) % 26;
    s = String.fromCharCode(65 + rem) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

export function colIndex(col: string): number {
  return (
    col
      .toUpperCase()
      .split("")
      .reduce((acc, ch) => acc * 26 + (ch.charCodeAt(0) - 64), 0) - 1
  );
}

export function cellKey(r: number, c: number): string {
  return `${colLetter(c)}${r + 1}`;
}

export function formatRangeLabel(
  r1: number,
  c1: number,
  r2: number,
  c2: number
): string {
  const loR = Math.min(r1, r2);
  const hiR = Math.max(r1, r2);
  const loC = Math.min(c1, c2);
  const hiC = Math.max(c1, c2);
  if (loR === hiR && loC === hiC) return cellKey(loR, loC);
  return `${cellKey(loR, loC)}:${cellKey(hiR, hiC)}`;
}

export function resolveEffectiveCellStyle(
  sheet: SheetModel,
  r: number,
  c: number
): SheetCellStyle | undefined {
  const styles = sheet.styles;
  if (!styles) return undefined;
  const colSt = styles[`col:${colLetter(c)}`];
  const rowSt = styles[`row:${r}`];
  const cellSt = styles[cellKey(r, c)];
  if (!colSt && !rowSt && !cellSt) return undefined;
  return { ...colSt, ...rowSt, ...cellSt };
}

export function formatCellDisplayValue(
  rawDisplay: string,
  style?: SheetCellStyle
): string {
  if (!rawDisplay || rawDisplay.startsWith("#")) return rawDisplay;
  const fmt = style?.num_fmt;
  if (!fmt || fmt === "general" || fmt === "date") return rawDisplay;

  const cleaned = rawDisplay.replace(/[,¥$%]/g, "").trim();
  const num = Number(cleaned);
  if (!cleaned || !Number.isFinite(num)) return rawDisplay;

  switch (fmt) {
    case "currency_cny":
      return `¥${num.toLocaleString("zh-CN", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      })}`;
    case "currency_usd":
      return `$${num.toLocaleString("en-US", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      })}`;
    case "percent": {
      const pct = rawDisplay.trim().endsWith("%") ? num : num * 100;
      return `${pct.toFixed(1)}%`;
    }
    case "number":
      return num.toLocaleString("zh-CN", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      });
    case "integer":
      return Math.round(num).toLocaleString("zh-CN");
    default:
      return rawDisplay;
  }
}

function splitTopLevelArgs(input: string): string[] {
  const args: string[] = [];
  let cur = "";
  let depth = 0;
  let inQuote = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === '"') {
      inQuote = !inQuote;
      cur += ch;
    } else if (!inQuote && ch === "(") {
      depth++;
      cur += ch;
    } else if (!inQuote && ch === ")") {
      depth = Math.max(0, depth - 1);
      cur += ch;
    } else if (!inQuote && depth === 0 && ch === ",") {
      args.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  if (cur.trim().length > 0 || args.length > 0) {
    args.push(cur.trim());
  }
  return args;
}

function parseNumericLoose(val: string): number | null {
  const t = val.trim();
  if (!t) return null;
  if (t.endsWith("%")) {
    const n = Number(t.slice(0, -1).replace(/,/g, ""));
    return Number.isFinite(n) ? n / 100 : null;
  }
  const cleaned = t.replace(/^[¥$]\s*/, "").replace(/,/g, "");
  const n = Number(cleaned);
  return cleaned.length > 0 && Number.isFinite(n) ? n : null;
}

function formatNumberClean(n: number): string {
  if (!Number.isFinite(n)) return "#DIV/0!";
  if (Math.abs(n) < 1e-12) return "0";
  if (Number.isInteger(n)) return String(n);
  return Number(n.toFixed(4)).toString();
}

function matchesCriteria(cellVal: string, criteriaRaw: string): boolean {
  const crit = criteriaRaw.trim().replace(/^"(.*)"$/, "$1");
  const m = crit.match(/^(>=|<=|<>|!=|>|<|=)(.*)$/);
  if (m) {
    const op = m[1];
    const rhs = m[2].trim();
    const ln = parseNumericLoose(cellVal);
    const rn = parseNumericLoose(rhs);
    if (ln !== null && rn !== null) {
      if (op === ">=") return ln >= rn;
      if (op === "<=") return ln <= rn;
      if (op === ">") return ln > rn;
      if (op === "<") return ln < rn;
      if (op === "=") return Math.abs(ln - rn) < 1e-9;
      return Math.abs(ln - rn) >= 1e-9;
    }
    const ls = cellVal.trim().toLowerCase();
    const rs = rhs.toLowerCase();
    if (op === "=") return ls === rs;
    if (op === "<>" || op === "!=") return ls !== rs;
    if (op === ">") return ls > rs;
    if (op === "<") return ls < rs;
    if (op === ">=") return ls >= rs;
    return ls <= rs;
  }
  const ln = parseNumericLoose(cellVal);
  const rn = parseNumericLoose(crit);
  if (ln !== null && rn !== null) return Math.abs(ln - rn) < 1e-9;
  return cellVal.trim().toLowerCase() === crit.toLowerCase();
}

function evaluateArithmetic(expr: string): number {
  let pos = 0;
  const len = expr.length;
  const skipWs = () => {
    while (pos < len && /\s/.test(expr[pos])) pos++;
  };
  const parseExpr = (): number => {
    let left = parseTerm();
    for (;;) {
      skipWs();
      const ch = expr[pos];
      if (ch === "+" || ch === "-") {
        pos++;
        const right = parseTerm();
        left = ch === "+" ? left + right : left - right;
      } else break;
    }
    return left;
  };
  const parseTerm = (): number => {
    let left = parsePower();
    for (;;) {
      skipWs();
      const ch = expr[pos];
      if (ch === "*" || ch === "/") {
        pos++;
        const right = parsePower();
        left = ch === "*" ? left * right : left / right;
      } else break;
    }
    return left;
  };
  const parsePower = (): number => {
    let left = parseUnary();
    skipWs();
    if (expr[pos] === "^") {
      pos++;
      const right = parsePower();
      left = Math.pow(left, right);
    }
    return left;
  };
  const parseUnary = (): number => {
    skipWs();
    if (expr[pos] === "+") {
      pos++;
      return parseUnary();
    }
    if (expr[pos] === "-") {
      pos++;
      return -parseUnary();
    }
    return parsePrimary();
  };
  const parsePrimary = (): number => {
    skipWs();
    if (expr[pos] === "(") {
      pos++;
      const val = parseExpr();
      skipWs();
      if (expr[pos] !== ")") throw new Error("Unclosed paren");
      pos++;
      return val;
    }
    const start = pos;
    let hasDigit = false;
    while (pos < len && expr[pos] >= "0" && expr[pos] <= "9") {
      hasDigit = true;
      pos++;
    }
    if (expr[pos] === ".") {
      pos++;
      while (pos < len && expr[pos] >= "0" && expr[pos] <= "9") {
        hasDigit = true;
        pos++;
      }
    }
    if (!hasDigit) throw new Error(`Unexpected token at ${pos}`);
    if (expr[pos] === "e" || expr[pos] === "E") {
      const expStart = pos;
      pos++;
      if (expr[pos] === "+" || expr[pos] === "-") pos++;
      let hasExp = false;
      while (pos < len && expr[pos] >= "0" && expr[pos] <= "9") {
        hasExp = true;
        pos++;
      }
      if (!hasExp) pos = expStart;
    }
    let num = Number(expr.slice(start, pos));
    if (expr[pos] === "%") {
      pos++;
      num = num / 100;
    }
    if (Number.isNaN(num)) throw new Error("NaN");
    return num;
  };
  const result = parseExpr();
  skipWs();
  if (pos !== len) throw new Error("Trailing token");
  return result;
}

/**
 * Full multi-sheet Excel formula engine supporting SUM, AVERAGE, MIN, MAX, COUNT, COUNTA,
 * MEDIAN, PRODUCT, ROUND, FLOOR, CEIL, ABS, SQRT, POWER, MOD, IF, IFERROR, SUMIF, COUNTIF,
 * AVERAGEIF, VLOOKUP, CONCAT, LEN, UPPER, LOWER, TRIM, LEFT, RIGHT, TODAY, NOW,
 * comparisons, string concatenation (&), percentages (%), and cross-sheet refs (Sheet2!B2).
 */
export function evalSheetFormula(
  raw: string,
  allSheets: SheetModel[],
  activeSheetIdx: number,
  depth = 0,
  visited: Set<string> = new Set()
): string {
  if (!raw.startsWith("=")) return raw;
  if (depth > 16) return "#CIRC!";

  const findSheet = (sheetNameRaw?: string): { idx: number; rows: string[][] } => {
    if (!sheetNameRaw) {
      return {
        idx: activeSheetIdx,
        rows: allSheets[activeSheetIdx]?.rows ?? [],
      };
    }
    const clean = sheetNameRaw.trim().replace(/^'(.*)'$/, "$1");
    const found = allSheets.findIndex(
      (s) => s.name.toLowerCase() === clean.toLowerCase()
    );
    if (found >= 0) return { idx: found, rows: allSheets[found].rows };
    return { idx: activeSheetIdx, rows: [] };
  };

  const resolveCell = (sIdx: number, ci: number, ri: number): string => {
    const key = `${sIdx}:${ci}:${ri}`;
    if (visited.has(key)) return "#CIRC!";
    const nextVisited = new Set(visited);
    nextVisited.add(key);
    const cellRaw = allSheets[sIdx]?.rows[ri]?.[ci] ?? "";
    return cellRaw.startsWith("=")
      ? evalSheetFormula(cellRaw, allSheets, sIdx, depth + 1, nextVisited)
      : cellRaw;
  };

  const resolveRangeMatrix = (
    token: string
  ): { values: string[][]; error?: string } | null => {
    const m = token
      .trim()
      .match(/^(?:(?:'([^']+)'|([^!'",\s()]+))!)?\$?([A-Z]+)\$?(\d+):\$?([A-Z]+)\$?(\d+)$/i);
    if (!m) return null;
    const sheetInfo = findSheet(m[1] ?? m[2]);
    const c1 = colIndex(m[3]);
    const r1 = parseInt(m[4], 10) - 1;
    const c2 = colIndex(m[5]);
    const r2 = parseInt(m[6], 10) - 1;
    const values: string[][] = [];
    for (let r = Math.min(r1, r2); r <= Math.max(r1, r2); r++) {
      const rowVals: string[] = [];
      for (let c = Math.min(c1, c2); c <= Math.max(c1, c2); c++) {
        const v = resolveCell(sheetInfo.idx, c, r);
        if (v === "#CIRC!") return { values: [], error: "#CIRC!" };
        rowVals.push(v);
      }
      values.push(rowVals);
    }
    return { values };
  };

  const evalSubExpr = (sub: string): string => {
    const trimmed = sub.trim();
    if (!trimmed) return "";
    if (/^"(?:[^"\\]|\\.)*"$/.test(trimmed)) {
      return trimmed.slice(1, -1).replace(/\\"/g, '"');
    }
    return evalSheetFormula(
      `=${trimmed}`,
      allSheets,
      activeSheetIdx,
      depth + 1,
      visited
    );
  };

  const collectArgValues = (args: string[]): { raw: string[]; nums: number[]; error?: string } => {
    const rawVals: string[] = [];
    const nums: number[] = [];
    for (const arg of args) {
      if (!arg) continue;
      const rm = resolveRangeMatrix(arg);
      if (rm) {
        if (rm.error) return { raw: [], nums: [], error: rm.error };
        for (const r of rm.values) {
          for (const v of r) {
            rawVals.push(v);
            const n = parseNumericLoose(v);
            if (n !== null) nums.push(n);
          }
        }
      } else {
        const v = evalSubExpr(arg);
        if (v === "#CIRC!") return { raw: [], nums: [], error: "#CIRC!" };
        rawVals.push(v);
        const n = parseNumericLoose(v);
        if (n !== null) nums.push(n);
      }
    }
    return { raw: rawVals, nums };
  };

  const evalCondition = (condRaw: string): boolean => {
    const trimmed = condRaw.trim();
    const upper = trimmed.toUpperCase();
    if (upper === "TRUE") return true;
    if (upper === "FALSE") return false;
    // Find top-level comparison operator
    const ops = [">=", "<=", "<>", "!=", "=", ">", "<"];
    let depthP = 0;
    let inQ = false;
    for (let i = 0; i < trimmed.length; i++) {
      const ch = trimmed[i];
      if (ch === '"') inQ = !inQ;
      else if (!inQ && ch === "(") depthP++;
      else if (!inQ && ch === ")") depthP--;
      else if (!inQ && depthP === 0) {
        for (const op of ops) {
          if (trimmed.startsWith(op, i)) {
            const left = evalSubExpr(trimmed.slice(0, i));
            const right = evalSubExpr(trimmed.slice(i + op.length));
            const ln = parseNumericLoose(left);
            const rn = parseNumericLoose(right);
            if (ln !== null && rn !== null) {
              if (op === ">=") return ln >= rn;
              if (op === "<=") return ln <= rn;
              if (op === ">") return ln > rn;
              if (op === "<") return ln < rn;
              if (op === "=") return Math.abs(ln - rn) < 1e-9;
              return Math.abs(ln - rn) >= 1e-9;
            }
            const ls = left.trim().toLowerCase();
            const rs = right.trim().toLowerCase();
            if (op === "=") return ls === rs;
            if (op === "<>" || op === "!=") return ls !== rs;
            if (op === ">") return ls > rs;
            if (op === "<") return ls < rs;
            if (op === ">=") return ls >= rs;
            return ls <= rs;
          }
        }
      }
    }
    const val = evalSubExpr(trimmed);
    if (val.toUpperCase() === "TRUE") return true;
    if (val.toUpperCase() === "FALSE" || val === "" || val === "0") return false;
    const n = parseNumericLoose(val);
    return n !== null ? n !== 0 : true;
  };

  const evalFunctionCall = (fnName: string, argsRaw: string): string => {
    const fn = fnName.toUpperCase();
    const args = splitTopLevelArgs(argsRaw);

    if (fn === "IF") {
      if (args.length < 2) return "#ERR";
      const ok = evalCondition(args[0]);
      return ok ? evalSubExpr(args[1]) : args[2] !== undefined ? evalSubExpr(args[2]) : "FALSE";
    }
    if (fn === "IFERROR") {
      if (args.length < 2) return "#ERR";
      const res = evalSubExpr(args[0]);
      return res.startsWith("#") ? evalSubExpr(args[1]) : res;
    }
    if (fn === "AND") {
      return args.every((a) => evalCondition(a)) ? "TRUE" : "FALSE";
    }
    if (fn === "OR") {
      return args.some((a) => evalCondition(a)) ? "TRUE" : "FALSE";
    }
    if (fn === "NOT") {
      return evalCondition(args[0] ?? "") ? "FALSE" : "TRUE";
    }
    if (fn === "TODAY") {
      return new Date().toISOString().slice(0, 10);
    }
    if (fn === "NOW") {
      return new Date().toISOString().slice(0, 16).replace("T", " ");
    }
    if (fn === "COUNTIF" || fn === "SUMIF" || fn === "AVERAGEIF") {
      if (args.length < 2) return "#ERR";
      const rangeMat = resolveRangeMatrix(args[0]);
      if (!rangeMat) return "#ERR";
      if (rangeMat.error) return rangeMat.error;
      const crit = evalSubExpr(args[1]);
      const sumMat = args[2] ? resolveRangeMatrix(args[2]) : rangeMat;
      if (!sumMat) return "#ERR";
      if (sumMat.error) return sumMat.error;
      const flatRange = rangeMat.values.flat();
      const flatSum = sumMat.values.flat();
      let count = 0;
      let sum = 0;
      for (let i = 0; i < flatRange.length; i++) {
        if (matchesCriteria(flatRange[i], crit)) {
          count++;
          const n = parseNumericLoose(flatSum[i] ?? "");
          if (n !== null) sum += n;
        }
      }
      if (fn === "COUNTIF") return String(count);
      if (fn === "SUMIF") return formatNumberClean(sum);
      return count === 0 ? "#DIV/0!" : formatNumberClean(sum / count);
    }
    if (fn === "VLOOKUP") {
      if (args.length < 3) return "#ERR";
      const lookupVal = evalSubExpr(args[0]).trim();
      const table = resolveRangeMatrix(args[1]);
      if (!table) return "#ERR";
      if (table.error) return table.error;
      const colNum = Math.floor(Number(evalSubExpr(args[2])));
      if (!Number.isFinite(colNum) || colNum < 1) return "#ERR";
      for (const row of table.values) {
        if (matchesCriteria(row[0] ?? "", lookupVal)) {
          return row[colNum - 1] ?? "";
        }
      }
      return "#N/A";
    }
    if (fn === "CONCAT" || fn === "CONCATENATE") {
      const { raw: vals, error } = collectArgValues(args);
      if (error) return error;
      return vals.join("");
    }
    if (fn === "LEN") return String(evalSubExpr(args[0] ?? "").length);
    if (fn === "UPPER") return evalSubExpr(args[0] ?? "").toUpperCase();
    if (fn === "LOWER") return evalSubExpr(args[0] ?? "").toLowerCase();
    if (fn === "TRIM") return evalSubExpr(args[0] ?? "").trim();
    if (fn === "LEFT") {
      const s = evalSubExpr(args[0] ?? "");
      const n = Math.max(0, Math.floor(Number(evalSubExpr(args[1] ?? "1"))));
      return s.slice(0, n);
    }
    if (fn === "RIGHT") {
      const s = evalSubExpr(args[0] ?? "");
      const n = Math.max(0, Math.floor(Number(evalSubExpr(args[1] ?? "1"))));
      return n === 0 ? "" : s.slice(-n);
    }

    const { raw: rawVals, nums, error } = collectArgValues(args);
    if (error) return error;

    switch (fn) {
      case "COUNT":
        return String(nums.length);
      case "COUNTA":
        return String(rawVals.filter((v) => v.trim() !== "").length);
      case "SUM":
        return formatNumberClean(nums.reduce((a, b) => a + b, 0));
      case "AVERAGE":
      case "AVG":
        return nums.length === 0
          ? "0"
          : formatNumberClean(nums.reduce((a, b) => a + b, 0) / nums.length);
      case "MIN":
        return nums.length === 0 ? "0" : formatNumberClean(Math.min(...nums));
      case "MAX":
        return nums.length === 0 ? "0" : formatNumberClean(Math.max(...nums));
      case "MEDIAN": {
        if (nums.length === 0) return "0";
        const sorted = [...nums].sort((a, b) => a - b);
        const mid = Math.floor(sorted.length / 2);
        const val =
          sorted.length % 2 === 0
            ? (sorted[mid - 1] + sorted[mid]) / 2
            : sorted[mid];
        return formatNumberClean(val);
      }
      case "PRODUCT":
        return nums.length === 0
          ? "0"
          : formatNumberClean(nums.reduce((a, b) => a * b, 1));
      case "ABS":
        return nums[0] === undefined ? "#ERR" : formatNumberClean(Math.abs(nums[0]));
      case "SQRT":
        return nums[0] === undefined || nums[0] < 0
          ? "#ERR"
          : formatNumberClean(Math.sqrt(nums[0]));
      case "INT":
      case "FLOOR":
        return nums[0] === undefined ? "#ERR" : String(Math.floor(nums[0]));
      case "CEIL":
      case "CEILING":
        return nums[0] === undefined ? "#ERR" : String(Math.ceil(nums[0]));
      case "ROUND": {
        if (nums[0] === undefined) return "#ERR";
        const digits = Math.floor(nums[1] ?? 0);
        const factor = Math.pow(10, digits);
        return formatNumberClean(Math.round(nums[0] * factor) / factor);
      }
      case "POWER":
        return nums.length < 2
          ? "#ERR"
          : formatNumberClean(Math.pow(nums[0], nums[1]));
      case "MOD":
        return nums.length < 2 || nums[1] === 0
          ? "#DIV/0!"
          : formatNumberClean(nums[0] % nums[1]);
      default:
        return "#NAME?";
    }
  };

  try {
    let expr = raw.slice(1).trim();
    if (!expr) return "";

    // Direct top-level single function call (preserves text return values like IF/CONCAT/VLOOKUP)
    const topFnMatch = expr.match(/^([A-Z_][A-Z0-9_]*)\(([\s\S]*)\)$/i);
    if (topFnMatch) {
      // Ensure the opening '(' matches the very last ')'
      let depthP = 0;
      let inQ = false;
      let wrapsWhole = true;
      const openIdx = expr.indexOf("(");
      for (let i = openIdx; i < expr.length; i++) {
        const ch = expr[i];
        if (ch === '"') inQ = !inQ;
        else if (!inQ && ch === "(") depthP++;
        else if (!inQ && ch === ")") {
          depthP--;
          if (depthP === 0 && i < expr.length - 1) {
            wrapsWhole = false;
            break;
          }
        }
      }
      if (wrapsWhole) {
        return evalFunctionCall(topFnMatch[1], topFnMatch[2]);
      }
    }

    // String concatenation with `&` at top level
    let hasTopAmp = false;
    {
      let depthP = 0;
      let inQ = false;
      for (let i = 0; i < expr.length; i++) {
        if (expr[i] === '"') inQ = !inQ;
        else if (!inQ && expr[i] === "(") depthP++;
        else if (!inQ && expr[i] === ")") depthP--;
        else if (!inQ && depthP === 0 && expr[i] === "&") {
          hasTopAmp = true;
          break;
        }
      }
    }
    if (hasTopAmp) {
      const parts: string[] = [];
      let cur = "";
      let depthP = 0;
      let inQ = false;
      for (let i = 0; i < expr.length; i++) {
        const ch = expr[i];
        if (ch === '"') {
          inQ = !inQ;
          cur += ch;
        } else if (!inQ && ch === "(") {
          depthP++;
          cur += ch;
        } else if (!inQ && ch === ")") {
          depthP--;
          cur += ch;
        } else if (!inQ && depthP === 0 && ch === "&") {
          parts.push(evalSubExpr(cur));
          cur = "";
        } else {
          cur += ch;
        }
      }
      parts.push(evalSubExpr(cur));
      return parts.join("");
    }

    // Evaluate nested function calls bottom-up
    for (let guard = 0; guard < 12; guard++) {
      let replaced = false;
      expr = expr.replace(
        /\b([A-Z_][A-Z0-9_]*)\(([^()]*)\)/gi,
        (_, fnName: string, inner: string) => {
          replaced = true;
          const res = evalFunctionCall(fnName, inner);
          const n = parseNumericLoose(res);
          return n !== null ? `(${n})` : res;
        }
      );
      if (!replaced) break;
    }

    if (expr.includes("#CIRC!")) return "#CIRC!";
    if (expr.includes("#DIV/0!")) return "#DIV/0!";
    if (expr.includes("#N/A")) return "#N/A";
    if (expr.includes("#NAME?")) return "#NAME?";

    // Replace cross-sheet and local cell references
    let sawCirc = false;
    expr = expr.replace(
      /(?:(?:'([^']+)'|([^!'",\s()+\-*/^=<>]+))!)?\$?([A-Z]+)\$?(\d+)\b/gi,
      (_, qSheet: string | undefined, pSheet: string | undefined, col: string, row: string) => {
        const sheetInfo = findSheet(qSheet ?? pSheet);
        const val = resolveCell(sheetInfo.idx, colIndex(col), parseInt(row, 10) - 1);
        if (val === "#CIRC!") {
          sawCirc = true;
          return "0";
        }
        const n = parseNumericLoose(val);
        return n !== null ? `(${n})` : "0";
      }
    );
    if (sawCirc) return "#CIRC!";

    if (!/^[0-9eE+\-*/^%().\s]+$/.test(expr)) {
      // Single string literal fallback
      if (/^"(?:[^"\\]|\\.)*"$/.test(expr.trim())) {
        return expr.trim().slice(1, -1);
      }
      return "#ERR";
    }

    const result = evaluateArithmetic(expr);
    if (!Number.isFinite(result)) return "#DIV/0!";
    return formatNumberClean(result);
  } catch {
    return "#ERR";
  }
}

export interface SelectionStats {
  count: number;
  numericCount: number;
  sum: number;
  avg: number;
  min: number;
  max: number;
}

export function computeSelectionStats(
  matrix: string[][],
  r1: number,
  c1: number,
  r2: number,
  c2: number
): SelectionStats {
  const loR = Math.min(r1, r2);
  const hiR = Math.max(r1, r2);
  const loC = Math.min(c1, c2);
  const hiC = Math.max(c1, c2);
  let count = 0;
  const nums: number[] = [];
  for (let r = loR; r <= hiR; r++) {
    for (let c = loC; c <= hiC; c++) {
      const v = (matrix[r]?.[c] ?? "").trim();
      if (v) count++;
      const n = parseNumericLoose(v);
      if (n !== null) nums.push(n);
    }
  }
  const sum = nums.reduce((a, b) => a + b, 0);
  return {
    count,
    numericCount: nums.length,
    sum,
    avg: nums.length > 0 ? sum / nums.length : 0,
    min: nums.length > 0 ? Math.min(...nums) : 0,
    max: nums.length > 0 ? Math.max(...nums) : 0,
  };
}

export function parseTsvClipboard(text: string): string[][] {
  return text
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .split("\n")
    .filter((line, idx, arr) => !(idx === arr.length - 1 && line === ""))
    .map((line) => line.split("\t"));
}

export function serializeRangeTsv(
  matrix: string[][],
  r1: number,
  c1: number,
  r2: number,
  c2: number
): string {
  const loR = Math.min(r1, r2);
  const hiR = Math.max(r1, r2);
  const loC = Math.min(c1, c2);
  const hiC = Math.max(c1, c2);
  const lines: string[] = [];
  for (let r = loR; r <= hiR; r++) {
    const cells: string[] = [];
    for (let c = loC; c <= hiC; c++) {
      cells.push(matrix[r]?.[c] ?? "");
    }
    lines.push(cells.join("\t"));
  }
  return lines.join("\n");
}
