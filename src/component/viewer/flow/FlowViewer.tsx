import { CSSProperties, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ZoomIn } from "lucide-react";
import { useLoaded } from "../../../hooks/useLoaded";
import { formatNumber } from "../../../lib/format";
import { DocumentInfo } from "../../../types/document";
import { FlowDocument, Inline, Paragraph, Section, Shape, Table } from "../../../types/flow";
import ViewerShell, { Segmented, ViewerError, ViewerLoading } from "../ViewerShell";
import { FlowContext, FlowParagraph } from "./FlowBlocks";
import { FlowPageShapes, isPageAnchored } from "./FlowShape";
import { BlockMeasure, PagePlan, PageSlice, paginate, rowReach } from "./paginate";
import { px } from "./style";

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
  const [plans, setPlans] = useState<PagePlan[][] | null>(null);

  useEffect(() => setPlans(null), [state]);

  const pageCount = plans?.reduce((n, p) => n + p.length, 0) ?? 0;
  useEffect(() => {
    if (plans) onStatus([`${formatNumber(pageCount)}쪽`, `${zoom}%`]);
  }, [plans, pageCount, zoom, onStatus]);

  if (state.status === "loading") return <ViewerLoading />;
  if (state.status === "error") return <ViewerError message={state.message} />;

  const flow = state.value;
  return (
    <FlowContext.Provider value={flow}>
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
            </>
          }
        >
          {/* CSS zoom은 배율에 따라 줄바꿈이 달라져 잰 쪽 배치가 어긋난다. 그래서 다 그린 뒤
              transform으로 키우고 줄이며, 바깥 상자 크기를 배율에 맞춰 스크롤 범위를 맞춘다. */}
          <div className="flow-zoom" style={zoomBox(flow, plans, Number(zoom) / 100)}>
            <div className="flow-pages" style={{ transform: `scale(${Number(zoom) / 100})` }}>
              {flow.sections.flatMap((section, s) =>
                plans[s].map((plan, i) => (
                  <FlowPage key={`${s}-${i}`} section={section} plan={plan} number={pageNumber(plans, s, i)} />
                )),
              )}
            </div>
          </div>
        </ViewerShell>
      )}
    </FlowContext.Provider>
  );
}

const PAGE_GAP = 24;

/** 배율을 적용한 뒤의 전체 쪽 묶음 크기 */
function zoomBox(doc: FlowDocument, plans: PagePlan[][], scale: number): CSSProperties {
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

function pageNumber(plans: PagePlan[][], section: number, index: number): number {
  return plans.slice(0, section).reduce((n, p) => n + p.length, 0) + index + 1;
}

// ───────── 쪽 ─────────

function bodyBox(section: Section) {
  const { width, height, margin } = section.page;
  return {
    width: px(width - margin.left - margin.right),
    // 한글은 머리말 · 꼬리말 영역이 위 · 아래 여백 안쪽에 따로 있다
    height: px(height - margin.top - margin.header - margin.bottom - margin.footer),
  };
}

function FlowPage({ section, plan, number }: { section: Section; plan: PagePlan; number: number }) {
  const { width, height, margin } = section.page;
  return (
    <section
      className="flow-page"
      aria-label={`${number}쪽`}
      style={{
        width: px(width),
        height: px(height),
        padding: `${px(margin.top + margin.header)}px ${px(margin.right)}px ${px(margin.bottom + margin.footer)}px ${px(margin.left)}px`,
      }}
    >
      {plan.map((slice, i) => (
        <FlowParagraph key={i} paragraph={sliceParagraph(section.paragraphs[slice.paragraph], slice)} />
      ))}
      <FlowPageShapes page={section.page} shapes={pageShapes(section, plan)} />
      <span className="flow-page__number">{number}</span>
    </section>
  );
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
      return [{ ...inline, rows: [...header, ...inline.rows.slice(rows.start, rows.end)] }];
    }),
  };
}

// ───────── 높이 재기 ─────────

/** 화면 밖에 문서를 한 번 그려서 문단 · 표 행 높이를 재고, 쪽 배치를 계산한다. */
function FlowMeasure({ doc, onMeasured }: { doc: FlowDocument; onMeasured: (plans: PagePlan[][]) => void }) {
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
        const bodyHeight = bodyBox(section).height;
        return { blocks, bodyHeight, plan: paginate(blocks, bodyHeight) };
      });
      if (import.meta.env.DEV) {
        // 쪽 나눔 확인용: 콘솔에서 __omnidocLayout 으로 본다
        (window as unknown as { __omnidocLayout: unknown }).__omnidocLayout = measured;
      }
      const plans = measured.map((m) => m.plan);
      onMeasured(plans);
    });
    return () => {
      cancelled = true;
    };
  }, [doc, tables, onMeasured]);

  return (
    <div ref={ref} className="flow-measure" aria-hidden>
      {doc.sections.map((section, s) => (
        <div key={s} className="flow-page flow-measure__body" style={{ width: bodyBox(section).width }}>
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

    const box = tableEl.getBoundingClientRect();
    const rowHeights = Array.from(tableEl.rows).map((tr) => tr.getBoundingClientRect().height);
    const top = box.top - tops[i];
    return {
      pageBreak: p.pageBreak,
      height,
      table: {
        top,
        rowHeights,
        reach: rowReach(model.rows.map((row) => row.map((c) => c.rowSpan))),
        repeatRows: model.repeatRows,
        after: Math.max(0, height - top - box.height),
      },
    };
  });
}
