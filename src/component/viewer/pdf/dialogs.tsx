/** PDF 대화 상자: 문서 속성 · 보안 · 워터마크 · 머리글/바닥글 · 배경 · 쪽 번호 · 쪽 넣기 · 나누기 · 내보내기 · 링크 · 양식 필드 · 서명 · 도장 */
import { useEffect, useRef, useState } from "react";
import { Dialog } from "../sheet/DataDialogs";
import { ContentItem, DocInfo, NewField, PageLabel, PdfMeta, Rect, Rgb, Security, ViewPrefs } from "../../../types/pdf";
import { fromHex, imageFromDataUrl, toHex } from "./model";
import { cssFont, DEFAULT_FONT, measure } from "./fonts";

// ───── 공통 ─────

/** "1-3, 5, 8-" → 쪽 차례 (0부터) */
export function parseRange(s: string, total: number): number[] {
  const out: number[] = [];
  for (const part of s.split(/[,\s]+/).filter(Boolean)) {
    const m = /^(\d*)\s*-\s*(\d*)$/.exec(part);
    if (m) {
      const a = m[1] ? Number(m[1]) : 1;
      const b = m[2] ? Number(m[2]) : total;
      for (let i = Math.max(1, a); i <= Math.min(total, b); i++) out.push(i - 1);
    } else if (/^\d+$/.test(part)) {
      const n = Number(part);
      if (n >= 1 && n <= total) out.push(n - 1);
    }
  }
  return [...new Set(out)];
}

type PageChoice = { mode: "all" | "current" | "range" | "odd" | "even"; range: string };

function PagePicker({ v, onChange, total, current }: { v: PageChoice; onChange: (v: PageChoice) => void; total: number; current: number }) {
  return (
    <div className="sheet-form" style={{ minHeight: 0 }}>
      <span className="sheet-dialog__hint">쪽 (전체 {total}쪽)</span>
      <label className="sheet-check">
        <input type="radio" checked={v.mode === "all"} onChange={() => onChange({ ...v, mode: "all" })} />
        모든 쪽
      </label>
      <label className="sheet-check">
        <input type="radio" checked={v.mode === "current"} onChange={() => onChange({ ...v, mode: "current" })} />
        지금 쪽 ({current + 1})
      </label>
      <label className="sheet-check">
        <input type="radio" checked={v.mode === "odd"} onChange={() => onChange({ ...v, mode: "odd" })} />
        홀수 쪽
      </label>
      <label className="sheet-check">
        <input type="radio" checked={v.mode === "even"} onChange={() => onChange({ ...v, mode: "even" })} />
        짝수 쪽
      </label>
      <label className="sheet-check">
        <input type="radio" checked={v.mode === "range"} onChange={() => onChange({ ...v, mode: "range" })} />
        쪽 범위:
        <input style={{ width: 140 }} placeholder="예: 1-3, 5, 8-" value={v.range} onFocus={() => onChange({ ...v, mode: "range" })} onChange={(e) => onChange({ mode: "range", range: e.target.value })} />
      </label>
    </div>
  );
}

export function pickedPages(v: PageChoice, total: number, current: number): number[] {
  const all = Array.from({ length: total }, (_, i) => i);
  switch (v.mode) {
    case "current":
      return [current];
    case "odd":
      return all.filter((i) => i % 2 === 0);
    case "even":
      return all.filter((i) => i % 2 === 1);
    case "range":
      return parseRange(v.range, total);
    default:
      return all;
  }
}

function FontSelect({ value, fonts, onChange }: { value: string; fonts: string[]; onChange: (f: string) => void }) {
  const list = fonts.length ? fonts : [DEFAULT_FONT];
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} style={{ fontFamily: cssFont(value) }}>
      {list.map((f) => (
        <option key={f} value={f} style={{ fontFamily: cssFont(f) }}>
          {f}
        </option>
      ))}
    </select>
  );
}

function Color({ value, onChange, label }: { value: Rgb; onChange: (c: Rgb) => void; label?: string }) {
  return (
    <label>
      {label}
      <input type="color" value={toHex(value)} onChange={(e) => onChange(fromHex(e.target.value))} />
    </label>
  );
}

// ───── 문서 속성 ─────

const PERMS: [number, string][] = [
  [4, "인쇄"],
  [8, "내용 고치기"],
  [16, "내용 복사"],
  [32, "주석 달기"],
  [256, "양식 채우기"],
  [512, "접근성용 내용 추출"],
  [1024, "쪽 조합 (넣기 · 빼기 · 회전)"],
  [2048, "고품질 인쇄"],
];

export function PropertiesDialog({
  info,
  meta,
  stats,
  view,
  onApply,
  onClose,
}: {
  info: DocInfo & { producer: string; created: string; modified: string };
  meta: PdfMeta | null;
  stats: { path: string; size: number; pages: number; pageSize: string };
  view: ViewPrefs;
  onApply: (info: DocInfo, view: ViewPrefs) => void;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<"desc" | "security" | "fonts" | "view">("desc");
  const [v, setV] = useState<DocInfo>({ title: info.title, author: info.author, subject: info.subject, keywords: info.keywords, creator: info.creator });
  const [vp, setVp] = useState<ViewPrefs>(view);
  const field = (k: keyof DocInfo, label: string) => (
    <label key={k}>
      {label}
      <input value={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.value })} />
    </label>
  );
  return (
    <Dialog title="문서 속성" className="pdf-dialog pdf-dialog--wide" onClose={onClose} onOk={() => onApply(v, vp)}>
      <div className="pdf-tabs">
        {(
          [
            ["desc", "설명"],
            ["security", "보안"],
            ["fonts", "글꼴"],
            ["view", "처음 보기"],
          ] as const
        ).map(([k, l]) => (
          <button key={k} className={tab === k ? "is-on" : ""} onClick={() => setTab(k)}>
            {l}
          </button>
        ))}
      </div>
      {tab === "desc" && (
        <div className="sheet-form pdf-props">
          {field("title", "제목")}
          {field("author", "작성자")}
          {field("subject", "주제")}
          {field("keywords", "키워드")}
          {field("creator", "만든 프로그램")}
          <dl className="pdf-dl">
            <dt>PDF 생성기</dt>
            <dd>{info.producer || "-"}</dd>
            <dt>만든 날짜</dt>
            <dd>{info.created || "-"}</dd>
            <dt>고친 날짜</dt>
            <dd>{info.modified || "-"}</dd>
            <dt>파일</dt>
            <dd>{stats.path || "(저장 안 됨)"}</dd>
            <dt>크기</dt>
            <dd>{stats.size ? `${(stats.size / 1024).toFixed(1)} KB` : "-"}</dd>
            <dt>쪽 수</dt>
            <dd>{stats.pages}</dd>
            <dt>쪽 크기</dt>
            <dd>{stats.pageSize}</dd>
            <dt>PDF 버전</dt>
            <dd>{meta?.version ?? "-"}</dd>
            <dt>태그 있는 PDF</dt>
            <dd>{meta?.tagged ? "예" : "아니요"}</dd>
            <dt>빠른 웹 보기</dt>
            <dd>{meta?.linearized ? "예" : "아니요"}</dd>
          </dl>
        </div>
      )}
      {tab === "security" && (
        <div className="sheet-form pdf-props">
          <dl className="pdf-dl">
            <dt>보안 방법</dt>
            <dd>{meta?.encrypted ? `암호 보안 (${meta.encryption})` : "보안 없음"}</dd>
            <dt>열었을 때</dt>
            <dd>{meta?.encrypted ? (meta.owner ? "권한 암호 (모든 권한)" : "열기 암호 (권한 제한)") : "-"}</dd>
          </dl>
          <span className="sheet-dialog__hint">문서 제한 사항</span>
          <dl className="pdf-dl">
            {PERMS.map(([bit, label]) => (
              <span key={bit} style={{ display: "contents" }}>
                <dt>{label}</dt>
                <dd>{!meta?.encrypted || meta.owner || meta.permissions & bit ? "허용" : "허용 안 함"}</dd>
              </span>
            ))}
          </dl>
          {!!meta?.signatures.length && <span className="sheet-dialog__hint">이 문서에는 전자 서명이 {meta.signatures.length}개 있습니다. 서명 패널에서 확인하세요.</span>}
        </div>
      )}
      {tab === "fonts" && (
        <div className="pdf-fonts">
          {!meta?.fonts.length && <span className="sheet-dialog__hint">쪽에서 쓰는 글꼴이 없습니다.</span>}
          {meta?.fonts.map((f, i) => (
            <div key={i} className="pdf-fonts__row">
              <b>{f.name}</b>
              <span>
                {f.kind}
                {f.encoding ? ` · ${f.encoding}` : ""} · {f.embedded ? (f.subset ? "포함된 부분 집합" : "포함됨") : "포함 안 됨"}
              </span>
            </div>
          ))}
        </div>
      )}
      {tab === "view" && (
        <div className="sheet-form pdf-props">
          <label>
            쪽 레이아웃
            <select value={vp.pageLayout} onChange={(e) => setVp({ ...vp, pageLayout: e.target.value })}>
              <option value="">기본값</option>
              <option value="SinglePage">한 쪽</option>
              <option value="OneColumn">한 쪽 연속</option>
              <option value="TwoPageLeft">두 쪽 (홀수 왼쪽)</option>
              <option value="TwoColumnLeft">두 쪽 연속 (홀수 왼쪽)</option>
              <option value="TwoPageRight">두 쪽 (표지)</option>
              <option value="TwoColumnRight">두 쪽 연속 (표지)</option>
            </select>
          </label>
          <label>
            탐색 창
            <select value={vp.pageMode} onChange={(e) => setVp({ ...vp, pageMode: e.target.value })}>
              <option value="">쪽만</option>
              <option value="UseOutlines">책갈피 창과 쪽</option>
              <option value="UseThumbs">쪽 창과 쪽</option>
              <option value="UseAttachments">첨부 파일 창과 쪽</option>
              <option value="FullScreen">전체 화면</option>
            </select>
          </label>
          <label>
            처음 열 쪽
            <input type="number" min={1} max={stats.pages} value={(vp.openPage ?? 0) + 1} onChange={(e) => setVp({ ...vp, openPage: Math.max(0, Number(e.target.value) - 1) })} />
          </label>
          <label>
            배율
            <select value={vp.openZoom} onChange={(e) => setVp({ ...vp, openZoom: e.target.value })}>
              <option value="">기본값</option>
              <option value="Fit">쪽 맞춤</option>
              <option value="FitH">너비 맞춤</option>
              <option value="FitW">높이 맞춤</option>
              {[50, 75, 100, 125, 150, 200].map((z) => (
                <option key={z} value={String(z)}>
                  {z}%
                </option>
              ))}
            </select>
          </label>
          {(
            [
              ["fitWindow", "창 크기를 첫 쪽에 맞추기"],
              ["centerWindow", "창을 화면 가운데에"],
              ["displayDocTitle", "창 제목에 문서 제목 표시"],
              ["hideToolbar", "도구 모음 숨기기"],
              ["hideMenubar", "메뉴 막대 숨기기"],
            ] as const
          ).map(([k, l]) => (
            <label key={k} className="sheet-check">
              <input type="checkbox" checked={vp[k]} onChange={(e) => setVp({ ...vp, [k]: e.target.checked })} />
              {l}
            </label>
          ))}
        </div>
      )}
    </Dialog>
  );
}

// ───── 보안 ─────

export function SecurityDialog({ meta, onApply, onClose }: { meta: PdfMeta | null; onApply: (s: Security) => void; onClose: () => void }) {
  const [user, setUser] = useState("");
  const [user2, setUser2] = useState("");
  const [owner, setOwner] = useState("");
  const [p, setP] = useState({ print: true, modify: false, copy: true, annotate: true, fill: true, assemble: false });
  const [aes128, setAes128] = useState(false);
  const mismatch = user !== user2;
  const ok = !mismatch && (user.length > 0 || owner.length > 0);
  return (
    <Dialog title="암호 보안" className="pdf-dialog" onClose={onClose} onOk={() => ok && onApply({ user, owner, aes128, ...p })} okDisabled={!ok}
      extra={meta?.encrypted ? <button onClick={() => (meta.owner ? onApply({ remove: true }) : window.alert("보안을 풀려면 권한 암호로 문서를 다시 열어야 합니다."))}>보안 해제</button> : undefined}>
      <div className="sheet-form pdf-props">
        <label>
          암호 방식
          <select value={aes128 ? "128" : "256"} onChange={(e) => setAes128(e.target.value === "128")}>
            <option value="256">AES-256 (Acrobat X 이상 · 권장)</option>
            <option value="128">AES-128 (Acrobat 7 이상 · Windows 기본 보기와 호환)</option>
          </select>
        </label>
        {meta?.encrypted && <span className="sheet-dialog__hint">지금: {meta.encryption}</span>}
        <label>
          문서 열기 암호
          <input type="password" value={user} onChange={(e) => setUser(e.target.value)} />
        </label>
        <label>
          한 번 더
          <input type="password" value={user2} onChange={(e) => setUser2(e.target.value)} />
        </label>
        {mismatch && <span className="sheet-dialog__hint" style={{ color: "#c00" }}>두 암호가 다릅니다.</span>}
        <label>
          권한 암호 (제한을 풀 때)
          <input type="password" value={owner} onChange={(e) => setOwner(e.target.value)} />
        </label>
        <span className="sheet-dialog__hint">허용할 일</span>
        {(
          [
            ["print", "인쇄"],
            ["modify", "내용 고치기"],
            ["copy", "글자 · 그림 복사"],
            ["annotate", "주석 달기"],
            ["fill", "양식 채우기 · 서명"],
            ["assemble", "쪽 넣기 · 빼기 · 회전"],
          ] as const
        ).map(([k, l]) => (
          <label key={k} className="sheet-check">
            <input type="checkbox" checked={p[k]} onChange={(e) => setP({ ...p, [k]: e.target.checked })} />
            {l}
          </label>
        ))}
      </div>
    </Dialog>
  );
}

// ───── 워터마크 · 머리글/바닥글 · 배경 · 쪽 번호 ─────

export interface PageGeom {
  /** 보이는 상자 (회전 전 pt) */
  box: Rect;
  /** 쪽 회전 (도) */
  rotation: number;
}

/** 쪽을 화면에서 본 대로의 위치 → PDF 좌표 (회전한 쪽도 바로 보이게) */
function placeOnPage(g: PageGeom, fx: number, fy: number): { x: number; y: number; rotate: number } {
  const [x0, y0, x1, y1] = g.box;
  const w = x1 - x0;
  const h = y1 - y0;
  switch (((g.rotation % 360) + 360) % 360) {
    case 90:
      return { x: x0 + fy * w, y: y0 + (1 - fx) * h, rotate: 90 };
    case 180:
      return { x: x1 - fx * w, y: y1 - fy * h, rotate: 180 };
    case 270:
      return { x: x1 - fy * w, y: y0 + fx * h, rotate: 270 };
    default:
      return { x: x0 + fx * w, y: y0 + fy * h, rotate: 0 };
  }
}

/** 보이는 쪽 크기 (pt) */
const visibleSize = (g: PageGeom) => {
  const w = g.box[2] - g.box[0];
  const h = g.box[3] - g.box[1];
  return g.rotation % 180 === 0 ? [w, h] : [h, w];
};

export function WatermarkDialog({ fonts, total, current, geoms, onApply, onRemove, onClose }: { fonts: string[]; total: number; current: number; geoms: PageGeom[]; onApply: (items: (Omit<ContentItem, "page"> & { page: number })[]) => void; onRemove: () => void; onClose: () => void }) {
  const [kind, setKind] = useState<"text" | "image">("text");
  const [text, setText] = useState("대외비");
  const [font, setFont] = useState(DEFAULT_FONT);
  const [size, setSize] = useState(72);
  const [color, setColor] = useState<Rgb>([0.8, 0.1, 0.1]);
  const [opacity, setOpacity] = useState(30);
  const [rotate, setRotate] = useState(45);
  const [scale, setScale] = useState(50);
  const [behind, setBehind] = useState(false);
  const [pos, setPos] = useState<"center" | "top" | "bottom">("center");
  const [img, setImg] = useState<{ data: NonNullable<ContentItem["image"]>; w: number; h: number } | null>(null);
  const [pages, setPages] = useState<PageChoice>({ mode: "all", range: "" });
  const pickImg = async () => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "image/*";
    input.onchange = async () => {
      const f = input.files?.[0];
      if (!f) return;
      const url = await new Promise<string>((res) => {
        const r = new FileReader();
        r.onload = () => res(String(r.result));
        r.readAsDataURL(f);
      });
      const im = await imageFromDataUrl(url);
      setImg({ data: im.data, w: im.width, h: im.height });
    };
    input.click();
  };
  const apply = () => {
    const out: (Omit<ContentItem, "page"> & { page: number })[] = [];
    for (const p of pickedPages(pages, total, current)) {
      const g = geoms[p];
      if (!g) continue;
      const fy = pos === "top" ? 0.85 : pos === "bottom" ? 0.12 : 0.5;
      const at = placeOnPage(g, 0.5, fy);
      if (kind === "text") {
        const lines = text.split("\n");
        const w = Math.max(...lines.map((l) => measure(l, size, font, true)));
        const total_h = lines.length * size * 1.2;
        // 가운데 정렬 · 여러 줄의 가운데가 그 점에 오게
        const rad = ((rotate + at.rotate) * Math.PI) / 180;
        const dy = total_h / 2 - size * 0.8;
        out.push({ page: p, kind: "text", x: at.x - Math.sin(rad) * dy, y: at.y + Math.cos(rad) * dy, lines, font, size, bold: true, color, opacity: opacity / 100, rotate: rotate + at.rotate, align: 1, behind, artifact: "Watermark", lineHeight: size * 1.2 });
        void w;
      } else if (img) {
        const [vw] = visibleSize(g);
        const iw = (vw * scale) / 100;
        const ih = (iw * img.h) / img.w;
        const r: Rect = at.rotate % 180 === 0 ? [at.x - iw / 2, at.y - ih / 2, at.x + iw / 2, at.y + ih / 2] : [at.x - ih / 2, at.y - iw / 2, at.x + ih / 2, at.y + iw / 2];
        out.push({ page: p, kind: "image", rect: r, image: img.data, opacity: opacity / 100, rotate: at.rotate, behind, artifact: "Watermark" });
      }
    }
    onApply(out);
  };
  return (
    <Dialog title="워터마크" className="pdf-dialog pdf-dialog--wide" onClose={onClose} onOk={apply} okDisabled={kind === "image" && !img} extra={<button onClick={onRemove}>워터마크 지우기</button>}>
      <div className="pdf-cols">
        <div className="sheet-form pdf-props">
          <label className="sheet-check">
            <input type="radio" checked={kind === "text"} onChange={() => setKind("text")} />
            글자
          </label>
          <textarea rows={2} value={text} onChange={(e) => setText(e.target.value)} disabled={kind !== "text"} />
          <label>
            글꼴 <FontSelect value={font} fonts={fonts} onChange={setFont} />
          </label>
          <label>
            크기 <input type="number" min={6} max={400} value={size} onChange={(e) => setSize(Number(e.target.value) || 12)} />
          </label>
          <Color label="색" value={color} onChange={setColor} />
          <label className="sheet-check">
            <input type="radio" checked={kind === "image"} onChange={() => setKind("image")} />
            그림
          </label>
          <button onClick={pickImg}>그림 고르기…</button>
          {img && <span className="sheet-dialog__hint">{img.w} × {img.h}</span>}
          <label>
            그림 크기 (쪽 너비 %) <input type="number" min={5} max={100} value={scale} onChange={(e) => setScale(Number(e.target.value) || 50)} />
          </label>
        </div>
        <div className="sheet-form pdf-props">
          <label>
            회전 (도) <input type="number" min={-180} max={180} value={rotate} onChange={(e) => setRotate(Number(e.target.value) || 0)} />
          </label>
          <label>
            불투명도 (%) <input type="number" min={5} max={100} value={opacity} onChange={(e) => setOpacity(Number(e.target.value) || 30)} />
          </label>
          <label>
            위치
            <select value={pos} onChange={(e) => setPos(e.target.value as "center")}>
              <option value="center">가운데</option>
              <option value="top">위</option>
              <option value="bottom">아래</option>
            </select>
          </label>
          <label className="sheet-check">
            <input type="checkbox" checked={behind} onChange={(e) => setBehind(e.target.checked)} />
            쪽 내용 뒤에 두기
          </label>
          <PagePicker v={pages} onChange={setPages} total={total} current={current} />
        </div>
      </div>
    </Dialog>
  );
}

const fmtDate = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/** <<쪽>> <<전체>> <<날짜>> <<베이츠>> 바꾸기 */
function fill(t: string, page: number, total: number, start: number, bates: { prefix: string; digits: number; start: number; suffix: string }) {
  return t
    .replace(/<<쪽>>/g, String(page + start))
    .replace(/<<전체>>/g, String(total + start - 1))
    .replace(/<<날짜>>/g, fmtDate())
    .replace(/<<베이츠>>/g, `${bates.prefix}${String(bates.start + page).padStart(bates.digits, "0")}${bates.suffix}`);
}

export function HeaderFooterDialog({ fonts, total, current, geoms, mode, onApply, onRemove, onClose }: { fonts: string[]; total: number; current: number; geoms: PageGeom[]; mode: "header" | "pagenum" | "bates"; onApply: (items: (Omit<ContentItem, "page"> & { page: number })[]) => void; onRemove: () => void; onClose: () => void }) {
  const [texts, setTexts] = useState<string[]>(() => (mode === "pagenum" ? ["", "", "", "", "<<쪽>> / <<전체>>", ""] : mode === "bates" ? ["", "", "", "", "", "<<베이츠>>"] : ["", "", "", "", "", ""]));
  const [font, setFont] = useState(DEFAULT_FONT);
  const [size, setSize] = useState(10);
  const [color, setColor] = useState<Rgb>([0, 0, 0]);
  const [margin, setMargin] = useState(36);
  const [start, setStart] = useState(1);
  const [bates, setBates] = useState({ prefix: "ABC", digits: 6, start: 1, suffix: "" });
  const [pages, setPages] = useState<PageChoice>({ mode: "all", range: "" });
  const slots = ["머리글 왼쪽", "머리글 가운데", "머리글 오른쪽", "바닥글 왼쪽", "바닥글 가운데", "바닥글 오른쪽"];
  const apply = () => {
    const out: (Omit<ContentItem, "page"> & { page: number })[] = [];
    const picked = pickedPages(pages, total, current);
    picked.forEach((p) => {
      const g = geoms[p];
      if (!g) return;
      const [vw, vh] = visibleSize(g);
      texts.forEach((t, i) => {
        if (!t.trim()) return;
        const top = i < 3;
        const col = i % 3;
        const fx = col === 0 ? margin / vw : col === 1 ? 0.5 : 1 - margin / vw;
        const fy = top ? 1 - (margin + size * 0.8) / vh : margin / vh;
        const at = placeOnPage(g, fx, fy);
        out.push({ page: p, kind: "text", x: at.x, y: at.y, lines: [fill(t, p, total, start, bates)], font, size, color, align: col, rotate: at.rotate, artifact: top ? "Header" : "Footer" });
      });
    });
    onApply(out);
  };
  const title = mode === "pagenum" ? "쪽 번호 넣기" : mode === "bates" ? "베이츠 번호" : "머리글 및 바닥글";
  return (
    <Dialog title={title} className="pdf-dialog pdf-dialog--wide" onClose={onClose} onOk={apply} extra={<button onClick={onRemove}>머리글 · 바닥글 지우기</button>}>
      <div className="pdf-cols">
        <div className="sheet-form pdf-props">
          {slots.map((s, i) => (
            <label key={s}>
              {s}
              <input value={texts[i]} onChange={(e) => setTexts(texts.map((x, j) => (j === i ? e.target.value : x)))} />
            </label>
          ))}
          <span className="sheet-dialog__hint">{"<<쪽>> <<전체>> <<날짜>> <<베이츠>> 를 쓸 수 있습니다."}</span>
          <div className="pdf-inline">
            {["<<쪽>>", "<<전체>>", "<<날짜>>", "<<베이츠>>"].map((tk) => (
              <button key={tk} onClick={() => setTexts(texts.map((x, j) => (j === (mode === "bates" ? 5 : 4) ? x + tk : x)))}>
                {tk}
              </button>
            ))}
          </div>
        </div>
        <div className="sheet-form pdf-props">
          <label>
            글꼴 <FontSelect value={font} fonts={fonts} onChange={setFont} />
          </label>
          <label>
            크기 <input type="number" min={4} max={72} value={size} onChange={(e) => setSize(Number(e.target.value) || 10)} />
          </label>
          <Color label="색" value={color} onChange={setColor} />
          <label>
            여백 (pt) <input type="number" min={0} max={200} value={margin} onChange={(e) => setMargin(Number(e.target.value) || 0)} />
          </label>
          <label>
            시작 번호 <input type="number" min={0} value={start} onChange={(e) => setStart(Number(e.target.value) || 1)} />
          </label>
          {mode === "bates" && (
            <>
              <label>
                앞 글자 <input value={bates.prefix} onChange={(e) => setBates({ ...bates, prefix: e.target.value })} />
              </label>
              <label>
                자릿수 <input type="number" min={1} max={15} value={bates.digits} onChange={(e) => setBates({ ...bates, digits: Number(e.target.value) || 6 })} />
              </label>
              <label>
                시작 <input type="number" min={0} value={bates.start} onChange={(e) => setBates({ ...bates, start: Number(e.target.value) || 1 })} />
              </label>
              <label>
                뒤 글자 <input value={bates.suffix} onChange={(e) => setBates({ ...bates, suffix: e.target.value })} />
              </label>
            </>
          )}
          <PagePicker v={pages} onChange={setPages} total={total} current={current} />
        </div>
      </div>
    </Dialog>
  );
}

export function BackgroundDialog({ total, current, geoms, onApply, onRemove, onClose }: { total: number; current: number; geoms: PageGeom[]; onApply: (items: (Omit<ContentItem, "page"> & { page: number })[]) => void; onRemove: () => void; onClose: () => void }) {
  const [color, setColor] = useState<Rgb>([1, 0.98, 0.9]);
  const [opacity, setOpacity] = useState(100);
  const [pages, setPages] = useState<PageChoice>({ mode: "all", range: "" });
  const apply = () => onApply(pickedPages(pages, total, current).filter((p) => geoms[p]).map((p) => ({ page: p, kind: "whiteout" as const, rect: geoms[p].box, fill: color, opacity: opacity / 100, behind: true, artifact: "Background" })));
  return (
    <Dialog title="배경" className="pdf-dialog" onClose={onClose} onOk={apply} extra={<button onClick={onRemove}>배경 지우기</button>}>
      <div className="sheet-form pdf-props">
        <Color label="배경색" value={color} onChange={setColor} />
        <label>
          불투명도 (%) <input type="number" min={5} max={100} value={opacity} onChange={(e) => setOpacity(Number(e.target.value) || 100)} />
        </label>
        <PagePicker v={pages} onChange={setPages} total={total} current={current} />
      </div>
    </Dialog>
  );
}

// ───── 쪽 번호 매기기 (라벨) ─────

export function PageLabelsDialog({ labels, total, onApply, onClose }: { labels: PageLabel[]; total: number; onApply: (l: PageLabel[]) => void; onClose: () => void }) {
  const [rows, setRows] = useState<PageLabel[]>(labels.length ? labels : [{ start: 0, style: "D", prefix: "", first: 1 }]);
  const set = (i: number, p: Partial<PageLabel>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...p } : r)));
  return (
    <Dialog title="쪽 번호 매기기" className="pdf-dialog pdf-dialog--wide" onClose={onClose} onOk={() => onApply([...rows].sort((a, b) => a.start - b.start))}>
      <div className="sheet-form pdf-props">
        <span className="sheet-dialog__hint">구간마다 번호 모양을 정합니다 (앞붙이 · 로마 숫자 등). 보기 프로그램의 쪽 번호 칸에 나옵니다.</span>
        {rows.map((r, i) => (
          <div key={i} className="pdf-inline">
            <label>
              시작 쪽 <input type="number" min={1} max={total} value={r.start + 1} onChange={(e) => set(i, { start: Math.max(0, Number(e.target.value) - 1) })} style={{ width: 60 }} />
            </label>
            <label>
              모양
              <select value={r.style} onChange={(e) => set(i, { style: e.target.value })}>
                <option value="D">1, 2, 3</option>
                <option value="r">i, ii, iii</option>
                <option value="R">I, II, III</option>
                <option value="a">a, b, c</option>
                <option value="A">A, B, C</option>
                <option value="">번호 없음</option>
              </select>
            </label>
            <label>
              앞붙이 <input value={r.prefix} onChange={(e) => set(i, { prefix: e.target.value })} style={{ width: 70 }} />
            </label>
            <label>
              첫 번호 <input type="number" min={1} value={r.first} onChange={(e) => set(i, { first: Number(e.target.value) || 1 })} style={{ width: 60 }} />
            </label>
            <button onClick={() => setRows(rows.filter((_, j) => j !== i))} disabled={rows.length === 1}>
              빼기
            </button>
          </div>
        ))}
        <button onClick={() => setRows([...rows, { start: Math.min(total - 1, (rows[rows.length - 1]?.start ?? 0) + 1), style: "D", prefix: "", first: 1 }])}>구간 더하기</button>
      </div>
    </Dialog>
  );
}

// ───── 쪽 넣기 · 나누기 · 내보내기 ─────

export const PAPER: Record<string, [number, number]> = { A4: [595.28, 841.89], A3: [841.89, 1190.55], A5: [419.53, 595.28], B4: [728.5, 1031.81], B5: [515.91, 728.5], Letter: [612, 792], Legal: [612, 1008] };

export function BlankPagesDialog({ total, current, onApply, onClose }: { total: number; current: number; onApply: (at: number, count: number, size: [number, number]) => void; onClose: () => void }) {
  const [paper, setPaper] = useState("A4");
  const [land, setLand] = useState(false);
  const [count, setCount] = useState(1);
  const [where, setWhere] = useState<"after" | "before" | "end" | "start">("after");
  const size = PAPER[paper];
  const at = where === "after" ? current + 1 : where === "before" ? current : where === "end" ? total : 0;
  return (
    <Dialog title="빈 쪽 넣기" className="pdf-dialog" onClose={onClose} onOk={() => onApply(at, Math.max(1, count), land ? [size[1], size[0]] : size)}>
      <div className="sheet-form pdf-props">
        <label>
          용지
          <select value={paper} onChange={(e) => setPaper(e.target.value)}>
            {Object.keys(PAPER).map((p) => (
              <option key={p}>{p}</option>
            ))}
          </select>
        </label>
        <label className="sheet-check">
          <input type="checkbox" checked={land} onChange={(e) => setLand(e.target.checked)} />
          가로
        </label>
        <label>
          쪽 수 <input type="number" min={1} max={500} value={count} onChange={(e) => setCount(Number(e.target.value) || 1)} />
        </label>
        <label>
          위치
          <select value={where} onChange={(e) => setWhere(e.target.value as "after")}>
            <option value="after">지금 쪽 뒤</option>
            <option value="before">지금 쪽 앞</option>
            <option value="start">맨 앞</option>
            <option value="end">맨 뒤</option>
          </select>
        </label>
      </div>
    </Dialog>
  );
}

export function SplitDialog({ total, onApply, onClose }: { total: number; onApply: (groups: number[][]) => void; onClose: () => void }) {
  const [mode, setMode] = useState<"every" | "ranges" | "count">("every");
  const [every, setEvery] = useState(1);
  const [count, setCount] = useState(2);
  const [ranges, setRanges] = useState("1-2; 3-");
  const groups = (): number[][] => {
    if (mode === "every") {
      const out: number[][] = [];
      for (let i = 0; i < total; i += Math.max(1, every)) out.push(Array.from({ length: Math.min(every, total - i) }, (_, k) => i + k));
      return out;
    }
    if (mode === "count") {
      const n = Math.max(1, Math.min(total, count));
      const per = Math.ceil(total / n);
      const out: number[][] = [];
      for (let i = 0; i < total; i += per) out.push(Array.from({ length: Math.min(per, total - i) }, (_, k) => i + k));
      return out;
    }
    return ranges
      .split(";")
      .map((r) => parseRange(r, total))
      .filter((g) => g.length);
  };
  const g = groups();
  return (
    <Dialog title="문서 나누기" className="pdf-dialog" onClose={onClose} onOk={() => g.length && onApply(g)} okDisabled={!g.length} okLabel="폴더 고르기…">
      <div className="sheet-form pdf-props">
        <label className="sheet-check">
          <input type="radio" checked={mode === "every"} onChange={() => setMode("every")} />
          쪽 수마다: <input type="number" min={1} value={every} onChange={(e) => setEvery(Number(e.target.value) || 1)} style={{ width: 60 }} />쪽
        </label>
        <label className="sheet-check">
          <input type="radio" checked={mode === "count"} onChange={() => setMode("count")} />
          파일 수: <input type="number" min={1} value={count} onChange={(e) => setCount(Number(e.target.value) || 2)} style={{ width: 60 }} />개
        </label>
        <label className="sheet-check">
          <input type="radio" checked={mode === "ranges"} onChange={() => setMode("ranges")} />
          범위 (; 로 나눔): <input value={ranges} onChange={(e) => setRanges(e.target.value)} style={{ width: 140 }} />
        </label>
        <span className="sheet-dialog__hint">{g.length}개 파일로 나눕니다.</span>
      </div>
    </Dialog>
  );
}

export function ExportImagesDialog({ total, current, onApply, onClose }: { total: number; current: number; onApply: (o: { pages: number[]; format: "png" | "jpeg"; dpi: number }) => void; onClose: () => void }) {
  const [format, setFormat] = useState<"png" | "jpeg">("png");
  const [dpi, setDpi] = useState(150);
  const [pages, setPages] = useState<PageChoice>({ mode: "all", range: "" });
  return (
    <Dialog title="그림으로 내보내기" className="pdf-dialog" onClose={onClose} onOk={() => onApply({ pages: pickedPages(pages, total, current), format, dpi })} okLabel="폴더 고르기…">
      <div className="sheet-form pdf-props">
        <label>
          형식
          <select value={format} onChange={(e) => setFormat(e.target.value as "png")}>
            <option value="png">PNG</option>
            <option value="jpeg">JPEG</option>
          </select>
        </label>
        <label>
          해상도
          <select value={dpi} onChange={(e) => setDpi(Number(e.target.value))}>
            {[72, 96, 150, 200, 300, 600].map((d) => (
              <option key={d} value={d}>
                {d} DPI
              </option>
            ))}
          </select>
        </label>
        <PagePicker v={pages} onChange={setPages} total={total} current={current} />
      </div>
    </Dialog>
  );
}

export function ExtractDialog({ total, current, onApply, onClose }: { total: number; current: number; onApply: (pages: number[], remove: boolean) => void; onClose: () => void }) {
  const [pages, setPages] = useState<PageChoice>({ mode: "current", range: "" });
  const [remove, setRemove] = useState(false);
  const list = pickedPages(pages, total, current);
  return (
    <Dialog title="쪽 추출" className="pdf-dialog" onClose={onClose} onOk={() => list.length && onApply(list, remove)} okDisabled={!list.length} okLabel="저장할 곳…">
      <div className="sheet-form pdf-props">
        <PagePicker v={pages} onChange={setPages} total={total} current={current} />
        <label className="sheet-check">
          <input type="checkbox" checked={remove} onChange={(e) => setRemove(e.target.checked)} />
          추출한 뒤 이 문서에서 지우기
        </label>
      </div>
    </Dialog>
  );
}

// ───── 링크 · 양식 필드 ─────

export function LinkDialog({ total, onApply, onClose }: { total: number; onApply: (l: { uri?: string; destPage?: number; visible: boolean }) => void; onClose: () => void }) {
  const [kind, setKind] = useState<"uri" | "page">("uri");
  const [uri, setUri] = useState("https://");
  const [page, setPage] = useState(1);
  const [visible, setVisible] = useState(false);
  return (
    <Dialog title="링크 만들기" className="pdf-dialog" onClose={onClose} onOk={() => onApply(kind === "uri" ? { uri, visible } : { destPage: Math.min(total, Math.max(1, page)) - 1, visible })}>
      <div className="sheet-form pdf-props">
        <label className="sheet-check">
          <input type="radio" checked={kind === "uri"} onChange={() => setKind("uri")} />
          웹 주소
        </label>
        <input value={uri} onChange={(e) => setUri(e.target.value)} onFocus={() => setKind("uri")} />
        <label className="sheet-check">
          <input type="radio" checked={kind === "page"} onChange={() => setKind("page")} />
          이 문서의 쪽
          <input type="number" min={1} max={total} value={page} onFocus={() => setKind("page")} onChange={(e) => setPage(Number(e.target.value) || 1)} style={{ width: 70 }} />
        </label>
        <label className="sheet-check">
          <input type="checkbox" checked={visible} onChange={(e) => setVisible(e.target.checked)} />
          테두리 보이기
        </label>
      </div>
    </Dialog>
  );
}

const FIELD_NAMES: Record<NewField["kind"], string> = { text: "텍스트 필드", checkbox: "확인란", radio: "라디오 단추", combo: "콤보 상자", list: "목록 상자", button: "단추", signature: "서명 필드" };

export function FieldDialog({ field, onApply, onClose }: { field: Omit<NewField, "page">; onApply: (f: Omit<NewField, "page">) => void; onClose: () => void }) {
  const [f, setF] = useState(field);
  const [opts, setOpts] = useState((field.options ?? []).join("\n"));
  return (
    <Dialog title={`${FIELD_NAMES[f.kind]} 속성`} className="pdf-dialog" onClose={onClose} onOk={() => onApply({ ...f, options: opts.split("\n").map((s) => s.trim()).filter(Boolean) })} okDisabled={!f.name.trim()}>
      <div className="sheet-form pdf-props">
        <label>
          이름 <input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
        </label>
        <label>
          도움말 <input value={f.tooltip ?? ""} onChange={(e) => setF({ ...f, tooltip: e.target.value })} />
        </label>
        {(f.kind === "text" || f.kind === "combo" || f.kind === "list") && (
          <label>
            기본 값 <input value={f.value ?? ""} onChange={(e) => setF({ ...f, value: e.target.value })} />
          </label>
        )}
        {(f.kind === "combo" || f.kind === "list") && (
          <label>
            항목 (줄마다)
            <textarea rows={4} value={opts} onChange={(e) => setOpts(e.target.value)} />
          </label>
        )}
        {f.kind === "text" && (
          <>
            <label className="sheet-check">
              <input type="checkbox" checked={!!f.multiline} onChange={(e) => setF({ ...f, multiline: e.target.checked })} />
              여러 줄
            </label>
            <label>
              최대 글자 수 <input type="number" min={0} value={f.maxLen ?? 0} onChange={(e) => setF({ ...f, maxLen: Number(e.target.value) || undefined })} />
            </label>
          </>
        )}
        {f.kind === "radio" && (
          <label>
            내보내기 값 <input value={f.export ?? ""} onChange={(e) => setF({ ...f, export: e.target.value })} />
          </label>
        )}
        {(f.kind === "checkbox" || f.kind === "radio") && (
          <label className="sheet-check">
            <input type="checkbox" checked={!!f.checked} onChange={(e) => setF({ ...f, checked: e.target.checked })} />
            처음에 선택
          </label>
        )}
        {f.kind === "button" && (
          <label>
            단추 글자 <input value={f.label ?? ""} onChange={(e) => setF({ ...f, label: e.target.value })} />
          </label>
        )}
        <label>
          글자 크기 (0 = 자동) <input type="number" min={0} max={72} value={f.fontSize ?? 0} onChange={(e) => setF({ ...f, fontSize: Number(e.target.value) || 0 })} />
        </label>
        <label className="sheet-check">
          <input type="checkbox" checked={!!f.required} onChange={(e) => setF({ ...f, required: e.target.checked })} />
          꼭 채우기
        </label>
        <label className="sheet-check">
          <input type="checkbox" checked={!!f.readonly} onChange={(e) => setF({ ...f, readonly: e.target.checked })} />
          읽기 전용
        </label>
        <Color label="테두리" value={f.border ?? [0.4, 0.4, 0.4]} onChange={(c) => setF({ ...f, border: c })} />
        <label className="sheet-check">
          <input type="checkbox" checked={!!f.background} onChange={(e) => setF({ ...f, background: e.target.checked ? [0.9, 0.95, 1] : undefined })} />
          배경색
          {f.background && <input type="color" value={toHex(f.background)} onChange={(e) => setF({ ...f, background: fromHex(e.target.value) })} />}
        </label>
      </div>
    </Dialog>
  );
}

// ───── 서명 · 도장 ─────

export const STAMPS = ["승인", "검토 완료", "기밀", "대외비", "초안", "최종", "완료", "반려", "보류", "원본", "사본", "접수", "APPROVED", "CONFIDENTIAL", "DRAFT", "FINAL", "NOT APPROVED", "FOR COMMENT"];

export function StampDialog({ onPick, onClose }: { onPick: (s: { text?: string; image?: ContentItem["image"]; w: number; h: number; color: Rgb }) => void; onClose: () => void }) {
  const [custom, setCustom] = useState("");
  const [color, setColor] = useState<Rgb>([0.8, 0.1, 0.1]);
  const withDate = (t: string) => `${t}\n${fmtDate()}`;
  const [date, setDate] = useState(false);
  const pick = (t: string) => {
    const text = date ? withDate(t) : t;
    const lines = text.split("\n");
    const w = Math.max(...lines.map((l) => measure(l, 18, DEFAULT_FONT, true))) + 24;
    onPick({ text, w: Math.max(80, w), h: lines.length * 22 + 12, color });
  };
  const pickImage = async () => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "image/*";
    input.onchange = async () => {
      const f = input.files?.[0];
      if (!f) return;
      const url = await new Promise<string>((res) => {
        const r = new FileReader();
        r.onload = () => res(String(r.result));
        r.readAsDataURL(f);
      });
      const im = await imageFromDataUrl(url, 1200);
      const k = Math.min(1, 160 / Math.max(im.width, im.height));
      onPick({ image: im.data, w: im.width * k, h: im.height * k, color });
    };
    input.click();
  };
  return (
    <Dialog title="도장" className="pdf-dialog pdf-dialog--wide" onClose={onClose} onOk={() => custom.trim() && pick(custom)} okLabel="사용자 도장 쓰기" okDisabled={!custom.trim()} extra={<button onClick={pickImage}>그림 도장…</button>}>
      <div className="pdf-stamps">
        {STAMPS.map((s) => (
          <button key={s} className="pdf-stamp" style={{ color: `rgb(${color.map((c) => c * 255).join(",")})`, borderColor: `rgb(${color.map((c) => c * 255).join(",")})` }} onClick={() => pick(s)}>
            {s}
          </button>
        ))}
      </div>
      <div className="sheet-form pdf-props">
        <label>
          사용자 도장 글자 <input value={custom} onChange={(e) => setCustom(e.target.value)} placeholder="예: 홍길동 확인" />
        </label>
        <Color label="색" value={color} onChange={setColor} />
        <label className="sheet-check">
          <input type="checkbox" checked={date} onChange={(e) => setDate(e.target.checked)} />
          오늘 날짜 넣기
        </label>
      </div>
    </Dialog>
  );
}

/** 서명 만들기: 그리기 · 입력 · 그림 */
export function SignatureDialog({ fonts, onApply, onClose }: { fonts: string[]; onApply: (s: { image: NonNullable<ContentItem["image"]>; w: number; h: number }) => void; onClose: () => void }) {
  const [tab, setTab] = useState<"draw" | "type" | "image">("draw");
  const canvas = useRef<HTMLCanvasElement>(null);
  const [name, setName] = useState("");
  const [font, setFont] = useState(fonts.includes("궁서") ? "궁서" : DEFAULT_FONT);
  const [color, setColor] = useState<Rgb>([0.05, 0.1, 0.45]);
  const [img, setImg] = useState<string | null>(null);
  const drawing = useRef(false);
  useEffect(() => {
    const c = canvas.current;
    if (!c) return;
    const ctx = c.getContext("2d")!;
    ctx.clearRect(0, 0, c.width, c.height);
    if (tab === "type" && name) {
      ctx.fillStyle = toHex(color);
      ctx.font = `64px ${cssFont(font)}`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(name, c.width / 2, c.height / 2);
    }
  }, [tab, name, font, color]);
  const pos = (e: React.PointerEvent) => {
    const r = canvas.current!.getBoundingClientRect();
    return [((e.clientX - r.left) * canvas.current!.width) / r.width, ((e.clientY - r.top) * canvas.current!.height) / r.height];
  };
  const finish = async () => {
    let url: string | null = img;
    if (tab !== "image") {
      const c = canvas.current!;
      // 잉크 영역만 잘라낸다
      const ctx = c.getContext("2d")!;
      const d = ctx.getImageData(0, 0, c.width, c.height).data;
      let [x0, y0, x1, y1] = [c.width, c.height, 0, 0];
      for (let y = 0; y < c.height; y++)
        for (let x = 0; x < c.width; x++)
          if (d[(y * c.width + x) * 4 + 3] > 10) {
            x0 = Math.min(x0, x);
            y0 = Math.min(y0, y);
            x1 = Math.max(x1, x);
            y1 = Math.max(y1, y);
          }
      if (x1 <= x0) return;
      const cut = document.createElement("canvas");
      cut.width = x1 - x0 + 8;
      cut.height = y1 - y0 + 8;
      cut.getContext("2d")!.drawImage(c, x0 - 4, y0 - 4, cut.width, cut.height, 0, 0, cut.width, cut.height);
      url = cut.toDataURL("image/png");
    }
    if (!url) return;
    const im = await imageFromDataUrl(url, 1200);
    const k = 150 / im.width;
    onApply({ image: im.data, w: im.width * k, h: im.height * k });
  };
  return (
    <Dialog title="서명 만들기" className="pdf-dialog pdf-dialog--wide" onClose={onClose} onOk={finish} okLabel="서명 놓기">
      <div className="pdf-tabs">
        {(
          [
            ["draw", "그리기"],
            ["type", "입력"],
            ["image", "그림"],
          ] as const
        ).map(([k, l]) => (
          <button key={k} className={tab === k ? "is-on" : ""} onClick={() => setTab(k)}>
            {l}
          </button>
        ))}
      </div>
      {tab !== "image" ? (
        <>
          <canvas
            ref={canvas}
            className="pdf-sign-pad"
            width={600}
            height={200}
            onPointerDown={(e) => {
              if (tab !== "draw") return;
              drawing.current = true;
              (e.target as HTMLElement).setPointerCapture(e.pointerId);
              const ctx = canvas.current!.getContext("2d")!;
              const [x, y] = pos(e);
              ctx.beginPath();
              ctx.moveTo(x, y);
            }}
            onPointerMove={(e) => {
              if (!drawing.current) return;
              const ctx = canvas.current!.getContext("2d")!;
              ctx.strokeStyle = toHex(color);
              ctx.lineWidth = 4;
              ctx.lineCap = "round";
              ctx.lineJoin = "round";
              const [x, y] = pos(e);
              ctx.lineTo(x, y);
              ctx.stroke();
            }}
            onPointerUp={() => (drawing.current = false)}
          />
          <div className="pdf-inline">
            {tab === "type" && (
              <>
                <input placeholder="이름" value={name} onChange={(e) => setName(e.target.value)} />
                <FontSelect value={font} fonts={fonts} onChange={setFont} />
              </>
            )}
            <Color label="색" value={color} onChange={setColor} />
            <button onClick={() => canvas.current!.getContext("2d")!.clearRect(0, 0, 600, 200)}>지우기</button>
          </div>
        </>
      ) : (
        <div className="sheet-form pdf-props">
          <button
            onClick={() => {
              const input = document.createElement("input");
              input.type = "file";
              input.accept = "image/*";
              input.onchange = () => {
                const f = input.files?.[0];
                if (!f) return;
                const r = new FileReader();
                r.onload = () => setImg(String(r.result));
                r.readAsDataURL(f);
              };
              input.click();
            }}
          >
            서명 그림 고르기…
          </button>
          {img && <img src={img} alt="서명" style={{ maxWidth: 300, maxHeight: 120 }} />}
        </div>
      )}
    </Dialog>
  );
}

/** 숨은 정보 지우기 */
export function SanitizeDialog({ onApply, onClose }: { onApply: (o: { info: boolean; attachments: boolean; comments: boolean; forms: boolean; bookmarks: boolean }) => void; onClose: () => void }) {
  const [o, setO] = useState({ info: true, attachments: true, comments: false, forms: false, bookmarks: false });
  return (
    <Dialog title="숨은 정보 지우기" className="pdf-dialog" onClose={onClose} onOk={() => onApply(o)}>
      <div className="sheet-form pdf-props">
        {(
          [
            ["info", "문서 정보 · 메타데이터 (작성자 등)"],
            ["attachments", "첨부 파일"],
            ["comments", "주석 · 메모"],
            ["forms", "양식 필드 (값은 쪽에 남김)"],
            ["bookmarks", "책갈피"],
          ] as const
        ).map(([k, l]) => (
          <label key={k} className="sheet-check">
            <input type="checkbox" checked={o[k]} onChange={(e) => setO({ ...o, [k]: e.target.checked })} />
            {l}
          </label>
        ))}
      </div>
    </Dialog>
  );
}

/** 암호 입력 */
export function PasswordPrompt({ name, error, onSubmit }: { name: string; error?: string; onSubmit: (pw: string) => void }) {
  const [pw, setPw] = useState("");
  return (
    <div className="pdf-password">
      <b>'{name}' 은(는) 암호로 보호된 문서입니다.</b>
      <span>문서 열기 암호를 넣으세요.</span>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onSubmit(pw);
        }}
      >
        <input type="password" autoFocus value={pw} onChange={(e) => setPw(e.target.value)} />
        <button type="submit">열기</button>
      </form>
      {error && <span className="pdf-password__error">{error}</span>}
    </div>
  );
}

/** 글자 인식 (스캔한 쪽을 찾고 고를 수 있게) */
export function OcrDialog({ total, current, languages, onApply, onClose }: { total: number; current: number; languages: string[]; onApply: (o: { pages: number[]; lang: string; skipText: boolean; dpi: number }) => void; onClose: () => void }) {
  const [pages, setPages] = useState<PageChoice>({ mode: "all", range: "" });
  const [lang, setLang] = useState(languages.includes("ko") ? "ko" : languages[0] ?? "");
  const [skipText, setSkipText] = useState(true);
  const [dpi, setDpi] = useState(200);
  const names: Record<string, string> = { ko: "한국어", "en-US": "영어 (미국)", "en-GB": "영어 (영국)", ja: "일본어", "zh-Hans-CN": "중국어 (간체)", "zh-Hant-TW": "중국어 (번체)" };
  return (
    <Dialog title="글자 인식 (OCR)" className="pdf-dialog" onClose={onClose} onOk={() => onApply({ pages: pickedPages(pages, total, current), lang, skipText, dpi })} okLabel="인식" okDisabled={!languages.length}>
      <div className="sheet-form pdf-props">
        <span className="sheet-dialog__hint">스캔한 쪽의 글자를 읽어 보이지 않는 글자 층을 넣습니다. 저장하면 찾기 · 복사 · 형광펜이 됩니다.</span>
        {!languages.length && <span className="sheet-dialog__hint" style={{ color: "#c00" }}>이 컴퓨터에서는 글자 인식을 쓸 수 없습니다. Windows 10 이상에서 되며, 설정 › 시간 및 언어 › 언어에서 인식 언어를 추가해야 합니다.</span>}
        <label>
          언어
          <select value={lang} onChange={(e) => setLang(e.target.value)}>
            {languages.map((l) => (
              <option key={l} value={l}>
                {names[l] ?? l}
              </option>
            ))}
          </select>
        </label>
        <label>
          해상도
          <select value={dpi} onChange={(e) => setDpi(Number(e.target.value))}>
            {[150, 200, 300].map((d) => (
              <option key={d} value={d}>
                {d} DPI
              </option>
            ))}
          </select>
        </label>
        <label className="sheet-check">
          <input type="checkbox" checked={skipText} onChange={(e) => setSkipText(e.target.checked)} />
          이미 글자가 있는 쪽은 건너뛰기
        </label>
        <PagePicker v={pages} onChange={setPages} total={total} current={current} />
      </div>
    </Dialog>
  );
}
