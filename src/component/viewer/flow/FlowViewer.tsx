import { CSSProperties, ReactNode, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { FileType2, Printer, Search, ZoomIn } from "lucide-react";
import { useLoaded } from "../../../hooks/useLoaded";
import { formatNumber } from "../../../lib/format";
import { withImageUrls } from "../../../lib/imageUrl";
import { withListMarkers } from "./lists";
import { convertDocument, pickExportPath, pickSavePath, saveDocxDocument, saveHwpDocument, saveHwpxDocument } from "../../../api/document";
import { hwpOrigin, modernName } from "../../../api/legacy";
import { ask, message } from "@tauri-apps/plugin-dialog";
import PrintRoot from "../../convert/PrintRoot";
import { DocumentInfo } from "../../../types/document";
import { Columns, FlowDocument, HeaderFooter, Inline, PageNumber as PageNumberSpec, Paragraph, Section, Table } from "../../../types/flow";
import { formatNumberShape } from "../../../lib/numberShape";
import ViewerShell, { Segmented, ViewerError, ViewerLoading } from "../ViewerShell";
import { FlowParagraph } from "./FlowBlocks";
import { FlowContext, NoteNumberContext, PageNumberContext, TotalPagesContext } from "./context";
import { Footnote, separator, splitColumnRegions, withNotes } from "./notes";
import { Floating, FlowPageShapes, isPageAnchored, pageZones } from "./FlowShape";
import { MasterLayer, mastersFor, PageBorderLayer } from "./FlowDecor";
import { balanceColumns, BlockMeasure, isContinuation, maxChunkHeight, NoteMeasure, PagePlan, PageSlice, paginateFrom, rowReach } from "./paginate";
import { borderCss, charCss, px } from "./style";
import EditorLayer from "./edit/EditorLayer";
import EditRibbon from "./edit/EditRibbon";
import FindBar from "./edit/FindBar";
import { useEditor } from "./edit/useEditor";

type Zoom = "75" | "100" | "125" | "150";

interface Props {
  doc: DocumentInfo;
  load: (path: string) => Promise<FlowDocument>;
  onStatus: (details: string[]) => void;
  onModified?: (modified: boolean) => void;
  onReopen?: (path: string) => void;
}

/** 워드프로세서 문서(HWPX · HWP)를 쪽 단위로 그리고 고친다. */
export default function FlowViewer({ doc, load, onStatus, onModified, onReopen }: Props) {
  const state = useLoaded(load, doc.path);
  if (state.status === "loading") return <ViewerLoading />;
  if (state.status === "error") return <ViewerError message={state.message} />;
  return <FlowEditorView info={doc} initial={state.value} onStatus={onStatus} onModified={onModified} onReopen={onReopen} />;
}

type Prepared = ReturnType<typeof withNotes>;

/** 그릴 문서: 그림 주소 · 목록 기호 · 각주를 붙이고 다단 구역을 나눈다 */
const prepare = (doc: FlowDocument): Prepared => splitColumnRegions(withNotes(withListMarkers(withImageUrls(doc)), splitTable));

/** 문단 객체 → 편집 경로. 문서 끝에 붙인 미주 · 나눠 그린 구역의 문단은 원래 경로(구분선은 없음) */
function pathOf(prepared: Prepared, s: number, index: number): string | undefined {
  const p = prepared.doc.sections[s]?.paragraphs[index];
  if (p && prepared.appended.has(p)) return prepared.appended.get(p) ?? undefined;
  return `${s}:${index}`;
}

/** 그리는 구역 번호 → 원래 구역 번호 (머리말 · 꼬리말 경로) */
const realSection = (prepared: Prepared, s: number) => prepared.regions?.[s]?.section ?? s;

/** 원래 (구역, 문단) → 그리는 (구역, 문단) */
function displayOf(prepared: Prepared, s: number, p: number): [number, number] {
  const regions = prepared.regions;
  if (!regions) return [s, p];
  let found: [number, number] = [s, p];
  regions.forEach((r, d) => {
    if (r.section === s && r.start <= p) found = [d, p - r.start];
  });
  return found;
}

function FlowEditorView({
  info,
  initial,
  onStatus,
  onModified,
  onReopen,
}: {
  info: DocumentInfo;
  initial: FlowDocument;
  onStatus: Props["onStatus"];
  onModified?: Props["onModified"];
  onReopen?: Props["onReopen"];
}) {
  const editor = useEditor(initial);
  // 저장하지 않은 고침이 있는지 앱에 알린다 (다른 문서를 열거나 창을 닫을 때 묻는다)
  useEffect(() => {
    onModified?.(editor.modified);
  }, [editor.modified, onModified]);
  useEffect(() => () => onModified?.(false), [onModified]);
  const [zoom, setZoom] = useState<Zoom>("100");
  const [notice, setNotice] = useState<string | null>(null);
  const pagesRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  // 배포용 문서는 한글처럼 보기만 한다 (커서 · 찾기는 된다)
  const editable = !initial.copyProtected;
  const [find, setFind] = useState<{ replace: boolean } | null>(null);
  const [printing, setPrinting] = useState<{ pdf?: string } | null>(null);
  const startPrint = useCallback(() => {
    setNotice("인쇄할 쪽을 준비하는 중…");
    setPrinting({});
  }, []);
  const exportPdf = useCallback(async () => {
    const path = await pickExportPath(info.path || info.name, "pdf", "PDF 문서");
    if (!path) return;
    setNotice("PDF로 저장하는 중…");
    setPrinting({ pdf: path });
  }, [info.path, info.name]);
  const endPrint = useCallback(
    (error?: string) => {
      setPrinting(null);
      setNotice(error ? `PDF로 저장하지 못했어요: ${error}` : printing?.pdf ? "PDF로 저장했어요" : null);
    },
    [printing],
  );

  // 미주를 문서 끝 문단으로 이어 붙이고 각주는 구역마다 모은 문서. 쪽 배치 · 그리기 모두 이것을 쓴다.
  const prepared = useMemo(() => prepare(editor.view.doc), [editor.view.doc]);

  // 쪽 배치: plans[구역][쪽][단]. 숨겨 둔 영역에 그려서 높이를 잰 뒤 정한다.
  // 고친 뒤에는 잴 때까지 이전 배치를 (넣고 지운 문단 수만큼 밀어서) 그대로 쓰고, 입력이 멈추면 다시 잰다.
  // starts[구역]: 앞 구역 마지막 쪽에 이어 시작한 높이(px, 0이면 새 쪽에서)
  const [layout, setLayout] = useState<{ plans: PagePlan[][][]; forDoc: FlowDocument; starts: number[] } | null>(null);
  const [measuring, setMeasuring] = useState<Prepared | null>(prepared);
  // 문단마다 잰 높이 (고친 문단만 다시 잰다)
  const measureCache = useRef<MeasureCache>(new WeakMap());
  useEffect(() => {
    if (!layout || layout.forDoc === prepared.doc) return;
    const t = window.setTimeout(() => setMeasuring(prepared), 150);
    return () => window.clearTimeout(t);
  }, [prepared, layout]);
  const onMeasured = useCallback((plans: PagePlan[][][], forDoc: FlowDocument, starts: number[]) => {
    setLayout({ plans, forDoc, starts });
    setMeasuring((m) => (m?.doc === forDoc ? null : m));
  }, []);

  const plans = useMemo(() => (layout ? shiftPlans(layout.plans, layout.forDoc, prepared.doc) : null), [layout, prepared]);
  const pages = useMemo(() => (plans ? pageInfos(prepared.doc, plans, layout?.starts ?? []) : []), [prepared, plans, layout]);

  useEffect(() => {
    if (plans) onStatus([`${formatNumber(pages.length)}쪽`, `${zoom}%`, ...(editor.modified ? ["고침"] : [])]);
  }, [plans, pages, zoom, onStatus, editor.modified]);

  // 처음 열면 문서 맨 앞에 커서
  const { setSelection } = editor;
  const ready = plans != null;
  useEffect(() => {
    if (!ready) return;
    setSelection({ anchor: { path: "0:0", offset: 0 }, focus: { path: "0:0", offset: 0 } });
    inputRef.current?.focus({ preventScroll: true });
  }, [ready, setSelection]);

  // Ctrl+F 찾기 · Ctrl+H 찾아 바꾸기 · Ctrl+P 인쇄
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === "f" || k === "h") {
        e.preventDefault();
        setFind({ replace: k === "h" && editable });
      } else if (e.code === "KeyP" && !e.shiftKey) {
        e.preventDefault();
        if (ready && !printing) startPrint();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [editable, ready, startPrint, printing]);

  // 문단이 놓인 쪽을 화면으로 가져온다 (멀리 있어 아직 그리지 않은 쪽도 그리게)
  const pagesInfo = useRef(pages);
  pagesInfo.current = pages;
  const preparedRef = useRef(prepared);
  preparedRef.current = prepared;
  const reveal = useCallback((path: string) => {
    const [s, p] = displayOf(preparedRef.current, ...(path.split("/")[0].split(":").map(Number) as [number, number]));
    const has = (section: number, columns: PagePlan[]) => section === s && columns.flat().some((slice) => slice.paragraph === p);
    const index = pagesInfo.current.findIndex((pg) => has(pg.section, pg.columns) || (pg.more ?? []).some((r) => has(r.section, r.columns)));
    const slot = pagesRef.current?.children[index] as HTMLElement | undefined;
    if (!slot) return;
    const box = slot.getBoundingClientRect();
    const view = slot.closest(".viewer__body")?.getBoundingClientRect();
    if (!view || box.bottom < view.top || box.top > view.bottom) slot.scrollIntoView({ block: "center" });
  }, []);

  useEffect(() => {
    if (!notice || notice.endsWith("…")) return;
    const t = window.setTimeout(() => setNotice(null), 3500);
    return () => window.clearTimeout(t);
  }, [notice]);

  const writeTo = useCallback(
    async (path: string) => {
      if (editor.doc.source == null) {
        setNotice("이 문서는 저장할 수 없어요. (배포용 문서)");
        return false;
      }
      // 문서 암호를 풀어 연 HWP 는 암호 없이 저장된다 (암호를 다시 거는 기능은 없다) — 먼저 묻는다
      if (hwpOrigin(info.path)?.encrypted && !(await ask("이 문서는 암호를 풀어 열었어요.\n저장하면 암호 없이 저장됩니다. 계속할까요?", { title: "omnidoc", kind: "warning", okLabel: "암호 없이 저장", cancelLabel: "취소" }))) return false;
      setNotice("저장하는 중…");
      try {
        // 한글 97 (HWP 3.0) 은 HWPX 로 바꿔 열었으므로 HWPX 로 쓴다
        if (info.format === "hwp" && hwpOrigin(info.path)?.hwp3) await saveHwpxDocument(editor.doc, path);
        else if (info.format === "hwp") await saveHwpDocument(editor.doc, path);
        // Word 97-2003 (.doc) 은 DOCX 로 바꿔 열었으므로 DOCX 로 쓴다
        else if (info.format === "docx" || info.format === "doc") await saveDocxDocument(editor.doc, path);
        else await saveHwpxDocument(editor.doc, path);
        editor.markSaved();
        setNotice("저장했어요");
        return true;
      } catch (e) {
        setNotice(`저장하지 못했어요: ${String(e)}`);
        return false;
      }
    },
    [info, editor],
  );
  // 다른 이름으로 저장: 같은 형식으로 새 파일에 쓰고, 그 파일로 다시 연다 (옛 .doc 는 .docx 로)
  const hwp3 = info.format === "hwp" && !!hwpOrigin(info.path)?.hwp3;
  const saveAs = useCallback(async () => {
    const target = info.format === "doc" ? "docx" : hwp3 ? "hwpx" : info.format;
    // 한글 ↔ Word · HWP ↔ HWPX: 파일 형식 목록에서 고르면 그 형식으로 바꿔 저장한다 (배포용 문서는 바꾸지 않는다)
    const path = await pickSavePath(hwp3 ? info.path.replace(/\.hwp$/i, ".hwpx") : modernName(info.path), target, editable ? ["hwp", "hwpx", "docx"] : []);
    if (!path) return;
    const ext = path.split(".").pop()?.toLowerCase();
    if (ext && ext !== target && isFlowTarget(ext)) {
      setNotice("다른 형식으로 바꾸는 중…");
      try {
        const notes = await convertDocument(editor.doc, ext, path);
        setNotice("다른 형식으로 저장했어요");
        if (notes.length) void message(`바꾸면서 달라진 것이 있어요.\n\n${notes.map((n) => `· ${n}`).join("\n")}`, { title: "omnidoc", kind: "info" });
      } catch (e) {
        setNotice(`저장하지 못했어요: ${String(e)}`);
      }
      return;
    }
    if ((await writeTo(path)) && path !== info.path) onReopen?.(path);
  }, [info, writeTo, onReopen, hwp3, editable, editor.doc]);
  // 옛 형식 (.doc · 한글 97) 은 그 자리에 쓸 수 없어 저장할 곳 (.docx · .hwpx) 을 고른다
  const save = useCallback(() => (info.format === "doc" || hwp3 ? saveAs() : writeTo(info.path)), [writeTo, saveAs, info.path, info.format, hwp3]);

  const flow = prepared.doc;
  const scale = Number(zoom) / 100;
  return (
    <FlowContext.Provider value={flow}>
      <NoteNumberContext.Provider value={prepared.numbers}>
      <TotalPagesContext.Provider value={Math.max(1, pages.length)}>
        {measuring && <FlowMeasure prepared={measuring} cache={measureCache.current} onMeasured={onMeasured} />}
        {!plans && <ViewerLoading />}
        {plans && (
          <ViewerShell
            bar={
              <>
                {editable && (
                  <EditRibbon editor={editor} onSave={save} onSaveAs={saveAs} refocus={() => inputRef.current?.focus({ preventScroll: true })} />
                )}
                <button className="ribbon__tool" title="찾기 (Ctrl+F)" aria-label="찾기" onClick={() => setFind({ replace: false })}>
                  <Search size={16} />
                </button>
                <button className="ribbon__tool" title="인쇄 (Ctrl+P)" aria-label="인쇄" disabled={!!printing} onClick={startPrint}>
                  <Printer size={16} />
                </button>
                <button className="ribbon__tool ribbon__tool--label" title="PDF로 저장" disabled={!!printing} onClick={exportPdf}>
                  <FileType2 size={16} />
                  PDF로 저장
                </button>
                {notice && <span className="viewer__bar-note">{notice}</span>}
                {flow.copyProtected && <span className="viewer__bar-note">배포용 문서 · 보기 전용 · 복사 제한</span>}
                <span className="viewer__bar-spacer" />
                <ZoomIn size={16} className="viewer__bar-icon" />
                <Segmented<Zoom>
                  value={zoom}
                  onChange={setZoom}
                  options={(["75", "100", "125", "150"] as Zoom[]).map((z) => ({ value: z, label: `${z}%` }))}
                />
              </>
            }
          >
            {find && (
              <div className="findbar-anchor">
                <FindBar
                  editor={editor}
                  replace={find.replace}
                  readOnly={!editable}
                  reveal={reveal}
                  onClose={() => {
                    setFind(null);
                    inputRef.current?.focus({ preventScroll: true });
                  }}
                />
              </div>
            )}
            {/* CSS zoom은 배율에 따라 줄바꿈이 달라져 잰 쪽 배치가 어긋난다. 그래서 다 그린 뒤
                transform으로 키우고 줄이며, 바깥 상자 크기를 배율에 맞춰 스크롤 범위를 맞춘다. */}
            <div className="flow-zoom" style={zoomBox(flow, pages, scale)}>
              <div
                ref={pagesRef}
                className={`flow-pages${flow.copyProtected ? " is-protected" : ""}${editable ? " is-editable" : ""}`}
                style={{ transform: `scale(${scale})` }}
                onCopy={flow.copyProtected ? (e) => e.preventDefault() : undefined}
              >
                {pages.map((info) => {
                  const section = flow.sections[info.section];
                  return (
                    <LazyPage key={`${info.section}-${info.index}`} width={px(section.page.width)} height={px(section.page.height)}>
                      {() => <FlowPage section={section} footnotes={prepared.footnotes[info.section]} info={info} prepared={prepared} />}
                    </LazyPage>
                  );
                })}
                <EditorLayer
                  editor={editor}
                  pagesRef={pagesRef}
                  scale={scale}
                  inputRef={inputRef}
                  onSave={save}
                  onSaveAs={saveAs}
                  copyProtected={flow.copyProtected}
                  readOnly={!editable}
                />
              </div>
            </div>
          </ViewerShell>
        )}
        {plans && printing && <PrintPages prepared={prepared} pages={pages} pdfPath={printing.pdf} onDone={endPrint} />}
      </TotalPagesContext.Provider>
      </NoteNumberContext.Provider>
    </FlowContext.Provider>
  );
}

/**
 * 고친 문서에 이전 쪽 배치를 맞춘다: 문단을 넣거나 지운 구역은 그 자리 뒤 문단 번호를 밀고,
 * 새 문단은 바로 앞 문단 다음에 둔다. (정확한 배치는 곧 다시 재서 바꾼다)
 */
function shiftPlans(plans: PagePlan[][][], oldDoc: FlowDocument, newDoc: FlowDocument): PagePlan[][][] {
  if (oldDoc === newDoc) return plans;
  return plans.map((pagesOf, s) => {
    const before = oldDoc.sections[s]?.paragraphs ?? [];
    const after = newDoc.sections[s]?.paragraphs ?? [];
    const delta = after.length - before.length;
    if (delta === 0) return pagesOf;
    // 앞쪽 · 뒤쪽에서 같은 문단(객체)을 세어 바뀐 구간 [k, oldEnd) → [k, newEnd)를 찾는다
    let k = 0;
    while (k < before.length && k < after.length && before[k] === after[k]) k++;
    let tail = 0;
    while (tail < before.length - k && tail < after.length - k && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail++;
    const oldEnd = before.length - tail;
    const newEnd = after.length - tail;
    const map = (i: number): number | null => {
      if (i < k) return i;
      if (i >= oldEnd) return i + delta;
      return k + (i - k) < newEnd ? i : null;
    };
    const out = pagesOf.map((cols) =>
      cols.map((plan) =>
        plan.flatMap((slice) => {
          const j = map(slice.paragraph);
          return j == null || j >= after.length ? [] : [{ ...slice, paragraph: j }];
        }),
      ),
    );
    // 바뀐 구간에 새로 생긴 문단들은 그 앞 문단의 마지막 조각 뒤에 끼운다
    const firstNew = k + (oldEnd - k);
    if (newEnd > firstNew) {
      const added = Array.from({ length: newEnd - firstNew }, (_, n) => ({ paragraph: firstNew + n }));
      const anchor = firstNew - 1;
      for (let pg = out.length - 1; pg >= 0; pg--) {
        for (let c = out[pg].length - 1; c >= 0; c--) {
          const plan = out[pg][c];
          const at = plan.map((x) => x.paragraph).lastIndexOf(anchor);
          if (at < 0) continue;
          out[pg][c] = [...plan.slice(0, at + 1), ...added, ...plan.slice(at + 1)];
          return out;
        }
      }
      // 앞 문단이 없으면(구역 첫 문단) 첫 쪽 앞에
      if (out[0]?.[0]) out[0][0] = [...added, ...out[0][0]];
    }
    return out;
  });
}

const PAGE_GAP = 24;

/** HWPUNIT(1/7200인치) → mm */
const mm = (hwpunit: number) => ((hwpunit / 7200) * 25.4).toFixed(2);

/** 한글 · Word 로 바꿔 쓸 수 있는 형식 */
const isFlowTarget = (ext: string): ext is "hwp" | "hwpx" | "docx" => ext === "hwp" || ext === "hwpx" || ext === "docx";

/**
 * 인쇄 · PDF: 모든 쪽을 화면 밖에 문서 용지 크기 그대로 한 장씩 그려 찍는다.
 * 화면의 배율 · 편집 표시와 상관없다.
 */
function PrintPages({ prepared, pages, pdfPath, onDone }: { prepared: Prepared; pages: PageInfo[]; pdfPath?: string; onDone: (error?: string) => void }) {
  const flow = prepared.doc;
  // 용지 크기마다 이름 붙은 쪽 규칙 (구역마다 용지가 다를 수 있다)
  const sizes = useMemo(() => [...new Set(flow.sections.map((s) => `${s.page.width}x${s.page.height}`))], [flow]);
  const papers = sizes.map((key, i) => {
    const [w, h] = key.split("x").map(Number);
    return { name: `omnidoc${i}`, width: `${mm(w)}mm`, height: `${mm(h)}mm` };
  });
  return (
    <PrintRoot papers={papers} pdfPath={pdfPath} onDone={onDone}>
      {pages.map((info) => {
        const section = flow.sections[info.section];
        const { width, height } = section.page;
        return (
          // 반올림으로 다음 장에 빈 쪽이 생기지 않게 한 줄(1px)만큼 덜어 낸다 (아래 여백 부분)
          <div key={`${info.section}-${info.index}`} className="print-page" style={{ page: `omnidoc${sizes.indexOf(`${width}x${height}`)}`, width: px(width), height: px(height) - 1 } as CSSProperties}>
            <FlowPage section={section} footnotes={prepared.footnotes[info.section]} info={info} prepared={prepared} />
          </div>
        );
      })}
    </PrintRoot>
  );
}

/** 편집기를 열지 않고 문서를 PDF 로 (여러 파일 변환): 쪽을 나눈 뒤 바로 찍는다 */
export function FlowPdfJob({ doc, pdfPath, onDone }: { doc: FlowDocument; pdfPath: string; onDone: (error?: string) => void }) {
  const prepared = useMemo(() => prepare(doc), [doc]);
  const [pages, setPages] = useState<PageInfo[] | null>(null);
  const cache = useRef<MeasureCache>(new WeakMap());
  const onMeasured = useCallback((plans: PagePlan[][][], forDoc: FlowDocument, starts: number[]) => setPages(pageInfos(forDoc, plans, starts)), []);
  return (
    <FlowContext.Provider value={prepared.doc}>
      <NoteNumberContext.Provider value={prepared.numbers}>
        <TotalPagesContext.Provider value={Math.max(1, pages?.length ?? 1)}>
          {pages ? <PrintPages prepared={prepared} pages={pages} pdfPath={pdfPath} onDone={onDone} /> : <FlowMeasure prepared={prepared} cache={cache.current} onMeasured={onMeasured} />}
        </TotalPagesContext.Provider>
      </NoteNumberContext.Provider>
    </FlowContext.Provider>
  );
}

/**
 * 화면 근처에 온 쪽만 그리고, 멀리 있는 쪽은 같은 크기의 빈 종이로 둔다.
 * 수백 쪽 문서도 처음 열 때와 스크롤할 때 가볍게 그리기 위해서다. (쪽 배치는 이미 재 두었다)
 */
function LazyPage({ width, height, children }: { width: number; height: number; children: () => ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    // 스크롤 영역 기준으로 위아래 몇 쪽 앞까지 미리 그린다
    const observer = new IntersectionObserver(([entry]) => setNear(entry.isIntersecting), {
      root: el.closest(".viewer__body"),
      rootMargin: "1500px 0px",
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return (
    <div ref={ref} style={{ width, height, flex: "none" }}>
      {near ? children() : <div className="flow-page" style={{ width, height }} />}
    </div>
  );
}

/** 배율을 적용한 뒤의 전체 쪽 묶음 크기 */
function zoomBox(doc: FlowDocument, pages: PageInfo[], scale: number): CSSProperties {
  let width = 0;
  let height = 0;
  const count = pages.length;
  for (const info of pages) {
    const page = doc.sections[info.section].page;
    width = Math.max(width, px(page.width));
    height += px(page.height);
  }
  height += PAGE_GAP * Math.max(0, count - 1);
  return { width: width * scale, height: height * scale };
}

// ───────── 쪽 ─────────

interface PageInfo {
  section: number;
  index: number;
  /** 단마다 배치 (단이 하나면 길이 1) */
  columns: PagePlan[];
  /** 쪽에 찍을 번호 (새 번호로 시작하면 다시 센다) */
  number: number;
  /** 구역의 마지막 쪽 */
  last: boolean;
  hide: { header: boolean; footer: boolean; pageNumber: boolean };
  /** 같은 쪽에 이어서 놓인 다음 구역들 (위에서부터 top px 자리에) */
  more?: { section: number; columns: PagePlan[]; top: number }[];
}

/** 쪽마다 번호 · 감추기를 정한다. 문단의 새 번호 · 감추기 표시는 그 문단이 놓인 쪽에 적용된다. */
function pageInfos(doc: FlowDocument, plans: PagePlan[][][], starts: number[]): PageInfo[] {
  const out: PageInfo[] = [];
  let number = 0;
  doc.sections.forEach((section, s) => {
    plans[s].forEach((columns, index) => {
      // 앞 구역 마지막 쪽에 이어 시작한 첫 쪽은 그 쪽에 얹는다
      const start = starts[s] ?? 0;
      if (index === 0 && start > 0 && out.length > 0) {
        const prev = out[out.length - 1];
        prev.more = [...(prev.more ?? []), { section: s, columns, top: start }];
        return;
      }
      number += 1;
      const hide = { header: false, footer: false, pageNumber: false };
      for (const slice of columns.flat()) {
        if (isContinuation(slice)) continue;
        const p = section.paragraphs[slice.paragraph];
        if (p.pageNumberReset != null) number = p.pageNumberReset;
        if (p.hide) {
          hide.header ||= p.hide.header;
          hide.footer ||= p.hide.footer;
          hide.pageNumber ||= p.hide.pageNumber;
        }
      }
      out.push({ section: s, index, columns, number, hide, last: index === plans[s].length - 1 });
    });
  });
  return out;
}

function bodyBox(section: Section) {
  const { width, height, margin } = section.page;
  const bodyWidth = px(width - margin.left - margin.right);
  const columns = section.columns;
  return {
    width: bodyWidth,
    // 한글은 머리말 · 꼬리말 영역이 위 · 아래 여백 안쪽에 따로 있다
    height: px(height - margin.top - margin.header - margin.bottom - margin.footer),
    /** 단 하나의 너비 (다단이 아니면 본문 너비) */
    columnWidth: columns ? (bodyWidth - px(columns.gap) * (columns.count - 1)) / columns.count : bodyWidth,
    columnCount: columns?.count ?? 1,
  };
}

/** 구역 첫 쪽용(Word) · 짝수 · 홀수 쪽용이 있으면 그것을, 없으면 양쪽용 */
function pickFor(list: HeaderFooter[] | undefined, number: number, first = false): HeaderFooter | undefined {
  const parity = number % 2 === 0 ? "even" : "odd";
  if (first) {
    const f = list?.find((h) => h.apply === "first");
    if (f) return f;
  }
  return list?.find((h) => h.apply === parity) ?? list?.find((h) => h.apply === "both");
}

function FlowPage({ section, footnotes, info, prepared }: { section: Section; footnotes: Footnote[]; info: PageInfo; prepared: Prepared }) {
  const { width, height, margin } = section.page;
  // 구역 첫 쪽 감추기
  const first = info.index === 0 ? section.decor?.first : undefined;
  const header = info.hide.header || first?.header ? undefined : pickFor(section.headers, info.number, info.index === 0);
  const footer = info.hide.footer || first?.footer ? undefined : pickFor(section.footers, info.number, info.index === 0);
  const pageNumber = info.hide.pageNumber || first?.pageNumber ? null : section.pageNumber;
  const masters = mastersFor(section, info);
  const anchored = pageShapes(prepared, info.section, info.columns.flat());
  const bodyWidth = bodyBox(section).width;

  const headerBox: CSSProperties = { left: px(margin.left), top: px(margin.top), width: bodyWidth, height: px(margin.header) };
  const footerBox: CSSProperties = {
    left: px(margin.left),
    top: px(height - margin.bottom - margin.footer),
    width: bodyWidth,
    height: px(margin.footer),
  };
  const numberAtTop = pageNumber ? pageNumber.position.startsWith("top") || pageNumber.position.endsWith("Top") : false;

  return (
    <PageNumberContext.Provider value={info.number}>
      <section
        className="flow-page"
        aria-label={`${info.number}쪽`}
        style={{
          width: px(width),
          height: px(height),
          padding: `${px(margin.top + margin.header)}px ${px(margin.right)}px ${px(margin.bottom + margin.footer)}px ${px(margin.left)}px`,
        }}
      >
        {section.columns ? (
          // 다단: 단마다 따로 잰 배치를 나란히 놓는다
          <div className="flow-columns" style={{ columnGap: px(section.columns.gap), height: bodyBox(section).height }}>
            <ColumnRules columns={section.columns} columnWidth={bodyBox(section).columnWidth} />
            {info.columns.map((plan, c) => (
              <div key={c} className="flow-column" style={{ width: bodyBox(section).columnWidth, position: "relative" }}>
                {plan.map((slice, i) => (
                  <PlacedParagraph key={i} slice={slice} join={joinOf(prepared.doc, section, plan, i)} width={bodyBox(section).columnWidth} paragraph={sliceParagraph(section.paragraphs[slice.paragraph], slice)} path={pathOf(prepared, info.section, slice.paragraph)} />
                ))}
                <PageFootnotes section={section} footnotes={footnotes} plan={plan} style={{ left: 0, right: 0, bottom: 0 }} />
              </div>
            ))}
          </div>
        ) : (
          <>
            {info.columns[0].map((slice, i) => (
              <PlacedParagraph key={i} slice={slice} join={joinOf(prepared.doc, section, info.columns[0], i)} width={bodyBox(section).columnWidth} paragraph={sliceParagraph(section.paragraphs[slice.paragraph], slice)} path={pathOf(prepared, info.section, slice.paragraph)} />
            ))}
            <PageFootnotes
              section={section}
              footnotes={footnotes}
              plan={info.columns[0]}
              style={{ left: px(margin.left), width: bodyWidth, bottom: px(margin.bottom + margin.footer) }}
            />
          </>
        )}
        {(info.more ?? []).map((region, k) => (
          <ContinuedRegion key={k} prepared={prepared} region={region} page={section.page} />
        ))}
        <FlowPageShapes page={section.page} shapes={anchored.items} paths={anchored.paths} />
        {/* 쪽 테두리/배경 · 바탕쪽은 본문 뒤에 깔린다 (쪽 첫 문단 규칙(:first-child)을 깨지 않게 본문 다음에 둔다) */}
        <PageBorderLayer section={section} at={info} />
        <MasterLayer section={section} masters={masters} />
        {header && (
          <div className={`flow-page__header flow-page__band--${header.vAlign ?? "top"}`} style={headerBox}>
            {header.paragraphs.map((p, i) => (
              <FlowParagraph key={i} paragraph={p} path={`${realSection(prepared, info.section)}.h${section.headers.indexOf(header)}:${i}`} />
            ))}
          </div>
        )}
        {footer && (
          <div className={`flow-page__footer flow-page__band--${footer.vAlign ?? "bottom"}`} style={footerBox}>
            {footer.paragraphs.map((p, i) => (
              <FlowParagraph key={i} paragraph={p} path={`${realSection(prepared, info.section)}.f${section.footers.indexOf(footer)}:${i}`} />
            ))}
          </div>
        )}
        {pageNumber && <FlowPageNumber spec={pageNumber} number={info.number} box={numberAtTop ? headerBox : footerBox} />}
        {!section.pageNumber && <span className="flow-page__label">{info.number}</span>}
      </section>
    </PageNumberContext.Provider>
  );
}

/** 단 구분선: 단 사이 간격 가운데에 세로선 */
function ColumnRules({ columns, columnWidth }: { columns: Columns; columnWidth: number }) {
  if (!columns.line) return null;
  const border = borderCss(columns.line);
  return (
    <>
      {Array.from({ length: columns.count - 1 }, (_, i) => (
        <div key={i} className="flow-column-rule" style={{ left: (i + 1) * columnWidth + (i + 0.5) * px(columns.gap), borderLeft: border }} />
      ))}
    </>
  );
}

/** 앞 구역에 이어 같은 쪽 아래쪽에 놓인 구역 (다단이면 단을 나란히) */
function ContinuedRegion({ prepared, region, page }: { prepared: Prepared; region: { section: number; columns: PagePlan[]; top: number }; page: Section["page"] }) {
  const section = prepared.doc.sections[region.section];
  const box = bodyBox(section);
  const m = page.margin;
  const anchored = pageShapes(prepared, region.section, region.columns.flat());
  const style: CSSProperties = { position: "absolute", left: px(m.left), top: px(m.top + m.header) + region.top, width: box.width };
  return (
    <>
      <div className="flow-region" style={style}>
        {section.columns ? (
          <div className="flow-columns" style={{ columnGap: px(section.columns.gap) }}>
            <ColumnRules columns={section.columns} columnWidth={box.columnWidth} />
            {region.columns.map((plan, c) => (
              <div key={c} className="flow-column" style={{ width: box.columnWidth, position: "relative" }}>
                {plan.map((slice, i) => (
                  <PlacedParagraph key={i} slice={slice} join={joinOf(prepared.doc, section, plan, i)} width={box.columnWidth} paragraph={sliceParagraph(section.paragraphs[slice.paragraph], slice)} path={pathOf(prepared, region.section, slice.paragraph)} />
                ))}
              </div>
            ))}
          </div>
        ) : (
          (region.columns[0] ?? []).map((slice, i) => (
            <PlacedParagraph key={i} slice={slice} join={joinOf(prepared.doc, section, region.columns[0], i)} width={box.columnWidth} paragraph={sliceParagraph(section.paragraphs[slice.paragraph], slice)} path={pathOf(prepared, region.section, slice.paragraph)} />
          ))
        )}
      </div>
      <FlowPageShapes page={section.page} shapes={anchored.items} paths={anchored.paths} />
    </>
  );
}

/** 같은 단 안 이웃 문단과 문단 테두리가 이어지나 (같은 테두리 · 둘 다 잇기) */
function joinOf(doc: FlowDocument, section: Section, plan: PagePlan, i: number): { top: boolean; bottom: boolean } | undefined {
  const styleAt = (k: number) => {
    const slice = plan[k];
    const p = slice ? section.paragraphs[slice.paragraph] : undefined;
    return p ? doc.paraStyles[p.style] : undefined;
  };
  const me = styleAt(i);
  if (!me?.borderConnect || me.borderFill == null) return undefined;
  const same = (k: number) => {
    const o = styleAt(k);
    return !!o?.borderConnect && o.borderFill === me.borderFill;
  };
  return { top: same(i - 1), bottom: same(i + 1) };
}

/** 쪽에 놓인 문단 하나. 쪽 기준 개체를 피해 내린 만큼 앞을 비운다. */
function PlacedParagraph({
  slice,
  paragraph,
  path,
  width,
  join,
}: {
  slice: PageSlice;
  paragraph: Paragraph;
  path?: string;
  width: number;
  join?: { top: boolean; bottom: boolean };
}) {
  const body = <FlowParagraph paragraph={paragraph} path={path} wraps={slice.wraps} bodyWidth={width} join={join} />;
  if (!slice.gap) return body;
  return (
    <>
      <div className="flow-gap" aria-hidden style={{ height: slice.gap }} />
      {body}
    </>
  );
}

/** 이 쪽(단)에 놓인 조각들이 단 각주를 본문 아래에 구분선과 함께 그린다 */
function PageFootnotes({ section, footnotes, plan, style }: { section: Section; footnotes: Footnote[]; plan: PagePlan; style: CSSProperties }) {
  // 고친 직후 다시 재기 전의 배치는 없어진 각주를 가리킬 수 있어 있는 것만 그린다
  const notes = plan.flatMap((slice) => slice.notes ?? []).map((i) => footnotes[i]).filter((n): n is Footnote => !!n);
  if (notes.length === 0) return null;
  return (
    <div className="flow-page__footnotes" style={{ position: "absolute", ...style }}>
      <FootnoteBlock section={section} notes={notes} editable />
    </div>
  );
}

/** 구분선 + 각주 문단들. 잴 때와 그릴 때 같은 모양을 쓴다. */
/** editable이면 각주 문단에 편집 경로를 단다 (쪽 아래에 그릴 때만, 잴 때는 빼고) */
function FootnoteBlock({ section, notes, editable = false }: { section: Section; notes: Footnote[]; editable?: boolean }) {
  return (
    <>
      <div style={{ display: "flow-root" }}>
        <FlowParagraph paragraph={separator(section, notes[0]?.paragraphs[0]?.charStyle ?? 0)} />
      </div>
      {notes.map((note, i) => (
        <div key={i} style={{ display: "flow-root" }}>
          {note.paragraphs.map((p, k) => (
            <FlowParagraph key={k} paragraph={p} path={editable && note.container ? `${note.container}:${k}` : undefined} />
          ))}
        </div>
      ))}
    </>
  );
}

/** 쪽 번호. 바깥쪽 · 안쪽은 홀수 쪽이면 오른쪽 · 왼쪽, 짝수 쪽이면 반대. */
function FlowPageNumber({ spec, number, box }: { spec: PageNumberSpec; number: number; box: CSSProperties }) {
  const doc = useContext(FlowContext);
  const odd = number % 2 === 1;
  const pos = spec.position;
  const align: CSSProperties["textAlign"] = pos.endsWith("Center")
    ? "center"
    : pos.endsWith("Left")
      ? "left"
      : pos.endsWith("Right")
        ? "right"
        : pos.startsWith("outside") === odd
          ? "right"
          : "left";
  const text = [spec.prefix, formatNumberShape(number, spec.format), spec.suffix].filter(Boolean).join(" ");
  return (
    <div className="flow-page__number" style={{ ...box, textAlign: align, ...charCss(doc?.charStyles[0]) }}>
      {text}
    </div>
  );
}

/** 단 배치들을 쪽으로 묶는다. 쪽 나누기가 있는 문단으로 시작하는 단은 남은 단을 비우고 새 쪽에서 시작한다. */
function groupColumns(columns: PagePlan[], count: number, section: Section): PagePlan[][] {
  if (count <= 1) return columns.map((c) => [c]);
  const pages: PagePlan[][] = [];
  let page: PagePlan[] = [];
  for (const column of columns) {
    const first = column[0];
    const breaksPage = first && !isContinuation(first) && section.paragraphs[first.paragraph].pageBreak;
    if (breaksPage && page.length) {
      pages.push(page);
      page = [];
    }
    page.push(column);
    if (page.length === count) {
      pages.push(page);
      page = [];
    }
  }
  if (page.length) pages.push(page);
  return pages.length ? pages : [[[]]];
}

/** 이 쪽에 놓인 문단들이 가진 쪽 기준 도형. 표를 잘라 넘긴 조각에서는 다시 그리지 않는다. */
/** 쪽에 놓인 문단들에 단 쪽 기준 개체와 그 편집 경로 */
function pageShapes(prepared: Prepared, s: number, plan: PagePlan): { items: Floating[]; paths: (string | null)[] } {
  const section = prepared.doc.sections[s];
  const items: Floating[] = [];
  const paths: (string | null)[] = [];
  for (const slice of plan) {
    if (isContinuation(slice)) continue;
    const path = pathOf(prepared, s, slice.paragraph);
    section.paragraphs[slice.paragraph].inlines.forEach((inline, k) => {
      if ((inline.type === "shape" || inline.type === "equation") && isPageAnchored(inline)) {
        items.push(inline);
        paths.push(path ? `${path}/${k}` : null);
      }
    });
  }
  return { items, paths };
}

/**
 * 쪽 경계에서 행 단위로 자를 표: 문단의 마지막 표. 그 앞 내용(글 · 다른 표)은 첫 조각에,
 * 뒤 내용은 마지막 조각에 붙인다.
 */
function splitTable(p: Paragraph): Table | null {
  for (let k = p.inlines.length - 1; k >= 0; k--) {
    const inline = p.inlines[k];
    if (inline.type === "table") return inline;
  }
  return null;
}

/** 문단 안 표 중 n번째 (글자처럼 놓인 표만 문단 바로 아래에 있다) */
function tableIndex(p: Paragraph, table: Table): number {
  return p.inlines.filter((i) => i.type === "table").indexOf(table as Extract<Inline, { type: "table" }>);
}

function sliceParagraph(p: Paragraph, slice: PageSlice): Paragraph {
  const rows = slice.rows;
  const target = splitTable(p);
  if (!rows || !target) return p;
  const at = p.inlines.indexOf(target as Inline);
  const first = !isContinuation(slice);
  const last = rows.end >= target.rows.length && rows.clip?.to == null;
  return {
    ...p,
    inlines: p.inlines.flatMap((inline, k): Inline[] => {
      if (k !== at) return (k < at ? first : last) ? [inline] : [];
      if (inline.type !== "table") return [];
      const header = rows.header ? inline.rows.slice(0, inline.repeatRows) : [];
      // 캡션은 위쪽이면 첫 조각에만, 아래쪽이면 마지막 조각에만 그린다
      const side = inline.caption?.side === "bottom" ? "bottom" : "top";
      const caption = (side === "top" && first) || (side === "bottom" && last) ? inline.caption : null;
      const clip = rows.clip ? { ...rows.clip, header: header.length } : undefined;
      const rowIndex = [...header.map((_, r) => r), ...inline.rows.slice(rows.start, rows.end).map((_, r) => rows.start + r)];
      return [{ ...inline, caption, clip, rowIndex, rows: [...header, ...inline.rows.slice(rows.start, rows.end)] }];
    }),
  };
}

// ───────── 높이 재기 ─────────

/** 문단 하나를 따로 잰 값. 같은 문단(객체) · 같은 폭 · 같은 본문 높이면 다시 재지 않는다. */
interface ParaMeasure {
  /** 문단 상자 높이 (여백 뺀) */
  box: number;
  /** 위 · 아래 여백 (앞뒤 문단 여백과 겹치므로 따로 둔다) */
  mt: number;
  mb: number;
  /** 문단의 나눌 표 (첫 행 위 기준 값들) */
  table?: { top: number; rowHeights: number[]; captionBelow: number; tailInner: number; units?: [number, number][] };
}

export type MeasureCache = WeakMap<Paragraph, Map<string, ParaMeasure>>;

/** 문단 안 각주 · 미주 번호들 (번호가 바뀌면 다시 잰다). 주석이 없으면 빈 글자. */
function noteKey(p: Paragraph, numbers: Map<object, number>): string {
  let out = "";
  const visit = (q: Paragraph) => {
    for (const i of q.inlines) {
      if (i.type === "note") out += `,${numbers.get(i) ?? 0}`;
      else if (i.type === "table") i.rows.forEach((r) => r.forEach((c) => c.paragraphs.forEach(visit)));
      else if (i.type === "shape" && i.text) i.text.paragraphs.forEach(visit);
    }
  };
  visit(p);
  return out ? `#${out}` : "";
}

const cacheKey = (section: Section) => {
  const box = bodyBox(section);
  return `${box.columnWidth}:${box.height}`;
};

/**
 * 화면 밖에 문단을 그려서 높이 · 표 행 높이를 재고, 쪽 배치를 계산한다.
 * 잰 값은 문단 객체마다 기억해 두므로, 고친 뒤에는 바뀐 문단만 다시 잰다 (편집 중 큰 문서도 가볍게).
 */
function FlowMeasure({
  prepared,
  cache,
  onMeasured,
}: {
  prepared: Prepared;
  cache: MeasureCache;
  onMeasured: (plans: PagePlan[][][], forDoc: FlowDocument, starts: number[]) => void;
}) {
  const { doc, footnotes } = prepared;
  const done = useRef(onMeasured);
  done.current = onMeasured;
  const ref = useRef<HTMLDivElement>(null);
  const notesRef = useRef<HTMLDivElement>(null);
  const tables = useMemo(() => doc.sections.map((s) => s.paragraphs.map(splitTable)), [doc]);
  // 아직 재지 않은 문단 번호 (구역마다)
  const missing = useMemo(
    () =>
      doc.sections.map((section) => {
        const key = cacheKey(section);
        return section.paragraphs.flatMap((p, i) => (cache.get(p)?.has(key + noteKey(p, prepared.numbers)) ? [] : [i]));
      }),
    [doc, cache, prepared.numbers],
  );

  useLayoutEffect(() => {
    let cancelled = false;
    // 글꼴이 다 불러와진 뒤에 재야 높이가 맞는다
    document.fonts.ready.then(() => {
      const root = ref.current;
      const notesRoot = notesRef.current;
      if (cancelled || !root || !notesRoot) return;
      const started = performance.now();
      // 앞 구역 마지막 쪽에서 쓴 높이 (이어지는 구역은 그 아래에서 시작한다)
      let prevEnd = 0;
      let prevSection: Section | null = null;
      const starts: number[] = [];
      const measured = doc.sections.map((section, s) => {
        const box = bodyBox(section);
        const bodyHeight = box.height;
        const key = cacheKey(section);
        const keyOf = (p: Paragraph) => key + noteKey(p, prepared.numbers);
        // 새로 그린 문단들을 재서 기억한다
        for (const wrap of Array.from(root.children[s]?.children ?? []) as HTMLElement[]) {
          const i = Number(wrap.dataset.m);
          const para = section.paragraphs[i];
          const el = wrap.firstElementChild as HTMLElement | null;
          if (!para || !el) continue;
          const entry = measureParagraph(el, para, tables[s][i], bodyHeight);
          const byKey = cache.get(para) ?? new Map<string, ParaMeasure>();
          byKey.set(keyOf(para), entry);
          cache.set(para, byKey);
        }
        const entries = section.paragraphs.map((p) => cache.get(p)?.get(keyOf(p)) ?? { box: 0, mt: 0, mb: 0 });
        const blocks = assembleBlocks(section, tables[s], entries, footnotes[s]);
        // 이어지는 구역: 앞 구역과 용지가 같고 남은 자리가 있으면 그 쪽에 잇는다
        const samePaper = prevSection && prevSection.page.width === section.page.width && prevSection.page.height === section.page.height;
        const startY = section.continuous && samePaper && prevEnd > 0 && prevEnd < bodyHeight - 24 && !blocks[0]?.pageBreak ? prevEnd : 0;
        starts.push(startY);
        // 단 하나 높이로 채운 뒤, 다단이면 단 수만큼 묶어 한 쪽으로 만든다
        const result = paginateFrom(blocks, bodyHeight, measureNotes(notesRoot.children[s] as HTMLElement), startY > 0 ? { y: startY, columns: box.columnCount } : undefined);
        const plan = result.pages;
        const pages = groupColumns(plan, box.columnCount, section);
        // 다음 구역이 이어지면: 다단 마지막 쪽은 단 높이를 고르게, 쓴 높이를 넘긴다
        const next = doc.sections[s + 1];
        let end = result.endY;
        if (box.columnCount > 1) {
          const last = pages[pages.length - 1];
          const lastStart = pages.length === 1 ? startY : 0;
          const balanced = next?.continuous ? balanceColumns(blocks, last, box.columnCount, bodyHeight, lastStart) : null;
          if (balanced) {
            pages[pages.length - 1] = balanced.columns;
            end = lastStart + balanced.height;
          } else {
            end = bodyHeight;
          }
        }
        prevEnd = end;
        prevSection = section;
        return { blocks, bodyHeight, plan, pages };
      });
      if (import.meta.env.DEV) {
        // 쪽 나눔 확인용: 콘솔에서 __omnidocLayout 으로 본다
        Object.assign(window, {
          __omnidocLayout: measured,
          __omnidocMeasureMs: Math.round(performance.now() - started),
          __omnidocMeasured: missing.reduce((n, m) => n + m.length, 0),
        });
      }
      done.current(
        measured.map((m) => m.pages),
        doc,
        starts,
      );
    });
    return () => {
      cancelled = true;
    };
  }, [doc, tables, footnotes, missing, cache]);

  return (
    <>
      <div ref={ref} className="flow-measure" aria-hidden>
        {doc.sections.map((section, s) => (
          <div key={s} className="flow-page flow-measure__body" style={{ width: bodyBox(section).columnWidth }}>
            {missing[s].map((i) => (
              // 문단마다 감싸서 따로 잰다 (앞뒤 문단과 여백이 겹치지 않게, 쪽 첫 문단 규칙도 피해서)
              <div key={i} data-m={i} style={{ display: "flow-root" }}>
                <FlowParagraph paragraph={section.paragraphs[i]} />
              </div>
            ))}
          </div>
        ))}
      </div>
      {/* 각주 높이: 구역마다 [구분선, 각주1, 각주2, …] 상자 */}
      <div ref={notesRef} className="flow-measure" aria-hidden>
        {doc.sections.map((section, s) => (
          <div key={s} className="flow-page flow-measure__body" style={{ width: bodyBox(section).columnWidth }}>
            {footnotes[s].length > 0 && <FootnoteBlock section={section} notes={footnotes[s]} />}
          </div>
        ))}
      </div>
    </>
  );
}

function measureNotes(el: HTMLElement): NoteMeasure | undefined {
  const [sep, ...notes] = Array.from(el.children).map((c) => c.getBoundingClientRect().height);
  return sep == null ? undefined : { separator: sep, heights: notes };
}

/** 문단 하나: 상자 높이 · 여백, 나눌 표가 있으면 행 높이 등 (첫 행 위 기준) */
function measureParagraph(el: HTMLElement, p: Paragraph, model: Table | null, bodyHeight: number): ParaMeasure {
  const rect = el.getBoundingClientRect();
  const css = getComputedStyle(el);
  const entry: ParaMeasure = { box: rect.height, mt: parseFloat(css.marginTop) || 0, mb: parseFloat(css.marginBottom) || 0 };
  const tableEl = model ? (el.querySelectorAll<HTMLTableElement>(":scope > .flow-obj > table")[tableIndex(p, model)] ?? null) : null;
  if (!model || !tableEl) return entry;
  // 캡션은 표 상자 안에 들어가므로 첫 행 위 · 마지막 행 아래를 기준으로 잰다
  const rows = Array.from(tableEl.rows).map((tr) => tr.getBoundingClientRect());
  if (rows.length === 0) return entry;
  const box = tableEl.getBoundingClientRect();
  const reach = rowReach(model.rows.map((row) => row.map((c) => c.rowSpan)));
  // 행 경계로 못 나누는 덩어리(병합 셀로 묶인 행들)가 반 쪽보다 크면 셀 안에서 자를 자리를 찾게 줄 위치를 잰다
  const tallChunk = maxChunkHeight(rows.map((r) => r.height), reach) > bodyHeight / 2;
  entry.table = {
    top: rows[0].top - rect.top,
    rowHeights: rows.map((r) => r.height),
    captionBelow: Math.max(0, box.bottom - rows[rows.length - 1].bottom),
    tailInner: Math.max(0, rect.bottom - box.bottom),
    units: tallChunk ? lineUnits(tableEl, rows[0].top, bodyHeight / 2) : undefined,
  };
  return entry;
}

/**
 * 잰 값들로 쪽 나누기 입력을 만든다. 문단 높이는 상자 높이 + 다음 문단과의 간격
 * (아래 여백과 다음 문단 위 여백 중 큰 값, 브라우저의 여백 겹침과 같다).
 */
function assembleBlocks(section: Section, tables: (Table | null)[], entries: ParaMeasure[], footnotes: Footnote[]): BlockMeasure[] {
  // 문단마다 단 각주 (표 행 안이면 행까지)
  const notesAt = new Map<number, { id: number; row?: number }[]>();
  footnotes.forEach((f, id) => notesAt.set(f.paragraph, [...(notesAt.get(f.paragraph) ?? []), { id, row: f.row }]));
  return section.paragraphs.map((p, i) => {
    const e = entries[i];
    const next = entries[i + 1];
    const gap = next ? Math.max(e.mb, next.mt) : e.mb;
    const height = e.box + gap;
    const here = notesAt.get(i) ?? [];
    // 쪽 기준 개체(자리 차지 · 어울림)가 차지하는 영역: 이 문단이 놓인 쪽의 글이 피해 간다
    const zones = pageZones(
      section.page,
      p.inlines.filter((x): x is Floating => x.type === "shape" || x.type === "equation"),
    );
    const plain = {
      pageBreak: p.pageBreak,
      height,
      ...(here.length ? { notes: here.map((n) => n.id) } : {}),
      ...(zones.length ? { zones } : {}),
    };
    const model = tables[i];
    if (!model || !e.table) return plain;
    const t = e.table;
    const rowNotes = t.rowHeights.map((_, r) => here.filter((n) => n.row === r).map((n) => n.id));
    const outside = here.filter((n) => n.row == null).map((n) => n.id);
    return {
      pageBreak: p.pageBreak,
      height,
      ...(outside.length ? { notes: outside } : {}),
      ...(zones.length ? { zones } : {}),
      table: {
        top: t.top,
        rowHeights: t.rowHeights,
        reach: rowReach(model.rows.map((row) => row.map((c) => c.rowSpan))),
        repeatRows: model.repeatRows,
        captionBelow: t.captionBelow,
        tail: t.tailInner + gap,
        units: t.units,
        ...(here.some((n) => n.row != null) ? { rowNotes } : {}),
      },
    };
  });
}

/**
 * 표 안에서 가로로 자르면 안 되는 범위들: 글줄, 안쪽 표의 행(크면 그 안의 줄).
 * 줄은 Range의 사각형으로 재고, origin(첫 행 위쪽) 기준으로 돌려준다.
 */
function lineUnits(table: HTMLTableElement, origin: number, limit: number): [number, number][] {
  const out: [number, number][] = [];
  const range = document.createRange();
  const push = (r: DOMRect) => {
    if (r.height > 0) out.push([r.top - origin, r.bottom - origin]);
  };
  const visitTable = (t: HTMLTableElement) => {
    for (const tr of Array.from(t.rows)) {
      const r = tr.getBoundingClientRect();
      const tall = r.height > limit;
      if (!tall) push(r);
      // 큰 행은 칸마다, 여러 행에 걸친 병합 칸은 언제나 그 안의 줄로 잰다
      for (const td of Array.from(tr.cells)) if (tall || td.rowSpan > 1) visitCell(td);
    }
  };
  const visitCell = (cell: HTMLElement) => {
    for (const p of Array.from(cell.children)) {
      // 문단 안 표(한 겹 아래만)는 행 단위로, 나머지는 글줄 단위로
      const nested = Array.from(p.querySelectorAll<HTMLTableElement>("table.flow-table")).filter(
        (t) => t.parentElement?.closest(".flow-p") === p,
      );
      if (nested.length) nested.forEach(visitTable);
      else {
        range.selectNodeContents(p);
        Array.from(range.getClientRects()).forEach(push);
      }
    }
  };
  visitTable(table);
  return out;
}
