/** SmartArt: 레이아웃 갤러리 · 텍스트 창 · 화면 그리기 (범주별 배치, Excel 이 그려 둔 도형이 있으면 그것) */
import { CSSProperties, useMemo, useState } from "react";
import { GroupShape, ShapeSpec, SmartArt, SmartNode, Workbook } from "../../../types/sheet";
import { Dialog } from "./DataDialogs";
import { shapePath } from "./shapes";
import { layoutId, SMARTART_CATEGORIES, SMARTART_LAYOUTS } from "./smartartLayouts";

export const SMARTART_COLORS: { id: string; label: string; colorful?: boolean; accent: number }[] = [
  { id: "accent1_2", label: "강조 1", accent: 4 },
  { id: "colorful1", label: "색상형 - 강조색", colorful: true, accent: 4 },
  { id: "accent2_2", label: "강조 2", accent: 5 },
  { id: "accent3_2", label: "강조 3", accent: 6 },
  { id: "accent4_2", label: "강조 4", accent: 7 },
  { id: "accent5_2", label: "강조 5", accent: 8 },
  { id: "accent6_2", label: "강조 6", accent: 9 },
];
export const SMARTART_STYLES: { id: string; label: string }[] = [
  { id: "simple1", label: "단순 채우기" },
  { id: "simple2", label: "흰색 윤곽선" },
  { id: "simple3", label: "미세 효과" },
  { id: "simple4", label: "보통 효과" },
  { id: "simple5", label: "강한 효과" },
];

const DEFAULT_THEME = ["#000000", "#FFFFFF", "#0E2841", "#E8E8E8", "#156082", "#E97132", "#196B24", "#0F9ED5", "#A02B93", "#4EA72E"];

export function categoryOf(art: SmartArt): string {
  const tail = art.layout.replace("urn:microsoft.com/office/officeart/", "");
  return art.category ?? SMARTART_LAYOUTS.find((l) => l[2] === tail)?.[0] ?? "list";
}

export function layoutName(art: SmartArt): string {
  const tail = art.layout.replace("urn:microsoft.com/office/officeart/", "");
  return SMARTART_LAYOUTS.find((l) => l[2] === tail)?.[1] ?? "SmartArt";
}

function palette(wb: Workbook, art: SmartArt): string[] {
  const theme = wb.theme?.length ? wb.theme : DEFAULT_THEME;
  const cs = (art.colors ?? "accent1_2").replace(/^.*\//, "");
  const c = SMARTART_COLORS.find((x) => x.id === cs);
  if (c?.colorful) return [4, 5, 6, 7, 8, 9].map((i) => theme[i]);
  return [theme[c?.accent ?? 4]];
}

const box = (prst: string, fill: string, text: string, size: number, extra: Partial<ShapeSpec> = {}): ShapeSpec => ({ prst, fill, line: "#FFFFFF", lineWidth: 1.5, text, color: "#FFFFFF", fontSize: size, align: "ctr", anchor: "ctr", ...extra });

/** 글 목록 → 도형 배치 (범주마다 Excel 레이아웃 꼴과 비슷하게) */
export function layoutSmartArt(wb: Workbook, art: SmartArt, aspect: number): GroupShape[] {
  const colors = palette(wb, art);
  const col = (i: number) => colors[i % colors.length];
  const tops = art.nodes.filter((n) => n.level === 0);
  const items = tops.length ? tops : [{ text: "", level: 0 }];
  const childrenOf = (k: number) => {
    const start = art.nodes.indexOf(items[k]);
    const out: SmartNode[] = [];
    for (let i = start + 1; i < art.nodes.length && art.nodes[i].level > 0; i++) out.push(art.nodes[i]);
    return out;
  };
  const n = items.length;
  const out: GroupShape[] = [];
  const font = Math.max(8, Math.min(24, 40 / Math.sqrt(n + 1)));
  const tail = art.layout.replace(/^.*\//, "");
  switch (categoryOf(art)) {
    case "process": {
      const arrows = !/chevron|Chevron/.test(tail);
      const aw = 0.06;
      const gap = 0.02;
      const w = arrows ? (1 - (aw + 2 * gap) * (n - 1)) / n : 1 / n + 0.02;
      items.forEach((it, i) => {
        const x = arrows ? i * (w + aw + 2 * gap) : i * (1 / n) - 0.01 * i;
        const kids = childrenOf(i).map((c) => `• ${c.text}`);
        out.push({ x, y: 0.3, w, h: 0.4, shape: box(arrows ? "roundRect" : i === 0 ? "homePlate" : "chevron", col(i), [it.text, ...kids].join("\n"), font) });
        if (arrows && i < n - 1) out.push({ x: x + w + gap, y: 0.44, w: aw, h: 0.12, shape: { prst: "rightArrow", fill: "#BFBFBF", align: "ctr" } });
      });
      break;
    }
    case "cycle": {
      const r = 0.36;
      const s = Math.min(0.28, 1.6 / (n + 2));
      items.forEach((it, i) => {
        const a = -Math.PI / 2 + (i * 2 * Math.PI) / n;
        const cx = 0.5 + (r * Math.cos(a)) / Math.max(1, aspect);
        const cy = 0.5 + r * Math.sin(a);
        out.push({ x: cx - s / 2 / Math.max(1, aspect), y: cy - s / 2, w: s / Math.max(1, aspect), h: s, shape: box("ellipse", col(i), it.text, font * 0.8) });
        const b = a + Math.PI / n;
        out.push({ x: 0.5 + (r * Math.cos(b)) / Math.max(1, aspect) - 0.02, y: 0.5 + r * Math.sin(b) - 0.03, w: 0.04, h: 0.06, shape: { prst: "rightArrow", fill: "#BFBFBF", rot: (b * 180) / Math.PI + 90 } });
      });
      break;
    }
    case "hierarchy": {
      // 수준별 줄, 부모 아래 자식 (조직도)
      const levels = Math.max(1, ...art.nodes.map((x) => x.level + 1));
      const rowH = 1 / levels;
      const leaves = art.nodes.filter((x, i) => !(art.nodes[i + 1] && art.nodes[i + 1].level > x.level));
      const lw = 1 / Math.max(1, leaves.length);
      let leaf = 0;
      const pos = new Map<SmartNode, number>();
      // 잎은 차례대로, 부모는 자식 가운데
      art.nodes.forEach((x, i) => {
        if (!(art.nodes[i + 1] && art.nodes[i + 1].level > x.level)) pos.set(x, (leaf++ + 0.5) * lw);
      });
      for (let i = art.nodes.length - 1; i >= 0; i--) {
        const x = art.nodes[i];
        if (pos.has(x)) continue;
        const kids: number[] = [];
        for (let j = i + 1; j < art.nodes.length && art.nodes[j].level > x.level; j++) if (art.nodes[j].level === x.level + 1) kids.push(pos.get(art.nodes[j]) ?? 0.5);
        pos.set(x, kids.length ? (Math.min(...kids) + Math.max(...kids)) / 2 : 0.5);
      }
      const bw = Math.min(0.28, lw * 0.85);
      art.nodes.forEach((x, i) => {
        const cx = pos.get(x) ?? 0.5;
        const y = x.level * rowH + rowH * 0.15;
        out.push({ x: cx - bw / 2, y, w: bw, h: rowH * 0.6, shape: box("rect", col(x.level), x.text, font * 0.8) });
        // 부모와 잇는 선
        for (let j = i - 1; j >= 0; j--)
          if (art.nodes[j].level === x.level - 1) {
            const px = pos.get(art.nodes[j]) ?? 0.5;
            const top = (x.level - 1) * rowH + rowH * 0.75;
            out.unshift({ x: Math.min(px, cx), y: top, w: Math.max(0.002, Math.abs(px - cx)), h: y - top, shape: { prst: "line", line: "#7F7F7F", lineWidth: 1, flipH: cx < px, connector: true } });
            break;
          }
      });
      break;
    }
    case "relationship": {
      // 벤 · 방사 · 과녁: 겹친 원
      const s = Math.min(0.62, 1.8 / (n + 1));
      items.forEach((it, i) => {
        const cx = n === 1 ? 0.5 : 0.5 + 0.18 * Math.cos(-Math.PI / 2 + (i * 2 * Math.PI) / n);
        const cy = n === 1 ? 0.5 : 0.5 + 0.18 * Math.sin(-Math.PI / 2 + (i * 2 * Math.PI) / n);
        const w = s / Math.max(1, aspect);
        out.push({ x: cx - w / 2, y: cy - s / 2, w, h: s, shape: box("ellipse", `${col(i)}99`, it.text, font * 0.8, { line: undefined, color: "#000000" }) });
      });
      break;
    }
    case "matrix": {
      const cells = Math.max(4, n);
      const side = Math.ceil(Math.sqrt(cells));
      items.slice(0, side * side).forEach((it, i) => {
        const r = Math.floor(i / side);
        const c = i % side;
        out.push({ x: 0.2 + (c * 0.6) / side, y: (r * 1) / side, w: 0.6 / side - 0.01, h: 1 / side - 0.02, shape: box("rect", col(i), it.text, font) });
      });
      break;
    }
    case "pyramid": {
      items.forEach((it, i) => {
        const y = i / n;
        const top = 0.5 - (0.5 * i) / n;
        out.push({ x: Math.max(0, top - 0.5 / n), y, w: Math.min(1, 1 - 2 * top + 1 / n), h: 1 / n - 0.01, shape: box(i === 0 ? "triangle" : "trapezoid", col(i), it.text, font * 0.9) });
      });
      break;
    }
    default: {
      // 목록 · 그림 · 텍스트 카드 · 타임라인: 블록 바둑판 (세로 목록이면 한 줄씩)
      const vertical = /^v|list1|vList|bList|lProcess/i.test(tail);
      const per = vertical ? 1 : Math.ceil(Math.sqrt(n * Math.max(1, aspect)));
      const rows = Math.ceil(n / per);
      items.forEach((it, i) => {
        const r = Math.floor(i / per);
        const c = i % per;
        const w = 1 / per;
        const h = 1 / rows;
        const kids = childrenOf(i).map((k) => `• ${k.text}`);
        out.push({ x: c * w + w * 0.04, y: r * h + h * 0.06, w: w * 0.92, h: h * 0.88, shape: box(vertical ? "roundRect" : "rect", col(i), [it.text, ...kids].join("\n"), vertical ? font : font * 0.9) });
      });
    }
  }
  return out;
}

/** 시트 위 SmartArt */
export function SmartArtView({ wb, art, style, onMouseDown, onDoubleClick }: { wb: Workbook; art: SmartArt; style: CSSProperties; onMouseDown: (e: React.MouseEvent) => void; onDoubleClick: () => void }) {
  const w = Number(style.width) || 1;
  const h = Number(style.height) || 1;
  const shapes = useMemo(() => (art.shapes?.length && !art.edited ? art.shapes : layoutSmartArt(wb, art, w / h)), [wb, art, w, h]);
  return (
    <div className="sg-smartart" style={style} onMouseDown={onMouseDown} onDoubleClick={onDoubleClick}>
      <svg width={w} height={h} style={{ position: "absolute", inset: 0, overflow: "visible" }}>
        {shapes.map((g, i) => {
          const sw = g.w * w;
          const sh = g.h * h;
          const sp = g.shape;
          return (
            <g key={i} transform={`translate(${g.x * w} ${g.y * h})${sp.rot ? ` rotate(${sp.rot} ${sw / 2} ${sh / 2})` : ""}${sp.flipH ? ` translate(${sw} 0) scale(-1 1)` : ""}`}>
              <path d={shapePath(sp.prst, sw, sh)} fill={sp.connector ? "none" : (sp.fill ?? "none")} stroke={sp.line ?? "none"} strokeWidth={sp.line ? Math.max(0.5, (sp.lineWidth ?? 0.75) * (96 / 72)) : 0} />
            </g>
          );
        })}
      </svg>
      {shapes.map((g, i) =>
        g.shape.text ? (
          <div key={i} className="sg-smartart__text" style={{ left: g.x * w, top: g.y * h, width: g.w * w, height: g.h * h, color: g.shape.color ?? "#FFFFFF", fontSize: `${Math.max(6, Math.min(g.shape.fontSize ?? 12, (g.h * h) / 2.2) * 0.75)}pt` }}>
            {g.shape.text}
          </div>
        ) : null,
      )}
    </div>
  );
}

/** 텍스트 창: 줄마다 노드, 앞 공백(2칸 · 탭)으로 수준 */
export const nodesToText = (nodes: SmartNode[]) => nodes.map((n) => `${"  ".repeat(n.level)}${n.text}`).join("\n");
export function textToNodes(text: string): SmartNode[] {
  const out: SmartNode[] = [];
  for (const raw of text.split("\n")) {
    const m = /^([ \t]*)(.*)$/.exec(raw.replace(/\r$/, ""))!;
    const indent = m[1].replace(/\t/g, "  ").length;
    let level = Math.floor(indent / 2);
    const prev = out[out.length - 1];
    level = Math.min(level, prev ? prev.level + 1 : 0);
    out.push({ text: m[2].replace(/^[•·\-*]\s*/, ""), level });
  }
  while (out.length > 1 && out[out.length - 1].text === "" && out[out.length - 1].level === 0) out.pop();
  return out;
}

/** 삽입 › SmartArt */
export function SmartArtDialog({ wb, current, onApply, onClose }: { wb: Workbook; current?: SmartArt; onApply: (art: SmartArt) => void; onClose: () => void }) {
  const [cat, setCat] = useState(current ? categoryOf(current) : "all");
  const [pick, setPick] = useState(current?.layout.replace("urn:microsoft.com/office/officeart/", "") ?? SMARTART_LAYOUTS[0][2]);
  const list = SMARTART_LAYOUTS.filter((l) => cat === "all" || l[0] === cat);
  const cur = SMARTART_LAYOUTS.find((l) => l[2] === pick) ?? SMARTART_LAYOUTS[0];
  const sample = (tail: string, category: string): SmartArt => ({
    layout: layoutId(tail),
    category,
    nodes: category === "hierarchy" ? [{ text: "", level: 0 }, { text: "", level: 1 }, { text: "", level: 1 }, { text: "", level: 1 }] : [0, 1, 2].map(() => ({ text: "", level: 0 })),
  });
  return (
    <Dialog
      title={current ? "레이아웃 변경" : "SmartArt 그래픽 선택"}
      className="sheet-smartart"
      onClose={onClose}
      onOk={() =>
        onApply(
          current
            ? { ...current, layout: layoutId(cur[2]), category: cur[0], shapes: [], edited: true }
            : { ...sample(cur[2], cur[0]), nodes: cur[0] === "hierarchy" ? [{ text: "", level: 0 }, { text: "", level: 1 }, { text: "", level: 1 }, { text: "", level: 1 }] : [0, 1, 2, 3, 4].slice(0, cur[0] === "process" || cur[0] === "cycle" ? 3 : 5).map(() => ({ text: "", level: 0 })), edited: true },
        )
      }
    >
      <div className="sheet-smartart__body">
        <nav className="sheet-smartart__cats">
          <button className={cat === "all" ? "is-on" : ""} onClick={() => setCat("all")}>
            모두
          </button>
          {SMARTART_CATEGORIES.map(([id, label]) => (
            <button key={id} className={cat === id ? "is-on" : ""} onClick={() => setCat(id)}>
              {label}
            </button>
          ))}
        </nav>
        <div className="sheet-smartart__grid" role="listbox" aria-label="레이아웃">
          {list.map((l) => (
            <button key={l[2]} role="option" aria-selected={l[2] === pick} className={l[2] === pick ? "is-on" : ""} title={l[1]} onClick={() => setPick(l[2])} onDoubleClick={() => (setPick(l[2]), void 0)}>
              <SmartArtView wb={wb} art={sample(l[2], l[0])} style={{ position: "relative", width: 72, height: 54 }} onMouseDown={() => undefined} onDoubleClick={() => undefined} />
              <span>{l[1]}</span>
            </button>
          ))}
        </div>
        <div className="sheet-smartart__preview">
          <SmartArtView wb={wb} art={sample(cur[2], cur[0])} style={{ position: "relative", width: 200, height: 150 }} onMouseDown={() => undefined} onDoubleClick={() => undefined} />
          <b>{cur[1]}</b>
          <span className="sheet-dialog__hint">{SMARTART_CATEGORIES.find((c) => c[0] === cur[0])?.[1]} · 저장하면 Excel 이 이 레이아웃으로 정확히 다시 그립니다.</span>
        </div>
      </div>
    </Dialog>
  );
}

/** SmartArt 디자인 › 텍스트 창 */
export function SmartArtTextPane({ art, onChange, onClose }: { art: SmartArt; onChange: (nodes: SmartNode[]) => void; onClose: () => void }) {
  const [text, setText] = useState(nodesToText(art.nodes));
  return (
    <Dialog title="텍스트 창" className="sheet-valid" onClose={onClose} onOk={() => (onChange(textToNodes(text)), onClose())}>
      <div className="sheet-form" style={{ minHeight: 0 }}>
        <span className="sheet-dialog__hint">줄마다 도형 하나. 줄 앞에 공백 두 칸(또는 Tab)을 넣으면 한 수준 아래가 됩니다.</span>
        <textarea
          rows={10}
          value={text}
          style={{ fontFamily: "inherit" }}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Tab") {
              e.preventDefault();
              const el = e.currentTarget;
              const a = el.selectionStart;
              const lineStart = el.value.lastIndexOf("\n", a - 1) + 1;
              const next = e.shiftKey ? el.value.slice(0, lineStart) + el.value.slice(lineStart).replace(/^ {1,2}/, "") : el.value.slice(0, lineStart) + "  " + el.value.slice(lineStart);
              setText(next);
              requestAnimationFrame(() => el.setSelectionRange(Math.max(lineStart, a + (e.shiftKey ? -2 : 2)), Math.max(lineStart, a + (e.shiftKey ? -2 : 2))));
            }
          }}
        />
      </div>
    </Dialog>
  );
}
