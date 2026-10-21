/** 홈 › 찾기 및 선택 › 이동 · 이동 옵션, 홈 › 채우기 › 계열 */
import { useState } from "react";
import { Range, Workbook } from "../../../types/sheet";
import { Dialog } from "./DataDialogs";
import { Calc, extent, getCell, getRow, parseRangeName, putCell, recalc, updateSheet } from "./model";
import { currentRegion } from "./ops";
import { dependentsOf, refsOf } from "./audit";
import { shownText } from "./data";

export interface SpecialOptions {
  kind: "notes" | "constants" | "formulas" | "blanks" | "currentRegion" | "currentArray" | "rowDiff" | "colDiff" | "precedents" | "dependents" | "lastCell" | "visible" | "conditional" | "validation";
  types?: { numbers: boolean; text: boolean; logical: boolean; errors: boolean };
  /** 참조: 직접만 · 모든 수준 */
  all?: boolean;
  /** 조건부 서식 · 유효성: 고른 칸과 같은 규칙만 */
  same?: boolean;
}

/** 칸 집합 → 범위들 (행마다 이어진 칸, 같은 열 폭이 이어진 행은 합친다) */
export function toRanges(cells: { r: number; c: number }[], limit = 4000): Range[] {
  const byRow = new Map<number, number[]>();
  for (const { r, c } of cells) {
    const list = byRow.get(r) ?? [];
    list.push(c);
    byRow.set(r, list);
  }
  const runs: Range[] = [];
  for (const r of [...byRow.keys()].sort((a, b) => a - b)) {
    const cs = [...new Set(byRow.get(r))].sort((a, b) => a - b);
    let start = cs[0];
    for (let i = 1; i <= cs.length; i++) {
      if (i < cs.length && cs[i] === cs[i - 1] + 1) continue;
      runs.push({ r1: r, r2: r, c1: start, c2: cs[i - 1] });
      start = cs[i];
    }
  }
  // 위아래로 같은 열 폭이면 합치기
  const out: Range[] = [];
  const open = new Map<string, Range>();
  for (const rg of runs) {
    const key = `${rg.c1}:${rg.c2}`;
    const prev = open.get(key);
    if (prev && prev.r2 === rg.r1 - 1) prev.r2 = rg.r1;
    else {
      const fresh = { ...rg };
      out.push(fresh);
      open.set(key, fresh);
    }
  }
  return out.slice(0, limit);
}

const inAny = (rgs: Range[], r: number, c: number) => rgs.some((x) => r >= x.r1 && r <= x.r2 && c >= x.c1 && c <= x.c2);

/** 이동 옵션: 조건에 맞는 칸들 (within 이 있으면 그 안에서, 없으면 시트에서) */
export function specialCells(wb: Workbook, s: number, o: SpecialOptions, within: Range[] | null, active: { r: number; c: number }): Range[] {
  const sheet = wb.sheets[s];
  const ext = extent(sheet);
  const used: Range = { r1: 0, c1: 0, r2: Math.max(0, ext.rows - 1), c2: Math.max(0, ext.cols - 1) };
  const scope = within ?? [used];
  const inScope = (r: number, c: number) => inAny(scope, r, c);
  const cells: { r: number; c: number }[] = [];
  const t = o.types ?? { numbers: true, text: true, logical: true, errors: true };
  const typeOk = (v: { t: string }) => (v.t === "number" && t.numbers) || (v.t === "text" && t.text) || (v.t === "bool" && t.logical) || (v.t === "error" && t.errors);
  switch (o.kind) {
    case "notes":
      for (const n of sheet.notes ?? []) if (inScope(n.row, n.col)) cells.push({ r: n.row, c: n.col });
      break;
    case "constants":
    case "formulas":
      for (const row of sheet.rows)
        for (const cell of row.cells) {
          if (!inScope(row.index, cell.col)) continue;
          if (o.kind === "formulas" ? !cell.formula : cell.formula || cell.value.t === "empty") continue;
          if (typeOk(cell.value)) cells.push({ r: row.index, c: cell.col });
        }
      break;
    case "blanks":
      for (const rg of scope)
        for (let r = rg.r1; r <= Math.min(rg.r2, used.r2); r++)
          for (let c = rg.c1; c <= Math.min(rg.c2, used.c2); c++) {
            const cell = getCell(sheet, r, c);
            if (!cell || (cell.value.t === "empty" && !cell.formula)) cells.push({ r, c });
          }
      break;
    case "currentRegion":
      return [currentRegion(sheet, active.r, active.c)];
    case "currentArray": {
      for (const row of sheet.rows)
        for (const cell of row.cells)
          if (cell.array) {
            const rg = parseRangeName(cell.array);
            if (rg && inAny([rg], active.r, active.c)) return [rg];
          }
      return [];
    }
    case "rowDiff":
    case "colDiff": {
      // 행(열)마다 고른 칸과 같은 열(행)의 값을 기준으로 다른 칸
      for (const rg of scope)
        if (o.kind === "rowDiff") {
          for (let r = rg.r1; r <= Math.min(rg.r2, used.r2); r++) {
            const base = shownText(wb, sheet, r, active.c);
            for (let c = rg.c1; c <= Math.min(rg.c2, used.c2); c++) if (c !== active.c && shownText(wb, sheet, r, c) !== base) cells.push({ r, c });
          }
        } else {
          for (let c = rg.c1; c <= Math.min(rg.c2, used.c2); c++) {
            const base = shownText(wb, sheet, active.r, c);
            for (let r = rg.r1; r <= Math.min(rg.r2, used.r2); r++) if (r !== active.r && shownText(wb, sheet, r, c) !== base) cells.push({ r, c });
          }
        }
      break;
    }
    case "precedents":
    case "dependents": {
      const calc = new Calc(wb);
      const seen = new Set<string>();
      let frontier = scope.flatMap((rg) => {
        const out: { r: number; c: number }[] = [];
        for (let r = rg.r1; r <= Math.min(rg.r2, used.r2); r++) for (let c = rg.c1; c <= Math.min(rg.c2, used.c2); c++) out.push({ r, c });
        return out;
      });
      if (!within) frontier = [active];
      for (let depth = 0; depth < (o.all ? 50 : 1) && frontier.length; depth++) {
        const next: { r: number; c: number }[] = [];
        for (const p of frontier) {
          if (o.kind === "precedents") {
            const f = getCell(sheet, p.r, p.c)?.formula;
            if (!f) continue;
            for (const a of refsOf(wb, calc, f, s, p.r, p.c)) {
              if (a.sheet !== s) continue;
              for (let r = a.range.r1; r <= Math.min(a.range.r2, used.r2); r++)
                for (let c = a.range.c1; c <= Math.min(a.range.c2, used.c2); c++) {
                  const k = `${r}:${c}`;
                  if (seen.has(k)) continue;
                  seen.add(k);
                  cells.push({ r, c });
                  next.push({ r, c });
                }
            }
          } else {
            for (const d of dependentsOf(wb, calc, s, p.r, p.c)) {
              if (d.sheet !== s) continue;
              const k = `${d.r}:${d.c}`;
              if (seen.has(k)) continue;
              seen.add(k);
              cells.push({ r: d.r, c: d.c });
              next.push({ r: d.r, c: d.c });
            }
          }
        }
        frontier = next;
      }
      break;
    }
    case "lastCell":
      return [{ r1: used.r2, c1: used.c2, r2: used.r2, c2: used.c2 }];
    case "visible": {
      // 숨긴 행 · 열을 뺀 범위들
      const out: Range[] = [];
      const colHidden = (c: number) => sheet.cols.some((x) => c >= x.min && c <= x.max && (x.hidden || x.width === 0));
      for (const rg of scope) {
        const rowsVis: [number, number][] = [];
        for (let r = rg.r1; r <= Math.min(rg.r2, Math.max(used.r2, rg.r1)); r++) {
          const hidden = !!getRow(sheet, r)?.hidden;
          const last = rowsVis[rowsVis.length - 1];
          if (hidden) continue;
          if (last && last[1] === r - 1) last[1] = r;
          else rowsVis.push([r, r]);
        }
        const colsVis: [number, number][] = [];
        for (let c = rg.c1; c <= Math.min(rg.c2, Math.max(used.c2, rg.c1)); c++) {
          if (colHidden(c)) continue;
          const last = colsVis[colsVis.length - 1];
          if (last && last[1] === c - 1) last[1] = c;
          else colsVis.push([c, c]);
        }
        for (const [r1, r2] of rowsVis) for (const [c1, c2] of colsVis) out.push({ r1, r2, c1, c2 });
      }
      return out;
    }
    case "conditional":
    case "validation": {
      const lists = o.kind === "conditional" ? (sheet.conditional ?? []).map((x) => x.ranges) : (sheet.validations ?? []).map((x) => x.ranges);
      const pick = o.same ? lists.filter((rgs) => inAny(rgs, active.r, active.c)) : lists;
      const out: Range[] = [];
      for (const rgs of pick) for (const rg of rgs) if (!within || within.some((w) => rg.r1 <= w.r2 && w.r1 <= rg.r2 && rg.c1 <= w.c2 && w.c1 <= rg.c2)) out.push(rg);
      return out;
    }
  }
  return toRanges(cells);
}

export function GotoDialog({ names, onApply, onSpecial, onClose }: { names: string[]; onApply: (ref: string) => void; onSpecial: () => void; onClose: () => void }) {
  const [ref, setRef] = useState("");
  return (
    <Dialog title="이동" className="sheet-valid" onClose={onClose} onOk={() => ref.trim() && onApply(ref.trim())} okDisabled={!ref.trim()} extra={<button onClick={onSpecial}>옵션…</button>}>
      <div className="sheet-form" style={{ minHeight: 0 }}>
        <span className="sheet-dialog__hint">이동</span>
        <div className="sheet-macro__list" style={{ height: 120 }} role="listbox">
          {names.map((n) => (
            <button key={n} role="option" aria-selected={ref === n} className={ref === n ? "is-on" : ""} onClick={() => setRef(n)} onDoubleClick={() => onApply(n)}>
              {n}
            </button>
          ))}
          {!names.length && <span className="sheet-dialog__hint">정의된 이름이 없습니다.</span>}
        </div>
        <label>
          참조 (예: B5, 시트2!A1:C9, 이름)
          <input autoFocus value={ref} onChange={(e) => setRef(e.target.value)} />
        </label>
      </div>
    </Dialog>
  );
}

export function GotoSpecialDialog({ onApply, onClose }: { onApply: (o: SpecialOptions) => void; onClose: () => void }) {
  const [kind, setKind] = useState<SpecialOptions["kind"]>("constants");
  const [types, setTypes] = useState({ numbers: true, text: true, logical: true, errors: true });
  const [all, setAll] = useState(false);
  const [same, setSame] = useState(false);
  const radio = (k: SpecialOptions["kind"], label: string) => (
    <label key={k} className="sheet-check">
      <input type="radio" name="special" checked={kind === k} onChange={() => setKind(k)} />
      {label}
    </label>
  );
  return (
    <Dialog title="이동 옵션" className="sheet-goto" onClose={onClose} onOk={() => onApply({ kind, types, all, same })}>
      <div className="sheet-goto__grid">
        <div className="sheet-form" style={{ minHeight: 0 }}>
          {radio("notes", "메모")}
          {radio("constants", "상수")}
          {radio("formulas", "수식")}
          <div className="sheet-goto__sub">
            {(["numbers", "text", "logical", "errors"] as const).map((k) => (
              <label key={k} className="sheet-check">
                <input type="checkbox" disabled={kind !== "constants" && kind !== "formulas"} checked={types[k]} onChange={(e) => setTypes({ ...types, [k]: e.target.checked })} />
                {k === "numbers" ? "숫자" : k === "text" ? "텍스트" : k === "logical" ? "논리값" : "오류"}
              </label>
            ))}
          </div>
          {radio("blanks", "빈 셀")}
          {radio("currentRegion", "현재 셀이 있는 영역")}
          {radio("currentArray", "현재 셀이 있는 배열")}
        </div>
        <div className="sheet-form" style={{ minHeight: 0 }}>
          {radio("rowDiff", "동일 행에서 값이 다른 셀")}
          {radio("colDiff", "동일 열에서 값이 다른 셀")}
          {radio("precedents", "참조되는 셀")}
          {radio("dependents", "참조하는 셀")}
          <div className="sheet-goto__sub">
            <label className="sheet-check">
              <input type="radio" name="level" disabled={kind !== "precedents" && kind !== "dependents"} checked={!all} onChange={() => setAll(false)} />
              직접 연관된 셀만
            </label>
            <label className="sheet-check">
              <input type="radio" name="level" disabled={kind !== "precedents" && kind !== "dependents"} checked={all} onChange={() => setAll(true)} />
              연관된 모든 셀
            </label>
          </div>
          {radio("lastCell", "마지막 데이터 셀")}
          {radio("visible", "화면에 보이는 셀만")}
          {radio("conditional", "조건부 서식")}
          {radio("validation", "데이터 유효성")}
          <div className="sheet-goto__sub">
            <label className="sheet-check">
              <input type="radio" name="same" disabled={kind !== "conditional" && kind !== "validation"} checked={!same} onChange={() => setSame(false)} />
              모두
            </label>
            <label className="sheet-check">
              <input type="radio" name="same" disabled={kind !== "conditional" && kind !== "validation"} checked={same} onChange={() => setSame(true)} />
              조건 일치
            </label>
          </div>
        </div>
      </div>
    </Dialog>
  );
}

// ───────── 채우기 › 계열 ─────────

export interface SeriesOptions {
  /** 계열 방향: 행(오른쪽으로) · 열(아래로) */
  byRows: boolean;
  type: "linear" | "growth" | "date";
  unit: "day" | "weekday" | "month" | "year";
  step: number;
  stop?: number;
  trend: boolean;
}

const serialToDate = (v: number) => new Date(Date.UTC(1899, 11, 30) + Math.round(v) * 86400000);
const dateToSerial = (d: Date) => Math.round((d.getTime() - Date.UTC(1899, 11, 30)) / 86400000);

function addDate(v: number, unit: SeriesOptions["unit"], n: number): number {
  if (unit === "day") return v + n;
  if (unit === "weekday") {
    let d = Math.round(v);
    let left = Math.abs(n);
    const dir = Math.sign(n) || 1;
    while (left > 0) {
      d += dir;
      const wd = serialToDate(d).getUTCDay();
      if (wd !== 0 && wd !== 6) left--;
    }
    return d;
  }
  const dt = serialToDate(v);
  if (unit === "month") dt.setUTCMonth(dt.getUTCMonth() + n);
  else dt.setUTCFullYear(dt.getUTCFullYear() + n);
  return dateToSerial(dt);
}

/** 범위의 행(또는 열)마다 첫 값에서 단계 값만큼 채운다. 추세면 처음 값들로 최적 직선(지수)을 맞춰 모두 채운다 */
export function fillSeries(wb: Workbook, s: number, rg: Range, o: SeriesOptions): Workbook {
  const sheet = wb.sheets[s];
  const lines: { r: number; c: number }[][] = [];
  if (o.byRows) for (let r = rg.r1; r <= rg.r2; r++) lines.push(Array.from({ length: rg.c2 - rg.c1 + 1 }, (_, i) => ({ r, c: rg.c1 + i })));
  else for (let c = rg.c1; c <= rg.c2; c++) lines.push(Array.from({ length: rg.r2 - rg.r1 + 1 }, (_, i) => ({ r: rg.r1 + i, c })));
  const writes: { r: number; c: number; v: number; style: number }[] = [];
  for (const line of lines) {
    const first = getCell(sheet, line[0].r, line[0].c);
    if (first?.value.t !== "number") continue;
    const style = first.style;
    if (o.trend) {
      // 처음에 이어진 숫자들로 맞추기
      const known: number[] = [];
      for (const p of line) {
        const v = getCell(sheet, p.r, p.c)?.value;
        if (v?.t !== "number") break;
        known.push(v.v);
      }
      const n = known.length;
      const growth = o.type === "growth" && known.every((x) => x > 0);
      const ys = growth ? known.map(Math.log) : known;
      const mx = (n - 1) / 2;
      const my = ys.reduce((a, b) => a + b, 0) / n;
      let sxy = 0;
      let sxx = 0;
      ys.forEach((y, i) => {
        sxy += (i - mx) * (y - my);
        sxx += (i - mx) ** 2;
      });
      const slope = n > 1 && sxx ? sxy / sxx : o.step;
      line.forEach((p, i) => {
        const y = my + slope * (i - mx);
        writes.push({ ...p, v: growth ? Math.exp(y) : y, style });
      });
      continue;
    }
    let v = first.value.v;
    for (let i = 1; i < line.length; i++) {
      v = o.type === "growth" ? v * o.step : o.type === "date" ? addDate(v, o.unit, o.step) : v + o.step;
      if (o.stop !== undefined && (o.step >= 0 ? v > o.stop : v < o.stop)) break;
      writes.push({ ...line[i], v: Number(v.toPrecision(15)), style });
    }
  }
  if (!writes.length) return wb;
  return recalc(updateSheet(wb, s, (sh) => writes.reduce((x, w) => putCell(x, w.r, w.c, (old) => ({ col: w.c, value: { t: "number", v: w.v }, style: old && old.style ? old.style : w.style })), sh)));
}

export function SeriesDialog({ byRows, onApply, onClose }: { byRows: boolean; onApply: (o: SeriesOptions) => void; onClose: () => void }) {
  const [o, setO] = useState<SeriesOptions>({ byRows, type: "linear", unit: "day", step: 1, trend: false });
  const [stop, setStop] = useState("");
  return (
    <Dialog title="연속 데이터" className="sheet-valid" onClose={onClose} onOk={() => onApply({ ...o, stop: stop.trim() === "" ? undefined : Number(stop) })} okDisabled={stop.trim() !== "" && !Number.isFinite(Number(stop))}>
      <div className="sheet-goto__grid">
        <div className="sheet-form" style={{ minHeight: 0 }}>
          <span className="sheet-dialog__hint">방향</span>
          <label className="sheet-check">
            <input type="radio" checked={o.byRows} onChange={() => setO({ ...o, byRows: true })} />행
          </label>
          <label className="sheet-check">
            <input type="radio" checked={!o.byRows} onChange={() => setO({ ...o, byRows: false })} />열
          </label>
          <label className="sheet-check">
            <input type="checkbox" checked={o.trend} onChange={(e) => setO({ ...o, trend: e.target.checked })} />
            추세
          </label>
        </div>
        <div className="sheet-form" style={{ minHeight: 0 }}>
          <span className="sheet-dialog__hint">유형</span>
          {([["linear", "선형"], ["growth", "급수"], ["date", "날짜"]] as const).map(([k, l]) => (
            <label key={k} className="sheet-check">
              <input type="radio" checked={o.type === k} onChange={() => setO({ ...o, type: k })} />
              {l}
            </label>
          ))}
        </div>
        <div className="sheet-form" style={{ minHeight: 0 }}>
          <span className="sheet-dialog__hint">날짜 단위</span>
          {([["day", "일"], ["weekday", "평일"], ["month", "월"], ["year", "년"]] as const).map(([k, l]) => (
            <label key={k} className="sheet-check">
              <input type="radio" disabled={o.type !== "date"} checked={o.unit === k} onChange={() => setO({ ...o, unit: k })} />
              {l}
            </label>
          ))}
        </div>
      </div>
      <div className="sheet-dup__row">
        <label>
          단계 값{" "}
          <input type="number" style={{ width: 90 }} value={o.step} onChange={(e) => setO({ ...o, step: Number(e.target.value) })} />
        </label>
        <label>
          종료 값{" "}
          <input style={{ width: 90 }} value={stop} onChange={(e) => setStop(e.target.value)} />
        </label>
      </div>
    </Dialog>
  );
}
