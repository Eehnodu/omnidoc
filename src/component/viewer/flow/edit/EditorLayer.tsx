/**
 * 편집 층: 쪽들 위에 커서 · 선택 영역을 그리고, 숨긴 입력창으로 글자(한글 조합 포함)와 단축키를 받는다.
 *
 * 문서 자체는 contentEditable로 만들지 않는다. 화면은 언제나 모델(FlowDocument)을 그린 결과이고,
 * 입력은 모델을 고치는 명령으로 바꾼다. 그래야 쪽 나눔 · 표 조각 · 되돌리기가 모델과 어긋나지 않는다.
 */
import { CSSProperties, RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { FlowDocument } from "../../../../types/flow";
import { caretRect, paragraphOrder, posFromPoint, regionOf, selectionRects, setHint } from "./dom";
import { endListOnEmpty, tabInList } from "./lists";
import {
  applyCharStyle,
  backspace,
  deleteForward,
  deleteSelection,
  enter,
  getParagraph,
  getParagraphs,
  insertNote,
  isCollapsed,
  joinPath,
  lineBreak,
  pageBreak,
  orderedRange,
  paragraphLength,
  paragraphText,
  Pos,
  selectedText,
  Selection,
  splitPath,
  typeStyled,
  typeText,
  currentCharStyle,
} from "./model";
import { Editor } from "./useEditor";
import { moveCell } from "./table";

interface Props {
  editor: Editor;
  /** 쪽들을 담은 요소 (배율 transform이 걸린 .flow-pages) */
  pagesRef: RefObject<HTMLDivElement | null>;
  scale: number;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  onSave: () => void;
  onSaveAs: () => void;
  /** 배포용 문서: 복사 · 잘라내기를 막는다 */
  copyProtected: boolean;
  /** 보기 전용: 커서 · 선택 · 찾기만 되고 고치지 않는다 */
  readOnly: boolean;
}

interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

const caret = (pos: Pos): Selection => ({ anchor: pos, focus: pos });

export default function EditorLayer({ editor, pagesRef, scale, inputRef, onSave, onSaveAs, copyProtected, readOnly }: Props) {
  const { view } = editor;
  const [caretBox, setCaretBox] = useState<Box | null>(null);
  const [selBoxes, setSelBoxes] = useState<Box[]>([]);
  const composingRef = useRef(false);
  /** 위아래로 움직일 때 지키는 가로 위치 (화면 좌표) */
  const goalX = useRef<number | null>(null);
  const [blinkKey, setBlinkKey] = useState(0);
  /** 두 번에 나눠 누르는 단축키의 첫 키 */
  const chord = useRef<string | null>(null);
  const docRef = useRef(view.doc);
  docRef.current = view.doc;
  const editorRef = useRef(editor);
  editorRef.current = editor;

  // 화면 좌표 → .flow-pages 안 좌표 (배율을 풀어서)
  const toLocal = useCallback(
    (r: DOMRect): Box | null => {
      const pages = pagesRef.current;
      if (!pages) return null;
      const base = pages.getBoundingClientRect();
      return { left: (r.left - base.left) / scale, top: (r.top - base.top) / scale, width: r.width / scale, height: r.height / scale };
    },
    [pagesRef, scale],
  );

  // 커서 · 선택 영역 다시 재기 (그린 뒤, 화면에 보이기 전에)
  const measure = useCallback(() => {
    const pages = pagesRef.current;
    const sel = editorRef.current.view.sel;
    if (!pages || !sel) {
      setCaretBox(null);
      setSelBoxes([]);
      return false;
    }
    const doc = docRef.current;
    const rect = caretRect(doc, pages, sel.focus);
    setCaretBox(rect ? toLocal(rect) : null);
    if (isCollapsed(sel)) setSelBoxes([]);
    else {
      // 칠하는 범위는 지우기 · 복사와 같은 범위 (다른 문단 목록에 걸치면 앞쪽 목록 안으로 줄인 것)
      const { start, end } = orderedRange(doc, sel);
      setSelBoxes(selectionRects(doc, pages, start, end).map((r) => toLocal(r)!).filter(Boolean));
    }
    return rect != null;
  }, [pagesRef, toLocal]);

  useLayoutEffect(() => {
    measure();
  }, [view, measure, scale]);

  // 쪽이 늦게 그려지거나(화면 근처에 온 쪽만 그린다) 탭 너비가 정해지면 커서 자리가 바뀌므로 다시 잰다
  useEffect(() => {
    const pages = pagesRef.current;
    if (!pages) return;
    let frame = 0;
    const observer = new MutationObserver((records) => {
      // 편집 층 자신의 변화(커서 깜빡임 등)는 무시한다
      if (records.every((r) => (r.target as Element).closest?.(".flow-editor"))) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => measure());
    });
    observer.observe(pages, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [pagesRef, measure]);

  // 커서가 화면 밖으로 나가면 보이게 스크롤
  const caretEl = useRef<HTMLDivElement>(null);
  const scrollToCaret = useRef(false);
  // 찾기 등 밖에서 고른 곳도 보이게
  useLayoutEffect(() => {
    if (editor.revealCount > 0) scrollToCaret.current = true;
  }, [editor.revealCount]);
  useEffect(() => {
    if (scrollToCaret.current && caretEl.current) {
      caretEl.current.scrollIntoView({ block: "nearest", inline: "nearest" });
      scrollToCaret.current = false;
    }
  }, [caretBox]);

  const setSel = useCallback(
    (sel: Selection | null, scroll = true) => {
      scrollToCaret.current = scroll;
      setBlinkKey((k) => k + 1);
      editorRef.current.setSelection(sel);
    },
    [],
  );

  const readOnlyRef = useRef(readOnly);
  readOnlyRef.current = readOnly;
  const run = useCallback((fn: Parameters<Editor["apply"]>[0], kind?: "type" | "other") => {
    if (readOnlyRef.current) return;
    scrollToCaret.current = true;
    goalX.current = null;
    setBlinkKey((k) => k + 1);
    editorRef.current.apply(fn, kind);
  }, []);

  // ───────── 마우스 ─────────
  useEffect(() => {
    const pages = pagesRef.current;
    if (!pages) return;
    const onDown = (e: MouseEvent) => {
      if (e.button !== 0) return;
      // Ctrl+누르기로 링크 열기는 링크가 처리한다
      if ((e.ctrlKey || e.metaKey) && (e.target as Element).closest?.(".flow-link")) return;
      const pos = posFromPoint(docRef.current, e.clientX, e.clientY);
      chord.current = null;
      if (!pos) return;
      setHint(document.elementFromPoint(e.clientX, e.clientY));
      e.preventDefault();
      inputRef.current?.focus({ preventScroll: true });
      goalX.current = null;
      const current = editorRef.current.sel;
      if (e.detail === 2) {
        setSel(wordAt(docRef.current, pos), false);
        return;
      }
      if (e.detail >= 3) {
        const p = getParagraph(docRef.current, pos.path);
        setSel({ anchor: { path: pos.path, offset: 0 }, focus: { path: pos.path, offset: p ? paragraphLength(p) : 0 } }, false);
        return;
      }
      const anchor = e.shiftKey && current ? current.anchor : pos;
      setSel({ anchor, focus: pos }, false);
      const onMove = (m: MouseEvent) => {
        const at = posFromPoint(docRef.current, m.clientX, m.clientY);
        if (at) editorRef.current.setSelection({ anchor, focus: at });
      };
      const onUp = () => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    };
    pages.addEventListener("mousedown", onDown);
    return () => pages.removeEventListener("mousedown", onDown);
  }, [pagesRef, inputRef, setSel]);

  // ───────── 키보드 ─────────
  const moveH = (pos: Pos, dir: -1 | 1): Pos => {
    const doc = docRef.current;
    const p = getParagraph(doc, pos.path);
    if (!p) return pos;
    const len = paragraphLength(p);
    const text = paragraphText(p);
    if (dir < 0 && pos.offset > 0) {
      const code = text.charCodeAt(pos.offset - 1);
      return { ...pos, offset: pos.offset - (code >= 0xdc00 && code <= 0xdfff ? 2 : 1) };
    }
    if (dir > 0 && pos.offset < len) {
      const code = text.charCodeAt(pos.offset);
      return { ...pos, offset: pos.offset + (code >= 0xd800 && code <= 0xdbff ? 2 : 1) };
    }
    const order = pagesRef.current ? paragraphOrder(pagesRef.current, regionOf(pos.path)) : [];
    const k = order.indexOf(pos.path);
    const next = order[k + dir];
    if (k < 0 || !next) return pos;
    const np = getParagraph(doc, next);
    if (!np) return pos;
    return { path: next, offset: dir < 0 ? paragraphLength(np) : 0 };
  };

  const moveV = (pos: Pos, dir: -1 | 1): Pos => {
    const pages = pagesRef.current;
    if (!pages) return pos;
    const doc = docRef.current;
    const rect = caretRect(doc, pages, pos);
    if (!rect) return pos;
    const x = goalX.current ?? rect.left;
    goalX.current = x;
    const line = Math.max(rect.height, 8);
    for (let k = 1; k <= 12; k++) {
      const y = dir < 0 ? rect.top - line * 0.5 * k : rect.bottom + line * 0.5 * k;
      const at = posFromPoint(doc, x, y);
      // 위아래로도 같은 영역 안에서만 (본문에서 머리말 · 각주로 새지 않게)
      if (!at || regionOf(at.path) !== regionOf(pos.path)) continue;
      const r = caretRect(doc, pages, at);
      if (r && (dir < 0 ? r.bottom <= rect.top + 1 : r.top >= rect.bottom - 1)) return at;
    }
    return pos;
  };

  const lineEdge = (pos: Pos, end: boolean): Pos => {
    const pages = pagesRef.current;
    const doc = docRef.current;
    const rect = pages && caretRect(doc, pages, pos);
    const para = pages?.querySelector<HTMLElement>(`.flow-p[data-path="${CSS.escape(pos.path)}"]`);
    if (!rect || !para) return pos;
    const box = para.getBoundingClientRect();
    const at = posFromPoint(doc, end ? box.right - 1 : box.left + 1, rect.top + rect.height / 2);
    return at && at.path === pos.path ? at : pos;
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const ctrl = e.ctrlKey || e.metaKey;
    // 한글 단축키 Ctrl+N 다음 N(각주) · E(미주). 한글 입력 상태에서도 되게 글자 대신 키 위치로 본다.
    if (chord.current === "n" && !ctrl && !["Control", "Meta", "Shift", "Alt"].includes(e.key)) {
      chord.current = null;
      if (e.code === "KeyN" || e.code === "KeyE") {
        const endnote = e.code === "KeyE";
        return stop(e, () => run((d, s) => insertNote(d, s, endnote)));
      }
    }
    if (composingRef.current || e.nativeEvent.isComposing || e.keyCode === 229) return;
    const ed = editorRef.current;
    const sel = ed.sel;
    const key = e.key;
    if (!["Control", "Meta", "Shift", "Alt"].includes(key) && !(ctrl && key.toLowerCase() === "n")) chord.current = null;
    if (ctrl && !e.altKey) {
      const k = key.toLowerCase();
      if (k === "n") {
        chord.current = "n";
        return stop(e, () => undefined);
      }
      if (k === "s") return stop(e, e.shiftKey ? onSaveAs : onSave);
      if (k === "z" && !e.shiftKey) return stop(e, ed.undo);
      if (k === "y" || (k === "z" && e.shiftKey)) return stop(e, ed.redo);
      if (!sel) return;
      if (k === "a") {
        const { container } = splitPath(sel.focus.path);
        const ps = getParagraphs(docRef.current, container) ?? [];
        return stop(e, () =>
          setSel({ anchor: { path: joinPath(container, 0), offset: 0 }, focus: { path: joinPath(container, ps.length - 1), offset: paragraphLength(ps[ps.length - 1]) } }, false),
        );
      }
      const toggles: Record<string, "bold" | "italic" | "underline"> = { b: "bold", i: "italic", u: "underline" };
      if (toggles[k]) {
        const prop = toggles[k];
        return stop(e, () => {
          if (isCollapsed(sel)) {
            // 커서만 있으면 다음에 칠 글자에 적용
            const now = { ...currentCharStyle(docRef.current, sel), ...ed.pending };
            ed.setPending({ ...ed.pending, [prop]: !now[prop] });
          } else run((d, s) => applyCharStyle(d, s, { [prop]: !currentCharStyle(d, s)?.[prop] }));
        });
      }
      if (key === "Home" || key === "End") {
        const container = String(key === "Home" ? 0 : docRef.current.sections.length - 1);
        const ps = getParagraphs(docRef.current, container) ?? [];
        const target = key === "Home" ? { path: joinPath(container, 0), offset: 0 } : { path: joinPath(container, ps.length - 1), offset: paragraphLength(ps[ps.length - 1]) };
        return stop(e, () => setSel({ anchor: e.shiftKey ? sel.anchor : target, focus: target }));
      }
    }
    if (!sel) return;

    const extend = (to: Pos) => setSel({ anchor: e.shiftKey ? sel.anchor : to, focus: to });
    switch (key) {
      case "ArrowLeft":
      case "ArrowRight": {
        const dir = key === "ArrowLeft" ? -1 : 1;
        goalX.current = null;
        if (!e.shiftKey && !isCollapsed(sel)) {
          const [a, b] = orderPos(sel.anchor, sel.focus, pagesRef.current);
          return stop(e, () => setSel(caret(dir < 0 ? a : b)));
        }
        return stop(e, () => extend(moveH(sel.focus, dir)));
      }
      case "ArrowUp":
      case "ArrowDown":
        return stop(e, () => extend(moveV(sel.focus, key === "ArrowUp" ? -1 : 1)));
      case "Home":
      case "End":
        goalX.current = null;
        return stop(e, () => extend(lineEdge(sel.focus, key === "End")));
      case "Backspace":
        return stop(e, () => run(backspace, "other"));
      case "Delete":
        return stop(e, () => run(deleteForward, "other"));
      case "Enter":
        if (e.shiftKey) return stop(e, () => run(lineBreak));
        if (e.ctrlKey || e.metaKey) return stop(e, () => run(pageBreak));
        // 빈 목록 문단에서 Enter면 목록을 끝낸다
        return stop(e, () => run((d, s) => endListOnEmpty(d, s) ?? enter(d, s)));
      case "Tab":
        // 표 안에서는 다음 · 앞 칸으로 (마지막 칸에서 Tab이면 줄 추가), 밖에서는 탭 글자
        return stop(e, () => {
          // 번호 문단 맨 앞이면 수준을 바꾼다
          const leveled = tabInList(docRef.current, sel, e.shiftKey);
          if (leveled) return run(() => leveled);
          const moved = moveCell(docRef.current, sel, e.shiftKey ? -1 : 1);
          if (moved && moved.doc === docRef.current) setSel(moved.sel);
          else if (moved) run(() => moved);
          else run((d, s) => typeText(d, s, "\t"));
        });
      case "Escape":
        return stop(e, () => setSel(caret(sel.focus)));
    }
  };

  // ───────── 글자 입력 (한글 조합 포함) ─────────
  const onInput = (e: React.FormEvent<HTMLTextAreaElement>) => {
    const native = e.nativeEvent as InputEvent;
    if (composingRef.current || native.isComposing) return;
    const text = e.currentTarget.value;
    e.currentTarget.value = "";
    const pending = editorRef.current.pending;
    if (text) run((d, s) => typeStyled(d, s, text, pending), "type");
  };

  const onCompositionStart = () => {
    composingRef.current = true;
    const sel = editorRef.current.sel;
    // 선택한 글자는 조합을 시작할 때 지운다
    if (sel && !isCollapsed(sel)) run((d, s) => {
      const r = deleteSelection(d, s);
      return { doc: r.doc, sel: caret(r.pos) };
    });
  };
  const onCompositionUpdate = (e: React.CompositionEvent<HTMLTextAreaElement>) => {
    editorRef.current.compose(e.data || null);
  };
  const onCompositionEnd = (e: React.CompositionEvent<HTMLTextAreaElement>) => {
    composingRef.current = false;
    const text = e.data;
    e.currentTarget.value = "";
    editorRef.current.compose(null);
    const pending = editorRef.current.pending;
    if (text) run((d, s) => typeStyled(d, s, text, pending), "type");
  };

  // ───────── 클립보드 ─────────
  const onCopy = (e: React.ClipboardEvent<HTMLTextAreaElement>, cut: boolean) => {
    const sel = editorRef.current.sel;
    e.preventDefault();
    if (!sel || isCollapsed(sel) || copyProtected) return;
    e.clipboardData.setData("text/plain", selectedText(docRef.current, sel));
    if (cut) run((d, s) => {
      const r = deleteSelection(d, s);
      return { doc: r.doc, sel: caret(r.pos) };
    });
  };
  const onPaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    e.preventDefault();
    const text = e.clipboardData.getData("text/plain");
    if (text) run((d, s) => typeText(d, s, text));
  };

  const caretStyle: CSSProperties | undefined = caretBox
    ? { left: caretBox.left, top: caretBox.top, height: Math.max(caretBox.height, 8) }
    : undefined;

  return (
    <div className="flow-editor" aria-hidden={false}>
      {selBoxes.map((b, i) => (
        <div key={i} className="flow-editor__sel" style={{ left: b.left, top: b.top, width: b.width, height: b.height }} />
      ))}
      {caretBox && isCollapsed(view.sel!) && <div key={blinkKey} ref={caretEl} className="flow-editor__caret" style={caretStyle} />}
      {caretBox && !isCollapsed(view.sel!) && <div ref={caretEl} className="flow-editor__anchor" style={caretStyle} />}
      <textarea
        ref={inputRef}
        className="flow-editor__input"
        style={caretStyle ?? { left: 0, top: 0 }}
        aria-label="문서 편집"
        autoComplete="off"
        spellCheck={false}
        onKeyDown={onKeyDown}
        onBlur={() => {
          chord.current = null;
        }}
        onInput={onInput}
        onCompositionStart={onCompositionStart}
        onCompositionUpdate={onCompositionUpdate}
        onCompositionEnd={onCompositionEnd}
        onCopy={(e) => onCopy(e, false)}
        onCut={(e) => onCopy(e, true)}
        onPaste={onPaste}
      />
    </div>
  );
}

function stop(e: React.KeyboardEvent, fn: () => void) {
  e.preventDefault();
  fn();
}

/** 두 위치를 앞 · 뒤 순서로 (문서 순서는 화면 순서를 따른다) */
function orderPos(a: Pos, b: Pos, root: ParentNode | null): [Pos, Pos] {
  if (a.path === b.path) return a.offset <= b.offset ? [a, b] : [b, a];
  const order = root ? paragraphOrder(root) : [];
  const ia = order.indexOf(a.path);
  const ib = order.indexOf(b.path);
  if (ia >= 0 && ib >= 0) return ia <= ib ? [a, b] : [b, a];
  return [a, b];
}

/** 위치가 속한 낱말 (두 번 누르기) */
function wordAt(doc: FlowDocument, pos: Pos): Selection {
  const p = getParagraph(doc, pos.path);
  if (!p) return caret(pos);
  const text = paragraphText(p);
  const isWord = (ch: string) => /[\p{L}\p{N}_]/u.test(ch);
  let a = pos.offset;
  let b = pos.offset;
  if (!isWord(text[a] ?? "") && a > 0 && isWord(text[a - 1])) a--, (b = a + 1);
  while (a > 0 && isWord(text[a - 1])) a--;
  while (b < text.length && isWord(text[b])) b++;
  return { anchor: { path: pos.path, offset: a }, focus: { path: pos.path, offset: b } };
}
