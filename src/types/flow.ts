// src-tauri/src/model.rs 의 직렬화 형태와 맞춘다. 길이 단위는 HWPUNIT (1/7200 인치).

export interface FlowDocument {
  sections: Section[];
  charStyles: Record<number, CharStyle>;
  paraStyles: Record<number, ParaStyle>;
  borderFills: Record<number, BorderFill>;
  /** 이미지 id → data URL */
  images: Record<string, string>;
}

export interface Section {
  page: Page;
  paragraphs: Paragraph[];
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
}

export type Inline =
  | { type: "text"; style: number; text: string }
  | { type: "tab"; style: number }
  | { type: "lineBreak" }
  | ({ type: "image" } & Image)
  | ({ type: "table" } & Table);

export interface Image {
  id: string;
  width: number;
  height: number;
  clip: { left: number; top: number; right: number; bottom: number } | null;
}

export interface Table {
  width: number;
  colWidths: number[];
  borderFill: number | null;
  rows: Cell[][];
  /** 쪽이 넘어갈 때 다시 그릴 머리글 행 수 */
  repeatRows: number;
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
  fonts: string[];
  serif: boolean;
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
    | { kind: "atLeast"; value: number };
  pageBreakBefore: boolean;
  bullet: string | null;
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
}
