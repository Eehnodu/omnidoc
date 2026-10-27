/** 데이터 › 쿼리 및 연결: Power Query (M) · 데이터 연결 보기 · 새로 고침 (텍스트 · CSV 원본) */
import { useState } from "react";
import { Connection, Range, Workbook } from "../../../types/sheet";
import { parseRangeName, updateSheet } from "./model";
import { importRows } from "./datatools";

const KIND: Record<number, string> = { 1: "ODBC", 2: "DAO", 3: "파일", 4: "웹", 5: "OLE DB", 6: "텍스트", 7: "ADO", 8: "DSP" };

export function connectionKind(c: Connection): string {
  if (c.mashup) return "Power Query";
  return KIND[c.kind] ?? "기타";
}

/** M 수식에서 파일 원본 (Csv.Document(File.Contents("…"), [Delimiter=","])) */
export function mSource(formula: string): { path: string; delimiter: string; headers: boolean; csv: boolean } | null {
  const m = /File\.Contents\(\s*"((?:[^"]|"")*)"\s*\)/.exec(formula);
  if (!m) return null;
  const csv = /Csv\.Document/.test(formula);
  const d = /Delimiter\s*=\s*"((?:[^"]|"")*)"/.exec(formula);
  const delimiter = d ? d[1].replace(/""/g, '"').replace(/#\(tab\)/g, "\t") : ",";
  return { path: m[1].replace(/""/g, '"'), delimiter, headers: /Table\.PromoteHeaders/.test(formula), csv };
}

/** 연결이 결과를 쓰는 곳: 표 (queryTable) 또는 이름 붙은 범위 */
export function connectionTarget(wb: Workbook, c: Connection): { s: number; rg: Range; table?: string } | null {
  for (let s = 0; s < wb.sheets.length; s++) {
    const t = wb.sheets[s].tables?.find((x) => x.connectionId === c.id);
    if (t) return { s, rg: t.range, table: t.name };
    const q = wb.sheets[s].queryTables?.find((x) => x.connectionId === c.id);
    if (q) {
      const name = wb.definedNames?.find((n) => n.name === q.name && (n.sheet === undefined || n.sheet === s));
      const rg = name ? parseRangeName(name.value.replace(/^.*!/, "").replace(/\$/g, "")) : null;
      if (rg) return { s, rg };
    }
  }
  return null;
}

/** 새로 고침할 원본 (텍스트 연결 · 파일을 읽는 Power Query) */
export function refreshSource(wb: Workbook, c: Connection): { path: string; delimiter: string; headers: boolean } | null {
  if (c.sourceFile) return { path: c.sourceFile, delimiter: c.delimiter ?? ",", headers: false };
  if (c.mashup) {
    const loc = /Location=("?)([^;"]+)\1/.exec(c.connection ?? "")?.[2];
    const q = wb.queries?.find((x) => x.name === loc);
    const src = q ? mSource(q.formula) : null;
    if (src?.csv) return src;
  }
  return null;
}

/** 읽은 행들을 결과 자리에 (표면 머리글 · 범위를 새 크기로) */
export function applyRefresh(wb: Workbook, c: Connection, rows: string[][], headers: boolean): Workbook {
  const target = connectionTarget(wb, c);
  if (!target) return wb;
  const { s, rg, table } = target;
  const width = Math.max(1, ...rows.map((r) => r.length));
  const data = rows.map((r) => [...r, ...Array(width - r.length).fill("")]);
  const t = table ? wb.sheets[s].tables?.find((x) => x.name === table) : undefined;
  // 예전 결과 지우기
  let book = updateSheet(wb, s, (sh) => ({ ...sh, rows: sh.rows.map((row) => (row.index < rg.r1 || row.index > rg.r2 ? row : { ...row, cells: row.cells.filter((x) => x.col < rg.c1 || x.col > rg.c2) })).filter((row) => row.cells.length || row.height !== undefined || row.hidden) }));
  if (t) {
    // 표: 머리글 행 + 데이터 (Power Query 는 머리글을 올린다)
    const head = headers ? data[0] : data[0].map((_, i) => t.columns[i] ?? `Column${i + 1}`);
    const body = headers ? data.slice(1) : data;
    book = importRows(book, s, { r: rg.r1, c: rg.c1 }, [head, ...body], true);
    const range = { r1: rg.r1, c1: rg.c1, r2: rg.r1 + Math.max(1, body.length), c2: rg.c1 + width - 1 };
    book = updateSheet(book, s, (sh) => ({ ...sh, tables: sh.tables?.map((x) => (x.name === t.name ? { ...x, range, columns: head.map((h, i) => h || `Column${i + 1}`) } : x)), tablesEdited: true }));
    // 쿼리 표 이름 (ExternalData_1) 도 새 범위로
    const oldRef = absRef(rg);
    book = { ...book, definedNames: book.definedNames?.map((n) => (n.sheet === s && n.value.replace(/^.*!/, "") === oldRef ? { ...n, value: `${n.value.slice(0, n.value.lastIndexOf("!") + 1)}${absRef(range)}` } : n)) };
  } else {
    book = importRows(book, s, { r: rg.r1, c: rg.c1 }, data, true);
    const q = book.sheets[s].queryTables?.find((x) => x.connectionId === c.id);
    if (q) {
      const sheetName = book.sheets[s].name;
      const quoted = /^[\p{L}_][\p{L}\p{N}_.]*$/u.test(sheetName) ? sheetName : `'${sheetName.replace(/'/g, "''")}'`;
      const col = (n: number) => {
        let out = "";
        for (let x = n + 1; x > 0; x = Math.floor((x - 1) / 26)) out = String.fromCharCode(65 + ((x - 1) % 26)) + out;
        return out;
      };
      const value = `${quoted}!$${col(rg.c1)}$${rg.r1 + 1}:$${col(rg.c1 + width - 1)}$${rg.r1 + data.length}`;
      book = { ...book, definedNames: book.definedNames?.map((n) => (n.name === q.name && (n.sheet === undefined || n.sheet === s) ? { ...n, value } : n)) };
    }
  }
  return book;
}

const colName = (n: number) => {
  let out = "";
  for (let x = n + 1; x > 0; x = Math.floor((x - 1) / 26)) out = String.fromCharCode(65 + ((x - 1) % 26)) + out;
  return out;
};
const absRef = (rg: Range) => `$${colName(rg.c1)}$${rg.r1 + 1}:$${colName(rg.c2)}$${rg.r2 + 1}`;

/** 쿼리 및 연결 창 */
export function QueriesPane({ wb, onRefresh, onRefreshAll, onClose }: { wb: Workbook; onRefresh: (c: Connection) => void; onRefreshAll: () => void; onClose: () => void }) {
  const [tab, setTab] = useState<"queries" | "connections">(wb.queries?.length ? "queries" : "connections");
  const [open, setOpen] = useState<string | null>(null);
  const conns = wb.connections ?? [];
  const connOf = (name: string) => conns.find((c) => c.mashup && new RegExp(`Location=("?)${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\1(;|$)`).test(c.connection ?? ""));
  return (
    <aside className="pivot-panel queries-pane" aria-label="쿼리 및 연결">
      <div className="pivot-panel__head">
        <b>쿼리 및 연결</b>
        <button onClick={onClose} aria-label="닫기">
          ×
        </button>
      </div>
      <div className="queries-pane__tabs">
        <button className={tab === "queries" ? "is-on" : ""} onClick={() => setTab("queries")}>
          쿼리 ({wb.queries?.length ?? 0})
        </button>
        <button className={tab === "connections" ? "is-on" : ""} onClick={() => setTab("connections")}>
          연결 ({conns.length})
        </button>
        <button onClick={onRefreshAll} title="모두 새로 고침 (Ctrl+Alt+F5)">
          모두 새로 고침
        </button>
      </div>
      {tab === "queries" ? (
        <div className="queries-pane__list">
          {!wb.queries?.length && <span className="pivot-panel__hint">이 통합 문서에는 Power Query 쿼리가 없습니다.</span>}
          {wb.queries?.map((q) => {
            const c = connOf(q.name);
            const target = c ? connectionTarget(wb, c) : null;
            const src = mSource(q.formula);
            return (
              <div key={q.name} className="queries-pane__item">
                <button className="queries-pane__name" onClick={() => setOpen(open === q.name ? null : q.name)}>
                  {open === q.name ? "▾" : "▸"} {q.name}
                </button>
                <span className="pivot-panel__hint">
                  {target ? `${wb.sheets[target.s].name} 시트${target.table ? ` · 표 ${target.table}` : ""}에 로드됨` : "연결만"} {src ? `· 원본 ${src.path.split(/[\\/]/).pop()}` : ""}
                </span>
                {c && refreshSource(wb, c) && <button onClick={() => onRefresh(c)}>새로 고침</button>}
                {open === q.name && <pre className="queries-pane__m">{q.formula}</pre>}
              </div>
            );
          })}
        </div>
      ) : (
        <div className="queries-pane__list">
          {!conns.length && <span className="pivot-panel__hint">이 통합 문서에는 데이터 연결이 없습니다.</span>}
          {conns.map((c) => {
            const target = connectionTarget(wb, c);
            return (
              <div key={c.id} className="queries-pane__item">
                <b>{c.name}</b>
                <span className="pivot-panel__hint">
                  {connectionKind(c)}
                  {c.sourceFile ? ` · ${c.sourceFile}` : ""}
                  {c.url ? ` · ${c.url}` : ""}
                  {target ? ` · ${wb.sheets[target.s].name} 시트` : ""}
                  {c.refreshOnLoad ? " · 열 때 새로 고침" : ""}
                </span>
                {c.description && <span className="pivot-panel__hint">{c.description}</span>}
                {refreshSource(wb, c) ? <button onClick={() => onRefresh(c)}>새로 고침</button> : <span className="pivot-panel__hint">이 원본은 Excel 에서 새로 고칩니다 (데이터베이스 · 웹).</span>}
              </div>
            );
          })}
        </div>
      )}
    </aside>
  );
}
