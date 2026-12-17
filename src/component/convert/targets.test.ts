import { describe, expect, it } from "vitest";
import { outputPath, whyNot } from "./targets";

describe("여러 파일 변환", () => {
  it("모든 문서는 PDF로, 한글 · Word 만 서로 바꾼다", () => {
    for (const f of ["a.hwp", "a.HWPX", "a.docx", "a.doc", "a.xlsx", "a.xls", "a.csv", "a.pptx", "a.ppt"]) expect(whyNot(f, "pdf")).toBeNull();
    expect(whyNot("a.hwp", "docx")).toBeNull();
    expect(whyNot("a.hwp", "hwpx")).toBeNull();
    expect(whyNot("a.doc", "hwp")).toBeNull();
    expect(whyNot("a.hwp", "hwp")).toMatch("같은 형식");
    expect(whyNot("a.xlsx", "hwp")).toMatch("PDF로만");
    expect(whyNot("a.pptx", "docx")).toMatch("PDF로만");
    expect(whyNot("a.pdf", "pdf")).toMatch("바꿀 수 없는");
  });

  it("결과 경로는 이름을 지키고 확장자만 바꾼다", () => {
    expect(outputPath("C:\\문서\\보고서 v1.2.hwp", "pdf", null)).toBe("C:\\문서\\보고서 v1.2.pdf");
    expect(outputPath("C:\\문서\\보고서.hwp", "docx", "D:\\결과\\")).toBe("D:\\결과\\보고서.docx");
    expect(outputPath("/Users/me/보고서.docx", "hwpx", "/tmp/out")).toBe("/tmp/out/보고서.hwpx");
  });
});
