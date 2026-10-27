import { describe, expect, it } from "vitest";
import { Sheet, Workbook } from "../../../../types/sheet";
import { getCell, setInput } from "../model";
import { r1c1ToA1, a1ToR1c1 } from "./excel";
import { runImmediate, runMacro } from "./index";

function book(rows: string[][], code: string): Workbook {
  const sheet: Sheet = { name: "Sheet1", part: "", sheetId: 1, rows: [], cols: [], defaultColWidth: 8.43, defaultRowHeight: 15, merges: [], showGrid: true };
  let wb: Workbook = { sheets: [sheet], styles: [{ font: { name: "맑은 고딕", size: 11 }, indent: 0, rotation: 0, numFmt: "General" }], originalStyles: 1, active: 0, defaultFont: { name: "맑은 고딕", size: 11 }, images: {}, macros: [{ name: "Module1", kind: "standard", code }] };
  rows.forEach((row, r) => row.forEach((t, c) => t !== "" && (wb = setInput(wb, 0, r, c, t))));
  return wb;
}

const sel = { rg: { r1: 0, c1: 0, r2: 0, c2: 0 }, cell: { r: 0, c: 0 } };
function run(wb: Workbook, name: string, msgs: string[] = []) {
  const out = runMacro({ wb, active: 0, sel, fileName: "테스트.xlsm", ui: { msgbox: (t) => (msgs.push(t), 1), inputbox: () => "입력값" } }, name);
  if (out.error) throw new Error(out.error.message + " @" + out.error.line);
  return out;
}
const v = (wb: Workbook, r: number, c: number, s = 0) => {
  const x = getCell(wb.sheets[s], r, c)?.value;
  return x && "v" in x ? x.v : null;
};

describe("VBA 실행", () => {
  it("반복 · 칸 쓰기 · WorksheetFunction · MsgBox", () => {
    const msgs: string[] = [];
    const wb = book(
      [],
      `Option Explicit
Sub 채우기()
    Dim i As Long, total As Double
    For i = 1 To 10
        Cells(i, 1).Value = i * 2
    Next i
    Range("B1").Formula = "=SUM(A1:A10)"
    total = Application.WorksheetFunction.Sum(Range("A1:A10"))
    MsgBox "합계: " & total & " / " & Range("B1").Value
End Sub`,
    );
    const out = run(wb, "채우기", msgs);
    expect(v(out.wb, 9, 0)).toBe(20);
    expect(v(out.wb, 0, 1)).toBe(110);
    expect(msgs).toEqual(["합계: 110 / 110"]);
  });

  it("문자열 · Select Case · Do While · 배열 · 사전 · 컬렉션", () => {
    const wb = book(
      [["사과"], ["배"], ["사과"], ["귤"], [""]],
      `Function 등급(n)
    Select Case n
        Case Is >= 90: 등급 = "A"
        Case 80 To 89: 등급 = "B"
        Case 70, 75: 등급 = "C"
        Case Else: 등급 = "F"
    End Select
End Function

Sub 세기()
    Dim d As Object, r As Long, k As Variant, arr() As String, c As New Collection
    Set d = CreateObject("Scripting.Dictionary")
    r = 1
    Do While Cells(r, 1).Value <> ""
        d(Cells(r, 1).Value) = d(Cells(r, 1).Value) + 1
        r = r + 1
    Loop
    r = 1
    For Each k In d.Keys
        Cells(r, 2).Value = k
        Cells(r, 3).Value = d(k)
        r = r + 1
    Next
    ReDim arr(0)
    arr(0) = "가"
    ReDim Preserve arr(2)
    arr(1) = "나": arr(2) = "다"
    Range("D1").Value = Join(arr, "-")
    Range("D2").Value = UBound(Split("a,b,c", ","))
    Range("D3").Value = 등급(95) & 등급(85) & 등급(75) & 등급(10)
    Range("D4").Value = UCase(Left("hello", 3)) & Mid("abcdef", 2, 3) & Right("xyz", 1) & Len("한글")
    Range("D5").Value = Replace("a-b-c", "-", "+") & InStr("hello", "l") & Trim("  x  ")
    c.Add "하나", "1"
    c.Add "둘"
    Range("D6").Value = c.Count & c("1") & c(2)
    Range("D7").Value = Format(1234.5, "#,##0.00") & "|" & Format(0.25, "0%")
    Range("D8").Value = IIf(3 > 2, "참", "거짓") & (7 \\ 2) & (7 Mod 3) & (2 ^ 3)
    Range("D9").Value = "a" Like "[a-c]" And Not ("x" Like "y*")
End Sub`,
    );
    const out = run(wb, "세기");
    expect(v(out.wb, 0, 1)).toBe("사과");
    expect(v(out.wb, 0, 2)).toBe(2);
    expect(v(out.wb, 2, 1)).toBe("귤");
    expect(v(out.wb, 0, 3)).toBe("가-나-다");
    expect(v(out.wb, 1, 3)).toBe(2);
    expect(v(out.wb, 2, 3)).toBe("ABCF");
    expect(v(out.wb, 3, 3)).toBe("HELbcdz2");
    expect(v(out.wb, 4, 3)).toBe("a+b+c3x");
    expect(v(out.wb, 5, 3)).toBe("2하나둘");
    expect(v(out.wb, 6, 3)).toBe("1,234.50|25%");
    expect(v(out.wb, 7, 3)).toBe("참318");
    expect(v(out.wb, 8, 3)).toBe(true);
  });

  it("서식 · With · End(xlUp) · Offset · R1C1 · 시트 추가", () => {
    const wb = book(
      [["1"], ["2"], ["3"]],
      `Sub 서식()
    Dim last As Long
    last = Cells(Rows.Count, 1).End(xlUp).Row
    With Range("A1:A" & last)
        .Font.Bold = True
        .Interior.Color = RGB(255, 0, 0)
        .NumberFormat = "0.00"
    End With
    Range("A1").Offset(last, 0).Value = "끝"
    Range("B1:B3").FormulaR1C1 = "=RC[-1]*10"
    Worksheets.Add After:=Worksheets(Worksheets.Count)
    ActiveSheet.Name = "결과"
    ActiveSheet.Range("A1").Value = last
    Sheets("Sheet1").Range("C1").Value = Sheets.Count
End Sub`,
    );
    const out = run(wb, "서식");
    const st = out.wb.styles[getCell(out.wb.sheets[0], 0, 0)!.style];
    expect(st.font.bold).toBe(true);
    expect(st.fill).toBe("#FF0000");
    expect(st.numFmt).toBe("0.00");
    expect(v(out.wb, 3, 0)).toBe("끝");
    expect(getCell(out.wb.sheets[0], 2, 1)?.formula).toBe("A3*10");
    expect(v(out.wb, 2, 1)).toBe(30);
    expect(out.wb.sheets[1].name).toBe("결과");
    expect(v(out.wb, 0, 0, 1)).toBe(3);
    expect(v(out.wb, 0, 2)).toBe(2);
    expect(out.active).toBe(1);
  });

  it("오류 처리 · ByRef · Exit · GoTo", () => {
    const wb = book(
      [],
      `Sub 늘리기(ByRef x, ByVal y)
    x = x + 1
    y = y + 1
End Sub

Sub 오류()
    Dim a As Long, b As Long, n As Long
    a = 1: b = 1
    늘리기 a, b
    Range("A1").Value = a & "," & b
    On Error Resume Next
    n = 1 / 0
    Range("A2").Value = Err.Number
    Err.Clear
    On Error GoTo 처리
    n = CLng("글자")
    Range("A3").Value = "안 옴"
    Exit Sub
처리:
    Range("A3").Value = "처리 " & Err.Number
End Sub`,
    );
    const out = run(wb, "오류");
    expect(v(out.wb, 0, 0)).toBe("2,1");
    expect(v(out.wb, 1, 0)).toBe(11);
    expect(v(out.wb, 2, 0)).toBe("처리 13");
  });

  it("런타임 오류는 줄과 함께 알린다", () => {
    const wb = book([], `Sub 나쁨()\n  Dim x\n  x = 1\n  x = x / 0\nEnd Sub`);
    const out = runMacro({ wb, active: 0, sel, fileName: "t" }, "나쁨");
    expect(out.error?.number).toBe(11);
    expect(out.error?.line).toBe(4);
  });

  it("직접 실행 창", () => {
    const wb = book([["5"]], "");
    const out = runImmediate({ wb, active: 0, sel, fileName: "t" }, "? Range(\"A1\").Value * 2");
    expect(out.output).toEqual([" 10"]);
  });

  it("R1C1 ↔ A1", () => {
    expect(r1c1ToA1("=SUM(R[-3]C:R[-1]C)+R1C1", 5, 2)).toBe("=SUM(C3:C5)+$A$1");
    expect(a1ToR1c1("SUM(C3:C5)+$A$1", 5, 2)).toBe("SUM(R[-3]C:R[-1]C)+R1C1");
  });
});
