import { describe, expect, it } from "vitest";
import { numbered, outputPath, targetsFor, whyNot } from "./targets";

describe("여러 파일 변환", () => {
  it("모든 문서는 PDF로, 한글 · Word 만 서로 바꾼다", () => {
    for (const f of ["a.hwp", "a.HWPX", "a.docx", "a.doc", "a.xlsx", "a.xls", "a.csv", "a.pptx", "a.ppt"]) expect(whyNot(f, "pdf")).toBeNull();
    expect(whyNot("a.hwp", "docx")).toBeNull();
    expect(whyNot("a.hwp", "hwpx")).toBeNull();
    expect(whyNot("a.doc", "hwp")).toBeNull();
    expect(whyNot("a.hwp", "hwp")).toMatch("같은 형식");
    expect(whyNot("a.xlsx", "hwp")).toMatch("PDF · CSV로만");
    expect(whyNot("a.pptx", "docx")).toMatch("PDF · TXT로만");
    expect(whyNot("a.zip", "pdf")).toMatch("바꿀 수 없는");
  });

  it("글 · 표 · 그림으로도 바꾼다", () => {
    for (const t of ["txt", "md", "html"] as const) expect(whyNot("a.hwp", t)).toBeNull();
    expect(whyNot("a.xlsx", "csv")).toBeNull();
    expect(whyNot("a.csv", "csv")).toMatch("같은 형식");
    expect(whyNot("a.pptx", "txt")).toBeNull();
    for (const t of ["docx", "txt", "png", "jpg"] as const) expect(whyNot("a.pdf", t)).toBeNull();
    expect(whyNot("a.pdf", "hwp")).toMatch("DOCX · TXT · PNG · JPG로만");
    expect(whyNot("a.docx", "png")).toMatch("로만");
  });

  it("PDF 는 하나로 묶을 때만 PDF 로 넣는다", () => {
    expect(whyNot("a.pdf", "pdf")).toMatch("이미 PDF");
    expect(whyNot("a.pdf", "pdf", true)).toBeNull();
  });

  it("넣은 파일에 맞는 형식만 고르게 한다", () => {
    expect(targetsFor(["a.xlsx"])).toEqual(["pdf", "csv"]);
    expect(targetsFor(["a.pdf"])).toEqual(["docx", "txt", "png", "jpg"]);
    expect(targetsFor(["a.hwp", "b.pdf"])).toEqual(["pdf", "docx", "hwpx", "txt", "md", "html", "png", "jpg"]);
  });

  it("결과 경로는 이름을 지키고 확장자만 바꾼다", () => {
    expect(outputPath("C:\\문서\\보고서 v1.2.hwp", "pdf", null)).toBe("C:\\문서\\보고서 v1.2.pdf");
    expect(outputPath("C:\\문서\\보고서.hwp", "docx", "D:\\결과\\")).toBe("D:\\결과\\보고서.docx");
    expect(outputPath("/Users/me/보고서.docx", "hwpx", "/tmp/out")).toBe("/tmp/out/보고서.hwpx");
    expect(numbered("C:\\a.b\\보고서.png", "2")).toBe("C:\\a.b\\보고서_2.png");
    expect(numbered("/tmp/표.csv", "1/4분기")).toBe("/tmp/표_1_4분기.csv");
  });
});
