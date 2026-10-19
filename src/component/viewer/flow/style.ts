import { CSSProperties } from "react";
import { Border, BorderFill, CharStyle, ParaStyle } from "../../../types/flow";

/** HWPUNIT(1/7200 인치) → 96DPI 픽셀 */
export const px = (hwpunit: number) => hwpunit / 75;

const PT_TO_PX = 96 / 72;

// 한컴 글꼴(함초롬 등)이 없는 PC가 대부분이라 계열별로 비슷한 시스템 글꼴을 뒤에 붙인다.
// 옛한글(아래아 등)은 바탕이 조합하지 못해 맑은 고딕을 뒤에 붙여 그 글자만 대신 그리게 한다
const SERIF_FALLBACK = '"Batang", "바탕", "Noto Serif KR", "Malgun Gothic", serif';
const SANS_FALLBACK = '"Malgun Gothic", "맑은 고딕", "Pretendard Variable", sans-serif';

export function charCss(s: CharStyle | undefined): CSSProperties {
  if (!s) return {};
  const decorations = [s.underline && "underline", s.strike && "line-through"].filter(Boolean);
  const scripted = s.superscript || s.subscript;
  return {
    fontFamily: [...s.fonts.map((f) => `"${f}"`), s.serif ? SERIF_FALLBACK : SANS_FALLBACK].join(", "),
    fontSize: `${s.size * PT_TO_PX * (scripted ? 0.7 : 1)}px`,
    color: s.color,
    backgroundColor: s.shade ?? undefined,
    fontWeight: s.bold ? 700 : undefined,
    fontStyle: s.italic ? "italic" : undefined,
    textDecoration: decorations.length ? decorations.join(" ") : undefined,
    verticalAlign: s.superscript ? "super" : s.subscript ? "sub" : undefined,
    letterSpacing: s.letterSpacing ? `${s.letterSpacing / 100}em` : undefined,
  };
}

export function paraCss(p: ParaStyle | undefined): CSSProperties {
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
    lineHeight: lineHeight(p.lineSpacing),
  };
}

function lineHeight(ls: ParaStyle["lineSpacing"]): string | number {
  switch (ls.kind) {
    case "percent":
      return ls.value / 100;
    case "fixed":
    case "atLeast":
      return `${px(ls.value)}px`;
    case "betweenLines":
      return `calc(1.2em + ${px(ls.value)}px)`;
  }
}

function borderCss(b: Border | null): string | undefined {
  if (!b) return undefined;
  // 한글의 0.1mm 선도 화면에서 보이도록 최소 1px. 이중선은 3px은 돼야 두 줄로 보인다.
  const width = Math.max(b.style === "double" ? 3 : 1, (b.width * 96) / 25.4);
  return `${width.toFixed(2)}px ${b.style} ${b.color}`;
}

export function borderFillCss(bf: BorderFill | undefined): CSSProperties {
  if (!bf) return {};
  return {
    borderLeft: borderCss(bf.left),
    borderRight: borderCss(bf.right),
    borderTop: borderCss(bf.top),
    borderBottom: borderCss(bf.bottom),
    backgroundColor: bf.background ?? undefined,
  };
}
