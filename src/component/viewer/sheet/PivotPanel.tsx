import { useState } from "react";
import { PivotTable, Workbook } from "../../../types/sheet";
import { fieldItems, funcLabel, numericField, pivotSource, PIVOT_FUNCS } from "./pivot";
import { Dialog } from "./DataDialogs";

type Area = "filters" | "cols" | "rows" | "values";
const AREAS: { key: Area; label: string }[] = [
  { key: "filters", label: "필터" },
  { key: "cols", label: "열" },
  { key: "rows", label: "행" },
  { key: "values", label: "값" },
];

/** 피벗 테이블 필드 목록 (오른쪽 창) */
export default function PivotPanel({ wb, pivot, onChange, onClose }: { wb: Workbook; pivot: PivotTable; onChange: (patch: Partial<PivotTable>) => void; onClose: () => void }) {
  const fields = pivotSource(wb, pivot)?.fields ?? [];
  const [openFilter, setOpenFilter] = useState<string | null>(null);
  const hiddenOf = (f: string) => pivot.hidden?.find((h) => h.field === f)?.items ?? [];
  const setHidden = (f: string, items: string[]) => onChange({ hidden: [...(pivot.hidden ?? []).filter((h) => h.field !== f), ...(items.length ? [{ field: f, items }] : [])] });
  const where = (f: string): Area | null =>
    pivot.rows.includes(f) ? "rows" : pivot.cols.includes(f) ? "cols" : pivot.filters.some((x) => x.field === f) ? "filters" : pivot.values.some((x) => x.field === f) ? "values" : null;
  const without = (f: string) => ({ rows: pivot.rows.filter((x) => x !== f), cols: pivot.cols.filter((x) => x !== f), filters: pivot.filters.filter((x) => x.field !== f), values: pivot.values.filter((x) => x.field !== f) });
  const moveTo = (f: string, area: Area | null) => {
    const base = without(f);
    if (area === "rows") base.rows.push(f);
    if (area === "cols") base.cols.push(f);
    if (area === "filters") base.filters.push({ field: f });
    if (area === "values") base.values.push({ field: f, func: numericField(wb, pivot, f) ? "sum" : "count" });
    onChange(base);
  };
  const reorder = (area: Area, i: number, d: -1 | 1) => {
    const list = [...(pivot[area] as unknown[])];
    const j = i + d;
    if (j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    onChange({ [area]: list } as Partial<PivotTable>);
  };
  const label = (area: Area, i: number) => {
    if (area === "values") {
      const v = pivot.values[i];
      return v.name || `${funcLabel(v.func)} : ${v.field}`;
    }
    if (area === "filters") return pivot.filters[i].field;
    return (pivot[area] as string[])[i];
  };
  return (
    <aside className="pivot-panel" aria-label="피벗 테이블 필드">
      <div className="pivot-panel__head">
        <b>피벗 테이블 필드</b>
        <button onClick={onClose} aria-label="닫기">
          ×
        </button>
      </div>
      <span className="pivot-panel__hint">보고서에 추가할 필드 선택:</span>
      <div className="pivot-panel__fields">
        {fields.map((f) => (
          <label key={f} className="sheet-check">
            <input type="checkbox" checked={!!where(f)} onChange={(e) => moveTo(f, e.target.checked ? (numericField(wb, pivot, f) ? "values" : "rows") : null)} />
            {f}
          </label>
        ))}
      </div>
      <span className="pivot-panel__hint">아래 영역 사이에 필드를 옮기세요:</span>
      <div className="pivot-panel__areas">
        {AREAS.map((a) => (
          <div key={a.key} className="pivot-panel__area">
            <div className="pivot-panel__area-title">{a.label}</div>
            {(pivot[a.key] as unknown[]).map((_, i) => {
              const field = a.key === "values" ? pivot.values[i].field : a.key === "filters" ? pivot.filters[i].field : (pivot[a.key] as string[])[i];
              return (
                <div key={i} className="pivot-panel__item">
                  <span title={label(a.key, i)}>{label(a.key, i)}</span>
                  {a.key === "values" && (
                    <select value={pivot.values[i].func} aria-label="값 요약 방법" onChange={(e) => onChange({ values: pivot.values.map((v, k) => (k === i ? { ...v, func: e.target.value, name: undefined } : v)) })}>
                      {PIVOT_FUNCS.map((f) => (
                        <option key={f.func} value={f.func}>
                          {f.label}
                        </option>
                      ))}
                    </select>
                  )}
                  {a.key === "filters" && (
                    <select value={pivot.filters[i].item ?? ""} aria-label="필터 항목" onChange={(e) => onChange({ filters: pivot.filters.map((x, k) => (k === i ? { ...x, item: e.target.value || undefined } : x)) })}>
                      <option value="">(모두)</option>
                      {fieldItems(wb, pivot, field).map((it) => (
                        <option key={it} value={it}>
                          {it}
                        </option>
                      ))}
                    </select>
                  )}
                  <select value={a.key} aria-label="영역 옮기기" onChange={(e) => moveTo(field, e.target.value as Area)}>
                    {AREAS.map((x) => (
                      <option key={x.key} value={x.key}>
                        {x.label}
                      </option>
                    ))}
                  </select>
                  <button onClick={() => reorder(a.key, i, -1)} aria-label="위로" disabled={i === 0}>
                    ↑
                  </button>
                  <button onClick={() => reorder(a.key, i, 1)} aria-label="아래로" disabled={i === (pivot[a.key] as unknown[]).length - 1}>
                    ↓
                  </button>
                  {(a.key === "rows" || a.key === "cols") && (
                    <button className={hiddenOf(field).length ? "is-on" : ""} onClick={() => setOpenFilter(openFilter === field ? null : field)} aria-label="항목 필터" title="레이블 필터 (보일 항목 고르기)">
                      ▾
                    </button>
                  )}
                  <button onClick={() => moveTo(field, null)} aria-label="빼기">
                    ×
                  </button>
                  {openFilter === field && (a.key === "rows" || a.key === "cols") && (
                    <div className="pivot-panel__filter">
                      <label className="sheet-check">
                        <input type="checkbox" checked={!hiddenOf(field).length} onChange={(e) => setHidden(field, e.target.checked ? [] : fieldItems(wb, pivot, field))} />
                        (모두 선택)
                      </label>
                      {fieldItems(wb, pivot, field).map((it) => (
                        <label key={it} className="sheet-check">
                          <input type="checkbox" checked={!hiddenOf(field).includes(it)} onChange={(e) => setHidden(field, e.target.checked ? hiddenOf(field).filter((x) => x !== it) : [...hiddenOf(field), it])} />
                          {it}
                        </label>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </aside>
  );
}

/** 피벗 테이블 만들기 */
export function PivotDialog({ source: initial, sheetName, onApply, onClose }: { source: string; sheetName: string; onApply: (source: string, newSheet: boolean, at: string) => void; onClose: () => void }) {
  const [source, setSource] = useState(initial);
  const [newSheet, setNewSheet] = useState(true);
  const [at, setAt] = useState(`${sheetName}!H3`);
  return (
    <Dialog title="피벗 테이블 만들기" className="sheet-valid" onClose={onClose} onOk={() => onApply(source, newSheet, at)} okDisabled={!source.trim()}>
      <div className="sheet-form" style={{ minHeight: 0 }}>
        <label>
          표 또는 범위 (첫 행은 필드 이름)
          <input autoFocus value={source} onChange={(e) => setSource(e.target.value)} />
        </label>
        <span className="sheet-dialog__hint">피벗 테이블을 놓을 위치</span>
        <label className="sheet-check">
          <input type="radio" name="pivot-at" checked={newSheet} onChange={() => setNewSheet(true)} />
          새 워크시트
        </label>
        <label className="sheet-check">
          <input type="radio" name="pivot-at" checked={!newSheet} onChange={() => setNewSheet(false)} />
          기존 워크시트
        </label>
        {!newSheet && (
          <label>
            위치
            <input value={at} onChange={(e) => setAt(e.target.value)} />
          </label>
        )}
      </div>
    </Dialog>
  );
}
