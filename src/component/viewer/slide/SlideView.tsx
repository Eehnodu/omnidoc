/** 슬라이드 그리기: 도형 (SVG) · 글 (HTML) · 그림 · 표 · 차트. 좌표는 px, 바깥에서 scale 로 줄인다. */
import { CSSProperties, memo, ReactNode, useId } from "react";
import { ChartModel, Fill, Line, Para, PathCmd, Run, Shape, SlideModel, TableModel, TextBody } from "./model";
import { presetPaths, presetTextRect } from "./geom";

const PT = 96 / 72;

const FALLBACK = "'Malgun Gothic', 'Apple SD Gothic Neo', 'Pretendard Variable', sans-serif";
export const fontCss = (f?: string) => (f ? `'${f}', ${FALLBACK}` : FALLBACK);

export function fillCss(f: Fill): string {
  switch (f.type) {
    case "solid":
      return f.color;
    case "grad": {
      const stops = f.stops.map((s) => `${s.color} ${s.pos}%`).join(", ");
      return f.radial ? `radial-gradient(circle, ${stops})` : `linear-gradient(${f.angle + 90}deg, ${stops})`;
    }
    case "pic":
      return `url("${f.src}") center / ${f.tile ? "auto" : "100% 100%"} ${f.tile ? "repeat" : "no-repeat"}`;
  }
  return "transparent";
}

const DASH: Record<string, number[]> = { dash: [4, 3], sysDash: [3, 1], dot: [1, 1], sysDot: [1, 1], dashDot: [4, 3, 1, 3], lgDash: [8, 3], lgDashDot: [8, 3, 1, 3], lgDashDotDot: [8, 3, 1, 3, 1, 3], sysDashDot: [3, 1, 1, 1], sysDashDotDot: [3, 1, 1, 1, 1, 1] };
export const dashArray = (l: Line) => (l.dash && DASH[l.dash] ? DASH[l.dash].map((v) => v * l.width).join(" ") : undefined);

/** 슬라이드 하나 (scale 은 바깥에서 CSS transform) */
export const SlideCanvas = memo(function SlideCanvas({ slide, children, hideShapes, editingId, prompts }: { slide: SlideModel; children?: ReactNode; hideShapes?: Set<string>; editingId?: string; prompts?: boolean }) {
  return (
    <div className="sl-slide" style={{ width: slide.width, height: slide.height, background: fillCss(slide.bg) }}>
      {slide.under.map((s, i) => (
        <ShapeView key={`u${i}`} s={s} />
      ))}
      {slide.shapes.map((s, i) => (hideShapes?.has(s.id) ? null : <ShapeView key={`${s.id}-${i}`} s={s} hideText={editingId === s.id} prompt={prompts} />))}
      {children}
    </div>
  );
});

/** 편집 화면에서 빈 자리 표시자에 보이는 안내 글 (쇼 · 인쇄 · 그림에는 안 나온다) */
const PROMPTS: Record<string, string> = { title: "제목을 입력하세요", ctrTitle: "제목을 입력하세요", subTitle: "부제목을 입력하세요", body: "텍스트를 입력하세요", obj: "텍스트를 입력하세요", pic: "그림을 넣으려면 아이콘을 누르세요", tbl: "표를 넣으세요", chart: "차트를 넣으세요" };

function promptBody(s: Shape): TextBody | null {
  if (!s.ph || s.inherited || s.kind !== "sp" || !s.text) return null;
  const msg = PROMPTS[s.ph.type || "obj"];
  if (!msg || s.text.paras.some((p) => p.runs.some((r) => r.text))) return null;
  const p0 = s.text.paras[0];
  if (!p0) return null;
  const r0: Run = { text: msg, size: p0.endSize, bold: false, italic: false, underline: false, strike: false, color: "#7f7f7f", font: "" };
  return { ...s.text, paras: [{ ...p0, bullet: null, runs: [{ ...r0, ...(p0.runs[0] ?? p0.end ?? {}), text: msg, color: "#7f7f7f" }] }] };
}

export function ShapeView({ s, hideText, prompt }: { s: Shape; hideText?: boolean; prompt?: boolean }) {
  if (s.hidden) return null;
  const pb = prompt && !hideText ? promptBody(s) : null;
  const style: CSSProperties = {
    left: s.x,
    top: s.y,
    width: Math.max(s.w, 0.5),
    height: Math.max(s.h, 0.5),
    transform: s.rot || s.flipH || s.flipV ? `rotate(${s.rot}deg) scale(${s.flipH ? -1 : 1}, ${s.flipV ? -1 : 1})` : undefined,
    filter: s.shadow ? `drop-shadow(${s.shadow})` : undefined,
  };
  return (
    <div className="sl-shape" style={style} data-id={s.id}>
      {s.kind === "grp" && s.children && s.child ? (
        <GroupView s={s} />
      ) : s.kind === "pic" || s.kind === "media" ? (
        <PicView s={s} />
      ) : s.kind === "table" && s.table ? (
        <TableView t={s.table} />
      ) : s.kind === "chart" && s.chart ? (
        <ChartView c={s.chart} w={s.w} h={s.h} />
      ) : (
        <>
          <Geometry s={s} />
          {pb && <div className="sl-prompt" />}
          {s.text && !hideText && <TextView t={pb ?? s.text} w={s.w} h={s.h} flip={s.flipH || s.flipV} box={(s as Shape & { textBox?: { x: number; y: number; w: number; h: number } }).textBox ?? ("prst" in s.geom ? presetTextRect(s.geom.prst, s.w, s.h, s.geom.av) : undefined)} />}
        </>
      )}
    </div>
  );
}

function GroupView({ s }: { s: Shape }) {
  const c = s.child!;
  const sx = c.w ? s.w / c.w : 1;
  const sy = c.h ? s.h / c.h : 1;
  return (
    <div style={{ position: "absolute", inset: 0 }}>
      {s.children!.map((k, i) => (
        <ShapeView key={i} s={{ ...k, x: (k.x - c.x) * sx, y: (k.y - c.y) * sy, w: k.w * sx, h: k.h * sy }} />
      ))}
    </div>
  );
}

function PicView({ s }: { s: Shape }) {
  if (!s.image) return <div className="sl-pic-missing" />;
  const [l, t, r, b] = s.image.crop;
  const vw = 1 - l - r || 1;
  const vh = 1 - t - b || 1;
  const round = "prst" in s.geom && s.geom.prst === "ellipse" ? "50%" : "prst" in s.geom && s.geom.prst === "roundRect" ? `${Math.min(s.w, s.h) * 0.1667}px` : undefined;
  return (
    <div style={{ position: "absolute", inset: 0, overflow: "hidden", borderRadius: round, outline: s.line ? `${s.line.width}px solid ${s.line.color}` : undefined }}>
      <img src={s.image.src} alt="" draggable={false} style={{ position: "absolute", left: `${(-l / vw) * 100}%`, top: `${(-t / vh) * 100}%`, width: `${100 / vw}%`, height: `${100 / vh}%`, maxWidth: "none" }} />
      {s.kind === "media" && <div className="sl-media-badge">▶</div>}
    </div>
  );
}

function Geometry({ s }: { s: Shape }) {
  const gid = useId().replace(/:/g, "");
  const paths = "paths" in s.geom ? s.geom.paths.map((p) => ({ fill: p.fill, stroke: p.stroke, shade: undefined, d: buildPath(p.cmds, s.w, s.h) })) : presetPaths(s.geom.prst, s.w, s.h, s.geom.av);
  const fill = s.fill;
  const line = s.line;
  if (fill.type === "none" && !line) return null;
  let fillRef = "none";
  const defs: ReactNode[] = [];
  if (fill.type === "solid") fillRef = fill.color;
  else if (fill.type === "grad") {
    const rad = (fill.angle * Math.PI) / 180;
    const [x1, y1, x2, y2] = [0.5 - Math.cos(rad) / 2, 0.5 - Math.sin(rad) / 2, 0.5 + Math.cos(rad) / 2, 0.5 + Math.sin(rad) / 2];
    defs.push(
      fill.radial ? (
        <radialGradient key="g" id={`g${gid}`}>
          {fill.stops.map((st, i) => (
            <stop key={i} offset={`${st.pos}%`} stopColor={st.color} />
          ))}
        </radialGradient>
      ) : (
        <linearGradient key="g" id={`g${gid}`} x1={x1} y1={y1} x2={x2} y2={y2}>
          {fill.stops.map((st, i) => (
            <stop key={i} offset={`${st.pos}%`} stopColor={st.color} />
          ))}
        </linearGradient>
      ),
    );
    fillRef = `url(#g${gid})`;
  } else if (fill.type === "pic") {
    defs.push(
      <pattern key="p" id={`p${gid}`} patternUnits="objectBoundingBox" width="1" height="1">
        <image href={fill.src} width={s.w} height={s.h} preserveAspectRatio="none" />
      </pattern>,
    );
    fillRef = `url(#p${gid})`;
  }
  const isLine = "prst" in s.geom && /^(line|straightConnector1|bentConnector\d|curvedConnector\d)$/.test(s.geom.prst);
  if (line && (line.head || line.tail)) {
    for (const [k, kind] of [["h", line.head], ["t", line.tail]] as const) {
      if (!kind) continue;
      defs.push(
        <marker key={k} id={`${k}${gid}`} viewBox="0 0 10 10" refX={kind === "arrow" ? 8 : 5} refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse" markerUnits="strokeWidth">
          {kind === "oval" ? <circle cx="5" cy="5" r="4" fill={line.color} /> : kind === "diamond" ? <path d="M5 0 L10 5 L5 10 L0 5 Z" fill={line.color} /> : kind === "arrow" ? <path d="M0 0 L10 5 L0 10" fill="none" stroke={line.color} strokeWidth="1.5" /> : <path d="M0 0 L10 5 L0 10 Z" fill={line.color} />}
        </marker>,
      );
    }
  }
  return (
    <svg className="sl-geom" width={s.w} height={s.h} viewBox={`0 0 ${Math.max(s.w, 0.01)} ${Math.max(s.h, 0.01)}`} style={{ overflow: "visible" }}>
      {defs.length > 0 && <defs>{defs}</defs>}
      {paths.map((p, i) => (
        <path
          key={i}
          d={p.d}
          fill={p.fill && !isLine ? fillRef : "none"}
          fillRule="evenodd"
          stroke={p.stroke && line ? line.color : "none"}
          strokeWidth={line?.width}
          strokeDasharray={line ? dashArray(line) : undefined}
          strokeLinecap={line?.cap === "rnd" ? "round" : line?.cap === "sq" ? "square" : "butt"}
          strokeLinejoin="round"
          markerStart={line?.head ? `url(#h${gid})` : undefined}
          markerEnd={line?.tail ? `url(#t${gid})` : undefined}
          style={p.shade ? { filter: `brightness(${1 + p.shade})` } : undefined}
        />
      ))}
    </svg>
  );
}

/** 자유형 경로 (0~1 좌표) → 크기 */
export function buildPath(cmds: PathCmd[], w: number, h: number): string {
  const r = (v: number) => Math.round(v * 100) / 100;
  return cmds
    .map((c) => {
      if (c.c === "Z") return "Z";
      if (c.c === "A" && c.arc) return `A${r(c.arc.rx * w)} ${r(c.arc.ry * h)} 0 ${c.arc.large} ${c.arc.sweep} ${r(c.pts[0] * w)} ${r(c.pts[1] * h)}`;
      return c.c + c.pts.map((v, i) => r(i % 2 === 0 ? v * w : v * h)).join(" ");
    })
    .join(" ");
}

// ───── 글 ─────

export function runStyle(r: Run, scale = 1): CSSProperties {
  const deco = [r.underline && "underline", r.strike && "line-through"].filter(Boolean).join(" ");
  return {
    fontFamily: fontCss(r.font),
    fontSize: r.size * PT * scale,
    fontWeight: r.bold ? 700 : 400,
    fontStyle: r.italic ? "italic" : undefined,
    textDecoration: deco || undefined,
    color: r.color,
    background: r.highlight,
    verticalAlign: r.baseline ? (r.baseline > 0 ? "super" : "sub") : undefined,
    fontVariantPosition: undefined,
  };
}

export function paraStyle(p: Para, scale: number, reduce: number): CSSProperties {
  const size = Math.max(p.endSize, ...p.runs.map((r) => r.size)) * PT * scale;
  const lh = "pct" in p.lineSpacing ? `${Math.max(0.5, p.lineSpacing.pct * (1 - reduce)) * 1.2}` : `${p.lineSpacing.pt * PT * scale}px`;
  const sp = (v: number) => (v < 0 ? -v * size * 1.2 : v * PT * scale);
  return {
    textAlign: p.align === "ctr" ? "center" : p.align === "r" ? "right" : p.align === "just" || p.align === "dist" ? "justify" : "left",
    paddingLeft: p.marL,
    textIndent: p.indent,
    lineHeight: lh,
    marginTop: sp(p.spaceBefore),
    marginBottom: sp(p.spaceAfter),
    minHeight: !p.runs.some((r) => r.text) ? size * 1.2 : undefined,
    fontSize: size,
    direction: p.rtl ? "rtl" : undefined,
  };
}

export function ParaView({ p, scale = 1, reduce = 0 }: { p: Para; scale?: number; reduce?: number }) {
  const first = p.runs[0];
  return (
    <div className="sl-p" style={paraStyle(p, scale, reduce)}>
      {p.bullet && (
        <span className="sl-bullet" style={{ display: "inline-block", minWidth: p.indent < 0 ? -p.indent : undefined, textIndent: 0, fontFamily: fontCss(p.bullet.font ?? first?.font), color: p.bullet.color ?? first?.color, fontSize: (first?.size ?? p.endSize) * PT * scale * p.bullet.scale }}>
          {p.bullet.text}
        </span>
      )}
      {p.runs.map((r, i) =>
        r.br ? (
          <br key={i} />
        ) : r.link ? (
          <a key={i} style={runStyle(r, scale)} title={r.link}>
            {r.text}
          </a>
        ) : (
          <span key={i} style={runStyle(r, scale)}>
            {r.text}
          </span>
        ),
      )}
      {!p.runs.length && <span style={{ fontSize: p.endSize * PT * scale }}>{"​"}</span>}
    </div>
  );
}

export function TextView({ t, w, h, flip, box }: { t: TextBody; w: number; h: number; flip?: boolean; box?: { x: number; y: number; w: number; h: number } }) {
  const [l, tp, r, b] = t.insets;
  const vert = t.vert === "vert" || t.vert === "eaVert" || t.vert === "wordArtVertRtl" ? "vertical-rl" : t.vert === "vert270" ? "vertical-lr" : undefined;
  return (
    <div
      className="sl-text"
      style={{
        left: box?.x ?? 0,
        top: box?.y ?? 0,
        width: box?.w ?? w,
        height: box?.h ?? h,
        padding: `${tp}px ${r}px ${b}px ${l}px`,
        justifyContent: t.anchor === "ctr" ? "center" : t.anchor === "b" ? "flex-end" : "flex-start",
        whiteSpace: t.wrap ? "pre-wrap" : "pre",
        writingMode: vert,
        columnCount: t.columns > 1 ? t.columns : undefined,
        transform: flip ? "scale(-1, -1)" : undefined,
      }}
    >
      <div>
        {t.paras.map((p, i) => (
          <ParaView key={i} p={p} scale={t.fontScale} reduce={t.lineReduce} />
        ))}
      </div>
    </div>
  );
}

// ───── 표 ─────

function borderCss(l?: Line) {
  return l ? `${Math.max(0.5, l.width)}px ${l.dash ? "dashed" : "solid"} ${l.color}` : undefined;
}

export function TableView({ t, onCell, active }: { t: TableModel; onCell?: (r: number, c: number) => void; active?: [number, number] | null }) {
  return (
    <table className="sl-table" style={{ width: t.cols.reduce((a, b) => a + b, 0) }}>
      <colgroup>
        {t.cols.map((w, i) => (
          <col key={i} style={{ width: w }} />
        ))}
      </colgroup>
      <tbody>
        {t.rows.map((row, ri) => (
          <tr key={ri} style={{ height: row.height }}>
            {row.cells.map((c, ci) =>
              c.hMerge || c.vMerge ? null : (
                <td
                  key={ci}
                  colSpan={c.colSpan}
                  rowSpan={c.rowSpan}
                  className={active && active[0] === ri && active[1] === ci ? "is-active" : undefined}
                  onPointerDown={onCell ? () => onCell(ri, ci) : undefined}
                  style={{ background: fillCss(c.fill), borderLeft: borderCss(c.borders.l), borderRight: borderCss(c.borders.r), borderTop: borderCss(c.borders.t), borderBottom: borderCss(c.borders.b), verticalAlign: c.paras?.anchor === "ctr" ? "middle" : c.paras?.anchor === "b" ? "bottom" : "top", padding: c.paras ? `${c.paras.insets[1]}px ${c.paras.insets[2]}px ${c.paras.insets[3]}px ${c.paras.insets[0]}px` : 0 }}
                >
                  {c.paras?.paras.map((p, i) => (
                    <ParaView key={i} p={p} />
                  ))}
                </td>
              ),
            )}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

// ───── 차트 ─────

export function ChartView({ c, w, h }: { c: ChartModel; w: number; h: number }) {
  const top = c.title ? 28 : 8;
  const legend = 22;
  const left = 44;
  const pw = w - left - 12;
  const ph = h - top - legend - 24;
  const n = Math.max(c.cats.length, ...c.series.map((s) => s.values.length));
  const all = c.stacked ? Array.from({ length: n }, (_, i) => c.series.reduce((a, s) => a + (s.values[i] ?? 0), 0)) : c.series.flatMap((s) => s.values);
  const max = Math.max(1, ...all);
  const min = Math.min(0, ...all);
  const yOf = (v: number) => top + ph - ((v - min) / (max - min)) * ph;
  const ticks = 4;
  const body: ReactNode[] = [];
  if (c.kind === "pie" || c.kind === "doughnut") {
    const vals = c.series[0]?.values ?? [];
    const total = vals.reduce((a, b) => a + Math.max(0, b), 0) || 1;
    const cx = w / 2;
    const cy = top + ph / 2 + 12;
    const r = Math.min(pw, ph + 24) / 2;
    let ang = -Math.PI / 2;
    const palette = ["#4472C4", "#ED7D31", "#A5A5A5", "#FFC000", "#5B9BD5", "#70AD47", "#264478", "#9E480E"];
    vals.forEach((v, i) => {
      const a = (Math.max(0, v) / total) * Math.PI * 2;
      const [x1, y1] = [cx + r * Math.cos(ang), cy + r * Math.sin(ang)];
      const [x2, y2] = [cx + r * Math.cos(ang + a), cy + r * Math.sin(ang + a)];
      body.push(<path key={i} d={`M${cx} ${cy} L${x1} ${y1} A${r} ${r} 0 ${a > Math.PI ? 1 : 0} 1 ${x2} ${y2} Z`} fill={palette[i % palette.length]} stroke="#fff" />);
      ang += a;
    });
    if (c.kind === "doughnut") body.push(<circle key="hole" cx={cx} cy={cy} r={r * 0.5} fill="#fff" />);
  } else {
    const band = pw / Math.max(1, n);
    for (let t = 0; t <= ticks; t++) {
      const v = min + ((max - min) * t) / ticks;
      body.push(
        <g key={`t${t}`}>
          <line x1={left} x2={left + pw} y1={yOf(v)} y2={yOf(v)} stroke="#ddd" />
          <text x={left - 4} y={yOf(v) + 4} fontSize="10" textAnchor="end" fill="#666">
            {Math.round(v * 100) / 100}
          </text>
        </g>,
      );
    }
    c.cats.forEach((cat, i) =>
      body.push(
        <text key={`c${i}`} x={left + band * (i + 0.5)} y={top + ph + 14} fontSize="10" textAnchor="middle" fill="#666">
          {cat}
        </text>,
      ),
    );
    if (c.kind === "col" || c.kind === "bar") {
      const k = c.series.length;
      for (let i = 0; i < n; i++) {
        let acc = 0;
        c.series.forEach((s, si) => {
          const v = s.values[i] ?? 0;
          const bw = c.stacked ? band * 0.6 : (band * 0.7) / k;
          const x = left + band * i + (c.stacked ? band * 0.2 : band * 0.15 + bw * si);
          const y0 = c.stacked ? yOf(acc) : yOf(0);
          const y1 = c.stacked ? yOf(acc + v) : yOf(v);
          acc += v;
          body.push(<rect key={`${i}-${si}`} x={x} y={Math.min(y0, y1)} width={bw} height={Math.abs(y1 - y0)} fill={s.color} />);
        });
      }
    } else {
      c.series.forEach((s, si) => {
        const pts = s.values.map((v, i) => [left + band * (i + 0.5), yOf(v)]);
        const d = pts.map(([x, y], i) => `${i ? "L" : "M"}${x} ${y}`).join(" ");
        body.push(c.kind === "area" ? <path key={si} d={`${d} L${pts[pts.length - 1]?.[0]} ${yOf(0)} L${pts[0]?.[0]} ${yOf(0)} Z`} fill={s.color} opacity={0.7} /> : <path key={si} d={d} fill="none" stroke={s.color} strokeWidth="2.5" />);
      });
    }
  }
  return (
    <svg width={w} height={h} className="sl-chart">
      <rect width={w} height={h} fill="#fff" />
      {c.title && (
        <text x={w / 2} y={20} textAnchor="middle" fontSize="14" fill="#444">
          {c.title}
        </text>
      )}
      {body}
      <g transform={`translate(${left}, ${h - 10})`}>
        {(c.kind === "pie" || c.kind === "doughnut" ? c.cats.map((name, i) => ({ name, color: ["#4472C4", "#ED7D31", "#A5A5A5", "#FFC000", "#5B9BD5", "#70AD47", "#264478", "#9E480E"][i % 8] })) : c.series).map((s, i) => (
          <g key={i} transform={`translate(${i * 90}, 0)`}>
            <rect x={0} y={-8} width={8} height={8} fill={s.color} />
            <text x={12} y={0} fontSize="10" fill="#444">
              {s.name}
            </text>
          </g>
        ))}
      </g>
    </svg>
  );
}
