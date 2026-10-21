/** 시트 편집 동작: 정렬 · 자동 채우기 · 찾기/바꾸기 · 숨기기 */
import { Cell, Range, Row, Sheet, Workbook } from "../../../types/sheet";
import { Scalar } from "./formula/eval";
import { moveFormula } from "./formula/shift";
import { Calc, colInfo, extent, findRow, getCell, getRow, inputOf, MAX_COLS, MAX_ROWS, putCell, recalc, setColWidth, setInputRaw, toScalar, updateSheet } from "./model";
import { isDateFormat } from "./numfmt";

// ───────── 정렬 ─────────

/** 범위의 행을 한 열 값으로 정렬한다 (숫자 < 글 < 논리, 빈 칸은 맨 뒤). header면 첫 행은 그대로. */
export function sortRange(wb: Workbook, s: number, input: Range, col: number, desc: boolean, header: boolean): Workbook {
  const sheet = wb.sheets[s];
  const ext = extent(sheet);
  const rg = { ...input, r2: Math.min(input.r2, ext.rows - 1), c2: Math.min(input.c2, ext.cols - 1) };
  const r1 = header ? rg.r1 + 1 : rg.r1;
  if (rg.r2 <= r1) return wb;
  const calc = new Calc(wb);
  const keyOf = (r: number): Scalar => {
    const cell = getCell(sheet, r, col);
    if (!cell) return null;
    return cell.formula ? calc.cell(s, r, col) : cell.value.t === "empty" ? null : toScalar(cell.value);
  };
  const rank = (v: Scalar) => (v === null || v === "" ? 3 : typeof v === "number" ? 0 : typeof v === "string" ? 1 : 2);
  const order = Array.from({ length: rg.r2 - r1 + 1 }, (_, k) => r1 + k);
  const keys = new Map(order.map((r) => [r, keyOf(r)]));
  order.sort((a, b) => {
    const x = keys.get(a)!;
    const y = keys.get(b)!;
    const rx = rank(x);
    const ry = rank(y);
    // 빈 칸은 오름 · 내림 모두 맨 뒤
    if (rx === 3 || ry === 3) return rx - ry;
    let c = rx - ry;
    if (c === 0) {
      if (typeof x === "number" && typeof y === "number") c = x - y;
      else c = String(x).localeCompare(String(y), "ko");
    }
    return desc ? -c : c;
  });
  // 행마다 범위 안 칸들을 새 자리로 (수식은 옮긴 만큼 상대 참조를 옮긴다)
  const moved = new Map<number, Cell[]>();
  order.forEach((from, k) => {
    const to = r1 + k;
    const row = getRow(sheet, from);
    const cells = (row?.cells ?? []).filter((c) => c.col >= rg.c1 && c.col <= rg.c2).map((c) => (c.formula ? { ...c, formula: moveFormula(c.formula, to - from, 0) } : c));
    moved.set(to, cells);
  });
  return recalc(
    updateSheet(wb, s, (sh) => {
      const rows = [...sh.rows];
      for (let r = r1; r <= rg.r2; r++) {
        const [i, ok] = findRow(rows, r);
        const keep = ok ? rows[i].cells.filter((c) => c.col < rg.c1 || c.col > rg.c2) : [];
        const cells = [...keep, ...(moved.get(r) ?? [])].sort((a, b) => a.col - b.col);
        const row: Row = ok ? { ...rows[i], cells } : { index: r, cells };
        if (ok) rows[i] = row;
        else if (cells.length) rows.splice(i, 0, row);
      }
      return { ...sh, rows };
    }),
  );
}

/** 범위의 첫 행이 머리글처럼 보이나 (글이고, 아래 칸은 숫자이거나 모양이 다르다) */
export function looksLikeHeader(wb: Workbook, s: number, rg: Range, col: number): boolean {
  const sheet = wb.sheets[s];
  const a = getCell(sheet, rg.r1, col);
  const b = getCell(sheet, rg.r1 + 1, col);
  if (!a || a.value.t !== "text") return false;
  if (!b) return true;
  return b.value.t !== "text" || wb.styles[a.style]?.font.bold !== wb.styles[b.style]?.font.bold || wb.styles[a.style]?.fill !== wb.styles[b.style]?.fill;
}

/** 고른 칸 둘레의 데이터 영역 (빈 행 · 열로 둘러싸인 곳) */
export function currentRegion(sheet: Sheet, r: number, c: number): Range {
  const filled = (rr: number, cc: number) => {
    const cell = getCell(sheet, rr, cc);
    return !!cell && (cell.value.t !== "empty" || !!cell.formula);
  };
  let rg = { r1: r, c1: c, r2: r, c2: c };
  for (let guard = 0; guard < 10000; guard++) {
    let grown = false;
    const rowHas = (rr: number) => {
      for (let cc = Math.max(0, rg.c1 - 1); cc <= rg.c2 + 1; cc++) if (filled(rr, cc)) return true;
      return false;
    };
    const colHas = (cc: number) => {
      for (let rr = Math.max(0, rg.r1 - 1); rr <= rg.r2 + 1; rr++) if (filled(rr, cc)) return true;
      return false;
    };
    if (rg.r1 > 0 && rowHas(rg.r1 - 1)) {
      rg = { ...rg, r1: rg.r1 - 1 };
      grown = true;
    }
    if (rowHas(rg.r2 + 1)) {
      rg = { ...rg, r2: rg.r2 + 1 };
      grown = true;
    }
    if (rg.c1 > 0 && colHas(rg.c1 - 1)) {
      rg = { ...rg, c1: rg.c1 - 1 };
      grown = true;
    }
    if (colHas(rg.c2 + 1)) {
      rg = { ...rg, c2: rg.c2 + 1 };
      grown = true;
    }
    if (!grown) break;
  }
  return rg;
}

// ───────── 자동 채우기 (채우기 핸들) ─────────

/**
 * 원본 범위를 대상 범위(원본을 포함해 늘린 범위)로 채운다.
 * 숫자 2개 이상 · 날짜는 같은 간격으로 늘리고, 끝에 숫자가 붙은 글(항목1)도 늘리며, 수식은 상대 참조를 옮기고, 나머지는 되풀이한다.
 */
export function autoFill(wb: Workbook, s: number, src: Range, target: Range): Workbook {
  const sheet = wb.sheets[s];
  const down = target.r2 > src.r2 || target.r1 < src.r1;
  const forward = down ? target.r2 > src.r2 : target.c2 > src.c2;
  const lines = down ? src.c2 - src.c1 + 1 : src.r2 - src.r1 + 1;
  const len = down ? src.r2 - src.r1 + 1 : src.c2 - src.c1 + 1;
  const total = down ? target.r2 - target.r1 + 1 : target.c2 - target.c1 + 1;
  let book = wb;
  for (let line = 0; line < lines; line++) {
    const at = (k: number): [number, number] => (down ? [src.r1 + k, src.c1 + line] : [src.r1 + line, src.c1 + k]);
    const seeds = Array.from({ length: len }, (_, k) => getCell(sheet, ...at(k)));
    const nums = seeds.map((c) => (c && !c.formula && c.value.t === "number" ? c.value.v : null));
    const allNums = nums.every((n) => n !== null);
    const textNum = seeds.map((c) => (c && !c.formula && c.value.t === "text" ? /^(.*?)(\d+)$/.exec(c.value.v) : null));
    const step = allNums && len >= 2 ? ((nums[len - 1] as number) - (nums[0] as number)) / (len - 1) : 1;
    const isDate = allNums && !!seeds[0] && isDateFormat(wb.styles[seeds[0].style]?.numFmt ?? "General");
    for (let k = 0; k < total - len; k++) {
      // 앞으로 채우면 원본 뒤에, 뒤로 채우면 원본 앞에
      const offset = forward ? len + k : -(k + 1);
      const seedIndex = forward ? k % len : len - 1 - (k % len);
      const seed = seeds[seedIndex];
      const [r, c] = down ? [src.r1 + offset, src.c1 + line] : [src.r1 + line, src.c1 + offset];
      if (r < 0 || c < 0 || r >= MAX_ROWS || c >= MAX_COLS) continue;
      const [sr, sc] = at(seedIndex);
      let next: Cell | null = null;
      if (seed) {
        if (seed.formula) next = { ...seed, col: c, formula: moveFormula(seed.formula, r - sr, c - sc), sst: undefined };
        else if (allNums && (len >= 2 || isDate)) {
          const base = forward ? (nums[len - 1] as number) : (nums[0] as number);
          const n = forward ? k + 1 : -(k + 1);
          next = { ...seed, col: c, value: { t: "number", v: base + step * n }, sst: undefined };
        } else if (textNum[seedIndex] && len === 1) {
          const m = textNum[seedIndex]!;
          const n = Number(m[2]) + (forward ? k + 1 : -(k + 1));
          next = { ...seed, col: c, value: { t: "text", v: `${m[1]}${n < 0 ? n : String(n).padStart(m[2].length, "0")}` }, sst: undefined };
        } else next = { ...seed, col: c, sst: undefined };
      }
      book = updateSheet(book, s, (sh) => putCell(sh, r, c, () => next));
    }
  }
  return recalc(book);
}

// ───────── 찾기 · 바꾸기 ─────────

export interface FindHit {
  sheet: number;
  r: number;
  c: number;
}

/** 값(입력 글) · 수식에서 찾기. 시트 · 행 · 열 순서대로 */
export function findAll(wb: Workbook, query: string, opts: { sheet?: number; matchCase?: boolean; whole?: boolean }): FindHit[] {
  if (!query) return [];
  const q = opts.matchCase ? query : query.toLowerCase();
  const out: FindHit[] = [];
  wb.sheets.forEach((sheet, s) => {
    if (opts.sheet !== undefined && opts.sheet !== s) return;
    for (const row of sheet.rows)
      for (const cell of row.cells) {
        const text = inputOf(cell, wb.styles[cell.style]);
        const t = opts.matchCase ? text : text.toLowerCase();
        if (opts.whole ? t === q : t.includes(q)) out.push({ sheet: s, r: row.index, c: cell.col });
      }
  });
  return out;
}

/** 찾은 칸들의 글을 바꾼다 (수식이면 수식 글) */
export function replaceIn(wb: Workbook, hits: FindHit[], query: string, replacement: string, matchCase: boolean): Workbook {
  let book = wb;
  const re = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), matchCase ? "g" : "gi");
  for (const h of hits) {
    const cell = getCell(book.sheets[h.sheet], h.r, h.c);
    if (!cell) continue;
    const text = inputOf(cell, book.styles[cell.style]);
    const next = text.replace(re, () => replacement);
    if (next !== text) book = setInputRaw(book, h.sheet, h.r, h.c, next);
  }
  return recalc(book);
}

// ───────── 숨기기 ─────────

export function hideRows(wb: Workbook, s: number, r1: number, r2: number, hidden: boolean): Workbook {
  return updateSheet(wb, s, (sh) => {
    const rows = [...sh.rows];
    const last = hidden ? Math.min(r2, r1 + 100000) : Math.min(r2, extent(sh).rows + 1000);
    for (let r = r1; r <= last; r++) {
      const [i, ok] = findRow(rows, r);
      if (ok) rows[i] = { ...rows[i], hidden: hidden || undefined };
      else if (hidden) rows.splice(i, 0, { index: r, hidden: true, cells: [] });
    }
    return { ...sh, rows: rows.filter((row) => row.cells.length || row.height !== undefined || row.hidden || row.style !== undefined || row.outline || row.collapsed) };
  });
}

export function hideCols(wb: Workbook, s: number, c1: number, c2: number, hidden: boolean): Workbook {
  return updateSheet(wb, s, (sh) => {
    // 숨김 표시만 바꾸고 너비는 둔다
    const out = [...sh.cols];
    for (let c = c1; c <= Math.min(c2, MAX_COLS - 1); c++) {
      const info = colInfo({ ...sh, cols: out }, c);
      if (!info && !hidden) continue;
      if (info && info.min === c && info.max === c) {
        out[out.indexOf(info)] = { ...info, hidden: hidden || undefined };
        continue;
      }
      if (info) {
        const i = out.indexOf(info);
        const parts = [info.min < c ? { ...info, max: c - 1 } : null, { ...info, min: c, max: c, hidden: hidden || undefined }, info.max > c ? { ...info, min: c + 1 } : null].filter(Boolean) as typeof out;
        out.splice(i, 1, ...parts);
      } else out.push({ min: c, max: c, hidden: true });
    }
    out.sort((a, b) => a.min - b.min);
    return { ...sh, cols: out };
  });
}

export { setColWidth };
