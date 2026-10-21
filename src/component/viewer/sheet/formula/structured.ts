import { tokenize } from "./parse";
/**
 * 표 구조적 참조: 표1[열] · 표1[[#머리글],[열]] · 표1[@열] · 표1[#All] · [@열](표 안에서) …
 * 사양 글("[...]")을 읽고 쓰고, 표 범위 안 칸 범위로 푼다.
 */

export type StructPart = "#All" | "#Data" | "#Headers" | "#Totals" | "#This Row";

export interface StructSpec {
  /** 행 부분들 (없으면 #Data) */
  parts: StructPart[];
  /** 열 범위 [처음, 끝] (없으면 모든 열) */
  cols?: [string, string];
}

const PARTS: Record<string, StructPart> = {
  "#all": "#All",
  "#data": "#Data",
  "#headers": "#Headers",
  "#totals": "#Totals",
  "#this row": "#This Row",
};

/** 열 이름 안 특수 글자는 '로 막는다 ([ ] # ') */
export const escapeColumn = (name: string) => name.replace(/(['#[\]])/g, "'$1");
const unescape = (s: string) => s.replace(/'(.)/g, "$1");

/** "[...]" 안 항목들: 최상위 대괄호 묶음 또는 맨 글 */
function items(inner: string): string[] {
  const out: string[] = [];
  let i = 0;
  let cur = "";
  while (i < inner.length) {
    const ch = inner[i];
    if (ch === "'") {
      cur += inner.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (ch === "[") {
      let depth = 0;
      let j = i;
      for (; j < inner.length; j++) {
        if (inner[j] === "'") {
          j++;
          continue;
        }
        if (inner[j] === "[") depth++;
        else if (inner[j] === "]") {
          depth--;
          if (depth === 0) break;
        }
      }
      cur += inner.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    if (ch === ",") {
      out.push(cur.trim());
      cur = "";
      i++;
      continue;
    }
    cur += ch;
    i++;
  }
  if (cur.trim() || !out.length) out.push(cur.trim());
  return out;
}

const strip = (s: string) => (s.startsWith("[") && s.endsWith("]") ? s.slice(1, -1) : s);

/** 사양 글 → 뜻 ("[열]" · "[[#Headers],[열1]:[열2]]" · "[@열]" · "[#All]" · "") */
export function parseSpec(spec: string): StructSpec | null {
  const s = spec.trim();
  if (!s) return { parts: [] };
  if (!s.startsWith("[") || !s.endsWith("]")) return null;
  const inner = s.slice(1, -1);
  // [@열] · [@[열 이름]] · [@]
  if (inner.startsWith("@")) {
    const col = strip(inner.slice(1).trim());
    return col ? { parts: ["#This Row"], cols: [unescape(col), unescape(col)] } : { parts: ["#This Row"] };
  }
  const parts: StructPart[] = [];
  let cols: [string, string] | undefined;
  const list = inner.includes("[") ? items(inner) : [inner];
  for (const raw of list) {
    const it = raw.trim();
    // 열 범위 [가]:[나]
    const range = /^\[(.*)\]\s*:\s*\[(.*)\]$/.exec(it);
    if (range && !range[1].startsWith("#")) {
      cols = [unescape(range[1]), unescape(range[2])];
      continue;
    }
    const body = strip(it);
    const part = PARTS[body.toLowerCase()];
    if (part) parts.push(part);
    else if (body.startsWith("@")) {
      parts.push("#This Row");
      const c = strip(body.slice(1));
      if (c) cols = [unescape(c), unescape(c)];
    } else cols = [unescape(body), unescape(body)];
  }
  return { parts, cols };
}

/** 뜻 → 사양 글 (파일에 쓰는 긴 꼴) */
export function writeSpec(spec: StructSpec): string {
  const col = (n: string) => `[${escapeColumn(n)}]`;
  const colPart = spec.cols ? (spec.cols[0] === spec.cols[1] ? col(spec.cols[0]) : `${col(spec.cols[0])}:${col(spec.cols[1])}`) : "";
  if (!spec.parts.length) return colPart ? (spec.cols![0] === spec.cols![1] ? colPart : `[${colPart}]`) : "";
  const parts = spec.parts.map((p) => `[${p}]`);
  if (!colPart) return parts.length === 1 ? parts[0] : `[${parts.join(",")}]`;
  return `[${[...parts, colPart].join(",")}]`;
}

export interface TableArea {
  sheet: number;
  r1: number;
  c1: number;
  r2: number;
  c2: number;
  header: boolean;
  totals: boolean;
  columns: string[];
}

/** 구조적 참조 → 칸 범위 (row: 수식이 놓인 행, #This Row용). 못 풀면 null */
export function resolveSpec(t: TableArea, spec: StructSpec, row: number): { r1: number; c1: number; r2: number; c2: number } | null {
  let c1 = t.c1;
  let c2 = t.c2;
  if (spec.cols) {
    const a = t.columns.findIndex((n) => n.toLowerCase() === spec.cols![0].toLowerCase());
    const b = t.columns.findIndex((n) => n.toLowerCase() === spec.cols![1].toLowerCase());
    if (a < 0 || b < 0) return null;
    c1 = t.c1 + Math.min(a, b);
    c2 = t.c1 + Math.max(a, b);
  }
  const dataR1 = t.header ? t.r1 + 1 : t.r1;
  const dataR2 = t.totals ? t.r2 - 1 : t.r2;
  const parts = spec.parts.length ? spec.parts : ["#Data" as StructPart];
  let r1 = Infinity;
  let r2 = -Infinity;
  for (const p of parts) {
    let a: number;
    let b: number;
    if (p === "#All") [a, b] = [t.r1, t.r2];
    else if (p === "#Data") [a, b] = [dataR1, dataR2];
    else if (p === "#Headers") {
      if (!t.header) return null;
      [a, b] = [t.r1, t.r1];
    } else if (p === "#Totals") {
      if (!t.totals) return null;
      [a, b] = [t.r2, t.r2];
    } else {
      if (row < dataR1 || row > dataR2) return null;
      [a, b] = [row, row];
    }
    r1 = Math.min(r1, a);
    r2 = Math.max(r2, b);
  }
  if (r1 > r2) return null;
  return { r1, c1, r2, c2 };
}

/** 표 이름 없는 참조([@열])는 들어 있는 표 이름을 붙이고, [@열]은 파일에 쓰는 긴 꼴로 */
export function qualifyStructRefs(formula: string, table: string | undefined): string {
  if (!formula.includes("[")) return formula;
  const toks = tokenize(formula);
  let out = "";
  let at = 0;
  for (const t of toks) {
    if (t.k !== "struct") continue;
    const name = t.table ?? table;
    const spec = parseSpec(t.spec);
    if (!name || !spec) continue;
    const longSpec = spec.parts.includes("#This Row") || !t.table ? writeSpec(spec) : t.spec;
    out += formula.slice(at, t.s) + name + longSpec;
    at = t.e;
  }
  return out + formula.slice(at);
}

