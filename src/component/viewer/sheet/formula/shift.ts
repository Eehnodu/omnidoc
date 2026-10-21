/**
 * 수식 안 참조 고치기: 복사(상대 참조 이동) · 행/열 넣기·지우기 · 시트 이름 바꾸기.
 * 원래 글의 모양(빈칸 · 대소문자 · 함수)은 그대로 두고 참조 글만 바꾼다.
 */
import { colLetters, quoteSheet, RefTok, Tok, tokenize } from "./parse";

function refText(prefix: string, t: { col?: number; row?: number; absC: boolean; absR: boolean }): string {
  let s = prefix;
  if (t.col !== undefined) s += (t.absC ? "$" : "") + colLetters(t.col);
  if (t.row !== undefined) s += (t.absR ? "$" : "") + (t.row + 1);
  return s;
}

/** 참조 토큰 글에서 시트 부분 ("Sheet1!" · "'A B'!") */
function prefixOf(src: string, t: RefTok): string {
  const text = src.slice(t.s, t.e);
  const bang = text.lastIndexOf("!");
  return bang >= 0 ? text.slice(0, bang + 1) : "";
}

type Edit = { s: number; e: number; text: string };

function apply(src: string, edits: Edit[]): string {
  let out = "";
  let at = 0;
  for (const ed of edits.sort((a, b) => a.s - b.s)) {
    out += src.slice(at, ed.s) + ed.text;
    at = ed.e;
  }
  return out + src.slice(at);
}

/** 참조 토큰을 하나씩 또는 범위(a:b) 짝으로 */
function refGroups(toks: Tok[]): { a: RefTok; b?: RefTok }[] {
  const out: { a: RefTok; b?: RefTok }[] = [];
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.k !== "ref") continue;
    const op = toks[i + 1];
    const b = toks[i + 2];
    if (op?.k === "op" && op.v === ":" && b?.k === "ref") {
      out.push({ a: t, b });
      i += 2;
    } else out.push({ a: t });
  }
  return out;
}

/** 복사 · 채우기: 상대 참조를 dr행 · dc열만큼 옮긴다. 시트 밖으로 나가면 #REF! */
export function moveFormula(formula: string, dr: number, dc: number): string {
  if (!dr && !dc) return formula;
  const toks = tokenize(formula);
  const edits: Edit[] = [];
  for (const { a, b } of refGroups(toks)) {
    const parts = b ? [a, b] : [a];
    const moved = parts.map((t) => ({
      ...t,
      row: t.row === undefined ? undefined : t.absR ? t.row : t.row + dr,
      col: t.col === undefined ? undefined : t.absC ? t.col : t.col + dc,
    }));
    if (moved.some((t) => (t.row !== undefined && (t.row < 0 || t.row > 1048575)) || (t.col !== undefined && (t.col < 0 || t.col > 16383)))) {
      edits.push({ s: a.s, e: (b ?? a).e, text: prefixOf(formula, a) + "#REF!" });
      continue;
    }
    edits.push({ s: a.s, e: a.e, text: refText(prefixOf(formula, a), moved[0]) });
    if (b) edits.push({ s: b.s, e: b.e, text: refText(prefixOf(formula, b), moved[1]) });
  }
  return apply(formula, edits);
}

/** 칸 옮기기(잘라 붙이기 · 끌어 옮기기): 옮긴 범위 안을 가리키는 참조를 새 자리로 */
export function relocateRefs(formula: string, formulaSheet: string, movedSheet: string, src: { r1: number; c1: number; r2: number; c2: number }, dr: number, dc: number): string {
  const toks = tokenize(formula);
  const edits: Edit[] = [];
  const inside = (t: RefTok) => t.row !== undefined && t.col !== undefined && t.row >= src.r1 && t.row <= src.r2 && t.col >= src.c1 && t.col <= src.c2;
  for (const { a, b } of refGroups(toks)) {
    if ((a.sheet ?? formulaSheet).toLowerCase() !== movedSheet.toLowerCase()) continue;
    const parts = b ? [a, b] : [a];
    if (!parts.every(inside)) continue;
    parts.forEach((t) => edits.push({ s: t.s, e: t.e, text: refText(prefixOf(formula, t), { ...t, row: t.row! + dr, col: t.col! + dc }) }));
  }
  return edits.length ? apply(formula, edits) : formula;
}

/** 행/열 바꿈 붙여넣기: from 칸의 수식을 to 칸으로 옮기며 상대 참조의 행 · 열 거리를 맞바꾼다 */
export function transposeFormula(formula: string, from: { r: number; c: number }, to: { r: number; c: number }): string {
  const toks = tokenize(formula);
  const edits: Edit[] = [];
  for (const { a, b } of refGroups(toks)) {
    const parts = b ? [a, b] : [a];
    const moved = parts.map((t) => {
      if (t.row !== undefined && t.col !== undefined && !t.absR && !t.absC) return { ...t, row: to.r + (t.col - from.c), col: to.c + (t.row - from.r) };
      return { ...t, row: t.row === undefined || t.absR ? t.row : t.row + to.r - from.r, col: t.col === undefined || t.absC ? t.col : t.col + to.c - from.c };
    });
    if (moved.some((t) => (t.row !== undefined && (t.row < 0 || t.row > 1048575)) || (t.col !== undefined && (t.col < 0 || t.col > 16383)))) {
      edits.push({ s: a.s, e: (b ?? a).e, text: prefixOf(formula, a) + "#REF!" });
      continue;
    }
    edits.push({ s: a.s, e: a.e, text: refText(prefixOf(formula, a), moved[0]) });
    if (b) edits.push({ s: b.s, e: b.e, text: refText(prefixOf(formula, b), moved[1]) });
  }
  return apply(formula, edits);
}

export interface StructChange {
  /** 바뀌는 시트 이름 */
  sheet: string;
  rows: boolean;
  at: number;
  /** 양수면 넣기, 음수면 지우기 */
  count: number;
}

/** 위치 하나를 넣기/지우기에 맞춰 옮긴다 (지운 자리면 null) */
function shiftIndex(i: number, at: number, count: number): number | null {
  if (count > 0) return i >= at ? i + count : i;
  const n = -count;
  if (i < at) return i;
  if (i < at + n) return null;
  return i - n;
}

/**
 * 행 · 열 넣기/지우기에 맞춰 수식 참조를 고친다.
 * formulaSheet: 수식이 놓인 시트 이름 (시트 이름 없는 참조가 가리키는 시트).
 */
export function adjustFormula(formula: string, formulaSheet: string, ch: StructChange): string {
  const toks = tokenize(formula);
  const edits: Edit[] = [];
  const same = (name: string | undefined) => (name ?? formulaSheet).toLowerCase() === ch.sheet.toLowerCase();
  for (const { a, b } of refGroups(toks)) {
    if (!same(a.sheet)) continue;
    const key = ch.rows ? "row" : "col";
    const prefixA = prefixOf(formula, a);
    if (!b) {
      const v = a[key];
      if (v === undefined) continue;
      const nv = shiftIndex(v, ch.at, ch.count);
      edits.push({ s: a.s, e: a.e, text: nv === null ? prefixA + "#REF!" : refText(prefixA, { ...a, [key]: nv }) });
      continue;
    }
    const v1 = a[key];
    const v2 = b[key];
    if (v1 === undefined || v2 === undefined) continue; // 열 전체 범위에 행 넣기 등은 그대로
    let n1: number | null;
    let n2: number | null;
    if (ch.count > 0) {
      n1 = v1 >= ch.at ? v1 + ch.count : v1;
      n2 = v2 >= ch.at ? v2 + ch.count : v2;
    } else {
      const n = -ch.count;
      const end = ch.at + n - 1;
      // 범위가 지운 부분을 걸치면 줄인다
      if (v1 >= ch.at && v2 <= end) {
        n1 = null;
        n2 = null;
      } else {
        n1 = v1 < ch.at ? v1 : v1 <= end ? ch.at : v1 - n;
        n2 = v2 < ch.at ? v2 : v2 <= end ? ch.at - 1 : v2 - n;
      }
    }
    if (n1 === null || n2 === null) {
      edits.push({ s: a.s, e: b.e, text: prefixA + "#REF!" });
      continue;
    }
    edits.push({ s: a.s, e: a.e, text: refText(prefixA, { ...a, [key]: n1 }) });
    edits.push({ s: b.s, e: b.e, text: refText(prefixOf(formula, b), { ...b, [key]: n2 }) });
  }
  return edits.length ? apply(formula, edits) : formula;
}

/** 시트 이름을 바꾸면 그 시트를 가리키는 참조의 이름도 */
export function renameInFormula(formula: string, from: string, to: string): string {
  const toks = tokenize(formula);
  const edits: Edit[] = [];
  for (const t of toks) {
    if (t.k !== "ref" || t.sheet === undefined || t.sheet.toLowerCase() !== from.toLowerCase()) continue;
    const text = formula.slice(t.s, t.e);
    const bang = text.lastIndexOf("!");
    edits.push({ s: t.s, e: t.s + bang + 1, text: quoteSheet(to) + "!" });
  }
  return edits.length ? apply(formula, edits) : formula;
}

/** 범위 하나(병합 · 정의된 이름 등)를 넣기/지우기에 맞춰 (다 지워지면 null) */
export function adjustRange(r: { r1: number; c1: number; r2: number; c2: number }, rows: boolean, at: number, count: number) {
  const [lo, hi] = rows ? [r.r1, r.r2] : [r.c1, r.c2];
  let nlo: number;
  let nhi: number;
  if (count > 0) {
    nlo = lo >= at ? lo + count : lo;
    nhi = hi >= at ? hi + count : hi;
  } else {
    const n = -count;
    const end = at + n - 1;
    if (lo >= at && hi <= end) return null;
    nlo = lo < at ? lo : lo <= end ? at : lo - n;
    nhi = hi < at ? hi : hi <= end ? at - 1 : hi - n;
  }
  return rows ? { ...r, r1: nlo, r2: nhi } : { ...r, c1: nlo, c2: nhi };
}
