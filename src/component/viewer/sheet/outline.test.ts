import { describe, expect, it } from "vitest";
import { Sheet, Workbook } from "../../../types/sheet";
import { applyStyle, getRow, setInput } from "./model";
import { collapseRows, groupCols, groupRows, showRowLevel } from "./outline";
import { checkPassword, legacyHash, protectionViolation } from "./protect";
import { CondEval } from "./conditional";
import { Calc } from "./model";
import { addConditional } from "./data";

function book(): Workbook {
  const sheet: Sheet = { name: "S", part: "", sheetId: 1, rows: [], cols: [], defaultColWidth: 8.43, defaultRowHeight: 15, merges: [], showGrid: true };
  return { sheets: [sheet], styles: [{ font: { name: "맑은 고딕", size: 11 }, indent: 0, rotation: 0, numFmt: "General" }], originalStyles: 1, active: 0, defaultFont: { name: "맑은 고딕", size: 11 }, images: {} };
}

const hidden = (wb: Workbook, rs: number[]) => rs.map((r) => !!getRow(wb.sheets[0], r)?.hidden);

describe("그룹(윤곽)", () => {
  it("묶고 접고 펴고 수준 보기", () => {
    let wb = groupRows(book(), 0, 1, 4, 1);
    wb = groupRows(wb, 0, 2, 3, 1);
    expect([0, 1, 2, 3, 4, 5].map((r) => getRow(wb.sheets[0], r)?.outline ?? 0)).toEqual([0, 1, 2, 2, 1, 0]);
    wb = collapseRows(wb, 0, 2, true);
    expect(hidden(wb, [1, 2, 3, 4])).toEqual([false, true, true, false]);
    expect(getRow(wb.sheets[0], 4)?.collapsed).toBe(true);
    wb = collapseRows(wb, 0, 2, false);
    expect(hidden(wb, [2, 3])).toEqual([false, false]);
    wb = showRowLevel(wb, 0, 1);
    expect(hidden(wb, [0, 1, 2, 3, 4, 5])).toEqual([false, true, true, true, true, false]);
    expect(getRow(wb.sheets[0], 5)?.collapsed).toBe(true);
    wb = showRowLevel(wb, 0, 3);
    expect(hidden(wb, [1, 2, 3, 4])).toEqual([false, false, false, false]);
    wb = groupRows(wb, 0, 1, 4, -1);
    expect(getRow(wb.sheets[0], 1)?.outline ?? 0).toBe(0);
    const c = groupCols(book(), 0, 2, 4, 1);
    expect(c.sheets[0].cols).toEqual([{ min: 2, max: 2, outline: 1 }, { min: 3, max: 3, outline: 1 }, { min: 4, max: 4, outline: 1 }]);
  });
});

describe("시트 보호", () => {
  it("암호 해시 · 잠긴 칸만 막기", async () => {
    expect(legacyHash("1234")).toBe("CC3D");
    expect(await checkPassword({ password: "CC3D" }, "1234")).toBe(true);
    expect(await checkPassword({ password: "CC3D" }, "12345")).toBe(false);
    let wb = setInput(book(), 0, 0, 0, "잠김");
    wb = applyStyle(wb, 0, { r1: 1, c1: 0, r2: 1, c2: 0 }, (st) => ({ ...st, unlocked: true }));
    const prot = { ...wb, sheets: [{ ...wb.sheets[0], protection: { password: "CC3D" } }] };
    expect(protectionViolation(prot, setInput(prot, 0, 0, 0, "바꿈"))).not.toBeNull();
    expect(protectionViolation(prot, setInput(prot, 0, 1, 0, "됨"))).toBeNull();
    expect(protectionViolation(prot, applyStyle(prot, 0, { r1: 1, c1: 0, r2: 1, c2: 0 }, (st) => ({ ...st, fill: "#FF0000" })))).not.toBeNull();
    const allowFormat = { ...prot, sheets: [{ ...prot.sheets[0], protection: { allow: ["formatCells"] } }] };
    expect(protectionViolation(allowFormat, applyStyle(allowFormat, 0, { r1: 0, c1: 0, r2: 0, c2: 0 }, (st) => ({ ...st, fill: "#FF0000" })))).toBeNull();
  });
});

describe("아이콘 집합", () => {
  it("값에 맞는 아이콘", () => {
    let wb = book();
    [10, 50, 90].forEach((v, r) => (wb = setInput(wb, 0, r, 0, String(v))));
    wb = addConditional(wb, 0, { r1: 0, c1: 0, r2: 2, c2: 0 }, { kind: "iconSet", iconSet: "3Arrows", stops: [{ kind: "percent", value: "0" }, { kind: "percent", value: "33" }, { kind: "percent", value: "67" }] });
    const ev = new CondEval(wb.sheets[0], 0, new Calc(wb));
    expect([0, 1, 2].map((r) => ev.at(r, 0)?.icon?.index)).toEqual([0, 1, 2]);
  });
});
