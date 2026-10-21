/** 데이터 탭 대화 상자: 텍스트 가져오기 · 부분합 · 고급 필터 · 통합 · 목표값 찾기 · 시나리오 · 데이터 표 · 예측 시트 */
import { useMemo, useState } from "react";
import Papa from "papaparse";
import { Range, Scenario, Workbook } from "../../../types/sheet";
import { Dialog } from "./DataDialogs";
import { cellName, getCell, parseRangeName } from "./model";
import { CONSOLIDATE_FUNCS, SubtotalOptions, SUBTOTAL_FUNCS } from "./datatools";
import { shownText } from "./data";
import { colLetters } from "./formula/parse";
import { ForecastOptions } from "./whatif";

// ───────── 텍스트/CSV 가져오기 ─────────

export interface ImportOptions {
  delimiter: string;
  /** 새 시트 (아니면 고른 칸부터) */
  newSheet: boolean;
  /** 숫자 · 날짜를 알아서 바꾸기 (아니면 모두 글) */
  detect: boolean;
  /** 첫 몇 줄 건너뛰기 */
  skip: number;
}

export function parseDelimited(text: string, delimiter: string): string[][] {
  const out = Papa.parse<string[]>(text.replace(/^﻿/, ""), { delimiter: delimiter || undefined, skipEmptyLines: false });
  const rows = out.data as string[][];
  while (rows.length && rows[rows.length - 1].every((x) => x === "")) rows.pop();
  return rows;
}

export function ImportTextDialog({ name, text, encoding, onApply, onClose }: { name: string; text: string; encoding: string; onApply: (rows: string[][], o: ImportOptions) => void; onClose: () => void }) {
  const guess = useMemo(() => {
    const head = text.split(/\r?\n/).slice(0, 5).join("\n");
    const count = (d: string) => (head.match(new RegExp(d === "|" ? "\\|" : d, "g")) ?? []).length;
    return [",", "\t", ";", "|"].sort((a, b) => count(b) - count(a))[0];
  }, [text]);
  const [o, setO] = useState<ImportOptions>({ delimiter: guess, newSheet: true, detect: true, skip: 0 });
  const rows = useMemo(() => parseDelimited(text, o.delimiter).slice(o.skip), [text, o.delimiter, o.skip]);
  const preview = rows.slice(0, 12);
  const width = Math.min(12, Math.max(1, ...preview.map((r) => r.length)));
  return (
    <Dialog title={`텍스트 가져오기 - ${name}`} className="sheet-import" onClose={onClose} onOk={() => onApply(rows, o)} okLabel="가져오기" okDisabled={!rows.length}>
      <div className="sheet-form" style={{ minHeight: 0 }}>
        <span className="sheet-dialog__hint">
          파일 인코딩: {encoding} · {rows.length.toLocaleString()}줄
        </span>
        <div className="sheet-dup__row">
          <label>
            구분 기호{" "}
            <select value={o.delimiter} onChange={(e) => setO({ ...o, delimiter: e.target.value })}>
              <option value=",">쉼표</option>
              <option value={"\t"}>탭</option>
              <option value=";">세미콜론</option>
              <option value="|">세로 막대</option>
              <option value=" ">공백</option>
            </select>
          </label>
          <label>
            건너뛸 줄{" "}
            <input type="number" min={0} style={{ width: 60 }} value={o.skip} onChange={(e) => setO({ ...o, skip: Math.max(0, Number(e.target.value) || 0) })} />
          </label>
        </div>
        <label className="sheet-check">
          <input type="checkbox" checked={o.detect} onChange={(e) => setO({ ...o, detect: e.target.checked })} />
          숫자 · 날짜 형식 알아서 바꾸기 (끄면 모두 텍스트)
        </label>
        <div className="sheet-import__preview">
          <table>
            <tbody>
              {preview.map((r, i) => (
                <tr key={i}>
                  {Array.from({ length: width }, (_, j) => (
                    <td key={j}>{r[j] ?? ""}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <span className="sheet-dialog__hint">데이터를 넣을 위치</span>
        <label className="sheet-check">
          <input type="radio" checked={o.newSheet} onChange={() => setO({ ...o, newSheet: true })} />새 워크시트
        </label>
        <label className="sheet-check">
          <input type="radio" checked={!o.newSheet} onChange={() => setO({ ...o, newSheet: false })} />
          기존 워크시트 (고른 칸부터)
        </label>
      </div>
    </Dialog>
  );
}

// ───────── 부분합 ─────────

export function SubtotalDialog({ wb, s, range, onApply, onRemove, onClose }: { wb: Workbook; s: number; range: Range; onApply: (o: SubtotalOptions) => void; onRemove: () => void; onClose: () => void }) {
  const sheet = wb.sheets[s];
  const cols = Array.from({ length: range.c2 - range.c1 + 1 }, (_, i) => range.c1 + i);
  const label = (c: number) => shownText(wb, sheet, range.r1, c) || `열 ${colLetters(c)}`;
  // 계산할 열: 숫자가 든 마지막 열
  const numeric = cols.filter((c) => getCell(sheet, range.r1 + 1, c)?.value.t === "number");
  const [o, setO] = useState<SubtotalOptions>({ groupCol: range.c1, code: 9, cols: numeric.length ? [numeric[numeric.length - 1]] : [range.c2], replace: true, pageBreaks: false, below: true });
  return (
    <Dialog title="부분합" className="sheet-valid" onClose={onClose} onOk={() => onApply(o)} okDisabled={!o.cols.length} extra={<button onClick={onRemove}>모두 제거</button>}>
      <div className="sheet-form" style={{ minHeight: 0 }}>
        <label>
          그룹화할 항목
          <select value={o.groupCol} onChange={(e) => setO({ ...o, groupCol: Number(e.target.value) })}>
            {cols.map((c) => (
              <option key={c} value={c}>
                {label(c)}
              </option>
            ))}
          </select>
        </label>
        <label>
          사용할 함수
          <select value={o.code} onChange={(e) => setO({ ...o, code: Number(e.target.value) })}>
            {SUBTOTAL_FUNCS.map((f) => (
              <option key={f.code} value={f.code}>
                {f.label}
              </option>
            ))}
          </select>
        </label>
        <span className="sheet-dialog__hint">부분합 계산 항목</span>
        <div className="sheet-dup__list">
          {cols.map((c) => (
            <label key={c} className="sheet-check">
              <input type="checkbox" checked={o.cols.includes(c)} onChange={(e) => setO({ ...o, cols: e.target.checked ? [...o.cols, c].sort((a, b) => a - b) : o.cols.filter((x) => x !== c) })} />
              {label(c)}
            </label>
          ))}
        </div>
        <label className="sheet-check">
          <input type="checkbox" checked={o.replace} onChange={(e) => setO({ ...o, replace: e.target.checked })} />새로운 값으로 대치
        </label>
        <label className="sheet-check">
          <input type="checkbox" checked={o.pageBreaks} onChange={(e) => setO({ ...o, pageBreaks: e.target.checked })} />
          그룹 사이에서 페이지 나누기
        </label>
        <label className="sheet-check">
          <input type="checkbox" checked={o.below} onChange={(e) => setO({ ...o, below: e.target.checked })} />
          데이터 아래에 요약 표시
        </label>
      </div>
    </Dialog>
  );
}

// ───────── 고급 필터 ─────────

export function AdvancedFilterDialog({ list, criteria, onApply, onClose }: { list: string; criteria: string; onApply: (o: { list: string; criteria: string; copyTo: string | null; unique: boolean }) => void; onClose: () => void }) {
  const [copy, setCopy] = useState(false);
  const [l, setL] = useState(list);
  const [c, setC] = useState(criteria);
  const [to, setTo] = useState("");
  const [unique, setUnique] = useState(false);
  return (
    <Dialog title="고급 필터" className="sheet-valid" onClose={onClose} onOk={() => onApply({ list: l, criteria: c, copyTo: copy ? to : null, unique })} okDisabled={!l.trim() || (copy && !to.trim())}>
      <div className="sheet-form" style={{ minHeight: 0 }}>
        <span className="sheet-dialog__hint">결과</span>
        <label className="sheet-check">
          <input type="radio" checked={!copy} onChange={() => setCopy(false)} />
          현재 위치에 필터
        </label>
        <label className="sheet-check">
          <input type="radio" checked={copy} onChange={() => setCopy(true)} />
          다른 장소에 복사
        </label>
        <label>
          목록 범위
          <input autoFocus value={l} onChange={(e) => setL(e.target.value)} />
        </label>
        <label>
          조건 범위 (첫 행은 목록과 같은 머리글)
          <input value={c} onChange={(e) => setC(e.target.value)} placeholder="예: $H$1:$I$3" />
        </label>
        {copy && (
          <label>
            복사 위치
            <input value={to} onChange={(e) => setTo(e.target.value)} placeholder="예: $K$1" />
          </label>
        )}
        <label className="sheet-check">
          <input type="checkbox" checked={unique} onChange={(e) => setUnique(e.target.checked)} />
          동일한 레코드는 하나만
        </label>
      </div>
    </Dialog>
  );
}

// ───────── 통합 ─────────

export function ConsolidateDialog({ initial, onApply, onClose }: { initial: string; onApply: (o: { func: string; refs: string[]; top: boolean; left: boolean; link: boolean }) => void; onClose: () => void }) {
  const [func, setFunc] = useState("sum");
  const [ref, setRef] = useState(initial);
  const [refs, setRefs] = useState<string[]>([]);
  const [pick, setPick] = useState<number | null>(null);
  const [top, setTop] = useState(true);
  const [left, setLeft] = useState(true);
  const [link, setLink] = useState(false);
  const add = () => {
    const t = ref.trim();
    if (!t || refs.includes(t)) return;
    setRefs([...refs, t]);
  };
  return (
    <Dialog title="통합" className="sheet-valid" onClose={onClose} onOk={() => onApply({ func, refs: refs.length ? refs : ref.trim() ? [ref.trim()] : [], top, left, link })} okDisabled={!refs.length && !ref.trim()}>
      <div className="sheet-form" style={{ minHeight: 0 }}>
        <label>
          함수
          <select value={func} onChange={(e) => setFunc(e.target.value)}>
            {CONSOLIDATE_FUNCS.map((f) => (
              <option key={f.key} value={f.key}>
                {f.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          참조 (예: 1월!$A$1:$C$10)
          <input value={ref} onChange={(e) => setRef(e.target.value)} onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), e.stopPropagation(), add())} />
        </label>
        <div className="sheet-dup__row">
          <button onClick={add}>추가</button>
          <button disabled={pick === null} onClick={() => pick !== null && (setRefs(refs.filter((_, i) => i !== pick)), setPick(null))}>
            삭제
          </button>
        </div>
        <div className="sheet-macro__list" style={{ height: 100 }} role="listbox" aria-label="모든 참조 영역">
          {refs.map((r, i) => (
            <button key={r} role="option" aria-selected={pick === i} className={pick === i ? "is-on" : ""} onClick={() => (setPick(i), setRef(r))}>
              {r}
            </button>
          ))}
        </div>
        <span className="sheet-dialog__hint">사용할 레이블</span>
        <label className="sheet-check">
          <input type="checkbox" checked={top} onChange={(e) => setTop(e.target.checked)} />첫 행
        </label>
        <label className="sheet-check">
          <input type="checkbox" checked={left} onChange={(e) => setLeft(e.target.checked)} />
          왼쪽 열
        </label>
        <label className="sheet-check">
          <input type="checkbox" checked={link} onChange={(e) => setLink(e.target.checked)} />
          원본 데이터에 연결 (수식으로)
        </label>
      </div>
    </Dialog>
  );
}

// ───────── 목표값 찾기 ─────────

export function GoalSeekDialog({ initial, onApply, onClose }: { initial: string; onApply: (set: string, value: number, change: string) => void; onClose: () => void }) {
  const [set, setSet] = useState(initial);
  const [value, setValue] = useState("");
  const [change, setChange] = useState("");
  const ok = set.trim() && change.trim() && value.trim() !== "" && Number.isFinite(Number(value));
  return (
    <Dialog title="목표값 찾기" className="sheet-valid" onClose={onClose} onOk={() => ok && onApply(set.trim(), Number(value), change.trim())} okDisabled={!ok}>
      <div className="sheet-form" style={{ minHeight: 0 }}>
        <label>
          수식 셀
          <input value={set} onChange={(e) => setSet(e.target.value)} />
        </label>
        <label>
          찾는 값
          <input autoFocus value={value} onChange={(e) => setValue(e.target.value)} />
        </label>
        <label>
          값을 바꿀 셀
          <input value={change} onChange={(e) => setChange(e.target.value)} />
        </label>
      </div>
    </Dialog>
  );
}

export function GoalSeekStatus({ set, found, target, value, onKeep, onCancel }: { set: string; found: boolean; target: number; value: number | null; onKeep: () => void; onCancel: () => void }) {
  return (
    <Dialog title="목표값 찾기 상태" className="sheet-valid" onClose={onCancel} onOk={onKeep}>
      <div className="sheet-form" style={{ minHeight: 0 }}>
        <span>{found ? `셀 ${set}에 대한 값 찾기\n답을 찾았습니다.` : `셀 ${set}에 대한 값 찾기\n답을 찾지 못했을 수 있습니다.`}</span>
        <span>목표값: {target}</span>
        <span>현재값: {value ?? "-"}</span>
        <span className="sheet-dialog__hint">[확인]을 누르면 바뀐 값을 그대로 두고, [취소]를 누르면 되돌립니다.</span>
      </div>
    </Dialog>
  );
}

// ───────── 시나리오 관리자 ─────────

const parseCells = (text: string): { r: number; c: number }[] | null => {
  const out: { r: number; c: number }[] = [];
  for (const part of text.split(/[,;]/).map((x) => x.trim().replace(/\$/g, "")).filter(Boolean)) {
    const rg = parseRangeName(part);
    if (!rg) return null;
    for (let r = rg.r1; r <= rg.r2; r++) for (let c = rg.c1; c <= rg.c2; c++) out.push({ r, c });
  }
  return out.length && out.length <= 32 ? out : null;
};

export function ScenarioManager({ wb, s, selection, onChange, onShow, onSummary, onClose }: { wb: Workbook; s: number; selection: string; onChange: (list: Scenario[]) => void; onShow: (sc: Scenario) => void; onSummary: (results: { r: number; c: number }[]) => void; onClose: () => void }) {
  const sheet = wb.sheets[s];
  const list = sheet.scenarios ?? [];
  const [pick, setPick] = useState(list.length ? 0 : -1);
  const [edit, setEdit] = useState<{ index: number; name: string; cells: string; comment: string; values: string[] | null; locked: boolean; hidden: boolean } | null>(null);
  const [summary, setSummary] = useState<string | null>(null);
  const cur = list[pick];
  const startEdit = (index: number) => {
    const sc = list[index];
    setEdit(sc ? { index, name: sc.name, cells: sc.cells.map((c) => cellName(c.row, c.col)).join(","), comment: sc.comment ?? "", values: null, locked: !!sc.locked, hidden: !!sc.hidden } : { index: -1, name: "", cells: selection, comment: `만든 날짜: ${new Date().toLocaleDateString("ko-KR")}`, values: null, locked: true, hidden: false });
  };
  if (summary !== null)
    return (
      <Dialog
        title="시나리오 요약"
        className="sheet-valid"
        onClose={() => setSummary(null)}
        onOk={() => {
          const cells = summary.trim() ? parseCells(summary) : [];
          if (cells) onSummary(cells);
        }}
        okDisabled={!!summary.trim() && !parseCells(summary)}
      >
        <div className="sheet-form" style={{ minHeight: 0 }}>
          <label>
            결과 셀 (쉼표로 여러 개)
            <input autoFocus value={summary} onChange={(e) => setSummary(e.target.value)} />
          </label>
        </div>
      </Dialog>
    );
  if (edit) {
    const cells = parseCells(edit.cells);
    if (edit.values) {
      return (
        <Dialog
          title="시나리오 값"
          className="sheet-valid"
          onClose={() => setEdit({ ...edit, values: null })}
          onOk={() => {
            const sc: Scenario = { name: edit.name, cells: cells!.map((p, i) => ({ row: p.r, col: p.c, value: edit.values![i] ?? "" })), comment: edit.comment || undefined, locked: edit.locked || undefined, hidden: edit.hidden || undefined, user: undefined };
            const next = edit.index >= 0 ? list.map((x, i) => (i === edit.index ? sc : x)) : [...list, sc];
            onChange(next);
            setPick(edit.index >= 0 ? edit.index : next.length - 1);
            setEdit(null);
          }}
        >
          <div className="sheet-form" style={{ minHeight: 0 }}>
            <span className="sheet-dialog__hint">각 변경 셀의 값을 입력하십시오.</span>
            {cells!.map((p, i) => (
              <label key={i}>
                {cellName(p.r, p.c)}
                <input value={edit.values![i] ?? ""} onChange={(e) => setEdit({ ...edit, values: edit.values!.map((v, k) => (k === i ? e.target.value : v)) })} />
              </label>
            ))}
          </div>
        </Dialog>
      );
    }
    const dup = list.some((x, i) => i !== edit.index && x.name === edit.name);
    return (
      <Dialog
        title={edit.index >= 0 ? "시나리오 편집" : "시나리오 추가"}
        className="sheet-valid"
        onClose={() => setEdit(null)}
        onOk={() => {
          if (!cells || !edit.name.trim() || dup) return;
          const old = list[edit.index];
          const values = cells.map((p) => old?.cells.find((c) => c.row === p.r && c.col === p.c)?.value ?? (() => {
            const v = getCell(sheet, p.r, p.c)?.value;
            return v && "v" in v ? String(v.v) : "";
          })());
          setEdit({ ...edit, values });
        }}
        okDisabled={!cells || !edit.name.trim() || dup}
      >
        <div className="sheet-form" style={{ minHeight: 0 }}>
          <label>
            시나리오 이름
            <input autoFocus value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} />
          </label>
          <label>
            변경 셀 (최대 32개, 쉼표로)
            <input value={edit.cells} onChange={(e) => setEdit({ ...edit, cells: e.target.value })} />
          </label>
          <label>
            설명
            <textarea rows={3} value={edit.comment} onChange={(e) => setEdit({ ...edit, comment: e.target.value })} />
          </label>
          <label className="sheet-check">
            <input type="checkbox" checked={edit.locked} onChange={(e) => setEdit({ ...edit, locked: e.target.checked })} />
            변경 금지
          </label>
          <label className="sheet-check">
            <input type="checkbox" checked={edit.hidden} onChange={(e) => setEdit({ ...edit, hidden: e.target.checked })} />
            숨기기
          </label>
          {dup && <span className="sheet-dialog__error">같은 이름의 시나리오가 있습니다.</span>}
        </div>
      </Dialog>
    );
  }
  return (
    <Dialog title="시나리오 관리자" className="sheet-names" onClose={onClose} onOk={onClose} okLabel="닫기">
      <div className="sheet-scen">
        <div className="sheet-macro__list" role="listbox" aria-label="시나리오">
          {list.map((sc, i) => (
            <button key={i} role="option" aria-selected={pick === i} className={pick === i ? "is-on" : ""} onClick={() => setPick(i)} onDoubleClick={() => onShow(sc)}>
              {sc.name}
            </button>
          ))}
          {!list.length && <span className="sheet-dialog__hint">정의된 시나리오가 없습니다. 시나리오를 추가하려면 [추가]를 누르세요.</span>}
        </div>
        <div className="sheet-scen__buttons">
          <button onClick={() => startEdit(-1)}>추가</button>
          <button disabled={!cur} onClick={() => (onChange(list.filter((_, i) => i !== pick)), setPick(-1))}>
            삭제
          </button>
          <button disabled={!cur} onClick={() => startEdit(pick)}>
            편집
          </button>
          <button disabled={!list.length} onClick={() => setSummary("")}>
            요약
          </button>
          <button disabled={!cur} onClick={() => cur && onShow(cur)}>
            표시
          </button>
        </div>
      </div>
      {cur && (
        <div className="sheet-form" style={{ minHeight: 0 }}>
          <span className="sheet-dialog__hint">변경 셀: {cur.cells.map((c) => cellName(c.row, c.col)).join(", ")}</span>
          {cur.comment && <span className="sheet-dialog__hint">설명: {cur.comment}</span>}
        </div>
      )}
    </Dialog>
  );
}

// ───────── 데이터 표 ─────────

export function DataTableDialog({ onApply, onClose }: { onApply: (row: string | null, col: string | null) => void; onClose: () => void }) {
  const [row, setRow] = useState("");
  const [col, setCol] = useState("");
  return (
    <Dialog title="데이터 테이블" className="sheet-valid" onClose={onClose} onOk={() => onApply(row.trim() || null, col.trim() || null)} okDisabled={!row.trim() && !col.trim()}>
      <div className="sheet-form" style={{ minHeight: 0 }}>
        <span className="sheet-dialog__hint">표 전체(수식 행 · 입력 값 열 포함)를 고른 뒤 입력 셀을 넣으세요.</span>
        <label>
          행 입력 셀
          <input autoFocus value={row} onChange={(e) => setRow(e.target.value)} />
        </label>
        <label>
          열 입력 셀
          <input value={col} onChange={(e) => setCol(e.target.value)} />
        </label>
      </div>
    </Dialog>
  );
}

// ───────── 예측 시트 ─────────

export function ForecastDialog({ timeline, values, last, step, dates, onApply, onClose }: { timeline: string; values: string; last: number; step: number; dates: boolean; onApply: (o: ForecastOptions) => void; onClose: () => void }) {
  const toText = (v: number) => {
    if (!dates) return String(v);
    const d = new Date(Date.UTC(1899, 11, 30) + v * 86400000);
    return d.toISOString().slice(0, 10);
  };
  const fromText = (t: string) => {
    if (!dates) return Number(t);
    const d = Date.parse(t);
    return Number.isNaN(d) ? NaN : Math.round((d - Date.UTC(1899, 11, 30)) / 86400000);
  };
  const [end, setEnd] = useState(toText(last + step * 10));
  const [conf, setConf] = useState(95);
  const [useConf, setUseConf] = useState(true);
  const [season, setSeason] = useState<"auto" | number>("auto");
  const [chart, setChart] = useState<"line" | "column">("line");
  const endV = fromText(end);
  return (
    <Dialog
      title="예측 워크시트 만들기"
      className="sheet-valid"
      onClose={onClose}
      onOk={() => onApply({ timeline, values, end: endV, confidence: useConf ? conf / 100 : null, season: season === "auto" ? undefined : season, chart })}
      okDisabled={!Number.isFinite(endV) || endV <= last}
      okLabel="만들기"
    >
      <div className="sheet-form" style={{ minHeight: 0 }}>
        <span className="sheet-dialog__hint">
          타임라인 {timeline} · 값 {values}
        </span>
        <div className="sheet-dup__row">
          <label className="sheet-check">
            <input type="radio" checked={chart === "line"} onChange={() => setChart("line")} />
            꺾은선형
          </label>
          <label className="sheet-check">
            <input type="radio" checked={chart === "column"} onChange={() => setChart("column")} />
            세로 막대형
          </label>
        </div>
        <label>
          예측 종료 ({dates ? "날짜" : "숫자"})
          <input value={end} onChange={(e) => setEnd(e.target.value)} />
        </label>
        <label className="sheet-check">
          <input type="checkbox" checked={useConf} onChange={(e) => setUseConf(e.target.checked)} />
          신뢰 구간
          <input type="number" min={1} max={99} style={{ width: 60 }} disabled={!useConf} value={conf} onChange={(e) => setConf(Math.min(99, Math.max(1, Number(e.target.value) || 95)))} />%
        </label>
        <div className="sheet-dup__row">
          <span>계절성</span>
          <label className="sheet-check">
            <input type="radio" checked={season === "auto"} onChange={() => setSeason("auto")} />
            자동으로 검색
          </label>
          <label className="sheet-check">
            <input type="radio" checked={season !== "auto"} onChange={() => setSeason(12)} />
            수동 설정
          </label>
          {season !== "auto" && <input type="number" min={0} max={8760} style={{ width: 70 }} value={season} onChange={(e) => setSeason(Math.max(0, Number(e.target.value) || 0))} />}
        </div>
      </div>
    </Dialog>
  );
}
