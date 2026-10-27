/** 슬라이서: 표 열 값 단추로 표를 거르는 창 */
import { SheetSlicer, Workbook } from "../../../types/sheet";
import { updateSheet } from "./model";
import { filterTable } from "./tables";
import { shownText } from "./data";
import { fieldFormat, fieldItems, findPivot, setPivotHidden, updatePivot } from "./pivot";
import { formatValue } from "./numfmt";

export const SLICER_STYLES = ["SlicerStyleLight1", "SlicerStyleLight2", "SlicerStyleLight3", "SlicerStyleLight4", "SlicerStyleLight5", "SlicerStyleLight6", "SlicerStyleDark1", "SlicerStyleDark2", "SlicerStyleDark3", "SlicerStyleDark4", "SlicerStyleDark5", "SlicerStyleDark6", "SlicerStyleOther1", "SlicerStyleOther2"];

/** 스타일 → (머리글 · 고른 단추 · 안 고른 단추) 색 */
export function slicerColors(style?: string): { head: string; on: string; off: string; text: string } {
  const accents = ["#4472C4", "#ED7D31", "#A5A5A5", "#FFC000", "#5B9BD5", "#70AD47"];
  const m = /(Light|Dark|Other)(\d)/.exec(style ?? "SlicerStyleLight1");
  const k = Math.max(0, Math.min(5, Number(m?.[2] ?? 1) - 1));
  const a = accents[k];
  if (m?.[1] === "Dark") return { head: "#FFFFFF", on: a, off: "#D9D9D9", text: "#FFFFFF" };
  if (m?.[1] === "Other") return { head: "#000000", on: k ? "#7F7F7F" : "#BFBFBF", off: "#F2F2F2", text: "#000000" };
  return { head: "#000000", on: `${a}55`, off: "#FFFFFF", text: "#000000" };
}

const cacheName = (wb: Workbook, column: string) => {
  const base = `슬라이서_${column.replace(/[^\p{L}\p{N}_]+/gu, "_")}`;
  const taken = new Set([...(wb.definedNames ?? []).map((n) => n.name.toLowerCase()), ...wb.sheets.flatMap((s) => s.slicers?.map((x) => x.cache.toLowerCase()) ?? [])]);
  let name = base;
  for (let i = 1; taken.has(name.toLowerCase()); i++) name = `${base}${i}`;
  return name;
};

const slicerName = (wb: Workbook, column: string) => {
  const taken = new Set(wb.sheets.flatMap((s) => s.slicers?.map((x) => x.name.toLowerCase()) ?? []));
  let name = column;
  for (let i = 1; taken.has(name.toLowerCase()); i++) name = `${column} ${i}`;
  return name;
};

/** 삽입 › 슬라이서: 표의 열마다 하나씩 (고른 칸 오른쪽에 계단식으로) */
export function addSlicers(wb: Workbook, s: number, table: string, columns: string[], at: { r: number; c: number }): Workbook {
  let book = wb;
  const t = wb.sheets[s].tables?.find((x) => x.name === table);
  if (!t) return wb;
  columns.forEach((col, i) => {
    const cache = cacheName(book, col);
    const name = slicerName(book, col);
    const slicer: SheetSlicer = { name, caption: col, cache, table, column: col };
    book = { ...book, definedNames: [...(book.definedNames ?? []), { name: cache, value: "#N/A" }] };
    book = updateSheet(book, s, (sh) => ({
      ...sh,
      slicers: [...(sh.slicers ?? []), slicer],
      slicersEdited: true,
      pictures: [...(sh.pictures ?? []), { image: "", from: [at.c, 8 + i * 24, at.r, 8 + i * 24], size: [192, 200], slicer: name }],
      picsEdited: true,
      dirty: true,
    }));
  });
  return book;
}

/** 삽입 › 슬라이서 (피벗): 필드마다 하나씩. 피벗을 새로 써야 캐시 번호가 생기므로 고친 것으로 표시한다 */
export function addPivotSlicers(wb: Workbook, s: number, pivot: string, fields: string[], at: { r: number; c: number }): Workbook {
  let book = wb;
  fields.forEach((field, i) => {
    const cache = cacheName(book, field);
    const name = slicerName(book, field);
    const slicer: SheetSlicer = { name, caption: field, cache, table: pivot, column: field, pivot: true };
    book = { ...book, definedNames: [...(book.definedNames ?? []), { name: cache, value: "#N/A" }] };
    book = updateSheet(book, s, (sh) => ({
      ...sh,
      slicers: [...(sh.slicers ?? []), slicer],
      slicersEdited: true,
      pictures: [...(sh.pictures ?? []), { image: "", from: [at.c, 8 + i * 24, at.r, 8 + i * 24], size: [192, 200], slicer: name }],
      picsEdited: true,
      dirty: true,
    }));
  });
  const f = findPivot(book, pivot);
  return f ? updatePivot(book, f.s, pivot, {}) : book;
}

/** 슬라이서 지우기: 그림 · 슬라이서 · 캐시 이름 (같은 캐시를 쓰는 다른 슬라이서가 없으면) · 표 필터 */
export function removeSlicer(wb: Workbook, s: number, name: string): Workbook {
  const sl = wb.sheets[s].slicers?.find((x) => x.name === name);
  if (!sl) return wb;
  let book = updateSheet(wb, s, (sh) => {
    const i = sh.pictures?.findIndex((p) => p.slicer === name) ?? -1;
    const p = i >= 0 ? sh.pictures![i] : undefined;
    return {
      ...sh,
      slicers: sh.slicers?.filter((x) => x.name !== name),
      slicersEdited: true,
      pictures: sh.pictures?.filter((_, k) => k !== i),
      removedPictures: p?.raw !== undefined ? [...(sh.removedPictures ?? []), p.raw] : sh.removedPictures,
      picsEdited: true,
      dirty: true,
    };
  });
  const shared = book.sheets.some((sh) => sh.slicers?.some((x) => x.cache === sl.cache));
  if (!shared) book = { ...book, definedNames: (book.definedNames ?? []).filter((n) => n.name !== sl.cache) };
  if (sl.table && sl.column && !sl.pivot) {
    const t = book.sheets[s].tables?.find((x) => x.name === sl.table);
    const col = t?.columns.indexOf(sl.column) ?? -1;
    if (t && col >= 0) book = filterTable(book, s, t.name, t.range.c1 + col, null);
  }
  return book;
}

/** 슬라이서 항목: 표 열의 값들 (가나다) · 지금 보이는지 */
export function slicerItems(wb: Workbook, s: number, sl: SheetSlicer): { value: string; on: boolean; has: boolean; label?: string }[] {
  if (sl.pivot) {
    const f = findPivot(wb, sl.table);
    if (!f || !sl.column) return [];
    const hidden = new Set(f.p.hidden?.find((h) => h.field === sl.column)?.items ?? []);
    const fmt = fieldFormat(wb, f.p, sl.column);
    return fieldItems(wb, f.p, sl.column).map((value) => ({ value, on: !hidden.has(value), has: true, label: fmt !== "General" && value !== "" && Number.isFinite(Number(value)) ? formatValue({ t: "number", v: Number(value) }, fmt, wb.date1904).text : undefined }));
  }
  const sheet = wb.sheets[s];
  const t = sheet.tables?.find((x) => x.name === sl.table);
  if (!t || !sl.column) return [];
  const col = t.columns.indexOf(sl.column);
  if (col < 0) return [];
  const r1 = t.header ? t.range.r1 + 1 : t.range.r1;
  const r2 = t.totals ? t.range.r2 - 1 : t.range.r2;
  const vals = new Set<string>();
  for (let r = r1; r <= r2; r++) vals.add(shownText(wb, sheet, r, t.range.c1 + col));
  const f = t.filterColumns?.find((x) => x.col === col);
  // 다른 열 필터로 이미 숨은 값은 흐리게 (Excel: 데이터 없는 항목)
  const visible = new Set<string>();
  for (let r = r1; r <= r2; r++) {
    const row = sheet.rows.find((x) => x.index === r);
    const hiddenByOther = !!row?.hidden && !(f && !f.values.includes(shownText(wb, sheet, r, t.range.c1 + col)));
    if (!hiddenByOther) visible.add(shownText(wb, sheet, r, t.range.c1 + col));
  }
  return [...vals].sort((a, b) => (a === "" ? 1 : b === "" ? -1 : a.localeCompare(b, "ko", { numeric: true }))).map((value) => ({ value, on: !f || (value === "" ? !!f.blank : f.values.includes(value)), has: visible.has(value) }));
}

/** 항목 누르기: 하나만 (multi 면 켜고 끄기) */
export function pickSlicerItem(wb: Workbook, s: number, sl: SheetSlicer, value: string | null, multi: boolean): Workbook {
  if (sl.pivot) {
    const f = findPivot(wb, sl.table);
    if (!f || !sl.column) return wb;
    if (value === null) return setPivotHidden(wb, f.s, f.p.name, sl.column, []);
    const items = slicerItems(wb, s, sl);
    let on = items.filter((x) => x.on).map((x) => x.value);
    if (!multi || on.length === items.length) on = [value];
    else on = on.includes(value) ? on.filter((x) => x !== value) : [...on, value];
    if (!on.length) on = items.map((x) => x.value);
    return setPivotHidden(wb, f.s, f.p.name, sl.column, items.filter((x) => !on.includes(x.value)).map((x) => x.value));
  }
  const t = wb.sheets[s].tables?.find((x) => x.name === sl.table);
  if (!t || !sl.column) return wb;
  const col = t.columns.indexOf(sl.column);
  if (col < 0) return wb;
  if (value === null) return filterTable(wb, s, t.name, t.range.c1 + col, null);
  const items = slicerItems(wb, s, sl);
  let on = items.filter((x) => x.on).map((x) => x.value);
  const all = on.length === items.length;
  if (!multi) on = [value];
  else if (all) on = [value];
  else on = on.includes(value) ? on.filter((x) => x !== value) : [...on, value];
  if (!on.length || on.length === items.length) return filterTable(wb, s, t.name, t.range.c1 + col, null);
  return filterTable(wb, s, t.name, t.range.c1 + col, on);
}
