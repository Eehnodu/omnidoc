import { readFileSync } from "fs";
import { describe, expect, it } from "vitest";
import { Cfb, isCfb } from "./cfb";

const read = (p: string) => new Uint8Array(readFileSync(p));

describe("OLE 복합 파일 읽기", () => {
  it("공개 표본 DOC · XLS · PPT 의 스트림을 꺼낸다", () => {
    const doc = Cfb.open(read("test_file/sample.doc"));
    const xls = Cfb.open(read("test_file/sample.xls"));
    const ppt = Cfb.open(read("test_file/sample.ppt"));
    console.log("doc", doc.entries.map((e) => `${e.path}:${e.size}`).join(" "));
    console.log("xls", xls.entries.map((e) => `${e.path}:${e.size}`).join(" "));
    console.log("ppt", ppt.entries.map((e) => `${e.path}:${e.size}`).join(" "));
    expect(doc.stream("WordDocument")!.length).toBe(doc.entries.find((e) => e.path === "WordDocument")!.size);
    // Word 문서 스트림은 FIB 의 식별자 0xA5EC 로 시작한다
    const wd = doc.stream("WordDocument")!;
    expect(wd[0] | (wd[1] << 8)).toBe(0xa5ec);
    // Excel 통합 문서 스트림은 BOF 레코드 (0x0809) 로 시작한다
    const wb = xls.stream("Workbook") ?? xls.stream("Book")!;
    expect(wb[0] | (wb[1] << 8)).toBe(0x0809);
    // PowerPoint: 현재 사용자 스트림 (작음 → 미니 스트림) 과 문서 스트림
    expect(ppt.stream("Current User")!.length).toBeGreaterThan(0);
    expect(ppt.stream("PowerPoint Document")!.length).toBeGreaterThan(0);
    expect(isCfb(read("test_file/sample.docx"))).toBe(false);
  });

  // 검토 지적: DIFAT 섹터가 자기 자신을 가리키고 FAT 수가 2^32 에 가까우면 끝없이 목록을 늘렸다
  it("DIFAT 고리 · 엉터리 FAT 수에서 멈추지 않는다", () => {
    const bytes = read("test_file/sample.xls").slice();
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    dv.setUint32(0x2c, 0xfffffff0, true); // FAT 섹터 수
    dv.setUint32(0x44, 0, true); // 첫 DIFAT 섹터 = 0
    dv.setUint32(0x48, 0xfffffff0, true); // DIFAT 섹터 수
    dv.setUint32(512 + 127 * 4, 0, true); // 섹터 0 의 '다음 DIFAT' = 자기 자신
    const t0 = Date.now();
    try {
      Cfb.open(bytes);
    } catch {
      // 오류여도 된다 — 끝나기만 하면
    }
    expect(Date.now() - t0).toBeLessThan(3000);
  });
});
