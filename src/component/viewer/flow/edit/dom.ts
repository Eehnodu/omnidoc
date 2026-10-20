/**
 * 화면(DOM) 위치 ↔ 모델 위치(Pos).
 *
 * 문단 요소는 .flow-p[data-path], 글자 조각 요소는 [data-i](조각 번호)를 단다 (FlowBlocks).
 * 쪽에서 잘린 문단은 같은 data-path가 여러 쪽에 있을 수 있어서, 조각이 실제로 그려진 쪽을 찾는다.
 */
import { FlowDocument, Inline } from "../../../../types/flow";
import { getParagraph, inlineLength, Pos } from "./model";

const PARA = ".flow-p[data-path]";

function ownParagraph(el: Element | null): HTMLElement | null {
  return (el?.closest(PARA) as HTMLElement | null) ?? null;
}

/** 이 요소가 속한 조각 번호 (그 문단 바로 아래 조각만) */
function inlineIndexOf(el: Element, para: HTMLElement): number | null {
  let cur: Element | null = el;
  while (cur && cur !== para) {
    if (cur instanceof HTMLElement && cur.dataset.i != null && ownParagraph(cur.parentElement) === para) return Number(cur.dataset.i);
    cur = cur.parentElement;
  }
  return null;
}

/** 이 문단 바로 아래의 index번 조각 요소 (안쪽 표 칸 문단의 같은 번호는 빼고) */
function ownInline(para: HTMLElement, index: number): HTMLElement | null {
  return Array.from(para.querySelectorAll<HTMLElement>(`[data-i="${index}"]`)).find((e) => ownParagraph(e.parentElement) === para) ?? null;
}

function offsetBefore(inlines: Inline[], index: number): number {
  let n = 0;
  for (let k = 0; k < index && k < inlines.length; k++) n += inlineLength(inlines[k]);
  return n;
}

/** DOM 위치(node, offset)를 모델 위치로. 편집할 수 없는 곳이면 null. */
export function posFromDom(doc: FlowDocument, node: Node, offset: number): Pos | null {
  const el = node instanceof Element ? node : node.parentElement;
  const para = ownParagraph(el);
  if (!para || !el) return null;
  const path = para.dataset.path!;
  const model = getParagraph(doc, path);
  if (!model) return null;

  // 문단 요소 자체(장평으로 줄인 문단이면 그 안쪽 상자)를 가리키면(offset = 자식 번호) 그 앞까지 있는 조각 뒤로
  const box = el.classList.contains("flow-squeeze") && ownParagraph(el) === para ? el : para;
  if (el === box && node === box) {
    let index = 0;
    for (let k = 0; k < offset && k < box.childNodes.length; k++) {
      const child = box.childNodes[k];
      if (child instanceof HTMLElement && child.dataset.i != null) index = Number(child.dataset.i) + 1;
    }
    return { path, offset: offsetBefore(model.inlines, index) };
  }

  const index = inlineIndexOf(el, para);
  if (index == null) {
    // 글머리표 · 빈 문단 자리표시 등 조각 밖: 문단 처음 또는 끝
    const after = para.lastChild && (node === para.lastChild || para.lastChild.contains(node)) && model.inlines.length > 0;
    return { path, offset: after ? offsetBefore(model.inlines, model.inlines.length) : 0 };
  }
  const inline = model.inlines[index];
  const base = offsetBefore(model.inlines, index);
  if (!inline) return { path, offset: base };
  if (inline.type !== "text") {
    // 개체 안을 누르면 개체 앞, 개체 뒤쪽 절반이면 개체 뒤로 (클릭 위치는 호출한 쪽이 보정)
    return { path, offset: base };
  }
  // 조각 요소 처음부터 (node, offset)까지의 글자 수
  const holder = ownInline(para, index);
  const range = document.createRange();
  range.selectNodeContents(holder ?? el);
  try {
    range.setEnd(node, offset);
  } catch {
    return { path, offset: base };
  }
  const inner = Math.min(range.toString().length, inline.text.length);
  return { path, offset: base + inner };
}

/** 화면에 그려진 같은 문단 요소들 (쪽에서 잘린 문단이면 여러 개) */
/** 마지막으로 누른 문단 요소. 같은 문단이 여러 쪽에 그려져 있으면(머리말 · 쪽에서 잘린 표 칸) 이것을 먼저 쓴다. */
let hint: HTMLElement | null = null;

export function setHint(el: Element | null) {
  hint = (el?.closest(PARA) as HTMLElement | null) ?? null;
}

/** 화면에 그려진 같은 문단 요소들: 누른 요소, 화면 안에 보이는 요소, 나머지 순 */
function paragraphElements(root: ParentNode, path: string): HTMLElement[] {
  const all = Array.from(root.querySelectorAll<HTMLElement>(`${PARA}[data-path="${CSS.escape(path)}"]`));
  if (all.length < 2) return all;
  const visible = (el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    return r.bottom > 0 && r.top < window.innerHeight;
  };
  const rank = (el: HTMLElement) => (el === hint && hint.isConnected ? 0 : visible(el) ? 1 : 2);
  return all.sort((a, b) => rank(a) - rank(b));
}

/** 커서가 오갈 수 있는 영역: 같은 머리말 · 꼬리말, 같은 주석, 아니면 그 구역 본문(표 칸 · 글상자 포함) */
export function regionOf(path: string): string {
  const hf = /^(\d+\.[hf]\d+)/.exec(path);
  if (hf) return hf[1];
  const note = path.lastIndexOf(".n:");
  if (note >= 0) return path.slice(0, note);
  return String(parseInt(path, 10) || 0);
}

export interface DomPoint {
  node: Node;
  offset: number;
}

/**
 * 모델 위치를 DOM 위치로. 개체 앞뒤는 개체 껍데기 앞뒤, 글자 안은 그 글자 노드 안.
 * 위치를 그린 요소가 없으면(아직 그리지 않은 쪽) null.
 */
export function domFromPos(doc: FlowDocument, root: ParentNode, pos: Pos): DomPoint | null {
  const model = getParagraph(doc, pos.path);
  if (!model) return null;
  // 위치가 속한 조각과 그 안 위치
  let at = 0;
  let index = -1;
  let inner = 0;
  for (let k = 0; k < model.inlines.length; k++) {
    const len = inlineLength(model.inlines[k]);
    if (len === 0) continue;
    if (pos.offset < at + len || (pos.offset === at + len && model.inlines[k].type === "text")) {
      index = k;
      inner = pos.offset - at;
      // 글자 조각 끝은 그 조각 안에 둔다 (줄 끝 커서가 다음 줄로 넘어가지 않게)
      break;
    }
    at += len;
  }

  for (const para of paragraphElements(root, pos.path)) {
    if (index < 0) {
      // 문단 끝(또는 빈 문단): 마지막으로 그린 조각 뒤, 없으면 문단 처음
      const items = Array.from(para.querySelectorAll<HTMLElement>("[data-i]")).filter((e) => ownParagraph(e.parentElement) === para);
      const last = items[items.length - 1];
      if (last) return endOf(last);
      const text = firstText(para);
      return text ? { node: text, offset: 0 } : { node: para, offset: 0 };
    }
    const el = ownInline(para, index);
    if (!el) continue;
    const inline = model.inlines[index];
    if (inline.type === "text") return textPoint(el, inner) ?? { node: el, offset: 0 };
    // 개체 · 탭 · 줄바꿈: inner가 0이면 앞
    return beforeOf(el);
  }
  return null;
}

function firstText(el: Node): Text | null {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  return walker.nextNode() as Text | null;
}

function textPoint(el: HTMLElement, inner: number): DomPoint | null {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let left = inner;
  let last: Text | null = null;
  for (let t = walker.nextNode() as Text | null; t; t = walker.nextNode() as Text | null) {
    if (left <= t.length) return { node: t, offset: left };
    left -= t.length;
    last = t;
  }
  return last ? { node: last, offset: last.length } : null;
}

function beforeOf(el: Node): DomPoint {
  const parent = el.parentNode!;
  return { node: parent, offset: Array.prototype.indexOf.call(parent.childNodes, el) };
}

function endOf(el: HTMLElement): DomPoint {
  const text = (() => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let last: Text | null = null;
    for (let t = walker.nextNode() as Text | null; t; t = walker.nextNode() as Text | null) last = t;
    return last;
  })();
  if (text && el.dataset.i != null && !el.classList.contains("flow-obj")) return { node: text, offset: text.length };
  const parent = el.parentNode!;
  return { node: parent, offset: Array.prototype.indexOf.call(parent.childNodes, el) + 1 };
}

/** 커서를 그릴 사각형 (화면 좌표). 위치를 못 찾으면 null. */
export function caretRect(doc: FlowDocument, root: ParentNode, pos: Pos): DOMRect | null {
  const point = domFromPos(doc, root, pos);
  if (!point) return null;
  const range = document.createRange();
  range.setStart(point.node, point.offset);
  range.collapse(true);
  let rect = range.getClientRects()[0] ?? null;
  if (!rect || (rect.height === 0 && rect.width === 0)) {
    // 개체 앞뒤 · 빈 문단: 이웃 요소의 가장자리를 쓴다
    const node = point.node.childNodes[point.offset] ?? point.node.childNodes[point.offset - 1] ?? point.node;
    const el = node instanceof Element ? node : node.parentElement;
    const box = visibleBox(el);
    if (!box) return null;
    const after = node === point.node.childNodes[point.offset - 1] && node !== point.node.childNodes[point.offset];
    rect = new DOMRect(after ? box.right : box.left, box.top, 0, box.height);
  }
  return rect;
}

/** display: contents 껍데기는 상자가 없으니 그 안 첫 상자를 쓴다 */
function visibleBox(el: Element | null): DOMRect | null {
  if (!el) return null;
  const r = el.getBoundingClientRect();
  if (r.width || r.height) return r;
  for (const child of Array.from(el.children)) {
    const b = visibleBox(child);
    if (b) return b;
  }
  return null;
}

/** 두 모델 위치 사이를 덮는 사각형들 (선택 영역 칠하기) */
export function selectionRects(doc: FlowDocument, root: ParentNode, a: Pos, b: Pos): DOMRect[] {
  const start = domFromPos(doc, root, a);
  const end = domFromPos(doc, root, b);
  if (!start || !end) return [];
  const range = document.createRange();
  try {
    range.setStart(start.node, start.offset);
    range.setEnd(end.node, end.offset);
  } catch {
    return [];
  }
  return Array.from(range.getClientRects()).filter((r) => r.width > 0.5 && r.height > 0);
}

/** 화면 좌표에 있는 모델 위치 */
export function posFromPoint(doc: FlowDocument, x: number, y: number): Pos | null {
  const range = document.caretRangeFromPoint?.(x, y);
  if (range) {
    const pos = posFromDom(doc, range.startContainer, range.startOffset);
    if (pos) return adjustObjectSide(doc, pos, range.startContainer, x);
  }
  // 문단 밖(여백 등): 그 높이의 문단을 찾아 처음이나 끝으로
  const hit = document.elementFromPoint(x, y);
  const para = ownParagraph(hit);
  if (!para) return null;
  const model = getParagraph(doc, para.dataset.path!);
  if (!model) return null;
  const r = para.getBoundingClientRect();
  return { path: para.dataset.path!, offset: x > r.left + r.width / 2 ? offsetBefore(model.inlines, model.inlines.length) : 0 };
}

/** 개체 위를 누르면 개체의 왼쪽 절반은 앞, 오른쪽 절반은 뒤 */
function adjustObjectSide(doc: FlowDocument, pos: Pos, node: Node, x: number): Pos {
  const el = node instanceof Element ? node : node.parentElement;
  const obj = el?.closest(".flow-obj");
  const para = ownParagraph(el);
  if (!obj || !para || ownParagraph(obj.parentElement) !== para) return pos;
  const box = visibleBox(obj);
  if (box && x > box.left + box.width / 2) return { ...pos, offset: pos.offset + 1 };
  void doc;
  return pos;
}

/** 화면 순서대로 편집할 수 있는 문단 경로 (쪽에서 잘려 여러 번 나와도 한 번만). region을 주면 그 영역만. */
export function paragraphOrder(root: ParentNode, region?: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const el of Array.from(root.querySelectorAll<HTMLElement>(PARA))) {
    const p = el.dataset.path!;
    if (region != null && regionOf(p) !== region) continue;
    if (!seen.has(p)) {
      seen.add(p);
      out.push(p);
    }
  }
  return out;
}
