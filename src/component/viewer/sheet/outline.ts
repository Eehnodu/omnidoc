/** 그룹(윤곽): 행 · 열 묶기 · 풀기 · 접기 · 펴기 · 수준 보기 (요약 행/열은 그룹 아래/오른쪽) */
import { ColInfo, Row, Sheet, Workbook } from "../../../types/sheet";
import { colInfo, findRow, MAX_COLS, updateSheet } from "./model";

const keep = (row: Row) => row.cells.length || row.height !== undefined || row.hidden || row.style !== undefined || row.outline || row.collapsed;

export const rowLevel = (sheet: Sheet, r: number) => {
  const [i, ok] = findRow(sheet.rows, r);
  return ok ? sheet.rows[i].outline ?? 0 : 0;
};
export const colLevel = (sheet: Sheet, c: number) => colInfo(sheet, c)?.outline ?? 0;

export const maxRowLevel = (sheet: Sheet) => sheet.rows.reduce((m, r) => Math.max(m, r.outline ?? 0), 0);
export const maxColLevel = (sheet: Sheet) => sheet.cols.reduce((m, c) => Math.max(m, c.outline ?? 0), 0);

/** 행들 고치기 (없는 행은 만든다) */
function mapRows(sh: Sheet, r1: number, r2: number, fn: (row: Row) => Row): Sheet {
  const rows = [...sh.rows];
  for (let r = r1; r <= r2; r++) {
    const [i, ok] = findRow(rows, r);
    const next = fn(ok ? rows[i] : { index: r, cells: [] });
    if (ok) rows[i] = next;
    else if (keep(next)) rows.splice(i, 0, next);
  }
  return { ...sh, rows: rows.filter(keep) };
}

/** 열들 고치기 (열 정보 묶음을 칸마다 나눠서) */
function mapCols(sh: Sheet, c1: number, c2: number, fn: (info: ColInfo) => ColInfo): Sheet {
  let out = [...sh.cols];
  for (let c = c1; c <= Math.min(c2, MAX_COLS - 1); c++) {
    const info = colInfo({ ...sh, cols: out }, c);
    if (info) {
      const i = out.indexOf(info);
      const parts = [info.min < c ? { ...info, max: c - 1 } : null, fn({ ...info, min: c, max: c }), info.max > c ? { ...info, min: c + 1 } : null].filter(Boolean) as ColInfo[];
      out.splice(i, 1, ...parts);
    } else out.push(fn({ min: c, max: c }));
  }
  out = out.filter((x) => x.width !== undefined || x.hidden || x.style !== undefined || x.outline || x.collapsed).sort((a, b) => a.min - b.min);
  return { ...sh, cols: out };
}

const clamp = (n: number) => Math.max(0, Math.min(7, n));

/** 그룹 · 그룹 해제 (delta = +1 · -1) */
export function groupRows(wb: Workbook, s: number, r1: number, r2: number, delta: 1 | -1): Workbook {
  return updateSheet(wb, s, (sh) => mapRows(sh, r1, r2, (row) => ({ ...row, outline: clamp((row.outline ?? 0) + delta) || undefined })));
}

export function groupCols(wb: Workbook, s: number, c1: number, c2: number, delta: 1 | -1): Workbook {
  return updateSheet(wb, s, (sh) => mapCols(sh, c1, c2, (info) => ({ ...info, outline: clamp((info.outline ?? 0) + delta) || undefined })));
}

/** 칸이 든 그룹 [처음, 끝] (수준 k 이상이 이어진 범위) */
function extentAt(level: (i: number) => number, at: number, k: number, limit: number): [number, number] {
  let a = at;
  let b = at;
  while (a > 0 && level(a - 1) >= k) a--;
  while (b < limit && level(b + 1) >= k) b++;
  return [a, b];
}

/** 고른 칸이 든(또는 요약 행이 가리키는) 가장 깊은 그룹 */
function groupAt(level: (i: number) => number, at: number, limit: number, summaryAbove = false): { k: number; a: number; b: number } | null {
  let k = level(at);
  let pos = at;
  if (!k && summaryAbove && level(at + 1)) {
    // 요약 행이 위에 있으면 바로 아래 그룹
    pos = at + 1;
    k = level(pos);
  } else if (!k && at > 0 && level(at - 1)) {
    // 요약 행: 바로 위 그룹
    pos = at - 1;
    k = level(pos);
  }
  if (!k) return null;
  const [a, b] = extentAt(level, pos, k, limit);
  return { k, a, b };
}

/** 행 그룹 접기(hide) · 펴기 */
export function collapseRows(wb: Workbook, s: number, at: number, hide: boolean, k?: number): Workbook {
  const sh = wb.sheets[s];
  const limit = (sh.rows[sh.rows.length - 1]?.index ?? 0) + 1;
  const lvl = (r: number) => rowLevel(sh, r);
  const g = k ? (() => {
    const [a, b] = extentAt(lvl, at, k, limit);
    return { k, a, b };
  })() : groupAt(lvl, at, limit, !!sh.summaryAbove);
  if (!g) return wb;
  // 요약 행: 그룹 아래 (요약을 위에 두었으면 위)
  const summary = sh.summaryAbove ? g.a - 1 : g.b + 1;
  return updateSheet(wb, s, (x) => {
    let out = mapRows(x, g.a, g.b, (row) => ({ ...row, hidden: hide || undefined, collapsed: hide ? row.collapsed : undefined }));
    if (summary >= 0) out = mapRows(out, summary, summary, (row) => ({ ...row, collapsed: hide || undefined }));
    return out;
  });
}

export function collapseCols(wb: Workbook, s: number, at: number, hide: boolean): Workbook {
  const sh = wb.sheets[s];
  const limit = sh.cols.reduce((m, c) => Math.max(m, c.max), 0) + 1;
  const g = groupAt((c) => colLevel(sh, c), at, limit);
  if (!g) return wb;
  return updateSheet(wb, s, (x) => {
    let out = mapCols(x, g.a, g.b, (info) => ({ ...info, hidden: hide || undefined, collapsed: hide ? info.collapsed : undefined }));
    out = mapCols(out, g.b + 1, g.b + 1, (info) => ({ ...info, collapsed: hide || undefined }));
    return out;
  });
}

/** 수준 n까지만 보기 (그보다 깊은 행은 숨긴다) */
export function showRowLevel(wb: Workbook, s: number, n: number): Workbook {
  const sh = wb.sheets[s];
  const outlined = sh.rows.filter((r) => r.outline).map((r) => r.index);
  if (!outlined.length) return wb;
  const r1 = Math.max(0, Math.min(...outlined) - 1);
  const r2 = Math.max(...outlined) + 1;
  const lvl = (r: number) => (r < 0 ? 0 : rowLevel(sh, r));
  return updateSheet(wb, s, (x) =>
    mapRows(x, r1, r2, (row) => {
      const l = lvl(row.index);
      // 요약 행은 그룹 아래 (요약을 위에 두었으면 위) 이웃
      const near = sh.summaryAbove ? lvl(row.index + 1) : lvl(row.index - 1);
      return { ...row, hidden: l >= n || undefined, collapsed: near >= n && l < near ? true : undefined };
    }),
  );
}

export function showColLevel(wb: Workbook, s: number, n: number): Workbook {
  const sh = wb.sheets[s];
  const outlined = sh.cols.filter((c) => c.outline);
  if (!outlined.length) return wb;
  const c1 = Math.min(...outlined.map((c) => c.min));
  const c2 = Math.max(...outlined.map((c) => c.max)) + 1;
  const lvl = (c: number) => colLevel(sh, c);
  return updateSheet(wb, s, (x) =>
    mapCols(x, c1, c2, (info) => {
      const l = lvl(info.min);
      const left = lvl(info.min - 1);
      return { ...info, hidden: l >= n || undefined, collapsed: left >= n && l < left ? true : undefined };
    }),
  );
}
