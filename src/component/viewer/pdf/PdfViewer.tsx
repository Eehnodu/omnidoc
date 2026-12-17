/** PDF 보기 · 편집: pdf.js 로 그리고, 고친 내용은 모아 두었다가 저장할 때 Rust 가 적용한다. */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight,
  BookMarked,
  Brush,
  Circle,
  Columns2,
  Copy,
  Crop,
  Eraser,
  Eye,
  FileDown,
  FileImage,
  FileLock2,
  FilePlus2,
  FileText,
  FileX2,
  Files,
  Fullscreen,
  Hand,
  Highlighter,
  Image as ImageIcon,
  Info,
  Layers,
  Link2,
  ListOrdered,
  Maximize,
  MessageSquare,
  Minus,
  Moon,
  MousePointer2,
  Paperclip,
  PenLine,
  PenTool,
  Pentagon,
  Printer,
  Redo2,
  RectangleHorizontal,
  RotateCcw,
  RotateCw,
  Save,
  SaveAll,
  ScanLine,
  Scissors,
  Search,
  Shield,
  ShieldCheck,
  Signature,
  Square,
  SquareCheck,
  Stamp,
  StickyNote,
  Strikethrough,
  TextCursorInput,
  Trash2,
  Type,
  Underline,
  Undo2,
  Volume2,
  Waves,
  ZoomIn,
  ZoomOut,
  CircleDot,
  List,
  ChevronsUpDown,
  MousePointerClick,
  PenSquare,
  Spline,
  Baseline,
  Droplets,
  Hash,
  Wand2,
  Minimize2,
  Ruler,
  GitCompare,
  Table2,
  ScanText,
  SquareDashed,
} from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { DocumentInfo } from "../../../types/document";
import { AnnotChange, ContentItem, NewAnnot, NewField, PdfMeta, Rect, Rgb, ViewPrefs } from "../../../types/pdf";
import { newXlsxDocument, pdfExportDocx, saveXlsxDocument, ocrLanguages, pdfOcr, pdfFonts, pdfMeta, pdfPreviewBytes, pickExportPath, pickFolder, pickImagePaths, pickPdfPaths, pickSavePath, pickAnyPath, readFileBase64, readPdfBytes, saveBinaryFile, savePdfDocument, saveTextFile } from "../../../api/document";
import { formatNumber } from "../../../lib/format";
import PrintRoot from "../../convert/PrintRoot";
import ViewerShell, { ViewerError, ViewerLoading } from "../ViewerShell";
import SheetRibbon, { RibbonTab } from "../sheet/SheetRibbon";
import PdfPage, { CSS_UNITS, Existing, fromPdfjs, PageActs, Sel, Tool, ToolOpts } from "./PdfPage";
import { annotBox, Edits, fromHex, pageLabels, imageFromDataUrl, initialEdits, isDirty, Keyed, moveContent, OutlineNode, PageEntry, toHex, toPdfEdits, transformAnnot, uid } from "./model";
import { isPasswordError, LinkService, openPdf, pageText, PDFDocumentProxy, PDFPageProxy, renderPage } from "./pdfjs";
import { Viewport } from "./viewport";
import { AttachmentRow, AttachmentsPanel, CommentRow, commentRows, CommentsPanel, ComparePanel, LayersPanel, OutlinePanel, PagesPanel, SignaturesPanel } from "./panels";
import { Change, compareDocs } from "./compare";
import { fromXfdf, toXfdf } from "./xfdf";
import {
  BackgroundDialog,
  BlankPagesDialog,
  ExportImagesDialog,
  ExtractDialog,
  FieldDialog,
  HeaderFooterDialog,
  LinkDialog,
  PageGeom,
  PageLabelsDialog,
  PasswordPrompt,
  PropertiesDialog,
  SanitizeDialog,
  OcrDialog,
  SecurityDialog,
  SignatureDialog,
  SplitDialog,
  StampDialog,
  WatermarkDialog,
} from "./dialogs";
import { DEFAULT_FONT, wrapText } from "./fonts";
import { pagePieces, toLines, toParagraphs, toTable } from "./layout";
import { addSheet, updateSheet } from "../sheet/model";
import type { Row } from "../../../types/sheet";
import "pdfjs-dist/web/pdf_viewer.css";
import "../../../styles/pdf.css";

interface Props {
  doc: DocumentInfo;
  onStatus: (details: string[]) => void;
  onModified?: (modified: boolean) => void;
  onReopen?: (path: string) => void;
}

type Loaded = { status: "loading" } | { status: "password"; error?: string } | { status: "error"; message: string } | { status: "ready"; pdf: PDFDocumentProxy; bytes: Uint8Array; password: string; meta: PdfMeta | null };

export default function PdfViewer({ doc, onStatus, onModified, onReopen }: Props) {
  const [state, setState] = useState<Loaded>({ status: "loading" });
  const [version, setVersion] = useState(0);
  const pw = useRef("");
  const load = useCallback(
    async (password: string) => {
      try {
        const bytes = await readPdfBytes(doc.path);
        const pdf = await openPdf(bytes, password);
        pw.current = password;
        const meta = await pdfMeta(doc.path, password).catch(() => null);
        setState({ status: "ready", pdf, bytes, password, meta });
      } catch (e) {
        if (isPasswordError(e)) setState({ status: "password", error: password ? "암호가 맞지 않습니다." : undefined });
        else setState({ status: "error", message: `PDF 를 열 수 없습니다: ${e instanceof Error ? e.message : String(e)}` });
      }
    },
    [doc.path],
  );
  useEffect(() => {
    void load(pw.current);
  }, [load, version]);
  useEffect(() => () => onModified?.(false), [onModified]);
  if (state.status === "loading") return <ViewerLoading />;
  if (state.status === "error") return <ViewerError message={state.message} />;
  if (state.status === "password") return <PasswordPrompt name={doc.name} error={state.error} onSubmit={(p) => void load(p)} />;
  return (
    <PdfEditor
      key={version}
      info={doc}
      pdf={state.pdf}
      bytes={state.bytes}
      password={state.password}
      meta={state.meta}
      onStatus={onStatus}
      onModified={onModified}
      onReopen={onReopen}
      onReload={(p) => {
        if (p !== undefined) pw.current = p;
        setState({ status: "loading" });
        setVersion((v) => v + 1);
      }}
    />
  );
}

type Dlg =
  | null
  | { kind: "props" }
  | { kind: "security" }
  | { kind: "watermark" | "header" | "pagenum" | "bates" | "background"; geoms: PageGeom[] }
  | { kind: "labels" }
  | { kind: "blank" }
  | { kind: "split" }
  | { kind: "images" }
  | { kind: "extract" }
  | { kind: "link"; pageKey: string; rect: Rect }
  | { kind: "field"; pageKey: string; field: Omit<NewField, "page">; uid?: string }
  | { kind: "stamp" }
  | { kind: "signature" }
  | { kind: "sanitize" }
  | { kind: "ocr"; languages: string[] };

type Panel = "pages" | "outline" | "comments" | "attachments" | "layers" | "signatures" | "compare";

interface History {
  past: Edits[];
  present: Edits;
  future: Edits[];
}

const OPTS_KEY = "omnidoc.pdfTool";
const DEFAULT_OPTS: ToolOpts = { color: [0.9, 0.1, 0.1], fill: null, width: 2, opacity: 1, font: DEFAULT_FONT, fontSize: 12, textColor: [0, 0, 0], bold: false, stamp: null, image: null, author: "" };
const MARK_COLORS: Partial<Record<Tool, Rgb>> = { highlight: [1, 0.9, 0], underline: [0.1, 0.5, 0.1], strikeout: [0.85, 0.1, 0.1], squiggly: [0.1, 0.4, 0.9] };

function PdfEditor({ info, pdf, bytes, password, meta, onStatus, onModified, onReopen, onReload }: { info: DocumentInfo; pdf: PDFDocumentProxy; bytes: Uint8Array; password: string; meta: PdfMeta | null; onStatus: Props["onStatus"]; onModified?: Props["onModified"]; onReopen?: Props["onReopen"]; onReload: (password?: string) => void }) {
  const [hist, setHist] = useState<History>(() => ({ past: [], present: initialEdits(pdf.numPages), future: [] }));
  const edits = hist.present;
  const commit = useCallback((f: (e: Edits) => Edits) => setHist((h) => ({ past: [...h.past.slice(-100), h.present], present: f(h.present), future: [] })), []);
  const undo = () => setHist((h) => (h.past.length ? { past: h.past.slice(0, -1), present: h.past[h.past.length - 1], future: [h.present, ...h.future] } : h));
  const redo = () => setHist((h) => (h.future.length ? { past: [...h.past, h.present], present: h.future[0], future: h.future.slice(1) } : h));

  const [tool, setToolRaw] = useState<Tool>("select");
  const [sticky, setSticky] = useState(false);
  const [opts, setOpts] = useState<ToolOpts>(() => {
    try {
      return { ...DEFAULT_OPTS, ...JSON.parse(localStorage.getItem(OPTS_KEY) ?? "{}"), stamp: null, image: null };
    } catch {
      return DEFAULT_OPTS;
    }
  });
  useEffect(() => {
    try {
      const { stamp: _s, image: _i, ...keep } = opts;
      localStorage.setItem(OPTS_KEY, JSON.stringify(keep));
    } catch {
      /* 괜찮다 */
    }
  }, [opts]);
  // 글자 표시 도구는 제 색을 쓰고, 다른 도구로 돌아오면 그리던 색을 되살린다
  const drawColor = useRef<Rgb>(opts.color);
  const setTool = (t: Tool) => {
    const wasMark = !!MARK_COLORS[tool];
    if (!wasMark && MARK_COLORS[t]) drawColor.current = opts.color;
    setToolRaw(t);
    if (MARK_COLORS[t]) setOpts((o) => ({ ...o, color: MARK_COLORS[t]!, opacity: t === "highlight" ? 1 : o.opacity }));
    else if (wasMark) setOpts((o) => ({ ...o, color: drawColor.current }));
  };
  const toolDone = useCallback(() => {
    if (!sticky) setToolRaw("select");
  }, [sticky]);

  const [sel, setSel] = useState<Sel>(null);
  const [scale, setScale] = useState(1);
  const [fit, setFit] = useState<"width" | "page" | null>("width");
  const [layout, setLayout] = useState<"continuous" | "two" | "single">("continuous");
  const [viewRotation, setViewRotation] = useState(0);
  const [dark, setDark] = useState(false);
  const [panel, setPanel] = useState<Panel | null>(() => (meta?.view.pageMode === "UseOutlines" ? "outline" : meta?.view.pageMode === "UseAttachments" ? "attachments" : "pages"));
  const [organizer, setOrganizer] = useState(false);
  const [current, setCurrent] = useState(0);
  const [selPages, setSelPages] = useState<Set<string>>(new Set());
  const [extraDocs, setExtraDocs] = useState<PDFDocumentProxy[]>([]);
  const [existing, setExisting] = useState<Map<number, Existing[]>>(new Map());
  const [renderKeys, setRenderKeys] = useState<Record<string, number>>({});
  const [dlg, setDlg] = useState<Dlg>(null);
  const [fonts, setFonts] = useState<string[]>([]);
  const [baseOutline, setBaseOutline] = useState<OutlineNode[]>([]);
  const [attachments, setAttachments] = useState<AttachmentRow[]>([]);
  const [occ, setOcc] = useState<unknown>(null);
  const [layers, setLayers] = useState<{ id: string; name: string; visible: boolean }[]>([]);
  const [formDirty, setFormDirty] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [printImgs, setPrintImgs] = useState<{ src: string; w: number; h: number }[] | null>(null);
  const [find, setFind] = useState<{ q: string; hits: { page: number; rect: Rect }[]; i: number; open: boolean; caseSensitive: boolean }>({ q: "", hits: [], i: 0, open: false, caseSensitive: false });
  const [pageProxies, setPageProxies] = useState<Map<string, PDFPageProxy>>(new Map());
  const [visible, setVisible] = useState<Set<number>>(new Set([0, 1]));
  const [info2, setInfo2] = useState({ title: "", author: "", subject: "", keywords: "", creator: "", producer: "", created: "", modified: "" });
  const scroller = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const storage = pdf.annotationStorage;

  const dirty = isDirty(edits) || formDirty;
  useEffect(() => {
    onModified?.(dirty);
  }, [dirty, onModified]);

  // ── 처음: 글꼴 · 책갈피 · 첨부 · 레이어 · 문서 정보 · 쪽
  useEffect(() => {
    pdfFonts().then(
      (list) => {
        setFonts(list);
        if (list.length) setOpts((o) => (list.includes(o.font) ? o : { ...o, font: list[0] }));
      },
      () => setFonts([DEFAULT_FONT]),
    );
    (async () => {
      const outline = await pdf.getOutline().catch(() => null);
      const conv = async (items: Awaited<ReturnType<PDFDocumentProxy["getOutline"]>> | null): Promise<OutlineNode[]> =>
        Promise.all(
          (items ?? []).map(async (it) => {
            let pageKey: string | undefined;
            let top: number | undefined;
            let left: number | undefined;
            let zoom: number | undefined;
            try {
              const dest = typeof it.dest === "string" ? await pdf.getDestination(it.dest) : it.dest;
              if (Array.isArray(dest) && dest[0]) {
                const idx = typeof dest[0] === "object" ? await pdf.getPageIndex(dest[0] as { num: number; gen: number }) : Number(dest[0]);
                pageKey = `b${idx}`;
                if ((dest[1] as { name?: string })?.name === "XYZ") {
                  left = (dest[2] as number) ?? undefined;
                  top = (dest[3] as number) ?? undefined;
                  zoom = (dest[4] as number) || undefined;
                }
              }
            } catch {
              /* 대상 없음 */
            }
            return { uid: uid("o"), title: it.title, pageKey, top, left, zoom, uri: it.url ?? undefined, color: it.color && (it.color[0] || it.color[1] || it.color[2]) ? ([it.color[0] / 255, it.color[1] / 255, it.color[2] / 255] as Rgb) : undefined, bold: it.bold, italic: it.italic, open: (it.count ?? 0) > 0, children: await conv(it.items) };
          }),
        );
      setBaseOutline(await conv(outline));
      const att = await pdf.getAttachments().catch(() => null);
      if (att) setAttachments(Object.values(att as Record<string, { filename: string; content: Uint8Array; description?: string }>).map((a) => ({ name: a.filename, size: a.content?.length ?? 0, description: a.description ?? "", content: a.content })));
      const conf = await pdf.getOptionalContentConfig().catch(() => null);
      if (conf) {
        setOcc(conf);
        const groups: { id: string; name: string; visible: boolean }[] = [];
        const all = ((conf as unknown as { getGroups: () => Record<string, { name: string | null; visible: boolean }> | null }).getGroups?.() ?? {}) as Record<string, { name: string | null; visible: boolean }>;
        for (const [id, g] of Object.entries(all)) groups.push({ id, name: g.name || id, visible: g.visible });
        setLayers(groups);
      }
      const md = await pdf.getMetadata().catch(() => null);
      const i = (md?.info ?? {}) as Record<string, string>;
      setInfo2({ title: i.Title ?? "", author: i.Author ?? "", subject: i.Subject ?? "", keywords: i.Keywords ?? "", creator: i.Creator ?? "", producer: i.Producer ?? "", created: fmtDate(i.CreationDate), modified: fmtDate(i.ModDate) });
      const proxies = new Map<string, PDFPageProxy>();
      await Promise.all([0, 1, 2].filter((n) => n < pdf.numPages).map((n) => ensureAnnots(n)));
      for (let n = 0; n < pdf.numPages; n++) {
        try {
          proxies.set(`0:${n}`, await pdf.getPage(n + 1));
        } catch {
          /* 깨진 쪽 */
        }
        if (n % 20 === 19) setPageProxies(new Map(proxies));
      }
      setPageProxies(new Map(proxies));
      // 처음 볼 쪽
      if (meta?.view && meta.view.pageLayout.startsWith("Two")) setLayout("two");
      // 주석은 뒤에서 차례로 읽는다 (주석 창 · 양식)
      for (let n = 0; n < pdf.numPages; n++) await ensureAnnots(n);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pdf]);

  // ── 원래 주석 읽기 (양식 위젯은 캔버스에서 숨기고 HTML 로)
  const annotPromises = useRef(new Map<number, Promise<Existing[]>>());
  const ensureAnnots = useCallback(
    (index: number): Promise<Existing[]> => {
      let p = annotPromises.current.get(index);
      if (p) return p;
      p = (async () => {
        const page = await pdf.getPage(index + 1);
        const list = (await page.getAnnotations({ intent: "display" })) as Record<string, unknown>[];
        const out: Existing[] = list.map((a) => {
          const id = a.id as string;
          const isWidget = a.subtype === "Widget";
          if (isWidget) storage.setValue(id, { noView: true });
          const flags = (a.annotationFlags as number) ?? 0;
          return {
            id,
            key: `${id}:${index}`,
            subtype: a.subtype as string,
            rect: a.rect as Rect,
            contents: (a.contentsObj as { str?: string })?.str ?? "",
            author: (a.titleObj as { str?: string })?.str ?? "",
            date: (a.modificationDate as string) ?? (a.creationDate as string) ?? "",
            model: isWidget ? null : fromPdfjs(a),
            irt: (a.inReplyTo as string) ?? undefined,
            hidden: (flags & 2) !== 0,
            state: (a.state as string) ?? undefined,
            isWidget,
            fieldName: a.fieldName as string | undefined,
          };
        });
        setExisting((m) => new Map(m).set(index, out));
        return out;
      })();
      annotPromises.current.set(index, p);
      return p;
    },
    [pdf, storage],
  );

  useEffect(() => {
    for (const i of visible) {
      const e = edits.pages[i];
      if (e?.src === 0) void ensureAnnots(e.index);
    }
  }, [visible, edits.pages, ensureAnnots]);

  // ── 고친 원래 주석은 캔버스에서 숨긴다
  const hiddenRef = useRef(new Set<string>());
  useEffect(() => {
    const now = new Set<string>();
    for (const c of Object.values(edits.changes)) if (c.delete || c.replace || c.rect) now.add(c.id.split(":")[0]);
    const changed = new Set<string>();
    for (const id of now) if (!hiddenRef.current.has(id)) {
      storage.setValue(id, { noView: true, noPrint: true });
      changed.add(id);
    }
    for (const id of hiddenRef.current) if (!now.has(id)) {
      storage.remove(id);
      changed.add(id);
    }
    hiddenRef.current = now;
    if (changed.size) {
      const keys = new Set<string>();
      for (const c of Object.keys(edits.changes)) if (changed.has(c.split(":")[0])) keys.add(`b${c.split(":")[1]}`);
      for (const [idx, list] of existing) if (list.some((x) => changed.has(x.id))) keys.add(`b${idx}`);
      setRenderKeys((r) => {
        const n = { ...r };
        for (const k of keys) n[k] = (n[k] ?? 0) + 1;
        return n;
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [edits.changes]);

  // 양식에 쓰면 고친 것으로
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const on = (e: Event) => {
      if ((e.target as HTMLElement).closest(".annotationLayer")) setFormDirty(true);
    };
    el.addEventListener("input", on);
    el.addEventListener("change", on);
    return () => {
      el.removeEventListener("input", on);
      el.removeEventListener("change", on);
    };
  }, []);

  const docFor = useCallback((e: PageEntry): PDFDocumentProxy | null => (e.src === 0 ? pdf : e.src > 0 ? extraDocs[e.src - 1] ?? null : null), [pdf, extraDocs]);
  const [extraProxies, setExtraProxies] = useState<Map<string, PDFPageProxy>>(new Map());
  useEffect(() => {
    // 다른 파일 쪽 미리 읽기
    (async () => {
      const m = new Map(extraProxies);
      let added = false;
      for (const e of edits.pages) {
        if (e.src <= 0) continue;
        const k = `${e.src}:${e.index}`;
        if (m.has(k)) continue;
        const d = extraDocs[e.src - 1];
        if (!d) continue;
        m.set(k, await d.getPage(e.index + 1));
        added = true;
      }
      if (added) setExtraProxies(m);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [edits.pages, extraDocs]);
  const proxyFor = (e: PageEntry) => (e.src === 0 ? pageProxies.get(`0:${e.index}`) : e.src > 0 ? extraProxies.get(`${e.src}:${e.index}`) : null) ?? null;

  // ── 쪽 크기 · 맞춤 배율
  const firstSize = useMemo(() => {
    const e = edits.pages[current] ?? edits.pages[0];
    const p = e ? proxyFor(e) : null;
    const view = e?.crop ?? (p?.view as Rect | undefined) ?? [0, 0, e?.size?.[0] ?? 595, e?.size?.[1] ?? 842];
    const rot = ((p?.rotate ?? 0) + (e?.rotate ?? 0) + viewRotation) % 180;
    const w = view[2] - view[0];
    const h = view[3] - view[1];
    return rot === 0 ? [w, h] : [h, w];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [edits.pages, current, pageProxies, extraProxies, viewRotation]);
  useEffect(() => {
    if (!fit) return;
    const el = scroller.current;
    if (!el) return;
    const apply = () => {
      const cols = layout === "two" ? 2 : 1;
      const w = (el.clientWidth - 48 - (cols - 1) * 16) / cols;
      const h = el.clientHeight - 32;
      const sw = w / (firstSize[0] * CSS_UNITS);
      const sh = h / (firstSize[1] * CSS_UNITS);
      setScale(Math.max(0.1, Math.min(8, fit === "width" ? sw : Math.min(sw, sh))));
    };
    apply();
    const ro = new ResizeObserver(apply);
    ro.observe(el);
    return () => ro.disconnect();
  }, [fit, firstSize, layout, panel, organizer]);

  // ── 보이는 쪽 · 지금 쪽
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const io = new IntersectionObserver(
      (es) => {
        setVisible((v) => {
          const n = new Set(v);
          for (const e of es) {
            const i = Number((e.target as HTMLElement).dataset.page);
            if (e.isIntersecting) n.add(i);
            else n.delete(i);
          }
          return n;
        });
      },
      { root: el, rootMargin: "800px 0px" },
    );
    el.querySelectorAll<HTMLElement>(".pdf-page").forEach((p) => io.observe(p));
    const onScroll = () => {
      const pages = el.querySelectorAll<HTMLElement>(".pdf-page");
      const mid = el.getBoundingClientRect().top + el.clientHeight * 0.35;
      let best = 0;
      let bestD = Infinity;
      pages.forEach((p) => {
        const r = p.getBoundingClientRect();
        const d = r.top <= mid && r.bottom >= mid ? 0 : Math.min(Math.abs(r.top - mid), Math.abs(r.bottom - mid));
        if (d < bestD) {
          bestD = d;
          best = Number(p.dataset.page);
        }
      });
      setCurrent(best);
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    onScroll();
    return () => {
      io.disconnect();
      el.removeEventListener("scroll", onScroll);
    };
  }, [edits.pages, scale, layout, organizer]);

  const goto = useCallback(
    (i: number, top?: number) => {
      if (i === -2) i = current + 1;
      if (i === -3) i = current - 1;
      const n = Math.max(0, Math.min(edits.pages.length - 1, i));
      if (layout === "single") {
        setCurrent(n);
        return;
      }
      const el = scroller.current?.querySelector<HTMLElement>(`.pdf-page[data-page="${n}"]`);
      if (!el || !scroller.current) return;
      let off = el.offsetTop - 12;
      const e = edits.pages[n];
      const p = e ? proxyFor(e) : null;
      if (top !== undefined && p && ((p.rotate + (e?.rotate ?? 0) + viewRotation) % 360) === 0) {
        const view = e.crop ?? (p.view as Rect);
        off += Math.max(0, (view[3] - top) * scale * CSS_UNITS);
      }
      scroller.current.scrollTo({ top: off });
      setCurrent(n);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [current, edits.pages, layout, scale, viewRotation, pageProxies, extraProxies],
  );

  const link = useMemo(() => {
    const l = new LinkService(
      (p, top) => goto(p, top),
      (url) => void openUrl(url).catch(() => window.open(url, "_blank")),
    );
    l.pdf = pdf;
    return l;
  }, [pdf, goto]);

  useEffect(() => {
    onStatus([`${formatNumber(current + 1)} / ${formatNumber(edits.pages.length)}쪽`, `${Math.round(scale * 100)}%`, ...(dirty ? ["고침"] : []), ...(meta?.encrypted ? ["암호"] : [])]);
  }, [current, edits.pages.length, scale, dirty, onStatus, meta]);

  // ── 편집 동작
  const acts: PageActs = useMemo(
    () => ({
      addAnnot: (pageKey, a) => {
        const id = uid("a");
        commit((e) => ({ ...e, annots: [...e.annots, { ...a, id, uid: id, pageKey, author: a.author || opts.author }] }));
        return id;
      },
      updateAnnot: (u, a) => commit((e) => ({ ...e, annots: e.annots.map((x) => (x.uid === u ? { ...x, ...a } : x)) })),
      removeAnnot: (u) => commit((e) => ({ ...e, annots: e.annots.filter((x) => x.uid !== u && x.irt !== u) })),
      addContent: (pageKey, c) => {
        const id = uid("c");
        commit((e) => ({ ...e, content: [...e.content, { ...c, uid: id, pageKey }] }));
        return id;
      },
      updateContent: (u, c) => commit((e) => ({ ...e, content: e.content.map((x) => (x.uid === u ? { ...x, ...c } : x)) })),
      removeContent: (u) => commit((e) => ({ ...e, content: e.content.filter((x) => x.uid !== u) })),
      addRedaction: (pageKey, rects, fill, overlay) => commit((e) => ({ ...e, redactions: [...e.redactions, { uid: uid("r"), pageKey, rects, fill, overlay }] })),
      updateField: (u, f) => commit((e) => ({ ...e, newFields: e.newFields.map((x) => (x.uid === u ? { ...x, ...f } : x)) })),
      changeExisting: (key, change) =>
        commit((e) => {
          const changes = { ...e.changes };
          if (change === null) delete changes[key];
          else changes[key] = { ...(changes[key] ?? {}), ...change, id: key } as AnnotChange;
          return { ...e, changes };
        }),
      setCrop: (pageKey, r) => {
        const all = r && window.confirm("모든 쪽을 같은 영역으로 자를까요?\n(취소하면 이 쪽만 자릅니다)");
        commit((e) => ({ ...e, pagesChanged: true, pages: e.pages.map((p) => (all || p.key === pageKey ? { ...p, crop: r ?? undefined } : p)) }));
      },
      requestLink: (pageKey, rect) => setDlg({ kind: "link", pageKey, rect }),
      requestField: (pageKey, kind, rect) => {
        const n = edits.newFields.filter((f) => f.kind === kind).length + 1;
        const names: Record<string, string> = { text: "텍스트", checkbox: "확인란", radio: "라디오", combo: "콤보", list: "목록", button: "단추", signature: "서명" };
        setDlg({ kind: "field", pageKey, field: { kind, rect, name: kind === "radio" ? "라디오그룹1" : `${names[kind]}${n}`, export: kind === "radio" ? `선택${n}` : undefined } });
      },
      requestImage: (pageKey, at) => {
        if (opts.image) {
          const { data, w, h } = opts.image;
          const k = Math.min(1, 240 / Math.max(w, h)) * 0.75;
          const [iw, ih] = [w * k, h * k];
          const id = uid("c");
          commit((e) => ({ ...e, content: [...e.content, { uid: id, pageKey, kind: "image", rect: [at[0], at[1] - ih, at[0] + iw, at[1]], image: data, opacity: 1 }] }));
          setSel({ kind: "content", id, pageKey });
          setOpts((o) => ({ ...o, image: null }));
          toolDone();
        } else void pickImageThen((img) => {
          setOpts((o) => ({ ...o, image: img }));
          const k = Math.min(1, 240 / Math.max(img.w, img.h)) * 0.75;
          const [iw, ih] = [img.w * k, img.h * k];
          const id = uid("c");
          commit((e) => ({ ...e, content: [...e.content, { uid: id, pageKey, kind: "image", rect: [at[0], at[1] - ih, at[0] + iw, at[1]], image: img.data, opacity: 1 }] }));
          setSel({ kind: "content", id, pageKey });
          setOpts((o) => ({ ...o, image: null }));
          toolDone();
        });
      },
      editText: (pageKey, t) =>
        commit((e) => ({
          ...e,
          redactions: [...e.redactions, { uid: uid("r"), pageKey, rects: [[t.rect[0] - 0.3, t.rect[1] - 0.3, t.rect[2] + 0.3, t.rect[3] + 0.3]], fill: null }],
          content: t.text ? [...e.content, { uid: uid("c"), pageKey, kind: "text", x: t.x, y: t.baseline, lines: [t.text], size: t.size, font: t.font ?? opts.font, color: opts.textColor }] : e.content,
        })),
      snapshot: async (pageKey, r) => {
        const e = edits.pages.find((p) => p.key === pageKey);
        const p = e ? proxyFor(e) : null;
        if (!p) return;
        const canvas = document.createElement("canvas");
        const k = 2;
        const vp = new Viewport({ viewBox: r, scale: k, rotation: (p.rotate + (e?.rotate ?? 0)) % 360 });
        canvas.width = vp.width;
        canvas.height = vp.height;
        await p.render({ canvasContext: canvas.getContext("2d")!, viewport: vp } as unknown as Parameters<PDFPageProxy["render"]>[0]).promise;
        canvas.toBlob(async (b) => {
          if (!b) return;
          try {
            await navigator.clipboard.write([new ClipboardItem({ "image/png": b })]);
            setNotice("고른 영역을 그림으로 복사했습니다.");
          } catch {
            setNotice("클립보드에 복사하지 못했습니다.");
          }
        });
      },
      toolDone,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [commit, opts, toolDone, edits.newFields, edits.pages, pageProxies, extraProxies],
  );

  const pickImageThen = async (then: (img: { data: NonNullable<ContentItem["image"]>; w: number; h: number }) => void) => {
    const paths = await pickImagePaths();
    const path = paths[0];
    if (!path) return;
    const b64 = await readFileBase64(path);
    const ext = path.split(".").pop()?.toLowerCase();
    const mime = ext === "jpg" || ext === "jpeg" ? "image/jpeg" : ext === "png" ? "image/png" : ext === "gif" ? "image/gif" : ext === "webp" ? "image/webp" : "image/bmp";
    const im = await imageFromDataUrl(`data:${mime};base64,${b64}`);
    then({ data: im.data, w: im.width, h: im.height });
  };

  // ── 쪽 다루기
  const pagesEdit = (f: (pages: PageEntry[]) => PageEntry[]) => commit((e) => ({ ...e, pagesChanged: true, pages: f(e.pages) }));
  const keysOrCurrent = () => (selPages.size ? [...selPages] : edits.pages[current] ? [edits.pages[current].key] : []);
  const rotatePages = (keys: string[], deg: number) => pagesEdit((ps) => ps.map((p) => (keys.includes(p.key) ? { ...p, rotate: (((p.rotate + deg) % 360) + 360) % 360 } : p)));
  const deletePages = (keys: string[]) => {
    if (keys.length >= edits.pages.length) {
      window.alert("모든 쪽을 지울 수는 없습니다.");
      return;
    }
    pagesEdit((ps) => ps.filter((p) => !keys.includes(p.key)));
    setSelPages(new Set());
  };
  const duplicatePages = (keys: string[]) =>
    pagesEdit((ps) => {
      const out: PageEntry[] = [];
      for (const p of ps) {
        out.push(p);
        if (keys.includes(p.key)) out.push({ ...p, key: uid("p") });
      }
      return out;
    });
  const movePages = (keys: string[], to: number) =>
    pagesEdit((ps) => {
      const moving = ps.filter((p) => keys.includes(p.key));
      const before = ps.slice(0, to).filter((p) => !keys.includes(p.key)).length;
      const rest = ps.filter((p) => !keys.includes(p.key));
      return [...rest.slice(0, before), ...moving, ...rest.slice(before)];
    });
  const insertBlank = (at: number, count = 1, size?: [number, number]) => {
    const ref = edits.pages[Math.max(0, at - 1)];
    const p = ref ? proxyFor(ref) : null;
    const sz: [number, number] = size ?? (p ? [p.view[2] - p.view[0], p.view[3] - p.view[1]] : [595.28, 841.89]);
    pagesEdit((ps) => [...ps.slice(0, at), ...Array.from({ length: count }, () => ({ key: uid("p"), src: -1, index: 0, rotate: 0, size: sz })), ...ps.slice(at)]);
  };
  const addFiles = async (paths: string[]): Promise<{ src: number; count: number }[]> => {
    const out: { src: number; count: number }[] = [];
    const files = [...edits.files];
    const docs = [...extraDocs];
    for (const path of paths) {
      let pwd = "";
      let d: PDFDocumentProxy | null = null;
      const data = await readPdfBytes(path);
      for (;;) {
        try {
          d = await openPdf(data, pwd);
          break;
        } catch (e) {
          if (!isPasswordError(e)) {
            window.alert(`${path} 을(를) 열 수 없습니다.`);
            break;
          }
          const p = window.prompt(`${path.split(/[\\/]/).pop()} 의 암호`);
          if (p === null) break;
          pwd = p;
        }
      }
      if (!d) continue;
      files.push({ path, password: pwd });
      docs.push(d);
      out.push({ src: files.length, count: d.numPages });
    }
    setExtraDocs(docs);
    commit((e) => ({ ...e, files }));
    return out;
  };
  const insertFiles = async (at: number) => {
    const paths = await pickPdfPaths(true);
    if (!paths.length) return;
    const added = await addFiles(paths);
    const entries: PageEntry[] = added.flatMap((a) => Array.from({ length: a.count }, (_, i) => ({ key: uid("p"), src: a.src, index: i, rotate: 0 })));
    pagesEdit((ps) => [...ps.slice(0, at), ...entries, ...ps.slice(at)]);
  };
  const replacePages = async () => {
    const keys = keysOrCurrent();
    const paths = await pickPdfPaths(false);
    if (!paths.length) return;
    const [a] = await addFiles(paths);
    if (!a) return;
    let k = 0;
    pagesEdit((ps) => ps.map((p) => (keys.includes(p.key) && k < a.count ? { key: uid("p"), src: a.src, index: k++, rotate: 0 } : p)));
  };
  const insertImages = async (at: number) => {
    const paths = await pickImagePaths();
    const entries: PageEntry[] = [];
    const items: Keyed<Omit<ContentItem, "page">>[] = [];
    for (const path of paths) {
      const b64 = await readFileBase64(path);
      const ext = path.split(".").pop()?.toLowerCase();
      const mime = ext === "jpg" || ext === "jpeg" ? "image/jpeg" : ext === "png" ? "image/png" : `image/${ext}`;
      const im = await imageFromDataUrl(`data:${mime};base64,${b64}`, 3000);
      // 96 DPI 크기, A4 보다 크면 A4 에 맞춤
      let [w, h] = [im.width * 0.75, im.height * 0.75];
      const [mw, mh] = w > h ? [841.89, 595.28] : [595.28, 841.89];
      const k = Math.min(1, mw / w, mh / h);
      [w, h] = [w * k, h * k];
      const key = uid("p");
      entries.push({ key, src: -1, index: 0, rotate: 0, size: [w, h] });
      items.push({ uid: uid("c"), pageKey: key, kind: "image", rect: [0, 0, w, h], image: im.data });
    }
    if (!entries.length) return;
    commit((e) => ({ ...e, pagesChanged: true, pages: [...e.pages.slice(0, at), ...entries, ...e.pages.slice(at)], content: [...e.content, ...items] }));
  };

  // ── 저장
  const fieldValues = () => {
    const all = ((storage as unknown as { getAll: () => Record<string, Record<string, unknown>> | null }).getAll() ?? {}) as Record<string, Record<string, unknown>>;
    const widgets = new Set<string>();
    for (const list of existing.values()) for (const x of list) if (x.isWidget) widgets.add(x.id);
    return Object.entries(all)
      .filter(([id, v]) => widgets.has(id) && v && "value" in v)
      .map(([id, v]) => ({ id, value: v.value }));
  };
  const pdfEdits = (e: Edits = edits) => toPdfEdits(e, fieldValues(), baseOutline);
  const [saving, setSaving] = useState(false);
  const writeTo = async (path: string, e: Edits = edits) => {
    setSaving(true);
    setNotice("저장하는 중…");
    try {
      await savePdfDocument(info.path || null, password, pdfEdits(e), path);
      setNotice(null);
      return true;
    } catch (err) {
      setNotice(null);
      window.alert(`저장하지 못했습니다: ${String(err)}`);
      return false;
    } finally {
      setSaving(false);
    }
  };
  const newPassword = () => (edits.security?.remove ? "" : edits.security?.user ? edits.security.user : password);
  const save = async () => {
    if (saving) return;
    if (!info.path) return saveAs();
    if (meta?.encrypted && !meta.owner && (meta.permissions & 8) === 0 && !window.confirm("이 문서는 고치기가 제한되어 있습니다. 그래도 저장할까요?")) return;
    if (meta?.signatures.length && !window.confirm("이 문서에는 전자 서명이 있습니다. 저장하면 서명 뒤에 고친 내용이 더해집니다. 저장할까요?")) return;
    if (await writeTo(info.path)) onReload(newPassword());
  };
  const saveAs = async () => {
    const path = await pickSavePath(info.path || info.name, "pdf");
    if (!path) return;
    if (await writeTo(path)) {
      if (path === info.path) onReload(newPassword());
      else onReopen?.(path);
    }
  };

  /** 고친 내용까지 그린 문서 (인쇄 · 내보내기) */
  const renderedDoc = async (): Promise<PDFDocumentProxy> => {
    if (!dirty) return pdf;
    const data = await pdfPreviewBytes(info.path || null, password, { ...pdfEdits(), security: { remove: true } });
    return openPdf(data);
  };

  const print = async () => {
    setNotice("인쇄할 쪽을 준비하는 중…");
    try {
      const d = await renderedDoc();
      const imgs: { src: string; w: number; h: number }[] = [];
      for (let i = 1; i <= d.numPages; i++) {
        const p = await d.getPage(i);
        const c = document.createElement("canvas");
        await renderPage(p, c, 150 / 72, p.rotate, true);
        const size = p.getViewport({ scale: 1, rotation: p.rotate });
        imgs.push({ src: c.toDataURL("image/jpeg", 0.92), w: size.width, h: size.height });
      }
      setPrintImgs(imgs);
    } finally {
      setNotice(null);
    }
  };
  const exportImages = async (o: { pages: number[]; format: "png" | "jpeg"; dpi: number }) => {
    setDlg(null);
    const folder = await pickFolder();
    if (!folder) return;
    const d = await renderedDoc();
    const base = (info.name || "문서").replace(/\.pdf$/i, "");
    let n = 0;
    for (const i of o.pages) {
      setNotice(`그림으로 내보내는 중… (${++n}/${o.pages.length})`);
      const p = await d.getPage(i + 1);
      const c = document.createElement("canvas");
      await renderPage(p, c, o.dpi / 72, p.rotate, true);
      const url = c.toDataURL(o.format === "png" ? "image/png" : "image/jpeg", 0.92);
      await saveBinaryFile(joinPath(folder, `${base}_${i + 1}.${o.format === "png" ? "png" : "jpg"}`), url);
    }
    setNotice(null);
    setNotice(`${o.pages.length}개 그림을 저장했습니다.`);
  };
  const exportText = async () => {
    const path = await pickExportPath(info.path || info.name, "txt", "텍스트 파일");
    if (!path) return;
    const d = await renderedDoc();
    const parts: string[] = [];
    for (let i = 1; i <= d.numPages; i++) parts.push(await pageText(await d.getPage(i)));
    await saveTextFile(path, parts.join("\n\f\n"), true);
    setNotice("텍스트로 내보냈습니다.");
  };
  const exportWord = async () => {
    const path = await pickExportPath(info.path || info.name, "docx", "Word 문서");
    if (!path) return;
    try {
      const d = await renderedDoc();
      const pages = [];
      for (let i = 1; i <= d.numPages; i++) {
        setNotice(`Word 로 바꾸는 중… (${i}/${d.numPages})`);
        const p = await d.getPage(i);
        const { pieces, width, height } = await pagePieces(p);
        const paragraphs = toParagraphs(toLines(pieces), width);
        let image: string | undefined;
        if (!paragraphs.length) {
          // 글자 없는 쪽 (스캔) 은 쪽 그림으로
          const c = document.createElement("canvas");
          await renderPage(p, c, 150 / 72, p.rotate, true);
          image = c.toDataURL("image/png");
        }
        pages.push({ width, height, paragraphs, image });
      }
      await pdfExportDocx(pages, path);
      setNotice("Word 문서로 내보냈습니다.");
    } catch (e) {
      setNotice(null);
      window.alert(`내보내지 못했습니다: ${String(e)}`);
    }
  };
  const exportExcel = async () => {
    const path = await pickExportPath(info.path || info.name, "xlsx", "Excel 통합 문서");
    if (!path) return;
    try {
      const d = await renderedDoc();
      let wb = await newXlsxDocument();
      let s = 0;
      for (let i = 1; i <= d.numPages; i++) {
        setNotice(`Excel 로 바꾸는 중… (${i}/${d.numPages})`);
        const { pieces } = await pagePieces(await d.getPage(i));
        const table = toTable(toLines(pieces));
        if (!table.length && d.numPages > 1) continue;
        if (s > 0) wb = addSheet(wb, s);
        const rows: Row[] = table.map((cells, r) => ({
          index: r,
          cells: cells
            .map((t, c) => {
              const num = /^-?[\d,]+(\.\d+)?$/.test(t.trim()) ? Number(t.replace(/,/g, "")) : NaN;
              return { col: c, value: t === "" ? ({ t: "empty" } as const) : Number.isFinite(num) ? ({ t: "number", v: num } as const) : ({ t: "text", v: t } as const), style: 0 };
            })
            .filter((c) => c.value.t !== "empty"),
        }));
        const name = `${i}쪽`;
        wb = updateSheet(wb, s, (sh) => ({ ...sh, name, rows, dirty: true }));
        s++;
      }
      await saveXlsxDocument(wb, path);
      setNotice("Excel 통합 문서로 내보냈습니다.");
    } catch (e) {
      setNotice(null);
      window.alert(`내보내지 못했습니다: ${String(e)}`);
    }
  };
  const subsetEdits = (indexes: number[]): Edits => ({ ...edits, pagesChanged: true, pages: indexes.map((i) => edits.pages[i]).filter(Boolean) });
  const extract = async (indexes: number[], remove: boolean) => {
    setDlg(null);
    const path = await pickSavePath(`${(info.path || info.name).replace(/\.pdf$/i, "")}_추출.pdf`, "pdf");
    if (!path) return;
    if ((await writeTo(path, subsetEdits(indexes))) && remove) deletePages(indexes.map((i) => edits.pages[i].key));
    setNotice(`${indexes.length}쪽을 추출했습니다.`);
  };
  const split = async (groups: number[][]) => {
    setDlg(null);
    const folder = await pickFolder();
    if (!folder) return;
    const base = (info.name || "문서").replace(/\.pdf$/i, "");
    for (let g = 0; g < groups.length; g++) {
      setNotice(`나누는 중… (${g + 1}/${groups.length})`);
      if (!(await writeTo(joinPath(folder, `${base}_${g + 1}.pdf`), subsetEdits(groups[g])))) return;
    }
    setNotice(`${groups.length}개 파일로 나눴습니다.`);
  };

  const geoms = async (): Promise<PageGeom[]> =>
    Promise.all(
      edits.pages.map(async (e) => {
        const p = proxyFor(e) ?? (e.src >= 0 ? await docFor(e)?.getPage(e.index + 1) : null);
        const box = (e.crop ?? (p?.view as Rect | undefined) ?? [0, 0, e.size?.[0] ?? 595, e.size?.[1] ?? 842]) as Rect;
        return { box, rotation: ((p?.rotate ?? 0) + e.rotate) % 360 };
      }),
    );
  const openGeomDialog = async (kind: "watermark" | "header" | "pagenum" | "bates" | "background") => setDlg({ kind, geoms: await geoms() });
  const addItems = (items: (Omit<ContentItem, "page"> & { page: number })[]) => {
    setDlg(null);
    commit((e) => ({ ...e, content: [...e.content, ...items.map(({ page, ...c }) => ({ ...c, uid: uid("c"), pageKey: e.pages[page].key }))] }));
  };
  const removeArtifacts = (kinds: string[]) => {
    setDlg(null);
    commit((e) => ({ ...e, removeArtifacts: [...new Set([...e.removeArtifacts, ...kinds])], content: e.content.filter((c) => !c.artifact || !kinds.includes(c.artifact)) }));
    setNotice("저장하면 이 문서의 해당 꾸밈을 지웁니다.");
  };

  // ── 문서 비교
  const [compare, setCompare] = useState<{ name: string; changes: Change[] } | null>(null);
  const runCompare = async () => {
    const [path] = await pickPdfPaths(false);
    if (!path) return;
    let other: PDFDocumentProxy | null = null;
    const data = await readPdfBytes(path);
    for (let pwd = ""; ; ) {
      try {
        other = await openPdf(data, pwd);
        break;
      } catch (e) {
        if (!isPasswordError(e)) return window.alert("비교할 문서를 열 수 없습니다.");
        const p = window.prompt("비교할 문서의 암호");
        if (p === null) return;
        pwd = p;
      }
    }
    const cur = await renderedDoc();
    const changes = await compareDocs(other, cur, (i, n) => setNotice(`비교하는 중… (${i}/${n})`));
    setNotice(null);
    setCompare({ name: path.split(/[\\/]/).pop() ?? path, changes });
    setPanel("compare");
  };

  // ── 주석 내보내기 · 가져오기 (XFDF)
  const exportComments = async () => {
    const path = await pickExportPath(info.path || info.name, "xfdf", "주석 (XFDF)");
    if (!path) return;
    const list: { page: number; a: Omit<NewAnnot, "page">; name: string; date?: string }[] = [];
    edits.pages.forEach((p, i) => {
      if (p.src === 0)
        for (const x of existing.get(p.index) ?? []) {
          const ch = edits.changes[x.key];
          if (ch?.delete || !x.model) continue;
          list.push({ page: i, a: { ...(ch?.replace ?? x.model), contents: ch?.contents ?? (ch?.replace?.contents || x.contents), author: x.author, irt: x.irt }, name: x.id, date: x.date || undefined });
        }
      for (const a of edits.annots.filter((a) => a.pageKey === p.key && a.kind !== "link")) list.push({ page: i, a, name: a.uid });
    });
    const names = new Map<string, string>();
    for (const l of existing.values()) for (const x of l) if (x.isWidget && x.fieldName) names.set(x.id, x.fieldName);
    const fields = fieldValues().filter((f) => names.has(f.id)).map((f) => ({ name: names.get(f.id)!, value: f.value }));
    await saveTextFile(path, toXfdf(list, fields, info.name), false);
    setNotice(`주석 ${list.length}개를 내보냈습니다.`);
  };
  const importComments = async () => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".xfdf,.xml";
    input.onchange = async () => {
      const f = input.files?.[0];
      if (!f) return;
      const items = fromXfdf(await f.text());
      if (!items.length) return window.alert("가져올 주석이 없습니다.");
      commit((e) => ({ ...e, annots: [...e.annots, ...items.filter((x) => e.pages[x.page]).map((x) => ({ ...x.a, id: "", uid: uid("a"), pageKey: e.pages[x.page].key }))] }));
      setNotice(`주석 ${items.length}개를 가져왔습니다.`);
    };
    input.click();
  };

  // ── 글자 인식
  const runOcr = async (o: { pages: number[]; lang: string; skipText: boolean; dpi: number }) => {
    setDlg(null);
    const items: Keyed<Omit<ContentItem, "page">>[] = [];
    let done = 0;
    let skipped = 0;
    for (const i of o.pages) {
      const e = edits.pages[i];
      const d = e ? docFor(e) : null;
      if (!e || !d) continue;
      setNotice(`글자 인식 중… (${++done}/${o.pages.length})`);
      const p = await d.getPage(e.index + 1);
      if (o.skipText) {
        const tc = await p.getTextContent();
        if (tc.items.filter((it) => "str" in it && it.str.trim()).length > 5) {
          skipped++;
          continue;
        }
      }
      const vp = new Viewport({ viewBox: e.crop ?? (p.view as Rect), scale: o.dpi / 72, rotation: (p.rotate + e.rotate) % 360 });
      const canvas = document.createElement("canvas");
      canvas.width = Math.floor(vp.width);
      canvas.height = Math.floor(vp.height);
      const ctx = canvas.getContext("2d")!;
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await p.render({ canvasContext: ctx, viewport: vp } as unknown as Parameters<PDFPageProxy["render"]>[0]).promise;
      let res;
      try {
        res = await pdfOcr(canvas.toDataURL("image/png"), o.lang);
      } catch (err) {
        setNotice(null);
        window.alert(String(err));
        return;
      }
      for (const line of res.lines)
        for (const w of line.words) {
          const [x, y, ww, hh] = w.rect;
          const a = vp.convertToPdfPoint(x, y + hh * 0.8);
          const b = vp.convertToPdfPoint(x + ww, y + hh * 0.8);
          const top = vp.convertToPdfPoint(x, y);
          const bottom = vp.convertToPdfPoint(x, y + hh);
          const h = Math.hypot(top[0] - bottom[0], top[1] - bottom[1]);
          const width = Math.hypot(b[0] - a[0], b[1] - a[1]);
          const rotate = (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI;
          items.push({ uid: uid("c"), pageKey: e.key, kind: "text", invisible: true, x: a[0], y: a[1], lines: [w.text], size: Math.max(2, h * 0.9), fitWidth: width, rotate: Math.abs(rotate) < 0.5 ? 0 : rotate });
        }
    }
    setNotice(null);
    if (!items.length) {
      setNotice(skipped ? `모든 쪽에 이미 글자가 있습니다 (${skipped}쪽 건너뜀).` : "읽은 글자가 없습니다.");
      return;
    }
    commit((e) => ({ ...e, content: [...e.content, ...items] }));
    setNotice(`글자 ${items.length}낱말을 인식했습니다${skipped ? ` (${skipped}쪽 건너뜀)` : ""}. 저장하면 찾고 고를 수 있습니다.`);
  };

  // ── 가리기 적용
  const applyRedactions = () => {
    const marks = edits.annots.filter((a) => a.kind === "redact");
    const existingMarks: Existing[] = [];
    for (const list of existing.values()) for (const x of list) if (x.subtype === "Redact" && !edits.changes[x.key]?.delete) existingMarks.push(x);
    if (!marks.length && !existingMarks.length) {
      window.alert("가리기 표시가 없습니다. 먼저 '가리기 표시' 도구로 지울 곳을 표시하세요.");
      return;
    }
    if (!window.confirm(`가리기 표시 ${marks.length + existingMarks.length}곳의 내용을 지웁니다. 저장하면 되돌릴 수 없습니다. 적용할까요?`)) return;
    commit((e) => {
      const reds = [...e.redactions];
      for (const m of marks) {
        const rects: Rect[] = [];
        if (m.quads?.length) for (let i = 0; i + 7 < m.quads.length; i += 8) rects.push(annotBox({ kind: "highlight", quads: m.quads.slice(i, i + 8) })!);
        else if (m.rect) rects.push(m.rect);
        reds.push({ uid: uid("r"), pageKey: m.pageKey, rects, fill: m.fill ?? [0, 0, 0], overlay: m.overlay });
      }
      const changes = { ...e.changes };
      for (const x of existingMarks) {
        reds.push({ uid: uid("r"), pageKey: `b${x.key.split(":")[1]}`, rects: [x.rect], fill: [0, 0, 0] });
        changes[x.key] = { id: x.key, delete: true };
      }
      return { ...e, redactions: reds, changes, annots: e.annots.filter((a) => a.kind !== "redact") };
    });
  };
  const redactSearch = () => {
    const q = window.prompt("가릴 글자 (찾은 곳을 모두 가리기 표시합니다)", find.q);
    if (!q) return;
    void runFind(q, false).then((hits) => {
      if (!hits.length) return window.alert("찾은 곳이 없습니다.");
      commit((e) => ({ ...e, annots: [...e.annots, ...hits.map((h) => ({ uid: uid("a"), id: "", pageKey: e.pages[h.page].key, kind: "redact" as const, rect: h.rect, fill: [0, 0, 0] as Rgb, color: [0.8, 0, 0] as Rgb }))] }));
      setNotice(`${hits.length}곳을 가리기 표시했습니다. '가리기 적용' 으로 지웁니다.`);
    });
  };

  // ── 찾기
  const textCache = useRef(new Map<string, { str: string; t: number[]; w: number; h: number }[]>());
  const runFind = async (q: string, caseSensitive: boolean) => {
    const hits: { page: number; rect: Rect }[] = [];
    if (!q) return hits;
    const needle = caseSensitive ? q : q.toLowerCase();
    for (let i = 0; i < edits.pages.length; i++) {
      const e = edits.pages[i];
      const d = docFor(e);
      if (!d) continue;
      const ck = `${e.src}:${e.index}`;
      let items = textCache.current.get(ck);
      if (!items) {
        const tc = await (await d.getPage(e.index + 1)).getTextContent();
        items = (tc.items as { str?: string; transform: number[]; width: number; height: number }[]).filter((it) => it.str !== undefined).map((it) => ({ str: it.str!, t: it.transform, w: it.width, h: it.height }));
        textCache.current.set(ck, items);
      }
      for (const it of items) {
        const hay = caseSensitive ? it.str : it.str.toLowerCase();
        let from = 0;
        for (;;) {
          const at = hay.indexOf(needle, from);
          if (at < 0) break;
          from = at + Math.max(1, needle.length);
          const len = it.str.length || 1;
          const [a, b, , , x, y] = it.t;
          const fs = Math.hypot(a, b) || it.h || 10;
          const ux = it.w ? (a / Math.hypot(a, b)) * (it.w / len) : fs * 0.5;
          const uy = it.w ? (b / Math.hypot(a, b)) * (it.w / len) : 0;
          const x0 = x + ux * at;
          const y0 = y + uy * at;
          const x1 = x0 + ux * needle.length;
          const y1 = y0 + uy * needle.length;
          hits.push({ page: i, rect: [Math.min(x0, x1), Math.min(y0, y1) - fs * 0.25, Math.max(x0, x1) + (uy ? fs : 0), Math.max(y0, y1) + fs * 0.9] });
        }
      }
    }
    return hits;
  };
  const doFind = async (q: string, caseSensitive = find.caseSensitive) => {
    const hits = await runFind(q, caseSensitive);
    setFind((f) => ({ ...f, q, hits, i: 0, caseSensitive }));
    if (hits.length) goto(hits[0].page);
  };
  const stepFind = (d: number) => {
    if (!find.hits.length) return;
    const i = (find.i + d + find.hits.length) % find.hits.length;
    setFind((f) => ({ ...f, i }));
    goto(find.hits[i].page, find.hits[i].rect[3] + 40);
  };

  // ── 소리 내어 읽기
  const [speaking, setSpeaking] = useState(false);
  const readAloud = async () => {
    if (speaking) {
      speechSynthesis.cancel();
      setSpeaking(false);
      return;
    }
    const e = edits.pages[current];
    const d = e ? docFor(e) : null;
    if (!d) return;
    const text = await pageText(await d.getPage(e.index + 1));
    const u = new SpeechSynthesisUtterance(text);
    u.lang = /[가-힣]/.test(text) ? "ko-KR" : "en-US";
    u.onend = () => setSpeaking(false);
    speechSynthesis.speak(u);
    setSpeaking(true);
  };
  useEffect(() => () => speechSynthesis.cancel(), []);

  // ── 전체 화면
  const [presenting, setPresenting] = useState(false);
  const present = async () => {
    try {
      await root.current?.requestFullscreen();
      setPresenting(true);
      setLayout("single");
      setFit("page");
    } catch {
      /* 안 됨 */
    }
  };
  useEffect(() => {
    const on = () => {
      if (!document.fullscreenElement) {
        setPresenting(false);
        setLayout("continuous");
      }
    };
    document.addEventListener("fullscreenchange", on);
    return () => document.removeEventListener("fullscreenchange", on);
  }, []);

  // ── 고른 것 지우기 · 단축키
  const deleteSel = () => {
    if (!sel) return;
    if (sel.kind === "annot") acts.removeAnnot(sel.id);
    else if (sel.kind === "content") acts.removeContent(sel.id);
    else if (sel.kind === "field") commit((e) => ({ ...e, newFields: e.newFields.filter((f) => f.uid !== sel.id) }));
    else acts.changeExisting(sel.id, { delete: true, replace: undefined, rect: undefined });
    setSel(null);
  };
  // 복사 · 붙여넣기 (Ctrl+C / Ctrl+V / Ctrl+D)
  const clip = useRef<{ annot?: Omit<NewAnnot, "page">; content?: Omit<ContentItem, "page"> } | null>(null);
  const copySel = () => {
    if (sel?.kind === "annot") {
      const a = edits.annots.find((x) => x.uid === sel.id);
      if (a) {
        const { uid: _u, pageKey: _p, ...rest } = a;
        clip.current = { annot: rest };
      }
    } else if (sel?.kind === "content") {
      const c = edits.content.find((x) => x.uid === sel.id);
      if (c) {
        const { uid: _u, pageKey: _p, ...rest } = c;
        clip.current = { content: rest };
      }
    } else if (sel?.kind === "existing") {
      const x = [...existing.values()].flat().find((e) => e.key === sel.id);
      if (x?.model) clip.current = { annot: edits.changes[x.key]?.replace ?? x.model };
    }
    if (clip.current) setNotice("복사했습니다. Ctrl+V 로 지금 쪽에 붙입니다.");
  };
  const paste = () => {
    const c = clip.current;
    const pageKey = edits.pages[current]?.key;
    if (!c || !pageKey) return;
    if (c.annot) {
      const b = annotBox(c.annot);
      const moved = b ? transformAnnotBy(c.annot, b, 12) : c.annot;
      const id = acts.addAnnot(pageKey, { ...moved, irt: undefined });
      setSel({ kind: "annot", id, pageKey });
      clip.current = { annot: moved };
    } else if (c.content) {
      const moved = moveContentBy(c.content, 12);
      const id = acts.addContent(pageKey, moved);
      setSel({ kind: "content", id, pageKey });
      clip.current = { content: moved };
    }
  };
  const keyRef = useRef<(e: KeyboardEvent) => void>(() => {});
  keyRef.current = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement;
    const typing = t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable || t.tagName === "SELECT";
    const k = e.key.toLowerCase();
    if (e.ctrlKey || e.metaKey) {
      if (k === "s") return stop(e, () => void (e.shiftKey ? saveAs() : save()));
      if (k === "p") return stop(e, () => void print());
      if (k === "f") return stop(e, () => setFind((f) => ({ ...f, open: true })));
      if (typing) return;
      if (k === "c" && sel && !window.getSelection()?.toString()) return stop(e, copySel);
      if (k === "v" && clip.current) return stop(e, paste);
      if (k === "d" && sel) return stop(e, () => (copySel(), paste()));
      if (k === "z") return stop(e, () => (e.shiftKey ? redo() : undo()));
      if (k === "y") return stop(e, redo);
      if (k === "=" || k === "+") return stop(e, () => zoomBy(1.2));
      if (k === "-") return stop(e, () => zoomBy(1 / 1.2));
      if (k === "0") return stop(e, () => setFit("page"));
      return;
    }
    if (typing) return;
    if ((k === "delete" || k === "backspace") && sel) return stop(e, deleteSel);
    if (k === "escape") {
      setSel(null);
      setTool("select");
    }
    if (layout === "single" || presenting) {
      if (k === "arrowright" || k === "pagedown" || k === " ") return stop(e, () => goto(current + 1));
      if (k === "arrowleft" || k === "pageup") return stop(e, () => goto(current - 1));
    }
    if (k === "home" && !typing) return stop(e, () => goto(0));
    if (k === "end" && !typing) return stop(e, () => goto(edits.pages.length - 1));
  };
  useEffect(() => {
    const on = (e: KeyboardEvent) => keyRef.current(e);
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, []);
  const zoomBy = (k: number) => {
    setFit(null);
    setScale((s) => Math.max(0.1, Math.min(8, s * k)));
  };
  const onWheel = (e: React.WheelEvent) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    zoomBy(e.deltaY < 0 ? 1.1 : 1 / 1.1);
  };

  // 손 도구: 끌어서 스크롤
  const handDrag = useRef<{ x: number; y: number; sx: number; sy: number } | null>(null);

  // ── 고른 것 속성
  const selAnnot = sel?.kind === "annot" ? edits.annots.find((a) => a.uid === sel.id) : undefined;
  const selContent = sel?.kind === "content" ? edits.content.find((c) => c.uid === sel.id) : undefined;
  const selField = sel?.kind === "field" ? edits.newFields.find((f) => f.uid === sel.id) : undefined;
  const selExisting = sel?.kind === "existing" ? [...existing.values()].flat().find((x) => x.key === sel.id) : undefined;
  const patchSel = (p: Partial<NewAnnot> & Partial<ContentItem>) => {
    if (selAnnot) acts.updateAnnot(selAnnot.uid, p);
    else if (selContent) acts.updateContent(selContent.uid, p);
    else if (selExisting?.model) {
      const cur = edits.changes[selExisting.key]?.replace ?? { ...selExisting.model, page: 0 };
      acts.changeExisting(selExisting.key, { replace: { ...cur, ...p, page: 0 } as NewAnnot });
    }
  };

  // ── 주석 목록
  const rows = useMemo(() => commentRows(edits, existing, edits.pages), [edits, existing]);
  const goRow = (r: CommentRow) => {
    goto(r.page);
    setSel(r.isNew ? { kind: "annot", id: r.key, pageKey: r.pageKey } : { kind: "existing", id: r.key, pageKey: r.pageKey });
  };
  const editRow = (r: CommentRow, text: string) => {
    if (r.isNew) acts.updateAnnot(r.key, { contents: text, ...(edits.annots.find((a) => a.uid === r.key)?.kind === "freetext" ? {} : {}) });
    else acts.changeExisting(r.key, edits.changes[r.key]?.replace ? { replace: { ...edits.changes[r.key]!.replace!, contents: text } } : { contents: text });
  };
  const replyRow = (r: CommentRow, text: string) => {
    const irt = r.isNew ? r.key : r.key.split(":")[0];
    const box = r.isNew ? annotBox(edits.annots.find((a) => a.uid === r.key) ?? ({ kind: "note" } as NewAnnot)) : [...existing.values()].flat().find((x) => x.key === r.key)?.rect;
    const at: Rect = box ? [box[2], box[3] - 20, box[2] + 20, box[3]] : [20, 20, 40, 40];
    acts.addAnnot(r.pageKey, { kind: "note", rect: at, contents: text, irt, color: [1, 0.85, 0.2], author: opts.author, opacity: 0 });
  };
  const deleteRow = (r: CommentRow) => (r.isNew ? acts.removeAnnot(r.key) : acts.changeExisting(r.key, { delete: true }));
  const stateRow = (r: CommentRow, s: string) => (r.isNew ? acts.updateAnnot(r.key, { state: s }) : acts.changeExisting(r.key, { state: s || "None" }));

  // ── 첨부
  const attRows: AttachmentRow[] = useMemo(
    () => [...attachments.filter((a) => !edits.attachmentsRemove.includes(a.name)), ...edits.attachmentsAdd.map((a) => ({ name: a.name, size: 0, description: a.description, added: true }))],
    [attachments, edits.attachmentsAdd, edits.attachmentsRemove],
  );
  const addAttachment = async () => {
    const path = await pickAnyPath();
    if (!path) return;
    const name = path.split(/[\\/]/).pop() ?? "첨부";
    commit((e) => ({ ...e, attachmentsAdd: [...e.attachmentsAdd.filter((a) => a.name !== name), { name, path, description: "" }] }));
  };
  const saveAttachment = async (r: AttachmentRow) => {
    if (!r.content) return;
    const ext = r.name.includes(".") ? r.name.split(".").pop()! : "bin";
    const path = await pickExportPath(r.name, ext, "첨부 파일");
    if (!path) return;
    let bin = "";
    for (let i = 0; i < r.content.length; i += 0x8000) bin += String.fromCharCode(...r.content.subarray(i, i + 0x8000));
    await saveBinaryFile(path, btoa(bin));
    setNotice("첨부 파일을 저장했습니다.");
  };
  const removeAttachment = (r: AttachmentRow) => commit((e) => (r.added ? { ...e, attachmentsAdd: e.attachmentsAdd.filter((a) => a.name !== r.name) } : { ...e, attachmentsRemove: [...e.attachmentsRemove, r.name] }));

  // ── 양식
  const resetForm = () => {
    if (!window.confirm("양식에 채운 값을 모두 지울까요?")) return;
    for (const list of existing.values())
      for (const x of list)
        if (x.isWidget) {
          const cur = (storage as unknown as { getRawValue: (k: string) => Record<string, unknown> | undefined }).getRawValue(x.id);
          storage.setValue(x.id, { value: typeof cur?.value === "boolean" ? false : Array.isArray(cur?.value) ? [] : "" });
        }
    setFormDirty(true);
    setRenderKeys((r) => Object.fromEntries(edits.pages.map((p) => [p.key, (r[p.key] ?? 0) + 1])));
  };
  const deleteExistingField = () => {
    if (!selExisting?.isWidget) return;
    commit((e) => ({ ...e, removeFields: [...e.removeFields, selExisting.id] }));
  };

  // ── 숨은 정보 지우기
  const sanitize = (o: { info: boolean; attachments: boolean; comments: boolean; forms: boolean; bookmarks: boolean }) => {
    setDlg(null);
    commit((e) => {
      let n = { ...e };
      if (o.info) n.info = { title: "", author: "", subject: "", keywords: "", creator: "" };
      if (o.attachments) n = { ...n, attachmentsRemove: attachments.map((a) => a.name), attachmentsAdd: [] };
      if (o.comments) {
        const changes = { ...n.changes };
        for (const list of existing.values()) for (const x of list) if (!x.isWidget && x.subtype !== "Link") changes[x.key] = { id: x.key, delete: true };
        n = { ...n, changes, annots: n.annots.filter((a) => a.kind === "link") };
      }
      if (o.forms) n.flatten = true;
      if (o.bookmarks) n.outline = [];
      return n;
    });
    setNotice("저장하면 고른 정보를 지웁니다.");
  };

  // ── 레이어
  const toggleLayer = (id: string, v: boolean) => {
    (occ as { setVisibility: (id: string, v: boolean) => void })?.setVisibility(id, v);
    setLayers((ls) => ls.map((l) => (l.id === id ? { ...l, visible: v } : l)));
    setRenderKeys((r) => Object.fromEntries(edits.pages.map((p) => [p.key, (r[p.key] ?? 0) + 1])));
  };

  const pageIndex = useMemo(() => new Map(edits.pages.map((p, i) => [p.key, i])), [edits.pages]);
  const outlineNodes = edits.outline ?? baseOutline;
  const labels = useMemo(() => pageLabels(edits.pageLabels ?? (edits.pagesChanged ? [] : meta?.pageLabels ?? []), edits.pages.length), [edits.pageLabels, edits.pagesChanged, meta, edits.pages.length]);

  // ── 리본
  const tbtn = (t: Tool, label: string, icon: React.ReactNode, title?: string) => ({ label, icon, on: tool === t, run: () => setTool(tool === t ? "select" : t), title: title ?? label });
  const big = (label: string, icon: React.ReactNode, run: () => void, extra: Partial<{ title: string; on: boolean; disabled: boolean; dot: boolean }> = {}) => ({ label, icon, run, big: true, ...extra });
  const colorNode = (
    <span className="pdf-style">
      <label title="선 · 표시 색">
        <input type="color" value={toHex(opts.color)} onChange={(e) => setOpts({ ...opts, color: fromHex(e.target.value) })} />
      </label>
      <label title="채우기 색">
        <input type="checkbox" checked={!!opts.fill} onChange={(e) => setOpts({ ...opts, fill: e.target.checked ? [1, 1, 0.8] : null })} />
        {opts.fill && <input type="color" value={toHex(opts.fill)} onChange={(e) => setOpts({ ...opts, fill: fromHex(e.target.value) })} />}
      </label>
      <select title="두께" value={opts.width} onChange={(e) => setOpts({ ...opts, width: Number(e.target.value) })}>
        {[0.5, 1, 2, 3, 4, 6, 8, 12].map((w) => (
          <option key={w} value={w}>
            {w}pt
          </option>
        ))}
      </select>
      <select title="불투명도" value={opts.opacity} onChange={(e) => setOpts({ ...opts, opacity: Number(e.target.value) })}>
        {[1, 0.8, 0.6, 0.4, 0.2].map((o) => (
          <option key={o} value={o}>
            {Math.round(o * 100)}%
          </option>
        ))}
      </select>
    </span>
  );
  const textNode = (
    <span className="pdf-style">
      <select title="글꼴" value={opts.font} onChange={(e) => setOpts({ ...opts, font: e.target.value })}>
        {(fonts.length ? fonts : [DEFAULT_FONT]).map((f) => (
          <option key={f}>{f}</option>
        ))}
      </select>
      <select title="크기" value={opts.fontSize} onChange={(e) => setOpts({ ...opts, fontSize: Number(e.target.value) })}>
        {[6, 8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 32, 36, 48, 72].map((s) => (
          <option key={s} value={s}>
            {s}
          </option>
        ))}
      </select>
      <label title="글자 색">
        <input type="color" value={toHex(opts.textColor)} onChange={(e) => setOpts({ ...opts, textColor: fromHex(e.target.value) })} />
      </label>
      <button className={opts.bold ? "is-on" : ""} title="굵게" onClick={() => setOpts({ ...opts, bold: !opts.bold })}>
        <b>가</b>
      </button>
    </span>
  );
  const tabs: RibbonTab[] = [
    {
      name: "홈",
      groups: [
        { name: "파일", items: [big("저장", <Save size={20} />, () => void save(), { dot: dirty, title: "저장 (Ctrl+S)" }), big("다른 이름으로", <SaveAll size={20} />, () => void saveAs(), { title: "다른 이름으로 저장 (Ctrl+Shift+S)" }), big("인쇄", <Printer size={20} />, () => void print(), { title: "인쇄 (Ctrl+P)" })] },
        {
          name: "내보내기",
          items: [
            { label: "그림", icon: <FileImage size={16} />, run: () => setDlg({ kind: "images" }), title: "쪽을 PNG · JPEG 그림으로" },
            { label: "Word", icon: <FileText size={16} />, run: () => void exportWord(), title: "Word 문서 (.docx) 로 — 문단 · 글자 크기 · 정렬" },
            { label: "Excel", icon: <Table2 size={16} />, run: () => void exportExcel(), title: "Excel 통합 문서 (.xlsx) 로 — 쪽마다 시트, 줄 · 칸 나눔" },
            { label: "텍스트", icon: <FileText size={16} />, run: () => void exportText(), title: "글자만 .txt 로" },
            { label: "쪽 추출", icon: <FileDown size={16} />, run: () => setDlg({ kind: "extract" }), title: "고른 쪽을 새 PDF 로" },
          ],
        },
        { name: "도구", items: [tbtn("select", "고르기", <MousePointer2 size={16} />, "글자 · 주석 고르기"), tbtn("hand", "손", <Hand size={16} />, "끌어서 넘기기"), tbtn("snapshot", "스냅숏", <ScanLine size={16} />, "영역을 그림으로 복사"), { label: "찾기", icon: <Search size={16} />, run: () => setFind((f) => ({ ...f, open: true })), title: "찾기 (Ctrl+F)" }] },
        { name: "문서", items: [{ label: "속성", icon: <Info size={16} />, run: () => setDlg({ kind: "props" }), title: "문서 속성 · 처음 보기" }, { label: "줄이기", icon: <Minimize2 size={16} />, on: edits.compact, run: () => commit((e) => ({ ...e, compact: !e.compact })), title: "저장할 때 객체 스트림으로 줄이고 안 쓰는 객체를 정리" }, { label: "소리 내어 읽기", icon: <Volume2 size={16} />, on: speaking, run: () => void readAloud(), title: "지금 쪽 읽기" }] },
        { name: "되돌리기", items: [{ label: "실행 취소", icon: <Undo2 size={16} />, run: undo, disabled: !hist.past.length, title: "실행 취소 (Ctrl+Z)" }, { label: "다시 실행", icon: <Redo2 size={16} />, run: redo, disabled: !hist.future.length, title: "다시 실행 (Ctrl+Y)" }] },
      ],
    },
    {
      name: "주석",
      groups: [
        { name: "글자 표시", items: [tbtn("highlight", "형광펜", <Highlighter size={16} />, "글자를 끌어 형광펜"), tbtn("underline", "밑줄", <Underline size={16} />), tbtn("strikeout", "취소선", <Strikethrough size={16} />), tbtn("squiggly", "물결선", <Waves size={16} />), tbtn("caret", "삽입 표시", <Baseline size={16} />)] },
        { name: "메모", items: [tbtn("note", "메모", <StickyNote size={16} />, "누른 곳에 메모"), tbtn("freetext", "글상자", <Type size={16} />, "끌어서 글상자"), { label: "도장", icon: <Stamp size={16} />, on: tool === "stamp", run: () => setDlg({ kind: "stamp" }), title: "도장 고르기" }] },
        { name: "그리기", items: [tbtn("ink", "펜", <PenTool size={16} />), tbtn("eraser", "지우개", <Eraser size={16} />, "펜 선 지우기"), tbtn("line", "선", <Minus size={16} />), tbtn("arrow", "화살표", <ArrowRight size={16} />), tbtn("square", "사각형", <Square size={16} />), tbtn("circle", "타원", <Circle size={16} />), tbtn("polygon", "다각형", <Pentagon size={16} />, "누르며 꼭짓점, 두 번 눌러 끝"), tbtn("polyline", "꺾은선", <Spline size={16} />, "누르며 꼭짓점, 두 번 눌러 끝")] },
        { name: "모양", items: [{ node: colorNode }, { node: textNode }] },
        { name: "재기", items: [tbtn("measure", "거리", <Ruler size={16} />, "끌어서 거리 재기 (mm)"), tbtn("area", "넓이", <SquareDashed size={16} />, "누르며 꼭짓점, 두 번 눌러 넓이 · 둘레")] },
        { name: "주고받기", items: [{ label: "주석 내보내기", icon: <FileDown size={16} />, run: () => void exportComments(), title: "주석 · 양식 값을 XFDF 로 (Acrobat 과 주고받기)" }, { label: "주석 가져오기", icon: <FilePlus2 size={16} />, run: () => void importComments(), title: "XFDF 주석을 이 문서에" }] },
        { name: "설정", items: [{ label: "도구 유지", icon: <Wand2 size={16} />, on: sticky, run: () => setSticky(!sticky), title: "그린 뒤에도 같은 도구를 계속" }, { label: "작성자", icon: <PenLine size={16} />, run: () => setOpts({ ...opts, author: window.prompt("주석 작성자 이름", opts.author) ?? opts.author }), title: `작성자: ${opts.author || "(없음)"}` }, { label: "주석 목록", icon: <MessageSquare size={16} />, on: panel === "comments", run: () => setPanel(panel === "comments" ? null : "comments") }] },
      ],
    },
    {
      name: "편집",
      groups: [
        { name: "글자 · 그림", items: [tbtn("addtext", "글자 넣기", <TextCursorInput size={16} />, "누른 곳에 글자를 쪽 내용으로"), tbtn("edittext", "글자 고치기", <PenSquare size={16} />, "쪽의 글자를 눌러 고치기"), { label: "그림 넣기", icon: <ImageIcon size={16} />, on: tool === "addimage", run: () => void pickImageThen((img) => (setOpts({ ...opts, image: img }), setToolRaw("addimage"))), title: "그림을 고른 뒤 쪽을 누르기" }, tbtn("whiteout", "흰색으로 덮기", <RectangleHorizontal size={16} />, "끌어서 흰색 사각형")] },
        { name: "도형 (내용)", items: [tbtn("shape-rect", "사각형", <Square size={16} />, "쪽 내용에 사각형"), tbtn("shape-ellipse", "타원", <Circle size={16} />, "쪽 내용에 타원"), tbtn("shape-line", "선", <Minus size={16} />, "쪽 내용에 선")] },
        { name: "링크", items: [tbtn("link", "링크", <Link2 size={16} />, "끌어서 링크 영역")] },
        { name: "스캔", items: [big("글자 인식", <ScanText size={20} />, () => void ocrLanguages().then((l) => setDlg({ kind: "ocr", languages: l }), () => setDlg({ kind: "ocr", languages: [] })), { title: "스캔한 쪽의 글자를 읽어 찾기 · 복사가 되게 (OCR)" })] },
        { name: "꾸밈", items: [{ label: "워터마크", icon: <Droplets size={16} />, run: () => void openGeomDialog("watermark") }, { label: "머리글 · 바닥글", icon: <ChevronsUpDown size={16} />, run: () => void openGeomDialog("header") }, { label: "배경", icon: <Layers size={16} />, run: () => void openGeomDialog("background") }, { label: "쪽 번호", icon: <Hash size={16} />, run: () => void openGeomDialog("pagenum") }, { label: "베이츠 번호", icon: <ListOrdered size={16} />, run: () => void openGeomDialog("bates") }] },
        { name: "모양", items: [{ node: textNode }, { node: colorNode }] },
      ],
    },
    {
      name: "쪽",
      groups: [
        { name: "보기", items: [big("쪽 구성", <Files size={20} />, () => setOrganizer(!organizer), { on: organizer, title: "썸네일로 쪽 순서 바꾸기 · 넣기 · 빼기" })] },
        { name: "돌리기", items: [{ label: "왼쪽", icon: <RotateCcw size={16} />, run: () => rotatePages(keysOrCurrent(), -90) }, { label: "오른쪽", icon: <RotateCw size={16} />, run: () => rotatePages(keysOrCurrent(), 90) }] },
        {
          name: "넣기",
          items: [
            { label: "빈 쪽", icon: <FilePlus2 size={16} />, run: () => setDlg({ kind: "blank" }) },
            { label: "파일에서", icon: <Files size={16} />, run: () => void insertFiles(current + 1), title: "다른 PDF 의 쪽 넣기 (합치기)" },
            { label: "그림에서", icon: <FileImage size={16} />, run: () => void insertImages(current + 1), title: "그림 파일마다 한 쪽" },
            { label: "바꾸기", icon: <Copy size={16} />, run: () => void replacePages(), title: "고른 쪽을 다른 PDF 의 쪽으로 바꾸기" },
          ],
        },
        {
          name: "정리",
          items: [
            { label: "지우기", icon: <FileX2 size={16} />, run: () => deletePages(keysOrCurrent()) },
            { label: "복제", icon: <Copy size={16} />, run: () => duplicatePages(keysOrCurrent()) },
            { label: "추출", icon: <FileDown size={16} />, run: () => setDlg({ kind: "extract" }) },
            { label: "나누기", icon: <Scissors size={16} />, run: () => setDlg({ kind: "split" }) },
            { label: "순서 뒤집기", icon: <ArrowRight size={16} />, run: () => pagesEdit((ps) => [...ps].reverse()) },
          ],
        },
        { name: "자르기", items: [tbtn("crop", "자르기", <Crop size={16} />, "끌어서 남길 영역"), { label: "자르기 풀기", icon: <Maximize size={16} />, run: () => pagesEdit((ps) => ps.map((p) => (keysOrCurrent().includes(p.key) ? { ...p, crop: undefined } : p))) }] },
        { name: "번호", items: [{ label: "쪽 번호 매기기", icon: <ListOrdered size={16} />, run: () => setDlg({ kind: "labels" }), title: "구간별 쪽 번호 모양 (i, ii · 1, 2 · 앞붙이)" }] },
      ],
    },
    {
      name: "양식",
      groups: [
        { name: "필드 만들기", items: [tbtn("field-text", "텍스트", <TextCursorInput size={16} />), tbtn("field-checkbox", "확인란", <SquareCheck size={16} />), tbtn("field-radio", "라디오", <CircleDot size={16} />), tbtn("field-combo", "콤보", <ChevronsUpDown size={16} />), tbtn("field-list", "목록", <List size={16} />), tbtn("field-button", "단추", <MousePointerClick size={16} />), tbtn("field-signature", "서명", <Signature size={16} />)] },
        { name: "필드", items: [{ label: "속성", icon: <Info size={16} />, disabled: !selField, run: () => selField && setDlg({ kind: "field", pageKey: selField.pageKey, field: selField, uid: selField.uid }) }, { label: "필드 지우기", icon: <Trash2 size={16} />, disabled: !selField && !selExisting?.isWidget, run: () => (selField ? deleteSel() : deleteExistingField()) }] },
        { name: "값", items: [{ label: "양식 지우기", icon: <Eraser size={16} />, run: resetForm, title: "채운 값 모두 지우기" }, { label: "평면화", icon: <Layers size={16} />, on: edits.flatten, run: () => commit((e) => ({ ...e, flatten: !e.flatten })), title: "저장할 때 주석 · 양식을 쪽 내용으로 합치기" }] },
        { name: "채우기 및 서명", items: [big("서명", <Signature size={20} />, () => setDlg({ kind: "signature" }), { title: "서명을 그리거나 입력해서 넣기" })] },
      ],
    },
    {
      name: "보호",
      groups: [
        { name: "가리기", items: [tbtn("redact", "가리기 표시", <Brush size={16} />, "글자를 끌거나 영역을 끌어 표시"), { label: "글자로 찾아 표시", icon: <Search size={16} />, run: redactSearch }, big("가리기 적용", <Shield size={20} />, applyRedactions, { title: "표시한 곳의 글자 · 그림 · 선을 실제로 지우고 칠한다" })] },
        { name: "암호", items: [big("암호 보안", <FileLock2 size={20} />, () => setDlg({ kind: "security" }), { title: "열기 암호 · 권한 암호 (AES-256)", on: !!edits.security && !edits.security.remove }), { label: "보안 해제", icon: <ShieldCheck size={16} />, disabled: !meta?.encrypted, run: () => (meta?.owner ? commit((e) => ({ ...e, security: { remove: true } })) : window.alert("권한 암호로 다시 열어야 보안을 풀 수 있습니다.")) }] },
        { name: "정리", items: [{ label: "숨은 정보 지우기", icon: <Eraser size={16} />, run: () => setDlg({ kind: "sanitize" }) }, { label: "꾸밈 지우기", icon: <Droplets size={16} />, run: () => removeArtifacts(["Watermark", "Header", "Footer", "Background"]), title: "워터마크 · 머리글 · 바닥글 · 배경 지우기" }] },
        { name: "서명", items: [{ label: "서명 확인", icon: <ShieldCheck size={16} />, on: panel === "signatures", run: () => setPanel(panel === "signatures" ? null : "signatures") }] },
      ],
    },
    {
      name: "보기",
      groups: [
        { name: "확대/축소", items: [{ label: "확대", icon: <ZoomIn size={16} />, run: () => zoomBy(1.2) }, { label: "축소", icon: <ZoomOut size={16} />, run: () => zoomBy(1 / 1.2) }, { label: "너비 맞춤", icon: <Columns2 size={16} />, on: fit === "width", run: () => setFit("width") }, { label: "쪽 맞춤", icon: <Maximize size={16} />, on: fit === "page", run: () => setFit("page") }, { label: "100%", icon: <Eye size={16} />, run: () => (setFit(null), setScale(1)) }] },
        { name: "쪽 보기", items: [{ label: "연속", icon: <List size={16} />, on: layout === "continuous", run: () => setLayout("continuous") }, { label: "두 쪽", icon: <Columns2 size={16} />, on: layout === "two", run: () => setLayout("two") }, { label: "한 쪽", icon: <Square size={16} />, on: layout === "single", run: () => setLayout("single") }] },
        { name: "돌리기", items: [{ label: "보기 왼쪽", icon: <RotateCcw size={16} />, run: () => setViewRotation((r) => (r + 270) % 360) }, { label: "보기 오른쪽", icon: <RotateCw size={16} />, run: () => setViewRotation((r) => (r + 90) % 360) }] },
        {
          name: "창",
          items: [
            { label: "쪽", icon: <Files size={16} />, on: panel === "pages", run: () => setPanel(panel === "pages" ? null : "pages") },
            { label: "책갈피", icon: <BookMarked size={16} />, on: panel === "outline", run: () => setPanel(panel === "outline" ? null : "outline") },
            { label: "주석", icon: <MessageSquare size={16} />, on: panel === "comments", run: () => setPanel(panel === "comments" ? null : "comments") },
            { label: "첨부", icon: <Paperclip size={16} />, on: panel === "attachments", run: () => setPanel(panel === "attachments" ? null : "attachments") },
            { label: "레이어", icon: <Layers size={16} />, on: panel === "layers", run: () => setPanel(panel === "layers" ? null : "layers") },
          ],
        },
        { name: "비교", items: [big("문서 비교", <GitCompare size={20} />, () => void runCompare(), { title: "다른 PDF (옛 판) 와 글자가 바뀐 곳 찾기" })] },
        { name: "읽기", items: [{ label: "어둡게", icon: <Moon size={16} />, on: dark, run: () => setDark(!dark), title: "어두운 바탕에 밝은 글자" }, big("전체 화면", <Fullscreen size={20} />, () => void present(), { title: "발표하듯 한 쪽씩 (Esc 로 끝)" })] },
      ],
    },
  ];

  const quick = (
    <>
      <button className="ribbon__tool" title="저장 (Ctrl+S)" onClick={() => void save()}>
        <Save size={14} />
      </button>
      <button className="ribbon__tool" title="실행 취소" disabled={!hist.past.length} onClick={undo}>
        <Undo2 size={14} />
      </button>
      <button className="ribbon__tool" title="다시 실행" disabled={!hist.future.length} onClick={redo}>
        <Redo2 size={14} />
      </button>
    </>
  );
  const right = (
    <span className="pdf-nav">
      <input
        className="pdf-nav__page"
        value={labels[current] || String(current + 1)}
        onChange={() => {}}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Enter") {
            const v = (e.target as HTMLInputElement).value;
            const byLabel = labels.indexOf(v);
            goto(byLabel >= 0 ? byLabel : Number(v) - 1);
          }
        }}
        onFocus={(e) => e.target.select()}
        title="쪽 번호를 쓰고 Enter"
      />
      <span>/ {edits.pages.length}</span>
      <button onClick={() => zoomBy(1 / 1.2)} title="축소">
        <ZoomOut size={14} />
      </button>
      <span className="pdf-nav__zoom">{Math.round(scale * 100)}%</span>
      <button onClick={() => zoomBy(1.2)} title="확대">
        <ZoomIn size={14} />
      </button>
    </span>
  );

  const visiblePages = layout === "single" ? [current] : null;

  return (
    <div ref={root} className={`pdf-viewer${presenting ? " is-presenting" : ""}`}>
      {!presenting && <SheetRibbon tabs={tabs} quick={quick} right={right} initial="홈" />}
      <ViewerShell layout="fill">
        <div className="pdf-body">
          {panel && !presenting && (
            <aside className={`pdf-side${organizer && panel === "pages" ? " is-wide" : ""}`}>
              <div className="pdf-side__tabs">
                {(
                  [
                    ["pages", "쪽", <Files key="p" size={14} />],
                    ["outline", "책갈피", <BookMarked key="o" size={14} />],
                    ["comments", "주석", <MessageSquare key="c" size={14} />],
                    ["attachments", "첨부", <Paperclip key="a" size={14} />],
                    ["layers", "레이어", <Layers key="l" size={14} />],
                    ["signatures", "서명", <ShieldCheck key="s" size={14} />],
                  ] as const
                ).map(([k, l, ic]) => (
                  <button key={k} className={panel === k ? "is-on" : ""} onClick={() => setPanel(k)} title={l}>
                    {ic}
                  </button>
                ))}
              </div>
              {panel === "pages" && (
                <PagesPanel
                  pages={edits.pages}
                  docFor={docFor}
                  current={current}
                  selected={selPages}
                  big={organizer}
                  labels={labels}
                  onSelect={setSelPages}
                  onGo={goto}
                  onMove={movePages}
                  onRotate={rotatePages}
                  onDelete={deletePages}
                  onDuplicate={duplicatePages}
                  onInsertBlank={(at) => insertBlank(at)}
                  onInsertFile={(at) => void insertFiles(at)}
                />
              )}
              {panel === "outline" && (
                <OutlinePanel
                  nodes={outlineNodes}
                  pageIndex={pageIndex}
                  current={{ key: edits.pages[current]?.key ?? "b0" }}
                  onGo={(n) => (n.uri ? void openUrl(n.uri) : n.pageKey !== undefined && pageIndex.has(n.pageKey) && goto(pageIndex.get(n.pageKey)!, n.top))}
                  onChange={(n) => commit((e) => ({ ...e, outline: n }))}
                />
              )}
              {panel === "comments" && <CommentsPanel rows={rows} selected={sel?.id ?? null} onGo={goRow} onEdit={editRow} onReply={replyRow} onDelete={deleteRow} onState={stateRow} />}
              {panel === "attachments" && <AttachmentsPanel rows={attRows} onAdd={() => void addAttachment()} onSave={(r) => void saveAttachment(r)} onRemove={removeAttachment} />}
              {panel === "layers" && <LayersPanel groups={layers} onToggle={toggleLayer} />}
              {panel === "signatures" && <SignaturesPanel list={meta?.signatures ?? []} onGo={goto} />}
              {panel === "compare" && compare && (
                <ComparePanel
                  name={compare.name}
                  changes={compare.changes}
                  onGo={(c) => goto(c.page, c.rect ? c.rect[3] + 30 : undefined)}
                  onClose={() => {
                    setCompare(null);
                    setPanel("pages");
                  }}
                />
              )}
            </aside>
          )}
          <div
            ref={scroller}
            className={`pdf-scroll pdf-scroll--${layout}${tool === "hand" ? " is-hand" : ""}`}
            onWheel={onWheel}
            onPointerDown={(e) => {
              if (tool === "hand" && scroller.current) {
                handDrag.current = { x: e.clientX, y: e.clientY, sx: scroller.current.scrollLeft, sy: scroller.current.scrollTop };
                (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
              } else if (tool === "select" && (e.target as HTMLElement).classList.contains("pdf-scroll")) setSel(null);
            }}
            onPointerMove={(e) => {
              const h = handDrag.current;
              if (!h || !scroller.current) return;
              scroller.current.scrollLeft = h.sx - (e.clientX - h.x);
              scroller.current.scrollTop = h.sy - (e.clientY - h.y);
            }}
            onPointerUp={() => (handDrag.current = null)}
          >
            {find.open && (
              <div className="pdf-find" onKeyDown={(e) => e.stopPropagation()}>
                <Search size={14} />
                <input
                  autoFocus
                  placeholder="문서에서 찾기"
                  defaultValue={find.q}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      const q = (e.target as HTMLInputElement).value;
                      if (q === find.q && find.hits.length) stepFind(e.shiftKey ? -1 : 1);
                      else void doFind(q);
                    }
                    if (e.key === "Escape") setFind({ q: "", hits: [], i: 0, open: false, caseSensitive: find.caseSensitive });
                  }}
                />
                <span>{find.q ? (find.hits.length ? `${find.i + 1} / ${find.hits.length}` : "없음") : ""}</span>
                <button onClick={() => stepFind(-1)} title="이전">
                  ▲
                </button>
                <button onClick={() => stepFind(1)} title="다음">
                  ▼
                </button>
                <label title="대소문자 구분">
                  <input type="checkbox" checked={find.caseSensitive} onChange={(e) => void doFind(find.q, e.target.checked)} />
                  Aa
                </label>
                <button onClick={() => setFind({ q: "", hits: [], i: 0, open: false, caseSensitive: find.caseSensitive })} title="닫기">
                  ×
                </button>
              </div>
            )}
            <div className="pdf-pages">
              {edits.pages.map((entry, i) => {
                if (visiblePages && !visiblePages.includes(i)) return null;
                const hits = [...find.hits.filter((h) => h.page === i).map((h) => h.rect), ...(compare && panel === "compare" ? compare.changes.filter((c) => c.page === i && c.kind === "add" && c.rect).map((c) => c.rect!) : [])];
                const cur = find.hits[find.i];
                return (
                  <PdfPage
                    key={entry.key}
                    entry={entry}
                    index={i}
                    page={proxyFor(entry)}
                    occ={entry.src === 0 ? occ : undefined}
                    isBase={entry.src === 0}
                    scale={scale}
                    viewRotation={viewRotation}
                    tool={tool}
                    opts={opts}
                    edits={edits}
                    existing={entry.src === 0 ? existing.get(entry.index) ?? [] : []}
                    sel={sel}
                    onSel={setSel}
                    acts={acts}
                    hits={hits}
                    current={cur && cur.page === i ? cur.rect : null}
                    renderKey={renderKeys[entry.key] ?? 0}
                    link={entry.src === 0 ? link : null}
                    storage={storage}
                    visible={(visible.has(i) || layout === "single") && (entry.src !== 0 || existing.has(entry.index))}
                    dark={dark}
                  />
                );
              })}
            </div>
          </div>
        </div>
      </ViewerShell>
      {(selAnnot || selContent || selExisting || selField) && tool === "select" && !presenting && (
        <div className="pdf-props-bar" onKeyDown={(e) => e.stopPropagation()}>
          {(selAnnot || selContent || selExisting?.model) && (
            <>
              <label title="색">
                <input type="color" value={toHex((selAnnot?.color ?? selContent?.color ?? edits.changes[selExisting?.key ?? ""]?.replace?.color ?? selExisting?.model?.color ?? [0, 0, 0]) as Rgb)} onChange={(e) => patchSel({ color: fromHex(e.target.value) })} />
              </label>
              {(selAnnot?.kind === "freetext" || selContent?.kind === "text") && (
                <>
                  <select value={selAnnot?.fontSize ?? selContent?.size ?? 12} onChange={(e) => (selAnnot ? patchSel({ fontSize: Number(e.target.value), text: wrapText(selAnnot.contents ?? selAnnot.text ?? "", (annotBox(selAnnot)?.[2] ?? 0) - (annotBox(selAnnot)?.[0] ?? 0) - 4, Number(e.target.value), selAnnot.font, selAnnot.bold).join("\n") }) : patchSel({ size: Number(e.target.value) }))}>
                    {[6, 8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 32, 36, 48, 72, 96].map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                  <label title="글자 색">
                    가
                    <input type="color" value={toHex((selAnnot?.textColor ?? selContent?.color ?? [0, 0, 0]) as Rgb)} onChange={(e) => (selAnnot ? patchSel({ textColor: fromHex(e.target.value) }) : patchSel({ color: fromHex(e.target.value) }))} />
                  </label>
                  <button onClick={() => {
                    const cur = selAnnot ? selAnnot.contents ?? selAnnot.text ?? "" : (selContent?.lines ?? []).join("\n");
                    const t = window.prompt("글자", cur);
                    if (t === null) return;
                    if (selAnnot) {
                      const b = annotBox(selAnnot);
                      patchSel({ contents: t, text: wrapText(t, (b ? b[2] - b[0] : 200) - 4, selAnnot.fontSize ?? 12, selAnnot.font, selAnnot.bold).join("\n") });
                    } else patchSel({ lines: t.split("\n") });
                  }}>
                    글자 고치기
                  </button>
                </>
              )}
              {selAnnot && ["square", "circle", "polygon", "line", "freetext"].includes(selAnnot.kind) && (
                <label title="채우기">
                  채우기
                  <input type="checkbox" checked={!!selAnnot.fill} onChange={(e) => patchSel({ fill: e.target.checked ? [1, 1, 0.8] : undefined })} />
                  {selAnnot.fill && <input type="color" value={toHex(selAnnot.fill)} onChange={(e) => patchSel({ fill: fromHex(e.target.value) })} />}
                </label>
              )}
              {(selAnnot && ["ink", "line", "square", "circle", "polygon", "polyline"].includes(selAnnot.kind)) || selContent?.kind === "rect" || selContent?.kind === "ellipse" || selContent?.kind === "line" ? (
                <select title="두께" value={selAnnot?.width ?? selContent?.width ?? 1} onChange={(e) => patchSel({ width: Number(e.target.value) })}>
                  {[0.5, 1, 2, 3, 4, 6, 8, 12].map((w) => (
                    <option key={w} value={w}>
                      {w}pt
                    </option>
                  ))}
                </select>
              ) : null}
              <select title="불투명도" value={selAnnot?.opacity ?? selContent?.opacity ?? 1} onChange={(e) => patchSel({ opacity: Number(e.target.value) })}>
                {[1, 0.8, 0.6, 0.4, 0.2].map((o) => (
                  <option key={o} value={o}>
                    {Math.round(o * 100)}%
                  </option>
                ))}
              </select>
            </>
          )}
          {(selAnnot || selExisting) && !selExisting?.isWidget && (
            <button
              onClick={() => {
                const cur = selAnnot?.contents ?? edits.changes[selExisting?.key ?? ""]?.contents ?? selExisting?.contents ?? "";
                const t = window.prompt("메모 내용", cur);
                if (t === null) return;
                if (selAnnot) acts.updateAnnot(selAnnot.uid, { contents: t });
                else if (selExisting) editRow({ key: selExisting.key } as CommentRow, t);
              }}
            >
              메모
            </button>
          )}
          {selField && (
            <button onClick={() => setDlg({ kind: "field", pageKey: selField.pageKey, field: selField, uid: selField.uid })}>속성</button>
          )}
          <button className="pdf-props-bar__del" onClick={() => (selExisting?.isWidget ? deleteExistingField() : deleteSel())} title="지우기 (Delete)">
            <Trash2 size={14} />
          </button>
        </div>
      )}
      {notice && (
        <div className="pdf-notice" onClick={() => setNotice(null)}>
          {notice}
        </div>
      )}
      {printImgs && (
        <PrintRoot papers={printImgs.map((p, i) => ({ name: `pdf${i}`, width: `${p.w}pt`, height: `${p.h}pt` }))} onDone={() => setPrintImgs(null)}>
          {printImgs.map((p, i) => (
            <div key={i} className="print-page" style={{ page: `pdf${i}`, width: `${p.w}pt`, height: `${p.h - 0.5}pt` } as React.CSSProperties}>
              <img src={p.src} alt="" />
            </div>
          ))}
        </PrintRoot>
      )}
      {dlg?.kind === "props" && (
        <PropertiesDialog
          info={{ ...info2, ...(edits.info ?? {}) }}
          meta={meta}
          stats={{ path: info.path, size: bytes.length, pages: edits.pages.length, pageSize: pageSizeText(firstSize) }}
          view={edits.view ?? { pageLayout: meta?.view.pageLayout ?? "", pageMode: meta?.view.pageMode ?? "", openZoom: "", fitWindow: !!meta?.view.fitWindow, centerWindow: !!meta?.view.centerWindow, displayDocTitle: !!meta?.view.displayDocTitle, hideToolbar: !!meta?.view.hideToolbar, hideMenubar: !!meta?.view.hideMenubar }}
          onApply={(i, v: ViewPrefs) => {
            setDlg(null);
            commit((e) => ({ ...e, info: i, view: v }));
          }}
          onClose={() => setDlg(null)}
        />
      )}
      {dlg?.kind === "security" && (
        <SecurityDialog
          meta={meta}
          onApply={(s) => {
            setDlg(null);
            commit((e) => ({ ...e, security: s }));
            setNotice(s.remove ? "저장하면 암호를 풉니다." : "저장하면 암호를 겁니다.");
          }}
          onClose={() => setDlg(null)}
        />
      )}
      {dlg?.kind === "watermark" && <WatermarkDialog fonts={fonts} total={edits.pages.length} current={current} geoms={dlg.geoms} onApply={addItems} onRemove={() => removeArtifacts(["Watermark"])} onClose={() => setDlg(null)} />}
      {(dlg?.kind === "header" || dlg?.kind === "pagenum" || dlg?.kind === "bates") && <HeaderFooterDialog fonts={fonts} total={edits.pages.length} current={current} geoms={dlg.geoms} mode={dlg.kind} onApply={addItems} onRemove={() => removeArtifacts(["Header", "Footer"])} onClose={() => setDlg(null)} />}
      {dlg?.kind === "background" && <BackgroundDialog total={edits.pages.length} current={current} geoms={dlg.geoms} onApply={addItems} onRemove={() => removeArtifacts(["Background"])} onClose={() => setDlg(null)} />}
      {dlg?.kind === "labels" && (
        <PageLabelsDialog
          labels={edits.pageLabels ?? meta?.pageLabels ?? []}
          total={edits.pages.length}
          onApply={(l) => {
            setDlg(null);
            commit((e) => ({ ...e, pageLabels: l }));
          }}
          onClose={() => setDlg(null)}
        />
      )}
      {dlg?.kind === "blank" && (
        <BlankPagesDialog
          total={edits.pages.length}
          current={current}
          onApply={(at, n, size) => {
            setDlg(null);
            insertBlank(at, n, size);
          }}
          onClose={() => setDlg(null)}
        />
      )}
      {dlg?.kind === "split" && <SplitDialog total={edits.pages.length} onApply={(g) => void split(g)} onClose={() => setDlg(null)} />}
      {dlg?.kind === "images" && <ExportImagesDialog total={edits.pages.length} current={current} onApply={(o) => void exportImages(o)} onClose={() => setDlg(null)} />}
      {dlg?.kind === "extract" && <ExtractDialog total={edits.pages.length} current={current} onApply={(p, r) => void extract(p, r)} onClose={() => setDlg(null)} />}
      {dlg?.kind === "link" && (
        <LinkDialog
          total={edits.pages.length}
          onApply={(l) => {
            const pageKey = dlg.pageKey;
            const rect = dlg.rect;
            setDlg(null);
            acts.addAnnot(pageKey, { kind: "link", rect, uri: l.uri, destPage: l.destPage, color: l.visible ? [0, 0, 1] : undefined, width: l.visible ? 1 : 0 });
            toolDone();
          }}
          onClose={() => setDlg(null)}
        />
      )}
      {dlg?.kind === "field" && (
        <FieldDialog
          field={dlg.field}
          onApply={(f) => {
            const d = dlg;
            setDlg(null);
            if (d.uid) acts.updateField(d.uid, f);
            else {
              const id = uid("f");
              commit((e) => ({ ...e, newFields: [...e.newFields, { ...f, uid: id, pageKey: d.pageKey }] }));
              setSel({ kind: "field", id, pageKey: d.pageKey });
            }
            toolDone();
          }}
          onClose={() => setDlg(null)}
        />
      )}
      {dlg?.kind === "stamp" && (
        <StampDialog
          onPick={(s) => {
            setDlg(null);
            setOpts({ ...opts, stamp: s });
            setToolRaw("stamp");
            setNotice("도장을 놓을 곳을 누르세요 (끌면 크기를 정합니다).");
          }}
          onClose={() => setDlg(null)}
        />
      )}
      {dlg?.kind === "signature" && (
        <SignatureDialog
          fonts={fonts}
          onApply={(s) => {
            setDlg(null);
            setOpts({ ...opts, stamp: { image: s.image, w: s.w, h: s.h } });
            setToolRaw("stamp");
            setNotice("서명을 놓을 곳을 누르세요.");
          }}
          onClose={() => setDlg(null)}
        />
      )}
      {dlg?.kind === "sanitize" && <SanitizeDialog onApply={sanitize} onClose={() => setDlg(null)} />}
      {dlg?.kind === "ocr" && <OcrDialog total={edits.pages.length} current={current} languages={dlg.languages} onApply={(o) => void runOcr(o)} onClose={() => setDlg(null)} />}
    </div>
  );
}

function transformAnnotBy<T extends Omit<NewAnnot, "page">>(a: T, box: Rect, d: number): T {
  return transformAnnot(a, box, [box[0] + d, box[1] - d, box[2] + d, box[3] - d]);
}

function moveContentBy<T extends Omit<ContentItem, "page">>(c: T, d: number): T {
  const box: Rect = c.rect ?? [c.x ?? 0, c.y ?? 0, (c.x ?? 0) + 1, (c.y ?? 0) + 1];
  return moveContent(c, box, [box[0] + d, box[1] - d, box[2] + d, box[3] - d]);
}

/** 폴더 + 파일 이름 (Windows 는 \\, macOS 는 /) */
function joinPath(folder: string, name: string) {
  const sep = folder.includes("\\") ? "\\" : "/";
  return folder.endsWith(sep) ? folder + name : folder + sep + name;
}

function stop(e: KeyboardEvent, f: () => void) {
  e.preventDefault();
  e.stopPropagation();
  f();
}

function fmtDate(d?: string) {
  const m = /D:(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?/.exec(d ?? "");
  return m ? `${m[1]}-${m[2] ?? "01"}-${m[3] ?? "01"} ${m[4] ?? "00"}:${m[5] ?? "00"}` : d ?? "";
}

function pageSizeText([w, h]: number[]) {
  const mm = (v: number) => Math.round((v / 72) * 25.4);
  return `${mm(w)} × ${mm(h)} mm`;
}
