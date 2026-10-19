import { DocumentKind, Format } from "../types/document";

interface FormatMeta {
  label: string;
  /** 포맷 타일 · 배지 색. 각 오피스 제품의 대표색에 맞춘다. */
  color: string;
}

export const FORMAT_META: Record<Format, FormatMeta> = {
  hwp: { label: "HWP", color: "#1592C9" },
  hwpx: { label: "HWPX", color: "#1592C9" },
  docx: { label: "DOCX", color: "#2B5CB8" },
  doc: { label: "DOC", color: "#2B5CB8" },
  xlsx: { label: "XLSX", color: "#1E7B47" },
  xls: { label: "XLS", color: "#1E7B47" },
  pptx: { label: "PPTX", color: "#C9472A" },
  ppt: { label: "PPT", color: "#C9472A" },
  pdf: { label: "PDF", color: "#D63B3B" },
  csv: { label: "CSV", color: "#2F9E5B" },
  txt: { label: "TXT", color: "#6B7280" },
  md: { label: "MD", color: "#6D5BD0" },
};

export const KIND_LABEL: Record<DocumentKind, string> = {
  text: "문서",
  sheet: "표",
  slide: "발표",
  pdf: "PDF",
};

export const FORMAT_GROUPS: { title: string; formats: Format[] }[] = [
  { title: "한글", formats: ["hwp", "hwpx"] },
  { title: "MS Office", formats: ["docx", "doc", "xlsx", "xls", "pptx", "ppt"] },
  { title: "기타", formats: ["pdf", "csv", "txt", "md"] },
];

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function formatNumber(n: number): string {
  return n.toLocaleString("ko-KR");
}

/** 전체 경로에서 파일이 들어 있는 폴더 경로만 뗀다. */
export function parentDir(path: string): string {
  const i = Math.max(path.lastIndexOf("\\"), path.lastIndexOf("/"));
  return i > 0 ? path.slice(0, i) : path;
}
