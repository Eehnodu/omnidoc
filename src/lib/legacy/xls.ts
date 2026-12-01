/**
 * 옛 Excel 97-2003 (.xls, BIFF8) → .xlsx 바꾸기 ([MS-XLS] 기준).
 *
 * 옮기는 것: 시트 (숨김 · 아주 숨김) · 셀 값 (SST · LABEL · NUMBER · RK · MULRK · BOOLERR · BLANK · MULBLANK · FORMULA 캐시 값 · STRING),
 * 수식 (Rgce → A1 수식 텍스트, 공유 수식 SHRFMLA · 배열 수식 ARRAY), 서식 (FONT · FORMAT · XF · PALETTE → styles.xml),
 * 리치 텍스트, 열 너비 (COLINFO) · 행 높이 (ROW) · 숨김 · 윤곽 수준, 병합 (MERGEDCELLS), 1904 날짜 (DATEMODE),
 * 틀 고정 · 나누기 (PANE · WINDOW2), 확대 (SCL), 정의된 이름 (LBL), 하이퍼링크 (HLINK), 자동 필터 범위, 탭 색 (SHEETEXT),
 * 시트 보호 (PROTECT · PASSWORD), 인쇄 설정 (여백 · 용지 · 머리글 · 바닥글 · 페이지 나누기).
 * 빼는 것: 차트 · 그림 · 도형 (MSODRAWING · OBJ) · 메모 (NOTE) · 조건부 서식 · 데이터 유효성 · VBA · 다른 통합 문서를 가리키는 수식 (캐시 값만).
 * 바꾸지 못하는 수식 토큰이 있으면 그 셀은 캐시 값만 남긴다.
 */
import { Cfb, isCfb } from "../cfb";
import { inflate, makeEntry, readZip, writeZip } from "../../component/viewer/slide/zip";

export const XLS_ENCRYPTED = "암호가 걸린 Excel 97-2003 파일은 열 수 없습니다";
export const XLS_TOO_OLD = "Excel 5.0/95 이하 (BIFF5 이전) 형식은 열 수 없습니다 — Excel 97-2003 (BIFF8) 형식만 지원합니다";

export interface XlsConversion {
  bytes: Uint8Array;
  /** 옮기지 못한 것 (사람이 읽는 말) */
  notes: string[];
  /** 수식 셀 수 · 수식 텍스트로 바꾼 수 */
  formulas: { total: number; converted: number; failed: { sheet: string; cell: string; reason: string }[] };
}

export async function xlsToXlsx(bytes: Uint8Array): Promise<Uint8Array> {
  return (await convertXls(bytes)).bytes;
}

export async function convertXls(bytes: Uint8Array): Promise<XlsConversion> {
  if (!isCfb(bytes)) {
    // BIFF2 ~ BIFF4 는 OLE 그릇 없이 BOF 레코드로 바로 시작한다
    if (bytes.length >= 4 && (bytes[1] === 0x00 || bytes[1] === 0x02 || bytes[1] === 0x04 || bytes[1] === 0x08) && bytes[0] === 0x09) throw new Error(XLS_TOO_OLD);
    throw new Error("Excel 97-2003 (.xls) 파일이 아닙니다");
  }
  const cfb = Cfb.open(bytes);
  if (cfb.has("EncryptedPackage") || cfb.has("EncryptionInfo")) throw new Error(XLS_ENCRYPTED);
  const stream = cfb.stream("Workbook");
  if (!stream) {
    if (cfb.stream("Book")) throw new Error(XLS_TOO_OLD);
    throw new Error("Excel 통합 문서 스트림이 없습니다 (.xls 파일이 아닙니다)");
  }
  const notes: string[] = [];
  if (cfb.entries.some((e) => /^_VBA_PROJECT_CUR(\/|$)/i.test(e.path))) notes.push("VBA 매크로는 옮기지 않았습니다");
  return convertWorkbookStream(stream, notes);
}

// ───────────────────────── 레코드 ─────────────────────────

interface Rec {
  type: number;
  data: Uint8Array;
  /** CONTINUE 가 이어 붙은 자리 (data 안의 위치) */
  breaks: number[];
  /** 스트림 안의 첫 레코드 위치 (BOUNDSHEET8.lbPlyPos 가 가리킨다) */
  offset: number;
}

const CONTINUE = 0x003c;

function readRecords(s: Uint8Array): Rec[] {
  const dv = new DataView(s.buffer, s.byteOffset, s.byteLength);
  const out: Rec[] = [];
  const parts: Uint8Array[][] = [];
  let p = 0;
  while (p + 4 <= s.length) {
    const type = dv.getUint16(p, true);
    const len = dv.getUint16(p + 2, true);
    const body = s.subarray(p + 4, Math.min(p + 4 + len, s.length));
    if (type === CONTINUE && out.length) parts[parts.length - 1].push(body);
    else {
      out.push({ type, data: body, breaks: [], offset: p });
      parts.push([body]);
    }
    p += 4 + len;
  }
  for (let i = 0; i < out.length; i++) {
    const ps = parts[i];
    if (ps.length === 1) continue;
    const total = ps.reduce((n, b) => n + b.length, 0);
    const data = new Uint8Array(total);
    let o = 0;
    for (const b of ps) {
      if (o) out[i].breaks.push(o);
      data.set(b, o);
      o += b.length;
    }
    out[i].data = data;
  }
  return out;
}

const UTF16 = new TextDecoder("utf-16le");

function latin1(b: Uint8Array): string {
  let s = "";
  for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192));
  return s;
}

/** 바이트 읽개 — 문자열 글자가 CONTINUE 경계를 넘으면 새 레코드 첫 바이트 (fHighByte) 를 읽는다 */
class Reader {
  pos = 0;
  private bi = 0;
  private readonly v: DataView;
  constructor(
    readonly d: Uint8Array,
    private readonly breaks: number[] = [],
  ) {
    this.v = new DataView(d.buffer, d.byteOffset, d.byteLength);
  }
  get left(): number {
    return this.d.length - this.pos;
  }
  u8(): number {
    return this.v.getUint8(this.pos++);
  }
  u16(): number {
    const x = this.v.getUint16(this.pos, true);
    this.pos += 2;
    return x;
  }
  i16(): number {
    const x = this.v.getInt16(this.pos, true);
    this.pos += 2;
    return x;
  }
  u32(): number {
    const x = this.v.getUint32(this.pos, true);
    this.pos += 4;
    return x;
  }
  i32(): number {
    const x = this.v.getInt32(this.pos, true);
    this.pos += 4;
    return x;
  }
  f64(): number {
    const x = this.v.getFloat64(this.pos, true);
    this.pos += 8;
    return x;
  }
  skip(n: number): void {
    this.pos += n;
  }
  bytes(n: number): Uint8Array {
    const b = this.d.subarray(this.pos, Math.min(this.pos + n, this.d.length));
    this.pos += n;
    return b;
  }
  chars(cch: number, high: boolean): string {
    let s = "";
    let left = cch;
    while (left > 0 && this.pos < this.d.length) {
      while (this.bi < this.breaks.length && this.breaks[this.bi] < this.pos) this.bi++;
      if (this.bi < this.breaks.length && this.breaks[this.bi] === this.pos) {
        high = (this.d[this.pos++] & 1) === 1;
        this.bi++;
        continue;
      }
      const limit = this.bi < this.breaks.length ? this.breaks[this.bi] : this.d.length;
      const n = Math.min(high ? (limit - this.pos) >> 1 : limit - this.pos, left);
      if (n <= 0) {
        this.pos = limit;
        continue;
      }
      const len = high ? n * 2 : n;
      const chunk = this.d.subarray(this.pos, this.pos + len);
      s += high ? UTF16.decode(chunk) : latin1(chunk);
      this.pos += len;
      left -= n;
    }
    return s;
  }
  /** XLUnicodeString: cch(2) · 플래그(1) · 글자 */
  xlString(): string {
    const cch = this.u16();
    return this.chars(cch, (this.u8() & 1) === 1);
  }
  /** ShortXLUnicodeString: cch(1) · 플래그(1) · 글자 */
  shortString(): string {
    const cch = this.u8();
    return this.chars(cch, (this.u8() & 1) === 1);
  }
  /** HyperlinkString: 글자 수(4, 끝 0 포함) · UTF-16 */
  hlString(): string {
    const n = this.u32();
    const s = UTF16.decode(this.bytes(n * 2));
    const z = s.indexOf("\0");
    return z >= 0 ? s.slice(0, z) : s;
  }
}

// ───────────────────────── 통합 문서 전역 ─────────────────────────

interface Font {
  height: number;
  italic: boolean;
  strike: boolean;
  outline: boolean;
  shadow: boolean;
  color: number;
  weight: number;
  script: number;
  underline: number;
  family: number;
  charset: number;
  name: string;
}

interface Xf {
  font: number;
  fmt: number;
  locked: boolean;
  hidden: boolean;
  alc: number;
  wrap: boolean;
  alcV: number;
  rot: number;
  indent: number;
  shrink: boolean;
  readOrder: number;
  border: { l: number; r: number; t: number; b: number; d: number; lc: number; rc: number; tc: number; bc: number; dc: number; diag: number };
  fill: { pattern: number; fg: number; bg: number };
}

/** XFEXT 의 FullColorExt: 종류 (0 자동 · 1 색 번호 · 2 RGB · 3 테마) · 밝기 (-1~1) · 값 */
interface ExtColor {
  type: number;
  tint: number;
  value: number;
}

interface XfExt {
  fg?: ExtColor;
  bg?: ExtColor;
  top?: ExtColor;
  bottom?: ExtColor;
  left?: ExtColor;
  right?: ExtColor;
  diag?: ExtColor;
  font?: ExtColor;
  indent?: number;
}

const EXT_SLOTS: Record<number, keyof XfExt> = { 4: "fg", 5: "bg", 7: "top", 8: "bottom", 9: "left", 10: "right", 11: "diag", 13: "font" };

interface SstItem {
  text: string;
  runs?: { ich: number; font: number }[];
}

export interface Lbl {
  name: string;
  /** 0 이면 통합 문서 범위, 아니면 BOUNDSHEET 순서 1부터 */
  itab: number;
  hidden: boolean;
  builtin: boolean;
  macro: boolean;
  rgce: Uint8Array;
  extra: Uint8Array;
}

export interface SupBook {
  kind: "self" | "addin" | "external";
  names: string[];
}

export interface BoundSheet {
  name: string;
  state: number;
  dt: number;
  offset: number;
}

export interface Book {
  sheets: BoundSheet[];
  supbooks: SupBook[];
  xti: { sup: number; first: number; last: number }[];
  names: Lbl[];
}

const BUILTIN_NAMES = ["Consolidate_Area", "Auto_Open", "Auto_Close", "Extract", "Database", "Criteria", "Print_Area", "Print_Titles", "Recorder", "Data_Form", "Auto_Activate", "Auto_Deactivate", "Sheet_Title", "_FilterDatabase"];
const XLNM = new Set(["Consolidate_Area", "Extract", "Database", "Criteria", "Print_Area", "Print_Titles", "Sheet_Title", "_FilterDatabase"]);

function lblDisplayName(l: Lbl): string {
  return l.builtin && XLNM.has(l.name) ? `_xlnm.${l.name}` : l.name;
}

function parseFont(r: Reader): Font {
  const height = r.u16();
  const grbit = r.u16();
  const color = r.u16();
  const weight = r.u16();
  const script = r.u16();
  const underline = r.u8();
  const family = r.u8();
  const charset = r.u8();
  r.skip(1);
  const name = r.shortString();
  return { height, italic: !!(grbit & 2), strike: !!(grbit & 8), outline: !!(grbit & 16), shadow: !!(grbit & 32), color, weight, script, underline, family, charset, name };
}

function parseXf(r: Reader): Xf {
  const font = r.u16();
  const fmt = r.u16();
  const a = r.u16();
  const b = r.u8();
  const rot = r.u8();
  const c = r.u8();
  r.skip(1);
  const bd = r.u32();
  const bd2 = r.u32();
  const fill = r.u16();
  return {
    font,
    fmt,
    locked: !!(a & 1),
    hidden: !!(a & 2),
    alc: b & 7,
    wrap: !!(b & 8),
    alcV: (b >> 4) & 7,
    rot,
    indent: c & 15,
    shrink: !!(c & 16),
    readOrder: (c >> 6) & 3,
    border: {
      l: bd & 15,
      r: (bd >>> 4) & 15,
      t: (bd >>> 8) & 15,
      b: (bd >>> 12) & 15,
      lc: (bd >>> 16) & 0x7f,
      rc: (bd >>> 23) & 0x7f,
      diag: (bd >>> 30) & 3,
      tc: bd2 & 0x7f,
      bc: (bd2 >>> 7) & 0x7f,
      dc: (bd2 >>> 14) & 0x7f,
      d: (bd2 >>> 21) & 15,
    },
    fill: { pattern: (bd2 >>> 26) & 0x3f, fg: fill & 0x7f, bg: (fill >>> 7) & 0x7f },
  };
}

function parseSst(rec: Rec): SstItem[] {
  const r = new Reader(rec.data, rec.breaks);
  const out: SstItem[] = [];
  r.skip(4);
  const n = r.i32();
  try {
    for (let i = 0; i < n && r.left > 0; i++) {
      const cch = r.u16();
      const f = r.u8();
      const runs = f & 8 ? r.u16() : 0;
      const ext = f & 4 ? r.u32() : 0;
      const text = r.chars(cch, (f & 1) === 1);
      const item: SstItem = { text };
      if (runs) {
        item.runs = [];
        for (let k = 0; k < runs; k++) item.runs.push({ ich: r.u16(), font: r.u16() });
      }
      r.skip(ext);
      out.push(item);
    }
  } catch {
    // 잘린 SST — 읽은 만큼 쓴다
  }
  return out;
}

// ───────────────────────── 수식 (Rgce → A1 텍스트) ─────────────────────────

class Unsupported extends Error {}

/** BIFF8 함수 번호표 (Ftab): [번호, 이름, 고정 인수 개수 (-1 = FuncVar 로만 쓰임)]. 매크로 전용 함수는 넣지 않는다 (→ 값만) */
const FTAB_LIST: [number, string, number][] = [
  [0, "COUNT", -1], [1, "IF", -1], [2, "ISNA", 1], [3, "ISERROR", 1], [4, "SUM", -1], [5, "AVERAGE", -1], [6, "MIN", -1], [7, "MAX", -1],
  [8, "ROW", -1], [9, "COLUMN", -1], [10, "NA", 0], [11, "NPV", -1], [12, "STDEV", -1], [13, "DOLLAR", -1], [14, "FIXED", -1], [15, "SIN", 1],
  [16, "COS", 1], [17, "TAN", 1], [18, "ATAN", 1], [19, "PI", 0], [20, "SQRT", 1], [21, "EXP", 1], [22, "LN", 1], [23, "LOG10", 1],
  [24, "ABS", 1], [25, "INT", 1], [26, "SIGN", 1], [27, "ROUND", 2], [28, "LOOKUP", -1], [29, "INDEX", -1], [30, "REPT", 2], [31, "MID", 3],
  [32, "LEN", 1], [33, "VALUE", 1], [34, "TRUE", 0], [35, "FALSE", 0], [36, "AND", -1], [37, "OR", -1], [38, "NOT", 1], [39, "MOD", 2],
  [40, "DCOUNT", 3], [41, "DSUM", 3], [42, "DAVERAGE", 3], [43, "DMIN", 3], [44, "DMAX", 3], [45, "DSTDEV", 3], [46, "VAR", -1], [47, "DVAR", 3],
  [48, "TEXT", 2], [49, "LINEST", -1], [50, "TREND", -1], [51, "LOGEST", -1], [52, "GROWTH", -1], [56, "PV", -1], [57, "FV", -1], [58, "NPER", -1],
  [59, "PMT", -1], [60, "RATE", -1], [61, "MIRR", 3], [62, "IRR", -1], [63, "RAND", 0], [64, "MATCH", -1], [65, "DATE", 3], [66, "TIME", 3],
  [67, "DAY", 1], [68, "MONTH", 1], [69, "YEAR", 1], [70, "WEEKDAY", -1], [71, "HOUR", 1], [72, "MINUTE", 1], [73, "SECOND", 1], [74, "NOW", 0],
  [75, "AREAS", 1], [76, "ROWS", 1], [77, "COLUMNS", 1], [78, "OFFSET", -1], [82, "SEARCH", -1], [83, "TRANSPOSE", 1], [86, "TYPE", 1], [97, "ATAN2", 2],
  [98, "ASIN", 1], [99, "ACOS", 1], [100, "CHOOSE", -1], [101, "HLOOKUP", -1], [102, "VLOOKUP", -1], [105, "ISREF", 1], [109, "LOG", -1], [111, "CHAR", 1],
  [112, "LOWER", 1], [113, "UPPER", 1], [114, "PROPER", 1], [115, "LEFT", -1], [116, "RIGHT", -1], [117, "EXACT", 2], [118, "TRIM", 1], [119, "REPLACE", 4],
  [120, "SUBSTITUTE", -1], [121, "CODE", 1], [124, "FIND", -1], [125, "CELL", -1], [126, "ISERR", 1], [127, "ISTEXT", 1], [128, "ISNUMBER", 1], [129, "ISBLANK", 1],
  [130, "T", 1], [131, "N", 1], [140, "DATEVALUE", 1], [141, "TIMEVALUE", 1], [142, "SLN", 3], [143, "SYD", 4], [144, "DDB", -1], [148, "INDIRECT", -1],
  [150, "CALL", -1], [162, "CLEAN", 1], [163, "MDETERM", 1], [164, "MINVERSE", 1], [165, "MMULT", 2], [167, "IPMT", -1], [168, "PPMT", -1], [169, "COUNTA", -1],
  [183, "PRODUCT", -1], [184, "FACT", 1], [189, "DPRODUCT", 3], [190, "ISNONTEXT", 1], [193, "STDEVP", -1], [194, "VARP", -1], [195, "DSTDEVP", 3], [196, "DVARP", 3],
  [197, "TRUNC", -1], [198, "ISLOGICAL", 1], [199, "DCOUNTA", 3], [204, "USDOLLAR", -1], [205, "FINDB", -1], [206, "SEARCHB", -1], [207, "REPLACEB", 4], [208, "LEFTB", -1],
  [209, "RIGHTB", -1], [210, "MIDB", 3], [211, "LENB", 1], [212, "ROUNDUP", 2], [213, "ROUNDDOWN", 2], [214, "ASC", 1], [215, "DBCS", 1], [216, "RANK", -1],
  [219, "ADDRESS", -1], [220, "DAYS360", -1], [221, "TODAY", 0], [222, "VDB", -1], [227, "MEDIAN", -1], [228, "SUMPRODUCT", -1], [229, "SINH", 1], [230, "COSH", 1],
  [231, "TANH", 1], [232, "ASINH", 1], [233, "ACOSH", 1], [234, "ATANH", 1], [235, "DGET", 3], [244, "INFO", 1], [247, "DB", -1], [252, "FREQUENCY", 2],
  [261, "ERROR.TYPE", 1], [267, "REGISTER.ID", -1], [269, "AVEDEV", -1], [270, "BETADIST", -1], [271, "GAMMALN", 1], [272, "BETAINV", -1], [273, "BINOMDIST", 4], [274, "CHIDIST", 2],
  [275, "CHIINV", 2], [276, "COMBIN", 2], [277, "CONFIDENCE", 3], [278, "CRITBINOM", 3], [279, "EVEN", 1], [280, "EXPONDIST", 3], [281, "FDIST", 3], [282, "FINV", 3],
  [283, "FISHER", 1], [284, "FISHERINV", 1], [285, "FLOOR", 2], [286, "GAMMADIST", 4], [287, "GAMMAINV", 3], [288, "CEILING", 2], [289, "HYPGEOMDIST", 4], [290, "LOGNORMDIST", 3],
  [291, "LOGINV", 3], [292, "NEGBINOMDIST", 3], [293, "NORMDIST", 4], [294, "NORMSDIST", 1], [295, "NORMINV", 3], [296, "NORMSINV", 1], [297, "STANDARDIZE", 3], [298, "ODD", 1],
  [299, "PERMUT", 2], [300, "POISSON", 3], [301, "TDIST", 3], [302, "WEIBULL", 4], [303, "SUMXMY2", 2], [304, "SUMX2MY2", 2], [305, "SUMX2PY2", 2], [306, "CHITEST", 2],
  [307, "CORREL", 2], [308, "COVAR", 2], [309, "FORECAST", 3], [310, "FTEST", 2], [311, "INTERCEPT", 2], [312, "PEARSON", 2], [313, "RSQ", 2], [314, "STEYX", 2],
  [315, "SLOPE", 2], [316, "TTEST", 4], [317, "PROB", -1], [318, "DEVSQ", -1], [319, "GEOMEAN", -1], [320, "HARMEAN", -1], [321, "SUMSQ", -1], [322, "KURT", -1],
  [323, "SKEW", -1], [324, "ZTEST", -1], [325, "LARGE", 2], [326, "SMALL", 2], [327, "QUARTILE", 2], [328, "PERCENTILE", 2], [329, "PERCENTRANK", -1], [330, "MODE", -1],
  [331, "TRIMMEAN", 2], [332, "TINV", 2], [336, "CONCATENATE", -1], [337, "POWER", 2], [342, "RADIANS", 1], [343, "DEGREES", 1], [344, "SUBTOTAL", -1], [345, "SUMIF", -1],
  [346, "COUNTIF", 2], [347, "COUNTBLANK", 1], [350, "ISPMT", 4], [351, "DATEDIF", 3], [352, "DATESTRING", 1], [353, "NUMBERSTRING", 2], [354, "ROMAN", -1], [358, "GETPIVOTDATA", -1],
  [359, "HYPERLINK", -1], [360, "PHONETIC", 1], [361, "AVERAGEA", -1], [362, "MAXA", -1], [363, "MINA", -1], [364, "STDEVPA", -1], [365, "VARPA", -1], [366, "STDEVA", -1],
  [367, "VARA", -1], [368, "BAHTTEXT", 1], [369, "THAIDAYOFWEEK", 1], [370, "THAIDIGIT", 1], [371, "THAIMONTHOFYEAR", 1], [372, "THAINUMSOUND", 1], [373, "THAINUMSTRING", 1], [374, "THAISTRINGLENGTH", 1],
  [375, "ISTHAIDIGIT", 1], [376, "ROUNDBAHTDOWN", 1], [377, "ROUNDBAHTUP", 1], [378, "THAIYEAR", 1], [379, "RTD", -1],
];
export const FTAB = new Map<number, { name: string; argc: number }>(FTAB_LIST.map(([i, name, argc]) => [i, { name, argc }]));

/** Excel 2007 에서 새로 생겼지만 .xlsx 에는 _xlfn. 없이 적는 함수 */
const XLFN_NATIVE = new Set(["IFERROR", "SUMIFS", "COUNTIFS", "AVERAGEIF", "AVERAGEIFS", "CUBEKPIMEMBER", "CUBEMEMBER", "CUBEMEMBERPROPERTY", "CUBERANKEDMEMBER", "CUBESET", "CUBESETCOUNT", "CUBEVALUE"]);

const ERRORS: Record<number, string> = { 0x00: "#NULL!", 0x07: "#DIV/0!", 0x0f: "#VALUE!", 0x17: "#REF!", 0x1d: "#NAME?", 0x24: "#NUM!", 0x2a: "#N/A", 0x2b: "#GETTING_DATA" };

export function colName(c: number): string {
  let s = "";
  for (let n = c + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

export function cellName(r: number, c: number): string {
  return colName(c) + (r + 1);
}

function quoteSheet(n: string): string {
  const plain = /^[A-Za-z_\u00a1-\uffff][\w.\u00a1-\uffff]*$/.test(n) && !/^[A-Za-z]{1,3}\d+$/.test(n) && !/^(r|c)(\d*)$|^r\d*c\d*$/i.test(n) && !/^(true|false)$/i.test(n);
  return plain ? n : `'${n.replace(/'/g, "''")}'`;
}

function numText(n: number): string {
  const s = String(n);
  return s.includes("e") ? s.toUpperCase() : s;
}

export interface FormulaCtx {
  book: Book;
  /** 수식이 놓인 셀 (RefN · AreaN 의 기준) */
  row: number;
  col: number;
  /** 공유 수식 · 이름: Ref3d · Area3d 도 상대 위치를 쓴다 */
  rel: boolean;
}

function refText(row: number, col: number, rowRel: boolean, colRel: boolean): string {
  return `${colRel ? "" : "$"}${colName(col)}${rowRel ? "" : "$"}${row + 1}`;
}

function areaText(r1: number, r2: number, c1: number, c2: number, f1: number, f2: number): string {
  const rr1 = !!(f1 & 0x8000), cr1 = !!(f1 & 0x4000), rr2 = !!(f2 & 0x8000), cr2 = !!(f2 & 0x4000);
  if (r1 === 0 && r2 === 0xffff) return `${cr1 ? "" : "$"}${colName(c1)}:${cr2 ? "" : "$"}${colName(c2)}`;
  if (c1 === 0 && c2 === 0xff) return `${rr1 ? "" : "$"}${r1 + 1}:${rr2 ? "" : "$"}${r2 + 1}`;
  return `${refText(r1, c1, rr1, cr1)}:${refText(r2, c2, rr2, cr2)}`;
}

function sheetPrefix(ctx: FormulaCtx, ixti: number): string | null {
  const x = ctx.book.xti[ixti];
  if (!x) throw new Unsupported(`EXTERNSHEET ${ixti} 없음`);
  const sup = ctx.book.supbooks[x.sup];
  if (!sup || sup.kind !== "self") throw new Unsupported("다른 통합 문서 참조");
  if (x.first < 0 || x.last < 0) return null;
  const a = ctx.book.sheets[x.first]?.name;
  const b = ctx.book.sheets[x.last]?.name;
  if (a === undefined || b === undefined) return null;
  if (x.first === x.last) return `${quoteSheet(a)}!`;
  const qa = quoteSheet(a), qb = quoteSheet(b);
  if (qa === a && qb === b) return `${a}:${b}!`;
  return `'${a.replace(/'/g, "''")}:${b.replace(/'/g, "''")}'!`;
}

/** 위치 필드 (row 16비트, col 14비트 + 상대 플래그 2비트). rel 이면 상대 성분은 기준 셀에서의 차이 */
function loc(row: number, colField: number, ctx: FormulaCtx, rel: boolean): [number, number] {
  const rowRel = !!(colField & 0x8000), colRel = !!(colField & 0x4000);
  const c = colField & 0x3fff;
  return [rel && rowRel ? (ctx.row + row) & 0xffff : row, rel && colRel ? (ctx.col + c) & 0xff : c & 0xff];
}

export function decodeFormula(rgce: Uint8Array, extra: Uint8Array, ctx: FormulaCtx): string {
  const r = new Reader(rgce);
  const x = new Reader(extra);
  const st: string[] = [];
  let space = "";
  let parenSpace = "";
  const pop = (): string => {
    const v = st.pop();
    if (v === undefined) throw new Unsupported("수식 스택이 비었습니다");
    return v;
  };
  const push = (s: string) => {
    st.push(space + s);
    space = "";
  };
  const popN = (n: number): string[] => {
    if (st.length < n) throw new Unsupported("인수가 모자랍니다");
    return st.splice(st.length - n, n);
  };
  const call = (name: string, args: string[]) => {
    const close = parenSpace;
    parenSpace = "";
    push(`${name}(${args.join(",")}${close})`);
  };
  const BIN: Record<number, string> = { 0x03: "+", 0x04: "-", 0x05: "*", 0x06: "/", 0x07: "^", 0x08: "&", 0x09: "<", 0x0a: "<=", 0x0b: "=", 0x0c: ">=", 0x0d: ">", 0x0e: "<>", 0x0f: " ", 0x10: ",", 0x11: ":" };
  while (r.pos < rgce.length) {
    const t = r.u8();
    const base = t < 0x20 ? t : 0x20 | (t & 0x1f);
    if (BIN[base] !== undefined) {
      const b = pop();
      const a = pop();
      const sp = space;
      space = "";
      st.push(a + sp + BIN[base] + b);
      continue;
    }
    switch (base) {
      case 0x01:
        throw new Unsupported("PtgExp");
      case 0x02:
        throw new Unsupported("데이터 표 (PtgTbl)");
      case 0x12:
      case 0x13: {
        const a = pop();
        const sp = space;
        space = "";
        st.push(sp + (base === 0x12 ? "+" : "-") + a);
        break;
      }
      case 0x14: {
        const a = pop();
        st.push(a + space + "%");
        space = "";
        break;
      }
      case 0x15: {
        const a = pop();
        const close = parenSpace;
        parenSpace = "";
        push(`(${a}${close})`);
        break;
      }
      case 0x16:
        push("");
        break;
      case 0x17: {
        const s = r.shortString();
        push(`"${s.replace(/"/g, '""')}"`);
        break;
      }
      case 0x19: {
        const g = r.u8();
        if (g & 0x04) {
          const n = r.u16();
          r.skip(2 * (n + 1));
        } else if (g & 0x40) {
          const kind = r.u8();
          const n = r.u8();
          const ch = kind & 1 ? "\n" : " ";
          if (kind <= 1) space += ch.repeat(n);
          else if (kind === 2 || kind === 3) space += ch.repeat(n);
          else if (kind === 4 || kind === 5) parenSpace += ch.repeat(n);
        } else {
          r.skip(2);
          if (g & 0x10) {
            const a = pop();
            call("SUM", [a]);
          }
        }
        break;
      }
      case 0x18:
      case 0x1a:
      case 0x1b:
        throw new Unsupported(`토큰 0x${t.toString(16)}`);
      case 0x1c: {
        const e = r.u8();
        push(ERRORS[e] ?? "#N/A");
        break;
      }
      case 0x1d:
        push(r.u8() ? "TRUE" : "FALSE");
        break;
      case 0x1e:
        push(String(r.u16()));
        break;
      case 0x1f:
        push(numText(r.f64()));
        break;
      case 0x20: {
        r.skip(7);
        const cols = x.u8() + 1;
        const rows = x.u16() + 1;
        const lines: string[] = [];
        for (let i = 0; i < rows; i++) {
          const vals: string[] = [];
          for (let j = 0; j < cols; j++) {
            const k = x.u8();
            if (k === 0x01) vals.push(numText(x.f64()));
            else if (k === 0x02) vals.push(`"${x.xlString().replace(/"/g, '""')}"`);
            else if (k === 0x04) {
              vals.push(x.u8() ? "TRUE" : "FALSE");
              x.skip(7);
            } else if (k === 0x10) {
              vals.push(ERRORS[x.u8()] ?? "#N/A");
              x.skip(7);
            } else {
              x.skip(8);
              vals.push("");
            }
          }
          lines.push(vals.join(","));
        }
        push(`{${lines.join(";")}}`);
        break;
      }
      case 0x21: {
        const f = FTAB.get(r.u16());
        if (!f || f.argc < 0) throw new Unsupported("알 수 없는 함수");
        call(f.name, popN(f.argc));
        break;
      }
      case 0x22: {
        const n = r.u8() & 0x7f;
        const tab = r.u16() & 0x7fff;
        const args = popN(n);
        if (tab === 255) {
          const name = args.shift() ?? "";
          if (!name) throw new Unsupported("사용자 함수 이름 없음");
          const bare = name.trim();
          call(bare.startsWith("_xlfn.") && XLFN_NATIVE.has(bare.slice(6).toUpperCase()) ? bare.slice(6) : bare, args);
        } else {
          const f = FTAB.get(tab);
          if (!f) throw new Unsupported(`알 수 없는 함수 ${tab}`);
          call(f.name, args);
        }
        break;
      }
      case 0x23: {
        const i = r.u32();
        const l = ctx.book.names[i - 1];
        if (!l) throw new Unsupported("이름 없음");
        push(lblDisplayName(l));
        break;
      }
      case 0x24: {
        const row = r.u16();
        const cf = r.u16();
        const [rr, cc] = loc(row, cf, ctx, false);
        push(refText(rr, cc, !!(cf & 0x8000), !!(cf & 0x4000)));
        break;
      }
      case 0x25: {
        const r1 = r.u16(), r2 = r.u16(), c1 = r.u16(), c2 = r.u16();
        push(areaText(r1, r2, c1 & 0xff, c2 & 0xff, c1, c2));
        break;
      }
      case 0x26: {
        r.skip(6);
        const n = x.u16();
        x.skip(8 * n);
        break;
      }
      case 0x27:
      case 0x28:
        r.skip(6);
        break;
      case 0x29:
      case 0x2e:
      case 0x2f:
        r.skip(2);
        break;
      case 0x2a:
        r.skip(4);
        push("#REF!");
        break;
      case 0x2b:
        r.skip(8);
        push("#REF!");
        break;
      case 0x2c: {
        const row = r.u16();
        const cf = r.u16();
        const [rr, cc] = loc(row, cf, ctx, true);
        push(refText(rr, cc, !!(cf & 0x8000), !!(cf & 0x4000)));
        break;
      }
      case 0x2d: {
        const r1 = r.u16(), r2 = r.u16(), c1 = r.u16(), c2 = r.u16();
        const [a1, b1] = loc(r1, c1, ctx, true);
        const [a2, b2] = loc(r2, c2, ctx, true);
        push(areaText(a1, a2, b1, b2, c1, c2));
        break;
      }
      case 0x39: {
        const ixti = r.u16();
        const i = r.u16();
        r.skip(2);
        const xt = ctx.book.xti[ixti];
        const sup = xt && ctx.book.supbooks[xt.sup];
        if (!sup) throw new Unsupported("이름 참조 없음");
        if (sup.kind === "self") {
          const l = ctx.book.names[i - 1];
          if (!l) throw new Unsupported("이름 없음");
          const sheet = l.itab > 0 ? ctx.book.sheets[l.itab - 1]?.name : undefined;
          push(sheet !== undefined ? `${quoteSheet(sheet)}!${lblDisplayName(l)}` : lblDisplayName(l));
        } else if (sup.kind === "addin") {
          const n = sup.names[i - 1];
          if (!n) throw new Unsupported("추가 기능 이름 없음");
          push(n);
        } else throw new Unsupported("다른 통합 문서의 이름");
        break;
      }
      case 0x3a: {
        const ixti = r.u16();
        const row = r.u16();
        const cf = r.u16();
        const pre = sheetPrefix(ctx, ixti);
        const [rr, cc] = loc(row, cf, ctx, ctx.rel);
        push(pre === null ? "#REF!" : pre + refText(rr, cc, !!(cf & 0x8000), !!(cf & 0x4000)));
        break;
      }
      case 0x3b: {
        const ixti = r.u16();
        const r1 = r.u16(), r2 = r.u16(), c1 = r.u16(), c2 = r.u16();
        const pre = sheetPrefix(ctx, ixti);
        const [a1, b1] = loc(r1, c1, ctx, ctx.rel);
        const [a2, b2] = loc(r2, c2, ctx, ctx.rel);
        push(pre === null ? "#REF!" : pre + areaText(a1, a2, b1, b2, c1, c2));
        break;
      }
      case 0x3c: {
        const ixti = r.u16();
        r.skip(4);
        const pre = sheetPrefix(ctx, ixti);
        push((pre ?? "") + "#REF!");
        break;
      }
      case 0x3d: {
        const ixti = r.u16();
        r.skip(8);
        const pre = sheetPrefix(ctx, ixti);
        push((pre ?? "") + "#REF!");
        break;
      }
      default:
        throw new Unsupported(`토큰 0x${t.toString(16)}`);
    }
  }
  if (st.length !== 1) throw new Unsupported(`수식 스택 ${st.length}`);
  return st[0];
}

// ───────────────────────── 시트 ─────────────────────────

type CellKind = "n" | "s" | "b" | "e" | "str" | "blank";

interface Cell {
  xf: number;
  kind: CellKind;
  num?: number;
  /** 공유 문자열 번호 (kind "s") */
  sst?: number;
  text?: string;
  bool?: boolean;
  formula?: string;
  arrayRef?: string;
}

interface PendingFormula {
  row: number;
  col: number;
  rgce: Uint8Array;
  extra: Uint8Array;
}

interface ColInfo {
  first: number;
  last: number;
  width: number;
  xf: number;
  hidden: boolean;
  level: number;
  collapsed: boolean;
}

interface RowInfo {
  height: number;
  custom: boolean;
  hidden: boolean;
  xf: number | null;
  level: number;
  collapsed: boolean;
}

interface Hyperlink {
  ref: string;
  url?: string;
  location?: string;
  display?: string;
  tooltip?: string;
}

interface Sheet {
  name: string;
  state: number;
  /** BOUNDSHEET 번호 */
  index: number;
  cells: Map<number, Map<number, Cell>>;
  cols: ColInfo[];
  rows: Map<number, RowInfo>;
  merges: string[];
  links: Hyperlink[];
  defColWidth?: number;
  stdWidth?: number;
  defRowHeight: number;
  window: { grid: boolean; headers: boolean; zeros: boolean; formulas: boolean; rtl: boolean; frozen: boolean; top: number; left: number };
  pane?: { x: number; y: number; top: number; left: number };
  zoom?: number;
  tabColor?: number;
  protect: boolean;
  password: number;
  autoFilter: boolean;
  fitToPage: boolean;
  summaryBelow: boolean;
  summaryRight: boolean;
  page: {
    margins: [number, number, number, number, number, number];
    hasMargins: boolean;
    setup?: { paper: number; scale: number; start: number; fitW: number; fitH: number; portrait: boolean; valid: boolean; usePage: boolean; draft: boolean; bw: boolean };
    header?: string;
    footer?: string;
    hcenter: boolean;
    vcenter: boolean;
    grid: boolean;
    headings: boolean;
    rowBreaks: number[];
    colBreaks: number[];
  };
}

function rkValue(rk: number): number {
  let v: number;
  if (rk & 2) v = (rk | 0) >> 2;
  else {
    const b = new DataView(new ArrayBuffer(8));
    b.setUint32(4, rk & 0xfffffffc, true);
    v = b.getFloat64(0, true);
  }
  return rk & 1 ? v / 100 : v;
}

function parseHlink(rec: Rec): Hyperlink | null {
  const r = new Reader(rec.data);
  try {
    const r1 = r.u16(), r2 = r.u16(), c1 = r.u16(), c2 = r.u16();
    r.skip(16);
    r.skip(4);
    const flags = r.u32();
    const link: Hyperlink = { ref: r1 === r2 && c1 === c2 ? cellName(r1, c1) : `${cellName(r1, c1)}:${cellName(r2, c2)}` };
    if (flags & 0x10) link.display = r.hlString();
    if (flags & 0x80) r.hlString();
    if (flags & 0x01) {
      if (flags & 0x100) link.url = r.hlString();
      else {
        const clsid = Array.from(r.bytes(16), (b) => b.toString(16).padStart(2, "0")).join("");
        if (clsid === "e0c9ea79f9bace118c8200aa004ba90b") {
          const n = r.u32();
          const s = UTF16.decode(r.bytes(n));
          const z = s.indexOf("\0");
          link.url = z >= 0 ? s.slice(0, z) : s;
        } else if (clsid === "0303000000000000c000000000000046") {
          const up = r.u16();
          const an = r.u32();
          const ansi = latin1(r.bytes(an)).replace(/\0.*$/, "");
          r.skip(2 + 2 + 20);
          const cb = r.u32();
          let path = ansi;
          if (cb > 0) {
            const nb = r.u32();
            r.skip(2);
            path = UTF16.decode(r.bytes(nb));
          }
          link.url = "../".repeat(up) + path;
        } else return null;
      }
    }
    if (flags & 0x08) link.location = r.hlString();
    if (!link.url && !link.location) return null;
    return link;
  } catch {
    return null;
  }
}

// ───────────────────────── 쓰기 도우미 ─────────────────────────

/**
 * XML 글 · 속성. 이 결과는 앱의 Rust XLSX 리더가 읽는데, 그 리더는 `_xHHHH_` 꼴을 풀지 않는다 —
 * 그래서 CR 은 줄 바꿈 (LF) 으로 바꾸고 XML 에 못 쓰는 제어 문자는 빼며, `_xHHHH_` 로 바꾸지 않는다
 * (바꾸면 앱에서 `_x000D_` 가 그대로 보였다 — 검토 지적).
 */
function esc(s: string): string {
  return s
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "")
    .replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, "\ufffd")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** 속성 값 (_xHHHH_ 꼴은 쓰지 않고 제어 문자는 뺀다) */
function attr(s: string): string {
  return s
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "")
    .replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, "\ufffd")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/\r/g, "&#13;")
    .replace(/\n/g, "&#10;")
    .replace(/\t/g, "&#9;");
}

function tElem(s: string): string {
  const keep = /^\s|\s$|\n/.test(s) ? ' xml:space="preserve"' : "";
  return `<t${keep}>${esc(s)}</t>`;
}

const BASE8 = ["000000", "FFFFFF", "FF0000", "00FF00", "0000FF", "FFFF00", "FF00FF", "00FFFF"];
const DEFAULT_PALETTE = [
  "000000", "FFFFFF", "FF0000", "00FF00", "0000FF", "FFFF00", "FF00FF", "00FFFF", "800000", "008000", "000080", "808000", "800080", "008080", "C0C0C0", "808080",
  "9999FF", "993366", "FFFFCC", "CCFFFF", "660066", "FF8080", "0066CC", "CCCCFF", "000080", "FF00FF", "FFFF00", "00FFFF", "800080", "800000", "008080", "0000FF",
  "00CCFF", "CCFFFF", "CCFFCC", "FFFF99", "99CCFF", "FF99CC", "CC99FF", "FFCC99", "3366FF", "33CCCC", "99CC00", "FFCC00", "FF9900", "FF6600", "666699", "969696",
  "003366", "339966", "003300", "333300", "993300", "993366", "333399", "333333",
];

const BORDER_STYLES = ["", "thin", "medium", "dashed", "dotted", "thick", "double", "hair", "mediumDashed", "dashDot", "mediumDashDot", "dashDotDot", "mediumDashDotDot", "slantDashDot"];
const PATTERNS = ["none", "solid", "mediumGray", "darkGray", "lightGray", "darkHorizontal", "darkVertical", "darkDown", "darkUp", "darkGrid", "darkTrellis", "lightHorizontal", "lightVertical", "lightDown", "lightUp", "lightGrid", "lightTrellis", "gray125", "gray0625"];
const H_ALIGN = ["general", "left", "center", "right", "fill", "justify", "centerContinuous", "distributed"];
const V_ALIGN = ["top", "center", "bottom", "justify", "distributed"];
/** 언어마다 달라지는 내장 서식 번호 외에, 어디서나 같은 내장 서식 (numFmt 를 적지 않는다) */
const INVARIANT_FMT = new Set([0, 1, 2, 3, 4, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 37, 38, 39, 40, 45, 46, 47, 48, 49]);

const NS_MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const NS_R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

// ───────────────────────── 본체 ─────────────────────────

export async function convertWorkbookStream(stream: Uint8Array, notes: string[] = []): Promise<XlsConversion> {
  const recs = readRecords(stream);
  if (!recs.length || recs[0].type !== 0x0809) {
    if (recs.length && (recs[0].type === 0x0009 || recs[0].type === 0x0209 || recs[0].type === 0x0409)) throw new Error(XLS_TOO_OLD);
    throw new Error("Excel 통합 문서의 시작 (BOF) 이 없습니다");
  }
  const bofVer = new DataView(recs[0].data.buffer, recs[0].data.byteOffset, recs[0].data.byteLength).getUint16(0, true);
  if (bofVer !== 0x0600) throw new Error(XLS_TOO_OLD);

  const book: Book = { sheets: [], supbooks: [], xti: [], names: [] };
  const fonts: Font[] = [];
  const formats = new Map<number, string>();
  const xfs: Xf[] = [];
  const palette = DEFAULT_PALETTE.slice();
  let sst: SstItem[] = [];
  let date1904 = false;
  let activeTab = 0;
  let firstTab = 0;
  const xfExt = new Map<number, XfExt>();
  let themeZip: Uint8Array | null = null;

  // ── 전역 부분 (첫 EOF 까지) ──
  let i = 1;
  for (; i < recs.length; i++) {
    const rec = recs[i];
    const r = new Reader(rec.data, rec.breaks);
    if (rec.type === 0x000a) break; // EOF
    try {
      switch (rec.type) {
        case 0x002f:
          throw new Error(XLS_ENCRYPTED);
        case 0x0022:
          date1904 = r.u16() === 1;
          break;
        case 0x0031:
          fonts.push(parseFont(r));
          break;
        case 0x041e: {
          const id = r.u16();
          formats.set(id, r.xlString());
          break;
        }
        case 0x00e0:
          xfs.push(parseXf(r));
          break;
        case 0x0092: {
          const n = r.u16();
          for (let k = 0; k < n && k < 56; k++) {
            const [cr, cg, cb] = [r.u8(), r.u8(), r.u8()];
            r.skip(1);
            palette[k] = [cr, cg, cb].map((v) => v.toString(16).padStart(2, "0")).join("").toUpperCase();
          }
          break;
        }
        case 0x00fc:
          sst = parseSst(rec);
          break;
        case 0x087d: {
          // XFEXT: FrtHeader(12) · reserved(2) · ixfe(2) · reserved(2) · cexts(2) · ExtProp[]
          r.skip(14);
          const ixfe = r.u16();
          r.skip(2);
          const n = r.u16();
          const ext: XfExt = {};
          for (let k = 0; k < n && r.left >= 4; k++) {
            const start = r.pos;
            const type = r.u16();
            const cb = r.u16();
            const slot = EXT_SLOTS[type];
            if (slot && slot !== "indent") ext[slot] = { type: r.u16(), tint: r.i16() / 32767, value: r.u32() };
            else if (type === 15) ext.indent = r.u16();
            r.pos = start + Math.max(cb, 4);
          }
          xfExt.set(ixfe, ext);
          break;
        }
        case 0x0896: {
          // THEME: FrtHeader(12) · dwThemeVersion(4) · 테마 ZIP (CONTINUEFRT 로 이어진다, 각 4바이트 머리)
          r.skip(16);
          if (r.left > 0) {
            const parts = [rec.data.subarray(r.pos)];
            for (let k = i + 1; k < recs.length && recs[k].type === 0x0812; k++) parts.push(recs[k].data.subarray(4));
            const all = new Uint8Array(parts.reduce((m, b) => m + b.length, 0));
            let o = 0;
            for (const b of parts) {
              all.set(b, o);
              o += b.length;
            }
            themeZip = all;
          }
          break;
        }
        case 0x0085: {
          const offset = r.u32();
          const state = r.u8() & 3;
          const dt = r.u8();
          book.sheets.push({ offset, state, dt, name: r.shortString() });
          break;
        }
        case 0x003d: {
          r.skip(10);
          activeTab = r.u16();
          firstTab = r.u16();
          break;
        }
        case 0x01ae: {
          r.skip(2);
          const cch = r.u16();
          book.supbooks.push({ kind: cch === 0x0401 ? "self" : cch === 0x3a01 ? "addin" : "external", names: [] });
          break;
        }
        case 0x0023: {
          const sup = book.supbooks[book.supbooks.length - 1];
          if (!sup) break;
          r.skip(2 + 4);
          sup.names.push(r.shortString());
          break;
        }
        case 0x0017: {
          const n = r.u16();
          for (let k = 0; k < n && r.left >= 6; k++) book.xti.push({ sup: r.u16(), first: r.i16(), last: r.i16() });
          break;
        }
        case 0x0018: {
          const grbit = r.u16();
          r.skip(1);
          const cch = r.u8();
          const cce = r.u16();
          r.skip(2);
          const itab = r.u16();
          r.skip(4);
          const high = (r.u8() & 1) === 1;
          const builtin = !!(grbit & 0x20);
          let name = r.chars(cch, high);
          if (builtin) name = BUILTIN_NAMES[name.charCodeAt(0)] ?? name;
          const rgce = r.bytes(cce);
          const extra = rec.data.subarray(Math.min(r.pos, rec.data.length));
          book.names.push({ name, itab, hidden: !!(grbit & 1), builtin, macro: !!(grbit & 0x0a), rgce, extra });
          break;
        }
      }
    } catch (e) {
      if (e instanceof Error && e.message === XLS_ENCRYPTED) throw e;
      // 망가진 레코드 하나는 건너뛴다
    }
  }

  // 내장 테마 (그림 등 다른 부분을 가리키지 않을 때만 옮긴다 — 테마 색 참조는 이 테마가 있어야 맞다)
  let themeXml: string | null = null;
  if (themeZip) {
    try {
      const entry = readZip(themeZip).find((e) => /(^|\/)theme\/theme\d*\.xml$/i.test(e.name));
      // 테마 XML 은 많아야 수백 KB — 적힌 크기가 크면 (압축 폭탄) 풀지 않는다
      if (entry && entry.size <= 8 * 1024 * 1024 && entry.compressed.length <= 2 * 1024 * 1024) {
        const xml = new TextDecoder().decode(await inflate(entry));
        if (/<a:clrScheme/.test(xml) && !/\br:(embed|id|link|pict)=/.test(xml)) themeXml = xml;
      }
    } catch {
      themeXml = null;
    }
  }

  const byOffset = new Map<number, number>();
  recs.forEach((rec, k) => byOffset.set(rec.offset, k));

  const fmlStats: XlsConversion["formulas"] = { total: 0, converted: 0, failed: [] };
  const extraStrings: string[] = [];
  const extraIndex = new Map<string, number>();
  const addString = (s: string): number => {
    let k = extraIndex.get(s);
    if (k === undefined) {
      k = sst.length + extraStrings.length;
      extraStrings.push(s);
      extraIndex.set(s, k);
    }
    return k;
  };

  let charts = 0, drawings = 0, comments = 0, condFmts = 0, validations = 0, skippedSheets = 0;

  // ── 시트 ──
  const sheets: Sheet[] = [];
  book.sheets.forEach((bs, index) => {
    if (bs.dt !== 0x00) {
      skippedSheets++;
      if (bs.dt === 0x02) charts++;
      return;
    }
    const start = byOffset.get(bs.offset);
    if (start === undefined || recs[start].type !== 0x0809) return;
    const sh: Sheet = {
      name: bs.name,
      state: bs.state,
      index,
      cells: new Map(),
      cols: [],
      rows: new Map(),
      merges: [],
      links: [],
      defRowHeight: 15,
      window: { grid: true, headers: true, zeros: true, formulas: false, rtl: false, frozen: false, top: 0, left: 0 },
      protect: false,
      password: 0,
      autoFilter: false,
      fitToPage: false,
      summaryBelow: true,
      summaryRight: true,
      page: { margins: [0.75, 0.75, 1, 1, 0.5, 0.5], hasMargins: false, hcenter: false, vcenter: false, grid: false, headings: false, rowBreaks: [], colBreaks: [] },
    };
    const put = (row: number, col: number, cell: Cell) => {
      if (row > 0xffff || col > 0xff) return;
      let m = sh.cells.get(row);
      if (!m) sh.cells.set(row, (m = new Map()));
      m.set(col, cell);
    };
    const pending: PendingFormula[] = [];
    const shared = new Map<string, { r1: number; r2: number; c1: number; c2: number; rgce: Uint8Array; extra: Uint8Array }>();
    const arrays = new Map<string, { ref: string; rgce: Uint8Array; extra: Uint8Array }>();
    let stringFor: Cell | null = null;
    let depth = 0;
    for (let k = start + 1; k < recs.length; k++) {
      const rec = recs[k];
      if (rec.type === 0x0809) {
        depth++;
        const dt = rec.data.length >= 4 ? rec.data[2] | (rec.data[3] << 8) : 0;
        if (dt === 0x0020) charts++;
        continue;
      }
      if (rec.type === 0x000a) {
        if (depth === 0) break;
        depth--;
        continue;
      }
      if (depth > 0) continue;
      const r = new Reader(rec.data, rec.breaks);
      try {
        switch (rec.type) {
          case 0x0203: {
            const row = r.u16(), col = r.u16(), xf = r.u16();
            put(row, col, { xf, kind: "n", num: r.f64() });
            break;
          }
          case 0x027e: {
            const row = r.u16(), col = r.u16(), xf = r.u16();
            put(row, col, { xf, kind: "n", num: rkValue(r.u32()) });
            break;
          }
          case 0x00bd: {
            const row = r.u16();
            let col = r.u16();
            while (r.left >= 8) {
              const xf = r.u16();
              put(row, col++, { xf, kind: "n", num: rkValue(r.u32()) });
            }
            break;
          }
          case 0x00fd: {
            const row = r.u16(), col = r.u16(), xf = r.u16();
            put(row, col, { xf, kind: "s", sst: r.u32() });
            break;
          }
          case 0x0204:
          case 0x00d6: {
            const row = r.u16(), col = r.u16(), xf = r.u16();
            put(row, col, { xf, kind: "s", sst: addString(r.xlString()) });
            break;
          }
          case 0x0205: {
            const row = r.u16(), col = r.u16(), xf = r.u16();
            const v = r.u8();
            const isErr = r.u8() === 1;
            put(row, col, isErr ? { xf, kind: "e", text: ERRORS[v] ?? "#N/A" } : { xf, kind: "b", bool: v !== 0 });
            break;
          }
          case 0x0201: {
            const row = r.u16(), col = r.u16(), xf = r.u16();
            put(row, col, { xf, kind: "blank" });
            break;
          }
          case 0x00be: {
            const row = r.u16();
            let col = r.u16();
            while (r.left > 2) put(row, col++, { xf: r.u16(), kind: "blank" });
            break;
          }
          case 0x0006: {
            const row = r.u16(), col = r.u16(), xf = r.u16();
            const val = r.bytes(8);
            r.skip(2 + 4);
            const cce = r.u16();
            const rgce = r.bytes(cce);
            const extra = rec.data.subarray(Math.min(r.pos, rec.data.length));
            let cell: Cell;
            stringFor = null;
            if (val[6] === 0xff && val[7] === 0xff) {
              if (val[0] === 0) {
                cell = { xf, kind: "str", text: "" };
                stringFor = cell;
              } else if (val[0] === 1) cell = { xf, kind: "b", bool: val[2] !== 0 };
              else if (val[0] === 2) cell = { xf, kind: "e", text: ERRORS[val[2]] ?? "#N/A" };
              else cell = { xf, kind: "str", text: "" };
            } else cell = { xf, kind: "n", num: new DataView(val.buffer, val.byteOffset, 8).getFloat64(0, true) };
            put(row, col, cell);
            pending.push({ row, col, rgce, extra });
            break;
          }
          case 0x0207: {
            if (stringFor) stringFor.text = r.xlString();
            stringFor = null;
            break;
          }
          case 0x04bc: {
            const r1 = r.u16(), r2 = r.u16(), c1 = r.u8(), c2 = r.u8();
            r.skip(2);
            const cce = r.u16();
            const rgce = r.bytes(cce);
            shared.set(`${r1},${c1}`, { r1, r2, c1, c2, rgce, extra: rec.data.subarray(Math.min(r.pos, rec.data.length)) });
            break;
          }
          case 0x0221: {
            const r1 = r.u16(), r2 = r.u16(), c1 = r.u8(), c2 = r.u8();
            r.skip(2 + 4);
            const cce = r.u16();
            const rgce = r.bytes(cce);
            const ref = r1 === r2 && c1 === c2 ? cellName(r1, c1) : `${cellName(r1, c1)}:${cellName(r2, c2)}`;
            arrays.set(`${r1},${c1}`, { ref, rgce, extra: rec.data.subarray(Math.min(r.pos, rec.data.length)) });
            break;
          }
          case 0x007d: {
            const first = r.u16(), last = r.u16(), width = r.u16(), xf = r.u16(), g = r.u16();
            sh.cols.push({ first, last: Math.min(last, 255), width, xf, hidden: !!(g & 1), level: (g >> 8) & 7, collapsed: !!(g & 0x1000) });
            break;
          }
          case 0x0208: {
            const row = r.u16();
            r.skip(4);
            const h = r.u16() & 0x7fff;
            r.skip(4);
            const g = r.u32();
            sh.rows.set(row, { height: h / 20, custom: !!(g & 0x40), hidden: !!(g & 0x20), xf: g & 0x80 ? (g >>> 16) & 0xfff : null, level: g & 7, collapsed: !!(g & 0x10) });
            break;
          }
          case 0x0055:
            sh.defColWidth = r.u16();
            break;
          case 0x0099:
            sh.stdWidth = r.u16() / 256;
            break;
          case 0x0225: {
            r.skip(2);
            const h = r.u16();
            if (h > 0) sh.defRowHeight = h / 20;
            break;
          }
          case 0x00e5: {
            const n = r.u16();
            for (let m = 0; m < n && r.left >= 8; m++) {
              const r1 = r.u16(), r2 = r.u16(), c1 = r.u16(), c2 = r.u16();
              if (r1 === r2 && c1 === c2) continue;
              sh.merges.push(`${cellName(r1, c1)}:${cellName(r2, c2)}`);
            }
            break;
          }
          case 0x01b8: {
            const link = parseHlink(rec);
            if (link) sh.links.push(link);
            break;
          }
          case 0x0800: {
            // FrtRefHeaderNoGrbit: rt(2) · ref8(8)
            r.skip(2 + 8);
            const s = UTF16.decode(r.bytes(r.left));
            const z = s.indexOf("\0");
            const last = sh.links[sh.links.length - 1];
            if (last) last.tooltip = z >= 0 ? s.slice(0, z) : s;
            break;
          }
          case 0x023e: {
            const g = r.u16();
            sh.window = { formulas: !!(g & 1), grid: !!(g & 2), headers: !!(g & 4), frozen: !!(g & 8), zeros: !!(g & 16), rtl: !!(g & 64), top: r.u16(), left: r.u16() };
            break;
          }
          case 0x0041:
            sh.pane = { x: r.u16(), y: r.u16(), top: r.u16(), left: r.u16() };
            break;
          case 0x00a0: {
            const num = r.u16(), den = r.u16();
            if (den) sh.zoom = Math.round((num * 100) / den);
            break;
          }
          case 0x0862: {
            r.skip(12);
            const cb = r.u32();
            if (cb >= 20) sh.tabColor = r.u32() & 0x7f;
            break;
          }
          case 0x0012:
            sh.protect = r.u16() === 1;
            break;
          case 0x0013:
            sh.password = r.u16();
            break;
          case 0x009d:
            sh.autoFilter = true;
            break;
          case 0x0081: {
            const g = r.u16();
            sh.fitToPage = !!(g & 0x100);
            sh.summaryBelow = !!(g & 0x40);
            sh.summaryRight = !!(g & 0x80);
            break;
          }
          case 0x0026:
          case 0x0027:
          case 0x0028:
          case 0x0029:
            sh.page.margins[rec.type - 0x26] = r.f64();
            sh.page.hasMargins = true;
            break;
          case 0x00a1: {
            const paper = r.u16(), scale = r.u16(), start = r.i16(), fitW = r.u16(), fitH = r.u16(), g = r.u16();
            r.skip(4);
            sh.page.margins[4] = r.f64();
            sh.page.margins[5] = r.f64();
            sh.page.setup = { paper, scale, start, fitW, fitH, portrait: !!(g & 2), valid: !(g & 4), usePage: !!(g & 0x80), draft: !!(g & 0x10), bw: !!(g & 8) };
            break;
          }
          case 0x0014:
            if (rec.data.length) sh.page.header = r.xlString();
            break;
          case 0x0015:
            if (rec.data.length) sh.page.footer = r.xlString();
            break;
          case 0x0083:
            sh.page.hcenter = r.u16() === 1;
            break;
          case 0x0084:
            sh.page.vcenter = r.u16() === 1;
            break;
          case 0x002b:
            sh.page.grid = r.u16() === 1;
            break;
          case 0x002a:
            sh.page.headings = r.u16() === 1;
            break;
          case 0x001b:
          case 0x001a: {
            const n = r.u16();
            const list = rec.type === 0x001b ? sh.page.rowBreaks : sh.page.colBreaks;
            for (let m = 0; m < n && r.left >= 6; m++) {
              list.push(r.u16());
              r.skip(4);
            }
            break;
          }
          case 0x005d: {
            // OBJ 의 첫 하위 레코드 ftCmo: ft(2)=0x15 · cb(2) · ot(2). 자동 필터 단추 (0x14) · 메모 (0x19) · 차트 (0x05) 는 따로 센다
            const ft = r.u16();
            r.skip(2);
            const ot = r.u16();
            if (ft === 0x15 && ot !== 0x14 && ot !== 0x19 && ot !== 0x05) drawings++;
            break;
          }
          case 0x001c:
            comments++;
            break;
          case 0x01b1:
            condFmts++;
            break;
          case 0x01be:
            validations++;
            break;
        }
      } catch {
        // 망가진 레코드 하나는 건너뛴다
      }
    }

    // 수식 텍스트: 공유 · 배열 수식은 시트 끝에서 푼다 (SHRFMLA · ARRAY 는 첫 FORMULA 뒤에 온다)
    for (const p of pending) {
      const cell = sh.cells.get(p.row)?.get(p.col);
      if (!cell) continue;
      fmlStats.total++;
      try {
        let text: string;
        if (p.rgce[0] === 0x01 && p.rgce.length >= 5) {
          const er = p.rgce[1] | (p.rgce[2] << 8);
          const ec = p.rgce[3] | (p.rgce[4] << 8);
          const arr = arrays.get(`${er},${ec}`);
          if (arr) {
            if (er !== p.row || ec !== p.col) {
              fmlStats.converted++;
              continue; // 배열 수식 범위의 나머지 셀은 값만
            }
            text = decodeFormula(arr.rgce, arr.extra, { book, row: p.row, col: p.col, rel: false });
            cell.arrayRef = arr.ref;
          } else {
            let sf = shared.get(`${er},${ec}`);
            if (!sf) for (const s of shared.values()) if (p.row >= s.r1 && p.row <= s.r2 && p.col >= s.c1 && p.col <= s.c2) sf = s;
            if (!sf) throw new Unsupported("공유 수식을 찾지 못했습니다");
            text = decodeFormula(sf.rgce, sf.extra, { book, row: p.row, col: p.col, rel: true });
          }
        } else text = decodeFormula(p.rgce, p.extra, { book, row: p.row, col: p.col, rel: false });
        cell.formula = text;
        fmlStats.converted++;
      } catch (e) {
        if (!(e instanceof Unsupported) && !(e instanceof RangeError)) throw e;
        fmlStats.failed.push({ sheet: sh.name, cell: cellName(p.row, p.col), reason: e.message });
        // 수식 없이 캐시 값만: 문자열 결과는 공유 문자열로
        if (cell.kind === "str") {
          cell.kind = "s";
          cell.sst = addString(cell.text ?? "");
        }
      }
    }
    sheets.push(sh);
  });

  if (!sheets.length) throw new Error("옮길 수 있는 워크시트가 없습니다");
  if (charts) notes.push(`차트 ${charts}개는 옮기지 않았습니다`);
  if (skippedSheets) notes.push(`워크시트가 아닌 시트 ${skippedSheets}개 (차트 · 매크로 시트) 는 옮기지 않았습니다`);
  if (drawings) notes.push(`그림 · 도형 · 컨트롤 ${drawings}개는 옮기지 않았습니다`);
  if (comments) notes.push(`메모 ${comments}개는 옮기지 않았습니다`);
  if (condFmts) notes.push("조건부 서식은 옮기지 않았습니다");
  if (validations) notes.push("데이터 유효성 검사는 옮기지 않았습니다");
  if (fmlStats.failed.length) notes.push(`수식 ${fmlStats.failed.length}개는 바꾸지 못해 값만 옮겼습니다`);

  // ── 정의된 이름 ──
  const outIndex = new Map<number, number>();
  sheets.forEach((s, k) => outIndex.set(s.index, k));
  const definedNames: string[] = [];
  const filterRefs = new Map<number, string>();
  for (const l of book.names) {
    if (l.macro || l.name.startsWith("_xlfn.") || !l.rgce.length) continue;
    let local: number | undefined;
    if (l.itab > 0) {
      local = outIndex.get(l.itab - 1);
      if (local === undefined) continue;
    }
    let text: string;
    try {
      text = decodeFormula(l.rgce, l.extra, { book, row: 0, col: 0, rel: true });
    } catch {
      continue;
    }
    if (l.builtin && l.name === "_FilterDatabase" && local !== undefined) filterRefs.set(local, text.slice(text.lastIndexOf("!") + 1).replace(/\$/g, ""));
    definedNames.push(`<definedName name="${attr(lblDisplayName(l))}"${local !== undefined ? ` localSheetId="${local}"` : ""}${l.hidden ? ' hidden="1"' : ""}>${esc(text)}</definedName>`);
  }

  // ── 스타일 ──
  const rgbOf = (icv: number): string | null => (icv < 8 ? BASE8[icv] : icv < 64 ? palette[icv - 8] : null);
  const hex2 = (v: number) => (v & 255).toString(16).padStart(2, "0").toUpperCase();
  /** 확장 색 → 속성 (쓸 수 없으면 null → 색 번호로) */
  const extAttr = (c?: ExtColor): string | null => {
    if (!c) return null;
    const tint = c.tint ? ` tint="${Math.round(c.tint * 1e6) / 1e6}"` : "";
    if (c.type === 2) return `rgb="FF${hex2(c.value)}${hex2(c.value >>> 8)}${hex2(c.value >>> 16)}"`;
    if (c.type === 3 && themeXml && c.value <= 11) return `theme="${c.value}"${tint}`;
    if (c.type === 1) {
      const rgb = rgbOf(c.value);
      return rgb ? `rgb="FF${rgb}"` : null;
    }
    return null;
  };
  const colorEl = (tag: string, icv: number, ext?: ExtColor): string => {
    const ea = extAttr(ext);
    if (ea) return `<${tag} ${ea}/>`;
    const rgb = rgbOf(icv);
    if (rgb) return `<${tag} rgb="FF${rgb}"/>`;
    if (icv === 64 || icv === 65) return `<${tag} indexed="${icv}"/>`;
    return `<${tag} auto="1"/>`;
  };
  const fontInner = (f: Font, nameTag: string, colorAttr?: string): string => {
    let s = "";
    if (f.weight >= 700) s += "<b/>";
    if (f.italic) s += "<i/>";
    if (f.strike) s += "<strike/>";
    if (f.outline) s += "<outline/>";
    if (f.shadow) s += "<shadow/>";
    const u = { 1: "single", 2: "double", 0x21: "singleAccounting", 0x22: "doubleAccounting" }[f.underline];
    if (u) s += u === "single" ? "<u/>" : `<u val="${u}"/>`;
    if (f.script === 1 || f.script === 2) s += `<vertAlign val="${f.script === 1 ? "superscript" : "subscript"}"/>`;
    s += `<sz val="${f.height / 20}"/>`;
    const rgb = rgbOf(f.color);
    if (colorAttr) s += `<color ${colorAttr}/>`;
    else if (rgb) s += `<color rgb="FF${rgb}"/>`;
    s += `<${nameTag} val="${attr(f.name || "Arial")}"/>`;
    if (f.family > 0 && f.family <= 14) s += `<family val="${f.family}"/>`;
    if (f.charset) s += `<charset val="${f.charset}"/>`;
    return s;
  };
  const fontAt = (i: number): Font | undefined => fonts[i < 4 ? i : i - 1];
  const fontId = (i: number): number => {
    const k = i < 4 ? i : i - 1;
    return k >= 0 && k < fonts.length ? k : 0;
  };
  if (!fonts.length) fonts.push({ height: 200, italic: false, strike: false, outline: false, shadow: false, color: 0x7fff, weight: 400, script: 0, underline: 0, family: 0, charset: 0, name: "Arial" });

  // 셀 확장 글자 색은 글꼴 변형으로 (같은 글꼴 · 같은 색은 하나로)
  const fontXml = fonts.map((f) => `<font>${fontInner(f, "name")}</font>`);
  const fontVariant = new Map<string, number>();
  const xfFontId = (xfIndex: number, biffFont: number): number => {
    const base = fontId(biffFont);
    const ca = extAttr(xfExt.get(xfIndex)?.font);
    if (!ca) return base;
    const xml = `<font>${fontInner(fonts[base], "name", ca)}</font>`;
    if (xml === fontXml[base]) return base;
    let k = fontVariant.get(xml);
    if (k === undefined) {
      k = fontXml.length;
      fontXml.push(xml);
      fontVariant.set(xml, k);
    }
    return k;
  };

  const fills = ['<fill><patternFill patternType="none"/></fill>', '<fill><patternFill patternType="gray125"/></fill>'];
  const fillIndex = new Map<string, number>();
  const borders = ["<border><left/><right/><top/><bottom/><diagonal/></border>"];
  const borderIndex = new Map<string, number>([[borders[0], 0]]);
  const xfXml = (xfs.length ? xfs : [parseXf(new Reader(new Uint8Array(20)))]).map((xf, xi) => {
    const ext = xfExt.get(xi) ?? {};
    let fillId = 0;
    if (xf.fill.pattern > 0 && xf.fill.pattern < PATTERNS.length) {
      const key = `<fill><patternFill patternType="${PATTERNS[xf.fill.pattern]}">${colorEl("fgColor", xf.fill.fg, ext.fg)}${colorEl("bgColor", xf.fill.bg, ext.bg)}</patternFill></fill>`;
      let k = fillIndex.get(key);
      if (k === undefined) {
        k = fills.length;
        fills.push(key);
        fillIndex.set(key, k);
      }
      fillId = k;
    }
    const b = xf.border;
    const side = (tag: string, style: number, icv: number, ec?: ExtColor) => (style > 0 && style < BORDER_STYLES.length ? `<${tag} style="${BORDER_STYLES[style]}">${colorEl("color", icv, ec)}</${tag}>` : `<${tag}/>`);
    const diagUp = !!(b.diag & 2), diagDown = !!(b.diag & 1);
    const bkey = `<border${diagUp ? ' diagonalUp="1"' : ""}${diagDown ? ' diagonalDown="1"' : ""}>${side("left", b.l, b.lc, ext.left)}${side("right", b.r, b.rc, ext.right)}${side("top", b.t, b.tc, ext.top)}${side("bottom", b.b, b.bc, ext.bottom)}${b.diag ? side("diagonal", b.d, b.dc, ext.diag) : "<diagonal/>"}</border>`;
    let borderId = borderIndex.get(bkey);
    if (borderId === undefined) {
      borderId = borders.length;
      borders.push(bkey);
      borderIndex.set(bkey, borderId);
    }
    const fmt = formats.has(xf.fmt) || INVARIANT_FMT.has(xf.fmt) || xf.fmt < 164 ? xf.fmt : 0;
    let al = "";
    if (xf.alc) al += ` horizontal="${H_ALIGN[xf.alc]}"`;
    if (xf.alcV !== 2 && xf.alcV < V_ALIGN.length) al += ` vertical="${V_ALIGN[xf.alcV]}"`;
    if (xf.rot) al += ` textRotation="${xf.rot}"`;
    if (xf.wrap) al += ' wrapText="1"';
    const indent = ext.indent ?? xf.indent;
    if (indent) al += ` indent="${indent}"`;
    if (xf.shrink) al += ' shrinkToFit="1"';
    if (xf.readOrder) al += ` readingOrder="${xf.readOrder}"`;
    const prot = !xf.locked || xf.hidden ? `<protection${xf.locked ? "" : ' locked="0"'}${xf.hidden ? ' hidden="1"' : ""}/>` : "";
    const inner = (al ? `<alignment${al}/>` : "") + prot;
    const head = `<xf numFmtId="${fmt}" fontId="${xfFontId(xi, xf.font)}" fillId="${fillId}" borderId="${borderId}" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1" applyProtection="1"`;
    return inner ? `${head}>${inner}</xf>` : `${head}/>`;
  });
  const numFmts = [...formats].filter(([id]) => !INVARIANT_FMT.has(id)).map(([id, code]) => `<numFmt numFmtId="${id}" formatCode="${attr(code)}"/>`);
  const stylesXml =
    XML_HEAD +
    `<styleSheet xmlns="${NS_MAIN}">` +
    (numFmts.length ? `<numFmts count="${numFmts.length}">${numFmts.join("")}</numFmts>` : "") +
    `<fonts count="${fontXml.length}">${fontXml.join("")}</fonts>` +
    `<fills count="${fills.length}">${fills.join("")}</fills>` +
    `<borders count="${borders.length}">${borders.join("")}</borders>` +
    `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
    `<cellXfs count="${xfXml.length}">${xfXml.join("")}</cellXfs>` +
    `<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>` +
    `<dxfs count="0"/><tableStyles count="0"/>` +
    `</styleSheet>`;
  const maxXf = xfXml.length - 1;
  const sIdx = (xf: number) => (xf >= 0 && xf <= maxXf ? xf : 0);

  // ── 공유 문자열 ──
  let sstRefs = 0;
  const siXml = (it: SstItem): string => {
    if (!it.runs?.length) return `<si>${tElem(it.text)}</si>`;
    const runs = it.runs.filter((x) => x.ich < it.text.length).sort((a, b) => a.ich - b.ich);
    let s = "<si>";
    if (!runs.length || runs[0].ich > 0) s += `<r>${tElem(it.text.slice(0, runs.length ? runs[0].ich : it.text.length))}</r>`;
    runs.forEach((run, k) => {
      const end = k + 1 < runs.length ? runs[k + 1].ich : it.text.length;
      if (end <= run.ich) return;
      const f = fontAt(run.font);
      s += `<r>${f ? `<rPr>${fontInner(f, "rFont")}</rPr>` : ""}${tElem(it.text.slice(run.ich, end))}</r>`;
    });
    return s + "</si>";
  };

  // ── 시트 XML ──
  const entries: { name: string; data: string }[] = [];
  const visible = sheets.map((s) => s.state === 0);
  if (!visible.some(Boolean)) sheets[0].state = 0;
  let active = outIndex.get(activeTab) ?? 0;
  if (sheets[active].state !== 0) active = sheets.findIndex((s) => s.state === 0);
  const sheetRels: string[] = [];

  sheets.forEach((sh, k) => {
    const out: string[] = [];
    const rowNums = [...new Set([...sh.cells.keys(), ...sh.rows.keys()])].sort((a, b) => a - b);
    let minR = Infinity, maxR = -1, minC = Infinity, maxC = -1;
    for (const [row, m] of sh.cells)
      for (const col of m.keys()) {
        minR = Math.min(minR, row);
        maxR = Math.max(maxR, row);
        minC = Math.min(minC, col);
        maxC = Math.max(maxC, col);
      }
    // sheetPr
    let pr = "";
    if (sh.tabColor !== undefined && rgbOf(sh.tabColor)) pr += `<tabColor rgb="FF${rgbOf(sh.tabColor)}"/>`;
    if (!sh.summaryBelow || !sh.summaryRight) pr += `<outlinePr${sh.summaryBelow ? "" : ' summaryBelow="0"'}${sh.summaryRight ? "" : ' summaryRight="0"'}/>`;
    if (sh.fitToPage) pr += '<pageSetUpPr fitToPage="1"/>';
    out.push(XML_HEAD + `<worksheet xmlns="${NS_MAIN}" xmlns:r="${NS_R}">`);
    if (pr) out.push(`<sheetPr>${pr}</sheetPr>`);
    out.push(`<dimension ref="${maxR < 0 ? "A1" : minR === maxR && minC === maxC ? cellName(minR, minC) : `${cellName(minR, minC)}:${cellName(maxR, maxC)}`}"/>`);
    // sheetViews
    const w = sh.window;
    let view = `<sheetView workbookViewId="0"`;
    if (k === active) view += ' tabSelected="1"';
    if (!w.grid) view += ' showGridLines="0"';
    if (!w.headers) view += ' showRowColHeaders="0"';
    if (!w.zeros) view += ' showZeros="0"';
    if (w.formulas) view += ' showFormulas="1"';
    if (w.rtl) view += ' rightToLeft="1"';
    if (sh.zoom && sh.zoom !== 100 && sh.zoom >= 10 && sh.zoom <= 400) view += ` zoomScale="${sh.zoom}"`;
    if (w.top || w.left) view += ` topLeftCell="${cellName(w.top, w.left)}"`;
    let pane = "";
    if (sh.pane && (sh.pane.x || sh.pane.y)) {
      const p = sh.pane;
      const activePane = p.x && p.y ? "bottomRight" : p.y ? "bottomLeft" : "topRight";
      pane = `<pane${p.x ? ` xSplit="${p.x}"` : ""}${p.y ? ` ySplit="${p.y}"` : ""} topLeftCell="${cellName(p.top, p.left)}" activePane="${activePane}" state="${w.frozen ? "frozen" : "split"}"/><selection pane="${activePane}"/>`;
    }
    out.push(`<sheetViews>${view}${pane ? `>${pane}</sheetView>` : "/>"}</sheetViews>`);
    // sheetFormatPr
    const levelR = Math.max(0, ...[...sh.rows.values()].map((r) => r.level));
    const levelC = Math.max(0, ...sh.cols.map((c) => c.level));
    out.push(
      `<sheetFormatPr${sh.defColWidth !== undefined ? ` baseColWidth="${sh.defColWidth}"` : ""}${sh.stdWidth !== undefined ? ` defaultColWidth="${sh.stdWidth}"` : ""} defaultRowHeight="${sh.defRowHeight}"${levelR ? ` outlineLevelRow="${levelR}"` : ""}${levelC ? ` outlineLevelCol="${levelC}"` : ""}/>`,
    );
    // cols
    const cols = sh.cols.filter((c) => c.first <= c.last && c.first <= 255).sort((a, b) => a.first - b.first);
    if (cols.length) {
      out.push("<cols>");
      for (const c of cols)
        out.push(
          `<col min="${c.first + 1}" max="${c.last + 1}" width="${c.width / 256}"${c.xf !== 15 && c.xf <= maxXf ? ` style="${c.xf}"` : ""}${c.hidden ? ' hidden="1"' : ""} customWidth="1"${c.level ? ` outlineLevel="${c.level}"` : ""}${c.collapsed ? ' collapsed="1"' : ""}/>`,
        );
      out.push("</cols>");
    }
    // sheetData
    out.push("<sheetData>");
    for (const row of rowNums) {
      const info = sh.rows.get(row);
      const m = sh.cells.get(row);
      let ra = `<row r="${row + 1}"`;
      if (info) {
        if (info.xf !== null && info.xf <= maxXf) ra += ` s="${info.xf}" customFormat="1"`;
        ra += ` ht="${info.height}"`;
        if (info.custom) ra += ' customHeight="1"';
        if (info.hidden) ra += ' hidden="1"';
        if (info.level) ra += ` outlineLevel="${info.level}"`;
        if (info.collapsed) ra += ' collapsed="1"';
      }
      if (!m || !m.size) {
        out.push(ra + "/>");
        continue;
      }
      out.push(ra + ">");
      for (const col of [...m.keys()].sort((a, b) => a - b)) {
        const c = m.get(col)!;
        const ref = cellName(row, col);
        const s = sIdx(c.xf);
        const sa = s ? ` s="${s}"` : "";
        const f = c.formula !== undefined ? (c.arrayRef ? `<f t="array" ref="${c.arrayRef}">${esc(c.formula)}</f>` : `<f>${esc(c.formula)}</f>`) : "";
        switch (c.kind) {
          case "blank":
            out.push(`<c r="${ref}"${sa}/>`);
            break;
          case "n":
            out.push(Number.isFinite(c.num) ? `<c r="${ref}"${sa}>${f}<v>${c.num}</v></c>` : `<c r="${ref}"${sa} t="e">${f}<v>#NUM!</v></c>`);
            break;
          case "s":
            sstRefs++;
            out.push(`<c r="${ref}"${sa} t="s"><v>${c.sst}</v></c>`);
            break;
          case "b":
            out.push(`<c r="${ref}"${sa} t="b">${f}<v>${c.bool ? 1 : 0}</v></c>`);
            break;
          case "e":
            out.push(`<c r="${ref}"${sa} t="e">${f}<v>${esc(c.text ?? "#N/A")}</v></c>`);
            break;
          case "str":
            out.push(`<c r="${ref}"${sa} t="str">${f}<v>${esc(c.text ?? "")}</v></c>`);
            break;
        }
      }
      out.push("</row>");
    }
    out.push("</sheetData>");
    if (sh.protect) out.push(`<sheetProtection${sh.password ? ` password="${sh.password.toString(16).toUpperCase().padStart(4, "0")}"` : ""} sheet="1" objects="1" scenarios="1"/>`);
    const fref = filterRefs.get(k);
    if (sh.autoFilter && fref) out.push(`<autoFilter ref="${attr(fref)}"/>`);
    if (sh.merges.length) out.push(`<mergeCells count="${sh.merges.length}">${sh.merges.map((m) => `<mergeCell ref="${m}"/>`).join("")}</mergeCells>`);
    const rels: string[] = [];
    if (sh.links.length) {
      out.push("<hyperlinks>");
      for (const l of sh.links) {
        let a = `<hyperlink ref="${l.ref}"`;
        if (l.url) {
          const id = `rId${rels.length + 1}`;
          rels.push(`<Relationship Id="${id}" Type="${NS_R}/hyperlink" Target="${attr(l.url)}" TargetMode="External"/>`);
          a += ` r:id="${id}"`;
        }
        if (l.location) a += ` location="${attr(l.location)}"`;
        if (l.tooltip) a += ` tooltip="${attr(l.tooltip)}"`;
        if (l.display) a += ` display="${attr(l.display)}"`;
        out.push(a + "/>");
      }
      out.push("</hyperlinks>");
    }
    const pg = sh.page;
    if (pg.hcenter || pg.vcenter || pg.grid || pg.headings)
      out.push(`<printOptions${pg.hcenter ? ' horizontalCentered="1"' : ""}${pg.vcenter ? ' verticalCentered="1"' : ""}${pg.headings ? ' headings="1"' : ""}${pg.grid ? ' gridLines="1"' : ""}/>`);
    const [ml, mr, mt, mb, mh, mf] = pg.margins;
    out.push(`<pageMargins left="${ml}" right="${mr}" top="${mt}" bottom="${mb}" header="${mh}" footer="${mf}"/>`);
    const su = pg.setup;
    if (su) {
      let a = "<pageSetup";
      if (su.valid && su.paper) a += ` paperSize="${su.paper}"`;
      if (su.valid && su.scale >= 10 && su.scale <= 400 && su.scale !== 100) a += ` scale="${su.scale}"`;
      if (su.usePage) a += ` firstPageNumber="${su.start}" useFirstPageNumber="1"`;
      if (sh.fitToPage) a += ` fitToWidth="${su.fitW}" fitToHeight="${su.fitH}"`;
      if (su.valid) a += ` orientation="${su.portrait ? "portrait" : "landscape"}"`;
      if (su.bw) a += ' blackAndWhite="1"';
      if (su.draft) a += ' draft="1"';
      out.push(a + "/>");
    }
    if (pg.header || pg.footer) out.push(`<headerFooter>${pg.header ? `<oddHeader>${esc(pg.header)}</oddHeader>` : ""}${pg.footer ? `<oddFooter>${esc(pg.footer)}</oddFooter>` : ""}</headerFooter>`);
    const brk = (tag: string, list: number[], max: number) => {
      const ids = [...new Set(list)].filter((v) => v > 0).sort((a, b) => a - b);
      if (ids.length) out.push(`<${tag} count="${ids.length}" manualBreakCount="${ids.length}">${ids.map((v) => `<brk id="${v}" max="${max}" man="1"/>`).join("")}</${tag}>`);
    };
    brk("rowBreaks", pg.rowBreaks, 16383);
    brk("colBreaks", pg.colBreaks, 1048575);
    out.push("</worksheet>");
    entries.push({ name: `xl/worksheets/sheet${k + 1}.xml`, data: out.join("") });
    if (rels.length) entries.push({ name: `xl/worksheets/_rels/sheet${k + 1}.xml.rels`, data: XML_HEAD + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels.join("")}</Relationships>` });
    sheetRels.push(`<Relationship Id="rId${k + 1}" Type="${NS_R}/worksheet" Target="worksheets/sheet${k + 1}.xml"/>`);
  });

  const allStrings: SstItem[] = [...sst, ...extraStrings.map((text) => ({ text }))];
  const sharedXml = XML_HEAD + `<sst xmlns="${NS_MAIN}" count="${sstRefs}" uniqueCount="${allStrings.length}">${allStrings.map(siXml).join("")}</sst>`;

  const n = sheets.length;
  const states = ["", ' state="hidden"', ' state="veryHidden"', ' state="veryHidden"'];
  const workbookXml =
    XML_HEAD +
    `<workbook xmlns="${NS_MAIN}" xmlns:r="${NS_R}">` +
    `<workbookPr${date1904 ? ' date1904="1"' : ""}/>` +
    `<bookViews><workbookView activeTab="${active}"${firstTab && outIndex.get(firstTab) ? ` firstSheet="${outIndex.get(firstTab)}"` : ""}/></bookViews>` +
    `<sheets>${sheets.map((s, k) => `<sheet name="${attr(s.name)}" sheetId="${k + 1}"${states[s.state]} r:id="rId${k + 1}"/>`).join("")}</sheets>` +
    (definedNames.length ? `<definedNames>${definedNames.join("")}</definedNames>` : "") +
    `</workbook>`;
  const wbRels =
    XML_HEAD +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheetRels.join("")}` +
    `<Relationship Id="rId${n + 1}" Type="${NS_R}/styles" Target="styles.xml"/>` +
    `<Relationship Id="rId${n + 2}" Type="${NS_R}/sharedStrings" Target="sharedStrings.xml"/>` +
    (themeXml ? `<Relationship Id="rId${n + 3}" Type="${NS_R}/theme" Target="theme/theme1.xml"/>` : "") +
    `</Relationships>`;
  const contentTypes =
    XML_HEAD +
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
    sheets.map((_, k) => `<Override PartName="/xl/worksheets/sheet${k + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("") +
    `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>` +
    `<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>` +
    (themeXml ? `<Override PartName="/xl/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>` : "") +
    `</Types>`;
  const rootRels =
    XML_HEAD +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${NS_R}/officeDocument" Target="xl/workbook.xml"/></Relationships>`;

  const enc = new TextEncoder();
  const files: { name: string; data: string }[] = [
    { name: "[Content_Types].xml", data: contentTypes },
    { name: "_rels/.rels", data: rootRels },
    { name: "xl/workbook.xml", data: workbookXml },
    { name: "xl/_rels/workbook.xml.rels", data: wbRels },
    { name: "xl/styles.xml", data: stylesXml },
    { name: "xl/sharedStrings.xml", data: sharedXml },
    ...entries,
    ...(themeXml ? [{ name: "xl/theme/theme1.xml", data: themeXml }] : []),
  ];
  const zipEntries = await Promise.all(files.map((f) => makeEntry(f.name, enc.encode(f.data))));
  return { bytes: writeZip(zipEntries), notes, formulas: fmlStats };
}
