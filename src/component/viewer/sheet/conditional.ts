/**
 * 조건부 서식 계산: 칸마다 걸린 규칙을 우선순위대로 따져 덧씌울 모양(글자 색 · 채우기 · 진하게 …)과
 * 색조(colorScale) · 데이터 막대(dataBar)를 정한다.
 */
import { CondFormat, CondRule, CondStyle, Range, Sheet } from "../../../types/sheet";
import { Calc, getCell, toScalar } from "./model";
import { isErr, Scalar, toNum } from "./formula/eval";
import { moveFormula } from "./formula/shift";

export interface CondResult extends CondStyle {
  /** 데이터 막대: 너비(0~1)와 색 */
  bar?: { width: number; color: string };
  /** 아이콘 집합: 모음 이름 · 몇째 아이콘(0 = 가장 낮음) · 아이콘 수 */
  icon?: { set: string; index: number; count: number };
  /** 값은 숨기고 아이콘만 */
  hideValue?: boolean;
}

/** 아이콘 모음 → 글자 · 색 (낮은 값부터) */
export function iconGlyph(set: string, index: number): { ch: string; color: string } {
  const R = "#E0463E";
  const Y = "#F2B600";
  const G = "#3BA24A";
  const K = "#7F7F7F";
  const pick = (chs: string[], colors: string[]) => ({ ch: chs[Math.min(index, chs.length - 1)], color: colors[Math.min(index, colors.length - 1)] });
  switch (set) {
    case "3Arrows":
      return pick(["⬇", "➡", "⬆"], [R, Y, G]);
    case "3ArrowsGray":
      return pick(["⬇", "➡", "⬆"], [K, K, K]);
    case "4Arrows":
      return pick(["⬇", "⬊", "⬈", "⬆"], [R, Y, Y, G]);
    case "4ArrowsGray":
      return pick(["⬇", "⬊", "⬈", "⬆"], [K, K, K, K]);
    case "5Arrows":
      return pick(["⬇", "⬊", "➡", "⬈", "⬆"], [R, Y, Y, Y, G]);
    case "5ArrowsGray":
      return pick(["⬇", "⬊", "➡", "⬈", "⬆"], [K, K, K, K, K]);
    case "3Symbols":
    case "3Symbols2":
      return pick(["✖", "!", "✔"], [R, Y, G]);
    case "3Flags":
      return pick(["⚑", "⚑", "⚑"], [R, Y, G]);
    case "3Stars":
      return pick(["☆", "⯪", "★"], [Y, Y, Y]);
    case "3Triangles":
      return pick(["▼", "▬", "▲"], [R, Y, G]);
    case "4Rating":
      return pick(["▂", "▄", "▆", "█"], ["#4472C4"]);
    case "5Rating":
      return pick(["▁", "▂", "▄", "▆", "█"], ["#4472C4"]);
    case "5Quarters":
      return pick(["○", "◔", "◑", "◕", "●"], ["#404040"]);
    case "4RedToBlack":
      return pick(["●", "●", "●", "●"], ["#404040", "#7F7F7F", "#F4A6A6", R]);
    case "4TrafficLights":
      return pick(["●", "●", "●", "●"], ["#404040", R, Y, G]);
    case "5Boxes":
      return pick(["□", "▖", "▚", "▙", "■"], ["#4472C4"]);
    default:
      // 3TrafficLights1 · 3TrafficLights2 · 3Signs
      return pick(["●", "●", "●"], [R, Y, G]);
  }
}

interface RuleStats {
  values: number[];
  min: number;
  max: number;
  avg: number;
  /** 같은 값 개수 (duplicate · unique) */
  counts: Map<string, number>;
}

const inRange = (rg: Range, r: number, c: number) => r >= rg.r1 && r <= rg.r2 && c >= rg.c1 && c <= rg.c2;

/** 시트 하나의 조건부 서식 계산기 (통합 문서가 바뀌면 새로 만든다) */
export class CondEval {
  private stats = new Map<CondFormat, RuleStats>();
  private rules: { cf: CondFormat; rule: CondRule }[];

  constructor(
    private sheet: Sheet,
    private sheetIndex: number,
    private calc: Calc,
  ) {
    this.rules = sheet.conditional?.flatMap((cf) => cf.rules.map((rule) => ({ cf, rule }))).sort((a, b) => a.rule.priority - b.rule.priority) ?? [];
  }

  get empty() {
    return this.rules.length === 0;
  }

  private value(r: number, c: number): Scalar {
    const cell = getCell(this.sheet, r, c);
    if (!cell) return null;
    return cell.formula ? this.calc.cell(this.sheetIndex, r, c) : cell.value.t === "empty" ? null : toScalar(cell.value);
  }

  private statsOf(cf: CondFormat): RuleStats {
    let s = this.stats.get(cf);
    if (s) return s;
    const values: number[] = [];
    const counts = new Map<string, number>();
    for (const rg of cf.ranges) {
      // 열 전체 같은 큰 범위는 쓰는 칸만
      for (const row of this.sheet.rows) {
        if (row.index < rg.r1 || row.index > rg.r2) continue;
        for (const cell of row.cells) {
          if (cell.col < rg.c1 || cell.col > rg.c2) continue;
          const v = this.value(row.index, cell.col);
          if (typeof v === "number") values.push(v);
          if (v !== null && v !== "") {
            const key = typeof v === "string" ? v.toLowerCase() : String(v);
            counts.set(key, (counts.get(key) ?? 0) + 1);
          }
        }
      }
    }
    const min = values.length ? Math.min(...values) : 0;
    const max = values.length ? Math.max(...values) : 0;
    const avg = values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0;
    s = { values, min, max, avg, counts };
    this.stats.set(cf, s);
    return s;
  }

  /** 규칙의 수식 값 (범위 왼쪽 위 기준 상대 참조를 이 칸으로 옮겨) */
  private formula(f: string, cf: CondFormat, r: number, c: number): Scalar {
    const base = cf.ranges[0];
    const moved = moveFormula(f, r - base.r1, c - base.c1);
    return this.calc.formula(moved, this.sheetIndex, r, c);
  }

  private stopValue(stop: { kind: string; value?: string }, s: RuleStats, cf: CondFormat): number {
    const v = Number(stop.value);
    switch (stop.kind) {
      case "min":
        return s.min;
      case "max":
        return s.max;
      case "num":
        return Number.isFinite(v) ? v : (toNumOr(this.formula(stop.value ?? "0", cf, cf.ranges[0].r1, cf.ranges[0].c1), 0));
      case "percent":
        return s.min + ((s.max - s.min) * v) / 100;
      case "percentile": {
        const sorted = [...s.values].sort((a, b) => a - b);
        if (!sorted.length) return 0;
        const k = ((sorted.length - 1) * v) / 100;
        const lo = Math.floor(k);
        return sorted[lo] + (sorted[Math.min(lo + 1, sorted.length - 1)] - sorted[lo]) * (k - lo);
      }
      case "formula":
        return toNumOr(this.formula(stop.value ?? "0", cf, cf.ranges[0].r1, cf.ranges[0].c1), 0);
      default:
        return s.min;
    }
  }

  private matches(rule: CondRule, cf: CondFormat, r: number, c: number): boolean {
    const v = this.value(r, c);
    const text = v === null ? "" : isErr(v) ? v.e : String(v);
    switch (rule.kind) {
      case "cellIs": {
        if (v === null) return false;
        const fs = rule.formulas ?? [];
        const a = this.formula(fs[0] ?? "0", cf, r, c);
        const b = fs[1] !== undefined ? this.formula(fs[1], cf, r, c) : null;
        const cmp = (x: Scalar, y: Scalar) => compareCF(x, y);
        switch (rule.operator) {
          case "equal":
            return cmp(v, a) === 0;
          case "notEqual":
            return cmp(v, a) !== 0;
          case "greaterThan":
            return cmp(v, a) > 0;
          case "greaterThanOrEqual":
            return cmp(v, a) >= 0;
          case "lessThan":
            return cmp(v, a) < 0;
          case "lessThanOrEqual":
            return cmp(v, a) <= 0;
          case "between":
            return cmp(v, a) >= 0 && cmp(v, b) <= 0;
          case "notBetween":
            return cmp(v, a) < 0 || cmp(v, b) > 0;
        }
        return false;
      }
      case "expression": {
        const x = this.formula(rule.formulas?.[0] ?? "FALSE", cf, r, c);
        return x === true || (typeof x === "number" && x !== 0);
      }
      case "containsText":
        return text.toLowerCase().includes((rule.text ?? "").toLowerCase());
      case "notContainsText":
        return !text.toLowerCase().includes((rule.text ?? "").toLowerCase());
      case "beginsWith":
        return text.toLowerCase().startsWith((rule.text ?? "").toLowerCase());
      case "endsWith":
        return text.toLowerCase().endsWith((rule.text ?? "").toLowerCase());
      case "containsBlanks":
        return text.trim() === "";
      case "notContainsBlanks":
        return text.trim() !== "";
      case "containsErrors":
        return isErr(v);
      case "notContainsErrors":
        return !isErr(v);
      case "duplicateValues":
      case "uniqueValues": {
        if (v === null || v === "") return false;
        const n = this.statsOf(cf).counts.get(typeof v === "string" ? v.toLowerCase() : String(v)) ?? 0;
        return rule.kind === "duplicateValues" ? n > 1 : n === 1;
      }
      case "top10": {
        if (typeof v !== "number") return false;
        const s = this.statsOf(cf);
        const sorted = [...s.values].sort((a, b) => (rule.bottom ? a - b : b - a));
        const n = rule.percent ? Math.max(1, Math.floor((sorted.length * (rule.rank ?? 10)) / 100)) : rule.rank ?? 10;
        const edge = sorted[Math.min(n, sorted.length) - 1];
        return edge !== undefined && (rule.bottom ? v <= edge : v >= edge);
      }
      case "aboveAverage": {
        if (typeof v !== "number") return false;
        const s = this.statsOf(cf);
        return rule.above === false ? v < s.avg : v > s.avg;
      }
    }
    return false;
  }

  /** 이 칸에 덧씌울 모양 (없으면 null) */
  at(r: number, c: number): CondResult | null {
    if (this.empty) return null;
    let out = null as CondResult | null;
    for (const { cf, rule } of this.rules) {
      if (!cf.ranges.some((rg) => inRange(rg, r, c))) continue;
      if (rule.kind === "iconSet") {
        const v = this.value(r, c);
        if (typeof v !== "number" || out?.icon) continue;
        const s = this.statsOf(cf);
        const stops = rule.stops ?? [];
        if (!stops.length) continue;
        let index = 0;
        stops.forEach((st, i) => {
          if (v >= this.stopValue(st, s, cf)) index = i;
        });
        if (rule.reverse) index = stops.length - 1 - index;
        out = { ...(out ?? {}), icon: { set: rule.iconSet ?? "3TrafficLights1", index, count: stops.length }, hideValue: rule.iconOnly || undefined };
        continue;
      }
      if (rule.kind === "colorScale" || rule.kind === "dataBar") {
        const v = this.value(r, c);
        if (typeof v !== "number") continue;
        const s = this.statsOf(cf);
        const stops = (rule.stops ?? []).map((st) => ({ at: this.stopValue(st, s, cf), color: st.color ?? "#638EC6" }));
        if (stops.length < 2) continue;
        if (rule.kind === "dataBar") {
          const [lo, hi] = [stops[0].at, stops[stops.length - 1].at];
          const width = hi > lo ? Math.max(0, Math.min(1, (v - lo) / (hi - lo))) : 1;
          out = { ...(out ?? {}), bar: out?.bar ?? { width, color: stops[0].color } };
        } else if (!out?.fill) {
          out = { ...(out ?? {}), fill: scaleColor(stops, v) };
        }
        continue;
      }
      if (!this.matches(rule, cf, r, c)) continue;
      // 먼저 맞은(우선순위가 높은) 규칙의 값이 이긴다
      const st = rule.style ?? {};
      out = {
        ...(out ?? {}),
        color: out?.color ?? st.color,
        fill: out?.fill ?? st.fill,
        bold: out?.bold ?? st.bold,
        italic: out?.italic ?? st.italic,
        underline: out?.underline ?? st.underline,
        strike: out?.strike ?? st.strike,
        numFmt: out?.numFmt ?? st.numFmt,
      };
      if (rule.stop) break;
    }
    return out;
  }
}

function toNumOr(v: Scalar, d: number): number {
  const n = toNum(v);
  return isErr(n) ? d : n;
}

function compareCF(a: Scalar, b: Scalar): number {
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (typeof a === "number" && typeof b === "string" && b.trim() !== "" && Number.isFinite(Number(b))) return a - Number(b);
  const x = a === null ? "" : String(isErr(a) ? a.e : a).toLowerCase();
  const y = b === null ? "" : String(isErr(b) ? b.e : b).toLowerCase();
  if (typeof a === "number" && typeof b === "string") return -1;
  if (typeof a === "string" && typeof b === "number") return 1;
  return x < y ? -1 : x > y ? 1 : 0;
}

function hex(c: string): [number, number, number] {
  const h = c.replace("#", "");
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

/** 색조: 기준값 사이를 이어 섞은 색 */
export function scaleColor(stops: { at: number; color: string }[], v: number): string {
  if (v <= stops[0].at) return stops[0].color;
  for (let i = 1; i < stops.length; i++) {
    const a = stops[i - 1];
    const b = stops[i];
    if (v <= b.at) {
      const t = b.at > a.at ? (v - a.at) / (b.at - a.at) : 1;
      const [r1, g1, b1] = hex(a.color);
      const [r2, g2, b2] = hex(b.color);
      const mix = (x: number, y: number) => Math.round(x + (y - x) * t);
      return `#${[mix(r1, r2), mix(g1, g2), mix(b1, b2)].map((n) => n.toString(16).padStart(2, "0")).join("").toUpperCase()}`;
    }
  }
  return stops[stops.length - 1].color;
}
