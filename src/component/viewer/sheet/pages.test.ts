import { describe, expect, it } from "vitest";
import { Sheet, Workbook } from "../../../types/sheet";
import { layoutPages, printArea } from "./pages";

function book(patch: Partial<Sheet>, names: Workbook["definedNames"] = []): Workbook {
  const rows = Array.from({ length: 60 }, (_, index) => ({ index, cells: Array.from({ length: 24 }, (_, col) => ({ col, value: { t: "number", v: 1 } })) }));
  const sheet = { name: "S", part: "xl/worksheets/sheet1.xml", sheetId: 1, rows, cols: [], defaultColWidth: 8.43, defaultRowHeight: 16.5, merges: [], showGrid: true, ...patch } as unknown as Sheet;
  return { sheets: [sheet], styles: [], originalStyles: 0, active: 0, defaultFont: { name: "맑은 고딕", size: 11 }, images: {}, definedNames: names } as unknown as Workbook;
}

describe("인쇄 쪽 나누기", () => {
  it("한 쪽 너비에 맞추면 열이 다음 쪽으로 넘어가지 않는다 (행/열 머리글을 찍어도)", () => {
    const l = layoutPages(book({ page: { fit: true, fitWidth: 1, fitHeight: 0, headings: true } }), 0)!;
    expect(l.colBands).toEqual([[0, 23]]);
    expect(l.scale).toBeLessThan(1);
  });

  it("인쇄 영역이 여럿이면 영역마다 새 쪽", () => {
    const wb = book({}, [{ name: "_xlnm.Print_Area", value: "S!$B$2:$D$10,S!$F$20:$G$30", sheet: 0 }]);
    const l = layoutPages(wb, 0)!;
    expect(l.pages.map((p) => [p.rows, p.cols])).toEqual([
      [[1, 9], [1, 3]],
      [[19, 29], [5, 6]],
    ]);
  });

  it("칸 밖에 놓인 그림 · 차트도 인쇄 범위에 든다", () => {
    const wb = book({ rows: [{ index: 0, cells: [{ col: 0, value: { t: "number", v: 1 } }] }], pictures: [{ image: "a", from: [3, 0, 4, 0], to: [6, 10, 9, 5] }] } as unknown as Partial<Sheet>);
    expect(printArea(wb, 0)).toEqual({ r1: 0, c1: 0, r2: 9, c2: 6 });
  });
});
