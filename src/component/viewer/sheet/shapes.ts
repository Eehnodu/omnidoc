/** 도형: 미리 정한 모양(prstGeom) → SVG 경로, 삽입 목록, 기본 모양 */
import { ShapeSpec, SheetPicture, Workbook } from "../../../types/sheet";

type PathFn = (w: number, h: number) => string;

const poly = (pts: [number, number][]) => `M${pts.map(([x, y]) => `${x} ${y}`).join("L")}Z`;
const star = (n: number, inner: number): PathFn => (w, h) => {
  const pts: [number, number][] = [];
  for (let i = 0; i < n * 2; i++) {
    const a = (Math.PI * i) / n - Math.PI / 2;
    const r = i % 2 ? inner : 1;
    pts.push([w / 2 + (w / 2) * r * Math.cos(a), h / 2 + (h / 2) * r * Math.sin(a)]);
  }
  return poly(pts);
};
const regular = (n: number, rot = -Math.PI / 2): PathFn => (w, h) => poly(Array.from({ length: n }, (_, i) => [w / 2 + (w / 2) * Math.cos(rot + (2 * Math.PI * i) / n), h / 2 + (h / 2) * Math.sin(rot + (2 * Math.PI * i) / n)] as [number, number]));
const arrow = (dir: "r" | "l" | "u" | "d"): PathFn => (w, h) => {
  // 오른쪽 화살표를 돌려 만든다
  const horiz = dir === "r" || dir === "l";
  const L = horiz ? w : h;
  const T = horiz ? h : w;
  const head = Math.min(L * 0.5, T * 0.5);
  const pts: [number, number][] = [
    [0, T * 0.25],
    [L - head, T * 0.25],
    [L - head, 0],
    [L, T / 2],
    [L - head, T],
    [L - head, T * 0.75],
    [0, T * 0.75],
  ];
  const map = ([x, y]: [number, number]): [number, number] => (dir === "r" ? [x, y] : dir === "l" ? [w - x, y] : dir === "d" ? [y, x] : [y, h - x]);
  return poly(pts.map(map));
};

export const SHAPE_PATHS: Record<string, PathFn> = {
  rect: (w, h) => `M0 0H${w}V${h}H0Z`,
  roundRect: (w, h) => {
    const r = Math.min(w, h) * 0.1667;
    return `M${r} 0H${w - r}A${r} ${r} 0 0 1 ${w} ${r}V${h - r}A${r} ${r} 0 0 1 ${w - r} ${h}H${r}A${r} ${r} 0 0 1 0 ${h - r}V${r}A${r} ${r} 0 0 1 ${r} 0Z`;
  },
  snip1Rect: (w, h) => {
    const r = Math.min(w, h) * 0.1667;
    return poly([[0, 0], [w - r, 0], [w, r], [w, h], [0, h]]);
  },
  ellipse: (w, h) => `M0 ${h / 2}A${w / 2} ${h / 2} 0 1 0 ${w} ${h / 2}A${w / 2} ${h / 2} 0 1 0 0 ${h / 2}Z`,
  triangle: (w, h) => poly([[w / 2, 0], [w, h], [0, h]]),
  rtTriangle: (w, h) => poly([[0, 0], [w, h], [0, h]]),
  diamond: (w, h) => poly([[w / 2, 0], [w, h / 2], [w / 2, h], [0, h / 2]]),
  parallelogram: (w, h) => poly([[w * 0.25, 0], [w, 0], [w * 0.75, h], [0, h]]),
  trapezoid: (w, h) => poly([[w * 0.25, 0], [w * 0.75, 0], [w, h], [0, h]]),
  pentagon: regular(5),
  hexagon: (w, h) => poly([[w * 0.25, 0], [w * 0.75, 0], [w, h / 2], [w * 0.75, h], [w * 0.25, h], [0, h / 2]]),
  octagon: (w, h) => {
    const a = Math.min(w, h) * 0.29;
    return poly([[a, 0], [w - a, 0], [w, a], [w, h - a], [w - a, h], [a, h], [0, h - a], [0, a]]);
  },
  plus: (w, h) => poly([[w * 0.25, 0], [w * 0.75, 0], [w * 0.75, h * 0.25], [w, h * 0.25], [w, h * 0.75], [w * 0.75, h * 0.75], [w * 0.75, h], [w * 0.25, h], [w * 0.25, h * 0.75], [0, h * 0.75], [0, h * 0.25], [w * 0.25, h * 0.25]]),
  homePlate: (w, h) => poly([[0, 0], [w * 0.8, 0], [w, h / 2], [w * 0.8, h], [0, h]]),
  chevron: (w, h) => poly([[0, 0], [w * 0.75, 0], [w, h / 2], [w * 0.75, h], [0, h], [w * 0.25, h / 2]]),
  rightArrow: arrow("r"),
  leftArrow: arrow("l"),
  upArrow: arrow("u"),
  downArrow: arrow("d"),
  leftRightArrow: (w, h) => poly([[0, h / 2], [h / 2, 0], [h / 2, h * 0.25], [w - h / 2, h * 0.25], [w - h / 2, 0], [w, h / 2], [w - h / 2, h], [w - h / 2, h * 0.75], [h / 2, h * 0.75], [h / 2, h]]),
  star5: star(5, 0.38),
  star4: star(4, 0.38),
  star6: star(6, 0.5),
  star8: star(8, 0.6),
  heart: (w, h) => `M${w / 2} ${h}C${w * 0.1} ${h * 0.7} 0 ${h * 0.45} 0 ${h * 0.28}C0 ${h * 0.08} ${w * 0.18} 0 ${w * 0.3} 0C${w * 0.42} 0 ${w / 2} ${h * 0.12} ${w / 2} ${h * 0.2}C${w / 2} ${h * 0.12} ${w * 0.58} 0 ${w * 0.7} 0C${w * 0.82} 0 ${w} ${h * 0.08} ${w} ${h * 0.28}C${w} ${h * 0.45} ${w * 0.9} ${h * 0.7} ${w / 2} ${h}Z`,
  lightningBolt: (w, h) => poly([[w * 0.38, 0], [w * 0.62, h * 0.33], [w * 0.5, h * 0.38], [w * 0.8, h * 0.68], [w * 0.68, h * 0.72], [w, h], [w * 0.3, h * 0.78], [w * 0.44, h * 0.73], [w * 0.12, h * 0.48], [w * 0.28, h * 0.42], [0, h * 0.16]]),
  can: (w, h) => {
    const ry = h * 0.1;
    return `M0 ${ry}A${w / 2} ${ry} 0 0 1 ${w} ${ry}V${h - ry}A${w / 2} ${ry} 0 0 1 0 ${h - ry}Z M0 ${ry}A${w / 2} ${ry} 0 0 0 ${w} ${ry}`;
  },
  cube: (w, h) => {
    const d = Math.min(w, h) * 0.25;
    return `M0 ${d}L${d} 0H${w}V${h - d}L${w - d} ${h}H0Z M0 ${d}H${w - d}V${h} M${w - d} ${d}L${w} 0`;
  },
  wedgeRectCallout: (w, h) => poly([[0, 0], [w, 0], [w, h * 0.75], [w * 0.42, h * 0.75], [w * 0.2, h], [w * 0.25, h * 0.75], [0, h * 0.75]]),
  wedgeEllipseCallout: (w, h) => `M${w * 0.2} ${h}L${w * 0.3} ${h * 0.68}A${w / 2} ${h * 0.37} 0 1 1 ${w * 0.42} ${h * 0.74}Z`,
  flowChartProcess: (w, h) => `M0 0H${w}V${h}H0Z`,
  flowChartDecision: (w, h) => poly([[w / 2, 0], [w, h / 2], [w / 2, h], [0, h / 2]]),
  flowChartTerminator: (w, h) => {
    const r = h / 2;
    return `M${r} 0H${w - r}A${r} ${r} 0 0 1 ${w - r} ${h}H${r}A${r} ${r} 0 0 1 ${r} 0Z`;
  },
  flowChartDocument: (w, h) => `M0 0H${w}V${h * 0.83}C${w * 0.75} ${h * 0.7} ${w * 0.5} ${h * 1.05} ${w * 0.25} ${h}C${w * 0.15} ${h * 0.97} ${w * 0.05} ${h * 0.9} 0 ${h * 0.85}Z`,
  flowChartInputOutput: (w, h) => poly([[w * 0.2, 0], [w, 0], [w * 0.8, h], [0, h]]),
  flowChartConnector: (w, h) => `M0 ${h / 2}A${w / 2} ${h / 2} 0 1 0 ${w} ${h / 2}A${w / 2} ${h / 2} 0 1 0 0 ${h / 2}Z`,
  mathPlus: (w, h) => SHAPE_PATHS.plus(w, h),
  mathMinus: (w, h) => `M${w * 0.1} ${h * 0.38}H${w * 0.9}V${h * 0.62}H${w * 0.1}Z`,
  mathMultiply: (w, h) => {
    const t = Math.min(w, h) * 0.12;
    return poly([[t, 0], [w / 2, h / 2 - t], [w - t, 0], [w, t], [w / 2 + t, h / 2], [w, h - t], [w - t, h], [w / 2, h / 2 + t], [t, h], [0, h - t], [w / 2 - t, h / 2], [0, t]]);
  },
  mathEqual: (w, h) => `M${w * 0.1} ${h * 0.22}H${w * 0.9}V${h * 0.42}H${w * 0.1}Z M${w * 0.1} ${h * 0.58}H${w * 0.9}V${h * 0.78}H${w * 0.1}Z`,
  line: (w, h) => `M0 0L${w} ${h}`,
  straightConnector1: (w, h) => `M0 0L${w} ${h}`,
};

export const LINE_SHAPES = new Set(["line", "straightConnector1", "bentConnector3", "curvedConnector3"]);

export const shapePath = (prst: string, w: number, h: number) => (SHAPE_PATHS[prst] ?? SHAPE_PATHS.rect)(Math.max(1, w), Math.max(1, h));

/** 도형 삽입 목록 (Excel 갤러리처럼 묶음) */
export const SHAPE_GROUPS: { name: string; items: { prst: string; label: string }[] }[] = [
  { name: "선", items: [{ prst: "line", label: "선" }, { prst: "straightConnector1", label: "화살표" }] },
  {
    name: "사각형",
    items: [
      { prst: "rect", label: "사각형" },
      { prst: "roundRect", label: "둥근 사각형" },
      { prst: "snip1Rect", label: "한쪽 모서리가 잘린 사각형" },
    ],
  },
  {
    name: "기본 도형",
    items: [
      { prst: "ellipse", label: "타원" },
      { prst: "triangle", label: "이등변 삼각형" },
      { prst: "rtTriangle", label: "직각 삼각형" },
      { prst: "diamond", label: "다이아몬드" },
      { prst: "parallelogram", label: "평행 사변형" },
      { prst: "trapezoid", label: "사다리꼴" },
      { prst: "pentagon", label: "오각형" },
      { prst: "hexagon", label: "육각형" },
      { prst: "octagon", label: "팔각형" },
      { prst: "plus", label: "십자형" },
      { prst: "can", label: "원통형" },
      { prst: "cube", label: "정육면체" },
      { prst: "heart", label: "하트" },
      { prst: "lightningBolt", label: "번개" },
    ],
  },
  {
    name: "블록 화살표",
    items: [
      { prst: "rightArrow", label: "오른쪽 화살표" },
      { prst: "leftArrow", label: "왼쪽 화살표" },
      { prst: "upArrow", label: "위쪽 화살표" },
      { prst: "downArrow", label: "아래쪽 화살표" },
      { prst: "leftRightArrow", label: "왼쪽/오른쪽 화살표" },
      { prst: "homePlate", label: "오각형 화살표" },
      { prst: "chevron", label: "갈매기형 수장" },
    ],
  },
  {
    name: "수식 도형",
    items: [
      { prst: "mathPlus", label: "더하기 기호" },
      { prst: "mathMinus", label: "빼기 기호" },
      { prst: "mathMultiply", label: "곱하기 기호" },
      { prst: "mathEqual", label: "등호" },
    ],
  },
  {
    name: "순서도",
    items: [
      { prst: "flowChartProcess", label: "순서도: 처리" },
      { prst: "flowChartDecision", label: "순서도: 판단" },
      { prst: "flowChartTerminator", label: "순서도: 수행의 시작/종료" },
      { prst: "flowChartDocument", label: "순서도: 문서" },
      { prst: "flowChartInputOutput", label: "순서도: 데이터" },
      { prst: "flowChartConnector", label: "순서도: 연결자" },
    ],
  },
  {
    name: "별 및 현수막",
    items: [
      { prst: "star4", label: "포인트가 4개인 별" },
      { prst: "star5", label: "포인트가 5개인 별" },
      { prst: "star6", label: "포인트가 6개인 별" },
      { prst: "star8", label: "포인트가 8개인 별" },
    ],
  },
  {
    name: "설명선",
    items: [
      { prst: "wedgeRectCallout", label: "사각형 설명선" },
      { prst: "wedgeEllipseCallout", label: "타원형 설명선" },
    ],
  },
];

/** 새 도형 (Excel 기본: 강조 1 채우기 · 진한 테두리 · 흰 글) */
export function newShape(wb: Workbook, prst: string, at: { r: number; c: number }, textBox = false): SheetPicture {
  const accent = wb.theme?.[4] || "#4472C4";
  const darker = shade(accent, 0.75);
  const line = LINE_SHAPES.has(prst);
  const shape: ShapeSpec = textBox
    ? { prst: "rect", textBox: true, fill: "#FFFFFF", line: "#000000", lineWidth: 0.75, color: "#000000", align: "l", anchor: "t", fontSize: 11, edited: true }
    : line
      ? { prst, connector: true, line: accent, lineWidth: 1, tail: prst === "straightConnector1" ? "triangle" : undefined, edited: true }
      : { prst, fill: accent, line: darker, lineWidth: 1, color: "#FFFFFF", fontSize: 11, edited: true };
  const size: [number, number] = textBox ? [180, 60] : line ? [160, 0.01] : prst.startsWith("star") || prst === "ellipse" || prst === "heart" || prst === "octagon" || prst === "hexagon" ? [100, 100] : [140, 90];
  return { image: "", from: [at.c, 4, at.r, 4], size: line ? [160, 60] : size, shape };
}

function shade(hex: string, k: number): string {
  const n = parseInt(hex.replace("#", ""), 16);
  const r = Math.round(((n >> 16) & 255) * k);
  const g = Math.round(((n >> 8) & 255) * k);
  const b = Math.round((n & 255) * k);
  return `#${[r, g, b].map((x) => x.toString(16).padStart(2, "0")).join("").toUpperCase()}`;
}

/** 선 끝 모양 → SVG marker 경로 */
export const END_PATHS: Record<string, string> = {
  triangle: "M0,0 L10,5 L0,10 z",
  arrow: "M0,0 L10,5 L0,10",
  stealth: "M0,0 L10,5 L0,10 L3,5 z",
  oval: "M5,0 A5,5 0 1 1 5,10 A5,5 0 1 1 5,0 z",
  diamond: "M5,0 L10,5 L5,10 L0,5 z",
};

export const DASH: Record<string, string> = {
  dash: "6 4",
  sysDash: "3 2",
  dot: "1 3",
  sysDot: "1 2",
  dashDot: "6 3 1 3",
  lgDash: "10 4",
  lgDashDot: "10 4 1 4",
};

/** 도형 색 목록 (테마 색 + 표준 색) */
export const SHAPE_COLORS: { label: string; v: string }[] = [
  { label: "흰색", v: "#FFFFFF" },
  { label: "검정", v: "#000000" },
  { label: "회색", v: "#7F7F7F" },
  { label: "연한 회색", v: "#D9D9D9" },
  { label: "파랑", v: "#4472C4" },
  { label: "진한 파랑", v: "#1F4E79" },
  { label: "하늘색", v: "#5B9BD5" },
  { label: "주황", v: "#ED7D31" },
  { label: "금색", v: "#FFC000" },
  { label: "초록", v: "#70AD47" },
  { label: "빨강", v: "#C00000" },
  { label: "연한 빨강", v: "#FF0000" },
  { label: "노랑", v: "#FFFF00" },
  { label: "연두", v: "#92D050" },
  { label: "청록", v: "#00B0F0" },
  { label: "보라", v: "#7030A0" },
];
