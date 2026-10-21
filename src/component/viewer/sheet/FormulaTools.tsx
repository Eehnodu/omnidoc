/** 수식 탭 도구: 이름 정의 · 선택 영역에서 만들기 · 수식 계산 · 조사식 창 · 오류 검사 · 반복 계산 */
import { useMemo, useState } from "react";
import { DefinedName, Range, Workbook } from "../../../types/sheet";
import { Dialog } from "./DataDialogs";
import { Calc, cellName, getCell, rangeName } from "./model";
import { evalStep, IssueKind, ISSUE_LABEL, nextStep, printNode } from "./audit";
import { Node, parse, quoteSheet } from "./formula/parse";
import { formatValue } from "./numfmt";

const NAME_RE = /^[A-Za-z_가-힣\\][A-Za-z0-9_.가-힣]*$/;
const LOOKS_LIKE_REF = /^[A-Za-z]{1,3}\d+$|^[RrCc]$/;

export function nameProblem(name: string, taken: DefinedName[], scope: number | undefined): string | null {
  if (!name) return "이름을 입력하세요.";
  if (!NAME_RE.test(name) || LOOKS_LIKE_REF.test(name)) return "이름은 글자나 _로 시작하고, 공백 없이, 셀 주소처럼 보이면 안 됩니다.";
  if (taken.some((n) => n.name.toLowerCase() === name.toLowerCase() && n.sheet === scope)) return "같은 범위에 같은 이름이 이미 있습니다.";
  return null;
}

/** 글 → 이름으로 쓸 수 있게 (Excel 처럼 공백 · 기호는 _ , 숫자로 시작하면 앞에 _) */
export function toName(text: string): string {
  let n = text.trim().replace(/[^A-Za-z0-9_.가-힣]+/g, "_");
  if (!n) return "";
  if (!/^[A-Za-z_가-힣]/.test(n) || LOOKS_LIKE_REF.test(n)) n = `_${n}`;
  return n;
}

/** 수식 › 이름 정의 */
export function DefineNameDialog({ wb, sheet, suggest, defaultRef, onApply, onClose }: { wb: Workbook; sheet: number; suggest: string; defaultRef: string; onApply: (n: DefinedName) => void; onClose: () => void }) {
  // 고른 칸 왼쪽 · 위 글을 이름 후보로 (Excel 처럼)
  const [name, setName] = useState(suggest);
  const [scope, setScope] = useState(-1);
  const [ref, setRef] = useState(defaultRef);
  const problem = nameProblem(name, wb.definedNames ?? [], scope === -1 ? undefined : scope);
  void sheet;
  return (
    <Dialog title="새 이름" className="sheet-valid" onClose={onClose} onOk={() => !problem && onApply({ name, value: ref.trim().replace(/^=/, ""), sheet: scope === -1 ? undefined : scope })} okDisabled={!!problem || !ref.trim()}>
      <div className="sheet-form" style={{ minHeight: 0 }}>
        <label>
          이름
          <input autoFocus value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label>
          범위
          <select value={scope} onChange={(e) => setScope(Number(e.target.value))}>
            <option value={-1}>통합 문서</option>
            {wb.sheets.map((s, i) => (
              <option key={i} value={i}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          참조 대상
          <input value={ref} onChange={(e) => setRef(e.target.value)} />
        </label>
        {name && problem && <span className="sheet-dialog__error">{problem}</span>}
      </div>
    </Dialog>
  );
}

/** 수식 › 선택 영역에서 만들기: 머리글 글로 열 · 행 이름들 */
export function createNamesFromSelection(wb: Workbook, s: number, rg: Range, opt: { top: boolean; left: boolean; bottom: boolean; right: boolean }): { names: DefinedName[]; skipped: number } {
  const sh = wb.sheets[s];
  const text = (r: number, c: number) => {
    const v = getCell(sh, r, c)?.value;
    return v && v.t !== "empty" ? toName(v.t === "number" ? String(v.v) : String(v.v)) : "";
  };
  const abs = (r: Range) => `${quoteSheet(sh.name)}!${rangeName(r).replace(/([A-Z]+)(\d+)/g, "$$$1$$$2")}`;
  // 머리글 행 · 열을 뺀 본문
  const body = { r1: rg.r1 + (opt.top ? 1 : 0), r2: rg.r2 - (opt.bottom ? 1 : 0), c1: rg.c1 + (opt.left ? 1 : 0), c2: rg.c2 - (opt.right ? 1 : 0) };
  const out: DefinedName[] = [];
  let skipped = 0;
  const push = (name: string, area: Range) => {
    if (!name || body.r1 > body.r2 || body.c1 > body.c2) return void skipped++;
    const others = (wb.definedNames ?? []).filter((n) => n.name.toLowerCase() !== name.toLowerCase() || n.sheet !== undefined);
    if (nameProblem(name, [...others, ...out], undefined)) return void skipped++;
    out.push({ name, value: abs(area) });
  };
  if (opt.top) for (let c = body.c1; c <= body.c2; c++) push(text(rg.r1, c), { r1: body.r1, r2: body.r2, c1: c, c2: c });
  if (opt.bottom) for (let c = body.c1; c <= body.c2; c++) push(text(rg.r2, c), { r1: body.r1, r2: body.r2, c1: c, c2: c });
  if (opt.left) for (let r = body.r1; r <= body.r2; r++) push(text(r, rg.c1), { r1: r, r2: r, c1: body.c1, c2: body.c2 });
  if (opt.right) for (let r = body.r1; r <= body.r2; r++) push(text(r, rg.c2), { r1: r, r2: r, c1: body.c1, c2: body.c2 });
  return { names: out, skipped };
}

export function CreateNamesDialog({ initial, onApply, onClose }: { initial: { top: boolean; left: boolean }; onApply: (opt: { top: boolean; left: boolean; bottom: boolean; right: boolean }) => void; onClose: () => void }) {
  const [opt, setOpt] = useState({ top: initial.top, left: initial.left, bottom: false, right: false });
  const box = (k: keyof typeof opt, label: string) => (
    <label className="sheet-check">
      <input type="checkbox" checked={opt[k]} onChange={(e) => setOpt({ ...opt, [k]: e.target.checked })} />
      {label}
    </label>
  );
  return (
    <Dialog title="선택 영역에서 이름 만들기" className="sheet-valid" onClose={onClose} onOk={() => onApply(opt)} okDisabled={!opt.top && !opt.left && !opt.bottom && !opt.right}>
      <div className="sheet-form" style={{ minHeight: 0 }}>
        <span className="sheet-dialog__hint">다음에 있는 값으로 이름 만들기:</span>
        {box("top", "첫 행")}
        {box("left", "왼쪽 열")}
        {box("bottom", "끝 행")}
        {box("right", "오른쪽 열")}
      </div>
    </Dialog>
  );
}

/** 수식 › 수식 계산: 밑줄 친 부분을 한 단계씩 값으로 */
export function EvaluateDialog({ wb, s, r, c, onClose }: { wb: Workbook; s: number; r: number; c: number; onClose: () => void }) {
  const calc = useMemo(() => new Calc(wb), [wb]);
  const formula = getCell(wb.sheets[s], r, c)?.formula;
  const start = useMemo((): Node | null => {
    if (!formula) return null;
    try {
      return parse(formula);
    } catch {
      return null;
    }
  }, [formula]);
  const [tree, setTree] = useState<Node | null>(start);
  const [done, setDone] = useState(false);
  const target = tree ? nextStep(tree) : null;
  const text = tree ? printNode(tree, target ?? undefined) : "";
  const parts = text.split(/\u0001|\u0002/);
  const marked = text.includes("\u0001");
  return (
    <Dialog title="수식 계산" className="sheet-eval" onClose={onClose} onOk={onClose} okLabel="닫기">
      <div className="sheet-form" style={{ minHeight: 0 }}>
        <span className="sheet-dialog__hint">
          참조: {quoteSheet(wb.sheets[s].name)}!{cellName(r, c)}
        </span>
        {!formula ? (
          <span className="sheet-dialog__hint">이 칸에는 수식이 없어요.</span>
        ) : !start ? (
          <span className="sheet-dialog__error">수식을 읽을 수 없어요.</span>
        ) : (
          <>
            <div className="sheet-eval__box" aria-label="계산">
              {marked ? (
                <>
                  {parts[0]}
                  <u>{parts[1]}</u>
                  {parts[2]}
                </>
              ) : (
                text
              )}
            </div>
            <span className="sheet-dialog__hint">{done || !target ? "계산이 끝났어요. 다시 시작하면 처음 수식부터 봅니다." : "밑줄 친 식을 계산하려면 [계산]을 누르세요. 가장 최근 결과는 기울임꼴로 보입니다."}</span>
          </>
        )}
        <div className="sheet-dup__row">
          <button
            disabled={!start}
            onClick={() => {
              if (!tree || !target || done) {
                setTree(start);
                setDone(false);
                return;
              }
              const next = evalStep(tree, calc, s, r, c);
              setTree(next);
              if (!next || !nextStep(next)) setDone(true);
            }}
          >
            {done || !target ? "다시 시작" : "계산"}
          </button>
        </div>
      </div>
    </Dialog>
  );
}

export interface Watch {
  sheet: number;
  r: number;
  c: number;
}

/** 수식 › 조사식 창: 고른 칸들의 값 · 수식을 늘 보여 준다 */
export function WatchWindow({ wb, watches, onAdd, onRemove, onGo, onClose }: { wb: Workbook; watches: Watch[]; onAdd: () => void; onRemove: (i: number) => void; onGo: (w: Watch) => void; onClose: () => void }) {
  const [pick, setPick] = useState<number | null>(null);
  return (
    <aside className="sheet-watch" aria-label="조사식 창">
      <div className="pivot-panel__head">
        <b>조사식 창</b>
        <button onClick={onClose} aria-label="닫기">
          ×
        </button>
      </div>
      <div className="sheet-dup__row">
        <button onClick={onAdd}>조사식 추가</button>
        <button disabled={pick === null} onClick={() => pick !== null && (onRemove(pick), setPick(null))}>
          조사식 삭제
        </button>
      </div>
      <div className="sheet-watch__list" role="listbox">
        <div className="sheet-watch__row sheet-watch__head">
          <span>시트</span>
          <span>셀</span>
          <span>값</span>
          <span>수식</span>
        </div>
        {watches.map((w, i) => {
          const sh = wb.sheets[w.sheet];
          const cell = sh && getCell(sh, w.r, w.c);
          const shown = cell ? formatValue(cell.value, wb.styles[cell.style]?.numFmt ?? "General", wb.date1904).text : "";
          return (
            <button key={i} role="option" aria-selected={pick === i} className={`sheet-watch__row${pick === i ? " is-on" : ""}`} onClick={() => setPick(i)} onDoubleClick={() => onGo(w)}>
              <span>{sh?.name ?? "?"}</span>
              <span>{cellName(w.r, w.c)}</span>
              <span>{shown}</span>
              <span>{cell?.formula ? `=${cell.formula}` : ""}</span>
            </button>
          );
        })}
        {!watches.length && <span className="sheet-dialog__hint">칸을 고르고 [조사식 추가]를 누르세요.</span>}
      </div>
    </aside>
  );
}

/** 수식 › 오류 검사: 오류 칸을 차례로 보여 주고 고치거나 무시한다 */
export function ErrorCheckDialog({ wb, s, list, at, onGo, onFix, onIgnore, onEdit, onClose }: { wb: Workbook; s: number; list: { r: number; c: number; kind: IssueKind }[]; at: number; onGo: (i: number) => void; onFix: (i: number) => void; onIgnore: (i: number) => void; onEdit: (i: number) => void; onClose: () => void }) {
  const cur = list[at];
  const cell = cur && getCell(wb.sheets[s], cur.r, cur.c);
  return (
    <Dialog title="오류 검사" className="sheet-valid" onClose={onClose} onOk={onClose} okLabel="닫기">
      <div className="sheet-form" style={{ minHeight: 0 }}>
        {!cur ? (
          <span className="sheet-dialog__hint">전체 시트의 오류 검사를 마쳤습니다.</span>
        ) : (
          <>
            <b>
              {cellName(cur.r, cur.c)} 셀 오류 ({at + 1}/{list.length})
            </b>
            <code className="sheet-eval__box">{cell?.formula ? `=${cell.formula}` : cell?.value.t === "text" ? cell.value.v : ""}</code>
            <span>{ISSUE_LABEL[cur.kind]}</span>
            <span className="sheet-dialog__hint">
              {cur.kind === "numberStoredAsText"
                ? "이 칸의 숫자는 텍스트로 저장되어 계산에 쓰이지 않을 수 있습니다."
                : cur.kind === "evalError"
                  ? "수식이나 함수에 쓰인 값이 잘못되었습니다. [오류 추적]으로 원인 칸을 찾을 수 있습니다."
                  : "이 칸의 수식이 주변 수식과 패턴이 다릅니다."}
            </span>
            <div className="sheet-dup__row">
              {cur.kind === "numberStoredAsText" && <button onClick={() => onFix(at)}>숫자로 변환</button>}
              {cur.kind === "formula" && <button onClick={() => onFix(at)}>위쪽 수식 복사</button>}
              <button onClick={() => onIgnore(at)}>오류 무시</button>
              <button onClick={() => onEdit(at)}>수식 입력줄에서 편집</button>
            </div>
            <div className="sheet-dup__row">
              <button disabled={at <= 0} onClick={() => onGo(at - 1)}>
                이전
              </button>
              <button disabled={at >= list.length - 1} onClick={() => onGo(at + 1)}>
                다음
              </button>
            </div>
          </>
        )}
      </div>
    </Dialog>
  );
}

/** 계산 옵션 › 반복 계산 */
export function IterationDialog({ wb, onApply, onClose }: { wb: Workbook; onApply: (iterate: boolean, count: number, delta: number) => void; onClose: () => void }) {
  const [on, setOn] = useState(!!wb.iterate);
  const [count, setCount] = useState(wb.iterateCount ?? 100);
  const [delta, setDelta] = useState(wb.iterateDelta ?? 0.001);
  return (
    <Dialog title="반복 계산" className="sheet-valid" onClose={onClose} onOk={() => onApply(on, Math.max(1, Math.min(32767, Math.round(count))), Math.max(0, delta))}>
      <div className="sheet-form" style={{ minHeight: 0 }}>
        <label className="sheet-check">
          <input type="checkbox" checked={on} onChange={(e) => setOn(e.target.checked)} />
          반복 계산 사용 (순환 참조를 정해진 횟수만큼 되풀이해 계산)
        </label>
        <label>
          최대 반복 횟수
          <input type="number" min={1} max={32767} disabled={!on} value={count} onChange={(e) => setCount(Number(e.target.value))} />
        </label>
        <label>
          최대 변화
          <input type="number" min={0} step={0.001} disabled={!on} value={delta} onChange={(e) => setDelta(Number(e.target.value))} />
        </label>
      </div>
    </Dialog>
  );
}

/** 오류 칸 옆 스마트 태그 (!): 무엇이 문제인지와 고치는 방법 */
export function ErrorTag({ left, top, kind, onFix, onIgnore, onEdit, onTrace, onCheck }: { left: number; top: number; kind: IssueKind; onFix: () => void; onIgnore: () => void; onEdit: () => void; onTrace: () => void; onCheck: () => void }) {
  const [open, setOpen] = useState(false);
  const item = (label: string, run: () => void) => (
    <button
      role="menuitem"
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => {
        setOpen(false);
        run();
      }}
    >
      {label}
    </button>
  );
  return (
    <div className="sheet-errtag" style={{ left, top }}>
      <button className="sheet-errtag__btn" aria-label="오류 검사 옵션" title={ISSUE_LABEL[kind]} onMouseDown={(e) => e.preventDefault()} onClick={() => setOpen((v) => !v)}>
        !
      </button>
      {open && (
        <div className="sheet-errtag__menu" role="menu">
          <span className="sheet-errtag__title">{ISSUE_LABEL[kind]}</span>
          {kind === "numberStoredAsText" && item("숫자로 변환", onFix)}
          {kind === "formula" && item("위쪽 수식 복사", onFix)}
          {kind === "evalError" && item("오류 추적", onTrace)}
          {item("오류 무시", onIgnore)}
          {item("수식 입력줄에서 편집", onEdit)}
          {item("오류 검사…", onCheck)}
        </div>
      )}
    </div>
  );
}
