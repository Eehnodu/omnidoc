import { CSSProperties, useMemo } from "react";
import { Sheet, Workbook } from "../../../types/sheet";
import PrintRoot from "../../convert/PrintRoot";
import { CondEval } from "./conditional";
import { Calc, colPx, digitWidth, rowPx } from "./model";
import { Geometry, SheetRegion } from "./SheetGrid";
import { colLetters } from "./formula/parse";
import { HfRun, layoutPages, PageLayout, parseHeaderFooter, PrintPage } from "./pages";

interface PagesProps {
  wb: Workbook;
  sheet: Sheet;
  sheetIndex: number;
  /** 파일 이름 · 경로 (머리글 &F · &Z) */
  file?: string;
  path?: string;
  /** 페이지 레이아웃 보기: 화면에 쪽들을 늘어놓는다 */
  screen?: boolean;
  /** 인쇄: 이름 붙은 용지 (@page) */
  paper?: string;
  /** 여러 시트를 한 번에 찍을 때: 앞 시트들의 쪽 수 · 전체 쪽 수 (쪽 번호가 이어진다) */
  before?: number;
  all?: number;
}

/** 머리글 · 바닥글 한 줄 (왼쪽 · 가운데 · 오른쪽) */
function HfLine({ code, page, pages, ctx, top, margin }: { code?: string; page: number; pages: number; ctx: { sheet: string; file: string; path: string }; top: boolean; margin: number }) {
  if (!code) return null;
  const parts = parseHeaderFooter(code, { page, pages, sheet: ctx.sheet, file: ctx.file, path: ctx.path, date: new Date() });
  const runs = (list: HfRun[]) =>
    list.map((r, i) => (
      <span key={i} style={{ fontWeight: r.bold ? 700 : undefined, fontStyle: r.italic ? "italic" : undefined, textDecoration: [r.underline && "underline", r.strike && "line-through"].filter(Boolean).join(" ") || undefined, fontSize: r.size ? `${r.size}pt` : undefined, fontFamily: r.font, color: r.color }}>
        {r.text}
      </span>
    ));
  return (
    <div className="sheet-paper__hf" style={top ? { top: `${margin}in` } : { bottom: `${margin}in` }}>
      <span style={{ textAlign: "left" }}>{runs(parts.left)}</span>
      <span style={{ textAlign: "center" }}>{runs(parts.center)}</span>
      <span style={{ textAlign: "right" }}>{runs(parts.right)}</span>
    </div>
  );
}

/** 인쇄 범위까지만의 칸 위치 (머리글 없이 0 에서 시작) */
function printGeometry(wb: Workbook, sheet: Sheet, layout: PageLayout): Geometry {
  const mdw = digitWidth(wb.defaultFont);
  const nRows = Math.max(...layout.pages.map((p) => p.rows[1]), layout.titleRows?.[1] ?? 0) + 2;
  // 오른쪽 칸으로 이어지는 글을 그리려면 몇 열 더 필요하다
  const nCols = Math.max(...layout.pages.map((p) => p.cols[1]), layout.titleCols?.[1] ?? 0) + 22;
  const rows = new Float64Array(nRows + 1);
  for (let i = 0; i < nRows; i++) rows[i + 1] = rows[i] + rowPx(sheet, i);
  const cols = new Float64Array(nCols + 1);
  for (let i = 0; i < nCols; i++) cols[i + 1] = cols[i] + colPx(sheet, i, mdw);
  return { rows, cols, headerW: 0, headerH: 0, gutter: 0, frozenW: 0, frozenH: 0, fr: 0, fc: 0 };
}

const HEAD_W = 32;
const HEAD_H = 18;

/** 쪽들 (인쇄 · PDF · 페이지 레이아웃 보기 공용). 칸 · 그림 · 차트는 화면 격자와 같은 층으로 그린다 */
export function SheetPages({ wb, sheet, sheetIndex, file = "", path = "", screen, paper, before = 0, all }: PagesProps) {
  const layout = useMemo(() => layoutPages(wb, sheetIndex), [wb, sheetIndex]);
  const calc = useMemo(() => new Calc(wb), [wb]);
  const cond = useMemo(() => (sheet.conditional?.length ? new CondEval(sheet, sheetIndex, calc) : null), [sheet, sheetIndex, calc]);
  const geo = useMemo(() => (layout ? printGeometry(wb, sheet, layout) : null), [wb, sheet, layout]);
  // 눈금선은 화면 설정이 아니라 인쇄 설정을 따른다. 시트 배경 그림은 찍지 않는다 (Excel 처럼)
  const printed = useMemo(() => ({ ...sheet, showGrid: !!layout?.page.gridlines }), [sheet, layout]);
  if (!layout || !geo) return <div className="sheet-paper__empty">인쇄할 내용이 없습니다.</div>;
  const page = layout.page;
  const first = page.firstPage ?? before + 1;
  const total = all ?? layout.pages.length + first - 1;
  const ctx = { sheet: sheet.name, file, path };

  const renderPage = (p: PrintPage, k: number) => {
    // 인쇄 제목: 이 쪽 위 · 왼쪽에 다시 (이미 쪽 안에 있으면 그대로)
    const rowBands: [number, number][] = [];
    const colBands: [number, number][] = [];
    const tr = layout.titleRows;
    const tc = layout.titleCols;
    if (tr && tr[0] < p.rows[0]) rowBands.push([tr[0], Math.min(tr[1], p.rows[0] - 1)]);
    rowBands.push(p.rows);
    if (tc && tc[0] < p.cols[0]) colBands.push([tc[0], Math.min(tc[1], p.cols[0] - 1)]);
    colBands.push(p.cols);
    const pageNo = first + p.n - 1;
    const isFirst = p.n === 1;
    const even = pageNo % 2 === 0;
    const header = page.differentFirst && isFirst ? page.firstHeader : page.differentOddEven && even ? page.evenHeader : page.header;
    const footer = page.differentFirst && isFirst ? page.firstFooter : page.differentOddEven && even ? page.evenFooter : page.footer;
    const [ml, mr, mt, mb, mh, mf] = layout.margins;
    const heads = page.headings;
    return (
      <div
        key={k}
        className={`sheet-paper${screen ? " sheet-paper--screen" : " print-page"}${page.draft ? " is-draft" : ""}`}
        style={{ width: `${layout.paperW}in`, height: `${layout.paperH - 0.02}in`, filter: page.blackAndWhite ? "grayscale(1)" : undefined, ...(paper ? { page: paper } : {}) } as CSSProperties}
      >
        <HfLine code={header} page={pageNo} pages={total} ctx={ctx} top margin={mh} />
        <div
          className="sheet-paper__body"
          style={{ left: `${ml}in`, right: `${mr}in`, top: `${mt}in`, bottom: `${mb}in`, justifyContent: page.centerH ? "center" : "flex-start", alignItems: page.centerV ? "center" : "flex-start" }}
        >
          <div className="sheet-paper__grid" style={{ zoom: layout.scale, padding: "1px 0 0 1px", gridTemplateColumns: `${heads ? `${HEAD_W}px ` : ""}repeat(${colBands.length}, max-content)` } as CSSProperties}>
            {heads && <span />}
            {heads &&
              colBands.map(([a, b]) => (
                <div key={`h${a}`} className="sheet-paper__heads" style={{ height: HEAD_H }}>
                  {Array.from({ length: b - a + 1 }, (_, i) => a + i).map((c) => (geo.cols[c + 1] > geo.cols[c] ? <span key={c} style={{ width: geo.cols[c + 1] - geo.cols[c] }}>{colLetters(c)}</span> : null))}
                </div>
              ))}
            {rowBands.flatMap(([r1, r2]) => [
              heads ? (
                <div key={`r${r1}`} className="sheet-paper__rowheads">
                  {Array.from({ length: r2 - r1 + 1 }, (_, i) => r1 + i).map((r) => (geo.rows[r + 1] > geo.rows[r] ? <span key={r} style={{ height: geo.rows[r + 1] - geo.rows[r] }}>{r + 1}</span> : null))}
                </div>
              ) : null,
              ...colBands.map(([c1, c2]) => <SheetRegion key={`${r1}:${c1}`} wb={wb} sheet={printed} sheetIndex={sheetIndex} geo={geo} r1={r1} r2={r2} c1={c1} c2={c2} cond={cond} calc={calc} plain={page.draft} />),
            ])}
          </div>
        </div>
        <HfLine code={footer} page={pageNo} pages={total} ctx={ctx} top={false} margin={mf} />
        {screen && <span className="sheet-paper__no">{pageNo} 페이지</span>}
      </div>
    );
  };
  return <>{layout.pages.map(renderPage)}</>;
}

/** 페이지 레이아웃 보기 (화면) */
export function PageLayoutView(props: Omit<PagesProps, "screen" | "paper">) {
  return (
    <div className="sheet-layout-view">
      <SheetPages {...props} screen />
    </div>
  );
}

/** 찍을 것이 있는 보이는 시트 번호들 */
export function printableSheets(wb: Workbook): number[] {
  return wb.sheets.flatMap((sh, i) => (!sh.hidden && layoutPages(wb, i) ? [i] : []));
}

/** 시트들을 쪽으로 나눠 인쇄하거나 PDF 한 파일로 저장한다 (시트마다 용지 · 방향이 다를 수 있다) */
export default function PrintSheet({ wb, sheets, onDone, file, path, pdfPath }: { wb: Workbook; sheets: number[]; onDone: (error?: string) => void; file?: string; path?: string; pdfPath?: string }) {
  const layouts = useMemo(() => sheets.map((i) => layoutPages(wb, i)), [wb, sheets]);
  const papers = sheets.map((i, k) => ({ name: `sheet${i}`, width: `${layouts[k]?.paperW ?? 8.27}in`, height: `${layouts[k]?.paperH ?? 11.69}in` }));
  const counts = layouts.map((l) => l?.pages.length ?? 0);
  const all = counts.reduce((a, b) => a + b, 0);
  return (
    <PrintRoot papers={papers} pdfPath={pdfPath} onDone={onDone} className="sheet-print">
      {sheets.map((i, k) => (
        <SheetPages key={i} before={counts.slice(0, k).reduce((a, b) => a + b, 0)} all={sheets.length > 1 ? all : undefined} wb={wb} sheet={wb.sheets[i]} sheetIndex={i} file={file} path={path} paper={`sheet${i}`} />
      ))}
    </PrintRoot>
  );
}
