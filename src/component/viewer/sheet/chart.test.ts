import { describe, expect, it } from "vitest";
import { Sheet, Workbook } from "../../../types/sheet";
import { setInput } from "./model";
import { buildChart, chartData, chartRange, chartSvg, CHART_KINDS } from "./chart";

function book(): Workbook {
  const sheet: Sheet = { name: "매출", part: "", sheetId: 1, rows: [], cols: [], defaultColWidth: 8.43, defaultRowHeight: 15, merges: [], showGrid: true };
  return { sheets: [sheet], styles: [{ font: { name: "맑은 고딕", size: 11 }, indent: 0, rotation: 0, numFmt: "General" }], originalStyles: 1, active: 0, defaultFont: { name: "맑은 고딕", size: 11 }, images: {} };
}

function data(): Workbook {
  let wb = book();
  [
    ["월", "서울", "부산"],
    ["1월", "10", "7"],
    ["2월", "12", "9"],
    ["3월", "15", "11"],
  ].forEach((row, r) => row.forEach((t, c) => (wb = setInput(wb, 0, r, c, t))));
  return wb;
}

describe("차트", () => {
  it("범위에서 명세 만들기 · 값 읽기 · 행/열", () => {
    const wb = data();
    const spec = buildChart(wb, 0, { r1: 0, c1: 0, r2: 3, c2: 2 }, "column");
    expect(spec.series).toEqual([
      { nameRef: "매출!$B$1", name: undefined, catRef: "매출!$A$2:$A$4", valRef: "매출!$B$2:$B$4" },
      { nameRef: "매출!$C$1", name: undefined, catRef: "매출!$A$2:$A$4", valRef: "매출!$C$2:$C$4" },
    ]);
    const d = chartData(wb, spec);
    expect(d.map((x) => x.name)).toEqual(["서울", "부산"]);
    expect(d[0].cats).toEqual(["1월", "2월", "3월"]);
    expect(d[1].vals).toEqual([7, 9, 11]);
    expect(chartRange(wb, spec)).toEqual({ sheet: 0, range: { r1: 0, c1: 0, r2: 3, c2: 2 } });
    const rows = buildChart(wb, 0, { r1: 0, c1: 0, r2: 3, c2: 2 }, "column", undefined, true);
    expect(rows.series.length).toBe(3);
    expect(chartData(wb, rows)[0]).toMatchObject({ name: "1월", cats: ["서울", "부산"], vals: [10, 7] });
    // 값을 바꾸면 차트 값도
    expect(chartData(setInput(wb, 0, 1, 1, "99"), spec)[0].vals[0]).toBe(99);
  });

  it("모든 종류를 그린다", () => {
    const wb = data();
    for (const k of CHART_KINDS) {
      const spec = { ...buildChart(wb, 0, { r1: 0, c1: 0, r2: 3, c2: 2 }, k.kind, k.grouping), title: "제목", dataLabels: true };
      const svg = chartSvg(spec, chartData(wb, spec), 480, 288);
      expect(svg.startsWith("<svg")).toBe(true);
      expect(svg).not.toContain("NaN");
    }
  });
});
