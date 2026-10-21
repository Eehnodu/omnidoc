/** 스파크라인: 칸 안 작은 차트 (꺾은선 · 열 · 승패) */
import { Range, SparklineGroup, Workbook } from "../../../types/sheet";
import { Calc, cellName, updateSheet } from "./model";
import { quoteSheet } from "./formula/parse";
import { parseRef } from "./chart";

/** 칸 → 그 칸의 스파크라인 (묶음 · 데이터 범위) */
export function sparklineMap(groups: SparklineGroup[] | undefined): Map<string, { group: SparklineGroup; source: string }> {
  const m = new Map<string, { group: SparklineGroup; source: string }>();
  for (const g of groups ?? []) for (const it of g.items) m.set(`${it.row}:${it.col}`, { group: g, source: it.source });
  return m;
}

export function sparkValues(wb: Workbook, source: string, calc: Calc): (number | null)[] {
  const p = parseRef(wb, source);
  if (!p) return [];
  const out: (number | null)[] = [];
  for (let r = p.range.r1; r <= p.range.r2; r++)
    for (let c = p.range.c1; c <= p.range.c2; c++) {
      const v = calc.cell(p.sheet, r, c);
      out.push(typeof v === "number" ? v : null);
    }
  return out;
}

/** 칸 크기(w×h px)에 맞춘 SVG 안쪽 */
export function sparkSvg(g: SparklineGroup, vals: (number | null)[], w: number, h: number): string {
  const nums = vals.filter((v): v is number => v !== null);
  if (!nums.length || w < 6 || h < 4) return "";
  const pad = 2;
  const color = g.color ?? "#376092";
  const neg = g.negativeColor ?? "#D00000";
  const mark = g.markerColor ?? "#D00000";
  const n = vals.length;
  const min = Math.min(...nums);
  const max = Math.max(...nums);
  const hiI = vals.indexOf(max);
  const loI = vals.indexOf(min);
  const firstI = vals.findIndex((v) => v !== null);
  const lastI = vals.length - 1 - [...vals].reverse().findIndex((v) => v !== null);
  const special = (i: number, v: number) => (g.high && i === hiI) || (g.low && i === loI) || (g.first && i === firstI) || (g.last && i === lastI) || (g.negative && v < 0);
  const out: string[] = [];
  if (g.kind === "line") {
    const span = max - min || 1;
    const x = (i: number) => pad + (n === 1 ? (w - pad * 2) / 2 : (i / (n - 1)) * (w - pad * 2));
    const y = (v: number) => h - pad - ((v - min) / span) * (h - pad * 2);
    const pts = vals.map((v, i) => (v === null ? null : `${x(i).toFixed(1)},${y(v).toFixed(1)}`)).filter(Boolean);
    out.push(`<polyline points="${pts.join(" ")}" fill="none" stroke="${color}" stroke-width="1.25"/>`);
    vals.forEach((v, i) => {
      if (v === null) return;
      if (g.markers || special(i, v)) out.push(`<circle cx="${x(i).toFixed(1)}" cy="${y(v).toFixed(1)}" r="1.6" fill="${special(i, v) ? mark : color}"/>`);
    });
  } else {
    const bw = (w - pad * 2) / n;
    const top = Math.max(0, max);
    const bot = Math.min(0, min);
    const span = top - bot || 1;
    const zero = g.kind === "stacked" ? h / 2 : h - pad - ((0 - bot) / span) * (h - pad * 2);
    vals.forEach((v, i) => {
      if (v === null) return;
      let y1: number;
      let y2: number;
      if (g.kind === "stacked") {
        [y1, y2] = v >= 0 ? [pad, h / 2] : [h / 2, h - pad];
        if (v === 0) return;
      } else {
        const yy = h - pad - ((v - bot) / span) * (h - pad * 2);
        [y1, y2] = [Math.min(yy, zero), Math.max(yy, zero)];
      }
      const fill = v < 0 ? neg : special(i, v) ? mark : color;
      out.push(`<rect x="${(pad + i * bw + bw * 0.1).toFixed(1)}" y="${y1.toFixed(1)}" width="${(bw * 0.8).toFixed(1)}" height="${Math.max(0.5, y2 - y1).toFixed(1)}" fill="${fill}"/>`);
    });
  }
  return out.join("");
}

/** 스파크라인 만들기: 데이터 범위의 행(또는 열)마다 위치 범위의 칸 하나씩 */
export function addSparklines(wb: Workbook, s: number, data: { sheet: number; range: Range }, place: Range, kind: string): Workbook | null {
  const cells: { r: number; c: number }[] = [];
  for (let r = place.r1; r <= place.r2; r++) for (let c = place.c1; c <= place.c2; c++) cells.push({ r, c });
  const rows = data.range.r2 - data.range.r1 + 1;
  const cols = data.range.c2 - data.range.c1 + 1;
  const name = wb.sheets[data.sheet].name;
  const ref = (rg: Range) => `${quoteSheet(name)}!${cellName(rg.r1, rg.c1)}${rg.r1 === rg.r2 && rg.c1 === rg.c2 ? "" : `:${cellName(rg.r2, rg.c2)}`}`;
  let sources: string[];
  if (cells.length === 1) sources = [ref(data.range)];
  else if (cells.length === rows) sources = Array.from({ length: rows }, (_, i) => ref({ ...data.range, r1: data.range.r1 + i, r2: data.range.r1 + i }));
  else if (cells.length === cols) sources = Array.from({ length: cols }, (_, i) => ref({ ...data.range, c1: data.range.c1 + i, c2: data.range.c1 + i }));
  else return null;
  const group: SparklineGroup = { kind, color: kind === "line" ? "#376092" : "#4472C4", items: cells.map((p, i) => ({ source: sources[i], row: p.r, col: p.c })), negative: kind !== "line" || undefined };
  return updateSheet(wb, s, (sh) => ({
    ...sh,
    // 같은 칸의 옛 스파크라인은 뺀다
    sparklines: [...(sh.sparklines ?? []).map((g) => ({ ...g, items: g.items.filter((it) => !cells.some((p) => p.r === it.row && p.c === it.col)) })).filter((g) => g.items.length), group],
    sparklinesEdited: true,
  }));
}

/** 칸이 든 스파크라인 묶음 고치기 · 지우기 */
export function updateSparkGroup(wb: Workbook, s: number, r: number, c: number, patch: Partial<SparklineGroup> | null): Workbook {
  return updateSheet(wb, s, (sh) => {
    const list = sh.sparklines ?? [];
    const k = list.findIndex((g) => g.items.some((it) => it.row === r && it.col === c));
    if (k < 0) return sh;
    const sparklines = patch ? list.map((g, i) => (i === k ? { ...g, ...patch } : g)) : list.filter((_, i) => i !== k);
    return { ...sh, sparklines, sparklinesEdited: true };
  });
}
