/** VBA 소스 → 구문 트리 (모듈 · 프로시저 · 문 · 식). 대소문자를 가리지 않는다 */

export type Tok =
  | { t: "id"; v: string; k: string; line: number }
  | { t: "num"; v: number; line: number }
  | { t: "str"; v: string; line: number }
  | { t: "date"; v: number; line: number }
  | { t: "op"; v: string; line: number }
  | { t: "nl"; line: number };

export class VbaSyntaxError extends Error {
  constructor(
    message: string,
    readonly line: number,
  ) {
    super(message);
  }
}

const EPOCH = Date.UTC(1899, 11, 30);

/** #1/15/2024# · #2024-01-15 10:30# → 일련번호 */
function dateLiteral(text: string): number {
  const t = text.trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:\s+(.*))?$/.exec(t);
  let y = 1899;
  let mo = 12;
  let d = 30;
  let time = "";
  if (m) [y, mo, d, time] = [Number(m[1]), Number(m[2]), Number(m[3]), m[4] ?? ""];
  else if ((m = /^(\d{1,2})\/(\d{1,2})\/(\d{2,4})(?:\s+(.*))?$/.exec(t))) [mo, d, y, time] = [Number(m[1]), Number(m[2]), Number(m[3]) < 100 ? 2000 + Number(m[3]) : Number(m[3]), m[4] ?? ""];
  else time = t;
  let serial = Math.round((Date.UTC(y, mo - 1, d) - EPOCH) / 86400000);
  const tm = /^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?$/i.exec(time.trim());
  if (tm) {
    let h = Number(tm[1]) % (tm[4] ? 12 : 24);
    if (tm[4]?.toUpperCase() === "PM") h += 12;
    serial += (h * 3600 + Number(tm[2]) * 60 + Number(tm[3] ?? 0)) / 86400;
  }
  return serial;
}

export function lex(src: string): Tok[] {
  const out: Tok[] = [];
  // 줄 잇기 ( _ 줄바꿈) 는 줄 번호를 지키려고 공백으로
  const lines = src.replace(/\r\n?/g, "\n").split("\n");
  let line = 0;
  let pending = "";
  let pendingLine = 0;
  const flush = (text: string, ln: number) => {
    let i = 0;
    const n = text.length;
    const startCount = out.length;
    while (i < n) {
      const ch = text[i];
      if (ch === " " || ch === "\t") {
        i++;
        continue;
      }
      if (ch === "'") break;
      if (ch === '"') {
        let j = i + 1;
        let s = "";
        while (j < n) {
          if (text[j] === '"') {
            if (text[j + 1] === '"') {
              s += '"';
              j += 2;
              continue;
            }
            break;
          }
          s += text[j++];
        }
        out.push({ t: "str", v: s, line: ln });
        i = j + 1;
        continue;
      }
      if (ch === "#" && out.length > startCount && /[=(,<>+\-*/&]$|^(?:to|then|and|or|not|is)$/i.test(lastText(out))) {
        const j = text.indexOf("#", i + 1);
        if (j > i) {
          out.push({ t: "date", v: dateLiteral(text.slice(i + 1, j)), line: ln });
          i = j + 1;
          continue;
        }
      }
      if (/[0-9]/.test(ch) || (ch === "." && /[0-9]/.test(text[i + 1] ?? ""))) {
        const m = /^(\d*\.?\d+(?:[eE][+-]?\d+)?|\d+\.)[%&!#@^]?/.exec(text.slice(i))!;
        out.push({ t: "num", v: parseFloat(m[1]), line: ln });
        i += m[0].length;
        continue;
      }
      if (ch === "&" && /[hHoO]/.test(text[i + 1] ?? "")) {
        const m = /^&([hH][0-9a-fA-F]+|[oO][0-7]+)&?/.exec(text.slice(i));
        if (m) {
          const body = m[1];
          let v = parseInt(body.slice(1), body[0].toLowerCase() === "h" ? 16 : 8);
          // &HFFFF 같은 16비트 값은 음수 (& 접미사가 없을 때)
          if (!m[0].endsWith("&") && body.length <= 5 && v > 0x7fff && v <= 0xffff) v -= 0x10000;
          out.push({ t: "num", v, line: ln });
          i += m[0].length;
          continue;
        }
      }
      if (/[A-Za-z_À-￿]/.test(ch)) {
        const m = /^[A-Za-z_À-￿][A-Za-z0-9_À-￿]*/.exec(text.slice(i))!;
        let word = m[0];
        i += word.length;
        // 형식 접미사 (Left$ · count%)
        if (/[$%&!#@]/.test(text[i] ?? "") && !/[A-Za-z0-9_]/.test(text[i + 1] ?? "")) {
          if (!(text[i] === "!" && /[A-Za-z_\[]/.test(text[i + 1] ?? ""))) i++;
        }
        if (word.toLowerCase() === "rem" && (out.length === startCount || out[out.length - 1].t === "op" && (out[out.length - 1] as { v: string }).v === ":")) break;
        // [A1] 같은 대괄호 이름은 아래에서
        out.push({ t: "id", v: word, k: word.toLowerCase(), line: ln });
        word = "";
        continue;
      }
      if (ch === "[") {
        const j = text.indexOf("]", i);
        const body = j > i ? text.slice(i + 1, j) : text.slice(i + 1);
        out.push({ t: "id", v: `[${body}]`, k: `[${body.toLowerCase()}]`, line: ln });
        i = j > i ? j + 1 : n;
        continue;
      }
      const two = text.slice(i, i + 2);
      if (["<=", ">=", "<>", ":=", "=<", "=>"].includes(two)) {
        out.push({ t: "op", v: two === "=<" ? "<=" : two === "=>" ? ">=" : two, line: ln });
        i += 2;
        continue;
      }
      if ("=<>+-*/\\^&(),.:;!".includes(ch)) {
        out.push({ t: "op", v: ch, line: ln });
        i++;
        continue;
      }
      i++;
    }
    out.push({ t: "nl", line: ln });
  };
  for (const raw of lines) {
    line++;
    // 줄 끝 " _" 는 다음 줄과 잇는다 (글 · 주석 안이 아니면)
    const cont = /(^|[ \t])_[ \t]*$/.test(stripComment(raw));
    if (cont) {
      if (!pending) pendingLine = line;
      pending += stripComment(raw).replace(/_[ \t]*$/, " ");
      continue;
    }
    if (pending) {
      flush(pending + raw, pendingLine);
      pending = "";
    } else flush(raw, line);
  }
  if (pending) flush(pending, pendingLine);
  return out;
}

function lastText(out: Tok[]): string {
  const t = out[out.length - 1];
  return t.t === "op" ? t.v : t.t === "id" ? t.v : "x";
}

/** 주석 (' 뒤) 을 뗀 줄 (따옴표 안 ' 는 둔다) */
function stripComment(line: string): string {
  let q = false;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '"') q = !q;
    else if (line[i] === "'" && !q) return line.slice(0, i);
  }
  return line;
}

// ───────── 구문 트리 ─────────

export type Expr =
  | { k: "lit"; v: unknown }
  | { k: "id"; name: string }
  | { k: "member"; obj: Expr | null; name: string }
  | { k: "call"; fn: Expr; args: Arg[] }
  | { k: "bin"; op: string; a: Expr; b: Expr }
  | { k: "un"; op: string; a: Expr }
  | { k: "new"; cls: string }
  | { k: "typeof"; e: Expr; cls: string }
  | { k: "paren"; e: Expr };

export interface Arg {
  e?: Expr;
  name?: string;
}

export interface DimItem {
  name: string;
  bounds?: [Expr | null, Expr][];
  /** Dim a() 처럼 크기 없는 배열 */
  array?: boolean;
  isNew?: string;
  type?: string;
}

export type CaseTest = { k: "val"; e: Expr } | { k: "range"; a: Expr; b: Expr } | { k: "is"; op: string; e: Expr };

export type Stmt = { line: number } & (
  | { k: "dim"; items: DimItem[]; isStatic?: boolean }
  | { k: "redim"; preserve: boolean; items: { target: Expr; bounds: [Expr | null, Expr][] }[] }
  | { k: "const"; items: { name: string; value: Expr }[] }
  | { k: "assign"; target: Expr; value: Expr; set: boolean }
  | { k: "call"; expr: Expr; args?: Arg[] }
  | { k: "if"; branches: { cond: Expr; body: Stmt[] }[]; else?: Stmt[] }
  | { k: "select"; expr: Expr; cases: { tests: CaseTest[]; body: Stmt[] }[]; else?: Stmt[] }
  | { k: "for"; v: Expr; from: Expr; to: Expr; step?: Expr; body: Stmt[] }
  | { k: "foreach"; v: Expr; coll: Expr; body: Stmt[] }
  | { k: "do"; pre?: { until: boolean; cond: Expr }; post?: { until: boolean; cond: Expr }; body: Stmt[] }
  | { k: "while"; cond: Expr; body: Stmt[] }
  | { k: "with"; obj: Expr; body: Stmt[] }
  | { k: "exit"; what: string }
  | { k: "onerror"; mode: "next" | "zero" | "goto"; label?: string }
  | { k: "goto"; label: string }
  | { k: "label"; name: string }
  | { k: "resume"; next: boolean; label?: string }
  | { k: "erase"; names: string[] }
  | { k: "end" }
  | { k: "print"; items: { e: Expr; sep: string }[] }
);

export interface Param {
  name: string;
  byVal: boolean;
  optional: boolean;
  def?: Expr;
  paramArray: boolean;
  array: boolean;
}

export interface Proc {
  name: string;
  kind: "sub" | "function" | "get" | "let" | "set";
  params: Param[];
  body: Stmt[];
  isPublic: boolean;
  line: number;
}

export interface Module {
  name: string;
  procs: Proc[];
  decls: Stmt[];
  explicit: boolean;
  compareText: boolean;
  base: number;
}

const BLOCK_END = new Set(["else", "elseif", "next", "loop", "wend", "case"]);

class Parser {
  private i = 0;
  constructor(private toks: Tok[]) {}

  private peek(o = 0): Tok {
    return this.toks[Math.min(this.i + o, this.toks.length - 1)] ?? { t: "nl", line: 0 };
  }
  private line(): number {
    return this.peek().line;
  }
  private next(): Tok {
    return this.toks[this.i++] ?? { t: "nl", line: 0 };
  }
  private isKw(k: string, o = 0): boolean {
    const t = this.peek(o);
    return t.t === "id" && t.k === k;
  }
  private isOp(v: string, o = 0): boolean {
    const t = this.peek(o);
    return t.t === "op" && t.v === v;
  }
  private eatKw(k: string): boolean {
    if (this.isKw(k)) {
      this.i++;
      return true;
    }
    return false;
  }
  private eatOp(v: string): boolean {
    if (this.isOp(v)) {
      this.i++;
      return true;
    }
    return false;
  }
  private expectKw(k: string) {
    if (!this.eatKw(k)) this.fail(`'${k}' 이(가) 있어야 합니다`);
  }
  private expectOp(v: string) {
    if (!this.eatOp(v)) this.fail(`'${v}' 이(가) 있어야 합니다`);
  }
  private fail(msg: string): never {
    throw new VbaSyntaxError(`컴파일 오류: ${msg}`, this.line());
  }
  private atEnd(): boolean {
    return this.i >= this.toks.length;
  }
  /** 문 끝 (줄바꿈 · : · Else) */
  private endOfStmt(): boolean {
    const t = this.peek();
    return this.atEnd() || t.t === "nl" || (t.t === "op" && t.v === ":") || (t.t === "id" && t.k === "else");
  }
  private skipNl() {
    while (!this.atEnd() && (this.peek().t === "nl" || this.isOp(":"))) this.i++;
  }
  private ident(): string {
    const t = this.next();
    if (t.t !== "id") this.fail("이름이 있어야 합니다");
    return t.v;
  }

  module(name: string): Module {
    const mod: Module = { name, procs: [], decls: [], explicit: false, compareText: false, base: 0 };
    this.skipNl();
    while (!this.atEnd()) {
      if (this.isKw("option")) {
        this.i++;
        if (this.eatKw("explicit")) mod.explicit = true;
        else if (this.eatKw("compare")) mod.compareText = this.eatKw("text") || (this.next(), false);
        else if (this.eatKw("base")) mod.base = (this.next() as { v: number }).v;
        else this.skipLine();
      } else if (this.isKw("attribute") || this.isKw("declare") || this.isKw("deftype") || (this.isKw("private") && this.isKw("declare", 1)) || (this.isKw("public") && this.isKw("declare", 1))) {
        this.skipLine();
      } else if (this.isKw("type") || ((this.isKw("private") || this.isKw("public")) && this.isKw("type", 1))) {
        // 사용자 정의 형식: 건너뛴다 (변수는 Variant 로)
        while (!this.atEnd() && !(this.isKw("end") && this.isKw("type", 1))) this.i++;
        this.skipLine();
      } else if (this.isKw("enum") || ((this.isKw("private") || this.isKw("public")) && this.isKw("enum", 1))) {
        if (!this.isKw("enum")) this.i++;
        this.i++;
        this.ident();
        this.skipNl();
        let v = 0;
        const items: { name: string; value: Expr }[] = [];
        while (!this.atEnd() && !(this.isKw("end") && this.isKw("enum", 1))) {
          const n = this.ident();
          let value: Expr = { k: "lit", v };
          if (this.eatOp("=")) {
            value = this.expr();
            if (value.k === "lit" && typeof value.v === "number") v = value.v;
          }
          items.push({ name: n, value });
          v++;
          this.skipNl();
        }
        this.skipLine();
        mod.decls.push({ k: "const", items, line: 0 });
      } else {
        const p = this.tryProc();
        if (p) mod.procs.push(p);
        else {
          const st = this.statement();
          if (st) mod.decls.push(st);
        }
      }
      this.skipNl();
    }
    return mod;
  }

  private skipLine() {
    while (!this.atEnd() && this.peek().t !== "nl") this.i++;
  }

  private tryProc(): Proc | null {
    const save = this.i;
    let isPublic = true;
    for (;;) {
      if (this.eatKw("private")) isPublic = false;
      else if (this.eatKw("public") || this.eatKw("friend") || this.eatKw("static")) continue;
      else break;
    }
    let kind: Proc["kind"] | null = null;
    if (this.eatKw("sub")) kind = "sub";
    else if (this.eatKw("function")) kind = "function";
    else if (this.isKw("property")) {
      this.i++;
      kind = this.eatKw("get") ? "get" : this.eatKw("let") ? "let" : this.eatKw("set") ? "set" : null;
    }
    if (!kind) {
      this.i = save;
      return null;
    }
    const line = this.line();
    const name = this.ident();
    const params: Param[] = [];
    if (this.eatOp("(")) {
      while (!this.isOp(")") && !this.atEnd()) {
        const p: Param = { name: "", byVal: false, optional: false, paramArray: false, array: false };
        for (;;) {
          if (this.eatKw("optional")) p.optional = true;
          else if (this.eatKw("byval")) p.byVal = true;
          else if (this.eatKw("byref")) p.byVal = false;
          else if (this.eatKw("paramarray")) p.paramArray = true;
          else break;
        }
        p.name = this.ident();
        if (this.eatOp("(")) {
          this.expectOp(")");
          p.array = true;
        }
        if (this.eatKw("as")) this.typeName();
        if (this.eatOp("=")) p.def = this.expr();
        params.push(p);
        if (!this.eatOp(",")) break;
      }
      this.expectOp(")");
    }
    if (this.eatKw("as")) this.typeName();
    const body = this.block(new Set([kind === "sub" ? "sub" : kind === "function" ? "function" : "property"]));
    this.expectKw("end");
    this.next();
    return { name, kind, params, body, isPublic, line };
  }

  private typeName(): string {
    if (this.eatKw("new")) return this.ident();
    let n = this.ident();
    while (this.eatOp(".")) n += "." + this.ident();
    if (this.eatOp("*")) this.next();
    return n;
  }

  /** End X 까지 문들 */
  private block(ends: Set<string>): Stmt[] {
    const out: Stmt[] = [];
    for (;;) {
      this.skipNl();
      if (this.atEnd()) this.fail("블록이 끝나지 않았습니다");
      const t = this.peek();
      if (t.t === "id") {
        // "End If" 처럼 End 다음 낱말, 또는 Else · Case · Next · Loop · Wend 그대로
        if (t.k === "end" && this.peek(1).t === "id" && ends.has((this.peek(1) as { k: string }).k)) return out;
        if (BLOCK_END.has(t.k) && ends.has(t.k)) return out;
      }
      const st = this.statement();
      if (st) out.push(st);
    }
  }

  private statement(): Stmt | null {
    const line = this.line();
    const t = this.peek();
    // 줄 이름표 (Label:) · 줄 번호
    if (t.t === "num" && this.peek(1).t !== "op") {
      this.i++;
      return { k: "label", name: String(t.v), line };
    }
    if (t.t === "id" && this.isOp(":", 1) && !["else", "end"].includes(t.k)) {
      this.i += 2;
      return { k: "label", name: t.k, line };
    }
    if (t.t !== "id" && !(t.t === "op" && t.v === ".")) {
      if (t.t === "op" && t.v === ":") {
        this.i++;
        return null;
      }
      this.fail("문이 올바르지 않습니다");
    }
    const k = t.t === "id" ? t.k : ".";
    switch (k) {
      case "dim":
      case "private":
      case "public":
      case "global":
      case "static": {
        this.i++;
        const isStatic = k === "static";
        if (k !== "dim") this.eatKw("dim");
        if (this.isKw("const")) return this.statement();
        if (this.eatKw("withevents")) void 0;
        return { k: "dim", items: this.dimItems(), isStatic, line };
      }
      case "const": {
        this.i++;
        const items: { name: string; value: Expr }[] = [];
        do {
          const name = this.ident();
          if (this.eatKw("as")) this.typeName();
          this.expectOp("=");
          items.push({ name, value: this.expr() });
        } while (this.eatOp(","));
        return { k: "const", items, line };
      }
      case "redim": {
        this.i++;
        const preserve = this.eatKw("preserve");
        const items: { target: Expr; bounds: [Expr | null, Expr][] }[] = [];
        do {
          const name = this.ident();
          this.expectOp("(");
          const bounds = this.bounds();
          this.expectOp(")");
          if (this.eatKw("as")) this.typeName();
          items.push({ target: { k: "id", name }, bounds });
        } while (this.eatOp(","));
        return { k: "redim", preserve, items, line };
      }
      case "set": {
        this.i++;
        const target = this.postfix();
        this.expectOp("=");
        return { k: "assign", target, value: this.expr(), set: true, line };
      }
      case "let": {
        this.i++;
        const target = this.postfix();
        this.expectOp("=");
        return { k: "assign", target, value: this.expr(), set: false, line };
      }
      case "call": {
        this.i++;
        return { k: "call", expr: this.postfix(), line };
      }
      case "if":
        return this.ifStmt();
      case "select": {
        this.i++;
        this.expectKw("case");
        const expr = this.expr();
        const cases: { tests: CaseTest[]; body: Stmt[] }[] = [];
        let els: Stmt[] | undefined;
        this.skipNl();
        while (this.eatKw("case")) {
          if (this.eatKw("else")) {
            els = this.block(new Set(["case", "select"]));
            continue;
          }
          const tests: CaseTest[] = [];
          do {
            if (this.eatKw("is")) {
              const op = (this.next() as { v: string }).v;
              tests.push({ k: "is", op, e: this.expr() });
            } else {
              const a = this.expr();
              if (this.eatKw("to")) tests.push({ k: "range", a, b: this.expr() });
              else tests.push({ k: "val", e: a });
            }
          } while (this.eatOp(","));
          cases.push({ tests, body: this.block(new Set(["case", "select"])) });
        }
        this.expectKw("end");
        this.expectKw("select");
        return { k: "select", expr, cases, else: els, line };
      }
      case "for": {
        this.i++;
        if (this.eatKw("each")) {
          const v = this.postfix();
          this.expectKw("in");
          const coll = this.expr();
          const body = this.block(new Set(["next"]));
          this.expectKw("next");
          if (!this.endOfStmt()) this.postfix();
          return { k: "foreach", v, coll, body, line };
        }
        const v = this.postfix();
        this.expectOp("=");
        const from = this.expr();
        this.expectKw("to");
        const to = this.expr();
        const step = this.eatKw("step") ? this.expr() : undefined;
        const body = this.block(new Set(["next"]));
        this.expectKw("next");
        // Next i, j 처럼 여러 개를 한 번에 닫는 경우
        if (!this.endOfStmt()) {
          this.postfix();
          if (this.eatOp(",")) {
            // 바깥 For 가 닫힐 차례: 토큰을 되돌려 "Next j" 로 보이게
            this.i--;
            this.toks[this.i] = { t: "id", v: "Next", k: "next", line: this.line() };
          }
        }
        return { k: "for", v, from, to, step, body, line };
      }
      case "do": {
        this.i++;
        let pre: { until: boolean; cond: Expr } | undefined;
        if (this.isKw("while") || this.isKw("until")) {
          const until = (this.next() as { k: string }).k === "until";
          pre = { until, cond: this.expr() };
        }
        const body = this.block(new Set(["loop"]));
        this.expectKw("loop");
        let post: { until: boolean; cond: Expr } | undefined;
        if (this.isKw("while") || this.isKw("until")) {
          const until = (this.next() as { k: string }).k === "until";
          post = { until, cond: this.expr() };
        }
        return { k: "do", pre, post, body, line };
      }
      case "while": {
        this.i++;
        const cond = this.expr();
        const body = this.block(new Set(["wend"]));
        this.expectKw("wend");
        return { k: "while", cond, body, line };
      }
      case "with": {
        this.i++;
        const obj = this.expr();
        const body = this.block(new Set(["with"]));
        this.expectKw("end");
        this.expectKw("with");
        return { k: "with", obj, body, line };
      }
      case "exit": {
        this.i++;
        return { k: "exit", what: (this.next() as { k: string }).k, line };
      }
      case "on": {
        if (this.isKw("error", 1)) {
          this.i += 2;
          if (this.eatKw("resume")) {
            this.expectKw("next");
            return { k: "onerror", mode: "next", line };
          }
          this.expectKw("goto");
          const tk = this.next();
          if (tk.t === "num" && tk.v === 0) return { k: "onerror", mode: "zero", line };
          if (tk.t === "op" && tk.v === "-") {
            this.next();
            return { k: "onerror", mode: "zero", line };
          }
          return { k: "onerror", mode: "goto", label: tk.t === "id" ? tk.k : String((tk as { v: unknown }).v), line };
        }
        break;
      }
      case "goto": {
        this.i++;
        const tk = this.next();
        return { k: "goto", label: tk.t === "id" ? tk.k : String((tk as { v: unknown }).v), line };
      }
      case "resume": {
        this.i++;
        if (this.eatKw("next")) return { k: "resume", next: true, line };
        if (this.endOfStmt()) return { k: "resume", next: false, line };
        const tk = this.next();
        return { k: "resume", next: false, label: tk.t === "id" ? tk.k : String((tk as { v: unknown }).v), line };
      }
      case "erase": {
        this.i++;
        const names: string[] = [];
        do names.push(this.ident().toLowerCase());
        while (this.eatOp(","));
        return { k: "erase", names, line };
      }
      case "end": {
        if (this.peek(1).t === "nl" || this.isOp(":", 1) || this.atEnd()) {
          this.i++;
          return { k: "end", line };
        }
        break;
      }
      case "debug": {
        if (this.isOp(".", 1) && this.isKw("print", 2)) {
          this.i += 3;
          return this.printItems(line);
        }
        if (this.isOp(".", 1) && this.isKw("assert", 2)) {
          this.i += 3;
          this.expr();
          return null;
        }
        break;
      }
      case "option":
        this.skipLine();
        return null;
    }
    // 대입 또는 호출
    const target = this.postfix();
    if (this.eatOp("=")) return { k: "assign", target, value: this.expr(), set: false, line };
    if (this.endOfStmt()) return { k: "call", expr: target, line };
    return { k: "call", expr: target, args: this.args(false), line };
  }

  private printItems(line: number): Stmt {
    const items: { e: Expr; sep: string }[] = [];
    while (!this.endOfStmt()) {
      const e = this.expr();
      let sep = "";
      if (this.eatOp(";")) sep = ";";
      else if (this.eatOp(",")) sep = ",";
      items.push({ e, sep });
    }
    return { k: "print", items, line };
  }

  private ifStmt(): Stmt {
    const line = this.line();
    this.expectKw("if");
    const cond = this.expr();
    this.expectKw("then");
    // 한 줄 If
    if (this.peek().t !== "nl" && !this.atEnd()) {
      const body = this.inlineStmts();
      let els: Stmt[] | undefined;
      if (this.eatKw("else")) els = this.inlineStmts();
      if (this.isKw("end") && this.isKw("if", 1)) this.i += 2;
      return { k: "if", branches: [{ cond, body }], else: els, line };
    }
    const branches = [{ cond, body: this.block(new Set(["else", "elseif", "if"])) }];
    let els: Stmt[] | undefined;
    for (;;) {
      if (this.eatKw("elseif")) {
        const c = this.expr();
        this.expectKw("then");
        branches.push({ cond: c, body: this.block(new Set(["else", "elseif", "if"])) });
      } else if (this.eatKw("else")) {
        if (this.isKw("if")) {
          // "Else If" 를 한 줄에 이어 쓴 경우는 Else 안의 If
          els = [this.ifStmt()];
          if (!(this.isKw("end") && this.isKw("if", 1))) els = [...els, ...this.block(new Set(["if"]))];
        } else els = this.block(new Set(["if"]));
      } else break;
    }
    this.expectKw("end");
    this.expectKw("if");
    return { k: "if", branches, else: els, line };
  }

  private inlineStmts(): Stmt[] {
    const out: Stmt[] = [];
    for (;;) {
      if (this.peek().t === "nl" || this.atEnd() || this.isKw("else")) break;
      if (this.eatOp(":")) continue;
      if (this.isKw("end") && this.isKw("if", 1)) break;
      const st = this.statement();
      if (st) out.push(st);
    }
    return out;
  }

  private dimItems(): DimItem[] {
    const items: DimItem[] = [];
    do {
      const name = this.ident();
      const item: DimItem = { name };
      if (this.eatOp("(")) {
        if (this.isOp(")")) item.array = true;
        else item.bounds = this.bounds();
        this.expectOp(")");
      }
      if (this.eatKw("as")) {
        if (this.eatKw("new")) item.isNew = this.typeName();
        else item.type = this.typeName().toLowerCase();
      }
      items.push(item);
    } while (this.eatOp(","));
    return items;
  }

  private bounds(): [Expr | null, Expr][] {
    const out: [Expr | null, Expr][] = [];
    do {
      const a = this.expr();
      if (this.eatKw("to")) out.push([a, this.expr()]);
      else out.push([null, a]);
    } while (this.eatOp(","));
    return out;
  }

  /** 인수 목록 (괄호 안이면 inParen). 빈 인수 · 이름 있는 인수(x:=1) */
  private args(inParen: boolean): Arg[] {
    const out: Arg[] = [];
    if (inParen && this.isOp(")")) return out;
    for (;;) {
      if (this.isOp(",")) {
        out.push({});
        this.i++;
        continue;
      }
      if (inParen ? this.isOp(")") : this.endOfStmt()) {
        if (out.length) out.push({});
        break;
      }
      let name: string | undefined;
      if (this.peek().t === "id" && this.isOp(":=", 1)) {
        name = (this.next() as { k: string }).k;
        this.i++;
      }
      if (this.eatKw("byval")) void 0;
      out.push({ e: this.expr(), name });
      if (!this.eatOp(",")) break;
    }
    return out;
  }

  // 식: 우선순위 낮은 것부터
  expr(): Expr {
    return this.binary(0);
  }

  private static LEVELS: string[][] = [["imp"], ["eqv"], ["xor"], ["or"], ["and"]];

  private binary(level: number): Expr {
    if (level < Parser.LEVELS.length) {
      let a = this.binary(level + 1);
      while (Parser.LEVELS[level].some((k) => this.isKw(k))) {
        const op = (this.next() as { k: string }).k;
        a = { k: "bin", op, a, b: this.binary(level + 1) };
      }
      return a;
    }
    return this.notExpr();
  }

  private notExpr(): Expr {
    if (this.eatKw("not")) return { k: "un", op: "not", a: this.notExpr() };
    return this.compare();
  }

  private compare(): Expr {
    let a = this.concat();
    for (;;) {
      const t = this.peek();
      if (t.t === "op" && ["=", "<>", "<", ">", "<=", ">="].includes(t.v)) {
        this.i++;
        a = { k: "bin", op: t.v, a, b: this.concat() };
      } else if (t.t === "id" && (t.k === "like" || t.k === "is")) {
        this.i++;
        a = { k: "bin", op: t.k, a, b: this.concat() };
      } else return a;
    }
  }

  private concat(): Expr {
    let a = this.additive();
    while (this.isOp("&")) {
      this.i++;
      a = { k: "bin", op: "&", a, b: this.additive() };
    }
    return a;
  }

  private additive(): Expr {
    let a = this.modulo();
    while (this.isOp("+") || this.isOp("-")) {
      const op = (this.next() as { v: string }).v;
      a = { k: "bin", op, a, b: this.modulo() };
    }
    return a;
  }

  private modulo(): Expr {
    let a = this.intdiv();
    while (this.isKw("mod")) {
      this.i++;
      a = { k: "bin", op: "mod", a, b: this.intdiv() };
    }
    return a;
  }

  private intdiv(): Expr {
    let a = this.mul();
    while (this.isOp("\\")) {
      this.i++;
      a = { k: "bin", op: "\\", a, b: this.mul() };
    }
    return a;
  }

  private mul(): Expr {
    let a = this.unary();
    while (this.isOp("*") || this.isOp("/")) {
      const op = (this.next() as { v: string }).v;
      a = { k: "bin", op, a, b: this.unary() };
    }
    return a;
  }

  private unary(): Expr {
    if (this.eatOp("-")) return { k: "un", op: "-", a: this.unary() };
    if (this.eatOp("+")) return this.unary();
    return this.power();
  }

  private power(): Expr {
    let a = this.postfix();
    while (this.isOp("^")) {
      this.i++;
      const b = this.isOp("-") ? (this.i++, { k: "un" as const, op: "-", a: this.postfix() }) : this.postfix();
      a = { k: "bin", op: "^", a, b };
    }
    return a;
  }

  postfix(): Expr {
    let e = this.primary();
    for (;;) {
      if (this.isOp("(")) {
        this.i++;
        const args = this.args(true);
        this.expectOp(")");
        e = { k: "call", fn: e, args };
      } else if (this.isOp(".") && this.peek(1).t === "id") {
        this.i++;
        e = { k: "member", obj: e, name: (this.next() as { v: string }).v };
      } else if (this.isOp("!") && this.peek(1).t === "id") {
        this.i++;
        const key = (this.next() as { v: string }).v;
        e = { k: "call", fn: e, args: [{ e: { k: "lit", v: key } }] };
      } else return e;
    }
  }

  private primary(): Expr {
    const t = this.next();
    switch (t.t) {
      case "num":
        return { k: "lit", v: t.v };
      case "str":
        return { k: "lit", v: t.v };
      case "date":
        return { k: "lit", v: { date: t.v } };
      case "op":
        if (t.v === "(") {
          const e = this.expr();
          this.expectOp(")");
          return { k: "paren", e };
        }
        if (t.v === "." && this.peek().t === "id") return { k: "member", obj: null, name: (this.next() as { v: string }).v };
        if (t.v === "-") return { k: "un", op: "-", a: this.unary() };
        this.i--;
        return this.fail(`'${t.v}' 을(를) 여기에 쓸 수 없습니다`);
      case "id":
        switch (t.k) {
          case "true":
            return { k: "lit", v: true };
          case "false":
            return { k: "lit", v: false };
          case "nothing":
            return { k: "lit", v: null };
          case "empty":
            return { k: "lit", v: undefined };
          case "null":
            return { k: "lit", v: { null: true } };
          case "new":
            return { k: "new", cls: this.typeName() };
          case "typeof": {
            const e = this.postfix();
            this.expectKw("is");
            return { k: "typeof", e, cls: this.typeName() };
          }
          case "addressof":
            return { k: "lit", v: this.ident() };
        }
        return { k: "id", name: t.v };
      default:
        this.i--;
        return this.fail("식이 있어야 합니다");
    }
  }
}

export function parseModule(name: string, src: string): Module {
  return new Parser(lex(src)).module(name);
}

/** 식 하나 (직접 실행 창) */
export function parseStatementLine(src: string): Module {
  return new Parser(lex(`Sub __Immediate__()\n${src}\nEnd Sub`)).module("__immediate__");
}
