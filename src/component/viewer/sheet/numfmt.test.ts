import { describe, expect, it } from "vitest";
import { dateToSerial, formatNumber, formatText, formatValue, isDateFormat, serialToParts } from "./numfmt";

const f = (v: number, code: string) => formatNumber(v, code).text;

describe("숫자 모양", () => {
  it("일반", () => {
    expect(f(12900000, "General")).toBe("12900000");
    expect(f(0.1 + 0.2, "General")).toBe("0.3");
    expect(f(-3.5, "General")).toBe("-3.5");
    expect(f(123456789012, "General")).toBe("1.23457E+11");
    expect(f(0, "General")).toBe("0");
  });

  it("자리 · 쉼표 · 소수", () => {
    expect(f(1234567.891, "#,##0")).toBe("1,234,568");
    expect(f(1234.5, "#,##0.00")).toBe("1,234.50");
    expect(f(0.5, "0.00")).toBe("0.50");
    expect(f(0.5, "#.##")).toBe(".5");
    expect(f(-1234.5, "#,##0.00;[Red](#,##0.00)")).toBe("(1,234.50)");
    expect(formatNumber(-1234.5, "#,##0.00;[Red](#,##0.00)").color).toBe("#FF0000");
    expect(f(-5, "0")).toBe("-5");
    expect(f(1500000, "#,##0,")).toBe("1,500");
    expect(f(42, "000")).toBe("042");
  });

  it("통화 · 백분율 · 지수 · 분수", () => {
    expect(f(1209000, '"₩"#,##0')).toBe("₩1,209,000");
    expect(f(1234, "[$₩-412]#,##0")).toBe("₩1,234");
    expect(f(0.0336, "0.0%")).toBe("3.4%");
    expect(f(0.5, "0%")).toBe("50%");
    expect(f(123456789, "0.00E+00")).toBe("1.23E+08");
    expect(f(1.25, "# ?/?")).toBe("1 1/4");
    expect(f(0.5, "?/?")).toBe("1/2");
  });

  it("회계 · 0 구역", () => {
    const acct = '_-* #,##0_-;\\-* #,##0_-;_-* "-"_-;_-@_-';
    expect(f(1234, acct).trim()).toBe("1,234");
    expect(f(0, acct).trim()).toBe("-");
    expect(f(-50, acct).trim()).toBe("-50");
  });

  it("날짜 · 시간", () => {
    expect(f(46057, "yyyy-mm-dd")).toBe("2026-02-04");
    expect(f(46057, 'yyyy"년" m"월" d"일"')).toBe("2026년 2월 4일");
    expect(f(0.75, "h:mm AM/PM")).toBe("6:00 PM");
    expect(f(0.75, "hh:mm:ss")).toBe("18:00:00");
    expect(f(1.5, "[h]:mm")).toBe("36:00");
    expect(f(46057, "mmm d, yyyy")).toBe("Feb 4, 2026");
    expect(f(46057, "yyyy-mm-dd (aaa)")).toBe("2026-02-04 (수)");
    expect(f(46057.5, "yyyy-mm-dd h:mm")).toBe("2026-02-04 12:00");
    expect(isDateFormat("yyyy-mm-dd")).toBe(true);
    expect(isDateFormat("#,##0")).toBe(false);
  });

  it("날짜 일련번호", () => {
    expect(serialToParts(1).slice(0, 3)).toEqual([1900, 1, 1]);
    expect(serialToParts(60).slice(0, 3)).toEqual([1900, 2, 29]);
    expect(serialToParts(61).slice(0, 3)).toEqual([1900, 3, 1]);
    expect(dateToSerial(2026, 2, 4)).toBe(46057);
    expect(dateToSerial(1900, 1, 1)).toBe(1);
  });

  it("글 · 기타 값", () => {
    expect(formatText("00123", "@").text).toBe("00123");
    expect(formatText("abc", '0;-0;0;"[" @ "]"').text).toBe("[ abc ]");
    expect(formatValue({ t: "bool", v: true }, "General").text).toBe("TRUE");
    expect(formatValue({ t: "error", v: "#DIV/0!" }, "0.00").text).toBe("#DIV/0!");
  });
});
