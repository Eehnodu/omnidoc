/** 데이터 탭 도구: 유효성 검사 판정 · 잘못된 데이터 표시 · 부분합 · 고급 필터 · 빠른 채우기 · 통합 */
import { DefinedName, Range, Sheet, Validation, Workbook } from "../../../types/sheet";
import { Calc, cellName, deriveStyle, extent, getCell, insertDelete, parseInput, putCell, recalc, setInput, updateSheet } from "./model";
import { isErr, Scalar } from "./formula/eval";
import { colLetters, quoteSheet } from "./formula/parse";
import { moveFormula } from "./formula/shift";
import { shownText } from "./data";
import { parseRef } from "./chart";

// ───────── 데이터 유효성 판정 ─────────

/** 유효성 수식(formula1 · formula2)을 이 칸 기준으로 계산한 값 */
function ruleValue(calc: Calc, v: Validation, s: number, r: number, c: number, f?: string): Scalar {
  if (f === undefined || f.trim() === "") return null;
  const base = v.ranges[0];
  const text = f.trim().replace(/^=/, "");
  const moved = base ? moveFormula(text, r - base.r1, c - base.c1) : text;
  const lit = parseInput(text).value;
  if (!/[A-Za-z(]/.test(text) && lit.t === "number") return lit.v;
  return calc.formula(moved, s, r, c);
}

/** 목록 유효성의 항목들 ("가,나,다" 또는 범위 · 이름 · 수식) */
export function validationList(wb: Workbook, calc: Calc, s: number, v: Validation, r: number, c: number): string[] {
  const src = (v.source ?? "").trim();
  if (!src) return [];
  if (src.startsWith('"')) return src.replace(/^"|"$/g, "").split(",").map((x) => x.trim()).filter(Boolean);
  const base = v.ranges[0];
  const moved = base ? moveFormula(src.replace(/^=/, ""), r - base.r1, c - base.c1) : src;
  // 이름이면 그 정의로
  const def = wb.definedNames?.find((d) => d.name.toLowerCase() === moved.toLowerCase());
  const ref = parseRef(wb, def ? def.value : moved.includes("!") ? moved : `${quoteSheet(wb.sheets[s].name)}!${moved}`);
  if (!ref) return [];
  const out: string[] = [];
  for (let rr = ref.range.r1; rr <= ref.range.r2 && out.length < 1000; rr++)
    for (let cc = ref.range.c1; cc <= ref.range.c2; cc++) {
      const x = calc.cell(ref.sheet, rr, cc);
      if (x !== null && x !== "") out.push(isErr(x) ? x.e : String(x));
    }
  return out;
}

/** 값 text 가 유효성 규칙을 지키는지 (수식 "=…" 은 따지지 않는다) */
export function passesValidation(wb: Workbook, s: number, r: number, c: number, v: Validation, text: string, calc = new Calc(wb)): boolean {
  if (["none", "any"].includes(v.kind)) return true;
  // 칸 비우기는 늘 된다 (Excel 도 지우기는 막지 않는다)
  if (text === "") return true;
  if (v.kind === "custom") {
    // 사용자 지정: 그 값을 넣었다고 치고 수식이 TRUE 인지
    const trial = setInput(wb, s, r, c, text);
    const res = ruleValue(new Calc(trial), v, s, r, c, v.source);
    return res === true || (typeof res === "number" && res !== 0);
  }
  if (v.kind === "list") {
    const opts = validationList(wb, calc, s, v, r, c);
    return !opts.length || opts.some((o) => o.toLowerCase() === text.trim().toLowerCase());
  }
  let x: number;
  if (v.kind === "textLength") x = text.length;
  else {
    const p = parseInput(text).value;
    if (p.t !== "number") return false;
    x = p.v;
    if (v.kind === "whole" && !Number.isInteger(x)) return false;
    if (v.kind === "time" && (x < 0 || x >= 1) && !Number.isInteger(x) && x > 1) return false;
  }
  const num = (f?: string) => {
    const val = ruleValue(calc, v, s, r, c, f);
    return typeof val === "number" ? val : typeof val === "string" && val.trim() !== "" && !isNaN(Number(val)) ? Number(val) : NaN;
  };
  const a = num(v.source);
  const b = num(v.formula2);
  if (isNaN(a)) return true;
  switch (v.operator ?? "between") {
    case "between":
      return x >= a && (isNaN(b) || x <= b);
    case "notBetween":
      return x < a || (!isNaN(b) && x > b);
    case "equal":
      return x === a;
    case "notEqual":
      return x !== a;
    case "greaterThan":
      return x > a;
    case "lessThan":
      return x < a;
    case "greaterThanOrEqual":
      return x >= a;
    case "lessThanOrEqual":
      return x <= a;
  }
  return true;
}

/** 잘못된 데이터 표시: 유효성 규칙에 맞지 않는 값이 든 칸들 */
export function invalidCells(wb: Workbook, s: number, limit = 255): { r: number; c: number }[] {
  const sheet = wb.sheets[s];
  const calc = new Calc(wb);
  const out: { r: number; c: number }[] = [];
  for (const v of sheet.validations ?? []) {
    if (["none", "any"].includes(v.kind)) continue;
    for (const rg of v.ranges)
      for (const row of sheet.rows) {
        if (row.index < rg.r1 || row.index > rg.r2) continue;
        for (const cell of row.cells) {
          if (cell.col < rg.c1 || cell.col > rg.c2 || cell.value.t === "empty") continue;
          const text = cell.value.t === "number" ? String(cell.value.v) : cell.value.t === "bool" ? (cell.value.v ? "TRUE" : "FALSE") : String(cell.value.v);
          if (!passesValidation(wb, s, row.index, cell.col, v, text, calc)) out.push({ r: row.index, c: cell.col });
          if (out.length >= limit) return out;
        }
      }
  }
  return out;
}

// ───────── 부분합 ─────────

export const SUBTOTAL_FUNCS: { code: number; label: string; row: string; grand: string }[] = [
  { code: 9, label: "합계", row: "요약", grand: "총합계" },
  { code: 3, label: "개수", row: "개수", grand: "전체 개수" },
  { code: 1, label: "평균", row: "평균", grand: "전체 평균" },
  { code: 4, label: "최대", row: "최대", grand: "전체 최대값" },
  { code: 5, label: "최소", row: "최소", grand: "전체 최소값" },
  { code: 6, label: "곱", row: "곱", grand: "전체 곱" },
  { code: 2, label: "숫자 개수", row: "개수", grand: "전체 개수" },
  { code: 7, label: "표본 표준 편차", row: "표준 편차", grand: "전체 표준 편차" },
  { code: 8, label: "표준 편차", row: "표준 편차", grand: "전체 표준 편차" },
  { code: 10, label: "표본 분산", row: "분산", grand: "전체 분산" },
  { code: 11, label: "분산", row: "분산", grand: "전체 분산" },
];

export interface SubtotalOptions {
  /** 그룹화할 열 (시트 열 번호) */
  groupCol: number;
  code: number;
  /** 계산할 열들 */
  cols: number[];
  replace: boolean;
  pageBreaks: boolean;
  /** 요약을 데이터 아래에 (아니면 위에) */
  below: boolean;
}

const isSubtotalRow = (sheet: Sheet, r: number) => !!sheet.rows.find((x) => x.index === r)?.cells.some((c) => c.formula && /^SUBTOTAL\(/i.test(c.formula));

/** 부분합 모두 제거: SUBTOTAL 수식이 든 행을 지우고 윤곽을 없앤다 */
export function removeSubtotals(wb: Workbook, s: number, rg: Range): { wb: Workbook; range: Range } {
  let book = wb;
  let r2 = rg.r2;
  for (let r = rg.r2; r > rg.r1; r--) {
    if (isSubtotalRow(book.sheets[s], r)) {
      book = insertDelete(book, s, true, r, -1);
      r2--;
    }
  }
  book = updateSheet(book, s, (sh) => ({
    ...sh,
    rows: sh.rows.map((row) => (row.index >= rg.r1 && row.index <= r2 && (row.outline || row.collapsed || row.hidden) ? { ...row, outline: undefined, collapsed: undefined, hidden: false } : row)),
    rowBreaks: sh.rowBreaks?.filter((b) => b <= rg.r1 || b > r2 + 1),
    breaksEdited: true,
  }));
  return { wb: recalc(book), range: { ...rg, r2 } };
}

/** 데이터 › 부분합 (rg: 머리글 행을 포함한 목록) */
export function addSubtotals(wb: Workbook, s: number, input: Range, o: SubtotalOptions): { wb: Workbook; range: Range } {
  let book = wb;
  let rg = { ...input, r2: Math.min(input.r2, extent(wb.sheets[s]).rows - 1) };
  if (o.replace) {
    const out = removeSubtotals(book, s, rg);
    book = out.wb;
    rg = out.range;
  }
  const fn = SUBTOTAL_FUNCS.find((f) => f.code === o.code) ?? SUBTOTAL_FUNCS[0];
  const sheet = book.sheets[s];
  // 그룹 (부분합 행은 건너뛴다)
  const groups: { a: number; b: number; key: string }[] = [];
  for (let r = rg.r1 + 1; r <= rg.r2; r++) {
    if (isSubtotalRow(sheet, r)) continue;
    const key = shownText(book, sheet, r, o.groupCol);
    const last = groups[groups.length - 1];
    if (last && last.key === key && last.b === r - 1) last.b = r;
    else groups.push({ a: r, b: r, key });
  }
  if (!groups.length) return { wb, range: input };
  const bold = deriveStyle(book, 0, (st) => ({ ...st, font: { ...st.font, bold: true } }));
  book = bold.wb;
  const labelStyle = (r: number) => {
    const base = getCell(book.sheets[s], r, o.groupCol)?.style ?? 0;
    const d = deriveStyle(book, base, (st) => ({ ...st, font: { ...st.font, bold: true } }));
    book = d.wb;
    return d.id;
  };
  const formulaAt = (c: number, a: number, b: number) => `=SUBTOTAL(${o.code},${colLetters(c)}${a + 1}:${colLetters(c)}${b + 1})`;
  const summaries: number[] = [];
  // 아래 그룹부터 넣어야 위 번호가 바뀌지 않는다
  for (let i = groups.length - 1; i >= 0; i--) {
    const g = groups[i];
    const at = o.below ? g.b + 1 : g.a;
    book = insertDelete(book, s, true, at, 1);
    const a = o.below ? g.a : g.a + 1;
    const b = o.below ? g.b : g.b + 1;
    const style = labelStyle(o.below ? g.b : g.a + 1);
    book = updateSheet(book, s, (sh) => putCell(sh, at, o.groupCol, () => ({ col: o.groupCol, value: { t: "text", v: `${g.key} ${fn.row}` }, style })));
    for (const c of o.cols) book = setInput(book, s, at, c, formulaAt(c, a, b));
  }
  // 줄어든 번호로 다시 계산: 그룹 i 의 요약 행 위치
  let shift = 0;
  for (const g of groups) {
    const a = g.a + shift + (o.below ? 0 : 1);
    const b = g.b + shift + (o.below ? 0 : 1);
    summaries.push(o.below ? b + 1 : a - 1);
    shift++;
  }
  const lastRow = rg.r2 + groups.length;
  // 총합계
  const grandAt = o.below ? lastRow + 1 : rg.r1 + 1;
  book = insertDelete(book, s, true, grandAt, 1);
  if (!o.below) for (let i = 0; i < summaries.length; i++) summaries[i]++;
  const dataA = o.below ? rg.r1 + 1 : rg.r1 + 2;
  const dataB = o.below ? lastRow : lastRow + 1;
  book = updateSheet(book, s, (sh) => putCell(sh, grandAt, o.groupCol, () => ({ col: o.groupCol, value: { t: "text", v: fn.grand }, style: bold.id })));
  for (const c of o.cols) book = setInput(book, s, grandAt, c, formulaAt(c, dataA, dataB));
  // 윤곽: 세부 행 2, 요약 행 1, 총합계 0 (이미 있던 수준 위에 더한다)
  const sumSet = new Set(summaries);
  const r1 = Math.min(dataA, ...summaries);
  const r2 = Math.max(dataB, ...summaries);
  book = updateSheet(book, s, (sh) => {
    let x = sh;
    for (let r = r1; r <= r2; r++) {
      if (r === grandAt) continue;
      const add = sumSet.has(r) ? 1 : 2;
      const row = x.rows.find((rw) => rw.index === r);
      const lv = Math.min(7, (o.replace ? 0 : row?.outline ?? 0) + add);
      if (row) x = { ...x, rows: x.rows.map((rw) => (rw.index === r ? { ...rw, outline: lv } : rw)) };
      else x = { ...x, rows: [...x.rows, { index: r, cells: [], outline: lv }].sort((p, q) => p.index - q.index) };
    }
    return {
      ...x,
      summaryAbove: o.below ? undefined : true,
      // 그룹 사이 페이지 나누기: 요약이 아래면 요약 행 다음, 위면 다음 그룹 요약 행에서
      rowBreaks: o.pageBreaks ? [...new Set([...(x.rowBreaks ?? []), ...(o.below ? summaries.slice(0, -1).map((r) => r + 1) : summaries.slice(1))])].sort((p, q) => p - q) : x.rowBreaks,
      breaksEdited: o.pageBreaks ? true : x.breaksEdited,
      dirty: true,
    };
  });
  return { wb: recalc(book), range: { ...rg, r2: rg.r2 + groups.length + 1 } };
}

// ───────── 고급 필터 ─────────

const wildcard = (pattern: string) => new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/~\*/g, "\u0001").replace(/~\?/g, "\u0002").replace(/\*/g, ".*").replace(/\?/g, ".").replace(/\u0001/g, "\\*").replace(/\u0002/g, "\\?")}`, "i");

/** 조건 글 하나가 값에 맞는지 (Excel 고급 필터 규칙) */
export function criterionMatches(crit: string, value: Scalar): boolean {
  const t = crit.trim();
  if (t === "") return true;
  const m = /^(>=|<=|<>|>|<|=)(.*)$/.exec(t);
  const op = m ? m[1] : "";
  const rhs = m ? m[2] : t;
  const num = typeof value === "number" ? value : null;
  const rnum = rhs.trim() !== "" && !isNaN(Number(rhs.replace(/,/g, ""))) ? Number(rhs.replace(/,/g, "")) : null;
  const text = value === null ? "" : isErr(value) ? value.e : typeof value === "boolean" ? (value ? "TRUE" : "FALSE") : String(value);
  if (!op) {
    // 연산자 없음: 숫자면 같은 값, 글이면 그 글로 시작
    if (rnum !== null && num !== null) return num === rnum;
    return wildcard(`${rhs}*`).test(text);
  }
  if (op === "=" || op === "<>") {
    let eq: boolean;
    if (rhs === "") eq = text === "";
    else if (rnum !== null && num !== null) eq = num === rnum;
    else eq = new RegExp(`${wildcard(rhs).source}$`, "i").test(text);
    return op === "=" ? eq : !eq;
  }
  let cmp: number;
  if (rnum !== null && num !== null) cmp = num - rnum;
  else if (rnum === null && num === null) cmp = text.localeCompare(rhs, "ko", { sensitivity: "base" });
  else return false;
  return op === ">" ? cmp > 0 : op === "<" ? cmp < 0 : op === ">=" ? cmp >= 0 : cmp <= 0;
}

export interface AdvancedFilter {
  list: Range;
  criteria: { sheet: number; range: Range } | null;
  /** 다른 장소에 복사 (없으면 현재 위치에서 행 숨기기) */
  copyTo: { sheet: number; r: number; c: number } | null;
  unique: boolean;
}

/** 고급 필터: 맞는 행 번호들 */
export function advancedMatches(wb: Workbook, s: number, f: AdvancedFilter): number[] {
  const sheet = wb.sheets[s];
  const calc = new Calc(wb);
  const headers = new Map<string, number>();
  for (let c = f.list.c1; c <= f.list.c2; c++) headers.set(shownText(wb, sheet, f.list.r1, c).trim().toLowerCase(), c);
  type Test = (r: number) => boolean;
  const rowsOr: Test[][] = [];
  if (f.criteria) {
    const cs = wb.sheets[f.criteria.sheet];
    const cr = f.criteria.range;
    for (let r = cr.r1 + 1; r <= cr.r2; r++) {
      const ands: Test[] = [];
      for (let c = cr.c1; c <= cr.c2; c++) {
        const cell = getCell(cs, r, c);
        if (!cell || (cell.value.t === "empty" && !cell.formula)) continue;
        const head = shownText(wb, cs, cr.r1, c).trim().toLowerCase();
        const col = headers.get(head);
        if (cell.formula && col === undefined) {
          // 계산 조건: 첫 데이터 행 기준 수식을 행마다 옮겨 계산
          const f0 = cell.formula;
          ands.push((row) => {
            const v = calc.formula(moveFormula(f0, row - (f.list.r1 + 1), 0), s, row, c);
            return v === true || (typeof v === "number" && v !== 0);
          });
          continue;
        }
        if (col === undefined) continue;
        const crit = cell.formula ? (() => {
          const v = calc.cell(f.criteria!.sheet, r, c);
          return v === null ? "" : isErr(v) ? v.e : String(v);
        })() : cell.value.t === "number" ? String(cell.value.v) : String((cell.value as { v?: unknown }).v ?? "");
        ands.push((row) => criterionMatches(crit, calc.cell(s, row, col)));
      }
      rowsOr.push(ands);
    }
  }
  const out: number[] = [];
  const seen = new Set<string>();
  for (let r = f.list.r1 + 1; r <= f.list.r2; r++) {
    const ok = !rowsOr.length || rowsOr.some((ands) => ands.every((t) => t(r)));
    if (!ok) continue;
    if (f.unique) {
      const key = Array.from({ length: f.list.c2 - f.list.c1 + 1 }, (_, i) => shownText(wb, sheet, r, f.list.c1 + i)).join("\u0000");
      if (seen.has(key)) continue;
      seen.add(key);
    }
    out.push(r);
  }
  return out;
}

const localName = (names: DefinedName[], name: string, sheet: number, value: string): DefinedName[] => [...names.filter((n) => !(n.name === name && n.sheet === sheet)), { name, value, sheet }];

export function applyAdvancedFilter(wb: Workbook, s: number, f: AdvancedFilter): { wb: Workbook; count: number } {
  const hits = advancedMatches(wb, s, f);
  const abs = (sheet: number, rg: Range) => `${quoteSheet(wb.sheets[sheet].name)}!${cellName(rg.r1, rg.c1).replace(/([A-Z]+)(\d+)/, "$$$1$$$2")}:${cellName(rg.r2, rg.c2).replace(/([A-Z]+)(\d+)/, "$$$1$$$2")}`;
  let names = localName(wb.definedNames ?? [], "_xlnm._FilterDatabase", s, abs(s, f.list));
  if (f.criteria) names = localName(names, "_xlnm.Criteria", s, abs(f.criteria.sheet, f.criteria.range));
  if (!f.copyTo) {
    const keep = new Set(hits);
    const book = updateSheet({ ...wb, definedNames: names }, s, (sh) => {
      const rows = [...sh.rows];
      for (let r = f.list.r1 + 1; r <= f.list.r2; r++) {
        const i = rows.findIndex((x) => x.index === r);
        const hide = !keep.has(r);
        if (i >= 0) rows[i] = { ...rows[i], hidden: hide };
        else if (hide) rows.push({ index: r, cells: [], hidden: true });
      }
      rows.sort((a, b) => a.index - b.index);
      return { ...sh, rows, dirty: true };
    });
    return { wb: book, count: hits.length };
  }
  // 다른 장소에 복사: 머리글과 맞는 행의 값 · 모양
  const to = f.copyTo;
  const src = wb.sheets[s];
  const width = f.list.c2 - f.list.c1 + 1;
  let book = wb;
  const lines = [f.list.r1, ...hits];
  book = updateSheet(book, to.sheet, (sh) => {
    let x = sh;
    // 복사 자리 아래의 지난 결과는 지운다
    const ext = extent(x);
    for (let r = to.r; r < ext.rows; r++) for (let c = to.c; c < to.c + width; c++) x = putCell(x, r, c, () => null);
    lines.forEach((r, i) => {
      for (let k = 0; k < width; k++) {
        const cell = getCell(src, r, f.list.c1 + k);
        if (!cell) continue;
        x = putCell(x, to.r + i, to.c + k, () => ({ col: to.c + k, value: cell.value, style: cell.style }));
      }
    });
    return { ...x, dirty: true };
  });
  names = localName(names, "_xlnm.Extract", to.sheet, abs(to.sheet, { r1: to.r, c1: to.c, r2: to.r, c2: to.c + width - 1 }));
  return { wb: recalc({ ...book, definedNames: names }), count: hits.length };
}

/** 고급 필터 지우기 (모두 표시): 필터 데이터베이스 범위의 숨긴 행을 보인다 */
export function showAllData(wb: Workbook, s: number): Workbook {
  const db = wb.definedNames?.find((n) => n.name === "_xlnm._FilterDatabase" && n.sheet === s);
  const ref = db && parseRef(wb, db.value);
  if (!ref) return wb;
  return updateSheet(wb, s, (sh) => ({ ...sh, rows: sh.rows.map((row) => (row.index > ref.range.r1 && row.index <= ref.range.r2 && row.hidden ? { ...row, hidden: false } : row)), dirty: true }));
}

export function hasAdvancedFilter(wb: Workbook, s: number): boolean {
  const db = wb.definedNames?.find((n) => n.name === "_xlnm._FilterDatabase" && n.sheet === s);
  const ref = db && parseRef(wb, db.value);
  return !!ref && !wb.sheets[s].autoFilter && wb.sheets[s].rows.some((row) => row.hidden && row.index > ref.range.r1 && row.index <= ref.range.r2);
}

// ───────── 빠른 채우기 (Ctrl+E) ─────────

type Case = "same" | "upper" | "lower" | "proper";
type Piece = { k: "lit"; text: string } | { k: "tok"; src: number; split: "token" | "word" | "all"; idx: number; casing: Case; take?: number };

const tokensOf = (s: string, split: "token" | "word" | "all"): string[] => (split === "all" ? [s] : split === "word" ? s.split(/\s+/).filter(Boolean) : s.match(/[\p{L}]+|\p{N}+/gu) ?? []);
const applyCase = (s: string, c: Case) => (c === "upper" ? s.toUpperCase() : c === "lower" ? s.toLowerCase() : c === "proper" ? s.toLowerCase().replace(/(^|[^\p{L}])(\p{L})/gu, (_m, a, b) => a + b.toUpperCase()) : s);

function pieceValue(p: Piece, srcs: string[]): string | null {
  if (p.k === "lit") return p.text;
  const toks = tokensOf(srcs[p.src] ?? "", p.split);
  const t = p.idx >= 0 ? toks[p.idx] : toks[toks.length + p.idx];
  if (t === undefined) return null;
  const v = p.take ? t.slice(0, p.take) : t;
  return applyCase(v, p.casing);
}

function runProgram(prog: Piece[], srcs: string[]): string | null {
  let out = "";
  for (const p of prog) {
    const v = pieceValue(p, srcs);
    if (v === null) return null;
    out += v;
  }
  return out;
}

/** 예 하나(출력 · 원본들)에서 만들 수 있는 프로그램들 (짧은 것 먼저) */
function candidates(out: string, srcs: string[], limit = 400): Piece[][] {
  const opts: { p: Piece; v: string }[] = [];
  srcs.forEach((s, src) => {
    for (const split of ["all", "word", "token"] as const) {
      const toks = tokensOf(s, split);
      toks.forEach((t, i) => {
        for (const idx of [i, i - toks.length])
          for (const casing of ["same", "upper", "lower", "proper"] as Case[]) {
            const v = applyCase(t, casing);
            opts.push({ p: { k: "tok", src, split, idx, casing }, v });
            // 첫 글자들 (이니셜)
            if (t.length > 1) opts.push({ p: { k: "tok", src, split, idx, casing, take: 1 }, v: v.slice(0, 1) });
          }
      });
    }
  });
  const results: Piece[][] = [];
  const go = (at: number, acc: Piece[]) => {
    if (results.length >= limit || acc.length > 8) return;
    if (at === out.length) {
      results.push(acc);
      return;
    }
    const seen = new Set<string>();
    // 긴 일치부터
    const hits = opts.filter((o) => o.v && out.startsWith(o.v, at)).sort((a, b) => b.v.length - a.v.length);
    for (const h of hits) {
      const key = `${h.v.length}:${JSON.stringify(h.p)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      go(at + h.v.length, [...acc, h.p]);
      if (results.length >= limit) return;
    }
    // 글자 그대로 (다음 일치 전까지)
    let end = at + 1;
    while (end < out.length && !opts.some((o) => o.v && o.v.length > 0 && out.startsWith(o.v, end))) end++;
    const last = acc[acc.length - 1];
    const lit = out.slice(at, end);
    go(end, last?.k === "lit" ? [...acc.slice(0, -1), { k: "lit", text: last.text + lit }] : [...acc, { k: "lit", text: lit }]);
  };
  go(0, []);
  // 조각이 적고 글자 그대로가 적은 것 먼저
  const litLen = (p: Piece[]) => p.reduce((n, x) => n + (x.k === "lit" ? x.text.length : 0), 0);
  return results.sort((a, b) => litLen(a) - litLen(b) || a.length - b.length);
}

/** 빠른 채우기: (r, c) 열에 입력한 예를 보고 같은 패턴으로 나머지 칸을 채운다 */
export function flashFill(wb: Workbook, s: number, r: number, c: number): { wb: Workbook; filled: number } | null {
  const sheet = wb.sheets[s];
  const text = (rr: number, cc: number) => shownText(wb, sheet, rr, cc);
  // 옆 열들로 데이터 범위 찾기
  const near = [c - 1, c + 1].filter((x) => x >= 0 && text(r, x) !== "");
  if (!near.length) return null;
  let top = r;
  let bottom = r;
  const rowHas = (rr: number) => near.some((x) => text(rr, x) !== "");
  while (top > 0 && rowHas(top - 1)) top--;
  const ext = extent(sheet);
  while (bottom < ext.rows - 1 && rowHas(bottom + 1)) bottom++;
  let left = c;
  let right = c;
  while (left > 0 && text(r, left - 1) !== "") left--;
  while (right < ext.cols - 1 && text(r, right + 1) !== "") right++;
  const srcCols: number[] = [];
  for (let x = left; x <= right; x++) if (x !== c) srcCols.push(x);
  const sources = (rr: number) => srcCols.map((x) => text(rr, x));
  const examples: number[] = [];
  for (let rr = top; rr <= bottom; rr++) if (text(rr, c) !== "") examples.push(rr);
  const tryLearn = (ex: number[]) => {
    if (!ex.length) return null;
    for (const prog of candidates(text(ex[0], c), sources(ex[0]))) if (ex.every((rr) => runProgram(prog, sources(rr)) === text(rr, c))) return prog;
    return null;
  };
  let prog = tryLearn(examples);
  // 첫 행이 머리글이면 빼고 다시
  if (!prog && examples[0] === top) prog = tryLearn(examples.slice(1));
  if (!prog || prog.every((p) => p.k === "lit")) return null;
  let book = wb;
  let filled = 0;
  for (let rr = top; rr <= bottom; rr++) {
    if (text(rr, c) !== "") continue;
    const v = runProgram(prog, sources(rr));
    if (v === null || v === "") continue;
    // 숫자처럼 보여도 글로 (Excel 빠른 채우기는 글)
    book = updateSheet(book, s, (sh) => putCell(sh, rr, c, (old) => ({ col: c, value: { t: "text", v }, style: old?.style ?? 0 })));
    filled++;
  }
  return filled ? { wb: recalc(book), filled } : null;
}

// ───────── 통합 ─────────

export const CONSOLIDATE_FUNCS: { key: string; label: string; fn: string }[] = [
  { key: "sum", label: "합계", fn: "SUM" },
  { key: "count", label: "개수", fn: "COUNTA" },
  { key: "average", label: "평균", fn: "AVERAGE" },
  { key: "max", label: "최대", fn: "MAX" },
  { key: "min", label: "최소", fn: "MIN" },
  { key: "product", label: "곱", fn: "PRODUCT" },
  { key: "countNums", label: "숫자 개수", fn: "COUNT" },
  { key: "stdev", label: "표본 표준 편차", fn: "STDEV.S" },
  { key: "stdevp", label: "표준 편차", fn: "STDEV.P" },
  { key: "var", label: "표본 분산", fn: "VAR.S" },
  { key: "varp", label: "분산", fn: "VAR.P" },
];

function aggregate(key: string, xs: Scalar[]): number {
  const nums = xs.filter((x): x is number => typeof x === "number");
  const n = nums.length;
  const sum = nums.reduce((a, b) => a + b, 0);
  const mean = n ? sum / n : 0;
  const ss = nums.reduce((a, b) => a + (b - mean) ** 2, 0);
  switch (key) {
    case "count":
      return xs.filter((x) => x !== null && x !== "").length;
    case "countNums":
      return n;
    case "average":
      return mean;
    case "max":
      return n ? Math.max(...nums) : 0;
    case "min":
      return n ? Math.min(...nums) : 0;
    case "product":
      return n ? nums.reduce((a, b) => a * b, 1) : 0;
    case "stdev":
      return n > 1 ? Math.sqrt(ss / (n - 1)) : 0;
    case "stdevp":
      return n ? Math.sqrt(ss / n) : 0;
    case "var":
      return n > 1 ? ss / (n - 1) : 0;
    case "varp":
      return n ? ss / n : 0;
    default:
      return sum;
  }
}

/** 데이터 › 통합: 여러 범위를 레이블(첫 행 · 왼쪽 열) 또는 위치로 모아 계산해 at 에 쓴다 */
export function consolidate(wb: Workbook, s: number, at: { r: number; c: number }, refs: string[], key: string, top: boolean, left: boolean, link: boolean): { wb: Workbook; error?: string } {
  const calc = new Calc(wb);
  const parsed = refs.map((t) => ({ text: t, ref: parseRef(wb, t.includes("!") ? t : `${quoteSheet(wb.sheets[s].name)}!${t}`) }));
  const bad = parsed.find((p) => !p.ref);
  if (bad) return { wb, error: `참조가 올바르지 않습니다: ${bad.text}` };
  const rowKeys: string[] = [];
  const colKeys: string[] = [];
  // 칸 (행 키, 열 키) → 값들 · 원본 칸 주소
  const cells = new Map<string, { vals: Scalar[]; addrs: string[] }>();
  const label = (v: Scalar) => (v === null ? "" : isErr(v) ? v.e : String(v));
  for (const p of parsed) {
    const { sheet: k, range } = p.ref!;
    const r0 = range.r1 + (top ? 1 : 0);
    const c0 = range.c1 + (left ? 1 : 0);
    for (let r = r0; r <= range.r2; r++)
      for (let c = c0; c <= range.c2; c++) {
        const rk = left ? label(calc.cell(k, r, range.c1)) : String(r - r0);
        const ck = top ? label(calc.cell(k, range.r1, c)) : String(c - c0);
        if (!rowKeys.includes(rk)) rowKeys.push(rk);
        if (!colKeys.includes(ck)) colKeys.push(ck);
        const id = `${rk}\u0000${ck}`;
        const slot = cells.get(id) ?? { vals: [], addrs: [] };
        slot.vals.push(calc.cell(k, r, c));
        slot.addrs.push(`${quoteSheet(wb.sheets[k].name)}!$${colLetters(c)}$${r + 1}`);
        cells.set(id, slot);
      }
  }
  const fn = CONSOLIDATE_FUNCS.find((f) => f.key === key) ?? CONSOLIDATE_FUNCS[0];
  let book = wb;
  const r0 = at.r + (top ? 1 : 0);
  const c0 = at.c + (left ? 1 : 0);
  if (top) colKeys.forEach((ck, j) => (book = setInput(book, s, at.r, c0 + j, ck)));
  if (left) rowKeys.forEach((rk, i) => (book = setInput(book, s, r0 + i, at.c, rk)));
  rowKeys.forEach((rk, i) =>
    colKeys.forEach((ck, j) => {
      const slot = cells.get(`${rk}\u0000${ck}`);
      if (!slot) return;
      book = setInput(book, s, r0 + i, c0 + j, link ? `=${fn.fn}(${slot.addrs.join(",")})` : String(aggregate(key, slot.vals)));
    }),
  );
  return { wb: recalc(book) };
}

// ───────── 텍스트 가져오기 ─────────

/** 줄들을 (r, c) 부터 칸에 한꺼번에 넣는다 (detect: 숫자 · 날짜 · 수식 알아보기, 아니면 모두 글) */
export function importRows(wb: Workbook, s: number, at: { r: number; c: number }, lines: string[][], detect: boolean): Workbook {
  // 표시 형식 모양은 먼저 만든다 (updateSheet 안에서 만들면 사라진다)
  let book = wb;
  const styleOf = new Map<string, number>();
  const parsed = lines.map((line) =>
    line.map((text) => {
      if (!detect) return { value: text === "" ? ({ t: "empty" } as const) : ({ t: "text", v: text } as const), formula: undefined, fmt: undefined };
      const p = parseInput(text);
      if (p.numFmt && !styleOf.has(p.numFmt)) {
        const d = deriveStyle(book, 0, (st) => ({ ...st, numFmt: p.numFmt! }));
        book = d.wb;
        styleOf.set(p.numFmt, d.id);
      }
      return { value: p.value, formula: p.formula, fmt: p.numFmt };
    }),
  );
  book = updateSheet(book, s, (sh) => {
    const byIndex = new Map(sh.rows.map((row) => [row.index, row]));
    parsed.forEach((line, i) => {
      const r = at.r + i;
      const old = byIndex.get(r);
      const cells = new Map((old?.cells ?? []).map((c) => [c.col, c]));
      line.forEach((p, j) => {
        const c = at.c + j;
        if (p.value.t === "empty" && !p.formula) {
          cells.delete(c);
          return;
        }
        cells.set(c, { col: c, value: p.value, formula: p.formula, style: p.fmt ? styleOf.get(p.fmt)! : (cells.get(c)?.style ?? 0) });
      });
      byIndex.set(r, { ...(old ?? { index: r, cells: [] }), cells: [...cells.values()].sort((a, b) => a.col - b.col) });
    });
    return { ...sh, rows: [...byIndex.values()].filter((row) => row.cells.length || row.height !== undefined || row.hidden || row.style !== undefined).sort((a, b) => a.index - b.index), dirty: true };
  });
  return recalc(book);
}
