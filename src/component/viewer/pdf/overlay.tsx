/** 아직 저장하지 않은 주석 · 내용을 쪽 위에 SVG 로 그린다 (PDF 좌표, 쪽 viewport 행렬 안에서) */
import { ContentItem, NewAnnot, Rgb } from "../../../types/pdf";
import { annotBox, contentBox, imageUrl, toCss } from "./model";
import { cssFont } from "./fonts";

const memo = new WeakMap<object, string>();
function imgSrc(img: NonNullable<NewAnnot["image"]>) {
  let u = memo.get(img);
  if (!u) {
    u = imageUrl(img);
    memo.set(img, u);
  }
  return u;
}

const pts = (v: number[]) => {
  const out: string[] = [];
  for (let i = 0; i + 1 < v.length; i += 2) out.push(`${v[i]},${v[i + 1]}`);
  return out.join(" ");
};

/** 글자 한 줄 (PDF 좌표 x, y 기준선). 바깥 행렬이 y 를 뒤집으므로 다시 뒤집는다. */
function Text({ x, y, text, size, color, font, bold, italic, anchor, underline }: { x: number; y: number; text: string; size: number; color: Rgb; font?: string; bold?: boolean; italic?: boolean; anchor?: "start" | "middle" | "end"; underline?: boolean }) {
  return (
    <text transform={`matrix(1 0 0 -1 ${x} ${y})`} fontSize={size} fill={toCss(color)} fontFamily={cssFont(font)} fontWeight={bold ? 700 : 400} fontStyle={italic ? "italic" : undefined} textAnchor={anchor} textDecoration={underline ? "underline" : undefined} style={{ whiteSpace: "pre" }}>
      {text}
    </text>
  );
}

function arrow(kind: string, from: [number, number], at: [number, number], size: number, stroke: string, fill: string, w: number) {
  const dx = at[0] - from[0];
  const dy = at[1] - from[1];
  const len = Math.hypot(dx, dy);
  if (!len || kind === "None") return null;
  const [ux, uy] = [dx / len, dy / len];
  const [nx, ny] = [-uy, ux];
  const back = [at[0] - ux * size, at[1] - uy * size];
  const half = size * 0.45;
  switch (kind) {
    case "OpenArrow":
    case "ClosedArrow":
      return <polyline points={pts([back[0] + nx * half, back[1] + ny * half, at[0], at[1], back[0] - nx * half, back[1] - ny * half])} fill={kind === "ClosedArrow" ? fill : "none"} stroke={stroke} strokeWidth={w} strokeLinejoin="round" />;
    case "Circle":
      return <circle cx={at[0]} cy={at[1]} r={size * 0.35} fill={fill} stroke={stroke} strokeWidth={w} />;
    case "Square":
      return <rect x={at[0] - size * 0.35} y={at[1] - size * 0.35} width={size * 0.7} height={size * 0.7} fill={fill} stroke={stroke} strokeWidth={w} />;
    case "Diamond": {
      const r = size * 0.45;
      return <polygon points={pts([at[0] + ux * r, at[1] + uy * r, at[0] + nx * r, at[1] + ny * r, at[0] - ux * r, at[1] - uy * r, at[0] - nx * r, at[1] - ny * r])} fill={fill} stroke={stroke} strokeWidth={w} />;
    }
    case "Butt":
      return <line x1={at[0] + nx * half} y1={at[1] + ny * half} x2={at[0] - nx * half} y2={at[1] - ny * half} stroke={stroke} strokeWidth={w} />;
  }
  return null;
}

/** 부드러운 펜 선 */
export function smoothPath(p: number[]): string {
  if (p.length < 2) return "";
  let d = `M${p[0]},${p[1]}`;
  if (p.length < 6) {
    for (let i = 2; i + 1 < p.length; i += 2) d += ` L${p[i]},${p[i + 1]}`;
    return d;
  }
  for (let i = 2; i + 3 < p.length; i += 2) {
    const mx = (p[i] + p[i + 2]) / 2;
    const my = (p[i + 1] + p[i + 3]) / 2;
    d += ` Q${p[i]},${p[i + 1]} ${mx},${my}`;
  }
  d += ` L${p[p.length - 2]},${p[p.length - 1]}`;
  return d;
}

export function AnnotShape({ a }: { a: Omit<NewAnnot, "page"> }) {
  const color = a.color ?? (a.kind === "highlight" ? [1, 0.9, 0] : a.kind === "note" ? [1, 0.85, 0.2] : [0.9, 0.1, 0.1]);
  const op = a.opacity ?? 1;
  const w = a.width ?? 1;
  const stroke = toCss(color as Rgb);
  const fill = a.fill ? toCss(a.fill) : "none";
  const dash = a.dash?.join(" ");
  switch (a.kind) {
    case "highlight":
    case "underline":
    case "strikeout":
    case "squiggly": {
      const q = a.quads ?? [];
      const out = [];
      for (let i = 0; i + 7 < q.length; i += 8) {
        const [ulx, uly, urx, ury, llx, lly, lrx, lry] = q.slice(i, i + 8);
        const h = Math.hypot(ulx - llx, uly - lly);
        if (a.kind === "highlight") out.push(<polygon key={i} points={pts([llx, lly, lrx, lry, urx, ury, ulx, uly])} fill={stroke} />);
        else if (a.kind === "squiggly") {
          const len = Math.hypot(lrx - llx, lry - lly);
          const [ux, uy] = len ? [(lrx - llx) / len, (lry - lly) / len] : [1, 0];
          const step = Math.max(1.5, h / 6);
          const p: number[] = [];
          let up = true;
          for (let s = 0; s <= len; s += step, up = !up) p.push(llx + ux * s - uy * (up ? step * 0.6 : 0), lly + uy * s + ux * (up ? step * 0.6 : 0));
          out.push(<polyline key={i} points={pts(p)} fill="none" stroke={stroke} strokeWidth={Math.max(0.5, h / 18)} />);
        } else {
          const t = a.kind === "underline" ? 0.08 : 0.45;
          out.push(<line key={i} x1={llx + (ulx - llx) * t} y1={lly + (uly - lly) * t} x2={lrx + (urx - lrx) * t} y2={lry + (ury - lry) * t} stroke={stroke} strokeWidth={Math.max(0.6, h / 14)} />);
        }
      }
      return <g opacity={op}>{out}</g>;
    }
    case "note": {
      const r = a.rect;
      if (!r) return null;
      const [x, y] = [r[0], r[1]];
      return (
        <g opacity={op}>
          <path d={`M${x + 1},${y + 19} L${x + 19},${y + 19} L${x + 19},${y + 6} L${x + 9},${y + 6} L${x + 4},${y + 1} L${x + 5},${y + 6} L${x + 1},${y + 6} Z`} fill={stroke} stroke={toCss(color.map((c) => c * 0.6) as Rgb)} />
          {[0, 1, 2].map((k) => (
            <line key={k} x1={x + 4} x2={x + 16} y1={y + 15 - k * 3} y2={y + 15 - k * 3} stroke="#4d4d4d" strokeWidth={0.8} />
          ))}
        </g>
      );
    }
    case "freetext": {
      const r = a.rect;
      if (!r) return null;
      const size = a.fontSize ?? 12;
      const rot = ((a.rotation ?? 0) % 360 + 360) % 360;
      const [x0, y0, x1, y1] = [Math.min(r[0], r[2]), Math.min(r[1], r[3]), Math.max(r[0], r[2]), Math.max(r[1], r[3])];
      const [bw, bh] = rot === 90 || rot === 270 ? [y1 - y0, x1 - x0] : [x1 - x0, y1 - y0];
      const m = rot === 90 ? [0, 1, -1, 0, x1, y0] : rot === 180 ? [-1, 0, 0, -1, x1, y1] : rot === 270 ? [0, -1, 1, 0, x0, y1] : [1, 0, 0, 1, x0, y0];
      const border = a.color && (a.width ?? 0) > 0 ? a.width! : 0;
      const pad = 2 + border;
      const lines = (a.text ?? "").split("\n");
      const tx = a.align === 1 ? bw / 2 : a.align === 2 ? bw - pad : pad;
      return (
        <g opacity={op} transform={`matrix(${m.join(" ")})`}>
          {a.fill && <rect x={0} y={0} width={bw} height={bh} fill={fill} />}
          {border > 0 && <rect x={border / 2} y={border / 2} width={bw - border} height={bh - border} fill="none" stroke={stroke} strokeWidth={border} strokeDasharray={dash} />}
          {lines.map((l, i) => (
            <Text key={i} x={tx} y={bh - pad - size * 0.88 - i * size * 1.2} text={l} size={size} color={a.textColor ?? [0, 0, 0]} font={a.font} bold={a.bold} anchor={a.align === 1 ? "middle" : a.align === 2 ? "end" : "start"} />
          ))}
        </g>
      );
    }
    case "ink":
      return (
        <g opacity={op} fill="none" stroke={stroke} strokeWidth={w} strokeLinecap="round" strokeLinejoin="round">
          {(a.paths ?? []).map((p, i) => (
            <path key={i} d={smoothPath(p)} />
          ))}
        </g>
      );
    case "line": {
      const p = a.points ?? [];
      if (p.length < 4) return null;
      const ends = a.lineEnds ?? ["None", "None"];
      const head = Math.max(6, w * 4);
      return (
        <g opacity={op}>
          <line x1={p[0]} y1={p[1]} x2={p[2]} y2={p[3]} stroke={stroke} strokeWidth={w} strokeDasharray={dash} />
          {arrow(ends[0], [p[2], p[3]], [p[0], p[1]], head, stroke, a.fill ? fill : stroke, w)}
          {arrow(ends[1], [p[0], p[1]], [p[2], p[3]], head, stroke, a.fill ? fill : stroke, w)}
          {a.text && (() => {
            let ang = (Math.atan2(p[3] - p[1], p[2] - p[0]) * 180) / Math.PI;
            if (Math.abs(ang) > 90) ang += 180;
            return (
              <g transform={`translate(${(p[0] + p[2]) / 2} ${(p[1] + p[3]) / 2}) rotate(${ang})`}>
                <Text x={0} y={w + 1.5} text={a.text} size={a.fontSize || 9} color={color as Rgb} anchor="middle" />
              </g>
            );
          })()}
        </g>
      );
    }
    case "square":
    case "circle": {
      const r = a.rect;
      if (!r) return null;
      const [x0, y0, x1, y1] = [Math.min(r[0], r[2]) + w / 2, Math.min(r[1], r[3]) + w / 2, Math.max(r[0], r[2]) - w / 2, Math.max(r[1], r[3]) - w / 2];
      return a.kind === "square" ? (
        <rect opacity={op} x={x0} y={y0} width={Math.max(0, x1 - x0)} height={Math.max(0, y1 - y0)} fill={fill} stroke={stroke} strokeWidth={w} strokeDasharray={dash} />
      ) : (
        <ellipse opacity={op} cx={(x0 + x1) / 2} cy={(y0 + y1) / 2} rx={Math.max(0, (x1 - x0) / 2)} ry={Math.max(0, (y1 - y0) / 2)} fill={fill} stroke={stroke} strokeWidth={w} strokeDasharray={dash} />
      );
    }
    case "polygon": {
      const p = a.points ?? [];
      const n = p.length / 2;
      const cx = p.filter((_, i) => i % 2 === 0).reduce((x, y) => x + y, 0) / Math.max(1, n);
      const cy = p.filter((_, i) => i % 2 === 1).reduce((x, y) => x + y, 0) / Math.max(1, n);
      return (
        <g opacity={op}>
          <polygon points={pts(p)} fill={fill} stroke={stroke} strokeWidth={w} strokeLinejoin="round" strokeDasharray={dash} />
          {a.text && <Text x={cx} y={cy - (a.fontSize || 9) * 0.35} text={a.text} size={a.fontSize || 9} color={color as Rgb} anchor="middle" />}
        </g>
      );
    }
    case "polyline":
      return <polyline opacity={op} points={pts(a.points ?? [])} fill="none" stroke={stroke} strokeWidth={w} strokeLinejoin="round" strokeDasharray={dash} />;
    case "stamp": {
      const r = a.rect;
      if (!r) return null;
      const [x0, y0, x1, y1] = [Math.min(r[0], r[2]), Math.min(r[1], r[3]), Math.max(r[0], r[2]), Math.max(r[1], r[3])];
      if (a.image) return <image opacity={op} href={imgSrc(a.image)} x={x0} y={y0} width={x1 - x0} height={y1 - y0} transform={`matrix(1 0 0 -1 0 ${y0 + y1})`} preserveAspectRatio="none" />;
      const h = y1 - y0;
      const lw = Math.max(1.5, h / 14);
      const lines = (a.text ?? "").split("\n");
      const size = Math.min(a.fontSize || (h - lw * 4) / (lines.length * 1.15), ((x1 - x0) - lw * 6) / Math.max(1, Math.max(...lines.map((l) => l.length))) / 0.95);
      const total = lines.length * size * 1.15;
      return (
        <g opacity={op}>
          <rect x={x0 + lw} y={y0 + lw} width={x1 - x0 - lw * 2} height={h - lw * 2} rx={Math.min(h * 0.18, (x1 - x0) / 4)} fill="none" stroke={stroke} strokeWidth={lw} />
          {lines.map((l, i) => (
            <Text key={i} x={(x0 + x1) / 2} y={y0 + (h + total) / 2 - size * 0.95 - i * size * 1.15} text={l} size={size} color={color as Rgb} font={a.font} bold anchor="middle" />
          ))}
        </g>
      );
    }
    case "caret": {
      const r = a.rect;
      if (!r) return null;
      const cx = (r[0] + r[2]) / 2;
      const [w2, h] = [r[2] - r[0], r[3] - r[1]];
      return <path opacity={op} d={`M${r[0]},${r[1]} C${cx - w2 * 0.1},${r[1] + h * 0.3} ${cx},${r[1] + h * 0.6} ${cx},${r[3]} C${cx},${r[1] + h * 0.6} ${cx + w2 * 0.1},${r[1] + h * 0.3} ${r[2]},${r[1]} Z`} fill={stroke} />;
    }
    case "redact": {
      const box = annotBox(a);
      if (!box) return null;
      const rects = a.quads && a.quads.length >= 8 ? [] : [box];
      const qs = [];
      for (let i = 0; a.quads && i + 7 < a.quads.length; i += 8) {
        const q = a.quads.slice(i, i + 8);
        qs.push(<polygon key={i} points={pts([q[4], q[5], q[6], q[7], q[2], q[3], q[0], q[1]])} fill="rgba(0,0,0,0.18)" stroke="#cc0000" strokeWidth={1} />);
      }
      return (
        <g>
          {rects.map((r, i) => (
            <rect key={i} x={r[0]} y={r[1]} width={r[2] - r[0]} height={r[3] - r[1]} fill="rgba(0,0,0,0.18)" stroke="#cc0000" strokeWidth={1} />
          ))}
          {qs}
        </g>
      );
    }
    case "link": {
      const r = a.rect;
      if (!r) return null;
      return <rect x={Math.min(r[0], r[2])} y={Math.min(r[1], r[3])} width={Math.abs(r[2] - r[0])} height={Math.abs(r[3] - r[1])} fill="rgba(0,90,255,0.08)" stroke="#2a6ad8" strokeDasharray="3 2" strokeWidth={0.8} />;
    }
  }
  return null;
}

export function ContentShape({ c }: { c: Omit<ContentItem, "page"> }) {
  const op = c.opacity ?? 1;
  const color = c.color ?? [0, 0, 0];
  switch (c.kind) {
    case "text": {
      if (c.x === undefined || c.y === undefined) return null;
      if (c.invisible) {
        // 인식한 글자: 저장 전에는 옅은 밑줄로 자리만 보인다
        const w = c.fitWidth ?? 10;
        return <line x1={0} y1={0} x2={w} y2={0} transform={`translate(${c.x} ${c.y}) rotate(${c.rotate ?? 0})`} stroke="rgba(0,120,255,0.35)" strokeWidth={0.6} />;
      }
      const size = c.size ?? 12;
      const lh = c.lineHeight ?? size * 1.2;
      return (
        <g opacity={op} transform={`translate(${c.x} ${c.y}) rotate(${c.rotate ?? 0})`}>
          {(c.lines ?? []).map((l, i) => (
            <Text key={i} x={0} y={-i * lh} text={l} size={size} color={color} font={c.font} bold={c.bold} italic={c.italic} underline={c.underline} anchor={c.align === 1 ? "middle" : c.align === 2 ? "end" : "start"} />
          ))}
        </g>
      );
    }
    case "image": {
      if (!c.image || !c.rect) return null;
      const [x0, y0, x1, y1] = [Math.min(c.rect[0], c.rect[2]), Math.min(c.rect[1], c.rect[3]), Math.max(c.rect[0], c.rect[2]), Math.max(c.rect[1], c.rect[3])];
      const cx = (x0 + x1) / 2;
      const cy = (y0 + y1) / 2;
      return (
        <g opacity={op} transform={`rotate(${c.rotate ?? 0} ${cx} ${cy})`}>
          <image href={imgSrc(c.image)} x={x0} y={y0} width={x1 - x0} height={y1 - y0} transform={`matrix(1 0 0 -1 0 ${y0 + y1})`} preserveAspectRatio="none" />
        </g>
      );
    }
    case "rect":
    case "ellipse":
    case "whiteout": {
      const r = contentBox(c);
      if (!r) return null;
      if (c.kind === "whiteout") return <rect x={r[0]} y={r[1]} width={r[2] - r[0]} height={r[3] - r[1]} fill={toCss(c.fill ?? [1, 1, 1])} />;
      const w = c.width ?? 1;
      const fill = c.fill ? toCss(c.fill) : "none";
      return c.kind === "rect" ? (
        <rect opacity={op} x={r[0]} y={r[1]} width={r[2] - r[0]} height={r[3] - r[1]} fill={fill} stroke={w > 0 ? toCss(color) : "none"} strokeWidth={w} />
      ) : (
        <ellipse opacity={op} cx={(r[0] + r[2]) / 2} cy={(r[1] + r[3]) / 2} rx={(r[2] - r[0]) / 2} ry={(r[3] - r[1]) / 2} fill={fill} stroke={w > 0 ? toCss(color) : "none"} strokeWidth={w} />
      );
    }
    case "line":
      return <polyline opacity={op} points={pts(c.points ?? [])} fill="none" stroke={toCss(color)} strokeWidth={c.width ?? 1} />;
  }
  return null;
}
