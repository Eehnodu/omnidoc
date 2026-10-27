import { describe, expect, it } from "vitest";
import { hwpEquationToMathML } from "../../../lib/hwpEquation";
import { mathmlToOmml } from "./equation";

describe("수식 → OMML", () => {
  it("분수 · 근호 · 첨자 · 괄호", () => {
    const omml = mathmlToOmml(hwpEquationToMathML("x = {-b +- sqrt {b^2 - 4ac}} over {2a}"));
    expect(omml).toContain("<m:f><m:num>");
    expect(omml).toContain("<m:rad>");
    expect(omml).toContain("<m:sSup>");
    expect(omml.startsWith("<m:oMathPara")).toBe(true);
  });
  it("합 · 적분은 n항 연산자로", () => {
    const omml = mathmlToOmml(hwpEquationToMathML("sum _{i=1} ^{n} {a_i}"));
    expect(omml).toContain('<m:chr m:val="∑"/>');
    expect(omml).toContain("<m:nary>");
  });
});
