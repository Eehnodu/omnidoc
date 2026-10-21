/** 스프레드시트(XLSX) 모델 — src-tauri/src/workbook.rs와 같은 모양. 행 · 열 번호는 0부터. */

export interface Workbook {
  sheets: Sheet[];
  /** 셀 모양 (번호 = 파일의 cellXfs 순서, 편집으로 만든 모양은 뒤에) */
  styles: CellStyle[];
  /** 원본 cellXfs 개수 */
  originalStyles: number;
  date1904?: boolean;
  active: number;
  definedNames?: DefinedName[];
  defaultFont: Font;
  source?: number;
  images: Record<string, string>;
}

export interface DefinedName {
  name: string;
  value: string;
  sheet?: number;
}

export interface Sheet {
  name: string;
  part: string;
  sheetId: number;
  rows: Row[];
  cols: ColInfo[];
  /** 기본 열 너비 (Excel 글자 수) */
  defaultColWidth: number;
  /** 기본 행 높이 (pt) */
  defaultRowHeight: number;
  merges: Range[];
  /** 틀 고정: [위 행 수, 왼쪽 열 수] */
  freeze?: [number, number];
  showGrid: boolean;
  hidden?: boolean;
  tabColor?: string;
  zoom?: number;
  pictures?: SheetPicture[];
  conditional?: CondFormat[];
  links?: SheetLink[];
  notes?: SheetNote[];
  validations?: Validation[];
  ops?: StructOp[];
  dirty?: boolean;
}

export interface Row {
  index: number;
  height?: number;
  hidden?: boolean;
  style?: number;
  cells: Cell[];
}

export type CellValue =
  | { t: "empty" }
  | { t: "number"; v: number }
  | { t: "text"; v: string }
  | { t: "bool"; v: boolean }
  | { t: "error"; v: string };

export interface Cell {
  col: number;
  value: CellValue;
  /** 수식 ("=" 없이) */
  formula?: string;
  array?: string;
  style: number;
  /** 원본 공유 문자열 번호 */
  sst?: number;
  rich?: RichRun[];
}

export interface RichRun {
  text: string;
  font?: Font;
}

export interface ColInfo {
  min: number;
  max: number;
  width?: number;
  hidden?: boolean;
  style?: number;
}

export interface Range {
  r1: number;
  c1: number;
  r2: number;
  c2: number;
}

export interface StructOp {
  rows: boolean;
  at: number;
  count: number;
}

export interface Font {
  name: string;
  size: number;
  bold?: boolean;
  italic?: boolean;
  underline?: "single" | "double";
  strike?: boolean;
  color?: string;
  vert?: "superscript" | "subscript";
}

export interface Edge {
  style: string;
  color: string;
}

export interface CellStyle {
  font: Font;
  fill?: string;
  top?: Edge;
  bottom?: Edge;
  left?: Edge;
  right?: Edge;
  hAlign?: "left" | "center" | "right" | "justify" | "fill" | "centerContinuous" | "distributed";
  vAlign?: "top" | "center" | "bottom" | "justify" | "distributed";
  wrap?: boolean;
  shrink?: boolean;
  indent: number;
  rotation: number;
  numFmt: string;
}

export interface SheetPicture {
  image: string;
  /** [열, 열 안 px, 행, 행 안 px] */
  from: [number, number, number, number];
  to?: [number, number, number, number];
  size?: [number, number];
}

export interface CondFormat {
  ranges: Range[];
  rules: CondRule[];
}

export interface CondRule {
  kind: string;
  operator?: string;
  formulas?: string[];
  text?: string;
  style?: CondStyle;
  priority: number;
  stop?: boolean;
  rank?: number;
  percent?: boolean;
  bottom?: boolean;
  above?: boolean;
  stops?: { kind: string; value?: string; color?: string }[];
}

export interface CondStyle {
  color?: string;
  fill?: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  numFmt?: string;
}

export interface SheetLink {
  range: Range;
  url?: string;
  location?: string;
}

export interface SheetNote {
  row: number;
  col: number;
  author: string;
  text: string;
}

export interface Validation {
  ranges: Range[];
  kind: string;
  source?: string;
}
