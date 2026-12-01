import { existsSync, readFileSync } from "fs";
import { describe, expect, it } from "vitest";
import { inflate, readZip } from "../../component/viewer/slide/zip";
import { docToDocx, inspectDoc } from "./doc";

const read = (p: string) => new Uint8Array(readFileSync(p));

/** .docx 안의 부분들을 글로 */
async function parts(docx: Uint8Array): Promise<Map<string, string>> {
  const m = new Map<string, string>();
  const dec = new TextDecoder();
  for (const e of readZip(docx)) m.set(e.name, e.name.startsWith("word/media/") ? `${e.size}` : dec.decode(await inflate(e)));
  return m;
}

/** 태그를 뺀 글 */
const plain = (xml: string | undefined) => (xml ?? "").replace(/<[^>]+>/g, "");

/** 아주 단순한 XML 짜임 검사: 여는 · 닫는 태그 짝 */
function wellFormed(xml: string): boolean {
  const body = xml.replace(/<\?xml[^>]*\?>/, "");
  const stack: string[] = [];
  const re = /<(\/?)([A-Za-z_][\w:.-]*)((?:\s+[\w:.-]+="[^"]*")*)\s*(\/?)>/g;
  let last = 0;
  for (let m = re.exec(body); m; m = re.exec(body)) {
    if (/[<>]/.test(body.slice(last, m.index))) return false;
    last = re.lastIndex;
    if (m[4]) continue;
    if (m[1]) {
      if (stack.pop() !== m[2]) return false;
    } else stack.push(m[2]);
  }
  return stack.length === 0 && !/[<>]/.test(body.slice(last));
}

/** WordDocument 스트림의 FIB 자리 (섹터 시작에서 0xA5EC 를 찾는다) */
function fibOffset(b: Uint8Array): number {
  for (let o = 512; o + 0x20 < b.length; o += 512) if (b[o] === 0xec && b[o + 1] === 0xa5 && b[o + 3] === 0) return o;
  return -1;
}

describe("Word 97-2003 (.doc) → .docx", () => {
  it("공개 표본의 글 · 표 · 목록 · 스타일을 옮긴다", async () => {
    const docx = await docToDocx(read("test_file/sample.doc"));
    const p = await parts(docx);
    for (const name of ["[Content_Types].xml", "_rels/.rels", "word/document.xml", "word/styles.xml", "word/settings.xml", "word/_rels/document.xml.rels"]) {
      expect(p.has(name), name).toBe(true);
    }
    for (const [name, xml] of p) if (name.endsWith(".xml") || name.endsWith(".rels")) expect(wellFormed(xml), name).toBe(true);
    const doc = p.get("word/document.xml")!;
    expect(doc).toContain("omnidoc 테스트 문서");
    expect(doc).toContain("TXT · MD · CSV 뷰어");
    // 표 1개, 4행 3열
    expect(doc.match(/<w:tbl>/g)?.length).toBe(1);
    expect(doc.match(/<w:tr>/g)?.length).toBe(4);
    expect(doc.match(/<w:tc>/g)?.length).toBe(12);
    // 가운데 · 오른쪽 정렬, 굵게 · 기울임
    expect(doc).toMatch(/<w:jc w:val="center"\/>.*가운데 정렬 문단/);
    expect(doc).toMatch(/<w:jc w:val="right"\/>.*오른쪽 정렬 문단/);
    expect(doc).toMatch(/<w:b\/>.*굵게/);
    expect(doc).toMatch(/<w:i\/>.*기울임/);
    // 목록: 글머리 스타일 (스타일에 번호가 붙어 있다)
    const styles = p.get("word/styles.xml")!;
    expect(doc.match(/<w:pStyle w:val="ListBullet"\/>/g)?.length).toBe(3);
    expect(styles).toMatch(/w:styleId="ListBullet">.*?<w:numPr><w:ilvl w:val="0"\/><w:numId w:val="1"\/><\/w:numPr>/);
    expect(p.get("word/numbering.xml")).toMatch(/<w:abstractNum w:abstractNumId="0">.*<w:numFmt w:val="bullet"\/>.*<w:num w:numId="1"><w:abstractNumId w:val="0"\/>/);
    // 내장 스타일은 영어 이름으로 (Word 가 내장 스타일로 알아본다)
    expect(styles).toContain('<w:name w:val="heading 1"/>');
    expect(styles).toContain('<w:style w:type="paragraph" w:default="1" w:styleId="Normal">');
    expect(styles).toContain('w:styleId="TableNormal"');
    // 글 순서: 본문 글자가 모두 남는다
    const text = doc.replace(/<w:tab\/>/g, "\t").replace(/<[^>]+>/g, "");
    const src = inspectDoc(read("test_file/sample.doc")).text.replace(/[\r\u0007]/g, "");
    expect(text.replace(/\s/g, "")).toBe(src.replace(/\s/g, "").replace(/&/g, "&amp;"));
  });

  it("구조 요약: FIB 판 · 조각 · 스타일 · 글꼴", () => {
    const i = inspectDoc(read("test_file/sample.doc"));
    expect(i.nFib).toBeGreaterThanOrEqual(0xc1);
    expect(i.pieces).toBeGreaterThan(0);
    expect(i.styles.find((s) => s!.sti === 1)?.stk).toBe(1);
    expect(i.fonts).toContain("맑은 고딕");
  });

  it("암호가 걸린 파일은 알기 쉬운 오류", async () => {
    const b = read("test_file/sample.doc");
    const o = fibOffset(b);
    expect(o).toBeGreaterThan(0);
    b[o + 0x0b] |= 0x01; // fEncrypted (flags 0x0100)
    await expect(docToDocx(b)).rejects.toThrow("암호가 걸린 Word 97-2003 파일은 열 수 없습니다");
  });

  it("Word 6/95 이하 판은 알기 쉬운 오류", async () => {
    const b = read("test_file/sample.doc");
    const o = fibOffset(b);
    b[o + 2] = 0x68; // nFib = Word 95
    b[o + 3] = 0x00;
    await expect(docToDocx(b)).rejects.toThrow(/Word 6\.0\/95 이하/);
  });

  it("OLE 파일이 아니거나 Word 스트림이 없으면 오류", async () => {
    await expect(docToDocx(new TextEncoder().encode("plain text, not a doc"))).rejects.toThrow(/Word 97-2003/);
    await expect(docToDocx(read("test_file/sample.xls"))).rejects.toThrow(/WordDocument/);
  });

  const made = "test_file/private/legacy/doc-test.doc";
  it.skipIf(!existsSync(made))("Word 로 만든 시험 파일: 제목 · 표 · 목록 · 그림 · 링크 · 각주 · 머리말 · 구역", async () => {
    const p = await parts(await docToDocx(read(made)));
    for (const [name, xml] of p) if (name.endsWith(".xml") || name.endsWith(".rels")) expect(wellFormed(xml), name).toBe(true);
    const doc = p.get("word/document.xml")!;
    expect(doc).toContain('<w:pStyle w:val="Heading1"/>');
    expect(doc).toContain('<w:pStyle w:val="Heading2"/>');
    expect(doc.match(/<w:tbl>/g)?.length).toBe(1);
    expect(doc.match(/<w:tc>/g)?.length).toBe(6);
    expect(doc).toContain('<w:br w:type="page"/>');
    expect(doc.match(/<wp:inline /g)?.length).toBe(1);
    expect([...p.keys()].some((k) => /^word\/media\/image1\.png$/.test(k))).toBe(true);
    expect(doc).toMatch(/<w:hyperlink r:id="rId\d+"[^>]*>(?:(?!<\/w:hyperlink>).)*예시(?:(?!<\/w:hyperlink>).)*<\/w:hyperlink>/);
    expect(p.get("word/_rels/document.xml.rels")).toContain('Target="https://example.com/omnidoc?a=1&amp;b=2" TargetMode="External"');
    expect(doc).toContain("<w:footnoteReference ");
    expect(plain(p.get("word/footnotes.xml"))).toContain("각주 내용입니다");
    expect([...p.values()].some((x) => x.includes("<w:hdr ") && plain(x).includes("머리말 Header 시험"))).toBe(true);
    expect([...p.values()].some((x) => x.includes("<w:ftr ") && x.includes('w:instr=" PAGE '))).toBe(true);
    expect(doc.match(/<w:sectPr>/g)?.length).toBe(2);
    expect(doc).toContain('w:orient="landscape"');
    expect(doc.match(/<w:numPr><w:ilvl w:val="0"\/><w:numId w:val="[1-9]/g)?.length).toBe(5);
    expect(inspectDoc(read(made)).pieces).toBeGreaterThan(1);
  });

  const format = "test_file/private/legacy/doc-format.doc";
  it.skipIf(!existsSync(format))("Word 로 만든 시험 파일: 글자 · 문단 서식, 여러 단계 목록, 목차 필드, 단, 첫 쪽 머리말", async () => {
    const p = await parts(await docToDocx(read(format)));
    for (const [name, xml] of p) if (name.endsWith(".xml") || name.endsWith(".rels")) expect(wellFormed(xml), name).toBe(true);
    const doc = p.get("word/document.xml")!;
    // 목차: 여러 문단에 걸친 필드는 fldChar 로, 안의 PAGEREF 는 단순 필드로
    expect(doc).toMatch(/<w:fldChar w:fldCharType="begin"\/><\/w:r><w:r><w:instrText xml:space="preserve"> TOC \\o &quot;1-3&quot; <\/w:instrText>/);
    expect(doc.match(/w:fldCharType="begin"/g)?.length).toBe(doc.match(/w:fldCharType="end"/g)?.length);
    expect(doc).toContain('w:instr=" PAGEREF _Toc');
    expect(doc).toContain('<w:sym w:font="Wingdings" w:char="F04A"/>');
    expect(doc).toContain('<w:vertAlign w:val="superscript"/>');
    expect(doc).toContain('<w:highlight w:val="yellow"/>');
    expect(doc).toContain('<w:smallCaps/>');
    expect(doc).toContain('w:lineRule="exact"');
    expect(doc).toContain('w:num="2"');
    expect(doc).toContain("<w:titlePg/>");
    expect(doc).toMatch(/<w:numPr><w:ilvl w:val="1"\/>/);
    expect(p.get("word/numbering.xml")).toContain('<w:multiLevelType w:val="multilevel"/>');
  });

  const extras = "test_file/private/legacy/doc-extras.doc";
  it.skipIf(!existsSync(extras))("Word 로 만든 시험 파일: 글상자 · 떠 있는 그림 · 메모 · 미주 · 병합 · 겹친 표 · 변경 추적", async () => {
    const p = await parts(await docToDocx(read(extras)));
    for (const [name, xml] of p) if (name.endsWith(".xml") || name.endsWith(".rels")) expect(wellFormed(xml), name).toBe(true);
    const doc = p.get("word/document.xml")!;
    expect(doc).toContain("<w:txbxContent>");
    expect(doc).toContain("<wp:anchor ");
    expect(doc).toContain("<w:commentReference ");
    expect(plain(p.get("word/comments.xml"))).toContain("각주 내용입니다");
    expect(plain(p.get("word/endnotes.xml"))).toContain("각주 내용입니다");
    expect(doc).toContain("<w:gridSpan ");
    expect(doc).toContain('<w:vMerge w:val="restart"/>');
    expect(doc.match(/<w:tbl>/g)?.length).toBe(2);
    expect(doc).toMatch(/<w:ins [^>]*>/);
  });
});
