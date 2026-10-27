/** 문서 비교: 쪽마다 글자 줄을 맞춰 보고 더한 줄 · 뺀 줄을 찾는다 */
import type { PDFDocumentProxy } from "pdfjs-dist";
import { Rect } from "../../../types/pdf";
import { pagePieces, toLines } from "./layout";

export interface Change {
  page: number;
  kind: "add" | "del";
  text: string;
  /** 이 문서 (새 문서) 쪽의 줄 위치 (PDF 좌표) */
  rect?: Rect;
  /** 비교한 문서 쪽 번호 */
  otherPage: number;
}

async function pageLines(doc: PDFDocumentProxy, i: number) {
  const p = await doc.getPage(i + 1);
  const vp = p.getViewport({ scale: 1 });
  const { pieces } = await pagePieces(p);
  return toLines(pieces).map((l) => {
    const a = vp.convertToPdfPoint(l.x0, l.y - l.size * 0.9) as [number, number];
    const b = vp.convertToPdfPoint(l.x1, l.y + l.size * 0.25) as [number, number];
    return { text: l.text.replace(/\s+/g, " ").trim(), rect: [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])] as Rect };
  });
}

/** 줄 목록 차이 (최장 공통 부분열) */
export function diffLines(a: string[], b: string[]): { kind: "same" | "add" | "del"; i: number; j: number }[] {
  const n = a.length;
  const m = b.length;
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out: { kind: "same" | "add" | "del"; i: number; j: number }[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) out.push({ kind: "same", i: i++, j: j++ });
    else if (dp[i + 1][j] >= dp[i][j + 1]) out.push({ kind: "del", i: i++, j });
    else out.push({ kind: "add", i, j: j++ });
  }
  while (i < n) out.push({ kind: "del", i: i++, j });
  while (j < m) out.push({ kind: "add", i, j: j++ });
  return out;
}

/** old (비교할 옛 문서) → cur (지금 문서) */
export async function compareDocs(old: PDFDocumentProxy, cur: PDFDocumentProxy, progress: (i: number, n: number) => void): Promise<Change[]> {
  const changes: Change[] = [];
  const n = Math.max(old.numPages, cur.numPages);
  for (let i = 0; i < n; i++) {
    progress(i + 1, n);
    const a = i < old.numPages ? await pageLines(old, i) : [];
    const b = i < cur.numPages ? await pageLines(cur, i) : [];
    for (const d of diffLines(a.map((x) => x.text), b.map((x) => x.text))) {
      if (d.kind === "add") changes.push({ page: Math.min(i, cur.numPages - 1), kind: "add", text: b[d.j].text, rect: b[d.j].rect, otherPage: i });
      else if (d.kind === "del") changes.push({ page: Math.min(i, cur.numPages - 1), kind: "del", text: a[d.i].text, rect: b[Math.min(d.j, b.length - 1)]?.rect, otherPage: i });
    }
  }
  return changes;
}
