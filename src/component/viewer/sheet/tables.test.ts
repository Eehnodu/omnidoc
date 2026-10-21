import { describe, expect, it } from "vitest";
import { Sheet, Workbook } from "../../../types/sheet";
import { getCell, getRow, insertDelete, setInput } from "./model";
import { createTable, filterTable, syncTableHeaders, tableLook, tableToRange, toggleTotals, updateTable } from "./tables";
import { parseSpec, qualifyStructRefs, writeSpec } from "./formula/structured";

function book(): Workbook {
  const sheet: Sheet = { name: "S", part: "", sheetId: 1, rows: [], cols: [], defaultColWidth: 8.43, defaultRowHeight: 15, merges: [], showGrid: true };
  return { sheets: [sheet], styles: [{ font: { name: "맑은 고딕", size: 11 }, indent: 0, rotation: 0, numFmt: "General" }], originalStyles: 1, active: 0, defaultFont: { name: "맑은 고딕", size: 11 }, images: {} };
}

function data(): Workbook {
  let wb = book();
  [
    ["지역", "수량", "단가"],
    ["서울", "3", "100"],
    ["부산", "5", "200"],
    ["서울", "7", "300"],
  ].forEach((row, r) => row.forEach((t, c) => (wb = setInput(wb, 0, r, c, t))));
  return createTable(wb, 0, { r1: 0, c1: 0, r2: 3, c2: 2 }, true, "TableStyleMedium2");
}

const val = (wb: Workbook, r: number, c: number) => {
  const v = getCell(wb.sheets[0], r, c)?.value;
  return v && "v" in v ? v.v : null;
};

describe("구조적 참조 글", () => {
  it("읽고 쓰기", () => {
    expect(parseSpec("[수량]")).toEqual({ parts: [], cols: ["수량", "수량"] });
    expect(parseSpec("[@수량]")).toEqual({ parts: ["#This Row"], cols: ["수량", "수량"] });
    expect(parseSpec("[[#This Row],[수량]]")).toEqual({ parts: ["#This Row"], cols: ["수량", "수량"] });
    expect(parseSpec("[[#Headers],[지역]:[단가]]")).toEqual({ parts: ["#Headers"], cols: ["지역", "단가"] });
    expect(parseSpec("[#All]")).toEqual({ parts: ["#All"], cols: undefined });
    expect(writeSpec({ parts: ["#This Row"], cols: ["수량", "수량"] })).toBe("[[#This Row],[수량]]");
    expect(qualifyStructRefs("[@수량]*[@단가]", "표1")).toBe("표1[[#This Row],[수량]]*표1[[#This Row],[단가]]");
    expect(qualifyStructRefs("SUM(표1[수량])", undefined)).toBe("SUM(표1[수량])");
  });
});

describe("표", () => {
  it("만들기 · 계산 · 머리글 이름 바꾸기 · 범위로 바꾸기", () => {
    let wb = data();
    const t = wb.sheets[0].tables![0];
    expect(t).toMatchObject({ name: "표1", header: true, columns: ["지역", "수량", "단가"], filter: true });
    wb = setInput(wb, 0, 6, 0, "=SUM(표1[수량])");
    wb = setInput(wb, 0, 6, 1, "=COUNTIF(표1[지역],\"서울\")");
    expect([val(wb, 6, 0), val(wb, 6, 1)]).toEqual([15, 2]);
    // 표 안에서 [@열]
    wb = setInput(wb, 0, 1, 3, "x");
    wb = setInput(wb, 0, 2, 2, "=[@수량]*10");
    expect(getCell(wb.sheets[0], 2, 2)?.formula).toBe("표1[[#This Row],[수량]]*10");
    expect(val(wb, 2, 2)).toBe(50);
    // 머리글 고치면 수식도 따라간다
    wb = syncTableHeaders(setInput(wb, 0, 0, 1, "개수"));
    expect(wb.sheets[0].tables![0].columns[1]).toBe("개수");
    expect(getCell(wb.sheets[0], 6, 0)?.formula).toBe("SUM(표1[개수])");
    expect(val(wb, 6, 0)).toBe(15);
    // 범위로 바꾸면 주소로
    wb = tableToRange(wb, 0, "표1");
    expect(wb.sheets[0].tables).toEqual([]);
    expect(getCell(wb.sheets[0], 6, 0)?.formula).toBe("SUM($B$2:$B$4)");
    expect(getCell(wb.sheets[0], 2, 2)?.formula).toBe("$B3*10");
    expect(val(wb, 6, 0)).toBe(15);
  });

  it("머리글 없는 범위 · 요약 행 · 행 넣기 · 표 이름 바꾸기 · 필터", () => {
    let wb = book();
    [["1"], ["2"]].forEach((row, r) => (wb = setInput(wb, 0, r, 0, row[0])));
    wb = createTable(wb, 0, { r1: 0, c1: 0, r2: 1, c2: 0 }, false, "TableStyleLight9");
    expect(val(wb, 0, 0)).toBe("열1");
    expect(wb.sheets[0].tables![0].range).toEqual({ r1: 0, c1: 0, r2: 2, c2: 0 });
    wb = toggleTotals(wb, 0, "표1");
    expect(val(wb, 3, 0)).toBe("요약");
    let d = data();
    d = toggleTotals(d, 0, "표1");
    expect(getCell(d.sheets[0], 4, 2)?.formula).toBe("SUBTOTAL(109,표1[단가])");
    expect(val(d, 4, 2)).toBe(600);
    d = insertDelete(d, 0, true, 2, 1);
    expect(d.sheets[0].tables![0].range).toEqual({ r1: 0, c1: 0, r2: 5, c2: 2 });
    d = setInput(d, 0, 8, 0, "=SUM(표1[단가])");
    d = updateTable(d, 0, "표1", { name: "판매" });
    expect(getCell(d.sheets[0], 8, 0)?.formula).toBe("SUM(판매[단가])");
    d = filterTable(data(), 0, "표1", 0, ["부산"]);
    expect([1, 2, 3].map((r) => !!getRow(d.sheets[0], r)?.hidden)).toEqual([true, false, true]);
  });

  it("스타일: 머리글 채움 · 줄무늬", () => {
    const t = data().sheets[0].tables![0];
    expect(tableLook(t, undefined, 0, 0)).toMatchObject({ fill: "#4472C4", color: "#FFFFFF", bold: true });
    expect(tableLook(t, undefined, 1, 0).fill).toBe("#DAE3F3");
    expect(tableLook(t, undefined, 2, 0).fill).toBeUndefined();
  });
});
