/**
 * 화면에서 잰 높이로 문단을 쪽에 나눠 담는다.
 *
 * 한글 파일에 저장된 줄 배치는 대체 글꼴로 그린 실제 높이와 다르고, 표 높이를 반영하지 않을 때도 있다.
 * 그래서 실제로 그린 높이를 재서 본문 높이를 넘지 않게 채우고, 넘치는 표는 행 경계에서 자른다.
 * 한 쪽보다 큰 행은 한글처럼 셀 안에서 줄 경계를 찾아 잘라 여러 쪽에 나눠 그린다.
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
  /** 셀 안에서 가로로 자르면 안 되는 줄 · 안쪽 표 행의 [위, 아래] (첫 행 위쪽 기준). 한 쪽보다 큰 행이 있을 때만 잰다. */
  units?: [number, number][];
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
  rows?: { start: number; end: number; header: boolean; clip?: RowClip };
}

/** 행 안에서 자른 조각: start행 위쪽 기준 from부터 to까지만 보인다 (to가 없으면 끝까지) */
export interface RowClip {
  from: number;
  to?: number;
}

/** 표를 앞 조각에 이어서 그리는 조각인가 (문단의 첫머리가 아님) */
export const isContinuation = (slice: PageSlice) => !!slice.rows && (slice.rows.start > 0 || (slice.rows.clip?.from ?? 0) > 0);

/** 이보다 조금밖에 못 채우면 행을 자르지 않고 새 쪽에서 시작한다 */
const MIN_PIECE = 48;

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

/** 병합 셀 때문에 행 경계로 못 나누는 덩어리 중 가장 큰 높이 */
export function maxChunkHeight(rowHeights: number[], reach: number[]): number {
  let max = 0;
  let chunk = 0;
  rowHeights.forEach((h, r) => {
    chunk += h;
    if (reach[r] <= r + 1) {
      max = Math.max(max, chunk);
      chunk = 0;
    }
  });
  return Math.max(max, chunk);
}

/** y에서 자를 때 걸치는 줄이 있으면 그 줄 위쪽으로 올린다 */
export function safeCut(units: [number, number][], y: number): number {
  let cut = y;
  for (let moved = true; moved; ) {
    moved = false;
    for (const [top, bottom] of units) {
      if (top < cut - 0.5 && bottom > cut + 0.5) {
        cut = top;
        moved = true;
      }
    }
  }
  return cut;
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
    // start행 안에서 이미 앞 쪽에 그린 높이
    let skip = 0;
    while (start < n) {
      const lead = part === 0 ? t.top : repeat > 0 ? headerHeight : 0;
      const minEnd = minChunkEnd(start);
      const minHeight = lead + sum(t.rowHeights.slice(start, minEnd)) - skip;

      if (y + minHeight + closing(minEnd) > bodyHeight) {
        const tooTall = minHeight + closing(minEnd) > bodyHeight;
        if (tooTall && t.units) {
          // 빈 쪽에도 안 들어가는 행: 남은 자리만큼 줄 경계에서 잘라 그리고 나머지는 다음 쪽으로
          const avail = Math.max(MIN_PIECE, bodyHeight - y - lead - t.tail);
          const base = sum(t.rowHeights.slice(0, start));
          let cut = safeCut(t.units, base + skip + avail) - base;
          if (cut - skip < Math.min(MIN_PIECE, avail / 2)) {
            if (page.length) {
              newPage();
              continue;
            }
            // 줄 하나가 쪽보다 크면 어쩔 수 없이 쪽 높이에서 자른다
            cut = skip + avail;
          }
          page.push({ paragraph: index, rows: { start, end: minEnd, header: part > 0 && repeat > 0, clip: { from: skip, to: cut } } });
          newPage();
          part++;
          skip = cut;
          continue;
        }
        // 가장 작은 조각도 이 쪽에 안 들어가면 새 쪽에서 시작한다
        if (page.length) {
          newPage();
          continue;
        }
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

      const rows = { start, end, header: part > 0 && repeat > 0 };
      page.push({ paragraph: index, rows: skip > 0 ? { ...rows, clip: { from: skip } } : rows });
      skip = 0;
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
