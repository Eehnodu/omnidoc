import { FlowDocument, Inline, Paragraph, Section, Shape, Table } from "../../../types/flow";

type Note = Extract<Inline, { type: "note" }>;

/** 쪽 아래에 둘 각주 하나: 몇 번째 문단(표면 몇 번째 행)에 달렸는지와 그릴 문단들 */
export interface Footnote {
  paragraph: number;
  /** 문단의 나눌 표 안에 있으면 그 행 */
  row?: number;
  paragraphs: Paragraph[];
  /** 주석 문단 목록의 편집 경로 (본문 문단에 바로 단 각주만). 문단 경로는 "목록:번호" */
  container?: string;
}

/** 문단들(표 칸 · 글상자 안 포함)에서 각주 · 미주를 나온 순서대로 모은다 */
function collectNotes(paragraphs: Paragraph[], out: Note[]) {
  for (const p of paragraphs) p.inlines.forEach((inline) => collectInline(inline, out));
}

function collectInline(inline: Inline, out: Note[]) {
  if (inline.type === "note") out.push(inline);
  else if (inline.type === "table") inline.rows.flat().forEach((c) => collectNotes(c.paragraphs, out));
  else if (inline.type === "shape") collectShape(inline, out);
}

function collectShape(shape: Shape, out: Note[]) {
  if (shape.text) collectNotes(shape.text.paragraphs, out);
  if (shape.kind.type === "group") shape.kind.children.forEach((c) => collectShape(c, out));
}

/** 구분선 문단: 본문 폭 1/3 길이의 가는 선 */
export function separator(section: Section, style: number): Paragraph {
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
  // 한글은 주석 첫머리에 번호(자동 번호)를 넣어 둔다. 번호는 문서 순서대로 다시 센 값으로 보여 준다
  // (주석을 새로 달면 뒤 번호가 밀리므로). 글 조각 순서는 그대로 두어 편집 위치가 어긋나지 않게 한다.
  const hasNumber = first.inlines.some((i) => i.type === "autoNumber" && (i.kind === "footnote" || i.kind === "endnote"));
  if (hasNumber) {
    const inlines = first.inlines.map((i): Inline => (i.type === "autoNumber" && (i.kind === "footnote" || i.kind === "endnote") ? { ...i, number } : i));
    return [{ ...first, pageBreak: false, inlines }, ...rest];
  }
  // 번호 조각이 없으면 문단 머리(글머리표 자리)에 번호를 붙인다
  const label = note.endnote ? `${number}.` : `${number})`;
  return [{ ...first, pageBreak: false, marker: label }, ...rest];
}

/**
 * 각주는 구역마다 모아 두었다가 쪽을 나눌 때 그 각주를 단 문단이 놓인 쪽 아래에 그리고,
 * 미주는 한글처럼 문서 끝에 문단으로 이어 붙인다.
 * splitTable: 쪽 경계에서 행 단위로 나눌 표 (그 안의 각주는 행까지 기억해 둔다)
 */
export function withNotes(
  doc: FlowDocument,
  splitTable: (p: Paragraph) => Table | null,
): { doc: FlowDocument; numbers: Map<object, number>; footnotes: Footnote[][] } {
  const numbers = new Map<object, number>();
  let footnoteCount = 0;
  let endnoteCount = 0;
  const endnotes: Paragraph[] = [];

  const footnotes = doc.sections.map((section, s) => {
    const list: Footnote[] = [];
    section.paragraphs.forEach((p, paragraph) => {
      const target = splitTable(p);
      const visit = (notes: Note[], row?: number, container?: string) => {
        for (const note of notes) {
          if (note.endnote) {
            numbers.set(note, ++endnoteCount);
            endnotes.push(...noteParagraphs(note, endnoteCount));
          } else {
            numbers.set(note, ++footnoteCount);
            list.push({ paragraph, row, paragraphs: noteParagraphs(note, footnoteCount), container });
          }
        }
      };
      p.inlines.forEach((inline, k) => {
        if (inline.type === "note") visit([inline], undefined, `${s}:${paragraph}/${k}.n`);
      });
      for (const inline of p.inlines) {
        if (inline.type === "note") continue;
        if (inline.type === "table" && inline === target) {
          inline.rows.forEach((cells, r) => {
            const notes: Note[] = [];
            cells.forEach((c) => collectNotes(c.paragraphs, notes));
            visit(notes, r);
          });
        } else {
          const notes: Note[] = [];
          collectInline(inline, notes);
          visit(notes);
        }
      }
    });
    return list;
  });

  if (endnotes.length === 0) return { doc, numbers, footnotes };
  const sections = [...doc.sections];
  const last = sections.length - 1;
  sections[last] = {
    ...sections[last],
    paragraphs: [...sections[last].paragraphs, separator(sections[last], endnotes[0].charStyle), ...endnotes],
  };
  return { doc: { ...doc, sections }, numbers, footnotes };
}
