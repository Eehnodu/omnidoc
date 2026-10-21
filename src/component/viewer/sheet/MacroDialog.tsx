import { useMemo, useState } from "react";
import { VbaModule } from "../../../types/sheet";
import { Dialog } from "./DataDialogs";

const KIND_LABEL: Record<string, string> = { standard: "표준 모듈", document: "Microsoft Excel 개체", form: "사용자 정의 폼", class: "클래스 모듈" };

/** 매크로 이름: 표준 모듈은 그냥, 시트 · 통합 문서 모듈은 "Sheet1.이름" (Excel 매크로 대화 상자처럼) */
function macroList(mods: VbaModule[]) {
  return mods.flatMap((m) => (m.procs ?? []).filter((p) => p.runnable).map((p) => ({ module: m.name, proc: p.name, label: m.kind === "standard" ? p.name : `${m.name}.${p.name}` })));
}

/** 보기 › 매크로 (Alt+F8) */
export function MacroDialog({ modules, onClose, onEdit }: { modules: VbaModule[]; onClose: () => void; onEdit: (module: string, proc?: string) => void }) {
  const list = useMemo(() => macroList(modules), [modules]);
  const [pick, setPick] = useState(0);
  const [filter, setFilter] = useState("");
  const shown = list.filter((m) => m.label.toLowerCase().includes(filter.toLowerCase()));
  const cur = shown[pick] ?? shown[0];
  return (
    <Dialog
      title="매크로"
      className="sheet-macro"
      onClose={onClose}
      onOk={() => cur && onEdit(cur.module, cur.proc)}
      okLabel="편집"
      okDisabled={!cur}
      extra={
        <button disabled title="VBA 실행 엔진은 Microsoft Office 에만 있어 omnidoc 에서는 실행할 수 없어요. 매크로는 저장해도 그대로 남아 Excel 에서 실행돼요.">
          실행
        </button>
      }
    >
      <div className="sheet-form" style={{ minHeight: 0 }}>
        <label>
          매크로 이름
          <input value={filter} placeholder={cur?.label} onChange={(e) => (setFilter(e.target.value), setPick(0))} />
        </label>
        <div className="sheet-macro__list" role="listbox" aria-label="매크로 목록">
          {shown.map((m, i) => (
            <button key={m.label} role="option" aria-selected={m === cur} className={m === cur ? "is-on" : ""} onClick={() => setPick(i)} onDoubleClick={() => onEdit(m.module, m.proc)}>
              {m.label}
            </button>
          ))}
          {!list.length && <span className="sheet-dialog__hint">이 통합 문서에는 실행할 매크로(인수 없는 Public Sub)가 없어요.</span>}
        </div>
        <span className="sheet-dialog__hint">
          매크로를 보고 코드를 읽을 수 있어요. VBA 실행 엔진은 Microsoft Office 에만 있어서 실행은 Excel 에서 해 주세요. 매크로 사용 통합 문서(.xlsm)로 저장하면 매크로가 그대로 남아요.
        </span>
      </div>
    </Dialog>
  );
}

/** 개발 도구 › Visual Basic (Alt+F11): 프로젝트 탐색기 + 코드 창 (읽기 전용) */
export function VbaViewer({ modules, initial, onClose }: { modules: VbaModule[]; initial?: { module: string; proc?: string }; onClose: () => void }) {
  const [cur, setCur] = useState(() => modules.find((m) => m.name === initial?.module)?.name ?? modules[0]?.name);
  const mod = modules.find((m) => m.name === cur);
  const groups = Object.keys(KIND_LABEL).map((k) => ({ kind: k, mods: modules.filter((m) => m.kind === k) })).filter((g) => g.mods.length);
  const focusLine = useMemo(() => {
    if (!mod || !initial?.proc || initial.module !== mod.name) return -1;
    const re = new RegExp(`^\\s*((public|private|friend|static)\\s+)*(sub|function|property\\s+\\w+)\\s+${initial.proc}(?![\\p{L}\\p{N}_])`, "iu");
    return mod.code.split("\n").findIndex((l) => re.test(l));
  }, [mod, initial]);
  return (
    <Dialog title="Microsoft Visual Basic for Applications (읽기 전용)" className="sheet-vba" onClose={onClose} onOk={onClose} okLabel="닫기">
      <div className="sheet-vba__body">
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
        </nav>
        <pre className="sheet-vba__code" aria-label={`${cur ?? ""} 코드`}>
          {!modules.length && <span className="sheet-dialog__hint">이 통합 문서에는 VBA 프로젝트가 없어요. 매크로는 Excel 에서 만든 매크로 사용 통합 문서(.xlsm)를 열면 볼 수 있어요.</span>}
          {(mod?.code ?? "").split("\n").map((line, i) => (
            <div key={i} className={i === focusLine ? "is-focus" : ""} ref={i === focusLine ? (el) => el?.scrollIntoView({ block: "center" }) : undefined}>
              <VbaLine text={line} />
            </div>
          ))}
        </pre>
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
