import { FlowDocument, ListDef, ParaStyle } from "../../../../types/flow";
import { applyParaStyle, currentParaStyle, EditResult, getParagraph, isCollapsed, paragraphLength, Selection } from "./model";

/** 글머리표 · 번호 자리 내어쓰기 (HWPUNIT, 15pt) */
export const BULLET_INDENT = 1500;

/** 편집에서 새로 켜는 문단 번호 목록 (저장할 때 각 형식의 번호 정의로 만든다) */
export const NUMBER_LIST = "omnidoc:number";

/** 한글 기본 문단 번호 모양: 1. 가. 1) 가) (1) (가) ① */
export const NUMBER_DEF: ListDef = {
  levels: [
    { text: "%1.", format: "digit", start: 1 },
    { text: "%2.", format: "hangul", start: 1 },
    { text: "%3)", format: "digit", start: 1 },
    { text: "%4)", format: "hangul", start: 1 },
    { text: "(%5)", format: "digit", start: 1 },
    { text: "(%6)", format: "hangul", start: 1 },
    { text: "%7", format: "circledDigit", start: 1 },
  ],
};

export type ListKind = "bullet" | "number";

/** 문단 모양이 글머리표인지 번호인지 */
export function listKind(doc: FlowDocument, style: ParaStyle | undefined): ListKind | null {
  if (!style) return null;
  if (style.bullet) return "bullet";
  const ref = style.list;
  if (!ref) return null;
  if (ref.id === "outline") return "number";
  const def = doc.lists?.[ref.id];
  const lvl = def?.levels[Math.min(ref.level, def.levels.length - 1)];
  if (!lvl) return null;
  return lvl.format ? "number" : lvl.text ? "bullet" : null;
}

/** 글머리표 · 문단 번호를 켜고 끈다 (커서 문단 기준, 고른 문단들 모두) */
export function toggleList(doc: FlowDocument, sel: Selection, kind: ListKind): EditResult {
  const para = currentParaStyle(doc, sel);
  if (!para) return { doc, sel };
  const on = listKind(doc, para) !== kind;
  const wasList = !!(para.bullet || para.list);
  if (!on) {
    const indent = para.indent === -BULLET_INDENT ? { indent: 0, left: Math.max(0, para.left - BULLET_INDENT) } : {};
    return applyParaStyle(doc, sel, { bullet: null, list: null, ...indent });
  }
  // 번호 자리만큼 내어 쓴다 (이미 목록이었거나 내어쓰기가 있으면 그대로)
  const indent = !wasList && para.indent >= 0 ? { indent: -BULLET_INDENT, left: para.left + BULLET_INDENT } : {};
  if (kind === "bullet") return applyParaStyle(doc, sel, { bullet: "●", list: null, ...indent });
  const withDef = doc.lists?.[NUMBER_LIST] ? doc : { ...doc, lists: { ...doc.lists, [NUMBER_LIST]: NUMBER_DEF } };
  return applyParaStyle(withDef, sel, { bullet: null, list: { id: NUMBER_LIST, level: 0 }, ...indent });
}

/** 번호 수준을 한 단계 내리거나(1) 올린다(-1). 번호 문단이 아니면 null. */
export function changeListLevel(doc: FlowDocument, sel: Selection, delta: 1 | -1): EditResult | null {
  const para = currentParaStyle(doc, sel);
  const ref = para?.list;
  if (!para || !ref) return null;
  const def = ref.id === "outline" ? null : doc.lists?.[ref.id];
  const max = def ? def.levels.length - 1 : 6;
  const level = Math.max(0, Math.min(max, ref.level + delta));
  if (level === ref.level) return { doc, sel };
  return applyParaStyle(doc, sel, { list: { ...ref, level }, left: Math.max(0, para.left + delta * BULLET_INDENT) });
}

/** 빈 목록 문단에서 Enter: 목록을 끝낸다 (번호 · 글머리표를 끈다). 해당 없으면 null. */
export function endListOnEmpty(doc: FlowDocument, sel: Selection): EditResult | null {
  if (!isCollapsed(sel)) return null;
  const p = getParagraph(doc, sel.focus.path);
  if (!p || paragraphLength(p) > 0) return null;
  const kind = listKind(doc, doc.paraStyles[p.style]);
  return kind ? toggleList(doc, sel, kind) : null;
}

/** 목록 문단 맨 앞에서 Tab: 수준을 바꾼다. 해당 없으면 null. */
export function tabInList(doc: FlowDocument, sel: Selection, back: boolean): EditResult | null {
  if (!isCollapsed(sel) || sel.focus.offset !== 0) return null;
  return changeListLevel(doc, sel, back ? -1 : 1);
}
