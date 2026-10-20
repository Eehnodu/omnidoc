import { CSSProperties, ReactNode, useContext } from "react";
import { Page, Placement, Shape } from "../../../types/flow";
import { FlowContext, FlowParagraph, ObjectPathContext } from "./FlowBlocks";
import { px } from "./style";

/** 쪽(종이 · 본문 영역)을 기준으로 놓이는 개체. 문단 안이 아니라 쪽 위에 따로 그린다. */
export function isPageAnchored(shape: Shape): boolean {
  const rel = shape.placement?.vertRel;
  return rel === "paper" || rel === "page";
}

/** 문단 안에 놓이는 도형. 쪽 기준 도형은 FlowPageShapes가 그리므로 여기서는 건너뛴다. */
export function FlowShapeInline({ shape }: { shape: Shape }) {
  const p = shape.placement;
  if (!p) {
    return (
      <span className="flow-shape-inline">
        <FlowShapeBox shape={shape} />
      </span>
    );
  }
  if (isPageAnchored(shape)) return null;

  const w = px(shape.width);
  const h = px(shape.height);
  if (p.wrap === "behindText" || p.wrap === "inFrontOfText") {
    // 글과 겹쳐 놓이는 개체: 문단을 기준으로 띄운다
    return (
      <span className="flow-shape-float" style={{ ...relativePosition(p, w, h), zIndex: p.wrap === "behindText" ? -1 : 1 }}>
        <FlowShapeBox shape={shape} />
      </span>
    );
  }
  // 자리 차지 · 어울림: 문단 기준 자기 위치에 놓고, 그 아래까지 문단 높이를 잡아 둔다(reservedHeight)
  return (
    <span className="flow-shape-float" style={relativePosition(p, w, h)}>
      <FlowShapeBox shape={shape} />
    </span>
  );
}

/** 문단 기준으로 띄운 자리 차지 · 어울림 개체들이 차지하는 높이 (문단 위쪽부터 가장 아래 개체 끝까지) */
export function reservedHeight(shapes: Shape[]): number {
  let bottom = 0;
  for (const shape of shapes) {
    const p = shape.placement;
    if (!p || isPageAnchored(shape) || p.wrap === "behindText" || p.wrap === "inFrontOfText") continue;
    bottom = Math.max(bottom, Math.max(0, px(p.y)) + px(shape.height));
  }
  return bottom;
}

function horizontalOffset(p: Placement, w: number): string {
  switch (p.horzAlign) {
    case "center":
      return `calc(50% - ${w / 2}px + ${px(p.x)}px)`;
    case "end":
      return `calc(100% - ${w}px - ${px(p.x)}px)`;
    default:
      return `${px(p.x)}px`;
  }
}

/** 크기를 모르는 기준 상자(문단) 안에서 맞춤 · 거리로 위치를 정한다 */
function relativePosition(p: Placement, w: number, h: number): CSSProperties {
  const top =
    p.vertAlign === "center"
      ? `calc(50% - ${h / 2}px + ${px(p.y)}px)`
      : p.vertAlign === "end"
        ? `calc(100% - ${h}px - ${px(p.y)}px)`
        : `${px(p.y)}px`;
  return { left: horizontalOffset(p, w), top };
}

/** 쪽 기준 도형들을 종이 좌표로 그린다. 글 뒤로 놓인 것은 본문 아래에 깔린다. */
export function FlowPageShapes({ page, shapes }: { page: Page; shapes: Shape[] }) {
  if (shapes.length === 0) return null;
  const m = page.margin;
  const paper = { left: 0, top: 0, width: px(page.width), height: px(page.height) };
  const body = {
    left: px(m.left),
    top: px(m.top + m.header),
    width: px(page.width - m.left - m.right),
    height: px(page.height - m.top - m.header - m.bottom - m.footer),
  };

  const place = (start: number, size: number, shapeSize: number, align: Placement["horzAlign"], offset: number) =>
    align === "center" ? start + (size - shapeSize) / 2 + offset : align === "end" ? start + size - shapeSize - offset : start + offset;

  return (
    <>
      {shapes.map((shape, i) => {
        const p = shape.placement!;
        const w = px(shape.width);
        const h = px(shape.height);
        const hArea = p.horzRel === "paper" ? paper : body;
        const vArea = p.vertRel === "paper" ? paper : body;
        return (
          <div
            key={i}
            className="flow-shape-float"
            style={{
              left: place(hArea.left, hArea.width, w, p.horzAlign, px(p.x)),
              top: place(vArea.top, vArea.height, h, p.vertAlign, px(p.y)),
              zIndex: p.wrap === "behindText" ? -1 : 1,
            }}
          >
            <FlowShapeBox shape={shape} />
          </div>
        );
      })}
    </>
  );
}

// ───────── 도형 하나 ─────────

function rgba(hex: string, opacity: number): string {
  if (opacity >= 1) return hex;
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${opacity.toFixed(3)})`;
}

export function FlowShapeBox({ shape }: { shape: Shape }) {
  const base = useContext(ObjectPathContext);
  const doc = useContext(FlowContext);
  const w = px(shape.width);
  const h = px(shape.height);
  const line = shape.line;
  // 한글은 굵기 0도 가장 가는 선으로 그린다
  const lineWidth = line ? Math.max(line.style === "double" ? 3 : 1, px(line.width)) : 0;
  const shadow = shape.shadow ? { x: px(shape.shadow.x), y: px(shape.shadow.y), color: rgba(shape.shadow.color, shape.shadow.opacity) } : null;

  const fill: CSSProperties = {};
  if (shape.fill?.type === "color") fill.backgroundColor = rgba(shape.fill.color, shape.fill.opacity);
  if (shape.fill?.type === "gradient" && shape.fill.colors.length > 0) {
    const colors = shape.fill.colors.length === 1 ? [shape.fill.colors[0], shape.fill.colors[0]] : shape.fill.colors;
    fill.backgroundImage = `linear-gradient(${shape.fill.angle + 90}deg, ${colors.join(", ")})`;
  }
  if (shape.fill?.type === "image" && doc?.images[shape.fill.image]) {
    fill.backgroundImage = `url(${doc.images[shape.fill.image]})`;
    fill.backgroundSize = "100% 100%";
  }

  const box: CSSProperties = {
    width: w,
    height: h,
    transform: shape.rotation ? `rotate(${shape.rotation}deg)` : undefined,
  };

  let body: ReactNode;
  const kind = shape.kind;
  switch (kind.type) {
    case "rect":
    case "ellipse":
      body = (
        <div
          className="flow-shape__body"
          style={{
            ...fill,
            border: line ? `${lineWidth}px ${line.style} ${line.color}` : undefined,
            borderRadius: kind.type === "ellipse" ? "50%" : `${(Math.min(w, h) * kind.radius) / 100}px`,
            boxShadow: shadow ? `${shadow.x}px ${shadow.y}px 0 ${shadow.color}` : undefined,
          }}
        />
      );
      break;
    case "line":
    case "polygon": {
      const dash = line?.style === "dashed" ? `${lineWidth * 4} ${lineWidth * 2}` : line?.style === "dotted" ? `${lineWidth} ${lineWidth * 2}` : undefined;
      const stroke = { stroke: line?.color ?? "none", strokeWidth: lineWidth, strokeDasharray: dash, vectorEffect: "non-scaling-stroke" as const };
      body = (
        <svg
          className="flow-shape__body"
          // 좌표가 이미 px라 viewBox를 두지 않는다. 크기가 0인 SVG는 아예 그려지지 않아서(가로 · 세로선) 최소 1px.
          style={{ overflow: "visible", minWidth: 1, minHeight: 1,filter: shadow ? `drop-shadow(${shadow.x}px ${shadow.y}px 0 ${shadow.color})` : undefined }}
        >
          {kind.type === "line" ? (
            <line x1={kind.x1 * w} y1={kind.y1 * h} x2={kind.x2 * w} y2={kind.y2 * h} {...stroke} />
          ) : kind.closed ? (
            <polygon points={kind.points.map(([x, y]) => `${x * w},${y * h}`).join(" ")} fill={fill.backgroundColor?.toString() ?? "none"} {...stroke} />
          ) : (
            <polyline points={kind.points.map(([x, y]) => `${x * w},${y * h}`).join(" ")} fill="none" {...stroke} />
          )}
        </svg>
      );
      break;
    }
    case "picture": {
      const src = doc?.images[kind.image];
      const c = kind.clip;
      const imgStyle: CSSProperties & { objectViewBox?: string } = {
        objectFit: "fill",
        objectViewBox: c ? `inset(${c.top * 100}% ${c.right * 100}% ${c.bottom * 100}% ${c.left * 100}%)` : undefined,
      };
      body = src ? (
        <img
          className="flow-shape__body"
          src={src}
          alt=""
          draggable={false}
          style={{
            ...imgStyle,
            border: line ? `${lineWidth}px ${line.style} ${line.color}` : undefined,
            boxShadow: shadow ? `${shadow.x}px ${shadow.y}px 0 ${shadow.color}` : undefined,
          }}
        />
      ) : (
        <span className="flow-shape__body flow-image-missing" />
      );
      break;
    }
    case "group":
      body = kind.children.map((child, i) => (
        <div key={i} className="flow-shape-float" style={{ left: px(child.x), top: px(child.y) }}>
          {/* 묶음 안 글상자는 아직 편집하지 않는다 */}
          <ObjectPathContext.Provider value={null}>
            <FlowShapeBox shape={child} />
          </ObjectPathContext.Provider>
        </div>
      ));
      break;
  }

  return (
    <div className="flow-shape" style={box}>
      {body}
      {shape.text && (
        <div
          className={`flow-shape__text flow-shape__text--${shape.text.vAlign}`}
          style={{ padding: shape.text.padding.map((v) => `${px(v)}px`).join(" ") }}
        >
          {shape.text.paragraphs.map((p, i) => (
            <FlowParagraph key={i} paragraph={p} path={base ? `${base}.t:${i}` : undefined} />
          ))}
        </div>
      )}
    </div>
  );
}
