/** 인쇄 쪽 나누기: 용지 · 여백 · 배율 · 인쇄 영역 · 인쇄 제목 · 수동 페이지 나누기로 쪽마다 행 · 열 범위를 정한다 */
import { PageSetup, Range, Sheet, Workbook } from "../../../types/sheet";
import { colIndex } from "./formula/parse";
import { colPx, digitWidth, extent, rowPx } from "./model";
import { printName } from "./editing";

export const PAPER_SIZES: Record<number, { w: number; h: number; css: string }> = {
  9: { w: 8.27, h: 11.69, css: "A4" },
  8: { w: 11.69, h: 16.54, css: "A3" },
  11: { w: 5.83, h: 8.27, css: "A5" },
  13: { w: 7.17, h: 10.12, css: "B5" },
  1: { w: 8.5, h: 11, css: "letter" },
  5: { w: 8.5, h: 14, css: "legal" },
};

export const DEFAULT_MARGINS: [number, number, number, number, number, number] = [0.7, 0.7, 0.75, 0.75, 0.3, 0.3];

export interface PrintPage {
  /** 쪽 번호 (1부터, 첫 페이지 번호 반영 전) */
  n: number;
  rows: [number, number];
  cols: [number, number];
}

export interface PageLayout {
  /** 용지 (인치, 방향 반영) */
  paperW: number;
  paperH: number;
  css: string;
  landscape: boolean;
  margins: [number, number, number, number, number, number];
  /** 배율 (1 = 100%) */
  scale: number;
  area: Range;
  titleRows: [number, number] | null;
  titleCols: [number, number] | null;
  /** 세로 · 가로 띠 (쪽 경계): 행 범위 · 열 범위 */
  rowBands: [number, number][];
  colBands: [number, number][];
  /** 띠 시작이 수동 나누기인지 */
  manualRow: Set<number>;
  manualCol: Set<number>;
  pages: PrintPage[];
  page: PageSetup;
}

/** 인쇄 영역들: 쉼표로 여럿을 정하면 영역마다 새 쪽에서 시작한다 (Excel 처럼). 정하지 않았으면 쓰는 범위 하나 */
export function printAreas(wb: Workbook, s: number): Range[] {
  const out: Range[] = [];
  for (const text of printName(wb, s, "Print_Area").split(",")) {
    const m = /^([A-Z]+)(\d+)(?::([A-Z]+)(\d+))?$/.exec(text.trim());
    if (!m) continue;
    const r1 = Number(m[2]) - 1;
    const c1 = colIndex(m[1]);
    out.push({ r1, c1, r2: m[4] ? Number(m[4]) - 1 : r1, c2: m[3] ? colIndex(m[3]) : c1 });
  }
  if (out.length) return out;
  const used = printArea(wb, s);
  return used ? [used] : [];
}

/** 첫 인쇄 영역 (없으면 쓰는 범위) */
export function printArea(wb: Workbook, s: number): Range | null {
  const sheet = wb.sheets[s];
  const text = printName(wb, s, "Print_Area").split(",")[0] ?? "";
  const m = /^([A-Z]+)(\d+)(?::([A-Z]+)(\d+))?$/.exec(text.trim());
  if (m) {
    const r1 = Number(m[2]) - 1;
    const c1 = colIndex(m[1]);
    return { r1, c1, r2: m[4] ? Number(m[4]) - 1 : r1, c2: m[3] ? colIndex(m[3]) : c1 };
  }
  const ext = extent(sheet);
  let rows = ext.rows;
  let cols = ext.cols;
  // 칸 밖에 놓인 차트 · 그림 · 도형도 인쇄 범위에 든다 (Excel 처럼)
  const mdw = digitWidth(wb.defaultFont);
  const reach = (from: number, off: number, len: number, size: (i: number) => number) => {
    let i = from;
    for (let left = off + len; left > 0 && i < from + 5000; i++) left -= size(i);
    return i;
  };
  for (const p of sheet.pictures ?? []) {
    if (p.opaque) continue;
    cols = Math.max(cols, p.to ? p.to[0] + (p.to[1] > 0 ? 1 : 0) : reach(p.from[0], p.from[1], p.size?.[0] ?? 100, (c) => colPx(sheet, c, mdw)));
    rows = Math.max(rows, p.to ? p.to[2] + (p.to[3] > 0 ? 1 : 0) : reach(p.from[2], p.from[3], p.size?.[1] ?? 100, (r) => rowPx(sheet, r)));
  }
  if (!rows || !cols) return null;
  return { r1: 0, c1: 0, r2: rows - 1, c2: cols - 1 };
}

/** 인쇄 제목: "1:3" (행) · "A:B" (열), 둘 다면 쉼표로 */
export function printTitles(wb: Workbook, s: number): { rows: [number, number] | null; cols: [number, number] | null } {
  let rows: [number, number] | null = null;
  let cols: [number, number] | null = null;
  for (const part of printName(wb, s, "Print_Titles").split(",")) {
    const r = /^(\d+):(\d+)$/.exec(part);
    const c = /^([A-Z]+):([A-Z]+)$/.exec(part);
    if (r) rows = [Number(r[1]) - 1, Number(r[2]) - 1];
    if (c) cols = [colIndex(c[1]), colIndex(c[2])];
  }
  return { rows, cols };
}

/** 크기 목록을 쓸 수 있는 길이로 띠를 나눈다 (수동 나누기는 그 자리에서 새 띠) */
function bands(from: number, to: number, size: (i: number) => number, usable: number, breaks: Set<number>): [number, number][] {
  const out: [number, number][] = [];
  let start = from;
  let used = 0;
  for (let i = from; i <= to; i++) {
    const s = size(i);
    // 맞추기 배율은 나눗셈이라 끝자리가 어긋날 수 있다 — 반 픽셀은 봐준다 (한 쪽에 맞췄는데 마지막 열만 넘어가지 않게)
    if (i > start && (breaks.has(i) || (used + s > usable + 0.5 && used > 0))) {
      out.push([start, i - 1]);
      start = i;
      used = 0;
    }
    used += s;
  }
  out.push([start, to]);
  return out;
}

export function layoutPages(wb: Workbook, s: number): PageLayout | null {
  const sheet: Sheet = wb.sheets[s];
  const area = printArea(wb, s);
  if (!area) return null;
  const page = sheet.page ?? {};
  const paper = PAPER_SIZES[page.paper ?? 9] ?? PAPER_SIZES[9];
  const landscape = page.orientation === "landscape";
  const paperW = landscape ? paper.h : paper.w;
  const paperH = landscape ? paper.w : paper.h;
  const margins = page.margins ?? DEFAULT_MARGINS;
  const mdw = digitWidth(wb.defaultFont);
  const t = printTitles(wb, s);
  const colW = (c: number) => colPx(sheet, c, mdw);
  const rowH = (r: number) => rowPx(sheet, r);
  const sum = (a: number, b: number, f: (i: number) => number) => {
    let x = 0;
    for (let i = a; i <= b; i++) x += f(i);
    return x;
  };
  const titleH = t.rows ? sum(t.rows[0], t.rows[1], rowH) : 0;
  const titleW = t.cols ? sum(t.cols[0], t.cols[1], colW) : 0;
  const headings = page.headings ? { w: 32, h: 18 } : { w: 0, h: 0 };
  const usableW = (paperW - margins[0] - margins[1]) * 96;
  const usableH = (paperH - margins[2] - margins[3]) * 96;
  let scale = 1;
  if (page.fit) {
    // 한 페이지에 맞추기: 너비 · 높이 쪽 수 안에 들어가는 가장 큰 배율 (10% ~ 100%)
    // 인쇄 영역이 여럿이면 가장 큰 영역이 들어가게
    const areas = printAreas(wb, s);
    const totalW = Math.max(...areas.map((a) => sum(a.c1, a.c2, colW))) + headings.w;
    const totalH = Math.max(...areas.map((a) => sum(a.r1, a.r2, rowH))) + headings.h;
    const fw = page.fitWidth ?? 1;
    const fh = page.fitHeight ?? 1;
    const sw = fw ? (usableW * fw) / Math.max(1, totalW + titleW * (fw - 1)) : 1;
    const sh = fh ? (usableH * fh) / Math.max(1, totalH + titleH * (fh - 1)) : 1;
    scale = Math.max(0.1, Math.min(1, sw, sh));
  } else if (page.scale) scale = Math.max(0.1, Math.min(4, page.scale / 100));
  const manualRow = new Set((sheet.rowBreaks ?? []).filter((b) => b > area.r1 && b <= area.r2));
  const manualCol = new Set((sheet.colBreaks ?? []).filter((b) => b > area.c1 && b <= area.c2));
  // 맞추기일 때는 수동 나누기만 쓰고 배율로 줄인다 (Excel 처럼 자동 나누기는 배율 뒤 크기로)
  const rowBands = bands(area.r1, area.r2, rowH, usableH / scale - titleH - headings.h, manualRow);
  const colBands = bands(area.c1, area.c2, colW, usableW / scale - titleW - headings.w, manualCol);
  const pages: PrintPage[] = [];
  let n = 1;
  const add = (rbs: [number, number][], cbs: [number, number][]) => {
    if (page.overThenDown) {
      for (const rb of rbs) for (const cb of cbs) pages.push({ n: n++, rows: rb, cols: cb });
    } else {
      for (const cb of cbs) for (const rb of rbs) pages.push({ n: n++, rows: rb, cols: cb });
    }
  };
  add(rowBands, colBands);
  // 인쇄 영역이 여럿이면 나머지 영역도 같은 배율로 새 쪽에 잇는다
  for (const more of printAreas(wb, s).slice(1)) {
    const mr = new Set((sheet.rowBreaks ?? []).filter((b) => b > more.r1 && b <= more.r2));
    const mc = new Set((sheet.colBreaks ?? []).filter((b) => b > more.c1 && b <= more.c2));
    add(bands(more.r1, more.r2, rowH, usableH / scale - titleH - headings.h, mr), bands(more.c1, more.c2, colW, usableW / scale - titleW - headings.w, mc));
  }
  return { paperW, paperH, css: paper.css, landscape, margins, scale, area, titleRows: t.rows, titleCols: t.cols, rowBands, colBands, manualRow, manualCol, pages, page };
}

// ───────── 머리글 · 바닥글 ─────────

export interface HfRun {
  text: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  size?: number;
  font?: string;
  color?: string;
}

export interface HfContext {
  page: number;
  pages: number;
  sheet: string;
  file: string;
  path: string;
  date: Date;
}

/** Excel 머리글 · 바닥글 코드 → 왼쪽 · 가운데 · 오른쪽 글 조각 */
export function parseHeaderFooter(code: string | undefined, ctx: HfContext): { left: HfRun[]; center: HfRun[]; right: HfRun[] } {
  const out = { left: [] as HfRun[], center: [] as HfRun[], right: [] as HfRun[] };
  if (!code) return out;
  let section: "left" | "center" | "right" = "center";
  let fmt: Omit<HfRun, "text"> = {};
  let buf = "";
  const flush = () => {
    if (buf) out[section].push({ text: buf, ...fmt });
    buf = "";
  };
  for (let i = 0; i < code.length; i++) {
    const ch = code[i];
    if (ch !== "&") {
      buf += ch;
      continue;
    }
    const nx = code[i + 1];
    if (nx === undefined) break;
    i++;
    switch (nx) {
      case "&":
        buf += "&";
        break;
      case "L":
      case "C":
      case "R":
        flush();
        section = nx === "L" ? "left" : nx === "C" ? "center" : "right";
        break;
      case "P": {
        // &P+3 · &P-1
        const m = /^([+-]\d+)/.exec(code.slice(i + 1));
        buf += String(ctx.page + (m ? Number(m[1]) : 0));
        if (m) i += m[1].length;
        break;
      }
      case "N":
        buf += String(ctx.pages);
        break;
      case "D":
        buf += ctx.date.toLocaleDateString("ko-KR");
        break;
      case "T":
        buf += ctx.date.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" });
        break;
      case "F":
        buf += ctx.file;
        break;
      case "A":
        buf += ctx.sheet;
        break;
      case "Z":
        buf += ctx.path;
        break;
      case "B":
      case "I":
      case "U":
      case "S":
        flush();
        if (nx === "B") fmt = { ...fmt, bold: !fmt.bold };
        if (nx === "I") fmt = { ...fmt, italic: !fmt.italic };
        if (nx === "U") fmt = { ...fmt, underline: !fmt.underline };
        if (nx === "S") fmt = { ...fmt, strike: !fmt.strike };
        break;
      case "E":
        flush();
        fmt = { ...fmt, underline: !fmt.underline };
        break;
      case '"': {
        // &"글꼴,스타일"
        const end = code.indexOf('"', i + 1);
        if (end < 0) break;
        flush();
        const [font, styleName] = code.slice(i + 1, end).split(",");
        fmt = { ...fmt, font: font && font !== "-" ? font : fmt.font, bold: /bold|굵게/i.test(styleName ?? "") || undefined, italic: /italic|기울임/i.test(styleName ?? "") || undefined };
        i = end;
        break;
      }
      case "K": {
        const hex = code.slice(i + 1, i + 7);
        if (/^[0-9A-Fa-f]{6}$/.test(hex)) {
          flush();
          fmt = { ...fmt, color: `#${hex}` };
          i += 6;
        }
        break;
      }
      case "G":
        // 그림 (표시하지 않음)
        break;
      default:
        if (/\d/.test(nx)) {
          const m = /^\d+/.exec(code.slice(i));
          if (m) {
            flush();
            fmt = { ...fmt, size: Number(m[0]) };
            i += m[0].length - 1;
          }
        } else buf += nx;
    }
  }
  flush();
  return out;
}

/** 구역 글들 → Excel 코드 (&L…&C…&R…) */
export function joinHeaderFooter(left: string, center: string, right: string): string | undefined {
  let out = "";
  if (left) out += `&L${left}`;
  if (center) out += `&C${center}`;
  if (right) out += `&R${right}`;
  return out || undefined;
}

/** Excel 코드 → 구역별 코드 글 (편집 칸용, 코드는 그대로) */
export function splitHeaderFooter(code: string | undefined): { left: string; center: string; right: string } {
  const out = { left: "", center: "", right: "" };
  if (!code) return out;
  let section: keyof typeof out = "center";
  for (let i = 0; i < code.length; i++) {
    if (code[i] === "&" && "LCR".includes(code[i + 1] ?? "")) {
      section = code[i + 1] === "L" ? "left" : code[i + 1] === "C" ? "center" : "right";
      i++;
      continue;
    }
    if (code[i] === "&" && code[i + 1] === "&") {
      out[section] += "&&";
      i++;
      continue;
    }
    out[section] += code[i];
  }
  return out;
}

/** 미리 만든 머리글 · 바닥글 (Excel 목록처럼) */
export const HF_PRESETS: { label: string; code: string }[] = [
  { label: "(없음)", code: "" },
  { label: "1 페이지", code: "&C&P 페이지" },
  { label: "1/?페이지", code: "&C&P/&N페이지" },
  { label: "시트 이름", code: "&C&A" },
  { label: "파일 이름", code: "&C&F" },
  { label: "시트 이름, 1 페이지", code: "&L&A&R&P 페이지" },
  { label: "파일 이름, 1 페이지", code: "&L&F&R&P 페이지" },
  { label: "날짜, 1 페이지", code: "&L&D&R&P 페이지" },
  { label: "기밀, 날짜, 1 페이지", code: "&L기밀&C&D&R&P 페이지" },
];
