import { createContext, CSSProperties, ReactNode, useContext, useLayoutEffect, useRef } from "react";
import { FlowDocument, Inline, Paragraph, Table } from "../../../types/flow";
import { borderFillCss, charCss, paraCss, px } from "./style";
import { FlowShapeInline, reservedHeight } from "./FlowShape";
import { FlowEquation } from "./FlowEquation";
import { layoutTabs } from "./tabs";
import { openUrl } from "@tauri-apps/plugin-opener";
import { formatNumberShape } from "../../../lib/numberShape";

/** 스타일 표 · 이미지는 문서 전체가 공유하므로 컨텍스트로 내려준다. */
export const FlowContext = createContext<FlowDocument | null>(null);

/** 지금 그리는 쪽의 번호. 자동 번호(쪽 번호)가 쓴다. */
export const PageNumberContext = createContext(1);

/** 각주 · 미주 객체 → 번호. 문서 전체에서 차례대로 매긴다. */
export const NoteNumberContext = createContext<Map<object, number>>(new Map());

function useFlow(): FlowDocument {
  const doc = useContext(FlowContext);
  if (!doc) throw new Error("FlowContext가 없습니다.");
  return doc;
}

export function FlowParagraph({ paragraph }: { paragraph: Paragraph }) {
  const doc = useFlow();
  const para = doc.paraStyles[paragraph.style];
  const baseChar = charCss(doc.charStyles[paragraph.charStyle]);
  const reserved = reservedHeight(paragraph.inlines.filter((i): i is Extract<Inline, { type: "shape" }> => i.type === "shape"));
  const ref = useRef<HTMLDivElement>(null);
  const hasTabs = paragraph.inlines.some((i) => i.type === "tab");
  // 탭 너비는 그린 뒤 실제 위치를 재서 정한다 (화면에 보이기 전에)
  useLayoutEffect(() => {
    if (hasTabs && ref.current) layoutTabs(ref.current, para);
  }, [hasTabs, paragraph, para]);

  return (
    // 빈 문단도 글자 크기만큼 높이를 차지하도록 첫 글자 모양을 문단에도 준다
    <div ref={ref} className="flow-p" style={{ ...baseChar, ...paraStyle(para, doc), minHeight: reserved || undefined }}>
      {(paragraph.marker ?? para?.bullet) && (
        // 내어쓰기 폭만큼 글머리표 · 번호 자리를 잡아 둘째 줄과 본문 시작이 맞게 한다
        <span className="flow-bullet" style={{ minWidth: para && para.indent < 0 ? px(-para.indent) : undefined }}>
          {paragraph.marker ?? para?.bullet}
        </span>
      )}
      {paragraph.inlines.length === 0 ? "​" : paragraph.inlines.map((inline, i) => <FlowInline key={i} inline={inline} />)}
    </div>
  );
}

function FlowInline({ inline }: { inline: Inline }) {
  const doc = useFlow();
  switch (inline.type) {
    case "text":
      if (inline.link) {
        const url = inline.link;
        return (
          <a
            className="flow-link"
            href={url}
            style={charCss(doc.charStyles[inline.style])}
            onClick={(e) => {
              // 앱 창 안에서 따라가지 않고 기본 브라우저로 연다
              e.preventDefault();
              openUrl(url);
            }}
          >
            {withOldHangul(inline.text)}
          </a>
        );
      }
      return <span style={charCss(doc.charStyles[inline.style])}>{withOldHangul(inline.text)}</span>;
    case "tab":
      return <span className="flow-tab" style={charCss(doc.charStyles[inline.style])} />;
    case "lineBreak":
      return <br />;
    case "table":
      return <FlowTable table={inline} />;
    case "shape":
      return <FlowShapeInline shape={inline} />;
    case "autoNumber":
      return <FlowAutoNumber inline={inline} />;
    case "note":
      return <FlowNoteRef inline={inline} />;
    case "equation":
      return <FlowEquation eq={inline} />;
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
      {(head.length > 0 || top) && <TableBox table={{ ...table, rows: head, caption: top }} />}
      <span className="flow-table-split__clip" style={{ height: clip.to != null ? clip.to - clip.from : undefined }}>
        <span className="flow-table-split__body" style={{ marginTop: -clip.from }}>
          <TableBox table={{ ...table, rows: table.rows.slice(clip.header), caption: null }} />
        </span>
      </span>
      {bottom && <TableBox table={{ ...table, rows: [], caption: bottom }} />}
    </span>
  );
}

function TableBox({ table }: { table: Table }) {
  const doc = useFlow();
  return (
    <table className="flow-table" style={{ width: px(table.width), ...borderFillCss(doc.borderFills[table.borderFill ?? -1]) }}>
      {table.caption && (
        // 왼쪽 · 오른쪽 캡션은 아직 위쪽에 둔다
        <caption className="flow-caption" style={{ captionSide: table.caption.side === "bottom" ? "bottom" : "top" }}>
          {table.caption.paragraphs.map((p, i) => (
            <FlowParagraph key={i} paragraph={p} />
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
                  <FlowParagraph key={i} paragraph={p} />
                ))}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
