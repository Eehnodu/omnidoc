import { FlowDocument, Inline, Paragraph, Section, Shape } from "../../../types/flow";

type Note = Extract<Inline, { type: "note" }>;

/** 문단들(표 칸 · 글상자 안 포함)에서 각주 · 미주를 나온 순서대로 모은다 */
function collectNotes(paragraphs: Paragraph[], out: Note[]) {
  const visitShape = (shape: Shape) => {
    if (shape.text) collectNotes(shape.text.paragraphs, out);
    if (shape.kind.type === "group") shape.kind.children.forEach(visitShape);
  };
  for (const p of paragraphs) {
    for (const inline of p.inlines) {
      if (inline.type === "note") out.push(inline);
      else if (inline.type === "table") inline.rows.flat().forEach((c) => collectNotes(c.paragraphs, out));
      else if (inline.type === "shape") visitShape(inline);
    }
  }
}

/** 구분선 문단: 본문 폭 1/3 길이의 가는 선 */
function separator(section: Section, style: number): Paragraph {
  const m = section.page.margin;
  const line: Shape = {
    kind: { type: "line", x1: 0, y1: 0, x2: 1, y2: 0 },
    width: Math.round((section.page.width - m.left - m.right) / 3),
    height: 0,
    x: 0,
    y: 0,
    placement: null,
    line: { color: "#000000", width: 33, style: "solid" },
    fill: null,
    shadow: null,
    text: null,
    rotation: 0,
  };
  return { style: 0, charStyle: style, pageBreak: false, inlines: [{ type: "shape", ...line }] };
}

function noteParagraphs(note: Note, number: number): Paragraph[] {
  const [first, ...rest] = note.paragraphs;
  if (!first) return [];
  // 한글은 주석 첫머리에 번호(자동 번호)를 넣어 두므로, 이미 있으면 따로 붙이지 않는다
  const hasNumber = first.inlines.some((i) => i.type === "autoNumber" && (i.kind === "footnote" || i.kind === "endnote"));
  if (hasNumber) return [{ ...first, pageBreak: false }, ...rest];
  const label = note.endnote ? `${number}. ` : `${number}) `;
  return [{ ...first, pageBreak: false, inlines: [{ type: "text", style: first.charStyle, text: label }, ...first.inlines] }, ...rest];
}

/**
 * 각주는 그 구역 끝에, 미주는 문서 끝에 문단으로 이어 붙인다. 쪽 배치가 이 문단들까지 함께 재므로
 * 본문과 겹치지 않는다. (한글처럼 각주가 있는 쪽 아래에 두려면 쪽마다 자리를 미리 비워야 해서 아직 하지 않음)
 */
export function withNotes(doc: FlowDocument): { doc: FlowDocument; numbers: Map<object, number> } {
  const numbers = new Map<object, number>();
  let footnoteCount = 0;
  let endnoteCount = 0;
  const endnotes: Paragraph[] = [];

  const sections = doc.sections.map((section) => {
    const notes: Note[] = [];
    collectNotes(section.paragraphs, notes);
    const footnotes: Paragraph[] = [];
    for (const note of notes) {
      if (note.endnote) {
        numbers.set(note, ++endnoteCount);
        endnotes.push(...noteParagraphs(note, endnoteCount));
      } else {
        numbers.set(note, ++footnoteCount);
        footnotes.push(...noteParagraphs(note, footnoteCount));
      }
    }
    if (footnotes.length === 0) return section;
    return { ...section, paragraphs: [...section.paragraphs, separator(section, notes[0].style), ...footnotes] };
  });

  if (endnotes.length > 0) {
    const last = sections.length - 1;
    sections[last] = {
      ...sections[last],
      paragraphs: [...sections[last].paragraphs, separator(sections[last], endnotes[0].charStyle), ...endnotes],
    };
  }
  return { doc: { ...doc, sections }, numbers };
}
