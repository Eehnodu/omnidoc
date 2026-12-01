import { existsSync, readFileSync, writeFileSync } from "fs";
import { describe, expect, it } from "vitest";
import { inflate, readZip } from "../../component/viewer/slide/zip";
import { type Book, convertWorkbookStream, convertXls, decodeFormula, XLS_ENCRYPTED, XLS_TOO_OLD, xlsToXlsx } from "./xls";

const DIR = "test_file/private/legacy";
const read = (p: string) => new Uint8Array(readFileSync(p));

async function unzip(bytes: Uint8Array): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const dec = new TextDecoder();
  for (const e of readZip(bytes)) out.set(e.name, dec.decode(await inflate(e)));
  return out;
}

// ── 합성 BIFF8 레코드 ──
const u16 = (v: number) => [v & 255, (v >> 8) & 255];
const u32 = (v: number) => [v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255];
const f64 = (v: number) => {
  const b = new DataView(new ArrayBuffer(8));
  b.setFloat64(0, v, true);
  return Array.from(new Uint8Array(b.buffer));
};
const ascii = (s: string) => Array.from(s, (c) => c.charCodeAt(0));
const utf16 = (s: string) => Array.from(s).flatMap((c) => u16(c.charCodeAt(0)));
const rec = (type: number, body: number[]) => [...u16(type), ...u16(body.length), ...body];
const bof = (dt: number, ver = 0x0600) => rec(0x0809, [...u16(ver), ...u16(dt), ...u16(0), ...u16(0), ...u32(0), ...u32(0)]);
const EOF = rec(0x000a, []);
const FONT = rec(0x0031, [...u16(200), ...u16(0), ...u16(0x7fff), ...u16(400), ...u16(0), 0, 0, 0, 0, 5, 0, ...ascii("Arial")]);
const XF = rec(0x00e0, [...u16(0), ...u16(0), ...u16(1), 0x20, 0, 0, 0, ...u32(0), ...u32(0), ...u16(0)]);

function workbook(globalsExtra: number[][], sheetRecs: number[][], sst?: number[][]): Uint8Array {
  const head = [bof(5), ...globalsExtra, FONT, XF, ...(sst ?? [])];
  const headLen = head.reduce((n, r) => n + r.length, 0);
  const sheetName = [4, 0, ...ascii("Data")];
  const bsLen = 4 + 4 + 2 + sheetName.length;
  const offset = headLen + bsLen + EOF.length;
  const bs = rec(0x0085, [...u32(offset), 0, 0, ...sheetName]);
  const all = [...head, bs, EOF, bof(0x10), ...sheetRecs, EOF].flat();
  return Uint8Array.from(all);
}

describe("BIFF8 → XLSX: 합성 레코드", () => {
  it("SST 문자열이 CONTINUE 경계에서 압축 · UTF-16 을 바꿔도 이어 읽고, 리치 텍스트 실행 정보는 건너뛴다", async () => {
    // s0 "Hello" (8비트) · s1 "가나" (UTF-16) + CONTINUE [플래그 0] "AB" · s2 리치 "xyz" (실행 1개)
    const sst = rec(0x00fc, [...u32(3), ...u32(3), ...u16(5), 0, ...ascii("Hello"), ...u16(4), 1, ...utf16("가나")]);
    const cont = rec(0x003c, [0x00, ...ascii("AB"), ...u16(3), 0x08, ...u16(1), ...ascii("xyz"), ...u16(1), ...u16(0)]);
    const cells = [0, 1, 2].map((i) => rec(0x00fd, [...u16(i), ...u16(0), ...u16(0), ...u32(i)]));
    const out = await unzip((await convertWorkbookStream(workbook([], cells, [sst, cont]))).bytes);
    const ss = out.get("xl/sharedStrings.xml")!;
    expect(ss).toContain("<t>Hello</t>");
    expect(ss).toContain("<t>가나AB</t>");
    expect(ss).toMatch(/<si><r><t>x<\/t><\/r><r><rPr>.*<\/rPr><t>yz<\/t><\/r><\/si>/);
    const sheet = out.get("xl/worksheets/sheet1.xml")!;
    expect(sheet).toContain('<c r="A3" t="s"><v>2</v></c>');
  });

  it("NUMBER · RK (정수 · 100으로 나눔) · BOOLERR · 수식 캐시 값 · STRING 레코드", async () => {
    const cells = [
      rec(0x0203, [...u16(0), ...u16(0), ...u16(0), ...f64(1.25)]),
      rec(0x027e, [...u16(0), ...u16(1), ...u16(0), ...u32((7 << 2) | 2)]),
      rec(0x027e, [...u16(0), ...u16(2), ...u16(0), ...u32((1234 << 2) | 3)]),
      rec(0x0205, [...u16(0), ...u16(3), ...u16(0), 1, 0]),
      rec(0x0205, [...u16(0), ...u16(4), ...u16(0), 0x07, 1]),
      // B2 = B1*2 (캐시 14)
      rec(0x0006, [...u16(1), ...u16(1), ...u16(0), ...f64(14), ...u16(0), ...u32(0), ...u16(9), 0x44, ...u16(0), ...u16(1 | 0xc000), 0x1e, ...u16(2), 0x05]),
      // C2 = "hi" (문자열 결과 → STRING)
      rec(0x0006, [...u16(1), ...u16(2), ...u16(0), 0, 0, 0, 0, 0, 0, 0xff, 0xff, ...u16(0), ...u32(0), ...u16(5), 0x17, 2, 0, ...ascii("hi")]),
      rec(0x0207, [...u16(2), 0, ...ascii("hi")]),
      // D2: 알 수 없는 토큰 → 캐시 값만
      rec(0x0006, [...u16(1), ...u16(3), ...u16(0), ...f64(5), ...u16(0), ...u32(0), ...u16(1), 0x18]),
    ];
    const res = await convertWorkbookStream(workbook([], cells));
    const sheet = (await unzip(res.bytes)).get("xl/worksheets/sheet1.xml")!;
    expect(sheet).toContain('<c r="A1"><v>1.25</v></c>');
    expect(sheet).toContain('<c r="B1"><v>7</v></c>');
    expect(sheet).toContain('<c r="C1"><v>12.34</v></c>');
    expect(sheet).toContain('<c r="D1" t="b"><v>1</v></c>');
    expect(sheet).toContain('<c r="E1" t="e"><v>#DIV/0!</v></c>');
    expect(sheet).toContain('<c r="B2"><f>B1*2</f><v>14</v></c>');
    expect(sheet).toContain('<c r="C2" t="str"><f>&quot;hi&quot;</f><v>hi</v></c>');
    expect(sheet).toContain('<c r="D2"><v>5</v></c>');
    expect(res.formulas).toMatchObject({ total: 3, converted: 2 });
  });

  it("XFEXT 의 RGB 채우기 · 글자 색과 큰 들여쓰기를 옮긴다 (테마가 없으면 테마 색은 색 번호로)", async () => {
    const xfFill = rec(0x00e0, [...u16(0), ...u16(0), ...u16(1), 0x20, 0, 0, 0, ...u32(0), ...u32(1 << 26), ...u16(10 | (9 << 7))]);
    const color = (type: number, value: number) => [...u16(type), ...u16(0), ...u32(value), 0, 0, 0, 0, 0, 0, 0, 0];
    const ext = rec(0x087d, [...u16(0x087d), ...new Array(10).fill(0), ...u16(0), ...u16(0), ...u16(0), ...u16(3), ...u16(4), ...u16(20), ...color(2, 0x563412), ...u16(13), ...u16(20), ...color(3, 4), ...u16(15), ...u16(6), ...u16(18)]);
    const res = await convertWorkbookStream(workbook([xfFill, ext], [rec(0x0201, [...u16(0), ...u16(0), ...u16(0)])]));
    const styles = (await unzip(res.bytes)).get("xl/styles.xml")!;
    expect(styles).toContain('<patternFill patternType="solid"><fgColor rgb="FF123456"/>');
    expect(styles).toContain('indent="18"');
    // 테마 부분이 없으니 테마 글자 색은 쓰지 않는다
    expect(styles).not.toContain("theme=");
  });

  it("암호 (FILEPASS) 는 정해진 오류, BIFF5 는 알기 쉬운 오류", async () => {
    await expect(convertWorkbookStream(workbook([rec(0x002f, [...u16(1), ...new Array(52).fill(0)])], []))).rejects.toThrow(XLS_ENCRYPTED);
    const biff5 = Uint8Array.from([...bof(5, 0x0500), ...EOF]);
    await expect(convertWorkbookStream(biff5)).rejects.toThrow(XLS_TOO_OLD);
    await expect(convertXls(Uint8Array.from(rec(0x0409, [0, 0, 0x10, 0, 0, 0])))).rejects.toThrow(XLS_TOO_OLD);
  });
});

describe("Rgce → A1 수식 텍스트", () => {
  const book: Book = {
    sheets: [
      { name: "Data", state: 0, dt: 0, offset: 0 },
      { name: "한글 시트", state: 0, dt: 0, offset: 0 },
    ],
    supbooks: [
      { kind: "self", names: [] },
      { kind: "addin", names: ["EOMONTH"] },
      { kind: "external", names: [] },
    ],
    xti: [
      { sup: 0, first: 0, last: 0 },
      { sup: 0, first: 1, last: 1 },
      { sup: 1, first: -2, last: -2 },
      { sup: 0, first: 0, last: 1 },
      { sup: 2, first: 0, last: 0 },
    ],
    names: [{ name: "_xlfn.IFERROR", itab: 0, hidden: true, builtin: false, macro: true, rgce: new Uint8Array(), extra: new Uint8Array() }],
  };
  const f = (rgce: number[], extra: number[] = [], row = 0, col = 0, rel = false) => decodeFormula(Uint8Array.from(rgce), Uint8Array.from(extra), { book, row, col, rel });
  const REL = 0xc000;

  it("참조 · 영역 · 절대/상대 · 전체 열/행 · 다른 시트", () => {
    expect(f([0x24, ...u16(2), ...u16(3)])).toBe("$D$3");
    expect(f([0x24, ...u16(2), ...u16(3 | 0x4000)])).toBe("D$3");
    expect(f([0x25, ...u16(0), ...u16(0xffff), ...u16(1 | REL), ...u16(1 | REL)])).toBe("B:B");
    expect(f([0x25, ...u16(1), ...u16(1), ...u16(0), ...u16(0xff)])).toBe("$2:$2");
    expect(f([0x3b, ...u16(1), ...u16(0), ...u16(1), ...u16(0), ...u16(1)])).toBe("'한글 시트'!$A$1:$B$2");
    expect(f([0x3a, ...u16(3), ...u16(0), ...u16(25 | REL)])).toBe("'Data:한글 시트'!Z1");
    expect(() => f([0x3a, ...u16(4), ...u16(0), ...u16(0)])).toThrow();
  });

  it("공유 수식 RefN · AreaN 은 셀 위치에서 상대로 푼다", () => {
    // 기준 F6 (5,5) 에서 행 -1 · 열 -1 → E5
    expect(f([0x4c, ...u16(0xffff), ...u16(0xff | REL)], [], 5, 5)).toBe("E5");
    expect(f([0x2d, ...u16(0), ...u16(2), ...u16(0 | REL), ...u16(0)], [], 3, 2)).toBe("C4:$A$3");
  });

  it("연산자 · 괄호 · 함수 (고정 · 가변 · SUM 속성 · 추가 기능 · _xlfn) · 상수 배열", () => {
    // (1+2)*3
    expect(f([0x1e, ...u16(1), 0x1e, ...u16(2), 0x03, 0x15, 0x1e, ...u16(3), 0x05])).toBe("(1+2)*3");
    // -A1^2+10%
    expect(f([0x44, ...u16(0), ...u16(REL), 0x1e, ...u16(2), 0x07, 0x13, 0x1e, ...u16(10), 0x14, 0x03])).toBe("-A1^2+10%");
    // ROUND(PI(),3)
    expect(f([0x41, ...u16(19), 0x1e, ...u16(3), 0x41, ...u16(27)])).toBe("ROUND(PI(),3)");
    // SUM(A1:A3) via tAttrSum
    expect(f([0x25, ...u16(0), ...u16(2), ...u16(REL), ...u16(REL), 0x19, 0x10, ...u16(0)])).toBe("SUM(A1:A3)");
    // EOMONTH(A1,1) — NameX (추가 기능) + FuncVar 255
    expect(f([0x39, ...u16(2), ...u16(1), ...u16(0), 0x44, ...u16(0), ...u16(REL), 0x1e, ...u16(1), 0x22, 3, ...u16(255)])).toBe("EOMONTH(A1,1)");
    // IFERROR(1/0,"e") — Name "_xlfn.IFERROR" + FuncVar 255 → 접두사 없이
    expect(f([0x23, ...u32(1), 0x1e, ...u16(1), 0x1e, ...u16(0), 0x06, 0x17, 1, 0, ...ascii("e"), 0x22, 3, ...u16(255)])).toBe('IFERROR(1/0,"e")');
    // {1,"a";TRUE,#N/A}
    const arr = [1, ...u16(1), 0x01, ...f64(1), 0x02, ...u16(1), 0, ...ascii("a"), 0x04, 1, 0, 0, 0, 0, 0, 0, 0, 0x10, 0x2a, 0, 0, 0, 0, 0, 0, 0];
    expect(f([0x60, 0, 0, 0, 0, 0, 0, 0], arr)).toBe('{1,"a";TRUE,#N/A}');
    // 문자열 안 따옴표, 오류 · 불 상수
    expect(f([0x17, 4, 0, ...ascii('a"b"'), 0x1c, 0x2a, 0x08, 0x1d, 1, 0x08])).toBe('"a""b"""&#N/A&TRUE');
  });
});

describe("실제 파일", () => {
  it("공개 표본 sample.xls 를 바꾼다", async () => {
    const res = await convertXls(read("test_file/sample.xls"));
    const out = await unzip(res.bytes);
    expect(out.has("[Content_Types].xml")).toBe(true);
    expect(out.get("xl/workbook.xml")).toMatch(/<sheet name="[^"]+" sheetId="1"/);
    expect(out.get("xl/styles.xml")).toContain("<cellXfs");
    expect(out.get("xl/worksheets/sheet1.xml")).toContain("<sheetData>");
    console.log("sample.xls notes", res.notes, "formulas", res.formulas.total, res.formulas.converted, res.formulas.failed.slice(0, 10));
    if (existsSync(DIR)) writeFileSync(`${DIR}/sample.xls.xlsx`, res.bytes);
  });

  it.runIf(existsSync(`${DIR}/legacy-test.xls`))("Excel 로 만든 시험 파일 (여러 시트 · 한글 · 긴 문자열 · 수식 · 서식)", async () => {
    const res = await convertXls(read(`${DIR}/legacy-test.xls`));
    writeFileSync(`${DIR}/legacy-test.xls.xlsx`, res.bytes);
    console.log("legacy-test notes", res.notes, "formulas", res.formulas.total, res.formulas.converted, res.formulas.failed);
    const out = await unzip(res.bytes);
    const wb = out.get("xl/workbook.xml")!;
    expect(wb).toContain('<sheet name="한글 시트"');
    expect(wb).toMatch(/<sheet name="Hidden" sheetId="\d+" state="hidden"/);
    expect(wb).toMatch(/<sheet name="VeryHidden" sheetId="\d+" state="veryHidden"/);
    expect(wb).toContain('<definedName name="TaxRate">Data!$B$2</definedName>');
    const ss = out.get("xl/sharedStrings.xml")!;
    const long = [...ss.matchAll(/<t>([가-힣]{5000})<\/t>/g)];
    expect(long.length).toBe(1);
    expect(ss).toContain("<t>" + "ABCDEFGHIJKLMNOPQRSTUVWXYZ".repeat(346) + "ABCD</t>");
    expect(ss).toContain("Item 2999 ");
    expect(res.formulas.failed).toEqual([]);
    expect(xlsToXlsx).toBeTypeOf("function");
  });

  it.runIf(existsSync(`${DIR}/legacy-1904.xls`))("1904 날짜 체계", async () => {
    const bytes = await xlsToXlsx(read(`${DIR}/legacy-1904.xls`));
    writeFileSync(`${DIR}/legacy-1904.xls.xlsx`, bytes);
    const out = await unzip(bytes);
    expect(out.get("xl/workbook.xml")).toContain('<workbookPr date1904="1"/>');
    expect(out.get("xl/worksheets/sheet1.xml")).toContain("<f>A1+1</f>");
  });
});
