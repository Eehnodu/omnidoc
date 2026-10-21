/**
 * 지수 평활 예측 (FORECAST.ETS 계열): 덧셈 오차 · 덧셈 추세 · 덧셈 계절성 (AAA) Holt-Winters.
 * 매개 변수(알파 · 베타 · 감마)는 한 단계 예측 오차 제곱합이 가장 작게 고른다.
 */

export interface EtsModel {
  alpha: number;
  beta: number;
  gamma: number;
  /** 계절 길이 (0 = 없음) */
  season: number;
  level: number;
  trend: number;
  /** 마지막 한 주기의 계절 값 (끝에서부터 m 개) */
  seasonals: number[];
  /** 한 단계 예측 값 (적합) */
  fitted: number[];
  sse: number;
  n: number;
  step: number;
  start: number;
  values: number[];
}

/** 타임라인 · 값 → 고른 간격의 값 (빠진 자리는 보간 또는 0, 같은 시점은 집계) */
export function regularize(timeline: number[], values: number[], completion = 1, aggregation = 1): { values: number[]; step: number; start: number } | string {
  if (timeline.length !== values.length || timeline.length < 2) return "#N/A";
  const pairs = timeline.map((t, i) => [t, values[i]] as [number, number]).sort((a, b) => a[0] - b[0]);
  // 같은 시점 집계: 1 평균 · 2 개수 · 3 개수(값) · 4 최대 · 5 중앙값 · 6 최소 · 7 합계
  const groups: [number, number[]][] = [];
  for (const [t, v] of pairs) {
    const last = groups[groups.length - 1];
    if (last && last[0] === t) last[1].push(v);
    else groups.push([t, [v]]);
  }
  const agg = (xs: number[]) => {
    const s = [...xs].sort((a, b) => a - b);
    switch (aggregation) {
      case 2:
      case 3:
        return xs.length;
      case 4:
        return Math.max(...xs);
      case 5:
        return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
      case 6:
        return Math.min(...xs);
      case 7:
        return xs.reduce((a, b) => a + b, 0);
      default:
        return xs.reduce((a, b) => a + b, 0) / xs.length;
    }
  };
  const ts = groups.map((g) => g[0]);
  const vs = groups.map((g) => agg(g[1]));
  if (ts.length < 2) return "#N/A";
  // 간격: 가장 작은 양의 차이 (모든 차이가 그 배수여야 한다)
  let step = Infinity;
  for (let i = 1; i < ts.length; i++) step = Math.min(step, ts[i] - ts[i - 1]);
  if (!(step > 0)) return "#NUM!";
  for (let i = 1; i < ts.length; i++) {
    const k = (ts[i] - ts[i - 1]) / step;
    if (Math.abs(k - Math.round(k)) > 1e-9) return "#NUM!";
  }
  const len = Math.round((ts[ts.length - 1] - ts[0]) / step) + 1;
  if (len > 100000) return "#NUM!";
  const out: (number | null)[] = Array(len).fill(null);
  ts.forEach((t, i) => (out[Math.round((t - ts[0]) / step)] = vs[i]));
  // 빠진 자리: 1 = 이웃 값으로 보간, 0 = 0
  for (let i = 0; i < len; i++) {
    if (out[i] !== null) continue;
    if (!completion) {
      out[i] = 0;
      continue;
    }
    let a = i - 1;
    while (a >= 0 && out[a] === null) a--;
    let b = i + 1;
    while (b < len && out[b] === null) b++;
    const va = out[a] as number;
    const vb = b < len ? (out[b] as number) : va;
    out[i] = va + ((vb - va) * (i - a)) / (b - a);
  }
  return { values: out as number[], step, start: ts[0] };
}

/** 자동 계절 길이: 추세를 뺀 값의 자기 상관이 가장 큰 주기 (뚜렷하지 않으면 0) */
export function detectSeason(ys: number[]): number {
  const n = ys.length;
  if (n < 6) return 0;
  // 선형 추세 빼기
  const mx = (n - 1) / 2;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let sxy = 0;
  let sxx = 0;
  ys.forEach((y, i) => {
    sxy += (i - mx) * (y - my);
    sxx += (i - mx) ** 2;
  });
  const slope = sxx ? sxy / sxx : 0;
  const d = ys.map((y, i) => y - (my + slope * (i - mx)));
  const den = d.reduce((a, b) => a + b * b, 0);
  if (!den) return 0;
  const acf = (lag: number) => {
    let s = 0;
    for (let i = lag; i < n; i++) s += d[i] * d[i - lag];
    return s / den;
  };
  let best = 0;
  let bestV = 0.3;
  const maxLag = Math.min(Math.floor(n / 2), 8760);
  for (let lag = 2; lag <= maxLag; lag++) {
    const v = acf(lag);
    // 봉우리 (이웃보다 큼) 중 가장 큰 것
    if (v > bestV && v >= acf(lag - 1) && (lag === maxLag || v >= acf(lag + 1))) {
      best = lag;
      bestV = v;
    }
  }
  return best;
}

function run(ys: number[], m: number, a: number, b: number, g: number) {
  const n = ys.length;
  let level: number;
  let trend: number;
  const season: number[] = [];
  let start: number;
  if (m >= 2 && n >= 2 * m) {
    const first = ys.slice(0, m).reduce((x, y) => x + y, 0) / m;
    const second = ys.slice(m, 2 * m).reduce((x, y) => x + y, 0) / m;
    level = first;
    trend = (second - first) / m;
    for (let i = 0; i < m; i++) season.push(ys[i] - first);
    start = m;
  } else {
    level = ys[0];
    trend = n > 1 ? ys[1] - ys[0] : 0;
    start = 1;
  }
  const fitted: number[] = Array(n).fill(NaN);
  let sse = 0;
  for (let t = start; t < n; t++) {
    const s = m >= 2 && season.length >= m ? season[t - m] : 0;
    const f = level + trend + s;
    fitted[t] = f;
    const e = ys[t] - f;
    sse += e * e;
    const prev = level;
    level = a * (ys[t] - s) + (1 - a) * (level + trend);
    trend = b * (level - prev) + (1 - b) * trend;
    if (m >= 2 && season.length >= m) season.push(g * (ys[t] - level) + (1 - g) * s);
  }
  return { level, trend, season, fitted, sse, count: Math.max(1, n - start) };
}

/** 값들로 모형 맞추기 (season: undefined 면 자동, 0 이면 없음) */
export function fitEts(ys: number[], seasonArg?: number): EtsModel | string {
  if (ys.length < 3) return "#N/A";
  let m = seasonArg === undefined || seasonArg === 1 ? detectSeason(ys) : Math.round(seasonArg);
  if (m < 0 || m > 8760) return "#NUM!";
  if (m === 1) m = 0;
  if (m >= 2 && ys.length < 2 * m) m = 0;
  let best = { a: 0.5, b: 0.1, g: 0.1, sse: Infinity };
  const grid = [0.001, 0.05, 0.1, 0.2, 0.3, 0.45, 0.6, 0.75, 0.9, 0.999];
  for (const a of grid)
    for (const b of grid.slice(0, 7))
      for (const g of m ? grid.slice(0, 7) : [0]) {
        const r = run(ys, m, a, b, g);
        if (r.sse < best.sse) best = { a, b, g, sse: r.sse };
      }
  // 좌표 하나씩 다듬기
  let stepSize = 0.05;
  for (let it = 0; it < 40 && stepSize > 0.0005; it++) {
    let improved = false;
    for (const k of ["a", "b", "g"] as const) {
      if (k === "g" && !m) continue;
      for (const d of [-stepSize, stepSize]) {
        const trial = { ...best, [k]: Math.min(0.999, Math.max(0.001, best[k] + d)) };
        const r = run(ys, m, trial.a, trial.b, trial.g);
        if (r.sse < best.sse - 1e-12) {
          best = { ...trial, sse: r.sse };
          improved = true;
        }
      }
    }
    if (!improved) stepSize /= 2;
  }
  const r = run(ys, m, best.a, best.b, best.g);
  return { alpha: best.a, beta: best.b, gamma: m ? best.g : 0, season: m, level: r.level, trend: r.trend, seasonals: m ? r.season.slice(-m) : [], fitted: r.fitted, sse: r.sse, n: r.count, step: 1, start: 0, values: ys };
}

/** h 단계 앞 예측 (h ≥ 1, 소수면 사이 값) */
export function etsForecast(m: EtsModel, h: number): number {
  const at = (k: number) => m.level + k * m.trend + (m.season ? m.seasonals[(k - 1) % m.season] : 0);
  if (h <= 0) {
    // 데이터 안: 적합 값 (없으면 실제 값)
    const i = m.values.length - 1 + h;
    const lo = Math.floor(i);
    const hi = Math.ceil(i);
    const v = (j: number) => (Number.isFinite(m.fitted[j]) ? m.fitted[j] : m.values[Math.max(0, j)]);
    return lo === hi ? v(lo) : v(lo) + (v(hi) - v(lo)) * (i - lo);
  }
  const lo = Math.floor(h);
  const hi = Math.ceil(h);
  if (lo === hi) return at(lo);
  const a = lo === 0 ? m.values[m.values.length - 1] : at(lo);
  return a + (at(hi) - a) * (h - lo);
}

/** 예측 구간 반폭 (신뢰 수준 conf, z 는 정규 분위수) */
export function etsConfint(m: EtsModel, h: number, z: number): number {
  const sigma2 = m.sse / m.n;
  const steps = Math.max(1, Math.ceil(h));
  let v = 1;
  for (let j = 1; j < steps; j++) {
    const c = m.alpha * (1 + j * m.beta) + (m.season && j % m.season === 0 ? m.gamma : 0);
    v += c * c;
  }
  return z * Math.sqrt(sigma2 * v);
}

/** FORECAST.ETS.STAT: 1 알파 · 2 베타 · 3 감마 · 4 MASE · 5 SMAPE · 6 MAE · 7 RMSE · 8 간격 */
export function etsStat(m: EtsModel, kind: number, step: number): number | string {
  const ys = m.values;
  const pairs: [number, number][] = [];
  m.fitted.forEach((f, i) => Number.isFinite(f) && pairs.push([ys[i], f]));
  const n = Math.max(1, pairs.length);
  switch (kind) {
    case 1:
      return m.alpha;
    case 2:
      return m.beta;
    case 3:
      return m.gamma;
    case 4: {
      let naive = 0;
      for (let i = 1; i < ys.length; i++) naive += Math.abs(ys[i] - ys[i - 1]);
      naive /= Math.max(1, ys.length - 1);
      const mae = pairs.reduce((a, [y, f]) => a + Math.abs(y - f), 0) / n;
      return naive ? mae / naive : 0;
    }
    case 5:
      return pairs.reduce((a, [y, f]) => a + (Math.abs(y) + Math.abs(f) ? (2 * Math.abs(y - f)) / (Math.abs(y) + Math.abs(f)) : 0), 0) / n;
    case 6:
      return pairs.reduce((a, [y, f]) => a + Math.abs(y - f), 0) / n;
    case 7:
      return Math.sqrt(pairs.reduce((a, [y, f]) => a + (y - f) ** 2, 0) / n);
    case 8:
      return step;
    default:
      return "#NUM!";
  }
}
