import { describe, expect, it } from "vitest";
import { Sheet, Workbook } from "../../../types/sheet";
import { Calc, getCell, setInput } from "./model";
import { addSubtotals, applyAdvancedFilter, consolidate, criterionMatches, flashFill, invalidCells, passesValidation, removeSubtotals } from "./datatools";
import { createDataTable, forecastSheet, goalSeek } from "./whatif";
import { detectSeason, fitEts, etsForecast } from "./formula/ets";

function book(rows: string[][], extra: Sheet[] = []): Workbook {
  const sheet: Sheet = { name: "S", part: "", sheetId: 1, rows: [], cols: [], defaultColWidth: 8.43, defaultRowHeight: 15, merges: [], showGrid: true };
  let wb: Workbook = { sheets: [sheet, ...extra], styles: [{ font: { name: "맑은 고딕", size: 11 }, indent: 0, rotation: 0, numFmt: "General" }], originalStyles: 1, active: 0, defaultFont: { name: "맑은 고딕", size: 11 }, images: {} };
  rows.forEach((row, r) => row.forEach((t, c) => t !== "" && (wb = setInput(wb, 0, r, c, t))));
  return wb;
}

const val = (wb: Workbook, r: number, c: number, s = 0) => {
  const v = getCell(wb.sheets[s], r, c)?.value;
  return v && "v" in v ? v.v : null;
};

const DATA = [
  ["지역", "제품", "매출"],
  ["부산", "노트북", "10"],
  ["부산", "모니터", "20"],
  ["서울", "노트북", "30"],
  ["서울", "키보드", "40"],
  ["서울", "모니터", "50"],
];

describe("부분합", () => {
  it("그룹마다 SUBTOTAL 행 · 총합계 · 윤곽, 모두 제거", () => {
    const wb = book(DATA);
    const out = addSubtotals(wb, 0, { r1: 0, c1: 0, r2: 5, c2: 2 }, { groupCol: 0, code: 9, cols: [2], replace: true, pageBreaks: false, below: true });
    const sh = out.wb.sheets[0];
    expect(val(out.wb, 3, 0)).toBe("부산 요약");
    expect(getCell(sh, 3, 2)?.formula).toBe("SUBTOTAL(9,C2:C3)");
    expect(val(out.wb, 3, 2)).toBe(30);
    expect(val(out.wb, 7, 0)).toBe("서울 요약");
    expect(val(out.wb, 7, 2)).toBe(120);
    expect(val(out.wb, 8, 0)).toBe("총합계");
    expect(getCell(sh, 8, 2)?.formula).toBe("SUBTOTAL(9,C2:C8)");
    expect(val(out.wb, 8, 2)).toBe(150);
    expect(sh.rows.find((r) => r.index === 1)?.outline).toBe(2);
    expect(sh.rows.find((r) => r.index === 3)?.outline).toBe(1);
    expect(sh.rows.find((r) => r.index === 8)?.outline ?? 0).toBe(0);
    const back = removeSubtotals(out.wb, 0, { r1: 0, c1: 0, r2: 8, c2: 2 });
    expect(back.range.r2).toBe(5);
    expect(val(back.wb, 5, 2)).toBe(50);
    expect(back.wb.sheets[0].rows.some((r) => r.outline)).toBe(false);
  });

  it("요약을 데이터 위에", () => {
    const out = addSubtotals(book(DATA), 0, { r1: 0, c1: 0, r2: 5, c2: 2 }, { groupCol: 0, code: 9, cols: [2], replace: true, pageBreaks: true, below: false });
    expect(val(out.wb, 1, 0)).toBe("총합계");
    expect(val(out.wb, 1, 2)).toBe(150);
    expect(val(out.wb, 2, 0)).toBe("부산 요약");
    expect(val(out.wb, 2, 2)).toBe(30);
    expect(val(out.wb, 5, 0)).toBe("서울 요약");
    expect(val(out.wb, 5, 2)).toBe(120);
    expect(out.wb.sheets[0].summaryAbove).toBe(true);
    expect(out.wb.sheets[0].rowBreaks).toEqual([5]);
  });
});

describe("고급 필터", () => {
  it("조건 규칙", () => {
    expect(criterionMatches(">20", 30)).toBe(true);
    expect(criterionMatches(">20", 10)).toBe(false);
    expect(criterionMatches("서", "서울")).toBe(true);
    expect(criterionMatches("=서", "서울")).toBe(false);
    expect(criterionMatches("=서*", "서울")).toBe(true);
    expect(criterionMatches("<>부산", "서울")).toBe(true);
    expect(criterionMatches("?울", "서울")).toBe(true);
  });

  it("조건 범위 (같은 행 AND · 다른 행 OR) · 다른 장소에 복사 · 고유", () => {
    const wb = book([...DATA, ["", "", ""], ["지역", "매출"], ["서울", ">35"], ["부산", "<15"]]);
    const inPlace = applyAdvancedFilter(wb, 0, { list: { r1: 0, c1: 0, r2: 5, c2: 2 }, criteria: { sheet: 0, range: { r1: 7, c1: 0, r2: 9, c2: 1 } }, copyTo: null, unique: false });
    expect(inPlace.count).toBe(3);
    expect(inPlace.wb.sheets[0].rows.filter((r) => r.hidden).map((r) => r.index)).toEqual([2, 3]);
    const copy = applyAdvancedFilter(wb, 0, { list: { r1: 0, c1: 0, r2: 5, c2: 2 }, criteria: { sheet: 0, range: { r1: 7, c1: 0, r2: 9, c2: 1 } }, copyTo: { sheet: 0, r: 12, c: 0 }, unique: false });
    expect([val(copy.wb, 12, 0), val(copy.wb, 13, 0), val(copy.wb, 13, 2), val(copy.wb, 15, 2)]).toEqual(["지역", "부산", 10, 50]);
    const uniq = applyAdvancedFilter(book([["A"], ["x"], ["y"], ["x"]]), 0, { list: { r1: 0, c1: 0, r2: 3, c2: 0 }, criteria: null, copyTo: null, unique: true });
    expect(uniq.count).toBe(2);
  });
});

describe("빠른 채우기", () => {
  it("이름 나누기 · 이메일 · 이니셜", () => {
    let wb = book([
      ["전체", "성", "아이디"],
      ["Kim Minsu", "Kim", "minsu.kim"],
      ["Lee Jiwon", "", ""],
      ["Park Seoyeon", "", ""],
    ]);
    const a = flashFill(wb, 0, 1, 1)!;
    expect(a.filled).toBe(2);
    expect([val(a.wb, 2, 1), val(a.wb, 3, 1)]).toEqual(["Lee", "Park"]);
    wb = a.wb;
    const b = flashFill(wb, 0, 1, 2)!;
    expect([val(b.wb, 2, 2), val(b.wb, 3, 2)]).toEqual(["jiwon.lee", "seoyeon.park"]);
  });

  it("전화번호 형식 바꾸기", () => {
    const wb = book([
      ["01012345678", "010-1234-5678"],
      ["01098765432", ""],
    ]);
    // 숫자로 읽힌 원본도 글처럼 다룬다
    const out = flashFill(wb, 0, 0, 1);
    expect(out).not.toBeNull();
  });
});

describe("통합 · 유효성", () => {
  it("레이블로 합치기", () => {
    const wb = book([
      ["", "1월", "2월"],
      ["사과", "1", "2"],
      ["배", "3", "4"],
      ["", "", ""],
      ["", "2월", "3월"],
      ["사과", "10", "20"],
      ["감", "5", "6"],
    ]);
    const out = consolidate(wb, 0, { r: 10, c: 0 }, ["A1:C3", "A5:C7"], "sum", true, true, false).wb;
    expect([val(out, 10, 1), val(out, 10, 2), val(out, 10, 3)]).toEqual(["1월", "2월", "3월"]);
    expect([val(out, 11, 0), val(out, 11, 1), val(out, 11, 2), val(out, 11, 3)]).toEqual(["사과", 1, 12, 20]);
    expect([val(out, 13, 0), val(out, 13, 2)]).toEqual(["감", 5]);
    const linked = consolidate(wb, 0, { r: 10, c: 0 }, ["A1:C3", "A5:C7"], "sum", true, true, true).wb;
    expect(getCell(linked.sheets[0], 11, 2)?.formula).toBe("SUM(S!$C$2,S!$B$6)");
  });

  it("유효성 판정 · 잘못된 데이터 찾기 (사용자 지정 포함)", () => {
    let wb = book([["5"], ["50"], ["x"]]);
    wb = { ...wb, sheets: [{ ...wb.sheets[0], validations: [{ ranges: [{ r1: 0, c1: 0, r2: 2, c2: 0 }], kind: "whole", operator: "between", source: "1", formula2: "10" }, { ranges: [{ r1: 0, c1: 1, r2: 2, c2: 1 }], kind: "custom", source: "ISNUMBER(B1)" }] }] };
    const v = wb.sheets[0].validations![0];
    expect(passesValidation(wb, 0, 0, 0, v, "7")).toBe(true);
    expect(passesValidation(wb, 0, 0, 0, v, "11")).toBe(false);
    expect(passesValidation(wb, 0, 1, 1, wb.sheets[0].validations![1], "abc")).toBe(false);
    expect(passesValidation(wb, 0, 1, 1, wb.sheets[0].validations![1], "12")).toBe(true);
    expect(invalidCells(wb, 0)).toEqual([
      { r: 1, c: 0 },
      { r: 2, c: 0 },
    ]);
  });
});

describe("가상 분석", () => {
  it("목표값 찾기", () => {
    const wb = book([["10"], ["=A1*A1+3"]]);
    const out = goalSeek(wb, 0, { r: 1, c: 0 }, 103, { r: 0, c: 0 });
    expect(out.found).toBe(true);
    expect(Math.abs(out.input - 10)).toBeLessThan(0.01);
    const out2 = goalSeek(wb, 0, { r: 1, c: 0 }, 52, { r: 0, c: 0 });
    expect(Math.abs((out2.value ?? 0) - 52)).toBeLessThan(0.001);
  });

  it("데이터 표 (1변수 · 2변수)", () => {
    // B1 = 이율, B2 = 원금, 표: A4 아래 이율 값, B4 = 수식
    let wb = book([
      ["이율", "0.1"],
      ["원금", "100"],
      ["", ""],
      ["", "=B2*(1+B1)"],
      ["0.05", ""],
      ["0.2", ""],
    ]);
    const one = createDataTable(wb, 0, { r1: 3, c1: 0, r2: 5, c2: 1 }, null, "B1");
    expect(one.error).toBeUndefined();
    expect([val(one.wb, 4, 1), val(one.wb, 5, 1)]).toEqual([105, 120]);
    expect(getCell(one.wb.sheets[0], 4, 1)?.dataTable).toEqual({ ref: "B5:B6", r1: "B1" });
    // 2변수: 행 = 원금, 열 = 이율
    wb = book([
      ["이율", "0.1"],
      ["원금", "100"],
      ["", ""],
      ["=B2*(1+B1)", "100", "200"],
      ["0.05", "", ""],
      ["0.2", "", ""],
    ]);
    const two = createDataTable(wb, 0, { r1: 3, c1: 0, r2: 5, c2: 2 }, "B2", "B1");
    expect([val(two.wb, 4, 1), val(two.wb, 4, 2), val(two.wb, 5, 2)]).toEqual([105, 210, 240]);
  });

  it("ETS: 계절 찾기 · 예측 · 예측 시트", () => {
    const ys = Array.from({ length: 36 }, (_, i) => 100 + i * 2 + [10, -5, 0, 8][i % 4]);
    expect(detectSeason(ys)).toBe(4);
    const m = fitEts(ys);
    expect(typeof m).not.toBe("string");
    const f = etsForecast(m as Exclude<typeof m, string>, 1);
    // 다음 값 (i = 36 → 100 + 72 + 10)
    expect(Math.abs(f - 182)).toBeLessThan(3);
    let wb = book([["월", "판매"]]);
    for (let i = 0; i < 24; i++) {
      wb = setInput(wb, 0, i + 1, 0, String(i + 1));
      wb = setInput(wb, 0, i + 1, 1, String(50 + i * 3 + [6, -4, 0][i % 3]));
    }
    const fc = forecastSheet(wb, 0, { timeline: "S!A2:A25", values: "S!B2:B25", end: 30, confidence: 0.95, chart: "line" });
    expect(fc.error).toBeUndefined();
    const k = fc.sheet;
    expect(fc.wb.sheets[k].name).toBe("예측");
    expect(getCell(fc.wb.sheets[k], 25, 2)?.formula).toBe("FORECAST.ETS(A26,$B$2:$B$25,$A$2:$A$25,1,1)");
    const v = new Calc(fc.wb).cell(k, 25, 2) as number;
    expect(Math.abs(v - (50 + 24 * 3 + 6))).toBeLessThan(6);
    expect(fc.wb.sheets[k].pictures?.[0]?.chart?.series.length).toBe(4);
  });
});
