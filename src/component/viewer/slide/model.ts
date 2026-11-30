/** PPTX → 그릴 모델. 슬라이드 → 레이아웃 → 마스터 상속, 테마 색 · 글꼴 · 서식 스타일을 풀어 둔다. 단위는 px (96 DPI). */
import { Pkg, REL } from "./pkg";
import { find, findAll, isNode, kid, kids, path, textOf, XNode } from "./xml";

export const EMU = 9525;
export const px = (emu: string | number | undefined, def = 0) => (emu === undefined || emu === "" ? def : Number(emu) / EMU);

// ───── 모델 ─────

export type Fill =
  | { type: "none" }
  | { type: "solid"; color: string }
  | { type: "grad"; stops: { pos: number; color: string }[]; angle: number; radial: boolean }
  | { type: "pic"; src: string; tile: boolean };

export interface Line {
  color: string;
  width: number;
  dash?: string;
  head?: string;
  tail?: string;
  cap?: string;
}

export interface Run {
  text: string;
  size: number;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  color: string;
  font: string;
  highlight?: string;
  baseline?: number;
  link?: string;
  /** 줄 바꿈 (a:br) */
  br?: boolean;
  /** 필드 (slidenum · datetime) */
  field?: string;
}

export interface Para {
  runs: Run[];
  align: "l" | "ctr" | "r" | "just" | "dist";
  level: number;
  marL: number;
  indent: number;
  bullet: { text: string; font?: string; color?: string; scale: number } | null;
  /** 줄 간격: 배수 또는 pt */
  lineSpacing: { pct: number } | { pt: number };
  spaceBefore: number;
  spaceAfter: number;
  /** 빈 문단의 글자 크기 */
  endSize: number;
  /** 문단 끝 (a:endParaRPr) 글자 서식: 빈 문단에 새로 쓰는 글자 */
  end?: Run;
  rtl: boolean;
}

export interface TextBody {
  paras: Para[];
  anchor: "t" | "ctr" | "b";
  insets: [number, number, number, number];
  wrap: boolean;
  vert: string;
  fontScale: number;
  lineReduce: number;
  autofit: "none" | "norm" | "shape";
  columns: number;
}

export interface TableCell {
  paras: TextBody | null;
  fill: Fill;
  borders: { l?: Line; r?: Line; t?: Line; b?: Line };
  colSpan: number;
  rowSpan: number;
  hMerge: boolean;
  vMerge: boolean;
  node: XNode;
}

export interface TableModel {
  cols: number[];
  rows: { height: number; cells: TableCell[] }[];
}

export interface ChartModel {
  kind: "bar" | "col" | "line" | "pie" | "area" | "doughnut" | "scatter";
  title: string;
  cats: string[];
  series: { name: string; values: number[]; color: string }[];
  stacked: boolean;
}

export interface Shape {
  /** cNvPr id */
  id: string;
  name: string;
  kind: "sp" | "pic" | "cxn" | "grp" | "table" | "chart" | "diagram" | "media" | "other";
  x: number;
  y: number;
  w: number;
  h: number;
  rot: number;
  flipH: boolean;
  flipV: boolean;
  geom: { prst: string; av: Record<string, number> } | { paths: CustPath[] };
  fill: Fill;
  line: Line | null;
  shadow: string | null;
  text: TextBody | null;
  image?: { src: string; crop: [number, number, number, number] };
  table?: TableModel;
  chart?: ChartModel;
  children?: Shape[];
  /** 그룹 안 좌표계 (그룹만) */
  child?: { x: number; y: number; w: number; h: number };
  ph?: { type: string; idx: string };
  hidden: boolean;
  /** 이 슬라이드 XML 의 노드 (레이아웃 · 마스터에서 온 것은 없음) */
  node?: XNode;
  /** 마스터 · 레이아웃에서 온 도형 */
  inherited?: boolean;
  link?: string;
}

/** 자유형 경로: 좌표는 0~1 (도형 크기에 곱한다) */
export interface PathCmd {
  c: "M" | "L" | "C" | "Q" | "A" | "Z";
  pts: number[];
  arc?: { rx: number; ry: number; large: number; sweep: number };
}

export interface CustPath {
  cmds: PathCmd[];
  fill: boolean;
  stroke: boolean;
}

export interface Transition {
  kind: string;
  dir?: string;
  dur: number;
  advClick: boolean;
  advTime?: number;
}

export interface Effect {
  spid: string;
  cls: "entr" | "exit" | "emph" | "path";
  preset: number;
  sub?: number;
  /** 트리거 효과 (읽기만) */
  interactive?: boolean;
  trigger: "click" | "with" | "after";
  dur: number;
  delay: number;
}

export interface SlideModel {
  path: string;
  index: number;
  width: number;
  height: number;
  bg: Fill;
  shapes: Shape[];
  /** 마스터 · 레이아웃에서 그리는 도형 (자리 표시자 제외) */
  under: Shape[];
  layoutPath: string;
  layoutName: string;
  masterPath: string;
  notes: string;
  notesPath?: string;
  hidden: boolean;
  transition: Transition | null;
  effects: Effect[];
  /** 슬라이드 제목 (개요 · 썸네일) */
  title: string;
}

export interface Theme {
  colors: Record<string, string>;
  major: string;
  minor: string;
  majorEa: string;
  minorEa: string;
  node?: XNode;
  path: string;
}

// ───── 색 ─────

const PRESET: Record<string, string> = { black: "000000", white: "FFFFFF", red: "FF0000", green: "008000", blue: "0000FF", yellow: "FFFF00", gray: "808080", grey: "808080", orange: "FFA500", purple: "800080", darkBlue: "00008B", darkRed: "8B0000", lightGray: "D3D3D3", silver: "C0C0C0", navy: "000080", maroon: "800000", cyan: "00FFFF", magenta: "FF00FF" };

function rgbOf(hex: string): [number, number, number] {
  const h = hex.padStart(6, "0");
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

function toHsl([r, g, b]: [number, number, number]): [number, number, number] {
  const [R, G, B] = [r / 255, g / 255, b / 255];
  const max = Math.max(R, G, B);
  const min = Math.min(R, G, B);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === R ? (G - B) / d + (G < B ? 6 : 0) : max === G ? (B - R) / d + 2 : (R - G) / d + 4;
  return [h / 6, s, l];
}

function fromHsl([h, s, l]: [number, number, number]): [number, number, number] {
  if (s === 0) return [l * 255, l * 255, l * 255];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const f = (t: number) => {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  return [f(h + 1 / 3) * 255, f(h) * 255, f(h - 1 / 3) * 255];
}

const clamp = (v: number, a = 0, b = 1) => Math.max(a, Math.min(b, v));

export interface Ctx {
  pkg: Pkg;
  theme: Theme;
  /** bg1 → lt1 등 */
  clrMap: Record<string, string>;
  /** 이 파트 (그림 관계를 풀 곳) */
  part: string;
  slideNum: number;
}

/** a:srgbClr · a:schemeClr … 하나 → CSS 색 */
export function colorOf(node: XNode | undefined, ctx: Ctx, phClr?: string): string | undefined {
  if (!node) return undefined;
  let hex: string | undefined;
  switch (node.name) {
    case "a:srgbClr":
      hex = node.attrs.val;
      break;
    case "a:sysClr":
      hex = node.attrs.lastClr ?? (node.attrs.val === "window" ? "FFFFFF" : "000000");
      break;
    case "a:prstClr":
      hex = PRESET[node.attrs.val] ?? "000000";
      break;
    case "a:scrgbClr":
      hex = [node.attrs.r, node.attrs.g, node.attrs.b].map((v) => Math.round((Number(v) / 100000) * 255).toString(16).padStart(2, "0")).join("");
      break;
    case "a:hslClr": {
      const [r, g, b] = fromHsl([Number(node.attrs.hue) / 21600000, Number(node.attrs.sat) / 100000, Number(node.attrs.lum) / 100000]);
      hex = [r, g, b].map((v) => Math.round(v).toString(16).padStart(2, "0")).join("");
      break;
    }
    case "a:schemeClr": {
      const v = node.attrs.val;
      if (v === "phClr") {
        if (!phClr) return undefined;
        hex = phClr.replace("#", "").slice(0, 6);
      } else {
        const mapped = ctx.clrMap[v] ?? v;
        hex = ctx.theme.colors[mapped] ?? ctx.theme.colors[v];
      }
      break;
    }
    default:
      return undefined;
  }
  if (!hex) return undefined;
  let rgb = rgbOf(hex);
  let alpha = 1;
  for (const m of kids(node)) {
    const val = Number(m.attrs.val ?? 0) / 100000;
    switch (m.name) {
      case "a:alpha":
        alpha = val;
        break;
      case "a:alphaMod":
        alpha *= val;
        break;
      case "a:lumMod": {
        const [h, s, l] = toHsl(rgb);
        rgb = fromHsl([h, s, clamp(l * val)]);
        break;
      }
      case "a:lumOff": {
        const [h, s, l] = toHsl(rgb);
        rgb = fromHsl([h, s, clamp(l + val)]);
        break;
      }
      case "a:satMod": {
        const [h, s, l] = toHsl(rgb);
        rgb = fromHsl([h, clamp(s * val), l]);
        break;
      }
      case "a:tint":
        rgb = rgb.map((c) => c + (255 - c) * (1 - val)) as [number, number, number];
        break;
      case "a:shade":
        rgb = rgb.map((c) => c * val) as [number, number, number];
        break;
      case "a:inv":
        rgb = rgb.map((c) => 255 - c) as [number, number, number];
        break;
      case "a:gray": {
        const g = 0.3 * rgb[0] + 0.59 * rgb[1] + 0.11 * rgb[2];
        rgb = [g, g, g];
        break;
      }
    }
  }
  const [r, g, b] = rgb.map((c) => Math.round(clamp(c, 0, 255)));
  return alpha < 1 ? `rgba(${r},${g},${b},${Math.round(alpha * 1000) / 1000})` : `#${[r, g, b].map((c) => c.toString(16).padStart(2, "0")).join("")}`;
}

const COLOR_NAMES = ["a:srgbClr", "a:schemeClr", "a:sysClr", "a:prstClr", "a:scrgbClr", "a:hslClr"];
export const colorNode = (n: XNode | undefined) => kids(n).find((c) => COLOR_NAMES.includes(c.name));

// ───── 테마 ─────

export function readTheme(pkg: Pkg, path: string): Theme {
  const doc = pkg.xml(path);
  const t: Theme = { colors: {}, major: "Calibri Light", minor: "Calibri", majorEa: "", minorEa: "", node: doc?.root, path };
  const scheme = find(doc?.root, "a:clrScheme");
  for (const c of kids(scheme)) {
    const v = kids(c)[0];
    if (!v) continue;
    t.colors[c.name.replace("a:", "")] = v.name === "a:sysClr" ? v.attrs.lastClr ?? "000000" : v.attrs.val ?? "000000";
  }
  const fonts = find(doc?.root, "a:fontScheme");
  const major = kid(fonts, "a:majorFont");
  const minor = kid(fonts, "a:minorFont");
  const hang = (f: XNode | undefined) => kids(f, "a:font").find((x) => x.attrs.script === "Hang")?.attrs.typeface ?? "";
  t.major = kid(major, "a:latin")?.attrs.typeface || t.major;
  t.minor = kid(minor, "a:latin")?.attrs.typeface || t.minor;
  t.majorEa = kid(major, "a:ea")?.attrs.typeface || hang(major);
  t.minorEa = kid(minor, "a:ea")?.attrs.typeface || hang(minor);
  return t;
}

function fontName(face: string | undefined, theme: Theme): string {
  if (!face) return "";
  switch (face) {
    case "+mj-lt":
      return theme.major;
    case "+mn-lt":
      return theme.minor;
    case "+mj-ea":
      return theme.majorEa;
    case "+mn-ea":
      return theme.minorEa;
    case "+mj-cs":
    case "+mn-cs":
      return "";
  }
  return face;
}

// ───── 채우기 · 선 ─────

export function fillOf(spPr: XNode | undefined, ctx: Ctx, styleFill?: Fill): Fill | undefined {
  if (!spPr) return styleFill;
  for (const c of kids(spPr)) {
    const f = fillNode(c, ctx);
    if (f) return f;
    if (c.name === "a:grpFill") return undefined;
  }
  return styleFill;
}

export function fillNode(c: XNode, ctx: Ctx, phClr?: string): Fill | undefined {
  switch (c.name) {
    case "a:noFill":
      return { type: "none" };
    case "a:solidFill": {
      const col = colorOf(colorNode(c), ctx, phClr);
      return col ? { type: "solid", color: col } : { type: "none" };
    }
    case "a:gradFill": {
      const stops = kids(kid(c, "a:gsLst"), "a:gs").map((g) => ({ pos: Number(g.attrs.pos ?? 0) / 1000, color: colorOf(colorNode(g), ctx, phClr) ?? "#000" }));
      const lin = kid(c, "a:lin");
      return { type: "grad", stops: stops.sort((a, b) => a.pos - b.pos), angle: lin ? Number(lin.attrs.ang ?? 0) / 60000 : 90, radial: !!kid(c, "a:path") };
    }
    case "a:blipFill": {
      const blip = kid(c, "a:blip");
      const id = blip?.attrs["r:embed"];
      const rel = id ? ctx.pkg.rel(ctx.part, id) : undefined;
      const src = rel && !rel.external ? ctx.pkg.url(rel.target) : rel?.target;
      return src ? { type: "pic", src, tile: !!kid(c, "a:tile") } : undefined;
    }
    case "a:pattFill": {
      const col = colorOf(colorNode(kid(c, "a:fgClr")), ctx, phClr);
      return col ? { type: "solid", color: col } : undefined;
    }
  }
  return undefined;
}

function styleList(theme: Theme, name: string): XNode[] {
  return kids(find(theme.node, name));
}

/** p:style 의 fillRef / lnRef / effectRef → 테마 서식 */
function styleFill(style: XNode | undefined, ctx: Ctx): Fill | undefined {
  const ref = kid(style, "a:fillRef");
  if (!ref) return undefined;
  const idx = Number(ref.attrs.idx ?? 0);
  if (!idx) return { type: "none" };
  const ph = colorOf(colorNode(ref), ctx);
  const list = idx >= 1000 ? styleList(ctx.theme, "a:bgFillStyleLst") : styleList(ctx.theme, "a:fillStyleLst");
  const node = list[(idx >= 1000 ? idx - 1000 : idx) - 1];
  return node ? fillNode(node, ctx, ph) ?? (ph ? { type: "solid", color: ph } : undefined) : ph ? { type: "solid", color: ph } : undefined;
}

export function lineOf(spPr: XNode | undefined, ctx: Ctx, style: XNode | undefined): Line | null {
  const ln = kid(spPr, "a:ln");
  const ref = kid(style, "a:lnRef");
  let base: Line | null = null;
  if (ref && Number(ref.attrs.idx ?? 0) > 0) {
    const ph = colorOf(colorNode(ref), ctx);
    const node = styleList(ctx.theme, "a:lnStyleLst")[Number(ref.attrs.idx) - 1];
    base = parseLn(node, ctx, ph, null);
  }
  if (!ln) return base;
  return parseLn(ln, ctx, undefined, base);
}

function parseLn(ln: XNode | undefined, ctx: Ctx, phClr: string | undefined, base: Line | null): Line | null {
  if (!ln) return base;
  if (kid(ln, "a:noFill")) return null;
  const sf = kid(ln, "a:solidFill");
  const grad = kid(ln, "a:gradFill");
  const color = sf ? colorOf(colorNode(sf), ctx, phClr) : grad ? colorOf(colorNode(kids(kid(grad, "a:gsLst"))[0]), ctx, phClr) : base?.color;
  if (!color) return base;
  const w = ln.attrs.w !== undefined ? Math.max(0.5, px(ln.attrs.w)) : base?.width ?? 0.75 * (96 / 72);
  const dash = kid(ln, "a:prstDash")?.attrs.val ?? base?.dash;
  const head = kid(ln, "a:headEnd")?.attrs.type ?? base?.head;
  const tail = kid(ln, "a:tailEnd")?.attrs.type ?? base?.tail;
  return { color, width: w, dash, head: head === "none" ? undefined : head, tail: tail === "none" ? undefined : tail, cap: ln.attrs.cap };
}

function shadowOf(spPr: XNode | undefined, ctx: Ctx, style: XNode | undefined): string | null {
  let eff = kid(spPr, "a:effectLst");
  if (!eff) {
    const ref = kid(style, "a:effectRef");
    const idx = Number(ref?.attrs.idx ?? 0);
    if (idx > 0) eff = kid(styleList(ctx.theme, "a:effectStyleLst")[idx - 1], "a:effectLst");
  }
  const sh = kid(eff, "a:outerShdw");
  if (!sh) return null;
  const dist = px(sh.attrs.dist);
  const dir = (Number(sh.attrs.dir ?? 0) / 60000) * (Math.PI / 180);
  const blur = px(sh.attrs.blurRad);
  const col = colorOf(colorNode(sh), ctx) ?? "rgba(0,0,0,0.4)";
  return `${(Math.cos(dir) * dist).toFixed(1)}px ${(Math.sin(dir) * dist).toFixed(1)}px ${blur.toFixed(1)}px ${col}`;
}

// ───── 글 ─────

interface PProps {
  algn?: string;
  marL?: number;
  indent?: number;
  lnSpc?: { pct: number } | { pt: number };
  spcBef?: number;
  spcAft?: number;
  bullet?: Para["bullet"] | "none";
  buFont?: string;
  buColor?: string;
  buScale?: number;
  autoNum?: { type: string; start: number };
  rtl?: boolean;
}

interface RProps {
  sz?: number;
  b?: boolean;
  i?: boolean;
  u?: boolean;
  strike?: boolean;
  color?: string;
  latin?: string;
  ea?: string;
  highlight?: string;
  baseline?: number;
}

function spacing(n: XNode | undefined): number | undefined {
  if (!n) return undefined;
  const pts = kid(n, "a:spcPts");
  if (pts) return Number(pts.attrs.val) / 100;
  const pct = kid(n, "a:spcPct");
  if (pct) return -Number(pct.attrs.val) / 100000; // 음수 = 줄 높이 배수
  return undefined;
}

function readPPr(n: XNode | undefined, ctx: Ctx): { p: PProps; r: RProps } {
  const p: PProps = {};
  if (!n) return { p, r: {} };
  if (n.attrs.algn) p.algn = n.attrs.algn;
  if (n.attrs.marL !== undefined) p.marL = px(n.attrs.marL);
  if (n.attrs.indent !== undefined) p.indent = px(n.attrs.indent);
  if (n.attrs.rtl) p.rtl = n.attrs.rtl === "1";
  const ln = kid(n, "a:lnSpc");
  if (ln) {
    const pct = kid(ln, "a:spcPct");
    const pts = kid(ln, "a:spcPts");
    if (pct) p.lnSpc = { pct: Number(pct.attrs.val) / 100000 };
    else if (pts) p.lnSpc = { pt: Number(pts.attrs.val) / 100 };
  }
  const bef = spacing(kid(n, "a:spcBef"));
  if (bef !== undefined) p.spcBef = bef;
  const aft = spacing(kid(n, "a:spcAft"));
  if (aft !== undefined) p.spcAft = aft;
  if (kid(n, "a:buNone")) p.bullet = "none";
  const ch = kid(n, "a:buChar");
  if (ch) p.bullet = { text: ch.attrs.char ?? "•", scale: 1 };
  const an = kid(n, "a:buAutoNum");
  if (an) {
    p.autoNum = { type: an.attrs.type ?? "arabicPeriod", start: Number(an.attrs.startAt ?? 1) };
    p.bullet = { text: "#", scale: 1 };
  }
  const bf = kid(n, "a:buFont");
  if (bf) p.buFont = fontName(bf.attrs.typeface, ctx.theme);
  const bc = kid(n, "a:buClr");
  if (bc) p.buColor = colorOf(colorNode(bc), ctx);
  const bs = kid(n, "a:buSzPct");
  if (bs) p.buScale = Number(bs.attrs.val) / 100000;
  return { p, r: readRPr(kid(n, "a:defRPr"), ctx) };
}

function readRPr(n: XNode | undefined, ctx: Ctx, phClr?: string): RProps {
  const r: RProps = {};
  if (!n) return r;
  if (n.attrs.sz) r.sz = Number(n.attrs.sz) / 100;
  if (n.attrs.b !== undefined) r.b = n.attrs.b === "1" || n.attrs.b === "true";
  if (n.attrs.i !== undefined) r.i = n.attrs.i === "1" || n.attrs.i === "true";
  if (n.attrs.u !== undefined) r.u = n.attrs.u !== "none";
  if (n.attrs.strike !== undefined) r.strike = n.attrs.strike !== "noStrike";
  if (n.attrs.baseline) r.baseline = Number(n.attrs.baseline) / 1000;
  const sf = kid(n, "a:solidFill");
  if (sf) r.color = colorOf(colorNode(sf), ctx, phClr);
  const gf = kid(n, "a:gradFill");
  if (gf && !r.color) r.color = colorOf(colorNode(kids(kid(gf, "a:gsLst"))[0]), ctx, phClr);
  const hl = kid(n, "a:highlight");
  if (hl) r.highlight = colorOf(colorNode(hl), ctx);
  const latin = kid(n, "a:latin")?.attrs.typeface;
  if (latin) r.latin = fontName(latin, ctx.theme);
  const ea = kid(n, "a:ea")?.attrs.typeface;
  if (ea) r.ea = fontName(ea, ctx.theme);
  return r;
}

/** 수준별 스타일 묶음 (lstStyle · txStyles 의 bodyStyle 등) */
type LevelStyles = { p: PProps; r: RProps }[];

function levels(list: XNode | undefined, ctx: Ctx): LevelStyles {
  const out: LevelStyles = [];
  for (let i = 0; i < 9; i++) out.push(readPPr(kid(list, `a:lvl${i + 1}pPr`), ctx));
  return out;
}

function mergeLevels(...ls: (LevelStyles | undefined)[]): LevelStyles {
  const out: LevelStyles = [];
  for (let i = 0; i < 9; i++) {
    const p: PProps = {};
    const r: RProps = {};
    for (const l of ls) {
      if (!l) continue;
      Object.assign(p, defined(l[i].p));
      Object.assign(r, defined(l[i].r));
    }
    out.push({ p, r });
  }
  return out;
}

function defined<T extends object>(o: T): Partial<T> {
  const out: Partial<T> = {};
  for (const [k, v] of Object.entries(o)) if (v !== undefined) (out as Record<string, unknown>)[k] = v;
  return out;
}

const ROMAN: [number, string][] = [
  [1000, "m"],
  [900, "cm"],
  [500, "d"],
  [400, "cd"],
  [100, "c"],
  [90, "xc"],
  [50, "l"],
  [40, "xl"],
  [10, "x"],
  [9, "ix"],
  [5, "v"],
  [4, "iv"],
  [1, "i"],
];

function autoNumText(type: string, n: number): string {
  const roman = (v: number) => ROMAN.reduce((s, [a, r]) => {
    while (v >= a) {
      s += r;
      v -= a;
    }
    return s;
  }, "");
  const alpha = (v: number) => String.fromCharCode(97 + ((v - 1) % 26));
  const circled = "①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳";
  let body: string;
  if (type.startsWith("romanLc")) body = roman(n);
  else if (type.startsWith("romanUc")) body = roman(n).toUpperCase();
  else if (type.startsWith("alphaLc")) body = alpha(n);
  else if (type.startsWith("alphaUc")) body = alpha(n).toUpperCase();
  else if (type.startsWith("circleNum")) body = circled[n - 1] ?? String(n);
  else if (type.startsWith("ea1Kor") || type.startsWith("hangul")) body = "가나다라마바사아자차카타파하"[(n - 1) % 14];
  else body = String(n);
  if (type.endsWith("ParenBoth")) return `(${body})`;
  if (type.endsWith("ParenR")) return `${body})`;
  if (type.endsWith("Period")) return `${body}.`;
  if (type.endsWith("Minus")) return `-${body}-`;
  return body;
}

export interface TextCtx {
  ctx: Ctx;
  /** 상속된 수준별 스타일 (마스터 txStyles → 마스터 자리 표시자 → 레이아웃 → 도형) */
  styles: LevelStyles;
  /** p:style fontRef 색 · 글꼴 */
  fontColor?: string;
  fontFace?: string;
}

export function readText(txBody: XNode | undefined, tc: TextCtx, inheritedBodyPr: XNode[] = []): TextBody | null {
  if (!txBody) return null;
  const { ctx } = tc;
  const bps = [...inheritedBodyPr, kid(txBody, "a:bodyPr")].filter(Boolean) as XNode[];
  const ba = (k: string) => {
    for (let i = bps.length - 1; i >= 0; i--) if (bps[i].attrs[k] !== undefined) return bps[i].attrs[k];
    return undefined;
  };
  const bp = kid(txBody, "a:bodyPr");
  const norm = kid(bp, "a:normAutofit");
  const autofit: TextBody["autofit"] = norm ? "norm" : kid(bp, "a:spAutoFit") ? "shape" : "none";
  // p:style 의 글자 색 · 글꼴은 마스터 기본보다 앞, 도형 자신의 lstStyle 보다는 뒤
  const fromStyle: LevelStyles = Array.from({ length: 9 }, () => ({ p: {}, r: defined({ color: tc.fontColor, ea: tc.fontFace }) }));
  const styles = mergeLevels(tc.styles, fromStyle, levels(kid(txBody, "a:lstStyle"), ctx));
  const counters: number[] = Array(9).fill(0);
  const paras: Para[] = [];
  for (const p of kids(txBody, "a:p")) {
    const pPr = kid(p, "a:pPr");
    const level = Number(pPr?.attrs.lvl ?? 0);
    const own = readPPr(pPr, ctx);
    const st = styles[level] ?? { p: {}, r: {} };
    const pp: PProps = { ...st.p, ...defined(own.p) };
    const baseR: RProps = { ...st.r, ...defined(own.r) };
    const runs: Run[] = [];
    const mkRun = (rPr: XNode | undefined, text: string, extra: Partial<Run> = {}): Run => {
      const rr = { ...baseR, ...defined(readRPr(rPr, ctx)) };
      const link = kid(rPr, "a:hlinkClick")?.attrs["r:id"];
      const linkTarget = link ? ctx.pkg.rel(ctx.part, link)?.target : undefined;
      return {
        text,
        size: rr.sz ?? 18,
        bold: !!rr.b,
        italic: !!rr.i,
        underline: !!rr.u || !!linkTarget,
        strike: !!rr.strike,
        color: rr.color ?? (linkTarget ? colorOf({ name: "a:schemeClr", attrs: { val: "hlink" }, children: [] }, ctx) : undefined) ?? tc.fontColor ?? "#000000",
        font: rr.ea || rr.latin || tc.fontFace || ctx.theme.minorEa || ctx.theme.minor,
        highlight: rr.highlight,
        baseline: rr.baseline,
        link: linkTarget,
        ...extra,
      };
    };
    for (const c of kids(p)) {
      if (c.name === "a:r") runs.push(mkRun(kid(c, "a:rPr"), textOf(kid(c, "a:t"))));
      else if (c.name === "a:br") runs.push(mkRun(kid(c, "a:rPr"), "\n", { br: true }));
      else if (c.name === "a:fld") {
        const type = c.attrs.type ?? "";
        const text = type === "slidenum" ? String(ctx.slideNum) : type.startsWith("datetime") ? new Date().toLocaleDateString("ko-KR") : textOf(kid(c, "a:t"));
        runs.push(mkRun(kid(c, "a:rPr"), text, { field: type }));
      }
    }
    const endR = { ...baseR, ...defined(readRPr(kid(p, "a:endParaRPr"), ctx)) };
    const endSize = endR.sz ?? runs[0]?.size ?? 18;
    // 글머리표
    let bullet: Para["bullet"] = null;
    const hasText = runs.some((r) => r.text.trim());
    if (pp.bullet && pp.bullet !== "none" && hasText) {
      let text = pp.bullet.text;
      if (pp.autoNum) {
        counters[level] = counters[level] ? counters[level] + 1 : pp.autoNum.start;
        text = autoNumText(pp.autoNum.type, counters[level]);
      }
      bullet = { text, font: pp.buFont, color: pp.buColor, scale: pp.buScale ?? 1 };
    }
    for (let l = level + 1; l < 9; l++) counters[l] = 0;
    if (!pp.autoNum) counters[level] = 0;
    paras.push({
      runs,
      align: (pp.algn as Para["align"]) ?? "l",
      level,
      marL: pp.marL ?? 0,
      indent: pp.indent ?? 0,
      bullet,
      lineSpacing: pp.lnSpc ?? { pct: 1 },
      spaceBefore: pp.spcBef ?? 0,
      spaceAfter: pp.spcAft ?? 0,
      endSize,
      end: mkRun(kid(p, "a:endParaRPr"), ""),
      rtl: !!pp.rtl,
    });
  }
  const ins = (k: string, d: number) => px(ba(k), d);
  return {
    paras,
    anchor: (ba("anchor") as TextBody["anchor"]) ?? "t",
    insets: [ins("lIns", 9.6), ins("tIns", 4.8), ins("rIns", 9.6), ins("bIns", 4.8)],
    wrap: ba("wrap") !== "none",
    vert: ba("vert") ?? "horz",
    fontScale: norm?.attrs.fontScale ? Number(norm.attrs.fontScale) / 100000 : 1,
    lineReduce: norm?.attrs.lnSpcReduction ? Number(norm.attrs.lnSpcReduction) / 100000 : 0,
    autofit,
    columns: Number(ba("numCol") ?? 1),
  };
}

// ───── 자리 표시자 ─────

export interface PhInfo {
  type: string;
  idx: string;
}

export function phOf(sp: XNode): PhInfo | undefined {
  const nv = kids(sp).find((c) => c.name.endsWith("NvSpPr") || c.name.endsWith("NvPicPr") || c.name.endsWith("NvGraphicFramePr") || c.name === "p:nvSpPr" || c.name === "p:nvPicPr");
  const ph = find(nv, "p:ph");
  if (!ph) return undefined;
  return { type: ph.attrs.type ?? (ph.attrs.idx ? "body" : "body"), idx: ph.attrs.idx ?? "" };
}

const TITLE = ["title", "ctrTitle"];

function matchPh(list: XNode[], ph: PhInfo, byTypeOnly = false): XNode | undefined {
  const withPh = list.map((n) => ({ n, ph: phOf(n) })).filter((x) => x.ph);
  if (!byTypeOnly && ph.idx) {
    const byIdx = withPh.find((x) => x.ph!.idx === ph.idx);
    if (byIdx) return byIdx.n;
  }
  const type = ph.type;
  const same = withPh.find((x) => x.ph!.type === type || (TITLE.includes(type) && TITLE.includes(x.ph!.type)));
  if (same) return same.n;
  if (["body", "subTitle", "obj"].includes(type)) return withPh.find((x) => ["body", "obj"].includes(x.ph!.type))?.n;
  return undefined;
}

// ───── 도형 읽기 ─────

interface Layer {
  part: string;
  tree: XNode | undefined;
  shapes: XNode[];
}

export interface Doc {
  pkg: Pkg;
  presPath: string;
  width: number;
  height: number;
  slides: SlideModel[];
}

function xfrmOf(spPr: XNode | undefined) {
  const x = kid(spPr, "a:xfrm") ?? kid(spPr, "p:xfrm");
  if (!x) return undefined;
  const off = kid(x, "a:off");
  const ext = kid(x, "a:ext");
  const chOff = kid(x, "a:chOff");
  const chExt = kid(x, "a:chExt");
  return {
    x: px(off?.attrs.x),
    y: px(off?.attrs.y),
    w: px(ext?.attrs.cx),
    h: px(ext?.attrs.cy),
    rot: Number(x.attrs.rot ?? 0) / 60000,
    flipH: x.attrs.flipH === "1",
    flipV: x.attrs.flipV === "1",
    ch: chOff && chExt ? { x: px(chOff.attrs.x), y: px(chOff.attrs.y), w: px(chExt.attrs.cx), h: px(chExt.attrs.cy) } : undefined,
  };
}

function geomOf(spPr: XNode | undefined): Shape["geom"] {
  const prst = kid(spPr, "a:prstGeom");
  if (prst) {
    const av: Record<string, number> = {};
    for (const gd of kids(kid(prst, "a:avLst"), "a:gd")) {
      const m = /val\s+(-?\d+)/.exec(gd.attrs.fmla ?? "");
      if (m) av[gd.attrs.name] = Number(m[1]);
    }
    return { prst: prst.attrs.prst ?? "rect", av };
  }
  const cust = kid(spPr, "a:custGeom");
  if (cust) {
    const paths: CustPath[] = [];
    for (const p of kids(kid(cust, "a:pathLst"), "a:path")) {
      const w = Number(p.attrs.w ?? 0) || 1;
      const h = Number(p.attrs.h ?? 0) || 1;
      const sx = (v: string) => Number(v) / w;
      const sy = (v: string) => Number(v) / h;
      const cmds: PathCmd[] = [];
      let cur = [0, 0];
      for (const c of kids(p)) {
        const pts = kids(c, "a:pt").flatMap((q) => [sx(q.attrs.x), sy(q.attrs.y)]);
        switch (c.name) {
          case "a:moveTo":
            cmds.push({ c: "M", pts });
            cur = pts;
            break;
          case "a:lnTo":
            cmds.push({ c: "L", pts });
            cur = pts;
            break;
          case "a:cubicBezTo":
            cmds.push({ c: "C", pts });
            cur = pts.slice(4);
            break;
          case "a:quadBezTo":
            cmds.push({ c: "Q", pts });
            cur = pts.slice(2);
            break;
          case "a:arcTo": {
            // 타원 호: 시작 각 · 쓸 각 (단위 원에 비례)
            const wR = Number(c.attrs.wR) / w;
            const hR = Number(c.attrs.hR) / h;
            const st = (Number(c.attrs.stAng) / 60000) * (Math.PI / 180);
            const sw = (Number(c.attrs.swAng) / 60000) * (Math.PI / 180);
            const cx = cur[0] - wR * Math.cos(st);
            const cy = cur[1] - hR * Math.sin(st);
            const ex = cx + wR * Math.cos(st + sw);
            const ey = cy + hR * Math.sin(st + sw);
            cmds.push({ c: "A", pts: [ex, ey], arc: { rx: wR, ry: hR, large: Math.abs(sw) > Math.PI ? 1 : 0, sweep: sw > 0 ? 1 : 0 } });
            cur = [ex, ey];
            break;
          }
          case "a:close":
            cmds.push({ c: "Z", pts: [] });
            break;
        }
      }
      paths.push({ cmds, fill: p.attrs.fill !== "none", stroke: p.attrs.stroke !== "0" && p.attrs.stroke !== "false" });
    }
    return { paths };
  }
  return { prst: "rect", av: {} };
}

/** 도형 하나 (inh: 같은 자리 표시자의 레이아웃 · 마스터 노드, 낮은 순위부터) */
function readShape(node: XNode, ctx: Ctx, inh: XNode[], txStyles: LevelStyles, own: boolean): Shape | null {
  const name = node.name.replace(/^\w+:/, "");
  const nv = kids(node).find((c) => /^\w+:nv/.test(c.name));
  const cNvPr = kid(nv, "p:cNvPr") ?? kid(nv, "dsp:cNvPr") ?? find(nv, "p:cNvPr");
  const spPr = kid(node, "p:spPr") ?? kid(node, "dsp:spPr") ?? kid(node, "p:grpSpPr");
  const style = kid(node, "p:style") ?? kid(node, "dsp:style");
  const ph = phOf(node);
  // 위치: 자기 → 레이아웃 → 마스터
  let xf = xfrmOf(spPr) ?? (name === "graphicFrame" ? xfrmOf(node) : undefined);
  for (let i = inh.length - 1; !xf && i >= 0; i--) xf = xfrmOf(kid(inh[i], "p:spPr"));
  const base: Shape = {
    id: cNvPr?.attrs.id ?? "",
    name: cNvPr?.attrs.name ?? "",
    kind: "sp",
    x: xf?.x ?? 0,
    y: xf?.y ?? 0,
    w: xf?.w ?? 0,
    h: xf?.h ?? 0,
    rot: xf?.rot ?? 0,
    flipH: !!xf?.flipH,
    flipV: !!xf?.flipV,
    geom: { prst: "rect", av: {} },
    fill: { type: "none" },
    line: null,
    shadow: null,
    text: null,
    ph,
    hidden: cNvPr?.attrs.hidden === "1",
    node: own ? node : undefined,
    inherited: !own,
  };
  const link = kid(cNvPr, "a:hlinkClick")?.attrs["r:id"];
  if (link) base.link = ctx.pkg.rel(ctx.part, link)?.target;
  // 채우기 · 선: 자기 spPr → 상속 spPr → 스타일
  const sFill = styleFill(style, ctx);
  const inhSpPr = inh.map((n) => kid(n, "p:spPr"));
  let fill = fillOf(spPr, ctx, undefined);
  for (let i = inhSpPr.length - 1; fill === undefined && i >= 0; i--) fill = fillOf(inhSpPr[i], ctx, undefined);
  base.fill = fill ?? sFill ?? { type: "none" };
  let line = kid(spPr, "a:ln") ? lineOf(spPr, ctx, style) : undefined;
  for (let i = inhSpPr.length - 1; line === undefined && i >= 0; i--) if (kid(inhSpPr[i], "a:ln")) line = lineOf(inhSpPr[i], ctx, style);
  base.line = line === undefined ? lineOf(undefined, ctx, style) : line;
  base.shadow = shadowOf(spPr, ctx, style);
  let geom = kid(spPr, "a:prstGeom") || kid(spPr, "a:custGeom") ? geomOf(spPr) : undefined;
  for (let i = inhSpPr.length - 1; !geom && i >= 0; i--) if (kid(inhSpPr[i], "a:prstGeom") || kid(inhSpPr[i], "a:custGeom")) geom = geomOf(inhSpPr[i]);
  base.geom = geom ?? { prst: "rect", av: {} };

  switch (name) {
    case "sp":
    case "cxnSp": {
      base.kind = name === "cxnSp" ? "cxn" : "sp";
      const fontRef = kid(style, "a:fontRef");
      const tc: TextCtx = {
        ctx,
        styles: mergeLevels(txStyles, ...inh.map((n) => levels(find(n, "a:lstStyle"), ctx))),
        fontColor: colorOf(colorNode(fontRef), ctx),
        fontFace: fontRef ? (fontRef.attrs.idx === "major" ? ctx.theme.majorEa || ctx.theme.major : ctx.theme.minorEa || ctx.theme.minor) : undefined,
      };
      const tx = kid(node, "p:txBody") ?? kid(node, "dsp:txBody");
      const inhBody = inh.map((n) => find(n, "a:bodyPr")).filter(Boolean) as XNode[];
      base.text = readText(tx, tc, inhBody);
      // 빈 자리 표시자 (레이아웃의 안내 글은 그리지 않는다)
      if (base.text && ph && !base.text.paras.some((p) => p.runs.some((r) => r.text.trim()))) base.text.paras.forEach((p) => (p.bullet = null));
      const txXfrm = kid(node, "dsp:txXfrm");
      if (txXfrm && base.text) {
        const t = xfrmOf({ name: "x", attrs: {}, children: [{ ...txXfrm, name: "a:xfrm" }] });
        if (t) (base as Shape & { textBox?: { x: number; y: number; w: number; h: number } }).textBox = { x: t.x - base.x, y: t.y - base.y, w: t.w, h: t.h };
      }
      return base;
    }
    case "pic": {
      base.kind = "pic";
      const blipFill = kid(node, "p:blipFill");
      const id = kid(blipFill, "a:blip")?.attrs["r:embed"];
      const rel = id ? ctx.pkg.rel(ctx.part, id) : undefined;
      const src = rel ? (rel.external ? rel.target : ctx.pkg.url(rel.target)) : undefined;
      const sr = kid(blipFill, "a:srcRect");
      const c = (k: string) => Number(sr?.attrs[k] ?? 0) / 100000;
      if (src) base.image = { src, crop: [c("l"), c("t"), c("r"), c("b")] };
      if (find(nv, "a:videoFile") || find(nv, "a:audioFile")) base.kind = "media";
      return base;
    }
    case "grpSp": {
      base.kind = "grp";
      const gx = xfrmOf(kid(node, "p:grpSpPr") ?? kid(node, "dsp:grpSpPr"));
      base.child = gx?.ch ?? { x: base.x, y: base.y, w: base.w, h: base.h };
      base.children = readTree(node, ctx, txStyles, own);
      return base;
    }
    case "graphicFrame": {
      const gd = find(node, "a:graphicData");
      const uri = gd?.attrs.uri ?? "";
      if (uri.endsWith("/table")) {
        base.kind = "table";
        base.table = readTable(find(gd, "a:tbl")!, ctx, txStyles);
      } else if (uri.endsWith("/chart")) {
        base.kind = "chart";
        const id = find(gd, "c:chart")?.attrs["r:id"];
        const rel = id ? ctx.pkg.rel(ctx.part, id) : undefined;
        if (rel) base.chart = readChart(ctx.pkg, rel.target, { ...ctx, part: rel.target }) ?? undefined;
      } else if (uri.endsWith("/diagram")) {
        base.kind = "diagram";
        // 저장된 그림 (dsp:drawing)
        const dm = find(gd, "dgm:relIds")?.attrs["r:dm"];
        const dataRel = dm ? ctx.pkg.rel(ctx.part, dm) : undefined;
        const drawing = dataRel ? ctx.pkg.relOfType(dataRel.target, REL.diagramDrawing) ?? ctx.pkg.rels(ctx.part).find((r) => r.type === REL.diagramDrawing) : ctx.pkg.rels(ctx.part).find((r) => r.type === REL.diagramDrawing);
        const dDoc = drawing ? ctx.pkg.xml(drawing.target) : undefined;
        const tree = find(dDoc?.root, "dsp:spTree");
        if (tree) {
          base.children = kids(tree).map((n) => readShape(n, { ...ctx, part: drawing!.target }, [], txStyles, false)).filter(Boolean) as Shape[];
          base.child = { x: 0, y: 0, w: base.w, h: base.h };
          base.kind = "grp";
          base.children.forEach((c) => (c.inherited = true));
          (base as Shape & { diagram?: boolean }).diagram = true;
        }
      } else base.kind = "other";
      return base;
    }
    case "AlternateContent": {
      const choice = kid(node, "mc:Choice");
      const fallback = kid(node, "mc:Fallback");
      const pick = kids(fallback)[0] ?? kids(choice)[0];
      return pick ? readShape(pick, ctx, inh, txStyles, own) : null;
    }
    case "contentPart":
      return null;
  }
  if (node.name.startsWith("dsp:")) return null;
  return null;
}

function readTree(tree: XNode | undefined, ctx: Ctx, txStyles: LevelStyles, own: boolean, layers: Layer[] = []): Shape[] {
  const out: Shape[] = [];
  for (const n of kids(tree)) {
    if (!/:(sp|pic|grpSp|graphicFrame|cxnSp|AlternateContent)$/.test(n.name)) continue;
    const ph = phOf(n) ?? (n.name === "mc:AlternateContent" ? undefined : undefined);
    const inh: XNode[] = [];
    if (ph) {
      // 마스터 → 레이아웃 순서 (낮은 순위부터)
      for (const l of layers) {
        const m = matchPh(l.shapes, ph, l === layers[0] && layers.length > 1);
        if (m) inh.push(m);
      }
    }
    const style = ph ? styleFor(ph.type) : "other";
    const s = readShape(n, ctx, inh, txStylesFor(style, txStyles), own);
    if (s) out.push(s);
  }
  return out;
}

// 슬라이드를 읽을 때 정해 두는 마스터 글 스타일
let MASTER_STYLES: Record<string, LevelStyles> = {};
const txStylesFor = (kind: string, fallback: LevelStyles) => MASTER_STYLES[kind] ?? fallback;
const styleFor = (type: string) => (TITLE.includes(type) ? "title" : ["body", "subTitle", "obj"].includes(type) ? "body" : "other");

// ───── 표 ─────

function readTable(tbl: XNode, ctx: Ctx, txStyles: LevelStyles): TableModel {
  const cols = kids(kid(tbl, "a:tblGrid"), "a:gridCol").map((c) => px(c.attrs.w));
  const tblPr = kid(tbl, "a:tblPr");
  const firstRow = tblPr?.attrs.firstRow === "1";
  const bandRow = tblPr?.attrs.bandRow === "1";
  const styled = !!find(tblPr, "a:tableStyleId") || firstRow || bandRow;
  const accent = ctx.theme.colors.accent1 ?? "4472C4";
  const rows = kids(tbl, "a:tr").map((tr, ri) => ({
    height: px(tr.attrs.h),
    cells: kids(tr, "a:tc").map((tc) => {
      const tcPr = kid(tc, "a:tcPr");
      const header = firstRow && ri === 0;
      const tcCtx: TextCtx = { ctx, styles: txStyles, fontColor: header && styled ? "#FFFFFF" : undefined };
      let fill = fillOf(tcPr, ctx, undefined);
      if (!fill && styled) {
        // 기본 표 스타일 (보통 스타일 2 - 강조 1) 어림
        const band = bandRow && (firstRow ? ri - 1 : ri) % 2 === 0;
        fill = header ? { type: "solid", color: `#${accent}` } : { type: "solid", color: band ? tintHex(accent, 0.4) : tintHex(accent, 0.2) };
      }
      const border = (n: string) => {
        const ln = kid(tcPr, n);
        if (!ln) return styled ? { color: "#FFFFFF", width: 1.33 } : undefined;
        return parseLn(ln, ctx, undefined, null) ?? undefined;
      };
      const text = readText(kid(tc, "a:txBody"), tcCtx);
      if (text && header && styled) text.paras.forEach((p) => p.runs.forEach((r) => (r.bold = true)));
      if (text) {
        text.insets = [px(tcPr?.attrs.marL, 9.6), px(tcPr?.attrs.marT, 4.8), px(tcPr?.attrs.marR, 9.6), px(tcPr?.attrs.marB, 4.8)];
        text.anchor = (tcPr?.attrs.anchor as TextBody["anchor"]) ?? "t";
      }
      return {
        paras: text,
        fill: fill ?? { type: "none" },
        borders: { l: border("a:lnL"), r: border("a:lnR"), t: border("a:lnT"), b: border("a:lnB") },
        colSpan: Number(tc.attrs.gridSpan ?? 1),
        rowSpan: Number(tc.attrs.rowSpan ?? 1),
        hMerge: tc.attrs.hMerge === "1",
        vMerge: tc.attrs.vMerge === "1",
        node: tc,
      } as TableCell;
    }),
  }));
  return { cols, rows };
}

function tintHex(hex: string, t: number): string {
  return `#${rgbOf(hex)
    .map((c) => Math.round(c + (255 - c) * (1 - t)).toString(16).padStart(2, "0"))
    .join("")}`;
}

// ───── 차트 (저장된 값으로) ─────

function readChart(pkg: Pkg, path: string, ctx: Ctx): ChartModel | null {
  const doc = pkg.xml(path);
  const plot = find(doc?.root, "c:plotArea");
  if (!plot) return null;
  const types: [string, ChartModel["kind"]][] = [
    ["c:barChart", "col"],
    ["c:bar3DChart", "col"],
    ["c:lineChart", "line"],
    ["c:line3DChart", "line"],
    ["c:pieChart", "pie"],
    ["c:pie3DChart", "pie"],
    ["c:doughnutChart", "doughnut"],
    ["c:areaChart", "area"],
    ["c:scatterChart", "scatter"],
  ];
  const found = types.map(([n, k]) => [kid(plot, n), k] as const).find(([n]) => n);
  if (!found) return null;
  const [node, k] = found;
  const kind = k === "col" && kid(node, "c:barDir")?.attrs.val === "bar" ? "bar" : k;
  const grouping = kid(node, "c:grouping")?.attrs.val ?? "";
  const pts = (n: XNode | undefined) => {
    const cache = find(n, "c:numCache") ?? find(n, "c:strCache") ?? find(n, "c:numLit") ?? find(n, "c:strLit");
    const out: string[] = [];
    for (const pt of kids(cache, "c:pt")) out[Number(pt.attrs.idx)] = textOf(kid(pt, "c:v"));
    return out;
  };
  const accents = ["accent1", "accent2", "accent3", "accent4", "accent5", "accent6"].map((a) => `#${ctx.theme.colors[a] ?? "4472C4"}`);
  const series = kids(node, "c:ser").map((s, i) => {
    const spPr = kid(s, "c:spPr");
    const f = fillOf(spPr, ctx, undefined);
    const lineCol = colorOf(colorNode(kid(kid(spPr, "a:ln"), "a:solidFill")), ctx);
    return {
      name: pts(kid(s, "c:tx"))[0] ?? `계열 ${i + 1}`,
      values: pts(kid(s, "c:val") ?? kid(s, "c:yVal")).map((v) => Number(v) || 0),
      color: (f?.type === "solid" ? f.color : undefined) ?? lineCol ?? accents[i % 6],
    };
  });
  const cats = pts(kid(kids(node, "c:ser")[0], "c:cat") ?? kid(kids(node, "c:ser")[0], "c:xVal"));
  const title = findAll(find(doc?.root, "c:title"), "a:t").map((t) => textOf(t)).join("");
  return { kind, title, cats, series, stacked: grouping === "stacked" || grouping === "percentStacked" };
}

// ───── 문서 · 슬라이드 ─────

function clrMapOf(n: XNode | undefined): Record<string, string> | undefined {
  if (!n) return undefined;
  return { ...n.attrs };
}

function bgOf(cSld: XNode | undefined, ctx: Ctx): Fill | undefined {
  const bg = kid(cSld, "p:bg");
  if (!bg) return undefined;
  const pr = kid(bg, "p:bgPr");
  if (pr) for (const c of kids(pr)) {
    const f = fillNode(c, ctx);
    if (f) return f;
  }
  const ref = kid(bg, "p:bgRef");
  if (ref) {
    const idx = Number(ref.attrs.idx ?? 0);
    const ph = colorOf(colorNode(ref), ctx);
    const node = idx >= 1001 ? styleList(ctx.theme, "a:bgFillStyleLst")[idx - 1001] : styleList(ctx.theme, "a:fillStyleLst")[idx - 1];
    return (node && fillNode(node, ctx, ph)) ?? (ph ? { type: "solid", color: ph } : undefined);
  }
  return undefined;
}

export function readDoc(pkg: Pkg): Doc {
  const root = pkg.rels("").length ? pkg.rels("") : [];
  const presPath = root.find((r) => r.type === REL.officeDocument)?.target ?? "ppt/presentation.xml";
  const pres = pkg.xml(presPath)!;
  const sz = kid(pres.root, "p:sldSz");
  const width = px(sz?.attrs.cx, 960);
  const height = px(sz?.attrs.cy, 540);
  const defaults = levels(kid(pres.root, "p:defaultTextStyle"), { pkg, theme: { colors: {}, major: "", minor: "", majorEa: "", minorEa: "", path: "" }, clrMap: {}, part: presPath, slideNum: 0 });
  const slides: SlideModel[] = [];
  const ids = kids(kid(pres.root, "p:sldIdLst"), "p:sldId");
  ids.forEach((sid, index) => {
    const rel = pkg.rel(presPath, sid.attrs["r:id"]);
    if (!rel) return;
    try {
      slides.push(readSlide(pkg, rel.target, index, width, height, defaults, presPath));
    } catch (e) {
      console.warn("슬라이드를 읽지 못함", rel.target, e);
    }
  });
  return { pkg, presPath, width, height, slides };
}

const themeCache = new WeakMap<Pkg, Map<string, Theme>>();

export function themeOf(pkg: Pkg, masterPath: string): Theme {
  let m = themeCache.get(pkg);
  if (!m) {
    m = new Map();
    themeCache.set(pkg, m);
  }
  const tp = pkg.relOfType(masterPath, REL.theme)?.target ?? "ppt/theme/theme1.xml";
  let t = m.get(tp);
  if (!t) {
    t = readTheme(pkg, tp);
    m.set(tp, t);
  }
  return t;
}

export function clearThemeCache(pkg: Pkg) {
  themeCache.delete(pkg);
}

export function readSlide(pkg: Pkg, path: string, index: number, width: number, height: number, defaults: LevelStyles, presPath: string): SlideModel {
  const doc = pkg.xml(path)!;
  const layoutPath = pkg.relOfType(path, REL.slideLayout)?.target ?? "";
  const masterPath = layoutPath ? pkg.relOfType(layoutPath, REL.slideMaster)?.target ?? "" : "";
  const layout = pkg.xml(layoutPath);
  const master = pkg.xml(masterPath);
  const theme = themeOf(pkg, masterPath);
  const masterMap = clrMapOf(kid(master?.root, "p:clrMap")) ?? { bg1: "lt1", tx1: "dk1", bg2: "lt2", tx2: "dk2" };
  const layoutOv = find(kid(layout?.root, "p:clrMapOvr"), "a:overrideClrMapping");
  const slideOv = find(kid(doc.root, "p:clrMapOvr"), "a:overrideClrMapping");
  const clrMap = clrMapOf(slideOv) ?? clrMapOf(layoutOv) ?? masterMap;
  const ctxFor = (part: string): Ctx => ({ pkg, theme, clrMap, part, slideNum: index + 1 });
  const ctx = ctxFor(path);
  // 마스터 글 스타일
  const txs = kid(master?.root, "p:txStyles");
  const mctx = ctxFor(masterPath);
  MASTER_STYLES = {
    title: mergeLevels(defaults, levels(kid(txs, "p:titleStyle"), mctx)),
    body: mergeLevels(defaults, levels(kid(txs, "p:bodyStyle"), mctx)),
    other: mergeLevels(defaults, levels(kid(txs, "p:otherStyle"), mctx)),
  };
  const masterTree = path_(master?.root, "p:cSld/p:spTree");
  const layoutTree = path_(layout?.root, "p:cSld/p:spTree");
  const slideTree = path_(doc.root, "p:cSld/p:spTree");
  const layers: Layer[] = [
    { part: masterPath, tree: masterTree, shapes: kids(masterTree) },
    { part: layoutPath, tree: layoutTree, shapes: kids(layoutTree) },
  ];
  const shapes = readTree(slideTree, ctx, MASTER_STYLES.other, true, layers);
  // 아래에 깔리는 마스터 · 레이아웃 도형 (자리 표시자 제외)
  const under: Shape[] = [];
  const showMaster = (n: XNode | undefined) => n?.attrs.showMasterSp !== "0";
  if (showMaster(doc.root) && showMaster(layout?.root)) under.push(...readTree({ name: "t", attrs: {}, children: kids(masterTree).filter((n) => !phOf(n)) }, ctxFor(masterPath), MASTER_STYLES.other, false, []));
  if (showMaster(doc.root)) under.push(...readTree({ name: "t", attrs: {}, children: kids(layoutTree).filter((n) => !phOf(n)) }, ctxFor(layoutPath), MASTER_STYLES.other, false, []));
  // 슬라이드에 없는 날짜 · 바닥글 · 번호 자리 표시자는 마스터 것을 그리지 않는다 (PowerPoint 와 같음)
  const bg = bgOf(kid(doc.root, "p:cSld"), ctx) ?? bgOf(kid(layout?.root, "p:cSld"), ctxFor(layoutPath)) ?? bgOf(kid(master?.root, "p:cSld"), ctxFor(masterPath)) ?? { type: "solid", color: colorOf({ name: "a:schemeClr", attrs: { val: "bg1" }, children: [] }, ctx) ?? "#FFFFFF" };
  // 메모
  const notesRel = pkg.relOfType(path, REL.notesSlide);
  let notes = "";
  if (notesRel) {
    const nd = pkg.xml(notesRel.target);
    const body = kids(path_(nd?.root, "p:cSld/p:spTree")).find((n) => phOf(n)?.type === "body");
    notes = kids(kid(body, "p:txBody"), "a:p")
      .map((p) => kids(p).filter((c) => c.name === "a:r" || c.name === "a:fld").map((r) => textOf(kid(r, "a:t"))).join(""))
      .join("\n");
  }
  const titleShape = shapes.find((s) => s.ph && TITLE.includes(s.ph.type));
  const title = titleShape?.text?.paras.map((p) => p.runs.map((r) => r.text).join("")).join(" ").trim() ?? "";
  return {
    path,
    index,
    width,
    height,
    bg,
    shapes,
    under,
    layoutPath,
    layoutName: find(layout?.root, "p:cSld")?.attrs.name ?? "",
    masterPath,
    notes,
    notesPath: notesRel?.target,
    hidden: doc.root.attrs.show === "0",
    transition: readTransition(doc.root),
    effects: readTiming(doc.root),
    title,
  };
  void presPath;
}

const path_ = path;

// ───── 전환 · 애니메이션 ─────

const SPEED: Record<string, number> = { slow: 1000, med: 750, fast: 500 };

export function transitionNode(root: XNode): XNode | undefined {
  const direct = kid(root, "p:transition");
  if (direct) return direct;
  for (const ac of kids(root, "mc:AlternateContent")) {
    const t = find(ac, "p:transition");
    if (t) return t;
  }
  return undefined;
}

export function readTransition(root: XNode): Transition | null {
  const t = transitionNode(root);
  if (!t) return null;
  const eff = kids(t).find((c) => c.name !== "p:sndAc" && c.name !== "p:extLst");
  const dur = t.attrs["p14:dur"] ? Number(t.attrs["p14:dur"]) : SPEED[t.attrs.spd ?? "fast"] ?? 500;
  return {
    kind: eff ? eff.name.replace(/^\w+:/, "") : "none",
    dir: eff?.attrs.dir,
    dur,
    advClick: t.attrs.advClick !== "0",
    advTime: t.attrs.advTm ? Number(t.attrs.advTm) : undefined,
  };
}

export function readTiming(root: XNode): Effect[] {
  const timing = kid(root, "p:timing");
  if (!timing) return [];
  const out: Effect[] = [];
  // 트리거 (interactiveSeq) 효과는 omnidoc 이 다시 쓰지 못한다 — interactive 로 표시해 고치기 전에 묻는다
  const interactive = new Set<XNode>();
  for (const seq of findAll(timing, "p:seq")) if (kid(seq, "p:cTn")?.attrs.nodeType === "interactiveSeq") for (const c of findAll(seq, "p:cTn")) interactive.add(c);
  for (const ctn of findAll(timing, "p:cTn")) {
    const cls = ctn.attrs.presetClass as Effect["cls"] | undefined;
    if (!cls) continue;
    const spid = find(ctn, "p:spTgt")?.attrs.spid;
    if (!spid) continue;
    const durs = findAll(ctn, "p:cTn").map((c) => Number(c.attrs.dur)).filter((v) => Number.isFinite(v));
    const delay = Number(find(kid(ctn, "p:stCondLst"), "p:cond")?.attrs.delay ?? 0);
    const nt = ctn.attrs.nodeType;
    out.push({
      spid,
      cls,
      preset: Number(ctn.attrs.presetID ?? 1),
      sub: ctn.attrs.presetSubtype ? Number(ctn.attrs.presetSubtype) : undefined,
      trigger: nt === "withEffect" ? "with" : nt === "afterEffect" ? "after" : "click",
      dur: durs.length ? Math.max(...durs) : 500,
      delay: Number.isFinite(delay) ? delay : 0,
      ...(interactive.has(ctn) ? { interactive: true } : {}),
    });
  }
  return out;
}

/** 모든 글자 (찾기 · 개요) */
export function shapeText(s: Shape): string {
  return (s.text?.paras ?? []).map((p) => p.runs.map((r) => r.text).join("")).join("\n");
}

export { isNode };
