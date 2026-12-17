//! DOCX (Office Open XML WordprocessingML) 읽기.
//!
//! - 컨테이너: ZIP ([Content_Types].xml, _rels/.rels, word/document.xml, word/styles.xml,
//!   word/numbering.xml, word/headerN.xml · footerN.xml, word/footnotes.xml · endnotes.xml, word/media/...)
//! - 본문(w:body)의 문단(w:p) · 표(w:tbl)를 한글과 같은 공통 모델(crate::model)로 바꾼다.
//!   본문 바로 아래 표는 "표 하나만 든 문단"으로 둔다 (저장할 때 다시 w:tbl로 쓴다).
//! - 글자 · 문단 모양은 문서 기본값 → 스타일(basedOn 사슬) → 번호 수준 → 직접 서식 순으로 합쳐
//!   다 정해진 값으로 만들고, 같은 원본 서식(w:rPr · w:pPr)끼리 한 번호로 묶는다.
//!   모양의 src는 그 원본 서식 요소 자리라서, 저장할 때 그대로 옮기거나 바뀐 값만 고쳐 쓴다.
//!
//! 단위: Word는 1/20pt(twip) · EMU(1/914400인치)를 쓰고, 공통 모델은 HWPUNIT(1/7200인치)이다.

use super::common::format_number;
use super::{chart, omml};
use crate::model::*;
use base64::Engine;
use roxmltree::{Document, Node};
use std::cell::Cell as StdCell;
use std::collections::{BTreeMap, HashMap};
use std::io::{Read, Seek};
use zip::ZipArchive;

pub(super) const W: &str = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
pub(super) const R: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
pub(super) const REL: &str = "http://schemas.openxmlformats.org/package/2006/relationships";
const WP: &str = "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing";
const A: &str = "http://schemas.openxmlformats.org/drawingml/2006/main";
const PIC: &str = "http://schemas.openxmlformats.org/drawingml/2006/picture";
const WPS: &str = "http://schemas.microsoft.com/office/word/2010/wordprocessingShape";
const WPG: &str = "http://schemas.microsoft.com/office/word/2010/wordprocessingGroup";
const MC: &str = "http://schemas.openxmlformats.org/markup-compatibility/2006";
const V: &str = "urn:schemas-microsoft-com:vml";
const M: &str = "http://schemas.openxmlformats.org/officeDocument/2006/math";
const CHART_NS: &str = "http://schemas.openxmlformats.org/drawingml/2006/chart";
const DGM: &str = "http://schemas.openxmlformats.org/drawingml/2006/diagram";
const DSP: &str = "http://schemas.microsoft.com/office/drawing/2008/diagram";

/// 이 크기를 넘는 그림은 싣지 않는다.
const MAX_IMAGE_BYTES: u64 = 30 * 1024 * 1024;

/// twip(1/20pt) → HWPUNIT
pub(super) fn tw(v: i32) -> i32 {
    v * 5
}
/// EMU → HWPUNIT
fn emu(v: i64) -> i32 {
    (v / 127) as i32
}

// ───────── 패키지 ─────────

/// 원본 위치(Src.part)에 쓰는 XML 부분 번호: 1 = 본문, 그 뒤로 머리말 · 꼬리말 · 각주 · 미주 (이름 순).
/// 저장할 때도 같은 함수로 번호를 매겨 원본 자리를 찾는다.
pub(super) fn part_names<R: Read + Seek>(zip: &mut ZipArchive<R>) -> Result<(String, Vec<String>), String> {
    let main = main_document(zip)?;
    let rels = read_rels(zip, &main);
    let mut others: Vec<String> = rels
        .values()
        .filter(|r| ["header", "footer", "footnotes", "endnotes"].iter().any(|k| r.kind.ends_with(&format!("/{k}"))))
        .map(|r| r.target.clone())
        .collect();
    others.sort();
    others.dedup();
    let mut parts = vec![String::new(), main.clone()];
    parts.extend(others);
    Ok((main, parts))
}

fn main_document<R: Read + Seek>(zip: &mut ZipArchive<R>) -> Result<String, String> {
    let rels = read_entry(zip, "_rels/.rels").ok();
    let target = rels.and_then(|xml| {
        let doc = Document::parse(&xml).ok()?;
        doc.descendants()
            .filter(|n| n.has_tag_name((REL, "Relationship")))
            .find(|n| n.attribute("Type").is_some_and(|t| t.ends_with("/officeDocument")))
            .and_then(|n| n.attribute("Target"))
            .map(|t| t.trim_start_matches('/').to_string())
    });
    let path = target.unwrap_or_else(|| "word/document.xml".into());
    if zip.by_name(&path).is_err() {
        return Err("DOCX 본문(word/document.xml)이 없습니다.".into());
    }
    Ok(path)
}

pub(super) fn read_entry<R: Read + Seek>(zip: &mut ZipArchive<R>, name: &str) -> Result<String, String> {
    let mut entry = zip.by_name(name).map_err(|_| format!("문서 안에 {name} 이(가) 없습니다."))?;
    let mut s = String::new();
    entry.read_to_string(&mut s).map_err(|e| format!("{name} 읽기 실패: {e}"))?;
    Ok(s)
}

#[derive(Clone)]
pub(super) struct Rel {
    pub(super) kind: String,
    /// 패키지 안 경로 (외부 연결이면 원래 주소)
    pub(super) target: String,
    pub(super) external: bool,
}

/// 부분(part)의 관계 파일 "dir/_rels/name.rels"
pub(super) fn rels_path(part: &str) -> String {
    let (dir, name) = part.rsplit_once('/').unwrap_or(("", part));
    if dir.is_empty() { format!("_rels/{name}.rels") } else { format!("{dir}/_rels/{name}.rels") }
}

/// 부분 기준 상대 경로 → 패키지 경로
pub(super) fn resolve_target(part: &str, target: &str) -> String {
    if let Some(abs) = target.strip_prefix('/') {
        return abs.to_string();
    }
    let mut dir: Vec<&str> = part.rsplit_once('/').map(|(d, _)| d.split('/').collect()).unwrap_or_default();
    for seg in target.split('/') {
        match seg {
            ".." => {
                dir.pop();
            }
            "." | "" => {}
            s => dir.push(s),
        }
    }
    dir.join("/")
}

pub(super) fn read_rels<R: Read + Seek>(zip: &mut ZipArchive<R>, part: &str) -> HashMap<String, Rel> {
    let mut out = HashMap::new();
    let Ok(xml) = read_entry(zip, &rels_path(part)) else { return out };
    let Ok(doc) = Document::parse(&xml) else { return out };
    for n in doc.descendants().filter(|n| n.has_tag_name((REL, "Relationship"))) {
        let (Some(id), Some(target)) = (n.attribute("Id"), n.attribute("Target")) else { continue };
        let external = n.attribute("TargetMode") == Some("External");
        out.insert(
            id.to_string(),
            Rel {
                kind: n.attribute("Type").unwrap_or("").to_string(),
                target: if external { target.to_string() } else { resolve_target(part, target) },
                external,
            },
        );
    }
    out
}

// ───────── 원본 위치 ─────────

thread_local! {
    /// 지금 읽는 XML 부분 번호 (Src.part)
    static PART: StdCell<u32> = const { StdCell::new(1) };
}

fn src_of(n: Node) -> Src {
    let r = n.range();
    Src { part: PART.with(|p| p.get()), start: r.start as u32, end: r.end as u32 }
}

/// 여러 블록(문단 · 표)의 원본 위치: 첫 블록 시작 ~ 마지막 블록 끝
fn blocks_src(blocks: &[Node]) -> Option<Src> {
    let first = blocks.first()?;
    let last = blocks.last()?;
    Some(Src { part: PART.with(|p| p.get()), start: first.range().start as u32, end: last.range().end as u32 })
}

// ───────── 작은 도우미 ─────────

fn wchild<'a, 'i>(n: Node<'a, 'i>, name: &str) -> Option<Node<'a, 'i>> {
    n.children().find(|c| c.has_tag_name((W, name)))
}

fn wval<'a>(n: Node<'a, '_>) -> Option<&'a str> {
    n.attribute((W, "val"))
}

fn wattr<'a>(n: Node<'a, '_>, name: &str) -> Option<&'a str> {
    n.attribute((W, name))
}

fn wint(n: Node, name: &str) -> Option<i32> {
    wattr(n, name).and_then(|v| v.parse::<f64>().ok()).map(|v| v.round() as i32)
}

/// w:b 같은 켜고 끄는 속성: 요소가 있으면 켜짐, val이 0 · false · off면 꺼짐
fn on_off(n: Node) -> bool {
    !matches!(wval(n), Some("0" | "false" | "off" | "none"))
}

fn hex_color(v: Option<&str>) -> Option<String> {
    let v = v?;
    if v.len() == 6 && v.chars().all(|c| c.is_ascii_hexdigit()) {
        Some(format!("#{}", v.to_ascii_uppercase()))
    } else {
        None
    }
}

/// 형광펜 이름 → 색
fn highlight_color(name: &str) -> Option<&'static str> {
    Some(match name {
        "yellow" => "#FFFF00",
        "green" => "#00FF00",
        "cyan" => "#00FFFF",
        "magenta" => "#FF00FF",
        "blue" => "#0000FF",
        "red" => "#FF0000",
        "darkBlue" => "#000080",
        "darkCyan" => "#008080",
        "darkGreen" => "#008000",
        "darkMagenta" => "#800080",
        "darkRed" => "#800000",
        "darkYellow" => "#808000",
        "darkGray" => "#808080",
        "lightGray" => "#C0C0C0",
        "black" => "#000000",
        "white" => "#FFFFFF",
        _ => return None,
    })
}

pub(super) fn looks_serif(face: &str) -> bool {
    let f = face.to_lowercase();
    let sans = ["sans", "gothic", "고딕", "돋움", "굴림", "dotum", "gulim", "arial", "calibri", "helvetica", "verdana", "segoe", "malgun", "맑은", "나눔고딕", "nanumgothic"];
    if sans.iter().any(|s| f.contains(s)) {
        return false;
    }
    let serif = ["times", "batang", "바탕", "명조", "myeongjo", "georgia", "cambria", "serif", "궁서", "gungsuh", "garamond", "book"];
    serif.iter().any(|s| f.contains(s))
}

// ───────── 글자 모양 (w:rPr) ─────────

#[derive(Clone, Default, Debug)]
struct RunProps {
    size: Option<i32>, // half-points
    bold: Option<bool>,
    italic: Option<bool>,
    underline: Option<bool>,
    strike: Option<bool>,
    color: Option<String>,
    shade: Option<Option<String>>,
    highlight: Option<Option<String>>,
    vert: Option<String>,
    latin: Option<String>,
    east: Option<String>,
    latin_theme: Option<String>,
    east_theme: Option<String>,
    spacing: Option<i32>, // twips
    scale: Option<i32>,
    caps: Option<bool>,
    small_caps: Option<bool>,
    vanish: Option<bool>,
    outline: Option<bool>,
    shadow: Option<bool>,
    emboss: Option<bool>,
    imprint: Option<bool>,
    u_style: Option<Option<String>>,
    u_color: Option<Option<String>>,
    em: Option<Option<String>>,
    style: Option<String>,
}

impl RunProps {
    fn parse(rpr: Node) -> Self {
        let mut p = RunProps::default();
        for c in rpr.children().filter(|c| c.is_element() && c.tag_name().namespace() == Some(W)) {
            match c.tag_name().name() {
                "sz" => p.size = wint(c, "val"),
                "b" => p.bold = Some(on_off(c)),
                "i" => p.italic = Some(on_off(c)),
                "u" => {
                    let v = wval(c).unwrap_or("single");
                    p.underline = Some(v != "none");
                    p.u_style = Some(match v {
                        "double" => Some("double"),
                        "thick" => Some("thick"),
                        "dotted" | "dottedHeavy" => Some("dotted"),
                        "dash" | "dashedHeavy" | "dashLong" | "dashLongHeavy" | "dotDash" | "dashDotHeavy" | "dotDotDash" | "dashDotDotHeavy" => Some("dashed"),
                        "wave" | "wavyHeavy" | "wavyDouble" => Some("wavy"),
                        _ => None,
                    }
                    .map(String::from));
                    p.u_color = Some(hex_color(wattr(c, "color")));
                }
                "em" => {
                    p.em = Some(match wval(c) {
                        Some("dot") => Some("dot"),
                        Some("comma") => Some("sesame"),
                        Some("circle") => Some("circle"),
                        Some("underDot") => Some("under-dot"),
                        _ => None,
                    }
                    .map(String::from))
                }
                "strike" | "dstrike" => p.strike = Some(on_off(c)),
                "color" => p.color = Some(hex_color(wval(c)).unwrap_or_else(|| "#000000".into())),
                "shd" => p.shade = Some(hex_color(wattr(c, "fill")).filter(|f| f != "#FFFFFF" || wval(c) != Some("clear"))),
                "highlight" => p.highlight = Some(wval(c).and_then(highlight_color).map(String::from)),
                "vertAlign" => p.vert = wval(c).map(String::from),
                "rFonts" => {
                    if let Some(f) = wattr(c, "ascii").or(wattr(c, "hAnsi")) {
                        p.latin = Some(f.to_string());
                    }
                    if let Some(f) = wattr(c, "eastAsia") {
                        p.east = Some(f.to_string());
                    }
                    if let Some(t) = wattr(c, "asciiTheme").or(wattr(c, "hAnsiTheme")) {
                        p.latin_theme = Some(t.to_string());
                    }
                    if let Some(t) = wattr(c, "eastAsiaTheme") {
                        p.east_theme = Some(t.to_string());
                    }
                }
                "spacing" => p.spacing = wint(c, "val"),
                "w" => p.scale = wint(c, "val"),
                "caps" => p.caps = Some(on_off(c)),
                "smallCaps" => p.small_caps = Some(on_off(c)),
                "vanish" | "specVanish" => p.vanish = Some(on_off(c)),
                "outline" => p.outline = Some(on_off(c)),
                "shadow" => p.shadow = Some(on_off(c)),
                "emboss" => p.emboss = Some(on_off(c)),
                "imprint" => p.imprint = Some(on_off(c)),
                "rStyle" => p.style = wval(c).map(String::from),
                _ => {}
            }
        }
        p
    }

    /// over의 값이 있으면 덮어쓴다 (테마 글꼴은 직접 글꼴을 지운다)
    fn merge(&mut self, o: &RunProps) {
        macro_rules! take {
            ($($f:ident),*) => { $( if o.$f.is_some() { self.$f = o.$f.clone(); } )* };
        }
        take!(size, bold, italic, underline, strike, color, shade, highlight, vert, spacing, scale, caps, small_caps, vanish, outline, shadow, emboss, imprint, u_style, u_color, em);
        if o.latin.is_some() {
            self.latin = o.latin.clone();
            self.latin_theme = None;
        }
        if o.latin_theme.is_some() {
            self.latin_theme = o.latin_theme.clone();
        }
        if o.east.is_some() {
            self.east = o.east.clone();
            self.east_theme = None;
        }
        if o.east_theme.is_some() {
            self.east_theme = o.east_theme.clone();
        }
    }
}

// ───────── 문단 모양 (w:pPr) ─────────

#[derive(Clone, Default, Debug)]
struct ParaProps {
    align: Option<String>,
    left: Option<i32>,
    right: Option<i32>,
    first_line: Option<i32>,
    hanging: Option<i32>,
    before: Option<i32>,
    after: Option<i32>,
    before_auto: Option<bool>,
    after_auto: Option<bool>,
    line: Option<i32>,
    line_rule: Option<String>,
    page_break_before: Option<bool>,
    num: Option<(String, u32)>,
    num_id: Option<String>,
    ilvl: Option<u32>,
    borders: Option<ParaBorders>,
    shade: Option<Option<String>>,
    tabs: Vec<(String, i32, Option<String>)>,
    contextual: Option<bool>,
    snap: Option<bool>,
    outline: Option<u32>,
}

#[derive(Clone, Default, Debug)]
struct ParaBorders {
    top: Option<(Border, i32)>,
    bottom: Option<(Border, i32)>,
    left: Option<(Border, i32)>,
    right: Option<(Border, i32)>,
}

impl ParaProps {
    fn parse(ppr: Node) -> Self {
        let mut p = ParaProps::default();
        for c in ppr.children().filter(|c| c.is_element() && c.tag_name().namespace() == Some(W)) {
            match c.tag_name().name() {
                "jc" => p.align = wval(c).map(String::from),
                "ind" => {
                    p.left = wint(c, "left").or(wint(c, "start")).or(p.left);
                    p.right = wint(c, "right").or(wint(c, "end")).or(p.right);
                    if let Some(v) = wint(c, "firstLine") {
                        p.first_line = Some(v);
                        p.hanging = Some(0);
                    }
                    if let Some(v) = wint(c, "hanging") {
                        p.hanging = Some(v);
                        p.first_line = Some(0);
                    }
                }
                "spacing" => {
                    if let Some(v) = wint(c, "before") {
                        p.before = Some(v);
                    }
                    if let Some(v) = wint(c, "after") {
                        p.after = Some(v);
                    }
                    if let Some(v) = wattr(c, "beforeAutospacing") {
                        p.before_auto = Some(v == "1" || v == "true");
                    }
                    if let Some(v) = wattr(c, "afterAutospacing") {
                        p.after_auto = Some(v == "1" || v == "true");
                    }
                    if let Some(v) = wint(c, "line") {
                        p.line = Some(v);
                        p.line_rule = Some(wattr(c, "lineRule").unwrap_or("auto").to_string());
                    }
                }
                "pageBreakBefore" => p.page_break_before = Some(on_off(c)),
                "numPr" => {
                    if let Some(id) = wchild(c, "numId").and_then(wval) {
                        p.num_id = Some(id.to_string());
                    }
                    if let Some(l) = wchild(c, "ilvl").and_then(wval).and_then(|v| v.parse().ok()) {
                        p.ilvl = Some(l);
                    }
                }
                "pBdr" => {
                    let side = |name: &str| wchild(c, name).and_then(|b| border_of(b).map(|bd| (bd, wint(b, "space").unwrap_or(0))));
                    p.borders = Some(ParaBorders { top: side("top"), bottom: side("bottom"), left: side("left").or(side("start")), right: side("right").or(side("end")) });
                }
                "shd" => p.shade = Some(hex_color(wattr(c, "fill"))),
                "tabs" => {
                    for t in c.children().filter(|t| t.has_tag_name((W, "tab"))) {
                        if let (Some(kind), Some(pos)) = (wval(t), wint(t, "pos")) {
                            p.tabs.push((kind.to_string(), pos, wattr(t, "leader").map(String::from)));
                        }
                    }
                }
                "contextualSpacing" => p.contextual = Some(on_off(c)),
                "snapToGrid" => p.snap = Some(on_off(c)),
                "outlineLvl" => p.outline = wval(c).and_then(|v| v.parse().ok()),
                _ => {}
            }
        }
        if let (Some(id), l) = (&p.num_id, p.ilvl) {
            p.num = Some((id.clone(), l.unwrap_or(0)));
        }
        p
    }

    fn merge(&mut self, o: &ParaProps) {
        macro_rules! take {
            ($($f:ident),*) => { $( if o.$f.is_some() { self.$f = o.$f.clone(); } )* };
        }
        take!(align, left, right, first_line, hanging, before, after, before_auto, after_auto, line, line_rule, page_break_before, borders, shade, contextual, snap, outline);
        if o.num_id.is_some() {
            self.num_id = o.num_id.clone();
        }
        if o.ilvl.is_some() {
            self.ilvl = o.ilvl;
        }
        if self.num_id.is_some() {
            self.num = Some((self.num_id.clone().unwrap_or_default(), self.ilvl.unwrap_or(0)));
        }
        // 탭은 쌓이고, clear는 같은 자리 탭을 지운다
        for t in &o.tabs {
            self.tabs.retain(|(_, pos, _)| *pos != t.1);
            if t.0 != "clear" {
                self.tabs.push(t.clone());
            }
        }
    }
}

/// w:top · w:left 같은 테두리 하나 (sz는 1/8pt)
fn border_of(b: Node) -> Option<Border> {
    let style = match wval(b)? {
        "nil" | "none" => return None,
        "dashed" | "dashSmallGap" | "dotDash" | "dotDotDash" | "dashDotStroked" => BorderStyle::Dashed,
        "dotted" => BorderStyle::Dotted,
        "double" | "triple" | "thinThickSmallGap" | "thickThinSmallGap" | "thinThickMediumGap" | "thickThinMediumGap" | "thinThickLargeGap"
        | "thickThinLargeGap" | "thinThickThinSmallGap" | "thinThickThinMediumGap" | "thinThickThinLargeGap" => BorderStyle::Double,
        _ => BorderStyle::Solid,
    };
    let eighths = wint(b, "sz").unwrap_or(4).max(2);
    Some(Border {
        style,
        width: (eighths as f32 / 8.0 * 25.4 / 72.0 * 100.0).round() / 100.0,
        color: hex_color(wattr(b, "color")).unwrap_or_else(|| "#000000".into()),
    })
}

// ───────── 스타일 (styles.xml) ─────────

#[derive(Default)]
struct StyleDef {
    based_on: Option<String>,
    ppr: ParaProps,
    rpr: RunProps,
    /// 표 스타일: 표 · 칸 서식과 조건부(첫 행 등) 서식
    tbl: Option<TableProps>,
    conditional: HashMap<String, (RunProps, TableCellProps)>,
}

#[derive(Default)]
struct Styles {
    defs: HashMap<String, StyleDef>,
    default_para: Option<String>,
    default_table: Option<String>,
    doc_rpr: RunProps,
    doc_ppr: ParaProps,
}

impl Styles {
    fn parse(xml: Option<&str>) -> Styles {
        let mut s = Styles::default();
        let Some(doc) = xml.and_then(|x| Document::parse(x).ok()) else { return s };
        let root = doc.root_element();
        if let Some(d) = wchild(root, "docDefaults") {
            if let Some(r) = wchild(d, "rPrDefault").and_then(|n| wchild(n, "rPr")) {
                s.doc_rpr = RunProps::parse(r);
            }
            if let Some(p) = wchild(d, "pPrDefault").and_then(|n| wchild(n, "pPr")) {
                s.doc_ppr = ParaProps::parse(p);
            }
        }
        for st in root.children().filter(|n| n.has_tag_name((W, "style"))) {
            let Some(id) = wattr(st, "styleId") else { continue };
            let kind = wattr(st, "type").unwrap_or("paragraph");
            if wattr(st, "default").is_some_and(|v| v == "1" || v == "true") {
                match kind {
                    "paragraph" => s.default_para = Some(id.to_string()),
                    "table" => s.default_table = Some(id.to_string()),
                    _ => {}
                }
            }
            let mut def = StyleDef {
                based_on: wchild(st, "basedOn").and_then(wval).map(String::from),
                ppr: wchild(st, "pPr").map(ParaProps::parse).unwrap_or_default(),
                rpr: wchild(st, "rPr").map(RunProps::parse).unwrap_or_default(),
                ..Default::default()
            };
            if kind == "table" {
                def.tbl = Some(TableProps::parse(wchild(st, "tblPr"), wchild(st, "tcPr")));
                for c in st.children().filter(|n| n.has_tag_name((W, "tblStylePr"))) {
                    let Some(t) = wattr(c, "type") else { continue };
                    let rpr = wchild(c, "rPr").map(RunProps::parse).unwrap_or_default();
                    let cell = TableCellProps::parse(wchild(c, "tcPr"));
                    def.conditional.insert(t.to_string(), (rpr, cell));
                }
            }
            s.defs.insert(id.to_string(), def);
        }
        s
    }

    /// basedOn 사슬을 바탕부터 차례로 (자기 자신이 마지막)
    fn chain(&self, id: &str) -> Vec<&StyleDef> {
        let mut out = Vec::new();
        let mut cur = Some(id.to_string());
        let mut guard = 0;
        while let (Some(name), true) = (cur, guard < 20) {
            guard += 1;
            let Some(def) = self.defs.get(&name) else { break };
            out.push(def);
            cur = def.based_on.clone();
        }
        out.reverse();
        out
    }

    fn para_props(&self, id: Option<&str>) -> ParaProps {
        let mut p = self.doc_ppr.clone();
        if let Some(id) = id.or(self.default_para.as_deref()) {
            for d in self.chain(id) {
                p.merge(&d.ppr);
            }
        }
        p
    }

    fn run_props_of_style(&self, id: Option<&str>) -> RunProps {
        let mut r = RunProps::default();
        if let Some(id) = id {
            for d in self.chain(id) {
                r.merge(&d.rpr);
            }
        }
        r
    }

    fn table_def(&self, id: Option<&str>) -> (TableProps, HashMap<String, (RunProps, TableCellProps)>, RunProps, ParaProps) {
        let mut props = TableProps::default();
        let mut cond: HashMap<String, (RunProps, TableCellProps)> = HashMap::new();
        let mut rpr = RunProps::default();
        let mut ppr = ParaProps::default();
        if let Some(id) = id.or(self.default_table.as_deref()) {
            for d in self.chain(id) {
                if let Some(t) = &d.tbl {
                    props.merge(t);
                }
                rpr.merge(&d.rpr);
                ppr.merge(&d.ppr);
                for (k, v) in &d.conditional {
                    let e = cond.entry(k.clone()).or_default();
                    e.0.merge(&v.0);
                    e.1.merge(&v.1);
                }
            }
        }
        (props, cond, rpr, ppr)
    }
}

// ───────── 테마 글꼴 ─────────

#[derive(Default)]
pub(super) struct Theme {
    /// 색 구성표: dk1 · lt1 · dk2 · lt2 · accent1~6 · hlink · folHlink → #RRGGBB
    pub(super) colors: HashMap<String, String>,
    pub(super) major_latin: String,
    pub(super) minor_latin: String,
    pub(super) major_east: String,
    pub(super) minor_east: String,
}

impl Theme {
    pub(super) fn parse(xml: Option<&str>, east_lang: &str) -> Theme {
        let mut t = Theme::default();
        let Some(doc) = xml.and_then(|x| Document::parse(x).ok()) else { return t };
        if let Some(scheme) = doc.descendants().find(|n| n.has_tag_name((A, "clrScheme"))) {
            for c in scheme.children().filter(|n| n.is_element()) {
                let value = c.children().find(|n| n.is_element()).and_then(|v| match v.tag_name().name() {
                    "srgbClr" => hex_color(v.attribute("val")),
                    "sysClr" => hex_color(v.attribute("lastClr")),
                    _ => None,
                });
                if let Some(v) = value {
                    t.colors.insert(c.tag_name().name().to_string(), v);
                }
            }
        }
        let script = match east_lang.split('-').next().unwrap_or("ko") {
            "ja" => "Jpan",
            "zh" => "Hans",
            _ => "Hang",
        };
        for (kind, latin, east) in [("majorFont", &mut t.major_latin, &mut t.major_east), ("minorFont", &mut t.minor_latin, &mut t.minor_east)] {
            let Some(f) = doc.descendants().find(|n| n.has_tag_name((A, kind))) else { continue };
            *latin = f.children().find(|n| n.has_tag_name((A, "latin"))).and_then(|n| n.attribute("typeface")).unwrap_or("").to_string();
            let ea = f.children().find(|n| n.has_tag_name((A, "ea"))).and_then(|n| n.attribute("typeface")).unwrap_or("");
            let by_script = f
                .children()
                .find(|n| n.has_tag_name((A, "font")) && n.attribute("script") == Some(script))
                .and_then(|n| n.attribute("typeface"))
                .unwrap_or("");
            *east = if ea.is_empty() { by_script.to_string() } else { ea.to_string() };
        }
        t
    }

    /// DrawingML 색 요소를 담은 요소(a:solidFill 등) → (#RRGGBB, 불투명도)
    pub(super) fn color(&self, holder: Node) -> Option<(String, f32)> {
        let c = holder.children().find(|n| n.is_element() && n.tag_name().namespace() == Some(A))?;
        let base = match c.tag_name().name() {
            "srgbClr" => hex_color(c.attribute("val"))?,
            "sysClr" => hex_color(c.attribute("lastClr")).unwrap_or_else(|| "#000000".into()),
            "schemeClr" => {
                let name = match c.attribute("val")? {
                    "tx1" => "dk1",
                    "bg1" => "lt1",
                    "tx2" => "dk2",
                    "bg2" => "lt2",
                    other => other,
                };
                self.colors.get(name).cloned().unwrap_or_else(|| default_scheme(name).to_string())
            }
            "prstClr" => match c.attribute("val")? {
                "black" => "#000000".into(),
                "white" => "#FFFFFF".into(),
                "red" => "#FF0000".into(),
                "green" => "#008000".into(),
                "blue" => "#0000FF".into(),
                "yellow" => "#FFFF00".into(),
                "gray" => "#808080".into(),
                _ => "#000000".into(),
            },
            "scrgbClr" => {
                let g = |k: &str| c.attribute(k).and_then(|v| v.parse::<f64>().ok()).unwrap_or(0.0) / 100000.0;
                format!("#{:02X}{:02X}{:02X}", (g("r") * 255.0) as u8, (g("g") * 255.0) as u8, (g("b") * 255.0) as u8)
            }
            _ => return None,
        };
        let (mut r, mut g, mut b) = rgb(&base);
        let mut alpha = 1.0f32;
        for m in c.children().filter(|n| n.is_element()) {
            let v = m.attribute("val").and_then(|v| v.parse::<f64>().ok()).unwrap_or(100000.0) / 100000.0;
            match m.tag_name().name() {
                "tint" => {
                    r = r + (1.0 - r) * (1.0 - v);
                    g = g + (1.0 - g) * (1.0 - v);
                    b = b + (1.0 - b) * (1.0 - v);
                }
                "shade" => {
                    r *= v;
                    g *= v;
                    b *= v;
                }
                "lumMod" | "lumOff" => {
                    let (h, s, mut l) = to_hsl(r, g, b);
                    if m.tag_name().name() == "lumMod" {
                        l *= v;
                    } else {
                        l += v;
                    }
                    (r, g, b) = from_hsl(h, s, l.clamp(0.0, 1.0));
                }
                "alpha" => alpha = v as f32,
                _ => {}
            }
        }
        let to = |x: f64| (x.clamp(0.0, 1.0) * 255.0).round() as u8;
        Some((format!("#{:02X}{:02X}{:02X}", to(r), to(g), to(b)), alpha))
    }

    fn font(&self, theme: &str) -> Option<&str> {
        let f = match theme {
            "majorHAnsi" | "majorAscii" | "majorBidi" => &self.major_latin,
            "minorHAnsi" | "minorAscii" | "minorBidi" => &self.minor_latin,
            "majorEastAsia" => &self.major_east,
            "minorEastAsia" => &self.minor_east,
            _ => return None,
        };
        (!f.is_empty()).then_some(f.as_str())
    }
}

// ───────── 번호 매기기 (numbering.xml) ─────────

#[derive(Clone, Default)]
struct Level {
    start: u32,
    format: String,
    text: String,
    ppr: ParaProps,
    rpr: RunProps,
    restart: Option<u32>,
    legal: bool,
    suffix: String,
}

#[derive(Default)]
struct Numbering {
    /// abstractNumId → 수준들
    abstracts: HashMap<String, Vec<Level>>,
    /// numId → (abstractNumId, 수준별 시작 번호 덮어쓰기)
    nums: HashMap<String, (String, HashMap<u32, u32>)>,
    /// 번호마다 (수준별 지금 번호)
    counters: HashMap<String, [u32; 9]>,
    /// 번호마다 마지막으로 쓴 수준 (위 수준이 나오면 아래 수준을 다시 센다)
    last_level: HashMap<String, u32>,
}

impl Numbering {
    fn parse(xml: Option<&str>) -> Numbering {
        let mut n = Numbering::default();
        let Some(doc) = xml.and_then(|x| Document::parse(x).ok()) else { return n };
        let root = doc.root_element();
        for a in root.children().filter(|c| c.has_tag_name((W, "abstractNum"))) {
            let Some(id) = wattr(a, "abstractNumId") else { continue };
            let mut levels = vec![Level::default(); 9];
            for l in a.children().filter(|c| c.has_tag_name((W, "lvl"))) {
                let Some(i) = wattr(l, "ilvl").and_then(|v| v.parse::<usize>().ok()).filter(|i| *i < 9) else { continue };
                levels[i] = Level {
                    start: wchild(l, "start").and_then(|s| wint(s, "val")).unwrap_or(1).max(0) as u32,
                    format: wchild(l, "numFmt").and_then(wval).unwrap_or("decimal").to_string(),
                    text: wchild(l, "lvlText").and_then(wval).unwrap_or("").to_string(),
                    ppr: wchild(l, "pPr").map(ParaProps::parse).unwrap_or_default(),
                    rpr: wchild(l, "rPr").map(RunProps::parse).unwrap_or_default(),
                    restart: wchild(l, "lvlRestart").and_then(|s| wint(s, "val")).map(|v| v.max(0) as u32),
                    legal: wchild(l, "isLgl").is_some_and(on_off),
                    suffix: wchild(l, "suff").and_then(wval).unwrap_or("tab").to_string(),
                };
            }
            n.abstracts.insert(id.to_string(), levels);
        }
        for num in root.children().filter(|c| c.has_tag_name((W, "num"))) {
            let (Some(id), Some(abs)) = (wattr(num, "numId"), wchild(num, "abstractNumId").and_then(wval)) else { continue };
            let mut overrides = HashMap::new();
            for o in num.children().filter(|c| c.has_tag_name((W, "lvlOverride"))) {
                if let (Some(l), Some(s)) = (wattr(o, "ilvl").and_then(|v| v.parse().ok()), wchild(o, "startOverride").and_then(|s| wint(s, "val"))) {
                    overrides.insert(l, s.max(0) as u32);
                }
            }
            n.nums.insert(id.to_string(), (abs.to_string(), overrides));
        }
        n
    }

    /// 번호마다(numId) 공통 목록 정의로 (화면에서 편집 중에도 번호를 다시 센다)
    fn export(&self) -> BTreeMap<String, ListDef> {
        let mut out = BTreeMap::new();
        for (num_id, (abs, overrides)) in &self.nums {
            let Some(levels) = self.abstracts.get(abs) else { continue };
            let levels = levels
                .iter()
                .enumerate()
                .map(|(i, l)| {
                    let mut text = l.text.clone();
                    if l.format == "bullet" {
                        text = bullet_char(&text, l.rpr.latin.as_deref());
                    }
                    ListLevel {
                        text,
                        format: word_format(&l.format),
                        start: overrides.get(&(i as u32)).copied().unwrap_or(l.start),
                        restart: l.restart,
                        legal: l.legal,
                        suffix: match l.suffix.as_str() {
                            "space" => " ".into(),
                            "nothing" => String::new(),
                            _ => "\u{2003}".into(),
                        },
                    }
                })
                .collect();
            out.insert(num_id.clone(), ListDef { levels });
        }
        out
    }

    fn level(&self, num_id: &str, ilvl: u32) -> Option<&Level> {
        let (abs, _) = self.nums.get(num_id)?;
        self.abstracts.get(abs)?.get(ilvl as usize)
    }

    /// 이 문단의 번호 글자 (번호를 하나 센다). numId 0은 번호 없음.
    fn next_label(&mut self, num_id: &str, ilvl: u32) -> Option<(String, RunProps)> {
        if num_id == "0" {
            return None;
        }
        let (abs, overrides) = self.nums.get(num_id)?.clone();
        let levels = self.abstracts.get(&abs)?.clone();
        let lvl = levels.get(ilvl as usize)?.clone();
        let start_of = |l: usize| overrides.get(&(l as u32)).copied().unwrap_or_else(|| levels.get(l).map(|x| x.start).unwrap_or(1));
        let counters = self.counters.entry(num_id.to_string()).or_insert([0; 9]);
        let i = ilvl as usize;
        let first_time = counters[i] == 0;
        counters[i] = if first_time { start_of(i) } else { counters[i] + 1 };
        // 아래 수준은 다시 센다 (lvlRestart가 이 수준보다 위면 그 수준에서만)
        for (j, c) in counters.iter_mut().enumerate().skip(i + 1) {
            let restart = levels.get(j).and_then(|l| l.restart);
            if restart.is_none_or(|r| r == 0 || r as usize > i) {
                *c = 0;
            }
        }
        self.last_level.insert(num_id.to_string(), ilvl);
        let counters = *counters;
        if lvl.format == "none" {
            return Some((String::new(), lvl.rpr));
        }
        let mut text = lvl.text.clone();
        for (j, l) in levels.iter().enumerate().take(9) {
            let key = format!("%{}", j + 1);
            if !text.contains(&key) {
                continue;
            }
            let n = if counters[j] == 0 { start_of(j) } else { counters[j] };
            let shown = if lvl.legal && j < i { n.to_string() } else { format_level(n, &l.format) };
            text = text.replace(&key, &shown);
        }
        if lvl.format == "bullet" {
            text = bullet_char(&text, lvl.rpr.latin.as_deref());
        }
        let suffix = match lvl.suffix.as_str() {
            "space" => " ",
            "nothing" => "",
            _ => "\u{2003}",
        };
        Some((format!("{text}{suffix}"), lvl.rpr))
    }
}

/// w:ins · w:del 의 쓴 사람 · 날짜 · 번호
fn revision_of(n: Node) -> Revision {
    Revision { author: wattr(n, "author").unwrap_or("").to_string(), date: wattr(n, "date").map(String::from), id: wattr(n, "id").map(String::from) }
}

/// comments.xml → 메모 id → (쓴 사람, 날짜, 내용: 문단은 줄바꿈으로)
fn parse_comments(xml: &str) -> HashMap<String, (String, Option<String>, String)> {
    let mut out = HashMap::new();
    let Ok(doc) = Document::parse(xml) else { return out };
    for c in doc.root_element().children().filter(|n| n.has_tag_name((W, "comment"))) {
        let Some(id) = wattr(c, "id") else { continue };
        let text: Vec<String> = c
            .descendants()
            .filter(|n| n.has_tag_name((W, "p")))
            .map(|p| p.descendants().filter(|t| t.has_tag_name((W, "t"))).filter_map(|t| t.text()).collect::<String>())
            .collect();
        out.insert(id.to_string(), (wattr(c, "author").unwrap_or("").to_string(), wattr(c, "date").map(String::from), text.join("\n").trim().to_string()));
    }
    out
}

/// Word 번호 모양 → 글자
fn format_level(n: u32, fmt: &str) -> String {
    format_number(n, word_format(fmt).unwrap_or(NumberFormat::Digit))
}

/// Word 번호 모양 이름 → 번호 모양 (글머리표 · 번호 없음은 None)
fn word_format(fmt: &str) -> Option<NumberFormat> {
    Some(match fmt {
        "bullet" | "none" => return None,
        "decimalZero" => NumberFormat::DigitZero,
        "upperRoman" => NumberFormat::RomanUpper,
        "lowerRoman" => NumberFormat::RomanLower,
        "upperLetter" => NumberFormat::LatinUpper,
        "lowerLetter" => NumberFormat::LatinLower,
        "decimalEnclosedCircle" | "decimalEnclosedCircleChinese" => NumberFormat::CircledDigit,
        "ganada" => NumberFormat::Hangul,
        "chosung" => NumberFormat::HangulJamo,
        "koreanDigital" | "koreanCounting" | "koreanLegal" | "koreanDigital2" => NumberFormat::HangulNumber,
        "ideographDigital" | "chineseCounting" | "chineseCountingThousand" | "japaneseCounting" => NumberFormat::HanjaNumber,
        _ => NumberFormat::Digit,
    })
}

/// Word 번호 모양 ← 번호 모양
pub(crate) fn word_format_name(f: Option<NumberFormat>) -> &'static str {
    match f {
        None => "bullet",
        Some(NumberFormat::DigitZero) => "decimalZero",
        Some(NumberFormat::RomanUpper) => "upperRoman",
        Some(NumberFormat::RomanLower) => "lowerRoman",
        Some(NumberFormat::LatinUpper) => "upperLetter",
        Some(NumberFormat::LatinLower) => "lowerLetter",
        Some(NumberFormat::CircledDigit) => "decimalEnclosedCircle",
        Some(NumberFormat::Hangul | NumberFormat::CircledHangul) => "ganada",
        Some(NumberFormat::HangulJamo | NumberFormat::CircledHangulJamo) => "chosung",
        Some(NumberFormat::HangulNumber) => "koreanDigital",
        Some(NumberFormat::HanjaNumber | NumberFormat::CircledHanjaNumber) => "ideographDigital",
        _ => "decimal",
    }
}

/// 기호 글꼴(Symbol · Wingdings)의 글머리표 글자를 유니코드 기호로
fn bullet_char(text: &str, font: Option<&str>) -> String {
    let font = font.unwrap_or("").to_ascii_lowercase();
    text.chars()
        .map(|c| {
            let code = c as u32;
            let low = if (0xF000..=0xF0FF).contains(&code) { code - 0xF000 } else { code };
            if font.contains("symbol") {
                match low {
                    0xB7 => '•',
                    0xA7 => '♣',
                    0xA8 => '♦',
                    0xD8 => '¬',
                    _ if code >= 0xF000 => '•',
                    _ => c,
                }
            } else if font.contains("wingdings") {
                match low {
                    0x6C => '●',
                    0x6E => '■',
                    0x6F => '□',
                    0x71 => '❑',
                    0x75 => '◆',
                    0x76 => '❖',
                    0x77 => '⬥',
                    0x9F => '•',
                    0xA7 => '▪',
                    0xA8 => '◻',
                    0xD8 => '➢',
                    0xE0 => '➔',
                    0xE8 => '➔',
                    0xF0 => '⇨',
                    0xFC => '✓',
                    0xFB => '✗',
                    _ if code >= 0xF000 => '•',
                    _ => c,
                }
            } else {
                c
            }
        })
        .collect()
}

// ───────── 표 서식 (w:tblPr · w:tcPr) ─────────

/// 테두리 여섯: 위 · 왼쪽 · 아래 · 오른쪽 · 안쪽 가로 · 안쪽 세로. Some(None)은 "없음"으로 지운 것.
type Edges = [Option<Option<Border>>; 6];

fn parse_edges(n: Option<Node>) -> Edges {
    let mut e: Edges = Default::default();
    let Some(n) = n else { return e };
    let names = [["top"].as_slice(), &["left", "start"], &["bottom"], &["right", "end"], &["insideH"], &["insideV"]];
    for (i, alts) in names.iter().enumerate() {
        if let Some(b) = alts.iter().find_map(|a| wchild(n, a)) {
            e[i] = Some(border_of(b));
        }
    }
    e
}

fn merge_edges(a: &mut Edges, b: &Edges) {
    for i in 0..6 {
        if b[i].is_some() {
            a[i] = b[i].clone();
        }
    }
}

/// 칸 여백 (위 · 오른쪽 · 아래 · 왼쪽, twip)
fn parse_margins(n: Option<Node>) -> [Option<i32>; 4] {
    let mut m = [None; 4];
    let Some(n) = n else { return m };
    for (i, alts) in [["top", "top"], ["right", "end"], ["bottom", "bottom"], ["left", "start"]].iter().enumerate() {
        if let Some(c) = alts.iter().find_map(|a| wchild(n, a)) {
            m[i] = wint(c, "w");
        }
    }
    m
}

#[derive(Clone, Default)]
struct TableProps {
    edges: Edges,
    margins: [Option<i32>; 4],
    jc: Option<String>,
    ind: Option<i32>,
    cell: TableCellProps,
}

impl TableProps {
    fn parse(tblpr: Option<Node>, tcpr: Option<Node>) -> TableProps {
        let mut t = TableProps { cell: TableCellProps::parse(tcpr), ..Default::default() };
        let Some(p) = tblpr else { return t };
        t.edges = parse_edges(wchild(p, "tblBorders"));
        t.margins = parse_margins(wchild(p, "tblCellMar"));
        t.jc = wchild(p, "jc").and_then(wval).map(String::from);
        t.ind = wchild(p, "tblInd").and_then(|n| wint(n, "w"));
        if let Some(shd) = wchild(p, "shd") {
            t.cell.shade = Some(hex_color(wattr(shd, "fill")));
        }
        t
    }

    fn merge(&mut self, o: &TableProps) {
        merge_edges(&mut self.edges, &o.edges);
        for i in 0..4 {
            if o.margins[i].is_some() {
                self.margins[i] = o.margins[i];
            }
        }
        if o.jc.is_some() {
            self.jc = o.jc.clone();
        }
        if o.ind.is_some() {
            self.ind = o.ind;
        }
        self.cell.merge(&o.cell);
    }
}

#[derive(Clone, Default)]
struct TableCellProps {
    edges: Edges,
    shade: Option<Option<String>>,
    valign: Option<String>,
    margins: [Option<i32>; 4],
    width: Option<i32>,
    span: Option<u32>,
    vmerge: Option<String>,
    diag_down: Option<Option<Border>>,
    diag_up: Option<Option<Border>>,
}

impl TableCellProps {
    fn parse(tcpr: Option<Node>) -> TableCellProps {
        let mut c = TableCellProps::default();
        let Some(p) = tcpr else { return c };
        let borders = wchild(p, "tcBorders");
        c.edges = parse_edges(borders);
        if let Some(b) = borders {
            c.diag_down = wchild(b, "tl2br").map(border_of);
            c.diag_up = wchild(b, "tr2bl").map(border_of);
        }
        c.shade = wchild(p, "shd").map(|s| hex_color(wattr(s, "fill")));
        c.valign = wchild(p, "vAlign").and_then(wval).map(String::from);
        c.margins = parse_margins(wchild(p, "tcMar"));
        c.width = wchild(p, "tcW").filter(|w| wattr(*w, "type").is_none_or(|t| t == "dxa")).and_then(|w| wint(w, "w"));
        c.span = wchild(p, "gridSpan").and_then(|g| wint(g, "val")).map(|v| v.max(1) as u32);
        c.vmerge = wchild(p, "vMerge").map(|v| wval(v).unwrap_or("continue").to_string());
        c
    }

    fn merge(&mut self, o: &TableCellProps) {
        merge_edges(&mut self.edges, &o.edges);
        macro_rules! take {
            ($($f:ident),*) => { $( if o.$f.is_some() { self.$f = o.$f.clone(); } )* };
        }
        take!(shade, valign, width, span, vmerge, diag_down, diag_up);
        for i in 0..4 {
            if o.margins[i].is_some() {
                self.margins[i] = o.margins[i];
            }
        }
    }
}

// ───────── 읽기 ─────────

/// 문단 · 글자 모양을 합칠 때 바탕이 되는 표 서식 (표 스타일 · 조건부 서식)
#[derive(Clone, Default)]
struct Context {
    /// 같은 원본 서식이라도 놓인 자리에 따라 다른 모양이 되므로 모양 번호를 나누는 열쇠
    key: String,
    rpr: RunProps,
    ppr: ParaProps,
}

/// 복잡한 필드(fldChar begin · instrText · separate · end) 읽는 상태
#[derive(Default)]
struct Field {
    depth: u32,
    /// 지금 필드 명령 (begin ~ separate 사이)
    instr: String,
    in_instr: bool,
    /// 결과를 숨기고 대신 쪽 번호 등을 넣는 필드
    replace: bool,
    link: Option<String>,
}

struct Reader {
    styles: Styles,
    theme: Theme,
    numbering: Numbering,
    doc: FlowDocument,
    char_keys: HashMap<String, u32>,
    para_keys: HashMap<String, u32>,
    fill_keys: HashMap<String, u32>,
    rels: HashMap<String, Rel>,
    media: HashMap<String, Vec<u8>>,
    /// 차트 · SmartArt 부분 XML (경로 → 글)
    xml_parts: HashMap<String, String>,
    /// 읽으면서 만든 그림 (차트 SVG 등): 그림 열쇠 → data URL
    generated: HashMap<String, String>,
    footnotes: HashMap<String, (Vec<Paragraph>, Option<Src>)>,
    endnotes: HashMap<String, (Vec<Paragraph>, Option<Src>)>,
    field: Field,
    /// 문서 격자 줄 간격 (twip, 지금 구역)
    grid: Option<i32>,
    /// 다음 문단에 줄 쪽 나눔 (글 뒤에 나온 쪽 나누기)
    pending_break: bool,
    /// 지금 문단 첫머리에 쪽 나누기가 있었다
    break_here: bool,
    /// 표 안 표 깊이
    depth: u32,
    /// 방금 읽은 문단의 (스타일, 같은 스타일 사이 간격 없애기)
    last_para: Option<(String, bool)>,
    /// 메모 (id → 쓴 사람, 날짜, 내용)
    comments: HashMap<String, (String, Option<String>, String)>,
    /// 지금 열려 있는 메모 범위들 (그 안 글에 바탕색)
    open_comments: Vec<String>,
}

/// 이보다 깊이 겹친 표는 그리지 않는다 (스택이 넘치지 않게)
const MAX_TABLE_DEPTH: u32 = 12;

pub fn read_from<R: Read + Seek>(reader: R) -> Result<FlowDocument, String> {
    let mut zip = ZipArchive::new(reader).map_err(|_| "DOCX(ZIP) 형식이 아닙니다.".to_string())?;
    let (main, parts) = part_names(&mut zip)?;
    let part_of = |name: &str| parts.iter().position(|p| p == name).unwrap_or(0) as u32;

    let main_rels = read_rels(&mut zip, &main);
    let by_kind = |kind: &str| main_rels.values().find(|r| r.kind.ends_with(kind)).map(|r| r.target.clone());
    let styles_xml = by_kind("/styles").and_then(|p| read_entry(&mut zip, &p).ok());
    let numbering_xml = by_kind("/numbering").and_then(|p| read_entry(&mut zip, &p).ok());
    let theme_xml = by_kind("/theme").and_then(|p| read_entry(&mut zip, &p).ok());
    let settings_xml = by_kind("/settings").and_then(|p| read_entry(&mut zip, &p).ok());

    let settings = settings_xml.as_deref().and_then(|x| Document::parse(x).ok());
    let setting = |name: &str| settings.as_ref().and_then(|d| d.root_element().children().find(|n| n.has_tag_name((W, name))));
    let east_lang = setting("themeFontLang").and_then(|n| wattr(n, "eastAsia")).unwrap_or("ko-KR").to_string();
    let even_odd = setting("evenAndOddHeaders").is_some_and(on_off);
    let default_tab = setting("defaultTabStop").and_then(|n| wint(n, "val"));

    // 그림 등 패키지 안 미디어
    let mut media = HashMap::new();
    let names: Vec<String> = zip.file_names().map(String::from).collect();
    for name in names {
        let lower = name.to_ascii_lowercase();
        if !(lower.contains("/media/") || lower.contains("/embeddings/")) {
            continue;
        }
        if let Ok(mut e) = zip.by_name(&name) {
            if e.size() <= MAX_IMAGE_BYTES {
                let mut bytes = Vec::with_capacity(e.size() as usize);
                if e.read_to_end(&mut bytes).is_ok() {
                    media.insert(name.clone(), bytes);
                }
            }
        }
    }

    // 차트 · SmartArt 부분
    let mut xml_parts = HashMap::new();
    let part_names_list: Vec<String> = zip.file_names().map(String::from).collect();
    for name in part_names_list {
        let lower = name.to_ascii_lowercase();
        if (lower.contains("/charts/") || lower.contains("/diagrams/")) && lower.ends_with(".xml") {
            if let Ok(x) = read_entry(&mut zip, &name) {
                xml_parts.insert(name, x);
            }
        }
    }

    let mut r = Reader {
        styles: Styles::parse(styles_xml.as_deref()),
        theme: Theme::parse(theme_xml.as_deref(), &east_lang),
        numbering: Numbering::parse(numbering_xml.as_deref()),
        doc: FlowDocument { default_tab: default_tab.map(tw), note_suffix: Some(String::new()), ..Default::default() },
        char_keys: HashMap::new(),
        para_keys: HashMap::new(),
        fill_keys: HashMap::new(),
        rels: HashMap::new(),
        media,
        xml_parts,
        generated: HashMap::new(),
        footnotes: HashMap::new(),
        endnotes: HashMap::new(),
        field: Field::default(),
        grid: None,
        pending_break: false,
        break_here: false,
        depth: 0,
        last_para: None,
        comments: by_kind("/comments").and_then(|p| read_entry(&mut zip, &p).ok()).map(|x| parse_comments(&x)).unwrap_or_default(),
        open_comments: Vec::new(),
    };

    // 각주 · 미주를 먼저 읽어 둔다 (본문에서 번호로 찾는다)
    for (kind, endnote) in [("/footnotes", false), ("/endnotes", true)] {
        let Some(path) = by_kind(kind) else { continue };
        let Ok(xml) = read_entry(&mut zip, &path) else { continue };
        let Ok(d) = Document::parse(&xml) else { continue };
        PART.with(|p| p.set(part_of(&path)));
        r.rels = read_rels(&mut zip, &path);
        let tag = if endnote { "endnote" } else { "footnote" };
        let mut notes = HashMap::new();
        for n in d.root_element().children().filter(|n| n.has_tag_name((W, tag))) {
            if wattr(n, "type").is_some_and(|t| t != "normal") {
                continue;
            }
            let Some(id) = wattr(n, "id") else { continue };
            let blocks: Vec<Node> = n.children().filter(|c| c.is_element()).collect();
            let paragraphs = r.blocks(n, &Context::default());
            notes.insert(id.to_string(), (paragraphs, blocks_src(&block_nodes(&blocks))));
        }
        if endnote {
            r.endnotes = notes;
        } else {
            r.footnotes = notes;
        }
    }

    // 본문
    let xml = read_entry(&mut zip, &main)?;
    let document = Document::parse(&xml).map_err(|e| format!("document.xml 해석 실패: {e}"))?;
    PART.with(|p| p.set(1));
    r.rels = main_rels.clone();
    let body = document
        .root_element()
        .children()
        .find(|n| n.has_tag_name((W, "body")))
        .ok_or("문서 본문(w:body)이 없습니다.")?;

    // 구역: 문단 속 sectPr로 끝나는 블록 묶음 + 본문 끝 sectPr
    let mut groups: Vec<(Vec<Node>, Option<Node>)> = Vec::new();
    let mut current: Vec<Node> = Vec::new();
    for n in body.children().filter(|n| n.is_element()) {
        if n.has_tag_name((W, "sectPr")) {
            groups.push((std::mem::take(&mut current), Some(n)));
            continue;
        }
        let sect = n.has_tag_name((W, "p")).then(|| wchild(n, "pPr").and_then(|p| wchild(p, "sectPr"))).flatten();
        current.push(n);
        if let Some(s) = sect {
            groups.push((std::mem::take(&mut current), Some(s)));
        }
    }
    if !current.is_empty() {
        groups.push((current, None));
    }

    let mut page_formats: Vec<Option<NumberFormat>> = Vec::new();
    let mut headers_by_part: HashMap<String, (Vec<Paragraph>, Option<Src>)> = HashMap::new();
    for (blocks, sect) in groups {
        if blocks.is_empty() && !r.doc.sections.is_empty() {
            continue;
        }
        let mut section = Section {
            page: Page::default(),
            paragraphs: Vec::new(),
            headers: Vec::new(),
            footers: Vec::new(),
            page_number: None,
            columns: None,
            list: None,
            decor: PageDecor::default(),
            column_changes: Vec::new(),
            sect: sect.map(src_of),
            // 첫 구역이 아니고 구역 종류가 "이어서"면 앞 구역 쪽에 잇는다
            continuous: sect.and_then(|s| wchild(s, "type")).and_then(wval) == Some("continuous"),
            outline: None,
        };
        let mut title_page = false;
        let mut start_number = None;
        let mut page_format = None;
        let mut refs: Vec<(bool, String, String)> = Vec::new();
        r.grid = None;
        if let Some(s) = sect {
            section.page = page_of(s);
            if let Some(c) = wchild(s, "cols") {
                let count = wint(c, "num").unwrap_or(1).max(1) as u32;
                if count > 1 {
                    // 단 사이 선(w:sep)은 가는 검은 실선
                    let line = wattr(c, "sep").is_some_and(|v| v == "1" || v == "true" || v == "on").then(|| Border { style: BorderStyle::Solid, width: 0.18, color: "#000000".into() });
                    section.columns = Some(Columns { count, gap: tw(wint(c, "space").unwrap_or(720)), line });
                }
            }
            title_page = wchild(s, "titlePg").is_some_and(on_off);
            start_number = wchild(s, "pgNumType").and_then(|n| wint(n, "start")).map(|v| v.max(0) as u32);
            page_format = wchild(s, "pgNumType").and_then(|n| wattr(n, "fmt")).and_then(word_format);
            if let Some(g) = wchild(s, "docGrid") {
                if matches!(wattr(g, "type"), Some("lines" | "linesAndChars" | "snapToChars")) {
                    r.grid = wint(g, "linePitch");
                }
            }
            for h in s.children().filter(|c| c.has_tag_name((W, "headerReference")) || c.has_tag_name((W, "footerReference"))) {
                if let (Some(kind), Some(id)) = (wattr(h, "type"), h.attribute((R, "id"))) {
                    refs.push((h.tag_name().name() == "headerReference", kind.to_string(), id.to_string()));
                }
            }
            if let Some(b) = wchild(s, "pgBorders") {
                let fill = r.page_border(b);
                if let Some(border) = fill {
                    section.decor.borders.push(border);
                    match wattr(b, "display") {
                        Some("firstPage") => {
                            section.decor.first.border = ShowOn::FirstOnly;
                        }
                        Some("notFirstPage") => section.decor.first.border = ShowOn::HideFirst,
                        _ => {}
                    }
                }
            }
        }
        section.list = blocks_src(&block_nodes(&blocks));
        PART.with(|p| p.set(1));
        r.rels = main_rels.clone();
        section.paragraphs = r.block_list(&blocks, &Context::default());
        if section.paragraphs.is_empty() {
            section.paragraphs.push(Paragraph::new(r.default_para_style(), r.default_char_style(), false, vec![]));
        }
        if let Some(n) = start_number {
            section.paragraphs[0].page_number_reset = Some(n);
        }

        // 머리말 · 꼬리말 (같은 부분을 여러 구역이 쓰면 한 번만 읽는다)
        for (is_header, kind, id) in refs {
            let apply = match kind.as_str() {
                "even" if even_odd => PageApply::Even,
                "even" => continue,
                "first" if title_page => PageApply::First,
                "first" => continue,
                _ if even_odd => PageApply::Odd,
                _ => PageApply::Both,
            };
            let Some(path) = main_rels.get(&id).map(|rel| rel.target.clone()) else { continue };
            if !headers_by_part.contains_key(&path) {
                let Ok(xml) = read_entry(&mut zip, &path) else { continue };
                let Ok(d) = Document::parse(&xml) else { continue };
                PART.with(|p| p.set(part_of(&path)));
                r.rels = read_rels(&mut zip, &path);
                let root = d.root_element();
                let blocks: Vec<Node> = root.children().filter(|c| c.is_element()).collect();
                let paragraphs = r.block_list(&blocks, &Context::default());
                headers_by_part.insert(path.clone(), (paragraphs, blocks_src(&block_nodes(&blocks))));
                PART.with(|p| p.set(1));
                r.rels = main_rels.clone();
            }
            let (paragraphs, list) = headers_by_part[&path].clone();
            let item = HeaderFooter { apply, paragraphs, v_align: if is_header { VAlign::Top } else { VAlign::Bottom }, list };
            if is_header {
                section.headers.push(item);
            } else {
                section.footers.push(item);
            }
        }
        if !title_page {
            // 첫 쪽 감추기 없음
        } else if !section.headers.iter().any(|h| matches!(h.apply, PageApply::First)) {
            // 첫 쪽용이 없으면 첫 쪽에는 머리말 · 꼬리말을 찍지 않는다
            section.decor.first.header = true;
        }
        if title_page && !section.footers.iter().any(|h| matches!(h.apply, PageApply::First)) {
            section.decor.first.footer = true;
        }
        r.doc.sections.push(section);
        page_formats.push(page_format);
    }
    if r.doc.sections.is_empty() {
        return Err("본문이 없는 문서입니다.".into());
    }
    super::common::carry_page_decorations(&mut r.doc.sections);
    for (section, format) in r.doc.sections.iter_mut().zip(page_formats) {
        let Some(format) = format else { continue };
        set_page_format(&mut section.paragraphs, format);
        for hf in section.headers.iter_mut().chain(section.footers.iter_mut()) {
            set_page_format(&mut hf.paragraphs, format);
        }
    }
    r.doc.lists = r.numbering.export();

    // 그림: 쓰인 것만 data URL로
    let used: Vec<String> = r.doc.images.keys().cloned().collect();
    for key in used {
        if let Some(bytes) = r.media.get(&key) {
            // WMF · EMF는 브라우저가 못 그려서 SVG로 바꾼다
            if let Some(svg) = super::metafile::to_svg_url(bytes) {
                r.doc.images.insert(key, svg);
                continue;
            }
            let mime = mime_of(&key);
            let data = base64::engine::general_purpose::STANDARD.encode(bytes);
            r.doc.images.insert(key, format!("data:{mime};base64,{data}"));
        } else {
            match r.generated.remove(&key) {
                Some(url) => {
                    r.doc.images.insert(key, url);
                }
                None => {
                    r.doc.images.remove(&key);
                }
            }
        }
    }
    Ok(r.doc)
}

fn mime_of(path: &str) -> &'static str {
    match path.rsplit('.').next().unwrap_or("").to_ascii_lowercase().as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "bmp" => "image/bmp",
        "svg" => "image/svg+xml",
        "webp" => "image/webp",
        "tif" | "tiff" => "image/tiff",
        "emf" => "image/x-emf",
        "wmf" => "image/x-wmf",
        _ => "application/octet-stream",
    }
}

/// 원본 위치를 셀 블록만 (문단 · 표 · 내용 컨트롤)
fn block_nodes<'a, 'i>(nodes: &[Node<'a, 'i>]) -> Vec<Node<'a, 'i>> {
    nodes
        .iter()
        .copied()
        .filter(|n| n.has_tag_name((W, "p")) || n.has_tag_name((W, "tbl")) || n.has_tag_name((W, "sdt")) || n.has_tag_name((W, "customXml")))
        .collect()
}

/// w:sectPr의 용지 · 여백. 한글처럼 머리말 영역은 위 여백 안쪽에 따로 둔다.
fn page_of(s: Node) -> Page {
    let mut page = Page::default();
    if let Some(sz) = wchild(s, "pgSz") {
        page.width = tw(wint(sz, "w").unwrap_or(11906));
        page.height = tw(wint(sz, "h").unwrap_or(16838));
    }
    if let Some(m) = wchild(s, "pgMar") {
        let g = |k: &str, d: i32| wint(m, k).unwrap_or(d).abs();
        let (top, bottom) = (g("top", 1440), g("bottom", 1440));
        let (header, footer) = (g("header", 720).min(top), g("footer", 720).min(bottom));
        page.margin = PageMargin {
            top: tw(header),
            header: tw(top - header),
            bottom: tw(footer),
            footer: tw(bottom - footer),
            left: tw(g("left", 1440) + g("gutter", 0)),
            right: tw(g("right", 1440)),
        };
    }
    page
}

impl Reader {
    fn default_para_style(&mut self) -> u32 {
        let props = self.styles.para_props(None);
        self.para_style_id("default".into(), &props, None)
    }

    fn default_char_style(&mut self) -> u32 {
        let mut props = self.styles.doc_rpr.clone();
        props.merge(&self.styles.run_props_of_style(self.styles.default_para.clone().as_deref()));
        self.char_style_id("default".into(), &props, None)
    }

    // ───── 블록 ─────

    fn blocks(&mut self, parent: Node, ctx: &Context) -> Vec<Paragraph> {
        let nodes: Vec<Node> = parent.children().filter(|c| c.is_element()).collect();
        self.block_list(&nodes, ctx)
    }

    fn block_list(&mut self, nodes: &[Node], ctx: &Context) -> Vec<Paragraph> {
        let mut out = Vec::new();
        // 문단마다 (스타일, 같은 스타일 사이 간격 없애기)
        let mut info: Vec<Option<(String, bool)>> = Vec::new();
        for &n in nodes {
            match (n.tag_name().namespace(), n.tag_name().name()) {
                (Some(W), "p") => {
                    let p = self.paragraph(n, ctx);
                    out.push(p);
                    info.push(self.last_para.take());
                }
                (Some(W), "tbl") if self.depth >= MAX_TABLE_DEPTH => {
                    // 너무 깊이 겹친 표는 그리지 않고 저장할 때 그대로 둔다
                    let mut p = Paragraph::new(self.default_para_style(), self.default_char_style(), false, vec![Inline::Hidden { src: src_of(n), show: None }]);
                    p.src = Some(src_of(n));
                    out.push(p);
                }
                (Some(W), "tbl") => {
                    self.depth += 1;
                    let table = self.table(n, ctx);
                    self.depth -= 1;
                    let mut p = Paragraph::new(self.table_para_style(n), self.default_char_style(), std::mem::take(&mut self.pending_break), vec![Inline::Table(table)]);
                    p.src = Some(src_of(n));
                    out.push(p);
                }
                (Some(W), "sdt") => {
                    if let Some(c) = wchild(n, "sdtContent") {
                        out.extend(self.blocks(c, ctx));
                    }
                }
                (Some(W), "customXml") => out.extend(self.blocks(n, ctx)),
                _ => {}
            }
            info.resize(out.len(), None);
        }
        // Word: 같은 스타일 문단끼리는 간격 없애기가 켜진 쪽의 위 · 아래 간격을 두지 않는다
        for i in 0..out.len().saturating_sub(1) {
            let (Some((a, ca)), Some((b, cb))) = (info[i].clone(), info[i + 1].clone()) else { continue };
            if a != b {
                continue;
            }
            if ca {
                out[i].style = self.variant(out[i].style, true);
            }
            if cb {
                out[i + 1].style = self.variant(out[i + 1].style, false);
            }
        }
        out
    }

    /// 문단 모양에서 아래(after) 또는 위(before) 간격만 없앤 모양
    fn variant(&mut self, id: u32, after: bool) -> u32 {
        let key = format!("variant|{id}|{after}");
        if let Some(&v) = self.para_keys.get(&key) {
            return v;
        }
        let Some(base) = self.doc.para_styles.get(&id) else { return id };
        let mut copy: ParaStyle = serde_json::from_value(serde_json::to_value(base).unwrap_or_default()).unwrap_or_else(|_| unreachable_style());
        if after {
            copy.after = 0;
        } else {
            copy.before = 0;
        }
        let v = self.doc.para_styles.len() as u32;
        self.doc.para_styles.insert(v, copy);
        self.para_keys.insert(key, v);
        v
    }

    /// 본문 표를 담는 문단의 모양: 표 맞춤 · 들여쓰기를 문단 정렬 · 왼쪽 여백으로
    fn table_para_style(&mut self, tbl: Node) -> u32 {
        let tblpr = wchild(tbl, "tblPr");
        let style_id = tblpr.and_then(|p| wchild(p, "tblStyle")).and_then(wval).map(String::from);
        let (mut props, _, _, _) = self.styles.table_def(style_id.as_deref());
        props.merge(&TableProps::parse(tblpr, None));
        let align = match props.jc.as_deref() {
            Some("center") => Align::Center,
            Some("right" | "end") => Align::Right,
            _ => Align::Left,
        };
        let left = tw(props.ind.unwrap_or(0));
        let key = format!("table|{:?}|{left}", align);
        if let Some(&id) = self.para_keys.get(&key) {
            return id;
        }
        let id = self.doc.para_styles.len() as u32;
        self.doc.para_styles.insert(
            id,
            ParaStyle {
                align,
                indent: 0,
                left: left.max(0),
                right: 0,
                before: 0,
                after: 0,
                line_spacing: LineSpacing::Percent(100),
                page_break_before: false,
                bullet: None,
                list: None,
                border_fill: None,
                border_offset: [0; 4],
                border_connect: false,
                tabs: vec![],
                auto_tab_right: false,
                src: None,
                base: None,
            },
        );
        self.para_keys.insert(key, id);
        id
    }

    // ───── 문단 ─────

    fn paragraph(&mut self, p: Node, ctx: &Context) -> Paragraph {
        let ppr = wchild(p, "pPr");
        let direct = ppr.map(ParaProps::parse).unwrap_or_default();
        let pstyle = ppr.and_then(|n| wchild(n, "pStyle")).and_then(wval).map(String::from).or_else(|| self.styles.default_para.clone());

        // 문단 모양: 문서 기본 → 표 스타일 → 문단 스타일 → 번호 수준 → 직접 서식
        let mut props = self.styles.doc_ppr.clone();
        props.merge(&ctx.ppr);
        if let Some(id) = &pstyle {
            for d in self.styles.chain(id) {
                props.merge(&d.ppr);
            }
        }
        let num = direct.num.clone().or(props.num.clone());
        if let Some((num_id, ilvl)) = &num {
            if let Some(level) = self.numbering.level(num_id, *ilvl) {
                props.merge(&level.ppr.clone());
            }
        }
        props.merge(&direct);
        let marker = num.as_ref().and_then(|(id, l)| self.numbering.next_label(id, *l));

        let clean_ppr = ppr.map(|n| strip_children(n, &["sectPr", "rPr"])).unwrap_or_default();
        let style = self.para_style_id(format!("{}|{}", ctx.key, clean_ppr), &props, ppr.map(src_of));

        // 문단 표시(¶) 글자 모양: 빈 문단 높이 · 번호 글자에 쓴다
        let mark_rpr = ppr.and_then(|n| wchild(n, "rPr"));
        let mut base_run = self.styles.doc_rpr.clone();
        base_run.merge(&ctx.rpr);
        base_run.merge(&self.styles.run_props_of_style(pstyle.as_deref()));
        let mut mark = base_run.clone();
        if let Some(m) = mark_rpr {
            mark.merge(&RunProps::parse(m));
        }
        let mark_key = format!("{}|{}|{}", ctx.key, pstyle.as_deref().unwrap_or(""), mark_rpr.map(|n| n.document().input_text()[n.range()].to_string()).unwrap_or_default());
        let char_style = self.char_style_id(mark_key, &mark, mark_rpr.map(src_of));

        // 앞 문단 글 뒤에 나온 쪽 나누기 (이 문단의 글 뒤에 또 나오면 다음 문단으로 넘긴다)
        let pending = std::mem::take(&mut self.pending_break);
        let mut inlines = Vec::new();
        let run_ctx = RunCtx { base: base_run, key: format!("{}|{}", ctx.key, pstyle.as_deref().unwrap_or("")), link: None, revision: None };
        self.inline_children(p, &run_ctx, &mut inlines);

        let page_break = props.page_break_before.unwrap_or(false) || pending || std::mem::take(&mut self.break_here);
        self.last_para = Some((pstyle.clone().unwrap_or_default(), props.contextual.unwrap_or(false)));
        let mut para = Paragraph::new(style, char_style, page_break, inlines);
        if let Some((label, rpr)) = marker {
            if !label.is_empty() {
                let _ = rpr;
                para.marker = Some(label);
            }
        }
        para.src = Some(src_of(p));
        para
    }

    // ───── 글자 조각 ─────

    fn inline_children(&mut self, parent: Node, rc: &RunCtx, out: &mut Vec<Inline>) {
        for c in parent.children().filter(|c| c.is_element()) {
            match (c.tag_name().namespace(), c.tag_name().name()) {
                (Some(W), "pPr") => {}
                (Some(W), "r") => self.run(c, rc, out),
                (Some(W), "hyperlink") => {
                    let link = c
                        .attribute((R, "id"))
                        .and_then(|id| self.rels.get(id))
                        .filter(|r| r.external)
                        .map(|r| r.target.clone())
                        .filter(|u| {
                            let l = u.to_ascii_lowercase();
                            l.starts_with("http://") || l.starts_with("https://") || l.starts_with("mailto:")
                        });
                    let inner = RunCtx { link, ..rc.clone() };
                    self.inline_children(c, &inner, out);
                }
                (Some(W), "fldSimple") => {
                    let instr = wattr(c, "instr").unwrap_or("").trim().to_ascii_uppercase();
                    // 필드 이름만 본다 — PAGEREF (목차의 쪽 번호) 를 현재 쪽 번호로 바꾸면 안 된다
                    let name = instr.split(|ch: char| ch.is_whitespace() || ch == '\\').next().unwrap_or("");
                    if name == "PAGE" || name == "NUMPAGES" {
                        out.push(Inline::Hidden { src: src_of(c), show: None });
                        let style = self.run_style(rc, None);
                        out.push(if name == "PAGE" { page_number(style) } else { total_pages(style) });
                    } else {
                        self.inline_children(c, rc, out);
                    }
                }
                (Some(W), "ins" | "moveTo") => {
                    let inner = RunCtx { revision: Some(revision_of(c)), ..rc.clone() };
                    self.inline_children(c, &inner, out);
                }
                (Some(W), "del" | "moveFrom") => {
                    // 지운 글: 취소선으로 보이고 저장할 때 그대로 둔다
                    let text: String = c
                        .descendants()
                        .filter_map(|n| match (n.tag_name().namespace(), n.tag_name().name()) {
                            (Some(W), "delText" | "t") => n.text().map(String::from),
                            (Some(W), "tab") => Some("\t".into()),
                            _ => None,
                        })
                        .collect();
                    let show = if text.is_empty() {
                        None
                    } else {
                        let rpr = c.descendants().find(|n| n.has_tag_name((W, "r"))).and_then(|r| wchild(r, "rPr"));
                        let style = self.run_style(rc, rpr);
                        Some(Shown::Deleted { style, text, author: revision_of(c).author })
                    };
                    out.push(Inline::Hidden { src: src_of(c), show });
                }
                (Some(W), "commentRangeStart") => {
                    if let Some(id) = wattr(c, "id") {
                        self.open_comments.push(id.to_string());
                    }
                    out.push(Inline::Hidden { src: src_of(c), show: None });
                }
                (Some(W), "commentRangeEnd") => {
                    if let Some(id) = wattr(c, "id") {
                        self.open_comments.retain(|x| x != id);
                    }
                    out.push(Inline::Hidden { src: src_of(c), show: None });
                }
                (Some(W), "smartTag" | "customXml" | "bdo" | "dir") => self.inline_children(c, rc, out),
                (Some(W), "sdt") => {
                    if let Some(content) = wchild(c, "sdtContent") {
                        self.inline_children(content, rc, out);
                    }
                }
                (Some(M), "oMathPara") => {
                    for m in c.descendants().filter(|n| n.has_tag_name((M, "oMath"))) {
                        out.push(self.equation(m, rc));
                    }
                }
                (Some(M), "oMath") => out.push(self.equation(c, rc)),
                // 지운 글 · 책갈피 · 맞춤법 표시 · 메모 범위 등은 그리지 않고 저장할 때 그대로 둔다
                _ => out.push(Inline::Hidden { src: src_of(c), show: None }),
            }
        }
    }

    fn equation(&mut self, m: Node, rc: &RunCtx) -> Inline {
        let style = self.run_style(rc, None);
        let size = self.doc.char_styles.get(&style).map(|s| s.size).unwrap_or(10.0);
        Inline::Equation(Equation {
            src: Some(src_of(m)),
            mathml: Some(omml::to_mathml(m)),
            style,
            script: String::new(),
            width: 0,
            height: 0,
            baseline: 85,
            color: "#000000".into(),
            font_size: (size * 100.0) as i32,
            placement: None,
            margin: [0, 0],
        })
    }

    /// 글자 묶음(w:r)의 글자 모양 번호
    fn run_style(&mut self, rc: &RunCtx, rpr: Option<Node>) -> u32 {
        let mut props = rc.base.clone();
        let direct = rpr.map(RunProps::parse).unwrap_or_default();
        if let Some(s) = &direct.style {
            let st = self.styles.run_props_of_style(Some(s));
            props.merge(&st);
        }
        props.merge(&direct);
        let raw = rpr.map(|n| n.document().input_text()[n.range()].to_string()).unwrap_or_default();
        let comment = !self.open_comments.is_empty();
        self.char_style_marked(format!("{}|{}", rc.key, raw), &props, rpr.map(src_of), rc.revision.as_ref(), comment)
    }

    fn run(&mut self, r: Node, rc: &RunCtx, out: &mut Vec<Inline>) {
        let rpr = wchild(r, "rPr");
        let props = {
            let mut p = rc.base.clone();
            let direct = rpr.map(RunProps::parse).unwrap_or_default();
            if let Some(s) = &direct.style {
                p.merge(&self.styles.run_props_of_style(Some(s)));
            }
            p.merge(&direct);
            p
        };
        // 숨긴 글자는 그리지 않는다 (저장할 때 그대로)
        if props.vanish == Some(true) {
            out.push(Inline::Hidden { src: src_of(r), show: None });
            return;
        }
        let style = self.run_style(rc, rpr);
        let mark = props.highlight.clone().flatten();
        let link = rc.link.clone().or_else(|| self.field.link.clone());
        let hidden_field = |s: &Field| s.in_instr || s.replace;

        for c in r.children().filter(|c| c.is_element()) {
            let name = c.tag_name().name();
            let ns = c.tag_name().namespace();
            if ns == Some(W) && name == "rPr" {
                continue;
            }
            // 필드
            if ns == Some(W) && name == "fldChar" {
                out.push(Inline::Hidden { src: src_of(c), show: None });
                match wattr(c, "fldCharType") {
                    Some("begin") => {
                        self.field.depth += 1;
                        if self.field.depth == 1 {
                            self.field.instr.clear();
                            self.field.in_instr = true;
                            self.field.replace = false;
                            self.field.link = None;
                        }
                    }
                    Some("separate") if self.field.depth == 1 => {
                        self.field.in_instr = false;
                        let instr = self.field.instr.trim().to_string();
                        let upper = instr.to_ascii_uppercase();
                        if upper.starts_with("PAGE") && !upper.starts_with("PAGEREF") {
                            self.field.replace = true;
                            out.push(page_number(style));
                        } else if upper.starts_with("NUMPAGES") {
                            // 전체 쪽 수: 화면에서 센 값으로 (원래 결과 글자는 그리지 않고 저장할 때 그대로)
                            self.field.replace = true;
                            out.push(total_pages(style));
                        } else if upper.starts_with("HYPERLINK") {
                            self.field.link = instr.split('"').nth(1).map(String::from).filter(|u| u.contains("://") || u.starts_with("mailto:"));
                        }
                    }
                    Some("end") => {
                        if self.field.depth == 1 {
                            self.field = Field::default();
                        } else {
                            self.field.depth = self.field.depth.saturating_sub(1);
                        }
                    }
                    _ => {}
                }
                continue;
            }
            if ns == Some(W) && name == "instrText" {
                if self.field.in_instr {
                    self.field.instr.push_str(c.text().unwrap_or(""));
                }
                out.push(Inline::Hidden { src: src_of(c), show: None });
                continue;
            }
            if hidden_field(&self.field) {
                // 필드 명령 · 대신 그린 필드(쪽 번호)의 원래 결과는 그리지 않는다
                out.push(Inline::Hidden { src: src_of(c), show: None });
                continue;
            }
            match (ns, name) {
                (Some(W), "t") => push_text(out, style, c.text().unwrap_or(""), link.as_deref(), mark.as_deref()),
                (Some(W), "tab" | "ptab") => out.push(Inline::Tab { style }),
                (Some(W), "br") => match wattr(c, "type") {
                    Some("page") => {
                        let has_text = out.iter().any(|i| !matches!(i, Inline::Hidden { .. }));
                        if has_text {
                            // 글 뒤의 쪽 나누기: 다음 문단부터 새 쪽 (원본 요소는 그대로 둔다)
                            self.pending_break = true;
                            out.push(Inline::Hidden { src: src_of(c), show: None });
                        } else {
                            // 문단 첫머리 쪽 나누기: 이 문단이 새 쪽에서 시작한다
                            self.break_here = true;
                            out.push(Inline::Hidden { src: src_of(c), show: None });
                        }
                    }
                    Some("column") => out.push(Inline::LineBreak),
                    _ => out.push(Inline::LineBreak),
                },
                (Some(W), "cr") => out.push(Inline::LineBreak),
                (Some(W), "noBreakHyphen") => push_text(out, style, "\u{2011}", link.as_deref(), mark.as_deref()),
                (Some(W), "softHyphen") => {}
                (Some(W), "sym") => {
                    let ch = wattr(c, "char").and_then(|h| u32::from_str_radix(h, 16).ok()).and_then(char::from_u32);
                    if let Some(ch) = ch {
                        let s = bullet_char(&ch.to_string(), wattr(c, "font"));
                        push_text(out, style, &s, link.as_deref(), mark.as_deref());
                    }
                }
                (Some(W), "footnoteReference" | "endnoteReference") => {
                    let endnote = name == "endnoteReference";
                    let id = wattr(c, "id").unwrap_or("");
                    let found = if endnote { self.endnotes.get(id).cloned() } else { self.footnotes.get(id).cloned() };
                    match found {
                        Some((paragraphs, list)) => out.push(Inline::Note { src: Some(src_of(c)), list, style, endnote, paragraphs }),
                        None => out.push(Inline::Hidden { src: src_of(c), show: None }),
                    }
                }
                (Some(W), "footnoteRef" | "endnoteRef") => out.push(Inline::AutoNumber {
                    src: Some(src_of(c)),
                    style,
                    kind: if name == "endnoteRef" { AutoNumberKind::Endnote } else { AutoNumberKind::Footnote },
                    format: NumberFormat::Digit,
                    number: 0,
                    prefix: String::new(),
                    suffix: String::new(),
                }),
                (Some(W), "drawing") => {
                    let before = out.len();
                    self.drawing(c, style, out);
                    if out.len() == before {
                        out.push(Inline::Hidden { src: src_of(c), show: None });
                    }
                }
                (Some(W), "pict" | "object") => {
                    let before = out.len();
                    self.vml(c, style, out);
                    if out.len() == before {
                        out.push(Inline::Hidden { src: src_of(c), show: None });
                    }
                }
                (Some(MC), "AlternateContent") => {
                    // 그릴 수 있는 쪽(Choice의 그림 · 도형)을 고르고, 저장할 때는 통째로 옮긴다
                    let before = out.len();
                    let choice = c.children().find(|n| n.has_tag_name((MC, "Choice")));
                    let fallback = c.children().find(|n| n.has_tag_name((MC, "Fallback")));
                    if let Some(d) = choice.and_then(|ch| ch.children().find(|n| n.has_tag_name((W, "drawing")))) {
                        self.drawing(d, style, out);
                    } else if let Some(v) = fallback.and_then(|f| f.children().find(|n| n.has_tag_name((W, "pict")) || n.has_tag_name((W, "object")))) {
                        self.vml(v, style, out);
                    }
                    if out.len() == before + 1 {
                        set_src(out.last_mut(), src_of(c));
                    } else if out.len() == before {
                        out.push(Inline::Hidden { src: src_of(c), show: None });
                    }
                }
                (Some(W), "lastRenderedPageBreak" | "separator" | "continuationSeparator") => {}
                (Some(W), "commentReference") => {
                    let show = wattr(c, "id").and_then(|id| self.comments.get(id)).map(|(author, date, text)| Shown::Comment { author: author.clone(), text: text.clone(), date: date.clone() });
                    out.push(Inline::Hidden { src: src_of(c), show });
                }
                (Some(W), "ruby") => {
                    // 덧말: 본말(rubyBase) 위에 작은 글(rt)
                    let text_of = |name: &str| -> String {
                        wchild(c, name).map(|n| n.descendants().filter(|t| t.has_tag_name((W, "t"))).filter_map(|t| t.text()).collect()).unwrap_or_default()
                    };
                    let base_rpr = wchild(c, "rubyBase").and_then(|b| b.descendants().find(|n| n.has_tag_name((W, "r")))).and_then(|r| wchild(r, "rPr"));
                    let style = self.run_style(rc, base_rpr);
                    let (main, sub) = (text_of("rubyBase"), text_of("rt"));
                    let show = (!main.is_empty()).then_some(Shown::Dutmal { style, main, sub, below: false });
                    out.push(Inline::Hidden { src: src_of(c), show });
                }
                _ => out.push(Inline::Hidden { src: src_of(c), show: None }),
            }
        }
    }

    // ───── 그림 · 도형 (DrawingML) ─────

    fn drawing(&mut self, d: Node, style: u32, out: &mut Vec<Inline>) {
        let Some(holder) = d.children().find(|n| n.has_tag_name((WP, "inline")) || n.has_tag_name((WP, "anchor"))) else { return };
        let anchor = holder.has_tag_name((WP, "anchor"));
        let extent = holder.children().find(|n| n.has_tag_name((WP, "extent")));
        let ext = |k: &str| extent.and_then(|e| e.attribute(k)).and_then(|v| v.parse::<i64>().ok()).unwrap_or(0);
        let (width, height) = (emu(ext("cx")), emu(ext("cy")));
        let Some(data) = holder.descendants().find(|n| n.has_tag_name((A, "graphicData"))) else { return };
        let Some(content) = data.children().find(|n| n.is_element()) else { return };
        let Some(mut shape) = self.graphic(content, width, height) else { return };
        shape.width = width;
        shape.height = height;
        shape.x = 0;
        shape.y = 0;
        if anchor {
            shape.placement = Some(placement_of(holder));
        }
        shape.src = Some(src_of(d));
        let _ = style;
        out.push(Inline::Shape(shape));
    }

    /// pic:pic · wps:wsp · wpg:wgp 하나 (크기는 부르는 쪽이 정한다)
    fn graphic(&mut self, n: Node, width: i32, height: i32) -> Option<Shape> {
        let blank = |kind: ShapeKind| Shape {
            kind,
            width,
            height,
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
        match (n.tag_name().namespace(), n.tag_name().name()) {
            (Some(PIC), "pic") => {
                let blip = n.descendants().find(|c| c.has_tag_name((A, "blip")))?;
                let id = blip.attribute((R, "embed")).or(blip.attribute((R, "link")))?;
                let target = self.rels.get(id)?.target.clone();
                if !self.media.contains_key(&target) {
                    return None;
                }
                self.doc.images.insert(target.clone(), String::new());
                let clip = n.descendants().find(|c| c.has_tag_name((A, "srcRect"))).and_then(|r| {
                    let g = |k: &str| r.attribute(k).and_then(|v| v.parse::<f32>().ok()).unwrap_or(0.0) / 100000.0;
                    let c = Clip { left: g("l"), top: g("t"), right: g("r"), bottom: g("b") };
                    (c.left + c.top + c.right + c.bottom > 0.0).then_some(c)
                });
                let mut s = blank(ShapeKind::Picture { image: target, clip, effect: None });
                s.line = n.descendants().find(|c| c.has_tag_name((A, "ln"))).and_then(|l| line_of(l, &self.theme));
                s.rotation = rotation_of(n);
                Some(s)
            }
            (Some(WPS), "wsp") => {
                let sppr = n.children().find(|c| c.has_tag_name((WPS, "spPr")));
                let geom = sppr.and_then(|p| p.descendants().find(|c| c.has_tag_name((A, "prstGeom")))).and_then(|g| g.attribute("prst")).unwrap_or("rect");
                let flip_v = sppr.and_then(|p| p.descendants().find(|c| c.has_tag_name((A, "xfrm")))).is_some_and(|x| x.attribute("flipV") == Some("1"));
                let mut s = blank(geom_kind(geom, flip_v));
                let style = n.children().find(|c| c.has_tag_name((WPS, "style")));
                self.shape_paint(&mut s, sppr, style);
                if let Some(content) = n.descendants().find(|c| c.has_tag_name((W, "txbxContent"))) {
                    let body = n.children().find(|c| c.has_tag_name((WPS, "bodyPr")));
                    let inset = |k: &str, d: i64| body.and_then(|b| b.attribute(k)).and_then(|v| v.parse::<i64>().ok()).unwrap_or(d);
                    let blocks: Vec<Node> = content.children().filter(|c| c.is_element()).collect();
                    let paragraphs = self.block_list(&blocks, &Context::default());
                    s.text = Some(TextBox {
                        list: blocks_src(&block_nodes(&blocks)),
                        paragraphs,
                        padding: [emu(inset("tIns", 45720)), emu(inset("rIns", 91440)), emu(inset("bIns", 45720)), emu(inset("lIns", 91440))],
                        v_align: match body.and_then(|b| b.attribute("anchor")) {
                            Some("ctr") => VAlign::Middle,
                            Some("b") => VAlign::Bottom,
                            _ => VAlign::Top,
                        },
                    });
                }
                s.rotation = rotation_of(n);
                Some(s)
            }
            (Some(CHART_NS), "chart") => {
                let id = n.attribute((R, "id"))?;
                let path = self.rels.get(id)?.target.clone();
                let xml = self.xml_parts.get(&path)?.clone();
                let theme = &self.theme;
                let svg = chart::to_svg(&xml, (width as f64 / 75.0).max(40.0), (height as f64 / 75.0).max(30.0), &|holder| theme.color(holder).map(|(c, _)| c))?;
                let key = format!("chart:{path}");
                self.generated.insert(key.clone(), format!("data:image/svg+xml;base64,{}", base64::engine::general_purpose::STANDARD.encode(svg)));
                self.doc.images.insert(key.clone(), String::new());
                Some(blank(ShapeKind::Picture { image: key, clip: None, effect: None }))
            }
            (Some(DGM), "relIds") => {
                // SmartArt: Word가 함께 저장한 그림(drawing 부분)을 묶음 도형으로
                let dm = n.attribute((R, "dm"))?;
                let data_path = self.rels.get(dm)?.target.clone();
                let data = self.xml_parts.get(&data_path)?.clone();
                let data_doc = Document::parse(&data).ok()?;
                let rel_id = data_doc.descendants().find(|c| c.tag_name().name() == "dataModelExt").and_then(|e| e.attribute("relId"))?.to_string();
                let drawing_path = self.rels.get(&rel_id)?.target.clone();
                let drawing = self.xml_parts.get(&drawing_path)?.clone();
                let ddoc = Document::parse(&drawing).ok()?;
                let tree = ddoc.descendants().find(|c| c.tag_name().name() == "spTree")?;
                let mut children = Vec::new();
                for sp in tree.descendants().filter(|c| c.tag_name().name() == "sp" && c.tag_name().namespace() == Some(DSP)) {
                    if let Some(child) = self.diagram_shape(sp) {
                        children.push(child);
                    }
                }
                Some(blank(ShapeKind::Group { children }))
            }
            (Some(WPG), "wgp") | (Some(WPG), "grpSp") => {
                let grp = n.children().find(|c| c.has_tag_name((WPG, "grpSpPr")));
                let xfrm = grp.and_then(|g| g.children().find(|c| c.has_tag_name((A, "xfrm"))));
                let pair = |name: &str, a: &str, b: &str| -> (f64, f64) {
                    let e = xfrm.and_then(|x| x.children().find(|c| c.has_tag_name((A, name))));
                    let g = |k: &str| e.and_then(|e| e.attribute(k)).and_then(|v| v.parse::<f64>().ok()).unwrap_or(0.0);
                    (g(a), g(b))
                };
                let (cox, coy) = pair("chOff", "x", "y");
                let (cw, ch) = pair("chExt", "cx", "cy");
                let (sx, sy) = (if cw > 0.0 { width as f64 / cw } else { 1.0 / 127.0 }, if ch > 0.0 { height as f64 / ch } else { 1.0 / 127.0 });
                let mut children = Vec::new();
                for c in n.children().filter(|c| c.is_element() && !c.has_tag_name((WPG, "grpSpPr")) && !c.has_tag_name((WPG, "cNvGrpSpPr"))) {
                    // 자식 위치 · 크기는 묶음 좌표(chOff · chExt) 기준
                    let cx = c.descendants().find(|d| d.has_tag_name((A, "xfrm")));
                    let get = |name: &str, k: &str| cx.and_then(|x| x.children().find(|d| d.has_tag_name((A, name)))).and_then(|e| e.attribute(k)).and_then(|v| v.parse::<f64>().ok()).unwrap_or(0.0);
                    let (w, h) = ((get("ext", "cx") * sx) as i32, (get("ext", "cy") * sy) as i32);
                    if let Some(mut child) = self.graphic(c, w, h) {
                        child.x = ((get("off", "x") - cox) * sx) as i32;
                        child.y = ((get("off", "y") - coy) * sy) as i32;
                        child.width = w;
                        child.height = h;
                        children.push(child);
                    }
                }
                Some(blank(ShapeKind::Group { children }))
            }
            _ => None,
        }
    }

    /// 도형 채우기 · 선: 직접 지정(spPr) → 없으면 스타일 참조(fillRef · lnRef)의 테마 색
    fn shape_paint(&self, s: &mut Shape, sppr: Option<Node>, style: Option<Node>) {
        let theme = &self.theme;
        if let Some(p) = sppr {
            s.fill = fill_of(p, theme);
            s.line = p.children().find(|c| c.has_tag_name((A, "ln"))).and_then(|l| line_of(l, theme));
        }
        let no_fill = sppr.is_some_and(|p| p.children().any(|c| c.has_tag_name((A, "noFill"))));
        let ln_node = sppr.and_then(|p| p.children().find(|c| c.has_tag_name((A, "ln"))));
        let no_line = ln_node.is_some_and(|l| l.children().any(|c| c.has_tag_name((A, "noFill"))));
        if let Some(st) = style {
            let reference = |name: &str| st.children().find(|c| c.has_tag_name((A, name))).filter(|r| r.attribute("idx").is_some_and(|i| i != "0"));
            if s.fill.is_none() && !no_fill && !matches!(s.kind, ShapeKind::Line { .. }) {
                if let Some((color, opacity)) = reference("fillRef").and_then(|r| theme.color(r)) {
                    s.fill = Some(ShapeFill::Color { color, opacity });
                }
            }
            if s.line.is_none() && !no_line {
                if let Some((color, _)) = reference("lnRef").and_then(|r| theme.color(r)) {
                    let width = ln_node.and_then(|l| l.attribute("w")).and_then(|v| v.parse::<i64>().ok()).map(emu).unwrap_or(75);
                    s.line = Some(ShapeLine { color, width, style: BorderStyle::Solid, head: None, tail: None });
                }
            }
        }
    }

    /// SmartArt 그림 부분의 도형 하나 (dsp:sp): 위치 · 크기 · 모양 · 칠 · 글
    fn diagram_shape(&mut self, sp: Node) -> Option<Shape> {
        let sppr = sp.children().find(|c| c.tag_name().name() == "spPr");
        let xfrm = sppr.and_then(|p| p.children().find(|c| c.has_tag_name((A, "xfrm"))));
        let get = |name: &str, k: &str| xfrm.and_then(|x| x.children().find(|d| d.has_tag_name((A, name)))).and_then(|e| e.attribute(k)).and_then(|v| v.parse::<i64>().ok()).unwrap_or(0);
        let (w, h) = (emu(get("ext", "cx")), emu(get("ext", "cy")));
        if w <= 0 || h <= 0 {
            return None;
        }
        let geom = sppr.and_then(|p| p.descendants().find(|c| c.has_tag_name((A, "prstGeom")))).and_then(|g| g.attribute("prst")).unwrap_or("rect");
        let flip_v = xfrm.is_some_and(|x| x.attribute("flipV") == Some("1"));
        let mut s = Shape {
            kind: geom_kind(geom, flip_v),
            width: w,
            height: h,
            x: emu(get("off", "x")),
            y: emu(get("off", "y")),
            placement: None,
            line: None,
            fill: None,
            shadow: None,
            text: None,
            rotation: xfrm.and_then(|x| x.attribute("rot")).and_then(|v| v.parse::<f32>().ok()).map(|v| v / 60000.0).unwrap_or(0.0),
            caption: None,
            src: None,
        };
        let style = sp.children().find(|c| c.tag_name().name() == "style");
        self.shape_paint(&mut s, sppr, style);
        // 글: 글자 색은 직접 지정 → 없으면 스타일 fontRef 색
        let body = sp.children().find(|c| c.tag_name().name() == "txBody");
        if let Some(body) = body {
            let font_color = style
                .and_then(|st| st.children().find(|c| c.has_tag_name((A, "fontRef"))))
                .and_then(|f| self.theme.color(f))
                .map(|(c, _)| c);
            let mut paragraphs = Vec::new();
            for ap in body.children().filter(|c| c.has_tag_name((A, "p"))) {
                let align = ap.children().find(|c| c.has_tag_name((A, "pPr"))).and_then(|pp| pp.attribute("algn")).unwrap_or("l");
                let mut pprops = ParaProps { align: Some(match align { "ctr" => "center", "r" => "right", "just" => "both", _ => "left" }.to_string()), line: Some(216), line_rule: Some("auto".into()), ..Default::default() };
                pprops.before = Some(0);
                pprops.after = Some(0);
                let pstyle = self.para_style_id(format!("dgm|{align}"), &pprops, None);
                let mut inlines = Vec::new();
                let mut first_style = None;
                for r in ap.children().filter(|c| c.has_tag_name((A, "r")) || c.has_tag_name((A, "br"))) {
                    if r.has_tag_name((A, "br")) {
                        inlines.push(Inline::LineBreak);
                        continue;
                    }
                    let rpr = r.children().find(|c| c.has_tag_name((A, "rPr")));
                    let text: String = r.children().filter(|c| c.has_tag_name((A, "t"))).filter_map(|t| t.text()).collect();
                    let size = rpr.and_then(|p| p.attribute("sz")).and_then(|v| v.parse::<i32>().ok()).unwrap_or(1800);
                    let color = rpr
                        .and_then(|p| p.children().find(|c| c.has_tag_name((A, "solidFill"))))
                        .and_then(|f| self.theme.color(f))
                        .map(|(c, _)| c)
                        .or_else(|| font_color.clone())
                        .unwrap_or_else(|| "#000000".into());
                    let bold = rpr.and_then(|p| p.attribute("b")) == Some("1");
                    let props = RunProps {
                        size: Some(size / 50),
                        bold: Some(bold),
                        color: Some(color.clone()),
                        latin_theme: Some("minorHAnsi".into()),
                        east_theme: Some("minorEastAsia".into()),
                        ..Default::default()
                    };
                    let st = self.char_style_id(format!("dgm|{size}|{color}|{bold}"), &props, None);
                    first_style.get_or_insert(st);
                    push_text(&mut inlines, st, &text, None, None);
                }
                let mark = first_style.unwrap_or_else(|| self.default_char_style());
                paragraphs.push(Paragraph::new(pstyle, mark, false, inlines));
            }
            if paragraphs.iter().any(|p| !p.inlines.is_empty()) {
                let bp = body.children().find(|c| c.has_tag_name((A, "bodyPr")));
                let inset = |k: &str, d: i64| bp.and_then(|b| b.attribute(k)).and_then(|v| v.parse::<i64>().ok()).unwrap_or(d);
                s.text = Some(TextBox {
                    // 원본 위치가 없는 글상자는 고칠 수 없다 (SmartArt 글은 데이터 부분에서 다시 만들어진다)
                    list: None,
                    paragraphs,
                    padding: [emu(inset("tIns", 45720)), emu(inset("rIns", 91440)), emu(inset("bIns", 45720)), emu(inset("lIns", 91440))],
                    v_align: match bp.and_then(|b| b.attribute("anchor")) {
                        Some("ctr") => VAlign::Middle,
                        Some("b") => VAlign::Bottom,
                        _ => VAlign::Top,
                    },
                });
            }
        }
        Some(s)
    }

    // ───── 옛 도형 (VML) ─────

    fn vml(&mut self, n: Node, style: u32, out: &mut Vec<Inline>) {
        let _ = style;
        let Some(shape) = n.descendants().find(|c| c.tag_name().namespace() == Some(V) && matches!(c.tag_name().name(), "shape" | "rect" | "roundrect" | "oval" | "image")) else { return };
        let css = shape.attribute("style").unwrap_or("");
        let dim = |name: &str| -> i32 {
            css.split(';')
                .filter_map(|kv| kv.split_once(':'))
                .find(|(k, _)| k.trim() == name)
                .map(|(_, v)| css_length(v.trim()))
                .unwrap_or(0)
        };
        let (width, height) = (dim("width"), dim("height"));
        let base = |kind: ShapeKind| Shape {
            kind,
            width,
            height,
            x: 0,
            y: 0,
            placement: None,
            line: None,
            fill: None,
            shadow: None,
            text: None,
            rotation: 0.0,
            caption: None,
            src: Some(src_of(n)),
        };
        if let Some(img) = shape.children().find(|c| c.has_tag_name((V, "imagedata"))) {
            let Some(target) = img.attribute((R, "id")).and_then(|id| self.rels.get(id)).map(|r| r.target.clone()) else { return };
            if !self.media.contains_key(&target) || width == 0 || height == 0 {
                return;
            }
            self.doc.images.insert(target.clone(), String::new());
            out.push(Inline::Shape(base(ShapeKind::Picture { image: target, clip: None, effect: None })));
            return;
        }
        if let Some(content) = shape.descendants().find(|c| c.has_tag_name((W, "txbxContent"))) {
            let blocks: Vec<Node> = content.children().filter(|c| c.is_element()).collect();
            let paragraphs = self.block_list(&blocks, &Context::default());
            let mut s = base(if shape.tag_name().name() == "oval" { ShapeKind::Ellipse } else { ShapeKind::Rect { radius: 0.0 } });
            s.line = (shape.attribute("stroked") != Some("f")).then(|| ShapeLine { color: "#000000".into(), width: 75, style: BorderStyle::Solid, head: None, tail: None });
            s.text = Some(TextBox { list: blocks_src(&block_nodes(&blocks)), paragraphs, padding: [360, 720, 360, 720], v_align: VAlign::Top });
            if width > 0 && height > 0 {
                out.push(Inline::Shape(s));
            }
        }
    }

    // ───── 표 ─────

    fn table(&mut self, tbl: Node, outer: &Context) -> Table {
        let tblpr = wchild(tbl, "tblPr");
        let style_id = tblpr.and_then(|p| wchild(p, "tblStyle")).and_then(wval).map(String::from);
        let (mut props, cond, style_rpr, style_ppr) = self.styles.table_def(style_id.as_deref());
        props.merge(&TableProps::parse(tblpr, None));
        let look = tblpr.and_then(|p| wchild(p, "tblLook"));
        let flag = |name: &str, bit: u32| -> bool {
            look.is_some_and(|l| match wattr(l, name) {
                Some(v) => v == "1" || v == "true",
                None => wattr(l, "val").and_then(|v| u32::from_str_radix(v, 16).ok()).is_some_and(|v| v & bit != 0),
            })
        };
        let (first_row, last_row, first_col, last_col) = (flag("firstRow", 0x20), flag("lastRow", 0x40), flag("firstColumn", 0x80), flag("lastColumn", 0x100));
        let (no_hband, no_vband) = (flag("noHBand", 0x200), flag("noVBand", 0x400));

        let grid: Vec<i32> = wchild(tbl, "tblGrid")
            .map(|g| g.children().filter(|c| c.has_tag_name((W, "gridCol"))).map(|c| tw(wint(c, "w").unwrap_or(0))).collect())
            .unwrap_or_default();

        // 행 · 칸 모으기 (가로 병합 gridSpan, 세로 병합 vMerge)
        struct RawCell<'a, 'i> {
            node: Node<'a, 'i>,
            col: usize,
            span: usize,
            props: TableCellProps,
        }
        let rows_nodes: Vec<Node> = tbl.children().filter(|c| c.has_tag_name((W, "tr"))).collect();
        let mut raw: Vec<Vec<RawCell>> = Vec::new();
        let mut row_heights = Vec::new();
        let mut header_rows = 0;
        let mut header_done = false;
        for tr in &rows_nodes {
            let trpr = wchild(*tr, "trPr");
            let before = trpr.and_then(|p| wchild(p, "gridBefore")).and_then(|g| wint(g, "val")).unwrap_or(0).max(0) as usize;
            row_heights.push(trpr.and_then(|p| wchild(p, "trHeight")).and_then(|h| wint(h, "val")).map(tw).unwrap_or(0));
            let is_header = trpr.and_then(|p| wchild(p, "tblHeader")).is_some_and(on_off);
            if is_header && !header_done {
                header_rows += 1;
            } else {
                header_done = true;
            }
            let mut col = before;
            let mut cells = Vec::new();
            for tc in tr.children().filter(|c| c.has_tag_name((W, "tc")) || c.has_tag_name((W, "sdt"))) {
                let tc = if tc.has_tag_name((W, "sdt")) {
                    match wchild(tc, "sdtContent").and_then(|c| wchild(c, "tc")) {
                        Some(t) => t,
                        None => continue,
                    }
                } else {
                    tc
                };
                let p = TableCellProps::parse(wchild(tc, "tcPr"));
                let span = p.span.unwrap_or(1) as usize;
                cells.push(RawCell { node: tc, col, span, props: p });
                col += span;
            }
            raw.push(cells);
        }
        let ncols = grid.len().max(raw.iter().map(|r| r.last().map(|c| c.col + c.span).unwrap_or(0)).max().unwrap_or(0)).max(1);
        let mut col_widths = grid.clone();
        while col_widths.len() < ncols {
            col_widths.push(tw(1000));
        }
        let nrows = raw.len();

        let mut rows: Vec<Vec<Cell>> = Vec::new();
        for (r, cells) in raw.iter().enumerate() {
            let mut out_row = Vec::new();
            for (k, c) in cells.iter().enumerate() {
                if c.props.vmerge.as_deref() == Some("continue") {
                    continue;
                }
                // 세로 병합: 아래 행들에서 같은 열에 continue가 이어지는 만큼
                let mut row_span = 1;
                if c.props.vmerge.as_deref() == Some("restart") {
                    for below in raw.iter().skip(r + 1) {
                        if below.iter().any(|b| b.col == c.col && b.props.vmerge.as_deref() == Some("continue")) {
                            row_span += 1;
                        } else {
                            break;
                        }
                    }
                }
                // 조건부 서식: 첫 행 · 마지막 행 · 첫 열 · 마지막 열 · 띠
                let mut cell_props = props.cell.clone();
                let mut cond_rpr = style_rpr.clone();
                let mut apply = |name: &str| {
                    if let Some((rp, cp)) = cond.get(name) {
                        cell_props.merge(cp);
                        cond_rpr.merge(rp);
                    }
                };
                let body_r = if first_row { r.saturating_sub(header_rows.max(1)) } else { r };
                if !no_hband && !(first_row && r == 0) {
                    apply(if body_r % 2 == 0 { "band1Horz" } else { "band2Horz" });
                }
                if !no_vband {
                    apply(if c.col % 2 == 0 { "band1Vert" } else { "band2Vert" });
                }
                if first_col && c.col == 0 {
                    apply("firstCol");
                }
                if last_col && c.col + c.span == ncols {
                    apply("lastCol");
                }
                if last_row && r + row_span == nrows {
                    apply("lastRow");
                }
                if first_row && r == 0 {
                    apply("firstRow");
                }
                if first_row && r == 0 && first_col && c.col == 0 {
                    apply("nwCell");
                }
                if first_row && r == 0 && last_col && c.col + c.span == ncols {
                    apply("neCell");
                }
                cell_props.merge(&c.props);

                // 칸 테두리: 표 바깥 · 안쪽 테두리 → 칸 테두리
                let t = &props.edges;
                let edge = |i: usize| t[i].clone().flatten();
                let mut borders = [
                    if r == 0 { edge(0) } else { edge(4) },
                    if c.col == 0 { edge(1) } else { edge(5) },
                    if r + row_span >= nrows { edge(2) } else { edge(4) },
                    if c.col + c.span >= ncols { edge(3) } else { edge(5) },
                ];
                for (i, b) in cell_props.edges.iter().take(4).enumerate() {
                    if let Some(b) = b {
                        borders[i] = b.clone();
                    }
                }
                let fill = BorderFill {
                    top: borders[0].clone(),
                    left: borders[1].clone(),
                    bottom: borders[2].clone(),
                    right: borders[3].clone(),
                    background: cell_props.shade.clone().flatten(),
                    slash: cell_props.diag_up.clone().flatten(),
                    back_slash: cell_props.diag_down.clone().flatten(),
                    src: None,
                };
                let border_fill = self.fill_id(fill);
                let m = |i: usize, d: i32| tw(cell_props.margins[i].or(props.margins[i]).unwrap_or(d));
                let padding = [m(0, 0), m(1, 108), m(2, 0), m(3, 108)];
                let width: i32 = (c.col..(c.col + c.span).min(ncols)).map(|i| col_widths[i]).sum();
                let height: i32 = (r..(r + row_span).min(nrows)).map(|i| row_heights[i]).sum();

                // 칸 안 블록: 표 스타일 · 조건부 서식 글자 모양을 바탕으로
                let ctx = Context {
                    key: format!("{}|t:{}:{}:{}", outer.key, style_id.as_deref().unwrap_or(""), r, c.col),
                    rpr: {
                        let mut x = outer.rpr.clone();
                        x.merge(&cond_rpr);
                        x
                    },
                    ppr: {
                        let mut x = outer.ppr.clone();
                        x.merge(&style_ppr);
                        x
                    },
                };
                let blocks: Vec<Node> = c.node.children().filter(|n| n.is_element() && !n.has_tag_name((W, "tcPr"))).collect();
                let mut paragraphs = self.block_list(&blocks, &ctx);
                if paragraphs.is_empty() {
                    paragraphs.push(Paragraph::new(self.default_para_style(), self.default_char_style(), false, vec![]));
                }
                let _ = k;
                out_row.push(Cell {
                    col_span: c.span as u32,
                    row_span: row_span as u32,
                    width,
                    height,
                    border_fill: Some(border_fill),
                    v_align: match cell_props.valign.as_deref() {
                        Some("center") => VAlign::Middle,
                        Some("bottom") => VAlign::Bottom,
                        _ => VAlign::Top,
                    },
                    padding,
                    paragraphs,
                    list: blocks_src(&block_nodes(&blocks)),
                    dirty: false,
                    props: wchild(c.node, "tcPr").map(src_of),
                    row_props: wchild(rows_nodes[r], "trPr").map(src_of),
                });
            }
            rows.push(out_row);
        }
        Table {
            width: col_widths.iter().sum(),
            col_widths,
            border_fill: None,
            rows,
            repeat_rows: header_rows,
            caption: None,
            src: Some(src_of(tbl)),
            dirty: false,
        }
    }

    // ───── 모양 번호 ─────

    fn fill_id(&mut self, fill: BorderFill) -> u32 {
        let key = serde_json::to_string(&fill).unwrap_or_default();
        if let Some(&id) = self.fill_keys.get(&key) {
            return id;
        }
        let id = self.doc.border_fills.len() as u32 + 1;
        self.doc.border_fills.insert(id, fill);
        self.fill_keys.insert(key, id);
        id
    }

    fn page_border(&mut self, b: Node) -> Option<PageBorder> {
        let side = |name: &str| wchild(b, name).and_then(|n| border_of(n).map(|bd| (bd, wint(n, "space").unwrap_or(0))));
        let (top, left, bottom, right) = (side("top"), side("left"), side("bottom"), side("right"));
        if top.is_none() && left.is_none() && bottom.is_none() && right.is_none() {
            return None;
        }
        let from_paper = wattr(b, "offsetFrom") == Some("page");
        let space = |s: &Option<(Border, i32)>| s.as_ref().map(|x| x.1 * 100).unwrap_or(0);
        let offset = [space(&left), space(&right), space(&top), space(&bottom)];
        let fill = BorderFill {
            top: top.map(|x| x.0),
            left: left.map(|x| x.0),
            bottom: bottom.map(|x| x.0),
            right: right.map(|x| x.0),
            background: None,
            slash: None,
            back_slash: None,
            src: None,
        };
        let border_fill = self.fill_id(fill);
        Some(PageBorder {
            apply: PageApply::Both,
            border_fill,
            from_paper,
            header_inside: true,
            footer_inside: true,
            fill_area: FillArea::Border,
            offset,
        })
    }

    fn char_style_id(&mut self, key: String, p: &RunProps, src: Option<Src>) -> u32 {
        self.char_style_marked(key, p, src, None, false)
    }

    /// revision: 변경 내용 추적으로 넣은 글, comment: 메모 범위 안 글 (보기 전용 표시)
    fn char_style_marked(&mut self, key: String, p: &RunProps, src: Option<Src>, revision: Option<&Revision>, comment: bool) -> u32 {
        let key = match (revision, comment) {
            (None, false) => key,
            _ => format!("{key}|rev:{}|{}", revision.map(|r| r.author.as_str()).unwrap_or(""), comment),
        };
        if let Some(&id) = self.char_keys.get(&key) {
            return id;
        }
        let latin = p.latin_theme.as_deref().and_then(|t| self.theme.font(t)).map(String::from).or_else(|| p.latin.clone());
        let east = p.east_theme.as_deref().and_then(|t| self.theme.font(t)).map(String::from).or_else(|| p.east.clone());
        let mut fonts: Vec<String> = Vec::new();
        for f in [latin, east].into_iter().flatten() {
            if !f.is_empty() && !fonts.contains(&f) {
                fonts.push(f);
            }
        }
        let size = p.size.unwrap_or(20) as f32 / 2.0;
        let serif = fonts.last().is_some_and(|f| looks_serif(f));
        let style = CharStyle {
            size,
            color: p.color.clone().unwrap_or_else(|| "#000000".into()),
            shade: p.shade.clone().flatten(),
            bold: p.bold.unwrap_or(false),
            italic: p.italic.unwrap_or(false),
            underline: p.underline.unwrap_or(false),
            strike: p.strike.unwrap_or(false),
            superscript: p.vert.as_deref() == Some("superscript"),
            subscript: p.vert.as_deref() == Some("subscript"),
            letter_spacing: p.spacing.map(|t| ((t as f32 / 20.0) / size.max(1.0) * 100.0).round() as i32).unwrap_or(0),
            ratio: p.scale.filter(|v| *v > 0).unwrap_or(100),
            text_shadow: p.shadow.unwrap_or(false).then(|| TextShadow { color: "#808080".into(), x: 8, y: 8 }),
            outline: p.outline.unwrap_or(false),
            emboss: p.emboss.unwrap_or(false),
            engrave: p.imprint.unwrap_or(false),
            caps: p.caps.unwrap_or(false),
            small_caps: p.small_caps.unwrap_or(false),
            underline_style: p.u_style.clone().flatten(),
            underline_color: p.u_color.clone().flatten(),
            emphasis: p.em.clone().flatten(),
            revision: revision.cloned(),
            comment,
            fonts,
            serif,
            src,
            base: None,
        };
        let id = self.doc.char_styles.len() as u32;
        self.doc.char_styles.insert(id, style);
        self.char_keys.insert(key, id);
        id
    }

    fn para_style_id(&mut self, key: String, p: &ParaProps, src: Option<Src>) -> u32 {
        if let Some(&id) = self.para_keys.get(&key) {
            return id;
        }
        let align = match p.align.as_deref() {
            Some("center") => Align::Center,
            Some("right" | "end") => Align::Right,
            Some("both") => Align::Justify,
            Some("distribute" | "thaiDistribute" | "lowKashida" | "mediumKashida" | "highKashida") => Align::Distribute,
            _ => Align::Left,
        };
        let left = p.left.unwrap_or(0);
        let indent = match (p.first_line, p.hanging) {
            (_, Some(h)) if h > 0 => -h,
            (Some(f), _) => f,
            _ => 0,
        };
        let auto_space = |auto: Option<bool>, v: Option<i32>| if auto == Some(true) { Some(280) } else { v };
        let line_spacing = match (p.line, p.line_rule.as_deref()) {
            (Some(l), Some("exact")) => LineSpacing::Fixed(tw(l.abs())),
            (Some(l), Some("atLeast")) => LineSpacing::AtLeast(tw(l.abs())),
            (Some(l), _) => {
                // 문서 격자가 있으면 줄이 격자 칸에 맞춰진다
                match self.grid.filter(|_| p.snap != Some(false)) {
                    Some(pitch) => LineSpacing::AtLeast(tw(pitch * l / 240)),
                    None => LineSpacing::Multiple(l * 100 / 240),
                }
            }
            (None, _) => match self.grid.filter(|_| p.snap != Some(false)) {
                Some(pitch) => LineSpacing::AtLeast(tw(pitch)),
                None => LineSpacing::Multiple(100),
            },
        };
        let (border_fill, border_offset) = match (&p.borders, &p.shade) {
            (None, None | Some(None)) => (None, [0; 4]),
            (b, shade) => {
                let b = b.clone().unwrap_or_default();
                let fill = BorderFill {
                    top: b.top.as_ref().map(|x| x.0.clone()),
                    bottom: b.bottom.as_ref().map(|x| x.0.clone()),
                    left: b.left.as_ref().map(|x| x.0.clone()),
                    right: b.right.as_ref().map(|x| x.0.clone()),
                    background: shade.clone().flatten(),
                    slash: None,
                    back_slash: None,
                    src: None,
                };
                let sp = |s: &Option<(Border, i32)>| s.as_ref().map(|x| x.1 * 100).unwrap_or(0);
                (Some(self.fill_id(fill)), [sp(&b.top), sp(&b.right), sp(&b.bottom), sp(&b.left)])
            }
        };
        // Word 탭 위치는 왼쪽 여백 기준, 공통 모델은 문단 왼쪽 여백 기준
        let mut tabs: Vec<TabStop> = p
            .tabs
            .iter()
            .filter(|(kind, _, _)| kind != "clear" && kind != "bar")
            .map(|(kind, pos, leader)| TabStop {
                pos: tw(*pos - left),
                kind: match kind.as_str() {
                    "right" | "end" => TabKind::Right,
                    "center" => TabKind::Center,
                    "decimal" => TabKind::Decimal,
                    _ => TabKind::Left,
                },
                leader: match leader.as_deref() {
                    Some("dot" | "middleDot") => Some(BorderStyle::Dotted),
                    Some("hyphen") => Some(BorderStyle::Dashed),
                    Some("underscore" | "heavy") => Some(BorderStyle::Solid),
                    _ => None,
                },
            })
            .filter(|t| t.pos > 0)
            .collect();
        tabs.sort_by_key(|t| t.pos);
        let style = ParaStyle {
            align,
            indent: tw(indent),
            left: tw(left).max(0),
            right: tw(p.right.unwrap_or(0)).max(0),
            before: tw(auto_space(p.before_auto, p.before).unwrap_or(0)),
            after: tw(auto_space(p.after_auto, p.after).unwrap_or(0)),
            line_spacing,
            page_break_before: p.page_break_before.unwrap_or(false),
            bullet: None,
            list: p.num.as_ref().filter(|(id, _)| id != "0").map(|(id, level)| ListRef { id: id.clone(), level: *level }),
            border_fill,
            border_offset,
            border_connect: true,
            tabs,
            auto_tab_right: false,
            src,
            base: None,
        };
        let id = self.doc.para_styles.len() as u32;
        self.doc.para_styles.insert(id, style);
        self.para_keys.insert(key, id);
        id
    }
}

#[derive(Clone)]
struct RunCtx {
    /// 문단까지 합친 글자 모양 (글자 묶음 서식을 이 위에 얹는다)
    base: RunProps,
    /// 모양 번호를 나누는 열쇠 (표 자리 · 문단 스타일)
    key: String,
    link: Option<String>,
    /// 변경 내용 추적으로 넣은 글 (w:ins 안)
    revision: Option<Revision>,
}

fn unreachable_style() -> ParaStyle {
    ParaStyle {
        align: Align::Left,
        indent: 0,
        left: 0,
        right: 0,
        before: 0,
        after: 0,
        line_spacing: LineSpacing::Multiple(100),
        page_break_before: false,
        bullet: None,
        list: None,
        border_fill: None,
        border_offset: [0; 4],
        border_connect: false,
        tabs: vec![],
        auto_tab_right: false,
        src: None,
        base: None,
    }
}

fn total_pages(style: u32) -> Inline {
    Inline::AutoNumber { src: None, style, kind: AutoNumberKind::TotalPages, format: NumberFormat::Digit, number: 0, prefix: String::new(), suffix: String::new() }
}

/// 구역의 쪽 번호 모양(w:pgNumType w:fmt)을 그 구역 쪽 번호 필드에 준다
fn set_page_format(paragraphs: &mut [Paragraph], format: NumberFormat) {
    for p in paragraphs {
        for inline in &mut p.inlines {
            match inline {
                Inline::AutoNumber { kind: AutoNumberKind::Page, format: f, .. } => *f = format,
                Inline::Table(t) => {
                    for cell in t.rows.iter_mut().flatten() {
                        set_page_format(&mut cell.paragraphs, format);
                    }
                }
                Inline::Shape(s) => {
                    if let Some(text) = &mut s.text {
                        set_page_format(&mut text.paragraphs, format);
                    }
                }
                _ => {}
            }
        }
    }
}

fn page_number(style: u32) -> Inline {
    Inline::AutoNumber { src: None, style, kind: AutoNumberKind::Page, format: NumberFormat::Digit, number: 0, prefix: String::new(), suffix: String::new() }
}

fn set_src(inline: Option<&mut Inline>, src: Src) {
    match inline {
        Some(Inline::Shape(s)) => s.src = Some(src),
        Some(Inline::Hidden { src: s, .. }) => *s = src,
        _ => {}
    }
}

fn push_text(out: &mut Vec<Inline>, style: u32, s: &str, link: Option<&str>, mark: Option<&str>) {
    if s.is_empty() {
        return;
    }
    if let Some(Inline::Text { style: last, text, link: last_link, mark: last_mark }) = out.last_mut() {
        if *last == style && last_link.as_deref() == link && last_mark.as_deref() == mark {
            text.push_str(s);
            return;
        }
    }
    out.push(Inline::Text { style, text: s.to_string(), link: link.map(String::from), mark: mark.map(String::from) });
}

/// 요소 XML에서 몇몇 자식 요소를 뺀 글 (모양을 묶는 열쇠)
fn strip_children(n: Node, names: &[&str]) -> String {
    let text = n.document().input_text();
    let mut out = String::new();
    let mut at = n.range().start;
    for c in n.children().filter(|c| c.is_element() && c.tag_name().namespace() == Some(W) && names.contains(&c.tag_name().name())) {
        out.push_str(&text[at..c.range().start]);
        at = c.range().end;
    }
    out.push_str(&text[at..n.range().end]);
    out
}

/// "12pt" · "1.5in" · "20mm" → HWPUNIT
fn css_length(v: &str) -> i32 {
    let num: String = v.chars().take_while(|c| c.is_ascii_digit() || *c == '.' || *c == '-').collect();
    let n: f64 = num.parse().unwrap_or(0.0);
    let unit = &v[num.len()..];
    (match unit {
        "pt" => n * 100.0,
        "in" => n * 7200.0,
        "cm" => n * 7200.0 / 2.54,
        "mm" => n * 720.0 / 2.54,
        "px" => n * 75.0,
        _ => n / 127.0,
    }) as i32
}

fn rotation_of(n: Node) -> f32 {
    n.descendants()
        .find(|c| c.has_tag_name((A, "xfrm")))
        .and_then(|x| x.attribute("rot"))
        .and_then(|v| v.parse::<f32>().ok())
        .map(|v| v / 60000.0)
        .unwrap_or(0.0)
}

/// 테마가 없을 때 Office 기본 색 구성표
pub(super) fn default_scheme(name: &str) -> &'static str {
    match name {
        "dk1" => "#000000",
        "lt1" => "#FFFFFF",
        "dk2" => "#44546A",
        "lt2" => "#E7E6E6",
        "accent1" => "#4472C4",
        "accent2" => "#ED7D31",
        "accent3" => "#A5A5A5",
        "accent4" => "#FFC000",
        "accent5" => "#5B9BD5",
        "accent6" => "#70AD47",
        "hlink" => "#0563C1",
        "folHlink" => "#954F72",
        _ => "#000000",
    }
}

pub(super) fn rgb(hex: &str) -> (f64, f64, f64) {
    let v = u32::from_str_radix(hex.trim_start_matches('#'), 16).unwrap_or(0);
    (((v >> 16) & 255) as f64 / 255.0, ((v >> 8) & 255) as f64 / 255.0, (v & 255) as f64 / 255.0)
}

pub(super) fn to_hsl(r: f64, g: f64, b: f64) -> (f64, f64, f64) {
    let (max, min) = (r.max(g).max(b), r.min(g).min(b));
    let l = (max + min) / 2.0;
    if (max - min).abs() < 1e-9 {
        return (0.0, 0.0, l);
    }
    let d = max - min;
    let s = if l > 0.5 { d / (2.0 - max - min) } else { d / (max + min) };
    let h = if max == r {
        (g - b) / d + if g < b { 6.0 } else { 0.0 }
    } else if max == g {
        (b - r) / d + 2.0
    } else {
        (r - g) / d + 4.0
    };
    (h / 6.0, s, l)
}

pub(super) fn from_hsl(h: f64, s: f64, l: f64) -> (f64, f64, f64) {
    if s == 0.0 {
        return (l, l, l);
    }
    let q = if l < 0.5 { l * (1.0 + s) } else { l + s - l * s };
    let p = 2.0 * l - q;
    let f = |mut t: f64| {
        if t < 0.0 {
            t += 1.0;
        }
        if t > 1.0 {
            t -= 1.0;
        }
        if t < 1.0 / 6.0 {
            p + (q - p) * 6.0 * t
        } else if t < 0.5 {
            q
        } else if t < 2.0 / 3.0 {
            p + (q - p) * (2.0 / 3.0 - t) * 6.0
        } else {
            p
        }
    };
    (f(h + 1.0 / 3.0), f(h), f(h - 1.0 / 3.0))
}

/// 미리 정한 도형 모양 → 공통 도형 (모르는 모양은 사각형)
pub(super) fn geom_kind(prst: &str, flip_v: bool) -> ShapeKind {
    let poly = |pts: &[(f32, f32)]| ShapeKind::Polygon { points: pts.iter().map(|&(x, y)| [x, y]).collect(), closed: true };
    match prst {
        "ellipse" | "circle" | "donut" | "blockArc" | "pie" | "chord" | "circularArrow" => ShapeKind::Ellipse,
        "roundRect" | "snipRoundRect" | "round2SameRect" | "flowChartAlternateProcess" => ShapeKind::Rect { radius: 16.0 },
        "line" | "straightConnector1" | "bentConnector2" | "bentConnector3" | "curvedConnector3" => {
            if flip_v {
                ShapeKind::Line { x1: 0.0, y1: 1.0, x2: 1.0, y2: 0.0 }
            } else {
                ShapeKind::Line { x1: 0.0, y1: 0.0, x2: 1.0, y2: 1.0 }
            }
        }
        "rightArrow" => poly(&[(0.0, 0.25), (0.6, 0.25), (0.6, 0.0), (1.0, 0.5), (0.6, 1.0), (0.6, 0.75), (0.0, 0.75)]),
        "leftArrow" => poly(&[(1.0, 0.25), (0.4, 0.25), (0.4, 0.0), (0.0, 0.5), (0.4, 1.0), (0.4, 0.75), (1.0, 0.75)]),
        "upArrow" => poly(&[(0.25, 1.0), (0.25, 0.4), (0.0, 0.4), (0.5, 0.0), (1.0, 0.4), (0.75, 0.4), (0.75, 1.0)]),
        "downArrow" => poly(&[(0.25, 0.0), (0.25, 0.6), (0.0, 0.6), (0.5, 1.0), (1.0, 0.6), (0.75, 0.6), (0.75, 0.0)]),
        "leftRightArrow" => poly(&[(0.0, 0.5), (0.2, 0.0), (0.2, 0.25), (0.8, 0.25), (0.8, 0.0), (1.0, 0.5), (0.8, 1.0), (0.8, 0.75), (0.2, 0.75), (0.2, 1.0)]),
        "chevron" => poly(&[(0.0, 0.0), (0.75, 0.0), (1.0, 0.5), (0.75, 1.0), (0.0, 1.0), (0.25, 0.5)]),
        "homePlate" => poly(&[(0.0, 0.0), (0.8, 0.0), (1.0, 0.5), (0.8, 1.0), (0.0, 1.0)]),
        "triangle" | "flowChartExtract" => poly(&[(0.5, 0.0), (1.0, 1.0), (0.0, 1.0)]),
        "rtTriangle" => poly(&[(0.0, 0.0), (1.0, 1.0), (0.0, 1.0)]),
        "diamond" | "flowChartDecision" => poly(&[(0.5, 0.0), (1.0, 0.5), (0.5, 1.0), (0.0, 0.5)]),
        "pentagon" => poly(&[(0.5, 0.0), (1.0, 0.38), (0.81, 1.0), (0.19, 1.0), (0.0, 0.38)]),
        "hexagon" => poly(&[(0.25, 0.0), (0.75, 0.0), (1.0, 0.5), (0.75, 1.0), (0.25, 1.0), (0.0, 0.5)]),
        "octagon" => poly(&[(0.29, 0.0), (0.71, 0.0), (1.0, 0.29), (1.0, 0.71), (0.71, 1.0), (0.29, 1.0), (0.0, 0.71), (0.0, 0.29)]),
        "parallelogram" | "flowChartInputOutput" => poly(&[(0.25, 0.0), (1.0, 0.0), (0.75, 1.0), (0.0, 1.0)]),
        "trapezoid" => poly(&[(0.25, 0.0), (0.75, 0.0), (1.0, 1.0), (0.0, 1.0)]),
        "star5" => poly(&[(0.5, 0.0), (0.61, 0.35), (0.98, 0.35), (0.68, 0.57), (0.79, 0.91), (0.5, 0.7), (0.21, 0.91), (0.32, 0.57), (0.02, 0.35), (0.39, 0.35)]),
        "plus" | "mathPlus" => poly(&[(0.35, 0.0), (0.65, 0.0), (0.65, 0.35), (1.0, 0.35), (1.0, 0.65), (0.65, 0.65), (0.65, 1.0), (0.35, 1.0), (0.35, 0.65), (0.0, 0.65), (0.0, 0.35), (0.35, 0.35)]),
        _ => ShapeKind::Rect { radius: 0.0 },
    }
}

fn fill_of(sppr: Node, theme: &Theme) -> Option<ShapeFill> {
    if sppr.children().any(|c| c.has_tag_name((A, "noFill"))) {
        return None;
    }
    if let Some(g) = sppr.children().find(|c| c.has_tag_name((A, "gradFill"))) {
        let colors: Vec<String> = g.descendants().filter(|c| c.has_tag_name((A, "gs"))).filter_map(|gs| theme.color(gs)).map(|(c, _)| c).collect();
        let angle = g.descendants().find(|c| c.has_tag_name((A, "lin"))).and_then(|l| l.attribute("ang")).and_then(|v| v.parse::<i64>().ok()).map(|v| (v / 60000) as i32).unwrap_or(90);
        if !colors.is_empty() {
            return Some(ShapeFill::Gradient { colors, angle });
        }
    }
    let solid = sppr.children().find(|c| c.has_tag_name((A, "solidFill")))?;
    let (color, alpha) = theme.color(solid)?;
    Some(ShapeFill::Color { color, opacity: alpha })
}

fn line_of(ln: Node, theme: &Theme) -> Option<ShapeLine> {
    if ln.children().any(|c| c.has_tag_name((A, "noFill"))) {
        return None;
    }
    let color = ln.children().find(|c| c.has_tag_name((A, "solidFill"))).and_then(|f| theme.color(f)).map(|(c, _)| c).unwrap_or_else(|| "#000000".into());
    let width = ln.attribute("w").and_then(|v| v.parse::<i64>().ok()).map(emu).unwrap_or(75);
    let style = match ln.children().find(|c| c.has_tag_name((A, "prstDash"))).and_then(|d| d.attribute("val")) {
        Some("dot" | "sysDot") => BorderStyle::Dotted,
        Some(d) if d.contains("ash") => BorderStyle::Dashed,
        _ => BorderStyle::Solid,
    };
    let arrow = |name: &str| -> Option<Arrow> {
        let e = ln.children().find(|c| c.has_tag_name((A, name)))?;
        let kind = match e.attribute("type")? {
            "triangle" => "arrow",
            "arrow" => "spear",
            "stealth" => "concave",
            "diamond" => "diamond",
            "oval" => "circle",
            _ => return None,
        };
        let size = |k: &str| match e.attribute(k) {
            Some("sm") => 0,
            Some("lg") => 2,
            _ => 1,
        };
        Some(Arrow { kind: kind.into(), filled: true, size: size("w") * 3 + size("len") })
    };
    Some(ShapeLine { color, width, style, head: arrow("headEnd"), tail: arrow("tailEnd") })
}

/// wp:anchor 위치 · 배치
fn placement_of(anchor: Node) -> Placement {
    let pos = |name: &str| anchor.children().find(|c| c.has_tag_name((WP, name)));
    let rel = |n: Option<Node>, vertical: bool| -> RelTo {
        match n.and_then(|n| n.attribute("relativeFrom")) {
            Some("page") => RelTo::Paper,
            Some("margin" | "insideMargin" | "outsideMargin" | "leftMargin" | "rightMargin" | "topMargin" | "bottomMargin") => RelTo::Page,
            Some("column") => RelTo::Column,
            _ if vertical => RelTo::Para,
            _ => RelTo::Column,
        }
    };
    let offset = |n: Option<Node>| -> (PosAlign, i32) {
        let Some(n) = n else { return (PosAlign::Start, 0) };
        if let Some(a) = n.children().find(|c| c.has_tag_name((WP, "align"))).and_then(|a| a.text()) {
            let al = match a {
                "center" => PosAlign::Center,
                "right" | "bottom" | "outside" => PosAlign::End,
                _ => PosAlign::Start,
            };
            return (al, 0);
        }
        let off = n.children().find(|c| c.has_tag_name((WP, "posOffset"))).and_then(|o| o.text()).and_then(|t| t.trim().parse::<i64>().ok()).unwrap_or(0);
        (PosAlign::Start, emu(off))
    };
    let (h, v) = (pos("positionH"), pos("positionV"));
    let (horz_align, x) = offset(h);
    let (vert_align, y) = offset(v);
    let behind = anchor.attribute("behindDoc") == Some("1");
    let wrap = if anchor.children().any(|c| c.has_tag_name((WP, "wrapTopAndBottom"))) {
        TextWrap::TopAndBottom
    } else if anchor.children().any(|c| c.has_tag_name((WP, "wrapSquare")) || c.has_tag_name((WP, "wrapTight")) || c.has_tag_name((WP, "wrapThrough"))) {
        TextWrap::Square
    } else if behind {
        TextWrap::BehindText
    } else {
        TextWrap::InFrontOfText
    };
    Placement { horz_rel: rel(h, false), vert_rel: rel(v, true), horz_align, vert_align, x, y, wrap }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    #[test]
    fn reads_sample_docx() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("..");
        let bytes = std::fs::read(root.join("test_file/sample.docx")).unwrap();
        let doc = read_from(std::io::Cursor::new(bytes)).unwrap();
        assert!(!doc.sections.is_empty());
        assert!(doc.sections[0].paragraphs.len() > 3);
        let text: String = doc.sections[0]
            .paragraphs
            .iter()
            .flat_map(|p| &p.inlines)
            .filter_map(|i| if let Inline::Text { text, .. } = i { Some(text.as_str()) } else { None })
            .collect();
        assert!(!text.is_empty());
    }

    /// 실제 문서들이 오류 없이 읽히는지 (OMNIDOC_DOCX_DIR)
    #[test]
    #[ignore]
    fn real_files() {
        let dir = std::env::var("OMNIDOC_DOCX_DIR").expect("OMNIDOC_DOCX_DIR");
        for e in std::fs::read_dir(dir).unwrap().flatten() {
            let p = e.path();
            if p.extension().is_some_and(|x| x.eq_ignore_ascii_case("docx")) {
                let bytes = std::fs::read(&p).unwrap();
                match read_from(std::io::Cursor::new(bytes)) {
                    Ok(d) => println!("{:?}: 구역 {} 문단 {}", p.file_name().unwrap(), d.sections.len(), d.sections.iter().map(|s| s.paragraphs.len()).sum::<usize>()),
                    Err(e) => panic!("{p:?}: {e}"),
                }
            }
        }
    }

    /// 임의의 DOCX를 JSON으로 내보낸다 (OMNIDOC_EXPORT_SRC · OMNIDOC_EXPORT_DST)
    #[test]
    #[ignore]
    fn export_json() {
        let src = std::env::var("OMNIDOC_EXPORT_SRC").expect("OMNIDOC_EXPORT_SRC");
        let dst = std::env::var("OMNIDOC_EXPORT_DST").expect("OMNIDOC_EXPORT_DST");
        let bytes = std::fs::read(src).unwrap();
        let doc = read_from(std::io::Cursor::new(bytes)).unwrap();
        std::fs::write(dst, serde_json::to_string(&doc).unwrap()).unwrap();
    }
}
