/** 검토 탭: 통합 문서 보호 · 범위 편집 허용 · 통합 문서 통계 · 접근성 검사 */
import { useMemo, useState } from "react";
import { ProtectedRange, Range, Workbook } from "../../../types/sheet";
import { Dialog } from "./DataDialogs";
import { extent, getCell, parseRangeName, rangeName } from "./model";
import { legacyHash } from "./protect";

export function BookProtectDialog({ onApply, onClose }: { onApply: (password: string, structure: boolean) => void; onClose: () => void }) {
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [structure, setStructure] = useState(true);
  const mismatch = pw !== pw2;
  return (
    <Dialog title="구조 및 창 보호" className="sheet-valid" onClose={onClose} onOk={() => !mismatch && structure && onApply(pw, structure)} okDisabled={mismatch || !structure}>
      <div className="sheet-form" style={{ minHeight: 0 }}>
        <label>
          암호 (선택)
          <input type="password" autoFocus value={pw} onChange={(e) => setPw(e.target.value)} />
        </label>
        <label>
          암호 확인
          <input type="password" value={pw2} onChange={(e) => setPw2(e.target.value)} />
        </label>
        {mismatch && pw2 && <span className="sheet-dialog__error">암호가 서로 다릅니다.</span>}
        <span className="sheet-dialog__hint">보호할 대상</span>
        <label className="sheet-check">
          <input type="checkbox" checked={structure} onChange={(e) => setStructure(e.target.checked)} />
          구조 (시트 추가 · 삭제 · 이름 바꾸기 · 이동 · 숨기기를 막습니다)
        </label>
      </div>
    </Dialog>
  );
}

/** 범위 편집 허용: 시트 보호 중에도 고칠 수 있는 범위 (암호로 풀 수 있음) */
export function AllowRangesDialog({ ranges, sheetName, selection, onApply, onClose }: { ranges: ProtectedRange[]; sheetName: string; selection: string; onApply: (list: ProtectedRange[]) => void; onClose: () => void }) {
  const [list, setList] = useState(ranges);
  const [pick, setPick] = useState<number | null>(list.length ? 0 : null);
  const [edit, setEdit] = useState<{ index: number; name: string; ref: string; pw: string } | null>(null);
  if (edit) {
    const rgs = edit.ref.split(",").map((x) => parseRangeName(x.trim().replace(/^.*!/, "").replace(/\$/g, "")));
    const bad = !edit.name.trim() || rgs.some((x) => !x) || list.some((x, i) => i !== edit.index && x.name === edit.name.trim());
    return (
      <Dialog
        title={edit.index >= 0 ? "범위 수정" : "새 범위"}
        className="sheet-valid"
        onClose={() => setEdit(null)}
        okDisabled={bad}
        onOk={() => {
          if (bad) return;
          const old = list[edit.index];
          const item: ProtectedRange = { name: edit.name.trim(), ranges: rgs as Range[], password: edit.pw ? legacyHash(edit.pw) : edit.index >= 0 && !edit.pw ? old?.password : undefined, algorithm: edit.pw ? undefined : old?.algorithm, hash: edit.pw ? undefined : old?.hash, salt: edit.pw ? undefined : old?.salt, spin: edit.pw ? undefined : old?.spin };
          const next = edit.index >= 0 ? list.map((x, i) => (i === edit.index ? item : x)) : [...list, item];
          setList(next);
          setPick(edit.index >= 0 ? edit.index : next.length - 1);
          setEdit(null);
        }}
      >
        <div className="sheet-form" style={{ minHeight: 0 }}>
          <label>
            제목
            <input autoFocus value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} />
          </label>
          <label>
            셀 참조 ({sheetName})
            <input value={edit.ref} onChange={(e) => setEdit({ ...edit, ref: e.target.value.toUpperCase() })} />
          </label>
          <label>
            범위 암호 {edit.index >= 0 ? "(비우면 그대로)" : "(선택)"}
            <input type="password" value={edit.pw} onChange={(e) => setEdit({ ...edit, pw: e.target.value })} />
          </label>
        </div>
      </Dialog>
    );
  }
  return (
    <Dialog title="범위 편집 허용" className="sheet-names" onClose={onClose} onOk={() => onApply(list)} okLabel="적용">
      <div className="sheet-scen">
        <div className="sheet-macro__list" role="listbox" aria-label="잠금 해제된 범위">
          {list.map((r, i) => (
            <button key={i} role="option" aria-selected={pick === i} className={pick === i ? "is-on" : ""} onClick={() => setPick(i)}>
              {r.name} — {r.ranges.map(rangeName).join(",")}
              {r.password || r.hash ? " (암호)" : ""}
            </button>
          ))}
          {!list.length && <span className="sheet-dialog__hint">시트가 보호되어 있을 때 암호로 잠금 해제할 범위가 없습니다.</span>}
        </div>
        <div className="sheet-scen__buttons">
          <button onClick={() => setEdit({ index: -1, name: `범위${list.length + 1}`, ref: selection, pw: "" })}>새로 만들기</button>
          <button disabled={pick === null} onClick={() => pick !== null && setEdit({ index: pick, name: list[pick].name, ref: list[pick].ranges.map(rangeName).join(","), pw: "" })}>
            수정
          </button>
          <button disabled={pick === null} onClick={() => pick !== null && (setList(list.filter((_, i) => i !== pick)), setPick(null))}>
            삭제
          </button>
        </div>
      </div>
      <span className="sheet-dialog__hint">범위를 정한 뒤 [시트 보호]를 켜야 효과가 있습니다. 암호가 없는 범위는 누구나 고칠 수 있습니다.</span>
    </Dialog>
  );
}

/** 통합 문서 통계 */
export function StatsDialog({ wb, s, onClose }: { wb: Workbook; s: number; onClose: () => void }) {
  const stats = useMemo(() => {
    const count = (fn: (sh: Workbook["sheets"][number]) => number) => [fn(wb.sheets[s]), wb.sheets.reduce((a, sh) => a + fn(sh), 0)];
    const cells = (sh: Workbook["sheets"][number]) => sh.rows.reduce((a, r) => a + r.cells.filter((c) => c.value.t !== "empty" || c.formula).length, 0);
    const formulas = (sh: Workbook["sheets"][number]) => sh.rows.reduce((a, r) => a + r.cells.filter((c) => c.formula).length, 0);
    const ext = extent(wb.sheets[s]);
    return [
      ["끝 셀", ext.rows && ext.cols ? rangeName({ r1: ext.rows - 1, c1: ext.cols - 1, r2: ext.rows - 1, c2: ext.cols - 1 }) : "-", ""],
      ["데이터가 있는 셀", ...count(cells)],
      ["수식", ...count(formulas)],
      ["표", ...count((sh) => sh.tables?.length ?? 0)],
      ["피벗 테이블", ...count((sh) => sh.pivots?.length ?? 0)],
      ["차트", ...count((sh) => sh.pictures?.filter((p) => p.chart).length ?? 0)],
      ["그림 · 도형", ...count((sh) => sh.pictures?.filter((p) => !p.chart && !p.opaque).length ?? 0)],
      ["메모", ...count((sh) => sh.notes?.length ?? 0)],
      ["이름", "", wb.definedNames?.filter((n) => !n.name.startsWith("_xlnm.")).length ?? 0],
      ["시트", "", wb.sheets.length],
    ] as [string, string | number, string | number][];
  }, [wb, s]);
  return (
    <Dialog title="통합 문서 통계" className="sheet-valid" onClose={onClose} onOk={onClose} okLabel="확인">
      <table className="sheet-stats">
        <thead>
          <tr>
            <th />
            <th>현재 시트</th>
            <th>통합 문서</th>
          </tr>
        </thead>
        <tbody>
          {stats.map(([k, a, b]) => (
            <tr key={k}>
              <td>{k}</td>
              <td>{typeof a === "number" ? a.toLocaleString() : a}</td>
              <td>{typeof b === "number" ? b.toLocaleString() : b}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Dialog>
  );
}

export interface A11yIssue {
  level: "오류" | "경고" | "팁";
  what: string;
  where: string;
  sheet: number;
  /** 고를 칸 또는 그림 번호 */
  cell?: { r: number; c: number };
  pic?: number;
}

/** 접근성 검사: 대체 텍스트 · 표 머리글 · 병합 셀 · 기본 시트 이름 · 숨긴 시트 */
export function accessibilityIssues(wb: Workbook): A11yIssue[] {
  const out: A11yIssue[] = [];
  wb.sheets.forEach((sh, k) => {
    sh.pictures?.forEach((p, i) => {
      if (p.opaque || p.alt || p.shape?.text) return;
      out.push({ level: "오류", what: "대체 텍스트 없음", where: `${sh.name} · ${p.chart ? "차트" : p.shape ? "도형" : "그림"} ${p.name ?? i + 1}`, sheet: k, pic: i });
    });
    sh.tables?.forEach((t) => {
      if (t.header === false) out.push({ level: "오류", what: "표에 머리글 행 없음", where: `${sh.name} · ${t.name}`, sheet: k, cell: { r: t.range.r1, c: t.range.c1 } });
    });
    if (sh.merges.length) out.push({ level: "경고", what: `병합된 셀 ${sh.merges.length}개 (화면 읽기 프로그램이 읽기 어렵습니다)`, where: sh.name, sheet: k, cell: { r: sh.merges[0].r1, c: sh.merges[0].c1 } });
    if (/^(Sheet|시트)\d+$/i.test(sh.name) && extent(sh).rows > 0) out.push({ level: "팁", what: "기본 시트 이름 (내용을 알려 주는 이름으로 바꾸세요)", where: sh.name, sheet: k });
    if (sh.hidden) out.push({ level: "경고", what: "숨겨진 시트", where: sh.name, sheet: k });
    sh.links?.forEach((l) => {
      // 링크 글이 주소 그대로면 무엇으로 가는지 알기 어렵다
      const cell = getCell(sh, l.range.r1, l.range.c1);
      const text = cell?.value.t === "text" ? cell.value.v : "";
      if (l.url && (!text || text === l.url)) out.push({ level: "경고", what: "하이퍼링크 글이 주소 그대로 (뜻이 드러나는 글로 바꾸세요)", where: `${sh.name} · ${rangeName({ r1: l.range.r1, c1: l.range.c1, r2: l.range.r1, c2: l.range.c1 })}`, sheet: k, cell: { r: l.range.r1, c: l.range.c1 } });
    });
  });
  return out;
}

export function AccessibilityPanel({ issues, onGo, onClose }: { issues: A11yIssue[]; onGo: (it: A11yIssue) => void; onClose: () => void }) {
  return (
    <aside className="sheet-watch sheet-a11y" aria-label="접근성">
      <div className="pivot-panel__head">
        <b>접근성 검사 결과</b>
        <button onClick={onClose} aria-label="닫기">
          ×
        </button>
      </div>
      {!issues.length ? (
        <span className="sheet-dialog__hint">접근성 문제가 없습니다. 다른 사람이 이 문서를 읽는 데 어려움이 없을 것입니다.</span>
      ) : (
        <div className="sheet-watch__list">
          {issues.map((it, i) => (
            <button key={i} className="sheet-watch__row sheet-a11y__row" onClick={() => onGo(it)}>
              <span className={`sheet-a11y__level is-${it.level === "오류" ? "err" : it.level === "경고" ? "warn" : "tip"}`}>{it.level}</span>
              <span>{it.what}</span>
              <span>{it.where}</span>
            </button>
          ))}
        </div>
      )}
    </aside>
  );
}
