import { describe, expect, it } from "vitest";
import { Sheet, Workbook } from "../../../types/sheet";
import { applyStyle, clearRange, copyRange, deleteSheet, fill, getCell, insertDelete, mergeRange, paste, renameSheet, setColWidth, setInput, setRowHeight, parseInput, parseRangeName, autoSumFormula } from "./model";

function sheet(name: string): Sheet {
  return { name, part: "", sheetId: 1, rows: [], cols: [], defaultColWidth: 8.43, defaultRowHeight: 15, merges: [], showGrid: true };
}

function book(): Workbook {
  return {
    sheets: [sheet("S1"), sheet("S2")],
    styles: [{ font: { name: "맑은 고딕", size: 11 }, indent: 0, rotation: 0, numFmt: "General" }],
    originalStyles: 1,
    active: 0,
    defaultFont: { name: "맑은 고딕", size: 11 },
    images: {},
  };
}

const v = (wb: Workbook, s: number, r: number, c: number) => getCell(wb.sheets[s], r, c)?.value;
const f = (wb: Workbook, s: number, r: number, c: number) => getCell(wb.sheets[s], r, c)?.formula;

describe("시트 편집", () => {
  it("입력 → 수식 다시 계산", () => {
    let wb = book();
    wb = setInput(wb, 0, 0, 0, "10");
    wb = setInput(wb, 0, 1, 0, "20");
    wb = setInput(wb, 0, 2, 0, "=SUM(A1:A2)");
    expect(v(wb, 0, 2, 0)).toEqual({ t: "number", v: 30 });
    wb = setInput(wb, 0, 0, 0, "5");
    expect(v(wb, 0, 2, 0)).toEqual({ t: "number", v: 25 });
    wb = setInput(wb, 1, 0, 0, "=S1!A3*2");
    expect(v(wb, 1, 0, 0)).toEqual({ t: "number", v: 50 });
    expect(wb.sheets[1].dirty).toBe(true);
  });

  it("입력 글 해석", () => {
    expect(parseInput("1,234")).toEqual({ value: { t: "number", v: 1234 }, numFmt: "#,##0" });
    expect(parseInput("12%").value).toEqual({ t: "number", v: 0.12 });
    expect(parseInput("2026-02-04")).toEqual({ value: { t: "number", v: 46057 }, numFmt: "yyyy-mm-dd" });
    expect(parseInput("'00123").value).toEqual({ t: "text", v: "00123" });
    expect(parseInput("true").value).toEqual({ t: "bool", v: true });
  });

  it("날짜를 넣으면 날짜 모양이 된다", () => {
    const wb = setInput(book(), 0, 0, 0, "2026-02-04");
    const cell = getCell(wb.sheets[0], 0, 0)!;
    expect(wb.styles[cell.style].numFmt).toBe("yyyy-mm-dd");
  });

  it("행 넣기 · 지우기는 셀과 모든 시트 수식을 옮긴다", () => {
    let wb = book();
    wb = setInput(wb, 0, 0, 0, "1");
    wb = setInput(wb, 0, 1, 0, "2");
    wb = setInput(wb, 0, 2, 0, "=A1+A2");
    wb = setInput(wb, 1, 0, 0, "=S1!A3");
    wb = mergeRange(wb, 0, { r1: 5, c1: 0, r2: 6, c2: 1 });
    wb = insertDelete(wb, 0, true, 1, 2);
    expect(v(wb, 0, 3, 0)).toEqual({ t: "number", v: 2 });
    expect(f(wb, 0, 4, 0)).toBe("A1+A4");
    expect(f(wb, 1, 0, 0)).toBe("S1!A5");
    expect(wb.sheets[0].merges[0]).toEqual({ r1: 7, c1: 0, r2: 8, c2: 1 });
    expect(wb.sheets[0].ops).toEqual([{ rows: true, at: 1, count: 2 }]);
    wb = insertDelete(wb, 0, true, 0, -1);
    expect(f(wb, 0, 3, 0)).toBe("#REF!+A3");
    expect(v(wb, 0, 3, 0)).toEqual({ t: "error", v: "#REF!" });
  });

  it("복사 · 붙여 넣기 · 채우기는 상대 참조를 옮긴다", () => {
    let wb = book();
    wb = setInput(wb, 0, 0, 0, "1");
    wb = setInput(wb, 0, 1, 0, "2");
    wb = setInput(wb, 0, 0, 1, "=A1*10");
    const clip = copyRange(wb, 0, { r1: 0, c1: 1, r2: 0, c2: 1 });
    expect(clip.text).toBe("10");
    wb = paste(wb, 0, { r: 1, c: 1 }, clip);
    expect(f(wb, 0, 1, 1)).toBe("A2*10");
    expect(v(wb, 0, 1, 1)).toEqual({ t: "number", v: 20 });
    wb = paste(wb, 0, { r: 5, c: 0 }, "가\t3\n나\t4");
    expect(v(wb, 0, 6, 1)).toEqual({ t: "number", v: 4 });
    wb = setInput(wb, 0, 2, 0, "3");
    wb = fill(wb, 0, { r1: 0, c1: 1, r2: 2, c2: 1 }, true);
    expect(f(wb, 0, 2, 1)).toBe("A3*10");
    expect(v(wb, 0, 2, 1)).toEqual({ t: "number", v: 30 });
  });

  it("모양 · 지우기 · 너비 · 높이 · 시트 이름 · 시트 지우기", () => {
    let wb = book();
    wb = setInput(wb, 0, 0, 0, "x");
    wb = applyStyle(wb, 0, { r1: 0, c1: 0, r2: 1, c2: 1 }, (s) => ({ ...s, font: { ...s.font, bold: true }, fill: "#FFFF00" }));
    const st = wb.styles[getCell(wb.sheets[0], 1, 1)!.style];
    expect(st.font.bold && st.fill).toBe("#FFFF00");
    wb = clearRange(wb, 0, { r1: 0, c1: 0, r2: 0, c2: 0 });
    expect(v(wb, 0, 0, 0)).toEqual({ t: "empty" });
    expect(wb.styles[getCell(wb.sheets[0], 0, 0)!.style].font.bold).toBe(true);
    wb = setColWidth(wb, 0, 1, 3, 20);
    expect(wb.sheets[0].cols).toEqual([{ min: 1, max: 3, width: 20 }]);
    wb = setRowHeight(wb, 0, 4, 4, 30);
    expect(wb.sheets[0].rows.find((r) => r.index === 4)?.height).toBe(30);
    wb = setInput(wb, 1, 0, 0, "=S1!B2+1");
    wb = renameSheet(wb, 0, "매출 표");
    expect(f(wb, 1, 0, 0)).toBe("'매출 표'!B2+1");
    wb = deleteSheet(wb, 0);
    expect(wb.sheets.length).toBe(1);
    expect(f(wb, 0, 0, 0)).toBe("#REF!+1");
  });

  it("이름 상자 · 자동 합계", () => {
    expect(parseRangeName("b3")).toEqual({ r1: 2, c1: 1, r2: 2, c2: 1 });
    expect(parseRangeName("C:D")?.c2).toBe(3);
    let wb = book();
    wb = setInput(wb, 0, 0, 2, "1");
    wb = setInput(wb, 0, 1, 2, "2");
    expect(autoSumFormula(wb, 0, 2, 2)).toBe("SUM(C1:C2)");
  });
});
