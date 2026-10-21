/**
 * 수식 계산. 셀 값은 호스트(통합 문서)가 넘겨 주고(수식 셀은 호스트가 다시 계산), 여기서는 식 나무를 계산한다.
 * 모르는 함수는 Unsupported를 던진다 — 호스트는 파일에 저장된 값을 그대로 쓴다.
 */
import { dateToSerial, formatNumber, serialToParts } from "../numfmt";
import { Node, parse, RefTok } from "./parse";
import { parseSpec, resolveSpec, TableArea } from "./structured";
import { EtsModel, etsConfint, etsForecast, etsStat, fitEts, regularize } from "./ets";

export interface Err {
  e: string;
}
export type Scalar = number | string | boolean | Err | null;
export interface Matrix {
  m: Scalar[][];
}
export type Val = Scalar | Matrix;

export class Unsupported extends Error {}

export const ERR = {
  div0: { e: "#DIV/0!" },
  na: { e: "#N/A" },
  name: { e: "#NAME?" },
  num: { e: "#NUM!" },
  ref: { e: "#REF!" },
  value: { e: "#VALUE!" },
  null: { e: "#NULL!" },
} as const;

export interface EvalHost {
  /** 시트 이름 → 번호 (없으면 -1) */
  sheetIndex(name: string): number;
  /** 셀 값 (수식이면 계산한 값) */
  cell(sheet: number, row: number, col: number): Scalar;
  /** 시트에서 쓰는 크기 (열 · 행 전체 범위를 자를 때) */
  extent(sheet: number): { rows: number; cols: number };
  /** 정의된 이름 → 식 */
  name(name: string, sheet: number): Node | null;
  date1904: boolean;
  /** 지금 (날짜 일련번호) */
  now(): number;
  /** 표 (이름으로, 이름이 없으면 그 칸이 든 표) */
  table?(name: string | undefined, sheet: number, row: number, col: number): TableArea | null;
  /** SUBTOTAL · AGGREGATE 가 건너뛸 칸인지: 부분합 수식 · 숨긴 행 · 필터로 거른 행 */
  cellInfo?(sheet: number, row: number, col: number): { subtotal: boolean; hidden: boolean; filtered: boolean };
}

export const isErr = (v: unknown): v is Err => typeof v === "object" && v !== null && "e" in v;
export const isMatrix = (v: unknown): v is Matrix => typeof v === "object" && v !== null && "m" in v;

/** 참조가 가리키는 [시트, 행1, 열1, 행2, 열2] */
export interface Area {
  sheet: number;
  r1: number;
  c1: number;
  r2: number;
  c2: number;
}

class Ctx {
  /** LET으로 정한 이름들 */
  locals: Map<string, Val> | null = null;
  /** SUBTOTAL · AGGREGATE 계산 중: 건너뛸 칸 (부분합 수식 · 필터로 거른 행 · 숨긴 행 · 오류) */
  skip: { subtotal: boolean; hidden: boolean; errors?: boolean } | null = null;

  constructor(
    public host: EvalHost,
    public sheet: number,
    /** 이 수식이 놓인 칸 (ROW() · COLUMN()) */
    public row: number,
    public col: number,
  ) {}

  sheetOf(ref: RefTok): number {
    if (ref.sheet === undefined) return this.sheet;
    return this.host.sheetIndex(ref.sheet);
  }

  area(n: Node): Area | Err {
    if (n.k === "ref") {
      const sheet = this.sheetOf(n.ref);
      if (sheet < 0) return ERR.ref;
      return { sheet, r1: n.ref.row!, c1: n.ref.col!, r2: n.ref.row!, c2: n.ref.col! };
    }
    if (n.k === "range") {
      const sheet = this.sheetOf(n.a);
      if (sheet < 0) return ERR.ref;
      const ext = this.host.extent(sheet);
      const r1 = n.a.row ?? 0;
      const r2 = n.b.row ?? Math.max(0, ext.rows - 1);
      const c1 = n.a.col ?? 0;
      const c2 = n.b.col ?? Math.max(0, ext.cols - 1);
      return { sheet, r1: Math.min(r1, r2), c1: Math.min(c1, c2), r2: Math.max(r1, r2), c2: Math.max(c1, c2) };
    }
    if (n.k === "name") {
      const def = this.host.name(n.v, this.sheet);
      if (def) return this.area(def);
    }
    if (n.k === "struct") {
      const t = this.host.table?.(n.table, this.sheet, this.row, this.col);
      const spec = parseSpec(n.spec);
      const rg = t && spec ? resolveSpec(t, spec, this.row) : null;
      if (!t || !rg) return ERR.ref;
      return { sheet: t.sheet, ...rg };
    }
    if (n.k === "call" && (n.name === "INDEX" || n.name === "OFFSET")) {
      const v = this.refCall(n);
      if (v) return v;
    }
    if (n.k === "call" && n.name === "INDIRECT") {
      try {
        return this.area(parse(toText(this.scalar(n.args[0])).trim()));
      } catch {
        return ERR.ref;
      }
    }
    return ERR.value;
  }

  /** 범위를 값 행렬로 (쓰는 크기 밖은 잘라 낸다) */
  matrix(a: Area): Matrix {
    const ext = this.host.extent(a.sheet);
    const r2 = Math.min(a.r2, Math.max(a.r1, ext.rows - 1));
    const c2 = Math.min(a.c2, Math.max(a.c1, ext.cols - 1));
    const m: Scalar[][] = [];
    for (let r = a.r1; r <= r2; r++) {
      const row: Scalar[] = [];
      for (let c = a.c1; c <= c2; c++) {
        if (this.skip && this.host.cellInfo) {
          const info = this.host.cellInfo(a.sheet, r, c);
          if ((this.skip.subtotal && info.subtotal) || info.filtered || (this.skip.hidden && info.hidden)) {
            row.push(null);
            continue;
          }
        }
        const v = this.host.cell(a.sheet, r, c);
        row.push(this.skip?.errors && isErr(v) ? null : v);
      }
      m.push(row);
    }
    return { m };
  }

  /** 참조를 돌려주는 함수 (INDEX · OFFSET) */
  refCall(n: Extract<Node, { k: "call" }>): Area | null {
    if (n.name === "INDEX") {
      const a = this.area(n.args[0]);
      if (isErr(a)) return null;
      const r = n.args[1] ? toNum(this.scalar(n.args[1])) : 0;
      const c = n.args[2] ? toNum(this.scalar(n.args[2])) : 0;
      if (isErr(r) || isErr(c)) return null;
      const single = a.r1 === a.r2;
      const rr = single && !n.args[2] ? 0 : r;
      const cc = single && !n.args[2] ? r : c;
      const row = rr ? a.r1 + rr - 1 : a.r1;
      const col = cc ? a.c1 + cc - 1 : a.c1;
      return { sheet: a.sheet, r1: rr ? row : a.r1, r2: rr ? row : a.r2, c1: cc ? col : a.c1, c2: cc ? col : a.c2 };
    }
    if (n.name === "OFFSET") {
      const a = this.area(n.args[0]);
      if (isErr(a)) return null;
      const num = (k: number, d: number) => {
        const x = n.args[k] && n.args[k].k !== "missing" ? toNum(this.scalar(n.args[k])) : d;
        return isErr(x) ? d : Math.trunc(x);
      };
      const r1 = a.r1 + num(1, 0);
      const c1 = a.c1 + num(2, 0);
      const h = num(3, a.r2 - a.r1 + 1);
      const w = num(4, a.c2 - a.c1 + 1);
      if (r1 < 0 || c1 < 0 || h < 1 || w < 1) return null;
      return { sheet: a.sheet, r1, c1, r2: r1 + h - 1, c2: c1 + w - 1 };
    }
    return null;
  }

  eval(n: Node): Val {
    switch (n.k) {
      case "num":
        return n.v;
      case "str":
        return n.v;
      case "bool":
        return n.v;
      case "err":
        return { e: n.v };
      case "missing":
        return null;
      case "ref": {
        const sheet = this.sheetOf(n.ref);
        if (sheet < 0) return ERR.ref;
        return this.host.cell(sheet, n.ref.row!, n.ref.col!);
      }
      case "range":
      case "struct": {
        const a = this.area(n);
        if (isErr(a)) return a;
        if (a.r1 === a.r2 && a.c1 === a.c2) return this.host.cell(a.sheet, a.r1, a.c1);
        return this.matrix(a);
      }
      case "name": {
        const local = this.locals?.get(n.v.toLowerCase());
        if (local !== undefined) return local;
        const def = this.host.name(n.v, this.sheet);
        if (!def) return ERR.name;
        return this.eval(def);
      }
      case "array":
        return { m: n.rows.map((r) => r.map((x) => asScalar(this.eval(x)))) };
      case "unary": {
        const x = toNum(this.scalar(n.x));
        return isErr(x) ? x : -x;
      }
      case "pct": {
        const x = toNum(this.scalar(n.x));
        return isErr(x) ? x : x / 100;
      }
      case "bin":
        return this.binary(n.op, this.eval(n.a), this.eval(n.b));
      case "call":
        return this.call(n);
    }
  }

  /** 값 하나 (범위면 이 셀과 같은 행/열의 값 — 암시적 교차, 아니면 첫 값) */
  scalar(n: Node): Scalar {
    const v = this.eval(n);
    if (!isMatrix(v)) return v;
    return implicit(v, n, this);
  }

  binary(op: string, a: Val, b: Val): Val {
    if (isMatrix(a) || isMatrix(b)) {
      // 배열 연산: 같은 모양끼리 칸마다
      const ma = isMatrix(a) ? a.m : [[a]];
      const mb = isMatrix(b) ? b.m : [[b]];
      const rows = Math.max(ma.length, mb.length);
      const cols = Math.max(ma[0]?.length ?? 0, mb[0]?.length ?? 0);
      const pickV = (m: Scalar[][], r: number, c: number): Scalar => m[m.length === 1 ? 0 : r]?.[m[0].length === 1 ? 0 : c] ?? ERR.na;
      const out: Scalar[][] = [];
      for (let r = 0; r < rows; r++) {
        const row: Scalar[] = [];
        for (let c = 0; c < cols; c++) row.push(asScalar(this.binary(op, pickV(ma, r, c), pickV(mb, r, c))));
        out.push(row);
      }
      return { m: out };
    }
    if (isErr(a)) return a;
    if (isErr(b)) return b;
    if (op === "&") return toText(a) + toText(b);
    if (["=", "<>", "<", ">", "<=", ">="].includes(op)) {
      const c = compare(a, b);
      switch (op) {
        case "=":
          return c === 0;
        case "<>":
          return c !== 0;
        case "<":
          return c < 0;
        case ">":
          return c > 0;
        case "<=":
          return c <= 0;
        default:
          return c >= 0;
      }
    }
    const x = toNum(a);
    const y = toNum(b);
    if (isErr(x)) return x;
    if (isErr(y)) return y;
    switch (op) {
      case "+":
        return x + y;
      case "-":
        return x - y;
      case "*":
        return x * y;
      case "/":
        return y === 0 ? ERR.div0 : x / y;
      case "^": {
        const r = Math.pow(x, y);
        return Number.isFinite(r) ? r : ERR.num;
      }
    }
    return ERR.value;
  }

  call(n: Extract<Node, { k: "call" }>): Val {
    const f = FUNCTIONS[n.name];
    if (!f || KNOWN_UNSUPPORTED.has(n.name)) throw new Unsupported(n.name);
    return f(n.args, this);
  }

  /** 인수들을 펼친 값 목록 (범위는 칸마다) */
  values(args: Node[]): { v: Scalar; fromRef: boolean }[] {
    const out: { v: Scalar; fromRef: boolean }[] = [];
    for (const a of args) {
      if (a.k === "missing") continue;
      const v = this.eval(a);
      const fromRef = a.k === "ref" || a.k === "range" || a.k === "name" || a.k === "struct" || (a.k === "call" && (a.name === "INDEX" || a.name === "OFFSET"));
      if (isMatrix(v)) for (const row of v.m) for (const x of row) out.push({ v: x, fromRef: true });
      else out.push({ v, fromRef });
    }
    return out;
  }

  /** 숫자 인수들 (SUM 규칙: 범위 안 글 · 논리는 건너뛰고, 직접 쓴 값은 숫자로 바꾼다) */
  numbers(args: Node[]): number[] | Err {
    const out: number[] = [];
    for (const { v, fromRef } of this.values(args)) {
      if (isErr(v)) return v;
      if (typeof v === "number") out.push(v);
      else if (!fromRef && v !== null) {
        const x = toNum(v);
        if (isErr(x)) return x;
        out.push(x);
      }
    }
    return out;
  }

  /** 범위 값 행렬 (범위가 아니면 1×1) */
  grid(n: Node): Scalar[][] | Err {
    const v = this.eval(n);
    if (isMatrix(v)) return v.m;
    if (isErr(v)) return v;
    return [[v]];
  }
}

function implicit(v: Matrix, n: Node, ctx: Ctx): Scalar {
  if (v.m.length === 1 && v.m[0].length === 1) return v.m[0][0];
  if (n.k === "range" || n.k === "struct") {
    const a = ctx.area(n);
    if (!isErr(a)) {
      if (a.c1 === a.c2 && ctx.row >= a.r1 && ctx.row <= a.r2 && a.sheet === ctx.sheet) return v.m[ctx.row - a.r1]?.[0] ?? ERR.value;
      if (a.r1 === a.r2 && ctx.col >= a.c1 && ctx.col <= a.c2 && a.sheet === ctx.sheet) return v.m[0]?.[ctx.col - a.c1] ?? ERR.value;
    }
    return ERR.value;
  }
  return v.m[0]?.[0] ?? ERR.value;
}

function asScalar(v: Val): Scalar {
  return isMatrix(v) ? (v.m[0]?.[0] ?? null) : v;
}

// ───────── 값 바꾸기 ─────────

export function toNum(v: Scalar): number | Err {
  if (v === null) return 0;
  if (typeof v === "number") return v;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (isErr(v)) return v;
  const s = v.trim();
  if (s === "") return ERR.value;
  const pct = s.endsWith("%");
  const n = Number((pct ? s.slice(0, -1) : s).replace(/,/g, ""));
  if (Number.isFinite(n)) return pct ? n / 100 : n;
  // 날짜 글
  const d = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(s);
  if (d) return dateToSerial(Number(d[1]), Number(d[2]), Number(d[3]));
  return ERR.value;
}

export function toText(v: Scalar): string {
  if (v === null) return "";
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  if (typeof v === "number") return formatNumber(v, "General").text;
  if (isErr(v)) return v.e;
  return v;
}

function toBool(v: Scalar): boolean | Err {
  if (v === null) return false;
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return v !== 0;
  if (isErr(v)) return v;
  const s = v.toUpperCase();
  if (s === "TRUE") return true;
  if (s === "FALSE") return false;
  return ERR.value;
}

/** Excel 비교: 숫자 < 글 < 논리, 글은 대소문자 없이 */
function compare(a: Scalar, b: Scalar): number {
  const rank = (v: Scalar) => (typeof v === "number" ? 0 : typeof v === "string" ? 1 : typeof v === "boolean" ? 2 : 0);
  if (a === null) a = typeof b === "string" ? "" : typeof b === "boolean" ? false : 0;
  if (b === null) b = typeof a === "string" ? "" : typeof a === "boolean" ? false : 0;
  if (rank(a) !== rank(b)) return rank(a) - rank(b);
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (typeof a === "boolean" && typeof b === "boolean") return Number(a) - Number(b);
  const x = String(a).toLowerCase();
  const y = String(b).toLowerCase();
  return x < y ? -1 : x > y ? 1 : 0;
}

/** SUMIF · COUNTIF 조건 */
function criteria(c: Scalar): (v: Scalar) => boolean {
  if (typeof c === "number" || typeof c === "boolean") return (v) => compare(v, c) === 0 && v !== null && typeof v === typeof c;
  if (c === null) return (v) => v === null || v === "";
  if (isErr(c)) return (v) => isErr(v) && v.e === c.e;
  const m = /^(<=|>=|<>|<|>|=)?(.*)$/s.exec(c)!;
  const op = m[1] ?? "=";
  const rhsText = m[2];
  const rhsNum = rhsText.trim() !== "" ? Number(rhsText) : NaN;
  const wildcard = /[*?~]/.test(rhsText);
  const re = wildcard ? new RegExp("^" + rhsText.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/~\*/g, "\u0001").replace(/~\?/g, "\u0002").replace(/\*/g, ".*").replace(/\?/g, ".").replace(/\u0001/g, "\\*").replace(/\u0002/g, "\\?") + "$", "is") : null;
  return (v) => {
    if (Number.isFinite(rhsNum) && rhsText.trim() !== "") {
      if (typeof v !== "number") {
        if (op === "<>") return true;
        if (typeof v === "string" && Number.isFinite(Number(v)) && v.trim() !== "" && op === "=") return Number(v) === rhsNum;
        return false;
      }
      const d = v - rhsNum;
      return op === "=" ? d === 0 : op === "<>" ? d !== 0 : op === "<" ? d < 0 : op === ">" ? d > 0 : op === "<=" ? d <= 0 : d >= 0;
    }
    if (op === "=" || op === "<>") {
      let eq: boolean;
      if (rhsText === "") eq = v === null || v === "";
      else if (re) eq = typeof v === "string" && re.test(v);
      else eq = typeof v === "string" ? v.toLowerCase() === rhsText.toLowerCase() : typeof v === "boolean" ? String(v).toUpperCase() === rhsText.toUpperCase() : false;
      return op === "=" ? eq : !eq;
    }
    if (typeof v !== "string") return false;
    const c2 = compare(v, rhsText);
    return op === "<" ? c2 < 0 : op === ">" ? c2 > 0 : op === "<=" ? c2 <= 0 : c2 >= 0;
  };
}

// ───────── 함수 ─────────

type Fn = (args: Node[], ctx: Ctx) => Val;

const num1 = (f: (x: number) => number | Err): Fn => (args, ctx) => {
  const x = toNum(ctx.scalar(args[0]));
  if (isErr(x)) return x;
  const r = f(x);
  return typeof r === "number" && !Number.isFinite(r) ? ERR.num : r;
};

const optNum = (ctx: Ctx, n: Node | undefined, d: number): number | Err => (n && n.k !== "missing" ? toNum(ctx.scalar(n)) : d);

function roundTo(x: number, digits: number, mode: "round" | "up" | "down"): number {
  const f = 10 ** digits;
  const v = x * f;
  // 부동소수 꼬리 때문에 2.675 같은 값이 내려가지 않게
  const fixed = Number(v.toPrecision(15));
  const r = mode === "round" ? Math.sign(fixed) * Math.round(Math.abs(fixed)) : mode === "up" ? Math.sign(fixed) * Math.ceil(Math.abs(fixed)) : Math.trunc(fixed);
  return r / f;
}

function aggregate(nums: number[], kind: string): number | Err {
  const n = nums.length;
  const sum = nums.reduce((a, b) => a + b, 0);
  switch (kind) {
    case "SUM":
      return sum;
    case "AVERAGE":
      return n ? sum / n : ERR.div0;
    case "MIN":
      return n ? Math.min(...nums) : 0;
    case "MAX":
      return n ? Math.max(...nums) : 0;
    case "COUNT":
      return n;
    case "PRODUCT":
      return n ? nums.reduce((a, b) => a * b, 1) : 0;
    case "STDEV":
    case "VAR": {
      if (n < 2) return ERR.div0;
      const mean = sum / n;
      const v = nums.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1);
      return kind === "VAR" ? v : Math.sqrt(v);
    }
    case "STDEVP":
    case "VARP": {
      if (n < 1) return ERR.div0;
      const mean = sum / n;
      const v = nums.reduce((a, b) => a + (b - mean) ** 2, 0) / n;
      return kind === "VARP" ? v : Math.sqrt(v);
    }
    case "MEDIAN": {
      if (!n) return ERR.num;
      const s = [...nums].sort((a, b) => a - b);
      return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
    }
  }
  return ERR.value;
}

const agg = (kind: string): Fn => (args, ctx) => {
  const nums = ctx.numbers(args);
  return isErr(nums) ? nums : aggregate(nums, kind);
};

/** 조건 범위 · 조건 쌍을 모두 만족하는 칸 위치 */
function matchMask(ctx: Ctx, pairs: Node[]): boolean[][] | Err {
  let mask: boolean[][] | null = null;
  for (let k = 0; k + 1 < pairs.length; k += 2) {
    const g = ctx.grid(pairs[k]);
    if (isErr(g)) return g;
    const test = criteria(ctx.scalar(pairs[k + 1]));
    const m = g.map((row) => row.map((v) => test(v)));
    if (!mask) mask = m;
    else {
      if (m.length !== mask.length || (m[0]?.length ?? 0) !== (mask[0]?.length ?? 0)) return ERR.value;
      mask = mask.map((row, r) => row.map((x, c) => x && m[r][c]));
    }
  }
  return mask ?? [];
}

function pickMasked(ctx: Ctx, target: Node, mask: boolean[][]): Scalar[] | Err {
  const a = ctx.area(target);
  if (isErr(a)) return a;
  // 합할 범위는 조건 범위와 같은 크기로 늘려 본다 (Excel 동작)
  const g = ctx.matrix({ ...a, r2: a.r1 + mask.length - 1, c2: a.c1 + (mask[0]?.length ?? 1) - 1 }).m;
  const out: Scalar[] = [];
  mask.forEach((row, r) => row.forEach((on, c) => on && out.push(g[r]?.[c] ?? null)));
  return out;
}

function lookupIndex(values: Scalar[], key: Scalar, mode: number): number {
  if (mode === 0) {
    const test = typeof key === "string" && /[*?]/.test(key) ? criteria(key) : (v: Scalar) => compare(v, key) === 0 && v !== null;
    return values.findIndex((v) => test(v));
  }
  if (mode === 1) {
    // 오름차순 근사: key 이하 중 마지막
    let found = -1;
    for (let i = 0; i < values.length; i++) {
      const v = values[i];
      if (v === null || typeof v !== typeof key) continue;
      if (compare(v, key) <= 0) found = i;
      else break;
    }
    return found;
  }
  let found = -1;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v === null || typeof v !== typeof key) continue;
    if (compare(v, key) >= 0) found = i;
    else break;
  }
  return found;
}

function dateParts(ctx: Ctx, n: Node): number[] | Err {
  const v = toNum(ctx.scalar(n));
  if (isErr(v)) return v;
  if (v < 0) return ERR.num;
  return serialToParts(v, ctx.host.date1904);
}

const KNOWN_UNSUPPORTED = new Set(["GETPIVOTDATA", "CELL", "INFO", "HYPERLINK_DUMMY"]);

/** AGGREGATE 계산 (옵션에 따라 ctx.skip 을 정한 뒤) */
function aggregateCall(args: Node[], ctx: Ctx, code: number): Val {
  const refs = code <= 13 ? args.slice(2) : args.slice(2, 3);
  const nums: number[] = [];
  for (const { v } of ctx.values(refs)) {
    if (isErr(v)) return v;
    if (typeof v === "number") nums.push(v);
  }
  const kinds: Record<number, string> = { 1: "AVERAGE", 2: "COUNT", 3: "COUNTA", 4: "MAX", 5: "MIN", 6: "PRODUCT", 7: "STDEV", 8: "STDEVP", 9: "SUM", 10: "VAR", 11: "VARP", 12: "MEDIAN", 13: "MODE" };
  const k = code;
  if (k === 2) return nums.length;
  if (k === 3) return ctx.values(refs).filter(({ v }) => v !== null && v !== "" && !isErr(v)).length;
  if (k === 13) {
    const counts = new Map<number, number>();
    let best: number | null = null;
    let bestN = 1;
    for (const x of nums) {
      const c = (counts.get(x) ?? 0) + 1;
      counts.set(x, c);
      if (c > bestN) {
        best = x;
        bestN = c;
      }
    }
    return best ?? ERR.na;
  }
  if (kinds[k]) return aggregate(nums, kinds[k]);
  const kk = args[3] ? argNum(ctx, args[3]) : ERR.value;
  if (isErr(kk)) return kk;
  if (k === 14) return [...nums].sort((a, b) => b - a)[Math.ceil(kk) - 1] ?? ERR.num;
  if (k === 15) return [...nums].sort((a, b) => a - b)[Math.ceil(kk) - 1] ?? ERR.num;
  if (k === 16) return percentileInc(nums, kk);
  if (k === 17) return percentileInc(nums, kk / 4);
  if (k === 18) return percentileExc(nums, kk);
  if (k === 19) return percentileExc(nums, kk / 4);
  return ERR.value;
}

export const FUNCTIONS: Record<string, Fn> = {
  SUM: agg("SUM"),
  AVERAGE: agg("AVERAGE"),
  MIN: agg("MIN"),
  MAX: agg("MAX"),
  COUNT: (args, ctx) => ctx.values(args).filter(({ v, fromRef }) => typeof v === "number" || (!fromRef && v !== null && !isErr(toNum(v)))).length,
  COUNTA: (args, ctx) => ctx.values(args).filter(({ v }) => v !== null && v !== "").length,
  COUNTBLANK: (args, ctx) => ctx.values(args).filter(({ v }) => v === null || v === "").length,
  PRODUCT: agg("PRODUCT"),
  MEDIAN: agg("MEDIAN"),
  STDEV: agg("STDEV"),
  "STDEV.S": agg("STDEV"),
  STDEVP: agg("STDEVP"),
  "STDEV.P": agg("STDEVP"),
  VAR: agg("VAR"),
  "VAR.S": agg("VAR"),
  VARP: agg("VARP"),
  "VAR.P": agg("VARP"),
  AVERAGEA: (args, ctx) => {
    const vs = ctx.values(args).filter(({ v }) => v !== null);
    const nums = vs.map(({ v }) => (typeof v === "number" ? v : typeof v === "boolean" ? Number(v) : 0));
    return nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : ERR.div0;
  },
  SUMPRODUCT: (args, ctx) => {
    const grids = args.map((a) => ctx.grid(a));
    const bad = grids.find(isErr);
    if (bad) return bad as Err;
    const gs = grids as Scalar[][][];
    const rows = gs[0].length;
    const cols = gs[0][0]?.length ?? 0;
    if (gs.some((g) => g.length !== rows || (g[0]?.length ?? 0) !== cols)) return ERR.value;
    let total = 0;
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < cols; c++) {
        let p = 1;
        for (const g of gs) {
          const v = g[r][c];
          if (isErr(v)) return v;
          // 숫자가 아닌 칸은 0으로
          p *= typeof v === "number" ? v : 0;
        }
        total += p;
      }
    return total;
  },
  SUBTOTAL: (args, ctx) => {
    const code = toNum(ctx.scalar(args[0]));
    if (isErr(code)) return code;
    const kinds: Record<number, string> = { 1: "AVERAGE", 2: "COUNT", 3: "COUNTA", 4: "MAX", 5: "MIN", 6: "PRODUCT", 7: "STDEV", 8: "STDEVP", 9: "SUM", 10: "VAR", 11: "VARP" };
    const kind = kinds[code % 100];
    if (!kind || code < 1 || (code > 11 && code < 101) || code > 111) return ERR.value;
    // 다른 부분합 · 필터로 거른 행은 늘 빼고, 101~111 은 숨긴 행도 뺀다
    const before = ctx.skip;
    ctx.skip = { subtotal: true, hidden: code > 100 };
    try {
      if (kind === "COUNTA") return FUNCTIONS.COUNTA(args.slice(1), ctx);
      if (kind === "COUNT") return FUNCTIONS.COUNT(args.slice(1), ctx);
      return agg(kind)(args.slice(1), ctx);
    } finally {
      ctx.skip = before;
    }
  },
  SUMIF: (args, ctx) => {
    const mask = matchMask(ctx, [args[0], args[1]]);
    if (isErr(mask)) return mask;
    const vals = pickMasked(ctx, args[2] && args[2].k !== "missing" ? args[2] : args[0], mask);
    if (isErr(vals)) return vals;
    return vals.reduce<number>((a, v) => a + (typeof v === "number" ? v : 0), 0);
  },
  SUMIFS: (args, ctx) => {
    const mask = matchMask(ctx, args.slice(1));
    if (isErr(mask)) return mask;
    const vals = pickMasked(ctx, args[0], mask);
    if (isErr(vals)) return vals;
    return vals.reduce<number>((a, v) => a + (typeof v === "number" ? v : 0), 0);
  },
  COUNTIF: (args, ctx) => {
    const mask = matchMask(ctx, [args[0], args[1]]);
    return isErr(mask) ? mask : mask.flat().filter(Boolean).length;
  },
  COUNTIFS: (args, ctx) => {
    const mask = matchMask(ctx, args);
    return isErr(mask) ? mask : mask.flat().filter(Boolean).length;
  },
  AVERAGEIF: (args, ctx) => {
    const mask = matchMask(ctx, [args[0], args[1]]);
    if (isErr(mask)) return mask;
    const vals = pickMasked(ctx, args[2] && args[2].k !== "missing" ? args[2] : args[0], mask);
    if (isErr(vals)) return vals;
    const nums = vals.filter((v): v is number => typeof v === "number");
    return nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : ERR.div0;
  },
  AVERAGEIFS: (args, ctx) => {
    const mask = matchMask(ctx, args.slice(1));
    if (isErr(mask)) return mask;
    const vals = pickMasked(ctx, args[0], mask);
    if (isErr(vals)) return vals;
    const nums = vals.filter((v): v is number => typeof v === "number");
    return nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : ERR.div0;
  },
  MAXIFS: (args, ctx) => {
    const mask = matchMask(ctx, args.slice(1));
    if (isErr(mask)) return mask;
    const vals = pickMasked(ctx, args[0], mask);
    if (isErr(vals)) return vals;
    const nums = vals.filter((v): v is number => typeof v === "number");
    return nums.length ? Math.max(...nums) : 0;
  },
  MINIFS: (args, ctx) => {
    const mask = matchMask(ctx, args.slice(1));
    if (isErr(mask)) return mask;
    const vals = pickMasked(ctx, args[0], mask);
    if (isErr(vals)) return vals;
    const nums = vals.filter((v): v is number => typeof v === "number");
    return nums.length ? Math.min(...nums) : 0;
  },
  LARGE: (args, ctx) => {
    const nums = ctx.numbers([args[0]]);
    const k = toNum(ctx.scalar(args[1]));
    if (isErr(nums)) return nums;
    if (isErr(k)) return k;
    const s = [...nums].sort((a, b) => b - a);
    return k >= 1 && k <= s.length ? s[Math.ceil(k) - 1] : ERR.num;
  },
  SMALL: (args, ctx) => {
    const nums = ctx.numbers([args[0]]);
    const k = toNum(ctx.scalar(args[1]));
    if (isErr(nums)) return nums;
    if (isErr(k)) return k;
    const s = [...nums].sort((a, b) => a - b);
    return k >= 1 && k <= s.length ? s[Math.ceil(k) - 1] : ERR.num;
  },
  RANK: (args, ctx) => FUNCTIONS["RANK.EQ"](args, ctx),
  "RANK.EQ": (args, ctx) => {
    const x = toNum(ctx.scalar(args[0]));
    const nums = ctx.numbers([args[1]]);
    const order = optNum(ctx, args[2], 0);
    if (isErr(x)) return x;
    if (isErr(nums)) return nums;
    if (isErr(order)) return order;
    if (!nums.includes(x)) return ERR.na;
    return 1 + nums.filter((v) => (order ? v < x : v > x)).length;
  },
  ABS: num1(Math.abs),
  INT: num1(Math.floor),
  SIGN: num1(Math.sign),
  SQRT: num1((x) => (x < 0 ? ERR.num : Math.sqrt(x))),
  EXP: num1(Math.exp),
  LN: num1((x) => (x <= 0 ? ERR.num : Math.log(x))),
  LOG10: num1((x) => (x <= 0 ? ERR.num : Math.log10(x))),
  LOG: (args, ctx) => {
    const x = toNum(ctx.scalar(args[0]));
    const b = optNum(ctx, args[1], 10);
    if (isErr(x)) return x;
    if (isErr(b)) return b;
    return x <= 0 || b <= 0 || b === 1 ? ERR.num : Math.log(x) / Math.log(b);
  },
  PI: () => Math.PI,
  FACT: num1((x) => {
    if (x < 0) return ERR.num;
    let r = 1;
    for (let i = 2; i <= Math.floor(x); i++) r *= i;
    return r;
  }),
  EVEN: num1((x) => {
    const r = Math.ceil(Math.abs(x) / 2) * 2;
    return x < 0 ? -r : r;
  }),
  ODD: num1((x) => {
    let r = Math.ceil(Math.abs(x));
    if (r % 2 === 0) r += 1;
    return x < 0 ? -r : r;
  }),
  POWER: (args, ctx) => ctx.binary("^", ctx.scalar(args[0]), ctx.scalar(args[1])),
  MOD: (args, ctx) => {
    const x = toNum(ctx.scalar(args[0]));
    const d = toNum(ctx.scalar(args[1]));
    if (isErr(x)) return x;
    if (isErr(d)) return d;
    if (d === 0) return ERR.div0;
    return x - d * Math.floor(x / d);
  },
  ROUND: (args, ctx) => {
    const x = toNum(ctx.scalar(args[0]));
    const d = optNum(ctx, args[1], 0);
    if (isErr(x)) return x;
    if (isErr(d)) return d;
    return roundTo(x, Math.trunc(d), "round");
  },
  ROUNDUP: (args, ctx) => {
    const x = toNum(ctx.scalar(args[0]));
    const d = optNum(ctx, args[1], 0);
    if (isErr(x)) return x;
    if (isErr(d)) return d;
    return roundTo(x, Math.trunc(d), "up");
  },
  ROUNDDOWN: (args, ctx) => {
    const x = toNum(ctx.scalar(args[0]));
    const d = optNum(ctx, args[1], 0);
    if (isErr(x)) return x;
    if (isErr(d)) return d;
    return roundTo(x, Math.trunc(d), "down");
  },
  TRUNC: (args, ctx) => FUNCTIONS.ROUNDDOWN(args, ctx),
  CEILING: (args, ctx) => {
    const x = toNum(ctx.scalar(args[0]));
    const s = optNum(ctx, args[1], 1);
    if (isErr(x)) return x;
    if (isErr(s)) return s;
    return s === 0 ? 0 : Math.ceil(x / s) * s;
  },
  FLOOR: (args, ctx) => {
    const x = toNum(ctx.scalar(args[0]));
    const s = optNum(ctx, args[1], 1);
    if (isErr(x)) return x;
    if (isErr(s)) return s;
    return s === 0 ? ERR.div0 : Math.floor(x / s) * s;
  },
  "CEILING.MATH": (args, ctx) => FUNCTIONS.CEILING(args, ctx),
  "FLOOR.MATH": (args, ctx) => FUNCTIONS.FLOOR(args, ctx),
  RAND: () => Math.random(),
  RANDBETWEEN: (args, ctx) => {
    const a = toNum(ctx.scalar(args[0]));
    const b = toNum(ctx.scalar(args[1]));
    if (isErr(a)) return a;
    if (isErr(b)) return b;
    return Math.floor(Math.ceil(a) + Math.random() * (Math.floor(b) - Math.ceil(a) + 1));
  },
  // 논리
  IF: (args, ctx) => {
    const c = toBool(ctx.scalar(args[0]));
    if (isErr(c)) return c;
    const branch = c ? args[1] : args[2];
    if (!branch) return c ? true : false;
    if (branch.k === "missing") return 0;
    return ctx.eval(branch);
  },
  IFS: (args, ctx) => {
    for (let k = 0; k + 1 < args.length; k += 2) {
      const c = toBool(ctx.scalar(args[k]));
      if (isErr(c)) return c;
      if (c) return ctx.eval(args[k + 1]);
    }
    return ERR.na;
  },
  IFERROR: (args, ctx) => {
    const v = ctx.eval(args[0]);
    return isErr(isMatrix(v) ? asScalar(v) : v) ? ctx.eval(args[1]) : v;
  },
  IFNA: (args, ctx) => {
    const v = ctx.eval(args[0]);
    const s = isMatrix(v) ? asScalar(v) : v;
    return isErr(s) && s.e === "#N/A" ? ctx.eval(args[1]) : v;
  },
  AND: (args, ctx) => {
    const vs = ctx.values(args).filter(({ v, fromRef }) => !(fromRef && (v === null || typeof v === "string")));
    let r = true;
    for (const { v } of vs) {
      const b = toBool(v);
      if (isErr(b)) return b;
      r = r && b;
    }
    return vs.length ? r : ERR.value;
  },
  OR: (args, ctx) => {
    const vs = ctx.values(args).filter(({ v, fromRef }) => !(fromRef && (v === null || typeof v === "string")));
    let r = false;
    for (const { v } of vs) {
      const b = toBool(v);
      if (isErr(b)) return b;
      r = r || b;
    }
    return vs.length ? r : ERR.value;
  },
  XOR: (args, ctx) => {
    let r = false;
    for (const { v } of ctx.values(args)) {
      const b = toBool(v);
      if (isErr(b)) return b;
      if (b) r = !r;
    }
    return r;
  },
  NOT: (args, ctx) => {
    const b = toBool(ctx.scalar(args[0]));
    return isErr(b) ? b : !b;
  },
  TRUE: () => true,
  FALSE: () => false,
  CHOOSE: (args, ctx) => {
    const i = toNum(ctx.scalar(args[0]));
    if (isErr(i)) return i;
    const k = Math.trunc(i);
    return k >= 1 && k < args.length ? ctx.eval(args[k]) : ERR.value;
  },
  SWITCH: (args, ctx) => {
    const v = ctx.scalar(args[0]);
    let k = 1;
    for (; k + 1 < args.length; k += 2) if (compare(v, ctx.scalar(args[k])) === 0) return ctx.eval(args[k + 1]);
    return k < args.length ? ctx.eval(args[k]) : ERR.na;
  },
  // 글
  CONCATENATE: (args, ctx) => args.map((a) => toText(ctx.scalar(a))).join(""),
  CONCAT: (args, ctx) => {
    let out = "";
    for (const { v } of ctx.values(args)) {
      if (isErr(v)) return v;
      out += toText(v);
    }
    return out;
  },
  TEXTJOIN: (args, ctx) => {
    const sep = toText(ctx.scalar(args[0]));
    const skip = toBool(ctx.scalar(args[1]));
    if (isErr(skip)) return skip;
    const parts: string[] = [];
    for (const { v } of ctx.values(args.slice(2))) {
      if (isErr(v)) return v;
      const t = toText(v);
      if (skip && t === "") continue;
      parts.push(t);
    }
    return parts.join(sep);
  },
  LEFT: (args, ctx) => {
    const n = optNum(ctx, args[1], 1);
    const s = ctx.scalar(args[0]);
    if (isErr(s)) return s;
    if (isErr(n)) return n;
    return n < 0 ? ERR.value : [...toText(s)].slice(0, n).join("");
  },
  RIGHT: (args, ctx) => {
    const n = optNum(ctx, args[1], 1);
    const s = ctx.scalar(args[0]);
    if (isErr(s)) return s;
    if (isErr(n)) return n;
    const chars = [...toText(s)];
    return n < 0 ? ERR.value : n === 0 ? "" : chars.slice(-n).join("");
  },
  MID: (args, ctx) => {
    const s = ctx.scalar(args[0]);
    const start = toNum(ctx.scalar(args[1]));
    const n = toNum(ctx.scalar(args[2]));
    if (isErr(s)) return s;
    if (isErr(start)) return start;
    if (isErr(n)) return n;
    if (start < 1 || n < 0) return ERR.value;
    return [...toText(s)].slice(start - 1, start - 1 + n).join("");
  },
  LEN: (args, ctx) => {
    const s = ctx.scalar(args[0]);
    return isErr(s) ? s : [...toText(s)].length;
  },
  UPPER: (args, ctx) => {
    const s = ctx.scalar(args[0]);
    return isErr(s) ? s : toText(s).toUpperCase();
  },
  LOWER: (args, ctx) => {
    const s = ctx.scalar(args[0]);
    return isErr(s) ? s : toText(s).toLowerCase();
  },
  PROPER: (args, ctx) => {
    const s = ctx.scalar(args[0]);
    return isErr(s) ? s : toText(s).toLowerCase().replace(/(^|[^a-z])([a-z])/g, (_, a, b) => a + b.toUpperCase());
  },
  TRIM: (args, ctx) => {
    const s = ctx.scalar(args[0]);
    return isErr(s) ? s : toText(s).trim().replace(/ {2,}/g, " ");
  },
  REPT: (args, ctx) => {
    const s = ctx.scalar(args[0]);
    const n = toNum(ctx.scalar(args[1]));
    if (isErr(s)) return s;
    if (isErr(n)) return n;
    return n < 0 ? ERR.value : toText(s).repeat(Math.trunc(n));
  },
  SUBSTITUTE: (args, ctx) => {
    const s = ctx.scalar(args[0]);
    const from = toText(ctx.scalar(args[1]));
    const to = toText(ctx.scalar(args[2]));
    if (isErr(s)) return s;
    const text = toText(s);
    if (!from) return text;
    if (args[3]) {
      const k = toNum(ctx.scalar(args[3]));
      if (isErr(k)) return k;
      let idx = -1;
      for (let i = 0; i < k; i++) {
        idx = text.indexOf(from, idx + 1);
        if (idx < 0) return text;
      }
      return text.slice(0, idx) + to + text.slice(idx + from.length);
    }
    return text.split(from).join(to);
  },
  REPLACE: (args, ctx) => {
    const s = toText(ctx.scalar(args[0]));
    const start = toNum(ctx.scalar(args[1]));
    const n = toNum(ctx.scalar(args[2]));
    if (isErr(start)) return start;
    if (isErr(n)) return n;
    const chars = [...s];
    chars.splice(start - 1, n, toText(ctx.scalar(args[3])));
    return chars.join("");
  },
  FIND: (args, ctx) => {
    const what = toText(ctx.scalar(args[0]));
    const s = toText(ctx.scalar(args[1]));
    const start = optNum(ctx, args[2], 1);
    if (isErr(start)) return start;
    const i = s.indexOf(what, start - 1);
    return i < 0 ? ERR.value : i + 1;
  },
  SEARCH: (args, ctx) => {
    const what = toText(ctx.scalar(args[0]));
    const s = toText(ctx.scalar(args[1]));
    const start = optNum(ctx, args[2], 1);
    if (isErr(start)) return start;
    const re = new RegExp(what.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, "."), "i");
    const m = re.exec(s.slice(start - 1));
    return m ? m.index + start : ERR.value;
  },
  EXACT: (args, ctx) => toText(ctx.scalar(args[0])) === toText(ctx.scalar(args[1])),
  CODE: (args, ctx) => {
    const s = toText(ctx.scalar(args[0]));
    return s ? s.charCodeAt(0) : ERR.value;
  },
  T: (args, ctx) => {
    const v = ctx.scalar(args[0]);
    return typeof v === "string" ? v : "";
  },
  N: (args, ctx) => {
    const v = ctx.scalar(args[0]);
    return typeof v === "number" ? v : typeof v === "boolean" ? Number(v) : isErr(v) ? v : 0;
  },
  VALUE: (args, ctx) => toNum(ctx.scalar(args[0])),
  TEXT: (args, ctx) => {
    const v = ctx.scalar(args[0]);
    if (isErr(v)) return v;
    const fmt = toText(ctx.scalar(args[1]));
    const x = typeof v === "string" ? toNum(v) : toNum(v);
    if (isErr(x)) return toText(v);
    return formatNumber(x, fmt, ctx.host.date1904).text;
  },
  FIXED: (args, ctx) => {
    const x = toNum(ctx.scalar(args[0]));
    const d = optNum(ctx, args[1], 2);
    if (isErr(x)) return x;
    if (isErr(d)) return d;
    const noComma = args[2] ? toBool(ctx.scalar(args[2])) : false;
    return formatNumber(roundTo(x, d, "round"), (noComma === true ? "0" : "#,##0") + (d > 0 ? "." + "0".repeat(d) : "")).text;
  },
  // 찾기 · 참조
  VLOOKUP: (args, ctx) => lookupTable(args, ctx, false),
  HLOOKUP: (args, ctx) => lookupTable(args, ctx, true),
  LOOKUP: (args, ctx) => {
    const key = ctx.scalar(args[0]);
    const g = ctx.grid(args[1]);
    if (isErr(g)) return g;
    const tall = g.length >= (g[0]?.length ?? 0);
    const keys = tall ? g.map((r) => r[0]) : g[0];
    const i = lookupIndex(keys, key, 1);
    if (i < 0) return ERR.na;
    if (args[2]) {
      const res = ctx.grid(args[2]);
      if (isErr(res)) return res;
      const flat = res.length === 1 ? res[0] : res.map((r) => r[0]);
      return flat[i] ?? ERR.na;
    }
    return tall ? g[i][g[0].length - 1] : g[g.length - 1][i];
  },
  MATCH: (args, ctx) => {
    const key = ctx.scalar(args[0]);
    const g = ctx.grid(args[1]);
    const mode = optNum(ctx, args[2], 1);
    if (isErr(g)) return g;
    if (isErr(mode)) return mode;
    const flat = g.length === 1 ? g[0] : g.map((r) => r[0]);
    const i = lookupIndex(flat, key, mode === 0 ? 0 : mode > 0 ? 1 : -1);
    return i < 0 ? ERR.na : i + 1;
  },
  XLOOKUP: (args, ctx) => {
    const key = ctx.scalar(args[0]);
    const keys = ctx.grid(args[1]);
    const res = ctx.grid(args[2]);
    if (isErr(keys)) return keys;
    if (isErr(res)) return res;
    const vertical = keys.length > 1;
    const flat = vertical ? keys.map((r) => r[0]) : keys[0];
    const i = lookupIndex(flat, key, 0);
    if (i < 0) return args[3] && args[3].k !== "missing" ? ctx.eval(args[3]) : ERR.na;
    return vertical ? (res[i]?.length === 1 ? res[i][0] : { m: [res[i]] }) : res.length === 1 ? res[0][i] : { m: res.map((r) => [r[i]]) };
  },
  INDEX: (args, ctx) => {
    const a = ctx.refCall({ k: "call", name: "INDEX", args });
    if (a) {
      if (a.r1 === a.r2 && a.c1 === a.c2) return ctx.host.cell(a.sheet, a.r1, a.c1);
      return ctx.matrix(a);
    }
    // 배열 상수
    const g = ctx.grid(args[0]);
    if (isErr(g)) return g;
    const r = optNum(ctx, args[1], 0);
    const c = optNum(ctx, args[2], 0);
    if (isErr(r) || isErr(c)) return ERR.value;
    const row = g.length === 1 && !args[2] ? 1 : r;
    const col = g.length === 1 && !args[2] ? r : c;
    return g[(row || 1) - 1]?.[(col || 1) - 1] ?? ERR.ref;
  },
  OFFSET: (args, ctx) => {
    const a = ctx.refCall({ k: "call", name: "OFFSET", args });
    if (!a) return ERR.ref;
    return a.r1 === a.r2 && a.c1 === a.c2 ? ctx.host.cell(a.sheet, a.r1, a.c1) : ctx.matrix(a);
  },
  ROW: (args, ctx) => {
    if (!args[0]) return ctx.row + 1;
    const a = ctx.area(args[0]);
    return isErr(a) ? a : a.r1 + 1;
  },
  COLUMN: (args, ctx) => {
    if (!args[0]) return ctx.col + 1;
    const a = ctx.area(args[0]);
    return isErr(a) ? a : a.c1 + 1;
  },
  ROWS: (args, ctx) => {
    const g = ctx.grid(args[0]);
    if (isErr(g)) return g;
    const a = ctx.area(args[0]);
    return isErr(a) ? g.length : a.r2 - a.r1 + 1;
  },
  COLUMNS: (args, ctx) => {
    const g = ctx.grid(args[0]);
    if (isErr(g)) return g;
    const a = ctx.area(args[0]);
    return isErr(a) ? (g[0]?.length ?? 0) : a.c2 - a.c1 + 1;
  },
  // 날짜
  TODAY: (_args, ctx) => Math.floor(ctx.host.now()),
  NOW: (_args, ctx) => ctx.host.now(),
  DATE: (args, ctx) => {
    const y = toNum(ctx.scalar(args[0]));
    const m = toNum(ctx.scalar(args[1]));
    const d = toNum(ctx.scalar(args[2]));
    if (isErr(y)) return y;
    if (isErr(m)) return m;
    if (isErr(d)) return d;
    const year = y < 1900 ? y + 1900 : y;
    // 달 · 날이 넘치면 다음 달 · 해로 (Date.UTC가 알아서)
    const utc = new Date(Date.UTC(Math.trunc(year), Math.trunc(m) - 1, Math.trunc(d)));
    return dateToSerial(utc.getUTCFullYear(), utc.getUTCMonth() + 1, utc.getUTCDate(), ctx.host.date1904);
  },
  TIME: (args, ctx) => {
    const h = toNum(ctx.scalar(args[0]));
    const m = toNum(ctx.scalar(args[1]));
    const s = toNum(ctx.scalar(args[2]));
    if (isErr(h)) return h;
    if (isErr(m)) return m;
    if (isErr(s)) return s;
    const t = (h * 3600 + m * 60 + s) / 86400;
    return t - Math.floor(t);
  },
  YEAR: (args, ctx) => {
    const p = dateParts(ctx, args[0]);
    return isErr(p) ? p : p[0];
  },
  MONTH: (args, ctx) => {
    const p = dateParts(ctx, args[0]);
    return isErr(p) ? p : p[1];
  },
  DAY: (args, ctx) => {
    const p = dateParts(ctx, args[0]);
    return isErr(p) ? p : p[2];
  },
  HOUR: (args, ctx) => {
    const p = dateParts(ctx, args[0]);
    return isErr(p) ? p : p[4];
  },
  MINUTE: (args, ctx) => {
    const p = dateParts(ctx, args[0]);
    return isErr(p) ? p : p[5];
  },
  SECOND: (args, ctx) => {
    const p = dateParts(ctx, args[0]);
    return isErr(p) ? p : p[6];
  },
  WEEKDAY: (args, ctx) => {
    const p = dateParts(ctx, args[0]);
    const type = optNum(ctx, args[1], 1);
    if (isErr(p)) return p;
    if (isErr(type)) return type;
    const wd = p[3];
    if (type === 2) return ((wd + 6) % 7) + 1;
    if (type === 3) return (wd + 6) % 7;
    return wd + 1;
  },
  EDATE: (args, ctx) => {
    const p = dateParts(ctx, args[0]);
    const m = toNum(ctx.scalar(args[1]));
    if (isErr(p)) return p;
    if (isErr(m)) return m;
    const target = new Date(Date.UTC(p[0], p[1] - 1 + Math.trunc(m), 1));
    const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
    return dateToSerial(target.getUTCFullYear(), target.getUTCMonth() + 1, Math.min(p[2], last), ctx.host.date1904);
  },
  EOMONTH: (args, ctx) => {
    const p = dateParts(ctx, args[0]);
    const m = toNum(ctx.scalar(args[1]));
    if (isErr(p)) return p;
    if (isErr(m)) return m;
    const end = new Date(Date.UTC(p[0], p[1] + Math.trunc(m), 0));
    return dateToSerial(end.getUTCFullYear(), end.getUTCMonth() + 1, end.getUTCDate(), ctx.host.date1904);
  },
  DAYS: (args, ctx) => {
    const a = toNum(ctx.scalar(args[0]));
    const b = toNum(ctx.scalar(args[1]));
    if (isErr(a)) return a;
    if (isErr(b)) return b;
    return Math.floor(a) - Math.floor(b);
  },
  DATEDIF: (args, ctx) => {
    const a = dateParts(ctx, args[0]);
    const b = dateParts(ctx, args[1]);
    const unit = toText(ctx.scalar(args[2])).toUpperCase();
    if (isErr(a)) return a;
    if (isErr(b)) return b;
    const sa = toNum(ctx.scalar(args[0])) as number;
    const sb = toNum(ctx.scalar(args[1])) as number;
    if (sa > sb) return ERR.num;
    let months = (b[0] - a[0]) * 12 + (b[1] - a[1]);
    if (b[2] < a[2]) months -= 1;
    switch (unit) {
      case "D":
        return Math.floor(sb) - Math.floor(sa);
      case "M":
        return months;
      case "Y":
        return Math.floor(months / 12);
      case "YM":
        return months % 12;
      case "MD":
        return b[2] >= a[2] ? b[2] - a[2] : b[2] + new Date(Date.UTC(b[0], b[1] - 1, 0)).getUTCDate() - a[2];
      case "YD": {
        const thisYear = dateToSerial(b[0], a[1], a[2]);
        const start = thisYear > sb ? dateToSerial(b[0] - 1, a[1], a[2]) : thisYear;
        return Math.floor(sb) - start;
      }
    }
    return ERR.num;
  },
  DATEVALUE: (args, ctx) => {
    const v = toNum(ctx.scalar(args[0]));
    return isErr(v) ? v : Math.floor(v);
  },
  NETWORKDAYS: (args, ctx) => {
    const a = toNum(ctx.scalar(args[0]));
    const b = toNum(ctx.scalar(args[1]));
    if (isErr(a)) return a;
    if (isErr(b)) return b;
    const holidays = new Set(args[2] ? (ctx.numbers([args[2]]) as number[]).map(Math.floor) : []);
    const [s, e, sign] = a <= b ? [Math.floor(a), Math.floor(b), 1] : [Math.floor(b), Math.floor(a), -1];
    let n = 0;
    for (let d = s; d <= e; d++) {
      const wd = serialToParts(d, ctx.host.date1904)[3];
      if (wd !== 0 && wd !== 6 && !holidays.has(d)) n++;
    }
    return n * sign;
  },
  // 정보
  ISBLANK: (args, ctx) => ctx.scalar(args[0]) === null,
  ISNUMBER: (args, ctx) => typeof ctx.scalar(args[0]) === "number",
  ISTEXT: (args, ctx) => typeof ctx.scalar(args[0]) === "string",
  ISNONTEXT: (args, ctx) => typeof ctx.scalar(args[0]) !== "string",
  ISLOGICAL: (args, ctx) => typeof ctx.scalar(args[0]) === "boolean",
  ISERROR: (args, ctx) => isErr(ctx.scalar(args[0])),
  ISERR: (args, ctx) => {
    const v = ctx.scalar(args[0]);
    return isErr(v) && v.e !== "#N/A";
  },
  ISNA: (args, ctx) => {
    const v = ctx.scalar(args[0]);
    return isErr(v) && v.e === "#N/A";
  },
  NA: () => ERR.na,
  // 재무
  PMT: (args, ctx) => {
    const rate = toNum(ctx.scalar(args[0]));
    const n = toNum(ctx.scalar(args[1]));
    const pv = toNum(ctx.scalar(args[2]));
    const fv = optNum(ctx, args[3], 0);
    const type = optNum(ctx, args[4], 0);
    if ([rate, n, pv, fv, type].some(isErr)) return ERR.value;
    const r = rate as number;
    const nn = n as number;
    if (r === 0) return -((pv as number) + (fv as number)) / nn;
    const pow = (1 + r) ** nn;
    return (-(r * ((pv as number) * pow + (fv as number))) / ((1 + r * (type as number)) * (pow - 1)));
  },
};

// 참/거짓을 돌려주는 숫자 함수 · 글자 코드
FUNCTIONS.ISEVEN = (args, ctx) => {
  const x = toNum(ctx.scalar(args[0]));
  return isErr(x) ? x : Math.trunc(x) % 2 === 0;
};
FUNCTIONS.ISODD = (args, ctx) => {
  const x = toNum(ctx.scalar(args[0]));
  return isErr(x) ? x : Math.abs(Math.trunc(x)) % 2 === 1;
};
FUNCTIONS.CHAR = (args, ctx) => {
  const x = toNum(ctx.scalar(args[0]));
  return isErr(x) ? x : x < 1 || x > 65535 ? ERR.value : String.fromCharCode(Math.trunc(x));
};


// ───────── 더 많은 함수: 수학 · 통계 · 글 · 날짜 · 찾기 · 재무 · 동적 배열 ─────────

const numsOf = (ctx: Ctx, n: Node): number[] | Err => ctx.numbers([n]);
const argNum = (ctx: Ctx, n: Node | undefined): number | Err => (n ? toNum(ctx.scalar(n)) : ERR.value);
const firstErr = (...xs: (number | Err)[]): Err | null => (xs.find(isErr) as Err | undefined) ?? null;
const gcd2 = (a: number, b: number): number => (b === 0 ? a : gcd2(b, a % b));

function percentileInc(nums: number[], k: number): number | Err {
  if (!nums.length || k < 0 || k > 1) return ERR.num;
  const s = [...nums].sort((a, b) => a - b);
  const pos = k * (s.length - 1);
  const lo = Math.floor(pos);
  return s[lo] + (s[Math.min(lo + 1, s.length - 1)] - s[lo]) * (pos - lo);
}

function percentileExc(nums: number[], k: number): number | Err {
  const n = nums.length;
  if (!n || k <= 0 || k >= 1) return ERR.num;
  const pos = k * (n + 1) - 1;
  if (pos < 0 || pos > n - 1) return ERR.num;
  const s = [...nums].sort((a, b) => a - b);
  const lo = Math.floor(pos);
  return s[lo] + (s[Math.min(lo + 1, n - 1)] - s[lo]) * (pos - lo);
}

/** 두 범위의 짝지은 숫자 (둘 다 숫자인 칸만) */
function pairs(ctx: Ctx, a: Node, b: Node): [number[], number[]] | Err {
  const ga = ctx.grid(a);
  const gb = ctx.grid(b);
  if (isErr(ga)) return ga;
  if (isErr(gb)) return gb;
  const fa = ga.flat();
  const fb = gb.flat();
  if (fa.length !== fb.length) return ERR.na;
  const xs: number[] = [];
  const ys: number[] = [];
  fa.forEach((x, i) => {
    const y = fb[i];
    if (typeof x === "number" && typeof y === "number") {
      xs.push(x);
      ys.push(y);
    }
  });
  return [xs, ys];
}

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

/** FORECAST.ETS 계열 공통: 값 · 타임라인 → 고른 간격 값과 맞춘 모형 */
function etsFit(ctx: Ctx, valuesNode: Node, timelineNode: Node, seasonNode?: Node, completionNode?: Node, aggregationNode?: Node): { model: EtsModel; reg: { values: number[]; step: number; start: number } } | Err {
  const p = pairs(ctx, timelineNode, valuesNode);
  if (isErr(p)) return p;
  const completion = optNum(ctx, completionNode, 1);
  const aggregation = optNum(ctx, aggregationNode, 1);
  const season = seasonNode && seasonNode.k !== "missing" ? toNum(ctx.scalar(seasonNode)) : undefined;
  if (isErr(completion)) return completion;
  if (isErr(aggregation)) return aggregation;
  if (isErr(season)) return season;
  const reg = regularize(p[0], p[1], completion, aggregation);
  if (typeof reg === "string") return { e: reg };
  const model = fitEts(reg.values, season);
  if (typeof model === "string") return { e: model };
  return { model, reg };
}

function regression(xs: number[], ys: number[]) {
  const mx = mean(xs);
  const my = mean(ys);
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  xs.forEach((x, i) => {
    sxy += (x - mx) * (ys[i] - my);
    sxx += (x - mx) ** 2;
    syy += (ys[i] - my) ** 2;
  });
  return { mx, my, sxy, sxx, syy };
}

/** 표준 정규 누적 분포 */
function normCdf(z: number): number {
  // Abramowitz-Stegun 7.1.26보다 정확한 erf 근사 (W. J. Cody)
  const t = 1 / (1 + 0.5 * Math.abs(z) / Math.SQRT2);
  const y = t * Math.exp(-((z * z) / 2) - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418 + t * (-0.18628806 + t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))))));
  return z >= 0 ? 1 - y / 2 : y / 2;
}

/** 표준 정규 분포 역함수 (Acklam) */
function normInv(p: number): number {
  const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239];
  const b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572];
  const c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
  const lo = 0.02425;
  if (p < lo) {
    const q = Math.sqrt(-2 * Math.log(p));
    return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  if (p > 1 - lo) {
    const q = Math.sqrt(-2 * Math.log(1 - p));
    return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  const q = p - 0.5;
  const r = q * q;
  return ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}

/** 근 찾기 (뉴턴 → 실패하면 이분) */
function solve(f: (x: number) => number, guess: number): number | Err {
  let x = guess;
  for (let i = 0; i < 100; i++) {
    const y = f(x);
    if (Math.abs(y) < 1e-10) return x;
    const h = 1e-7 * Math.max(1, Math.abs(x));
    const d = (f(x + h) - y) / h;
    if (!d || !Number.isFinite(d)) break;
    const nx = x - y / d;
    if (!Number.isFinite(nx)) break;
    if (Math.abs(nx - x) < 1e-12) return nx;
    x = nx;
  }
  let a = -0.9999;
  let b = 10;
  let fa = f(a);
  if (fa * f(b) > 0) return ERR.num;
  for (let i = 0; i < 300; i++) {
    const m = (a + b) / 2;
    const fm = f(m);
    if (Math.abs(fm) < 1e-10) return m;
    if (fa * fm < 0) b = m;
    else {
      a = m;
      fa = fm;
    }
  }
  return (a + b) / 2;
}

function fvOf(rate: number, n: number, pmt: number, pv: number, type: number): number {
  if (rate === 0) return -(pv + pmt * n);
  const pow = (1 + rate) ** n;
  return -(pv * pow + (pmt * (1 + rate * type) * (pow - 1)) / rate);
}

function pmtOf(rate: number, n: number, pv: number, fv: number, type: number): number {
  if (rate === 0) return -(pv + fv) / n;
  const pow = (1 + rate) ** n;
  return -(rate * (pv * pow + fv)) / ((1 + rate * type) * (pow - 1));
}


/** 요일 주말 규칙 (WORKDAY.INTL · NETWORKDAYS.INTL): 0=월 … 6=일 주말 여부 */
function weekendMask(ctx: Ctx, n: Node | undefined): boolean[] | Err {
  if (!n || n.k === "missing") return [false, false, false, false, false, true, true];
  const v = ctx.scalar(n);
  if (typeof v === "string" && /^[01]{7}$/.test(v)) return v.split("").map((c) => c === "1");
  const code = toNum(v);
  if (isErr(code)) return code;
  const two: Record<number, [number, number]> = { 1: [5, 6], 2: [6, 0], 3: [0, 1], 4: [1, 2], 5: [2, 3], 6: [3, 4], 7: [4, 5] };
  const m = [false, false, false, false, false, false, false];
  if (two[code]) two[code].forEach((d) => (m[d] = true));
  else if (code >= 11 && code <= 17) m[code - 11] = true;
  else return ERR.num;
  return m;
}

/** 일련번호 → 월요일=0 요일 */
const monFirst = (ctx: Ctx, serial: number) => (serialToParts(Math.floor(serial), ctx.host.date1904)[3] + 6) % 7;

function workday(ctx: Ctx, start: number, days: number, weekend: boolean[], holidays: Set<number>): number {
  let d = Math.floor(start);
  const step = days >= 0 ? 1 : -1;
  let left = Math.abs(Math.trunc(days));
  while (left > 0) {
    d += step;
    if (!weekend[monFirst(ctx, d)] && !holidays.has(d)) left--;
  }
  return d;
}

function netdays(ctx: Ctx, a: number, b: number, weekend: boolean[], holidays: Set<number>): number {
  const [s, e, sign] = a <= b ? [Math.floor(a), Math.floor(b), 1] : [Math.floor(b), Math.floor(a), -1];
  let n = 0;
  for (let d = s; d <= e; d++) if (!weekend[monFirst(ctx, d)] && !holidays.has(d)) n++;
  return n * sign;
}

const holidaysOf = (ctx: Ctx, n: Node | undefined): Set<number> => {
  if (!n || n.k === "missing") return new Set();
  const nums = ctx.numbers([n]);
  return new Set(isErr(nums) ? [] : nums.map(Math.floor));
};

/** 값을 행렬로 */
const toMatrix = (rows: Scalar[][]): Val => (rows.length && rows[0].length ? { m: rows } : ERR.value);

function colName(c: number): string {
  let s = "";
  for (let x = c + 1; x > 0; x = Math.floor((x - 1) / 26)) s = String.fromCharCode(65 + ((x - 1) % 26)) + s;
  return s;
}

/** 정렬 비교 (숫자 < 글 < 논리, 빈 값은 뒤) */
const sortCmp = (a: Scalar, b: Scalar) => {
  if (a === null || a === "") return b === null || b === "" ? 0 : 1;
  if (b === null || b === "") return -1;
  return compare(a, b);
};

Object.assign(FUNCTIONS, {
  // ── 수학 ──
  MROUND: (args, ctx) => {
    const x = argNum(ctx, args[0]);
    const m = argNum(ctx, args[1]);
    const e = firstErr(x, m);
    if (e) return e;
    if (m === 0) return 0;
    if ((x as number) * (m as number) < 0) return ERR.num;
    return roundTo((x as number) / (m as number), 0, "round") * (m as number);
  },
  QUOTIENT: (args, ctx) => {
    const x = argNum(ctx, args[0]);
    const d = argNum(ctx, args[1]);
    const e = firstErr(x, d);
    if (e) return e;
    return d === 0 ? ERR.div0 : Math.trunc((x as number) / (d as number));
  },
  GCD: (args, ctx) => {
    const nums = ctx.numbers(args);
    if (isErr(nums)) return nums;
    if (nums.some((x) => x < 0)) return ERR.num;
    return nums.map(Math.trunc).reduce((a, b) => gcd2(a, b), 0);
  },
  LCM: (args, ctx) => {
    const nums = ctx.numbers(args);
    if (isErr(nums)) return nums;
    if (nums.some((x) => x < 0)) return ERR.num;
    return nums.map(Math.trunc).reduce((a, b) => (a === 0 || b === 0 ? 0 : (a * b) / gcd2(a, b)), 1);
  },
  COMBIN: (args, ctx) => {
    const n = argNum(ctx, args[0]);
    const k = argNum(ctx, args[1]);
    const e = firstErr(n, k);
    if (e) return e;
    const nn = Math.trunc(n as number);
    const kk = Math.trunc(k as number);
    if (nn < 0 || kk < 0 || kk > nn) return ERR.num;
    let r = 1;
    for (let i = 1; i <= kk; i++) r = (r * (nn - kk + i)) / i;
    return Math.round(r);
  },
  PERMUT: (args, ctx) => {
    const n = argNum(ctx, args[0]);
    const k = argNum(ctx, args[1]);
    const e = firstErr(n, k);
    if (e) return e;
    const nn = Math.trunc(n as number);
    const kk = Math.trunc(k as number);
    if (nn < 0 || kk < 0 || kk > nn) return ERR.num;
    let r = 1;
    for (let i = 0; i < kk; i++) r *= nn - i;
    return r;
  },
  RADIANS: num1((x) => (x * Math.PI) / 180),
  DEGREES: num1((x) => (x * 180) / Math.PI),
  SIN: num1(Math.sin),
  COS: num1(Math.cos),
  TAN: num1(Math.tan),
  ASIN: num1((x) => (Math.abs(x) > 1 ? ERR.num : Math.asin(x))),
  ACOS: num1((x) => (Math.abs(x) > 1 ? ERR.num : Math.acos(x))),
  ATAN: num1(Math.atan),
  SINH: num1(Math.sinh),
  COSH: num1(Math.cosh),
  TANH: num1(Math.tanh),
  ATAN2: (args, ctx) => {
    const x = argNum(ctx, args[0]);
    const y = argNum(ctx, args[1]);
    const e = firstErr(x, y);
    if (e) return e;
    return x === 0 && y === 0 ? ERR.div0 : Math.atan2(y as number, x as number);
  },
  SQRTPI: num1((x) => (x < 0 ? ERR.num : Math.sqrt(x * Math.PI))),
  SUMSQ: (args, ctx) => {
    const nums = ctx.numbers(args);
    return isErr(nums) ? nums : nums.reduce((a, b) => a + b * b, 0);
  },
  "CEILING.PRECISE": (args, ctx) => {
    const x = argNum(ctx, args[0]);
    const s = optNum(ctx, args[1], 1);
    const e = firstErr(x, s);
    if (e) return e;
    const m = Math.abs(s as number) || 1;
    return Math.ceil((x as number) / m) * m;
  },
  "ISO.CEILING": (args, ctx) => FUNCTIONS["CEILING.PRECISE"](args, ctx),
  "FLOOR.PRECISE": (args, ctx) => {
    const x = argNum(ctx, args[0]);
    const s = optNum(ctx, args[1], 1);
    const e = firstErr(x, s);
    if (e) return e;
    const m = Math.abs(s as number) || 1;
    return Math.floor((x as number) / m) * m;
  },
  ROMAN: num1((x) => {
    let n = Math.trunc(x);
    if (n < 0 || n > 3999) return ERR.value;
    const map: [number, string][] = [[1000, "M"], [900, "CM"], [500, "D"], [400, "CD"], [100, "C"], [90, "XC"], [50, "L"], [40, "XL"], [10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"]];
    let s = "";
    for (const [v, r] of map) while (n >= v) {
      s += r;
      n -= v;
    }
    return s as unknown as number;
  }),
  ARABIC: (args, ctx) => {
    const s = toText(ctx.scalar(args[0])).trim().toUpperCase();
    const val: Record<string, number> = { I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000 };
    let n = 0;
    for (let i = 0; i < s.length; i++) {
      const v = val[s[i]];
      if (!v) return ERR.value;
      n += v < (val[s[i + 1]] ?? 0) ? -v : v;
    }
    return n;
  },
  BASE: (args, ctx) => {
    const x = argNum(ctx, args[0]);
    const r = argNum(ctx, args[1]);
    const len = optNum(ctx, args[2], 0);
    const e = firstErr(x, r, len);
    if (e) return e;
    if ((r as number) < 2 || (r as number) > 36 || (x as number) < 0) return ERR.num;
    return Math.trunc(x as number).toString(Math.trunc(r as number)).toUpperCase().padStart(Math.trunc(len as number), "0");
  },
  DECIMAL: (args, ctx) => {
    const s = toText(ctx.scalar(args[0])).trim();
    const r = argNum(ctx, args[1]);
    if (isErr(r)) return r;
    const v = parseInt(s, Math.trunc(r));
    return Number.isNaN(v) ? ERR.num : v;
  },
  MMULT: (args, ctx) => {
    const a = ctx.grid(args[0]);
    const b = ctx.grid(args[1]);
    if (isErr(a)) return a;
    if (isErr(b)) return b;
    if ((a[0]?.length ?? 0) !== b.length) return ERR.value;
    const out: Scalar[][] = a.map((row) => (b[0] ?? []).map((_, j) => row.reduce<number>((s, x, k) => s + (typeof x === "number" ? x : 0) * (typeof b[k][j] === "number" ? (b[k][j] as number) : 0), 0)));
    return toMatrix(out);
  },
  AGGREGATE: (args, ctx) => {
    const code = argNum(ctx, args[0]);
    if (isErr(code)) return code;
    // 옵션: 0~3 부분합 · AGGREGATE 빼기, 1 · 3 · 5 · 7 숨긴 행 빼기, 2 · 3 · 6 · 7 오류 빼기
    const opt = args[1] && args[1].k !== "missing" ? argNum(ctx, args[1]) : 0;
    if (isErr(opt)) return opt;
    const o = Math.trunc(opt);
    if (o < 0 || o > 7) return ERR.value;
    const before = ctx.skip;
    ctx.skip = { subtotal: o <= 3, hidden: o % 2 === 1, errors: [2, 3, 6, 7].includes(o) };
    try {
      return aggregateCall(args, ctx, Math.trunc(code));
    } finally {
      ctx.skip = before;
    }
  },
  // ── 통계 ──
  MODE: (args, ctx) => FUNCTIONS["MODE.SNGL"](args, ctx),
  "MODE.SNGL": (args, ctx) => {
    const nums = ctx.numbers(args);
    if (isErr(nums)) return nums;
    const counts = new Map<number, number>();
    let best: number | null = null;
    let bestN = 1;
    for (const x of nums) {
      const c = (counts.get(x) ?? 0) + 1;
      counts.set(x, c);
      if (c > bestN) {
        bestN = c;
        best = x;
      }
    }
    return best === null ? ERR.na : best;
  },
  PERCENTILE: (args, ctx) => FUNCTIONS["PERCENTILE.INC"](args, ctx),
  "PERCENTILE.INC": (args, ctx) => {
    const nums = numsOf(ctx, args[0]);
    const k = argNum(ctx, args[1]);
    if (isErr(nums)) return nums;
    return isErr(k) ? k : percentileInc(nums, k);
  },
  "PERCENTILE.EXC": (args, ctx) => {
    const nums = numsOf(ctx, args[0]);
    const k = argNum(ctx, args[1]);
    if (isErr(nums)) return nums;
    return isErr(k) ? k : percentileExc(nums, k);
  },
  QUARTILE: (args, ctx) => FUNCTIONS["QUARTILE.INC"](args, ctx),
  "QUARTILE.INC": (args, ctx) => {
    const nums = numsOf(ctx, args[0]);
    const q = argNum(ctx, args[1]);
    if (isErr(nums)) return nums;
    if (isErr(q)) return q;
    const qq = Math.trunc(q);
    return qq < 0 || qq > 4 ? ERR.num : percentileInc(nums, qq / 4);
  },
  "QUARTILE.EXC": (args, ctx) => {
    const nums = numsOf(ctx, args[0]);
    const q = argNum(ctx, args[1]);
    if (isErr(nums)) return nums;
    if (isErr(q)) return q;
    const qq = Math.trunc(q);
    return qq < 1 || qq > 3 ? ERR.num : percentileExc(nums, qq / 4);
  },
  PERCENTRANK: (args, ctx) => FUNCTIONS["PERCENTRANK.INC"](args, ctx),
  "PERCENTRANK.INC": (args, ctx) => {
    const nums = numsOf(ctx, args[0]);
    const x = argNum(ctx, args[1]);
    const sig = optNum(ctx, args[2], 3);
    if (isErr(nums)) return nums;
    const e = firstErr(x, sig);
    if (e) return e;
    const s = [...nums].sort((a, b) => a - b);
    const xv = x as number;
    if (!s.length || xv < s[0] || xv > s[s.length - 1]) return ERR.na;
    let r: number;
    const i = s.findIndex((v) => v >= xv);
    if (s[i] === xv) r = s.filter((v) => v < xv).length / (s.length - 1);
    else r = (i - 1 + (xv - s[i - 1]) / (s[i] - s[i - 1])) / (s.length - 1);
    const f = 10 ** Math.trunc(sig as number);
    return Math.floor(r * f) / f;
  },
  "RANK.AVG": (args, ctx) => {
    const x = argNum(ctx, args[0]);
    const nums = numsOf(ctx, args[1]);
    const order = optNum(ctx, args[2], 0);
    if (isErr(nums)) return nums;
    const e = firstErr(x, order);
    if (e) return e;
    if (!nums.includes(x as number)) return ERR.na;
    const before = nums.filter((v) => (order ? v < (x as number) : v > (x as number))).length;
    const same = nums.filter((v) => v === x).length;
    return before + (same + 1) / 2;
  },
  GEOMEAN: (args, ctx) => {
    const nums = ctx.numbers(args);
    if (isErr(nums)) return nums;
    if (!nums.length || nums.some((x) => x <= 0)) return ERR.num;
    return Math.exp(nums.reduce((a, b) => a + Math.log(b), 0) / nums.length);
  },
  HARMEAN: (args, ctx) => {
    const nums = ctx.numbers(args);
    if (isErr(nums)) return nums;
    if (!nums.length || nums.some((x) => x <= 0)) return ERR.num;
    return nums.length / nums.reduce((a, b) => a + 1 / b, 0);
  },
  AVEDEV: (args, ctx) => {
    const nums = ctx.numbers(args);
    if (isErr(nums)) return nums;
    if (!nums.length) return ERR.num;
    const m = mean(nums);
    return nums.reduce((a, b) => a + Math.abs(b - m), 0) / nums.length;
  },
  DEVSQ: (args, ctx) => {
    const nums = ctx.numbers(args);
    if (isErr(nums)) return nums;
    if (!nums.length) return ERR.num;
    const m = mean(nums);
    return nums.reduce((a, b) => a + (b - m) ** 2, 0);
  },
  TRIMMEAN: (args, ctx) => {
    const nums = numsOf(ctx, args[0]);
    const p = argNum(ctx, args[1]);
    if (isErr(nums)) return nums;
    if (isErr(p)) return p;
    if (p < 0 || p >= 1) return ERR.num;
    const cut = Math.floor((nums.length * p) / 2);
    const s = [...nums].sort((a, b) => a - b).slice(cut, nums.length - cut);
    return s.length ? mean(s) : ERR.num;
  },
  MAXA: (args, ctx) => {
    const vs = ctx.values(args).filter(({ v }) => v !== null);
    const nums = vs.map(({ v }) => (typeof v === "number" ? v : typeof v === "boolean" ? Number(v) : 0));
    return nums.length ? Math.max(...nums) : 0;
  },
  MINA: (args, ctx) => {
    const vs = ctx.values(args).filter(({ v }) => v !== null);
    const nums = vs.map(({ v }) => (typeof v === "number" ? v : typeof v === "boolean" ? Number(v) : 0));
    return nums.length ? Math.min(...nums) : 0;
  },
  CORREL: (args, ctx) => {
    const p = pairs(ctx, args[0], args[1]);
    if (isErr(p)) return p;
    if (p[0].length < 2) return ERR.div0;
    const r = regression(p[0], p[1]);
    return r.sxx && r.syy ? r.sxy / Math.sqrt(r.sxx * r.syy) : ERR.div0;
  },
  PEARSON: (args, ctx) => FUNCTIONS.CORREL(args, ctx),
  RSQ: (args, ctx) => {
    const c = FUNCTIONS.CORREL(args, ctx);
    return typeof c === "number" ? c * c : c;
  },
  COVAR: (args, ctx) => FUNCTIONS["COVARIANCE.P"](args, ctx),
  "COVARIANCE.P": (args, ctx) => {
    const p = pairs(ctx, args[0], args[1]);
    if (isErr(p)) return p;
    if (!p[0].length) return ERR.div0;
    return regression(p[0], p[1]).sxy / p[0].length;
  },
  "COVARIANCE.S": (args, ctx) => {
    const p = pairs(ctx, args[0], args[1]);
    if (isErr(p)) return p;
    if (p[0].length < 2) return ERR.div0;
    return regression(p[0], p[1]).sxy / (p[0].length - 1);
  },
  SLOPE: (args, ctx) => {
    const p = pairs(ctx, args[1], args[0]);
    if (isErr(p)) return p;
    const r = regression(p[0], p[1]);
    return r.sxx ? r.sxy / r.sxx : ERR.div0;
  },
  INTERCEPT: (args, ctx) => {
    const p = pairs(ctx, args[1], args[0]);
    if (isErr(p)) return p;
    const r = regression(p[0], p[1]);
    return r.sxx ? r.my - (r.sxy / r.sxx) * r.mx : ERR.div0;
  },
  FORECAST: (args, ctx) => FUNCTIONS["FORECAST.LINEAR"](args, ctx),
  "FORECAST.ETS": (args, ctx) => {
    const target = argNum(ctx, args[0]);
    if (isErr(target)) return target;
    const fit = etsFit(ctx, args[1], args[2], args[3], args[4], args[5]);
    if (isErr(fit)) return fit;
    const { model, reg } = fit;
    if (target < reg.start) return ERR.num;
    return etsForecast(model, (target - (reg.start + (reg.values.length - 1) * reg.step)) / reg.step);
  },
  "FORECAST.ETS.CONFINT": (args, ctx) => {
    const target = argNum(ctx, args[0]);
    if (isErr(target)) return target;
    const conf = optNum(ctx, args[3], 0.95);
    if (isErr(conf)) return conf;
    if (conf <= 0 || conf >= 1) return ERR.num;
    const fit = etsFit(ctx, args[1], args[2], args[4], args[5], args[6]);
    if (isErr(fit)) return fit;
    const { model, reg } = fit;
    const h = (target - (reg.start + (reg.values.length - 1) * reg.step)) / reg.step;
    return etsConfint(model, Math.max(1, h), normInv((1 + conf) / 2));
  },
  "FORECAST.ETS.SEASONALITY": (args, ctx) => {
    const fit = etsFit(ctx, args[0], args[1], undefined, args[2], args[3]);
    return isErr(fit) ? fit : fit.model.season;
  },
  "FORECAST.ETS.STAT": (args, ctx) => {
    const kind = argNum(ctx, args[2]);
    if (isErr(kind)) return kind;
    const fit = etsFit(ctx, args[0], args[1], args[3], args[4], args[5]);
    if (isErr(fit)) return fit;
    const v = etsStat(fit.model, Math.trunc(kind), fit.reg.step);
    return typeof v === "string" ? { e: v } : v;
  },
  "FORECAST.LINEAR": (args, ctx) => {
    const x = argNum(ctx, args[0]);
    if (isErr(x)) return x;
    const p = pairs(ctx, args[2], args[1]);
    if (isErr(p)) return p;
    const r = regression(p[0], p[1]);
    return r.sxx ? r.my + (r.sxy / r.sxx) * (x - r.mx) : ERR.div0;
  },
  STANDARDIZE: (args, ctx) => {
    const x = argNum(ctx, args[0]);
    const m = argNum(ctx, args[1]);
    const sd = argNum(ctx, args[2]);
    const e = firstErr(x, m, sd);
    if (e) return e;
    return (sd as number) <= 0 ? ERR.num : ((x as number) - (m as number)) / (sd as number);
  },
  "NORM.S.DIST": (args, ctx) => {
    const z = argNum(ctx, args[0]);
    if (isErr(z)) return z;
    const cum = args[1] ? toBool(ctx.scalar(args[1])) : true;
    if (isErr(cum)) return cum;
    return cum ? normCdf(z) : Math.exp((-z * z) / 2) / Math.sqrt(2 * Math.PI);
  },
  NORMSDIST: (args, ctx) => normCdf(argNum(ctx, args[0]) as number),
  "NORM.DIST": (args, ctx) => {
    const x = argNum(ctx, args[0]);
    const m = argNum(ctx, args[1]);
    const sd = argNum(ctx, args[2]);
    const e = firstErr(x, m, sd);
    if (e) return e;
    if ((sd as number) <= 0) return ERR.num;
    const cum = toBool(ctx.scalar(args[3]));
    if (isErr(cum)) return cum;
    const z = ((x as number) - (m as number)) / (sd as number);
    return cum ? normCdf(z) : Math.exp((-z * z) / 2) / ((sd as number) * Math.sqrt(2 * Math.PI));
  },
  NORMDIST: (args, ctx) => FUNCTIONS["NORM.DIST"](args, ctx),
  "NORM.S.INV": num1((p) => (p <= 0 || p >= 1 ? ERR.num : normInv(p))),
  NORMSINV: num1((p) => (p <= 0 || p >= 1 ? ERR.num : normInv(p))),
  "NORM.INV": (args, ctx) => {
    const p = argNum(ctx, args[0]);
    const m = argNum(ctx, args[1]);
    const sd = argNum(ctx, args[2]);
    const e = firstErr(p, m, sd);
    if (e) return e;
    if ((p as number) <= 0 || (p as number) >= 1 || (sd as number) <= 0) return ERR.num;
    return (m as number) + (sd as number) * normInv(p as number);
  },
  NORMINV: (args, ctx) => FUNCTIONS["NORM.INV"](args, ctx),
  "CONFIDENCE.NORM": (args, ctx) => {
    const a = argNum(ctx, args[0]);
    const sd = argNum(ctx, args[1]);
    const n = argNum(ctx, args[2]);
    const e = firstErr(a, sd, n);
    if (e) return e;
    return normInv(1 - (a as number) / 2) * ((sd as number) / Math.sqrt(n as number));
  },
  CONFIDENCE: (args, ctx) => FUNCTIONS["CONFIDENCE.NORM"](args, ctx),
  FREQUENCY: (args, ctx) => {
    const data = numsOf(ctx, args[0]);
    const bins = numsOf(ctx, args[1]);
    if (isErr(data)) return data;
    if (isErr(bins)) return bins;
    const b = [...bins].sort((x, y) => x - y);
    const out = new Array(b.length + 1).fill(0);
    for (const x of data) {
      const i = b.findIndex((v) => x <= v);
      out[i < 0 ? b.length : i]++;
    }
    return toMatrix(out.map((n) => [n]));
  },
  // ── 글 ──
  TEXTBEFORE: (args, ctx) => textSplitAt(args, ctx, true),
  TEXTAFTER: (args, ctx) => textSplitAt(args, ctx, false),
  TEXTSPLIT: (args, ctx) => {
    const t = toText(ctx.scalar(args[0]));
    const col = args[1] && args[1].k !== "missing" ? toText(ctx.scalar(args[1])) : "";
    const row = args[2] && args[2].k !== "missing" ? toText(ctx.scalar(args[2])) : "";
    const ignore = args[3] ? toBool(ctx.scalar(args[3])) === true : false;
    const rows = (row ? t.split(row) : [t]).map((r) => (col ? r.split(col) : [r]).filter((x) => !ignore || x !== ""));
    const w = Math.max(...rows.map((r) => r.length));
    return toMatrix(rows.map((r) => Array.from({ length: w }, (_, i) => (r[i] ?? ERR.na) as Scalar)));
  },
  UNICHAR: num1((x) => (x < 1 ? ERR.value : (String.fromCodePoint(Math.trunc(x)) as unknown as number))),
  UNICODE: (args, ctx) => {
    const s = toText(ctx.scalar(args[0]));
    return s ? (s.codePointAt(0) ?? ERR.value) : ERR.value;
  },
  CLEAN: (args, ctx) => toText(ctx.scalar(args[0])).replace(/[\x00-\x1f]/g, ""),
  NUMBERVALUE: (args, ctx) => {
    let s = toText(ctx.scalar(args[0])).replace(/\s/g, "");
    const dec = args[1] ? toText(ctx.scalar(args[1])) : ".";
    const grp = args[2] ? toText(ctx.scalar(args[2])) : ",";
    s = s.split(grp).join("").replace(dec, ".");
    const pct = (s.match(/%/g) ?? []).length;
    const n = Number(s.replace(/%/g, ""));
    return Number.isFinite(n) ? n / 100 ** pct : ERR.value;
  },
  DOLLAR: (args, ctx) => {
    const x = argNum(ctx, args[0]);
    const d = optNum(ctx, args[1], 2);
    const e = firstErr(x, d);
    if (e) return e;
    const dd = Math.max(0, Math.trunc(d as number));
    return formatNumber(roundTo(x as number, Math.trunc(d as number), "round"), `"₩"#,##0${dd ? "." + "0".repeat(dd) : ""}`).text;
  },
  LENB: (args, ctx) => [...toText(ctx.scalar(args[0]))].reduce((a, ch) => a + (ch.charCodeAt(0) > 255 ? 2 : 1), 0),
  VALUETOTEXT: (args, ctx) => toText(ctx.scalar(args[0])),
  // ── 날짜 ──
  WEEKNUM: (args, ctx) => {
    const d = argNum(ctx, args[0]);
    const type = optNum(ctx, args[1], 1);
    const e = firstErr(d, type);
    if (e) return e;
    if (type === 21) return FUNCTIONS.ISOWEEKNUM(args.slice(0, 1), ctx);
    const tp = type as number;
    const startDay = tp === 2 || tp === 11 ? 1 : tp >= 12 && tp <= 17 ? tp - 10 : 0; // 0=일 1=월 …
    const [y] = serialToParts(Math.floor(d as number), ctx.host.date1904);
    const jan1 = dateToSerial(y, 1, 1, ctx.host.date1904);
    const wdJan1 = serialToParts(jan1, ctx.host.date1904)[3];
    const offset = (wdJan1 - startDay + 7) % 7;
    return Math.floor((Math.floor(d as number) - jan1 + offset) / 7) + 1;
  },
  ISOWEEKNUM: (args, ctx) => {
    const d = argNum(ctx, args[0]);
    if (isErr(d)) return d;
    const serial = Math.floor(d);
    const wd = monFirst(ctx, serial); // 월=0
    const thursday = serial - wd + 3;
    const [y] = serialToParts(thursday, ctx.host.date1904);
    const jan1 = dateToSerial(y, 1, 1, ctx.host.date1904);
    return Math.floor((thursday - jan1) / 7) + 1;
  },
  WORKDAY: (args, ctx) => {
    const s = argNum(ctx, args[0]);
    const n = argNum(ctx, args[1]);
    const e = firstErr(s, n);
    if (e) return e;
    return workday(ctx, s as number, n as number, [false, false, false, false, false, true, true], holidaysOf(ctx, args[2]));
  },
  "WORKDAY.INTL": (args, ctx) => {
    const s = argNum(ctx, args[0]);
    const n = argNum(ctx, args[1]);
    const e = firstErr(s, n);
    if (e) return e;
    const w = weekendMask(ctx, args[2]);
    if (isErr(w)) return w;
    if (w.every(Boolean)) return ERR.value;
    return workday(ctx, s as number, n as number, w, holidaysOf(ctx, args[3]));
  },
  "NETWORKDAYS.INTL": (args, ctx) => {
    const a = argNum(ctx, args[0]);
    const b = argNum(ctx, args[1]);
    const e = firstErr(a, b);
    if (e) return e;
    const w = weekendMask(ctx, args[2]);
    if (isErr(w)) return w;
    return netdays(ctx, a as number, b as number, w, holidaysOf(ctx, args[3]));
  },
  DAYS360: (args, ctx) => {
    const a = dateParts(ctx, args[0]);
    const b = dateParts(ctx, args[1]);
    if (isErr(a)) return a;
    if (isErr(b)) return b;
    const eu = args[2] ? toBool(ctx.scalar(args[2])) === true : false;
    let [y1, m1, d1] = a;
    let [y2, m2, d2] = b;
    if (eu) {
      if (d1 === 31) d1 = 30;
      if (d2 === 31) d2 = 30;
    } else {
      if (d1 === 31) d1 = 30;
      if (d2 === 31 && d1 >= 30) d2 = 30;
    }
    void y1;
    void y2;
    return (b[0] - a[0]) * 360 + (m2 - m1) * 30 + (d2 - d1);
  },
  YEARFRAC: (args, ctx) => {
    const a = argNum(ctx, args[0]);
    const b = argNum(ctx, args[1]);
    const basis = optNum(ctx, args[2], 0);
    const e = firstErr(a, b, basis);
    if (e) return e;
    const [s, t] = (a as number) <= (b as number) ? [a as number, b as number] : [b as number, a as number];
    switch (Math.trunc(basis as number)) {
      case 1: {
        const ys = serialToParts(s, ctx.host.date1904)[0];
        const ye = serialToParts(t, ctx.host.date1904)[0];
        let days = 0;
        for (let y = ys; y <= ye; y++) days += y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0) ? 366 : 365;
        return (t - s) / (days / (ye - ys + 1));
      }
      case 2:
        return (t - s) / 360;
      case 3:
        return (t - s) / 365;
      case 4:
      case 0: {
        const d = FUNCTIONS.DAYS360([{ k: "num", v: s } as Node, { k: "num", v: t } as Node, { k: "bool", v: basis === 4 } as Node], ctx);
        return typeof d === "number" ? d / 360 : d;
      }
    }
    return ERR.num;
  },
  TIMEVALUE: (args, ctx) => {
    const s = toText(ctx.scalar(args[0])).trim();
    const m = /(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM|오전|오후)?/i.exec(s);
    if (!m) return ERR.value;
    let h = Number(m[1]);
    const ap = m[4]?.toUpperCase();
    if ((ap === "PM" || ap === "오후") && h < 12) h += 12;
    if ((ap === "AM" || ap === "오전") && h === 12) h = 0;
    return (h * 3600 + Number(m[2]) * 60 + Number(m[3] ?? 0)) / 86400;
  },
  // ── 찾기 · 참조 ──
  INDIRECT: (args, ctx) => {
    const t = toText(ctx.scalar(args[0])).trim();
    try {
      return ctx.eval(parse(t));
    } catch {
      return ERR.ref;
    }
  },
  ADDRESS: (args, ctx) => {
    const r = argNum(ctx, args[0]);
    const c = argNum(ctx, args[1]);
    const abs = optNum(ctx, args[2], 1);
    const e = firstErr(r, c, abs);
    if (e) return e;
    const a1 = args[3] && args[3].k !== "missing" ? toBool(ctx.scalar(args[3])) !== false : true;
    const sheet = args[4] && args[4].k !== "missing" ? toText(ctx.scalar(args[4])) : "";
    const ab = Math.trunc(abs as number);
    const rr = Math.trunc(r as number);
    const cc = Math.trunc(c as number);
    if (rr < 1 || cc < 1) return ERR.value;
    const absR = ab === 1 || ab === 2;
    const absC = ab === 1 || ab === 3;
    const ref = a1 ? `${absC ? "$" : ""}${colName(cc - 1)}${absR ? "$" : ""}${rr}` : `R${absR ? rr : `[${rr}]`}C${absC ? cc : `[${cc}]`}`;
    return sheet ? `${/^[A-Za-z_][\w.]*$/.test(sheet) ? sheet : `'${sheet}'`}!${ref}` : ref;
  },
  HYPERLINK: (args, ctx) => {
    const v = args[1] && args[1].k !== "missing" ? ctx.scalar(args[1]) : ctx.scalar(args[0]);
    return v;
  },
  XMATCH: (args, ctx) => {
    const key = ctx.scalar(args[0]);
    const g = ctx.grid(args[1]);
    if (isErr(g)) return g;
    const mode = optNum(ctx, args[2], 0);
    const dir = optNum(ctx, args[3], 1);
    const e = firstErr(mode, dir);
    if (e) return e;
    const list = g.length === 1 ? g[0] : g.map((r) => r[0]);
    const idx = list.map((_, i) => i);
    if ((dir as number) < 0) idx.reverse();
    let best = -1;
    for (const i of idx) {
      const v = list[i];
      const c = compare(v, key);
      if (mode === 2 ? typeof key === "string" && criteria(key)(v) : c === 0 && v !== null) {
        best = i;
        break;
      }
      if (mode === -1 && c < 0 && v !== null && (best < 0 || compare(v, list[best]) > 0)) best = i;
      if (mode === 1 && c > 0 && v !== null && (best < 0 || compare(v, list[best]) < 0)) best = i;
    }
    return best < 0 ? ERR.na : best + 1;
  },
  TRANSPOSE: (args, ctx) => {
    const g = ctx.grid(args[0]);
    if (isErr(g)) return g;
    return toMatrix((g[0] ?? []).map((_, c) => g.map((row) => row[c])));
  },
  // ── 동적 배열 ──
  SEQUENCE: (args, ctx) => {
    const rows = optNum(ctx, args[0], 1);
    const cols = optNum(ctx, args[1], 1);
    const start = optNum(ctx, args[2], 1);
    const step = optNum(ctx, args[3], 1);
    const e = firstErr(rows, cols, start, step);
    if (e) return e;
    const R = Math.trunc(rows as number);
    const C = Math.trunc(cols as number);
    if (R < 1 || C < 1 || R * C > 100000) return ERR.value;
    return toMatrix(Array.from({ length: R }, (_, r) => Array.from({ length: C }, (_, c) => (start as number) + (r * C + c) * (step as number))));
  },
  RANDARRAY: (args, ctx) => {
    const rows = optNum(ctx, args[0], 1);
    const cols = optNum(ctx, args[1], 1);
    const lo = optNum(ctx, args[2], 0);
    const hi = optNum(ctx, args[3], 1);
    const e = firstErr(rows, cols, lo, hi);
    if (e) return e;
    const whole = args[4] ? toBool(ctx.scalar(args[4])) === true : false;
    const R = Math.trunc(rows as number);
    const C = Math.trunc(cols as number);
    if (R < 1 || C < 1 || R * C > 100000) return ERR.value;
    const one = () => (whole ? Math.floor((lo as number) + Math.random() * ((hi as number) - (lo as number) + 1)) : (lo as number) + Math.random() * ((hi as number) - (lo as number)));
    return toMatrix(Array.from({ length: R }, () => Array.from({ length: C }, one)));
  },
  FILTER: (args, ctx) => {
    const g = ctx.grid(args[0]);
    const inc = ctx.grid(args[1]);
    if (isErr(g)) return g;
    if (isErr(inc)) return inc;
    const keep = (v: Scalar) => (typeof v === "boolean" ? v : typeof v === "number" ? v !== 0 : false);
    let out: Scalar[][];
    if (inc.length === g.length && (inc[0]?.length ?? 0) === 1) out = g.filter((_, r) => keep(inc[r][0]));
    else if (inc.length === 1 && inc[0].length === (g[0]?.length ?? 0)) out = g.map((row) => row.filter((_, c) => keep(inc[0][c])));
    else return ERR.value;
    if (!out.length || !out[0].length) return args[2] && args[2].k !== "missing" ? ctx.eval(args[2]) : { e: "#CALC!" };
    return toMatrix(out);
  },
  UNIQUE: (args, ctx) => {
    const g = ctx.grid(args[0]);
    if (isErr(g)) return g;
    const byCol = args[1] ? toBool(ctx.scalar(args[1])) === true : false;
    const once = args[2] ? toBool(ctx.scalar(args[2])) === true : false;
    const lines = byCol ? (g[0] ?? []).map((_, c) => g.map((r) => r[c])) : g;
    const key = (l: Scalar[]) => l.map((v) => (typeof v === "string" ? v.toLowerCase() : JSON.stringify(v))).join("\u0001");
    const counts = new Map<string, number>();
    for (const l of lines) counts.set(key(l), (counts.get(key(l)) ?? 0) + 1);
    const seen = new Set<string>();
    const out = lines.filter((l) => {
      const k = key(l);
      if (once) return counts.get(k) === 1;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    if (!out.length) return { e: "#CALC!" };
    return toMatrix(byCol ? (out[0] ?? []).map((_, r) => out.map((l) => l[r])) : out);
  },
  SORT: (args, ctx) => {
    const g = ctx.grid(args[0]);
    if (isErr(g)) return g;
    const idx = optNum(ctx, args[1], 1);
    const order = optNum(ctx, args[2], 1);
    const e = firstErr(idx, order);
    if (e) return e;
    const byCol = args[3] ? toBool(ctx.scalar(args[3])) === true : false;
    const k = Math.trunc(idx as number) - 1;
    const sign = (order as number) < 0 ? -1 : 1;
    if (byCol) {
      const cols = (g[0] ?? []).map((_, c) => g.map((r) => r[c]));
      cols.sort((a, b) => sign * sortCmp(a[k], b[k]));
      return toMatrix(g.map((_, r) => cols.map((col) => col[r])));
    }
    return toMatrix([...g].sort((a, b) => sign * sortCmp(a[k], b[k])));
  },
  SORTBY: (args, ctx) => {
    const g = ctx.grid(args[0]);
    if (isErr(g)) return g;
    const keys: { g: Scalar[][]; sign: number }[] = [];
    for (let i = 1; i < args.length; i += 2) {
      const kg = ctx.grid(args[i]);
      if (isErr(kg)) return kg;
      const o = optNum(ctx, args[i + 1], 1);
      if (isErr(o)) return o;
      keys.push({ g: kg, sign: o < 0 ? -1 : 1 });
    }
    const order = g.map((_, r) => r);
    order.sort((a, b) => {
      for (const k of keys) {
        const c = sortCmp(k.g[a]?.[0] ?? null, k.g[b]?.[0] ?? null);
        if (c) return k.sign * c;
      }
      return a - b;
    });
    return toMatrix(order.map((r) => g[r]));
  },
  CHOOSECOLS: (args, ctx) => {
    const g = ctx.grid(args[0]);
    if (isErr(g)) return g;
    const w = g[0]?.length ?? 0;
    const cols: number[] = [];
    for (const a of args.slice(1)) {
      const n = argNum(ctx, a);
      if (isErr(n)) return n;
      const c = n < 0 ? w + n : n - 1;
      if (c < 0 || c >= w) return ERR.value;
      cols.push(c);
    }
    return toMatrix(g.map((row) => cols.map((c) => row[c])));
  },
  CHOOSEROWS: (args, ctx) => {
    const g = ctx.grid(args[0]);
    if (isErr(g)) return g;
    const rows: Scalar[][] = [];
    for (const a of args.slice(1)) {
      const n = argNum(ctx, a);
      if (isErr(n)) return n;
      const r = n < 0 ? g.length + n : n - 1;
      if (r < 0 || r >= g.length) return ERR.value;
      rows.push(g[r]);
    }
    return toMatrix(rows);
  },
  TAKE: (args, ctx) => {
    const g = ctx.grid(args[0]);
    if (isErr(g)) return g;
    const r = optNum(ctx, args[1], g.length);
    const c = optNum(ctx, args[2], g[0]?.length ?? 0);
    const e = firstErr(r, c);
    if (e) return e;
    const rows = (r as number) >= 0 ? g.slice(0, r as number) : g.slice(r as number);
    return toMatrix(rows.map((row) => ((c as number) >= 0 ? row.slice(0, c as number) : row.slice(c as number))));
  },
  DROP: (args, ctx) => {
    const g = ctx.grid(args[0]);
    if (isErr(g)) return g;
    const r = optNum(ctx, args[1], 0);
    const c = optNum(ctx, args[2], 0);
    const e = firstErr(r, c);
    if (e) return e;
    const rows = (r as number) >= 0 ? g.slice(r as number) : g.slice(0, r as number);
    return toMatrix(rows.map((row) => ((c as number) >= 0 ? row.slice(c as number) : row.slice(0, c as number))));
  },
  VSTACK: (args, ctx) => {
    const gs: Scalar[][][] = [];
    for (const a of args) {
      const g = ctx.grid(a);
      if (isErr(g)) return g;
      gs.push(g);
    }
    const w = Math.max(...gs.map((g) => g[0]?.length ?? 0));
    return toMatrix(gs.flatMap((g) => g.map((row) => Array.from({ length: w }, (_, i) => (i < row.length ? row[i] : ERR.na)))));
  },
  HSTACK: (args, ctx) => {
    const gs: Scalar[][][] = [];
    for (const a of args) {
      const g = ctx.grid(a);
      if (isErr(g)) return g;
      gs.push(g);
    }
    const h = Math.max(...gs.map((g) => g.length));
    return toMatrix(Array.from({ length: h }, (_, r) => gs.flatMap((g) => (g[r] ? g[r] : Array.from({ length: g[0]?.length ?? 0 }, () => ERR.na as Scalar)))));
  },
  TOCOL: (args, ctx) => {
    const g = ctx.grid(args[0]);
    if (isErr(g)) return g;
    const ignore = optNum(ctx, args[1], 0);
    const flat = g.flat().filter((v) => !((ignore === 1 || ignore === 3) && v === null) && !((ignore === 2 || ignore === 3) && isErr(v)));
    return toMatrix(flat.map((v) => [v]));
  },
  TOROW: (args, ctx) => {
    const g = ctx.grid(args[0]);
    if (isErr(g)) return g;
    const ignore = optNum(ctx, args[1], 0);
    const flat = g.flat().filter((v) => !((ignore === 1 || ignore === 3) && v === null) && !((ignore === 2 || ignore === 3) && isErr(v)));
    return toMatrix([flat]);
  },
  // ── 정보 ──
  ISREF: (args) => ["ref", "range"].includes(args[0]?.k ?? ""),
  TYPE: (args, ctx) => {
    const v = ctx.eval(args[0]);
    if (isMatrix(v)) return 64;
    if (typeof v === "number") return 1;
    if (typeof v === "string") return 2;
    if (typeof v === "boolean") return 4;
    if (isErr(v)) return 16;
    return 1;
  },
  "ERROR.TYPE": (args, ctx) => {
    const v = ctx.scalar(args[0]);
    const codes: Record<string, number> = { "#NULL!": 1, "#DIV/0!": 2, "#VALUE!": 3, "#REF!": 4, "#NAME?": 5, "#NUM!": 6, "#N/A": 7, "#GETTING_DATA": 8, "#SPILL!": 9, "#CALC!": 14 };
    return isErr(v) ? (codes[v.e] ?? ERR.na) : ERR.na;
  },
  SHEET: (args, ctx) => {
    if (!args[0]) return ctx.sheet + 1;
    if (args[0].k === "ref" || args[0].k === "range") {
      const a = ctx.area(args[0]);
      return isErr(a) ? a : a.sheet + 1;
    }
    const i = ctx.host.sheetIndex(toText(ctx.scalar(args[0])));
    return i < 0 ? ERR.na : i + 1;
  },
  // ── 재무 ──
  FV: (args, ctx) => {
    const [r, n, p, pv, t] = [argNum(ctx, args[0]), argNum(ctx, args[1]), argNum(ctx, args[2]), optNum(ctx, args[3], 0), optNum(ctx, args[4], 0)];
    const e = firstErr(r, n, p, pv, t);
    if (e) return e;
    return fvOf(r as number, n as number, p as number, pv as number, t as number);
  },
  PV: (args, ctx) => {
    const [r, n, p, fv, t] = [argNum(ctx, args[0]), argNum(ctx, args[1]), argNum(ctx, args[2]), optNum(ctx, args[3], 0), optNum(ctx, args[4], 0)];
    const e = firstErr(r, n, p, fv, t);
    if (e) return e;
    const rr = r as number;
    if (rr === 0) return -((p as number) * (n as number) + (fv as number));
    const pow = (1 + rr) ** (n as number);
    return -((fv as number) + ((p as number) * (1 + rr * (t as number)) * (pow - 1)) / rr) / pow;
  },
  NPER: (args, ctx) => {
    const [r, p, pv, fv, t] = [argNum(ctx, args[0]), argNum(ctx, args[1]), argNum(ctx, args[2]), optNum(ctx, args[3], 0), optNum(ctx, args[4], 0)];
    const e = firstErr(r, p, pv, fv, t);
    if (e) return e;
    const rr = r as number;
    if (rr === 0) return (p as number) === 0 ? ERR.num : -((pv as number) + (fv as number)) / (p as number);
    const a = (p as number) * (1 + rr * (t as number));
    const v = Math.log((a - (fv as number) * rr) / (a + (pv as number) * rr)) / Math.log(1 + rr);
    return Number.isFinite(v) ? v : ERR.num;
  },
  RATE: (args, ctx) => {
    const [n, p, pv, fv, t, g] = [argNum(ctx, args[0]), argNum(ctx, args[1]), argNum(ctx, args[2]), optNum(ctx, args[3], 0), optNum(ctx, args[4], 0), optNum(ctx, args[5], 0.1)];
    const e = firstErr(n, p, pv, fv, t, g);
    if (e) return e;
    return solve((r) => (Math.abs(r) < 1e-12 ? (pv as number) + (p as number) * (n as number) + (fv as number) : (pv as number) * (1 + r) ** (n as number) + ((p as number) * (1 + r * (t as number)) * ((1 + r) ** (n as number) - 1)) / r + (fv as number)), g as number);
  },
  NPV: (args, ctx) => {
    const r = argNum(ctx, args[0]);
    if (isErr(r)) return r;
    const nums = ctx.numbers(args.slice(1));
    if (isErr(nums)) return nums;
    return nums.reduce((a, v, i) => a + v / (1 + r) ** (i + 1), 0);
  },
  IRR: (args, ctx) => {
    const nums = numsOf(ctx, args[0]);
    const g = optNum(ctx, args[1], 0.1);
    if (isErr(nums)) return nums;
    if (isErr(g)) return g;
    if (!nums.some((x) => x > 0) || !nums.some((x) => x < 0)) return ERR.num;
    return solve((r) => nums.reduce((a, v, i) => a + v / (1 + r) ** i, 0), g);
  },
  XNPV: (args, ctx) => {
    const r = argNum(ctx, args[0]);
    const v = numsOf(ctx, args[1]);
    const d = numsOf(ctx, args[2]);
    if (isErr(r)) return r;
    if (isErr(v)) return v;
    if (isErr(d)) return d;
    if (v.length !== d.length) return ERR.num;
    return v.reduce((a, x, i) => a + x / (1 + r) ** ((d[i] - d[0]) / 365), 0);
  },
  XIRR: (args, ctx) => {
    const v = numsOf(ctx, args[0]);
    const d = numsOf(ctx, args[1]);
    const g = optNum(ctx, args[2], 0.1);
    if (isErr(v)) return v;
    if (isErr(d)) return d;
    if (isErr(g)) return g;
    if (v.length !== d.length) return ERR.num;
    return solve((r) => v.reduce((a, x, i) => a + x / (1 + r) ** ((d[i] - d[0]) / 365), 0), g);
  },
  IPMT: (args, ctx) => {
    const [r, per, n, pv, fv, t] = [argNum(ctx, args[0]), argNum(ctx, args[1]), argNum(ctx, args[2]), argNum(ctx, args[3]), optNum(ctx, args[4], 0), optNum(ctx, args[5], 0)];
    const e = firstErr(r, per, n, pv, fv, t);
    if (e) return e;
    if ((per as number) < 1 || (per as number) > (n as number)) return ERR.num;
    const rr = r as number;
    const pmt = pmtOf(rr, n as number, pv as number, fv as number, t as number);
    let ip = fvOf(rr, (per as number) - 1, pmt, pv as number, t as number) * rr;
    if (t === 1) ip = (per as number) === 1 ? 0 : (fvOf(rr, (per as number) - 2, pmt, pv as number, 1) - pmt) * rr;
    return ip;
  },
  PPMT: (args, ctx) => {
    const ip = FUNCTIONS.IPMT(args, ctx);
    const pm = FUNCTIONS.PMT([args[0], args[2], args[3], args[4], args[5]].filter(Boolean) as Node[], ctx);
    return typeof ip === "number" && typeof pm === "number" ? pm - ip : isErr(ip) ? ip : pm;
  },
  CUMIPMT: (args, ctx) => {
    const [r, n, pv, s, e2, t] = args.map((a) => argNum(ctx, a));
    const e = firstErr(r, n, pv, s, e2, t);
    if (e) return e;
    let total = 0;
    for (let per = s as number; per <= (e2 as number); per++) {
      const v = FUNCTIONS.IPMT([{ k: "num", v: r } as Node, { k: "num", v: per } as Node, { k: "num", v: n } as Node, { k: "num", v: pv } as Node, { k: "num", v: 0 } as Node, { k: "num", v: t } as Node], ctx);
      if (typeof v !== "number") return v;
      total += v;
    }
    return total;
  },
  CUMPRINC: (args, ctx) => {
    const [r, n, pv, s, e2, t] = args.map((a) => argNum(ctx, a));
    const e = firstErr(r, n, pv, s, e2, t);
    if (e) return e;
    const pmt = pmtOf(r as number, n as number, pv as number, 0, t as number);
    let total = 0;
    for (let per = s as number; per <= (e2 as number); per++) {
      const v = FUNCTIONS.IPMT([{ k: "num", v: r } as Node, { k: "num", v: per } as Node, { k: "num", v: n } as Node, { k: "num", v: pv } as Node, { k: "num", v: 0 } as Node, { k: "num", v: t } as Node], ctx);
      if (typeof v !== "number") return v;
      total += pmt - v;
    }
    return total;
  },
  SLN: (args, ctx) => {
    const [c, s, l] = args.map((a) => argNum(ctx, a));
    const e = firstErr(c, s, l);
    if (e) return e;
    return l === 0 ? ERR.div0 : ((c as number) - (s as number)) / (l as number);
  },
  SYD: (args, ctx) => {
    const [c, s, l, p] = args.map((a) => argNum(ctx, a));
    const e = firstErr(c, s, l, p);
    if (e) return e;
    const L = l as number;
    return (((c as number) - (s as number)) * (L - (p as number) + 1) * 2) / (L * (L + 1));
  },
  DDB: (args, ctx) => {
    const [c, s, l, p] = args.slice(0, 4).map((a) => argNum(ctx, a));
    const f = optNum(ctx, args[4], 2);
    const e = firstErr(c, s, l, p, f);
    if (e) return e;
    let value = c as number;
    let dep = 0;
    for (let i = 1; i <= (p as number); i++) {
      dep = Math.min(value * ((f as number) / (l as number)), Math.max(0, value - (s as number)));
      value -= dep;
    }
    return dep;
  },
  DB: (args, ctx) => {
    const [c, s, l, p] = args.slice(0, 4).map((a) => argNum(ctx, a));
    const m = optNum(ctx, args[4], 12);
    const e = firstErr(c, s, l, p, m);
    if (e) return e;
    const rate = roundTo(1 - ((s as number) / (c as number)) ** (1 / (l as number)), 3, "round");
    let value = c as number;
    let dep = 0;
    for (let i = 1; i <= (p as number); i++) {
      dep = i === 1 ? (value * rate * (m as number)) / 12 : i === (l as number) + 1 ? (value * rate * (12 - (m as number))) / 12 : value * rate;
      value -= dep;
    }
    return dep;
  },
  EFFECT: (args, ctx) => {
    const [r, n] = args.map((a) => argNum(ctx, a));
    const e = firstErr(r, n);
    if (e) return e;
    const N = Math.trunc(n as number);
    return N < 1 || (r as number) <= 0 ? ERR.num : (1 + (r as number) / N) ** N - 1;
  },
  NOMINAL: (args, ctx) => {
    const [r, n] = args.map((a) => argNum(ctx, a));
    const e = firstErr(r, n);
    if (e) return e;
    const N = Math.trunc(n as number);
    return N < 1 || (r as number) <= 0 ? ERR.num : N * ((1 + (r as number)) ** (1 / N) - 1);
  },
} as Record<string, Fn>);

function textSplitAt(args: Node[], ctx: Ctx, before: boolean): Val {
  const t = toText(ctx.scalar(args[0]));
  const d = toText(ctx.scalar(args[1]));
  const n = optNum(ctx, args[2], 1);
  if (isErr(n)) return n;
  const nocase = args[3] ? toNum(ctx.scalar(args[3])) === 1 : false;
  if (!d) return before ? "" : t;
  const hay = nocase ? t.toLowerCase() : t;
  const needle = nocase ? d.toLowerCase() : d;
  const k = Math.trunc(n);
  let at = -1;
  if (k > 0) {
    let from = 0;
    for (let i = 0; i < k; i++) {
      at = hay.indexOf(needle, from);
      if (at < 0) break;
      from = at + needle.length;
    }
  } else if (k < 0) {
    let from = hay.length;
    for (let i = 0; i < -k; i++) {
      at = hay.lastIndexOf(needle, from);
      if (at < 0) break;
      from = at - 1;
    }
  } else return ERR.value;
  if (at < 0) return args[5] && args[5].k !== "missing" ? ctx.scalar(args[5]) : ERR.na;
  return before ? t.slice(0, at) : t.slice(at + d.length);
}

// LET: 이름 = 값 쌍들을 두고 마지막 식을 계산한다
FUNCTIONS.LET = (args, ctx) => {
  if (args.length < 3 || args.length % 2 === 0) return ERR.value;
  const saved = ctx.locals;
  const locals = new Map(saved ?? []);
  ctx.locals = locals;
  try {
    for (let i = 0; i + 1 < args.length; i += 2) {
      const n = args[i];
      if (n.k !== "name") return ERR.value;
      locals.set(n.v.toLowerCase(), ctx.eval(args[i + 1]));
    }
    return ctx.eval(args[args.length - 1]);
  } finally {
    ctx.locals = saved;
  }
};

function lookupTable(args: Node[], ctx: Ctx, horizontal: boolean): Val {
  const key = ctx.scalar(args[0]);
  if (isErr(key)) return key;
  const g = ctx.grid(args[1]);
  const idx = toNum(ctx.scalar(args[2]));
  if (isErr(g)) return g;
  if (isErr(idx)) return idx;
  const approx = args[3] && args[3].k !== "missing" ? toBool(ctx.scalar(args[3])) : true;
  if (isErr(approx)) return approx;
  const keys = horizontal ? g[0] ?? [] : g.map((r) => r[0]);
  const i = lookupIndex(keys, key, approx ? 1 : 0);
  if (i < 0) return ERR.na;
  const k = Math.trunc(idx);
  if (k < 1) return ERR.value;
  const v = horizontal ? g[k - 1]?.[i] : g[i]?.[k - 1];
  return v === undefined ? ERR.ref : v;
}

// ───────── 바깥 진입점 ─────────

const parsed = new Map<string, Node | Error>();

/** 수식 글을 식 나무로 (캐시) */
export function parseFormula(src: string): Node {
  let n = parsed.get(src);
  if (!n) {
    try {
      n = parse(src);
    } catch (e) {
      n = e instanceof Error ? e : new Error(String(e));
    }
    if (parsed.size > 50000) parsed.clear();
    parsed.set(src, n);
  }
  if (n instanceof Error) throw n;
  return n;
}

/** 수식 하나를 계산한다 (배열 결과는 그대로: 동적 배열 넘침용) */
export function evaluateVal(formula: string, host: EvalHost, sheet: number, row: number, col: number): Val {
  const node = parseFormula(formula);
  const ctx = new Ctx(host, sheet, row, col);
  const v = ctx.eval(node);
  // 범위 하나만 쓴 수식(=A1:A3)은 넘치게, 그 밖의 범위 참조 결과도 행렬 그대로
  return v;
}

/** 수식 하나를 계산한다. 배열 결과는 첫 값. */
export function evaluate(formula: string, host: EvalHost, sheet: number, row: number, col: number): Scalar {
  const node = parseFormula(formula);
  const ctx = new Ctx(host, sheet, row, col);
  const v = ctx.eval(node);
  if (isMatrix(v)) return implicit(v, node, ctx);
  return v;
}

/** 식 나무 한 조각을 계산한다 (수식 계산 대화 상자: 한 단계씩) */
export function evaluateNode(node: Node, host: EvalHost, sheet: number, row: number, col: number): Val {
  return new Ctx(host, sheet, row, col).eval(node);
}
