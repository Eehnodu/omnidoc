// src-tauri/src/model.rs 의 직렬화 형태와 맞춘다. 길이 단위는 HWPUNIT (1/7200 인치).

export interface FlowDocument {
  sections: Section[];
  charStyles: Record<number, CharStyle>;
  paraStyles: Record<number, ParaStyle>;
  borderFills: Record<number, BorderFill>;
  /** 이미지 id → data URL */
  images: Record<string, string>;
  /** 작성자가 복사를 막아 둔 문서 (배포용) */
  copyProtected: boolean;
  /** 저장에 쓸 원본 패키지 번호 (Rust 보관소). 없으면 원본 보존 저장을 못 한다. */
  source?: number;
  /** 기본 탭 간격 (HWPUNIT, 없으면 한글 기본 40pt) */
  defaultTab?: number;
  /** 본문 각주 번호 뒤 글자 (없으면 한글처럼 ")") */
  noteSuffix?: string;
}

/** 원본 파일 안 XML 조각 위치. part 0 = header.xml, 1.. = 구역 */
export interface Src {
  part: number;
  start: number;
  end: number;
}

export interface Section {
  page: Page;
  paragraphs: Paragraph[];
  headers: HeaderFooter[];
  footers: HeaderFooter[];
  pageNumber: PageNumber | null;
  /** 다단 (한 단이면 null) */
  columns: { count: number; gap: number } | null;
  /** 본문 문단 목록의 원본 위치 */
  list?: Src;
  /** 바탕쪽 · 쪽 테두리/배경 · 첫 쪽 감추기 (보기 전용) */
  decor?: PageDecor;
  /** 앞 구역 마지막 쪽에 이어서 시작한다 (Word "구역 나누기(이어서)") */
  continuous?: boolean;
  /** 구역 중간에서 단 설정이 바뀌는 문단과 그 뒤 다단 (null이면 한 단) */
  columnChanges?: { paragraph: number; columns: { count: number; gap: number } | null }[];
}

export interface PageDecor {
  masterPages: MasterPage[];
  borders: PageBorder[];
  first: {
    header: boolean;
    footer: boolean;
    masterPage: boolean;
    pageNumber: boolean;
    border: ShowOn;
    fill: ShowOn;
  };
}

export type ShowOn = "all" | "hideFirst" | "firstOnly";

export interface MasterPage {
  apply: "both" | "even" | "odd" | "last" | { page: number };
  paragraphs: Paragraph[];
  /** 글 영역 크기 (0이면 본문 크기) */
  width: number;
  height: number;
  /** 양쪽용과 겹쳐 함께 찍는다 */
  duplicate: boolean;
  /** 본문 앞에 그린다 */
  front: boolean;
}

export interface PageBorder {
  apply: "both" | "even" | "odd";
  borderFill: number;
  /** 위치 기준이 종이(true) · 본문(false) */
  fromPaper: boolean;
  headerInside: boolean;
  footerInside: boolean;
  fillArea: "paper" | "page" | "border";
  /** 왼쪽 · 오른쪽 · 위 · 아래 */
  offset: [number, number, number, number];
}

export interface HeaderFooter {
  /** first: 구역 첫 쪽에만 (Word "첫 페이지를 다르게") */
  apply: "both" | "even" | "odd" | "first";
  paragraphs: Paragraph[];
  vAlign: Cell["vAlign"];
  /** 문단 목록의 원본 위치 */
  list?: Src;
}

export type NumberFormat =
  | "digit"
  | "circledDigit"
  | "romanUpper"
  | "romanLower"
  | "latinUpper"
  | "latinLower"
  | "circledLatinUpper"
  | "circledLatinLower"
  | "hangul"
  | "circledHangul"
  | "hangulJamo"
  | "circledHangulJamo"
  | "hangulNumber"
  | "hanjaNumber"
  | "circledHanjaNumber";

export interface PageNumber {
  position:
    | "topLeft"
    | "topCenter"
    | "topRight"
    | "bottomLeft"
    | "bottomCenter"
    | "bottomRight"
    | "outsideTop"
    | "outsideBottom"
    | "insideTop"
    | "insideBottom";
  format: NumberFormat;
  prefix: string;
  suffix: string;
}

export interface Page {
  width: number;
  height: number;
  margin: { top: number; bottom: number; left: number; right: number; header: number; footer: number };
}

export interface Paragraph {
  style: number;
  charStyle: number;
  pageBreak: boolean;
  inlines: Inline[];
  /** 이 문단이 놓인 쪽부터 쪽 번호를 이 값으로 새로 시작 */
  pageNumberReset?: number;
  /** 이 문단이 놓인 쪽에서 감출 것들 */
  hide?: { header: boolean; footer: boolean; pageNumber: boolean };
  /** 문단 번호 · 개요 번호 글자 */
  marker?: string;
  /** 원본 XML 위치 (저장할 때 고치지 않은 부분을 옮겨 쓴다) */
  src?: Src;
  /** 편집으로 내용이 바뀌었다 (저장할 때 새로 쓴다) */
  dirty?: boolean;
}

export type Inline =
  | { type: "text"; style: number; text: string; link?: string; /** 형광펜 색 */ mark?: string }
  | { type: "tab"; style: number }
  | { type: "lineBreak" }
  | ({ type: "table" } & Table)
  | ({ type: "shape" } & Shape)
  | {
      type: "autoNumber";
      style: number;
      kind: "page" | "footnote" | "endnote" | "picture" | "table" | "equation";
      format: NumberFormat;
      number: number;
      /** 번호 앞뒤 문자 (예: 각주 "1)"의 ")") */
      prefix: string;
      suffix: string;
      src?: Src;
    }
  | { type: "note"; style: number; endnote: boolean; paragraphs: Paragraph[]; src?: Src; list?: Src }
  | ({ type: "equation" } & Equation)
  /** 그리지 않는 원본 조각 (구역 정의 · 머리말 컨트롤 · 필드 등). 저장할 때 그대로 옮긴다. */
  | { type: "hidden"; src: Src; /** 편집하지 않지만 그리는 것 */ show?: Shown };

/** 글자 겹치기 · 덧말 */
export type Shown =
  | { type: "compose"; style: number; text: string; circle: string; spread: boolean; size: number }
  | { type: "dutmal"; style: number; main: string; sub: string; below: boolean };

/** 수식. script는 한컴 수식 스크립트 (src/lib/hwpEquation.ts가 MathML로 바꾼다). */
export interface Equation {
  style: number;
  script: string;
  /** 한글이 계산해 둔 상자 크기 */
  width: number;
  height: number;
  /** 바탕선 위치 (상자 높이 대비 %, 위에서부터) */
  baseline: number;
  color: string;
  /** 기본 글자 크기 (HWPUNIT) */
  fontSize: number;
  /** null이면 글자처럼 취급 (아직 글자처럼만 그린다) */
  placement: Placement | null;
  /** 바깥 여백: 왼쪽 · 오른쪽 */
  margin: [number, number];
  /** Word 수식을 바꾼 MathML (있으면 스크립트 대신 그대로 그린다) */
  mathml?: string | null;
  /** 원본 XML 위치 (저장할 때 고치지 않은 부분을 옮겨 쓴다) */
  src?: Src;
}

/** 표 · 그림 · 도형 캡션. width는 왼쪽 · 오른쪽 캡션의 폭, gap은 개체와 사이 (HWPUNIT) */
export interface Caption {
  side: "left" | "right" | "top" | "bottom";
  paragraphs: Paragraph[];
  width?: number;
  gap?: number;
}

export interface Shape {
  kind: ShapeKind;
  width: number;
  height: number;
  /** 묶음 안에서의 위치 */
  x: number;
  y: number;
  /** null이면 글자처럼 본문 흐름 안에 놓인다 */
  placement: Placement | null;
  line: { color: string; width: number; style: Border["style"]; head?: Arrow | null; tail?: Arrow | null } | null;
  fill:
    | { type: "color"; color: string; opacity: number }
    | { type: "gradient"; colors: string[]; angle: number }
    | { type: "image"; image: string }
    | null;
  shadow: { color: string; x: number; y: number; opacity: number } | null;
  text: { paragraphs: Paragraph[]; padding: [number, number, number, number]; vAlign: Cell["vAlign"]; list?: Src } | null;
  rotation: number;
  /** 그림 · 도형 캡션 */
  caption?: Caption | null;
  /** 원본 XML 위치 (저장할 때 고치지 않은 부분을 옮겨 쓴다) */
  src?: Src;
}

export type ShapeKind =
  | { type: "rect"; radius: number }
  | { type: "ellipse" }
  | { type: "line"; x1: number; y1: number; x2: number; y2: number }
  | { type: "polygon"; points: [number, number][]; closed: boolean }
  | { type: "picture"; image: string; clip: Clip; effect?: ImageEffect | null }
  | { type: "group"; children: Shape[] };

/** 선 끝 화살표. size 0(작게)~8(크게) = 너비 × 3 + 길이 */
export interface Arrow {
  kind: "arrow" | "spear" | "concave" | "diamond" | "circle" | "box";
  filled: boolean;
  size: number;
}

/** 그림 효과: 회색조 · 흑백 · 밝기 · 대비(-100~100) */
export interface ImageEffect {
  gray?: boolean;
  blackWhite?: boolean;
  bright: number;
  contrast: number;
}

export type RelTo = "paper" | "page" | "column" | "para";

export interface Placement {
  horzRel: RelTo;
  vertRel: RelTo;
  horzAlign: "start" | "center" | "end";
  vertAlign: "start" | "center" | "end";
  x: number;
  y: number;
  wrap: "square" | "topAndBottom" | "behindText" | "inFrontOfText";
}

/** 그림에서 잘라 낸 영역 (원본 대비 비율 0~1) */
export type Clip = { left: number; top: number; right: number; bottom: number } | null;

export interface Table {
  width: number;
  colWidths: number[];
  borderFill: number | null;
  rows: Cell[][];
  /** 쪽이 넘어갈 때 다시 그릴 머리글 행 수 */
  repeatRows: number;
  caption: Caption | null;
  /** 원본 XML 위치 (저장할 때 고치지 않은 부분을 옮겨 쓴다) */
  src?: Src;
  /** (화면 전용) 쪽 경계에서 행 안을 자른 조각: 머리글 header행 뒤의 행들을 from~to px만 보인다 */
  clip?: { from: number; to?: number; header: number };
  /** (화면 전용) 쪽에서 잘린 표 조각의 행마다 원래 행 번호 (편집 경로용) */
  rowIndex?: number[];
  /** 줄 · 칸을 넣거나 지우거나 셀을 합쳐 구조가 바뀐 표 (저장할 때 통째로 새로 쓴다) */
  dirty?: boolean;
}

export interface Cell {
  colSpan: number;
  rowSpan: number;
  width: number;
  height: number;
  borderFill: number | null;
  vAlign: "top" | "middle" | "bottom";
  /** 위 · 오른쪽 · 아래 · 왼쪽 */
  padding: [number, number, number, number];
  paragraphs: Paragraph[];
  /** 문단 목록의 원본 위치 */
  list?: Src;
}

export interface CharStyle {
  size: number;
  color: string;
  shade: string | null;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  superscript: boolean;
  subscript: boolean;
  letterSpacing: number;
  /** 장평 (글자 폭 %, 없으면 100) */
  ratio?: number;
  /** 글자 그림자 (거리는 글자 크기 대비 %) */
  textShadow?: { color: string; x: number; y: number } | null;
  outline?: boolean;
  emboss?: boolean;
  engrave?: boolean;
  /** 대문자 · 작은 대문자로 보이기 */
  caps?: boolean;
  smallCaps?: boolean;
  fonts: string[];
  serif: boolean;
  /** 원본 XML 위치 (저장할 때 고치지 않은 부분을 옮겨 쓴다) */
  src?: Src;
  /** 편집으로 새로 만든 모양이면 바탕 모양 번호 (저장할 때 그 정의를 고쳐 쓴다) */
  base?: number;
}

export interface ParaStyle {
  align: "left" | "right" | "center" | "justify" | "distribute";
  indent: number;
  left: number;
  right: number;
  before: number;
  after: number;
  lineSpacing:
    | { kind: "percent"; value: number }
    | { kind: "fixed"; value: number }
    | { kind: "betweenLines"; value: number }
    | { kind: "atLeast"; value: number }
    /** 글꼴 기본 줄 높이의 배수 (%, Word "배수") */
    | { kind: "multiple"; value: number };
  pageBreakBefore: boolean;
  bullet: string | null;
  /** 문단 테두리/배경 id */
  borderFill: number | null;
  /** 문단 테두리 안쪽 간격: 위 · 오른쪽 · 아래 · 왼쪽 */
  borderOffset: [number, number, number, number];
  /** 같은 테두리를 쓰는 이웃 문단과 테두리를 이어 한 상자로 */
  borderConnect?: boolean;
  /** 탭 위치 (문단 왼쪽 여백 기준) */
  tabs: { pos: number; kind: "left" | "right" | "center" | "decimal"; leader: Border["style"] | null }[];
  /** 문단 오른쪽 끝 자동 오른쪽 탭 */
  autoTabRight: boolean;
  /** 원본 XML 위치 (저장할 때 고치지 않은 부분을 옮겨 쓴다) */
  src?: Src;
  /** 편집으로 새로 만든 모양이면 바탕 모양 번호 (저장할 때 그 정의를 고쳐 쓴다) */
  base?: number;
}

export interface Border {
  style: "solid" | "dashed" | "dotted" | "double";
  width: number;
  color: string;
}

export interface BorderFill {
  left: Border | null;
  right: Border | null;
  top: Border | null;
  bottom: Border | null;
  background: string | null;
  /** 칸 대각선: 오른쪽 위로(/) · 오른쪽 아래로(\) */
  slash?: Border | null;
  backSlash?: Border | null;
  /** 원본 정의 위치. 편집으로 새로 만든 테두리/배경은 없다 */
  src?: Src;
}
