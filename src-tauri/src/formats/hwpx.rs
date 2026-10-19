//! HWPX (OWPML, KS X 6101) 읽기.
//!
//! - 컨테이너: ZIP (mimetype, version.xml, Contents/content.hpf, Contents/header.xml,
//!   Contents/sectionN.xml, BinData/ ...)
//! - header.xml: 글꼴 · 글자 모양(charPr) · 문단 모양(paraPr) · 테두리/배경(borderFill)
//! - sectionN.xml: 문단(hp:p) > 글자 묶음(hp:run) > 글자(hp:t) · 표(hp:tbl) · 그림(hp:pic)
//!
//! 쪽 나눔은 명시적인 것만 읽고, 나머지는 프런트엔드가 실제 높이를 재서 정한다.

use super::resolve_col_widths;
use crate::model::*;
use base64::Engine;
use roxmltree::{Document, Node};
use std::collections::{BTreeMap, HashMap};
use std::fs::File;
use std::io::{Read, Seek};
use std::path::Path;
use zip::ZipArchive;

const NS_HP: &str = "http://www.hancom.co.kr/hwpml/2011/paragraph";
const NS_HH: &str = "http://www.hancom.co.kr/hwpml/2011/head";
const NS_HC: &str = "http://www.hancom.co.kr/hwpml/2011/core";
const NS_OPF: &str = "http://www.idpf.org/2007/opf/";

/// 이 크기를 넘는 그림은 싣지 않는다.
const MAX_IMAGE_BYTES: u64 = 30 * 1024 * 1024;

pub fn read(path: &Path) -> Result<FlowDocument, String> {
    let file = File::open(path).map_err(|e| format!("파일을 열 수 없습니다: {e}"))?;
    read_from(file)
}

pub fn read_from<R: Read + Seek>(reader: R) -> Result<FlowDocument, String> {
    let mut zip = ZipArchive::new(reader).map_err(|_| "HWPX(ZIP) 형식이 아닙니다.".to_string())?;

    if let Ok(manifest) = read_entry(&mut zip, "META-INF/manifest.xml") {
        if manifest.contains("encryption-data") {
            return Err("암호가 걸렸거나 배포용으로 보호된 문서는 아직 열 수 없습니다.".into());
        }
    }

    let package = read_package(&mut zip)?;
    let header_xml = read_entry(&mut zip, &package.header)?;
    let header = Document::parse(&header_xml).map_err(|e| format!("header.xml 해석 실패: {e}"))?;

    let mut doc = FlowDocument::default();
    parse_header(&header, &mut doc);

    for href in &package.sections {
        let xml = read_entry(&mut zip, href)?;
        let section = Document::parse(&xml).map_err(|e| format!("{href} 해석 실패: {e}"))?;
        doc.sections.push(parse_section(&section, &doc.para_styles));
    }

    for (id, (href, mime)) in &package.images {
        if let Some(url) = read_image(&mut zip, href, mime) {
            doc.images.insert(id.clone(), url);
        }
    }

    Ok(doc)
}

// ───────── 패키지 ─────────

struct Package {
    header: String,
    sections: Vec<String>,
    /// 매니페스트 id → (경로, MIME)
    images: HashMap<String, (String, String)>,
}

fn read_entry<R: Read + Seek>(zip: &mut ZipArchive<R>, name: &str) -> Result<String, String> {
    let mut entry = zip
        .by_name(name)
        .map_err(|_| format!("문서 안에 {name} 이(가) 없습니다."))?;
    let mut s = String::new();
    entry
        .read_to_string(&mut s)
        .map_err(|e| format!("{name} 읽기 실패: {e}"))?;
    Ok(s)
}

fn read_package<R: Read + Seek>(zip: &mut ZipArchive<R>) -> Result<Package, String> {
    let hpf = read_entry(zip, "Contents/content.hpf")?;
    let doc = Document::parse(&hpf).map_err(|e| format!("content.hpf 해석 실패: {e}"))?;

    let mut items: HashMap<String, (String, String)> = HashMap::new();
    for item in doc.descendants().filter(|n| is(n, NS_OPF, "item")) {
        if let (Some(id), Some(href)) = (item.attribute("id"), item.attribute("href")) {
            let mime = item.attribute("media-type").unwrap_or("").to_string();
            items.insert(id.to_string(), (href.to_string(), mime));
        }
    }

    let is_section = |href: &str| href.starts_with("Contents/section") && href.ends_with(".xml");
    let mut sections: Vec<String> = doc
        .descendants()
        .filter(|n| is(n, NS_OPF, "itemref"))
        .filter_map(|n| n.attribute("idref"))
        .filter_map(|id| items.get(id).map(|(href, _)| href.clone()))
        .filter(|href| is_section(href))
        .collect();
    if sections.is_empty() {
        // spine이 비어 있으면 파일 이름의 번호 순서로
        let mut names: Vec<String> = zip.file_names().filter(|n| is_section(n)).map(String::from).collect();
        names.sort_by_key(|n| n.trim_start_matches("Contents/section").trim_end_matches(".xml").parse::<u32>().unwrap_or(0));
        sections = names;
    }
    if sections.is_empty() {
        return Err("본문(section)이 없는 문서입니다.".into());
    }

    let header = items
        .values()
        .map(|(href, _)| href)
        .find(|href| href.ends_with("header.xml"))
        .cloned()
        .unwrap_or_else(|| "Contents/header.xml".into());

    let images = items
        .into_iter()
        .filter(|(_, (_, mime))| mime.starts_with("image/"))
        .collect();

    Ok(Package { header, sections, images })
}

fn read_image<R: Read + Seek>(zip: &mut ZipArchive<R>, href: &str, mime: &str) -> Option<String> {
    let mut entry = zip.by_name(href).ok()?;
    if entry.size() > MAX_IMAGE_BYTES {
        return None;
    }
    let mut bytes = Vec::with_capacity(entry.size() as usize);
    entry.read_to_end(&mut bytes).ok()?;
    let data = base64::engine::general_purpose::STANDARD.encode(bytes);
    Some(format!("data:{mime};base64,{data}"))
}

// ───────── header.xml ─────────

struct Font {
    face: String,
    serif: bool,
}

fn parse_header(header: &Document, doc: &mut FlowDocument) {
    // 언어별 글꼴 목록 (HANGUL, LATIN, ...)
    let mut fonts: HashMap<String, Vec<Font>> = HashMap::new();
    for face in header.descendants().filter(|n| is(n, NS_HH, "fontface")) {
        let lang = face.attribute("lang").unwrap_or("").to_string();
        let list = face
            .children()
            .filter(|n| is(n, NS_HH, "font"))
            .map(|f| {
                let name = f.attribute("face").unwrap_or("").to_string();
                let myungjo = child(f, NS_HH, "typeInfo")
                    .and_then(|t| t.attribute("familyType"))
                    .is_some_and(|t| t == "FCAT_MYUNGJO");
                Font { serif: myungjo || looks_serif(&name), face: name }
            })
            .collect();
        fonts.insert(lang, list);
    }

    let mut bullets = HashMap::new();
    for b in header.descendants().filter(|n| is(n, NS_HH, "bullet")) {
        if let (Some(id), Some(ch)) = (attr_u32(b, "id"), b.attribute("char")) {
            bullets.insert(id, ch.to_string());
        }
    }

    for cp in header.descendants().filter(|n| is(n, NS_HH, "charPr")) {
        let Some(id) = attr_u32(cp, "id") else { continue };
        doc.char_styles.insert(id, parse_char_pr(cp, &fonts));
    }

    // 탭 정의: tabPr(오른쪽 끝 자동 탭) > tabItem(위치 · 종류 · 채움). 위치는 신 단위(hp:case)를 먼저 쓴다.
    let mut tab_defs: HashMap<u32, (Vec<TabStop>, bool)> = HashMap::new();
    for tp in header.descendants().filter(|n| is(n, NS_HH, "tabPr")) {
        let Some(id) = attr_u32(tp, "id") else { continue };
        let holder = child(tp, NS_HP, "switch")
            .and_then(|s| child(s, NS_HP, "case").or_else(|| child(s, NS_HP, "default")))
            .unwrap_or(tp);
        let tabs = holder
            .children()
            .filter(|n| is(n, NS_HH, "tabItem"))
            .map(|t| TabStop {
                pos: attr_i32(t, "pos").unwrap_or(0),
                kind: match t.attribute("type") {
                    Some("RIGHT") => TabKind::Right,
                    Some("CENTER") => TabKind::Center,
                    Some("DECIMAL") => TabKind::Decimal,
                    _ => TabKind::Left,
                },
                leader: match t.attribute("leader") {
                    None | Some("NONE") => None,
                    Some("SOLID") => Some(BorderStyle::Solid),
                    Some("DOT") | Some("CIRCLE") => Some(BorderStyle::Dotted),
                    Some(_) => Some(BorderStyle::Dashed),
                },
            })
            .collect();
        tab_defs.insert(id, (tabs, tp.attribute("autoTabRight") == Some("1")));
    }

    for pp in header.descendants().filter(|n| is(n, NS_HH, "paraPr")) {
        let Some(id) = attr_u32(pp, "id") else { continue };
        let mut style = parse_para_pr(pp, &bullets);
        if let Some((tabs, auto_right)) = attr_u32(pp, "tabPrIDRef").and_then(|t| tab_defs.get(&t)) {
            style.tabs = tabs.clone();
            style.auto_tab_right = *auto_right;
        }
        doc.para_styles.insert(id, style);
    }

    for bf in header.descendants().filter(|n| is(n, NS_HH, "borderFill")) {
        let Some(id) = attr_u32(bf, "id") else { continue };
        doc.border_fills.insert(id, parse_border_fill(bf));
    }
}

fn looks_serif(name: &str) -> bool {
    ["명조", "바탕", "신명", "궁서", "Myungjo", "Batang", "Serif", "Times", "Gungsuh"]
        .iter()
        .any(|k| name.contains(k))
}

fn parse_char_pr(cp: Node, fonts: &HashMap<String, Vec<Font>>) -> CharStyle {
    let font_ref = child(cp, NS_HH, "fontRef");
    let pick = |lang: &str, key: &str| -> Option<&Font> {
        let idx = font_ref.and_then(|f| attr_u32(f, key))? as usize;
        fonts.get(lang)?.get(idx)
    };
    let hangul = pick("HANGUL", "hangul");
    let latin = pick("LATIN", "latin");

    let mut faces: Vec<String> = Vec::new();
    for f in [latin, hangul].into_iter().flatten() {
        if !f.face.is_empty() && !faces.contains(&f.face) {
            faces.push(f.face.clone());
        }
    }

    let underline = child(cp, NS_HH, "underline")
        .and_then(|u| u.attribute("type"))
        .is_some_and(|t| t != "NONE");
    let strike = child(cp, NS_HH, "strikeout")
        .and_then(|s| s.attribute("shape"))
        .is_some_and(|s| s != "NONE");

    CharStyle {
        size: attr_i32(cp, "height").unwrap_or(1000) as f32 / 100.0,
        color: color(cp.attribute("textColor")).unwrap_or_else(|| "#000000".into()),
        shade: color(cp.attribute("shadeColor")),
        bold: child(cp, NS_HH, "bold").is_some(),
        italic: child(cp, NS_HH, "italic").is_some(),
        underline,
        strike,
        superscript: child(cp, NS_HH, "supscript").is_some(),
        subscript: child(cp, NS_HH, "subscript").is_some(),
        letter_spacing: child(cp, NS_HH, "spacing").and_then(|s| attr_i32(s, "hangul")).unwrap_or(0),
        fonts: faces,
        serif: hangul.is_some_and(|f| f.serif),
    }
}

fn parse_para_pr(pp: Node, bullets: &HashMap<u32, String>) -> ParaStyle {
    let align = match child(pp, NS_HH, "align").and_then(|a| a.attribute("horizontal")) {
        Some("LEFT") => Align::Left,
        Some("RIGHT") => Align::Right,
        Some("CENTER") => Align::Center,
        Some("DISTRIBUTE") | Some("DISTRIBUTE_SPACE") => Align::Distribute,
        _ => Align::Justify,
    };

    // 여백 · 줄 간격은 hp:switch 안에 신 단위(hp:case)와 구 단위(hp:default) 두 벌이 있다.
    // 구 단위는 값이 두 배라서 hp:case를 먼저 쓴다. switch가 없는 옛 파일은 바로 아래에 있다.
    let holder = child(pp, NS_HP, "switch")
        .and_then(|s| child(s, NS_HP, "case").or_else(|| child(s, NS_HP, "default")))
        .unwrap_or(pp);
    let margin = child(holder, NS_HH, "margin");
    let m = |name: &str| {
        margin
            .and_then(|m| child(m, NS_HC, name))
            .and_then(|n| attr_i32(n, "value"))
            .unwrap_or(0)
    };

    let line_spacing = child(holder, NS_HH, "lineSpacing")
        .map(|ls| {
            let value = attr_i32(ls, "value").unwrap_or(160);
            match ls.attribute("type") {
                Some("FIXED") => LineSpacing::Fixed(value),
                Some("BETWEEN_LINES") => LineSpacing::BetweenLines(value),
                Some("AT_LEAST") => LineSpacing::AtLeast(value),
                _ => LineSpacing::Percent(value),
            }
        })
        .unwrap_or(LineSpacing::Percent(160));

    let border = child(pp, NS_HH, "border");
    let bullet = child(pp, NS_HH, "heading")
        .filter(|h| h.attribute("type") == Some("BULLET"))
        .and_then(|h| attr_u32(h, "idRef"))
        .and_then(|id| bullets.get(&id).cloned());

    ParaStyle {
        align,
        indent: m("intent"),
        left: m("left"),
        right: m("right"),
        before: m("prev"),
        after: m("next"),
        line_spacing,
        page_break_before: child(pp, NS_HH, "breakSetting")
            .and_then(|b| b.attribute("pageBreakBefore"))
            == Some("1"),
        bullet,
        border_fill: border.and_then(|b| attr_u32(b, "borderFillIDRef")),
        border_offset: border
            .map(|b| {
                let g = |k| attr_i32(b, k).unwrap_or(0);
                [g("offsetTop"), g("offsetRight"), g("offsetBottom"), g("offsetLeft")]
            })
            .unwrap_or([0; 4]),
        tabs: Vec::new(),
        auto_tab_right: false,
    }
}

fn parse_border_fill(bf: Node) -> BorderFill {
    let border = |name: &str| -> Option<Border> {
        let b = child(bf, NS_HH, name)?;
        let style = match b.attribute("type")? {
            "NONE" => return None,
            "SOLID" => BorderStyle::Solid,
            "DOT" | "CIRCLE" => BorderStyle::Dotted,
            t if t.contains("DASH") => BorderStyle::Dashed,
            t if t.contains("SLIM") || t.contains("THICK") || t.starts_with("DOUBLE") => BorderStyle::Double,
            _ => BorderStyle::Solid,
        };
        let width = b
            .attribute("width")
            .and_then(|w| w.trim_end_matches("mm").trim().parse::<f32>().ok())
            .unwrap_or(0.12);
        Some(Border {
            style,
            width,
            color: color(b.attribute("color")).unwrap_or_else(|| "#000000".into()),
        })
    };

    let fill = child(bf, NS_HC, "fillBrush");
    let background = fill
        .and_then(|f| child(f, NS_HC, "winBrush"))
        .and_then(|w| color(w.attribute("faceColor")))
        .or_else(|| {
            // 그러데이션은 첫 색으로 대신한다
            fill.and_then(|f| child(f, NS_HC, "gradation"))
                .and_then(|g| child(g, NS_HC, "color"))
                .and_then(|c| color(c.attribute("value")))
        });

    BorderFill {
        left: border("leftBorder"),
        right: border("rightBorder"),
        top: border("topBorder"),
        bottom: border("bottomBorder"),
        background,
    }
}

// ───────── sectionN.xml ─────────

fn parse_section(section: &Document, para_styles: &BTreeMap<u32, ParaStyle>) -> Section {
    let root = section.root_element();
    let page = root
        .descendants()
        .find(|n| is(n, NS_HP, "pagePr"))
        .map(parse_page)
        .unwrap_or_default();

    // 쪽 나눔은 명시적인 것(쪽 나누기 · 문단 앞에서 새 쪽)만 표시한다.
    // 한글이 저장한 줄 배치(linesegarray)는 표 높이를 반영하지 않을 때가 있어 믿지 않고,
    // 나머지 쪽 나눔은 화면에서 실제 높이를 재서 정한다.
    let mut paragraphs: Vec<Paragraph> = root
        .children()
        .filter(|n| is(n, NS_HP, "p"))
        .map(|p| parse_paragraph(p, para_styles))
        .collect();
    if let Some(first) = paragraphs.first_mut() {
        first.page_break = false;
    }

    Section { page, paragraphs, headers: Vec::new(), footers: Vec::new(), page_number: None, columns: None }
}

fn parse_page(pp: Node) -> Page {
    let mut page = Page::default();
    page.width = attr_i32(pp, "width").unwrap_or(page.width);
    page.height = attr_i32(pp, "height").unwrap_or(page.height);
    // 세로 문서가 WIDELY로 저장된다. NARROWLY면 가로로 눕힌다.
    if pp.attribute("landscape") == Some("NARROWLY") && page.width < page.height {
        std::mem::swap(&mut page.width, &mut page.height);
    }
    if let Some(m) = child(pp, NS_HP, "margin") {
        let g = |k: &str, d: i32| attr_i32(m, k).unwrap_or(d);
        page.margin = PageMargin {
            top: g("top", page.margin.top),
            bottom: g("bottom", page.margin.bottom),
            left: g("left", page.margin.left),
            right: g("right", page.margin.right),
            header: g("header", page.margin.header),
            footer: g("footer", page.margin.footer),
        };
    }
    page
}

fn parse_paragraph(p: Node, para_styles: &BTreeMap<u32, ParaStyle>) -> Paragraph {
    let style = attr_u32(p, "paraPrIDRef").unwrap_or(0);
    let page_break = p.attribute("pageBreak") == Some("1")
        || para_styles.get(&style).is_some_and(|s| s.page_break_before);

    let char_style = p
        .children()
        .find(|n| is(n, NS_HP, "run"))
        .and_then(|r| attr_u32(r, "charPrIDRef"))
        .unwrap_or(0);

    let mut inlines = Vec::new();
    for run in p.children().filter(|n| is(n, NS_HP, "run")) {
        let char_style = attr_u32(run, "charPrIDRef").unwrap_or(0);
        for item in run.children().filter(|n| n.is_element()) {
            if item.tag_name().namespace() != Some(NS_HP) {
                continue;
            }
            match item.tag_name().name() {
                "t" => parse_text(item, char_style, &mut inlines),
                "tbl" => inlines.push(Inline::Table(parse_table(item, para_styles))),
                "pic" => {
                    if let Some(img) = parse_pic(item) {
                        inlines.push(Inline::Image(img));
                    }
                }
                // secPr · ctrl(단 설정, 필드 등) · 도형은 아직 그리지 않는다
                _ => {}
            }
        }
    }

    Paragraph::new(style, char_style, page_break, inlines)
}

fn parse_text(t: Node, style: u32, out: &mut Vec<Inline>) {
    for node in t.children() {
        if node.is_text() {
            push_text(out, style, node.text().unwrap_or(""));
            continue;
        }
        match node.tag_name().name() {
            "tab" => out.push(Inline::Tab { style }),
            "lineBreak" => out.push(Inline::LineBreak),
            "nbSpace" => push_text(out, style, "\u{00A0}"),
            "fwSpace" => push_text(out, style, "\u{3000}"),
            "hyphen" => push_text(out, style, "-"),
            _ => {}
        }
    }
}

fn push_text(out: &mut Vec<Inline>, style: u32, s: &str) {
    if s.is_empty() {
        return;
    }
    if let Some(Inline::Text { style: last, text, link: None }) = out.last_mut() {
        if *last == style {
            text.push_str(s);
            return;
        }
    }
    out.push(Inline::Text { style, text: s.to_string(), link: None });
}

fn parse_table(tbl: Node, para_styles: &BTreeMap<u32, ParaStyle>) -> Table {
    let width = child(tbl, NS_HP, "sz").and_then(|s| attr_i32(s, "width")).unwrap_or(0);
    let col_count = attr_u32(tbl, "colCnt").unwrap_or(1).max(1) as usize;
    let in_margin = child(tbl, NS_HP, "inMargin").map(margin4).unwrap_or([141, 510, 141, 510]);

    let mut rows = Vec::new();
    let mut col_widths: Vec<Option<i32>> = vec![None; col_count];
    let mut spans: Vec<(usize, usize, i32)> = Vec::new();

    let mut header_rows = Vec::new();
    for tr in tbl.children().filter(|n| is(n, NS_HP, "tr")) {
        header_rows.push(
            tr.children()
                .filter(|n| is(n, NS_HP, "tc"))
                .any(|tc| tc.attribute("header") == Some("1")),
        );
        let mut cells = Vec::new();
        for tc in tr.children().filter(|n| is(n, NS_HP, "tc")) {
            let span = child(tc, NS_HP, "cellSpan");
            let col_span = span.and_then(|s| attr_u32(s, "colSpan")).unwrap_or(1).max(1);
            let row_span = span.and_then(|s| attr_u32(s, "rowSpan")).unwrap_or(1).max(1);
            let col = child(tc, NS_HP, "cellAddr").and_then(|a| attr_u32(a, "colAddr")).unwrap_or(0) as usize;
            let size = child(tc, NS_HP, "cellSz");
            let cell_width = size.and_then(|s| attr_i32(s, "width")).unwrap_or(0);
            let cell_height = size.and_then(|s| attr_i32(s, "height")).unwrap_or(0);

            if col_span == 1 && col < col_count {
                col_widths[col].get_or_insert(cell_width);
            } else {
                spans.push((col, col_span as usize, cell_width));
            }

            let sub = child(tc, NS_HP, "subList");
            let v_align = match sub.and_then(|s| s.attribute("vertAlign")) {
                Some("TOP") => VAlign::Top,
                Some("BOTTOM") => VAlign::Bottom,
                _ => VAlign::Middle,
            };
            let padding = if tc.attribute("hasMargin") == Some("1") {
                child(tc, NS_HP, "cellMargin").map(margin4).unwrap_or(in_margin)
            } else {
                in_margin
            };
            let paragraphs = sub
                .map(|s| {
                    s.children()
                        .filter(|n| is(n, NS_HP, "p"))
                        .map(|p| {
                            let mut para = parse_paragraph(p, para_styles);
                            para.page_break = false;
                            para
                        })
                        .collect()
                })
                .unwrap_or_default();

            cells.push(Cell {
                col_span,
                row_span,
                width: cell_width,
                height: cell_height,
                border_fill: attr_u32(tc, "borderFillIDRef"),
                v_align,
                padding,
                paragraphs,
            });
        }
        rows.push(cells);
    }

    Table {
        width,
        col_widths: resolve_col_widths(col_widths, &spans, width),
        border_fill: attr_u32(tbl, "borderFillIDRef"),
        rows,
        // 머리글 반복이 켜져 있으면 맨 위의 머리글 행들을 쪽마다 다시 그린다
        repeat_rows: if tbl.attribute("repeatHeader") == Some("1") {
            header_rows.iter().take_while(|h| **h).count()
        } else {
            0
        },
        caption: child(tbl, NS_HP, "caption").map(|c| Caption {
            side: match c.attribute("side") {
                Some("LEFT") => CaptionSide::Left,
                Some("RIGHT") => CaptionSide::Right,
                Some("TOP") => CaptionSide::Top,
                _ => CaptionSide::Bottom,
            },
            paragraphs: child(c, NS_HP, "subList")
                .map(|s| s.children().filter(|n| is(n, NS_HP, "p")).map(|p| parse_paragraph(p, para_styles)).collect())
                .unwrap_or_default(),
        }),
    }
}

fn parse_pic(pic: Node) -> Option<Image> {
    let id = pic
        .descendants()
        .find(|n| is(n, NS_HC, "img"))?
        .attribute("binaryItemIDRef")?
        .to_string();

    // hp:sz가 실제로 그려지는 크기. 0이면 curSz · orgSz 순으로 대신한다.
    let size_of = |name: &str| {
        child(pic, NS_HP, name).map(|s| (attr_i32(s, "width").unwrap_or(0), attr_i32(s, "height").unwrap_or(0)))
    };
    let (mut width, mut height) = size_of("sz").unwrap_or((0, 0));
    for fallback in ["curSz", "orgSz"] {
        let (w, h) = size_of(fallback).unwrap_or((0, 0));
        if width == 0 {
            width = w;
        }
        if height == 0 {
            height = h;
        }
    }

    let clip = (|| {
        let c = child(pic, NS_HP, "imgClip")?;
        let d = child(pic, NS_HP, "imgDim")?;
        let (dw, dh) = (attr_i32(d, "dimwidth")? as f32, attr_i32(d, "dimheight")? as f32);
        if dw <= 0.0 || dh <= 0.0 {
            return None;
        }
        let (l, r) = (attr_i32(c, "left")? as f32, attr_i32(c, "right")? as f32);
        let (t, b) = (attr_i32(c, "top")? as f32, attr_i32(c, "bottom")? as f32);
        let clip = Clip {
            left: (l / dw).clamp(0.0, 1.0),
            top: (t / dh).clamp(0.0, 1.0),
            right: ((dw - r) / dw).clamp(0.0, 1.0),
            bottom: ((dh - b) / dh).clamp(0.0, 1.0),
        };
        let cropped = [clip.left, clip.top, clip.right, clip.bottom].iter().any(|v| *v > 0.001);
        cropped.then_some(clip)
    })();

    Some(Image { id, width, height, clip })
}

// ───────── 도우미 ─────────

fn is(n: &Node, ns: &str, name: &str) -> bool {
    n.is_element() && n.tag_name().name() == name && n.tag_name().namespace() == Some(ns)
}

fn child<'a, 'i>(n: Node<'a, 'i>, ns: &str, name: &str) -> Option<Node<'a, 'i>> {
    n.children().find(|c| is(c, ns, name))
}

fn attr_i32(n: Node, name: &str) -> Option<i32> {
    // 음수가 부호 없는 32비트로 저장된 경우(4294966124 등)도 있어서 i64로 읽고 접는다.
    n.attribute(name)?.parse::<i64>().ok().map(|v| v as i32)
}

fn attr_u32(n: Node, name: &str) -> Option<u32> {
    n.attribute(name)?.parse().ok()
}

/// 위 · 오른쪽 · 아래 · 왼쪽
fn margin4(n: Node) -> [i32; 4] {
    let g = |k| attr_i32(n, k).unwrap_or(0);
    [g("top"), g("right"), g("bottom"), g("left")]
}

fn color(value: Option<&str>) -> Option<String> {
    let v = value?;
    (v.starts_with('#') && v.len() == 7).then(|| v.to_ascii_uppercase())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample() -> FlowDocument {
        read(&Path::new(env!("CARGO_MANIFEST_DIR")).join("../test_file/sample.hwpx")).unwrap()
    }

    fn all_text(paragraphs: &[Paragraph]) -> String {
        let mut s = String::new();
        for p in paragraphs {
            for i in &p.inlines {
                match i {
                    Inline::Text { text, .. } => s.push_str(text),
                    Inline::Table(t) => {
                        for c in t.rows.iter().flatten() {
                            s.push_str(&all_text(&c.paragraphs));
                        }
                    }
                    _ => {}
                }
            }
            s.push('\n');
        }
        s
    }

    #[test]
    fn reads_sample_structure() {
        let doc = sample();
        assert_eq!(doc.sections.len(), 1);
        let sec = &doc.sections[0];
        assert_eq!((sec.page.width, sec.page.height), (59528, 84186));

        let text = all_text(&sec.paragraphs);
        assert!(text.starts_with("omnidoc 테스트 문서\n"));
        assert!(text.contains("HWPX 열람"), "표 안 글자도 읽는다");

        // 5번 제목 앞에서 쪽이 나뉜다
        let breaks: Vec<_> = sec.paragraphs.iter().filter(|p| p.page_break).collect();
        assert_eq!(breaks.len(), 1);
    }

    #[test]
    fn reads_styles() {
        let doc = sample();
        assert!(doc.char_styles[&1].bold && doc.char_styles[&1].size == 20.0);
        assert_eq!(doc.char_styles[&5].color, "#E03131");
        assert!(doc.char_styles[&4].underline);
        assert_eq!(doc.char_styles[&0].fonts, vec!["함초롬바탕".to_string()]);
        assert!(doc.char_styles[&0].serif);

        // 여백은 hp:case(신 단위) 값을 쓴다. hp:default는 두 배라서 4000이 나오면 틀린 것.
        let bullet = &doc.para_styles[&3];
        assert_eq!((bullet.left, bullet.indent), (2000, -1000));
        assert_eq!(bullet.bullet.as_deref(), Some("•"));

        assert_eq!(doc.border_fills[&4].background.as_deref(), Some("#E6E9EF"));
        assert!(doc.border_fills[&1].left.is_none());
    }

    #[test]
    fn reads_table_and_image() {
        let doc = sample();
        let inlines = doc.sections[0].paragraphs.iter().flat_map(|p| &p.inlines);
        let table = inlines
            .clone()
            .find_map(|i| if let Inline::Table(t) = i { Some(t) } else { None })
            .unwrap();
        assert_eq!(table.rows.len(), 5);
        assert_eq!(table.col_widths, vec![21000, 10260, 10260]);
        assert_eq!(table.rows[4][0].col_span, 3);

        let image = inlines
            .clone()
            .find_map(|i| if let Inline::Image(img) = i { Some(img) } else { None })
            .unwrap();
        assert_eq!((image.width, image.height), (24000, 9000));
        assert!(image.clip.is_none());
        assert!(doc.images["image1"].starts_with("data:image/png;base64,"));
    }

    #[test]
    fn resolves_spanned_column_widths() {
        // 2열은 병합 셀로만 알 수 있다
        let cols = resolve_col_widths(vec![Some(100), None, Some(50)], &[(0, 2, 300)], 450);
        assert_eq!(cols, vec![100, 200, 50]);
    }

    #[test]
    fn rejects_non_zip() {
        let err = read_from(std::io::Cursor::new(b"not a zip".to_vec())).unwrap_err();
        assert!(err.contains("ZIP"));
    }

    /// 실제 한글 파일 확인용. 저장소에 올리지 않는 문서가 들어 있는 폴더를 지정해서 돌린다.
    ///   OMNIDOC_HWPX_DIR=... cargo test real_files -- --ignored --nocapture
    #[test]
    #[ignore]
    fn real_files() {
        let dir = std::env::var("OMNIDOC_HWPX_DIR").expect("OMNIDOC_HWPX_DIR");
        for entry in std::fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            if path.extension().and_then(|e| e.to_str()) != Some("hwpx") {
                continue;
            }
            let started = std::time::Instant::now();
            let doc = read(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
            let paragraphs: usize = doc.sections.iter().map(|s| s.paragraphs.len()).sum();
            let pages: usize = doc
                .sections
                .iter()
                .map(|s| 1 + s.paragraphs.iter().filter(|p| p.page_break).count())
                .sum();
            let count = |pred: fn(&Inline) -> bool| -> usize {
                doc.sections
                    .iter()
                    .flat_map(|s| &s.paragraphs)
                    .flat_map(|p| &p.inlines)
                    .filter(|i| pred(i))
                    .count()
            };
            println!(
                "{}: {} ms, 문단 {paragraphs}, 쪽 {pages}, 표 {}, 그림 {}, 이미지 데이터 {}",
                path.file_name().unwrap().to_string_lossy(),
                started.elapsed().as_millis(),
                count(|i| matches!(i, Inline::Table(_))),
                count(|i| matches!(i, Inline::Image(_))),
                doc.images.len(),
            );
        }
    }
}

/// 브라우저 미리보기(src/dev/mockTauri.ts)가 쓰는 샘플 JSON을 만든다.
///   cargo test export_preview_fixture -- --ignored
#[cfg(test)]
#[test]
#[ignore]
fn export_preview_fixture() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("..");
    let doc = read(&root.join("test_file/sample.hwpx")).unwrap();
    std::fs::write(root.join("src/dev/sample-hwpx.json"), serde_json::to_string(&doc).unwrap()).unwrap();
}

/// 임의의 HWPX를 JSON으로 내보낸다 (로컬 확인용, 결과는 커밋하지 않는 위치에 둔다).
///   OMNIDOC_EXPORT_SRC=... OMNIDOC_EXPORT_DST=... cargo test export_json -- --ignored
#[cfg(test)]
#[test]
#[ignore]
fn export_json() {
    let src = std::env::var("OMNIDOC_EXPORT_SRC").expect("OMNIDOC_EXPORT_SRC");
    let dst = std::env::var("OMNIDOC_EXPORT_DST").expect("OMNIDOC_EXPORT_DST");
    let doc = read(Path::new(&src)).unwrap();
    std::fs::write(dst, serde_json::to_string(&doc).unwrap()).unwrap();
}
