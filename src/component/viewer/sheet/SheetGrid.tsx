import { CSSProperties, ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Cell, CellStyle, Edge, Range, Sheet, SheetPicture, Workbook } from "../../../types/sheet";
import { imageUrl } from "../../../lib/imageUrl";
import { colLetters } from "./formula/parse";
import { Calc, colPx, digitWidth, extent, getCell, getRow, MAX_COLS, MAX_ROWS, mergeAt, rowPx } from "./model";
import { chartUrl } from "./chart";
import { formatValue } from "./numfmt";
import { CondEval, iconGlyph } from "./conditional";
import { tableLook, withTableLook } from "./tables";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Pos, SheetSel, selRange } from "./useSheetEditor";

export const HEADER_H = 22;

/** 시트 격자에서 쓰는 위치 계산 (px) */
export interface Geometry {
  rows: Float64Array; // rows[i] = i행 위쪽
  cols: Float64Array; // cols[i] = i열 왼쪽
  headerW: number;
  /** 행 머리글 왼쪽 윤곽(그룹) 띠 너비 */
  gutter: number;
  frozenW: number;
  frozenH: number;
  fr: number;
  fc: number;
}

/** 위치 → 번호 (이분 탐색) */
export function indexAt(pos: Float64Array, x: number): number {
  let lo = 0;
  let hi = pos.length - 2;
  if (x <= 0) return 0;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (pos[mid] <= x) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

export function useGeometry(sheet: Sheet, wb: Workbook, focus: Pos, view: { w: number; h: number }): Geometry {
  return useMemo(() => {
    const mdw = digitWidth(wb.defaultFont);
    const ext = extent(sheet);
    const nRows = Math.min(MAX_ROWS, Math.max(ext.rows + 100, 200, focus.r + 60, Math.ceil(view.h / 18) + 20));
    const nCols = Math.min(MAX_COLS, Math.max(ext.cols + 10, 30, focus.c + 15, Math.ceil(view.w / 50) + 5));
    const rows = new Float64Array(nRows + 1);
    // 기본 높이가 아닌 행만 따로
    const defaultH = Math.round(sheet.defaultRowHeight * (96 / 72));
    const special = new Map<number, number>();
    for (const r of sheet.rows) if (r.height !== undefined || r.hidden) special.set(r.index, rowPx(sheet, r.index));
    for (let i = 0; i < nRows; i++) rows[i + 1] = rows[i] + (special.get(i) ?? defaultH);
    const cols = new Float64Array(nCols + 1);
    for (let i = 0; i < nCols; i++) cols[i + 1] = cols[i] + colPx(sheet, i, mdw);
    const digits = String(nRows).length;
    const levels = sheet.rows.reduce((m, r) => Math.max(m, r.outline ?? 0), 0);
    const gutter = levels ? (levels + 1) * 12 + 4 : 0;
    const headerW = Math.max(40, digits * 8 + 16) + gutter;
    const [fr, fc] = sheet.freeze ?? [0, 0];
    return { rows, cols, headerW, gutter, frozenW: cols[Math.min(fc, nCols)], frozenH: rows[Math.min(fr, nRows)], fr, fc };
  }, [sheet, wb.defaultFont, focus.r, focus.c, view.w, view.h]);
}

// ───────── 셀 모양 → CSS ─────────

const EDGE: Record<string, string> = {
  thin: "1px solid",
  hair: "1px solid",
  medium: "2px solid",
  thick: "3px solid",
  dashed: "1px dashed",
  mediumDashed: "2px dashed",
  dotted: "1px dotted",
  double: "3px double",
  dashDot: "1px dashed",
  mediumDashDot: "2px dashed",
  dashDotDot: "1px dotted",
  mediumDashDotDot: "2px dotted",
  slantDashDot: "2px dashed",
};

const edgeCss = (e: Edge | undefined) => (e ? `${EDGE[e.style] ?? "1px solid"} ${e.color}` : undefined);

const PT = 96 / 72;

export function fontCss(st: CellStyle | undefined, fallback: string): CSSProperties {
  const f = st?.font;
  return {
    fontFamily: `"${f?.name || fallback}", "맑은 고딕", "Malgun Gothic", sans-serif`,
    fontSize: `${(f?.size ?? 11) * PT}px`,
    fontWeight: f?.bold ? 700 : undefined,
    fontStyle: f?.italic ? "italic" : undefined,
    textDecoration: [f?.underline && "underline", f?.strike && "line-through"].filter(Boolean).join(" ") || undefined,
    textDecorationStyle: f?.underline === "double" ? "double" : undefined,
    color: f?.color ?? "#000000",
  };
}

interface Visible {
  r1: number;
  r2: number;
  c1: number;
  c2: number;
}

interface Props {
  wb: Workbook;
  sheet: Sheet;
  sheetIndex: number;
  sel: SheetSel;
  geo: Geometry;
  zoom: number;
  /** 수식 입력 중 참조로 고르는 범위 (점선) */
  pickRange?: Range | null;
  /** 조건부 서식 계산기 */
  cond?: CondEval | null;
  /** 결과 대신 수식 보이기 (Ctrl+`) */
  showFormulas?: boolean;
  /** 메모를 모두 펼쳐 보인다 */
  showNotes?: boolean;
  /** 채우기 핸들 두 번 누르기 (옆 열 데이터 끝까지 채우기) */
  onFillAuto?: () => void;
  /** 고른 범위 테두리를 끌어 옮기기 (Ctrl이면 복사) */
  onMoveCells?: (src: Range, dest: Pos, copy: boolean) => void;
  /** 윤곽: 그룹 접기/펴기 (끝 행 다음 요약 행 번호 · 수준), 수준 단추 */
  onOutline?: (summaryRow: number, level: number) => void;
  onOutlineLevel?: (level: number) => void;
  /** 고른 그림 (누르면 고르고, 끌어 옮기고, 모서리로 크기를 바꾼다) */
  selectedPic?: number | null;
  onPicSelect?: (i: number | null) => void;
  onPicChange?: (i: number, pic: SheetPicture) => void;
  onSelect: (sel: SheetSel, extend: boolean, kind: "cell" | "row" | "col" | "all", dragging: boolean) => void;
  onDoubleClick: (p: Pos) => void;
  /** 채우기 핸들을 끌어 놓았다: 원본 범위 → 늘린 범위 */
  onFill?: (src: Range, target: Range) => void;
  /** 오른쪽 단추: 누른 곳 (행 · 열 머리글이면 kind) */
  onContextMenu?: (e: React.MouseEvent, at: { r: number; c: number; kind: "cell" | "row" | "col" | "all" }) => void;
  onResizeCol: (c: number, px: number) => void;
  onResizeRow: (r: number, px: number) => void;
  onAutoFitCol: (c: number) => void;
  onScroll: (scroll: { left: number; top: number; w: number; h: number }) => void;
  scrollRef: React.RefObject<HTMLDivElement | null>;
  children?: ReactNode;
}

/** 시트 격자: 보이는 칸만 그리고, 틀 고정은 위 · 왼쪽 · 모서리 층으로 붙여 둔다 */
export default function SheetGrid({ wb, sheet, sel, geo, zoom, pickRange, cond, showFormulas, showNotes, onFillAuto, onMoveCells, onOutline, onOutlineLevel, selectedPic, onPicSelect, onPicChange, onSelect, onDoubleClick, onFill, onContextMenu, onResizeCol, onResizeRow, onAutoFitCol, onScroll, scrollRef, children }: Props) {
  const [scroll, setScroll] = useState({ left: 0, top: 0, w: 800, h: 600 });
  const frame = useRef(0);
  const report = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const next = { left: el.scrollLeft / zoom, top: el.scrollTop / zoom, w: el.clientWidth / zoom, h: el.clientHeight / zoom };
    setScroll(next);
    onScroll(next);
  }, [scrollRef, zoom, onScroll]);
  const onScrollEvent = () => {
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(report);
  };
  useLayoutEffect(() => {
    report();
    const el = scrollRef.current;
    if (!el) return;
    const ro = new ResizeObserver(report);
    ro.observe(el);
    return () => ro.disconnect();
  }, [report, scrollRef]);

  const { rows, cols, headerW: HW, frozenW, frozenH, fr, fc } = geo;
  const totalW = cols[cols.length - 1];
  const totalH = rows[rows.length - 1];
  const fontName = wb.defaultFont.name;

  // 보이는 범위 (틀 고정 아래 · 오른쪽 영역)
  const vis: Visible = useMemo(() => {
    const viewW = scroll.w - HW;
    const viewH = scroll.h - HEADER_H;
    const c1 = Math.max(fc, indexAt(cols, scroll.left + frozenW));
    const c2 = Math.min(cols.length - 2, indexAt(cols, scroll.left + viewW) + 1);
    const r1 = Math.max(fr, indexAt(rows, scroll.top + frozenH));
    const r2 = Math.min(rows.length - 2, indexAt(rows, scroll.top + viewH) + 1);
    return { r1, r2, c1, c2 };
  }, [scroll, cols, rows, HW, frozenW, frozenH, fr, fc]);

  // ───── 마우스 ─────
  const drag = useRef<{ kind: "cell" | "row" | "col" | "all"; anchor: Pos } | null>(null);
  /** 채우기 핸들 끌기: 원본 범위와 지금 늘린 범위 */
  const filling = useRef<{ src: Range; target: Range } | null>(null);
  const [fillTarget, setFillTarget] = useState<Range | null>(null);
  const moving = useRef<{ src: Range; start: Pos; target: Range } | null>(null);
  // 그림 끌기: 옮기기 · 크기 바꾸기 (격자 좌표 px)
  type PicRect = { l: number; t: number; w: number; h: number };
  const picDrag = useRef<{ i: number; mode: "move" | "resize"; sx: number; sy: number; rect: PicRect; now: PicRect } | null>(null);
  const [picRect, setPicRect] = useState<({ i: number } & PicRect) | null>(null);
  const [moveTarget, setMoveTarget] = useState<Range | null>(null);
  /** 고른 범위 바깥 테두리 위인지 (끌어 옮기기) */
  const onBorder = (h: { gx: number; gy: number; r: number; c: number }) => {
    if (!onMoveCells || h.r < 0 || h.c < 0) return false;
    const rg = selRange(sel);
    if (rg.r2 >= MAX_ROWS - 1 || rg.c2 >= MAX_COLS - 1) return false;
    const x1 = cols[rg.c1];
    const x2 = cols[Math.min(rg.c2 + 1, cols.length - 1)];
    const y1 = rows[rg.r1];
    const y2 = rows[Math.min(rg.r2 + 1, rows.length - 1)];
    // 채우기 핸들 자리는 빼고
    if (Math.abs(h.gx - x2) <= 5 && Math.abs(h.gy - y2) <= 5) return false;
    const nearX = (Math.abs(h.gx - x1) <= 3 || Math.abs(h.gx - x2) <= 3) && h.gy >= y1 - 3 && h.gy <= y2 + 3;
    const nearY = (Math.abs(h.gy - y1) <= 3 || Math.abs(h.gy - y2) <= 3) && h.gx >= x1 - 3 && h.gx <= x2 + 3;
    return nearX || nearY;
  };
  const resize = useRef<{ col: boolean; index: number; start: number; size: number } | null>(null);
  const [guide, setGuide] = useState<{ col: boolean; at: number } | null>(null);

  /** 화면 좌표 → (행, 열, 영역) */
  const hit = (clientX: number, clientY: number) => {
    const el = scrollRef.current!;
    const box = el.getBoundingClientRect();
    const x = (clientX - box.left) / zoom;
    const y = (clientY - box.top) / zoom;
    const gx = x < HW ? -1 : x - HW < frozenW ? x - HW : x - HW + scroll.left;
    const gy = y < HEADER_H ? -1 : y - HEADER_H < frozenH ? y - HEADER_H : y - HEADER_H + scroll.top;
    const c = gx < 0 ? -1 : indexAt(cols, gx);
    const r = gy < 0 ? -1 : indexAt(rows, gy);
    return { r, c, gx, gy, x, y };
  };

  /** 머리글 경계(크기 바꾸기) 근처면 그 열 · 행 */
  const edgeAt = (h: ReturnType<typeof hit>): { col: boolean; index: number } | null => {
    if (h.gy < 0 && h.gx >= 0) {
      const c = indexAt(cols, h.gx);
      if (Math.abs(cols[c + 1] - h.gx) <= 4) return { col: true, index: c };
      if (c > 0 && Math.abs(cols[c] - h.gx) <= 3) return { col: true, index: c - 1 };
    }
    if (h.gx < 0 && h.gy >= 0) {
      const r = indexAt(rows, h.gy);
      if (Math.abs(rows[r + 1] - h.gy) <= 3) return { col: false, index: r };
      if (r > 0 && Math.abs(rows[r] - h.gy) <= 2) return { col: false, index: r - 1 };
    }
    return null;
  };

  const onMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    const el = scrollRef.current;
    if (!el) return;
    // 스크롤 막대 위는 그대로
    const box = el.getBoundingClientRect();
    if (e.clientX - box.left > el.clientWidth || e.clientY - box.top > el.clientHeight) return;
    const h = hit(e.clientX, e.clientY);
    // Ctrl+클릭: 하이퍼링크 열기
    if ((e.ctrlKey || e.metaKey) && h.r >= 0 && h.c >= 0) {
      const link = linkAt(sheet, h.r, h.c);
      if (link?.url && /^(https?:|mailto:)/i.test(link.url)) {
        e.preventDefault();
        openUrl(link.url);
        return;
      }
    }
    // 채우기 핸들 (고른 범위 오른쪽 아래 작은 네모)
    if (onFill && h.r >= 0 && h.c >= 0) {
      const rg = selRange(sel);
      const full = rg.r2 >= MAX_ROWS - 1 || rg.c2 >= MAX_COLS - 1;
      const hx = cols[Math.min(rg.c2 + 1, cols.length - 1)];
      const hy = rows[Math.min(rg.r2 + 1, rows.length - 1)];
      if (!full && Math.abs(h.gx - hx) <= 5 && Math.abs(h.gy - hy) <= 5) {
        e.preventDefault();
        filling.current = { src: rg, target: rg };
        setFillTarget(rg);
        return;
      }
    }
    if (onBorder(h)) {
      e.preventDefault();
      const rg = selRange(sel);
      moving.current = { src: rg, start: { r: h.r, c: h.c }, target: rg };
      setMoveTarget(rg);
      return;
    }
    const edge = edgeAt(h);
    if (edge) {
      e.preventDefault();
      const size = edge.col ? cols[edge.index + 1] - cols[edge.index] : rows[edge.index + 1] - rows[edge.index];
      resize.current = { col: edge.col, index: edge.index, start: edge.col ? e.clientX : e.clientY, size };
      setGuide({ col: edge.col, at: edge.col ? h.x : h.y });
      return;
    }
    e.preventDefault();
    let kind: "cell" | "row" | "col" | "all";
    let p: Pos;
    if (h.r < 0 && h.c < 0) {
      kind = "all";
      p = { r: 0, c: 0 };
    } else if (h.r < 0) {
      kind = "col";
      p = { r: 0, c: h.c };
    } else if (h.c < 0) {
      kind = "row";
      p = { r: h.r, c: 0 };
    } else {
      kind = "cell";
      p = { r: h.r, c: h.c };
    }
    const anchor = e.shiftKey ? sel.anchor : p;
    drag.current = { kind, anchor };
    onSelect(expand({ anchor, focus: p }, kind), e.shiftKey, kind, true);
  };

  const expand = (s: SheetSel, kind: "cell" | "row" | "col" | "all"): SheetSel => {
    if (kind === "row") return { anchor: { r: s.anchor.r, c: 0 }, focus: { r: s.focus.r, c: MAX_COLS - 1 } };
    if (kind === "col") return { anchor: { r: 0, c: s.anchor.c }, focus: { r: MAX_ROWS - 1, c: s.focus.c } };
    if (kind === "all") return { anchor: { r: 0, c: 0 }, focus: { r: MAX_ROWS - 1, c: MAX_COLS - 1 } };
    return s;
  };

  useEffect(() => {
    const move = (e: MouseEvent) => {
      if (resize.current) {
        const d = ((resize.current.col ? e.clientX : e.clientY) - resize.current.start) / zoom;
        const el = scrollRef.current!;
        const box = el.getBoundingClientRect();
        setGuide({ col: resize.current.col, at: resize.current.col ? (e.clientX - box.left) / zoom : (e.clientY - box.top) / zoom });
        void d;
        return;
      }
      if (filling.current) {
        const h = hit(e.clientX, e.clientY);
        const src = filling.current.src;
        const r = Math.max(0, h.r);
        const c = Math.max(0, h.c);
        // 더 멀리 끈 쪽으로만 늘린다 (Excel처럼 한 방향)
        const dr = r > src.r2 ? r - src.r2 : r < src.r1 ? r - src.r1 : 0;
        const dc = c > src.c2 ? c - src.c2 : c < src.c1 ? c - src.c1 : 0;
        let t = src;
        if (Math.abs(dr) >= Math.abs(dc) && dr !== 0) t = dr > 0 ? { ...src, r2: r } : { ...src, r1: r };
        else if (dc !== 0) t = dc > 0 ? { ...src, c2: c } : { ...src, c1: c };
        filling.current.target = t;
        setFillTarget(t);
        return;
      }
      if (picDrag.current) {
        const d = picDrag.current;
        const dx = (e.clientX - d.sx) / zoom;
        const dy = (e.clientY - d.sy) / zoom;
        let now: PicRect;
        if (d.mode === "move") now = { ...d.rect, l: Math.max(0, d.rect.l + dx), t: Math.max(0, d.rect.t + dy) };
        else {
          const w = Math.max(8, d.rect.w + dx);
          // Shift를 누르면 가로세로 비율 유지
          const h = e.shiftKey ? (w * d.rect.h) / d.rect.w : Math.max(8, d.rect.h + dy);
          now = { ...d.rect, w, h };
        }
        d.now = now;
        setPicRect({ i: d.i, ...now });
        return;
      }
      if (moving.current) {
        const h = hit(e.clientX, e.clientY);
        const { src, start } = moving.current;
        const dr = Math.max(-src.r1, Math.max(0, h.r) - start.r);
        const dc = Math.max(-src.c1, Math.max(0, h.c) - start.c);
        const t = { r1: src.r1 + dr, r2: src.r2 + dr, c1: src.c1 + dc, c2: src.c2 + dc };
        moving.current.target = t;
        setMoveTarget(t);
        return;
      }
      if (!drag.current) return;
      const h = hit(e.clientX, e.clientY);
      const { kind, anchor } = drag.current;
      const focus = { r: Math.max(0, h.r < 0 ? (kind === "row" ? 0 : anchor.r) : h.r), c: Math.max(0, h.c < 0 ? (kind === "col" ? 0 : anchor.c) : h.c) };
      onSelect(expand({ anchor, focus: kind === "row" ? { r: focus.r, c: 0 } : kind === "col" ? { r: 0, c: focus.c } : focus }, kind), true, kind, true);
    };
    const up = (e: MouseEvent) => {
      if (resize.current) {
        const { col, index, start, size } = resize.current;
        const d = ((col ? e.clientX : e.clientY) - start) / zoom;
        const px = Math.max(0, size + d);
        if (col) onResizeCol(index, px);
        else onResizeRow(index, px);
        resize.current = null;
        setGuide(null);
      }
      if (filling.current) {
        const { src, target: t } = filling.current;
        filling.current = null;
        setFillTarget(null);
        if (t.r1 !== src.r1 || t.r2 !== src.r2 || t.c1 !== src.c1 || t.c2 !== src.c2) onFill?.(src, t);
      }
      if (picDrag.current) {
        const { i, rect, now } = picDrag.current;
        picDrag.current = null;
        setPicRect(null);
        const p = sheet.pictures?.[i];
        if (p && (now.l !== rect.l || now.t !== rect.t || now.w !== rect.w || now.h !== rect.h)) {
          const marker = (x: number, y: number): [number, number, number, number] => {
            const c = indexAt(cols, x);
            const r = indexAt(rows, y);
            return [c, x - cols[c], r, y - rows[r]];
          };
          const from = marker(now.l, now.t);
          onPicChange?.(i, p.to ? { ...p, from, to: marker(now.l + now.w, now.t + now.h), moved: true } : { ...p, from, size: [now.w, now.h], moved: true });
        }
      }
      if (moving.current) {
        const { src, target: t } = moving.current;
        moving.current = null;
        setMoveTarget(null);
        if (t.r1 !== src.r1 || t.c1 !== src.c1) onMoveCells?.(src, { r: t.r1, c: t.c1 }, e.ctrlKey || e.metaKey);
      }
      if (drag.current) {
        drag.current = null;
        onSelect(sel, true, "cell", false);
      }
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
    return () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
  });

  const [cursor, setCursor] = useState<string | undefined>();
  const [hoverNote, setHoverNote] = useState<{ r: number; c: number } | null>(null);
  const onHover = (e: React.MouseEvent) => {
    if (drag.current || resize.current) return;
    const h = hit(e.clientX, e.clientY);
    const edge = edgeAt(h);
    const link = h.r >= 0 && h.c >= 0 ? linkAt(sheet, h.r, h.c) : undefined;
    const rg = selRange(sel);
    const onHandle = !!onFill && h.r >= 0 && Math.abs(h.gx - cols[Math.min(rg.c2 + 1, cols.length - 1)]) <= 5 && Math.abs(h.gy - rows[Math.min(rg.r2 + 1, rows.length - 1)]) <= 5;
    setCursor(edge ? (edge.col ? "col-resize" : "row-resize") : onHandle ? "crosshair" : onBorder(h) ? "move" : link && (e.ctrlKey || e.metaKey) ? "pointer" : undefined);
    const note = h.r >= 0 && h.c >= 0 ? noteAt(sheet, h.r, h.c) : undefined;
    setHoverNote((cur) => (note ? (cur?.r === h.r && cur?.c === h.c ? cur : { r: h.r, c: h.c }) : null));
  };
  const onDouble = (e: React.MouseEvent) => {
    const h = hit(e.clientX, e.clientY);
    const edge = edgeAt(h);
    if (edge?.col) return onAutoFitCol(edge.index);
    const rg = selRange(sel);
    if (onFillAuto && h.r >= 0 && Math.abs(h.gx - cols[Math.min(rg.c2 + 1, cols.length - 1)]) <= 5 && Math.abs(h.gy - rows[Math.min(rg.r2 + 1, rows.length - 1)]) <= 5) return onFillAuto();
    if (h.r >= 0 && h.c >= 0) onDoubleClick({ r: h.r, c: h.c });
  };

  // ───── 그리기 ─────
  const range = selRange(sel);
  const selectedCols = (c: number) => c >= range.c1 && c <= range.c2;
  const selectedRows = (r: number) => r >= range.r1 && r <= range.r2;

  const region = (r1: number, r2: number, c1: number, c2: number) => (
    <CellsLayer wb={wb} sheet={sheet} geo={geo} r1={r1} r2={r2} c1={c1} c2={c2} fontName={fontName} cond={cond ?? null} showFormulas={!!showFormulas} />
  );
  const selection = (r1: number, r2: number, c1: number, c2: number) => (
    <SelectionLayer geo={geo} sel={sel} pick={pickRange ?? null} sheet={sheet} r1={r1} r2={r2} c1={c1} c2={c2} fill={fillTarget ?? moveTarget} handle={!!onFill} />
  );
  // 차트는 지금 칸 값으로 그린다
  const chartCalc = useMemo(() => (sheet.pictures?.some((p) => p.chart) ? new Calc(wb) : null), [wb, sheet]);
  const pictures = (sheet.pictures ?? []).map((p, i) => {
    const left = cols[Math.min(p.from[0], cols.length - 1)] + p.from[1];
    const top = rows[Math.min(p.from[2], rows.length - 1)] + p.from[3];
    let w = p.size?.[0] ?? 100;
    let h = p.size?.[1] ?? 100;
    if (p.to) {
      w = cols[Math.min(p.to[0], cols.length - 1)] + p.to[1] - left;
      h = rows[Math.min(p.to[2], rows.length - 1)] + p.to[3] - top;
    }
    const rect = picRect?.i === i ? picRect : { l: left, t: top, w, h };
    const src = p.chart ? chartUrl(wb, p.chart, rect.w, rect.h, chartCalc ?? undefined) : wb.images[p.image];
    if (!src || w <= 0 || h <= 0) return null;
    const start = (e: React.MouseEvent, mode: "move" | "resize") => {
      if (!onPicChange || e.button !== 0) return;
      e.stopPropagation();
      e.preventDefault();
      onPicSelect?.(i);
      const r0 = { l: left, t: top, w, h };
      picDrag.current = { i, mode, sx: e.clientX, sy: e.clientY, rect: r0, now: r0 };
    };
    return (
      <div key={i}>
        <img
          className={`sg-picture${onPicChange ? " is-editable" : ""}`}
          src={imageUrl(src)}
          alt=""
          draggable={false}
          style={{ left: HW + rect.l, top: HEADER_H + rect.t, width: rect.w, height: rect.h }}
          onMouseDown={(e) => start(e, "move")}
        />
        {selectedPic === i && (
          <div className="sg-picsel" style={{ left: HW + rect.l, top: HEADER_H + rect.t, width: rect.w, height: rect.h }}>
            <span className="sg-pichandle" title="크기 (Shift: 비율 유지)" onMouseDown={(e) => start(e, "resize")} />
          </div>
        )}
      </div>
    );
  });

  const colHeaders = (c1: number, c2: number) => {
    const out: ReactNode[] = [];
    for (let c = c1; c <= c2; c++) {
      const w = cols[c + 1] - cols[c];
      if (w <= 0) continue;
      out.push(
        <div key={c} className={`sg-colhead${selectedCols(c) ? " is-sel" : ""}`} style={{ left: HW + cols[c], width: w }}>
          {colLetters(c)}
        </div>,
      );
    }
    return out;
  };
  // 필터로 거른 범위의 행 번호는 파랗게 (Excel처럼)
  const af = sheet.autoFilter;
  const filtered = (r: number) => !!af?.columns?.length && r > af.range.r1 && r <= af.range.r2;
  const G = geo.gutter;
  const levelOf = (r: number) => {
    const row = getRow(sheet, r);
    return row?.outline ?? 0;
  };
  const rowHeaders = (r1: number, r2: number) => {
    const out: ReactNode[] = [];
    for (let r = r1; r <= r2; r++) {
      const h = rows[r + 1] - rows[r];
      if (G) {
        // 윤곽 띠: 수준마다 세로 선, 그룹이 끝난 다음(요약) 행에 접기/펴기 단추
        const l = levelOf(r);
        const above = r > 0 ? levelOf(r - 1) : 0;
        for (let k = 1; k <= Math.max(l, above); k++) {
          const x = (k - 1) * 12 + 4;
          if (l >= k && h > 0) out.push(<div key={`ol${r}:${k}`} className="sg-outline-bar" style={{ left: x + 5, top: HEADER_H + rows[r], height: h }} />);
          if (above >= k && l < k) {
            const collapsed = !!getRow(sheet, r)?.collapsed || (rows[r] - rows[r - 1] <= 0);
            out.push(
              <button
                key={`ob${r}:${k}`}
                className="sg-outline-btn"
                style={{ left: x, top: HEADER_H + rows[r] + Math.max(0, (Math.max(h, 12) - 12) / 2) }}
                title={collapsed ? "펼치기" : "접기"}
                onMouseDown={(e) => {
                  e.stopPropagation();
                  e.preventDefault();
                  onOutline?.(r, k);
                }}
              >
                {collapsed ? "+" : "−"}
              </button>,
            );
          }
        }
      }
      if (h <= 0) continue;
      out.push(
        <div key={r} className={`sg-rowhead${selectedRows(r) ? " is-sel" : ""}${filtered(r) ? " is-filtered" : ""}`} style={{ top: HEADER_H + rows[r], height: h, width: HW - G, left: G }}>
          {r + 1}
        </div>,
      );
    }
    return out;
  };
  const levelButtons = G
    ? Array.from({ length: Math.round((G - 4) / 12) }, (_, i) => (
        <button
          key={`lv${i}`}
          className="sg-outline-level"
          style={{ left: i * 12 + 4, top: 4 }}
          title={`수준 ${i + 1}까지 보기`}
          onMouseDown={(e) => {
            e.stopPropagation();
            e.preventDefault();
            onOutlineLevel?.(i + 1);
          }}
        >
          {i + 1}
        </button>
      ))
    : null;

  return (
    <div
      ref={scrollRef}
      className="sg-scroll"
      onScroll={onScrollEvent}
      onMouseDown={onMouseDown}
      onMouseMove={onHover}
      onDoubleClick={onDouble}
      onContextMenu={(e) => {
        if (!onContextMenu) return;
        e.preventDefault();
        const h = hit(e.clientX, e.clientY);
        const kind = h.r < 0 && h.c < 0 ? "all" : h.r < 0 ? "col" : h.c < 0 ? "row" : "cell";
        onContextMenu(e, { r: Math.max(0, h.r), c: Math.max(0, h.c), kind });
      }}
      style={{ cursor }}
    >
      <div className="sg-zoom" style={{ zoom }}>
        {/* 위: 열 머리글 + 고정 행 (가로로만 움직인다) */}
        <div className="sg-sticky sg-sticky--top">
          <div className="sg-clip" style={{ width: HW + totalW, height: HEADER_H + frozenH }}>
            <div className="sg-band" style={{ left: 0, top: 0, width: HW + totalW, height: HEADER_H + frozenH }} />
            {fr > 0 && region(0, fr - 1, vis.c1, vis.c2)}
            {fr > 0 && selection(0, fr - 1, vis.c1, vis.c2)}
            {colHeaders(vis.c1, vis.c2)}
            {fr > 0 && <div className="sg-freeze-line sg-freeze-line--h" style={{ left: 0, top: HEADER_H + frozenH - 1, width: HW + totalW }} />}
          </div>
        </div>
        {/* 왼쪽: 행 머리글 + 고정 열 (세로로만 움직인다) */}
        <div className="sg-sticky sg-sticky--left">
          <div className="sg-clip" style={{ width: HW + frozenW, height: HEADER_H + totalH }}>
            <div className="sg-band" style={{ left: 0, top: 0, width: HW + frozenW, height: HEADER_H + totalH }} />
            {fc > 0 && region(vis.r1, vis.r2, 0, fc - 1)}
            {fc > 0 && selection(vis.r1, vis.r2, 0, fc - 1)}
            {rowHeaders(vis.r1, vis.r2)}
            {fc > 0 && <div className="sg-freeze-line" style={{ left: HW + frozenW - 1, top: 0, height: HEADER_H + totalH }} />}
          </div>
        </div>
        {/* 모서리: 고정 행 × 고정 열 */}
        <div className="sg-sticky sg-sticky--corner">
          <div className="sg-clip" style={{ width: HW + frozenW, height: HEADER_H + frozenH }}>
            <div className="sg-band" style={{ left: 0, top: 0, width: HW + frozenW, height: HEADER_H + frozenH }} />
            {fr > 0 && fc > 0 && region(0, fr - 1, 0, fc - 1)}
            {fr > 0 && fc > 0 && selection(0, fr - 1, 0, fc - 1)}
            {fc > 0 && colHeaders(0, fc - 1)}
            {fr > 0 && rowHeaders(0, fr - 1)}
            <div className="sg-corner" style={{ width: HW, height: HEADER_H }} />
            {levelButtons}
          </div>
        </div>
        {/* 본문 */}
        <div className="sg-canvas" style={{ width: HW + totalW, height: HEADER_H + totalH }}>
          {region(vis.r1, vis.r2, vis.c1, vis.c2)}
          {pictures}
          {selection(vis.r1, vis.r2, vis.c1, vis.c2)}
          {children}
        </div>
      </div>
      {showNotes
        ? sheet.notes?.map((n) => <NoteBubble key={`${n.row}:${n.col}`} sheet={sheet} geo={geo} at={{ r: n.row, c: n.col }} scroll={scroll} zoom={zoom} />)
        : hoverNote && <NoteBubble sheet={sheet} geo={geo} at={hoverNote} scroll={scroll} zoom={zoom} />}
      {guide && <div className={`sg-guide sg-guide--${guide.col ? "col" : "row"}`} style={guide.col ? { left: guide.at * zoom } : { top: guide.at * zoom }} />}
    </div>
  );
}

// ───────── 칸 그리기 ─────────

function CellsLayer({ wb, sheet, geo, r1, r2, c1, c2, fontName, cond, showFormulas }: { wb: Workbook; sheet: Sheet; geo: Geometry; r1: number; r2: number; c1: number; c2: number; fontName: string; cond: CondEval | null; showFormulas: boolean }) {
  const { rows, cols, headerW: HW } = geo;
  const back: ReactNode[] = [];
  const borderLayer: ReactNode[] = [];
  const text: ReactNode[] = [];
  const grid = sheet.showGrid;
  const covered = new Set<string>();
  // 보이는 범위에 걸친 병합 칸은 왼쪽 위 칸에서 한 번 그린다
  const merges = sheet.merges.filter((m) => m.r2 >= r1 && m.r1 <= r2 && m.c2 >= c1 && m.c1 <= c2);
  for (const m of merges) for (let r = Math.max(m.r1, r1); r <= Math.min(m.r2, r2); r++) for (let c = Math.max(m.c1, c1); c <= Math.min(m.c2, c2); c++) covered.add(`${r}:${c}`);

  const drawCell = (r: number, c: number, span?: Range) => {
    const x = cols[c];
    const y = rows[r];
    const w = (span ? cols[Math.min(span.c2 + 1, cols.length - 1)] : cols[c + 1]) - x;
    const h = (span ? rows[Math.min(span.r2 + 1, rows.length - 1)] : rows[r + 1]) - y;
    if (w <= 0 || h <= 0) return;
    const cell = getCell(sheet, r, c);
    // 표 스타일은 셀 모양 아래에 깐다
    const table = sheet.tables?.length ? sheet.tables.find((t) => r >= t.range.r1 && r <= t.range.r2 && c >= t.range.c1 && c <= t.range.c2) : undefined;
    const base = table ? withTableLook(wb.styles[cell?.style ?? 0], tableLook(table, wb.theme, r, c)) : wb.styles[cell?.style ?? 0];
    // 조건부 서식이 맞으면 글자 색 · 채우기 · 진하게 등을 덧씌운다
    const cf = cond?.at(r, c) ?? null;
    const st: CellStyle | undefined =
      cf && base
        ? {
            ...base,
            fill: cf.fill ?? base.fill,
            numFmt: cf.numFmt ?? base.numFmt,
            font: {
              ...base.font,
              color: cf.color ?? base.font.color,
              bold: cf.bold ?? base.font.bold,
              italic: cf.italic ?? base.font.italic,
              underline: cf.underline === undefined ? base.font.underline : cf.underline ? "single" : undefined,
              strike: cf.strike ?? base.font.strike,
            },
          }
        : base;
    const fill = st?.fill;
    const borders: CSSProperties = {
      borderTop: edgeCss(st?.top),
      borderLeft: edgeCss(st?.left),
      borderBottom: edgeCss(st?.bottom),
      borderRight: edgeCss(st?.right),
    };
    const hasBorder = st?.top || st?.left || st?.bottom || st?.right;
    if (fill || span) {
      // 채우기는 눈금선까지 덮는다 (Excel처럼)
      back.push(<div key={`f${r}:${c}`} className="sg-cell" style={{ left: HW + x, top: HEADER_H + y, width: w - (span || fill ? 0 : 1), height: h, background: fill ?? "#FFFFFF" }} />);
    }
    if (cf?.bar) {
      // 데이터 막대
      back.push(<div key={`d${r}:${c}`} className="sg-bar" style={{ left: HW + x + 1, top: HEADER_H + y + 2, width: Math.max(0, (w - 3) * cf.bar.width), height: h - 5, background: `linear-gradient(90deg, ${cf.bar.color}, ${cf.bar.color}55)` }} />);
    }
    if (hasBorder) {
      // 테두리는 왼쪽 · 위로 1px 넓혀 그려 이웃 칸 테두리와 같은 줄에 겹치게 (두 줄로 두꺼워지지 않게)
      borderLayer.push(<div key={`b${r}:${c}`} className="sg-cell" style={{ left: HW + x - 1, top: HEADER_H + y - 1, width: w + 1, height: h + 1, ...borders }} />);
    }
    if (!cell || (cell.value.t === "empty" && !cell.formula)) return;
    if (cf?.icon) {
      // 아이콘 집합: 칸 왼쪽에 아이콘
      const g = iconGlyph(cf.icon.set, cf.icon.index);
      text.push(
        <div key={`i${r}:${c}`} className="sg-icon" style={{ left: HW + x + 2, top: HEADER_H + y, height: h, color: g.color }}>
          {g.ch}
        </div>,
      );
      if (cf.hideValue) return;
    }
    const asFormula = showFormulas && !!cell.formula;
    const f = asFormula ? { text: `=${cell.formula}`, color: undefined } : formatValue(cell.value, st?.numFmt ?? "General", wb.date1904);
    if (!f.text) return;
    const isNum = cell.value.t === "number" && !asFormula;
    let align = asFormula ? "left" : st?.hAlign ?? (isNum ? "right" : cell.value.t === "bool" || cell.value.t === "error" ? "center" : "left");
    if (align === "fill" || align === "justify" || align === "distributed") align = "left";
    if (align === "centerContinuous") align = "center";
    const wrap = !!st?.wrap;
    // 넘침: 왼쪽 맞춤 글은 오른쪽 빈 칸으로, 오른쪽 맞춤은 왼쪽 빈 칸으로 이어 쓴다
    let left = x;
    let width = w;
    if (!wrap && !span && !isNum) {
      if (align === "left") {
        let k = c + 1;
        while (k < cols.length - 1 && k <= c2 + 20 && isEmpty(sheet, r, k) && !mergeAt(sheet, r, k)) k++;
        width = cols[k] - x;
      } else if (align === "right") {
        let k = c - 1;
        while (k >= 0 && k >= c1 - 20 && isEmpty(sheet, r, k) && !mergeAt(sheet, r, k)) k--;
        left = cols[k + 1];
        width = x + w - left;
      } else if (align === "center") {
        let a = c - 1;
        let b = c + 1;
        while (a >= 0 && c - a < 10 && isEmpty(sheet, r, a)) a--;
        while (b < cols.length - 1 && b - c < 10 && isEmpty(sheet, r, b)) b++;
        const spread = Math.min(x - cols[a + 1], cols[b] - (x + w));
        left = x - spread;
        width = w + spread * 2;
      }
    }
    const vAlign = st?.vAlign ?? "bottom";
    const runs = cell.rich && !cell.formula ? cell.rich : null;
    text.push(
      <div
        key={`t${r}:${c}`}
        className={`sg-text${wrap ? " sg-text--wrap" : ""}`}
        style={{
          left: HW + left,
          top: HEADER_H + y,
          width,
          height: h,
          justifyContent: align === "center" ? "center" : align === "right" ? "flex-end" : "flex-start",
          alignItems: vAlign === "top" ? "flex-start" : vAlign === "center" ? "center" : "flex-end",
          textAlign: align as CSSProperties["textAlign"],
          paddingLeft: align === "left" ? 2 + (st?.indent ?? 0) * 9 : 2,
          paddingRight: align === "right" ? 2 + (st?.indent ?? 0) * 9 : 2,
          ...fontCss(st, fontName),
          ...(f.color ? { color: f.color } : {}),
        }}
      >
        {st?.rotation ? (
          <span className="sg-rot" style={rotationCss(st.rotation)}>
            {f.text}
          </span>
        ) : runs ? (
          <span>
            {runs.map((run, i) => (
              <span key={i} style={run.font ? fontCss({ ...st!, font: { ...st!.font, ...run.font, name: run.font.name || st!.font.name } }, fontName) : undefined}>
                {run.text}
              </span>
            ))}
          </span>
        ) : (
          <span>{f.text}</span>
        )}
      </div>,
    );
  };

  for (let r = r1; r <= r2; r++) {
    if (rows[r + 1] - rows[r] <= 0) continue;
    // 행에서 값이 있는 칸 (보이는 열 밖에서 넘쳐 들어오는 글도 그린다)
    const row = getRow(sheet, r);
    const drawn = new Set<number>();
    for (let c = c1; c <= c2; c++) {
      if (covered.has(`${r}:${c}`)) continue;
      drawCell(r, c);
      drawn.add(c);
    }
    if (row) {
      for (const cell of row.cells) {
        if (drawn.has(cell.col) || covered.has(`${r}:${cell.col}`)) continue;
        if (cell.col < c1 - 20 || cell.col > c2 + 20) continue;
        if (cell.value.t !== "text") continue;
        drawCell(r, cell.col);
      }
    }
  }
  for (const m of merges) drawCell(m.r1, m.c1, m);
  // 메모가 있는 칸: 오른쪽 위 빨간 삼각형
  for (const n of sheet.notes ?? []) {
    if (n.row < r1 || n.row > r2 || n.col < c1 || n.col > c2) continue;
    const m = mergeAt(sheet, n.row, n.col);
    const right = cols[Math.min((m ? m.c2 : n.col) + 1, cols.length - 1)];
    borderLayer.push(<div key={`n${n.row}:${n.col}`} className="sg-note-mark" style={{ left: HW + right - 7, top: HEADER_H + rows[n.row] }} />);
  }
  // 눈금선: 보이는 열 · 행 경계마다 선 하나 (채운 칸 · 병합 칸이 덮는다)
  const lines: ReactNode[] = [];
  if (grid) {
    const top = rows[r1];
    const bottom = rows[Math.min(r2 + 1, rows.length - 1)];
    const left = cols[c1];
    const right = cols[Math.min(c2 + 1, cols.length - 1)];
    for (let c = c1; c <= c2; c++) if (cols[c + 1] > cols[c]) lines.push(<div key={`v${c}`} className="sg-line sg-line--v" style={{ left: HW + cols[c + 1] - 1, top: HEADER_H + top, height: bottom - top }} />);
    for (let r = r1; r <= r2; r++) if (rows[r + 1] > rows[r]) lines.push(<div key={`h${r}`} className="sg-line sg-line--h" style={{ top: HEADER_H + rows[r + 1] - 1, left: HW + left, width: right - left }} />);
  }
  return (
    <>
      {lines}
      {back}
      {borderLayer}
      {text}
    </>
  );
}

function isEmpty(sheet: Sheet, r: number, c: number): boolean {
  const cell: Cell | undefined = getCell(sheet, r, c);
  return !cell || (cell.value.t === "empty" && !cell.formula) || (cell.value.t === "text" && cell.value.v === "" && !cell.formula);
}

export function linkAt(sheet: Sheet, r: number, c: number) {
  return sheet.links?.find((l) => r >= l.range.r1 && r <= l.range.r2 && c >= l.range.c1 && c <= l.range.c2);
}

export function noteAt(sheet: Sheet, r: number, c: number) {
  return sheet.notes?.find((n) => n.row === r && n.col === c);
}

/** 메모 풍선: 마우스를 올린 칸 오른쪽에 */
function NoteBubble({ sheet, geo, at, scroll, zoom }: { sheet: Sheet; geo: Geometry; at: { r: number; c: number }; scroll: { left: number; top: number }; zoom: number }) {
  const note = noteAt(sheet, at.r, at.c);
  if (!note) return null;
  const { rows, cols, headerW, fr, fc } = geo;
  const left = (headerW + cols[Math.min(at.c + 1, cols.length - 1)] - (at.c >= fc ? scroll.left : 0) + 6) * zoom;
  const top = (HEADER_H + rows[Math.min(at.r, rows.length - 1)] - (at.r >= fr ? scroll.top : 0)) * zoom;
  return (
    <div className="sg-note" style={{ left, top }}>
      {note.author && <b>{note.author}:</b>}
      <span>{note.text}</span>
    </div>
  );
}

// ───────── 선택 표시 ─────────

function SelectionLayer({ geo, sel, pick, sheet, r1, r2, c1, c2, fill, handle }: { geo: Geometry; sel: SheetSel; pick: Range | null; sheet: Sheet; r1: number; r2: number; c1: number; c2: number; fill: Range | null; handle: boolean }) {
  const { rows, cols, headerW: HW } = geo;
  const box = (rg: Range) => {
    const a = { r: Math.max(rg.r1, 0), c: Math.max(rg.c1, 0) };
    const b = { r: Math.min(rg.r2, rows.length - 2), c: Math.min(rg.c2, cols.length - 2) };
    if (b.r < r1 || a.r > r2 || b.c < c1 || a.c > c2) return null;
    return { left: HW + cols[a.c], top: HEADER_H + rows[a.r], width: cols[b.c + 1] - cols[a.c], height: rows[b.r + 1] - rows[a.r] };
  };
  const rg = selRange(sel);
  // 병합 칸을 고르면 병합 범위까지
  const m = mergeAt(sheet, sel.focus.r, sel.focus.c);
  const active = m ?? { r1: sel.focus.r, c1: sel.focus.c, r2: sel.focus.r, c2: sel.focus.c };
  const all = box(rg);
  const one = box(active);
  const pickBox = pick ? box(pick) : null;
  const multi = rg.r1 !== rg.r2 || rg.c1 !== rg.c2;
  const fillBox = fill ? box(fill) : null;
  // 채우기 핸들: 범위(병합 칸이면 병합 범위) 오른쪽 아래
  const outer = multi ? all : one;
  const full = rg.r2 >= MAX_ROWS - 1 || rg.c2 >= MAX_COLS - 1;
  const lastRow = multi ? rg.r2 : active.r2;
  const lastCol = multi ? rg.c2 : active.c2;
  const handleVisible = handle && outer && !full && lastRow >= r1 && lastRow <= r2 && lastCol >= c1 && lastCol <= c2;
  return (
    <>
      {all && multi && <div className="sg-sel" style={all} />}
      {one && <div className="sg-active" style={one} />}
      {pickBox && <div className="sg-pick" style={pickBox} />}
      {fillBox && <div className="sg-fill-target" style={fillBox} />}
      {handleVisible && outer && <div className="sg-handle" style={{ left: (outer.left as number) + (outer.width as number) - 4, top: (outer.top as number) + (outer.height as number) - 4 }} />}
    </>
  );
}

/** 글 회전: 1~90 시계 반대 방향, 91~180 시계 방향(90을 뺀 각도), 255 세로 쓰기 */
function rotationCss(rotation: number): CSSProperties {
  if (rotation === 255) return { writingMode: "vertical-rl", textOrientation: "upright", whiteSpace: "nowrap" };
  const deg = rotation <= 90 ? -rotation : rotation - 90;
  return { display: "inline-block", transform: `rotate(${deg}deg)`, whiteSpace: "nowrap" };
}
