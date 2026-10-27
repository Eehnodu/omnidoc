/** 보기 탭 대화 상자: 확대/축소 */
import { useState } from "react";
import { DocProps, Sheet, SheetPicture, Workbook } from "../../../types/sheet";
import { Dialog } from "./DataDialogs";
import { chartUrl } from "./chart";

const PRESETS = [200, 100, 75, 50, 25];

export function ZoomDialog({ zoom, onApply, onClose }: { zoom: number; onApply: (z: number | "fit") => void; onClose: () => void }) {
  const cur = Math.round(zoom * 100);
  const [pick, setPick] = useState<number | "fit" | "custom">(PRESETS.includes(cur) ? cur : "custom");
  const [custom, setCustom] = useState(cur);
  const value = pick === "custom" ? custom : pick;
  const ok = value === "fit" || (value >= 10 && value <= 400);
  return (
    <Dialog title="확대/축소" className="sheet-valid" onClose={onClose} onOk={() => ok && onApply(value === "fit" ? "fit" : value / 100)} okDisabled={!ok}>
      <div className="sheet-form" style={{ minHeight: 0 }}>
        <span className="sheet-dialog__hint">배율</span>
        {PRESETS.map((p) => (
          <label key={p} className="sheet-check">
            <input type="radio" name="zoom" checked={pick === p} onChange={() => setPick(p)} />
            {p}%
          </label>
        ))}
        <label className="sheet-check">
          <input type="radio" name="zoom" checked={pick === "fit"} onChange={() => setPick("fit")} />
          선택 영역에 맞춤
        </label>
        <label className="sheet-check">
          <input type="radio" name="zoom" checked={pick === "custom"} onChange={() => setPick("custom")} />
          사용자 지정:
          <input type="number" min={10} max={400} style={{ width: 70 }} value={custom} onFocus={() => setPick("custom")} onChange={(e) => setCustom(Number(e.target.value) || 0)} />%
        </label>
      </div>
    </Dialog>
  );
}

/** 셀 없는 시트: 차트 시트는 차트를 창에 꽉 차게, 매크로 · 대화 상자 시트는 안내 */
export function KindSheet({ wb, sheet }: { wb: Workbook; sheet: Sheet }) {
  if (sheet.kind === "chart") {
    const p = sheet.pictures?.[0];
    const src = p ? (p.chart ? chartUrl(wb, p.chart, 960, 600) : wb.images[p.image]) : undefined;
    return <div className="sheet-kind">{src ? <img className="sheet-kind__chart" src={src} alt={`${sheet.name} 차트`} /> : <span>차트를 읽지 못했습니다.</span>}</div>;
  }
  return (
    <div className="sheet-kind">
      <span>
        {sheet.kind === "macro" ? "Excel 4.0 매크로 시트입니다." : "Excel 5.0 대화 상자 시트입니다."} 내용은 저장할 때 그대로 남지만 omnidoc 에서는 보거나 실행할 수 없습니다 (Excel 전용 형식).
      </span>
    </div>
  );
}

const SYMBOLS: { name: string; chars: string }[] = [
  { name: "일반 기호", chars: "※☆★○●◎◇◆□■△▲▽▼→←↑↓↔〓◁◀▷▶♤♠♡♥♧♣⊙◈▣◐◑▒▤▥▨▧▦▩♨☏☎☜☞¶†‡↕↗↙↖↘♭♩♪♬㉿㈜№㏇™㏂㏘℡€®" },
  { name: "문장 부호", chars: "、。·‥…¨〃­―∥＼∼´～ˇ˘˝˚˙¸˛¡¿ː‘’“”〔〕〈〉《》「」『』【】" },
  { name: "수학 기호", chars: "±×÷≠≤≥∞∴♂♀∠⊥⌒∂∇≡≒§∽∝∵∫∬∈∋⊆⊇⊂⊃∪∩∧∨￢⇒⇔∀∃∮∑∏√∛∜∟⊿°′″℃Å￠￡￥%‰" },
  { name: "통화 · 단위", chars: "₩$€£¥¢₹₽㎕㎖㎗ℓ㎘㏄㎣㎤㎥㎦㎙㎚㎛㎜㎝㎞㎟㎠㎡㎢㏊㎍㎎㎏㏏㎈㎉㏈㎧㎨㎰㎱㎲㎳㎴㎵㎶㎷㎸㎹㎀㎁㎂㎃㎄㎺㎻㎼㎽㎾㎿㎐㎑㎒㎓㎔Ω㏀㏁㎊㎋㎌㏖㏅㎭㎮㎯㏛㎩㎪㎫㎬㏝㏐㏓㏃㏉㏜㏆" },
  { name: "원 · 괄호 숫자", chars: "①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑴⑵⑶⑷⑸⑹⑺⑻⑼⑽⑾⑿⒀⒁⒂ⅰⅱⅲⅳⅴⅵⅶⅷⅸⅹⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩ㉠㉡㉢㉣㉤㉥㉦㉧㉨㉩㉪㉫㉬㉭㉮㉯㉰㉱㉲㉳㉴㉵㉶㉷㉸㉹㉺㉻⒜⒝⒞⒟⒠⒡⒢⒣⒤⒥" },
  { name: "그리스 · 라틴", chars: "ΑΒΓΔΕΖΗΘΙΚΛΜΝΞΟΠΡΣΤΥΦΧΨΩαβγδεζηθικλμνξοπρστυφχψωÆÐªĦĲĿŁØŒºÞŦŊæđðħıĳĸŀłøœßþŧŋŉ" },
  { name: "선 · 상자", chars: "─│┌┐┘└├┬┤┴┼━┃┏┓┛┗┣┳┫┻╋┠┯┨┷┿┝┰┥┸╂" },
  { name: "한글 자모", chars: "ㄱㄲㄳㄴㄵㄶㄷㄸㄹㄺㄻㄼㄽㄾㄿㅀㅁㅂㅃㅄㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎㅏㅐㅑㅒㅓㅔㅕㅖㅗㅘㅙㅚㅛㅜㅝㅞㅟㅠㅡㅢㅣ" },
];

/** 삽입 › 기호 */
export function SymbolDialog({ onInsert, onClose }: { onInsert: (ch: string) => void; onClose: () => void }) {
  const [group, setGroup] = useState(0);
  const [pick, setPick] = useState<string | null>(null);
  const [recent, setRecent] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem("omnidoc.symbols") ?? "[]");
    } catch {
      return [];
    }
  });
  const put = (ch: string) => {
    onInsert(ch);
    const next = [ch, ...recent.filter((x) => x !== ch)].slice(0, 16);
    setRecent(next);
    try {
      localStorage.setItem("omnidoc.symbols", JSON.stringify(next));
    } catch {
      /* 저장 못 해도 괜찮다 */
    }
  };
  const chars = [...SYMBOLS[group].chars];
  return (
    <Dialog title="기호" className="sheet-symbol" onClose={onClose} onOk={() => (pick ? (put(pick), onClose()) : onClose())} okLabel="삽입">
      <div className="sheet-form" style={{ minHeight: 0 }}>
        <label>
          하위 집합
          <select value={group} onChange={(e) => setGroup(Number(e.target.value))}>
            {SYMBOLS.map((g, i) => (
              <option key={g.name} value={i}>
                {g.name}
              </option>
            ))}
          </select>
        </label>
        <div className="sheet-symbol__grid" role="listbox" aria-label="기호">
          {chars.map((ch, i) => (
            <button key={i} role="option" aria-selected={pick === ch} className={pick === ch ? "is-on" : ""} onClick={() => setPick(ch)} onDoubleClick={() => put(ch)}>
              {ch}
            </button>
          ))}
        </div>
        {recent.length > 0 && (
          <>
            <span className="sheet-dialog__hint">최근에 사용한 기호</span>
            <div className="sheet-symbol__grid">
              {recent.map((ch) => (
                <button key={ch} onClick={() => setPick(ch)} onDoubleClick={() => put(ch)}>
                  {ch}
                </button>
              ))}
            </div>
          </>
        )}
        <span className="sheet-dialog__hint">두 번 누르면 바로 넣습니다. 편집 중이면 커서 자리에, 아니면 고른 칸 글 끝에 넣습니다.</span>
      </div>
    </Dialog>
  );
}

/** 그림 · 도형 크기 및 속성 (높이 · 너비 · 대체 텍스트 · 이름) */
export function PicturePropsDialog({ pic, onApply, onClose }: { pic: SheetPicture; onApply: (patch: Partial<SheetPicture>) => void; onClose: () => void }) {
  const [w, setW] = useState(Math.round((pic.size?.[0] ?? 100) * 0.75 * 100) / 100);
  const [h, setH] = useState(Math.round((pic.size?.[1] ?? 100) * 0.75 * 100) / 100);
  const [lock, setLock] = useState(!pic.shape);
  const [alt, setAlt] = useState(pic.alt ?? "");
  const [name, setName] = useState(pic.name ?? "");
  const ratio = (pic.size?.[0] ?? 1) / Math.max(1, pic.size?.[1] ?? 1);
  return (
    <Dialog
      title="크기 및 속성"
      className="sheet-valid"
      onClose={onClose}
      onOk={() => onApply({ size: [Math.max(1, w / 0.75), Math.max(1, h / 0.75)], alt: alt.trim() || undefined, name: name.trim() || undefined })}
    >
      <div className="sheet-form" style={{ minHeight: 0 }}>
        <div className="sheet-dup__row">
          <label>
            높이 (pt){" "}
            <input type="number" min={1} style={{ width: 80 }} value={h} onChange={(e) => (setH(Number(e.target.value) || 1), lock && setW(Math.round((Number(e.target.value) || 1) * ratio * 100) / 100))} />
          </label>
          <label>
            너비 (pt){" "}
            <input type="number" min={1} style={{ width: 80 }} value={w} onChange={(e) => (setW(Number(e.target.value) || 1), lock && setH(Math.round(((Number(e.target.value) || 1) / ratio) * 100) / 100))} />
          </label>
        </div>
        <label className="sheet-check">
          <input type="checkbox" checked={lock} onChange={(e) => setLock(e.target.checked)} />
          가로 세로 비율 고정
        </label>
        <label>
          이름
          <input value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label>
          대체 텍스트 (화면 읽기 프로그램용 설명)
          <textarea rows={3} value={alt} onChange={(e) => setAlt(e.target.value)} />
        </label>
      </div>
    </Dialog>
  );
}

/** 파일 › 정보 › 속성 */
export function DocPropsDialog({ props, file, onApply, onClose }: { props: DocProps; file: string; onApply: (p: DocProps) => void; onClose: () => void }) {
  const [p, setP] = useState<DocProps>(props);
  const field = (k: keyof DocProps, label: string, area = false) => (
    <label key={k}>
      {label}
      {area ? <textarea rows={3} value={p[k] ?? ""} onChange={(e) => setP({ ...p, [k]: e.target.value || undefined })} /> : <input value={p[k] ?? ""} onChange={(e) => setP({ ...p, [k]: e.target.value || undefined })} />}
    </label>
  );
  const when = (v?: string) => (v ? new Date(v).toLocaleString("ko-KR") : "-");
  return (
    <Dialog title={`속성 - ${file}`} className="sheet-valid" onClose={onClose} onOk={() => onApply(p)}>
      <div className="sheet-form" style={{ minHeight: 0 }}>
        {field("title", "제목")}
        {field("subject", "주제")}
        {field("creator", "만든 이")}
        {field("category", "범주")}
        {field("keywords", "키워드 (쉼표로)")}
        {field("description", "설명", true)}
        <span className="sheet-dialog__hint">
          만든 날짜 {when(props.created)} · 마지막 수정 {when(props.modified)} {props.lastModifiedBy ? `(${props.lastModifiedBy})` : ""}
        </span>
      </div>
    </Dialog>
  );
}

export type EnterMove = "down" | "right" | "up" | "left" | "none";

export interface SheetOptions {
  calcMode?: Workbook["calcMode"];
  iterate: boolean;
  iterateCount: number;
  iterateDelta: number;
  errorCheck: boolean;
  enterMove: EnterMove;
  formulaBar: boolean;
  showGrid: boolean;
  hideZeros: boolean;
  hideHeaders: boolean;
}

/** 파일 › 옵션 (Excel 옵션의 수식 · 고급) */
export function OptionsDialog({ initial, onApply, onClose }: { initial: SheetOptions; onApply: (o: SheetOptions) => void; onClose: () => void }) {
  const [o, setO] = useState(initial);
  const [tab, setTab] = useState<"수식" | "고급">("수식");
  const check = (k: keyof SheetOptions, label: string, invert = false) => (
    <label className="sheet-check" key={k}>
      <input type="checkbox" checked={invert ? !o[k] : !!o[k]} onChange={(e) => setO({ ...o, [k]: invert ? !e.target.checked : e.target.checked })} />
      {label}
    </label>
  );
  return (
    <Dialog title="옵션" className="sheet-valid" onClose={onClose} onOk={() => onApply(o)}>
      <div className="sheet-format__tabs" role="tablist">
        {(["수식", "고급"] as const).map((t) => (
          <button key={t} role="tab" aria-selected={t === tab} className={t === tab ? "is-on" : ""} onClick={() => setTab(t)}>
            {t}
          </button>
        ))}
      </div>
      {tab === "수식" ? (
        <div className="sheet-form" style={{ minHeight: 0 }}>
          <span className="sheet-dialog__hint">통합 문서 계산</span>
          {([["자동", undefined], ["데이터 표만 제외하고 자동", "autoNoTable"], ["수동", "manual"]] as const).map(([label, v]) => (
            <label className="sheet-check" key={label}>
              <input type="radio" name="calc" checked={o.calcMode === v} onChange={() => setO({ ...o, calcMode: v })} />
              {label}
            </label>
          ))}
          {check("iterate", "반복 계산 사용")}
          <div className="sheet-dup__row">
            <label>
              최대 반복 횟수{" "}
              <input type="number" min={1} max={32767} style={{ width: 80 }} disabled={!o.iterate} value={o.iterateCount} onChange={(e) => setO({ ...o, iterateCount: Math.max(1, Number(e.target.value) || 100) })} />
            </label>
            <label>
              최대 변화{" "}
              <input type="number" min={0} step={0.001} style={{ width: 80 }} disabled={!o.iterate} value={o.iterateDelta} onChange={(e) => setO({ ...o, iterateDelta: Math.max(0, Number(e.target.value) || 0) })} />
            </label>
          </div>
          <span className="sheet-dialog__hint">오류 검사</span>
          {check("errorCheck", "백그라운드 오류 검사 사용 (녹색 삼각형)")}
        </div>
      ) : (
        <div className="sheet-form" style={{ minHeight: 0 }}>
          <span className="sheet-dialog__hint">편집 옵션</span>
          <label>
            Enter 키를 누른 후 다음 셀로 이동
            <select value={o.enterMove} onChange={(e) => setO({ ...o, enterMove: e.target.value as EnterMove })}>
              <option value="down">아래쪽</option>
              <option value="right">오른쪽</option>
              <option value="up">위쪽</option>
              <option value="left">왼쪽</option>
              <option value="none">이동하지 않음</option>
            </select>
          </label>
          <span className="sheet-dialog__hint">표시</span>
          {check("formulaBar", "수식 입력줄 표시")}
          <span className="sheet-dialog__hint">이 워크시트의 표시 옵션</span>
          {check("hideHeaders", "행 및 열 머리글 표시", true)}
          {check("showGrid", "눈금선 표시")}
          {check("hideZeros", "0 값이 있는 셀에 0 표시", true)}
        </div>
      )}
    </Dialog>
  );
}

/** 삽입 › 슬라이서: 표의 열 고르기 */
export function SlicerInsertDialog({ columns, onApply, onClose, title = "슬라이서 삽입", empty }: { columns: string[]; onApply: (cols: string[]) => void; onClose: () => void; title?: string; empty?: string }) {
  const [pick, setPick] = useState<string[]>([]);
  return (
    <Dialog title={title} className="sheet-valid" onClose={onClose} onOk={() => pick.length && onApply(columns.filter((c) => pick.includes(c)))} okDisabled={!pick.length}>
      <div className="sheet-dup__list">
        {!columns.length && empty && <span className="sheet-dialog__hint">{empty}</span>}
        {columns.map((c) => (
          <label key={c} className="sheet-check">
            <input type="checkbox" checked={pick.includes(c)} onChange={(e) => setPick(e.target.checked ? [...pick, c] : pick.filter((x) => x !== c))} />
            {c}
          </label>
        ))}
      </div>
    </Dialog>
  );
}

export interface InspectFinding {
  key: "comments" | "props" | "headers" | "hiddenRows" | "hiddenSheets" | "macros" | "names";
  title: string;
  detail: string;
  /** 지울 수 있는지 (매크로는 .xlsx 로 저장해야 빠진다) */
  action?: string;
}

/** 파일 › 정보 › 문서 검사 */
export function inspectWorkbook(wb: Workbook): InspectFinding[] {
  const out: InspectFinding[] = [];
  const notes = wb.sheets.reduce((a, s) => a + (s.notes?.length ?? 0), 0);
  const threads = wb.sheets.reduce((a, s) => a + (s.threads?.length ?? 0), 0);
  if (notes || threads) out.push({ key: "comments", title: "메모 및 노트", detail: `메모 ${threads}개, 노트 ${notes}개`, action: "모두 제거" });
  const p = wb.props ?? {};
  if (p.creator || p.lastModifiedBy || p.title || p.subject || p.keywords || p.description || p.category || wb.persons?.length) out.push({ key: "props", title: "문서 속성 및 개인 정보", detail: [p.creator && `만든 이: ${p.creator}`, p.lastModifiedBy && `마지막 수정: ${p.lastModifiedBy}`, p.title && `제목: ${p.title}`, wb.persons?.length && `메모 작성자 ${wb.persons.length}명`].filter(Boolean).join(" · ") || "문서 속성이 있습니다", action: "모두 제거" });
  const hf = wb.sheets.filter((s) => s.page?.header || s.page?.footer || s.page?.firstHeader || s.page?.evenHeader);
  if (hf.length) out.push({ key: "headers", title: "머리글 및 바닥글", detail: `${hf.map((s) => s.name).join(", ")} 시트`, action: "모두 제거" });
  const hiddenRows = wb.sheets.reduce((a, s) => a + s.rows.filter((r) => r.hidden).length + s.cols.filter((c) => c.hidden).length, 0);
  if (hiddenRows) out.push({ key: "hiddenRows", title: "숨겨진 행 및 열", detail: `숨겨진 행 · 열 ${hiddenRows}개 (내용이 그대로 남아 있습니다)`, action: "모두 표시" });
  const hiddenSheets = wb.sheets.filter((s) => s.hidden);
  if (hiddenSheets.length) out.push({ key: "hiddenSheets", title: "숨겨진 워크시트", detail: hiddenSheets.map((s) => s.name).join(", "), action: "모두 표시" });
  const names = (wb.definedNames ?? []).filter((n) => !n.name.startsWith("_xlnm.") && /#REF!/.test(n.value));
  if (names.length) out.push({ key: "names", title: "깨진 정의된 이름", detail: names.map((n) => n.name).join(", "), action: "제거" });
  if (wb.macros?.length) out.push({ key: "macros", title: "매크로 (VBA)", detail: `모듈 ${wb.macros.length}개. 다른 이름으로 저장에서 .xlsx 로 저장하면 매크로가 빠집니다.` });
  return out;
}

export function InspectDialog({ wb, onFix, onClose }: { wb: Workbook; onFix: (key: InspectFinding["key"]) => void; onClose: () => void }) {
  const items = inspectWorkbook(wb);
  return (
    <Dialog title="문서 검사" className="sheet-valid" onClose={onClose} onOk={onClose} okLabel="닫기">
      <div className="sheet-form" style={{ minHeight: 0 }}>
        <span className="sheet-dialog__hint">다른 사람과 나누기 전에 숨겨진 데이터와 개인 정보를 확인하세요.</span>
        {!items.length && <span>문제가 될 만한 항목을 찾지 못했습니다.</span>}
        {items.map((it) => (
          <div key={it.key} className="sheet-inspect">
            <div>
              <b>{it.title}</b>
              <span className="sheet-dialog__hint">{it.detail}</span>
            </div>
            {it.action && <button onClick={() => onFix(it.key)}>{it.action}</button>}
          </div>
        ))}
      </div>
    </Dialog>
  );
}
