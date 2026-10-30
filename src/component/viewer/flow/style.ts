import { CSSProperties } from "react";
import { Border, BorderFill, CharStyle, ParaStyle } from "../../../types/flow";

/** HWPUNIT(1/7200 인치) → 96DPI 픽셀 */
export const px = (hwpunit: number) => hwpunit / 75;

const PT_TO_PX = 96 / 72;

// 한컴 글꼴(함초롬 등)이 없는 PC가 대부분이라 계열별로 비슷한 시스템 글꼴을 뒤에 붙인다.
// 옛한글(아래아 등)은 바탕이 조합하지 못해 맑은 고딕을 뒤에 붙여 그 글자만 대신 그리게 한다
// 문자표 기호(사용자 정의 영역 U+F020~F0FF, 대개 워드에서 온 Wingdings · Symbol 글자)는 어느 글꼴에도 없어
// 네모로 나오므로 그 글자에만 기호 글꼴을 쓴다 (flow.css 의 unicode-range 글꼴: Wingdings 가 있는 macOS 에서
// 영문 · 숫자 · 문장 부호까지 기호로 그리지 않게). macOS 에는 맑은 고딕 · 바탕이 없어 Apple 글꼴을 앞에 둔다.
const SYMBOL_FALLBACK = '"OD Wingdings", "OD Symbol"';
const SERIF_FALLBACK = `"Batang", "바탕", "Noto Serif KR", "AppleMyungjo", "Malgun Gothic", "Apple SD Gothic Neo", ${SYMBOL_FALLBACK}, serif`;
const SANS_FALLBACK = `"Malgun Gothic", "맑은 고딕", "Apple SD Gothic Neo", "Pretendard Variable", ${SYMBOL_FALLBACK}, sans-serif`;

/**
 * 글자 모양 CSS. squeeze: 이 글자가 놓인 문단을 가로로 줄여 그린 장평(%, FlowParagraph).
 * 그와 다른 장평은 글자 폭을 바꿀 수 없어 자간으로 어림한다 (한글 글자 폭 ≈ 0.9em).
 */
export function charCss(s: CharStyle | undefined, squeeze = 100): CSSProperties {
  if (!s) return {};
  const decorations = [(s.underline || s.revision) && "underline", s.strike && "line-through"].filter(Boolean);
  const scripted = s.superscript || s.subscript;
  const ratio = s.ratio ?? 100;
  const spacing = s.letterSpacing / 100 + (ratio !== squeeze ? (ratio / squeeze - 1) * 0.9 : 0);
  const shadows = [
    s.textShadow && `${s.textShadow.x / 100}em ${s.textShadow.y / 100}em 0 ${s.textShadow.color}`,
    s.emboss && "-0.04em -0.04em 0 #FFFFFF, 0.04em 0.04em 0 #707070",
    s.engrave && "0.04em 0.04em 0 #FFFFFF, -0.04em -0.04em 0 #707070",
  ].filter(Boolean);
  return {
    fontFamily: [...s.fonts.map((f) => `"${f}"`), s.serif ? SERIF_FALLBACK : SANS_FALLBACK].join(", "),
    fontSize: `${s.size * PT_TO_PX * (scripted ? 0.7 : 1)}px`,
    color: s.color,
    backgroundColor: s.shade ?? undefined,
    fontWeight: s.bold ? 700 : undefined,
    fontStyle: s.italic ? "italic" : undefined,
    textDecoration: decorations.length ? decorations.join(" ") : undefined,
    ...(s.underline && s.underlineStyle ? (s.underlineStyle === "thick" ? { textDecorationThickness: "0.12em" } : { textDecorationStyle: s.underlineStyle }) : {}),
    textDecorationColor: s.underline ? s.underlineColor : undefined,
    ...(s.emphasis ? { textEmphasis: EMPHASIS[s.emphasis], textEmphasisPosition: s.emphasis === "under-dot" ? "under right" : "over right" } : {}),
    verticalAlign: s.superscript ? "super" : s.subscript ? "sub" : undefined,
    letterSpacing: spacing ? `${spacing.toFixed(4)}em` : undefined,
    textShadow: shadows.length ? shadows.join(", ") : undefined,
    textTransform: s.caps ? "uppercase" : undefined,
    fontVariant: s.smallCaps ? "small-caps" : undefined,
    // 외곽선: 속이 빈 글자
    ...(s.outline ? { WebkitTextStroke: `0.03em ${s.color}`, color: "transparent" } : {}),
    ...(s.emboss || s.engrave ? { color: "#C0C0C0" } : {}),
    // 변경 내용 추적으로 넣은 글 · 메모가 달린 글 (보기 표시)
    ...(s.revision ? { color: REVISION_COLOR } : {}),
    ...(s.comment && !s.shade ? { backgroundColor: COMMENT_BACKGROUND } : {}),
  };
}

/** 변경 내용 표시 색: 넣은 글(밑줄) · 지운 글(취소선) */
export const REVISION_COLOR = "#1565C0";
export const DELETION_COLOR = "#C62828";
const COMMENT_BACKGROUND = "#FCEBB0";

const EMPHASIS: Record<NonNullable<CharStyle["emphasis"]>, string> = {
  dot: "filled dot",
  circle: "open circle",
  sesame: "filled sesame",
  "under-dot": "filled dot",
};

/** char: 문단의 글자 모양 (배수 줄 간격은 그 글꼴의 기본 줄 높이를 잰다) */
export function paraCss(p: ParaStyle | undefined, char?: CharStyle): CSSProperties {
  if (!p) return {};
  const hanging = p.indent < 0 ? -p.indent : 0;
  return {
    textAlign: p.align === "distribute" ? "justify" : p.align,
    textAlignLast: p.align === "distribute" ? "justify" : undefined,
    // 내어쓰기(-)는 왼쪽 여백을 그만큼 늘리고 첫 줄만 당긴다
    paddingLeft: px(p.left + hanging),
    paddingRight: px(p.right),
    textIndent: px(p.indent),
    marginTop: px(p.before),
    marginBottom: px(p.after),
    lineHeight: lineHeight(p.lineSpacing, char),
  };
}

// 글꼴마다 기본(normal) 줄 높이 / 글자 크기. Word "배수" 줄 간격은 이 높이의 배수다.
const normalFactors = new Map<string, number>();

function normalFactor(char: CharStyle | undefined): number {
  const family = char ? String(charCss(char).fontFamily ?? "") : "";
  const cached = normalFactors.get(family);
  if (cached) return cached;
  let factor = 1.2;
  if (typeof document !== "undefined" && document.body) {
    const probe = document.createElement("span");
    probe.textContent = "가Ag";
    probe.style.cssText = `position:absolute;visibility:hidden;white-space:nowrap;font-size:100px;line-height:normal;font-family:${family}`;
    document.body.appendChild(probe);
    const h = probe.getBoundingClientRect().height;
    probe.remove();
    if (h > 0) factor = h / 100;
  }
  normalFactors.set(family, factor);
  return factor;
}

function lineHeight(ls: ParaStyle["lineSpacing"], char?: CharStyle): string | number {
  switch (ls.kind) {
    case "multiple":
      return (normalFactor(char) * ls.value) / 100;
    case "percent":
      return ls.value / 100;
    case "fixed":
    case "atLeast":
      return `${px(ls.value)}px`;
    case "betweenLines":
      return `calc(1.2em + ${px(ls.value)}px)`;
  }
}

export function borderCss(b: Border | null): string | undefined {
  if (!b) return undefined;
  // 한글의 0.1mm 선도 화면에서 보이도록 최소 1px. 이중선은 3px은 돼야 두 줄로 보인다.
  const width = Math.max(b.style === "double" ? 3 : 1, (b.width * 96) / 25.4);
  return `${width.toFixed(2)}px ${b.style} ${b.color}`;
}

export function borderFillCss(bf: BorderFill | undefined): CSSProperties {
  if (!bf) return {};
  // 대각선은 칸 크기에 맞춰 늘어나는 그러데이션 한 줄로 긋는다.
  // "to bottom right"의 50% 선이 왼쪽 아래 ~ 오른쪽 위 모서리를 지난다(/).
  const lines = [
    bf.slash && diagonalCss("to bottom right", bf.slash),
    bf.backSlash && diagonalCss("to top right", bf.backSlash),
  ].filter(Boolean);
  return {
    borderLeft: borderCss(bf.left),
    borderRight: borderCss(bf.right),
    borderTop: borderCss(bf.top),
    borderBottom: borderCss(bf.bottom),
    backgroundColor: bf.background ?? undefined,
    backgroundImage: lines.length ? lines.join(", ") : undefined,
  };
}

function diagonalCss(direction: string, b: Border): string {
  const half = Math.max(1, (b.width * 96) / 25.4) / 2;
  return `linear-gradient(${direction}, transparent calc(50% - ${half}px), ${b.color} calc(50% - ${half}px), ${b.color} calc(50% + ${half}px), transparent calc(50% + ${half}px))`;
}
