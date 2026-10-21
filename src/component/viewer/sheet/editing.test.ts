import { describe, expect, it } from "vitest";
import { Sheet, Workbook } from "../../../types/sheet";
import { autoFillTarget, columnChoices, copySheet, deleteCells, insertCells, moveCells, fillBack, fillInput, moveSheet, pasteSpecial, printName, setPrintName, sortLevels, splitText, textToColumns } from "./editing";
import { addSheet, applyStyle, copyRange, getCell, setInput } from "./model";

function book(): Workbook {
  const sheet: Sheet = { name: "S", part: "", sheetId: 1, rows: [], cols: [], defaultColWidth: 8.43, defaultRowHeight: 15, merges: [], showGrid: true };
  return { sheets: [sheet], styles: [{ font: { name: "맑은 고딕", size: 11 }, indent: 0, rotation: 0, numFmt: "General" }], originalStyles: 1, active: 0, defaultFont: { name: "맑은 고딕", size: 11 }, images: {} };
}

const put = (wb: Workbook, rows: string[][], r0 = 0, c0 = 0) => {
  rows.forEach((row, r) => row.forEach((t, c) => (wb = setInput(wb, 0, r0 + r, c0 + c, t))));
  return wb;
};
const val = (wb: Workbook, r: number, c: number, s = 0) => {
  const v = getCell(wb.sheets[s], r, c)?.value;
  return v && "v" in v ? v.v : null;
};

describe("편집 도구", () => {
  it("선택하여 붙여넣기: 값 · 서식 · 행/열 바꿈 · 빈 셀 무시", () => {
    let wb = put(book(), [["1", "2"], ["=A1+B1", ""]]);
    wb = applyStyle(wb, 0, { r1: 0, c1: 0, r2: 0, c2: 0 }, (st) => ({ ...st, font: { ...st.font, bold: true } }));
    const clip = copyRange(wb, 0, { r1: 0, c1: 0, r2: 1, c2: 1 });
    const values = pasteSpecial(wb, 0, { r: 5, c: 0 }, clip, { mode: "values" });
    expect(val(values, 6, 0)).toBe(3);
    expect(getCell(values.sheets[0], 6, 0)?.formula).toBeUndefined();
    expect(getCell(values.sheets[0], 5, 0)?.style).toBe(0);
    const formats = pasteSpecial(put(wb, [["x"]], 5, 0), 0, { r: 5, c: 0 }, clip, { mode: "formats" });
    expect(val(formats, 5, 0)).toBe("x");
    expect(formats.styles[getCell(formats.sheets[0], 5, 0)!.style].font.bold).toBe(true);
    const tr = pasteSpecial(wb, 0, { r: 5, c: 0 }, clip, { mode: "all", transpose: true });
    expect([val(tr, 5, 0), val(tr, 5, 1), val(tr, 6, 0)]).toEqual([1, 3, 2]);
    const keep = pasteSpecial(put(wb, [["유지"]], 6, 1), 0, { r: 5, c: 0 }, clip, { mode: "all", skipBlanks: true });
    expect(val(keep, 6, 1)).toBe("유지");
    expect(getCell(keep.sheets[0], 6, 0)?.formula).toBe("A6+B6");
  });

  it("채우기 위쪽 · Ctrl+Enter · 채우기 핸들 두 번", () => {
    let wb = put(book(), [[""], [""], ["끝"]]);
    wb = fillBack(wb, 0, { r1: 0, c1: 0, r2: 2, c2: 0 }, true);
    expect([0, 1, 2].map((r) => val(wb, r, 0))).toEqual(["끝", "끝", "끝"]);
    let f = fillInput(book(), 0, { r1: 0, c1: 1, r2: 2, c2: 1 }, { r: 0, c: 1 }, "=A1*2");
    expect(getCell(f.sheets[0], 2, 1)?.formula).toBe("A3*2");
    f = put(book(), [["1"], ["2"], ["3"], ["4"]]);
    expect(autoFillTarget(f.sheets[0], { r1: 0, c1: 1, r2: 0, c2: 1 })).toEqual({ r1: 0, c1: 1, r2: 3, c2: 1 });
  });

  it("시트 이동 · 복사: 지역 이름도 따라간다", () => {
    let wb = addSheet(addSheet(book(), 1), 2);
    wb = { ...wb, definedNames: [{ name: "_xlnm.Print_Area", sheet: 0, value: "S!$A$1:$B$2" }] };
    const moved = moveSheet(wb, 0, 2);
    expect(moved.sheets[2].name).toBe("S");
    expect(moved.definedNames?.[0].sheet).toBe(2);
    const copied = copySheet(put(wb, [["원본"]]), 0, 1);
    expect(copied.sheets[1].name).toBe("S (2)");
    expect(val(copied, 0, 0, 1)).toBe("원본");
    expect(copied.sheets[1].part).toBe("");
    expect(copied.definedNames?.find((d) => d.sheet === 1)?.value).toBe("'S (2)'!$A$1:$B$2");
  });

  it("텍스트 나누기 · 여러 기준 정렬 · 열 값 목록", () => {
    expect(splitText("가,,나 다", { comma: true })).toEqual(["가", "", "나 다"]);
    expect(splitText("가,,나 다", { comma: true, space: true, merge: true })).toEqual(["가", "나", "다"]);
    let wb = put(book(), [["홍길동,30,서울"], ["김철수,25,부산"]]);
    wb = textToColumns(wb, 0, { r1: 0, c1: 0, r2: 1, c2: 0 }, { comma: true });
    expect([val(wb, 0, 0), val(wb, 0, 1), val(wb, 1, 2)]).toEqual(["홍길동", 30, "부산"]);
    let t = put(book(), [["지역", "점수"], ["서울", "1"], ["부산", "3"], ["서울", "2"]]);
    t = sortLevels(t, 0, { r1: 0, c1: 0, r2: 3, c2: 1 }, [{ col: 0, desc: false }, { col: 1, desc: true }], true);
    expect([1, 2, 3].map((r) => `${val(t, r, 0)}${val(t, r, 1)}`)).toEqual(["부산3", "서울2", "서울1"]);
    expect(columnChoices(t, 0, 4, 0)).toEqual(["부산", "서울", "지역"]);
  });

  it("칸 옮기기: 옮긴 수식은 그대로, 가리키던 수식은 새 자리로", () => {
    let wb = put(book(), [["1", "=A1*2"], ["=A1+B1", ""]]);
    wb = moveCells(wb, 0, { r1: 0, c1: 0, r2: 0, c2: 1 }, { r: 4, c: 2 });
    expect(getCell(wb.sheets[0], 0, 0)).toBeUndefined();
    expect(val(wb, 4, 2)).toBe(1);
    expect(getCell(wb.sheets[0], 4, 3)?.formula).toBe("C5*2");
    expect(getCell(wb.sheets[0], 1, 0)?.formula).toBe("C5+D5");
    expect(val(wb, 1, 0)).toBe(3);
  });

  it("셀 삽입 · 삭제: 밀고 당기며 수식도 따라간다", () => {
    let wb = put(book(), [["1", "2"], ["3", "4"], ["=A2", "=B2"]]);
    wb = insertCells(wb, 0, { r1: 1, c1: 0, r2: 1, c2: 0 }, true);
    expect([val(wb, 1, 0), val(wb, 2, 0), val(wb, 1, 1)]).toEqual([null, 3, 4]);
    expect(getCell(wb.sheets[0], 3, 0)?.formula).toBe("A3");
    expect(getCell(wb.sheets[0], 2, 1)?.formula).toBe("B2");
    wb = deleteCells(wb, 0, { r1: 1, c1: 0, r2: 1, c2: 0 }, true);
    expect([val(wb, 1, 0), getCell(wb.sheets[0], 2, 0)?.formula]).toEqual([3, "A2"]);
    let r = put(book(), [["a", "b", "c"]]);
    r = insertCells(r, 0, { r1: 0, c1: 1, r2: 0, c2: 1 }, false);
    expect([val(r, 0, 1), val(r, 0, 2), val(r, 0, 3)]).toEqual([null, "b", "c"]);
  });

  it("인쇄 영역 · 반복할 행", () => {
    let wb = setPrintName(book(), 0, "Print_Area", "a1:f20")!;
    wb = setPrintName(wb, 0, "Print_Titles", "1:2")!;
    expect(wb.definedNames?.map((d) => d.value)).toEqual(["S!$A$1:$F$20", "S!$1:$2"]);
    expect(printName(wb, 0, "Print_Area")).toBe("A1:F20");
    expect(printName(wb, 0, "Print_Titles")).toBe("1:2");
    expect(setPrintName(wb, 0, "Print_Area", "엉터리")).toBeNull();
    expect(printName(setPrintName(wb, 0, "Print_Area", "")!, 0, "Print_Area")).toBe("");
  });
});
