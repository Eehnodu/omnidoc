import { CSSProperties, ReactNode, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { Sheet, Workbook } from "../../../types/sheet";
import { CondEval } from "./conditional";
import { Calc, colPx, digitWidth, extent, getCell, mergeAt, rowPx } from "./model";
import { formatValue } from "./numfmt";
import { fontCss } from "./SheetGrid";

const EDGE: Record<string, string> = {
  thin: "1px solid",
  hair: "1px solid",
  medium: "2px solid",
  thick: "3px solid",
  dashed: "1px dashed",
  dotted: "1px dotted",
  double: "3px double",
};

/** 시트 인쇄: 쓰는 범위를 표로 그려 인쇄하고 닫는다 (용지 너비에 맞춰 가로 방향 · 축소) */
export default function PrintSheet({ wb, sheet, sheetIndex, onDone }: { wb: Workbook; sheet: Sheet; sheetIndex: number; onDone: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const done = useRef(onDone);
  done.current = onDone;
  const ext = extent(sheet);
  const mdw = digitWidth(wb.defaultFont);
  const widths = Array.from({ length: Math.max(1, ext.cols) }, (_, c) => colPx(sheet, c, mdw));
  const total = widths.reduce((a, b) => a + b, 0);
  // A4 인쇄 가능 너비 (여백 0.7인치): 세로 약 680px, 가로 약 1000px
  const landscape = total > 680;
  const usable = landscape ? 1000 : 680;
  const scale = Math.min(1, usable / Math.max(1, total));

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
  for (let r = 0; r < ext.rows; r++) {
    const h = rowPx(sheet, r);
    if (h === 0) continue;
    const cells: ReactNode[] = [];
    for (let c = 0; c < ext.cols; c++) {
      if (widths[c] === 0) continue;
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
      };
      cells.push(
        <td key={c} rowSpan={m ? m.r2 - m.r1 + 1 : undefined} colSpan={m ? m.c2 - m.c1 + 1 : undefined} style={style}>
          {f.text}
        </td>,
      );
    }
    rows.push(
      <tr key={r} style={{ height: h }}>
        {cells}
      </tr>,
    );
  }

  return createPortal(
    <div ref={ref} className="print-root sheet-print" aria-hidden>
      <style>{`@page { size: A4 ${landscape ? "landscape" : "portrait"}; margin: 18mm 15mm; }`}</style>
      <table style={{ zoom: scale, width: total } as CSSProperties}>
        <colgroup>
          {widths.map((w, c) => (w > 0 ? <col key={c} style={{ width: w }} /> : null))}
        </colgroup>
        <tbody>{rows}</tbody>
      </table>
    </div>,
    document.body,
  );
}
