//! 본 제품은 한글과컴퓨터의 글 문서 파일(.hwp) 공개 문서를 참고하여 개발하였습니다.
//!
//! 시험용 문서를 코드로 만든다 (남의 파일을 쓰지 않는다).
//! 구역 둘(세로 · 가로, 둘째는 2단), 머리말 · 꼬리말 · 쪽 번호, 각주 · 미주, 번호 · 글머리표 목록, 링크,
//! 형광펜 · 위 · 아래 첨자 · 장평 · 자간, 줄 간격 4가지, 탭, 합친 칸 · 칸 배경이 있는 표, 그림, 수식, 글상자.

use super::*;
use base64::Engine;
use std::io::Write;

pub(super) fn char_style(size: f32, color: &str, fonts: &[&str]) -> CharStyle {
    CharStyle {
        size,
        color: color.into(),
        shade: None,
        bold: false,
        italic: false,
        underline: false,
        strike: false,
        superscript: false,
        subscript: false,
        letter_spacing: 0,
        ratio: 100,
        text_shadow: None,
        outline: false,
        emboss: false,
        engrave: false,
        caps: false,
        small_caps: false,
        underline_style: None,
        underline_color: None,
        emphasis: None,
        revision: None,
        comment: false,
        fonts: fonts.iter().map(|f| f.to_string()).collect(),
        serif: false,
        src: None,
        base: None,
    }
}

fn crc32(data: &[u8]) -> u32 {
    let mut c = 0xFFFF_FFFFu32;
    for &b in data {
        c ^= b as u32;
        for _ in 0..8 {
            c = if c & 1 != 0 { 0xEDB8_8320 ^ (c >> 1) } else { c >> 1 };
        }
    }
    !c
}

/// w × h 픽셀 PNG (색 띠)
pub(super) fn png(w: u32, h: u32, seed: u8) -> Vec<u8> {
    let mut raw = Vec::new();
    for y in 0..h {
        raw.push(0);
        for x in 0..w {
            raw.extend_from_slice(&[(x * 40) as u8 ^ seed, (y * 60) as u8, 200u8.wrapping_add(seed)]);
        }
    }
    let mut z = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::default());
    z.write_all(&raw).unwrap();
    let idat = z.finish().unwrap();
    let mut out = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
    let mut chunk = |kind: &[u8], data: &[u8]| {
        out.extend_from_slice(&(data.len() as u32).to_be_bytes());
        let mut body = kind.to_vec();
        body.extend_from_slice(data);
        out.extend_from_slice(&body);
        out.extend_from_slice(&crc32(&body).to_be_bytes());
    };
    let mut ihdr = Vec::new();
    ihdr.extend_from_slice(&w.to_be_bytes());
    ihdr.extend_from_slice(&h.to_be_bytes());
    ihdr.extend_from_slice(&[8, 2, 0, 0, 0]);
    chunk(b"IHDR", &ihdr);
    chunk(b"IDAT", &idat);
    chunk(b"IEND", &[]);
    out
}

pub(super) fn data_url(mime: &str, bytes: &[u8]) -> String {
    format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes))
}

pub(super) fn text(style: u32, t: &str) -> Inline {
    Inline::Text { style, text: t.into(), link: None, mark: None }
}

pub(super) fn para(style: u32, chr: u32, inlines: Vec<Inline>) -> Paragraph {
    Paragraph::new(style, chr, false, inlines)
}

fn border(style: BorderStyle, width: f32, color: &str) -> Option<Border> {
    Some(Border { style, width, color: color.into() })
}

fn cell(text_: &str, col_span: u32, row_span: u32, width: i32, fill: u32) -> Cell {
    Cell {
        col_span,
        row_span,
        width,
        height: 1000,
        border_fill: Some(fill),
        v_align: VAlign::Middle,
        padding: [141, 510, 141, 510],
        paragraphs: vec![para(0, 0, vec![text(0, text_)])],
        list: None,
        dirty: false,
        props: None,
        row_props: None,
    }
}

pub(super) fn section(page: Page, paragraphs: Vec<Paragraph>) -> Section {
    Section {
        page,
        paragraphs,
        headers: vec![],
        footers: vec![],
        page_number: None,
        columns: None,
        list: None,
        decor: PageDecor::default(),
        column_changes: vec![],
        sect: None,
        continuous: false,
        outline: None,
    }
}

/// 여러 기능을 담은 문서
pub(super) fn rich() -> FlowDocument {
    let mut doc = FlowDocument::default();
    let fonts = ["Arial", "맑은 고딕"];
    let c = &mut doc.char_styles;
    c.insert(0, char_style(10.0, "#000000", &fonts));
    let mut s = char_style(16.0, "#C00000", &["Arial", "돋움"]);
    s.bold = true;
    c.insert(1, s);
    let mut s = char_style(11.0, "#0563C1", &fonts);
    s.underline = true;
    s.italic = true;
    c.insert(2, s);
    let mut s = char_style(10.0, "#000000", &fonts);
    s.superscript = true;
    c.insert(3, s);
    let mut s = char_style(10.0, "#000000", &fonts);
    s.subscript = true;
    c.insert(4, s);
    let mut s = char_style(12.0, "#00B050", &["Courier New", "바탕"]);
    s.ratio = 80;
    s.letter_spacing = 10;
    s.strike = true;
    c.insert(5, s);
    c.insert(6, char_style(9.0, "#7F7F7F", &fonts));

    let p = &mut doc.para_styles;
    p.insert(0, plain_para(Align::Justify, LineSpacing::Percent(160)));
    p.insert(1, plain_para(Align::Center, LineSpacing::Percent(160)));
    p.insert(2, plain_para(Align::Right, LineSpacing::Fixed(1800)));
    let mut s = plain_para(Align::Left, LineSpacing::AtLeast(1500));
    s.left = 2000;
    s.indent = 1000;
    s.tabs = vec![TabStop { pos: 20000, kind: TabKind::Right, leader: Some(BorderStyle::Dotted) }];
    p.insert(3, s);
    let mut s = plain_para(Align::Left, LineSpacing::Percent(160));
    s.left = 1000;
    s.list = Some(ListRef { id: "n1".into(), level: 0 });
    p.insert(4, s);
    let mut s = plain_para(Align::Left, LineSpacing::Percent(160));
    s.left = 2000;
    s.list = Some(ListRef { id: "n1".into(), level: 1 });
    p.insert(5, s);
    let mut s = plain_para(Align::Left, LineSpacing::Percent(160));
    s.left = 1000;
    s.bullet = Some("●".into());
    p.insert(6, s);
    p.insert(7, plain_para(Align::Distribute, LineSpacing::BetweenLines(500)));

    let solid = border(BorderStyle::Solid, 0.12, "#000000");
    doc.border_fills.insert(1, BorderFill { left: solid.clone(), right: solid.clone(), top: solid.clone(), bottom: solid.clone(), background: None, slash: None, back_slash: None, src: None });
    doc.border_fills.insert(2, BorderFill { left: solid.clone(), right: solid.clone(), top: solid.clone(), bottom: border(BorderStyle::Double, 0.5, "#1F4E79"), background: Some("#FFF2CC".into()), slash: None, back_slash: None, src: None });

    let level = |text: &str, format| ListLevel { text: text.into(), format: Some(format), start: 1, restart: None, legal: false, suffix: String::new() };
    doc.lists.insert("n1".into(), ListDef { levels: vec![level("%1.", NumberFormat::Digit), level("%2)", NumberFormat::LatinLower)] });

    let png1 = png(8, 6, 0);
    doc.images.insert("pic1".into(), data_url("image/png", &png1));

    let link = Inline::Text { style: 2, text: "링크 link".into(), link: Some("https://example.com/a?b=1".into()), mark: None };
    let marked = Inline::Text { style: 0, text: "형광펜".into(), link: None, mark: Some("#FFFF00".into()) };
    let note = |endnote: bool, t: &str| Inline::Note { style: 0, endnote, paragraphs: vec![para(0, 6, vec![text(6, t)])], src: None, list: None };
    let table = Table {
        width: 30000,
        col_widths: vec![10000, 10000, 10000],
        border_fill: Some(1),
        rows: vec![
            vec![cell("A1-B1", 2, 1, 20000, 1), cell("C1", 1, 1, 10000, 1)],
            vec![cell("A2-A3", 1, 2, 10000, 1), cell("B2", 1, 1, 10000, 1), cell("C2", 1, 1, 10000, 2)],
            vec![cell("B3", 1, 1, 10000, 1), cell("C3", 1, 1, 10000, 1)],
        ],
        repeat_rows: 0,
        caption: None,
        src: None,
        dirty: false,
    };
    let picture = Shape {
        kind: ShapeKind::Picture { image: "pic1".into(), clip: None, effect: None },
        width: 7500,
        height: 5625,
        x: 0,
        y: 0,
        placement: None,
        line: None,
        fill: None,
        shadow: None,
        text: None,
        rotation: 0.0,
        caption: None,
        src: None,
    };
    let textbox = Shape {
        kind: ShapeKind::Rect { radius: 0.0 },
        width: 14000,
        height: 4000,
        x: 0,
        y: 0,
        placement: Some(Placement { horz_rel: RelTo::Column, vert_rel: RelTo::Para, horz_align: PosAlign::Start, vert_align: PosAlign::Start, x: 1000, y: 500, wrap: TextWrap::TopAndBottom }),
        line: Some(ShapeLine { color: "#2F5597".into(), width: 50, style: BorderStyle::Solid, head: None, tail: None }),
        fill: Some(ShapeFill::Color { color: "#DEEBF7".into(), opacity: 1.0 }),
        shadow: None,
        text: Some(TextBox { paragraphs: vec![para(1, 0, vec![text(0, "글상자 안 글")])], padding: [283, 283, 283, 283], v_align: VAlign::Middle, list: None }),
        rotation: 0.0,
        caption: None,
        src: None,
    };
    let eq = Equation { style: 0, script: "a over b".into(), width: 0, height: 0, baseline: 85, color: "#000000".into(), font_size: 1000, mathml: None, placement: None, margin: [0, 0], src: None };

    let body = vec![
        para(1, 1, vec![text(1, "문서 제목 Title")]),
        para(0, 0, vec![text(0, "일반 글 normal, "), link, text(0, " 그리고 "), marked, text(3, "위첨자"), text(4, "아래첨자"), text(5, "장평자간")]),
        para(0, 0, vec![text(0, "각주가 있는 문장"), note(false, "각주 내용"), text(0, " 미주 붙은 글"), note(true, "미주 내용")]),
        para(4, 0, vec![text(0, "첫째 항목")]),
        para(5, 0, vec![text(0, "둘째 수준")]),
        para(4, 0, vec![text(0, "셋째 항목")]),
        para(6, 0, vec![text(0, "글머리표 항목")]),
        para(3, 0, vec![text(0, "탭"), Inline::Tab { style: 0 }, text(0, "오른쪽 탭"), Inline::LineBreak, text(0, "줄바꿈 뒤")]),
        para(0, 0, vec![Inline::Table(table)]),
        para(1, 0, vec![Inline::Shape(picture)]),
        para(0, 0, vec![text(0, "수식 "), Inline::Equation(eq)]),
        para(2, 0, vec![Inline::Shape(textbox), text(0, "오른쪽 고정 줄 간격")]),
        para(7, 0, vec![text(0, "고른 배분 문단")]),
    ];
    let page = Page { width: 59528, height: 84186, margin: PageMargin { top: 4252, bottom: 4252, left: 5670, right: 5670, header: 2835, footer: 2835 } };
    let mut s1 = section(page, body);
    s1.headers = vec![HeaderFooter { apply: PageApply::Both, paragraphs: vec![para(2, 6, vec![text(6, "머리말 Header")])], v_align: VAlign::Bottom, list: None }];
    s1.footers = vec![HeaderFooter { apply: PageApply::Both, paragraphs: vec![para(1, 6, vec![text(6, "꼬리말 Footer")])], v_align: VAlign::Top, list: None }];
    s1.page_number = Some(PageNumber { position: PageNumberPosition::BottomRight, format: NumberFormat::Digit, prefix: String::new(), suffix: String::new() });

    let page2 = Page { width: 84186, height: 59528, margin: PageMargin { top: 2835, bottom: 2835, left: 4252, right: 4252, header: 1417, footer: 1417 } };
    let mut s2 = section(page2, (1..=3).map(|k| para(0, 0, vec![text(0, &format!("둘째 구역 {k}번째 문단입니다."))])).collect());
    s2.columns = Some(Columns { count: 2, gap: 1134, line: None });
    s2.headers = vec![HeaderFooter { apply: PageApply::Both, paragraphs: vec![para(0, 6, vec![text(6, "둘째 구역 머리말")])], v_align: VAlign::Bottom, list: None }];
    // 한글은 쪽 번호 · 꼬리말이 다음 구역으로 이어지므로 시험 문서도 둘째 구역에 같은 것을 둔다
    s2.page_number = s1.page_number.clone();
    s2.footers = s1.footers.clone();
    doc.sections = vec![s1, s2];
    doc
}
