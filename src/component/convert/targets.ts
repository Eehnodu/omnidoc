/** 여러 파일 변환: 어떤 파일을 무엇으로 바꿀 수 있나 */

export type ConvertTarget = "pdf" | "docx" | "hwp" | "hwpx" | "txt" | "md" | "html" | "csv" | "png" | "jpg";

export type SourceKind = "flow" | "sheet" | "slide" | "pdf";

/** label: 타일에 적는 글자 · name: 풀어 쓴 이름 · color: 타일 색 (src/lib/format.ts 와 맞춘다) */
export const TARGETS: { id: ConvertTarget; label: string; name: string; color: string }[] = [
  { id: "pdf", label: "PDF", name: "PDF", color: "#D63B3B" },
  { id: "docx", label: "DOCX", name: "Word", color: "#2B5CB8" },
  { id: "hwp", label: "HWP", name: "한글", color: "#1592C9" },
  { id: "hwpx", label: "HWPX", name: "한글 (HWPX)", color: "#1592C9" },
  { id: "txt", label: "TXT", name: "텍스트", color: "#6B7280" },
  { id: "md", label: "MD", name: "마크다운", color: "#6D5BD0" },
  { id: "html", label: "HTML", name: "웹 문서", color: "#D9730D" },
  { id: "csv", label: "CSV", name: "CSV", color: "#2F9E5B" },
  { id: "png", label: "PNG", name: "그림 (PNG)", color: "#0E9AA7" },
  { id: "jpg", label: "JPG", name: "그림 (JPG)", color: "#0E9AA7" },
];

export const targetOf = (id: ConvertTarget) => TARGETS.find((t) => t.id === id)!;

const FLOW = ["hwp", "hwpx", "docx", "doc"];
const SHEET = ["xlsx", "xlsm", "xltx", "xltm", "xls", "csv"];
const SLIDE = ["pptx", "pptm", "ppsx", "ppsm", "potx", "potm", "ppt"];

/** 변환 창에 넣을 수 있는 확장자 */
export const CONVERT_EXTENSIONS = [...FLOW, ...SHEET, ...SLIDE, "pdf"];

/** 종류마다 바꿀 수 있는 형식 */
const ALLOWED: Record<SourceKind, ConvertTarget[]> = {
  flow: ["pdf", "docx", "hwp", "hwpx", "txt", "md", "html"],
  sheet: ["pdf", "csv"],
  slide: ["pdf", "txt"],
  pdf: ["docx", "txt", "png", "jpg"],
};

const KIND_NAME: Record<SourceKind, string> = { flow: "한글 · Word", sheet: "엑셀", slide: "파워포인트", pdf: "PDF" };

export const extOf = (path: string) => /\.([^.\\/]+)$/.exec(path)?.[1].toLowerCase() ?? "";

export function kindOf(path: string): SourceKind | null {
  const ext = extOf(path);
  return FLOW.includes(ext) ? "flow" : SHEET.includes(ext) ? "sheet" : SLIDE.includes(ext) ? "slide" : ext === "pdf" ? "pdf" : null;
}

/** 파일 타일 색 (원본 쪽) */
export function colorOf(path: string): string {
  const ext = extOf(path);
  const kind = kindOf(path);
  if (ext === "csv") return "#2F9E5B";
  return kind === "flow" ? (ext.startsWith("hwp") ? "#1592C9" : "#2B5CB8") : kind === "sheet" ? "#1E7B47" : kind === "slide" ? "#C9472A" : kind === "pdf" ? "#D63B3B" : "#6B7280";
}

/** 이 파일들 가운데 하나라도 바꿀 수 있는 형식들 (TARGETS 순서) */
export function targetsFor(paths: string[]): ConvertTarget[] {
  return TARGETS.map((t) => t.id).filter((t) => paths.some((p) => !whyNot(p, t)));
}

/** 바꿀 수 있으면 null, 없으면 까닭. merge: PDF 하나로 묶는 중이면 PDF 도 그대로 넣는다 */
export function whyNot(path: string, target: ConvertTarget, merge = false): string | null {
  const kind = kindOf(path);
  if (!kind) return "바꿀 수 없는 파일 형식입니다";
  const ext = extOf(path);
  if (kind === "pdf" && target === "pdf") return merge ? null : "이미 PDF입니다 (하나로 묶을 때만 넣습니다)";
  if (ext === target) return "이미 같은 형식입니다";
  if (!ALLOWED[kind].includes(target)) return `${KIND_NAME[kind]} 파일은 ${ALLOWED[kind].map((t) => targetOf(t).label).join(" · ")}로만 바꿀 수 있습니다`;
  return null;
}

/** 결과 경로: 이름은 그대로, 확장자만 바꾼다. folder 가 없으면 원본과 같은 폴더 */
export function outputPath(path: string, target: ConvertTarget, folder: string | null): string {
  const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  const name = path.slice(cut + 1).replace(/\.[^.]+$/, "");
  const sep = path.includes("\\") || folder?.includes("\\") ? "\\" : "/";
  const dir = folder ?? path.slice(0, cut);
  return `${dir}${dir.endsWith(sep) ? "" : sep}${name}.${target}`;
}

/** 한 파일이 여러 개로 나올 때 (쪽마다 그림 · 시트마다 CSV): "보고서.png" → "보고서_2.png" */
export function numbered(path: string, suffix: string): string {
  return path.replace(/(\.[^.\\/]+)$/, `_${suffix.replace(/[\\/:*?"<>|]/g, "_")}$1`);
}
