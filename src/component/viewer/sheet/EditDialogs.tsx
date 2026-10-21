/** 편집 대화 상자: 선택하여 붙여넣기 · 정렬 · 텍스트 나누기 · 크기 · 시트 이동/복사 · 페이지 설정 */
import { useState } from "react";
import { PageSetup } from "../../../types/sheet";
import { Dialog } from "./DataDialogs";
import { HF_PRESETS, joinHeaderFooter, splitHeaderFooter } from "./pages";
import { PasteMode, PasteOptions, SortLevel, splitText, SplitOptions } from "./editing";

// ───────── 선택하여 붙여넣기 ─────────

const PASTE_MODES: { mode: PasteMode; label: string }[] = [
  { mode: "all", label: "모두" },
  { mode: "formulas", label: "수식" },
  { mode: "values", label: "값" },
  { mode: "formats", label: "서식" },
  { mode: "valuesFormats", label: "값 및 서식" },
  { mode: "noBorders", label: "테두리만 제외" },
  { mode: "colWidths", label: "열 너비" },
];

export function PasteSpecialDialog({ onApply, onClose }: { onApply: (o: PasteOptions) => void; onClose: () => void }) {
  const [mode, setMode] = useState<PasteMode>("all");
  const [transpose, setTranspose] = useState(false);
  const [skipBlanks, setSkipBlanks] = useState(false);
  return (
    <Dialog title="선택하여 붙여넣기" className="sheet-paste" onClose={onClose} onOk={() => onApply({ mode, transpose, skipBlanks })}>
      <div className="sheet-paste__modes" role="radiogroup" aria-label="붙여넣기">
        {PASTE_MODES.map((m) => (
          <label key={m.mode} className="sheet-check">
            <input type="radio" name="paste-mode" checked={mode === m.mode} onChange={() => setMode(m.mode)} />
            {m.label}
          </label>
        ))}
      </div>
      <div className="sheet-dup__row">
        <label className="sheet-check">
          <input type="checkbox" checked={skipBlanks} onChange={(e) => setSkipBlanks(e.target.checked)} />
          내용 있는 셀만 붙여넣기
        </label>
        <label className="sheet-check">
          <input type="checkbox" checked={transpose} onChange={(e) => setTranspose(e.target.checked)} />
          행/열 바꿈
        </label>
      </div>
    </Dialog>
  );
}

// ───────── 정렬 ─────────

export function SortDialog({ columns, header: initialHeader, onApply, onClose }: { columns: { col: number; name: string; headerName: string }[]; header: boolean; onApply: (levels: SortLevel[], header: boolean) => void; onClose: () => void }) {
  const [header, setHeader] = useState(initialHeader);
  const [levels, setLevels] = useState<SortLevel[]>([{ col: columns[0]?.col ?? 0, desc: false }]);
  const label = (c: { name: string; headerName: string }) => (header && c.headerName ? c.headerName : `열 ${c.name}`);
  const set = (i: number, patch: Partial<SortLevel>) => setLevels(levels.map((l, k) => (k === i ? { ...l, ...patch } : l)));
  return (
    <Dialog title="정렬" className="sheet-sort" onClose={onClose} onOk={() => onApply(levels, header)}>
      <div className="sheet-dup__row">
        <button onClick={() => setLevels([...levels, { col: columns.find((c) => !levels.some((l) => l.col === c.col))?.col ?? columns[0].col, desc: false }])} disabled={levels.length >= Math.min(64, columns.length)}>
          기준 추가
        </button>
        <button onClick={() => setLevels(levels.slice(0, -1))} disabled={levels.length <= 1}>
          기준 삭제
        </button>
        <label className="sheet-check">
          <input type="checkbox" checked={header} onChange={(e) => setHeader(e.target.checked)} />내 데이터에 머리글 표시
        </label>
      </div>
      <div className="sheet-sort__levels">
        {levels.map((l, i) => (
          <div key={i} className="sheet-sort__level">
            <span>{i === 0 ? "정렬 기준" : "다음 기준"}</span>
            <select value={l.col} onChange={(e) => set(i, { col: Number(e.target.value) })}>
              {columns.map((c) => (
                <option key={c.col} value={c.col}>
                  {label(c)}
                </option>
              ))}
            </select>
            <select value={l.desc ? "desc" : "asc"} onChange={(e) => set(i, { desc: e.target.value === "desc" })}>
              <option value="asc">오름차순</option>
              <option value="desc">내림차순</option>
            </select>
          </div>
        ))}
      </div>
    </Dialog>
  );
}

// ───────── 텍스트 나누기 ─────────

export function TextColumnsDialog({ samples, onApply, onClose }: { samples: string[]; onApply: (o: SplitOptions) => void; onClose: () => void }) {
  const [o, setO] = useState<SplitOptions>({ tab: true, comma: true });
  const toggle = (k: keyof SplitOptions) => setO({ ...o, [k]: !o[k] });
  const rows = samples.slice(0, 6).map((t) => splitText(t, o));
  const width = Math.max(1, ...rows.map((r) => r.length));
  return (
    <Dialog title="텍스트 나누기" className="sheet-split" onClose={onClose} onOk={() => onApply(o)}>
      <span className="sheet-dialog__hint">구분 기호로 나눠 오른쪽 열들에 넣습니다 (오른쪽 칸 내용은 덮어씁니다).</span>
      <div className="sheet-dup__row">
        {(
          [
            ["tab", "탭"],
            ["semicolon", "세미콜론"],
            ["comma", "쉼표"],
            ["space", "공백"],
          ] as const
        ).map(([k, l]) => (
          <label key={k} className="sheet-check">
            <input type="checkbox" checked={!!o[k]} onChange={() => toggle(k)} />
            {l}
          </label>
        ))}
        <label className="sheet-check">
          기타
          <input className="sheet-split__other" maxLength={1} value={o.other ?? ""} onChange={(e) => setO({ ...o, other: e.target.value })} />
        </label>
        <label className="sheet-check">
          <input type="checkbox" checked={!!o.merge} onChange={() => toggle("merge")} />
          연속된 구분 기호를 하나로 처리
        </label>
      </div>
      <table className="sheet-split__preview">
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              {Array.from({ length: width }, (_, k) => (
                <td key={k}>{r[k] ?? ""}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </Dialog>
  );
}

// ───────── 행 높이 · 열 너비 ─────────

export function SizeDialog({ title, label, initial, max, onApply, onClose }: { title: string; label: string; initial: number; max: number; onApply: (v: number) => void; onClose: () => void }) {
  const [text, setText] = useState(String(Math.round(initial * 100) / 100));
  const v = Number(text);
  const bad = text.trim() === "" || isNaN(v) || v < 0 || v > max;
  return (
    <Dialog title={title} className="sheet-size" onClose={onClose} onOk={() => !bad && onApply(v)} okDisabled={bad}>
      <label className="sheet-form__inline">
        {label}
        <input autoFocus value={text} onChange={(e) => setText(e.target.value)} onFocus={(e) => e.target.select()} />
      </label>
    </Dialog>
  );
}

// ───────── 시트 이동/복사 ─────────

export function MoveSheetDialog({ name, sheets, current, onApply, onClose }: { name: string; sheets: string[]; current: number; onApply: (before: number, copy: boolean) => void; onClose: () => void }) {
  const [before, setBefore] = useState(Math.min(current + 1, sheets.length));
  const [copy, setCopy] = useState(false);
  return (
    <Dialog title="이동/복사" className="sheet-move" onClose={onClose} onOk={() => onApply(before, copy)}>
      <span>"{name}" 시트를 옮길 자리 (다음 시트의 앞에)</span>
      <div className="sheet-fn__list" role="listbox">
        {[...sheets, "(끝으로 이동)"].map((n, i) => (
          <button key={i} role="option" aria-selected={before === i} className={before === i ? "is-on" : ""} onClick={() => setBefore(i)}>
            {n}
          </button>
        ))}
      </div>
      <label className="sheet-check">
        <input type="checkbox" checked={copy} onChange={(e) => setCopy(e.target.checked)} />
        복사본 만들기
      </label>
    </Dialog>
  );
}

// ───────── 페이지 설정 ─────────

export const PAPERS: { id: number; label: string; w: number; h: number }[] = [
  { id: 9, label: "A4 (210 × 297mm)", w: 8.27, h: 11.69 },
  { id: 8, label: "A3 (297 × 420mm)", w: 11.69, h: 16.54 },
  { id: 11, label: "A5 (148 × 210mm)", w: 5.83, h: 8.27 },
  { id: 13, label: "B5 (182 × 257mm)", w: 7.17, h: 10.12 },
  { id: 1, label: "Letter (8.5 × 11in)", w: 8.5, h: 11 },
  { id: 5, label: "Legal (8.5 × 14in)", w: 8.5, h: 14 },
];

export const MARGIN_PRESETS: { label: string; m: [number, number, number, number, number, number] }[] = [
  { label: "기본", m: [0.7, 0.7, 0.75, 0.75, 0.3, 0.3] },
  { label: "넓게", m: [1, 1, 1, 1, 0.5, 0.5] },
  { label: "좁게", m: [0.25, 0.25, 0.75, 0.75, 0.3, 0.3] },
];

const CM = 2.54;

export function PageSetupDialog({ page, printArea, printTitles, initialTab, onApply, onClose }: { page: PageSetup; printArea: string; printTitles: string; initialTab?: "페이지" | "여백" | "머리글/바닥글" | "시트"; onApply: (page: PageSetup, area: string, titles: string) => void; onClose: () => void }) {
  const [tab, setTab] = useState<"페이지" | "여백" | "머리글/바닥글" | "시트">(initialTab ?? "페이지");
  const [p, setP] = useState<PageSetup>({ ...page, margins: page.margins ?? MARGIN_PRESETS[0].m });
  const [area, setArea] = useState(printArea);
  const titleParts = printTitles.split(",");
  const [titleRows, setTitleRows] = useState(titleParts.find((x) => /^\d+:\d+$/.test(x)) ?? "");
  const [titleCols, setTitleCols] = useState(titleParts.find((x) => /^[A-Z]+:[A-Z]+$/i.test(x)) ?? "");
  // 머리글 · 바닥글: 편집할 종류 (기본 · 첫 페이지 · 짝수 페이지)
  const [hfKind, setHfKind] = useState<"odd" | "first" | "even">("odd");
  const [focus, setFocus] = useState<{ key: keyof PageSetup; part: "left" | "center" | "right" } | null>(null);
  const m = p.margins!;
  const setM = (i: number, cm: string) => {
    const next = [...m] as typeof m;
    next[i] = Math.max(0, Number(cm) / CM || 0);
    setP({ ...p, margins: next });
  };
  const hfKey = (head: boolean): keyof PageSetup => (hfKind === "first" ? (head ? "firstHeader" : "firstFooter") : hfKind === "even" ? (head ? "evenHeader" : "evenFooter") : head ? "header" : "footer");
  const parts = (key: keyof PageSetup) => splitHeaderFooter(p[key] as string | undefined);
  const setPart = (key: keyof PageSetup, part: "left" | "center" | "right", text: string) => {
    const cur = parts(key);
    cur[part] = text;
    setP({ ...p, [key]: joinHeaderFooter(cur.left, cur.center, cur.right) });
  };
  const insertCode = (code: string) => {
    if (!focus) return;
    setPart(focus.key, focus.part, parts(focus.key)[focus.part] + code);
  };
  const hfEditor = (head: boolean) => {
    const key = hfKey(head);
    const cur = parts(key);
    return (
      <div className="sheet-hf">
        <div className="sheet-dup__row">
          <b>{head ? "머리글" : "바닥글"}</b>
          <select
            aria-label={head ? "머리글 목록" : "바닥글 목록"}
            value={HF_PRESETS.find((x) => x.code === ((p[key] as string | undefined) ?? ""))?.code ?? "__custom"}
            onChange={(e) => e.target.value !== "__custom" && setP({ ...p, [key]: e.target.value || undefined })}
          >
            {HF_PRESETS.map((x) => (
              <option key={x.label} value={x.code}>
                {x.label}
              </option>
            ))}
            <option value="__custom">(사용자 지정)</option>
          </select>
        </div>
        <div className="sheet-hf__parts">
          {(["left", "center", "right"] as const).map((part) => (
            <label key={part}>
              {part === "left" ? "왼쪽 구역" : part === "center" ? "가운데 구역" : "오른쪽 구역"}
              <input value={cur[part]} onFocus={() => setFocus({ key, part })} onChange={(e) => setPart(key, part, e.target.value)} />
            </label>
          ))}
        </div>
      </div>
    );
  };
  return (
    <Dialog title="페이지 설정" className="sheet-page" onClose={onClose} onOk={() => onApply(p, area.trim(), [titleCols.trim(), titleRows.trim()].filter(Boolean).join(","))}>
      <div className="sheet-format__tabs" role="tablist">
        {(["페이지", "여백", "머리글/바닥글", "시트"] as const).map((t) => (
          <button key={t} role="tab" aria-selected={t === tab} className={t === tab ? "is-on" : ""} onClick={() => setTab(t)}>
            {t}
          </button>
        ))}
      </div>
      {tab === "페이지" && (
        <div className="sheet-form">
          <div className="sheet-dup__row">
            용지 방향
            <label className="sheet-check">
              <input type="radio" name="orient" checked={p.orientation !== "landscape"} onChange={() => setP({ ...p, orientation: "portrait" })} />
              세로
            </label>
            <label className="sheet-check">
              <input type="radio" name="orient" checked={p.orientation === "landscape"} onChange={() => setP({ ...p, orientation: "landscape" })} />
              가로
            </label>
          </div>
          <div className="sheet-dup__row">
            <label className="sheet-check">
              <input type="radio" name="scale" checked={!p.fit} onChange={() => setP({ ...p, fit: false })} />
              확대/축소 배율
            </label>
            <input className="sheet-page__num" type="number" min={10} max={400} value={p.scale ?? 100} onChange={(e) => setP({ ...p, fit: false, scale: Math.max(10, Math.min(400, Number(e.target.value) || 100)) })} />%
          </div>
          <div className="sheet-dup__row">
            <label className="sheet-check">
              <input type="radio" name="scale" checked={!!p.fit} onChange={() => setP({ ...p, fit: true, fitWidth: p.fitWidth ?? 1, fitHeight: p.fitHeight ?? 0 })} />
              자동 맞춤: 너비
            </label>
            <input className="sheet-page__num" type="number" min={0} max={32767} value={p.fitWidth ?? 1} onChange={(e) => setP({ ...p, fit: true, fitWidth: Math.max(0, Number(e.target.value) || 0) })} />
            쪽 × 높이
            <input className="sheet-page__num" type="number" min={0} max={32767} value={p.fitHeight ?? 0} onChange={(e) => setP({ ...p, fit: true, fitHeight: Math.max(0, Number(e.target.value) || 0) })} />쪽 (0 = 자동)
          </div>
          <label>
            용지 크기
            <select value={p.paper ?? 9} onChange={(e) => setP({ ...p, paper: Number(e.target.value) })}>
              {PAPERS.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.label}
                </option>
              ))}
            </select>
          </label>
          <label>
            시작 페이지 번호 (비우면 자동)
            <input className="sheet-page__num" type="number" min={1} value={p.firstPage ?? ""} onChange={(e) => setP({ ...p, firstPage: e.target.value ? Math.max(1, Number(e.target.value) || 1) : undefined })} />
          </label>
        </div>
      )}
      {tab === "여백" && (
        <div className="sheet-form">
          <div className="sheet-dup__row">
            {MARGIN_PRESETS.map((x) => (
              <button key={x.label} onClick={() => setP({ ...p, margins: x.m })}>
                {x.label}
              </button>
            ))}
          </div>
          <div className="sheet-page__margins">
            {["왼쪽", "오른쪽", "위쪽", "아래쪽", "머리글", "바닥글"].map((l, i) => (
              <label key={l}>
                {l} (cm)
                <input type="number" step={0.1} min={0} value={Math.round(m[i] * CM * 10) / 10} onChange={(e) => setM(i, e.target.value)} />
              </label>
            ))}
          </div>
          <div className="sheet-dup__row">
            페이지 가운데 맞춤
            <label className="sheet-check">
              <input type="checkbox" checked={!!p.centerH} onChange={(e) => setP({ ...p, centerH: e.target.checked || undefined })} />
              가로
            </label>
            <label className="sheet-check">
              <input type="checkbox" checked={!!p.centerV} onChange={(e) => setP({ ...p, centerV: e.target.checked || undefined })} />
              세로
            </label>
          </div>
        </div>
      )}
      {tab === "머리글/바닥글" && (
        <div className="sheet-form">
          <div className="sheet-dup__row">
            <label className="sheet-check">
              <input type="checkbox" checked={!!p.differentOddEven} onChange={(e) => (setP({ ...p, differentOddEven: e.target.checked || undefined }), !e.target.checked && hfKind === "even" && setHfKind("odd"))} />
              짝수와 홀수 페이지를 다르게 지정
            </label>
            <label className="sheet-check">
              <input type="checkbox" checked={!!p.differentFirst} onChange={(e) => (setP({ ...p, differentFirst: e.target.checked || undefined }), !e.target.checked && hfKind === "first" && setHfKind("odd"))} />
              첫 페이지를 다르게 지정
            </label>
          </div>
          {(p.differentFirst || p.differentOddEven) && (
            <div className="sheet-dup__row">
              편집할 페이지
              <select value={hfKind} onChange={(e) => setHfKind(e.target.value as typeof hfKind)}>
                <option value="odd">{p.differentOddEven ? "홀수 페이지" : "모든 페이지"}</option>
                {p.differentFirst && <option value="first">첫 페이지</option>}
                {p.differentOddEven && <option value="even">짝수 페이지</option>}
              </select>
            </div>
          )}
          {hfEditor(true)}
          {hfEditor(false)}
          <div className="sheet-dup__row sheet-hf__codes">
            넣기:
            {[
              ["페이지 번호", "&P"],
              ["페이지 수", "&N"],
              ["현재 날짜", "&D"],
              ["현재 시간", "&T"],
              ["파일 경로", "&Z&F"],
              ["파일 이름", "&F"],
              ["시트 이름", "&A"],
            ].map(([label, code]) => (
              <button key={code} disabled={!focus} onMouseDown={(e) => e.preventDefault()} onClick={() => insertCode(code)}>
                {label}
              </button>
            ))}
          </div>
          <span className="sheet-dialog__hint">구역 칸을 누른 뒤 [넣기] 단추로 코드를 넣으세요. &amp;B 굵게 · &amp;I 기울임 · &amp;U 밑줄 · &amp;12 글자 크기</span>
        </div>
      )}
      {tab === "시트" && (
        <div className="sheet-form">
          <label>
            인쇄 영역 (예: A1:F20, 비우면 데이터 전체)
            <input value={area} onChange={(e) => setArea(e.target.value.toUpperCase())} />
          </label>
          <span className="sheet-dialog__hint">인쇄 제목</span>
          <label>
            반복할 행 (예: 1:2)
            <input value={titleRows} onChange={(e) => setTitleRows(e.target.value)} />
          </label>
          <label>
            반복할 열 (예: A:B)
            <input value={titleCols} onChange={(e) => setTitleCols(e.target.value.toUpperCase())} />
          </label>
          <div className="sheet-dup__row">
            <label className="sheet-check">
              <input type="checkbox" checked={!!p.gridlines} onChange={(e) => setP({ ...p, gridlines: e.target.checked || undefined })} />
              눈금선
            </label>
            <label className="sheet-check">
              <input type="checkbox" checked={!!p.headings} onChange={(e) => setP({ ...p, headings: e.target.checked || undefined })} />
              행/열 머리글
            </label>
            <label className="sheet-check">
              <input type="checkbox" checked={!!p.blackAndWhite} onChange={(e) => setP({ ...p, blackAndWhite: e.target.checked || undefined })} />
              흑백으로
            </label>
            <label className="sheet-check">
              <input type="checkbox" checked={!!p.draft} onChange={(e) => setP({ ...p, draft: e.target.checked || undefined })} />
              간단하게 인쇄
            </label>
          </div>
          <div className="sheet-dup__row">
            페이지 순서
            <label className="sheet-check">
              <input type="radio" name="order" checked={!p.overThenDown} onChange={() => setP({ ...p, overThenDown: undefined })} />
              아래쪽 다음 오른쪽
            </label>
            <label className="sheet-check">
              <input type="radio" name="order" checked={!!p.overThenDown} onChange={() => setP({ ...p, overThenDown: true })} />
              오른쪽 다음 아래쪽
            </label>
          </div>
        </div>
      )}
    </Dialog>
  );
}

// ───────── 셀 삽입 · 삭제 ─────────

export type ShiftChoice = "right" | "down" | "rows" | "cols" | "left" | "up";

export function ShiftDialog({ insert, onApply, onClose }: { insert: boolean; onApply: (c: ShiftChoice) => void; onClose: () => void }) {
  const options: { v: ShiftChoice; label: string }[] = insert
    ? [
        { v: "right", label: "셀을 오른쪽으로 밀기" },
        { v: "down", label: "셀을 아래로 밀기" },
        { v: "rows", label: "행 전체" },
        { v: "cols", label: "열 전체" },
      ]
    : [
        { v: "left", label: "셀을 왼쪽으로 밀기" },
        { v: "up", label: "셀을 위로 밀기" },
        { v: "rows", label: "행 전체" },
        { v: "cols", label: "열 전체" },
      ];
  const [pick, setPick] = useState<ShiftChoice>(options[insert ? 1 : 1].v);
  return (
    <Dialog title={insert ? "삽입" : "삭제"} className="sheet-size" onClose={onClose} onOk={() => onApply(pick)}>
      <div className="sheet-form" style={{ minHeight: 0 }}>
        {options.map((o) => (
          <label key={o.v} className="sheet-check">
            <input type="radio" name="shift" checked={pick === o.v} onChange={() => setPick(o.v)} />
            {o.label}
          </label>
        ))}
      </div>
    </Dialog>
  );
}

// ───────── 표 만들기 ─────────

export function TableDialog({ initialRange, initialHeader, styles, initialStyle, styleLabel, onApply, onClose }: { initialRange: string; initialHeader: boolean; styles: string[]; initialStyle: string; styleLabel: (s: string) => string; onApply: (range: string, header: boolean, style: string) => void; onClose: () => void }) {
  const [range, setRange] = useState(initialRange);
  const [header, setHeader] = useState(initialHeader);
  const [style, setStyle] = useState(initialStyle);
  return (
    <Dialog title="표 만들기" className="sheet-size" onClose={onClose} onOk={() => onApply(range, header, style)} okDisabled={!range.trim()}>
      <div className="sheet-form" style={{ minHeight: 0 }}>
        <label>
          표에 사용할 데이터 범위
          <input autoFocus value={range} onChange={(e) => setRange(e.target.value.toUpperCase())} onFocus={(e) => e.target.select()} />
        </label>
        <label className="sheet-check">
          <input type="checkbox" checked={header} onChange={(e) => setHeader(e.target.checked)} />
          머리글 포함
        </label>
        <label>
          표 스타일
          <select value={style} onChange={(e) => setStyle(e.target.value)}>
            {styles.map((s) => (
              <option key={s} value={s}>
                {styleLabel(s)}
              </option>
            ))}
          </select>
        </label>
      </div>
    </Dialog>
  );
}

// ───────── 시트 보호 ─────────

export function ProtectDialog({ options, onApply, onClose }: { options: { key: string; label: string }[]; onApply: (password: string, allow: string[]) => void; onClose: () => void }) {
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [allow, setAllow] = useState<Set<string>>(new Set());
  const mismatch = pw !== pw2;
  return (
    <Dialog title="시트 보호" className="sheet-valid" onClose={onClose} onOk={() => !mismatch && onApply(pw, [...allow])} okDisabled={mismatch}>
      <div className="sheet-form" style={{ minHeight: 0 }}>
        <label>
          시트 보호 해제 암호 (없어도 됩니다)
          <input type="password" autoFocus value={pw} onChange={(e) => setPw(e.target.value)} />
        </label>
        {pw && (
          <label>
            암호 다시 입력
            <input type="password" value={pw2} onChange={(e) => setPw2(e.target.value)} />
          </label>
        )}
        {pw && mismatch && pw2 && <span className="sheet-dialog__error">암호가 서로 다릅니다.</span>}
        <span className="sheet-dialog__hint">이 시트의 모든 사용자에게 허용할 내용 (잠기지 않은 셀은 언제나 고칠 수 있습니다)</span>
        <div className="sheet-dup__list">
          {options.map((o) => (
            <label key={o.key} className="sheet-check">
              <input
                type="checkbox"
                checked={allow.has(o.key)}
                onChange={() => {
                  const next = new Set(allow);
                  if (next.has(o.key)) next.delete(o.key);
                  else next.add(o.key);
                  setAllow(next);
                }}
              />
              {o.label}
            </label>
          ))}
        </div>
      </div>
    </Dialog>
  );
}

export function PasswordDialog({ title, onApply, onClose }: { title: string; onApply: (password: string) => void; onClose: () => void }) {
  const [pw, setPw] = useState("");
  return (
    <Dialog title={title} className="sheet-size" onClose={onClose} onOk={() => onApply(pw)}>
      <label className="sheet-form__inline">
        암호
        <input type="password" autoFocus value={pw} onChange={(e) => setPw(e.target.value)} />
      </label>
    </Dialog>
  );
}

// ───────── 스파크라인 만들기 ─────────

export function SparklineDialog({ data: initialData, place: initialPlace, onApply, onClose }: { data: string; place: string; onApply: (data: string, place: string) => void; onClose: () => void }) {
  const [data, setData] = useState(initialData);
  const [place, setPlace] = useState(initialPlace);
  return (
    <Dialog title="스파크라인 만들기" className="sheet-size" onClose={onClose} onOk={() => onApply(data, place)} okDisabled={!data.trim() || !place.trim()}>
      <div className="sheet-form" style={{ minHeight: 0 }}>
        <label>
          데이터 범위
          <input autoFocus value={data} onChange={(e) => setData(e.target.value.toUpperCase())} />
        </label>
        <label>
          위치 범위
          <input value={place} onChange={(e) => setPlace(e.target.value.toUpperCase())} />
        </label>
        <span className="sheet-dialog__hint">데이터 범위의 행(또는 열)마다 위치 범위의 칸 하나에 그립니다.</span>
      </div>
    </Dialog>
  );
}
