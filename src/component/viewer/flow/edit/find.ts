/**
 * 찾기 · 바꾸기. 문서 순서대로 본문 문단과 그 안의 표 칸 · 글상자 · 캡션 · 각주 문단을 모두 훑는다.
 * 찾는 글은 문단 안에서만 이어진다 (문단을 넘는 글은 찾지 않는다, 한글과 같음).
 */
import { FlowDocument, Paragraph, Shape } from "../../../../types/flow";
import { EditResult, Path, paragraphText, Selection, typeText } from "./model";

export interface Match {
  path: Path;
  start: number;
  end: number;
}

export interface FindOptions {
  /** 대소문자 구분 */
  matchCase?: boolean;
  /** 온전한 낱말만 */
  wholeWord?: boolean;
}

/** 편집할 수 있는 모든 문단을 문서 순서대로 (경로와 함께) */
export function* allParagraphs(doc: FlowDocument): Generator<{ path: Path; paragraph: Paragraph }> {
  for (let s = 0; s < doc.sections.length; s++) {
    yield* walk(doc.sections[s].paragraphs, String(s));
  }
}

function* walk(paragraphs: Paragraph[], container: string): Generator<{ path: Path; paragraph: Paragraph }> {
  for (let i = 0; i < paragraphs.length; i++) {
    const path = `${container}:${i}`;
    const paragraph = paragraphs[i];
    yield { path, paragraph };
    for (let k = 0; k < paragraph.inlines.length; k++) {
      const inline = paragraph.inlines[k];
      const base = `${path}/${k}`;
      if (inline.type === "table") {
        if (inline.caption) yield* walk(inline.caption.paragraphs, `${base}.cap`);
        for (let r = 0; r < inline.rows.length; r++) {
          for (let c = 0; c < inline.rows[r].length; c++) yield* walk(inline.rows[r][c].paragraphs, `${base}.${r}.${c}`);
        }
      } else if (inline.type === "shape") {
        yield* walkShape(inline, base);
      } else if (inline.type === "note") {
        yield* walk(inline.paragraphs, `${base}.n`);
      }
    }
  }
}

/** 글상자 문단 (묶음이면 안쪽 도형들의 글상자까지, 경로 "….g번호") */
function* walkShape(shape: Shape, base: string): Generator<{ path: Path; paragraph: Paragraph }> {
  if (shape.text) yield* walk(shape.text.paragraphs, `${base}.t`);
  if (shape.caption) yield* walk(shape.caption.paragraphs, `${base}.cap`);
  if (shape.kind.type === "group") {
    for (let k = 0; k < shape.kind.children.length; k++) yield* walkShape(shape.kind.children[k], `${base}.g${k}`);
  }
}

const isWordChar = (ch: string | undefined) => !!ch && /[\p{L}\p{N}_]/u.test(ch);

export function findAll(doc: FlowDocument, query: string, opts: FindOptions = {}): Match[] {
  if (!query) return [];
  const needle = opts.matchCase ? query : query.toLocaleLowerCase();
  const out: Match[] = [];
  for (const { path, paragraph } of allParagraphs(doc)) {
    const raw = paragraphText(paragraph);
    const text = opts.matchCase ? raw : raw.toLocaleLowerCase();
    for (let at = text.indexOf(needle); at >= 0; at = text.indexOf(needle, at + Math.max(1, needle.length))) {
      const end = at + needle.length;
      if (opts.wholeWord && (isWordChar(raw[at - 1]) || isWordChar(raw[end]))) continue;
      out.push({ path, start: at, end });
    }
  }
  return out;
}

export const matchSelection = (m: Match): Selection => ({ anchor: { path: m.path, offset: m.start }, focus: { path: m.path, offset: m.end } });

/** 지금 선택이 그 찾은 곳인가 */
export function isMatchSelected(sel: Selection | null, m: Match): boolean {
  if (!sel || sel.anchor.path !== m.path || sel.focus.path !== m.path) return false;
  const a = Math.min(sel.anchor.offset, sel.focus.offset);
  const b = Math.max(sel.anchor.offset, sel.focus.offset);
  return a === m.start && b === m.end;
}

/** 커서 다음(dir 1) · 앞(dir -1)으로 가장 가까운 찾은 곳 */
export function nextMatch(matches: Match[], order: Path[], from: { path: Path; offset: number } | null, dir: 1 | -1): number {
  if (matches.length === 0) return -1;
  if (!from) return dir > 0 ? 0 : matches.length - 1;
  const rank = new Map(order.map((p, i) => [p, i]));
  const at = rank.get(from.path) ?? -1;
  const cmp = (m: Match) => {
    const r = rank.get(m.path) ?? -1;
    return r !== at ? r - at : m.start - from.offset;
  };
  if (dir > 0) {
    const k = matches.findIndex((m) => cmp(m) > 0);
    return k >= 0 ? k : 0;
  }
  for (let k = matches.length - 1; k >= 0; k--) if (cmp(matches[k]) < 0) return k;
  return matches.length - 1;
}

/** 찾은 곳 하나를 바꾼다. 바뀐 글 끝에 커서. */
export function replaceOne(doc: FlowDocument, m: Match, replacement: string): EditResult {
  return typeText(doc, matchSelection(m), replacement);
}

/** 모두 바꾸기: 뒤에서부터 바꿔 앞쪽 위치가 어긋나지 않게 한다 */
export function replaceAll(doc: FlowDocument, matches: Match[], replacement: string): { doc: FlowDocument; count: number } {
  let d = doc;
  for (let k = matches.length - 1; k >= 0; k--) d = typeText(d, matchSelection(matches[k]), replacement).doc;
  return { doc: d, count: matches.length };
}
