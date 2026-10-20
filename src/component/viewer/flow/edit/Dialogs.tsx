/**
 * 글자 모양(Alt+L) · 문단 모양(Alt+T) 창. 값은 pt로 보여 주고 모델에는 HWPUNIT(1pt = 100)으로 넣는다.
 */
import { ReactNode, useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { CharStyle, Page, ParaStyle } from "../../../../types/flow";

export const FONTS = [
  "함초롬바탕",
  "함초롬돋움",
  "맑은 고딕",
  "바탕",
  "돋움",
  "굴림",
  "궁서",
  "나눔고딕",
  "나눔명조",
  "HY헤드라인M",
  "Arial",
  "Times New Roman",
];

/** 명조 계열이면 대체 글꼴도 명조로 */
export const looksSerif = (face: string) => /바탕|명조|궁서|Times|Batang|Myeongjo|serif/i.test(face);

function Modal({ title, onClose, onApply, children }: { title: string; onClose: () => void; onApply: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>("input, select")?.focus();
  }, []);
  return (
    <div className="dialog-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={ref}
        className="dialog"
        role="dialog"
        aria-label={title}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Escape") onClose();
          if (e.key === "Enter" && (e.target as HTMLElement).tagName !== "BUTTON") {
            e.preventDefault();
            onApply();
          }
        }}
      >
        <div className="dialog__head">
          <span>{title}</span>
          <button className="dialog__close" aria-label="닫기" onClick={onClose}>
            <X size={16} />
          </button>
        </div>
        <div className="dialog__body">{children}</div>
        <div className="dialog__foot">
          <button className="dialog__btn" onClick={onClose}>
            취소
          </button>
          <button className="dialog__btn dialog__btn--primary" onClick={onApply}>
            설정
          </button>
        </div>
      </div>
    </div>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="dialog__field">
      <span>{label}</span>
      {children}
    </label>
  );
}

/**
 * 범위가 있는 정수 칸. 지우거나 고치는 동안에는 친 글자를 그대로 두고(바로 다른 값으로 채우면
 * 이어 친 숫자가 뒤에 붙는다), 범위 안의 수일 때만 반영한다. 칸을 벗어나면 범위에 맞춘다.
 */
function IntInput({ value, min, max, onChange }: { value: number; min: number; max: number; onChange: (v: number) => void }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  return (
    <input
      type="number"
      value={text}
      min={min}
      max={max}
      onChange={(e) => {
        setText(e.target.value);
        const n = Number(e.target.value);
        if (e.target.value.trim() !== "" && Number.isInteger(n) && n >= min && n <= max) onChange(n);
      }}
      onBlur={() => {
        const n = Number(text);
        const fixed = text.trim() === "" || !Number.isFinite(n) ? value : Math.min(max, Math.max(min, Math.round(n)));
        setText(String(fixed));
        if (fixed !== value) onChange(fixed);
      }}
    />
  );
}

function PtInput({ value, onChange, min, step = 0.5 }: { value: number; onChange: (v: number) => void; min?: number; step?: number }) {
  return (
    <span className="dialog__unit">
      <input type="number" value={Math.round(value * 10) / 10} step={step} min={min} onChange={(e) => onChange(Number(e.target.value))} />
      pt
    </span>
  );
}

export function CharDialog({ style, onApply, onClose }: { style: CharStyle; onApply: (patch: Partial<CharStyle>) => void; onClose: () => void }) {
  const [v, setV] = useState(style);
  const set = (patch: Partial<CharStyle>) => setV((s) => ({ ...s, ...patch }));
  const face = v.fonts[v.fonts.length - 1] ?? "";
  const apply = () => {
    const patch: Partial<CharStyle> = {};
    for (const k of Object.keys(v) as (keyof CharStyle)[]) {
      if (JSON.stringify(v[k]) !== JSON.stringify(style[k])) (patch as Record<string, unknown>)[k] = v[k];
    }
    onApply(patch);
  };
  return (
    <Modal title="글자 모양" onClose={onClose} onApply={apply}>
      <div className="dialog__grid">
        <Field label="글꼴">
          <select value={FONTS.includes(face) ? face : ""} onChange={(e) => set({ fonts: [e.target.value], serif: looksSerif(e.target.value) })}>
            {!FONTS.includes(face) && <option value="">{face || "(문서 글꼴)"}</option>}
            {FONTS.map((f) => (
              <option key={f} value={f}>
                {f}
              </option>
            ))}
          </select>
        </Field>
        <Field label="크기">
          <PtInput value={v.size} min={1} onChange={(size) => set({ size: Math.max(1, size) })} />
        </Field>
        <Field label="자간">
          <span className="dialog__unit">
            <IntInput value={v.letterSpacing} min={-50} max={50} onChange={(letterSpacing) => set({ letterSpacing })} />%
          </span>
        </Field>
        <Field label="장평">
          <span className="dialog__unit">
            <IntInput value={v.ratio ?? 100} min={50} max={200} onChange={(ratio) => set({ ratio })} />%
          </span>
        </Field>
        <Field label="글자 색">
          <input type="color" value={v.color} onChange={(e) => set({ color: e.target.value.toUpperCase() })} />
        </Field>
        <Field label="음영 색">
          <span className="dialog__inline">
            <input type="checkbox" checked={!!v.shade} onChange={(e) => set({ shade: e.target.checked ? "#FFFF00" : null })} />
            {v.shade && <input type="color" value={v.shade} onChange={(e) => set({ shade: e.target.value.toUpperCase() })} />}
          </span>
        </Field>
      </div>
      <div className="dialog__checks">
        {(
          [
            ["bold", "진하게"],
            ["italic", "기울임"],
            ["underline", "밑줄"],
            ["strike", "취소선"],
            ["superscript", "위 첨자"],
            ["subscript", "아래 첨자"],
          ] as [keyof CharStyle, string][]
        ).map(([k, label]) => (
          <label key={k}>
            <input
              type="checkbox"
              checked={!!v[k]}
              onChange={(e) =>
                set({
                  [k]: e.target.checked,
                  // 위 · 아래 첨자는 하나만
                  ...(k === "superscript" && e.target.checked ? { subscript: false } : {}),
                  ...(k === "subscript" && e.target.checked ? { superscript: false } : {}),
                })
              }
            />
            {label}
          </label>
        ))}
      </div>
      <div className="dialog__preview" style={{ fontFamily: face, fontSize: `${Math.min(v.size, 28)}pt`, color: v.color, fontWeight: v.bold ? 700 : 400, fontStyle: v.italic ? "italic" : "normal", textDecoration: [v.underline && "underline", v.strike && "line-through"].filter(Boolean).join(" ") || "none", background: v.shade ?? undefined }}>
        한글 Abc 123
      </div>
    </Modal>
  );
}

const SPACING_KINDS: { kind: ParaStyle["lineSpacing"]["kind"]; label: string }[] = [
  { kind: "percent", label: "글자에 따라 (%)" },
  { kind: "fixed", label: "고정 값 (pt)" },
  { kind: "betweenLines", label: "여백만 지정 (pt)" },
  { kind: "atLeast", label: "최소 (pt)" },
  { kind: "multiple", label: "배수 (줄, Word)" },
];

export function ParaDialog({ style, onApply, onClose }: { style: ParaStyle; onApply: (patch: Partial<ParaStyle>) => void; onClose: () => void }) {
  const [v, setV] = useState(style);
  const set = (patch: Partial<ParaStyle>) => setV((s) => ({ ...s, ...patch }));
  const pt = (hwp: number) => hwp / 100;
  const hwp = (p: number) => Math.round(p * 100);
  const first = v.indent >= 0 ? "indent" : "outdent";
  const apply = () => {
    const patch: Partial<ParaStyle> = {};
    for (const k of Object.keys(v) as (keyof ParaStyle)[]) {
      if (JSON.stringify(v[k]) !== JSON.stringify(style[k])) (patch as Record<string, unknown>)[k] = v[k];
    }
    onApply(patch);
  };
  const ls = v.lineSpacing;
  return (
    <Modal title="문단 모양" onClose={onClose} onApply={apply}>
      <div className="dialog__grid">
        <Field label="정렬">
          <select value={v.align} onChange={(e) => set({ align: e.target.value as ParaStyle["align"] })}>
            <option value="justify">양쪽</option>
            <option value="left">왼쪽</option>
            <option value="center">가운데</option>
            <option value="right">오른쪽</option>
            <option value="distribute">배분</option>
          </select>
        </Field>
        <Field label="왼쪽 여백">
          <PtInput value={pt(v.left)} onChange={(x) => set({ left: hwp(x) })} />
        </Field>
        <Field label="오른쪽 여백">
          <PtInput value={pt(v.right)} onChange={(x) => set({ right: hwp(x) })} />
        </Field>
        <Field label="첫 줄">
          <span className="dialog__inline">
            <select value={first} onChange={(e) => set({ indent: (e.target.value === "indent" ? 1 : -1) * Math.abs(v.indent) })}>
              <option value="indent">들여쓰기</option>
              <option value="outdent">내어쓰기</option>
            </select>
            <PtInput value={pt(Math.abs(v.indent))} min={0} onChange={(x) => set({ indent: (first === "indent" ? 1 : -1) * hwp(Math.abs(x)) })} />
          </span>
        </Field>
        <Field label="문단 위">
          <PtInput value={pt(v.before)} min={0} onChange={(x) => set({ before: hwp(x) })} />
        </Field>
        <Field label="문단 아래">
          <PtInput value={pt(v.after)} min={0} onChange={(x) => set({ after: hwp(x) })} />
        </Field>
        <Field label="줄 간격">
          <span className="dialog__inline">
            <select
              value={ls.kind}
              onChange={(e) => {
                const kind = e.target.value as ParaStyle["lineSpacing"]["kind"];
                set({ lineSpacing: { kind, value: kind === "percent" ? 160 : kind === "multiple" ? 100 : 1600 } as ParaStyle["lineSpacing"] });
              }}
            >
              {SPACING_KINDS.map((k) => (
                <option key={k.kind} value={k.kind}>
                  {k.label}
                </option>
              ))}
            </select>
            {ls.kind === "multiple" ? (
              <span className="dialog__unit">
                <input
                  type="number"
                  value={ls.value / 100}
                  min={0.5}
                  max={5}
                  step={0.05}
                  onChange={(e) => set({ lineSpacing: { kind: "multiple", value: Math.round(Number(e.target.value) * 100) } })}
                />
                줄
              </span>
            ) : ls.kind === "percent" ? (
              <span className="dialog__unit">
                <input type="number" value={ls.value} min={50} max={500} step={10} onChange={(e) => set({ lineSpacing: { kind: "percent", value: Number(e.target.value) } })} />%
              </span>
            ) : (
              <PtInput value={pt(ls.value)} min={0} onChange={(x) => set({ lineSpacing: { kind: ls.kind, value: hwp(x) } as ParaStyle["lineSpacing"] })} />
            )}
          </span>
        </Field>
      </div>
      <div className="dialog__checks">
        <label>
          <input type="checkbox" checked={v.pageBreakBefore} onChange={(e) => set({ pageBreakBefore: e.target.checked })} />
          문단 앞에서 항상 쪽 나눔
        </label>
      </div>
    </Modal>
  );
}

// ───────── 편집 용지 (F7) ─────────

/** 1mm = 7200 / 25.4 HWPUNIT */
const MM = 7200 / 25.4;

const PAPERS: { name: string; w: number; h: number }[] = [
  { name: "A4", w: 210, h: 297 },
  { name: "A3", w: 297, h: 420 },
  { name: "A5", w: 148, h: 210 },
  { name: "B4", w: 257, h: 364 },
  { name: "B5", w: 182, h: 257 },
  { name: "Letter", w: 215.9, h: 279.4 },
  { name: "Legal", w: 215.9, h: 355.6 },
];

/** 하이퍼링크 (Ctrl+K): 주소를 넣거나 고치고, 링크 지우기 */
export function LinkDialog({ url, onApply, onClose }: { url: string | undefined; onApply: (url: string | null) => void; onClose: () => void }) {
  const [value, setValue] = useState(url ?? "https://");
  const apply = () => {
    const v = value.trim();
    if (!v || v === "https://") return onApply(null);
    // 주소 꼴이 아니면 웹 주소로 본다 (메일 주소는 mailto:)
    const normalized = /^(https?:|mailto:)/i.test(v) ? v : v.includes("@") && !v.includes("/") ? `mailto:${v}` : `https://${v}`;
    onApply(normalized);
  };
  return (
    <Modal title="하이퍼링크" onClose={onClose} onApply={apply}>
      <Field label="주소">
        <input className="dialog__input" style={{ width: 280 }} value={value} onChange={(e) => setValue(e.target.value)} placeholder="https://" />
      </Field>
      {url && (
        <div className="dialog__checks">
          <button className="dialog__btn" onClick={() => onApply(null)}>
            링크 지우기
          </button>
        </div>
      )}
    </Modal>
  );
}

export function PageDialog({ page, onApply, onClose }: { page: Page; onApply: (page: Page) => void; onClose: () => void }) {
  const mm = (hwp: number) => Math.round((hwp / MM) * 10) / 10;
  const hwp = (v: number) => Math.round(v * MM);
  const landscapeNow = page.width > page.height;
  const [short, long] = [Math.min(page.width, page.height), Math.max(page.width, page.height)];
  const [paper, setPaper] = useState(() => {
    const hit = PAPERS.find((p) => Math.abs(hwp(p.w) - short) < 30 && Math.abs(hwp(p.h) - long) < 30);
    return hit?.name ?? "custom";
  });
  const [size, setSize] = useState({ w: mm(short), h: mm(long) });
  const [landscape, setLandscape] = useState(landscapeNow);
  const [margin, setMargin] = useState(() => Object.fromEntries(Object.entries(page.margin).map(([k, v]) => [k, mm(v)])) as Record<keyof Page["margin"], number>);
  const apply = () => {
    const [w, h] = [hwp(size.w), hwp(size.h)];
    onApply({
      width: landscape ? Math.max(w, h) : Math.min(w, h),
      height: landscape ? Math.min(w, h) : Math.max(w, h),
      margin: Object.fromEntries(Object.entries(margin).map(([k, v]) => [k, hwp(v)])) as Page["margin"],
    });
  };
  const mmInput = (value: number, onChange: (v: number) => void) => (
    <span className="dialog__unit">
      <input type="number" value={value} step={0.5} min={0} onChange={(e) => onChange(Number(e.target.value))} />
      mm
    </span>
  );
  const labels: [keyof Page["margin"], string][] = [
    ["top", "위쪽"],
    ["bottom", "아래쪽"],
    ["left", "왼쪽"],
    ["right", "오른쪽"],
    ["header", "머리말"],
    ["footer", "꼬리말"],
  ];
  return (
    <Modal title="편집 용지" onClose={onClose} onApply={apply}>
      <div className="dialog__grid">
        <Field label="용지 종류">
          <select
            value={paper}
            onChange={(e) => {
              setPaper(e.target.value);
              const hit = PAPERS.find((p) => p.name === e.target.value);
              if (hit) setSize({ w: hit.w, h: hit.h });
            }}
          >
            {PAPERS.map((p) => (
              <option key={p.name} value={p.name}>
                {p.name} ({p.w} × {p.h} mm)
              </option>
            ))}
            <option value="custom">사용자 정의</option>
          </select>
        </Field>
        <Field label="폭 × 길이">
          <span className="dialog__inline">
            {mmInput(size.w, (w) => {
              setPaper("custom");
              setSize((s) => ({ ...s, w }));
            })}
            ×
            {mmInput(size.h, (h) => {
              setPaper("custom");
              setSize((s) => ({ ...s, h }));
            })}
          </span>
        </Field>
        <Field label="용지 방향">
          <select value={landscape ? "landscape" : "portrait"} onChange={(e) => setLandscape(e.target.value === "landscape")}>
            <option value="portrait">세로</option>
            <option value="landscape">가로</option>
          </select>
        </Field>
        {labels.map(([k, label]) => (
          <Field key={k} label={`${label} 여백`}>
            {mmInput(margin[k], (v) => setMargin((m) => ({ ...m, [k]: v })))}
          </Field>
        ))}
      </div>
    </Modal>
  );
}
