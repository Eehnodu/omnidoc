import { CSSProperties, ReactNode, useEffect, useRef, useState } from "react";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { ArrowRight, ArrowRightLeft, Check, FilePlus2, Files, FolderOpen, FolderPlus, Loader2, TriangleAlert, UploadCloud, X } from "lucide-react";
import { convertDocument, freePath, listDocuments, pickConvertPaths, pickFolder, readDocxDocument, readHwpxDocument, releaseDocument, saveDocxDocument, saveHwpxDocument } from "../../api/document";
import { hwpOrigin, readDocDocument, readHwpAny } from "../../api/legacy";
import { FlowDocument } from "../../types/flow";
import { FlowPdfJob } from "../viewer/flow/FlowViewer";
import PrintSheet, { printableSheets } from "../viewer/sheet/PrintSheet";
import { loadSheetDoc } from "../viewer/sheet/SheetViewer";
import { readDoc } from "../viewer/slide/model";
import SlidePrint from "../viewer/slide/SlidePrint";
import { loadSlides } from "../viewer/slide/SlideViewer";
import { exportCsv, exportFlow, exportOutline, exportPdf, mergePdfs } from "./exporters";
import { PrintGuard } from "./PrintRoot";
import { colorOf, CONVERT_EXTENSIONS, ConvertTarget, extOf, kindOf, outputPath, targetOf, TARGETS, targetsFor, whyNot } from "./targets";

type Status = "wait" | "run" | "done" | "fail";
interface Item {
  path: string;
  status: Status;
  /** 실패한 까닭 · 달라진 점 */
  note?: string;
  out?: string;
}

/** 창을 열 때 미리 넣을 것 (시작 화면의 바로 가기 · 끌어다 놓기) */
export interface ConvertStart {
  paths?: string[];
  target?: ConvertTarget;
  /** 열자마자 바꾸기 시작 */
  run?: boolean;
}

const nameOf = (path: string) => path.split(/[\\/]/).pop() ?? path;
const stemOf = (path: string) => nameOf(path).replace(/\.[^.]+$/, "");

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

function Tile({ label, color, dim }: { label: string; color: string; dim?: boolean }) {
  return (
    <span className={`format-tile format-tile--sm cv-tile${dim ? " is-dim" : ""}`} style={{ "--format-color": color } as CSSProperties}>
      {label}
    </span>
  );
}

interface Props {
  start?: ConvertStart;
  onClose: () => void;
  /** 창 위에 파일을 끌어다 놓으면 넣을 수 있게 App 이 부른다 */
  onDropTarget: (add: ((paths: string[]) => void) | null) => void;
}

/** 여러 파일을 한 번에 다른 형식으로 바꾼다. 원본은 그대로 두고 새 파일을 만든다 */
export default function ConvertDialog({ start, onClose, onDropTarget }: Props) {
  const [items, setItems] = useState<Item[]>(() => [...new Set(start?.paths ?? [])].filter((p) => kindOf(p)).map((path) => ({ path, status: "wait" })));
  const [target, setTarget] = useState<ConvertTarget>(() => {
    const able = targetsFor(start?.paths ?? []);
    const want = start?.target ?? "pdf";
    return able.length && !able.includes(want) ? able[0] : want;
  });
  const [folder, setFolder] = useState<string | null>(null);
  // PDF 로 바꿀 때 하나로 묶기
  const [merge, setMerge] = useState(false);
  const [merged, setMerged] = useState<Item | null>(null);
  const [running, setRunning] = useState(false);
  const stop = useRef(false);
  // 지금 찍고 있는 파일을 그만두게 한다 (멈추기)
  const abort = useRef<(() => void) | null>(null);
  // PDF 로 찍는 중인 문서 (화면 밖에 그린다)
  const [job, setJob] = useState<ReactNode>(null);

  const merging = merge && target === "pdf";
  const targetRef = useRef(target);
  targetRef.current = target;

  const add = (paths: string[]) => {
    const fresh = paths.filter((p) => kindOf(p));
    if (!fresh.length) return;
    setItems((list) => {
      const have = new Set(list.map((i) => i.path));
      const next = [...list, ...fresh.filter((p) => !have.has(p)).map((path): Item => ({ path, status: "wait" }))];
      // 고른 형식으로 바꿀 수 있는 파일이 하나도 없으면 맞는 형식으로 옮긴다
      const able = targetsFor(next.map((i) => i.path));
      if (able.length && !able.includes(targetRef.current)) setTarget(able[0]);
      return next;
    });
    setMerged(null);
  };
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
      const wb = await loadSheet(path);
      const sheets = printableSheets(wb);
      if (!sheets.length) throw new Error("찍을 내용이 없습니다");
      return print((done) => <PrintSheet key={key} wb={wb} sheets={sheets} file={nameOf(path)} path={path} pdfPath={out} onDone={done} />);
    }
    const doc = await loadDeck(path);
    return print((done) => <SlidePrint key={key} doc={doc} pdfPath={out} onDone={done} />);
  };
  const loadSheet = async (path: string) => {
    const ext = extOf(path);
    const wb = await loadSheetDoc(`${ext === "csv" ? "csv" : ext === "xls" ? "xls" : "xlsx"}\u0000${path}`);
    // 바꾸는 데는 원본이 필요 없다
    await releaseDocument({ source: wb.source });
    return wb;
  };
  const loadDeck = async (path: string) => {
    const doc = readDoc(await loadSlides(path, extOf(path) === "ppt"));
    if (!doc.slides.length) throw new Error("슬라이드가 없습니다");
    return doc;
  };

  /** 파일 하나 바꾸기. 돌려주는 값: 만든 파일들 · 달라진 점 */
  const convertOne = async (path: string, to: ConvertTarget, out: string): Promise<{ outs: string[]; notes: string[] }> => {
    const kind = kindOf(path);
    if (to === "pdf") return await toPdf(path, out).then(() => ({ outs: [out], notes: [] }));
    if (kind === "pdf") return { outs: await exportPdf(path, to as "docx" | "txt" | "png" | "jpg", out, () => stop.current), notes: [] };
    if (to === "docx" || to === "hwp" || to === "hwpx") return { outs: [out], notes: await convertFlow(path, to, out) };
    if (to === "csv") return { outs: await exportCsv(await loadSheet(path), out), notes: [] };
    if (kind === "slide") return await exportOutline(await loadDeck(path), out).then(() => ({ outs: [out], notes: [] }));
    const doc = await loadFlow(path);
    try {
      return { outs: [out], notes: await exportFlow(doc, to as "txt" | "md" | "html", path, out) };
    } finally {
      await releaseDocument(doc);
    }
  };

  const run = async () => {
    stop.current = false;
    setRunning(true);
    setMerged(null);
    const set = (path: string, patch: Partial<Item>) => setItems((list) => list.map((i) => (i.path === path ? { ...i, ...patch } : i)));
    // 하나로 묶을 PDF 들 (목록 순서대로)
    const parts: string[] = [];
    for (const { path, status, out: before } of items) {
      if (stop.current) break;
      if (status === "done") {
        if (before) parts.push(before);
        continue;
      }
      // 이 형식으로 못 바꾸는 파일은 건너뛴다 (목록에 까닭이 적혀 있다)
      if (whyNot(path, target, merging)) continue;
      // 이미 PDF 인 파일은 묶을 때 그대로 넣는다
      if (kindOf(path) === "pdf" && target === "pdf") {
        parts.push(path);
        set(path, { status: "done", out: path, note: "그대로 넣습니다" });
        continue;
      }
      set(path, { status: "run", note: undefined, out: undefined });
      try {
        const out = await freePath(outputPath(path, target, folder));
        const { outs, notes } = await convertOne(path, target, out);
        if (outs.length > 1) notes.unshift(`${outs.length}개 파일로 저장했습니다`);
        parts.push(outs[0]);
        set(path, { status: "done", out: outs[0], note: notes.join(" · ") || undefined });
      } catch (e) {
        set(path, { status: "fail", note: e instanceof Error ? e.message : String(e) });
      }
    }
    if (merging && !stop.current && parts.length > 1) {
      const name = `${stemOf(parts[0])} 외 ${parts.length - 1}개.pdf`;
      const key = `\u0000${name}`;
      setMerged({ path: key, status: "run" });
      try {
        const out = await freePath(outputPath(parts[0], "pdf", folder).replace(/[^\\/]+$/, name));
        await mergePdfs(parts, out);
        setMerged({ path: out, status: "done", out, note: `${parts.length}개를 이 순서대로 이었습니다` });
      } catch (e) {
        setMerged({ path: key, status: "fail", note: e instanceof Error ? e.message : String(e) });
      }
    }
    setRunning(false);
  };

  // 끌어다 놓아 연 창은 바로 시작한다
  const runRef = useRef(run);
  runRef.current = run;
  useEffect(() => {
    if (!start?.run || !items.length) return;
    const timer = setTimeout(() => void runRef.current(), 0);
    return () => clearTimeout(timer);
    // 처음 한 번만
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const done = items.filter((i) => i.status === "done").length;
  const fail = items.filter((i) => i.status === "fail").length;
  const skip = items.filter((i) => i.status === "wait" && whyNot(i.path, target, merging)).length;
  const left = items.filter((i) => i.status !== "done" && !whyNot(i.path, target, merging)).length;
  const lastOut = merged?.out ?? [...items].reverse().find((i) => i.out && i.status === "done" && i.out !== i.path)?.out;
  const close = () => !running && onClose();
  closeRef.current = close;
  // 형식이나 폴더를 바꾸면 처음부터 다시
  const reset = () => {
    setItems((list) => list.map((i) => ({ path: i.path, status: "wait" })));
    setMerged(null);
  };
  const able = items.length ? targetsFor(items.map((i) => i.path)) : TARGETS.map((t) => t.id);
  const meta = targetOf(target);
  const progress = items.length > skip ? Math.round(((done + fail) / (items.length - skip)) * 100) : 0;

  const row = (i: Item, extra = false) => {
    const why = !extra && i.status === "wait" ? whyNot(i.path, target, merging) : null;
    const state = why ? "skip" : i.status;
    return (
      <li key={i.path} className={`cv-row is-${state}${extra ? " cv-row--merged" : ""}`}>
        {extra ? <Files size={18} className="cv-row__stack" /> : <Tile label={(extOf(i.path) || "?").toUpperCase().slice(0, 4)} color={colorOf(i.path)} />}
        <span className="cv-row__name" title={extra ? i.out : i.path}>
          <b>{extra ? nameOf(i.out ?? i.path.slice(1)) : nameOf(i.path)}</b>
          {(why || i.note) && <small>{why ?? i.note}</small>}
        </span>
        <ArrowRight size={14} className="cv-row__arrow" />
        <Tile label={meta.label} color={meta.color} dim={state === "skip" || state === "fail"} />
        <span className="cv-row__state">
          {state === "run" ? <Loader2 size={16} className="spin" /> : state === "done" ? <Check size={16} /> : state === "fail" ? <TriangleAlert size={16} /> : null}
        </span>
        {!extra && !running && (
          <button className="cv-row__remove" aria-label="목록에서 빼기" title="목록에서 빼기" onClick={() => (setItems((list) => list.filter((x) => x.path !== i.path)), setMerged(null))}>
            <X size={14} />
          </button>
        )}
      </li>
    );
  };

  return (
    <div className="dialog-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="cv" role="dialog" aria-label="파일 변환">
        <header className="cv__head">
          <span className="cv__mark">
            <ArrowRightLeft size={18} />
          </span>
          <div className="cv__title">
            <h2>파일 변환</h2>
            <p>원본은 그대로 두고 새 파일을 만듭니다</p>
          </div>
          <button className="cv__close" aria-label="닫기" onClick={close} disabled={running}>
            <X size={16} />
          </button>
        </header>

        <div className="cv__body">
          <div className="cv__label">바꿀 형식</div>
          <div className="cv__targets" role="radiogroup" aria-label="바꿀 형식">
            {TARGETS.map((t) => (
              <button
                key={t.id}
                role="radio"
                aria-checked={target === t.id}
                className={`cv-chip${target === t.id ? " is-on" : ""}`}
                disabled={running || !able.includes(t.id)}
                title={able.includes(t.id) ? `${t.name} (${t.label}) 형식으로 바꾸기` : "넣은 파일은 이 형식으로 바꿀 수 없습니다"}
                onClick={() => target !== t.id && (setTarget(t.id), reset())}
              >
                <Tile label={t.label} color={t.color} />
                <span>{t.name}</span>
              </button>
            ))}
          </div>

          {items.length === 0 ? (
            <div className="cv__drop">
              <span className="cv__drop-icon">
                <UploadCloud size={26} strokeWidth={1.75} />
              </span>
              <b>파일을 여기로 끌어다 놓으세요</b>
              <span>한글 · Word · Excel · PowerPoint · PDF</span>
              <div className="cv__drop-actions">
                <button className="button button--sm" onClick={async () => add(await pickConvertPaths(CONVERT_EXTENSIONS))}>
                  <FilePlus2 size={15} />
                  파일 넣기
                </button>
                <button className="button button--sm" onClick={addFolder}>
                  <FolderPlus size={15} />
                  폴더 넣기
                </button>
              </div>
            </div>
          ) : (
            <>
              <ul className="cv__list">
                {items.map((i) => row(i))}
                {merged && row(merged, true)}
              </ul>
              <div className="cv__bar">
                <button className="cv__link" disabled={running} onClick={async () => add(await pickConvertPaths(CONVERT_EXTENSIONS))}>
                  <FilePlus2 size={14} />
                  파일 더 넣기
                </button>
                <button className="cv__link" disabled={running} onClick={addFolder}>
                  <FolderPlus size={14} />
                  폴더 넣기
                </button>
                <span className="cv__spacer" />
                <button className="cv__link" disabled={running} onClick={() => (setItems([]), setMerged(null))}>
                  모두 빼기
                </button>
              </div>
            </>
          )}

          <div className="cv__opts">
            <label className="cv__opt">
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
            {target === "pdf" && (
              <label className="cv__check" title="바꾼 PDF 들을 목록 순서대로 이어 한 파일로도 만듭니다. PDF 파일도 함께 넣을 수 있습니다">
                <input type="checkbox" checked={merge} disabled={running} onChange={(e) => (setMerge(e.target.checked), reset())} />
                PDF 하나로 묶기
              </label>
            )}
          </div>
        </div>

        <footer className="cv__foot">
          <div className="cv__status">
            {(running || done > 0 || fail > 0) && (
              <>
                <div className="cv__progress" role="progressbar" aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100}>
                  <i style={{ width: `${progress}%` }} />
                </div>
                <span>
                  {done}개 완료{fail ? ` · ${fail}개 실패` : ""}
                  {running ? ` · ${items.length - skip}개 중` : skip ? ` · ${skip}개 건너뜀` : ""}
                </span>
              </>
            )}
          </div>
          {lastOut && !running && (
            <button className="cv__btn" onClick={() => void revealItemInDir(lastOut)}>
              <FolderOpen size={15} />
              폴더 열기
            </button>
          )}
          {running ? (
            <button className="cv__btn" onClick={() => ((stop.current = true), abort.current?.())}>
              멈추기
            </button>
          ) : (
            <button className="cv__btn" onClick={close}>
              닫기
            </button>
          )}
          <button className="cv__btn cv__btn--go" disabled={running || !left} onClick={run}>
            {running ? (
              <>
                <Loader2 size={15} className="spin" />
                바꾸는 중…
              </>
            ) : (
              <>
                {meta.label} 변환
                <ArrowRight size={15} />
              </>
            )}
          </button>
        </footer>
      </div>
      {job}
    </div>
  );
}
