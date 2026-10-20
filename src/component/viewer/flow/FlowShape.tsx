import { CSSProperties, ReactNode, useContext, useId } from "react";
import { Arrow, ImageEffect, Inline, Page, Placement, Shape } from "../../../types/flow";
import { Captioned, FlowParagraph } from "./FlowBlocks";
import { FlowContext, ObjectPathContext } from "./context";
import { FlowEquation } from "./FlowEquation";
import { px } from "./style";
import type { WrapBox, Zone } from "./paginate";

/** 글자처럼 놓이지 않는 개체 (도형 · 그림 · 글상자 · 수식) */
export type Floating = Extract<Inline, { type: "shape" }> | Extract<Inline, { type: "equation" }>;

/** 쪽(종이 · 본문 영역)을 기준으로 놓이는 개체. 문단 안이 아니라 쪽 위에 따로 그린다. */
export function isPageAnchored(obj: { placement: Placement | null }): boolean {
  const rel = obj.placement?.vertRel;
  return rel === "paper" || rel === "page";
}

/** 문단 기준 개체 중 글이 피해 가는 것 (어울림 · 자리 차지): 문단 맨 앞에 띄워서(float) 그린다 */
export function isWrapFloat(inline: Inline): boolean {
  if (inline.type !== "shape" && inline.type !== "equation") return false;
  const p = inline.placement;
  return !!p && !isPageAnchored(inline) && (p.wrap === "square" || p.wrap === "topAndBottom");
}

function FloatingBody({ item }: { item: Floating }) {
  return item.type === "shape" ? <FlowShapeBox shape={item} /> : <FlowEquation eq={{ ...item, placement: null }} />;
}

/**
 * 문단 안에 놓이는 개체. 쪽 기준 개체는 FlowPageShapes가, 어울림 · 자리 차지 개체는
 * FlowWrapFloat가 문단 맨 앞에 그리므로 여기서는 커서 자리만 남긴다.
 */
export function FlowFloatingInline({ item }: { item: Floating }) {
  const p = item.placement;
  if (!p) {
    return item.type === "shape" ? (
      <span className="flow-shape-inline">
        <FlowShapeBox shape={item} />
      </span>
    ) : (
      <FlowEquation eq={item} />
    );
  }
  if (isPageAnchored(item)) return null;
  if (isWrapFloat(item)) return <span className="flow-anchor" />;

  // 글과 겹쳐 놓이는 개체: 문단을 기준으로 띄운다
  const w = px(item.width);
  const h = px(item.height);
  return (
    <span className="flow-shape-float" style={{ ...relativePosition(p, w, h), zIndex: p.wrap === "behindText" ? -1 : 1 }}>
      <FloatingBody item={item} />
    </span>
  );
}

/**
 * 어울림 · 자리 차지 개체: 문단 위쪽에서 세로 거리만큼 내려 띄운다(float).
 * 어울림은 글이 옆으로 흐르고(넓은 쪽, 문단 폭은 그린 뒤 FlowParagraph가 보고 정한다),
 * 자리 차지는 문단 폭 전체를 차지해 글이 위아래로만 놓인다.
 */
export function FlowWrapFloat({ item }: { item: Floating }) {
  const p = item.placement!;
  const w = px(item.width);
  const h = px(item.height);
  const y = px(p.y);
  // 문단 위로 올라간 개체는 자리는 문단 위쪽에, 그림만 올려 그린다
  const vertical: CSSProperties = y < 0 ? { position: "relative", top: y } : { marginTop: y };
  if (p.wrap === "topAndBottom") {
    return (
      <span className="flow-wrap flow-wrap--block" style={{ ...vertical, height: h }}>
        <span className="flow-wrap__box" style={{ marginLeft: horizontalOffset(p, w), width: w, height: h }}>
          <FloatingBody item={item} />
        </span>
      </span>
    );
  }
  const x = px(p.x);
  const side: CSSProperties =
    p.horzAlign === "end"
      ? { float: "right", marginRight: x }
      : p.horzAlign === "center"
        ? { float: "left", marginLeft: `calc(50% - ${w / 2}px + ${x}px)` }
        : { float: "left", marginLeft: x };
  return (
    <span
      className="flow-wrap"
      data-x={p.horzAlign === "start" ? x : undefined}
      data-w={w}
      style={{ ...vertical, ...side, width: w, height: h }}
    >
      <FloatingBody item={item} />
    </span>
  );
}

/**
 * 쪽 기준 개체를 문단 안에서 피할 자리: 문단 위쪽에서 top만큼은 글이 지나가고(shape-outside),
 * 그 아래 개체 높이만큼은 개체 옆(넓은 쪽)이나 아래로 글이 흐른다.
 */
/** inset: 문단 왼쪽 · 오른쪽 안쪽 여백 (피할 자리는 본문 기준이라 문단 글 영역 기준으로 옮긴다) */
export function FlowWrapBox({ box, width, inset = [0, 0] }: { box: WrapBox; width?: number; inset?: [number, number] }) {
  const height = box.top + box.height;
  const clip = `inset(${box.top}px 0 0 0)`;
  if (box.full || width == null) {
    return <span className="flow-wrap" aria-hidden style={{ float: "left", width: "100%", height, shapeOutside: clip }} />;
  }
  // 글은 개체 왼쪽 · 오른쪽 중 넓은 쪽으로 흐른다
  const leftRoom = box.left;
  const rightRoom = width - box.right;
  return leftRoom > rightRoom ? (
    <span className="flow-wrap" aria-hidden style={{ float: "right", width: Math.max(0, width - box.left - inset[1]), height, shapeOutside: clip }} />
  ) : (
    <span className="flow-wrap" aria-hidden style={{ float: "left", width: Math.max(0, box.right - inset[0]), height, shapeOutside: clip }} />
  );
}

/**
 * 어울림 개체를 왼쪽 기준 거리로 놓았는데 문단 오른쪽 절반에 있으면, 글이 넓은 왼쪽으로 흐르게 오른쪽에 띄운다.
 * (문단 폭은 그린 뒤에야 알 수 있다)
 */
export function settleWrapFloats(para: HTMLElement) {
  const width = para.clientWidth;
  for (const el of Array.from(para.children) as HTMLElement[]) {
    if (!el.classList.contains("flow-wrap") || el.dataset.x == null) continue;
    const x = Number(el.dataset.x);
    const w = Number(el.dataset.w);
    if (x + w / 2 > width / 2) {
      el.style.float = "right";
      el.style.marginLeft = "0px";
      el.style.marginRight = `${Math.max(0, width - x - w)}px`;
    } else {
      el.style.float = "left";
      el.style.marginRight = "0px";
      el.style.marginLeft = `${x}px`;
    }
  }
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
/** z: 쌓는 순서를 정해 줄 때 (바탕쪽은 본문 아래), paths: 개체마다 편집 경로 (글상자 문단을 고칠 수 있게) */
export function FlowPageShapes({ page, shapes, z, paths }: { page: Page; shapes: Floating[]; z?: number; paths?: (string | null)[] }) {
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
              zIndex: z ?? (p.wrap === "behindText" ? -1 : 1),
            }}
          >
            <ObjectPathContext.Provider value={paths?.[i] ?? null}>
              <FloatingBody item={shape} />
            </ObjectPathContext.Provider>
          </div>
        );
      })}
    </>
  );
}

/**
 * 쪽 기준 개체 중 글이 피해 가야 하는 것(자리 차지 · 어울림)이 본문에서 차지하는 세로 범위.
 * 본문 영역과 가로로 겹치지 않는(여백에 놓인) 개체는 빼고, y는 본문 위쪽 기준.
 */
export function pageZones(page: Page, items: Floating[]): Zone[] {
  const m = page.margin;
  const bodyTop = px(m.top + m.header);
  const bodyHeight = px(page.height - m.top - m.header - m.bottom - m.footer);
  const bodyLeft = px(m.left);
  const bodyWidth = px(page.width - m.left - m.right);
  const place = (start: number, size: number, shapeSize: number, align: Placement["horzAlign"], offset: number) =>
    align === "center" ? start + (size - shapeSize) / 2 + offset : align === "end" ? start + size - shapeSize - offset : start + offset;
  const out: Zone[] = [];
  for (const item of items) {
    const p = item.placement;
    if (!p || !isPageAnchored(item) || (p.wrap !== "square" && p.wrap !== "topAndBottom")) continue;
    const w = px(item.width);
    const h = px(item.height);
    const left = p.horzRel === "paper" ? place(0, px(page.width), w, p.horzAlign, px(p.x)) : place(bodyLeft, bodyWidth, w, p.horzAlign, px(p.x));
    if (left + w <= bodyLeft + 1 || left >= bodyLeft + bodyWidth - 1) continue;
    const top = p.vertRel === "paper" ? place(0, px(page.height), h, p.vertAlign, px(p.y)) : place(bodyTop, bodyHeight, h, p.vertAlign, px(p.y));
    const l = left - bodyLeft;
    const r = l + w;
    // 옆에 남는 자리가 글자 몇 자도 안 되면 자리 차지처럼 위아래로만
    const side = Math.max(l, bodyWidth - r);
    const zone: Zone = { top: top - bodyTop, bottom: top - bodyTop + h, left: l, right: r, width: bodyWidth, full: p.wrap === "topAndBottom" || side < 48 };
    if (zone.bottom > 0 && zone.top < bodyHeight) out.push(zone);
  }
  return out;
}

// ───────── 도형 하나 ─────────

function rgba(hex: string, opacity: number): string {
  if (opacity >= 1) return hex;
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${opacity.toFixed(3)})`;
}

/** 화살표 모양 (marker 좌표 0~10) */
function ArrowMarker({ id, arrow, color, lineWidth, start }: { id: string; arrow: Arrow; color: string; lineWidth: number; start: boolean }) {
  const factor = [0.7, 1, 1.4];
  const unit = Math.max(6, lineWidth * 3);
  const w = unit * factor[Math.floor(arrow.size / 3) % 3];
  const h = unit * factor[arrow.size % 3];
  const fill = arrow.filled ? color : "#FFFFFF";
  const stroke = { stroke: color, strokeWidth: 1, vectorEffect: "non-scaling-stroke" as const };
  const body =
    arrow.kind === "circle" ? (
      <circle cx="5" cy="5" r="4" fill={fill} {...stroke} />
    ) : arrow.kind === "box" ? (
      <rect x="1" y="1" width="8" height="8" fill={fill} {...stroke} />
    ) : arrow.kind === "diamond" ? (
      <path d="M0 5L5 0L10 5L5 10Z" fill={fill} {...stroke} />
    ) : arrow.kind === "spear" ? (
      <path d="M0 0L10 5L0 10L3 5Z" fill={color} {...stroke} />
    ) : arrow.kind === "concave" ? (
      <path d="M0 0L10 5L0 10L5 5Z" fill={color} {...stroke} />
    ) : (
      <path d="M0 0L10 5L0 10Z" fill={color} {...stroke} />
    );
  // 끝점이 화살 끝에 오게: 모양 가운데(원 · 사각형 · 마름모)나 화살 끝(10)에 맞춘다
  const refX = arrow.kind === "circle" || arrow.kind === "box" || arrow.kind === "diamond" ? 5 : 10;
  return (
    <marker
      id={id}
      viewBox="0 0 10 10"
      refX={refX}
      refY="5"
      markerWidth={h}
      markerHeight={w}
      markerUnits="userSpaceOnUse"
      orient={start ? "auto-start-reverse" : "auto"}
    >
      {body}
    </marker>
  );
}

/** 그림 효과 → CSS filter */
function imageFilter(effect: ImageEffect | null | undefined): string | undefined {
  if (!effect) return undefined;
  const parts = [
    effect.gray && "grayscale(1)",
    effect.blackWhite && "grayscale(1) contrast(8)",
    effect.bright && `brightness(${1 + effect.bright / 100})`,
    effect.contrast && `contrast(${1 + effect.contrast / 100})`,
  ].filter(Boolean);
  return parts.length ? parts.join(" ") : undefined;
}

export function FlowShapeBox({ shape }: { shape: Shape }) {
  const base = useContext(ObjectPathContext);
  const doc = useContext(FlowContext);
  const markerId = useId();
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
      // 열린 선(직선 · 꺾은선 · 곡선)의 시작 · 끝 화살표
      const open = kind.type === "line" || !kind.closed;
      const head = open && line?.head ? `${markerId}h` : undefined;
      const tail = open && line?.tail ? `${markerId}t` : undefined;
      const markers = { markerStart: head ? `url(#${CSS.escape(head)})` : undefined, markerEnd: tail ? `url(#${CSS.escape(tail)})` : undefined };
      body = (
        <svg
          className="flow-shape__body"
          // 좌표가 이미 px라 viewBox를 두지 않는다. 크기가 0인 SVG는 아예 그려지지 않아서(가로 · 세로선) 최소 1px.
          style={{ overflow: "visible", minWidth: 1, minHeight: 1,filter: shadow ? `drop-shadow(${shadow.x}px ${shadow.y}px 0 ${shadow.color})` : undefined }}
        >
          {(head || tail) && line && (
            <defs>
              {head && line.head && <ArrowMarker id={head} arrow={line.head} color={line.color} lineWidth={lineWidth} start />}
              {tail && line.tail && <ArrowMarker id={tail} arrow={line.tail} color={line.color} lineWidth={lineWidth} start={false} />}
            </defs>
          )}
          {kind.type === "line" ? (
            <line x1={kind.x1 * w} y1={kind.y1 * h} x2={kind.x2 * w} y2={kind.y2 * h} {...stroke} {...markers} />
          ) : kind.closed ? (
            <polygon points={kind.points.map(([x, y]) => `${x * w},${y * h}`).join(" ")} fill={fill.backgroundColor?.toString() ?? "none"} {...stroke} />
          ) : (
            <polyline points={kind.points.map(([x, y]) => `${x * w},${y * h}`).join(" ")} fill="none" {...stroke} {...markers} />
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
            filter: imageFilter(kind.effect),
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
          {/* 묶음 안 도형의 경로: "묶음경로.g번호" (글상자 문단은 그 뒤에 ".t:문단") */}
          <ObjectPathContext.Provider value={base ? `${base}.g${i}` : null}>
            <FlowShapeBox shape={child} />
          </ObjectPathContext.Provider>
        </div>
      ));
      break;
  }

  const drawn = (
    <div className="flow-shape" style={box}>
      {body}
      {shape.text && (
        <div
          className={`flow-shape__text flow-shape__text--${shape.text.vAlign}`}
          style={{ padding: shape.text.padding.map((v) => `${px(v)}px`).join(" ") }}
        >
          {shape.text.paragraphs.map((p, i) => (
            // 원본 문단 목록이 없는 글상자(SmartArt 등)는 고쳐도 저장할 자리가 없어 고치지 않는다
            <FlowParagraph key={i} paragraph={p} path={base && shape.text?.list ? `${base}.t:${i}` : undefined} />
          ))}
        </div>
      )}
    </div>
  );
  return shape.caption ? <Captioned caption={shape.caption}>{drawn}</Captioned> : drawn;
}
