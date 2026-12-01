// src-tauri/src/document.rs · text.rs 의 직렬화 형태와 맞춘다.

export type DocumentKind = "text" | "sheet" | "slide" | "pdf";

export type Format =
  | "hwp"
  | "hwpx"
  | "docx"
  | "doc"
  | "xlsx"
  | "xls"
  | "pptx"
  | "ppt"
  | "pdf"
  | "csv"
  | "txt"
  | "md";

export interface DocumentInfo {
  path: string;
  name: string;
  format: Format;
  kind: DocumentKind;
  size: number;
  /** 탐색기에서 두 번 눌러 (파일 연결) 연 문서 — PPSX 를 바로 쇼로 여는 데 쓴다 */
  launch?: "shell";
}

export interface TextContent {
  text: string;
  encoding: string;
}

export const SUPPORTED_EXTENSIONS: string[] = [
  "hwp",
  "hwpx",
  "docx",
  "doc",
  "xlsx",
  "xlsm",
  "xltx",
  "xltm",
  "xls",
  "pptx",
  "pptm",
  "ppsx",
  "ppsm",
  "potx",
  "potm",
  "ppt",
  "pdf",
  "csv",
  "txt",
  "md",
  "markdown",
];
