/** PDF 왼쪽 창: 쪽 (썸네일 · 쪽 구성) · 책갈피 · 주석 · 첨부 파일 · 레이어 · 서명 */
import { memo, useEffect, useMemo, useRef, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { ChevronDown, ChevronRight, CopyPlus, FilePlus2, MessageSquare, Plus, RotateCcw, RotateCw, Trash2, ArrowUp, ArrowDown, IndentIncrease, IndentDecrease, Save, Paperclip, Eye, EyeOff, ShieldCheck, ShieldAlert } from "lucide-react";
import { NewAnnot, SignatureInfo } from "../../../types/pdf";
import { Edits, Keyed, OutlineNode, PageEntry, uid } from "./model";
import { Existing } from "./PdfPage";
import { renderPage } from "./pdfjs";

// ───── 썸네일 ─────

const Thumb = memo(function Thumb({ entry, doc, width }: { entry: PageEntry; doc: PDFDocumentProxy | null; width: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const holder = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const el = holder.current;
    if (!el) return;
    const io = new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && setSeen(true), { rootMargin: "300px" });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  useEffect(() => {
    if (!seen || !doc || entry.src < 0) return;
    let alive = true;
    doc.getPage(entry.index + 1).then(async (p) => {
      if (!alive || !ref.current) return;
      const base = p.getViewport({ scale: 1 });
      const s = width / Math.max(base.width, base.height);
      await renderPage(p, ref.current, s * 1.5, (p.rotate + entry.rotate) % 360);
      if (ref.current) {
        ref.current.style.width = "";
        ref.current.style.height = "";
      }
    });
    return () => {
      alive = false;
    };
  }, [seen, doc, entry.src, entry.index, entry.rotate, width]);
  const blankRatio = entry.size ? (entry.rotate % 180 === 0 ? entry.size[1] / entry.size[0] : entry.size[0] / entry.size[1]) : 1.414;
  return (
    <div ref={holder} className="pdf-thumb__img" style={{ width, minHeight: entry.src < 0 ? width * blankRatio : undefined }}>
      {entry.src < 0 ? <div className="pdf-thumb__blank" style={{ height: Math.min(width * 1.6, width * blankRatio) }} /> : <canvas ref={ref} />}
    </div>
  );
});

export function PagesPanel({
  pages,
  docFor,
  current,
  selected,
  big,
  labels,
  onSelect,
  onGo,
  onMove,
  onRotate,
  onDelete,
  onDuplicate,
  onInsertBlank,
  onInsertFile,
}: {
  pages: PageEntry[];
  docFor: (e: PageEntry) => PDFDocumentProxy | null;
  current: number;
  selected: Set<string>;
  big: boolean;
  labels: string[];
  onSelect: (keys: Set<string>) => void;
  onGo: (i: number) => void;
  onMove: (keys: string[], to: number) => void;
  onRotate: (keys: string[], deg: number) => void;
  onDelete: (keys: string[]) => void;
  onDuplicate: (keys: string[]) => void;
  onInsertBlank: (at: number) => void;
  onInsertFile: (at: number) => void;
}) {
  const [dragOver, setDragOver] = useState<number | null>(null);
  const anchor = useRef<number>(current);
  const width = big ? 150 : 110;
  const keys = (k: string) => (selected.has(k) ? [...selected] : [k]);
  const click = (e: React.MouseEvent, i: number, key: string) => {
    if (e.shiftKey) {
      const [a, b] = [Math.min(anchor.current, i), Math.max(anchor.current, i)];
      onSelect(new Set(pages.slice(a, b + 1).map((p) => p.key)));
    } else if (e.ctrlKey || e.metaKey) {
      const s = new Set(selected);
      if (s.has(key)) s.delete(key);
      else s.add(key);
      onSelect(s);
      anchor.current = i;
    } else {
      onSelect(new Set([key]));
      anchor.current = i;
      onGo(i);
    }
  };
  return (
    <div className={`pdf-thumbs${big ? " is-big" : ""}`} onKeyDown={(e) => {
      if (e.key === "Delete" && selected.size) {
        e.preventDefault();
        onDelete([...selected]);
      }
    }} tabIndex={0}>
      {pages.map((p, i) => (
        <div
          key={p.key}
          className={`pdf-thumb${i === current ? " is-current" : ""}${selected.has(p.key) ? " is-selected" : ""}${dragOver === i ? " is-drop" : ""}`}
          draggable
          onDragStart={(e) => {
            e.dataTransfer.setData("text/omnidoc-pages", JSON.stringify(keys(p.key)));
            e.dataTransfer.effectAllowed = "move";
          }}
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(i);
          }}
          onDragLeave={() => setDragOver(null)}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(null);
            const raw = e.dataTransfer.getData("text/omnidoc-pages");
            if (raw) onMove(JSON.parse(raw), i);
          }}
          onClick={(e) => click(e, i, p.key)}
          onDoubleClick={() => onGo(i)}
        >
          <Thumb entry={p} doc={docFor(p)} width={width} />
          <span className="pdf-thumb__num">{labels[i] || i + 1}</span>
          <div className="pdf-thumb__tools" onClick={(e) => e.stopPropagation()}>
            <button title="왼쪽으로 돌리기" onClick={() => onRotate(keys(p.key), -90)}>
              <RotateCcw size={13} />
            </button>
            <button title="오른쪽으로 돌리기" onClick={() => onRotate(keys(p.key), 90)}>
              <RotateCw size={13} />
            </button>
            <button title="복제" onClick={() => onDuplicate(keys(p.key))}>
              <CopyPlus size={13} />
            </button>
            <button title="뒤에 빈 쪽" onClick={() => onInsertBlank(i + 1)}>
              <Plus size={13} />
            </button>
            <button title="뒤에 파일 넣기" onClick={() => onInsertFile(i + 1)}>
              <FilePlus2 size={13} />
            </button>
            <button title="지우기" onClick={() => onDelete(keys(p.key))}>
              <Trash2 size={13} />
            </button>
          </div>
        </div>
      ))}
      <div
        className={`pdf-thumb pdf-thumb--end${dragOver === pages.length ? " is-drop" : ""}`}
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(pages.length);
        }}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(null);
          const raw = e.dataTransfer.getData("text/omnidoc-pages");
          if (raw) onMove(JSON.parse(raw), pages.length);
        }}
      />
    </div>
  );
}

// ───── 책갈피 ─────

function mapTree(nodes: OutlineNode[], f: (n: OutlineNode, siblings: OutlineNode[], i: number) => OutlineNode[] | null): OutlineNode[] {
  const out: OutlineNode[] = [];
  nodes.forEach((n, i) => {
    const r = f(n, nodes, i);
    if (r) out.push(...r);
    else out.push({ ...n, children: mapTree(n.children, f) });
  });
  return out;
}

function findPath(nodes: OutlineNode[], id: string, path: number[] = []): number[] | null {
  for (let i = 0; i < nodes.length; i++) {
    if (nodes[i].uid === id) return [...path, i];
    const r = findPath(nodes[i].children, id, [...path, i]);
    if (r) return r;
  }
  return null;
}

function getAt(nodes: OutlineNode[], path: number[]): OutlineNode {
  const n = nodes[path[0]];
  return path.length === 1 ? n : getAt(n.children, path.slice(1));
}

function removeAt(nodes: OutlineNode[], path: number[]): [OutlineNode[], OutlineNode] {
  const copy = nodes.map((n) => ({ ...n }));
  if (path.length === 1) {
    const [x] = copy.splice(path[0], 1);
    return [copy, x];
  }
  const [rest, x] = removeAt(copy[path[0]].children, path.slice(1));
  copy[path[0]] = { ...copy[path[0]], children: rest };
  return [copy, x];
}

function insertAt(nodes: OutlineNode[], path: number[], node: OutlineNode): OutlineNode[] {
  const copy = nodes.map((n) => ({ ...n }));
  if (path.length === 1) {
    copy.splice(path[0], 0, node);
    return copy;
  }
  copy[path[0]] = { ...copy[path[0]], children: insertAt(copy[path[0]].children, path.slice(1), node) };
  return copy;
}

export function OutlinePanel({ nodes, pageIndex, current, onGo, onChange }: { nodes: OutlineNode[]; pageIndex: Map<string, number>; current: { key: string; top?: number }; onGo: (n: OutlineNode) => void; onChange: (n: OutlineNode[]) => void }) {
  const [sel, setSel] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [open, setOpen] = useState<Set<string>>(() => new Set(collectOpen(nodes)));
  const add = () => {
    const node: OutlineNode = { uid: uid("o"), title: "새 책갈피", pageKey: current.key, top: current.top, children: [] };
    const path = sel ? findPath(nodes, sel) : null;
    const at = path ? [...path.slice(0, -1), path[path.length - 1] + 1] : [nodes.length];
    onChange(insertAt(nodes, at, node));
    setSel(node.uid);
    setEditing(node.uid);
  };
  const del = () => sel && onChange(mapTree(nodes, (n) => (n.uid === sel ? [] : null)));
  const move = (d: -1 | 1) => {
    if (!sel) return;
    const path = findPath(nodes, sel);
    if (!path) return;
    const last = path[path.length - 1] + d;
    if (last < 0) return;
    const [rest, x] = removeAt(nodes, path);
    onChange(insertAt(rest, [...path.slice(0, -1), last], x));
  };
  const indent = (d: -1 | 1) => {
    if (!sel) return;
    const path = findPath(nodes, sel);
    if (!path) return;
    const i = path[path.length - 1];
    if (d === 1) {
      if (i === 0) return;
      const [rest, x] = removeAt(nodes, path);
      const prevPath = [...path.slice(0, -1), i - 1];
      const prev = getAt(rest, prevPath);
      onChange(insertAt(rest, [...prevPath, prev.children.length], x));
      setOpen(new Set([...open, prev.uid]));
    } else {
      if (path.length < 2) return;
      const [rest, x] = removeAt(nodes, path);
      const parentPath = path.slice(0, -1);
      onChange(insertAt(rest, [...parentPath.slice(0, -1), parentPath[parentPath.length - 1] + 1], x));
    }
  };
  const rename = (id: string, title: string) => {
    onChange(mapTree(nodes, (n) => (n.uid === id ? [{ ...n, title }] : null)));
    setEditing(null);
  };
  const setDest = () => sel && onChange(mapTree(nodes, (n) => (n.uid === sel ? [{ ...n, pageKey: current.key, top: current.top, uri: undefined }] : null)));
  const render = (list: OutlineNode[], depth: number) =>
    list.map((n) => (
      <div key={n.uid}>
        <div className={`pdf-outline__row${sel === n.uid ? " is-selected" : ""}`} style={{ paddingLeft: 4 + depth * 14, color: n.color ? `rgb(${n.color.map((c) => c * 255).join(",")})` : undefined, fontWeight: n.bold ? 700 : undefined, fontStyle: n.italic ? "italic" : undefined }} onClick={() => {
          setSel(n.uid);
          onGo(n);
        }} onDoubleClick={() => setEditing(n.uid)}>
          {n.children.length ? (
            <span className="pdf-outline__tw" onClick={(e) => {
              e.stopPropagation();
              const s = new Set(open);
              if (s.has(n.uid)) s.delete(n.uid);
              else s.add(n.uid);
              setOpen(s);
            }}>
              {open.has(n.uid) ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            </span>
          ) : (
            <span className="pdf-outline__tw" />
          )}
          {editing === n.uid ? (
            <input autoFocus defaultValue={n.title} onBlur={(e) => rename(n.uid, e.target.value)} onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Enter") rename(n.uid, (e.target as HTMLInputElement).value);
              if (e.key === "Escape") setEditing(null);
            }} />
          ) : (
            <span className="pdf-outline__title" title={n.pageKey !== undefined && pageIndex.has(n.pageKey) ? `${pageIndex.get(n.pageKey)! + 1}쪽` : n.uri}>
              {n.title}
            </span>
          )}
        </div>
        {open.has(n.uid) && render(n.children, depth + 1)}
      </div>
    ));
  return (
    <div className="pdf-panel">
      <div className="pdf-panel__tools">
        <button title="책갈피 더하기 (지금 쪽)" onClick={add}>
          <Plus size={14} />
        </button>
        <button title="지우기" onClick={del} disabled={!sel}>
          <Trash2 size={14} />
        </button>
        <button title="위로" onClick={() => move(-1)} disabled={!sel}>
          <ArrowUp size={14} />
        </button>
        <button title="아래로" onClick={() => move(1)} disabled={!sel}>
          <ArrowDown size={14} />
        </button>
        <button title="안으로" onClick={() => indent(1)} disabled={!sel}>
          <IndentIncrease size={14} />
        </button>
        <button title="밖으로" onClick={() => indent(-1)} disabled={!sel}>
          <IndentDecrease size={14} />
        </button>
        <button title="지금 보는 곳으로 대상 바꾸기" onClick={setDest} disabled={!sel}>
          대상
        </button>
      </div>
      <div className="pdf-outline">
        {!nodes.length && <span className="pdf-panel__empty">책갈피가 없습니다. + 로 지금 쪽에 책갈피를 만듭니다.</span>}
        {render(nodes, 0)}
      </div>
    </div>
  );
}

function collectOpen(nodes: OutlineNode[]): string[] {
  return nodes.flatMap((n) => [...(n.open ? [n.uid] : []), ...collectOpen(n.children)]);
}

// ───── 주석 목록 ─────

const KIND_LABEL: Record<string, string> = {
  highlight: "형광펜",
  underline: "밑줄",
  strikeout: "취소선",
  squiggly: "물결선",
  note: "메모",
  freetext: "글상자",
  ink: "펜",
  line: "선",
  square: "사각형",
  circle: "타원",
  polygon: "다각형",
  polyline: "꺾은선",
  stamp: "도장",
  caret: "삽입 표시",
  link: "링크",
  redact: "가리기 표시",
  Highlight: "형광펜",
  Underline: "밑줄",
  StrikeOut: "취소선",
  Squiggly: "물결선",
  Text: "메모",
  FreeText: "글상자",
  Ink: "펜",
  Line: "선",
  Square: "사각형",
  Circle: "타원",
  Polygon: "다각형",
  PolyLine: "꺾은선",
  Stamp: "도장",
  Caret: "삽입 표시",
  FileAttachment: "첨부 파일",
  Sound: "소리",
  Redact: "가리기 표시",
};

const STATES: [string, string][] = [
  ["", "상태 없음"],
  ["Accepted", "승인"],
  ["Rejected", "거부"],
  ["Cancelled", "취소"],
  ["Completed", "완료"],
];

export interface CommentRow {
  key: string;
  page: number;
  pageKey: string;
  kind: string;
  author: string;
  date: string;
  contents: string;
  state?: string;
  irt?: string;
  isNew: boolean;
}

export function commentRows(edits: Edits, existing: Map<number, Existing[]>, pages: PageEntry[]): CommentRow[] {
  const rows: CommentRow[] = [];
  pages.forEach((p, i) => {
    if (p.src === 0) {
      for (const x of existing.get(p.index) ?? []) {
        if (x.isWidget || x.subtype === "Link" || x.subtype === "Popup") continue;
        const ch = edits.changes[x.key];
        if (ch?.delete) continue;
        rows.push({ key: x.key, page: i, pageKey: p.key, kind: x.subtype, author: ch?.author ?? ch?.replace?.author ?? x.author, date: x.date, contents: ch?.contents ?? ch?.replace?.contents ?? x.contents, state: ch?.state ?? x.state, irt: x.irt, isNew: false });
      }
    }
    for (const a of edits.annots.filter((a) => a.pageKey === p.key)) {
      if (a.kind === "link") continue;
      rows.push({ key: a.uid, page: i, pageKey: p.key, kind: a.kind, author: a.author ?? "", date: "", contents: a.contents ?? "", state: a.state, irt: a.irt, isNew: true });
    }
  });
  return rows;
}

export function CommentsPanel({ rows, selected, onGo, onEdit, onReply, onDelete, onState }: { rows: CommentRow[]; selected: string | null; onGo: (r: CommentRow) => void; onEdit: (r: CommentRow, text: string) => void; onReply: (r: CommentRow, text: string) => void; onDelete: (r: CommentRow) => void; onState: (r: CommentRow, s: string) => void }) {
  const [q, setQ] = useState("");
  const [kind, setKind] = useState("");
  const [replying, setReplying] = useState<string | null>(null);
  const top = rows.filter((r) => !r.irt || !rows.some((x) => x.key.split(":")[0] === r.irt || x.key === r.irt));
  const replies = (r: CommentRow) => rows.filter((x) => x.irt && (x.irt === r.key.split(":")[0] || x.irt === r.key));
  const shown = top.filter((r) => (!kind || (KIND_LABEL[r.kind] ?? r.kind) === kind) && (!q || `${r.contents} ${r.author}`.toLowerCase().includes(q.toLowerCase())));
  const kinds = useMemo(() => [...new Set(rows.map((r) => KIND_LABEL[r.kind] ?? r.kind))], [rows]);
  return (
    <div className="pdf-panel">
      <div className="pdf-panel__tools">
        <input placeholder="주석 찾기" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.stopPropagation()} />
        <select value={kind} onChange={(e) => setKind(e.target.value)}>
          <option value="">모든 종류</option>
          {kinds.map((k) => (
            <option key={k}>{k}</option>
          ))}
        </select>
      </div>
      <div className="pdf-comments">
        {!shown.length && <span className="pdf-panel__empty">주석이 없습니다.</span>}
        {shown.map((r) => (
          <div key={r.key} className={`pdf-comment${selected === r.key ? " is-selected" : ""}`} onClick={() => onGo(r)}>
            <div className="pdf-comment__head">
              <MessageSquare size={12} />
              <b>{KIND_LABEL[r.kind] ?? r.kind}</b>
              <span>{r.page + 1}쪽</span>
              <span className="pdf-comment__author">{r.author}</span>
              <span className="pdf-comment__date">{fmtPdfDate(r.date)}</span>
            </div>
            <Editable value={r.contents} onSave={(t) => onEdit(r, t)} />
            {replies(r).map((x) => (
              <div key={x.key} className="pdf-comment__reply">
                <span className="pdf-comment__author">{x.author || "답글"}</span>
                <Editable value={x.contents} onSave={(t) => onEdit(x, t)} />
                <button className="pdf-link" onClick={(e) => (e.stopPropagation(), onDelete(x))}>
                  지우기
                </button>
              </div>
            ))}
            <div className="pdf-comment__actions" onClick={(e) => e.stopPropagation()}>
              <button className="pdf-link" onClick={() => setReplying(replying === r.key ? null : r.key)}>
                답글
              </button>
              <select value={r.state ?? ""} onChange={(e) => onState(r, e.target.value)}>
                {STATES.map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </select>
              <button className="pdf-link" onClick={() => onDelete(r)}>
                지우기
              </button>
            </div>
            {replying === r.key && (
              <ReplyBox
                onSend={(t) => {
                  onReply(r, t);
                  setReplying(null);
                }}
              />
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

function Editable({ value, onSave }: { value: string; onSave: (t: string) => void }) {
  const [edit, setEdit] = useState(false);
  const [t, setT] = useState(value);
  useEffect(() => setT(value), [value]);
  if (!edit)
    return (
      <div className="pdf-comment__text" onDoubleClick={(e) => (e.stopPropagation(), setEdit(true))} title="두 번 눌러 고치기">
        {value || <i>(내용 없음 — 두 번 눌러 쓰기)</i>}
      </div>
    );
  return (
    <textarea
      autoFocus
      className="pdf-comment__edit"
      value={t}
      onClick={(e) => e.stopPropagation()}
      onChange={(e) => setT(e.target.value)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter" && e.ctrlKey) {
          onSave(t);
          setEdit(false);
        }
        if (e.key === "Escape") setEdit(false);
      }}
      onBlur={() => {
        if (t !== value) onSave(t);
        setEdit(false);
      }}
    />
  );
}

function ReplyBox({ onSend }: { onSend: (t: string) => void }) {
  const [t, setT] = useState("");
  return (
    <div className="pdf-comment__replybox" onClick={(e) => e.stopPropagation()}>
      <textarea autoFocus value={t} onChange={(e) => setT(e.target.value)} onKeyDown={(e) => e.stopPropagation()} placeholder="답글" />
      <button disabled={!t.trim()} onClick={() => onSend(t)}>
        보내기
      </button>
    </div>
  );
}

export function fmtPdfDate(d: string): string {
  const m = /D:(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?/.exec(d ?? "");
  if (!m) return d ?? "";
  return `${m[1]}-${m[2] ?? "01"}-${m[3] ?? "01"}${m[4] ? ` ${m[4]}:${m[5] ?? "00"}` : ""}`;
}

// ───── 첨부 파일 ─────

export interface AttachmentRow {
  name: string;
  size: number;
  description: string;
  content?: Uint8Array;
  added?: boolean;
}

export function AttachmentsPanel({ rows, onAdd, onSave, onRemove }: { rows: AttachmentRow[]; onAdd: () => void; onSave: (r: AttachmentRow) => void; onRemove: (r: AttachmentRow) => void }) {
  return (
    <div className="pdf-panel">
      <div className="pdf-panel__tools">
        <button onClick={onAdd} title="파일 첨부">
          <Paperclip size={14} /> 첨부
        </button>
      </div>
      <div className="pdf-comments">
        {!rows.length && <span className="pdf-panel__empty">첨부 파일이 없습니다.</span>}
        {rows.map((r) => (
          <div key={r.name} className="pdf-comment">
            <div className="pdf-comment__head">
              <Paperclip size={12} />
              <b>{r.name}</b>
              <span>{r.size ? `${(r.size / 1024).toFixed(1)} KB` : r.added ? "(저장하면 넣음)" : ""}</span>
            </div>
            {r.description && <div className="pdf-comment__text">{r.description}</div>}
            <div className="pdf-comment__actions">
              {r.content && (
                <button className="pdf-link" onClick={() => onSave(r)}>
                  <Save size={12} /> 저장
                </button>
              )}
              <button className="pdf-link" onClick={() => onRemove(r)}>
                지우기
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ───── 레이어 ─────

export function LayersPanel({ groups, onToggle }: { groups: { id: string; name: string; visible: boolean }[]; onToggle: (id: string, v: boolean) => void }) {
  return (
    <div className="pdf-panel">
      <div className="pdf-comments">
        {!groups.length && <span className="pdf-panel__empty">레이어가 없습니다.</span>}
        {groups.map((g) => (
          <label key={g.id} className="pdf-layer">
            <button onClick={() => onToggle(g.id, !g.visible)} title={g.visible ? "숨기기" : "보이기"}>
              {g.visible ? <Eye size={14} /> : <EyeOff size={14} />}
            </button>
            {g.name}
          </label>
        ))}
      </div>
    </div>
  );
}

// ───── 서명 ─────

export function SignaturesPanel({ list, onGo }: { list: SignatureInfo[]; onGo: (page: number) => void }) {
  return (
    <div className="pdf-panel">
      <div className="pdf-comments">
        {!list.length && <span className="pdf-panel__empty">전자 서명이 없습니다.</span>}
        {list.map((s, i) => (
          <div key={i} className="pdf-comment" onClick={() => s.page != null && onGo(s.page)}>
            <div className="pdf-comment__head">
              {s.coversWhole ? <ShieldCheck size={14} color="#1a7f37" /> : <ShieldAlert size={14} color="#b26b00" />}
              <b>{s.name || s.field || "서명"}</b>
            </div>
            <div className="pdf-comment__text">
              {s.date && <div>날짜: {fmtPdfDate(s.date)}</div>}
              {s.reason && <div>이유: {s.reason}</div>}
              {s.location && <div>위치: {s.location}</div>}
              {s.filter && <div>방식: {s.filter}</div>}
              <div>{s.coversWhole ? "서명한 뒤로 문서가 바뀌지 않았습니다." : "서명한 뒤에 문서에 더한 내용이 있습니다 (주석 · 양식 채우기 등)."}</div>
              <div className="pdf-panel__empty">인증서 신뢰 확인은 Acrobat 등 서명 확인 프로그램에서 합니다.</div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export type { Keyed, NewAnnot };

// ───── 문서 비교 ─────

export function ComparePanel({ name, changes, onGo, onClose }: { name: string; changes: import("./compare").Change[]; onGo: (c: import("./compare").Change) => void; onClose: () => void }) {
  const adds = changes.filter((c) => c.kind === "add").length;
  const dels = changes.length - adds;
  return (
    <div className="pdf-panel">
      <div className="pdf-panel__tools">
        <span className="pdf-compare__sum">
          '{name}' 과 비교: <b className="is-add">+{adds}</b> <b className="is-del">-{dels}</b>
        </span>
        <button onClick={onClose}>닫기</button>
      </div>
      <div className="pdf-comments">
        {!changes.length && <span className="pdf-panel__empty">글자가 바뀐 곳이 없습니다.</span>}
        {changes.map((c, i) => (
          <div key={i} className={`pdf-compare__row is-${c.kind}`} onClick={() => onGo(c)}>
            <span className="pdf-compare__page">{c.page + 1}쪽</span>
            <span>{c.kind === "add" ? "+ " : "- "}{c.text}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
