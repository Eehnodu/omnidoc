/** 스레드 메모 (Microsoft 365 메모): 새 메모 · 답글 · 해결 · 지우기 · 노트를 메모로 변환 */
import { useState } from "react";
import { CommentThread, Sheet, Workbook } from "../../../types/sheet";
import { cellName, updateSheet } from "./model";

const guid = () => {
  const u = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now().toString(16)}-0000-4000-8000-${Math.random().toString(16).slice(2, 14)}`;
  return `{${u.toUpperCase()}}`;
};

/** Excel dT 꼴 (초 둘째 자리까지, 표준시 없이 UTC) */
const now = () => new Date().toISOString().replace(/\.\d+Z$/, ".00").replace("Z", "");

/** 메모를 쓰는 사람 이름 (이 컴퓨터에 기억) */
export function currentUser(): string {
  try {
    return localStorage.getItem("omnidoc.user") || "omnidoc";
  } catch {
    return "omnidoc";
  }
}

export function setCurrentUser(name: string) {
  try {
    localStorage.setItem("omnidoc.user", name);
  } catch {
    /* 기억 못 해도 괜찮다 */
  }
}

/** 사람 목록에 지금 사용자가 없으면 더한다 → 사람 id */
function ensurePerson(wb: Workbook): { wb: Workbook; id: string; name: string } {
  const name = currentUser();
  const found = wb.persons?.find((p) => p.name === name);
  if (found) return { wb, id: found.id, name };
  const id = guid();
  return { wb: { ...wb, persons: [...(wb.persons ?? []), { id, name, userId: name, providerId: "None" }], personsEdited: true }, id, name };
}

export const threadAt = (sheet: Sheet, r: number, c: number) => sheet.threads?.find((t) => t.row === r && t.col === c);

const touch = (wb: Workbook, s: number, fn: (list: CommentThread[]) => CommentThread[]) => updateSheet(wb, s, (sh) => ({ ...sh, threads: fn(sh.threads ?? []), threadsEdited: true, dirty: true }));

export function addThread(wb: Workbook, s: number, r: number, c: number, text: string): Workbook {
  const p = ensurePerson(wb);
  const id = guid();
  return touch(p.wb, s, (list) => [...list.filter((t) => !(t.row === r && t.col === c)), { row: r, col: c, id, comments: [{ id, personId: p.id, author: p.name, date: now(), text }] }]);
}

export function replyThread(wb: Workbook, s: number, threadId: string, text: string): Workbook {
  const p = ensurePerson(wb);
  return touch(p.wb, s, (list) => list.map((t) => (t.id === threadId ? { ...t, done: false, comments: [...t.comments, { id: guid(), personId: p.id, author: p.name, date: now(), text }] } : t)));
}

export function resolveThread(wb: Workbook, s: number, threadId: string, done: boolean): Workbook {
  return touch(wb, s, (list) => list.map((t) => (t.id === threadId ? { ...t, done } : t)));
}

export function deleteThread(wb: Workbook, s: number, threadId: string): Workbook {
  return touch(wb, s, (list) => list.filter((t) => t.id !== threadId));
}

/** 답글 하나 고치기 · 지우기 (첫 메모를 지우면 스레드 전체) */
export function editComment(wb: Workbook, s: number, threadId: string, commentId: string, text: string | null): Workbook {
  if (text === null && threadId === commentId) return deleteThread(wb, s, threadId);
  return touch(wb, s, (list) => list.map((t) => (t.id === threadId ? { ...t, comments: text === null ? t.comments.filter((c) => c.id !== commentId) : t.comments.map((c) => (c.id === commentId ? { ...c, text } : c)) } : t)));
}

/** 검토 › 노트 › 메모로 변환 */
export function notesToThreads(wb: Workbook, s: number): Workbook {
  const sheet = wb.sheets[s];
  if (!sheet.notes?.length) return wb;
  let book = wb;
  for (const n of sheet.notes) book = addThread(book, s, n.row, n.col, n.text);
  return updateSheet(book, s, (sh) => ({ ...sh, notes: [], notesEdited: true }));
}

const when = (d: string) => {
  const t = Date.parse(d.endsWith("Z") || /[+-]\d\d:?\d\d$/.test(d) ? d : `${d}Z`);
  return Number.isNaN(t) ? "" : new Date(t).toLocaleString("ko-KR", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
};

/** 검토 › 메모 표시: 시트의 스레드들 (답글 · 해결 · 지우기) */
export function CommentsPane({ sheet, focus, onAdd, onReply, onResolve, onDelete, onEdit, onGo, onClose }: { sheet: Sheet; focus: { r: number; c: number }; onAdd: (text: string) => void; onReply: (id: string, text: string) => void; onResolve: (id: string, done: boolean) => void; onDelete: (id: string) => void; onEdit: (threadId: string, commentId: string, text: string | null) => void; onGo: (t: CommentThread) => void; onClose: () => void }) {
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [editing, setEditing] = useState<{ t: string; c: string; text: string } | null>(null);
  const [user, setUser] = useState(currentUser());
  const here = threadAt(sheet, focus.r, focus.c);
  const list = [...(sheet.threads ?? [])].sort((a, b) => a.row - b.row || a.col - b.col);
  return (
    <aside className="pivot-panel sheet-comments" aria-label="메모">
      <div className="pivot-panel__head">
        <b>메모</b>
        <button onClick={onClose} aria-label="닫기">
          ×
        </button>
      </div>
      <label className="sheet-comments__user">
        내 이름
        <input value={user} onChange={(e) => setUser(e.target.value)} onBlur={() => setCurrentUser(user.trim() || "omnidoc")} />
      </label>
      {!here && (
        <div className="sheet-comments__card is-new">
          <b>{cellName(focus.r, focus.c)} 새 메모</b>
          <textarea rows={3} placeholder="대화를 시작하세요" value={draft.__new ?? ""} onChange={(e) => setDraft({ ...draft, __new: e.target.value })} />
          <button className="is-primary" disabled={!draft.__new?.trim()} onClick={() => (onAdd(draft.__new.trim()), setDraft({ ...draft, __new: "" }))}>
            게시
          </button>
        </div>
      )}
      {list.map((t) => (
        <div key={t.id} className={`sheet-comments__card${t.done ? " is-done" : ""}${here?.id === t.id ? " is-on" : ""}`} onClick={() => onGo(t)}>
          <div className="sheet-comments__head">
            <b>{cellName(t.row, t.col)}</b>
            {t.done && <span className="sheet-comments__done">해결됨</span>}
            <span className="sheet-dialog__spacer" />
            <button onClick={(e) => (e.stopPropagation(), onResolve(t.id, !t.done))}>{t.done ? "스레드 다시 열기" : "스레드 해결"}</button>
            <button onClick={(e) => (e.stopPropagation(), window.confirm("이 스레드를 삭제할까요?") && onDelete(t.id))}>삭제</button>
          </div>
          {t.comments.map((c) => (
            <div key={c.id} className="sheet-comments__item">
              <div className="sheet-comments__meta">
                <b>{c.author || "작성자"}</b> <span>{when(c.date)}</span>
                <span className="sheet-dialog__spacer" />
                <button onClick={(e) => (e.stopPropagation(), setEditing({ t: t.id, c: c.id, text: c.text }))}>편집</button>
                <button onClick={(e) => (e.stopPropagation(), onEdit(t.id, c.id, null))}>지우기</button>
              </div>
              {editing?.c === c.id ? (
                <div onClick={(e) => e.stopPropagation()}>
                  <textarea rows={2} value={editing.text} onChange={(e) => setEditing({ ...editing, text: e.target.value })} />
                  <button onClick={() => (onEdit(t.id, c.id, editing.text), setEditing(null))}>저장</button>
                  <button onClick={() => setEditing(null)}>취소</button>
                </div>
              ) : (
                <p>{c.text}</p>
              )}
            </div>
          ))}
          {!t.done && (
            <div className="sheet-comments__reply" onClick={(e) => e.stopPropagation()}>
              <textarea rows={1} placeholder="회신" value={draft[t.id] ?? ""} onChange={(e) => setDraft({ ...draft, [t.id]: e.target.value })} />
              <button disabled={!draft[t.id]?.trim()} onClick={() => (onReply(t.id, draft[t.id].trim()), setDraft({ ...draft, [t.id]: "" }))}>
                회신
              </button>
            </div>
          )}
        </div>
      ))}
      {!list.length && here === undefined && <span className="sheet-dialog__hint">이 시트에는 메모가 없습니다.</span>}
    </aside>
  );
}
