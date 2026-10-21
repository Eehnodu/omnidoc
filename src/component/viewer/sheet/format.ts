/** 리본 서식 도우미: 테두리 · 소수 자리 · 숫자 모양 목록 */
import { CellStyle, Edge, Range, Workbook } from "../../../types/sheet";
import { applyStyle, extent, MAX_COLS, MAX_ROWS } from "./model";

export type BorderKind = "all" | "outside" | "inside" | "bottom" | "top" | "left" | "right" | "thickOutside" | "thickBottom" | "none";

const thinEdge: Edge = { style: "thin", color: "#000000" };
const mediumEdge: Edge = { style: "medium", color: "#000000" };

/** 범위에 테두리 (열 · 행 전체를 고르면 쓰는 칸까지만) */
export function applyBorders(wb: Workbook, s: number, input: Range, kind: BorderKind, line?: Edge): Workbook {
  const thin: Edge = line ?? thinEdge;
  const medium: Edge = line ?? mediumEdge;
  const ext = extent(wb.sheets[s]);
  const rg: Range = {
    ...input,
    r2: input.r2 >= MAX_ROWS - 1 ? Math.max(input.r1, ext.rows - 1) : input.r2,
    c2: input.c2 >= MAX_COLS - 1 ? Math.max(input.c1, ext.cols - 1) : input.c2,
  };
  const set = (r: Range, patch: Partial<Pick<CellStyle, "top" | "bottom" | "left" | "right">>, book: Workbook) => applyStyle(book, s, r, (st) => {
    const next = { ...st, ...patch };
    for (const k of ["top", "bottom", "left", "right"] as const) if (next[k] === undefined) delete next[k];
    return next;
  });
  const row = (r: number): Range => ({ ...rg, r1: r, r2: r });
  const col = (c: number): Range => ({ ...rg, c1: c, c2: c });
  switch (kind) {
    case "none":
      return set(rg, { top: undefined, bottom: undefined, left: undefined, right: undefined }, wb);
    case "all":
      return set(rg, { top: thin, bottom: thin, left: thin, right: thin }, wb);
    case "inside": {
      // 안쪽 선: 칸 사이 경계만
      let book = wb;
      if (rg.r2 > rg.r1) book = set({ ...rg, r2: rg.r2 - 1 }, { bottom: thin }, book);
      if (rg.r2 > rg.r1) book = set({ ...rg, r1: rg.r1 + 1 }, { top: thin }, book);
      if (rg.c2 > rg.c1) book = set({ ...rg, c2: rg.c2 - 1 }, { right: thin }, book);
      if (rg.c2 > rg.c1) book = set({ ...rg, c1: rg.c1 + 1 }, { left: thin }, book);
      return book;
    }
    case "bottom":
      return set(row(rg.r2), { bottom: thin }, wb);
    case "thickBottom":
      return set(row(rg.r2), { bottom: medium }, wb);
    case "top":
      return set(row(rg.r1), { top: thin }, wb);
    case "left":
      return set(col(rg.c1), { left: thin }, wb);
    case "right":
      return set(col(rg.c2), { right: thin }, wb);
    case "outside":
    case "thickOutside": {
      const e = kind === "outside" ? thin : medium;
      let book = set(row(rg.r1), { top: e }, wb);
      book = set(row(rg.r2), { bottom: e }, book);
      book = set(col(rg.c1), { left: e }, book);
      return set(col(rg.c2), { right: e }, book);
    }
  }
}

/** 소수 자리 늘리기(+1) · 줄이기(-1) */
export function changeDecimals(code: string, delta: 1 | -1): string {
  if (!code || code === "General") return delta > 0 ? "0.0" : "0";
  return code
    .split(";")
    .map((sec) => {
      // 따옴표 글 · [색] · \글자 밖의 첫 숫자 자리 묶음을 찾는다
      let i = 0;
      while (i < sec.length) {
        const ch = sec[i];
        if (ch === '"') {
          const end = sec.indexOf('"', i + 1);
          i = end < 0 ? sec.length : end + 1;
        } else if (ch === "[") {
          const end = sec.indexOf("]", i + 1);
          i = end < 0 ? sec.length : end + 1;
        } else if (ch === "\\" || ch === "_" || ch === "*") i += 2;
        else if (/[0#?]/.test(ch)) break;
        else i++;
      }
      if (i >= sec.length) return sec;
      let j = i;
      while (j < sec.length && /[0#?,.]/.test(sec[j])) j++;
      const run = sec.slice(i, j);
      const [whole, decimals = ""] = run.split(".");
      const hasDot = run.includes(".");
      let next: string;
      if (delta > 0) next = `${whole}.${decimals}0`;
      else next = !hasDot || decimals.length <= 1 ? whole : `${whole}.${decimals.slice(0, -1)}`;
      return sec.slice(0, i) + next + sec.slice(j);
    })
    .join(";");
}

/** 리본 숫자 모양 목록 */
export const NUMBER_FORMATS: { label: string; code: string }[] = [
  { label: "일반", code: "General" },
  { label: "숫자", code: "#,##0" },
  { label: "숫자 (소수 2자리)", code: "#,##0.00" },
  { label: "통화 (₩)", code: '"₩"#,##0' },
  { label: "회계", code: '_-"₩"* #,##0_-;\\-"₩"* #,##0_-;_-"₩"* "-"_-;_-@_-' },
  { label: "백분율", code: "0%" },
  { label: "백분율 (소수 2자리)", code: "0.00%" },
  { label: "간단한 날짜", code: "yyyy-mm-dd" },
  { label: "자세한 날짜", code: 'yyyy"년" m"월" d"일" dddd' },
  { label: "시간", code: "h:mm:ss" },
  { label: "지수", code: "0.00E+00" },
  { label: "분수", code: "# ?/?" },
  { label: "텍스트", code: "@" },
];

export const SHEET_FONTS = ["맑은 고딕", "굴림", "돋움", "바탕", "궁서", "나눔고딕", "Calibri", "Arial", "Times New Roman", "Consolas"];
export const SHEET_SIZES = [8, 9, 10, 11, 12, 14, 16, 18, 20, 22, 24, 26, 28, 36, 48, 72];

// ───────── 셀 스타일 (Excel 기본 셀 스타일을 직접 서식으로) ─────────

const ACCENTS = ["#4472C4", "#ED7D31", "#A5A5A5", "#FFC000", "#5B9BD5", "#70AD47"];
const mix = (hex: string, t: number) => {
  const n = parseInt(hex.slice(1), 16);
  return "#" + [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => Math.round(v + (255 - v) * t).toString(16).padStart(2, "0")).join("").toUpperCase();
};
const edge = (color: string, style = "thin"): Edge => ({ style, color });
type Patch = (st: CellStyle) => CellStyle;
const font = (st: CellStyle, f: Partial<CellStyle["font"]>) => ({ ...st.font, ...f });

export interface CellStyleItem {
  group: string;
  label: string;
  /** 미리보기 색 */
  fill?: string;
  color?: string;
  apply: Patch;
}

export function cellStyles(theme?: string[]): CellStyleItem[] {
  const acc = theme && theme.length >= 10 ? theme.slice(4, 10).map((c, i) => c || ACCENTS[i]) : ACCENTS;
  const items: CellStyleItem[] = [
    { group: "좋음, 나쁨 및 보통", label: "표준", apply: (st) => ({ ...st, fill: undefined, font: { ...st.font, bold: undefined, italic: undefined, color: undefined }, top: undefined, bottom: undefined, left: undefined, right: undefined }) },
    { group: "좋음, 나쁨 및 보통", label: "좋음", fill: "#C6EFCE", color: "#006100", apply: (st) => ({ ...st, fill: "#C6EFCE", font: font(st, { color: "#006100" }) }) },
    { group: "좋음, 나쁨 및 보통", label: "나쁨", fill: "#FFC7CE", color: "#9C0006", apply: (st) => ({ ...st, fill: "#FFC7CE", font: font(st, { color: "#9C0006" }) }) },
    { group: "좋음, 나쁨 및 보통", label: "보통", fill: "#FFEB9C", color: "#9C5700", apply: (st) => ({ ...st, fill: "#FFEB9C", font: font(st, { color: "#9C5700" }) }) },
    { group: "데이터 및 모델", label: "계산", fill: "#F2F2F2", color: "#FA7D00", apply: (st) => ({ ...st, fill: "#F2F2F2", font: font(st, { color: "#FA7D00", bold: true }), top: edge("#7F7F7F"), bottom: edge("#7F7F7F"), left: edge("#7F7F7F"), right: edge("#7F7F7F") }) },
    { group: "데이터 및 모델", label: "입력", fill: "#FFCC99", color: "#3F3F76", apply: (st) => ({ ...st, fill: "#FFCC99", font: font(st, { color: "#3F3F76" }), top: edge("#7F7F7F"), bottom: edge("#7F7F7F"), left: edge("#7F7F7F"), right: edge("#7F7F7F") }) },
    { group: "데이터 및 모델", label: "출력", fill: "#F2F2F2", color: "#3F3F3F", apply: (st) => ({ ...st, fill: "#F2F2F2", font: font(st, { color: "#3F3F3F", bold: true }), top: edge("#3F3F3F"), bottom: edge("#3F3F3F"), left: edge("#3F3F3F"), right: edge("#3F3F3F") }) },
    { group: "데이터 및 모델", label: "확인용 셀", fill: "#A5A5A5", color: "#FFFFFF", apply: (st) => ({ ...st, fill: "#A5A5A5", font: font(st, { color: "#FFFFFF", bold: true }), top: edge("#3F3F3F", "double"), bottom: edge("#3F3F3F", "double"), left: edge("#3F3F3F", "double"), right: edge("#3F3F3F", "double") }) },
    { group: "데이터 및 모델", label: "연결된 셀", color: "#FA7D00", apply: (st) => ({ ...st, font: font(st, { color: "#FA7D00" }), bottom: edge("#FF8001", "double") }) },
    { group: "데이터 및 모델", label: "메모", fill: "#FFFFCC", apply: (st) => ({ ...st, fill: "#FFFFCC", top: edge("#B2B2B2"), bottom: edge("#B2B2B2"), left: edge("#B2B2B2"), right: edge("#B2B2B2") }) },
    { group: "데이터 및 모델", label: "경고문", color: "#FF0000", apply: (st) => ({ ...st, font: font(st, { color: "#FF0000" }) }) },
    { group: "데이터 및 모델", label: "설명 텍스트", color: "#7F7F7F", apply: (st) => ({ ...st, font: font(st, { color: "#7F7F7F", italic: true }) }) },
    { group: "제목 및 머리글", label: "제목", color: "#44546A", apply: (st) => ({ ...st, font: font(st, { color: "#44546A", bold: true, size: 18 }) }) },
    { group: "제목 및 머리글", label: "제목 1", color: "#44546A", apply: (st) => ({ ...st, font: font(st, { color: "#44546A", bold: true, size: 15 }), bottom: edge(acc[0], "thick") }) },
    { group: "제목 및 머리글", label: "제목 2", color: "#44546A", apply: (st) => ({ ...st, font: font(st, { color: "#44546A", bold: true, size: 13 }), bottom: edge(mix(acc[0], 0.5), "thick") }) },
    { group: "제목 및 머리글", label: "제목 3", color: "#44546A", apply: (st) => ({ ...st, font: font(st, { color: "#44546A", bold: true, size: 11 }), bottom: edge(mix(acc[0], 0.6), "medium") }) },
    { group: "제목 및 머리글", label: "제목 4", color: "#44546A", apply: (st) => ({ ...st, font: font(st, { color: "#44546A", bold: true }) }) },
    { group: "제목 및 머리글", label: "요약", apply: (st) => ({ ...st, font: font(st, { bold: true }), top: edge(acc[0]), bottom: edge(acc[0], "double") }) },
  ];
  acc.forEach((a, i) => {
    items.push({ group: "테마 셀 스타일", label: `20% - 강조색${i + 1}`, fill: mix(a, 0.8), apply: (st) => ({ ...st, fill: mix(a, 0.8) }) });
    items.push({ group: "테마 셀 스타일", label: `40% - 강조색${i + 1}`, fill: mix(a, 0.6), apply: (st) => ({ ...st, fill: mix(a, 0.6) }) });
    items.push({ group: "테마 셀 스타일", label: `60% - 강조색${i + 1}`, fill: mix(a, 0.4), color: "#FFFFFF", apply: (st) => ({ ...st, fill: mix(a, 0.4), font: font(st, { color: "#FFFFFF" }) }) });
    items.push({ group: "테마 셀 스타일", label: `강조색${i + 1}`, fill: a, color: "#FFFFFF", apply: (st) => ({ ...st, fill: a, font: font(st, { color: "#FFFFFF" }) }) });
  });
  items.push(
    { group: "숫자 서식", label: "쉼표", apply: (st) => ({ ...st, numFmt: '_-* #,##0.00_-;\-* #,##0.00_-;_-* "-"??_-;_-@_-' }) },
    { group: "숫자 서식", label: "쉼표 [0]", apply: (st) => ({ ...st, numFmt: '_-* #,##0_-;\-* #,##0_-;_-* "-"_-;_-@_-' }) },
    { group: "숫자 서식", label: "통화", apply: (st) => ({ ...st, numFmt: '_-"₩"* #,##0.00_-;\-"₩"* #,##0.00_-;_-"₩"* "-"??_-;_-@_-' }) },
    { group: "숫자 서식", label: "통화 [0]", apply: (st) => ({ ...st, numFmt: '_-"₩"* #,##0_-;\-"₩"* #,##0_-;_-"₩"* "-"_-;_-@_-' }) },
    { group: "숫자 서식", label: "백분율", apply: (st) => ({ ...st, numFmt: "0%" }) },
  );
  return items;
}
