import { describe, expect, it } from "vitest";
import { formatNumberShape } from "./numberShape";

describe("formatNumberShape", () => {
  it("한글 번호 모양", () => {
    expect(formatNumberShape(3, "digit")).toBe("3");
    expect(formatNumberShape(3, "circledDigit")).toBe("③");
    expect(formatNumberShape(14, "romanUpper")).toBe("XIV");
    expect(formatNumberShape(4, "romanLower")).toBe("iv");
    expect(formatNumberShape(27, "latinUpper")).toBe("AA");
    expect(formatNumberShape(2, "hangul")).toBe("나");
    expect(formatNumberShape(1, "circledHangul")).toBe("㉮");
    expect(formatNumberShape(3, "hangulJamo")).toBe("ㄷ");
    expect(formatNumberShape(12, "hangulNumber")).toBe("십이");
    expect(formatNumberShape(21, "hanjaNumber")).toBe("二十一");
  });

  it("기호가 모자라면 숫자로", () => {
    expect(formatNumberShape(21, "circledDigit")).toBe("(21)");
  });
});
