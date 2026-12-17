//! 본 제품은 한글과컴퓨터의 글 문서 파일(.hwp) 공개 문서를 참고하여 개발하였습니다.
//!
//! 수식 바꾸기: 한컴 수식 스크립트 ↔ Word 수식(OMML).
//!
//! 한컴 스크립트는 화면 쪽 해석기(src/lib/hwpEquation.ts)와 같은 문법으로 읽고, Word 수식은 읽을 때 만들어 둔
//! MathML(omml.rs의 출력)에서 읽는다. 둘 다 같은 수식 나무(Node)로 만든 뒤 받는 쪽 문법으로 쓴다.

use super::{escape, escape_attr};
use crate::model::Equation;
use roxmltree::Document;

#[derive(Debug, Clone, PartialEq)]
enum Node {
    Row(Vec<Node>),
    /// 변수 이름 등 글자 (바로 세움 · 굵게)
    Id { text: String, upright: bool, bold: bool },
    Num(String),
    Text(String),
    Op(String),
    /// 띄움 (글자 크기 대비)
    Space(f32),
    Frac { num: Box<Node>, den: Box<Node>, kind: Frac },
    Script { base: Box<Node>, sub: Option<Box<Node>>, sup: Option<Box<Node>> },
    Pre { base: Box<Node>, sub: Option<Box<Node>>, sup: Option<Box<Node>> },
    /// 큰 연산자 ∑ ∫: limits면 첨자를 위아래에
    Big { op: String, limits: bool, sub: Option<Box<Node>>, sup: Option<Box<Node>>, body: Box<Node> },
    /// 함수 이름과 그 인수
    Func { name: Box<Node>, arg: Box<Node> },
    /// 위 · 아래에 다는 것 (lim 아래의 x→0 등)
    Limit { base: Box<Node>, under: Option<Box<Node>>, over: Option<Box<Node>> },
    Root { degree: Option<Box<Node>>, body: Box<Node> },
    Fence { open: String, close: String, body: Box<Node> },
    Accent { mark: String, over: bool, base: Box<Node> },
    Line { over: bool, base: Box<Node> },
    Boxed(Box<Node>),
    Table { rows: Vec<Vec<Node>>, align: Side },
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Frac {
    Bar,
    NoBar,
    /// a/b 처럼 옆으로
    Flat,
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Side {
    Left,
    Center,
    Right,
}

// ───────── 명령어 표 (hwpEquation.ts와 같다) ─────────

const GREEK: &[(&str, &str, &str)] = &[
    ("alpha", "α", "Α"),
    ("beta", "β", "Β"),
    ("gamma", "γ", "Γ"),
    ("delta", "δ", "Δ"),
    ("epsilon", "ε", "Ε"),
    ("zeta", "ζ", "Ζ"),
    ("eta", "η", "Η"),
    ("theta", "θ", "Θ"),
    ("iota", "ι", "Ι"),
    ("kappa", "κ", "Κ"),
    ("lambda", "λ", "Λ"),
    ("mu", "μ", "Μ"),
    ("nu", "ν", "Ν"),
    ("xi", "ξ", "Ξ"),
    ("omicron", "ο", "Ο"),
    ("pi", "π", "Π"),
    ("rho", "ρ", "Ρ"),
    ("sigma", "σ", "Σ"),
    ("tau", "τ", "Τ"),
    ("upsilon", "υ", "Υ"),
    ("phi", "φ", "Φ"),
    ("chi", "χ", "Χ"),
    ("psi", "ψ", "Ψ"),
    ("omega", "ω", "Ω"),
    ("vartheta", "ϑ", "ϑ"),
    ("varphi", "ϕ", "ϕ"),
    ("varepsilon", "ϵ", "ϵ"),
    ("varpi", "ϖ", "ϖ"),
    ("varsigma", "ς", "ς"),
];

const CASED: &[(&str, &str)] = &[
    ("larrow", "←"),
    ("rarrow", "→"),
    ("uparrow", "↑"),
    ("downarrow", "↓"),
    ("lrarrow", "↔"),
    ("udarrow", "↕"),
    ("LARROW", "⇐"),
    ("RARROW", "⇒"),
    ("UPARROW", "⇑"),
    ("DOWNARROW", "⇓"),
    ("LRARROW", "⇔"),
    ("UDARROW", "⇕"),
];

/// 같은 기호가 여럿이면 앞의 것을 쓸 때 쓴다
const SYMBOLS: &[(&str, &str)] = &[
    ("times", "×"),
    ("div", "÷"),
    ("plusminus", "±"),
    ("minusplus", "∓"),
    ("cdot", "·"),
    ("cdots", "⋯"),
    ("ldots", "…"),
    ("vdots", "⋮"),
    ("ddots", "⋱"),
    ("le", "≤"),
    ("leq", "≤"),
    ("ge", "≥"),
    ("geq", "≥"),
    ("ne", "≠"),
    ("neq", "≠"),
    ("ll", "≪"),
    ("gg", "≫"),
    ("approx", "≈"),
    ("sim", "∼"),
    ("simeq", "≃"),
    ("cong", "≅"),
    ("equiv", "≡"),
    ("propto", "∝"),
    ("doteq", "≐"),
    ("in", "∈"),
    ("notin", "∉"),
    ("owns", "∋"),
    ("ni", "∋"),
    ("subset", "⊂"),
    ("supset", "⊃"),
    ("subseteq", "⊆"),
    ("supseteq", "⊇"),
    ("nsubset", "⊄"),
    ("nsupset", "⊅"),
    ("cap", "∩"),
    ("cup", "∪"),
    ("smallinter", "∩"),
    ("smallunion", "∪"),
    ("sqcap", "⊓"),
    ("sqcup", "⊔"),
    ("uplus", "⊎"),
    ("emptyset", "∅"),
    ("forall", "∀"),
    ("exist", "∃"),
    ("exists", "∃"),
    ("partial", "∂"),
    ("nabla", "∇"),
    ("inf", "∞"),
    ("infinity", "∞"),
    ("angle", "∠"),
    ("measuredangle", "∡"),
    ("triangle", "△"),
    ("therefore", "∴"),
    ("because", "∵"),
    ("bot", "⊥"),
    ("perp", "⊥"),
    ("vert", "|"),
    ("dline", "‖"),
    ("parallel", "∥"),
    ("deg", "°"),
    ("prime", "′"),
    ("dprime", "″"),
    ("bullet", "•"),
    ("circ", "∘"),
    ("star", "⋆"),
    ("aleph", "ℵ"),
    ("hbar", "ℏ"),
    ("ell", "ℓ"),
    ("lor", "∨"),
    ("land", "∧"),
    ("lnot", "¬"),
    ("oplus", "⊕"),
    ("ominus", "⊖"),
    ("otimes", "⊗"),
    ("odot", "⊙"),
    ("oslash", "⊘"),
    ("dagger", "†"),
    ("ddagger", "‡"),
    ("diamond", "◇"),
    ("nearrow", "↗"),
    ("searrow", "↘"),
    ("nwarrow", "↖"),
    ("swarrow", "↙"),
    ("mapsto", "↦"),
    ("leftarrow", "←"),
    ("rightarrow", "→"),
    ("smallprod", "∏"),
    ("smallsum", "∑"),
    ("smallcoprod", "∐"),
    ("hund", "‰"),
    ("thou", "‱"),
    ("langle", "⟨"),
    ("rangle", "⟩"),
    ("lfloor", "⌊"),
    ("rfloor", "⌋"),
    ("lceil", "⌈"),
    ("rceil", "⌉"),
];

const BIG_OPS: &[(&str, &str, bool)] = &[
    ("sum", "∑", true),
    ("prod", "∏", true),
    ("coprod", "∐", true),
    ("inter", "⋂", true),
    ("union", "⋃", true),
    ("bigsqcup", "⨆", true),
    ("bigoplus", "⨁", true),
    ("bigotimes", "⨂", true),
    ("bigodot", "⨀", true),
    ("biguplus", "⨄", true),
    ("int", "∫", false),
    ("dint", "∬", false),
    ("tint", "∭", false),
    ("oint", "∮", false),
    ("odint", "∯", false),
    ("otint", "∰", false),
];

const FUNCTIONS: &[&str] = &[
    "sin", "cos", "tan", "cot", "sec", "csc", "cosec", "arcsin", "arccos", "arctan", "sinh", "cosh", "tanh", "coth", "log", "ln", "lg", "exp", "det", "gcd",
    "lcm", "mod", "arg", "dim", "hom", "ker", "lim", "max", "min", "liminf", "limsup",
];
const LIMIT_FUNCTIONS: &[&str] = &["lim", "max", "min", "liminf", "limsup"];

/// 이름 · 한컴 쪽 기호 · Word가 쓰는 결합 문자
const ACCENTS: &[(&str, &str, &str)] = &[
    ("vec", "→", "\u{20D7}"),
    ("hat", "ˆ", "\u{0302}"),
    ("tilde", "˜", "\u{0303}"),
    ("dot", "˙", "\u{0307}"),
    ("ddot", "¨", "\u{0308}"),
    ("acute", "´", "\u{0301}"),
    ("grave", "`", "\u{0300}"),
    ("check", "ˇ", "\u{030C}"),
    ("arch", "⌒", "\u{0311}"),
    ("dyad", "↔", "\u{20E1}"),
];

const MATRICES: &[(&str, &str, &str)] = &[("matrix", "", ""), ("pmatrix", "(", ")"), ("bmatrix", "[", "]"), ("dmatrix", "|", "|")];
const PILES: &[(&str, Side)] = &[("pile", Side::Center), ("cpile", Side::Center), ("lpile", Side::Left), ("rpile", Side::Right), ("eqalign", Side::Left)];
const KEYWORDS: &[&str] = &[
    "over", "atop", "choose", "binom", "sqrt", "root", "left", "right", "rm", "it", "bold", "sup", "sub", "lsub", "lsup", "box", "not", "cases", "bar",
    "overline", "under", "underline",
];

fn pair(list: &[(&'static str, &'static str)], name: &str) -> Option<&'static str> {
    list.iter().find(|(n, _)| *n == name).map(|(_, v)| *v)
}

fn greek(w: &str) -> Option<&'static str> {
    let lower = w.to_ascii_lowercase();
    let g = GREEK.iter().find(|g| g.0 == lower)?;
    if w == lower {
        return Some(g.1);
    }
    let mut cs = w.chars();
    let first_upper = cs.next().is_some_and(|c| c.is_ascii_uppercase());
    let rest = cs.as_str();
    (first_upper && (rest == rest.to_ascii_lowercase() || w == w.to_ascii_uppercase())).then_some(g.2)
}

fn is_command(w: &str) -> bool {
    let l = w.to_ascii_lowercase();
    let l = l.as_str();
    pair(CASED, w).is_some()
        || greek(w).is_some()
        || pair(SYMBOLS, l).is_some()
        || BIG_OPS.iter().any(|b| b.0 == l)
        || FUNCTIONS.contains(&l)
        || ACCENTS.iter().any(|a| a.0 == l)
        || MATRICES.iter().any(|m| m.0 == l)
        || PILES.iter().any(|p| p.0 == l)
        || KEYWORDS.contains(&l)
}

/// 붙여 쓴 낱말을 앞에서부터 명령어로 나눈다. 앞이 명령어가 아니면 나머지는 통째로 이름이다.
fn split_word(run: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut i = 0;
    while i < run.len() {
        let longest = (2..=13.min(run.len() - i)).rev().find(|&n| is_command(&run[i..i + n]));
        match longest {
            Some(n) => {
                out.push(run[i..i + n].to_string());
                i += n;
            }
            None => {
                out.push(run[i..].to_string());
                break;
            }
        }
    }
    out
}

// ───────── 스크립트 읽기 ─────────

#[derive(Debug, Clone, PartialEq)]
enum Tok {
    Word(String),
    Num(String),
    Text(String),
    Char(char),
    Space(f32),
    Open,
    Close,
    Sup,
    Sub,
    Row,
    Col,
}

fn cjk(c: char) -> bool {
    matches!(c, '\u{1100}'..='\u{11FF}' | '\u{3130}'..='\u{318F}' | '\u{AC00}'..='\u{D7A3}' | '\u{3400}'..='\u{9FFF}')
}

fn tokenize(src: &str) -> Vec<Tok> {
    const MULTI: &[(&str, char)] = &[("->", '→'), ("<=", '≤'), (">=", '≥'), ("!=", '≠'), ("+-", '±'), ("-+", '∓'), ("==", '≡'), ("<<", '≪'), (">>", '≫')];
    let cs: Vec<char> = src.chars().collect();
    let mut out = Vec::new();
    let mut i = 0;
    let run = |from: usize, f: &dyn Fn(char) -> bool| (from..cs.len()).find(|&j| !f(cs[j])).unwrap_or(cs.len());
    while i < cs.len() {
        let c = cs[i];
        if c.is_whitespace() || c.is_control() {
            i += 1;
        } else if c.is_ascii_alphabetic() {
            let j = run(i, &|c| c.is_ascii_alphabetic());
            out.extend(split_word(&cs[i..j].iter().collect::<String>()).into_iter().map(Tok::Word));
            i = j;
        } else if c.is_ascii_digit() || (c == '.' && cs.get(i + 1).is_some_and(|d| d.is_ascii_digit())) {
            let j = run(i, &|c| c.is_ascii_digit() || c == '.');
            out.push(Tok::Num(cs[i..j].iter().collect()));
            i = j;
        } else if c == '"' {
            let j = run(i + 1, &|c| c != '"');
            out.push(Tok::Text(cs[i + 1..j].iter().collect()));
            i = j + 1;
        } else if cjk(c) {
            let j = run(i, &cjk);
            out.push(Tok::Text(cs[i..j].iter().collect()));
            i = j;
        } else {
            let single = match c {
                '{' => Some(Tok::Open),
                '}' => Some(Tok::Close),
                '^' => Some(Tok::Sup),
                '_' => Some(Tok::Sub),
                '#' => Some(Tok::Row),
                '&' => Some(Tok::Col),
                '`' => Some(Tok::Space(0.125)),
                '~' => Some(Tok::Space(0.4)),
                _ => None,
            };
            if let Some(t) = single {
                out.push(t);
                i += 1;
                continue;
            }
            let two: String = cs[i..(i + 2).min(cs.len())].iter().collect();
            match MULTI.iter().find(|(op, _)| *op == two) {
                Some((_, v)) => {
                    out.push(Tok::Char(*v));
                    i += 2;
                }
                None => {
                    out.push(Tok::Char(c));
                    i += 1;
                }
            }
        }
    }
    out
}

#[derive(Clone, Copy)]
struct Style {
    italic: bool,
    bold: bool,
}

struct Parser {
    i: usize,
    toks: Vec<Tok>,
    /// 묶음이 지나치게 깊은 스크립트에서 스택이 넘치지 않게
    depth: u32,
}

fn row(mut items: Vec<Node>) -> Node {
    if items.len() == 1 { items.remove(0) } else { Node::Row(items) }
}

fn empty() -> Node {
    Node::Row(vec![])
}

impl Parser {
    fn peek(&self) -> Option<&Tok> {
        self.toks.get(self.i)
    }

    fn is_word(&self, names: &[&str]) -> bool {
        matches!(self.peek(), Some(Tok::Word(w)) if names.contains(&w.to_ascii_lowercase().as_str()))
    }

    fn root(&mut self) -> Node {
        let style = Style { italic: true, bold: false };
        let mut rows = self.rows(style, false);
        while self.peek() == Some(&Tok::Close) {
            self.i += 1;
            // 짝 없는 } 뒤는 앞 줄에 그대로 이어 붙인다
            let mut more = self.rows(style, false).into_iter();
            if let (Some(last), Some(first)) = (rows.last_mut(), more.next()) {
                last.extend(first);
            }
            rows.extend(more);
        }
        // 맨 바깥의 # 은 줄 바꿈, & 는 맞춤 표시라 칸을 이어 붙인다
        let mut lines: Vec<Vec<Node>> = rows.into_iter().map(|r| r.into_iter().flatten().collect::<Vec<Node>>()).collect();
        if lines.len() > 1 {
            lines.retain(|l| !l.is_empty());
        }
        match lines.len() {
            0 => empty(),
            1 => row(lines.remove(0)),
            _ => Node::Table { rows: lines.into_iter().map(|l| vec![row(l)]).collect(), align: Side::Left },
        }
    }

    /// 줄(#) · 칸(&)으로 나뉜 본문. } 나 끝(또는 RIGHT)에서 멈추고 그 낱말은 남겨 둔다.
    fn rows(&mut self, outer: Style, until_right: bool) -> Vec<Vec<Vec<Node>>> {
        let mut style = outer;
        let mut rows: Vec<Vec<Vec<Node>>> = vec![vec![vec![]]];
        loop {
            let Some(tok) = self.peek().cloned() else { break };
            if tok == Tok::Close || (until_right && self.is_word(&["right"])) {
                break;
            }
            let cells = rows.last_mut().expect("줄");
            if tok == Tok::Row {
                self.i += 1;
                rows.push(vec![vec![]]);
                continue;
            }
            if tok == Tok::Col {
                self.i += 1;
                cells.push(vec![]);
                continue;
            }
            if self.apply_style(&mut style) {
                continue;
            }
            let cell = cells.last_mut().expect("칸");
            if self.is_word(&["over", "atop", "choose"]) {
                let Tok::Word(kind) = tok else { continue };
                self.i += 1;
                let num = cell.pop().unwrap_or_else(empty);
                let den = self.item(style);
                cell.push(fraction(num, den, &kind.to_ascii_lowercase()));
                continue;
            }
            let item = self.item(style);
            cell.push(item);
        }
        for r in &mut rows {
            for c in r.iter_mut() {
                *c = gather(std::mem::take(c));
            }
        }
        rows
    }

    fn apply_style(&mut self, style: &mut Style) -> bool {
        if self.is_word(&["rm"]) {
            style.italic = false;
        } else if self.is_word(&["it"]) {
            style.italic = true;
        } else if self.is_word(&["bold"]) {
            style.bold = true;
        } else {
            return false;
        }
        self.i += 1;
        true
    }

    /// 항 하나 + 첨자
    fn item(&mut self, style: Style) -> Node {
        let atom = self.atom(style);
        let (mut sub, mut sup, mut pre_sub, mut pre_sup) = (None, None, None, None);
        loop {
            let slot = if self.peek() == Some(&Tok::Sup) || self.is_word(&["sup"]) {
                &mut sup
            } else if self.peek() == Some(&Tok::Sub) || self.is_word(&["sub"]) {
                &mut sub
            } else if self.is_word(&["lsub"]) {
                &mut pre_sub
            } else if self.is_word(&["lsup"]) {
                &mut pre_sup
            } else {
                break;
            };
            self.i += 1;
            while matches!(self.peek(), Some(Tok::Space(_))) {
                self.i += 1;
            }
            *slot = Some(Box::new(self.atom(style)));
        }
        let mut node = match atom {
            Node::Big { op, limits, body, .. } => return Node::Big { op, limits, sub, sup, body },
            Node::Func { name, arg } => {
                let base = match *name {
                    Node::Id { ref text, .. } if LIMIT_FUNCTIONS.contains(&text.as_str()) && (sub.is_some() || sup.is_some()) => Node::Limit { base: name, under: sub, over: sup },
                    _ if sub.is_some() || sup.is_some() => Node::Script { base: name, sub, sup },
                    other => other,
                };
                return Node::Func { name: Box::new(base), arg };
            }
            a => a,
        };
        if sub.is_some() || sup.is_some() {
            node = Node::Script { base: Box::new(node), sub, sup };
        }
        if pre_sub.is_some() || pre_sup.is_some() {
            node = Node::Pre { base: Box::new(node), sub: pre_sub, sup: pre_sup };
        }
        node
    }

    fn atom(&mut self, style: Style) -> Node {
        if self.depth > 60 {
            self.i = self.toks.len();
            return empty();
        }
        self.depth += 1;
        let n = self.atom_inner(style);
        self.depth -= 1;
        n
    }

    fn atom_inner(&mut self, style: Style) -> Node {
        let Some(tok) = self.peek().cloned() else { return empty() };
        if matches!(tok, Tok::Close | Tok::Row | Tok::Col | Tok::Sup | Tok::Sub) {
            return empty();
        }
        self.i += 1;
        match tok {
            Tok::Open => {
                let rows = self.rows(style, false);
                if self.peek() == Some(&Tok::Close) {
                    self.i += 1;
                }
                body_of(rows, Side::Center)
            }
            Tok::Num(v) => Node::Num(v),
            Tok::Text(v) => Node::Text(v),
            Tok::Space(v) => Node::Space(v),
            Tok::Char(c) => match c {
                '-' => Node::Op("−".into()),
                '\'' => Node::Op("′".into()),
                c if c.is_numeric() => Node::Num(c.into()),
                c if c.is_alphabetic() => Node::Id { text: c.into(), upright: !style.italic, bold: style.bold },
                c => Node::Op(c.into()),
            },
            Tok::Word(w) => self.word(&w, style),
            _ => empty(),
        }
    }

    fn word(&mut self, w: &str, style: Style) -> Node {
        let lower = w.to_ascii_lowercase();
        let lower = lower.as_str();
        let id = |t: &str, upright: bool| Node::Id { text: t.into(), upright, bold: style.bold };
        if let Some(s) = pair(CASED, w) {
            return Node::Op(s.into());
        }
        if let Some(g) = greek(w) {
            return id(g, !style.italic);
        }
        if matches!(lower, "rm" | "it" | "bold") {
            self.i -= 1;
            let mut s = style;
            self.apply_style(&mut s);
            return self.atom(s);
        }
        if let Some(b) = BIG_OPS.iter().find(|b| b.0 == lower) {
            return Node::Big { op: b.1.into(), limits: b.2, sub: None, sup: None, body: Box::new(empty()) };
        }
        if FUNCTIONS.contains(&lower) {
            return Node::Func { name: Box::new(Node::Id { text: lower.into(), upright: true, bold: false }), arg: Box::new(empty()) };
        }
        if let Some(s) = pair(SYMBOLS, lower) {
            return if ["∞", "∅", "ℵ", "ℏ", "ℓ", "∂", "∇", "△", "∠", "°"].contains(&s) { id(s, true) } else { Node::Op(s.into()) };
        }
        if let Some(a) = ACCENTS.iter().find(|a| a.0 == lower) {
            return Node::Accent { mark: a.1.into(), over: true, base: Box::new(self.atom(style)) };
        }
        if let Some(m) = MATRICES.iter().find(|m| m.0 == lower) {
            let t = self.table(style, Side::Center);
            return if m.1.is_empty() { t } else { Node::Fence { open: m.1.into(), close: m.2.into(), body: Box::new(t) } };
        }
        if let Some(p) = PILES.iter().find(|p| p.0 == lower) {
            return self.table(style, p.1);
        }
        match lower {
            "bar" | "overline" => Node::Line { over: true, base: Box::new(self.atom(style)) },
            "under" | "underline" => Node::Line { over: false, base: Box::new(self.atom(style)) },
            "sqrt" | "root" => {
                let first = self.atom(style);
                if self.is_word(&["of"]) {
                    self.i += 1;
                    let body = self.atom(style);
                    return Node::Root { degree: Some(Box::new(first)), body: Box::new(body) };
                }
                Node::Root { degree: None, body: Box::new(first) }
            }
            "left" => {
                let open = self.delimiter();
                let rows = self.rows(style, true);
                let mut close = String::new();
                if self.is_word(&["right"]) {
                    self.i += 1;
                    close = self.delimiter();
                }
                Node::Fence { open, close, body: Box::new(body_of(rows, Side::Center)) }
            }
            "right" => {
                let d = self.delimiter();
                if d.is_empty() { empty() } else { Node::Op(d) }
            }
            "binom" => {
                let a = self.atom(style);
                let b = self.atom(style);
                fraction(a, b, "choose")
            }
            "box" => Node::Boxed(Box::new(self.atom(style))),
            "not" => match self.atom(style) {
                Node::Op(s) => Node::Op(negate(&s)),
                other => other,
            },
            "cases" => Node::Fence { open: "{".into(), close: String::new(), body: Box::new(self.table(style, Side::Left)) },
            "over" | "atop" | "choose" => {
                let den = self.item(style);
                fraction(empty(), den, lower)
            }
            "sup" | "sub" | "lsub" | "lsup" => empty(),
            _ => row(w.chars().map(|c| id(&c.to_string(), !style.italic)).collect()),
        }
    }

    fn table(&mut self, style: Style, align: Side) -> Node {
        if self.peek() != Some(&Tok::Open) {
            return Node::Table { rows: vec![vec![self.atom(style)]], align };
        }
        self.i += 1;
        let rows = self.rows(style, false);
        if self.peek() == Some(&Tok::Close) {
            self.i += 1;
        }
        Node::Table { rows: rows.into_iter().map(|r| r.into_iter().map(row).collect()).collect(), align }
    }

    /// LEFT · RIGHT 뒤의 괄호 하나
    fn delimiter(&mut self) -> String {
        let sym = match self.peek() {
            Some(Tok::Open) => "{".to_string(),
            Some(Tok::Close) => "}".to_string(),
            Some(Tok::Char('.')) => String::new(),
            Some(Tok::Char(c)) => c.to_string(),
            Some(Tok::Word(w)) => match pair(SYMBOLS, &w.to_ascii_lowercase()) {
                Some(s) => s.to_string(),
                None => return String::new(),
            },
            _ => return String::new(),
        };
        self.i += 1;
        if sym == "|" && self.peek() == Some(&Tok::Char('|')) {
            self.i += 1;
            return "‖".into();
        }
        sym
    }
}

fn body_of(mut rows: Vec<Vec<Vec<Node>>>, align: Side) -> Node {
    if rows.len() == 1 && rows[0].len() == 1 {
        return row(rows.remove(0).remove(0));
    }
    Node::Table { rows: rows.into_iter().map(|r| r.into_iter().map(row).collect()).collect(), align }
}

fn fraction(num: Node, den: Node, kind: &str) -> Node {
    let kind2 = if kind == "over" { Frac::Bar } else { Frac::NoBar };
    let f = Node::Frac { num: Box::new(num), den: Box::new(den), kind: kind2 };
    if kind == "choose" { Node::Fence { open: "(".into(), close: ")".into(), body: Box::new(f) } } else { f }
}

fn negate(s: &str) -> String {
    const N: &[(&str, &str)] = &[("=", "≠"), ("∈", "∉"), ("⊂", "⊄"), ("⊃", "⊅"), ("≡", "≢"), ("<", "≮"), (">", "≯"), ("≤", "≰"), ("≥", "≱"), ("∼", "≁"), ("≈", "≉")];
    pair(N, s).map(String::from).unwrap_or_else(|| format!("{s}\u{0338}"))
}

/// 큰 연산자는 관계 기호 앞까지의 항을, 함수는 바로 뒤 항 하나를 제 몫으로 거둔다 (Word는 그 자리를 따로 둔다)
fn gather(items: Vec<Node>) -> Vec<Node> {
    let stop = |n: &Node| matches!(n, Node::Op(s) if "=≠<>≤≥≪≫≈≡∼≃≅∝→←↔⇒⇐⇔∈∉⊂⊃⊆⊇,;".contains(s.as_str()));
    let is_empty = |n: &Node| matches!(n, Node::Row(v) if v.is_empty());
    let mut out: Vec<Node> = Vec::new();
    for n in items.into_iter().rev() {
        match n {
            Node::Big { op, limits, sub, sup, body } if is_empty(&body) => {
                // out은 뒤에서 앞으로 쌓여 있다
                let mut taken = Vec::new();
                while out.last().is_some_and(|x| !stop(x)) {
                    taken.extend(out.pop());
                }
                out.push(Node::Big { op, limits, sub, sup, body: Box::new(row(taken)) });
            }
            Node::Func { name, arg } if is_empty(&arg) => {
                let take = out.last().is_some_and(|x| !matches!(x, Node::Op(_) | Node::Space(_)));
                let arg = if take { out.pop().unwrap_or_else(empty) } else { empty() };
                out.push(Node::Func { name, arg: Box::new(arg) });
            }
            n => out.push(n),
        }
    }
    out.reverse();
    out
}

fn parse_script(script: &str) -> Node {
    Parser { i: 0, toks: tokenize(script), depth: 0 }.root()
}

// ───────── MathML 읽기 (omml.rs가 만든 꼴) ─────────

fn parse_mathml(xml: &str) -> Option<Node> {
    let doc = Document::parse(xml).ok()?;
    Some(math_row(doc.root_element()))
}

fn math_row(n: roxmltree::Node) -> Node {
    let kids: Vec<roxmltree::Node> = n.children().filter(|c| c.is_element()).collect();
    let name = |n: &roxmltree::Node| n.tag_name().name().to_string();
    let text = |n: &roxmltree::Node| n.text().unwrap_or("").to_string();
    let big = |n: &roxmltree::Node| {
        let op = n.children().find(|c| c.is_element())?;
        (matches!(n.tag_name().name(), "munderover" | "msubsup") && op.attribute("largeop") == Some("true")).then(|| op.text().unwrap_or("∫").to_string())
    };
    if let [head, body] = kids.as_slice() {
        if let Some(op) = big(head) {
            let parts: Vec<roxmltree::Node> = head.children().filter(|c| c.is_element()).collect();
            return Node::Big { op, limits: name(head) == "munderover", sub: filled(parts.get(1)), sup: filled(parts.get(2)), body: Box::new(math_node(*body)) };
        }
    }
    if let [f, apply, arg] = kids.as_slice() {
        if text(apply) == "\u{2061}" {
            return Node::Func { name: Box::new(math_node(*f)), arg: Box::new(math_node(*arg)) };
        }
    }
    let fence = |n: &roxmltree::Node| n.attribute("fence") == Some("true");
    if let [open, mid @ .., close] = kids.as_slice() {
        if fence(open) && fence(close) {
            return Node::Fence { open: text(open), close: text(close), body: Box::new(row(mid.iter().map(|c| math_node(*c)).collect())) };
        }
    }
    let mut out: Vec<Node> = Vec::new();
    for k in kids {
        match math_node(k) {
            Node::Row(v) => out.extend(v),
            x => out.push(x),
        }
    }
    row(out)
}

fn filled(n: Option<&roxmltree::Node>) -> Option<Box<Node>> {
    let node = math_node(*n?);
    (node != empty()).then(|| Box::new(node))
}

fn math_node(n: roxmltree::Node) -> Node {
    let kids: Vec<roxmltree::Node> = n.children().filter(|c| c.is_element()).collect();
    let text = n.text().unwrap_or("").to_string();
    let at = |i: usize| Box::new(kids.get(i).map(|k| math_node(*k)).unwrap_or_else(empty));
    match n.tag_name().name() {
        "mi" if n.attribute("mathvariant") == Some("normal") => {
            let word = text.trim().to_ascii_lowercase();
            if text.chars().count() == 1 || FUNCTIONS.contains(&word.as_str()) {
                Node::Id { text: text.trim().to_string(), upright: true, bold: false }
            } else {
                Node::Text(text)
            }
        }
        "mi" => Node::Id { text, upright: false, bold: false },
        "mn" => Node::Num(text),
        "mo" => Node::Op(text),
        "mtext" => Node::Text(text),
        "mspace" => Node::Space(0.25),
        "mfrac" => Node::Frac { num: at(0), den: at(1), kind: if n.attribute("linethickness") == Some("0") { Frac::NoBar } else if n.attribute("bevelled").is_some() { Frac::Flat } else { Frac::Bar } },
        "msup" => Node::Script { base: at(0), sub: None, sup: Some(at(1)) },
        "msub" => Node::Script { base: at(0), sub: Some(at(1)), sup: None },
        "msubsup" => Node::Script { base: at(0), sub: Some(at(1)), sup: Some(at(2)) },
        // omml.rs: 본체 · 앞첨자 표시 · 아래 · 위
        "mmultiscripts" => Node::Pre { base: at(0), sub: filled(kids.get(2)), sup: filled(kids.get(3)) },
        "msqrt" => Node::Root { degree: None, body: Box::new(math_row(n)) },
        "mroot" => Node::Root { degree: Some(at(1)), body: at(0) },
        tag @ ("mover" | "munder") => {
            let over = tag == "mover";
            let accent = n.attribute("accent").is_some() || n.attribute("accentunder").is_some();
            let mark = kids.get(1).filter(|k| k.tag_name().name() == "mo").and_then(|k| k.text()).unwrap_or("");
            if accent && matches!(mark, "_" | "\u{203E}" | "\u{0305}" | "\u{0332}") {
                return Node::Line { over, base: at(0) };
            }
            let stretched = matches!(mark, "\u{23DF}" | "\u{23DE}" | "→" | "←");
            if accent || stretched {
                return Node::Accent { mark: mark.to_string(), over, base: at(0) };
            }
            if over { Node::Limit { base: at(0), under: None, over: Some(at(1)) } } else { Node::Limit { base: at(0), under: Some(at(1)), over: None } }
        }
        "munderover" => Node::Limit { base: at(0), under: Some(at(1)), over: Some(at(2)) },
        "mtable" => Node::Table {
            rows: kids.iter().map(|r| r.children().filter(|c| c.is_element()).map(math_row).collect()).collect(),
            align: if n.attribute("columnalign") == Some("left") { Side::Left } else { Side::Center },
        },
        "menclose" => Node::Boxed(Box::new(math_row(n))),
        "mphantom" => Node::Space(0.4),
        _ => math_row(n),
    }
}

// ───────── 스크립트 쓰기 ─────────

fn script_of(n: &Node) -> String {
    let group = |n: &Node| format!("{{{}}}", script_of(n));
    let subsup = |sub: &Option<Box<Node>>, sup: &Option<Box<Node>>, a: &str, b: &str| {
        let mut s = String::new();
        for (v, k) in [(sub, a), (sup, b)] {
            if let Some(v) = v {
                s.push_str(&format!(" {k}{{{}}}", script_of(v)));
            }
        }
        s
    };
    let quoted = |t: &str| format!("\"{}\"", t.replace('"', "''"));
    match n {
        Node::Row(v) => v.iter().map(script_of).collect::<Vec<_>>().join(" "),
        Node::Id { text, upright, bold } => {
            let name = GREEK
                .iter()
                .find_map(|g| if g.1 == text { Some(g.0.to_string()) } else if g.2 == text { Some(g.0.to_ascii_uppercase()) } else { None })
                .or_else(|| SYMBOLS.iter().find(|s| s.1 == text).map(|s| s.0.to_string()));
            let symbol = name.is_some() && SYMBOLS.iter().any(|s| s.1 == text);
            let body = match name {
                Some(n) => n,
                None if *upright && FUNCTIONS.contains(&text.as_str()) => return text.clone(),
                None if text.chars().count() > 1 && !*bold => return quoted(text),
                None if text.is_ascii() => text.chars().map(String::from).collect::<Vec<_>>().join(" "),
                None => quoted(text),
            };
            match (*upright && !symbol, *bold) {
                (false, false) => body,
                (true, false) => format!("{{rm {body}}}"),
                (false, true) => format!("{{bold {body}}}"),
                (true, true) => format!("{{rm bold {body}}}"),
            }
        }
        Node::Num(v) => v.clone(),
        Node::Text(v) => quoted(v),
        Node::Op(s) => match s.as_str() {
            "−" => "-".into(),
            "{" | "}" | "#" | "&" | "^" | "_" | "~" | "`" | "\"" => quoted(s),
            s if s.is_ascii() => s.to_string(),
            s => pair_of(CASED, s).or_else(|| pair_of(SYMBOLS, s)).map(String::from).unwrap_or_else(|| s.to_string()),
        },
        Node::Space(v) => if *v < 0.2 { "`".into() } else { "~".into() },
        Node::Frac { num, den, kind } => match kind {
            Frac::Bar => format!("{{{} over {}}}", group(num), group(den)),
            Frac::NoBar => format!("{{{} atop {}}}", group(num), group(den)),
            Frac::Flat => format!("{} / {}", group(num), group(den)),
        },
        Node::Script { base, sub, sup } => format!("{}{}", group(base), subsup(sub, sup, "_", "^")),
        Node::Pre { base, sub, sup } => format!("{}{}", group(base), subsup(sub, sup, "lsub", "lsup")),
        Node::Big { op, sub, sup, body, .. } => {
            let name = BIG_OPS.iter().find(|b| b.1 == op).map(|b| b.0.to_string()).unwrap_or_else(|| op.clone());
            format!("{name}{} {}", subsup(sub, sup, "_", "^"), group(body))
        }
        Node::Func { name, arg } => {
            // 첨자 달린 함수는 이름을 묶지 않아야 lim 아래 첨자가 제자리에 붙는다
            let head = match &**name {
                Node::Limit { base, under, over } => format!("{}{}", script_of(base), subsup(under, over, "_", "^")),
                Node::Script { base, sub, sup } => format!("{}{}", script_of(base), subsup(sub, sup, "_", "^")),
                other => script_of(other),
            };
            format!("{head} {}", group(arg))
        }
        Node::Limit { base, under, over } => {
            if matches!(&**base, Node::Id { text, .. } if LIMIT_FUNCTIONS.contains(&text.as_str())) {
                return format!("{}{}", script_of(base), subsup(under, over, "_", "^"));
            }
            // 일반 글자 위아래에 다는 것은 겹쳐 쌓기로
            let mut s = group(base);
            if let Some(u) = under {
                s = format!("{{{s} atop {}}}", group(u));
            }
            if let Some(o) = over {
                s = format!("{{{} atop {s}}}", group(o));
            }
            s
        }
        Node::Root { degree: None, body } => format!("sqrt {}", group(body)),
        Node::Root { degree: Some(d), body } => format!("root {} of {}", group(d), group(body)),
        Node::Fence { open, close, body } => {
            if let (true, true, Node::Table { rows, .. }) = (open == "{", close.is_empty(), &**body) {
                return format!("cases {{{}}}", table_script(rows));
            }
            let side = |s: &str| match s {
                "" => ".".to_string(),
                "⟨" | "〈" => "<".into(),
                "⟩" | "〉" => ">".into(),
                "‖" => "||".into(),
                s if s.is_ascii() => s.into(),
                s => pair_of(SYMBOLS, s).unwrap_or(".").to_string(),
            };
            format!("left {} {} right {}", side(open), script_of(body), side(close))
        }
        Node::Accent { mark, over, base } => {
            let name = ACCENTS.iter().find(|a| a.1 == mark || a.2 == mark).map(|a| a.0);
            match name {
                Some(a) if *over => format!("{a} {}", group(base)),
                _ => script_of(&if *over { Node::Limit { base: base.clone(), under: None, over: Some(Box::new(Node::Op(mark.clone()))) } } else { Node::Limit { base: base.clone(), under: Some(Box::new(Node::Op(mark.clone()))), over: None } }),
            }
        }
        Node::Line { over, base } => format!("{} {}", if *over { "bar" } else { "under" }, group(base)),
        Node::Boxed(b) => format!("box {}", group(b)),
        Node::Table { rows, align } => {
            let one = rows.iter().all(|r| r.len() <= 1);
            let name = match align {
                Side::Left if one => "lpile",
                Side::Right if one => "rpile",
                _ if one => "pile",
                _ => "matrix",
            };
            format!("{name} {{{}}}", table_script(rows))
        }
    }
}

fn table_script(rows: &[Vec<Node>]) -> String {
    rows.iter().map(|r| r.iter().map(script_of).collect::<Vec<_>>().join(" & ")).collect::<Vec<_>>().join(" # ")
}

fn pair_of(list: &[(&'static str, &'static str)], sym: &str) -> Option<&'static str> {
    list.iter().find(|(_, v)| *v == sym).map(|(n, _)| *n)
}

// ───────── OMML 쓰기 ─────────

struct Omml<'a> {
    /// 글자 서식 (w:rPr)
    rpr: &'a str,
}

impl Omml<'_> {
    fn run(&self, text: &str, sty: &str) -> String {
        if text.is_empty() {
            return String::new();
        }
        let pr = match sty {
            "" => String::new(),
            "nor" => "<m:rPr><m:nor/></m:rPr>".into(),
            s => format!(r#"<m:rPr><m:sty m:val="{s}"/></m:rPr>"#),
        };
        format!(r#"<m:r>{pr}{}<m:t xml:space="preserve">{}</m:t></m:r>"#, self.rpr, escape(text))
    }

    fn slot(&self, name: &str, n: Option<&Node>) -> String {
        match n.map(|n| self.node(n)).filter(|s| !s.is_empty()) {
            Some(s) => format!("<m:{name}>{s}</m:{name}>"),
            None => format!("<m:{name}/>"),
        }
    }

    fn table(&self, rows: &[Vec<Node>], align: Side) -> String {
        let cols = rows.iter().map(|r| r.len()).max().unwrap_or(1).max(1);
        if cols == 1 {
            let es: String = rows.iter().map(|r| self.slot("e", r.first())).collect();
            return format!("<m:eqArr>{es}</m:eqArr>");
        }
        let jc = match align {
            Side::Left => "left",
            Side::Center => "center",
            Side::Right => "right",
        };
        let body: String = rows.iter().map(|r| format!("<m:mr>{}</m:mr>", (0..cols).map(|c| self.slot("e", r.get(c))).collect::<String>())).collect();
        format!(r#"<m:m><m:mPr><m:mcs><m:mc><m:mcPr><m:count m:val="{cols}"/><m:mcJc m:val="{jc}"/></m:mcPr></m:mc></m:mcs></m:mPr>{body}</m:m>"#)
    }

    fn node(&self, n: &Node) -> String {
        let e = |n: &Node| self.slot("e", Some(n));
        match n {
            Node::Row(v) => v.iter().map(|n| self.node(n)).collect(),
            Node::Id { text, upright, bold } => self.run(
                text,
                match (upright, bold) {
                    (false, false) => "",
                    (true, false) => "p",
                    (false, true) => "bi",
                    (true, true) => "b",
                },
            ),
            Node::Num(v) | Node::Op(v) => self.run(v, ""),
            Node::Text(v) => self.run(v, "nor"),
            Node::Space(v) => self.run(if *v < 0.2 { "\u{2009}" } else { "\u{2003}" }, ""),
            Node::Frac { num, den, kind } => {
                let pr = match kind {
                    Frac::Bar => "",
                    Frac::NoBar => r#"<m:fPr><m:type m:val="noBar"/></m:fPr>"#,
                    Frac::Flat => r#"<m:fPr><m:type m:val="skw"/></m:fPr>"#,
                };
                format!("<m:f>{pr}{}{}</m:f>", self.slot("num", Some(num)), self.slot("den", Some(den)))
            }
            Node::Script { base, sub, sup } => match (sub, sup) {
                (Some(a), Some(b)) => format!("<m:sSubSup>{}{}{}</m:sSubSup>", e(base), self.slot("sub", Some(a)), self.slot("sup", Some(b))),
                (Some(a), None) => format!("<m:sSub>{}{}</m:sSub>", e(base), self.slot("sub", Some(a))),
                (None, Some(b)) => format!("<m:sSup>{}{}</m:sSup>", e(base), self.slot("sup", Some(b))),
                (None, None) => self.node(base),
            },
            Node::Pre { base, sub, sup } => format!("<m:sPre>{}{}{}</m:sPre>", self.slot("sub", sub.as_deref()), self.slot("sup", sup.as_deref()), e(base)),
            Node::Big { op, limits, sub, sup, body } => format!(
                r#"<m:nary><m:naryPr><m:chr m:val="{}"/><m:limLoc m:val="{}"/>{}{}</m:naryPr>{}{}{}</m:nary>"#,
                escape_attr(op),
                if *limits { "undOvr" } else { "subSup" },
                if sub.is_none() { r#"<m:subHide m:val="1"/>"# } else { "" },
                if sup.is_none() { r#"<m:supHide m:val="1"/>"# } else { "" },
                self.slot("sub", sub.as_deref()),
                self.slot("sup", sup.as_deref()),
                e(body)
            ),
            Node::Func { name, arg } => format!("<m:func>{}{}</m:func>", self.slot("fName", Some(name)), e(arg)),
            Node::Limit { base, under, over } => {
                let mut s = self.node(base);
                if let Some(u) = under {
                    s = format!("<m:limLow><m:e>{s}</m:e>{}</m:limLow>", self.slot("lim", Some(u)));
                }
                if let Some(o) = over {
                    s = format!("<m:limUpp><m:e>{s}</m:e>{}</m:limUpp>", self.slot("lim", Some(o)));
                }
                s
            }
            Node::Root { degree: None, body } => format!(r#"<m:rad><m:radPr><m:degHide m:val="1"/></m:radPr><m:deg/>{}</m:rad>"#, e(body)),
            Node::Root { degree, body } => format!("<m:rad>{}{}</m:rad>", self.slot("deg", degree.as_deref()), e(body)),
            Node::Fence { open, close, body } => {
                format!(r#"<m:d><m:dPr><m:begChr m:val="{}"/><m:endChr m:val="{}"/></m:dPr>{}</m:d>"#, escape_attr(open), escape_attr(close), e(body))
            }
            Node::Accent { mark, over, base } => {
                let combining = ACCENTS.iter().find(|a| a.1 == mark || a.2 == mark).map(|a| a.2);
                match combining {
                    Some(c) if *over => format!(r#"<m:acc><m:accPr><m:chr m:val="{c}"/></m:accPr>{}</m:acc>"#, e(base)),
                    _ => format!(
                        r#"<m:groupChr><m:groupChrPr><m:chr m:val="{}"/><m:pos m:val="{}"/></m:groupChrPr>{}</m:groupChr>"#,
                        escape_attr(mark),
                        if *over { "top" } else { "bot" },
                        e(base)
                    ),
                }
            }
            Node::Line { over, base } => format!(r#"<m:bar><m:barPr><m:pos m:val="{}"/></m:barPr>{}</m:bar>"#, if *over { "top" } else { "bot" }, e(base)),
            Node::Boxed(b) => format!("<m:borderBox>{}</m:borderBox>", e(b)),
            Node::Table { rows, align } => self.table(rows, *align),
        }
    }
}

// ───────── 크기 어림 ─────────

/// (너비, 기준선 위, 기준선 아래) — 글자 크기 대비
fn extent(n: &Node) -> (f32, f32, f32) {
    const UP: f32 = 0.85;
    const DOWN: f32 = 0.2;
    let text = |t: &str| (t.chars().map(super::layout::em).sum::<f32>().max(0.1), UP, DOWN);
    let small = |n: &Option<Box<Node>>| n.as_deref().map(extent).map(|(w, u, d)| (w * 0.65, (u + d) * 0.65));
    match n {
        Node::Row(v) => v.iter().map(extent).fold((0.0, UP, DOWN), |a, b| (a.0 + b.0, a.1.max(b.1), a.2.max(b.2))),
        Node::Id { text: t, .. } | Node::Num(t) | Node::Text(t) => text(t),
        Node::Op(t) => (text(t).0.max(0.5) + 0.3, UP, DOWN),
        Node::Space(v) => (*v, UP, DOWN),
        Node::Frac { num, den, .. } => {
            let (a, b) = (extent(num), extent(den));
            (a.0.max(b.0) + 0.3, a.1 + a.2 + 0.4, b.1 + b.2 - 0.1)
        }
        Node::Script { base, sub, sup } | Node::Pre { base, sub, sup } => {
            let b = extent(base);
            let (lo, hi) = (small(sub), small(sup));
            let w = lo.map(|s| s.0).unwrap_or(0.0).max(hi.map(|s| s.0).unwrap_or(0.0));
            (b.0 + w, b.1 + hi.map(|s| s.1 * 0.6).unwrap_or(0.0), b.2 + lo.map(|s| s.1 * 0.5).unwrap_or(0.0))
        }
        Node::Big { limits, sub, sup, body, .. } => {
            let b = extent(body);
            let (lo, hi) = (small(sub), small(sup));
            let w = lo.map(|s| s.0).unwrap_or(0.0).max(hi.map(|s| s.0).unwrap_or(0.0));
            let h = |s: Option<(f32, f32)>| s.map(|s| if *limits { s.1 } else { s.1 * 0.5 }).unwrap_or(0.0);
            (b.0 + 0.2 + if *limits { w.max(1.0) } else { w + 0.8 }, b.1.max(1.1 + h(hi)), b.2.max(0.45 + h(lo)))
        }
        Node::Func { name, arg } => {
            let (a, b) = (extent(name), extent(arg));
            (a.0 + b.0 + 0.17, a.1.max(b.1), a.2.max(b.2))
        }
        Node::Limit { base, under, over } => {
            let b = extent(base);
            let (lo, hi) = (small(under), small(over));
            let w = lo.map(|s| s.0).unwrap_or(0.0).max(hi.map(|s| s.0).unwrap_or(0.0));
            (b.0.max(w), b.1 + hi.map(|s| s.1).unwrap_or(0.0), b.2 + lo.map(|s| s.1).unwrap_or(0.0))
        }
        Node::Root { body, .. } => {
            let b = extent(body);
            (b.0 + 0.7, b.1 + 0.15, b.2)
        }
        Node::Fence { body, .. } => {
            let b = extent(body);
            (b.0 + 0.8, b.1, b.2)
        }
        Node::Accent { base, .. } | Node::Line { base, .. } => {
            let b = extent(base);
            (b.0, b.1 + 0.2, b.2)
        }
        Node::Boxed(b) => {
            let b = extent(b);
            (b.0 + 0.4, b.1 + 0.2, b.2 + 0.2)
        }
        Node::Table { rows, .. } => {
            let cols = rows.iter().map(|r| r.len()).max().unwrap_or(0);
            let w: f32 = (0..cols).map(|c| rows.iter().filter_map(|r| r.get(c)).map(|n| extent(n).0).fold(0.0, f32::max) + 0.6).sum();
            let h: f32 = rows.iter().map(|r| r.iter().map(extent).map(|e| e.1 + e.2).fold(1.0, f32::max) + 0.2).sum();
            (w, h / 2.0 + 0.3, h / 2.0 - 0.3)
        }
    }
}

// ───────── 밖에서 쓰는 것 ─────────

fn tree(e: &Equation) -> Node {
    if let Some(n) = e.mathml.as_deref().and_then(parse_mathml) {
        return n;
    }
    parse_script(&e.script)
}

/// 수식 상자 (너비, 높이, 기준선 %). 한글이 계산해 둔 값이 없으면 어림한다.
pub(super) fn size_of(e: &Equation) -> (i32, i32, i32) {
    if e.width > 0 && e.height > 0 {
        return (e.width, e.height, e.baseline.clamp(0, 100));
    }
    let (w, up, down) = extent(&tree(e));
    let size = e.font_size.max(100) as f32;
    (((w + 0.2) * size) as i32, ((up + down) * size) as i32, (up / (up + down) * 100.0).round() as i32)
}

/// 한컴 수식 스크립트
pub(super) fn to_script(e: &Equation) -> String {
    if !e.script.trim().is_empty() || e.mathml.is_none() {
        return e.script.clone();
    }
    script_of(&tree(e))
}

/// m:oMath 안쪽. rpr은 글자마다 넣을 w:rPr. 빈 수식이면 빈 글.
pub(super) fn to_omml(e: &Equation, rpr: &str) -> String {
    Omml { rpr }.node(&tree(e))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn omml_back(script: &str) -> Node {
        let body = Omml { rpr: "" }.node(&parse_script(script));
        let xml = format!(r#"<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">{body}</m:oMath>"#);
        let doc = Document::parse(&xml).unwrap_or_else(|e| panic!("{e}: {xml}"));
        parse_mathml(&crate::formats::omml::to_mathml(doc.root_element())).unwrap()
    }

    /// 스크립트 → Word 수식 → (읽기) → 스크립트 → 같은 나무
    #[test]
    fn convert_equations_both_ways() {
        for script in [
            "{a} over {b}",
            "x = {-b +- sqrt {b^2 - 4ac}} over {2a}",
            "sum _{k=1} ^{n} {k^2}",
            "int _0 ^1 {f(x)}",
            "lim _{x -> 0} {{sin x} over x}",
            "left ( {a+b} over c right )",
            "pmatrix {1 & 2 # 3 & 4}",
            "cases {a # b}",
            "root {3} of {x}",
            "vec {a} cdot bar {b}",
            "alpha + BETA le inf",
            "\"넓이\" = pi r^2",
            "x _{i} ^{2}",
        ] {
            let direct = parse_script(script);
            let back = omml_back(script);
            let again = parse_script(&script_of(&back));
            assert_eq!(flat(&direct), flat(&back), "{script}: Word 수식");
            assert_eq!(flat(&direct), flat(&again), "{script}: 다시 스크립트 {}", script_of(&back));
        }
    }

    /// 나무의 잎 글자만 차례로 (묶음 차이는 보지 않는다)
    fn flat(n: &Node) -> String {
        script_of(n).chars().filter(|c| !" {}".contains(*c)).collect::<String>().replace("rm", "")
    }

    #[test]
    fn convert_equation_survives_odd_scripts() {
        for script in ["", "}", "{{{", "over", "left", "sqrt", "^^__", "matrix", "a over over b", "# & #", &"{".repeat(5000), &"sqrt ".repeat(3000)] {
            let n = parse_script(script);
            let _ = Omml { rpr: "" }.node(&n);
            let _ = script_of(&n);
            let _ = extent(&n);
        }
    }
}
