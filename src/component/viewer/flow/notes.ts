import { FlowDocument, Inline, Paragraph, Section, Shape, Table } from "../../../types/flow";

type Note = Extract<Inline, { type: "note" }>;

/** 쪽 아래에 둘 각주 하나: 몇 번째 문단(표면 몇 번째 행)에 달렸는지와 그릴 문단들 */
export interface Footnote {
  paragraph: number;
  /** 문단의 나눌 표 안에 있으면 그 행 */
  row?: number;
  paragraphs: Paragraph[];
  /** 주석 문단 목록의 편집 경로. 문단 경로는 "목록:번호" */
  container?: string;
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

// 표시용 주석 문단은 같은 주석 · 같은 번호면 다시 쓰다 (객체가 같아야 높이를 다시 재지 않는다)
const noteCache = new WeakMap<Note, { number: number; paragraphs: Paragraph[] }>();

function noteParagraphs(note: Note, number: number): Paragraph[] {
  const hit = noteCache.get(note);
  if (hit && hit.number === number) return hit.paragraphs;
  const paragraphs = buildNoteParagraphs(note, number);
  noteCache.set(note, { number, paragraphs });
  return paragraphs;
}

function buildNoteParagraphs(note: Note, number: number): Paragraph[] {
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

const separatorCache = new WeakMap<Section, Map<number, Paragraph>>();

function cachedSeparator(section: Section, style: number): Paragraph {
  const byStyle = separatorCache.get(section) ?? new Map<number, Paragraph>();
  separatorCache.set(section, byStyle);
  let p = byStyle.get(style);
  if (!p) {
    p = separator(section, style);
    byStyle.set(style, p);
  }
  return p;
}

/** 주석 하나와 그 주석 문단 목록의 편집 경로 (문서 순서대로 모은다) */
interface FoundNote {
  note: Note;
  /** 주석 문단 목록 경로 ("…/개체번호.n"), 문단 경로는 "목록:번호" */
  container: string;
}

/** 문단 목록(경로 container)에서 주석들을 문서 순서대로, 경로와 함께 */
function findNotes(paragraphs: Paragraph[], container: string, out: FoundNote[]) {
  paragraphs.forEach((p, q) => findNotesIn(p, `${container}:${q}`, out));
}

function findNotesIn(p: Paragraph, path: string, out: FoundNote[]) {
  p.inlines.forEach((inline, k) => {
    const base = `${path}/${k}`;
    if (inline.type === "note") out.push({ note: inline, container: `${base}.n` });
    else if (inline.type === "table") {
      if (inline.caption) findNotes(inline.caption.paragraphs, `${base}.cap`, out);
      inline.rows.forEach((row, r) => row.forEach((cell, c) => findNotes(cell.paragraphs, `${base}.${r}.${c}`, out)));
    } else if (inline.type === "shape") findNotesInShape(inline, base, out);
  });
}

/** 글상자(묶음 안 도형의 글상자 포함) 안 주석 */
function findNotesInShape(shape: Shape, base: string, out: FoundNote[]) {
  if (shape.text) findNotes(shape.text.paragraphs, `${base}.t`, out);
  if (shape.caption) findNotes(shape.caption.paragraphs, `${base}.cap`, out);
  if (shape.kind.type === "group") shape.kind.children.forEach((child, k) => findNotesInShape(child, `${base}.g${k}`, out));
}

export interface Prepared {
  doc: FlowDocument;
  numbers: Map<object, number>;
  footnotes: Footnote[][];
  /** 그리는 문서에서 자리가 원래와 다른 문단의 편집 경로 (끝에 붙인 미주, 나눠 그린 구역 뒤쪽. 구분선은 null) */
  appended: Map<Paragraph, string | null>;
  /** 그리는 구역 → 원래 구역 번호, 그 구역이 원래 구역의 몇째 문단부터인지 (단 설정이 바뀌는 곳에서 나눠 그린다) */
  regions?: { section: number; start: number }[];
}

/**
 * 구역 중간에서 단 설정이 바뀌면 그곳부터 따로 그리는 구역으로 나눈다 (쪽도 새로 시작한다).
 * 편집 · 저장은 원래 구역 그대로라, 옮겨진 문단은 appended에 원래 경로를 적어 둔다.
 */
export function splitColumnRegions(prepared: Prepared): Prepared {
  const { doc } = prepared;
  if (!doc.sections.some((s) => s.columnChanges?.length)) return prepared;
  const sections: Section[] = [];
  const footnotes: Footnote[][] = [];
  const regions: { section: number; start: number }[] = [];
  const appended = new Map(prepared.appended);
  doc.sections.forEach((section, s) => {
    const cuts = (section.columnChanges ?? []).filter((c) => c.paragraph > 0 && c.paragraph < section.paragraphs.length);
    const starts = [0, ...cuts.map((c) => c.paragraph)];
    starts.forEach((start, k) => {
      const end = starts[k + 1] ?? section.paragraphs.length;
      const display = sections.length;
      const paragraphs = section.paragraphs.slice(start, end);
      paragraphs.forEach((p, i) => {
        if ((display !== s || i + start !== i) && !appended.has(p)) appended.set(p, `${s}:${start + i}`);
      });
      sections.push({
        ...section,
        paragraphs,
        columns: k === 0 ? section.columns : cuts[k - 1].columns,
        // 한글은 단 설정이 바뀌어도 같은 쪽에 이어 쓴다
        continuous: k === 0 ? section.continuous : true,
        // 이어 그리는 부분은 구역 첫 쪽이 아니다
        decor: k === 0 || !section.decor ? section.decor : { ...section.decor, first: { header: false, footer: false, masterPage: false, pageNumber: false, border: "all", fill: "all" } },
        columnChanges: undefined,
      });
      footnotes.push(
        (prepared.footnotes[s] ?? []).filter((f) => f.paragraph >= start && f.paragraph < end).map((f) => ({ ...f, paragraph: f.paragraph - start })),
      );
      regions.push({ section: s, start });
    });
  });
  return { ...prepared, doc: { ...doc, sections }, footnotes, appended, regions };
}

/**
 * 각주는 구역마다 모아 두었다가 쪽을 나눌 때 그 각주를 단 문단이 놓인 쪽 아래에 그리고,
 * 미주는 한글처럼 문서 끝에 문단으로 이어 붙인다. 번호는 문서 순서(문단 안 표 칸 · 글상자 포함)대로 센다.
 * splitTable: 쪽 경계에서 행 단위로 나눌 표 (그 안의 각주는 행까지 기억해 둔다)
 */
export function withNotes(doc: FlowDocument, splitTable: (p: Paragraph) => Table | null): Prepared {
  const numbers = new Map<object, number>();
  const appended = new Map<Paragraph, string | null>();
  let footnoteCount = 0;
  let endnoteCount = 0;
  const endnotes: Paragraph[] = [];

  const footnotes = doc.sections.map((section, s) => {
    const list: Footnote[] = [];
    section.paragraphs.forEach((p, paragraph) => {
      const target = splitTable(p);
      const found: FoundNote[] = [];
      findNotesIn(p, `${s}:${paragraph}`, found);
      for (const { note, container } of found) {
        if (note.endnote) {
          numbers.set(note, ++endnoteCount);
          const paras = noteParagraphs(note, endnoteCount);
          paras.forEach((q, i) => appended.set(q, `${container}:${i}`));
          endnotes.push(...paras);
          continue;
        }
        numbers.set(note, ++footnoteCount);
        // 나눌 표의 칸 안 각주는 그 행을 기억한다 (그 행이 놓인 쪽 아래에 둔다)
        let row: number | undefined;
        const k = target ? p.inlines.indexOf(target as Inline) : -1;
        const m = k >= 0 ? new RegExp(`^${s}:${paragraph}/${k}\\.(\\d+)\\.`).exec(container) : null;
        if (m) row = Number(m[1]);
        list.push({ paragraph, row, paragraphs: noteParagraphs(note, footnoteCount), container });
      }
    });
    return list;
  });

  if (endnotes.length === 0) return { doc, numbers, footnotes, appended };
  const sections = [...doc.sections];
  const last = sections.length - 1;
  const sep = cachedSeparator(doc.sections[last], endnotes[0].charStyle);
  appended.set(sep, null);
  sections[last] = { ...sections[last], paragraphs: [...sections[last].paragraphs, sep, ...endnotes] };
  return { doc: { ...doc, sections }, numbers, footnotes, appended };
}
