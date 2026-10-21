/** 가상 분석: 목표값 찾기 · 시나리오 · 데이터 표 · 예측 시트 */
import { Range, Scenario, Sheet, Workbook } from "../../../types/sheet";
import { addSheet, Calc, cellName, deriveStyle, getCell, parseRangeName, putCell, recalc, setInput, updateSheet } from "./model";
import { isErr } from "./formula/eval";
import { colLetters, quoteSheet } from "./formula/parse";
import { parseRef } from "./chart";
import { fitEts, regularize } from "./formula/ets";

const numberOf = (wb: Workbook, s: number, r: number, c: number): number | null => {
  const v = new Calc(wb).cell(s, r, c);
  return typeof v === "number" ? v : null;
};

// ───────── 목표값 찾기 ─────────

export interface GoalSeekResult {
  wb: Workbook;
  found: boolean;
  /** 찾은 바꿀 칸 값 · 그때 수식 칸 값 */
  input: number;
  value: number | null;
  steps: number;
}

/** 수식 칸 (sr, sc) 이 target 이 되도록 값 칸 (cr, cc) 을 바꾼다 (할선법 + 구간 넓히기) */
export function goalSeek(wb: Workbook, s: number, set: { r: number; c: number }, target: number, change: { r: number; c: number }, maxSteps = 100, tolerance = 0.001): GoalSeekResult {
  const start = getCell(wb.sheets[s], change.r, change.c)?.value;
  const x0 = start?.t === "number" ? start.v : 0;
  const trial = (x: number) => {
    const book = setInput(wb, s, change.r, change.c, String(x));
    return numberOf(recalc(book, true), s, set.r, set.c);
  };
  const f = (x: number) => {
    const v = trial(x);
    return v === null ? null : v - target;
  };
  let a = x0;
  let fa = f(a);
  let steps = 0;
  if (fa === null) return { wb, found: false, input: x0, value: null, steps };
  let b = x0 === 0 ? 1 : x0 * 1.01 + 0.01;
  let fb = f(b);
  // 할선법
  while (fb !== null && steps < maxSteps) {
    steps++;
    if (Math.abs(fb) <= tolerance) break;
    const den = fb - fa!;
    if (!den || !Number.isFinite(den)) break;
    const next = b - (fb * (b - a)) / den;
    if (!Number.isFinite(next)) break;
    a = b;
    fa = fb;
    b = next;
    fb = f(b);
  }
  if (fb === null || Math.abs(fb) > tolerance) {
    // 부호가 바뀌는 구간을 찾아 이분법
    let lo = x0;
    let hi = x0;
    let flo = f(lo);
    let fhi = flo;
    let span = Math.max(1, Math.abs(x0));
    for (let k = 0; k < 60 && flo !== null && fhi !== null && Math.sign(flo) === Math.sign(fhi); k++) {
      lo = x0 - span;
      hi = x0 + span;
      flo = f(lo);
      fhi = f(hi);
      span *= 2;
      steps++;
    }
    if (flo !== null && fhi !== null && Math.sign(flo) !== Math.sign(fhi)) {
      for (let k = 0; k < 200 && steps < maxSteps * 3; k++, steps++) {
        const mid = (lo + hi) / 2;
        const fm = f(mid);
        if (fm === null) break;
        if (Math.abs(fm) <= tolerance) {
          b = mid;
          fb = fm;
          break;
        }
        if (Math.sign(fm) === Math.sign(flo)) {
          lo = mid;
          flo = fm;
        } else {
          hi = mid;
        }
        b = mid;
        fb = fm;
      }
    }
  }
  const found = fb !== null && Math.abs(fb) <= tolerance;
  const book = recalc(setInput(wb, s, change.r, change.c, String(Number(b.toPrecision(15)))), true);
  return { wb: book, found, input: b, value: numberOf(book, s, set.r, set.c), steps };
}

// ───────── 시나리오 ─────────

/** 시나리오 값들을 칸에 넣는다 (시나리오 관리자 › 표시) */
export function showScenario(wb: Workbook, s: number, sc: Scenario): Workbook {
  let book = wb;
  for (const c of sc.cells) book = setInput(book, s, c.row, c.col, c.value);
  return book;
}

/** 시나리오 요약: 새 시트에 바꿀 칸 · 결과 칸 값을 시나리오마다 */
export function scenarioSummary(wb: Workbook, s: number, results: { r: number; c: number }[]): { wb: Workbook; sheet: number } {
  const scs = wb.sheets[s].scenarios ?? [];
  const changing = [...new Map(scs.flatMap((sc) => sc.cells.map((c) => [`${c.row}:${c.col}`, { r: c.row, c: c.col }] as const))).values()];
  const shown = (book: Workbook, r: number, c: number) => {
    const v = new Calc(book).cell(s, r, c);
    return v === null ? "" : isErr(v) ? v.e : typeof v === "number" ? String(v) : typeof v === "boolean" ? (v ? "TRUE" : "FALSE") : `'${v}`;
  };
  // 시나리오마다 계산한 통합 문서
  const books = scs.map((sc) => recalc(showScenario(wb, s, sc), true));
  let book = addSheet(wb, wb.sheets.length);
  const k = book.sheets.length - 1;
  let name = "시나리오 요약";
  for (let i = 2; book.sheets.some((x, j) => j !== k && x.name === name); i++) name = `시나리오 요약 ${i}`;
  book = updateSheet(book, k, (sh) => ({ ...sh, name }));
  const bold = deriveStyle(book, 0, (st) => ({ ...st, font: { ...st.font, bold: true } }));
  book = bold.wb;
  const put = (r: number, c: number, text: string, b = false) => {
    book = setInput(book, k, r, c, text);
    if (b) book = updateSheet(book, k, (sh) => putCell(sh, r, c, (x) => (x ? { ...x, style: bold.id } : x ?? null)));
  };
  put(1, 1, "시나리오 요약", true);
  put(2, 2, "현재 값:", true);
  scs.forEach((sc, i) => put(2, 3 + i, sc.name, true));
  let row = 3;
  put(row++, 1, "변경 셀:", true);
  // 값 칸들 (현재 값 열 = 2, 시나리오 = 3..)
  for (const p of changing) {
    book = setInput(book, k, row, 1, cellName(p.r, p.c));
    book = setInput(book, k, row, 2, shown(wb, p.r, p.c));
    books.forEach((b, i) => (book = setInput(book, k, row, 3 + i, shown(b, p.r, p.c))));
    row++;
  }
  if (results.length) {
    put(row++, 1, "결과 셀:", true);
    for (const p of results) {
      book = setInput(book, k, row, 1, cellName(p.r, p.c));
      book = setInput(book, k, row, 2, shown(wb, p.r, p.c));
      books.forEach((b, i) => (book = setInput(book, k, row, 3 + i, shown(b, p.r, p.c))));
      row++;
    }
  }
  put(row + 1, 1, "참고: 현재 값 열은 시나리오 요약 보고서를 만들 때의 바꿀 셀 값입니다.");
  return { wb: recalc(book), sheet: k };
}

// ───────── 데이터 표 ─────────

/**
 * 가상 분석 › 데이터 표 만들기. rg: 수식 행 · 입력 값 열을 포함한 표 전체.
 * rowInput 만: 입력 값이 첫 행 (행 방향), colInput 만: 입력 값이 첫 열 (열 방향), 둘 다: 2변수.
 */
export function createDataTable(wb: Workbook, s: number, rg: Range, rowInput: string | null, colInput: string | null): { wb: Workbook; error?: string } {
  if (rg.r2 <= rg.r1 || rg.c2 <= rg.c1) return { wb, error: "데이터 표 범위는 두 행 · 두 열 이상이어야 합니다." };
  const norm = (t: string | null) => {
    if (!t) return null;
    const ref = parseRef(wb, t.includes("!") ? t : `${quoteSheet(wb.sheets[s].name)}!${t}`);
    if (!ref || ref.sheet !== s || ref.range.r1 !== ref.range.r2 || ref.range.c1 !== ref.range.c2) return undefined;
    return `${colLetters(ref.range.c1)}${ref.range.r1 + 1}`;
  };
  const ri = norm(rowInput);
  const ci = norm(colInput);
  if (ri === undefined || ci === undefined) return { wb, error: "입력 셀 참조가 잘못되었습니다. 이 시트의 칸 하나여야 합니다." };
  if (!ri && !ci) return { wb, error: "행 입력 셀이나 열 입력 셀을 하나 이상 넣으세요." };
  const area = { r1: rg.r1 + 1, c1: rg.c1 + 1, r2: rg.r2, c2: rg.c2 };
  const ref = `${colLetters(area.c1)}${area.r1 + 1}:${colLetters(area.c2)}${area.r2 + 1}`;
  const dataTable = ri && ci ? { ref, r1: ri, r2: ci, dt2D: true } : ri ? { ref, r1: ri, dtr: true } : { ref, r1: ci! };
  let book = updateSheet(wb, s, (sh) => {
    let x = sh;
    // 결과 칸의 지난 값 · 수식은 지운다
    for (let r = area.r1; r <= area.r2; r++) for (let c = area.c1; c <= area.c2; c++) x = putCell(x, r, c, (old) => (old ? { col: c, value: { t: "empty" }, style: old.style } : null));
    x = putCell(x, area.r1, area.c1, (old) => ({ col: area.c1, value: { t: "empty" }, style: old?.style ?? 0, dataTable }));
    return { ...x, dirty: true };
  });
  book = recalc(book, true);
  return { wb: book };
}

/** 칸이 든 데이터 표 (결과 범위 안이면) */
export function dataTableAt(sheet: Sheet, r: number, c: number): { anchor: { r: number; c: number }; area: Range } | null {
  for (const row of sheet.rows)
    for (const cell of row.cells) {
      if (!cell.dataTable) continue;
      const area = parseRangeName(cell.dataTable.ref.replace(/\$/g, ""));
      if (area && r >= area.r1 && r <= area.r2 && c >= area.c1 && c <= area.c2) return { anchor: { r: row.index, c: cell.col }, area };
    }
  return null;
}

// ───────── 예측 시트 ─────────

export interface ForecastOptions {
  /** 타임라인 · 값 범위 ("시트!A2:A30") */
  timeline: string;
  values: string;
  /** 예측 끝 (타임라인 값과 같은 단위: 날짜 일련번호 · 숫자) */
  end: number;
  confidence: number | null;
  /** 계절성 (undefined = 자동) */
  season?: number;
  chart: "line" | "column";
  /** 예측 시작 (없으면 마지막 데이터 다음) */
  start?: number;
}

/** 데이터 › 예측 시트: 기록 + 예측 · 신뢰 구간 표와 차트를 새 시트에 */
export function forecastSheet(wb: Workbook, s: number, o: ForecastOptions): { wb: Workbook; sheet: number; error?: string } {
  const t = parseRef(wb, o.timeline);
  const v = parseRef(wb, o.values);
  if (!t || !v) return { wb, sheet: s, error: "타임라인과 값 범위를 확인하세요." };
  const calc = new Calc(wb);
  const read = (ref: NonNullable<ReturnType<typeof parseRef>>) => {
    const out: (number | null)[] = [];
    for (let r = ref.range.r1; r <= ref.range.r2; r++)
      for (let c = ref.range.c1; c <= ref.range.c2; c++) {
        const x = calc.cell(ref.sheet, r, c);
        out.push(typeof x === "number" ? x : null);
      }
    return out;
  };
  const ts = read(t);
  const vs = read(v);
  if (ts.length !== vs.length) return { wb, sheet: s, error: "타임라인과 값의 개수가 같아야 합니다." };
  const pairs = ts.map((x, i) => [x, vs[i]] as const).filter((p): p is readonly [number, number] => p[0] !== null && p[1] !== null);
  const reg = regularize(pairs.map((p) => p[0]), pairs.map((p) => p[1]));
  if (typeof reg === "string") return { wb, sheet: s, error: "타임라인 간격이 일정해야 합니다 (날짜 · 숫자)." };
  const model = fitEts(reg.values, o.season);
  if (typeof model === "string") return { wb, sheet: s, error: "예측하기에 데이터가 너무 적습니다." };
  const last = reg.start + (reg.values.length - 1) * reg.step;
  if (o.end <= last) return { wb, sheet: s, error: "예측 끝은 마지막 타임라인 값보다 뒤여야 합니다." };
  // 새 시트
  let book = addSheet(wb, s + 1);
  const k = s + 1;
  let name = "예측";
  for (let i = 2; book.sheets.some((x, j) => j !== k && x.name === name); i++) name = `예측${i}`;
  book = updateSheet(book, k, (sh) => ({ ...sh, name }));
  const src = wb.sheets[t.sheet];
  const timeStyle = getCell(src, t.range.r1, t.range.c1)?.style ?? 0;
  const head = (c: number, text: string) => (book = setInput(book, k, 0, c, text));
  const timeName = t.range.r1 > 0 ? getCell(src, t.range.r1 - 1, t.range.c1)?.value : undefined;
  const valName = v.range.r1 > 0 ? getCell(wb.sheets[v.sheet], v.range.r1 - 1, v.range.c1)?.value : undefined;
  const valueTitle = valName?.t === "text" ? valName.v : "값";
  head(0, timeName?.t === "text" ? timeName.v : "타임라인");
  head(1, valueTitle);
  head(2, `예측(${valueTitle})`);
  const conf = o.confidence;
  if (conf) {
    head(3, `낮은 신뢰 한계(${valueTitle})`);
    head(4, `높은 신뢰 한계(${valueTitle})`);
  }
  const n = reg.values.length;
  const futureCount = Math.floor((o.end - last) / reg.step);
  const rows = n + futureCount;
  const tlRef = `$A$2:$A$${n + 1}`;
  const vlRef = `$B$2:$B$${n + 1}`;
  const seasonArg = o.season === undefined ? 1 : o.season;
  for (let i = 0; i < rows; i++) {
    const r = i + 1;
    const time = reg.start + i * reg.step;
    book = setInput(book, k, r, 0, String(time));
    book = updateSheet(book, k, (sh) => putCell(sh, r, 0, (x) => (x ? { ...x, style: timeStyle } : x ?? null)));
    if (i < n) book = setInput(book, k, r, 1, String(reg.values[i]));
    // 마지막 기록 칸에는 예측도 같은 값 (선이 이어지게)
    if (i === n - 1) {
      book = setInput(book, k, r, 2, `=B${r + 1}`);
      if (conf) {
        book = setInput(book, k, r, 3, `=B${r + 1}`);
        book = setInput(book, k, r, 4, `=B${r + 1}`);
      }
    }
    if (i >= n) {
      book = setInput(book, k, r, 2, `=FORECAST.ETS(A${r + 1},${vlRef},${tlRef},${seasonArg},1)`);
      if (conf) {
        book = setInput(book, k, r, 3, `=C${r + 1}-FORECAST.ETS.CONFINT(A${r + 1},${vlRef},${tlRef},${conf},${seasonArg},1)`);
        book = setInput(book, k, r, 4, `=C${r + 1}+FORECAST.ETS.CONFINT(A${r + 1},${vlRef},${tlRef},${conf},${seasonArg},1)`);
      }
    }
  }
  book = recalc(book, true);
  // 차트
  // 타임라인이 가로 축, 값 · 예측 · 신뢰 한계가 계열
  const q = quoteSheet(name);
  const col = (c: number) => `${q}!$${colLetters(c)}$2:$${colLetters(c)}$${rows + 1}`;
  const chart = { kind: o.chart, title: `${valueTitle} 예측`, legend: "b", series: (conf ? [1, 2, 3, 4] : [1, 2]).map((c) => ({ nameRef: `${q}!$${colLetters(c)}$1`, catRef: col(0), valRef: col(c) })) };
  book = updateSheet(book, k, (sh) => ({
    ...sh,
    cols: [{ min: 0, max: 0, width: 14 }, { min: 1, max: 4, width: 16 }],
    pictures: [{ image: `chart:new-${Date.now()}`, from: [conf ? 6 : 4, 0, 1, 0], size: [560, 320], chart }],
    picsEdited: true,
    dirty: true,
  }));
  void model;
  return { wb: book, sheet: k };
}
