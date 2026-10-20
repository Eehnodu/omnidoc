import { useCallback, useMemo, useRef, useState } from "react";
import { CharStyle, FlowDocument } from "../../../../types/flow";
import { EditResult, Selection, typeStyled } from "./model";

interface Snapshot {
  doc: FlowDocument;
  sel: Selection | null;
}

/** 이어 치는 글자는 이 시간 안이면 한 번에 되돌린다 */
const MERGE_MS = 1200;
/** 되돌리기 단계 수 */
const HISTORY = 200;

export interface Editor {
  /** 편집 중인 문서 (조합 중인 글자는 빼고) */
  doc: FlowDocument;
  sel: Selection | null;
  /** 화면에 그릴 문서와 선택 (한글 조합 중인 글자를 넣은 것) */
  view: { doc: FlowDocument; sel: Selection | null };
  /** 저장한 뒤로 고친 것이 있나 */
  modified: boolean;
  canUndo: boolean;
  canRedo: boolean;
  /** reveal이면 커서가 보이게 스크롤한다 (찾기 등) */
  setSelection: (sel: Selection | null, reveal?: boolean) => void;
  /** reveal로 선택할 때마다 1씩 는다 (편집 층이 보고 스크롤) */
  revealCount: number;
  /** 편집 명령을 적용한다. kind가 "type"이면 이어 친 글자끼리 되돌리기를 묶는다. */
  apply: (fn: (doc: FlowDocument, sel: Selection) => EditResult, kind?: "type" | "other") => void;
  undo: () => void;
  redo: () => void;
  /** 한글 등 조합 중인 글자 (확정 전) */
  compose: (text: string | null) => void;
  markSaved: () => void;
  /** 커서만 둔 채 고른 글자 모양 (다음에 치는 글자에 적용). 커서를 옮기면 사라진다. */
  pending: Partial<CharStyle> | null;
  setPending: (patch: Partial<CharStyle> | null) => void;
}

export function useEditor(initial: FlowDocument): Editor {
  const [state, setState] = useState(() => ({
    doc: initial,
    sel: null as Selection | null,
    past: [] as Snapshot[],
    future: [] as Snapshot[],
    version: 0,
    savedVersion: 0,
    reveal: 0,
  }));
  const [composing, setComposing] = useState<string | null>(null);
  const [pending, setPending] = useState<Partial<CharStyle> | null>(null);
  const last = useRef({ kind: "", time: 0 });

  const setSelection = useCallback((sel: Selection | null, reveal = false) => {
    last.current.kind = "";
    setPending(null);
    setState((s) => ({ ...s, sel, reveal: reveal ? s.reveal + 1 : s.reveal }));
  }, []);

  const apply = useCallback((fn: (doc: FlowDocument, sel: Selection) => EditResult, kind: "type" | "other" = "other") => {
    // 이어 친 글자 묶음은 상태 갱신 함수 밖에서 정한다 (갱신 함수가 두 번 불려도 같은 결과가 되게)
    const now = Date.now();
    const merge = kind === "type" && last.current.kind === "type" && now - last.current.time < MERGE_MS;
    last.current = { kind, time: now };
    setState((s) => {
      if (!s.sel) return s;
      const r = fn(s.doc, s.sel);
      if (r.doc === s.doc) return { ...s, sel: r.sel };
      const past = merge ? s.past : [...s.past, { doc: s.doc, sel: s.sel }].slice(-HISTORY);
      return { ...s, doc: r.doc, sel: r.sel, past, future: [], version: s.version + 1 };
    });
  }, []);

  const undo = useCallback(() => {
    last.current.kind = "";
    setPending(null);
    setState((s) => {
      const prev = s.past[s.past.length - 1];
      if (!prev) return s;
      return { ...s, doc: prev.doc, sel: prev.sel, past: s.past.slice(0, -1), future: [{ doc: s.doc, sel: s.sel }, ...s.future], version: s.version + 1 };
    });
  }, []);

  const redo = useCallback(() => {
    last.current.kind = "";
    setPending(null);
    setState((s) => {
      const next = s.future[0];
      if (!next) return s;
      return { ...s, doc: next.doc, sel: next.sel, past: [...s.past, { doc: s.doc, sel: s.sel }], future: s.future.slice(1), version: s.version + 1 };
    });
  }, []);

  const markSaved = useCallback(() => setState((s) => ({ ...s, savedVersion: s.version })), []);

  const view = useMemo(() => {
    if (!composing || !state.sel) return { doc: state.doc, sel: state.sel };
    return typeStyled(state.doc, state.sel, composing, pending);
  }, [state.doc, state.sel, composing, pending]);

  return {
    doc: state.doc,
    sel: state.sel,
    view,
    modified: state.version !== state.savedVersion,
    canUndo: state.past.length > 0,
    canRedo: state.future.length > 0,
    setSelection,
    revealCount: state.reveal,
    apply,
    undo,
    redo,
    compose: setComposing,
    markSaved,
    pending,
    setPending,
  };
}
