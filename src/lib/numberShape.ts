import { NumberFormat } from "../types/flow";

const HANGUL = "가나다라마바사아자차카타파하";
const JAMO = "ㄱㄴㄷㄹㅁㅂㅅㅇㅈㅊㅋㅌㅍㅎ";
const DIGIT_HANGUL = ["", "일", "이", "삼", "사", "오", "육", "칠", "팔", "구"];
const DIGIT_HANJA = ["", "一", "二", "三", "四", "五", "六", "七", "八", "九"];

function roman(n: number): string {
  const table: [number, string][] = [
    [1000, "M"], [900, "CM"], [500, "D"], [400, "CD"], [100, "C"], [90, "XC"],
    [50, "L"], [40, "XL"], [10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"],
  ];
  let out = "";
  for (const [v, s] of table) {
    while (n >= v) {
      out += s;
      n -= v;
    }
  }
  return out;
}

/** 1 → A, 26 → Z, 27 → AA (한글처럼 같은 글자를 겹쳐 쓴다) */
function latin(n: number, base: number): string {
  const ch = String.fromCharCode(base + ((n - 1) % 26));
  return ch.repeat(Math.floor((n - 1) / 26) + 1);
}

/** 숫자를 한자어 수사로: 12 → 십이 */
function sinoKorean(n: number, digits: string[], ten: string, hundred: string): string {
  if (n >= 1000 || n <= 0) return String(n);
  const h = Math.floor(n / 100);
  const t = Math.floor((n % 100) / 10);
  const o = n % 10;
  return (
    (h ? (h > 1 ? digits[h] : "") + hundred : "") +
    (t ? (t > 1 ? digits[t] : "") + ten : "") +
    digits[o]
  );
}

/** 한글 번호 모양대로 숫자를 쓴다. 기호가 모자라면 아라비아 숫자로. */
export function formatNumberShape(n: number, format: NumberFormat): string {
  if (n <= 0) return String(n);
  const circled = (base: number, max: number) => (n <= max ? String.fromCharCode(base + n - 1) : `(${n})`);
  switch (format) {
    case "circledDigit":
      return circled(0x2460, 20);
    case "romanUpper":
      return roman(n);
    case "romanLower":
      return roman(n).toLowerCase();
    case "latinUpper":
      return latin(n, 65);
    case "latinLower":
      return latin(n, 97);
    case "circledLatinUpper":
      return circled(0x24b6, 26);
    case "circledLatinLower":
      return circled(0x24d0, 26);
    case "hangul":
      return HANGUL[(n - 1) % HANGUL.length];
    case "circledHangul":
      return circled(0x326e, 14);
    case "hangulJamo":
      return JAMO[(n - 1) % JAMO.length];
    case "circledHangulJamo":
      return circled(0x3260, 14);
    case "hangulNumber":
      return sinoKorean(n, DIGIT_HANGUL, "십", "백");
    case "hanjaNumber":
      return sinoKorean(n, DIGIT_HANJA, "十", "百");
    case "circledHanjaNumber":
      return circled(0x3280, 10);
    case "digitZero":
      return String(n).padStart(2, "0");
    default:
      return String(n);
  }
}
