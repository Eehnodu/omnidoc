/** 시간 표시 막대: 피벗 테이블의 날짜 필드를 연 · 분기 · 월 · 일 칸으로 골라 거르는 창 */
import { CSSProperties, useRef, useState } from "react";
import { SheetTimeline, Workbook } from "../../../types/sheet";
import { updateSheet } from "./model";
import { findPivot, pivotSource, updatePivot } from "./pivot";

export const TIMELINE_LEVELS = ["연", "분기", "월", "일"];

const EPOCH = Date.UTC(1899, 11, 30);
const toDate = (serial: number) => new Date(EPOCH + Math.floor(serial) * 86400000);
const toSerial = (y: number, m: number, d: number) => Math.round((Date.UTC(y, m, d) - EPOCH) / 86400000);

/** 날짜 필드의 가장 이른 · 늦은 날 */
export function timelineBounds(wb: Workbook, tl: SheetTimeline): { min: number; max: number } | null {
  const f = findPivot(wb, tl.pivot);
  if (!f) return null;
  const src = pivotSource(wb, f.p);
  const i = src?.fields.findIndex((x) => x.toLowerCase() === tl.field.toLowerCase()) ?? -1;
  if (!src || i < 0) return null;
  const nums = src.records.map((r) => r[i]).filter((v): v is number => typeof v === "number");
  if (!nums.length) return null;
  return { min: Math.floor(Math.min(...nums)), max: Math.floor(Math.max(...nums)) };
}

export interface Period {
  start: number;
  end: number;
  label: string;
  /** 위 줄 묶음 (연도 등) */
  group: string;
}

/** 경계 안 칸들 (수준에 따라) */
export function timelinePeriods(min: number, max: number, level: number): Period[] {
  const a = toDate(min);
  const b = toDate(max);
  const out: Period[] = [];
  const y1 = a.getUTCFullYear();
  const y2 = b.getUTCFullYear();
  if (level === 0) {
    for (let y = y1; y <= y2; y++) out.push({ start: toSerial(y, 0, 1), end: toSerial(y + 1, 0, 1) - 1, label: `${y}`, group: "" });
  } else if (level === 1) {
    for (let y = y1; y <= y2; y++) for (let q = 0; q < 4; q++) out.push({ start: toSerial(y, q * 3, 1), end: toSerial(y, q * 3 + 3, 1) - 1, label: `${q + 1}분기`, group: `${y}` });
  } else if (level === 2) {
    for (let y = y1; y <= y2; y++) for (let m = 0; m < 12; m++) out.push({ start: toSerial(y, m, 1), end: toSerial(y, m + 1, 1) - 1, label: `${m + 1}월`, group: `${y}` });
  } else {
    const s0 = toSerial(a.getUTCFullYear(), a.getUTCMonth(), 1);
    const s1 = toSerial(b.getUTCFullYear(), b.getUTCMonth() + 1, 1) - 1;
    for (let d = s0; d <= s1 && out.length < 3700; d++) {
      const dt = toDate(d);
      out.push({ start: d, end: d, label: `${dt.getUTCDate()}`, group: `${dt.getUTCFullYear()}년 ${dt.getUTCMonth() + 1}월` });
    }
  }
  return out;
}

const dayText = (serial: number) => {
  const d = toDate(serial);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
};

/** 삽입 › 시간 표시 막대 */
export function addTimeline(wb: Workbook, s: number, pivot: string, field: string, at: { r: number; c: number }): Workbook {
  const all = wb.sheets.flatMap((sh) => sh.timelines ?? []);
  let name = field;
  for (let i = 1; all.some((t) => t.name.toLowerCase() === name.toLowerCase()); i++) name = `${field}${i}`;
  const taken = new Set((wb.definedNames ?? []).map((n) => n.name.toLowerCase()));
  const base = `NativeTimeline_${field.replace(/[^\p{L}\p{N}_]+/gu, "_")}`;
  let cache = base;
  for (let i = 1; taken.has(cache.toLowerCase()); i++) cache = `${base}${i}`;
  const tl: SheetTimeline = { name, caption: field, cache, pivot, field, level: 2 };
  let book: Workbook = { ...wb, definedNames: [...(wb.definedNames ?? []), { name: cache, value: "#N/A" }] };
  book = updateSheet(book, s, (sh) => ({
    ...sh,
    timelines: [...(sh.timelines ?? []), tl],
    timelinesEdited: true,
    pictures: [...(sh.pictures ?? []), { image: "", from: [at.c, 8, at.r, 8], size: [400, 152], timeline: name }],
    picsEdited: true,
    dirty: true,
  }));
  const f = findPivot(book, pivot);
  return f ? updatePivot(book, f.s, pivot, {}) : book;
}

export function removeTimeline(wb: Workbook, s: number, name: string): Workbook {
  const tl = wb.sheets[s].timelines?.find((x) => x.name === name);
  if (!tl) return wb;
  let book = updateSheet(wb, s, (sh) => {
    const i = sh.pictures?.findIndex((p) => p.timeline === name) ?? -1;
    const p = i >= 0 ? sh.pictures![i] : undefined;
    return {
      ...sh,
      timelines: sh.timelines?.filter((x) => x.name !== name),
      timelinesEdited: true,
      pictures: sh.pictures?.filter((_, k) => k !== i),
      removedPictures: p?.raw !== undefined ? [...(sh.removedPictures ?? []), p.raw] : sh.removedPictures,
      picsEdited: true,
      dirty: true,
    };
  });
  if (!book.sheets.some((sh) => sh.timelines?.some((x) => x.cache === tl.cache))) book = { ...book, definedNames: (book.definedNames ?? []).filter((n) => n.name !== tl.cache) };
  const f = findPivot(book, tl.pivot);
  if (f?.p.dateFilter?.field === tl.field) book = updatePivot(book, f.s, f.p.name, { dateFilter: undefined });
  return book;
}

/** 기간 고르기 (null 이면 필터 지우기) */
export function pickTimeline(wb: Workbook, tl: SheetTimeline, range: { start: number; end: number } | null): Workbook {
  const f = findPivot(wb, tl.pivot);
  if (!f) return wb;
  return updatePivot(wb, f.s, f.p.name, { dateFilter: range ? { field: tl.field, start: range.start, end: range.end } : undefined });
}

export function setTimelineLevel(wb: Workbook, s: number, name: string, level: number): Workbook {
  return updateSheet(wb, s, (sh) => ({ ...sh, timelines: sh.timelines?.map((t) => (t.name === name ? { ...t, level } : t)), timelinesEdited: true, dirty: true }));
}

/** 시트 위 시간 표시 막대 창 */
export function TimelineView({ wb, timeline: tl, style, onMouseDown, onPick, onLevel }: { wb: Workbook; timeline?: SheetTimeline; style: CSSProperties; onMouseDown: (e: React.MouseEvent) => void; onPick: (range: { start: number; end: number } | null) => void; onLevel: (level: number) => void }) {
  const drag = useRef<number | null>(null);
  const [hover, setHover] = useState<{ a: number; b: number } | null>(null);
  if (!tl) return null;
  const bounds = timelineBounds(wb, tl);
  const filter = findPivot(wb, tl.pivot)?.p.dateFilter;
  const sel = filter && filter.field.toLowerCase() === tl.field.toLowerCase() ? filter : null;
  const periods = bounds ? timelinePeriods(bounds.min, bounds.max, tl.level) : [];
  const groups: { name: string; n: number }[] = [];
  for (const p of periods) {
    const last = groups[groups.length - 1];
    if (last && last.name === p.group) last.n++;
    else groups.push({ name: p.group, n: 1 });
  }
  const on = (k: number) => {
    if (hover) return k >= Math.min(hover.a, hover.b) && k <= Math.max(hover.a, hover.b);
    return !!sel && periods[k].start <= sel.end && periods[k].end >= sel.start;
  };
  const finish = (k: number) => {
    const a = drag.current ?? k;
    drag.current = null;
    setHover(null);
    const i = Math.min(a, k);
    const j = Math.max(a, k);
    onPick({ start: periods[i].start, end: periods[j].end });
  };
  const cell = tl.level === 3 ? 26 : 44;
  return (
    <div className="sg-timeline" style={style} onMouseDown={onMouseDown}>
      <div className="sg-timeline__head">
        <span>{tl.caption}</span>
        <button title="필터 지우기" disabled={!sel} onMouseDown={(e) => e.stopPropagation()} onClick={() => onPick(null)}>
          ✕
        </button>
      </div>
      <div className="sg-timeline__bar" onMouseDown={(e) => e.stopPropagation()}>
        <span className="sg-timeline__sel">{sel ? `${dayText(sel.start)} ~ ${dayText(sel.end)}` : "모든 기간"}</span>
        <select value={tl.level} aria-label="시간 수준" onChange={(e) => onLevel(Number(e.target.value))}>
          {TIMELINE_LEVELS.map((l, i) => (
            <option key={l} value={i}>
              {l}
            </option>
          ))}
        </select>
      </div>
      <div className="sg-timeline__track" onMouseDown={(e) => e.stopPropagation()} onMouseLeave={() => drag.current !== null && setHover(null)}>
        <div className="sg-timeline__groups">
          {groups.map((g, i) => (
            <span key={i} style={{ width: g.n * cell }}>
              {g.name}
            </span>
          ))}
        </div>
        <div className="sg-timeline__cells">
          {periods.map((p, k) => (
            <button
              key={k}
              className={on(k) ? "is-on" : ""}
              style={{ width: cell }}
              title={`${dayText(p.start)} ~ ${dayText(p.end)}`}
              onMouseDown={(e) => {
                if (e.shiftKey && sel) {
                  const a = periods.findIndex((x) => x.end >= sel.start);
                  onPick({ start: periods[Math.min(a, k)].start, end: periods[Math.max(a, k)].end });
                  return;
                }
                drag.current = k;
                setHover({ a: k, b: k });
              }}
              onMouseEnter={() => drag.current !== null && setHover({ a: drag.current, b: k })}
              onMouseUp={() => drag.current !== null && finish(k)}
            >
              {p.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

export { dayText };
