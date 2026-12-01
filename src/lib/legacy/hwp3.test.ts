import { existsSync, readFileSync, readdirSync } from "fs";
import { crc32 as zlibCrc32, deflateRawSync } from "zlib";
import { describe, expect, it } from "vitest";
import { inflate, readZip } from "../../component/viewer/slide/zip";
import {
  desEcb,
  HWP3_PASSWORD,
  HWP3_WRONG_PASSWORD,
  hwp3CharToString,
  hwp3DesKey,
  hwp3Encrypted,
  hwp3PasswordCandidates,
  hwp3ToHwpx,
  inflateRaw,
  inspectHwp3,
  isHwp3,
} from "./hwp3";

const read = (p: string) => new Uint8Array(readFileSync(p));
const DIR = "test_file/private/hwp3";

// ───────────────────────── 결과 풀기 · 검사 도구 ─────────────────────────

async function parts(hwpx: Uint8Array): Promise<Map<string, Uint8Array>> {
  const m = new Map<string, Uint8Array>();
  for (const e of readZip(hwpx)) m.set(e.name, await inflate(e));
  return m;
}
const text = (b: Uint8Array | undefined) => new TextDecoder("utf-8", { fatal: true }).decode(b ?? new Uint8Array());

/**
 * 엄격한 XML 짜임 검사 (XML 1.0 well-formedness + 이름공간 선언). 틀리면 이유, 맞으면 null.
 * 태그 짝 · 뿌리 하나 · 속성 따옴표 · 같은 속성 두 번 · 개체 참조 · 쓸 수 없는 문자 · 선언 안 된 접두어를 본다.
 */
function xmlError(xml: string): string | null {
  const NAME = /^[A-Za-z_][\w.\-]*(?::[A-Za-z_][\w.\-]*)?/;
  const ENTITY = /^&(amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);/;
  const badChar = (s: string) => {
    for (const ch of s) {
      const c = ch.codePointAt(0)!;
      if ((c < 0x20 && c !== 9 && c !== 10 && c !== 13) || c === 0xfffe || c === 0xffff || (c >= 0xd800 && c <= 0xdfff)) return true;
    }
    return false;
  };
  const checkText = (s: string): string | null => {
    if (badChar(s)) return "쓸 수 없는 문자";
    if (s.includes("]]>")) return "]]> 가 글에 있음";
    for (let i = s.indexOf("&"); i >= 0; i = s.indexOf("&", i + 1)) if (!ENTITY.test(s.slice(i))) return `잘못된 개체 참조 ${s.slice(i, i + 10)}`;
    return null;
  };
  let p = 0;
  if (xml.startsWith("<?xml")) {
    const e = xml.indexOf("?>");
    if (e < 0) return "XML 선언이 닫히지 않음";
    p = e + 2;
  }
  const stack: { name: string; ns: Map<string, string> }[] = [];
  let rootSeen = false;
  let rootClosed = false;
  const scope = () => stack[stack.length - 1]?.ns ?? new Map([["xml", "http://www.w3.org/XML/1998/namespace"]]);
  while (p < xml.length) {
    const lt = xml.indexOf("<", p);
    const chunk = xml.slice(p, lt < 0 ? xml.length : lt);
    if (chunk) {
      if (!stack.length && chunk.trim()) return "뿌리 밖에 글이 있음";
      const err = checkText(chunk);
      if (err) return err;
    }
    if (lt < 0) break;
    p = lt;
    if (xml.startsWith("<!--", p)) {
      const e = xml.indexOf("-->", p + 4);
      if (e < 0) return "주석이 닫히지 않음";
      p = e + 3;
      continue;
    }
    if (xml.startsWith("<?", p)) {
      const e = xml.indexOf("?>", p);
      if (e < 0) return "처리 명령이 닫히지 않음";
      p = e + 2;
      continue;
    }
    if (xml.startsWith("<![CDATA[", p)) {
      const e = xml.indexOf("]]>", p);
      if (e < 0 || !stack.length) return "CDATA 가 잘못됨";
      p = e + 3;
      continue;
    }
    if (xml.startsWith("</", p)) {
      const m = NAME.exec(xml.slice(p + 2));
      if (!m) return "닫는 태그 이름이 없음";
      const after = xml.slice(p + 2 + m[0].length).match(/^\s*>/);
      if (!after) return `닫는 태그 ${m[0]} 가 잘못됨`;
      const top = stack.pop();
      if (!top || top.name !== m[0]) return `태그 짝이 맞지 않음: ${top?.name} / ${m[0]}`;
      if (!stack.length) rootClosed = true;
      p += 2 + m[0].length + after[0].length;
      continue;
    }
    // 여는 태그
    const m = NAME.exec(xml.slice(p + 1));
    if (!m) return `태그 이름이 잘못됨 ${xml.slice(p, p + 20)}`;
    if (rootClosed || (rootSeen && !stack.length)) return "뿌리가 둘 이상";
    rootSeen = true;
    const name = m[0];
    let q = p + 1 + name.length;
    const attrs = new Map<string, string>();
    for (;;) {
      const ws = xml.slice(q).match(/^\s*/)![0];
      q += ws.length;
      if (xml.startsWith("/>", q) || xml[q] === ">") break;
      if (!ws) return `속성 앞에 빈칸이 없음 (${name})`;
      const an = NAME.exec(xml.slice(q));
      if (!an) return `속성 이름이 잘못됨 (${name}) ${xml.slice(q, q + 20)}`;
      q += an[0].length;
      const eq = xml.slice(q).match(/^\s*=\s*(["'])/);
      if (!eq) return `속성 값이 따옴표로 싸이지 않음 (${name} ${an[0]})`;
      q += eq[0].length;
      const close = xml.indexOf(eq[1], q);
      if (close < 0) return "속성 값이 닫히지 않음";
      const value = xml.slice(q, close);
      if (value.includes("<")) return `속성 값에 < (${name} ${an[0]})`;
      const err = checkText(value);
      if (err) return `${err} (${name} ${an[0]})`;
      if (attrs.has(an[0])) return `같은 속성 두 번 (${name} ${an[0]})`;
      attrs.set(an[0], value);
      q = close + 1;
    }
    const ns = new Map(scope());
    for (const [k, v] of attrs) if (k.startsWith("xmlns:")) ns.set(k.slice(6), v);
    const prefixOk = (n: string) => !n.includes(":") || n.startsWith("xmlns:") || ns.has(n.split(":")[0]);
    if (!prefixOk(name)) return `선언 안 된 접두어 ${name}`;
    for (const k of attrs.keys()) if (!prefixOk(k)) return `선언 안 된 접두어 ${k} (${name})`;
    if (xml.startsWith("/>", q)) {
      if (!stack.length) rootClosed = true;
      p = q + 2;
    } else {
      stack.push({ name, ns });
      p = q + 1;
    }
  }
  if (stack.length) return `닫히지 않은 태그 ${stack[stack.length - 1].name}`;
  if (!rootSeen) return "뿌리 요소가 없음";
  return null;
}

/** HWPX 리더 (src-tauri/src/formats/hwpx.rs) 가 따라가는 참조가 모두 이어지는지. 틀린 것 목록 */
function referenceErrors(files: Map<string, Uint8Array>): string[] {
  const errs: string[] = [];
  const names = [...files.keys()];
  if (names[0] !== "mimetype" || text(files.get("mimetype")) !== "application/hwp+zip") errs.push("mimetype 이 맨 앞이 아님");
  const hpf = text(files.get("Contents/content.hpf"));
  const items = new Map<string, { href: string; mime: string }>();
  for (const m of hpf.matchAll(/<opf:item ([^>]*)\/>/g)) {
    const a = (k: string) => m[1].match(new RegExp(`${k}="([^"]*)"`))?.[1] ?? "";
    items.set(a("id"), { href: a("href"), mime: a("media-type") });
  }
  const sections = [...hpf.matchAll(/<opf:itemref idref="([^"]+)"/g)].map((m) => items.get(m[1])?.href).filter((h) => h?.startsWith("Contents/section"));
  if (!sections.length) errs.push("spine 에 구역이 없음");
  for (const s of sections) if (!files.has(s!)) errs.push(`구역 파일 없음 ${s}`);
  const header = text(files.get("Contents/header.xml"));
  if (!header) errs.push("header.xml 없음");
  const ids = (tag: string) => new Set([...header.matchAll(new RegExp(`<hh:${tag} id="(\\d+)"`, "g"))].map((m) => m[1]));
  const charPr = ids("charPr");
  const paraPr = ids("paraPr");
  const fills = ids("borderFill");
  const tabPr = ids("tabPr");
  const styles = ids("style");
  const fontCnt = new Map([...header.matchAll(/<hh:fontface lang="(\w+)" fontCnt="(\d+)"/g)].map((m) => [m[1].toLowerCase(), Number(m[2])]));
  for (const [lang, n] of fontCnt) {
    const real = (header.match(new RegExp(`<hh:fontface lang="${lang.toUpperCase()}"[^>]*>([\\s\\S]*?)</hh:fontface>`))?.[1].match(/<hh:font /g) ?? []).length;
    if (real !== n || n < 1) errs.push(`글꼴 수 ${lang} ${n}/${real}`);
  }
  for (const m of header.matchAll(/<hh:fontRef ([^>]*)\/>/g))
    for (const a of m[1].matchAll(/(\w+)="(\d+)"/g)) if (Number(a[2]) >= (fontCnt.get(a[1]) ?? 0)) errs.push(`글꼴 번호 범위 밖 ${a[0]}`);
  const itemCnt = (list: string, tag: string) => {
    const n = Number(header.match(new RegExp(`<hh:${list} itemCnt="(\\d+)"`))?.[1] ?? -1);
    if (n !== ids(tag).size) errs.push(`${list} itemCnt ${n} / ${ids(tag).size}`);
  };
  itemCnt("charProperties", "charPr");
  itemCnt("paraProperties", "paraPr");
  itemCnt("borderFills", "borderFill");
  itemCnt("tabProperties", "tabPr");
  itemCnt("styles", "style");
  const check = (xml: string, attr: string, set: Set<string>, where: string) => {
    for (const m of xml.matchAll(new RegExp(` ${attr}="([^"]*)"`, "g"))) if (!set.has(m[1])) errs.push(`${where}: ${attr}=${m[1]} 이 정의에 없음`);
  };
  check(header, "borderFillIDRef", fills, "header");
  check(header, "tabPrIDRef", tabPr, "header");
  check(header, "paraPrIDRef", paraPr, "header");
  check(header, "charPrIDRef", new Set([...charPr, "4294967295"]), "header");
  for (const s of sections) {
    const sec = text(files.get(s!));
    check(sec, "charPrIDRef", charPr, s!);
    check(sec, "paraPrIDRef", paraPr, s!);
    check(sec, "borderFillIDRef", fills, s!);
    check(sec, "styleIDRef", styles, s!);
    for (const m of sec.matchAll(/binaryItemIDRef="([^"]*)"/g)) {
      const it = items.get(m[1]);
      if (!it || !it.mime.startsWith("image/") || !files.has(it.href)) errs.push(`그림 ${m[1]} 이 패키지에 없음`);
    }
    if (!/<hp:secPr[\s>]/.test(sec) || !/<hp:pagePr /.test(sec)) errs.push("구역 정의 · 용지 설정 없음");
  }
  return errs;
}

/** 모든 XML 이 엄격 검사를 통과하고 참조가 이어지는지 */
async function validate(hwpx: Uint8Array): Promise<Map<string, Uint8Array>> {
  const files = await parts(hwpx);
  for (const [name, data] of files) {
    if (!/\.(xml|hpf)$/.test(name)) continue;
    expect(xmlError(text(data)), name).toBeNull();
  }
  expect(referenceErrors(files)).toEqual([]);
  return files;
}

/** 문단 (hp:p) 마다 자기 글 — 겹친 문단은 따로 */
function paragraphs(sec: string): string[] {
  const out: string[] = [];
  const stack: string[] = [];
  const re = /<hp:p[ >]|<\/hp:p>|<hp:t>([\s\S]*?)<\/hp:t>/g;
  for (let m = re.exec(sec); m; m = re.exec(sec)) {
    if (m[0].startsWith("<hp:p")) stack.push("");
    else if (m[0] === "</hp:p>") out.push(stack.pop() ?? "");
    else if (stack.length)
      stack[stack.length - 1] += (m[1] ?? "")
        .replace(/<hp:tab[^>]*\/>/g, "\t")
        .replace(/<hp:(nbSpace|fwSpace)\/>/g, " ")
        .replace(/<[^>]+>/g, "")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"')
        .replace(/&amp;/g, "&");
  }
  return out;
}
const norm = (s: string) => s.replace(/[\s 　]+/g, " ").trim();
const tables = (sec: string) => [...sec.matchAll(/<hp:tbl [^>]*rowCnt="(\d+)" colCnt="(\d+)"/g)].map((m) => `${m[1]}x${m[2]}`);

async function settles(fn: () => Promise<unknown>, ms: number): Promise<"ok" | "error"> {
  const t0 = Date.now();
  let out: "ok" | "error";
  try {
    await fn();
    out = "ok";
  } catch {
    out = "error";
  }
  expect(Date.now() - t0).toBeLessThan(ms);
  return out;
}

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

// ───────────────────────── 가짜 HWP 3.0 만들기 (형식 문서대로) ─────────────────────────

class Bytes {
  a: number[] = [];
  u8(v: number) {
    this.a.push(v & 255);
    return this;
  }
  u16(v: number) {
    return this.u8(v).u8(v >> 8);
  }
  u32(v: number) {
    return this.u16(v & 0xffff).u16(v >>> 16);
  }
  raw(b: ArrayLike<number>) {
    for (let i = 0; i < b.length; i++) this.a.push(b[i] & 255);
    return this;
  }
  zeros(n: number) {
    for (let i = 0; i < n; i++) this.a.push(0);
    return this;
  }
  str(s: string, n: number) {
    const b = new TextEncoder().encode(s);
    return this.raw(b.slice(0, n)).zeros(n - Math.min(n, b.length));
  }
  /** hchar 문자열 (ASCII 또는 조합형 코드 배열), n 글자 칸 */
  hstr(s: string | number[], n: number) {
    const codes = typeof s === "string" ? [...s].map((c) => c.charCodeAt(0)) : s;
    for (let i = 0; i < n; i++) this.u16(codes[i] ?? 0);
    return this;
  }
  get bytes() {
    return new Uint8Array(this.a);
  }
}

interface CS {
  size?: number;
  attr?: number;
  color?: number;
}
const charShape = (b: Bytes, cs: CS = {}) =>
  b
    .u16(cs.size ?? 250)
    .zeros(7)
    .raw([100, 100, 100, 100, 100, 100, 100])
    .zeros(7)
    .u8(0)
    .u8(cs.color ?? 0)
    .u8(0)
    .u8(cs.attr ?? 0)
    .zeros(4);
const paraShape = (b: Bytes, align = 0, left = 0, indent = 0) => {
  b.u16(left).u16(0).u16(indent & 0xffff).u16(160).u16(0).u8(100).u8(align);
  b.zeros(160); // 탭 40개
  b.u8(1).u8(0).u16(0).zeros(4); // 단 정의
  b.u8(0).u8(0).u8(0).u16(0).zeros(2);
  return b;
};

/** 문단 안 한 조각: hchar 바이트와 글자 모양 칸 수 */
type Piece = { bytes: number[]; slots: number; cs?: CS };
const ch = (s: string | number[], cs?: CS): Piece[] => (typeof s === "string" ? [...s].map((c) => c.charCodeAt(0)) : s).map((c) => ({ bytes: [c & 255, c >> 8], slots: 1, cs }));
const special = (code: number, body: Bytes, slots: number): Piece => ({ bytes: [code, 0, ...body.a, code, 0], slots });
/** 문단 리스트 뒤에 붙는 덩어리가 있는 특수 문자: 코드 · dword · 코드 · 정보 · 문단 리스트들 */
const block = (code: number, info: Bytes, ...lists: Bytes[]): Piece => {
  const b = new Bytes().u16(code).u32(0).u16(code).raw(info.a);
  for (const l of lists) b.raw(l.a);
  return { bytes: b.a, slots: 4 };
};

/** 문단 하나 (끝에 CR). flag = 기타 플래그 (쪽 나눔 등) */
function para(pieces: Piece[], opts: { flag?: number; align?: number; perChar?: boolean; style?: number; left?: number; indent?: number } = {}): Bytes {
  const all = [...pieces, { bytes: [13, 0], slots: 1 }];
  const nch = all.reduce((n, p) => n + p.slots, 0);
  const b = new Bytes().u8(0).u16(nch).u16(0).u8(opts.perChar ? 1 : 0).u8(opts.flag ?? 0).u32(0).u8(opts.style ?? 0);
  charShape(b);
  paraShape(b, opts.align ?? 0, opts.left ?? 0, opts.indent ?? 0);
  if (opts.perChar) {
    for (const p of all) {
      for (let i = 0; i < p.slots; i++) {
        if (i === 0 && p.cs) charShape(b.u8(0), p.cs);
        else b.u8(1);
      }
    }
  }
  for (const p of all) b.raw(p.bytes);
  return b;
}
/** 빈 문단 (문단 리스트 끝) */
const endPara = () => charShape(new Bytes().u8(0).u16(0).u16(0).u8(0).u8(0).u32(0).u8(0));
const list = (...ps: Bytes[]) => {
  const b = new Bytes();
  for (const p of ps) b.raw(p.a);
  return b.raw(endPara().a);
};

const PNG = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));

/** 형식 문서의 구조대로 만든 작은 HWP 3.0 문서 */
function makeHwp3(opts: { compress?: boolean; encrypted?: boolean; signature?: string } = {}): Uint8Array {
  const out = new Bytes();
  out.str(opts.signature ?? "HWP Document File V3.00 \x1a\x01\x02\x03\x04\x05", 30);
  // 문서 정보 128
  const info = new Bytes().u16(0).u16(0).u8(3).u8(0).u16(21047).u16(14882);
  info.u16(1417).u16(1063).u16(2126).u16(1771).u16(1063).u16(1063).u16(0); // 위 · 아래 · 왼 · 오른 · 머리말 · 꼬리말 · 제본
  info.u32(0).u16(0).u8(0).u8(0).zeros(40).zeros(24);
  info.u16(opts.encrypted ? 1 : 0).u16(1).u16(1).u16(0).u16(0).u16(0).u16(0).u8(0).u8(0);
  info.zeros(8).u16(0).u8(0).u8(0).u8(opts.compress ? 1 : 0).u8(1).u16(0);
  expect(info.a.length).toBe(128);
  out.raw(info.a);
  // 문서 요약 1008
  out.hstr("Synthetic", 56).hstr("", 56 * 8);
  // 압축 영역: 글꼴 · 스타일 · 문단 · 추가 정보 블록 #1
  const body = new Bytes();
  for (let lang = 0; lang < 7; lang++) body.u16(1).str(lang === 0 ? "Batang" : "Times", 40);
  body.u16(1).str("Normal", 20);
  charShape(body);
  paraShape(body);

  const HAN = 0xd065; // 한
  const GEUL = 0x8b69; // 글
  const p1 = para([...ch("B", { attr: 2 }), ...ch("I", { attr: 1 }), special(9, new Bytes().u16(1000).u16(1), 4), ...ch([HAN, GEUL]), special(30, new Bytes(), 2), ...ch("end")], { perChar: true, flag: 2 });
  const p2 = para(ch("after break"), { align: 3 });
  // 표 2×2, 첫 줄은 두 칸 병합
  const tinfo = new Bytes().zeros(8).u8(0).u8(0).u16(0).u16(0).u16(0).u16(10);
  for (let i = 0; i < 12; i++) tinfo.u16(i < 8 ? 0 : 140);
  tinfo.u16(2000).u16(1000).zeros(6).u16(2000).u16(1000).u16(0).zeros(4).zeros(8).u16(0).u16(0).u16(0).u16(0).u16(0).u16(3).u16(0);
  expect(tinfo.a.length).toBe(84);
  const cell = (x: number, y: number, w: number, h: number) => new Bytes().u8(0).u8(0).u16(0).u16(x).u16(y).u16(w).u16(h).u16(0).u16(h).zeros(2).u8(1).u8(1).raw([1, 1, 1, 1]).u8(0).u8(0).u8(0);
  const cells = new Bytes().raw(cell(0, 0, 2000, 500).a).raw(cell(0, 500, 1000, 500).a).raw(cell(1000, 500, 1000, 500).a);
  const table = block(10, new Bytes().raw(tinfo.a).raw(cells.a), list(para(ch("TOP"))), list(para(ch("LEFT"))), list(para(ch("RIGHT"))), list());
  const p3 = para([table]);
  // 머리말 · 꼬리말 · 각주 · 날짜 코드
  const header = block(16, new Bytes().zeros(8).u8(0).u8(0), list(para(ch("HEADER TEXT"))));
  const footer = block(16, new Bytes().zeros(8).u8(1).u8(0), list(para(ch("FOOTER TEXT"))));
  const note = block(17, new Bytes().zeros(8).u16(0).u16(0).u16(0), list(para(ch("NOTE TEXT"))));
  const date = special(8, new Bytes().hstr("1-2-3", 40).u16(1997).u16(5).u16(3).u16(14).u16(9).u16(30), 48);
  // 예약 특수 문자: 코드 · 길이 · 코드 · 자료 (규약대로 건너뛰어야 한다)
  const skip27: Piece = { bytes: new Bytes().u16(27).u32(6).u16(27).zeros(6).a, slots: 4 };
  // 선 (특수 문자 14): 가로 2000 hunit, 빨강
  const linfo = new Bytes().zeros(8).u8(0).u8(1).u16(0).u16(0).zeros(2).u16(14).zeros(24).u16(2000).u16(0).zeros(14).u8(0).zeros(9);
  linfo.u16(0).u16(0).u16(2000).u16(0).u16(20).u16(0).u16(4);
  expect(linfo.a.length).toBe(84);
  const line: Piece = { bytes: new Bytes().u16(14).u32(0).u16(14).raw(linfo.a).a, slots: 4 };
  const p4 = para([header, footer, ...ch("body"), note, date, skip27, line, ...ch("!")]);
  // 삽입 그림 (그림 정보 348 + 캡션 문단 리스트)
  const pinfo = new Bytes().u32(0).zeros(4).u8(0).u8(0).u16(0).u16(0).u16(0).u16(11);
  for (let i = 0; i < 12; i++) pinfo.u16(0);
  pinfo.u16(1800).u16(900).zeros(6).u16(1800).u16(900).zeros(2).zeros(4).zeros(8).u16(0).u16(0).u8(2).zeros(8).str("HWPpic01", 16).zeros(240).raw([0, 0, 0]).zeros(6);
  expect(pinfo.a.length).toBe(348);
  const pic = block(11, pinfo, list(para(ch("CAPTION"))));
  const p5 = para([pic]);
  body.raw(list(p1, p2, p3, p4, p5).a);
  // 추가 정보 블록 #1: 삽입 그림 (이름 앞 세 글자는 비교하지 않는다)
  body.u32(1).u32(32 + PNG.length).str("XYZpic01", 16).str("PNG", 16).raw(PNG);
  body.u32(0).u32(0);

  if (opts.compress) {
    const raw = body.bytes;
    const z = deflateRawSync(raw);
    out.raw(z).u32(zlibCrc32(raw)).u32(raw.length);
  } else out.raw(body.a);
  // 추가 정보 블록 #2 끝
  out.u32(0x80000000).u32(0);
  return out.bytes;
}

// ───────────────────────── 시험 ─────────────────────────

describe("시험 도구", () => {
  it("엄격한 XML 검사가 틀린 XML 을 잡는다", () => {
    const ok = '<?xml version="1.0"?><a:r xmlns:a="u"><a:b x="1 &amp; 2">t&lt;</a:b><a:c/></a:r>';
    expect(xmlError(ok)).toBeNull();
    const bad = [
      '<a:r xmlns:a="u"><a:b></a:r>', // 짝
      "<r><b:x/></r>", // 선언 안 된 접두어
      '<r x="1" x="2"/>', // 같은 속성
      "<r>a & b</r>", // 개체 참조
      "<r x=1/>", // 따옴표
      "<r/><r/>", // 뿌리 둘
      "<r>\u0001</r>", // 쓸 수 없는 문자
      '<r x="<"/>',
      "<r>",
    ];
    for (const x of bad) expect(xmlError(x), x).not.toBeNull();
  });
});

describe("HWP 3.0 알아보기 · 거절", () => {
  it("머리로 옛 한글 바이너리를 알아본다 (2.x 도 참 — 변환기가 알맞은 말로 거절)", () => {
    expect(isHwp3(makeHwp3())).toBe(true);
    expect(isHwp3(makeHwp3({ signature: "HWP Document File V2.10 \x1a\x01\x02\x03\x04\x05" }))).toBe(true);
    expect(isHwp3(new Uint8Array(10))).toBe(false);
    expect(isHwp3(new TextEncoder().encode("HWP Document File V3.00 x"))).toBe(false); // 30 바이트 미만
    expect(isHwp3(Uint8Array.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, ...new Uint8Array(40)]))).toBe(false); // HWP 5.0 (OLE)
  });

  it("암호 없이 연 암호 문서 · 2.x 이하 · HWP 가 아닌 파일은 정해진 말로 거절한다", async () => {
    await expect(hwp3ToHwpx(makeHwp3({ encrypted: true }))).rejects.toThrow(HWP3_PASSWORD);
    await expect(hwp3ToHwpx(makeHwp3({ signature: "HWP Document File V2.10 \x1a\x01\x02\x03\x04\x05" }))).rejects.toThrow("한글 2.x 이하 형식은 열 수 없습니다");
    await expect(hwp3ToHwpx(makeHwp3({ signature: "HWP Document File V1.20 \x1a\x01\x02\x03\x04\x05" }))).rejects.toThrow("한글 2.x 이하 형식은 열 수 없습니다");
    await expect(hwp3ToHwpx(new TextEncoder().encode("plain text, not a hwp document at all ......"))).rejects.toThrow();
  });
});

describe("HWP 3.0 문자 변환", () => {
  it("조합형 한글 · 낱자 · 한자 · 기호 · 가나 · 선 문자", () => {
    expect(hwp3CharToString(0x41)).toBe("A");
    expect(hwp3CharToString(0xd065)).toBe("한");
    expect(hwp3CharToString(0x8b69)).toBe("글");
    expect(hwp3CharToString(0xb461)).toBe("아"); // ㅇ(13) ㅏ(3) 채움(1)
    expect(hwp3CharToString(0x8841)).toBe("ㄱ"); // 닿소리 하나 → 호환 자모 (한컴 변환과 같게)
    expect(hwp3CharToString(0x8461)).toBe("ㅏ"); // 홀소리 하나
    expect(hwp3CharToString(0x4000)).toBe("伽"); // 한자 첫 글자 (KS X 1001 0xCAA1)
    expect(hwp3CharToString(0x4000 + 4887)).toBe("詰"); // 한자 마지막 (0xFDFE)
    expect(hwp3CharToString(0x4000 + 4888)).toBe("□"); // 범위 밖
    expect(hwp3CharToString(0x3438)).toBe("※"); // KS 0xA1D8
    expect(hwp3CharToString(0x340d)).toBe("～"); // KS 0xA1AD — 한컴 변환처럼 전각 물결
    expect(hwp3CharToString(0x1f01)).toBe("ぁ");
    expect(hwp3CharToString(0x2e01)).toBe("①");
    expect(hwp3CharToString(0x3013 + 9)).toBe("─");
    expect(hwp3CharToString(0x37c0)).toBe("한");
    expect(hwp3CharToString(0x00e9)).toBe("é");
    expect(hwp3CharToString(0x3366)).toBe("□"); // 한컴도 사용자 영역 글자로만 바꾸는 코드
  });

  it("옛한글 조합은 첫가끝 자모로 푼다", () => {
    // 첫소리 ㅿ(0x1140 = 표의 29번) + ㆍ(0x119E = 30번) + 채움 → 현대 음절이 아니므로 자모 둘
    const s = hwp3CharToString(0x8000 | (29 << 10) | (30 << 5) | 1);
    expect([...s].map((c) => c.codePointAt(0)!.toString(16))).toEqual(["1140", "119e"]);
  });
});

describe("raw deflate 풀기", () => {
  it("압축 스트림 끝 자리를 정확히 알려 준다 (뒤에 CRC · 길이 · 블록 #2 가 이어진다)", () => {
    const rand = rng(7);
    const data = Uint8Array.from({ length: 200_000 }, (_, i) => (i % 97 < 60 ? i % 7 : Math.floor(rand() * 256)));
    const z = deflateRawSync(data);
    const src = new Uint8Array(z.length + 20);
    src.set(z);
    src.fill(0xab, z.length);
    const r = inflateRaw(src, 0);
    expect(r.ok).toBe(true);
    expect(r.end).toBe(z.length);
    expect(Buffer.from(r.data).equals(Buffer.from(data))).toBe(true);
    // 저장 블록 (압축 0단계)
    const stored = deflateRawSync(data.subarray(0, 70_000), { level: 0 });
    const s = inflateRaw(stored, 0);
    expect(s.ok && s.end === stored.length && s.data.length === 70_000).toBe(true);
  });

  it("망가진 스트림은 그때까지 푼 것만 돌려준다", () => {
    const data = new TextEncoder().encode("가나다라".repeat(5000));
    const z = deflateRawSync(data);
    const r = inflateRaw(z.subarray(0, z.length >> 1), 0);
    expect(r.ok).toBe(false);
    expect(r.data.length).toBeLessThan(data.length);
  });
});

describe("HWP 3.0 → HWPX (형식 문서대로 만든 문서)", () => {
  it("압축 · 비압축 둘 다 같은 결과를 내고, 리더가 따라가는 참조가 모두 이어진다", async () => {
    const a = await validate(await hwp3ToHwpx(makeHwp3()));
    const b = await validate(await hwp3ToHwpx(makeHwp3({ compress: true })));
    expect(text(a.get("Contents/section0.xml"))).toBe(text(b.get("Contents/section0.xml")));
    expect(text(a.get("Contents/header.xml"))).toBe(text(b.get("Contents/header.xml")));
    const info = inspectHwp3(makeHwp3({ compress: true }));
    expect(info).toMatchObject({ compressed: true, crcOk: true, complete: true, paragraphs: 5, pictures: 1, title: "Synthetic", styles: ["Normal"] });
    expect(info.fonts[0]).toEqual(["Batang"]);
  });

  it("글 · 글자 모양 · 탭 · 묶음 빈칸 · 쪽 나눔 · 정렬", async () => {
    const f = await validate(await hwp3ToHwpx(makeHwp3({ compress: true })));
    const sec = text(f.get("Contents/section0.xml"));
    const head = text(f.get("Contents/header.xml"));
    const ps = paragraphs(sec);
    expect(ps[0]).toBe("BI\t한글 end");
    // 굵게 B · 기울임 I 는 각각 다른 글자 모양
    // 첫 글자 묶음 맨 앞에는 구역 · 단 정의가 들어간다
    const runOf = (t: string) => sec.match(new RegExp(`<hp:run charPrIDRef="(\\d+)">(?:<hp:secPr[\\s\\S]*?</hp:secPr><hp:ctrl>[\\s\\S]*?</hp:ctrl>)?<hp:t>${t}`))?.[1];
    const prOf = (id: string | undefined) => head.match(new RegExp(`<hh:charPr id="${id}" [\\s\\S]*?</hh:charPr>`))?.[0] ?? "";
    expect(prOf(runOf("B"))).toContain("<hh:bold/>");
    expect(prOf(runOf("I"))).toContain("<hh:italic/>");
    expect(prOf(runOf("B"))).toContain('height="1000"'); // 250 hunit = 10pt
    expect(sec).toContain('<hp:tab width="4000" leader="3" type="1"/>');
    expect(sec).toContain("<hp:nbSpace/>");
    // 쪽 나눔 표시는 앞 문단에 저장된다 → 둘째 문단 앞에서 나눈다
    const pTags = [...sec.matchAll(/<hp:p [^>]*>/g)].map((m) => m[0]);
    expect(pTags[1]).toContain('pageBreak="1"');
    expect(pTags[0]).toContain('pageBreak="0"');
    const align = (tag: string) => head.match(new RegExp(`<hh:paraPr id="${tag.match(/paraPrIDRef="(\d+)"/)![1]}"[\\s\\S]*?horizontal="(\\w+)"`))?.[1];
    expect(align(pTags[1])).toBe("CENTER");
    // 용지: A4 세로, 여백 (hunit × 4)
    expect(sec).toMatch(/<hp:pagePr landscape="WIDELY" width="59528" height="84188"/);
    expect(sec).toContain('<hp:margin header="4252" footer="4252" gutter="0" left="8504" right="7084" top="5668" bottom="4252"/>');
  });

  it("표 (병합 · 칸 안 문단) · 머리말 · 꼬리말 · 각주 · 날짜 · 예약 특수 문자 건너뛰기 · 그림", async () => {
    const f = await validate(await hwp3ToHwpx(makeHwp3({ compress: true })));
    const sec = text(f.get("Contents/section0.xml"));
    expect(tables(sec)).toEqual(["2x2"]);
    const tcs = [...sec.matchAll(/<hp:tc [\s\S]*?<hp:t>(\w+)<\/hp:t>[\s\S]*?<hp:cellAddr colAddr="(\d)" rowAddr="(\d)"\/><hp:cellSpan colSpan="(\d)" rowSpan="(\d)"\/>/g)].map((m) => `${m[1]}@${m[3]},${m[2]}:${m[5]}x${m[4]}`);
    expect(tcs).toEqual(["TOP@0,0:1x2", "LEFT@1,0:1x1", "RIGHT@1,1:1x1"]);
    expect(sec).toMatch(/<hp:header [^>]*applyPageType="BOTH"><hp:subList [^>]*>.*HEADER TEXT.*<\/hp:header>/);
    expect(sec).toMatch(/<hp:footer [^>]*><hp:subList [^>]*vertAlign="BOTTOM"[^>]*>.*FOOTER TEXT.*<\/hp:footer>/);
    expect(sec).toMatch(/<hp:footNote number="1" [^>]*><hp:subList [^>]*>.*NOTE TEXT.*<\/hp:footNote>/);
    const ps = paragraphs(sec).map(norm);
    expect(ps).toContain("body1997-5-14!"); // 날짜 코드 "1-2-3" → 년-월-일, 예약 코드 27 은 건너뜀
    // 그림: 추가 정보 블록 #1 의 PNG 가 BinData 로
    const hpf = text(f.get("Contents/content.hpf"));
    expect(hpf).toContain('<opf:item id="image1" href="BinData/image1.png" media-type="image/png" isEmbeded="1"/>');
    expect(Buffer.from(f.get("BinData/image1.png")!).equals(Buffer.from(PNG))).toBe(true);
    expect(sec).toMatch(/<hp:pic [^>]*>.*<hc:img binaryItemIDRef="image1".*<hp:sz width="7200" widthRelTo="ABSOLUTE" height="3600"/);
    expect(sec).toMatch(/<hp:caption side="BOTTOM"[^>]*>.*CAPTION.*<\/hp:caption>/);
    // 선: 글자처럼 놓인 가로선
    expect(sec).toMatch(/<hp:line [^>]*>.*<hp:lineShape color="#FF0000" width="80" style="SOLID".*<hc:startPt x="0" y="0"\/><hc:endPt x="8000" y="0"\/>.*<hp:pos treatAsChar="1"/);
  });

  it("망가뜨린 문서도 멈추지 않는다 (잘림 · 뒤섞인 바이트)", async () => {
    const good = makeHwp3({ compress: true });
    const rand = rng(3001);
    const results: string[] = [];
    for (const frac of [0.2, 0.5, 0.8, 0.95, 0.99]) results.push(await settles(() => hwp3ToHwpx(good.slice(0, Math.floor(good.length * frac))), 8000));
    for (let k = 0; k < 30; k++) {
      const bad = good.slice();
      const n = 1 + Math.floor(rand() * 20);
      for (let i = 0; i < n; i++) bad[1166 + Math.floor(rand() * (bad.length - 1166))] = Math.floor(rand() * 256);
      results.push(await settles(() => hwp3ToHwpx(bad), 8000));
    }
    expect(results.length).toBe(35);
    // 압축 스트림이 망가져도 앞부분이라도 연다 — 모두 오류로 끝나지는 않는다
    expect(results).toContain("ok");
  }, 120_000);
});

// ───────────────────────── 공개 표본 (test_file/private/hwp3 — 저장소에 넣지 않음) ─────────────────────────

const has = (p: string) => existsSync(`${DIR}/${p}`);

describe("공개 표본: LibreOffice hwpfilter 시험 자료", () => {
  it.skipIf(!has("lo-sw/tdf174425_table2x2.hwp"))("tdf174425: 2×2 표와 칸 글 (LibreOffice sw/qa/extras/hwpimport 의 기대값)", async () => {
    const f = await validate(await hwp3ToHwpx(read(`${DIR}/lo-sw/tdf174425_table2x2.hwp`)));
    const sec = text(f.get("Contents/section0.xml"));
    expect(tables(sec)).toEqual(["2x2"]);
    const cells = [...sec.matchAll(/<hp:tc [\s\S]*?<hp:t>([^<]*)<\/hp:t>[\s\S]*?<hp:cellAddr colAddr="(\d)" rowAddr="(\d)"/g)].map((m) => `${"AB"[Number(m[2])]}${Number(m[3]) + 1}=${m[1]}`);
    expect(cells).toEqual(["A1=CELL-A1", "B1=CELL-B1", "A2=CELL-A2", "B2=CELL-B2"]);
    expect(paragraphs(sec).map(norm).filter(Boolean)).toEqual(["BEFORE-TABLE", "CELL-A1", "CELL-B1", "CELL-A2", "CELL-B2", "AFTER-TABLE"]);
  });

  it.skipIf(!has("pass/hangul97-3.0.hwp"))("hangul97-3.0: 영문 · 한글 문단", async () => {
    const f = await validate(await hwp3ToHwpx(read(`${DIR}/pass/hangul97-3.0.hwp`)));
    expect(paragraphs(text(f.get("Contents/section0.xml"))).map(norm)).toEqual(["Hello OpenOffice.org!", "안녕하세요 오픈오피스!"]);
  });

  it.skipIf(!has("pass"))("pass 폴더 (퍼징으로 찾은 파일): 8초 안에 끝나고, 열리면 올바른 HWPX", async () => {
    const results: string[] = [];
    for (const name of readdirSync(`${DIR}/pass`)) {
      const bytes = read(`${DIR}/pass/${name}`);
      let out: Uint8Array | null = null;
      const r = await settles(async () => {
        out = await hwp3ToHwpx(bytes);
      }, 8000);
      if (out) await validate(out);
      results.push(`${name}:${r}`);
    }
    // 암호 칸 (오프셋 96) 이 0 이 아닌 퍼징 파일 둘은 암호를 달라는 오류 (넣어도 틀린 암호), 짧게 잘린 하나는 오류
    expect(results).toEqual(["hangul97-3.0.hwp:ok", "ofz44990-1.hwp:error", "ofz44992-1.hwp:error", "ofz44997-1.hwp:error"]);
    await expect(hwp3ToHwpx(read(`${DIR}/pass/ofz44990-1.hwp`))).rejects.toThrow(HWP3_PASSWORD);
    expect(await settles(() => hwp3ToHwpx(read(`${DIR}/pass/ofz44990-1.hwp`), "x"), 8000)).toBe("error");
  });

  it.skipIf(!has("fail"))("fail 폴더 (망가진 파일): 8초 안에 끝나거나 오류", async () => {
    const names = readdirSync(`${DIR}/fail`);
    expect(names.length).toBe(4);
    for (const name of names) {
      let out: Uint8Array | null = null;
      await settles(async () => {
        out = await hwp3ToHwpx(read(`${DIR}/fail/${name}`));
      }, 8000);
      if (out) await validate(out);
    }
    // BK.hwp 는 HWP 5.0 (OLE) 파일
    await expect(hwp3ToHwpx(read(`${DIR}/fail/BK.hwp`))).rejects.toThrow("HWP 3.0 문서가 아닙니다");
  }, 60_000);
});

/** rhwp 표본: 같은 문서를 한컴오피스가 HWPX 로 바꾼 파일과 대조 */
const PAIRS: [string, string, number][] = [
  // [HWP 3.0, 한컴 변환 HWPX, 문단 글이 같아야 하는 비율]
  ["hwp3-sample.hwp", "hwp3-sample-hwpx.hwpx", 1],
  ["hwp3-sample5.hwp", "hwp3-sample5-hwpx.hwpx", 1],
  ["hwp3-sample13.hwp", "hwp3-sample13-hwp5.hwpx", 1],
  ["hwp3-sample14.hwp", "hwp3-sample14-hwp5.hwpx", 1],
  ["hwp3-sample19.hwp", "hwp3-sample19-hwpx.hwpx", 1],
  // 선 문자 (한컴은 사용자 영역 글자로, 여기서는 상자 그리기 글자로) · 한컴 전용 기호가 든 문단만 다르다
  ["hwp3-sample11.hwp", "hwp3-sample11-hwpx.hwpx", 0.985],
  ["hwp3-sample16.hwp", "hwp3-sample16-hwp5.hwpx", 0.97],
];

describe("공개 표본: 한컴 변환 결과와 대조 (rhwp samples)", () => {
  for (const [hwp, ref, ratio] of PAIRS) {
    it.skipIf(!has(`rhwp/${hwp}`) || !has(`rhwp/${ref}`))(`${hwp}: 문단 글 · 표 격자 · 칸 · 용지 · 그림 크기`, async () => {
      const ours = await validate(await hwp3ToHwpx(read(`${DIR}/rhwp/${hwp}`)));
      const theirs = await parts(read(`${DIR}/rhwp/${ref}`));
      const so = text(ours.get("Contents/section0.xml"));
      const st = text(theirs.get("Contents/section0.xml"));
      const a = paragraphs(so).map(norm).filter(Boolean);
      const b = paragraphs(st).map(norm).filter(Boolean);
      expect(a.length).toBe(b.length);
      const pool = new Map<string, number>();
      for (const t of b) pool.set(t, (pool.get(t) ?? 0) + 1);
      let same = 0;
      for (const t of a) {
        const n = pool.get(t) ?? 0;
        if (n) {
          same++;
          pool.set(t, n - 1);
        }
      }
      expect(same / a.length).toBeGreaterThanOrEqual(ratio);
      // 깨진 글자가 없다
      expect(so).not.toContain("�");
      expect(tables(so)).toEqual(tables(st));
      const cells = (x: string) => [...x.matchAll(/<hp:cellAddr colAddr="(\d+)" rowAddr="(\d+)"\/><hp:cellSpan colSpan="(\d+)" rowSpan="(\d+)"\/>/g)].map((m) => m.slice(1).join(","));
      expect(cells(so)).toEqual(cells(st));
      const page = (x: string) => [x.match(/<hp:pagePr [^>]*>/)?.[0], x.match(/<hp:margin [^>]*>/)?.[0]].join("");
      expect(page(so)).toBe(page(st));
      const pics = (x: string) => [...x.matchAll(/<hp:pic [\s\S]*?<hp:sz width="(\d+)"[^>]*height="(\d+)"/g)].map((m) => `${m[1]}x${m[2]}`);
      expect(pics(so)).toEqual(pics(st));
      const breaks = (x: string) => (x.match(/pageBreak="1"/g) ?? []).length;
      expect(breaks(so)).toBe(breaks(st));
    }, 60_000);
  }

  it.skipIf(!has("rhwp/hwp3-sample19.hwp"))("그리기 개체 안 글상자 글을 옮긴다 (sample19 — 한컴 변환에만 있던 8문단)", async () => {
    const f = await validate(await hwp3ToHwpx(read(`${DIR}/rhwp/hwp3-sample19.hwp`)));
    const sec = text(f.get("Contents/section0.xml"));
    expect(sec).toMatch(/<hp:(rect|ellipse|polygon|container) /);
    const ps = paragraphs(sec).map(norm);
    for (const t of ["window", "event", "frames", "parent/ frame/ self/ top", "location", "history", "screen", "document"]) expect(ps).toContain(t);
  });

  it.skipIf(!has("rhwp/HWP3-password-123456.hwp"))("암호 걸린 실제 문서는 암호를 달라고 한다 (푸는 시험은 '한글 97 문서 암호')", async () => {
    await expect(hwp3ToHwpx(read(`${DIR}/rhwp/HWP3-password-123456.hwp`))).rejects.toThrow(HWP3_PASSWORD);
  });

  it.skipIf(!has("rhwp"))("나머지 표본도 모두 올바른 HWPX 가 되고, 못 바꾼 글자는 정해진 몇 개뿐", async () => {
    const skip = new Set(["HWP3-password-123456.hwp"]);
    const unmapped = new Map<string, number>();
    let n = 0;
    for (const name of readdirSync(`${DIR}/rhwp`).filter((x) => x.endsWith(".hwp") && !skip.has(x))) {
      const bytes = read(`${DIR}/rhwp/${name}`);
      const t0 = Date.now();
      await validate(await hwp3ToHwpx(bytes));
      expect(Date.now() - t0, name).toBeLessThan(20_000);
      const info = inspectHwp3(bytes);
      expect(info.complete && info.crcOk !== false, name).toBe(true);
      for (const [code, k] of info.unmapped) unmapped.set(code.toString(16), (unmapped.get(code.toString(16)) ?? 0) + k);
      n++;
    }
    expect(n).toBe(22);
    // 한컴 변환도 유니코드가 아닌 사용자 영역 (U+F0288 ~ · U+F03C5) 으로만 바꾸는 코드들 + 표 캡션 표본의 0x2BCE
    expect([...unmapped.keys()].sort()).toEqual(["2bce", "2e00", "2e0a", "2e0b", "2e0d", "2e0e", "2e0f", "2e10", "2e11", "2e12", "3366"]);
  }, 120_000);

  it.skipIf(!has("rhwp/hwp3-sample19.hwp"))("실제 표본을 망가뜨려도 8초 안에 끝난다", async () => {
    const good = read(`${DIR}/rhwp/hwp3-sample19.hwp`);
    const rand = rng(19);
    for (const frac of [0.1, 0.4, 0.7, 0.9]) await settles(() => hwp3ToHwpx(good.slice(0, Math.floor(good.length * frac))), 8000);
    for (let k = 0; k < 15; k++) {
      const bad = good.slice();
      for (let i = 0; i < 1 + Math.floor(rand() * 40); i++) bad[1166 + Math.floor(rand() * (bad.length - 1166))] = Math.floor(rand() * 256);
      await settles(() => hwp3ToHwpx(bad), 8000);
    }
  }, 120_000);
});

// ───────────────────────── 한글 97 문서 암호 ─────────────────────────

const toHex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const fromHex = (s: string) => new Uint8Array(Buffer.from(s, "hex"));

/**
 * 시험용 '암호 걸기' — rhwp encrypt_hwp3_password_document 와 같은 방향:
 * 비압축 문서의 본문 앞에 0 으로 채운 확인 블록 256 바이트를 붙여 raw deflate + CRC32 + 길이, 8 의 배수로 0 을 채워 DES-ECB.
 */
function encryptHwp3(plain: Uint8Array, keyBytes: Uint8Array): Uint8Array {
  const bodyStart = 30 + 128 + 1008 + (plain[30 + 126] | (plain[30 + 127] << 8));
  const inner = Buffer.concat([Buffer.alloc(256), Buffer.from(plain.subarray(bodyStart))]);
  const tail = Buffer.alloc(8);
  tail.writeUInt32LE(zlibCrc32(inner) >>> 0, 0);
  tail.writeUInt32LE(inner.length, 4);
  let payload = Buffer.concat([deflateRawSync(inner), tail]);
  payload = Buffer.concat([payload, Buffer.alloc((8 - (payload.length % 8)) % 8)]);
  const out = new Uint8Array(bodyStart + payload.length);
  out.set(plain.subarray(0, bodyStart));
  out.set(desEcb(hwp3DesKey(keyBytes), new Uint8Array(payload), false), bodyStart);
  out[30 + 96] = 2;
  out[30 + 97] = 0;
  out[30 + 124] = 1;
  return out;
}

const CRYPT_DIR = "test_file/private/hwpcrypt";
const hasCrypt = (p: string) => existsSync(`${CRYPT_DIR}/${p}`);

describe("한글 97 문서 암호", () => {
  it("DES: FIPS 46 예제 · 알려진 벡터 · .NET DES (ECB) 로 만든 벡터", () => {
    const k = fromHex("133457799bbcdff1");
    expect(toHex(desEcb(k, fromHex("0123456789abcdef"), false))).toBe("85e813540f0ab405");
    expect(toHex(desEcb(k, fromHex("85e813540f0ab405"), true))).toBe("0123456789abcdef");
    expect(toHex(desEcb(fromHex("0e329232ea6d0d73"), fromHex("8787878787878787"), false))).toBe("0000000000000000");
    // PowerShell [System.Security.Cryptography.DES] (ECB, 채움 없음) 결과 — 40 벡터 120 블록이 모두 같았고 그중 셋
    const net = [
      ["4b6304f69562e168", "ff4199ea1fb201b061b1380d3ca8ff7782662a0429e93214", "bfabe93ba2c4cc0e41ba59200d8ca737f2cb88fa24a37ffb"],
      ["8baf54e41f825b31", "689c5f65b284c5a652e625b467227ca2648d732f37dd3f16", "0bed6187a9b328f224f35ecd24aac59faa839758229e26ea"],
      ["0f855f705e1d90df", "5506a4a0499ac4fda084b143c47dac6832b17f920e2cfa8b", "3fdb85e779aa31a5de5e6720f21506745513ed7f53bd8476"],
    ];
    for (const [key, p, c] of net) {
      expect(toHex(desEcb(fromHex(key), fromHex(p), false))).toBe(c);
      expect(toHex(desEcb(fromHex(key), fromHex(c), true))).toBe(p);
    }
    // 8 의 배수가 아닌 끝 조각은 그대로
    expect(toHex(desEcb(k, fromHex("0123456789abcdef7777"), false))).toBe("85e813540f0ab4057777");
  });

  it("키: UTF-16LE 바이트를 7 바이트 고리에 XOR · 1비트 회전, 56 비트를 7 비트씩 높은 자리에", () => {
    // "1" = [0x31, 0x00] → 고리 [rotl(0x31) = 0x62, rotl(0) = 0, 0 …] → 높은 7 비트 0110001 → 키 [0x62, 0 …]
    expect(toHex(hwp3DesKey(hwp3PasswordCandidates("1")[0]))).toBe("6200000000000000");
    // 8 번째 바이트는 자리 0 으로 돌아와 앞 값과 XOR 한 뒤 돈다: rotl(0x80) = 0x01 → rotl(0x01 ^ 0x02) = 0x06
    expect(toHex(hwp3DesKey(Uint8Array.from([0x80, 0, 0, 0, 0, 0, 0, 0x02])))).toBe("0600000000000000");
    // 7 비트씩 끊기: 고리 첫 바이트 0xff → 키 [0xfe, 0x80, …]
    expect(toHex(hwp3DesKey(Uint8Array.from([0xff])))).toBe("fe80000000000000");
  });

  it("암호 후보: ASCII 는 UTF-16LE 하나, 한글 음절은 + 조합형 (hchar) — 조합형은 hwp3CharToString 의 역", () => {
    expect(hwp3PasswordCandidates("123456").map(toHex)).toEqual(["310032003300340035003600"]);
    expect(hwp3PasswordCandidates("한글a").map(toHex)).toEqual(["5cd500ae6100", "65d0698b6100"]);
    expect(hwp3PasswordCandidates("한€")).toHaveLength(1); // 조합형으로 못 옮기는 글자가 있으면 UTF-16LE 만
    for (let c = 0xac00; c <= 0xd7a3; c++) {
      const j = hwp3PasswordCandidates(String.fromCharCode(c))[1];
      expect(hwp3CharToString(j[0] | (j[1] << 8)), c.toString(16)).toBe(String.fromCharCode(c));
    }
  });

  it("합성 문서: 암호 없음 → HWP3_PASSWORD, 틀림 → 정해진 말, 맞음 → 암호 없는 문서와 같은 HWPX", async () => {
    const plain = makeHwp3();
    const enc = encryptHwp3(plain, hwp3PasswordCandidates("pw-97")[0]);
    expect(hwp3Encrypted(enc)).toBe(true);
    expect(hwp3Encrypted(plain)).toBe(false);
    expect(hwp3Encrypted(makeHwp3({ compress: true }))).toBe(false);
    expect(hwp3Encrypted(new Uint8Array(10))).toBe(false);
    // 2.x 는 머리가 달라 암호를 묻지 않는다 (열 때 '2.x 이하' 로 거절)
    const old = enc.slice();
    old.set(new TextEncoder().encode("2.10"), 19);
    expect(hwp3Encrypted(old)).toBe(false);
    await expect(hwp3ToHwpx(enc)).rejects.toThrow(HWP3_PASSWORD);
    expect(() => inspectHwp3(enc)).toThrow(HWP3_PASSWORD);
    for (const pw of ["", "pw-98", "PW-97", "pw-97 "]) await expect(hwp3ToHwpx(enc, pw)).rejects.toThrow(HWP3_WRONG_PASSWORD);
    expect(HWP3_WRONG_PASSWORD).toBe("암호가 맞지 않습니다");
    const ours = await validate(await hwp3ToHwpx(enc, "pw-97"));
    const want = await parts(await hwp3ToHwpx(plain));
    for (const name of ["Contents/section0.xml", "Contents/header.xml", "Contents/content.hpf"]) expect(text(ours.get(name)), name).toBe(text(want.get(name)));
    const info = inspectHwp3(enc, "pw-97");
    expect(info.crcOk).toBe(true);
    expect(info.complete).toBe(true);
    // 암호가 없는 문서는 password 를 줘도 그대로 연다
    expect(text((await parts(await hwp3ToHwpx(plain, "아무거나"))).get("Contents/section0.xml"))).toBe(text(want.get("Contents/section0.xml")));
  });

  it("합성 문서: 한글 암호는 UTF-16LE · 조합형 어느 쪽으로 걸려도 연다", async () => {
    const plain = makeHwp3();
    for (const bytes of hwp3PasswordCandidates("한글97")) {
      const enc = encryptHwp3(plain, bytes);
      await validate(await hwp3ToHwpx(enc, "한글97"));
      await expect(hwp3ToHwpx(enc, "한글98")).rejects.toThrow(HWP3_WRONG_PASSWORD);
    }
  });

  it("합성 문서: 망가진 암호문 · 압축 칸이 꺼진 암호 문서", async () => {
    const enc = encryptHwp3(makeHwp3(), hwp3PasswordCandidates("pw")[0]);
    await expect(hwp3ToHwpx(enc.slice(0, enc.length - 3), "pw")).rejects.toThrow("HWP 3.0 문서가 잘렸거나 망가졌습니다.");
    await expect(hwp3ToHwpx(enc.slice(0, 1166), "pw")).rejects.toThrow("HWP 3.0 문서가 잘렸거나 망가졌습니다.");
    const flipped = enc.slice();
    flipped[flipped.length - 12] ^= 0x40; // 끝 블록 (CRC · 길이 자리) 이 틀어지면 맞는 암호도 확인을 못 한다
    await expect(hwp3ToHwpx(flipped, "pw")).rejects.toThrow(HWP3_WRONG_PASSWORD);
    const raw = enc.slice();
    raw[30 + 124] = 0;
    await expect(hwp3ToHwpx(raw, "pw")).rejects.toThrow("압축하지 않은 암호 한글 97 문서는 열 수 없습니다");
    const rand = rng(97);
    for (let k = 0; k < 10; k++) {
      const bad = enc.slice();
      for (let i = 0; i < 1 + Math.floor(rand() * 20); i++) bad[1166 + Math.floor(rand() * (bad.length - 1166))] = Math.floor(rand() * 256);
      await settles(() => hwp3ToHwpx(bad, "pw"), 8000);
    }
  });

  it.skipIf(!hasCrypt("HWP3-password-123456.hwp"))("실제 표본 (rhwp HWP3-password-123456.hwp): 암호 123456 으로 풀어 바꾼다", async () => {
    const bytes = read(`${CRYPT_DIR}/HWP3-password-123456.hwp`);
    expect(hwp3Encrypted(bytes)).toBe(true);
    await expect(hwp3ToHwpx(bytes)).rejects.toThrow(HWP3_PASSWORD);
    await expect(hwp3ToHwpx(bytes, "wrong-fixture-password")).rejects.toThrow(HWP3_WRONG_PASSWORD);
    await expect(hwp3ToHwpx(bytes, "1234567")).rejects.toThrow(HWP3_WRONG_PASSWORD);
    const t0 = Date.now();
    const f = await validate(await hwp3ToHwpx(bytes, "123456"));
    expect(Date.now() - t0).toBeLessThan(10_000);
    const info = inspectHwp3(bytes, "123456");
    // rhwp hwp3_password_fixture.rs 의 기대값: 문단 365
    expect(info.paragraphs).toBe(365);
    expect(info.crcOk && info.complete).toBe(true);
    expect(info.title).toBe("한글 97 안내문");
    const sec = text(f.get("Contents/section0.xml"));
    expect(sec).not.toContain("�");
    expect(sec).toContain("저희 (주)한글과컴퓨터는 정보화 시대에 걸맞은 새로운 가치를");
    console.log("못 바꾼 글자", [...info.unmapped].map(([c, n]) => `${c.toString(16)}×${n}`).join(" "));
  }, 60_000);

  it.skipIf(!hasCrypt("HWP3-password-123456.hwp") || !hasCrypt("HWP5-nopassword-123456.hwpx"))(
    "실제 표본: 같은 문서를 한컴이 저장한 HWPX (rhwp HWP5-nopassword-123456.hwpx) 와 문단 글이 같다",
    async () => {
      const ours = text((await parts(await hwp3ToHwpx(read(`${CRYPT_DIR}/HWP3-password-123456.hwp`), "123456"))).get("Contents/section0.xml"));
      const theirs = text((await parts(read(`${CRYPT_DIR}/HWP5-nopassword-123456.hwpx`))).get("Contents/section0.xml"));
      const a = paragraphs(ours).map(norm).filter(Boolean);
      // 변환기의 정해 둔 차이 (암호와 무관): 조합형 0xD3C5 를 여기는 '한' 으로, 한컴은 옛한글 자모 ᄒᆞᆫ 으로 쓴다
      const b = paragraphs(theirs).map((t) => norm(t).replace(/ᄒᆞᆫ/g, "한")).filter(Boolean);
      expect(a.length).toBe(b.length);
      const pool = new Map<string, number>();
      for (const t of b) pool.set(t, (pool.get(t) ?? 0) + 1);
      const diff: string[] = [];
      for (const t of a) {
        const n = pool.get(t) ?? 0;
        if (n) pool.set(t, n - 1);
        else diff.push(t);
      }
      const rest = [...pool].flatMap(([t, n]) => Array<string>(n).fill(t));
      // 388 문단 중 다른 15 문단도 모두 변환기의 글자 · 번호 처리 차이다 (암호를 잘못 풀면 문단 수부터 어긋난다):
      // 한컴이 사용자 영역 글자 (U+F0000~) 로 쓰는 머리말 로고 0x37C0~ (여기는 '한글과컴퓨터') · 단추 기호 0x3341 (□),
      // 확장 한자 0x78E7 '拼' (여기는 □), 개요 번호 '가.' ~ '사.' (여기는 글로, 한컴은 문단 번호로)
      expect(diff.length).toBe(15);
      const canon = (s: string) => s.replace(/^[가-사]\. /, "").replace(/[\u{F0000}-\u{FFFFD}]/gu, "□").replace(/^한글과컴퓨터$/, "□□□□□□");
      const alike = (x: string, y: string) => {
        const p = [...canon(x)];
        const q = [...canon(y)];
        return p.length === q.length && p.every((c, i) => c === q[i] || c === "□" || q[i] === "□");
      };
      for (const t of diff) {
        const i = rest.findIndex((r) => alike(t, r));
        expect(i, t).toBeGreaterThanOrEqual(0);
        rest.splice(i, 1);
      }
      expect(rest).toEqual([]);
      expect(tables(ours)).toEqual(tables(theirs));
      const page = (x: string) => [x.match(/<hp:pagePr [^>]*>/)?.[0], x.match(/<hp:margin [^>]*>/)?.[0]].join("");
      expect(page(ours)).toBe(page(theirs));
    },
    60_000,
  );
});
