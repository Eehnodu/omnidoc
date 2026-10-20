/**
 * 표 편집: 표 만들기, 줄 · 칸 넣기/지우기, 셀 합치기/나누기, 표 지우기.
 *
 * 모델의 표는 줄마다 "실제로 있는 칸"만 들고 있고(병합으로 가려진 자리는 없음), 칸의 열 위치는 위 줄에서
 * 내려온 병합 칸을 건너뛰며 센다. 여기서는 칸마다 격자 좌표(r, c)와 크기(rs, cs)를 붙인 목록으로 바꿔
 * 계산한 뒤 다시 줄 목록으로 되돌린다. 구조가 바뀐 표는 dirty로 표시해 저장할 때 통째로 새로 쓴다.
 */
import { BorderFill, Cell, FlowDocument, Inline, Paragraph, Table } from "../../../../types/flow";
import {
  deleteSelection,
  EditResult,
  getParagraph,
  inlineLength,
  joinPath,
  paragraphLength,
  Path,
  Pos,
  sectionOf,
  Selection,
  splitParagraph,
  splitPath,
  updateParagraph,
  updateParagraphs,
} from "./model";

interface Placed {
  cell: Cell;
  r: number;
  c: number;
  rs: number;
  cs: number;
}

/** 칸 문단 경로 → 표가 든 문단 경로 · 개체 번호 · 줄 · 줄 안 칸 번호 */
export function cellAddress(path: Path): { paraPath: Path; index: number; row: number; cell: number } | null {
  const { container } = splitPath(path);
  const slash = container.lastIndexOf("/");
  if (slash < 0) return null;
  const parts = container.slice(slash + 1).split(".");
  if (parts.length !== 3 || parts.some((x) => x === "" || Number.isNaN(Number(x)))) return null;
  return { paraPath: container.slice(0, slash), index: Number(parts[0]), row: Number(parts[1]), cell: Number(parts[2]) };
}

export function tableAt(doc: FlowDocument, path: Path): { table: Table; paraPath: Path; index: number; row: number; cell: number } | null {
  const at = cellAddress(path);
  if (!at) return null;
  const inline = getParagraph(doc, at.paraPath)?.inlines[at.index];
  return inline?.type === "table" ? { table: inline, ...at } : null;
}

export function place(t: Table): Placed[] {
  const rows = t.rows.length;
  const cols = Math.max(1, t.colWidths.length);
  const taken = Array.from({ length: rows }, () => new Array<boolean>(cols).fill(false));
  const out: Placed[] = [];
  t.rows.forEach((row, r) => {
    let c = 0;
    for (const cell of row) {
      while (c < cols && taken[r][c]) c++;
      const rs = Math.max(1, cell.rowSpan);
      const cs = Math.max(1, cell.colSpan);
      for (let rr = r; rr < Math.min(rows, r + rs); rr++) for (let cc = c; cc < Math.min(cols, c + cs); cc++) taken[rr][cc] = true;
      out.push({ cell, r, c, rs, cs });
      c += cs;
    }
  });
  return out;
}

/** 격자 칸 목록 → 표 (줄마다 열 순서로) */
function rebuild(t: Table, placed: Placed[], rows: number, colWidths: number[]): Table {
  const out: Cell[][] = Array.from({ length: rows }, () => []);
  for (const p of [...placed].sort((a, b) => a.r - b.r || a.c - b.c)) {
    const width = colWidths.slice(p.c, p.c + p.cs).reduce((a, b) => a + b, 0);
    out[p.r]?.push({ ...p.cell, rowSpan: p.rs, colSpan: p.cs, width });
  }
  return { ...t, rows: out, colWidths, width: colWidths.reduce((a, b) => a + b, 0), repeatRows: Math.min(t.repeatRows, rows), dirty: true };
}

const covers = (p: Placed, r: number, c: number) => p.r <= r && r < p.r + p.rs && p.c <= c && c < p.c + p.cs;

/** 새 빈 칸 (이웃 칸의 테두리 · 여백 · 높이를 이어받는다) */
function blankCell(like: Cell | undefined): Cell {
  const style = like?.paragraphs[0];
  return {
    colSpan: 1,
    rowSpan: 1,
    width: like?.width ?? 1000,
    height: like ? Math.min(like.height, 2000) : 1000,
    borderFill: like?.borderFill ?? null,
    vAlign: like?.vAlign ?? "middle",
    padding: like?.padding ?? [141, 510, 141, 510],
    paragraphs: [{ style: style?.style ?? 0, charStyle: style?.charStyle ?? 0, pageBreak: false, inlines: [], dirty: true }],
    // Word 칸 · 행 속성(음영 · 테두리 · 행 높이 규칙 등)도 이웃 칸을 따른다
    ...(like?.props ? { props: like.props } : {}),
    ...(like?.rowProps ? { rowProps: like.rowProps } : {}),
  };
}

export function gridPos(t: Table, row: number, cell: number): Placed | undefined {
  const target = t.rows[row]?.[cell];
  return place(t).find((p) => p.cell === target);
}

/** at 줄 앞에 빈 줄을 넣는다 (at = 줄 수면 맨 아래) */
export function insertRow(t: Table, at: number): Table {
  const placed = place(t).map((p) => ({ ...p }));
  for (const p of placed) {
    if (p.r >= at) p.r++;
    else if (p.r + p.rs > at) p.rs++;
  }
  const cols = t.colWidths.length;
  const near = (c: number) => place(t).find((p) => covers(p, Math.min(at, t.rows.length - 1), c))?.cell;
  for (let c = 0; c < cols; c++) {
    if (!placed.some((p) => covers(p, at, c))) placed.push({ cell: blankCell(near(c)), r: at, c, rs: 1, cs: 1 });
  }
  return rebuild(t, placed, t.rows.length + 1, t.colWidths);
}

export function deleteRow(t: Table, at: number): Table {
  if (t.rows.length <= 1) return t;
  const placed: Placed[] = [];
  for (const p of place(t)) {
    if (p.r === at) {
      // 아래로 걸친 칸은 한 줄 줄여 남긴다
      if (p.rs > 1) placed.push({ ...p, rs: p.rs - 1 });
    } else if (p.r > at) placed.push({ ...p, r: p.r - 1 });
    else if (p.r + p.rs > at) placed.push({ ...p, rs: p.rs - 1 });
    else placed.push({ ...p });
  }
  return rebuild(t, placed, t.rows.length - 1, t.colWidths);
}

/** at 칸 앞에 빈 칸을 넣는다. 새 칸 폭은 이웃 칸을 반으로 나눠 표 폭을 지킨다. */
export function insertColumn(t: Table, at: number): Table {
  const placed = place(t).map((p) => ({ ...p }));
  for (const p of placed) {
    if (p.c >= at) p.c++;
    else if (p.c + p.cs > at) p.cs++;
  }
  const neighbor = Math.min(at, t.colWidths.length - 1);
  const half = Math.round(t.colWidths[neighbor] / 2);
  const widths = [...t.colWidths];
  widths[neighbor] -= half;
  widths.splice(at, 0, half);
  const rows = t.rows.length;
  for (let r = 0; r < rows; r++) {
    if (!placed.some((p) => covers(p, r, at))) {
      const like = place(t).find((p) => covers(p, r, neighbor))?.cell;
      placed.push({ cell: blankCell(like), r, c: at, rs: 1, cs: 1 });
    }
  }
  return rebuild(t, placed, rows, widths);
}

export function deleteColumn(t: Table, at: number): Table {
  if (t.colWidths.length <= 1) return t;
  const placed: Placed[] = [];
  for (const p of place(t)) {
    if (p.c === at) {
      if (p.cs > 1) placed.push({ ...p, cs: p.cs - 1 });
    } else if (p.c > at) placed.push({ ...p, c: p.c - 1 });
    else if (p.c + p.cs > at) placed.push({ ...p, cs: p.cs - 1 });
    else placed.push({ ...p });
  }
  const widths = t.colWidths.filter((_, i) => i !== at);
  return rebuild(t, placed, t.rows.length, widths);
}

/** 사각형 (r1,c1)~(r2,c2) 칸들을 합친다. 걸친 병합 칸이 사각형 밖으로 나가면 사각형을 넓힌다. */
export function mergeCells(t: Table, r1: number, c1: number, r2: number, c2: number): Table {
  let [top, left, bottom, right] = [Math.min(r1, r2), Math.min(c1, c2), Math.max(r1, r2), Math.max(c1, c2)];
  const all = place(t);
  // 걸친 칸을 다 담을 때까지 넓힌다
  for (let grow = true; grow; ) {
    grow = false;
    for (const p of all) {
      const inside = p.r <= bottom && p.r + p.rs - 1 >= top && p.c <= right && p.c + p.cs - 1 >= left;
      if (!inside) continue;
      const nt = Math.min(top, p.r);
      const nl = Math.min(left, p.c);
      const nb = Math.max(bottom, p.r + p.rs - 1);
      const nr = Math.max(right, p.c + p.cs - 1);
      if (nt !== top || nl !== left || nb !== bottom || nr !== right) {
        [top, left, bottom, right] = [nt, nl, nb, nr];
        grow = true;
      }
    }
  }
  const inRect = (p: Placed) => p.r >= top && p.r <= bottom && p.c >= left && p.c <= right;
  const members = all.filter(inRect);
  if (members.length <= 1) return t;
  const first = members.find((p) => p.r === top && p.c === left) ?? members[0];
  // 내용이 있는 칸의 문단들을 차례로 모은다
  const paragraphs: Paragraph[] = members
    .sort((a, b) => a.r - b.r || a.c - b.c)
    .flatMap((p) => p.cell.paragraphs.filter((q) => paragraphLength(q) > 0));
  const merged: Placed = {
    cell: { ...first.cell, paragraphs: paragraphs.length ? paragraphs : first.cell.paragraphs },
    r: top,
    c: left,
    rs: bottom - top + 1,
    cs: right - left + 1,
  };
  const placed = all.filter((p) => !inRect(p)).concat(merged);
  return rebuild(t, placed, t.rows.length, t.colWidths);
}

/** 합친 칸을 다시 나눈다 (가려졌던 자리에 빈 칸) */
export function splitCell(t: Table, row: number, cell: number): Table {
  const target = gridPos(t, row, cell);
  if (!target || (target.rs === 1 && target.cs === 1)) return t;
  const placed = place(t).filter((p) => p.cell !== target.cell);
  for (let r = target.r; r < target.r + target.rs; r++) {
    for (let c = target.c; c < target.c + target.cs; c++) {
      placed.push(r === target.r && c === target.c ? { ...target, rs: 1, cs: 1 } : { cell: blankCell(target.cell), r, c, rs: 1, cs: 1 });
    }
  }
  return rebuild(t, placed, t.rows.length, t.colWidths);
}

/** (r, c) 격자 자리를 덮는 칸의 모델 위치 (줄, 줄 안 번호) */
export function cellIndexAt(t: Table, r: number, c: number): { row: number; cell: number } | null {
  for (let row = 0; row < t.rows.length; row++) {
    for (let i = 0; i < t.rows[row].length; i++) {
      const p = gridPos(t, row, i);
      if (p && covers(p, r, c)) return { row, cell: i };
    }
  }
  return null;
}

// ───────── 문서 단위 명령 ─────────

const caret = (pos: Pos): Selection => ({ anchor: pos, focus: pos });
const cellPath = (paraPath: Path, index: number, row: number, cell: number, p = 0) => `${paraPath}/${index}.${row}.${cell}:${p}`;

/** 표를 바꾼 문서 (표가 든 문단은 그대로 두고 그 표만 바꿔 끼운다) */
function replaceTable(doc: FlowDocument, paraPath: Path, index: number, next: Table | null): FlowDocument {
  return updateParagraph(
    doc,
    paraPath,
    (p) => ({ ...p, inlines: next ? p.inlines.map((i, k): Inline => (k === index ? { type: "table", ...next } : i)) : p.inlines.filter((_, k) => k !== index) }),
    next == null,
  );
}

export type TableCommand =
  | "rowAbove"
  | "rowBelow"
  | "colLeft"
  | "colRight"
  | "deleteRow"
  | "deleteCol"
  | "merge"
  | "split"
  | "deleteTable";

/** 커서(또는 선택한 칸들)가 든 표에 명령을 적용한다 */
export function tableCommand(doc: FlowDocument, sel: Selection, cmd: TableCommand): EditResult {
  const at = tableAt(doc, sel.focus.path);
  if (!at) return { doc, sel };
  const { table, paraPath, index, row, cell } = at;
  const pos = gridPos(table, row, cell);
  if (!pos) return { doc, sel };
  const goTo = (t: Table, r: number, c: number): Selection => {
    const k = cellIndexAt(t, r, c) ?? { row: 0, cell: 0 };
    return caret({ path: cellPath(paraPath, index, k.row, k.cell), offset: 0 });
  };
  let next: Table;
  let target: [number, number];
  switch (cmd) {
    case "rowAbove":
      next = insertRow(table, pos.r);
      target = [pos.r, pos.c];
      break;
    case "rowBelow":
      next = insertRow(table, pos.r + pos.rs);
      target = [pos.r + pos.rs, pos.c];
      break;
    case "colLeft":
      next = insertColumn(table, pos.c);
      target = [pos.r, pos.c];
      break;
    case "colRight":
      next = insertColumn(table, pos.c + pos.cs);
      target = [pos.r, pos.c + pos.cs];
      break;
    case "deleteRow":
      if (table.rows.length <= 1) return tableCommand(doc, sel, "deleteTable");
      next = deleteRow(table, pos.r);
      target = [Math.min(pos.r, next.rows.length - 1), pos.c];
      break;
    case "deleteCol":
      if (table.colWidths.length <= 1) return tableCommand(doc, sel, "deleteTable");
      next = deleteColumn(table, pos.c);
      target = [pos.r, Math.min(pos.c, next.colWidths.length - 1)];
      break;
    case "merge": {
      const other = tableAt(doc, sel.anchor.path);
      if (!other || other.paraPath !== paraPath || other.index !== index) return { doc, sel };
      const a = gridPos(table, other.row, other.cell);
      if (!a) return { doc, sel };
      next = mergeCells(table, a.r, a.c, pos.r, pos.c);
      target = [Math.min(a.r, pos.r), Math.min(a.c, pos.c)];
      break;
    }
    case "split":
      next = splitCell(table, row, cell);
      target = [pos.r, pos.c];
      break;
    case "deleteTable": {
      const d = replaceTable(doc, paraPath, index, null);
      const before = getParagraph(doc, paraPath)!.inlines.slice(0, index).reduce((n, i) => n + inlineLength(i), 0);
      return { doc: d, sel: caret({ path: paraPath, offset: Math.min(before, paragraphLength(getParagraph(d, paraPath)!)) }) };
    }
  }
  if (next === table) return { doc, sel };
  return { doc: replaceTable(doc, paraPath, index, next), sel: goTo(next, target[0], target[1]) };
}

/** 모든 변이 실선인 테두리 번호 (없으면 새로 만든다) */
function solidBorder(doc: FlowDocument): { doc: FlowDocument; id: number } {
  for (const [key, f] of Object.entries(doc.borderFills)) {
    const solid = [f.left, f.right, f.top, f.bottom].every((b) => b?.style === "solid");
    if (solid && !f.background) return { doc, id: Number(key) };
  }
  const id = Math.max(0, ...Object.keys(doc.borderFills).map(Number)) + 1;
  const border = { style: "solid" as const, width: 0.12, color: "#000000" };
  const fill: BorderFill = { left: border, right: border, top: border, bottom: border, background: null };
  return { doc: { ...doc, borderFills: { ...doc.borderFills, [id]: fill } }, id };
}

/** 커서 자리에 rows × cols 표를 만든다 (본문 폭에 맞춰 칸을 고르게). 커서는 첫 칸으로. */
export function insertTable(doc: FlowDocument, sel: Selection, rows: number, cols: number): EditResult {
  const cleared = deleteSelection(doc, sel);
  const s = sectionOf(cleared.pos.path);
  const section = cleared.doc.sections[s];
  const { doc: d0, id: fill } = solidBorder(cleared.doc);
  const here = getParagraph(d0, cleared.pos.path);
  if (!here || !section) return { doc, sel };
  // 표 칸 안이면 그 칸 폭에 맞춘다
  const inCell = tableAt(d0, cleared.pos.path);
  const m = section.page.margin;
  const outer = inCell ? gridPos(inCell.table, inCell.row, inCell.cell)?.cell.width ?? 20000 : section.page.width - m.left - m.right;
  const width = Math.max(cols * 1000, outer - 283 * 2);
  const colWidth = Math.floor(width / cols);
  const colWidths = Array.from({ length: cols }, (_, i) => (i === cols - 1 ? width - colWidth * (cols - 1) : colWidth));
  const emptyPara = (): Paragraph => ({ style: here.style, charStyle: here.charStyle, pageBreak: false, inlines: [], dirty: true });
  // 표 칸은 문서 기본 모양(0번, 보통 "바탕글")으로 시작한다 (제목 문단에서 만들어도 칸 글이 제목 모양이 되지 않게)
  const cellPara = (): Paragraph => ({ style: doc.paraStyles[0] ? 0 : here.style, charStyle: doc.charStyles[0] ? 0 : here.charStyle, pageBreak: false, inlines: [], dirty: true });
  const table: Table = {
    width,
    colWidths,
    borderFill: fill,
    rows: Array.from({ length: rows }, () =>
      colWidths.map(
        (w): Cell => ({ colSpan: 1, rowSpan: 1, width: w, height: 1000, borderFill: fill, vAlign: "middle", padding: [141, 510, 141, 510], paragraphs: [cellPara()] }),
      ),
    ),
    repeatRows: 0,
    caption: null,
    dirty: true,
  };
  const { container, index } = splitPath(cleared.pos.path);
  const tablePara: Paragraph = { style: here.style, charStyle: here.charStyle, pageBreak: false, inlines: [{ type: "table", ...table }], dirty: true };
  const visible = here.inlines.some((i) => i.type !== "hidden");
  let tableIndex: number;
  const next = updateParagraphs(d0, container, (ps) => {
    if (!visible) {
      // 빈 문단(구역 정의만 있는 문단 포함)이면 그 문단에 표를 넣고 뒤에 빈 문단을 하나 둔다
      tableIndex = index;
      const p = { ...ps[index], inlines: [...ps[index].inlines, { type: "table" as const, ...table }], dirty: true };
      return [...ps.slice(0, index), p, emptyPara(), ...ps.slice(index + 1)];
    }
    const [a, b] = splitParagraph(ps[index], cleared.pos.offset);
    tableIndex = index + 1;
    return [...ps.slice(0, index), a, tablePara, b, ...ps.slice(index + 1)];
  });
  const paraPath = joinPath(container, tableIndex!);
  const inlineIndex = (getParagraph(next, paraPath)?.inlines ?? []).findIndex((i) => i.type === "table");
  return { doc: next, sel: caret({ path: cellPath(paraPath, inlineIndex, 0, 0), offset: 0 }) };
}

/** Tab · Shift+Tab: 다음 · 앞 칸으로. 마지막 칸에서 Tab이면 아래에 줄을 넣는다. */
export function moveCell(doc: FlowDocument, sel: Selection, dir: 1 | -1): EditResult | null {
  const at = tableAt(doc, sel.focus.path);
  if (!at) return null;
  const { table, paraPath, index, row, cell } = at;
  const flat = table.rows.flatMap((r, ri) => r.map((_, ci) => [ri, ci] as const));
  const k = flat.findIndex(([r, c]) => r === row && c === cell);
  const next = flat[k + dir];
  if (next) {
    const path = cellPath(paraPath, index, next[0], next[1]);
    const len = paragraphLength(getParagraph(doc, path) ?? { style: 0, charStyle: 0, pageBreak: false, inlines: [] });
    return { doc, sel: { anchor: { path, offset: 0 }, focus: { path, offset: len } } };
  }
  if (dir < 0) return { doc, sel };
  const grown = insertRow(table, table.rows.length);
  const d = replaceTable(doc, paraPath, index, grown);
  return { doc: d, sel: caret({ path: cellPath(paraPath, index, grown.rows.length - 1, 0), offset: 0 }) };
}
