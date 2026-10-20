import { describe, expect, it } from "vitest";
import { CharStyle, FlowDocument, Inline, Paragraph, ParaStyle } from "../../../../types/flow";
import {
  applyCharStyle,
  applyLink,
  applyMark,
  applyParaStyle,
  backspace,
  comparePos,
  deleteForward,
  enter,
  getParagraph,
  pageBreak,
  paragraphText,
  selectedText,
  typeText,
} from "./model";

const text = (t: string, style = 0, link?: string): Inline => ({ type: "text", style, text: t, ...(link ? { link } : {}) });
const hidden: Inline = { type: "hidden", src: { part: 1, start: 0, end: 10 } };
const para = (...inlines: Inline[]): Paragraph => ({ style: 0, charStyle: 0, pageBreak: false, inlines, src: { part: 1, start: 0, end: 1 } });

const charStyle: CharStyle = {
  size: 10,
  color: "#000000",
  shade: null,
  bold: false,
  italic: false,
  underline: false,
  strike: false,
  superscript: false,
  subscript: false,
  letterSpacing: 0,
  fonts: [],
  serif: false,
  src: { part: 0, start: 0, end: 1 },
};
const paraStyle: ParaStyle = {
  align: "justify",
  indent: 0,
  left: 0,
  right: 0,
  before: 0,
  after: 0,
  lineSpacing: { kind: "percent", value: 160 },
  pageBreakBefore: false,
  bullet: null,
  borderFill: null,
  borderOffset: [0, 0, 0, 0],
  tabs: [],
  autoTabRight: false,
  src: { part: 0, start: 0, end: 1 },
};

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
    charStyles: { 0: charStyle },
    paraStyles: { 0: paraStyle },
    borderFills: {},
    images: {},
    copyProtected: false,
  };
}

const at = (path: string, offset: number) => ({ anchor: { path, offset }, focus: { path, offset } });
const texts = (d: FlowDocument) => d.sections[0].paragraphs.map(paragraphText);

describe("편집 모델", () => {
  it("글을 넣으면 앞 글자 모양을 이어받고 문단을 고친 것으로 표시한다", () => {
    const d = doc(para(hidden, text("가나다")));
    const r = typeText(d, at("0:0", 1), "X");
    expect(texts(r.doc)).toEqual(["가X나다"]);
    expect(r.sel.focus).toEqual({ path: "0:0", offset: 2 });
    expect(r.doc.sections[0].paragraphs[0].dirty).toBe(true);
    // 구역 정의 같은 그리지 않는 조각은 맨 앞에 그대로
    expect(r.doc.sections[0].paragraphs[0].inlines[0]).toBe(hidden);
  });

  it("Enter로 나누고 Backspace로 다시 합친다", () => {
    const d = doc(para(hidden, text("가나다라")));
    const split = enter(d, at("0:0", 2));
    expect(texts(split.doc)).toEqual(["가나", "다라"]);
    expect(split.doc.sections[0].paragraphs[1].src).toBeUndefined();
    expect(split.doc.sections[0].paragraphs[0].inlines[0]).toBe(hidden);
    const merged = backspace(split.doc, split.sel);
    expect(texts(merged.doc)).toEqual(["가나다라"]);
    expect(merged.sel.focus).toEqual({ path: "0:0", offset: 2 });
  });

  it("여러 문단에 걸친 선택을 지우고 그 자리에 여러 줄을 붙여 넣는다", () => {
    const d = doc(para(text("하나")), para(text("둘")), para(text("셋넷")));
    const sel = { anchor: { path: "0:0", offset: 1 }, focus: { path: "0:2", offset: 1 } };
    expect(selectedText(d, sel)).toBe("나\n둘\n셋");
    const r = typeText(d, sel, "A\nB");
    expect(texts(r.doc)).toEqual(["하A", "B넷"]);
    expect(r.sel.focus).toEqual({ path: "0:1", offset: 1 });
  });

  it("Delete는 다음 문단을 당겨 붙인다", () => {
    const d = doc(para(text("앞")), para(text("뒤")));
    expect(texts(deleteForward(d, at("0:0", 1)).doc)).toEqual(["앞뒤"]);
  });

  it("링크 한가운데에 넣으면 링크, 끝에 이어 쓰면 일반 글자", () => {
    const d = doc(para(text("누리집", 0, "https://a.kr")));
    const mid = typeText(d, at("0:0", 1), "x").doc.sections[0].paragraphs[0].inlines;
    expect(mid).toEqual([text("누x리집", 0, "https://a.kr")]);
    const end = typeText(d, at("0:0", 3), "y").doc.sections[0].paragraphs[0].inlines;
    expect(end).toEqual([text("누리집", 0, "https://a.kr"), text("y")]);
  });

  it("글자 모양은 새 번호로 만들고 같은 모양은 다시 쓴다", () => {
    const d = doc(para(text("가나다라")));
    const r1 = applyCharStyle(d, { anchor: { path: "0:0", offset: 1 }, focus: { path: "0:0", offset: 3 } }, { bold: true });
    const inl = r1.doc.sections[0].paragraphs[0].inlines;
    expect(inl.map((i) => (i.type === "text" ? [i.text, i.style] : null))).toEqual([
      ["가", 0],
      ["나다", 1],
      ["라", 0],
    ]);
    expect(r1.doc.charStyles[1]).toMatchObject({ bold: true, base: 0, src: undefined });
    // 같은 굵게를 다시 하면 새 모양을 만들지 않는다
    const r2 = applyCharStyle(r1.doc, { anchor: { path: "0:0", offset: 3 }, focus: { path: "0:0", offset: 4 } }, { bold: true });
    expect(Object.keys(r2.doc.charStyles)).toHaveLength(2);
    expect(paragraphText(getParagraph(r2.doc, "0:0")!)).toBe("가나다라");
  });

  it("문단 모양은 걸친 문단마다 바꾼다", () => {
    const d = doc(para(text("a")), para(text("b")));
    const r = applyParaStyle(d, { anchor: { path: "0:0", offset: 0 }, focus: { path: "0:1", offset: 0 } }, { align: "center" });
    expect(r.doc.sections[0].paragraphs.map((p) => p.style)).toEqual([1, 1]);
    expect(r.doc.paraStyles[1].align).toBe("center");
  });

  it("표 칸 안 문단을 고치면 바깥 문단은 고친 것으로 표시하지 않는다", () => {
    const cell = { colSpan: 1, rowSpan: 1, width: 1, height: 1, borderFill: null, vAlign: "top" as const, padding: [0, 0, 0, 0] as [number, number, number, number], paragraphs: [para(text("칸"))] };
    const table: Inline = { type: "table", width: 1, colWidths: [1], borderFill: null, rows: [[cell]], repeatRows: 0, caption: null };
    const d = doc(para(table));
    const r = typeText(d, at("0:0/0.0.0:0", 1), "!");
    const outer = r.doc.sections[0].paragraphs[0];
    expect(outer.dirty).toBeUndefined();
    expect(paragraphText(getParagraph(r.doc, "0:0/0.0.0:0")!)).toBe("칸!");
  });

  it("본문에서 표 칸으로 넘긴 선택은 표 앞까지만 지운다 (구역 끝까지 지우지 않는다)", () => {
    const cell = { colSpan: 1, rowSpan: 1, width: 1, height: 1, borderFill: null, vAlign: "top" as const, padding: [0, 0, 0, 0] as [number, number, number, number], paragraphs: [para(text("칸"))] };
    const table: Inline = { type: "table", width: 1, colWidths: [1], borderFill: null, rows: [[cell]], repeatRows: 0, caption: null };
    const d = doc(para(text("하나")), para(text("둘")), para(table), para(text("넷")));
    const r = typeText(d, { anchor: { path: "0:0", offset: 1 }, focus: { path: "0:2/0.0.0:0", offset: 1 } }, "X");
    expect(texts(r.doc)).toEqual(["하X", "￼", "넷"]);
    // 머리말처럼 아예 다른 목록이면 시작 문단 끝까지만
    const h = typeText(d, { anchor: { path: "0:0", offset: 1 }, focus: { path: "0.h0:0", offset: 0 } }, "Y");
    expect(texts(h.doc)).toEqual(["하Y", "둘", "￼", "넷"]);
  });

  it("여러 문단 글자 모양을 바꾸면 빈 문단의 글자 모양도 바뀐다", () => {
    const d = doc(para(text("a")), { ...para(), charStyle: 0 }, para(text("b")));
    const r = applyCharStyle(d, { anchor: { path: "0:0", offset: 0 }, focus: { path: "0:2", offset: 1 } }, { size: 20 });
    expect(r.doc.sections[0].paragraphs.map((p) => p.charStyle)).toEqual([1, 1, 1]);
  });

  it("묶음 안 도형의 글상자도 고친다", () => {
    const box = (t: string) => ({
      kind: { type: "rect" as const, radius: 0 },
      width: 1,
      height: 1,
      x: 0,
      y: 0,
      placement: null,
      line: null,
      fill: null,
      shadow: null,
      rotation: 0,
      text: { paragraphs: [para(text(t))], padding: [0, 0, 0, 0] as [number, number, number, number], vAlign: "top" as const },
    });
    const group: Inline = { type: "shape", ...box(""), text: null, kind: { type: "group", children: [box("하나"), box("둘")] } };
    const d = doc(para(group));
    const r = typeText(d, at("0:0/0.g1.t:0", 1), "!");
    expect(paragraphText(getParagraph(r.doc, "0:0/0.g1.t:0")!)).toBe("둘!");
    expect(paragraphText(getParagraph(r.doc, "0:0/0.g0.t:0")!)).toBe("하나");
    expect(r.doc.sections[0].paragraphs[0].dirty).toBeUndefined();
  });

  it("형광펜을 칠하고 지우며, 칠한 글자 뒤에 이어 쓰면 형광펜을 이어받는다", () => {
    const d = doc(para(text("가나다라")));
    const r = applyMark(d, { anchor: { path: "0:0", offset: 1 }, focus: { path: "0:0", offset: 3 } }, "#FFFF00");
    expect(r.doc.sections[0].paragraphs[0].inlines).toEqual([text("가"), { ...text("나다"), mark: "#FFFF00" }, text("라")]);
    const typed = typeText(r.doc, at("0:0", 3), "X");
    expect(typed.doc.sections[0].paragraphs[0].inlines[1]).toEqual({ ...text("나다X"), mark: "#FFFF00" });
    const cleared = applyMark(r.doc, { anchor: { path: "0:0", offset: 0 }, focus: { path: "0:0", offset: 4 } }, null);
    expect(cleared.doc.sections[0].paragraphs[0].inlines).toEqual([text("가나다라")]);
  });

  it("하이퍼링크: 고른 글자에 달고, 커서만 두면 그 링크 전체를 지우고, 링크 밖이면 주소를 넣는다", () => {
    const d = doc(para(text("가나다라마")));
    const linked = applyLink(d, { anchor: { path: "0:0", offset: 1 }, focus: { path: "0:0", offset: 3 } }, "https://a.kr");
    const spans = (x: FlowDocument) => x.sections[0].paragraphs[0].inlines.map((i) => (i.type === "text" ? `${i.text}|${i.link ?? ""}` : i.type));
    expect(spans(linked.doc)).toEqual(["가|", "나다|https://a.kr", "라마|"]);
    expect(spans(applyLink(linked.doc, at("0:0", 2), null).doc)).toEqual(["가나다라마|"]);
    const inserted = applyLink(d, at("0:0", 5), "https://b.kr");
    expect(spans(inserted.doc)).toEqual(["가나다라마|", "https://b.kr|https://b.kr"]);
    expect(inserted.sel.focus.offset).toBe(5 + "https://b.kr".length);
  });

  it("쪽 나누기: 가운데면 나눈 뒤 문단을, 맨 앞이면 그 문단을 새 쪽에서", () => {
    const d = doc(para(text("가나다라")), para(text("마바")));
    const mid = pageBreak(d, at("0:0", 2));
    expect(texts(mid.doc)).toEqual(["가나", "다라", "마바"]);
    expect(mid.doc.sections[0].paragraphs.map((p) => p.pageBreak)).toEqual([false, true, false]);
    expect(mid.sel.focus).toEqual({ path: "0:1", offset: 0 });
    const start = pageBreak(d, at("0:1", 0));
    expect(texts(start.doc)).toEqual(["가나다라", "마바"]);
    expect(start.doc.sections[0].paragraphs[1].pageBreak).toBe(true);
  });

  it("위치 비교는 문서 순서를 따른다", () => {
    expect(comparePos({ path: "0:2", offset: 0 }, { path: "0:10", offset: 0 })).toBeLessThan(0);
    expect(comparePos({ path: "0:2/0.1.0:0", offset: 5 }, { path: "0:3", offset: 0 })).toBeLessThan(0);
  });
});
