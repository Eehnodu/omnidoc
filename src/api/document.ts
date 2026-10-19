import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { DocumentInfo, SUPPORTED_EXTENSIONS } from "../types/document";

export function inspectDocument(path: string): Promise<DocumentInfo> {
  return invoke<DocumentInfo>("inspect_document", { path });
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
