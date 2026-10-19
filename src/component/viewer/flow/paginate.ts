/**
 * 화면에서 잰 높이로 문단을 쪽에 나눠 담는다.
 *
 * 한글 파일에 저장된 줄 배치는 대체 글꼴로 그린 실제 높이와 다르고, 표 높이를 반영하지 않을 때도 있다.
 * 그래서 실제로 그린 높이를 재서 본문 높이를 넘지 않게 채우고, 넘치는 표는 행 경계에서 자른다.
 * 한 쪽보다 큰 행은 한글처럼 셀 안에서 줄 경계를 찾아 잘라 여러 쪽에 나눠 그린다.
 * 각주는 그 각주를 단 문단(표 행)이 놓인 쪽 아래에 두므로, 그만큼 본문 자리를 줄여 가며 채운다.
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
  /** 행마다 그 행 안에 단 각주 번호(구역 안 순서) */
  rowNotes?: number[][];
}

export interface BlockMeasure {
  pageBreak: boolean;
  /** 이 문단 위쪽부터 다음 문단 위쪽까지 (여백 포함) */
  height: number;
  /** 문단에 표가 있으면 (마지막) 표를 행 단위로 자를 수 있다 */
  table?: TableMeasure;
  /** 이 문단(표 행 안 제외)에 단 각주 번호 */
  notes?: number[];
}

/** 쪽 아래 각주 자리를 재는 값 */
export interface NoteMeasure {
  /** 각주마다 높이 (구역 안 순서) */
  heights: number[];
  /** 본문과 각주 사이 구분선 영역 높이 */
  separator: number;
}

export interface PageSlice {
  paragraph: number;
  /** 표를 자른 조각이면 그릴 행 범위. header면 머리글 행을 앞에 다시 그린다. */
  rows?: { start: number; end: number; header: boolean; clip?: RowClip };
  /** 이 조각과 함께 이 쪽 아래에 둘 각주 번호 */
  notes?: number[];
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

export function paginate(blocks: BlockMeasure[], bodyHeight: number, noteMeasure?: NoteMeasure): PagePlan[] {
  const pages: PagePlan[] = [];
  let page: PagePlan = [];
  let y = 0;
  // 이 쪽 아래에 둘 각주들
  let pageNotes: number[] = [];

  const noteArea = (ids: number[]) =>
    ids.length && noteMeasure ? noteMeasure.separator + sum(ids.map((i) => noteMeasure.heights[i] ?? 0)) : 0;
  /** ids 각주까지 이 쪽에 더하면 본문에 쓸 수 있는 높이 */
  const limit = (ids: number[] = []) => bodyHeight - noteArea(ids.length ? [...pageNotes, ...ids] : pageNotes);

  const newPage = () => {
    if (page.length) pages.push(page);
    page = [];
    y = 0;
    pageNotes = [];
  };
  const place = (slice: PageSlice, ids: number[]) => {
    page.push(ids.length ? { ...slice, notes: ids } : slice);
    pageNotes = [...pageNotes, ...ids];
  };

  blocks.forEach((block, index) => {
    if (block.pageBreak && page.length) newPage();
    const ids = block.notes ?? [];

    if (!block.table) {
      // 한 쪽보다 긴 문단은 어쩔 수 없이 넘치게 둔다
      if (y + block.height > limit(ids) && page.length) newPage();
      place({ paragraph: index }, ids);
      y += block.height;
      return;
    }

    const rowIds = block.table.rowNotes?.flat() ?? [];
    if (y + block.height <= limit([...ids, ...rowIds])) {
      place({ paragraph: index }, [...ids, ...rowIds]);
      y += block.height;
      return;
    }

    placeTable(block.table, index, ids);
  });

  function placeTable(t: TableMeasure, index: number, headNotes: number[]) {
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
    const notesOf = (a: number, b: number) => (t.rowNotes ? t.rowNotes.slice(a, b).flat() : []);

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
      // 행 안을 잘라 넘긴 뒤 조각에는 그 행의 각주를 다시 넣지 않는다
      const minIds = [...(part === 0 ? headNotes : []), ...(skip === 0 ? notesOf(start, minEnd) : [])];

      if (y + minHeight + closing(minEnd) > limit(minIds)) {
        const tooTall = minHeight + closing(minEnd) > bodyHeight - noteArea(minIds);
        if (tooTall && t.units) {
          // 빈 쪽에도 안 들어가는 행: 남은 자리만큼 줄 경계에서 잘라 그리고 나머지는 다음 쪽으로
          const avail = Math.max(MIN_PIECE, limit(minIds) - y - lead - t.tail);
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
          place({ paragraph: index, rows: { start, end: minEnd, header: part > 0 && repeat > 0, clip: { from: skip, to: cut } } }, minIds);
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
      let ids = minIds;
      while (end < n) {
        const next = minChunkEnd(end);
        const h = sum(t.rowHeights.slice(end, next));
        const nextIds = [...ids, ...notesOf(end, next)];
        if (used + h + closing(next) > limit(nextIds)) break;
        used += h;
        end = next;
        ids = nextIds;
      }

      const rows = { start, end, header: part > 0 && repeat > 0 };
      place({ paragraph: index, rows: skip > 0 ? { ...rows, clip: { from: skip } } : rows }, ids);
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
