/** 데이터 · 검토 대화 상자: 필터 목록 · 중복 제거 · 데이터 유효성 · 조건부 서식 · 메모 · 이름 관리자 */
import { useMemo, useState } from "react";
import { CondRule, CondStyle, DefinedName, Validation } from "../../../types/sheet";

export function Dialog({ title, className, onClose, children, onOk, okLabel = "확인", okDisabled, extra }: { title: string; className?: string; onClose: () => void; children: React.ReactNode; onOk: () => void; okLabel?: string; okDisabled?: boolean; extra?: React.ReactNode }) {
  return (
    <div className="sheet-menu-backdrop sheet-dialog-backdrop" onMouseDown={onClose}>
      <div
        className={`sheet-dialog ${className ?? ""}`}
        role="dialog"
        aria-label={title}
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Escape") onClose();
          if (e.key === "Enter" && !(e.target instanceof HTMLTextAreaElement) && !okDisabled) onOk();
        }}
      >
        <div className="sheet-dialog__title">{title}</div>
        {children}
        <div className="sheet-dialog__buttons">
          {extra}
          <span className="sheet-dialog__spacer" />
          <button onClick={onClose}>취소</button>
          <button className="is-primary" disabled={okDisabled} onClick={onOk}>
            {okLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

// ───────── 필터 목록 ─────────

export function FilterMenu({ left, top, choices, current, onSort, onApply, onClear, onClose }: { left: number; top: number; choices: { text: string; count: number }[]; current: string[] | null; onSort: (desc: boolean) => void; onApply: (values: string[] | null) => void; onClear: () => void; onClose: () => void }) {
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<Set<string>>(() => new Set(current ?? choices.map((c) => c.text)));
  const shown = choices.filter((c) => !query || c.text.toLowerCase().includes(query.toLowerCase()));
  const all = shown.every((c) => picked.has(c.text));
  const label = (t: string) => (t === "" ? "(필드 값 없음)" : t);
  return (
    <div className="sheet-menu-backdrop" onMouseDown={onClose}>
      <div className="sheet-filter" style={{ left, top }} onMouseDown={(e) => e.stopPropagation()} onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") onClose();
      }}>
        <button className="sheet-filter__cmd" onClick={() => onSort(false)}>
          텍스트 오름차순 정렬
        </button>
        <button className="sheet-filter__cmd" onClick={() => onSort(true)}>
          텍스트 내림차순 정렬
        </button>
        <button className="sheet-filter__cmd" disabled={!current} onClick={onClear}>
          이 열의 필터 해제
        </button>
        <input autoFocus placeholder="검색" value={query} onChange={(e) => setQuery(e.target.value)} />
        <div className="sheet-filter__list">
          <label>
            <input
              type="checkbox"
              checked={all}
              onChange={() => {
                const next = new Set(picked);
                for (const c of shown) (all ? next.delete(c.text) : next.add(c.text));
                setPicked(next);
              }}
            />
            (모두 선택)
          </label>
          {shown.map((c) => (
            <label key={c.text}>
              <input
                type="checkbox"
                checked={picked.has(c.text)}
                onChange={() => {
                  const next = new Set(picked);
                  if (next.has(c.text)) next.delete(c.text);
                  else next.add(c.text);
                  setPicked(next);
                }}
              />
              <span>{label(c.text)}</span>
              <em>{c.count}</em>
            </label>
          ))}
        </div>
        <div className="sheet-dialog__buttons">
          <button onClick={onClose}>취소</button>
          <button
            className="is-primary"
            disabled={picked.size === 0}
            onClick={() => {
              const everything = choices.every((c) => picked.has(c.text));
              onApply(everything ? null : [...picked]);
            }}
          >
            확인
          </button>
        </div>
      </div>
    </div>
  );
}

// ───────── 중복된 항목 제거 ─────────

export function DuplicatesDialog({ columns, header: initialHeader, onApply, onClose }: { columns: { col: number; name: string; headerName: string }[]; header: boolean; onApply: (cols: number[], header: boolean) => void; onClose: () => void }) {
  const [header, setHeader] = useState(initialHeader);
  const [picked, setPicked] = useState<Set<number>>(() => new Set(columns.map((c) => c.col)));
  return (
    <Dialog title="중복된 항목 제거" className="sheet-dup" onClose={onClose} onOk={() => onApply(columns.filter((c) => picked.has(c.col)).map((c) => c.col), header)} okDisabled={picked.size === 0}>
      <p className="sheet-dialog__hint">중복 값을 지우려면 중복 항목이 들어 있는 열을 하나 이상 고르세요.</p>
      <div className="sheet-dup__row">
        <button onClick={() => setPicked(new Set(columns.map((c) => c.col)))}>모두 선택</button>
        <button onClick={() => setPicked(new Set())}>모두 선택 취소</button>
        <label className="sheet-check">
          <input type="checkbox" checked={header} onChange={(e) => setHeader(e.target.checked)} />내 데이터에 머리글 표시
        </label>
      </div>
      <div className="sheet-dup__list">
        {columns.map((c) => (
          <label key={c.col} className="sheet-check">
            <input
              type="checkbox"
              checked={picked.has(c.col)}
              onChange={() => {
                const next = new Set(picked);
                if (next.has(c.col)) next.delete(c.col);
                else next.add(c.col);
                setPicked(next);
              }}
            />
            {header && c.headerName ? c.headerName : `열 ${c.name}`}
          </label>
        ))}
      </div>
    </Dialog>
  );
}

// ───────── 데이터 유효성 ─────────

const ALLOW: { kind: string; label: string }[] = [
  { kind: "none", label: "모든 값" },
  { kind: "whole", label: "정수" },
  { kind: "decimal", label: "소수점" },
  { kind: "list", label: "목록" },
  { kind: "date", label: "날짜" },
  { kind: "time", label: "시간" },
  { kind: "textLength", label: "텍스트 길이" },
  { kind: "custom", label: "사용자 지정" },
];
const OPERATORS: { op: string; label: string; two?: boolean }[] = [
  { op: "between", label: "해당 범위", two: true },
  { op: "notBetween", label: "제외 범위", two: true },
  { op: "equal", label: "=" },
  { op: "notEqual", label: "<>" },
  { op: "greaterThan", label: ">" },
  { op: "lessThan", label: "<" },
  { op: "greaterThanOrEqual", label: ">=" },
  { op: "lessThanOrEqual", label: "<=" },
];

/** 목록 원본 글: "가,나" ↔ 수식 "\"가,나\"" */
const listToText = (src?: string) => (src && src.startsWith('"') && src.endsWith('"') ? src.slice(1, -1).replace(/""/g, '"') : src ? `=${src}` : "");
const textToList = (t: string) => (t.startsWith("=") ? t.slice(1) : `"${t.replace(/"/g, '""')}"`);
const valueText = (f?: string) => f ?? "";
const textValue = (t: string) => (t.startsWith("=") ? t.slice(1) : t);

export function ValidationDialog({ initial, onApply, onClear, onClose }: { initial?: Validation; onApply: (v: Omit<Validation, "ranges">) => void; onClear: () => void; onClose: () => void }) {
  const [tab, setTab] = useState<"설정" | "설명 메시지" | "오류 메시지">("설정");
  const [kind, setKind] = useState(initial?.kind && initial.kind !== "any" ? initial.kind : "none");
  const [op, setOp] = useState(initial?.operator ?? "between");
  const [f1, setF1] = useState(kind === "list" ? listToText(initial?.source) : valueText(initial?.source));
  const [f2, setF2] = useState(valueText(initial?.formula2));
  const [allowBlank, setAllowBlank] = useState(initial?.allowBlank ?? true);
  const [promptTitle, setPromptTitle] = useState(initial?.promptTitle ?? "");
  const [prompt, setPrompt] = useState(initial?.prompt ?? "");
  const [errorStyle, setErrorStyle] = useState(initial?.errorStyle ?? "stop");
  const [errorTitle, setErrorTitle] = useState(initial?.errorTitle ?? "");
  const [error, setError] = useState(initial?.error ?? "");
  const two = OPERATORS.find((o) => o.op === op)?.two;
  const ranged = !["none", "list", "custom"].includes(kind);
  const missing = (kind === "list" || kind === "custom" || ranged) && !f1.trim() ? true : ranged && two && !f2.trim();
  const apply = () => {
    if (missing) return;
    onApply({
      kind,
      operator: ranged ? op : undefined,
      source: kind === "none" ? undefined : kind === "list" ? textToList(f1.trim()) : textValue(f1.trim()),
      formula2: ranged && two ? textValue(f2.trim()) : undefined,
      allowBlank: allowBlank || undefined,
      promptTitle: promptTitle || undefined,
      prompt: prompt || undefined,
      errorStyle: errorStyle === "stop" ? undefined : errorStyle,
      errorTitle: errorTitle || undefined,
      error: error || undefined,
    });
  };
  const word = kind === "textLength" ? "길이" : kind === "date" ? "날짜" : kind === "time" ? "시간" : "값";
  return (
    <Dialog title="데이터 유효성" className="sheet-valid" onClose={onClose} onOk={apply} okDisabled={!!missing} extra={<button onClick={onClear}>모두 지우기</button>}>
      <div className="sheet-format__tabs" role="tablist">
        {(["설정", "설명 메시지", "오류 메시지"] as const).map((t) => (
          <button key={t} role="tab" aria-selected={t === tab} className={t === tab ? "is-on" : ""} onClick={() => setTab(t)}>
            {t}
          </button>
        ))}
      </div>
      {tab === "설정" && (
        <div className="sheet-form">
          <label>
            제한 대상
            <select value={kind} onChange={(e) => setKind(e.target.value)}>
              {ALLOW.map((a) => (
                <option key={a.kind} value={a.kind}>
                  {a.label}
                </option>
              ))}
            </select>
          </label>
          {ranged && (
            <label>
              제한 방법
              <select value={op} onChange={(e) => setOp(e.target.value)}>
                {OPERATORS.map((o) => (
                  <option key={o.op} value={o.op}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>
          )}
          {kind === "list" && (
            <label>
              원본 (쉼표로 나누거나 =$A$1:$A$5)
              <input value={f1} onChange={(e) => setF1(e.target.value)} placeholder="예: 서울,부산,대구" />
            </label>
          )}
          {kind === "custom" && (
            <label>
              수식
              <input value={f1} onChange={(e) => setF1(e.target.value)} placeholder="예: =A1>0" />
            </label>
          )}
          {ranged && (
            <label>
              {two ? `최소 ${word}` : word}
              <input value={f1} onChange={(e) => setF1(e.target.value)} placeholder={kind === "date" ? "예: 2026-01-01 또는 =TODAY()" : ""} />
            </label>
          )}
          {ranged && two && (
            <label>
              최대 {word}
              <input value={f2} onChange={(e) => setF2(e.target.value)} />
            </label>
          )}
          {kind !== "none" && (
            <label className="sheet-check">
              <input type="checkbox" checked={allowBlank} onChange={(e) => setAllowBlank(e.target.checked)} />
              공백 무시
            </label>
          )}
        </div>
      )}
      {tab === "설명 메시지" && (
        <div className="sheet-form">
          <p className="sheet-dialog__hint">셀을 고르면 보일 설명</p>
          <label>
            제목
            <input value={promptTitle} onChange={(e) => setPromptTitle(e.target.value)} />
          </label>
          <label>
            설명 메시지
            <textarea rows={4} value={prompt} onChange={(e) => setPrompt(e.target.value)} />
          </label>
        </div>
      )}
      {tab === "오류 메시지" && (
        <div className="sheet-form">
          <p className="sheet-dialog__hint">잘못된 값을 넣으면 보일 경고</p>
          <label>
            스타일
            <select value={errorStyle} onChange={(e) => setErrorStyle(e.target.value)}>
              <option value="stop">중지 (입력 막기)</option>
              <option value="warning">경고 (물어보기)</option>
              <option value="information">정보 (알리기만)</option>
            </select>
          </label>
          <label>
            제목
            <input value={errorTitle} onChange={(e) => setErrorTitle(e.target.value)} />
          </label>
          <label>
            오류 메시지
            <textarea rows={4} value={error} onChange={(e) => setError(e.target.value)} />
          </label>
        </div>
      )}
    </Dialog>
  );
}

// ───────── 조건부 서식 ─────────

export const COND_PRESETS: { label: string; style: CondStyle }[] = [
  { label: "진한 빨강 텍스트가 있는 연한 빨강 채우기", style: { color: "#9C0006", fill: "#FFC7CE" } },
  { label: "진한 노랑 텍스트가 있는 노랑 채우기", style: { color: "#9C5700", fill: "#FFEB9C" } },
  { label: "진한 녹색 텍스트가 있는 녹색 채우기", style: { color: "#006100", fill: "#C6EFCE" } },
  { label: "연한 빨강 채우기", style: { fill: "#FFC7CE" } },
  { label: "빨강 텍스트", style: { color: "#9C0006" } },
  { label: "빨강 테두리 없이 굵게", style: { color: "#C00000", bold: true } },
];

export type CondKind = "greaterThan" | "lessThan" | "between" | "equal" | "containsText" | "dateToday" | "duplicateValues" | "uniqueValues" | "top" | "bottom" | "topPercent" | "bottomPercent" | "aboveAverage" | "belowAverage" | "formula";

const COND_TITLES: Record<CondKind, string> = {
  greaterThan: "보다 큼",
  lessThan: "보다 작음",
  between: "다음 값의 사이에 있음",
  equal: "같음",
  containsText: "텍스트 포함",
  dateToday: "발생 날짜 (오늘)",
  duplicateValues: "중복 값",
  uniqueValues: "고유 값",
  top: "상위 10개 항목",
  bottom: "하위 10개 항목",
  topPercent: "상위 10%",
  bottomPercent: "하위 10%",
  aboveAverage: "평균 초과",
  belowAverage: "평균 미만",
  formula: "수식을 사용하여 서식을 지정할 셀 결정",
};

/** 조건부 서식 규칙 만들기. topLeft는 범위 왼쪽 위 칸 주소 (텍스트 포함 수식용) */
export function CondDialog({ kind, topLeft, onApply, onClose }: { kind: CondKind; topLeft: string; onApply: (rule: Omit<CondRule, "priority">) => void; onClose: () => void }) {
  const [a, setA] = useState(kind === "top" || kind === "bottom" || kind === "topPercent" || kind === "bottomPercent" ? "10" : "");
  const [b, setB] = useState("");
  const [preset, setPreset] = useState(0);
  const needsA = !["duplicateValues", "uniqueValues", "aboveAverage", "belowAverage", "dateToday"].includes(kind);
  const val = (t: string) => {
    const s = t.trim();
    if (s.startsWith("=")) return s.slice(1);
    return s !== "" && !isNaN(Number(s)) ? s : `"${s.replace(/"/g, '""')}"`;
  };
  const build = (): Omit<CondRule, "priority"> => {
    const style = COND_PRESETS[preset].style;
    switch (kind) {
      case "greaterThan":
      case "lessThan":
      case "equal":
        return { kind: "cellIs", operator: kind, formulas: [val(a)], style };
      case "between":
        return { kind: "cellIs", operator: "between", formulas: [val(a), val(b)], style };
      case "containsText": {
        const t = a.replace(/"/g, '""');
        return { kind: "containsText", operator: "containsText", text: a, formulas: [`NOT(ISERROR(SEARCH("${t}",${topLeft})))`], style };
      }
      case "dateToday":
        return { kind: "expression", formulas: [`FLOOR(${topLeft},1)=TODAY()`], style };
      case "duplicateValues":
      case "uniqueValues":
        return { kind, style };
      case "top":
      case "bottom":
      case "topPercent":
      case "bottomPercent":
        return { kind: "top10", rank: Math.max(1, Number(a) || 10), percent: kind.endsWith("Percent") || undefined, bottom: kind.startsWith("bottom") || undefined, style };
      case "aboveAverage":
        return { kind: "aboveAverage", style };
      case "belowAverage":
        return { kind: "aboveAverage", above: false, style };
      case "formula":
        return { kind: "expression", formulas: [a.trim().replace(/^=/, "")], style };
    }
  };
  const prompt =
    kind === "between" ? "다음 값 사이에 있는 셀의 서식 지정:" : kind === "containsText" ? "다음 텍스트를 포함하는 셀의 서식 지정:" : kind === "formula" ? "다음 수식이 참인 값의 서식 지정:" : kind.startsWith("top") || kind.startsWith("bottom") ? "다음 순위에 해당하는 셀의 서식 지정:" : needsA ? `다음 값${kind === "greaterThan" ? "보다 큰" : kind === "lessThan" ? "보다 작은" : "과 같은"} 셀의 서식 지정:` : "다음 셀의 서식 지정:";
  return (
    <Dialog title={COND_TITLES[kind]} className="sheet-cond" onClose={onClose} onOk={() => onApply(build())} okDisabled={needsA && !a.trim()}>
      <div className="sheet-form">
        <span>{prompt}</span>
        {needsA && (
          <div className="sheet-cond__row">
            <input autoFocus value={a} onChange={(e) => setA(e.target.value)} placeholder={kind === "formula" ? `예: =${topLeft}>100` : ""} />
            {kind === "between" && (
              <>
                <span>~</span>
                <input value={b} onChange={(e) => setB(e.target.value)} />
              </>
            )}
            {(kind === "topPercent" || kind === "bottomPercent") && <span>%</span>}
          </div>
        )}
        <label>
          적용할 서식
          <select value={preset} onChange={(e) => setPreset(Number(e.target.value))}>
            {COND_PRESETS.map((p, i) => (
              <option key={i} value={i}>
                {p.label}
              </option>
            ))}
          </select>
        </label>
        <span className="sheet-cond__sample" style={{ color: COND_PRESETS[preset].style.color, background: COND_PRESETS[preset].style.fill, fontWeight: COND_PRESETS[preset].style.bold ? 700 : undefined }}>
          가나다 AaBbCc 123
        </span>
      </div>
    </Dialog>
  );
}

// ───────── 메모 ─────────

export function NoteDialog({ cell, initial, author, onApply, onDelete, onClose }: { cell: string; initial: string; author: string; onApply: (text: string) => void; onDelete?: () => void; onClose: () => void }) {
  const [text, setText] = useState(initial);
  return (
    <Dialog title={`${cell} 메모`} className="sheet-note-edit" onClose={onClose} onOk={() => onApply(text)} okDisabled={!text.trim()} extra={onDelete && <button onClick={onDelete}>메모 삭제</button>}>
      <span className="sheet-dialog__hint">{author ? `작성자: ${author}` : ""}</span>
      <textarea
        autoFocus
        rows={6}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && e.ctrlKey && text.trim()) onApply(text);
        }}
      />
    </Dialog>
  );
}

// ───────── 이름 관리자 ─────────

export function NameManager({ names, sheets, defaultRef, onApply, onClose }: { names: DefinedName[]; sheets: string[]; defaultRef: string; onApply: (names: DefinedName[]) => void; onClose: () => void }) {
  const [list, setList] = useState(names.filter((n) => !n.name.startsWith("_xlnm.")));
  const hidden = useMemo(() => names.filter((n) => n.name.startsWith("_xlnm.")), [names]);
  const [pick, setPick] = useState<number | null>(null);
  const [name, setName] = useState("");
  const [ref, setRef] = useState(defaultRef);
  const [scope, setScope] = useState<number | -1>(-1);
  const error = !name ? null : !/^[A-Za-z_가-힣\\][A-Za-z0-9_.가-힣]*$/.test(name) || /^[A-Za-z]{1,3}\d+$/.test(name) ? "이름은 글자나 _로 시작하고, 셀 주소처럼 보이면 안 됩니다." : list.some((n, i) => i !== pick && n.name.toLowerCase() === name.toLowerCase() && (n.sheet ?? -1) === scope) ? "같은 이름이 이미 있습니다." : null;
  const choose = (i: number) => {
    setPick(i);
    setName(list[i].name);
    setRef(`=${list[i].value}`);
    setScope(list[i].sheet ?? -1);
  };
  const put = () => {
    if (!name || error || !ref.trim()) return;
    const item: DefinedName = { name, value: ref.trim().replace(/^=/, ""), sheet: scope === -1 ? undefined : scope };
    const next = [...list];
    if (pick === null) next.push(item);
    else next[pick] = item;
    setList(next);
    setPick(null);
    setName("");
    setRef(defaultRef);
  };
  return (
    <Dialog title="이름 관리자" className="sheet-names" onClose={onClose} onOk={() => onApply([...list, ...hidden])} okLabel="닫고 적용">
      <div className="sheet-names__list" role="listbox">
        <div className="sheet-names__head">
          <span>이름</span>
          <span>참조 대상</span>
          <span>범위</span>
        </div>
        {list.map((n, i) => (
          <button key={i} role="option" aria-selected={pick === i} className={pick === i ? "is-on" : ""} onClick={() => choose(i)}>
            <span>{n.name}</span>
            <span>={n.value}</span>
            <span>{n.sheet === undefined ? "통합 문서" : sheets[n.sheet]}</span>
          </button>
        ))}
        {!list.length && <span className="sheet-fn__empty">정의된 이름이 없습니다</span>}
      </div>
      <div className="sheet-form sheet-names__edit">
        <label>
          이름
          <input value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label>
          범위
          <select value={scope} onChange={(e) => setScope(Number(e.target.value))}>
            <option value={-1}>통합 문서</option>
            {sheets.map((sh, i) => (
              <option key={i} value={i}>
                {sh}
              </option>
            ))}
          </select>
        </label>
        <label className="sheet-names__ref">
          참조 대상
          <input value={ref} onChange={(e) => setRef(e.target.value)} />
        </label>
        {error && <span className="sheet-dialog__error">{error}</span>}
        <div className="sheet-dup__row">
          <button disabled={!name || !!error} onClick={put}>
            {pick === null ? "새 이름 추가" : "고친 내용 반영"}
          </button>
          <button
            disabled={pick === null}
            onClick={() => {
              if (pick === null) return;
              setList(list.filter((_, i) => i !== pick));
              setPick(null);
              setName("");
              setRef(defaultRef);
            }}
          >
            삭제
          </button>
          {pick !== null && (
            <button
              onClick={() => {
                setPick(null);
                setName("");
                setRef(defaultRef);
              }}
            >
              새로 만들기
            </button>
          )}
        </div>
      </div>
    </Dialog>
  );
}
