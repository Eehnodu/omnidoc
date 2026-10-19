// 한컴 수식 스크립트("{a} over {b}", "sqrt {x}", "LEFT ( x RIGHT )" …) → MathML 문자열.
//
// 한컴 수식 문법의 특징
// - 명령어는 대부분 대소문자를 가리지 않는다 (TIMES = times). 그리스 문자 · 겹화살표만 가린다 (pi π, PI Π).
// - 낱말 앞쪽이 명령어면 띄어 쓰지 않아도 나눠 읽는다 ("overa" = over a, "rmP" = rm P, "sinx" = sin x).
// - 공백은 낱말을 가를 뿐 보이지 않고, ` 는 1/4 칸 · ~ 는 한 칸 띄움이다.
// - over · atop은 바로 앞 항과 바로 뒤 항을 분수로 묶는다 ("1 over 2 k" = ½k).
// - # 은 줄 바꿈, & 는 칸 나눔 (matrix · cases · pile 안에서).

type Tok =
  | { t: "word"; v: string }
  | { t: "num"; v: string }
  | { t: "text"; v: string }
  | { t: "char"; v: string }
  | { t: "space"; v: number }
  | { t: "open" }
  | { t: "close" }
  | { t: "sup" }
  | { t: "sub" }
  | { t: "row" }
  | { t: "col" };

interface Style {
  italic: boolean;
  bold: boolean;
}

// ───────── 명령어 표 ─────────

/** 그리스 문자 (대소문자를 가린다: 첫 글자가 대문자면 대문자) */
const GREEK: Record<string, [string, string]> = {
  alpha: ["α", "Α"],
  beta: ["β", "Β"],
  gamma: ["γ", "Γ"],
  delta: ["δ", "Δ"],
  epsilon: ["ε", "Ε"],
  zeta: ["ζ", "Ζ"],
  eta: ["η", "Η"],
  theta: ["θ", "Θ"],
  iota: ["ι", "Ι"],
  kappa: ["κ", "Κ"],
  lambda: ["λ", "Λ"],
  mu: ["μ", "Μ"],
  nu: ["ν", "Ν"],
  xi: ["ξ", "Ξ"],
  omicron: ["ο", "Ο"],
  pi: ["π", "Π"],
  rho: ["ρ", "Ρ"],
  sigma: ["σ", "Σ"],
  tau: ["τ", "Τ"],
  upsilon: ["υ", "Υ"],
  phi: ["φ", "Φ"],
  chi: ["χ", "Χ"],
  psi: ["ψ", "Ψ"],
  omega: ["ω", "Ω"],
  vartheta: ["ϑ", "ϑ"],
  varphi: ["ϕ", "ϕ"],
  varepsilon: ["ϵ", "ϵ"],
  varpi: ["ϖ", "ϖ"],
  varsigma: ["ς", "ς"],
};

/** 대소문자를 가리는 기호 (겹화살표는 대문자) */
const CASED: Record<string, string> = {
  larrow: "←",
  rarrow: "→",
  uparrow: "↑",
  downarrow: "↓",
  lrarrow: "↔",
  udarrow: "↕",
  LARROW: "⇐",
  RARROW: "⇒",
  UPARROW: "⇑",
  DOWNARROW: "⇓",
  LRARROW: "⇔",
  UDARROW: "⇕",
};

/** 연산자 · 관계 · 기호 (소문자로 찾는다) */
const SYMBOLS: Record<string, string> = {
  times: "×",
  div: "÷",
  plusminus: "±",
  minusplus: "∓",
  cdot: "·",
  cdots: "⋯",
  ldots: "…",
  vdots: "⋮",
  ddots: "⋱",
  le: "≤",
  leq: "≤",
  ge: "≥",
  geq: "≥",
  ne: "≠",
  neq: "≠",
  ll: "≪",
  gg: "≫",
  approx: "≈",
  sim: "∼",
  simeq: "≃",
  cong: "≅",
  equiv: "≡",
  propto: "∝",
  doteq: "≐",
  in: "∈",
  notin: "∉",
  owns: "∋",
  ni: "∋",
  subset: "⊂",
  supset: "⊃",
  subseteq: "⊆",
  supseteq: "⊇",
  nsubset: "⊄",
  nsupset: "⊅",
  cap: "∩",
  cup: "∪",
  smallinter: "∩",
  smallunion: "∪",
  sqcap: "⊓",
  sqcup: "⊔",
  uplus: "⊎",
  emptyset: "∅",
  forall: "∀",
  exist: "∃",
  exists: "∃",
  partial: "∂",
  nabla: "∇",
  inf: "∞",
  infinity: "∞",
  angle: "∠",
  measuredangle: "∡",
  triangle: "△",
  therefore: "∴",
  because: "∵",
  bot: "⊥",
  perp: "⊥",
  vert: "|",
  dline: "‖",
  parallel: "∥",
  deg: "°",
  prime: "′",
  dprime: "″",
  bullet: "•",
  circ: "∘",
  star: "⋆",
  aleph: "ℵ",
  hbar: "ℏ",
  ell: "ℓ",
  lor: "∨",
  land: "∧",
  lnot: "¬",
  oplus: "⊕",
  ominus: "⊖",
  otimes: "⊗",
  odot: "⊙",
  oslash: "⊘",
  dagger: "†",
  ddagger: "‡",
  diamond: "◇",
  nearrow: "↗",
  searrow: "↘",
  nwarrow: "↖",
  swarrow: "↙",
  mapsto: "↦",
  leftarrow: "←",
  rightarrow: "→",
  smallprod: "∏",
  smallsum: "∑",
  smallcoprod: "∐",
  hund: "‰",
  thou: "‱",
  langle: "⟨",
  rangle: "⟩",
  lfloor: "⌊",
  rfloor: "⌋",
  lceil: "⌈",
  rceil: "⌉",
};

/** 큰 연산자. true면 첨자를 위아래에, false면 오른쪽에 붙인다. */
const BIG_OPS: Record<string, [string, boolean]> = {
  sum: ["∑", true],
  prod: ["∏", true],
  coprod: ["∐", true],
  inter: ["⋂", true],
  union: ["⋃", true],
  bigsqcup: ["⨆", true],
  bigoplus: ["⨁", true],
  bigotimes: ["⨂", true],
  bigodot: ["⨀", true],
  biguplus: ["⨄", true],
  int: ["∫", false],
  dint: ["∬", false],
  tint: ["∭", false],
  oint: ["∮", false],
  odint: ["∯", false],
  otint: ["∰", false],
};

/** 바로 세워 쓰는 함수 이름. lim · max · min은 아래 첨자를 밑에 단다. */
const FUNCTIONS = new Set([
  "sin", "cos", "tan", "cot", "sec", "csc", "cosec",
  "arcsin", "arccos", "arctan", "sinh", "cosh", "tanh", "coth",
  "log", "ln", "lg", "exp", "det", "gcd", "lcm", "mod", "arg", "dim", "hom", "ker",
  "lim", "max", "min", "liminf", "limsup",
]);
const LIMIT_FUNCTIONS = new Set(["lim", "max", "min", "liminf", "limsup"]);

/** 위 · 아래 장식: [기호, 위(true) · 아래(false)] */
const ACCENTS: Record<string, [string, boolean]> = {
  bar: ["‾", true],
  overline: ["‾", true],
  vec: ["→", true],
  hat: ["ˆ", true],
  tilde: ["˜", true],
  dot: ["˙", true],
  ddot: ["¨", true],
  acute: ["´", true],
  grave: ["`", true],
  check: ["ˇ", true],
  arch: ["⌒", true],
  dyad: ["↔", true],
  under: ["_", false],
  underline: ["_", false],
};

const MATRICES: Record<string, [string, string]> = {
  matrix: ["", ""],
  pmatrix: ["(", ")"],
  bmatrix: ["[", "]"],
  dmatrix: ["|", "|"],
};
const PILES: Record<string, string> = { pile: "center", cpile: "center", lpile: "left", rpile: "right", eqalign: "left" };

/** 그 밖의 문법 낱말 */
const KEYWORDS = new Set([
  "over", "atop", "choose", "binom", "sqrt", "root", "left", "right", "rm", "it", "bold",
  "sup", "sub", "lsub", "lsup", "box", "not", "cases",
]);

/** 대소문자를 가리지 않는 명령어 전체 (낱말 나누기용) */
const COMMANDS = new Set<string>([
  ...Object.keys(SYMBOLS),
  ...Object.keys(BIG_OPS),
  ...FUNCTIONS,
  ...Object.keys(ACCENTS),
  ...Object.keys(MATRICES),
  ...Object.keys(PILES),
  ...KEYWORDS,
]);
const MAX_COMMAND = Math.max(...[...COMMANDS, ...Object.keys(GREEK), ...Object.keys(CASED)].map((c) => c.length));

function isCommand(w: string): boolean {
  return w in CASED || COMMANDS.has(w.toLowerCase()) || greek(w) !== undefined;
}

function greek(w: string): string | undefined {
  const g = GREEK[w.toLowerCase()];
  if (!g) return undefined;
  if (w === w.toLowerCase()) return g[0];
  // Alpha · ALPHA는 대문자. 그 밖에 섞인 꼴(aLPHA 등)은 명령어로 보지 않는다.
  if (w[0] === w[0].toUpperCase() && (w.slice(1) === w.slice(1).toLowerCase() || w === w.toUpperCase())) return g[1];
  return undefined;
}

/** 붙여 쓴 낱말을 앞에서부터 명령어로 나눈다. 앞이 명령어가 아니면 나머지는 통째로 이름이다. */
export function splitWord(run: string): string[] {
  if (isCommand(run)) return [run];
  const out: string[] = [];
  let i = 0;
  while (i < run.length) {
    let len = 0;
    for (let n = Math.min(MAX_COMMAND, run.length - i); n >= 2; n--) {
      if (isCommand(run.slice(i, i + n))) {
        len = n;
        break;
      }
    }
    if (len === 0) {
      out.push(run.slice(i));
      break;
    }
    out.push(run.slice(i, i + len));
    i += len;
  }
  return out;
}

// ───────── 낱말 자르기 ─────────

/** 여러 글자 연산자 */
const MULTI_OPS: [string, string][] = [
  ["->", "→"],
  ["<=", "≤"],
  [">=", "≥"],
  ["!=", "≠"],
  ["+-", "±"],
  ["-+", "∓"],
  ["==", "≡"],
  ["<<", "≪"],
  [">>", "≫"],
];

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  const chars = Array.from(src);
  let i = 0;
  while (i < chars.length) {
    const c = chars[i];
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (/[A-Za-z]/.test(c)) {
      let j = i;
      while (j < chars.length && /[A-Za-z]/.test(chars[j])) j++;
      for (const w of splitWord(chars.slice(i, j).join(""))) out.push({ t: "word", v: w });
      i = j;
      continue;
    }
    if (/[0-9]/.test(c) || (c === "." && /[0-9]/.test(chars[i + 1] ?? ""))) {
      let j = i;
      while (j < chars.length && /[0-9.]/.test(chars[j])) j++;
      out.push({ t: "num", v: chars.slice(i, j).join("") });
      i = j;
      continue;
    }
    if (c === '"') {
      let j = i + 1;
      while (j < chars.length && chars[j] !== '"') j++;
      out.push({ t: "text", v: chars.slice(i + 1, j).join("") });
      i = j + 1;
      continue;
    }
    // 한글 · 한자 등 글자는 이어서 하나의 글로
    if (/[\p{Script=Hangul}\p{Script=Han}]/u.test(c)) {
      let j = i;
      while (j < chars.length && /[\p{Script=Hangul}\p{Script=Han}]/u.test(chars[j])) j++;
      out.push({ t: "text", v: chars.slice(i, j).join("") });
      i = j;
      continue;
    }
    const single: Record<string, Tok> = {
      "{": { t: "open" },
      "}": { t: "close" },
      "^": { t: "sup" },
      _: { t: "sub" },
      "#": { t: "row" },
      "&": { t: "col" },
      "`": { t: "space", v: 0.125 },
      "~": { t: "space", v: 0.4 },
    };
    if (single[c]) {
      out.push(single[c]);
      i++;
      continue;
    }
    const multi = MULTI_OPS.find(([op]) => chars.slice(i, i + op.length).join("") === op);
    if (multi) {
      out.push({ t: "char", v: multi[1] });
      i += multi[0].length;
      continue;
    }
    out.push({ t: "char", v: c });
    i++;
  }
  return out;
}

// ───────── MathML 만들기 ─────────

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

const mrow = (items: string[]) => (items.length === 1 ? items[0] : `<mrow>${items.join("")}</mrow>`);
const mo = (v: string, attrs = "") => `<mo${attrs}>${esc(v)}</mo>`;

function mi(v: string, style: Style, upright = false): string {
  const attrs: string[] = [];
  if (upright || !style.italic) attrs.push(' mathvariant="normal"');
  if (style.bold) attrs.push(' style="font-weight:bold"');
  return `<mi${attrs.join("")}>${esc(v)}</mi>`;
}

/** 글자 하나하나를 따로 기울인다 (여러 글자 mi는 바로 선 글꼴로 그려지므로) */
function identifier(w: string, style: Style): string {
  return mrow(Array.from(w).map((ch) => mi(ch, style)));
}

/** 괄호 등은 한글처럼 늘이지 않는다 */
const PLAIN_FENCES = new Set(["(", ")", "[", "]", "{", "}", "|", "‖", "⟨", "⟩", "⌊", "⌋", "⌈", "⌉"]);

function charNode(c: string, style: Style): string {
  if (c === "-") return mo("−");
  if (c === "'") return mo("′", ' lspace="0" rspace="0"');
  if (PLAIN_FENCES.has(c)) return mo(c, ' stretchy="false"');
  if (/\p{L}/u.test(c)) return mi(c, style);
  if (/\p{N}/u.test(c)) return `<mn>${esc(c)}</mn>`;
  return mo(c);
}

interface Atom {
  node: string;
  /** 첨자를 위아래에 단다 (∑ · lim) */
  limits?: boolean;
  /** 함수 이름: 뒤에 조금 띄운다 */
  fn?: boolean;
}

class Parser {
  private i = 0;
  private toks: Tok[];
  constructor(toks: Tok[]) {
    this.toks = toks;
  }

  private peek(): Tok | undefined {
    return this.toks[this.i];
  }

  private isWord(tok: Tok | undefined, ...names: string[]): boolean {
    return tok?.t === "word" && names.includes(tok.v.toLowerCase());
  }

  /** 맨 바깥: 짝이 안 맞는 } 는 건너뛴다 */
  parseRoot(): string {
    const rows = this.parseRows({ italic: true, bold: false }, false);
    while (this.peek()?.t === "close") {
      this.i++;
      // } 뒤는 앞 줄 · 앞 칸에 그대로 이어 붙인다
      const [first, ...rest] = this.parseRows({ italic: true, bold: false }, false);
      const last = rows[rows.length - 1];
      last[last.length - 1].push(...first[0]);
      last.push(...first.slice(1));
      rows.push(...rest);
    }
    // 맨 바깥의 # 은 줄 바꿈, & 는 맞춤 표시라 칸을 이어 붙인다
    const lines = rows.map((r) => r.flat()).filter((r, _i, all) => r.length > 0 || all.length === 1);
    return lines.length === 1 ? mrow(lines[0]) : table(lines.map((l) => [l]), "left");
  }

  /** 줄(#) · 칸(&)으로 나뉜 본문. } 나 끝(또는 RIGHT)에서 멈추고 그 낱말은 남겨 둔다. */
  private parseRows(outer: Style, untilRight: boolean): string[][][] {
    const style = { ...outer };
    const rows: string[][][] = [[[]]];
    let cell = rows[0][0];
    for (;;) {
      const tok = this.peek();
      if (!tok || tok.t === "close") break;
      if (untilRight && this.isWord(tok, "right")) break;
      if (tok.t === "row") {
        this.i++;
        cell = [];
        rows.push([cell]);
        continue;
      }
      if (tok.t === "col") {
        this.i++;
        cell = [];
        rows[rows.length - 1].push(cell);
        continue;
      }
      if (this.applyStyle(style)) continue;
      if (this.isWord(tok, "over", "atop", "choose")) {
        this.i++;
        const kind = tok.t === "word" ? tok.v.toLowerCase() : "";
        const num = cell.pop() ?? "<mrow></mrow>";
        const den = this.parseItem(style);
        cell.push(fraction(num, den, kind));
        continue;
      }
      cell.push(this.parseItem(style));
    }
    return rows;
  }

  /** rm · it · bold: 이 묶음이 끝날 때까지 글꼴을 바꾼다 */
  private applyStyle(style: Style): boolean {
    const tok = this.peek();
    if (this.isWord(tok, "rm")) style.italic = false;
    else if (this.isWord(tok, "it")) style.italic = true;
    else if (this.isWord(tok, "bold")) style.bold = true;
    else return false;
    this.i++;
    return true;
  }

  /** 항 하나 + 첨자 */
  private parseItem(style: Style): string {
    const atom = this.parseAtom(style);
    let sup: string | undefined;
    let sub: string | undefined;
    let preSub: string | undefined;
    let preSup: string | undefined;
    for (;;) {
      const tok = this.peek();
      if (tok?.t === "sup" || this.isWord(tok, "sup")) {
        this.i++;
        sup = this.parseScript(style);
      } else if (tok?.t === "sub" || this.isWord(tok, "sub")) {
        this.i++;
        sub = this.parseScript(style);
      } else if (this.isWord(tok, "lsub")) {
        this.i++;
        preSub = this.parseScript(style);
      } else if (this.isWord(tok, "lsup")) {
        this.i++;
        preSup = this.parseScript(style);
      } else break;
    }
    let node = atom.node;
    if (preSub !== undefined || preSup !== undefined) {
      const none = "<none/>";
      node = `<mmultiscripts>${node}${sub ?? none}${sup ?? none}<mprescripts/>${preSub ?? none}${preSup ?? none}</mmultiscripts>`;
    } else if (atom.limits) {
      if (sub !== undefined && sup !== undefined) node = `<munderover>${node}${sub}${sup}</munderover>`;
      else if (sub !== undefined) node = `<munder>${node}${sub}</munder>`;
      else if (sup !== undefined) node = `<mover>${node}${sup}</mover>`;
    } else if (sub !== undefined && sup !== undefined) node = `<msubsup>${node}${sub}${sup}</msubsup>`;
    else if (sub !== undefined) node = `<msub>${node}${sub}</msub>`;
    else if (sup !== undefined) node = `<msup>${node}${sup}</msup>`;
    // 함수 이름 뒤는 조금 띄운다 (sin x, lim f)
    return atom.fn ? `<mrow>${node}<mspace width="0.17em"/></mrow>` : node;
  }

  /** 첨자: 항 하나 (그 안의 첨자는 위로 겹친다) */
  private parseScript(style: Style): string {
    // 첨자 앞 공백 기호는 건너뛴다 ("x^` 2")
    while (this.peek()?.t === "space") this.i++;
    return this.parseAtom({ ...style }).node;
  }

  private parseAtom(style: Style): Atom {
    const tok = this.peek();
    if (!tok || tok.t === "close" || tok.t === "row" || tok.t === "col" || tok.t === "sup" || tok.t === "sub") {
      return { node: "<mrow></mrow>" };
    }
    this.i++;
    switch (tok.t) {
      case "open": {
        const rows = this.parseRows(style, false);
        if (this.peek()?.t === "close") this.i++;
        return { node: rows.length === 1 && rows[0].length === 1 ? mrow(rows[0][0]) : table(rows, "center") };
      }
      case "num":
        return { node: `<mn>${esc(tok.v)}</mn>` };
      case "text":
        return { node: `<mtext>${esc(tok.v)}</mtext>` };
      case "space":
        return { node: `<mspace width="${tok.v}em"/>` };
      case "char":
        return { node: charNode(tok.v, style) };
      case "word":
        return this.parseWord(tok.v, style);
    }
  }

  private parseWord(w: string, style: Style): Atom {
    const lower = w.toLowerCase();
    if (w in CASED) return { node: mo(CASED[w]) };
    const g = greek(w);
    if (g) return { node: mi(g, style) };

    if (lower === "rm" || lower === "it" || lower === "bold") {
      // 첨자 · 장식 자리 등 항 하나를 기대하는 곳에서 만난 글꼴 바꾸기: 뒤 항에만 적용
      this.i--;
      const s = { ...style };
      this.applyStyle(s);
      return this.parseAtom(s);
    }
    if (lower in BIG_OPS) {
      const [sym, limits] = BIG_OPS[lower];
      return { node: mo(sym, ' largeop="true" movablelimits="false"'), limits };
    }
    if (FUNCTIONS.has(lower)) return { node: `<mi mathvariant="normal">${esc(lower)}</mi>`, limits: LIMIT_FUNCTIONS.has(lower), fn: true };
    if (lower in SYMBOLS) {
      const sym = SYMBOLS[lower];
      if (lower === "prime" || lower === "dprime") return { node: mo(sym, ' lspace="0" rspace="0"') };
      if (PLAIN_FENCES.has(sym)) return { node: mo(sym, ' stretchy="false"') };
      if (["∞", "∅", "ℵ", "ℏ", "ℓ", "∂", "∇", "△", "∠", "°"].includes(sym)) return { node: mi(sym, style, true) };
      return { node: mo(sym) };
    }
    if (lower in ACCENTS) {
      const [sym, over] = ACCENTS[lower];
      const arg = this.parseAtom(style).node;
      if (lower === "bar" || lower === "overline") return { node: `<mrow class="eq-overline">${arg}</mrow>` };
      if (lower === "under" || lower === "underline") return { node: `<mrow class="eq-underline">${arg}</mrow>` };
      const tag = over ? "mover" : "munder";
      return { node: `<${tag} accent="true">${arg}${mo(sym, ' stretchy="true"')}</${tag}>` };
    }
    if (lower === "sqrt" || lower === "root") {
      const first = this.parseAtom(style).node;
      if (this.isWord(this.peek(), "of")) {
        this.i++;
        const radicand = this.parseAtom(style).node;
        return { node: `<mroot>${radicand}${first}</mroot>` };
      }
      return { node: `<msqrt>${first}</msqrt>` };
    }
    if (lower === "left") return this.parseFence(style);
    if (lower === "right") {
      // 짝 없는 RIGHT: 괄호만 그린다
      return { node: this.delimiter() || "<mrow></mrow>" };
    }
    if (lower === "binom") {
      const a = this.parseAtom(style).node;
      const b = this.parseAtom(style).node;
      return { node: fraction(a, b, "choose") };
    }
    if (lower === "box") return { node: `<mrow class="eq-box">${this.parseAtom(style).node}</mrow>` };
    if (lower === "not") {
      // 다음 기호에 빗금을 긋는다 (not = → ≠)
      const next = this.parseAtom(style).node;
      const m = /^<mo[^>]*>(.*)<\/mo>$/.exec(next);
      return { node: m ? mo(negate(m[1])) : next };
    }
    if (lower === "cases") {
      const rows = this.parseTableBody(style);
      return { node: `<mrow>${mo("{", ' stretchy="true"')}${table(rows, "left")}</mrow>` };
    }
    if (lower in MATRICES) {
      const [l, r] = MATRICES[lower];
      const body = table(this.parseTableBody(style), "center");
      return { node: l ? `<mrow>${mo(l, ' stretchy="true"')}${body}${mo(r, ' stretchy="true"')}</mrow>` : body };
    }
    if (lower in PILES) return { node: table(this.parseTableBody(style), PILES[lower]) };
    if (lower === "over" || lower === "atop" || lower === "choose") {
      // 앞 항 없이 나온 분수: 분자를 비운다
      return { node: fraction("<mrow></mrow>", this.parseItem(style), lower) };
    }
    if (lower === "sup" || lower === "sub" || lower === "lsub" || lower === "lsup") return { node: "<mrow></mrow>" };
    return { node: identifier(w, style) };
  }

  /** matrix · cases · pile 의 { … } */
  private parseTableBody(style: Style): string[][][] {
    if (this.peek()?.t !== "open") return [[[this.parseAtom(style).node]]];
    this.i++;
    const rows = this.parseRows(style, false);
    if (this.peek()?.t === "close") this.i++;
    return rows;
  }

  /** LEFT ( … RIGHT ) : 안 높이만큼 늘어나는 괄호 */
  private parseFence(style: Style): Atom {
    const open = this.delimiter();
    const rows = this.parseRows(style, true);
    let close = "";
    if (this.isWord(this.peek(), "right")) {
      this.i++;
      close = this.delimiter();
    }
    const body = rows.length === 1 && rows[0].length === 1 ? rows[0][0] : [table(rows, "center")];
    return { node: `<mrow>${open}${body.join("")}${close}</mrow>` };
  }

  /** LEFT · RIGHT 뒤의 괄호 하나 */
  private delimiter(): string {
    const tok = this.peek();
    if (!tok) return "";
    let sym: string | undefined;
    if (tok.t === "open") sym = "{";
    else if (tok.t === "close") sym = "}";
    else if (tok.t === "char") sym = tok.v === "." ? "" : tok.v;
    else if (tok.t === "word") sym = SYMBOLS[tok.v.toLowerCase()];
    if (sym === undefined) return "";
    this.i++;
    if (sym === "|" && this.peek()?.t === "char" && (this.peek() as { v: string }).v === "|") {
      this.i++;
      sym = "‖";
    }
    return sym ? mo(sym, ' fence="true" stretchy="true" symmetric="true"') : "";
  }
}

const NEGATED: Record<string, string> = { "=": "≠", "∈": "∉", "⊂": "⊄", "⊃": "⊅", "≡": "≢", "<": "≮", ">": "≯", "≤": "≰", "≥": "≱", "∼": "≁", "≈": "≉" };

function negate(sym: string): string {
  const raw = sym.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  return NEGATED[raw] ?? `${raw}̸`;
}

function fraction(num: string, den: string, kind: string): string {
  if (kind === "atop") return `<mfrac linethickness="0">${num}${den}</mfrac>`;
  if (kind === "choose") {
    return `<mrow>${mo("(", ' stretchy="true"')}<mfrac linethickness="0">${num}${den}</mfrac>${mo(")", ' stretchy="true"')}</mrow>`;
  }
  return `<mfrac>${num}${den}</mfrac>`;
}

function table(rows: string[][][], align: string): string {
  const cellStyle = align === "center" ? "" : ` style="text-align:${align}"`;
  const trs = rows.map((r) => `<mtr>${r.map((c) => `<mtd${cellStyle}>${c.join("")}</mtd>`).join("")}</mtr>`);
  return `<mtable>${trs.join("")}</mtable>`;
}

/** 한컴 수식 스크립트 → <math> 요소 문자열 */
export function hwpEquationToMathML(script: string): string {
  let body: string;
  try {
    body = new Parser(tokenize(script)).parseRoot();
  } catch {
    body = `<mtext>${esc(script)}</mtext>`;
  }
  return `<math displaystyle="true">${body}</math>`;
}
