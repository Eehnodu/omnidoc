import { describe, expect, it } from "vitest";
import { Sheet, Workbook } from "../../../types/sheet";
import { addConditional, applyFilter, clearConditional, filterChoices, removeDuplicates, setAutoFilter, setNote, setValidation, subtractRange, validationAt } from "./data";
import { getCell, getRow, insertDelete, setInput } from "./model";
import { formulaContext, suggest, toggleAbsolute } from "./formula/catalog";

function book(): Workbook {
  const sheet: Sheet = { name: "S", part: "", sheetId: 1, rows: [], cols: [], defaultColWidth: 8.43, defaultRowHeight: 15, merges: [], showGrid: true };
  return { sheets: [sheet], styles: [{ font: { name: "맑은 고딕", size: 11 }, indent: 0, rotation: 0, numFmt: "General" }], originalStyles: 1, active: 0, defaultFont: { name: "맑은 고딕", size: 11 }, images: {} };
}

function table(): Workbook {
  let wb = book();
  [
    ["지역", "제품", "수량"],
    ["서울", "노트북", "10"],
    ["부산", "모니터", "20"],
    ["서울", "노트북", "30"],
    ["대구", "", "40"],
    ["부산", "모니터", "20"],
  ].forEach((row, r) => row.forEach((t, c) => (wb = setInput(wb, 0, r, c, t))));
  return wb;
}

const text = (wb: Workbook, r: number, c: number) => {
  const v = getCell(wb.sheets[0], r, c)?.value;
  return v && "v" in v ? String(v.v) : "";
};

describe("데이터 도구", () => {
  it("자동 필터: 값 목록 · 거르기 · 풀기 · 끄기", () => {
    let wb = setAutoFilter(table(), 0, { r1: 0, c1: 0, r2: 5, c2: 2 });
    expect(wb.sheets[0].filterEdited).toBe(true);
    expect(wb.definedNames?.find((d) => d.name === "_xlnm._FilterDatabase")?.value).toBe("S!$A$1:$C$6");
    expect(filterChoices(wb, 0, 0)).toEqual([
      { text: "대구", count: 1 },
      { text: "부산", count: 2 },
      { text: "서울", count: 2 },
    ]);
    wb = applyFilter(wb, 0, 0, ["서울"]);
    const hidden = (b: Workbook) => [1, 2, 3, 4, 5].filter((r) => getRow(b.sheets[0], r)?.hidden);
    expect(hidden(wb)).toEqual([2, 4, 5]);
    // 두 열 조건: 서울이면서 수량 30
    wb = applyFilter(wb, 0, 2, ["30"]);
    expect(hidden(wb)).toEqual([1, 2, 4, 5]);
    // 빈 칸 고르기
    const blank = applyFilter(setAutoFilter(table(), 0, { r1: 0, c1: 0, r2: 5, c2: 2 }), 0, 1, [""]);
    expect(hidden(blank)).toEqual([1, 2, 3, 5]);
    expect(blank.sheets[0].autoFilter?.columns).toEqual([{ col: 1, values: [], blank: true }]);
    wb = applyFilter(wb, 0, 2, null);
    expect(hidden(wb)).toEqual([2, 4, 5]);
    wb = setAutoFilter(wb, 0, null);
    expect(hidden(wb)).toEqual([]);
    expect(wb.sheets[0].autoFilter).toBeUndefined();
    expect(wb.definedNames?.some((d) => d.name === "_xlnm._FilterDatabase")).toBe(false);
  });

  it("자동 필터는 행 · 열을 넣고 지우면 함께 옮긴다", () => {
    let wb = applyFilter(setAutoFilter(table(), 0, { r1: 0, c1: 0, r2: 5, c2: 2 }), 0, 2, ["10"]);
    wb = insertDelete(wb, 0, false, 0, 1);
    expect(wb.sheets[0].autoFilter?.range).toEqual({ r1: 0, c1: 1, r2: 5, c2: 3 });
    expect(wb.sheets[0].autoFilter?.columns?.[0].col).toBe(2);
    wb = insertDelete(wb, 0, true, 0, -1);
    expect(wb.sheets[0].autoFilter).toBeUndefined();
  });

  it("중복된 항목 제거: 고른 열 기준으로 지우고 위로 당긴다", () => {
    const all = removeDuplicates(table(), 0, { r1: 0, c1: 0, r2: 5, c2: 2 }, [0, 1, 2], true);
    expect(all.removed).toBe(1);
    expect([1, 2, 3, 4].map((r) => text(all.wb, r, 2))).toEqual(["10", "20", "30", "40"]);
    expect(getCell(all.wb.sheets[0], 5, 0)).toBeUndefined();
    const byRegion = removeDuplicates(table(), 0, { r1: 0, c1: 0, r2: 5, c2: 2 }, [0], true);
    expect(byRegion.removed).toBe(2);
    expect(byRegion.kept).toBe(3);
    expect([1, 2, 3].map((r) => text(byRegion.wb, r, 0))).toEqual(["서울", "부산", "대구"]);
    expect(removeDuplicates(table(), 0, { r1: 0, c1: 0, r2: 5, c2: 2 }, [2], true).removed).toBe(1);
  });

  it("데이터 유효성: 겹치는 범위는 새 규칙으로 바꾼다", () => {
    expect(subtractRange({ r1: 0, c1: 0, r2: 9, c2: 0 }, { r1: 3, c1: 0, r2: 4, c2: 0 })).toEqual([
      { r1: 0, c1: 0, r2: 2, c2: 0 },
      { r1: 5, c1: 0, r2: 9, c2: 0 },
    ]);
    let wb = setValidation(book(), 0, { r1: 0, c1: 0, r2: 9, c2: 0 }, { kind: "list", source: '"가,나"' });
    wb = setValidation(wb, 0, { r1: 3, c1: 0, r2: 4, c2: 0 }, { kind: "whole", operator: "between", source: "1", formula2: "9" });
    const sh = wb.sheets[0];
    expect(sh.validEdited).toBe(true);
    expect(validationAt(sh, 0, 0)?.kind).toBe("list");
    expect(validationAt(sh, 3, 0)?.kind).toBe("whole");
    expect(validationAt(sh, 9, 0)?.kind).toBe("list");
    wb = setValidation(wb, 0, { r1: 0, c1: 0, r2: 9, c2: 0 }, null);
    expect(wb.sheets[0].validations).toEqual([]);
  });

  it("조건부 서식: 새 규칙이 맨 위, 범위로 지우기", () => {
    let wb = addConditional(book(), 0, { r1: 0, c1: 0, r2: 9, c2: 0 }, { kind: "cellIs", operator: "greaterThan", formulas: ["5"], style: { fill: "#FFC7CE" } });
    wb = addConditional(wb, 0, { r1: 0, c1: 1, r2: 9, c2: 1 }, { kind: "dataBar", stops: [{ kind: "min", color: "#638EC6" }, { kind: "max", color: "#638EC6" }] });
    const cf = wb.sheets[0].conditional ?? [];
    expect(cf.map((c) => c.rules[0].priority)).toEqual([2, 1]);
    expect(wb.sheets[0].condEdited).toBe(true);
    wb = clearConditional(wb, 0, { r1: 0, c1: 0, r2: 4, c2: 0 });
    expect(wb.sheets[0].conditional?.[0].ranges).toEqual([{ r1: 5, c1: 0, r2: 9, c2: 0 }]);
    expect(clearConditional(wb, 0, null).sheets[0].conditional).toEqual([]);
  });

  it("메모: 쓰기 · 고치기 · 지우기", () => {
    let wb = setNote(book(), 0, 2, 1, "확인", "나");
    wb = setNote(wb, 0, 0, 0, "처음", "나");
    expect(wb.sheets[0].notes?.map((n) => n.text)).toEqual(["처음", "확인"]);
    wb = setNote(wb, 0, 2, 1, "다시 확인", "다른 사람");
    expect(wb.sheets[0].notes?.[1]).toEqual({ row: 2, col: 1, author: "나", text: "다시 확인" });
    wb = setNote(wb, 0, 0, 0, null, "");
    expect(wb.sheets[0].notes?.length).toBe(1);
    expect(wb.sheets[0].notesEdited).toBe(true);
  });
});

describe("수식 자동 완성", () => {
  it("치는 함수 이름 · 들어 있는 함수와 인수 차례", () => {
    expect(suggest("vl").map((f) => f.name)).toContain("VLOOKUP");
    expect(formulaContext("=SU")).toEqual({ typing: "SU", typingStart: 1, inside: null });
    expect(formulaContext("=IF(A1>0,SUM(B1:B3),")).toEqual({ typing: null, typingStart: 20, inside: { name: "IF", arg: 2 } });
    expect(formulaContext('=IF(A1="a,b",')).toMatchObject({ inside: { name: "IF", arg: 1 } });
    expect(formulaContext("=A1+B2").typing).toBe(null);
  });
});

describe("F4 절대 참조", () => {
  it("A1 → $A$1 → A$1 → $A1 → A1, 범위는 함께", () => {
    let t = "=SUM(A1)+B2";
    const seen: string[] = [];
    for (let i = 0; i < 4; i++) {
      const r = toggleAbsolute(t, 7)!;
      t = r.text;
      seen.push(t);
    }
    expect(seen).toEqual(["=SUM($A$1)+B2", "=SUM(A$1)+B2", "=SUM($A1)+B2", "=SUM(A1)+B2"]);
    expect(toggleAbsolute("=A1:B3*2", 6)).toEqual({ text: "=$A$1:$B$3*2", start: 1, end: 10 });
    expect(toggleAbsolute("=B2+C3", 6)?.text).toBe("=B2+$C$3");
    expect(toggleAbsolute('="A1"&C1', 3)).toBeNull();
    expect(toggleAbsolute("=SUM(", 5)).toBeNull();
    expect(toggleAbsolute("=매출!D2", 6)?.text).toBe("=매출!$D$2");
  });
});
