/** 편집 도구: 선택하여 붙여넣기 · 서식 복사 · 시트 이동/복사 · 채우기 · 텍스트 나누기 · 여러 기준 정렬 · 열 값 목록 */
import { Cell, PageSetup, Range, Sheet, Workbook } from "../../../types/sheet";
import { moveFormula, relocateRefs, renameInFormula, transposeFormula } from "./formula/shift";
import { Clip, copyRange, extent, getCell, MAX_COLS, MAX_ROWS, paste, putCell, recalc, setInput, updateSheet } from "./model";
import { sortRange } from "./ops";
import { shownText } from "./data";

// ───────── 선택하여 붙여넣기 ─────────

export type PasteMode = "all" | "formulas" | "values" | "formats" | "valuesFormats" | "noBorders" | "colWidths";

export interface PasteOptions {
  mode: PasteMode;
  /** 행/열 바꿈 */
  transpose?: boolean;
  /** 빈 셀 무시 */
  skipBlanks?: boolean;
}

/** 복사한 칸들을 행/열 바꿈 */
function transposeClip(clip: Clip): Clip {
  const h = clip.cells.length;
  const w = clip.cells[0]?.length ?? 0;
  const { r1, c1 } = clip.from;
  // 수식은 바뀐 자리에 맞춰 참조의 행 · 열 거리를 맞바꾼다
  const cells: (Cell | undefined)[][] = Array.from({ length: w }, (_, c) =>
    Array.from({ length: h }, (_, r) => {
      const cell = clip.cells[r][c];
      return cell?.formula ? { ...cell, formula: transposeFormula(cell.formula, { r: r1 + r, c: c1 + c }, { r: r1 + c, c: c1 + r }) } : cell;
    }),
  );
  return { ...clip, cells, merges: [], from: { r1: clip.from.r1, c1: clip.from.c1, r2: clip.from.r1 + w - 1, c2: clip.from.c1 + h - 1 } };
}

export function pasteSpecial(wb: Workbook, s: number, at: { r: number; c: number }, input: Clip, opts: PasteOptions, fill?: Range): Workbook {
  const clip = opts.transpose ? transposeClip(input) : input;
  if (opts.mode === "all" && !opts.skipBlanks) return paste(wb, s, at, clip, fill);
  if (opts.mode === "colWidths") {
    // 열 너비만
    const src = wb.sheets[s];
    return updateSheet(wb, s, (sh) => {
      let cols = sh.cols;
      for (let dc = 0; dc < (clip.cells[0]?.length ?? 0); dc++) {
        const from = src.cols.find((ci) => ci.min <= clip.from.c1 + dc && clip.from.c1 + dc <= ci.max);
        const c = at.c + dc;
        cols = [...cols.filter((ci) => !(ci.min <= c && c <= ci.max)), ...(from ? [{ ...from, min: c, max: c }] : [])].sort((a, b) => a.min - b.min);
      }
      return { ...sh, cols };
    });
  }
  const h = clip.cells.length;
  const w = clip.cells[0]?.length ?? 0;
  const reps = fill ? { r: Math.max(1, Math.floor((fill.r2 - fill.r1 + 1) / h)), c: Math.max(1, Math.floor((fill.c2 - fill.c1 + 1) / w)) } : { r: 1, c: 1 };
  const plainStyle = (book: Workbook, id: number) => {
    // 테두리 빼고: 같은 모양에서 테두리만 없는 모양 번호
    const st = book.styles[id];
    if (!st || (!st.top && !st.bottom && !st.left && !st.right)) return { book, id };
    const bare = { ...st, top: undefined, bottom: undefined, left: undefined, right: undefined };
    const found = book.styles.findIndex((x) => JSON.stringify(x) === JSON.stringify(bare));
    if (found >= 0) return { book, id: found };
    return { book: { ...book, styles: [...book.styles, bare] }, id: book.styles.length };
  };
  let book = wb;
  for (let rr = 0; rr < reps.r; rr++)
    for (let cc = 0; cc < reps.c; cc++)
      clip.cells.forEach((row, dr) =>
        row.forEach((src, dc) => {
          const r = at.r + rr * h + dr;
          const c = at.c + cc * w + dc;
          if (r >= MAX_ROWS || c >= MAX_COLS) return;
          const empty = !src || (src.value.t === "empty" && !src.formula);
          if (opts.skipBlanks && empty) return;
          const target = getCell(book.sheets[s], r, c);
          const moved = src?.formula ? moveFormula(src.formula, r - (clip.from.r1 + dr), c - (clip.from.c1 + dc)) : undefined;
          let style = target?.style ?? 0;
          if (opts.mode === "formats" || opts.mode === "valuesFormats" || opts.mode === "all") style = src?.style ?? 0;
          if (opts.mode === "noBorders") {
            const p = plainStyle(book, src?.style ?? 0);
            book = p.book;
            style = p.id;
          }
          let next: Cell | null;
          switch (opts.mode) {
            case "formats":
              next = target ? { ...target, style } : style ? { col: c, value: { t: "empty" }, style } : null;
              break;
            case "values":
            case "valuesFormats":
              next = empty && !style ? null : { col: c, value: src?.value ?? { t: "empty" }, style, rich: src?.formula ? undefined : src?.rich };
              break;
            default:
              // formulas · all(빈 셀 무시) · noBorders
              next = empty && !style ? null : { col: c, value: src?.value ?? { t: "empty" }, formula: moved, style, rich: src?.rich };
          }
          book = updateSheet(book, s, (sh) => putCell(sh, r, c, () => next));
        }),
      );
  return recalc(book);
}

// ───────── 채우기 (위쪽 · 왼쪽) ─────────

/** 범위의 마지막 행(열)을 위(왼)쪽으로 채운다 */
export function fillBack(wb: Workbook, s: number, rg: Range, up: boolean): Workbook {
  const src: Range = up ? { ...rg, r1: rg.r2 } : { ...rg, c1: rg.c2 };
  const target: Range = up ? { ...rg, r2: rg.r2 - 1 } : { ...rg, c2: rg.c2 - 1 };
  if (target.r1 > target.r2 || target.c1 > target.c2) return wb;
  return paste(wb, s, { r: target.r1, c: target.c1 }, copyRange(wb, s, src), target);
}

/** 고른 칸 모두에 같은 입력 (Ctrl+Enter). 수식은 칸마다 상대 참조를 옮긴다. */
export function fillInput(wb: Workbook, s: number, rg: Range, origin: { r: number; c: number }, text: string): Workbook {
  let book = wb;
  for (let r = rg.r1; r <= rg.r2; r++)
    for (let c = rg.c1; c <= rg.c2; c++) {
      const t = text.startsWith("=") ? `=${moveFormula(text.slice(1), r - origin.r, c - origin.c)}` : text;
      book = setInput(book, s, r, c, t);
    }
  return book;
}

/** 채우기 핸들 두 번 누르기: 옆 열에 데이터가 이어진 데까지 아래로 */
export function autoFillTarget(sheet: Sheet, rg: Range): Range | null {
  const filled = (r: number, c: number) => {
    const cell = getCell(sheet, r, c);
    return !!cell && (cell.value.t !== "empty" || !!cell.formula);
  };
  const ext = extent(sheet);
  for (const c of [rg.c1 - 1, rg.c2 + 1]) {
    if (c < 0 || !filled(rg.r2, c)) continue;
    let r = rg.r2;
    while (r + 1 < ext.rows && filled(r + 1, c)) r++;
    if (r > rg.r2) return { ...rg, r2: r };
  }
  return null;
}

// ───────── 시트 이동 · 복사 ─────────

/** 정의된 이름의 시트 번호를 새 차례에 맞춘다 (order[새 번호] = 옛 번호) */
function remapNames(wb: Workbook, order: number[]) {
  const back = new Map(order.map((old, i) => [old, i]));
  return wb.definedNames?.map((d) => (d.sheet === undefined ? d : { ...d, sheet: back.get(d.sheet) ?? d.sheet }));
}

export function moveSheet(wb: Workbook, from: number, to: number): Workbook {
  if (from === to) return wb;
  const order = wb.sheets.map((_, i) => i);
  order.splice(from, 1);
  order.splice(to, 0, from);
  const sheets = order.map((i) => wb.sheets[i]);
  const active = order.indexOf(wb.active);
  return { ...wb, sheets, active, definedNames: remapNames(wb, order) };
}

/** 시트 복사본을 at 자리에 만든다 (그림 · 차트는 옮기지 않는다) */
export function copySheet(wb: Workbook, k: number, at: number): Workbook {
  const src = wb.sheets[k];
  let n = 2;
  const base = src.name.replace(/ \(\d+\)$/, "");
  let name = `${base} (${n})`;
  while (wb.sheets.some((x) => x.name.toLowerCase() === name.toLowerCase())) name = `${base} (${++n})`;
  if (name.length > 31) name = `${base.slice(0, 31 - ` (${n})`.length)} (${n})`;
  const copy: Sheet = {
    ...structuredClone(src),
    name,
    part: "",
    sheetId: Math.max(0, ...wb.sheets.map((x) => x.sheetId)) + 1,
    hidden: false,
    pictures: undefined,
    ops: undefined,
    dirty: true,
    condEdited: true,
    validEdited: true,
    notesEdited: !!src.notes?.length,
    filterEdited: !!src.autoFilter,
    pageEdited: true,
    conditional: src.conditional?.map((cf) => ({ ...cf, raw: undefined })),
    validations: src.validations?.map((v) => ({ ...v, raw: undefined })),
  };
  const sheets = [...wb.sheets];
  sheets.splice(at, 0, copy);
  // 이름: 뒤 시트 번호를 한 칸씩, 복사한 시트의 지역 이름은 새 시트에도
  const names = (wb.definedNames ?? []).map((d) => (d.sheet !== undefined && d.sheet >= at ? { ...d, sheet: d.sheet + 1 } : d));
  for (const d of wb.definedNames ?? []) if (d.sheet === k) names.push({ ...d, sheet: at, value: renameInFormula(d.value, src.name, name) });
  return recalc({ ...wb, sheets, definedNames: names });
}

// ───────── 텍스트 나누기 ─────────

export interface SplitOptions {
  tab?: boolean;
  semicolon?: boolean;
  comma?: boolean;
  space?: boolean;
  other?: string;
  /** 연속된 구분 기호를 하나로 */
  merge?: boolean;
}

export function splitText(text: string, o: SplitOptions): string[] {
  const seps = [o.tab && "\t", o.semicolon && ";", o.comma && ",", o.space && " ", o.other || ""].filter(Boolean) as string[];
  if (!seps.length) return [text];
  const esc = seps.map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  const re = new RegExp(o.merge ? `(?:${esc})+` : esc);
  return text.split(re);
}

/** 한 열 범위의 글을 구분 기호로 나눠 오른쪽 칸들에 넣는다 */
export function textToColumns(wb: Workbook, s: number, rg: Range, o: SplitOptions): Workbook {
  let book = wb;
  const sheet = wb.sheets[s];
  const last = Math.min(rg.r2, extent(sheet).rows - 1);
  for (let r = rg.r1; r <= last; r++) {
    const cell = getCell(sheet, r, rg.c1);
    if (!cell || cell.formula || cell.value.t !== "text") continue;
    splitText(cell.value.v, o).forEach((part, i) => {
      book = setInput(book, s, r, rg.c1 + i, part.trim());
    });
  }
  return book;
}

// ───────── 여러 기준 정렬 ─────────

export interface SortLevel {
  col: number;
  desc: boolean;
}

/** 여러 기준 정렬: 마지막 기준부터 차례로 (정렬은 안정적이라 앞 기준이 우선) */
export function sortLevels(wb: Workbook, s: number, rg: Range, levels: SortLevel[], header: boolean): Workbook {
  let book = wb;
  for (let i = levels.length - 1; i >= 0; i--) book = sortRange(book, s, rg, levels[i].col, levels[i].desc, header);
  return book;
}

// ───────── 열 값 목록 (Alt+↓) ─────────

/** 같은 열에서 위아래로 이어진 데이터의 글 값들 (가나다 차례) */
export function columnChoices(wb: Workbook, s: number, r: number, c: number): string[] {
  const sheet = wb.sheets[s];
  const filled = (rr: number) => {
    const cell = getCell(sheet, rr, c);
    return !!cell && (cell.value.t !== "empty" || !!cell.formula);
  };
  let r1 = r - 1;
  while (r1 >= 0 && filled(r1)) r1--;
  let r2 = r + 1;
  const ext = extent(sheet);
  while (r2 < ext.rows && filled(r2)) r2++;
  const set = new Set<string>();
  for (let rr = r1 + 1; rr < r2; rr++) {
    if (rr === r) continue;
    const cell = getCell(sheet, rr, c);
    if (cell?.value.t === "text" && !cell.formula) set.add(shownText(wb, sheet, rr, c));
  }
  return [...set].filter(Boolean).sort((a, b) => a.localeCompare(b, "ko"));
}

// ───────── 페이지 설정 · 인쇄 영역 ─────────

export function setPage(wb: Workbook, s: number, page: PageSetup): Workbook {
  return updateSheet(wb, s, (sh) => ({ ...sh, page, pageEdited: true }));
}

const sheetRef = (name: string) => (/^[A-Za-z_][A-Za-z0-9_.]*$/.test(name) ? name : `'${name.replace(/'/g, "''")}'`);

/** 시트 지역 이름 _xlnm.Print_Area / _xlnm.Print_Titles 값에서 시트 이름을 뗀 글 ("A1:F20", "1:2") */
export function printName(wb: Workbook, s: number, kind: "Print_Area" | "Print_Titles"): string {
  const d = wb.definedNames?.find((x) => x.name === `_xlnm.${kind}` && x.sheet === s);
  if (!d) return "";
  return d.value
    .split(",")
    .map((part) => part.replace(/^.*!/, "").replace(/\$/g, ""))
    .join(",");
}

/** 인쇄 영역 · 반복할 행을 정한다 (빈 글이면 지운다). 잘못된 주소면 null */
export function setPrintName(wb: Workbook, s: number, kind: "Print_Area" | "Print_Titles", text: string): Workbook | null {
  const names = (wb.definedNames ?? []).filter((x) => !(x.name === `_xlnm.${kind}` && x.sheet === s));
  const t = text.replace(/\s+/g, "").toUpperCase();
  if (!t) return { ...wb, definedNames: names };
  // 인쇄 영역: 범위들 (쉼표), 인쇄 제목: 행 "1:3" · 열 "A:B" (둘 다면 쉼표)
  const parts = t.split(",").filter(Boolean);
  const okPart = (x: string) => (kind === "Print_Area" ? /^[A-Z]{1,3}\d+(:[A-Z]{1,3}\d+)?$/.test(x) : /^\d+:\d+$/.test(x) || /^[A-Z]{1,3}:[A-Z]{1,3}$/.test(x));
  if (!parts.length || !parts.every(okPart)) return null;
  const abs = (x: string) => (/^\d+:\d+$/.test(x) ? x.replace(/^(\d+):(\d+)$/, "$$$1:$$$2") : /^[A-Z]+:[A-Z]+$/.test(x) ? x.replace(/^([A-Z]+):([A-Z]+)$/, "$$$1:$$$2") : x.replace(/([A-Z]{1,3})(\d+)/g, "$$$1$$$2"));
  // Excel 차례: 열 제목 먼저
  const ordered = kind === "Print_Titles" ? [...parts].sort((a, b) => Number(/^\d/.test(a)) - Number(/^\d/.test(b))) : parts;
  names.push({ name: `_xlnm.${kind}`, sheet: s, value: ordered.map((x) => `${sheetRef(wb.sheets[s].name)}!${abs(x)}`).join(",") });
  return { ...wb, definedNames: names };
}

// ───────── 칸 옮기기 ─────────

/**
 * 범위를 dest로 옮긴다 (잘라 붙이기 · 테두리 끌기). Excel처럼 옮긴 수식의 참조는 그대로 두고,
 * 옮긴 칸을 가리키던 수식(모든 시트)은 새 자리를 가리키게 한다. 모양 · 병합 · 메모 · 하이퍼링크도 함께 옮긴다.
 */
export function moveCells(wb: Workbook, s: number, src: Range, dest: { r: number; c: number }): Workbook {
  const dr = dest.r - src.r1;
  const dc = dest.c - src.c1;
  if (!dr && !dc) return wb;
  const sheet = wb.sheets[s];
  const ext = extent(sheet);
  const rg = { ...src, r2: Math.min(src.r2, Math.max(src.r1, ext.rows - 1)), c2: Math.min(src.c2, Math.max(src.c1, ext.cols - 1)) };
  const target: Range = { r1: rg.r1 + dr, c1: rg.c1 + dc, r2: rg.r2 + dr, c2: rg.c2 + dc };
  if (target.r1 < 0 || target.c1 < 0 || target.r2 >= MAX_ROWS || target.c2 >= MAX_COLS) return wb;
  const inRg = (r: number, c: number, x: Range) => r >= x.r1 && r <= x.r2 && c >= x.c1 && c <= x.c2;
  const moving: Cell[][] = [];
  for (let r = rg.r1; r <= rg.r2; r++) moving.push((sheet.rows.find((row) => row.index === r)?.cells ?? []).filter((c) => c.col >= rg.c1 && c.col <= rg.c2));
  let book = updateSheet(wb, s, (sh) => {
    let out = sh;
    // 원래 자리 · 옮길 자리를 비우고 옮겨 넣는다
    for (const x of [rg, target]) for (const row of out.rows.filter((row) => row.index >= x.r1 && row.index <= x.r2)) for (const cell of row.cells.filter((c) => c.col >= x.c1 && c.col <= x.c2)) out = putCell(out, row.index, cell.col, () => null);
    moving.forEach((cells, i) => cells.forEach((cell) => (out = putCell(out, rg.r1 + i + dr, cell.col + dc, () => ({ ...cell, col: cell.col + dc, sst: undefined })))));
    const merges = out.merges.filter((m) => !(m.r2 >= target.r1 && m.r1 <= target.r2 && m.c2 >= target.c1 && m.c1 <= target.c2) || (m.r1 >= rg.r1 && m.r2 <= rg.r2 && m.c1 >= rg.c1 && m.c2 <= rg.c2)).map((m) => (m.r1 >= rg.r1 && m.r2 <= rg.r2 && m.c1 >= rg.c1 && m.c2 <= rg.c2 ? { r1: m.r1 + dr, r2: m.r2 + dr, c1: m.c1 + dc, c2: m.c2 + dc } : m));
    const notes = out.notes?.filter((n) => !inRg(n.row, n.col, target) || inRg(n.row, n.col, rg)).map((n) => (inRg(n.row, n.col, rg) ? { ...n, row: n.row + dr, col: n.col + dc } : n));
    const links = out.links?.map((l) => (l.range.r1 >= rg.r1 && l.range.r2 <= rg.r2 && l.range.c1 >= rg.c1 && l.range.c2 <= rg.c2 ? { ...l, range: { r1: l.range.r1 + dr, r2: l.range.r2 + dr, c1: l.range.c1 + dc, c2: l.range.c2 + dc } } : l));
    return { ...out, merges, notes, links, notesEdited: out.notesEdited || notes?.length !== sh.notes?.length || notes?.some((n, i) => n !== sh.notes?.[i]) };
  });
  // 옮긴 칸을 가리키던 수식 (모든 시트)
  const moved = sheet.name;
  book = {
    ...book,
    sheets: book.sheets.map((sh) => {
      let touched = false;
      const rows = sh.rows.map((row) => {
        let cells: Cell[] | null = null;
        row.cells.forEach((c, i) => {
          if (!c.formula) return;
          const f = relocateRefs(c.formula, sh.name, moved, rg, dr, dc);
          if (f !== c.formula) {
            cells ??= [...row.cells];
            cells[i] = { ...c, formula: f };
            touched = true;
          }
        });
        return cells ? { ...row, cells } : row;
      });
      return touched ? { ...sh, rows, dirty: true } : sh;
    }),
    definedNames: book.definedNames?.map((d) => ({ ...d, value: relocateRefs(d.value, book.sheets[d.sheet ?? 0]?.name ?? "", moved, rg, dr, dc) })),
  };
  return recalc(book);
}

// ───────── 셀 삽입 · 삭제 (밀기) ─────────

/** 고른 범위만큼 셀을 넣는다: 아래로(down) 또는 오른쪽으로 민다 */
export function insertCells(wb: Workbook, s: number, rg: Range, down: boolean): Workbook {
  const ext = extent(wb.sheets[s]);
  if (down) {
    if (rg.r1 >= ext.rows) return wb;
    const n = rg.r2 - rg.r1 + 1;
    return moveCells(wb, s, { r1: rg.r1, c1: rg.c1, r2: Math.max(rg.r1, ext.rows - 1), c2: rg.c2 }, { r: rg.r1 + n, c: rg.c1 });
  }
  if (rg.c1 >= ext.cols) return wb;
  const n = rg.c2 - rg.c1 + 1;
  return moveCells(wb, s, { r1: rg.r1, c1: rg.c1, r2: rg.r2, c2: Math.max(rg.c1, ext.cols - 1) }, { r: rg.r1, c: rg.c1 + n });
}

/** 고른 범위의 셀을 지우고 위로(up) 또는 왼쪽으로 당긴다 */
export function deleteCells(wb: Workbook, s: number, rg: Range, up: boolean): Workbook {
  const ext = extent(wb.sheets[s]);
  let book = updateSheet(wb, s, (sh) => {
    let out = sh;
    for (const row of sh.rows.filter((r) => r.index >= rg.r1 && r.index <= rg.r2)) for (const cell of row.cells.filter((c) => c.col >= rg.c1 && c.col <= rg.c2)) out = putCell(out, row.index, cell.col, () => null);
    return out;
  });
  if (up && rg.r2 + 1 < ext.rows) book = moveCells(book, s, { r1: rg.r2 + 1, c1: rg.c1, r2: ext.rows - 1, c2: rg.c2 }, { r: rg.r1, c: rg.c1 });
  if (!up && rg.c2 + 1 < ext.cols) book = moveCells(book, s, { r1: rg.r1, c1: rg.c2 + 1, r2: rg.r2, c2: ext.cols - 1 }, { r: rg.r1, c: rg.c1 });
  return recalc(book);
}
