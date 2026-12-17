/** 여러 파일 변환: 어떤 파일을 무엇으로 바꿀 수 있나 */

export type ConvertTarget = "pdf" | "docx" | "hwp" | "hwpx";

export const TARGETS: { id: ConvertTarget; label: string }[] = [
  { id: "pdf", label: "PDF" },
  { id: "docx", label: "Word (DOCX)" },
  { id: "hwp", label: "한글 (HWP)" },
  { id: "hwpx", label: "한글 (HWPX)" },
];

const FLOW = ["hwp", "hwpx", "docx", "doc"];
const SHEET = ["xlsx", "xlsm", "xltx", "xltm", "xls", "csv"];
const SLIDE = ["pptx", "pptm", "ppsx", "ppsm", "potx", "potm", "ppt"];

/** 변환 창에 넣을 수 있는 확장자 */
export const CONVERT_EXTENSIONS = [...FLOW, ...SHEET, ...SLIDE];

export const extOf = (path: string) => /\.([^.\\/]+)$/.exec(path)?.[1].toLowerCase() ?? "";

export function kindOf(path: string): "flow" | "sheet" | "slide" | null {
  const ext = extOf(path);
  return FLOW.includes(ext) ? "flow" : SHEET.includes(ext) ? "sheet" : SLIDE.includes(ext) ? "slide" : null;
}

/** 바꿀 수 있으면 null, 없으면 까닭 */
export function whyNot(path: string, target: ConvertTarget): string | null {
  const kind = kindOf(path);
  if (!kind) return "바꿀 수 없는 파일 형식입니다";
  if (target === "pdf") return null;
  if (kind !== "flow") return kind === "sheet" ? "엑셀 파일은 PDF로만 바꿀 수 있습니다" : "파워포인트 파일은 PDF로만 바꿀 수 있습니다";
  if (extOf(path) === target) return "이미 같은 형식입니다";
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
