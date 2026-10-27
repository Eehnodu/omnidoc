/** PDF 쪽 하나: 캔버스 · 글자 층 · 양식/링크 층 · 고친 내용 SVG · 도구 조작 */
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AnnotationLayer, TextLayer } from "pdfjs-dist";
import { Viewport } from "./viewport";
import type { PDFPageProxy } from "pdfjs-dist";
import { AnnotChange, ContentItem, NewAnnot, NewField, Rect, Rgb } from "../../../types/pdf";
import { annotBox, bboxOf, contentBox, Edits, moveContent, norm, PageEntry, toCss, transformAnnot } from "./model";
import { AnnotShape, ContentShape, smoothPath } from "./overlay";
import { cssFont, measure, wrapText } from "./fonts";
import { LinkService, pdfjs } from "./pdfjs";

/** 100% 일 때 1pt = 96/72 px */
export const CSS_UNITS = 96 / 72;

export type Tool =
  | "select"
  | "hand"
  | "highlight"
  | "underline"
  | "strikeout"
  | "squiggly"
  | "note"
  | "freetext"
  | "ink"
  | "eraser"
  | "line"
  | "arrow"
  | "square"
  | "circle"
  | "polygon"
  | "polyline"
  | "stamp"
  | "caret"
  | "link"
  | "redact"
  | "addtext"
  | "edittext"
  | "addimage"
  | "whiteout"
  | "shape-rect"
  | "shape-ellipse"
  | "shape-line"
  | "crop"
  | "snapshot"
  | "measure"
  | "area"
  | "field-text"
  | "field-checkbox"
  | "field-radio"
  | "field-combo"
  | "field-list"
  | "field-button"
  | "field-signature";

export interface ToolOpts {
  color: Rgb;
  fill: Rgb | null;
  width: number;
  opacity: number;
  font: string;
  fontSize: number;
  textColor: Rgb;
  bold: boolean;
  /** 도장 (글자 또는 그림) */
  stamp: { text?: string; image?: NewAnnot["image"]; w: number; h: number; color?: Rgb } | null;
  /** 넣을 그림 */
  image: { data: NonNullable<ContentItem["image"]>; w: number; h: number } | null;
  author: string;
}

export type Sel = { kind: "annot" | "content" | "field"; id: string; pageKey: string } | { kind: "existing"; id: string; pageKey: string } | null;

/** pdf.js 가 읽은 원래 주석 */
export interface Existing {
  /** pdf.js id ("12R") */
  id: string;
  /** 고침 열쇠 ("12R:쪽") */
  key: string;
  subtype: string;
  rect: Rect;
  contents: string;
  author: string;
  date: string;
  color?: Rgb;
  /** 우리 모델로 바꿀 수 있는 주석이면 그 모양 */
  model: Omit<NewAnnot, "page"> | null;
  irt?: string;
  hidden: boolean;
  state?: string;
  isWidget: boolean;
  fieldName?: string;
}

export interface PageActs {
  addAnnot: (pageKey: string, a: Omit<NewAnnot, "page" | "id">) => string;
  updateAnnot: (uid: string, a: Partial<NewAnnot>) => void;
  removeAnnot: (uid: string) => void;
  addContent: (pageKey: string, c: Omit<ContentItem, "page">) => string;
  updateContent: (uid: string, c: Partial<ContentItem>) => void;
  removeContent: (uid: string) => void;
  addRedaction: (pageKey: string, rects: Rect[], fill: Rgb | null, overlay?: string) => void;
  updateField: (uid: string, f: Partial<NewField>) => void;
  changeExisting: (key: string, change: Partial<AnnotChange> | null) => void;
  setCrop: (pageKey: string, r: Rect | null) => void;
  requestLink: (pageKey: string, r: Rect) => void;
  requestField: (pageKey: string, kind: NewField["kind"], r: Rect) => void;
  requestImage: (pageKey: string, at: [number, number]) => void;
  editText: (pageKey: string, info: { rect: Rect; text: string; size: number; baseline: number; x: number; font?: string }) => void;
  snapshot: (pageKey: string, r: Rect) => void;
  toolDone: () => void;
}

interface Props {
  entry: PageEntry;
  index: number;
  page: PDFPageProxy | null;
  /** 레이어 보이기 설정 */
  occ?: unknown;
  /** 이 쪽이 열린 문서 (주석 고치기 · 양식) */
  isBase: boolean;
  scale: number;
  viewRotation: number;
  tool: Tool;
  opts: ToolOpts;
  edits: Edits;
  existing: Existing[];
  sel: Sel;
  onSel: (s: Sel) => void;
  acts: PageActs;
  hits: Rect[];
  current: Rect | null;
  renderKey: number;
  link: LinkService | null;
  storage: unknown;
  visible: boolean;
  dark: boolean;
  /** 원래 크기 (pt, 회전 전): 잘린 상자 */
  onSize?: (key: string, w: number, h: number) => void;
}

const HANDLES = ["nw", "n", "ne", "e", "se", "s", "sw", "w"] as const;
type Handle = (typeof HANDLES)[number] | "move";

function viewportFor(page: PDFPageProxy | null, entry: PageEntry, scale: number, viewRotation: number): Viewport {
  const view = entry.crop ?? (page ? (page.view as Rect) : ([0, 0, entry.size?.[0] ?? 595, entry.size?.[1] ?? 842] as Rect));
  const rotation = ((((page?.rotate ?? 0) + entry.rotate + viewRotation) % 360) + 360) % 360;
  return new Viewport({ viewBox: view, userUnit: (page as unknown as { userUnit?: number } | null)?.userUnit ?? 1, scale: scale * CSS_UNITS, rotation });
}

function PdfPageView(props: Props) {
  const { entry, scale, viewRotation, tool, opts, edits, existing, sel, onSel, acts, hits, visible, renderKey, isBase, dark } = props;
  const page = props.page;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textRef = useRef<HTMLDivElement>(null);
  const annRef = useRef<HTMLDivElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const [rendered, setRendered] = useState(false);

  const vp = useMemo(() => viewportFor(page, entry, scale, viewRotation), [page, entry, scale, viewRotation]);
  const width = vp.width;
  const height = vp.height;

  // ── 그리기 (캔버스 · 글자 층 · 양식 층)
  useEffect(() => {
    if (!visible || !page) return;
    let cancelled = false;
    const canvas = canvasRef.current!;
    const ratio = window.devicePixelRatio || 1;
    const off = document.createElement("canvas");
    off.width = Math.max(1, Math.floor(vp.width * ratio));
    off.height = Math.max(1, Math.floor(vp.height * ratio));
    const task = page.render({
      canvasContext: off.getContext("2d")!,
      viewport: vp,
      transform: ratio !== 1 ? [ratio, 0, 0, ratio, 0, 0] : undefined,
      annotationMode: pdfjs.AnnotationMode.ENABLE_STORAGE,
      optionalContentConfigPromise: props.occ ? Promise.resolve(props.occ) : undefined,
    } as Parameters<PDFPageProxy["render"]>[0]);
    task.promise.then(
      () => {
        if (cancelled) return;
        canvas.width = off.width;
        canvas.height = off.height;
        canvas.getContext("2d")!.drawImage(off, 0, 0);
        setRendered(true);
      },
      () => {},
    );
    return () => {
      cancelled = true;
      task.cancel();
    };
  }, [page, vp, visible, renderKey, props.occ]);

  useEffect(() => {
    if (!visible || !page) return;
    const div = textRef.current!;
    div.replaceChildren();
    let layer: TextLayer | null = null;
    let alive = true;
    page.getTextContent({ includeMarkedContent: true }).then((tc) => {
      if (!alive) return;
      layer = new TextLayer({ textContentSource: tc, container: div, viewport: vp as never });
      layer.render().catch(() => {});
    });
    return () => {
      alive = false;
      layer?.cancel();
    };
  }, [page, vp, visible]);

  useEffect(() => {
    if (!visible || !page || !isBase || !props.link) return;
    const div = annRef.current!;
    div.replaceChildren();
    let alive = true;
    page.getAnnotations({ intent: "display" }).then((annots) => {
      if (!alive) return;
      const v = vp.clone({ dontFlip: true });
      const layer = new AnnotationLayer({ div, page, viewport: v as never, accessibilityManager: null, annotationCanvasMap: null, annotationEditorUIManager: null, structTreeLayer: null } as unknown as ConstructorParameters<typeof AnnotationLayer>[0]);
      // 지운 · 고친 주석의 팝업은 그리지 않는다
      const hidden = new Set(existing.filter((x) => edits.changes[x.key]).map((x) => x.id));
      layer
        .render({
          viewport: v,
          div,
          annotations: annots.filter((a: { subtype: string; id: string; parentId?: string }) => (a.subtype === "Widget" || a.subtype === "Link") && !hidden.has(a.id)),
          page,
          linkService: props.link,
          annotationStorage: props.storage,
          renderForms: true,
          enableScripting: false,
          hasJSActions: false,
          fieldObjects: null,
          imageResourcesPath: "",
        } as unknown as Parameters<AnnotationLayer["render"]>[0])
        .catch(() => {});
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, vp, visible, isBase, props.link, props.storage, renderKey]);

  // ── 좌표
  const toPdf = (clientX: number, clientY: number): [number, number] => {
    const r = boxRef.current!.getBoundingClientRect();
    return vp.convertToPdfPoint(clientX - r.left, clientY - r.top) as [number, number];
  };
  const toView = (r: Rect) => {
    const v = vp.convertToViewportRectangle(r);
    return { left: Math.min(v[0], v[2]), top: Math.min(v[1], v[3]), width: Math.abs(v[2] - v[0]), height: Math.abs(v[3] - v[1]) };
  };

  // ── 그리는 중
  const [draft, setDraft] = useState<{ start: [number, number]; pts: number[]; rect: Rect } | null>(null);
  const [poly, setPoly] = useState<number[] | null>(null);
  const [hover, setHover] = useState<[number, number] | null>(null);
  const [editor, setEditor] = useState<
    | { kind: "freetext" | "addtext"; rect: Rect; text: string; uid?: string; at?: [number, number] }
    | { kind: "edittext"; rect: Rect; text: string; size: number; baseline: number; x: number; font?: string }
    | null
  >(null);
  const [drag, setDrag] = useState<{ handle: Handle; start: [number, number]; box: Rect; cur: Rect } | null>(null);

  const mine = useMemo(() => edits.annots.filter((a) => a.pageKey === entry.key), [edits.annots, entry.key]);
  const contents = useMemo(() => edits.content.filter((c) => c.pageKey === entry.key), [edits.content, entry.key]);
  const fields = useMemo(() => edits.newFields.filter((f) => f.pageKey === entry.key), [edits.newFields, entry.key]);
  const reds = useMemo(() => edits.redactions.filter((r) => r.pageKey === entry.key), [edits.redactions, entry.key]);

  const drawingTool = !["select", "hand", "highlight", "underline", "strikeout", "squiggly", "edittext"].includes(tool);
  const markupTool = ["highlight", "underline", "strikeout", "squiggly", "redact"].includes(tool);

  const finishDraft = (d: { start: [number, number]; pts: number[]; rect: Rect }) => {
    const r = norm(d.rect);
    const small = Math.abs(r[2] - r[0]) < 3 && Math.abs(r[3] - r[1]) < 3;
    const k = entry.key;
    const base = { color: opts.color, width: opts.width, opacity: opts.opacity, author: opts.author };
    const rot = (((page?.rotate ?? 0) + entry.rotate) % 360 + 360) % 360;
    switch (tool) {
      case "ink":
        if (d.pts.length >= 4) acts.addAnnot(k, { ...base, kind: "ink", paths: [d.pts] });
        return;
      case "eraser":
        return;
      case "measure": {
        if (small) return;
        const [x1, y1] = d.start;
        const [x2, y2] = [d.pts[d.pts.length - 2], d.pts[d.pts.length - 1]];
        const mm = (Math.hypot(x2 - x1, y2 - y1) / 72) * 25.4;
        const label = mm >= 100 ? `${(mm / 10).toFixed(2)} cm` : `${mm.toFixed(1)} mm`;
        acts.addAnnot(k, { ...base, kind: "line", points: [x1, y1, x2, y2], lineEnds: ["Butt", "Butt"], text: label, contents: `길이 ${label}`, subject: "거리 재기", width: Math.min(opts.width, 1) });
        return;
      }
      case "line":
      case "arrow":
        if (!small) acts.addAnnot(k, { ...base, kind: "line", points: [d.start[0], d.start[1], d.pts[d.pts.length - 2], d.pts[d.pts.length - 1]], lineEnds: tool === "arrow" ? ["None", "OpenArrow"] : ["None", "None"], fill: opts.fill ?? undefined });
        acts.toolDone();
        return;
      case "square":
      case "circle":
        if (!small) acts.addAnnot(k, { ...base, kind: tool, rect: r, fill: opts.fill ?? undefined });
        acts.toolDone();
        return;
      case "redact": {
        if (!small) acts.addAnnot(k, { kind: "redact", rect: r, fill: [0, 0, 0], color: [0.8, 0, 0], author: opts.author });
        return;
      }
      case "freetext": {
        const rr: Rect = small ? [r[0], r[1] - 40, r[0] + 200, r[1]] : r;
        setEditor({ kind: "freetext", rect: rr, text: "" });
        return;
      }
      case "note": {
        const id = acts.addAnnot(k, { ...base, kind: "note", rect: [r[0], r[3] - 20, r[0] + 20, r[3]], color: opts.color, opacity: 1, contents: "" });
        onSel({ kind: "annot", id, pageKey: k });
        acts.toolDone();
        return;
      }
      case "stamp": {
        const s = opts.stamp;
        if (!s) return;
        const [w, h] = small ? [s.w, s.h] : [r[2] - r[0], r[3] - r[1]];
        const rect: Rect = small ? [r[0] - w / 2, r[1] - h / 2, r[0] + w / 2, r[1] + h / 2] : r;
        const id = acts.addAnnot(k, { kind: "stamp", rect, text: s.text, image: s.image, color: s.color ?? [0.8, 0.1, 0.1], opacity: opts.opacity, author: opts.author, icon: s.image ? "Image" : "" });
        onSel({ kind: "annot", id, pageKey: k });
        acts.toolDone();
        return;
      }
      case "caret":
        acts.addAnnot(k, { ...base, kind: "caret", rect: [r[0] - 5, r[1] - 3, r[0] + 5, r[1] + 7], color: opts.color });
        acts.toolDone();
        return;
      case "link":
        if (!small) acts.requestLink(k, r);
        return;
      case "addtext":
        setEditor({ kind: "addtext", rect: [r[0], r[1] - opts.fontSize * 1.2, r[0] + 220, r[1]], text: "", at: [r[0], r[1] - opts.fontSize] });
        return;
      case "addimage":
        acts.requestImage(k, [r[0], r[1]]);
        return;
      case "whiteout":
        if (!small) acts.addContent(k, { kind: "whiteout", rect: r, fill: opts.fill ?? [1, 1, 1] });
        return;
      case "shape-rect":
      case "shape-ellipse":
        if (!small) acts.addContent(k, { kind: tool === "shape-rect" ? "rect" : "ellipse", rect: r, color: opts.color, fill: opts.fill ?? undefined, width: opts.width, opacity: opts.opacity });
        return;
      case "shape-line":
        if (!small) acts.addContent(k, { kind: "line", points: [d.start[0], d.start[1], d.pts[d.pts.length - 2], d.pts[d.pts.length - 1]], color: opts.color, width: opts.width, opacity: opts.opacity });
        return;
      case "crop":
        if (!small) acts.setCrop(k, r);
        acts.toolDone();
        return;
      case "snapshot":
        if (!small) acts.snapshot(k, r);
        return;
      default:
        if (tool.startsWith("field-")) {
          const kind = tool.slice(6) as NewField["kind"];
          const def: Record<string, [number, number]> = { checkbox: [14, 14], radio: [14, 14], text: [150, 20], combo: [150, 20], list: [150, 60], button: [80, 24], signature: [180, 50] };
          const [w, h] = def[kind] ?? [120, 20];
          acts.requestField(k, kind, small ? [r[0], r[1] - h, r[0] + w, r[1]] : r);
          void rot;
        }
    }
  };

  // 글자 선택으로 표시 (형광펜 등)
  const markSelection = () => {
    const s = window.getSelection();
    if (!s || s.isCollapsed || !textRef.current) return false;
    const range = s.getRangeAt(0);
    if (!textRef.current.contains(range.commonAncestorContainer)) return false;
    const box = boxRef.current!.getBoundingClientRect();
    const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0.5 && r.height > 0.5);
    // 같은 줄 사각형 합치기
    const lines: DOMRect[] = [];
    for (const r of rects.sort((a, b) => a.top - b.top || a.left - b.left)) {
      const last = lines[lines.length - 1];
      if (last && Math.abs(last.top - r.top) < r.height * 0.5 && r.left <= last.right + r.height) {
        const right = Math.max(last.right, r.right);
        const top = Math.min(last.top, r.top);
        const bottom = Math.max(last.bottom, r.bottom);
        lines[lines.length - 1] = new DOMRect(last.left, top, right - last.left, bottom - top);
      } else lines.push(r);
    }
    const quads: number[] = [];
    for (const r of lines) {
      const p = (x: number, y: number) => vp.convertToPdfPoint(x - box.left, y - box.top) as [number, number];
      const ul = p(r.left, r.top);
      const ur = p(r.right, r.top);
      const ll = p(r.left, r.bottom);
      const lr = p(r.right, r.bottom);
      quads.push(...ul, ...ur, ...ll, ...lr);
    }
    if (!quads.length) return false;
    const text = s.toString();
    s.removeAllRanges();
    if (tool === "redact") acts.addAnnot(entry.key, { kind: "redact", quads, rect: bboxOf(quads) ?? undefined, fill: [0, 0, 0], color: [0.8, 0, 0], author: opts.author });
    else acts.addAnnot(entry.key, { kind: tool as "highlight", quads, color: opts.color, opacity: tool === "highlight" ? Math.min(opts.opacity, 1) : opts.opacity, author: opts.author, contents: "", subject: text.slice(0, 200) });
    return true;
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || editor) return;
    const p = toPdf(e.clientX, e.clientY);
    if (tool === "polygon" || tool === "polyline" || tool === "area") {
      setPoly((v) => [...(v ?? []), p[0], p[1]]);
      return;
    }
    if (tool === "eraser") {
      // 펜 주석 지우기
      const hit = mine.find((a) => a.kind === "ink" && (a.paths ?? []).some((path) => near(path, p, Math.max(4, (a.width ?? 1) * 2))));
      if (hit) acts.removeAnnot(hit.uid);
      const ex = existing.find((x) => x.subtype === "Ink" && !edits.changes[x.key] && x.model?.paths?.some((path) => near(path, p, 4)));
      if (ex) acts.changeExisting(ex.key, { delete: true });
      return;
    }
    if (!drawingTool) return;
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    setDraft({ start: p, pts: [p[0], p[1]], rect: [p[0], p[1], p[0], p[1]] });
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const p = toPdf(e.clientX, e.clientY);
    if (poly) setHover(p);
    if (drag) {
      const dx = p[0] - drag.start[0];
      const dy = p[1] - drag.start[1];
      const b = drag.box;
      let r: Rect = [...b] as Rect;
      if (drag.handle === "move") r = [b[0] + dx, b[1] + dy, b[2] + dx, b[3] + dy];
      else {
        // 화면 방향 핸들 → PDF 좌표 (회전한 쪽은 바뀐다): 가까운 모서리를 옮긴다
        const v = vp.convertToViewportRectangle(b);
        const box = boxRef.current!.getBoundingClientRect();
        const sx = e.clientX - box.left;
        const sy = e.clientY - box.top;
        let [l, t, rr, bb] = [Math.min(v[0], v[2]), Math.min(v[1], v[3]), Math.max(v[0], v[2]), Math.max(v[1], v[3])];
        if (drag.handle.includes("w")) l = sx;
        if (drag.handle.includes("e")) rr = sx;
        if (drag.handle.includes("n")) t = sy;
        if (drag.handle.includes("s")) bb = sy;
        const a = vp.convertToPdfPoint(l, t) as [number, number];
        const c = vp.convertToPdfPoint(rr, bb) as [number, number];
        r = norm([a[0], a[1], c[0], c[1]]);
      }
      setDrag({ ...drag, cur: r });
      return;
    }
    if (!draft) return;
    setDraft({ ...draft, pts: [...draft.pts, p[0], p[1]], rect: [draft.start[0], draft.start[1], p[0], p[1]] });
  };
  const onPointerUp = () => {
    if (drag) {
      commitDrag(drag);
      setDrag(null);
      return;
    }
    if (!draft) return;
    const d = draft;
    setDraft(null);
    finishDraft(d);
  };

  const commitDrag = (d: { handle: Handle; box: Rect; cur: Rect }) => {
    if (!sel || sel.pageKey !== entry.key) return;
    const same = d.box.every((v, i) => Math.abs(v - d.cur[i]) < 0.01);
    if (same) return;
    if (sel.kind === "annot") {
      const a = mine.find((x) => x.uid === sel.id);
      if (a) acts.updateAnnot(a.uid, transformAnnot(a, d.box, d.cur));
    } else if (sel.kind === "content") {
      const c = contents.find((x) => x.uid === sel.id);
      if (c) acts.updateContent(c.uid, moveContent(c, d.box, d.cur));
    } else if (sel.kind === "field") {
      acts.updateField(sel.id, { rect: d.cur });
    } else if (sel.kind === "existing") {
      const x = existing.find((e) => e.key === sel.id);
      if (!x) return;
      const prev = edits.changes[x.key];
      if (x.model) {
        const cur = prev?.replace ?? { ...x.model, page: 0 };
        const box = annotBox(cur) ?? x.rect;
        acts.changeExisting(x.key, { replace: { ...transformAnnot(cur, box, transformBox(box, d.box, d.cur)), page: 0 } });
      } else {
        const box = prev?.rect ?? x.rect;
        acts.changeExisting(x.key, { rect: transformBox(box, d.box, d.cur) });
      }
    }
  };

  const onMouseUp = () => {
    if (markupTool && !draft) markSelection();
  };

  // 글자 고치기: 글자 층의 span 을 누르면
  const onTextClick = (e: React.MouseEvent) => {
    if (tool !== "edittext") return;
    const span = (e.target as HTMLElement).closest("span");
    if (!span || !textRef.current?.contains(span) || !span.textContent) return;
    const box = boxRef.current!.getBoundingClientRect();
    const r = span.getBoundingClientRect();
    const a = vp.convertToPdfPoint(r.left - box.left, r.top - box.top) as [number, number];
    const b = vp.convertToPdfPoint(r.right - box.left, r.bottom - box.top) as [number, number];
    const rect = norm([a[0], a[1], b[0], b[1]]);
    const size = Math.max(4, (Math.abs(rect[3] - rect[1]) || 10) / 1.15);
    const font = span.style.fontFamily || undefined;
    setEditor({ kind: "edittext", rect, text: span.textContent, size, baseline: rect[1] + size * 0.22, x: rect[0], font: font && /serif|명조|batang|바탕/i.test(font) ? "바탕" : undefined });
  };

  const commitEditor = (text: string) => {
    const ed = editor;
    setEditor(null);
    if (!ed) return;
    const k = entry.key;
    if (ed.kind === "freetext") {
      if (!text.trim()) return;
      const r = norm(ed.rect);
      const rot = (((page?.rotate ?? 0) + entry.rotate) % 360 + 360) % 360;
      const bw = rot === 90 || rot === 270 ? r[3] - r[1] : r[2] - r[0];
      const lines = wrapText(text, bw - 4, opts.fontSize, opts.font, opts.bold);
      const need = lines.length * opts.fontSize * 1.2 + 6;
      const rect: Rect = rot === 90 || rot === 270 ? r : [r[0], Math.min(r[1], r[3] - need), r[2], r[3]];
      if (ed.uid) acts.updateAnnot(ed.uid, { text: lines.join("\n"), contents: text, rect });
      else {
        const id = acts.addAnnot(k, { kind: "freetext", rect, text: lines.join("\n"), contents: text, font: opts.font, fontSize: opts.fontSize, textColor: opts.textColor, bold: opts.bold, color: opts.fill ? opts.color : undefined, width: opts.fill ? 1 : 0, fill: opts.fill ?? undefined, opacity: opts.opacity, author: opts.author, rotation: rot });
        onSel({ kind: "annot", id, pageKey: k });
      }
      acts.toolDone();
    } else if (ed.kind === "addtext") {
      if (ed.uid) {
        acts.updateContent(ed.uid, { lines: text.split("\n") });
        return;
      }
      if (!text.trim()) return;
      const at = ed.at ?? [ed.rect[0], ed.rect[3] - opts.fontSize];
      const id = acts.addContent(k, { kind: "text", x: at[0], y: at[1], lines: text.split("\n"), font: opts.font, size: opts.fontSize, color: opts.textColor, bold: opts.bold, opacity: opts.opacity, rotate: -(((page?.rotate ?? 0) + entry.rotate) % 360) });
      onSel({ kind: "content", id, pageKey: k });
    } else if (ed.kind === "edittext") {
      if (text === ed.text) return;
      acts.editText(k, { rect: ed.rect, text, size: ed.size, baseline: ed.baseline, x: ed.x, font: ed.font });
    }
  };

  // 다각형 끝내기
  const finishPoly = () => {
    if (poly && poly.length >= 6 && tool === "area") {
      // 넓이 (신발끈 공식) · 둘레
      let a2 = 0;
      let per = 0;
      const n = poly.length / 2;
      for (let i = 0; i < n; i++) {
        const [x1, y1] = [poly[i * 2], poly[i * 2 + 1]];
        const [x2, y2] = [poly[((i + 1) % n) * 2], poly[((i + 1) % n) * 2 + 1]];
        a2 += x1 * y2 - x2 * y1;
        per += Math.hypot(x2 - x1, y2 - y1);
      }
      const k = 25.4 / 72;
      const area = (Math.abs(a2) / 2) * k * k;
      const label = area >= 10000 ? `${(area / 100).toFixed(2)} cm²` : `${area.toFixed(0)} mm²`;
      acts.addAnnot(entry.key, { kind: "polygon", points: poly, color: opts.color, fill: opts.fill ?? undefined, width: Math.min(opts.width, 1), opacity: opts.opacity, author: opts.author, text: label, contents: `넓이 ${label} · 둘레 ${(per * k).toFixed(1)} mm`, subject: "넓이 재기" });
      setPoly(null);
      setHover(null);
      return;
    }
    if (poly && poly.length >= 4) acts.addAnnot(entry.key, { kind: tool as "polygon", points: poly, color: opts.color, fill: opts.fill ?? undefined, width: opts.width, opacity: opts.opacity, author: opts.author });
    setPoly(null);
    setHover(null);
  };
  useEffect(() => {
    if (tool !== "polygon" && tool !== "polyline" && tool !== "area") setPoly(null);
  }, [tool]);

  // ── 고른 것의 상자
  const selBox: Rect | null = useMemo(() => {
    if (!sel || sel.pageKey !== entry.key) return null;
    if (sel.kind === "annot") {
      const a = mine.find((x) => x.uid === sel.id);
      return a ? annotBox(a) : null;
    }
    if (sel.kind === "content") {
      const c = contents.find((x) => x.uid === sel.id);
      return c ? contentBox(c, measure) : null;
    }
    if (sel.kind === "field") {
      const f = fields.find((x) => x.uid === sel.id);
      return f ? norm(f.rect) : null;
    }
    const x = existing.find((e) => e.key === sel.id);
    if (!x) return null;
    const ch = edits.changes[x.key];
    if (ch?.replace) return annotBox(ch.replace);
    return ch?.rect ? norm(ch.rect) : x.rect;
  }, [sel, entry.key, mine, contents, fields, existing, edits.changes]);
  const shownBox = drag ? drag.cur : selBox;

  const startDrag = (handle: Handle) => (e: React.PointerEvent) => {
    if (!selBox || e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    boxRef.current?.setPointerCapture(e.pointerId);
    setDrag({ handle, start: toPdf(e.clientX, e.clientY), box: selBox, cur: selBox });
  };

  const selectable = tool === "select";
  const pick = (s: Sel) => (e: React.PointerEvent) => {
    if (!selectable || e.button !== 0) return;
    e.stopPropagation();
    onSel(s);
    if (s) {
      const box = boxFor(s);
      if (box) {
        boxRef.current?.setPointerCapture(e.pointerId);
        setDrag({ handle: "move", start: toPdf(e.clientX, e.clientY), box, cur: box });
      }
    }
  };
  const boxFor = (s: NonNullable<Sel>): Rect | null => {
    if (s.kind === "annot") return annotBox(mine.find((x) => x.uid === s.id) ?? ({} as never));
    if (s.kind === "content") {
      const c = contents.find((x) => x.uid === s.id);
      return c ? contentBox(c, measure) : null;
    }
    if (s.kind === "field") {
      const f = fields.find((x) => x.uid === s.id);
      return f ? norm(f.rect) : null;
    }
    const x = existing.find((e) => e.key === s.id);
    if (!x) return null;
    const ch = edits.changes[x.key];
    return ch?.replace ? annotBox(ch.replace) : ch?.rect ? norm(ch.rect) : x.rect;
  };

  const m = vp.transform;
  const matrix = `matrix(${m.join(" ")})`;
  const cursor = tool === "hand" ? "grab" : tool === "edittext" ? "text" : drawingTool ? "crosshair" : undefined;

  useLayoutEffect(() => {
    props.onSize?.(entry.key, width, height);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [width, height]);

  const editorStyle = editor ? toView(editor.rect) : null;

  return (
    <div
      ref={boxRef}
      className={`pdf-page${dark ? " is-dark" : ""}${tool === "edittext" ? " is-edittext" : ""}`}
      data-page={props.index}
      style={{ width, height, cursor, ["--scale-factor" as string]: vp.scale, ["--total-scale-factor" as string]: vp.scale }}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onMouseUp={onMouseUp}
      onClick={onTextClick}
      onDoubleClick={() => poly && finishPoly()}
    >
      {entry.src < 0 ? <div className="pdf-page__blank" /> : <canvas ref={canvasRef} className="pdf-page__canvas" style={{ width, height }} />}
      {!rendered && entry.src >= 0 && <div className="pdf-page__loading">{props.index + 1}</div>}
      <div ref={textRef} className={`textLayer${["select", "highlight", "underline", "strikeout", "squiggly", "redact", "edittext"].includes(tool) ? "" : " is-off"}`} />
      <div ref={annRef} className={`annotationLayer${tool === "select" || tool === "hand" ? "" : " is-off"}`} />
      {/* 형광펜은 곱하기로 섞어 글자가 비치게 (따로 층) */}
      <svg className="pdf-page__marks" width={width} height={height}>
        <g transform={matrix}>
          {mine.filter((a) => a.kind === "highlight").map((a) => (
            <AnnotShape key={a.uid} a={a} />
          ))}
          {existing.map((x) => {
            const ch = edits.changes[x.key];
            return ch?.replace?.kind === "highlight" && !ch.delete ? <AnnotShape key={x.key} a={ch.replace} /> : null;
          })}
          {hits.map((r, i) => (
            <rect key={`h${i}`} x={r[0]} y={r[1]} width={r[2] - r[0]} height={r[3] - r[1]} fill={props.current && r === props.current ? "rgb(255,150,40)" : "rgb(255,220,60)"} />
          ))}
        </g>
      </svg>
      <svg className="pdf-page__svg" width={width} height={height} style={{ pointerEvents: drawingTool ? "auto" : "none" }} onPointerDown={onPointerDown}>
        {drawingTool && <rect x={0} y={0} width={width} height={height} fill="transparent" />}
        <g transform={matrix}>
          {/* 고친 원래 주석 (새 모양) */}
          {existing.map((x) => {
            const ch = edits.changes[x.key];
            if (!ch || ch.delete) return null;
            if (ch.replace) return <g key={x.key} onPointerDown={pick({ kind: "existing", id: x.key, pageKey: entry.key })} style={{ pointerEvents: selectable ? "visiblePainted" : "none" }}>{ch.replace.kind === "highlight" ? <HitBox a={ch.replace} /> : <AnnotShape a={ch.replace} />}</g>;
            if (ch.rect) return <rect key={x.key} x={Math.min(ch.rect[0], ch.rect[2])} y={Math.min(ch.rect[1], ch.rect[3])} width={Math.abs(ch.rect[2] - ch.rect[0])} height={Math.abs(ch.rect[3] - ch.rect[1])} fill="rgba(80,120,255,0.12)" stroke="#5078ff" strokeDasharray="4 3" strokeWidth={1 / vp.scale} />;
            return null;
          })}
          {/* 가리기 (칠하지 않는 것은 글자 고치기: 원래 글자를 흰색으로 덮어 보인다) */}
          {reds.map((r) => r.rects.map((x, i) => <rect key={`${r.uid}${i}`} x={x[0]} y={x[1]} width={x[2] - x[0]} height={x[3] - x[1]} fill={r.fill ? toCss(r.fill) : "#ffffff"} />))}
          {contents.map((c) => (
            <g key={c.uid} onPointerDown={pick({ kind: "content", id: c.uid, pageKey: entry.key })} style={{ pointerEvents: selectable ? "visiblePainted" : "none" }}>
              <ContentShape c={c} />
              {selectable && (() => {
                const b = contentBox(c, measure);
                return b ? <rect x={b[0]} y={b[1]} width={b[2] - b[0]} height={b[3] - b[1]} fill="transparent" /> : null;
              })()}
            </g>
          ))}
          {mine.map((a) => (
            <g key={a.uid} onPointerDown={pick({ kind: "annot", id: a.uid, pageKey: entry.key })} style={{ pointerEvents: selectable ? "visiblePainted" : "none" }}>
              {a.kind === "highlight" ? <HitBox a={a} /> : <AnnotShape a={a} />}
              {selectable && a.kind !== "ink" && a.kind !== "line" && (() => {
                const b = annotBox(a);
                return b ? <rect x={b[0]} y={b[1]} width={b[2] - b[0]} height={b[3] - b[1]} fill="transparent" /> : null;
              })()}
            </g>
          ))}
          {fields.map((f) => {
            const r = norm(f.rect);
            return (
              <g key={f.uid} onPointerDown={pick({ kind: "field", id: f.uid, pageKey: entry.key })} style={{ pointerEvents: selectable ? "visiblePainted" : "none" }}>
                {f.kind === "radio" ? <ellipse cx={(r[0] + r[2]) / 2} cy={(r[1] + r[3]) / 2} rx={(r[2] - r[0]) / 2} ry={(r[3] - r[1]) / 2} fill="rgba(200,220,255,0.6)" stroke="#555" strokeWidth={0.8} /> : <rect x={r[0]} y={r[1]} width={r[2] - r[0]} height={r[3] - r[1]} fill="rgba(200,220,255,0.6)" stroke="#555" strokeWidth={0.8} />}
                {(f.checked || f.kind === "button" || f.value) && (
                  <text transform={`matrix(1 0 0 -1 ${r[0] + 3} ${r[1] + (r[3] - r[1]) * 0.3})`} fontSize={Math.min(12, (r[3] - r[1]) * 0.7)} fontFamily={cssFont()}>
                    {f.kind === "checkbox" || f.kind === "radio" ? "✓" : f.kind === "button" ? f.label || "단추" : f.value}
                  </text>
                )}
              </g>
            );
          })}
          {/* 고를 수 있는 원래 주석 */}
          {selectable &&
            existing
              .filter((x) => !x.isWidget && x.subtype !== "Link" && x.subtype !== "Popup" && !edits.changes[x.key]?.delete && !edits.changes[x.key]?.replace)
              .map((x) => {
                const r = edits.changes[x.key]?.rect ? norm(edits.changes[x.key]!.rect!) : x.rect;
                return <rect key={x.key} x={r[0]} y={r[1]} width={r[2] - r[0]} height={r[3] - r[1]} fill="transparent" style={{ pointerEvents: "all", cursor: "pointer" }} onPointerDown={pick({ kind: "existing", id: x.key, pageKey: entry.key })} />;
              })}
          {/* 그리는 중 */}
          {draft && <Draft tool={tool} d={draft} opts={opts} scale={vp.scale} />}
          {poly && <polyline points={[...poly, ...(hover ?? [])].join(" ")} fill={tool !== "polyline" && opts.fill ? toCss(opts.fill) : "none"} stroke={toCss(opts.color)} strokeWidth={opts.width} />}
          {draft && tool === "measure" && (() => {
            const e = [draft.pts[draft.pts.length - 2], draft.pts[draft.pts.length - 1]];
            const mm = (Math.hypot(e[0] - draft.start[0], e[1] - draft.start[1]) / 72) * 25.4;
            return <text transform={`matrix(1 0 0 -1 ${e[0] + 4} ${e[1] + 4})`} fontSize={13 / vp.scale} fill="#c00">{mm.toFixed(1)} mm</text>;
          })()}
        </g>
      </svg>
      {shownBox && selectable && (
        <div className="pdf-sel" style={toView(shownBox)} onPointerDown={startDrag("move")}>
          {HANDLES.map((h) => (
            <span key={h} className={`pdf-sel__h pdf-sel__h--${h}`} onPointerDown={startDrag(h)} />
          ))}
        </div>
      )}
      {editor && editorStyle && (
        <InlineEditor
          style={{ ...editorStyle, fontSize: (editor.kind === "edittext" ? editor.size : opts.fontSize) * vp.scale, fontFamily: cssFont(editor.kind === "edittext" ? editor.font : opts.font), fontWeight: opts.bold ? 700 : 400, color: toCss(opts.textColor) }}
          initial={editor.text}
          multiline={editor.kind !== "edittext"}
          onCommit={commitEditor}
          onCancel={() => setEditor(null)}
        />
      )}
    </div>
  );
}

/** 형광펜 고르기 영역 (그림은 곱하기 층에서) */
function HitBox({ a }: { a: Omit<NewAnnot, "page"> }) {
  const b = annotBox(a);
  return b ? <rect x={b[0]} y={b[1]} width={b[2] - b[0]} height={b[3] - b[1]} fill="transparent" /> : null;
}

function transformBox(box: Rect, from: Rect, to: Rect): Rect {
  const sx = (to[2] - to[0]) / Math.max(0.01, from[2] - from[0]);
  const sy = (to[3] - to[1]) / Math.max(0.01, from[3] - from[1]);
  const b = norm(box);
  return [to[0] + (b[0] - from[0]) * sx, to[1] + (b[1] - from[1]) * sy, to[0] + (b[2] - from[0]) * sx, to[1] + (b[3] - from[1]) * sy];
}

function near(path: number[], p: [number, number], d: number) {
  for (let i = 0; i + 1 < path.length; i += 2) if (Math.hypot(path[i] - p[0], path[i + 1] - p[1]) < d) return true;
  return false;
}

function Draft({ tool, d, opts, scale }: { tool: Tool; d: { start: [number, number]; pts: number[]; rect: Rect }; opts: ToolOpts; scale: number }) {
  const r = norm(d.rect);
  const stroke = toCss(opts.color);
  const thin = 1 / scale;
  const end: [number, number] = [d.pts[d.pts.length - 2], d.pts[d.pts.length - 1]];
  switch (tool) {
    case "ink":
      return <path d={smoothPath(d.pts)} fill="none" stroke={stroke} strokeWidth={opts.width} strokeLinecap="round" strokeLinejoin="round" opacity={opts.opacity} />;
    case "line":
    case "arrow":
    case "measure":
    case "shape-line":
      return <line x1={d.start[0]} y1={d.start[1]} x2={end[0]} y2={end[1]} stroke={stroke} strokeWidth={opts.width} />;
    case "circle":
    case "shape-ellipse":
      return <ellipse cx={(r[0] + r[2]) / 2} cy={(r[1] + r[3]) / 2} rx={(r[2] - r[0]) / 2} ry={(r[3] - r[1]) / 2} fill={opts.fill ? toCss(opts.fill) : "none"} stroke={stroke} strokeWidth={opts.width} />;
    case "redact":
      return <rect x={r[0]} y={r[1]} width={r[2] - r[0]} height={r[3] - r[1]} fill="rgba(0,0,0,0.2)" stroke="#cc0000" strokeWidth={thin} />;
    case "whiteout":
      return <rect x={r[0]} y={r[1]} width={r[2] - r[0]} height={r[3] - r[1]} fill="#fff" stroke="#999" strokeWidth={thin} />;
    default:
      return <rect x={r[0]} y={r[1]} width={r[2] - r[0]} height={r[3] - r[1]} fill={tool === "square" || tool === "shape-rect" ? (opts.fill ? toCss(opts.fill) : "none") : "rgba(80,120,255,0.1)"} stroke={tool === "square" || tool === "shape-rect" ? stroke : "#5078ff"} strokeWidth={tool === "square" || tool === "shape-rect" ? opts.width : thin} strokeDasharray={tool === "square" || tool === "shape-rect" ? undefined : `${4 * thin} ${3 * thin}`} />;
  }
}

function InlineEditor({ style, initial, multiline, onCommit, onCancel }: { style: React.CSSProperties; initial: string; multiline: boolean; onCommit: (t: string) => void; onCancel: () => void }) {
  const [text, setText] = useState(initial);
  const ref = useRef<HTMLTextAreaElement>(null);
  const done = useRef(false);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  const commit = () => {
    if (done.current) return;
    done.current = true;
    onCommit(text);
  };
  return (
    <textarea
      ref={ref}
      className="pdf-editor"
      style={{ ...style, minHeight: style.height, height: "auto" }}
      value={text}
      rows={Math.max(1, text.split("\n").length)}
      onChange={(e) => setText(e.target.value)}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") {
          done.current = true;
          onCancel();
        }
        if (e.key === "Enter" && (!multiline || e.ctrlKey)) {
          e.preventDefault();
          commit();
        }
      }}
      onBlur={commit}
    />
  );
}

export default memo(PdfPageView);

/** pdf.js 주석 데이터 → 우리 모델 (고칠 수 있는 종류만) */
export function fromPdfjs(a: Record<string, unknown>): Omit<NewAnnot, "page"> | null {
  const color = a.color ? (Array.from(a.color as ArrayLike<number>).map((v) => v / 255) as Rgb) : undefined;
  const contents = ((a.contentsObj as { str?: string })?.str ?? "") as string;
  const author = ((a.titleObj as { str?: string })?.str ?? "") as string;
  const opacity = typeof a.opacity === "number" ? (a.opacity as number) : undefined;
  const width = (a.borderStyle as { width?: number })?.width ?? 1;
  const rect = a.rect as Rect;
  const flat = (v: unknown): number[] => {
    if (!v) return [];
    if (Array.isArray(v) && v.length && typeof v[0] === "object" && v[0] !== null && "x" in (v[0] as object)) return (v as { x: number; y: number }[]).flatMap((p) => [p.x, p.y]);
    if (Array.isArray(v) && v.length && (Array.isArray(v[0]) || ArrayBuffer.isView(v[0]))) return (v as ArrayLike<number>[]).flatMap((q) => Array.from(q));
    return Array.from(v as ArrayLike<number>);
  };
  const common = { color, contents, author, opacity };
  switch (a.subtype) {
    case "Highlight":
    case "Underline":
    case "StrikeOut":
    case "Squiggly": {
      let quads = flat(a.quadPoints);
      // pdf.js 4: [x1,y1(UL) ... ] 순서가 맞지 않으면 그대로 쓴다
      if (!quads.length) quads = [rect[0], rect[3], rect[2], rect[3], rect[0], rect[1], rect[2], rect[1]];
      return { ...common, kind: (a.subtype as string).toLowerCase() as "highlight", quads };
    }
    case "Text":
      return { ...common, kind: "note", rect: [rect[0], rect[3] - 20, rect[0] + 20, rect[3]], icon: (a.name as string) || "Comment" };
    case "Ink": {
      const lists = (a.inkLists as unknown[]) ?? [];
      return { ...common, kind: "ink", paths: lists.map((l) => flat(l)), width };
    }
    case "Line":
      return { ...common, kind: "line", points: Array.from((a.lineCoordinates as number[]) ?? []), width, lineEnds: (a.lineEndings as [string, string]) ?? ["None", "None"] };
    case "Square":
    case "Circle":
      return { ...common, kind: a.subtype === "Square" ? "square" : "circle", rect, width, fill: a.interiorColor ? (Array.from(a.interiorColor as ArrayLike<number>).map((v) => v / 255) as Rgb) : undefined };
    case "Polygon":
    case "PolyLine":
      return { ...common, kind: a.subtype === "Polygon" ? "polygon" : "polyline", points: flat(a.vertices), width };
    case "FreeText": {
      const lines = (a.textContent as string[]) ?? [];
      const da = a.defaultAppearanceData as { fontSize?: number; fontColor?: ArrayLike<number> } | undefined;
      const ts = a.textStyle as { fontSize?: number; color?: ArrayLike<number> } | undefined;
      const tc = ts?.color ?? da?.fontColor;
      return { ...common, kind: "freetext", rect, text: lines.join("\n") || contents, fontSize: ts?.fontSize || da?.fontSize || 12, textColor: tc ? (Array.from(tc).map((v) => v / 255) as Rgb) : [0, 0, 0], color: undefined, width: 0, fill: color };
    }
  }
  return null;
}
