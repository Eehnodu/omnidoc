/** PDF 글자 조각 → 줄 · 문단 · 표 (Word · Excel 내보내기) */
import type { PDFPageProxy } from "pdfjs-dist";
import type { ExportPara } from "../../../api/document";

export interface Piece {
  str: string;
  x: number;
  y: number;
  w: number;
  size: number;
  bold: boolean;
}

export interface Line {
  y: number;
  size: number;
  x0: number;
  x1: number;
  pieces: Piece[];
  text: string;
  bold: boolean;
}

/** 쪽의 글자 조각 (회전 없는 가로 글자만, 쪽 좌표 pt) */
export async function pagePieces(page: PDFPageProxy): Promise<{ pieces: Piece[]; width: number; height: number }> {
  const tc = await page.getTextContent();
  const vp = page.getViewport({ scale: 1 });
  const styles = tc.styles as Record<string, { fontFamily?: string }>;
  const pieces: Piece[] = [];
  for (const it of tc.items) {
    if (!("str" in it) || !it.str) continue;
    const [a, b, c, d, e, f] = it.transform as number[];
    const size = Math.hypot(c, d) || Math.hypot(a, b) || 10;
    // 화면 좌표로 (회전한 쪽도 보이는 대로)
    const [vx, vy] = vp.convertToViewportPoint(e, f) as [number, number];
    const fam = `${it.fontName} ${styles[it.fontName]?.fontFamily ?? ""}`;
    pieces.push({ str: it.str, x: vx, y: vy, w: it.width * (vp.scale || 1), size, bold: /bold|black|heavy|semibold|굵/i.test(fam) });
  }
  return { pieces, width: vp.width, height: vp.height };
}

/** 같은 기준선끼리 묶어 줄로 (위에서 아래로) */
export function toLines(pieces: Piece[]): Line[] {
  const sorted = [...pieces].sort((p, q) => p.y - q.y || p.x - q.x);
  const lines: Line[] = [];
  for (const p of sorted) {
    const l = lines.find((x) => Math.abs(x.y - p.y) < Math.max(2, Math.min(x.size, p.size) * 0.45));
    if (l) l.pieces.push(p);
    else lines.push({ y: p.y, size: p.size, x0: 0, x1: 0, pieces: [p], text: "", bold: false });
  }
  for (const l of lines) {
    l.pieces.sort((p, q) => p.x - q.x);
    l.x0 = l.pieces[0].x;
    l.x1 = Math.max(...l.pieces.map((p) => p.x + p.w));
    // 글자 수가 가장 많은 크기
    const bySize = new Map<number, number>();
    for (const p of l.pieces) bySize.set(Math.round(p.size * 2) / 2, (bySize.get(Math.round(p.size * 2) / 2) ?? 0) + p.str.trim().length);
    l.size = [...bySize.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? l.pieces[0].size;
    l.bold = l.pieces.every((p) => p.bold);
    let text = "";
    let end = -Infinity;
    for (const p of l.pieces) {
      if (text && p.x - end > p.size * 0.22 && !text.endsWith(" ") && !p.str.startsWith(" ")) text += " ";
      text += p.str;
      end = p.x + p.w;
    }
    l.text = text.replace(/\s+/g, " ").trim();
  }
  return lines.filter((l) => l.text).sort((a, b) => a.y - b.y);
}

/** 줄 → 문단 (줄 간격 · 들여쓰기 · 정렬로) */
export function toParagraphs(lines: Line[], pageWidth: number): ExportPara[] {
  const out: (ExportPara & { y: number; x0: number; x1: number; lastY: number })[] = [];
  const center = pageWidth / 2;
  for (const l of lines) {
    const mid = (l.x0 + l.x1) / 2;
    const width = l.x1 - l.x0;
    const align = Math.abs(mid - center) < pageWidth * 0.04 && width < pageWidth * 0.7 && l.x0 > pageWidth * 0.18 ? 1 : l.x1 > pageWidth * 0.86 && l.x0 > pageWidth * 0.5 ? 2 : 0;
    const prev = out[out.length - 1];
    const gap = prev ? l.y - prev.lastY : Infinity;
    const join = prev && prev.align === 0 && align === 0 && Math.abs(prev.size - l.size) < 1 && gap < l.size * 1.7 && Math.abs(l.x0 - prev.x0) < l.size * 2.5 && prev.bold === l.bold;
    if (join) {
      prev.text += /[\p{L}\p{N}]$/u.test(prev.text) && /^[\p{L}\p{N}]/u.test(l.text) ? ` ${l.text}` : l.text.startsWith(" ") ? l.text : ` ${l.text}`;
      prev.lastY = l.y;
      prev.x1 = Math.max(prev.x1, l.x1);
    } else {
      out.push({ text: l.text, size: Math.round(l.size * 2) / 2, bold: l.bold, align, indent: align === 0 ? Math.max(0, l.x0 - 56.7) : 0, spaceBefore: prev ? Math.max(0, gap - l.size * 1.4) : 0, y: l.y, x0: l.x0, x1: l.x1, lastY: l.y });
    }
  }
  return out.map(({ y: _y, x0: _a, x1: _b, lastY: _c, ...p }) => p);
}

/** 줄 → 칸 (넓은 틈에서 나누고, 쪽 전체에서 열 위치를 맞춘다) */
export function toTable(lines: Line[]): string[][] {
  const rows: { x: number; text: string }[][] = lines.map((l) => {
    const cells: { x: number; text: string; end: number }[] = [];
    for (const p of l.pieces) {
      if (!p.str.trim()) continue;
      const last = cells[cells.length - 1];
      if (last && p.x - last.end < p.size * 1.2) {
        last.text += (p.x - last.end > p.size * 0.22 && !last.text.endsWith(" ") ? " " : "") + p.str;
        last.end = p.x + p.w;
      } else cells.push({ x: p.x, text: p.str, end: p.x + p.w });
    }
    return cells.map((c) => ({ x: c.x, text: c.text.trim() }));
  });
  // 칸이 둘 이상인 줄이 이어진 덩이 (표) 마다 열 위치를 맞춘다
  const out: string[][] = [];
  let block: { x: number; text: string }[][] = [];
  const flush = () => {
    if (!block.length) return;
    const starts = block.flat().map((c) => c.x).sort((a, b) => a - b);
    const cols: number[] = [];
    for (const x of starts) if (!cols.length || x - cols[cols.length - 1] > 12) cols.push(x);
    const grid = block.map((r) => {
      const row: string[] = Array(cols.length).fill("");
      for (const c of r) {
        let k = 0;
        cols.forEach((x, i) => {
          if (Math.abs(x - c.x) < Math.abs(cols[k] - c.x)) k = i;
        });
        row[k] = row[k] ? `${row[k]} ${c.text}` : c.text;
      }
      return row;
    });
    const used = cols.map((_, k) => grid.some((r) => r[k] !== ""));
    for (const r of grid) {
      const compact = r.filter((_, k) => used[k]);
      while (compact.length && compact[compact.length - 1] === "") compact.pop();
      out.push(compact);
    }
    block = [];
  };
  for (const r of rows) {
    if (r.length > 1) block.push(r);
    else {
      flush();
      out.push(r.map((c) => c.text));
    }
  }
  flush();
  return out;
}
