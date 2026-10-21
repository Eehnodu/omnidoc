import { CSSProperties, ReactNode, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { Sheet, Workbook } from "../../../types/sheet";
import { CondEval } from "./conditional";
import { Calc, colPx, digitWidth, extent, getCell, mergeAt, rowPx } from "./model";
import { formatValue } from "./numfmt";
import { fontCss } from "./SheetGrid";
import { printName } from "./editing";
import { PAPERS } from "./EditDialogs";
import { parseRangeName } from "./model";

const EDGE: Record<string, string> = {
  thin: "1px solid",
  hair: "1px solid",
  medium: "2px solid",
  thick: "3px solid",
  dashed: "1px dashed",
  dotted: "1px dotted",
  double: "3px double",
};

/** 시트 인쇄: 인쇄 영역(없으면 쓰는 범위)을 표로 그려 인쇄하고 닫는다.
 *  페이지 설정(용지 · 방향 · 여백 · 배율 · 한 페이지에 맞추기 · 반복할 행 · 눈금선 · 가운데)을 따르고, 설정이 없으면 용지 너비에 맞춘다. */
export default function PrintSheet({ wb, sheet, sheetIndex, onDone }: { wb: Workbook; sheet: Sheet; sheetIndex: number; onDone: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const done = useRef(onDone);
  done.current = onDone;
  const ext = extent(sheet);
  const area = parseRangeName(printName(wb, sheetIndex, "Print_Area").split(",")[0] ?? "");
  const rg = area ?? { r1: 0, c1: 0, r2: Math.max(0, ext.rows - 1), c2: Math.max(0, ext.cols - 1) };
  const titles = /^(\d+):(\d+)$/.exec(printName(wb, sheetIndex, "Print_Titles"));
  const titleRows = titles ? [Number(titles[1]) - 1, Number(titles[2]) - 1] : null;
  const mdw = digitWidth(wb.defaultFont);
  const widths = Array.from({ length: rg.c2 - rg.c1 + 1 }, (_, i) => colPx(sheet, rg.c1 + i, mdw));
  const total = widths.reduce((a, b) => a + b, 0);
  const page = sheet.page;
  const paper = PAPERS.find((x) => x.id === (page?.paper ?? 9)) ?? PAPERS[0];
  const m = page?.margins ?? [0.7, 0.7, 0.75, 0.75, 0.3, 0.3];
  // 방향: 설정이 없으면 세로 너비에 안 들어갈 때 가로
  const portraitUsable = (paper.w - m[0] - m[1]) * 96;
  const landscape = page?.orientation ? page.orientation === "landscape" : total > portraitUsable;
  const usable = ((landscape ? paper.h : paper.w) - m[0] - m[1]) * 96;
  const scale = page && !page.fit && page.scale ? page.scale / 100 : page?.fit && page.fitWidth === 0 ? 1 : Math.min(1, usable / Math.max(1, total));
  const cssPaper = paper.id === 1 ? "letter" : paper.id === 5 ? "legal" : paper.label.split(" ")[0];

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

  const calc = new Calc(wb);
  const cond = sheet.conditional?.length ? new CondEval(sheet, sheetIndex, calc) : null;
  const rows: ReactNode[] = [];
  const head: ReactNode[] = [];
  const rowList = [...(titleRows ? Array.from({ length: titleRows[1] - titleRows[0] + 1 }, (_, i) => titleRows[0] + i).filter((r) => r < rg.r1 || r > rg.r2) : []), ...Array.from({ length: rg.r2 - rg.r1 + 1 }, (_, i) => rg.r1 + i)];
  for (const r of rowList) {
    const h = rowPx(sheet, r);
    if (h === 0) continue;
    const cells: ReactNode[] = [];
    for (let c = rg.c1; c <= rg.c2; c++) {
      if (widths[c - rg.c1] === 0) continue;
      const m = mergeAt(sheet, r, c);
      if (m && (m.r1 !== r || m.c1 !== c)) continue;
      const cell = getCell(sheet, r, c);
      const base = wb.styles[cell?.style ?? 0];
      const cf = cond?.at(r, c);
      const st = cf && base ? { ...base, fill: cf.fill ?? base.fill, font: { ...base.font, color: cf.color ?? base.font.color, bold: cf.bold ?? base.font.bold } } : base;
      const f = cell ? formatValue(cell.value, st?.numFmt ?? "General", wb.date1904) : { text: "" };
      const isNum = cell?.value.t === "number";
      const align = st?.hAlign === "center" || st?.hAlign === "centerContinuous" ? "center" : st?.hAlign === "right" ? "right" : st?.hAlign === "left" ? "left" : isNum ? "right" : "left";
      const style: CSSProperties = {
        ...fontCss(st, wb.defaultFont.name),
        ...(f.color ? { color: f.color } : {}),
        background: st?.fill,
        borderTop: st?.top ? `${EDGE[st.top.style] ?? "1px solid"} ${st.top.color}` : undefined,
        borderBottom: st?.bottom ? `${EDGE[st.bottom.style] ?? "1px solid"} ${st.bottom.color}` : undefined,
        borderLeft: st?.left ? `${EDGE[st.left.style] ?? "1px solid"} ${st.left.color}` : undefined,
        borderRight: st?.right ? `${EDGE[st.right.style] ?? "1px solid"} ${st.right.color}` : undefined,
        textAlign: align,
        verticalAlign: st?.vAlign === "top" ? "top" : st?.vAlign === "center" ? "middle" : "bottom",
        whiteSpace: st?.wrap ? "pre-wrap" : "pre",
        ...(page?.gridlines ? { outline: "0.5px solid #c8c8c8", outlineOffset: -0.5 } : {}),
      };
      cells.push(
        <td key={c} rowSpan={m ? m.r2 - m.r1 + 1 : undefined} colSpan={m ? m.c2 - m.c1 + 1 : undefined} style={style}>
          {f.text}
        </td>,
      );
    }
    const tr = (
      <tr key={r} style={{ height: h }}>
        {cells}
      </tr>
    );
    // 반복할 행은 머리 부분(쪽마다 다시 찍힌다)에
    if (titleRows && r >= titleRows[0] && r <= titleRows[1]) head.push(tr);
    else rows.push(tr);
  }

  return createPortal(
    <div ref={ref} className="print-root sheet-print" aria-hidden>
      <style>{`@page { size: ${cssPaper} ${landscape ? "landscape" : "portrait"}; margin: ${m[2]}in ${m[1]}in ${m[3]}in ${m[0]}in; }`}</style>
      <table style={{ zoom: scale, width: total, margin: page?.centerH ? "0 auto" : undefined } as CSSProperties}>
        <colgroup>
          {widths.map((w, c) => (w > 0 ? <col key={c} style={{ width: w }} /> : null))}
        </colgroup>
        {head.length > 0 && <thead>{head}</thead>}
        <tbody>{rows}</tbody>
      </table>
    </div>,
    document.body,
  );
}
