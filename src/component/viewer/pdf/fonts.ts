/** 글꼴 이름 (Rust 쪽 SYSTEM_FONTS 와 같은 이름) → CSS 글꼴 · 글자 너비 재기 · 줄 나누기 */

const CSS: Record<string, string> = {
  "맑은 고딕": "'Malgun Gothic', '맑은 고딕'",
  굴림: "Gulim, 굴림",
  돋움: "Dotum, 돋움",
  바탕: "Batang, 바탕",
  궁서: "Gungsuh, 궁서",
  나눔고딕: "NanumGothic, 나눔고딕",
  나눔명조: "NanumMyeongjo, 나눔명조",
  "애플 고딕": "AppleGothic, 'Apple SD Gothic Neo'",
  "애플 명조": "AppleMyungjo",
};

export const DEFAULT_FONT = "맑은 고딕";

export function cssFont(name?: string): string {
  const n = name || DEFAULT_FONT;
  return `${CSS[n] ?? `'${n}'`}, 'Malgun Gothic', 'Apple SD Gothic Neo', sans-serif`;
}

let ctx: CanvasRenderingContext2D | null = null;

/** 글자 줄 너비 (pt) */
export function measure(text: string, size: number, font?: string, bold?: boolean): number {
  ctx ??= document.createElement("canvas").getContext("2d");
  if (!ctx) return text.length * size * 0.6;
  ctx.font = `${bold ? "700 " : ""}100px ${cssFont(font)}`;
  return (ctx.measureText(text).width * size) / 100;
}

/** 너비에 맞게 줄 나누기 (빈칸에서, 긴 낱말은 글자 단위) */
export function wrapText(text: string, width: number, size: number, font?: string, bold?: boolean): string[] {
  const out: string[] = [];
  for (const para of text.split("\n")) {
    let line = "";
    for (const word of para.split(/(?<= )/)) {
      const cand = line + word;
      if (measure(cand.trimEnd(), size, font, bold) <= width || !line) {
        if (!line && measure(word.trimEnd(), size, font, bold) > width) {
          for (const ch of word) {
            if (line && measure(line + ch, size, font, bold) > width) {
              out.push(line);
              line = "";
            }
            line += ch;
          }
          continue;
        }
        line = cand;
      } else {
        out.push(line.trimEnd());
        line = word;
      }
    }
    out.push(line.trimEnd());
  }
  return out;
}
