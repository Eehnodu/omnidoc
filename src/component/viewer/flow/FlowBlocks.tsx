import { createContext, CSSProperties, useContext } from "react";
import { ImageOff } from "lucide-react";
import { FlowDocument, Image, Inline, Paragraph, Table } from "../../../types/flow";
import { borderFillCss, charCss, paraCss, px } from "./style";
import { FlowShapeInline, reservedHeight } from "./FlowShape";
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

  return (
    // 빈 문단도 글자 크기만큼 높이를 차지하도록 첫 글자 모양을 문단에도 준다
    <div className="flow-p" style={{ ...baseChar, ...paraCss(para), minHeight: reserved || undefined }}>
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
      return <span style={charCss(doc.charStyles[inline.style])}>{inline.text}</span>;
    case "tab":
      return <span style={charCss(doc.charStyles[inline.style])}>{"\t"}</span>;
    case "lineBreak":
      return <br />;
    case "image":
      return <FlowImage image={inline} />;
    case "table":
      return <FlowTable table={inline} />;
    case "shape":
      return <FlowShapeInline shape={inline} />;
    case "autoNumber":
      return <FlowAutoNumber inline={inline} />;
    case "note":
      return <FlowNoteRef inline={inline} />;
  }
}

function FlowAutoNumber({ inline }: { inline: Extract<Inline, { type: "autoNumber" }> }) {
  const doc = useFlow();
  const page = useContext(PageNumberContext);
  const n = inline.kind === "page" ? page : inline.number;
  return <span style={charCss(doc.charStyles[inline.style])}>{formatNumberShape(n, inline.format)}</span>;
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

function FlowImage({ image }: { image: Image }) {
  const doc = useFlow();
  const src = doc.images[image.id];
  const size = { width: px(image.width), height: px(image.height) };

  if (!src) {
    // WMF · EMF 같이 브라우저가 못 그리는 그림이나 빠진 그림
    return (
      <span className="flow-image-missing" style={size} title={image.id}>
        <ImageOff size={18} />
      </span>
    );
  }

  const c = image.clip;
  const style: CSSProperties & { objectViewBox?: string } = {
    ...size,
    objectFit: "fill",
    objectViewBox: c
      ? `inset(${c.top * 100}% ${c.right * 100}% ${c.bottom * 100}% ${c.left * 100}%)`
      : undefined,
  };
  return <img className="flow-image" src={src} style={style} alt="" draggable={false} />;
}

function FlowTable({ table }: { table: Table }) {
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
