/**
 * Excel 수식 글 → 토큰 → 식 나무.
 * 참조(A1 · $A$1 · A1:B3 · A:A · 1:3 · 시트!A1 · '시트 이름'!A1) · 함수 · 연산자(: ^ * / + - & = <> < > <= >= %) ·
 * 배열 상수({1,2;3,4}) · 이름(정의된 이름)을 읽는다.
 */

export type Tok =
  | { k: "num"; v: number; s: number; e: number }
  | { k: "str"; v: string; s: number; e: number }
  | { k: "bool"; v: boolean; s: number; e: number }
  | { k: "err"; v: string; s: number; e: number }
  /** 참조 하나 (시트 붙음, 범위 한쪽): A1 · $A$1 · A · 1 (열만 · 행만은 범위에서만) */
  | { k: "ref"; sheet?: string; col?: number; row?: number; absC: boolean; absR: boolean; s: number; e: number }
  | { k: "name"; v: string; s: number; e: number }
  /** 표 구조적 참조: 표1[열] · [@열] (표 이름이 없으면 수식이 놓인 표) */
  | { k: "struct"; table?: string; spec: string; s: number; e: number }
  | { k: "func"; v: string; s: number; e: number }
  | { k: "op"; v: string; s: number; e: number }
  | { k: "("; s: number; e: number }
  | { k: ")"; s: number; e: number }
  | { k: ","; s: number; e: number }
  | { k: "{"; s: number; e: number }
  | { k: "}"; s: number; e: number }
  | { k: ";"; s: number; e: number };

export type RefTok = Extract<Tok, { k: "ref" }>;

export type Node =
  | { k: "num"; v: number }
  | { k: "str"; v: string }
  | { k: "bool"; v: boolean }
  | { k: "err"; v: string }
  | { k: "ref"; ref: RefTok }
  | { k: "range"; a: RefTok; b: RefTok }
  | { k: "name"; v: string }
  | { k: "struct"; table?: string; spec: string }
  | { k: "call"; name: string; args: Node[] }
  | { k: "unary"; op: string; x: Node }
  | { k: "pct"; x: Node }
  | { k: "bin"; op: string; a: Node; b: Node }
  | { k: "array"; rows: Node[][] }
  | { k: "missing" };

const ERRORS = ["#NULL!", "#DIV/0!", "#VALUE!", "#REF!", "#NAME?", "#NUM!", "#N/A", "#GETTING_DATA", "#SPILL!", "#CALC!"];

/** "AB" → 27 (0부터 26) */
export function colIndex(letters: string): number {
  let n = 0;
  for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

export function colLetters(col: number): string {
  let s = "";
  for (let n = col + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

/** 시트 이름을 수식에 쓸 때 (빈칸 · 기호가 있으면 따옴표) */
export function quoteSheet(name: string): string {
  return /^[A-Za-z_À-￿][\w.À-￿]*$/.test(name) && !/^[A-Za-z]{1,3}\d+$/.test(name) ? name : `'${name.replace(/'/g, "''")}'`;
}

const CELL = /^(\$?)([A-Za-z]{1,3})(\$?)(\d{1,7})(?![\w(])/;
const COLUMN = /^(\$?)([A-Za-z]{1,3})(?=:)/;
const ROW = /^(\$?)(\d{1,7})(?=:)/;

/** src[i]가 "["일 때 짝 맞는 "]" 다음 자리 ('는 다음 글자를 막는다) */
function bracketEnd(src: string, i: number): number {
  let depth = 0;
  for (let j = i; j < src.length; j++) {
    if (src[j] === "'") {
      j++;
      continue;
    }
    if (src[j] === "[") depth++;
    else if (src[j] === "]") {
      depth--;
      if (depth === 0) return j + 1;
    }
  }
  return src.length;
}

export function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  const prevAllowsOperand = () => {
    const p = out[out.length - 1];
    return !p || p.k === "op" || p.k === "(" || p.k === "," || p.k === "{" || p.k === ";";
  };
  while (i < src.length) {
    const ch = src[i];
    if (ch === " " || ch === "\n" || ch === "\r" || ch === "\t") {
      i++;
      continue;
    }
    const start = i;
    // 표 이름 없는 구조적 참조 ([@열] · [열])
    if (ch === "[") {
      const end = bracketEnd(src, i);
      out.push({ k: "struct", spec: src.slice(i, end), s: start, e: end });
      i = end;
      continue;
    }
    if (ch === '"') {
      let v = "";
      i++;
      while (i < src.length) {
        if (src[i] === '"') {
          if (src[i + 1] === '"') {
            v += '"';
            i += 2;
            continue;
          }
          i++;
          break;
        }
        v += src[i++];
      }
      out.push({ k: "str", v, s: start, e: i });
      continue;
    }
    if (ch === "#") {
      const err = ERRORS.find((e) => src.startsWith(e, i)) ?? src.slice(i).match(/^#[A-Z/0!?]+/i)?.[0] ?? "#";
      i += err.length;
      out.push(err === "#REF!" && src[i] === "!" ? { k: "err", v: err, s: start, e: i } : { k: "err", v: err, s: start, e: i });
      continue;
    }
    // 시트 이름이 붙은 참조
    let sheet: string | undefined;
    if (ch === "'") {
      let j = i + 1;
      let name = "";
      while (j < src.length) {
        if (src[j] === "'") {
          if (src[j + 1] === "'") {
            name += "'";
            j += 2;
            continue;
          }
          break;
        }
        name += src[j++];
      }
      if (src[j + 1] === "!") {
        sheet = name;
        i = j + 2;
      }
    } else {
      const m = /^([^\s!:,()+\-*/^&=<>"'{};%]+)!/.exec(src.slice(i));
      if (m && !/^\d+(\.\d*)?$/.test(m[1])) {
        sheet = m[1];
        i += m[0].length;
      }
    }
    const rest = src.slice(i);
    if (sheet !== undefined || /^[$A-Za-z0-9]/.test(rest)) {
      const cell = CELL.exec(rest);
      if (cell && Number(cell[4]) >= 1 && colIndex(cell[2]) <= 16383) {
        out.push({ k: "ref", sheet, col: colIndex(cell[2]), row: Number(cell[4]) - 1, absC: !!cell[1], absR: !!cell[3], s: start, e: i + cell[0].length });
        i += cell[0].length;
        continue;
      }
      // 열만(A:C) · 행만(1:3): 범위의 한쪽
      const col = COLUMN.exec(rest);
      const nextIsColumn = col && /^:\$?[A-Za-z]{1,3}(?![\w(\d])/.test(rest.slice(col[0].length));
      const prev = out[out.length - 1];
      const afterColon = prev?.k === "op" && prev.v === ":" && out[out.length - 2]?.k === "ref" && (out[out.length - 2] as RefTok).row === undefined;
      const colOnly = /^(\$?)([A-Za-z]{1,3})(?![\w(\d!])/.exec(rest);
      if ((col && nextIsColumn) || (afterColon && colOnly)) {
        const m = (col && nextIsColumn ? col : colOnly)!;
        out.push({ k: "ref", sheet, col: colIndex(m[2]), absC: !!m[1], absR: false, s: start, e: i + m[0].length });
        i += m[0].length;
        continue;
      }
      const row = ROW.exec(rest);
      const nextIsRow = row && /^:\$?\d/.test(rest.slice(row[0].length));
      const rowAfter = prev?.k === "op" && prev.v === ":" && out[out.length - 2]?.k === "ref" && (out[out.length - 2] as RefTok).col === undefined;
      const rowOnly = /^(\$?)(\d{1,7})(?![\d.])/.exec(rest);
      if ((row && nextIsRow && (sheet !== undefined || prevAllowsOperand())) || (rowAfter && rowOnly)) {
        const m = (row && nextIsRow ? row : rowOnly)!;
        out.push({ k: "ref", sheet, row: Number(m[2]) - 1, absC: false, absR: !!m[1], s: start, e: i + m[0].length });
        i += m[0].length;
        continue;
      }
      if (sheet !== undefined) {
        // 시트!#REF! 등
        out.push({ k: "err", v: "#REF!", s: start, e: i });
        continue;
      }
    }
    const num = /^(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?/.exec(rest);
    if (num) {
      out.push({ k: "num", v: Number(num[0]), s: start, e: i + num[0].length });
      i += num[0].length;
      continue;
    }
    const word = /^[A-Za-z_\\À-￿][\w.À-￿]*/.exec(rest);
    if (word) {
      const w = word[0];
      i += w.length;
      if (src[i] === "[") {
        const end = bracketEnd(src, i);
        out.push({ k: "struct", table: w, spec: src.slice(i, end), s: start, e: end });
        i = end;
        continue;
      }
      if (src[i] === "(") out.push({ k: "func", v: w.toUpperCase().replace(/^_XLFN\./, "").replace(/^_XLWS\./, ""), s: start, e: i });
      else if (/^(TRUE|FALSE)$/i.test(w)) out.push({ k: "bool", v: w.toUpperCase() === "TRUE", s: start, e: i });
      else out.push({ k: "name", v: w, s: start, e: i });
      continue;
    }
    const two = rest.slice(0, 2);
    if (two === "<>" || two === "<=" || two === ">=") {
      out.push({ k: "op", v: two, s: start, e: i + 2 });
      i += 2;
      continue;
    }
    if ("+-*/^&=<>:%".includes(ch)) {
      out.push({ k: "op", v: ch, s: start, e: i + 1 });
      i++;
      continue;
    }
    if ("(),{};".includes(ch)) {
      out.push({ k: ch as "(", s: start, e: i + 1 });
      i++;
      continue;
    }
    // 모르는 글자는 건너뛴다
    i++;
  }
  return out;
}

const BINARY: Record<string, number> = { "=": 1, "<>": 1, "<": 1, ">": 1, "<=": 1, ">=": 1, "&": 2, "+": 3, "-": 3, "*": 4, "/": 4, "^": 5 };

export class ParseError extends Error {}

export function parse(src: string): Node {
  const toks = tokenize(src.startsWith("=") ? src.slice(1) : src);
  let p = 0;
  const peek = () => toks[p];
  const next = () => toks[p++];

  const primary = (): Node => {
    const t = next();
    if (!t) throw new ParseError("식이 끝났습니다");
    switch (t.k) {
      case "num":
        return { k: "num", v: t.v };
      case "str":
        return { k: "str", v: t.v };
      case "bool":
        return { k: "bool", v: t.v };
      case "err":
        return { k: "err", v: t.v };
      case "ref": {
        const after = peek();
        if (after?.k === "op" && after.v === ":" && toks[p + 1]?.k === "ref") {
          p++;
          const b = next() as RefTok;
          return { k: "range", a: t, b: { ...b, sheet: b.sheet ?? t.sheet } };
        }
        if (t.col === undefined || t.row === undefined) throw new ParseError("범위가 아닙니다");
        return { k: "ref", ref: t };
      }
      case "name":
        return { k: "name", v: t.v };
      case "struct":
        return { k: "struct", table: t.table, spec: t.spec };
      case "func": {
        if (next()?.k !== "(") throw new ParseError("( 가 필요합니다");
        const args: Node[] = [];
        if (peek()?.k === ")") {
          p++;
          return { k: "call", name: t.v, args };
        }
        for (;;) {
          if (peek()?.k === "," || peek()?.k === ")") args.push({ k: "missing" });
          else args.push(expr(0));
          const sep = next();
          if (sep?.k === ")") break;
          if (sep?.k !== ",") throw new ParseError(", 나 ) 가 필요합니다");
          if (peek()?.k === ")") {
            args.push({ k: "missing" });
            p++;
            break;
          }
        }
        return { k: "call", name: t.v, args };
      }
      case "(": {
        const inner = expr(0);
        if (next()?.k !== ")") throw new ParseError(") 가 필요합니다");
        return inner;
      }
      case "{": {
        const rows: Node[][] = [[]];
        for (;;) {
          rows[rows.length - 1].push(expr(0));
          const sep = next();
          if (sep?.k === "}") break;
          if (sep?.k === ";") rows.push([]);
          else if (sep?.k !== ",") throw new ParseError("배열이 이상합니다");
        }
        return { k: "array", rows };
      }
      case "op":
        if (t.v === "-" || t.v === "+") {
          // Excel은 부호를 거듭제곱보다 먼저: -2^2 = 4
          const x = primary();
          return t.v === "-" ? { k: "unary", op: "-", x } : x;
        }
        throw new ParseError(`뜻밖의 ${t.v}`);
      default:
        throw new ParseError("식이 이상합니다");
    }
  };

  const expr = (min: number): Node => {
    let left = primary();
    for (;;) {
      const t = peek();
      if (!t || t.k !== "op") break;
      if (t.v === "%") {
        p++;
        left = { k: "pct", x: left };
        continue;
      }
      const prec = BINARY[t.v];
      if (prec === undefined || prec < min) break;
      p++;
      // 모두 왼쪽 결합 (Excel은 ^ 도 왼쪽부터)
      const right = expr(prec + 1);
      left = { k: "bin", op: t.v, a: left, b: right };
    }
    return left;
  };

  const node = expr(0);
  if (p < toks.length) throw new ParseError("식 뒤에 남은 글이 있습니다");
  return node;
}
