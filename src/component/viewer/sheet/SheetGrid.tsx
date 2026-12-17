import { CSSProperties, ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Cell, CellStyle, Edge, Range, ShapeSpec, Sheet, SheetPicture, SheetSlicer, Workbook } from "../../../types/sheet";
import { imageUrl } from "../../../lib/imageUrl";
import { colLetters } from "./formula/parse";
import { cellIssue, ISSUE_LABEL, TraceArrow } from "./audit";
import { PageLayout } from "./pages";
import { DASH, END_PATHS, shapePath } from "./shapes";
import { slicerColors, slicerItems } from "./slicers";
import { TimelineView } from "./timelines";
import { SmartArtView } from "./smartart";
import { Model3dView } from "./model3d";
import { FormControlsLayer } from "./formControls";
import { Calc, colPx, digitWidth, extent, getCell, getRow, MAX_COLS, MAX_ROWS, mergeAt, rowPx } from "./model";
import { chartUrl } from "./chart";
import { sparklineMap, sparkSvg, sparkValues } from "./sparkline";

type Sparks = { map: ReturnType<typeof sparklineMap>; calc: Calc } | null;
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
  /** 열 머리글 높이 (보기 › 머리글을 끄면 0) */
  headerH: number;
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
    const headerW = (sheet.hideHeaders ? 0 : Math.max(40, digits * 8 + 16)) + gutter;
    const headerH = sheet.hideHeaders ? 0 : HEADER_H;
    const [fr, fc] = sheet.freeze ?? [0, 0];
    return { rows, cols, headerW, headerH, gutter, frozenW: cols[Math.min(fc, nCols)], frozenH: rows[Math.min(fr, nRows)], fr, fc };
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
  /** 오류 검사 표시 (녹색 삼각형) */
  errorCheck?: boolean;
  /** 참조되는 · 참조하는 셀 추적 화살표 (이 시트 것) */
  arrows?: TraceArrow[];
  /** 잘못된 데이터 표시 (빨간 동그라미) */
  circles?: { r: number; c: number }[];
  /** 페이지 나누기 미리 보기 (쪽 경계 · 쪽 번호) */
  pages?: PageLayout | null;
  /** 슬라이서 항목 누르기 (value null = 필터 지우기) */
  onSlicerPick?: (name: string, value: string | null, multi: boolean) => void;
  onTimelinePick?: (name: string, range: { start: number; end: number } | null) => void;
  /** 양식 컨트롤 (디자인 모드 · 고른 것 · 동작) */
  controls?: { design: boolean; selected: number | null; onAct: (k: number, input: { checked?: boolean; sel?: number; val?: number }) => void; onMacro: (k: number) => void; onSelect: (k: number) => void; onMove: (k: number, dx: number, dy: number) => void };
  /** SmartArt · 수식 두 번 누름 (텍스트 창 · 수식 편집기) */
  onObjectEdit?: (index: number) => void;
  /** 3D 모델 돌리기 (done: 놓았을 때) */
  onModelRotate?: (index: number, rot: [number, number, number], done: boolean) => void;
  onTimelineLevel?: (name: string, level: number) => void;
  /** 여러 범위 선택: 더 고른 범위들 · Ctrl+누르기로 지금 범위를 더하기 */
  extraSel?: Range[];
  onSelectAdd?: () => void;
  /** 글을 고치고 있는 도형 (번호) · 두 번 눌러 고치기 시작 · 고친 글 */
  shapeEdit?: number | null;
  onShapeEdit?: (i: number) => void;
  onShapeText?: (i: number, text: string | null) => void;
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
export default function SheetGrid({ wb, sheet, sheetIndex, sel, geo, zoom, pickRange, cond, showFormulas, showNotes, errorCheck, arrows, circles, pages, shapeEdit, onShapeEdit, onShapeText, extraSel, onSelectAdd, onSlicerPick, onTimelinePick, onTimelineLevel, onObjectEdit, onModelRotate, controls, onFillAuto, onMoveCells, onOutline, onOutlineLevel, selectedPic, onPicSelect, onPicChange, onSelect, onDoubleClick, onFill, onContextMenu, onResizeCol, onResizeRow, onAutoFitCol, onScroll, scrollRef, children }: Props) {
  const [scroll, setScroll] = useState({ left: 0, top: 0, w: 800, h: 600 });
  const frame = useRef(0);
  // 부르는 쪽이 매번 새 함수를 넘겨도 다시 재지 않게
  const onScrollRef = useRef(onScroll);
  onScrollRef.current = onScroll;
  const report = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const next = { left: el.scrollLeft / zoom, top: el.scrollTop / zoom, w: el.clientWidth / zoom, h: el.clientHeight / zoom };
    setScroll(next);
    onScrollRef.current(next);
  }, [scrollRef, zoom]);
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
    const viewH = scroll.h - geo.headerH;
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
    const gy = y < geo.headerH ? -1 : y - geo.headerH < frozenH ? y - geo.headerH : y - geo.headerH + scroll.top;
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
    // Ctrl+누르기: 지금 범위를 남겨 두고 새 범위 (여러 범위 선택)
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && kind !== "all") onSelectAdd?.();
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
    const note = h.r >= 0 && h.c >= 0 ? noteAt(sheet, h.r, h.c) ?? sheet.threads?.find((t) => t.row === h.r && t.col === h.c) : undefined;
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
    <CellsLayer wb={wb} sheet={sheet} geo={geo} r1={r1} r2={r2} c1={c1} c2={c2} fontName={fontName} cond={cond ?? null} showFormulas={!!showFormulas} sparks={sparks} errorCheck={errorCheck !== false} />
  );
  const selection = (r1: number, r2: number, c1: number, c2: number) => (
    <SelectionLayer geo={geo} sel={sel} pick={pickRange ?? null} sheet={sheet} r1={r1} r2={r2} c1={c1} c2={c2} fill={fillTarget ?? moveTarget} handle={!!onFill && !extraSel?.length} extra={extraSel} />
  );
  // 차트 · 스파크라인은 지금 칸 값으로 그린다
  const chartCalc = useMemo(() => (sheet.pictures?.some((p) => p.chart) ? new Calc(wb) : null), [wb, sheet]);
  const sparks: Sparks = useMemo(() => (sheet.sparklines?.length ? { map: sparklineMap(sheet.sparklines), calc: chartCalc ?? new Calc(wb) } : null), [wb, sheet, chartCalc]);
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
    if (p.opaque) return null;
    const src = p.slicer ? "slicer" : p.timeline ? "timeline" : p.smartart ? "smartart" : p.model3d ? "model3d" : p.svg ? wb.images[p.svg] : p.shape ? "shape" : p.chart ? chartUrl(wb, p.chart, rect.w, rect.h, chartCalc ?? undefined) : wb.images[p.image];
    if (!src || ((w <= 0 || h <= 0) && !p.shape?.connector)) return null;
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
        {p.timeline ? (
          <TimelineView
            wb={wb}
            timeline={sheet.timelines?.find((x) => x.name === p.timeline)}
            style={{ left: HW + rect.l, top: geo.headerH + rect.t, width: Math.max(120, rect.w), height: Math.max(80, rect.h) }}
            onMouseDown={(e) => start(e, "move")}
            onPick={(range) => onTimelinePick?.(p.timeline!, range)}
            onLevel={(level) => onTimelineLevel?.(p.timeline!, level)}
          />
        ) : p.smartart ? (
          <SmartArtView
            wb={wb}
            art={p.smartart}
            style={{ position: "absolute", left: HW + rect.l, top: geo.headerH + rect.t, width: Math.max(20, rect.w), height: Math.max(20, rect.h) }}
            onMouseDown={(e) => start(e, "move")}
            onDoubleClick={() => onObjectEdit?.(i)}
          />
        ) : p.model3d ? (
          <Model3dView
            url={wb.images[p.model3d.glb]}
            fallback={wb.images[p.image]}
            rot={p.model3d.rot}
            style={{ left: HW + rect.l, top: geo.headerH + rect.t, width: Math.max(10, rect.w), height: Math.max(10, rect.h) }}
            onMouseDown={(e) => start(e, "move")}
            onSelect={() => onPicSelect?.(i)}
            onRotate={(rot, done) => onModelRotate?.(i, rot, done)}
          />
        ) : p.slicer ? (
          <SlicerView
            wb={wb}
            sheetIndex={sheetIndex}
            slicer={sheet.slicers?.find((x) => x.name === p.slicer)}
            style={{ left: HW + rect.l, top: geo.headerH + rect.t, width: Math.max(40, rect.w), height: Math.max(40, rect.h) }}
            onMouseDown={(e) => start(e, "move")}
            onPick={(v, multi) => onSlicerPick?.(p.slicer!, v, multi)}
          />
        ) : p.shape ? (
          <ShapeView
            shape={p.shape}
            style={{ left: HW + rect.l, top: geo.headerH + rect.t, width: Math.max(1, rect.w), height: Math.max(1, rect.h) }}
            editing={shapeEdit === i}
            onMouseDown={(e) => start(e, "move")}
            onDoubleClick={() => (p.shape?.mathml ? onObjectEdit?.(i) : onShapeEdit?.(i))}
            onText={(text) => onShapeText?.(i, text)}
          />
        ) : (
          <img
            className={`sg-picture${onPicChange ? " is-editable" : ""}`}
            src={imageUrl(src)}
            alt={p.alt ?? ""}
            draggable={false}
            style={{ left: HW + rect.l, top: geo.headerH + rect.t, width: rect.w, height: rect.h }}
            onMouseDown={(e) => start(e, "move")}
          />
        )}
        {selectedPic === i && (
          <div className="sg-picsel" style={{ left: HW + rect.l, top: geo.headerH + rect.t, width: rect.w, height: rect.h }}>
            <span className="sg-pichandle" title="크기 (Shift: 비율 유지)" onMouseDown={(e) => start(e, "resize")} />
          </div>
        )}
      </div>
    );
  });

  const colHeaders = (c1: number, c2: number) => {
    const out: ReactNode[] = [];
    if (sheet.hideHeaders) return out;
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
        // 요약 행 이웃: 그룹 위쪽 행 (요약을 위에 두었으면 아래쪽 행)
        const above = sheet.summaryAbove ? levelOf(r + 1) : r > 0 ? levelOf(r - 1) : 0;
        for (let k = 1; k <= Math.max(l, above); k++) {
          const x = (k - 1) * 12 + 4;
          if (l >= k && h > 0) out.push(<div key={`ol${r}:${k}`} className="sg-outline-bar" style={{ left: x + 5, top: geo.headerH + rows[r], height: h }} />);
          if (above >= k && l < k) {
            const collapsed = !!getRow(sheet, r)?.collapsed || (sheet.summaryAbove ? rows[r + 2] - rows[r + 1] <= 0 : rows[r] - rows[r - 1] <= 0);
            out.push(
              <button
                key={`ob${r}:${k}`}
                className="sg-outline-btn"
                style={{ left: x, top: geo.headerH + rows[r] + Math.max(0, (Math.max(h, 12) - 12) / 2) }}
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
      if (h <= 0 || sheet.hideHeaders) continue;
      out.push(
        <div key={r} className={`sg-rowhead${selectedRows(r) ? " is-sel" : ""}${filtered(r) ? " is-filtered" : ""}`} style={{ top: geo.headerH + rows[r], height: h, width: HW - G, left: G }}>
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
          <div className="sg-clip" style={{ width: HW + totalW, height: geo.headerH + frozenH }}>
            <div className="sg-band" style={{ left: 0, top: 0, width: HW + totalW, height: geo.headerH + frozenH }} />
            {fr > 0 && region(0, fr - 1, vis.c1, vis.c2)}
            {fr > 0 && selection(0, fr - 1, vis.c1, vis.c2)}
            {colHeaders(vis.c1, vis.c2)}
            {fr > 0 && <div className="sg-freeze-line sg-freeze-line--h" style={{ left: 0, top: geo.headerH + frozenH - 1, width: HW + totalW }} />}
          </div>
        </div>
        {/* 왼쪽: 행 머리글 + 고정 열 (세로로만 움직인다) */}
        <div className="sg-sticky sg-sticky--left">
          <div className="sg-clip" style={{ width: HW + frozenW, height: geo.headerH + totalH }}>
            <div className="sg-band" style={{ left: 0, top: 0, width: HW + frozenW, height: geo.headerH + totalH }} />
            {fc > 0 && region(vis.r1, vis.r2, 0, fc - 1)}
            {fc > 0 && selection(vis.r1, vis.r2, 0, fc - 1)}
            {rowHeaders(vis.r1, vis.r2)}
            {fc > 0 && <div className="sg-freeze-line" style={{ left: HW + frozenW - 1, top: 0, height: geo.headerH + totalH }} />}
          </div>
        </div>
        {/* 모서리: 고정 행 × 고정 열 */}
        <div className="sg-sticky sg-sticky--corner">
          <div className="sg-clip" style={{ width: HW + frozenW, height: geo.headerH + frozenH }}>
            <div className="sg-band" style={{ left: 0, top: 0, width: HW + frozenW, height: geo.headerH + frozenH }} />
            {fr > 0 && fc > 0 && region(0, fr - 1, 0, fc - 1)}
            {fr > 0 && fc > 0 && selection(0, fr - 1, 0, fc - 1)}
            {fc > 0 && colHeaders(0, fc - 1)}
            {fr > 0 && rowHeaders(0, fr - 1)}
            <div className="sg-corner" style={{ width: HW, height: geo.headerH }} />
            {levelButtons}
          </div>
        </div>
        {/* 본문 */}
        <div className="sg-canvas" style={{ width: HW + totalW, height: geo.headerH + totalH, ...(sheet.background && wb.images[sheet.background] ? { backgroundImage: `url(${wb.images[sheet.background]})`, backgroundPosition: `${HW}px ${geo.headerH}px` } : {}) }}>
          {region(vis.r1, vis.r2, vis.c1, vis.c2)}
          {pictures}
          {controls && <FormControlsLayer wb={wb} s={sheetIndex} cols={cols} rows={rows} headerW={HW} headerH={geo.headerH} design={controls.design} selected={controls.selected} onAct={controls.onAct} onMacro={controls.onMacro} onSelect={controls.onSelect} onMove={controls.onMove} />}
          {pages ? <PageBreakLayer geo={geo} layout={pages} width={HW + totalW} height={geo.headerH + totalH} /> : null}
          {arrows?.length || circles?.length ? <TraceLayer geo={geo} arrows={arrows ?? []} circles={circles ?? []} width={HW + totalW} height={geo.headerH + totalH} /> : null}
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

function CellsLayer({ wb, sheet, geo, r1, r2, c1, c2, fontName, cond, showFormulas, sparks, errorCheck }: { wb: Workbook; sheet: Sheet; geo: Geometry; r1: number; r2: number; c1: number; c2: number; fontName: string; cond: CondEval | null; showFormulas: boolean; sparks: Sparks; errorCheck: boolean }) {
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
    const spark = sparks?.map.get(`${r}:${c}`);
    if (spark) {
      back.push(<svg key={`s${r}:${c}`} className="sg-spark" style={{ left: HW + x, top: geo.headerH + y, width: w, height: h }} width={w} height={h} dangerouslySetInnerHTML={{ __html: sparkSvg(spark.group, sparkValues(wb, spark.source, sparks!.calc), w, h) }} />);
    }
    if (fill || span) {
      // 채우기는 눈금선까지 덮는다 (Excel처럼)
      back.push(<div key={`f${r}:${c}`} className="sg-cell" style={{ left: HW + x, top: geo.headerH + y, width: w - (span || fill ? 0 : 1), height: h, background: fill ?? "#FFFFFF" }} />);
    }
    if (cf?.bar) {
      // 데이터 막대
      back.push(<div key={`d${r}:${c}`} className="sg-bar" style={{ left: HW + x + 1, top: geo.headerH + y + 2, width: Math.max(0, (w - 3) * cf.bar.width), height: h - 5, background: `linear-gradient(90deg, ${cf.bar.color}, ${cf.bar.color}55)` }} />);
    }
    if (hasBorder) {
      // 테두리는 왼쪽 · 위로 1px 넓혀 그려 이웃 칸 테두리와 같은 줄에 겹치게 (두 줄로 두꺼워지지 않게)
      borderLayer.push(<div key={`b${r}:${c}`} className="sg-cell" style={{ left: HW + x - 1, top: geo.headerH + y - 1, width: w + 1, height: h + 1, ...borders }} />);
    }
    if (!cell || (cell.value.t === "empty" && !cell.formula)) return;
    if (cf?.icon) {
      // 아이콘 집합: 칸 왼쪽에 아이콘
      const g = iconGlyph(cf.icon.set, cf.icon.index);
      text.push(
        <div key={`i${r}:${c}`} className="sg-icon" style={{ left: HW + x + 2, top: geo.headerH + y, height: h, color: g.color }}>
          {g.ch}
        </div>,
      );
      if (cf.hideValue) return;
    }
    const asFormula = showFormulas && !!cell.formula;
    const f = asFormula ? { text: `=${cell.formula}`, color: undefined } : formatValue(cell.value, st?.numFmt ?? "General", wb.date1904);
    // 0 값 숨기기 (보기 › 0 값 표시 끔)
    if (!f.text || (sheet.hideZeros && !asFormula && cell.value.t === "number" && cell.value.v === 0)) return;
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
          top: geo.headerH + y,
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
  // 스레드 메모가 있는 칸: 오른쪽 위 보라 표시
  for (const t of sheet.threads ?? []) {
    if (t.row < r1 || t.row > r2 || t.col < c1 || t.col > c2) continue;
    const m = mergeAt(sheet, t.row, t.col);
    const right = cols[Math.min((m ? m.c2 : t.col) + 1, cols.length - 1)];
    borderLayer.push(<div key={`t${t.row}:${t.col}`} className={`sg-thread-mark${t.done ? " is-done" : ""}`} style={{ left: HW + right - 8, top: geo.headerH + rows[t.row] }} />);
  }
  // 메모가 있는 칸: 오른쪽 위 빨간 삼각형
  for (const n of sheet.notes ?? []) {
    if (n.row < r1 || n.row > r2 || n.col < c1 || n.col > c2) continue;
    const m = mergeAt(sheet, n.row, n.col);
    const right = cols[Math.min((m ? m.c2 : n.col) + 1, cols.length - 1)];
    borderLayer.push(<div key={`n${n.row}:${n.col}`} className="sg-note-mark" style={{ left: HW + right - 7, top: geo.headerH + rows[n.row] }} />);
  }
  // 오류 검사: 왼쪽 위 녹색 삼각형
  if (errorCheck)
    for (const row of sheet.rows) {
      if (row.index < r1 || row.index > r2) continue;
      for (const cell of row.cells) {
        if (cell.col < c1 || cell.col > c2) continue;
        const kind = cellIssue(sheet, row.index, cell.col);
        if (kind) borderLayer.push(<div key={`e${row.index}:${cell.col}`} className="sg-err-mark" title={ISSUE_LABEL[kind]} style={{ left: HW + cols[cell.col], top: geo.headerH + rows[row.index] }} />);
      }
    }
  // 눈금선: 보이는 열 · 행 경계마다 선 하나 (채운 칸 · 병합 칸이 덮는다)
  const lines: ReactNode[] = [];
  if (grid) {
    const top = rows[r1];
    const bottom = rows[Math.min(r2 + 1, rows.length - 1)];
    const left = cols[c1];
    const right = cols[Math.min(c2 + 1, cols.length - 1)];
    for (let c = c1; c <= c2; c++) if (cols[c + 1] > cols[c]) lines.push(<div key={`v${c}`} className="sg-line sg-line--v" style={{ left: HW + cols[c + 1] - 1, top: geo.headerH + top, height: bottom - top }} />);
    for (let r = r1; r <= r2; r++) if (rows[r + 1] > rows[r]) lines.push(<div key={`h${r}`} className="sg-line sg-line--h" style={{ top: geo.headerH + rows[r + 1] - 1, left: HW + left, width: right - left }} />);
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

const noop = () => undefined;

/**
 * 찍기용 격자 (인쇄 · PDF · 페이지 레이아웃 보기): 화면과 같은 층으로 [r1, r2] × [c1, c2] 만 그린다.
 * 왼쪽 위가 그 범위의 첫 칸이고, 범위 밖으로 나가는 그림 · 글은 잘린다. 선택 · 메모 표시 · 오류 표시는 없다.
 */
export function SheetRegion({ wb, sheet, sheetIndex, geo, r1, r2, c1, c2, cond, calc, plain }: { wb: Workbook; sheet: Sheet; sheetIndex: number; geo: Geometry; r1: number; r2: number; c1: number; c2: number; cond: CondEval | null; calc: Calc; /** 간단하게 인쇄: 그림 없이 */ plain?: boolean }) {
  const { rows, cols } = geo;
  const at = (pos: Float64Array, i: number) => pos[Math.min(i, pos.length - 1)];
  const sparks: Sparks = useMemo(() => (sheet.sparklines?.length ? { map: sparklineMap(sheet.sparklines), calc } : null), [sheet, calc]);
  const left = cols[c1];
  const top = rows[r1];
  const width = at(cols, c2 + 1) - left;
  const height = at(rows, r2 + 1) - top;
  const pictures = plain
    ? []
    : (sheet.pictures ?? []).map((p, i) => {
        if (p.opaque) return null;
        const l = at(cols, p.from[0]) + p.from[1];
        const t = at(rows, p.from[2]) + p.from[3];
        const w = p.to ? at(cols, p.to[0]) + p.to[1] - l : p.size?.[0] ?? 100;
        const h = p.to ? at(rows, p.to[2]) + p.to[3] - t : p.size?.[1] ?? 100;
        if ((w <= 0 || h <= 0) && !p.shape?.connector) return null;
        // 이 쪽에 걸치지 않는 개체는 그리지 않는다
        if (l > left + width || t > top + height || l + w < left || t + h < top) return null;
        const box: CSSProperties = { position: "absolute", left: l, top: t, width: Math.max(1, w), height: Math.max(1, h) };
        if (p.timeline) return <TimelineView key={i} wb={wb} timeline={sheet.timelines?.find((x) => x.name === p.timeline)} style={box} onMouseDown={noop} onPick={noop} onLevel={noop} />;
        if (p.smartart) return <SmartArtView key={i} wb={wb} art={p.smartart} style={box} onMouseDown={noop} onDoubleClick={noop} />;
        if (p.slicer) return <SlicerView key={i} wb={wb} sheetIndex={sheetIndex} slicer={sheet.slicers?.find((x) => x.name === p.slicer)} style={box} onMouseDown={noop} onPick={noop} />;
        if (p.shape) return <ShapeView key={i} shape={p.shape} style={box} editing={false} onMouseDown={noop} onDoubleClick={noop} onText={noop} />;
        const src = p.svg ? wb.images[p.svg] : p.chart ? chartUrl(wb, p.chart, w, h, calc) : wb.images[p.image];
        return src ? <img key={i} className="sg-picture" src={imageUrl(src)} alt="" style={box} /> : null;
      });
  return (
    // 왼쪽 · 위 테두리는 칸보다 1px 바깥에 그려지므로 그만큼 넓게 자른다
    <div className="sg-clip" style={{ position: "relative", overflow: "hidden", width: width + 1, height: height + 1, margin: "-1px 0 0 -1px" }}>
      <div style={{ position: "absolute", left: 1 - left, top: 1 - top }}>
        <CellsLayer wb={wb} sheet={sheet} geo={geo} r1={r1} r2={r2} c1={c1} c2={c2} fontName={wb.defaultFont.name} cond={cond} showFormulas={false} sparks={sparks} errorCheck={false} />
        {pictures}
        {!plain && <FormControlsLayer wb={wb} s={sheetIndex} cols={cols} rows={rows} headerW={0} headerH={0} design={false} selected={null} onAct={noop} onMacro={noop} onSelect={noop} onMove={noop} />}
      </div>
    </div>
  );
}

/** 메모 풍선: 마우스를 올린 칸 오른쪽에 */
function NoteBubble({ sheet, geo, at, scroll, zoom }: { sheet: Sheet; geo: Geometry; at: { r: number; c: number }; scroll: { left: number; top: number }; zoom: number }) {
  const note = noteAt(sheet, at.r, at.c);
  const thread = sheet.threads?.find((t) => t.row === at.r && t.col === at.c);
  if (!note && !thread) return null;
  const { rows, cols, headerW, fr, fc } = geo;
  const left = (headerW + cols[Math.min(at.c + 1, cols.length - 1)] - (at.c >= fc ? scroll.left : 0) + 6) * zoom;
  const top = (geo.headerH + rows[Math.min(at.r, rows.length - 1)] - (at.r >= fr ? scroll.top : 0)) * zoom;
  if (!note && thread)
    return (
      <div className="sg-note sg-note--thread" style={{ left, top }}>
        {thread.done && <i>해결됨</i>}
        {thread.comments.map((c) => (
          <div key={c.id}>
            <b>{c.author || "작성자"}</b>
            <span>{c.text}</span>
          </div>
        ))}
      </div>
    );
  if (!note) return null;
  return (
    <div className="sg-note" style={{ left, top }}>
      {note.author && <b>{note.author}:</b>}
      <span>{note.text}</span>
    </div>
  );
}

// ───────── 선택 표시 ─────────

function SelectionLayer({ geo, sel, pick, sheet, r1, r2, c1, c2, fill, handle, extra }: { geo: Geometry; sel: SheetSel; pick: Range | null; sheet: Sheet; r1: number; r2: number; c1: number; c2: number; fill: Range | null; handle: boolean; extra?: Range[] }) {
  const { rows, cols, headerW: HW } = geo;
  const box = (rg: Range) => {
    const a = { r: Math.max(rg.r1, 0), c: Math.max(rg.c1, 0) };
    const b = { r: Math.min(rg.r2, rows.length - 2), c: Math.min(rg.c2, cols.length - 2) };
    if (b.r < r1 || a.r > r2 || b.c < c1 || a.c > c2) return null;
    return { left: HW + cols[a.c], top: geo.headerH + rows[a.r], width: cols[b.c + 1] - cols[a.c], height: rows[b.r + 1] - rows[a.r] };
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
      {extra?.map((x, i) => {
        const b = box(x);
        return b ? <div key={`x${i}`} className="sg-sel sg-sel--extra" style={b} /> : null;
      })}
      {all && (multi || !!extra?.length) && <div className="sg-sel" style={all} />}
      {one && <div className="sg-active" style={one} />}
      {pickBox && <div className="sg-pick" style={pickBox} />}
      {fillBox && <div className="sg-fill-target" style={fillBox} />}
      {handleVisible && outer && <div className="sg-handle" style={{ left: (outer.left as number) + (outer.width as number) - 4, top: (outer.top as number) + (outer.height as number) - 4 }} />}
    </>
  );
}

/** 글 회전: 1~90 시계 반대 방향, 91~180 시계 방향(90을 뺀 각도), 255 세로 쓰기 */
/** 슬라이서 창: 머리글(캡션 · 필터 지우기) + 항목 단추 */
function SlicerView({ wb, sheetIndex, slicer, style, onMouseDown, onPick }: { wb: Workbook; sheetIndex: number; slicer?: SheetSlicer; style: CSSProperties; onMouseDown: (e: React.MouseEvent) => void; onPick: (value: string | null, multi: boolean) => void }) {
  if (!slicer) return null;
  const items = slicerItems(wb, sheetIndex, slicer);
  const colors = slicerColors(slicer.style);
  const filtered = items.some((x) => !x.on);
  return (
    <div className="sg-slicer" style={style} onMouseDown={onMouseDown}>
      <div className="sg-slicer__head">
        <span>{slicer.caption}</span>
        <button title="필터 지우기 (Alt+C)" disabled={!filtered} onMouseDown={(e) => e.stopPropagation()} onClick={() => onPick(null, false)}>
          ✕
        </button>
      </div>
      <div className="sg-slicer__items" style={{ gridTemplateColumns: `repeat(${Math.max(1, slicer.columnCount ?? 1)}, 1fr)` }}>
        {items.map((it) => (
          <button
            key={it.value}
            className={`sg-slicer__item${it.on ? " is-on" : ""}${it.has ? "" : " is-empty"}`}
            style={{ background: it.on ? colors.on : colors.off, color: it.on && colors.text === "#FFFFFF" ? "#FFFFFF" : undefined }}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => onPick(it.value, e.ctrlKey || e.metaKey)}
          >
            {it.label ?? (it.value === "" ? "(비어 있음)" : it.value)}
          </button>
        ))}
      </div>
    </div>
  );
}

/** 도형 하나 (SVG 모양 + 글). editing 이면 글 칸을 보인다 */
function ShapeView({ shape: sp, style, editing, onMouseDown, onDoubleClick, onText }: { shape: ShapeSpec; style: CSSProperties; editing: boolean; onMouseDown: (e: React.MouseEvent) => void; onDoubleClick: () => void; onText: (text: string | null) => void }) {
  const w = Number(style.width);
  const h = Number(style.height);
  const pad = 8;
  const lw = sp.line ? Math.max(0.5, (sp.lineWidth ?? 0.75) * (96 / 72)) : 0;
  const d = shapePath(sp.prst, w, h);
  const id = useMemo(() => `sh${Math.random().toString(36).slice(2, 8)}`, []);
  const textStyle: CSSProperties = {
    color: sp.color ?? (sp.fill && !sp.textBox ? "#FFFFFF" : "#000000"),
    fontSize: `${sp.fontSize ?? 11}pt`,
    fontWeight: sp.bold ? 700 : 400,
    fontStyle: sp.italic ? "italic" : undefined,
    textDecoration: sp.underline ? "underline" : undefined,
    fontFamily: sp.font,
    textAlign: sp.align === "r" ? "right" : sp.align === "ctr" || (!sp.align && !sp.textBox) ? "center" : "left",
    justifyContent: sp.anchor === "b" ? "flex-end" : sp.anchor === "ctr" || (!sp.anchor && !sp.textBox) ? "center" : "flex-start",
  };
  const flip = `${sp.flipH ? `translate(${w} 0) scale(-1 1)` : ""} ${sp.flipV ? `translate(0 ${h}) scale(1 -1)` : ""}`;
  return (
    <div className="sg-shape" style={{ ...style, transform: sp.rot ? `rotate(${sp.rot}deg)` : undefined }} onMouseDown={editing ? (e) => e.stopPropagation() : onMouseDown} onDoubleClick={onDoubleClick}>
      <svg width={w + pad * 2} height={h + pad * 2} style={{ position: "absolute", left: -pad, top: -pad, overflow: "visible", pointerEvents: "none" }}>
        <defs>
          {sp.head && END_PATHS[sp.head] && (
            <marker id={`${id}h`} viewBox="0 0 10 10" refX="5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
              <path d={END_PATHS[sp.head]} fill={sp.line} stroke={sp.line} />
            </marker>
          )}
          {sp.tail && END_PATHS[sp.tail] && (
            <marker id={`${id}t`} viewBox="0 0 10 10" refX="5" refY="5" markerWidth="6" markerHeight="6" orient="auto">
              <path d={END_PATHS[sp.tail]} fill={sp.line} stroke={sp.line} />
            </marker>
          )}
        </defs>
        <g transform={`translate(${pad} ${pad}) ${flip}`}>
          <path
            d={d}
            fill={sp.connector || !sp.fill ? "none" : sp.fill}
            stroke={sp.line ?? "none"}
            strokeWidth={lw}
            strokeDasharray={sp.dash ? DASH[sp.dash] : undefined}
            markerStart={sp.head ? `url(#${id}h)` : undefined}
            markerEnd={sp.tail ? `url(#${id}t)` : undefined}
          />
        </g>
      </svg>
      {!sp.connector &&
        (editing ? (
          <textarea
            className="sg-shape__edit"
            style={textStyle}
            autoFocus
            defaultValue={sp.text ?? ""}
            onMouseDown={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Escape") onText(null);
            }}
            onBlur={(e) => onText(e.target.value)}
          />
        ) : (
          (sp.mathml ? (
            <div className="sg-shape__text sg-shape__math" style={textStyle} dangerouslySetInnerHTML={{ __html: sp.mathml }} />
          ) : (
            sp.text && (
              <div className="sg-shape__text" style={textStyle}>
                {sp.text}
              </div>
            )
          ))
        ))}
    </div>
  );
}

/** 페이지 나누기 미리 보기: 인쇄 영역 밖은 회색, 쪽 경계는 파란 선 (수동 나누기는 실선), 쪽마다 번호 */
function PageBreakLayer({ geo, layout, width, height }: { geo: Geometry; layout: PageLayout; width: number; height: number }) {
  const { rows, cols, headerW: HW, headerH: HH } = geo;
  const last = (a: Float64Array, i: number) => a[Math.min(i, a.length - 1)];
  const X = (c: number) => HW + last(cols, c);
  const Y = (r: number) => HH + last(rows, r);
  const a = layout.area;
  const [x1, x2, y1, y2] = [X(a.c1), X(a.c2 + 1), Y(a.r1), Y(a.r2 + 1)];
  return (
    <svg className="sg-trace" width={width} height={height}>
      <path d={`M${HW} ${HH}H${width}V${height}H${HW}Z M${x1} ${y1}V${y2}H${x2}V${y1}Z`} fill="rgba(110,110,110,0.28)" fillRule="evenodd" />
      {layout.pages.map((p) => {
        const px1 = X(p.cols[0]);
        const px2 = X(p.cols[1] + 1);
        const py1 = Y(p.rows[0]);
        const py2 = Y(p.rows[1] + 1);
        const size = Math.max(12, Math.min(64, (py2 - py1) / 5, (px2 - px1) / 5));
        return (
          <text key={p.n} x={(px1 + px2) / 2} y={(py1 + py2) / 2} fontSize={size} fill="rgba(120,120,120,0.35)" textAnchor="middle" dominantBaseline="middle" fontWeight={700}>
            {(layout.page.firstPage ?? 1) + p.n - 1} 페이지
          </text>
        );
      })}
      {layout.colBands.slice(1).map(([c]) => (
        <line key={`c${c}`} x1={X(c)} x2={X(c)} y1={y1} y2={y2} stroke="#2a5bd7" strokeWidth={2.5} strokeDasharray={layout.manualCol.has(c) ? undefined : "6 4"} />
      ))}
      {layout.rowBands.slice(1).map(([r]) => (
        <line key={`r${r}`} x1={x1} x2={x2} y1={Y(r)} y2={Y(r)} stroke="#2a5bd7" strokeWidth={2.5} strokeDasharray={layout.manualRow.has(r) ? undefined : "6 4"} />
      ))}
      <rect x={x1} y={y1} width={x2 - x1} height={y2 - y1} fill="none" stroke="#2a5bd7" strokeWidth={3} />
    </svg>
  );
}

/** 추적 화살표: 참조되는 범위(테두리 + 점) → 수식 칸(화살촉). 다른 시트는 점선 + 시트 그림 */
function TraceLayer({ geo, arrows, circles, width, height }: { geo: Geometry; arrows: TraceArrow[]; circles: { r: number; c: number }[]; width: number; height: number }) {
  const { rows, cols, headerW: HW, headerH: HH } = geo;
  const last = (a: Float64Array, i: number) => a[Math.min(i, a.length - 1)];
  const center = (r: number, c: number) => ({ x: HW + (last(cols, c) + last(cols, c + 1)) / 2, y: HH + (last(rows, r) + last(rows, r + 1)) / 2 });
  return (
    <svg className="sg-trace" width={width} height={height}>
      <defs>
        {["prec", "dep", "error", "ext"].map((k) => (
          <marker key={k} id={`sg-arrow-${k}`} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0,0 L10,5 L0,10 z" fill={k === "error" ? "#E00000" : k === "ext" ? "#000000" : "#2050E0"} />
          </marker>
        ))}
      </defs>
      {circles.map((p, i) => {
        // 잘못된 데이터: 칸을 감싸는 빨간 타원
        const x1 = HW + last(cols, p.c);
        const x2 = HW + last(cols, p.c + 1);
        const y1 = HH + last(rows, p.r);
        const y2 = HH + last(rows, p.r + 1);
        return <ellipse key={`o${i}`} cx={(x1 + x2) / 2} cy={(y1 + y2) / 2} rx={(x2 - x1) / 2 + 4} ry={(y2 - y1) / 2 + 3} fill="none" stroke="#E00000" strokeWidth={1.6} />;
      })}
      {arrows.map((a, i) => {
        const color = a.kind === "error" ? "#E00000" : a.external ? "#000000" : "#2050E0";
        const to = center(a.to.r, a.to.c);
        if (a.external) {
          // 시트 그림 (왼쪽 위)에서 수식 칸으로, 참조하는 쪽이면 반대로
          const icon = { x: Math.max(HW + 4, to.x - 70), y: Math.max(HH + 4, to.y - 40) };
          const [p, q] = a.kind === "dep" ? [to, icon] : [{ x: icon.x + 9, y: icon.y + 7 }, to];
          return (
            <g key={i}>
              <rect x={icon.x} y={icon.y} width={18} height={14} fill="#ffffff" stroke="#000000" strokeWidth={1} />
              <path d={`M${icon.x + 2} ${icon.y + 5}h14M${icon.x + 2} ${icon.y + 9}h14M${icon.x + 7} ${icon.y + 2}v10`} stroke="#000000" strokeWidth={0.8} />
              <line x1={p.x} y1={p.y} x2={q.x} y2={q.y} stroke="#000000" strokeWidth={1.2} strokeDasharray="4 3" markerEnd="url(#sg-arrow-ext)" />
              <circle cx={a.kind === "dep" ? to.x : p.x} cy={a.kind === "dep" ? to.y : p.y} r={2.5} fill="#000000" />
            </g>
          );
        }
        const from = center(a.from.r1, a.from.c1);
        const multi = a.from.r2 > a.from.r1 || a.from.c2 > a.from.c1;
        return (
          <g key={i}>
            {multi && <rect x={HW + last(cols, a.from.c1)} y={HH + last(rows, a.from.r1)} width={last(cols, a.from.c2 + 1) - last(cols, a.from.c1)} height={last(rows, a.from.r2 + 1) - last(rows, a.from.r1)} fill="none" stroke={color} strokeWidth={1.5} />}
            <line x1={from.x} y1={from.y} x2={to.x} y2={to.y} stroke={color} strokeWidth={1.4} markerEnd={`url(#sg-arrow-${a.kind})`} />
            <circle cx={from.x} cy={from.y} r={2.8} fill={color} />
          </g>
        );
      })}
    </svg>
  );
}

function rotationCss(rotation: number): CSSProperties {
  if (rotation === 255) return { writingMode: "vertical-rl", textOrientation: "upright", whiteSpace: "nowrap" };
  const deg = rotation <= 90 ? -rotation : rotation - 90;
  return { display: "inline-block", transform: `rotate(${deg}deg)`, whiteSpace: "nowrap" };
}
