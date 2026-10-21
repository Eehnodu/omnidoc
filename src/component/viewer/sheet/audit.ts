/** 수식 분석: 참조되는 · 참조하는 셀 추적, 오류 검사, 수식 계산(한 단계씩) */
import { Range, Sheet, Workbook } from "../../../types/sheet";
import { Calc, getCell } from "./model";
import { evaluateNode, isErr, isMatrix, Val } from "./formula/eval";
import { colLetters, Node, parse, quoteSheet, RefTok } from "./formula/parse";
import { parseSpec, resolveSpec } from "./formula/structured";
import { moveFormula } from "./formula/shift";

export interface RefArea {
  sheet: number;
  range: Range;
}

const MAX_R = 1048575;
const MAX_C = 16383;

/** 수식이 읽는 범위들 (이름 · 표 참조도 풀어서) */
export function refsOf(wb: Workbook, calc: Calc, formula: string, s: number, r: number, c: number): RefArea[] {
  let node: Node;
  try {
    node = parse(formula);
  } catch {
    return [];
  }
  const out: RefArea[] = [];
  const seenNames = new Set<string>();
  const sheetOf = (t: RefTok, here: number) => (t.sheet ? calc.sheetIndex(t.sheet) : here);
  const walk = (n: Node, here: number) => {
    switch (n.k) {
      case "ref": {
        const k = sheetOf(n.ref, here);
        if (k < 0 || n.ref.row === undefined || n.ref.col === undefined) return;
        out.push({ sheet: k, range: { r1: n.ref.row, c1: n.ref.col, r2: n.ref.row, c2: n.ref.col } });
        return;
      }
      case "range": {
        const k = sheetOf(n.a, here);
        if (k < 0) return;
        const ext = calc.extent(k);
        const r1 = n.a.row ?? 0;
        const r2 = n.b.row ?? Math.min(MAX_R, Math.max(0, ext.rows - 1));
        const c1 = n.a.col ?? 0;
        const c2 = n.b.col ?? Math.min(MAX_C, Math.max(0, ext.cols - 1));
        out.push({ sheet: k, range: { r1: Math.min(r1, r2), c1: Math.min(c1, c2), r2: Math.max(r1, r2), c2: Math.max(c1, c2) } });
        return;
      }
      case "name": {
        const key = n.v.toLowerCase();
        if (seenNames.has(key)) return;
        seenNames.add(key);
        const def = calc.name(n.v, here);
        if (def) walk(def, here);
        return;
      }
      case "struct": {
        const t = calc.table(n.table, here, r, c);
        const spec = parseSpec(n.spec);
        const rg = t && spec ? resolveSpec(t, spec, r) : null;
        if (t && rg) out.push({ sheet: t.sheet, range: rg });
        return;
      }
      case "call":
        n.args.forEach((a) => walk(a, here));
        return;
      case "unary":
      case "pct":
        walk(n.x, here);
        return;
      case "bin":
        walk(n.a, here);
        walk(n.b, here);
        return;
      case "array":
        n.rows.forEach((row) => row.forEach((x) => walk(x, here)));
        return;
    }
  };
  walk(node, s);
  void wb;
  return out;
}

const inside = (rg: Range, r: number, c: number) => r >= rg.r1 && r <= rg.r2 && c >= rg.c1 && c <= rg.c2;

/** 이 칸을 읽는 수식 칸들 */
export function dependentsOf(wb: Workbook, calc: Calc, s: number, r: number, c: number): { sheet: number; r: number; c: number }[] {
  const out: { sheet: number; r: number; c: number }[] = [];
  wb.sheets.forEach((sh, k) => {
    for (const row of sh.rows)
      for (const cell of row.cells) {
        if (!cell.formula) continue;
        if (refsOf(wb, calc, cell.formula, k, row.index, cell.col).some((a) => a.sheet === s && inside(a.range, r, c))) out.push({ sheet: k, r: row.index, c: cell.col });
      }
  });
  return out;
}

// ───────── 추적 화살표 ─────────

export interface TraceArrow {
  /** 화살표가 놓인 시트 */
  sheet: number;
  /** 출발 (참조되는 칸 · 범위). 다른 시트면 external */
  from: Range;
  to: { r: number; c: number };
  kind: "prec" | "dep" | "error";
  /** 다른 시트 · 통합 문서와 이어짐 (점선 + 시트 그림) */
  external?: string;
}

const key = (k: number, r: number, c: number) => `${k}:${r}:${c}`;

/**
 * 참조되는 셀 추적: 처음엔 고른 칸의 직접 참조, 다시 누르면 이미 그린 화살표 끝의 수식 칸들에서 한 단계 더.
 * traced: 이미 추적한 칸 ("시트:행:열")
 */
export function tracePrecedents(wb: Workbook, s: number, from: { r: number; c: number }, arrows: TraceArrow[], traced: Set<string>, errorsOnly = false): { arrows: TraceArrow[]; traced: Set<string> } {
  const calc = new Calc(wb);
  const next = new Set(traced);
  let frontier: { sheet: number; r: number; c: number }[] = [];
  if (!traced.has(key(s, from.r, from.c))) frontier = [{ sheet: s, r: from.r, c: from.c }];
  else {
    // 그린 화살표의 출발 범위 안 수식 칸 중 아직 안 한 것
    for (const a of arrows) {
      if (a.kind === "dep" || a.external) continue;
      const sh = wb.sheets[a.sheet];
      for (const row of sh.rows) {
        if (row.index < a.from.r1 || row.index > a.from.r2) continue;
        for (const cell of row.cells) if (cell.formula && cell.col >= a.from.c1 && cell.col <= a.from.c2 && !next.has(key(a.sheet, row.index, cell.col))) frontier.push({ sheet: a.sheet, r: row.index, c: cell.col });
      }
    }
  }
  const out = [...arrows];
  for (const f of frontier) {
    next.add(key(f.sheet, f.r, f.c));
    const cell = getCell(wb.sheets[f.sheet], f.r, f.c);
    if (!cell?.formula) continue;
    for (const a of refsOf(wb, calc, cell.formula, f.sheet, f.r, f.c)) {
      if (errorsOnly && !rangeHasError(wb.sheets[a.sheet], a.range)) continue;
      const kind = errorsOnly ? "error" : "prec";
      if (a.sheet !== f.sheet) out.push({ sheet: f.sheet, from: a.range, to: { r: f.r, c: f.c }, kind, external: wb.sheets[a.sheet]?.name ?? "?" });
      else out.push({ sheet: f.sheet, from: a.range, to: { r: f.r, c: f.c }, kind });
    }
  }
  return { arrows: dedupe(out), traced: next };
}

/** 참조하는 셀 추적 (같은 방식으로 한 단계씩) */
export function traceDependents(wb: Workbook, s: number, from: { r: number; c: number }, arrows: TraceArrow[], traced: Set<string>): { arrows: TraceArrow[]; traced: Set<string> } {
  const calc = new Calc(wb);
  const next = new Set(traced);
  let frontier: { sheet: number; r: number; c: number }[] = [];
  if (!traced.has(key(s, from.r, from.c))) frontier = [{ sheet: s, r: from.r, c: from.c }];
  else for (const a of arrows) if (a.kind === "dep" && !next.has(key(a.sheet, a.to.r, a.to.c))) frontier.push({ sheet: a.sheet, r: a.to.r, c: a.to.c });
  const out = [...arrows];
  for (const f of frontier) {
    next.add(key(f.sheet, f.r, f.c));
    for (const d of dependentsOf(wb, calc, f.sheet, f.r, f.c)) {
      if (d.sheet !== f.sheet) out.push({ sheet: f.sheet, from: { r1: f.r, c1: f.c, r2: f.r, c2: f.c }, to: { r: f.r, c: f.c }, kind: "dep", external: wb.sheets[d.sheet].name });
      else out.push({ sheet: f.sheet, from: { r1: f.r, c1: f.c, r2: f.r, c2: f.c }, to: { r: d.r, c: d.c }, kind: "dep" });
    }
  }
  return { arrows: dedupe(out), traced: next };
}

function rangeHasError(sh: Sheet | undefined, rg: Range): boolean {
  if (!sh) return false;
  return sh.rows.some((row) => row.index >= rg.r1 && row.index <= rg.r2 && row.cells.some((c) => c.col >= rg.c1 && c.col <= rg.c2 && c.value.t === "error"));
}

function dedupe(list: TraceArrow[]): TraceArrow[] {
  const seen = new Set<string>();
  return list.filter((a) => {
    const k = `${a.sheet}:${a.kind}:${a.from.r1},${a.from.c1},${a.from.r2},${a.from.c2}>${a.to.r},${a.to.c}:${a.external ?? ""}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

// ───────── 오류 검사 (녹색 삼각형) ─────────

export type IssueKind = "evalError" | "numberStoredAsText" | "formula";

export const ISSUE_LABEL: Record<IssueKind, string> = {
  evalError: "수식 결과가 오류 값입니다",
  numberStoredAsText: "텍스트 형식으로 저장된 숫자입니다",
  formula: "이 칸의 수식이 주변 수식과 다릅니다",
};

const NUMBER_TEXT = /^\s*[-+]?(\d{1,3}(,\d{3})+|\d+)?(\.\d+)?([eE][-+]?\d+)?%?\s*$/;

export function isIgnored(sheet: Sheet, r: number, c: number, kind: IssueKind): boolean {
  return !!sheet.ignoredErrors?.some((g) => g.kinds.includes(kind) && g.ranges.some((rg) => inside(rg, r, c)));
}

/** 칸 하나의 오류 검사 결과 (무시한 것 빼고) */
export function cellIssue(sheet: Sheet, r: number, c: number): IssueKind | null {
  const cell = getCell(sheet, r, c);
  if (!cell) return null;
  let kind: IssueKind | null = null;
  if (cell.formula) {
    if (cell.value.t === "error") kind = "evalError";
    else if (inconsistent(sheet, r, c, cell.formula)) kind = "formula";
  } else if (cell.value.t === "text" && /\d/.test(cell.value.v) && NUMBER_TEXT.test(cell.value.v)) kind = "numberStoredAsText";
  return kind && !isIgnored(sheet, r, c, kind) ? kind : null;
}

/** 양옆(또는 위아래) 수식이 서로 같은 꼴인데 이 칸만 다르면 일관성 없는 수식 */
const SUMMARY = /^\s*(SUBTOTAL|AGGREGATE)\s*\(/i;

function inconsistent(sheet: Sheet, r: number, c: number, f: string): boolean {
  // 부분합 · 집계 행은 요약이라 주변과 다른 것이 정상
  if (SUMMARY.test(f)) return false;
  const pairs: [number, number, number, number][] = [
    [0, -1, 0, 1],
    [-1, 0, 1, 0],
  ];
  for (const [ar, ac, br, bc] of pairs) {
    const a = r + ar >= 0 && c + ac >= 0 ? getCell(sheet, r + ar, c + ac)?.formula : undefined;
    const b = getCell(sheet, r + br, c + bc)?.formula;
    if (!a || !b || SUMMARY.test(a) || SUMMARY.test(b)) continue;
    const fromA = moveFormula(a, -ar, -ac);
    if (fromA === moveFormula(b, -br, -bc) && fromA !== f) return true;
  }
  return false;
}

/** 시트의 오류 검사 대상 칸들 (행 → 열 순서) */
export function sheetIssues(sheet: Sheet): { r: number; c: number; kind: IssueKind }[] {
  const out: { r: number; c: number; kind: IssueKind }[] = [];
  for (const row of [...sheet.rows].sort((a, b) => a.index - b.index))
    for (const cell of [...row.cells].sort((a, b) => a.col - b.col)) {
      const k = cellIssue(sheet, row.index, cell.col);
      if (k) out.push({ r: row.index, c: cell.col, kind: k });
    }
  return out;
}

// ───────── 수식 계산 (한 단계씩) ─────────

function refText(t: RefTok, withSheet: boolean): string {
  let s = withSheet && t.sheet ? `${quoteSheet(t.sheet)}!` : "";
  if (t.col !== undefined) s += (t.absC ? "$" : "") + colLetters(t.col);
  if (t.row !== undefined) s += (t.absR ? "$" : "") + (t.row + 1);
  return s;
}

const fmtNum = (v: number) => (Number.isInteger(v) ? String(v) : String(Number(v.toPrecision(15))));

const OP_PREC: Record<string, number> = { ":": 9, "^": 6, "*": 5, "/": 5, "+": 4, "-": 4, "&": 3, "=": 2, "<>": 2, "<": 2, ">": 2, "<=": 2, ">=": 2 };

/** 식 나무 → 수식 글 (mark 인 조각은 \u0001 … \u0002 로 감싼다) */
export function printNode(n: Node, mark?: Node): string {
  const wrap = (x: Node, text: string) => (x === mark ? `\u0001${text}\u0002` : text);
  const go = (x: Node, parent = 0): string => {
    let t: string;
    switch (x.k) {
      case "num":
        t = fmtNum(x.v);
        break;
      case "str":
        t = `"${x.v.replace(/"/g, '""')}"`;
        break;
      case "bool":
        t = x.v ? "TRUE" : "FALSE";
        break;
      case "err":
        t = x.v;
        break;
      case "ref":
        t = refText(x.ref, true);
        break;
      case "range":
        t = `${refText(x.a, true)}:${refText({ ...x.b, sheet: undefined }, false)}`;
        break;
      case "name":
        t = x.v;
        break;
      case "struct":
        t = `${x.table ?? ""}${x.spec}`;
        break;
      case "call":
        t = `${x.name}(${x.args.map((a) => go(a)).join(",")})`;
        break;
      case "unary":
        t = `${x.op}${go(x.x, 7)}`;
        break;
      case "pct":
        t = `${go(x.x, 8)}%`;
        break;
      case "bin": {
        const p = OP_PREC[x.op] ?? 1;
        const inner = `${go(x.a, p)}${x.op}${go(x.b, p + 1)}`;
        t = p < parent ? `(${inner})` : inner;
        break;
      }
      case "array":
        t = `{${x.rows.map((row) => row.map((v) => go(v)).join(",")).join(";")}}`;
        break;
      case "missing":
        t = "";
        break;
    }
    return wrap(x, t);
  };
  return "=" + go(n);
}

const LITERAL = new Set(["num", "str", "bool", "err", "missing"]);
const isLiteral = (n: Node): boolean => LITERAL.has(n.k) || (n.k === "array" && n.rows.every((row) => row.every(isLiteral)));

/** 다음에 계산할 조각 (안쪽 · 왼쪽부터). 함수 인수인 범위 · 표 참조는 함수와 함께 계산한다 */
export function nextStep(root: Node): Node | null {
  const find = (n: Node, asArg: boolean): Node | null => {
    if (isLiteral(n)) return null;
    switch (n.k) {
      case "ref":
      case "name":
        return n;
      case "range":
      case "struct":
        return asArg ? null : n;
      case "call": {
        // IF 는 조건을 먼저, 그다음 고른 쪽과 함께 통째로
        if (n.name.toUpperCase() === "IF" && n.args[0]) {
          const cond = find(n.args[0], false);
          return cond ?? n;
        }
        for (const a of n.args) {
          const x = find(a, true);
          if (x) return x;
        }
        return n;
      }
      case "unary":
      case "pct":
        return find(n.x, false) ?? n;
      case "bin":
        return find(n.a, n.op === ":") ?? find(n.b, n.op === ":") ?? n;
      case "array":
        for (const row of n.rows)
          for (const v of row) {
            const x = find(v, false);
            if (x) return x;
          }
        return null;
      default:
        return null;
    }
  };
  return find(root, false);
}

function literalOf(v: Val): Node {
  if (isMatrix(v)) return { k: "array", rows: v.m.map((row) => row.map((x) => literalOf(x))) };
  if (v === null) return { k: "num", v: 0 };
  if (isErr(v)) return { k: "err", v: v.e };
  if (typeof v === "number") return { k: "num", v };
  if (typeof v === "boolean") return { k: "bool", v };
  return { k: "str", v: String(v) };
}

function replaceNode(root: Node, target: Node, by: Node): Node {
  if (root === target) return by;
  switch (root.k) {
    case "call":
      return { ...root, args: root.args.map((a) => replaceNode(a, target, by)) };
    case "unary":
    case "pct":
      return { ...root, x: replaceNode(root.x, target, by) };
    case "bin":
      return { ...root, a: replaceNode(root.a, target, by), b: replaceNode(root.b, target, by) };
    case "array":
      return { ...root, rows: root.rows.map((row) => row.map((x) => replaceNode(x, target, by))) };
    default:
      return root;
  }
}

/** 한 단계 계산: 다음 조각을 값으로 바꾼 새 나무 (끝났으면 null) */
export function evalStep(root: Node, calc: Calc, s: number, r: number, c: number): Node | null {
  const target = nextStep(root);
  if (!target) return null;
  let v: Val;
  try {
    v = evaluateNode(target, calc, s, r, c);
  } catch {
    v = { e: "#NAME?" };
  }
  // 칸 하나 참조가 범위로 남으면 첫 값
  if (target.k === "ref" && isMatrix(v)) v = v.m[0]?.[0] ?? null;
  return replaceNode(root, target, literalOf(v));
}
