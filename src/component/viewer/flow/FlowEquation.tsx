import { useLayoutEffect, useMemo, useRef } from "react";
import { Inline } from "../../../types/flow";
import { hwpEquationToMathML } from "../../../lib/hwpEquation";
import { px } from "./style";

type Equation = Extract<Inline, { type: "equation" }>;

/**
 * 수식: 한글이 계산해 둔 크기의 상자를 글자처럼 놓고, 그 안에 MathML을 그린다.
 * 상자 크기가 고정이라 쪽 배치 계산은 글꼴 차이와 상관없이 한글과 같고,
 * 그려진 수식은 상자에 맞게 줄이거나 늘려 바탕선을 맞춘다.
 */
export function FlowEquation({ eq }: { eq: Equation }) {
  const html = useMemo(() => eq.mathml ?? hwpEquationToMathML(eq.script), [eq.script, eq.mathml]);
  const boxRef = useRef<HTMLSpanElement>(null);
  const mathRef = useRef<HTMLSpanElement>(null);
  const width = px(eq.width);
  const height = px(eq.height);
  // 바탕선: 상자 위에서부터 높이의 baseline%
  const baseline = (height * eq.baseline) / 100;

  useLayoutEffect(() => {
    const box = boxRef.current;
    const inner = mathRef.current;
    // 쪽 배치용 측정 영역에서는 상자 크기만 있으면 된다
    if (!box || !inner || box.closest(".flow-measure")) return;
    fitLater({ box, inner, width, height, baseline });
  }, [html, width, height, baseline]);

  return (
    <span
      ref={boxRef}
      className="flow-eq"
      style={{
        width,
        height,
        // 상자 아래쪽을 바탕선 밑으로 내려 수식 바탕선과 글자 바탕선을 맞춘다
        verticalAlign: -(height - baseline),
        marginLeft: px(eq.margin[0]),
        marginRight: px(eq.margin[1]),
        color: eq.color,
        fontSize: px(eq.fontSize),
      }}
    >
      <span ref={mathRef} className="flow-eq__math">
        <span className="flow-eq__base" />
        <span dangerouslySetInnerHTML={{ __html: html }} />
      </span>
    </span>
  );
}

interface FitJob {
  box: HTMLElement;
  inner: HTMLElement;
  width: number;
  height: number;
  baseline: number;
}

// 수식마다 재고 고치면 그때마다 레이아웃을 다시 하므로, 한 번에 모아 전부 재고 나서 전부 고친다.
// 마이크로태스크는 화면을 그리기 전에 돌아서 맞추기 전 모습이 보이지 않는다.
let queue: FitJob[] = [];

function fitLater(job: FitJob) {
  if (queue.length === 0) queueMicrotask(flush);
  queue.push(job);
}

function flush() {
  const jobs = queue.filter((j) => j.box.isConnected);
  queue = [];
  for (const j of jobs) j.inner.style.transform = "";
  const fits = jobs.map(measure);
  jobs.forEach((j, k) => {
    const fit = fits[k];
    if (!fit) return;
    j.inner.style.transformOrigin = `0 ${fit.base}px`;
    j.inner.style.transform = `translate(${fit.left}px, ${j.baseline - fit.base}px) scale(${fit.scale})`;
  });
}

/** 그려진 수식의 폭 · 바탕선 위아래 높이를 재서 상자에 들어갈 배율을 구한다 */
function measure({ box, inner, width, height, baseline }: FitJob) {
  const math = inner.querySelector("math");
  const marker = inner.firstElementChild;
  if (!math || !marker) return null;
  // 배율(transform)을 건 화면에서도 문서 좌표로 잰다
  const zoom = box.offsetWidth ? box.getBoundingClientRect().width / box.offsetWidth : 1;
  const r = math.getBoundingClientRect();
  if (!r.width || !r.height || !zoom) return null;
  const top = inner.getBoundingClientRect().top;
  // 표시용 빈 상자(높이 0)는 바탕선 위에 놓인다
  const base = (marker.getBoundingClientRect().bottom - top) / zoom;
  const w = r.width / zoom;
  const ascent = base - (r.top - top) / zoom;
  const descent = (r.bottom - top) / zoom - base;
  // 폭에 맞추는 것을 우선한다. MathML 괄호 · 첨자는 한글 수식 글꼴보다 위아래로 길어서
  // 높이까지 꼭 맞추면 지나치게 작아지므로, 위아래는 상자를 조금 넘어도 둔다 (쪽 배치에는 영향 없음).
  const vertical = Math.min(ascent > 0 ? baseline / ascent : Infinity, descent > 0 ? (height - baseline) / descent : Infinity);
  const fit = Math.min(width / w, vertical * 1.4);
  // 크게 늘리면 분수 등이 윗줄에 겹치므로 늘리는 쪽은 조금만 허용한다
  const scale = Math.max(0.3, Math.min(fit, 1.05));
  return { base, scale, left: (width - w * scale) / 2 };
}
