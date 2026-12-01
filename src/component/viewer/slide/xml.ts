/** 작은 XML DOM: 읽은 그대로(이름 · 속성 순서 · 공백) 다시 쓴다. 이름은 접두어 포함 ("p:sp"). */

export interface XNode {
  name: string;
  attrs: Record<string, string>;
  children: (XNode | string)[];
}

export interface XDoc {
  /** <?xml …?> 머리 (없으면 빈 글자) */
  decl: string;
  root: XNode;
}

const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function decode(s: string): string {
  if (!s.includes("&")) return s;
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (m, e: string) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : m;
    }
    return ENT[e] ?? m;
  });
}

// XML 1.0 에 못 쓰는 문자 (붙여 넣은 \v 등 제어 문자 · U+FFFE · U+FFFF) 는 뺀다
export const escText = (s: string) => s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const escAttr = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;").replace(/\r/g, "&#13;").replace(/\n/g, "&#10;").replace(/\t/g, "&#9;");

export function parseXml(text: string): XDoc {
  let i = 0;
  const n = text.length;
  if (text.charCodeAt(0) === 0xfeff) i = 1;
  let decl = "";
  const stack: XNode[] = [];
  let root: XNode | null = null;
  const top = () => stack[stack.length - 1];
  while (i < n) {
    const lt = text.indexOf("<", i);
    if (lt < 0) break;
    if (lt > i && stack.length) top().children.push(decode(text.slice(i, lt)));
    if (text.startsWith("<?", lt)) {
      const end = text.indexOf("?>", lt);
      if (!root && !decl) decl = text.slice(lt, end + 2);
      i = end + 2;
    } else if (text.startsWith("<!--", lt)) {
      i = text.indexOf("-->", lt) + 3;
    } else if (text.startsWith("<![CDATA[", lt)) {
      const end = text.indexOf("]]>", lt);
      if (stack.length) top().children.push(text.slice(lt + 9, end));
      i = end + 3;
    } else if (text.startsWith("<!", lt)) {
      i = text.indexOf(">", lt) + 1;
    } else if (text[lt + 1] === "/") {
      i = text.indexOf(">", lt) + 1;
      stack.pop();
    } else {
      // 여는 태그
      let j = lt + 1;
      while (j < n && !/[\s/>]/.test(text[j])) j++;
      const node: XNode = { name: text.slice(lt + 1, j), attrs: {}, children: [] };
      // 속성
      for (;;) {
        while (j < n && /\s/.test(text[j])) j++;
        if (text[j] === "/" || text[j] === ">") break;
        let k = j;
        while (k < n && text[k] !== "=" && !/[\s/>]/.test(text[k])) k++;
        const key = text.slice(j, k);
        while (k < n && /\s/.test(text[k])) k++;
        if (text[k] !== "=") {
          node.attrs[key] = "";
          j = k;
          continue;
        }
        k++;
        while (k < n && /\s/.test(text[k])) k++;
        const q = text[k];
        const end = text.indexOf(q, k + 1);
        node.attrs[key] = decode(text.slice(k + 1, end));
        j = end + 1;
      }
      const self = text[j] === "/";
      i = text.indexOf(">", j) + 1;
      if (stack.length) top().children.push(node);
      else if (!root) root = node;
      if (!self) stack.push(node);
    }
  }
  if (!root) throw new Error("XML 이 비어 있습니다.");
  return { decl, root };
}

function write(node: XNode, out: string[]) {
  out.push("<", node.name);
  for (const [k, v] of Object.entries(node.attrs)) out.push(" ", k, '="', escAttr(v), '"');
  if (!node.children.length) {
    out.push("/>");
    return;
  }
  out.push(">");
  for (const c of node.children) {
    if (typeof c === "string") out.push(escText(c));
    else write(c, out);
  }
  out.push("</", node.name, ">");
}

export function serializeXml(doc: XDoc): string {
  const out: string[] = [];
  if (doc.decl) out.push(doc.decl, "\r\n");
  write(doc.root, out);
  return out.join("");
}

// ───── 찾기 · 만들기 ─────

export const isNode = (c: XNode | string | undefined): c is XNode => typeof c === "object" && c !== null;

export function kids(n: XNode | undefined, name?: string): XNode[] {
  if (!n) return [];
  return n.children.filter((c): c is XNode => isNode(c) && (!name || c.name === name));
}

export function kid(n: XNode | undefined, name: string): XNode | undefined {
  return n?.children.find((c): c is XNode => isNode(c) && c.name === name);
}

/** 경로로 (예: "p:cSld/p:spTree") */
export function path(n: XNode | undefined, p: string): XNode | undefined {
  let cur = n;
  for (const part of p.split("/")) cur = kid(cur, part);
  return cur;
}

/** 아래 어디든 첫 노드 */
export function find(n: XNode | undefined, name: string): XNode | undefined {
  if (!n) return undefined;
  for (const c of n.children) {
    if (!isNode(c)) continue;
    if (c.name === name) return c;
    const r = find(c, name);
    if (r) return r;
  }
  return undefined;
}

export function findAll(n: XNode | undefined, name: string, out: XNode[] = []): XNode[] {
  if (!n) return out;
  for (const c of n.children) {
    if (!isNode(c)) continue;
    if (c.name === name) out.push(c);
    findAll(c, name, out);
  }
  return out;
}

/** 노드 안의 글자 (자식 글자 모두) */
export function textOf(n: XNode | undefined): string {
  if (!n) return "";
  return n.children.map((c) => (typeof c === "string" ? c : textOf(c))).join("");
}

export function el(name: string, attrs: Record<string, string | number | undefined> = {}, children: (XNode | string)[] = []): XNode {
  const a: Record<string, string> = {};
  for (const [k, v] of Object.entries(attrs)) if (v !== undefined) a[k] = String(v);
  return { name, attrs: a, children };
}

/** 자식을 찾고 없으면 만든다. order: 스키마 순서 (이 이름들보다 앞에 넣는다) */
export function ensure(n: XNode, name: string, before: string[] = []): XNode {
  const found = kid(n, name);
  if (found) return found;
  const node = el(name);
  const at = n.children.findIndex((c) => isNode(c) && before.includes(c.name));
  if (at < 0) n.children.push(node);
  else n.children.splice(at, 0, node);
  return node;
}

export function removeKids(n: XNode, name: string) {
  n.children = n.children.filter((c) => !(isNode(c) && c.name === name));
}

export function clone<T extends XNode | XDoc>(n: T): T {
  return JSON.parse(JSON.stringify(n)) as T;
}
