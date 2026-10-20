//! Word 수식(OMML, m:oMath) → MathML.
//!
//! 분수 · 첨자 · 근호 · 큰 연산자(∑ ∫) · 괄호 · 함수 · 악센트 · 윗줄/밑줄 · 극한 · 행렬 · 수식 배열을 바꾼다.
//! 모르는 요소는 안쪽 내용만 이어서 그린다.

use roxmltree::Node;

const M: &str = "http://schemas.openxmlformats.org/officeDocument/2006/math";

pub(crate) fn to_mathml(math: Node) -> String {
    let display = math.parent().is_some_and(|p| p.has_tag_name((M, "oMathPara")));
    format!(
        r#"<math xmlns="http://www.w3.org/1998/Math/MathML" display="{}">{}</math>"#,
        if display { "block" } else { "inline" },
        children(math)
    )
}

fn mchild<'a, 'i>(n: Node<'a, 'i>, name: &str) -> Option<Node<'a, 'i>> {
    n.children().find(|c| c.has_tag_name((M, name)))
}

/// 속성 요소(m:fPr 등) 안의 값 (m:chr m:val="∑")
fn prop<'a>(n: Node<'a, '_>, pr: &str, name: &str) -> Option<&'a str> {
    let p = mchild(n, pr)?;
    let c = mchild(p, name)?;
    c.attribute((M, "val"))
}

fn children(n: Node) -> String {
    n.children().filter(|c| c.is_element()).map(element).collect()
}

/// 칸(m:e · m:num …) 하나를 mrow로
fn slot(n: Option<Node>) -> String {
    match n {
        Some(n) => format!("<mrow>{}</mrow>", children(n)),
        None => "<mrow/>".into(),
    }
}

fn esc(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

fn mo(s: &str) -> String {
    format!("<mo>{}</mo>", esc(s))
}

fn element(n: Node) -> String {
    if n.tag_name().namespace() != Some(M) {
        return String::new();
    }
    let name = n.tag_name().name();
    match name {
        "r" => run(n),
        "f" => {
            let num = slot(mchild(n, "num"));
            let den = slot(mchild(n, "den"));
            match prop(n, "fPr", "type") {
                Some("lin") => format!("<mrow>{num}<mo>/</mo>{den}</mrow>"),
                Some("noBar") => format!(r#"<mfrac linethickness="0">{num}{den}</mfrac>"#),
                Some("skw") => format!(r#"<mfrac bevelled="true">{num}{den}</mfrac>"#),
                _ => format!("<mfrac>{num}{den}</mfrac>"),
            }
        }
        "sSup" => format!("<msup>{}{}</msup>", slot(mchild(n, "e")), slot(mchild(n, "sup"))),
        "sSub" => format!("<msub>{}{}</msub>", slot(mchild(n, "e")), slot(mchild(n, "sub"))),
        "sSubSup" => format!("<msubsup>{}{}{}</msubsup>", slot(mchild(n, "e")), slot(mchild(n, "sub")), slot(mchild(n, "sup"))),
        "sPre" => format!(
            "<mmultiscripts>{}<mprescripts/>{}{}</mmultiscripts>",
            slot(mchild(n, "e")),
            slot(mchild(n, "sub")),
            slot(mchild(n, "sup"))
        ),
        "rad" => {
            let hide = prop(n, "radPr", "degHide").is_some_and(|v| v == "1" || v == "on" || v == "true");
            let deg = mchild(n, "deg").filter(|d| d.children().any(|c| c.is_element()));
            match (hide, deg) {
                (false, Some(d)) => format!("<mroot>{}{}</mroot>", slot(mchild(n, "e")), slot(Some(d))),
                _ => format!("<msqrt>{}</msqrt>", slot(mchild(n, "e"))),
            }
        }
        "nary" => {
            let chr = prop(n, "naryPr", "chr").unwrap_or("∫");
            let under = prop(n, "naryPr", "limLoc").is_some_and(|v| v == "undOvr");
            let hide_sub = prop(n, "naryPr", "subHide").is_some_and(|v| v == "1" || v == "on");
            let hide_sup = prop(n, "naryPr", "supHide").is_some_and(|v| v == "1" || v == "on");
            let op = format!(r#"<mo largeop="true" movablelimits="false">{}</mo>"#, esc(chr));
            let sub = if hide_sub { "<mrow/>".to_string() } else { slot(mchild(n, "sub")) };
            let sup = if hide_sup { "<mrow/>".to_string() } else { slot(mchild(n, "sup")) };
            let head = if under { format!("<munderover>{op}{sub}{sup}</munderover>") } else { format!("<msubsup>{op}{sub}{sup}</msubsup>") };
            format!("<mrow>{head}{}</mrow>", slot(mchild(n, "e")))
        }
        "d" => {
            let beg = prop(n, "dPr", "begChr").unwrap_or("(");
            let end = prop(n, "dPr", "endChr").unwrap_or(")");
            let sep = prop(n, "dPr", "sepChr").unwrap_or("|");
            let parts: Vec<String> = n.children().filter(|c| c.has_tag_name((M, "e"))).map(|e| slot(Some(e))).collect();
            format!(r#"<mrow><mo fence="true">{}</mo>{}<mo fence="true">{}</mo></mrow>"#, esc(beg), parts.join(&mo(sep)), esc(end))
        }
        "func" => format!("<mrow>{}<mo>&#x2061;</mo>{}</mrow>", slot(mchild(n, "fName")), slot(mchild(n, "e"))),
        "acc" => {
            let chr = prop(n, "accPr", "chr").unwrap_or("\u{0302}");
            format!(r#"<mover accent="true">{}<mo>{}</mo></mover>"#, slot(mchild(n, "e")), esc(chr))
        }
        "bar" => {
            if prop(n, "barPr", "pos") == Some("bot") {
                format!(r#"<munder accentunder="true">{}<mo>_</mo></munder>"#, slot(mchild(n, "e")))
            } else {
                format!(r#"<mover accent="true">{}<mo>&#x203E;</mo></mover>"#, slot(mchild(n, "e")))
            }
        }
        "groupChr" => {
            let chr = prop(n, "groupChrPr", "chr").unwrap_or("\u{23DF}");
            if prop(n, "groupChrPr", "pos") == Some("top") {
                format!("<mover>{}<mo>{}</mo></mover>", slot(mchild(n, "e")), esc(chr))
            } else {
                format!("<munder>{}<mo>{}</mo></munder>", slot(mchild(n, "e")), esc(chr))
            }
        }
        "limLow" => format!("<munder>{}{}</munder>", slot(mchild(n, "e")), slot(mchild(n, "lim"))),
        "limUpp" => format!("<mover>{}{}</mover>", slot(mchild(n, "e")), slot(mchild(n, "lim"))),
        "m" => {
            let rows: String = n
                .children()
                .filter(|c| c.has_tag_name((M, "mr")))
                .map(|r| {
                    let cells: String = r.children().filter(|c| c.has_tag_name((M, "e"))).map(|e| format!("<mtd>{}</mtd>", slot(Some(e)))).collect();
                    format!("<mtr>{cells}</mtr>")
                })
                .collect();
            format!("<mtable>{rows}</mtable>")
        }
        "eqArr" => {
            let rows: String = n.children().filter(|c| c.has_tag_name((M, "e"))).map(|e| format!("<mtr><mtd>{}</mtd></mtr>", slot(Some(e)))).collect();
            format!(r#"<mtable columnalign="left">{rows}</mtable>"#)
        }
        "borderBox" => format!(r#"<menclose notation="box">{}</menclose>"#, slot(mchild(n, "e"))),
        "phant" => format!("<mphantom>{}</mphantom>", slot(mchild(n, "e"))),
        // 속성 요소는 그리지 않는다
        name if name.ends_with("Pr") => String::new(),
        // e · num · den · box · oMath 같은 묶음은 안쪽을 잇는다
        _ => format!("<mrow>{}</mrow>", children(n)),
    }
}

/// m:r 글자: 숫자는 mn, 연산 기호는 mo, 나머지 글자는 mi (보통 서체로 지정했으면 그대로)
fn run(r: Node) -> String {
    let text: String = r.children().filter(|c| c.has_tag_name((M, "t"))).filter_map(|t| t.text()).collect();
    let plain = r
        .children()
        .find(|c| c.has_tag_name((M, "rPr")))
        .is_some_and(|p| p.children().any(|c| c.has_tag_name((M, "nor")) || (c.has_tag_name((M, "sty")) && c.attribute((M, "val")) == Some("p"))));
    if plain {
        return format!(r#"<mi mathvariant="normal">{}</mi>"#, esc(&text));
    }
    let mut out = String::new();
    let mut digits = String::new();
    let flush = |out: &mut String, digits: &mut String| {
        if !digits.is_empty() {
            out.push_str(&format!("<mn>{}</mn>", esc(digits)));
            digits.clear();
        }
    };
    for c in text.chars() {
        if c.is_ascii_digit() || (c == '.' && !digits.is_empty()) {
            digits.push(c);
            continue;
        }
        flush(&mut out, &mut digits);
        if c.is_whitespace() {
            out.push_str("<mspace width=\"0.25em\"/>");
        } else if "+-=<>±×÷·∙−∓≠≤≥≈≡∝∞→←↔⇒⇔∈∉⊂⊃⊆⊇∪∩∧∨¬∀∃∂∇%!,;:()[]{}|/*'′″".contains(c) {
            out.push_str(&mo(&c.to_string()));
        } else {
            out.push_str(&format!("<mi>{}</mi>", esc(&c.to_string())));
        }
    }
    flush(&mut out, &mut digits);
    out
}

#[cfg(test)]
mod tests {
    use roxmltree::Document;

    #[test]
    fn converts_fraction_and_power() {
        let xml = r#"<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><m:f><m:num><m:r><m:t>a</m:t></m:r></m:num><m:den><m:sSup><m:e><m:r><m:t>x</m:t></m:r></m:e><m:sup><m:r><m:t>2</m:t></m:r></m:sup></m:sSup></m:den></m:f></m:oMath>"#;
        let doc = Document::parse(xml).unwrap();
        let out = super::to_mathml(doc.root_element());
        assert!(out.contains("<mfrac><mrow><mi>a</mi></mrow><mrow><msup><mrow><mi>x</mi></mrow><mrow><mn>2</mn></mrow></msup></mrow></mfrac>"), "{out}");
    }
}
