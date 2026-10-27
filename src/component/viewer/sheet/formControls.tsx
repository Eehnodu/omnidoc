/** 양식 컨트롤: 단추 · 확인란 · 옵션 단추 · 콤보 상자 · 목록 상자 · 스크롤 막대 · 스핀 단추 · 레이블 · 그룹 상자 */
import { useRef, useState } from "react";
import { FormControl, Sheet, Workbook } from "../../../types/sheet";
import { Dialog } from "./DataDialogs";
import { parseRef } from "./chart";
import { shownText } from "./data";
import { getCell } from "./model";

export const CONTROL_KINDS: { kind: string; label: string; size: [number, number]; text?: string }[] = [
  { kind: "Button", label: "단추", size: [96, 28], text: "단추" },
  { kind: "Checkbox", label: "확인란", size: [100, 20], text: "확인란" },
  { kind: "Radio", label: "옵션 단추", size: [100, 20], text: "옵션 단추" },
  { kind: "Drop", label: "콤보 상자", size: [110, 20] },
  { kind: "List", label: "목록 상자", size: [110, 70] },
  { kind: "Scroll", label: "스크롤 막대", size: [18, 90] },
  { kind: "Spin", label: "스핀 단추", size: [18, 32] },
  { kind: "Label", label: "레이블", size: [80, 20], text: "레이블" },
  { kind: "GBox", label: "그룹 상자", size: [140, 80], text: "그룹 상자" },
];

type Rect = { l: number; t: number; w: number; h: number };
type Axis = ArrayLike<number>;

export function controlRect(c: FormControl, cols: Axis, rows: Axis): Rect {
  const l = cols[Math.min(c.from[0], cols.length - 1)] + c.from[1];
  const t = rows[Math.min(c.from[2], rows.length - 1)] + c.from[3];
  const r = cols[Math.min(c.to[0], cols.length - 1)] + c.to[1];
  const b = rows[Math.min(c.to[2], rows.length - 1)] + c.to[3];
  return { l, t, w: Math.max(4, r - l), h: Math.max(4, b - t) };
}

/** 화면 좌표(px) → 앵커 [열, 열 안 px, 행, 행 안 px] */
export function anchorAt(x: number, y: number, cols: Axis, rows: Axis): [number, number, number, number] {
  let c = 0;
  while (c + 1 < cols.length && cols[c + 1] <= x) c++;
  let r = 0;
  while (r + 1 < rows.length && rows[r + 1] <= y) r++;
  return [c, Math.max(0, x - cols[c]), r, Math.max(0, y - rows[r])];
}

/** 연결 칸 (시트!A1 또는 A1) */
function linkCell(wb: Workbook, s: number, ref?: string): { s: number; r: number; c: number } | null {
  if (!ref) return null;
  const p = parseRef(wb, ref.includes("!") ? ref : `'${wb.sheets[s].name.replace(/'/g, "''")}'!${ref}`);
  return p ? { s: p.sheet, r: p.range.r1, c: p.range.c1 } : null;
}

function linkValue(wb: Workbook, s: number, ref?: string): number | boolean | null {
  const at = linkCell(wb, s, ref);
  if (!at) return null;
  const v = getCell(wb.sheets[at.s], at.r, at.c)?.value;
  if (!v || v.t === "empty") return null;
  if (v.t === "bool") return v.v;
  if (v.t === "number") return v.v;
  return null;
}

/** 입력 범위의 항목들 */
export function rangeItems(wb: Workbook, s: number, ref?: string): string[] {
  if (!ref) return [];
  const p = parseRef(wb, ref.includes("!") ? ref : `'${wb.sheets[s].name.replace(/'/g, "''")}'!${ref}`);
  if (!p) return [];
  const sheet = wb.sheets[p.sheet];
  const out: string[] = [];
  for (let r = p.range.r1; r <= p.range.r2 && out.length < 2000; r++) for (let c = p.range.c1; c <= p.range.c2; c++) out.push(shownText(wb, sheet, r, c));
  return out;
}

/** 옵션 단추 묶음: 같은 그룹 상자 안 (없으면 시트 전체) */
export function radioGroup(sheet: Sheet, k: number, cols: Axis, rows: Axis): number[] {
  const list = sheet.controls ?? [];
  const boxes = list.map((c, i) => ({ c, i })).filter((x) => x.c.kind === "GBox");
  const inside = (i: number) => {
    const r = controlRect(list[i], cols, rows);
    return boxes.find((b) => {
      const g = controlRect(b.c, cols, rows);
      return r.l >= g.l && r.t >= g.t && r.l + r.w <= g.l + g.w && r.t + r.h <= g.t + g.h;
    })?.i ?? -1;
  };
  const mine = inside(k);
  return list.map((c, i) => ({ c, i })).filter((x) => x.c.kind === "Radio" && inside(x.i) === mine).map((x) => x.i);
}

/** 지금 상태 (연결 칸이 있으면 그 값) */
export function controlState(wb: Workbook, s: number, k: number, cols: Axis, rows: Axis): { checked: boolean; sel: number; val: number } {
  const sheet = wb.sheets[s];
  const c = sheet.controls![k];
  const lv = linkValue(wb, s, c.link);
  if (c.kind === "Radio") {
    const group = radioGroup(sheet, k, cols, rows);
    const link = group.map((i) => sheet.controls![i].link).find(Boolean);
    const g = linkValue(wb, s, link);
    const pos = group.indexOf(k) + 1;
    return { checked: typeof g === "number" ? g === pos : c.checked === 1, sel: 0, val: 0 };
  }
  if (c.kind === "Checkbox") return { checked: lv === null ? c.checked === 1 : lv === true || (typeof lv === "number" && lv !== 0), sel: 0, val: 0 };
  if (c.kind === "Drop" || c.kind === "List") return { checked: false, sel: typeof lv === "number" ? lv : (c.sel ?? 0), val: 0 };
  return { checked: false, sel: 0, val: typeof lv === "number" ? lv : (c.val ?? c.min ?? 0) };
}

export type ControlAction = { k: number; checked?: number; sel?: number; val?: number; link?: { s: number; r: number; c: number; value: string } };

/** 상태 바꾸기 → 컨트롤 · 연결 칸 */
export function controlActions(wb: Workbook, s: number, k: number, input: { checked?: boolean; sel?: number; val?: number }, cols: Axis, rows: Axis): ControlAction[] {
  const sheet = wb.sheets[s];
  const c = sheet.controls![k];
  if (c.kind === "Radio") {
    const group = radioGroup(sheet, k, cols, rows);
    const link = group.map((i) => sheet.controls![i].link).find(Boolean);
    const at = linkCell(wb, s, link);
    const pos = group.indexOf(k) + 1;
    return group.map((i) => ({ k: i, checked: i === k ? 1 : 0, ...(i === k && at ? { link: { ...at, value: String(pos) } } : {}) }));
  }
  const at = linkCell(wb, s, c.link);
  if (c.kind === "Checkbox") return [{ k, checked: input.checked ? 1 : 0, ...(at ? { link: { ...at, value: input.checked ? "TRUE" : "FALSE" } } : {}) }];
  if (c.kind === "Drop" || c.kind === "List") return [{ k, sel: input.sel ?? 0, ...(at ? { link: { ...at, value: String(input.sel ?? 0) } } : {}) }];
  const min = c.min ?? 0;
  const max = c.max ?? 100;
  const val = Math.max(min, Math.min(max, Math.round(input.val ?? min)));
  return [{ k, val, ...(at ? { link: { ...at, value: String(val) } } : {}) }];
}

/** 시트 위 컨트롤 (디자인 모드면 고르고 옮긴다) */
export function FormControlsLayer({ wb, s, cols, rows, headerW, headerH, design, selected, onAct, onMacro, onSelect, onMove }: { wb: Workbook; s: number; cols: Axis; rows: Axis; headerW: number; headerH: number; design: boolean; selected: number | null; onAct: (k: number, input: { checked?: boolean; sel?: number; val?: number }) => void; onMacro: (k: number) => void; onSelect: (k: number) => void; onMove: (k: number, dx: number, dy: number) => void }) {
  const sheet = wb.sheets[s];
  const drag = useRef<{ k: number; x: number; y: number } | null>(null);
  const [offset, setOffset] = useState<{ k: number; dx: number; dy: number } | null>(null);
  if (!sheet.controls?.length) return null;
  return (
    <>
      {sheet.controls.map((c, k) => {
        const r = controlRect(c, cols, rows);
        const st = controlState(wb, s, k, cols, rows);
        const shift = offset?.k === k ? offset : { dx: 0, dy: 0 };
        const style = { left: headerW + r.l + shift.dx, top: headerH + r.t + shift.dy, width: r.w, height: r.h };
        const designProps = design
          ? {
              onMouseDown: (e: React.MouseEvent) => {
                e.stopPropagation();
                e.preventDefault();
                onSelect(k);
                drag.current = { k, x: e.clientX, y: e.clientY };
                const move = (ev: MouseEvent) => drag.current && setOffset({ k, dx: ev.clientX - drag.current.x, dy: ev.clientY - drag.current.y });
                const up = (ev: MouseEvent) => {
                  window.removeEventListener("mousemove", move);
                  window.removeEventListener("mouseup", up);
                  const d = drag.current;
                  drag.current = null;
                  setOffset(null);
                  if (d && (Math.abs(ev.clientX - d.x) > 2 || Math.abs(ev.clientY - d.y) > 2)) onMove(k, ev.clientX - d.x, ev.clientY - d.y);
                };
                window.addEventListener("mousemove", move);
                window.addEventListener("mouseup", up);
              },
            }
          : { onMouseDown: (e: React.MouseEvent) => e.stopPropagation() };
        const cls = `sg-ctl sg-ctl--${c.kind.toLowerCase()}${design ? " is-design" : ""}${selected === k ? " is-sel" : ""}`;
        const items = c.kind === "Drop" || c.kind === "List" ? rangeItems(wb, s, c.range) : [];
        switch (c.kind) {
          case "Button":
            return (
              <button key={k} className={cls} style={style} {...designProps} onClick={() => !design && onMacro(k)} title={c.macro ? `매크로: ${c.macro}` : undefined}>
                {c.text}
              </button>
            );
          case "Checkbox":
          case "Radio":
            return (
              <label key={k} className={cls} style={style} {...designProps}>
                <input type={c.kind === "Checkbox" ? "checkbox" : "radio"} checked={st.checked} disabled={design} onChange={(e) => onAct(k, { checked: e.target.checked })} onClick={() => c.macro && !design && onMacro(k)} />
                <span>{c.text}</span>
              </label>
            );
          case "Drop":
            return (
              <select key={k} className={cls} style={style} {...designProps} disabled={design} value={st.sel} onChange={(e) => (onAct(k, { sel: Number(e.target.value) }), c.macro && onMacro(k))}>
                <option value={0} />
                {items.map((it, i) => (
                  <option key={i} value={i + 1}>
                    {it}
                  </option>
                ))}
              </select>
            );
          case "List":
            return (
              <select key={k} className={cls} style={style} {...designProps} disabled={design} size={Math.max(2, items.length)} value={st.sel || ""} onChange={(e) => (onAct(k, { sel: Number(e.target.value) }), c.macro && onMacro(k))}>
                {items.map((it, i) => (
                  <option key={i} value={i + 1}>
                    {it}
                  </option>
                ))}
              </select>
            );
          case "Scroll": {
            const vertical = !c.horiz && r.h > r.w;
            return (
              <input
                key={k}
                type="range"
                className={`${cls}${vertical ? " is-vertical" : ""}`}
                style={style}
                {...designProps}
                disabled={design}
                min={c.min ?? 0}
                max={c.max ?? 100}
                step={c.inc ?? 1}
                value={st.val}
                onChange={(e) => (onAct(k, { val: Number(e.target.value) }), c.macro && onMacro(k))}
              />
            );
          }
          case "Spin":
            return (
              <span key={k} className={cls} style={style} {...designProps}>
                <button disabled={design} onClick={() => (onAct(k, { val: st.val + (c.inc ?? 1) }), c.macro && onMacro(k))}>
                  ▲
                </button>
                <button disabled={design} onClick={() => (onAct(k, { val: st.val - (c.inc ?? 1) }), c.macro && onMacro(k))}>
                  ▼
                </button>
              </span>
            );
          case "GBox":
            return (
              <fieldset key={k} className={cls} style={style} {...designProps}>
                <legend>{c.text}</legend>
              </fieldset>
            );
          default:
            return (
              <span key={k} className={cls} style={style} {...designProps} onClick={() => !design && c.macro && onMacro(k)}>
                {c.text}
              </span>
            );
        }
      })}
    </>
  );
}

/** 컨트롤 서식 */
export function FormControlDialog({ control, macros, onApply, onClose }: { control: FormControl; macros: string[]; onApply: (c: FormControl) => void; onClose: () => void }) {
  const [c, setC] = useState<FormControl>(control);
  const num = (k: "min" | "max" | "val" | "inc" | "page", label: string) => (
    <label>
      {label}
      <input type="number" value={c[k] ?? ""} onChange={(e) => setC({ ...c, [k]: e.target.value === "" ? undefined : Number(e.target.value) })} />
    </label>
  );
  const hasText = ["Button", "Checkbox", "Radio", "Label", "GBox"].includes(c.kind);
  const hasLink = ["Checkbox", "Radio", "Drop", "List", "Scroll", "Spin"].includes(c.kind);
  return (
    <Dialog title="컨트롤 서식" className="sheet-valid" onClose={onClose} onOk={() => onApply(c)}>
      <div className="sheet-form" style={{ minHeight: 0 }}>
        {hasText && (
          <label>
            텍스트
            <input value={c.text ?? ""} onChange={(e) => setC({ ...c, text: e.target.value || undefined })} />
          </label>
        )}
        {(c.kind === "Drop" || c.kind === "List") && (
          <label>
            입력 범위 (예: A1:A10)
            <input value={c.range ?? ""} onChange={(e) => setC({ ...c, range: e.target.value.replace(/\$/g, "") || undefined })} />
          </label>
        )}
        {hasLink && (
          <label>
            셀 연결 (예: C1)
            <input value={c.link ?? ""} onChange={(e) => setC({ ...c, link: e.target.value.replace(/\$/g, "") || undefined })} />
          </label>
        )}
        {c.kind === "Drop" && (
          <label>
            목록 표시 줄 수
            <input type="number" min={1} value={c.dropLines ?? 8} onChange={(e) => setC({ ...c, dropLines: Number(e.target.value) || 8 })} />
          </label>
        )}
        {(c.kind === "Scroll" || c.kind === "Spin") && (
          <div className="sheet-dup__row">
            {num("val", "현재 값")}
            {num("min", "최소값")}
            {num("max", "최대값")}
            {num("inc", "증분 변경")}
            {c.kind === "Scroll" && num("page", "페이지 변경")}
          </div>
        )}
        {(c.kind === "Checkbox" || c.kind === "Radio") && (
          <label className="sheet-check">
            <input type="checkbox" checked={c.checked === 1} onChange={(e) => setC({ ...c, checked: e.target.checked ? 1 : 0 })} />
            선택됨
          </label>
        )}
        <label>
          매크로 지정
          <select value={c.macro ?? ""} onChange={(e) => setC({ ...c, macro: e.target.value || undefined })}>
            <option value="">(없음)</option>
            {[...new Set([...macros, ...(c.macro ? [c.macro] : [])])].map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        </label>
      </div>
    </Dialog>
  );
}
