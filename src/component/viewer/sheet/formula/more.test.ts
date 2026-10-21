import { describe, expect, it } from "vitest";
import { Sheet, Workbook } from "../../../../types/sheet";
import { Calc, getCell, setInput } from "../model";

function book(): Workbook {
  const sheet: Sheet = { name: "S", part: "", sheetId: 1, rows: [], cols: [], defaultColWidth: 8.43, defaultRowHeight: 15, merges: [], showGrid: true };
  return { sheets: [sheet], styles: [{ font: { name: "맑은 고딕", size: 11 }, indent: 0, rotation: 0, numFmt: "General" }], originalStyles: 1, active: 0, defaultFont: { name: "맑은 고딕", size: 11 }, images: {} };
}

/** A1:A6 = 3, 1, 4, 1, 5, 9 · B1:B6 = 2, 7, 1, 8, 2, 8 */
function data(): Workbook {
  let wb = book();
  [3, 1, 4, 1, 5, 9].forEach((v, r) => (wb = setInput(wb, 0, r, 0, String(v))));
  [2, 7, 1, 8, 2, 8].forEach((v, r) => (wb = setInput(wb, 0, r, 1, String(v))));
  return wb;
}

const calc = (wb: Workbook, f: string) => new Calc(wb).formula(f, 0, 20, 20);
const near = (v: unknown, x: number, d = 6) => expect(Number((v as number).toFixed(d))).toBe(Number(x.toFixed(d)));

describe("더 많은 함수", () => {
  const wb = data();
  it("수학", () => {
    expect(calc(wb, "MROUND(17,5)")).toBe(15);
    expect(calc(wb, "QUOTIENT(17,5)")).toBe(3);
    expect(calc(wb, "GCD(24,36)")).toBe(12);
    expect(calc(wb, "LCM(4,6)")).toBe(12);
    expect(calc(wb, "COMBIN(5,2)")).toBe(10);
    expect(calc(wb, "PERMUT(5,2)")).toBe(20);
    near(calc(wb, "SIN(PI()/2)"), 1);
    near(calc(wb, "DEGREES(PI())"), 180);
    expect(calc(wb, "ROMAN(2026)")).toBe("MMXXVI");
    expect(calc(wb, "ARABIC(\"XIV\")")).toBe(14);
    expect(calc(wb, "SUMSQ(3,4)")).toBe(25);
    expect(calc(wb, "BASE(255,16,4)")).toBe("00FF");
    expect(calc(wb, "AGGREGATE(9,6,A1:A6)")).toBe(23);
  });
  it("통계", () => {
    expect(calc(wb, "MODE(A1:A6)")).toBe(1);
    expect(calc(wb, "PERCENTILE(A1:A6,0.5)")).toBe(3.5);
    expect(calc(wb, "QUARTILE(A1:A6,1)")).toBe(1.5);
    expect(calc(wb, "RANK.AVG(1,A1:A6)")).toBe(5.5);
    near(calc(wb, "GEOMEAN(1,4)"), 2);
    near(calc(wb, "CORREL(A1:A6,B1:B6)"), -0.006692);
    near(calc(wb, "SLOPE(B1:B6,A1:A6)"), -0.007435);
    near(calc(wb, "NORM.S.DIST(1.96,TRUE)"), 0.975002, 5);
    near(calc(wb, "NORM.S.INV(0.975)"), 1.959964, 5);
    near(calc(wb, "FORECAST(10,B1:B6,A1:A6)"), 4.620818);
  });
  it("글 · 날짜", () => {
    expect(calc(wb, 'TEXTBEFORE("가-나-다","-")')).toBe("가");
    expect(calc(wb, 'TEXTAFTER("가-나-다","-",-1)')).toBe("다");
    expect(calc(wb, "UNICODE(\"가\")")).toBe(44032);
    expect(calc(wb, "WEEKNUM(DATE(2026,1,10))")).toBe(2);
    expect(calc(wb, "ISOWEEKNUM(DATE(2026,1,1))")).toBe(1);
    expect(calc(wb, "WORKDAY(DATE(2026,10,23),1)")).toBe(calc(wb, "DATE(2026,10,26)"));
    near(calc(wb, "YEARFRAC(DATE(2026,1,1),DATE(2026,7,1))"), 0.5);
    near(calc(wb, 'TIMEVALUE("18:00")'), 0.75);
  });
  it("찾기 · 재무 · LET · INDIRECT", () => {
    expect(calc(wb, 'INDIRECT("A3")')).toBe(4);
    expect(calc(wb, 'SUM(INDIRECT("A1:A3"))')).toBe(8);
    expect(calc(wb, "ADDRESS(2,3)")).toBe("$C$2");
    expect(calc(wb, "XMATCH(5,A1:A6)")).toBe(5);
    expect(calc(wb, "LET(x,A1*2,y,x+1,y*10)")).toBe(70);
    near(calc(wb, "FV(0.05/12,120,-100)"), 15528.227944, 4);
    near(calc(wb, "PV(0.08/12,240,-1000)"), 119554.29, 2);
    near(calc(wb, "NPV(0.1,-10000,3000,4200,6800)"), 1188.443412, 4);
    near(calc(wb, "IRR({-70000,12000,15000,18000,21000,26000})"), 0.086631, 5);
    near(calc(wb, "RATE(48,-200,8000)"), 0.007701, 5);
    near(calc(wb, "NPER(0.01,-100,1000)"), 10.588644, 4);
    near(calc(wb, "IPMT(0.1/12,1,36,8000)"), -66.666667, 4);
    expect(calc(wb, "SUM(SORT(A1:A6))")).toBe(23);
    expect(calc(wb, "COUNTA(UNIQUE(A1:A6))")).toBe(5);
    expect(calc(wb, "SUM(FILTER(A1:A6,B1:B6>5))")).toBe(11);
  });
});

describe("동적 배열 넘침", () => {
  it("넘쳐서 옆 칸에 값이 보이고, 막히면 #SPILL!", () => {
    let wb = data();
    wb = setInput(wb, 0, 0, 3, "=SORT(A1:A6,1,-1)");
    const s = wb.sheets[0];
    expect(getCell(s, 0, 3)?.array).toBe("D1:D6");
    expect([0, 1, 2, 5].map((r) => getCell(s, r, 3)?.value)).toEqual([{ t: "number", v: 9 }, { t: "number", v: 5 }, { t: "number", v: 4 }, { t: "number", v: 1 }]);
    // 넘친 값을 다른 수식이 쓴다
    wb = setInput(wb, 0, 0, 5, "=D2+D3");
    expect(getCell(wb.sheets[0], 0, 5)?.value).toEqual({ t: "number", v: 9 });
    // 넘칠 자리에 직접 쓰면 막힌다
    wb = setInput(wb, 0, 3, 3, "막음");
    expect(getCell(wb.sheets[0], 0, 3)?.value).toEqual({ t: "error", v: "#SPILL!" });
    expect(getCell(wb.sheets[0], 3, 3)?.value).toEqual({ t: "text", v: "막음" });
    expect(getCell(wb.sheets[0], 1, 3)).toBeUndefined();
    // 막은 값을 지우면 다시 넘친다
    wb = setInput(wb, 0, 3, 3, "");
    expect(getCell(wb.sheets[0], 3, 3)?.value).toEqual({ t: "number", v: 3 });
    // 결과가 작아지면 남은 칸은 비운다
    wb = setInput(wb, 0, 0, 3, "=SEQUENCE(2)");
    expect(getCell(wb.sheets[0], 0, 3)?.array).toBe("D1:D2");
    expect(getCell(wb.sheets[0], 4, 3)).toBeUndefined();
  });
});
