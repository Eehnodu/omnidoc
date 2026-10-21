import { describe, expect, it } from "vitest";
import { Sheet, Workbook } from "../../../types/sheet";
import { Calc, getCell, recalc, setInput } from "./model";
import { cellIssue, dependentsOf, evalStep, nextStep, printNode, refsOf, sheetIssues, tracePrecedents } from "./audit";
import { createNamesFromSelection, toName } from "./FormulaTools";
import { parse } from "./formula/parse";

function book(cells: [string, string][], extra: Sheet[] = []): Workbook {
  const sheet: Sheet = { name: "S", part: "", sheetId: 1, rows: [], cols: [], defaultColWidth: 8.43, defaultRowHeight: 15, merges: [], showGrid: true };
  let wb: Workbook = { sheets: [sheet, ...extra], styles: [{ font: { name: "맑은 고딕", size: 11 }, indent: 0, rotation: 0, numFmt: "General" }], originalStyles: 1, active: 0, defaultFont: { name: "맑은 고딕", size: 11 }, images: {} };
  for (const [ref, text] of cells) {
    const m = /^([A-Z])(\d+)$/.exec(ref)!;
    wb = setInput(wb, 0, Number(m[2]) - 1, m[1].charCodeAt(0) - 65, text);
  }
  return wb;
}

describe("수식 분석", () => {
  it("참조되는 칸 · 참조하는 칸", () => {
    const wb = book([
      ["A1", "1"],
      ["A2", "2"],
      ["B1", "=SUM(A1:A2)*2"],
      ["C1", "=B1+A1"],
    ]);
    const calc = new Calc(wb);
    expect(refsOf(wb, calc, "SUM(A1:A2)*2", 0, 0, 1).map((a) => a.range)).toEqual([{ r1: 0, c1: 0, r2: 1, c2: 0 }]);
    expect(dependentsOf(wb, calc, 0, 0, 0)).toEqual([
      { sheet: 0, r: 0, c: 1 },
      { sheet: 0, r: 0, c: 2 },
    ]);
    // C1 → B1, A1 (한 단계) → 다시 누르면 B1 의 A1:A2 까지
    let t = tracePrecedents(wb, 0, { r: 0, c: 2 }, [], new Set());
    expect(t.arrows.map((a) => [a.from, a.to])).toEqual([
      [{ r1: 0, c1: 1, r2: 0, c2: 1 }, { r: 0, c: 2 }],
      [{ r1: 0, c1: 0, r2: 0, c2: 0 }, { r: 0, c: 2 }],
    ]);
    t = tracePrecedents(wb, 0, { r: 0, c: 2 }, t.arrows, t.traced);
    expect(t.arrows.length).toBe(3);
    expect(t.arrows[2].from).toEqual({ r1: 0, c1: 0, r2: 1, c2: 0 });
  });

  it("오류 검사: 텍스트 숫자 · 오류 값 · 일관성 없는 수식", () => {
    const wb = book([
      ["A1", "'123"],
      ["A2", "=1/0"],
      ["B1", "1"],
      ["B2", "2"],
      ["B3", "3"],
      ["C1", "=B1*2"],
      ["C2", "=B2*3"],
      ["C3", "=B3*2"],
    ]);
    const sh = wb.sheets[0];
    expect(cellIssue(sh, 0, 0)).toBe("numberStoredAsText");
    expect(cellIssue(sh, 1, 0)).toBe("evalError");
    expect(cellIssue(sh, 1, 2)).toBe("formula");
    expect(cellIssue(sh, 0, 2)).toBeNull();
    expect(sheetIssues(sh).map((x) => x.kind)).toEqual(["numberStoredAsText", "evalError", "formula"]);
    // 무시한 칸은 빠진다
    const ignored = { ...sh, ignoredErrors: [{ ranges: [{ r1: 0, c1: 0, r2: 0, c2: 0 }], kinds: ["numberStoredAsText"] }] };
    expect(cellIssue(ignored, 0, 0)).toBeNull();
  });

  it("수식 계산: 한 단계씩", () => {
    const wb = book([
      ["A1", "4"],
      ["A2", "6"],
      ["B1", '=IF(A1>3,SUM(A1:A2)/2,"작음")'],
    ]);
    const calc = new Calc(wb);
    let tree = parse('IF(A1>3,SUM(A1:A2)/2,"작음")');
    const seen: string[] = [];
    for (let i = 0; i < 10 && nextStep(tree); i++) {
      seen.push(printNode(tree, nextStep(tree)!).replace("\u0001", "[").replace("\u0002", "]"));
      tree = evalStep(tree, calc, 0, 0, 1)!;
    }
    seen.push(printNode(tree));
    expect(seen).toEqual(['=IF([A1]>3,SUM(A1:A2)/2,"작음")', '=IF([4>3],SUM(A1:A2)/2,"작음")', '=[IF(TRUE,SUM(A1:A2)/2,"작음")]', "=5"]);
  });

  it("선택 영역에서 이름 만들기", () => {
    const wb = book([
      ["A1", "지역"],
      ["B1", "매출 합계"],
      ["A2", "서울"],
      ["B2", "10"],
      ["A3", "부산"],
      ["B3", "20"],
    ]);
    const { names } = createNamesFromSelection(wb, 0, { r1: 0, c1: 0, r2: 2, c2: 1 }, { top: true, left: false, bottom: false, right: false });
    expect(names).toEqual([
      { name: "지역", value: "S!$A$2:$A$3" },
      { name: "매출_합계", value: "S!$B$2:$B$3" },
    ]);
    expect(toName("2024 매출")).toBe("_2024_매출");
    expect(toName("A1")).toBe("_A1");
  });

  it("수동 계산 · 반복 계산", () => {
    let wb = book([
      ["A1", "1"],
      ["B1", "=A1*10"],
    ]);
    wb = { ...wb, calcMode: "manual" };
    wb = setInput(wb, 0, 0, 0, "5");
    expect(getCell(wb.sheets[0], 0, 1)?.value).toEqual({ t: "number", v: 10 });
    // 새로 넣은 수식은 그 칸만 계산
    wb = setInput(wb, 0, 1, 1, "=A1+1");
    expect(getCell(wb.sheets[0], 1, 1)?.value).toEqual({ t: "number", v: 6 });
    wb = recalc(wb, true);
    expect(getCell(wb.sheets[0], 0, 1)?.value).toEqual({ t: "number", v: 50 });
    // 반복 계산: A2 = A2/2 + 10 → 20 으로 모인다
    let it2 = book([["A2", "1"]]);
    it2 = { ...it2, iterate: true, iterateCount: 100, iterateDelta: 0.0001 };
    it2 = setInput(it2, 0, 1, 0, "=A2/2+10");
    const v = getCell(it2.sheets[0], 1, 0)?.value;
    expect(v?.t).toBe("number");
    expect(Math.abs((v as { v: number }).v - 20)).toBeLessThan(0.01);
  });
});
