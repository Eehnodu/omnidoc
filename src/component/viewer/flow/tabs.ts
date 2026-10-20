import { ParaStyle } from "../../../types/flow";
import { px } from "./style";

/** 탭 정의가 없을 때 쓰는 기본 탭 간격 (한글 기본 40pt) */
const DEFAULT_TAB = px(4000);
const TAB_SLACK = 3;

/**
 * 그려진 문단에서 탭 자리마다 다음 탭 위치까지 너비를 준다.
 * 탭 위치는 앞 글자 길이에 따라 달라지므로 화면에 그린 뒤 실제 위치를 재서 정한다.
 * 오른쪽 · 가운데 탭은 뒤따르는 글자 폭만큼 빼서 그 글자가 탭 위치에 끝나거나 가운데 오게 한다.
 */
/** defaultTab: 문서 기본 탭 간격 (HWPUNIT, Word 문서는 보통 36pt) */
export function layoutTabs(el: HTMLElement, para: ParaStyle | undefined, defaultTab?: number) {
  const step = defaultTab ? px(defaultTab) : DEFAULT_TAB;
  const tabs = Array.from(el.querySelectorAll<HTMLElement>(":scope > .flow-tab"));
  if (tabs.length === 0) return;
  for (const t of tabs) {
    t.style.width = "0px";
    t.className = "flow-tab";
  }

  const rect = el.getBoundingClientRect();
  // 배율(transform)을 건 화면에서도 문서 좌표로 계산한다
  const scale = el.offsetWidth ? rect.width / el.offsetWidth : 1;
  const cs = getComputedStyle(el);
  const origin = rect.left + (parseFloat(cs.borderLeftWidth) + px(para?.left ?? 0)) * scale;
  const rightEdge = (rect.right - (parseFloat(cs.paddingRight) + parseFloat(cs.borderRightWidth)) * scale - origin) / scale;
  const stops = (para?.tabs ?? []).map((t) => ({ ...t, x: px(t.pos) })).sort((a, b) => a.x - b.x);

  tabs.forEach((tab, i) => {
    const x = (tab.getBoundingClientRect().left - origin) / scale;
    const defined = stops.find((s) => s.x > x + 1);
    const stop = defined
      ? defined
      : para?.autoTabRight
        ? { x: rightEdge, kind: "right" as const, leader: null }
        : { x: (Math.floor(x / step) + 1) * step, kind: "left" as const, leader: null };
    const target = Math.min(stop.x, rightEdge);

    let width = target - x;
    if (stop.kind !== "left") {
      const following = followingWidth(tab, tabs[i + 1], el) / scale;
      // 소수점 반올림으로 뒤 글자가 다음 줄로 밀리지 않게 조금 여유를 둔다
      width -= (stop.kind === "center" ? following / 2 : following) + TAB_SLACK;
    }
    tab.style.width = `${Math.max(0, width)}px`;
    if (stop.leader) tab.classList.add(`flow-tab--${stop.leader}`);
  });
}

/** 탭 뒤부터 다음 탭(없으면 문단 끝)까지 글자 폭 */
function followingWidth(tab: HTMLElement, next: HTMLElement | undefined, el: HTMLElement): number {
  const range = document.createRange();
  range.setStartAfter(tab);
  if (next) range.setEndBefore(next);
  else if (el.lastChild) range.setEndAfter(el.lastChild);
  return range.getBoundingClientRect().width;
}
