import { ReactNode, useEffect, useRef, useState } from "react";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { Check, FilePlus2, FolderOpen, Loader2, TriangleAlert, X } from "lucide-react";
import { convertDocument, freePath, listDocuments, pickConvertPaths, pickFolder, readDocxDocument, readHwpxDocument, releaseDocument, saveDocxDocument, saveHwpxDocument } from "../../api/document";
import { hwpOrigin, readDocDocument, readHwpAny } from "../../api/legacy";
import { FlowDocument } from "../../types/flow";
import { FlowPdfJob } from "../viewer/flow/FlowViewer";
import PrintSheet, { printableSheets } from "../viewer/sheet/PrintSheet";
import { loadSheetDoc } from "../viewer/sheet/SheetViewer";
import { readDoc } from "../viewer/slide/model";
import SlidePrint from "../viewer/slide/SlidePrint";
import { loadSlides } from "../viewer/slide/SlideViewer";
import { PrintGuard } from "./PrintRoot";
import { CONVERT_EXTENSIONS, ConvertTarget, extOf, kindOf, outputPath, TARGETS, whyNot } from "./targets";

type Status = "wait" | "run" | "done" | "fail";
interface Item {
  path: string;
  status: Status;
  /** 실패한 까닭 · 달라진 점 */
  note?: string;
  out?: string;
}

const nameOf = (path: string) => path.split(/[\\/]/).pop() ?? path;

async function loadFlow(path: string): Promise<FlowDocument> {
  const ext = extOf(path);
  return ext === "hwp" ? readHwpAny(path) : ext === "hwpx" ? readHwpxDocument(path) : ext === "doc" ? readDocDocument(path) : readDocxDocument(path);
}

/** 한글 ↔ Word · HWP ↔ HWPX. 돌려주는 값은 달라진 점 */
async function convertFlow(path: string, target: "docx" | "hwp" | "hwpx", out: string): Promise<string[]> {
  const doc = await loadFlow(path);
  try {
    if (doc.copyProtected) throw new Error("배포용 문서는 다른 형식으로 바꿀 수 없습니다");
    // 옛 형식은 열 때 이미 새 형식으로 바꿔 두었으므로 그대로 쓴다 (DOC → DOCX, 한글 97 → HWPX)
    if (target === "docx" && extOf(path) === "doc") return await saveDocxDocument(doc, out).then(() => []);
    if (target === "hwpx" && hwpOrigin(path)?.hwp3) return await saveHwpxDocument(doc, out).then(() => []);
    return await convertDocument(doc, target, out);
  } finally {
    await releaseDocument(doc);
  }
}

interface Props {
  onClose: () => void;
  /** 창 위에 파일을 끌어다 놓으면 넣을 수 있게 App 이 부른다 */
  onDropTarget: (add: ((paths: string[]) => void) | null) => void;
}

/** 여러 파일을 한 번에 PDF · Word · 한글로 바꾼다. 원본은 그대로 두고 새 파일을 만든다 */
export default function ConvertDialog({ onClose, onDropTarget }: Props) {
  const [items, setItems] = useState<Item[]>([]);
  const [target, setTarget] = useState<ConvertTarget>("pdf");
  const [folder, setFolder] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const stop = useRef(false);
  // 지금 찍고 있는 파일을 그만두게 한다 (멈추기)
  const abort = useRef<(() => void) | null>(null);
  // PDF 로 찍는 중인 문서 (화면 밖에 그린다)
  const [job, setJob] = useState<ReactNode>(null);

  const add = (paths: string[]) =>
    setItems((list) => {
      const have = new Set(list.map((i) => i.path));
      return [...list, ...paths.filter((p) => kindOf(p) && !have.has(p)).map((path): Item => ({ path, status: "wait" }))];
    });
  const addRef = useRef(add);
  addRef.current = running ? () => undefined : add;
  useEffect(() => {
    onDropTarget((paths) => addRef.current(paths));
    return () => onDropTarget(null);
  }, [onDropTarget]);
  useEffect(
    () => () => {
      stop.current = true;
    },
    [],
  );
  // 창이 떠 있는 동안 단축키 (Ctrl+P · Ctrl+S · 글자 입력) 가 뒤의 문서로 가지 않게 막는다. Esc 는 닫기
  const closeRef = useRef<() => void>(() => undefined);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      e.stopPropagation();
      if (e.key === "Escape") closeRef.current();
      else if ((e.ctrlKey || e.metaKey) && !["c", "v", "x", "a"].includes(e.key.toLowerCase())) e.preventDefault();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  const addFolder = async () => {
    const dir = await pickFolder();
    if (dir) add(await listDocuments(dir, CONVERT_EXTENSIONS));
  };

  /** 화면 밖에 그려 PDF 로 쓰고 끝나기를 기다린다 */
  const print = (make: (done: (error?: string) => void) => ReactNode) =>
    new Promise<void>((ok, fail) => {
      const finish = (error?: string) => {
        abort.current = null;
        setJob(null);
        if (error) fail(new Error(error));
        else ok();
      };
      abort.current = () => finish("멈췄습니다");
      setJob(<PrintGuard key={Date.now()} onError={finish}>{make(finish)}</PrintGuard>);
    });

  const toPdf = async (path: string, out: string) => {
    const kind = kindOf(path);
    const key = `${path}\u0000${Date.now()}`;
    if (kind === "flow") {
      const doc = await loadFlow(path);
      return print((done) => <FlowPdfJob key={key} doc={doc} pdfPath={out} onDone={done} />).finally(() => releaseDocument(doc));
    }
    if (kind === "sheet") {
      const ext = extOf(path);
      const wb = await loadSheetDoc(`${ext === "csv" ? "csv" : ext === "xls" ? "xls" : "xlsx"}\u0000${path}`);
      // 찍는 데는 원본이 필요 없다
      await releaseDocument({ source: wb.source });
      const sheets = printableSheets(wb);
      if (!sheets.length) throw new Error("찍을 내용이 없습니다");
      return print((done) => <PrintSheet key={key} wb={wb} sheets={sheets} file={nameOf(path)} path={path} pdfPath={out} onDone={done} />);
    }
    const doc = readDoc(await loadSlides(path, extOf(path) === "ppt"));
    if (!doc.slides.length) throw new Error("슬라이드가 없습니다");
    return print((done) => <SlidePrint key={key} doc={doc} pdfPath={out} onDone={done} />);
  };

  const run = async () => {
    stop.current = false;
    setRunning(true);
    const set = (path: string, patch: Partial<Item>) => setItems((list) => list.map((i) => (i.path === path ? { ...i, ...patch } : i)));
    for (const { path, status } of items) {
      if (stop.current) break;
      if (status === "done") continue;
      const why = whyNot(path, target);
      if (why) {
        set(path, { status: "fail", note: why });
        continue;
      }
      set(path, { status: "run", note: undefined, out: undefined });
      try {
        const out = await freePath(outputPath(path, target, folder));
        const notes = target === "pdf" ? (await toPdf(path, out), []) : await convertFlow(path, target, out);
        set(path, { status: "done", out, note: notes.join(" · ") || undefined });
      } catch (e) {
        set(path, { status: "fail", note: e instanceof Error ? e.message : String(e) });
      }
    }
    setRunning(false);
  };

  const done = items.filter((i) => i.status === "done").length;
  const fail = items.filter((i) => i.status === "fail").length;
  const left = items.length - done;
  const lastOut = [...items].reverse().find((i) => i.out && i.status === "done")?.out;
  const close = () => !running && onClose();
  closeRef.current = close;
  // 형식이나 폴더를 바꾸면 처음부터 다시
  const reset = () => setItems((list) => list.map((i) => ({ path: i.path, status: "wait" })));

  return (
    <div className="dialog-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="dialog convert" role="dialog" aria-label="파일 변환">
        <div className="dialog__head">
          <span>파일 변환</span>
          <button className="dialog__close" aria-label="닫기" onClick={close} disabled={running}>
            <X size={16} />
          </button>
        </div>
        <div className="dialog__body">
          <div className="convert__bar">
            <button className="button button--sm" disabled={running} onClick={async () => add(await pickConvertPaths(CONVERT_EXTENSIONS))}>
              <FilePlus2 size={15} />
              파일 넣기
            </button>
            <button className="button button--sm" disabled={running} onClick={addFolder}>
              <FolderOpen size={15} />
              폴더 넣기
            </button>
            <span className="convert__spacer" />
            {items.length > 0 && (
              <button className="convert__link" disabled={running} onClick={() => setItems([])}>
                모두 빼기
              </button>
            )}
          </div>
          <ul className="convert__list">
            {items.length === 0 && <li className="convert__empty">한글 · Word · Excel · PowerPoint 파일을 넣거나 여기로 끌어다 놓으세요</li>}
            {items.map((i) => {
              const why = i.status === "wait" ? whyNot(i.path, target) : null;
              return (
                <li key={i.path} className={`convert__item is-${why ? "skip" : i.status}`}>
                  <span className="convert__icon">{i.status === "run" ? <Loader2 size={15} className="spin" /> : i.status === "done" ? <Check size={15} /> : i.status === "fail" ? <TriangleAlert size={15} /> : null}</span>
                  <span className="convert__name" title={i.path}>
                    {nameOf(i.path)}
                    {(why || i.note) && <small>{why ?? i.note}</small>}
                  </span>
                  {!running && (
                    <button className="convert__remove" aria-label="목록에서 빼기" title="목록에서 빼기" onClick={() => setItems((list) => list.filter((x) => x.path !== i.path))}>
                      <X size={14} />
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
          <div className="dialog__grid">
            <label className="dialog__field">
              <span>바꿀 형식</span>
              <select value={target} disabled={running} onChange={(e) => (setTarget(e.target.value as ConvertTarget), reset())}>
                {TARGETS.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="dialog__field">
              <span>저장할 곳</span>
              <select
                value={folder === null ? "same" : "pick"}
                disabled={running}
                onChange={async (e) => {
                  const next = e.target.value === "same" ? null : await pickFolder();
                  // 고르다 취소하면 그대로 둔다
                  if (e.target.value !== "same" && !next) return;
                  if (next === folder) return;
                  setFolder(next);
                  reset();
                }}
              >
                <option value="same">원본과 같은 폴더</option>
                {folder && <option value="pick">{folder}</option>}
                <option value="other">{folder ? "다른 폴더 고르기…" : "폴더 고르기…"}</option>
              </select>
            </label>
          </div>
        </div>
        <div className="dialog__foot">
          {(done > 0 || fail > 0) && (
            <span className="convert__sum">
              {done}개 완료{fail ? ` · ${fail}개 실패` : ""}
            </span>
          )}
          {lastOut && !running && (
            <button className="dialog__btn" onClick={() => void revealItemInDir(lastOut)}>
              폴더 열기
            </button>
          )}
          {running ? (
            <button className="dialog__btn" onClick={() => ((stop.current = true), abort.current?.())}>
              멈추기
            </button>
          ) : (
            <button className="dialog__btn" onClick={close}>
              닫기
            </button>
          )}
          <button className="dialog__btn dialog__btn--primary" disabled={running || !left} onClick={run}>
            {running ? "바꾸는 중…" : "바꾸기"}
          </button>
        </div>
      </div>
      {job}
    </div>
  );
}
