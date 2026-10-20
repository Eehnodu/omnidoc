//! HWPX (OWPML, KS X 6101) 읽기.
//!
//! - 컨테이너: ZIP (mimetype, version.xml, Contents/content.hpf, Contents/header.xml,
//!   Contents/sectionN.xml, BinData/ ...)
//! - header.xml: 글꼴 · 글자 모양(charPr) · 문단 모양(paraPr) · 테두리/배경(borderFill)
//! - sectionN.xml: 문단(hp:p) > 글자 묶음(hp:run) > 글자(hp:t) · 표(hp:tbl) · 그림(hp:pic)
//!
//! 쪽 나눔은 명시적인 것만 읽고, 나머지는 프런트엔드가 실제 높이를 재서 정한다.

use super::common::{apply_numbering, carry_page_decorations, export_lists, HeadInfo, NumberLevel, Numbering};
use super::resolve_col_widths;
use crate::model::*;
use base64::Engine;
use roxmltree::{Document, Node};
use std::cell::Cell as StdCell;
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

/// 파일 경로로 읽기 (테스트 · JSON 내보내기용. 앱은 원본을 보관하려고 read_from을 쓴다)
#[allow(dead_code)]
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
    PART.with(|p| p.set(HEADER_PART));

    let mut doc = FlowDocument::default();
    let numbering = parse_header(&header, &mut doc);

    let mut outline_ids = Vec::new();
    for (index, href) in package.sections.iter().enumerate() {
        PART.with(|p| p.set(index as u32 + 1));
        let xml = read_entry(&mut zip, href)?;
        let section = Document::parse(&xml).map_err(|e| format!("{href} 해석 실패: {e}"))?;
        let (mut section, outline_id, masters) = parse_section(&section, &doc.para_styles);
        // 바탕쪽은 따로 된 XML에 있다 (보기 전용이라 원본 위치는 저장에 쓰지 않는 번호로 둔다)
        PART.with(|p| p.set(MASTER_PART));
        for id in masters {
            let Some(href) = package.masters.get(&id) else { continue };
            let Ok(xml) = read_entry(&mut zip, href) else { continue };
            if let Ok(master) = Document::parse(&xml) {
                if let Some(m) = parse_master_page(master.root_element(), &doc.para_styles) {
                    section.decor.master_pages.push(m);
                }
            }
        }
        doc.sections.push(section);
        outline_ids.push(outline_id);
    }
    PART.with(|p| p.set(HEADER_PART));
    carry_page_decorations(&mut doc.sections);
    apply_numbering(&mut doc.sections, &numbering, &outline_ids);
    export_lists(&mut doc, &numbering, &outline_ids);

    for (id, (href, mime)) in &package.images {
        if let Some(url) = read_image(&mut zip, href, mime) {
            doc.images.insert(id.clone(), url);
        }
    }

    Ok(doc)
}

// ───────── 원본 위치 ─────────

thread_local! {
    /// 지금 읽는 XML 파일 (Src.part). 문단 · 표 · 도형 함수마다 넘기지 않으려고 여기 둔다.
    static PART: StdCell<u32> = const { StdCell::new(HEADER_PART) };
}

/// 바탕쪽 XML (저장할 때 고치지 않으므로 어느 부분과도 겹치지 않는 번호)
const MASTER_PART: u32 = 0x4000_0000;

fn src_of(n: Node) -> Src {
    let r = n.range();
    Src { part: PART.with(|p| p.get()), start: r.start as u32, end: r.end as u32 }
}

/// 문단(hp:p) 목록의 원본 위치: 첫 문단 시작 ~ 마지막 문단 끝
fn list_src(parent: Node) -> Option<Src> {
    let mut ps = parent.children().filter(|n| is(n, NS_HP, "p"));
    let first = ps.next()?;
    let last = ps.last().unwrap_or(first);
    Some(Src { part: PART.with(|p| p.get()), start: first.range().start as u32, end: last.range().end as u32 })
}

// ───────── 패키지 ─────────

pub(super) struct Package {
    pub(super) header: String,
    pub(super) sections: Vec<String>,
    /// 매니페스트 id → (경로, MIME)
    pub(super) images: HashMap<String, (String, String)>,
    /// 바탕쪽: 매니페스트 id → 경로
    pub(super) masters: HashMap<String, String>,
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

pub(super) fn read_package<R: Read + Seek>(zip: &mut ZipArchive<R>) -> Result<Package, String> {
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

    let masters = items
        .iter()
        .filter(|(_, (href, _))| href.to_ascii_lowercase().contains("masterpage"))
        .map(|(id, (href, _))| (id.clone(), href.clone()))
        .collect();
    let images = items
        .into_iter()
        .filter(|(_, (_, mime))| mime.starts_with("image/"))
        .collect();

    Ok(Package { header, sections, images, masters })
}

fn read_image<R: Read + Seek>(zip: &mut ZipArchive<R>, href: &str, mime: &str) -> Option<String> {
    let mut entry = zip.by_name(href).ok()?;
    if entry.size() > MAX_IMAGE_BYTES {
        return None;
    }
    let mut bytes = Vec::with_capacity(entry.size() as usize);
    entry.read_to_end(&mut bytes).ok()?;
    // WMF · EMF는 브라우저가 못 그려서 SVG로 바꾼다
    if let Some(svg) = super::metafile::to_svg_url(&bytes) {
        return Some(svg);
    }
    let data = base64::engine::general_purpose::STANDARD.encode(bytes);
    Some(format!("data:{mime};base64,{data}"))
}

// ───────── header.xml ─────────

struct Font {
    face: String,
    serif: bool,
}

fn parse_header(header: &Document, doc: &mut FlowDocument) -> Numbering {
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
        let mut style = parse_char_pr(cp, &fonts);
        style.src = Some(src_of(cp));
        doc.char_styles.insert(id, style);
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
        style.src = Some(src_of(pp));
        if let Some((tabs, auto_right)) = attr_u32(pp, "tabPrIDRef").and_then(|t| tab_defs.get(&t)) {
            style.tabs = tabs.clone();
            style.auto_tab_right = *auto_right;
        }
        doc.para_styles.insert(id, style);
    }

    for bf in header.descendants().filter(|n| is(n, NS_HH, "borderFill")) {
        let Some(id) = attr_u32(bf, "id") else { continue };
        let mut fill = parse_border_fill(bf);
        fill.src = Some(src_of(bf));
        doc.border_fills.insert(id, fill);
    }

    // 문단 번호 정의: numbering > paraHead(수준 1부터 · 번호 모양 · 시작 번호 · 형식 "^1.")
    let mut definitions = HashMap::new();
    for nb in header.descendants().filter(|n| is(n, NS_HH, "numbering")) {
        let Some(id) = attr_u32(nb, "id") else { continue };
        let mut levels: Vec<NumberLevel> = (0..7).map(|_| NumberLevel { format: String::new(), shape: NumberFormat::Digit, start: 1 }).collect();
        for head in nb.children().filter(|n| is(n, NS_HH, "paraHead")) {
            let Some(level) = attr_u32(head, "level").and_then(|l| l.checked_sub(1)).map(|l| l as usize).filter(|l| *l < 7) else { continue };
            levels[level] = NumberLevel {
                format: head.text().unwrap_or("").to_string(),
                shape: number_format(head.attribute("numFormat")),
                start: attr_u32(head, "start").unwrap_or(1).max(1),
            };
        }
        definitions.insert(id, levels);
    }
    // 문단 모양의 머리: OUTLINE(개요) · NUMBER(번호) · BULLET(글머리표), 수준은 0부터
    let heads = header
        .descendants()
        .filter(|n| is(n, NS_HH, "paraPr"))
        .filter_map(|pp| {
            let id = attr_u32(pp, "id")?;
            let h = child(pp, NS_HH, "heading")?;
            let kind = match h.attribute("type") {
                Some("OUTLINE") => 1,
                Some("NUMBER") => 2,
                Some("BULLET") => 3,
                _ => 0,
            };
            Some((id, HeadInfo { kind, level: attr_u32(h, "level").unwrap_or(0) as usize, numbering: attr_u32(h, "idRef").unwrap_or(0) }))
        })
        .collect();
    Numbering { heads, definitions }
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

    let underline_el = child(cp, NS_HH, "underline");
    let underline = underline_el.and_then(|u| u.attribute("type")).is_some_and(|t| t != "NONE");
    let underline_style = match underline_el.and_then(|u| u.attribute("shape")).unwrap_or("SOLID") {
        "DASH" | "LONG_DASH" | "DASH_DOT" | "DASH_DOT_DOT" => Some("dashed"),
        "DOT" | "CIRCLE" => Some("dotted"),
        "DOUBLE_SLIM" | "SLIM_THICK" | "THICK_SLIM" | "SLIM_THICK_SLIM" => Some("double"),
        "WAVE" | "DOUBLE_WAVE" => Some("wavy"),
        "THICK_3D" | "THICK_3D_REVERS_LIGHTING" => Some("thick"),
        _ => None,
    }
    .map(String::from);
    let underline_color = underline_el.and_then(|u| color(u.attribute("color")));
    let emphasis = match cp.attribute("symMark") {
        Some("DOT_ABOVE") => Some("dot"),
        Some("RING_ABOVE") => Some("circle"),
        Some("DOT_BELOW") => Some("under-dot"),
        _ => None,
    }
    .map(String::from);
    // 한글은 취소선이 없는 글자에도 shape="3D"를 넣어 둔다 (HWP의 선 모양 15 = 없음과 같은 값)
    let strike = child(cp, NS_HH, "strikeout")
        .and_then(|s| s.attribute("shape"))
        .is_some_and(|s| s != "NONE" && s != "3D");

    CharStyle { src: None, base: None, caps: false, small_caps: false, underline_style, underline_color, emphasis, revision: None, comment: false,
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
        ratio: child(cp, NS_HH, "ratio").and_then(|s| attr_i32(s, "hangul")).filter(|r| *r > 0).unwrap_or(100),
        text_shadow: child(cp, NS_HH, "shadow").filter(|s| s.attribute("type").is_some_and(|t| t != "NONE")).map(|s| TextShadow {
            color: color(s.attribute("color")).unwrap_or_else(|| "#B2B2B2".into()),
            x: attr_i32(s, "offsetX").unwrap_or(10),
            y: attr_i32(s, "offsetY").unwrap_or(10),
        }),
        outline: child(cp, NS_HH, "outline").and_then(|o| o.attribute("type")).is_some_and(|t| t != "NONE"),
        emboss: child(cp, NS_HH, "emboss").is_some(),
        engrave: child(cp, NS_HH, "engrave").is_some(),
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

    ParaStyle { src: None, base: None,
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
        list: None,
        border_fill: border.and_then(|b| attr_u32(b, "borderFillIDRef")),
        border_offset: border
            .map(|b| {
                let g = |k| attr_i32(b, k).unwrap_or(0);
                [g("offsetTop"), g("offsetRight"), g("offsetBottom"), g("offsetLeft")]
            })
            .unwrap_or([0; 4]),
        border_connect: border.is_some_and(|b| b.attribute("connect") == Some("1")),
        tabs: Vec::new(),
        auto_tab_right: false,
    }
}

/// 단 구분선 (hp:colLine)
fn col_line(col_pr: Node) -> Option<Border> {
    let b = child(col_pr, NS_HP, "colLine")?;
    let style = match b.attribute("type")? {
        "NONE" => return None,
        "DOT" | "CIRCLE" => BorderStyle::Dotted,
        t if t.contains("DASH") => BorderStyle::Dashed,
        t if t.contains("SLIM") || t.starts_with("DOUBLE") => BorderStyle::Double,
        _ => BorderStyle::Solid,
    };
    let width = b.attribute("width").and_then(|w| w.trim_end_matches("mm").trim().parse::<f32>().ok()).unwrap_or(0.12);
    Some(Border { style, width, color: color(b.attribute("color")).unwrap_or_else(|| "#000000".into()) })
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

    // 대각선: 모양은 hh:diagonal 하나, 방향마다 켜짐(hh:slash · hh:backSlash type이 NONE이 아님)
    let diagonal = border("diagonal");
    let on = |name: &str| child(bf, NS_HH, name).and_then(|n| n.attribute("type")).is_some_and(|t| t != "NONE");
    BorderFill {
        left: border("leftBorder"),
        right: border("rightBorder"),
        top: border("topBorder"),
        bottom: border("bottomBorder"),
        background,
        slash: diagonal.clone().filter(|_| on("slash")),
        back_slash: diagonal.filter(|_| on("backSlash")),
        src: None,
    }
}

// ───────── sectionN.xml ─────────

/// 구역 하나와 그 구역의 개요 번호 정의 번호(secPr outlineShapeIDRef), 바탕쪽 매니페스트 id들
fn parse_section(section: &Document, para_styles: &BTreeMap<u32, ParaStyle>) -> (Section, u32, Vec<String>) {
    let root = section.root_element();
    let page = root
        .descendants()
        .find(|n| is(n, NS_HP, "pagePr"))
        .map(parse_page)
        .unwrap_or_default();
    let outline_id = root
        .descendants()
        .find(|n| is(n, NS_HP, "secPr"))
        .and_then(|s| attr_u32(s, "outlineShapeIDRef"))
        .unwrap_or(0);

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

    // 머리말 · 꼬리말 · 쪽 번호 · 단 정의는 본문 문단 안 컨트롤로 들어 있지만 구역 전체에 적용한다
    let mut headers = Vec::new();
    let mut footers = Vec::new();
    let mut page_number = None;
    let mut columns = None;
    for n in root.descendants().filter(|n| n.is_element() && n.tag_name().namespace() == Some(NS_HP)) {
        match n.tag_name().name() {
            name @ ("header" | "footer") => {
                let apply = match n.attribute("applyPageType") {
                    Some("EVEN") => PageApply::Even,
                    Some("ODD") => PageApply::Odd,
                    _ => PageApply::Both,
                };
                let sub = child(n, NS_HP, "subList");
                let item = HeaderFooter {
                    list: sub.and_then(list_src),
                    apply,
                    paragraphs: sub.map(|s| sub_paragraphs(s, para_styles)).unwrap_or_default(),
                    v_align: sub.map(v_align_of).unwrap_or(VAlign::Top),
                };
                if name == "header" { headers.push(item) } else { footers.push(item) }
            }
            "pageNum" if page_number.is_none() => page_number = parse_page_num(n),
            "colPr" if columns.is_none() => {
                let count = attr_u32(n, "colCount").unwrap_or(1);
                if count > 1 {
                    columns = Some(Columns { count, gap: attr_i32(n, "sameGap").unwrap_or(1134), line: col_line(n) });
                }
            }
            _ => {}
        }
    }

    let sec_pr = root.descendants().find(|n| is(n, NS_HP, "secPr"));
    let decor = sec_pr.map(parse_decor).unwrap_or_default();
    let masters = sec_pr
        .map(|s| {
            s.children()
                .filter(|n| is(n, NS_HP, "masterPage"))
                .filter_map(|n| n.attribute("idRef").map(String::from))
                .collect()
        })
        .unwrap_or_default();

    // 단 정의가 둘째부터 나오는 문단에서 단 설정이 바뀐다
    let mut column_changes = Vec::new();
    let mut seen_first = false;
    for (i, p) in root.children().filter(|n| is(n, NS_HP, "p")).enumerate() {
        for c in p.descendants().filter(|n| is(n, NS_HP, "colPr")) {
            // 표 · 글상자 안 문단의 단 정의는 본문 단과 상관없다
            if c.ancestors().any(|a| is(&a, NS_HP, "subList")) {
                continue;
            }
            if !seen_first {
                seen_first = true;
                continue;
            }
            let count = attr_u32(c, "colCount").unwrap_or(1);
            let columns = (count > 1).then(|| Columns { count, gap: attr_i32(c, "sameGap").unwrap_or(1134), line: col_line(c) });
            column_changes.push(ColumnChange { paragraph: i, columns });
        }
    }

    (Section { list: list_src(root), page, paragraphs, headers, footers, page_number, columns, decor, column_changes, sect: None, continuous: false, outline: None }, outline_id, masters)
}

/// 구역 설정의 쪽 테두리/배경 · 첫 쪽 감추기
fn parse_decor(sec_pr: Node) -> PageDecor {
    let mut decor = PageDecor::default();
    if let Some(v) = child(sec_pr, NS_HP, "visibility") {
        let on = |k: &str| v.attribute(k) == Some("1");
        let show = |k: &str| match v.attribute(k) {
            Some("HIDE_FIRST") => ShowOn::HideFirst,
            Some("SHOW_FIRST") | Some("SHOW_FIRST_ONLY") => ShowOn::FirstOnly,
            _ => ShowOn::All,
        };
        decor.first = FirstPageHide {
            header: on("hideFirstHeader"),
            footer: on("hideFirstFooter"),
            master_page: on("hideFirstMasterPage"),
            page_number: on("hideFirstPageNum"),
            border: show("border"),
            fill: show("fill"),
        };
    }
    for b in sec_pr.children().filter(|n| is(n, NS_HP, "pageBorderFill")) {
        let Some(border_fill) = attr_u32(b, "borderFillIDRef") else { continue };
        let offset = child(b, NS_HP, "offset");
        let o = |k: &str| offset.and_then(|n| attr_i32(n, k)).unwrap_or(0);
        decor.borders.push(PageBorder {
            apply: match b.attribute("type") {
                Some("EVEN") => PageApply::Even,
                Some("ODD") => PageApply::Odd,
                _ => PageApply::Both,
            },
            border_fill,
            from_paper: b.attribute("textBorder") != Some("CONTENT"),
            header_inside: b.attribute("headerInside") == Some("1"),
            footer_inside: b.attribute("footerInside") == Some("1"),
            fill_area: match b.attribute("fillArea") {
                Some("PAGE") => FillArea::Page,
                Some("BORDER") => FillArea::Border,
                _ => FillArea::Paper,
            },
            offset: [o("left"), o("right"), o("top"), o("bottom")],
        });
    }
    decor
}

/// 바탕쪽 XML (hm:masterPage > hp:subList > hp:p …)
fn parse_master_page(root: Node, para_styles: &BTreeMap<u32, ParaStyle>) -> Option<MasterPage> {
    let sub = child(root, NS_HP, "subList")?;
    let apply = match root.attribute("type") {
        Some("EVEN") => MasterApply::Even,
        Some("ODD") => MasterApply::Odd,
        Some("LAST_PAGE") => MasterApply::Last,
        Some("OPTIONAL_PAGE") => MasterApply::Page(attr_u32(root, "pageNumber").unwrap_or(1).max(1)),
        _ => MasterApply::Both,
    };
    Some(MasterPage {
        apply,
        paragraphs: sub_paragraphs(sub, para_styles),
        width: attr_i32(sub, "textWidth").unwrap_or(0),
        height: attr_i32(sub, "textHeight").unwrap_or(0),
        duplicate: root.attribute("pageDuplicate") == Some("1"),
        front: root.attribute("pageFront") == Some("1"),
    })
}

/// 쪽 번호 위치: pos(BOTTOM_CENTER 등) · formatType · sideChar(번호 양옆 장식, 예: "- 1 -")
fn parse_page_num(n: Node) -> Option<PageNumber> {
    let position = match n.attribute("pos")? {
        "TOP_LEFT" => PageNumberPosition::TopLeft,
        "TOP_CENTER" => PageNumberPosition::TopCenter,
        "TOP_RIGHT" => PageNumberPosition::TopRight,
        "BOTTOM_LEFT" => PageNumberPosition::BottomLeft,
        "BOTTOM_CENTER" => PageNumberPosition::BottomCenter,
        "BOTTOM_RIGHT" => PageNumberPosition::BottomRight,
        "OUTSIDE_TOP" => PageNumberPosition::OutsideTop,
        "OUTSIDE_BOTTOM" => PageNumberPosition::OutsideBottom,
        "INSIDE_TOP" => PageNumberPosition::InsideTop,
        "INSIDE_BOTTOM" => PageNumberPosition::InsideBottom,
        _ => return None,
    };
    let side = n.attribute("sideChar").unwrap_or("").trim().to_string();
    Some(PageNumber {
        position,
        format: number_format(n.attribute("formatType")),
        prefix: side.clone(),
        suffix: side,
    })
}

/// HWPX 번호 모양 이름 → 번호 모양
fn number_format(name: Option<&str>) -> NumberFormat {
    match name.unwrap_or("DIGIT") {
        "CIRCLED_DIGIT" => NumberFormat::CircledDigit,
        "ROMAN_CAPITAL" => NumberFormat::RomanUpper,
        "ROMAN_SMALL" => NumberFormat::RomanLower,
        "LATIN_CAPITAL" => NumberFormat::LatinUpper,
        "LATIN_SMALL" => NumberFormat::LatinLower,
        "CIRCLED_LATIN_CAPITAL" => NumberFormat::CircledLatinUpper,
        "CIRCLED_LATIN_SMALL" => NumberFormat::CircledLatinLower,
        "HANGUL_SYLLABLE" => NumberFormat::Hangul,
        "CIRCLED_HANGUL_SYLLABLE" => NumberFormat::CircledHangul,
        "HANGUL_JAMO" => NumberFormat::HangulJamo,
        "CIRCLED_HANGUL_JAMO" => NumberFormat::CircledHangulJamo,
        "HANGUL_PHONETIC" => NumberFormat::HangulNumber,
        "IDEOGRAPH" => NumberFormat::HanjaNumber,
        "CIRCLED_IDEOGRAPH" => NumberFormat::CircledHanjaNumber,
        _ => NumberFormat::Digit,
    }
}

fn v_align_of(sub_list: Node) -> VAlign {
    match sub_list.attribute("vertAlign") {
        Some("CENTER") => VAlign::Middle,
        Some("BOTTOM") => VAlign::Bottom,
        _ => VAlign::Top,
    }
}

/// subList 안 문단들 (표 칸 · 글상자 · 머리말 · 각주 공통)
fn sub_paragraphs(sub_list: Node, para_styles: &BTreeMap<u32, ParaStyle>) -> Vec<Paragraph> {
    sub_list
        .children()
        .filter(|n| is(n, NS_HP, "p"))
        .map(|p| {
            let mut para = parse_paragraph(p, para_styles);
            para.page_break = false;
            para
        })
        .collect()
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

/// 문단 하나를 읽는 동안 이어지는 상태 (하이퍼링크는 필드 시작 ~ 끝까지 여러 글자 묶음에 걸친다)
struct ParaState {
    inlines: Vec<Inline>,
    link: Option<String>,
    /// 형광펜 (시작 ~ 끝이 여러 글자 묶음에 걸칠 수 있다)
    mark: Option<String>,
    page_number_reset: Option<u32>,
    hide: Option<PageHide>,
}

const SHAPE_TAGS: &[&str] = &["pic", "rect", "ellipse", "arc", "line", "polygon", "curve", "container", "connectLine"];

fn parse_paragraph(p: Node, para_styles: &BTreeMap<u32, ParaStyle>) -> Paragraph {
    let style = attr_u32(p, "paraPrIDRef").unwrap_or(0);
    let page_break = p.attribute("pageBreak") == Some("1")
        || para_styles.get(&style).is_some_and(|s| s.page_break_before);

    let char_style = p
        .children()
        .find(|n| is(n, NS_HP, "run"))
        .and_then(|r| attr_u32(r, "charPrIDRef"))
        .unwrap_or(0);

    let mut st = ParaState { inlines: Vec::new(), link: None, mark: None, page_number_reset: None, hide: None };
    for run in p.children().filter(|n| is(n, NS_HP, "run")) {
        let char_style = attr_u32(run, "charPrIDRef").unwrap_or(0);
        for item in run.children().filter(|n| n.is_element()) {
            // 우리가 모르는 이름공간의 조각도 저장할 때 잃지 않게 둔다
            if item.tag_name().namespace() != Some(NS_HP) {
                st.inlines.push(Inline::Hidden { src: src_of(item), show: None });
                continue;
            }
            let before = st.inlines.len();
            match item.tag_name().name() {
                "t" => parse_text(item, char_style, &mut st),
                "tbl" => st.inlines.push(Inline::Table(parse_table(item, para_styles))),
                "equation" => st.inlines.push(Inline::Equation(parse_equation(item, char_style))),
                // 단 정의 · 머리말 등은 구역에서 읽고, 여기서는 글자 흐름에 끼는 컨트롤만 다룬다
                "ctrl" => {
                    for c in item.children().filter(|n| n.is_element()) {
                        parse_ctrl(c, char_style, para_styles, &mut st);
                    }
                }
                name if SHAPE_TAGS.contains(&name) => {
                    if let Some(shape) = parse_shape(item, true, para_styles) {
                        st.inlines.push(Inline::Shape(shape));
                    }
                }
                _ => parse_ctrl(item, char_style, para_styles, &mut st),
            }
            if item.tag_name().name() != "t" {
                remember_src(&mut st.inlines, before, src_of(item));
                // 글자 겹치기 · 덧말은 편집하지 않고 그리기만 한다
                let one = st.inlines.len() == before + 1;
                if let (true, Some(Inline::Hidden { show, .. })) = (one, st.inlines.last_mut()) {
                    *show = hwpx_shown(item, char_style);
                }
            }
        }
    }

    let mut para = Paragraph::new(style, char_style, page_break, st.inlines);
    para.src = Some(src_of(p));
    para.page_number_reset = st.page_number_reset;
    para.hide = st.hide;
    para
}

/// 글자 겹치기(hp:compose) · 덧말(hp:dutmal)의 그릴 내용
fn hwpx_shown(n: Node, style: u32) -> Option<Shown> {
    match n.tag_name().name() {
        "compose" => {
            let text = n.attribute("composeText").unwrap_or("").to_string();
            (!text.is_empty()).then(|| Shown::Compose {
                style,
                text,
                circle: n.attribute("circleType").unwrap_or("CHAR").to_string(),
                spread: n.attribute("composeType") == Some("SPREAD"),
                size: attr_i32(n, "charSz").unwrap_or(0),
            })
        }
        "dutmal" => {
            let text = |name: &str| child(n, NS_HP, name).and_then(|t| t.text()).unwrap_or("").to_string();
            Some(Shown::Dutmal { style, main: text("mainText"), sub: text("subText"), below: n.attribute("posType") == Some("BOTTOM") })
        }
        _ => None,
    }
}

/// 글자 묶음 안 조각 하나(표 · 도형 · 컨트롤 …)를 읽은 뒤: 개체 하나가 생겼으면 그 개체에 원본 위치를 달고,
/// 아무것도 안 생겼으면(구역 정의 · 머리말 · 필드 등) 그리지 않는 조각으로 남긴다.
fn remember_src(inlines: &mut Vec<Inline>, before: usize, src: Src) {
    match inlines.len() - before {
        0 => inlines.push(Inline::Hidden { src, show: None }),
        1 => match inlines.last_mut() {
            Some(Inline::Table(t)) => t.src = Some(src),
            Some(Inline::Shape(s)) => s.src = Some(src),
            Some(Inline::Equation(e)) => e.src = Some(src),
            Some(Inline::AutoNumber { src: s, .. }) | Some(Inline::Note { src: s, .. }) => *s = Some(src),
            _ => {}
        },
        _ => {}
    }
}

fn parse_ctrl(c: Node, style: u32, para_styles: &BTreeMap<u32, ParaStyle>, st: &mut ParaState) {
    if c.tag_name().namespace() != Some(NS_HP) {
        return;
    }
    match c.tag_name().name() {
        "autoNum" => {
            let format = child(c, NS_HP, "autoNumFormat");
            let ch = |k: &str| format.and_then(|f| f.attribute(k)).unwrap_or("").to_string();
            st.inlines.push(Inline::AutoNumber { src: None,
                style,
                kind: match c.attribute("numType") {
                    Some("FOOTNOTE") => AutoNumberKind::Footnote,
                    Some("ENDNOTE") => AutoNumberKind::Endnote,
                    Some("PICTURE") => AutoNumberKind::Picture,
                    Some("TABLE") => AutoNumberKind::Table,
                    Some("EQUATION") => AutoNumberKind::Equation,
                    Some("TOTAL_PAGE") => AutoNumberKind::TotalPages,
                    _ => AutoNumberKind::Page,
                },
                format: number_format(format.and_then(|f| f.attribute("type"))),
                number: attr_u32(c, "num").unwrap_or(0),
                prefix: ch("prefixChar"),
                suffix: ch("suffixChar"),
            });
        }
        "newNum" if c.attribute("numType") == Some("PAGE") => {
            st.page_number_reset = attr_u32(c, "num");
        }
        "pageHiding" => {
            let on = |k: &str| c.attribute(k) == Some("1");
            st.hide = Some(PageHide { header: on("hideHeader"), footer: on("hideFooter"), page_number: on("hidePageNum") });
        }
        name @ ("footNote" | "endNote") => {
            let sub = child(c, NS_HP, "subList");
            let paragraphs = sub.map(|s| sub_paragraphs(s, para_styles)).unwrap_or_default();
            st.inlines.push(Inline::Note { src: None, list: sub.and_then(list_src), style, endnote: name == "endNote", paragraphs });
        }
        "fieldBegin" if c.attribute("type") == Some("HYPERLINK") => {
            // 명령 문자열("http\://주소;1;0;0;")이나 경로에서 문서 밖 주소만 꺼낸다
            let param = |name: &str| {
                c.descendants()
                    .find(|n| is(n, NS_HP, "stringParam") && n.attribute("name") == Some(name))
                    .and_then(|n| n.text())
                    .map(String::from)
            };
            st.link = param("Command")
                .and_then(|cmd| external_url(&cmd))
                .or_else(|| param("Path").and_then(|p| external_url(&p)));
        }
        "fieldEnd" => st.link = None,
        _ => {}
    }
}

/// 필드 명령에서 http · https · mailto 주소만 꺼낸다. 문서 안 책갈피(?#…)는 뺀다.
fn external_url(command: &str) -> Option<String> {
    let url = command.split(';').next()?.replace("\\:", ":");
    let lower = url.to_ascii_lowercase();
    (lower.starts_with("http://") || lower.starts_with("https://") || lower.starts_with("mailto:")).then_some(url)
}

fn parse_text(t: Node, style: u32, st: &mut ParaState) {
    let link = st.link.clone();
    for node in t.children() {
        let mark = st.mark.clone();
        let put = |inlines: &mut Vec<Inline>, s: &str| push_text(inlines, style, s, link.as_deref(), mark.as_deref());
        if node.is_text() {
            put(&mut st.inlines, node.text().unwrap_or(""));
            continue;
        }
        match node.tag_name().name() {
            "tab" => st.inlines.push(Inline::Tab { style }),
            "lineBreak" => st.inlines.push(Inline::LineBreak),
            "nbSpace" => put(&mut st.inlines, "\u{00A0}"),
            "fwSpace" => put(&mut st.inlines, "\u{3000}"),
            "hyphen" => put(&mut st.inlines, "-"),
            "markpenBegin" => st.mark = color(node.attribute("color")).or_else(|| Some("#FFFF00".into())),
            "markpenEnd" => st.mark = None,
            _ => {}
        }
    }
}

fn push_text(out: &mut Vec<Inline>, style: u32, s: &str, link: Option<&str>, mark: Option<&str>) {
    if s.is_empty() {
        return;
    }
    // 한컴 옛한글(한양 PUA) 글자는 첫가끝 자모로 바꿔 어느 글꼴로도 조합되게 한다
    let converted = super::hanyang::convert(s);
    let s = converted.as_ref();
    if let Some(Inline::Text { style: last, text, link: last_link, mark: last_mark }) = out.last_mut() {
        if *last == style && last_link.as_deref() == link && last_mark.as_deref() == mark {
            text.push_str(s);
            return;
        }
    }
    out.push(Inline::Text { style, text: s.to_string(), link: link.map(String::from), mark: mark.map(String::from) });
}

// ───────── 도형 ─────────

/// 2×3 아핀 변환 [e1 e2 e3; e4 e5 e6]
type Affine = [f64; 6];

fn affine_of(n: Node) -> Affine {
    let g = |k: &str| n.attribute(k).and_then(|v| v.parse::<f64>().ok()).unwrap_or(0.0);
    [g("e1"), g("e2"), g("e3"), g("e4"), g("e5"), g("e6")]
}

fn multiply(a: Affine, b: Affine) -> Affine {
    [
        a[0] * b[0] + a[1] * b[3],
        a[0] * b[1] + a[1] * b[4],
        a[0] * b[2] + a[1] * b[5] + a[2],
        a[3] * b[0] + a[4] * b[3],
        a[3] * b[1] + a[4] * b[4],
        a[3] * b[2] + a[4] * b[5] + a[5],
    ]
}

/// 묶음 안 도형의 위치 · 크기. 원래 크기(orgSz) 상자를 renderingInfo의 이동 · 크기 · 회전 행렬로 옮긴 뒤 감싸는 상자.
/// (묶음 안 도형은 curSz가 0인 경우가 많아서 행렬로 구한다)
fn transformed_box(shape: Node, org_w: f64, org_h: f64) -> Option<(f64, f64, f64, f64)> {
    let info = child(shape, NS_HP, "renderingInfo")?;
    let mut m: Option<Affine> = None;
    for mat in info.children().filter(|n| n.is_element()) {
        let a = affine_of(mat);
        m = Some(match m {
            None => a,
            Some(prev) => multiply(prev, a),
        });
    }
    let m = m?;
    let pts = [(0.0, 0.0), (org_w, 0.0), (0.0, org_h), (org_w, org_h)]
        .map(|(x, y)| (m[0] * x + m[1] * y + m[2], m[3] * x + m[4] * y + m[5]));
    let (min_x, max_x) = pts.iter().fold((f64::MAX, f64::MIN), |(lo, hi), p| (lo.min(p.0), hi.max(p.0)));
    let (min_y, max_y) = pts.iter().fold((f64::MAX, f64::MIN), |(lo, hi), p| (lo.min(p.1), hi.max(p.1)));
    Some((min_x, min_y, max_x - min_x, max_y - min_y))
}

fn size_of(n: Node, name: &str) -> (i32, i32) {
    child(n, NS_HP, name)
        .map(|s| (attr_i32(s, "width").unwrap_or(0), attr_i32(s, "height").unwrap_or(0)))
        .unwrap_or((0, 0))
}

/// 그리기 개체 하나. 맨 바깥 개체는 hp:sz · hp:pos가 크기 · 위치 기준이고, 묶음 안 개체는 행렬로 구한다.
fn parse_shape(n: Node, top_level: bool, para_styles: &BTreeMap<u32, ParaStyle>) -> Option<Shape> {
    let name = n.tag_name().name();
    let (org_w, org_h) = size_of(n, "orgSz");
    let (cur_w, cur_h) = size_of(n, "curSz");

    let (mut x, mut y, mut width, mut height) = if top_level {
        let (w, h) = size_of(n, "sz");
        let pick = |a: i32, b: i32, c: i32| if a > 0 { a } else if b > 0 { b } else { c };
        (0, 0, pick(w, cur_w, org_w), pick(h, cur_h, org_h))
    } else if let Some((bx, by, bw, bh)) = transformed_box(n, org_w as f64, org_h as f64) {
        (bx.round() as i32, by.round() as i32, bw.round() as i32, bh.round() as i32)
    } else {
        let off = child(n, NS_HP, "offset");
        (
            off.and_then(|o| attr_i32(o, "x")).unwrap_or(0),
            off.and_then(|o| attr_i32(o, "y")).unwrap_or(0),
            if cur_w > 0 { cur_w } else { org_w },
            if cur_h > 0 { cur_h } else { org_h },
        )
    };
    // 선은 두께가 0인 쪽이 있을 수 있다
    width = width.max(0);
    height = height.max(0);

    let norm = |px: i32, py: i32| [px as f32 / org_w.max(1) as f32, py as f32 / org_h.max(1) as f32];
    let point = |p: Node| (attr_i32(p, "x").unwrap_or(0), attr_i32(p, "y").unwrap_or(0));

    let kind = match name {
        "rect" => ShapeKind::Rect { radius: attr_i32(n, "ratio").unwrap_or(0) as f32 },
        "ellipse" | "arc" => ShapeKind::Ellipse,
        "line" | "connectLine" => {
            let (sx, sy) = child(n, NS_HC, "startPt").map(point).unwrap_or((0, 0));
            let (ex, ey) = child(n, NS_HC, "endPt").map(point).unwrap_or((org_w, org_h));
            let [x1, y1] = norm(sx, sy);
            let [x2, y2] = norm(ex, ey);
            ShapeKind::Line { x1, y1, x2, y2 }
        }
        "polygon" => ShapeKind::Polygon {
            points: n.children().filter(|c| is(c, NS_HC, "pt")).map(|p| { let (a, b) = point(p); norm(a, b) }).collect(),
            closed: true,
        },
        "curve" => {
            // 구간마다 시작점, 마지막 구간은 끝점까지
            let segs: Vec<Node> = n.children().filter(|c| is(c, NS_HP, "seg")).collect();
            let mut points: Vec<[f32; 2]> = segs.iter().map(|s| norm(attr_i32(*s, "x1").unwrap_or(0), attr_i32(*s, "y1").unwrap_or(0))).collect();
            if let Some(last) = segs.last() {
                points.push(norm(attr_i32(*last, "x2").unwrap_or(0), attr_i32(*last, "y2").unwrap_or(0)));
            }
            ShapeKind::Polygon { points, closed: false }
        }
        "pic" => {
            let img = n.descendants().find(|c| is(c, NS_HC, "img"))?;
            let effect = ImageEffect {
                gray: img.attribute("effect") == Some("GRAY_SCALE"),
                black_white: img.attribute("effect") == Some("BLACK_WHITE"),
                bright: attr_i32(img, "bright").unwrap_or(0),
                contrast: attr_i32(img, "contrast").unwrap_or(0),
            };
            let plain = !effect.gray && !effect.black_white && effect.bright == 0 && effect.contrast == 0;
            ShapeKind::Picture { image: img.attribute("binaryItemIDRef")?.to_string(), clip: pic_clip(n), effect: (!plain).then_some(effect) }
        }
        "container" => {
            // 자식 위치 · 크기는 묶음의 원래 크기 기준이라 지금 크기에 맞춰 늘리거나 줄인다
            let (sx, sy) = (width as f32 / org_w.max(1) as f32, height as f32 / org_h.max(1) as f32);
            let children = n
                .children()
                .filter(|c| c.is_element() && c.tag_name().namespace() == Some(NS_HP) && SHAPE_TAGS.contains(&c.tag_name().name()))
                .filter_map(|c| parse_shape(c, false, para_styles))
                .map(|mut c| {
                    c.x = (c.x as f32 * sx) as i32;
                    c.y = (c.y as f32 * sy) as i32;
                    c.width = (c.width as f32 * sx) as i32;
                    c.height = (c.height as f32 * sy) as i32;
                    c
                })
                .collect();
            ShapeKind::Group { children }
        }
        _ => return None,
    };

    let line = child(n, NS_HP, "lineShape").and_then(|l| {
        let style = match l.attribute("style")? {
            "NONE" => return None,
            "SOLID" => BorderStyle::Solid,
            s if s.starts_with("DOT") || s == "CIRCLE" => BorderStyle::Dotted,
            s if s.contains("DASH") => BorderStyle::Dashed,
            s if s.contains("SLIM") || s.contains("THICK") || s.starts_with("DOUBLE") => BorderStyle::Double,
            _ => BorderStyle::Solid,
        };
        let arrow = |style: &str, size: &str, fill: &str| -> Option<Arrow> {
            let s = l.attribute(style)?;
            let kind = match s {
                "ARROW" => "arrow",
                "SPEAR" => "spear",
                "CONCAVE_ARROW" => "concave",
                "EMPTY_DIAMOND" | "FILLED_DIAMOND" => "diamond",
                "EMPTY_CIRCLE" | "FILLED_CIRCLE" => "circle",
                "EMPTY_BOX" | "FILLED_BOX" => "box",
                _ => return None,
            };
            Some(Arrow {
                kind: kind.into(),
                filled: s.starts_with("FILLED") || (!s.starts_with("EMPTY") && l.attribute(fill) != Some("0")),
                size: arrow_size(l.attribute(size).unwrap_or("MEDIUM_MEDIUM")),
            })
        };
        Some(ShapeLine {
            color: color(l.attribute("color")).unwrap_or_else(|| "#000000".into()),
            width: attr_i32(l, "width").unwrap_or(0),
            style,
            head: arrow("headStyle", "headSz", "headfill"),
            tail: arrow("tailStyle", "tailSz", "tailfill"),
        })
    });
    // 그림의 테두리는 선 종류가 있어도 굵기가 0이면 그리지 않는 경우가 많아 그대로 둔다
    let fill = child(n, NS_HC, "fillBrush").and_then(parse_shape_fill);
    let alpha = |v: Option<&str>| 1.0 - v.and_then(|a| a.parse::<f32>().ok()).unwrap_or(0.0) / 255.0;
    let shadow = child(n, NS_HP, "shadow").filter(|s| s.attribute("type").is_some_and(|t| t != "NONE")).map(|s| ShapeShadow {
        color: color(s.attribute("color")).unwrap_or_else(|| "#808080".into()),
        x: attr_i32(s, "offsetX").unwrap_or(0),
        y: attr_i32(s, "offsetY").unwrap_or(0),
        opacity: alpha(s.attribute("alpha")),
    });
    let text = child(n, NS_HP, "drawText").map(|dt| {
        let sub = child(dt, NS_HP, "subList");
        let m = child(dt, NS_HP, "textMargin");
        let g = |k: &str| m.and_then(|m| attr_i32(m, k)).unwrap_or(283);
        TextBox { list: sub.and_then(list_src),
            paragraphs: sub.map(|s| sub_paragraphs(s, para_styles)).unwrap_or_default(),
            padding: [g("top"), g("right"), g("bottom"), g("left")],
            v_align: sub.map(v_align_of).unwrap_or(VAlign::Top),
        }
    });
    let rotation = child(n, NS_HP, "rotationInfo").and_then(|r| r.attribute("angle")).and_then(|a| a.parse::<f32>().ok()).unwrap_or(0.0);

    let placement = if top_level { parse_placement(n) } else { None };
    if top_level {
        x = 0;
        y = 0;
    }
    let caption = child(n, NS_HP, "caption").map(|c| parse_caption(c, para_styles));
    Some(Shape { src: None, kind, width, height, x, y, placement, line, fill, shadow, text, rotation, caption })
}

/// 화살표 크기 "너비_길이"(SMALL · MEDIUM · LARGE) → 0~8
fn arrow_size(v: &str) -> u8 {
    let n = |s: &str| match s {
        "SMALL" => 0,
        "LARGE" => 2,
        _ => 1,
    };
    let mut parts = v.split('_');
    let w = n(parts.next().unwrap_or("MEDIUM"));
    let h = n(parts.next().unwrap_or("MEDIUM"));
    w * 3 + h
}

/// 수식: 스크립트(hp:script)와 한글이 계산해 둔 상자 크기 · 기준선
fn parse_equation(n: Node, style: u32) -> Equation {
    let (width, height) = size_of(n, "sz");
    let margin = child(n, NS_HP, "outMargin");
    let m = |k: &str| margin.and_then(|m| attr_i32(m, k)).unwrap_or(0);
    Equation { src: None, mathml: None,
        style,
        script: child(n, NS_HP, "script").map(|s| s.descendants().filter_map(|t| t.is_text().then(|| t.text().unwrap_or(""))).collect()).unwrap_or_default(),
        width,
        height,
        baseline: attr_i32(n, "baseLine").unwrap_or(85),
        color: color(n.attribute("textColor")).unwrap_or_else(|| "#000000".into()),
        font_size: attr_i32(n, "baseUnit").unwrap_or(1000),
        placement: parse_placement(n),
        margin: [m("left"), m("right")],
    }
}

/// 채우기: 단색(winBrush) · 그러데이션(gradation) · 그림(imgBrush)
fn parse_shape_fill(f: Node) -> Option<ShapeFill> {
    if let Some(img) = child(f, NS_HC, "imgBrush").and_then(|b| b.descendants().find(|c| is(c, NS_HC, "img"))) {
        return Some(ShapeFill::Image { image: img.attribute("binaryItemIDRef")?.to_string() });
    }
    if let Some(g) = child(f, NS_HC, "gradation") {
        let colors = g.children().filter(|c| is(c, NS_HC, "color")).filter_map(|c| color(c.attribute("value"))).collect();
        return Some(ShapeFill::Gradient { colors, angle: attr_i32(g, "angle").unwrap_or(0) });
    }
    let w = child(f, NS_HC, "winBrush")?;
    let alpha = w.attribute("alpha").and_then(|a| a.parse::<f32>().ok()).unwrap_or(0.0);
    Some(ShapeFill::Color { color: color(w.attribute("faceColor"))?, opacity: 1.0 - alpha / 255.0 })
}

/// 맨 바깥 개체의 위치. 글자처럼 취급하면 None.
fn parse_placement(n: Node) -> Option<Placement> {
    let pos = child(n, NS_HP, "pos")?;
    if pos.attribute("treatAsChar") == Some("1") {
        return None;
    }
    let rel = |v: Option<&str>| match v {
        Some("PAPER") => RelTo::Paper,
        Some("PAGE") => RelTo::Page,
        Some("COLUMN") => RelTo::Column,
        _ => RelTo::Para,
    };
    let align = |v: Option<&str>| match v {
        Some("CENTER") => PosAlign::Center,
        Some("BOTTOM") | Some("RIGHT") | Some("OUTSIDE") => PosAlign::End,
        _ => PosAlign::Start,
    };
    Some(Placement {
        horz_rel: rel(pos.attribute("horzRelTo")),
        vert_rel: rel(pos.attribute("vertRelTo")),
        horz_align: align(pos.attribute("horzAlign")),
        vert_align: align(pos.attribute("vertAlign")),
        x: attr_i32(pos, "horzOffset").unwrap_or(0),
        y: attr_i32(pos, "vertOffset").unwrap_or(0),
        wrap: match n.attribute("textWrap") {
            Some("TOP_AND_BOTTOM") => TextWrap::TopAndBottom,
            Some("BEHIND_TEXT") => TextWrap::BehindText,
            Some("IN_FRONT_OF_TEXT") => TextWrap::InFrontOfText,
            _ => TextWrap::Square,
        },
    })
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

            cells.push(Cell { list: sub.and_then(list_src), dirty: false, props: None, row_props: None,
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

    Table { src: None, dirty: false,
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
        caption: child(tbl, NS_HP, "caption").map(|c| parse_caption(c, para_styles)),
    }
}

/// 표 · 그림 · 도형의 캡션 (hp:caption side · width · gap > hp:subList)
fn parse_caption(c: Node, para_styles: &BTreeMap<u32, ParaStyle>) -> Caption {
    Caption {
        side: match c.attribute("side") {
            Some("LEFT") => CaptionSide::Left,
            Some("RIGHT") => CaptionSide::Right,
            Some("TOP") => CaptionSide::Top,
            _ => CaptionSide::Bottom,
        },
        paragraphs: child(c, NS_HP, "subList")
            .map(|s| s.children().filter(|n| is(n, NS_HP, "p")).map(|p| parse_paragraph(p, para_styles)).collect())
            .unwrap_or_default(),
        width: attr_i32(c, "width").unwrap_or(0),
        gap: attr_i32(c, "gap").unwrap_or(0),
    }
}

/// 그림 자르기 (원본 대비 비율). 자르지 않았으면 None.
fn pic_clip(pic: Node) -> Option<Clip> {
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
            .find_map(|i| if let Inline::Shape(s) = i { Some(s) } else { None })
            .unwrap();
        assert_eq!((image.width, image.height), (24000, 9000));
        assert!(matches!(&image.kind, ShapeKind::Picture { clip: None, .. }));
        assert!(image.placement.is_none(), "글자처럼 취급");
        assert!(doc.images["image1"].starts_with("data:image/png;base64,"));
    }

    #[test]
    fn reads_page_decorations_and_controls() {
        let doc = sample();
        let sec = &doc.sections[0];

        // 머리말 · 꼬리말 · 쪽 번호 "- 1 -"
        assert_eq!((sec.headers.len(), sec.footers.len()), (1, 1));
        assert!(all_text(&sec.headers[0].paragraphs).contains("머리말"));
        assert!(matches!(sec.footers[0].v_align, VAlign::Bottom));
        let num = sec.page_number.as_ref().expect("쪽 번호");
        assert!(matches!(num.position, PageNumberPosition::BottomCenter));
        assert_eq!((num.prefix.as_str(), num.suffix.as_str()), ("-", "-"));

        // 개요 번호: 1. 가. 나. 2.
        let markers: Vec<_> = sec.paragraphs.iter().filter_map(|p| p.marker.as_deref()).collect();
        assert_eq!(markers, vec!["1.", "가.", "나.", "2."]);

        let inlines: Vec<_> = sec.paragraphs.iter().flat_map(|p| &p.inlines).collect();
        let note = inlines
            .iter()
            .find_map(|i| if let Inline::Note { endnote: false, paragraphs, .. } = i { Some(paragraphs) } else { None })
            .expect("각주");
        assert!(all_text(note).contains("각주 내용"));

        let link = inlines
            .iter()
            .find_map(|i| if let Inline::Text { text, link: Some(url), .. } = i { Some((text, url)) } else { None })
            .expect("링크");
        assert_eq!((link.0.as_str(), link.1.as_str()), ("Tauri 누리집", "https://tauri.app"));

        let text_box = inlines
            .iter()
            .find_map(|i| match i {
                Inline::Shape(s) if matches!(s.kind, ShapeKind::Rect { .. }) => Some(s),
                _ => None,
            })
            .expect("글상자");
        assert!(matches!(text_box.placement.as_ref().map(|p| p.wrap), Some(TextWrap::TopAndBottom)));
        assert!(all_text(&text_box.text.as_ref().expect("글상자 글").paragraphs).contains("글상자 안 글자"));
    }

    #[test]
    fn resolves_spanned_column_widths() {
        // 2열은 병합 셀로만 알 수 있다
        let cols = resolve_col_widths(vec![Some(100), None, Some(50)], &[(0, 2, 300)], 450);
        assert_eq!(cols, vec![100, 200, 50]);
    }

    #[test]
    fn reads_equation() {
        let xml = r##"<hp:p xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" paraPrIDRef="0"><hp:run charPrIDRef="7"><hp:t>① </hp:t><hp:equation baseLine="86" textColor="#0000FF" baseUnit="900"><hp:sz width="1953" height="1035"/><hp:pos treatAsChar="1"/><hp:outMargin left="56" right="56" top="0" bottom="0"/><hp:script>{1} over {2} &lt; x</hp:script></hp:equation><hp:t>의 값은?</hp:t></hp:run></hp:p>"##;
        let doc = Document::parse(xml).unwrap();
        let p = parse_paragraph(doc.root_element(), &BTreeMap::new());
        assert_eq!(p.inlines.len(), 3);
        let Inline::Equation(e) = &p.inlines[1] else { panic!("수식이 아닙니다") };
        assert_eq!(e.script, "{1} over {2} < x");
        assert_eq!((e.width, e.height, e.baseline, e.font_size, e.style), (1953, 1035, 86, 900, 7));
        assert_eq!(e.color, "#0000FF");
        assert_eq!(e.margin, [56, 56]);
        assert!(e.placement.is_none());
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
            let doc = match read(&path) {
                Ok(doc) => doc,
                Err(e) => {
                    println!("{}: 실패 - {e}", path.file_name().unwrap().to_string_lossy());
                    continue;
                }
            };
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
                count(|i| matches!(i, Inline::Shape(_))),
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
