// src-tauri/src/formats/pdf/mod.rs 의 PdfEdits · PdfMeta 와 맞춘다.
// 좌표는 회전 전 쪽 사용자 공간 (pt, 왼쪽 아래 원점).

export type Rect = [number, number, number, number];
export type Rgb = [number, number, number];

export interface ImageData {
  format: "jpeg" | "rgba";
  /** base64 */
  data: string;
  width: number;
  height: number;
}

export type AnnotKind =
  | "highlight"
  | "underline"
  | "strikeout"
  | "squiggly"
  | "note"
  | "freetext"
  | "ink"
  | "line"
  | "square"
  | "circle"
  | "polygon"
  | "polyline"
  | "stamp"
  | "link"
  | "redact"
  | "caret";

export interface NewAnnot {
  id?: string;
  page: number;
  kind: AnnotKind;
  rect?: Rect;
  quads?: number[];
  paths?: number[][];
  points?: number[];
  color?: Rgb;
  fill?: Rgb;
  width?: number;
  opacity?: number;
  contents?: string;
  author?: string;
  subject?: string;
  text?: string;
  font?: string;
  fontSize?: number;
  textColor?: Rgb;
  align?: number;
  bold?: boolean;
  lineEnds?: [string, string];
  dash?: number[];
  icon?: string;
  image?: ImageData;
  uri?: string;
  destPage?: number;
  irt?: string;
  state?: string;
  rotation?: number;
  overlay?: string;
}

export interface AnnotChange {
  id: string;
  delete?: boolean;
  replace?: NewAnnot;
  rect?: Rect;
  contents?: string;
  author?: string;
  state?: string;
  hidden?: boolean;
}

export interface ContentItem {
  page: number;
  kind: "text" | "image" | "rect" | "ellipse" | "line" | "whiteout";
  x?: number;
  y?: number;
  rect?: Rect;
  points?: number[];
  lines?: string[];
  font?: string;
  size?: number;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  align?: number;
  lineHeight?: number;
  color?: Rgb;
  fill?: Rgb;
  width?: number;
  opacity?: number;
  rotate?: number;
  image?: ImageData;
  behind?: boolean;
  artifact?: string;
  invisible?: boolean;
  fitWidth?: number;
}

export interface Redaction {
  page: number;
  rects: Rect[];
  fill?: Rgb | null;
  overlay?: string;
}

export interface NewField {
  page: number;
  kind: "text" | "checkbox" | "radio" | "combo" | "list" | "button" | "signature";
  name: string;
  rect: Rect;
  value?: string;
  options?: string[];
  multiline?: boolean;
  fontSize?: number;
  checked?: boolean;
  export?: string;
  tooltip?: string;
  required?: boolean;
  readonly?: boolean;
  maxLen?: number;
  label?: string;
  border?: Rgb;
  background?: Rgb;
  rotation?: number;
}

export interface OutlineItem {
  title: string;
  page?: number;
  top?: number;
  left?: number;
  zoom?: number;
  uri?: string;
  color?: Rgb;
  bold?: boolean;
  italic?: boolean;
  open?: boolean;
  children: OutlineItem[];
}

export interface PageSpec {
  src: number;
  index: number;
  rotate: number;
  crop?: Rect;
  size?: [number, number];
}

export interface Security {
  remove?: boolean;
  user?: string;
  owner?: string;
  print?: boolean;
  modify?: boolean;
  copy?: boolean;
  annotate?: boolean;
  fill?: boolean;
  assemble?: boolean;
  aes128?: boolean;
}

export interface ViewPrefs {
  pageLayout: string;
  pageMode: string;
  openPage?: number;
  openZoom: string;
  fitWindow: boolean;
  centerWindow: boolean;
  displayDocTitle: boolean;
  hideToolbar: boolean;
  hideMenubar: boolean;
}

export interface PageLabel {
  start: number;
  style: string;
  prefix: string;
  first: number;
}

export interface DocInfo {
  title: string;
  author: string;
  subject: string;
  keywords: string;
  creator: string;
}

export interface PdfEdits {
  pages?: PageSpec[] | null;
  files: { path: string; password: string }[];
  annots: NewAnnot[];
  annotChanges: AnnotChange[];
  content: ContentItem[];
  redactions: Redaction[];
  fields: { id: string; value: unknown }[];
  newFields: NewField[];
  removeFields: string[];
  info?: DocInfo | null;
  outline?: OutlineItem[] | null;
  attachmentsAdd: { name: string; path: string; description: string }[];
  attachmentsRemove: string[];
  security?: Security | null;
  removeArtifacts: string[];
  flatten: boolean;
  compact: boolean;
  view?: ViewPrefs | null;
  pageLabels?: PageLabel[] | null;
}

export interface SignatureInfo {
  field: string;
  name: string;
  reason: string;
  location: string;
  date: string;
  filter: string;
  coversWhole: boolean;
  page?: number | null;
}

export interface PdfMeta {
  encrypted: boolean;
  owner: boolean;
  permissions: number;
  encryption: string;
  signatures: SignatureInfo[];
  version: string;
  fonts: { name: string; kind: string; encoding: string; embedded: boolean; subset: boolean }[];
  tagged: boolean;
  linearized: boolean;
  pageObjs: number[];
  pageLabels: PageLabel[];
  view: Omit<ViewPrefs, "openPage" | "openZoom">;
}
