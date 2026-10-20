import { formatNumberShape } from "../../../lib/numberShape";
import { FlowDocument, Inline, ListDef, Paragraph } from "../../../types/flow";

/** 번호를 바꿔 넣은 문단 (같은 번호면 전에 만든 것을 다시 써서 다시 재지 않게) */
const derived = new WeakMap<Paragraph, Paragraph>();

function withMarker(p: Paragraph, marker: string | undefined): Paragraph {
  const cached = derived.get(p);
  if (cached && cached.marker === marker) return cached;
  const next = { ...p, marker };
  derived.set(p, next);
  return next;
}

/** 목록 id(구역 개요 번호면 그 구역의 목록)의 정의 */
function resolve(doc: FlowDocument, id: string, outline: string | undefined): [string, ListDef] | null {
  const real = id === "outline" ? outline : id;
  const def = real ? doc.lists?.[real] : undefined;
  return real && def && def.levels.length ? [real, def] : null;
}

/** 한 수준 번호를 하나 세고 번호 글자를 만든다 */
export function nextLabel(def: ListDef, level: number, counters: (number | undefined)[]): string {
  const i = Math.max(0, Math.min(level, def.levels.length - 1));
  const lvl = def.levels[i];
  counters[i] = counters[i] === undefined ? lvl.start : counters[i]! + 1;
  // 아래 수준은 다시 센다 (다시 세기 수준이 정해져 있으면 그 수준보다 위가 셀 때만, 0이면 다시 세지 않는다)
  for (let j = i + 1; j < def.levels.length; j++) {
    const r = def.levels[j].restart;
    if (r == null || (r !== 0 && i < r)) counters[j] = undefined;
  }
  const text = lvl.text.replace(/%([1-9])/g, (_, d: string) => {
    const k = Number(d) - 1;
    const at = def.levels[k];
    if (!at?.format) return "";
    const n = counters[k] ?? at.start;
    return lvl.legal && k < i ? String(n) : formatNumberShape(n, at.format);
  });
  return text ? text + (lvl.suffix ?? "") : "";
}

/**
 * 문단 번호를 문서 순서대로 다시 세어 marker에 넣는다 (편집 중에도 번호가 맞게).
 * 본문 · 표 칸 · 글상자 문단을 차례로 센다. 바뀐 문단만 새 객체로 바꾼다.
 */
export function withListMarkers(doc: FlowDocument): FlowDocument {
  if (!doc.lists || Object.keys(doc.lists).length === 0) return doc;
  const counters = new Map<string, (number | undefined)[]>();

  const visitInlines = (inlines: Inline[], outline: string | undefined): Inline[] => {
    let out: Inline[] | null = null;
    inlines.forEach((inline, n) => {
      let next: Inline = inline;
      if (inline.type === "table") {
        let rows = inline.rows;
        inline.rows.forEach((row, r) =>
          row.forEach((cell, c) => {
            const ps = visit(cell.paragraphs, outline);
            if (ps === cell.paragraphs) return;
            if (rows === inline.rows) rows = inline.rows.map((x) => [...x]);
            rows[r][c] = { ...cell, paragraphs: ps };
          }),
        );
        if (rows !== inline.rows) next = { ...inline, rows };
      } else if (inline.type === "shape" && inline.text) {
        const ps = visit(inline.text.paragraphs, outline);
        if (ps !== inline.text.paragraphs) next = { ...inline, text: { ...inline.text, paragraphs: ps } };
      }
      if (next !== inline) {
        out ??= [...inlines];
        out[n] = next;
      }
    });
    return out ?? inlines;
  };

  const visit = (ps: Paragraph[], outline: string | undefined): Paragraph[] => {
    let out: Paragraph[] | null = null;
    ps.forEach((p, i) => {
      let q = p;
      const style = doc.paraStyles[p.style];
      const ref = style?.list;
      const found = ref ? resolve(doc, ref.id, outline) : null;
      if (ref && found) {
        const [id, def] = found;
        let c = counters.get(id);
        if (!c) counters.set(id, (c = []));
        const label = nextLabel(def, ref.level, c);
        if (label !== (p.marker ?? "")) q = withMarker(p, label);
      } else if (!ref && p.marker !== undefined && !style?.bullet) {
        // 번호를 끈 문단: 읽을 때 적어 둔 번호를 지운다
        q = withMarker(p, undefined);
      }
      const inlines = visitInlines(q.inlines, outline);
      if (inlines !== q.inlines) q = { ...q, inlines };
      if (q !== p) {
        out ??= [...ps];
        out[i] = q;
      }
    });
    return out ?? ps;
  };

  let changed = false;
  const sections = doc.sections.map((section) => {
    const paragraphs = visit(section.paragraphs, section.outline);
    if (paragraphs === section.paragraphs) return section;
    changed = true;
    return { ...section, paragraphs };
  });
  return changed ? { ...doc, sections } : doc;
}
