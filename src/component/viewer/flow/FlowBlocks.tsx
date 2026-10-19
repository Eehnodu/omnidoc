import { createContext, CSSProperties, useContext } from "react";
import { ImageOff } from "lucide-react";
import { FlowDocument, Image, Inline, Paragraph, Table } from "../../../types/flow";
import { borderFillCss, charCss, paraCss, px } from "./style";
import { FlowShapeInline } from "./FlowShape";

/** 스타일 표 · 이미지는 문서 전체가 공유하므로 컨텍스트로 내려준다. */
export const FlowContext = createContext<FlowDocument | null>(null);

function useFlow(): FlowDocument {
  const doc = useContext(FlowContext);
  if (!doc) throw new Error("FlowContext가 없습니다.");
  return doc;
}

export function FlowParagraph({ paragraph }: { paragraph: Paragraph }) {
  const doc = useFlow();
  const para = doc.paraStyles[paragraph.style];
  const baseChar = charCss(doc.charStyles[paragraph.charStyle]);

  return (
    // 빈 문단도 글자 크기만큼 높이를 차지하도록 첫 글자 모양을 문단에도 준다
    <div className="flow-p" style={{ ...baseChar, ...paraCss(para) }}>
      {para?.bullet && (
        // 내어쓰기 폭만큼 글머리표 자리를 잡아 둘째 줄과 본문 시작이 맞게 한다
        <span className="flow-bullet" style={{ width: para.indent < 0 ? px(-para.indent) : undefined }}>
          {para.bullet}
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
  }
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
