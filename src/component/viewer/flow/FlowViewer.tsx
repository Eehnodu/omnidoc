import { CSSProperties, ReactNode, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ZoomIn } from "lucide-react";
import { useLoaded } from "../../../hooks/useLoaded";
import { formatNumber } from "../../../lib/format";
import { withImageUrls } from "../../../lib/imageUrl";
import { DocumentInfo } from "../../../types/document";
import { FlowDocument, HeaderFooter, Inline, PageNumber as PageNumberSpec, Paragraph, Section, Shape, Table } from "../../../types/flow";
import { formatNumberShape } from "../../../lib/numberShape";
import ViewerShell, { Segmented, ViewerError, ViewerLoading } from "../ViewerShell";
import { FlowContext, FlowParagraph, NoteNumberContext, PageNumberContext } from "./FlowBlocks";
import { Footnote, separator, withNotes } from "./notes";
import { FlowPageShapes, isPageAnchored } from "./FlowShape";
import { BlockMeasure, isContinuation, maxChunkHeight, NoteMeasure, PagePlan, PageSlice, paginate, rowReach } from "./paginate";
import { charCss, px } from "./style";

type Zoom = "75" | "100" | "125" | "150";

interface Props {
  doc: DocumentInfo;
  load: (path: string) => Promise<FlowDocument>;
  onStatus: (details: string[]) => void;
}

/** 워드프로세서 문서(HWPX · HWP)를 쪽 단위로 그린다. */
export default function FlowViewer({ doc, load, onStatus }: Props) {
  const state = useLoaded(load, doc.path);
  const [zoom, setZoom] = useState<Zoom>("100");
  // 섹션마다 쪽 배치. 숨겨 둔 영역에 한 번 그려서 높이를 잰 뒤 정한다.
  // plans[구역][쪽][단] — 단이 하나면 쪽마다 배치 하나
  const [plans, setPlans] = useState<PagePlan[][][] | null>(null);

  useEffect(() => setPlans(null), [state]);

  // 미주를 문서 끝 문단으로 이어 붙이고 각주는 구역마다 모은 문서. 쪽 배치 · 그리기 모두 이것을 쓴다.
  const prepared = useMemo(() => (state.status === "ready" ? withNotes(withImageUrls(state.value), splitTable) : null), [state]);
  const pages = useMemo(() => (prepared && plans ? pageInfos(prepared.doc, plans) : []), [prepared, plans]);

  useEffect(() => {
    if (plans) onStatus([`${formatNumber(pages.length)}쪽`, `${zoom}%`]);
  }, [plans, pages, zoom, onStatus]);

  if (state.status === "loading") return <ViewerLoading />;
  if (state.status === "error") return <ViewerError message={state.message} />;
  if (!prepared) return null;

  const flow = prepared.doc;
  return (
    <FlowContext.Provider value={flow}>
      <NoteNumberContext.Provider value={prepared.numbers}>
        {!plans && (
          <>
            <ViewerLoading />
            <FlowMeasure doc={flow} footnotes={prepared.footnotes} onMeasured={setPlans} />
          </>
        )}
        {plans && (
          <ViewerShell
            bar={
              <>
                <ZoomIn size={16} className="viewer__bar-icon" />
                <Segmented<Zoom>
                  value={zoom}
                  onChange={setZoom}
                  options={(["75", "100", "125", "150"] as Zoom[]).map((z) => ({ value: z, label: `${z}%` }))}
                />
                {flow.copyProtected && <span className="viewer__bar-note">배포용 문서 · 복사 제한</span>}
              </>
            }
          >
            {/* CSS zoom은 배율에 따라 줄바꿈이 달라져 잰 쪽 배치가 어긋난다. 그래서 다 그린 뒤
                transform으로 키우고 줄이며, 바깥 상자 크기를 배율에 맞춰 스크롤 범위를 맞춘다. */}
            <div className="flow-zoom" style={zoomBox(flow, plans, Number(zoom) / 100)}>
              <div
                className={`flow-pages${flow.copyProtected ? " is-protected" : ""}`}
                style={{ transform: `scale(${Number(zoom) / 100})` }}
                onCopy={flow.copyProtected ? (e) => e.preventDefault() : undefined}
              >
                {pages.map((info) => {
                  const section = flow.sections[info.section];
                  return (
                    <LazyPage key={`${info.section}-${info.index}`} width={px(section.page.width)} height={px(section.page.height)}>
                      {() => <FlowPage section={section} footnotes={prepared.footnotes[info.section]} info={info} />}
                    </LazyPage>
                  );
                })}
              </div>
            </div>
          </ViewerShell>
        )}
      </NoteNumberContext.Provider>
    </FlowContext.Provider>
  );
}

const PAGE_GAP = 24;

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
function zoomBox(doc: FlowDocument, plans: PagePlan[][][], scale: number): CSSProperties {
  let width = 0;
  let height = 0;
  let count = 0;
  doc.sections.forEach((section, s) => {
    width = Math.max(width, px(section.page.width));
    height += px(section.page.height) * plans[s].length;
    count += plans[s].length;
  });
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
  hide: { header: boolean; footer: boolean; pageNumber: boolean };
}

/** 쪽마다 번호 · 감추기를 정한다. 문단의 새 번호 · 감추기 표시는 그 문단이 놓인 쪽에 적용된다. */
function pageInfos(doc: FlowDocument, plans: PagePlan[][][]): PageInfo[] {
  const out: PageInfo[] = [];
  let number = 0;
  doc.sections.forEach((section, s) => {
    plans[s].forEach((columns, index) => {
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
      out.push({ section: s, index, columns, number, hide });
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

/** 짝수 · 홀수 쪽용이 있으면 그것을, 없으면 양쪽용 */
function pickFor(list: HeaderFooter[] | undefined, number: number): HeaderFooter | undefined {
  const parity = number % 2 === 0 ? "even" : "odd";
  return list?.find((h) => h.apply === parity) ?? list?.find((h) => h.apply === "both");
}

function FlowPage({ section, footnotes, info }: { section: Section; footnotes: Footnote[]; info: PageInfo }) {
  const { width, height, margin } = section.page;
  const header = info.hide.header ? undefined : pickFor(section.headers, info.number);
  const footer = info.hide.footer ? undefined : pickFor(section.footers, info.number);
  const pageNumber = info.hide.pageNumber ? null : section.pageNumber;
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
            {info.columns.map((plan, c) => (
              <div key={c} className="flow-column" style={{ width: bodyBox(section).columnWidth, position: "relative" }}>
                {plan.map((slice, i) => (
                  <FlowParagraph key={i} paragraph={sliceParagraph(section.paragraphs[slice.paragraph], slice)} />
                ))}
                <PageFootnotes section={section} footnotes={footnotes} plan={plan} style={{ left: 0, right: 0, bottom: 0 }} />
              </div>
            ))}
          </div>
        ) : (
          <>
            {info.columns[0].map((slice, i) => (
              <FlowParagraph key={i} paragraph={sliceParagraph(section.paragraphs[slice.paragraph], slice)} />
            ))}
            <PageFootnotes
              section={section}
              footnotes={footnotes}
              plan={info.columns[0]}
              style={{ left: px(margin.left), width: bodyWidth, bottom: px(margin.bottom + margin.footer) }}
            />
          </>
        )}
        <FlowPageShapes page={section.page} shapes={pageShapes(section, info.columns.flat())} />
        {header && (
          <div className={`flow-page__header flow-page__band--${header.vAlign ?? "top"}`} style={headerBox}>
            {header.paragraphs.map((p, i) => (
              <FlowParagraph key={i} paragraph={p} />
            ))}
          </div>
        )}
        {footer && (
          <div className={`flow-page__footer flow-page__band--${footer.vAlign ?? "bottom"}`} style={footerBox}>
            {footer.paragraphs.map((p, i) => (
              <FlowParagraph key={i} paragraph={p} />
            ))}
          </div>
        )}
        {pageNumber && <FlowPageNumber spec={pageNumber} number={info.number} box={numberAtTop ? headerBox : footerBox} />}
        {!section.pageNumber && <span className="flow-page__label">{info.number}</span>}
      </section>
    </PageNumberContext.Provider>
  );
}

/** 이 쪽(단)에 놓인 조각들이 단 각주를 본문 아래에 구분선과 함께 그린다 */
function PageFootnotes({ section, footnotes, plan, style }: { section: Section; footnotes: Footnote[]; plan: PagePlan; style: CSSProperties }) {
  const ids = plan.flatMap((slice) => slice.notes ?? []);
  if (ids.length === 0) return null;
  return (
    <div className="flow-page__footnotes" style={{ position: "absolute", ...style }}>
      <FootnoteBlock section={section} notes={ids.map((i) => footnotes[i])} />
    </div>
  );
}

/** 구분선 + 각주 문단들. 잴 때와 그릴 때 같은 모양을 쓴다. */
function FootnoteBlock({ section, notes }: { section: Section; notes: Footnote[] }) {
  return (
    <>
      <div style={{ display: "flow-root" }}>
        <FlowParagraph paragraph={separator(section, notes[0]?.paragraphs[0]?.charStyle ?? 0)} />
      </div>
      {notes.map((note, i) => (
        <div key={i} style={{ display: "flow-root" }}>
          {note.paragraphs.map((p, k) => (
            <FlowParagraph key={k} paragraph={p} />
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
function pageShapes(section: Section, plan: PagePlan): Shape[] {
  return plan
    .filter((slice) => !isContinuation(slice))
    .flatMap((slice) => section.paragraphs[slice.paragraph].inlines)
    .filter((i): i is Extract<Inline, { type: "shape" }> => i.type === "shape" && isPageAnchored(i));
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
      return [{ ...inline, caption, clip, rows: [...header, ...inline.rows.slice(rows.start, rows.end)] }];
    }),
  };
}

// ───────── 높이 재기 ─────────

/** 화면 밖에 문서를 한 번 그려서 문단 · 표 행 높이를 재고, 쪽 배치를 계산한다. */
function FlowMeasure({
  doc,
  footnotes,
  onMeasured,
}: {
  doc: FlowDocument;
  footnotes: Footnote[][];
  onMeasured: (plans: PagePlan[][][]) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const notesRef = useRef<HTMLDivElement>(null);
  const tables = useMemo(() => doc.sections.map((s) => s.paragraphs.map(splitTable)), [doc]);

  useLayoutEffect(() => {
    let cancelled = false;
    // 글꼴이 다 불러와진 뒤에 재야 높이가 맞는다
    document.fonts.ready.then(() => {
      const root = ref.current;
      const notesRoot = notesRef.current;
      if (cancelled || !root || !notesRoot) return;
      const started = performance.now();
      const measured =doc.sections.map((section, s) => {
        // 단 하나 높이로 채운 뒤, 다단이면 단 수만큼 묶어 한 쪽으로 만든다
        const box = bodyBox(section);
        const bodyHeight = box.height;
        const blocks = measureBlocks(root.children[s] as HTMLElement, section, tables[s], bodyHeight, footnotes[s]);
        const plan = paginate(blocks, bodyHeight, measureNotes(notesRoot.children[s] as HTMLElement));
        return { blocks, bodyHeight, plan, pages: groupColumns(plan, box.columnCount, section) };
      });
      if (import.meta.env.DEV) {
        // 쪽 나눔 확인용: 콘솔에서 __omnidocLayout 으로 본다
        Object.assign(window, { __omnidocLayout: measured, __omnidocMeasureMs: Math.round(performance.now() - started) });
      }
      const plans = measured.map((m) => m.pages);
      onMeasured(plans);
    });
    return () => {
      cancelled = true;
    };
  }, [doc, tables, footnotes, onMeasured]);

  return (
    <>
      <div ref={ref} className="flow-measure" aria-hidden>
        {doc.sections.map((section, s) => (
          <div key={s} className="flow-page flow-measure__body" style={{ width: bodyBox(section).columnWidth }}>
            {section.paragraphs.map((p, i) => (
              <FlowParagraph key={i} paragraph={p} />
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

function measureBlocks(
  el: HTMLElement,
  section: Section,
  tables: (Table | null)[],
  bodyHeight: number,
  footnotes: Footnote[],
): BlockMeasure[] {
  const children = Array.from(el.children) as HTMLElement[];
  // 문단마다 단 각주 (표 행 안이면 행까지)
  const notesAt = new Map<number, { id: number; row?: number }[]>();
  footnotes.forEach((f, id) => notesAt.set(f.paragraph, [...(notesAt.get(f.paragraph) ?? []), { id, row: f.row }]));
  const tops = children.map((c) => c.getBoundingClientRect().top);
  const end = el.getBoundingClientRect().bottom;

  return section.paragraphs.map((p, i) => {
    const node = children[i];
    const height = (i + 1 < children.length ? tops[i + 1] : end) - tops[i];
    const model = tables[i];
    const tableEl = model ? (node.querySelectorAll<HTMLTableElement>(":scope > table")[tableIndex(p, model)] ?? null) : null;
    const here = notesAt.get(i) ?? [];
    const plain = { pageBreak: p.pageBreak, height, ...(here.length ? { notes: here.map((n) => n.id) } : {}) };
    if (!model || !tableEl) return plain;

    // 캡션은 표 상자 안에 들어가므로 첫 행 위 · 마지막 행 아래를 기준으로 잰다
    const rows = Array.from(tableEl.rows).map((tr) => tr.getBoundingClientRect());
    if (rows.length === 0) return plain;
    const rowNotes = rows.map((_, r) => here.filter((n) => n.row === r).map((n) => n.id));
    const outside = here.filter((n) => n.row == null).map((n) => n.id);
    const box = tableEl.getBoundingClientRect();
    const top = rows[0].top - tops[i];
    const reach = rowReach(model.rows.map((row) => row.map((c) => c.rowSpan)));
    // 행 경계로 못 나누는 덩어리(병합 셀로 묶인 행들)가 반 쪽보다 크면 셀 안에서 자를 자리를 찾게 줄 위치를 잰다
    const tallChunk = maxChunkHeight(rows.map((r) => r.height), reach) > bodyHeight / 2;
    const units = tallChunk ? lineUnits(tableEl, rows[0].top, bodyHeight / 2) : undefined;
    const lastRowBottom = rows[rows.length - 1].bottom;
    return {
      pageBreak: p.pageBreak,
      height,
      ...(outside.length ? { notes: outside } : {}),
      table: {
        top,
        rowHeights: rows.map((r) => r.height),
        reach,
        repeatRows: model.repeatRows,
        captionBelow: Math.max(0, box.bottom - lastRowBottom),
        tail: Math.max(0, height - (box.bottom - tops[i])),
        units,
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
