//! 본 제품은 한글과컴퓨터의 글 문서 파일(.hwp) 공개 문서를 참고하여 개발하였습니다.
//!
//! 새 DOCX 쓰기.
//!
//! 서식은 이름 있는 스타일 없이 문단 · 글자마다 직접 적는다 (모델이 이미 다 합친 값만 갖고 있다).
//! 요소 순서는 스키마가 정한 순서를 지켜야 한다. Word는 순서가 어긋난 파일을 깨진 것으로 본다.

use super::prepare::{has_content, lone_table};
use super::*;
use crate::formats::common::format_number;
use crate::formats::docx::{geom_kind, word_format_name};
use std::collections::{BTreeMap, HashMap};
use std::io::{Cursor, Write};
use zip::write::SimpleFileOptions;
use zip::ZipWriter;

const NS: &str = r#"xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape" xmlns:wpg="http://schemas.microsoft.com/office/word/2010/wordprocessingGroup""#;
const HEAD: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>"#;
const REL: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
/// 표와 표 사이처럼 Word가 꼭 문단을 두어야 하는 자리에 넣는, 자리를 거의 차지하지 않는 빈 문단
const TINY_PPR: &str = r#"<w:snapToGrid w:val="0"/><w:spacing w:before="0" w:after="0" w:line="20" w:lineRule="exact"/>"#;
const TINY_RPR: &str = r#"<w:rPr><w:sz w:val="2"/><w:szCs w:val="2"/></w:rPr>"#;

pub(super) fn write(work: &Work) -> Result<Vec<u8>, String> {
    let mut d = Docx {
        w: work,
        notes: [Vec::new(), Vec::new()],
        next_id: 1,
        lists: Vec::new(),
        marker_widths: marker_widths(work),
        seq: HashMap::new(),
        parts: Vec::new(),
        even_odd: false,
        main: Rels::default(),
    };
    d.even_odd = work.secs.iter().any(needs_even_odd);
    let body = d.body();
    d.pack(body)
}

/// 부분 하나의 관계들 (rIdN은 1부터)
#[derive(Default, Clone)]
struct Rels(Vec<(String, String, bool)>);

impl Rels {
    fn add(&mut self, kind: &str, target: &str, external: bool) -> String {
        let item = (kind.to_string(), target.to_string(), external);
        let i = self.0.iter().position(|x| *x == item).unwrap_or_else(|| {
            self.0.push(item);
            self.0.len() - 1
        });
        format!("rId{}", i + 1)
    }

    fn xml(&self) -> String {
        let items: String = self
            .0
            .iter()
            .enumerate()
            .map(|(i, (kind, target, ext))| {
                format!(r#"<Relationship Id="rId{}" Type="{REL}/{kind}" Target="{}"{}/>"#, i + 1, escape_attr(target), if *ext { r#" TargetMode="External""# } else { "" })
            })
            .collect();
        format!(r#"{HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">{items}</Relationships>"#)
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Place {
    Body,
    HeaderFooter,
    Note,
    TextBox,
}

/// 쓰고 있는 자리
struct Cx<'s> {
    sec: &'s Sec,
    place: Place,
    /// 글이 흐르는 폭 (HWPUNIT)
    width: i32,
    /// 이 구역 쪽 번호 모양
    page_format: NumberFormat,
    rels: Rels,
}

struct Part {
    path: String,
    xml: String,
    rels: Rels,
    kind: &'static str,
}

#[derive(Clone, PartialEq)]
enum ListKey {
    Def(String),
    Bullet(String),
}

struct Docx<'a> {
    w: &'a Work<'a>,
    /// 각주 · 미주 (내용, 순서대로)
    notes: [Vec<String>; 2],
    next_id: u32,
    /// 쓰인 목록 (자리 + 1이 numId)
    lists: Vec<ListKey>,
    marker_widths: HashMap<(String, u32), i32>,
    /// 그림 · 표 · 수식 번호 (번호가 적혀 있지 않은 것을 셀 때)
    seq: HashMap<&'static str, u32>,
    parts: Vec<Part>,
    even_odd: bool,
    main: Rels,
}

fn needs_even_odd(s: &Sec) -> bool {
    s.headers.iter().chain(&s.footers).any(|h| matches!(h.apply, PageApply::Even | PageApply::Odd))
        || s.page_number.as_ref().is_some_and(|p| page_number_side(p.position).1)
        || s.decor.master_pages.iter().any(|m| matches!(m.apply, MasterApply::Even | MasterApply::Odd))
}

/// (위쪽인가, 짝수 · 홀수 쪽이 다른가)
fn page_number_side(p: PageNumberPosition) -> (bool, bool) {
    use PageNumberPosition::*;
    match p {
        TopLeft | TopCenter | TopRight => (true, false),
        OutsideTop | InsideTop => (true, true),
        BottomLeft | BottomCenter | BottomRight => (false, false),
        OutsideBottom | InsideBottom => (false, true),
    }
}

/// 목록 · 수준마다 가장 넓은 번호 글자의 폭 (한글 문단은 번호 폭만큼 둘째 줄이 저절로 들어간다)
fn marker_widths(w: &Work) -> HashMap<(String, u32), i32> {
    let mut out = HashMap::new();
    if w.origin == Origin::Docx {
        return out;
    }
    for s in &w.secs {
        s.each(&mut |p| {
            let style = w.para(p.style);
            let (key, text) = match (&style.bullet, &style.list, &p.marker) {
                (Some(b), _, _) => ((b.clone(), 0), b.as_str()),
                (None, Some(l), Some(m)) => ((l.id.clone(), l.level), m.as_str()),
                _ => return,
            };
            let chr = w.chr(p.char_style);
            let width = (layout::text_width(text, chr) + chr.size * 50.0) as i32;
            let e = out.entry(key).or_insert(0);
            *e = width.max(*e);
        });
    }
    out
}

fn tw(v: i32) -> i32 {
    (v as f32 / 5.0).round() as i32
}

fn emu(v: i32) -> i64 {
    v as i64 * 127
}

fn hex(c: &str) -> &str {
    c.trim_start_matches('#')
}

const HIGHLIGHTS: &[(&str, &str)] = &[
    ("#FFFF00", "yellow"),
    ("#00FF00", "green"),
    ("#00FFFF", "cyan"),
    ("#FF00FF", "magenta"),
    ("#0000FF", "blue"),
    ("#FF0000", "red"),
    ("#000080", "darkBlue"),
    ("#008080", "darkCyan"),
    ("#008000", "darkGreen"),
    ("#800080", "darkMagenta"),
    ("#800000", "darkRed"),
    ("#808000", "darkYellow"),
    ("#808080", "darkGray"),
    ("#C0C0C0", "lightGray"),
    ("#000000", "black"),
    ("#FFFFFF", "white"),
];

fn border_xml(name: &str, b: Option<&Border>, space: i32, none: bool) -> String {
    let Some(b) = b else {
        return if none { format!(r#"<w:{name} w:val="nil"/>"#) } else { String::new() };
    };
    let val = match b.style {
        BorderStyle::Solid => "single",
        BorderStyle::Dashed => "dashed",
        BorderStyle::Dotted => "dotted",
        BorderStyle::Double => "double",
    };
    let sz = ((b.width / 25.4 * 72.0 * 8.0).round() as i32).clamp(2, 96);
    format!(r#"<w:{name} w:val="{val}" w:sz="{sz}" w:space="{}" w:color="{}"/>"#, (space as f32 / 100.0).round().clamp(0.0, 31.0), hex(&b.color))
}

impl<'a> Docx<'a> {
    fn id(&mut self) -> u32 {
        self.next_id += 1;
        self.next_id
    }

    // ───── 글자 서식 ─────

    fn rpr_inner(&self, id: u32, mark: Option<&str>, text: &str, raised: bool) -> String {
        let s = self.w.chr(id);
        let (latin, east) = self.w.fonts(s);
        let (latin, east) = (escape_attr(latin), escape_attr(east));
        let hint = if text.chars().any(layout::is_wide) { r#" w:hint="eastAsia""# } else { "" };
        let mut x = format!(r#"<w:rFonts{hint} w:ascii="{latin}" w:hAnsi="{latin}" w:eastAsia="{east}" w:cs="{latin}"/>"#);
        let mut on = |yes: bool, tags: &str| {
            if yes {
                x.push_str(tags);
            }
        };
        on(s.bold, "<w:b/><w:bCs/>");
        on(s.italic, "<w:i/><w:iCs/>");
        on(s.caps, "<w:caps/>");
        on(s.small_caps, "<w:smallCaps/>");
        on(s.strike, "<w:strike/>");
        on(s.outline, "<w:outline/>");
        on(s.text_shadow.is_some(), "<w:shadow/>");
        on(s.emboss, "<w:emboss/>");
        on(s.engrave, "<w:imprint/>");
        x.push_str(&format!(r#"<w:color w:val="{}"/>"#, hex(&s.color)));
        let spacing = (s.size * 20.0 * s.letter_spacing as f32 / 100.0).round() as i32;
        if spacing != 0 {
            x.push_str(&format!(r#"<w:spacing w:val="{spacing}"/>"#));
        }
        if s.ratio != 100 {
            x.push_str(&format!(r#"<w:w w:val="{}"/>"#, s.ratio.clamp(1, 600)));
        }
        let size = ((s.size * 2.0).round() as i32).clamp(2, 3276);
        x.push_str(&format!(r#"<w:sz w:val="{size}"/><w:szCs w:val="{size}"/>"#));
        let name = mark.and_then(|m| HIGHLIGHTS.iter().find(|h| h.0.eq_ignore_ascii_case(m))).map(|h| h.1);
        if let Some(n) = name {
            x.push_str(&format!(r#"<w:highlight w:val="{n}"/>"#));
        }
        if s.underline {
            let val = match s.underline_style.as_deref() {
                Some("double") => "double",
                Some("thick") => "thick",
                Some("dotted") => "dotted",
                Some("dashed") => "dash",
                Some("wavy") => "wave",
                _ => "single",
            };
            let color = s.underline_color.as_deref().map(|c| format!(r#" w:color="{}""#, hex(c))).unwrap_or_default();
            x.push_str(&format!(r#"<w:u w:val="{val}"{color}/>"#));
        }
        // 형광펜 16색에 없는 색은 글자 바탕색으로
        if let Some(c) = mark.filter(|_| name.is_none()).or(s.shade.as_deref()) {
            x.push_str(&format!(r#"<w:shd w:val="clear" w:color="auto" w:fill="{}"/>"#, hex(c)));
        }
        if raised || s.superscript {
            x.push_str(r#"<w:vertAlign w:val="superscript"/>"#);
        } else if s.subscript {
            x.push_str(r#"<w:vertAlign w:val="subscript"/>"#);
        }
        if let Some(e) = &s.emphasis {
            let v = match e.as_str() {
                "sesame" => "comma",
                "circle" => "circle",
                "under-dot" => "underDot",
                _ => "dot",
            };
            x.push_str(&format!(r#"<w:em w:val="{v}"/>"#));
        }
        x
    }

    fn rpr(&self, id: u32, mark: Option<&str>, text: &str) -> String {
        format!("<w:rPr>{}</w:rPr>", self.rpr_inner(id, mark, text, false))
    }

    /// 글을 담은 글자 묶음
    fn text_run(&self, id: u32, mark: Option<&str>, text: &str) -> String {
        if text.is_empty() {
            return String::new();
        }
        let parts: Vec<String> = text.split('\u{2011}').map(|t| if t.is_empty() { String::new() } else { format!(r#"<w:t xml:space="preserve">{}</w:t>"#, escape(t)) }).collect();
        format!("<w:r>{}{}</w:r>", self.rpr(id, mark, text), parts.join("<w:noBreakHyphen/>"))
    }

    fn field(&self, id: u32, instr: &str, result: &str) -> String {
        let rpr = self.rpr(id, None, result);
        format!(
            r#"<w:r>{rpr}<w:fldChar w:fldCharType="begin"/></w:r><w:r>{rpr}<w:instrText xml:space="preserve"> {instr} </w:instrText></w:r><w:r>{rpr}<w:fldChar w:fldCharType="separate"/></w:r><w:r>{rpr}<w:t>{}</w:t></w:r><w:r>{rpr}<w:fldChar w:fldCharType="end"/></w:r>"#,
            escape(result)
        )
    }

    // ───── 문단 서식 ─────

    /// w:pPr 안쪽 (sectPr은 부르는 쪽이 덧붙인다)
    fn ppr(&mut self, p: &Paragraph, cx: &Cx) -> String {
        let s = self.w.para(p.style);
        let mut x = String::new();
        if cx.place == Place::Body && (p.page_break || s.page_break_before) {
            x.push_str("<w:pageBreakBefore/>");
        }
        x.push_str(r#"<w:widowControl w:val="0"/>"#);
        let (mut left, mut first) = self.w.indent_word(s);
        // 목록
        let mut numbered = None;
        if let Some(b) = &s.bullet {
            numbered = Some((ListKey::Bullet(b.clone()), 0, (b.clone(), 0)));
        } else if let Some((id, level, def)) = self.w.list_of(s, cx.sec) {
            let level = level.min(def.levels.len().clamp(1, 9) as u32 - 1);
            let key = s.list.as_ref().map(|l| (l.id.clone(), l.level)).unwrap_or_default();
            numbered = Some((ListKey::Def(id.to_string()), level, key));
        }
        let outline = s.list.as_ref().filter(|l| l.id == "outline").map(|l| l.level.min(8));
        if let Some((key, level, widths)) = numbered {
            let num = self.lists.iter().position(|k| *k == key).unwrap_or_else(|| {
                self.lists.push(key);
                self.lists.len() - 1
            }) + 1;
            x.push_str(&format!(r#"<w:numPr><w:ilvl w:val="{level}"/><w:numId w:val="{num}"/></w:numPr>"#));
            if let Some(&need) = self.marker_widths.get(&widths) {
                // 번호 뒤 글이 시작할 자리를 번호 폭에 맞춘다
                let start = left + first;
                let hang = (-first).max(need);
                left = start + hang;
                first = -hang;
            }
        }
        if let Some(f) = self.w.fill(s.border_fill).filter(|f| !blank_fill(f)) {
            let [t, r, b, l] = s.border_offset;
            let sides = border_xml("top", f.top.as_ref(), t, false) + &border_xml("left", f.left.as_ref(), l, false) + &border_xml("bottom", f.bottom.as_ref(), b, false) + &border_xml("right", f.right.as_ref(), r, false);
            if !sides.is_empty() {
                x.push_str(&format!("<w:pBdr>{sides}</w:pBdr>"));
            }
            if let Some(c) = &f.background {
                x.push_str(&format!(r#"<w:shd w:val="clear" w:color="auto" w:fill="{}"/>"#, hex(c)));
            }
        }
        let mut tabs: BTreeMap<i32, String> = BTreeMap::new();
        for t in &s.tabs {
            let pos = tw(t.pos + s.left);
            tabs.insert(pos, tab_xml(t.kind, pos, t.leader));
        }
        if s.auto_tab_right {
            let pos = tw(cx.width - s.right);
            tabs.entry(pos).or_insert_with(|| tab_xml(TabKind::Right, pos, None));
        }
        if !tabs.is_empty() {
            x.push_str(&format!("<w:tabs>{}</w:tabs>", tabs.into_values().collect::<String>()));
        }
        // 한글은 한글과 영문 · 숫자 사이를 벌리지 않는다
        if self.w.origin != Origin::Docx {
            x.push_str(r#"<w:autoSpaceDE w:val="0"/><w:autoSpaceDN w:val="0"/>"#);
        }
        x.push_str(r#"<w:snapToGrid w:val="0"/>"#);
        let inline_object = p.inlines.iter().any(|i| matches!(i, Inline::Shape(s) if s.placement.is_none()) || matches!(i, Inline::Equation(_)));
        let biggest = || {
            let sizes = p.inlines.iter().filter_map(|i| match i {
                Inline::Text { style, .. } => Some(self.w.chr(*style).size),
                _ => None,
            });
            (sizes.fold(self.w.chr(p.char_style).size, f32::max) * 100.0) as i32
        };
        let (line, rule) = match s.line_spacing {
            LineSpacing::Percent(v) => (v * 2, "auto"),
            LineSpacing::Multiple(v) => (v * 240 / 100, "auto"),
            // 고정 줄 높이에 걸린 그림은 잘려 보인다
            LineSpacing::Fixed(v) => (tw(v), if inline_object { "atLeast" } else { "exact" }),
            LineSpacing::AtLeast(v) => (tw(v), "atLeast"),
            LineSpacing::BetweenLines(v) => {
                self.w.notes.add("줄 사이 여백으로 정한 줄 간격 {}곳은 최소 줄 간격으로 바꿨습니다");
                (tw(biggest() + v), "atLeast")
            }
        };
        x.push_str(&format!(
            r#"<w:spacing w:before="{}" w:after="{}" w:line="{}" w:lineRule="{rule}"/>"#,
            tw(s.before).max(0),
            tw(s.after).max(0),
            line.max(1)
        ));
        let first = if first < 0 { format!(r#"w:hanging="{}""#, tw(-first)) } else { format!(r#"w:firstLine="{}""#, tw(first)) };
        x.push_str(&format!(r#"<w:ind w:left="{}" w:right="{}" {first}/>"#, tw(left), tw(s.right)));
        x.push_str(&format!(r#"<w:jc w:val="{}"/>"#, align_name(s.align)));
        if let Some(l) = outline {
            x.push_str(&format!(r#"<w:outlineLvl w:val="{l}"/>"#));
        }
        x
    }

    // ───── 블록 ─────

    fn tiny(&self, page_break: bool, sect: &str) -> String {
        let br = if page_break { "<w:pageBreakBefore/>" } else { "" };
        format!("<w:p><w:pPr>{br}{TINY_PPR}{TINY_RPR}{sect}</w:pPr></w:p>")
    }

    /// 문단 목록. 마지막은 언제나 문단이다 (구역 설정 · 칸의 끝이 문단이어야 한다). sect는 그 문단에 붙인다.
    fn blocks(&mut self, ps: &[Paragraph], cx: &mut Cx, sect: &str) -> String {
        let mut x = String::new();
        let mut after_table = false;
        for (i, p) in ps.iter().enumerate() {
            if lone_table(p) {
                let page_break = cx.place == Place::Body && p.page_break;
                if after_table || page_break {
                    x.push_str(&self.tiny(page_break, ""));
                }
                for item in &p.inlines {
                    if let Inline::Table(t) = item {
                        x.push_str(&self.table(t, p, cx));
                    }
                }
                after_table = true;
                continue;
            }
            let last = i + 1 == ps.len();
            x.push_str(&self.paragraph(p, cx, if last { sect } else { "" }));
            after_table = false;
        }
        if after_table || ps.is_empty() {
            x.push_str(&self.tiny(false, sect));
        }
        x
    }

    fn paragraph(&mut self, p: &Paragraph, cx: &mut Cx, sect: &str) -> String {
        let ppr = self.ppr(p, cx);
        let mark = self.rpr(p.char_style, None, "");
        let mut tail = String::new();
        let runs = self.runs(&p.inlines, cx, &mut tail);
        if tail.is_empty() {
            return format!("<w:p><w:pPr>{ppr}{mark}{sect}</w:pPr>{runs}</w:p>");
        }
        // 글상자 안의 글상자에서 꺼낸 문단들이 뒤따른다
        let end = if sect.is_empty() { String::new() } else { self.tiny(false, sect) };
        format!("<w:p><w:pPr>{ppr}{mark}</w:pPr>{runs}</w:p>{tail}{end}")
    }

    fn runs(&mut self, inlines: &[Inline], cx: &mut Cx, tail: &mut String) -> String {
        let mut x = String::new();
        let mut open: Option<&str> = None;
        for i in inlines {
            let link = match i {
                Inline::Text { link, .. } => link.as_deref(),
                Inline::Tab { .. } | Inline::LineBreak => open,
                _ => None,
            };
            if link != open {
                if open.is_some() {
                    x.push_str("</w:hyperlink>");
                }
                if let Some(url) = link {
                    let id = cx.rels.add("hyperlink", url, true);
                    x.push_str(&format!(r#"<w:hyperlink r:id="{id}" w:history="1">"#));
                }
                open = link;
            }
            x.push_str(&self.inline(i, cx, tail));
        }
        if open.is_some() {
            x.push_str("</w:hyperlink>");
        }
        x
    }

    fn inline(&mut self, i: &Inline, cx: &mut Cx, tail: &mut String) -> String {
        match i {
            Inline::Text { style, text, mark, .. } => self.text_run(*style, mark.as_deref(), text),
            Inline::Tab { style } => format!("<w:r>{}<w:tab/></w:r>", self.rpr(*style, None, "")),
            Inline::LineBreak => "<w:r><w:br/></w:r>".into(),
            // 표는 준비 단계에서 제 문단으로 떼어 놓았다
            Inline::Table(_) => String::new(),
            Inline::Shape(s) => {
                if cx.place == Place::TextBox {
                    return self.shape_in_box(s, cx, tail);
                }
                let d = self.drawing(s, cx);
                format!("<w:r>{d}</w:r>")
            }
            Inline::AutoNumber { style, kind, format, number, prefix, suffix, .. } => self.auto_number(*style, *kind, *format, *number, prefix, suffix, cx),
            Inline::Note { style, endnote, paragraphs, .. } => self.note(*style, *endnote, paragraphs, cx),
            Inline::Equation(e) => {
                if e.placement.is_some() {
                    self.w.notes.add("떠 있는 수식 {}개는 글 안에 놓았습니다");
                }
                let size = ((e.font_size as f32 / 50.0).round() as i32).max(2);
                let rpr = format!(r#"<w:rPr><w:rFonts w:ascii="Cambria Math" w:hAnsi="Cambria Math"/><w:color w:val="{}"/><w:sz w:val="{size}"/><w:szCs w:val="{size}"/></w:rPr>"#, hex(&e.color));
                let body = equation::to_omml(e, &rpr);
                if body.is_empty() { String::new() } else { format!("<m:oMath>{body}</m:oMath>") }
            }
            Inline::Hidden { show: Some(Shown::Dutmal { style, main, sub, below }), .. } => {
                if *below {
                    self.w.notes.add("본말 아래에 놓인 덧말 {}개는 위로 옮겼습니다");
                }
                let size = (self.w.chr(*style).size * 2.0).round() as i32;
                let small = (size / 2).max(2);
                let rpr = self.rpr(*style, None, main);
                let rt = format!(r#"<w:rPr><w:sz w:val="{small}"/><w:szCs w:val="{small}"/></w:rPr>"#);
                format!(
                    r#"<w:r>{rpr}<w:ruby><w:rubyPr><w:rubyAlign w:val="center"/><w:hps w:val="{small}"/><w:hpsRaise w:val="{}"/><w:hpsBaseText w:val="{size}"/><w:lid w:val="ko-KR"/></w:rubyPr><w:rt><w:r>{rt}<w:t>{}</w:t></w:r></w:rt><w:rubyBase><w:r>{rpr}<w:t>{}</w:t></w:r></w:rubyBase></w:ruby></w:r>"#,
                    (size - 2).max(2),
                    escape(sub),
                    escape(main)
                )
            }
            Inline::Hidden { show: Some(Shown::Compose { style, text, circle, .. }), .. } => {
                let number = text.parse::<u32>().ok().filter(|n| (1..=20).contains(n) && circle == "SHAPE_CIRCLE");
                let shown = match number {
                    Some(n) => format_number(n, NumberFormat::CircledDigit),
                    None => {
                        self.w.notes.add("글자 겹치기 {}개는 겹치지 않은 글자로 옮겼습니다");
                        text.clone()
                    }
                };
                self.text_run(*style, None, &shown)
            }
            Inline::Hidden { .. } => String::new(),
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn auto_number(&mut self, style: u32, kind: AutoNumberKind, format: NumberFormat, number: u32, prefix: &str, suffix: &str, cx: &Cx) -> String {
        let around = |d: &Self, mid: String| d.text_run(style, None, prefix) + &mid + &d.text_run(style, None, suffix);
        let mut seq = |name: &'static str| {
            let n = self.seq.entry(name).or_insert(0);
            *n = if number > 0 { number } else { *n + 1 };
            (name, *n)
        };
        let (name, n) = match kind {
            AutoNumberKind::Page => {
                let switch = match format {
                    f if f == cx.page_format => "",
                    NumberFormat::RomanUpper => " \\* ROMAN",
                    NumberFormat::RomanLower => " \\* roman",
                    NumberFormat::LatinUpper => " \\* ALPHABETIC",
                    NumberFormat::LatinLower => " \\* alphabetic",
                    NumberFormat::Digit => " \\* Arabic",
                    _ => "",
                };
                return around(self, self.field(style, &format!("PAGE{switch}"), "1"));
            }
            AutoNumberKind::TotalPages => return around(self, self.field(style, "NUMPAGES", "1")),
            AutoNumberKind::Footnote | AutoNumberKind::Endnote => {
                if cx.place != Place::Note {
                    return around(self, self.text_run(style, None, &format_number(number, format)));
                }
                let tag = if matches!(kind, AutoNumberKind::Endnote) { "endnoteRef" } else { "footnoteRef" };
                // Word는 주석 번호를 위 첨자 숫자로만 쓴다
                return format!("<w:r><w:rPr>{}</w:rPr><w:{tag}/></w:r>", self.rpr_inner(style, None, "", true));
            }
            AutoNumberKind::Picture => seq("그림"),
            AutoNumberKind::Table => seq("표"),
            AutoNumberKind::Equation => seq("수식"),
        };
        let shown = format_number(n, format);
        around(self, self.field(style, &format!("SEQ {name} \\* ARABIC"), &shown))
    }

    fn note(&mut self, style: u32, endnote: bool, paragraphs: &[Paragraph], cx: &Cx) -> String {
        if cx.place != Place::Body {
            self.w.notes.add("머리말 · 글상자 안의 주석 {}개는 글 안에 풀어 썼습니다");
            let mut text = String::new();
            each_paragraph(paragraphs, &mut |p| {
                for i in &p.inlines {
                    if let Inline::Text { text: t, .. } = i {
                        text.push_str(t);
                    }
                }
                text.push(' ');
            });
            return self.text_run(style, None, &format!(" ({})", text.trim()));
        }
        let tag = if endnote { "endnote" } else { "footnote" };
        let id = self.notes[endnote as usize].len() + 1;
        self.notes[endnote as usize].push(String::new());
        let mut inner = Cx { sec: cx.sec, place: Place::Note, width: cx.sec.body_width(), page_format: cx.page_format, rels: Rels::default() };
        let numbered = paragraphs
            .first()
            .is_some_and(|p| p.inlines.iter().any(|i| matches!(i, Inline::AutoNumber { kind: AutoNumberKind::Footnote | AutoNumberKind::Endnote, .. })));
        if self.w.origin != Origin::Docx {
            self.w.notes.add("주석 번호 {}개는 Word 방식(위 첨자 숫자)으로 바꿨습니다");
        }
        // 번호 없는 주석은 Word처럼 앞에 번호를 단다
        let mut ps = paragraphs.to_vec();
        if ps.is_empty() {
            ps.push(Paragraph::new(0, style, false, vec![]));
        }
        if !numbered {
            let chr = ps[0].char_style;
            let kind = if endnote { AutoNumberKind::Endnote } else { AutoNumberKind::Footnote };
            ps[0].inlines.insert(0, Inline::AutoNumber { style: chr, kind, format: NumberFormat::Digit, number: 0, prefix: String::new(), suffix: String::new(), src: None });
            ps[0].inlines.insert(1, Inline::Text { style: chr, text: " ".into(), link: None, mark: None });
        }
        let body = self.blocks(&ps, &mut inner, "");
        self.notes[endnote as usize][id - 1] = format!(r#"<w:{tag} w:id="{id}">{}</w:{tag}>"#, localize(&body, &inner.rels, self, endnote));
        format!("<w:r><w:rPr>{}</w:rPr><w:{tag}Reference w:id=\"{id}\"/></w:r>", self.rpr_inner(style, None, "", true))
    }

    // ───── 표 ─────

    fn table(&mut self, t: &Table, p: &Paragraph, cx: &mut Cx) -> String {
        let (cols, at) = cell_columns(t);
        let widths = column_widths(t, cols, &at);
        // 반올림한 너비의 합이 어긋나지 않게 자리마다 반올림한다
        let edges: Vec<i32> = std::iter::once(0)
            .chain(widths.iter().scan(0, |x, w| {
                *x += w;
                Some(tw(*x))
            }))
            .collect();
        let style = self.w.para(p.style);
        let (left, first) = self.w.indent_hwp(style);
        let left = left + first.max(0);
        let jc = match style.align {
            Align::Center => r#"<w:jc w:val="center"/>"#,
            Align::Right => r#"<w:jc w:val="right"/>"#,
            _ => "",
        };
        let ind = if jc.is_empty() && left != 0 { format!(r#"<w:tblInd w:w="{}" w:type="dxa"/>"#, tw(left)) } else { String::new() };
        let mut x = format!(
            r#"<w:tbl><w:tblPr><w:tblW w:w="{}" w:type="dxa"/>{jc}{ind}<w:tblLayout w:type="fixed"/><w:tblCellMar><w:left w:w="0" w:type="dxa"/><w:right w:w="0" w:type="dxa"/></w:tblCellMar><w:tblLook w:val="0000" w:firstRow="0" w:lastRow="0" w:firstColumn="0" w:lastColumn="0" w:noHBand="0" w:noVBand="0"/></w:tblPr><w:tblGrid>{}</w:tblGrid>"#,
            edges[cols],
            edges.windows(2).map(|e| format!(r#"<w:gridCol w:w="{}"/>"#, e[1] - e[0])).collect::<String>()
        );
        let heights = row_heights(t);
        // 자리 → (행, 칸 번호)
        let mut owner: Vec<Vec<Option<(usize, usize)>>> = vec![vec![None; cols]; t.rows.len()];
        for (r, row) in t.rows.iter().enumerate() {
            for (k, c) in row.iter().enumerate() {
                for line in owner.iter_mut().skip(r).take(c.row_span as usize) {
                    for slot in line.iter_mut().skip(at[r][k]).take(c.col_span as usize) {
                        *slot = Some((r, k));
                    }
                }
            }
        }
        for (r, line) in owner.iter().enumerate() {
            x.push_str("<w:tr><w:trPr>");
            if heights[r] > 0 {
                x.push_str(&format!(r#"<w:trHeight w:val="{}" w:hRule="atLeast"/>"#, tw(heights[r]).max(1)));
            }
            if r < t.repeat_rows {
                x.push_str("<w:tblHeader/>");
            }
            x.push_str("</w:trPr>");
            let mut c = 0;
            while c < cols {
                let Some((or, ok)) = line[c] else {
                    c += 1;
                    continue;
                };
                let cell = &t.rows[or][ok];
                let span = cell.col_span as usize;
                x.push_str(&self.cell(cell, or == r, edges[c + span] - edges[c], cx));
                c += span;
            }
            x.push_str("</w:tr>");
        }
        x.push_str("</w:tbl>");
        x
    }

    fn cell(&mut self, c: &Cell, first: bool, width: i32, cx: &mut Cx) -> String {
        let mut x = format!(r#"<w:tc><w:tcPr><w:tcW w:w="{width}" w:type="dxa"/>"#);
        if c.col_span > 1 {
            x.push_str(&format!(r#"<w:gridSpan w:val="{}"/>"#, c.col_span));
        }
        if c.row_span > 1 {
            x.push_str(if first { r#"<w:vMerge w:val="restart"/>"# } else { "<w:vMerge/>" });
        }
        let f = self.w.fill(c.border_fill);
        let side = |name: &str, get: fn(&BorderFill) -> &Option<Border>| border_xml(name, f.and_then(|f| get(f).as_ref()), 0, true);
        x.push_str("<w:tcBorders>");
        x.push_str(&(side("top", |f| &f.top) + &side("left", |f| &f.left) + &side("bottom", |f| &f.bottom) + &side("right", |f| &f.right)));
        for (name, b) in [("tl2br", f.and_then(|f| f.back_slash.as_ref())), ("tr2bl", f.and_then(|f| f.slash.as_ref()))] {
            x.push_str(&border_xml(name, b, 0, false));
        }
        x.push_str("</w:tcBorders>");
        if let Some(bg) = f.and_then(|f| f.background.as_deref()) {
            x.push_str(&format!(r#"<w:shd w:val="clear" w:color="auto" w:fill="{}"/>"#, hex(bg)));
        }
        let [t, r, b, l] = c.padding.map(|v| tw(v).max(0));
        x.push_str(&format!(
            r#"<w:tcMar><w:top w:w="{t}" w:type="dxa"/><w:left w:w="{l}" w:type="dxa"/><w:bottom w:w="{b}" w:type="dxa"/><w:right w:w="{r}" w:type="dxa"/></w:tcMar><w:vAlign w:val="{}"/></w:tcPr>"#,
            match c.v_align {
                VAlign::Top => "top",
                VAlign::Middle => "center",
                VAlign::Bottom => "bottom",
            }
        ));
        if first {
            let outer = std::mem::replace(&mut cx.width, (c.width - c.padding[1] - c.padding[3]).max(500));
            // 칸 안의 쪽 나누기는 뜻이 없다
            let place = cx.place;
            let body = self.blocks(&without_breaks(&c.paragraphs), cx, "");
            cx.place = place;
            cx.width = outer;
            x.push_str(&body);
        } else {
            x.push_str(&self.tiny(false, ""));
        }
        x.push_str("</w:tc>");
        x
    }

    // ───── 그림 · 도형 ─────

    /// 글상자 안에는 도형을 넣을 수 없다 (그림만 된다): 글은 문단으로 꺼내고 나머지는 알린다
    fn shape_in_box(&mut self, s: &Shape, cx: &mut Cx, tail: &mut String) -> String {
        if matches!(s.kind, ShapeKind::Picture { .. }) {
            if s.placement.is_some() {
                self.w.notes.add("글상자 안에 떠 있는 그림 {}개는 글 안에 놓았습니다");
            }
            let mut s = s.clone();
            s.placement = None;
            let d = self.drawing(&s, cx);
            return format!("<w:r>{d}</w:r>");
        }
        self.w.notes.add("글상자 안의 글상자 · 도형 {}개는 안의 글만 옮겼습니다");
        let mut ps = Vec::new();
        fn texts(s: &Shape, out: &mut Vec<Paragraph>) {
            if let Some(t) = &s.text {
                out.extend(t.paragraphs.iter().cloned());
            }
            if let ShapeKind::Group { children } = &s.kind {
                children.iter().for_each(|c| texts(c, out));
            }
        }
        texts(s, &mut ps);
        if has_content(&ps) {
            tail.push_str(&self.blocks(&ps, cx, ""));
        }
        String::new()
    }

    fn drawing(&mut self, s: &Shape, cx: &mut Cx) -> String {
        let (w, h) = (emu(s.width.max(0)), emu(s.height.max(0)));
        let id = self.id();
        let (body, uri, requires) = self.graphic(s, cx, None);
        let graphic = format!(r#"<a:graphic><a:graphicData uri="{uri}">{body}</a:graphicData></a:graphic>"#);
        let name = match s.kind {
            ShapeKind::Picture { .. } => "그림",
            ShapeKind::Group { .. } => "묶음",
            _ if s.text.is_some() => "글상자",
            _ => "도형",
        };
        let doc_pr = format!(r#"<wp:docPr id="{id}" name="{name} {id}"/><wp:cNvGraphicFramePr/>"#);
        let x = match &s.placement {
            None => format!(r#"<w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="{w}" cy="{h}"/><wp:effectExtent l="0" t="0" r="0" b="0"/>{doc_pr}{graphic}</wp:inline></w:drawing>"#),
            Some(p) => {
                let page = &cx.sec.page;
                let m = &page.margin;
                let (horz, base_w) = match p.horz_rel {
                    RelTo::Paper => ("page", page.width),
                    RelTo::Page => ("margin", cx.sec.body_width()),
                    _ => ("column", cx.width),
                };
                let (vert, base_h) = match p.vert_rel {
                    RelTo::Paper => ("page", page.height),
                    RelTo::Page => ("margin", page.height - m.top - m.header - m.bottom - m.footer),
                    _ => ("paragraph", 0),
                };
                let pos = |align: PosAlign, off: i32, base: i32, size: i32, names: [&str; 2]| match align {
                    PosAlign::Center if off == 0 && base > 0 => "<wp:align>center</wp:align>".to_string(),
                    PosAlign::End if off == 0 && base > 0 => format!("<wp:align>{}</wp:align>", names[1]),
                    PosAlign::Center if base > 0 => offset((base - size) / 2 + off),
                    PosAlign::End if base > 0 => offset(base - size - off),
                    _ => offset(off),
                };
                let (wrap, behind) = match p.wrap {
                    TextWrap::Square => (r#"<wp:wrapSquare wrapText="bothSides"/>"#, 0),
                    TextWrap::TopAndBottom => ("<wp:wrapTopAndBottom/>", 0),
                    TextWrap::BehindText => ("<wp:wrapNone/>", 1),
                    TextWrap::InFrontOfText => ("<wp:wrapNone/>", 0),
                };
                format!(
                    r#"<w:drawing><wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="{}" behindDoc="{behind}" locked="0" layoutInCell="1" allowOverlap="1"><wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="{horz}">{}</wp:positionH><wp:positionV relativeFrom="{vert}">{}</wp:positionV><wp:extent cx="{w}" cy="{h}"/><wp:effectExtent l="0" t="0" r="0" b="0"/>{wrap}{doc_pr}{graphic}</wp:anchor></w:drawing>"#,
                    251658240 + id,
                    pos(p.horz_align, p.x, base_w, s.width, ["left", "right"]),
                    pos(p.vert_align, p.y, base_h, s.height, ["top", "bottom"]),
                )
            }
        };
        match requires {
            Some(r) => format!(r#"<mc:AlternateContent><mc:Choice Requires="{r}">{x}</mc:Choice></mc:AlternateContent>"#),
            None => x,
        }
    }

    /// 도형 하나의 XML: (내용, 종류 주소, 필요한 이름공간). at은 묶음 안 자리.
    fn graphic(&mut self, s: &Shape, cx: &mut Cx, at: Option<(i32, i32)>) -> (String, &'static str, Option<&'static str>) {
        let (w, h) = (emu(s.width.max(0)), emu(s.height.max(0)));
        let (x, y) = at.map(|(x, y)| (emu(x), emu(y))).unwrap_or((0, 0));
        let rot = if s.rotation != 0.0 { format!(r#" rot="{}""#, (s.rotation.rem_euclid(360.0) * 60000.0) as i64) } else { String::new() };
        let xfrm = |flip: &str| format!(r#"<a:xfrm{rot}{flip}><a:off x="{x}" y="{y}"/><a:ext cx="{w}" cy="{h}"/></a:xfrm>"#);
        let id = self.id();
        match &s.kind {
            ShapeKind::Picture { image, clip, effect } if self.w.pic(image).is_some() => {
                let rid = self.image_rel(image, cx);
                let mut fx = String::new();
                if let Some(e) = effect {
                    if e.gray {
                        fx.push_str("<a:grayscl/>");
                    }
                    if e.black_white {
                        fx.push_str(r#"<a:biLevel thresh="50000"/>"#);
                    }
                    if e.bright != 0 || e.contrast != 0 {
                        fx.push_str(&format!(r#"<a:lum bright="{}" contrast="{}"/>"#, e.bright.clamp(-100, 100) * 1000, e.contrast.clamp(-100, 100) * 1000));
                    }
                }
                let crop = clip
                    .as_ref()
                    .map(|c| {
                        let v = |x: f32| (x * 100000.0).round() as i32;
                        format!(r#"<a:srcRect l="{}" t="{}" r="{}" b="{}"/>"#, v(c.left), v(c.top), v(c.right), v(c.bottom))
                    })
                    .unwrap_or_default();
                let line = s.line.as_ref().filter(|l| l.width > 0).map(|l| self.line(l)).unwrap_or_default();
                let body = format!(
                    r#"<pic:pic><pic:nvPicPr><pic:cNvPr id="{id}" name="그림 {id}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="{rid}">{fx}</a:blip>{crop}<a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr>{}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>{line}</pic:spPr></pic:pic>"#,
                    xfrm("")
                );
                (body, "http://schemas.openxmlformats.org/drawingml/2006/picture", None)
            }
            ShapeKind::Group { children } => {
                let inner: String = children.iter().map(|c| self.graphic(c, cx, Some((c.x, c.y))).0).collect();
                let tag = if at.is_some() { "grpSp" } else { "wgp" };
                let name = if at.is_some() { format!(r#"<wpg:cNvPr id="{id}" name="묶음 {id}"/>"#) } else { String::new() };
                let body = format!(
                    r#"<wpg:{tag}>{name}<wpg:cNvGrpSpPr/><wpg:grpSpPr><a:xfrm{rot}><a:off x="{x}" y="{y}"/><a:ext cx="{w}" cy="{h}"/><a:chOff x="0" y="0"/><a:chExt cx="{w}" cy="{h}"/></a:xfrm></wpg:grpSpPr>{inner}</wpg:{tag}>"#
                );
                (body, "http://schemas.microsoft.com/office/word/2010/wordprocessingGroup", Some("wpg"))
            }
            _ => {
                let mut line = s.line.clone();
                let mut flip = "";
                let mut fill = s.fill.as_ref().map(|f| self.fill_xml(f, cx)).unwrap_or_else(|| "<a:noFill/>".into());
                let geometry = match &s.kind {
                    ShapeKind::Rect { radius } if *radius > 0.0 => format!(r#"<a:prstGeom prst="roundRect"><a:avLst><a:gd name="adj" fmla="val {}"/></a:avLst></a:prstGeom>"#, (radius * 1000.0).clamp(0.0, 50000.0) as i32),
                    ShapeKind::Ellipse => preset("ellipse"),
                    ShapeKind::Line { x1, y1, x2, y2 } => {
                        // 왼쪽에서 오른쪽으로 긋도록 끝을 맞춘다
                        let (mut y1, mut y2) = (*y1, *y2);
                        if x1 > x2 {
                            std::mem::swap(&mut y1, &mut y2);
                            if let Some(l) = &mut line {
                                std::mem::swap(&mut l.head, &mut l.tail);
                            }
                        }
                        if y1 > y2 {
                            flip = r#" flipV="1""#;
                        }
                        fill = String::new();
                        preset("line")
                    }
                    ShapeKind::Polygon { points, closed } => {
                        if !closed {
                            fill = "<a:noFill/>".into();
                        }
                        polygon(points, *closed, w, h)
                    }
                    ShapeKind::Picture { .. } => {
                        // 바이트가 없는 그림은 빈 테두리로 자리만 남긴다
                        line = line.or(Some(ShapeLine { color: "#BFBFBF".into(), width: 75, style: BorderStyle::Dashed, head: None, tail: None }));
                        preset("rect")
                    }
                    _ => preset("rect"),
                };
                let ln = line.as_ref().map(|l| self.line(l)).unwrap_or_else(|| "<a:ln><a:noFill/></a:ln>".into());
                let shadow = s
                    .shadow
                    .as_ref()
                    .map(|sh| {
                        let (dx, dy) = (sh.x as f64, sh.y as f64);
                        format!(
                            r#"<a:effectLst><a:outerShdw dist="{}" dir="{}" algn="ctr" rotWithShape="0"><a:srgbClr val="{}"><a:alpha val="{}"/></a:srgbClr></a:outerShdw></a:effectLst>"#,
                            ((dx * dx + dy * dy).sqrt() * 127.0) as i64,
                            (dy.atan2(dx).to_degrees().rem_euclid(360.0) * 60000.0) as i64,
                            hex(&sh.color),
                            (sh.opacity.clamp(0.0, 1.0) * 100000.0) as i32
                        )
                    })
                    .unwrap_or_default();
                let name = if at.is_some() { format!(r#"<wps:cNvPr id="{id}" name="도형 {id}"/>"#) } else { String::new() };
                let kind = if matches!(s.kind, ShapeKind::Line { .. }) { "<wps:cNvCnPr/>" } else { "<wps:cNvSpPr/>" };
                let (text, body_pr) = match &s.text {
                    Some(t) => {
                        let [pt, pr, pb, pl] = t.padding.map(|v| emu(v.max(0)));
                        let outer = (cx.place, cx.width);
                        cx.place = Place::TextBox;
                        cx.width = (s.width - t.padding[1] - t.padding[3]).max(500);
                        let content = self.blocks(&t.paragraphs, cx, "");
                        (cx.place, cx.width) = outer;
                        let anchor = match t.v_align {
                            VAlign::Top => "t",
                            VAlign::Middle => "ctr",
                            VAlign::Bottom => "b",
                        };
                        (
                            format!("<wps:txbx><w:txbxContent>{content}</w:txbxContent></wps:txbx>"),
                            format!(r#"<wps:bodyPr rot="0" vert="horz" wrap="square" lIns="{pl}" tIns="{pt}" rIns="{pr}" bIns="{pb}" anchor="{anchor}" anchorCtr="0"><a:noAutofit/></wps:bodyPr>"#),
                        )
                    }
                    None => (String::new(), "<wps:bodyPr/>".into()),
                };
                let body = format!("<wps:wsp>{name}{kind}<wps:spPr>{}{geometry}{fill}{ln}{shadow}</wps:spPr>{text}{body_pr}</wps:wsp>", xfrm(flip));
                (body, "http://schemas.microsoft.com/office/word/2010/wordprocessingShape", Some("wps"))
            }
        }
    }

    fn image_rel(&mut self, image: &str, cx: &mut Cx) -> String {
        let Some((i, pic)) = self.w.pic(image) else { return String::new() };
        cx.rels.add("image", &format!("media/image{}.{}", i + 1, pic.ext), false)
    }

    fn fill_xml(&mut self, f: &ShapeFill, cx: &mut Cx) -> String {
        match f {
            ShapeFill::Color { color, opacity } => {
                let alpha = if *opacity < 0.999 { format!(r#"<a:alpha val="{}"/>"#, (opacity.clamp(0.0, 1.0) * 100000.0) as i32) } else { String::new() };
                format!(r#"<a:solidFill><a:srgbClr val="{}">{alpha}</a:srgbClr></a:solidFill>"#, hex(color))
            }
            ShapeFill::Gradient { colors, angle } => {
                let n = colors.len();
                if n < 2 {
                    return colors.first().map(|c| format!(r#"<a:solidFill><a:srgbClr val="{}"/></a:solidFill>"#, hex(c))).unwrap_or_else(|| "<a:noFill/>".into());
                }
                let stops: String = colors.iter().enumerate().map(|(i, c)| format!(r#"<a:gs pos="{}"><a:srgbClr val="{}"/></a:gs>"#, i * 100000 / (n - 1), hex(c))).collect();
                format!(r#"<a:gradFill rotWithShape="1"><a:gsLst>{stops}</a:gsLst><a:lin ang="{}" scaled="0"/></a:gradFill>"#, angle.rem_euclid(360) * 60000)
            }
            ShapeFill::Image { image } => match self.w.pic(image).is_some() {
                true => format!(r#"<a:blipFill><a:blip r:embed="{}"/><a:stretch><a:fillRect/></a:stretch></a:blipFill>"#, self.image_rel(image, cx)),
                false => "<a:noFill/>".into(),
            },
        }
    }

    fn line(&self, l: &ShapeLine) -> String {
        let dash = match l.style {
            BorderStyle::Dashed => r#"<a:prstDash val="dash"/>"#,
            BorderStyle::Dotted => r#"<a:prstDash val="sysDot"/>"#,
            _ => "",
        };
        let double = if l.style as u8 == BorderStyle::Double as u8 { r#" cmpd="dbl""# } else { "" };
        let end = |tag: &str, a: &Option<Arrow>| {
            let Some(a) = a else { return String::new() };
            let kind = match a.kind.as_str() {
                "spear" => "arrow",
                "concave" => "stealth",
                "diamond" | "box" => "diamond",
                "circle" => "oval",
                _ => "triangle",
            };
            let size = |v: u8| ["sm", "med", "lg"][v.min(2) as usize];
            format!(r#"<a:{tag} type="{kind}" w="{}" len="{}"/>"#, size(a.size / 3), size(a.size % 3))
        };
        format!(
            r#"<a:ln w="{}"{double}><a:solidFill><a:srgbClr val="{}"/></a:solidFill>{dash}{}{}</a:ln>"#,
            emu(l.width.max(0)),
            hex(&l.color),
            end("headEnd", &l.head),
            end("tailEnd", &l.tail)
        )
    }

    // ───── 구역 ─────

    fn body(&mut self) -> String {
        let mut x = String::new();
        let n = self.w.secs.len();
        let work = self.w;
        for (i, s) in work.secs.iter().enumerate() {
            let page_format = page_format_of(s);
            let sect = self.sect_pr(s, i, page_format);
            let cols = s.columns.as_ref();
            let width = cols.map(|c| (s.body_width() - c.gap * (c.count as i32 - 1)) / c.count.max(1) as i32).unwrap_or(s.body_width());
            let mut cx = Cx { sec: s, place: Place::Body, width, page_format, rels: std::mem::take(&mut self.main) };
            let last = i + 1 == n;
            x.push_str(&self.blocks(&s.paras, &mut cx, if last { "" } else { &sect }));
            self.main = cx.rels;
            if last {
                x.push_str(&sect);
            }
        }
        x
    }

    fn sect_pr(&mut self, s: &Sec, index: usize, page_format: NumberFormat) -> String {
        let mut x = String::from("<w:sectPr>");
        let first = &s.decor.first;
        let has_first = s.headers.iter().chain(&s.footers).any(|h| matches!(h.apply, PageApply::First));
        let title = first.header || first.footer || first.page_number || first.master_page || has_first;
        if !s.split {
            for m in &s.decor.master_pages {
                if matches!(m.apply, MasterApply::Last | MasterApply::Page(_)) {
                    self.w.notes.add("마지막 쪽 · 특정 쪽에만 쓰는 바탕쪽 {}개는 옮기지 못했습니다");
                }
            }
        }
        if !s.split || title {
            let which: &[Which] = match (self.even_odd, title) {
                (false, false) => &[Which::Default],
                (true, false) => &[Which::Default, Which::Even],
                (false, true) => &[Which::Default, Which::First],
                (true, true) => &[Which::Default, Which::Even, Which::First],
            };
            for header in [true, false] {
                for &w in which {
                    let Some(id) = self.header_part(s, index, header, w, page_format) else { continue };
                    let tag = if header { "headerReference" } else { "footerReference" };
                    x.push_str(&format!(r#"<w:{tag} w:type="{}" r:id="{id}"/>"#, w.name()));
                }
            }
        }
        if index > 0 {
            x.push_str(&format!(r#"<w:type w:val="{}"/>"#, if s.continuous { "continuous" } else { "nextPage" }));
        }
        let (p, m) = (&s.page, &s.page.margin);
        let orient = if p.width > p.height { r#" w:orient="landscape""# } else { "" };
        x.push_str(&format!(
            r#"<w:pgSz w:w="{}" w:h="{}"{orient}/><w:pgMar w:top="{}" w:right="{}" w:bottom="{}" w:left="{}" w:header="{}" w:footer="{}" w:gutter="0"/>"#,
            tw(p.width),
            tw(p.height),
            tw(m.top + m.header),
            tw(m.right),
            tw(m.bottom + m.footer),
            tw(m.left),
            tw(m.top),
            tw(m.bottom)
        ));
        x.push_str(&self.page_borders(s));
        let start = s.paras.iter().take(3).find_map(|p| p.page_number_reset);
        let fmt = word_format_name(Some(page_format));
        if page_format != NumberFormat::Digit || start.is_some() {
            let start = start.map(|n| format!(r#" w:start="{n}""#)).unwrap_or_default();
            x.push_str(&format!(r#"<w:pgNumType w:fmt="{fmt}"{start}/>"#));
        }
        match &s.columns {
            Some(c) => {
                if c.line.as_ref().is_some_and(|l| !matches!(l.style, BorderStyle::Solid)) {
                    self.w.notes.add("단 구분선 {}개는 가는 실선으로 바꿨습니다");
                }
                let sep = if c.line.is_some() { r#" w:sep="1""# } else { "" };
                x.push_str(&format!(r#"<w:cols w:num="{}"{sep} w:space="{}"/>"#, c.count.clamp(1, 45), tw(c.gap).max(0)));
            }
            None => x.push_str(r#"<w:cols w:space="720"/>"#),
        }
        if title {
            x.push_str("<w:titlePg/>");
        }
        x.push_str("</w:sectPr>");
        x
    }

    fn page_borders(&self, s: &Sec) -> String {
        let drawn = |b: &&PageBorder| self.w.fill(Some(b.border_fill)).is_some_and(|f| f.left.is_some() || f.right.is_some() || f.top.is_some() || f.bottom.is_some());
        let all: Vec<&PageBorder> = s.decor.borders.iter().filter(drawn).collect();
        let Some(b) = all.iter().find(|b| matches!(b.apply, PageApply::Both)).or(all.first()) else { return String::new() };
        if !s.split && !matches!(b.apply, PageApply::Both) {
            self.w.notes.add("홀수 · 짝수 쪽이 다른 쪽 테두리 {}개는 모든 쪽에 같게 넣었습니다");
        }
        let Some(f) = self.w.fill(Some(b.border_fill)) else { return String::new() };
        let [l, r, t, bottom] = b.offset;
        let display = match s.decor.first.border {
            ShowOn::All => "allPages",
            ShowOn::HideFirst => "notFirstPage",
            ShowOn::FirstOnly => "firstPage",
        };
        format!(
            r#"<w:pgBorders w:display="{display}" w:offsetFrom="{}">{}{}{}{}</w:pgBorders>"#,
            if b.from_paper { "page" } else { "text" },
            border_xml("top", f.top.as_ref(), t, false),
            border_xml("left", f.left.as_ref(), l, false),
            border_xml("bottom", f.bottom.as_ref(), bottom, false),
            border_xml("right", f.right.as_ref(), r, false)
        )
    }

    /// 머리말 · 꼬리말 부분 하나를 만들고 관계 번호를 돌려준다. 앞에도 지금도 아무것도 없으면 None.
    fn header_part(&mut self, s: &Sec, index: usize, header: bool, which: Which, page_format: NumberFormat) -> Option<String> {
        let list = if header { &s.headers } else { &s.footers };
        let find = |f: fn(&PageApply) -> bool| list.iter().find(|h| f(&h.apply));
        let hide = &s.decor.first;
        let default = || find(|a| matches!(a, PageApply::Odd)).or_else(|| find(|a| matches!(a, PageApply::Both)));
        let item = match which {
            Which::Default => default(),
            Which::Even => find(|a| matches!(a, PageApply::Even)).or_else(|| find(|a| matches!(a, PageApply::Both))),
            Which::First if if header { hide.header } else { hide.footer } => None,
            Which::First => find(|a| matches!(a, PageApply::First)).or_else(default),
        };
        let mut cx = Cx { sec: s, place: Place::HeaderFooter, width: s.body_width(), page_format, rels: Rels::default() };
        let mut body = String::new();
        if header {
            let backs = self.page_backs(s, which, &mut cx);
            if !backs.is_empty() {
                body = format!("<w:p><w:pPr>{TINY_PPR}{TINY_RPR}</w:pPr>{backs}</w:p>");
            }
        }
        let number = s.page_number.as_ref().filter(|n| page_number_side(n.position).0 == header && !(which == Which::First && hide.page_number));
        let number = number.map(|n| self.page_number_paragraph(n, which, &cx)).unwrap_or_default();
        let paras = item.map(|h| h.paragraphs.as_slice()).filter(|p| !p.is_empty() && (has_content(p) || number.is_empty())).unwrap_or(&[]);
        if !paras.is_empty() {
            body.push_str(&self.blocks(paras, &mut cx, ""));
        }
        body.push_str(&number);
        let tag = if header { "hdr" } else { "ftr" };
        let kind = if header { "header" } else { "footer" };
        if body.is_empty() {
            if which != Which::First && (index == 0 || !self.parts.iter().any(|p| p.kind == kind)) {
                return None;
            }
            // 앞 구역 것이 이어지지 않게, 또는 첫 쪽에서 감추려고 빈 부분을 둔다
            body = "<w:p/>".into();
        }
        let xml = format!("{HEAD}<w:{tag} {NS}>{body}</w:{tag}>");
        // 개체 번호만 다른 같은 내용은 다시 만들지 않는다
        let same = |p: &&Part| p.kind == kind && strip_ids(&p.xml) == strip_ids(&xml) && p.rels.0 == cx.rels.0;
        let path = match self.parts.iter().find(same) {
            Some(p) => p.path.clone(),
            None => {
                let n = self.parts.iter().filter(|p| p.kind == kind).count() + 1;
                let path = format!("{kind}{n}.xml");
                self.parts.push(Part { path: path.clone(), xml, rels: cx.rels, kind });
                path
            }
        };
        Some(self.main.add(kind, &path, false))
    }

    /// 쪽마다 본문 뒤에 깔리는 것: 쪽 배경 · 바탕쪽
    fn page_backs(&mut self, s: &Sec, which: Which, cx: &mut Cx) -> String {
        let mut x = String::new();
        let first = &s.decor.first;
        for b in &s.decor.borders {
            let here = match b.apply {
                PageApply::Both => true,
                PageApply::Even => which == Which::Even,
                _ => which != Which::Even,
            };
            let shown = match first.fill {
                ShowOn::All => true,
                ShowOn::HideFirst => which != Which::First,
                ShowOn::FirstOnly => which == Which::First,
            };
            let Some(color) = self.w.fill(Some(b.border_fill)).and_then(|f| f.background.clone()).filter(|_| here && shown) else { continue };
            let m = &s.page.margin;
            let [l, r, t, bottom] = b.offset;
            let (x0, y0, x1, y1) = match b.fill_area {
                FillArea::Paper => (0, 0, s.page.width, s.page.height),
                FillArea::Page => (m.left, m.top + m.header, s.page.width - m.right, s.page.height - m.bottom - m.footer),
                FillArea::Border if b.from_paper => (l, t, s.page.width - r, s.page.height - bottom),
                FillArea::Border => (m.left - l, m.top + m.header - t, s.page.width - m.right + r, s.page.height - m.bottom - m.footer + bottom),
            };
            let rect = on_paper(x0, y0, x1 - x0, y1 - y0, Some(ShapeFill::Color { color, opacity: 1.0 }), None);
            x.push_str(&format!("<w:r>{}</w:r>", self.drawing(&rect, cx)));
        }
        if which == Which::First && first.master_page {
            return x;
        }
        let specific = s.decor.master_pages.iter().any(|m| !m.duplicate && if which == Which::Even { matches!(m.apply, MasterApply::Even) } else { matches!(m.apply, MasterApply::Odd) });
        for m in &s.decor.master_pages {
            let here = match m.apply {
                MasterApply::Both => !specific,
                MasterApply::Even => which == Which::Even,
                MasterApply::Odd => which != Which::Even,
                _ => false,
            };
            if !here || !has_content(&m.paragraphs) {
                continue;
            }
            let mut texts = m.paragraphs.clone();
            for p in &mut texts {
                let (float, keep): (Vec<Inline>, Vec<Inline>) = std::mem::take(&mut p.inlines).into_iter().partition(|i| matches!(i, Inline::Shape(s) if s.placement.is_some()));
                p.inlines = keep;
                for i in float {
                    if let Inline::Shape(mut sh) = i {
                        if let Some(pl) = &mut sh.placement {
                            pl.wrap = if m.front { TextWrap::InFrontOfText } else { TextWrap::BehindText };
                            // 바탕쪽 문단은 본문 자리에서 시작한다
                            if matches!(pl.vert_rel, RelTo::Para) {
                                pl.vert_rel = RelTo::Page;
                            }
                            if matches!(pl.horz_rel, RelTo::Para | RelTo::Column) {
                                pl.horz_rel = RelTo::Page;
                            }
                        }
                        x.push_str(&format!("<w:r>{}</w:r>", self.drawing(&sh, cx)));
                    }
                }
            }
            if has_content(&texts) {
                let pm = &s.page.margin;
                let w = if m.width > 0 { m.width } else { s.body_width() };
                let h = if m.height > 0 { m.height } else { s.body_height() };
                let frame = on_paper(pm.left, pm.top + pm.header, w, h, None, Some(texts));
                x.push_str(&format!("<w:r>{}</w:r>", self.drawing(&frame, cx)));
            }
        }
        x
    }

    fn page_number_paragraph(&self, n: &PageNumber, which: Which, cx: &Cx) -> String {
        use PageNumberPosition::*;
        let even = which == Which::Even;
        let jc = match n.position {
            TopLeft | BottomLeft => "left",
            TopCenter | BottomCenter => "center",
            TopRight | BottomRight => "right",
            OutsideTop | OutsideBottom => if even { "left" } else { "right" },
            InsideTop | InsideBottom => if even { "right" } else { "left" },
        };
        let style = cx.sec.paras.first().map(|p| p.char_style).unwrap_or(0);
        // 쪽 번호는 본문 글꼴 10pt로 (한글의 "쪽 번호" 스타일 기본값)
        let (latin, east) = self.w.fonts(self.w.chr(style));
        let rpr = format!(
            r#"<w:rPr><w:rFonts w:ascii="{l}" w:hAnsi="{l}" w:eastAsia="{}"/><w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr>"#,
            escape_attr(east),
            l = escape_attr(latin)
        );
        let text = |t: &str| if t.is_empty() { String::new() } else { format!(r#"<w:r>{rpr}<w:t xml:space="preserve">{}</w:t></w:r>"#, escape(t)) };
        let pad = |t: &str, after: bool| if t.is_empty() { String::new() } else if after { format!(" {t}") } else { format!("{t} ") };
        format!(
            r#"<w:p><w:pPr><w:spacing w:before="0" w:after="0"/><w:jc w:val="{jc}"/>{rpr}</w:pPr>{}<w:r>{rpr}<w:fldChar w:fldCharType="begin"/></w:r><w:r>{rpr}<w:instrText xml:space="preserve"> PAGE </w:instrText></w:r><w:r>{rpr}<w:fldChar w:fldCharType="separate"/></w:r><w:r>{rpr}<w:t>1</w:t></w:r><w:r>{rpr}<w:fldChar w:fldCharType="end"/></w:r>{}</w:p>"#,
            text(&pad(&n.prefix, false)),
            text(&pad(&n.suffix, true))
        )
    }

    // ───── 패키지 ─────

    fn numbering(&self) -> String {
        let mut abstracts = String::new();
        let mut nums = String::new();
        for (i, key) in self.lists.iter().enumerate() {
            let bullet;
            let def = match key {
                ListKey::Def(id) => match self.w.doc.lists.get(id) {
                    Some(d) => d,
                    None => continue,
                },
                ListKey::Bullet(b) => {
                    bullet = ListDef { levels: vec![ListLevel { text: b.clone(), format: None, start: 1, restart: None, legal: false, suffix: String::new() }] };
                    &bullet
                }
            };
            let levels: String = def
                .levels
                .iter()
                .take(9)
                .enumerate()
                .map(|(l, v)| {
                    if matches!(v.format, Some(NumberFormat::CircledHangul | NumberFormat::CircledHangulJamo | NumberFormat::CircledLatinLower | NumberFormat::CircledLatinUpper | NumberFormat::CircledHanjaNumber)) {
                        self.w.notes.add("동그라미 글자 번호 모양 {}개는 비슷한 번호 모양으로 바꿨습니다");
                    }
                    let fmt = match v.format {
                        None if v.text.is_empty() => "none",
                        f => word_format_name(f),
                    };
                    let restart = v.restart.map(|r| format!(r#"<w:lvlRestart w:val="{r}"/>"#)).unwrap_or_default();
                    let legal = if v.legal { "<w:isLgl/>" } else { "" };
                    let suffix = match v.suffix.as_str() {
                        _ if self.w.origin != Origin::Docx => "tab",
                        " " => "space",
                        "" => "nothing",
                        _ => "tab",
                    };
                    format!(
                        r#"<w:lvl w:ilvl="{l}"><w:start w:val="{}"/><w:numFmt w:val="{fmt}"/>{restart}{legal}<w:suff w:val="{suffix}"/><w:lvlText w:val="{}"/><w:lvlJc w:val="left"/></w:lvl>"#,
                        v.start,
                        escape_attr(&v.text)
                    )
                })
                .collect();
            abstracts.push_str(&format!(r#"<w:abstractNum w:abstractNumId="{i}"><w:multiLevelType w:val="multilevel"/>{levels}</w:abstractNum>"#));
            nums.push_str(&format!(r#"<w:num w:numId="{}"><w:abstractNumId w:val="{i}"/></w:num>"#, i + 1));
        }
        format!("{HEAD}<w:numbering {NS}>{abstracts}{nums}</w:numbering>")
    }

    fn pack(mut self, body: String) -> Result<Vec<u8>, String> {
        let mut files: Vec<(String, Vec<u8>)> = Vec::new();
        let mut types = String::new();
        let wml = "application/vnd.openxmlformats-officedocument.wordprocessingml";
        let mut part = |path: &str, kind: &str, xml: String, files: &mut Vec<(String, Vec<u8>)>| {
            types.push_str(&format!(r#"<Override PartName="/{path}" ContentType="{kind}"/>"#));
            files.push((path.to_string(), xml.into_bytes()));
        };
        self.main.add("styles", "styles.xml", false);
        self.main.add("settings", "settings.xml", false);
        self.main.add("fontTable", "fontTable.xml", false);
        part("word/document.xml", &format!("{wml}.document.main+xml"), format!("{HEAD}<w:document {NS}><w:body>{body}</w:body></w:document>"), &mut files);
        part("word/styles.xml", &format!("{wml}.styles+xml"), self.styles(), &mut files);
        part("word/fontTable.xml", &format!("{wml}.fontTable+xml"), self.font_table(), &mut files);
        if !self.lists.is_empty() {
            self.main.add("numbering", "numbering.xml", false);
            part("word/numbering.xml", &format!("{wml}.numbering+xml"), self.numbering(), &mut files);
        }
        let mut has_notes = [false; 2];
        for (i, tag) in ["footnote", "endnote"].into_iter().enumerate() {
            if self.notes[i].is_empty() {
                continue;
            }
            has_notes[i] = true;
            self.main.add(&format!("{tag}s"), &format!("{tag}s.xml"), false);
            let rule = |id: i32, kind: &str, mark: &str| {
                format!(r#"<w:{tag} w:type="{kind}" w:id="{id}"><w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:r><w:{mark}/></w:r></w:p></w:{tag}>"#)
            };
            let xml = format!("{HEAD}<w:{tag}s {NS}>{}{}{}</w:{tag}s>", rule(-1, "separator", "separator"), rule(0, "continuationSeparator", "continuationSeparator"), self.notes[i].concat());
            part(&format!("word/{tag}s.xml"), &format!("{wml}.{tag}s+xml"), xml, &mut files);
            // 주석 안 관계 번호는 주석 부분에서 함께 쓴다 (localize가 고쳐 둔 번호)
            let rels: Rels = self.parts.iter().find(|p| p.kind == tag).map(|p| p.rels.clone()).unwrap_or_default();
            if !rels.0.is_empty() {
                files.push((format!("word/_rels/{tag}s.xml.rels"), rels.xml().into_bytes()));
            }
        }
        part("word/settings.xml", &format!("{wml}.settings+xml"), self.settings(has_notes), &mut files);
        for p in self.parts.iter().filter(|p| p.kind == "header" || p.kind == "footer") {
            part(&format!("word/{}", p.path), &format!("{wml}.{}+xml", p.kind), p.xml.clone(), &mut files);
            if !p.rels.0.is_empty() {
                files.push((format!("word/_rels/{}.rels", p.path), p.rels.xml().into_bytes()));
            }
        }
        files.push(("word/_rels/document.xml.rels".into(), self.main.xml().into_bytes()));
        part(
            "docProps/core.xml",
            "application/vnd.openxmlformats-package.core-properties+xml",
            format!(r#"{HEAD}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title></dc:title></cp:coreProperties>"#),
            &mut files,
        );
        part(
            "docProps/app.xml",
            "application/vnd.openxmlformats-officedocument.extended-properties+xml",
            format!(r#"{HEAD}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>omnidoc</Application></Properties>"#),
            &mut files,
        );
        let mut exts: BTreeMap<&str, &str> = BTreeMap::new();
        for (i, p) in self.w.pics.iter().enumerate() {
            exts.insert(p.ext, &p.mime);
            files.push((format!("word/media/image{}.{}", i + 1, p.ext), p.bytes.clone()));
        }
        let defaults: String = exts.iter().map(|(e, m)| format!(r#"<Default Extension="{e}" ContentType="{m}"/>"#)).collect();
        let content = format!(
            r#"{HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>{defaults}{types}</Types>"#
        );
        let root = format!(
            r#"{HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="{REL}/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/><Relationship Id="rId3" Type="{REL}/extended-properties" Target="docProps/app.xml"/></Relationships>"#
        );
        let head = [("[Content_Types].xml".to_string(), content.into_bytes()), ("_rels/.rels".to_string(), root.into_bytes())];
        let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
        let opt = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
        for (name, data) in head.iter().chain(&files) {
            zip.start_file(name.as_str(), opt).map_err(|e| e.to_string())?;
            zip.write_all(data).map_err(|e| e.to_string())?;
        }
        Ok(zip.finish().map_err(|e| e.to_string())?.into_inner())
    }

    /// 본문에서 가장 많이 쓴 글자 모양을 문서 기본값으로 (새로 쓰는 글이 본문과 같아 보이게)
    fn styles(&self) -> String {
        let mut used: HashMap<u32, usize> = HashMap::new();
        for s in &self.w.secs {
            each_paragraph(&s.paras, &mut |p| {
                for i in &p.inlines {
                    if let Inline::Text { style, text, .. } = i {
                        *used.entry(*style).or_default() += text.len();
                    }
                }
            });
        }
        let main = used.into_iter().max_by_key(|&(id, n)| (n, std::cmp::Reverse(id))).map(|(id, _)| id).unwrap_or(u32::MAX);
        let s = self.w.chr(main);
        let (latin, east) = self.w.fonts(s);
        let (latin, east, size) = (escape_attr(latin), escape_attr(east), ((s.size * 2.0).round() as i32).max(2));
        format!(
            r#"{HEAD}<w:styles {NS}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="{latin}" w:hAnsi="{latin}" w:eastAsia="{east}" w:cs="{latin}"/><w:sz w:val="{size}"/><w:szCs w:val="{size}"/><w:lang w:val="en-US" w:eastAsia="ko-KR" w:bidi="ar-SA"/></w:rPr></w:rPrDefault><w:pPrDefault/></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="a"><w:name w:val="Normal"/><w:qFormat/></w:style><w:style w:type="character" w:default="1" w:styleId="a0"><w:name w:val="Default Paragraph Font"/><w:uiPriority w:val="1"/><w:semiHidden/></w:style><w:style w:type="table" w:default="1" w:styleId="a1"><w:name w:val="Normal Table"/><w:uiPriority w:val="99"/><w:semiHidden/><w:tblPr><w:tblInd w:w="0" w:type="dxa"/><w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="108" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style></w:styles>"#
        )
    }

    fn font_table(&self) -> String {
        let mut names: Vec<&str> = Vec::new();
        for s in self.w.doc.char_styles.values() {
            let (a, b) = self.w.fonts(s);
            for f in [a, b] {
                if !names.contains(&f) {
                    names.push(f);
                }
            }
        }
        let fonts: String = names.iter().map(|f| format!(r#"<w:font w:name="{}"/>"#, escape_attr(f))).collect();
        format!("{HEAD}<w:fonts {NS}>{fonts}</w:fonts>")
    }

    fn settings(&self, has_notes: [bool; 2]) -> String {
        let tab = tw(self.w.doc.default_tab.unwrap_or(4000)).max(1);
        let even = if self.even_odd { "<w:evenAndOddHeaders/>" } else { "" };
        let mut notes = String::new();
        for (on, tag) in has_notes.into_iter().zip(["footnote", "endnote"]) {
            if on {
                notes.push_str(&format!(r#"<w:{tag}Pr><w:{tag} w:id="-1"/><w:{tag} w:id="0"/></w:{tag}Pr>"#));
            }
        }
        format!(
            r#"{HEAD}<w:settings {NS}><w:defaultTabStop w:val="{tab}"/>{even}<w:characterSpacingControl w:val="doNotCompress"/>{notes}<w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat><w:themeFontLang w:val="en-US" w:eastAsia="ko-KR"/></w:settings>"#
        )
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Which {
    Default,
    Even,
    First,
}

impl Which {
    fn name(self) -> &'static str {
        match self {
            Which::Default => "default",
            Which::Even => "even",
            Which::First => "first",
        }
    }
}

/// 구역 쪽 번호 모양: 쪽 번호 넣기 → 머리말 · 꼬리말 안의 쪽 번호
fn page_format_of(s: &Sec) -> NumberFormat {
    if let Some(n) = &s.page_number {
        return n.format;
    }
    let mut found = None;
    for h in s.footers.iter().chain(&s.headers) {
        each_paragraph(&h.paragraphs, &mut |p| {
            for i in &p.inlines {
                if let Inline::AutoNumber { kind: AutoNumberKind::Page, format, .. } = i {
                    found.get_or_insert(*format);
                }
            }
        });
    }
    found.unwrap_or(NumberFormat::Digit)
}

fn align_name(a: Align) -> &'static str {
    match a {
        Align::Left => "left",
        Align::Right => "right",
        Align::Center => "center",
        Align::Justify => "both",
        Align::Distribute => "distribute",
    }
}

fn tab_xml(kind: TabKind, pos: i32, leader: Option<BorderStyle>) -> String {
    let kind = match kind {
        TabKind::Left => "left",
        TabKind::Right => "right",
        TabKind::Center => "center",
        TabKind::Decimal => "decimal",
    };
    let leader = match leader {
        None => "",
        Some(BorderStyle::Dotted) => r#" w:leader="dot""#,
        Some(BorderStyle::Dashed) => r#" w:leader="hyphen""#,
        Some(_) => r#" w:leader="underscore""#,
    };
    format!(r#"<w:tab w:val="{kind}"{leader} w:pos="{pos}"/>"#)
}

fn offset(v: i32) -> String {
    format!("<wp:posOffset>{}</wp:posOffset>", emu(v))
}

fn preset(name: &str) -> String {
    format!(r#"<a:prstGeom prst="{name}"><a:avLst/></a:prstGeom>"#)
}

/// 다각형: 우리가 아는 미리 정한 도형과 같으면 그 이름으로, 아니면 꼭짓점으로
fn polygon(points: &[[f32; 2]], closed: bool, w: i64, h: i64) -> String {
    const NAMES: &[&str] = &[
        "rightArrow", "leftArrow", "upArrow", "downArrow", "leftRightArrow", "chevron", "homePlate", "triangle", "rtTriangle", "diamond", "pentagon", "hexagon", "octagon",
        "parallelogram", "trapezoid", "star5", "plus",
    ];
    if closed {
        for name in NAMES {
            if let ShapeKind::Polygon { points: known, .. } = geom_kind(name, false) {
                if known.len() == points.len() && known.iter().zip(points).all(|(a, b)| (a[0] - b[0]).abs() < 0.005 && (a[1] - b[1]).abs() < 0.005) {
                    return preset(name);
                }
            }
        }
    }
    if points.len() < 2 {
        return preset("rect");
    }
    let pt = |p: &[f32; 2]| format!(r#"<a:pt x="{}" y="{}"/>"#, (p[0] as f64 * w as f64) as i64, (p[1] as f64 * h as f64) as i64);
    let lines: String = points[1..].iter().map(|p| format!("<a:lnTo>{}</a:lnTo>", pt(p))).collect();
    let (fill, close) = if closed { ("", "<a:close/>") } else { (r#" fill="none""#, "") };
    format!(
        r#"<a:custGeom><a:avLst/><a:gdLst/><a:ahLst/><a:cxnLst/><a:rect l="0" t="0" r="r" b="b"/><a:pathLst><a:path w="{w}" h="{h}"{fill}><a:moveTo>{}</a:moveTo>{lines}{close}</a:path></a:pathLst></a:custGeom>"#,
        pt(&points[0])
    )
}

/// 종이 기준으로 본문 뒤에 놓은 사각형 (글이 있으면 글상자)
fn on_paper(x: i32, y: i32, width: i32, height: i32, fill: Option<ShapeFill>, text: Option<Vec<Paragraph>>) -> Shape {
    Shape {
        kind: ShapeKind::Rect { radius: 0.0 },
        width,
        height,
        x: 0,
        y: 0,
        placement: Some(Placement { horz_rel: RelTo::Paper, vert_rel: RelTo::Paper, horz_align: PosAlign::Start, vert_align: PosAlign::Start, x, y, wrap: TextWrap::BehindText }),
        line: None,
        fill,
        shadow: None,
        text: text.map(|paragraphs| TextBox { paragraphs, padding: [0; 4], v_align: VAlign::Top, list: None }),
        rotation: 0.0,
        caption: None,
        src: None,
    }
}

fn without_breaks(ps: &[Paragraph]) -> Vec<Paragraph> {
    let mut ps = ps.to_vec();
    ps.iter_mut().for_each(|p| p.page_break = false);
    ps
}

/// 그릴 때마다 달라지는 개체 번호를 뺀 글 (같은 머리말인지 견줄 때)
fn strip_ids(xml: &str) -> String {
    let mut out = String::with_capacity(xml.len());
    let mut rest = xml;
    while let Some(at) = rest.find(|c: char| c.is_ascii_digit()) {
        let end = at + rest[at..].find(|c: char| !c.is_ascii_digit()).unwrap_or(rest.len() - at);
        let before = &rest[..at];
        out.push_str(before);
        let drop = before.ends_with(" id=\"") || before.ends_with("relativeHeight=\"") || ["그림 ", "도형 ", "묶음 ", "글상자 "].iter().any(|k| before.ends_with(&format!("name=\"{k}")));
        if !drop {
            out.push_str(&rest[at..end]);
        }
        rest = &rest[end..];
    }
    out.push_str(rest);
    out
}

/// 주석 하나를 쓰며 만든 관계 번호를 주석 부분 전체의 번호로 바꾼다
fn localize(body: &str, rels: &Rels, d: &mut Docx, endnote: bool) -> String {
    if rels.0.is_empty() {
        return body.to_string();
    }
    let kind = if endnote { "endnote" } else { "footnote" };
    let i = d.parts.iter().position(|p| p.kind == kind).unwrap_or_else(|| {
        d.parts.push(Part { path: String::new(), xml: String::new(), rels: Rels::default(), kind });
        d.parts.len() - 1
    });
    let mut out = body.to_string();
    // 번호가 겹치지 않게 임시 이름을 거친다
    for n in 1..=rels.0.len() {
        out = out.replace(&format!("\"rId{n}\""), &format!("\"tmp{n}\""));
    }
    for (n, (k, target, ext)) in rels.0.iter().enumerate() {
        let id = d.parts[i].rels.add(k, target, *ext);
        out = out.replace(&format!("\"tmp{}\"", n + 1), &format!("\"{id}\""));
    }
    out
}
