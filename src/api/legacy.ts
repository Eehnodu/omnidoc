import { join, tempDir } from "@tauri-apps/api/path";
import { readDocxDocument, readPdfBytes, readXlsxDocument, saveBinaryFile } from "./document";
import { FlowDocument } from "../types/flow";
import { Workbook } from "../types/sheet";

/**
 * 옛 Office (97-2003) 문서 열기 — 화면 쪽 (TypeScript) 에서 새 형식으로 바꿔 기존 편집기로 연다.
 * DOC · XLS 는 바꾼 DOCX · XLSX 를 임시 폴더에 쓰고 Rust 리더로 읽는다 (리더가 원본 바이트를 메모리에 두므로
 * 임시 파일은 형식마다 한 이름을 다시 쓴다). PPT 는 슬라이드 편집기가 직접 바꾼다.
 * 저장은 새 형식 (.docx · .xlsx · .pptx) 으로만 한다.
 */

function b64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** 바꾼 파일을 임시 폴더에 써서 Rust 리더로 읽고, 다 읽으면 임시 파일을 비운다 (문서 내용이 임시 폴더에 남지 않게) */
async function viaTemp<T>(bytes: Uint8Array, ext: "docx" | "xlsx", read: (path: string) => Promise<T>): Promise<T> {
  const path = await join(await tempDir(), `omnidoc-legacy.${ext}`);
  await saveBinaryFile(path, b64(bytes));
  try {
    return await read(path);
  } finally {
    await saveBinaryFile(path, "").catch(() => undefined);
  }
}

/** Word 97-2003 (.doc) → DOCX 로 바꿔 연다 */
export async function readDocDocument(path: string): Promise<FlowDocument> {
  const { docToDocx } = await import("../lib/legacy/doc");
  return viaTemp(await docToDocx(await readPdfBytes(path)), "docx", readDocxDocument);
}

/** Excel 97-2003 (.xls) → XLSX 로 바꿔 연다 */
export async function readXlsDocument(path: string): Promise<Workbook> {
  const { xlsToXlsx } = await import("../lib/legacy/xls");
  return viaTemp(await xlsToXlsx(await readPdfBytes(path)), "xlsx", readXlsxDocument);
}

/** 옛 형식 확장자를 새 형식으로 (다른 이름으로 저장 기본 이름) */
export const modernName = (path: string) => path.replace(/\.(doc|xls|ppt)$/i, (m) => `${m}x`);
