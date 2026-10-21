import { useCallback, useRef, useState } from "react";
import { Range, Workbook } from "../../../types/sheet";

export interface Pos {
  r: number;
  c: number;
}

export interface SheetSel {
  anchor: Pos;
  focus: Pos;
}

export const selRange = (s: SheetSel): Range => ({
  r1: Math.min(s.anchor.r, s.focus.r),
  c1: Math.min(s.anchor.c, s.focus.c),
  r2: Math.max(s.anchor.r, s.focus.r),
  c2: Math.max(s.anchor.c, s.focus.c),
});

interface Snapshot {
  wb: Workbook;
  sheet: number;
  sel: SheetSel;
}

const LIMIT = 100;

/** 통합 문서 편집 상태: 고칠 때마다 되돌리기 기록을 남긴다 */
export function useSheetEditor(initial: Workbook, normalize?: (wb: Workbook) => Workbook, guard?: (cur: Workbook, next: Workbook) => string | null) {
  const [wb, setWb] = useState(initial);
  const [sheet, setSheet] = useState(Math.min(initial.active, initial.sheets.length - 1));
  const [sel, setSel] = useState<SheetSel>({ anchor: { r: 0, c: 0 }, focus: { r: 0, c: 0 } });
  const undoStack = useRef<Snapshot[]>([]);
  const redoStack = useRef<Snapshot[]>([]);
  // 저장한 때의 통합 문서 (같으면 고친 것이 없다)
  const [saved, setSaved] = useState<Workbook>(initial);
  const state = useRef({ wb, sheet, sel });
  state.current = { wb, sheet, sel };

  /** 고치기: fn이 같은 통합 문서를 돌려주면 기록하지 않는다 */
  const apply = useCallback((fn: (wb: Workbook, sheet: number) => Workbook, nextSel?: SheetSel) => {
    const { wb: cur, sheet: s, sel: curSel } = state.current;
    const raw = fn(cur, s);
    const next = normalize && raw !== cur ? normalize(raw) : raw;
    // 보호된 시트를 고치려 하면 막는다
    const blocked = guard && next !== cur ? guard(cur, next) : null;
    if (blocked) {
      window.alert(blocked);
      return;
    }
    if (next === cur) {
      if (nextSel) setSel(nextSel);
      return;
    }
    undoStack.current.push({ wb: cur, sheet: s, sel: curSel });
    if (undoStack.current.length > LIMIT) undoStack.current.shift();
    redoStack.current = [];
    setWb(next);
    if (nextSel) setSel(nextSel);
  }, []);

  /** 보기 설정 바꾸기 (눈금선 · 배율 · 수식 보기 등): 되돌리기 기록은 남기지 않는다 */
  const view = useCallback((fn: (wb: Workbook, sheet: number) => Workbook) => {
    const { wb: cur, sheet: s } = state.current;
    const next = fn(cur, s);
    if (next !== cur) setWb(next);
  }, []);

  const undo = useCallback(() => {
    const prev = undoStack.current.pop();
    if (!prev) return;
    const { wb: cur, sheet: s, sel: curSel } = state.current;
    redoStack.current.push({ wb: cur, sheet: s, sel: curSel });
    setWb(prev.wb);
    setSheet(Math.min(prev.sheet, prev.wb.sheets.length - 1));
    setSel(prev.sel);
  }, []);

  const redo = useCallback(() => {
    const next = redoStack.current.pop();
    if (!next) return;
    const { wb: cur, sheet: s, sel: curSel } = state.current;
    undoStack.current.push({ wb: cur, sheet: s, sel: curSel });
    setWb(next.wb);
    setSheet(Math.min(next.sheet, next.wb.sheets.length - 1));
    setSel(next.sel);
  }, []);

  const markSaved = useCallback(() => {
    // 저장한 뒤로는 시트를 원본처럼 본다 (다음 저장은 그 위에서)
    setSaved(state.current.wb);
  }, []);

  return {
    wb,
    sheet,
    setSheet,
    sel,
    setSel,
    apply,
    view,
    undo,
    redo,
    canUndo: undoStack.current.length > 0,
    canRedo: redoStack.current.length > 0,
    modified: wb !== saved,
    markSaved,
  };
}

export type SheetEditor = ReturnType<typeof useSheetEditor>;
