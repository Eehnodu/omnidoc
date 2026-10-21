/** 데이터 도구: 자동 필터 · 중복 제거 · 데이터 유효성 · 조건부 서식 · 메모 */
import { AutoFilter, Cell, CondRule, Range, Row, Sheet, SheetNote, Validation, Workbook } from "../../../types/sheet";
import { getCell, getRow, recalc, updateSheet } from "./model";
import { formatValue } from "./numfmt";

/** 칸에 보이는 글 (필터 · 중복 비교용) */
export function shownText(wb: Workbook, sheet: Sheet, r: number, c: number): string {
  const cell = getCell(sheet, r, c);
  if (!cell || cell.value.t === "empty") return "";
  return formatValue(cell.value, wb.styles[cell.style]?.numFmt ?? "General", wb.date1904).text;
}

// ───────── 범위 빼기 ─────────

const overlaps = (a: Range, b: Range) => a.r1 <= b.r2 && b.r1 <= a.r2 && a.c1 <= b.c2 && b.c1 <= a.c2;

/** a에서 b를 뺀 나머지 직사각형들 (최대 4개) */
export function subtractRange(a: Range, b: Range): Range[] {
  if (!overlaps(a, b)) return [a];
  const out: Range[] = [];
  if (a.r1 < b.r1) out.push({ ...a, r2: b.r1 - 1 });
  if (a.r2 > b.r2) out.push({ ...a, r1: b.r2 + 1 });
  const r1 = Math.max(a.r1, b.r1);
  const r2 = Math.min(a.r2, b.r2);
  if (a.c1 < b.c1) out.push({ r1, r2, c1: a.c1, c2: b.c1 - 1 });
  if (a.c2 > b.c2) out.push({ r1, r2, c1: b.c2 + 1, c2: a.c2 });
  return out;
}

// ───────── 자동 필터 ─────────

/** 필터 켜기(범위) · 끄기(null). 끄면 거른 행을 다시 보인다. */
export function setAutoFilter(wb: Workbook, s: number, range: Range | null): Workbook {
  let book = wb;
  const old = wb.sheets[s].autoFilter;
  if (!range && old?.columns?.length) book = showRows(book, s, old.range.r1 + 1, old.range.r2);
  book = updateSheet(book, s, (sh) => ({ ...sh, autoFilter: range ? { range } : undefined, filterEdited: true, dirty: true }));
  return filterDatabaseName(book, s);
}

/** Excel이 쓰는 숨은 이름 _xlnm._FilterDatabase를 필터 범위에 맞춘다 */
function filterDatabaseName(wb: Workbook, s: number): Workbook {
  const sheet = wb.sheets[s];
  const names = (wb.definedNames ?? []).filter((d) => !(d.name === "_xlnm._FilterDatabase" && d.sheet === s));
  const af = sheet.autoFilter;
  if (af) {
    const col = (c: number) => {
      let n = "";
      for (let x = c + 1; x > 0; x = Math.floor((x - 1) / 26)) n = String.fromCharCode(65 + ((x - 1) % 26)) + n;
      return n;
    };
    const quoted = /^[A-Za-z_][A-Za-z0-9_.]*$/.test(sheet.name) ? sheet.name : `'${sheet.name.replace(/'/g, "''")}'`;
    names.push({ name: "_xlnm._FilterDatabase", sheet: s, value: `${quoted}!$${col(af.range.c1)}$${af.range.r1 + 1}:$${col(af.range.c2)}$${af.range.r2 + 1}` });
  }
  return { ...wb, definedNames: names };
}

function showRows(wb: Workbook, s: number, r1: number, r2: number): Workbook {
  return updateSheet(wb, s, (sh) => ({ ...sh, rows: sh.rows.map((row) => (row.index >= r1 && row.index <= r2 && row.hidden ? { ...row, hidden: undefined } : row)) }));
}

/** 필터 열의 값 목록 (보이는 글 · 개수) */
export function filterChoices(wb: Workbook, s: number, col: number): { text: string; count: number }[] {
  const sheet = wb.sheets[s];
  const af = sheet.autoFilter;
  if (!af) return [];
  const counts = new Map<string, number>();
  for (let r = af.range.r1 + 1; r <= af.range.r2; r++) {
    const t = shownText(wb, sheet, r, col);
    counts.set(t, (counts.get(t) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([text, count]) => ({ text, count }))
    .sort((a, b) => {
      if (!a.text) return 1;
      if (!b.text) return -1;
      const na = Number(a.text.replace(/,/g, ""));
      const nb = Number(b.text.replace(/,/g, ""));
      return !isNaN(na) && !isNaN(nb) ? na - nb : a.text.localeCompare(b.text, "ko");
    });
}

/** 필터 열 하나에 보일 값을 정한다 (null이면 그 열 거르기를 푼다). 행 숨김을 다시 계산한다. */
export function applyFilter(wb: Workbook, s: number, col: number, values: string[] | null): Workbook {
  const sheet = wb.sheets[s];
  const af = sheet.autoFilter;
  if (!af) return wb;
  const rel = col - af.range.c1;
  const others = (af.columns ?? []).filter((fc) => fc.col !== rel);
  const columns = values ? [...others, { col: rel, values: values.filter((v) => v !== ""), blank: values.includes("") || undefined }] : others;
  const next: AutoFilter = { ...af, columns: columns.sort((a, b) => a.col - b.col) };
  return refilter(updateSheet(wb, s, (sh) => ({ ...sh, autoFilter: next, filterEdited: true, dirty: true })), s);
}

/** 필터 조건대로 행을 숨기고 보인다 (다시 적용) */
export function refilter(wb: Workbook, s: number): Workbook {
  const sheet = wb.sheets[s];
  const af = sheet.autoFilter;
  if (!af) return wb;
  const hide = new Set<number>();
  for (let r = af.range.r1 + 1; r <= af.range.r2; r++) {
    for (const fc of af.columns ?? []) {
      const t = shownText(wb, sheet, r, af.range.c1 + fc.col);
      const ok = t === "" ? !!fc.blank : fc.values.includes(t);
      if (!ok) {
        hide.add(r);
        break;
      }
    }
  }
  return updateSheet(wb, s, (sh) => {
    const rows: Row[] = [];
    const have = new Set(sh.rows.map((row) => row.index));
    for (const row of sh.rows) {
      if (row.index > af.range.r1 && row.index <= af.range.r2) {
        const hidden = hide.has(row.index) || undefined;
        rows.push(hidden === row.hidden ? row : { ...row, hidden });
      } else rows.push(row);
    }
    for (const r of hide) if (!have.has(r)) rows.push({ index: r, hidden: true, cells: [] });
    rows.sort((a, b) => a.index - b.index);
    return { ...sh, rows, dirty: true };
  });
}

// ───────── 중복된 항목 제거 ─────────

/** 범위 안에서 고른 열 값이 같은 행을 지우고 위로 당긴다. → 지운 개수 */
export function removeDuplicates(wb: Workbook, s: number, rg: Range, cols: number[], header: boolean): { wb: Workbook; removed: number; kept: number } {
  const sheet = wb.sheets[s];
  const first = header ? rg.r1 + 1 : rg.r1;
  const seen = new Set<string>();
  const keep: number[] = [];
  for (let r = first; r <= rg.r2; r++) {
    const key = cols.map((c) => shownText(wb, sheet, r, c).toLowerCase()).join("\u0001");
    if (seen.has(key)) continue;
    seen.add(key);
    keep.push(r);
  }
  const removed = rg.r2 - first + 1 - keep.length;
  if (!removed) return { wb, removed: 0, kept: keep.length };
  // 범위 안 칸만 옮긴다 (범위 밖 칸은 그대로)
  const moved = new Map<number, Cell[]>();
  keep.forEach((src, i) => {
    const cells = (getRow(sheet, src)?.cells ?? []).filter((c) => c.col >= rg.c1 && c.col <= rg.c2);
    moved.set(first + i, cells);
  });
  const next = updateSheet(wb, s, (sh) => {
    const byIndex = new Map(sh.rows.map((row) => [row.index, row]));
    for (let r = first; r <= rg.r2; r++) {
      const row = byIndex.get(r);
      const outside = (row?.cells ?? []).filter((c) => c.col < rg.c1 || c.col > rg.c2);
      const inside = moved.get(r) ?? [];
      const cells = [...outside, ...inside].sort((a, b) => a.col - b.col);
      if (row) byIndex.set(r, { ...row, cells });
      else if (cells.length) byIndex.set(r, { index: r, cells });
    }
    const rows = [...byIndex.values()].filter((row) => row.cells.length || row.height !== undefined || row.hidden || row.style !== undefined || row.outline || row.collapsed).sort((a, b) => a.index - b.index);
    return { ...sh, rows, dirty: true };
  });
  return { wb: recalc(next), removed, kept: keep.length };
}

// ───────── 데이터 유효성 ─────────

/** 범위의 유효성을 바꾼다 (null이면 지운다). 겹치는 기존 유효성에서는 그 범위를 뺀다. */
export function setValidation(wb: Workbook, s: number, rg: Range, v: Omit<Validation, "ranges"> | null): Workbook {
  return updateSheet(wb, s, (sh) => {
    const validations = (sh.validations ?? []).flatMap((old) => {
      const ranges = old.ranges.flatMap((g) => subtractRange(g, rg));
      return ranges.length ? [{ ...old, ranges }] : [];
    });
    if (v) validations.push({ ...v, ranges: [rg], raw: undefined });
    return { ...sh, validations, validEdited: true, dirty: true };
  });
}

/** 칸에 걸린 유효성 */
export function validationAt(sheet: Sheet, r: number, c: number): Validation | undefined {
  return sheet.validations?.find((v) => v.ranges.some((g) => r >= g.r1 && r <= g.r2 && c >= g.c1 && c <= g.c2));
}

// ───────── 조건부 서식 ─────────

/** 새 규칙을 맨 위(우선순위 1)에 더한다 */
export function addConditional(wb: Workbook, s: number, rg: Range, rule: Omit<CondRule, "priority">): Workbook {
  return updateSheet(wb, s, (sh) => {
    const conditional = (sh.conditional ?? []).map((cf) => ({ ...cf, rules: cf.rules.map((r) => ({ ...r, priority: r.priority + 1 })) }));
    conditional.push({ ranges: [rg], rules: [{ ...rule, priority: 1 }] });
    return { ...sh, conditional, condEdited: true, dirty: true };
  });
}

/** 규칙 지우기: 범위가 있으면 그 범위에서만, 없으면 시트 전체 */
export function clearConditional(wb: Workbook, s: number, rg: Range | null): Workbook {
  return updateSheet(wb, s, (sh) => {
    const conditional = rg
      ? (sh.conditional ?? []).flatMap((cf) => {
          const ranges = cf.ranges.flatMap((g) => subtractRange(g, rg));
          return ranges.length ? [{ ...cf, ranges }] : [];
        })
      : [];
    return { ...sh, conditional, condEdited: true, dirty: true };
  });
}

// ───────── 메모 ─────────

export function noteAt(sheet: Sheet, r: number, c: number): SheetNote | undefined {
  return sheet.notes?.find((n) => n.row === r && n.col === c);
}

/** 메모 쓰기 (text가 null이면 지운다) */
export function setNote(wb: Workbook, s: number, r: number, c: number, text: string | null, author: string): Workbook {
  return updateSheet(wb, s, (sh) => {
    const others = (sh.notes ?? []).filter((n) => !(n.row === r && n.col === c));
    const old = noteAt(sh, r, c);
    const notes = text === null ? others : [...others, { row: r, col: c, author: old?.author ?? author, text }].sort((a, b) => a.row - b.row || a.col - b.col);
    return { ...sh, notes, notesEdited: true, dirty: true };
  });
}
