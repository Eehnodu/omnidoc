/** VBA 실행기: 구문 트리를 직접 실행한다 (Excel 개체는 host 가 준다) */
import { Arg, Expr, Module, parseModule, Proc, Stmt, VbaSyntaxError } from "./parse";
import { Args, bankRound, Collection, dateOf, dateText, Dictionary, MISSING, nowSerial, NULL, numText, Obj, parseDate, scalar, serialOf, toBool, toNum, toStr, typeName, V, VbArray, VbDate, VbErrVal, VbError, vbErr, VbNull } from "./values";

export interface Ui {
  msgbox(text: string, buttons: number, title: string): number;
  inputbox(prompt: string, title: string, def: string): string | null;
  print(line: string): void;
}

/** Excel 쪽 (전역 이름 · 전역 함수 · 서식) */
export interface Host {
  /** ActiveSheet · Range · Cells · Worksheets … 같은 전역 이름 (없으면 MISSING) */
  global(name: string): V;
  /** Range("A1") · Cells(1, 2) · Worksheets("시트") … 같은 전역 호출 (없으면 MISSING) */
  callGlobal(name: string, args: Args): V;
  /** Format 함수 (Excel 표시 형식 엔진) */
  format(v: V, fmt: string): string;
  /** 문서 모듈 (Sheet1 · ThisWorkbook) 을 개체로 */
  documentObject(module: string): Obj | null;
}

class ExitSignal {
  constructor(readonly what: string) {}
}
class GotoSignal {
  constructor(readonly label: string) {}
}
class EndSignal {}

interface Ref {
  v: V;
  /** 고정 크기 배열 · 상수 */
  fixed?: boolean;
  isConst?: boolean;
}

interface Frame {
  proc: Proc | null;
  mod: Module;
  vars: Map<string, Ref>;
  withs: V[];
  onError: "none" | "next" | "goto";
  errLabel?: string;
  /** 오류가 난 뒤 처리기 안 (Resume 할 자리) */
  resumeNext?: () => void;
}

const MAX_STEPS = 20_000_000;

export class VbaRuntime {
  readonly modules: Module[] = [];
  private globals = new Map<string, Ref>();
  /** 모듈 수준 변수 (모듈 이름 → 변수들) */
  private modVars = new Map<string, Map<string, Ref>>();
  private staticVars = new Map<string, Map<string, Ref>>();
  private steps = 0;
  readonly err = new ErrObject();
  depth = 0;

  constructor(
    sources: { name: string; code: string }[],
    private host: Host,
    private ui: Ui,
  ) {
    for (const s of sources) {
      try {
        this.modules.push(parseModule(s.name, s.code));
      } catch (e) {
        if (e instanceof VbaSyntaxError) throw new VbaRunError(e.message, s.name, e.line);
        throw e;
      }
    }
    for (const m of this.modules) {
      const vars = new Map<string, Ref>();
      this.modVars.set(m.name.toLowerCase(), vars);
      const f: Frame = { proc: null, mod: m, vars, withs: [], onError: "none" };
      for (const d of m.decls) this.exec(d, f);
    }
  }

  /** 실행할 수 있는 매크로 (인수 없는 Sub) */
  macros(): { module: string; name: string }[] {
    return this.modules.flatMap((m) => m.procs.filter((p) => p.kind === "sub" && p.params.every((x) => x.optional)).map((p) => ({ module: m.name, name: p.name })));
  }

  findProc(name: string, from?: Module): { proc: Proc; mod: Module } | null {
    const n = name.toLowerCase();
    const dot = n.lastIndexOf(".");
    if (dot > 0) {
      const mod = this.modules.find((m) => m.name.toLowerCase() === n.slice(0, dot));
      const proc = mod?.procs.find((p) => p.name.toLowerCase() === n.slice(dot + 1));
      return mod && proc ? { proc, mod } : null;
    }
    if (from) {
      const proc = from.procs.find((p) => p.name.toLowerCase() === n && p.kind !== "let" && p.kind !== "set");
      if (proc) return { proc, mod: from };
    }
    for (const mod of this.modules) {
      const proc = mod.procs.find((p) => p.name.toLowerCase() === n && p.isPublic && p.kind !== "let" && p.kind !== "set");
      if (proc) return { proc, mod };
    }
    return null;
  }

  /** 매크로 실행 (Sub 이름, 모듈.이름 가능) */
  run(name: string, args: V[] = []): V {
    const found = this.findProc(name);
    if (!found) throw new VbaRunError(`매크로 '${name}' 을(를) 찾을 수 없습니다.`);
    try {
      return this.callProc(found.proc, found.mod, args.map((v) => ({ v })));
    } catch (e) {
      if (e instanceof EndSignal) return undefined;
      throw e;
    }
  }

  // ───────── 프로시저 호출 ─────────

  callProc(proc: Proc, mod: Module, args: Ref[], named?: Map<string, Ref>): V {
    if (++this.depth > 400) throw vbErr(28, "스택 공간이 부족합니다.");
    const vars = new Map<string, Ref>();
    const f: Frame = { proc, mod, vars, withs: [], onError: "none" };
    proc.params.forEach((p, i) => {
      const key = p.name.toLowerCase();
      if (p.paramArray) {
        vars.set(key, { v: VbArray.from(args.slice(i).map((r) => r.v)) });
        return;
      }
      const given = named?.get(key) ?? (args[i] && args[i].v !== MISSING ? args[i] : undefined);
      if (!given) {
        if (!p.optional) throw vbErr(449);
        vars.set(key, { v: p.def ? this.eval(p.def, f) : MISSING });
        return;
      }
      vars.set(key, p.byVal ? { v: copyVal(given.v) } : given);
    });
    if (proc.kind === "function" || proc.kind === "get") vars.set(proc.name.toLowerCase(), { v: undefined });
    // Static 변수
    const sk = `${mod.name}.${proc.name}`.toLowerCase();
    const stat = this.staticVars.get(sk);
    if (stat) for (const [k, r] of stat) vars.set(k, r);
    try {
      this.block(proc.body, f, true);
    } catch (e) {
      if (!(e instanceof ExitSignal)) throw e;
    } finally {
      this.depth--;
    }
    return proc.kind === "function" || proc.kind === "get" ? vars.get(proc.name.toLowerCase())!.v : undefined;
  }

  // ───────── 문 ─────────

  private block(list: Stmt[], f: Frame, top = false) {
    const labels = new Map<string, number>();
    list.forEach((s, i) => s.k === "label" && labels.set(s.name, i));
    for (let i = 0; i < list.length; i++) {
      try {
        this.exec(list[i], f);
      } catch (e) {
        if (e instanceof GotoSignal && labels.has(e.label)) {
          i = labels.get(e.label)!;
          continue;
        }
        if (e instanceof VbError || (e instanceof Error && !(e instanceof VbaRunError) && !(e instanceof ExitSignal))) {
          const err = e instanceof VbError ? e : vbErr(1004, e.message);
          if (f.onError === "next") {
            this.err.set(err);
            continue;
          }
          if (f.onError === "goto" && f.errLabel) {
            this.err.set(err);
            const label = f.errLabel;
            // 처리기 안에서 또 오류가 나면 위로 (Excel 처럼)
            f.onError = "none";
            if (labels.has(label)) {
              const resumeAt = i;
              f.resumeNext = () => {
                throw new GotoSignal(`__resume_${resumeAt}`);
              };
              i = labels.get(label)!;
              continue;
            }
            throw new GotoSignal(label);
          }
          if (err instanceof VbError && !(err as VbError & { line?: number }).line) (err as VbError & { line?: number }).line = list[i].line;
        }
        if (e instanceof GotoSignal && top && e.label.startsWith("__resume_")) {
          i = Number(e.label.slice(9));
          continue;
        }
        throw e;
      }
    }
  }

  private tick(line: number) {
    if (++this.steps > MAX_STEPS) throw new VbaRunError("실행이 너무 오래 걸려 멈췄습니다 (무한 반복인지 확인하세요).", undefined, line);
  }

  private exec(s: Stmt, f: Frame) {
    this.tick(s.line);
    switch (s.k) {
      case "label":
        return;
      case "dim": {
        const target = f.proc ? (s.isStatic ? this.staticStore(f) : f.vars) : f.vars;
        for (const d of s.items) {
          const key = d.name.toLowerCase();
          if (s.isStatic && target.has(key)) {
            f.vars.set(key, target.get(key)!);
            continue;
          }
          let v: V = undefined;
          if (d.bounds) v = VbArray.make(d.bounds.map(([a, b]) => [a ? toNum(this.eval(a, f)) : f.mod.base, toNum(this.eval(b, f))]));
          else if (d.array) v = new VbArray([0], [-1], []);
          else if (d.isNew) v = this.newObject(d.isNew);
          else if (d.type) v = defaultOf(d.type);
          const ref: Ref = { v, fixed: !!d.bounds };
          target.set(key, ref);
          if (s.isStatic) f.vars.set(key, ref);
        }
        return;
      }
      case "const":
        for (const c of s.items) f.vars.set(c.name.toLowerCase(), { v: this.eval(c.value, f), isConst: true });
        return;
      case "redim":
        for (const it of s.items) {
          const name = (it.target as { name: string }).name.toLowerCase();
          const bounds = it.bounds.map(([a, b]) => [a ? toNum(this.eval(a, f)) : f.mod.base, toNum(this.eval(b, f))] as [number, number]);
          const ref = this.lookup(name, f);
          const old = ref?.v;
          const next = s.preserve && old instanceof VbArray ? old.resized(bounds) : VbArray.make(bounds);
          if (ref) ref.v = next;
          else f.vars.set(name, { v: next });
        }
        return;
      case "assign":
        this.assign(s.target, this.eval(s.value, f), s.set, f);
        return;
      case "call": {
        if (s.args) {
          this.callExpr(s.expr, s.args, f, true);
          return;
        }
        if (s.expr.k === "call") this.callExpr(s.expr.fn, s.expr.args, f, true);
        else if (s.expr.k === "paren") this.eval(s.expr.e, f);
        else this.callExpr(s.expr, [], f, true);
        return;
      }
      case "if": {
        for (const b of s.branches)
          if (toBool(this.eval(b.cond, f))) {
            this.block(b.body, f);
            return;
          }
        if (s.else) this.block(s.else, f);
        return;
      }
      case "select": {
        const v = this.eval(s.expr, f);
        for (const c of s.cases) {
          const hit = c.tests.some((t) => {
            if (t.k === "val") return compare(v, this.eval(t.e, f), f.mod.compareText) === 0;
            if (t.k === "range") return compare(v, this.eval(t.a, f), f.mod.compareText) >= 0 && compare(v, this.eval(t.b, f), f.mod.compareText) <= 0;
            const d = compare(v, this.eval(t.e, f), f.mod.compareText);
            return { "=": d === 0, "<>": d !== 0, "<": d < 0, ">": d > 0, "<=": d <= 0, ">=": d >= 0 }[t.op] ?? false;
          });
          if (hit) {
            this.block(c.body, f);
            return;
          }
        }
        if (s.else) this.block(s.else, f);
        return;
      }
      case "for": {
        const from = toNum(this.eval(s.from, f));
        const to = toNum(this.eval(s.to, f));
        const step = s.step ? toNum(this.eval(s.step, f)) : 1;
        this.assign(s.v, from, false, f);
        for (;;) {
          const cur = toNum(this.eval(s.v, f));
          if (step >= 0 ? cur > to : cur < to) break;
          try {
            this.block(s.body, f);
          } catch (e) {
            if (e instanceof ExitSignal && e.what === "for") break;
            throw e;
          }
          this.assign(s.v, toNum(this.eval(s.v, f)) + step, false, f);
          this.tick(s.line);
        }
        return;
      }
      case "foreach": {
        const coll = this.eval(s.coll, f);
        const items = coll instanceof VbArray ? [...coll.data] : coll instanceof Obj ? coll.each() : (() => {
          throw vbErr(424);
        })();
        for (const it of items) {
          this.assign(s.v, it, true, f);
          try {
            this.block(s.body, f);
          } catch (e) {
            if (e instanceof ExitSignal && e.what === "for") break;
            throw e;
          }
        }
        return;
      }
      case "do": {
        for (;;) {
          if (s.pre && toBool(this.eval(s.pre.cond, f)) === s.pre.until) break;
          try {
            this.block(s.body, f);
          } catch (e) {
            if (e instanceof ExitSignal && e.what === "do") break;
            throw e;
          }
          if (s.post && toBool(this.eval(s.post.cond, f)) === s.post.until) break;
          this.tick(s.line);
        }
        return;
      }
      case "while":
        while (toBool(this.eval(s.cond, f))) {
          this.block(s.body, f);
          this.tick(s.line);
        }
        return;
      case "with": {
        f.withs.push(this.eval(s.obj, f));
        try {
          this.block(s.body, f);
        } finally {
          f.withs.pop();
        }
        return;
      }
      case "exit":
        throw new ExitSignal(s.what === "property" || s.what === "function" ? "sub" : s.what);
      case "onerror":
        f.onError = s.mode === "zero" ? "none" : s.mode;
        f.errLabel = s.label;
        if (s.mode === "zero") this.err.clear();
        return;
      case "goto":
        throw new GotoSignal(s.label);
      case "resume":
        this.err.clear();
        if (s.label) throw new GotoSignal(s.label);
        if (s.next && f.resumeNext) {
          const go = f.resumeNext;
          f.resumeNext = undefined;
          f.onError = "goto";
          go();
        }
        return;
      case "erase":
        for (const n of s.names) {
          const ref = this.lookup(n, f);
          if (ref?.v instanceof VbArray) ref.v = ref.fixed ? VbArray.make(ref.v.lb.map((l, i) => [l, (ref.v as VbArray).ub[i]])) : new VbArray([0], [-1], []);
        }
        return;
      case "end":
        throw new EndSignal();
      case "print": {
        let line = "";
        s.items.forEach((it) => {
          const v = this.eval(it.e, f);
          line += typeof v === "number" && v >= 0 ? ` ${toStr(v)} ` : toStr(v);
          if (it.sep === ",") line += "\t";
        });
        this.ui.print(line.replace(/\s+$/, ""));
        return;
      }
    }
  }

  private staticStore(f: Frame): Map<string, Ref> {
    const sk = `${f.mod.name}.${f.proc!.name}`.toLowerCase();
    let m = this.staticVars.get(sk);
    if (!m) this.staticVars.set(sk, (m = new Map()));
    return m;
  }

  // ───────── 이름 찾기 ─────────

  private lookup(name: string, f: Frame): Ref | undefined {
    const n = name.toLowerCase();
    return f.vars.get(n) ?? this.modVars.get(f.mod.name.toLowerCase())?.get(n) ?? this.publicVar(n) ?? this.globals.get(n);
  }

  private publicVar(n: string): Ref | undefined {
    for (const m of this.modules) {
      const r = this.modVars.get(m.name.toLowerCase())?.get(n);
      if (r) return r;
    }
    return undefined;
  }

  private newObject(cls: string): V {
    const c = cls.toLowerCase().replace(/^(scripting|vba)\./, "");
    if (c === "collection") return new Collection();
    if (c === "dictionary") return new Dictionary();
    throw vbErr(429, `개체를 만들 수 없습니다 (${cls}).`);
  }

  // ───────── 대입 ─────────

  private assign(target: Expr, value: V, set: boolean, f: Frame) {
    if (target.k === "id") {
      const name = target.name.toLowerCase();
      const ref = this.lookup(name, f);
      if (ref) {
        if (ref.isConst) throw vbErr(1004, "상수에는 값을 넣을 수 없습니다.");
        if (!set && ref.v instanceof Obj && !(value instanceof Obj) && !(ref.v instanceof Collection) && !(ref.v instanceof Dictionary)) ref.v.assignDflt(new Args([]), value);
        else ref.v = set ? value : scalarIfNotArray(value);
        return;
      }
      // 속성 Let (모듈의 Property Let)
      const prop = this.modules.flatMap((m) => m.procs.map((p) => ({ p, m }))).find(({ p }) => p.name.toLowerCase() === name && (p.kind === "let" || p.kind === "set"));
      if (prop) {
        this.callProc(prop.p, prop.m, [{ v: value }]);
        return;
      }
      if (f.mod.explicit) throw new VbaRunError(`컴파일 오류: 변수가 정의되지 않았습니다 (${target.name}).`, f.mod.name);
      f.vars.set(name, { v: set ? value : scalarIfNotArray(value) });
      return;
    }
    if (target.k === "member") {
      const obj = target.obj ? this.eval(target.obj, f) : f.withs[f.withs.length - 1];
      if (!(obj instanceof Obj)) throw vbErr(424);
      obj.assign(target.name.toLowerCase(), new Args([]), value);
      return;
    }
    if (target.k === "call") {
      const args = this.argValues(target.args, f);
      if (target.fn.k === "id") {
        const ref = this.lookup(target.fn.name, f);
        if (ref?.v instanceof VbArray) {
          ref.v.set(args.list.map(toNum), value);
          return;
        }
        if (ref?.v instanceof Obj) {
          ref.v.assignDflt(args, value);
          return;
        }
        const g = this.host.callGlobal(target.fn.name.toLowerCase(), args);
        if (g instanceof Obj) {
          g.assignDflt(new Args([]), value);
          return;
        }
        // Mid(s, 1, 1) = "x" 문
        if (target.fn.name.toLowerCase() === "mid" && target.args[0]?.e) {
          const s0 = toStr(args.at(0));
          const start = toNum(args.at(1)) - 1;
          const len = args.has(2) ? toNum(args.at(2)) : toStr(value).length;
          const rep = toStr(value).slice(0, Math.min(len, s0.length - start));
          this.assign(target.args[0].e, s0.slice(0, start) + rep + s0.slice(start + rep.length), false, f);
          return;
        }
        throw vbErr(424);
      }
      if (target.fn.k === "member") {
        const obj = target.fn.obj ? this.eval(target.fn.obj, f) : f.withs[f.withs.length - 1];
        if (!(obj instanceof Obj)) throw vbErr(424);
        obj.assign(target.fn.name.toLowerCase(), args, value);
        return;
      }
      const base = this.eval(target.fn, f);
      if (base instanceof VbArray) base.set(args.list.map(toNum), value);
      else if (base instanceof Obj) base.assignDflt(args, value);
      else throw vbErr(424);
      return;
    }
    throw vbErr(424);
  }

  // ───────── 식 ─────────

  eval(e: Expr, f: Frame): V {
    switch (e.k) {
      case "lit": {
        const v = e.v as { date?: number; null?: boolean } | V;
        if (v && typeof v === "object" && "date" in (v as object)) return new VbDate((v as { date: number }).date);
        if (v && typeof v === "object" && "null" in (v as object)) return NULL;
        return v as V;
      }
      case "paren":
        return this.eval(e.e, f);
      case "id":
        return this.ident(e.name, f);
      case "member": {
        const obj = e.obj ? this.eval(e.obj, f) : f.withs[f.withs.length - 1];
        return this.memberOf(obj, e.name, new Args([]));
      }
      case "call":
        return this.callExpr(e.fn, e.args, f, false);
      case "un": {
        const a = this.eval(e.a, f);
        if (e.op === "-") {
          if (a instanceof VbDate) return new VbDate(-a.serial);
          return -toNum(a);
        }
        // Not
        if (typeof a === "boolean") return !a;
        const sa = scalar(a);
        if (typeof sa === "boolean") return !sa;
        if (sa instanceof VbNull) return NULL;
        return ~Math.round(toNum(sa));
      }
      case "bin":
        return this.binary(e.op, e.a, e.b, f);
      case "new":
        return this.newObject(e.cls);
      case "typeof": {
        const v = this.eval(e.e, f);
        const t = typeName(v).toLowerCase();
        const want = e.cls.toLowerCase().replace(/^excel\./, "");
        return t === want || (want === "object" && v instanceof Obj);
      }
    }
  }

  private memberOf(obj: V, name: string, args: Args): V {
    if (obj instanceof Obj) return obj.member(name.toLowerCase(), args);
    if (obj === null || obj === undefined) throw vbErr(91);
    throw vbErr(424);
  }

  private ident(name: string, f: Frame): V {
    const n = name.toLowerCase();
    const ref = this.lookup(n, f);
    if (ref) return ref.v;
    if (n === "err") return this.err;
    const p = this.findProc(n, f.mod);
    if (p) return this.callProc(p.proc, p.mod, []);
    if (n in CONSTANTS) return CONSTANTS[n];
    const b = BUILTINS[n];
    if (b) return b(new Args([]), this);
    if (n.startsWith("[") && n.endsWith("]")) return this.host.callGlobal("evaluate", Args.of(name.slice(1, -1)));
    const mod = this.modules.find((m) => m.name.toLowerCase() === n);
    if (mod) return this.host.documentObject(mod.name) ?? new ModuleObj(this, mod);
    const g = this.host.global(n);
    if (g !== MISSING) return g;
    if (f.mod.explicit) throw new VbaRunError(`컴파일 오류: 변수가 정의되지 않았습니다 (${name}).`, f.mod.name);
    return undefined;
  }

  private argValues(args: Arg[], f: Frame): Args {
    return new Args(
      args.map((a) => (a.e ? this.eval(a.e, f) : MISSING)),
      args.map((a) => a.name),
    );
  }

  /** 호출: 사용자 프로시저 · 기본 제공 함수 · 배열 · 개체 메서드 */
  private callExpr(fn: Expr, args: Arg[], f: Frame, statement: boolean): V {
    if (fn.k === "id") {
      const n = fn.name.toLowerCase();
      const ref = this.lookup(n, f);
      if (ref) {
        const v = ref.v;
        if (v instanceof VbArray) return v.get(this.argValues(args, f).list.map(toNum));
        if (v instanceof Obj) return args.length || !statement ? v.dflt(this.argValues(args, f)) : v;
        if (!args.length) return v;
        // 문자열 변수 뒤 괄호 등
        throw vbErr(13);
      }
      const p = this.findProc(n, f.mod);
      if (p) {
        const named = new Map<string, Ref>();
        const refs: Ref[] = [];
        args.forEach((a) => {
          const r = this.argRef(a, f);
          if (a.name) named.set(a.name, r);
          else refs.push(r);
        });
        return this.callProc(p.proc, p.mod, refs, named);
      }
      if (n === "err") return this.err;
      const b = BUILTINS[n];
      if (b) {
        const av = this.argValues(args, f);
        // ByRef 로 바꾸는 기본 함수는 없다
        return b(av, this);
      }
      const g = this.host.callGlobal(n, this.argValues(args, f));
      if (g !== MISSING) return g;
      throw new VbaRunError(`컴파일 오류: Sub 또는 Function이 정의되지 않았습니다 (${fn.name}).`, f.mod.name);
    }
    if (fn.k === "member") {
      const obj = fn.obj ? this.eval(fn.obj, f) : f.withs[f.withs.length - 1];
      if (obj instanceof ModuleObj) {
        const p = obj.mod.procs.find((x) => x.name.toLowerCase() === fn.name.toLowerCase());
        if (p) return this.callProc(p, obj.mod, args.map((a) => this.argRef(a, f)));
      }
      // 문서 모듈의 프로시저 (Sheet1.MyMacro)
      if (obj instanceof Obj && fn.obj?.k === "id") {
        const mod = this.modules.find((m) => m.name.toLowerCase() === (fn.obj as { name: string }).name.toLowerCase());
        const p = mod?.procs.find((x) => x.name.toLowerCase() === fn.name.toLowerCase());
        if (mod && p) return this.callProc(p, mod, args.map((a) => this.argRef(a, f)));
      }
      return this.memberOf(obj, fn.name, this.argValues(args, f));
    }
    const base = this.eval(fn, f);
    const av = this.argValues(args, f);
    if (base instanceof VbArray) return base.get(av.list.map(toNum));
    if (base instanceof Obj) return base.dflt(av);
    if (!args.length) return base;
    throw vbErr(13);
  }

  /** ByRef 인수: 변수 하나면 그 칸을 그대로 */
  private argRef(a: Arg, f: Frame): Ref {
    if (!a.e) return { v: MISSING };
    if (a.e.k === "id") {
      const ref = this.lookup(a.e.name, f);
      if (ref && !ref.isConst) return ref;
    }
    return { v: this.eval(a.e, f) };
  }

  private binary(op: string, ea: Expr, eb: Expr, f: Frame): V {
    // And · Or 는 둘 다 계산한다 (VBA 는 단락 평가를 하지 않는다)
    const a = this.eval(ea, f);
    const b = this.eval(eb, f);
    if (op === "is") return (a instanceof Obj || a === null ? a : scalar(a)) === (b instanceof Obj || b === null ? b : scalar(b));
    const sa = scalar(a);
    const sb = scalar(b);
    if ((sa instanceof VbNull || sb instanceof VbNull) && op !== "&") return NULL;
    switch (op) {
      case "&":
        return toStr(sa instanceof VbNull ? "" : sa) + toStr(sb instanceof VbNull ? "" : sb);
      case "+":
        if (typeof sa === "string" && typeof sb === "string") return sa + sb;
        if (sa instanceof VbDate || sb instanceof VbDate) return new VbDate(toNum(sa) + toNum(sb));
        if ((typeof sa === "string" && sb === undefined) || (sa === undefined && typeof sb === "string")) return toStr(sa) + toStr(sb);
        return toNum(sa) + toNum(sb);
      case "-":
        if (sa instanceof VbDate && sb instanceof VbDate) return sa.serial - sb.serial;
        if (sa instanceof VbDate) return new VbDate(sa.serial - toNum(sb));
        return toNum(sa) - toNum(sb);
      case "*":
        return toNum(sa) * toNum(sb);
      case "/": {
        const d = toNum(sb);
        if (d === 0) throw vbErr(11);
        return toNum(sa) / d;
      }
      case "\\": {
        const d = bankRound(toNum(sb));
        if (d === 0) throw vbErr(11);
        return Math.trunc(bankRound(toNum(sa)) / d);
      }
      case "mod": {
        const d = bankRound(toNum(sb));
        if (d === 0) throw vbErr(11);
        return bankRound(toNum(sa)) % d;
      }
      case "^":
        return Math.pow(toNum(sa), toNum(sb));
      case "=":
        return compare(sa, sb, f.mod.compareText) === 0;
      case "<>":
        return compare(sa, sb, f.mod.compareText) !== 0;
      case "<":
        return compare(sa, sb, f.mod.compareText) < 0;
      case ">":
        return compare(sa, sb, f.mod.compareText) > 0;
      case "<=":
        return compare(sa, sb, f.mod.compareText) <= 0;
      case ">=":
        return compare(sa, sb, f.mod.compareText) >= 0;
      case "like":
        return likeRegex(toStr(sb), f.mod.compareText).test(toStr(sa));
      case "and":
      case "or":
      case "xor":
      case "eqv":
      case "imp": {
        if (typeof sa === "boolean" && typeof sb === "boolean") {
          return { and: sa && sb, or: sa || sb, xor: sa !== sb, eqv: sa === sb, imp: !sa || sb }[op];
        }
        const x = Math.round(toNum(sa));
        const y = Math.round(toNum(sb));
        const r = { and: x & y, or: x | y, xor: x ^ y, eqv: ~(x ^ y), imp: ~x | y }[op];
        return r;
      }
    }
    throw vbErr(5);
  }

  /** Application.Run · 이벤트 */
  runProc(name: string, args: V[]): V {
    return this.run(name, args);
  }

  ui_(): Ui {
    return this.ui;
  }
  host_(): Host {
    return this.host;
  }
}

/** 실행 중 오류 (보여 줄 글 · 모듈 · 줄) */
export class VbaRunError extends Error {
  constructor(
    message: string,
    readonly module?: string,
    readonly line?: number,
  ) {
    super(message);
  }
}

class ModuleObj extends Obj {
  readonly typeName = "Module";
  constructor(
    private rt: VbaRuntime,
    readonly mod: Module,
  ) {
    super();
  }
  member(name: string, a: Args): V {
    const p = this.mod.procs.find((x) => x.name.toLowerCase() === name);
    if (p) return this.rt.callProc(p, this.mod, a.list.map((v) => ({ v })));
    return super.member(name, a);
  }
}

export class ErrObject extends Obj {
  readonly typeName = "ErrObject";
  number = 0;
  description = "";
  source = "";
  set(e: VbError) {
    this.number = e.number;
    this.description = e.message;
  }
  clear() {
    this.number = 0;
    this.description = "";
  }
  member(name: string, a: Args): V {
    switch (name) {
      case "number":
        return this.number;
      case "description":
        return this.description;
      case "source":
        return this.source;
      case "clear":
        this.clear();
        return undefined;
      case "raise": {
        const n = toNum(a.at(0, "number"));
        throw vbErr(n, a.has(2, "description") ? toStr(a.at(2, "description")) : undefined);
      }
    }
    return super.member(name, a);
  }
  assign(name: string, _a: Args, value: V): void {
    if (name === "number") this.number = toNum(value);
    else if (name === "description") this.description = toStr(value);
    else if (name === "source") this.source = toStr(value);
  }
  dflt(): V {
    return this.number;
  }
}

function copyVal(v: V): V {
  if (v instanceof VbArray) return new VbArray([...v.lb], [...v.ub], [...v.data]);
  return v;
}

function scalarIfNotArray(v: V): V {
  if (v instanceof VbArray) return copyVal(v);
  return scalar(v);
}

function defaultOf(type: string): V {
  switch (type) {
    case "integer":
    case "long":
    case "longlong":
    case "single":
    case "double":
    case "currency":
    case "byte":
    case "decimal":
      return 0;
    case "string":
      return "";
    case "boolean":
      return false;
    case "date":
      return new VbDate(0);
    case "object":
    case "range":
    case "worksheet":
    case "workbook":
    case "collection":
    case "dictionary":
      return null;
    default:
      return undefined;
  }
}

/** 비교: 둘 다 글이면 글로, 아니면 수로 (Empty 는 0 · "") */
export function compare(a: V, b: V, text: boolean): number {
  const sa = scalar(a);
  const sb = scalar(b);
  if (typeof sa === "string" && typeof sb === "string") {
    const x = text ? sa.toLowerCase() : sa;
    const y = text ? sb.toLowerCase() : sb;
    return x < y ? -1 : x > y ? 1 : 0;
  }
  if (typeof sa === "string" && sb === undefined) return sa === "" ? 0 : 1;
  if (sa === undefined && typeof sb === "string") return sb === "" ? 0 : -1;
  if (sa instanceof VbErrVal || sb instanceof VbErrVal) throw vbErr(13);
  const x = toNum(sa);
  const y = toNum(sb);
  return x < y ? -1 : x > y ? 1 : 0;
}

function likeRegex(pattern: string, text: boolean): RegExp {
  let re = "";
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === "*") re += ".*";
    else if (ch === "?") re += ".";
    else if (ch === "#") re += "\\d";
    else if (ch === "[") {
      const j = pattern.indexOf("]", i);
      if (j < 0) {
        re += "\\[";
        continue;
      }
      let body = pattern.slice(i + 1, j);
      if (body.startsWith("!")) body = "^" + body.slice(1);
      re += `[${body.replace(/\\/g, "\\\\")}]`;
      i = j;
    } else re += ch.replace(/[.+^${}()|\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`, text ? "is" : "s");
}

// ───────── 상수 ─────────

const COLORS: Record<string, number> = { vbblack: 0, vbred: 255, vbgreen: 65280, vbyellow: 65535, vbblue: 16711680, vbmagenta: 16711935, vbcyan: 16776960, vbwhite: 16777215 };

export const CONSTANTS: Record<string, V> = {
  vbcrlf: "\r\n",
  vbnewline: "\r\n",
  vbcr: "\r",
  vblf: "\n",
  vbtab: "\t",
  vbnullstring: "",
  vbnullchar: "\0",
  vbback: "\b",
  vbokonly: 0,
  vbokcancel: 1,
  vbabortretryignore: 2,
  vbyesnocancel: 3,
  vbyesno: 4,
  vbretrycancel: 5,
  vbcritical: 16,
  vbquestion: 32,
  vbexclamation: 48,
  vbinformation: 64,
  vbdefaultbutton1: 0,
  vbdefaultbutton2: 256,
  vbdefaultbutton3: 512,
  vbok: 1,
  vbcancel: 2,
  vbabort: 3,
  vbretry: 4,
  vbignore: 5,
  vbyes: 6,
  vbno: 7,
  vbbinarycompare: 0,
  vbtextcompare: 1,
  vbsunday: 1,
  vbmonday: 2,
  vbtuesday: 3,
  vbwednesday: 4,
  vbthursday: 5,
  vbfriday: 6,
  vbsaturday: 7,
  vbusesystemdayofweek: 0,
  vbempty: 0,
  vbnull: 1,
  vbinteger: 2,
  vblong: 3,
  vbsingle: 4,
  vbdouble: 5,
  vbcurrency: 6,
  vbdate: 7,
  vbstring: 8,
  vbobject: 9,
  vberror: 10,
  vbboolean: 11,
  vbvariant: 12,
  vbarray: 8192,
  vbupper: 1,
  vblower: 2,
  vbpropercase: 3,
  vbobjecterror: -2147221504,
  ...COLORS,
};

// ───────── 기본 제공 함수 ─────────

type Builtin = (a: Args, rt: VbaRuntime) => V;

const str = (a: Args, i: number, name?: string) => toStr(a.at(i, name));
const num = (a: Args, i: number, name?: string) => toNum(a.at(i, name));
const opt = <T>(a: Args, i: number, conv: (v: V) => T, def: T, name?: string): T => (a.has(i, name) ? conv(a.at(i, name)) : def);

function serialParts(serial: number) {
  const d = dateOf(serial);
  const frac = serial - Math.floor(serial);
  const secs = Math.round(frac * 86400);
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), h: Math.floor(secs / 3600), n: Math.floor(secs / 60) % 60, s: secs % 60, wd: d.getUTCDay() + 1 };
}

const toDateSerial = (v: V): number => {
  const s = scalar(v);
  if (s instanceof VbDate) return s.serial;
  if (typeof s === "string") {
    const d = parseDate(s);
    if (d === null) throw vbErr(13);
    return d;
  }
  return toNum(s);
};

const INTERVAL_DAYS: Record<string, number> = { d: 1, y: 1, w: 1, ww: 7, h: 1 / 24, n: 1 / 1440, s: 1 / 86400 };

function dateAdd(interval: string, n: number, serial: number): number {
  const i = interval.toLowerCase();
  if (i === "yyyy" || i === "q" || i === "m") {
    const p = serialParts(serial);
    const months = i === "yyyy" ? n * 12 : i === "q" ? n * 3 : n;
    const total = p.y * 12 + (p.m - 1) + months;
    const y = Math.floor(total / 12);
    const m = (total % 12) + 1;
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return serialOf(y, m, Math.min(p.d, last)) + (serial - Math.floor(serial));
  }
  return serial + n * (INTERVAL_DAYS[i] ?? 1);
}

function dateDiff(interval: string, a: number, b: number): number {
  const i = interval.toLowerCase();
  const pa = serialParts(a);
  const pb = serialParts(b);
  switch (i) {
    case "yyyy":
      return pb.y - pa.y;
    case "q":
      return pb.y * 4 + Math.floor((pb.m - 1) / 3) - (pa.y * 4 + Math.floor((pa.m - 1) / 3));
    case "m":
      return pb.y * 12 + pb.m - (pa.y * 12 + pa.m);
    case "ww":
      return Math.floor((Math.floor(b) - Math.floor(a)) / 7);
    case "h":
      return Math.floor(b * 24) - Math.floor(a * 24);
    case "n":
      return Math.floor(b * 1440 + 1e-9) - Math.floor(a * 1440 + 1e-9);
    case "s":
      return Math.round((b - a) * 86400);
    default:
      return Math.floor(b) - Math.floor(a);
  }
}

const NAMED_FORMATS: Record<string, string> = {
  "general number": "General",
  currency: "₩#,##0;-₩#,##0",
  fixed: "0.00",
  standard: "#,##0.00",
  percent: "0.00%",
  scientific: "0.00E+00",
  "yes/no": '"Yes";"Yes";"No"',
  "true/false": '"True";"True";"False"',
  "on/off": '"On";"On";"Off"',
  "general date": "yyyy-mm-dd h:mm:ss",
  "long date": "yyyy\"년\" m\"월\" d\"일\" dddd",
  "medium date": "yy-mmm-dd",
  "short date": "yyyy-mm-dd",
  "long time": "AM/PM h:mm:ss",
  "medium time": "AM/PM h:mm",
  "short time": "hh:mm",
};

function isNumeric(v0: V): boolean {
  const v = scalar(v0);
  if (typeof v === "number" || typeof v === "boolean") return true;
  if (v instanceof VbDate) return false;
  if (typeof v === "string") {
    const t = v.trim().replace(/,/g, "");
    return t !== "" && (Number.isFinite(Number(t)) || /^&h[0-9a-f]+$/i.test(t));
  }
  return false;
}

export const BUILTINS: Record<string, Builtin> = {
  msgbox: (a, rt) => rt.ui_().msgbox(str(a, 0, "prompt"), opt(a, 1, toNum, 0, "buttons"), opt(a, 2, toStr, "Microsoft Excel", "title")),
  inputbox: (a, rt) => rt.ui_().inputbox(str(a, 0, "prompt"), opt(a, 1, toStr, "Microsoft Excel", "title"), opt(a, 2, toStr, "", "default")) ?? "",
  len: (a) => {
    const v = scalar(a.at(0));
    return v instanceof VbNull ? NULL : toStr(v).length;
  },
  left: (a) => str(a, 0).slice(0, Math.max(0, num(a, 1))),
  right: (a) => {
    const s = str(a, 0);
    const n = Math.max(0, num(a, 1));
    return n ? s.slice(-n) : "";
  },
  mid: (a) => {
    const s = str(a, 0);
    const start = Math.max(1, num(a, 1)) - 1;
    return a.has(2) ? s.substr(start, Math.max(0, num(a, 2))) : s.slice(start);
  },
  instr: (a) => {
    // InStr([start], s1, s2, [compare])
    const hasStart = typeof scalar(a.at(0)) === "number" && a.length >= 3;
    const start = hasStart ? num(a, 0) : 1;
    let s1 = str(a, hasStart ? 1 : 0);
    let s2 = str(a, hasStart ? 2 : 1);
    if (opt(a, hasStart ? 3 : 2, toNum, 0) === 1) {
      s1 = s1.toLowerCase();
      s2 = s2.toLowerCase();
    }
    if (start > s1.length + 1) return 0;
    return s1.indexOf(s2, start - 1) + 1;
  },
  instrrev: (a) => {
    let s1 = str(a, 0);
    let s2 = str(a, 1);
    const start = opt(a, 2, toNum, -1);
    if (opt(a, 3, toNum, 0) === 1) {
      s1 = s1.toLowerCase();
      s2 = s2.toLowerCase();
    }
    return s1.lastIndexOf(s2, start < 0 ? s1.length : start - 1) + 1;
  },
  replace: (a) => {
    const s = str(a, 0);
    const find = str(a, 1);
    const rep = str(a, 2);
    if (!find) return s;
    const start = opt(a, 3, toNum, 1);
    const count = opt(a, 4, toNum, -1);
    const text = opt(a, 5, toNum, 0) === 1;
    const src = s.slice(start - 1);
    const re = new RegExp(find.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), text ? "gi" : "g");
    let n = 0;
    return src.replace(re, (m) => (count >= 0 && n++ >= count ? m : rep));
  },
  trim: (a) => str(a, 0).replace(/^ +| +$/g, ""),
  ltrim: (a) => str(a, 0).replace(/^ +/, ""),
  rtrim: (a) => str(a, 0).replace(/ +$/, ""),
  ucase: (a) => str(a, 0).toUpperCase(),
  lcase: (a) => str(a, 0).toLowerCase(),
  strconv: (a) => {
    const s = str(a, 0);
    const k = num(a, 1);
    if (k === 1) return s.toUpperCase();
    if (k === 2) return s.toLowerCase();
    if (k === 3) return s.toLowerCase().replace(/(^|\s)\S/g, (m) => m.toUpperCase());
    return s;
  },
  strcomp: (a) => compare(str(a, 0), str(a, 1), opt(a, 2, toNum, 0) === 1),
  strreverse: (a) => [...str(a, 0)].reverse().join(""),
  space: (a) => " ".repeat(Math.max(0, num(a, 0))),
  string: (a) => {
    const c = scalar(a.at(1));
    return (typeof c === "number" ? String.fromCharCode(c) : toStr(c).charAt(0)).repeat(Math.max(0, num(a, 0)));
  },
  chr: (a) => String.fromCharCode(num(a, 0)),
  chrw: (a) => String.fromCharCode(num(a, 0)),
  asc: (a) => str(a, 0).charCodeAt(0),
  ascw: (a) => str(a, 0).charCodeAt(0),
  val: (a) => {
    const s = str(a, 0).replace(/\s/g, "");
    const h = /^&h([0-9a-f]+)/i.exec(s);
    if (h) return parseInt(h[1], 16);
    const m = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?/i.exec(s);
    return m ? parseFloat(m[0]) : 0;
  },
  str: (a) => {
    const n = num(a, 0);
    return (n >= 0 ? " " : "") + numText(n);
  },
  cstr: (a) => str(a, 0),
  cint: (a) => bankRound(num(a, 0)),
  clng: (a) => bankRound(num(a, 0)),
  clnglng: (a) => bankRound(num(a, 0)),
  cbyte: (a) => bankRound(num(a, 0)),
  cdbl: (a) => num(a, 0),
  csng: (a) => num(a, 0),
  ccur: (a) => Math.round(num(a, 0) * 10000) / 10000,
  cdec: (a) => num(a, 0),
  cbool: (a) => toBool(a.at(0)),
  cdate: (a) => new VbDate(toDateSerial(a.at(0))),
  cvdate: (a) => new VbDate(toDateSerial(a.at(0))),
  cvar: (a) => scalar(a.at(0)),
  cverr: (a) => new VbErrVal({ 2000: "#NULL!", 2007: "#DIV/0!", 2015: "#VALUE!", 2023: "#REF!", 2029: "#NAME?", 2036: "#NUM!", 2042: "#N/A" }[num(a, 0)] ?? "#VALUE!"),
  int: (a) => Math.floor(num(a, 0)),
  fix: (a) => Math.trunc(num(a, 0)),
  abs: (a) => Math.abs(num(a, 0)),
  sgn: (a) => Math.sign(num(a, 0)),
  sqr: (a) => {
    const n = num(a, 0);
    if (n < 0) throw vbErr(5);
    return Math.sqrt(n);
  },
  exp: (a) => Math.exp(num(a, 0)),
  log: (a) => {
    const n = num(a, 0);
    if (n <= 0) throw vbErr(5);
    return Math.log(n);
  },
  sin: (a) => Math.sin(num(a, 0)),
  cos: (a) => Math.cos(num(a, 0)),
  tan: (a) => Math.tan(num(a, 0)),
  atn: (a) => Math.atan(num(a, 0)),
  rnd: () => Math.random(),
  randomize: () => undefined,
  round: (a) => {
    const n = num(a, 0);
    const d = opt(a, 1, toNum, 0);
    const p = Math.pow(10, d);
    return bankRound(parseFloat((n * p).toPrecision(15))) / p;
  },
  hex: (a) => (bankRound(num(a, 0)) >>> 0).toString(16).toUpperCase().replace(/^F{4}(?=[0-9A-F]{4}$)/, ""),
  oct: (a) => (bankRound(num(a, 0)) >>> 0).toString(8),
  rgb: (a) => (num(a, 0) & 255) + (num(a, 1) & 255) * 256 + (num(a, 2) & 255) * 65536,
  qbcolor: (a) => [0, 8388608, 32768, 8421376, 128, 8388736, 32896, 12632256, 8421504, 16711680, 65280, 16776960, 255, 16711935, 65535, 16777215][num(a, 0)] ?? 0,
  now: () => new VbDate(nowSerial()),
  date: () => new VbDate(Math.floor(nowSerial())),
  time: () => new VbDate(nowSerial() % 1),
  timer: () => {
    const d = new Date();
    return d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds() + d.getMilliseconds() / 1000;
  },
  year: (a) => serialParts(toDateSerial(a.at(0))).y,
  month: (a) => serialParts(toDateSerial(a.at(0))).m,
  day: (a) => serialParts(toDateSerial(a.at(0))).d,
  hour: (a) => serialParts(toDateSerial(a.at(0))).h,
  minute: (a) => serialParts(toDateSerial(a.at(0))).n,
  second: (a) => serialParts(toDateSerial(a.at(0))).s,
  weekday: (a) => {
    const wd = serialParts(toDateSerial(a.at(0))).wd;
    const first = opt(a, 1, toNum, 1) || 1;
    return ((wd - first + 7) % 7) + 1;
  },
  weekdayname: (a) => {
    const names = ["일요일", "월요일", "화요일", "수요일", "목요일", "금요일", "토요일"];
    const n = names[(num(a, 0) - 1 + (opt(a, 2, toNum, 1) || 1) - 1) % 7];
    return opt(a, 1, toBool, false) ? n.charAt(0) : n;
  },
  monthname: (a) => `${num(a, 0)}월`,
  dateserial: (a) => {
    const y = num(a, 0);
    const m = num(a, 1);
    const d = num(a, 2);
    return new VbDate((Date.UTC(y < 100 ? (y < 30 ? 2000 + y : 1900 + y) : y, m - 1, d) - Date.UTC(1899, 11, 30)) / 86400000);
  },
  timeserial: (a) => new VbDate((num(a, 0) * 3600 + num(a, 1) * 60 + num(a, 2)) / 86400),
  datevalue: (a) => new VbDate(Math.floor(toDateSerial(a.at(0)))),
  timevalue: (a) => new VbDate(toDateSerial(a.at(0)) % 1),
  dateadd: (a) => new VbDate(dateAdd(str(a, 0), num(a, 1), toDateSerial(a.at(2)))),
  datediff: (a) => dateDiff(str(a, 0), toDateSerial(a.at(1)), toDateSerial(a.at(2))),
  datepart: (a) => {
    const p = serialParts(toDateSerial(a.at(1)));
    const i = str(a, 0).toLowerCase();
    return { yyyy: p.y, q: Math.floor((p.m - 1) / 3) + 1, m: p.m, d: p.d, w: p.wd, h: p.h, n: p.n, s: p.s, y: Math.floor(toDateSerial(a.at(1))) - serialOf(p.y, 1, 1) + 1 }[i] ?? 0;
  },
  format: (a, rt) => {
    const v = scalar(a.at(0));
    if (!a.has(1)) return toStr(v);
    const f = str(a, 1);
    return rt.host_().format(v, NAMED_FORMATS[f.toLowerCase()] ?? f);
  },
  formatnumber: (a, rt) => rt.host_().format(scalar(a.at(0)), `#,##0${opt(a, 1, toNum, 2) > 0 ? "." + "0".repeat(opt(a, 1, toNum, 2)) : ""}`),
  formatpercent: (a, rt) => rt.host_().format(scalar(a.at(0)), `0${opt(a, 1, toNum, 2) > 0 ? "." + "0".repeat(opt(a, 1, toNum, 2)) : ""}%`),
  formatcurrency: (a, rt) => rt.host_().format(scalar(a.at(0)), "₩#,##0"),
  formatdatetime: (a) => dateText(toDateSerial(a.at(0))),
  isnumeric: (a) => isNumeric(a.at(0)),
  isempty: (a) => {
    const v = scalar(a.at(0));
    return v === undefined || v === MISSING;
  },
  isnull: (a) => scalar(a.at(0)) instanceof VbNull,
  isarray: (a) => a.at(0) instanceof VbArray,
  isobject: (a) => a.at(0) instanceof Obj || a.at(0) === null,
  ismissing: (a) => a.at(0) === MISSING,
  iserror: (a) => scalar(a.at(0)) instanceof VbErrVal,
  isdate: (a) => {
    const v = scalar(a.at(0));
    return v instanceof VbDate || (typeof v === "string" && parseDate(v) !== null && !Number.isFinite(Number(v)));
  },
  typename: (a) => typeName(a.at(0)),
  vartype: (a) => {
    const v = scalar(a.at(0));
    if (v === undefined) return 0;
    if (v instanceof VbNull) return 1;
    if (typeof v === "number") return Number.isInteger(v) && Math.abs(v) < 32768 ? 2 : Number.isInteger(v) ? 3 : 5;
    if (v instanceof VbDate) return 7;
    if (typeof v === "string") return 8;
    if (typeof v === "boolean") return 11;
    if (v instanceof VbArray) return 8204;
    if (v instanceof VbErrVal) return 10;
    return 9;
  },
  array: (a) => VbArray.from(a.list.map((v) => (v === MISSING ? undefined : v))),
  split: (a) => {
    const s = str(a, 0);
    const d = opt(a, 1, toStr, " ");
    const lim = opt(a, 2, toNum, -1);
    if (s === "") return new VbArray([0], [-1], []);
    let parts = d === "" ? [s] : s.split(d);
    if (lim > 0 && parts.length > lim) parts = [...parts.slice(0, lim - 1), parts.slice(lim - 1).join(d)];
    return VbArray.from(parts);
  },
  join: (a) => {
    const arr = a.at(0);
    if (!(arr instanceof VbArray)) throw vbErr(13);
    return arr.data.map((v) => toStr(v)).join(opt(a, 1, toStr, " "));
  },
  filter: (a) => {
    const arr = a.at(0);
    if (!(arr instanceof VbArray)) throw vbErr(13);
    const m = str(a, 1);
    const inc = opt(a, 2, toBool, true);
    return VbArray.from(arr.data.map(toStr).filter((x) => x.includes(m) === inc));
  },
  ubound: (a) => {
    const arr = a.at(0);
    if (!(arr instanceof VbArray)) throw vbErr(13);
    const d = opt(a, 1, toNum, 1) - 1;
    if (d < 0 || d >= arr.ub.length) throw vbErr(9);
    return arr.ub[d];
  },
  lbound: (a) => {
    const arr = a.at(0);
    if (!(arr instanceof VbArray)) throw vbErr(13);
    const d = opt(a, 1, toNum, 1) - 1;
    if (d < 0 || d >= arr.lb.length) throw vbErr(9);
    return arr.lb[d];
  },
  iif: (a) => (toBool(a.at(0)) ? a.at(1) : a.at(2)),
  choose: (a) => {
    const i = Math.floor(num(a, 0));
    return i >= 1 && i < a.length ? a.at(i) : NULL;
  },
  switch: (a) => {
    for (let i = 0; i + 1 < a.length; i += 2) if (toBool(a.at(i))) return a.at(i + 1);
    return NULL;
  },
  nz: (a) => (scalar(a.at(0)) instanceof VbNull ? (a.has(1) ? a.at(1) : "") : a.at(0)),
  environ: (a) => ({ username: "user", computername: "omnidoc" })[str(a, 0).toLowerCase()] ?? "",
  doevents: () => 0,
  createobject: (a) => {
    const c = str(a, 0).toLowerCase();
    if (c === "scripting.dictionary") return new Dictionary();
    if (c === "vba.collection") return new Collection();
    throw vbErr(429, `ActiveX 구성 요소는 개체를 만들 수 없습니다 (${str(a, 0)}).`);
  },
  getobject: () => {
    throw vbErr(429, "GetObject 는 쓸 수 없습니다.");
  },
  beep: () => undefined,
  sendkeys: () => undefined,
  shell: () => {
    throw vbErr(5, "보안 때문에 Shell 은 실행하지 않습니다.");
  },
  kill: () => {
    throw vbErr(75, "보안 때문에 파일 지우기는 실행하지 않습니다.");
  },
};

export { NULL };
