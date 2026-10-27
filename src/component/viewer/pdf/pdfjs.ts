/** pdf.js 준비: 작업자 · CMap · 표준 글꼴 · 링크 처리 */
import * as pdfjs from "pdfjs-dist";
import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

export { pdfjs };
export type { PDFDocumentProxy, PDFPageProxy };

const base = new URL("./", document.baseURI).href;

/** 암호가 필요하면 PasswordException (name === "PasswordException") */
export function openPdf(data: Uint8Array, password = ""): Promise<PDFDocumentProxy> {
  return pdfjs.getDocument({
    // pdf.js 가 버퍼를 작업자로 넘기면서 비우므로 복사본을 준다
    data: data.slice(),
    password,
    cMapUrl: `${base}pdfjs/cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${base}pdfjs/standard_fonts/`,
    isEvalSupported: false,
    enableXfa: false,
  }).promise;
}

export function isPasswordError(e: unknown): boolean {
  return typeof e === "object" && e !== null && (e as { name?: string }).name === "PasswordException";
}

/** 쪽을 캔버스에 (배율 · 회전). 양식 위젯은 HTML 로 그리므로 noView 로 숨긴다. */
export async function renderPage(page: PDFPageProxy, canvas: HTMLCanvasElement, scale: number, rotation: number, print = false): Promise<void> {
  const viewport = page.getViewport({ scale, rotation });
  const ratio = print ? 1 : window.devicePixelRatio || 1;
  canvas.width = Math.max(1, Math.floor(viewport.width * ratio));
  canvas.height = Math.max(1, Math.floor(viewport.height * ratio));
  canvas.style.width = `${viewport.width}px`;
  canvas.style.height = `${viewport.height}px`;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const task = page.render({
    canvasContext: ctx,
    viewport,
    transform: ratio !== 1 ? [ratio, 0, 0, ratio, 0, 0] : undefined,
    annotationMode: pdfjs.AnnotationMode.ENABLE_STORAGE,
    intent: print ? "print" : "display",
    printAnnotationStorage: print ? (page as unknown as { _transport: { annotationStorage: { print: unknown } } })._transport.annotationStorage.print : undefined,
  } as Parameters<PDFPageProxy["render"]>[0]);
  await task.promise;
}

/** 쪽 글자 (줄 단위로 이어 붙인 것) */
export async function pageText(page: PDFPageProxy): Promise<string> {
  const tc = await page.getTextContent();
  let out = "";
  let lastY: number | null = null;
  for (const it of tc.items) {
    if (!("str" in it)) continue;
    const y = it.transform[5];
    if (lastY !== null && Math.abs(y - lastY) > 2) out += "\n";
    else if (out && !out.endsWith(" ") && !out.endsWith("\n") && it.str && !it.str.startsWith(" ")) out += "";
    out += it.str;
    if (it.hasEOL) out += "\n";
    lastY = y;
  }
  return out.replace(/\n{3,}/g, "\n\n");
}

/** AnnotationLayer 가 쓰는 링크 처리 */
export class LinkService {
  pdf: PDFDocumentProxy | null = null;
  externalLinkTarget = 2;
  externalLinkRel = "noopener noreferrer nofollow";
  externalLinkEnabled = true;
  isInPresentationMode = false;
  eventBus = { dispatch: () => {}, on: () => {}, off: () => {} };
  constructor(private goto: (page: number, top?: number) => void, private openUrl: (url: string) => void) {}
  get pagesCount() {
    return this.pdf?.numPages ?? 0;
  }
  get page() {
    return 1;
  }
  set page(_v: number) {}
  get rotation() {
    return 0;
  }
  set rotation(_v: number) {}
  async goToDestination(dest: string | unknown[]) {
    if (!this.pdf) return;
    const explicit = typeof dest === "string" ? await this.pdf.getDestination(dest) : dest;
    if (!Array.isArray(explicit)) return;
    const ref = explicit[0];
    let index: number;
    if (typeof ref === "object" && ref !== null) index = await this.pdf.getPageIndex(ref as { num: number; gen: number });
    else if (Number.isInteger(ref)) index = ref as number;
    else return;
    const kind = (explicit[1] as { name?: string })?.name;
    const top = kind === "XYZ" ? (explicit[3] as number | null) ?? undefined : kind === "FitH" || kind === "FitBH" ? (explicit[2] as number | null) ?? undefined : undefined;
    this.goto(index, top);
  }
  goToPage(n: number) {
    this.goto(n - 1);
  }
  addLinkAttributes(link: HTMLAnchorElement, url: string, newWindow = false) {
    link.href = url;
    link.title = url;
    link.target = newWindow ? "_blank" : "";
    link.rel = this.externalLinkRel;
    link.onclick = (e) => {
      e.preventDefault();
      this.openUrl(url);
      return false;
    };
  }
  getDestinationHash(dest: unknown) {
    return `#${typeof dest === "string" ? encodeURIComponent(dest) : ""}`;
  }
  getAnchorUrl(hash: string) {
    return hash;
  }
  setHash() {}
  executeNamedAction(action: string) {
    if (action === "NextPage") this.goto(-2);
    else if (action === "PrevPage") this.goto(-3);
    else if (action === "FirstPage") this.goto(0);
    else if (action === "LastPage") this.goto(this.pagesCount - 1);
  }
  executeSetOCGState() {}
  cachePageRef() {}
  isPageVisible() {
    return true;
  }
  isPageCached() {
    return true;
  }
}

/** 쪽 그림 (내보내기 · 썸네일) */
export async function pageImage(page: PDFPageProxy, scale: number, rotation: number, type = "image/png", quality = 0.92): Promise<string> {
  const canvas = document.createElement("canvas");
  await renderPage(page, canvas, scale, rotation, true);
  return canvas.toDataURL(type, quality);
}
