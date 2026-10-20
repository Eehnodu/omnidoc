import { createContext, CSSProperties, ReactNode, useContext, useLayoutEffect, useRef } from "react";
import { Caption, FlowDocument, Inline, Paragraph, Table } from "../../../types/flow";
import { borderFillCss, charCss, paraCss, px } from "./style";
import { Floating, FlowFloatingInline, FlowWrapBox, FlowWrapFloat, isWrapFloat, settleWrapFloats } from "./FlowShape";
import type { WrapBox } from "./paginate";
import { layoutTabs } from "./tabs";
import { openUrl } from "@tauri-apps/plugin-opener";
import { formatNumberShape } from "../../../lib/numberShape";

/** 스타일 표 · 이미지는 문서 전체가 공유하므로 컨텍스트로 내려준다. */
export const FlowContext = createContext<FlowDocument | null>(null);

/** 지금 그리는 쪽의 번호. 자동 번호(쪽 번호)가 쓴다. */
export const PageNumberContext = createContext(1);

/** 각주 · 미주 객체 → 번호. 문서 전체에서 차례대로 매긴다. */
export const NoteNumberContext = createContext<Map<object, number>>(new Map());

/**
 * 지금 그리는 개체(표 · 도형)의 편집 경로 "문단경로/개체번호". 개체 안 문단(글상자 등)이 자기 경로를 만들 때 쓴다.
 * 편집할 수 없는 곳(머리말 · 쪽 기준 도형 · 재기용 화면)은 null.
 */
export const ObjectPathContext = createContext<string | null>(null);

function useFlow(): FlowDocument {
  const doc = useContext(FlowContext);
  if (!doc) throw new Error("FlowContext가 없습니다.");
  return doc;
}

/** path: 편집 경로 (편집할 수 없는 문단은 없음). 화면 요소의 data-path로 달아 커서 위치를 찾는다. */
/** wraps: 쪽 기준 개체를 피할 자리 (쪽에 놓을 때 쪽 나누기가 정한다), bodyWidth: 본문(단) 폭 */
export function FlowParagraph({ paragraph, path, wraps, bodyWidth }: { paragraph: Paragraph; path?: string; wraps?: WrapBox[]; bodyWidth?: number }) {
  const doc = useFlow();
  const para = doc.paraStyles[paragraph.style];
  const baseChar = charCss(doc.charStyles[paragraph.charStyle]);
  const ref = useRef<HTMLDivElement>(null);
  const hasTabs = paragraph.inlines.some((i) => i.type === "tab");
  const floats = paragraph.inlines.flatMap((inline, i) => (isWrapFloat(inline) ? [{ inline: inline as Floating, i }] : []));
  // 어울림 개체가 놓일 쪽 · 탭 너비는 그린 뒤 실제 폭 · 위치를 재서 정한다 (화면에 보이기 전에)
  useLayoutEffect(() => {
    if (!ref.current) return;
    if (floats.length) settleWrapFloats(ref.current);
    if (hasTabs) layoutTabs(ref.current, para);
  }, [hasTabs, paragraph, para, floats.length]);

  return (
    // 빈 문단도 글자 크기만큼 높이를 차지하도록 첫 글자 모양을 문단에도 준다
    <div ref={ref} className="flow-p" data-path={path} style={{ ...baseChar, ...paraStyle(para, doc) }}>
      {wraps?.map((box, k) => <FlowWrapBox key={`w${k}`} box={box} width={bodyWidth} />)}
      {/* 글이 피해 가는 개체는 문단 위쪽 기준이라 맨 앞에 띄운다 (제자리에는 커서 자리만 남긴다) */}
      {floats.map(({ inline, i }) => (
        <ObjectPathContext.Provider key={`f${i}`} value={path ? `${path}/${i}` : null}>
          <FlowWrapFloat item={inline} />
        </ObjectPathContext.Provider>
      ))}
      {(paragraph.marker ?? para?.bullet) && (
        // 내어쓰기 폭만큼 글머리표 · 번호 자리를 잡아 둘째 줄과 본문 시작이 맞게 한다
        <span className="flow-bullet" style={{ minWidth: para && para.indent < 0 ? px(-para.indent) : undefined }}>
          {paragraph.marker ?? para?.bullet}
        </span>
      )}
      {paragraph.inlines.map((inline, i) => (
        <FlowInline key={i} inline={inline} index={i} path={path} />
      ))}
      {/* 그릴 것이 없는 문단(빈 문단 · 구역 정의만 있는 문단)도 한 줄 높이와 커서 자리를 갖게 한다 */}
      {paragraph.inlines.every((i) => i.type === "hidden") && "\u200b"}
    </div>
  );
}

/** 글자 조각 하나. 화면 요소에 data-i(조각 번호)를 달아 커서 위치와 모델 위치를 서로 바꾼다. */
function FlowInline({ inline, index, path }: { inline: Inline; index: number; path?: string }) {
  const doc = useFlow();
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
            style={charCss(doc.charStyles[inline.style])}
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
        <span data-i={index} style={charCss(doc.charStyles[inline.style])}>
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
      return null;
  }
}

/** 문단 모양 + 문단 테두리/배경. 테두리와 글 사이 간격은 안쪽 여백에 더한다. */
function paraStyle(para: FlowDocument["paraStyles"][number] | undefined, doc: FlowDocument): CSSProperties {
  const base = paraCss(para);
  const bf = para?.borderFill ? doc.borderFills[para.borderFill] : undefined;
  if (!para || !bf || (!bf.background && !bf.left && !bf.right && !bf.top && !bf.bottom)) return base;
  const [t, r, b, l] = para.borderOffset ?? [0, 0, 0, 0];
  return {
    ...base,
    ...borderFillCss(bf),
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
  const n = inline.kind === "page" ? page : inline.number;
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
  return (
    <sup className="flow-note-ref" style={charCss(doc.charStyles[inline.style])}>
      {number}
      {inline.endnote ? "" : ")"}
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
