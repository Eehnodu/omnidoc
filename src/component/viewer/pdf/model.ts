/** PDF 편집 모델: 쪽 구성 · 새 주석 · 내용 넣기 · 가리기 · 양식 · 문서 설정. 저장할 때 PdfEdits 로 바꾼다. */
import { AnnotChange, ContentItem, DocInfo, NewAnnot, NewField, OutlineItem, PageLabel, PdfEdits, Rect, Redaction, Rgb, Security, ViewPrefs } from "../../../types/pdf";

/** 쪽 하나: src 0 = 이 문서, 1.. = files[src-1], -1 = 빈 쪽 */
export interface PageEntry {
  key: string;
  src: number;
  index: number;
  /** 원래 쪽에 더한 회전 */
  rotate: number;
  crop?: Rect;
  size?: [number, number];
}

export type Keyed<T> = T & { pageKey: string; uid: string };

export interface OutlineNode {
  uid: string;
  title: string;
  pageKey?: string;
  top?: number;
  left?: number;
  zoom?: number;
  uri?: string;
  color?: Rgb;
  bold?: boolean;
  italic?: boolean;
  open?: boolean;
  children: OutlineNode[];
}

export interface Edits {
  pages: PageEntry[];
  pagesChanged: boolean;
  files: { path: string; password: string }[];
  annots: Keyed<Omit<NewAnnot, "page">>[];
  /** 원래 있던 주석 id → 고침 */
  changes: Record<string, AnnotChange>;
  content: Keyed<Omit<ContentItem, "page">>[];
  redactions: Keyed<Omit<Redaction, "page">>[];
  newFields: Keyed<Omit<NewField, "page">>[];
  removeFields: string[];
  info: DocInfo | null;
  outline: OutlineNode[] | null;
  attachmentsAdd: { name: string; path: string; description: string }[];
  attachmentsRemove: string[];
  security: Security | null;
  removeArtifacts: string[];
  flatten: boolean;
  compact: boolean;
  view: ViewPrefs | null;
  pageLabels: PageLabel[] | null;
}

export function initialEdits(pageCount: number): Edits {
  return {
    pages: Array.from({ length: pageCount }, (_, i) => ({ key: `b${i}`, src: 0, index: i, rotate: 0 })),
    pagesChanged: false,
    files: [],
    annots: [],
    changes: {},
    content: [],
    redactions: [],
    newFields: [],
    removeFields: [],
    info: null,
    outline: null,
    attachmentsAdd: [],
    attachmentsRemove: [],
    security: null,
    removeArtifacts: [],
    flatten: false,
    compact: false,
    view: null,
    pageLabels: null,
  };
}

let seq = 0;
export const uid = (p = "u") => `${p}${Date.now().toString(36)}${(seq++).toString(36)}`;

/** 고친 것이 있는지 */
export function isDirty(e: Edits): boolean {
  return (
    e.pagesChanged ||
    e.annots.length > 0 ||
    Object.keys(e.changes).length > 0 ||
    e.content.length > 0 ||
    e.redactions.length > 0 ||
    e.newFields.length > 0 ||
    e.removeFields.length > 0 ||
    e.info !== null ||
    e.outline !== null ||
    e.attachmentsAdd.length > 0 ||
    e.attachmentsRemove.length > 0 ||
    e.security !== null ||
    e.removeArtifacts.length > 0 ||
    e.flatten ||
    e.compact ||
    e.view !== null ||
    e.pageLabels !== null
  );
}

function outlineOut(nodes: OutlineNode[], index: Map<string, number>): OutlineItem[] {
  const out: OutlineItem[] = [];
  for (const n of nodes) {
    const page = n.pageKey !== undefined ? index.get(n.pageKey) : undefined;
    const children = outlineOut(n.children, index);
    // 지운 쪽을 가리키던 책갈피는 빼고 아래 것은 올린다
    if (n.pageKey !== undefined && page === undefined && !n.uri) {
      out.push(...children);
      continue;
    }
    out.push({ title: n.title, page, top: n.top, left: n.left, zoom: n.zoom, uri: n.uri, color: n.color, bold: n.bold, italic: n.italic, open: n.open, children });
  }
  return out;
}

/** 저장용 PdfEdits. baseOutline: 열 때 읽은 책갈피 (쪽이 바뀌면 다시 보낸다) */
export function toPdfEdits(e: Edits, fields: { id: string; value: unknown }[], baseOutline: OutlineNode[]): PdfEdits {
  const index = new Map(e.pages.map((p, i) => [p.key, i]));
  const at = <T extends { pageKey: string; uid: string }>(list: T[]) =>
    list
      .filter((x) => index.has(x.pageKey))
      .map((x) => {
        const { pageKey, uid: _u, ...rest } = x;
        return { ...rest, page: index.get(pageKey)! };
      });
  // 지운 쪽 위의 원래 주석 고침은 뺀다
  const livePages = new Set(e.pages.filter((p) => p.src === 0).map((p) => p.index));
  const changes = Object.values(e.changes).filter((c) => {
    const page = Number(c.id.split(":")[1]);
    return Number.isNaN(page) || livePages.has(page);
  });
  const outline = e.outline ?? (e.pagesChanged ? baseOutline : null);
  return {
    pages: e.pagesChanged ? e.pages.map((p) => ({ src: p.src, index: p.index, rotate: p.rotate, crop: p.crop, size: p.size })) : null,
    files: e.files,
    annots: at(e.annots).map((a) => ({ ...a, id: a.id || "" })),
    annotChanges: changes.map((c) => ({ ...c, id: c.id.split(":")[0] })),
    content: at(e.content),
    redactions: at(e.redactions),
    fields,
    newFields: at(e.newFields),
    removeFields: e.removeFields,
    info: e.info,
    outline: outline ? outlineOut(outline, index) : null,
    attachmentsAdd: e.attachmentsAdd,
    attachmentsRemove: e.attachmentsRemove,
    security: e.security,
    removeArtifacts: e.removeArtifacts,
    flatten: e.flatten,
    compact: e.compact,
    view: e.view,
    pageLabels: e.pageLabels ?? (e.pagesChanged ? [] : null),
  };
}

// ───── 색 ─────

export const toCss = (c?: Rgb | null, a = 1) => (c ? `rgba(${Math.round(c[0] * 255)},${Math.round(c[1] * 255)},${Math.round(c[2] * 255)},${a})` : "transparent");
export const toHex = (c?: Rgb | null) => (c ? `#${c.map((v) => Math.round(v * 255).toString(16).padStart(2, "0")).join("")}` : "#000000");
export const fromHex = (h: string): Rgb => {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(h);
  return m ? [parseInt(m[1], 16) / 255, parseInt(m[2], 16) / 255, parseInt(m[3], 16) / 255] : [0, 0, 0];
};
export const fromBytes = (c?: ArrayLike<number> | null): Rgb | undefined => (c && c.length >= 3 ? [c[0] / 255, c[1] / 255, c[2] / 255] : undefined);

export const norm = (r: Rect): Rect => [Math.min(r[0], r[2]), Math.min(r[1], r[3]), Math.max(r[0], r[2]), Math.max(r[1], r[3])];

/** 점들의 둘레 상자 */
export function bboxOf(pts: number[], pad = 0): Rect | null {
  if (pts.length < 2) return null;
  let r: Rect = [pts[0], pts[1], pts[0], pts[1]];
  for (let i = 0; i + 1 < pts.length; i += 2) r = [Math.min(r[0], pts[i]), Math.min(r[1], pts[i + 1]), Math.max(r[2], pts[i]), Math.max(r[3], pts[i + 1])];
  return [r[0] - pad, r[1] - pad, r[2] + pad, r[3] + pad];
}

/** 새 주석의 둘레 상자 (고르기 · 옮기기) */
export function annotBox(a: Omit<NewAnnot, "page">): Rect | null {
  switch (a.kind) {
    case "highlight":
    case "underline":
    case "strikeout":
    case "squiggly":
      return bboxOf(a.quads ?? [], 0) ?? a.rect ?? null;
    case "ink":
      return bboxOf((a.paths ?? []).flat(), (a.width ?? 1) / 2 + 1);
    case "line":
    case "polygon":
    case "polyline":
      return bboxOf(a.points ?? [], (a.width ?? 1) + 2);
    case "note":
      return a.rect ? [a.rect[0], a.rect[1], a.rect[0] + 20, a.rect[1] + 20] : null;
    case "redact":
      return a.rect ? norm(a.rect) : bboxOf(a.quads ?? []);
    default:
      return a.rect ? norm(a.rect) : null;
  }
}

/** 상자를 old → new 로 옮기고 늘린 대로 좌표를 바꾼다 */
export function transformAnnot<T extends Omit<NewAnnot, "page">>(a: T, from: Rect, to: Rect): T {
  const [ox, oy] = [from[0], from[1]];
  const sx = (to[2] - to[0]) / Math.max(0.01, from[2] - from[0]);
  const sy = (to[3] - to[1]) / Math.max(0.01, from[3] - from[1]);
  const tf = (v: number[]) => v.map((x, i) => (i % 2 === 0 ? to[0] + (x - ox) * sx : to[1] + (x - oy) * sy));
  const next: T = { ...a };
  if (a.quads) next.quads = tf(a.quads);
  if (a.paths) next.paths = a.paths.map(tf);
  if (a.points) next.points = tf(a.points);
  if (a.rect) {
    if (a.kind === "note") next.rect = [to[0], to[1], to[0] + 20, to[1] + 20];
    else next.rect = tf([...norm(a.rect)]) as Rect;
  }
  return next;
}

export function moveContent<T extends Omit<ContentItem, "page">>(c: T, from: Rect, to: Rect): T {
  const sx = (to[2] - to[0]) / Math.max(0.01, from[2] - from[0]);
  const sy = (to[3] - to[1]) / Math.max(0.01, from[3] - from[1]);
  const tf = (x: number, y: number): [number, number] => [to[0] + (x - from[0]) * sx, to[1] + (y - from[1]) * sy];
  const next: T = { ...c };
  if (c.rect) {
    const a = tf(c.rect[0], c.rect[1]);
    const b = tf(c.rect[2], c.rect[3]);
    next.rect = [a[0], a[1], b[0], b[1]];
  }
  if (c.x !== undefined && c.y !== undefined) {
    const [x, y] = tf(c.x, c.y);
    next.x = x;
    next.y = y;
    if (c.size && sy !== 1) next.size = Math.max(2, c.size * sy);
  }
  if (c.points) next.points = c.points.map((v, i) => (i % 2 === 0 ? tf(v, 0)[0] : tf(0, v)[1]));
  return next;
}

/** 글자 넣기 항목의 둘레 상자 (대략: 글자 수 × 크기) */
export function contentBox(c: Omit<ContentItem, "page">, measure?: (text: string, size: number, font?: string, bold?: boolean) => number): Rect | null {
  if (c.rect) return norm(c.rect);
  if (c.points && c.points.length >= 4) return bboxOf(c.points, 2);
  if (c.kind === "text" && c.x !== undefined && c.y !== undefined) {
    const size = c.size ?? 12;
    const lh = c.lineHeight ?? size * 1.2;
    const lines = c.lines ?? [];
    const w = Math.max(size, ...lines.map((l) => (measure ? measure(l, size, c.font, c.bold) : l.length * size * 0.6)));
    const x0 = c.align === 1 ? c.x - w / 2 : c.align === 2 ? c.x - w : c.x;
    if (c.rotate) {
      const rad = (c.rotate * Math.PI) / 180;
      const pts: number[] = [];
      for (const [dx, dy] of [[x0 - c.x, size * 0.9], [x0 - c.x + w, size * 0.9], [x0 - c.x, -lh * (lines.length - 1) - size * 0.25], [x0 - c.x + w, -lh * (lines.length - 1) - size * 0.25]]) {
        pts.push(c.x + dx * Math.cos(rad) - dy * Math.sin(rad), c.y + dx * Math.sin(rad) + dy * Math.cos(rad));
      }
      return bboxOf(pts);
    }
    return [x0, c.y - lh * (lines.length - 1) - size * 0.25, x0 + w, c.y + size * 0.9];
  }
  return null;
}

/** 이미지 파일(data URL) → ImageData (JPEG 은 그대로, 나머지는 RGBA) */
export async function imageFromDataUrl(url: string, maxSide = 2400): Promise<{ data: import("../../../types/pdf").ImageData; width: number; height: number }> {
  const img = new Image();
  img.src = url;
  await img.decode();
  let w = img.naturalWidth;
  let h = img.naturalHeight;
  if (url.startsWith("data:image/jpeg") && Math.max(w, h) <= maxSide) {
    return { data: { format: "jpeg", data: url.split(",")[1], width: w, height: h }, width: w, height: h };
  }
  const k = Math.min(1, maxSide / Math.max(w, h));
  w = Math.max(1, Math.round(w * k));
  h = Math.max(1, Math.round(h * k));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  ctx.drawImage(img, 0, 0, w, h);
  const px = ctx.getImageData(0, 0, w, h).data;
  // 불투명하면 JPEG 이 훨씬 작다 (사진) — 투명한 곳이 있으면 RGBA
  let opaque = true;
  for (let i = 3; i < px.length; i += 4) {
    if (px[i] !== 255) {
      opaque = false;
      break;
    }
  }
  if (opaque && !url.startsWith("data:image/png")) {
    const jpg = canvas.toDataURL("image/jpeg", 0.9);
    return { data: { format: "jpeg", data: jpg.split(",")[1], width: w, height: h }, width: w, height: h };
  }
  let bin = "";
  const bytes = new Uint8Array(px.buffer, px.byteOffset, px.byteLength);
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { data: { format: "rgba", data: btoa(bin), width: w, height: h }, width: w, height: h };
}

/** ImageData → 화면에 그릴 URL */
export function imageUrl(img: import("../../../types/pdf").ImageData): string {
  if (img.format === "jpeg") return `data:image/jpeg;base64,${img.data}`;
  const bin = atob(img.data);
  const px = new Uint8ClampedArray(bin.length);
  for (let i = 0; i < bin.length; i++) px[i] = bin.charCodeAt(i);
  const canvas = document.createElement("canvas");
  canvas.width = img.width;
  canvas.height = img.height;
  canvas.getContext("2d")!.putImageData(new globalThis.ImageData(px, img.width, img.height), 0, 0);
  return canvas.toDataURL("image/png");
}

const ROMAN: [number, string][] = [
  [1000, "m"],
  [900, "cm"],
  [500, "d"],
  [400, "cd"],
  [100, "c"],
  [90, "xc"],
  [50, "l"],
  [40, "xl"],
  [10, "x"],
  [9, "ix"],
  [5, "v"],
  [4, "iv"],
  [1, "i"],
];

/** 쪽 번호 매기기 → 쪽마다 보이는 이름 */
export function pageLabels(list: { start: number; style: string; prefix: string; first: number }[], total: number): string[] {
  const out: string[] = Array.from({ length: total }, (_, i) => String(i + 1));
  const sorted = [...list].sort((a, b) => a.start - b.start);
  sorted.forEach((l, k) => {
    const end = sorted[k + 1]?.start ?? total;
    for (let i = l.start; i < end && i < total; i++) {
      const n = l.first + (i - l.start);
      let s = "";
      if (l.style === "D") s = String(n);
      else if (l.style === "r" || l.style === "R") {
        let v = n;
        for (const [a, r] of ROMAN)
          while (v >= a) {
            s += r;
            v -= a;
          }
        if (l.style === "R") s = s.toUpperCase();
      } else if (l.style === "a" || l.style === "A") {
        const ch = String.fromCharCode(97 + ((n - 1) % 26));
        s = ch.repeat(Math.floor((n - 1) / 26) + 1);
        if (l.style === "A") s = s.toUpperCase();
      }
      out[i] = l.prefix + s;
    }
  });
  return out;
}
