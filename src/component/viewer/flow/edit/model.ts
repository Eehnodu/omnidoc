/**
 * 편집 모델: 문서 위치 · 선택과 글 넣기 · 지우기 · 문단 나누기/합치기 · 모양 바꾸기.
 * 모두 새 문서를 돌려주는 순수 함수다 (되돌리기는 이전 문서를 그대로 들고 있으면 된다).
 *
 * 문단 경로(Path): 구역 문단은 "구역:문단", 개체 안 문단은 "부모문단경로/개체번호.자리:문단".
 *   표 칸 "0:12/3.1.2:0"(12번 문단 3번 개체 1행 2열의 0번 문단), 글상자 "0:4/0.t:1", 캡션 "0:7/1.cap:0", 각주 "0:9/2.n:0",
 *   묶음 안 글상자 "0:4/0.g1.g0.t:0"(묶음의 1번 → 그 안 0번 도형의 글상자)
 * 문단 안 위치(offset): 글자 하나 = 1, 탭 · 줄바꿈 · 개체 = 1, 그리지 않는 조각(hidden) = 0.
 */
import { CharStyle, FlowDocument, Inline, Paragraph, ParaStyle, Section, Shape, Table } from "../../../../types/flow";

export type Path = string;
export interface Pos {
  path: Path;
  offset: number;
}
export interface Selection {
  anchor: Pos;
  focus: Pos;
}

// ───────── 경로 ─────────

/** 문단 경로 → (문단 목록 경로, 번호) */
export function splitPath(path: Path): { container: string; index: number } {
  const at = path.lastIndexOf(":");
  return { container: path.slice(0, at), index: Number(path.slice(at + 1)) };
}

export const joinPath = (container: string, index: number): Path => `${container}:${index}`;

/** 묶음 안으로 "g번호"를 따라 내려간 도형과 남은 자리 ("t") */
function groupChild(shape: Shape, where: string[]): { shape: Shape; rest: string[] } | null {
  let cur = shape;
  let k = 0;
  while (where[k]?.startsWith("g")) {
    if (cur.kind.type !== "group") return null;
    const child = cur.kind.children[Number(where[k].slice(1))];
    if (!child) return null;
    cur = child;
    k++;
  }
  return { shape: cur, rest: where.slice(k) };
}

/** 묶음 안 도형 하나를 바꾼 새 도형 */
function updateGroupChild(shape: Shape, where: string[], fn: (s: Shape) => Shape): Shape {
  if (!where[0]?.startsWith("g")) return fn(shape);
  if (shape.kind.type !== "group") return shape;
  const n = Number(where[0].slice(1));
  const children = shape.kind.children.map((c, k) => (k === n ? updateGroupChild(c, where.slice(1), fn) : c));
  return { ...shape, kind: { ...shape.kind, children } };
}

/** 머리말 · 꼬리말 목록 경로 "구역.h번호" · "구역.f번호" */
const HEADER_FOOTER = /^(\d+)\.([hf])(\d+)$/;

export function getParagraphs(doc: FlowDocument, container: string): Paragraph[] | null {
  const slash = container.lastIndexOf("/");
  const hf = HEADER_FOOTER.exec(container);
  if (slash < 0 && hf) {
    const sec = doc.sections[Number(hf[1])];
    return (hf[2] === "h" ? sec?.headers : sec?.footers)?.[Number(hf[3])]?.paragraphs ?? null;
  }
  if (slash < 0) return doc.sections[Number(container)]?.paragraphs ?? null;
  const parent = getParagraph(doc, container.slice(0, slash));
  if (!parent) return null;
  const [i, ...where] = container.slice(slash + 1).split(".");
  const inline = parent.inlines[Number(i)];
  if (!inline) return null;
  if (inline.type === "table") {
    if (where[0] === "cap") return inline.caption?.paragraphs ?? null;
    return inline.rows[Number(where[0])]?.[Number(where[1])]?.paragraphs ?? null;
  }
  if (inline.type === "shape") {
    const found = groupChild(inline, where);
    if (found?.rest[0] === "t") return found.shape.text?.paragraphs ?? null;
    if (found?.rest[0] === "cap") return found.shape.caption?.paragraphs ?? null;
    return null;
  }
  if (inline.type === "note" && where[0] === "n") return inline.paragraphs;
  return null;
}

export function getParagraph(doc: FlowDocument, path: Path): Paragraph | null {
  const { container, index } = splitPath(path);
  return getParagraphs(doc, container)?.[index] ?? null;
}

/** 문단 목록 하나를 바꾼 새 문서 */
export function updateParagraphs(doc: FlowDocument, container: string, fn: (ps: Paragraph[]) => Paragraph[]): FlowDocument {
  const slash = container.lastIndexOf("/");
  const hf = HEADER_FOOTER.exec(container);
  if (slash < 0 && hf) {
    const [s, kind, k] = [Number(hf[1]), hf[2] === "h" ? "headers" : "footers", Number(hf[3])] as const;
    const sections = doc.sections.map((sec, i): Section =>
      i !== s ? sec : { ...sec, [kind]: sec[kind].map((h, j) => (j === k ? { ...h, paragraphs: fn(h.paragraphs) } : h)) },
    );
    return { ...doc, sections };
  }
  if (slash < 0) {
    const s = Number(container);
    const sections = doc.sections.map((sec, k): Section => (k === s ? { ...sec, paragraphs: fn(sec.paragraphs) } : sec));
    return { ...doc, sections };
  }
  const parentPath = container.slice(0, slash);
  const [i, ...where] = container.slice(slash + 1).split(".");
  const index = Number(i);
  // 안쪽 문단만 바뀐 부모 문단은 dirty로 두지 않는다 (저장할 때 그 부분만 바꿔 끼운다)
  return updateParagraph(
    doc,
    parentPath,
    (p) => ({
      ...p,
      inlines: p.inlines.map((inline, k): Inline => {
        if (k !== index) return inline;
        if (inline.type === "table") {
          if (where[0] === "cap" && inline.caption) return { ...inline, caption: { ...inline.caption, paragraphs: fn(inline.caption.paragraphs) } };
          const r = Number(where[0]);
          const c = Number(where[1]);
          const rows = inline.rows.map((row, rr) => (rr !== r ? row : row.map((cell, cc) => (cc !== c ? cell : { ...cell, paragraphs: fn(cell.paragraphs) }))));
          return { ...inline, rows };
        }
        if (inline.type === "shape" && where[where.length - 1] === "t") {
          return {
            ...inline,
            ...updateGroupChild(inline, where.slice(0, -1), (s) => (s.text ? { ...s, text: { ...s.text, paragraphs: fn(s.text.paragraphs) } } : s)),
            type: "shape",
          };
        }
        if (inline.type === "shape" && where[where.length - 1] === "cap") {
          return {
            ...inline,
            ...updateGroupChild(inline, where.slice(0, -1), (s) => (s.caption ? { ...s, caption: { ...s.caption, paragraphs: fn(s.caption.paragraphs) } } : s)),
            type: "shape",
          };
        }
        if (inline.type === "note" && where[0] === "n") return { ...inline, paragraphs: fn(inline.paragraphs) };
        return inline;
      }),
    }),
    false,
  );
}

/** 문단 하나를 바꾼 새 문서. markDirty면 저장할 때 그 문단을 새로 쓰게 표시한다. */
export function updateParagraph(doc: FlowDocument, path: Path, fn: (p: Paragraph) => Paragraph, markDirty = true): FlowDocument {
  const { container, index } = splitPath(path);
  return updateParagraphs(doc, container, (ps) =>
    ps.map((p, k) => {
      if (k !== index) return p;
      const next = fn(p);
      return markDirty ? { ...next, dirty: true } : next;
    }),
  );
}

// ───────── 문단 안 위치 ─────────

export function inlineLength(inline: Inline): number {
  if (inline.type === "text") return inline.text.length;
  if (inline.type === "hidden") return 0;
  return 1;
}

export const paragraphLength = (p: Paragraph) => p.inlines.reduce((n, i) => n + inlineLength(i), 0);

/** 문단 글을 한 줄 글자로 (탭은 \t, 줄바꿈은 \n, 개체는 빈 문자 ￼) */
export function paragraphText(p: Paragraph): string {
  return p.inlines
    .map((i) => (i.type === "text" ? i.text : i.type === "tab" ? "\t" : i.type === "lineBreak" ? "\n" : i.type === "hidden" ? "" : "￼"))
    .join("");
}

/** 위치 앞쪽 글자의 글자 모양 (새로 넣는 글자가 이어받는다) */
export function styleAt(p: Paragraph, offset: number): { style: number; link?: string; mark?: string } {
  let at = 0;
  let found: { style: number; link?: string; mark?: string } | null = null;
  for (const inline of p.inlines) {
    const len = inlineLength(inline);
    if (inline.type === "text" || inline.type === "tab") {
      // 링크는 링크 글자 한가운데에 넣을 때만 이어받는다 (끝에 이어 쓰면 일반 글자). 형광펜은 앞 글자를 따른다.
      const inside = inline.type === "text" && at < offset && offset < at + len;
      const mark = inline.type === "text" && at < offset ? inline.mark : undefined;
      if (at < offset || (!found && at === offset)) found = { style: inline.style, link: inside ? inline.link : undefined, mark };
    }
    at += len;
    if (at >= offset && found) break;
  }
  return found ?? { style: p.charStyle };
}

/** offset에서 글자 조각을 둘로 나눠, offset이 조각 경계가 되게 한다. 경계의 조각 번호를 돌려준다. */
function cut(inlines: Inline[], offset: number): { inlines: Inline[]; index: number } {
  const out: Inline[] = [];
  let at = 0;
  let index = -1;
  for (const inline of inlines) {
    const len = inlineLength(inline);
    if (index < 0 && inline.type === "text" && offset > at && offset < at + len) {
      out.push({ ...inline, text: inline.text.slice(0, offset - at) });
      index = out.length;
      out.push({ ...inline, text: inline.text.slice(offset - at) });
    } else {
      if (index < 0 && at >= offset && !(len === 0 && at === offset)) index = out.length;
      out.push(inline);
    }
    at += len;
  }
  return { inlines: out, index: index < 0 ? out.length : index };
}

/** 이웃한 같은 모양 글자 조각을 합치고 빈 글자 조각은 뺀다 */
export function normalize(inlines: Inline[]): Inline[] {
  const out: Inline[] = [];
  for (const inline of inlines) {
    if (inline.type === "text" && inline.text === "") continue;
    const last = out[out.length - 1];
    if (inline.type === "text" && last?.type === "text" && last.style === inline.style && last.link === inline.link && last.mark === inline.mark) {
      out[out.length - 1] = { ...last, text: last.text + inline.text };
    } else out.push(inline);
  }
  return out;
}

export function insertInlines(p: Paragraph, offset: number, items: Inline[]): Paragraph {
  const { inlines, index } = cut(p.inlines, offset);
  return { ...p, inlines: normalize([...inlines.slice(0, index), ...items, ...inlines.slice(index)]) };
}

export function insertText(p: Paragraph, offset: number, text: string, style?: number): Paragraph {
  if (!text) return p;
  const at = styleAt(p, offset);
  return insertInlines(p, offset, [{ type: "text", style: style ?? at.style, text, ...(at.link ? { link: at.link } : {}), ...(at.mark ? { mark: at.mark } : {}) }]);
}

/** [a, b) 내용을 지운다. 그리지 않는 조각(구역 정의 · 필드 표시 등)은 남긴다. */
export function deleteRange(p: Paragraph, a: number, b: number): Paragraph {
  if (b <= a) return p;
  const first = cut(p.inlines, a);
  const second = cut(first.inlines, b);
  const before = second.inlines.slice(0, first.index);
  const middle = second.inlines.slice(first.index, second.index).filter((i) => i.type === "hidden");
  const after = second.inlines.slice(second.index);
  return { ...p, inlines: normalize([...before, ...middle, ...after]) };
}

/** offset에서 문단을 둘로 나눈다. 앞 문단이 원본 위치를 이어받고, 뒤 문단은 새 문단이다. */
export function splitParagraph(p: Paragraph, offset: number): [Paragraph, Paragraph] {
  const { inlines, index } = cut(p.inlines, offset);
  // 경계에 걸친 그리지 않는 조각(구역 정의 등)은 앞 문단에 남긴다
  let k = index;
  while (k < inlines.length && inlineLength(inlines[k]) === 0) k++;
  const head = normalize(inlines.slice(0, k));
  const tail = normalize(inlines.slice(k));
  const first: Paragraph = { ...p, inlines: head, dirty: true };
  const second: Paragraph = {
    style: p.style,
    charStyle: styleAt(p, offset).style,
    pageBreak: false,
    inlines: tail,
    dirty: true,
  };
  return [first, second];
}

/** 두 문단을 하나로. 앞 문단의 모양 · 원본 위치를 쓴다. */
export function mergeParagraphs(a: Paragraph, b: Paragraph): Paragraph {
  return { ...a, inlines: normalize([...a.inlines, ...b.inlines]), dirty: true };
}

// ───────── 선택 ─────────

export function comparePos(a: Pos, b: Pos): number {
  if (a.path === b.path) return a.offset - b.offset;
  const pa = a.path.split(/[/:.]/);
  const pb = b.path.split(/[/:.]/);
  for (let i = 0; i < Math.min(pa.length, pb.length); i++) {
    if (pa[i] === pb[i]) continue;
    // 묶음 안 도형 번호 "g3"도 숫자로 비교한다
    const na = Number(pa[i].replace(/^g/, ""));
    const nb = Number(pb[i].replace(/^g/, ""));
    if (!Number.isNaN(na) && !Number.isNaN(nb)) return na - nb;
    return pa[i] < pb[i] ? -1 : 1;
  }
  return pa.length - pb.length;
}

export const isCollapsed = (s: Selection) => s.anchor.path === s.focus.path && s.anchor.offset === s.focus.offset;

/**
 * 선택을 앞 · 뒤 순서로. 다른 문단 목록(본문과 표 칸 등)에 걸치면 앞쪽 목록 안으로 줄인다.
 */
export function orderedRange(doc: FlowDocument, sel: Selection): { start: Pos; end: Pos } {
  const [start, end] = comparePos(sel.anchor, sel.focus) <= 0 ? [sel.anchor, sel.focus] : [sel.focus, sel.anchor];
  const a = splitPath(start.path);
  const b = splitPath(end.path);
  if (a.container === b.container) return { start, end };
  // 끝이 같은 목록의 어느 문단 안쪽(표 칸 · 글상자 등)이면 그 문단 앞까지만
  const prefix = `${a.container}:`;
  if (end.path.startsWith(prefix)) {
    // (표가 든 문단을 앞 문단에 합치지 않게, 그 앞 문단의 끝에서 멈춘다)
    const idx = Number(end.path.slice(prefix.length).split("/")[0]);
    const stop = Number.isFinite(idx) ? Math.max(a.index, idx - 1) : a.index;
    const ps = getParagraphs(doc, a.container) ?? [];
    const last = ps[stop];
    return { start, end: { path: joinPath(a.container, stop), offset: last ? paragraphLength(last) : start.offset } };
  }
  // 아예 다른 목록(머리말 · 다른 칸 등)이면 시작 문단 끝까지만
  const here = getParagraph(doc, start.path);
  return { start, end: { path: start.path, offset: here ? paragraphLength(here) : start.offset } };
}

/** 문단 경로가 든 구역 번호 ("1:3", "1.h0:0", "1:2/0.1.1:0" → 1) */
export const sectionOf = (path: Path) => parseInt(path, 10) || 0;

/** 선택한 내용을 지운 문서와 커서 위치 */
export function deleteSelection(doc: FlowDocument, sel: Selection): { doc: FlowDocument; pos: Pos } {
  const { start, end } = orderedRange(doc, sel);
  if (start.path === end.path) {
    if (start.offset === end.offset) return { doc, pos: start };
    return { doc: updateParagraph(doc, start.path, (p) => deleteRange(p, start.offset, end.offset)), pos: start };
  }
  const { container, index: i } = splitPath(start.path);
  const j = splitPath(end.path).index;
  const next = updateParagraphs(doc, container, (ps) => {
    const head = deleteRange(ps[i], start.offset, paragraphLength(ps[i]));
    const tail = deleteRange(ps[j], 0, end.offset);
    // 사이 문단들의 그리지 않는 조각(구역 정의 등)은 남은 문단으로 옮긴다
    const kept = ps.slice(i + 1, j).flatMap((p) => p.inlines.filter((x) => x.type === "hidden"));
    const merged = mergeParagraphs({ ...head, inlines: [...head.inlines, ...kept] }, tail);
    return [...ps.slice(0, i), merged, ...ps.slice(j + 1)];
  });
  return { doc: next, pos: start };
}

/** 선택한 글(일반 글자로). 문단 사이는 줄바꿈 */
export function selectedText(doc: FlowDocument, sel: Selection): string {
  const { start, end } = orderedRange(doc, sel);
  const { container, index: i } = splitPath(start.path);
  const j = splitPath(end.path).index;
  const ps = getParagraphs(doc, container) ?? [];
  const lines: string[] = [];
  for (let k = i; k <= j; k++) {
    const text = paragraphText(ps[k]);
    const a = k === i ? start.offset : 0;
    const b = k === j ? end.offset : text.length;
    lines.push(text.slice(a, b).replace(/￼/g, ""));
  }
  return lines.join("\n");
}

// ───────── 편집 명령 (문서 + 선택 → 문서 + 커서) ─────────

export interface EditResult {
  doc: FlowDocument;
  sel: Selection;
}

const caret = (pos: Pos): Selection => ({ anchor: pos, focus: pos });

/** 글을 넣는다. 여러 줄이면 문단을 나눈다. */
export function typeText(doc: FlowDocument, sel: Selection, text: string): EditResult {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  let { doc: d, pos } = deleteSelection(doc, sel);
  lines.forEach((line, k) => {
    if (k > 0) ({ doc: d, pos } = breakParagraph(d, pos));
    const parts = line.split("\t");
    parts.forEach((part, m) => {
      if (m > 0) {
        const style = styleAt(getParagraph(d, pos.path)!, pos.offset).style;
        d = updateParagraph(d, pos.path, (p) => insertInlines(p, pos.offset, [{ type: "tab", style }]));
        pos = { ...pos, offset: pos.offset + 1 };
      }
      if (part) {
        d = updateParagraph(d, pos.path, (p) => insertText(p, pos.offset, part));
        pos = { ...pos, offset: pos.offset + part.length };
      }
    });
  });
  return { doc: d, sel: caret(pos) };
}

function breakParagraph(doc: FlowDocument, pos: Pos): { doc: FlowDocument; pos: Pos } {
  const { container, index } = splitPath(pos.path);
  const next = updateParagraphs(doc, container, (ps) => {
    const [a, b] = splitParagraph(ps[index], pos.offset);
    return [...ps.slice(0, index), a, b, ...ps.slice(index + 1)];
  });
  return { doc: next, pos: { path: joinPath(container, index + 1), offset: 0 } };
}

/** Enter: 문단 나누기 */
export function enter(doc: FlowDocument, sel: Selection): EditResult {
  const { doc: d, pos } = deleteSelection(doc, sel);
  const r = breakParagraph(d, pos);
  return { doc: r.doc, sel: caret(r.pos) };
}

/** Ctrl+Enter: 쪽 나누기 (본문에서만). 문단 맨 앞이면 그 문단을, 아니면 나눈 뒤 문단을 새 쪽에서 시작한다. */
export function pageBreak(doc: FlowDocument, sel: Selection): EditResult {
  const { doc: d, pos } = deleteSelection(doc, sel);
  if (!/^\d+$/.test(splitPath(pos.path).container)) return { doc, sel };
  if (pos.offset === 0) return { doc: updateParagraph(d, pos.path, (p) => ({ ...p, pageBreak: true })), sel: caret(pos) };
  const r = breakParagraph(d, pos);
  return { doc: updateParagraph(r.doc, r.pos.path, (p) => ({ ...p, pageBreak: true })), sel: caret(r.pos) };
}

/** 글을 넣고, 넣은 글에 글자 모양을 바로 적용한다 (커서만 둔 채 진하게 등을 누른 뒤 치는 글자) */
export function typeStyled(doc: FlowDocument, sel: Selection, text: string, patch: Partial<CharStyle> | null): EditResult {
  const r = typeText(doc, sel, text);
  if (!patch || text.includes("\n")) return r;
  const start = orderedRange(doc, sel).start;
  const styled = applyCharStyle(r.doc, { anchor: start, focus: r.sel.focus }, patch);
  return { doc: styled.doc, sel: r.sel };
}

/** 커서가 든 구역의 편집 용지(크기 · 방향 · 여백)를 바꾼다 */
export function setPage(doc: FlowDocument, sel: Selection, page: Section["page"]): EditResult {
  const s = sectionOf(sel.focus.path);
  return { doc: { ...doc, sections: doc.sections.map((sec, k) => (k === s ? { ...sec, page } : sec)) }, sel };
}

/** 커서 자리에 각주(미주)를 달고 커서를 주석 글로 옮긴다 */
export function insertNote(doc: FlowDocument, sel: Selection, endnote = false): EditResult {
  const { doc: d, pos } = deleteSelection(doc, sel);
  const p = getParagraph(d, pos.path);
  if (!p || pos.path.includes(".n:") || /^\d+\.[hf]\d+/.test(pos.path)) return { doc, sel };
  const style = styleAt(p, pos.offset).style;
  const notePara: Paragraph = {
    style: d.paraStyles[0] ? 0 : p.style,
    charStyle: style,
    pageBreak: false,
    inlines: [
      { type: "autoNumber", style, kind: endnote ? "endnote" : "footnote", format: "digit", number: 0, prefix: "", suffix: endnote ? "." : ")" },
      { type: "text", style, text: " " },
    ],
    dirty: true,
  };
  const note: Inline = { type: "note", style, endnote, paragraphs: [notePara] };
  const next = updateParagraph(d, pos.path, (q) => insertInlines(q, pos.offset, [note]));
  const index = getParagraph(next, pos.path)!.inlines.indexOf(note);
  return { doc: next, sel: caret({ path: `${pos.path}/${index}.n:0`, offset: 2 }) };
}

/** Shift+Enter: 문단은 그대로 두고 줄만 바꾼다 */
export function lineBreak(doc: FlowDocument, sel: Selection): EditResult {
  const { doc: d, pos } = deleteSelection(doc, sel);
  return {
    doc: updateParagraph(d, pos.path, (p) => insertInlines(p, pos.offset, [{ type: "lineBreak" }])),
    sel: caret({ ...pos, offset: pos.offset + 1 }),
  };
}

/** 글자 하나의 길이 (서로게이트 쌍은 2) */
function charBefore(text: string, offset: number): number {
  const code = text.charCodeAt(offset - 1);
  return code >= 0xdc00 && code <= 0xdfff && offset >= 2 ? 2 : 1;
}

export function backspace(doc: FlowDocument, sel: Selection): EditResult {
  if (!isCollapsed(sel)) {
    const r = deleteSelection(doc, sel);
    return { doc: r.doc, sel: caret(r.pos) };
  }
  const pos = sel.focus;
  const p = getParagraph(doc, pos.path);
  if (!p) return { doc, sel };
  if (pos.offset > 0) {
    const step = charBefore(paragraphText(p), pos.offset);
    const start = { ...pos, offset: pos.offset - step };
    return { doc: updateParagraph(doc, pos.path, (q) => deleteRange(q, start.offset, pos.offset)), sel: caret(start) };
  }
  const { container, index } = splitPath(pos.path);
  if (index === 0) return { doc, sel };
  const prevPath = joinPath(container, index - 1);
  const prevLen = paragraphLength(getParagraph(doc, prevPath)!);
  const next = updateParagraphs(doc, container, (ps) => [...ps.slice(0, index - 1), mergeParagraphs(ps[index - 1], ps[index]), ...ps.slice(index + 1)]);
  return { doc: next, sel: caret({ path: prevPath, offset: prevLen }) };
}

export function deleteForward(doc: FlowDocument, sel: Selection): EditResult {
  if (!isCollapsed(sel)) return backspace(doc, sel);
  const pos = sel.focus;
  const p = getParagraph(doc, pos.path);
  if (!p) return { doc, sel };
  const len = paragraphLength(p);
  if (pos.offset < len) {
    const text = paragraphText(p);
    const code = text.charCodeAt(pos.offset);
    const step = code >= 0xd800 && code <= 0xdbff ? 2 : 1;
    return { doc: updateParagraph(doc, pos.path, (q) => deleteRange(q, pos.offset, pos.offset + step)), sel };
  }
  const { container, index } = splitPath(pos.path);
  const ps = getParagraphs(doc, container) ?? [];
  if (index >= ps.length - 1) return { doc, sel };
  const next = updateParagraphs(doc, container, (list) => [...list.slice(0, index), mergeParagraphs(list[index], list[index + 1]), ...list.slice(index + 2)]);
  return { doc: next, sel };
}

// ───────── 모양 ─────────

const STYLE_KEYS_IGNORED = new Set(["src", "base"]);

function sameStyle(a: object, b: object): boolean {
  const ka = Object.keys(a).filter((k) => !STYLE_KEYS_IGNORED.has(k));
  return ka.every((k) => JSON.stringify((a as Record<string, unknown>)[k]) === JSON.stringify((b as Record<string, unknown>)[k]));
}

/** id 모양에 patch를 적용한 모양의 번호. 같은 모양이 이미 있으면 그것을, 없으면 새로 만든다. */
export function deriveStyle<T extends CharStyle | ParaStyle>(
  styles: Record<number, T>,
  id: number,
  patch: Partial<T>,
): { styles: Record<number, T>; id: number } {
  const current = styles[id];
  if (!current) return { styles, id };
  const wanted = { ...current, ...patch };
  if (sameStyle(wanted, current)) return { styles, id };
  const root = current.base ?? id;
  for (const [key, s] of Object.entries(styles)) {
    const k = Number(key);
    if ((k === root || s.base === root) && sameStyle(wanted, s)) return { styles, id: k };
  }
  const next = Math.max(-1, ...Object.keys(styles).map(Number)) + 1;
  const created = { ...wanted, src: undefined, base: root } as T;
  return { styles: { ...styles, [next]: created }, id: next };
}

/** 선택한 글자들의 글자 모양을 바꾼다 */
export function applyCharStyle(doc: FlowDocument, sel: Selection, patch: Partial<CharStyle>): EditResult {
  if (isCollapsed(sel)) return { doc, sel };
  const { start, end } = orderedRange(doc, sel);
  const { container, index: i } = splitPath(start.path);
  const j = splitPath(end.path).index;
  let styles = doc.charStyles;
  const restyle = (style: number) => {
    const r = deriveStyle(styles, style, patch);
    styles = r.styles;
    return r.id;
  };
  let d = doc;
  for (let k = i; k <= j; k++) {
    const path = joinPath(container, k);
    d = updateParagraph(d, path, (p) => {
      const a = k === i ? start.offset : 0;
      const b = k === j ? end.offset : paragraphLength(p);
      // 여러 문단을 고를 때 빈 문단은 문단 글자 모양만 바꾼다 (그 줄 높이 · 새로 칠 글자 모양)
      if (paragraphLength(p) === 0 && i !== j) return { ...p, charStyle: restyle(p.charStyle) };
      if (b <= a) return p;
      const first = cut(p.inlines, a);
      const second = cut(first.inlines, b);
      const inlines = second.inlines.map((inline, n) => {
        if (n < first.index || n >= second.index) return inline;
        if (inline.type === "text" || inline.type === "tab") return { ...inline, style: restyle(inline.style) };
        return inline;
      });
      // 문단 전체를 고르면 빈 문단 · 글머리표용 글자 모양도 바꾼다
      const whole = a === 0 && b === paragraphLength(p);
      return { ...p, inlines: normalize(inlines), charStyle: whole ? restyle(p.charStyle) : p.charStyle };
    });
  }
  return { doc: { ...d, charStyles: styles }, sel };
}

/** 고른 글자에 형광펜을 칠한다 (color가 null이면 지운다) */
export function applyMark(doc: FlowDocument, sel: Selection, color: string | null): EditResult {
  if (isCollapsed(sel)) return { doc, sel };
  const { start, end } = orderedRange(doc, sel);
  const { container, index: i } = splitPath(start.path);
  const j = splitPath(end.path).index;
  let d = doc;
  for (let k = i; k <= j; k++) {
    d = updateParagraph(d, joinPath(container, k), (p) => {
      const a = k === i ? start.offset : 0;
      const b = k === j ? end.offset : paragraphLength(p);
      if (b <= a) return p;
      const first = cut(p.inlines, a);
      const second = cut(first.inlines, b);
      const inlines = second.inlines.map((inline, n): Inline => {
        if (n < first.index || n >= second.index || inline.type !== "text") return inline;
        const { mark: _old, ...rest } = inline;
        void _old;
        return color ? { ...rest, mark: color } : rest;
      });
      return { ...p, inlines: normalize(inlines) };
    });
  }
  return { doc: d, sel };
}

/**
 * 하이퍼링크: 고른 글자에 주소를 단다 (url이 null이면 링크를 지운다).
 * 커서만 있으면 커서가 놓인 링크 전체를 바꾸고, 링크 밖이면 주소 글자를 링크로 넣는다.
 */
export function applyLink(doc: FlowDocument, sel: Selection, url: string | null): EditResult {
  if (isCollapsed(sel)) {
    const p = getParagraph(doc, sel.focus.path);
    const here = p ? styleAt(p, sel.focus.offset).link : undefined;
    if (here) {
      // 커서가 놓인 링크 조각 전체
      let at = 0;
      let start = -1;
      let end = -1;
      for (const inline of p!.inlines) {
        const len = inlineLength(inline);
        const linked = inline.type === "text" && inline.link === here;
        if (linked && at <= sel.focus.offset && sel.focus.offset <= at + len) {
          start = start < 0 ? at : start;
          end = at + len;
        } else if (linked && start >= 0 && at === end) {
          end = at + len;
        } else if (start >= 0 && at >= end) break;
        at += len;
      }
      if (start < 0) return { doc, sel };
      const range = { anchor: { path: sel.focus.path, offset: start }, focus: { path: sel.focus.path, offset: end } };
      return { doc: applyLink(doc, range, url).doc, sel };
    }
    if (!url) return { doc, sel };
    const style = p ? styleAt(p, sel.focus.offset).style : 0;
    const d = updateParagraph(doc, sel.focus.path, (q) => insertInlines(q, sel.focus.offset, [{ type: "text", style, text: url, link: url }]));
    const pos = { path: sel.focus.path, offset: sel.focus.offset + url.length };
    return { doc: d, sel: { anchor: pos, focus: pos } };
  }
  const { start, end } = orderedRange(doc, sel);
  const { container, index: i } = splitPath(start.path);
  const j = splitPath(end.path).index;
  let d = doc;
  for (let k = i; k <= j; k++) {
    d = updateParagraph(d, joinPath(container, k), (p) => {
      const a = k === i ? start.offset : 0;
      const b = k === j ? end.offset : paragraphLength(p);
      if (b <= a) return p;
      const first = cut(p.inlines, a);
      const second = cut(first.inlines, b);
      const inlines = second.inlines.map((inline, n): Inline => {
        if (n < first.index || n >= second.index || inline.type !== "text") return inline;
        const { link: _old, ...rest } = inline;
        void _old;
        return url ? { ...rest, link: url } : rest;
      });
      return { ...p, inlines: normalize(inlines) };
    });
  }
  return { doc: d, sel };
}

/** 커서 · 선택 첫 글자의 링크 주소 */
export function linkAt(doc: FlowDocument, sel: Selection): string | undefined {
  const { start } = orderedRange(doc, sel);
  const p = getParagraph(doc, start.path);
  if (!p) return undefined;
  return styleAt(p, start.offset).link ?? (isCollapsed(sel) ? undefined : styleAt(p, start.offset + 1).link);
}

/** 커서 · 선택이 걸친 문단들의 문단 모양을 바꾼다 */
export function applyParaStyle(doc: FlowDocument, sel: Selection, patch: Partial<ParaStyle>): EditResult {
  const { start, end } = orderedRange(doc, sel);
  const { container, index: i } = splitPath(start.path);
  const j = splitPath(end.path).index;
  let styles = doc.paraStyles;
  let d = doc;
  for (let k = i; k <= j; k++) {
    d = updateParagraph(d, joinPath(container, k), (p) => {
      const r = deriveStyle(styles, p.style, patch);
      styles = r.styles;
      return { ...p, style: r.id };
    });
  }
  return { doc: { ...d, paraStyles: styles }, sel };
}

/** 선택 범위(없으면 커서 앞 글자)의 글자 모양 — 리본 버튼 상태 표시용 */
export function currentCharStyle(doc: FlowDocument, sel: Selection): CharStyle | undefined {
  const { start } = orderedRange(doc, sel);
  const p = getParagraph(doc, start.path);
  if (!p) return undefined;
  const offset = isCollapsed(sel) ? start.offset : start.offset + 1;
  return doc.charStyles[styleAt(p, offset).style];
}

export function currentParaStyle(doc: FlowDocument, sel: Selection): ParaStyle | undefined {
  const p = getParagraph(doc, sel.focus.path);
  return p ? doc.paraStyles[p.style] : undefined;
}

/** 표 안 문단 경로인가 (표 · 칸 정보 확인용) */
export function tableOf(doc: FlowDocument, path: Path): Table | null {
  const { container } = splitPath(path);
  const slash = container.lastIndexOf("/");
  if (slash < 0) return null;
  const parent = getParagraph(doc, container.slice(0, slash));
  const inline = parent?.inlines[Number(container.slice(slash + 1).split(".")[0])];
  return inline?.type === "table" ? inline : null;
}
