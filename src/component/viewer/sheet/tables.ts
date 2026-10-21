/** 표(ListObject): 스타일 그리기 · 만들기 · 이름 바꾸기 · 범위로 바꾸기 · 머리글 맞추기 · 구조적 참조 고치기 */
import { CellStyle, Edge, Range, Sheet, SheetTable, Workbook } from "../../../types/sheet";
import { colLetters, tokenize } from "./formula/parse";
import { parseSpec, resolveSpec, TableArea, writeSpec } from "./formula/structured";
export { qualifyStructRefs } from "./formula/structured";
import { getCell, putCell, recalc, setInput, updateSheet } from "./model";
import { shownText } from "./data";
import { insertCells } from "./editing";

// ───────── 찾기 ─────────

export function tableAt(sheet: Sheet, r: number, c: number): SheetTable | undefined {
  return sheet.tables?.find((t) => r >= t.range.r1 && r <= t.range.r2 && c >= t.range.c1 && c <= t.range.c2);
}

export function findTable(wb: Workbook, name: string): { sheet: number; table: SheetTable } | null {
  const n = name.toLowerCase();
  for (let s = 0; s < wb.sheets.length; s++) {
    const t = wb.sheets[s].tables?.find((x) => x.name.toLowerCase() === n);
    if (t) return { sheet: s, table: t };
  }
  return null;
}

export const tableArea = (s: number, t: SheetTable): TableArea => ({ sheet: s, ...t.range, header: t.header, totals: !!t.totals, columns: t.columns });

/** 통합 문서에서 겹치지 않는 새 표 이름 (표1, 표2 …) */
export function newTableName(wb: Workbook): string {
  const taken = new Set([...wb.sheets.flatMap((s) => s.tables?.map((t) => t.name.toLowerCase()) ?? []), ...(wb.definedNames ?? []).map((d) => d.name.toLowerCase())]);
  let n = 1;
  while (taken.has(`표${n}`)) n++;
  return `표${n}`;
}

// ───────── 스타일 (기본 표 스타일 흉내) ─────────

const DEFAULT_THEME = ["#000000", "#FFFFFF", "#44546A", "#E7E6E6", "#4472C4", "#ED7D31", "#A5A5A5", "#FFC000", "#5B9BD5", "#70AD47"];

function tint(hex: string, t: number): string {
  const n = parseInt(hex.replace("#", ""), 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => Math.round(t >= 0 ? v + (255 - v) * t : v * (1 + t)));
  return "#" + ch.map((v) => v.toString(16).padStart(2, "0")).join("").toUpperCase();
}

export interface TableLook {
  fill?: string;
  color?: string;
  bold?: boolean;
  top?: Edge;
  bottom?: Edge;
  left?: Edge;
  right?: Edge;
}

/** 표 스타일 이름 → 칸 겉모양 (Excel 기본 스타일을 계열 · 번호로 흉내) */
export function tableLook(t: SheetTable, theme: string[] | undefined, r: number, c: number): TableLook {
  const m = /^TableStyle(Light|Medium|Dark)(\d+)$/.exec(t.style ?? "TableStyleMedium2");
  if (!m) return {};
  const family = m[1];
  const n = Number(m[2]);
  const pal = theme && theme.length >= 10 ? theme.map((x, i) => x || DEFAULT_THEME[i]) : DEFAULT_THEME;
  const k = (n - 1) % 7; // 0 = 검정/회색, 1~6 = 강조 1~6
  const accent = k === 0 ? (family === "Dark" ? "#404040" : "#000000") : pal[3 + k];
  const group = Math.floor((n - 1) / 7); // 같은 계열 안 모양 묶음
  const { r1, r2, c1, c2 } = t.range;
  const isHeader = t.header && r === r1;
  const isTotals = !!t.totals && r === r2;
  const dataR1 = t.header ? r1 + 1 : r1;
  const band = t.bandedRows && !isHeader && !isTotals && (r - dataR1) % 2 === 0;
  const bandCol = t.bandedCols && !isHeader && !isTotals && (c - c1) % 2 === 0;
  const firstCol = t.firstCol && c === c1;
  const lastCol = t.lastCol && c === c2;
  const thin = (color: string): Edge => ({ style: "thin", color });
  const medium = (color: string): Edge => ({ style: "medium", color });
  const out: TableLook = {};
  const light = tint(accent, k === 0 ? 0.85 : 0.8);
  if (family === "Light") {
    if (group === 0) {
      // 줄무늬 · 머리글 아래 선
      if (isHeader) {
        out.bold = true;
        out.bottom = thin(accent);
        out.top = thin(accent);
      }
      if (band || bandCol) out.fill = light;
      if (r === r2) out.bottom = thin(accent);
      if (isTotals) {
        out.bold = true;
        out.top = { style: "double", color: accent };
      }
    } else if (group === 1) {
      // 머리글 채움 · 바깥 테두리
      if (isHeader) {
        out.fill = accent;
        out.color = "#FFFFFF";
        out.bold = true;
      }
      if (band || bandCol) out.top = thin(accent);
      if (c === c1) out.left = thin(accent);
      if (c === c2) out.right = thin(accent);
      if (r === r2) out.bottom = thin(accent);
      if (isTotals) out.bold = true;
    } else {
      // 격자
      out.top = thin(accent);
      out.bottom = thin(accent);
      out.left = thin(accent);
      out.right = thin(accent);
      if (isHeader) out.bold = true;
      if (band || bandCol) out.fill = light;
      if (isTotals) out.bold = true;
    }
  } else if (family === "Medium") {
    if (group === 0) {
      if (isHeader) {
        out.fill = accent;
        out.color = "#FFFFFF";
        out.bold = true;
      } else if (band || bandCol) out.fill = light;
      out.bottom = thin(tint(accent, 0.4));
      if (isTotals) {
        out.bold = true;
        out.top = { style: "double", color: accent };
      }
    } else if (group === 1) {
      if (isHeader) {
        out.fill = accent;
        out.color = "#FFFFFF";
        out.bold = true;
      } else out.fill = band || bandCol ? tint(accent, 0.6) : tint(accent, 0.8);
      out.right = thin("#FFFFFF");
      out.bottom = thin("#FFFFFF");
      if (isTotals) {
        out.fill = accent;
        out.color = "#FFFFFF";
        out.bold = true;
      }
    } else if (group === 2) {
      if (isHeader) {
        out.fill = "#000000";
        out.color = "#FFFFFF";
        out.bold = true;
      } else out.fill = band || bandCol ? tint(accent, 0.6) : tint(accent, 0.8);
      if (isTotals) out.bold = true;
    } else {
      if (isHeader) {
        out.bold = true;
        out.fill = tint(accent, 0.6);
      } else out.fill = band || bandCol ? tint(accent, 0.6) : tint(accent, 0.8);
      out.top = thin(tint(accent, 0.4));
      out.bottom = thin(tint(accent, 0.4));
      out.left = thin(tint(accent, 0.4));
      out.right = thin(tint(accent, 0.4));
    }
  } else {
    // Dark
    const dark = k === 0 ? "#404040" : tint(accent, -0.25);
    if (isHeader) {
      out.fill = "#000000";
      out.color = "#FFFFFF";
      out.bold = true;
      out.bottom = medium("#FFFFFF");
    } else {
      out.fill = band || bandCol ? accent : dark;
      out.color = "#FFFFFF";
    }
    if (group >= 1 && !isHeader) {
      out.fill = band || bandCol ? tint(accent, 0.6) : tint(accent, 0.8);
      out.color = undefined;
    }
    if (isTotals) {
      out.fill = dark;
      out.color = "#FFFFFF";
      out.bold = true;
    }
  }
  if ((firstCol || lastCol) && !isHeader) out.bold = true;
  return out;
}

/** 스타일 고르기 목록 */
export const TABLE_STYLES: string[] = [
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 15, 16, 17].map((n) => `TableStyleLight${n}`),
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 21, 22, 23].map((n) => `TableStyleMedium${n}`),
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((n) => `TableStyleDark${n}`),
];

export const tableStyleLabel = (name: string) => name.replace(/^TableStyle/, "").replace("Light", "밝게 ").replace("Medium", "보통 ").replace("Dark", "어둡게 ");

/** 셀 모양에 표 스타일을 겹친다 (셀에 직접 준 채우기 · 글자 색 · 테두리가 먼저) */
export function withTableLook(st: CellStyle | undefined, look: TableLook): CellStyle | undefined {
  if (!st) return st;
  if (!look.fill && !look.color && !look.bold && !look.top && !look.bottom && !look.left && !look.right) return st;
  return {
    ...st,
    fill: st.fill ?? look.fill,
    font: { ...st.font, color: st.font.color ?? look.color, bold: st.font.bold || look.bold || undefined },
    top: st.top ?? look.top,
    bottom: st.bottom ?? look.bottom,
    left: st.left ?? look.left,
    right: st.right ?? look.right,
  };
}

// ───────── 수식 속 구조적 참조 고치기 ─────────

/** 모든 수식의 구조적 참조 토큰을 f로 바꾼다 (null이면 그대로) */
function mapStructRefs(wb: Workbook, f: (tok: { table?: string; spec: string }, sheet: number, r: number, c: number) => string | null): Workbook {
  let changed = false;
  const sheets = wb.sheets.map((sh, s) => {
    let touched = false;
    const rows = sh.rows.map((row) => {
      let cells = row.cells;
      row.cells.forEach((cell, i) => {
        if (!cell.formula || !cell.formula.includes("[")) return;
        const toks = tokenize(cell.formula);
        let out = "";
        let at = 0;
        let did = false;
        for (const t of toks) {
          if (t.k !== "struct") continue;
          const rep = f(t, s, row.index, cell.col);
          if (rep === null) continue;
          out += cell.formula.slice(at, t.s) + rep;
          at = t.e;
          did = true;
        }
        if (!did) return;
        if (cells === row.cells) cells = [...row.cells];
        cells[i] = { ...cell, formula: out + cell.formula.slice(at) };
        touched = true;
      });
      return cells === row.cells ? row : { ...row, cells };
    });
    if (!touched) return sh;
    changed = true;
    return { ...sh, rows, dirty: true };
  });
  return changed ? { ...wb, sheets } : wb;
}

/** 열 이름이 바뀌면 그 열을 가리키는 구조적 참조도 바꾼다 */
export function renameColumnRefs(wb: Workbook, table: string, oldName: string, newName: string): Workbook {
  const found = findTable(wb, table);
  return mapStructRefs(wb, (tok, s, r, c) => {
    const owner = tok.table ?? tableAt(wb.sheets[s], r, c)?.name;
    if (!owner || owner.toLowerCase() !== table.toLowerCase() || !found) return null;
    const spec = parseSpec(tok.spec);
    if (!spec?.cols) return null;
    const ren = (n: string) => (n.toLowerCase() === oldName.toLowerCase() ? newName : n);
    const cols: [string, string] = [ren(spec.cols[0]), ren(spec.cols[1])];
    if (cols[0] === spec.cols[0] && cols[1] === spec.cols[1]) return null;
    return `${tok.table ?? ""}${writeSpec({ ...spec, cols })}`;
  });
}

/** 표 이름이 바뀌면 수식 속 이름도 */
export function renameTableRefs(wb: Workbook, oldName: string, newName: string): Workbook {
  return mapStructRefs(wb, (tok) => (tok.table && tok.table.toLowerCase() === oldName.toLowerCase() ? `${newName}${tok.spec}` : null));
}

/** 범위로 바꾸기: 표를 가리키던 구조적 참조를 보통 주소로 */
function structToA1(wb: Workbook, table: string): Workbook {
  const found = findTable(wb, table);
  if (!found) return wb;
  const area = tableArea(found.sheet, found.table);
  const sheetName = wb.sheets[found.sheet].name;
  return mapStructRefs(wb, (tok, s, r, c) => {
    const owner = tok.table ?? tableAt(wb.sheets[s], r, c)?.name;
    if (!owner || owner.toLowerCase() !== table.toLowerCase()) return null;
    const spec = parseSpec(tok.spec);
    const rg = spec ? resolveSpec(area, spec, r) : null;
    if (!rg || !spec) return "#REF!";
    const thisRow = spec.parts.includes("#This Row");
    const ref = (rr: number, cc: number) => `$${colLetters(cc)}${thisRow ? "" : "$"}${rr + 1}`;
    const prefix = s === found.sheet ? "" : `${/^[A-Za-z_À-￿][\w.À-￿]*$/.test(sheetName) ? sheetName : `'${sheetName.replace(/'/g, "''")}'`}!`;
    const a1 = rg.r1 === rg.r2 && rg.c1 === rg.c2 ? ref(rg.r1, rg.c1) : `${ref(rg.r1, rg.c1)}:${ref(rg.r2, rg.c2)}`;
    return prefix + a1;
  });
}

// ───────── 만들기 · 바꾸기 ─────────

function setTables(wb: Workbook, s: number, fn: (list: SheetTable[], sh: Sheet) => SheetTable[], extra: Partial<Sheet> = {}): Workbook {
  return updateSheet(wb, s, (sh) => ({ ...sh, tables: fn(sh.tables ?? [], sh), tablesEdited: true, dirty: true, ...extra }));
}

/** 머리글 칸 글로 열 이름을 맞춘다 (빈 머리글은 "열N"을 써 넣는다) */
export function syncTableHeaders(wb: Workbook): Workbook {
  let book = wb;
  wb.sheets.forEach((sh, s) => {
    for (const t of sh.tables ?? []) {
      if (!t.header) continue;
      const names: string[] = [];
      for (let c = t.range.c1; c <= t.range.c2; c++) {
        let name = shownText(book, book.sheets[s], t.range.r1, c).trim();
        if (!name) {
          name = `열${c - t.range.c1 + 1}`;
          book = setInput(book, s, t.range.r1, c, name);
        }
        let unique = name;
        for (let k = 2; names.some((x) => x.toLowerCase() === unique.toLowerCase()); k++) unique = `${name}${k}`;
        if (unique !== name) book = setInput(book, s, t.range.r1, c, unique);
        names.push(unique);
      }
      if (names.join("\u0001") !== t.columns.join("\u0001")) {
        const old = t.columns;
        book = setTables(book, s, (list) => list.map((x) => (x.name === t.name ? { ...x, columns: names } : x)));
        names.forEach((n, i) => {
          if (old[i] && old[i] !== n) book = renameColumnRefs(book, t.name, old[i], n);
        });
      }
    }
  });
  return book === wb ? wb : recalc(book);
}

/** 표 만들기. 머리글이 없으면 맨 위에 행을 넣어 "열1…"을 쓴다 */
export function createTable(wb: Workbook, s: number, input: Range, header: boolean, style: string): Workbook {
  let rg = { ...input };
  let book = wb;
  if (!header) {
    book = insertCells(book, s, { r1: rg.r1, c1: rg.c1, r2: rg.r1, c2: rg.c2 }, true);
    for (let c = rg.c1; c <= rg.c2; c++) book = setInput(book, s, rg.r1, c, `열${c - rg.c1 + 1}`);
    rg = { ...rg, r2: rg.r2 + 1 };
  }
  const sh = book.sheets[s];
  const columns: string[] = [];
  for (let c = rg.c1; c <= rg.c2; c++) {
    let name = shownText(book, sh, rg.r1, c).trim() || `열${c - rg.c1 + 1}`;
    const base = name;
    for (let k = 2; columns.some((x) => x.toLowerCase() === name.toLowerCase()); k++) name = `${base}${k}`;
    columns.push(name);
  }
  columns.forEach((n, i) => {
    if (shownText(book, book.sheets[s], rg.r1, rg.c1 + i) !== n) book = setInput(book, s, rg.r1, rg.c1 + i, n);
  });
  // 표 번호: 통합 문서에서 가장 큰 번호 + 1 (슬라이서 캐시가 이 번호로 가리킨다)
  const id = Math.max(0, ...book.sheets.flatMap((x) => x.tables?.map((tt) => tt.id ?? 0) ?? [])) + 1;
  const table: SheetTable = { name: newTableName(book), id, range: rg, header: true, style, bandedRows: true, columns, filter: true };
  // 표와 겹치는 시트 자동 필터는 뗀다 (표가 제 필터를 가진다)
  const af = book.sheets[s].autoFilter;
  const overlap = af && !(af.range.r2 < rg.r1 || af.range.r1 > rg.r2 || af.range.c2 < rg.c1 || af.range.c1 > rg.c2);
  return setTables(book, s, (list) => [...list, table], overlap ? { autoFilter: undefined, filterEdited: true } : {});
}

export function updateTable(wb: Workbook, s: number, name: string, patch: Partial<SheetTable>): Workbook {
  let book = wb;
  if (patch.name && patch.name !== name) book = renameTableRefs(book, name, patch.name);
  return setTables(book, s, (list) => list.map((t) => (t.name === name ? { ...t, ...patch } : t)));
}

/** 범위로 바꾸기 (표만 없애고 칸 · 모양은 둔다) */
export function tableToRange(wb: Workbook, s: number, name: string): Workbook {
  const book = structToA1(wb, name);
  const t = book.sheets[s].tables?.find((x) => x.name === name);
  return recalc(
    updateSheet(book, s, (sh) => ({
      ...sh,
      tables: (sh.tables ?? []).filter((x) => x.name !== name),
      removedTables: t?.raw ? [...(sh.removedTables ?? []), t.raw] : sh.removedTables,
      tablesEdited: true,
      dirty: true,
    })),
  );
}

/** 요약 행 켜기 · 끄기 */
export function toggleTotals(wb: Workbook, s: number, name: string): Workbook {
  const t = wb.sheets[s].tables?.find((x) => x.name === name);
  if (!t) return wb;
  let book = wb;
  if (t.totals) {
    // 요약 행을 지우고 범위를 줄인다
    for (let c = t.range.c1; c <= t.range.c2; c++) book = updateSheet(book, s, (sh) => putCell(sh, t.range.r2, c, () => null));
    return recalc(updateTable(book, s, name, { totals: false, range: { ...t.range, r2: t.range.r2 - 1 } }));
  }
  const below = t.range.r2 + 1;
  const busy = Array.from({ length: t.range.c2 - t.range.c1 + 1 }, (_, i) => getCell(book.sheets[s], below, t.range.c1 + i)).some((x) => x && (x.formula || x.value.t !== "empty"));
  if (busy) book = insertCells(book, s, { r1: below, c1: t.range.c1, r2: below, c2: t.range.c2 }, true);
  book = updateTable(book, s, name, { totals: true, range: { ...t.range, r2: below } });
  book = setInput(book, s, below, t.range.c1, "요약");
  // 마지막 숫자 열에 합계
  const lastCol = t.columns.length - 1;
  if (lastCol > 0) book = setInput(book, s, below, t.range.c2, `=SUBTOTAL(109,${name}[${t.columns[lastCol].replace(/(['#[\]])/g, "'$1")}])`);
  return book;
}

/** 머리글 행 켜기 · 끄기 */
export function toggleHeader(wb: Workbook, s: number, name: string): Workbook {
  const t = wb.sheets[s].tables?.find((x) => x.name === name);
  if (!t) return wb;
  let book = wb;
  if (t.header) {
    for (let c = t.range.c1; c <= t.range.c2; c++) book = updateSheet(book, s, (sh) => putCell(sh, t.range.r1, c, (x) => (x && x.style ? { col: c, value: { t: "empty" }, style: x.style } : null)));
    return recalc(updateTable(book, s, name, { header: false, filter: false, range: { ...t.range, r1: t.range.r1 + 1 } }));
  }
  const above = t.range.r1 - 1;
  const free = above >= 0 && Array.from({ length: t.range.c2 - t.range.c1 + 1 }, (_, i) => getCell(book.sheets[s], above, t.range.c1 + i)).every((x) => !x || (!x.formula && x.value.t === "empty"));
  let r1 = above;
  if (!free) {
    book = insertCells(book, s, { r1: t.range.r1, c1: t.range.c1, r2: t.range.r1, c2: t.range.c2 }, true);
    r1 = t.range.r1;
  }
  const cur = book.sheets[s].tables!.find((x) => x.name === name)!;
  const rg = free ? { ...cur.range, r1 } : { ...cur.range, r1, r2: cur.range.r2 };
  book = updateTable(book, s, name, { header: true, filter: true, range: rg });
  t.columns.forEach((n, i) => (book = setInput(book, s, r1, rg.c1 + i, n)));
  return book;
}

/** 표 크기 바꾸기 (머리글 행은 같은 행이어야 한다) */
export function resizeTable(wb: Workbook, s: number, name: string, rg: Range): Workbook {
  const t = wb.sheets[s].tables?.find((x) => x.name === name);
  if (!t) return wb;
  return syncTableHeaders(updateTable(wb, s, name, { range: rg }));
}

// ───────── 표 필터 (행 숨기기) ─────────

/** 표 열 하나에 보일 값을 정하고(null이면 풀기) 표의 데이터 행을 숨기거나 보인다 */
export function filterTable(wb: Workbook, s: number, name: string, col: number, values: string[] | null): Workbook {
  const t = wb.sheets[s].tables?.find((x) => x.name === name);
  if (!t) return wb;
  const rel = col - t.range.c1;
  const others = (t.filterColumns ?? []).filter((f) => f.col !== rel);
  const filterColumns = values ? [...others, { col: rel, values: values.filter((v) => v !== ""), blank: values.includes("") || undefined }] : others;
  const sheet = wb.sheets[s];
  const r1 = t.header ? t.range.r1 + 1 : t.range.r1;
  const r2 = t.totals ? t.range.r2 - 1 : t.range.r2;
  const hide = new Set<number>();
  for (let r = r1; r <= r2; r++)
    for (const f of filterColumns) {
      const v = shownText(wb, sheet, r, t.range.c1 + f.col);
      if (v === "" ? !f.blank : !f.values.includes(v)) {
        hide.add(r);
        break;
      }
    }
  return updateSheet(wb, s, (sh) => {
    const have = new Set(sh.rows.map((row) => row.index));
    const rows = sh.rows.map((row) => (row.index >= r1 && row.index <= r2 ? { ...row, hidden: hide.has(row.index) || undefined } : row));
    for (const r of hide) if (!have.has(r)) rows.push({ index: r, hidden: true, cells: [] });
    rows.sort((a, b) => a.index - b.index);
    return { ...sh, rows, tables: (sh.tables ?? []).map((x) => (x.name === name ? { ...x, filterColumns, filtersEdited: true } : x)) };
  });
}

/** 표 열의 값 목록 (필터 메뉴) */
export function tableChoices(wb: Workbook, s: number, t: SheetTable, col: number): { text: string; count: number }[] {
  const r1 = t.header ? t.range.r1 + 1 : t.range.r1;
  const r2 = t.totals ? t.range.r2 - 1 : t.range.r2;
  const counts = new Map<string, number>();
  for (let r = r1; r <= r2; r++) {
    const v = shownText(wb, wb.sheets[s], r, col);
    counts.set(v, (counts.get(v) ?? 0) + 1);
  }
  return [...counts.entries()].map(([text, count]) => ({ text, count })).sort((a, b) => (!a.text ? 1 : !b.text ? -1 : a.text.localeCompare(b.text, "ko", { numeric: true })));
}
