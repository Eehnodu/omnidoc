/** 보기 › 사용자 지정 보기: 화면 설정 · 인쇄 설정 · 숨긴 행 열을 이름 붙여 두고 다시 불러오기 */
import { useState } from "react";
import { CustomView, Sheet, SheetCustomView, Workbook } from "../../../types/sheet";
import { Dialog } from "./DataDialogs";
import { hideCols, hideRows } from "./ops";
import { updateSheet } from "./model";

const newGuid = () => {
  const h = (n: number) => Array.from({ length: n }, () => Math.floor(Math.random() * 16).toString(16).toUpperCase()).join("");
  return `{${h(8)}-${h(4)}-4${h(3)}-${"89AB"[Math.floor(Math.random() * 4)]}${h(3)}-${h(12)}}`;
};

/** Z_GUID_.wvu.Rows 같은 이름 앞부분 */
const namePrefix = (guid: string) => `Z_${guid.replace(/[{}]/g, "").replace(/-/g, "_")}_.wvu.`;

const quote = (name: string) => (/^[\p{L}_][\p{L}\p{N}_.]*$/u.test(name) ? name : `'${name.replace(/'/g, "''")}'`);

/** 숨긴 행 · 열 번호를 이어진 묶음으로 ("Sheet1!$3:$5,Sheet1!$8:$8") */
function spans(list: number[], sheet: string, rows: boolean): string {
  const out: string[] = [];
  const col = (c: number) => {
    let s = "";
    for (let n = c + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
    return s;
  };
  for (let i = 0; i < list.length; ) {
    let j = i;
    while (j + 1 < list.length && list[j + 1] === list[j] + 1) j++;
    const a = rows ? `$${list[i] + 1}` : `$${col(list[i])}`;
    const b = rows ? `$${list[j] + 1}` : `$${col(list[j])}`;
    out.push(`${quote(sheet)}!${a}:${b}`);
    i = j + 1;
  }
  return out.join(",");
}

function hiddenRowsOf(sheet: Sheet): number[] {
  return sheet.rows.filter((r) => r.hidden).map((r) => r.index);
}
function hiddenColsOf(sheet: Sheet): number[] {
  const out: number[] = [];
  for (const c of sheet.cols) if (c.hidden) for (let k = c.min; k <= c.max && out.length < 20000; k++) out.push(k);
  return out;
}

/** 이름 값 → 행 · 열 번호 목록 */
function parseSpans(value: string, rows: boolean): number[] {
  const out: number[] = [];
  const colNum = (s: string) => [...s.toUpperCase()].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
  for (const part of value.split(",")) {
    const ref = part.slice(part.lastIndexOf("!") + 1).replace(/\$/g, "");
    const [a, b = a] = ref.split(":");
    const x = rows ? Number(a) - 1 : colNum(a);
    const y = rows ? Number(b) - 1 : colNum(b);
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0) continue;
    for (let k = x; k <= y && out.length < 100000; k++) out.push(k);
  }
  return out;
}

/** 지금 화면을 새 보기로 (같은 이름이면 바꾼다) */
export function addCustomView(wb: Workbook, name: string, print: boolean, hidden: boolean): Workbook {
  const old = wb.customViews?.find((v) => v.name.toLowerCase() === name.toLowerCase());
  let book = old ? deleteCustomView(wb, old.guid) : wb;
  const guid = newGuid();
  const prefix = namePrefix(guid);
  const names = [...(book.definedNames ?? [])];
  const sheets = book.sheets.map((sh, k) => {
    if (sh.kind) return sh;
    const rows = hidden ? hiddenRowsOf(sh) : [];
    const cols = hidden ? hiddenColsOf(sh) : [];
    if (rows.length) names.push({ name: `${prefix}Rows`, value: spans(rows, sh.name, true), sheet: k });
    if (cols.length) names.push({ name: `${prefix}Cols`, value: spans(cols, sh.name, false), sheet: k });
    const v: SheetCustomView = {
      guid,
      zoom: sh.zoom && sh.zoom !== 100 ? sh.zoom : undefined,
      hideGrid: !sh.showGrid || undefined,
      hideHeaders: sh.hideHeaders,
      showFormulas: sh.showFormulas,
      hideZeros: sh.hideZeros,
      hiddenRows: rows.length > 0 || undefined,
      hiddenCols: cols.length > 0 || undefined,
      hidden: sh.hidden,
      view: sh.view,
      page: print ? (sh.page ?? {}) : undefined,
    };
    return { ...sh, customViews: [...(sh.customViews ?? []), v], customViewsEdited: true, dirty: true };
  });
  const view: CustomView = { name, guid, activeSheetId: book.sheets[book.active]?.sheetId ?? 1 };
  book = { ...book, sheets, definedNames: names, customViews: [...(book.customViews ?? []), view], customViewsEdited: true };
  return book;
}

export function deleteCustomView(wb: Workbook, guid: string): Workbook {
  const prefix = namePrefix(guid).toLowerCase();
  return {
    ...wb,
    customViews: wb.customViews?.filter((v) => v.guid !== guid),
    customViewsEdited: true,
    definedNames: wb.definedNames?.filter((n) => !n.name.toLowerCase().startsWith(prefix)),
    sheets: wb.sheets.map((sh) => (sh.customViews?.some((v) => v.guid === guid) ? { ...sh, customViews: sh.customViews.filter((v) => v.guid !== guid), customViewsEdited: true, dirty: true } : sh)),
  };
}

/** 보기 불러오기: 시트마다 설정을 되돌리고, 저장한 활성 시트로 */
export function showCustomView(wb: Workbook, guid: string): Workbook {
  const view = wb.customViews?.find((v) => v.guid === guid);
  if (!view) return wb;
  const prefix = namePrefix(guid).toLowerCase();
  let book = wb;
  book.sheets.forEach((sh, k) => {
    const v = sh.customViews?.find((x) => x.guid === guid);
    if (!v) return;
    book = updateSheet(book, k, (x) => ({
      ...x,
      zoom: v.zoom,
      showGrid: !v.hideGrid,
      hideHeaders: v.hideHeaders || undefined,
      showFormulas: v.showFormulas || undefined,
      hideZeros: v.hideZeros || undefined,
      hidden: v.hidden || undefined,
      view: v.view as Sheet["view"],
      page: v.page ? { ...x.page, ...v.page } : x.page,
      pageEdited: v.page ? true : x.pageEdited,
      dirty: true,
    }));
    const name = (kind: string) => book.definedNames?.find((n) => n.sheet === k && n.name.toLowerCase() === `${prefix}${kind}`);
    const rows = name("rows");
    const cols = name("cols");
    // 숨긴 행 · 열을 보기 때 모습으로
    {
      const want = new Set(rows ? parseSpans(rows.value, true) : []);
      const sheetNow = book.sheets[k];
      for (const r of sheetNow.rows) if (r.hidden && !want.has(r.index)) book = hideRows(book, k, r.index, r.index, false);
      for (const r of want) book = hideRows(book, k, r, r, true);
    }
    {
      const want = new Set(cols ? parseSpans(cols.value, false) : []);
      for (const c of hiddenColsOf(book.sheets[k])) if (!want.has(c)) book = hideCols(book, k, c, c, false);
      for (const c of want) book = hideCols(book, k, c, c, true);
    }
  });
  const active = book.sheets.findIndex((sh) => sh.sheetId === view.activeSheetId && !sh.hidden);
  return active >= 0 ? { ...book, active } : book;
}

/** 보기 › 사용자 지정 보기 대화 상자 */
export function CustomViewsDialog({ wb, onShow, onAdd, onDelete, onClose }: { wb: Workbook; onShow: (guid: string) => void; onAdd: (name: string, print: boolean, hidden: boolean) => void; onDelete: (guid: string) => void; onClose: () => void }) {
  const views = wb.customViews ?? [];
  const [pick, setPick] = useState(views[0]?.guid ?? "");
  const [adding, setAdding] = useState(views.length === 0);
  const [name, setName] = useState("");
  const [print, setPrint] = useState(true);
  const [hidden, setHidden] = useState(true);
  if (adding)
    return (
      <Dialog title="보기 추가" className="sheet-valid" onClose={onClose} onOk={() => name.trim() && onAdd(name.trim(), print, hidden)} okDisabled={!name.trim()}>
        <div className="sheet-form" style={{ minHeight: 0 }}>
          <label>
            이름
            <input autoFocus value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <span className="sheet-dialog__hint">보기에 포함할 내용</span>
          <label className="sheet-check">
            <input type="checkbox" checked={print} onChange={(e) => setPrint(e.target.checked)} />
            인쇄 설정
          </label>
          <label className="sheet-check">
            <input type="checkbox" checked={hidden} onChange={(e) => setHidden(e.target.checked)} />
            숨겨진 행, 열 및 필터 설정
          </label>
        </div>
      </Dialog>
    );
  return (
    <Dialog
      title="사용자 지정 보기"
      className="sheet-valid"
      onClose={onClose}
      onOk={() => pick && onShow(pick)}
      okLabel="표시"
      okDisabled={!pick}
      extra={
        <>
          <button onClick={() => setAdding(true)}>추가...</button>
          <button disabled={!pick} onClick={() => (onDelete(pick), setPick(views.find((v) => v.guid !== pick)?.guid ?? ""))}>
            삭제
          </button>
        </>
      }
    >
      <div className="sheet-form" style={{ minHeight: 0 }}>
        <span className="sheet-dialog__hint">보기</span>
        <div className="sheet-macro__list" role="listbox" aria-label="보기">
          {views.length === 0 && <span className="sheet-dialog__hint">저장한 보기가 없습니다.</span>}
          {views.map((v) => (
            <button key={v.guid} role="option" aria-selected={pick === v.guid} className={pick === v.guid ? "is-on" : ""} onClick={() => setPick(v.guid)} onDoubleClick={() => onShow(v.guid)}>
              {v.name}
            </button>
          ))}
        </div>
      </div>
    </Dialog>
  );
}
