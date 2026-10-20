import { describe, expect, it } from "vitest";
import { FlowDocument, Paragraph, Section } from "../../../types/flow";
import { splitColumnRegions, withNotes } from "./notes";

const para = (): Paragraph => ({ style: 0, charStyle: 0, pageBreak: false, inlines: [] });
const section = (n: number, extra: Partial<Section> = {}): Section => ({
  page: { width: 1, height: 1, margin: { top: 0, bottom: 0, left: 0, right: 0, header: 0, footer: 0 } },
  paragraphs: Array.from({ length: n }, para),
  headers: [],
  footers: [],
  pageNumber: null,
  columns: { count: 2, gap: 100 },
  ...extra,
});
const doc = (...sections: Section[]): FlowDocument => ({ sections, charStyles: {}, paraStyles: {}, borderFills: {}, images: {}, copyProtected: false });

describe("단 설정이 바뀌는 곳에서 나눠 그리기", () => {
  it("바뀌는 문단부터 새 구역으로 그리고, 옮긴 문단은 원래 경로를 기억한다", () => {
    const d = doc(section(4, { columnChanges: [{ paragraph: 2, columns: null }] }), section(1));
    const p = splitColumnRegions(withNotes(d, () => null));
    expect(p.doc.sections.map((s) => [s.paragraphs.length, s.columns?.count ?? 1])).toEqual([
      [2, 2],
      [2, 1],
      [1, 2],
    ]);
    expect(p.regions).toEqual([
      { section: 0, start: 0 },
      { section: 0, start: 2 },
      { section: 1, start: 0 },
    ]);
    // 둘째 그리는 구역의 첫 문단 = 원래 0구역 2번 문단, 셋째 = 원래 1구역 0번
    expect(p.appended.get(p.doc.sections[1].paragraphs[0])).toBe("0:2");
    expect(p.appended.get(p.doc.sections[2].paragraphs[0])).toBe("1:0");
    expect(p.appended.has(p.doc.sections[0].paragraphs[1])).toBe(false);
  });

  it("바뀌는 곳이 없으면 그대로", () => {
    const prepared = withNotes(doc(section(3)), () => null);
    expect(splitColumnRegions(prepared)).toBe(prepared);
  });
});
