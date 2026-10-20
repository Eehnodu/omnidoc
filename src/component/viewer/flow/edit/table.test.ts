import { describe, expect, it } from "vitest";
import { Cell, FlowDocument, Inline, Paragraph, Table } from "../../../../types/flow";
import { deleteColumn, deleteRow, insertColumn, insertRow, insertTable, mergeCells, place, splitCell, tableCommand } from "./table";
import { getParagraph, paragraphText } from "./model";

const text = (t: string): Inline => ({ type: "text", style: 0, text: t });
const para = (...inlines: Inline[]): Paragraph => ({ style: 0, charStyle: 0, pageBreak: false, inlines });
const cell = (t: string, rowSpan = 1, colSpan = 1): Cell => ({
  colSpan,
  rowSpan,
  width: 1000 * colSpan,
  height: 500,
  borderFill: null,
  vAlign: "middle",
  padding: [0, 0, 0, 0],
  paragraphs: [para(text(t))],
});
const grid = (t: Table) => t.rows.map((r) => r.map((c) => paragraphText(c.paragraphs[0]) + (c.rowSpan > 1 || c.colSpan > 1 ? `(${c.rowSpan}x${c.colSpan})` : "")));

// a b c / d e f / g h i
const t3: Table = {
  width: 3000,
  colWidths: [1000, 1000, 1000],
  borderFill: null,
  rows: [
    [cell("a"), cell("b"), cell("c")],
    [cell("d"), cell("e"), cell("f")],
    [cell("g"), cell("h"), cell("i")],
  ],
  repeatRows: 0,
  caption: null,
};

describe("표 편집", () => {
  it("줄 · 칸을 넣고 지운다", () => {
    expect(grid(insertRow(t3, 1))).toEqual([["a", "b", "c"], ["", "", ""], ["d", "e", "f"], ["g", "h", "i"]]);
    expect(grid(deleteRow(t3, 0))).toEqual([["d", "e", "f"], ["g", "h", "i"]]);
    const wide = insertColumn(t3, 3);
    expect(grid(wide)[0]).toEqual(["a", "b", "c", ""]);
    expect(wide.width).toBe(3000);
    expect(wide.colWidths).toEqual([1000, 1000, 500, 500]);
    expect(grid(deleteColumn(t3, 1))).toEqual([["a", "c"], ["d", "f"], ["g", "i"]]);
    expect(insertRow(t3, 0).dirty).toBe(true);
  });

  it("셀을 합치고 나눈다", () => {
    const merged = mergeCells(t3, 0, 0, 1, 1);
    expect(grid(merged)).toEqual([["a(2x2)", "c"], ["f"], ["g", "h", "i"]]);
    // 합친 칸에 내용이 모인다
    expect(merged.rows[0][0].paragraphs.map(paragraphText)).toEqual(["a", "b", "d", "e"]);
    const back = splitCell(merged, 0, 0);
    expect(grid(back)).toEqual([["a", "", "c"], ["", "", "f"], ["g", "h", "i"]]);
  });

  it("병합 칸이 걸친 줄 · 칸 넣기와 지우기", () => {
    const merged = mergeCells(t3, 0, 0, 1, 0); // a를 두 줄로
    expect(grid(insertRow(merged, 1))).toEqual([["a(3x1)", "b", "c"], ["", ""], ["e", "f"], ["g", "h", "i"]]);
    expect(grid(deleteRow(merged, 0))).toEqual([["a", "e", "f"], ["g", "h", "i"]]);
    expect(place(merged).map((p) => [p.r, p.c])).toEqual([
      [0, 0],
      [0, 1],
      [0, 2],
      [1, 1],
      [1, 2],
      [2, 0],
      [2, 1],
      [2, 2],
    ]);
  });

  it("문서에 표를 만들고 명령으로 고친다", () => {
    const doc: FlowDocument = {
      sections: [
        {
          page: { width: 59528, height: 84186, margin: { top: 0, bottom: 0, left: 8504, right: 8504, header: 0, footer: 0 } },
          paragraphs: [para(text("앞뒤"))],
          headers: [],
          footers: [],
          pageNumber: null,
          columns: null,
        },
      ],
      charStyles: {},
      paraStyles: {},
      borderFills: {},
      images: {},
      copyProtected: false,
    };
    const at = { path: "0:0", offset: 1 };
    const r = insertTable(doc, { anchor: at, focus: at }, 2, 3);
    const ps = r.doc.sections[0].paragraphs;
    expect(ps.map(paragraphText)).toEqual(["앞", "￼", "뒤"]);
    expect(r.sel.focus.path).toBe("0:1/0.0.0:0");
    const table = ps[1].inlines[0] as Extract<Inline, { type: "table" }>;
    expect(table.colWidths.reduce((a, b) => a + b, 0)).toBe(table.width);
    expect(Object.keys(r.doc.borderFills)).toHaveLength(1);

    const below = tableCommand(r.doc, r.sel, "rowBelow");
    const t2 = getParagraph(below.doc, "0:1")!.inlines[0] as Table;
    expect(t2.rows).toHaveLength(3);
    expect(below.sel.focus.path).toBe("0:1/0.1.0:0");
    const gone = tableCommand(below.doc, below.sel, "deleteTable");
    expect(getParagraph(gone.doc, "0:1")!.inlines).toHaveLength(0);

    // 글 뒤에 놓인 표를 지우면 커서는 그 글 끝 (조각 번호가 아니라 글자 위치)
    const mixed = insertTable(doc, { anchor: { path: "0:0", offset: 2 }, focus: { path: "0:0", offset: 2 } }, 1, 1);
    const withText = { ...mixed.doc, sections: [{ ...mixed.doc.sections[0], paragraphs: [{ ...mixed.doc.sections[0].paragraphs[1], inlines: [text("Hello"), ...mixed.doc.sections[0].paragraphs[1].inlines] }] }] };
    const removed = tableCommand(withText, { anchor: { path: "0:0/1.0.0:0", offset: 0 }, focus: { path: "0:0/1.0.0:0", offset: 0 } }, "deleteTable");
    expect(removed.sel.focus).toEqual({ path: "0:0", offset: 5 });
  });
});
