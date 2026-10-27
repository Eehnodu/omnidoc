/** VBA 값 · 형 변환 */

export class VbDate {
  constructor(readonly serial: number) {}
}
export class VbNull {}
export const NULL = new VbNull();
/** CVErr 오류 값 (셀의 #N/A 등) */
export class VbErrVal {
  constructor(readonly code: string) {}
}
export const MISSING = Symbol("missing");

/** 런타임 오류 (Err.Number · Err.Description) */
export class VbError extends Error {
  constructor(
    readonly number: number,
    message: string,
  ) {
    super(message);
  }
}

export const ERRORS: Record<number, string> = {
  5: "프로시저 호출 또는 인수가 잘못되었습니다.",
  6: "오버플로",
  9: "아래 첨자 사용이 잘못되었습니다.",
  11: "0으로 나누었습니다.",
  13: "형식이 일치하지 않습니다.",
  91: "개체 변수 또는 With 블록 변수가 설정되지 않았습니다.",
  92: "For 루프가 초기화되지 않았습니다.",
  94: "Null을 잘못 사용했습니다.",
  424: "개체가 필요합니다.",
  438: "개체가 이 속성 또는 메서드를 지원하지 않습니다.",
  449: "인수는 선택 사항이 아닙니다.",
  450: "인수의 개수가 잘못되었거나 속성 할당이 잘못되었습니다.",
  457: "이 키는 이미 이 컬렉션의 요소와 연결되어 있습니다.",
  1004: "응용 프로그램 정의 오류 또는 개체 정의 오류입니다.",
};

export const vbErr = (n: number, msg?: string) => new VbError(n, msg ?? ERRORS[n] ?? `런타임 오류 ${n}`);

/** 함수 인수: 위치 인수 + 이름 있는 인수 */
export class Args {
  constructor(
    readonly list: V[],
    readonly names: (string | undefined)[] = [],
  ) {}
  get length() {
    return this.list.length;
  }
  /** i 번째 (또는 이름) 인수. 없으면 MISSING */
  at(i: number, name?: string): V {
    if (name) {
      const k = this.names.indexOf(name.toLowerCase());
      if (k >= 0) return this.list[k];
    }
    if (i < this.list.length && this.names[i] === undefined) return this.list[i];
    return MISSING;
  }
  has(i: number, name?: string): boolean {
    return this.at(i, name) !== MISSING;
  }
  static of(...vals: V[]) {
    return new Args(vals);
  }
}

/** 개체 (Range · Worksheet · Collection …) */
export abstract class Obj {
  abstract readonly typeName: string;
  /** 속성 읽기 또는 메서드 호출 (args 없으면 괄호 없이) */
  member(name: string, _args: Args): V {
    throw vbErr(438, `${this.typeName} 개체에 ${name} 속성이나 메서드가 없습니다.`);
  }
  /** 속성 쓰기 */
  assign(name: string, args: Args, value: V): void {
    const target = this.member(name, args);
    if (target instanceof Obj) target.assignDflt(new Args([]), value);
    else throw vbErr(438, `${this.typeName}.${name} 에 값을 넣을 수 없습니다.`);
  }
  /** 기본 멤버 (Range → Value, 컬렉션 → Item) */
  dflt(args: Args): V {
    if (args.length) return this.member("item", args);
    throw vbErr(438, `${this.typeName} 개체에 기본 속성이 없습니다.`);
  }
  assignDflt(_args: Args, _value: V): void {
    throw vbErr(438, `${this.typeName} 개체에 값을 넣을 수 없습니다.`);
  }
  /** For Each 요소들 */
  each(): V[] {
    throw vbErr(438, `${this.typeName} 개체는 For Each 로 돌 수 없습니다.`);
  }
}

export class VbArray {
  constructor(
    readonly lb: number[],
    readonly ub: number[],
    readonly data: V[],
  ) {}
  static make(bounds: [number, number][]): VbArray {
    const n = bounds.reduce((a, [l, u]) => a * Math.max(0, u - l + 1), 1);
    return new VbArray(
      bounds.map((b) => b[0]),
      bounds.map((b) => b[1]),
      new Array(n).fill(undefined),
    );
  }
  static from(list: V[], lb = 0): VbArray {
    return new VbArray([lb], [lb + list.length - 1], [...list]);
  }
  index(idx: number[]): number {
    if (idx.length !== this.lb.length) throw vbErr(9);
    let k = 0;
    for (let d = 0; d < idx.length; d++) {
      const i = Math.round(idx[d]);
      if (i < this.lb[d] || i > this.ub[d]) throw vbErr(9);
      k = k * (this.ub[d] - this.lb[d] + 1) + (i - this.lb[d]);
    }
    return k;
  }
  get(idx: number[]): V {
    return this.data[this.index(idx)];
  }
  set(idx: number[], v: V) {
    this.data[this.index(idx)] = v;
  }
  /** ReDim Preserve: 마지막 차원만 늘이거나 줄인다 */
  resized(bounds: [number, number][]): VbArray {
    const out = VbArray.make(bounds);
    if (this.lb.length === 1 && bounds.length === 1) {
      for (let i = Math.max(this.lb[0], bounds[0][0]); i <= Math.min(this.ub[0], bounds[0][1]); i++) out.set([i], this.get([i]));
      return out;
    }
    if (this.lb.length === 2 && bounds.length === 2) {
      for (let i = Math.max(this.lb[0], bounds[0][0]); i <= Math.min(this.ub[0], bounds[0][1]); i++)
        for (let j = Math.max(this.lb[1], bounds[1][0]); j <= Math.min(this.ub[1], bounds[1][1]); j++) out.set([i, j], this.get([i, j]));
    }
    return out;
  }
}

export type V = number | string | boolean | undefined | null | VbDate | VbNull | VbErrVal | VbArray | Obj | typeof MISSING;

const EPOCH = Date.UTC(1899, 11, 30);
export const dateOf = (serial: number) => new Date(EPOCH + Math.round(serial * 86400000));
export const serialOf = (y: number, m: number, d: number) => (Date.UTC(y, m - 1, d) - EPOCH) / 86400000;

export function nowSerial(): number {
  const d = new Date();
  return serialOf(d.getFullYear(), d.getMonth() + 1, d.getDate()) + (d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds()) / 86400;
}

/** 글 → 일련번호 (날짜 · 시간), 못 읽으면 null */
export function parseDate(text: string): number | null {
  const t = text.trim();
  let m = /^(\d{4})[-./년]\s*(\d{1,2})[-./월]\s*(\d{1,2})일?(?:\s+(.+))?$/.exec(t);
  let serial: number | null = null;
  let rest = "";
  if (m) {
    serial = serialOf(Number(m[1]), Number(m[2]), Number(m[3]));
    rest = m[4] ?? "";
  } else if ((m = /^(\d{1,2})\/(\d{1,2})\/(\d{2,4})(?:\s+(.+))?$/.exec(t))) {
    const y = Number(m[3]) < 100 ? 2000 + Number(m[3]) : Number(m[3]);
    serial = serialOf(y, Number(m[1]), Number(m[2]));
    rest = m[4] ?? "";
  } else rest = t;
  if (rest) {
    const tm = /^(오전|오후)?\s*(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?$/i.exec(rest.trim());
    if (!tm) return null;
    let h = Number(tm[2]);
    const pm = tm[1] === "오후" || tm[5]?.toUpperCase() === "PM";
    const am = tm[1] === "오전" || tm[5]?.toUpperCase() === "AM";
    if (pm && h < 12) h += 12;
    if (am && h === 12) h = 0;
    serial = (serial ?? 0) + (h * 3600 + Number(tm[3]) * 60 + Number(tm[4] ?? 0)) / 86400;
  }
  return serial;
}

export function dateText(serial: number): string {
  const d = dateOf(serial);
  const day = Math.floor(serial);
  const frac = serial - day;
  const pad = (n: number) => String(n).padStart(2, "0");
  const datePart = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  if (frac < 1e-9) return datePart;
  const secs = Math.round(frac * 86400);
  const h = Math.floor(secs / 3600);
  const timePart = `${h < 12 ? "오전" : "오후"} ${h % 12 === 0 ? 12 : h % 12}:${pad(Math.floor(secs / 60) % 60)}:${pad(secs % 60)}`;
  return day === 0 ? timePart : `${datePart} ${timePart}`;
}

export function numText(n: number): string {
  if (!Number.isFinite(n)) return String(n);
  const v = parseFloat(n.toPrecision(15));
  const a = Math.abs(v);
  if (a !== 0 && (a >= 1e15 || a < 1e-4)) {
    const [mant, exp] = v.toExponential().split("e");
    return `${parseFloat(mant)}E${exp.startsWith("-") ? "-" : "+"}${exp.replace(/^[+-]/, "").padStart(2, "0")}`;
  }
  return String(v);
}

/** 개체면 기본 값으로 */
export function scalar(v: V): V {
  if (v instanceof Obj) return v.dflt(new Args([]));
  return v;
}

export function toNum(v0: V): number {
  const v = scalar(v0);
  if (typeof v === "number") return v;
  if (typeof v === "boolean") return v ? -1 : 0;
  if (v === undefined || v === MISSING) return 0;
  if (v instanceof VbDate) return v.serial;
  if (typeof v === "string") {
    const t = v.trim().replace(/,/g, "");
    if (t === "") throw vbErr(13);
    if (/^&h[0-9a-f]+$/i.test(t)) return parseInt(t.slice(2), 16);
    const n = Number(t);
    if (Number.isFinite(n)) return n;
    if (/^true$/i.test(t)) return -1;
    if (/^false$/i.test(t)) return 0;
    const d = parseDate(t);
    if (d !== null) return d;
    throw vbErr(13);
  }
  if (v instanceof VbNull) throw vbErr(94);
  throw vbErr(13);
}

export function toStr(v0: V): string {
  const v = scalar(v0);
  if (typeof v === "string") return v;
  if (typeof v === "number") return numText(v);
  if (typeof v === "boolean") return v ? "True" : "False";
  if (v === undefined || v === MISSING) return "";
  if (v instanceof VbDate) return dateText(v.serial);
  if (v instanceof VbErrVal) return `Error ${ERR_CODES[v.code] ?? 2015}`;
  if (v instanceof VbNull) throw vbErr(94);
  throw vbErr(13);
}

export function toBool(v0: V): boolean {
  const v = scalar(v0);
  if (typeof v === "boolean") return v;
  if (typeof v === "string") {
    if (/^true$/i.test(v.trim())) return true;
    if (/^false$/i.test(v.trim())) return false;
  }
  return toNum(v) !== 0;
}

export const ERR_CODES: Record<string, number> = { "#NULL!": 2000, "#DIV/0!": 2007, "#VALUE!": 2015, "#REF!": 2023, "#NAME?": 2029, "#NUM!": 2036, "#N/A": 2042 };

/** 은행가 반올림 (CInt · CLng) */
export function bankRound(n: number): number {
  const f = Math.floor(n);
  const d = n - f;
  if (Math.abs(d - 0.5) < 1e-12) return f % 2 === 0 ? f : f + 1;
  return Math.round(n);
}

export function typeName(v: V): string {
  if (v === undefined || v === MISSING) return "Empty";
  if (v === null) return "Nothing";
  if (typeof v === "number") return Number.isInteger(v) && Math.abs(v) < 32768 ? "Integer" : Number.isInteger(v) && Math.abs(v) < 2 ** 31 ? "Long" : "Double";
  if (typeof v === "string") return "String";
  if (typeof v === "boolean") return "Boolean";
  if (v instanceof VbDate) return "Date";
  if (v instanceof VbNull) return "Null";
  if (v instanceof VbErrVal) return "Error";
  if (v instanceof VbArray) return "Variant()";
  return v.typeName;
}

// ───────── 컬렉션 · 사전 ─────────

export class Collection extends Obj {
  readonly typeName = "Collection";
  items: { key?: string; v: V }[] = [];
  private find(k: V): number {
    if (typeof k === "string") {
      const i = this.items.findIndex((x) => x.key?.toLowerCase() === k.toLowerCase());
      if (i < 0) throw vbErr(5);
      return i;
    }
    const i = Math.round(toNum(k)) - 1;
    if (i < 0 || i >= this.items.length) throw vbErr(9);
    return i;
  }
  member(name: string, a: Args): V {
    switch (name) {
      case "count":
        return this.items.length;
      case "add": {
        const key = a.has(1, "key") ? toStr(a.at(1, "key")) : undefined;
        if (key !== undefined && this.items.some((x) => x.key?.toLowerCase() === key.toLowerCase())) throw vbErr(457);
        const item = { key, v: a.at(0, "item") };
        if (a.has(2, "before")) this.items.splice(this.find(a.at(2, "before")), 0, item);
        else if (a.has(3, "after")) this.items.splice(this.find(a.at(3, "after")) + 1, 0, item);
        else this.items.push(item);
        return undefined;
      }
      case "item":
        return this.items[this.find(a.at(0, "index"))].v;
      case "remove":
        this.items.splice(this.find(a.at(0, "index")), 1);
        return undefined;
    }
    return super.member(name, a);
  }
  each(): V[] {
    return this.items.map((x) => x.v);
  }
}

export class Dictionary extends Obj {
  readonly typeName = "Dictionary";
  map = new Map<string, { k: V; v: V }>();
  textCompare = false;
  private key(k: V): string {
    const s = typeof k === "string" ? `s:${k}` : `v:${toStr(k)}`;
    return this.textCompare ? s.toLowerCase() : s;
  }
  member(name: string, a: Args): V {
    switch (name) {
      case "count":
        return this.map.size;
      case "add": {
        const k = this.key(a.at(0, "key"));
        if (this.map.has(k)) throw vbErr(457);
        this.map.set(k, { k: a.at(0, "key"), v: a.at(1, "item") });
        return undefined;
      }
      case "exists":
        return this.map.has(this.key(a.at(0, "key")));
      case "item": {
        const k = this.key(a.at(0, "key"));
        if (!this.map.has(k)) this.map.set(k, { k: a.at(0, "key"), v: undefined });
        return this.map.get(k)!.v;
      }
      case "keys":
        return VbArray.from([...this.map.values()].map((x) => x.k));
      case "items":
        return VbArray.from([...this.map.values()].map((x) => x.v));
      case "remove":
        if (!this.map.delete(this.key(a.at(0, "key")))) throw vbErr(32811, "요소를 찾을 수 없습니다.");
        return undefined;
      case "removeall":
        this.map.clear();
        return undefined;
      case "comparemode":
        return this.textCompare ? 1 : 0;
    }
    return super.member(name, a);
  }
  assign(name: string, a: Args, value: V): void {
    if (name === "item") {
      const k = this.key(a.at(0, "key"));
      this.map.set(k, { k: this.map.get(k)?.k ?? a.at(0, "key"), v: value });
      return;
    }
    if (name === "comparemode") {
      this.textCompare = toNum(value) === 1;
      return;
    }
    if (name === "key") {
      const k = this.key(a.at(0));
      const old = this.map.get(k);
      if (old) {
        this.map.delete(k);
        this.map.set(this.key(value), { k: value, v: old.v });
      }
      return;
    }
    super.assign(name, a, value);
  }
  dflt(a: Args): V {
    return this.member("item", a);
  }
  assignDflt(a: Args, value: V): void {
    this.assign("item", a, value);
  }
  each(): V[] {
    return [...this.map.values()].map((x) => x.k);
  }
}
