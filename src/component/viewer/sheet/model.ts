/**
 * 통합 문서 편집 · 계산. 모델은 바꾸지 않고 새로 만든다 (되돌리기를 위해).
 */
import { Cell, CellStyle, CellValue, ColInfo, Font, Range, Row, Sheet, Workbook } from "../../../types/sheet";
import { evaluate, evaluateVal, EvalHost, isErr, isMatrix, Scalar, Unsupported } from "./formula/eval";
import { colIndex, colLetters, Node, parse, quoteSheet, tokenize } from "./formula/parse";
import { adjustFormula, adjustRange, moveFormula, renameInFormula, StructChange } from "./formula/shift";
import { dateToSerial, isDateFormat } from "./numfmt";
import { qualifyStructRefs, TableArea } from "./formula/structured";

export const MAX_ROWS = 1048576;
export const MAX_COLS = 16384;

// ───────── 찾기 ─────────

/** 행 번호로 행 찾기 (이분 탐색): [위치, 있으면 true] */
export function findRow(rows: Row[], index: number): [number, boolean] {
  let lo = 0;
  let hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (rows[mid].index < index) lo = mid + 1;
    else hi = mid;
  }
  return [lo, rows[lo]?.index === index];
}

function findCell(cells: Cell[], col: number): [number, boolean] {
  let lo = 0;
  let hi = cells.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cells[mid].col < col) lo = mid + 1;
    else hi = mid;
  }
  return [lo, cells[lo]?.col === col];
}

export function getRow(sheet: Sheet, r: number): Row | undefined {
  const [i, ok] = findRow(sheet.rows, r);
  return ok ? sheet.rows[i] : undefined;
}

export function getCell(sheet: Sheet, r: number, c: number): Cell | undefined {
  const row = getRow(sheet, r);
  if (!row) return undefined;
  const [i, ok] = findCell(row.cells, c);
  return ok ? row.cells[i] : undefined;
}

/** 시트에서 쓰는 크기 (마지막 행 · 열 + 1) */
export function extent(sheet: Sheet): { rows: number; cols: number } {
  let cols = 0;
  for (const r of sheet.rows) if (r.cells.length) cols = Math.max(cols, r.cells[r.cells.length - 1].col + 1);
  const rows = sheet.rows.length ? sheet.rows[sheet.rows.length - 1].index + 1 : 0;
  return { rows, cols };
}

/** 병합 범위 안이면 그 범위 */
export function mergeAt(sheet: Sheet, r: number, c: number): Range | undefined {
  return sheet.merges.find((m) => r >= m.r1 && r <= m.r2 && c >= m.c1 && c <= m.c2);
}

// ───────── 열 너비 · 행 높이 (px) ─────────

/** 기본 글꼴의 숫자 한 자 너비 (px): 맑은 고딕 11pt 8px, Calibri 11pt 7px */
export function digitWidth(font: Font): number {
  const base = /calibri|arial|segoe|tahoma|verdana/i.test(font.name) ? 7 : 8;
  return Math.max(5, Math.round((base * font.size) / 11));
}

/** 열 너비(글자 수) → px */
export function widthToPx(width: number, mdw: number): number {
  return Math.round(width * mdw + 5);
}

export function pxToWidth(px: number, mdw: number): number {
  return Math.max(0, Math.round(((px - 5) / mdw) * 256) / 256);
}

export function colInfo(sheet: Sheet, c: number): ColInfo | undefined {
  return sheet.cols.find((x) => c >= x.min && c <= x.max);
}

export function colPx(sheet: Sheet, c: number, mdw: number): number {
  const info = colInfo(sheet, c);
  if (info?.hidden) return 0;
  return widthToPx(info?.width ?? sheet.defaultColWidth, mdw);
}

export const PT_TO_PX = 96 / 72;

export function rowPx(sheet: Sheet, r: number): number {
  const row = getRow(sheet, r);
  if (row?.hidden) return 0;
  return Math.round((row?.height ?? sheet.defaultRowHeight) * PT_TO_PX);
}

// ───────── 값 ─────────

export function toScalar(v: CellValue): Scalar {
  switch (v.t) {
    case "number":
      return v.v;
    case "text":
      return v.v;
    case "bool":
      return v.v;
    case "error":
      return { e: v.v };
    default:
      return null;
  }
}

export function fromScalar(s: Scalar): CellValue {
  if (s === null) return { t: "number", v: 0 };
  if (typeof s === "number") return Number.isFinite(s) ? { t: "number", v: s } : { t: "error", v: "#NUM!" };
  if (typeof s === "string") return { t: "text", v: s };
  if (typeof s === "boolean") return { t: "bool", v: s };
  return { t: "error", v: s.e };
}

const sameValue = (a: CellValue, b: CellValue) => a.t === b.t && ("v" in a ? (a as { v: unknown }).v === (b as { v: unknown }).v : true);

// ───────── 계산 ─────────

/** 결과가 여러 칸으로 넘칠 수 있는 수식 (동적 배열 함수) */
const DYNAMIC = /\b(FILTER|SORT|SORTBY|UNIQUE|SEQUENCE|RANDARRAY|TRANSPOSE|TEXTSPLIT|VSTACK|HSTACK|TAKE|DROP|CHOOSECOLS|CHOOSEROWS|TOCOL|TOROW|FREQUENCY|MMULT)\s*\(/i;

interface Anchor {
  r: number;
  c: number;
  /** 지난번 넘친 범위 (셀의 array) */
  old?: Range;
}

const inRange = (rg: Range, r: number, c: number) => r >= rg.r1 && r <= rg.r2 && c >= rg.c1 && c <= rg.c2;

/** 통합 문서 계산기: 수식 셀을 필요할 때 계산하고 한 번 계산한 값은 기억한다 */
export class Calc implements EvalHost {
  private cache = new Map<string, Scalar>();
  /** 넘친 값 ("시트:행:열") */
  private spillVals = new Map<string, Scalar>();
  /** 넘침 앵커 → 넘친 범위 (막혀서 못 넘치면 null) */
  readonly spills = new Map<string, Range | null>();
  private anchorList = new Map<number, Anchor[]>();
  private busy = new Set<string>();
  /** 순환 참조를 만난 칸 */
  readonly circular = new Set<string>();
  private names = new Map<string, Node | null>();
  readonly date1904: boolean;
  private nowSerial: number;

  constructor(private wb: Workbook) {
    this.date1904 = !!wb.date1904;
    const d = new Date();
    this.nowSerial = dateToSerial(d.getFullYear(), d.getMonth() + 1, d.getDate(), this.date1904) + (d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds()) / 86400;
  }

  sheetIndex(name: string): number {
    const n = name.toLowerCase();
    return this.wb.sheets.findIndex((s) => s.name.toLowerCase() === n);
  }

  /** 시트의 넘침 앵커 (동적 배열 수식 · 배열 수식) */
  anchors(sheet: number): Anchor[] {
    let list = this.anchorList.get(sheet);
    if (list) return list;
    list = [];
    for (const row of this.wb.sheets[sheet]?.rows ?? [])
      for (const cell of row.cells)
        if (cell.formula && (cell.array || DYNAMIC.test(cell.formula))) list.push({ r: row.index, c: cell.col, old: cell.array ? parseRangeName(cell.array) ?? undefined : undefined });
    this.anchorList.set(sheet, list);
    return list;
  }

  /** 넘친 값이 있으면 그 값, 지난번 넘침 자리인데 이번엔 비면 null, 상관없으면 undefined */
  private spilled(sheet: number, r: number, c: number, cell: Cell | undefined): Scalar | undefined {
    const list = this.anchors(sheet);
    if (!list.length || cell?.pinned) return undefined;
    for (const a of list) {
      if (a.r > r || a.c > c || (a.r === r && a.c === c)) continue;
      this.cell(sheet, a.r, a.c);
      const v = this.spillVals.get(`${sheet}:${r}:${c}`);
      if (v !== undefined) return v;
    }
    if (cell && list.some((a) => a.old && inRange(a.old, r, c) && !(a.r === r && a.c === c))) return null;
    return undefined;
  }

  /** 넘친 값 (recalc가 모델에 옮겨 쓴다) */
  spillValue(sheet: number, r: number, c: number): Scalar | undefined {
    return this.spillVals.get(`${sheet}:${r}:${c}`);
  }

  cell(sheet: number, r: number, c: number): Scalar {
    const s = this.wb.sheets[sheet];
    if (!s) return { e: "#REF!" };
    const cell = getCell(s, r, c);
    if (!cell?.formula) {
      const sp = this.spilled(sheet, r, c, cell);
      if (sp !== undefined) return sp;
    }
    if (!cell) return null;
    if (!cell.formula) return cell.value.t === "empty" ? null : toScalar(cell.value);
    const key = `${sheet}:${r}:${c}`;
    const hit = this.cache.get(key);
    if (hit !== undefined) return hit;
    if (this.busy.has(key)) {
      // 순환 참조: 반복 계산이면 지난 값, 아니면 Excel처럼 0
      this.circular.add(key);
      return this.wb.iterate ? toScalar(cell.value) : 0;
    }
    this.busy.add(key);
    let v: Scalar;
    try {
      if (cell.array || DYNAMIC.test(cell.formula)) v = this.spill(s, sheet, r, c, cell, evaluateVal(cell.formula, this, sheet, r, c));
      else v = evaluate(cell.formula, this, sheet, r, c);
      if (v === null) v = 0;
    } catch (e) {
      // 모르는 함수 · 읽을 수 없는 수식: 파일에 저장된 값
      v = e instanceof Unsupported || e instanceof Error ? toScalar(cell.value) : toScalar(cell.value);
    }
    this.busy.delete(key);
    this.cache.set(key, v);
    return v;
  }

  /** 배열 결과를 옆 칸들로 넘긴다. 막히면 #SPILL! */
  private spill(s: Sheet, sheet: number, r: number, c: number, cell: Cell, val: ReturnType<typeof evaluateVal>): Scalar {
    const key = `${sheet}:${r}:${c}`;
    if (!isMatrix(val)) {
      this.spills.set(key, null);
      return val;
    }
    const h = val.m.length;
    const w = val.m[0]?.length ?? 0;
    if (h === 1 && w === 1) {
      this.spills.set(key, null);
      return val.m[0][0];
    }
    const area = { r1: r, c1: c, r2: r + h - 1, c2: c + w - 1 };
    if (area.r2 >= MAX_ROWS || area.c2 >= MAX_COLS) {
      this.spills.set(key, null);
      return { e: "#SPILL!" };
    }
    const old = cell.array ? parseRangeName(cell.array) : null;
    // 넘칠 자리에 다른 값(지난번 넘친 값이 아닌)이 있으면 막힌다
    for (const row of s.rows) {
      if (row.index < area.r1 || row.index > area.r2) continue;
      for (const x of row.cells) {
        if (x.col < area.c1 || x.col > area.c2 || (row.index === r && x.col === c)) continue;
        const filled = !!x.formula || (x.value.t !== "empty" && !(x.value.t === "text" && x.value.v === ""));
        if (filled && (x.formula || x.pinned || !old || !inRange(old, row.index, x.col))) {
          this.spills.set(key, null);
          return { e: "#SPILL!" };
        }
      }
    }
    for (let i = 0; i < h; i++) for (let j = 0; j < w; j++) if (i || j) this.spillVals.set(`${sheet}:${r + i}:${c + j}`, val.m[i][j] ?? 0);
    this.spills.set(key, area);
    return val.m[0][0] ?? 0;
  }

  extent(sheet: number) {
    const s = this.wb.sheets[sheet];
    return s ? extent(s) : { rows: 0, cols: 0 };
  }

  name(name: string, sheet: number): Node | null {
    const key = `${sheet}:${name.toLowerCase()}`;
    if (this.names.has(key)) return this.names.get(key)!;
    const defs = this.wb.definedNames ?? [];
    const def = defs.find((d) => d.name.toLowerCase() === name.toLowerCase() && d.sheet === sheet) ?? defs.find((d) => d.name.toLowerCase() === name.toLowerCase() && d.sheet === undefined);
    let node: Node | null = null;
    try {
      node = def ? parse(def.value) : null;
    } catch {
      node = null;
    }
    this.names.set(key, node);
    return node;
  }

  now() {
    return this.nowSerial;
  }

  /** 표: 이름으로, 이름이 없으면 그 칸이 든 표 */
  table(name: string | undefined, sheet: number, r: number, c: number): TableArea | null {
    const pick = (k: number, t: NonNullable<Sheet["tables"]>[number]): TableArea => ({ sheet: k, ...t.range, header: t.header, totals: !!t.totals, columns: t.columns });
    if (name) {
      const n = name.toLowerCase();
      for (let k = 0; k < this.wb.sheets.length; k++) {
        const t = this.wb.sheets[k].tables?.find((x) => x.name.toLowerCase() === n);
        if (t) return pick(k, t);
      }
      return null;
    }
    const t = this.wb.sheets[sheet]?.tables?.find((x) => r >= x.range.r1 && r <= x.range.r2 && c >= x.range.c1 && c <= x.range.c2);
    return t ? pick(sheet, t) : null;
  }

  /** SUBTOTAL · AGGREGATE 용: 부분합 수식 칸인지, 숨긴 행 · 필터로 거른 행인지 */
  private filterAreas = new Map<number, Range[]>();
  cellInfo(sheet: number, r: number, c: number) {
    const sh = this.wb.sheets[sheet];
    const row = sh ? getRow(sh, r) : undefined;
    const hidden = !!row?.hidden;
    const cell = row?.cells.find((x) => x.col === c);
    const subtotal = !!cell?.formula && /^\s*(_xlfn\.)?(SUBTOTAL|AGGREGATE)\s*\(/i.test(cell.formula);
    let filtered = false;
    if (hidden && sh) {
      let areas = this.filterAreas.get(sheet);
      if (!areas) {
        areas = [];
        if (sh.autoFilter?.columns?.length) areas.push(sh.autoFilter.range);
        for (const t of sh.tables ?? []) if (t.filterColumns?.length) areas.push(t.range);
        const db = this.wb.definedNames?.find((n) => n.name === "_xlnm._FilterDatabase" && n.sheet === sheet);
        const rg = db ? parseRangeName(db.value.replace(/^.*!/, "").replace(/\$/g, "")) : null;
        if (rg) areas.push(rg);
        this.filterAreas.set(sheet, areas);
      }
      filtered = areas.some((a) => r > a.r1 && r <= a.r2);
    }
    return { subtotal, hidden, filtered };
  }

  /** 수식 하나를 계산 (입력 미리보기 등) */
  formula(formula: string, sheet: number, r: number, c: number): Scalar {
    try {
      const v = evaluate(formula, this, sheet, r, c);
      return v === null ? 0 : v;
    } catch {
      return { e: "#NAME?" };
    }
  }
}

/** 모든 수식을 다시 계산해 값이 바뀐 셀을 고친다 (바뀐 시트는 dirty) */
/**
 * 모든 수식을 다시 계산한다. 계산 옵션이 수동이면 force(F9 · 지금 계산) 때만.
 * 반복 계산을 켜면 순환 참조를 이전 값으로 이어 계산하며 바뀜이 최대 변화보다 작아질 때까지 (최대 횟수만큼) 되풀이한다.
 */
export function recalc(wb: Workbook, force = false): Workbook {
  if (wb.calcMode === "manual" && !force) return wb;
  const out = recalcValues(wb);
  // 데이터 표: "데이터 표만 제외하고 자동"이면 F9 때만
  if ((wb.calcMode === "autoNoTable" && !force) || !out.sheets.some((sh) => sh.rows.some((row) => row.cells.some((c) => c.dataTable)))) return out;
  const tables = computeDataTables(out);
  return tables === out ? out : recalcValues(tables);
}

function recalcValues(wb: Workbook): Workbook {
  if (!wb.iterate) return recalcOnce(wb);
  const count = Math.max(1, wb.iterateCount ?? 100);
  const delta = wb.iterateDelta ?? 0.001;
  let cur = wb;
  for (let i = 0; i < count; i++) {
    const next = recalcOnce(cur);
    if (next === cur || maxChange(cur, next) < delta) return next;
    cur = next;
  }
  return cur;
}

/** 두 통합 문서의 수식 값 차이 중 가장 큰 것 */
function maxChange(a: Workbook, b: Workbook): number {
  let max = 0;
  b.sheets.forEach((sh, k) => {
    if (sh === a.sheets[k]) return;
    for (const row of sh.rows)
      for (const cell of row.cells) {
        if (!cell.formula) continue;
        const old = getCell(a.sheets[k], row.index, cell.col)?.value;
        if (cell.value.t === "number" && old?.t === "number") max = Math.max(max, Math.abs(cell.value.v - old.v));
        else if (!old || !sameValue(cell.value, old)) max = Infinity;
      }
  });
  return max;
}

/** 순환 참조인 수식 칸들 ("시트:행:열") */
export function circularCells(wb: Workbook, sheet: number): string[] {
  const calc = new Calc({ ...wb, iterate: false });
  for (const row of wb.sheets[sheet]?.rows ?? []) for (const cell of row.cells) if (cell.formula) calc.cell(sheet, row.index, cell.col);
  return [...calc.circular];
}

function recalcOnce(wb: Workbook): Workbook {
  const calc = new Calc(wb);
  let changed = false;
  const sheets = wb.sheets.map((sheet, s) => {
    let sheetChanged = false;
    const rows = sheet.rows.map((row) => {
      let cells: Cell[] | null = null;
      row.cells.forEach((cell, k) => {
        if (!cell.formula) return;
        const v = fromScalar(calc.cell(s, row.index, cell.col));
        if (!sameValue(v, cell.value)) {
          cells ??= [...row.cells];
          cells[k] = { ...cell, value: v, sst: undefined };
        }
      });
      if (!cells) return row;
      sheetChanged = true;
      return { ...row, cells };
    });
    if (!sheetChanged) return sheet;
    changed = true;
    return { ...sheet, rows, dirty: true };
  });
  // 넘침(동적 배열): 앵커의 array 범위와 넘친 칸 값을 모델에 맞춘다
  const spilled = sheets.map((sheet, s) => {
    const anchors = calc.anchors(s);
    if (!anchors.length) return sheet;
    let out = sheet;
    for (const a of anchors) {
      const area = calc.spills.get(`${s}:${a.r}:${a.c}`);
      if (area === undefined) continue;
      const ref = area ? rangeName(area) : undefined;
      const anchorCell = getCell(out, a.r, a.c);
      if (anchorCell && anchorCell.array !== ref) out = putCell(out, a.r, a.c, (x) => (x ? { ...x, array: ref } : null));
      if (area)
        for (let r = area.r1; r <= area.r2; r++)
          for (let c = area.c1; c <= area.c2; c++) {
            if (r === a.r && c === a.c) continue;
            const v = fromScalar(calc.spillValue(s, r, c) ?? null);
            const x = getCell(out, r, c);
            if (!x || !sameValue(x.value, v) || x.pinned) out = putCell(out, r, c, (old) => ({ col: c, value: v, style: old?.style ?? 0 }));
          }
      // 지난번 넘친 자리 중 이번에 벗어난 칸은 비운다
      if (a.old)
        for (let r = a.old.r1; r <= a.old.r2; r++)
          for (let c = a.old.c1; c <= a.old.c2; c++) {
            if ((r === a.r && c === a.c) || (area && inRange(area, r, c))) continue;
            const x = getCell(out, r, c);
            if (x && !x.formula && !x.pinned && x.value.t !== "empty") out = putCell(out, r, c, (old) => (old && old.style ? { col: c, value: { t: "empty" }, style: old.style } : null));
          }
    }
    if (out === sheet) return sheet;
    changed = true;
    return { ...out, dirty: true };
  });
  return changed ? { ...wb, sheets: spilled } : wb;
}

// ───────── 고치기 도우미 ─────────

export function updateSheet(wb: Workbook, s: number, fn: (sheet: Sheet) => Sheet): Workbook {
  const sheets = [...wb.sheets];
  sheets[s] = { ...fn(sheets[s]), dirty: true };
  return { ...wb, sheets };
}

/** 셀 하나를 고치거나(fn이 null이면 지운다) 새로 만든다 */
export function putCell(sheet: Sheet, r: number, c: number, fn: (cell: Cell | undefined) => Cell | null): Sheet {
  const rows = [...sheet.rows];
  const [ri, rowOk] = findRow(rows, r);
  const row: Row = rowOk ? { ...rows[ri], cells: [...rows[ri].cells] } : { index: r, cells: [] };
  const [ci, cellOk] = findCell(row.cells, c);
  const next = fn(cellOk ? row.cells[ci] : undefined);
  if (next) {
    if (cellOk) row.cells[ci] = next;
    else row.cells.splice(ci, 0, next);
  } else if (cellOk) row.cells.splice(ci, 1);
  if (rowOk) {
    if (row.cells.length || row.height !== undefined || row.hidden || row.style !== undefined || row.outline || row.collapsed) rows[ri] = row;
    else rows.splice(ri, 1);
  } else if (row.cells.length) rows.splice(ri, 0, row);
  return { ...sheet, rows };
}

/** 셀 기본 모양: 행 모양 → 열 모양 → 0 */
function baseStyle(sheet: Sheet, r: number, c: number): number {
  return getRow(sheet, r)?.style ?? colInfo(sheet, c)?.style ?? 0;
}

/** 입력 글 → 값 · 수식 (+ 알맞은 숫자 모양) */
export function parseInput(input: string): { value: CellValue; formula?: string; numFmt?: string } {
  if (input.startsWith("=") && input.length > 1) return { value: { t: "empty" }, formula: input.slice(1) };
  if (input.startsWith("'")) return { value: { t: "text", v: input.slice(1) } };
  const s = input.trim();
  if (s === "") return { value: { t: "empty" } };
  if (/^(true|false)$/i.test(s)) return { value: { t: "bool", v: s.toUpperCase() === "TRUE" } };
  const money = /^([-+]?)[₩$]\s?([\d,]+(\.\d+)?)$/.exec(s);
  if (money) return { value: { t: "number", v: Number(money[1] + money[2].replace(/,/g, "")) }, numFmt: '"₩"#,##0' };
  const pct = /^([-+]?\d+(\.\d+)?)%$/.exec(s);
  if (pct) return { value: { t: "number", v: Number(pct[1]) / 100 }, numFmt: pct[2] ? "0.00%" : "0%" };
  if (/^[-+]?(\d{1,3}(,\d{3})+)(\.\d+)?$/.test(s)) return { value: { t: "number", v: Number(s.replace(/,/g, "")) }, numFmt: "#,##0" };
  if (/^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/.test(s)) return { value: { t: "number", v: Number(s) } };
  const date = /^(\d{4})[-./](\d{1,2})[-./](\d{1,2})$/.exec(s);
  if (date) {
    const [y, m, d] = [Number(date[1]), Number(date[2]), Number(date[3])];
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31) return { value: { t: "number", v: dateToSerial(y, m, d) }, numFmt: "yyyy-mm-dd" };
  }
  const time = /^(\d{1,2}):(\d{2})(:(\d{2}))?$/.exec(s);
  if (time) return { value: { t: "number", v: (Number(time[1]) * 3600 + Number(time[2]) * 60 + Number(time[4] ?? 0)) / 86400 }, numFmt: time[3] ? "h:mm:ss" : "h:mm" };
  return { value: { t: "text", v: input } };
}

/** 셀에 쓰인 글 (편집 칸 · 수식 입력줄) */
export function inputOf(cell: Cell | undefined, style: CellStyle | undefined): string {
  if (!cell) return "";
  if (cell.formula) return "=" + cell.formula;
  const v = cell.value;
  switch (v.t) {
    case "number": {
      if (style && isDateFormat(style.numFmt)) {
        // 날짜는 날짜 글로
        const d = new Date(Date.UTC(1899, 11, 30) + Math.round(v.v * 86400000));
        const date = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
        const secs = Math.round((v.v - Math.floor(v.v)) * 86400);
        if (v.v < 1) return `${Math.floor(secs / 3600)}:${String(Math.floor((secs % 3600) / 60)).padStart(2, "0")}:${String(secs % 60).padStart(2, "0")}`;
        return secs ? `${date} ${Math.floor(secs / 3600)}:${String(Math.floor((secs % 3600) / 60)).padStart(2, "0")}` : date;
      }
      if (style?.numFmt.includes("%")) return `${Number((v.v * 100).toPrecision(15))}%`;
      return String(Number(v.v.toPrecision(15)));
    }
    case "text":
      return v.v;
    case "bool":
      return v.v ? "TRUE" : "FALSE";
    case "error":
      return v.v;
    default:
      return "";
  }
}

/** 모양 patch를 적용한 모양 번호 (같은 모양이 있으면 그것을) */
export function deriveStyle(wb: Workbook, id: number, patch: (s: CellStyle) => CellStyle): { wb: Workbook; id: number } {
  const base = wb.styles[id] ?? wb.styles[0];
  const next = patch(base);
  const key = JSON.stringify(next);
  if (key === JSON.stringify(base)) return { wb, id };
  const found = wb.styles.findIndex((s) => JSON.stringify(s) === key);
  if (found >= 0) return { wb, id: found };
  return { wb: { ...wb, styles: [...wb.styles, next] }, id: wb.styles.length };
}

/** 수식에서 처음 나오는 칸 참조 */
function firstRef(formula: string): { sheet?: string; r: number; c: number } | null {
  for (const t of tokenize(formula)) if (t.k === "ref" && t.row !== undefined && t.col !== undefined) return { sheet: t.sheet, r: t.row, c: t.col };
  return null;
}

/** 셀에 입력 (수식 · 값). 숫자 모양이 필요하면(%, 날짜 등) 모양도 바꾼다. */
export function setInput(wb: Workbook, s: number, r: number, c: number, input: string): Workbook {
  const sheet = wb.sheets[s];
  const parsed = parseInput(input);
  // 표 안 수식의 [@열] · [열]은 표 이름을 붙여 파일에 쓰는 꼴로
  if (parsed.formula?.includes("[")) {
    const owner = sheet.tables?.find((x) => r >= x.range.r1 && r <= x.range.r2 && c >= x.range.c1 && c <= x.range.c2);
    parsed.formula = qualifyStructRefs(parsed.formula, owner?.name);
  }
  const old = getCell(sheet, r, c);
  let style = old?.style ?? baseStyle(sheet, r, c);
  let book = wb;
  const current = wb.styles[style];
  if (parsed.numFmt && current && (current.numFmt === "General" || (isDateFormat(parsed.numFmt) && !isDateFormat(current.numFmt)))) {
    const d = deriveStyle(book, style, (st) => ({ ...st, numFmt: parsed.numFmt! }));
    book = d.wb;
    style = d.id;
  }
  // 일반 서식 칸에 수식을 넣으면 처음 가리킨 칸의 숫자 모양을 따른다 (Excel처럼)
  if (parsed.formula && current?.numFmt === "General") {
    const ref = firstRef(parsed.formula);
    if (ref) {
      const src = ref.sheet ? wb.sheets.find((x) => x.name.toLowerCase() === ref.sheet!.toLowerCase()) : sheet;
      const refCell = src && getCell(src, ref.r, ref.c);
      const fmt = refCell ? wb.styles[refCell.style]?.numFmt : undefined;
      if (fmt && fmt !== "General" && fmt !== "@") {
        const d = deriveStyle(book, style, (st) => ({ ...st, numFmt: fmt }));
        book = d.wb;
        style = d.id;
      }
    }
  }
  // 글자 서식(텍스트 @) 칸은 숫자도 글로
  if (current?.numFmt === "@" && !parsed.formula && parsed.value.t !== "empty") parsed.value = { t: "text", v: input };
  // 다른 수식이 넘친 자리에 직접 넣는 값은 고정 (Excel처럼 그 수식이 #SPILL!이 된다)
  const pinned = !parsed.formula && parsed.value.t !== "empty" && sheet.rows.some((row) => row.cells.some((x) => x.array && !(row.index === r && x.col === c) && (() => {
    const rg = parseRangeName(x.array!);
    return !!rg && inRange(rg, r, c);
  })()));
  book = updateSheet(book, s, (sh) =>
    putCell(old?.array ? dropSpills(sh, (rr, cc) => rr === r && cc === c) : sh, r, c, () => {
      if (parsed.value.t === "empty" && !parsed.formula && style === 0) return null;
      return { col: c, value: parsed.value, formula: parsed.formula, style, ...(pinned ? { pinned: true } : {}) };
    }),
  );
  // 수동 계산: 다른 칸은 그대로 두고 넣은 수식만 계산한다 (Excel처럼)
  if (book.calcMode === "manual" && parsed.formula) {
    const v = fromScalar(new Calc(book).cell(s, r, c));
    return updateSheet(book, s, (sh) => putCell(sh, r, c, (x) => (x ? { ...x, value: v } : x ?? null)));
  }
  return recalc(book);
}

/** 범위의 셀 값 · 수식 지우기 (모양은 둔다) */
/** 넘침 앵커(array 있는 수식 칸)들이 넘겨 둔 값을 지운다 (앵커를 고치거나 지울 때) */
function dropSpills(sheet: Sheet, inside: (r: number, c: number) => boolean): Sheet {
  let out = sheet;
  for (const row of sheet.rows)
    for (const x of row.cells) {
      if (!x.array || !inside(row.index, x.col)) continue;
      const rg = parseRangeName(x.array);
      if (!rg) continue;
      for (const r2 of sheet.rows.filter((y) => y.index >= rg.r1 && y.index <= rg.r2))
        for (const y of r2.cells.filter((z) => z.col >= rg.c1 && z.col <= rg.c2)) {
          if ((r2.index === row.index && y.col === x.col) || y.formula || y.pinned) continue;
          out = putCell(out, r2.index, y.col, (old) => (old && old.style ? { col: y.col, value: { t: "empty" }, style: old.style } : null));
        }
    }
  return out;
}

export function clearRange(wb: Workbook, s: number, input: Range): Workbook {
  const rg = input;
  const sheet = dropSpills(wb.sheets[s], (r, c) => r >= rg.r1 && r <= rg.r2 && c >= rg.c1 && c <= rg.c2);
  const rows = sheet.rows.map((row) => {
    if (row.index < rg.r1 || row.index > rg.r2) return row;
    const cells = row.cells
      .map((c) => (c.col >= rg.c1 && c.col <= rg.c2 ? { col: c.col, value: { t: "empty" } as CellValue, style: c.style } : c))
      .filter((c) => !(c.value.t === "empty" && !c.formula && c.style === 0));
    return { ...row, cells };
  }).filter((row) => row.cells.length || row.height !== undefined || row.hidden || row.style !== undefined || row.outline || row.collapsed);
  return recalc(updateSheet(wb, s, (sh) => ({ ...sh, rows })));
}

/** 범위 모양 바꾸기 (열 · 행 전체를 고르면 쓰는 칸까지만) */
export function applyStyle(wb: Workbook, s: number, rg: Range, patch: (st: CellStyle) => CellStyle): Workbook {
  const sheet = wb.sheets[s];
  const ext = extent(sheet);
  const r2 = rg.r2 >= MAX_ROWS - 1 ? Math.max(rg.r1, ext.rows - 1) : rg.r2;
  const c2 = rg.c2 >= MAX_COLS - 1 ? Math.max(rg.c1, ext.cols - 1) : rg.c2;
  let book = wb;
  const memo = new Map<number, number>();
  const restyle = (id: number) => {
    let out = memo.get(id);
    if (out === undefined) {
      const d = deriveStyle(book, id, patch);
      book = d.wb;
      out = d.id;
      memo.set(id, out);
    }
    return out;
  };
  let sh = sheet;
  // 셀이 많으면 행마다 한 번에 고친다
  const rows = [...sh.rows];
  for (let r = rg.r1; r <= r2; r++) {
    const [ri, ok] = findRow(rows, r);
    const row: Row = ok ? { ...rows[ri], cells: [...rows[ri].cells] } : { index: r, cells: [] };
    for (let c = rg.c1; c <= c2; c++) {
      const [ci, cok] = findCell(row.cells, c);
      if (cok) row.cells[ci] = { ...row.cells[ci], style: restyle(row.cells[ci].style) };
      else {
        const st = restyle(baseStyle(sh, r, c));
        if (st !== 0) row.cells.splice(ci, 0, { col: c, value: { t: "empty" }, style: st });
      }
    }
    if (ok) rows[ri] = row;
    else if (row.cells.length) rows.splice(ri, 0, row);
  }
  sh = { ...sh, rows };
  const sheets = [...book.sheets];
  sheets[s] = { ...sh, dirty: true };
  return { ...book, sheets };
}

// ───────── 행 · 열 넣기 / 지우기 ─────────

export function insertDelete(wb: Workbook, s: number, rows: boolean, at: number, count: number): Workbook {
  if (count === 0) return wb;
  const target = wb.sheets[s];
  const change: StructChange = { sheet: target.name, rows, at, count };
  const shift = (i: number): number | null => {
    if (count > 0) return i >= at ? i + count : i;
    if (i < at) return i;
    if (i < at - count) return null;
    return i + count;
  };
  // 모든 시트의 수식 참조
  const sheets = wb.sheets.map((sh, k) => {
    let moved = sh;
    if (k === s) {
      if (rows) {
        const out: Row[] = [];
        for (const row of sh.rows) {
          const ni = shift(row.index);
          if (ni !== null && ni < MAX_ROWS) out.push({ ...row, index: ni });
        }
        moved = { ...sh, rows: out };
      } else {
        moved = {
          ...sh,
          rows: sh.rows
            .map((row) => ({ ...row, cells: row.cells.flatMap((c) => {
              const nc = shift(c.col);
              return nc === null || nc >= MAX_COLS ? [] : [{ ...c, col: nc }];
            }) }))
            .filter((row) => row.cells.length || row.height !== undefined || row.hidden || row.style !== undefined || row.outline || row.collapsed),
          cols: sh.cols.flatMap((ci) => {
            const r = adjustRange({ r1: 0, r2: 0, c1: ci.min, c2: ci.max }, false, at, count);
            return r ? [{ ...ci, min: r.c1, max: Math.min(r.c2, MAX_COLS - 1) }] : [];
          }),
        };
      }
      moved = {
        ...moved,
        merges: moved.merges.flatMap((m) => {
          const r = adjustRange(m, rows, at, count);
          return r && (r.r1 !== r.r2 || r.c1 !== r.c2) ? [r] : [];
        }),
        ops: [...(moved.ops ?? []), { rows, at, count }],
        // 보기용 범위들도 같이 옮긴다 (저장할 때는 원본 XML을 옮긴다)
        links: moved.links?.flatMap((l) => {
          const r = adjustRange(l.range, rows, at, count);
          return r ? [{ ...l, range: r }] : [];
        }),
        notes: moved.notes?.flatMap((n) => {
          const i = shift(rows ? n.row : n.col);
          return i === null ? [] : [rows ? { ...n, row: i } : { ...n, col: i }];
        }),
        threads: moved.threads?.flatMap((tr) => {
          const i = shift(rows ? tr.row : tr.col);
          return i === null ? [] : [rows ? { ...tr, row: i } : { ...tr, col: i }];
        }),
        // 지운 행 · 열의 스레드가 있으면 메모 부분을 모델에서 새로 쓴다
        threadsEdited: moved.threadsEdited || (moved.threads ?? []).some((tr) => shift(rows ? tr.row : tr.col) === null),
        conditional: moved.conditional?.flatMap((cf) => {
          const ranges = cf.ranges.flatMap((g) => adjustRange(g, rows, at, count) ?? []);
          return ranges.length ? [{ ...cf, ranges }] : [];
        }),
        validations: moved.validations?.flatMap((v) => {
          const ranges = v.ranges.flatMap((g) => adjustRange(g, rows, at, count) ?? []);
          return ranges.length ? [{ ...v, ranges }] : [];
        }),
        tables: moved.tables?.flatMap((tb) => {
          const range = adjustRange(tb.range, rows, at, count);
          if (!range) return [];
          // 머리글 행을 지우면 첫 데이터 행이 머리글이 된다 (Excel은 막지만 여기서는 표만 줄인다)
          const width = range.c2 - range.c1 + 1;
          let columns = tb.columns;
          if (!rows && width !== tb.columns.length) {
            const kept: string[] = [];
            for (let i = 0; i < tb.columns.length; i++) {
              const nc = shift(tb.range.c1 + i);
              if (nc !== null) kept.push(tb.columns[i]);
            }
            while (kept.length < width) kept.splice(Math.max(0, at - range.c1), 0, `열${kept.length + 1}`);
            columns = kept.slice(0, width);
          }
          return [{ ...tb, range, columns }];
        }),
        tablesEdited: moved.tables?.length ? true : moved.tablesEdited,
        autoFilter: (() => {
          const af = moved.autoFilter;
          if (!af) return af;
          const range = adjustRange(af.range, rows, at, count);
          // 머리글 행이 지워지면 필터도 없어진다
          if (!range || (rows && shift(af.range.r1) === null)) return undefined;
          const columns = rows
            ? af.columns
            : af.columns?.flatMap((fc) => {
                const c = shift(af.range.c1 + fc.col);
                return c === null ? [] : [{ ...fc, col: c - range.c1 }];
              });
          return { ...af, range, columns };
        })(),
        pictures: moved.pictures?.map((p) => {
          const idx = rows ? 2 : 0;
          const from = [...p.from] as typeof p.from;
          const to = p.to ? ([...p.to] as typeof p.from) : undefined;
          const ni = shift(from[idx]);
          from[idx] = ni ?? at;
          if (to) to[idx] = shift(to[idx]) ?? at;
          return { ...p, from, to };
        }),
      };
    }
    // 피벗 테이블: 자리(이 시트) · 원본 범위(모든 시트)
    if (moved.pivots?.length) {
      const pivots = moved.pivots.map((p) => {
        const pos = k === s ? shift(rows ? p.row : p.col) : rows ? p.row : p.col;
        const area = p.area && k === s ? adjustRange(p.area, rows, at, count) ?? undefined : p.area;
        const filterArea = p.filterArea && k === s ? adjustRange(p.filterArea, rows, at, count) ?? undefined : p.filterArea;
        return { ...p, source: adjustFormula(p.source, sh.name, change), ...(pos === null ? {} : rows ? { row: pos } : { col: pos }), area, filterArea, edited: true };
      });
      if (JSON.stringify(pivots) !== JSON.stringify(moved.pivots)) moved = { ...moved, pivots, pivotsEdited: true, dirty: true };
    }
    // 스파크라인: 그리는 칸(이 시트)과 데이터 범위(모든 시트)
    if (moved.sparklines?.length) {
      const sparklines = moved.sparklines
        .map((g) => ({
          ...g,
          items: g.items.flatMap((it) => {
            const pos = k === s ? shift(rows ? it.row : it.col) : rows ? it.row : it.col;
            if (pos === null) return [];
            const source = adjustFormula(it.source, sh.name, change);
            if (source.includes("#REF!")) return [];
            return [{ ...it, source, ...(rows ? { row: pos } : { col: pos }) }];
          }),
        }))
        .filter((g) => g.items.length);
      if (JSON.stringify(sparklines) !== JSON.stringify(moved.sparklines)) moved = { ...moved, sparklines, sparklinesEdited: true, dirty: true };
    }
    let touched = k === s;
    const newRows = moved.rows.map((row) => {
      let cells: Cell[] | null = null;
      row.cells.forEach((c, i) => {
        if (!c.formula) return;
        const f = adjustFormula(c.formula, sh.name, change);
        if (f !== c.formula) {
          cells ??= [...row.cells];
          cells[i] = { ...c, formula: f };
          touched = true;
        }
      });
      return cells ? { ...row, cells } : row;
    });
    return touched ? { ...moved, rows: newRows, dirty: true } : moved;
  });
  const definedNames = wb.definedNames?.map((d) => ({ ...d, value: adjustFormula(d.value, wb.sheets[d.sheet ?? 0]?.name ?? "", change) }));
  return recalc({ ...wb, sheets, definedNames });
}

// ───────── 병합 · 너비 · 높이 ─────────

export function mergeRange(wb: Workbook, s: number, rg: Range): Workbook {
  if (rg.r1 === rg.r2 && rg.c1 === rg.c2) return wb;
  return updateSheet(wb, s, (sh) => {
    // 왼쪽 위 값만 남기고 나머지 값은 지운다 (Excel과 같이)
    const rows = sh.rows.map((row) => {
      if (row.index < rg.r1 || row.index > rg.r2) return row;
      return { ...row, cells: row.cells.map((c) => (c.col >= rg.c1 && c.col <= rg.c2 && !(row.index === rg.r1 && c.col === rg.c1) ? { col: c.col, value: { t: "empty" } as CellValue, style: c.style } : c)) };
    });
    const merges = sh.merges.filter((m) => m.r2 < rg.r1 || m.r1 > rg.r2 || m.c2 < rg.c1 || m.c1 > rg.c2);
    return { ...sh, rows, merges: [...merges, rg] };
  });
}

export function unmergeRange(wb: Workbook, s: number, rg: Range): Workbook {
  return updateSheet(wb, s, (sh) => ({ ...sh, merges: sh.merges.filter((m) => m.r2 < rg.r1 || m.r1 > rg.r2 || m.c2 < rg.c1 || m.c1 > rg.c2) }));
}

export function setColWidth(wb: Workbook, s: number, c1: number, c2: number, width: number | null): Workbook {
  return updateSheet(wb, s, (sh) => {
    const out: ColInfo[] = [];
    for (const ci of sh.cols) {
      if (ci.max < c1 || ci.min > c2) {
        out.push(ci);
        continue;
      }
      if (ci.min < c1) out.push({ ...ci, max: c1 - 1 });
      if (ci.max > c2) out.push({ ...ci, min: c2 + 1 });
    }
    // 바꾸는 열마다 원래 모양 · 숨김을 이어받는다
    for (let c = c1; c <= c2; c++) {
      const old = colInfo(sh, c);
      const info: ColInfo = { ...old, min: c, max: c, width: width ?? undefined, hidden: width === 0 ? true : undefined };
      if (width === 0) info.width = old?.width;
      out.push(info);
    }
    out.sort((a, b) => a.min - b.min);
    // 이웃한 같은 열은 하나로
    const merged: ColInfo[] = [];
    for (const ci of out) {
      const last = merged[merged.length - 1];
      if (last && last.max + 1 === ci.min && last.width === ci.width && !!last.hidden === !!ci.hidden && last.style === ci.style) last.max = ci.max;
      else merged.push({ ...ci });
    }
    return { ...sh, cols: merged };
  });
}

export function setRowHeight(wb: Workbook, s: number, r1: number, r2: number, height: number | null): Workbook {
  return updateSheet(wb, s, (sh) => {
    const rows = [...sh.rows];
    for (let r = r1; r <= r2; r++) {
      const [i, ok] = findRow(rows, r);
      const row: Row = ok ? { ...rows[i] } : { index: r, cells: [] };
      row.height = height === null || height === 0 ? (height === 0 ? row.height : undefined) : height;
      row.hidden = height === 0 ? true : undefined;
      if (ok) rows[i] = row;
      else if (row.height !== undefined || row.hidden) rows.splice(i, 0, row);
    }
    return { ...sh, rows };
  });
}

// ───────── 시트 ─────────

export function addSheet(wb: Workbook, at: number): Workbook {
  let n = wb.sheets.length + 1;
  while (wb.sheets.some((s) => s.name === `Sheet${n}`)) n++;
  const sheet: Sheet = {
    name: `Sheet${n}`,
    part: "",
    sheetId: Math.max(0, ...wb.sheets.map((s) => s.sheetId)) + 1,
    rows: [],
    cols: [],
    defaultColWidth: wb.sheets[0]?.defaultColWidth ?? 8.43,
    defaultRowHeight: wb.sheets[0]?.defaultRowHeight ?? 15,
    merges: [],
    showGrid: true,
    dirty: true,
  };
  const sheets = [...wb.sheets];
  sheets.splice(at, 0, sheet);
  return { ...wb, sheets, definedNames: shiftLocalNames(wb, at, 1) };
}

function shiftLocalNames(wb: Workbook, at: number, by: number) {
  return wb.definedNames?.flatMap((d) => {
    if (d.sheet === undefined || d.sheet < at) return [d];
    if (by < 0 && d.sheet === at) return [];
    return [{ ...d, sheet: d.sheet + by }];
  });
}

export function sheetNameError(wb: Workbook, s: number, name: string): string | null {
  const n = name.trim();
  if (!n) return "이름을 넣어 주세요.";
  if (n.length > 31) return "시트 이름은 31자까지입니다.";
  if (/[\\/?*[\]:]/.test(n)) return "시트 이름에 \\ / ? * [ ] : 는 쓸 수 없습니다.";
  if (wb.sheets.some((x, k) => k !== s && x.name.toLowerCase() === n.toLowerCase())) return "같은 이름의 시트가 있습니다.";
  return null;
}

export function renameSheet(wb: Workbook, s: number, name: string): Workbook {
  const from = wb.sheets[s].name;
  const to = name.trim();
  if (from === to) return wb;
  const sheets = wb.sheets.map((sh, k) => {
    let touched = k === s;
    const rows = sh.rows.map((row) => {
      let cells: Cell[] | null = null;
      row.cells.forEach((c, i) => {
        if (!c.formula) return;
        const f = renameInFormula(c.formula, from, to);
        if (f !== c.formula) {
          cells ??= [...row.cells];
          cells[i] = { ...c, formula: f };
          touched = true;
        }
      });
      return cells ? { ...row, cells } : row;
    });
    const named = k === s ? { ...sh, name: to } : sh;
    return touched ? { ...named, rows, dirty: true } : named;
  });
  const definedNames = wb.definedNames?.map((d) => ({ ...d, value: renameInFormula(d.value, from, to) }));
  return { ...wb, sheets, definedNames };
}

export function deleteSheet(wb: Workbook, s: number): Workbook {
  if (wb.sheets.filter((x) => !x.hidden).length <= 1) return wb;
  const name = wb.sheets[s].name;
  const sheets = wb.sheets
    .filter((_, k) => k !== s)
    .map((sh) => {
      let touched = false;
      const rows = sh.rows.map((row) => {
        let cells: Cell[] | null = null;
        row.cells.forEach((c, i) => {
          if (!c.formula || !c.formula.toLowerCase().includes(name.toLowerCase())) return;
          const f = renameInFormula(c.formula, name, "\u0000DELETED");
          if (f !== c.formula) {
            cells ??= [...row.cells];
            cells[i] = { ...c, formula: f.replace(/(?:'\u0000DELETED'|\u0000DELETED)!\$?[A-Z]*\$?\d*(?::\$?[A-Z]*\$?\d*)?/g, "#REF!") };
            touched = true;
          }
        });
        return cells ? { ...row, cells } : row;
      });
      return touched ? { ...sh, rows, dirty: true } : sh;
    });
  const active = Math.min(wb.active >= s ? Math.max(0, wb.active - 1) : wb.active, sheets.length - 1);
  return recalc({ ...wb, sheets, active, definedNames: shiftLocalNames(wb, s, -1) });
}

// ───────── 복사 · 붙여 넣기 ─────────

export interface Clip {
  /** 복사한 범위 (상대 참조를 옮길 기준) */
  from: Range;
  cells: (Cell | undefined)[][];
  merges: Range[];
  text: string;
}

export function copyRange(wb: Workbook, s: number, rg: Range): Clip {
  const sheet = wb.sheets[s];
  const calc = new Calc(wb);
  const cells: (Cell | undefined)[][] = [];
  const lines: string[] = [];
  for (let r = rg.r1; r <= rg.r2; r++) {
    const row: (Cell | undefined)[] = [];
    const texts: string[] = [];
    for (let c = rg.c1; c <= rg.c2; c++) {
      const cell = getCell(sheet, r, c);
      row.push(cell);
      const v = cell ? (cell.formula ? calc.cell(s, r, c) : toScalar(cell.value)) : null;
      texts.push(v === null ? "" : isErr(v) ? v.e : String(v));
    }
    cells.push(row);
    lines.push(texts.join("\t"));
  }
  const merges = sheet.merges.filter((m) => m.r1 >= rg.r1 && m.r2 <= rg.r2 && m.c1 >= rg.c1 && m.c2 <= rg.c2);
  return { from: rg, cells, merges, text: lines.join("\n") };
}

/** 붙여 넣기: 복사한 셀(수식은 상대 참조를 옮긴다) 또는 바깥에서 온 글(탭 · 줄로 나눈 표) */
export function paste(wb: Workbook, s: number, at: { r: number; c: number }, clip: Clip | string, fill?: Range): Workbook {
  let book = wb;
  if (typeof clip === "string") {
    const lines = clip.replace(/\r\n?/g, "\n").replace(/\n$/, "").split("\n");
    lines.forEach((line, dr) =>
      line.split("\t").forEach((text, dc) => {
        book = setInputRaw(book, s, at.r + dr, at.c + dc, text);
      }),
    );
    return recalc(book);
  }
  const h = clip.cells.length;
  const w = clip.cells[0]?.length ?? 0;
  // 고른 범위가 복사한 크기의 배수면 되풀이해 채운다
  const reps = fill ? { r: Math.max(1, Math.floor((fill.r2 - fill.r1 + 1) / h)), c: Math.max(1, Math.floor((fill.c2 - fill.c1 + 1) / w)) } : { r: 1, c: 1 };
  book = updateSheet(book, s, (sh) => {
    let out = sh;
    for (let rr = 0; rr < reps.r; rr++)
      for (let cc = 0; cc < reps.c; cc++)
        clip.cells.forEach((row, dr) =>
          row.forEach((cell, dc) => {
            const r = at.r + rr * h + dr;
            const c = at.c + cc * w + dc;
            if (r >= MAX_ROWS || c >= MAX_COLS) return;
            out = putCell(out, r, c, () =>
              cell
                ? {
                    ...cell,
                    col: c,
                    formula: cell.formula ? moveFormula(cell.formula, r - (clip.from.r1 + dr), c - (clip.from.c1 + dc)) : undefined,
                    sst: undefined,
                    array: undefined,
                  }
                : null,
            );
          }),
        );
    const merges = clip.merges.map((m) => ({ r1: m.r1 - clip.from.r1 + at.r, r2: m.r2 - clip.from.r1 + at.r, c1: m.c1 - clip.from.c1 + at.c, c2: m.c2 - clip.from.c1 + at.c }));
    return { ...out, merges: [...out.merges.filter((m) => !merges.some((n) => !(m.r2 < n.r1 || m.r1 > n.r2 || m.c2 < n.c1 || m.c1 > n.c2))), ...merges] };
  });
  return recalc(book);
}

/** 계산 없이 입력 (붙여 넣기에서 여러 칸을 넣은 뒤 한 번에 계산) */
export function setInputRaw(wb: Workbook, s: number, r: number, c: number, input: string): Workbook {
  if (r >= MAX_ROWS || c >= MAX_COLS) return wb;
  const parsed = parseInput(input);
  const sheet = wb.sheets[s];
  const old = getCell(sheet, r, c);
  const style = old?.style ?? baseStyle(sheet, r, c);
  return updateSheet(wb, s, (sh) =>
    putCell(sh, r, c, () => (parsed.value.t === "empty" && !parsed.formula && style === 0 ? null : { col: c, value: parsed.value, formula: parsed.formula, style })),
  );
}

/** 아래로 채우기(Ctrl+D) · 오른쪽으로 채우기(Ctrl+R) */
export function fill(wb: Workbook, s: number, rg: Range, down: boolean): Workbook {
  const src: Range = down ? { ...rg, r2: rg.r1 } : { ...rg, c2: rg.c1 };
  const clip = copyRange(wb, s, src);
  const target: Range = down ? { ...rg, r1: rg.r1 + 1 } : { ...rg, c1: rg.c1 + 1 };
  if (target.r1 > target.r2 || target.c1 > target.c2) return wb;
  return paste(wb, s, { r: target.r1, c: target.c1 }, clip, target);
}

// ───────── 하이퍼링크 ─────────

/** 범위에 하이퍼링크를 단다 (url이 null이면 지운다). 빈 칸이면 주소를 글로, 글은 하이퍼링크 모양(파란 밑줄)으로. */
export function setLink(wb: Workbook, s: number, rg: Range, url: string | null): Workbook {
  const overlaps = (a: Range) => !(a.r2 < rg.r1 || a.r1 > rg.r2 || a.c2 < rg.c1 || a.c1 > rg.c2);
  let book = updateSheet(wb, s, (sh) => ({ ...sh, links: [...(sh.links ?? []).filter((l) => !overlaps(l.range)), ...(url ? [{ range: rg, url }] : [])] }));
  if (url) {
    const cell = getCell(book.sheets[s], rg.r1, rg.c1);
    if (!cell || (cell.value.t === "empty" && !cell.formula)) book = setInputRaw(book, s, rg.r1, rg.c1, url);
    book = applyStyle(book, s, { ...rg }, (st) => ({ ...st, font: { ...st.font, color: "#0563C1", underline: "single" } }));
  } else {
    book = applyStyle(book, s, { ...rg }, (st) => (st.font.color === "#0563C1" ? { ...st, font: { ...st.font, color: undefined, underline: undefined } } : st));
  }
  return recalc(book);
}

// ───────── 주소 글 ─────────

export function cellName(r: number, c: number): string {
  return `${colLetters(c)}${r + 1}`;
}

export function rangeName(rg: Range): string {
  return rg.r1 === rg.r2 && rg.c1 === rg.c2 ? cellName(rg.r1, rg.c1) : `${cellName(rg.r1, rg.c1)}:${cellName(rg.r2, rg.c2)}`;
}

/** 이름 상자 글 → 범위 ("B3", "A1:C5", "C:C", "2:4") */
export function parseRangeName(text: string): Range | null {
  const t = text.trim().toUpperCase().replace(/\$/g, "");
  const cell = /^([A-Z]{1,3})(\d+)$/;
  const parts = t.split(":");
  if (parts.length === 1) {
    const m = cell.exec(parts[0]);
    if (!m) return null;
    const r = Number(m[2]) - 1;
    const c = colIndex(m[1]);
    return r >= 0 && r < MAX_ROWS && c < MAX_COLS ? { r1: r, c1: c, r2: r, c2: c } : null;
  }
  if (parts.length !== 2) return null;
  const [a, b] = parts;
  const ma = cell.exec(a);
  const mb = cell.exec(b);
  if (ma && mb) {
    const r1 = Number(ma[2]) - 1;
    const r2 = Number(mb[2]) - 1;
    const c1 = colIndex(ma[1]);
    const c2 = colIndex(mb[1]);
    return { r1: Math.min(r1, r2), r2: Math.max(r1, r2), c1: Math.min(c1, c2), c2: Math.max(c1, c2) };
  }
  if (/^[A-Z]{1,3}$/.test(a) && /^[A-Z]{1,3}$/.test(b)) {
    const c1 = colIndex(a);
    const c2 = colIndex(b);
    return { r1: 0, r2: MAX_ROWS - 1, c1: Math.min(c1, c2), c2: Math.max(c1, c2) };
  }
  if (/^\d+$/.test(a) && /^\d+$/.test(b)) {
    const r1 = Number(a) - 1;
    const r2 = Number(b) - 1;
    return { r1: Math.min(r1, r2), r2: Math.max(r1, r2), c1: 0, c2: MAX_COLS - 1 };
  }
  return null;
}

/** 자동 합계: 고른 칸 위(없으면 왼쪽)의 숫자 범위로 =SUM() */
export function autoSumFormula(wb: Workbook, s: number, r: number, c: number): string {
  const sheet = wb.sheets[s];
  const isNum = (rr: number, cc: number) => {
    const cell = getCell(sheet, rr, cc);
    return !!cell && (cell.value.t === "number" || !!cell.formula);
  };
  let top = r - 1;
  while (top >= 0 && isNum(top, c)) top--;
  if (top < r - 1) return `SUM(${cellName(top + 1, c)}:${cellName(r - 1, c)})`;
  let left = c - 1;
  while (left >= 0 && isNum(r, left)) left--;
  if (left < c - 1) return `SUM(${cellName(r, left + 1)}:${cellName(r, c - 1)})`;
  return "SUM()";
}

export { quoteSheet };

// ───────── 데이터 표 (가상 분석) ─────────

const cellAddr = (text: string | undefined) => {
  if (!text) return null;
  const rg = parseRangeName(text.replace(/\$/g, ""));
  return rg ? { r: rg.r1, c: rg.c1 } : null;
};

/** 데이터 표 하나의 결과 값들을 채운다 */
function fillDataTable(wb: Workbook, s: number, anchor: Cell): Workbook {
  const dt = anchor.dataTable!;
  const area = parseRangeName(dt.ref.replace(/\$/g, ""));
  if (!area || area.r1 < 1 || area.c1 < 1) return wb;
  const in1 = cellAddr(dt.r1);
  const in2 = cellAddr(dt.r2);
  const sheet = wb.sheets[s];
  const raw = (r: number, c: number) => {
    const cell = getCell(sheet, r, c);
    return cell ? toScalar(cell.value) : null;
  };
  // 입력 칸에 값을 넣고 (수식이면 값으로) 수식 칸을 계산
  const withInputs = (pairs: [{ r: number; c: number }, ReturnType<typeof raw>][]) => {
    let book = wb;
    for (const [p, v] of pairs) book = updateSheet(book, s, (sh) => putCell(sh, p.r, p.c, (old) => ({ col: p.c, value: fromScalar(v), style: old?.style ?? 0 })));
    return new Calc(book);
  };
  const results: { r: number; c: number; v: ReturnType<typeof raw> }[] = [];
  for (let r = area.r1; r <= area.r2; r++)
    for (let c = area.c1; c <= area.c2; c++) {
      let v: ReturnType<typeof raw> = null;
      if (dt.dt2D && in1 && in2) v = withInputs([[in1, raw(area.r1 - 1, c)], [in2, raw(r, area.c1 - 1)]]).cell(s, area.r1 - 1, area.c1 - 1);
      else if (dt.dtr && in1) v = withInputs([[in1, raw(area.r1 - 1, c)]]).cell(s, r, area.c1 - 1);
      else if (in1) v = withInputs([[in1, raw(r, area.c1 - 1)]]).cell(s, area.r1 - 1, c);
      results.push({ r, c, v });
    }
  return updateSheet(wb, s, (sh) => {
    let x = sh;
    for (const { r, c, v } of results) x = putCell(x, r, c, (old) => ({ ...(old ?? { col: c, style: 0 }), col: c, value: fromScalar(v), sst: undefined }));
    return x;
  });
}

/** 통합 문서의 모든 데이터 표를 다시 계산 */
export function computeDataTables(wb: Workbook): Workbook {
  let out = wb;
  wb.sheets.forEach((sh, s) => {
    for (const row of sh.rows) for (const cell of row.cells) if (cell.dataTable) out = fillDataTable(out, s, cell);
  });
  return out;
}
