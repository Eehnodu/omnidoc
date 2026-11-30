/** PowerPoint 프리셋 도형 → SVG 경로 (자주 쓰는 것). 모르는 이름은 사각형. adj 값은 1/100000 단위. */

export interface GeoPath {
  d: string;
  fill: boolean;
  stroke: boolean;
  /** 어둡게 칠할 면 (원통 윗면 등): 0 보통 · 음수 어둡게 · 양수 밝게 */
  shade?: number;
}

const f = (v: number) => (Math.round(v * 100) / 100).toString();

function poly(pts: [number, number][], close = true): string {
  return pts.map(([x, y], i) => `${i ? "L" : "M"}${f(x)} ${f(y)}`).join(" ") + (close ? " Z" : "");
}

function ellipse(cx: number, cy: number, rx: number, ry: number): string {
  return `M${f(cx - rx)} ${f(cy)} A${f(rx)} ${f(ry)} 0 1 0 ${f(cx + rx)} ${f(cy)} A${f(rx)} ${f(ry)} 0 1 0 ${f(cx - rx)} ${f(cy)} Z`;
}

function roundRect(x: number, y: number, w: number, h: number, r: number): string {
  r = Math.max(0, Math.min(r, w / 2, h / 2));
  return `M${f(x + r)} ${f(y)} H${f(x + w - r)} A${f(r)} ${f(r)} 0 0 1 ${f(x + w)} ${f(y + r)} V${f(y + h - r)} A${f(r)} ${f(r)} 0 0 1 ${f(x + w - r)} ${f(y + h)} H${f(x + r)} A${f(r)} ${f(r)} 0 0 1 ${f(x)} ${f(y + h - r)} V${f(y + r)} A${f(r)} ${f(r)} 0 0 1 ${f(x + r)} ${f(y)} Z`;
}

function star(n: number, w: number, h: number, inner: number, rot = -Math.PI / 2): string {
  const pts: [number, number][] = [];
  for (let i = 0; i < n * 2; i++) {
    const r = i % 2 ? inner : 1;
    const a = rot + (i * Math.PI) / n;
    pts.push([w / 2 + (Math.cos(a) * r * w) / 2, h / 2 + (Math.sin(a) * r * h) / 2]);
  }
  return poly(pts);
}

function regular(n: number, w: number, h: number, rot = -Math.PI / 2): string {
  const pts: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    const a = rot + (i * 2 * Math.PI) / n;
    pts.push([w / 2 + (Math.cos(a) * w) / 2, h / 2 + (Math.sin(a) * h) / 2]);
  }
  return poly(pts);
}

/** 각도 (도, 시계 방향, 0 = 오른쪽) 의 타원 위 점 */
function onEllipse(cx: number, cy: number, rx: number, ry: number, deg: number): [number, number] {
  const a = (deg * Math.PI) / 180;
  return [cx + rx * Math.cos(a), cy + ry * Math.sin(a)];
}

function arcPath(cx: number, cy: number, rx: number, ry: number, st: number, en: number, move = true): string {
  let sweep = en - st;
  while (sweep <= 0) sweep += 360;
  const [x1, y1] = onEllipse(cx, cy, rx, ry, st);
  const [x2, y2] = onEllipse(cx, cy, rx, ry, st + sweep);
  return `${move ? `M${f(x1)} ${f(y1)}` : `L${f(x1)} ${f(y1)}`} A${f(rx)} ${f(ry)} 0 ${sweep > 180 ? 1 : 0} 1 ${f(x2)} ${f(y2)}`;
}

export function presetPaths(prst: string, w: number, h: number, av: Record<string, number> = {}): GeoPath[] {
  const ss = Math.min(w, h);
  const a = (name: string, def: number) => (av[name] ?? def) / 100000;
  const P = (d: string, fill = true, stroke = true, shade?: number): GeoPath => ({ d, fill, stroke, shade });
  switch (prst) {
    case "rect":
    case "flowChartProcess":
    case "textBox":
      return [P(poly([[0, 0], [w, 0], [w, h], [0, h]]))];
    case "roundRect":
      return [P(roundRect(0, 0, w, h, ss * a("adj", 16667)))];
    case "flowChartAlternateProcess":
      return [P(roundRect(0, 0, w, h, ss * 0.1667))];
    case "round1Rect": {
      const r = ss * a("adj", 16667);
      return [P(`M0 0 H${f(w - r)} A${f(r)} ${f(r)} 0 0 1 ${f(w)} ${f(r)} V${f(h)} H0 Z`)];
    }
    case "round2SameRect": {
      const r = ss * a("adj1", 16667);
      return [P(`M${f(r)} 0 H${f(w - r)} A${f(r)} ${f(r)} 0 0 1 ${f(w)} ${f(r)} V${f(h)} H0 V${f(r)} A${f(r)} ${f(r)} 0 0 1 ${f(r)} 0 Z`)];
    }
    case "snip1Rect": {
      const s = ss * a("adj", 16667);
      return [P(poly([[0, 0], [w - s, 0], [w, s], [w, h], [0, h]]))];
    }
    case "snip2SameRect": {
      const s = ss * a("adj1", 16667);
      return [P(poly([[s, 0], [w - s, 0], [w, s], [w, h], [0, h], [0, s]]))];
    }
    case "ellipse":
    case "flowChartConnector":
      return [P(ellipse(w / 2, h / 2, w / 2, h / 2))];
    case "triangle":
    case "flowChartExtract":
      return [P(poly([[w * a("adj", 50000), 0], [w, h], [0, h]]))];
    case "flowChartMerge":
      return [P(poly([[0, 0], [w, 0], [w / 2, h]]))];
    case "rtTriangle":
      return [P(poly([[0, 0], [w, h], [0, h]]))];
    case "diamond":
    case "flowChartDecision":
      return [P(poly([[w / 2, 0], [w, h / 2], [w / 2, h], [0, h / 2]]))];
    case "parallelogram": {
      const x = ss * a("adj", 25000);
      return [P(poly([[x, 0], [w, 0], [w - x, h], [0, h]]))];
    }
    case "flowChartInputOutput":
      return [P(poly([[w * 0.2, 0], [w, 0], [w * 0.8, h], [0, h]]))];
    case "trapezoid": {
      const x = ss * a("adj", 25000);
      return [P(poly([[x, 0], [w - x, 0], [w, h], [0, h]]))];
    }
    case "flowChartManualOperation":
      return [P(poly([[0, 0], [w, 0], [w * 0.8, h], [w * 0.2, h]]))];
    case "flowChartManualInput":
      return [P(poly([[0, h * 0.2], [w, 0], [w, h], [0, h]]))];
    case "pentagon":
      return [P(regular(5, w, h))];
    case "hexagon": {
      const x = ss * a("adj", 25000);
      return [P(poly([[x, 0], [w - x, 0], [w, h / 2], [w - x, h], [x, h], [0, h / 2]]))];
    }
    case "flowChartPreparation":
      return [P(poly([[w * 0.2, 0], [w * 0.8, 0], [w, h / 2], [w * 0.8, h], [w * 0.2, h], [0, h / 2]]))];
    case "heptagon":
      return [P(regular(7, w, h))];
    case "octagon": {
      const x = ss * a("adj", 29289);
      return [P(poly([[x, 0], [w - x, 0], [w, x], [w, h - x], [w - x, h], [x, h], [0, h - x], [0, x]]))];
    }
    case "decagon":
      return [P(regular(10, w, h, 0))];
    case "dodecagon":
      return [P(regular(12, w, h, Math.PI / 12))];
    case "star4":
      return [P(star(4, w, h, a("adj", 12500) * 2))];
    case "star5":
      return [P(star(5, w, h, 0.382))];
    case "star6":
      return [P(star(6, w, h, 0.577))];
    case "star7":
      return [P(star(7, w, h, 0.6))];
    case "star8":
      return [P(star(8, w, h, a("adj", 38250) * 2))];
    case "star10":
      return [P(star(10, w, h, 0.76))];
    case "star12":
      return [P(star(12, w, h, a("adj", 37500) * 2))];
    case "star16":
    case "star24":
    case "star32":
      return [P(star(Number(prst.slice(4)), w, h, a("adj", 37500) * 2))];
    case "irregularSeal1":
    case "irregularSeal2":
      return [P(star(11, w, h, 0.55, -1.2))];
    case "plus":
    case "mathPlus": {
      const t = prst === "plus" ? ss * a("adj", 25000) : ss * 0.2;
      const cx = w / 2;
      const cy = h / 2;
      const hw = prst === "plus" ? (w - 2 * t) / 2 : ss * 0.1;
      if (prst === "plus") return [P(poly([[t, 0], [w - t, 0], [w - t, t], [w, t], [w, h - t], [w - t, h - t], [w - t, h], [t, h], [t, h - t], [0, h - t], [0, t], [t, t]]))];
      return [P(poly([[cx - hw, h * 0.15], [cx + hw, h * 0.15], [cx + hw, cy - hw], [w * 0.85, cy - hw], [w * 0.85, cy + hw], [cx + hw, cy + hw], [cx + hw, h * 0.85], [cx - hw, h * 0.85], [cx - hw, cy + hw], [w * 0.15, cy + hw], [w * 0.15, cy - hw], [cx - hw, cy - hw]]))];
    }
    case "mathMinus":
      return [P(poly([[w * 0.15, h * 0.4], [w * 0.85, h * 0.4], [w * 0.85, h * 0.6], [w * 0.15, h * 0.6]]))];
    case "mathEqual":
      return [P(`${poly([[w * 0.15, h * 0.25], [w * 0.85, h * 0.25], [w * 0.85, h * 0.42], [w * 0.15, h * 0.42]])} ${poly([[w * 0.15, h * 0.58], [w * 0.85, h * 0.58], [w * 0.85, h * 0.75], [w * 0.15, h * 0.75]])}`)];
    case "mathMultiply": {
      const c = (x: number, y: number): [number, number] => [w / 2 + x * w, h / 2 + y * h];
      return [P(poly([c(-0.35, -0.25), c(-0.25, -0.35), c(0, -0.1), c(0.25, -0.35), c(0.35, -0.25), c(0.1, 0), c(0.35, 0.25), c(0.25, 0.35), c(0, 0.1), c(-0.25, 0.35), c(-0.35, 0.25), c(-0.1, 0)]))];
    }
    case "mathDivide":
      return [P(`${poly([[w * 0.15, h * 0.42], [w * 0.85, h * 0.42], [w * 0.85, h * 0.58], [w * 0.15, h * 0.58]])} ${ellipse(w / 2, h * 0.22, ss * 0.09, ss * 0.09)} ${ellipse(w / 2, h * 0.78, ss * 0.09, ss * 0.09)}`)];
    case "mathNotEqual":
      return [P(`${poly([[w * 0.15, h * 0.25], [w * 0.85, h * 0.25], [w * 0.85, h * 0.42], [w * 0.15, h * 0.42]])} ${poly([[w * 0.15, h * 0.58], [w * 0.85, h * 0.58], [w * 0.85, h * 0.75], [w * 0.15, h * 0.75]])} ${poly([[w * 0.58, h * 0.1], [w * 0.68, h * 0.13], [w * 0.42, h * 0.9], [w * 0.32, h * 0.87]])}`)];
    case "donut": {
      const t = ss * a("adj", 25000);
      return [P(`${ellipse(w / 2, h / 2, w / 2, h / 2)} ${ellipse(w / 2, h / 2, w / 2 - t, h / 2 - t)}`)];
    }
    case "noSmoking": {
      const t = ss * a("adj", 18750);
      return [P(`${ellipse(w / 2, h / 2, w / 2, h / 2)} ${ellipse(w / 2, h / 2, w / 2 - t, h / 2 - t)} ${poly([[w * 0.25, h * 0.32], [w * 0.32, h * 0.25], [w * 0.75, h * 0.68], [w * 0.68, h * 0.75]])}`)];
    }
    case "frame": {
      const t = ss * a("adj1", 12500);
      return [P(`${poly([[0, 0], [w, 0], [w, h], [0, h]])} ${poly([[t, t], [t, h - t], [w - t, h - t], [w - t, t]])}`)];
    }
    case "halfFrame": {
      const t = ss * a("adj1", 33333);
      return [P(poly([[0, 0], [w, 0], [w - t, t], [t, t], [t, h - t], [0, h]]))];
    }
    case "corner": {
      const t = ss * a("adj1", 50000);
      return [P(poly([[0, 0], [t, 0], [t, h - t], [w, h - t], [w, h], [0, h]]))];
    }
    case "arc": {
      const st = (av.adj1 ?? 16200000) / 60000;
      const en = (av.adj2 ?? 0) / 60000;
      return [P(arcPath(w / 2, h / 2, w / 2, h / 2, st, en), false, true)];
    }
    case "chord": {
      const st = (av.adj1 ?? 2700000) / 60000;
      const en = (av.adj2 ?? 16200000) / 60000;
      return [P(`${arcPath(w / 2, h / 2, w / 2, h / 2, st, en)} Z`)];
    }
    case "pie": {
      const st = (av.adj1 ?? 0) / 60000;
      const en = (av.adj2 ?? 16200000) / 60000;
      return [P(`M${f(w / 2)} ${f(h / 2)} ${arcPath(w / 2, h / 2, w / 2, h / 2, st, en, false)} Z`)];
    }
    case "blockArc": {
      const t = ss * a("adj3", 25000);
      const st = (av.adj1 ?? 10800000) / 60000;
      const en = (av.adj2 ?? 0) / 60000;
      const [x2, y2] = onEllipse(w / 2, h / 2, w / 2 - t, h / 2 - t, en);
      let sweep = en - st;
      while (sweep <= 0) sweep += 360;
      const [x3, y3] = onEllipse(w / 2, h / 2, w / 2 - t, h / 2 - t, st);
      return [P(`${arcPath(w / 2, h / 2, w / 2, h / 2, st, en)} L${f(x2)} ${f(y2)} A${f(w / 2 - t)} ${f(h / 2 - t)} 0 ${sweep > 180 ? 1 : 0} 0 ${f(x3)} ${f(y3)} Z`)];
    }
    case "can":
    case "flowChartMagneticDisk": {
      const ry = Math.min(h / 2, ss * a("adj", 25000)) / 2;
      return [
        P(`M0 ${f(ry)} A${f(w / 2)} ${f(ry)} 0 0 0 ${f(w)} ${f(ry)} V${f(h - ry)} A${f(w / 2)} ${f(ry)} 0 0 1 0 ${f(h - ry)} Z`),
        P(ellipse(w / 2, ry, w / 2, ry), true, true, 0.2),
      ];
    }
    case "cube": {
      const d = ss * a("adj", 25000);
      return [P(poly([[0, d], [w - d, d], [w - d, h], [0, h]])), P(poly([[0, d], [d, 0], [w, 0], [w - d, d]]), true, true, 0.2), P(poly([[w - d, d], [w, 0], [w, h - d], [w - d, h]]), true, true, -0.2)];
    }
    case "bevel": {
      const d = ss * a("adj", 12500);
      return [P(poly([[0, 0], [w, 0], [w, h], [0, h]])), P(poly([[d, d], [w - d, d], [w - d, h - d], [d, h - d]]), true, true, 0.1)];
    }
    case "foldedCorner": {
      const d = ss * a("adj", 16667);
      return [P(poly([[0, 0], [w, 0], [w, h - d], [w - d, h], [0, h]])), P(poly([[w - d, h], [w - d * 0.8, h - d * 0.8], [w, h - d]]), true, true, -0.2)];
    }
    case "plaque": {
      const r = ss * a("adj", 16667);
      return [P(`M${f(r)} 0 H${f(w - r)} A${f(r)} ${f(r)} 0 0 0 ${f(w)} ${f(r)} V${f(h - r)} A${f(r)} ${f(r)} 0 0 0 ${f(w - r)} ${f(h)} H${f(r)} A${f(r)} ${f(r)} 0 0 0 0 ${f(h - r)} V${f(r)} A${f(r)} ${f(r)} 0 0 0 ${f(r)} 0 Z`)];
    }
    case "teardrop":
      return [P(`M${f(w / 2)} 0 H${f(w)} V${f(h / 2)} A${f(w / 2)} ${f(h / 2)} 0 1 1 ${f(w / 2)} 0 Z`)];
    case "smileyFace": {
      const e = ss * 0.06;
      return [P(ellipse(w / 2, h / 2, w / 2, h / 2)), P(`${ellipse(w * 0.35, h * 0.38, e, e)} ${ellipse(w * 0.65, h * 0.38, e, e)}`, true, true, -0.25), P(`M${f(w * 0.3)} ${f(h * 0.65)} Q${f(w / 2)} ${f(h * 0.82)} ${f(w * 0.7)} ${f(h * 0.65)}`, false, true)];
    }
    case "heart":
      return [P(`M${f(w / 2)} ${f(h * 0.25)} C${f(w / 2)} 0 0 0 0 ${f(h * 0.3)} C0 ${f(h * 0.6)} ${f(w * 0.3)} ${f(h * 0.75)} ${f(w / 2)} ${f(h)} C${f(w * 0.7)} ${f(h * 0.75)} ${f(w)} ${f(h * 0.6)} ${f(w)} ${f(h * 0.3)} C${f(w)} 0 ${f(w / 2)} 0 ${f(w / 2)} ${f(h * 0.25)} Z`)];
    case "lightningBolt":
      return [P(poly([[w * 0.39, 0], [w * 0.62, h * 0.32], [w * 0.52, h * 0.36], [w * 0.8, h * 0.62], [w * 0.7, h * 0.66], [w, h], [w * 0.47, h * 0.72], [w * 0.57, h * 0.68], [w * 0.22, h * 0.43], [w * 0.33, h * 0.39], [0, h * 0.18]]))];
    case "sun": {
      const rays: string[] = [];
      for (let i = 0; i < 8; i++) {
        const ang = (i * Math.PI) / 4;
        const tip = onEllipse(w / 2, h / 2, w / 2, h / 2, (ang * 180) / Math.PI);
        const l = onEllipse(w / 2, h / 2, w * 0.33, h * 0.33, (ang * 180) / Math.PI - 8);
        const r = onEllipse(w / 2, h / 2, w * 0.33, h * 0.33, (ang * 180) / Math.PI + 8);
        rays.push(poly([tip, l, r]));
      }
      return [P(`${ellipse(w / 2, h / 2, w * 0.25, h * 0.25)} ${rays.join(" ")}`)];
    }
    case "moon": {
      const x = w * a("adj", 50000);
      return [P(`M${f(w)} 0 A${f(w)} ${f(h / 2)} 0 0 0 ${f(w)} ${f(h)} A${f(w - x)} ${f(h / 2)} 0 0 1 ${f(w)} 0 Z`)];
    }
    case "cloud":
    case "cloudCallout": {
      const bubbles: [number, number, number, number][] = [
        [0.25, 0.4, 0.22, 0.25],
        [0.45, 0.25, 0.22, 0.22],
        [0.68, 0.3, 0.22, 0.22],
        [0.8, 0.55, 0.2, 0.22],
        [0.6, 0.72, 0.24, 0.22],
        [0.32, 0.7, 0.24, 0.22],
        [0.5, 0.5, 0.3, 0.3],
      ];
      return [P(bubbles.map(([x, y, rx, ry]) => ellipse(w * x, h * y, w * rx, h * ry)).join(" "))];
    }
    case "wave":
    case "doubleWave":
    case "flowChartDocument":
    case "flowChartPunchedTape": {
      const amp = h * (prst === "flowChartDocument" ? 0.1 : a("adj1", 12500));
      if (prst === "flowChartDocument") return [P(`M0 0 H${f(w)} V${f(h - amp)} C${f(w * 0.7)} ${f(h - amp * 3)} ${f(w * 0.3)} ${f(h + amp)} 0 ${f(h - amp)} Z`)];
      return [P(`M0 ${f(amp)} C${f(w * 0.33)} ${f(-amp)} ${f(w * 0.66)} ${f(amp * 3)} ${f(w)} ${f(amp)} V${f(h - amp)} C${f(w * 0.66)} ${f(h + amp)} ${f(w * 0.33)} ${f(h - amp * 3)} 0 ${f(h - amp)} Z`)];
    }
    case "flowChartMultidocument": {
      const amp = h * 0.08;
      const doc = (x: number, y: number, ww: number, hh: number) => `M${f(x)} ${f(y)} H${f(x + ww)} V${f(y + hh - amp)} C${f(x + ww * 0.7)} ${f(y + hh - amp * 3)} ${f(x + ww * 0.3)} ${f(y + hh + amp)} ${f(x)} ${f(y + hh - amp)} Z`;
      return [P(doc(w * 0.1, 0, w * 0.9, h * 0.8)), P(doc(w * 0.05, h * 0.07, w * 0.9, h * 0.8)), P(doc(0, h * 0.14, w * 0.9, h * 0.86))];
    }
    case "flowChartTerminator":
      return [P(roundRect(0, 0, w, h, Math.min(w, h) / 2))];
    case "flowChartPredefinedProcess":
      return [P(poly([[0, 0], [w, 0], [w, h], [0, h]])), P(`M${f(w * 0.12)} 0 V${f(h)} M${f(w * 0.88)} 0 V${f(h)}`, false, true)];
    case "flowChartInternalStorage":
      return [P(poly([[0, 0], [w, 0], [w, h], [0, h]])), P(`M${f(w * 0.2)} 0 V${f(h)} M0 ${f(h * 0.2)} H${f(w)}`, false, true)];
    case "flowChartOffpageConnector":
      return [P(poly([[0, 0], [w, 0], [w, h * 0.8], [w / 2, h], [0, h * 0.8]]))];
    case "flowChartPunchedCard":
      return [P(poly([[w * 0.2, 0], [w, 0], [w, h], [0, h], [0, h * 0.2]]))];
    case "flowChartSort":
      return [P(poly([[w / 2, 0], [w, h / 2], [w / 2, h], [0, h / 2]])), P(`M0 ${f(h / 2)} H${f(w)}`, false, true)];
    case "flowChartCollate":
      return [P(poly([[0, 0], [w, 0], [0, h], [w, h]]))];
    case "flowChartDelay":
      return [P(`M0 0 H${f(w / 2)} A${f(w / 2)} ${f(h / 2)} 0 0 1 ${f(w / 2)} ${f(h)} H0 Z`)];
    case "flowChartOnlineStorage":
      return [P(`M${f(w / 6)} 0 H${f(w)} A${f(w / 6)} ${f(h / 2)} 0 0 0 ${f(w)} ${f(h)} H${f(w / 6)} A${f(w / 6)} ${f(h / 2)} 0 0 1 ${f(w / 6)} 0 Z`)];
    case "flowChartSummingJunction":
    case "flowChartOr":
      return [P(ellipse(w / 2, h / 2, w / 2, h / 2)), P(prst === "flowChartOr" ? `M${f(w / 2)} 0 V${f(h)} M0 ${f(h / 2)} H${f(w)}` : `M${f(w * 0.15)} ${f(h * 0.15)} L${f(w * 0.85)} ${f(h * 0.85)} M${f(w * 0.85)} ${f(h * 0.15)} L${f(w * 0.15)} ${f(h * 0.85)}`, false, true)];
    // ── 화살표
    case "rightArrow":
    case "leftArrow":
    case "upArrow":
    case "downArrow": {
      const horiz = prst === "rightArrow" || prst === "leftArrow";
      const [L, S] = horiz ? [w, h] : [h, w];
      const t = S * a("adj1", 50000);
      const head = Math.min(L, ss * a("adj2", 50000));
      let pts: [number, number][] = [[0, (S - t) / 2], [L - head, (S - t) / 2], [L - head, 0], [L, S / 2], [L - head, S], [L - head, (S + t) / 2], [0, (S + t) / 2]];
      if (prst === "leftArrow" || prst === "upArrow") pts = pts.map(([x, y]) => [L - x, y]);
      if (!horiz) pts = pts.map(([x, y]) => [y, x]);
      return [P(poly(pts))];
    }
    case "leftRightArrow":
    case "upDownArrow": {
      const horiz = prst === "leftRightArrow";
      const [L, S] = horiz ? [w, h] : [h, w];
      const t = S * a("adj1", 50000);
      const head = Math.min(L / 2, ss * a("adj2", 50000));
      let pts: [number, number][] = [[0, S / 2], [head, 0], [head, (S - t) / 2], [L - head, (S - t) / 2], [L - head, 0], [L, S / 2], [L - head, S], [L - head, (S + t) / 2], [head, (S + t) / 2], [head, S]];
      if (!horiz) pts = pts.map(([x, y]) => [y, x]);
      return [P(poly(pts))];
    }
    case "quadArrow": {
      const t = ss * 0.12;
      const hd = ss * 0.22;
      const c = [w / 2, h / 2];
      return [P(poly([[c[0], 0], [c[0] + hd, hd], [c[0] + t, hd], [c[0] + t, c[1] - t], [w - hd, c[1] - t], [w - hd, c[1] - hd], [w, c[1]], [w - hd, c[1] + hd], [w - hd, c[1] + t], [c[0] + t, c[1] + t], [c[0] + t, h - hd], [c[0] + hd, h - hd], [c[0], h], [c[0] - hd, h - hd], [c[0] - t, h - hd], [c[0] - t, c[1] + t], [hd, c[1] + t], [hd, c[1] + hd], [0, c[1]], [hd, c[1] - hd], [hd, c[1] - t], [c[0] - t, c[1] - t], [c[0] - t, hd], [c[0] - hd, hd]]))];
    }
    case "notchedRightArrow": {
      const t = h * a("adj1", 50000);
      const head = Math.min(w, ss * a("adj2", 50000));
      const n = (head * t) / h;
      return [P(poly([[0, (h - t) / 2], [w - head, (h - t) / 2], [w - head, 0], [w, h / 2], [w - head, h], [w - head, (h + t) / 2], [0, (h + t) / 2], [n, h / 2]]))];
    }
    case "stripedRightArrow": {
      const t = h * a("adj1", 50000);
      const head = Math.min(w, ss * a("adj2", 50000));
      const y0 = (h - t) / 2;
      return [P(`${poly([[ss * 0.15, y0], [w - head, y0], [w - head, 0], [w, h / 2], [w - head, h], [w - head, y0 + t], [ss * 0.15, y0 + t]])} ${poly([[0, y0], [ss * 0.03, y0], [ss * 0.03, y0 + t], [0, y0 + t]])} ${poly([[ss * 0.06, y0], [ss * 0.12, y0], [ss * 0.12, y0 + t], [ss * 0.06, y0 + t]])}`)];
    }
    case "chevron": {
      const x = Math.min(w, ss * a("adj", 50000));
      return [P(poly([[0, 0], [w - x, 0], [w, h / 2], [w - x, h], [0, h], [x, h / 2]]))];
    }
    case "homePlate": {
      const x = Math.min(w, ss * a("adj", 50000));
      return [P(poly([[0, 0], [w - x, 0], [w, h / 2], [w - x, h], [0, h]]))];
    }
    case "bentArrow":
    case "uturnArrow":
    case "curvedRightArrow":
    case "curvedLeftArrow":
    case "curvedUpArrow":
    case "curvedDownArrow":
    case "circularArrow": {
      // 근사: 굽은 화살표
      const t = ss * 0.25;
      return [P(`M0 ${f(h)} V${f(h * 0.45)} Q0 ${f(t * 0.6)} ${f(w * 0.45)} ${f(t * 0.6)} H${f(w * 0.7)} V0 L${f(w)} ${f(t * 1.1)} L${f(w * 0.7)} ${f(t * 2.2)} V${f(t * 1.6)} H${f(w * 0.45)} Q${f(t)} ${f(t * 1.6)} ${f(t)} ${f(h * 0.45)} V${f(h)} Z`)];
    }
    // ── 말풍선
    case "wedgeRectCallout":
    case "wedgeRoundRectCallout":
    case "wedgeEllipseCallout": {
      const tx = w / 2 + w * a("adj1", -20833);
      const ty = h / 2 + h * a("adj2", 62500);
      const body = prst === "wedgeEllipseCallout" ? ellipse(w / 2, h / 2, w / 2, h / 2) : prst === "wedgeRoundRectCallout" ? roundRect(0, 0, w, h, ss * 0.1667) : poly([[0, 0], [w, 0], [w, h], [0, h]]);
      const bx = Math.min(Math.max(tx, w * 0.2), w * 0.8);
      const by = ty > h ? h : ty < 0 ? 0 : h / 2;
      const tail = ty > h || ty < 0 ? poly([[bx - w * 0.08, by], [tx, ty], [bx + w * 0.08, by]]) : poly([[tx < 0 ? 0 : w, h / 2 - h * 0.1], [tx, ty], [tx < 0 ? 0 : w, h / 2 + h * 0.1]]);
      return [P(`${body} ${tail}`)];
    }
    case "borderCallout1":
    case "callout1":
    case "accentCallout1":
      return [P(poly([[0, 0], [w, 0], [w, h], [0, h]])), P(`M0 ${f(h * 0.1875)} L${f(w * a("adj4", -38333) * -1 * -1)} ${f(h * a("adj3", 112500))}`, false, true)];
    // ── 괄호
    case "leftBracket":
      return [P(`M${f(w)} 0 Q0 0 0 ${f(ss * 0.1)} V${f(h - ss * 0.1)} Q0 ${f(h)} ${f(w)} ${f(h)}`, false, true)];
    case "rightBracket":
      return [P(`M0 0 Q${f(w)} 0 ${f(w)} ${f(ss * 0.1)} V${f(h - ss * 0.1)} Q${f(w)} ${f(h)} 0 ${f(h)}`, false, true)];
    case "leftBrace":
      return [P(`M${f(w)} 0 Q${f(w / 2)} 0 ${f(w / 2)} ${f(h * 0.1)} V${f(h * 0.4)} Q${f(w / 2)} ${f(h / 2)} 0 ${f(h / 2)} Q${f(w / 2)} ${f(h / 2)} ${f(w / 2)} ${f(h * 0.6)} V${f(h * 0.9)} Q${f(w / 2)} ${f(h)} ${f(w)} ${f(h)}`, false, true)];
    case "rightBrace":
      return [P(`M0 0 Q${f(w / 2)} 0 ${f(w / 2)} ${f(h * 0.1)} V${f(h * 0.4)} Q${f(w / 2)} ${f(h / 2)} ${f(w)} ${f(h / 2)} Q${f(w / 2)} ${f(h / 2)} ${f(w / 2)} ${f(h * 0.6)} V${f(h * 0.9)} Q${f(w / 2)} ${f(h)} 0 ${f(h)}`, false, true)];
    case "bracketPair": {
      const r = ss * a("adj", 16667);
      return [P(`M${f(r)} 0 Q0 0 0 ${f(r)} V${f(h - r)} Q0 ${f(h)} ${f(r)} ${f(h)} M${f(w - r)} 0 Q${f(w)} 0 ${f(w)} ${f(r)} V${f(h - r)} Q${f(w)} ${f(h)} ${f(w - r)} ${f(h)}`, false, true)];
    }
    case "bracePair": {
      const r = ss * 0.08;
      return [P(`M${f(r * 2)} 0 Q${f(r)} 0 ${f(r)} ${f(r)} V${f(h / 2 - r)} Q${f(r)} ${f(h / 2)} 0 ${f(h / 2)} Q${f(r)} ${f(h / 2)} ${f(r)} ${f(h / 2 + r)} V${f(h - r)} Q${f(r)} ${f(h)} ${f(r * 2)} ${f(h)} M${f(w - r * 2)} 0 Q${f(w - r)} 0 ${f(w - r)} ${f(r)} V${f(h / 2 - r)} Q${f(w - r)} ${f(h / 2)} ${f(w)} ${f(h / 2)} Q${f(w - r)} ${f(h / 2)} ${f(w - r)} ${f(h / 2 + r)} V${f(h - r)} Q${f(w - r)} ${f(h)} ${f(w - r * 2)} ${f(h)}`, false, true)];
    }
    // ── 선 · 연결선
    case "line":
    case "straightConnector1":
      return [P(`M0 0 L${f(w)} ${f(h)}`, false, true)];
    case "bentConnector2":
      return [P(`M0 0 H${f(w)} V${f(h)}`, false, true)];
    case "bentConnector3": {
      const x = w * a("adj1", 50000);
      return [P(`M0 0 H${f(x)} V${f(h)} H${f(w)}`, false, true)];
    }
    case "bentConnector4": {
      const x = w * a("adj1", 50000);
      const y = h * a("adj2", 50000);
      return [P(`M0 0 H${f(x)} V${f(y)} H${f(w)} V${f(h)}`, false, true)];
    }
    case "bentConnector5":
      return [P(`M0 0 H${f(w * a("adj1", 50000))} V${f(h * a("adj2", 50000))} H${f(w * a("adj3", 50000))} V${f(h)} H${f(w)}`, false, true)];
    case "curvedConnector2":
      return [P(`M0 0 Q${f(w)} 0 ${f(w)} ${f(h)}`, false, true)];
    case "curvedConnector3":
    case "curvedConnector4":
    case "curvedConnector5": {
      const x = w * a("adj1", 50000);
      return [P(`M0 0 C${f(x)} 0 ${f(x)} ${f(h)} ${f(w)} ${f(h)}`, false, true)];
    }
    case "ribbon":
    case "ribbon2":
      return [P(poly([[0, h * 0.2], [w * 0.2, h * 0.2], [w * 0.2, 0], [w * 0.8, 0], [w * 0.8, h * 0.2], [w, h * 0.2], [w * 0.9, h * 0.5], [w, h * 0.8], [w * 0.8, h * 0.8], [w * 0.8, h], [w * 0.2, h], [w * 0.2, h * 0.8], [0, h * 0.8], [w * 0.1, h * 0.5]]))];
    case "verticalScroll":
    case "horizontalScroll":
      return [P(roundRect(0, 0, w, h, ss * 0.06)), P(prst === "horizontalScroll" ? `M0 ${f(h * 0.15)} H${f(w)}` : `M${f(w * 0.15)} 0 V${f(h)}`, false, true)];
    case "actionButtonBlank":
    case "actionButtonForwardNext":
    case "actionButtonBackPrevious":
    case "actionButtonHome":
      return [P(poly([[0, 0], [w, 0], [w, h], [0, h]])), P(prst === "actionButtonForwardNext" ? poly([[w * 0.3, h * 0.25], [w * 0.75, h / 2], [w * 0.3, h * 0.75]]) : prst === "actionButtonBackPrevious" ? poly([[w * 0.7, h * 0.25], [w * 0.25, h / 2], [w * 0.7, h * 0.75]]) : "M0 0", true, true, -0.2)];
  }
  return [P(poly([[0, 0], [w, 0], [w, h], [0, h]]))];
}

/** 프리셋 도형 이름 (도형 넣기 메뉴) */
export const SHAPE_GROUPS: { name: string; items: [string, string][] }[] = [
  {
    name: "선",
    items: [
      ["line", "선"],
      ["straightConnector1", "화살표"],
      ["bentConnector3", "꺾인 연결선"],
      ["curvedConnector3", "곡선 연결선"],
    ],
  },
  {
    name: "사각형",
    items: [
      ["rect", "사각형"],
      ["roundRect", "둥근 사각형"],
      ["snip1Rect", "한쪽 모서리 잘린 사각형"],
      ["snip2SameRect", "양쪽 모서리 잘린 사각형"],
      ["round2SameRect", "위 모서리 둥근 사각형"],
    ],
  },
  {
    name: "기본 도형",
    items: [
      ["ellipse", "타원"],
      ["triangle", "삼각형"],
      ["rtTriangle", "직각 삼각형"],
      ["parallelogram", "평행 사변형"],
      ["trapezoid", "사다리꼴"],
      ["diamond", "다이아몬드"],
      ["pentagon", "오각형"],
      ["hexagon", "육각형"],
      ["octagon", "팔각형"],
      ["donut", "도넛"],
      ["noSmoking", "금지"],
      ["blockArc", "막힌 원호"],
      ["can", "원통"],
      ["cube", "정육면체"],
      ["bevel", "빗면"],
      ["foldedCorner", "모서리 접힌 도형"],
      ["frame", "액자"],
      ["teardrop", "눈물 방울"],
      ["pie", "부채꼴"],
      ["chord", "현"],
      ["arc", "원호"],
      ["plaque", "명판"],
      ["smileyFace", "웃는 얼굴"],
      ["heart", "하트"],
      ["lightningBolt", "번개"],
      ["sun", "해"],
      ["moon", "달"],
      ["cloud", "구름"],
      ["leftBracket", "왼쪽 대괄호"],
      ["rightBracket", "오른쪽 대괄호"],
      ["leftBrace", "왼쪽 중괄호"],
      ["rightBrace", "오른쪽 중괄호"],
      ["bracketPair", "양쪽 대괄호"],
      ["bracePair", "양쪽 중괄호"],
    ],
  },
  {
    name: "블록 화살표",
    items: [
      ["rightArrow", "오른쪽 화살표"],
      ["leftArrow", "왼쪽 화살표"],
      ["upArrow", "위쪽 화살표"],
      ["downArrow", "아래쪽 화살표"],
      ["leftRightArrow", "왼쪽/오른쪽 화살표"],
      ["upDownArrow", "위쪽/아래쪽 화살표"],
      ["quadArrow", "네 방향 화살표"],
      ["notchedRightArrow", "톱니 모양 오른쪽 화살표"],
      ["stripedRightArrow", "줄무늬 오른쪽 화살표"],
      ["chevron", "갈매기형 수장"],
      ["homePlate", "오각형 화살표"],
      ["bentArrow", "굽은 화살표"],
    ],
  },
  {
    name: "수식 도형",
    items: [
      ["mathPlus", "더하기"],
      ["mathMinus", "빼기"],
      ["mathMultiply", "곱하기"],
      ["mathDivide", "나누기"],
      ["mathEqual", "같음"],
      ["mathNotEqual", "같지 않음"],
    ],
  },
  {
    name: "순서도",
    items: [
      ["flowChartProcess", "처리"],
      ["flowChartAlternateProcess", "대체 처리"],
      ["flowChartDecision", "결정"],
      ["flowChartInputOutput", "데이터"],
      ["flowChartPredefinedProcess", "미리 정의된 처리"],
      ["flowChartInternalStorage", "내부 저장소"],
      ["flowChartDocument", "문서"],
      ["flowChartMultidocument", "다중 문서"],
      ["flowChartTerminator", "수행의 시작/종료"],
      ["flowChartPreparation", "준비"],
      ["flowChartManualInput", "수동 입력"],
      ["flowChartManualOperation", "수동 연산"],
      ["flowChartConnector", "연결자"],
      ["flowChartOffpageConnector", "페이지 외부 연결자"],
      ["flowChartPunchedCard", "카드"],
      ["flowChartSummingJunction", "논리합"],
      ["flowChartOr", "또는"],
      ["flowChartCollate", "대조"],
      ["flowChartSort", "정렬"],
      ["flowChartExtract", "추출"],
      ["flowChartMerge", "병합"],
      ["flowChartOnlineStorage", "저장 데이터"],
      ["flowChartDelay", "지연"],
      ["flowChartMagneticDisk", "자기 디스크"],
    ],
  },
  {
    name: "별 및 현수막",
    items: [
      ["irregularSeal1", "폭발 1"],
      ["star4", "꼭짓점 4개 별"],
      ["star5", "꼭짓점 5개 별"],
      ["star6", "꼭짓점 6개 별"],
      ["star8", "꼭짓점 8개 별"],
      ["star12", "꼭짓점 12개 별"],
      ["star16", "꼭짓점 16개 별"],
      ["star24", "꼭짓점 24개 별"],
      ["ribbon", "리본"],
      ["wave", "물결"],
      ["doubleWave", "이중 물결"],
      ["verticalScroll", "세로 스크롤"],
      ["horizontalScroll", "가로 스크롤"],
    ],
  },
  {
    name: "설명선",
    items: [
      ["wedgeRectCallout", "사각형 설명선"],
      ["wedgeRoundRectCallout", "둥근 사각형 설명선"],
      ["wedgeEllipseCallout", "타원형 설명선"],
      ["cloudCallout", "구름 모양 설명선"],
      ["borderCallout1", "선 설명선"],
    ],
  },
  {
    name: "실행 단추",
    items: [
      ["actionButtonBackPrevious", "이전"],
      ["actionButtonForwardNext", "다음"],
      ["actionButtonHome", "홈"],
      ["actionButtonBlank", "빈 단추"],
    ],
  },
];

/** 도형 안 글 영역 (OOXML presetShapeDefinitions 의 textRect). 없는 도형은 도형 전체 */
export function presetTextRect(prst: string, w: number, h: number, av: Record<string, number> = {}): { x: number; y: number; w: number; h: number } | undefined {
  const ss = Math.min(w, h);
  const a = (name: string, def: number) => (av[name] ?? def) / 100000;
  const R = (l: number, t: number, r: number, b: number) => ({ x: l, y: t, w: Math.max(0, r - l), h: Math.max(0, b - t) });
  switch (prst) {
    case "ellipse":
    case "flowChartConnector": {
      const k = (1 - Math.SQRT1_2) / 2;
      return R(w * k, h * k, w * (1 - k), h * (1 - k));
    }
    case "roundRect": {
      const i = ss * Math.min(a("adj", 16667), 0.5) * 0.29289;
      return R(i, i, w - i, h - i);
    }
    case "triangle": {
      const x1 = (w * a("adj", 50000)) / 2;
      return R(x1, h / 2, x1 + w / 2, h);
    }
    case "rtTriangle":
      return R(w / 12, (h * 7) / 12, (w * 7) / 12, (h * 11) / 12);
    case "diamond":
    case "flowChartDecision":
      return R(w / 4, h / 4, (w * 3) / 4, (h * 3) / 4);
    case "rightArrow": {
      const dy1 = (h * Math.min(a("adj1", 50000), 1)) / 2;
      const dx2 = ss * a("adj2", 50000);
      const y1 = h / 2 - dy1;
      const x1 = w - dx2;
      return R(0, y1, x1 + (y1 * dx2) / (h / 2), h / 2 + dy1);
    }
    case "leftArrow": {
      const dy1 = (h * Math.min(a("adj1", 50000), 1)) / 2;
      const x1 = ss * a("adj2", 50000);
      const y1 = h / 2 - dy1;
      return R(x1 - (y1 * x1) / (h / 2), y1, w, h / 2 + dy1);
    }
    case "downArrow": {
      const dx1 = (w * Math.min(a("adj1", 50000), 1)) / 2;
      const dy1 = ss * a("adj2", 50000);
      const x1 = w / 2 - dx1;
      const y1 = h - dy1;
      return R(x1, 0, w / 2 + dx1, y1 + (x1 * dy1) / (w / 2));
    }
    case "upArrow": {
      const dx1 = (w * Math.min(a("adj1", 50000), 1)) / 2;
      const y1 = ss * a("adj2", 50000);
      const x1 = w / 2 - dx1;
      return R(x1, y1 - (x1 * y1) / (w / 2), w / 2 + dx1, h);
    }
    case "chevron": {
      const x1 = ss * a("adj", 50000);
      const x2 = w - x1;
      return x1 < x2 ? R(x1, 0, x2, h) : R(x2, 0, x1, h);
    }
    case "homePlate": {
      const x1 = w - ss * a("adj", 50000);
      return R(0, 0, (x1 + w) / 2, h);
    }
    case "star5":
      // 안쪽 오각형 근사
      return R(w * 0.31, h * 0.38, w * 0.69, h * 0.76);
    case "pentagon":
      return R(w * 0.19, h * 0.36, w * 0.81, h);
    case "hexagon": {
      const x = ss * a("adj", 25000);
      return R(x / 2, 0, w - x / 2, h);
    }
    case "octagon": {
      const x = (ss * a("adj", 29289)) / 2;
      return R(x, x, w - x, h - x);
    }
    case "parallelogram":
    case "trapezoid": {
      const x = (ss * a("adj", 25000)) * (5 / 12);
      return R(x, prst === "trapezoid" ? x * (h / w) : x * (h / w), w - x, h - (prst === "trapezoid" ? 0 : x * (h / w)));
    }
    case "plus": {
      const x = ss * a("adj", 25000);
      return R(0, x, w, h - x);
    }
    case "can": {
      const y = ss * a("adj", 25000);
      return R(0, y * 2, w, h);
    }
    case "cloud":
      return R(w * 0.16, h * 0.18, w * 0.84, h * 0.82);
    case "heart":
      return R(w * 0.24, h * 0.24, w * 0.76, h * 0.72);
  }
  return undefined;
}
