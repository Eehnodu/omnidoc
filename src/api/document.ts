import { invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import { DocumentInfo, SUPPORTED_EXTENSIONS, TextContent } from "../types/document";
import { FlowDocument } from "../types/flow";
import { Workbook } from "../types/sheet";

export function inspectDocument(path: string): Promise<DocumentInfo> {
  return invoke<DocumentInfo>("inspect_document", { path });
}

/** 탐색기에서 문서를 열어 앱이 켜졌으면 그 문서 경로 */
export function startupPath(): Promise<string | null> {
  return invoke<string | null>("startup_path");
}

export function readTextDocument(path: string): Promise<TextContent> {
  return invoke<TextContent>("read_text_document", { path });
}

export function readHwpxDocument(path: string): Promise<FlowDocument> {
  return invoke<FlowDocument>("read_hwpx_document", { path });
}

export function readDocxDocument(path: string): Promise<FlowDocument> {
  return invoke<FlowDocument>("read_docx_document", { path });
}

/** 고친 DOCX를 DOCX로 저장한다. 원본에서 고치지 않은 부분은 그대로 옮긴다. */
export function saveDocxDocument(doc: FlowDocument, path: string): Promise<void> {
  return invoke<void>("save_docx_document", { doc, path });
}

export function readXlsxDocument(path: string): Promise<Workbook> {
  return invoke<Workbook>("read_xlsx_document", { path });
}

/** 고친 통합 문서를 XLSX로 저장한다. 원본에서 고치지 않은 부분은 그대로 옮긴다. */
export function saveXlsxDocument(workbook: Workbook, path: string): Promise<void> {
  return invoke<void>("save_xlsx_document", { workbook, path });
}

export function readHwpDocument(path: string): Promise<FlowDocument> {
  return invoke<FlowDocument>("read_hwp_document", { path });
}

/** 고친 HWPX 문서를 저장한다. 원본에서 고치지 않은 부분은 그대로 옮긴다. */
export function saveHwpxDocument(doc: FlowDocument, path: string): Promise<void> {
  return invoke<void>("save_hwpx_document", { doc, path });
}

/** 고친 HWP 문서를 HWP로 저장한다. 원본에서 고치지 않은 레코드는 그대로 옮긴다. */
export function saveHwpDocument(doc: FlowDocument, path: string): Promise<void> {
  return invoke<void>("save_hwp_document", { doc, path });
}

/** 글 파일로 저장 (CSV 내보내기). bom이면 UTF-8 BOM을 붙인다. */
export function saveTextFile(path: string, text: string, bom: boolean): Promise<void> {
  return invoke<void>("save_text_file", { path, text, bom });
}

/** 다른 형식으로 내보낼 경로 고르기 */
export async function pickExportPath(current: string, ext: string, label: string): Promise<string | null> {
  const base = current.replace(/\.[^.\\/]+$/, "");
  const path = await save({ defaultPath: `${base}.${ext}`, filters: [{ name: label, extensions: [ext] }] });
  if (!path) return null;
  return path.toLowerCase().endsWith(`.${ext}`) ? path : `${path}.${ext}`;
}

/** 그림 파일을 읽어 보관하고 열쇠와 픽셀 크기를 받는다 */
export function loadImage(path: string): Promise<{ image: string; width: number; height: number }> {
  return invoke("load_image", { path });
}

/** 그림 파일 고르기. 취소하면 null. */
export async function pickImagePath(): Promise<string | null> {
  const selected = await open({
    multiple: false,
    directory: false,
    filters: [{ name: "그림", extensions: ["png", "jpg", "jpeg", "gif", "bmp", "webp"] }],
  });
  return typeof selected === "string" ? selected : null;
}

/** 다른 이름으로 저장할 경로 고르기 (같은 형식만). 취소하면 null. */
export async function pickSavePath(current: string, format: string): Promise<string | null> {
  const label = format === "hwp" ? "한글 문서" : format === "hwpx" ? "한글 문서 (HWPX)" : format === "docx" ? "Word 문서" : format === "xlsx" ? "Excel 통합 문서" : format.toUpperCase();
  const path = await save({ defaultPath: current, filters: [{ name: label, extensions: [format] }] });
  if (!path) return null;
  return path.toLowerCase().endsWith(`.${format}`) ? path : `${path}.${format}`;
}

/** 파일 선택 창을 띄운다. 취소하면 null. */
export async function pickDocumentPath(): Promise<string | null> {
  const selected = await open({
    multiple: false,
    directory: false,
    filters: [{ name: "문서", extensions: SUPPORTED_EXTENSIONS }],
  });
  return typeof selected === "string" ? selected : null;
}
