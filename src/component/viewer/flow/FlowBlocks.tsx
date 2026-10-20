import { createContext, CSSProperties, ReactNode, useContext, useLayoutEffect, useRef } from "react";
import { FlowContext, NoteNumberContext, ObjectPathContext, PageNumberContext, TotalPagesContext } from "./context";

export { FlowContext, NoteNumberContext, ObjectPathContext, PageNumberContext };
import { Caption, CharStyle, FlowDocument, Inline, Paragraph, Shown, Table } from "../../../types/flow";
import { borderFillCss, charCss, charCss as charStyleCss, DELETION_COLOR, paraCss, px } from "./style";
import { Floating, FlowFloatingInline, FlowWrapBox, FlowWrapFloat, isWrapFloat, settleWrapFloats } from "./FlowShape";
import type { WrapBox } from "./paginate";
import { layoutTabs } from "./tabs";
import { openUrl } from "@tauri-apps/plugin-opener";
import { formatNumberShape } from "../../../lib/numberShape";



/** 지금 그리는 문단을 가로로 줄인 장평 (%). 글자 조각은 이와 다른 장평만 자간으로 어림한다. */
const SqueezeContext = createContext(100);

/**
 * 문단을 통째로 가로로 줄여 그릴 장평: 글이 가장 많이 쓴 장평. 탭 · 표 · 도형 · 수식 · 피할 자리가 있으면
 * (가로 위치를 따로 계산하거나 줄이면 안 되는 것) 줄이지 않고 글자마다 자간으로 어림한다.
 */
function squeezeOf(paragraph: Paragraph, doc: FlowDocument, blocked: boolean): number {
  if (blocked) return 100;
  const weight = new Map<number, number>();
  for (const i of paragraph.inlines) {
    if (i.type === "tab" || i.type === "table" || i.type === "shape" || i.type === "equation") return 100;
    if (i.type === "text") {
      const r = doc.charStyles[i.style]?.ratio ?? 100;
      weight.set(r, (weight.get(r) ?? 0) + i.text.length);
    }
  }
  if (weight.size === 0) return doc.charStyles[paragraph.charStyle]?.ratio ?? 100;
  return [...weight.entries()].sort((a, b) => b[1] - a[1])[0][0];
}



function useFlow(): FlowDocument {
  const doc = useContext(FlowContext);
  if (!doc) throw new Error("FlowContext가 없습니다.");
  return doc;
}

/** path: 편집 경로 (편집할 수 없는 문단은 없음). 화면 요소의 data-path로 달아 커서 위치를 찾는다. */
/** wraps: 쪽 기준 개체를 피할 자리 (쪽에 놓을 때 쪽 나누기가 정한다), bodyWidth: 본문(단) 폭 */
/** join: 이웃 문단과 이어진 문단 테두리 (위 · 아래 선을 긋지 않는다) */
export function FlowParagraph({
  paragraph,
  path,
  wraps,
  bodyWidth,
  join,
}: {
  paragraph: Paragraph;
  path?: string;
  wraps?: WrapBox[];
  bodyWidth?: number;
  join?: { top: boolean; bottom: boolean };
}) {
  const doc = useFlow();
  const para = doc.paraStyles[paragraph.style];
  const ref = useRef<HTMLDivElement>(null);
  const hasTabs = paragraph.inlines.some((i) => i.type === "tab");
  const floats = paragraph.inlines.flatMap((inline, i) => (isWrapFloat(inline) ? [{ inline: inline as Floating, i }] : []));
  // 어울림 개체가 놓일 쪽 · 탭 너비는 그린 뒤 실제 폭 · 위치를 재서 정한다 (화면에 보이기 전에)
  useLayoutEffect(() => {
    if (!ref.current) return;
    if (floats.length) settleWrapFloats(ref.current);
    if (hasTabs) layoutTabs(ref.current, para, doc.defaultTab);
  }, [hasTabs, paragraph, para, floats.length, doc.defaultTab]);

  // 장평: 문단을 가로로 줄여 그리면 글자 폭 · 줄바꿈이 한글과 같아진다
  const squeeze = squeezeOf(paragraph, doc, hasTabs || floats.length > 0 || !!wraps?.length);
  const k = squeeze / 100;
  const content = (
    <>
      {(paragraph.marker ?? para?.bullet) && (
        // 내어쓰기 폭만큼 글머리표 · 번호 자리를 잡아 둘째 줄과 본문 시작이 맞게 한다
        <span className="flow-bullet" style={{ minWidth: para && para.indent < 0 ? px(-para.indent) / k : undefined }}>
          {paragraph.marker ?? para?.bullet}
        </span>
      )}
      {paragraph.inlines.map((inline, i) => (
        <FlowInline key={i} inline={inline} index={i} path={path} />
      ))}
      {/* 그릴 것이 없는 문단(빈 문단 · 구역 정의만 있는 문단)도 한 줄 높이와 커서 자리를 갖게 한다 */}
      {paragraph.inlines.every((i) => i.type === "hidden") && "\u200b"}
    </>
  );

  return (
    // 빈 문단도 글자 크기만큼 높이를 차지하도록 첫 글자 모양을 문단에도 준다
    <div ref={ref} className="flow-p" data-path={path} style={{ ...charCss(doc.charStyles[paragraph.charStyle], squeeze), ...paraStyle(para, doc, join, doc.charStyles[paragraph.charStyle]) }}>
      {wraps?.map((box, n) => (
        <FlowWrapBox key={`w${n}`} box={box} width={bodyWidth} inset={[Number(paraStyle(para, doc, undefined, doc.charStyles[paragraph.charStyle]).paddingLeft ?? 0), Number(paraStyle(para, doc, undefined, doc.charStyles[paragraph.charStyle]).paddingRight ?? 0)]} />
      ))}
      {/* 글이 피해 가는 개체는 문단 위쪽 기준이라 맨 앞에 띄운다 (제자리에는 커서 자리만 남긴다) */}
      {floats.map(({ inline, i }) => (
        <ObjectPathContext.Provider key={`f${i}`} value={path ? `${path}/${i}` : null}>
          <FlowWrapFloat item={inline} />
        </ObjectPathContext.Provider>
      ))}
      <SqueezeContext.Provider value={squeeze}>
        {squeeze === 100 ? (
          content
        ) : (
          <span
            className="flow-squeeze"
            style={{ width: `${100 / k}%`, transform: `scaleX(${k})`, textIndent: para ? px(para.indent) / k : undefined }}
          >
            {content}
          </span>
        )}
      </SqueezeContext.Provider>
    </div>
  );
}

/** 글자 조각 하나. 화면 요소에 data-i(조각 번호)를 달아 커서 위치와 모델 위치를 서로 바꾼다. */
function FlowInline({ inline, index, path }: { inline: Inline; index: number; path?: string }) {
  const doc = useFlow();
  const squeeze = useContext(SqueezeContext);
  const charCss = (st: CharStyle | undefined) => charStyleCss(st, squeeze);
  // 개체는 크기 · 배치가 제각각이라 상자 없는 껍데기(display: contents)로 감싸 번호만 단다
  const object = (node: ReactNode) => (
    <span className="flow-obj" data-i={index}>
      <ObjectPathContext.Provider value={path ? `${path}/${index}` : null}>{node}</ObjectPathContext.Provider>
    </span>
  );
  switch (inline.type) {
    case "text":
      if (inline.link) {
        const url = inline.link;
        return (
          <a
            className="flow-link"
            data-i={index}
            href={url}
            title={`${url}
Ctrl+클릭하여 열기`}
            style={withMark(charCss(doc.charStyles[inline.style]), inline.mark)}
            onClick={(e) => {
              // 앱 창 안에서 따라가지 않는다. 편집 중이라 그냥 누르면 커서를 놓고, Ctrl+클릭하면 기본 브라우저로 연다
              e.preventDefault();
              if (e.ctrlKey || e.metaKey) openUrl(url);
            }}
          >
            {withOldHangul(inline.text)}
          </a>
        );
      }
      return (
        <span data-i={index} style={withMark(charCss(doc.charStyles[inline.style]), inline.mark)}>
          {withOldHangul(inline.text)}
        </span>
      );
    case "tab":
      return <span className="flow-tab" data-i={index} style={charCss(doc.charStyles[inline.style])} />;
    case "lineBreak":
      return <br data-i={index} />;
    case "table":
      return object(<FlowTable table={inline} />);
    case "shape":
      return object(<FlowFloatingInline item={inline} />);
    case "autoNumber":
      return object(<FlowAutoNumber inline={inline} />);
    case "note":
      return object(<FlowNoteRef inline={inline} />);
    case "equation":
      return object(<FlowFloatingInline item={inline} />);
    case "hidden":
      return inline.show ? <FlowShown shown={inline.show} /> : null;
  }
}

/** 글자 겹치기 테두리: 원 · 사각형 · 둥근 사각형 · 마름모 · 삼각형 (REVERSAL은 칠하고 글자를 희게) */
function composeShape(circle: string): { path: string | null; filled: boolean } {
  const filled = circle.includes("REVERSAL");
  if (circle.includes("CIRCLE") && !circle.includes("CIRCULATE")) return { path: "circle", filled };
  if (circle.includes("ROUNDED")) return { path: "rounded", filled };
  if (circle.includes("RECTANGLE")) return { path: "M2 2H98V98H2Z", filled };
  if (circle.includes("RHOMBUS")) return { path: "M50 2L98 50L50 98L2 50Z", filled };
  if (circle.includes("TRIANGLE") || circle.includes("TIRANGLE")) return { path: "M50 4L97 94H3Z", filled };
  return { path: null, filled: false };
}

/** 글자 겹치기 · 덧말 (편집하지 않고 그리기만 한다) */
function FlowShown({ shown }: { shown: Shown }) {
  const doc = useFlow();
  if (shown.type === "comment") {
    // 메모: 작은 표시를 두고, 마우스를 올리면 쓴 사람 · 내용
    return (
      <span className="flow-comment" contentEditable={false}>
        <span className="flow-comment__badge" aria-label={`메모: ${shown.author}`} />
        <span className="flow-comment__pop" role="tooltip">
          <b>{shown.author || "메모"}</b>
          {shown.date && <small>{shown.date.slice(0, 10)}</small>}
          <span>{shown.text}</span>
        </span>
      </span>
    );
  }
  const css = charCss(doc.charStyles[shown.style]);
  if (shown.type === "deleted") {
    return (
      <del className="flow-deleted" style={{ ...css, color: DELETION_COLOR, textDecoration: "line-through" }} title={`${shown.author} 지움`}>
        {shown.text}
      </del>
    );
  }
  if (shown.type === "dutmal") {
    return (
      <ruby className="flow-dutmal" style={{ ...css, rubyPosition: shown.below ? "under" : "over" } as CSSProperties}>
        {shown.main}
        <rt>{shown.sub}</rt>
      </ruby>
    );
  }
  const shape = composeShape(shown.circle);
  const scale = Math.max(0.3, (100 + shown.size) / 100);
  const chars = Array.from(shown.text);
  return (
    <span className="flow-compose" style={css}>
      {shape.path && (
        <svg className="flow-compose__shape" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
          {shape.path === "circle" ? (
            <circle cx="50" cy="50" r="47" fill={shape.filled ? "currentColor" : "none"} stroke="currentColor" strokeWidth="5" />
          ) : shape.path === "rounded" ? (
            <rect x="3" y="3" width="94" height="94" rx="22" fill={shape.filled ? "currentColor" : "none"} stroke="currentColor" strokeWidth="5" />
          ) : (
            <path d={shape.path} fill={shape.filled ? "currentColor" : "none"} stroke="currentColor" strokeWidth="5" />
          )}
        </svg>
      )}
      <span
        className={`flow-compose__text${shown.spread ? "" : " flow-compose__text--overlap"}`}
        style={{ fontSize: `${scale / Math.max(1, shown.spread ? chars.length * 0.6 : 1)}em`, color: shape.filled ? "#FFFFFF" : undefined }}
      >
        {shown.spread ? chars.join("") : chars.map((c, i) => <span key={i}>{c}</span>)}
      </span>
    </span>
  );
}

/** 형광펜: 글자 배경을 칠한다 */
function withMark(css: CSSProperties, mark: string | undefined): CSSProperties {
  return mark ? { ...css, backgroundColor: mark } : css;
}

/** 문단 모양 + 문단 테두리/배경. 테두리와 글 사이 간격은 안쪽 여백에 더한다. */
function paraStyle(para: FlowDocument["paraStyles"][number] | undefined, doc: FlowDocument, join?: { top: boolean; bottom: boolean }, char?: CharStyle): CSSProperties {
  const base = paraCss(para, char);
  const bf = para?.borderFill ? doc.borderFills[para.borderFill] : undefined;
  if (!para || !bf || (!bf.background && !bf.left && !bf.right && !bf.top && !bf.bottom)) return base;
  const [t, r, b, l] = para.borderOffset ?? [0, 0, 0, 0];
  return {
    ...base,
    ...borderFillCss(bf),
    // 이어진 테두리: 이웃 문단과 맞닿는 선은 긋지 않는다
    ...(join?.top ? { borderTop: undefined } : {}),
    ...(join?.bottom ? { borderBottom: undefined } : {}),
    paddingTop: px(t),
    paddingBottom: px(b),
    paddingLeft: Number(base.paddingLeft ?? 0) + px(l),
    paddingRight: Number(base.paddingRight ?? 0) + px(r),
  };
}

// 첫가끝 옛한글 자모(아래아 등). 대체 글꼴이 한 글자씩 바뀌면 조합이 깨지므로 묶어서 조합 가능한 글꼴로 그린다.
const OLD_HANGUL = /[\u1100-\u11FF\uA960-\uA97F\uD7B0-\uD7FF]+/g;

function withOldHangul(text: string): ReactNode {
  if (!OLD_HANGUL.test(text)) return text;
  OLD_HANGUL.lastIndex = 0;
  const parts: ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(OLD_HANGUL)) {
    if (m.index > last) parts.push(text.slice(last, m.index));
    parts.push(
      <span key={m.index} className="flow-old-hangul">
        {m[0]}
      </span>,
    );
    last = m.index + m[0].length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

function FlowAutoNumber({ inline }: { inline: Extract<Inline, { type: "autoNumber" }> }) {
  const doc = useFlow();
  const page = useContext(PageNumberContext);
  const total = useContext(TotalPagesContext);
  const n = inline.kind === "page" ? page : inline.kind === "totalPages" ? total : inline.number;
  return (
    <span style={charCss(doc.charStyles[inline.style])}>
      {inline.prefix ?? ""}
      {formatNumberShape(n, inline.format)}
      {inline.suffix ?? ""}
    </span>
  );
}

function FlowNoteRef({ inline }: { inline: Extract<Inline, { type: "note" }> }) {
  const doc = useFlow();
  const number = useContext(NoteNumberContext).get(inline) ?? 0;
  const style = doc.charStyles[inline.style];
  const suffix = inline.endnote ? "" : (doc.noteSuffix ?? ")");
  // 글자 모양이 이미 위첨자면(Word) 한 번 더 올리지 않는다
  if (style?.superscript) {
    return (
      <span className="flow-note-ref" style={charCss(style)}>
        {number}
        {suffix}
      </span>
    );
  }
  return (
    <sup className="flow-note-ref" style={charCss(style)}>
      {number}
      {suffix}
    </sup>
  );
}

function FlowTable({ table }: { table: Table }) {
  const clip = table.clip;
  if (!clip) return <TableBox table={table} />;
  // 행 안을 자른 조각: 머리글 · 위 캡션 / 잘라 보이는 본문 행 / 아래 캡션
  const head = table.rows.slice(0, clip.header);
  const top = table.caption && table.caption.side !== "bottom" ? table.caption : null;
  const bottom = table.caption?.side === "bottom" ? table.caption : null;
  return (
    <span className="flow-table-split" style={{ width: px(table.width) }}>
      {(head.length > 0 || top) && <TableBox table={{ ...table, rows: head, rowIndex: table.rowIndex?.slice(0, clip.header), caption: top }} />}
      <span className="flow-table-split__clip" style={{ height: clip.to != null ? clip.to - clip.from : undefined }}>
        <span className="flow-table-split__body" style={{ marginTop: -clip.from }}>
          <TableBox table={{ ...table, rows: table.rows.slice(clip.header), rowIndex: table.rowIndex?.slice(clip.header), caption: null }} />
        </span>
      </span>
      {bottom && <TableBox table={{ ...table, rows: [], caption: bottom }} />}
    </span>
  );
}

/**
 * 캡션을 개체 옆(왼쪽 · 오른쪽)이나 위 · 아래에 붙인다. 캡션 문단 경로는 "개체경로.cap:문단".
 * 표의 위 · 아래 캡션은 표 안 <caption>으로 그리므로 여기로 오지 않는다.
 */
export function Captioned({ caption, children }: { caption: Caption | null | undefined; children: ReactNode }) {
  const base = useContext(ObjectPathContext);
  if (!caption) return <>{children}</>;
  const side = caption.side;
  const across = side === "left" || side === "right";
  const box = (
    <span
      className="flow-caption flow-caption--side"
      style={across ? { width: caption.width ? px(caption.width) : undefined } : undefined}
    >
      {caption.paragraphs.map((p, i) => (
        <FlowParagraph key={i} paragraph={p} path={base ? `${base}.cap:${i}` : undefined} />
      ))}
    </span>
  );
  const gap = px(caption.gap ?? 0);
  return (
    <span className={`flow-captioned flow-captioned--${side}`} style={{ gap }}>
      {side === "left" || side === "top" ? box : null}
      {children}
      {side === "right" || side === "bottom" ? box : null}
    </span>
  );
}

function TableBox({ table }: { table: Table }) {
  const side = table.caption?.side;
  if (side === "left" || side === "right") {
    return (
      <Captioned caption={table.caption}>
        <TableBox table={{ ...table, caption: null }} />
      </Captioned>
    );
  }
  return <TableGrid table={table} />;
}

function TableGrid({ table }: { table: Table }) {
  const doc = useFlow();
  // 칸 안 문단 경로: "표경로.원래행.열:문단". 쪽에서 잘린 표는 rowIndex로 원래 행 번호를 안다.
  const base = useContext(ObjectPathContext);
  const cellPath = (r: number, c: number, k: number) => (base ? `${base}.${table.rowIndex?.[r] ?? r}.${c}:${k}` : undefined);
  return (
    <table className="flow-table" style={{ width: px(table.width), ...borderFillCss(doc.borderFills[table.borderFill ?? -1]) }}>
      {table.caption && (
        <caption className="flow-caption" style={{ captionSide: table.caption.side === "bottom" ? "bottom" : "top" }}>
          {table.caption.paragraphs.map((p, i) => (
            <FlowParagraph key={i} paragraph={p} path={base ? `${base}.cap:${i}` : undefined} />
          ))}
        </caption>
      )}
      <colgroup>
        {table.colWidths.map((w, i) => (
          <col key={i} style={{ width: px(w) }} />
        ))}
      </colgroup>
      <tbody>
        {table.rows.map((row, r) => (
          <tr key={r}>
            {row.map((cell, c) => (
              <td
                key={c}
                colSpan={cell.colSpan}
                rowSpan={cell.rowSpan}
                style={{
                  height: px(cell.height),
                  verticalAlign: cell.vAlign,
                  padding: cell.padding.map((v) => `${px(v)}px`).join(" "),
                  ...borderFillCss(doc.borderFills[cell.borderFill ?? -1]),
                }}
              >
                {cell.paragraphs.map((p, i) => (
                  <FlowParagraph key={i} paragraph={p} path={cellPath(r, c, i)} />
                ))}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
