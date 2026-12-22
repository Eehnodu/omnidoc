import { describe, expect, it } from "vitest";
import { Cell, CharStyle, FlowDocument, Inline, Paragraph, ParaStyle } from "../../types/flow";
import { flowToHtml, flowToMarkdown, flowToText, tableGrid, usedImages } from "./flowExport";

const char = (patch: Partial<CharStyle> = {}): CharStyle => ({ size: 10, color: "#000000", shade: null, bold: false, italic: false, underline: false, strike: false, superscript: false, subscript: false, letterSpacing: 0, fonts: [], serif: false, ...patch });
const paraStyle = (patch: Partial<ParaStyle> = {}): ParaStyle => ({ align: "left", indent: 0, left: 0, right: 0, before: 0, after: 0, lineSpacing: { kind: "percent", value: 160 }, pageBreakBefore: false, bullet: null, borderFill: null, borderOffset: [0, 0, 0, 0], tabs: [], autoTabRight: false, ...patch });
const para = (inlines: Inline[], patch: Partial<Paragraph> = {}): Paragraph => ({ style: 0, charStyle: 0, pageBreak: false, inlines, ...patch });
const text = (t: string, style = 0, link?: string): Inline => ({ type: "text", style, text: t, link });
const cell = (t: string, patch: Partial<Cell> = {}): Cell => ({ colSpan: 1, rowSpan: 1, width: 3000, height: 1000, borderFill: null, vAlign: "middle", padding: [0, 0, 0, 0], paragraphs: [para([text(t)])], ...patch });

function sample(): FlowDocument {
  const table: Inline = {
    type: "table",
    width: 9000,
    colWidths: [3000, 3000, 3000],
    borderFill: null,
    repeatRows: 0,
    caption: null,
    rows: [
      [cell("이름"), cell("값", { colSpan: 2 })],
      [cell("가|나", { rowSpan: 2 }), cell("1"), cell("2")],
      [cell("3"), cell("4", { borderFill: 1 })],
    ],
  };
  const picture: Inline = { type: "shape", kind: { type: "picture", image: "img1", clip: null }, width: 7500, height: 3750, x: 0, y: 0, placement: null, line: null, fill: null, shadow: null, text: null, rotation: 0 };
  return {
    sections: [
      {
        page: { width: 59528, height: 84188, margin: { top: 5000, bottom: 5000, left: 8504, right: 8504, header: 0, footer: 0 } },
        headers: [{ apply: "both", paragraphs: [para([text("머리말")])], vAlign: "top" }],
        footers: [],
        pageNumber: null,
        columns: null,
        paragraphs: [
          para([text("큰 제목", 1)]),
          para([text("보통 글 "), text("굵게 ", 2), text("기울임", 3), text("과 "), text("링크", 0, "https://example.com/a b")]),
          para([text("첫째")], { marker: "1." }),
          para([text("점")], { style: 1 }),
          para([text("각주가 달린 글"), { type: "note", style: 0, endnote: false, paragraphs: [para([{ type: "autoNumber", style: 0, kind: "footnote", format: "digit", number: 1, prefix: "", suffix: ")" }, text("각주 내용")])] }]),
          para([table]),
          para([picture, text("그림 옆 글 * 별")]),
          para([text("# 제목 아님")]),
          para([text("본문에 "), text("큰 글자", 1), text(" 가 섞였다")]),
          para([text("내어쓰기")], { style: 2 }),
          para([]),
        ],
      },
    ],
    charStyles: { 0: char(), 1: char({ size: 20, bold: true }), 2: char({ bold: true }), 3: char({ italic: true, color: "#ff0000" }) },
    paraStyles: { 0: paraStyle(), 1: paraStyle({ bullet: "•", align: "center" }), 2: paraStyle({ left: 1000, indent: -2000 }) },
    borderFills: { 1: { left: null, right: null, top: null, bottom: null, background: "#ffff00" } },
    images: { img1: "data:image/png;base64,AAAA" },
    copyProtected: false,
  };
}

describe("한글 · Word → 글 · 마크다운 · HTML", () => {
  it("합친 칸 자리를 비워 줄 × 칸을 맞춘다", () => {
    const t = sample().sections[0].paragraphs[5].inlines[0];
    if (t.type !== "table") throw new Error("표가 아니다");
    const grid = tableGrid(t).map((row) => row.map((c) => (c ? c.paragraphs[0].inlines.map((i) => (i.type === "text" ? i.text : "")).join("") : null)));
    expect(grid).toEqual([
      ["이름", "값", null],
      ["가|나", "1", "2"],
      [null, "3", "4"],
    ]);
  });

  it("글: 본문만, 표는 탭으로, 각주는 끝에", () => {
    const { text: out, notes } = flowToText(sample());
    const lines = out.split("\r\n");
    expect(lines[0]).toBe("큰 제목");
    expect(lines).toContain("1. 첫째");
    expect(lines).toContain("• 점");
    expect(lines).toContain("각주가 달린 글1");
    expect(lines).toContain("이름\t값\t");
    expect(lines).toContain("\t3\t4");
    expect(lines).toContain("[1] 각주 내용");
    expect(out).not.toContain("머리말");
    expect(notes).toContain("그림은 옮기지 않았습니다");
  });

  it("마크다운: 큰 글자는 제목, 굵게 · 기울임 · 링크 · 표 · 각주", () => {
    const { text: out } = flowToMarkdown(sample());
    expect(out).toContain("# 큰 제목\n");
    expect(out).toContain("보통 글 **굵게** *기울임*과 [링크](https://example.com/a%20b)");
    expect(out).toContain("1. 첫째");
    expect(out).toContain("- 점");
    expect(out).toContain("각주가 달린 글[^1]");
    expect(out).toContain("[^1]: 각주 내용");
    expect(out).toContain("| 이름 | 값 |   |\n| --- | --- | --- |\n| 가\\|나 | 1 | 2 |\n|   | 3 | 4 |");
    expect(out).toContain("그림 옆 글 \\* 별");
    expect(out).toContain("\\# 제목 아님");
    expect(out).toContain("\n본문에 **큰 글자** 가 섞였다\n");
  });

  it("HTML: 모양 · 합친 칸 · 그림을 한 파일에", () => {
    const doc = sample();
    expect(usedImages(doc)).toEqual(["img1"]);
    const { text: out, notes } = flowToHtml(doc, "보고서 <1>", { img1: "data:image/png;base64,AAAA" });
    expect(out).toContain("<title>보고서 &lt;1&gt;</title>");
    expect(out).toContain('<span style="font-size:20pt;font-weight:bold">큰 제목</span>');
    expect(out).toContain('<span style="color:#ff0000;font-style:italic">기울임</span>');
    expect(out).toContain('<a href="https://example.com/a b">링크</a>');
    expect(out).toContain('<p style="text-align:center">• 점</p>');
    expect(out).toContain("font-size: 10pt;");
    expect(out).toContain('<p style="margin-left:30pt;text-indent:-20pt">내어쓰기</p>');
    expect(out).toContain('colspan="2"');
    expect(out).toContain('rowspan="2"');
    expect(out).toContain("background:#ffff00");
    expect(out).toContain('<img src="data:image/png;base64,AAAA" width="100" height="50" alt="">');
    expect(out).toContain('<div class="note"><sup>1</sup> <p>각주 내용</p></div>');
    expect(notes).toEqual([]);
    expect(flowToHtml(doc, "x", {}).notes).toContain("일부 그림은 옮기지 못했습니다");
  });
});
