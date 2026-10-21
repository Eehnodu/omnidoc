/** 차트: 데이터 범위로 명세 만들기 · 지금 값 읽기 · SVG 그리기 */
import { ChartSeries, ChartSpec, Range, Workbook } from "../../../types/sheet";
import { Calc, cellName, extent, getCell, parseRangeName } from "./model";
import { quoteSheet } from "./formula/parse";
import { isErr, Scalar } from "./formula/eval";

export const PALETTE = ["#4472C4", "#ED7D31", "#A5A5A5", "#FFC000", "#5B9BD5", "#70AD47", "#264478", "#9E480E", "#636363", "#997300"];

/** "시트!$A$1:$B$3" → 시트 번호 · 범위 */
export function parseRef(wb: Workbook, ref: string): { sheet: number; range: Range } | null {
  const m = /^(?:'((?:[^']|'')+)'|([^!]+))!(.+)$/.exec(ref.trim());
  const name = m ? (m[1] ?? m[2]).replace(/''/g, "'") : null;
  const sheet = name ? wb.sheets.findIndex((x) => x.name.toLowerCase() === name.toLowerCase()) : 0;
  const range = parseRangeName((m ? m[3] : ref).replace(/\$/g, ""));
  if (sheet < 0 || !range) return null;
  return { sheet, range };
}

const absRef = (sheetName: string, rg: Range) => {
  const a = (r: number, c: number) => cellName(r, c).replace(/^([A-Z]+)(\d+)$/, "$$$1$$$2");
  return `${quoteSheet(sheetName)}!${a(rg.r1, rg.c1)}${rg.r1 === rg.r2 && rg.c1 === rg.c2 ? "" : `:${a(rg.r2, rg.c2)}`}`;
};

export interface SeriesData {
  name: string;
  cats: string[];
  vals: (number | null)[];
  /** 분산형 X 값 */
  xs: (number | null)[];
  /** 거품 크기 */
  sizes: (number | null)[];
}

const show = (v: Scalar) => (v === null ? "" : isErr(v) ? v.e : typeof v === "boolean" ? (v ? "TRUE" : "FALSE") : String(v));

/** 계열마다 지금 칸 값 */
export function chartData(wb: Workbook, spec: ChartSpec, calc = new Calc(wb)): SeriesData[] {
  const read = (ref?: string): Scalar[] => {
    if (!ref) return [];
    const p = parseRef(wb, ref);
    if (!p) return [];
    const out: Scalar[] = [];
    const ext = extent(wb.sheets[p.sheet]);
    const r2 = Math.min(p.range.r2, Math.max(p.range.r1, ext.rows - 1));
    const c2 = Math.min(p.range.c2, Math.max(p.range.c1, ext.cols - 1));
    for (let r = p.range.r1; r <= r2; r++) for (let c = p.range.c1; c <= c2; c++) out.push(calc.cell(p.sheet, r, c));
    return out;
  };
  return spec.series.map((s, i) => {
    const vals = read(s.valRef).map((v) => (typeof v === "number" ? v : null));
    const catVals = read(s.catRef);
    const cats = catVals.length ? catVals.map(show) : vals.map((_, k) => String(k + 1));
    const sizes = read(s.sizeRef).map((v) => (typeof v === "number" ? v : null));
    return { name: s.name ?? show(read(s.nameRef)[0] ?? null) ?? `계열 ${i + 1}`, cats, vals, xs: catVals.map((v) => (typeof v === "number" ? v : null)), sizes };
  });
}

/** 데이터 범위 → 차트 명세 (첫 행 · 첫 열이 글이면 머리글 · 항목으로) */
export function buildChart(wb: Workbook, s: number, rg: Range, kind: string, grouping?: string, byRows?: boolean): ChartSpec {
  const sheet = wb.sheets[s];
  const text = (r: number, c: number) => {
    const cell = getCell(sheet, r, c);
    return !!cell && cell.value.t === "text" && !cell.formula;
  };
  const headerRow = rg.r2 > rg.r1 && Array.from({ length: rg.c2 - rg.c1 + 1 }, (_, i) => rg.c1 + i).some((c) => text(rg.r1, c)) && !Array.from({ length: rg.c2 - rg.c1 }, (_, i) => rg.c1 + 1 + i).some((c) => getCell(sheet, rg.r1, c)?.value.t === "number");
  const firstData = headerRow ? rg.r1 + 1 : rg.r1;
  const catCol = rg.c2 > rg.c1 && Array.from({ length: rg.r2 - firstData + 1 }, (_, i) => firstData + i).some((r) => text(r, rg.c1) || getCell(sheet, r, rg.c1)?.value.t !== "number");
  const dataC1 = catCol ? rg.c1 + 1 : rg.c1;
  const rows = byRows ?? rg.r2 - firstData + 1 < rg.c2 - dataC1 + 1;
  const name = sheet.name;
  const series: ChartSeries[] = [];
  // 숫자가 하나도 없는 열(글만 있는 열)은 계열로 쓰지 않는다
  const numericCol = (c: number) => Array.from({ length: rg.r2 - firstData + 1 }, (_, i) => firstData + i).some((r) => getCell(sheet, r, c)?.value.t === "number");
  if (!rows) {
    for (let c = dataC1; c <= rg.c2; c++)
      if (numericCol(c))
      series.push({
        nameRef: headerRow ? absRef(name, { r1: rg.r1, c1: c, r2: rg.r1, c2: c }) : undefined,
        name: headerRow ? undefined : `계열${c - dataC1 + 1}`,
        catRef: catCol ? absRef(name, { r1: firstData, c1: rg.c1, r2: rg.r2, c2: rg.c1 }) : undefined,
        valRef: absRef(name, { r1: firstData, c1: c, r2: rg.r2, c2: c }),
      });
  } else {
    for (let r = firstData; r <= rg.r2; r++)
      series.push({
        nameRef: catCol ? absRef(name, { r1: r, c1: rg.c1, r2: r, c2: rg.c1 }) : undefined,
        name: catCol ? undefined : `계열${r - firstData + 1}`,
        catRef: headerRow ? absRef(name, { r1: rg.r1, c1: dataC1, r2: rg.r1, c2: rg.c2 }) : undefined,
        valRef: absRef(name, { r1: r, c1: dataC1, r2: r, c2: rg.c2 }),
      });
  }
  const pie = kind === "pie" || kind === "doughnut";
  if (kind === "bubble") {
    // 거품형: 숫자 열 셋씩 (X · Y · 크기). 항목 열이 있으면 X 대신 1, 2, 3 …
    const numCols = Array.from({ length: rg.c2 - rg.c1 + 1 }, (_, i) => rg.c1 + i).filter(numericCol);
    const out: ChartSeries[] = [];
    for (let i = 0; i + 2 < numCols.length || (i === 0 && numCols.length === 2); i += 3) {
      const [x, y, sz] = numCols.length === 2 ? [undefined, numCols[0], numCols[1]] : [numCols[i], numCols[i + 1], numCols[i + 2]];
      out.push({
        nameRef: headerRow ? absRef(name, { r1: rg.r1, c1: y, r2: rg.r1, c2: y }) : undefined,
        catRef: x !== undefined ? absRef(name, { r1: firstData, c1: x, r2: rg.r2, c2: x }) : undefined,
        valRef: absRef(name, { r1: firstData, c1: y, r2: rg.r2, c2: y }),
        sizeRef: absRef(name, { r1: firstData, c1: sz, r2: rg.r2, c2: sz }),
      });
      if (numCols.length === 2) break;
    }
    return { kind, title: headerRow ? undefined : "차트 제목", legend: out.length > 1 ? "b" : undefined, series: out, edited: true };
  }
  if (kind === "combo") {
    // 혼합형: 마지막 계열을 꺾은선 · 보조 축으로
    const out = series.map((x, i) => (i === series.length - 1 && series.length > 1 ? { ...x, type: "line", secondary: true } : { ...x, type: "column" }));
    return { kind, title: undefined, legend: "b", series: out, edited: true };
  }
  if (kind === "stock") return { kind, title: undefined, legend: "b", series: series.slice(0, 4), edited: true };
  return { kind, grouping, title: pie || series.length === 1 ? (headerRow ? undefined : "차트 제목") : undefined, legend: pie || series.length > 1 ? "b" : undefined, series: pie ? series.slice(0, 1) : series, edited: true };
}

/** 차트가 쓰는 데이터 범위 (계열 · 항목 · 이름 칸을 모두 덮는 범위) */
export function chartRange(wb: Workbook, spec: ChartSpec): { sheet: number; range: Range } | null {
  let out: { sheet: number; range: Range } | null = null;
  for (const s of spec.series)
    for (const ref of [s.nameRef, s.catRef, s.valRef, s.sizeRef]) {
      if (!ref) continue;
      const p = parseRef(wb, ref);
      if (!p) continue;
      if (!out) out = { sheet: p.sheet, range: { ...p.range } };
      else if (out.sheet === p.sheet)
        out.range = { r1: Math.min(out.range.r1, p.range.r1), c1: Math.min(out.range.c1, p.range.c1), r2: Math.max(out.range.r2, p.range.r2), c2: Math.max(out.range.c2, p.range.c2) };
    }
  return out;
}

// ───────── SVG ─────────

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function niceAxis(min: number, max: number): [number, number, number] {
  if (min === max) {
    if (min === 0) return [0, 1, 0.2];
    min = Math.min(0, min);
    max = Math.max(0, max);
  }
  const span = max - min;
  const raw = span / 5;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((k) => k * mag).find((k) => span / k <= 6) ?? 10 * mag;
  return [Math.floor(min / step) * step, Math.ceil(max / step) * step, step];
}

const fmt = (v: number) => (Math.abs(v) >= 1e6 ? `${(v / 1e6).toFixed(Math.abs(v) >= 1e7 ? 0 : 1)}M` : Math.abs(v - Math.round(v)) < 1e-9 ? Math.round(v).toLocaleString("en-US") : v.toFixed(2).replace(/0+$/, "").replace(/\.$/, ""));

export function chartSvg(spec: ChartSpec, data: SeriesData[], w: number, h: number): string {
  const font = Math.max(8, Math.min(13, h / 24));
  const out: string[] = [`<rect x="0" y="0" width="${w}" height="${h}" fill="#FFFFFF" stroke="#D9D9D9"/>`];
  let top = 8;
  if (spec.title) {
    out.push(`<text x="${w / 2}" y="${top + font * 1.3}" font-size="${(font * 1.3).toFixed(1)}" text-anchor="middle" fill="#404040">${esc(spec.title)}</text>`);
    top += font * 2.2;
  }
  const pie = spec.kind === "pie" || spec.kind === "doughnut";
  const color = (i: number, s?: ChartSeries) => s?.color ?? PALETTE[i % PALETTE.length];
  const entries: [string, string][] = pie ? (data[0]?.cats ?? []).map((c, i) => [c, PALETTE[i % PALETTE.length]]) : data.map((d, i) => [d.name || `계열 ${i + 1}`, spec.series[i]?.color ?? PALETTE[i % PALETTE.length]]);
  let left = 8;
  let right = w - 8;
  let bottom = h - 8;
  if (spec.legend && entries.length) {
    const widthOf = (n: string) => n.length * font * 0.62 + font * 2.2;
    if (spec.legend === "b" || spec.legend === "t") {
      const total = entries.reduce((a, [n]) => a + widthOf(n), 0);
      let x = Math.max(8, (w - total) / 2);
      const y = spec.legend === "b" ? h - font * 0.9 : top + font;
      for (const [n, c] of entries) {
        out.push(`<rect x="${x.toFixed(1)}" y="${(y - font * 0.8).toFixed(1)}" width="${(font * 0.8).toFixed(1)}" height="${(font * 0.8).toFixed(1)}" fill="${c}"/><text x="${(x + font).toFixed(1)}" y="${y.toFixed(1)}" font-size="${font.toFixed(1)}" fill="#595959">${esc(n)}</text>`);
        x += widthOf(n);
      }
      if (spec.legend === "b") bottom -= font * 2;
      else top += font * 2;
    } else {
      const itemW = Math.max(...entries.map(([n]) => widthOf(n)));
      const x = spec.legend === "l" ? 8 : w - itemW - 4;
      entries.forEach(([n, c], k) => {
        const y = top + (bottom - top) / 2 - (entries.length * font * 1.5) / 2 + k * font * 1.5 + font;
        out.push(`<rect x="${x.toFixed(1)}" y="${(y - font * 0.8).toFixed(1)}" width="${(font * 0.8).toFixed(1)}" height="${(font * 0.8).toFixed(1)}" fill="${c}"/><text x="${(x + font).toFixed(1)}" y="${y.toFixed(1)}" font-size="${font.toFixed(1)}" fill="#595959">${esc(n)}</text>`);
      });
      if (spec.legend === "l") left += itemW + 8;
      else right -= itemW + 8;
    }
  }
  void color;
  if (pie) {
    const d = data[0];
    const vals = (d?.vals ?? []).map((v) => Math.max(0, v ?? 0));
    const total = vals.reduce((a, b) => a + b, 0) || 1;
    const cx = (left + right) / 2;
    const cy = (top + bottom) / 2;
    const r = Math.max(10, Math.min(right - left, bottom - top) / 2 - 6);
    const hole = spec.kind === "doughnut" ? r * 0.5 : 0;
    let a0 = -Math.PI / 2;
    vals.forEach((v, i) => {
      const a1 = a0 + (v / total) * Math.PI * 2;
      const large = a1 - a0 > Math.PI ? 1 : 0;
      const p = (a: number, rr: number) => `${(cx + rr * Math.cos(a)).toFixed(2)} ${(cy + rr * Math.sin(a)).toFixed(2)}`;
      const path = hole
        ? `M ${p(a0, r)} A ${r} ${r} 0 ${large} 1 ${p(a1, r)} L ${p(a1, hole)} A ${hole} ${hole} 0 ${large} 0 ${p(a0, hole)} Z`
        : vals.filter((x) => x > 0).length === 1 && v > 0
          ? `M ${cx - r} ${cy} A ${r} ${r} 0 1 1 ${cx + r} ${cy} A ${r} ${r} 0 1 1 ${cx - r} ${cy} Z`
          : `M ${cx} ${cy} L ${p(a0, r)} A ${r} ${r} 0 ${large} 1 ${p(a1, r)} Z`;
      out.push(`<path d="${path}" fill="${PALETTE[i % PALETTE.length]}" stroke="#FFFFFF" stroke-width="1"/>`);
      if (spec.dataLabels && v > 0) {
        const am = (a0 + a1) / 2;
        const rr = hole ? (r + hole) / 2 : r * 0.65;
        out.push(`<text x="${(cx + rr * Math.cos(am)).toFixed(1)}" y="${(cy + rr * Math.sin(am) + font * 0.35).toFixed(1)}" font-size="${font.toFixed(1)}" text-anchor="middle" fill="#FFFFFF">${esc(fmt(v))}</text>`);
      }
      a0 = a1;
    });
    return wrap(out.join(""), w, h);
  }
  if (spec.kind === "radar") return wrap(out.join("") + radarSvg(spec, data, left, top, right, bottom, font), w, h);
  if (spec.kind === "stock") return wrap(out.join("") + stockSvg(spec, data, left, top, right, bottom, font), w, h);
  if (spec.kind === "combo") return wrap(out.join("") + comboSvg(spec, data, left, top, right, bottom, font), w, h);
  const horizontal = spec.kind === "bar";
  const scatter = spec.kind === "scatter" || spec.kind === "bubble";
  const stacked = spec.grouping === "stacked" || spec.grouping === "percentStacked";
  const percent = spec.grouping === "percentStacked";
  const n = Math.max(0, ...data.map((d) => d.vals.length));
  const cats = data[0]?.cats ?? [];
  // 값 범위
  let lo = 0;
  let hi = 0;
  if (stacked) {
    for (let k = 0; k < n; k++) {
      let pos = 0;
      let neg = 0;
      const sum = data.reduce((a, d) => a + Math.abs(d.vals[k] ?? 0), 0) || 1;
      for (const d of data) {
        const v = (d.vals[k] ?? 0) / (percent ? sum / 100 : 1);
        if (v >= 0) pos += v;
        else neg += v;
      }
      hi = Math.max(hi, pos);
      lo = Math.min(lo, neg);
    }
  } else for (const d of data) for (const v of d.vals) if (v !== null) [lo, hi] = [Math.min(lo, v), Math.max(hi, v)];
  if (percent) hi = Math.min(hi, 100);
  const [amin, amax, step] = niceAxis(lo, hi);
  // 축 글자 자리
  const labelW = Math.max(...[amin, amax].map((v) => fmt(v).length)) * font * 0.62 + 6;
  const plot = { x1: left + (horizontal ? Math.min(90, Math.max(...cats.map((c) => c.length), 1) * font * 0.65 + 6) : labelW), x2: right, y1: top + 4, y2: bottom - font * 1.6 };
  const valPos = (v: number) => (horizontal ? plot.x1 + ((v - amin) / (amax - amin)) * (plot.x2 - plot.x1) : plot.y2 - ((v - amin) / (amax - amin)) * (plot.y2 - plot.y1));
  // 격자 · 값 눈금
  for (let v = amin; v <= amax + step / 2; v += step) {
    const p = valPos(v);
    if (horizontal) out.push(`<line x1="${p.toFixed(1)}" y1="${plot.y1}" x2="${p.toFixed(1)}" y2="${plot.y2}" stroke="#D9D9D9"/><text x="${p.toFixed(1)}" y="${(plot.y2 + font * 1.2).toFixed(1)}" font-size="${font.toFixed(1)}" text-anchor="middle" fill="#595959">${esc(fmt(v))}${percent ? "%" : ""}</text>`);
    else out.push(`<line x1="${plot.x1}" y1="${p.toFixed(1)}" x2="${plot.x2}" y2="${p.toFixed(1)}" stroke="#D9D9D9"/><text x="${(plot.x1 - 4).toFixed(1)}" y="${(p + font * 0.35).toFixed(1)}" font-size="${font.toFixed(1)}" text-anchor="end" fill="#595959">${esc(fmt(v))}${percent ? "%" : ""}</text>`);
  }
  if (scatter) {
    const xsAll = data.flatMap((d) => d.xs.length ? d.xs : d.vals.map((_, i) => i + 1)).filter((v): v is number => v !== null);
    const [xmin, xmax, xstep] = niceAxis(Math.min(0, ...xsAll), Math.max(...xsAll, 1));
    const xPos = (v: number) => plot.x1 + ((v - xmin) / (xmax - xmin)) * (plot.x2 - plot.x1);
    for (let v = xmin; v <= xmax + xstep / 2; v += xstep) out.push(`<text x="${xPos(v).toFixed(1)}" y="${(plot.y2 + font * 1.2).toFixed(1)}" font-size="${font.toFixed(1)}" text-anchor="middle" fill="#595959">${esc(fmt(v))}</text>`);
    // 거품형: 가장 큰 거품이 그림 영역 짧은 변의 1/8 쯤
    const maxSize = Math.max(1e-9, ...data.flatMap((d) => d.sizes.map((v) => Math.abs(v ?? 0))));
    const rMax = Math.min(plot.x2 - plot.x1, plot.y2 - plot.y1) / 8;
    data.forEach((d, i) => {
      const c = spec.series[i]?.color ?? PALETTE[i % PALETTE.length];
      d.vals.forEach((v, k) => {
        const x = d.xs.length ? d.xs[k] : k + 1;
        if (v === null || x === null || x === undefined) return;
        if (spec.kind === "bubble") {
          const sz = d.sizes[k];
          if (sz === null || sz === undefined || sz <= 0) return;
          const r = Math.max(2, Math.sqrt(sz / maxSize) * rMax);
          out.push(`<circle cx="${xPos(x).toFixed(1)}" cy="${valPos(v).toFixed(1)}" r="${r.toFixed(1)}" fill="${c}" fill-opacity="0.75" stroke="#FFFFFF"/>`);
          if (spec.dataLabels) out.push(`<text x="${xPos(x).toFixed(1)}" y="${(valPos(v) + font * 0.35).toFixed(1)}" font-size="${(font * 0.85).toFixed(1)}" text-anchor="middle" fill="#FFFFFF">${esc(fmt(sz))}</text>`);
        } else out.push(`<circle cx="${xPos(x).toFixed(1)}" cy="${valPos(v).toFixed(1)}" r="3.5" fill="${c}"/>`);
      });
    });
    out.push(`<line x1="${plot.x1}" y1="${plot.y2}" x2="${plot.x2}" y2="${plot.y2}" stroke="#BFBFBF"/>`);
    return wrap(out.join(""), w, h);
  }
  // 항목 축
  const band = n ? ((horizontal ? plot.y2 - plot.y1 : plot.x2 - plot.x1) / n) : 0;
  const catPos = (k: number) => (horizontal ? plot.y1 + band * (k + 0.5) : plot.x1 + band * (k + 0.5));
  const every = Math.max(1, Math.ceil((n * font * 3.2) / Math.max(1, horizontal ? plot.y2 - plot.y1 : plot.x2 - plot.x1)));
  cats.forEach((c, k) => {
    if (k % every) return;
    const p = catPos(k);
    if (horizontal) out.push(`<text x="${(plot.x1 - 4).toFixed(1)}" y="${(p + font * 0.35).toFixed(1)}" font-size="${font.toFixed(1)}" text-anchor="end" fill="#595959">${esc(c)}</text>`);
    else out.push(`<text x="${p.toFixed(1)}" y="${(plot.y2 + font * 1.2).toFixed(1)}" font-size="${font.toFixed(1)}" text-anchor="middle" fill="#595959">${esc(c)}</text>`);
  });
  const zero = valPos(Math.max(amin, Math.min(0, amax)));
  if (spec.kind === "column" || spec.kind === "bar") {
    const groups = stacked ? 1 : data.length || 1;
    const barW = (band * 0.62) / groups;
    const base = new Array(n).fill(0);
    const baseNeg = new Array(n).fill(0);
    data.forEach((d, i) => {
      const c = spec.series[i]?.color ?? PALETTE[i % PALETTE.length];
      d.vals.forEach((raw, k) => {
        if (raw === null) return;
        const sum = data.reduce((a, x) => a + Math.abs(x.vals[k] ?? 0), 0) || 1;
        const v = percent ? (raw / sum) * 100 : raw;
        const from = stacked ? (v >= 0 ? base[k] : baseNeg[k]) : 0;
        const to = from + v;
        if (stacked) {
          if (v >= 0) base[k] = to;
          else baseNeg[k] = to;
        }
        const a = valPos(from);
        const b = valPos(to);
        const off = stacked ? -barW / 2 : -band * 0.31 + barW * i;
        if (horizontal) out.push(`<rect x="${Math.min(a, b).toFixed(1)}" y="${(catPos(k) + off).toFixed(1)}" width="${Math.abs(b - a).toFixed(1)}" height="${barW.toFixed(1)}" fill="${c}"/>`);
        else out.push(`<rect x="${(catPos(k) + off).toFixed(1)}" y="${Math.min(a, b).toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.abs(b - a).toFixed(1)}" fill="${c}"/>`);
        if (spec.dataLabels) {
          if (horizontal) out.push(`<text x="${(Math.max(a, b) + 3).toFixed(1)}" y="${(catPos(k) + off + barW / 2 + font * 0.35).toFixed(1)}" font-size="${(font * 0.9).toFixed(1)}" fill="#404040">${esc(fmt(raw))}</text>`);
          else out.push(`<text x="${(catPos(k) + off + barW / 2).toFixed(1)}" y="${(Math.min(a, b) - 3).toFixed(1)}" font-size="${(font * 0.9).toFixed(1)}" text-anchor="middle" fill="#404040">${esc(fmt(raw))}</text>`);
        }
      });
    });
  } else {
    // 꺾은선 · 영역
    const acc = new Array(n).fill(0);
    data.forEach((d, i) => {
      const c = spec.series[i]?.color ?? PALETTE[i % PALETTE.length];
      const pts: [number, number][] = [];
      const lows: [number, number][] = [];
      d.vals.forEach((raw, k) => {
        if (raw === null && !stacked) return;
        const sum = data.reduce((a, x) => a + Math.abs(x.vals[k] ?? 0), 0) || 1;
        const v = (percent ? ((raw ?? 0) / sum) * 100 : raw ?? 0) + (stacked ? acc[k] : 0);
        lows.push([catPos(k), valPos(stacked ? acc[k] : Math.max(amin, Math.min(0, amax)))]);
        if (stacked) acc[k] = v;
        pts.push([catPos(k), valPos(v)]);
      });
      if (!pts.length) return;
      const line = pts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
      if (spec.kind === "area") {
        const back = [...lows].reverse().map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
        out.push(`<polygon points="${line} ${back}" fill="${c}" fill-opacity="0.85"/>`);
      } else {
        out.push(`<polyline points="${line}" fill="none" stroke="${c}" stroke-width="2.25" stroke-linejoin="round"/>`);
        for (const [x, y] of pts) out.push(`<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="2.5" fill="${c}"/>`);
      }
      if (spec.dataLabels) d.vals.forEach((raw, k) => raw !== null && pts[k] && out.push(`<text x="${pts[k][0].toFixed(1)}" y="${(pts[k][1] - 5).toFixed(1)}" font-size="${(font * 0.9).toFixed(1)}" text-anchor="middle" fill="#404040">${esc(fmt(raw))}</text>`));
    });
  }
  if (horizontal) out.push(`<line x1="${zero.toFixed(1)}" y1="${plot.y1}" x2="${zero.toFixed(1)}" y2="${plot.y2}" stroke="#BFBFBF"/>`);
  else out.push(`<line x1="${plot.x1}" y1="${zero.toFixed(1)}" x2="${plot.x2}" y2="${zero.toFixed(1)}" stroke="#BFBFBF"/>`);
  return wrap(out.join(""), w, h);
}

/** 방사형: 항목마다 축, 값 고리, 계열은 닫힌 선 (filled 면 채움) */
function radarSvg(spec: ChartSpec, data: SeriesData[], left: number, top: number, right: number, bottom: number, font: number): string {
  const out: string[] = [];
  const cats = data[0]?.cats ?? [];
  const n = Math.max(3, cats.length);
  const cx = (left + right) / 2;
  const cy = (top + bottom) / 2 + font * 0.3;
  const r = Math.max(10, Math.min(right - left, bottom - top) / 2 - font * 1.8);
  const all = data.flatMap((d) => d.vals).filter((v): v is number => v !== null);
  const [amin, amax, step] = niceAxis(Math.min(0, ...all), Math.max(0, ...all));
  const rad = (v: number) => ((v - amin) / (amax - amin || 1)) * r;
  const at = (k: number, rr: number) => [cx + rr * Math.sin((2 * Math.PI * k) / n), cy - rr * Math.cos((2 * Math.PI * k) / n)];
  for (let v = amin; v <= amax + step / 2; v += step) {
    const ring = Array.from({ length: n }, (_, k) => at(k, rad(v)).map((x) => x.toFixed(1)).join(",")).join(" ");
    out.push(`<polygon points="${ring}" fill="none" stroke="#D9D9D9"/>`);
    out.push(`<text x="${(cx + 3).toFixed(1)}" y="${(cy - rad(v) + font * 0.35).toFixed(1)}" font-size="${(font * 0.85).toFixed(1)}" fill="#7F7F7F">${esc(fmt(v))}</text>`);
  }
  for (let k = 0; k < n; k++) {
    const [x, y] = at(k, r);
    const [lx, ly] = at(k, r + font * 1.1);
    out.push(`<line x1="${cx}" y1="${cy}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}" stroke="#D9D9D9"/>`);
    out.push(`<text x="${lx.toFixed(1)}" y="${(ly + font * 0.35).toFixed(1)}" font-size="${font.toFixed(1)}" text-anchor="middle" fill="#595959">${esc(cats[k] ?? "")}</text>`);
  }
  data.forEach((d, i) => {
    const c = spec.series[i]?.color ?? PALETTE[i % PALETTE.length];
    const pts = Array.from({ length: n }, (_, k) => at(k, rad(d.vals[k] ?? amin)).map((x) => x.toFixed(1)).join(",")).join(" ");
    out.push(spec.grouping === "filled" ? `<polygon points="${pts}" fill="${c}" fill-opacity="0.45" stroke="${c}" stroke-width="1.5"/>` : `<polygon points="${pts}" fill="none" stroke="${c}" stroke-width="2"/>`);
  });
  return out.join("");
}

/** 축 하나 (값 범위 → 눈금 · 위치) */
function valueAxis(vals: number[], y1: number, y2: number) {
  const [amin, amax, step] = niceAxis(Math.min(0, ...vals), Math.max(0, ...vals));
  return { amin, amax, step, pos: (v: number) => y2 - ((v - amin) / (amax - amin || 1)) * (y2 - y1) };
}

/** 혼합형: 막대 계열은 묶은 막대, 꺾은선 계열은 선. 보조 축 계열은 오른쪽 축 */
function comboSvg(spec: ChartSpec, data: SeriesData[], left: number, top: number, right: number, bottom: number, font: number): string {
  const out: string[] = [];
  const prim = data.map((d, i) => ({ d, i })).filter(({ i }) => !spec.series[i]?.secondary);
  const sec = data.map((d, i) => ({ d, i })).filter(({ i }) => spec.series[i]?.secondary);
  const plot = { x1: left + font * 4, x2: right - (sec.length ? font * 4 : 0), y1: top + 4, y2: bottom - font * 1.6 };
  const A = valueAxis(prim.flatMap(({ d }) => d.vals).filter((v): v is number => v !== null), plot.y1, plot.y2);
  const B = sec.length ? valueAxis(sec.flatMap(({ d }) => d.vals).filter((v): v is number => v !== null), plot.y1, plot.y2) : null;
  for (let v = A.amin; v <= A.amax + A.step / 2; v += A.step) out.push(`<line x1="${plot.x1}" y1="${A.pos(v).toFixed(1)}" x2="${plot.x2}" y2="${A.pos(v).toFixed(1)}" stroke="#D9D9D9"/><text x="${plot.x1 - 4}" y="${(A.pos(v) + font * 0.35).toFixed(1)}" font-size="${font.toFixed(1)}" text-anchor="end" fill="#595959">${esc(fmt(v))}</text>`);
  if (B) for (let v = B.amin; v <= B.amax + B.step / 2; v += B.step) out.push(`<text x="${plot.x2 + 4}" y="${(B.pos(v) + font * 0.35).toFixed(1)}" font-size="${font.toFixed(1)}" fill="#595959">${esc(fmt(v))}</text>`);
  const cats = data[0]?.cats ?? [];
  const n = Math.max(1, ...data.map((d) => d.vals.length));
  const band = (plot.x2 - plot.x1) / n;
  const catPos = (k: number) => plot.x1 + band * (k + 0.5);
  cats.forEach((c, k) => out.push(`<text x="${catPos(k).toFixed(1)}" y="${(plot.y2 + font * 1.2).toFixed(1)}" font-size="${font.toFixed(1)}" text-anchor="middle" fill="#595959">${esc(c)}</text>`));
  const bars = data.map((d, i) => ({ d, i })).filter(({ i }) => (spec.series[i]?.type ?? "column") === "column");
  const barW = (band * 0.62) / Math.max(1, bars.length);
  bars.forEach(({ d, i }, j) => {
    const ax = spec.series[i]?.secondary && B ? B : A;
    const c = spec.series[i]?.color ?? PALETTE[i % PALETTE.length];
    d.vals.forEach((v, k) => {
      if (v === null) return;
      const a = ax.pos(Math.max(ax.amin, Math.min(0, ax.amax)));
      const b = ax.pos(v);
      out.push(`<rect x="${(catPos(k) - band * 0.31 + barW * j).toFixed(1)}" y="${Math.min(a, b).toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.abs(b - a).toFixed(1)}" fill="${c}"/>`);
    });
  });
  data.forEach((d, i) => {
    const type = spec.series[i]?.type ?? "column";
    if (type === "column") return;
    const ax = spec.series[i]?.secondary && B ? B : A;
    const c = spec.series[i]?.color ?? PALETTE[i % PALETTE.length];
    const pts = d.vals.map((v, k) => (v === null ? null : [catPos(k), ax.pos(v)])).filter((p): p is number[] => !!p);
    if (type === "area") out.push(`<polygon points="${pts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ")} ${catPos(d.vals.length - 1).toFixed(1)},${plot.y2} ${catPos(0).toFixed(1)},${plot.y2}" fill="${c}" fill-opacity="0.6"/>`);
    else {
      out.push(`<polyline points="${pts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ")}" fill="none" stroke="${c}" stroke-width="2.25"/>`);
      for (const [x, y] of pts) out.push(`<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="2.5" fill="${c}"/>`);
    }
  });
  out.push(`<line x1="${plot.x1}" y1="${plot.y2}" x2="${plot.x2}" y2="${plot.y2}" stroke="#BFBFBF"/>`);
  return out.join("");
}

/** 주식형: 계열 3개(고가 · 저가 · 종가) 또는 4개(시가 · 고가 · 저가 · 종가) */
function stockSvg(spec: ChartSpec, data: SeriesData[], left: number, top: number, right: number, bottom: number, font: number): string {
  const out: string[] = [];
  const ohlc = data.length >= 4;
  const [o, hi, lo, cl] = ohlc ? data : [null, data[0], data[1], data[2]];
  const plot = { x1: left + font * 4, x2: right, y1: top + 4, y2: bottom - font * 1.6 };
  const A = valueAxis(data.flatMap((d) => d.vals).filter((v): v is number => v !== null), plot.y1, plot.y2);
  for (let v = A.amin; v <= A.amax + A.step / 2; v += A.step) out.push(`<line x1="${plot.x1}" y1="${A.pos(v).toFixed(1)}" x2="${plot.x2}" y2="${A.pos(v).toFixed(1)}" stroke="#D9D9D9"/><text x="${plot.x1 - 4}" y="${(A.pos(v) + font * 0.35).toFixed(1)}" font-size="${font.toFixed(1)}" text-anchor="end" fill="#595959">${esc(fmt(v))}</text>`);
  const n = Math.max(1, hi?.vals.length ?? 0);
  const band = (plot.x2 - plot.x1) / n;
  const x = (k: number) => plot.x1 + band * (k + 0.5);
  (hi?.cats ?? []).forEach((c, k) => out.push(`<text x="${x(k).toFixed(1)}" y="${(plot.y2 + font * 1.2).toFixed(1)}" font-size="${font.toFixed(1)}" text-anchor="middle" fill="#595959">${esc(c)}</text>`));
  for (let k = 0; k < n; k++) {
    const h = hi?.vals[k];
    const l = lo?.vals[k];
    const c = cl?.vals[k];
    if (h != null && l != null) out.push(`<line x1="${x(k).toFixed(1)}" y1="${A.pos(h).toFixed(1)}" x2="${x(k).toFixed(1)}" y2="${A.pos(l).toFixed(1)}" stroke="#404040" stroke-width="1.2"/>`);
    if (ohlc && o) {
      const op = o.vals[k];
      if (op != null && c != null) {
        const up = c >= op;
        out.push(`<rect x="${(x(k) - band * 0.2).toFixed(1)}" y="${A.pos(Math.max(op, c)).toFixed(1)}" width="${(band * 0.4).toFixed(1)}" height="${Math.max(1, Math.abs(A.pos(op) - A.pos(c))).toFixed(1)}" fill="${up ? "#FFFFFF" : "#404040"}" stroke="#404040"/>`);
      }
    } else if (c != null) out.push(`<line x1="${x(k).toFixed(1)}" y1="${A.pos(c).toFixed(1)}" x2="${(x(k) + band * 0.25).toFixed(1)}" y2="${A.pos(c).toFixed(1)}" stroke="#404040" stroke-width="1.5"/>`);
  }
  void spec;
  return out.join("");
}

function wrap(body: string, w: number, h: number): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" font-family="맑은 고딕, Malgun Gothic, sans-serif">${body}</svg>`;
}

export function chartUrl(wb: Workbook, spec: ChartSpec, w: number, h: number, calc?: Calc): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(chartSvg(spec, chartData(wb, spec, calc), Math.max(40, w), Math.max(40, h)))}`;
}

export const CHART_KINDS: { kind: string; grouping?: string; label: string }[] = [
  { kind: "column", label: "묶은 세로 막대형" },
  { kind: "column", grouping: "stacked", label: "누적 세로 막대형" },
  { kind: "column", grouping: "percentStacked", label: "100% 누적 세로 막대형" },
  { kind: "bar", label: "묶은 가로 막대형" },
  { kind: "bar", grouping: "stacked", label: "누적 가로 막대형" },
  { kind: "bar", grouping: "percentStacked", label: "100% 누적 가로 막대형" },
  { kind: "line", label: "꺾은선형" },
  { kind: "line", grouping: "stacked", label: "누적 꺾은선형" },
  { kind: "area", label: "영역형" },
  { kind: "area", grouping: "stacked", label: "누적 영역형" },
  { kind: "pie", label: "원형" },
  { kind: "doughnut", label: "도넛형" },
  { kind: "scatter", label: "분산형" },
  { kind: "bubble", label: "거품형" },
  { kind: "radar", label: "방사형" },
  { kind: "radar", grouping: "filled", label: "채워진 방사형" },
  { kind: "combo", label: "혼합형 (묶은 세로 막대형 - 꺾은선형, 보조 축)" },
  { kind: "stock", label: "주식형 (고가-저가-종가)" },
];
