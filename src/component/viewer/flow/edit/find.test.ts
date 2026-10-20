import { describe, expect, it } from "vitest";
import { FlowDocument, Inline, Paragraph } from "../../../../types/flow";
import { findAll, nextMatch, replaceAll } from "./find";
import { getParagraph, paragraphText } from "./model";

const text = (t: string): Inline => ({ type: "text", style: 0, text: t });
const para = (...inlines: Inline[]): Paragraph => ({ style: 0, charStyle: 0, pageBreak: false, inlines });
const cell = (p: Paragraph) => ({
  colSpan: 1,
  rowSpan: 1,
  width: 1,
  height: 1,
  borderFill: null,
  vAlign: "top" as const,
  padding: [0, 0, 0, 0] as [number, number, number, number],
  paragraphs: [p],
});

function doc(...paragraphs: Paragraph[]): FlowDocument {
  return {
    sections: [
      {
        page: { width: 1, height: 1, margin: { top: 0, bottom: 0, left: 0, right: 0, header: 0, footer: 0 } },
        paragraphs,
        headers: [],
        footers: [],
        pageNumber: null,
        columns: null,
      },
    ],
    charStyles: { 0: { size: 10, color: "#000000", shade: null, bold: false, italic: false, underline: false, strike: false, superscript: false, subscript: false, letterSpacing: 0, fonts: [], serif: false } },
    paraStyles: {},
    borderFills: {},
    images: {},
    copyProtected: false,
  };
}

const table: Inline = { type: "table", width: 1, colWidths: [1, 1], borderFill: null, rows: [[cell(para(text("사과 배"))), cell(para(text("Apple")))]], repeatRows: 0, caption: null };
const d = doc(para(text("사과는 사과다")), para(text("앞"), table, text("사과 뒤")), para(text("pineapple APPLE")));

describe("찾기 · 바꾸기", () => {
  it("본문과 표 칸을 문서 순서대로 찾는다", () => {
    const found = findAll(d, "사과");
    expect(found.map((m) => `${m.path}@${m.start}`)).toEqual(["0:0@0", "0:0@4", "0:1@2", "0:1/1.0.0:0@0"]);
  });

  it("대소문자 · 온전한 낱말", () => {
    expect(findAll(d, "apple")).toHaveLength(3);
    expect(findAll(d, "apple", { matchCase: true })).toHaveLength(1);
    expect(findAll(d, "apple", { wholeWord: true }).map((m) => m.path)).toEqual(["0:1/1.0.1:0", "0:2"]);
  });

  it("모두 바꾸기는 같은 문단 안 여러 곳도 어긋나지 않게 바꾼다", () => {
    const r = replaceAll(d, findAll(d, "사과"), "감");
    expect(r.count).toBe(4);
    expect(paragraphText(getParagraph(r.doc, "0:0")!)).toBe("감는 감다");
    expect(paragraphText(getParagraph(r.doc, "0:1/1.0.0:0")!)).toBe("감 배");
  });

  it("커서 다음 · 앞의 찾은 곳", () => {
    const found = findAll(d, "사과");
    const order = ["0:0", "0:1", "0:1/1.0.0:0", "0:1/1.0.1:0", "0:2"];
    expect(nextMatch(found, order, { path: "0:0", offset: 1 }, 1)).toBe(1);
    expect(nextMatch(found, order, { path: "0:0", offset: 1 }, -1)).toBe(0);
    expect(nextMatch(found, order, { path: "0:2", offset: 0 }, 1)).toBe(0);
  });
});
