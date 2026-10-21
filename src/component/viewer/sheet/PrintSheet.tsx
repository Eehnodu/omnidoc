import { CSSProperties, ReactNode, useEffect, useMemo, useRef } from "react";
import { createPortal } from "react-dom";
import { Sheet, Workbook } from "../../../types/sheet";
import { CondEval } from "./conditional";
import { Calc, colPx, digitWidth, getCell, mergeAt, rowPx } from "./model";
import { formatValue } from "./numfmt";
import { fontCss } from "./SheetGrid";
import { colLetters } from "./formula/parse";
import { HfRun, layoutPages, PageLayout, parseHeaderFooter, PrintPage } from "./pages";

const EDGE: Record<string, string> = {
  thin: "1px solid",
  hair: "1px solid",
  medium: "2px solid",
  thick: "3px solid",
  dashed: "1px dashed",
  dotted: "1px dotted",
  double: "3px double",
};

interface PagesProps {
  wb: Workbook;
  sheet: Sheet;
  sheetIndex: number;
  /** 파일 이름 · 경로 (머리글 &F · &Z) */
  file?: string;
  path?: string;
  /** 페이지 레이아웃 보기: 화면에 쪽들을 늘어놓는다 */
  screen?: boolean;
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

/** 쪽들 (인쇄 · 페이지 레이아웃 보기 공용) */
export function SheetPages({ wb, sheet, sheetIndex, file = "", path = "", screen }: PagesProps) {
  const layout = useMemo(() => layoutPages(wb, sheetIndex), [wb, sheetIndex]);
  const calc = useMemo(() => new Calc(wb), [wb]);
  const cond = useMemo(() => (sheet.conditional?.length ? new CondEval(sheet, sheetIndex, calc) : null), [sheet, sheetIndex, calc]);
  if (!layout) return <div className="sheet-paper__empty">인쇄할 내용이 없습니다.</div>;
  const mdw = digitWidth(wb.defaultFont);
  const page = layout.page;
  const total = layout.pages.length;
  const first = page.firstPage ?? 1;
  const ctx = { sheet: sheet.name, file, path };
  const cellTd = (r: number, c: number, rowEnd: number, colEnd: number): ReactNode => {
    const m = mergeAt(sheet, r, c);
    if (m && (m.r1 !== r || m.c1 !== c)) return null;
    const cell = getCell(sheet, r, c);
    const base = wb.styles[cell?.style ?? 0];
    const cf = cond?.at(r, c);
    const st = cf && base ? { ...base, fill: cf.fill ?? base.fill, font: { ...base.font, color: cf.color ?? base.font.color, bold: cf.bold ?? base.font.bold } } : base;
    const f = cell ? formatValue(cell.value, st?.numFmt ?? "General", wb.date1904) : { text: "" };
    const text = sheet.hideZeros && cell?.value.t === "number" && cell.value.v === 0 ? "" : f.text;
    const isNum = cell?.value.t === "number";
    const align = st?.hAlign === "center" || st?.hAlign === "centerContinuous" ? "center" : st?.hAlign === "right" ? "right" : st?.hAlign === "left" ? "left" : isNum ? "right" : "left";
    const draft = page.draft;
    const style: CSSProperties = {
      ...(draft ? {} : fontCss(st, wb.defaultFont.name)),
      ...(f.color && !draft ? { color: f.color } : {}),
      background: draft ? undefined : st?.fill,
      borderTop: !draft && st?.top ? `${EDGE[st.top.style] ?? "1px solid"} ${st.top.color}` : undefined,
      borderBottom: !draft && st?.bottom ? `${EDGE[st.bottom.style] ?? "1px solid"} ${st.bottom.color}` : undefined,
      borderLeft: !draft && st?.left ? `${EDGE[st.left.style] ?? "1px solid"} ${st.left.color}` : undefined,
      borderRight: !draft && st?.right ? `${EDGE[st.right.style] ?? "1px solid"} ${st.right.color}` : undefined,
      textAlign: align,
      verticalAlign: st?.vAlign === "top" ? "top" : st?.vAlign === "center" ? "middle" : "bottom",
      whiteSpace: st?.wrap ? "pre-wrap" : "pre",
      ...(page.gridlines ? { outline: "0.5px solid #c8c8c8", outlineOffset: -0.5 } : {}),
    };
    return (
      <td key={c} rowSpan={m ? Math.min(m.r2, rowEnd) - m.r1 + 1 : undefined} colSpan={m ? Math.min(m.c2, colEnd) - m.c1 + 1 : undefined} style={style}>
        {text}
      </td>
    );
  };
  const renderPage = (p: PrintPage, k: number) => {
    const rowsList: number[] = [];
    const colsList: number[] = [];
    const tr = layout.titleRows;
    const tc = layout.titleCols;
    // 인쇄 제목: 이 쪽 위 · 왼쪽에 다시 (이미 쪽 안에 있으면 그대로)
    if (tr) for (let r = tr[0]; r <= tr[1]; r++) if (r < p.rows[0]) rowsList.push(r);
    for (let r = p.rows[0]; r <= p.rows[1]; r++) rowsList.push(r);
    if (tc) for (let c = tc[0]; c <= tc[1]; c++) if (c < p.cols[0]) colsList.push(c);
    for (let c = p.cols[0]; c <= p.cols[1]; c++) colsList.push(c);
    const widths = colsList.map((c) => colPx(sheet, c, mdw));
    const tableW = widths.reduce((a, b) => a + b, 0) + (page.headings ? 32 : 0);
    const pageNo = first + p.n - 1;
    const isFirst = p.n === 1;
    const even = pageNo % 2 === 0;
    const header = page.differentFirst && isFirst ? page.firstHeader : page.differentOddEven && even ? page.evenHeader : page.header;
    const footer = page.differentFirst && isFirst ? page.firstFooter : page.differentOddEven && even ? page.evenFooter : page.footer;
    const [ml, mr, mt, mb, mh, mf] = layout.margins;
    return (
      <div key={k} className={`sheet-paper${screen ? " sheet-paper--screen" : ""}`} style={{ width: `${layout.paperW}in`, height: `${layout.paperH - 0.02}in`, filter: page.blackAndWhite ? "grayscale(1)" : undefined }}>
        <HfLine code={header} page={pageNo} pages={total + first - 1} ctx={ctx} top margin={mh} />
        <div
          className="sheet-paper__body"
          style={{ left: `${ml}in`, right: `${mr}in`, top: `${mt}in`, bottom: `${mb}in`, justifyContent: page.centerH ? "center" : "flex-start", alignItems: page.centerV ? "center" : "flex-start" }}
        >
          <table style={{ zoom: layout.scale, width: tableW } as CSSProperties}>
            <colgroup>
              {page.headings && <col style={{ width: 32 }} />}
              {widths.map((w, i) => (w > 0 ? <col key={i} style={{ width: w }} /> : null))}
            </colgroup>
            <tbody>
              {page.headings && (
                <tr className="sheet-paper__heads">
                  <td />
                  {colsList.map((c, i) => (widths[i] > 0 ? <td key={c}>{colLetters(c)}</td> : null))}
                </tr>
              )}
              {rowsList.map((r) => {
                const h = rowPx(sheet, r);
                if (h === 0) return null;
                const rowEnd = r <= p.rows[1] && r >= p.rows[0] ? p.rows[1] : r;
                return (
                  <tr key={r} style={{ height: h }}>
                    {page.headings && <td className="sheet-paper__rowhead">{r + 1}</td>}
                    {colsList.map((c, i) => (widths[i] > 0 ? cellTd(r, c, rowEnd, c >= p.cols[0] ? p.cols[1] : c) : null))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <HfLine code={footer} page={pageNo} pages={total + first - 1} ctx={ctx} top={false} margin={mf} />
        {screen && <span className="sheet-paper__no">{pageNo} 페이지</span>}
      </div>
    );
  };
  return <>{layout.pages.map(renderPage)}</>;
}

/** 페이지 레이아웃 보기 (화면) */
export function PageLayoutView(props: Omit<PagesProps, "screen">) {
  return (
    <div className="sheet-layout-view">
      <SheetPages {...props} screen />
    </div>
  );
}

/** 시트 인쇄: 쪽마다 머리글 · 바닥글 · 인쇄 제목을 붙여 인쇄하고 닫는다 */
export default function PrintSheet({ wb, sheet, sheetIndex, onDone, file, path }: { wb: Workbook; sheet: Sheet; sheetIndex: number; onDone: () => void; file?: string; path?: string }) {
  const done = useRef(onDone);
  done.current = onDone;
  const layout: PageLayout | null = useMemo(() => layoutPages(wb, sheetIndex), [wb, sheetIndex]);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      await document.fonts?.ready;
      if (cancelled) return;
      const finish = () => {
        window.removeEventListener("afterprint", finish);
        done.current();
      };
      window.addEventListener("afterprint", finish);
      window.print();
    })();
    return () => {
      cancelled = true;
    };
  }, []);
  return createPortal(
    <div className="print-root sheet-print" aria-hidden>
      <style>{`@page { size: ${layout?.css ?? "A4"} ${layout?.landscape ? "landscape" : "portrait"}; margin: 0; }`}</style>
      <SheetPages wb={wb} sheet={sheet} sheetIndex={sheetIndex} file={file} path={path} />
    </div>,
    document.body,
  );
}
