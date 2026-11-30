/** 슬라이드 쇼: 전체 화면 · 전환 · 클릭마다 애니메이션 · 발표자 보기 · 펜 · 레이저 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Doc, Effect, SlideModel } from "./model";
import { SlideCanvas } from "./SlideView";

interface Props {
  doc: Doc;
  start: number;
  presenter: boolean;
  onExit: (at: number) => void;
}

/** 클릭 단계: 단계마다 일어나는 효과들 */
function stepsOf(s: SlideModel): Effect[][] {
  const steps: Effect[][] = [];
  for (const e of s.effects) {
    if (e.trigger === "click" || !steps.length) steps.push([e]);
    else steps[steps.length - 1].push(e);
  }
  return steps;
}

/** 단계 k 까지 했을 때 도형별 상태 */
function shapeStates(s: SlideModel, step: number): Map<string, { visible: boolean; anim?: string }> {
  const m = new Map<string, { visible: boolean; anim?: string }>();
  // 처음: 나타내기 효과가 있는 도형은 숨김
  for (const e of s.effects) if (e.cls === "entr" && !m.has(e.spid)) m.set(e.spid, { visible: false });
  const steps = stepsOf(s);
  // 클릭 없이 시작하는 (첫 효과가 함께 · 다음) 단계는 0 단계에 바로
  const auto = steps.length && steps[0][0].trigger !== "click" ? 1 : 0;
  for (let k = 0; k < Math.min(step + auto, steps.length); k++) {
    for (const e of steps[k]) {
      const last = k === step + auto - 1;
      const anim = last ? animName(e) : undefined;
      if (e.cls === "entr") m.set(e.spid, { visible: true, anim });
      else if (e.cls === "exit") m.set(e.spid, { visible: !last ? false : true, anim: last ? anim : undefined });
      else m.set(e.spid, { visible: m.get(e.spid)?.visible ?? true, anim });
    }
  }
  return m;
}

function animName(e: Effect): string {
  const base = e.cls === "exit" ? "out" : e.cls === "emph" ? "emph" : "in";
  const kind = e.cls === "emph" ? (e.preset === 8 ? "spin" : e.preset === 6 ? "grow" : "fadehalf") : e.preset === 10 ? "fade" : e.preset === 2 ? "fly" : e.preset === 22 ? "wipe" : e.preset === 53 ? "zoom" : "appear";
  return `sl-a-${base}-${kind}`;
}

export default function SlideShow({ doc, start, presenter, onExit }: Props) {
  const visible = useMemo(() => doc.slides.map((s, i) => ({ s, i })).filter((x) => !x.s.hidden || x.i === start), [doc, start]);
  const [pos, setPos] = useState(() => Math.max(0, visible.findIndex((x) => x.i === start)));
  const [step, setStep] = useState(0);
  const [prev, setPrev] = useState<{ slide: SlideModel; key: number } | null>(null);
  const [tool, setTool] = useState<"none" | "pen" | "laser">("none");
  const [ink, setInk] = useState<number[][][]>([]);
  const [black, setBlack] = useState<"" | "black" | "white">("");
  const [t0] = useState(() => Date.now());
  const [now, setNow] = useState(Date.now());
  const [laser, setLaser] = useState<[number, number] | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: window.innerWidth, h: window.innerHeight });
  const cur = visible[pos]?.s;
  const steps = useMemo(() => (cur ? stepsOf(cur) : []), [cur]);
  const totalSteps = steps.length ? steps.length - (steps[0][0].trigger !== "click" ? 1 : 0) : 0;

  useEffect(() => {
    root.current?.requestFullscreen?.().catch(() => {});
    const onFs = () => !document.fullscreenElement && onExit(visible[pos]?.i ?? start);
    const t = window.setTimeout(() => document.addEventListener("fullscreenchange", onFs), 500);
    const r = () => setSize({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener("resize", r);
    const tick = window.setInterval(() => setNow(Date.now()), 1000);
    return () => {
      window.clearTimeout(t);
      document.removeEventListener("fullscreenchange", onFs);
      window.removeEventListener("resize", r);
      window.clearInterval(tick);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const go = useCallback(
    (to: number) => {
      if (to < 0) return;
      if (to >= visible.length) {
        exit();
        return;
      }
      if (cur) setPrev({ slide: cur, key: Date.now() });
      setPos(to);
      setStep(0);
      setInk([]);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [visible, cur],
  );
  const next = useCallback(() => {
    if (step < totalSteps) setStep(step + 1);
    else go(pos + 1);
  }, [step, totalSteps, go, pos]);
  const back = useCallback(() => {
    if (step > 0) setStep(step - 1);
    else go(pos - 1);
  }, [step, go, pos]);
  const exit = () => {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    onExit(visible[pos]?.i ?? start);
  };

  // 자동으로 넘기기 (전환 시간)
  useEffect(() => {
    const tr = cur?.transition;
    if (!tr?.advTime || step < totalSteps) return;
    const t = window.setTimeout(() => go(pos + 1), tr.advTime);
    return () => window.clearTimeout(t);
  }, [cur, step, totalSteps, go, pos]);

  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const k = e.key;
      if (["ArrowRight", "ArrowDown", "PageDown", " ", "Enter", "n", "N"].includes(k)) (e.preventDefault(), next());
      else if (["ArrowLeft", "ArrowUp", "PageUp", "Backspace", "p", "P"].includes(k)) (e.preventDefault(), back());
      else if (k === "Home") go(0);
      else if (k === "End") go(visible.length - 1);
      else if (k === "Escape") exit();
      else if (k === "b" || k === "B" || k === ".") setBlack((v) => (v === "black" ? "" : "black"));
      else if (k === "w" || k === "W" || k === ",") setBlack((v) => (v === "white" ? "" : "white"));
      else if (/^\d$/.test(k)) {
        // 숫자 + Enter 로 그 슬라이드
        numBuf.current += k;
      }
      if (k === "Enter" && numBuf.current) {
        const n = Number(numBuf.current) - 1;
        numBuf.current = "";
        const at = visible.findIndex((x) => x.i === n);
        if (at >= 0) go(at);
      }
    };
    window.addEventListener("keydown", on, true);
    return () => window.removeEventListener("keydown", on, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [next, back, go, visible]);
  const numBuf = useRef("");

  if (!cur) return null;
  const states = shapeStates(cur, step);
  const hide = new Set([...states].filter(([, v]) => !v.visible).map(([k]) => k));
  const areaW = presenter ? size.w * 0.62 : size.w;
  const areaH = presenter ? size.h * 0.7 : size.h;
  const scale = Math.min(areaW / doc.width, areaH / doc.height);
  const tr = cur.transition;
  const nextSlide = visible[pos + 1]?.s;

  const slideBox = (
    <div className="sl-show__stage" style={{ width: doc.width * scale, height: doc.height * scale }} onClick={(e) => tool === "none" && (e.button === 0 ? next() : undefined)} onContextMenu={(e) => (e.preventDefault(), back())}>
      {prev && tr && tr.kind !== "none" && tr.kind !== "cut" && (
        <div key={`p${prev.key}`} className={`sl-show__layer sl-tr-out sl-tr-${tr.kind}${tr.dir ? `-${tr.dir}` : ""}`} style={{ animationDuration: `${tr.dur}ms` }} onAnimationEnd={() => setPrev(null)}>
          <div style={{ transform: `scale(${scale})`, transformOrigin: "0 0" }}>
            <SlideCanvas slide={prev.slide} />
          </div>
        </div>
      )}
      <div key={`c${pos}`} className={`sl-show__layer ${prev && tr && tr.kind !== "none" ? `sl-tr-in sl-tr-${tr.kind}${tr.dir ? `-${tr.dir}` : ""}` : ""}`} style={{ animationDuration: `${tr?.dur ?? 500}ms` }}>
        <div style={{ transform: `scale(${scale})`, transformOrigin: "0 0" }} className="sl-show__slide">
          <SlideCanvas slide={cur} hideShapes={hide} />
          <style>{[...states].filter(([, v]) => v.anim).map(([id, v]) => `.sl-show__slide [data-id="${id}"]{animation:${v.anim} ${cur.effects.find((e) => e.spid === id)?.dur ?? 500}ms both}`).join("\n")}</style>
        </div>
      </div>
      {/* 펜 · 레이저 */}
      <svg
        className="sl-show__ink"
        width={doc.width * scale}
        height={doc.height * scale}
        style={{ pointerEvents: tool === "none" ? "none" : "auto", cursor: tool === "laser" ? "none" : tool === "pen" ? "crosshair" : undefined }}
        onPointerDown={(e) => {
          if (tool !== "pen") return;
          (e.target as Element).setPointerCapture(e.pointerId);
          const r = (e.currentTarget as SVGElement).getBoundingClientRect();
          setInk((v) => [...v, [[e.clientX - r.left, e.clientY - r.top]]]);
        }}
        onPointerMove={(e) => {
          const r = (e.currentTarget as SVGElement).getBoundingClientRect();
          if (tool === "laser") setLaser([e.clientX - r.left, e.clientY - r.top]);
          if (tool === "pen" && e.buttons) setInk((v) => [...v.slice(0, -1), [...(v[v.length - 1] ?? []), [e.clientX - r.left, e.clientY - r.top]]]);
        }}
        onPointerLeave={() => setLaser(null)}
      >
        {ink.map((s, i) => (
          <polyline key={i} points={s.map((p) => p.join(",")).join(" ")} fill="none" stroke="#e53935" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" />
        ))}
        {tool === "laser" && laser && <circle cx={laser[0]} cy={laser[1]} r={7} fill="rgba(255,0,0,0.85)" style={{ filter: "drop-shadow(0 0 6px red)" }} />}
      </svg>
      {black && <div className="sl-show__blank" style={{ background: black }} onClick={() => setBlack("")} />}
    </div>
  );

  const elapsed = Math.floor((now - t0) / 1000);
  const clock = `${String(Math.floor(elapsed / 3600)).padStart(2, "0")}:${String(Math.floor((elapsed % 3600) / 60)).padStart(2, "0")}:${String(elapsed % 60).padStart(2, "0")}`;
  return (
    <div ref={root} className={`sl-show${presenter ? " is-presenter" : ""}`}>
      {presenter ? (
        <div className="sl-show__presenter">
          <div className="sl-show__main">
            <div className="sl-show__bar">
              <span>{clock}</span>
              <span>{new Date(now).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" })}</span>
            </div>
            {slideBox}
            <div className="sl-show__bar">
              <button onClick={back}>◀ 이전</button>
              <span>
                {visible[pos].i + 1} / {doc.slides.length}
                {totalSteps ? ` · 애니메이션 ${step}/${totalSteps}` : ""}
              </span>
              <button onClick={next}>다음 ▶</button>
              <button className={tool === "pen" ? "is-on" : ""} onClick={() => setTool(tool === "pen" ? "none" : "pen")}>
                펜
              </button>
              <button className={tool === "laser" ? "is-on" : ""} onClick={() => setTool(tool === "laser" ? "none" : "laser")}>
                레이저
              </button>
              <button onClick={() => setInk([])}>지우기</button>
              <button onClick={() => setBlack(black ? "" : "black")}>검은 화면</button>
              <button onClick={exit}>쇼 마침</button>
            </div>
          </div>
          <div className="sl-show__side">
            <span className="sl-show__label">다음 슬라이드</span>
            {nextSlide ? (
              <div className="sl-show__next" style={{ width: 320, height: (320 * doc.height) / doc.width }}>
                <div style={{ transform: `scale(${320 / doc.width})`, transformOrigin: "0 0" }}>
                  <SlideCanvas slide={nextSlide} />
                </div>
              </div>
            ) : (
              <div className="sl-show__next sl-show__end">쇼 끝</div>
            )}
            <span className="sl-show__label">메모</span>
            <div className="sl-show__notes">{cur.notes || "메모 없음"}</div>
          </div>
        </div>
      ) : (
        <>
          {slideBox}
          <div className="sl-show__hud">
            <button onClick={back} title="이전">◀</button>
            <button onClick={next} title="다음">▶</button>
            <button className={tool === "pen" ? "is-on" : ""} onClick={() => setTool(tool === "pen" ? "none" : "pen")} title="펜">
              ✎
            </button>
            <button className={tool === "laser" ? "is-on" : ""} onClick={() => setTool(tool === "laser" ? "none" : "laser")} title="레이저 포인터">
              ●
            </button>
            <button onClick={exit} title="쇼 마침 (Esc)">✕</button>
            <span>
              {visible[pos].i + 1} / {doc.slides.length}
            </span>
          </div>
        </>
      )}
    </div>
  );
}
