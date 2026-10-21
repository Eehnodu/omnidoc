/**
 * Excel 숫자 모양(서식 코드)으로 값을 글자로 바꾼다.
 * 구역(양수;음수;0;글) · 조건([>100]) · 색([Red]) · 날짜/시간(yyyy mm dd h:mm:ss AM/PM [h]) ·
 * 숫자(0 # ? , . % E+) · 분수(# ?/?) · 글(@) · 따옴표 · \ 글자 · _ 빈칸을 다룬다.
 */

export interface Formatted {
  text: string;
  color?: string;
}

const COLORS: Record<string, string> = {
  black: "#000000",
  white: "#FFFFFF",
  red: "#FF0000",
  green: "#00FF00",
  blue: "#0000FF",
  yellow: "#FFFF00",
  magenta: "#FF00FF",
  cyan: "#00FFFF",
  // 한국어 Excel 색 이름
  검정: "#000000",
  흰색: "#FFFFFF",
  빨강: "#FF0000",
  녹색: "#00FF00",
  파랑: "#0000FF",
  노랑: "#FFFF00",
  자홍: "#FF00FF",
  녹청: "#00FFFF",
};

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const DAYS_KO = ["일", "월", "화", "수", "목", "금", "토"];

interface Section {
  /** 서식 토큰 */
  tokens: Token[];
  color?: string;
  condition?: { op: string; value: number };
  kind: "general" | "number" | "date" | "text" | "fraction";
}

type Token =
  | { t: "lit"; v: string }
  | { t: "digits"; v: string } // 0 # ? , . 이 이어진 숫자 자리
  | { t: "exp"; v: string } // E+00
  | { t: "pct" }
  | { t: "text" } // @
  | { t: "date"; v: string } // yyyy m d h s AM/PM 등
  | { t: "elapsed"; v: string } // [h] [mm] [ss]
  | { t: "general" }
  | { t: "frac"; num: string; den: string; whole: string };

const cache = new Map<string, Section[]>();

/** 서식 코드를 구역들로 나눠 읽는다 */
function parse(code: string): Section[] {
  const hit = cache.get(code);
  if (hit) return hit;
  const parts: string[] = [];
  let cur = "";
  for (let i = 0; i < code.length; i++) {
    const ch = code[i];
    if (ch === '"') {
      const end = code.indexOf('"', i + 1);
      const stop = end < 0 ? code.length : end;
      cur += code.slice(i, stop + 1);
      i = stop;
    } else if (ch === "\\" && i + 1 < code.length) {
      cur += code.slice(i, i + 2);
      i++;
    } else if (ch === ";") {
      parts.push(cur);
      cur = "";
    } else cur += ch;
  }
  parts.push(cur);
  const sections = parts.map(parseSection);
  cache.set(code, sections);
  return sections;
}

function parseSection(src: string): Section {
  const tokens: Token[] = [];
  let color: string | undefined;
  let condition: Section["condition"];
  let i = 0;
  const lit = (v: string) => {
    const last = tokens[tokens.length - 1];
    if (last?.t === "lit") last.v += v;
    else tokens.push({ t: "lit", v });
  };
  const lower = src.toLowerCase();
  if (lower === "general" || lower === "") return { tokens: [{ t: "general" }], kind: "general" };
  while (i < src.length) {
    const ch = src[i];
    const rest = src.slice(i);
    const restLower = rest.toLowerCase();
    if (ch === "[") {
      const end = src.indexOf("]", i);
      const inner = src.slice(i + 1, end < 0 ? src.length : end);
      i = end < 0 ? src.length : end + 1;
      const il = inner.toLowerCase();
      const cond = /^(<=|>=|<>|<|>|=)\s*(-?[\d.]+)$/.exec(inner);
      if (cond) condition = { op: cond[1], value: Number(cond[2]) };
      else if (/^(h+|m+|s+)$/.test(il)) tokens.push({ t: "elapsed", v: il });
      else if (COLORS[il] ?? COLORS[inner]) color = COLORS[il] ?? COLORS[inner];
      else if (/^color\s*\d+$/.test(il)) color = undefined;
      else if (inner.startsWith("$")) {
        // [$₩-412] 같은 통화 · 나라 표시: 기호만 글자로
        const sym = inner.slice(1).split("-")[0];
        if (sym) lit(sym);
      }
      continue;
    }
    if (ch === '"') {
      const end = src.indexOf('"', i + 1);
      lit(src.slice(i + 1, end < 0 ? src.length : end));
      i = end < 0 ? src.length : end + 1;
      continue;
    }
    if (ch === "\\" || ch === "!") {
      lit(src[i + 1] ?? "");
      i += 2;
      continue;
    }
    if (ch === "_") {
      // 다음 글자 너비만큼 빈칸
      lit(" ");
      i += 2;
      continue;
    }
    if (ch === "*") {
      // 칸 채우기: 한 번만
      i += 2;
      continue;
    }
    if (ch === "@") {
      tokens.push({ t: "text" });
      i++;
      continue;
    }
    if (restLower.startsWith("am/pm") || restLower.startsWith("a/p") || rest.startsWith("오전/오후")) {
      const len = restLower.startsWith("am/pm") ? 5 : rest.startsWith("오전/오후") ? 5 : 3;
      tokens.push({ t: "date", v: rest.startsWith("오전/오후") ? "오전/오후" : restLower.slice(0, len) });
      i += len;
      continue;
    }
    if (/[ymdhsea]/i.test(ch) && !(/[e]/i.test(ch) && /^e[+-]/i.test(rest))) {
      let j = i;
      while (j < src.length && src[j].toLowerCase() === ch.toLowerCase()) j++;
      const run = src.slice(i, j).toLowerCase();
      // 날짜 글자가 아닌 영문은 그대로 (예: "e"는 연도, "a"는 aaa 요일만)
      if (ch.toLowerCase() === "a" && run.length < 3) lit(src.slice(i, j));
      else tokens.push({ t: "date", v: run });
      i = j;
      continue;
    }
    if (/^e[+-]/i.test(rest)) {
      let j = i + 2;
      while (j < src.length && /[0#?]/.test(src[j])) j++;
      tokens.push({ t: "exp", v: src.slice(i, j) });
      i = j;
      continue;
    }
    if (/[0#?.,]/.test(ch)) {
      let j = i;
      while (j < src.length && /[0#?.,]/.test(src[j])) j++;
      // "1,000" 같은 글이 아니라 자리 표시가 있어야 숫자 자리
      const run = src.slice(i, j);
      if (/[0#?]/.test(run) || (run === "." && tokens.some((t) => t.t === "digits"))) {
        const last = tokens[tokens.length - 1];
        if (last?.t === "digits") last.v += run;
        else tokens.push({ t: "digits", v: run });
      } else lit(run);
      i = j;
      continue;
    }
    if (ch === "%") {
      tokens.push({ t: "pct" });
      i++;
      continue;
    }
    if (ch === "/" && tokens.some((t) => t.t === "digits") && /^\/\s*[0#?\d]/.test(rest)) {
      // 분수: 앞 숫자 자리 둘(정수 · 분자)과 뒤 분모
      let j = i + 1;
      while (j < src.length && /[0#?\d]/.test(src[j])) j++;
      const den = src.slice(i + 1, j);
      const digitTokens = tokens.filter((t) => t.t === "digits") as { t: "digits"; v: string }[];
      const num = digitTokens.pop()!.v;
      const whole = digitTokens.pop()?.v ?? "";
      // 앞 토큰들에서 분자 · 정수 자리를 빼고 분수 토큰 하나로
      const keep: Token[] = [];
      let removed = 0;
      for (let k = tokens.length - 1; k >= 0; k--) {
        const tk = tokens[k];
        if (tk.t === "digits" && removed < (whole ? 2 : 1)) {
          removed++;
          continue;
        }
        if (tk.t === "lit" && removed > 0 && removed < (whole ? 2 : 1)) continue;
        keep.unshift(tk);
      }
      tokens.length = 0;
      tokens.push(...keep, { t: "frac", num, den, whole });
      i = j;
      continue;
    }
    lit(ch);
    i++;
  }
  const kind: Section["kind"] = tokens.some((t) => t.t === "frac")
    ? "fraction"
    : tokens.some((t) => t.t === "date" || t.t === "elapsed")
      ? "date"
      : tokens.some((t) => t.t === "digits" || t.t === "exp" || t.t === "pct")
        ? "number"
        : tokens.some((t) => t.t === "text")
          ? "text"
          : tokens.some((t) => t.t === "general")
            ? "general"
            : "number";
  return { tokens, color, condition, kind };
}

/** 날짜 서식인가 (입력 글을 날짜로 읽을 때 · 셀 표시) */
export function isDateFormat(code: string): boolean {
  return parse(code).some((s) => s.kind === "date");
}

/** 일반 서식: 유효 숫자 11자리 정도, 너무 크거나 작으면 지수 */
export function formatGeneral(n: number): string {
  if (!Number.isFinite(n)) return "#NUM!";
  if (n === 0) return "0";
  const abs = Math.abs(n);
  if (abs >= 1e11 || abs < 1e-9) {
    const [m, e] = n.toExponential(5).split("e");
    const mant = String(Number(m));
    const exp = Number(e);
    return `${mant}E${exp < 0 ? "-" : "+"}${String(Math.abs(exp)).padStart(2, "0")}`;
  }
  // 10자리 정도로 반올림해 부동소수 꼬리를 없앤다
  const digits = Math.max(0, 10 - Math.floor(Math.log10(abs)));
  const rounded = Number(n.toFixed(Math.min(digits, 15)));
  return String(rounded);
}

function pick(sections: Section[], v: number): { section: Section; value: number } {
  // 조건이 있는 구역은 조건대로
  if (sections.some((s) => s.condition)) {
    for (const s of sections) {
      const c = s.condition;
      if (!c) continue;
      const ok =
        c.op === ">" ? v > c.value : c.op === "<" ? v < c.value : c.op === ">=" ? v >= c.value : c.op === "<=" ? v <= c.value : c.op === "=" ? v === c.value : v !== c.value;
      if (ok) return { section: s, value: v };
    }
    const rest = sections.find((s) => !s.condition && s.kind !== "text");
    if (rest) return { section: rest, value: v };
  }
  const numeric = sections.filter((s) => s.kind !== "text" || sections.length === 1);
  if (v < 0 && numeric.length >= 2) return { section: numeric[1], value: -v };
  if (v === 0 && numeric.length >= 3) return { section: numeric[2], value: v };
  return { section: numeric[0] ?? sections[0], value: v };
}

/** 숫자 값을 서식대로 */
export function formatNumber(v: number, code: string, date1904 = false): Formatted {
  const sections = parse(code || "General");
  const { section, value } = pick(sections, v);
  const neg = v < 0 && section === sections[0] && !section.condition;
  let text: string;
  switch (section.kind) {
    case "general":
      text = section.tokens.length === 1 ? formatGeneral(value) : section.tokens.map((t) => (t.t === "general" ? formatGeneral(Math.abs(value)) : t.t === "lit" ? t.v : "")).join("");
      if (section.tokens.length > 1 && neg) text = "-" + text;
      break;
    case "date":
      text = formatDate(value, section.tokens, date1904);
      break;
    case "fraction":
      text = formatFraction(neg ? -value : value, section.tokens);
      if (neg) text = "-" + text;
      break;
    case "text":
      text = section.tokens.map((t) => (t.t === "lit" ? t.v : t.t === "text" ? formatGeneral(value) : "")).join("");
      break;
    default:
      text = formatDigits(neg ? -value : value, section.tokens);
      if (neg && /[1-9]/.test(text)) text = "-" + text;
  }
  return { text, color: section.color };
}

/** 글 값을 서식대로 (@ 자리에 글) */
export function formatText(v: string, code: string): Formatted {
  const sections = parse(code || "General");
  const section = sections.length >= 4 ? sections[3] : sections.find((s) => s.kind === "text");
  if (!section) return { text: v };
  return { text: section.tokens.map((t) => (t.t === "lit" ? t.v : t.t === "text" ? v : "")).join(""), color: section.color };
}

function formatDigits(v: number, tokens: Token[]): string {
  let value = v;
  if (tokens.some((t) => t.t === "pct")) value *= 100 ** tokens.filter((t) => t.t === "pct").length;
  const digitTokens = tokens.filter((t) => t.t === "digits") as { t: "digits"; v: string }[];
  const expToken = tokens.find((t) => t.t === "exp") as { t: "exp"; v: string } | undefined;
  // 숫자 자리 전체를 하나로 본다 (마지막 자리 묶음 뒤 쉼표는 1000으로 나누기)
  let pattern = digitTokens.map((t) => t.v).join("");
  while (pattern.endsWith(",")) {
    value /= 1000;
    pattern = pattern.slice(0, -1);
  }
  const [intPat, fracPat = ""] = pattern.split(".");
  const grouping = intPat.includes(",");
  const intDigits = intPat.replace(/,/g, "");
  const fracDigits = fracPat.replace(/,/g, "");
  let mantissa = value;
  let expText = "";
  if (expToken) {
    const intPlaces = Math.max(1, intDigits.length);
    let exp = value === 0 ? 0 : Math.floor(Math.log10(Math.abs(value)));
    if (intPlaces > 1) exp = Math.floor(exp / intPlaces) * intPlaces;
    else exp = exp - (intPlaces - 1);
    mantissa = value / 10 ** exp;
    if (Number(mantissa.toFixed(fracDigits.length)) >= 10 ** intPlaces) {
      exp += 1;
      mantissa = value / 10 ** exp;
    }
    const expDigits = expToken.v.slice(2).length;
    const sign = exp < 0 ? "-" : expToken.v[1] === "+" ? "+" : "";
    expText = `E${sign}${String(Math.abs(exp)).padStart(expDigits, "0")}`;
  }
  const fixed = Math.abs(mantissa).toFixed(fracDigits.length);
  let [intStr, fracStr = ""] = fixed.split(".");
  // 소수 자리: # 은 끝 0을 지운다, ? 는 빈칸
  if (fracDigits) {
    const chars = fracStr.split("");
    for (let k = fracDigits.length - 1; k >= 0; k--) {
      if (chars[k] !== "0") break;
      if (fracDigits[k] === "#") chars[k] = "";
      else if (fracDigits[k] === "?") chars[k] = " ";
      else break;
    }
    fracStr = chars.join("");
  }
  // 정수 자리: 필요한 0 개수
  const minInt = (intDigits.match(/0/g) ?? []).length;
  if (intStr === "0" && minInt === 0) intStr = "";
  if (intStr.length < minInt) intStr = intStr.padStart(minInt, "0");
  const qPad = intDigits.length - Math.max(intStr.length, minInt);
  if (intDigits.includes("?") && qPad > 0) intStr = " ".repeat(Math.min(qPad, (intDigits.match(/\?/g) ?? []).length)) + intStr;
  if (grouping) intStr = intStr.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  let num = intStr + (fracPat !== "" ? "." + fracStr : "");
  if (fracPat !== "" && fracStr === "" && fracDigits.replace(/#/g, "") === "") num = intStr + ".";
  num += expText;
  // 토큰 순서대로 이어 붙이되, 숫자 자리는 처음 나온 자리에 한 번만
  let placed = false;
  let out = "";
  for (const t of tokens) {
    if (t.t === "lit") out += t.v;
    else if (t.t === "pct") out += "%";
    else if ((t.t === "digits" || t.t === "exp") && !placed) {
      out += num;
      placed = true;
    } else if (t.t === "text") out += "";
  }
  if (!placed) out += num;
  return out;
}

function formatFraction(v: number, tokens: Token[]): string {
  const f = tokens.find((t) => t.t === "frac") as { t: "frac"; num: string; den: string; whole: string };
  const fixedDen = /^\d+$/.test(f.den) ? Number(f.den) : 0;
  const maxDen = fixedDen || 10 ** f.den.length - 1;
  const whole = f.whole ? Math.floor(v) : 0;
  const frac = v - whole;
  let best = { n: 0, d: 1, err: frac };
  if (fixedDen) best = { n: Math.round(frac * fixedDen), d: fixedDen, err: 0 };
  else
    for (let d = 1; d <= maxDen; d++) {
      const n = Math.round(frac * d);
      const err = Math.abs(frac - n / d);
      if (err < best.err - 1e-12) best = { n, d, err };
    }
  let w = whole;
  if (best.n === best.d) {
    w += 1;
    best.n = 0;
  }
  const lead = tokens.filter((t) => t.t === "lit").map((t) => (t as { v: string }).v);
  const wholeText = f.whole ? (w === 0 && best.n !== 0 ? "" : String(w)) : "";
  const fracText = best.n === 0 ? (f.whole ? "" : "0") : `${best.n}/${best.d}`;
  return `${lead[0] ?? ""}${wholeText}${wholeText && fracText ? " " : ""}${fracText}`.trim() || "0";
}

/** 날짜 일련번호 → [년, 월(1~12), 일, 요일(0=일), 시, 분, 초, 1/1000초] */
export function serialToParts(serial: number, date1904 = false): number[] {
  let days = Math.floor(serial);
  let ms = Math.round((serial - days) * 86400000);
  if (ms >= 86400000) {
    days += 1;
    ms -= 86400000;
  }
  let date: Date;
  // 1900 체계: 1 = 1900-01-01, 60 = 없는 날 1900-02-29 (Lotus 1-2-3 버그를 따른다)
  if (date1904) date = new Date(Date.UTC(1904, 0, 1 + days));
  else if (days === 60) return [1900, 2, 29, 3, ...timeParts(ms)];
  else if (days < 60) date = new Date(Date.UTC(1899, 11, 31 + days));
  else date = new Date(Date.UTC(1899, 11, 30 + days));
  return [date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate(), date.getUTCDay(), ...timeParts(ms)];
}

function timeParts(ms: number): number[] {
  const s = Math.floor(ms / 1000);
  return [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60, ms % 1000];
}

/** 년 · 월 · 일 → 날짜 일련번호 */
export function dateToSerial(y: number, m: number, d: number, date1904 = false): number {
  const utc = Date.UTC(y, m - 1, d);
  if (date1904) return Math.round((utc - Date.UTC(1904, 0, 1)) / 86400000);
  const serial = Math.round((utc - Date.UTC(1899, 11, 30)) / 86400000);
  // 1900년 2월 29일 버그 앞쪽은 하루 앞
  return serial < 61 ? serial - 1 : serial;
}

function formatDate(v: number, tokens: Token[], date1904: boolean): string {
  const hasAmPm = tokens.some((t) => t.t === "date" && (t.v === "am/pm" || t.v === "a/p" || t.v === "오전/오후"));
  const hasSecFraction = tokens.some((t) => t.t === "lit" && /^\.0+$/.test(t.v));
  const [y, mo, d, wd, h, mi, s, ms] = serialToParts(v, date1904);
  let out = "";
  for (let k = 0; k < tokens.length; k++) {
    const t = tokens[k];
    if (t.t === "lit") {
      // 초 소수 (ss.0)
      if (/^\.0+$/.test(t.v) && hasSecFraction) out += "." + String(Math.floor(ms / 10 ** (3 - Math.min(3, t.v.length - 1)))).padStart(t.v.length - 1, "0");
      else out += t.v;
      continue;
    }
    if (t.t === "elapsed") {
      const total = v * 24;
      const n = t.v[0] === "h" ? Math.floor(total) : t.v[0] === "m" ? Math.floor(total * 60) : Math.floor(total * 3600);
      out += String(n).padStart(t.v.length, "0");
      continue;
    }
    if (t.t !== "date") continue;
    const code = t.v;
    const c = code[0];
    if (code === "am/pm" || code === "오전/오후") out += code === "오전/오후" ? (h < 12 ? "오전" : "오후") : h < 12 ? "AM" : "PM";
    else if (code === "a/p") out += h < 12 ? "A" : "P";
    else if (c === "y" || c === "e") out += code.length <= 2 ? String(y % 100).padStart(2, "0") : String(y);
    else if (c === "d") {
      if (code.length === 1) out += String(d);
      else if (code.length === 2) out += String(d).padStart(2, "0");
      else if (code.length === 3) out += DAYS[wd].slice(0, 3);
      else out += DAYS[wd];
    } else if (c === "a") out += code.length === 3 ? DAYS_KO[wd] : `${DAYS_KO[wd]}요일`;
    else if (c === "h") {
      const hh = hasAmPm ? ((h + 11) % 12) + 1 : h;
      out += code.length >= 2 ? String(hh).padStart(2, "0") : String(hh);
    } else if (c === "s") out += code.length >= 2 ? String(s).padStart(2, "0") : String(s);
    else if (c === "m") {
      // 시 뒤 · 초 앞의 m은 분
      const prev = tokens.slice(0, k).reverse().find((x) => x.t === "date" || x.t === "elapsed");
      const next = tokens.slice(k + 1).find((x) => x.t === "date" || x.t === "elapsed");
      const minute = (prev && (prev.v[0] === "h" || prev.v[0] === "[")) || (prev?.t === "elapsed" && prev.v[0] === "h") || (next && next.v[0] === "s") || (next?.t === "elapsed" && next.v[0] === "s");
      if (minute && code.length <= 2) out += code.length === 2 ? String(mi).padStart(2, "0") : String(mi);
      else if (code.length === 1) out += String(mo);
      else if (code.length === 2) out += String(mo).padStart(2, "0");
      else if (code.length === 3) out += MONTHS[mo - 1].slice(0, 3);
      else if (code.length === 5) out += MONTHS[mo - 1][0];
      else out += MONTHS[mo - 1];
    }
  }
  return out;
}

/** 셀 값을 서식대로 (글 · 참거짓 · 오류 포함) */
export function formatValue(value: { t: string; v?: unknown }, code: string, date1904 = false): Formatted {
  switch (value.t) {
    case "number":
      return formatNumber(value.v as number, code, date1904);
    case "text":
      return formatText(value.v as string, code);
    case "bool":
      return { text: value.v ? "TRUE" : "FALSE" };
    case "error":
      return { text: String(value.v) };
    default:
      return { text: "" };
  }
}
