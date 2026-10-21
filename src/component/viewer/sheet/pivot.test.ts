import { describe, expect, it } from "vitest";
import { Sheet, Workbook } from "../../../types/sheet";
import { getCell, setInput } from "./model";
import { renderPivot, updatePivot } from "./pivot";

function book(): Workbook {
  const sheet: Sheet = { name: "data", part: "", sheetId: 1, rows: [], cols: [], defaultColWidth: 8.43, defaultRowHeight: 15, merges: [], showGrid: true };
  let wb: Workbook = { sheets: [sheet], styles: [{ font: { name: "맑은 고딕", size: 11 }, indent: 0, rotation: 0, numFmt: "General" }], originalStyles: 1, active: 0, defaultFont: { name: "맑은 고딕", size: 11 }, images: {} };
  [
    ["지역", "제품", "분기", "수량", "매출"],
    ["서울", "노트북", "1분기", "3", "3600"],
    ["부산", "모니터", "1분기", "5", "1500"],
    ["서울", "모니터", "2분기", "2", "600"],
    ["대구", "노트북", "2분기", "4", "4800"],
    ["부산", "노트북", "1분기", "1", "1200"],
    ["서울", "노트북", "2분기", "6", "7200"],
  ].forEach((row, r) => row.forEach((t, c) => (wb = setInput(wb, 0, r, c, t))));
  return wb;
}

/** "H3" 꼴로 칸 글 */
const at = (wb: Workbook, ref: string) => {
  const m = /^([A-Z])(\d+)$/.exec(ref)!;
  const v = getCell(wb.sheets[0], Number(m[2]) - 1, m[1].charCodeAt(0) - 65)?.value;
  return v && "v" in v ? v.v : null;
};

describe("피벗 테이블", () => {
  it("Excel과 같은 배치 (행 · 열 · 필터 · 합계)", () => {
    let wb = book();
    wb = { ...wb, sheets: [{ ...wb.sheets[0], pivots: [{ name: "피벗1", source: "data!A1:E7", row: 2, col: 7, rows: ["지역"], cols: ["제품"], values: [{ field: "매출", func: "sum" }], filters: [{ field: "분기" }] }] }] };
    wb = renderPivot(wb, 0, "피벗1");
    const want: Record<string, string | number> = {
      H1: "분기", I1: "(모두)", H3: "합계 : 매출", I3: "열 레이블", H4: "행 레이블", I4: "노트북", J4: "모니터", K4: "총합계",
      H5: "대구", I5: 4800, K5: 4800, H6: "부산", I6: 1200, J6: 1500, K6: 2700, H7: "서울", I7: 10800, J7: 600, K7: 11400,
      H8: "총합계", I8: 16800, J8: 2100, K8: 18900,
    };
    for (const [ref, v] of Object.entries(want)) expect([ref, at(wb, ref)]).toEqual([ref, v]);
    expect(at(wb, "J5")).toBeNull();
    expect(wb.sheets[0].pivots![0].area).toEqual({ r1: 2, c1: 7, r2: 7, c2: 10 });
    // 필터 · 값 함수 바꾸기 → 다시 그림 (예전 칸은 지운다)
    wb = updatePivot(wb, 0, "피벗1", { filters: [{ field: "분기", item: "1분기" }], cols: [], values: [{ field: "수량", func: "count" }] });
    expect([at(wb, "I1"), at(wb, "H3"), at(wb, "I3"), at(wb, "H4"), at(wb, "I4"), at(wb, "H6"), at(wb, "I6"), at(wb, "J4")]).toEqual(["1분기", "행 레이블", "개수 : 수량", "부산", 2, "총합계", 3, null]);
  });

  it("행 필드 둘: 상위 항목에 소계, 하위는 들여쓰기", () => {
    let wb = book();
    wb = { ...wb, sheets: [{ ...wb.sheets[0], pivots: [{ name: "p", source: "data!A1:E7", row: 0, col: 7, rows: ["지역", "제품"], cols: [], values: [{ field: "매출", func: "sum" }, { field: "수량", func: "sum" }], filters: [] }] }] };
    wb = renderPivot(wb, 0, "p");
    expect([at(wb, "H1"), at(wb, "I1"), at(wb, "J1")]).toEqual(["행 레이블", "합계 : 매출", "합계 : 수량"]);
    expect([at(wb, "H2"), at(wb, "I2"), at(wb, "H3"), at(wb, "I3")]).toEqual(["대구", 4800, "노트북", 4800]);
    expect(wb.styles[getCell(wb.sheets[0], 2, 7)!.style].indent).toBe(1);
  });
});
