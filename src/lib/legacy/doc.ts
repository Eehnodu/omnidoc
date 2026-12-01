/**
 * Word 97-2003 (.doc, [MS-DOC]) → .docx 변환.
 *
 * OLE 복합 파일의 WordDocument · 0Table/1Table · Data 스트림을 읽어 OOXML 패키지 바이트를 만든다.
 * 옮기는 것: 본문 글 (조각 표 — 압축 cp1252 · UTF-16), 글자 서식 (CHPX), 문단 서식 (PAPX · 큰 PAPX),
 * 스타일 (STSH), 글꼴 (SttbfFfn), 표 (TAP — 칸 너비 · 병합 · 테두리 · 음영, 겹친 표), 목록 (PlfLst/PlfLfo),
 * 인라인 그림 (PICF + OfficeArt BLIP), 떠 있는 그림 · 글상자 (FSPA + OfficeArt), 머리말/꼬리말, 각주/미주,
 * 메모, 책갈피, 하이퍼링크, 필드 (한 문단 안이면 단순 필드, 아니면 결과 글만), 변경 내용 추적 (삽입 · 삭제),
 * 구역 (쪽 크기 · 방향 · 여백 · 단 · 쪽 번호 · 격자).
 * 못 옮기는 것 (도형 · OLE 개체 본체 · 매크로 등) 은 글이 있으면 글만 남긴다.
 */
import { Cfb } from "../cfb";
import { makeEntry, writeZip, type ZipEntry } from "../../component/viewer/slide/zip";

type Bytes = Uint8Array;

// ───────────────────────── 바이트 읽기 ─────────────────────────

const u8 = (b: Bytes, o: number): number => (o >= 0 && o < b.length ? b[o] : 0);
const u16 = (b: Bytes, o: number): number => u8(b, o) | (u8(b, o + 1) << 8);
const i16 = (b: Bytes, o: number): number => (u16(b, o) << 16) >> 16;
const u32 = (b: Bytes, o: number): number => (u16(b, o) | (u16(b, o + 2) << 16)) >>> 0;
const i32 = (b: Bytes, o: number): number => u32(b, o) | 0;

function utf16(b: Bytes, o: number, n: number): string {
  let s = "";
  for (let i = 0; i < n && o + i * 2 + 1 < b.length; i++) s += String.fromCharCode(u16(b, o + i * 2));
  return s;
}

/** 0 으로 끝나는 UTF-16 */
function utf16z(b: Bytes, o: number, max: number): string {
  let s = "";
  for (let i = 0; i < max && o + i * 2 + 1 < b.length; i++) {
    const c = u16(b, o + i * 2);
    if (!c) break;
    s += String.fromCharCode(c);
  }
  return s;
}

const CP1252_HIGH = [
  0x20ac, 0x81, 0x201a, 0x192, 0x201e, 0x2026, 0x2020, 0x2021, 0x2c6, 0x2030, 0x160, 0x2039, 0x152, 0x8d, 0x17d, 0x8f, 0x90, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013,
  0x2014, 0x2dc, 0x2122, 0x161, 0x203a, 0x153, 0x9d, 0x17e, 0x178,
];
const cp1252 = (b: number): number => (b >= 0x80 && b < 0xa0 ? CP1252_HIGH[b - 0x80] : b);

/** XML 글 · 속성 이스케이프 (XML 에 못 쓰는 문자는 뺀다) */
function esc(s: string): string {
  let out = "";
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    if (c === 0x26) out += "&amp;";
    else if (c === 0x3c) out += "&lt;";
    else if (c === 0x3e) out += "&gt;";
    else if (c === 0x22) out += "&quot;";
    else if ((c < 0x20 && c !== 9 && c !== 10 && c !== 13) || c === 0xfffe || c === 0xffff || (c >= 0xd800 && c <= 0xdfff)) continue;
    else out += ch;
  }
  return out;
}

const hex2 = (n: number) => n.toString(16).padStart(2, "0").toUpperCase();
const hex4 = (n: number) => n.toString(16).padStart(4, "0").toUpperCase();
const hex8 = (n: number) => (n >>> 0).toString(16).padStart(8, "0").toUpperCase();

// ───────────────────────── sprm ─────────────────────────

interface Sprm {
  op: number;
  a: Bytes;
}

/** grpprl → sprm 목록 ([MS-DOC] 2.2.5.1 — spra 로 피연산자 크기) */
function parseGrpprl(g: Bytes): Sprm[] {
  const out: Sprm[] = [];
  let i = 0;
  while (i + 2 <= g.length) {
    const op = u16(g, i);
    i += 2;
    let start = i;
    let len: number;
    switch (op >> 13) {
      case 0:
      case 1:
        len = 1;
        break;
      case 2:
      case 4:
      case 5:
        len = 2;
        break;
      case 3:
        len = 4;
        break;
      case 7:
        len = 3;
        break;
      default:
        if (op === 0xd608 || op === 0xd606) {
          // sprmTDefTable: 2바이트 크기 (나머지 + 1)
          len = Math.max(0, u16(g, i) - 1);
          start = i + 2;
        } else if (op === 0xc615 && g[i] === 255) {
          const del = u8(g, i + 1);
          const add = u8(g, i + 2 + del * 4);
          len = 1 + del * 4 + 1 + add * 3;
          start = i + 1;
        } else {
          len = u8(g, i);
          start = i + 1;
        }
    }
    if (start + len > g.length) break;
    out.push({ op, a: g.subarray(start, start + len) });
    i = start + len;
  }
  return out;
}

// ───────────────────────── 색 · 테두리 · 음영 ─────────────────────────

const ICO_HEX = ["auto", "000000", "0000FF", "00FFFF", "00FF00", "FF00FF", "FF0000", "FFFF00", "FFFFFF", "000080", "008080", "008000", "800080", "800000", "808000", "808080", "C0C0C0"];
const ICO_HIGHLIGHT = ["none", "black", "blue", "cyan", "green", "magenta", "red", "yellow", "white", "darkBlue", "darkCyan", "darkGreen", "darkMagenta", "darkRed", "darkYellow", "darkGray", "lightGray"];
const icoHex = (i: number) => ICO_HEX[i] ?? "auto";

/** COLORREF (r, g, b, fAuto) */
function colorref(b: Bytes, o: number): string {
  if (u8(b, o + 3) === 0xff) return "auto";
  return hex2(u8(b, o)) + hex2(u8(b, o + 1)) + hex2(u8(b, o + 2));
}

interface Brc {
  type: number;
  width: number;
  color: string;
  space: number;
  shadow: boolean;
}

/** Brc80 (4 바이트) — 0xFFFFFFFF 는 없음 */
function brc80(b: Bytes, o: number): Brc | null {
  if (u32(b, o) === 0xffffffff) return null;
  const f = u8(b, o + 3);
  return { width: u8(b, o), type: u8(b, o + 1), color: icoHex(u8(b, o + 2)), space: f & 0x1f, shadow: !!(f & 0x20) };
}

/** Brc (8 바이트) */
function brc97(b: Bytes, o: number): Brc | null {
  const type = u8(b, o + 5);
  if (type === 0xff || u32(b, o + 4) === 0xffffffff) return null;
  const f = u16(b, o + 6);
  return { color: colorref(b, o), width: u8(b, o + 4), type, space: f & 0x1f, shadow: !!(f & 0x20) };
}

const BRC_TYPES: Record<number, string> = {
  1: "single", 2: "thick", 3: "double", 5: "single", 6: "dotted", 7: "dashed", 8: "dotDash", 9: "dotDotDash", 10: "triple", 11: "thinThickSmallGap",
  12: "thickThinSmallGap", 13: "thinThickThinSmallGap", 14: "thinThickMediumGap", 15: "thickThinMediumGap", 16: "thinThickThinMediumGap", 17: "thinThickLargeGap",
  18: "thickThinLargeGap", 19: "thinThickThinLargeGap", 20: "wave", 21: "doubleWave", 22: "dashSmallGap", 23: "dashDotStroked", 24: "threeDEmboss",
  25: "threeDEngrave", 26: "outset", 27: "inset",
};

function brcXml(tag: string, brc: Brc): string {
  if (brc.type === 0) return `<w:${tag} w:val="nil"/>`;
  const val = BRC_TYPES[brc.type] ?? "single";
  return `<w:${tag} w:val="${val}" w:sz="${Math.max(2, brc.width)}" w:space="${brc.space}" w:color="${brc.color}"${brc.shadow ? ' w:shadow="1"' : ""}/>`;
}

const IPAT: Record<number, string> = { 0: "clear", 1: "solid", 2: "pct5", 3: "pct10", 4: "pct20", 5: "pct25", 6: "pct30", 7: "pct40", 8: "pct50", 9: "pct60", 10: "pct70", 11: "pct75", 12: "pct80", 13: "pct90" };

function shdXml(fore: string, back: string, ipat: number): string {
  return `<w:shd w:val="${IPAT[ipat] ?? "clear"}" w:color="${fore}" w:fill="${back}"/>`;
}
/** SHD80 (2 바이트) */
function shd80(v: number): string {
  return shdXml(icoHex(v & 0x1f), icoHex((v >> 5) & 0x1f), (v >> 10) & 0x3f);
}
/** SHD (10 바이트) */
function shd97(b: Bytes, o: number): string | undefined {
  const ipat = u16(b, o + 8);
  if (ipat === 0xffff) return undefined;
  return shdXml(colorref(b, o), colorref(b, o + 4), ipat);
}

// ───────────────────────── 언어 · 번호 형식 · 스타일 이름 ─────────────────────────

const LID: Record<number, string> = {
  0x0409: "en-US", 0x0809: "en-GB", 0x0412: "ko-KR", 0x0411: "ja-JP", 0x0804: "zh-CN", 0x0404: "zh-TW", 0x0407: "de-DE", 0x040c: "fr-FR", 0x0410: "it-IT",
  0x0c0a: "es-ES", 0x040a: "es-ES", 0x0419: "ru-RU", 0x0416: "pt-BR", 0x0816: "pt-PT", 0x0413: "nl-NL", 0x041d: "sv-SE", 0x0401: "ar-SA", 0x040d: "he-IL",
};

const NUM_FMT = [
  "decimal", "upperRoman", "lowerRoman", "upperLetter", "lowerLetter", "ordinal", "cardinalText", "ordinalText", "hex", "chicago", "ideographDigital",
  "japaneseCounting", "aiueo", "iroha", "decimalFullWidth", "decimalHalfWidth", "japaneseLegal", "japaneseDigitalTenThousand", "decimalEnclosedCircle",
  "decimalFullWidth2", "aiueoFullWidth", "irohaFullWidth", "decimalZero", "bullet", "ganada", "chosung", "decimalEnclosedFullstop", "decimalEnclosedParen",
  "decimalEnclosedCircleChinese", "ideographEnclosedCircle", "ideographTraditional", "ideographZodiac", "ideographZodiacTraditional", "taiwaneseCounting",
  "ideographLegalTraditional", "taiwaneseCountingThousand", "taiwaneseDigital", "chineseCounting", "chineseLegalSimplified", "chineseCountingThousand",
  "koreanDigital", "koreanCounting", "koreanLegal", "koreanDigital2", "vietnameseCounting", "russianLower", "russianUpper", "none", "numberInDash", "hebrew1",
  "hebrew2", "arabicAlpha", "arabicAbjad", "hindiVowels", "hindiConsonants", "hindiNumbers", "hindiCounting", "thaiLetters", "thaiNumbers", "thaiCounting",
];

/** 내장 스타일 (sti) 의 영어 이름 — Word 가 내장 스타일로 알아보게 */
const STI_NAMES: Record<number, string> = (() => {
  const m: Record<number, string> = { 0: "Normal" };
  for (let i = 1; i <= 9; i++) {
    m[i] = `heading ${i}`;
    m[9 + i] = `index ${i}`;
    m[18 + i] = `toc ${i}`;
  }
  const rest = [
    "Normal Indent", "footnote text", "annotation text", "header", "footer", "index heading", "caption", "table of figures", "envelope address",
    "envelope return", "footnote reference", "annotation reference", "line number", "page number", "endnote reference", "endnote text",
    "table of authorities", "macro", "toa heading", "List", "List Bullet", "List Number", "List 2", "List 3", "List 4", "List 5", "List Bullet 2",
    "List Bullet 3", "List Bullet 4", "List Bullet 5", "List Number 2", "List Number 3", "List Number 4", "List Number 5", "Title", "Closing", "Signature",
    "Default Paragraph Font", "Body Text", "Body Text Indent", "List Continue", "List Continue 2", "List Continue 3", "List Continue 4", "List Continue 5",
    "Message Header", "Subtitle", "Salutation", "Date", "Body Text First Indent", "Body Text First Indent 2", "Note Heading", "Body Text 2", "Body Text 3",
    "Body Text Indent 2", "Body Text Indent 3", "Block Text", "Hyperlink", "FollowedHyperlink", "Strong", "Emphasis", "Document Map", "Plain Text",
  ];
  rest.forEach((n, i) => (m[28 + i] = n));
  const html = [
    "E-mail Signature", "z-Top of Form", "z-Bottom of Form", "Normal (Web)", "HTML Acronym", "HTML Address", "HTML Cite", "HTML Code", "HTML Definition",
    "HTML Keyboard", "HTML Preformatted", "HTML Sample", "HTML Typewriter", "HTML Variable",
  ];
  html.forEach((n, i) => (m[91 + i] = n));
  Object.assign(m, { 105: "Normal Table", 106: "annotation subject", 107: "No List", 179: "List Paragraph", 180: "Quote", 181: "Intense Quote", 261: "Intense Emphasis", 263: "Intense Reference" });
  return m;
})();

// ───────────────────────── 문서 구조 ─────────────────────────

interface Fib {
  nFib: number;
  flags: number;
  ccp: number[]; // text, ftn, hdd, mcr, atn, edn, txbx, hdrTxbx
  fcLcb: (i: number) => [number, number];
  lid: number;
  lidFE: number;
}

// FibRgFcLcb97 의 번호
const FC = {
  stshf: 1, plcffndRef: 2, plcffndTxt: 3, plcfandRef: 4, plcfandTxt: 5, plcfSed: 6, plcfHdd: 11, plcfBteChpx: 12, plcfBtePapx: 13, sttbfFfn: 15,
  sttbfBkmk: 21, plcfBkf: 22, plcfBkl: 23, dop: 31, clx: 33, grpXstAtnOwners: 36, plcSpaMom: 40, plcSpaHdr: 41, plcfendRef: 46, plcfendTxt: 47,
  dggInfo: 50, sttbfRMark: 51, plcftxbxTxt: 56, plcfHdrtxbxTxt: 58, plfLst: 73, plfLfo: 74,
};

function readFib(wd: Bytes): Fib {
  const csw = u16(wd, 0x20);
  const rgLw = 0x22 + csw * 2 + 2;
  const cslw = u16(wd, rgLw - 2);
  const cbPos = rgLw + cslw * 4;
  const cbRgFcLcb = u16(wd, cbPos);
  const rgFcLcb = cbPos + 2;
  const ccp = [3, 4, 5, 6, 7, 8, 9, 10].map((k) => (k < cslw ? Math.max(0, i32(wd, rgLw + k * 4)) : 0));
  return {
    nFib: u16(wd, 2),
    flags: u16(wd, 0x0a),
    ccp,
    fcLcb: (i) => (i < cbRgFcLcb ? [u32(wd, rgFcLcb + i * 8), u32(wd, rgFcLcb + i * 8 + 4)] : [0, 0]),
    lid: u16(wd, 6),
    lidFE: csw > 13 ? u16(wd, 0x22 + 26) : 0,
  };
}

interface Piece {
  cpStart: number;
  cpEnd: number;
  fc: number;
  compressed: boolean;
  prm: number;
}

/** FKP 로 읽은 FC 구간과 grpprl */
class FcRuns {
  starts: number[] = [];
  ends: number[] = [];
  grp: Bytes[] = [];
  istd: number[] = [];
  private last = 0;
  add(s: number, e: number, g: Bytes, istd = 0) {
    this.starts.push(s);
    this.ends.push(e);
    this.grp.push(g);
    this.istd.push(istd);
  }
  sort() {
    const idx = this.starts.map((_, i) => i).sort((a, b) => this.starts[a] - this.starts[b]);
    const pick = <T>(a: T[]) => idx.map((i) => a[i]);
    this.starts = pick(this.starts);
    this.ends = pick(this.ends);
    this.grp = pick(this.grp);
    this.istd = pick(this.istd);
  }
  find(fc: number): number {
    const l = this.last;
    if (l < this.starts.length && this.starts[l] <= fc && fc < this.ends[l]) return l;
    let lo = 0;
    let hi = this.starts.length - 1;
    let ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (this.starts[mid] <= fc) {
        ans = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    if (ans >= 0 && fc < this.ends[ans]) {
      this.last = ans;
      return ans;
    }
    return -1;
  }
}

interface Std {
  istd: number;
  sti: number;
  stk: number;
  base: number;
  next: number;
  name: string;
  papx: Sprm[];
  chpx: Sprm[];
  tapx: Sprm[];
  hidden: boolean;
}

interface Lvl {
  start: number;
  nfc: number;
  jc: number;
  legal: boolean;
  noRestart: boolean;
  follow: number;
  restartLim: number;
  papx: Sprm[];
  chpx: Sprm[];
  text: string;
}

interface Lst {
  lsid: number;
  tplc: number;
  simple: boolean;
  hybrid: boolean;
  rgistd: number[];
  lvls: Lvl[];
}

interface Lfo {
  lsid: number;
  overrides: { ilvl: number; start?: number; lvl?: Lvl }[];
}

interface OaShape {
  spid: number;
  type: number;
  group: boolean;
  props: Map<number, number>;
  groupRect?: [number, number, number, number];
  childRect?: [number, number, number, number];
  children: OaShape[];
  hdr: boolean;
}

interface BlipLoc {
  buf: Bytes;
  off: number;
}

interface Fspa {
  spid: number;
  l: number;
  t: number;
  r: number;
  b: number;
  bx: number;
  by: number;
  wr: number;
  below: boolean;
}

/** .doc 파일을 읽은 결과 */
class DocFile {
  readonly wd: Bytes;
  readonly tbl: Bytes;
  readonly data: Bytes;
  readonly fib: Fib;
  readonly pieces: Piece[] = [];
  readonly prcs: Sprm[][] = [];
  chars: Uint16Array = new Uint16Array(0);
  fcs: Uint32Array = new Uint32Array(0);
  pieceOf: Uint32Array = new Uint32Array(0);
  readonly chp = new FcRuns();
  readonly pap = new FcRuns();
  styles: (Std | undefined)[] = [];
  ftcDefault = [0, 0, 0, 0];
  fonts: string[] = [];
  lsts: Lst[] = [];
  lfos: Lfo[] = [];
  /** 필드 시작 CP → 끝 CP */
  readonly fieldEnd = new Map<number, number>();
  shapes = new Map<number, OaShape>();
  blips: (BlipLoc | undefined)[] = [];
  readonly cfb: Cfb;

  constructor(bytes: Bytes) {
    let cfb: Cfb;
    try {
      cfb = Cfb.open(bytes);
    } catch {
      throw new Error("Word 97-2003 (.doc) 문서가 아닙니다 (OLE 복합 파일이 아님 — Word 2.0 이하이거나 다른 형식일 수 있습니다)");
    }
    this.cfb = cfb;
    const wd = cfb.stream("WordDocument");
    if (!wd || wd.length < 0x200) throw new Error("Word 문서 스트림(WordDocument)이 없습니다 — Word 97-2003 문서가 아닙니다");
    this.wd = wd;
    const ident = u16(wd, 0);
    if (ident !== 0xa5ec) throw new Error("Word 97-2003 문서가 아닙니다 (Word 2.0 이하 등 옛 형식은 열 수 없습니다)");
    const fib = readFib(wd);
    this.fib = fib;
    if (fib.flags & 0x0100) throw new Error("암호가 걸린 Word 97-2003 파일은 열 수 없습니다");
    if (fib.nFib < 0xc0) throw new Error("Word 6.0/95 이하 형식의 .doc 파일은 열 수 없습니다 — Word 에서 97-2003 이후 형식으로 다시 저장해 주세요");
    const tblName = fib.flags & 0x0200 ? "1Table" : "0Table";
    const tbl = cfb.stream(tblName);
    if (!tbl) throw new Error(`표 스트림(${tblName})이 없습니다 — 손상된 .doc 파일입니다`);
    this.tbl = tbl;
    this.data = cfb.stream("Data") ?? new Uint8Array(0);

    this.readClx();
    this.readText();
    this.readBte(FC.plcfBteChpx, false);
    this.readBte(FC.plcfBtePapx, true);
    this.readFonts();
    this.readStyles();
    this.readLists();
    this.readFields();
    this.readDrawings();
  }

  lcb(i: number): [number, number] {
    const [fc, lcb] = this.fib.fcLcb(i);
    if (!lcb || fc + lcb > this.tbl.length) return [0, 0];
    return [fc, lcb];
  }

  private readClx() {
    const [fc, lcb] = this.lcb(FC.clx);
    if (!lcb) throw new Error("조각 표(CLX)가 없습니다 — 손상된 .doc 파일입니다");
    const t = this.tbl;
    let p = fc;
    const end = fc + lcb;
    while (p < end) {
      const clxt = t[p];
      if (clxt === 1) {
        const cb = i16(t, p + 1);
        this.prcs.push(parseGrpprl(t.subarray(p + 3, p + 3 + Math.max(0, cb))));
        p += 3 + Math.max(0, cb);
      } else if (clxt === 2) {
        const lcbPlc = u32(t, p + 1);
        const s = p + 5;
        const n = Math.floor((lcbPlc - 4) / 12);
        for (let i = 0; i < n; i++) {
          const cpStart = u32(t, s + i * 4);
          const cpEnd = u32(t, s + (i + 1) * 4);
          const pcd = s + (n + 1) * 4 + i * 8;
          const fcv = u32(t, pcd + 2);
          const compressed = (fcv & 0x40000000) !== 0;
          const fcRaw = fcv & 0x3fffffff;
          if (cpEnd > cpStart) this.pieces.push({ cpStart, cpEnd, fc: compressed ? fcRaw / 2 : fcRaw, compressed, prm: u16(t, pcd + 6) });
        }
        break;
      } else break;
    }
    if (!this.pieces.length) throw new Error("본문 조각이 없습니다 — 손상된 .doc 파일입니다");
  }

  private readText() {
    const total = this.pieces.reduce((m, p) => Math.max(m, p.cpEnd), 0);
    // 글자는 모두 WordDocument 스트림 안에서 온다 (압축 조각은 한 글자 1바이트) — 그보다 많으면 망가진 조각 표다.
    // 믿고 배열을 잡으면 메모리가 바닥난다 (검토 지적)
    if (total > this.wd.length + 1024) throw new Error("본문 조각 표가 손상된 .doc 파일입니다");
    this.chars = new Uint16Array(total);
    this.fcs = new Uint32Array(total);
    this.pieceOf = new Uint32Array(total);
    const wd = this.wd;
    this.pieces.forEach((p, pi) => {
      for (let cp = p.cpStart, k = 0; cp < p.cpEnd; cp++, k++) {
        const fc = p.compressed ? p.fc + k : p.fc + k * 2;
        this.fcs[cp] = fc;
        this.pieceOf[cp] = pi;
        this.chars[cp] = p.compressed ? cp1252(u8(wd, fc)) : u16(wd, fc);
      }
    });
  }

  private readBte(idx: number, para: boolean) {
    const [fc, lcb] = this.lcb(idx);
    if (!lcb) return;
    const t = this.tbl;
    const n = Math.floor((lcb - 4) / 8);
    const runs = para ? this.pap : this.chp;
    const seen = new Set<number>();
    for (let i = 0; i < n; i++) {
      const pn = u32(t, fc + (n + 1) * 4 + i * 4) & 0x3fffff;
      if (seen.has(pn)) continue;
      seen.add(pn);
      const o = pn * 512;
      if (o + 512 > this.wd.length) continue;
      const page = this.wd.subarray(o, o + 512);
      const crun = page[511];
      for (let k = 0; k < crun; k++) {
        const s = u32(page, k * 4);
        const e = u32(page, (k + 1) * 4);
        if (!para) {
          const b = page[(crun + 1) * 4 + k];
          const g = b ? page.subarray(b * 2 + 1, b * 2 + 1 + page[b * 2]) : new Uint8Array(0);
          runs.add(s, e, g);
        } else {
          const b = page[(crun + 1) * 4 + k * 13];
          if (!b) {
            runs.add(s, e, new Uint8Array(0), 0);
            continue;
          }
          let q = b * 2;
          let len: number;
          const cb = page[q];
          if (cb === 0) {
            len = 2 * page[q + 1];
            q += 2;
          } else {
            len = 2 * cb - 1;
            q += 1;
          }
          const istd = u16(page, q);
          runs.add(s, e, page.subarray(q + 2, Math.min(512, q + len)), istd);
        }
      }
    }
    runs.sort();
  }

  private readFonts() {
    const [fc, lcb] = this.lcb(FC.sttbfFfn);
    if (!lcb) return;
    const t = this.tbl;
    let p = fc;
    if (u16(t, p) === 0xffff) p += 2; // 확장 STTB 표시 (SttbfFfn 은 보통 없다)
    const n = u16(t, p);
    p += 4;
    for (let i = 0; i < n && p < fc + lcb; i++) {
      const cb = t[p];
      this.fonts.push(utf16z(t, p + 40, Math.max(0, (cb - 39) / 2)));
      p += cb + 1;
    }
  }

  font(ftc: number): string | undefined {
    return this.fonts[ftc] || undefined;
  }

  private readStyles() {
    const [fc, lcb] = this.lcb(FC.stshf);
    if (!lcb) return;
    const t = this.tbl;
    const cbStshi = u16(t, fc);
    const si = fc + 2;
    const cstd = u16(t, si);
    const cbBase = u16(t, si + 2) || 10;
    this.ftcDefault = [u16(t, si + 12), u16(t, si + 14), u16(t, si + 16), cbStshi >= 20 ? u16(t, si + 18) : u16(t, si + 16)];
    let p = fc + 2 + cbStshi;
    const end = fc + lcb;
    for (let istd = 0; istd < cstd && p + 2 <= end; istd++) {
      const cb = u16(t, p);
      p += 2;
      if (!cb) {
        this.styles.push(undefined);
        continue;
      }
      const s = p;
      p += cb;
      const w0 = u16(t, s);
      const w1 = u16(t, s + 2);
      const w2 = u16(t, s + 4);
      const sti = w0 & 0xfff;
      const stk = w1 & 0xf;
      const base = w1 >> 4;
      const cupx = w2 & 0xf;
      const next = w2 >> 4;
      const grfstd = u16(t, s + 8);
      let q = s + cbBase;
      const cch = u16(t, q);
      const name = utf16(t, q + 2, cch);
      q += 2 + cch * 2 + 2;
      const upx: Bytes[] = [];
      for (let k = 0; k < cupx && q + 2 <= s + cb; k++) {
        const n = u16(t, q);
        q += 2;
        upx.push(t.subarray(q, Math.min(q + n, s + cb)));
        q += n + (n & 1);
      }
      let papx: Sprm[] = [];
      let chpx: Sprm[] = [];
      let tapx: Sprm[] = [];
      if (stk === 1) {
        papx = upx[0] ? parseGrpprl(upx[0].subarray(2)) : [];
        chpx = upx[1] ? parseGrpprl(upx[1]) : [];
      } else if (stk === 2) {
        chpx = upx[0] ? parseGrpprl(upx[0]) : [];
      } else if (stk === 3) {
        tapx = upx[0] ? parseGrpprl(upx[0]) : [];
        papx = upx[1] ? parseGrpprl(upx[1].subarray(2)) : [];
        chpx = upx[2] ? parseGrpprl(upx[2]) : [];
      } else if (stk === 4) {
        papx = upx[0] ? parseGrpprl(upx[0].subarray(2)) : [];
      }
      this.styles[istd] = { istd, sti, stk, base, next, name, papx, chpx, tapx, hidden: !!(grfstd & 0x0002) };
    }
  }

  private readLvl(p: number): { lvl: Lvl; next: number } {
    const t = this.tbl;
    const flags = u8(t, p + 5);
    const nums = new Set<number>();
    for (let k = 0; k < 9; k++) {
      const x = u8(t, p + 6 + k);
      if (x) nums.add(x - 1);
    }
    const cbChpx = u8(t, p + 24);
    const cbPapx = u8(t, p + 25);
    let q = p + 28;
    const papx = parseGrpprl(t.subarray(q, q + cbPapx));
    q += cbPapx;
    const chpx = parseGrpprl(t.subarray(q, q + cbChpx));
    q += cbChpx;
    const cch = u16(t, q);
    let text = "";
    for (let k = 0; k < cch; k++) {
      const c = u16(t, q + 2 + k * 2);
      text += (nums.has(k) || c < 9) && c < 9 ? `%${c + 1}` : String.fromCharCode(c);
    }
    q += 2 + cch * 2;
    return {
      lvl: {
        start: i32(t, p),
        nfc: u8(t, p + 4),
        jc: flags & 3,
        legal: !!(flags & 4),
        noRestart: !!(flags & 8),
        follow: u8(t, p + 15),
        restartLim: u8(t, p + 26),
        papx,
        chpx,
        text,
      },
      next: q,
    };
  }

  private readLists() {
    const t = this.tbl;
    const [fc, lcb] = this.lcb(FC.plfLst);
    if (lcb) {
      const n = i16(t, fc);
      let p = fc + 2;
      for (let i = 0; i < n; i++, p += 28) {
        const rgistd: number[] = [];
        for (let k = 0; k < 9; k++) rgistd.push(u16(t, p + 8 + k * 2));
        const f = u8(t, p + 26);
        this.lsts.push({ lsid: i32(t, p), tplc: i32(t, p + 4), rgistd, simple: !!(f & 1), hybrid: !!(f & 0x10), lvls: [] });
      }
      for (const l of this.lsts) {
        for (let k = 0; k < (l.simple ? 1 : 9) && p < t.length; k++) {
          const r = this.readLvl(p);
          l.lvls.push(r.lvl);
          p = r.next;
        }
      }
    }
    const [fo, lo] = this.lcb(FC.plfLfo);
    if (lo) {
      const n = u32(t, fo);
      let p = fo + 4;
      const counts: number[] = [];
      for (let i = 0; i < n && i < 0x7fff; i++, p += 16) {
        this.lfos.push({ lsid: i32(t, p), overrides: [] });
        counts.push(u8(t, p + 12));
      }
      for (let i = 0; i < this.lfos.length && p < t.length; i++) {
        p += 4; // cp
        for (let k = 0; k < counts[i]; k++) {
          const start = i32(t, p);
          const fl = u32(t, p + 4);
          p += 8;
          const o: Lfo["overrides"][number] = { ilvl: fl & 0xf };
          if (fl & 0x10) o.start = start;
          if (fl & 0x20) {
            const r = this.readLvl(p);
            o.lvl = r.lvl;
            p = r.next;
          }
          this.lfos[i].overrides.push(o);
        }
      }
    }
  }

  /** 필드 시작 · 끝 짝 (CP 전체를 한 번 훑는다) */
  private readFields() {
    const stack: number[] = [];
    const c = this.chars;
    for (let cp = 0; cp < c.length; cp++) {
      const ch = c[cp];
      if (ch === 0x13) stack.push(cp);
      else if (ch === 0x15 && stack.length) this.fieldEnd.set(stack.pop()!, cp);
    }
  }

  /** OfficeArt (그림 창고 · 도형 목록) */
  private readDrawings() {
    const [fc, lcb] = this.lcb(FC.dggInfo);
    if (!lcb) return;
    const t = this.tbl;
    const end = fc + lcb;
    let p = fc;
    // OfficeArtDggContainer
    if (u16(t, p + 2) === 0xf000) {
      const len = u32(t, p + 4);
      this.walkDgg(p + 8, Math.min(end, p + 8 + len));
      p += 8 + len;
    }
    while (p + 9 <= end) {
      const lbl = t[p];
      p += 1;
      const type = u16(t, p + 2);
      const len = u32(t, p + 4);
      if (type !== 0xf002) break;
      this.walkShapes(p + 8, Math.min(end, p + 8 + len), lbl === 1);
      p += 8 + len;
    }
  }

  private walkDgg(s: number, e: number) {
    const t = this.tbl;
    for (let p = s; p + 8 <= e; ) {
      const type = u16(t, p + 2);
      const len = u32(t, p + 4);
      if (type === 0xf001) {
        for (let q = p + 8; q + 8 <= p + 8 + len; ) {
          const ql = u32(t, q + 4);
          if (u16(t, q + 2) === 0xf007) {
            const body = q + 8;
            const cbName = t[body + 33];
            const size = u32(t, body + 20);
            const delay = u32(t, body + 28);
            if (ql > 36 + cbName + 8) this.blips.push({ buf: t, off: body + 36 + cbName });
            else if (size && delay !== 0xffffffff && delay < this.wd.length) this.blips.push({ buf: this.wd, off: delay });
            else this.blips.push(undefined);
          } else this.blips.push(undefined);
          q += 8 + ql;
        }
      }
      p += 8 + len;
    }
  }

  /** spgrContainer · spContainer 를 따라 도형 나무를 만든다 */
  private walkShapes(s: number, e: number, hdr: boolean): OaShape[] {
    const t = this.tbl;
    const out: OaShape[] = [];
    for (let p = s; p + 8 <= e; ) {
      const type = u16(t, p + 2);
      const len = u32(t, p + 4);
      const body = p + 8;
      const end = Math.min(e, body + len);
      if (type === 0xf003) {
        // 묶음: 첫 spContainer 가 묶음 자신
        const kids = this.walkShapes(body, end, hdr);
        if (kids.length) {
          const g = kids[0];
          g.group = true;
          g.children = kids.slice(1);
          out.push(g);
        }
      } else if (type === 0xf004) {
        const sh = this.readSp(body, end, hdr);
        if (sh) out.push(sh);
      } else if ((u16(t, p) & 0xf) === 0xf) {
        out.push(...this.walkShapes(body, end, hdr));
      }
      p = body + len;
    }
    return out;
  }

  private readSp(s: number, e: number, hdr: boolean): OaShape | undefined {
    const t = this.tbl;
    const sh: OaShape = { spid: 0, type: 0, group: false, props: new Map(), children: [], hdr };
    for (let p = s; p + 8 <= e; ) {
      const vi = u16(t, p);
      const type = u16(t, p + 2);
      const len = u32(t, p + 4);
      const body = p + 8;
      if (type === 0xf00a) {
        sh.type = vi >> 4;
        sh.spid = u32(t, body);
      } else if (type === 0xf00b || type === 0xf122) {
        const n = vi >> 4;
        for (let k = 0; k < n && body + k * 6 + 6 <= body + len; k++) {
          const opid = u16(t, body + k * 6);
          sh.props.set(opid & 0x3fff, u32(t, body + k * 6 + 2));
        }
      } else if (type === 0xf009) {
        sh.groupRect = [i32(t, body), i32(t, body + 4), i32(t, body + 8), i32(t, body + 12)];
      } else if (type === 0xf00f) {
        sh.childRect = [i32(t, body), i32(t, body + 4), i32(t, body + 8), i32(t, body + 12)];
      }
      p = body + len;
    }
    if (sh.spid) this.shapes.set(sh.spid, sh);
    return sh.spid ? sh : undefined;
  }

  /** PlcSpaMom / PlcSpaHdr */
  fspas(hdr: boolean): Map<number, Fspa> {
    const m = new Map<number, Fspa>();
    const [fc, lcb] = this.lcb(hdr ? FC.plcSpaHdr : FC.plcSpaMom);
    if (!lcb) return m;
    const t = this.tbl;
    const n = Math.floor((lcb - 4) / 30);
    for (let i = 0; i < n; i++) {
      const cp = u32(t, fc + i * 4);
      const o = fc + (n + 1) * 4 + i * 26;
      const f = u16(t, o + 20);
      m.set(cp, { spid: u32(t, o), l: i32(t, o + 4), t: i32(t, o + 8), r: i32(t, o + 12), b: i32(t, o + 16), bx: (f >> 1) & 3, by: (f >> 3) & 3, wr: (f >> 5) & 0xf, below: !!(f & 0x4000) });
    }
    return m;
  }

  /** PLC 의 CP 목록 */
  plcCps(idx: number, dataSize: number): { cps: number[]; n: number; fc: number } {
    const [fc, lcb] = this.lcb(idx);
    if (!lcb) return { cps: [], n: 0, fc: 0 };
    const n = dataSize ? Math.floor((lcb - 4) / (4 + dataSize)) : lcb / 4 - 1;
    const cps: number[] = [];
    for (let i = 0; i <= n; i++) cps.push(u32(this.tbl, fc + i * 4));
    return { cps, n, fc };
  }

  /** STTB (확장이면 UTF-16) */
  sttb(idx: number): string[] {
    const [fc, lcb] = this.lcb(idx);
    if (!lcb) return [];
    const t = this.tbl;
    let p = fc;
    const ext = u16(t, p) === 0xffff;
    if (ext) p += 2;
    const n = u16(t, p);
    const cbExtra = u16(t, p + 2);
    p += 4;
    const out: string[] = [];
    for (let i = 0; i < n && p < fc + lcb; i++) {
      if (ext) {
        const cch = u16(t, p);
        out.push(utf16(t, p + 2, cch));
        p += 2 + cch * 2 + cbExtra;
      } else {
        const cch = t[p];
        let s = "";
        for (let k = 0; k < cch; k++) s += String.fromCharCode(cp1252(t[p + 1 + k]));
        out.push(s);
        p += 1 + cch + cbExtra;
      }
    }
    return out;
  }
}

// ───────────────────────── 속성 ─────────────────────────

type Toggle = "b" | "i" | "strike" | "dstrike" | "caps" | "smallCaps" | "vanish" | "outline" | "shadow" | "emboss" | "imprint" | "bCs" | "iCs";
const TOGGLES: Record<number, Toggle> = {
  0x0835: "b", 0x0836: "i", 0x0837: "strike", 0x0838: "outline", 0x0839: "shadow", 0x083a: "smallCaps", 0x083b: "caps", 0x083c: "vanish", 0x2a53: "dstrike",
  0x0858: "emboss", 0x0854: "imprint", 0x085c: "bCs", 0x085d: "iCs",
};
type Toggles = Partial<Record<Toggle, boolean>>;

interface Chp extends Toggles {
  istd?: number;
  fAscii?: string;
  fEA?: string;
  fHAnsi?: string;
  fCs?: string;
  hint?: string;
  color?: string;
  sz?: number;
  szCs?: number;
  highlight?: string;
  u?: string;
  uColor?: string;
  vert?: string;
  spacing?: number;
  position?: number;
  kern?: number;
  w?: number;
  em?: string;
  shd?: string;
  bdr?: Brc | null;
  rtl?: boolean;
  cs?: boolean;
  lang?: string;
  langEA?: string;
  langBidi?: string;
  spec?: boolean;
  pic?: number;
  data?: boolean;
  ole?: boolean;
  sym?: { font?: string; ch: number };
  del?: boolean;
  ins?: boolean;
  ibst?: number;
  ibstDel?: number;
}

const KUL: Record<number, string> = {
  0: "none", 1: "single", 2: "words", 3: "double", 4: "dotted", 6: "thick", 7: "dash", 9: "dotDash", 10: "dotDotDash", 11: "wave", 20: "dottedHeavy",
  23: "dashedHeavy", 25: "dashDotHeavy", 26: "dashDotDotHeavy", 27: "wavyHeavy", 39: "dashLong", 43: "wavyDouble", 55: "dashLongHeavy",
};
const KCD = ["none", "dot", "comma", "circle", "underDot"];

function applyChp(c: Chp, sprms: Sprm[], base: Toggles, doc: DocFile) {
  for (const { op, a } of sprms) {
    const tg = TOGGLES[op];
    if (tg) {
      const v = a[0];
      c[tg] = v === 0 ? false : v === 1 ? true : v === 0x80 ? !!base[tg] : v === 0x81 ? !base[tg] : !!v;
      continue;
    }
    switch (op) {
      case 0x4a30:
        c.istd = u16(a, 0);
        break;
      case 0x4a4f:
        c.fAscii = doc.font(u16(a, 0));
        break;
      case 0x4a50:
        c.fEA = doc.font(u16(a, 0));
        break;
      case 0x4a51:
        c.fHAnsi = doc.font(u16(a, 0));
        break;
      case 0x4a5e:
        c.fCs = doc.font(u16(a, 0));
        break;
      case 0x286f:
        c.hint = a[0] === 1 ? "eastAsia" : a[0] === 2 ? "cs" : undefined;
        break;
      case 0x2a42:
        c.color = icoHex(a[0]);
        break;
      case 0x6870:
        c.color = colorref(a, 0);
        break;
      case 0x4a43:
        c.sz = u16(a, 0);
        break;
      case 0x4a61:
        c.szCs = u16(a, 0);
        break;
      case 0x2a0c:
        c.highlight = ICO_HIGHLIGHT[a[0]] ?? undefined;
        break;
      case 0x2a3e:
        c.u = KUL[a[0]] ?? "single";
        break;
      case 0x6877:
        c.uColor = colorref(a, 0);
        break;
      case 0x2a48:
        c.vert = a[0] === 1 ? "superscript" : a[0] === 2 ? "subscript" : "baseline";
        break;
      case 0x8840:
        c.spacing = i16(a, 0);
        break;
      case 0x4845:
        c.position = i16(a, 0);
        break;
      case 0x484b:
        c.kern = u16(a, 0);
        break;
      case 0x4852:
        c.w = u16(a, 0);
        break;
      case 0x2a34:
        c.em = KCD[a[0]];
        break;
      case 0x4866:
        c.shd = shd80(u16(a, 0));
        break;
      case 0xca71:
        c.shd = shd97(a, 0);
        break;
      case 0x6865:
        c.bdr = brc80(a, 0);
        break;
      case 0xca72:
        c.bdr = brc97(a, 0);
        break;
      case 0x085a:
        c.rtl = !!a[0];
        break;
      case 0x0882:
        c.cs = !!a[0];
        break;
      case 0x486d:
      case 0x4873:
        c.lang = LID[u16(a, 0)];
        break;
      case 0x486e:
      case 0x4874:
        c.langEA = LID[u16(a, 0)];
        break;
      case 0x485f:
        c.langBidi = LID[u16(a, 0)];
        break;
      case 0x0855:
        c.spec = !!a[0];
        break;
      case 0x6a03:
        c.pic = u32(a, 0);
        break;
      case 0x0806:
        c.data = !!a[0];
        break;
      case 0x080a:
        c.ole = !!a[0];
        break;
      case 0x6a09:
        c.sym = { font: doc.font(u16(a, 0)), ch: u16(a, 2) };
        break;
      case 0x0800:
        c.del = !!a[0];
        break;
      case 0x0801:
        c.ins = !!a[0];
        break;
      case 0x4804:
        c.ibst = u16(a, 0);
        break;
      case 0x4863:
        c.ibstDel = u16(a, 0);
        break;
    }
  }
}

const onoff = (tag: string, v: boolean | undefined) => (v === undefined ? "" : v ? `<w:${tag}/>` : `<w:${tag} w:val="0"/>`);

function rPrXml(c: Chp, styleId?: string): string {
  let x = "";
  if (styleId) x += `<w:rStyle w:val="${styleId}"/>`;
  if (c.fAscii || c.fEA || c.fHAnsi || c.fCs || c.hint) {
    x += "<w:rFonts";
    if (c.fAscii) x += ` w:ascii="${esc(c.fAscii)}"`;
    if (c.fHAnsi) x += ` w:hAnsi="${esc(c.fHAnsi)}"`;
    if (c.fEA) x += ` w:eastAsia="${esc(c.fEA)}"`;
    if (c.fCs) x += ` w:cs="${esc(c.fCs)}"`;
    if (c.hint) x += ` w:hint="${c.hint}"`;
    x += "/>";
  }
  x += onoff("b", c.b) + onoff("bCs", c.bCs) + onoff("i", c.i) + onoff("iCs", c.iCs) + onoff("caps", c.caps) + onoff("smallCaps", c.smallCaps);
  x += onoff("strike", c.strike) + onoff("dstrike", c.dstrike) + onoff("outline", c.outline) + onoff("shadow", c.shadow) + onoff("emboss", c.emboss);
  x += onoff("imprint", c.imprint) + onoff("vanish", c.vanish);
  if (c.color) x += `<w:color w:val="${c.color}"/>`;
  if (c.spacing) x += `<w:spacing w:val="${c.spacing}"/>`;
  if (c.w && c.w !== 100) x += `<w:w w:val="${c.w}"/>`;
  if (c.kern) x += `<w:kern w:val="${c.kern}"/>`;
  if (c.position) x += `<w:position w:val="${c.position}"/>`;
  if (c.sz) x += `<w:sz w:val="${c.sz}"/>`;
  if (c.szCs) x += `<w:szCs w:val="${c.szCs}"/>`;
  if (c.highlight) x += `<w:highlight w:val="${c.highlight}"/>`;
  if (c.u) x += `<w:u w:val="${c.u}"${c.uColor && c.uColor !== "auto" ? ` w:color="${c.uColor}"` : ""}/>`;
  if (c.bdr) x += brcXml("bdr", c.bdr);
  if (c.shd) x += c.shd;
  if (c.vert) x += `<w:vertAlign w:val="${c.vert}"/>`;
  x += onoff("rtl", c.rtl) + onoff("cs", c.cs);
  if (c.em && c.em !== "none") x += `<w:em w:val="${c.em}"/>`;
  if (c.lang || c.langEA || c.langBidi) {
    x += "<w:lang";
    if (c.lang) x += ` w:val="${c.lang}"`;
    if (c.langEA) x += ` w:eastAsia="${c.langEA}"`;
    if (c.langBidi) x += ` w:bidi="${c.langBidi}"`;
    x += "/>";
  }
  return x;
}

interface Pap {
  jc?: number;
  left?: number;
  right?: number;
  first?: number;
  before?: number;
  after?: number;
  beforeAuto?: boolean;
  afterAuto?: boolean;
  line?: number;
  lineMult?: boolean;
  keep?: boolean;
  keepNext?: boolean;
  pageBreak?: boolean;
  widow?: boolean;
  ilvl?: number;
  ilfo?: number;
  inTable?: boolean;
  ttp?: boolean;
  itap?: number;
  dtap?: number;
  innerCell?: boolean;
  innerTtp?: boolean;
  outline?: number;
  shd?: string;
  brc: Partial<Record<"top" | "left" | "bottom" | "right" | "between", Brc | null>>;
  tabs: Map<number, string>;
  contextual?: boolean;
  bidi?: boolean;
  kinsoku?: boolean;
  wordWrap?: boolean;
  overflowPunct?: boolean;
  topLinePunct?: boolean;
  autoSpaceDE?: boolean;
  autoSpaceDN?: boolean;
  adjustRight?: boolean;
}

const TAB_JC = ["left", "center", "right", "decimal", "bar", "left", "left", "left"];
const TAB_TLC = ["none", "dot", "hyphen", "underscore", "heavy", "middleDot", "none", "none"];
const BRC_SIDES: Record<number, "top" | "left" | "bottom" | "right" | "between"> = {
  0x6424: "top", 0x6425: "left", 0x6426: "bottom", 0x6427: "right", 0x6428: "between",
};
const BRC_SIDES97: Record<number, "top" | "left" | "bottom" | "right" | "between"> = {
  0xc64e: "top", 0xc64f: "left", 0xc650: "bottom", 0xc651: "right", 0xc652: "between",
};

function newPap(): Pap {
  return { brc: {}, tabs: new Map() };
}

function applyTabs(p: Pap, a: Bytes, close: boolean) {
  let q = 0;
  const nDel = a[q++] ?? 0;
  for (let k = 0; k < nDel; k++) p.tabs.set(i16(a, q + k * 2), `<w:tab w:val="clear" w:pos="${i16(a, q + k * 2)}"/>`);
  q += nDel * 2 * (close ? 2 : 1);
  const nAdd = a[q++] ?? 0;
  for (let k = 0; k < nAdd; k++) {
    const pos = i16(a, q + k * 2);
    const tbd = u8(a, q + nAdd * 2 + k);
    const leader = TAB_TLC[(tbd >> 3) & 7];
    p.tabs.set(pos, `<w:tab w:val="${TAB_JC[tbd & 7]}"${leader !== "none" ? ` w:leader="${leader}"` : ""} w:pos="${pos}"/>`);
  }
}

function applyPap(p: Pap, sprms: Sprm[]) {
  for (const { op, a } of sprms) {
    const side = BRC_SIDES[op];
    if (side) {
      p.brc[side] = brc80(a, 0);
      continue;
    }
    const side97 = BRC_SIDES97[op];
    if (side97) {
      p.brc[side97] = brc97(a, 0);
      continue;
    }
    switch (op) {
      case 0x2403:
      case 0x2461:
        p.jc = a[0];
        break;
      case 0x840f:
      case 0x845e:
        p.left = i16(a, 0);
        break;
      case 0x840e:
      case 0x845d:
        p.right = i16(a, 0);
        break;
      case 0x8411:
      case 0x8460:
        p.first = i16(a, 0);
        break;
      case 0xa413:
        p.before = u16(a, 0);
        break;
      case 0xa414:
        p.after = u16(a, 0);
        break;
      case 0x245b:
        p.beforeAuto = !!a[0];
        break;
      case 0x245c:
        p.afterAuto = !!a[0];
        break;
      case 0x6412:
        p.line = i16(a, 0);
        p.lineMult = u16(a, 2) === 1;
        break;
      case 0x2405:
        p.keep = !!a[0];
        break;
      case 0x2406:
        p.keepNext = !!a[0];
        break;
      case 0x2407:
        p.pageBreak = !!a[0];
        break;
      case 0x2431:
        p.widow = !!a[0];
        break;
      case 0x260a:
        p.ilvl = a[0];
        break;
      case 0x460b:
        p.ilfo = u16(a, 0);
        break;
      case 0x2416:
        p.inTable = !!a[0];
        break;
      case 0x2417:
        p.ttp = !!a[0];
        break;
      case 0x6649:
        p.itap = i32(a, 0);
        break;
      case 0x664a:
        p.dtap = i32(a, 0);
        break;
      case 0x244b:
        p.innerCell = !!a[0];
        break;
      case 0x244c:
        p.innerTtp = !!a[0];
        break;
      case 0x2640:
        p.outline = a[0];
        break;
      case 0x442d:
        p.shd = shd80(u16(a, 0));
        break;
      case 0xc64d:
        p.shd = shd97(a, 0);
        break;
      case 0xc60d:
        applyTabs(p, a, false);
        break;
      case 0xc615:
        applyTabs(p, a, true);
        break;
      case 0x246d:
        p.contextual = !!a[0];
        break;
      case 0x2441:
        p.bidi = !!a[0];
        break;
      case 0x2433:
        p.kinsoku = !!a[0];
        break;
      case 0x2434:
        p.wordWrap = !!a[0];
        break;
      case 0x2435:
        p.overflowPunct = !!a[0];
        break;
      case 0x2436:
        p.topLinePunct = !!a[0];
        break;
      case 0x2437:
        p.autoSpaceDE = !!a[0];
        break;
      case 0x2438:
        p.autoSpaceDN = !!a[0];
        break;
      case 0x2448:
        p.adjustRight = !!a[0];
        break;
    }
  }
}

const JC = ["left", "center", "right", "both", "distribute", "mediumKashida", "left", "highKashida", "lowKashida", "thaiDistribute"];

/** 문단 속성 XML (pStyle · numPr · rPr · sectPr 는 밖에서) */
function pPrXml(p: Pap, o: { pStyle?: string; numPr?: string; rPr?: string; sectPr?: string } = {}): string {
  let x = "";
  if (o.pStyle) x += `<w:pStyle w:val="${o.pStyle}"/>`;
  x += onoff("keepNext", p.keepNext) + onoff("keepLines", p.keep) + onoff("pageBreakBefore", p.pageBreak) + onoff("widowControl", p.widow);
  if (o.numPr) x += o.numPr;
  const sides = (["top", "left", "bottom", "right", "between"] as const).filter((s) => p.brc[s]);
  if (sides.length) x += `<w:pBdr>${sides.map((s) => brcXml(s, p.brc[s]!)).join("")}</w:pBdr>`;
  if (p.shd) x += p.shd;
  if (p.tabs.size) x += `<w:tabs>${[...p.tabs.keys()].sort((a, b) => a - b).map((k) => p.tabs.get(k)).join("")}</w:tabs>`;
  x += onoff("kinsoku", p.kinsoku) + onoff("wordWrap", p.wordWrap) + onoff("overflowPunct", p.overflowPunct) + onoff("topLinePunct", p.topLinePunct);
  x += onoff("autoSpaceDE", p.autoSpaceDE) + onoff("autoSpaceDN", p.autoSpaceDN) + onoff("bidi", p.bidi) + onoff("adjustRightInd", p.adjustRight);
  if (p.before !== undefined || p.after !== undefined || p.line !== undefined || p.beforeAuto !== undefined || p.afterAuto !== undefined) {
    x += "<w:spacing";
    if (p.before !== undefined) x += ` w:before="${p.before}"`;
    if (p.beforeAuto !== undefined) x += ` w:beforeAutospacing="${p.beforeAuto ? 1 : 0}"`;
    if (p.after !== undefined) x += ` w:after="${p.after}"`;
    if (p.afterAuto !== undefined) x += ` w:afterAutospacing="${p.afterAuto ? 1 : 0}"`;
    if (p.line !== undefined) {
      if (p.lineMult) x += ` w:line="${Math.abs(p.line) || 240}" w:lineRule="auto"`;
      else if (p.line < 0) x += ` w:line="${-p.line}" w:lineRule="exact"`;
      else x += ` w:line="${p.line}" w:lineRule="atLeast"`;
    }
    x += "/>";
  }
  if (p.left !== undefined || p.right !== undefined || p.first !== undefined) {
    x += "<w:ind";
    if (p.left !== undefined) x += ` w:left="${p.left}"`;
    if (p.right !== undefined) x += ` w:right="${p.right}"`;
    if (p.first !== undefined) x += p.first < 0 ? ` w:hanging="${-p.first}"` : ` w:firstLine="${p.first}"`;
    x += "/>";
  }
  x += onoff("contextualSpacing", p.contextual);
  if (p.jc !== undefined) x += `<w:jc w:val="${JC[p.jc] ?? "left"}"/>`;
  if (p.outline !== undefined && p.outline < 9) x += `<w:outlineLvl w:val="${p.outline}"/>`;
  if (o.rPr) x += `<w:rPr>${o.rPr}</w:rPr>`;
  if (o.sectPr) x += o.sectPr;
  return x;
}

// ───────────────────────── 표 ─────────────────────────

interface Tc {
  horz: number;
  vert: number;
  valign: number;
  brc: (Brc | null)[];
}

interface Tap {
  centers: number[];
  tcs: Tc[];
  gap?: number;
  height?: number;
  header?: boolean;
  cantSplit?: boolean;
  jc?: number;
  brc: (Brc | null | undefined)[];
  shd: (string | undefined)[];
  vmerge: Map<number, number>;
  valign: Map<number, number>;
  setBrc: Map<number, (Brc | null)[]>;
  istd?: number;
  width?: { w: number; type: string };
  autofit?: boolean;
  pad: Partial<Record<"top" | "left" | "bottom" | "right", number>>;
}

function parseTap(sprms: Sprm[]): Tap {
  const t: Tap = { centers: [], tcs: [], brc: [], shd: [], vmerge: new Map(), valign: new Map(), setBrc: new Map(), pad: {} };
  for (const { op, a } of sprms) {
    switch (op) {
      case 0xd608: {
        const n = a[0] ?? 0;
        t.centers = [];
        for (let k = 0; k <= n; k++) t.centers.push(i16(a, 1 + k * 2));
        const off = 1 + (n + 1) * 2;
        t.tcs = [];
        for (let k = 0; k < n && off + k * 20 + 20 <= a.length; k++) {
          const o = off + k * 20;
          const g = u16(a, o);
          t.tcs.push({ horz: g & 3, vert: (g >> 5) & 3, valign: (g >> 7) & 3, brc: [brc80(a, o + 4), brc80(a, o + 8), brc80(a, o + 12), brc80(a, o + 16)] });
        }
        break;
      }
      case 0xd605:
        for (let k = 0; k < 6; k++) if (a.length >= k * 4 + 4) t.brc[k] = brc80(a, k * 4);
        break;
      case 0xd613:
        for (let k = 0; k < 6; k++) if (a.length >= k * 8 + 8) t.brc[k] = brc97(a, k * 8);
        break;
      case 0xd620:
      case 0xd62f: {
        const first = a[0];
        const lim = a[1];
        const which = a[2];
        const b = op === 0xd620 ? brc80(a, 3) : brc97(a, 3);
        for (let c = first; c < lim; c++) {
          const cur = t.setBrc.get(c) ?? [];
          for (let s = 0; s < 4; s++) if (which & (1 << s)) cur[s] = b;
          t.setBrc.set(c, cur);
        }
        break;
      }
      case 0xd62b:
        t.vmerge.set(a[0], a[1]);
        break;
      case 0xd62c:
        for (let c = a[0]; c < a[1]; c++) t.valign.set(c, a[2]);
        break;
      case 0xd609:
        for (let k = 0; k * 2 + 2 <= a.length; k++) t.shd[k] = u16(a, k * 2) ? shd80(u16(a, k * 2)) : undefined;
        break;
      case 0xd612:
      case 0xd616:
      case 0xd60c: {
        const base = op === 0xd612 ? 0 : op === 0xd616 ? 22 : 44;
        for (let k = 0; k * 10 + 10 <= a.length; k++) {
          const ipat = u16(a, k * 10 + 8);
          const back = colorref(a, k * 10 + 4);
          t.shd[base + k] = ipat === 0 && back === "auto" ? undefined : shd97(a, k * 10);
        }
        break;
      }
      case 0x9602:
        t.gap = i16(a, 0);
        break;
      case 0x9407:
        t.height = i16(a, 0);
        break;
      case 0x3404:
        t.header = !!a[0];
        break;
      case 0x3403:
      case 0x3466:
        t.cantSplit = !!a[0];
        break;
      case 0x5400:
      case 0x548a:
        t.jc = u16(a, 0);
        break;
      case 0x563a:
        t.istd = u16(a, 0);
        break;
      case 0xf614: {
        const fts = a[0];
        const w = u16(a, 1);
        t.width = fts === 2 ? { w, type: "pct" } : fts === 3 ? { w, type: "dxa" } : { w: 0, type: "auto" };
        break;
      }
      case 0x3615:
        t.autofit = !!a[0];
        break;
      case 0xd634: {
        const which = a[2];
        const w = u16(a, 4);
        if (a[3] === 3 || a[3] === 0) {
          if (which & 1) t.pad.top = w;
          if (which & 2) t.pad.left = w;
          if (which & 4) t.pad.bottom = w;
          if (which & 8) t.pad.right = w;
        }
        break;
      }
    }
  }
  return t;
}

// ───────────────────────── 그림 ─────────────────────────

interface Media {
  ext: string;
  bytes: Bytes | Promise<Bytes>;
}

/** 압축된 EMF/WMF 풀기 — 망가진 · 악의적인 파일 (압축 폭탄) 에 메모리가 바닥나지 않게 128MB 에서 멈춘다 */
async function inflateZlib(data: Bytes, limit = 128 * 1024 * 1024): Promise<Bytes> {
  const ds = new DecompressionStream("deflate") as unknown as TransformStream<Uint8Array, Uint8Array>;
  const reader = new Blob([data as BlobPart]).stream().pipeThrough(ds).getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > limit) {
      await reader.cancel();
      throw new Error("그림 압축을 풀면 너무 큽니다");
    }
    parts.push(value);
  }
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** WMF 앞에 placeable 머리말을 붙인다 (크기: 트윕) */
function placeableWmf(wmf: Bytes, wTw: number, hTw: number): Bytes {
  if (u32(wmf, 0) === 0x9ac6cdd7) return wmf;
  const h = new Uint8Array(22);
  const v = new DataView(h.buffer);
  v.setUint32(0, 0x9ac6cdd7, true);
  v.setInt16(6, 0, true);
  v.setInt16(8, 0, true);
  v.setInt16(10, Math.max(1, Math.min(32767, Math.round(wTw))), true);
  v.setInt16(12, Math.max(1, Math.min(32767, Math.round(hTw))), true);
  v.setUint16(14, 1440, true);
  let sum = 0;
  for (let k = 0; k < 10; k++) sum ^= v.getUint16(k * 2, true);
  v.setUint16(20, sum, true);
  const out = new Uint8Array(22 + wmf.length);
  out.set(h);
  out.set(wmf, 22);
  return out;
}

/** OfficeArt BLIP 레코드 → 그림 파일 */
function readBlip(b: Bytes, p: number): Media | undefined {
  if (p + 8 > b.length) return undefined;
  const inst = u16(b, p) >> 4;
  const type = u16(b, p + 2);
  const len = u32(b, p + 4);
  const body = p + 8;
  const end = Math.min(b.length, body + len);
  const uid = inst & 1 ? 32 : 16;
  const bitmap = (ext: string) => ({ ext, bytes: b.slice(body + uid + 1, end) });
  switch (type) {
    case 0xf01e:
      return bitmap("png");
    case 0xf01d:
    case 0xf02a:
      return bitmap("jpeg");
    case 0xf029:
      return bitmap("tiff");
    case 0xf01f: {
      const dib = b.subarray(body + uid + 1, end);
      const hdr = u32(dib, 0);
      const bits = u16(dib, 14);
      const comp = u32(dib, 16);
      const used = u32(dib, 32);
      const pal = (used || (bits <= 8 ? 1 << bits : 0)) * 4 + (comp === 3 ? 12 : 0);
      const out = new Uint8Array(14 + dib.length);
      const v = new DataView(out.buffer);
      out[0] = 0x42;
      out[1] = 0x4d;
      v.setUint32(2, out.length, true);
      v.setUint32(10, 14 + hdr + pal, true);
      out.set(dib, 14);
      return { ext: "bmp", bytes: out };
    }
    case 0xf01a:
    case 0xf01b:
    case 0xf01c: {
      const m = body + uid;
      const cbSave = u32(b, m + 28);
      const compressed = u8(b, m + 32) === 0;
      const raw = b.subarray(m + 34, Math.min(end, m + 34 + cbSave));
      if (type === 0xf01c) return undefined; // PICT 는 Windows Word 가 못 보여 준다
      const ext = type === 0xf01a ? "emf" : "wmf";
      const ptX = i32(b, m + 20);
      const ptY = i32(b, m + 24);
      const fix = (d: Bytes) => (ext === "wmf" ? placeableWmf(d, ptX / 635, ptY / 635) : d);
      return { ext, bytes: compressed ? inflateZlib(raw).then(fix) : fix(raw.slice()) };
    }
  }
  return undefined;
}

/** OfficeArt 레코드들 안에서 첫 BLIP 레코드 위치 */
function findBlip(b: Bytes, s: number, e: number, depth = 0): number {
  for (let p = s; p + 8 <= e && depth < 8; ) {
    const vi = u16(b, p);
    const type = u16(b, p + 2);
    const len = u32(b, p + 4);
    const body = p + 8;
    const next = body + len;
    if (type >= 0xf018 && type <= 0xf117) return p;
    if (type === 0xf007) {
      const inner = body + 36 + u8(b, body + 33);
      if (inner + 8 <= next) {
        const r = findBlip(b, inner, Math.min(next, e), depth + 1);
        if (r >= 0) return r;
      }
    } else if ((vi & 0xf) === 0xf) {
      const r = findBlip(b, body, Math.min(next, e), depth + 1);
      if (r >= 0) return r;
    }
    if (next <= p) break;
    p = next;
  }
  return -1;
}

// ───────────────────────── 쓰기 ─────────────────────────

/** 필드로 남겨도 되는 코드인가 (양식 · 단추 · 개체 연결은 결과 글만 남긴다) */
function fieldKeep(code: string): boolean {
  const name = (code.trim().split(/\s+/)[0] ?? "").toUpperCase();
  return !!name && !/^(FORM|MACROBUTTON|GOTOBUTTON|EMBED|LINK|ADDIN)/.test(name);
}

const NS =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
  'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
  'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office" ' +
  'xmlns:w10="urn:schemas-microsoft-com:office:word"';
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/";
const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const CT_W = "application/vnd.openxmlformats-officedocument.wordprocessingml.";

class Part {
  rels: string[] = [];
  private n = 1;
  add(type: string, target: string, external = false): string {
    const id = `rId${this.n++}`;
    this.rels.push(`<Relationship Id="${id}" Type="${REL}${type}" Target="${esc(target)}"${external ? ' TargetMode="External"' : ""}/>`);
    return id;
  }
  xml(): string {
    return `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${this.rels.join("")}</Relationships>`;
  }
}

type StoryKind = "main" | "ftn" | "edn" | "hdr" | "txbx" | "atn";

interface Para {
  start: number;
  end: number;
  mark: number;
  istd: number;
  pap: Pap;
  /** 문단 표시의 PAPX sprm (표 행 끝이면 TAP 도) */
  sprms: Sprm[];
  depth: number;
  sec: number;
}

type Block = { t: "p"; p: Para } | { t: "tbl"; rows: { cells: Block[][]; tap?: Para }[] };

interface Field {
  begin: number;
  stage: "code" | "result";
  code: string;
  wrap: boolean;
  /** 여러 문단에 걸친 필드 (목차 등) — fldChar 로 남긴다 */
  complex: boolean;
}

interface StoryState {
  kind: StoryKind;
  part: Part;
  fields: Field[];
  events: { cp: number; xml: string }[];
  ei: number;
  /** 이야기 끝 CP (필드 끝이 이 안에 있어야 fldChar 로 남긴다) */
  end: number;
}

interface RunInfo {
  key: string;
  chp: Chp;
  rPr: string;
}

class Converter {
  private readonly styleIds = new Map<number, string>();
  private readonly runCache = new Map<string, RunInfo>();
  private readonly toggleCache = new Map<string, Toggles>();
  private readonly media: { name: string; m: Media }[] = [];
  private readonly parts: { name: string; xml: string; type: string; rels?: Part }[] = [];
  private readonly secEnd = new Map<number, number>();
  private readonly ftnRef = new Map<number, number>();
  private readonly ednRef = new Map<number, number>();
  private readonly atnRef = new Map<number, number>();
  private readonly fspaMain: Map<number, Fspa>;
  private readonly fspaHdr: Map<number, Fspa>;
  private readonly authors: string[];
  private seps: Sprm[][] = [];
  private docPrId = 1;
  private annId = 1;
  private z = 1;
  private readonly base: { ftn: number; hdd: number; atn: number; edn: number; txbx: number; hdrTxbx: number };

  constructor(private readonly d: DocFile) {
    const c = d.fib.ccp;
    const ftn = c[0];
    const hdd = ftn + c[1];
    const atn = hdd + c[2] + c[3];
    const edn = atn + c[4];
    const txbx = edn + c[5];
    this.base = { ftn, hdd, atn, edn, txbx, hdrTxbx: txbx + c[6] };
    this.fspaMain = d.fspas(false);
    this.fspaHdr = d.fspas(true);
    this.authors = d.sttb(FC.sttbfRMark);
    this.assignStyleIds();
    this.readSections();
  }

  // ── 스타일 ──

  private assignStyleIds() {
    const used = new Set<string>();
    this.d.styles.forEach((s, istd) => {
      if (!s) return;
      const name = this.styleName(s);
      let id = name.replace(/(^|\s)(\S)/g, (_, _a: string, c: string) => c.toUpperCase()).replace(/[^A-Za-z0-9]/g, "");
      if (s.sti === 105) id = "TableNormal";
      if (s.sti === 107) id = "NoList";
      if (!id || /^[0-9]/.test(id)) id = `Style${istd}`;
      let k = id;
      for (let n = 2; used.has(k.toLowerCase()); n++) k = `${id}${n}`;
      used.add(k.toLowerCase());
      this.styleIds.set(istd, k);
    });
  }

  private styleName(s: Std): string {
    if (s.sti === 105) return "Normal Table";
    if (s.sti === 107) return "No List";
    const builtin = STI_NAMES[s.sti];
    if (builtin) return builtin;
    const n = s.name.split(",")[0].trim();
    return n || `Style ${s.istd}`;
  }

  private styleOf(istd: number | undefined, stk: number): string | undefined {
    if (istd === undefined) return undefined;
    const s = this.d.styles[istd];
    if (!s || s.stk !== stk) return undefined;
    return this.styleIds.get(istd);
  }

  /** 스타일 istd 의 토글 값 (기준 스타일부터 적용) */
  private toggles(istd: number, seen = 0): Toggles {
    const key = `s${istd}`;
    const hit = this.toggleCache.get(key);
    if (hit) return hit;
    const s = this.d.styles[istd];
    if (!s || seen > 10) return {};
    const base = s.base !== 0xfff && s.base !== istd ? this.toggles(s.base, seen + 1) : {};
    const c: Chp = { ...base };
    applyChp(c, s.chpx, base, this.d);
    const out: Toggles = {};
    for (const k of Object.values(TOGGLES)) if (c[k] !== undefined) out[k] = c[k];
    this.toggleCache.set(key, out);
    return out;
  }

  /** 문단 스타일 위에 글자 스타일을 얹은 토글 기준 */
  private runBase(paraIstd: number, charIstd: number | undefined): Toggles {
    const key = `r${paraIstd}:${charIstd ?? ""}`;
    const hit = this.toggleCache.get(key);
    if (hit) return hit;
    let base: Toggles = { ...this.toggles(paraIstd) };
    if (charIstd !== undefined && this.d.styles[charIstd]?.stk === 2) {
      const chain: Std[] = [];
      for (let i = charIstd, n = 0; i !== 0xfff && n < 10; n++) {
        const s = this.d.styles[i];
        if (!s || chain.includes(s)) break;
        chain.unshift(s);
        i = s.base;
      }
      for (const s of chain) {
        const c: Chp = { ...base };
        applyChp(c, s.chpx, base, this.d);
        const nb: Toggles = {};
        for (const k of Object.values(TOGGLES)) if (c[k] !== undefined) nb[k] = c[k];
        base = nb;
      }
    }
    this.toggleCache.set(key, base);
    return base;
  }

  private stylesXml(): string {
    const d = this.d;
    const f = (i: number) => d.font(d.ftcDefault[i]);
    const fonts = [f(0) && ` w:ascii="${esc(f(0)!)}"`, f(2) && ` w:hAnsi="${esc(f(2)!)}"`, f(1) && ` w:eastAsia="${esc(f(1)!)}"`, f(3) && ` w:cs="${esc(f(3)!)}"`]
      .filter(Boolean)
      .join("");
    const lang = LID[d.fib.lid];
    const langEA = LID[d.fib.lidFE];
    let x = `${XML_HEAD}<w:styles ${NS}><w:docDefaults><w:rPrDefault><w:rPr>${fonts ? `<w:rFonts${fonts}/>` : ""}<w:sz w:val="20"/><w:szCs w:val="20"/>`;
    if (lang || langEA) x += `<w:lang${lang ? ` w:val="${lang}"` : ""}${langEA ? ` w:eastAsia="${langEA}"` : ""}/>`;
    x += "</w:rPr></w:rPrDefault><w:pPrDefault/></w:docDefaults>";
    for (const s of d.styles) {
      if (!s || s.stk < 1 || s.stk > 4) continue;
      const type = ["", "paragraph", "character", "table", "numbering"][s.stk];
      const id = this.styleIds.get(s.istd)!;
      const def = (s.stk === 1 && s.sti === 0) || (s.stk === 2 && s.sti === 65) || (s.stk === 3 && s.sti === 105) || (s.stk === 4 && s.sti === 107);
      x += `<w:style w:type="${type}"${def ? ' w:default="1"' : ""} w:styleId="${id}"><w:name w:val="${esc(this.styleName(s))}"/>`;
      const base = s.base !== 0xfff && s.base !== s.istd ? this.styleOf(s.base, s.stk) : undefined;
      if (base) x += `<w:basedOn w:val="${base}"/>`;
      const next = s.stk === 1 && s.next !== 0xfff ? this.styleOf(s.next, 1) : undefined;
      if (next) x += `<w:next w:val="${next}"/>`;
      if (s.hidden) x += "<w:semiHidden/>";
      if (s.stk === 1 && (s.sti <= 9 || s.sti === 62 || s.sti === 74)) x += "<w:qFormat/>";
      if (s.stk === 1 || s.stk === 4 || s.stk === 3) {
        const p = newPap();
        applyPap(p, s.papx);
        const numPr = this.numPrXml(p);
        const px = pPrXml(p, { numPr });
        if (px) x += `<w:pPr>${px}</w:pPr>`;
      }
      if (s.stk !== 4) {
        const baseT = s.base !== 0xfff && s.base !== s.istd ? this.toggles(s.base) : {};
        const c: Chp = {};
        applyChp(c, s.chpx, baseT, d);
        const rx = rPrXml(c);
        if (rx) x += `<w:rPr>${rx}</w:rPr>`;
      }
      if (s.stk === 3) {
        const t = parseTap(s.tapx);
        let tp = "";
        const names = ["top", "left", "bottom", "right", "insideH", "insideV"];
        const b = t.brc.map((v, k) => (v ? brcXml(names[k], v) : "")).join("");
        if (b) tp += `<w:tblBorders>${b}</w:tblBorders>`;
        const mar = this.cellMarXml(t, s.sti === 105 ? 108 : undefined);
        if (s.sti === 105) tp = `<w:tblInd w:w="0" w:type="dxa"/>${tp}`;
        tp += mar;
        if (tp) x += `<w:tblPr>${tp}</w:tblPr>`;
      }
      x += "</w:style>";
    }
    return x + "</w:styles>";
  }

  private cellMarXml(t: Tap, dflt?: number): string {
    const l = t.pad.left ?? t.gap ?? dflt;
    const r = t.pad.right ?? t.gap ?? dflt;
    const top = t.pad.top ?? (dflt !== undefined ? 0 : undefined);
    const bot = t.pad.bottom ?? (dflt !== undefined ? 0 : undefined);
    let m = "";
    if (top !== undefined) m += `<w:top w:w="${top}" w:type="dxa"/>`;
    if (l !== undefined) m += `<w:left w:w="${l}" w:type="dxa"/>`;
    if (bot !== undefined) m += `<w:bottom w:w="${bot}" w:type="dxa"/>`;
    if (r !== undefined) m += `<w:right w:w="${r}" w:type="dxa"/>`;
    return m ? `<w:tblCellMar>${m}</w:tblCellMar>` : "";
  }

  // ── 목록 ──

  private numPrXml(p: Pap): string | undefined {
    if (p.ilfo === undefined) return undefined;
    const ok = p.ilfo > 0 && p.ilfo <= this.d.lfos.length && this.lstIndex(this.d.lfos[p.ilfo - 1].lsid) >= 0;
    return `<w:numPr><w:ilvl w:val="${Math.min(8, p.ilvl ?? 0)}"/><w:numId w:val="${ok ? p.ilfo : 0}"/></w:numPr>`;
  }

  private lstIndex(lsid: number): number {
    return this.d.lsts.findIndex((l) => l.lsid === lsid);
  }

  private lvlXml(l: Lvl, ilvl: number, pStyle?: string): string {
    let x = `<w:lvl w:ilvl="${ilvl}"><w:start w:val="${l.start}"/><w:numFmt w:val="${l.nfc === 255 ? "none" : NUM_FMT[l.nfc] ?? "decimal"}"/>`;
    if (l.noRestart) x += `<w:lvlRestart w:val="0"/>`;
    if (pStyle) x += `<w:pStyle w:val="${pStyle}"/>`;
    if (l.legal) x += "<w:isLgl/>";
    x += `<w:suff w:val="${["tab", "space", "nothing"][l.follow] ?? "tab"}"/>`;
    x += `<w:lvlText w:val="${esc(l.text)}"/><w:lvlJc w:val="${["left", "center", "right"][l.jc] ?? "left"}"/>`;
    const p = newPap();
    applyPap(p, l.papx);
    const px = pPrXml(p);
    if (px) x += `<w:pPr>${px}</w:pPr>`;
    const c: Chp = {};
    applyChp(c, l.chpx, {}, this.d);
    const rx = rPrXml(c);
    if (rx) x += `<w:rPr>${rx}</w:rPr>`;
    return x + "</w:lvl>";
  }

  private numberingXml(): string | undefined {
    const d = this.d;
    if (!d.lsts.length) return undefined;
    let x = `${XML_HEAD}<w:numbering ${NS}>`;
    d.lsts.forEach((l, i) => {
      x += `<w:abstractNum w:abstractNumId="${i}"><w:nsid w:val="${hex8(l.lsid)}"/>`;
      x += `<w:multiLevelType w:val="${l.simple ? "singleLevel" : l.hybrid ? "hybridMultilevel" : "multilevel"}"/>`;
      if (l.tplc) x += `<w:tmpl w:val="${hex8(l.tplc)}"/>`;
      l.lvls.forEach((lv, k) => {
        const ps = l.rgistd[k] !== 0xfff ? this.styleOf(l.rgistd[k], 1) : undefined;
        x += this.lvlXml(lv, k, ps);
      });
      x += "</w:abstractNum>";
    });
    d.lfos.forEach((f, i) => {
      const a = this.lstIndex(f.lsid);
      if (a < 0) return;
      x += `<w:num w:numId="${i + 1}"><w:abstractNumId w:val="${a}"/>`;
      for (const o of f.overrides) {
        if (o.start === undefined && !o.lvl) continue;
        x += `<w:lvlOverride w:ilvl="${o.ilvl}">`;
        if (o.start !== undefined) x += `<w:startOverride w:val="${o.start}"/>`;
        if (o.lvl) x += this.lvlXml(o.lvl, o.ilvl);
        x += "</w:lvlOverride>";
      }
      x += "</w:num>";
    });
    return x + "</w:numbering>";
  }

  // ── 구역 ──

  private readSections() {
    const d = this.d;
    const { cps, n, fc } = d.plcCps(FC.plcfSed, 12);
    for (let i = 0; i < n; i++) {
      const fcSepx = u32(d.tbl, fc + (n + 1) * 4 + i * 12 + 2);
      let sprms: Sprm[] = [];
      if (fcSepx !== 0xffffffff && fcSepx + 2 <= d.wd.length) {
        const cb = i16(d.wd, fcSepx);
        sprms = parseGrpprl(d.wd.subarray(fcSepx + 2, fcSepx + 2 + Math.max(0, cb)));
      }
      this.seps.push(sprms);
      if (i < n - 1) this.secEnd.set(cps[i + 1] - 1, i);
    }
    if (!this.seps.length) this.seps.push([]);
  }

  private sectPrXml(i: number, hdrPart: Part): string {
    const s = {
      w: 12240, h: 15840, left: 1800, right: 1800, top: 1440, bottom: 1440, header: 720, footer: 720, gutter: 0, landscape: false, bkc: 2, cols: 1,
      colSpace: 720, lineBetween: false, titlePg: false, vjc: 0, pgnStart: undefined as number | undefined, restart: false, nfc: 0,
      lnnMod: 0, lnnDxa: 0, lnc: 0, clm: 0, pitch: undefined as number | undefined, charSpace: undefined as number | undefined,
    };
    for (const { op, a } of this.seps[i] ?? []) {
      switch (op) {
        case 0xb01f: s.w = u16(a, 0); break;
        case 0xb020: s.h = u16(a, 0); break;
        case 0xb021: s.left = u16(a, 0); break;
        case 0xb022: s.right = u16(a, 0); break;
        case 0x9023: s.top = i16(a, 0); break;
        case 0x9024: s.bottom = i16(a, 0); break;
        case 0xb017: s.header = u16(a, 0); break;
        case 0xb018: s.footer = u16(a, 0); break;
        case 0xb025: s.gutter = u16(a, 0); break;
        case 0x301d: s.landscape = a[0] === 2; break;
        case 0x3009: s.bkc = a[0]; break;
        case 0x500b: s.cols = u16(a, 0) + 1; break;
        case 0x900c: s.colSpace = u16(a, 0); break;
        case 0x3019: s.lineBetween = !!a[0]; break;
        case 0x300a: s.titlePg = !!a[0]; break;
        case 0x301a: s.vjc = a[0]; break;
        case 0x501c: s.pgnStart = u16(a, 0); break;
        case 0x3011: s.restart = !!a[0]; break;
        case 0x300e: s.nfc = a[0]; break;
        case 0x5015: s.lnnMod = u16(a, 0); break;
        case 0x9016: s.lnnDxa = i16(a, 0); break;
        case 0x3013: s.lnc = a[0]; break;
        case 0x5032: s.clm = u16(a, 0); break;
        case 0x9031: s.pitch = i16(a, 0); break;
        case 0x7030: s.charSpace = i32(a, 0); break;
      }
    }
    let x = "<w:sectPr>";
    x += this.hdrRefs(i, hdrPart);
    if (this.ftnRef.size) x += '<w:footnotePr><w:numFmt w:val="decimal"/></w:footnotePr>';
    if (s.bkc !== 2) x += `<w:type w:val="${["continuous", "nextColumn", "nextPage", "evenPage", "oddPage"][s.bkc] ?? "nextPage"}"/>`;
    x += `<w:pgSz w:w="${s.w}" w:h="${s.h}"${s.landscape ? ' w:orient="landscape"' : ""}/>`;
    x += `<w:pgMar w:top="${s.top}" w:right="${s.right}" w:bottom="${s.bottom}" w:left="${s.left}" w:header="${s.header}" w:footer="${s.footer}" w:gutter="${s.gutter}"/>`;
    if (s.lnnMod) x += `<w:lnNumType w:countBy="${s.lnnMod}"${s.lnnDxa ? ` w:distance="${s.lnnDxa}"` : ""} w:restart="${["newPage", "newSection", "continuous"][s.lnc] ?? "newPage"}"/>`;
    if (s.restart || s.nfc) {
      x += "<w:pgNumType";
      if (s.nfc) x += ` w:fmt="${NUM_FMT[s.nfc] ?? "decimal"}"`;
      if (s.restart) x += ` w:start="${s.pgnStart ?? 1}"`;
      x += "/>";
    }
    x += `<w:cols w:space="${s.colSpace}"${s.cols > 1 ? ` w:num="${s.cols}"` : ""}${s.lineBetween ? ' w:sep="1"' : ""}/>`;
    if (s.vjc) x += `<w:vAlign w:val="${["top", "center", "both", "bottom"][s.vjc] ?? "top"}"/>`;
    if (s.titlePg) x += "<w:titlePg/>";
    if (s.clm || s.pitch !== undefined) {
      const type = ["", "linesAndChars", "lines", "snapToChars"][s.clm] ?? "";
      x += `<w:docGrid${type ? ` w:type="${type}"` : ""}${s.pitch !== undefined ? ` w:linePitch="${s.pitch}"` : ""}${s.charSpace ? ` w:charSpace="${s.charSpace}"` : ""}/>`;
    }
    return x + "</w:sectPr>";
  }

  /** 머리말 · 꼬리말 (빈 이야기는 앞 구역 것을 이어 쓴다 — docx 도 참조가 없으면 이어 쓴다) */
  private readonly hdrDone = new Map<number, string>();
  private hdrCount = 0;

  private hdrRefs(sec: number, part: Part): string {
    const d = this.d;
    const { cps } = d.plcCps(FC.plcfHdd, 0);
    if (!cps.length) return "";
    const order: [number, string, string][] = [
      [1, "header", "default"], [0, "header", "even"], [4, "header", "first"], [3, "footer", "default"], [2, "footer", "even"], [5, "footer", "first"],
    ];
    let x = "";
    const refs: string[] = ["", ""];
    for (const [k, kind, type] of order) {
      const idx = 6 + sec * 6 + k;
      if (idx + 1 >= cps.length) continue;
      const s = this.base.hdd + cps[idx];
      const e = this.base.hdd + cps[idx + 1];
      if (e <= s) continue;
      let name = this.hdrDone.get(s);
      if (!name) {
        name = `${kind}${++this.hdrCount}.xml`;
        this.hdrDone.set(s, name);
        const hp = new Part();
        const body = this.story(s, e, "hdr", hp) || "<w:p/>";
        const tag = kind === "header" ? "hdr" : "ftr";
        this.parts.push({ name: `word/${name}`, xml: `${XML_HEAD}<w:${tag} ${NS}>${body}</w:${tag}>`, type: `${CT_W}${kind}+xml`, rels: hp });
      }
      const id = part.add(kind, name);
      refs[kind === "header" ? 0 : 1] += `<w:${kind}Reference w:type="${type}" r:id="${id}"/>`;
    }
    x += refs[0] + refs[1];
    return x;
  }

  // ── 이야기 (문단 나누기 · 표 묶기) ──

  private paras(start: number, end: number, kind: StoryKind): Para[] {
    const d = this.d;
    // 머리말 · 각주 · 메모 구간 끝은 파일 값이라 글 길이를 넘을 수 있다 — 넘으면 끝없이 문단을 만든다 (검토 지적, 실측 메모리 부족)
    end = Math.min(end, d.chars.length);
    start = Math.min(start, end);
    const out: Para[] = [];
    let s = start;
    for (let cp = start; cp < end; cp++) {
      const ch = d.chars[cp];
      const sec = kind === "main" && ch === 12 ? this.secEnd.get(cp) : undefined;
      if (ch === 13 || ch === 7 || sec !== undefined) {
        out.push(this.para(s, cp + 1, ch, sec ?? -1));
        s = cp + 1;
      }
    }
    if (s < end) out.push(this.para(s, end, 0, -1));
    return out;
  }

  private para(start: number, end: number, mark: number, sec: number): Para {
    const d = this.d;
    const cp = end - 1;
    const fc = d.fcs[cp];
    const ri = d.pap.find(fc);
    let istd = 0;
    let sprms: Sprm[] = [];
    if (ri >= 0) {
      istd = d.pap.istd[ri];
      sprms = parseGrpprl(d.pap.grp[ri]);
      const huge = sprms.find((s) => s.op === 0x6646);
      if (huge) {
        const off = u32(huge.a, 0);
        const cb = u16(d.data, off);
        sprms = parseGrpprl(d.data.subarray(off + 2, off + 2 + cb));
      }
    }
    sprms = sprms.concat(this.piecePrm(d.pieceOf[cp], 1));
    const pap = newPap();
    applyPap(pap, sprms);
    const depth = pap.itap !== undefined ? pap.itap + (pap.dtap ?? 0) : pap.inTable ? 1 : 0;
    return { start, end, mark, istd, pap, sprms, depth, sec };
  }

  /** 조각의 Prm 이 가리키는 sprm (sgc: 1 문단 · 5 표, 2 글자) */
  private piecePrm(pi: number, sgc: number): Sprm[] {
    const prm = this.d.pieces[pi]?.prm ?? 0;
    if (!(prm & 1)) return [];
    const g = this.d.prcs[prm >> 1];
    if (!g) return [];
    return g.filter((s) => {
      const k = (s.op >> 10) & 7;
      return sgc === 1 ? k === 1 || k === 5 : k === sgc;
    });
  }

  private blocks(ps: Para[], from: number, to: number, depth: number): Block[] {
    const out: Block[] = [];
    for (let i = from; i < to; ) {
      if (ps[i].depth > depth) {
        const r = this.table(ps, i, to, depth + 1);
        out.push(r.block);
        i = r.next;
      } else {
        out.push({ t: "p", p: ps[i] });
        i++;
      }
    }
    return out;
  }

  private table(ps: Para[], i: number, to: number, depth: number): { block: Block; next: number } {
    const rows: { cells: Block[][]; tap?: Para }[] = [];
    const rowEnd = (p: Para) => (depth === 1 ? !!p.pap.ttp : !!p.pap.innerTtp);
    const cellEnd = (p: Para) => (depth === 1 ? p.mark === 7 : !!p.pap.innerCell);
    while (i < to && ps[i].depth >= depth) {
      const cells: Block[][] = [];
      let cs = i;
      let j = i;
      let ended = false;
      for (; j < to && ps[j].depth >= depth; j++) {
        const p = ps[j];
        if (p.depth !== depth) continue;
        if (rowEnd(p)) {
          if (cs < j) cells.push(this.blocks(ps, cs, j, depth));
          rows.push({ cells, tap: p });
          ended = true;
          j++;
          break;
        }
        if (cellEnd(p)) {
          cells.push(this.blocks(ps, cs, j + 1, depth));
          cs = j + 1;
        }
      }
      if (!ended) {
        if (cs < j) cells.push(this.blocks(ps, cs, j, depth));
        if (cells.length) rows.push({ cells });
        i = j;
        break;
      }
      i = j;
    }
    return { block: { t: "tbl", rows }, next: i };
  }

  /** 이야기 하나 (본문 · 머리말 · 각주 · 글상자 …) → 블록 XML */
  private story(start: number, end: number, kind: StoryKind, part: Part, events: { cp: number; xml: string }[] = []): string {
    // 머리말 · 글상자 이야기는 끝에 보이지 않는 문단 표시가 하나 더 붙어 있다 (Word 로 열어 보면 문단이 하나 적다)
    const c = this.d.chars;
    if ((kind === "hdr" || kind === "txbx") && end - start > 1 && c[end - 1] === 13 && (c[end - 2] === 13 || c[end - 2] === 7)) end--;
    const ps = this.paras(start, end, kind);
    const st: StoryState = { kind, part, fields: [], events, ei: 0, end };
    const bl = this.blocks(ps, 0, ps.length, 0);
    const last = ps[ps.length - 1];
    return bl.map((b) => this.blockXml(b, st, last)).join("");
  }

  private blockXml(b: Block, st: StoryState, last: Para | undefined): string {
    return b.t === "p" ? this.paraXml(b.p, st, b.p === last) : this.tableXml(b, st, last);
  }

  // ── 글자 ──

  private run(cp: number, paraIstd: number): RunInfo {
    const d = this.d;
    const ci = d.chp.find(d.fcs[cp]);
    const pi = d.pieceOf[cp];
    const key = `${paraIstd}:${pi}:${ci}`;
    let r = this.runCache.get(key);
    if (r) return r;
    const sprms = (ci >= 0 ? parseGrpprl(d.chp.grp[ci]) : []).concat(this.piecePrm(pi, 2));
    const cs = sprms.find((s) => s.op === 0x4a30);
    const charIstd = cs ? u16(cs.a, 0) : undefined;
    const chp: Chp = {};
    applyChp(chp, sprms, this.runBase(paraIstd, charIstd), d);
    const sid = charIstd !== undefined && this.d.styles[charIstd]?.sti !== 65 ? this.styleOf(charIstd, 2) : undefined;
    r = { key, chp, rPr: rPrXml(chp, sid) };
    this.runCache.set(key, r);
    return r;
  }

  private paraXml(p: Para, st: StoryState, isLast: boolean): string {
    const d = this.d;
    type Frame = { open: string; close: string; parts: string[] };
    const frames: Frame[] = [{ open: "", close: "", parts: [] }];
    const top = () => frames[frames.length - 1];
    let run: { key: string; rPr: string; rm: string; body: string[]; text: string; chp: Chp } | null = null;
    const flushText = () => {
      if (run && run.text) {
        const tag = run.rm === "del" ? "delText" : "t";
        run.body.push(`<w:${tag} xml:space="preserve">${esc(run.text)}</w:${tag}>`);
        run.text = "";
      }
    };
    const flush = () => {
      if (!run) return;
      flushText();
      if (run.body.length) {
        let r = `<w:r>${run.rPr ? `<w:rPr>${run.rPr}</w:rPr>` : ""}${run.body.join("")}</w:r>`;
        if (run.rm) {
          const ib = run.rm === "del" ? run.chp.ibstDel ?? run.chp.ibst : run.chp.ibst;
          const author = (ib !== undefined && this.authors[ib]) || "Unknown";
          r = `<w:${run.rm} w:id="${this.annId++}" w:author="${esc(author)}">${r}</w:${run.rm}>`;
        }
        top().parts.push(r);
      }
      run = null;
    };
    const use = (cp: number): RunInfo => {
      const info = this.run(cp, p.istd);
      if (!run || run.key !== info.key) {
        flush();
        run = { key: info.key, rPr: info.rPr, rm: info.chp.del ? "del" : info.chp.ins ? "ins" : "", body: [], text: "", chp: info.chp };
      }
      return info;
    };
    const add = (xml: string) => {
      flushText();
      run!.body.push(xml);
    };
    const events = (upto: number) => {
      while (st.ei < st.events.length && st.events[st.ei].cp <= upto) {
        flush();
        top().parts.push(st.events[st.ei++].xml);
      }
    };
    const fields = st.fields;
    const markCp = p.mark ? p.end - 1 : p.end;
    for (let cp = p.start; cp < markCp; cp++) {
      events(cp);
      const ch = d.chars[cp];
      if (ch === 0x13) {
        fields.push({ begin: cp, stage: "code", code: "", wrap: false, complex: false });
        continue;
      }
      if (ch === 0x14) {
        const f = fields[fields.length - 1];
        if (!f) continue;
        f.stage = "result";
        if (fields.every((x) => x.stage === "result")) {
          const end = d.fieldEnd.get(f.begin) ?? -1;
          if (end > cp && end < markCp) {
            const open = this.fieldOpen(f.code, st.part);
            if (open) {
              flush();
              frames.push({ open: open[0], close: open[1], parts: [] });
              f.wrap = true;
            }
          } else if (end > markCp && end < st.end && fieldKeep(f.code)) {
            // 문단을 넘는 필드: 결과 글은 그대로 두고 필드 표시만 남긴다
            flush();
            const r = (x: string) => `<w:r>${x}</w:r>`;
            top().parts.push(
              r('<w:fldChar w:fldCharType="begin"/>') + r(`<w:instrText xml:space="preserve"> ${esc(f.code.trim())} </w:instrText>`) + r('<w:fldChar w:fldCharType="separate"/>'),
            );
            f.complex = true;
          }
        }
        continue;
      }
      if (ch === 0x15) {
        const f = fields.pop();
        if (f?.wrap && frames.length > 1) {
          flush();
          const fr = frames.pop()!;
          top().parts.push(fr.open + fr.parts.join("") + fr.close);
        } else if (f?.complex) {
          flush();
          top().parts.push('<w:r><w:fldChar w:fldCharType="end"/></w:r>');
        }
        continue;
      }
      if (fields.some((x) => x.stage === "code")) {
        const f = fields[fields.length - 1];
        if (f.stage === "code" && ch >= 0x20) f.code += String.fromCharCode(ch);
        continue;
      }
      const info = use(cp);
      const c = info.chp;
      if (st.kind === "main") {
        const fn = this.ftnRef.get(cp);
        const en = this.ednRef.get(cp);
        const an = this.atnRef.get(cp);
        if (fn !== undefined || en !== undefined) {
          const tag = fn !== undefined ? "footnoteReference" : "endnoteReference";
          if (ch === 2) {
            add(`<w:${tag} w:id="${fn ?? en}"/>`);
            continue;
          }
          add(`<w:${tag} w:customMarkFollows="1" w:id="${fn ?? en}"/>`);
        } else if (an !== undefined && ch === 5) {
          add(`<w:commentReference w:id="${an}"/>`);
          continue;
        }
      }
      if (c.sym) {
        add(`<w:sym${c.sym.font ? ` w:font="${esc(c.sym.font)}"` : ""} w:char="${hex4(c.sym.ch)}"/>`);
        continue;
      }
      switch (ch) {
        case 9:
          add("<w:tab/>");
          continue;
        case 11:
          add("<w:br/>");
          continue;
        case 12:
          add('<w:br w:type="page"/>');
          continue;
        case 14:
          add('<w:br w:type="column"/>');
          continue;
        case 0x1e:
          add("<w:noBreakHyphen/>");
          continue;
        case 0x1f:
          add("<w:softHyphen/>");
          continue;
        case 1:
          if (c.pic !== undefined && !c.data) add(this.inlinePic(c.pic, st.part));
          continue;
        case 8:
          if (st.kind !== "txbx") add(this.floating(cp, st));
          continue;
        case 2:
          if (st.kind === "ftn") add("<w:footnoteRef/>");
          else if (st.kind === "edn") add("<w:endnoteRef/>");
          continue;
        case 5:
          if (st.kind === "atn") add("<w:annotationRef/>");
          continue;
      }
      if (ch < 0x20) continue;
      run!.text += String.fromCharCode(ch);
    }
    events(isLast ? Number.MAX_SAFE_INTEGER : markCp);
    flush();
    while (frames.length > 1) {
      const fr = frames.pop()!;
      top().parts.push(fr.open + fr.parts.join("") + fr.close);
    }
    // 문단 속성
    const pap = p.pap;
    const pStyle = this.styleOf(p.istd, 1);
    const numPr = this.numPrXml(pap);
    const markRun = p.mark ? this.run(p.end - 1, p.istd).rPr : "";
    let sectPr: string | undefined;
    if (p.sec >= 0) sectPr = this.sectPrXml(p.sec, st.part);
    const ppr = pPrXml(pap, { pStyle, numPr, rPr: markRun || undefined, sectPr });
    return `<w:p>${ppr ? `<w:pPr>${ppr}</w:pPr>` : ""}${frames[0].parts.join("")}</w:p>`;
  }

  /** 필드 코드 → 감쌀 요소 (하이퍼링크 · 단순 필드) */
  private fieldOpen(code: string, part: Part): [string, string] | undefined {
    const c = code.trim();
    if (!c) return undefined;
    const toks: string[] = [];
    const re = /"((?:[^"\\]|\\.)*)"|(\S+)/g;
    for (let m = re.exec(c); m; m = re.exec(c)) toks.push(m[1] !== undefined ? m[1].replace(/\\\\/g, "\\") : m[2]);
    const name = (toks[0] ?? "").toUpperCase();
    if (name === "HYPERLINK") {
      let url = "";
      let anchor = "";
      let tip = "";
      for (let k = 1; k < toks.length; k++) {
        const t = toks[k];
        if (t === "\\l") anchor = toks[++k] ?? "";
        else if (t === "\\o") tip = toks[++k] ?? "";
        else if (t === "\\t" || t === "\\m" || t === "\\n") {
          if (t === "\\t") k++;
        } else if (!url && !t.startsWith("\\")) url = t;
      }
      if (!url && !anchor) return undefined;
      let a = "";
      if (url) a += ` r:id="${part.add("hyperlink", url.replace(/ /g, "%20"), true)}"`;
      if (anchor) a += ` w:anchor="${esc(anchor)}"`;
      if (tip) a += ` w:tooltip="${esc(tip)}"`;
      return [`<w:hyperlink${a} w:history="1">`, "</w:hyperlink>"];
    }
    if (!fieldKeep(c)) return undefined;
    return [`<w:fldSimple w:instr=" ${esc(c)} ">`, "</w:fldSimple>"];
  }

  // ── 그림 ──

  private addMedia(m: Media, part: Part): string {
    const name = `image${this.media.length + 1}.${m.ext}`;
    this.media.push({ name, m });
    return part.add("image", `media/${name}`);
  }

  private inlinePic(fc: number, part: Part): string {
    const data = this.d.data;
    if (fc + 0x44 > data.length) return "";
    const lcb = i32(data, fc);
    const cbHeader = u16(data, fc + 4);
    const mm = i16(data, fc + 6);
    const dxa = i16(data, fc + 0x1c);
    const dya = i16(data, fc + 0x1e);
    const mx = u16(data, fc + 0x20) || 1000;
    const my = u16(data, fc + 0x22) || 1000;
    const cl = i16(data, fc + 0x24);
    const ct = i16(data, fc + 0x26);
    const cr = i16(data, fc + 0x28);
    const cb = i16(data, fc + 0x2a);
    let p = fc + cbHeader;
    const end = Math.min(data.length, fc + lcb);
    if (mm === 0x66) p += 1 + u8(data, p);
    let m: Media | undefined;
    if (mm === 0x64 || mm === 0x66) {
      const bp = findBlip(data, p, end);
      if (bp >= 0) m = readBlip(data, bp);
    } else if (mm > 0 && mm <= 8 && end > p) {
      m = { ext: "wmf", bytes: placeableWmf(data.slice(p, end), dxa, dya) };
    }
    if (!m) return "";
    const wTw = Math.max(1, ((dxa - cl - cr) * mx) / 1000);
    const hTw = Math.max(1, ((dya - ct - cb) * my) / 1000);
    let crop = "";
    if ((cl || ct || cr || cb) && dxa > 0 && dya > 0) {
      const pc = (v: number, full: number) => Math.round((v / full) * 100000);
      crop = `<a:srcRect l="${pc(cl, dxa)}" t="${pc(ct, dya)}" r="${pc(cr, dxa)}" b="${pc(cb, dya)}"/>`;
    }
    const rid = this.addMedia(m, part);
    return this.drawingXml(rid, Math.round(wTw * 635), Math.round(hTw * 635), crop);
  }

  private graphicXml(rid: string, cx: number, cy: number, crop: string, id: number): string {
    return (
      `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="${id}" name="Picture ${id}"/><pic:cNvPicPr/></pic:nvPicPr>` +
      `<pic:blipFill><a:blip r:embed="${rid}"/>${crop}<a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm>` +
      `<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic>`
    );
  }

  private drawingXml(rid: string, cx: number, cy: number, crop = ""): string {
    const id = this.docPrId++;
    return (
      `<w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:effectExtent l="0" t="0" r="0" b="0"/>` +
      `<wp:docPr id="${id}" name="Picture ${id}"/><wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr>` +
      this.graphicXml(rid, cx, cy, crop, id) +
      `</wp:inline></w:drawing>`
    );
  }

  /** 떠 있는 개체 (\x08): 그림 → wp:anchor, 글상자 → VML */
  private floating(cp: number, st: StoryState): string {
    const hdr = st.kind === "hdr";
    const fspa = hdr ? this.fspaHdr.get(cp - this.base.hdd) : this.fspaMain.get(cp);
    if (!fspa) return "";
    const sh = this.d.shapes.get(fspa.spid);
    if (!sh) return "";
    const rect: [number, number, number, number] = [fspa.l, fspa.t, fspa.r, fspa.b];
    return this.shapeXml(sh, rect, fspa, st, 0);
  }

  private shapeXml(sh: OaShape, rect: [number, number, number, number], fspa: Fspa, st: StoryState, depth: number): string {
    if (sh.group) {
      const g = sh.groupRect;
      if (!g || depth > 5) return "";
      const sx = (rect[2] - rect[0]) / (g[2] - g[0] || 1);
      const sy = (rect[3] - rect[1]) / (g[3] - g[1] || 1);
      return sh.children
        .map((k) => {
          const c = k.childRect ?? k.groupRect;
          if (!c) return "";
          const r: [number, number, number, number] = [rect[0] + (c[0] - g[0]) * sx, rect[1] + (c[1] - g[1]) * sy, rect[0] + (c[2] - g[0]) * sx, rect[1] + (c[3] - g[1]) * sy];
          return this.shapeXml(k, r, fspa, st, depth + 1);
        })
        .join("");
    }
    const w = Math.max(1, rect[2] - rect[0]);
    const h = Math.max(1, rect[3] - rect[1]);
    const pib = sh.props.get(0x104) ?? (sh.type === 75 ? sh.props.get(0x186) : undefined);
    const z = this.z++;
    if (pib) {
      const loc = this.d.blips[pib - 1];
      const m = loc ? readBlip(loc.buf, loc.off) : undefined;
      if (!m) return "";
      const rid = this.addMedia(m, st.part);
      const id = this.docPrId++;
      const hRel = ["margin", "page", "column"][fspa.bx] ?? "column";
      const vRel = ["margin", "page", "paragraph"][fspa.by] ?? "paragraph";
      const wrap = fspa.wr === 1 ? "<wp:wrapTopAndBottom/>" : fspa.wr === 3 ? "<wp:wrapNone/>" : '<wp:wrapSquare wrapText="bothSides"/>';
      const cx = Math.round(w * 635);
      const cy = Math.round(h * 635);
      return (
        `<w:drawing><wp:anchor distT="0" distB="0" distL="114300" distR="114300" simplePos="0" relativeHeight="${z}" behindDoc="${fspa.wr === 3 && fspa.below ? 1 : 0}" locked="0" layoutInCell="1" allowOverlap="1">` +
        `<wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="${hRel}"><wp:posOffset>${Math.round(rect[0] * 635)}</wp:posOffset></wp:positionH>` +
        `<wp:positionV relativeFrom="${vRel}"><wp:posOffset>${Math.round(rect[1] * 635)}</wp:posOffset></wp:positionV><wp:extent cx="${cx}" cy="${cy}"/>` +
        `<wp:effectExtent l="0" t="0" r="0" b="0"/>${wrap}<wp:docPr id="${id}" name="Picture ${id}"/><wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr>` +
        this.graphicXml(rid, cx, cy, "", id) +
        `</wp:anchor></w:drawing>`
      );
    }
    const txid = sh.props.get(0x80);
    if (txid === undefined) return "";
    if ((txid & 0xffff) !== 0) return ""; // 이어진 글상자의 둘째 이후 — 글은 첫 상자에
    const story = this.txbxStory((txid >>> 16) - 1, sh.hdr || st.kind === "hdr");
    if (!story) return "";
    const content = this.story(story[0], story[1], "txbx", st.part) || "<w:p/>";
    const hRel = ["margin", "page", "text"][fspa.bx] ?? "text";
    const vRel = ["margin", "page", "text"][fspa.by] ?? "text";
    const pt = (v: number) => (v / 20).toFixed(2).replace(/\.?0+$/, "");
    const style = `position:absolute;margin-left:${pt(rect[0])}pt;margin-top:${pt(rect[1])}pt;width:${pt(w)}pt;height:${pt(h)}pt;z-index:${fspa.wr === 3 && fspa.below ? -z : z};mso-position-horizontal-relative:${hRel};mso-position-vertical-relative:${vRel}`;
    const fb = sh.props.get(0x1bf);
    const lb = sh.props.get(0x1ff);
    const filled = fb !== undefined && fb & (1 << 20) ? !!(fb & 0x10) : true;
    const stroked = lb !== undefined && lb & (1 << 19) ? !!(lb & 0x8) : true;
    const oaColor = (v: number | undefined, dflt: string) => (v === undefined || v >>> 24 ? dflt : hex2(v & 0xff) + hex2((v >> 8) & 0xff) + hex2((v >> 16) & 0xff));
    const fill = filled ? ` fillcolor="#${oaColor(sh.props.get(0x181), "FFFFFF")}"` : ' filled="f"';
    const line = stroked ? ` strokecolor="#${oaColor(sh.props.get(0x1c0), "000000")}"` : ' stroked="f"';
    const wrap = ["square", "topAndBottom", "square", "none", "tight", "through"][fspa.wr] ?? "square";
    return `<w:pict><v:rect id="_x0000_s${sh.spid}" style="${style}"${fill}${line}><v:textbox><w:txbxContent>${content}</w:txbxContent></v:textbox><w10:wrap type="${wrap}"/></v:rect></w:pict>`;
  }

  private txbxStory(i: number, hdr: boolean): [number, number] | undefined {
    if (i < 0) return undefined;
    const { cps } = this.d.plcCps(hdr ? FC.plcfHdrtxbxTxt : FC.plcftxbxTxt, 22);
    if (i + 1 >= cps.length) return undefined;
    const base = hdr ? this.base.hdrTxbx : this.base.txbx;
    const s = base + cps[i];
    const e = base + cps[i + 1];
    return e > s && e <= this.d.chars.length ? [s, e] : undefined;
  }

  // ── 표 ──

  private hasText(bl: Block[]): boolean {
    return bl.some((b) => (b.t === "tbl" ? true : b.p.end - (b.p.mark ? 1 : 0) > b.p.start));
  }

  private tableXml(t: Extract<Block, { t: "tbl" }>, st: StoryState, last: Para | undefined): string {
    type Cell = { l: number; r: number; blocks: Block[]; extra: Block[][]; itc: number; tc?: Tc };
    const rows = t.rows.map((row) => {
      const tap = parseTap(row.tap?.sprms ?? []);
      const n = row.cells.length;
      const centers = tap.centers.slice();
      if (centers.length < 2) {
        centers.length = 0;
        centers.push(0);
      }
      while (centers.length < n + 1) centers.push(centers[centers.length - 1] + Math.max(360, Math.round(8640 / Math.max(1, n))));
      const cells: Cell[] = [];
      row.cells.forEach((bl, k) => {
        const tc = tap.tcs[k];
        const prev = cells[cells.length - 1];
        if (tc && tc.horz >= 2 && prev) {
          prev.r = centers[k + 1];
          if (this.hasText(bl)) prev.extra.push(bl);
          return;
        }
        cells.push({ l: centers[k], r: centers[k + 1], blocks: bl, extra: [], itc: k, tc });
      });
      return { tap, cells, tapPara: row.tap };
    });
    const edges = new Set<number>();
    for (const r of rows) for (const c of r.cells) edges.add(c.l).add(c.r);
    const grid = [...edges].sort((a, b) => a - b).filter((v, i, a) => i === 0 || v > a[i - 1]);
    const gi = (v: number) => {
      let best = 0;
      for (let i = 0; i < grid.length; i++) if (Math.abs(grid[i] - v) < Math.abs(grid[best] - v)) best = i;
      return best;
    };
    const first = rows[0]?.tap;
    let x = "<w:tbl><w:tblPr>";
    const ts = first?.istd !== undefined ? this.styleOf(first.istd, 3) : undefined;
    if (ts) x += `<w:tblStyle w:val="${ts}"/>`;
    const tw = first?.width;
    x += tw && tw.type !== "auto" ? `<w:tblW w:w="${tw.w}" w:type="${tw.type}"/>` : '<w:tblW w:w="0" w:type="auto"/>';
    if (first?.jc) x += `<w:jc w:val="${["left", "center", "right"][first.jc] ?? "left"}"/>`;
    const gap = first?.gap ?? 0;
    x += `<w:tblInd w:w="${(grid[0] ?? 0) + gap}" w:type="dxa"/>`;
    const names = ["top", "left", "bottom", "right", "insideH", "insideV"];
    const tb = (first?.brc ?? []).map((v, k) => (v ? brcXml(names[k], v) : "")).join("");
    if (tb) x += `<w:tblBorders>${tb}</w:tblBorders>`;
    if (first && !first.autofit) x += '<w:tblLayout w:type="fixed"/>';
    if (first) x += this.cellMarXml(first);
    x += "</w:tblPr><w:tblGrid>";
    for (let i = 0; i + 1 < grid.length; i++) x += `<w:gridCol w:w="${grid[i + 1] - grid[i]}"/>`;
    x += "</w:tblGrid>";
    const sides = ["top", "left", "bottom", "right"];
    for (const r of rows) {
      const tap = r.tap;
      let trPr = "";
      const before = r.cells.length ? gi(r.cells[0].l) : 0;
      if (before > 0) trPr += `<w:gridBefore w:val="${before}"/>`;
      if (tap.cantSplit) trPr += "<w:cantSplit/>";
      if (tap.height) trPr += `<w:trHeight w:val="${Math.abs(tap.height)}" w:hRule="${tap.height < 0 ? "exact" : "atLeast"}"/>`;
      if (tap.header) trPr += "<w:tblHeader/>";
      x += `<w:tr>${trPr ? `<w:trPr>${trPr}</w:trPr>` : ""}`;
      for (const c of r.cells) {
        const span = Math.max(1, gi(c.r) - gi(c.l));
        let tcPr = `<w:tcW w:w="${Math.max(0, c.r - c.l)}" w:type="dxa"/>`;
        if (span > 1) tcPr += `<w:gridSpan w:val="${span}"/>`;
        const vm = tap.vmerge.get(c.itc) ?? c.tc?.vert ?? 0;
        if (vm === 3) tcPr += '<w:vMerge w:val="restart"/>';
        else if (vm === 1 || vm === 2) tcPr += "<w:vMerge/>";
        const set = tap.setBrc.get(c.itc);
        const bs = sides
          .map((s, k) => {
            const b = set && set[k] !== undefined ? set[k] : c.tc?.brc[k];
            if (!b) return "";
            if (!set?.[k] && b.type === 0 && b.width === 0) return "";
            return brcXml(s, b);
          })
          .join("");
        if (bs) tcPr += `<w:tcBorders>${bs}</w:tcBorders>`;
        const shd = tap.shd[c.itc];
        if (shd) tcPr += shd;
        const va = tap.valign.get(c.itc) ?? c.tc?.valign ?? 0;
        if (va) tcPr += `<w:vAlign w:val="${["top", "center", "bottom"][va] ?? "top"}"/>`;
        let body = c.blocks.map((b) => this.blockXml(b, st, last)).join("");
        for (const e of c.extra) body += e.map((b) => this.blockXml(b, st, last)).join("");
        if (!body.endsWith("</w:p>")) body += "<w:p/>";
        x += `<w:tc><w:tcPr>${tcPr}</w:tcPr>${body}</w:tc>`;
      }
      // 행 끝 표시 문단에 걸린 책갈피 등은 다음 문단으로 넘어간다
      x += "</w:tr>";
    }
    return x + "</w:tbl>";
  }

  // ── 각주 · 미주 · 메모 ──

  private notes(kind: "ftn" | "edn"): string | undefined {
    const d = this.d;
    const ref = d.plcCps(kind === "ftn" ? FC.plcffndRef : FC.plcfendRef, 2);
    if (!ref.n) return undefined;
    const txt = d.plcCps(kind === "ftn" ? FC.plcffndTxt : FC.plcfendTxt, 0);
    const base = kind === "ftn" ? this.base.ftn : this.base.edn;
    const map = kind === "ftn" ? this.ftnRef : this.ednRef;
    const tag = kind === "ftn" ? "footnote" : "endnote";
    const part = new Part();
    let body = "";
    for (let i = 0; i < ref.n; i++) {
      map.set(ref.cps[i], i + 1);
      const s = base + (txt.cps[i] ?? 0);
      const e = base + (txt.cps[i + 1] ?? 0);
      const inner = e > s ? this.story(s, e, kind, part) : "";
      body += `<w:${tag} w:id="${i + 1}">${inner || "<w:p/>"}</w:${tag}>`;
    }
    const sepP = (k: string) => `<w:p><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:r><w:${k}/></w:r></w:p>`;
    const xml =
      `${XML_HEAD}<w:${tag}s ${NS}><w:${tag} w:type="separator" w:id="-1">${sepP("separator")}</w:${tag}>` +
      `<w:${tag} w:type="continuationSeparator" w:id="0">${sepP("continuationSeparator")}</w:${tag}>${body}</w:${tag}s>`;
    this.parts.push({ name: `word/${tag}s.xml`, xml, type: `${CT_W}${tag}s+xml`, rels: part });
    return tag;
  }

  private comments(): boolean {
    const d = this.d;
    const ref = d.plcCps(FC.plcfandRef, 30);
    if (!ref.n) return false;
    const txt = d.plcCps(FC.plcfandTxt, 0);
    // 작성자 이름: GrpXstAtnOwners (Xst 이어 붙임)
    const owners: string[] = [];
    const [fo, lo] = d.lcb(FC.grpXstAtnOwners);
    for (let p = fo; p < fo + lo; ) {
      const cch = u16(d.tbl, p);
      owners.push(utf16(d.tbl, p + 2, cch));
      p += 2 + cch * 2;
    }
    const part = new Part();
    let body = "";
    for (let i = 0; i < ref.n; i++) {
      const id = this.annId++;
      this.atnRef.set(ref.cps[i], id);
      const o = ref.fc + (ref.n + 1) * 4 + i * 30;
      const initials = utf16(d.tbl, o + 2, Math.min(9, u16(d.tbl, o)));
      const author = owners[u16(d.tbl, o + 20)] ?? "Unknown";
      const s = this.base.atn + (txt.cps[i] ?? 0);
      const e = this.base.atn + (txt.cps[i + 1] ?? 0);
      const inner = e > s ? this.story(s, e, "atn", part) : "";
      body += `<w:comment w:id="${id}" w:author="${esc(author)}" w:initials="${esc(initials)}">${inner || "<w:p/>"}</w:comment>`;
    }
    this.parts.push({ name: "word/comments.xml", xml: `${XML_HEAD}<w:comments ${NS}>${body}</w:comments>`, type: `${CT_W}comments+xml`, rels: part });
    return true;
  }

  /** 책갈피 (본문만) */
  private bookmarks(): { cp: number; xml: string }[] {
    const d = this.d;
    const names = d.sttb(FC.sttbfBkmk);
    const bkf = d.plcCps(FC.plcfBkf, 4);
    const bkl = d.plcCps(FC.plcfBkl, 0);
    const out: { cp: number; xml: string; o: number }[] = [];
    const seen = new Set<string>();
    const limit = d.fib.ccp[0];
    for (let i = 0; i < bkf.n; i++) {
      const name = names[i];
      const ibkl = u16(d.tbl, bkf.fc + (bkf.n + 1) * 4 + i * 4);
      const s = bkf.cps[i];
      const e = bkl.cps[ibkl];
      if (!name || e === undefined || s > limit || e > limit || e < s || seen.has(name.toLowerCase())) continue;
      seen.add(name.toLowerCase());
      const id = this.annId++;
      out.push({ cp: s, xml: `<w:bookmarkStart w:id="${id}" w:name="${esc(name.slice(0, 40))}"/>`, o: 0 });
      out.push({ cp: e, xml: `<w:bookmarkEnd w:id="${id}"/>`, o: 1 });
    }
    out.sort((a, b) => a.cp - b.cp || b.o - a.o);
    return out;
  }

  // ── 조립 ──

  async build(): Promise<Uint8Array> {
    const d = this.d;
    const doc = new Part();
    doc.add("styles", "styles.xml");
    doc.add("settings", "settings.xml");
    const hasFtn = this.notes("ftn");
    const hasEdn = this.notes("edn");
    if (hasFtn) doc.add("footnotes", "footnotes.xml");
    if (hasEdn) doc.add("endnotes", "endnotes.xml");
    if (this.comments()) doc.add("comments", "comments.xml");
    const mainEnd = Math.min(d.fib.ccp[0], d.chars.length);
    let body = this.story(0, mainEnd, "main", doc, this.bookmarks());
    if (!body) body = "<w:p/>";
    body += this.sectPrXml(this.seps.length - 1, doc);
    const documentXml = `${XML_HEAD}<w:document ${NS}><w:body>${body}</w:body></w:document>`;
    const numbering = this.numberingXml();
    if (numbering) doc.add("numbering", "numbering.xml");
    const stylesXml = this.stylesXml();

    // 설정
    const [dopFc, dopLcb] = d.lcb(FC.dop);
    const facing = dopLcb ? !!(d.tbl[dopFc] & 1) : false;
    const tab = dopLcb ? u16(d.tbl, dopFc + 10) : 720;
    let settings = `${XML_HEAD}<w:settings ${NS}><w:defaultTabStop w:val="${tab || 720}"/>`;
    if (facing) settings += "<w:evenAndOddHeaders/>";
    settings += '<w:characterSpacingControl w:val="doNotCompress"/>';
    if (hasFtn) settings += '<w:footnotePr><w:footnote w:id="-1"/><w:footnote w:id="0"/></w:footnotePr>';
    if (hasEdn) settings += '<w:endnotePr><w:endnote w:id="-1"/><w:endnote w:id="0"/></w:endnotePr>';
    settings += '<w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="11"/></w:compat>';
    settings += "</w:settings>";

    // 패키지
    const exts = new Set(this.media.map((m) => m.m.ext));
    const MIME: Record<string, string> = { png: "image/png", jpeg: "image/jpeg", gif: "image/gif", bmp: "image/bmp", tiff: "image/tiff", emf: "image/x-emf", wmf: "image/x-wmf" };
    let ct = `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">`;
    ct += '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>';
    for (const e of exts) ct += `<Default Extension="${e}" ContentType="${MIME[e] ?? "application/octet-stream"}"/>`;
    ct += `<Override PartName="/word/document.xml" ContentType="${CT_W}document.main+xml"/>`;
    ct += `<Override PartName="/word/styles.xml" ContentType="${CT_W}styles+xml"/>`;
    ct += `<Override PartName="/word/settings.xml" ContentType="${CT_W}settings+xml"/>`;
    if (numbering) ct += `<Override PartName="/word/numbering.xml" ContentType="${CT_W}numbering+xml"/>`;
    for (const p of this.parts) ct += `<Override PartName="/${p.name}" ContentType="${p.type}"/>`;
    ct += "</Types>";

    const enc = new TextEncoder();
    const files: [string, Uint8Array][] = [
      ["[Content_Types].xml", enc.encode(ct)],
      [
        "_rels/.rels",
        enc.encode(
          `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}officeDocument" Target="word/document.xml"/></Relationships>`,
        ),
      ],
      ["word/document.xml", enc.encode(documentXml)],
      ["word/_rels/document.xml.rels", enc.encode(doc.xml())],
      ["word/styles.xml", enc.encode(stylesXml)],
      ["word/settings.xml", enc.encode(settings)],
    ];
    if (numbering) files.push(["word/numbering.xml", enc.encode(numbering)]);
    for (const p of this.parts) {
      files.push([p.name, enc.encode(p.xml)]);
      if (p.rels && p.rels.rels.length) files.push([p.name.replace(/^word\//, "word/_rels/") + ".rels", enc.encode(p.rels.xml())]);
    }
    for (const m of this.media) {
      let bytes: Uint8Array;
      try {
        bytes = await m.m.bytes;
      } catch {
        bytes = new Uint8Array(0);
      }
      files.push([`word/media/${m.name}`, bytes]);
    }
    const entries: ZipEntry[] = [];
    for (const [name, data] of files) entries.push(await makeEntry(name, data));
    return writeZip(entries);
  }
}

/** Word 97-2003 (.doc) 바이트 → .docx 바이트 */
export async function docToDocx(bytes: Uint8Array): Promise<Uint8Array> {
  const d = new DocFile(bytes);
  return new Converter(d).build();
}

/** 시험 · 진단용: 읽은 구조 요약 */
export function inspectDoc(bytes: Uint8Array) {
  const d = new DocFile(bytes);
  return {
    nFib: d.fib.nFib,
    ccp: d.fib.ccp,
    pieces: d.pieces.length,
    text: String.fromCharCode(...d.chars.subarray(0, Math.min(d.chars.length, d.fib.ccp[0]))),
    styles: d.styles.map((s) => (s ? { istd: s.istd, sti: s.sti, stk: s.stk, name: s.name } : undefined)).filter(Boolean),
    fonts: d.fonts,
    lists: d.lsts.length,
    lfos: d.lfos.length,
    shapes: d.shapes.size,
    blips: d.blips.length,
  };
}
