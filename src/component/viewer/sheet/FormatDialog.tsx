import { useMemo, useState } from "react";
import { CellStyle, CellValue, Edge } from "../../../types/sheet";
import { BorderKind, SHEET_FONTS, SHEET_SIZES } from "./format";
import { formatValue } from "./numfmt";

type Tab = "표시 형식" | "맞춤" | "글꼴" | "테두리" | "채우기" | "보호";

export interface FormatResult {
  /** 바꾼 모양 값만 */
  patch: (st: CellStyle) => CellStyle;
  /** 테두리를 고르면 */
  border?: { kind: BorderKind; edge: Edge };
}

const NUMBER_KINDS = ["일반", "숫자", "통화", "회계", "날짜", "시간", "백분율", "분수", "지수", "텍스트", "사용자 지정"] as const;
type NumberKind = (typeof NUMBER_KINDS)[number];

const DATE_CODES = ["yyyy-mm-dd", 'yyyy"년" m"월" d"일"', 'yyyy"년" m"월" d"일" dddd', "yy-mm-dd", "m/d", 'm"월" d"일"', "yyyy-mm-dd h:mm", "mmm-yy", "d-mmm-yy"];
const TIME_CODES = ["h:mm", "h:mm:ss", "h:mm AM/PM", "h:mm:ss AM/PM", 'h"시" mm"분"', "[h]:mm:ss", "mm:ss.0"];
const FRACTION_CODES = ["# ?/?", "# ??/??", "# ?/2", "# ?/4", "# ?/8", "# ??/100"];
const CUSTOM_CODES = ["General", "0", "0.00", "#,##0", "#,##0.00", "#,##0;-#,##0", "#,##0;[Red]-#,##0", "#,##0.00;[Red]-#,##0.00", "0%", "0.00%", "0.00E+00", "@", '"₩"#,##0', '#,##0"원"', 'yyyy"년" m"월"', "yyyy-mm-dd"];

/** 표시 형식 코드 → 분류와 옵션 (대충 되읽기) */
function kindOf(code: string): NumberKind {
  if (!code || code === "General") return "일반";
  if (code === "@") return "텍스트";
  if (/^_-/.test(code) || code.includes("* ")) return "회계";
  if (/[yd]|m{1,2}["\-/]|[^\]]m+$/i.test(code) && !/^\[?h/i.test(code)) return DATE_CODES.includes(code) ? "날짜" : "사용자 지정";
  if (/^\[?h|^mm:ss/i.test(code)) return TIME_CODES.includes(code) ? "시간" : "사용자 지정";
  if (code.includes("%")) return "백분율";
  if (code.includes("E+")) return "지수";
  if (code.includes("?/")) return "분수";
  if (/[₩$]/.test(code)) return "통화";
  if (/^#?,?#*0(\.0+)?(;.*)?$/.test(code.replace(/\[Red\]|\\-|-/g, ""))) return "숫자";
  return "사용자 지정";
}

function decimalsOf(code: string): number {
  const m = /\.(0+)/.exec(code);
  return m ? m[1].length : 0;
}

export default function FormatDialog({ style, sample, onApply, onClose }: { style: CellStyle; sample: CellValue | undefined; onApply: (r: FormatResult) => void; onClose: () => void }) {
  const [tab, setTab] = useState<Tab>("표시 형식");
  const [draft, setDraft] = useState<CellStyle>(style);
  const [changed, setChanged] = useState<Set<string>>(new Set());
  const set = (patch: Partial<CellStyle>) => {
    setDraft((d) => ({ ...d, ...patch }));
    setChanged((c) => new Set([...c, ...Object.keys(patch)]));
  };
  const setFont = (patch: Partial<CellStyle["font"]>) => {
    setDraft((d) => ({ ...d, font: { ...d.font, ...patch } }));
    setChanged((c) => new Set([...c, ...Object.keys(patch).map((k) => `font.${k}`)]));
  };
  const [kind, setKind] = useState<NumberKind>(kindOf(style.numFmt));
  const [decimals, setDecimals] = useState(decimalsOf(style.numFmt));
  const [comma, setComma] = useState(style.numFmt.includes(","));
  const [negRed, setNegRed] = useState(style.numFmt.includes("[Red]"));
  const [symbol, setSymbol] = useState(style.numFmt.includes("$") ? "$" : "₩");
  const [border, setBorder] = useState<{ kind: BorderKind | null; style: string; color: string }>({ kind: null, style: "thin", color: "#000000" });

  const codeFor = (k: NumberKind, d = decimals, c = comma, red = negRed, sym = symbol): string => {
    const dec = d > 0 ? "." + "0".repeat(d) : "";
    switch (k) {
      case "일반":
        return "General";
      case "숫자": {
        const base = (c ? "#,##0" : "0") + dec;
        return red ? `${base};[Red]-${base}` : base;
      }
      case "통화": {
        const base = `"${sym}"#,##0${dec}`;
        return red ? `${base};[Red]-${base}` : base;
      }
      case "회계":
        return `_-"${sym}"* #,##0${dec}_-;\\-"${sym}"* #,##0${dec}_-;_-"${sym}"* "-"_-;_-@_-`;
      case "백분율":
        return `0${dec}%`;
      case "지수":
        return `0${dec || ".00"}E+00`;
      case "텍스트":
        return "@";
      default:
        return draft.numFmt;
    }
  };
  const setCode = (code: string) => set({ numFmt: code });
  const preview = useMemo(() => (sample ? formatValue(sample, draft.numFmt).text : formatValue({ t: "number", v: 1234.5678 }, draft.numFmt).text), [sample, draft.numFmt]);

  const apply = () => {
    const keys = changed;
    const patch = (st: CellStyle): CellStyle => {
      const out: CellStyle = { ...st, font: { ...st.font } };
      for (const k of keys) {
        if (k.startsWith("font.")) {
          const fk = k.slice(5) as keyof CellStyle["font"];
          (out.font as unknown as Record<string, unknown>)[fk] = draft.font[fk];
        } else (out as unknown as Record<string, unknown>)[k] = (draft as unknown as Record<string, unknown>)[k];
      }
      return out;
    };
    onApply({ patch, border: border.kind ? { kind: border.kind, edge: { style: border.style, color: border.color } } : undefined });
  };

  return (
    <div className="sheet-menu-backdrop sheet-dialog-backdrop" onMouseDown={onClose}>
      <div
        className="sheet-dialog sheet-format"
        role="dialog"
        aria-label="셀 서식"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Escape") onClose();
          if (e.key === "Enter" && (e.target as HTMLElement).tagName !== "BUTTON") apply();
        }}
      >
        <div className="sheet-dialog__title">셀 서식</div>
        <div className="sheet-format__tabs" role="tablist">
          {(["표시 형식", "맞춤", "글꼴", "테두리", "채우기", "보호"] as Tab[]).map((t) => (
            <button key={t} role="tab" aria-selected={t === tab} className={t === tab ? "is-on" : ""} onClick={() => setTab(t)}>
              {t}
            </button>
          ))}
        </div>
        <div className="sheet-format__body">
          {tab === "표시 형식" && (
            <div className="sheet-format__number">
              <div className="sheet-format__kinds" role="listbox" aria-label="범주">
                {NUMBER_KINDS.map((k) => (
                  <button
                    key={k}
                    className={k === kind ? "is-on" : ""}
                    onClick={() => {
                      setKind(k);
                      if (k === "날짜") setCode(DATE_CODES[0]);
                      else if (k === "시간") setCode(TIME_CODES[0]);
                      else if (k === "분수") setCode(FRACTION_CODES[0]);
                      else if (k !== "사용자 지정") setCode(codeFor(k));
                    }}
                  >
                    {k}
                  </button>
                ))}
              </div>
              <div className="sheet-format__opts">
                <div className="sheet-format__preview">
                  보기: <b>{preview || " "}</b>
                </div>
                {["숫자", "통화", "회계", "백분율", "지수"].includes(kind) && (
                  <label>
                    소수 자릿수
                    <input
                      type="number"
                      min={0}
                      max={10}
                      value={decimals}
                      onChange={(e) => {
                        const d = Math.max(0, Math.min(10, Number(e.target.value) || 0));
                        setDecimals(d);
                        setCode(codeFor(kind, d));
                      }}
                    />
                  </label>
                )}
                {kind === "숫자" && (
                  <label className="sheet-format__check">
                    <input
                      type="checkbox"
                      checked={comma}
                      onChange={(e) => {
                        setComma(e.target.checked);
                        setCode(codeFor(kind, decimals, e.target.checked));
                      }}
                    />
                    1000 단위 구분 기호(,) 사용
                  </label>
                )}
                {(kind === "숫자" || kind === "통화") && (
                  <label className="sheet-format__check">
                    <input
                      type="checkbox"
                      checked={negRed}
                      onChange={(e) => {
                        setNegRed(e.target.checked);
                        setCode(codeFor(kind, decimals, comma, e.target.checked));
                      }}
                    />
                    음수는 빨간색으로
                  </label>
                )}
                {(kind === "통화" || kind === "회계") && (
                  <label>
                    기호
                    <select
                      value={symbol}
                      onChange={(e) => {
                        setSymbol(e.target.value);
                        setCode(codeFor(kind, decimals, comma, negRed, e.target.value));
                      }}
                    >
                      <option value="₩">₩ 한국어</option>
                      <option value="$">$ 영어(미국)</option>
                      <option value="€">€ 유로</option>
                      <option value="¥">¥ 일본어</option>
                    </select>
                  </label>
                )}
                {(kind === "날짜" || kind === "시간" || kind === "분수") && (
                  <div className="sheet-format__codes">
                    {(kind === "날짜" ? DATE_CODES : kind === "시간" ? TIME_CODES : FRACTION_CODES).map((c) => (
                      <button key={c} className={c === draft.numFmt ? "is-on" : ""} onClick={() => setCode(c)}>
                        {formatValue({ t: "number", v: kind === "분수" ? 1.375 : 46316.5625 }, c).text}
                      </button>
                    ))}
                  </div>
                )}
                {kind === "사용자 지정" && (
                  <>
                    <label>
                      형식
                      <input value={draft.numFmt} onChange={(e) => setCode(e.target.value)} spellCheck={false} />
                    </label>
                    <div className="sheet-format__codes">
                      {CUSTOM_CODES.map((c) => (
                        <button key={c} className={c === draft.numFmt ? "is-on" : ""} onClick={() => setCode(c)}>
                          {c}
                        </button>
                      ))}
                    </div>
                  </>
                )}
              </div>
            </div>
          )}
          {tab === "맞춤" && (
            <div className="sheet-format__grid">
              <label>
                가로
                <select value={draft.hAlign ?? ""} onChange={(e) => set({ hAlign: (e.target.value || undefined) as CellStyle["hAlign"] })}>
                  <option value="">일반</option>
                  <option value="left">왼쪽</option>
                  <option value="center">가운데</option>
                  <option value="right">오른쪽</option>
                  <option value="fill">채우기</option>
                  <option value="justify">양쪽 맞춤</option>
                  <option value="centerContinuous">선택 영역의 가운데로</option>
                  <option value="distributed">균등 분할</option>
                </select>
              </label>
              <label>
                세로
                <select value={draft.vAlign ?? "bottom"} onChange={(e) => set({ vAlign: (e.target.value === "bottom" ? undefined : e.target.value) as CellStyle["vAlign"] })}>
                  <option value="top">위쪽</option>
                  <option value="center">가운데</option>
                  <option value="bottom">아래쪽</option>
                  <option value="justify">양쪽 맞춤</option>
                  <option value="distributed">균등 분할</option>
                </select>
              </label>
              <label>
                들여쓰기
                <input type="number" min={0} max={15} value={draft.indent} onChange={(e) => set({ indent: Math.max(0, Math.min(15, Number(e.target.value) || 0)) })} />
              </label>
              <label>
                방향(도)
                <input type="number" min={-90} max={90} value={draft.rotation > 90 && draft.rotation !== 255 ? 90 - draft.rotation : draft.rotation === 255 ? 0 : draft.rotation} onChange={(e) => {
                  const v = Math.max(-90, Math.min(90, Number(e.target.value) || 0));
                  set({ rotation: v < 0 ? 90 - v : v });
                }} />
              </label>
              <label className="sheet-format__check">
                <input type="checkbox" checked={!!draft.wrap} onChange={(e) => set({ wrap: e.target.checked || undefined })} />
                텍스트 줄 바꿈
              </label>
              <label className="sheet-format__check">
                <input type="checkbox" checked={!!draft.shrink} onChange={(e) => set({ shrink: e.target.checked || undefined })} />
                셀에 맞춤
              </label>
            </div>
          )}
          {tab === "글꼴" && (
            <div className="sheet-format__grid">
              <label>
                글꼴
                <select value={draft.font.name} onChange={(e) => setFont({ name: e.target.value })}>
                  {!SHEET_FONTS.includes(draft.font.name) && <option value={draft.font.name}>{draft.font.name}</option>}
                  {SHEET_FONTS.map((f) => (
                    <option key={f} value={f}>
                      {f}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                크기
                <select value={draft.font.size} onChange={(e) => setFont({ size: Number(e.target.value) })}>
                  {!SHEET_SIZES.includes(draft.font.size) && <option value={draft.font.size}>{draft.font.size}</option>}
                  {SHEET_SIZES.map((v) => (
                    <option key={v} value={v}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                색
                <input type="color" value={draft.font.color ?? "#000000"} onChange={(e) => setFont({ color: e.target.value.toUpperCase() })} />
              </label>
              <label>
                밑줄
                <select value={draft.font.underline ?? ""} onChange={(e) => setFont({ underline: (e.target.value || undefined) as CellStyle["font"]["underline"] })}>
                  <option value="">없음</option>
                  <option value="single">실선</option>
                  <option value="double">이중 실선</option>
                </select>
              </label>
              <label className="sheet-format__check">
                <input type="checkbox" checked={!!draft.font.bold} onChange={(e) => setFont({ bold: e.target.checked || undefined })} />
                굵게
              </label>
              <label className="sheet-format__check">
                <input type="checkbox" checked={!!draft.font.italic} onChange={(e) => setFont({ italic: e.target.checked || undefined })} />
                기울임꼴
              </label>
              <label className="sheet-format__check">
                <input type="checkbox" checked={!!draft.font.strike} onChange={(e) => setFont({ strike: e.target.checked || undefined })} />
                취소선
              </label>
              <label className="sheet-format__check">
                <input type="checkbox" checked={draft.font.vert === "superscript"} onChange={(e) => setFont({ vert: e.target.checked ? "superscript" : undefined })} />
                위 첨자
              </label>
              <label className="sheet-format__check">
                <input type="checkbox" checked={draft.font.vert === "subscript"} onChange={(e) => setFont({ vert: e.target.checked ? "subscript" : undefined })} />
                아래 첨자
              </label>
              <div className="sheet-format__sample" style={{ fontFamily: draft.font.name, fontWeight: draft.font.bold ? 700 : 400, fontStyle: draft.font.italic ? "italic" : undefined, color: draft.font.color, textDecoration: [draft.font.underline && "underline", draft.font.strike && "line-through"].filter(Boolean).join(" ") || undefined }}>
                가나다 AaBbCc 123
              </div>
            </div>
          )}
          {tab === "테두리" && (
            <div className="sheet-format__grid">
              <div className="sheet-format__codes">
                {(
                  [
                    ["none", "없음"],
                    ["outside", "윤곽선"],
                    ["inside", "안쪽"],
                    ["all", "모두"],
                    ["top", "위쪽"],
                    ["bottom", "아래쪽"],
                    ["left", "왼쪽"],
                    ["right", "오른쪽"],
                  ] as [BorderKind, string][]
                ).map(([k, label]) => (
                  <button key={k} className={border.kind === k ? "is-on" : ""} onClick={() => setBorder({ ...border, kind: k })}>
                    {label}
                  </button>
                ))}
              </div>
              <label>
                선 스타일
                <select value={border.style} onChange={(e) => setBorder({ ...border, style: e.target.value })}>
                  <option value="thin">가는 실선</option>
                  <option value="medium">보통 실선</option>
                  <option value="thick">굵은 실선</option>
                  <option value="dashed">파선</option>
                  <option value="dotted">점선</option>
                  <option value="double">이중선</option>
                  <option value="hair">아주 가는 선</option>
                </select>
              </label>
              <label>
                색
                <input type="color" value={border.color} onChange={(e) => setBorder({ ...border, color: e.target.value.toUpperCase() })} />
              </label>
            </div>
          )}
          {tab === "보호" && (
            <div className="sheet-form">
              <label className="sheet-format__check">
                <input type="checkbox" checked={!draft.unlocked} onChange={(e) => set({ unlocked: e.target.checked ? undefined : true })} />
                잠금
              </label>
              <label className="sheet-format__check">
                <input type="checkbox" checked={!!draft.hiddenFormula} onChange={(e) => set({ hiddenFormula: e.target.checked || undefined })} />
                숨김
              </label>
              <p className="sheet-dialog__hint">셀을 잠그거나 수식을 숨기는 것은 시트를 보호해야 적용됩니다 ([검토] 탭 › 시트 보호).</p>
            </div>
          )}
          {tab === "채우기" && (
            <div className="sheet-format__grid">
              <div className="sheet-format__palette">
                <button className={!draft.fill ? "is-on" : ""} onClick={() => set({ fill: undefined })}>
                  색 없음
                </button>
                {["#FFFFFF", "#F2F2F2", "#D9D9D9", "#BFBFBF", "#FFF2CC", "#FFE699", "#FCE4D6", "#F8CBAD", "#DDEBF7", "#BDD7EE", "#E2EFDA", "#C6E0B4", "#EDEDED", "#FFFF00", "#FFC000", "#FF0000", "#92D050", "#00B050", "#00B0F0", "#0070C0", "#7030A0"].map((c) => (
                  <button key={c} title={c} className={`sheet-format__swatch${draft.fill === c ? " is-on" : ""}`} style={{ background: c }} onClick={() => set({ fill: c })} />
                ))}
              </div>
              <label>
                다른 색
                <input type="color" value={draft.fill ?? "#FFFFFF"} onChange={(e) => set({ fill: e.target.value.toUpperCase() })} />
              </label>
            </div>
          )}
        </div>
        <div className="sheet-dialog__buttons">
          <button onClick={onClose}>취소</button>
          <button className="is-primary" onClick={apply}>
            확인
          </button>
        </div>
      </div>
    </div>
  );
}
