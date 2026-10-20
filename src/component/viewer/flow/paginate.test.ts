import { describe, expect, it } from "vitest";
import { BlockMeasure, maxChunkHeight, paginate, rowReach, safeCut } from "./paginate";

const text = (height: number, pageBreak = false): BlockMeasure => ({ height, pageBreak });

const table = (
  rowHeights: number[],
  opts: { top?: number; repeatRows?: number; spans?: number[][]; captionBelow?: number; tail?: number; units?: [number, number][] } = {},
): BlockMeasure => {
  const spans = opts.spans ?? rowHeights.map(() => [1]);
  const top = opts.top ?? 0;
  return {
    pageBreak: false,
    height: top + rowHeights.reduce((a, b) => a + b, 0),
    table: { top, rowHeights, reach: rowReach(spans), repeatRows: opts.repeatRows ?? 0, captionBelow: opts.captionBelow ?? 0, tail: opts.tail ?? 0, units: opts.units },
  };
};

describe("paginate", () => {
  it("쪽 기준 자리 차지 개체: 그 안에서 시작하는 문단은 아래로 내리고, 걸치는 문단은 안에서 피해 흐른다", () => {
    const zone = { top: 100, bottom: 300, left: 0, right: 500, width: 500, full: true };
    const anchor: BlockMeasure = { height: 50, pageBreak: false, zones: [zone] };
    // 0: 0~50 (영역 위), 1: 50~150 → 100에서 영역에 걸친다 → 문단 안에서 피해 200만큼 늘어난다
    // 2: 350부터 → 영역 아래라 그대로
    const pages = paginate([anchor, text(100), text(50)], 1000);
    expect(pages[0][0]).toEqual({ paragraph: 0 });
    expect(pages[0][1]).toEqual({ paragraph: 1, wraps: [{ top: 50, height: 200, left: 0, right: 500, full: true }] });
    expect(pages[0][2]).toEqual({ paragraph: 2 });
    // 영역 안에서 시작하는 문단(여기서는 개체를 단 문단 자신)은 영역 아래로 내린다
    const top = { ...zone, top: 0 };
    const inside = paginate([{ height: 50, pageBreak: false, zones: [top] }, text(40)], 1000);
    expect(inside[0]).toEqual([{ paragraph: 0, gap: 300 }, { paragraph: 1 }]);
  });

  it("어울림 개체 옆으로 흐르는 문단은 좁아진 만큼만 늘려 잡는다", () => {
    // 본문 500 중 왼쪽 0~250을 차지 → 오른쪽 250(절반)에 글이 흐른다
    const zone = { top: 0, bottom: 400, left: 0, right: 250, width: 500, full: false };
    const pages = paginate([{ height: 20, pageBreak: false, zones: [zone] }, text(20)], 1000);
    expect(pages[0][0].wraps?.[0]).toMatchObject({ top: 0, full: false });
    // 20px 글이 절반 폭이면 40px(+4) 정도 → 문단 하나에 그림 높이(400)를 다 잡지 않는다
    expect(pages[0][0].wraps?.[0].height).toBeLessThan(60);
  });

  it("각주는 단 문단이 놓인 쪽 아래에 두고 그만큼 본문 자리를 줄인다", () => {
    const withNote = (height: number, notes: number[]): BlockMeasure => ({ height, pageBreak: false, notes });
    const notes = { heights: [100, 50], separator: 20 };
    // 0쪽: 400 + 400 + 각주(20 + 100) = 920 → 세 번째 문단(150)까지 넣으면 넘친다
    const pages = paginate([withNote(400, [0]), text(400), withNote(150, [1])], 1000, notes);
    expect(pages).toEqual([
      [{ paragraph: 0, notes: [0] }, { paragraph: 1 }],
      [{ paragraph: 2, notes: [1] }],
    ]);
  });

  it("표 행 안 각주는 그 행이 놓인 조각에 붙는다", () => {
    const t = table([400, 400, 400]);
    t.table!.rowNotes = [[], [], [0]];
    const pages = paginate([t], 1000, { heights: [100], separator: 20 });
    expect(pages).toEqual([
      [{ paragraph: 0, rows: { start: 0, end: 2, header: false } }],
      [{ paragraph: 0, rows: { start: 2, end: 3, header: false }, notes: [0] }],
    ]);
  });

  it("한 쪽보다 큰 행은 줄 경계에서 잘라 여러 쪽에 나눈다", () => {
    // 줄 높이 30짜리 80줄(2400) 한 칸 표 다음 문단
    const units = Array.from({ length: 80 }, (_, i): [number, number] => [i * 30, i * 30 + 30]);
    const pages = paginate([text(500), table([2400], { units }), text(50)], 1000);
    expect(pages).toEqual([
      [{ paragraph: 0 }, { paragraph: 1, rows: { start: 0, end: 1, header: false, clip: { from: 0, to: 480 } } }],
      [{ paragraph: 1, rows: { start: 0, end: 1, header: false, clip: { from: 480, to: 1470 } } }],
      [{ paragraph: 1, rows: { start: 0, end: 1, header: false, clip: { from: 1470 } } }, { paragraph: 2 }],
    ]);
  });

  it("병합 셀로 묶인 행들은 한 덩어리로 잰다", () => {
    expect(maxChunkHeight([100, 100, 100, 50], rowReach([[1], [2], [], [1]]))).toBe(200);
    expect(maxChunkHeight([100, 100], rowReach([[1], [1]]))).toBe(100);
  });

  it("줄에 걸치면 그 줄 위에서 자른다", () => {
    expect(safeCut([[0, 30], [30, 60], [60, 90]], 75)).toBe(60);
    // 옆 칸의 줄과 엇갈리면 둘 다 안 걸치는 곳까지 올린다
    expect(safeCut([[0, 30], [30, 60], [60, 90], [0, 30], [30, 50], [50, 90]], 75)).toBe(30);
    expect(safeCut([], 75)).toBe(75);
  });

  it("본문 높이를 넘으면 다음 쪽으로 넘긴다", () => {
    expect(paginate([text(400), text(400), text(400)], 1000)).toEqual([
      [{ paragraph: 0 }, { paragraph: 1 }],
      [{ paragraph: 2 }],
    ]);
  });

  it("명시적 쪽 나눔을 지킨다", () => {
    expect(paginate([text(100), text(100, true)], 1000)).toEqual([[{ paragraph: 0 }], [{ paragraph: 1 }]]);
  });

  it("한 쪽보다 긴 문단은 넘치게 두고 빈 쪽을 만들지 않는다", () => {
    expect(paginate([text(1500), text(100)], 1000)).toEqual([[{ paragraph: 0 }], [{ paragraph: 1 }]]);
  });

  it("넘치는 표를 행 경계에서 자르고 머리글을 반복한다", () => {
    const pages = paginate([table([100, 400, 400, 400], { repeatRows: 1 })], 1000);
    expect(pages).toEqual([
      [{ paragraph: 0, rows: { start: 0, end: 3, header: false } }],
      [{ paragraph: 0, rows: { start: 3, end: 4, header: true } }],
    ]);
  });

  it("다음 문단은 표가 끝난 쪽에 이어서 놓는다", () => {
    const pages = paginate([table([600, 600]), text(100)], 1000);
    expect(pages).toEqual([
      [{ paragraph: 0, rows: { start: 0, end: 1, header: false } }],
      [{ paragraph: 0, rows: { start: 1, end: 2, header: false } }, { paragraph: 1 }],
    ]);
  });

  it("병합 셀이 걸친 행 사이는 자르지 않는다", () => {
    // 병합이 없으면 2행 앞에서 자르겠지만, 1~2행이 병합돼 있어 1행 앞에서 자른다
    const pages = paginate([table([400, 400, 400, 100], { spans: [[1], [2], [], [1]] })], 1000);
    expect(pages.map((p) => p[0].rows)).toEqual([
      { start: 0, end: 1, header: false },
      { start: 1, end: 4, header: false },
    ]);
  });

  it("조각마다 붙는 줄 여백과 마지막 조각의 아래 캡션까지 넣어서 자른다", () => {
    // 행 300 × 3, 줄 여백 50: 300+300+50 = 650 ≤ 700 이지만 세 행이면 950이라 둘째 행 뒤에서 자른다.
    // 마지막 조각은 300 + 50 + 아래 캡션 100 = 450
    const pages = paginate([table([300, 300, 300], { tail: 50, captionBelow: 100 }), text(300)], 700);
    expect(pages).toEqual([
      [{ paragraph: 0, rows: { start: 0, end: 2, header: false } }],
      [{ paragraph: 0, rows: { start: 2, end: 3, header: false } }],
      [{ paragraph: 1 }],
    ]);
  });

  it("첫 행도 안 들어가면 표를 통째로 다음 쪽에서 시작한다", () => {
    const pages = paginate([text(900), table([300, 300])], 1000);
    expect(pages).toEqual([
      [{ paragraph: 0 }],
      [{ paragraph: 1, rows: { start: 0, end: 2, header: false } }],
    ]);
  });
});
