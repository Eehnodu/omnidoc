/**
 * 화면에서 잰 높이로 문단을 쪽에 나눠 담는다.
 *
 * 한글 파일에 저장된 줄 배치는 대체 글꼴로 그린 실제 높이와 다르고, 표 높이를 반영하지 않을 때도 있다.
 * 그래서 실제로 그린 높이를 재서 본문 높이를 넘지 않게 채우고, 넘치는 표는 행 경계에서 자른다.
 */

export interface TableMeasure {
  /** 문단 위쪽부터 표 위쪽까지 */
  top: number;
  rowHeights: number[];
  /** reach[i] = 0..=i 행의 셀(병합 포함)이 닿는 마지막 행 번호 + 1 */
  reach: number[];
  /** 쪽마다 다시 그릴 머리글 행 수 */
  repeatRows: number;
  /** 아래쪽 캡션 높이 (마지막 조각에만 붙는다) */
  captionBelow: number;
  /** 표 상자 아래쪽부터 다음 문단 위쪽까지. 표가 글자처럼 줄 안에 있어서 조각마다 이만큼 줄 여백이 붙는다. */
  tail: number;
}

export interface BlockMeasure {
  pageBreak: boolean;
  /** 이 문단 위쪽부터 다음 문단 위쪽까지 (여백 포함) */
  height: number;
  /** 문단이 사실상 표 하나뿐이면 행 단위로 자를 수 있다 */
  table?: TableMeasure;
}

export interface PageSlice {
  paragraph: number;
  /** 표를 자른 조각이면 그릴 행 범위. header면 머리글 행을 앞에 다시 그린다. */
  rows?: { start: number; end: number; header: boolean };
}

export type PagePlan = PageSlice[];

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

/** 행 병합 정보로 reach를 만든다. rowSpans[r] = r행 셀들의 rowSpan */
export function rowReach(rowSpans: number[][]): number[] {
  let furthest = 0;
  return rowSpans.map((spans, r) => {
    for (const s of spans) furthest = Math.max(furthest, r + Math.max(1, s));
    return Math.max(furthest, r + 1);
  });
}

export function paginate(blocks: BlockMeasure[], bodyHeight: number): PagePlan[] {
  const pages: PagePlan[] = [];
  let page: PagePlan = [];
  let y = 0;

  const newPage = () => {
    if (page.length) pages.push(page);
    page = [];
    y = 0;
  };

  blocks.forEach((block, index) => {
    if (block.pageBreak && page.length) newPage();

    if (y + block.height <= bodyHeight) {
      page.push({ paragraph: index });
      y += block.height;
      return;
    }

    if (!block.table) {
      // 한 쪽보다 긴 문단은 어쩔 수 없이 넘치게 둔다
      if (page.length) newPage();
      page.push({ paragraph: index });
      y = block.height;
      return;
    }

    placeTable(block.table, index);
  });

  function placeTable(t: TableMeasure, index: number) {
    const n = t.rowHeights.length;
    const repeat = Math.min(t.repeatRows, n);
    const headerHeight = sum(t.rowHeights.slice(0, repeat));
    // r행 앞에서 자를 수 있나: 병합 셀이 걸쳐 있지 않고, 머리글 행만 남기지 않을 때
    const canCut = (r: number) => r > repeat && r < n && t.reach[r - 1] <= r;
    // start부터 다음으로 자를 수 있는 곳까지 (이보다 작게는 못 나눈다)
    const minChunkEnd = (start: number) => {
      let r = start + 1;
      while (r < n && !canCut(r)) r++;
      return r;
    };

    // 조각 끝에 붙는 높이: 줄 여백, 마지막 조각이면 아래 캡션까지
    const closing = (end: number) => t.tail + (end >= n ? t.captionBelow : 0);

    let start = 0;
    let part = 0;
    while (start < n) {
      const lead = part === 0 ? t.top : repeat > 0 ? headerHeight : 0;
      const minEnd = minChunkEnd(start);
      const minHeight = lead + sum(t.rowHeights.slice(start, minEnd));

      // 가장 작은 조각도 이 쪽에 안 들어가면 새 쪽에서 시작한다
      if (y + minHeight + closing(minEnd) > bodyHeight && page.length) {
        newPage();
        continue;
      }

      let end = minEnd;
      let used = y + minHeight;
      while (end < n) {
        const next = minChunkEnd(end);
        const h = sum(t.rowHeights.slice(end, next));
        if (used + h + closing(next) > bodyHeight) break;
        used += h;
        end = next;
      }

      page.push({ paragraph: index, rows: { start, end, header: part > 0 && repeat > 0 } });
      if (end >= n) {
        y = used + closing(end);
        return;
      }
      newPage();
      start = end;
      part++;
    }
  }

  if (page.length) pages.push(page);
  return pages.length ? pages : [[]];
}
