/** 삽입 › 수식: 한글 수식 문법으로 쓰고 MathML 로 미리 보기, 저장은 Office Math (OMML) */
import { useMemo, useState } from "react";
import { hwpEquationToMathML } from "../../../lib/hwpEquation";
import { Dialog } from "./DataDialogs";

const NARY = new Set(["∑", "∏", "∐", "∫", "∬", "∭", "∮", "⋃", "⋂", "⋁", "⋀"]);
const OPEN = "([{|⌊⌈⟨‖";
const CLOSE = ")]}|⌋⌉⟩‖";
const ACCENTS = new Set(["^", "ˆ", "¯", "‾", "→", "⃗", "˙", "¨", "~", "˜", "ˇ", "˘", "´", "`"]);

/** 작은 XML 나무 (MathML 만 읽는다: 브라우저 밖 테스트에서도 돌게) */
interface El {
  localName: string;
  attrs: Record<string, string>;
  children: El[];
  textContent: string;
  getAttribute(name: string): string | null;
}

const unesc = (t: string) => t.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16))).replace(/&amp;/g, "&");

function parseXml(src: string): El {
  const root: El = mk("root", {});
  const stack: El[] = [root];
  const re = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<\/([\w:.-]+)\s*>|<([\w:.-]+)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    const top = stack[stack.length - 1];
    if (m[1]) {
      if (stack.length > 1) stack.pop();
    } else if (m[2]) {
      const attrs: Record<string, string> = {};
      for (const a of m[3].matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attrs[a[1].replace(/^.*:/, "")] = unesc(a[2] ?? a[3] ?? "");
      const el = mk(m[2].replace(/^.*:/, ""), attrs);
      top.children.push(el);
      if (!m[4]) stack.push(el);
    } else if (m[5]) {
      const t = unesc(m[5]);
      for (const e of stack) e.textContent += t;
    }
  }
  return root.children[0] ?? root;
}

function mk(name: string, attrs: Record<string, string>): El {
  return { localName: name, attrs, children: [], textContent: "", getAttribute: (n: string) => attrs[n] ?? null };
}

const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const run = (text: string, italic: boolean, plain = false) =>
  `<m:r>${plain ? "<m:rPr><m:nor/></m:rPr>" : ""}<a:rPr lang="ko-KR" altLang="en-US" i="${italic ? 1 : 0}"><a:latin typeface="Cambria Math" panose="02040503050406030204" pitchFamily="18" charset="0"/></a:rPr><m:t>${esc(text)}</m:t></m:r>`;

function textOf(el: El): string {
  return (el.textContent ?? "").trim();
}

/** MathML 요소 하나 → OMML */
function node(el: El): string {
  const kids = [...el.children];
  const tag = el.localName;
  switch (tag) {
    case "math":
    case "mrow":
    case "mstyle":
    case "mpadded":
    case "semantics":
    case "mphantom":
      return row(kids);
    case "mi": {
      const t = textOf(el);
      return run(t, t.length === 1 && el.getAttribute("mathvariant") !== "normal");
    }
    case "mn":
      return run(textOf(el), false);
    case "mo":
      return run(textOf(el), false);
    case "mtext":
      return run(textOf(el), false, true);
    case "mspace":
      return "";
    case "mfrac": {
      const noBar = el.getAttribute("linethickness") === "0";
      return `<m:f>${noBar ? '<m:fPr><m:type m:val="noBar"/></m:fPr>' : ""}<m:num>${node(kids[0])}</m:num><m:den>${node(kids[1])}</m:den></m:f>`;
    }
    case "msqrt":
      return `<m:rad><m:radPr><m:degHide m:val="1"/></m:radPr><m:deg/><m:e>${row(kids)}</m:e></m:rad>`;
    case "mroot":
      return `<m:rad><m:deg>${node(kids[1])}</m:deg><m:e>${node(kids[0])}</m:e></m:rad>`;
    case "msup":
      return `<m:sSup><m:e>${node(kids[0])}</m:e><m:sup>${node(kids[1])}</m:sup></m:sSup>`;
    case "msub":
      return `<m:sSub><m:e>${node(kids[0])}</m:e><m:sub>${node(kids[1])}</m:sub></m:sSub>`;
    case "msubsup":
      return `<m:sSubSup><m:e>${node(kids[0])}</m:e><m:sub>${node(kids[1])}</m:sub><m:sup>${node(kids[2])}</m:sup></m:sSubSup>`;
    case "mmultiscripts": {
      const pre = kids.findIndex((k) => k.localName === "mprescripts");
      if (pre > 0) return `<m:sPre><m:sub>${node(kids[pre + 1])}</m:sub><m:sup>${node(kids[pre + 2])}</m:sup><m:e>${node(kids[0])}</m:e></m:sPre>`;
      return row(kids);
    }
    case "munder": {
      const base = textOf(kids[0]);
      if (kids[0].localName === "mo" && NARY.has(base)) return nary(base, kids[1], null, "");
      return `<m:limLow><m:e>${node(kids[0])}</m:e><m:lim>${node(kids[1])}</m:lim></m:limLow>`;
    }
    case "mover": {
      const over = textOf(kids[1]);
      if (kids[1].localName === "mo" && ACCENTS.has(over)) return `<m:acc><m:accPr><m:chr m:val="${esc(over)}"/></m:accPr><m:e>${node(kids[0])}</m:e></m:acc>`;
      return `<m:limUpp><m:e>${node(kids[0])}</m:e><m:lim>${node(kids[1])}</m:lim></m:limUpp>`;
    }
    case "munderover": {
      const base = textOf(kids[0]);
      if (kids[0].localName === "mo" && NARY.has(base)) return nary(base, kids[1], kids[2], "");
      return `<m:limUpp><m:e><m:limLow><m:e>${node(kids[0])}</m:e><m:lim>${node(kids[1])}</m:lim></m:limLow></m:e><m:lim>${node(kids[2])}</m:lim></m:limUpp>`;
    }
    case "mtable":
      return `<m:m>${kids.map((tr) => `<m:mr>${[...tr.children].map((td) => `<m:e>${row([...td.children])}</m:e>`).join("")}</m:mr>`).join("")}</m:m>`;
    case "mfenced": {
      const open = el.getAttribute("open") ?? "(";
      const close = el.getAttribute("close") ?? ")";
      return delim(open, close, row(kids));
    }
    default:
      return row(kids);
  }
}

function nary(chr: string, sub: El | null, sup: El | null, body: string): string {
  const pr = `<m:naryPr><m:chr m:val="${esc(chr)}"/><m:limLoc m:val="${/∫|∮|∬|∭/.test(chr) ? "subSup" : "undOvr"}"/>${sub ? "" : '<m:subHide m:val="1"/>'}${sup ? "" : '<m:supHide m:val="1"/>'}</m:naryPr>`;
  return `<m:nary>${pr}<m:sub>${sub ? node(sub) : ""}</m:sub><m:sup>${sup ? node(sup) : ""}</m:sup><m:e>${body}</m:e></m:nary>`;
}

function delim(open: string, close: string, body: string): string {
  return `<m:d><m:dPr><m:begChr m:val="${esc(open)}"/><m:endChr m:val="${esc(close)}"/></m:dPr><m:e>${body}</m:e></m:d>`;
}

/** 줄 (형제들): 큰 연산자는 뒤 항을 몸으로, 여는 · 닫는 괄호 쌍은 m:d 로 */
function row(kids: El[]): string {
  let out = "";
  for (let i = 0; i < kids.length; i++) {
    const k = kids[i];
    // 큰 연산자 (∑ 등): munderover/msubsup 의 바탕이 연산자
    const base = (k.localName === "munderover" || k.localName === "msubsup" || k.localName === "munder" || k.localName === "msub") && k.children[0]?.localName === "mo" ? textOf(k.children[0]) : k.localName === "mo" ? textOf(k) : "";
    if (base && NARY.has(base)) {
      const sub = k.localName === "mo" ? null : (k.children[1] ?? null);
      const sup = k.localName === "munderover" || k.localName === "msubsup" ? (k.children[2] ?? null) : null;
      const body = i + 1 < kids.length ? node(kids[++i]) : "";
      out += nary(base, sub, sup, body);
      continue;
    }
    // 괄호 쌍
    if (k.localName === "mo" && OPEN.includes(textOf(k)) && textOf(k)) {
      const open = textOf(k);
      const want = CLOSE[OPEN.indexOf(open)];
      let depth = 0;
      let j = i + 1;
      for (; j < kids.length; j++) {
        const t = kids[j].localName === "mo" ? textOf(kids[j]) : "";
        if (t === open && open !== "|") depth++;
        else if (t === want) {
          if (depth === 0) break;
          depth--;
        }
      }
      if (j < kids.length) {
        out += delim(open, want, row(kids.slice(i + 1, j)));
        i = j;
        continue;
      }
    }
    out += node(k);
  }
  return out;
}

/** MathML 글 → OMML (m:oMathPara) */
export function mathmlToOmml(mathml: string): string {
  const root = parseXml(mathml);
  return `<m:oMathPara xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><m:oMathParaPr><m:jc m:val="centerGroup"/></m:oMathParaPr><m:oMath>${node(root)}</m:oMath></m:oMathPara>`;
}

const TEMPLATES: { group: string; items: [string, string][] }[] = [
  { group: "분수 · 근호", items: [["a over b", "분수"], ["sqrt {x}", "제곱근"], ["root {n} of {x}", "거듭제곱근"]] },
  { group: "첨자", items: [["x^{2}", "위 첨자"], ["x_{i}", "아래 첨자"], ["x_{i}^{2}", "위아래 첨자"]] },
  { group: "큰 연산자", items: [["sum _{i=1} ^{n} {a_i}", "합"], ["int _{a} ^{b} {f(x)dx}", "적분"], ["prod _{i=1} ^{n} {x_i}", "곱"], ["lim _{x -> 0} {f(x)}", "극한"]] },
  { group: "괄호 · 행렬", items: [["LEFT ( a RIGHT )", "괄호"], ["matrix {a & b # c & d}", "행렬"], ["cases {x & x>=0 # -x & x<0}", "경우"]] },
  { group: "기호", items: [["alpha", "α"], ["beta", "β"], ["pi", "π"], ["theta", "θ"], ["inf", "∞"], ["+-", "±"], ["times", "×"], ["div", "÷"], ["<=", "≤"], [">=", "≥"], ["!=", "≠"], ["approx", "≈"], ["->", "→"], ["therefore", "∴"]] },
  { group: "자주 쓰는 수식", items: [["x = {-b +- sqrt {b^2 - 4ac}} over {2a}", "근의 공식"], ["a^2 + b^2 = c^2", "피타고라스"], ["e^{i pi} + 1 = 0", "오일러"], ["(x + a)^n = sum _{k=0} ^{n} {LEFT ( matrix{n#k} RIGHT ) x^k a^{n-k}}", "이항 정리"]] },
];

/** 수식 편집기 */
export function EquationDialog({ initial, onApply, onClose }: { initial?: string; onApply: (eq: { script: string; mathml: string; omml: string }) => void; onClose: () => void }) {
  const [script, setScript] = useState(initial ?? "");
  const mathml = useMemo(() => {
    try {
      return script.trim() ? hwpEquationToMathML(script) : "";
    } catch {
      return "";
    }
  }, [script]);
  return (
    <Dialog title="수식" className="sheet-equation" onClose={onClose} okDisabled={!mathml} onOk={() => mathml && onApply({ script, mathml, omml: mathmlToOmml(mathml) })} okLabel="삽입">
      <div className="sheet-equation__body">
        <div className="sheet-equation__tools">
          {TEMPLATES.map((g) => (
            <div key={g.group}>
              <span className="sheet-dialog__hint">{g.group}</span>
              <div className="sheet-equation__row">
                {g.items.map(([code, label]) => (
                  <button key={code} title={code} onClick={() => setScript((s) => (s ? `${s} ${code}` : code))}>
                    {label}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
        <label className="sheet-equation__input">
          수식 (한글 수식 문법: a over b, sqrt x, x^2, sum, int …)
          <textarea rows={3} value={script} autoFocus onChange={(e) => setScript(e.target.value)} spellCheck={false} />
        </label>
        <div className="sheet-equation__preview" aria-label="미리 보기" dangerouslySetInnerHTML={{ __html: mathml || '<span class="sheet-dialog__hint">수식을 입력하면 여기에 보입니다.</span>' }} />
      </div>
    </Dialog>
  );
}
