import { invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import { DocumentInfo, SUPPORTED_EXTENSIONS, TextContent } from "../types/document";
import { FlowDocument } from "../types/flow";
import { Workbook } from "../types/sheet";
import { PdfEdits, PdfMeta } from "../types/pdf";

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
  pdf: "PDF 문서",
  pptx: "PowerPoint 프레젠테이션",
  pptm: "PowerPoint 매크로 사용 프레젠테이션",
  ppsx: "PowerPoint 쇼",
  ppsm: "PowerPoint 매크로 사용 쇼",
  potx: "PowerPoint 서식 파일",
  potm: "PowerPoint 매크로 사용 서식 파일",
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

// ───── 변환 ─────

/** 지금 화면 밖 인쇄 영역에 그려 둔 쪽들을 PDF 파일로 쓴다 (인쇄 창 없이) */
export function printToPdf(path: string, /** 첫 용지 크기 (pt) */ paper: { width: number; height: number }): Promise<void> {
  return invoke<void>("print_to_pdf", { path, ...paper });
}

/** 변환이 끝난 문서의 원본 · 그림을 앱 보관소에서 내린다. 그대로 두면 열어 둔 문서의 것이 밀려나 저장할 수 없게 된다 */
export function releaseDocument(doc: { source?: number | null; images?: Record<string, string> }): Promise<void> {
  return invoke<void>("release_document", { source: doc.source ?? null, image: Object.values(doc.images ?? {}).find((v) => v.startsWith("omnidoc-image:")) ?? null });
}

/** 한글 · Word 문서를 다른 형식으로 바꿔 쓴다. 돌려주는 값은 옮기지 못했거나 달라진 것의 설명 */
export function convertDocument(doc: FlowDocument, target: "hwp" | "hwpx" | "docx", path: string): Promise<string[]> {
  return invoke<string[]>("convert_document", { doc, target, path });
}

/** 이미 있는 파일을 덮지 않을 경로 ("보고서.pdf" 가 있으면 "보고서 (1).pdf") */
export function freePath(path: string): Promise<string> {
  return invoke<string>("free_path", { path });
}

/** 폴더 안 (하위 폴더는 빼고) 의 문서 경로들 */
export function listDocuments(folder: string, extensions: string[]): Promise<string[]> {
  return invoke<string[]>("list_documents", { folder, extensions });
}

/** 바꿀 문서들 고르기 */
export async function pickConvertPaths(extensions: string[]): Promise<string[]> {
  const selected = await open({ multiple: true, directory: false, filters: [{ name: "문서", extensions }] });
  if (!selected) return [];
  return Array.isArray(selected) ? selected : [selected];
}

// ───── PDF ─────

/** PDF 원본 바이트 */
export async function readPdfBytes(path: string): Promise<Uint8Array> {
  const buf = await invoke<ArrayBuffer | number[]>("read_pdf_bytes", { path });
  return buf instanceof ArrayBuffer ? new Uint8Array(buf) : new Uint8Array(buf);
}

export function pdfMeta(path: string, password: string): Promise<PdfMeta> {
  return invoke<PdfMeta>("pdf_meta", { path, password });
}

/** 고친 PDF 저장. base 가 없으면 새 문서. */
export function savePdfDocument(base: string | null, password: string, edits: PdfEdits, path: string): Promise<void> {
  return invoke<void>("save_pdf_document", { base, password, edits, path });
}

export function pdfFonts(): Promise<string[]> {
  return invoke<string[]>("pdf_fonts");
}

/** base64 로 받은 바이너리를 파일로 */
export function saveBinaryFile(path: string, data: string): Promise<void> {
  return invoke<void>("save_binary_file", { path, data });
}

export function readFileBase64(path: string): Promise<string> {
  return invoke<string>("read_file_base64", { path });
}

/** PDF 파일 고르기 (여러 개) */
export async function pickPdfPaths(multiple = true): Promise<string[]> {
  const selected = await open({ multiple, directory: false, filters: [{ name: "PDF 문서", extensions: ["pdf"] }] });
  if (!selected) return [];
  return Array.isArray(selected) ? selected : [selected];
}

/** 아무 파일 고르기 (첨부) */
export async function pickAnyPath(): Promise<string | null> {
  const selected = await open({ multiple: false, directory: false });
  return typeof selected === "string" ? selected : null;
}

/** 그림 여러 개 고르기 */
export async function pickImagePaths(): Promise<string[]> {
  const selected = await open({ multiple: true, directory: false, filters: [{ name: "그림", extensions: ["png", "jpg", "jpeg", "gif", "bmp", "webp"] }] });
  if (!selected) return [];
  return Array.isArray(selected) ? selected : [selected];
}

/** 폴더 고르기 */
export async function pickFolder(): Promise<string | null> {
  const selected = await open({ multiple: false, directory: true });
  return typeof selected === "string" ? selected : null;
}

/** 고친 내용을 적용한 PDF 바이트 (저장하지 않고) */
export async function pdfPreviewBytes(base: string | null, password: string, edits: PdfEdits): Promise<Uint8Array> {
  const buf = await invoke<ArrayBuffer | number[]>("pdf_preview_bytes", { base, password, edits });
  return buf instanceof ArrayBuffer ? new Uint8Array(buf) : new Uint8Array(buf);
}

export interface OcrResult {
  lines: { text: string; words: { text: string; rect: [number, number, number, number] }[] }[];
  angle: number;
  language: string;
}

/** 쪽 그림(PNG data URL) 글자 인식 */
export function pdfOcr(image: string, lang: string): Promise<OcrResult> {
  return invoke<OcrResult>("pdf_ocr", { image, lang });
}

export function ocrLanguages(): Promise<string[]> {
  return invoke<string[]>("ocr_languages");
}

export interface ExportPara {
  text: string;
  size: number;
  bold?: boolean;
  align?: number;
  indent?: number;
  spaceBefore?: number;
}

/** PDF 글자 → Word 문서 */
export function pdfExportDocx(pages: { width: number; height: number; paragraphs: ExportPara[]; image?: string }[], path: string): Promise<void> {
  return invoke<void>("pdf_export_docx", { pages, path });
}
