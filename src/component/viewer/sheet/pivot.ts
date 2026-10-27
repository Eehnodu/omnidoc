/** 피벗 테이블: 원본 범위를 행 · 열 · 값 · 필터 필드로 요약해 시트 칸에 그린다 (Excel 압축 형식처럼) */
import { CellValue, PivotTable, Range, Sheet, Workbook } from "../../../types/sheet";
import { Calc, deriveStyle, digitWidth, pxToWidth, putCell, recalc, setColWidth, updateSheet } from "./model";
import { parseRef } from "./chart";
import { Scalar } from "./formula/eval";
import { formatValue } from "./numfmt";

export const PIVOT_FUNCS: { func: string; label: string }[] = [
  { func: "sum", label: "합계" },
  { func: "count", label: "개수" },
  { func: "average", label: "평균" },
  { func: "max", label: "최대" },
  { func: "min", label: "최소" },
  { func: "product", label: "곱" },
];
export const funcLabel = (f: string) => PIVOT_FUNCS.find((x) => x.func === f)?.label ?? "합계";

/** 원본: 머리글(필드 이름)과 레코드들 */
export function pivotSource(wb: Workbook, p: PivotTable): { fields: string[]; records: Scalar[][] } | null {
  const src = parseRef(wb, p.source);
  if (!src) return null;
  const calc = new Calc(wb);
  const { r1, c1, r2, c2 } = src.range;
  const fields: string[] = [];
  for (let c = c1; c <= c2; c++) {
    const v = calc.cell(src.sheet, r1, c);
    fields.push(v === null || v === "" ? `열${c - c1 + 1}` : String(v));
  }
  const records: Scalar[][] = [];
  for (let r = r1 + 1; r <= r2; r++) {
    const row = fields.map((_, i) => calc.cell(src.sheet, r, c1 + i));
    if (row.every((v) => v === null || v === "")) continue;
    records.push(row);
  }
  return { fields, records };
}

const keyText = (v: Scalar) => (v === null || v === "" ? "(비어 있음)" : typeof v === "object" ? v.e : String(v));
/** Excel처럼 항목은 오름차순 (숫자 < 글) */
const cmp = (a: string, b: string) => {
  const na = Number(a);
  const nb = Number(b);
  if (a !== "" && b !== "" && Number.isFinite(na) && Number.isFinite(nb)) return na - nb;
  if (a === "(비어 있음)") return 1;
  if (b === "(비어 있음)") return -1;
  return a < b ? -1 : a > b ? 1 : 0;
};

function aggregate(func: string, vals: Scalar[]): number | null {
  const nums = vals.filter((v): v is number => typeof v === "number");
  switch (func) {
    case "count":
      return vals.filter((v) => v !== null && v !== "").length;
    case "average":
      return nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : null;
    case "max":
      return nums.length ? Math.max(...nums) : null;
    case "min":
      return nums.length ? Math.min(...nums) : null;
    case "product":
      return nums.length ? nums.reduce((a, b) => a * b, 1) : null;
    default:
      return nums.length || vals.length ? nums.reduce((a, b) => a + b, 0) : null;
  }
}

export interface PivotCell {
  r: number;
  c: number;
  v: CellValue;
  /** header · label · total · value · grand */
  kind: string;
  indent?: number;
}

/** 표 그리기: 칸 목록과 차지하는 범위 (필터 행은 위쪽 따로) */
export function layoutPivot(wb: Workbook, p: PivotTable): { cells: PivotCell[]; area: Range; filterArea: Range | null } | null {
  const src = pivotSource(wb, p);
  if (!src) return null;
  const idx = (name: string) => src.fields.findIndex((f) => f.toLowerCase() === name.toLowerCase());
  const rowF = p.rows.map(idx).filter((i) => i >= 0);
  const colF = p.cols.map(idx).filter((i) => i >= 0);
  const vals = p.values.filter((v) => idx(v.field) >= 0);
  // 필터 · 숨긴 항목 (슬라이서) · 날짜 기간 (시간 표시 막대)
  let records = src.records;
  for (const f of p.filters) {
    const i = idx(f.field);
    if (i < 0 || !f.item) continue;
    records = records.filter((rec) => keyText(rec[i]) === f.item);
  }
  for (const h of p.hidden ?? []) {
    const i = idx(h.field);
    if (i < 0 || !h.items.length) continue;
    const hide = new Set(h.items);
    records = records.filter((rec) => !hide.has(keyText(rec[i])));
  }
  if (p.dateFilter) {
    const i = idx(p.dateFilter.field);
    const { start, end } = p.dateFilter;
    if (i >= 0) records = records.filter((rec) => typeof rec[i] === "number" && Math.floor(rec[i] as number) >= start && Math.floor(rec[i] as number) <= end);
  }
  const r0 = p.row;
  const c0 = p.col;
  const cells: PivotCell[] = [];
  const text = (s: string): CellValue => ({ t: "text", v: s });
  const num = (n: number | null): CellValue => (n === null ? { t: "empty" } : { t: "number", v: n });
  // 필터 행 (표 위)
  const nf = p.filters.length;
  p.filters.forEach((f, k) => {
    cells.push({ r: r0 - 1 - nf + k, c: c0, v: text(f.field), kind: "header" });
    cells.push({ r: r0 - 1 - nf + k, c: c0 + 1, v: text(f.item ?? "(모두)"), kind: "label" });
  });
  const filterArea = nf ? { r1: r0 - 1 - nf, c1: c0, r2: r0 - 2, c2: c0 + 1 } : null;
  const valueName = (v: PivotTable["values"][number]) => v.name || `${funcLabel(v.func)} : ${v.field}`;
  if (!vals.length && !rowF.length && !colF.length) {
    cells.push({ r: r0, c: c0, v: text("피벗 테이블을 만들려면 필드 목록에서 필드를 고르세요"), kind: "label" });
    return { cells, area: { r1: r0, c1: c0, r2: r0 + 2, c2: c0 + 2 }, filterArea };
  }
  // 열 키 (열 필드 값 조합)
  const colKeys: string[][] = [];
  {
    const seen = new Set<string>();
    for (const rec of records) {
      const k = colF.map((i) => keyText(rec[i]));
      const j = k.join("\u0001");
      if (!seen.has(j)) {
        seen.add(j);
        colKeys.push(k);
      }
    }
    colKeys.sort((a, b) => {
      for (let i = 0; i < a.length; i++) {
        const d = cmp(a[i], b[i]);
        if (d) return d;
      }
      return 0;
    });
  }
  const V = Math.max(1, vals.length);
  const hasCols = colF.length > 0;
  const colCount = (hasCols ? colKeys.length + 1 : 1) * V; // +1 총합계
  // 머리글 행 수
  const headerRows = hasCols ? 1 + colF.length + (V > 1 ? 1 : 0) : 1;
  let r = r0;
  if (hasCols) {
    cells.push({ r, c: c0, v: text(V === 1 ? valueName(vals[0]) : ""), kind: "header" });
    cells.push({ r, c: c0 + 1, v: text("열 레이블"), kind: "header" });
    r++;
    // 열 필드 단계마다 한 행
    for (let lv = 0; lv < colF.length; lv++, r++) {
      if (lv === colF.length - 1 && V === 1) cells.push({ r, c: c0, v: text(rowF.length ? "행 레이블" : ""), kind: "header" });
      colKeys.forEach((k, ci) => {
        const prev = colKeys[ci - 1];
        if (lv === colF.length - 1 || !prev || prev.slice(0, lv + 1).join("\u0001") !== k.slice(0, lv + 1).join("\u0001")) cells.push({ r, c: c0 + 1 + ci * V, v: text(k[lv]), kind: "header" });
      });
      if (lv === 0) cells.push({ r, c: c0 + 1 + colKeys.length * V, v: text("총합계"), kind: "header" });
    }
    if (V > 1) {
      cells.push({ r, c: c0, v: text(rowF.length ? "행 레이블" : ""), kind: "header" });
      for (let ci = 0; ci <= colKeys.length; ci++) vals.forEach((v, vi) => cells.push({ r, c: c0 + 1 + ci * V + vi, v: text(ci === colKeys.length ? `총 ${valueName(v)}` : valueName(v)), kind: "header" }));
      r++;
    }
  } else {
    cells.push({ r, c: c0, v: text(rowF.length ? "행 레이블" : ""), kind: "header" });
    vals.forEach((v, vi) => cells.push({ r, c: c0 + 1 + vi, v: text(valueName(v)), kind: "header" }));
    r++;
  }
  void headerRows;
  // 값 칸 채우기: 레코드 묶음 → 열마다 값
  const valueRow = (recs: Scalar[][], rr: number, kind: string) => {
    if (hasCols) {
      colKeys.forEach((k, ci) => {
        const inCol = recs.filter((rec) => colF.every((i, j) => keyText(rec[i]) === k[j]));
        vals.forEach((v, vi) => {
          const n = inCol.length ? aggregate(v.func, inCol.map((rec) => rec[idx(v.field)])) : null;
          if (n !== null) cells.push({ r: rr, c: c0 + 1 + ci * V + vi, v: num(n), kind });
        });
      });
      vals.forEach((v, vi) => cells.push({ r: rr, c: c0 + 1 + colKeys.length * V + vi, v: num(aggregate(v.func, recs.map((rec) => rec[idx(v.field)]))), kind: kind === "value" ? "total" : kind }));
    } else vals.forEach((v, vi) => cells.push({ r: rr, c: c0 + 1 + vi, v: num(aggregate(v.func, recs.map((rec) => rec[idx(v.field)]))), kind }));
  };
  // 행: 압축 형식 (상위 항목 행에 소계, 하위는 들여쓰기)
  const walk = (recs: Scalar[][], level: number) => {
    if (level >= rowF.length) return;
    const groups = new Map<string, Scalar[][]>();
    for (const rec of recs) {
      const k = keyText(rec[rowF[level]]);
      const list = groups.get(k);
      if (list) list.push(rec);
      else groups.set(k, [rec]);
    }
    for (const k of [...groups.keys()].sort(cmp)) {
      const g = groups.get(k)!;
      const parent = level < rowF.length - 1;
      cells.push({ r, c: c0, v: text(k), kind: parent ? "subtotal" : "label", indent: level });
      valueRow(g, r, parent ? "subtotal" : "value");
      r++;
      walk(g, level + 1);
    }
  };
  if (rowF.length) walk(records, 0);
  // 총합계 행
  cells.push({ r, c: c0, v: text("총합계"), kind: "grand" });
  valueRow(records, r, "grand");
  const area = { r1: r0, c1: c0, r2: r, c2: c0 + colCount };
  return { cells, area, filterArea };
}

/** 피벗 결과를 시트에 쓴다 (예전 자리는 지우고). 범위 정보를 피벗에 기록한다 */
export function renderPivot(wb: Workbook, s: number, name: string): Workbook {
  const p = wb.sheets[s].pivots?.find((x) => x.name === name);
  if (!p) return wb;
  const out = layoutPivot(wb, p);
  if (!out) return wb;
  // 모양: 머리글 · 소계 · 총합계
  let book = wb;
  const styleFor = (kind: string, indent = 0) => {
    const d = deriveStyle(book, 0, (st) => {
      if (kind === "header") return { ...st, font: { ...st.font, bold: true }, fill: "#DDEBF7", bottom: { style: "thin", color: "#9BC2E6" } };
      if (kind === "grand") return { ...st, font: { ...st.font, bold: true }, fill: "#DDEBF7", top: { style: "thin", color: "#9BC2E6" } };
      if (kind === "subtotal") return { ...st, font: { ...st.font, bold: true }, indent, hAlign: "left" };
      if (kind === "label") return { ...st, indent, hAlign: indent ? "left" : undefined };
      return { ...st, numFmt: "#,##0" };
    });
    book = d.wb;
    return d.id;
  };
  const styleCache = new Map<string, number>();
  const sid = (kind: string, indent = 0, value = false) => {
    const key = `${kind}:${indent}:${value}`;
    if (!styleCache.has(key)) {
      if (value && (kind === "grand" || kind === "subtotal")) {
        const base = styleFor(kind, indent);
        const d = deriveStyle(book, base, (st) => ({ ...st, numFmt: "#,##0", indent: 0, hAlign: undefined }));
        book = d.wb;
        styleCache.set(key, d.id);
      } else styleCache.set(key, styleFor(value ? "value" : kind, indent));
    }
    return styleCache.get(key)!;
  };
  const clearAreas = [p.area, p.filterArea].filter(Boolean) as Range[];
  // 모양 번호를 먼저 다 만든다 (updateSheet 안에서 만들면 통합 문서 모양 목록이 사라진다)
  const ids = out.cells.map((cell) => sid(cell.kind, cell.indent ?? 0, cell.v.t === "number"));
  book = updateSheet(book, s, (sh) => {
    let x: Sheet = sh;
    for (const a of clearAreas) for (const row of x.rows.filter((rw) => rw.index >= a.r1 && rw.index <= a.r2)) for (const c of row.cells.filter((cc) => cc.col >= a.c1 && cc.col <= a.c2)) x = putCell(x, row.index, c.col, () => null);
    out.cells.forEach((cell, i) => {
      x = putCell(x, cell.r, cell.c, () => ({ col: cell.c, value: cell.v, style: ids[i] }));
    });
    return { ...x, pivots: (x.pivots ?? []).map((q) => (q.name === name ? { ...q, area: out.area, filterArea: out.filterArea ?? undefined } : q)) };
  });
  book = recalc(book);
  // 열 너비 자동 맞춤 (Excel 은 피벗을 고칠 때마다 맞춘다)
  const mdw = digitWidth(book.defaultFont);
  const widest = new Map<number, number>();
  out.cells.forEach((cell, i) => {
    const st = book.styles[ids[i]];
    const text = cell.v.t === "empty" ? "" : formatValue(cell.v, st?.numFmt ?? "General", book.date1904).text;
    const px = textPx(text, st?.font?.bold ?? false, mdw) + (cell.indent ?? 0) * mdw * 1.5 + 10;
    widest.set(cell.c, Math.max(widest.get(cell.c) ?? 0, px));
  });
  for (const [c, px] of widest) book = setColWidth(book, s, c, c, Math.max(pxToWidth(px, mdw), 8.43));
  return book;
}

let measureCtx: CanvasRenderingContext2D | null | undefined;
/** 글 너비 (px): 캔버스가 있으면 재고, 없으면 글자 수로 어림 */
function textPx(text: string, bold: boolean, mdw: number): number {
  if (measureCtx === undefined) measureCtx = typeof document !== "undefined" ? (document.createElement("canvas").getContext("2d") ?? null) : null;
  if (measureCtx) {
    measureCtx.font = `${bold ? 700 : 400} ${Math.round(mdw * 1.85)}px "Malgun Gothic", sans-serif`;
    const w = measureCtx.measureText(text).width;
    if (w > 0 || !text) return w;
  }
  let n = 0;
  // 한글 · 한자 · 전각은 두 자 남짓
  for (const ch of text) n += ch.charCodeAt(0) >= 0x1100 ? 1.8 : 1;
  return n * mdw * (bold ? 1.08 : 1);
}

/** 새 피벗 이름 (통합 문서에서 겹치지 않게) */
export function newPivotName(wb: Workbook): string {
  const taken = new Set(wb.sheets.flatMap((s) => s.pivots?.map((p) => p.name) ?? []));
  let n = 1;
  while (taken.has(`피벗 테이블${n}`)) n++;
  return `피벗 테이블${n}`;
}

export function updatePivot(wb: Workbook, s: number, name: string, patch: Partial<PivotTable>): Workbook {
  const book = updateSheet(wb, s, (sh) => ({ ...sh, pivots: (sh.pivots ?? []).map((p) => (p.name === name ? { ...p, ...patch, edited: true } : p)), pivotsEdited: true }));
  return renderPivot(book, s, name);
}

export function pivotAt(sheet: Sheet, r: number, c: number): PivotTable | undefined {
  return sheet.pivots?.find((p) => (p.area && r >= p.area.r1 && r <= p.area.r2 && c >= p.area.c1 && c <= p.area.c2) || (p.filterArea && r >= p.filterArea.r1 && r <= p.filterArea.r2 && c >= p.filterArea.c1 && c <= p.filterArea.c2));
}

/** 필드가 숫자 필드인지 (값에 넣을지 행에 넣을지 고를 때) */
export function numericField(wb: Workbook, p: PivotTable, field: string): boolean {
  const src = pivotSource(wb, p);
  if (!src) return false;
  const i = src.fields.indexOf(field);
  const vals = src.records.map((r) => r[i]).filter((v) => v !== null && v !== "");
  return vals.length > 0 && vals.every((v) => typeof v === "number");
}

/** 필터에 쓸 항목들 */
export function fieldItems(wb: Workbook, p: PivotTable, field: string): string[] {
  const src = pivotSource(wb, p);
  if (!src) return [];
  const i = src.fields.indexOf(field);
  return [...new Set(src.records.map((r) => keyText(r[i])))].sort(cmp);
}

/** 필드 첫 값의 표시 형식 (날짜 항목을 날짜로 보이기) */
export function fieldFormat(wb: Workbook, p: PivotTable, field: string): string {
  const src = parseRef(wb, p.source);
  if (!src) return "General";
  const sheet = wb.sheets[src.sheet];
  const k = pivotSource(wb, p)?.fields.findIndex((f) => f.toLowerCase() === field.toLowerCase()) ?? -1;
  if (k < 0) return "General";
  for (let r = src.range.r1 + 1; r <= src.range.r2; r++) {
    const cell = sheet.rows.find((x) => x.index === r)?.cells.find((x) => x.col === src.range.c1 + k);
    if (cell && cell.value.t === "number") return wb.styles[cell.style]?.numFmt ?? "General";
  }
  return "General";
}

/** 날짜 필드들 (시간 표시 막대에 쓸 수 있는 것) */
export function dateFields(wb: Workbook, p: PivotTable): string[] {
  const src = pivotSource(wb, p);
  if (!src) return [];
  return src.fields.filter((f, i) => {
    const vals = src.records.map((r) => r[i]).filter((v) => v !== null && v !== "");
    if (!vals.length || !vals.every((v) => typeof v === "number")) return false;
    const fmt = fieldFormat(wb, p, f).toLowerCase().replace(/"[^"]*"|\[[^\]]*\]/g, "");
    return /[ymd]/.test(fmt) && fmt !== "general";
  });
}

/** 통합 문서 전체에서 피벗 찾기 (슬라이서는 다른 시트 피벗을 거를 수 있다) */
export function findPivot(wb: Workbook, name: string | undefined): { s: number; p: PivotTable } | null {
  if (!name) return null;
  for (let s = 0; s < wb.sheets.length; s++) {
    const p = wb.sheets[s].pivots?.find((x) => x.name === name);
    if (p) return { s, p };
  }
  return null;
}

/** 필드의 숨긴 항목 바꾸기 (빈 목록이면 모두 보이기) */
export function setPivotHidden(wb: Workbook, s: number, name: string, field: string, items: string[]): Workbook {
  const p = wb.sheets[s].pivots?.find((x) => x.name === name);
  if (!p) return wb;
  const rest = (p.hidden ?? []).filter((h) => h.field !== field);
  return updatePivot(wb, s, name, { hidden: items.length ? [...rest, { field, items }] : rest });
}

export const valueText = (v: CellValue, fmt = "General") => formatValue(v, fmt).text;
