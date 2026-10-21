import { describe, expect, it } from "vitest";
import { evaluate, EvalHost, Scalar, Unsupported } from "./eval";
import { parse } from "./parse";
import { adjustFormula, moveFormula, renameInFormula } from "./shift";

/** 시트 이름 → 셀 값/수식 표 ("A1" → 값, 문자열이 "="로 시작하면 수식) */
function host(sheets: Record<string, Record<string, Scalar | string>>, names: Record<string, string> = {}): { h: EvalHost; calc: (f: string, sheet?: string) => Scalar } {
  const order = Object.keys(sheets);
  const parseRef = (r: string) => {
    const m = /^([A-Z]+)(\d+)$/.exec(r)!;
    let c = 0;
    for (const ch of m[1]) c = c * 26 + ch.charCodeAt(0) - 64;
    return [Number(m[2]) - 1, c - 1];
  };
  const cells = order.map((name) => {
    const map = new Map<string, Scalar | string>();
    for (const [k, v] of Object.entries(sheets[name])) {
      const [r, c] = parseRef(k);
      map.set(`${r}:${c}`, v);
    }
    return map;
  });
  const h: EvalHost = {
    sheetIndex: (name) => order.findIndex((n) => n.toLowerCase() === name.toLowerCase()),
    cell(sheet, r, c) {
      const v = cells[sheet]?.get(`${r}:${c}`);
      if (typeof v === "string" && v.startsWith("=")) return evaluate(v.slice(1), h, sheet, r, c);
      return v === undefined ? null : (v as Scalar);
    },
    extent: (sheet) => {
      let rows = 0;
      let cols = 0;
      for (const k of cells[sheet].keys()) {
        const [r, c] = k.split(":").map(Number);
        rows = Math.max(rows, r + 1);
        cols = Math.max(cols, c + 1);
      }
      return { rows, cols };
    },
    name: (n) => (names[n] ? parse(names[n]) : null),
    date1904: false,
    now: () => 46316.5,
  };
  return { h, calc: (f, sheet) => evaluate(f, h, sheet ? order.indexOf(sheet) : 0, 50, 50) };
}

describe("수식 계산", () => {
  const { calc } = host(
    {
      판매: {
        A1: "지역",
        B1: "수량",
        C1: "단가",
        A2: "서울",
        B2: 10,
        C2: 1000,
        A3: "부산",
        B3: 20,
        C3: 500,
        A4: "서울",
        B4: 5,
        C4: 2000,
        D2: "=B2*C2",
        D3: "=B3*C3",
        D4: "=B4*C4",
        E1: "=SUM(D2:D4)",
      },
      "My Sheet": { A1: 7, B1: "=판매!E1+A1" },
    },
    { 합계: "판매!$E$1" },
  );

  it("사칙 · 우선순위 · 글 잇기 · 비교", () => {
    expect(calc("1+2*3")).toBe(7);
    expect(calc("-2^2")).toBe(4);
    expect(calc("2^3^2")).toBe(64);
    expect(calc("(1+2)*3")).toBe(9);
    expect(calc('"a"&1&TRUE')).toBe("a1TRUE");
    expect(calc("1/0")).toEqual({ e: "#DIV/0!" });
    expect(calc('"abc"="ABC"')).toBe(true);
    expect(calc("10%")).toBe(0.1);
    expect(calc('1+"2"')).toBe(3);
    expect(calc('1+"x"')).toEqual({ e: "#VALUE!" });
  });

  it("참조 · 시트 · 이름", () => {
    expect(calc("E1")).toBe(30000);
    expect(calc("'My Sheet'!B1")).toBe(30007);
    expect(calc("합계*2")).toBe(60000);
    expect(calc("SUM(B:B)")).toBe(35);
    expect(calc("SUM(B2:C2,1)")).toBe(1011);
  });

  it("조건 · 찾기", () => {
    expect(calc('SUMIF(A2:A4,"서울",D2:D4)')).toBe(20000);
    expect(calc('COUNTIF(B2:B4,">=10")')).toBe(2);
    expect(calc('SUMIFS(B2:B4,A2:A4,"서울",C2:C4,">1000")')).toBe(5);
    expect(calc('AVERAGEIF(A2:A4,"서*",B2:B4)')).toBe(7.5);
    expect(calc('VLOOKUP("부산",A2:C4,3,FALSE)')).toBe(500);
    expect(calc("INDEX(A2:A4,MATCH(MAX(B2:B4),B2:B4,0))")).toBe("부산");
    expect(calc('IFERROR(VLOOKUP("대구",A2:C4,2,0),"없음")')).toBe("없음");
    expect(calc('XLOOKUP("서울",A2:A4,B2:B4)')).toBe(10);
    expect(calc('IF(E1>10000,"달성","미달")')).toBe("달성");
  });

  it("수학 · 글 · 날짜 함수", () => {
    expect(calc("ROUND(2.675,2)")).toBe(2.68);
    expect(calc("ROUNDDOWN(-2.5,0)")).toBe(-2);
    expect(calc("ROUND(AVERAGE(B2:B4),1)")).toBe(11.7);
    expect(calc("MOD(-7,3)")).toBe(2);
    expect(calc('CONCATENATE(LEFT("가나다",2),"-",LEN("abc"))&UPPER("x")')).toBe("가나-3X");
    expect(calc('SUBSTITUTE("a-b-c","-","+")')).toBe("a+b+c");
    expect(calc('TEXT(1234.5,"#,##0.0")')).toBe("1,234.5");
    expect(calc("DATE(2026,2,4)")).toBe(46057);
    expect(calc("YEAR(46057)")).toBe(2026);
    expect(calc("MONTH(DATE(2026,13,1))")).toBe(1);
    expect(calc("EOMONTH(DATE(2026,2,4),0)")).toBe(46081);
    expect(calc('DATEDIF(DATE(2020,1,15),DATE(2026,2,4),"Y")')).toBe(6);
    expect(calc("TODAY()")).toBe(46316);
    expect(calc("SUMPRODUCT(B2:B4,C2:C4)")).toBe(30000);
    expect(calc("COUNTA(A1:A4)")).toBe(4);
    expect(calc("ISBLANK(Z99)")).toBe(true);
  });

  it("모르는 함수는 Unsupported", () => {
    expect(() => calc("GETPIVOTDATA(\"a\",A1)")).toThrow(Unsupported);
    expect(() => calc("WEIRDFUNC(1)")).toThrow(Unsupported);
  });
});

describe("수식 참조 고치기", () => {
  it("복사하면 상대 참조만 옮긴다", () => {
    expect(moveFormula("D2*E2", 1, 0)).toBe("D3*E3");
    expect(moveFormula("SUM($A$1:B2)+'My Sheet'!C3", 2, 1)).toBe("SUM($A$1:C4)+'My Sheet'!D5");
    expect(moveFormula("A1+B1", -1, 0)).toBe("#REF!+#REF!");
    expect(moveFormula('"A1"&A1', 1, 1)).toBe('"A1"&B2');
  });

  it("행 넣기 · 지우기", () => {
    const ins = { sheet: "S", rows: true, at: 2, count: 2 };
    expect(adjustFormula("SUM(A1:A5)+A2+A3", "S", ins)).toBe("SUM(A1:A7)+A2+A5");
    expect(adjustFormula("Other!A3+A3", "S", ins)).toBe("Other!A3+A5");
    const del = { sheet: "S", rows: true, at: 1, count: -2 };
    expect(adjustFormula("SUM(A1:A5)+A2+A4", "S", del)).toBe("SUM(A1:A3)+#REF!+A2");
    expect(adjustFormula("SUM(B2:B3)", "S", del)).toBe("SUM(#REF!)");
    expect(adjustFormula("C1+D1", "S", { sheet: "S", rows: false, at: 2, count: 1 })).toBe("D1+E1");
  });

  it("시트 이름 바꾸기", () => {
    expect(renameInFormula("판매!A1+'판매'!B2+A3", "판매", "매출 2026")).toBe("'매출 2026'!A1+'매출 2026'!B2+A3");
  });
});
