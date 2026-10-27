/** VBA 에서 보는 Excel 개체 모델: Application · Workbook · Worksheet(s) · Range · Interior · Font · Borders · WorksheetFunction */
import { CellStyle, CellValue, Range, Workbook } from "../../../../types/sheet";
import { addSheet, applyStyle, Calc, clearRange, deleteSheet, deriveStyle, extent, getCell, insertDelete, MAX_COLS, MAX_ROWS, mergeRange, parseInput, putCell, recalc, renameSheet, setColWidth, setRowHeight, unmergeRange, updateSheet } from "../model";
import { copySheet, deleteCells, insertCells, sortLevels } from "../editing";
import { hideCols, hideRows } from "../ops";
import { formatValue } from "../numfmt";
import { colIndex, colLetters, quoteSheet } from "../formula/parse";
import { evaluateVal, isErr, isMatrix, Scalar } from "../formula/eval";
import { moveFormula } from "../formula/shift";
import { Host, VbaRuntime } from "./run";
import { Args, MISSING, Obj, scalar, toBool, toNum, toStr, V, VbArray, VbDate, VbErrVal, vbErr } from "./values";

export const XL: Record<string, number> = {
  xlup: -4162,
  xldown: -4121,
  xltoleft: -4159,
  xltoright: -4161,
  xlcenter: -4108,
  xlleft: -4131,
  xlright: -4152,
  xltop: -4160,
  xlbottom: -4107,
  xlgeneral: 1,
  xljustify: -4130,
  xldistributed: -4117,
  xlcenteracrossselection: 7,
  xlnone: -4142,
  xlautomatic: -4105,
  xlcontinuous: 1,
  xldash: -4115,
  xldot: -4118,
  xldouble: -4119,
  xllinestylenone: -4142,
  xlthin: 2,
  xlmedium: -4138,
  xlthick: 4,
  xlhairline: 1,
  xledgetop: 8,
  xledgebottom: 9,
  xledgeleft: 7,
  xledgeright: 10,
  xlinsidehorizontal: 12,
  xlinsidevertical: 11,
  xldiagonaldown: 5,
  xldiagonalup: 6,
  xlvalues: -4163,
  xlformulas: -4123,
  xlcomments: -4144,
  xlwhole: 1,
  xlpart: 2,
  xlbyrows: 1,
  xlbycolumns: 2,
  xlnext: 1,
  xlprevious: 2,
  xlpasteall: -4104,
  xlpastevalues: -4163,
  xlpasteformats: -4122,
  xlpasteformulas: -4123,
  xlshiftup: -4162,
  xlshifttoleft: -4159,
  xlshiftdown: -4121,
  xlshifttoright: -4161,
  xlascending: 1,
  xldescending: 2,
  xlyes: 1,
  xlno: 2,
  xlguess: 0,
  xlcalculationmanual: -4135,
  xlcalculationautomatic: -4105,
  xlcalculationsemiautomatic: 2,
  xlsheetvisible: -1,
  xlsheethidden: 0,
  xlsheetveryhidden: 2,
  xlcelltypeblanks: 4,
  xlcelltypeconstants: 2,
  xlcelltypeformulas: -4123,
  xlcelltypelastcell: 11,
  xlcelltypevisible: 12,
  xlsolid: 1,
  xlpatternnone: -4142,
  xlunderlinestylesingle: 2,
  xlunderlinestyledouble: -4119,
  xlunderlinestylenone: -4142,
  xlwait: 2,
  xldefault: -4143,
  xlnormal: -4143,
  xlopenxmlworkbook: 51,
  xlopenxmlworkbookmacroenabled: 52,
  xlcsv: 6,
  xla1: 1,
  xlr1c1: -4150,
  xlfilldefault: 0,
  xlfillseries: 2,
  xlfillcopy: 1,
  xlthemecolordark1: 1,
  xlthemecolorlight1: 2,
  xlthemecoloraccent1: 5,
};

const PALETTE = "000000 FFFFFF FF0000 00FF00 0000FF FFFF00 FF00FF 00FFFF 800000 008000 000080 808000 800080 008080 C0C0C0 808080 9999FF 993366 FFFFCC CCFFFF 660066 FF8080 0066CC CCCCFF 000080 FF00FF FFFF00 00FFFF 800080 800000 008080 0000FF 00CCFF CCFFFF CCFFCC FFFF99 99CCFF FF99CC CC99FF FFCC99 3366FF 33CCCC 99CC00 FFCC00 FF9900 FF6600 666699 969696 003366 339966 003300 333300 993300 993366 333399 333333".split(" ");

/** VBA 색 (BGR long) ↔ #RRGGBB */
export const vbaToHex = (n: number) => {
  const v = Math.round(n) >>> 0;
  return `#${[(v & 255), (v >> 8) & 255, (v >> 16) & 255].map((x) => x.toString(16).padStart(2, "0")).join("").toUpperCase()}`;
};
export const hexToVba = (hex?: string) => {
  if (!hex) return 16777215;
  const h = hex.replace("#", "");
  return parseInt(h.slice(0, 2), 16) + parseInt(h.slice(2, 4), 16) * 256 + parseInt(h.slice(4, 6), 16) * 65536;
};

/** 실행 중인 통합 문서 상태 (매크로가 바꾸는 것) */
export class ExcelState {
  private stale = false;
  output: string[] = [];
  screenUpdating = true;
  statusBar: string | false = false;
  rt!: VbaRuntime;
  /** Copy 로 고른 범위 (PasteSpecial 이 쓴다) */
  clip?: RangeObj;
  constructor(
    public wb: Workbook,
    public active: number,
    public sel: { s: number; rg: Range; cell: { r: number; c: number } },
    readonly fileName: string,
  ) {}
  /** 쓴 뒤 처음 읽을 때 다시 계산 */
  fresh(): Workbook {
    if (this.stale) {
      this.wb = recalc(this.wb);
      this.stale = false;
    }
    return this.wb;
  }
  change(fn: (wb: Workbook) => Workbook) {
    this.wb = fn(this.wb);
    this.stale = true;
  }
  sheetIndex(id: number): number {
    const i = this.wb.sheets.findIndex((s) => s.sheetId === id);
    if (i < 0) throw vbErr(424, "시트가 지워졌습니다.");
    return i;
  }
  read(s: number, r: number, c: number): V {
    const wb = this.fresh();
    const cell = getCell(wb.sheets[s], r, c);
    return fromCell(wb, cell?.value, cell?.style ?? 0);
  }
  write(s: number, r: number, c: number, v0: V) {
    if (r >= MAX_ROWS || c >= MAX_COLS) throw vbErr(1004);
    const v = scalar(v0);
    if (typeof v === "string") {
      this.writeInput(s, r, c, v);
      return;
    }
    let value: CellValue;
    let dateFmt = false;
    if (v === undefined || v === MISSING || v === null) value = { t: "empty" };
    else if (typeof v === "number") value = Number.isFinite(v) ? { t: "number", v } : { t: "error", v: "#NUM!" };
    else if (typeof v === "boolean") value = { t: "bool", v };
    else if (v instanceof VbDate) {
      value = { t: "number", v: v.serial };
      dateFmt = true;
    } else if (v instanceof VbErrVal) value = { t: "error", v: v.code };
    else throw vbErr(13);
    this.change((wb) => {
      let book = wb;
      const old = getCell(book.sheets[s], r, c);
      let style = old?.style ?? 0;
      if (dateFmt && (book.styles[style]?.numFmt ?? "General") === "General") {
        const d = deriveStyle(book, style, (st) => ({ ...st, numFmt: (v as VbDate).serial % 1 ? "yyyy-mm-dd h:mm" : "yyyy-mm-dd" }));
        book = d.wb;
        style = d.id;
      }
      return updateSheet(book, s, (sh) => putCell(sh, r, c, () => (value.t === "empty" && style === 0 ? null : { col: c, value, style })));
    });
  }
  /** 입력 글 그대로 (= 로 시작하면 수식) */
  writeInput(s: number, r: number, c: number, text: string) {
    this.change((wb) => {
      let book = wb;
      const parsed = parseInput(text);
      const old = getCell(book.sheets[s], r, c);
      let style = old?.style ?? 0;
      if (parsed.numFmt && (book.styles[style]?.numFmt ?? "General") === "General") {
        const d = deriveStyle(book, style, (st) => ({ ...st, numFmt: parsed.numFmt! }));
        book = d.wb;
        style = d.id;
      }
      if ((book.styles[style]?.numFmt ?? "") === "@" && !parsed.formula && parsed.value.t !== "empty") parsed.value = { t: "text", v: text };
      return updateSheet(book, s, (sh) => putCell(sh, r, c, () => (parsed.value.t === "empty" && !parsed.formula && style === 0 ? null : { col: c, value: parsed.value, formula: parsed.formula, style })));
    });
  }
}

function fromCell(wb: Workbook, v: CellValue | undefined, style: number): V {
  if (!v || v.t === "empty") return undefined;
  if (v.t === "number") {
    const fmt = wb.styles[style]?.numFmt ?? "General";
    if (isDateFmt(fmt)) return new VbDate(v.v);
    return v.v;
  }
  if (v.t === "text") return v.v;
  if (v.t === "bool") return v.v;
  return new VbErrVal(v.v);
}

function isDateFmt(fmt: string): boolean {
  const f = fmt.toLowerCase().replace(/"[^"]*"|\[[^\]]*\]|\\./g, "");
  return f !== "general" && /[ymdhs]/.test(f) && !/0|#/.test(f);
}

const fromScalar = (v: Scalar): V => (v === null ? undefined : isErr(v) ? new VbErrVal(v.e) : v);

/** "A1" · "$A$1:$C$5" · "A:C" · "3:5" (시트 이름 없이) → 범위 */
export function parseAddress(text: string): Range | null {
  const t = text.replace(/\$/g, "").trim().toUpperCase();
  const cell = /^([A-Z]{1,3})(\d+)$/;
  const parts = t.split(":");
  if (parts.length > 2) return null;
  const one = (p: string): { r: number | null; c: number | null } | null => {
    let m = cell.exec(p);
    if (m) return { r: Number(m[2]) - 1, c: colIndex(m[1]) };
    if ((m = /^[A-Z]{1,3}$/.exec(p))) return { r: null, c: colIndex(p) };
    if ((m = /^\d+$/.exec(p))) return { r: Number(p) - 1, c: null };
    return null;
  };
  const a = one(parts[0]);
  const b = one(parts[1] ?? parts[0]);
  if (!a || !b) return null;
  const rg: Range = {
    r1: a.r ?? 0,
    c1: a.c ?? 0,
    r2: b.r ?? (a.r === null ? MAX_ROWS - 1 : b.r ?? 0),
    c2: b.c ?? (a.c === null ? MAX_COLS - 1 : b.c ?? 0),
  };
  if (a.r === null && b.r === null) [rg.r1, rg.r2] = [0, MAX_ROWS - 1];
  if (a.c === null && b.c === null) [rg.c1, rg.c2] = [0, MAX_COLS - 1];
  return { r1: Math.min(rg.r1, rg.r2), c1: Math.min(rg.c1, rg.c2), r2: Math.max(rg.r1, rg.r2), c2: Math.max(rg.c1, rg.c2) };
}

/** R1C1 수식 → A1 수식 (칸 r · c 기준) */
export function r1c1ToA1(formula: string, r: number, c: number): string {
  let out = "";
  let q = false;
  const re = /(?<![A-Za-z_\d.])R(\[-?\d+\]|\d+)?C(\[-?\d+\]|\d+)?(?![A-Za-z_(\d])/y;
  for (let i = 0; i < formula.length; ) {
    const ch = formula[i];
    if (ch === '"') {
      q = !q;
      out += ch;
      i++;
      continue;
    }
    if (!q && (ch === "R" || ch === "r")) {
      re.lastIndex = i;
      const m = re.exec(formula.toUpperCase());
      if (m) {
        const part = (x: string | undefined, base: number) => {
          if (x === undefined) return { n: base, abs: false };
          if (x.startsWith("[")) return { n: base + Number(x.slice(1, -1)), abs: false };
          return { n: Number(x) - 1, abs: true };
        };
        const rr = part(m[1], r);
        const cc = part(m[2], c);
        out += `${cc.abs ? "$" : ""}${colLetters(cc.n)}${rr.abs ? "$" : ""}${rr.n + 1}`;
        i += m[0].length;
        continue;
      }
    }
    out += ch;
    i++;
  }
  return out;
}

/** A1 수식 → R1C1 */
export function a1ToR1c1(formula: string, r: number, c: number): string {
  let q = false;
  return formula.replace(/"[^"]*"|(\$?)([A-Z]{1,3})(\$?)(\d+)(?![\d(A-Za-z_])/g, (m, ca: string, col: string, ra: string, row: string) => {
    if (m.startsWith('"')) return m;
    void q;
    const rr = Number(row) - 1;
    const cc = colIndex(col);
    const rs = ra ? `R${rr + 1}` : rr === r ? "R" : `R[${rr - r}]`;
    const cs = ca ? `C${cc + 1}` : cc === c ? "C" : `C[${cc - c}]`;
    q = false;
    return rs + cs;
  });
}

// ───────── Range ─────────

export class RangeObj extends Obj {
  readonly typeName = "Range";
  constructor(
    readonly st: ExcelState,
    readonly sheetId: number,
    readonly rg: Range,
  ) {
    super();
  }
  get s() {
    return this.st.sheetIndex(this.sheetId);
  }
  private sub(rg: Range) {
    return new RangeObj(this.st, this.sheetId, rg);
  }
  /** 쓰는 칸까지만 (열 · 행 전체 범위) */
  private used(): Range {
    const ext = extent(this.st.wb.sheets[this.s]);
    return { r1: this.rg.r1, c1: this.rg.c1, r2: Math.min(this.rg.r2, Math.max(this.rg.r1, ext.rows - 1)), c2: Math.min(this.rg.c2, Math.max(this.rg.c1, ext.cols - 1)) };
  }
  get rows() {
    return this.rg.r2 - this.rg.r1 + 1;
  }
  get cols() {
    return this.rg.c2 - this.rg.c1 + 1;
  }
  address(rowAbs = true, colAbs = true, external = false): string {
    const a = (r: number, c: number) => `${colAbs ? "$" : ""}${colLetters(c)}${rowAbs ? "$" : ""}${r + 1}`;
    let text: string;
    if (this.rg.c1 === 0 && this.rg.c2 >= MAX_COLS - 1) text = `${rowAbs ? "$" : ""}${this.rg.r1 + 1}:${rowAbs ? "$" : ""}${this.rg.r2 + 1}`;
    else if (this.rg.r1 === 0 && this.rg.r2 >= MAX_ROWS - 1) text = `${colAbs ? "$" : ""}${colLetters(this.rg.c1)}:${colAbs ? "$" : ""}${colLetters(this.rg.c2)}`;
    else text = this.rows === 1 && this.cols === 1 ? a(this.rg.r1, this.rg.c1) : `${a(this.rg.r1, this.rg.c1)}:${a(this.rg.r2, this.rg.c2)}`;
    return external ? `${quoteSheet(this.st.wb.sheets[this.s].name)}!${text}` : text;
  }
  /** 칸 하나 (범위 안 i 번째, 행 우선) */
  item(i: number, j?: number): RangeObj {
    if (j === undefined) {
      const k = Math.round(i) - 1;
      const w = this.cols;
      const r = this.rg.r1 + Math.floor(k / w);
      const c = this.rg.c1 + (k % w);
      return this.sub({ r1: r, c1: c, r2: r, c2: c });
    }
    const r = this.rg.r1 + Math.round(i) - 1;
    const c = this.rg.c1 + Math.round(j) - 1;
    return this.sub({ r1: r, c1: c, r2: r, c2: c });
  }
  value(): V {
    const s = this.s;
    if (this.rows === 1 && this.cols === 1) return this.st.read(s, this.rg.r1, this.rg.c1);
    const u = this.used();
    const arr = VbArray.make([
      [1, this.rows > 100000 ? u.r2 - u.r1 + 1 : this.rows],
      [1, this.cols > 1000 ? u.c2 - u.c1 + 1 : this.cols],
    ]);
    for (let r = 1; r <= arr.ub[0]; r++) for (let c = 1; c <= arr.ub[1]; c++) arr.set([r, c], this.st.read(s, this.rg.r1 + r - 1, this.rg.c1 + c - 1));
    return arr;
  }
  setValue(v: V) {
    const s = this.s;
    const rg = this.rows > 100000 || this.cols > 1000 ? this.used() : this.rg;
    if (v instanceof VbArray) {
      const two = v.lb.length === 2;
      for (let r = rg.r1; r <= rg.r2; r++)
        for (let c = rg.c1; c <= rg.c2; c++) {
          const i = r - rg.r1;
          const j = c - rg.c1;
          let x: V;
          try {
            x = two ? v.get([v.lb[0] + i, v.lb[1] + j]) : rg.r1 === rg.r2 ? v.get([v.lb[0] + j]) : v.get([v.lb[0] + i]);
          } catch {
            x = new VbErrVal("#N/A");
          }
          this.st.write(s, r, c, x);
        }
      return;
    }
    for (let r = rg.r1; r <= rg.r2; r++) for (let c = rg.c1; c <= rg.c2; c++) this.st.write(s, r, c, v);
  }
  formula(r1c1 = false): V {
    const wb = this.st.wb;
    const s = this.s;
    const one = (r: number, c: number) => {
      const cell = getCell(wb.sheets[s], r, c);
      if (cell?.formula) return r1c1 ? `=${a1ToR1c1(cell.formula, r, c)}` : `=${cell.formula}`;
      const v = this.st.read(s, r, c);
      return v === undefined ? "" : v instanceof VbDate ? toStr(v) : v instanceof VbErrVal ? v.code : typeof v === "boolean" ? (v ? "TRUE" : "FALSE") : toStr(v);
    };
    if (this.rows === 1 && this.cols === 1) return one(this.rg.r1, this.rg.c1);
    const arr = VbArray.make([
      [1, this.rows],
      [1, this.cols],
    ]);
    for (let r = 1; r <= this.rows; r++) for (let c = 1; c <= this.cols; c++) arr.set([r, c], one(this.rg.r1 + r - 1, this.rg.c1 + c - 1));
    return arr;
  }
  setFormula(v: V, r1c1 = false) {
    const s = this.s;
    const rg = this.rows > 100000 || this.cols > 1000 ? this.used() : this.rg;
    if (v instanceof VbArray) {
      for (let r = rg.r1; r <= rg.r2; r++) for (let c = rg.c1; c <= rg.c2; c++) {
        const x = v.lb.length === 2 ? v.get([v.lb[0] + r - rg.r1, v.lb[1] + c - rg.c1]) : v.get([v.lb[0] + c - rg.c1]);
        const t = toStr(x);
        this.st.writeInput(s, r, c, r1c1 && t.startsWith("=") ? r1c1ToA1(t, r, c) : t);
      }
      return;
    }
    const text = toStr(v);
    for (let r = rg.r1; r <= rg.r2; r++)
      for (let c = rg.c1; c <= rg.c2; c++) {
        if (!text.startsWith("=")) this.st.writeInput(s, r, c, text);
        else if (r1c1) this.st.writeInput(s, r, c, r1c1ToA1(text, r, c));
        else this.st.writeInput(s, r, c, `=${moveFormula(text.slice(1), r - rg.r1, c - rg.c1)}`);
      }
  }
  text(): string {
    const wb = this.st.fresh();
    const cell = getCell(wb.sheets[this.s], this.rg.r1, this.rg.c1);
    if (!cell) return "";
    return formatValue(cell.value, wb.styles[cell.style]?.numFmt ?? "General", wb.date1904).text;
  }
  style(): CellStyle | undefined {
    const wb = this.st.wb;
    const cell = getCell(wb.sheets[this.s], this.rg.r1, this.rg.c1);
    return wb.styles[cell?.style ?? 0];
  }
  restyle(patch: (st: CellStyle) => CellStyle) {
    const s = this.s;
    this.st.change((wb) => applyStyle(wb, s, this.rg, patch));
  }
  /** End(xlUp …): Ctrl+방향키 */
  end(dir: number): RangeObj {
    const sheet = this.st.fresh().sheets[this.s];
    const filled = (r: number, c: number) => {
      const cell = getCell(sheet, r, c);
      return !!cell && (cell.value.t !== "empty" || !!cell.formula);
    };
    let r = this.rg.r1;
    let c = this.rg.c1;
    const [dr, dc] = dir === XL.xlup ? [-1, 0] : dir === XL.xldown ? [1, 0] : dir === XL.xltoleft ? [0, -1] : [0, 1];
    const ext = extent(sheet);
    const maxR = dr > 0 ? MAX_ROWS - 1 : 0;
    const inside = (rr: number, cc: number) => rr >= 0 && cc >= 0 && rr < MAX_ROWS && cc < MAX_COLS;
    const next = (rr: number, cc: number) => [rr + dr, cc + dc];
    let [nr, nc] = next(r, c);
    if (!inside(nr, nc)) return this.sub({ r1: r, c1: c, r2: r, c2: c });
    if (filled(r, c) && filled(nr, nc)) {
      while (inside(nr, nc) && filled(nr, nc)) {
        [r, c] = [nr, nc];
        [nr, nc] = next(r, c);
      }
    } else {
      // 빈 칸을 건너 다음 채운 칸 (없으면 끝)
      [r, c] = [nr, nc];
      while (inside(r, c) && !filled(r, c)) {
        if ((dr > 0 && r > ext.rows) || (dc > 0 && c > ext.cols)) {
          r = dr > 0 ? maxR : r;
          c = dc > 0 ? MAX_COLS - 1 : c;
          break;
        }
        const [a, b] = next(r, c);
        if (!inside(a, b)) break;
        [r, c] = [a, b];
      }
    }
    return this.sub({ r1: r, c1: c, r2: r, c2: c });
  }
  currentRegion(): RangeObj {
    const sheet = this.st.fresh().sheets[this.s];
    const filled = (r: number, c: number) => {
      const cell = getCell(sheet, r, c);
      return !!cell && (cell.value.t !== "empty" || !!cell.formula);
    };
    let rg = { ...this.rg };
    for (let changed = true; changed; ) {
      changed = false;
      const grow = (test: () => boolean, apply: () => void) => {
        if (test()) {
          apply();
          changed = true;
        }
      };
      const rowHas = (r: number) => r >= 0 && Array.from({ length: rg.c2 - rg.c1 + 3 }, (_, k) => rg.c1 - 1 + k).some((c) => c >= 0 && filled(r, c));
      const colHas = (c: number) => c >= 0 && Array.from({ length: rg.r2 - rg.r1 + 3 }, (_, k) => rg.r1 - 1 + k).some((r) => r >= 0 && filled(r, c));
      grow(() => rowHas(rg.r1 - 1), () => (rg = { ...rg, r1: rg.r1 - 1 }));
      grow(() => rowHas(rg.r2 + 1), () => (rg = { ...rg, r2: rg.r2 + 1 }));
      grow(() => colHas(rg.c1 - 1), () => (rg = { ...rg, c1: rg.c1 - 1 }));
      grow(() => colHas(rg.c2 + 1), () => (rg = { ...rg, c2: rg.c2 + 1 }));
    }
    return this.sub(rg);
  }
  each(): V[] {
    const rg = this.rows > 100000 || this.cols > 1000 ? this.used() : this.rg;
    const out: V[] = [];
    for (let r = rg.r1; r <= rg.r2; r++) for (let c = rg.c1; c <= rg.c2; c++) out.push(this.sub({ r1: r, c1: c, r2: r, c2: c }));
    return out;
  }
  dflt(a: Args): V {
    if (a.length) return this.member("item", a);
    return this.value();
  }
  assignDflt(a: Args, v: V) {
    if (a.length) {
      (this.member("item", a) as RangeObj).setValue(v);
      return;
    }
    this.setValue(v);
  }
  member(name: string, a: Args): V {
    const st = this.st;
    switch (name) {
      case "value":
      case "value2":
        if (name === "value2") {
          const v = this.value();
          return v instanceof VbDate ? v.serial : v;
        }
        return this.value();
      case "formula":
      case "formulalocal":
      case "formula2":
        return this.formula();
      case "formular1c1":
        return this.formula(true);
      case "text":
        return this.text();
      case "hasformula":
        return !!getCell(st.wb.sheets[this.s], this.rg.r1, this.rg.c1)?.formula;
      case "row":
        return this.rg.r1 + 1;
      case "column":
        return this.rg.c1 + 1;
      case "count":
      case "countlarge":
        return this.rows * this.cols;
      case "address":
        return this.address(a.has(0, "rowabsolute") ? toBool(a.at(0, "rowabsolute")) : true, a.has(1, "columnabsolute") ? toBool(a.at(1, "columnabsolute")) : true, a.has(3, "external") ? toBool(a.at(3, "external")) : false);
      case "item":
      case "cells": {
        if (!a.length) return this;
        const i = a.at(0, "rowindex");
        if (typeof i === "string" && name === "cells") return this.member("range", a);
        return a.has(1, "columnindex") ? this.item(toNum(i), colArg(a.at(1, "columnindex")) + 1) : this.item(toNum(i));
      }
      case "range": {
        const inner = rangeFrom(st, this.sheetId, a);
        return this.sub({ r1: this.rg.r1 + inner.rg.r1, c1: this.rg.c1 + inner.rg.c1, r2: this.rg.r1 + inner.rg.r2, c2: this.rg.c1 + inner.rg.c2 });
      }
      case "offset": {
        const dr = a.has(0, "rowoffset") ? toNum(a.at(0, "rowoffset")) : 0;
        const dc = a.has(1, "columnoffset") ? toNum(a.at(1, "columnoffset")) : 0;
        if (this.rg.r1 + dr < 0 || this.rg.c1 + dc < 0) throw vbErr(1004);
        return this.sub({ r1: this.rg.r1 + dr, c1: this.rg.c1 + dc, r2: this.rg.r2 + dr, c2: this.rg.c2 + dc });
      }
      case "resize": {
        const h = a.has(0, "rowsize") ? toNum(a.at(0, "rowsize")) : this.rows;
        const w = a.has(1, "columnsize") ? toNum(a.at(1, "columnsize")) : this.cols;
        if (h < 1 || w < 1) throw vbErr(1004);
        return this.sub({ r1: this.rg.r1, c1: this.rg.c1, r2: this.rg.r1 + h - 1, c2: this.rg.c1 + w - 1 });
      }
      case "rows":
      case "columns": {
        const rows = name === "rows";
        const whole = new RangeCollection(this, rows);
        return a.length ? whole.dflt(a) : whole;
      }
      case "entirerow":
        return this.sub({ r1: this.rg.r1, c1: 0, r2: this.rg.r2, c2: MAX_COLS - 1 });
      case "entirecolumn":
        return this.sub({ r1: 0, c1: this.rg.c1, r2: MAX_ROWS - 1, c2: this.rg.c2 });
      case "end":
        return this.end(toNum(a.at(0, "direction")));
      case "currentregion":
        return this.currentRegion();
      case "worksheet":
      case "parent":
        return new SheetObj(st, this.sheetId);
      case "areas":
        return new AreasObj(this);
      case "mergearea": {
        const m = st.wb.sheets[this.s].merges.find((x) => this.rg.r1 >= x.r1 && this.rg.r1 <= x.r2 && this.rg.c1 >= x.c1 && this.rg.c1 <= x.c2);
        return m ? this.sub(m) : this;
      }
      case "mergecells":
        return st.wb.sheets[this.s].merges.some((x) => this.rg.r1 >= x.r1 && this.rg.r1 <= x.r2 && this.rg.c1 >= x.c1 && this.rg.c1 <= x.c2);
      case "interior":
        return new InteriorObj(this);
      case "font":
        return new FontObj(this);
      case "borders":
        return a.length ? new BordersObj(this, toNum(a.at(0))) : new BordersObj(this, 0);
      case "numberformat":
      case "numberformatlocal":
        return this.style()?.numFmt ?? "General";
      case "horizontalalignment":
        return ({ left: XL.xlleft, center: XL.xlcenter, right: XL.xlright, justify: XL.xljustify, centerContinuous: XL.xlcenteracrossselection, distributed: XL.xldistributed, fill: 5 } as Record<string, number>)[this.style()?.hAlign ?? ""] ?? XL.xlgeneral;
      case "verticalalignment":
        return ({ top: XL.xltop, center: XL.xlcenter, justify: XL.xljustify, distributed: XL.xldistributed } as Record<string, number>)[this.style()?.vAlign ?? ""] ?? XL.xlbottom;
      case "wraptext":
        return !!this.style()?.wrap;
      case "indentlevel":
        return this.style()?.indent ?? 0;
      case "orientation":
        return this.style()?.rotation ?? 0;
      case "locked":
        return !this.style()?.unlocked;
      case "formulahidden":
        return !!this.style()?.hiddenFormula;
      case "columnwidth": {
        const sh = st.wb.sheets[this.s];
        return sh.cols.find((x) => this.rg.c1 >= x.min && this.rg.c1 <= x.max)?.width ?? sh.defaultColWidth;
      }
      case "rowheight": {
        const sh = st.wb.sheets[this.s];
        return sh.rows.find((x) => x.index === this.rg.r1)?.height ?? sh.defaultRowHeight;
      }
      case "hidden": {
        const sh = st.wb.sheets[this.s];
        if (this.rg.c1 === 0 && this.rg.c2 >= MAX_COLS - 1) return !!sh.rows.find((x) => x.index === this.rg.r1)?.hidden;
        return !!sh.cols.find((x) => this.rg.c1 >= x.min && this.rg.c1 <= x.max)?.hidden;
      }
      case "select":
      case "activate": {
        st.active = this.s;
        if (name === "select" || !(st.sel.s === this.s && this.rg.r1 >= st.sel.rg.r1 && this.rg.r1 <= st.sel.rg.r2 && this.rg.c1 >= st.sel.rg.c1 && this.rg.c1 <= st.sel.rg.c2)) st.sel = { s: this.s, rg: this.rg, cell: { r: this.rg.r1, c: this.rg.c1 } };
        else st.sel = { ...st.sel, cell: { r: this.rg.r1, c: this.rg.c1 } };
        return true;
      }
      case "clearcontents": {
        const s = this.s;
        st.change((wb) => clearRange(wb, s, this.rg));
        return undefined;
      }
      case "clear":
      case "clearformats": {
        const s = this.s;
        const rg = this.used();
        st.change((wb) => {
          let book = name === "clear" ? clearRange(wb, s, this.rg) : wb;
          book = updateSheet(book, s, (sh) => ({ ...sh, rows: sh.rows.map((row) => (row.index < rg.r1 || row.index > rg.r2 ? row : { ...row, cells: row.cells.map((c) => (c.col >= rg.c1 && c.col <= rg.c2 ? { ...c, style: 0 } : c)).filter((c) => c.value.t !== "empty" || c.formula || c.style) })) }));
          return book;
        });
        return undefined;
      }
      case "delete": {
        const s = this.s;
        const shift = a.has(0, "shift") ? toNum(a.at(0, "shift")) : undefined;
        st.change((wb) => {
          if (this.rg.c1 === 0 && this.rg.c2 >= MAX_COLS - 1) return insertDelete(wb, s, true, this.rg.r1, -this.rows);
          if (this.rg.r1 === 0 && this.rg.r2 >= MAX_ROWS - 1) return insertDelete(wb, s, false, this.rg.c1, -this.cols);
          return deleteCells(wb, s, this.rg, shift !== XL.xltoleft);
        });
        return undefined;
      }
      case "insert": {
        const s = this.s;
        const shift = a.has(0, "shift") ? toNum(a.at(0, "shift")) : undefined;
        st.change((wb) => {
          if (this.rg.c1 === 0 && this.rg.c2 >= MAX_COLS - 1) return insertDelete(wb, s, true, this.rg.r1, this.rows);
          if (this.rg.r1 === 0 && this.rg.r2 >= MAX_ROWS - 1) return insertDelete(wb, s, false, this.rg.c1, this.cols);
          return insertCells(wb, s, this.rg, shift !== XL.xltoright);
        });
        return undefined;
      }
      case "merge": {
        const s = this.s;
        const across = a.has(0, "across") && toBool(a.at(0, "across"));
        st.change((wb) => {
          if (!across) return mergeRange(wb, s, this.rg);
          let book = wb;
          for (let r = this.rg.r1; r <= this.rg.r2; r++) book = mergeRange(book, s, { ...this.rg, r1: r, r2: r });
          return book;
        });
        return undefined;
      }
      case "unmerge": {
        const s = this.s;
        st.change((wb) => unmergeRange(wb, s, this.rg));
        return undefined;
      }
      case "autofit": {
        const s = this.s;
        st.change((wb) => {
          if (this.rg.r1 === 0 && this.rg.r2 >= MAX_ROWS - 1) return autoFitCols(wb, s, this.rg.c1, this.rg.c2);
          if (this.rg.c1 === 0 && this.rg.c2 >= MAX_COLS - 1) return setRowHeight(wb, s, this.rg.r1, this.rg.r2, null);
          return autoFitCols(wb, s, this.rg.c1, this.rg.c2);
        });
        return undefined;
      }
      case "copy": {
        const dest = a.at(0, "destination");
        if (dest instanceof RangeObj) copyTo(this, dest, "all");
        else st.clip = this;
        return undefined;
      }
      case "cut": {
        const dest = a.at(0, "destination");
        if (dest instanceof RangeObj) {
          copyTo(this, dest, "all");
          const s = this.s;
          st.change((wb) => clearRange(wb, s, this.rg));
        } else st.clip = this;
        return undefined;
      }
      case "pastespecial": {
        if (!st.clip) throw vbErr(1004, "붙여 넣을 내용이 없습니다.");
        const kind = a.has(0, "paste") ? toNum(a.at(0, "paste")) : XL.xlpasteall;
        copyTo(st.clip, this, kind === XL.xlpastevalues ? "values" : kind === XL.xlpasteformats ? "formats" : "all");
        return undefined;
      }
      case "find": {
        const what = toStr(a.at(0, "what"));
        const whole = a.has(5, "lookat") && toNum(a.at(5, "lookat")) === XL.xlwhole;
        const matchCase = a.has(7, "matchcase") && toBool(a.at(7, "matchcase"));
        const rg = this.used();
        const after = a.at(1, "after");
        const start = after instanceof RangeObj ? { r: after.rg.r1, c: after.rg.c1 } : { r: rg.r1, c: rg.c1 - 1 };
        const s = this.s;
        const cells: { r: number; c: number }[] = [];
        for (let r = rg.r1; r <= rg.r2; r++) for (let c = rg.c1; c <= rg.c2; c++) cells.push({ r, c });
        const k = cells.findIndex((p) => p.r > start.r || (p.r === start.r && p.c > start.c));
        const order = k < 0 ? cells : [...cells.slice(k), ...cells.slice(0, k)];
        for (const p of order) {
          const text = new RangeObj(st, this.sheetId, { r1: p.r, c1: p.c, r2: p.r, c2: p.c }).text();
          const x = matchCase ? text : text.toLowerCase();
          const w = matchCase ? what : what.toLowerCase();
          if (whole ? x === w : x.includes(w)) return new RangeObj(st, st.wb.sheets[s].sheetId, { r1: p.r, c1: p.c, r2: p.r, c2: p.c });
        }
        return null;
      }
      case "replace": {
        const what = toStr(a.at(0, "what"));
        const rep = toStr(a.at(1, "replacement"));
        const whole = a.has(2, "lookat") && toNum(a.at(2, "lookat")) === XL.xlwhole;
        const s = this.s;
        const rg = this.used();
        for (let r = rg.r1; r <= rg.r2; r++)
          for (let c = rg.c1; c <= rg.c2; c++) {
            const cell = getCell(st.wb.sheets[s], r, c);
            if (!cell || cell.formula || cell.value.t !== "text") continue;
            const t = cell.value.v;
            const next = whole ? (t.toLowerCase() === what.toLowerCase() ? rep : t) : t.split(what).join(rep);
            if (next !== t) st.writeInput(s, r, c, next);
          }
        return true;
      }
      case "sort": {
        const s = this.s;
        const header = a.has(8, "header") ? toNum(a.at(8, "header")) === XL.xlyes : false;
        const levels: { col: number; desc: boolean }[] = [];
        for (const [ki, oi, kn, on] of [
          [0, 2, "key1", "order1"],
          [3, 5, "key2", "order2"],
          [6, 7, "key3", "order3"],
        ] as const) {
          const key = a.at(ki, kn);
          if (key instanceof RangeObj) levels.push({ col: key.rg.c1, desc: a.has(oi, on) && toNum(a.at(oi, on)) === XL.xldescending });
        }
        if (!levels.length) levels.push({ col: this.rg.c1, desc: false });
        const rg = this.used();
        st.change((wb) => sortLevels(wb, s, rg, levels, header));
        return undefined;
      }
      case "autofill": {
        const dest = a.at(0, "destination");
        if (!(dest instanceof RangeObj)) throw vbErr(1004);
        fillTo(this, dest);
        return undefined;
      }
      case "filldown":
      case "fillright": {
        const down = name === "filldown";
        const srcRg = down ? { ...this.rg, r2: this.rg.r1 } : { ...this.rg, c2: this.rg.c1 };
        fillTo(this.sub(srcRg), this);
        return undefined;
      }
      case "specialcells": {
        const type = toNum(a.at(0, "type"));
        if (type === XL.xlcelltypelastcell) {
          const ext = extent(st.fresh().sheets[this.s]);
          return this.sub({ r1: Math.max(0, ext.rows - 1), c1: Math.max(0, ext.cols - 1), r2: Math.max(0, ext.rows - 1), c2: Math.max(0, ext.cols - 1) });
        }
        return this.used() ? this.sub(this.used()) : this;
      }
      case "calculate":
        st.fresh();
        return undefined;
      case "show":
        return undefined;
      case "name": {
        const nm = st.wb.definedNames?.find((n) => n.value.replace(/\$/g, "").toLowerCase().endsWith(this.address(false, false).toLowerCase()));
        return nm?.name ?? "";
      }
      case "next":
        return this.sub({ r1: this.rg.r1, c1: this.rg.c1 + 1, r2: this.rg.r1, c2: this.rg.c1 + 1 });
      case "previous":
        return this.sub({ r1: this.rg.r1, c1: Math.max(0, this.rg.c1 - 1), r2: this.rg.r1, c2: Math.max(0, this.rg.c1 - 1) });
      case "comment": {
        const note = st.wb.sheets[this.s].notes?.find((n) => n.row === this.rg.r1 && n.col === this.rg.c1);
        return note ? new CommentObj(this) : null;
      }
      case "addcomment": {
        const s = this.s;
        const text = a.has(0, "text") ? toStr(a.at(0, "text")) : "";
        st.change((wb) => updateSheet(wb, s, (sh) => ({ ...sh, notes: [...(sh.notes ?? []).filter((n) => !(n.row === this.rg.r1 && n.col === this.rg.c1)), { row: this.rg.r1, col: this.rg.c1, author: "omnidoc", text }], notesEdited: true })));
        return new CommentObj(this);
      }
      case "clearcomments": {
        const s = this.s;
        st.change((wb) => updateSheet(wb, s, (sh) => ({ ...sh, notes: sh.notes?.filter((n) => !(n.row >= this.rg.r1 && n.row <= this.rg.r2 && n.col >= this.rg.c1 && n.col <= this.rg.c2)), notesEdited: true })));
        return undefined;
      }
      case "application":
        return new AppObj(st);
    }
    return super.member(name, a);
  }
  assign(name: string, a: Args, v: V): void {
    const st = this.st;
    switch (name) {
      case "value":
      case "value2":
        if (a.length) (this.member("item", a) as RangeObj).setValue(v);
        else this.setValue(v);
        return;
      case "formula":
      case "formulalocal":
      case "formula2":
      case "formulaarray":
        this.setFormula(v);
        return;
      case "formular1c1":
        this.setFormula(v, true);
        return;
      case "numberformat":
      case "numberformatlocal": {
        const f = toStr(v);
        this.restyle((s) => ({ ...s, numFmt: f }));
        return;
      }
      case "horizontalalignment": {
        const n = toNum(v);
        const h = n === XL.xlleft ? "left" : n === XL.xlcenter ? "center" : n === XL.xlright ? "right" : n === XL.xljustify ? "justify" : n === XL.xlcenteracrossselection ? "centerContinuous" : n === XL.xldistributed ? "distributed" : n === 5 ? "fill" : undefined;
        this.restyle((s) => ({ ...s, hAlign: h as CellStyle["hAlign"] }));
        return;
      }
      case "verticalalignment": {
        const n = toNum(v);
        const va = n === XL.xltop ? "top" : n === XL.xlcenter ? "center" : n === XL.xljustify ? "justify" : n === XL.xldistributed ? "distributed" : undefined;
        this.restyle((s) => ({ ...s, vAlign: va as CellStyle["vAlign"] }));
        return;
      }
      case "wraptext": {
        const w = toBool(v);
        this.restyle((s) => ({ ...s, wrap: w || undefined }));
        return;
      }
      case "indentlevel": {
        const n = toNum(v);
        this.restyle((s) => ({ ...s, indent: n }));
        return;
      }
      case "orientation": {
        const n = toNum(v);
        this.restyle((s) => ({ ...s, rotation: n }));
        return;
      }
      case "locked": {
        const l = toBool(v);
        this.restyle((s) => ({ ...s, unlocked: l ? undefined : true }));
        return;
      }
      case "formulahidden": {
        const h = toBool(v);
        this.restyle((s) => ({ ...s, hiddenFormula: h || undefined }));
        return;
      }
      case "columnwidth": {
        const s = this.s;
        st.change((wb) => setColWidth(wb, s, this.rg.c1, this.rg.c2 >= MAX_COLS - 1 ? this.rg.c1 : this.rg.c2, toNum(v)));
        return;
      }
      case "rowheight": {
        const s = this.s;
        st.change((wb) => setRowHeight(wb, s, this.rg.r1, Math.min(this.rg.r2, this.rg.r1 + 100000), toNum(v)));
        return;
      }
      case "hidden": {
        const s = this.s;
        const h = toBool(v);
        st.change((wb) => {
          if (this.rg.r1 === 0 && this.rg.r2 >= MAX_ROWS - 1) return hideCols(wb, s, this.rg.c1, this.rg.c2, h);
          return hideRows(wb, s, this.rg.r1, this.rg.r2, h);
        });
        return;
      }
      case "mergecells":
        this.member(toBool(v) ? "merge" : "unmerge", new Args([]));
        return;
      case "name": {
        const nm = toStr(v);
        st.change((wb) => ({ ...wb, definedNames: [...(wb.definedNames ?? []).filter((n) => n.name.toLowerCase() !== nm.toLowerCase()), { name: nm, value: this.address(true, true, true) }] }));
        return;
      }
    }
    super.assign(name, a, v);
  }
}

function colArg(v: V): number {
  const x = scalar(v);
  if (typeof x === "string" && /^[A-Za-z]{1,3}$/.test(x)) return colIndex(x.toUpperCase());
  return toNum(x) - 1;
}

/** 열 너비 자동 맞춤 (글자 수로 어림) */
function autoFitCols(wb: Workbook, s: number, c1: number, c2: number): Workbook {
  let book = wb;
  const sheet = wb.sheets[s];
  const last = Math.min(c2, extent(sheet).cols - 1);
  for (let c = c1; c <= last; c++) {
    let w = 0;
    for (const row of sheet.rows) {
      const cell = row.cells.find((x) => x.col === c);
      if (!cell) continue;
      const t = formatValue(cell.value, wb.styles[cell.style]?.numFmt ?? "General", wb.date1904).text;
      let n = 0;
      for (const ch of t) n += ch.charCodeAt(0) >= 0x1100 ? 1.8 : 1;
      w = Math.max(w, n);
    }
    if (w) book = setColWidth(book, s, c, c, Math.min(255, w + 1.5));
  }
  return book;
}

/** 범위 복사 (값 · 수식 · 모양) */
function copyTo(src: RangeObj, dest: RangeObj, mode: "all" | "values" | "formats") {
  const st = src.st;
  const wb = st.fresh();
  const ss = src.s;
  const ds = dest.s;
  const h = Math.min(src.rows, 100000);
  const w = Math.min(src.cols, 1000);
  const cells: { r: number; c: number; cell: ReturnType<typeof getCell> }[] = [];
  for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) cells.push({ r, c, cell: getCell(wb.sheets[ss], src.rg.r1 + r, src.rg.c1 + c) });
  st.change((book) =>
    updateSheet(book, ds, (sh) => {
      let x = sh;
      for (const { r, c, cell } of cells) {
        const rr = dest.rg.r1 + r;
        const cc = dest.rg.c1 + c;
        x = putCell(x, rr, cc, (old) => {
          if (mode === "formats") return old || cell?.style ? { col: cc, value: old?.value ?? { t: "empty" }, formula: old?.formula, style: cell?.style ?? 0 } : null;
          if (!cell) return mode === "values" && old ? { ...old, value: { t: "empty" }, formula: undefined } : null;
          const formula = mode === "all" && cell.formula ? moveFormula(cell.formula, rr - (src.rg.r1 + r), cc - (src.rg.c1 + c)) : undefined;
          return { col: cc, value: cell.value, formula, style: mode === "values" ? (old?.style ?? 0) : cell.style };
        });
      }
      return x;
    }),
  );
}

/** 자동 채우기: 원본 범위를 대상 범위만큼 되풀이 (숫자 하나면 그대로, 둘 이상이면 등차) */
function fillTo(src: RangeObj, dest: RangeObj) {
  const st = src.st;
  const down = dest.rows > src.rows;
  const wb = st.fresh();
  const s = src.s;
  const n = down ? src.rows : src.cols;
  const lines = down ? src.cols : src.rows;
  for (let k = 0; k < lines; k++) {
    const vals: (ReturnType<typeof getCell>)[] = [];
    for (let i = 0; i < n; i++) vals.push(getCell(wb.sheets[s], down ? src.rg.r1 + i : src.rg.r1 + k, down ? src.rg.c1 + k : src.rg.c1 + i));
    const nums = vals.every((v) => v?.value.t === "number" && !v.formula) && n >= 2 ? vals.map((v) => (v!.value as { v: number }).v) : null;
    const step = nums ? (nums[n - 1] - nums[0]) / (n - 1) : 0;
    const total = down ? dest.rows : dest.cols;
    for (let i = n; i < total; i++) {
      const r = down ? dest.rg.r1 + i : dest.rg.r1 + k;
      const c = down ? dest.rg.c1 + k : dest.rg.c1 + i;
      const from = vals[i % n];
      const fr = down ? src.rg.r1 + (i % n) : src.rg.r1 + k;
      const fc = down ? src.rg.c1 + k : src.rg.c1 + (i % n);
      if (nums) st.write(s, r, c, nums[0] + step * i);
      else if (from?.formula) st.writeInput(s, r, c, `=${moveFormula(from.formula, r - fr, c - fc)}`);
      else
        st.change((book) => updateSheet(book, s, (sh) => putCell(sh, r, c, () => (from ? { ...from, col: c } : null))));
    }
  }
}

class RangeCollection extends Obj {
  readonly typeName = "Range";
  constructor(
    private base: RangeObj,
    private rows: boolean,
  ) {
    super();
  }
  private part(i: number): RangeObj {
    const b = this.base;
    if (this.rows) return new RangeObj(b.st, b.sheetId, { r1: b.rg.r1 + i - 1, c1: b.rg.c1, r2: b.rg.r1 + i - 1, c2: b.rg.c2 });
    return new RangeObj(b.st, b.sheetId, { r1: b.rg.r1, c1: b.rg.c1 + i - 1, r2: b.rg.r2, c2: b.rg.c1 + i - 1 });
  }
  dflt(a: Args): V {
    if (!a.length) return this.base.value();
    const v = scalar(a.at(0));
    if (typeof v === "string") {
      const rg = parseAddress(v.includes(":") ? v : this.rows ? `${v}:${v}` : `${v}:${v}`);
      if (!rg) throw vbErr(1004);
      return new RangeObj(this.base.st, this.base.sheetId, this.rows ? { r1: rg.r1, c1: 0, r2: rg.r2, c2: MAX_COLS - 1 } : { r1: 0, c1: rg.c1, r2: MAX_ROWS - 1, c2: rg.c2 });
    }
    return this.part(toNum(v));
  }
  member(name: string, a: Args): V {
    if (name === "count" || name === "countlarge") return this.rows ? this.base.rows : this.base.cols;
    if (name === "item") return this.dflt(a);
    // 나머지는 바탕 범위 그대로 (Rows.Hidden · Columns.AutoFit …)
    return this.base.member(name, a);
  }
  assign(name: string, a: Args, v: V): void {
    this.base.assign(name, a, v);
  }
  assignDflt(a: Args, v: V) {
    this.base.assignDflt(a, v);
  }
  each(): V[] {
    const n = this.rows ? Math.min(this.base.rows, extent(this.base.st.wb.sheets[this.base.s]).rows) : Math.min(this.base.cols, extent(this.base.st.wb.sheets[this.base.s]).cols);
    return Array.from({ length: n }, (_, i) => this.part(i + 1));
  }
}

class AreasObj extends Obj {
  readonly typeName = "Areas";
  constructor(private base: RangeObj) {
    super();
  }
  member(name: string, a: Args): V {
    if (name === "count") return 1;
    if (name === "item") return this.base;
    return super.member(name, a);
  }
  dflt(): V {
    return this.base;
  }
  each(): V[] {
    return [this.base];
  }
}

class CommentObj extends Obj {
  readonly typeName = "Comment";
  constructor(private cell: RangeObj) {
    super();
  }
  member(name: string, a: Args): V {
    const st = this.cell.st;
    const note = () => st.wb.sheets[this.cell.s].notes?.find((n) => n.row === this.cell.rg.r1 && n.col === this.cell.rg.c1);
    if (name === "text") {
      if (a.has(0, "text")) {
        const t = toStr(a.at(0, "text"));
        const s = this.cell.s;
        st.change((wb) => updateSheet(wb, s, (sh) => ({ ...sh, notes: sh.notes?.map((n) => (n.row === this.cell.rg.r1 && n.col === this.cell.rg.c1 ? { ...n, text: t } : n)), notesEdited: true })));
        return t;
      }
      return note()?.text ?? "";
    }
    if (name === "author") return note()?.author ?? "";
    if (name === "delete") {
      this.cell.member("clearcomments", new Args([]));
      return undefined;
    }
    if (name === "visible") return false;
    return super.member(name, a);
  }
  assign(name: string, _a: Args, v: V): void {
    if (name === "visible") return;
    super.assign(name, _a, v);
  }
}

class InteriorObj extends Obj {
  readonly typeName = "Interior";
  constructor(private r: RangeObj) {
    super();
  }
  member(name: string, a: Args): V {
    const fill = this.r.style()?.fill;
    switch (name) {
      case "color":
        return hexToVba(fill);
      case "colorindex": {
        if (!fill) return XL.xlnone;
        const i = PALETTE.indexOf(fill.replace("#", "").toUpperCase());
        return i >= 0 ? i + 1 : XL.xlnone;
      }
      case "pattern":
        return fill ? XL.xlsolid : XL.xlnone;
      case "themecolor":
      case "tintandshade":
      case "patterncolorindex":
        return 0;
    }
    return super.member(name, a);
  }
  assign(name: string, _a: Args, v: V): void {
    switch (name) {
      case "color": {
        const hex = vbaToHex(toNum(v));
        this.r.restyle((s) => ({ ...s, fill: hex }));
        return;
      }
      case "colorindex": {
        const n = toNum(v);
        const hex = n >= 1 && n <= 56 ? `#${PALETTE[n - 1]}` : undefined;
        this.r.restyle((s) => ({ ...s, fill: hex }));
        return;
      }
      case "pattern":
        if (toNum(v) === XL.xlnone) this.r.restyle((s) => ({ ...s, fill: undefined }));
        return;
      case "themecolor":
      case "tintandshade":
      case "patterncolorindex":
      case "patterncolor":
        return;
    }
    super.assign(name, _a, v);
  }
}

class FontObj extends Obj {
  readonly typeName = "Font";
  constructor(private r: RangeObj) {
    super();
  }
  member(name: string, a: Args): V {
    const f = this.r.style()?.font;
    switch (name) {
      case "bold":
        return !!f?.bold;
      case "italic":
        return !!f?.italic;
      case "underline":
        return f?.underline === "double" ? XL.xlunderlinestyledouble : f?.underline ? XL.xlunderlinestylesingle : XL.xlunderlinestylenone;
      case "strikethrough":
        return !!f?.strike;
      case "size":
        return f?.size ?? 11;
      case "name":
        return f?.name ?? "맑은 고딕";
      case "color":
        return hexToVba(f?.color ?? "#000000");
      case "colorindex": {
        const i = PALETTE.indexOf((f?.color ?? "#000000").replace("#", "").toUpperCase());
        return i >= 0 ? i + 1 : XL.xlautomatic;
      }
      case "superscript":
        return f?.vert === "superscript";
      case "subscript":
        return f?.vert === "subscript";
    }
    return super.member(name, a);
  }
  assign(name: string, _a: Args, v: V): void {
    const font = (patch: Partial<CellStyle["font"]>) => this.r.restyle((s) => ({ ...s, font: { ...s.font, ...patch } }));
    switch (name) {
      case "bold":
        return font({ bold: toBool(v) || undefined });
      case "italic":
        return font({ italic: toBool(v) || undefined });
      case "underline": {
        const n = scalar(v);
        const u = typeof n === "boolean" ? (n ? "single" : undefined) : toNum(n) === XL.xlunderlinestyledouble ? "double" : toNum(n) === XL.xlunderlinestylenone || toNum(n) === 0 ? undefined : "single";
        return font({ underline: u as "single" | "double" | undefined });
      }
      case "strikethrough":
        return font({ strike: toBool(v) || undefined });
      case "size":
        return font({ size: toNum(v) });
      case "name":
        return font({ name: toStr(v) });
      case "color":
        return font({ color: vbaToHex(toNum(v)) });
      case "colorindex": {
        const n = toNum(v);
        return font({ color: n >= 1 && n <= 56 ? `#${PALETTE[n - 1]}` : undefined });
      }
      case "superscript":
        return font({ vert: toBool(v) ? "superscript" : undefined });
      case "subscript":
        return font({ vert: toBool(v) ? "subscript" : undefined });
      case "themecolor":
      case "tintandshade":
        return;
    }
    super.assign(name, _a, v);
  }
}

/** Borders · Borders(xlEdgeTop) (0 이면 바깥 네 변) */
class BordersObj extends Obj {
  readonly typeName = "Borders";
  private style = "thin";
  private color = "#000000";
  constructor(
    private r: RangeObj,
    private which: number,
  ) {
    super();
  }
  dflt(a: Args): V {
    return new BordersObj(this.r, toNum(a.at(0)));
  }
  member(name: string, a: Args): V {
    if (name === "item") return this.dflt(a);
    if (name === "linestyle") {
      const e = this.edge(this.r.style());
      return e ? XL.xlcontinuous : XL.xlnone;
    }
    if (name === "weight") return XL.xlthin;
    if (name === "color") return hexToVba(this.edge(this.r.style())?.color ?? "#000000");
    if (name === "count") return 4;
    return super.member(name, a);
  }
  private edge(st?: CellStyle) {
    if (!st) return undefined;
    const k = this.which === XL.xledgetop ? "top" : this.which === XL.xledgebottom ? "bottom" : this.which === XL.xledgeleft ? "left" : this.which === XL.xledgeright ? "right" : "top";
    return st[k];
  }
  private apply(remove: boolean) {
    const edge = remove ? undefined : { style: this.style, color: this.color };
    const rg = this.r.rg;
    const s = this.r.s;
    const which = this.which;
    const sides: ("top" | "bottom" | "left" | "right")[] = which === XL.xledgetop ? ["top"] : which === XL.xledgebottom ? ["bottom"] : which === XL.xledgeleft ? ["left"] : which === XL.xledgeright ? ["right"] : ["top", "bottom", "left", "right"];
    this.r.st.change((wb) => {
      let book = wb;
      if (which === 0 || which === XL.xlinsidehorizontal || which === XL.xlinsidevertical) {
        // 모든 칸 테두리 (Borders 전체) · 안쪽 선
        const inner: ("top" | "bottom" | "left" | "right")[] = which === XL.xlinsidehorizontal ? ["bottom"] : which === XL.xlinsidevertical ? ["right"] : sides;
        return applyStyle(book, s, which === 0 ? rg : { ...rg, r2: which === XL.xlinsidehorizontal ? rg.r2 - 1 : rg.r2, c2: which === XL.xlinsidevertical ? rg.c2 - 1 : rg.c2 }, (st0) => {
          const st1 = { ...st0 };
          for (const k of inner) st1[k] = edge;
          return st1;
        });
      }
      const side = sides[0];
      const strip: Range = side === "top" ? { ...rg, r2: rg.r1 } : side === "bottom" ? { ...rg, r1: rg.r2 } : side === "left" ? { ...rg, c2: rg.c1 } : { ...rg, c1: rg.c2 };
      book = applyStyle(book, s, strip, (st0) => ({ ...st0, [side]: edge }));
      return book;
    });
  }
  assign(name: string, _a: Args, v: V): void {
    if (name === "linestyle") {
      const n = toNum(v);
      if (n === XL.xlnone || n === XL.xllinestylenone) return this.apply(true);
      this.style = n === XL.xldash ? "dashed" : n === XL.xldot ? "dotted" : n === XL.xldouble ? "double" : this.style;
      return this.apply(false);
    }
    if (name === "weight") {
      const n = toNum(v);
      this.style = n === XL.xlthick ? "thick" : n === XL.xlmedium ? "medium" : n === XL.xlhairline ? "hair" : "thin";
      return this.apply(false);
    }
    if (name === "color") {
      this.color = vbaToHex(toNum(v));
      return this.apply(false);
    }
    if (name === "colorindex") {
      const n = toNum(v);
      this.color = n >= 1 && n <= 56 ? `#${PALETTE[n - 1]}` : "#000000";
      return this.apply(false);
    }
    if (name === "themecolor" || name === "tintandshade") return;
    super.assign(name, _a, v);
  }
}

// ───────── Range 만들기 ─────────

/** Range("A1") · Range("A1", "C3") · Range(Cells(1,1), Cells(2,2)) · Range("이름") */
export function rangeFrom(st: ExcelState, sheetId: number, a: Args): RangeObj {
  const one = (v: V): RangeObj => {
    if (v instanceof RangeObj) return v;
    const text = toStr(v).trim();
    let sid = sheetId;
    let addr = text;
    const bang = text.lastIndexOf("!");
    if (bang > 0) {
      const name = text.slice(0, bang).replace(/^'|'$/g, "").replace(/''/g, "'");
      const k = st.wb.sheets.findIndex((s) => s.name.toLowerCase() === name.toLowerCase());
      if (k < 0) throw vbErr(1004);
      sid = st.wb.sheets[k].sheetId;
      addr = text.slice(bang + 1);
    }
    // 여러 영역은 첫 영역 (omnidoc 은 한 영역만)
    const first = addr.split(",")[0];
    const rg = parseAddress(first);
    if (rg) return new RangeObj(st, sid, rg);
    // 정의된 이름
    const s = st.sheetIndex(sid);
    const nm = st.wb.definedNames?.find((n) => n.name.toLowerCase() === first.toLowerCase() && (n.sheet === undefined || n.sheet === s));
    if (nm) return rangeFrom(st, sid, Args.of(nm.value.replace(/^=/, "")));
    throw vbErr(1004, `'${text}' 범위를 찾을 수 없습니다.`);
  };
  const a1 = one(a.at(0, "cell1"));
  if (!a.has(1, "cell2")) return a1;
  const b = one(a.at(1, "cell2"));
  return new RangeObj(st, a1.sheetId, { r1: Math.min(a1.rg.r1, b.rg.r1), c1: Math.min(a1.rg.c1, b.rg.c1), r2: Math.max(a1.rg.r2, b.rg.r2), c2: Math.max(a1.rg.c2, b.rg.c2) });
}

// ───────── Worksheet ─────────

export class SheetObj extends Obj {
  readonly typeName = "Worksheet";
  constructor(
    readonly st: ExcelState,
    readonly sheetId: number,
  ) {
    super();
  }
  get s() {
    return this.st.sheetIndex(this.sheetId);
  }
  private whole() {
    return new RangeObj(this.st, this.sheetId, { r1: 0, c1: 0, r2: MAX_ROWS - 1, c2: MAX_COLS - 1 });
  }
  member(name: string, a: Args): V {
    const st = this.st;
    switch (name) {
      case "name":
        return st.wb.sheets[this.s].name;
      case "codename":
        return st.wb.sheets[this.s].codeName ?? `Sheet${this.sheetId}`;
      case "index":
        return this.s + 1;
      case "range":
        return rangeFrom(st, this.sheetId, a);
      case "cells":
        return a.length ? this.whole().member("cells", a) : this.whole();
      case "rows":
      case "columns":
        return this.whole().member(name, a);
      case "usedrange": {
        const ext = extent(st.fresh().sheets[this.s]);
        const sheet = st.wb.sheets[this.s];
        let r1 = Infinity;
        let c1 = Infinity;
        for (const row of sheet.rows) for (const c of row.cells) {
          r1 = Math.min(r1, row.index);
          c1 = Math.min(c1, c.col);
        }
        if (!Number.isFinite(r1)) return new RangeObj(st, this.sheetId, { r1: 0, c1: 0, r2: 0, c2: 0 });
        return new RangeObj(st, this.sheetId, { r1, c1, r2: Math.max(r1, ext.rows - 1), c2: Math.max(c1, ext.cols - 1) });
      }
      case "activate":
      case "select":
        st.active = this.s;
        if (st.sel.s !== this.s) st.sel = { s: this.s, rg: { r1: 0, c1: 0, r2: 0, c2: 0 }, cell: { r: 0, c: 0 } };
        return undefined;
      case "visible":
        return st.wb.sheets[this.s].hidden ? XL.xlsheethidden : XL.xlsheetvisible;
      case "delete": {
        const s = this.s;
        if (st.wb.sheets.length <= 1) throw vbErr(1004, "마지막 시트는 지울 수 없습니다.");
        st.change((wb) => deleteSheet(wb, s));
        st.active = Math.min(st.active, st.wb.sheets.length - 1);
        if (st.sel.s >= st.wb.sheets.length) st.sel = { s: st.active, rg: { r1: 0, c1: 0, r2: 0, c2: 0 }, cell: { r: 0, c: 0 } };
        return true;
      }
      case "copy": {
        const s = this.s;
        const after = a.at(1, "after");
        const before = a.at(0, "before");
        const at = after instanceof SheetObj ? after.s + 1 : before instanceof SheetObj ? before.s : st.wb.sheets.length;
        st.change((wb) => copySheet(wb, s, at));
        st.active = at;
        return undefined;
      }
      case "move": {
        return undefined;
      }
      case "calculate":
        st.fresh();
        return undefined;
      case "protect": {
        const s = this.s;
        st.change((wb) => updateSheet(wb, s, (sh) => ({ ...sh, protection: sh.protection ?? {}, protectionEdited: true })));
        return undefined;
      }
      case "unprotect": {
        const s = this.s;
        st.change((wb) => updateSheet(wb, s, (sh) => ({ ...sh, protection: undefined, protectionEdited: true })));
        return undefined;
      }
      case "protectcontents":
        return !!st.wb.sheets[this.s].protection;
      case "parent":
        return new WorkbookObj(st);
      case "next":
        return this.s + 1 < st.wb.sheets.length ? new SheetObj(st, st.wb.sheets[this.s + 1].sheetId) : null;
      case "previous":
        return this.s > 0 ? new SheetObj(st, st.wb.sheets[this.s - 1].sheetId) : null;
      case "tab":
        return new TabObj(this);
      case "standardwidth":
        return st.wb.sheets[this.s].defaultColWidth;
      case "evaluate":
        return evaluateText(st, this.s, toStr(a.at(0)));
      case "application":
        return new AppObj(st);
      case "shapes":
      case "listobjects":
      case "pivottables":
      case "chartobjects":
      case "hyperlinks":
      case "comments":
        return new EmptyColl(name);
    }
    return super.member(name, a);
  }
  assign(name: string, a: Args, v: V): void {
    const st = this.st;
    if (name === "name") {
      const s = this.s;
      st.change((wb) => renameSheet(wb, s, toStr(v)));
      return;
    }
    if (name === "visible") {
      const s = this.s;
      const n = scalar(v);
      const hidden = typeof n === "boolean" ? !n : toNum(n) !== XL.xlsheetvisible;
      st.change((wb) => updateSheet(wb, s, (sh) => ({ ...sh, hidden: hidden || undefined })));
      return;
    }
    if (name === "standardwidth") {
      const s = this.s;
      st.change((wb) => updateSheet(wb, s, (sh) => ({ ...sh, defaultColWidth: toNum(v) })));
      return;
    }
    if (name === "enablecalculation" || name === "displaypagebreaks" || name === "scrollarea") return;
    super.assign(name, a, v);
  }
}

class TabObj extends Obj {
  readonly typeName = "Tab";
  constructor(private sh: SheetObj) {
    super();
  }
  member(name: string, a: Args): V {
    if (name === "color") return hexToVba(this.sh.st.wb.sheets[this.sh.s].tabColor);
    return super.member(name, a);
  }
  assign(name: string, a: Args, v: V): void {
    if (name === "color" || name === "colorindex") {
      const s = this.sh.s;
      const n = toNum(v);
      const hex = name === "colorindex" ? (n >= 1 && n <= 56 ? `#${PALETTE[n - 1]}` : undefined) : n === XL.xlnone || n < 0 ? undefined : vbaToHex(n);
      this.sh.st.change((wb) => updateSheet(wb, s, (sh) => ({ ...sh, tabColor: hex, tabColorEdited: true })));
      return;
    }
    super.assign(name, a, v);
  }
}

/** 지원하지 않는 컬렉션 (Shapes 등): 개수 0 */
class EmptyColl extends Obj {
  readonly typeName: string;
  constructor(name: string) {
    super();
    this.typeName = name.charAt(0).toUpperCase() + name.slice(1);
  }
  member(name: string, a: Args): V {
    if (name === "count") return 0;
    return super.member(name, a);
  }
  each(): V[] {
    return [];
  }
}

export class SheetsObj extends Obj {
  readonly typeName = "Sheets";
  constructor(private st: ExcelState) {
    super();
  }
  dflt(a: Args): V {
    const v = scalar(a.at(0));
    const st = this.st;
    if (typeof v === "string") {
      const k = st.wb.sheets.findIndex((s) => s.name.toLowerCase() === v.toLowerCase());
      if (k < 0) throw vbErr(9);
      return new SheetObj(st, st.wb.sheets[k].sheetId);
    }
    const i = Math.round(toNum(v)) - 1;
    if (i < 0 || i >= st.wb.sheets.length) throw vbErr(9);
    return new SheetObj(st, st.wb.sheets[i].sheetId);
  }
  member(name: string, a: Args): V {
    const st = this.st;
    switch (name) {
      case "count":
        return st.wb.sheets.length;
      case "item":
        return this.dflt(a);
      case "add": {
        const before = a.at(0, "before");
        const after = a.at(1, "after");
        const count = a.has(2, "count") ? toNum(a.at(2, "count")) : 1;
        let at = before instanceof SheetObj ? before.s : after instanceof SheetObj ? after.s + 1 : st.active;
        let last: SheetObj | null = null;
        for (let i = 0; i < count; i++) {
          st.change((wb) => addSheet(wb, at));
          last = new SheetObj(st, st.wb.sheets[at].sheetId);
          st.active = at;
          at++;
        }
        st.sel = { s: st.active, rg: { r1: 0, c1: 0, r2: 0, c2: 0 }, cell: { r: 0, c: 0 } };
        return last;
      }
      case "select":
        return undefined;
    }
    return super.member(name, a);
  }
  each(): V[] {
    return this.st.wb.sheets.map((s) => new SheetObj(this.st, s.sheetId));
  }
}

export class WorkbookObj extends Obj {
  readonly typeName = "Workbook";
  constructor(private st: ExcelState) {
    super();
  }
  member(name: string, a: Args): V {
    const st = this.st;
    switch (name) {
      case "worksheets":
      case "sheets": {
        const all = new SheetsObj(st);
        return a.length ? all.dflt(a) : all;
      }
      case "activesheet":
        return new SheetObj(st, st.wb.sheets[st.active].sheetId);
      case "name":
        return st.fileName;
      case "fullname":
        return st.fileName;
      case "path":
        return "";
      case "save":
      case "close":
      case "activate":
        return undefined;
      case "saved":
        return false;
      case "names":
        return new NamesObj(st);
      case "application":
        return new AppObj(st);
      case "worksheetfunction":
        return new WsFnObj(st, true);
    }
    return super.member(name, a);
  }
  assign(name: string, a: Args, v: V): void {
    if (name === "saved") return;
    super.assign(name, a, v);
  }
}

class NamesObj extends Obj {
  readonly typeName = "Names";
  constructor(private st: ExcelState) {
    super();
  }
  member(name: string, a: Args): V {
    const st = this.st;
    if (name === "count") return st.wb.definedNames?.length ?? 0;
    if (name === "add") {
      const nm = toStr(a.at(0, "name"));
      let refers = a.at(1, "refersto");
      if (refers instanceof RangeObj) refers = refers.address(true, true, true);
      const value = toStr(refers).replace(/^=/, "");
      st.change((wb) => ({ ...wb, definedNames: [...(wb.definedNames ?? []).filter((n) => n.name.toLowerCase() !== nm.toLowerCase()), { name: nm, value }] }));
      return undefined;
    }
    if (name === "item") return this.dflt(a);
    return super.member(name, a);
  }
  dflt(a: Args): V {
    const key = toStr(a.at(0));
    const nm = this.st.wb.definedNames?.find((n) => n.name.toLowerCase() === key.toLowerCase());
    if (!nm) throw vbErr(1004);
    return new NameObj(this.st, nm.name);
  }
}

class NameObj extends Obj {
  readonly typeName = "Name";
  constructor(
    private st: ExcelState,
    private name: string,
  ) {
    super();
  }
  member(name: string, a: Args): V {
    const nm = this.st.wb.definedNames?.find((n) => n.name === this.name);
    if (name === "name") return this.name;
    if (name === "refersto") return `=${nm?.value ?? ""}`;
    if (name === "referstorange") return rangeFrom(this.st, this.st.wb.sheets[this.st.active].sheetId, Args.of(nm?.value ?? ""));
    if (name === "delete") {
      this.st.change((wb) => ({ ...wb, definedNames: wb.definedNames?.filter((n) => n.name !== this.name) }));
      return undefined;
    }
    return super.member(name, a);
  }
}

/** 수식 글 계산 (Evaluate · [A1]) */
function evaluateText(st: ExcelState, s: number, text: string): V {
  const t = text.replace(/^=/, "");
  const rg = parseAddress(t);
  if (rg) return new RangeObj(st, st.wb.sheets[s].sheetId, rg);
  const wb = st.fresh();
  const v = evaluateVal(t, new Calc(wb), s, 0, 0);
  return valOut(v);
}

function valOut(v: ReturnType<typeof evaluateVal>): V {
  if (isMatrix(v)) {
    const rows = v.m.length;
    const cols = v.m[0]?.length ?? 0;
    if (rows === 1 && cols === 1) return fromScalar(v.m[0][0]);
    const arr = VbArray.make([
      [1, rows],
      [1, cols],
    ]);
    v.m.forEach((row, i) => row.forEach((x, j) => arr.set([i + 1, j + 1], fromScalar(x))));
    return arr;
  }
  return fromScalar(v);
}

/** WorksheetFunction.Sum(...) → 수식 엔진 */
export class WsFnObj extends Obj {
  readonly typeName = "WorksheetFunction";
  constructor(
    private st: ExcelState,
    /** WorksheetFunction 은 오류면 런타임 오류, Application.Sum 은 오류 값 */
    private strict: boolean,
  ) {
    super();
  }
  member(name: string, a: Args): V {
    const st = this.st;
    const lit = (v: V): string => {
      if (v === MISSING) return "";
      if (v instanceof RangeObj) return v.address(false, false, true);
      if (v instanceof VbArray) {
        const two = v.lb.length === 2;
        const rows = two ? v.ub[0] - v.lb[0] + 1 : 1;
        const cols = two ? v.ub[1] - v.lb[1] + 1 : v.ub[0] - v.lb[0] + 1;
        const out: string[] = [];
        for (let i = 0; i < rows; i++) {
          const row: string[] = [];
          for (let j = 0; j < cols; j++) row.push(lit(two ? v.get([v.lb[0] + i, v.lb[1] + j]) : v.get([v.lb[0] + j])) || "0");
          out.push(row.join(","));
        }
        return `{${out.join(";")}}`;
      }
      const x = scalar(v);
      if (typeof x === "number") return String(x);
      if (typeof x === "boolean") return x ? "TRUE" : "FALSE";
      if (x instanceof VbDate) return String(x.serial);
      if (x === undefined) return "";
      return `"${toStr(x).replace(/"/g, '""')}"`;
    };
    const formula = `${name.toUpperCase()}(${a.list.map(lit).join(",")})`;
    const wb = st.fresh();
    const v = valOut(evaluateVal(formula, new Calc(wb), st.active, 0, 0));
    if (v instanceof VbErrVal && this.strict) throw vbErr(1004, `WorksheetFunction 클래스의 ${name} 속성을 가져올 수 없습니다 (${v.code}).`);
    return v;
  }
}

// ───────── Application ─────────

export class AppObj extends Obj {
  readonly typeName = "Application";
  constructor(private st: ExcelState) {
    super();
  }
  member(name: string, a: Args): V {
    const st = this.st;
    const sheetId = () => st.wb.sheets[st.active].sheetId;
    switch (name) {
      case "activesheet":
        return new SheetObj(st, sheetId());
      case "activecell":
        return new RangeObj(st, st.wb.sheets[st.sel.s].sheetId, { r1: st.sel.cell.r, c1: st.sel.cell.c, r2: st.sel.cell.r, c2: st.sel.cell.c });
      case "selection":
        return new RangeObj(st, st.wb.sheets[st.sel.s].sheetId, st.sel.rg);
      case "activeworkbook":
      case "thisworkbook":
        return new WorkbookObj(st);
      case "workbooks": {
        const one = new WorkbooksObj(st);
        return a.length ? one.dflt() : one;
      }
      case "worksheets":
      case "sheets":
        return new WorkbookObj(st).member(name, a);
      case "range":
        return rangeFrom(st, sheetId(), a);
      case "cells":
      case "rows":
      case "columns":
        return new SheetObj(st, sheetId()).member(name, a);
      case "worksheetfunction":
        return new WsFnObj(st, true);
      case "screenupdating":
        return st.screenUpdating;
      case "displayalerts":
      case "enableevents":
      case "visible":
      case "interactive":
        return true;
      case "calculation":
        return st.wb.calcMode === "manual" ? XL.xlcalculationmanual : XL.xlcalculationautomatic;
      case "statusbar":
        return st.statusBar;
      case "username":
        return "omnidoc";
      case "version":
        return "16.0";
      case "name":
        return "Microsoft Excel";
      case "operatingsystem":
        return "Windows (64-bit)";
      case "calculate":
      case "calculatefull":
        st.fresh();
        return undefined;
      case "evaluate":
        return evaluateText(st, st.active, toStr(a.at(0)));
      case "run": {
        const macro = toStr(a.at(0, "macro"));
        return st.rt.runProc(macro.replace(/^.*!/, ""), a.list.slice(1));
      }
      case "inputbox": {
        const r = st.rt.ui_().inputbox(toStr(a.at(0, "prompt")), a.has(1, "title") ? toStr(a.at(1, "title")) : "입력", a.has(2, "default") ? toStr(a.at(2, "default")) : "");
        if (r === null) return false;
        const type = a.has(7, "type") ? toNum(a.at(7, "type")) : 2;
        if (type === 8) return rangeFrom(st, sheetId(), Args.of(r));
        if (type === 1) return Number(r);
        return r;
      }
      case "intersect": {
        const list = a.list.filter((x): x is RangeObj => x instanceof RangeObj);
        if (!list.length) return null;
        let rg = { ...list[0].rg };
        for (const x of list.slice(1)) {
          if (x.sheetId !== list[0].sheetId) return null;
          rg = { r1: Math.max(rg.r1, x.rg.r1), c1: Math.max(rg.c1, x.rg.c1), r2: Math.min(rg.r2, x.rg.r2), c2: Math.min(rg.c2, x.rg.c2) };
          if (rg.r1 > rg.r2 || rg.c1 > rg.c2) return null;
        }
        return new RangeObj(st, list[0].sheetId, rg);
      }
      case "union": {
        const list = a.list.filter((x): x is RangeObj => x instanceof RangeObj);
        if (!list.length) return null;
        const rg = list.reduce((acc, x) => ({ r1: Math.min(acc.r1, x.rg.r1), c1: Math.min(acc.c1, x.rg.c1), r2: Math.max(acc.r2, x.rg.r2), c2: Math.max(acc.c2, x.rg.c2) }), list[0].rg);
        return new RangeObj(st, list[0].sheetId, rg);
      }
      case "wait":
      case "ontime":
      case "volatile":
      case "onkey":
      case "goto":
        if (name === "goto" && a.at(0) instanceof RangeObj) (a.at(0) as RangeObj).member("select", new Args([]));
        return true;
      case "getopenfilename":
      case "getsaveasfilename":
        return false;
      case "cutcopymode":
        return false;
      case "application":
        return this;
      case "max":
      case "min":
      case "sum":
      case "average":
      case "count":
      case "counta":
      case "countif":
      case "sumif":
      case "vlookup":
      case "hlookup":
      case "match":
      case "index":
      case "round":
      case "roundup":
      case "rounddown":
      case "trim":
      case "text":
      case "large":
      case "small":
      case "transpose":
        return new WsFnObj(st, false).member(name, a);
    }
    return super.member(name, a);
  }
  assign(name: string, a: Args, v: V): void {
    const st = this.st;
    switch (name) {
      case "screenupdating":
        st.screenUpdating = toBool(v);
        return;
      case "statusbar": {
        const x = scalar(v);
        st.statusBar = x === false ? false : toStr(x);
        return;
      }
      case "calculation": {
        const n = toNum(v);
        st.change((wb) => ({ ...wb, calcMode: n === XL.xlcalculationmanual ? "manual" : n === XL.xlcalculationsemiautomatic ? "autoNoTable" : undefined, calcEdited: true }));
        return;
      }
      case "displayalerts":
      case "enableevents":
      case "cutcopymode":
      case "cursor":
      case "interactive":
      case "visible":
      case "displaystatusbar":
      case "askToUpdateLinks":
      case "displayformulabar":
      case "windowstate":
        return;
    }
    super.assign(name, a, v);
  }
}

class WorkbooksObj extends Obj {
  readonly typeName = "Workbooks";
  constructor(private st: ExcelState) {
    super();
  }
  dflt(): V {
    return new WorkbookObj(this.st);
  }
  member(name: string, a: Args): V {
    if (name === "count") return 1;
    if (name === "item") return this.dflt();
    if (name === "add" || name === "open") throw vbErr(1004, "omnidoc 매크로는 지금 통합 문서 안에서만 실행됩니다.");
    return super.member(name, a);
  }
  each(): V[] {
    return [new WorkbookObj(this.st)];
  }
}

/** 전역 이름 · 호출을 Excel 개체로 잇는 host */
export function excelHost(st: ExcelState): Host {
  const app = new AppObj(st);
  return {
    global(name) {
      switch (name) {
        case "application":
          return app;
        case "debug":
          return new DebugObj(st);
        case "true":
          return true;
      }
      if (name in XL) return XL[name];
      const v = (() => {
        try {
          return app.member(name, new Args([]));
        } catch {
          return MISSING;
        }
      })();
      if (v !== MISSING) return v;
      // 시트 코드 이름 (Sheet1)
      const doc = documentSheet(st, name);
      return doc ?? MISSING;
    },
    callGlobal(name, args) {
      if (["range", "cells", "rows", "columns", "worksheets", "sheets", "evaluate", "intersect", "union", "workbooks"].includes(name)) return app.member(name, args);
      const doc = documentSheet(st, name);
      if (doc) return doc.dflt(args);
      return MISSING;
    },
    format(v, fmt) {
      const x = scalar(v);
      if (typeof x === "string") {
        const n = Number(x);
        if (x.trim() !== "" && Number.isFinite(n)) return formatValue({ t: "number", v: n }, fmt, st.wb.date1904).text;
        if (/^[<>!@&]+$/.test(fmt)) return fmt.startsWith(">") ? x.toUpperCase() : fmt.startsWith("<") ? x.toLowerCase() : x;
        return formatValue({ t: "text", v: x }, fmt).text;
      }
      if (typeof x === "number") return formatValue({ t: "number", v: x }, fmt, st.wb.date1904).text;
      if (x instanceof VbDate) return formatValue({ t: "number", v: x.serial }, fmt, st.wb.date1904).text;
      if (typeof x === "boolean") return x ? "True" : "False";
      return toStr(x);
    },
    documentObject(module) {
      if (module.toLowerCase() === "thisworkbook") return new WorkbookObj(st);
      return documentSheet(st, module.toLowerCase());
    },
  };
}

function documentSheet(st: ExcelState, name: string): SheetObj | null {
  const n = name.toLowerCase();
  const byCode = st.wb.sheets.find((s) => s.codeName?.toLowerCase() === n);
  if (byCode) return new SheetObj(st, byCode.sheetId);
  const m = /^sheet(\d+)$/.exec(n);
  if (m && !st.wb.sheets.some((s) => s.codeName)) {
    const byId = st.wb.sheets.find((s) => s.sheetId === Number(m[1]));
    if (byId) return new SheetObj(st, byId.sheetId);
  }
  return null;
}

class DebugObj extends Obj {
  readonly typeName = "Debug";
  constructor(private st: ExcelState) {
    super();
  }
  member(name: string, a: Args): V {
    if (name === "print") {
      this.st.rt.ui_().print(a.list.map((v) => toStr(v)).join(" "));
      return undefined;
    }
    if (name === "assert") return undefined;
    return super.member(name, a);
  }
}
