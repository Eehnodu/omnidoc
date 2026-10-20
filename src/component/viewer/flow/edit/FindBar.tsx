import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronUp, X } from "lucide-react";
import { allParagraphs, findAll, isMatchSelected, matchSelection, nextMatch, replaceAll, replaceOne } from "./find";
import { selectedText } from "./model";
import { Editor } from "./useEditor";

interface Props {
  editor: Editor;
  /** 처음 열 때 바꾸기 칸까지 보일지 (Ctrl+H) */
  replace: boolean;
  readOnly: boolean;
  /** 찾은 곳이 있는 쪽으로 스크롤 (아직 그리지 않은 쪽이면 그리게) */
  reveal: (path: string) => void;
  onClose: () => void;
}

/** 찾기 · 바꾸기 (한컴독스의 [편집] > 찾기/찾아 바꾸기) */
export default function FindBar({ editor, replace: initialReplace, readOnly, reveal, onClose }: Props) {
  const [query, setQuery] = useState(() => {
    // 고른 글이 있으면 그것으로 찾기 시작
    const sel = editor.sel;
    if (!sel || sel.anchor.path !== sel.focus.path || sel.anchor.offset === sel.focus.offset) return "";
    return selectedText(editor.doc, sel);
  });
  const [replacement, setReplacement] = useState("");
  const [showReplace, setShowReplace] = useState(initialReplace && !readOnly);
  const [matchCase, setMatchCase] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [advance, setAdvance] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  // 모두 바꾸기 뒤 버튼이 꺼지면 초점이 막대 밖으로 나가므로 Esc는 창 전체에서 받는다
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) {
        e.preventDefault();
        closeRef.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  useEffect(() => setShowReplace((v) => v || (initialReplace && !readOnly)), [initialReplace, readOnly]);

  const matches = useMemo(() => findAll(editor.doc, query, { matchCase, wholeWord }), [editor.doc, query, matchCase, wholeWord]);
  const order = useMemo(() => Array.from(allParagraphs(editor.doc), (p) => p.path), [editor.doc]);
  const current = matches.findIndex((m) => isMatchSelected(editor.sel, m));

  const go = (dir: 1 | -1) => {
    setMessage(null);
    if (matches.length === 0) return;
    const from = editor.sel ? (dir > 0 ? editor.sel.focus : editor.sel.anchor) : null;
    const start = current >= 0 ? (current + dir + matches.length) % matches.length : nextMatch(matches, order, from, dir);
    const m = matches[start];
    reveal(m.path);
    editor.setSelection(matchSelection(m), true);
  };

  const replaceCurrent = () => {
    if (readOnly) return;
    const m = matches[current];
    if (!m) return go(1);
    editor.apply((d) => replaceOne(d, m, replacement));
    // 바꾼 문서로 다시 그린 뒤 다음 찾은 곳으로 간다 (찾은 곳 목록이 바뀌므로)
    setAdvance((n) => n + 1);
  };

  const goRef = useRef(go);
  goRef.current = go;
  useEffect(() => {
    if (advance > 0) goRef.current(1);
  }, [advance]);

  const replaceEvery = () => {
    if (readOnly || matches.length === 0) return;
    const count = matches.length;
    editor.apply((d, s) => {
      const found = findAll(d, query, { matchCase, wholeWord });
      if (found.length === 0) return { doc: d, sel: s };
      // 커서는 처음 바꾼 곳 뒤로 (짧게 바꾸면 전 커서 위치가 문단 끝을 넘을 수 있다)
      const first = { path: found[0].path, offset: found[0].start + replacement.length };
      return { doc: replaceAll(d, found, replacement).doc, sel: { anchor: first, focus: first } };
    });
    setMessage(`${count}곳을 바꿨어요`);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && (e.target as HTMLElement).dataset.role === "query") {
      e.preventDefault();
      go(e.shiftKey ? -1 : 1);
    } else if (e.key === "Enter" && (e.target as HTMLElement).dataset.role === "replacement") {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) replaceEvery();
      else replaceCurrent();
    }
  };

  const status = message ?? (query ? (matches.length ? `${current >= 0 ? current + 1 : "-"} / ${matches.length}` : "찾는 글이 없어요") : "");

  return (
    <div className="findbar" role="search" onKeyDown={onKeyDown}>
      <div className="findbar__row">
        {!readOnly && (
          <button className="findbar__toggle" title={showReplace ? "바꾸기 숨기기" : "바꾸기 (Ctrl+H)"} onClick={() => setShowReplace((v) => !v)}>
            {showReplace ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </button>
        )}
        <input
          ref={inputRef}
          data-role="query"
          className="findbar__input"
          placeholder="찾을 내용"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setMessage(null);
          }}
        />
        <span className="findbar__status">{status}</span>
        <button className={`findbar__opt${matchCase ? " is-on" : ""}`} title="대소문자 구분" onClick={() => setMatchCase((v) => !v)}>
          Aa
        </button>
        <button className={`findbar__opt${wholeWord ? " is-on" : ""}`} title="온전한 낱말" onClick={() => setWholeWord((v) => !v)}>
          ab|
        </button>
        <button className="findbar__btn" title="이전 (Shift+Enter)" onClick={() => go(-1)} disabled={!matches.length}>
          <ChevronUp size={15} />
        </button>
        <button className="findbar__btn" title="다음 (Enter)" onClick={() => go(1)} disabled={!matches.length}>
          <ChevronDown size={15} />
        </button>
        <button className="findbar__btn" title="닫기 (Esc)" onClick={onClose}>
          <X size={15} />
        </button>
      </div>
      {showReplace && (
        <div className="findbar__row">
          <span className="findbar__toggle-space" />
          <input
            data-role="replacement"
            className="findbar__input"
            placeholder="바꿀 내용"
            value={replacement}
            onChange={(e) => setReplacement(e.target.value)}
          />
          <button className="findbar__text-btn" onClick={replaceCurrent} disabled={!matches.length}>
            바꾸기
          </button>
          <button className="findbar__text-btn" title="Ctrl+Enter" onClick={replaceEvery} disabled={!matches.length}>
            모두 바꾸기
          </button>
        </div>
      )}
    </div>
  );
}
