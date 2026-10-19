import { CSSProperties, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ZoomIn } from "lucide-react";
import { useLoaded } from "../../../hooks/useLoaded";
import { formatNumber } from "../../../lib/format";
import { DocumentInfo } from "../../../types/document";
import { FlowDocument, HeaderFooter, Inline, PageNumber as PageNumberSpec, Paragraph, Section, Shape, Table } from "../../../types/flow";
import { formatNumberShape } from "../../../lib/numberShape";
import ViewerShell, { Segmented, ViewerError, ViewerLoading } from "../ViewerShell";
import { FlowContext, FlowParagraph, NoteNumberContext, PageNumberContext } from "./FlowBlocks";
import { withNotes } from "./notes";
import { FlowPageShapes, isPageAnchored } from "./FlowShape";
import { BlockMeasure, PagePlan, PageSlice, paginate, rowReach } from "./paginate";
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

  // 각주 · 미주를 문단으로 이어 붙인 문서. 쪽 배치 · 그리기 모두 이것을 쓴다.
  const prepared = useMemo(() => (state.status === "ready" ? withNotes(state.value) : null), [state]);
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
            <FlowMeasure doc={flow} onMeasured={setPlans} />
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
                {pages.map((info) => (
                  <FlowPage key={`${info.section}-${info.index}`} section={flow.sections[info.section]} info={info} />
                ))}
              </div>
            </div>
          </ViewerShell>
        )}
      </NoteNumberContext.Provider>
    </FlowContext.Provider>
  );
}

const PAGE_GAP = 24;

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
        if (slice.rows && slice.rows.start > 0) continue;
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

function FlowPage({ section, info }: { section: Section; info: PageInfo }) {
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
              <div key={c} className="flow-column" style={{ width: bodyBox(section).columnWidth }}>
                {plan.map((slice, i) => (
                  <FlowParagraph key={i} paragraph={sliceParagraph(section.paragraphs[slice.paragraph], slice)} />
                ))}
              </div>
            ))}
          </div>
        ) : (
          info.columns[0].map((slice, i) => <FlowParagraph key={i} paragraph={sliceParagraph(section.paragraphs[slice.paragraph], slice)} />)
        )}
        <FlowPageShapes page={section.page} shapes={pageShapes(section, info.columns.flat())} />
        {header && (
          <div className="flow-page__header" style={headerBox}>
            {header.paragraphs.map((p, i) => (
              <FlowParagraph key={i} paragraph={p} />
            ))}
          </div>
        )}
        {footer && (
          <div className="flow-page__footer" style={footerBox}>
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
    const breaksPage = first && (!first.rows || first.rows.start === 0) && section.paragraphs[first.paragraph].pageBreak;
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
    .filter((slice) => !slice.rows || slice.rows.start === 0)
    .flatMap((slice) => section.paragraphs[slice.paragraph].inlines)
    .filter((i): i is Extract<Inline, { type: "shape" }> => i.type === "shape" && isPageAnchored(i));
}

/** 문단 안 내용이 표 하나뿐이면 그 표. 이런 문단만 행 단위로 자른다. */
function soleTable(p: Paragraph): Table | null {
  const meaningful = p.inlines.filter((i) => !(i.type === "text" && !i.text.trim()));
  return meaningful.length === 1 && meaningful[0].type === "table" ? meaningful[0] : null;
}

function sliceParagraph(p: Paragraph, slice: PageSlice): Paragraph {
  const rows = slice.rows;
  if (!rows) return p;
  return {
    ...p,
    inlines: p.inlines.flatMap((inline): Inline[] => {
      if (inline.type !== "table") return rows.start === 0 ? [inline] : [];
      const header = rows.header ? inline.rows.slice(0, inline.repeatRows) : [];
      // 캡션은 위쪽이면 첫 조각에만, 아래쪽이면 마지막 조각에만 그린다
      const last = rows.end >= inline.rows.length;
      const side = inline.caption?.side === "bottom" ? "bottom" : "top";
      const caption = (side === "top" && rows.start === 0) || (side === "bottom" && last) ? inline.caption : null;
      return [{ ...inline, caption, rows: [...header, ...inline.rows.slice(rows.start, rows.end)] }];
    }),
  };
}

// ───────── 높이 재기 ─────────

/** 화면 밖에 문서를 한 번 그려서 문단 · 표 행 높이를 재고, 쪽 배치를 계산한다. */
function FlowMeasure({ doc, onMeasured }: { doc: FlowDocument; onMeasured: (plans: PagePlan[][][]) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const tables = useMemo(() => doc.sections.map((s) => s.paragraphs.map(soleTable)), [doc]);

  useLayoutEffect(() => {
    let cancelled = false;
    // 글꼴이 다 불러와진 뒤에 재야 높이가 맞는다
    document.fonts.ready.then(() => {
      const root = ref.current;
      if (cancelled || !root) return;
      const measured = doc.sections.map((section, s) => {
        const blocks = measureBlocks(root.children[s] as HTMLElement, section, tables[s]);
        // 단 하나 높이로 채운 뒤, 다단이면 단 수만큼 묶어 한 쪽으로 만든다
        const box = bodyBox(section);
        const bodyHeight = box.height;
        const plan = paginate(blocks, bodyHeight);
        return { blocks, bodyHeight, plan, pages: groupColumns(plan, box.columnCount, section) };
      });
      if (import.meta.env.DEV) {
        // 쪽 나눔 확인용: 콘솔에서 __omnidocLayout 으로 본다
        (window as unknown as { __omnidocLayout: unknown }).__omnidocLayout = measured;
      }
      const plans = measured.map((m) => m.pages);
      onMeasured(plans);
    });
    return () => {
      cancelled = true;
    };
  }, [doc, tables, onMeasured]);

  return (
    <div ref={ref} className="flow-measure" aria-hidden>
      {doc.sections.map((section, s) => (
        <div key={s} className="flow-page flow-measure__body" style={{ width: bodyBox(section).columnWidth }}>
          {section.paragraphs.map((p, i) => (
            <FlowParagraph key={i} paragraph={p} />
          ))}
        </div>
      ))}
    </div>
  );
}

function measureBlocks(el: HTMLElement, section: Section, tables: (Table | null)[]): BlockMeasure[] {
  const children = Array.from(el.children) as HTMLElement[];
  const tops = children.map((c) => c.getBoundingClientRect().top);
  const end = el.getBoundingClientRect().bottom;

  return section.paragraphs.map((p, i) => {
    const node = children[i];
    const height = (i + 1 < children.length ? tops[i + 1] : end) - tops[i];
    const model = tables[i];
    const tableEl = model ? (node.querySelector(":scope > table") as HTMLTableElement | null) : null;
    if (!model || !tableEl) return { pageBreak: p.pageBreak, height };

    // 캡션은 표 상자 안에 들어가므로 첫 행 위 · 마지막 행 아래를 기준으로 잰다
    const rows = Array.from(tableEl.rows).map((tr) => tr.getBoundingClientRect());
    if (rows.length === 0) return { pageBreak: p.pageBreak, height };
    const box = tableEl.getBoundingClientRect();
    const top = rows[0].top - tops[i];
    const lastRowBottom = rows[rows.length - 1].bottom;
    return {
      pageBreak: p.pageBreak,
      height,
      table: {
        top,
        rowHeights: rows.map((r) => r.height),
        reach: rowReach(model.rows.map((row) => row.map((c) => c.rowSpan))),
        repeatRows: model.repeatRows,
        captionBelow: Math.max(0, box.bottom - lastRowBottom),
        tail: Math.max(0, height - (box.bottom - tops[i])),
      },
    };
  });
}
