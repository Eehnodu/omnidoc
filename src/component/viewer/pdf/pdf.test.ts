import { describe, expect, it } from "vitest";
import { diffLines } from "./compare";
import { toXfdf } from "./xfdf";
import { annotBox, initialEdits, pageLabels, toPdfEdits, transformAnnot } from "./model";
import { parseRange } from "./dialogs";

describe("pdf 편집 모델", () => {
  it("쪽 키를 저장 차례로 바꾸고 지운 쪽 위 주석은 뺀다", () => {
    const e = initialEdits(3);
    e.pages = [e.pages[2], e.pages[0]];
    e.pagesChanged = true;
    e.annots = [
      { uid: "a1", pageKey: "b2", kind: "note", rect: [10, 10, 30, 30] },
      { uid: "a2", pageKey: "b1", kind: "note", rect: [10, 10, 30, 30] },
    ];
    e.changes = { "5R:1": { id: "5R:1", delete: true }, "6R:2": { id: "6R:2", delete: true } };
    const out = toPdfEdits(e, [], []);
    expect(out.pages?.map((p) => p.index)).toEqual([2, 0]);
    expect(out.annots).toHaveLength(1);
    expect(out.annots[0].page).toBe(0);
    expect(out.annotChanges.map((c) => c.id)).toEqual(["6R"]);
    expect(out.pageLabels).toEqual([]);
  });

  it("주석 옮기기 · 늘리기", () => {
    const a = { kind: "ink" as const, paths: [[0, 0, 10, 10]] };
    const b = annotBox(a)!;
    const moved = transformAnnot(a, b, [b[0] + 5, b[1] + 5, b[2] + 5, b[3] + 5]);
    expect(moved.paths![0][0]).toBeCloseTo(5);
  });

  it("쪽 범위 · 쪽 번호 매기기", () => {
    expect(parseRange("1-3, 5, 8-", 9)).toEqual([0, 1, 2, 4, 7, 8]);
    expect(pageLabels([{ start: 0, style: "r", prefix: "", first: 1 }, { start: 3, style: "D", prefix: "A-", first: 1 }], 5)).toEqual(["i", "ii", "iii", "A-1", "A-2"]);
  });

  it("줄 비교", () => {
    const d = diffLines(["가", "나", "다"], ["가", "다", "라"]);
    expect(d.filter((x) => x.kind === "del").map((x) => x.i)).toEqual([1]);
    expect(d.filter((x) => x.kind === "add").map((x) => x.j)).toEqual([2]);
  });

  it("XFDF 내보내기", () => {
    const x = toXfdf([{ page: 0, name: "a1", a: { kind: "highlight", quads: [0, 10, 10, 10, 0, 0, 10, 0], color: [1, 1, 0], contents: "메모 <확인>" } }], [{ name: "이름", value: "홍길동" }], "a.pdf");
    expect(x).toContain('<highlight page="0"');
    expect(x).toContain('color="#FFFF00"');
    expect(x).toContain("메모 &lt;확인&gt;");
    expect(x).toContain('<field name="이름"><value>홍길동</value></field>');
  });
});
