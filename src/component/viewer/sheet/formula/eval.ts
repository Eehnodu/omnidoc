/**
 * 수식 계산. 셀 값은 호스트(통합 문서)가 넘겨 주고(수식 셀은 호스트가 다시 계산), 여기서는 식 나무를 계산한다.
 * 모르는 함수는 Unsupported를 던진다 — 호스트는 파일에 저장된 값을 그대로 쓴다.
 */
import { dateToSerial, formatNumber, serialToParts } from "../numfmt";
import { Node, parse, RefTok } from "./parse";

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
}

export const isErr = (v: unknown): v is Err => typeof v === "object" && v !== null && "e" in v;
const isMatrix = (v: unknown): v is Matrix => typeof v === "object" && v !== null && "m" in v;

/** 참조가 가리키는 [시트, 행1, 열1, 행2, 열2] */
export interface Area {
  sheet: number;
  r1: number;
  c1: number;
  r2: number;
  c2: number;
}

class Ctx {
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
    if (n.k === "call" && (n.name === "INDEX" || n.name === "OFFSET")) {
      const v = this.refCall(n);
      if (v) return v;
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
      for (let c = a.c1; c <= c2; c++) row.push(this.host.cell(a.sheet, r, c));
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
      case "range": {
        const a = this.area(n);
        return isErr(a) ? a : this.matrix(a);
      }
      case "name": {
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
      const fromRef = a.k === "ref" || a.k === "range" || a.k === "name" || (a.k === "call" && (a.name === "INDEX" || a.name === "OFFSET"));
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
  if (n.k === "range") {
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

const KNOWN_UNSUPPORTED = new Set(["INDIRECT", "GETPIVOTDATA", "CELL", "INFO", "HYPERLINK_DUMMY"]);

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
    if (!kind) return ERR.value;
    if (kind === "COUNTA") return FUNCTIONS.COUNTA(args.slice(1), ctx);
    if (kind === "COUNT") return FUNCTIONS.COUNT(args.slice(1), ctx);
    return agg(kind)(args.slice(1), ctx);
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

/** 수식 하나를 계산한다. 배열 결과는 첫 값. */
export function evaluate(formula: string, host: EvalHost, sheet: number, row: number, col: number): Scalar {
  const node = parseFormula(formula);
  const ctx = new Ctx(host, sheet, row, col);
  const v = ctx.eval(node);
  if (isMatrix(v)) return implicit(v, node, ctx);
  return v;
}
