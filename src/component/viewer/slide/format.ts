import { Pkg, relsOf } from "./pkg";

/**
 * PowerPoint 의 같은 패키지 형식들 — 차이는 주 문서 (ppt/presentation.xml) 의 내용 형식과 VBA 프로젝트 유무뿐이다.
 * PPTM · PPSM · POTM 은 매크로 (vbaProject.bin) 를 담고, PPSX · PPSM 은 열면 바로 쇼로 시작한다.
 */
export const SLIDE_FORMATS = ["pptx", "pptm", "ppsx", "ppsm", "potx", "potm"] as const;
export type SlideFormat = (typeof SLIDE_FORMATS)[number];

const MAIN: Record<SlideFormat, string> = {
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml",
  pptm: "application/vnd.ms-powerpoint.presentation.macroEnabled.main+xml",
  ppsx: "application/vnd.openxmlformats-officedocument.presentationml.slideshow.main+xml",
  ppsm: "application/vnd.ms-powerpoint.slideshow.macroEnabled.main+xml",
  potx: "application/vnd.openxmlformats-officedocument.presentationml.template.main+xml",
  potm: "application/vnd.ms-powerpoint.template.macroEnabled.main+xml",
};

export const VBA_REL = "http://schemas.microsoft.com/office/2006/relationships/vbaProject";

/** 경로의 확장자가 PowerPoint 형식이면 그것 (아니면 pptx) */
export function slideFormatOf(path: string): SlideFormat {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  return (SLIDE_FORMATS as readonly string[]).includes(ext) ? (ext as SlideFormat) : "pptx";
}

export const isMacroFormat = (f: SlideFormat) => f.endsWith("m");
export const isShowFormat = (f: SlideFormat) => f.startsWith("pps");

/** VBA 프로젝트가 들었나 */
export function hasMacros(pkg: Pkg, presPath: string): boolean {
  return !!pkg.relOfType(presPath, VBA_REL);
}

/**
 * 저장할 형식에 맞춘다 — 주 문서의 내용 형식을 바꾸고, 매크로 없는 형식이면 VBA 프로젝트를 뺀다
 * (PowerPoint 는 .pptx 에 VBA 가 남아 있으면 열지 못한다). 이미 맞으면 아무것도 바꾸지 않는다.
 */
export function convertTo(pkg: Pkg, presPath: string, format: SlideFormat) {
  if (pkg.contentType(presPath) !== MAIN[format]) {
    pkg.removeOverride(presPath);
    pkg.addOverride(presPath, MAIN[format]);
  }
  if (isMacroFormat(format)) return;
  for (const r of pkg.rels(presPath).filter((x) => x.type === VBA_REL)) {
    // VBA 프로젝트가 딸린 파트 (Word 의 vbaData.xml 같은 것) 도 같이
    for (const sub of pkg.rels(r.target)) if (!sub.external) {
      pkg.remove(sub.target);
      pkg.removeOverride(sub.target);
    }
    if (pkg.has(relsOf(r.target))) pkg.remove(relsOf(r.target));
    pkg.remove(r.target);
    pkg.removeOverride(r.target);
    pkg.removeRel(presPath, r.id);
  }
}
