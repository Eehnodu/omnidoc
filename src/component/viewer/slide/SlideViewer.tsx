/** PowerPoint (PPTX) 보기 · 편집. 파일은 화면 쪽에서 풀어 고친 파트만 다시 묶는다 (Rust 는 파일 읽기 · 쓰기만). */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlignCenter,
  AlignHorizontalJustifyCenter,
  AlignJustify,
  AlignLeft,
  AlignRight,
  Bold,
  BringToFront,
  ClipboardPaste,
  Copy,
  Eraser,
  Eye,
  EyeOff,
  FileImage,
  Grid3x3,
  Group,
  Highlighter,
  Image as ImageIcon,
  IndentDecrease,
  IndentIncrease,
  Italic,
  LayoutTemplate,
  Link2,
  List,
  ListOrdered,
  MessageSquare,
  Minus,
  MonitorPlay,
  MousePointer2,
  NotebookPen,
  Palette,
  PenTool,
  Play,
  Plus,
  Presentation,
  Printer,
  Redo2,
  Rows3,
  Save,
  SaveAll,
  Scissors,
  Search,
  SendToBack,
  Shapes,
  Sigma,
  SpellCheck,
  Square,
  Strikethrough,
  Table2,
  Trash2,
  Type,
  Underline,
  Undo2,
  Ungroup,
  ZoomIn,
  ZoomOut,
  Info,
  CalendarDays,
  Hash,
  Sparkles,
  ArrowLeftRight,
  Clock,
  Copy as CopyIcon,
  Maximize,
  FileText,
  FileType2,
} from "lucide-react";
import { DocumentInfo } from "../../../types/document";
import { pickExportPath, pickFolder, pickImagePaths, pickSavePath, readFileBase64, readPdfBytes, saveBinaryFile, saveTextFile } from "../../../api/document";
import { formatNumber } from "../../../lib/format";
import { ViewerError, ViewerLoading } from "../ViewerShell";
import SheetRibbon, { RibbonItem, RibbonTab } from "../sheet/SheetRibbon";
import { Dialog } from "../sheet/DataDialogs";
import { SymbolDialog } from "../sheet/ViewDialogs";
import { SpellDialog, SpellHit, spellCheck } from "../sheet/spell";
import { Pkg, REL, Rel } from "./pkg";
import { clearThemeCache, Doc, Effect, readDoc, Shape, shapeText } from "./model";
import * as E from "./edit";
import { makeEntry, writeZip } from "./zip";
import { clone, find, kid, kids, path as xpath, XNode } from "./xml";
import { fillCss, SlideCanvas } from "./SlideView";
import TextEditor, { TextEditorHandle } from "./TextEditor";
import SlideShow from "./SlideShow";
import SlidePrint from "./SlidePrint";
import { convertTo, hasMacros, isMacroFormat, isShowFormat, SLIDE_FORMATS, slideFormatOf } from "./format";
import { SHAPE_GROUPS, presetPaths, presetTextRect } from "./geom";
import { addComment, deleteComment, readComments } from "./comments";
import { slideToPng } from "./snapshot";
import "../../../styles/sheet-ribbon.css";
import "../../../styles/slide.css";

interface Props {
  doc: DocumentInfo;
  onStatus: (details: string[]) => void;
  onModified?: (modified: boolean) => void;
  onReopen?: (path: string) => void;
}

async function blankPkg(): Promise<Pkg> {
  const files = E.blankPptx();
  const entries = await Promise.all(Object.entries(files).map(([n, t]) => makeEntry(n, new TextEncoder().encode(t))));
  return Pkg.open(writeZip(entries));
}

/** 파일을 읽어 슬라이드 묶음으로. PowerPoint 97-2003 (.ppt) 은 PPTX 로 바꿔 연다 — 저장은 .pptx 로 (옛 형식으로는 쓰지 않는다) */
export async function loadSlides(path: string, legacy: boolean): Promise<Pkg> {
  const bytes = await readPdfBytes(path);
  return Pkg.open(legacy ? await (await import("../../../lib/legacy/ppt")).pptToPptx(bytes) : bytes);
}

export default function SlideViewer({ doc, onStatus, onModified, onReopen }: Props) {
  const [state, setState] = useState<{ pkg: Pkg; key: number } | { error: string } | null>(null);
  const load = useCallback(async () => {
    try {
      const pkg = doc.path ? await loadSlides(doc.path, doc.format === "ppt") : await blankPkg();
      setState({ pkg, key: Date.now() });
    } catch (e) {
      setState({ error: `프레젠테이션을 열 수 없습니다: ${e instanceof Error ? e.message : String(e)}` });
    }
  }, [doc.path]);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => () => onModified?.(false), [onModified]);
  if (!state) return <ViewerLoading />;
  if ("error" in state) return <ViewerError message={state.error} />;
  return <SlideEditor key={state.key} info={doc} initial={state.pkg} onStatus={onStatus} onModified={onModified} onReopen={onReopen} />;
}

type Tool = { kind: "select" } | { kind: "shape"; prst: string } | { kind: "textbox" } | { kind: "pen"; highlighter: boolean } | { kind: "eraser" } | { kind: "comment" };
type View = "normal" | "sorter" | "outline" | "reading";
type Dlg = null | { kind: "table" } | { kind: "size" } | { kind: "bg" } | { kind: "hf" } | { kind: "symbol" } | { kind: "link" } | { kind: "props" } | { kind: "find"; replace: boolean } | { kind: "spell"; hits: SpellHit[]; languages: string[] };

const THEMES: { name: string; colors: Record<string, string> }[] = [
  { name: "Office", colors: { dk2: "0E2841", lt2: "E8E8E8", accent1: "156082", accent2: "E97132", accent3: "196B24", accent4: "0F9ED5", accent5: "A02B93", accent6: "4EA72E" } },
  { name: "Office 2013-2022", colors: { dk2: "44546A", lt2: "E7E6E6", accent1: "4472C4", accent2: "ED7D31", accent3: "A5A5A5", accent4: "FFC000", accent5: "5B9BD5", accent6: "70AD47" } },
  { name: "파랑", colors: { dk2: "17406D", lt2: "DBEFF9", accent1: "0F6FC6", accent2: "009DD9", accent3: "0BD0D9", accent4: "10CF9B", accent5: "7CCA62", accent6: "A5C249" } },
  { name: "초록", colors: { dk2: "455F51", lt2: "E3DED1", accent1: "549E39", accent2: "8AB833", accent3: "C0CF3A", accent4: "029676", accent5: "4AB5C4", accent6: "0989B1" } },
  { name: "빨강 · 주황", colors: { dk2: "505046", lt2: "EEECE1", accent1: "E84C22", accent2: "FFBD47", accent3: "B64926", accent4: "FF8427", accent5: "CC9900", accent6: "B22600" } },
  { name: "보라", colors: { dk2: "373545", lt2: "DCD8DC", accent1: "AD84C6", accent2: "8784C7", accent3: "5D739A", accent4: "6997AF", accent5: "84ACB6", accent6: "6F8183" } },
  { name: "회색조", colors: { dk2: "000000", lt2: "F8F8F8", accent1: "DDDDDD", accent2: "B2B2B2", accent3: "969696", accent4: "808080", accent5: "5F5F5F", accent6: "4D4D4D" } },
];
const FONT_PAIRS: [string, string][] = [
  ["맑은 고딕", "맑은 고딕"],
  ["Aptos Display", "Aptos"],
  ["Calibri Light", "Calibri"],
  ["나눔고딕", "나눔고딕"],
  ["바탕", "바탕"],
  ["Arial", "Arial"],
  ["Times New Roman", "Times New Roman"],
];
const FONTS = ["맑은 고딕", "굴림", "돋움", "바탕", "궁서", "나눔고딕", "나눔명조", "Pretendard", "Arial", "Calibri", "Aptos", "Times New Roman", "Segoe UI", "Verdana", "Georgia", "Courier New"];
const SIZES = [8, 9, 10, 10.5, 11, 12, 14, 16, 18, 20, 24, 28, 32, 36, 40, 44, 48, 54, 60, 66, 72, 80, 96];

function b64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function SlideEditor({ info, initial, onStatus, onModified, onReopen }: { info: DocumentInfo; initial: Pkg; onStatus: Props["onStatus"]; onModified?: Props["onModified"]; onReopen?: Props["onReopen"] }) {
  const pkg = initial;
  const [version, setVersion] = useState(0);
  const doc: Doc = useMemo(() => readDoc(pkg), [pkg, version]);
  const [cur, setCur] = useState(0);
  const slide = doc.slides[Math.min(cur, doc.slides.length - 1)];
  const [sel, setSel] = useState<string[]>([]);
  const [selSlides, setSelSlides] = useState<number[]>([]);
  const [editing, setEditing] = useState<{ id: string; cell?: [number, number]; insert?: string } | null>(null);
  const [tool, setTool] = useState<Tool>({ kind: "select" });
  const [view, setView] = useState<View>("normal");
  const [zoom, setZoom] = useState<number | "fit">("fit");
  const [notesOpen, setNotesOpen] = useState(true);
  const [pane, setPane] = useState<"anim" | "comments" | null>(null);
  const [grid, setGrid] = useState(false);
  const [guides, setGuides] = useState(false);
  const [gray, setGray] = useState(false);
  const [dlg, setDlg] = useState<Dlg>(null);
  // PPSX · PPSM (쇼 전용) 을 탐색기에서 두 번 눌러 열면 PowerPoint 처럼 처음부터 쇼 — Esc 로 끝내면 편집 화면.
  // 앱 안에서 연 것 (열기 · 최근 · 끌어 놓기 · 다른 이름으로 저장 뒤 다시 열기) 은 PowerPoint 처럼 편집 화면으로
  const [show, setShow] = useState<{ start: number; presenter: boolean } | null>(() => (info.launch === "shell" && info.path && isShowFormat(slideFormatOf(info.path)) ? { start: 0, presenter: false } : null));
  const [notice, setNotice] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [penColor, setPenColor] = useState("#E53935");
  const [penWidth, setPenWidth] = useState(3);
  const [fillColor, setFillColor] = useState("#4472C4");
  const [lineColor, setLineColor] = useState("#1F3864");
  const [fontColor, setFontColor] = useState("#C00000");
  const [hlColor, setHlColor] = useState("#FFFF00");
  const [author, setAuthor] = useState(() => localStorage.getItem("omnidoc.author") ?? "사용자");
  const [printing, setPrinting] = useState<null | { notes?: boolean; pdf?: string }>(null);
  const undo = useRef<Map<string, string | Uint8Array | null>[]>([]);
  const redo = useRef<Map<string, string | Uint8Array | null>[]>([]);
  const editor = useRef<TextEditorHandle>(null);
  const stage = useRef<HTMLDivElement>(null);
  const [stageSize, setStageSize] = useState({ w: 800, h: 500 });
  const clip = useRef<{ from: string; nodes: XNode[]; rels: Rel[]; boxes: E.Box[] } | { slides: string[] } | null>(null);

  useEffect(() => onModified?.(dirty), [dirty, onModified]);
  useEffect(() => {
    onStatus([`슬라이드 ${formatNumber(cur + 1)} / ${formatNumber(doc.slides.length)}`, slide?.layoutName ?? "", ...(dirty ? ["고침"] : [])].filter(Boolean));
  }, [cur, doc.slides.length, slide, dirty, onStatus]);

  /** 고치기 (되돌리기 묶음 하나) */
  const mutate = useCallback(
    (f: () => void, theme = false) => {
      undo.current.push(pkg.snapshot());
      if (undo.current.length > 80) undo.current.shift();
      redo.current = [];
      f();
      if (theme) clearThemeCache(pkg);
      setVersion((v) => v + 1);
      setDirty(true);
    },
    [pkg],
  );
  const doUndo = () => {
    // 글을 고치는 중이면 그 글만 버린다 (앞 작업까지 되돌리지 않는다)
    if (editing) return setEditing(null);
    const s = undo.current.pop();
    if (!s) return;
    redo.current.push(pkg.snapshot());
    pkg.restore(s);
    clearThemeCache(pkg);
    setEditing(null);
    setVersion((v) => v + 1);
    setDirty(true);
  };
  const doRedo = () => {
    const s = redo.current.pop();
    if (!s) return;
    setEditing(null);
    undo.current.push(pkg.snapshot());
    pkg.restore(s);
    clearThemeCache(pkg);
    setVersion((v) => v + 1);
    setDirty(true);
  };

  useEffect(() => {
    if (cur > doc.slides.length - 1) setCur(Math.max(0, doc.slides.length - 1));
  }, [cur, doc.slides.length]);
  useEffect(() => {
    // 다른 슬라이드의 같은 id 도형을 고치거나 지우지 않게
    setSel([]);
    setEditing(null);
    setEffIdx(null);
  }, [slide?.path]);

  // 화면 크기 → 맞춤 배율
  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setStageSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, [view]);
  const scale = zoom === "fit" ? Math.max(0.1, Math.min((stageSize.w - 48) / doc.width, (stageSize.h - 48) / doc.height)) : zoom;

  const shapeNode = (id: string) => E.findShape(E.spTree(pkg, slide.path), id)?.node;
  const selShapes = slide ? slide.shapes.filter((s) => sel.includes(s.id)) : [];
  const one = selShapes.length === 1 ? selShapes[0] : null;

  // ───── 글 고치기 마침
  const commitText = useCallback(() => {
    if (!editing || !editor.current) {
      setEditing(null);
      return;
    }
    if (!editor.current.changed()) {
      setEditing(null);
      return;
    }
    const paras = editor.current.commit();
    const node = shapeNode(editing.id);
    if (node) {
      mutate(() => {
        if (editing.cell) {
          const tc = E.cellNode(node.name === "mc:AlternateContent" ? find(node, "p:graphicFrame")! : node, editing.cell[0], editing.cell[1]);
          if (tc) {
            const tx = kid(tc, "a:txBody");
            if (tx) {
              tx.children = tx.children.filter((c) => !(typeof c === "object" && c.name === "a:p"));
              tx.children.push(...paras.map(E.paraXml));
            }
          }
        } else E.setText(node, paras);
        pkg.touch(slide.path);
      });
    }
    setEditing(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing, mutate, slide]);

  const goSlide = (i: number) => {
    if (editing) commitText();
    setCur(Math.max(0, Math.min(doc.slides.length - 1, i)));
    setSel([]);
  };

  // ───── 저장
  const writeTo = async (path: string) => {
    if (editing) commitText();
    setNotice("저장하는 중…");
    // 형식 맞추기는 저장이 성공해야 남긴다 — 실패하면 (파일이 잠김 등) 빠진 매크로를 되돌린다
    const before = pkg.snapshot();
    try {
      // 확장자 (pptx · pptm · ppsx …) 에 맞게 주 문서 형식을 맞추고, 매크로 없는 형식이면 VBA 를 뺀다
      convertTo(pkg, doc.presPath, slideFormatOf(path));
      const bytes = await pkg.save();
      await saveBinaryFile(path, b64(bytes));
      setNotice(null);
      setDirty(false);
      return bytes;
    } catch (e) {
      pkg.restore(before);
      setVersion((v) => v + 1);
      setNotice(null);
      window.alert(`저장하지 못했습니다: ${String(e)}`);
      return null;
    }
  };
  const save = async () => {
    // 새 문서 · 옛 형식 (.ppt) 은 저장할 곳 (.pptx) 을 고른다
    if (!info.path || info.format === "ppt") return saveAs();
    // 확장자는 매크로 없는 형식인데 VBA 가 든 파일 (이름만 바꾼 .pptm 등) — PowerPoint 처럼 묻는다
    if (hasMacros(pkg, doc.presPath) && !isMacroFormat(slideFormatOf(info.path)) && window.confirm("VBA 매크로는 매크로 없는 프레젠테이션에 저장할 수 없어요.\n매크로 사용 프레젠테이션(.pptm)으로 다른 이름으로 저장할까요?\n(취소하면 매크로를 빼고 지금 형식으로 저장합니다)")) return saveAs();
    await writeTo(info.path);
  };
  const saveAs = async () => {
    const current = (info.path || info.name).replace(/\.ppt$/i, ".pptx");
    const path = await pickSavePath(current, info.path ? slideFormatOf(current) : "pptx", [...SLIDE_FORMATS]);
    if (!path) return;
    // 매크로 없는 형식으로 저장하면 VBA 프로젝트가 빠진다 (PowerPoint 도 묻는다)
    if (hasMacros(pkg, doc.presPath) && !isMacroFormat(slideFormatOf(path)) && !window.confirm("VBA 매크로는 매크로 없는 프레젠테이션에 저장할 수 없어요.\n매크로를 빼고 저장할까요? (매크로를 남기려면 .pptm 으로 저장하세요)")) return;
    const bytes = await writeTo(path);
    if (!bytes) return;
    if (path !== info.path) onReopen?.(path);
  };

  // ───── 슬라이드
  const layouts = useMemo(() => {
    const out: { path: string; name: string }[] = [];
    const masters = pkg.rels(doc.presPath).filter((r) => r.type === REL.slideMaster);
    for (const m of masters) for (const r of pkg.rels(m.target).filter((x) => x.type === REL.slideLayout)) out.push({ path: r.target, name: find(pkg.xml(r.target)?.root, "p:cSld")?.attrs.name ?? r.target });
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pkg, version]);
  const newSlide = (layout?: string) => {
    const l = layout ?? (cur === 0 && doc.slides.length === 1 ? layouts.find((x) => /내용|Content|obj/i.test(x.name))?.path : slide?.layoutPath) ?? layouts[0]?.path;
    if (!l) return;
    if (editing) commitText();
    mutate(() => E.addSlide(pkg, doc.presPath, l, cur + 1));
    setCur(cur + 1);
  };
  const targets = () => (selSlides.length ? selSlides.filter((i) => i < doc.slides.length) : [Math.min(cur, doc.slides.length - 1)]);
  const dupSlides = () => {
    const list = targets().sort((a, b) => a - b);
    mutate(() => list.forEach((i, k) => E.duplicateSlide(pkg, doc.presPath, doc.slides[i].path, list[list.length - 1] + 1 + k)));
  };
  const deleteSlides = () => {
    const list = targets();
    if (list.length >= doc.slides.length) return window.alert("슬라이드를 모두 지울 수는 없습니다.");
    if (editing) commitText();
    mutate(() => list.map((i) => doc.slides[i].path).forEach((p) => E.deleteSlide(pkg, doc.presPath, p)));
    setSelSlides([]);
    setCur(Math.max(0, Math.min(cur, doc.slides.length - 1 - list.length)));
  };
  const moveSlides = (list: number[], to: number) => {
    if (editing) commitText();
    const curPath = slide.path;
    mutate(() => {
      const paths = list.map((i) => doc.slides[i].path);
      // 하나씩 원하는 자리로
      let target = to;
      for (const p of paths) {
        const ids = E.slideIds(pkg, doc.presPath);
        const from = ids.findIndex((n) => pkg.rel(doc.presPath, n.attrs["r:id"])?.target === p);
        const dest = from < target ? target - 1 : target;
        E.moveSlide(pkg, doc.presPath, from, dest);
        target = dest + 1;
      }
      const now = E.slideIds(pkg, doc.presPath).findIndex((n) => pkg.rel(doc.presPath, n.attrs["r:id"])?.target === curPath);
      if (now >= 0) setCur(now);
    });
    setSelSlides([]);
  };
  const hideSlides = () => {
    const list = targets();
    const hide = !doc.slides[list[0]].hidden;
    mutate(() => list.forEach((i) => E.setHidden(pkg, doc.slides[i].path, hide)));
  };

  // ───── 도형 넣기
  const center = (w: number, h: number): E.Box => ({ x: (doc.width - w) / 2, y: (doc.height - h) / 2, w, h });
  const insertPicture = async () => {
    const paths = await pickImagePaths();
    if (!paths.length) return;
    for (const p of paths) {
      const data = Uint8Array.from(atob(await readFileBase64(p)), (c) => c.charCodeAt(0));
      const ext = (p.split(".").pop() ?? "png").toLowerCase().replace("jpeg", "jpg");
      const url = URL.createObjectURL(new Blob([data as BlobPart]));
      const img = new Image();
      img.src = url;
      await img.decode().catch(() => {});
      const k = Math.min(1, (doc.width * 0.6) / (img.naturalWidth || 400), (doc.height * 0.6) / (img.naturalHeight || 300));
      const w = (img.naturalWidth || 400) * k;
      const h = (img.naturalHeight || 300) * k;
      URL.revokeObjectURL(url);
      let id = "";
      mutate(() => (id = E.addPicture(pkg, slide.path, data, ext, center(w, h), p.split(/[\\/]/).pop()?.replace(/\.\w+$/, "") ?? "그림")));
      setSel([id]);
    }
  };
  const insertTable = (rows: number, cols: number) => {
    let id = "";
    mutate(() => (id = E.addTable(pkg, slide.path, rows, cols, center(Math.min(doc.width * 0.8, cols * 140), rows * 40))));
    setSel([id]);
  };
  const insertField = (kind: "date" | "num") => {
    let id = "";
    mutate(() => {
      const tree = E.spTree(pkg, slide.path);
      id = E.addTextBox(pkg, slide.path, { x: doc.width - 220, y: doc.height - 60, w: 180, h: 36 }, "", 14);
      const node = E.findShape(tree, id)!.node;
      const p = find(node, "a:p")!;
      p.children = [
        kind === "num"
          ? { name: "a:fld", attrs: { id: "{B6F15528-21DE-4FAA-801E-634DDDAF4B2B}", type: "slidenum" }, children: [{ name: "a:rPr", attrs: { lang: "ko-KR" }, children: [] }, { name: "a:t", attrs: {}, children: ["‹#›"] }] }
          : { name: "a:fld", attrs: { id: "{8A8EA6BE-8C5A-4B4F-9E2C-1D1A0B9E3C11}", type: "datetime1" }, children: [{ name: "a:rPr", attrs: { lang: "ko-KR" }, children: [] }, { name: "a:t", attrs: {}, children: [new Date().toLocaleDateString("ko-KR")] }] },
        { name: "a:endParaRPr", attrs: { lang: "ko-KR" }, children: [] },
      ];
    });
    setSel([id]);
  };

  // ───── 고른 도형에
  const forSel = (f: (node: XNode, s: Shape) => void) => {
    if (!selShapes.length) return;
    mutate(() => {
      for (const s of selShapes) {
        const n = shapeNode(s.id);
        if (n) f(n, s);
      }
      pkg.touch(slide.path);
    });
  };
  /** 서식은 도형에만 (표 · 차트 · 그룹 · 대체 내용에 p:spPr 를 만들면 파일이 깨진다) */
  const forFmt = (f: (node: XNode, s: Shape) => void, kinds: Shape["kind"][] = ["sp", "cxn", "pic"]) => {
    const list = selShapes.filter((s) => kinds.includes(s.kind) && /^p:(sp|cxnSp|pic)$/.test(shapeNode(s.id)?.name ?? ""));
    if (!list.length) return setNotice("이 서식은 도형 · 그림에만 줄 수 있습니다.");
    mutate(() => {
      for (const s of list) {
        const n = shapeNode(s.id);
        if (n) f(n, s);
      }
      pkg.touch(slide.path);
    });
  };
  /** 글 서식: 고치는 중이면 고른 글자에, 아니면 고른 도형 전체 글에 */
  const textCmd = (cmd: string, value?: string) => {
    if (editing && editor.current) {
      editor.current.exec(cmd, value);
      return;
    }
    forSel((n, s) => {
      const paras = E.readEditParas(n);
      // 물려받은 서식까지 본 지금 상태 (마스터의 44pt 제목 · 굵은 글 등) — 모델의 런과 XML 의 런은 같은 순서다
      const res = s.text?.paras ?? [];
      const all = res.flatMap((p) => p.runs.filter((r) => !r.br && r.text));
      const every = (k: "bold" | "italic" | "underline" | "strike") => all.length > 0 && all.every((r) => r[k]);
      const flip = { b: !every("bold"), i: !every("italic"), u: !every("underline"), s: !every("strike") };
      paras.forEach((p, pi) =>
        p.runs.forEach((r, ri) => {
          const now = res[pi]?.runs[ri];
          if (cmd === "bold") r.b = flip.b;
          if (cmd === "italic") r.i = flip.i;
          if (cmd === "underline") r.u = flip.u;
          if (cmd === "strikeThrough") r.strike = flip.s;
          if (cmd === "foreColor" && value) r.color = value;
          if (cmd === "hiliteColor") r.highlight = value ?? null;
          if (cmd === "fontName" && value) r.font = value;
          if (cmd === "fontSize" && value) r.sz = Number(value);
          if (cmd === "grow" || cmd === "shrink") {
            const curSz = now?.size ?? Number(r.base?.attrs.sz ?? 1800) / 100;
            r.sz = cmd === "grow" ? SIZES.find((v) => v > curSz) ?? curSz + 8 : [...SIZES].reverse().find((v) => v < curSz) ?? Math.max(1, curSz - 1);
          }
          if (cmd === "removeFormat") {
            r.base = undefined;
          }
        }),
      );
      if (paras.length) E.setText(n, paras);
    });
  };
  const paraCmd = (attr: "align" | "level" | "bullet" | "spacing", value: string | number) => {
    if (editing && editor.current) {
      editor.current.para(attr, value);
      return;
    }
    const map: Record<string, string> = { left: "l", center: "ctr", right: "r", justify: "just" };
    forSel((n) => {
      const paras = E.readEditParas(n);
      for (const p of paras) {
        if (attr === "align") p.align = map[String(value)];
        if (attr === "level") p.level = Math.max(0, Math.min(8, (p.level ?? 0) + Number(value)));
        if (attr === "bullet") p.bullet = String(value);
        if (attr === "spacing") p.lineSpacing = Number(value);
      }
      if (paras.length) E.setText(n, paras);
    });
  };
  const anchor = (v: "t" | "ctr" | "b") => forSel((n) => E.setBodyPr(n, { anchor: v }));

  const align = (how: "l" | "c" | "r" | "t" | "m" | "b" | "dh" | "dv") => {
    if (!selShapes.length) return;
    const many = selShapes.length > 1;
    const L = many ? Math.min(...selShapes.map((s) => s.x)) : 0;
    const T = many ? Math.min(...selShapes.map((s) => s.y)) : 0;
    const R = many ? Math.max(...selShapes.map((s) => s.x + s.w)) : doc.width;
    const B = many ? Math.max(...selShapes.map((s) => s.y + s.h)) : doc.height;
    const sorted = [...selShapes].sort((a, b) => (how === "dv" ? a.y - b.y : a.x - b.x));
    const gapH = (R - L - sorted.reduce((a, s) => a + s.w, 0)) / Math.max(1, sorted.length - 1);
    const gapV = (B - T - sorted.reduce((a, s) => a + s.h, 0)) / Math.max(1, sorted.length - 1);
    let accX = L;
    let accY = T;
    mutate(() => {
      for (const s of sorted) {
        const n = shapeNode(s.id);
        if (!n) continue;
        let { x, y } = s;
        if (how === "l") x = L;
        if (how === "c") x = (L + R) / 2 - s.w / 2;
        if (how === "r") x = R - s.w;
        if (how === "t") y = T;
        if (how === "m") y = (T + B) / 2 - s.h / 2;
        if (how === "b") y = B - s.h;
        if (how === "dh") {
          x = accX;
          accX += s.w + gapH;
        }
        if (how === "dv") {
          y = accY;
          accY += s.h + gapV;
        }
        E.setBox(n, { x, y, w: s.w, h: s.h });
      }
      pkg.touch(slide.path);
    });
  };

  // ───── 복사 · 붙여넣기
  const copy = (cut = false) => {
    if (selShapes.length) {
      const picked = selShapes.filter((s) => shapeNode(s.id));
      clip.current = { from: slide.path, nodes: picked.map((s) => clone(shapeNode(s.id)!)), rels: pkg.rels(slide.path), boxes: picked.map((s) => ({ x: s.x, y: s.y, w: s.w, h: s.h, rot: s.rot })) };
      if (cut) deleteSel();
    } else clip.current = { slides: targets().map((i) => doc.slides[i].path) };
  };
  const paste = () => {
    const c = clip.current;
    if (!c) return;
    if ("nodes" in c) {
      let ids: string[] = [];
      mutate(() => (ids = E.pasteNodes(pkg, pkg.has(c.from) ? c.from : "", slide.path, c.nodes, c.from === slide.path ? 12 : 0, c.from === slide.path ? 12 : 0, c.rels, c.boxes)));
      setSel(ids);
    } else mutate(() => c.slides.filter((p) => pkg.has(p)).forEach((p, k) => E.duplicateSlide(pkg, doc.presPath, p, cur + 1 + k)));
  };
  const deleteSel = () => {
    if (!selShapes.length) return;
    mutate(() => E.deleteShapes(pkg, slide.path, selShapes.map((s) => s.id)));
    setSel([]);
  };

  // ───── 단축키
  const keyRef = useRef<(e: KeyboardEvent) => void>(() => {});
  keyRef.current = (e: KeyboardEvent) => {
    if (show) return;
    const t = e.target as HTMLElement;
    if (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName)) return;
    const k = e.key.toLowerCase();
    const stop = (f: () => void) => {
      e.preventDefault();
      f();
    };
    if (e.ctrlKey || e.metaKey) {
      if (k === "s") return stop(() => void (e.shiftKey ? saveAs() : save()));
      if (k === "z") return stop(doUndo);
      if (k === "y") return stop(doRedo);
      if (k === "c") return stop(() => copy());
      if (k === "x") return stop(() => copy(true));
      if (k === "v") return stop(paste);
      if (k === "d") return stop(() => (selShapes.length ? mutate(() => setSel(selShapes.map((s) => E.duplicateShape(pkg, slide.path, s.id)).filter(Boolean) as string[])) : dupSlides()));
      if (k === "a") return stop(() => setSel(slide.shapes.map((s) => s.id)));
      if (k === "m") return stop(() => newSlide());
      if (k === "p") return stop(() => setPrinting((p) => p ?? {}));
      if (k === "f") return stop(() => setDlg({ kind: "find", replace: false }));
      if (k === "h") return stop(() => setDlg({ kind: "find", replace: true }));
      if (k === "g") return stop(() => (e.shiftKey ? one && mutate(() => E.ungroup(pkg, slide.path, one.id)) : groupSel()));
      if (k === "b") return stop(() => textCmd("bold"));
      if (k === "i") return stop(() => textCmd("italic"));
      if (k === "u") return stop(() => textCmd("underline"));
      return;
    }
    if (k === "f5") return stop(() => setShow({ start: e.shiftKey ? cur : 0, presenter: e.altKey }));
    if (k === "delete" || k === "backspace") return stop(() => (selShapes.length ? deleteSel() : view !== "normal" || document.activeElement?.closest(".sl-thumbs") ? deleteSlides() : undefined));
    if (k === "escape") return stop(() => (setSel([]), setTool({ kind: "select" })));
    if (k === "f2" && one) return stop(() => setEditing({ id: one.id }));
    // 도형을 고른 채 글자를 치면 그 도형 글 끝에 이어 쓴다
    if (one && canEdit(one) && e.key.length === 1 && !e.altKey) return stop(() => setEditing({ id: one.id, insert: e.key }));
    if (["arrowleft", "arrowright", "arrowup", "arrowdown"].includes(k)) {
      if (!selShapes.length) {
        if (k === "arrowdown" || k === "arrowright") return stop(() => goSlide(cur + 1));
        return stop(() => goSlide(cur - 1));
      }
      const d = e.shiftKey ? 10 : 1;
      const [dx, dy] = k === "arrowleft" ? [-d, 0] : k === "arrowright" ? [d, 0] : k === "arrowup" ? [0, -d] : [0, d];
      return stop(() => forSel((n, s) => E.setBox(n, { x: s.x + dx, y: s.y + dy, w: s.w, h: s.h })));
    }
    if (k === "pagedown") return stop(() => goSlide(cur + 1));
    if (k === "pageup") return stop(() => goSlide(cur - 1));
  };
  useEffect(() => {
    const on = (e: KeyboardEvent) => keyRef.current(e);
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, []);

  const groupSel = () => {
    if (selShapes.length < 2) return;
    if (selShapes.some((s) => s.ph)) return setNotice("자리 표시자는 그룹으로 묶을 수 없습니다.");
    let id: string | null = null;
    mutate(() => (id = E.group(pkg, slide.path, selShapes.map((s) => s.id), selShapes)));
    if (id) setSel([id]);
  };

  // ───── 캔버스 조작
  const [drag, setDrag] = useState<null | { mode: "move" | "resize" | "rotate" | "new" | "pen" | "marquee"; handle?: string; sx: number; sy: number; x: number; y: number; boxes: Map<string, E.Box>; pts?: [number, number][] }>(null);
  const toSlide = (e: { clientX: number; clientY: number }) => {
    const r = document.querySelector(".sl-stage .sl-slide")!.getBoundingClientRect();
    return [(e.clientX - r.left) / scale, (e.clientY - r.top) / scale] as [number, number];
  };
  /** 누른 자리의 맨 위 도형 (끌기 중 포인터를 잡아도 되게 좌표로 찾는다) */
  const hitShape = (e: { clientX: number; clientY: number }): Shape | undefined => {
    for (const el of document.elementsFromPoint(e.clientX, e.clientY)) {
      const host = (el as HTMLElement).closest?.(".sl-stage .sl-slide > .sl-shape[data-id]") as HTMLElement | null;
      const s = host?.dataset.id ? slide.shapes.find((x) => x.id === host.dataset.id) : undefined;
      if (s) return s;
    }
    return undefined;
  };
  const onDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest(".sl-edit-box")) return;
    if (editing) {
      commitText();
      return;
    }
    const [x, y] = toSlide(e);
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    if (tool.kind === "pen") {
      setDrag({ mode: "pen", sx: x, sy: y, x, y, boxes: new Map(), pts: [[x, y]] });
      return;
    }
    if (tool.kind === "eraser") {
      const s = hitShape(e);
      if (s && /^잉크 /.test(s.name)) mutate(() => E.deleteShapes(pkg, slide.path, [s.id]));
      return;
    }
    if (tool.kind === "comment") {
      const text = window.prompt("메모 내용");
      if (text) mutate(() => addComment(pkg, slide.path, author, text, x * 0.75, y * 0.75));
      setTool({ kind: "select" });
      setPane("comments");
      return;
    }
    if (tool.kind === "shape" || tool.kind === "textbox") {
      setDrag({ mode: "new", sx: x, sy: y, x, y, boxes: new Map() });
      return;
    }
    const s = hitShape(e);
    if (!s) {
      setSel([]);
      setDrag({ mode: "marquee", sx: x, sy: y, x, y, boxes: new Map() });
      return;
    }
    const next = e.shiftKey || e.ctrlKey ? (sel.includes(s.id) ? sel.filter((i) => i !== s.id) : [...sel, s.id]) : sel.includes(s.id) ? sel : [s.id];
    setSel(next);
    const boxes = new Map(slide.shapes.filter((x2) => next.includes(x2.id)).map((x2) => [x2.id, { x: x2.x, y: x2.y, w: x2.w, h: x2.h, rot: x2.rot }]));
    setDrag({ mode: "move", sx: x, sy: y, x, y, boxes });
  };
  const startHandle = (handle: string) => (e: React.PointerEvent) => {
    e.stopPropagation();
    const [x, y] = toSlide(e);
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    const boxes = new Map(selShapes.map((s) => [s.id, { x: s.x, y: s.y, w: s.w, h: s.h, rot: s.rot }]));
    setDrag({ mode: handle === "rot" ? "rotate" : "resize", handle, sx: x, sy: y, x, y, boxes });
  };
  const onMove = (e: React.PointerEvent) => {
    if (!drag) return;
    let [x, y] = toSlide(e);
    if (drag.mode === "pen") {
      setDrag({ ...drag, x, y, pts: [...(drag.pts ?? []), [x, y]] });
      return;
    }
    // 가운데 선에 붙기
    if (drag.mode === "move" && !e.altKey) {
      const b = [...drag.boxes.values()][0];
      if (b) {
        const cx = b.x + b.w / 2 + (x - drag.sx);
        const cy = b.y + b.h / 2 + (y - drag.sy);
        if (Math.abs(cx - doc.width / 2) < 5 / scale) x += doc.width / 2 - cx;
        if (Math.abs(cy - doc.height / 2) < 5 / scale) y += doc.height / 2 - cy;
      }
    }
    setDrag({ ...drag, x, y });
  };
  const liveBoxes = (): Map<string, E.Box> => {
    const out = new Map<string, E.Box>();
    if (!drag || (drag.mode !== "move" && drag.mode !== "resize" && drag.mode !== "rotate")) return out;
    const dx = drag.x - drag.sx;
    const dy = drag.y - drag.sy;
    for (const [id, b] of drag.boxes) {
      if (drag.mode === "move") out.set(id, { ...b, x: b.x + dx, y: b.y + dy });
      else if (drag.mode === "rotate") {
        const cx = b.x + b.w / 2;
        const cy = b.y + b.h / 2;
        let ang = (Math.atan2(drag.y - cy, drag.x - cx) * 180) / Math.PI + 90;
        ang = ((ang % 360) + 360) % 360;
        out.set(id, { ...b, rot: Math.round(ang / (e15 ? 15 : 1)) * (e15 ? 15 : 1) });
      } else {
        const h = drag.handle ?? "";
        let { x, y, w, h: hh } = b;
        if (h.includes("e")) w = Math.max(2, b.w + dx);
        if (h.includes("s")) hh = Math.max(2, b.h + dy);
        if (h.includes("w")) {
          w = Math.max(2, b.w - dx);
          x = b.x + b.w - w;
        }
        if (h.includes("n")) {
          hh = Math.max(2, b.h - dy);
          y = b.y + b.h - hh;
        }
        if (shiftDown.current && b.w && b.h && h.length === 2) {
          const k = Math.max(w / b.w, hh / b.h);
          w = b.w * k;
          hh = b.h * k;
          if (h.includes("w")) x = b.x + b.w - w;
          if (h.includes("n")) y = b.y + b.h - hh;
        }
        out.set(id, { ...b, x, y, w, h: hh });
      }
    }
    return out;
  };
  const shiftDown = useRef(false);
  const [e15, setE15] = useState(false);
  useEffect(() => {
    const d = (e: KeyboardEvent) => {
      shiftDown.current = e.shiftKey;
      setE15(e.shiftKey);
    };
    window.addEventListener("keydown", d);
    window.addEventListener("keyup", d);
    return () => {
      window.removeEventListener("keydown", d);
      window.removeEventListener("keyup", d);
    };
  }, []);
  const onUp = () => {
    if (!drag) return;
    const d = drag;
    setDrag(null);
    const rx = Math.min(d.sx, d.x);
    const ry = Math.min(d.sy, d.y);
    const rw = Math.abs(d.x - d.sx);
    const rh = Math.abs(d.y - d.sy);
    if (d.mode === "pen") {
      if ((d.pts?.length ?? 0) > 1 && tool.kind === "pen") mutate(() => E.addFreeform(pkg, slide.path, d.pts!, tool.highlighter ? hlColor : penColor, tool.highlighter ? 12 : penWidth, tool.highlighter ? 0.5 : 1));
      return;
    }
    if (d.mode === "new") {
      let id = "";
      if (tool.kind === "textbox") {
        mutate(() => (id = E.addTextBox(pkg, slide.path, { x: rx, y: ry, w: Math.max(rw, 200), h: Math.max(rh, 30) }, "", 18)));
        setSel([id]);
        setEditing({ id });
      } else if (tool.kind === "shape") {
        const line = /Connector|^line$/.test(tool.prst);
        const box = rw < 3 && rh < 3 ? { x: rx - 60, y: ry - 40, w: 120, h: line ? 0 : 80 } : { x: rx, y: ry, w: rw, h: rh };
        mutate(() => {
          id = E.addShape(pkg, slide.path, tool.prst, box);
          if (line) {
            const n = shapeNode(id);
            if (n) E.setBox(n, { ...box, flipH: d.x < d.sx, flipV: d.y < d.sy });
          }
        });
        setSel([id]);
      }
      setTool({ kind: "select" });
      return;
    }
    if (d.mode === "marquee") {
      if (rw > 3 || rh > 3) setSel(slide.shapes.filter((s) => s.x >= rx && s.y >= ry && s.x + s.w <= rx + rw && s.y + s.h <= ry + rh).map((s) => s.id));
      return;
    }
    const boxes = liveBoxes();
    const moved = [...boxes].some(([id, b]) => {
      const o = d.boxes.get(id)!;
      return Math.abs(b.x - o.x) > 0.5 || Math.abs(b.y - o.y) > 0.5 || Math.abs(b.w - o.w) > 0.5 || Math.abs(b.h - o.h) > 0.5 || (b.rot ?? 0) !== (o.rot ?? 0);
    });
    if (!moved) return;
    mutate(() => {
      for (const [id, b] of boxes) {
        const n = shapeNode(id);
        if (n) E.setBox(n, b);
      }
      pkg.touch(slide.path);
    });
  };

  const canEdit = (s: Shape) => s.kind === "sp" && shapeNode(s.id)?.name === "p:sp";
  const onDouble = (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest(".sl-edit-box")) return;
    const s = hitShape(e);
    if (!s || s.inherited) return;
    if (s.kind === "table" && s.table) {
      const [x, y] = toSlide(e);
      let acc = s.x;
      const c = s.table.cols.findIndex((w) => (acc += w) > x);
      let accY = s.y;
      const r = s.table.rows.findIndex((row) => (accY += row.height) > y);
      setSel([s.id]);
      setEditing({ id: s.id, cell: [Math.max(0, r), Math.max(0, c)] });
      return;
    }
    if (canEdit(s)) {
      setSel([s.id]);
      setEditing({ id: s.id });
    }
  };

  // ───── 내보내기 · 인쇄
  const exportImages = async () => {
    const folder = await pickFolder();
    if (!folder) return;
    const sep = folder.includes("\\") ? "\\" : "/";
    const base = (info.name || "프레젠테이션").replace(/\.(pptx|pptm|ppsx|ppsm|potx|potm|ppt)$/i, "");
    for (let i = 0; i < doc.slides.length; i++) {
      setNotice(`그림으로 내보내는 중… (${i + 1}/${doc.slides.length})`);
      const el = document.querySelector<HTMLElement>(`.sl-export [data-export="${i}"] .sl-slide`);
      if (!el) continue;
      try {
        const url = await slideToPng(el, doc.width, doc.height, 2);
        await saveBinaryFile(`${folder}${folder.endsWith(sep) ? "" : sep}${base}_${i + 1}.png`, url);
      } catch (e) {
        setNotice(null);
        window.alert(`그림으로 내보내지 못했습니다: ${String(e)}`);
        return;
      }
    }
    setNotice(`${doc.slides.length}개 그림을 저장했습니다.`);
  };
  const exportOutline = async () => {
    const path = await pickExportPath(info.path || info.name, "txt", "개요 (텍스트)");
    if (!path) return;
    const text = doc.slides.map((s, i) => [`${i + 1}. ${s.title}`, ...s.shapes.filter((x) => !(x.ph && ["title", "ctrTitle"].includes(x.ph.type))).map(shapeText).filter(Boolean), s.notes ? `[메모] ${s.notes}` : ""].filter(Boolean).join("\n")).join("\n\n");
    await saveTextFile(path, text, true);
    setNotice("개요를 저장했습니다.");
  };
  const exportPdf = async () => {
    const path = await pickExportPath(info.path || info.name, "pdf", "PDF 문서");
    if (!path) return;
    if (editing) commitText();
    setNotice("PDF로 저장하는 중…");
    setPrinting({ pdf: path });
  };

  // ───── 전환 · 애니메이션
  const tr = slide?.transition;
  const setTr = (patch: Partial<{ kind: string; dur: number; advClick: boolean; advTime: number | undefined; dir: string | undefined }>, all = false) => {
    const base = { kind: tr?.kind ?? "none", dur: tr?.dur ?? 500, advClick: tr?.advClick ?? true, advTime: tr?.advTime, dir: tr?.dir, ...patch };
    const list = all ? doc.slides : selSlides.length ? selSlides.map((i) => doc.slides[i]) : [slide];
    mutate(() => list.forEach((s) => E.setTransition(pkg, s.path, base.kind, base.dur, base.advClick, base.advTime, base.dir)));
  };
  const [effIdx, setEffIdx] = useState<number | null>(null);
  const unsupported = slide?.effects.some((e) => e.interactive || e.cls === "path" || !E.EFFECTS.some((x) => x.cls === e.cls && x.preset === e.preset));
  const setEffects = (list: Effect[]) => {
    if (unsupported && !window.confirm("이 슬라이드에는 omnidoc 이 고칠 수 없는 애니메이션 (이동 경로 · 트리거 등) 이 있습니다. 고치면 그것은 클릭 순서의 기본 효과로 바뀝니다. 계속할까요?")) return;
    mutate(() => E.setEffects(pkg, slide.path, list));
  };
  const addEffect = (cls: Effect["cls"], preset: number) => {
    if (!selShapes.length) return window.alert("먼저 애니메이션을 줄 도형을 고르세요.");
    setEffects([...slide.effects, ...selShapes.map((s) => ({ spid: s.id, cls, preset, trigger: "click" as const, dur: 500, delay: 0 }))]);
    setPane("anim");
  };

  // ───── 리본
  const big = (label: string, icon: React.ReactNode, run: () => void, extra: Partial<RibbonItem> = {}): RibbonItem => ({ label, icon, run, big: true, ...extra });
  const shapeMenu = (onPick: (prst: string) => void): (RibbonItem | "-")[] =>
    SHAPE_GROUPS.flatMap((g) => [{ label: g.name, disabled: true } as RibbonItem, ...g.items.map(([prst, name]) => ({ label: name, icon: <ShapeIcon prst={prst} />, run: () => onPick(prst) })), "-" as const]);
  const colorInput = (value: string, set: (v: string) => void, run: (v: string) => void, title: string) => (
    <span className="sl-color" title={title}>
      <button onClick={() => run(value)} style={{ borderBottom: `4px solid ${value}` }}>
        {title.slice(0, 1)}
      </button>
      <input type="color" value={value} onChange={(e) => (set(e.target.value), run(e.target.value))} />
    </span>
  );
  const fontNode = (
    <span className="sl-font">
      <select title="글꼴" value="" onChange={(e) => e.target.value && textCmd("fontName", e.target.value)}>
        <option value="">글꼴</option>
        {FONTS.map((f) => (
          <option key={f} value={f} style={{ fontFamily: f }}>
            {f}
          </option>
        ))}
      </select>
      <select title="글꼴 크기" value="" onChange={(e) => e.target.value && textCmd("fontSize", e.target.value)}>
        <option value="">크기</option>
        {SIZES.map((s) => (
          <option key={s} value={s}>
            {s}
          </option>
        ))}
      </select>
    </span>
  );

  const tabs: RibbonTab[] = [
    {
      name: "홈",
      groups: [
        { name: "파일", items: [big("저장", <Save size={20} />, () => void save(), { dot: dirty, title: "저장 (Ctrl+S)" }), big("다른 이름으로", <SaveAll size={20} />, () => void saveAs()), big("인쇄", <Printer size={20} />, () => setPrinting({}), { title: "인쇄 (Ctrl+P)", menu: [{ label: "슬라이드 인쇄", run: () => setPrinting({}) }, { label: "슬라이드 노트 인쇄", run: () => setPrinting({ notes: true }) }] }), big("PDF로 저장", <FileType2 size={20} />, () => void exportPdf(), { title: "슬라이드를 PDF 파일로 저장" })] },
        { name: "클립보드", items: [{ label: "붙여넣기", icon: <ClipboardPaste size={16} />, run: paste }, { label: "잘라내기", icon: <Scissors size={16} />, run: () => copy(true) }, { label: "복사", icon: <Copy size={16} />, run: () => copy() }] },
        {
          name: "슬라이드",
          items: [
            big("새 슬라이드", <Plus size={20} />, () => newSlide(), { menu: layouts.map((l) => ({ label: l.name, icon: <LayoutTemplate size={14} />, run: () => newSlide(l.path) })), title: "새 슬라이드 (Ctrl+M)" }),
            { label: "레이아웃", icon: <LayoutTemplate size={16} />, menu: layouts.map((l) => ({ label: l.name, on: slide?.layoutPath === l.path, run: () => mutate(() => targets().forEach((i) => E.setLayout(pkg, doc.slides[i].path, l.path))) })) },
            { label: "복제", icon: <CopyIcon size={16} />, run: dupSlides, title: "슬라이드 복제" },
            { label: "지우기", icon: <Trash2 size={16} />, run: deleteSlides, title: "슬라이드 지우기" },
          ],
        },
        {
          name: "글꼴",
          items: [
            { node: fontNode },
            { label: "크게", icon: <span className="sl-ico">가+</span>, run: () => textCmd("grow") },
            { label: "작게", icon: <span className="sl-ico">가-</span>, run: () => textCmd("shrink") },
            { label: "굵게", icon: <Bold size={16} />, run: () => textCmd("bold") },
            { label: "기울임", icon: <Italic size={16} />, run: () => textCmd("italic") },
            { label: "밑줄", icon: <Underline size={16} />, run: () => textCmd("underline") },
            { label: "취소선", icon: <Strikethrough size={16} />, run: () => textCmd("strikeThrough") },
            { node: colorInput(fontColor, setFontColor, (v) => textCmd("foreColor", v), "글자 색") },
            { node: colorInput(hlColor, setHlColor, (v) => textCmd("hiliteColor", v), "형광펜 색") },
            { label: "서식 지우기", icon: <Eraser size={16} />, run: () => textCmd("removeFormat") },
          ],
        },
        {
          name: "단락",
          items: [
            { label: "글머리 기호", icon: <List size={16} />, run: () => paraCmd("bullet", "char"), menu: [{ label: "• 글머리 기호", run: () => paraCmd("bullet", "char") }, { label: "■", run: () => paraCmd("bullet", "■") }, { label: "▶", run: () => paraCmd("bullet", "▶") }, { label: "✓", run: () => paraCmd("bullet", "✓") }, { label: "없음", run: () => paraCmd("bullet", "none") }] },
            { label: "번호 매기기", icon: <ListOrdered size={16} />, run: () => paraCmd("bullet", "num") },
            { label: "내어쓰기", icon: <IndentDecrease size={16} />, run: () => paraCmd("level", -1) },
            { label: "들여쓰기", icon: <IndentIncrease size={16} />, run: () => paraCmd("level", 1) },
            { label: "왼쪽", icon: <AlignLeft size={16} />, run: () => paraCmd("align", "left") },
            { label: "가운데", icon: <AlignCenter size={16} />, run: () => paraCmd("align", "center") },
            { label: "오른쪽", icon: <AlignRight size={16} />, run: () => paraCmd("align", "right") },
            { label: "양쪽", icon: <AlignJustify size={16} />, run: () => paraCmd("align", "justify") },
            { label: "줄 간격", icon: <Rows3 size={16} />, menu: [1, 1.15, 1.5, 2, 2.5, 3].map((v) => ({ label: String(v), run: () => paraCmd("spacing", v) })) },
            { label: "텍스트 맞춤", icon: <AlignHorizontalJustifyCenter size={16} />, menu: [{ label: "위쪽", run: () => anchor("t") }, { label: "중간", run: () => anchor("ctr") }, { label: "아래쪽", run: () => anchor("b") }] },
          ],
        },
        {
          name: "그리기",
          items: [
            { label: "도형", icon: <Shapes size={16} />, menu: shapeMenu((prst) => setTool({ kind: "shape", prst })), title: "도형 그리기 (끌어서)" },
            {
              label: "정렬",
              icon: <BringToFront size={16} />,
              menu: [
                { label: "맨 앞으로 가져오기", icon: <BringToFront size={14} />, run: () => one && mutate(() => E.reorder(pkg, slide.path, one.id, "front")) },
                { label: "맨 뒤로 보내기", icon: <SendToBack size={14} />, run: () => one && mutate(() => E.reorder(pkg, slide.path, one.id, "back")) },
                { label: "앞으로 가져오기", run: () => one && mutate(() => E.reorder(pkg, slide.path, one.id, "forward")) },
                { label: "뒤로 보내기", run: () => one && mutate(() => E.reorder(pkg, slide.path, one.id, "backward")) },
                "-",
                { label: "왼쪽 맞춤", run: () => align("l") },
                { label: "가운데 맞춤", run: () => align("c") },
                { label: "오른쪽 맞춤", run: () => align("r") },
                { label: "위쪽 맞춤", run: () => align("t") },
                { label: "중간 맞춤", run: () => align("m") },
                { label: "아래쪽 맞춤", run: () => align("b") },
                { label: "가로 간격 같게", run: () => align("dh") },
                { label: "세로 간격 같게", run: () => align("dv") },
                "-",
                { label: "그룹", icon: <Group size={14} />, run: groupSel },
                { label: "그룹 해제", icon: <Ungroup size={14} />, run: () => one && mutate(() => E.ungroup(pkg, slide.path, one.id)) },
                "-",
                { label: "좌우 대칭", run: () => forSel((n, s) => E.setBox(n, { x: s.x, y: s.y, w: s.w, h: s.h, flipH: !s.flipH })) },
                { label: "상하 대칭", run: () => forSel((n, s) => E.setBox(n, { x: s.x, y: s.y, w: s.w, h: s.h, flipV: !s.flipV })) },
                { label: "오른쪽으로 90° 회전", run: () => forSel((n, s) => E.setBox(n, { x: s.x, y: s.y, w: s.w, h: s.h, rot: s.rot + 90 })) },
              ],
            },
            { node: colorInput(fillColor, setFillColor, (v) => forFmt((n) => E.setFill(n, { type: "solid", color: v }), ["sp"]), "채우기") },
            { node: colorInput(lineColor, setLineColor, (v) => forFmt((n) => E.setLine(n, { color: v })), "윤곽선") },
            {
              label: "윤곽선",
              icon: <Minus size={16} />,
              menu: [
                { label: "윤곽선 없음", run: () => forFmt((n) => E.setLine(n, { color: null })) },
                { label: "채우기 없음", run: () => forFmt((n) => E.setFill(n, { type: "none" }), ["sp"]) },
                "-",
                ...[0.75, 1, 1.5, 2.25, 3, 4.5, 6].map((w) => ({ label: `${w}pt`, run: () => forFmt((n) => E.setLine(n, { width: w * (96 / 72) })) })),
                "-",
                ...(
                  [
                    ["solid", "실선"],
                    ["dash", "파선"],
                    ["dot", "점선"],
                    ["dashDot", "파선-점선"],
                    ["lgDash", "긴 파선"],
                  ] as const
                ).map(([v, l]) => ({ label: l, run: () => forFmt((n) => E.setLine(n, { dash: v })) })),
                "-",
                { label: "화살표 끝", run: () => forFmt((n) => E.setLine(n, { tail: "triangle" }), ["sp", "cxn"]) },
                { label: "화살표 양쪽", run: () => forFmt((n) => E.setLine(n, { head: "triangle", tail: "triangle" }), ["sp", "cxn"]) },
                { label: "화살표 없음", run: () => forFmt((n) => E.setLine(n, { head: "none", tail: "none" }), ["sp", "cxn"]) },
              ],
            },
            { label: "그림자", icon: <Sparkles size={16} />, menu: [{ label: "그림자", run: () => forFmt((n) => E.setShadow(n, true)) }, { label: "그림자 없음", run: () => forFmt((n) => E.setShadow(n, false)) }] },
            { label: "도형 바꾸기", icon: <Square size={16} />, menu: shapeMenu((prst) => forFmt((n) => E.setGeometry(n, prst), ["sp"])) },
          ],
        },
        { name: "편집", items: [{ label: "찾기", icon: <Search size={16} />, run: () => setDlg({ kind: "find", replace: false }) }, { label: "바꾸기", icon: <ArrowLeftRight size={16} />, run: () => setDlg({ kind: "find", replace: true }) }, { label: "모두 선택", icon: <MousePointer2 size={16} />, run: () => setSel(slide.shapes.map((s) => s.id)) }] },
        { name: "되돌리기", items: [{ label: "실행 취소", icon: <Undo2 size={16} />, run: doUndo, disabled: !undo.current.length }, { label: "다시 실행", icon: <Redo2 size={16} />, run: doRedo, disabled: !redo.current.length }] },
      ],
    },
    {
      name: "삽입",
      groups: [
        { name: "슬라이드", items: [big("새 슬라이드", <Plus size={20} />, () => newSlide(), { menu: layouts.map((l) => ({ label: l.name, run: () => newSlide(l.path) })) })] },
        { name: "표", items: [big("표", <Table2 size={20} />, () => setDlg({ kind: "table" }))] },
        { name: "이미지", items: [big("그림", <ImageIcon size={20} />, () => void insertPicture())] },
        { name: "일러스트레이션", items: [big("도형", <Shapes size={20} />, () => setTool({ kind: "shape", prst: "rect" }), { menu: shapeMenu((prst) => setTool({ kind: "shape", prst })) })] },
        { name: "링크", items: [big("링크", <Link2 size={20} />, () => (one ? setDlg({ kind: "link" }) : window.alert("링크를 걸 도형을 먼저 고르세요.")))] },
        { name: "메모", items: [big("메모", <MessageSquare size={20} />, () => setTool({ kind: "comment" }), { title: "슬라이드를 눌러 메모 달기" })] },
        {
          name: "텍스트",
          items: [
            big("텍스트 상자", <Type size={20} />, () => setTool({ kind: "textbox" })),
            { label: "머리글/바닥글", icon: <FileText size={16} />, run: () => setDlg({ kind: "hf" }) },
            { label: "날짜 및 시간", icon: <CalendarDays size={16} />, run: () => insertField("date") },
            { label: "슬라이드 번호", icon: <Hash size={16} />, run: () => insertField("num") },
          ],
        },
        { name: "기호", items: [{ label: "기호", icon: <Sigma size={16} />, run: () => setDlg({ kind: "symbol" }) }] },
      ],
    },
    {
      name: "그리기",
      groups: [
        { name: "도구", items: [big("선택", <MousePointer2 size={20} />, () => setTool({ kind: "select" }), { on: tool.kind === "select" }), big("펜", <PenTool size={20} />, () => setTool({ kind: "pen", highlighter: false }), { on: tool.kind === "pen" && !tool.highlighter }), big("형광펜", <Highlighter size={20} />, () => setTool({ kind: "pen", highlighter: true }), { on: tool.kind === "pen" && tool.highlighter }), big("지우개", <Eraser size={20} />, () => setTool({ kind: "eraser" }), { on: tool.kind === "eraser", title: "누른 잉크 지우기" })] },
        {
          name: "펜",
          items: [
            { node: colorInput(penColor, setPenColor, () => setTool({ kind: "pen", highlighter: false }), "펜 색") },
            { node: colorInput(hlColor, setHlColor, () => setTool({ kind: "pen", highlighter: true }), "형광펜 색") },
            { label: "굵기", icon: <Minus size={16} />, menu: [1, 2, 3, 5, 8, 12].map((w) => ({ label: `${w}px`, on: penWidth === w, run: () => setPenWidth(w) })) },
          ],
        },
      ],
    },
    {
      name: "디자인",
      groups: [
        {
          name: "테마",
          items: [
            { label: "색", icon: <Palette size={16} />, menu: THEMES.map((t) => ({ label: t.name, icon: <span className="sl-swatch">{Object.values(t.colors).slice(2).map((c, i) => <i key={i} style={{ background: `#${c}` }} />)}</span>, run: () => mutate(() => pkg.rels(doc.presPath).filter((r) => r.type === REL.slideMaster).forEach((m) => { const th = pkg.relOfType(m.target, REL.theme); if (th) E.setThemeColors(pkg, th.target, t.colors); }), true) })) },
            { label: "글꼴", icon: <Type size={16} />, menu: FONT_PAIRS.map(([a, b]) => ({ label: a === b ? a : `${a} / ${b}`, run: () => mutate(() => pkg.rels(doc.presPath).filter((r) => r.type === REL.slideMaster).forEach((m) => { const th = pkg.relOfType(m.target, REL.theme); if (th) E.setThemeFonts(pkg, th.target, a, b); }), true) })) },
          ],
        },
        {
          name: "사용자 지정",
          items: [
            big("슬라이드 크기", <Maximize size={20} />, () => setDlg({ kind: "size" }), { menu: [{ label: "표준 (4:3)", run: () => resize(960, 720) }, { label: "와이드스크린 (16:9)", run: () => resize(1280, 720) }, { label: "사용자 지정…", run: () => setDlg({ kind: "size" }) }] }),
            big("배경 서식", <Palette size={20} />, () => setDlg({ kind: "bg" })),
          ],
        },
      ],
    },
    {
      name: "전환",
      groups: [
        { name: "전환 효과", items: E.TRANSITIONS.map((t) => ({ label: t.label, on: (tr?.kind ?? "none") === t.kind, run: () => setTr({ kind: t.kind, dir: t.dirs ? tr?.dir ?? t.dirs[0] : undefined }) })) },
        {
          name: "타이밍",
          items: [
            { label: "효과 옵션", icon: <ArrowLeftRight size={16} />, menu: (E.TRANSITIONS.find((t) => t.kind === tr?.kind)?.dirs ?? []).map((d) => ({ label: { l: "왼쪽에서", r: "오른쪽에서", u: "위에서", d: "아래에서" }[d] ?? d, on: tr?.dir === d, run: () => setTr({ dir: d }) })) },
            { node: <label className="sl-field">기간(초) <input type="number" min={0.1} max={60} step={0.25} value={((tr?.dur ?? 500) / 1000).toFixed(2)} onChange={(e) => setTr({ dur: Math.round(Number(e.target.value) * 1000) })} /></label> },
            { node: <label className="sl-field"><input type="checkbox" checked={tr?.advClick ?? true} onChange={(e) => setTr({ advClick: e.target.checked })} />마우스를 클릭할 때</label> },
            { node: <label className="sl-field"><input type="checkbox" checked={tr?.advTime !== undefined} onChange={(e) => setTr({ advTime: e.target.checked ? 5000 : undefined })} />다음 시간 후 <input type="number" min={0} step={0.5} disabled={tr?.advTime === undefined} value={((tr?.advTime ?? 0) / 1000).toFixed(1)} onChange={(e) => setTr({ advTime: Math.round(Number(e.target.value) * 1000) })} />초</label> },
            { label: "모두 적용", icon: <Clock size={16} />, run: () => setTr({}, true) },
            { label: "미리 보기", icon: <Play size={16} />, run: () => setShow({ start: cur, presenter: false }) },
          ],
        },
      ],
    },
    {
      name: "애니메이션",
      groups: [
        { name: "나타내기", items: E.EFFECTS.filter((x) => x.cls === "entr").map((x) => ({ label: x.label, run: () => addEffect(x.cls, x.preset) })) },
        { name: "강조", items: E.EFFECTS.filter((x) => x.cls === "emph").map((x) => ({ label: x.label, run: () => addEffect(x.cls, x.preset) })) },
        { name: "끝내기", items: E.EFFECTS.filter((x) => x.cls === "exit").map((x) => ({ label: x.label, run: () => addEffect(x.cls, x.preset) })) },
        { name: "고급", items: [big("애니메이션 창", <Sparkles size={20} />, () => setPane(pane === "anim" ? null : "anim"), { on: pane === "anim" }), big("미리 보기", <Play size={20} />, () => setShow({ start: cur, presenter: false }))] },
      ],
    },
    {
      name: "슬라이드 쇼",
      groups: [
        { name: "시작", items: [big("처음부터", <Presentation size={20} />, () => setShow({ start: 0, presenter: false }), { title: "처음부터 (F5)" }), big("현재 슬라이드부터", <MonitorPlay size={20} />, () => setShow({ start: cur, presenter: false }), { title: "현재 슬라이드부터 (Shift+F5)" }), big("발표자 보기", <NotebookPen size={20} />, () => setShow({ start: cur, presenter: true }))] },
        { name: "설정", items: [{ label: slide?.hidden ? "숨기기 해제" : "슬라이드 숨기기", icon: slide?.hidden ? <Eye size={16} /> : <EyeOff size={16} />, run: hideSlides }] },
      ],
    },
    {
      name: "검토",
      groups: [
        { name: "언어 교정", items: [big("맞춤법 검사", <SpellCheck size={20} />, () => void spell())] },
        { name: "메모", items: [big("새 메모", <MessageSquare size={20} />, () => setTool({ kind: "comment" })), big("메모 표시", <MessageSquare size={20} />, () => setPane(pane === "comments" ? null : "comments"), { on: pane === "comments" }), { label: "작성자", icon: <Info size={16} />, run: () => { const a = window.prompt("메모 작성자 이름", author); if (a) (setAuthor(a), localStorage.setItem("omnidoc.author", a)); } }] },
      ],
    },
    {
      name: "보기",
      groups: [
        { name: "프레젠테이션 보기", items: [big("기본", <Square size={20} />, () => setView("normal"), { on: view === "normal" }), big("개요 보기", <List size={20} />, () => setView("outline"), { on: view === "outline" }), big("여러 슬라이드", <Grid3x3 size={20} />, () => setView("sorter"), { on: view === "sorter" }), big("읽기용 보기", <MonitorPlay size={20} />, () => setView("reading"), { on: view === "reading" })] },
        { name: "표시", items: [{ label: "슬라이드 노트", icon: <NotebookPen size={16} />, on: notesOpen, run: () => setNotesOpen(!notesOpen) }, { label: "눈금선", icon: <Grid3x3 size={16} />, on: grid, run: () => setGrid(!grid) }, { label: "안내선", icon: <Plus size={16} />, on: guides, run: () => setGuides(!guides) }] },
        { name: "확대/축소", items: [{ label: "확대", icon: <ZoomIn size={16} />, run: () => setZoom(Math.min(4, (typeof zoom === "number" ? zoom : scale) * 1.2)) }, { label: "축소", icon: <ZoomOut size={16} />, run: () => setZoom(Math.max(0.1, (typeof zoom === "number" ? zoom : scale) / 1.2)) }, { label: "창에 맞춤", icon: <Maximize size={16} />, on: zoom === "fit", run: () => setZoom("fit") }] },
        { name: "색", items: [{ label: "회색조", icon: <Palette size={16} />, on: gray, run: () => setGray(!gray) }] },
        { name: "내보내기", items: [{ label: "그림 (PNG)", icon: <FileImage size={16} />, run: () => void exportImages() }, { label: "개요 (텍스트)", icon: <FileText size={16} />, run: () => void exportOutline() }, { label: "속성", icon: <Info size={16} />, run: () => setDlg({ kind: "props" }) }] },
      ],
    },
  ];

  const resize = (w: number, h: number) => {
    const fit = window.confirm("슬라이드 내용도 새 크기에 맞춰 늘이거나 줄일까요?\n(취소하면 내용 크기는 그대로)");
    mutate(() => {
      if (fit) {
        const k = Math.min(w / doc.width, h / doc.height);
        const masters = pkg.rels(doc.presPath).filter((r) => r.type === REL.slideMaster).map((r) => r.target);
        const parts = [...doc.slides.map((s) => s.path), ...masters, ...masters.flatMap((m) => pkg.rels(m).filter((r) => r.type === REL.slideLayout).map((r) => r.target))];
        for (const p of new Set(parts)) E.scaleSlide(pkg, p, k, k);
      }
      E.setSlideSize(pkg, doc.presPath, w, h);
    });
  };

  const spell = async () => {

    const items: { r: number; c: number; text: string }[] = [];
    doc.slides.forEach((s, i) => s.shapes.forEach((x, k) => { const t = shapeText(x); if (t.trim() && !x.inherited) items.push({ r: i, c: k, text: t }); }));
    const res = await spellCheck(items.map((x) => x.text));
    const hits = items.flatMap((x, k) => res.issues[k].map((issue) => ({ ...x, issue })));
    if (!hits.length) return setNotice("맞춤법 오류가 없습니다.");
    setDlg({ kind: "spell", hits, languages: res.languages });
  };

  // ───── 화면
  const live = liveBoxes();
  const editShape = editing ? slide.shapes.find((s) => s.id === editing.id) : undefined;
  const comments = useMemo(() => (slide ? readComments(pkg, slide.path) : []), [pkg, slide, version]);
  const quick = (
    <>
      <button className="ribbon__tool" title="저장 (Ctrl+S)" onClick={() => void save()}>
        <Save size={14} />
      </button>
      <button className="ribbon__tool" title="실행 취소" onClick={doUndo}>
        <Undo2 size={14} />
      </button>
      <button className="ribbon__tool" title="다시 실행" onClick={doRedo}>
        <Redo2 size={14} />
      </button>
      <button className="ribbon__tool" title="처음부터 슬라이드 쇼 (F5)" onClick={() => setShow({ start: 0, presenter: false })}>
        <Play size={14} />
      </button>
    </>
  );

  if (!slide) return <ViewerError message="슬라이드가 없습니다." />;

  return (
    <div className={`sl-viewer${gray ? " is-gray" : ""}`}>
      <SheetRibbon tabs={tabs} quick={quick} initial="홈" />
      <div className="sl-body">
        {view !== "sorter" && view !== "reading" && (
          <aside className="sl-thumbs" tabIndex={0}>
            {view === "outline" ? (
              <OutlineView doc={doc} cur={cur} onGo={goSlide} onTitle={(i, t) => { const s = doc.slides[i]; const title = s.shapes.find((x) => x.ph && ["title", "ctrTitle"].includes(x.ph.type)); const n = title && E.findShape(E.spTree(pkg, s.path), title.id)?.node; if (n) mutate(() => { E.setText(n, [{ runs: [{ text: t }] }]); pkg.touch(s.path); }); }} />
            ) : (
              <Thumbs doc={doc} cur={cur} sel={selSlides} width={168} onGo={goSlide} onSel={setSelSlides} onMove={moveSlides} />
            )}
          </aside>
        )}
        {view === "sorter" ? (
          <div className="sl-sorter">
            <Thumbs doc={doc} cur={cur} sel={selSlides} width={220} grid onGo={(i) => (goSlide(i), setView("normal"))} onSel={setSelSlides} onMove={moveSlides} single={goSlide} />
          </div>
        ) : view === "reading" ? (
          <div className="sl-reading" ref={stage} onClick={() => goSlide(cur + 1)} onContextMenu={(e) => (e.preventDefault(), goSlide(cur - 1))}>
            <div style={{ width: doc.width * scale, height: doc.height * scale }}>
              <div style={{ transform: `scale(${scale})`, transformOrigin: "0 0" }}>
                <SlideCanvas slide={slide} />
              </div>
            </div>
            <div className="sl-reading__bar">
              <button onClick={(e) => (e.stopPropagation(), goSlide(cur - 1))}>◀</button>
              <span>
                {cur + 1} / {doc.slides.length}
              </span>
              <button onClick={(e) => (e.stopPropagation(), goSlide(cur + 1))}>▶</button>
              <button onClick={(e) => (e.stopPropagation(), setView("normal"))}>보기 끝</button>
            </div>
          </div>
        ) : (
          <div className="sl-main">
            <div className="sl-stage" ref={stage} onWheel={(e) => e.ctrlKey && (e.preventDefault(), setZoom(Math.max(0.1, Math.min(4, (typeof zoom === "number" ? zoom : scale) * (e.deltaY < 0 ? 1.1 : 1 / 1.1)))))}>
              <div className="sl-stage__inner" style={{ width: doc.width * scale + 48, height: doc.height * scale + 48 }}>
                <div className="sl-stage__slide" style={{ width: doc.width * scale, height: doc.height * scale, cursor: tool.kind === "select" ? undefined : "crosshair" }} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onDoubleClick={onDouble}>
                  <div style={{ transform: `scale(${scale})`, transformOrigin: "0 0", position: "relative" }}>
                    <SlideCanvas slide={slide} prompts editingId={editing && !editing.cell ? editing.id : undefined} />
                    {live.size > 0 && <style>{[...live].map(([id, b]) => `.sl-stage .sl-slide > [data-id="${id}"]{left:${b.x}px!important;top:${b.y}px!important;width:${b.w}px!important;height:${b.h}px!important;${b.rot !== undefined ? `transform:rotate(${b.rot}deg)!important;` : ""}}`).join("\n")}</style>}
                    {grid && <div className="sl-grid" style={{ width: doc.width, height: doc.height, backgroundSize: `${doc.width / 24}px ${doc.width / 24}px` }} />}
                    {guides && <div className="sl-guides" style={{ width: doc.width, height: doc.height }} />}
                    {/* 고른 것 */}
                    {selShapes.map((s) => {
                      const b = live.get(s.id) ?? s;
                      return (
                        <div key={s.id} className="sl-sel" style={{ left: b.x, top: b.y, width: b.w, height: b.h, transform: `rotate(${b.rot ?? s.rot}deg)`, borderWidth: 1 / scale }}>
                          {!editing &&
                            ["nw", "n", "ne", "e", "se", "s", "sw", "w"].map((h) => (
                              <span key={h} className={`sl-sel__h sl-sel__h--${h}`} style={{ width: 9 / scale, height: 9 / scale, margin: -4.5 / scale, borderWidth: 1 / scale }} onPointerDown={startHandle(h)} />
                            ))}
                          {!editing && selShapes.length === 1 && <span className="sl-sel__rot" style={{ width: 12 / scale, height: 12 / scale, top: -28 / scale, marginLeft: -6 / scale }} onPointerDown={startHandle("rot")} title="회전 (Shift: 15°)" />}
                        </div>
                      );
                    })}
                    {/* 글 고치기 */}
                    {editShape && editing && !editing.cell && (
                      <div className="sl-edit-box" style={{ left: editShape.x, top: editShape.y, width: editShape.w, height: editShape.h, transform: editShape.rot ? `rotate(${editShape.rot}deg)` : undefined }}>
                        {(() => {
                          const r = ("prst" in editShape.geom ? presetTextRect(editShape.geom.prst, editShape.w, editShape.h, editShape.geom.av) : undefined) ?? { x: 0, y: 0, w: editShape.w, h: editShape.h };
                          return (
                            <div style={{ position: "absolute", left: r.x, top: r.y, width: r.w, height: r.h }}>
                              <TextEditor ref={editor} text={editShape.text ?? emptyBody()} base={E.readEditParas(shapeNode(editShape.id))} w={r.w} h={r.h} insert={editing.insert} onDone={commitText} />
                            </div>
                          );
                        })()}
                      </div>
                    )}
                    {editShape && editing?.cell && editShape.table && (() => {
                      const [r, c] = editing.cell;
                      const x = editShape.x + editShape.table.cols.slice(0, c).reduce((a, b) => a + b, 0);
                      const y = editShape.y + editShape.table.rows.slice(0, r).reduce((a, b) => a + b.height, 0);
                      const cell = editShape.table.rows[r]?.cells[c];
                      const frame = shapeNode(editShape.id);
                      const tc = frame ? E.cellNode(frame.name === "mc:AlternateContent" ? find(frame, "p:graphicFrame")! : frame, r, c) : undefined;
                      if (!cell) return null;
                      const w = editShape.table.cols.slice(c, c + cell.colSpan).reduce((a, b) => a + b, 0);
                      const h = editShape.table.rows.slice(r, r + cell.rowSpan).reduce((a, b) => a + b.height, 0);
                      return (
                        <div className="sl-edit-box sl-edit-box--cell" style={{ left: x, top: y, width: w, minHeight: h, background: fillCss(cell.fill), padding: cell.paras ? `${cell.paras.insets[1]}px ${cell.paras.insets[2]}px ${cell.paras.insets[3]}px ${cell.paras.insets[0]}px` : 0 }}>
                          <TextEditor ref={editor} text={cell.paras ?? emptyBody()} base={E.readEditParas(tc)} w={w - (cell.paras ? cell.paras.insets[0] + cell.paras.insets[2] : 0)} h={h} plain onDone={commitText} />
                        </div>
                      );
                    })()}
                    {/* 그리는 중 */}
                    {drag?.mode === "new" && <div className="sl-rubber" style={{ left: Math.min(drag.sx, drag.x), top: Math.min(drag.sy, drag.y), width: Math.abs(drag.x - drag.sx), height: Math.abs(drag.y - drag.sy) }} />}
                    {drag?.mode === "marquee" && <div className="sl-rubber sl-rubber--sel" style={{ left: Math.min(drag.sx, drag.x), top: Math.min(drag.sy, drag.y), width: Math.abs(drag.x - drag.sx), height: Math.abs(drag.y - drag.sy) }} />}
                    {drag?.mode === "pen" && drag.pts && (
                      <svg className="sl-penlive" width={doc.width} height={doc.height}>
                        <polyline points={drag.pts.map((p) => p.join(",")).join(" ")} fill="none" stroke={tool.kind === "pen" && tool.highlighter ? hlColor : penColor} strokeOpacity={tool.kind === "pen" && tool.highlighter ? 0.5 : 1} strokeWidth={tool.kind === "pen" && tool.highlighter ? 12 : penWidth} strokeLinecap="round" strokeLinejoin="round" />
                      </svg>
                    )}
                    {/* 메모 표시 */}
                    {comments.map((c, i) => (
                      <span key={c.id} className="sl-cmark" style={{ left: c.x * (96 / 72), top: c.y * (96 / 72), transform: `scale(${1 / scale})` }} title={`${c.author}: ${c.text}`} onPointerDown={(e) => (e.stopPropagation(), setPane("comments"))}>
                        {i + 1}
                      </span>
                    ))}
                  </div>
                </div>
              </div>
            </div>
            {/* 고른 표 */}
            {one?.kind === "table" && !editing && (
              <TableBar
                onRow={(at) => mutate(() => { const n = shapeNode(one.id)!; E.tableAddRow(n, at); pkg.touch(slide.path); })}
                onCol={(at) => mutate(() => { const n = shapeNode(one.id)!; E.tableAddCol(n, at); pkg.touch(slide.path); })}
                onDelRow={(at) => mutate(() => { const n = shapeNode(one.id)!; E.tableDeleteRow(n, at); pkg.touch(slide.path); })}
                onDelCol={(at) => mutate(() => { const n = shapeNode(one.id)!; E.tableDeleteCol(n, at); pkg.touch(slide.path); })}
                rows={one.table?.rows.length ?? 1}
                cols={one.table?.cols.length ?? 1}
                onFill={(r, c, color) => mutate(() => { const n = shapeNode(one.id)!; const tc = E.cellNode(n, r, c); if (tc) E.setCellFill(tc, color); pkg.touch(slide.path); })}
                onMerge={(r1, c1, r2, c2) => mutate(() => { E.mergeCells(shapeNode(one.id)!, r1, c1, r2, c2); pkg.touch(slide.path); })}
                onSplit={(r, c) => mutate(() => { E.splitCell(shapeNode(one.id)!, r, c); pkg.touch(slide.path); })}
              />
            )}
            {notesOpen && <NotesPane key={`${slide.path}|${slide.notes}`} text={slide.notes} onSave={(t) => { if (t !== slide.notes) { let ok = true; mutate(() => (ok = E.setNotes(pkg, slide.path, t))); if (!ok) window.alert("이 파일에는 메모 마스터가 없어 새 메모를 만들 수 없습니다."); } }} />}
          </div>
        )}
        {pane === "anim" && (
          <aside className="sl-pane">
            <div className="sl-pane__head">
              <b>애니메이션 창</b>
              <button onClick={() => setPane(null)}>×</button>
            </div>
            {unsupported && <span className="sl-pane__hint">이동 경로처럼 omnidoc 이 보여 주기만 하는 효과가 있습니다.</span>}
            {!slide.effects.length && <span className="sl-pane__hint">도형을 고른 뒤 애니메이션 탭에서 효과를 고르세요.</span>}
            {slide.effects.map((e, i) => (
              <div key={i} className={`sl-eff${effIdx === i ? " is-on" : ""}`} onClick={() => (setEffIdx(i), setSel([e.spid]))}>
                <span className={`sl-eff__dot sl-eff__dot--${e.cls}`} />
                <span>
                  {i + 1}. {E.effectLabel(e)} · {slide.shapes.find((s) => s.id === e.spid)?.name ?? e.spid}
                </span>
              </div>
            ))}
            {effIdx !== null && slide.effects[effIdx] && (() => {
              const e = slide.effects[effIdx];
              const upd = (patch: Partial<Effect>) => setEffects(slide.effects.map((x, i) => (i === effIdx ? { ...x, ...patch } : x)));
              return (
                <div className="sl-pane__form">
                  <label>
                    시작
                    <select value={e.trigger} onChange={(ev) => upd({ trigger: ev.target.value as Effect["trigger"] })}>
                      <option value="click">클릭할 때</option>
                      <option value="with">이전 효과와 함께</option>
                      <option value="after">이전 효과 다음에</option>
                    </select>
                  </label>
                  <label>
                    기간 (초) <input type="number" min={0.1} step={0.25} value={e.dur / 1000} onChange={(ev) => upd({ dur: Math.round(Number(ev.target.value) * 1000) })} />
                  </label>
                  <label>
                    지연 (초) <input type="number" min={0} step={0.25} value={e.delay / 1000} onChange={(ev) => upd({ delay: Math.round(Number(ev.target.value) * 1000) })} />
                  </label>
                  <div className="sl-pane__row">
                    <button disabled={effIdx === 0} onClick={() => { const l = [...slide.effects]; [l[effIdx - 1], l[effIdx]] = [l[effIdx], l[effIdx - 1]]; setEffects(l); setEffIdx(effIdx - 1); }}>▲ 앞으로</button>
                    <button disabled={effIdx >= slide.effects.length - 1} onClick={() => { const l = [...slide.effects]; [l[effIdx + 1], l[effIdx]] = [l[effIdx], l[effIdx + 1]]; setEffects(l); setEffIdx(effIdx + 1); }}>▼ 뒤로</button>
                    <button onClick={() => { setEffects(slide.effects.filter((_, i) => i !== effIdx)); setEffIdx(null); }}>지우기</button>
                  </div>
                </div>
              );
            })()}
          </aside>
        )}
        {pane === "comments" && (
          <aside className="sl-pane">
            <div className="sl-pane__head">
              <b>메모</b>
              <button onClick={() => setPane(null)}>×</button>
            </div>
            <button className="sl-pane__btn" onClick={() => setTool({ kind: "comment" })}>+ 새 메모 (슬라이드를 누르세요)</button>
            {!comments.length && <span className="sl-pane__hint">이 슬라이드에는 메모가 없습니다.</span>}
            {comments.map((c, i) => (
              <div key={c.id} className="sl-comment">
                <div className="sl-comment__head">
                  <b>
                    {i + 1}. {c.author}
                  </b>
                  <span>{c.date.slice(0, 10)}</span>
                </div>
                <div>{c.text}</div>
                {c.replies.map((r, k) => (
                  <div key={k} className="sl-comment__reply">
                    <b>{r.author}</b> {r.text}
                  </div>
                ))}
                <button className="sl-link" onClick={() => mutate(() => deleteComment(pkg, slide.path, c.id))}>
                  지우기
                </button>
              </div>
            ))}
          </aside>
        )}
      </div>
      {/* 그림 내보내기용 (화면 밖) */}
      <div className="sl-export" aria-hidden>
        {doc.slides.map((s, i) => (
          <div key={s.path} data-export={i}>
            <div className="sl-export__slide" style={{ width: doc.width, height: doc.height }}>
              <SlideCanvas slide={s} />
            </div>
          </div>
        ))}
      </div>
      {printing && (
        <SlidePrint
          doc={doc}
          notes={printing.notes}
          pdfPath={printing.pdf}
          onDone={(error) => {
            const pdf = printing.pdf;
            setPrinting(null);
            if (pdf) setNotice(error ? `PDF로 저장하지 못했습니다: ${error}` : "PDF로 저장했습니다.");
          }}
        />
      )}
      {notice && (
        <div className="sl-notice" onClick={() => setNotice(null)}>
          {notice}
        </div>
      )}
      {show && <SlideShow doc={doc} start={show.start} presenter={show.presenter} onExit={(at) => (setShow(null), goSlide(at))} />}
      {dlg?.kind === "table" && <TableDialog onOk={(r, c) => (setDlg(null), insertTable(r, c))} onClose={() => setDlg(null)} />}
      {dlg?.kind === "size" && (
        <SizeDialog
          w={doc.width}
          h={doc.height}
          onOk={(w, h) => {
            setDlg(null);
            resize(w, h);
          }}
          onClose={() => setDlg(null)}
        />
      )}
      {dlg?.kind === "bg" && <BgDialog onOk={(f, all) => { setDlg(null); void applyBg(f, all); }} onClose={() => setDlg(null)} />}
      {dlg?.kind === "hf" && (
        <HfDialog
          onOk={(o, all) => {
            setDlg(null);
            mutate(() => (all ? doc.slides : [slide]).forEach((s) => E.setHeaderFooter(pkg, s.path, o)));
          }}
          onClose={() => setDlg(null)}
        />
      )}
      {dlg?.kind === "symbol" && (
        <SymbolDialog
          onInsert={(ch) => {
            if (editing && editor.current) editor.current.exec("insertText", ch);
            else {
              let id = "";
              mutate(() => (id = E.addTextBox(pkg, slide.path, center(80, 40), ch, 28)));
              setSel([id]);
            }
          }}
          onClose={() => setDlg(null)}
        />
      )}
      {dlg?.kind === "link" && one && (
        <LinkDialog
          slides={doc.slides.map((s, i) => `${i + 1}. ${s.title || "(제목 없음)"}`)}
          onOk={(url, slideIdx) => {
            setDlg(null);
            mutate(() => {
              const n = shapeNode(one.id);
              const cNvPr = n && find(n, "p:cNvPr");
              if (!cNvPr) return;
              cNvPr.children = cNvPr.children.filter((c) => !(typeof c === "object" && c.name === "a:hlinkClick"));
              if (url) {
                const rId = pkg.addRel(slide.path, REL.hyperlink, url, true);
                cNvPr.children.unshift({ name: "a:hlinkClick", attrs: { "r:id": rId }, children: [] });
              } else if (slideIdx !== null) {
                const rId = pkg.addRel(slide.path, REL.slide, doc.slides[slideIdx].path);
                cNvPr.children.unshift({ name: "a:hlinkClick", attrs: { "r:id": rId, action: "ppaction://hlinksldjump" }, children: [] });
              }
              pkg.touch(slide.path);
            });
          }}
          onClose={() => setDlg(null)}
        />
      )}
      {dlg?.kind === "props" && <PropsDialog pkg={pkg} apply={(f) => mutate(f)} onOk={() => setDlg(null)} onClose={() => setDlg(null)} />}
      {dlg?.kind === "find" && (
        <FindDialog
          replace={dlg.replace}
          onFind={(q, cs) => {
            const n = doc.slides.length;
            for (let k = 1; k <= n; k++) {
              const i = (cur + k) % n;
              const s = doc.slides[i];
              const hit = [s.title, ...s.shapes.map(shapeText), s.notes].some((t) => (cs ? t.includes(q) : t.toLowerCase().includes(q.toLowerCase())));
              if (hit) {
                goSlide(i);
                const sh = s.shapes.find((x) => (cs ? shapeText(x).includes(q) : shapeText(x).toLowerCase().includes(q.toLowerCase())));
                if (sh) setSel([sh.id]);
                return true;
              }
            }
            return false;
          }}
          onReplace={(q, to, cs) => {
            let n = 0;
            mutate(() => (n = E.replaceAll(pkg, doc.slides.map((s) => s.path), q, to, cs)));
            setNotice(`${n}개를 바꿨습니다.`);
          }}
          onClose={() => setDlg(null)}
        />
      )}
      {dlg?.kind === "spell" && (
        <SpellDialog
          hits={dlg.hits}
          languages={dlg.languages}
          onGo={(h) => {
            goSlide(h.r);
            const sh = doc.slides[h.r]?.shapes[h.c];
            if (sh) setSel([sh.id]);
          }}
          onReplace={(h, to, all) => mutate(() => E.replaceAll(pkg, all ? doc.slides.map((s) => s.path) : [doc.slides[h.r].path], h.issue.word, to, true))}
          onClose={() => setDlg(null)}
        />
      )}
    </div>
  );

  async function applyBg(f: E.FillSpec | { type: "picfile" }, all: boolean) {
    let spec: E.FillSpec | null = f.type === "picfile" ? null : f;
    if (f.type === "picfile") {
      const [p] = await pickImagePaths();
      if (!p) return;
      const data = Uint8Array.from(atob(await readFileBase64(p)), (c) => c.charCodeAt(0));
      const ext = (p.split(".").pop() ?? "png").toLowerCase().replace("jpeg", "jpg");
      mutate(() => {
        for (const s of all ? doc.slides : [slide]) {
          const rId = E.addMedia(pkg, s.path, data, ext);
          E.setBackground(pkg, s.path, { type: "pic", rId });
        }
      });
      return;
    }
    mutate(() => (all ? doc.slides : [slide]).forEach((s) => E.setBackground(pkg, s.path, spec)));
    spec = null;
  }
}

function emptyBody() {
  return { paras: [], anchor: "t" as const, insets: [9.6, 4.8, 9.6, 4.8] as [number, number, number, number], wrap: true, vert: "horz", fontScale: 1, lineReduce: 0, autofit: "none" as const, columns: 1 };
}

function ShapeIcon({ prst }: { prst: string }) {
  const paths = presetPaths(prst, 16, 12);
  return (
    <svg width="18" height="14" viewBox="-1 -1 18 14">
      {paths.map((p, i) => (
        <path key={i} d={p.d} fill={p.fill ? "currentColor" : "none"} fillOpacity={0.25} stroke="currentColor" strokeWidth={1} />
      ))}
    </svg>
  );
}

// ───── 썸네일 ─────

function Thumbs({ doc, cur, sel, width, grid, onGo, onSel, onMove, single }: { doc: Doc; cur: number; sel: number[]; width: number; grid?: boolean; onGo: (i: number) => void; onSel: (s: number[]) => void; onMove: (list: number[], to: number) => void; single?: (i: number) => void }) {
  const [over, setOver] = useState<number | null>(null);
  const k = width / doc.width;
  const anchor = useRef(cur);
  return (
    <div className={`sl-thumbs__list${grid ? " is-grid" : ""}`}>
      {doc.slides.map((s, i) => (
        <div
          key={s.path}
          className={`sl-thumb${i === cur ? " is-cur" : ""}${sel.includes(i) ? " is-sel" : ""}${over === i ? " is-drop" : ""}${s.hidden ? " is-hidden" : ""}`}
          draggable
          onDragStart={(e) => e.dataTransfer.setData("text/omnidoc-slides", JSON.stringify(sel.includes(i) ? sel : [i]))}
          onDragOver={(e) => (e.preventDefault(), setOver(i))}
          onDragLeave={() => setOver(null)}
          onDrop={(e) => {
            e.preventDefault();
            setOver(null);
            const raw = e.dataTransfer.getData("text/omnidoc-slides");
            if (raw) onMove(JSON.parse(raw), i);
          }}
          onClick={(e) => {
            if (e.shiftKey) {
              const [a, b] = [Math.min(anchor.current, i), Math.max(anchor.current, i)];
              onSel(Array.from({ length: b - a + 1 }, (_, j) => a + j));
            } else if (e.ctrlKey || e.metaKey) onSel(sel.includes(i) ? sel.filter((x) => x !== i) : [...sel, i]);
            else {
              onSel([]);
              anchor.current = i;
              (single ?? onGo)(i);
            }
          }}
          onDoubleClick={() => onGo(i)}
        >
          <span className="sl-thumb__num">
            {i + 1}
            {s.transition && s.transition.kind !== "none" ? " ✦" : ""}
          </span>
          <div className="sl-thumb__img" style={{ width, height: doc.height * k }}>
            <div style={{ transform: `scale(${k})`, transformOrigin: "0 0" }}>
              <SlideCanvas slide={s} />
            </div>
          </div>
        </div>
      ))}
      <div
        className={`sl-thumb sl-thumb--end${over === doc.slides.length ? " is-drop" : ""}`}
        onDragOver={(e) => (e.preventDefault(), setOver(doc.slides.length))}
        onDrop={(e) => {
          e.preventDefault();
          setOver(null);
          const raw = e.dataTransfer.getData("text/omnidoc-slides");
          if (raw) onMove(JSON.parse(raw), doc.slides.length);
        }}
      />
    </div>
  );
}

function OutlineView({ doc, cur, onGo, onTitle }: { doc: Doc; cur: number; onGo: (i: number) => void; onTitle: (i: number, t: string) => void }) {
  return (
    <div className="sl-outline">
      {doc.slides.map((s, i) => (
        <div key={s.path} className={`sl-outline__item${i === cur ? " is-cur" : ""}`} onClick={() => onGo(i)}>
          <span className="sl-outline__num">{i + 1}</span>
          <div>
            <input defaultValue={s.title} placeholder="(제목 없음)" onBlur={(e) => e.target.value !== s.title && onTitle(i, e.target.value)} onKeyDown={(e) => (e.stopPropagation(), e.key === "Enter" && (e.target as HTMLInputElement).blur())} />
            {s.shapes
              .filter((x) => !(x.ph && ["title", "ctrTitle"].includes(x.ph.type)))
              .flatMap((x) => x.text?.paras ?? [])
              .filter((p) => p.runs.some((r) => r.text.trim()))
              .map((p, k) => (
                <div key={k} className="sl-outline__line" style={{ paddingLeft: 12 + p.level * 14 }}>
                  {p.runs.map((r) => r.text).join("")}
                </div>
              ))}
          </div>
        </div>
      ))}
    </div>
  );
}

function NotesPane({ text, onSave }: { text: string; onSave: (t: string) => void }) {
  const [v, setV] = useState(text);
  return (
    <div className="sl-notes">
      <textarea placeholder="슬라이드 노트를 입력하세요" value={v} onChange={(e) => setV(e.target.value)} onBlur={() => onSave(v)} onKeyDown={(e) => e.stopPropagation()} />
    </div>
  );
}

function TableBar({ rows, cols, onRow, onCol, onDelRow, onDelCol, onFill, onMerge, onSplit }: { rows: number; cols: number; onRow: (at: number) => void; onCol: (at: number) => void; onDelRow: (at: number) => void; onDelCol: (at: number) => void; onFill: (r: number, c: number, color: string | null) => void; onMerge: (r1: number, c1: number, r2: number, c2: number) => void; onSplit: (r: number, c: number) => void }) {
  const [r, setR] = useState(1);
  const [c, setC] = useState(1);
  const [r2, setR2] = useState(1);
  const [c2, setC2] = useState(1);
  const [color, setColor] = useState("#DDEBF7");
  return (
    <div className="sl-tablebar" onKeyDown={(e) => e.stopPropagation()}>
      <b>표</b>
      행 <input type="number" min={1} max={rows} value={r} onChange={(e) => setR(Number(e.target.value))} /> 열 <input type="number" min={1} max={cols} value={c} onChange={(e) => setC(Number(e.target.value))} />
      <button onClick={() => onRow(r - 1)}>위에 행</button>
      <button onClick={() => onRow(r)}>아래에 행</button>
      <button onClick={() => onCol(c - 1)}>왼쪽 열</button>
      <button onClick={() => onCol(c)}>오른쪽 열</button>
      <button onClick={() => onDelRow(r - 1)}>행 지우기</button>
      <button onClick={() => onDelCol(c - 1)}>열 지우기</button>
      <input type="color" value={color} onChange={(e) => setColor(e.target.value)} />
      <button onClick={() => onFill(r - 1, c - 1, color)}>칸 채우기</button>
      ~ 행 <input type="number" min={1} max={rows} value={r2} onChange={(e) => setR2(Number(e.target.value))} /> 열 <input type="number" min={1} max={cols} value={c2} onChange={(e) => setC2(Number(e.target.value))} />
      <button onClick={() => onMerge(r - 1, c - 1, Math.max(r, r2) - 1, Math.max(c, c2) - 1)}>병합</button>
      <button onClick={() => onSplit(r - 1, c - 1)}>분할</button>
      <span className="sl-tablebar__hint">칸을 두 번 눌러 글 입력</span>
    </div>
  );
}

// ───── 대화 상자 ─────

function TableDialog({ onOk, onClose }: { onOk: (r: number, c: number) => void; onClose: () => void }) {
  const [hover, setHover] = useState<[number, number]>([2, 3]);
  const [r, setR] = useState(3);
  const [c, setC] = useState(4);
  return (
    <Dialog title="표 삽입" onClose={onClose} onOk={() => onOk(r, c)}>
      <div className="sl-tablepick" onMouseLeave={() => setHover([r - 1, c - 1])}>
        {Array.from({ length: 8 }, (_, i) =>
          Array.from({ length: 10 }, (_, j) => <span key={`${i}-${j}`} className={i <= hover[0] && j <= hover[1] ? "is-on" : ""} onMouseEnter={() => setHover([i, j])} onClick={() => onOk(i + 1, j + 1)} />),
        )}
      </div>
      <div className="sheet-form">
        <label>
          행 수 <input type="number" min={1} max={75} value={r} onChange={(e) => setR(Number(e.target.value) || 1)} />
        </label>
        <label>
          열 수 <input type="number" min={1} max={75} value={c} onChange={(e) => setC(Number(e.target.value) || 1)} />
        </label>
      </div>
    </Dialog>
  );
}

function SizeDialog({ w, h, onOk, onClose }: { w: number; h: number; onOk: (w: number, h: number) => void; onClose: () => void }) {
  const cm = (px: number) => Math.round((px / 96) * 2.54 * 100) / 100;
  const [W, setW] = useState(cm(w));
  const [H, setH] = useState(cm(h));
  const presets: [string, number, number][] = [
    ["와이드스크린 (16:9)", 33.867, 19.05],
    ["화면 슬라이드 쇼 (4:3)", 25.4, 19.05],
    ["화면 슬라이드 쇼 (16:10)", 25.4, 15.875],
    ["A4 용지", 27.517, 19.05],
    ["레터 용지", 25.4, 19.05],
  ];
  const px = (v: number) => (v / 2.54) * 96;
  return (
    <Dialog title="슬라이드 크기" onClose={onClose} onOk={() => onOk(px(W), px(H))}>
      <div className="sheet-form">
        <label>
          슬라이드 크기
          <select onChange={(e) => { const p = presets[Number(e.target.value)]; if (p) (setW(p[1]), setH(p[2])); }} defaultValue="">
            <option value="">사용자 지정</option>
            {presets.map((p, i) => (
              <option key={i} value={i}>
                {p[0]}
              </option>
            ))}
          </select>
        </label>
        <label>
          너비 (cm) <input type="number" step={0.01} value={W} onChange={(e) => setW(Number(e.target.value))} />
        </label>
        <label>
          높이 (cm) <input type="number" step={0.01} value={H} onChange={(e) => setH(Number(e.target.value))} />
        </label>
        <button onClick={() => (setW(H), setH(W))}>가로 · 세로 바꾸기</button>
      </div>
    </Dialog>
  );
}

function BgDialog({ onOk, onClose }: { onOk: (f: E.FillSpec | { type: "picfile" }, all: boolean) => void; onClose: () => void }) {
  const [kind, setKind] = useState<"solid" | "grad" | "pic" | "none">("solid");
  const [c1, setC1] = useState("#FFFFFF");
  const [c2, setC2] = useState("#DDEBF7");
  const [angle, setAngle] = useState(90);
  const spec = (): E.FillSpec | { type: "picfile" } => (kind === "solid" ? { type: "solid", color: c1 } : kind === "grad" ? { type: "grad", from: c1, to: c2, angle } : kind === "pic" ? { type: "picfile" } : { type: "none" });
  return (
    <Dialog title="배경 서식" onClose={onClose} onOk={() => onOk(spec(), false)} okLabel="이 슬라이드에" extra={<button onClick={() => onOk(spec(), true)}>모두 적용</button>}>
      <div className="sheet-form">
        {(
          [
            ["solid", "단색 채우기"],
            ["grad", "그라데이션 채우기"],
            ["pic", "그림 채우기"],
            ["none", "레이아웃 배경 (원래대로)"],
          ] as const
        ).map(([k, l]) => (
          <label key={k} className="sheet-check">
            <input type="radio" checked={kind === k} onChange={() => setKind(k)} />
            {l}
          </label>
        ))}
        {(kind === "solid" || kind === "grad") && (
          <label>
            색 <input type="color" value={c1} onChange={(e) => setC1(e.target.value)} />
          </label>
        )}
        {kind === "grad" && (
          <>
            <label>
              끝 색 <input type="color" value={c2} onChange={(e) => setC2(e.target.value)} />
            </label>
            <label>
              각도 <input type="number" min={0} max={359} value={angle} onChange={(e) => setAngle(Number(e.target.value))} />
            </label>
          </>
        )}
        {kind === "pic" && <span className="sheet-dialog__hint">확인을 누르면 그림 파일을 고릅니다.</span>}
      </div>
    </Dialog>
  );
}

function HfDialog({ onOk, onClose }: { onOk: (o: { date: boolean; dateText?: string; number: boolean; footer: boolean; footerText: string }, all: boolean) => void; onClose: () => void }) {
  const [date, setDate] = useState(false);
  const [fixed, setFixed] = useState("");
  const [num, setNum] = useState(true);
  const [footer, setFooter] = useState(false);
  const [text, setText] = useState("");
  const o = { date, dateText: fixed || undefined, number: num, footer, footerText: text };
  return (
    <Dialog title="머리글/바닥글" onClose={onClose} onOk={() => onOk(o, false)} okLabel="적용" extra={<button onClick={() => onOk(o, true)}>모두 적용</button>}>
      <div className="sheet-form">
        <label className="sheet-check">
          <input type="checkbox" checked={date} onChange={(e) => setDate(e.target.checked)} />
          날짜 및 시간
        </label>
        {date && (
          <label>
            고정 (비우면 자동 업데이트) <input value={fixed} onChange={(e) => setFixed(e.target.value)} />
          </label>
        )}
        <label className="sheet-check">
          <input type="checkbox" checked={num} onChange={(e) => setNum(e.target.checked)} />
          슬라이드 번호
        </label>
        <label className="sheet-check">
          <input type="checkbox" checked={footer} onChange={(e) => setFooter(e.target.checked)} />
          바닥글
        </label>
        {footer && <input value={text} onChange={(e) => setText(e.target.value)} placeholder="바닥글 내용" />}
        <span className="sheet-dialog__hint">레이아웃에 있는 자리 표시자 위치에 넣습니다.</span>
      </div>
    </Dialog>
  );
}

function LinkDialog({ slides, onOk, onClose }: { slides: string[]; onOk: (url: string | null, slide: number | null) => void; onClose: () => void }) {
  const [kind, setKind] = useState<"url" | "slide" | "none">("url");
  const [url, setUrl] = useState("https://");
  const [s, setS] = useState(0);
  return (
    <Dialog title="링크" onClose={onClose} onOk={() => onOk(kind === "url" ? url : null, kind === "slide" ? s : null)}>
      <div className="sheet-form">
        <label className="sheet-check">
          <input type="radio" checked={kind === "url"} onChange={() => setKind("url")} />웹 페이지
        </label>
        <input value={url} onChange={(e) => setUrl(e.target.value)} onFocus={() => setKind("url")} />
        <label className="sheet-check">
          <input type="radio" checked={kind === "slide"} onChange={() => setKind("slide")} />이 문서의 슬라이드
        </label>
        <select value={s} onChange={(e) => (setS(Number(e.target.value)), setKind("slide"))}>
          {slides.map((t, i) => (
            <option key={i} value={i}>
              {t}
            </option>
          ))}
        </select>
        <label className="sheet-check">
          <input type="radio" checked={kind === "none"} onChange={() => setKind("none")} />링크 없애기
        </label>
      </div>
    </Dialog>
  );
}

function FindDialog({ replace, onFind, onReplace, onClose }: { replace: boolean; onFind: (q: string, cs: boolean) => boolean; onReplace: (q: string, to: string, cs: boolean) => void; onClose: () => void }) {
  const [q, setQ] = useState("");
  const [to, setTo] = useState("");
  const [cs, setCs] = useState(false);
  const [miss, setMiss] = useState(false);
  return (
    <Dialog title={replace ? "바꾸기" : "찾기"} onClose={onClose} onOk={() => setMiss(!onFind(q, cs))} okLabel="다음 찾기" extra={replace ? <button onClick={() => onReplace(q, to, cs)}>모두 바꾸기</button> : undefined}>
      <div className="sheet-form">
        <label>
          찾을 내용 <input autoFocus value={q} onChange={(e) => (setQ(e.target.value), setMiss(false))} />
        </label>
        {replace && (
          <label>
            바꿀 내용 <input value={to} onChange={(e) => setTo(e.target.value)} />
          </label>
        )}
        <label className="sheet-check">
          <input type="checkbox" checked={cs} onChange={(e) => setCs(e.target.checked)} />
          대/소문자 구분
        </label>
        {miss && <span className="sheet-dialog__hint">찾는 내용이 없습니다.</span>}
      </div>
    </Dialog>
  );
}

function PropsDialog({ pkg, apply: run, onOk, onClose }: { pkg: Pkg; apply: (f: () => void) => void; onOk: () => void; onClose: () => void }) {
  const core = pkg.xml("docProps/core.xml");
  const get = (n: string) => (core ? (kid(core.root, n)?.children.join("") ?? "") : "");
  const [v, setV] = useState({ title: get("dc:title"), creator: get("dc:creator"), subject: get("dc:subject"), keywords: get("cp:keywords") });
  const apply = () => {
    if (core) run(() => {
      for (const [k, name] of [["title", "dc:title"], ["creator", "dc:creator"], ["subject", "dc:subject"], ["keywords", "cp:keywords"]] as const) {
        let n = kid(core.root, name);
        if (!n) {
          n = { name, attrs: {}, children: [] };
          core.root.children.push(n);
        }
        n.children = v[k] ? [v[k]] : [];
      }
      pkg.touch("docProps/core.xml");
    });
    onOk();
  };
  return (
    <Dialog title="문서 속성" onClose={onClose} onOk={apply}>
      <div className="sheet-form">
        {(
          [
            ["title", "제목"],
            ["creator", "만든 이"],
            ["subject", "주제"],
            ["keywords", "키워드"],
          ] as const
        ).map(([k, l]) => (
          <label key={k}>
            {l} <input value={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.value })} />
          </label>
        ))}
        {!core && <span className="sheet-dialog__hint">이 파일에는 속성 파트가 없습니다.</span>}
      </div>
    </Dialog>
  );
}

export { xpath, kids };
