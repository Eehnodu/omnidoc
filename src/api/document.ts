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
/** 새 통합 문서 (빈 시트 하나) */
export function newXlsxDocument(): Promise<Workbook> {
  return invoke<Workbook>("new_xlsx_document");
}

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

/** 3D 모델 (GLB) 파일을 읽어 data URL 로 */
export function loadModel3d(path: string): Promise<string> {
  return invoke("load_model3d", { path });
}

/** 3D 모델 파일 고르기. 취소하면 null. */
export async function pickModelPath(): Promise<string | null> {
  const selected = await open({ multiple: false, directory: false, filters: [{ name: "3D 모델 (glTF 바이너리)", extensions: ["glb"] }] });
  return typeof selected === "string" ? selected : null;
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

const SAVE_LABEL: Record<string, string> = {
  hwp: "한글 문서",
  hwpx: "한글 문서 (HWPX)",
  docx: "Word 문서",
  xlsx: "Excel 통합 문서",
  xlsm: "Excel 매크로 사용 통합 문서",
  xltx: "Excel 서식 파일",
  xltm: "Excel 매크로 사용 서식 파일",
};

/** 다른 이름으로 저장할 경로 고르기 (format 과 같은 프로그램 형식들). 취소하면 null. */
export async function pickSavePath(current: string, format: string, others: string[] = []): Promise<string | null> {
  const formats = [format, ...others.filter((f) => f !== format)];
  const path = await save({ defaultPath: current, filters: formats.map((f) => ({ name: SAVE_LABEL[f] ?? f.toUpperCase(), extensions: [f] })) });
  if (!path) return null;
  return formats.some((f) => path.toLowerCase().endsWith(`.${f}`)) ? path : `${path}.${format}`;
}

/** 텍스트 · CSV 파일 고르기 (데이터 › 텍스트/CSV에서). 취소하면 null. */
export async function pickTextPath(): Promise<string | null> {
  const selected = await open({ multiple: false, directory: false, filters: [{ name: "텍스트 파일", extensions: ["csv", "txt", "tsv", "prn"] }] });
  return typeof selected === "string" ? selected : null;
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
