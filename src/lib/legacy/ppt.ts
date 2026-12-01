/**
 * 옛 PowerPoint 97-2003 (.ppt, [MS-PPT] · [MS-ODRAW]) → PPTX 바이트.
 *
 * 읽는 길: Current User → UserEditAtom → PersistDirectoryAtom (편집 사슬을 끝까지, 새 것이 앞선다) →
 * DocumentContainer (슬라이드 크기 · 글꼴 · 그림 저장소 · 슬라이드 목록) → 슬라이드 · 마스터 · 노트 컨테이너.
 * 슬라이드의 PPDrawing (OfficeArt 도형) 을 DrawingML 로 옮기고, 글 서식은 마스터 서식까지 풀어 런마다 적는다
 * (원본과 같은 모양이 PPTX 마스터 상속에 기대지 않게).
 * 빼는 것: 애니메이션 · 전환 · OLE 원본 (미리 보기 그림만) · 차트 · 조정점 (adj) 값 · 자동 번호 글머리 (PP9 확장).
 */
import { Cfb } from "../cfb";
import { blankPptx, NS_A, NS_P, NS_R } from "../../component/viewer/slide/edit";
import { CT, REL } from "../../component/viewer/slide/pkg";
import { escText } from "../../component/viewer/slide/xml";
import { makeEntry, writeZip, ZipEntry } from "../../component/viewer/slide/zip";

export const PPT_ENCRYPTED = "암호가 걸린 PowerPoint 97-2003 파일은 열 수 없습니다";

// ───── 레코드 ─────

/** 레코드 형식 ([MS-PPT] 2.13.24 RecordType · [MS-ODRAW] 2.1.4) */
const RT = {
  Document: 0x03e8,
  DocumentAtom: 0x03e9,
  Slide: 0x03ee,
  SlideAtom: 0x03ef,
  Notes: 0x03f0,
  NotesAtom: 0x03f1,
  SlidePersistAtom: 0x03f3,
  MainMaster: 0x03f8,
  SlideShowSlideInfoAtom: 0x03f9,
  DrawingGroup: 0x040b,
  Drawing: 0x040c,
  ColorScheme: 0x07f0,
  FontCollection: 0x07d5,
  DocumentTextInfo: 0x03f2,
  SlideListWithText: 0x0ff0,
  OutlineTextRefAtom: 0x0f9e,
  TextHeaderAtom: 0x0f9f,
  TextCharsAtom: 0x0fa0,
  StyleTextPropAtom: 0x0fa1,
  TextMasterStyleAtom: 0x0fa3,
  TextCFExceptionAtom: 0x0fa4,
  TextPFExceptionAtom: 0x0fa5,
  TextRulerAtom: 0x0fa6,
  TextBytesAtom: 0x0fa8,
  FontEntityAtom: 0x0fb7,
  CString: 0x0fba,
  SlideNumberMCAtom: 0x0fd8,
  DateTimeMCAtom: 0x0ff7,
  GenericDateMCAtom: 0x0ff8,
  UserEditAtom: 0x0ff5,
  CurrentUserAtom: 0x0ff6,
  PlaceholderAtom: 0x0bc3,
  PersistDirectoryAtom: 0x1772,
  CryptSession10Container: 0x2f14,
  // OfficeArt
  DggContainer: 0xf000,
  BStoreContainer: 0xf001,
  DgContainer: 0xf002,
  SpgrContainer: 0xf003,
  SpContainer: 0xf004,
  FBSE: 0xf007,
  FSPGR: 0xf009,
  FSP: 0xf00a,
  FOPT: 0xf00b,
  ClientTextbox: 0xf00d,
  ChildAnchor: 0xf00f,
  ClientAnchor: 0xf010,
  ClientData: 0xf011,
  SecondaryFOPT: 0xf121,
  TertiaryFOPT: 0xf122,
};

interface Rec {
  ver: number;
  inst: number;
  type: number;
  off: number;
  body: Uint8Array;
  kids: Rec[];
}

const u16 = (b: Uint8Array, o: number) => (o + 2 <= b.length ? b[o] | (b[o + 1] << 8) : 0);
const i16 = (b: Uint8Array, o: number) => (u16(b, o) << 16) >> 16;
const u32 = (b: Uint8Array, o: number) => (o + 4 <= b.length ? (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0 : 0);
const i32 = (b: Uint8Array, o: number) => u32(b, o) | 0;

function readRec(b: Uint8Array, off: number, depth = 0): Rec | undefined {
  if (off < 0 || off + 8 > b.length) return undefined;
  const vi = u16(b, off);
  const len = u32(b, off + 4);
  const end = Math.min(b.length, off + 8 + len);
  const rec: Rec = { ver: vi & 0xf, inst: vi >> 4, type: u16(b, off + 2), off, body: b.subarray(off + 8, end), kids: [] };
  if (rec.ver === 0xf && depth < 64) rec.kids = readRecs(b, off + 8, end, depth + 1);
  return rec;
}

function readRecs(b: Uint8Array, start: number, end: number, depth = 0): Rec[] {
  const out: Rec[] = [];
  let o = start;
  while (o + 8 <= end) {
    const r = readRec(b.subarray(0, end), o, depth);
    if (!r) break;
    out.push(r);
    o += 8 + u32(b, o + 4);
  }
  return out;
}

const kid = (r: Rec | undefined, type: number, inst?: number) => r?.kids.find((k) => k.type === type && (inst === undefined || k.inst === inst));
const kidsOf = (r: Rec | undefined, type: number) => r?.kids.filter((k) => k.type === type) ?? [];

/** 바이트를 차례로 읽는다 (넘치면 0) */
class Reader {
  constructor(
    readonly b: Uint8Array,
    public p = 0,
  ) {}
  get left() {
    return this.b.length - this.p;
  }
  u16() {
    const v = u16(this.b, this.p);
    this.p += 2;
    return v;
  }
  i16() {
    const v = i16(this.b, this.p);
    this.p += 2;
    return v;
  }
  u32() {
    const v = u32(this.b, this.p);
    this.p += 4;
    return v;
  }
  /** TabStops: 개수 (u16) + 개수 × 4 바이트 */
  skipTabs() {
    const n = this.u16();
    this.p += n * 4;
  }
}

// ───── 글 서식 (TextPFException · TextCFException) ─────

interface PF {
  hasBullet?: boolean;
  bulletHasFont?: boolean;
  bulletHasColor?: boolean;
  bulletHasSize?: boolean;
  bulletChar?: number;
  bulletFont?: number;
  bulletSize?: number;
  bulletColor?: number;
  align?: number;
  lineSpacing?: number;
  spaceBefore?: number;
  spaceAfter?: number;
  leftMargin?: number;
  indent?: number;
}

interface CF {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  font?: number;
  eaFont?: number;
  symFont?: number;
  size?: number;
  color?: number;
  position?: number;
}

function merge<T extends object>(...layers: (T | undefined)[]): T {
  const out = {} as Record<string, unknown>;
  for (const l of layers) if (l) for (const [k, v] of Object.entries(l)) if (v !== undefined) out[k] = v;
  return out as T;
}

function readPF(r: Reader): PF {
  const m = r.u32();
  const pf: PF = {};
  if (m & 0xf) {
    const f = r.u16();
    if (m & 1) pf.hasBullet = !!(f & 1);
    if (m & 2) pf.bulletHasFont = !!(f & 2);
    if (m & 4) pf.bulletHasColor = !!(f & 4);
    if (m & 8) pf.bulletHasSize = !!(f & 8);
  }
  if (m & 0x80) pf.bulletChar = r.u16();
  if (m & 0x10) pf.bulletFont = r.u16();
  if (m & 0x40) pf.bulletSize = r.i16();
  if (m & 0x20) pf.bulletColor = r.u32();
  if (m & 0x800) pf.align = r.u16();
  if (m & 0x1000) pf.lineSpacing = r.i16();
  if (m & 0x2000) pf.spaceBefore = r.i16();
  if (m & 0x4000) pf.spaceAfter = r.i16();
  if (m & 0x100) pf.leftMargin = r.i16();
  if (m & 0x400) pf.indent = r.i16();
  if (m & 0x8000) r.u16(); // defaultTabSize
  if (m & 0x100000) r.skipTabs(); // tabStops
  if (m & 0x10000) r.u16(); // fontAlign
  if (m & 0xe0000) r.u16(); // wrapFlags
  if (m & 0x200000) r.u16(); // textDirection
  return pf;
}

function readCF(r: Reader): CF {
  const m = r.u32();
  const cf: CF = {};
  if (m & 0x3eb7) {
    const s = r.u16();
    if (m & 1) cf.bold = !!(s & 1);
    if (m & 2) cf.italic = !!(s & 2);
    if (m & 4) cf.underline = !!(s & 4);
  }
  if (m & 0x10000) cf.font = r.u16();
  if (m & 0x200000) cf.eaFont = r.u16();
  if (m & 0x400000) r.u16(); // ansiFontRef
  if (m & 0x800000) cf.symFont = r.u16();
  if (m & 0x20000) cf.size = r.u16();
  if (m & 0x40000) cf.color = r.u32();
  if (m & 0x80000) cf.position = r.i16();
  return cf;
}

interface Level {
  pf: PF;
  cf: CF;
}

/** TextMasterStyleAtom: 수준별 문단 · 글자 서식 */
function readMasterStyle(rec: Rec): Level[] {
  const r = new Reader(rec.body);
  const n = Math.min(5, r.u16());
  const out: Level[] = [];
  for (let i = 0; i < n && r.left > 4; i++) {
    let lvl = i;
    if (rec.inst >= 5) lvl = Math.min(4, r.u16());
    const pf = readPF(r);
    const cf = readCF(r);
    out[lvl] = { pf, cf };
  }
  return out;
}

interface StyleRuns {
  pf: { count: number; level: number; pf: PF }[];
  cf: { count: number; cf: CF }[];
}

function readStyleText(body: Uint8Array, len: number): StyleRuns {
  const r = new Reader(body);
  const out: StyleRuns = { pf: [], cf: [] };
  for (let n = 0; n < len + 1 && r.left >= 10; ) {
    const count = r.u32();
    const level = r.u16();
    out.pf.push({ count, level: Math.min(4, level), pf: readPF(r) });
    n += count;
    if (!count) break;
  }
  for (let n = 0; n < len + 1 && r.left >= 8; ) {
    const count = r.u32();
    out.cf.push({ count, cf: readCF(r) });
    n += count;
    if (!count) break;
  }
  return out;
}

function runAt<T extends { count: number }>(runs: T[], pos: number): T | undefined {
  let n = 0;
  for (const r of runs) {
    n += r.count;
    if (pos < n) return r;
  }
  return runs[runs.length - 1];
}

/** TextRulerAtom → 수준별 왼쪽 여백 · 들여쓰기 */
function readRuler(body: Uint8Array): { left: (number | undefined)[]; indent: (number | undefined)[] } {
  const r = new Reader(body);
  const m = r.u32();
  const left: (number | undefined)[] = [];
  const indent: (number | undefined)[] = [];
  if (m & 2) r.i16(); // cLevels
  if (m & 1) r.i16(); // defaultTabSize
  if (m & 4) r.skipTabs();
  for (let i = 0; i < 5; i++) {
    if (m & (8 << i)) left[i] = r.i16();
    if (m & (0x100 << i)) indent[i] = r.i16();
  }
  return { left, indent };
}

// ───── OfficeArt 속성 (OfficeArtFOPT) ─────

interface Prop {
  v: number;
  data?: Uint8Array;
}
type PropMap = Map<number, Prop>;

function readFOPT(rec: Rec): PropMap {
  const m: PropMap = new Map();
  const n = rec.inst;
  const b = rec.body;
  let data = n * 6;
  const complex: [number, number][] = [];
  for (let i = 0; i < n && i * 6 + 6 <= b.length; i++) {
    const id = u16(b, i * 6);
    const v = u32(b, i * 6 + 2);
    const pid = id & 0x3fff;
    m.set(pid, { v });
    if (id & 0x8000) complex.push([pid, v]);
  }
  for (const [pid, len] of complex) {
    if (data + len > b.length) break;
    m.get(pid)!.data = b.subarray(data, data + len);
    data += len;
  }
  return m;
}

/** 속성 겹: 도형 자신 → 마스터 도형 (hspMaster) → 문서 기본값 */
class Opt {
  constructor(readonly layers: PropMap[]) {}
  get(pid: number): Prop | undefined {
    for (const l of this.layers) {
      const p = l.get(pid);
      if (p) return p;
    }
    return undefined;
  }
  num(pid: number, def: number): number {
    return this.get(pid)?.v ?? def;
  }
  has(pid: number) {
    return this.get(pid) !== undefined;
  }
  /** 불 속성 묶음 (아래 16비트 값 · 위 16비트 "씀" 표시) */
  bool(pid: number, bit: number, def: boolean): boolean {
    for (const l of this.layers) {
      const p = l.get(pid);
      if (!p) continue;
      if (p.v >>> 16) {
        if ((p.v >>> (bit + 16)) & 1) return !!((p.v >>> bit) & 1);
      } else return !!((p.v >>> bit) & 1);
    }
    return def;
  }
  str(pid: number): string | undefined {
    const d = this.get(pid)?.data;
    if (!d) return undefined;
    let s = "";
    for (let i = 0; i + 1 < d.length; i += 2) {
      const c = u16(d, i);
      if (!c) break;
      s += String.fromCharCode(c);
    }
    return s;
  }
}

// ───── 도형 ─────

interface Rect {
  l: number;
  t: number;
  r: number;
  b: number;
}

interface Sp {
  spid: number;
  spt: number;
  flags: number;
  own: PropMap;
  anchor?: Rect;
  /** 아이 좌표 (그룹 안) */
  child?: boolean;
  groupRect?: Rect;
  kids?: Sp[];
  textbox?: Rec;
  placeholder?: { pos: number; id: number };
}

const F_GROUP = 0x1;
const F_DELETED = 0x8;
const F_OLE = 0x10;
const F_FLIPH = 0x40;
const F_FLIPV = 0x80;
const F_BACKGROUND = 0x400;

function readSp(rec: Rec): Sp | undefined {
  if (rec.type === RT.SpgrContainer) {
    const [first, ...rest] = rec.kids;
    const head = first?.type === RT.SpContainer ? readSp(first) : undefined;
    if (!head) return undefined;
    head.kids = (head.flags & F_GROUP ? rest : rec.kids).map(readSp).filter((s): s is Sp => !!s);
    return head;
  }
  if (rec.type !== RT.SpContainer) return undefined;
  const fsp = kid(rec, RT.FSP);
  if (!fsp) return undefined;
  const own: PropMap = new Map();
  for (const o of [kid(rec, RT.FOPT), kid(rec, RT.SecondaryFOPT), kid(rec, RT.TertiaryFOPT)]) if (o) for (const [k, v] of readFOPT(o)) if (!own.has(k)) own.set(k, v);
  const sp: Sp = { spid: u32(fsp.body, 0), spt: fsp.inst, flags: u32(fsp.body, 4), own };
  const ca = kid(rec, RT.ClientAnchor);
  const ch = kid(rec, RT.ChildAnchor);
  if (ca) {
    const b = ca.body;
    sp.anchor = b.length >= 16 ? { t: i32(b, 0), l: i32(b, 4), r: i32(b, 8), b: i32(b, 12) } : { t: i16(b, 0), l: i16(b, 2), r: i16(b, 4), b: i16(b, 6) };
  } else if (ch) {
    const b = ch.body;
    sp.anchor = { l: i32(b, 0), t: i32(b, 4), r: i32(b, 8), b: i32(b, 12) };
    sp.child = true;
  }
  const g = kid(rec, RT.FSPGR);
  if (g) sp.groupRect = { l: i32(g.body, 0), t: i32(g.body, 4), r: i32(g.body, 8), b: i32(g.body, 12) };
  sp.textbox = kid(rec, RT.ClientTextbox);
  const ph = kid(kid(rec, RT.ClientData), RT.PlaceholderAtom);
  if (ph) sp.placeholder = { pos: i32(ph.body, 0), id: ph.body[4] ?? 0 };
  return sp;
}

/** Dg 안의 모든 도형 (그룹 안까지) */
function eachSp(list: Sp[] | undefined, fn: (s: Sp) => void) {
  for (const s of list ?? []) {
    fn(s);
    eachSp(s.kids, fn);
  }
}

/** [MS-ODRAW] MSOSPT → DrawingML 프리셋 */
const PRESET: Record<number, string> = {
  1: "rect", 2: "roundRect", 3: "ellipse", 4: "diamond", 5: "triangle", 6: "rtTriangle", 7: "parallelogram", 8: "trapezoid", 9: "hexagon", 10: "octagon", 11: "plus", 12: "star5", 13: "rightArrow", 14: "rightArrow", 15: "homePlate", 16: "cube", 17: "wedgeRoundRectCallout", 18: "star16", 19: "arc", 20: "line", 21: "plaque", 22: "can", 23: "donut",
  32: "straightConnector1", 33: "bentConnector2", 34: "bentConnector3", 35: "bentConnector4", 36: "bentConnector5", 37: "curvedConnector2", 38: "curvedConnector3", 39: "curvedConnector4", 40: "curvedConnector5",
  41: "callout1", 42: "callout2", 43: "callout3", 44: "accentCallout1", 45: "accentCallout2", 46: "accentCallout3", 47: "borderCallout1", 48: "borderCallout2", 49: "borderCallout3", 50: "accentBorderCallout1", 51: "accentBorderCallout2", 52: "accentBorderCallout3",
  53: "ribbon", 54: "ribbon2", 55: "chevron", 56: "pentagon", 57: "noSmoking", 58: "star8", 59: "star16", 60: "star32", 61: "wedgeRectCallout", 62: "wedgeRoundRectCallout", 63: "wedgeEllipseCallout", 64: "wave", 65: "foldedCorner", 66: "leftArrow", 67: "downArrow", 68: "upArrow", 69: "leftRightArrow", 70: "upDownArrow", 71: "irregularSeal1", 72: "irregularSeal2", 73: "lightningBolt", 74: "heart", 75: "rect", 76: "quadArrow",
  77: "leftArrowCallout", 78: "rightArrowCallout", 79: "upArrowCallout", 80: "downArrowCallout", 81: "leftRightArrowCallout", 82: "upDownArrowCallout", 83: "quadArrowCallout", 84: "bevel", 85: "leftBracket", 86: "rightBracket", 87: "leftBrace", 88: "rightBrace", 89: "leftUpArrow", 90: "bentUpArrow", 91: "bentArrow", 92: "star24", 93: "stripedRightArrow", 94: "notchedRightArrow", 95: "blockArc", 96: "smileyFace", 97: "verticalScroll", 98: "horizontalScroll", 99: "circularArrow", 100: "circularArrow", 101: "uturnArrow", 102: "curvedRightArrow", 103: "curvedLeftArrow", 104: "curvedUpArrow", 105: "curvedDownArrow", 106: "cloudCallout", 107: "ellipseRibbon", 108: "ellipseRibbon2",
  109: "flowChartProcess", 110: "flowChartDecision", 111: "flowChartInputOutput", 112: "flowChartPredefinedProcess", 113: "flowChartInternalStorage", 114: "flowChartDocument", 115: "flowChartMultidocument", 116: "flowChartTerminator", 117: "flowChartPreparation", 118: "flowChartManualInput", 119: "flowChartManualOperation", 120: "flowChartConnector", 121: "flowChartPunchedCard", 122: "flowChartPunchedTape", 123: "flowChartSummingJunction", 124: "flowChartOr", 125: "flowChartCollate", 126: "flowChartSort", 127: "flowChartExtract", 128: "flowChartMerge", 129: "flowChartOfflineStorage", 130: "flowChartOnlineStorage", 131: "flowChartMagneticTape", 132: "flowChartMagneticDisk", 133: "flowChartMagneticDrum", 134: "flowChartDisplay", 135: "flowChartDelay",
  176: "flowChartAlternateProcess", 177: "flowChartOffpageConnector", 178: "callout1", 179: "accentCallout1", 180: "borderCallout1", 181: "accentBorderCallout1", 182: "leftRightUpArrow", 183: "sun", 184: "moon", 185: "bracketPair", 186: "bracePair", 187: "star4", 188: "doubleWave",
  189: "actionButtonBlank", 190: "actionButtonHome", 191: "actionButtonHelp", 192: "actionButtonInformation", 193: "actionButtonForwardNext", 194: "actionButtonBackPrevious", 195: "actionButtonEnd", 196: "actionButtonBeginning", 197: "actionButtonReturn", 198: "actionButtonDocument", 199: "actionButtonSound", 200: "actionButtonMovie", 202: "rect",
};
const isLineSpt = (spt: number) => spt === 20 || (spt >= 32 && spt <= 40);

// ───── 그림 (BLIP) ─────

interface Img {
  ext: string;
  data: Uint8Array;
}

/** 압축된 EMF/WMF 풀기 — 망가진 · 악의적인 파일 (압축 폭탄) 에 메모리가 바닥나지 않게 128MB 에서 멈춘다 */
async function inflateZlib(data: Uint8Array, limit = 128 * 1024 * 1024): Promise<Uint8Array> {
  const reader = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream("deflate") as unknown as TransformStream<Uint8Array, Uint8Array>).getReader();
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

/** WMF 에 Aldus 머리 (placeable header) 가 없으면 붙인다 */
function placeableWmf(wmf: Uint8Array, bounds: Rect, cx: number): Uint8Array {
  if (u32(wmf, 0) === 0x9ac6cdd7) return wmf;
  const h = new Uint8Array(22);
  const dv = new DataView(h.buffer);
  const w = bounds.r - bounds.l;
  const inch = w > 0 && cx > 0 ? Math.max(1, Math.min(65535, Math.round(w / (cx / 914400)))) : 1440;
  dv.setUint32(0, 0x9ac6cdd7, true);
  dv.setInt16(6, bounds.l, true);
  dv.setInt16(8, bounds.t, true);
  dv.setInt16(10, bounds.r, true);
  dv.setInt16(12, bounds.b, true);
  dv.setUint16(14, inch, true);
  let sum = 0;
  for (let i = 0; i < 10; i++) sum ^= dv.getUint16(i * 2, true);
  dv.setUint16(20, sum, true);
  const out = new Uint8Array(22 + wmf.length);
  out.set(h);
  out.set(wmf, 22);
  return out;
}

async function readBlip(rec: Rec): Promise<Img | undefined> {
  const b = rec.body;
  const uids = rec.inst & 1 ? 32 : 16;
  switch (rec.type) {
    case 0xf01a: // EMF
    case 0xf01b: {
      // WMF
      const h = uids;
      const cb = u32(b, h);
      const bounds = { l: i32(b, h + 4), t: i32(b, h + 8), r: i32(b, h + 12), b: i32(b, h + 16) };
      const cx = i32(b, h + 20);
      const save = u32(b, h + 28);
      const comp = b[h + 32];
      const raw = b.subarray(h + 34, h + 34 + save);
      let data = comp === 0 ? await inflateZlib(raw) : raw;
      if (cb && data.length > cb) data = data.subarray(0, cb);
      if (rec.type === 0xf01b) return { ext: "wmf", data: placeableWmf(data, bounds, cx) };
      return { ext: "emf", data };
    }
    case 0xf01d: // JPEG
    case 0xf02a:
      return { ext: "jpeg", data: b.subarray(uids + 1) };
    case 0xf01e:
      return { ext: "png", data: b.subarray(uids + 1) };
    case 0xf029:
      return { ext: "tiff", data: b.subarray(uids + 1) };
    case 0xf01f: {
      // DIB → BMP 파일 머리를 붙인다
      const dib = b.subarray(uids + 1);
      const hs = u32(dib, 0);
      const bits = u16(dib, 14);
      const used = u32(dib, 32);
      const colors = used || (bits <= 8 ? 1 << bits : 0);
      const masks = hs === 40 && u32(dib, 16) === 3 ? 12 : 0;
      const out = new Uint8Array(14 + dib.length);
      const dv = new DataView(out.buffer);
      out[0] = 0x42;
      out[1] = 0x4d;
      dv.setUint32(2, out.length, true);
      dv.setUint32(10, 14 + hs + masks + colors * 4, true);
      out.set(dib, 14);
      return { ext: "bmp", data: out };
    }
  }
  return undefined;
}

// ───── 문서 ─────

interface TextBlock {
  type: number;
  text: string;
  style?: Uint8Array;
  ruler?: Uint8Array;
  fields: Map<number, "slidenum" | "datetime">;
}

/** 글 묶음 (TextHeaderAtom 으로 시작하는 레코드들) */
function readTextBlocks(recs: Rec[]): TextBlock[] {
  const out: TextBlock[] = [];
  let cur: TextBlock | undefined;
  for (const r of recs) {
    if (r.type === RT.TextHeaderAtom) {
      cur = { type: u32(r.body, 0), text: "", fields: new Map() };
      out.push(cur);
      continue;
    }
    if (!cur) continue;
    if (r.type === RT.TextCharsAtom) {
      let s = "";
      for (let i = 0; i + 1 < r.body.length; i += 2) s += String.fromCharCode(u16(r.body, i));
      cur.text = s;
    } else if (r.type === RT.TextBytesAtom) {
      let s = "";
      for (let i = 0; i < r.body.length; i++) s += String.fromCharCode(r.body[i]);
      cur.text = s;
    } else if (r.type === RT.StyleTextPropAtom) cur.style = r.body;
    else if (r.type === RT.TextRulerAtom) cur.ruler = r.body;
    else if (r.type === RT.SlideNumberMCAtom) cur.fields.set(i32(r.body, 0), "slidenum");
    else if (r.type === RT.DateTimeMCAtom || r.type === RT.GenericDateMCAtom) cur.fields.set(i32(r.body, 0), "datetime");
  }
  return out;
}

interface Master {
  rec: Rec;
  id: number;
  /** 제목 마스터 → 그 주 마스터 */
  styles: Level[][];
  scheme: string[];
  shapes: Sp[];
  bg?: Sp;
  name?: string;
}

interface SlideInfo {
  rec: Rec;
  id: number;
  texts: TextBlock[];
}

const DEFAULT_SCHEME = ["FFFFFF", "000000", "808080", "000000", "BBE0E3", "333399", "009999", "99CC00"];
const hex2 = (n: number) => n.toString(16).padStart(2, "0").toUpperCase();
const rgbHex = (v: number) => hex2(v & 0xff) + hex2((v >>> 8) & 0xff) + hex2((v >>> 16) & 0xff);

function readScheme(rec: Rec | undefined): string[] | undefined {
  if (!rec || rec.body.length < 32) return undefined;
  return Array.from({ length: 8 }, (_, i) => rgbHex(u32(rec.body, i * 4)));
}

/** 마스터 단위 (1/576 인치) → EMU */
const MU = 1587.5;
const emu = (v: number) => Math.round(v * MU);

const escA = (s: string) => escText(s).replace(/"/g, "&quot;");

class Doc {
  readonly persist = new Map<number, number>();
  readonly fonts: string[] = [];
  readonly masters = new Map<number, Master>();
  primary?: Master;
  readonly slides: SlideInfo[] = [];
  readonly notes = new Map<number, SlideInfo>();
  readonly masterSp = new Map<number, PropMap>();
  defaults: PropMap = new Map();
  docCF: CF = {};
  docPF: PF = {};
  docOther: Level[] = [];
  blipRecs: (Rec | undefined)[] = [];
  images: (Img | undefined)[] = [];
  slideW = 5760;
  slideH = 4320;
  notesW = 4320;
  notesH = 5760;

  constructor(
    readonly doc: Uint8Array,
    readonly pics: Uint8Array | undefined,
  ) {}

  obj(id: number): Rec | undefined {
    const off = this.persist.get(id);
    return off === undefined ? undefined : readRec(this.doc, off);
  }
}

function findUserEdit(doc: Uint8Array, cu: Uint8Array | undefined): number {
  if (cu && cu.length >= 20) {
    const token = u32(cu, 12);
    if (token === 0xf3d1c4df) throw new Error(PPT_ENCRYPTED);
    const off = u32(cu, 16);
    if (u16(doc, off + 2) === RT.UserEditAtom) return off;
  }
  // 현재 사용자 스트림이 없거나 틀리면 맨 바깥 레코드에서 마지막 UserEditAtom
  let last = -1;
  for (let o = 0; o + 8 <= doc.length; o += 8 + u32(doc, o + 4)) if (u16(doc, o + 2) === RT.UserEditAtom) last = o;
  if (last < 0) throw new Error("PowerPoint 97-2003 문서의 편집 기록을 찾지 못했습니다");
  return last;
}

function loadDoc(bytes: Uint8Array): { d: Doc; docRec: Rec } {
  const cfb = Cfb.open(bytes);
  const doc = cfb.stream("PowerPoint Document");
  if (!doc) throw new Error("PowerPoint 97-2003 파일이 아닙니다");
  if (cfb.has("EncryptedSummary")) throw new Error(PPT_ENCRYPTED);
  const d = new Doc(doc, cfb.stream("Pictures"));

  // 편집 사슬: 새 편집부터 옛 편집으로. 먼저 본 persist id 가 이긴다
  let off = findUserEdit(doc, cfb.stream("Current User"));
  let docRef = 0;
  let cryptRef = 0;
  const seen = new Set<number>();
  for (let first = true; off > 0 && !seen.has(off) && u16(doc, off + 2) === RT.UserEditAtom; first = false) {
    seen.add(off);
    const ue = readRec(doc, off)!;
    const b = ue.body;
    if (first) {
      docRef = u32(b, 16);
      if (b.length >= 32) cryptRef = u32(b, 28);
    }
    const pd = readRec(doc, u32(b, 12));
    if (pd?.type === RT.PersistDirectoryAtom) {
      const r = new Reader(pd.body);
      while (r.left >= 4) {
        const h = r.u32();
        const start = h & 0xfffff;
        const n = h >>> 20;
        for (let i = 0; i < n && r.left >= 4; i++) {
          const o = r.u32();
          if (!d.persist.has(start + i)) d.persist.set(start + i, o);
        }
      }
    }
    off = u32(b, 8);
  }
  if (cryptRef && d.obj(cryptRef)?.type === RT.CryptSession10Container) throw new Error(PPT_ENCRYPTED);
  const docRec = d.obj(docRef);
  if (docRec?.type !== RT.Document) throw new Error("PowerPoint 97-2003 문서 본문을 찾지 못했습니다");
  return { d, docRec };
}

// ───── 글 → DrawingML ─────

interface TextCtx {
  d: Doc;
  styles: Level[][];
  scheme: string[];
  slideNum: number;
}

function schemeColor(v: number | undefined, scheme: string[]): string | undefined {
  if (v === undefined) return undefined;
  const idx = v >>> 24;
  if (idx === 0xfe) return rgbHex(v);
  if (idx < 8) return scheme[idx];
  return undefined;
}

/** 글 종류의 바탕 (가운데 본문 · 반 본문 → 본문, 가운데 제목 → 제목) */
const baseType = (t: number) => (t === 5 || t === 7 || t === 8 ? 1 : t === 6 ? 0 : t);

function masterLevel(ctx: TextCtx, type: number, level: number): Level {
  // 아래 수준은 바뀐 것만 적혀 있다 — 1 수준부터 겹쳐 쓴다
  const stack = (lv: Level[] | undefined): Level | undefined => {
    if (!lv || !lv.length) return undefined;
    const upto = lv.slice(0, Math.min(level, lv.length - 1) + 1).filter(Boolean);
    return { pf: merge<PF>(...upto.map((l) => l.pf)), cf: merge<CF>(...upto.map((l) => l.cf)) };
  };
  const pick = (t: number) => stack(ctx.styles[t]);
  const other = stack(ctx.d.docOther);
  // 자리 표시자가 아닌 글 (Other) 은 문서 기본 서식 (DocumentTextInfo 의 TextMasterStyleAtom) 이 먼저다
  const base = type === 4 && other ? undefined : (pick(baseType(type)) ?? (type === 2 ? pick(1) : undefined) ?? pick(4));
  const own = type !== baseType(type) ? pick(type) : undefined;
  return { pf: merge<PF>(ctx.d.docPF, other?.pf, base?.pf, own?.pf), cf: merge<CF>(ctx.d.docCF, other?.cf, base?.cf, own?.cf) };
}

const spc = (v: number) => (v >= 0 ? `<a:spcPct val="${Math.min(13200000, v * 1000)}"/>` : `<a:spcPts val="${Math.min(158400, Math.round((-v * 100) / 8))}"/>`);
const ALIGN = ["l", "ctr", "r", "just", "dist", "thaiDist", "justLow"];

function pPrXml(tag: string, pf: PF, ctx: TextCtx, level: number | undefined, extra = ""): string {
  const attrs: string[] = [];
  if (pf.leftMargin !== undefined) attrs.push(`marL="${emu(pf.leftMargin)}"`);
  if (pf.indent !== undefined) attrs.push(`indent="${emu(pf.indent - (pf.leftMargin ?? 0))}"`);
  if (level) attrs.push(`lvl="${level}"`);
  if (pf.align !== undefined) attrs.push(`algn="${ALIGN[pf.align] ?? "l"}"`);
  let c = "";
  if (pf.lineSpacing !== undefined) c += `<a:lnSpc>${spc(pf.lineSpacing)}</a:lnSpc>`;
  if (pf.spaceBefore !== undefined) c += `<a:spcBef>${spc(pf.spaceBefore)}</a:spcBef>`;
  if (pf.spaceAfter !== undefined) c += `<a:spcAft>${spc(pf.spaceAfter)}</a:spcAft>`;
  if (pf.hasBullet) {
    const col = pf.bulletHasColor ? schemeColor(pf.bulletColor, ctx.scheme) : undefined;
    c += col ? `<a:buClr><a:srgbClr val="${col}"/></a:buClr>` : "<a:buClrTx/>";
    const sz = pf.bulletHasSize ? pf.bulletSize : undefined;
    c += sz && sz > 0 ? `<a:buSzPct val="${Math.max(25000, Math.min(400000, sz * 1000))}"/>` : sz && sz < 0 ? `<a:buSzPts val="${Math.min(400000, -sz * 100)}"/>` : "<a:buSzTx/>";
    const font = pf.bulletHasFont && pf.bulletFont !== undefined ? ctx.d.fonts[pf.bulletFont] : undefined;
    c += font ? `<a:buFont typeface="${escA(font)}"/>` : "<a:buFontTx/>";
    let ch = pf.bulletChar ?? 0x2022;
    if (ch >= 0xf000 && ch <= 0xf0ff) ch -= 0xf000;
    if (ch < 0x20 || (ch >= 0xd800 && ch <= 0xdfff)) ch = 0x2022;
    c += `<a:buChar char="${escA(String.fromCharCode(ch))}"/>`;
  } else if (pf.hasBullet === false) c += "<a:buNone/>";
  c += extra;
  return `<${tag}${attrs.length ? " " + attrs.join(" ") : ""}${c ? `>${c}</${tag}>` : "/>"}`;
}

function rPrXml(tag: string, cf: CF, ctx: TextCtx, lang: string): string {
  const attrs = [`lang="${lang}"`, `altLang="en-US"`];
  if (cf.size) attrs.push(`sz="${Math.max(100, Math.min(400000, cf.size * 100))}"`);
  if (cf.bold !== undefined) attrs.push(`b="${cf.bold ? 1 : 0}"`);
  if (cf.italic !== undefined) attrs.push(`i="${cf.italic ? 1 : 0}"`);
  if (cf.underline !== undefined) attrs.push(`u="${cf.underline ? "sng" : "none"}"`);
  if (cf.position) attrs.push(`baseline="${Math.max(-100000, Math.min(100000, cf.position * 1000))}"`);
  attrs.push('dirty="0"');
  let c = "";
  const col = schemeColor(cf.color, ctx.scheme);
  if (col) c += `<a:solidFill><a:srgbClr val="${col}"/></a:solidFill>`;
  const latin = cf.font !== undefined ? ctx.d.fonts[cf.font] : undefined;
  const ea = cf.eaFont !== undefined ? ctx.d.fonts[cf.eaFont] : undefined;
  if (latin) c += `<a:latin typeface="${escA(latin)}"/>`;
  if (ea || latin) c += `<a:ea typeface="${escA((ea || latin)!)}"/>`;
  const sym = cf.symFont !== undefined ? ctx.d.fonts[cf.symFont] : undefined;
  if (sym) c += `<a:sym typeface="${escA(sym)}"/>`;
  return `<${tag} ${attrs.join(" ")}${c ? `>${c}</${tag}>` : "/>"}`;
}

const langOf = (s: string) => (/[ᄀ-ᇿ㄰-㆏가-힯]/.test(s) ? "ko-KR" : "en-US");

/** 글 묶음 → a:p 들 */
function parasXml(tb: TextBlock | undefined, ctx: TextCtx, type: number): string {
  const text = tb?.text ?? "";
  const style = tb?.style ? readStyleText(tb.style, text.length) : { pf: [], cf: [] };
  const ruler = tb?.ruler ? readRuler(tb.ruler) : undefined;
  const out: string[] = [];
  let start = 0;
  for (;;) {
    let end = text.indexOf("\r", start);
    if (end < 0) end = text.length;
    const pr = runAt(style.pf, start);
    const level = pr?.level ?? 0;
    const ml = masterLevel(ctx, type, level);
    const rulerPF: PF = { leftMargin: ruler?.left[level], indent: ruler?.indent[level] };
    const pf = merge<PF>(ml.pf, rulerPF, pr?.pf);
    let runs = "";
    let i = start;
    while (i < end) {
      const ch = text[i];
      const cfr = runAt(style.cf, i);
      const cf = merge<CF>(ml.cf, cfr?.cf);
      if (ch === "\v") {
        runs += `<a:br>${rPrXml("a:rPr", cf, ctx, "ko-KR")}</a:br>`;
        i++;
        continue;
      }
      const field = tb?.fields.get(i);
      if (field) {
        const t = field === "slidenum" ? String(ctx.slideNum || "‹#›") : new Date().toLocaleDateString("ko-KR");
        runs += `<a:fld id="{B6F15528-21DE-4FAA-801E-634DDDAF4B2B}" type="${field === "slidenum" ? "slidenum" : "datetime1"}">${rPrXml("a:rPr", cf, ctx, "ko-KR")}<a:t>${escText(t)}</a:t></a:fld>`;
        i++;
        continue;
      }
      let j = i + 1;
      while (j < end && text[j] !== "\v" && runAt(style.cf, j) === cfr && !tb?.fields.has(j)) j++;
      const s = text.slice(i, j);
      runs += `<a:r>${rPrXml("a:rPr", cf, ctx, langOf(s))}<a:t>${escText(s)}</a:t></a:r>`;
      i = j;
    }
    const endCf = merge<CF>(ml.cf, runAt(style.cf, end)?.cf);
    out.push(`<a:p>${pPrXml("a:pPr", pf, ctx, level)}${runs}${rPrXml("a:endParaRPr", endCf, ctx, "ko-KR")}</a:p>`);
    if (end >= text.length) break;
    start = end + 1;
  }
  return out.join("");
}

// ───── 도형 → DrawingML ─────

class Part {
  readonly rels: { id: string; type: string; target: string }[] = [];
  add(type: string, target: string): string {
    const f = this.rels.find((r) => r.type === type && r.target === target);
    if (f) return f.id;
    const id = `rId${this.rels.length + 1}`;
    this.rels.push({ id, type, target });
    return id;
  }
  xml(): string {
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${this.rels.map((r) => `<Relationship Id="${r.id}" Type="${r.type}" Target="${escA(r.target)}"/>`).join("")}</Relationships>`;
  }
}

interface ShapeCtx extends TextCtx {
  part: Part;
  nextId: number;
  /** 그림 저장소 번호 → 파트 경로 */
  media: (pib: number) => string | undefined;
  /** 자리 표시자 번호 (본문 다음) */
  phIdx: number;
}

function shapeColor(v: number, opt: Opt, ctx: ShapeCtx, depth = 0): string {
  const flags = v >>> 24;
  if (flags & 0x08) return ctx.scheme[v & 0xff] ?? "000000";
  if (flags & 0x10) {
    if (depth > 2) return "808080";
    switch (v & 0xff) {
      case 0xf0:
        return shapeColor(opt.num(0x181, 0xffffff), opt, ctx, depth + 1);
      case 0xf1:
        return shapeColor(opt.num(0x1c0, 0), opt, ctx, depth + 1);
      case 0xf2:
        return shapeColor(opt.num(0x1c2, 0xffffff), opt, ctx, depth + 1);
      case 0xf3:
        return shapeColor(opt.num(0x183, 0xffffff), opt, ctx, depth + 1);
    }
    return "808080";
  }
  return rgbHex(v);
}

const alphaXml = (op: number | undefined) => (op !== undefined && op < 0x10000 ? `<a:alpha val="${Math.max(0, Math.round((op / 65536) * 100000))}"/>` : "");
const clr = (hex: string, op?: number) => `<a:srgbClr val="${hex}"${alphaXml(op) ? `>${alphaXml(op)}</a:srgbClr>` : "/>"}`;

function blipFillXml(pib: number, ctx: ShapeCtx, tag: string, opt?: Opt): string | undefined {
  const target = ctx.media(pib);
  if (!target) return undefined;
  const rId = ctx.part.add(REL.image, `../media/${target}`);
  let src = "";
  if (opt) {
    const c = (pid: number) => Math.round(((opt.num(pid, 0) | 0) / 65536) * 100000);
    const [t, b, l, r] = [c(0x100), c(0x101), c(0x102), c(0x103)];
    if (t || b || l || r) src = `<a:srcRect${l ? ` l="${l}"` : ""}${t ? ` t="${t}"` : ""}${r ? ` r="${r}"` : ""}${b ? ` b="${b}"` : ""}/>`;
  }
  return `<${tag} rotWithShape="1"><a:blip r:embed="${rId}"/>${src || "<a:srcRect/>"}<a:stretch><a:fillRect/></a:stretch></${tag}>`;
}

function fillXml(opt: Opt, ctx: ShapeCtx): string {
  if (!opt.bool(0x1bf, 4, true)) return "<a:noFill/>";
  const type = opt.num(0x180, 0);
  const fore = shapeColor(opt.num(0x181, 0xffffff), opt, ctx);
  const op = opt.get(0x182)?.v;
  if (type === 2 || type === 3) {
    const pib = opt.num(0x186, 0);
    const x = pib ? blipFillXml(pib, ctx, "a:blipFill") : undefined;
    if (x) return type === 2 ? x.replace("<a:stretch><a:fillRect/></a:stretch>", '<a:tile tx="0" ty="0" sx="100000" sy="100000" flip="none" algn="tl"/>') : x;
  }
  if (type >= 4 && type <= 8) {
    const back = shapeColor(opt.num(0x183, 0xffffff), opt, ctx);
    const bop = opt.get(0x184)?.v;
    const focus = opt.num(0x18c, 0) | 0;
    const angle = (opt.num(0x18b, 0) | 0) / 65536;
    // fillFocus: 뒤 색 (음수면 앞 색) 이 놓이는 자리 (%). PowerPoint 로 확인: 초점 100 · 각 0 → 앞 색이 위, 각 90 → 왼쪽
    const p = Math.min(100, Math.abs(focus));
    const [A, B] = focus >= 0 ? [clr(fore, op), clr(back, bop)] : [clr(back, bop), clr(fore, op)];
    const stops = p === 0 ? [`<a:gs pos="0">${B}</a:gs>`, `<a:gs pos="100000">${A}</a:gs>`] : p === 100 ? [`<a:gs pos="0">${A}</a:gs>`, `<a:gs pos="100000">${B}</a:gs>`] : [`<a:gs pos="0">${A}</a:gs>`, `<a:gs pos="${p * 1000}">${B}</a:gs>`, `<a:gs pos="100000">${A}</a:gs>`];
    const to = (pid: number) => Math.round(((opt.num(pid, 0) | 0) / 65536) * 100000);
    const rect = `<a:fillToRect l="${to(0x18d)}" t="${to(0x18e)}" r="${100000 - to(0x18f)}" b="${100000 - to(0x190)}"/>`;
    const shade = type === 5 || type === 6 ? `<a:path path="${type === 5 ? "rect" : "shape"}">${rect}</a:path>` : `<a:lin ang="${Math.round((((90 - angle) % 360) + 360) % 360) * 60000}" scaled="1"/>`;
    return `<a:gradFill rotWithShape="1"><a:gsLst>${stops.join("")}</a:gsLst>${shade}</a:gradFill>`;
  }
  if (type === 9) return "<a:noFill/>";
  return `<a:solidFill>${clr(fore, op)}</a:solidFill>`;
}

const DASH = ["solid", "sysDash", "sysDot", "sysDashDot", "sysDashDotDot", "dot", "dash", "lgDash", "dashDot", "lgDashDot", "lgDashDotDot"];
const ARROW = ["none", "triangle", "stealth", "diamond", "oval", "arrow"];
const ASIZE = ["sm", "med", "lg"];
const CMPD = ["sng", "dbl", "thickThin", "thinThick", "tri"];

function lineXml(opt: Opt, ctx: ShapeCtx): string {
  if (!opt.bool(0x1ff, 3, true)) return "<a:ln><a:noFill/></a:ln>";
  const w = opt.num(0x1cb, 9525);
  const col = shapeColor(opt.num(0x1c0, 0), opt, ctx);
  const op = opt.get(0x1c1)?.v;
  const cmpd = CMPD[opt.num(0x1cd, 0)] ?? "sng";
  let c = `<a:solidFill>${clr(col, op)}</a:solidFill>`;
  const dash = DASH[opt.num(0x1ce, 0)];
  if (dash && dash !== "solid") c += `<a:prstDash val="${dash}"/>`;
  const join = opt.num(0x1d6, 2);
  c += join === 0 ? "<a:bevel/>" : join === 1 ? '<a:miter lim="800000"/>' : "<a:round/>";
  for (const [tag, kind, wid, len] of [["a:headEnd", 0x1d0, 0x1d2, 0x1d3], ["a:tailEnd", 0x1d1, 0x1d4, 0x1d5]] as const) {
    const k = ARROW[opt.num(kind, 0)] ?? "none";
    if (k !== "none") c += `<${tag} type="${k}" w="${ASIZE[opt.num(wid, 1)] ?? "med"}" len="${ASIZE[opt.num(len, 1)] ?? "med"}"/>`;
  }
  return `<a:ln w="${w}"${cmpd !== "sng" ? ` cmpd="${cmpd}"` : ""}>${c}</a:ln>`;
}

function shadowXml(opt: Opt, ctx: ShapeCtx): string {
  if (!opt.bool(0x23f, 1, false)) return "";
  const col = shapeColor(opt.num(0x201, 0x808080), opt, ctx);
  const dx = opt.num(0x205, 25400) | 0;
  const dy = opt.num(0x206, 25400) | 0;
  const dist = Math.round(Math.hypot(dx, dy));
  const dir = Math.round((((Math.atan2(dy, dx) * 180) / Math.PI + 360) % 360) * 60000);
  return `<a:effectLst><a:outerShdw dist="${dist}" dir="${dir}" algn="ctr" rotWithShape="0">${clr(col, opt.get(0x204)?.v)}</a:outerShdw></a:effectLst>`;
}

/** 자유형 (pVertices · pSegmentInfo) → a:custGeom */
function custGeomXml(opt: Opt): string | undefined {
  const verts = opt.get(0x145)?.data;
  if (!verts || verts.length < 6) return undefined;
  const n = u16(verts, 0);
  const cb = u16(verts, 4);
  const size = cb === 0xfff0 ? 4 : cb;
  const pts: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    const o = 6 + i * size;
    if (o + size > verts.length) break;
    pts.push(size === 8 ? [i32(verts, o), i32(verts, o + 4)] : [i16(verts, o), i16(verts, o + 2)]);
  }
  if (!pts.length) return undefined;
  const gl = opt.num(0x140, 0);
  const gt = opt.num(0x141, 0);
  const w = Math.max(1, opt.num(0x142, 21600) - gl);
  const h = Math.max(1, opt.num(0x143, 21600) - gt);
  const pt = (p: [number, number]) => `<a:pt x="${p[0] - gl}" y="${p[1] - gt}"/>`;
  let path = "";
  let k = 0;
  const segs = opt.get(0x146)?.data;
  if (segs && segs.length >= 6) {
    const ns = u16(segs, 0);
    const scb = u16(segs, 4) || 2;
    for (let i = 0; i < ns; i++) {
      const s = u16(segs, 6 + i * scb);
      const kind = s >> 13;
      const cnt = s & 0x1fff;
      if (kind === 0) for (let c = 0; c < Math.max(1, cnt) && k < pts.length; c++) path += `<a:lnTo>${pt(pts[k++])}</a:lnTo>`;
      else if (kind === 1) for (let c = 0; c < Math.max(1, cnt) && k + 2 < pts.length; c++) path += `<a:cubicBezTo>${pt(pts[k++])}${pt(pts[k++])}${pt(pts[k++])}</a:cubicBezTo>`;
      else if (kind === 2) {
        if (k < pts.length) path += `<a:moveTo>${pt(pts[k++])}</a:moveTo>`;
      } else if (kind === 3) path += "<a:close/>";
      else if (kind === 4) continue;
      else if (kind === 5 || kind === 6) k += s & 0xff;
    }
  } else {
    path = `<a:moveTo>${pt(pts[0])}</a:moveTo>` + pts.slice(1).map((p) => `<a:lnTo>${pt(p)}</a:lnTo>`).join("");
  }
  if (!path.startsWith("<a:moveTo>")) path = `<a:moveTo>${pt(pts[0])}</a:moveTo>` + path;
  return `<a:custGeom><a:avLst/><a:gdLst/><a:ahLst/><a:cxnLst/><a:rect l="0" t="0" r="r" b="b"/><a:pathLst><a:path w="${w}" h="${h}">${path}</a:path></a:pathLst></a:custGeom>`;
}

/** 회전이 45~135 · 225~315 도면 앵커는 가로 · 세로가 바뀐 채 저장된다 ([MS-ODRAW] 2.3.18) */
function unrotate(a: Rect, deg: number): Rect {
  const n = ((deg % 360) + 360) % 360;
  if (!((n >= 45 && n < 135) || (n >= 225 && n < 315))) return a;
  const cx = (a.l + a.r) / 2;
  const cy = (a.t + a.b) / 2;
  const hw = (a.b - a.t) / 2;
  const hh = (a.r - a.l) / 2;
  return { l: cx - hw, t: cy - hh, r: cx + hw, b: cy + hh };
}

function xfrmXml(sp: Sp, opt: Opt, group?: Rect): string {
  const rot = (opt.num(0x04, 0) | 0) / 65536;
  const raw = sp.anchor ?? { l: 0, t: 0, r: 0, b: 0 };
  const a = unrotate(raw, rot);
  const k = sp.child ? 1 : MU;
  const r = Math.round((((rot % 360) + 360) % 360) * 60000) % 21600000;
  const attrs = `${r ? ` rot="${r}"` : ""}${sp.flags & F_FLIPH ? ' flipH="1"' : ""}${sp.flags & F_FLIPV ? ' flipV="1"' : ""}`;
  const off = `<a:off x="${Math.round(a.l * k)}" y="${Math.round(a.t * k)}"/><a:ext cx="${Math.max(0, Math.round((a.r - a.l) * k))}" cy="${Math.max(0, Math.round((a.b - a.t) * k))}"/>`;
  if (group) {
    const g = group.r > group.l && group.b > group.t ? group : { l: Math.round(a.l * k), t: Math.round(a.t * k), r: Math.round(a.r * k), b: Math.round(a.b * k) };
    return `<a:xfrm${attrs}>${off}<a:chOff x="${g.l}" y="${g.t}"/><a:chExt cx="${g.r - g.l}" cy="${g.b - g.t}"/></a:xfrm>`;
  }
  return `<a:xfrm${attrs}>${off}</a:xfrm>`;
}

/**
 * 표: PPT 는 표를 그룹 (tableProperties 0x39F) 으로 둔다 — 칸은 사각형 (글 · 채우기), 테두리는 선.
 * 칸 모서리로 격자를 세워 a:tbl 로 옮긴다 (합친 칸은 gridSpan · rowSpan).
 */
function tableXml(sp: Sp, opt: Opt, ctx: ShapeCtx, texts: TextBlock[], id: number): string | undefined {
  const kids = sp.kids ?? [];
  const cells = kids.filter((k) => !k.kids && !isLineSpt(k.spt) && k.anchor);
  const lines = kids.filter((k) => isLineSpt(k.spt) && k.anchor);
  if (!cells.length || kids.some((k) => k.kids)) return undefined;
  const a = sp.anchor ?? { l: 0, t: 0, r: 0, b: 0 };
  const k = sp.child ? 1 : MU;
  const g = sp.groupRect && sp.groupRect.r > sp.groupRect.l && sp.groupRect.b > sp.groupRect.t ? sp.groupRect : { l: a.l * k, t: a.t * k, r: a.r * k, b: a.b * k };
  const sx = ((a.r - a.l) * k) / (g.r - g.l);
  const sy = ((a.b - a.t) * k) / (g.b - g.t);
  // 격자 (아이 좌표, 가까운 값은 하나로)
  const tol = Math.max(1, (g.r - g.l) / 2000);
  const uniq = (vs: number[]) => vs.sort((x, y) => x - y).filter((v, i, arr) => i === 0 || v - arr[i - 1] > tol);
  const xs = uniq(cells.flatMap((c) => [c.anchor!.l, c.anchor!.r]));
  const ys = uniq(cells.flatMap((c) => [c.anchor!.t, c.anchor!.b]));
  const at = (vs: number[], v: number) => {
    let best = 0;
    for (let i = 1; i < vs.length; i++) if (Math.abs(vs[i] - v) < Math.abs(vs[best] - v)) best = i;
    return best;
  };
  const cols = xs.length - 1;
  const rows = ys.length - 1;
  if (cols < 1 || rows < 1 || cols * rows > 10000) return undefined;
  const grid: { sp: Sp; c: number; r: number; cs: number; rs: number }[][] = Array.from({ length: rows }, () => []);
  const covered = Array.from({ length: rows }, () => new Array<string>(cols).fill(""));
  for (const c of cells) {
    const c0 = at(xs, c.anchor!.l);
    const c1 = at(xs, c.anchor!.r);
    const r0 = at(ys, c.anchor!.t);
    const r1 = at(ys, c.anchor!.b);
    if (c1 <= c0 || r1 <= r0 || covered[r0][c0]) continue;
    grid[r0][c0] = { sp: c, c: c0, r: r0, cs: c1 - c0, rs: r1 - r0 };
    for (let r = r0; r < r1; r++) for (let cc = c0; cc < c1; cc++) covered[r][cc] = r === r0 && cc === c0 ? "o" : r === r0 ? "h" : cc === c0 ? "v" : "hv";
  }
  // 테두리: 칸 모서리에 걸친 선
  const border = (cell: { sp: Sp }, side: "L" | "R" | "T" | "B"): string => {
    const b = cell.sp.anchor!;
    for (const ln of lines) {
      const l = ln.anchor!;
      const vertical = Math.abs(l.r - l.l) <= tol;
      const horizontal = Math.abs(l.b - l.t) <= tol;
      const hit =
        side === "L" || side === "R"
          ? vertical && Math.abs(l.l - (side === "L" ? b.l : b.r)) <= tol && Math.min(l.t, l.b) <= b.t + tol && Math.max(l.t, l.b) >= b.b - tol
          : horizontal && Math.abs(l.t - (side === "T" ? b.t : b.b)) <= tol && Math.min(l.l, l.r) <= b.l + tol && Math.max(l.l, l.r) >= b.r - tol;
      if (hit) return lineXml(optOf(ln, ctx.d), ctx).replace(/^<a:ln/, `<a:ln${side}`).replace(/<\/a:ln>$/, `</a:ln${side}>`);
    }
    return `<a:ln${side} w="0"><a:noFill/></a:ln${side}>`;
  };
  let trs = "";
  for (let r = 0; r < rows; r++) {
    let tcs = "";
    for (let c = 0; c < cols; c++) {
      const cell = grid[r][c];
      const cov = covered[r][c];
      const merge = cov === "h" ? ' hMerge="1"' : cov === "v" ? ' vMerge="1"' : cov === "hv" ? ' hMerge="1" vMerge="1"' : "";
      if (!cell) {
        tcs += `<a:tc${merge}><a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="ko-KR"/></a:p></a:txBody><a:tcPr/></a:tc>`;
        continue;
      }
      const copt = optOf(cell.sp, ctx.d);
      const tb = textOf(cell.sp, texts);
      const [anchor] = ANCHOR[copt.num(0x87, 0)] ?? ["t"];
      const span = `${cell.cs > 1 ? ` gridSpan="${cell.cs}"` : ""}${cell.rs > 1 ? ` rowSpan="${cell.rs}"` : ""}`;
      const tcPr = `<a:tcPr marL="${copt.num(0x81, 91440)}" marR="${copt.num(0x83, 91440)}" marT="${copt.num(0x82, 45720)}" marB="${copt.num(0x84, 45720)}" anchor="${anchor}">${border(cell, "L")}${border(cell, "R")}${border(cell, "T")}${border(cell, "B")}${fillXml(copt, ctx)}</a:tcPr>`;
      tcs += `<a:tc${span}><a:txBody><a:bodyPr/><a:lstStyle/>${parasXml(tb, ctx, tb?.type ?? 4)}</a:txBody>${tcPr}</a:tc>`;
    }
    trs += `<a:tr h="${Math.round((ys[r + 1] - ys[r]) * sy)}">${tcs}</a:tr>`;
  }
  const gridCols = Array.from({ length: cols }, (_, c) => `<a:gridCol w="${Math.round((xs[c + 1] - xs[c]) * sx)}"/>`).join("");
  const name = opt.str(0x380) || `Table ${id}`;
  const xf = `<p:xfrm><a:off x="${Math.round(a.l * k)}" y="${Math.round(a.t * k)}"/><a:ext cx="${Math.round((a.r - a.l) * k)}" cy="${Math.round((a.b - a.t) * k)}"/></p:xfrm>`;
  return `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="${escA(name)}"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr>${xf}<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr/><a:tblGrid>${gridCols}</a:tblGrid>${trs}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
}

/** PlaceholderEnum → p:ph */
function phXml(id: number, ctx: ShapeCtx): string | undefined {
  switch (id) {
    case 0x01:
    case 0x0d:
      return '<p:ph type="title"/>';
    case 0x03:
    case 0x0f:
      return '<p:ph type="ctrTitle"/>';
    case 0x11:
      return '<p:ph type="title" orient="vert"/>';
    case 0x02:
    case 0x0e:
      return '<p:ph type="body" idx="1"/>';
    case 0x12:
      return '<p:ph type="body" orient="vert" idx="1"/>';
    case 0x04:
    case 0x10:
      return '<p:ph type="subTitle" idx="1"/>';
    case 0x06:
    case 0x0c:
      return '<p:ph type="body" idx="1"/>';
    case 0x05:
    case 0x0b:
      return '<p:ph type="sldImg"/>';
    case 0x07:
      return '<p:ph type="dt" sz="half" idx="10"/>';
    case 0x09:
      return '<p:ph type="ftr" sz="quarter" idx="11"/>';
    case 0x08:
      return '<p:ph type="sldNum" sz="quarter" idx="12"/>';
    case 0x0a:
      return '<p:ph type="hdr" sz="quarter"/>';
    case 0x13:
      return `<p:ph idx="${ctx.phIdx++}"/>`;
    case 0x14:
      return `<p:ph type="chart" idx="${ctx.phIdx++}"/>`;
    case 0x15:
      return `<p:ph type="tbl" idx="${ctx.phIdx++}"/>`;
    case 0x16:
      return `<p:ph type="clipArt" idx="${ctx.phIdx++}"/>`;
    case 0x17:
      return `<p:ph type="dgm" idx="${ctx.phIdx++}"/>`;
    case 0x18:
      return `<p:ph type="media" idx="${ctx.phIdx++}"/>`;
    case 0x19:
      return `<p:ph type="pic" idx="${ctx.phIdx++}"/>`;
    case 0x1a:
      return `<p:ph orient="vert" idx="${ctx.phIdx++}"/>`;
  }
  return undefined;
}

const ANCHOR: [string, boolean][] = [["t", false], ["ctr", false], ["b", false], ["t", true], ["ctr", true], ["b", true], ["t", false], ["b", false], ["t", true], ["b", true]];
const VERT: Record<number, string> = { 1: "vert", 2: "vert270", 3: "vert", 5: "wordArtVert" };

function bodyPrXml(opt: Opt): string {
  const ins = (pid: number, def: number) => opt.num(pid, def);
  const [anchor, ctr] = ANCHOR[opt.num(0x87, 0)] ?? ["t", false];
  const vert = VERT[opt.num(0x88, 0)];
  const wrap = opt.num(0x85, 0) === 2 ? "none" : "square";
  const fit = opt.bool(0xbf, 1, false) ? "<a:spAutoFit/>" : "";
  return `<a:bodyPr wrap="${wrap}" lIns="${ins(0x81, 91440)}" tIns="${ins(0x82, 45720)}" rIns="${ins(0x83, 91440)}" bIns="${ins(0x84, 45720)}"${vert ? ` vert="${vert}"` : ""} rtlCol="0" anchor="${anchor}"${ctr ? ' anchorCtr="1"' : ""}>${fit}</a:bodyPr>`;
}

/** 도형의 글 (ClientTextbox 안, 또는 OutlineTextRefAtom 으로 슬라이드 목록의 글) */
function textOf(sp: Sp, texts: TextBlock[]): TextBlock | undefined {
  if (!sp.textbox) return undefined;
  const ref = kid(sp.textbox, RT.OutlineTextRefAtom);
  if (ref) return texts[i32(ref.body, 0)];
  return readTextBlocks(sp.textbox.kids)[0];
}

function optOf(sp: Sp, d: Doc): Opt {
  const layers = [sp.own];
  const m = sp.own.get(0x301)?.v;
  if (m) {
    const mp = d.masterSp.get(m);
    if (mp && mp !== sp.own) layers.push(mp);
  }
  layers.push(d.defaults);
  return new Opt(layers);
}

function shapeXml(sp: Sp, ctx: ShapeCtx, texts: TextBlock[], skipPh = false): string {
  if (sp.flags & (F_DELETED | F_BACKGROUND)) return "";
  const opt = optOf(sp, ctx.d);
  const id = ctx.nextId++;
  const hidden = opt.bool(0x3bf, 1, false) ? ' hidden="1"' : "";
  const descr = opt.str(0x381);
  if (sp.kids && opt.num(0x39f, 0) & 1) {
    const t = tableXml(sp, opt, ctx, texts, id);
    if (t) return t;
  }
  if (sp.kids) {
    const inner = sp.kids.map((k) => shapeXml(k, ctx, texts, skipPh)).join("");
    const name = opt.str(0x380) || `Group ${id}`;
    return `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="${id}" name="${escA(name)}"${hidden}/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr>${xfrmXml(sp, opt, sp.groupRect)}</p:grpSpPr>${inner}</p:grpSp>`;
  }
  const ph = sp.placeholder && sp.placeholder.id ? phXml(sp.placeholder.id, ctx) : undefined;
  if (skipPh && sp.placeholder?.id) return "";
  const nameAttr = (def: string) => `id="${id}" name="${escA(opt.str(0x380) || `${def} ${id}`)}"${descr ? ` descr="${escA(descr)}"` : ""}${hidden}`;
  const nvPr = ph ? `<p:nvPr>${ph}</p:nvPr>` : "<p:nvPr/>";
  const xfrm = xfrmXml(sp, opt);
  const pib = opt.num(0x104, 0);
  if (pib && (sp.spt === 75 || sp.flags & F_OLE || !sp.textbox)) {
    const blip = blipFillXml(pib, ctx, "p:blipFill", opt);
    if (blip) {
      const ln = opt.bool(0x1ff, 3, false) && opt.has(0x1c0) ? lineXml(opt, ctx) : "";
      return `<p:pic><p:nvPicPr><p:cNvPr ${nameAttr("Picture")}/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr>${nvPr}</p:nvPicPr>${blip}<p:spPr>${xfrm}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${ln}</p:spPr></p:pic>`;
    }
  }
  if (isLineSpt(sp.spt)) {
    return `<p:cxnSp><p:nvCxnSpPr><p:cNvPr ${nameAttr("Connector")}/><p:cNvCxnSpPr/>${nvPr}</p:nvCxnSpPr><p:spPr>${xfrm}<a:prstGeom prst="${PRESET[sp.spt]}"><a:avLst/></a:prstGeom><a:noFill/>${lineXml(opt, ctx)}${shadowXml(opt, ctx)}</p:spPr></p:cxnSp>`;
  }
  const geom = (sp.spt === 0 ? custGeomXml(opt) : undefined) ?? `<a:prstGeom prst="${PRESET[sp.spt] ?? "rect"}"><a:avLst/></a:prstGeom>`;
  const tb = textOf(sp, texts);
  const type = tb?.type ?? (sp.placeholder?.id ? 1 : 4);
  const txt = tb || ph ? `<p:txBody>${bodyPrXml(opt)}<a:lstStyle/>${parasXml(tb, ctx, type)}</p:txBody>` : "";
  const isTextBox = sp.spt === 202;
  const locks = ph ? '<a:spLocks noGrp="1"/>' : "";
  return `<p:sp><p:nvSpPr><p:cNvPr ${nameAttr(isTextBox ? "TextBox" : ph ? "Placeholder" : "Shape")}/><p:cNvSpPr${isTextBox ? ' txBox="1"' : ""}${locks ? `>${locks}</p:cNvSpPr>` : "/>"}${nvPr}</p:nvSpPr><p:spPr>${xfrm}${geom}${fillXml(opt, ctx)}${lineXml(opt, ctx)}${shadowXml(opt, ctx)}</p:spPr>${txt}</p:sp>`;
}

function bgXml(bg: Sp | undefined, ctx: ShapeCtx): string {
  if (!bg) return "";
  const opt = optOf(bg, ctx.d);
  const fill = fillXml(opt, ctx);
  if (fill === "<a:noFill/>") return "";
  return `<p:bg><p:bgPr>${fill}<a:effectLst/></p:bgPr></p:bg>`;
}

// ───── 마스터 · 슬라이드 읽기 ─────

function drawingOf(container: Rec): { shapes: Sp[]; bg?: Sp } {
  const dg = kid(kid(container, RT.Drawing), RT.DgContainer);
  const grp = kid(dg, RT.SpgrContainer);
  const root = grp ? readSp(grp) : undefined;
  const bgRec = kidsOf(dg, RT.SpContainer).map(readSp).find((s) => s && s.flags & F_BACKGROUND);
  return { shapes: root?.kids ?? [], bg: bgRec };
}

function readMaster(d: Doc, rec: Rec, id: number): Master {
  const styles: Level[][] = [];
  for (const s of kidsOf(rec, RT.TextMasterStyleAtom)) styles[s.inst] = readMasterStyle(s);
  const scheme = readScheme(kid(rec, RT.ColorScheme, 1)) ?? readScheme(kid(rec, RT.ColorScheme)) ?? DEFAULT_SCHEME;
  const { shapes, bg } = drawingOf(rec);
  eachSp(shapes, (s) => d.masterSp.set(s.spid, s.own));
  if (bg) d.masterSp.set(bg.spid, bg.own);
  const nm = kid(rec, RT.CString, 2);
  let name: string | undefined;
  if (nm) {
    name = "";
    for (let i = 0; i + 1 < nm.body.length; i += 2) name += String.fromCharCode(u16(nm.body, i));
  }
  return { rec, id, styles, scheme, shapes, bg, name };
}

/** SlideListWithText → (persist id, slide id, 글 묶음) */
function readList(list: Rec | undefined): { persist: number; id: number; texts: TextBlock[] }[] {
  const out: { persist: number; id: number; texts: TextBlock[] }[] = [];
  let group: Rec[] = [];
  const flush = () => {
    if (out.length) out[out.length - 1].texts = readTextBlocks(group);
    group = [];
  };
  for (const r of list?.kids ?? []) {
    if (r.type === RT.SlidePersistAtom) {
      flush();
      out.push({ persist: u32(r.body, 0), id: u32(r.body, 12), texts: [] });
    } else group.push(r);
  }
  flush();
  return out;
}

function parse(bytes: Uint8Array): Doc {
  const { d, docRec } = loadDoc(bytes);
  const da = kid(docRec, RT.DocumentAtom);
  if (da) {
    d.slideW = i32(da.body, 0) || d.slideW;
    d.slideH = i32(da.body, 4) || d.slideH;
    d.notesW = i32(da.body, 8) || d.notesW;
    d.notesH = i32(da.body, 12) || d.notesH;
  }
  // 글꼴 · 문서 기본 서식
  const info = kid(docRec, RT.DocumentTextInfo);
  for (const f of kidsOf(kid(info, RT.FontCollection), RT.FontEntityAtom)) {
    let s = "";
    for (let i = 0; i + 1 < Math.min(64, f.body.length); i += 2) {
      const c = u16(f.body, i);
      if (!c) break;
      s += String.fromCharCode(c);
    }
    d.fonts[f.inst] = s;
  }
  const cfa = kid(info, RT.TextCFExceptionAtom);
  if (cfa) d.docCF = readCF(new Reader(cfa.body));
  const pfa = kid(info, RT.TextPFExceptionAtom);
  if (pfa) d.docPF = readPF(new Reader(pfa.body, 2));
  const tms = kid(info, RT.TextMasterStyleAtom);
  if (tms) d.docOther = readMasterStyle(tms);
  // 그림 저장소 · 기본 도형 속성
  const dgg = kid(kid(docRec, RT.DrawingGroup), RT.DggContainer);
  const fopt = kid(dgg, RT.FOPT);
  if (fopt) d.defaults = readFOPT(fopt);
  for (const bse of kid(dgg, RT.BStoreContainer)?.kids ?? []) {
    if (bse.type !== RT.FBSE) {
      d.blipRecs.push(undefined);
      continue;
    }
    const b = bse.body;
    const size = u32(b, 20);
    const delay = u32(b, 28);
    const nameLen = b[33] ?? 0;
    let blip: Rec | undefined;
    if (b.length > 36 + nameLen + 8) blip = readRec(b, 36 + nameLen);
    else if (d.pics && delay !== 0xffffffff && size) blip = readRec(d.pics, delay);
    d.blipRecs.push(blip);
  }
  // 마스터
  for (const m of readList(kid(docRec, RT.SlideListWithText, 1))) {
    const rec = d.obj(m.persist);
    if (rec && (rec.type === RT.MainMaster || rec.type === RT.Slide)) {
      const master = readMaster(d, rec, m.id);
      d.masters.set(m.id, master);
      if (!d.primary && rec.type === RT.MainMaster) d.primary = master;
    }
  }
  // 제목 마스터는 제 주 마스터의 글 서식을 쓴다
  for (const m of d.masters.values()) {
    if (m.rec.type !== RT.Slide) continue;
    const main = d.masters.get(u32(kid(m.rec, RT.SlideAtom)?.body ?? new Uint8Array(), 12));
    if (main && main !== m) m.styles = main.styles.map((x, i) => m.styles[i] ?? x);
  }
  // 노트 마스터의 도형 (hspMaster 용)
  const nm = da ? d.obj(u32(da.body, 24)) : undefined;
  if (nm) readMaster(d, nm, -1);
  // 슬라이드 · 노트
  for (const s of readList(kid(docRec, RT.SlideListWithText, 0))) {
    const rec = d.obj(s.persist);
    if (rec?.type === RT.Slide) d.slides.push({ rec, id: s.id, texts: s.texts });
  }
  for (const n of readList(kid(docRec, RT.SlideListWithText, 2))) {
    const rec = d.obj(n.persist);
    if (rec?.type === RT.Notes) d.notes.set(n.id, { rec, id: n.id, texts: n.texts });
  }
  return d;
}

// ───── PPTX 쓰기 ─────

const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n';
const NS = `xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}"`;
const GRP_HEAD = '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';
const CLRMAP = 'bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"';

/** 마스터의 글 서식 → p:txStyles 의 수준 목록 */
function lvlStyles(ctx: TextCtx, type: number, levels: number): string {
  let s = "";
  for (let l = 0; l < levels; l++) {
    const ml = masterLevel(ctx, type, l);
    const def = rPrXml("a:defRPr", ml.cf, ctx, "ko-KR").replace(' lang="ko-KR" altLang="en-US"', "").replace(' dirty="0"', "");
    s += pPrXml(`a:lvl${l + 1}pPr`, ml.pf, ctx, undefined, def);
  }
  return s;
}

/** 슬라이드 → 쓸 레이아웃 종류 */
function layoutType(shapes: Sp[]): string {
  const ids = new Set(shapes.map((s) => s.placeholder?.id ?? 0));
  if (ids.has(0x03) || ids.has(0x04) || ids.has(0x0f) || ids.has(0x10)) return "title";
  const title = ids.has(0x01) || ids.has(0x0d);
  const body = [0x02, 0x0e, 0x13, 0x12, 0x14, 0x15, 0x19].some((x) => ids.has(x));
  return title && body ? "obj" : title ? "titleOnly" : body ? "obj" : "blank";
}

export async function pptToPptx(bytes: Uint8Array): Promise<Uint8Array> {
  const d = parse(bytes);
  if (!d.slides.length && !d.masters.size) throw new Error("PowerPoint 97-2003 파일에서 슬라이드를 찾지 못했습니다");
  d.images = await Promise.all(d.blipRecs.map((r) => (r ? readBlip(r).catch(() => undefined) : undefined)));

  const files = new Map<string, string | Uint8Array>();
  const overrides: [string, string][] = [];
  const exts = new Set<string>();
  const mediaNames = new Map<number, string>();
  const media = (pib: number) => {
    const img = d.images[pib - 1];
    if (!img) return undefined;
    let name = mediaNames.get(pib);
    if (!name) {
      name = `image${mediaNames.size + 1}.${img.ext}`;
      mediaNames.set(pib, name);
      files.set(`ppt/media/${name}`, img.data);
      exts.add(img.ext);
    }
    return name;
  };
  const primary = d.primary ?? [...d.masters.values()][0];
  const pScheme = primary?.scheme ?? DEFAULT_SCHEME;
  const pCtx: ShapeCtx = { d, styles: primary?.styles ?? [], scheme: pScheme, slideNum: 0, part: new Part(), nextId: 2, media, phIdx: 13 };

  // 마스터: 자리 표시자 (제목 · 본문) 와 글 서식 · 배경. 꾸밈 도형은 레이아웃마다 넣는다
  const masterPart = pCtx.part;
  const phOf = (m: Master | undefined, ids: number[]) => m?.shapes.find((s) => s.placeholder && ids.includes(s.placeholder.id));
  const W = emu(d.slideW);
  const H = emu(d.slideH);
  const phBox = (s: Sp | undefined, def: [number, number, number, number]) => {
    const a = s?.anchor;
    return a ? `<a:xfrm><a:off x="${emu(a.l)}" y="${emu(a.t)}"/><a:ext cx="${emu(a.r - a.l)}" cy="${emu(a.b - a.t)}"/></a:xfrm>` : `<a:xfrm><a:off x="${Math.round(W * def[0])}" y="${Math.round(H * def[1])}"/><a:ext cx="${Math.round(W * def[2])}" cy="${Math.round(H * def[3])}"/></a:xfrm>`;
  };
  const phSp = (id: number, name: string, ph: string, box: string, anchor = "") => `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr>${ph}</p:nvPr></p:nvSpPr><p:spPr>${box}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr${anchor}/><a:lstStyle/><a:p><a:endParaRPr lang="ko-KR"/></a:p></p:txBody></p:sp>`;
  const masterBg = bgXml(primary?.bg, pCtx) || '<p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg>';

  // 레이아웃: 쓰인 마스터마다 하나 (배경 · 꾸밈 도형 · 자리 표시자)
  const layouts: { path: string; key: number; type: string }[] = [];
  const layoutFor = (m: Master | undefined, type: string): string => {
    const key = m?.id ?? -1;
    const found = layouts.find((l) => l.key === key && l.type === type);
    if (found) return found.path;
    const path = `ppt/slideLayouts/slideLayout${layouts.length + 1}.xml`;
    layouts.push({ path, key, type });
    const part = new Part();
    part.add(REL.slideMaster, "../slideMasters/slideMaster1.xml");
    const ctx: ShapeCtx = { d, styles: m?.styles ?? pCtx.styles, scheme: m?.scheme ?? pScheme, slideNum: 0, part, nextId: 2, media, phIdx: 13 };
    const deco = (m?.shapes ?? []).map((s) => shapeXml(s, ctx, [], true)).join("");
    let phs = "";
    const t = phOf(m, [0x01, 0x03]) ?? phOf(primary, [0x01]);
    const b = phOf(m, [0x02, 0x04]) ?? phOf(primary, [0x02]);
    if (type === "title") phs = phSp(ctx.nextId++, "Title 1", '<p:ph type="ctrTitle"/>', phBox(t, [0.125, 0.16, 0.75, 0.35]), ' anchor="b"') + phSp(ctx.nextId++, "Subtitle 2", '<p:ph type="subTitle" idx="1"/>', phBox(b, [0.125, 0.525, 0.75, 0.24]));
    else if (type === "obj") phs = phSp(ctx.nextId++, "Title 1", '<p:ph type="title"/>', phBox(t, [0.07, 0.05, 0.86, 0.19])) + phSp(ctx.nextId++, "Content 2", '<p:ph idx="1"/>', phBox(b, [0.07, 0.27, 0.86, 0.63]));
    else if (type === "titleOnly") phs = phSp(ctx.nextId++, "Title 1", '<p:ph type="title"/>', phBox(t, [0.07, 0.05, 0.86, 0.19]));
    const name = type === "title" ? "Title Slide" : type === "obj" ? "Title and Content" : type === "titleOnly" ? "Title Only" : "Blank";
    const bg = m && m !== primary ? bgXml(m.bg, ctx) : "";
    files.set(path, `${XML_HEAD}<p:sldLayout ${NS} type="${type}" preserve="1" showMasterSp="0"><p:cSld name="${escA(m?.name ? `${m.name} - ${name}` : name)}">${bg}<p:spTree>${GRP_HEAD}${deco}${phs}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`);
    files.set(path.replace("slideLayouts/", "slideLayouts/_rels/") + ".rels", part.xml());
    overrides.push([path, "application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"]);
    return path;
  };

  // 노트 마스터 (노트가 있을 때만)
  const NW = emu(d.notesW);
  const NH = emu(d.notesH);
  let notesMaster = false;
  const ensureNotesMaster = () => {
    if (notesMaster) return;
    notesMaster = true;
    const ph = (id: number, name: string, type: string, idx: string, x: number, y: number, w: number, h: number) =>
      `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr><a:spLocks noGrp="1"${type === "sldImg" ? ' noRot="1" noChangeAspect="1"' : ""}/></p:cNvSpPr><p:nvPr><p:ph type="${type}"${idx ? ` idx="${idx}"` : ""}/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="${Math.round(x * NW)}" y="${Math.round(y * NH)}"/><a:ext cx="${Math.round(w * NW)}" cy="${Math.round(h * NH)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${type === "sldImg" ? '<a:noFill/><a:ln w="12700"><a:solidFill><a:prstClr val="black"/></a:solidFill></a:ln>' : ""}</p:spPr>${type === "sldImg" ? "" : '<p:txBody><a:bodyPr vert="horz" lIns="91440" tIns="45720" rIns="91440" bIns="45720" rtlCol="0"/><a:lstStyle/><a:p><a:endParaRPr lang="ko-KR"/></a:p></p:txBody>'}</p:sp>`;
    const lvl = (n: number) => `<a:lvl${n}pPr marL="${(n - 1) * 457200}" algn="l" defTabSz="914400" rtl="0" eaLnBrk="1" latinLnBrk="0" hangingPunct="1"><a:defRPr sz="1200" kern="1200"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mn-lt"/><a:ea typeface="+mn-ea"/><a:cs typeface="+mn-cs"/></a:defRPr></a:lvl${n}pPr>`;
    files.set(
      "ppt/notesMasters/notesMaster1.xml",
      `${XML_HEAD}<p:notesMaster ${NS}><p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg><p:spTree>${GRP_HEAD}${ph(2, "Header Placeholder 1", "hdr", "", 0, 0, 0.433, 0.05)}${ph(3, "Date Placeholder 2", "dt", "1", 0.566, 0, 0.433, 0.05)}${ph(4, "Slide Image Placeholder 3", "sldImg", "2", 0.1, 0.125, 0.8, 0.3375)}${ph(5, "Notes Placeholder 4", "body", "3", 0.1, 0.48, 0.8, 0.39)}${ph(6, "Footer Placeholder 5", "ftr", "4", 0, 0.95, 0.433, 0.05)}${ph(7, "Slide Number Placeholder 6", "sldNum", "5", 0.566, 0.95, 0.433, 0.05)}</p:spTree></p:cSld><p:clrMap ${CLRMAP}/><p:notesStyle>${[1, 2, 3, 4, 5, 6, 7, 8, 9].map(lvl).join("")}</p:notesStyle></p:notesMaster>`,
    );
    const np = new Part();
    np.add(REL.theme, "../theme/theme2.xml");
    files.set("ppt/notesMasters/_rels/notesMaster1.xml.rels", np.xml());
    overrides.push(["ppt/notesMasters/notesMaster1.xml", "application/vnd.openxmlformats-officedocument.presentationml.notesMaster+xml"]);
    overrides.push(["ppt/theme/theme2.xml", "application/vnd.openxmlformats-officedocument.theme+xml"]);
  };

  // 슬라이드
  const slidePaths: string[] = [];
  d.slides.forEach((s, i) => {
    const path = `ppt/slides/slide${i + 1}.xml`;
    slidePaths.push(path);
    const sa = kid(s.rec, RT.SlideAtom)?.body ?? new Uint8Array(24);
    const master = d.masters.get(u32(sa, 12)) ?? primary;
    const flags = u16(sa, 20);
    const part = new Part();
    const { shapes, bg } = drawingOf(s.rec);
    const layout = layoutFor(master, layoutType(shapes));
    part.add(REL.slideLayout, `../slideLayouts/${layout.split("/").pop()}`);
    const ownScheme = flags & 2 ? undefined : readScheme(kid(s.rec, RT.ColorScheme, 1));
    const ctx: ShapeCtx = { d, styles: master?.styles ?? [], scheme: ownScheme ?? master?.scheme ?? pScheme, slideNum: i + 1, part, nextId: 2, media, phIdx: 13 };
    const tree = shapes.map((sp) => shapeXml(sp, ctx, s.texts)).join("");
    // 배경: 제 것 (fMasterBackground 꺼짐), 또는 주 마스터와 다른 마스터의 배경
    let bgx = "";
    if (!(flags & 4)) bgx = bgXml(bg, ctx);
    else if (master && master !== primary) bgx = bgXml(master.bg, ctx);
    const info = kid(s.rec, RT.SlideShowSlideInfoAtom);
    const hidden = info && u16(info.body, 10) & 4 ? ' show="0"' : "";
    const showMaster = flags & 1 ? "" : ' showMasterSp="0"';
    files.set(path, `${XML_HEAD}<p:sld ${NS}${showMaster}${hidden}><p:cSld>${bgx}<p:spTree>${GRP_HEAD}${tree}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`);
    overrides.push([path, CT.slide]);

    // 노트
    const notesRef = u32(sa, 16);
    const notes = notesRef ? d.notes.get(notesRef) : undefined;
    if (notes) {
      const { shapes: nshapes } = drawingOf(notes.rec);
      let body: Sp | undefined;
      eachSp(nshapes, (x) => {
        if (!body && x.placeholder && (x.placeholder.id === 0x0c || x.placeholder.id === 0x06)) body = x;
      });
      const tb = body ? textOf(body, notes.texts) : undefined;
      ensureNotesMaster();
      const npath = `ppt/notesSlides/notesSlide${i + 1}.xml`;
      const nctx: ShapeCtx = { ...ctx, part: new Part(), nextId: 2 };
      const paras = parasXml(tb, nctx, 2);
      files.set(
        npath,
        `${XML_HEAD}<p:notes ${NS}><p:cSld><p:spTree>${GRP_HEAD}<p:sp><p:nvSpPr><p:cNvPr id="2" name="Slide Image Placeholder 1"/><p:cNvSpPr><a:spLocks noGrp="1" noRot="1" noChangeAspect="1"/></p:cNvSpPr><p:nvPr><p:ph type="sldImg"/></p:nvPr></p:nvSpPr><p:spPr/></p:sp><p:sp><p:nvSpPr><p:cNvPr id="3" name="Notes Placeholder 2"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/>${paras}</p:txBody></p:sp></p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:notes>`,
      );
      const np = new Part();
      np.add(REL.notesMaster, "../notesMasters/notesMaster1.xml");
      np.add(REL.slide, `../slides/slide${i + 1}.xml`);
      files.set(`ppt/notesSlides/_rels/notesSlide${i + 1}.xml.rels`, np.xml());
      overrides.push([npath, CT.notesSlide]);
      part.add(REL.notesSlide, `../notesSlides/notesSlide${i + 1}.xml`);
    }
    files.set(`ppt/slides/_rels/slide${i + 1}.xml.rels`, part.xml());
  });
  if (!layouts.length) layoutFor(primary, "obj");

  // 마스터 파트
  for (const l of layouts) masterPart.add(REL.slideLayout, `../slideLayouts/${l.path.split("/").pop()}`);
  masterPart.add(REL.theme, "../theme/theme1.xml");
  const mt = phOf(primary, [0x01]);
  const mb = phOf(primary, [0x02]);
  const masterTree = phSp(2, "Title Placeholder 1", '<p:ph type="title"/>', phBox(mt, [0.07, 0.05, 0.86, 0.19]), ' anchor="ctr"') + phSp(3, "Text Placeholder 2", '<p:ph type="body" idx="1"/>', phBox(mb, [0.07, 0.27, 0.86, 0.63]));
  const layoutIds = layouts.map((l, i) => `<p:sldLayoutId id="${2147483649 + i}" r:id="${masterPart.rels.find((r) => r.target.endsWith("/" + l.path.split("/").pop()))!.id}"/>`).join("");
  const txStyles = `<p:txStyles><p:titleStyle>${lvlStyles(pCtx, 0, 1)}</p:titleStyle><p:bodyStyle>${lvlStyles(pCtx, 1, 5)}</p:bodyStyle><p:otherStyle>${lvlStyles(pCtx, 4, 5)}</p:otherStyle></p:txStyles>`;
  files.set("ppt/slideMasters/slideMaster1.xml", `${XML_HEAD}<p:sldMaster ${NS}><p:cSld>${masterBg}<p:spTree>${GRP_HEAD}${masterTree}</p:spTree></p:cSld><p:clrMap ${CLRMAP}/><p:sldLayoutIdLst>${layoutIds}</p:sldLayoutIdLst>${txStyles}</p:sldMaster>`);
  files.set("ppt/slideMasters/_rels/slideMaster1.xml.rels", masterPart.xml());
  overrides.push(["ppt/slideMasters/slideMaster1.xml", "application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"]);

  // 테마: 기본 테마에 PPT 색 구성표 (배경 · 글 · 그림자 · 제목 · 채우기 · 강조 1~3) 를 옮긴다
  const theme = blankPptx()["ppt/theme/theme1.xml"]
    .replace(/<a:dk1>.*?<\/a:dk1>/, `<a:dk1><a:srgbClr val="${pScheme[1]}"/></a:dk1>`)
    .replace(/<a:lt1>.*?<\/a:lt1>/, `<a:lt1><a:srgbClr val="${pScheme[0]}"/></a:lt1>`)
    .replace(/<a:lt2>.*?<\/a:lt2>/, `<a:lt2><a:srgbClr val="${pScheme[2]}"/></a:lt2>`)
    .replace(/<a:dk2>.*?<\/a:dk2>/, `<a:dk2><a:srgbClr val="${pScheme[3]}"/></a:dk2>`)
    .replace(/<a:accent1>.*?<\/a:accent1>/, `<a:accent1><a:srgbClr val="${pScheme[4]}"/></a:accent1>`)
    .replace(/<a:accent2>.*?<\/a:accent2>/, `<a:accent2><a:srgbClr val="${pScheme[5]}"/></a:accent2>`)
    .replace(/<a:hlink>.*?<\/a:hlink>/, `<a:hlink><a:srgbClr val="${pScheme[6]}"/></a:hlink>`)
    .replace(/<a:folHlink>.*?<\/a:folHlink>/, `<a:folHlink><a:srgbClr val="${pScheme[7]}"/></a:folHlink>`);
  files.set("ppt/theme/theme1.xml", theme);
  overrides.push(["ppt/theme/theme1.xml", "application/vnd.openxmlformats-officedocument.theme+xml"]);
  if (notesMaster) files.set("ppt/theme/theme2.xml", blankPptx()["ppt/theme/theme1.xml"]);

  // 프레젠테이션
  const pres = new Part();
  pres.add(REL.slideMaster, "slideMasters/slideMaster1.xml");
  const sldIds = slidePaths.map((p, i) => `<p:sldId id="${256 + i}" r:id="${pres.add(REL.slide, p.slice(4))}"/>`).join("");
  const notesIds = notesMaster ? `<p:notesMasterIdLst><p:notesMasterId r:id="${pres.add(REL.notesMaster, "notesMasters/notesMaster1.xml")}"/></p:notesMasterIdLst>` : "";
  pres.add(REL.theme, "theme/theme1.xml");
  const sizeType = d.slideW === 5760 && d.slideH === 4320 ? ' type="screen4x3"' : "";
  files.set(
    "ppt/presentation.xml",
    `${XML_HEAD}<p:presentation ${NS} saveSubsetFonts="1"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>${notesIds}${sldIds ? `<p:sldIdLst>${sldIds}</p:sldIdLst>` : ""}<p:sldSz cx="${W}" cy="${H}"${sizeType}/><p:notesSz cx="${NW}" cy="${NH}"/></p:presentation>`,
  );
  files.set("ppt/_rels/presentation.xml.rels", pres.xml());
  files.set("_rels/.rels", `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL.officeDocument}" Target="ppt/presentation.xml"/></Relationships>`);

  const MIME: Record<string, string> = { png: "image/png", jpeg: "image/jpeg", emf: "image/x-emf", wmf: "image/x-wmf", bmp: "image/bmp", tiff: "image/tiff" };
  const ct = `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${[...exts].map((e) => `<Default Extension="${e}" ContentType="${MIME[e]}"/>`).join("")}<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>${overrides.map(([p, t]) => `<Override PartName="/${p}" ContentType="${t}"/>`).join("")}</Types>`;

  const entries: ZipEntry[] = [await makeEntry("[Content_Types].xml", new TextEncoder().encode(ct))];
  for (const [name, v] of files) entries.push(await makeEntry(name, typeof v === "string" ? new TextEncoder().encode(v) : v));
  return writeZip(entries);
}
