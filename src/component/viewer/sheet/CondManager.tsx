/** 조건부 서식 › 규칙 관리: 차례 · 적용 대상 · True일 경우 중지 · 편집 · 삭제 */
import { useMemo, useState } from "react";
import { CondFormat, CondRule, CondStyle, Range } from "../../../types/sheet";
import { Dialog } from "./DataDialogs";
import { parseRangeName, rangeName } from "./model";

const OPS: Record<string, string> = {
  greaterThan: ">",
  lessThan: "<",
  greaterThanOrEqual: ">=",
  lessThanOrEqual: "<=",
  equal: "=",
  notEqual: "<>",
  between: "사이",
  notBetween: "사이 아님",
};

/** 규칙 설명 (Excel 규칙 관리자처럼) */
export function describeRule(r: CondRule): string {
  switch (r.kind) {
    case "cellIs":
      return r.operator === "between" || r.operator === "notBetween" ? `셀 값 ${OPS[r.operator]} ${r.formulas?.[0] ?? ""} 와 ${r.formulas?.[1] ?? ""}` : `셀 값 ${OPS[r.operator ?? "equal"] ?? r.operator} ${r.formulas?.[0] ?? ""}`;
    case "expression":
      return `수식: =${r.formulas?.[0] ?? ""}`;
    case "colorScale":
      return `색조 (${r.stops?.length ?? 2}가지 색)`;
    case "dataBar":
      return "데이터 막대";
    case "iconSet":
      return `아이콘 집합 (${r.iconSet ?? ""})`;
    case "top10":
      return `${r.bottom ? "하위" : "상위"} ${r.rank ?? 10}${r.percent ? "%" : "개"}`;
    case "aboveAverage":
      return r.above === false ? "평균 미만" : "평균 초과";
    case "duplicateValues":
      return "중복 값";
    case "uniqueValues":
      return "고유 값";
    case "containsText":
      return `특정 텍스트 포함: "${r.text ?? ""}"`;
    case "notContainsText":
      return `특정 텍스트 포함 안 함: "${r.text ?? ""}"`;
    case "beginsWith":
      return `시작 문자: "${r.text ?? ""}"`;
    case "endsWith":
      return `끝 문자: "${r.text ?? ""}"`;
    case "containsBlanks":
      return "빈 셀";
    case "notContainsBlanks":
      return "빈 셀 아님";
    case "containsErrors":
      return "오류";
    case "notContainsErrors":
      return "오류 아님";
    case "timePeriod":
      return "발생 날짜";
    default:
      return r.kind;
  }
}

interface Entry {
  cf: number;
  rule: CondRule;
  ranges: string;
  rangesChanged: boolean;
}

const FILLS = ["", "#FFC7CE", "#FFEB9C", "#C6EFCE", "#DDEBF7", "#FCE4D6", "#E2EFDA", "#FF0000", "#FFFF00", "#00B050"];
const COLORS = ["", "#9C0006", "#9C5700", "#006100", "#1F4E79", "#000000", "#FFFFFF", "#C00000"];

function Sample({ style }: { style?: CondStyle }) {
  return (
    <span className="sheet-cfm__sample" style={{ background: style?.fill, color: style?.color, fontWeight: style?.bold ? 700 : undefined, fontStyle: style?.italic ? "italic" : undefined, textDecoration: [style?.underline && "underline", style?.strike && "line-through"].filter(Boolean).join(" ") || undefined }}>
      AaBbCc
    </span>
  );
}

export function CondManager({ list, selection, onApply, onNew, onClose }: { list: CondFormat[]; selection: Range; onApply: (next: CondFormat[]) => void; onNew: () => void; onClose: () => void }) {
  const [scope, setScope] = useState<"sel" | "sheet">("sel");
  const [entries, setEntries] = useState<Entry[]>(() =>
    list
      .flatMap((cf, i) => cf.rules.map((rule) => ({ cf: i, rule, ranges: cf.ranges.map(rangeName).join(","), rangesChanged: false })))
      .sort((a, b) => a.rule.priority - b.rule.priority),
  );
  const [pick, setPick] = useState<number | null>(entries.length ? 0 : null);
  const [edit, setEdit] = useState<{ i: number; formulas: string[]; text: string; style: CondStyle } | null>(null);
  const hits = (e: Entry) => scope === "sheet" || e.ranges.split(",").some((t) => {
    const rg = parseRangeName(t.trim());
    return !!rg && rg.r1 <= selection.r2 && selection.r1 <= rg.r2 && rg.c1 <= selection.c2 && selection.c1 <= rg.c2;
  });
  const shown = useMemo(() => entries.map((e, i) => ({ e, i })).filter(({ e }) => hits(e)), [entries, scope]); // eslint-disable-line react-hooks/exhaustive-deps
  const move = (d: -1 | 1) => {
    if (pick === null) return;
    const j = pick + d;
    if (j < 0 || j >= entries.length) return;
    const next = [...entries];
    [next[pick], next[j]] = [next[j], next[pick]];
    setEntries(next);
    setPick(j);
  };
  const apply = () => {
    // 차례대로 우선순위 1, 2, …; 적용 대상을 바꾼 규칙은 새 묶음으로
    const blocks = new Map<string, CondFormat>();
    entries.forEach((e, k) => {
      const ranges = e.ranges.split(",").map((t) => parseRangeName(t.trim().replace(/\$/g, ""))).filter((x): x is Range => !!x);
      if (!ranges.length) return;
      const key = e.rangesChanged ? `new:${ranges.map(rangeName).join(",")}` : `cf:${e.cf}`;
      const base = list[e.cf];
      if (!blocks.has(key)) blocks.set(key, e.rangesChanged ? { ranges, rules: [] } : { ...base, rules: [] });
      blocks.get(key)!.rules.push({ ...e.rule, priority: k + 1, ...(e.rangesChanged ? { raw: undefined, edited: true } : {}) });
    });
    onApply([...blocks.values()].filter((b) => b.rules.length));
  };
  if (edit) {
    const e = entries[edit.i];
    const usesFormulas = e.rule.kind === "cellIs" || e.rule.kind === "expression";
    const usesText = ["containsText", "notContainsText", "beginsWith", "endsWith"].includes(e.rule.kind);
    const hasStyle = !["colorScale", "dataBar", "iconSet"].includes(e.rule.kind);
    return (
      <Dialog
        title="서식 규칙 편집"
        className="sheet-cond"
        onClose={() => setEdit(null)}
        onOk={() => {
          const rule: CondRule = { ...e.rule, edited: true, ...(usesFormulas ? { formulas: edit.formulas.filter((f, k) => f.trim() || k === 0).map((f) => f.replace(/^=/, "")) } : {}), ...(usesText ? { text: edit.text } : {}), ...(hasStyle ? { style: edit.style } : {}) };
          setEntries(entries.map((x, k) => (k === edit.i ? { ...x, rule } : x)));
          setEdit(null);
        }}
      >
        <div className="sheet-form" style={{ minHeight: 0 }}>
          <span>{describeRule(e.rule)}</span>
          {usesFormulas &&
            edit.formulas.map((f, k) => (
              <label key={k}>
                {e.rule.kind === "expression" ? "다음 수식이 참인 값의 서식 지정" : k === 0 ? "값" : "그리고"}
                <input value={f} onChange={(ev) => setEdit({ ...edit, formulas: edit.formulas.map((x, n) => (n === k ? ev.target.value : x)) })} />
              </label>
            ))}
          {usesText && (
            <label>
              텍스트
              <input value={edit.text} onChange={(ev) => setEdit({ ...edit, text: ev.target.value })} />
            </label>
          )}
          {hasStyle && (
            <>
              <div className="sheet-dup__row">
                채우기
                {FILLS.map((c) => (
                  <button key={c || "none"} className={`sheet-cfm__swatch${(edit.style.fill ?? "") === c ? " is-on" : ""}`} style={{ background: c || "transparent" }} title={c || "없음"} onClick={() => setEdit({ ...edit, style: { ...edit.style, fill: c || undefined } })} />
                ))}
              </div>
              <div className="sheet-dup__row">
                글꼴 색
                {COLORS.map((c) => (
                  <button key={c || "none"} className={`sheet-cfm__swatch${(edit.style.color ?? "") === c ? " is-on" : ""}`} style={{ background: c || "transparent" }} title={c || "자동"} onClick={() => setEdit({ ...edit, style: { ...edit.style, color: c || undefined } })} />
                ))}
              </div>
              <div className="sheet-dup__row">
                <label className="sheet-check">
                  <input type="checkbox" checked={!!edit.style.bold} onChange={(ev) => setEdit({ ...edit, style: { ...edit.style, bold: ev.target.checked || undefined } })} />
                  굵게
                </label>
                <label className="sheet-check">
                  <input type="checkbox" checked={!!edit.style.italic} onChange={(ev) => setEdit({ ...edit, style: { ...edit.style, italic: ev.target.checked || undefined } })} />
                  기울임꼴
                </label>
                <label className="sheet-check">
                  <input type="checkbox" checked={!!edit.style.strike} onChange={(ev) => setEdit({ ...edit, style: { ...edit.style, strike: ev.target.checked || undefined } })} />
                  취소선
                </label>
                <Sample style={edit.style} />
              </div>
            </>
          )}
          {!hasStyle && <span className="sheet-dialog__hint">색조 · 데이터 막대 · 아이콘 집합은 적용 대상 · 차례 · 삭제만 바꿀 수 있습니다. 모양을 바꾸려면 지우고 새로 만드세요.</span>}
        </div>
      </Dialog>
    );
  }
  return (
    <Dialog title="조건부 서식 규칙 관리자" className="sheet-cfm" onClose={onClose} onOk={apply} okLabel="적용">
      <div className="sheet-dup__row">
        서식 규칙 표시
        <select value={scope} onChange={(e) => setScope(e.target.value as typeof scope)}>
          <option value="sel">현재 선택 영역</option>
          <option value="sheet">현재 워크시트</option>
        </select>
        <span className="sheet-dialog__spacer" />
        <button onClick={onNew}>새 규칙…</button>
        <button disabled={pick === null} onClick={() => pick !== null && setEdit({ i: pick, formulas: [...(entries[pick].rule.formulas ?? [""]), ...(entries[pick].rule.operator === "between" || entries[pick].rule.operator === "notBetween" ? [] : [])].slice(0, 2).map((f) => `=${f}`), text: entries[pick].rule.text ?? "", style: entries[pick].rule.style ?? {} })}>
          규칙 편집…
        </button>
        <button disabled={pick === null} onClick={() => pick !== null && (setEntries(entries.filter((_, k) => k !== pick)), setPick(null))}>
          규칙 삭제
        </button>
        <button disabled={pick === null || pick === 0} onClick={() => move(-1)} aria-label="위로">
          ▲
        </button>
        <button disabled={pick === null || pick === entries.length - 1} onClick={() => move(1)} aria-label="아래로">
          ▼
        </button>
      </div>
      <div className="sheet-cfm__list" role="listbox">
        <div className="sheet-cfm__row sheet-cfm__head">
          <span>규칙 (표시 순서대로 적용)</span>
          <span>서식</span>
          <span>적용 대상</span>
          <span>True일 경우 중지</span>
        </div>
        {shown.map(({ e, i }) => (
          <div key={i} role="option" aria-selected={pick === i} className={`sheet-cfm__row${pick === i ? " is-on" : ""}`} onClick={() => setPick(i)}>
            <span title={describeRule(e.rule)}>{describeRule(e.rule)}</span>
            <span>{["colorScale", "dataBar", "iconSet"].includes(e.rule.kind) ? "—" : <Sample style={e.rule.style} />}</span>
            <input value={e.ranges} onChange={(ev) => setEntries(entries.map((x, k) => (k === i ? { ...x, ranges: ev.target.value.toUpperCase(), rangesChanged: true } : x)))} aria-label="적용 대상" />
            <input type="checkbox" checked={!!e.rule.stop} onChange={(ev) => setEntries(entries.map((x, k) => (k === i ? { ...x, rule: { ...x.rule, stop: ev.target.checked || undefined } } : x)))} aria-label="True일 경우 중지" />
          </div>
        ))}
        {!shown.length && <span className="sheet-dialog__hint">표시할 규칙이 없습니다.</span>}
      </div>
    </Dialog>
  );
}
