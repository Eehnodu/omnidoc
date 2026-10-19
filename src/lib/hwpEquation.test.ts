import { describe, expect, it } from "vitest";
import { hwpEquationToMathML, splitWord } from "./hwpEquation";

/** <math> 껍데기를 벗긴 본문 */
const body = (script: string) => hwpEquationToMathML(script).replace(/^<math[^>]*>|<\/math>$/g, "");

describe("splitWord", () => {
  it("붙여 쓴 명령어를 앞에서부터 나눈다", () => {
    expect(splitWord("overa")).toEqual(["over", "a"]);
    expect(splitWord("rmbarCP")).toEqual(["rm", "bar", "CP"]);
    expect(splitWord("sintheta")).toEqual(["sin", "theta"]);
    expect(splitWord("sigmaRIGHT")).toEqual(["sigma", "RIGHT"]);
    expect(splitWord("LEQm")).toEqual(["LEQ", "m"]);
  });

  it("명령어로 시작하지 않으면 통째로 이름이다", () => {
    expect(splitWord("ABC")).toEqual(["ABC"]);
    expect(splitWord("dx")).toEqual(["dx"]);
    expect(splitWord("xbar")).toEqual(["xbar"]);
  });

  it("통째로 명령어면 나누지 않는다", () => {
    expect(splitWord("left")).toEqual(["left"]);
    expect(splitWord("cdots")).toEqual(["cdots"]);
    expect(splitWord("beta")).toEqual(["beta"]);
  });
});

describe("hwpEquationToMathML", () => {
  it("분수는 바로 앞 항과 바로 뒤 항을 묶는다", () => {
    expect(body("{a} over {b}")).toBe("<mfrac><mi>a</mi><mi>b</mi></mfrac>");
    expect(body("1 over 2 k")).toBe("<mrow><mfrac><mn>1</mn><mn>2</mn></mfrac><mi>k</mi></mrow>");
    // 첨자가 붙은 항째로
    expect(body("x^2 overa ^2")).toBe("<mfrac><msup><mi>x</mi><mn>2</mn></msup><msup><mi>a</mi><mn>2</mn></msup></mfrac>");
  });

  it("제곱근 · 거듭제곱근", () => {
    expect(body("sqrt {x}")).toBe("<msqrt><mi>x</mi></msqrt>");
    expect(body("root5")).toBe("<msqrt><mn>5</mn></msqrt>");
    expect(body("root {3} of {x}")).toBe("<mroot><mi>x</mi><mn>3</mn></mroot>");
  });

  it("큰 연산자는 첨자를 위아래에, 적분은 오른쪽에 단다", () => {
    expect(body("sum _{k=1} ^{n}")).toBe(
      '<munderover><mo largeop="true" movablelimits="false">∑</mo><mrow><mi>k</mi><mo>=</mo><mn>1</mn></mrow><mi>n</mi></munderover>',
    );
    expect(body("int _{0} ^{1}")).toBe('<msubsup><mo largeop="true" movablelimits="false">∫</mo><mn>0</mn><mn>1</mn></msubsup>');
    expect(body("lim _{x->0}")).toContain('<munder><mi mathvariant="normal">lim</mi><mrow><mi>x</mi><mo>→</mo><mn>0</mn></mrow></munder>');
  });

  it("LEFT · RIGHT 괄호는 늘어나고, 그냥 괄호는 늘어나지 않는다", () => {
    const fenced = body("LEFT ( {1} over {2} RIGHT )");
    expect(fenced).toMatch(/^<mrow><mo fence="true" stretchy="true"[^>]*>\(<\/mo><mfrac>.*<\/mfrac><mo fence="true"[^>]*>\)<\/mo><\/mrow>$/);
    expect(body("f(x)")).toBe('<mrow><mi>f</mi><mo stretchy="false">(</mo><mi>x</mi><mo stretchy="false">)</mo></mrow>');
    // LEFT { 의 { 는 묶음이 아니라 괄호
    expect(body("LEFT { x RIGHT }")).toContain(">{</mo><mi>x</mi><mo");
  });

  it("기호 · 그리스 문자 · 대소문자", () => {
    expect(body("a TIMES b")).toBe("<mrow><mi>a</mi><mo>×</mo><mi>b</mi></mrow>");
    expect(body("a times b le c")).toBe("<mrow><mi>a</mi><mo>×</mo><mi>b</mi><mo>≤</mo><mi>c</mi></mrow>");
    expect(body("GE0")).toBe("<mrow><mo>≥</mo><mn>0</mn></mrow>");
    expect(body("pi")).toBe("<mi>π</mi>");
    expect(body("PI")).toBe("<mi>Π</mi>");
    expect(body("rarrow")).toBe("<mo>→</mo>");
    expect(body("RARROW")).toBe("<mo>⇒</mo>");
    expect(body("a != b")).toBe("<mrow><mi>a</mi><mo>≠</mo><mi>b</mi></mrow>");
    expect(body("a not= b")).toBe("<mrow><mi>a</mi><mo>≠</mo><mi>b</mi></mrow>");
  });

  it("rm · it 은 묶음이 끝날 때까지 글꼴을 바꾼다", () => {
    expect(body("rm AB it c")).toBe('<mrow><mrow><mi mathvariant="normal">A</mi><mi mathvariant="normal">B</mi></mrow><mi>c</mi></mrow>');
    expect(body("{rm P} Q")).toBe('<mrow><mi mathvariant="normal">P</mi><mi>Q</mi></mrow>');
    expect(body("sin x")).toBe('<mrow><mrow><mi mathvariant="normal">sin</mi><mspace width="0.17em"/></mrow><mi>x</mi></mrow>');
  });

  it("선분 · 벡터 장식", () => {
    expect(body("bar{AB}")).toBe('<mrow class="eq-overline"><mrow><mi>A</mi><mi>B</mi></mrow></mrow>');
    expect(body("vec a")).toBe('<mover accent="true"><mi>a</mi><mo stretchy="true">→</mo></mover>');
  });

  it("cases · matrix · pile 은 표로 그린다", () => {
    const cases = body("cases{x & (x>0) # -x & (x<0)}");
    expect(cases).toMatch(/^<mrow><mo stretchy="true">\{<\/mo><mtable>(<mtr>(<mtd[^>]*>.*?<\/mtd>){2}<\/mtr>){2}<\/mtable><\/mrow>$/);
    expect(body("pmatrix{1&0#0&1}")).toBe(
      '<mrow><mo stretchy="true">(</mo><mtable><mtr><mtd><mn>1</mn></mtd><mtd><mn>0</mn></mtd></mtr><mtr><mtd><mn>0</mn></mtd><mtd><mn>1</mn></mtd></mtr></mtable><mo stretchy="true">)</mo></mrow>',
    );
  });

  it("공백 기호 · 따옴표 글 · 한글 · 특수 문자를 안전하게 옮긴다", () => {
    expect(body("a`b~c")).toBe('<mrow><mi>a</mi><mspace width="0.125em"/><mi>b</mi><mspace width="0.4em"/><mi>c</mi></mrow>');
    expect(body('"}"')).toBe("<mtext>}</mtext>");
    expect(body("n이 홀수")).toBe("<mrow><mi>n</mi><mtext>이</mtext><mtext>홀수</mtext></mrow>");
    expect(body("a<b")).toBe("<mrow><mi>a</mi><mo>&lt;</mo><mi>b</mi></mrow>");
  });

  it("짝이 안 맞는 묶음 · 빈 수식도 그린다", () => {
    expect(body("")).toBe("<mrow></mrow>");
    expect(body("a}b")).toBe("<mrow><mi>a</mi><mi>b</mi></mrow>");
    expect(body("{a")).toBe("<mi>a</mi>");
    expect(body("LEFT ( x")).toContain("<mi>x</mi>");
  });
});
