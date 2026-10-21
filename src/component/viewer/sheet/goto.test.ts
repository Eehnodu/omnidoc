import { describe, expect, it } from "vitest";
import { Sheet, Workbook } from "../../../types/sheet";
import { getCell, setInput } from "./model";
import { fillSeries, specialCells, toRanges } from "./GotoTools";

function book(rows: string[][]): Workbook {
  const sheet: Sheet = { name: "S", part: "", sheetId: 1, rows: [], cols: [], defaultColWidth: 8.43, defaultRowHeight: 15, merges: [], showGrid: true };
  let wb: Workbook = { sheets: [sheet], styles: [{ font: { name: "맑은 고딕", size: 11 }, indent: 0, rotation: 0, numFmt: "General" }], originalStyles: 1, active: 0, defaultFont: { name: "맑은 고딕", size: 11 }, images: {} };
  rows.forEach((row, r) => row.forEach((t, c) => t !== "" && (wb = setInput(wb, 0, r, c, t))));
  return wb;
}
const v = (wb: Workbook, r: number, c: number) => {
  const x = getCell(wb.sheets[0], r, c)?.value;
  return x && "v" in x ? x.v : null;
};

describe("이동 옵션 · 계열", () => {
  it("칸 묶기", () => {
    expect(toRanges([{ r: 0, c: 0 }, { r: 0, c: 1 }, { r: 1, c: 0 }, { r: 1, c: 1 }, { r: 3, c: 5 }])).toEqual([
      { r1: 0, r2: 1, c1: 0, c2: 1 },
      { r1: 3, r2: 3, c1: 5, c2: 5 },
    ]);
  });

  it("상수 · 수식 · 빈 셀 · 참조되는 셀", () => {
    const wb = book([
      ["1", "가", "=A1*2"],
      ["", "3", "=A1+B2"],
    ]);
    const at = { r: 1, c: 2 };
    expect(specialCells(wb, 0, { kind: "formulas" }, null, at)).toEqual([{ r1: 0, r2: 1, c1: 2, c2: 2 }]);
    expect(specialCells(wb, 0, { kind: "constants", types: { numbers: true, text: false, logical: true, errors: true } }, null, at)).toEqual([
      { r1: 0, r2: 0, c1: 0, c2: 0 },
      { r1: 1, r2: 1, c1: 1, c2: 1 },
    ]);
    expect(specialCells(wb, 0, { kind: "blanks" }, null, at)).toEqual([{ r1: 1, r2: 1, c1: 0, c2: 0 }]);
    expect(specialCells(wb, 0, { kind: "precedents" }, null, at)).toEqual([
      { r1: 0, r2: 0, c1: 0, c2: 0 },
      { r1: 1, r2: 1, c1: 1, c2: 1 },
    ]);
  });

  it("선형 · 급수 · 날짜 · 종료 값 · 추세", () => {
    let wb = book([["2"], [""], [""], [""]]);
    wb = fillSeries(wb, 0, { r1: 0, c1: 0, r2: 3, c2: 0 }, { byRows: false, type: "linear", unit: "day", step: 3, trend: false });
    expect([v(wb, 1, 0), v(wb, 3, 0)]).toEqual([5, 11]);
    wb = fillSeries(book([["2", "", "", ""]]), 0, { r1: 0, c1: 0, r2: 0, c2: 3 }, { byRows: true, type: "growth", unit: "day", step: 2, stop: 10, trend: false });
    expect([v(wb, 0, 1), v(wb, 0, 2), v(wb, 0, 3)]).toEqual([4, 8, null]);
    // 2026-01-30 (금) → 평일 다음은 2-02 (월)
    wb = fillSeries(book([["2026-01-30"], [""]]), 0, { r1: 0, c1: 0, r2: 1, c2: 0 }, { byRows: false, type: "date", unit: "weekday", step: 1, trend: false });
    expect((v(wb, 1, 0) as number) - (v(wb, 0, 0) as number)).toBe(3);
    wb = fillSeries(book([["1"], ["3"], [""], [""]]), 0, { r1: 0, c1: 0, r2: 3, c2: 0 }, { byRows: false, type: "linear", unit: "day", step: 1, trend: true });
    expect([v(wb, 2, 0), v(wb, 3, 0)]).toEqual([5, 7]);
  });
});
