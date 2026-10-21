import { describe, expect, it } from "vitest";
import { Sheet, Workbook } from "../../../types/sheet";
import { getCell, setInput } from "./model";
import { autoFill, currentRegion, findAll, hideCols, hideRows, looksLikeHeader, replaceIn, sortRange } from "./ops";

function book(): Workbook {
  const sheet: Sheet = { name: "S", part: "", sheetId: 1, rows: [], cols: [], defaultColWidth: 8.43, defaultRowHeight: 15, merges: [], showGrid: true };
  return { sheets: [sheet], styles: [{ font: { name: "맑은 고딕", size: 11 }, indent: 0, rotation: 0, numFmt: "General" }], originalStyles: 1, active: 0, defaultFont: { name: "맑은 고딕", size: 11 }, images: {} };
}

const val = (wb: Workbook, r: number, c: number) => {
  const v = getCell(wb.sheets[0], r, c)?.value;
  return v && "v" in v ? v.v : null;
};

describe("시트 편집 동작", () => {
  it("정렬: 머리글은 두고, 수식은 행을 따라 옮긴다", () => {
    let wb = book();
    [["이름", "점수"], ["다", "30"], ["가", "10"], ["나", "20"]].forEach((row, r) => row.forEach((t, c) => (wb = setInput(wb, 0, r, c, t))));
    for (let r = 1; r <= 3; r++) wb = setInput(wb, 0, r, 2, `=B${r + 1}*2`);
    const rg = currentRegion(wb.sheets[0], 1, 1);
    expect(rg).toEqual({ r1: 0, c1: 0, r2: 3, c2: 2 });
    expect(looksLikeHeader(wb, 0, rg, 1)).toBe(true);
    const asc = sortRange(wb, 0, rg, 1, false, true);
    expect([1, 2, 3].map((r) => val(asc, r, 0))).toEqual(["가", "나", "다"]);
    expect(getCell(asc.sheets[0], 1, 2)?.formula).toBe("B2*2");
    expect(val(asc, 1, 2)).toBe(20);
    const desc = sortRange(wb, 0, rg, 0, true, true);
    expect([1, 2, 3].map((r) => val(desc, r, 0))).toEqual(["다", "나", "가"]);
  });

  it("자동 채우기: 숫자 간격 · 날짜 · 글 번호 · 수식", () => {
    let wb = book();
    wb = setInput(wb, 0, 0, 0, "1");
    wb = setInput(wb, 0, 1, 0, "3");
    wb = setInput(wb, 0, 0, 1, "2026-01-30");
    wb = setInput(wb, 0, 0, 2, "항목9");
    wb = setInput(wb, 0, 0, 3, "=A1*10");
    let f = autoFill(wb, 0, { r1: 0, c1: 0, r2: 1, c2: 0 }, { r1: 0, c1: 0, r2: 4, c2: 0 });
    expect([2, 3, 4].map((r) => val(f, r, 0))).toEqual([5, 7, 9]);
    f = autoFill(wb, 0, { r1: 0, c1: 1, r2: 0, c2: 1 }, { r1: 0, c1: 1, r2: 2, c2: 1 });
    expect(val(f, 2, 1)).toBe((val(wb, 0, 1) as number) + 2);
    f = autoFill(wb, 0, { r1: 0, c1: 2, r2: 0, c2: 2 }, { r1: 0, c1: 2, r2: 2, c2: 2 });
    expect(val(f, 2, 2)).toBe("항목11");
    f = autoFill(wb, 0, { r1: 0, c1: 3, r2: 0, c2: 3 }, { r1: 0, c1: 3, r2: 1, c2: 3 });
    expect(getCell(f.sheets[0], 1, 3)?.formula).toBe("A2*10");
    expect(val(f, 1, 3)).toBe(30);
  });

  it("찾기 · 바꾸기 · 숨기기", () => {
    let wb = book();
    wb = setInput(wb, 0, 0, 0, "서울 지점");
    wb = setInput(wb, 0, 3, 1, "부산 지점");
    wb = setInput(wb, 0, 4, 1, "=LEN(\"서울\")");
    const hits = findAll(wb, "서울", {});
    expect(hits).toEqual([{ sheet: 0, r: 0, c: 0 }, { sheet: 0, r: 4, c: 1 }]);
    wb = replaceIn(wb, hits, "서울", "대전", false);
    expect(val(wb, 0, 0)).toBe("대전 지점");
    expect(getCell(wb.sheets[0], 4, 1)?.formula).toBe('LEN("대전")');
    wb = hideRows(wb, 0, 1, 2, true);
    expect(wb.sheets[0].rows.filter((r) => r.hidden).map((r) => r.index)).toEqual([1, 2]);
    wb = hideRows(wb, 0, 1, 2, false);
    expect(wb.sheets[0].rows.some((r) => r.hidden)).toBe(false);
    wb = hideCols(wb, 0, 2, 3, true);
    expect(wb.sheets[0].cols).toEqual([{ min: 2, max: 2, hidden: true }, { min: 3, max: 3, hidden: true }]);
  });
});
