import { useEffect, useMemo, useRef, useState } from "react";
import { VbaModule } from "../../../types/sheet";
import { Dialog } from "./DataDialogs";

const KIND_LABEL: Record<string, string> = { standard: "표준 모듈", document: "Microsoft Excel 개체", form: "사용자 정의 폼", class: "클래스 모듈" };

/** 매크로 이름: 표준 모듈은 그냥, 시트 · 통합 문서 모듈은 "Sheet1.이름" (Excel 매크로 대화 상자처럼) */
function macroList(mods: VbaModule[]) {
  return mods.filter((m) => m.kind === "standard" || m.kind === "document").flatMap((m) => runnableSubs(m.code).map((name) => ({ module: m.name, proc: name, label: m.kind === "standard" ? name : `${m.name}.${name}` })));
}

/** 인수 없는 Public Sub 이름들 (Excel 매크로 대화 상자에 나오는 것) */
export function runnableSubs(code: string): string[] {
  const out: string[] = [];
  for (const line of code.split("\n")) {
    const m = /^\s*((?:public|private|friend|static)\s+)*sub\s+([\p{L}_][\p{L}\p{N}_]*)\s*\(\s*\)/iu.exec(line);
    if (m && !/private/i.test(m[1] ?? "")) out.push(m[2]);
  }
  return out;
}

/** 보기 › 매크로 (Alt+F8) */
export function MacroDialog({ modules, onClose, onEdit, onRun, onCreate, onDelete }: { modules: VbaModule[]; onClose: () => void; onEdit: (module: string, proc?: string) => void; onRun: (name: string) => void; onCreate: (name: string) => void; onDelete: (module: string, proc: string) => void }) {
  const list = useMemo(() => macroList(modules), [modules]);
  const [pick, setPick] = useState(0);
  const [filter, setFilter] = useState("");
  const shown = list.filter((m) => m.label.toLowerCase().includes(filter.toLowerCase()));
  const cur = filter && !shown.some((m) => m.label.toLowerCase() === filter.toLowerCase()) ? undefined : (shown[pick] ?? shown[0]);
  const validName = /^[\p{L}_][\p{L}\p{N}_]*$/u.test(filter.trim());
  return (
    <Dialog
      title="매크로"
      className="sheet-macro"
      onClose={onClose}
      onOk={() => cur && onRun(`${cur.module}.${cur.proc}`)}
      okLabel="실행"
      okDisabled={!cur}
      extra={
        <>
          <button disabled={!cur} onClick={() => cur && onEdit(cur.module, cur.proc)}>
            편집
          </button>
          <button disabled={!!cur || !validName} title="새 매크로를 Module 에 만들고 편집기를 엽니다" onClick={() => onCreate(filter.trim())}>
            만들기
          </button>
          <button disabled={!cur} onClick={() => cur && window.confirm(`'${cur.label}' 매크로를 지울까요?`) && onDelete(cur.module, cur.proc)}>
            삭제
          </button>
        </>
      }
    >
      <div className="sheet-form" style={{ minHeight: 0 }}>
        <label>
          매크로 이름
          <input value={filter} placeholder={cur?.label} onChange={(e) => (setFilter(e.target.value), setPick(0))} />
        </label>
        <div className="sheet-macro__list" role="listbox" aria-label="매크로 목록">
          {shown.map((m, i) => (
            <button key={m.label} role="option" aria-selected={m === cur} className={m === cur ? "is-on" : ""} onClick={() => (setPick(i), setFilter(""))} onDoubleClick={() => onRun(`${m.module}.${m.proc}`)}>
              {m.label}
            </button>
          ))}
          {!list.length && <span className="sheet-dialog__hint">실행할 매크로(인수 없는 Sub)가 없어요. 이름을 적고 [만들기]를 누르면 새 매크로를 만들어요.</span>}
        </div>
        <span className="sheet-dialog__hint">omnidoc 의 VBA 실행기로 실행해요 (셀 · 서식 · 시트 · 함수 · 반복 · 오류 처리). 실행 결과는 Ctrl+Z 로 한 번에 되돌릴 수 있어요. 파일 · 레지스트리 · 다른 프로그램을 건드리는 명령은 실행하지 않아요.</span>
      </div>
    </Dialog>
  );
}

/** 코드 줄에서 커서가 든 프로시저 이름 */
function procAt(code: string, line: number): string | null {
  const lines = code.split("\n");
  for (let i = Math.min(line, lines.length - 1); i >= 0; i--) {
    const m = /^\s*(?:(?:public|private|friend|static)\s+)*(sub|function|property\s+\w+)\s+([\p{L}_][\p{L}\p{N}_]*)/iu.exec(lines[i]);
    if (m) return m[1].toLowerCase() === "sub" ? m[2] : null;
    if (/^\s*end\s+(sub|function|property)\b/i.test(lines[i]) && i !== line) return null;
  }
  return null;
}

/** 개발 도구 › Visual Basic (Alt+F11): 프로젝트 탐색기 + 코드 창 (편집) + 직접 실행 창 */
export function VbaViewer({ modules, initial, output, onClose, onChange, onRun, onImmediate }: { modules: VbaModule[]; initial?: { module: string; proc?: string; line?: number }; output: string[]; onClose: () => void; onChange: (mods: VbaModule[]) => void; onRun: (name: string, mods?: VbaModule[]) => void; onImmediate: (line: string, mods?: VbaModule[]) => void }) {
  const [mods, setMods] = useState(modules);
  const [cur, setCur] = useState(() => mods.find((m) => m.name === initial?.module)?.name ?? mods.find((m) => m.kind === "standard")?.name ?? mods[0]?.name);
  const [dirty, setDirty] = useState(false);
  const [cmd, setCmd] = useState("");
  const area = useRef<HTMLTextAreaElement>(null);
  const back = useRef<HTMLPreElement>(null);
  const outRef = useRef<HTMLDivElement>(null);
  const mod = mods.find((m) => m.name === cur);
  const groups = Object.keys(KIND_LABEL).map((k) => ({ kind: k, mods: mods.filter((m) => m.kind === k) })).filter((g) => g.mods.length);
  const focusLine = useMemo(() => {
    if (initial?.line !== undefined) return initial.line - 1;
    if (!mod || !initial?.proc || initial.module !== mod.name) return -1;
    const re = new RegExp(`^\\s*((public|private|friend|static)\\s+)*(sub|function|property\\s+\\w+)\\s+${initial.proc}(?![\\p{L}\\p{N}_])`, "iu");
    return mod.code.split("\n").findIndex((l) => re.test(l));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initial]);
  useEffect(() => {
    const el = area.current;
    if (!el || focusLine < 0 || !mod) return;
    const lines = mod.code.split("\n");
    const pos = lines.slice(0, focusLine).reduce((a, l) => a + l.length + 1, 0);
    el.focus();
    el.setSelectionRange(pos, pos);
    el.scrollTop = Math.max(0, focusLine * 19 - el.clientHeight / 2);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusLine]);
  useEffect(() => {
    outRef.current?.scrollTo(0, outRef.current.scrollHeight);
  }, [output]);
  // 통합 문서 쪽에서 모듈이 바뀌면 (새 프로젝트의 문서 모듈 등) 고치는 중이 아닐 때 따른다
  useEffect(() => {
    if (!dirty) setMods(modules);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modules]);
  const edit = (code: string) => {
    setMods((list) => list.map((m) => (m.name === cur ? { ...m, code, procs: undefined, edited: true } : m)));
    setDirty(true);
  };
  const commit = () => {
    if (dirty) onChange(mods);
    setDirty(false);
    return mods;
  };
  const run = () => {
    const el = area.current;
    const line = el && mod ? mod.code.slice(0, el.selectionStart).split("\n").length - 1 : 0;
    const name = mod ? procAt(mod.code, line) : null;
    const now = commit();
    if (name && mod) onRun(`${mod.name}.${name}`, now);
    else onRun("");
  };
  const addModule = (kind: "standard" | "class") => {
    const base = kind === "standard" ? "Module" : "Class";
    let n = 1;
    while (mods.some((m) => m.name.toLowerCase() === `${base}${n}`.toLowerCase())) n++;
    const next = [...mods, { name: `${base}${n}`, kind, code: "Option Explicit\n", edited: true }];
    setMods(next);
    setCur(`${base}${n}`);
    setDirty(true);
  };
  const removeModule = () => {
    if (!mod || mod.kind === "document" || !window.confirm(`${mod.name} 모듈을 지울까요?`)) return;
    const next = mods.filter((m) => m.name !== mod.name);
    setMods(next);
    setCur(next[0]?.name);
    setDirty(true);
  };
  const renameModule = () => {
    if (!mod || mod.kind === "document") return;
    const name = window.prompt("모듈 이름", mod.name)?.trim();
    if (!name || !/^[\p{L}_][\p{L}\p{N}_]*$/u.test(name) || mods.some((m) => m !== mod && m.name.toLowerCase() === name.toLowerCase())) return;
    setMods(mods.map((m) => (m === mod ? { ...m, name, edited: true } : m)));
    setCur(name);
    setDirty(true);
  };
  return (
    <Dialog
      title="Microsoft Visual Basic for Applications"
      className="sheet-vba"
      onClose={() => (commit(), onClose())}
      onOk={() => (commit(), onClose())}
      okLabel="닫기"
      extra={
        <>
          <button onClick={run} title="커서가 있는 Sub 실행 (F5)">
            ▶ 실행
          </button>
          <button onClick={() => addModule("standard")}>모듈 삽입</button>
          <button onClick={() => addModule("class")}>클래스 모듈</button>
          <button disabled={!mod || mod.kind === "document"} onClick={renameModule}>
            이름 바꾸기
          </button>
          <button disabled={!mod || mod.kind === "document"} onClick={removeModule}>
            모듈 제거
          </button>
          <button disabled={!dirty} onClick={commit} title="고친 코드를 통합 문서에 반영 (저장하면 .xlsm 에 들어갑니다)">
            적용
          </button>
        </>
      }
    >
      <div
        className="sheet-vba__body"
        onKeyDown={(e) => {
          if (e.key === "F5") {
            e.preventDefault();
            run();
          }
        }}
      >
        <nav className="sheet-vba__tree" aria-label="프로젝트">
          <b>VBAProject</b>
          {groups.map((g) => (
            <div key={g.kind}>
              <span className="sheet-vba__group">{KIND_LABEL[g.kind]}</span>
              {g.mods.map((m) => (
                <button key={m.name} className={m.name === cur ? "is-on" : ""} onClick={() => setCur(m.name)}>
                  {m.name}
                </button>
              ))}
            </div>
          ))}
          {!mods.length && <span className="sheet-dialog__hint">VBA 프로젝트가 비어 있어요. [모듈 삽입]으로 시작하세요.</span>}
        </nav>
        <div className="sheet-vba__main">
          <div className="sheet-vba__editor">
            <pre ref={back} className="sheet-vba__code" aria-hidden>
              {(mod?.code ?? "").split("\n").map((line, i) => (
                <div key={i} className={i === focusLine ? "is-focus" : ""}>
                  <VbaLine text={line} />
                </div>
              ))}
            </pre>
            <textarea
              ref={area}
              className="sheet-vba__input"
              aria-label={`${cur ?? ""} 코드`}
              spellCheck={false}
              value={mod?.code ?? ""}
              disabled={!mod}
              onChange={(e) => edit(e.target.value)}
              onScroll={(e) => {
                if (back.current) {
                  back.current.scrollTop = e.currentTarget.scrollTop;
                  back.current.scrollLeft = e.currentTarget.scrollLeft;
                }
              }}
              onKeyDown={(e) => {
                if (e.key === "Tab") {
                  e.preventDefault();
                  const el = e.currentTarget;
                  const a = el.selectionStart;
                  edit(el.value.slice(0, a) + "    " + el.value.slice(el.selectionEnd));
                  requestAnimationFrame(() => el.setSelectionRange(a + 4, a + 4));
                }
              }}
            />
          </div>
          <div className="sheet-vba__immediate">
            <span className="sheet-vba__group">직접 실행 창 (? 식 · 문 한 줄)</span>
            <div ref={outRef} className="sheet-vba__out">
              {output.map((l, i) => (
                <div key={i}>{l || " "}</div>
              ))}
            </div>
            <input
              value={cmd}
              placeholder='? Range("A1").Value'
              onChange={(e) => setCmd(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && cmd.trim()) {
                  e.stopPropagation();
                  onImmediate(cmd, commit());
                  setCmd("");
                }
              }}
            />
          </div>
        </div>
      </div>
    </Dialog>
  );
}

const KEYWORDS = /\b(Option|Explicit|Sub|Function|Property|Get|Let|Set|End|Dim|As|Private|Public|Friend|Static|Const|If|Then|Else|ElseIf|For|Each|In|To|Step|Next|Do|Loop|While|Wend|Until|With|Select|Case|Exit|Call|New|Nothing|True|False|And|Or|Not|Is|Like|Mod|ByVal|ByRef|Optional|ParamArray|On|Error|Resume|GoTo|Type|Enum|Declare|PtrSafe|Lib|Alias|Integer|Long|LongPtr|String|Boolean|Double|Single|Variant|Object|Date|Currency|Byte|Me|ReDim|Preserve|Erase|Print|Event|RaiseEvent|WithEvents|Implements)\b/g;

/** 한 줄 색칠: 주석은 초록, 문자열은 그대로, 예약어는 파랑 (VBE 처럼) */
function VbaLine({ text }: { text: string }) {
  // 따옴표 밖의 첫 ' 부터 주석
  let inStr = false;
  let cut = -1;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '"') inStr = !inStr;
    else if (text[i] === "'" && !inStr) {
      cut = i;
      break;
    }
  }
  const code = cut < 0 ? text : text.slice(0, cut);
  const comment = cut < 0 ? "" : text.slice(cut);
  const parts: React.ReactNode[] = [];
  const isRem = /^\s*Rem\b/i.test(code);
  if (isRem) return <span className="vba-comment">{text || " "}</span>;
  let last = 0;
  code.replace(KEYWORDS, (m, _g, at: number) => {
    // 문자열 안은 건너뛴다
    if ((code.slice(0, at).match(/"/g)?.length ?? 0) % 2) return m;
    if (at > last) parts.push(code.slice(last, at));
    parts.push(
      <span key={at} className="vba-kw">
        {m}
      </span>,
    );
    last = at + m.length;
    return m;
  });
  parts.push(code.slice(last));
  return (
    <>
      {parts}
      {comment && <span className="vba-comment">{comment}</span>}
      {!text && " "}
    </>
  );
}
