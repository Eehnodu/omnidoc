import { describe, expect, it } from "vitest";
import { FlowDocument, ListDef, Paragraph, ParaStyle } from "../../../types/flow";
import { nextLabel, withListMarkers } from "./lists";

const DEF: ListDef = {
  levels: [
    { text: "%1.", format: "digit", start: 1 },
    { text: "%2.", format: "hangul", start: 1 },
    { text: "%1.%2.%3", format: "romanLower", start: 1, legal: true },
  ],
};

const para = (style: number, text = "x"): Paragraph => ({ style, charStyle: 0, pageBreak: false, inlines: [{ type: "text", style: 0, text }] }) as Paragraph;
const pstyle = (list: ParaStyle["list"]): ParaStyle => ({ list, bullet: null }) as unknown as ParaStyle;

describe("문단 번호", () => {
  it("수준별로 세고 아래 수준은 다시 센다", () => {
    const c: (number | undefined)[] = [];
    expect([0, 1, 1, 0, 1].map((l) => nextLabel(DEF, l, c))).toEqual(["1.", "가.", "나.", "2.", "가."]);
  });

  it("법률 스타일은 윗수준을 아라비아 숫자로", () => {
    const c: (number | undefined)[] = [];
    nextLabel(DEF, 0, c);
    nextLabel(DEF, 1, c);
    expect(nextLabel(DEF, 2, c)).toBe("1.1.i");
  });

  it("편집으로 문단을 넣으면 번호를 다시 매기고, 번호를 끈 문단은 번호를 지운다", () => {
    const doc = {
      sections: [{ paragraphs: [para(1), para(1), para(0), para(1)] }],
      paraStyles: { 0: pstyle(null), 1: pstyle({ id: "a", level: 0 }) },
      lists: { a: DEF },
    } as unknown as FlowDocument;
    doc.sections[0].paragraphs[2].marker = "2.";
    const out = withListMarkers(doc);
    expect(out.sections[0].paragraphs.map((p) => p.marker)).toEqual(["1.", "2.", undefined, "3."]);
    // 같은 번호면 전에 만든 문단을 다시 쓴다
    expect(withListMarkers(doc).sections[0].paragraphs[0]).toBe(out.sections[0].paragraphs[0]);
  });
});
