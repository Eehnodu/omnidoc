import { CSSProperties, useContext } from "react";
import { MasterPage, PageBorder, Section, ShowOn } from "../../../types/flow";
import { FlowParagraph } from "./FlowBlocks";
import { FlowContext } from "./context";
import { Floating, FlowPageShapes, isPageAnchored } from "./FlowShape";
import { borderFillCss, px } from "./style";

/** 쪽 하나의 위치: 구역 안 몇째 쪽(0부터)인지, 마지막 쪽인지, 찍힌 쪽 번호 */
export interface PagePlace {
  index: number;
  last: boolean;
  number: number;
}

/** 이 쪽에 깔 바탕쪽들 (아래에 깔리는 것부터) */
export function mastersFor(section: Section, at: PagePlace): MasterPage[] {
  const decor = section.decor;
  if (!decor || decor.masterPages.length === 0) return [];
  if (at.index === 0 && decor.first.masterPage) return [];
  const list = decor.masterPages;
  const both = list.find((m) => m.apply === "both");
  const parity = at.number % 2 === 0 ? "even" : "odd";
  const special =
    list.find((m) => typeof m.apply === "object" && m.apply.page === at.index + 1) ??
    (at.last ? list.find((m) => m.apply === "last") : undefined) ??
    list.find((m) => m.apply === parity);
  if (!special) return both ? [both] : [];
  return special.duplicate && both ? [both, special] : [special];
}

function shown(rule: ShowOn, first: boolean): boolean {
  return rule === "all" || (rule === "hideFirst" ? !first : first);
}

/** 짝수 · 홀수 쪽용이 있으면 그것을, 없으면 양쪽용 */
function borderFor(borders: PageBorder[], number: number): PageBorder | undefined {
  const parity = number % 2 === 0 ? "even" : "odd";
  return borders.find((b) => b.apply === parity) ?? borders.find((b) => b.apply === "both");
}

interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const css = (r: Rect): CSSProperties => ({ position: "absolute", left: r.left, top: r.top, width: Math.max(0, r.right - r.left), height: Math.max(0, r.bottom - r.top) });

/** 쪽 테두리 · 배경 (본문보다 아래에 깔린다) */
export function PageBorderLayer({ section, at }: { section: Section; at: PagePlace }) {
  const doc = useContext(FlowContext);
  const decor = section.decor;
  if (!decor || !doc) return null;
  const border = borderFor(decor.borders, at.number);
  const bf = border ? doc.borderFills[border.borderFill] : undefined;
  if (!border || !bf) return null;
  const first = at.index === 0;
  const showBorder = shown(decor.first.border, first);
  const showFill = shown(decor.first.fill, first) && !!bf.background;
  if (!showBorder && !showFill) return null;

  const { width, height, margin: m } = section.page;
  const paper: Rect = { left: 0, top: 0, right: px(width), bottom: px(height) };
  const page: Rect = { left: px(m.left), top: px(m.top), right: px(width - m.right), bottom: px(height - m.bottom) };
  const [ol, or, ot, ob] = border.offset.map(px);
  let box: Rect;
  if (border.fromPaper) {
    // 종이 기준: 종이 가장자리에서 안쪽으로 띄운다
    box = { left: ol, top: ot, right: paper.right - or, bottom: paper.bottom - ob };
  } else {
    // 본문 기준: 본문(머리말 · 꼬리말을 넣으면 그 영역까지) 밖으로 띄운다
    const top = border.headerInside ? px(m.top) : px(m.top + m.header);
    const bottom = border.footerInside ? px(height - m.bottom) : px(height - m.bottom - m.footer);
    box = { left: page.left - ol, top: top - ot, right: page.right + or, bottom: bottom + ob };
  }
  const fillRect = border.fillArea === "paper" ? paper : border.fillArea === "page" ? page : box;
  const { backgroundColor, ...lines } = borderFillCss(bf);
  return (
    <>
      {showFill && <div className="flow-page__fill" style={{ ...css(fillRect), backgroundColor, zIndex: -3 }} />}
      {showBorder && <div className="flow-page__border" style={{ ...css(box), ...lines, boxSizing: "border-box", zIndex: -1 }} />}
    </>
  );
}

/** 바탕쪽: 본문 영역에 문단을 그리고, 쪽 기준 도형은 종이 좌표로 그린다 */
export function MasterLayer({ section, masters }: { section: Section; masters: MasterPage[] }) {
  if (masters.length === 0) return null;
  const { width, margin: m } = section.page;
  return (
    <>
      {masters.map((master, k) => {
        const z = master.front ? 2 : -2;
        const shapes = master.paragraphs
          .flatMap((p) => p.inlines)
          .filter((i): i is Floating => (i.type === "shape" || i.type === "equation") && isPageAnchored(i));
        return (
          <div key={k} className="flow-page__master" style={{ display: "contents" }}>
            <div
              style={{
                position: "absolute",
                left: px(m.left),
                top: px(m.top + m.header),
                width: px(master.width || width - m.left - m.right),
                zIndex: z,
              }}
            >
              {master.paragraphs.map((p, i) => (
                <FlowParagraph key={i} paragraph={p} />
              ))}
            </div>
            <FlowPageShapes page={section.page} shapes={shapes} z={z} />
          </div>
        );
      })}
    </>
  );
}
