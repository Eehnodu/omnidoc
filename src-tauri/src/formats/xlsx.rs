//! XLSX(SpreadsheetML) 읽기.
//!
//! 통합 문서(workbook.xml) · 공유 문자열 · 스타일 · 시트(셀 · 열 너비 · 행 높이 · 병합 · 틀 고정) · 그림/차트를
//! 공통 시트 모델(workbook.rs)로 옮긴다. 공유 수식은 셀마다 풀어 둔다 (편집 · 저장이 쉽게).

use super::chart;
use super::docx::{default_scheme, from_hsl, read_entry, read_rels, rgb, to_hsl, Theme};
use crate::workbook::*;
use base64::Engine;
use roxmltree::{Document, Node};
use std::collections::HashMap;
use std::io::{Read, Seek};
use zip::ZipArchive;

pub(crate) const S: &str = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const R: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const XDR: &str = "http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing";
const A: &str = "http://schemas.openxmlformats.org/drawingml/2006/main";
const C: &str = "http://schemas.openxmlformats.org/drawingml/2006/chart";

/// 이보다 큰 시트는 셀을 다 읽지 않는다 (화면이 감당할 수 있는 만큼)
const MAX_CELLS: usize = 2_000_000;

fn child<'a, 'i>(n: Node<'a, 'i>, name: &str) -> Option<Node<'a, 'i>> {
    n.children().find(|c| c.has_tag_name((S, name)))
}

fn children<'a, 'i>(n: Node<'a, 'i>, name: &'static str) -> impl Iterator<Item = Node<'a, 'i>> {
    n.children().filter(move |c| c.has_tag_name((S, name)))
}

fn attr_f64(n: Node, name: &str) -> Option<f64> {
    n.attribute(name).and_then(|v| v.parse().ok())
}

fn attr_u32(n: Node, name: &str) -> Option<u32> {
    n.attribute(name).and_then(|v| v.parse().ok())
}

fn on(n: Node, name: &str) -> bool {
    matches!(n.attribute(name), Some("1" | "true"))
}

/// 켜고 끄는 요소: 있으면 켜짐, val이 0 · false면 꺼짐
fn flag(n: Option<Node>) -> bool {
    n.is_some_and(|n| !matches!(n.attribute("val"), Some("0" | "false")))
}

// ───────── 셀 주소 ─────────

/// "AB12" → (행 11, 열 27). $ 표시는 무시한다.
pub(crate) fn parse_ref(s: &str) -> Option<(u32, u32)> {
    let s = s.replace('$', "");
    let split = s.find(|c: char| c.is_ascii_digit())?;
    let (letters, digits) = s.split_at(split);
    if letters.is_empty() || letters.len() > 3 || !letters.chars().all(|c| c.is_ascii_alphabetic()) {
        return None;
    }
    let mut col = 0u32;
    for ch in letters.chars() {
        col = col * 26 + (ch.to_ascii_uppercase() as u32 - 'A' as u32 + 1);
    }
    let row: u32 = digits.parse().ok()?;
    (row >= 1).then(|| (row - 1, col - 1))
}

/// 0 → "A", 26 → "AA"
pub(crate) fn col_name(mut col: u32) -> String {
    let mut out = Vec::new();
    col += 1;
    while col > 0 {
        let r = (col - 1) % 26;
        out.push((b'A' + r as u8) as char);
        col = (col - 1) / 26;
    }
    out.iter().rev().collect()
}

pub(crate) fn cell_ref(row: u32, col: u32) -> String {
    format!("{}{}", col_name(col), row + 1)
}

/// "A1:C3" (또는 "B2") → 범위
pub(crate) fn parse_range(s: &str) -> Option<Range> {
    let (a, b) = s.split_once(':').unwrap_or((s, s));
    let (r1, c1) = parse_ref(a)?;
    let (r2, c2) = parse_ref(b)?;
    Some(Range { r1: r1.min(r2), c1: c1.min(c2), r2: r1.max(r2), c2: c1.max(c2) })
}

pub(crate) fn range_ref(r: &Range) -> String {
    if r.r1 == r.r2 && r.c1 == r.c2 {
        cell_ref(r.r1, r.c1)
    } else {
        format!("{}:{}", cell_ref(r.r1, r.c1), cell_ref(r.r2, r.c2))
    }
}

/// 수식 안 상대 참조를 dr행 · dc열만큼 옮긴다 (공유 수식 풀기). 문자열 · 함수 이름 · $ 고정은 건드리지 않는다.
// ───────── 새 함수 접두어 (_xlfn.) ─────────

/// Excel 2010 뒤에 생긴 함수: 파일에는 "_xlfn."을 붙여 쓴다 (없으면 Excel이 #NAME?으로 본다)
const FUTURE_FNS: &[&str] = &[
    "ACOT", "ACOTH", "AGGREGATE", "ARABIC", "ARRAYTOTEXT", "BASE", "BETA.DIST", "BETA.INV", "BINOM.DIST", "BINOM.DIST.RANGE", "BINOM.INV", "BITAND", "BITLSHIFT", "BITOR", "BITRSHIFT", "BITXOR", "BYCOL", "BYROW", "CEILING.MATH", "CEILING.PRECISE", "CHISQ.DIST", "CHISQ.DIST.RT", "CHISQ.INV", "CHISQ.INV.RT", "CHISQ.TEST", "CHOOSECOLS", "CHOOSEROWS", "COMBINA", "CONCAT", "CONFIDENCE.NORM", "CONFIDENCE.T", "COT", "COTH", "COVARIANCE.P", "COVARIANCE.S", "CSC", "CSCH", "DAYS", "DECIMAL", "DROP", "ERF.PRECISE", "ERFC.PRECISE", "EXPAND", "EXPON.DIST", "F.DIST", "F.DIST.RT", "F.INV", "F.INV.RT", "F.TEST", "FLOOR.MATH", "FLOOR.PRECISE", "FORECAST.ETS", "FORECAST.ETS.CONFINT", "FORECAST.ETS.SEASONALITY", "FORECAST.ETS.STAT", "FORECAST.LINEAR", "FORMULATEXT", "GAMMA", "GAMMA.DIST", "GAMMA.INV", "GAMMALN.PRECISE", "GAUSS", "HSTACK", "IFNA", "IFS", "IMAGE", "ISFORMULA", "ISO.CEILING", "ISOMITTED", "ISOWEEKNUM", "LAMBDA", "LET", "LOGNORM.DIST", "LOGNORM.INV", "MAKEARRAY", "MAP", "MAXIFS", "MINIFS", "MODE.MULT", "MODE.SNGL", "MUNIT", "NEGBINOM.DIST", "NETWORKDAYS.INTL", "NORM.DIST", "NORM.INV", "NORM.S.DIST", "NORM.S.INV", "NUMBERVALUE", "PDURATION", "PERCENTILE.EXC", "PERCENTILE.INC", "PERCENTRANK.EXC", "PERCENTRANK.INC", "PERMUTATIONA", "PHI", "POISSON.DIST", "QUARTILE.EXC", "QUARTILE.INC", "RANDARRAY", "RANK.AVG", "RANK.EQ", "REDUCE", "RRI", "SCAN", "SEC", "SECH", "SEQUENCE", "SHEET", "SHEETS", "SKEW.P", "SORTBY", "STDEV.P", "STDEV.S", "SWITCH", "T.DIST", "T.DIST.2T", "T.DIST.RT", "T.INV", "T.INV.2T", "T.TEST", "TAKE", "TEXTAFTER", "TEXTBEFORE", "TEXTJOIN", "TEXTSPLIT", "TOCOL", "TOROW", "UNICHAR", "UNICODE", "UNIQUE", "VALUETOTEXT", "VAR.P", "VAR.S", "VSTACK", "WEIBULL.DIST", "WORKDAY.INTL", "WRAPCOLS", "WRAPROWS", "XLOOKUP", "XMATCH", "XOR", "Z.TEST",
];
/// "_xlfn._xlws."를 붙이는 함수
const XLWS_FNS: &[&str] = &["FILTER", "SORT"];

/// 따옴표(글 · 시트 이름) 밖에서 "이름(" 꼴 함수 이름마다 f를 적용한다
fn map_function_names(formula: &str, f: impl Fn(&str) -> Option<String>) -> String {
    let chars: Vec<char> = formula.chars().collect();
    let mut out = String::with_capacity(formula.len() + 16);
    let mut i = 0;
    while i < chars.len() {
        let ch = chars[i];
        if ch == '"' || ch == '\'' {
            // 같은 따옴표 두 개는 글 속 따옴표
            out.push(ch);
            i += 1;
            while i < chars.len() {
                out.push(chars[i]);
                if chars[i] == ch {
                    if chars.get(i + 1) == Some(&ch) {
                        out.push(ch);
                        i += 2;
                        continue;
                    }
                    i += 1;
                    break;
                }
                i += 1;
            }
            continue;
        }
        if ch.is_ascii_alphabetic() || ch == '_' {
            let start = i;
            while i < chars.len() && (chars[i].is_ascii_alphanumeric() || chars[i] == '_' || chars[i] == '.') {
                i += 1;
            }
            let word: String = chars[start..i].iter().collect();
            // 앞이 시트 이름 끝(!) · 숫자 등에 붙은 조각은 함수가 아니다
            let prev_ok = start == 0 || !(chars[start - 1].is_ascii_alphanumeric() || chars[start - 1] == '!' || chars[start - 1] == '$');
            if prev_ok && chars.get(i) == Some(&'(') {
                if let Some(rep) = f(&word) {
                    out.push_str(&rep);
                    continue;
                }
            }
            out.push_str(&word);
            continue;
        }
        out.push(ch);
        i += 1;
    }
    out
}

/// 파일에서 읽은 수식: 아는 새 함수의 _xlfn. 접두어를 뗀다 (화면 · 계산용)
pub(crate) fn strip_xlfn(formula: &str) -> String {
    if !formula.contains("_xlfn.") && !formula.contains("_XLFN.") {
        return formula.to_string();
    }
    map_function_names(formula, |w| {
        let upper = w.to_ascii_uppercase();
        let rest = upper.strip_prefix("_XLFN.")?;
        let rest = rest.strip_prefix("_XLWS.").unwrap_or(rest);
        (FUTURE_FNS.contains(&rest) || XLWS_FNS.contains(&rest)).then(|| w[w.len() - rest.len()..].to_string())
    })
}

/// 파일에 쓸 수식: 새 함수에 _xlfn. 접두어를 붙인다
pub(crate) fn add_xlfn(formula: &str) -> String {
    map_function_names(formula, |w| {
        let upper = w.to_ascii_uppercase();
        if XLWS_FNS.contains(&upper.as_str()) {
            Some(format!("_xlfn._xlws.{w}"))
        } else if FUTURE_FNS.contains(&upper.as_str()) {
            Some(format!("_xlfn.{w}"))
        } else {
            None
        }
    })
}

pub(crate) fn shift_formula(f: &str, dr: i64, dc: i64) -> String {
    let chars: Vec<char> = f.chars().collect();
    let mut out = String::with_capacity(f.len());
    let mut i = 0;
    while i < chars.len() {
        let ch = chars[i];
        if ch == '"' {
            // 문자열: 끝 따옴표까지 ("" 는 따옴표 글자)
            out.push(ch);
            i += 1;
            while i < chars.len() {
                out.push(chars[i]);
                if chars[i] == '"' {
                    if chars.get(i + 1) == Some(&'"') {
                        out.push('"');
                        i += 2;
                        continue;
                    }
                    i += 1;
                    break;
                }
                i += 1;
            }
            continue;
        }
        if ch == '\'' {
            // 따옴표로 묶은 시트 이름
            out.push(ch);
            i += 1;
            while i < chars.len() {
                out.push(chars[i]);
                if chars[i] == '\'' {
                    if chars.get(i + 1) == Some(&'\'') {
                        out.push('\'');
                        i += 2;
                        continue;
                    }
                    i += 1;
                    break;
                }
                i += 1;
            }
            continue;
        }
        if ch.is_ascii_alphabetic() || ch == '$' || ch == '_' || ch == '\\' {
            let start = i;
            while i < chars.len() && (chars[i].is_alphanumeric() || matches!(chars[i], '$' | '_' | '.' | '\\')) {
                i += 1;
            }
            let token: String = chars[start..i].iter().collect();
            let prev = if start > 0 { Some(chars[start - 1]) } else { None };
            let next = chars.get(i).copied();
            let is_name_part = prev.is_some_and(|p| p.is_alphanumeric() || p == '_' || p == '.');
            if next != Some('(') && !is_name_part {
                if let Some(shifted) = shift_ref_token(&token, dr, dc) {
                    out.push_str(&shifted);
                    continue;
                }
            }
            out.push_str(&token);
            continue;
        }
        out.push(ch);
        i += 1;
    }
    out
}

/// "$A1" 같은 참조 하나를 옮긴다. 참조가 아니면 None. 열만("A") · 행만("12")은 옮기지 않는다.
fn shift_ref_token(token: &str, dr: i64, dc: i64) -> Option<String> {
    let b = token.as_bytes();
    let mut i = 0;
    let col_abs = b.first() == Some(&b'$');
    if col_abs {
        i += 1;
    }
    let ls = i;
    while i < b.len() && b[i].is_ascii_alphabetic() {
        i += 1;
    }
    let letters = &token[ls..i];
    if letters.is_empty() || letters.len() > 3 {
        return None;
    }
    let row_abs = b.get(i) == Some(&b'$');
    if row_abs {
        i += 1;
    }
    let ds = i;
    while i < b.len() && b[i].is_ascii_digit() {
        i += 1;
    }
    if i != b.len() || ds == i {
        return None;
    }
    let (row, col) = parse_ref(&format!("{letters}{}", &token[ds..]))?;
    if col > 16383 || row > 1_048_575 {
        return None;
    }
    let nc = if col_abs { col as i64 } else { col as i64 + dc };
    let nr = if row_abs { row as i64 } else { row as i64 + dr };
    if nc < 0 || nr < 0 {
        return Some("#REF!".into());
    }
    Some(format!("{}{}{}{}", if col_abs { "$" } else { "" }, col_name(nc as u32), if row_abs { "$" } else { "" }, nr + 1))
}

// ───────── 색 ─────────

/// Excel 옛 색 번호표 (indexed)
const INDEXED: [&str; 64] = [
    "000000", "FFFFFF", "FF0000", "00FF00", "0000FF", "FFFF00", "FF00FF", "00FFFF", "000000", "FFFFFF", "FF0000", "00FF00", "0000FF", "FFFF00",
    "FF00FF", "00FFFF", "800000", "008000", "000080", "808000", "800080", "008080", "C0C0C0", "808080", "9999FF", "993366", "FFFFCC", "CCFFFF",
    "660066", "FF8080", "0066CC", "CCCCFF", "000080", "FF00FF", "FFFF00", "00FFFF", "800080", "800000", "008080", "0000FF", "00CCFF", "CCFFFF",
    "CCFFCC", "FFFF99", "99CCFF", "FF99CC", "CC99FF", "FFCC99", "3366FF", "33CCCC", "99CC00", "FFCC00", "FF9900", "FF6600", "666699", "969696",
    "003366", "339966", "003300", "333300", "993300", "993366", "333399", "333333",
];

/// 스프레드시트 테마 색 번호 → 색 구성표 이름 (Excel은 0 · 1, 2 · 3을 바꿔 쓴다)
const THEME_SLOTS: [&str; 12] = ["lt1", "dk1", "lt2", "dk2", "accent1", "accent2", "accent3", "accent4", "accent5", "accent6", "hlink", "folHlink"];

/// rgb · theme(+tint) · indexed 색 요소 → #RRGGBB (자동 색이면 None)
fn color_of(n: Node, theme: &Theme) -> Option<String> {
    if on(n, "auto") {
        return None;
    }
    let base = if let Some(argb) = n.attribute("rgb") {
        let hex = if argb.len() == 8 { &argb[2..] } else { argb };
        if hex.len() != 6 {
            return None;
        }
        format!("#{}", hex.to_ascii_uppercase())
    } else if let Some(t) = attr_u32(n, "theme") {
        let slot = THEME_SLOTS.get(t as usize)?;
        theme.colors.get(*slot).cloned().unwrap_or_else(|| default_scheme(slot).to_string())
    } else if let Some(i) = attr_u32(n, "indexed") {
        match i {
            0..=63 => format!("#{}", INDEXED[i as usize]),
            65 => "#FFFFFF".into(),
            _ => return None,
        }
    } else {
        return None;
    };
    match attr_f64(n, "tint").filter(|t| *t != 0.0) {
        Some(tint) => {
            let (r, g, b) = rgb(&base);
            let (h, s, l) = to_hsl(r, g, b);
            let l = if tint < 0.0 { l * (1.0 + tint) } else { l * (1.0 - tint) + tint };
            let (r, g, b) = from_hsl(h, s, l.clamp(0.0, 1.0));
            Some(format!("#{:02X}{:02X}{:02X}", (r * 255.0).round() as u8, (g * 255.0).round() as u8, (b * 255.0).round() as u8))
        }
        None => Some(base),
    }
}

// ───────── 스타일 ─────────

/// 내장 숫자 모양 (한국어 Excel이 보여 주는 모양)
pub(crate) fn builtin_format(id: u32) -> Option<&'static str> {
    Some(match id {
        0 => "General",
        1 => "0",
        2 => "0.00",
        3 => "#,##0",
        4 => "#,##0.00",
        5 => "\"₩\"#,##0;\\-\"₩\"#,##0",
        6 => "\"₩\"#,##0;[Red]\\-\"₩\"#,##0",
        7 => "\"₩\"#,##0.00;\\-\"₩\"#,##0.00",
        8 => "\"₩\"#,##0.00;[Red]\\-\"₩\"#,##0.00",
        9 => "0%",
        10 => "0.00%",
        11 => "0.00E+00",
        12 => "# ?/?",
        13 => "# ??/??",
        14 => "yyyy-mm-dd",
        15 => "d-mmm-yy",
        16 => "d-mmm",
        17 => "mmm-yy",
        18 => "h:mm AM/PM",
        19 => "h:mm:ss AM/PM",
        20 => "h:mm",
        21 => "h:mm:ss",
        22 => "yyyy-mm-dd h:mm",
        27 | 36 | 50 | 57 => "yyyy\"년\" m\"월\"",
        28 | 29 | 54 => "m\"월\" d\"일\"",
        30 => "mm-dd-yy",
        31 | 55 => "yyyy\"년\" m\"월\" d\"일\"",
        32 | 51 => "h\"시\" mm\"분\"",
        33 | 52 => "h\"시\" mm\"분\" ss\"초\"",
        34 | 35 | 53 | 56 | 58 => "yyyy-mm-dd",
        37 => "#,##0 ;(#,##0)",
        38 => "#,##0 ;[Red](#,##0)",
        39 => "#,##0.00;(#,##0.00)",
        40 => "#,##0.00;[Red](#,##0.00)",
        41 => "_-* #,##0_-;\\-* #,##0_-;_-* \"-\"_-;_-@_-",
        42 => "_-\"₩\"* #,##0_-;\\-\"₩\"* #,##0_-;_-\"₩\"* \"-\"_-;_-@_-",
        43 => "_-* #,##0.00_-;\\-* #,##0.00_-;_-* \"-\"??_-;_-@_-",
        44 => "_-\"₩\"* #,##0.00_-;\\-\"₩\"* #,##0.00_-;_-\"₩\"* \"-\"??_-;_-@_-",
        45 => "mm:ss",
        46 => "[h]:mm:ss",
        47 => "mm:ss.0",
        48 => "##0.0E+0",
        49 => "@",
        _ => return None,
    })
}

fn parse_font(f: Node, theme: &Theme) -> Font {
    Font {
        name: child(f, "name").or_else(|| child(f, "rFont")).and_then(|n| n.attribute("val")).unwrap_or("").to_string(),
        size: child(f, "sz").and_then(|n| attr_f64(n, "val")).unwrap_or(11.0),
        bold: flag(child(f, "b")),
        italic: flag(child(f, "i")),
        underline: child(f, "u").map(|u| match u.attribute("val") {
            Some("double" | "doubleAccounting") => "double".into(),
            Some("none") => String::new(),
            _ => "single".into(),
        }).filter(|u: &String| !u.is_empty()),
        strike: flag(child(f, "strike")),
        color: child(f, "color").and_then(|c| color_of(c, theme)),
        vert: child(f, "vertAlign").and_then(|v| v.attribute("val")).filter(|v| *v != "baseline").map(String::from),
    }
}

fn parse_edge(n: Option<Node>, theme: &Theme) -> Option<Edge> {
    let n = n?;
    let style = n.attribute("style")?;
    if style == "none" {
        return None;
    }
    Some(Edge { style: style.to_string(), color: child(n, "color").and_then(|c| color_of(c, theme)).unwrap_or_else(|| "#000000".into()) })
}

/// styles.xml → (셀 모양들, 기본 글꼴)
fn parse_styles(xml: Option<&str>, theme: &Theme) -> (Vec<CellStyle>, Font) {
    let default_font = Font { name: theme_font(theme), size: 11.0, ..Default::default() };
    let Some(doc) = xml.and_then(|x| Document::parse(x).ok()) else {
        return (vec![CellStyle { font: default_font.clone(), num_fmt: "General".into(), ..Default::default() }], default_font);
    };
    let root = doc.root_element();
    let mut formats: HashMap<u32, String> = HashMap::new();
    if let Some(nf) = child(root, "numFmts") {
        for n in children(nf, "numFmt") {
            if let (Some(id), Some(code)) = (attr_u32(n, "numFmtId"), n.attribute("formatCode")) {
                formats.insert(id, code.to_string());
            }
        }
    }
    let fonts: Vec<Font> = child(root, "fonts").map(|f| children(f, "font").map(|n| parse_font(n, theme)).collect()).unwrap_or_default();
    let fills: Vec<Option<String>> = child(root, "fills")
        .map(|f| {
            children(f, "fill")
                .map(|n| {
                    if let Some(p) = child(n, "patternFill") {
                        if matches!(p.attribute("patternType"), None | Some("none")) {
                            return None;
                        }
                        // 단색 채우기는 전경색, 무늬는 전경색으로 대신
                        child(p, "fgColor").and_then(|c| color_of(c, theme)).or_else(|| child(p, "bgColor").and_then(|c| color_of(c, theme)))
                    } else if let Some(g) = child(n, "gradientFill") {
                        g.descendants().find(|d| d.has_tag_name((S, "color"))).and_then(|c| color_of(c, theme))
                    } else {
                        None
                    }
                })
                .collect()
        })
        .unwrap_or_default();
    let borders: Vec<[Option<Edge>; 4]> = child(root, "borders")
        .map(|b| {
            children(b, "border")
                .map(|n| {
                    let side = |a: &str, b: &str| parse_edge(child(n, a).or_else(|| child(n, b)), theme);
                    [side("top", "top"), side("bottom", "bottom"), side("left", "start"), side("right", "end")]
                })
                .collect()
        })
        .unwrap_or_default();
    let base_font = fonts.first().cloned().map(|mut f| {
        if f.name.is_empty() {
            f.name = default_font.name.clone();
        }
        f
    });
    let mut styles = Vec::new();
    if let Some(xfs) = child(root, "cellXfs") {
        for xf in children(xfs, "xf") {
            let font_id = attr_u32(xf, "fontId").unwrap_or(0) as usize;
            let fill_id = attr_u32(xf, "fillId").unwrap_or(0) as usize;
            let border_id = attr_u32(xf, "borderId").unwrap_or(0) as usize;
            let fmt_id = attr_u32(xf, "numFmtId").unwrap_or(0);
            let al = child(xf, "alignment");
            let [top, bottom, left, right] = borders.get(border_id).cloned().unwrap_or_default();
            let mut font = fonts.get(font_id).cloned().or_else(|| base_font.clone()).unwrap_or_else(|| default_font.clone());
            if font.name.is_empty() {
                font.name = default_font.name.clone();
            }
            styles.push(CellStyle {
                font,
                fill: fills.get(fill_id).cloned().flatten(),
                top,
                bottom,
                left,
                right,
                h_align: al.and_then(|a| a.attribute("horizontal")).filter(|h| *h != "general").map(String::from),
                v_align: al.and_then(|a| a.attribute("vertical")).map(String::from),
                wrap: al.is_some_and(|a| on(a, "wrapText")),
                shrink: al.is_some_and(|a| on(a, "shrinkToFit")),
                indent: al.and_then(|a| attr_u32(a, "indent")).unwrap_or(0),
                rotation: al.and_then(|a| a.attribute("textRotation")).and_then(|v| v.parse().ok()).unwrap_or(0),
                num_fmt: formats.get(&fmt_id).cloned().or_else(|| builtin_format(fmt_id).map(String::from)).unwrap_or_else(|| "General".into()),
                unlocked: child(xf, "protection").is_some_and(|p| matches!(p.attribute("locked"), Some("0" | "false"))),
                hidden_formula: child(xf, "protection").is_some_and(|p| on(p, "hidden")),
            });
        }
    }
    if styles.is_empty() {
        styles.push(CellStyle { font: base_font.clone().unwrap_or_else(|| default_font.clone()), num_fmt: "General".into(), ..Default::default() });
    }
    (styles, base_font.unwrap_or(default_font))
}

fn theme_font(theme: &Theme) -> String {
    if !theme.minor_east.is_empty() {
        theme.minor_east.clone()
    } else if !theme.minor_latin.is_empty() {
        theme.minor_latin.clone()
    } else {
        "맑은 고딕".into()
    }
}

// ───────── 공유 문자열 ─────────

/// si · is 요소의 글 (발음 표시 rPh는 뺀다)과 글자별 서식
fn rich_text(n: Node, theme: &Theme) -> (String, Option<Vec<RichRun>>) {
    let runs: Vec<Node> = children(n, "r").collect();
    if runs.is_empty() {
        let text = child(n, "t").and_then(|t| t.text()).unwrap_or("").to_string();
        return (text, None);
    }
    let mut text = String::new();
    let mut out = Vec::new();
    for r in runs {
        let t: String = children(r, "t").filter_map(|t| t.text()).collect();
        text.push_str(&t);
        out.push(RichRun { text: t, font: child(r, "rPr").map(|p| parse_font(p, theme)) });
    }
    let plain = out.iter().all(|r| r.font.is_none());
    (text, if plain { None } else { Some(out) })
}

fn parse_sst(xml: Option<&str>, theme: &Theme) -> Vec<(String, Option<Vec<RichRun>>)> {
    let Some(doc) = xml.and_then(|x| Document::parse(x).ok()) else { return vec![] };
    children(doc.root_element(), "si").map(|si| rich_text(si, theme)).collect()
}

// ───────── 통합 문서 ─────────

pub fn read_from<Rd: Read + Seek>(reader: Rd) -> Result<Workbook, String> {
    let mut zip = ZipArchive::new(reader).map_err(|_| "XLSX(ZIP) 형식이 아닙니다.".to_string())?;
    let book_path = workbook_path(&mut zip)?;
    let book_xml = read_entry(&mut zip, &book_path)?;
    let book = Document::parse(&book_xml).map_err(|e| format!("workbook.xml을 읽을 수 없습니다: {e}"))?;
    let root = book.root_element();
    let rels = read_rels(&mut zip, &book_path);
    let by_kind = |kind: &str| rels.values().find(|r| r.kind.ends_with(kind)).map(|r| r.target.clone());

    let theme = Theme::parse(by_kind("/theme").and_then(|p| read_entry(&mut zip, &p).ok()).as_deref(), "ko-KR");
    let styles_xml = by_kind("/styles").and_then(|p| read_entry(&mut zip, &p).ok());
    let (styles, default_font) = parse_styles(styles_xml.as_deref(), &theme);
    let sst_xml = by_kind("/sharedStrings").and_then(|p| read_entry(&mut zip, &p).ok());
    let sst = parse_sst(sst_xml.as_deref(), &theme);

    let mut wb = Workbook {
        original_styles: styles.len(),
        styles,
        default_font,
        date1904: child(root, "workbookPr").is_some_and(|p| on(p, "date1904")),
        active: child(root, "bookViews").and_then(|v| child(v, "workbookView")).and_then(|v| attr_u32(v, "activeTab")).unwrap_or(0) as usize,
        ..Default::default()
    };
    if let Some(names) = child(root, "definedNames") {
        for n in children(names, "definedName") {
            let Some(name) = n.attribute("name") else { continue };
            wb.defined_names.push(DefinedName { name: name.to_string(), value: strip_xlfn(n.text().unwrap_or("")), sheet: attr_u32(n, "localSheetId").map(|v| v as usize), hidden: on(n, "hidden") });
        }
    }
    wb.theme = ["dk1", "lt1", "dk2", "lt2", "accent1", "accent2", "accent3", "accent4", "accent5", "accent6"].iter().map(|k| theme.colors.get(*k).cloned().unwrap_or_default()).collect();
    if wb.theme.iter().all(|c| c.is_empty()) {
        wb.theme.clear();
    }
    if let Some(c) = child(root, "calcPr") {
        wb.calc_mode = c.attribute("calcMode").filter(|m| *m != "auto").map(String::from);
        wb.iterate = on(c, "iterate");
        wb.iterate_count = attr_u32(c, "iterateCount");
        wb.iterate_delta = attr_f64(c, "iterateDelta");
    }
    if let Some(p) = child(root, "workbookProtection") {
        wb.book_protection = Some(BookProtection {
            structure: on(p, "lockStructure"),
            windows: on(p, "lockWindows"),
            password: p.attribute("workbookPassword").map(String::from),
            algorithm: p.attribute("workbookAlgorithmName").map(String::from),
            hash: p.attribute("workbookHashValue").map(String::from),
            salt: p.attribute("workbookSaltValue").map(String::from),
            spin: attr_u32(p, "workbookSpinCount"),
        });
    }
    wb.props = read_core_props(&mut zip);
    // 데이터 연결 · Power Query
    if let Some(cx) = by_kind("/connections").and_then(|p| read_entry(&mut zip, &p).ok()) {
        if let Ok(doc) = Document::parse(&cx) {
            for c in doc.descendants().filter(|n| n.is_element() && n.tag_name().name() == "connection") {
                let el = |name: &str| c.children().find(|n| n.is_element() && n.tag_name().name() == name);
                let db = el("dbPr");
                let conn = db.and_then(|d| d.attribute("connection")).map(String::from);
                wb.connections.push(Connection {
                    id: attr_u32(c, "id").unwrap_or(0),
                    name: c.attribute("name").unwrap_or("").to_string(),
                    description: c.attribute("description").map(String::from),
                    kind: attr_u32(c, "type").unwrap_or(0),
                    mashup: conn.as_deref().is_some_and(|x| x.contains("Microsoft.Mashup")),
                    connection: conn,
                    command: db.and_then(|d| d.attribute("command")).map(String::from),
                    source_file: el("textPr").and_then(|t| t.attribute("sourceFile")).map(String::from),
                    delimiter: el("textPr").map(|t| if on(t, "tab") || t.attribute("tab").is_none() && !on(t, "comma") && !on(t, "semicolon") && t.attribute("delimiter").is_none() { "\t".to_string() } else if on(t, "comma") { ",".into() } else if on(t, "semicolon") { ";".into() } else { t.attribute("delimiter").unwrap_or(",").to_string() }),
                    url: el("webPr").and_then(|w| w.attribute("url")).map(String::from),
                    refresh_on_load: on(c, "refreshOnLoad"),
                });
            }
        }
    }
    wb.queries = read_mashup(&mut zip);
    if let Some(list) = child(root, "customWorkbookViews") {
        for v in children(list, "customWorkbookView") {
            wb.custom_views.push(CustomView { name: v.attribute("name").unwrap_or("").to_string(), guid: v.attribute("guid").unwrap_or("").to_string(), active_sheet_id: attr_u32(v, "activeSheetId").unwrap_or(1), raw: Some(book_xml[v.range()].to_string()) });
        }
    }
    for rel in rels.values().filter(|r| r.kind.ends_with("/slicerCache")) {
        let Ok(cx) = read_entry(&mut zip, &rel.target) else { continue };
        let Ok(doc) = Document::parse(&cx) else { continue };
        let root = doc.root_element();
        let tsc = doc.descendants().find(|n| n.is_element() && n.tag_name().name() == "tableSlicerCache");
        wb.slicer_caches.push(SlicerCache {
            name: root.attribute("name").unwrap_or("").to_string(),
            part: rel.target.clone(),
            table_id: tsc.and_then(|t| attr_u32(t, "tableId")),
            column: tsc.and_then(|t| attr_u32(t, "column")),
            pivot: doc.descendants().any(|n| n.is_element() && n.tag_name().name() == "pivotTables"),
            pivot_table: doc.descendants().find(|n| n.is_element() && n.tag_name().name() == "pivotTable").and_then(|n| n.attribute("name")).map(String::from),
            source: root.attribute("sourceName").map(String::from),
        });
    }
    for rel in rels.values().filter(|r| r.kind.ends_with("/timelineCache")) {
        let Ok(cx) = read_entry(&mut zip, &rel.target) else { continue };
        let Ok(doc) = Document::parse(&cx) else { continue };
        let root = doc.root_element();
        wb.timeline_caches.push(TimelineCache {
            name: root.attribute("name").unwrap_or("").to_string(),
            part: rel.target.clone(),
            pivot: doc.descendants().find(|n| n.is_element() && n.tag_name().name() == "pivotTable").and_then(|n| n.attribute("name")).unwrap_or("").to_string(),
            field: root.attribute("sourceName").unwrap_or("").to_string(),
        });
    }
    if let Some(p) = by_kind("/person") {
        if let Ok(px) = read_entry(&mut zip, &p) {
            if let Ok(doc) = Document::parse(&px) {
                wb.persons = doc
                    .descendants()
                    .filter(|n| n.is_element() && n.tag_name().name() == "person")
                    .map(|n| Person { id: n.attribute("id").unwrap_or("").to_string(), name: n.attribute("displayName").unwrap_or("").to_string(), user_id: n.attribute("userId").map(String::from), provider_id: n.attribute("providerId").map(String::from) })
                    .collect();
            }
        }
    }
    if let Some(vba) = by_kind("/vbaProject") {
        if let Ok(mut f) = zip.by_name(&vba) {
            let mut bin = Vec::new();
            if f.read_to_end(&mut bin).is_ok() {
                wb.macros = crate::formats::vba::read_project(&bin);
            }
        }
    }
    let dxfs = parse_dxfs(styles_xml.as_deref(), &theme);
    let sheets = child(root, "sheets").ok_or("시트 목록이 없는 통합 문서입니다.")?;
    for s in children(sheets, "sheet") {
        let name = s.attribute("name").unwrap_or("Sheet").to_string();
        let Some(rel) = s.attribute((R, "id")).and_then(|id| rels.get(id)) else { continue };
        if !rel.kind.ends_with("/worksheet") {
            // 차트 시트 · 매크로 시트 · 대화 상자 시트: 셀 없는 시트로 두고 저장할 때 원본 그대로 옮긴다
            let kind = if rel.kind.ends_with("/chartsheet") {
                "chart"
            } else if rel.kind.ends_with("/macrosheet") || rel.kind.ends_with("/xlMacrosheet") || rel.kind.ends_with("/xlIntlMacrosheet") {
                "macro"
            } else if rel.kind.ends_with("/dialogsheet") {
                "dialog"
            } else {
                continue;
            };
            let path = rel.target.clone();
            let mut sheet = Sheet { name: name.clone(), part: path.clone(), sheet_id: attr_u32(s, "sheetId").unwrap_or(0), show_grid: true, default_col_width: 8.43, default_row_height: 15.0, kind: Some(kind.into()), hidden: matches!(s.attribute("state"), Some("hidden" | "veryHidden")), ..Default::default() };
            if let Ok(xml) = read_entry(&mut zip, &path) {
                if let Ok(doc) = Document::parse(&xml) {
                    let srels = read_rels(&mut zip, &path);
                    if let Some(d) = child(doc.root_element(), "drawing").and_then(|d| d.attribute((R, "id"))) {
                        if let Some(drawing) = srels.get(d).map(|r| r.target.clone()) {
                            read_drawing(&mut zip, &drawing, &theme, &mut sheet, &mut wb.images);
                        }
                    }
                    if let Some(pr) = child(doc.root_element(), "sheetPr") {
                        sheet.tab_color = child(pr, "tabColor").and_then(|c| color_of(c, &theme));
                    }
                }
            }
            wb.sheets.push(sheet);
            continue;
        }
        let path = rel.target.clone();
        let xml = read_entry(&mut zip, &path)?;
        let mut sheet = parse_sheet(&xml, &sst, &theme).map_err(|e| format!("{name}: {e}"))?;
        if let Ok(doc) = Document::parse(&xml) {
            sheet.code_name = child(doc.root_element(), "sheetPr").and_then(|p| p.attribute("codeName")).map(String::from);
        }
        let sheet_rels = read_rels(&mut zip, &path);
        if let Ok(doc) = Document::parse(&xml) {
            read_extras(doc.root_element(), &sheet_rels, &dxfs, &theme, &mut sheet);
        }
        if let Some(comments) = sheet_rels.values().find(|r| r.kind.ends_with("/comments")).map(|r| r.target.clone()) {
            if let Ok(cx) = read_entry(&mut zip, &comments) {
                sheet.notes = parse_comments(&cx);
            }
        }
        // 슬라이서
        for rel in sheet_rels.values().filter(|r| r.kind.ends_with("/slicer")) {
            let Ok(sx) = read_entry(&mut zip, &rel.target) else { continue };
            let Ok(doc) = Document::parse(&sx) else { continue };
            for n in doc.descendants().filter(|n| n.is_element() && n.tag_name().name() == "slicer") {
                let cache = n.attribute("cache").unwrap_or("").to_string();
                sheet.slicers.push(SheetSlicer {
                    name: n.attribute("name").unwrap_or("").to_string(),
                    caption: n.attribute("caption").unwrap_or("").to_string(),
                    pivot: wb.slicer_caches.iter().any(|c| c.name == cache && c.pivot),
                    cache,
                    style: n.attribute("style").map(String::from),
                    column_count: attr_u32(n, "columnCount"),
                    raw: true,
                    ..Default::default()
                });
            }
        }
        // 범위 쿼리 표
        for rel in sheet_rels.values().filter(|r| r.kind.ends_with("/queryTable")) {
            if let Some(d) = read_entry(&mut zip, &rel.target).ok().and_then(|q| Document::parse(&q).ok().map(|d| (attr_u32(d.root_element(), "connectionId"), d.root_element().attribute("name").map(String::from)))) {
                if let (Some(id), Some(name)) = d {
                    sheet.query_tables.push(QueryTableRef { name, connection_id: id });
                }
            }
        }
        // 양식 컨트롤 (VML)
        if let Some(vml) = sheet_rels.values().find(|r| r.kind.ends_with("/vmlDrawing")).map(|r| r.target.clone()) {
            if let Ok(vx) = read_entry(&mut zip, &vml) {
                sheet.controls = parse_controls(&vx);
            }
        }
        // 시간 표시 막대
        for rel in sheet_rels.values().filter(|r| r.kind.ends_with("/timeline")) {
            let Ok(tx) = read_entry(&mut zip, &rel.target) else { continue };
            let Ok(doc) = Document::parse(&tx) else { continue };
            for n in doc.descendants().filter(|n| n.is_element() && n.tag_name().name() == "timeline") {
                let cache = n.attribute("cache").unwrap_or("").to_string();
                let c = wb.timeline_caches.iter().find(|c| c.name == cache);
                sheet.timelines.push(SheetTimeline {
                    name: n.attribute("name").unwrap_or("").to_string(),
                    caption: n.attribute("caption").unwrap_or("").to_string(),
                    pivot: c.map(|c| c.pivot.clone()).unwrap_or_default(),
                    field: c.map(|c| c.field.clone()).unwrap_or_default(),
                    cache,
                    level: attr_u32(n, "level").unwrap_or(2),
                    style: n.attribute("style").map(String::from),
                    raw: true,
                });
            }
        }
        // 스레드 메모: 옛 메모 쪽에는 "tc=..." 작성자로 대신 글이 들어 있으므로 노트에서 뺀다
        if let Some(tc) = sheet_rels.values().find(|r| r.kind.ends_with("/threadedComment")).map(|r| r.target.clone()) {
            if let Ok(tx) = read_entry(&mut zip, &tc) {
                sheet.threads = parse_threads(&tx, &wb.persons);
            }
        }
        sheet.notes.retain(|n| !n.author.starts_with("tc="));
        sheet.name = name;
        sheet.sheet_id = attr_u32(s, "sheetId").unwrap_or(0);
        sheet.hidden = matches!(s.attribute("state"), Some("hidden" | "veryHidden"));
        // 시트 배경 그림
        if let Ok(doc) = Document::parse(&xml) {
            if let Some(target) = child(doc.root_element(), "picture").and_then(|p| p.attribute((R, "id"))).and_then(|id| sheet_rels.get(id)).map(|r| r.target.clone()) {
                let mut bytes = Vec::new();
                if let Ok(mut f) = zip.by_name(&target) {
                    let _ = f.read_to_end(&mut bytes);
                }
                let ext = target.rsplit('.').next().unwrap_or("png").to_ascii_lowercase();
                let mime = if ext == "jpg" || ext == "jpeg" { "jpeg".to_string() } else { ext };
                if !bytes.is_empty() {
                    let key = format!("xlsx:{target}");
                    wb.images.insert(key.clone(), format!("data:image/{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(&bytes)));
                    sheet.background = Some(key);
                }
            }
        }
        // 그림 · 차트
        if let Ok(doc) = Document::parse(&xml) {
            if let Some(d) = child(doc.root_element(), "drawing").and_then(|d| d.attribute((R, "id"))) {
                if let Some(drawing) = sheet_rels.get(d).map(|r| r.target.clone()) {
                    read_drawing(&mut zip, &drawing, &theme, &mut sheet, &mut wb.images);
                }
            }
        }
        // 피벗 테이블
        let mut pivot_parts: Vec<String> = sheet_rels.values().filter(|r| r.kind.ends_with("/pivotTable")).map(|r| r.target.clone()).collect();
        pivot_parts.sort();
        for target in pivot_parts {
            if let Some(p) = read_pivot(&mut zip, &target, &sheet.name) {
                sheet.pivots.push(p);
            }
        }
        // 표
        let mut table_parts: Vec<&super::docx::Rel> = sheet_rels.values().filter(|r| r.kind.ends_with("/table")).collect();
        table_parts.sort_by(|a, b| a.target.cmp(&b.target));
        for rel in table_parts {
            if let Ok(tx) = read_entry(&mut zip, &rel.target) {
                if let Some(mut t) = parse_table(&tx, &rel.target) {
                    let qt = read_rels(&mut zip, &rel.target).values().find(|r| r.kind.ends_with("/queryTable")).map(|r| r.target.clone());
                    if let Some(qx) = qt.and_then(|q| read_entry(&mut zip, &q).ok()) {
                        t.connection_id = Document::parse(&qx).ok().and_then(|d| attr_u32(d.root_element(), "connectionId"));
                    }
                    sheet.tables.push(t);
                }
            }
        }
        sheet.part = path;
        wb.sheets.push(sheet);
    }
    let tables: Vec<(u32, String, Vec<String>)> = wb.sheets.iter().flat_map(|sh| sh.tables.iter().map(|t| (t.id, t.name.clone(), t.columns.clone()))).collect();
    let caches = wb.slicer_caches.clone();
    for sh in &mut wb.sheets {
        for sl in &mut sh.slicers {
            if let Some(c) = caches.iter().find(|c| c.name == sl.cache) {
                if c.pivot {
                    sl.table = c.pivot_table.clone();
                    sl.column = c.source.clone();
                }
                if let Some((_, name, cols)) = c.table_id.and_then(|id| tables.iter().find(|t| t.0 == id)) {
                    sl.table = Some(name.clone());
                    sl.column = c.column.and_then(|k| cols.get(k.saturating_sub(1) as usize)).cloned();
                }
            }
        }
    }
    if wb.sheets.is_empty() {
        return Err("시트가 없는 통합 문서입니다.".into());
    }
    wb.active = wb.active.min(wb.sheets.len() - 1);
    Ok(wb)
}

/// _rels/.rels 의 officeDocument 대상 (보통 xl/workbook.xml)
pub(crate) fn workbook_path<Rd: Read + Seek>(zip: &mut ZipArchive<Rd>) -> Result<String, String> {
    let rels = read_rels(zip, "");
    Ok(rels.values().find(|r| r.kind.ends_with("/officeDocument")).map(|r| r.target.trim_start_matches('/').to_string()).unwrap_or_else(|| "xl/workbook.xml".into()))
}

// ───────── 시트 ─────────

fn parse_sheet(xml: &str, sst: &[(String, Option<Vec<RichRun>>)], theme: &Theme) -> Result<Sheet, String> {
    let doc = Document::parse(xml).map_err(|e| format!("시트 XML을 읽을 수 없습니다: {e}"))?;
    let root = doc.root_element();
    let mut sheet = Sheet { show_grid: true, default_col_width: 8.43, default_row_height: 15.0, ..Default::default() };
    if let Some(p) = child(root, "sheetProtection").filter(|p| on(*p, "sheet")) {
        // 속성이 "0"이면 그 일을 허용한다 (objects · scenarios는 기본 허용 아님)
        let allow = ["formatCells", "formatColumns", "formatRows", "insertColumns", "insertRows", "insertHyperlinks", "deleteColumns", "deleteRows", "sort", "autoFilter", "pivotTables"]
            .iter()
            .filter(|k| matches!(p.attribute(**k), Some("0" | "false")))
            .map(|k| k.to_string())
            .collect();
        sheet.protection = Some(SheetProtection {
            password: p.attribute("password").map(String::from),
            algorithm: p.attribute("algorithmName").map(String::from),
            hash: p.attribute("hashValue").map(String::from),
            salt: p.attribute("saltValue").map(String::from),
            spin: attr_u32(p, "spinCount"),
            allow,
            no_select_locked: on(p, "selectLockedCells"),
            no_select_unlocked: on(p, "selectUnlockedCells"),
        });
    }
    if let Some(list) = child(root, "protectedRanges") {
        for p in children(list, "protectedRange") {
            sheet.protected_ranges.push(ProtectedRange {
                name: p.attribute("name").unwrap_or("").to_string(),
                ranges: ranges_of(p.attribute("sqref").unwrap_or("")),
                password: p.attribute("password").map(String::from),
                algorithm: p.attribute("algorithmName").map(String::from),
                hash: p.attribute("hashValue").map(String::from),
                salt: p.attribute("saltValue").map(String::from),
                spin: attr_u32(p, "spinCount"),
            });
        }
    }
    if let Some(list) = child(root, "ignoredErrors") {
        for e in children(list, "ignoredError") {
            let kinds: Vec<String> = ["evalError", "twoDigitTextYear", "numberStoredAsText", "formula", "formulaRange", "unlockedFormula", "emptyCellReference", "listDataValidation", "calculatedColumn"].iter().filter(|k| on(e, k)).map(|k| k.to_string()).collect();
            let ranges = ranges_of(e.attribute("sqref").unwrap_or(""));
            if !kinds.is_empty() && !ranges.is_empty() {
                sheet.ignored_errors.push(IgnoredError { ranges, kinds });
            }
        }
    }
    let breaks = |name: &str| -> Vec<u32> { child(root, name).map(|b| children(b, "brk").filter_map(|k| attr_u32(k, "id")).filter(|v| *v > 0).collect()).unwrap_or_default() };
    sheet.row_breaks = breaks("rowBreaks");
    sheet.col_breaks = breaks("colBreaks");
    if let Some(list) = child(root, "scenarios") {
        for sc in children(list, "scenario") {
            let cells = children(sc, "inputCells")
                .filter_map(|c| {
                    let (row, col) = parse_ref(c.attribute("r")?)?;
                    Some(ScenarioCell { row, col, value: c.attribute("val").unwrap_or("").to_string() })
                })
                .collect();
            sheet.scenarios.push(Scenario { name: sc.attribute("name").unwrap_or("").to_string(), cells, comment: sc.attribute("comment").map(String::from), user: sc.attribute("user").map(String::from), locked: on(sc, "locked"), hidden: on(sc, "hidden") });
        }
    }
    if let Some(list) = child(root, "customSheetViews") {
        for v in children(list, "customSheetView") {
            let off = |n: &str| v.attribute(n) == Some("0") || v.attribute(n) == Some("false");
            sheet.custom_views.push(SheetCustomView {
                guid: v.attribute("guid").unwrap_or("").to_string(),
                zoom: attr_u32(v, "scale").filter(|z| *z != 100),
                hide_grid: off("showGridLines"),
                hide_headers: off("showRowCol"),
                show_formulas: on(v, "showFormulas"),
                hide_zeros: off("zeroValues"),
                hidden_rows: on(v, "hiddenRows"),
                hidden_cols: on(v, "hiddenColumns"),
                hidden: v.attribute("state").is_some_and(|s| s != "visible"),
                view: v.attribute("view").filter(|s| *s != "normal").map(String::from),
                top_left: v.attribute("topLeftCell").map(String::from),
                page: None,
                raw: Some(xml[v.range()].to_string()),
            });
        }
    }
    let mut page = PageSetup::default();
    let mut has_page = false;
    if let Some(hf) = child(root, "headerFooter") {
        let text = |n: &str| child(hf, n).and_then(|x| x.text()).filter(|t| !t.is_empty()).map(String::from);
        page.header = text("oddHeader");
        page.footer = text("oddFooter");
        page.first_header = text("firstHeader");
        page.first_footer = text("firstFooter");
        page.even_header = text("evenHeader");
        page.even_footer = text("evenFooter");
        page.different_first = on(hf, "differentFirst");
        page.different_odd_even = on(hf, "differentOddEven");
        has_page |= page.header.is_some() || page.footer.is_some() || page.different_first || page.different_odd_even;
    }
    if let Some(pr) = child(root, "sheetPr") {
        sheet.tab_color = child(pr, "tabColor").and_then(|c| color_of(c, theme));
        page.fit = child(pr, "pageSetUpPr").is_some_and(|p| on(p, "fitToPage"));
        if let Some(o) = child(pr, "outlinePr") {
            sheet.summary_above = matches!(o.attribute("summaryBelow"), Some("0" | "false"));
            sheet.summary_left = matches!(o.attribute("summaryRight"), Some("0" | "false"));
        }
        has_page |= page.fit;
    }
    if let Some(ps) = child(root, "pageSetup") {
        page.orientation = ps.attribute("orientation").filter(|o| *o != "default").map(String::from);
        page.paper = attr_u32(ps, "paperSize");
        page.scale = attr_u32(ps, "scale");
        page.fit_width = attr_u32(ps, "fitToWidth");
        page.fit_height = attr_u32(ps, "fitToHeight");
        page.first_page = attr_u32(ps, "firstPageNumber").filter(|_| on(ps, "useFirstPageNumber"));
        page.over_then_down = ps.attribute("pageOrder") == Some("overThenDown");
        page.black_and_white = on(ps, "blackAndWhite");
        page.draft = on(ps, "draft");
        has_page = true;
    }
    if let Some(m) = child(root, "pageMargins") {
        let v = |n: &str, d: f64| attr_f64(m, n).unwrap_or(d);
        page.margins = Some([v("left", 0.7), v("right", 0.7), v("top", 0.75), v("bottom", 0.75), v("header", 0.3), v("footer", 0.3)]);
        has_page = true;
    }
    if let Some(po) = child(root, "printOptions") {
        page.gridlines = on(po, "gridLines");
        page.headings = on(po, "headings");
        page.center_h = on(po, "horizontalCentered");
        page.center_v = on(po, "verticalCentered");
        has_page = true;
    }
    if has_page {
        sheet.page = Some(page);
    }
    if let Some(view) = child(root, "sheetViews").and_then(|v| child(v, "sheetView")) {
        sheet.show_grid = !matches!(view.attribute("showGridLines"), Some("0" | "false"));
        sheet.zoom = attr_u32(view, "zoomScale").filter(|z| *z != 100);
        sheet.hide_headers = matches!(view.attribute("showRowColHeaders"), Some("0" | "false"));
        sheet.show_formulas = on(view, "showFormulas");
        sheet.hide_zeros = matches!(view.attribute("showZeros"), Some("0" | "false"));
        sheet.view = view.attribute("view").filter(|v| *v != "normal").map(String::from);
        if let Some(pane) = child(view, "pane").filter(|p| matches!(p.attribute("state"), None | Some("split"))) {
            let (x, y) = (attr_f64(pane, "xSplit").unwrap_or(0.0) / 20.0, attr_f64(pane, "ySplit").unwrap_or(0.0) / 20.0);
            let (top_row, left_col) = pane.attribute("topLeftCell").and_then(parse_ref).unwrap_or((0, 0));
            if x > 0.0 || y > 0.0 {
                sheet.split = Some(SplitPane { x, y, top_row, left_col });
            }
        }
        if let Some(pane) = child(view, "pane").filter(|p| matches!(p.attribute("state"), Some("frozen" | "frozenSplit"))) {
            let rows = attr_f64(pane, "ySplit").unwrap_or(0.0) as u32;
            let cols = attr_f64(pane, "xSplit").unwrap_or(0.0) as u32;
            if rows + cols > 0 {
                sheet.freeze = Some([rows, cols]);
            }
        }
    }
    if let Some(f) = child(root, "sheetFormatPr") {
        if let Some(h) = attr_f64(f, "defaultRowHeight") {
            sheet.default_row_height = h;
        }
        sheet.default_col_width = attr_f64(f, "defaultColWidth").unwrap_or_else(|| attr_f64(f, "baseColWidth").map(|b| b + 0.43).unwrap_or(8.43));
    }
    if let Some(cols) = child(root, "cols") {
        for c in children(cols, "col") {
            let (Some(min), Some(max)) = (attr_u32(c, "min"), attr_u32(c, "max")) else { continue };
            if min == 0 {
                continue;
            }
            sheet.cols.push(ColInfo {
                min: min - 1,
                max: (max.max(min) - 1).min(16383),
                width: attr_f64(c, "width"),
                hidden: on(c, "hidden"),
                style: attr_u32(c, "style").filter(|s| *s != 0),
                outline: attr_u32(c, "outlineLevel").unwrap_or(0).min(7) as u8,
                collapsed: on(c, "collapsed"),
            });
        }
    }
    let mut shared: HashMap<String, (u32, u32, String)> = HashMap::new();
    let mut count = 0usize;
    if let Some(data) = child(root, "sheetData") {
        let mut next_row = 0u32;
        for r in children(data, "row") {
            let index = attr_u32(r, "r").map(|v| v.saturating_sub(1)).unwrap_or(next_row);
            next_row = index + 1;
            let mut row = Row {
                index,
                height: attr_f64(r, "ht").filter(|_| on(r, "customHeight") || r.attribute("ht").is_some()),
                hidden: on(r, "hidden"),
                style: on(r, "customFormat").then(|| attr_u32(r, "s")).flatten(),
                outline: attr_u32(r, "outlineLevel").unwrap_or(0).min(7) as u8,
                collapsed: on(r, "collapsed"),
                cells: Vec::new(),
            };
            let mut next_col = 0u32;
            for c in children(r, "c") {
                count += 1;
                if count > MAX_CELLS {
                    return Err("셀이 너무 많아(200만 개 넘음) 열 수 없습니다.".into());
                }
                let col = c.attribute("r").and_then(parse_ref).map(|(_, c)| c).unwrap_or(next_col);
                next_col = col + 1;
                let style = attr_u32(c, "s").unwrap_or(0);
                let v = child(c, "v").and_then(|v| v.text()).unwrap_or("");
                let mut sst_index = None;
                let mut rich = None;
                let value = match c.attribute("t") {
                    Some("s") => {
                        let i: usize = v.trim().parse().unwrap_or(usize::MAX);
                        match sst.get(i) {
                            Some((text, runs)) => {
                                sst_index = Some(i as u32);
                                rich = runs.clone();
                                CellValue::Text(text.clone())
                            }
                            None => CellValue::Empty,
                        }
                    }
                    Some("inlineStr") => {
                        let (text, runs) = child(c, "is").map(|is| rich_text(is, theme)).unwrap_or_default();
                        rich = runs;
                        CellValue::Text(text)
                    }
                    Some("str") => CellValue::Text(v.to_string()),
                    Some("b") => CellValue::Bool(v.trim() == "1"),
                    Some("e") => CellValue::Error(v.to_string()),
                    Some("d") => CellValue::Text(v.to_string()),
                    _ => match v.trim().parse::<f64>() {
                        Ok(n) => CellValue::Number(n),
                        Err(_) => CellValue::Empty,
                    },
                };
                // 수식: 공유 수식은 기준 셀 수식을 옮겨 이 셀 수식으로 푼다
                let mut formula = None;
                let mut array = None;
                let mut data_table = None;
                if let Some(f) = child(c, "f") {
                    let text = f.text().unwrap_or("").to_string();
                    match f.attribute("t") {
                        Some("shared") => {
                            let si = f.attribute("si").unwrap_or("").to_string();
                            if !text.is_empty() {
                                shared.insert(si, (index, col, text.clone()));
                                formula = Some(text);
                            } else if let Some((r0, c0, base)) = shared.get(&si) {
                                formula = Some(shift_formula(base, index as i64 - *r0 as i64, col as i64 - *c0 as i64));
                            }
                        }
                        Some("array") => {
                            array = f.attribute("ref").map(String::from);
                            formula = Some(text);
                        }
                        Some("dataTable") => {
                            data_table = f.attribute("ref").map(|area| DataTable { area: area.to_string(), r1: f.attribute("r1").map(String::from), r2: f.attribute("r2").map(String::from), two_d: on(f, "dt2D"), dtr: on(f, "dtr") });
                        }
                        _ => {
                            if !text.is_empty() {
                                formula = Some(text);
                            }
                        }
                    }
                }
                let formula = formula.map(|f| strip_xlfn(&f));
                if matches!(value, CellValue::Empty) && formula.is_none() && data_table.is_none() && style == 0 {
                    continue;
                }
                row.cells.push(Cell { col, value, formula, array, style, sst: sst_index, rich, data_table });
            }
            if !row.cells.is_empty() || row.height.is_some() || row.hidden || row.style.is_some() {
                sheet.rows.push(row);
            }
        }
    }
    sheet.rows.sort_by_key(|r| r.index);
    if let Some(m) = child(root, "mergeCells") {
        sheet.merges = children(m, "mergeCell").filter_map(|n| n.attribute("ref")).filter_map(parse_range).collect();
    }
    Ok(sheet)
}

// ───────── 조건부 서식 · 하이퍼링크 · 메모 · 데이터 유효성 ─────────

/// styles.xml의 차등 서식(dxf) 목록
fn parse_dxfs(xml: Option<&str>, theme: &Theme) -> Vec<CondStyle> {
    let Some(doc) = xml.and_then(|x| Document::parse(x).ok()) else { return vec![] };
    let Some(list) = child(doc.root_element(), "dxfs") else { return vec![] };
    children(list, "dxf")
        .map(|d| {
            let font = child(d, "font");
            let flag_of = |name: &str| font.and_then(|f| child(f, name)).map(|n| !matches!(n.attribute("val"), Some("0" | "false")));
            // dxf의 단색 채우기는 bgColor가 칠할 색이다
            let fill = child(d, "fill").and_then(|f| child(f, "patternFill")).and_then(|p| child(p, "bgColor").or_else(|| child(p, "fgColor"))).and_then(|c| color_of(c, theme));
            CondStyle {
                color: font.and_then(|f| child(f, "color")).and_then(|c| color_of(c, theme)),
                fill,
                bold: flag_of("b"),
                italic: flag_of("i"),
                underline: font.and_then(|f| child(f, "u")).map(|u| u.attribute("val") != Some("none")),
                strike: flag_of("strike"),
                num_fmt: child(d, "numFmt").and_then(|n| n.attribute("formatCode")).map(String::from),
            }
        })
        .collect()
}

fn ranges_of(sqref: &str) -> Vec<Range> {
    sqref.split_whitespace().filter_map(parse_range).collect()
}

const X14: &str = "http://schemas.microsoft.com/office/spreadsheetml/2009/9/main";
const XM: &str = "http://schemas.microsoft.com/office/excel/2006/main";

/// 시트 extLst의 스파크라인 묶음
fn read_sparklines(root: Node, theme: &Theme, sheet: &mut Sheet) {
    for g in root.descendants().filter(|n| n.has_tag_name((X14, "sparklineGroup"))) {
        let col = |name: &str| g.children().find(|c| c.has_tag_name((X14, name))).and_then(|c| color_of(c, theme));
        let flag = |name: &str| matches!(g.attribute(name), Some("1" | "true"));
        let items = g
            .descendants()
            .filter(|n| n.has_tag_name((X14, "sparkline")))
            .filter_map(|sp| {
                let f = sp.children().find(|c| c.has_tag_name((XM, "f")))?.text()?.to_string();
                let (row, col) = parse_ref(sp.children().find(|c| c.has_tag_name((XM, "sqref")))?.text()?.trim())?;
                Some(Sparkline { source: f, row, col })
            })
            .collect::<Vec<_>>();
        if items.is_empty() {
            continue;
        }
        sheet.sparklines.push(SparklineGroup {
            kind: g.attribute("type").unwrap_or("line").to_string(),
            color: col("colorSeries"),
            negative_color: col("colorNegative"),
            marker_color: col("colorMarkers"),
            markers: flag("markers"),
            high: flag("high"),
            low: flag("low"),
            first: flag("first"),
            last: flag("last"),
            negative: flag("negative"),
            items,
        });
    }
}

fn read_extras(root: Node, rels: &HashMap<String, super::docx::Rel>, dxfs: &[CondStyle], theme: &Theme, sheet: &mut Sheet) {
    read_sparklines(root, theme, sheet);
    for (raw, cf) in children(root, "conditionalFormatting").enumerate() {
        let ranges = ranges_of(cf.attribute("sqref").unwrap_or(""));
        if ranges.is_empty() {
            continue;
        }
        let rules = children(cf, "cfRule")
            .enumerate()
            .map(|(ri, r)| {
                let stops_of = |holder: Option<Node>| -> Vec<CondStop> {
                    let Some(h) = holder else { return vec![] };
                    let colors: Vec<Option<String>> = children(h, "color").map(|c| color_of(c, theme)).collect();
                    children(h, "cfvo")
                        .enumerate()
                        .map(|(i, v)| CondStop { kind: v.attribute("type").unwrap_or("min").to_string(), value: v.attribute("val").map(String::from), color: colors.get(i).cloned().flatten() })
                        .collect()
                };
                let icon = child(r, "iconSet");
                let mut stops = stops_of(child(r, "colorScale"));
                if icon.is_some() {
                    stops = stops_of(icon);
                }
                if let Some(bar) = child(r, "dataBar") {
                    stops = stops_of(Some(bar));
                    let color = child(bar, "color").and_then(|c| color_of(c, theme));
                    for s in &mut stops {
                        s.color = color.clone();
                    }
                }
                CondRule {
                    kind: r.attribute("type").unwrap_or("").to_string(),
                    operator: r.attribute("operator").map(String::from),
                    formulas: children(r, "formula").filter_map(|f| f.text()).map(String::from).collect(),
                    text: r.attribute("text").map(String::from),
                    style: attr_u32(r, "dxfId").and_then(|i| dxfs.get(i as usize)).cloned(),
                    priority: r.attribute("priority").and_then(|v| v.parse().ok()).unwrap_or(0),
                    stop: on(r, "stopIfTrue"),
                    rank: attr_u32(r, "rank"),
                    percent: on(r, "percent"),
                    bottom: on(r, "bottom"),
                    above: r.attribute("aboveAverage").map(|v| v != "0"),
                    stops,
                    icon_set: icon.map(|i| i.attribute("iconSet").unwrap_or("3TrafficLights1").to_string()),
                    reverse: icon.is_some_and(|i| on(i, "reverse")),
                    icon_only: icon.is_some_and(|i| i.attribute("showValue") == Some("0")),
                    raw: Some(ri as u32),
                    edited: false,
                }
            })
            .collect();
        sheet.conditional.push(CondFormat { ranges, rules, raw: Some(raw as u32) });
    }
    if let Some(list) = child(root, "hyperlinks") {
        for h in children(list, "hyperlink") {
            let Some(range) = h.attribute("ref").and_then(parse_range) else { continue };
            let url = h.attribute((R, "id")).and_then(|id| rels.get(id)).filter(|r| r.external).map(|r| r.target.clone());
            let location = h.attribute("location").map(String::from);
            if url.is_some() || location.is_some() {
                sheet.links.push(SheetLink { range, url, location });
            }
        }
    }
    if let Some(list) = child(root, "dataValidations") {
        for (raw, v) in children(list, "dataValidation").enumerate() {
            let ranges = ranges_of(v.attribute("sqref").unwrap_or(""));
            let kind = v.attribute("type").unwrap_or("none").to_string();
            if ranges.is_empty() {
                continue;
            }
            let text = |name: &'static str| children(v, name).next().and_then(|f| f.text()).map(String::from);
            let attr = |name: &str| v.attribute(name).map(String::from);
            sheet.validations.push(Validation {
                ranges,
                kind,
                source: text("formula1"),
                operator: attr("operator"),
                formula2: text("formula2"),
                allow_blank: on(v, "allowBlank"),
                error_style: attr("errorStyle"),
                error_title: attr("errorTitle"),
                error: attr("error"),
                prompt_title: attr("promptTitle"),
                prompt: attr("prompt"),
                raw: Some(raw as u32),
            });
        }
    }
    if let Some(af) = child(root, "autoFilter") {
        if let Some(range) = af.attribute("ref").and_then(parse_range) {
            let columns = children(af, "filterColumn")
                .filter_map(|fc| {
                    let col = attr_u32(fc, "colId")?;
                    let filters = child(fc, "filters")?;
                    Some(FilterColumn { col, values: children(filters, "filter").filter_map(|f| f.attribute("val")).map(String::from).collect(), blank: on(filters, "blank") })
                })
                .collect();
            sheet.auto_filter = Some(AutoFilter { range, columns });
        }
    }
}

/// cNvPr 의 이름 · 대체 텍스트
fn shape_names(holder: Node) -> (Option<String>, Option<String>) {
    let Some(c) = holder.descendants().find(|n| n.has_tag_name((XDR, "cNvPr"))) else { return (None, None) };
    let alt = c.attribute("descr").or_else(|| c.attribute("title")).filter(|v| !v.is_empty()).map(String::from);
    (c.attribute("name").map(String::from), alt)
}

/// xdr:sp · xdr:cxnSp → 도형 명세 (모양 · 채우기 · 선 · 글). 스타일 참조(fillRef · lnRef · fontRef)도 푼다
fn read_shape(sp: Node, theme: &Theme) -> ShapeSpec {
    fn a<'a, 'i>(n: Node<'a, 'i>, name: &str) -> Option<Node<'a, 'i>> {
        n.children().find(|c| c.has_tag_name((A, name)))
    }
    let connector = sp.tag_name().name() == "cxnSp";
    let text_box = sp.descendants().any(|n| n.is_element() && n.tag_name().name() == "cNvSpPr" && on(n, "txBox"));
    let sppr = sp.children().find(|n| n.is_element() && n.tag_name().name() == "spPr");
    let style = sp.children().find(|n| n.is_element() && n.tag_name().name() == "style");
    let mut s = ShapeSpec { prst: "rect".into(), text_box, connector, ..Default::default() };
    if let Some(p) = sppr {
        if let Some(g) = a(p, "prstGeom") {
            s.prst = g.attribute("prst").unwrap_or("rect").to_string();
        } else if a(p, "custGeom").is_some() {
            s.prst = "rect".into();
        }
        if let Some(x) = a(p, "xfrm") {
            s.rot = x.attribute("rot").and_then(|v| v.parse::<f64>().ok()).unwrap_or(0.0) / 60000.0;
            s.flip_h = on(x, "flipH");
            s.flip_v = on(x, "flipV");
        }
    }
    // 채우기: spPr 이 우선, 없으면 스타일의 fillRef
    let explicit_fill = sppr.and_then(|p| p.children().find(|c| c.is_element() && matches!(c.tag_name().name(), "solidFill" | "noFill" | "gradFill" | "pattFill" | "blipFill")));
    s.fill = match explicit_fill {
        Some(f) if f.tag_name().name() == "noFill" => None,
        Some(f) if f.tag_name().name() == "solidFill" => theme.color(f).map(|(c, _)| c),
        Some(f) if f.tag_name().name() == "gradFill" => f.descendants().find(|n| n.has_tag_name((A, "gs"))).and_then(|gs| theme.color(gs)).map(|(c, _)| c),
        Some(_) => Some("#D9D9D9".into()),
        None => style.and_then(|st| a(st, "fillRef")).filter(|r| r.attribute("idx") != Some("0")).and_then(|r| theme.color(r)).map(|(c, _)| c).filter(|_| !connector),
    };
    // 선
    let ln = sppr.and_then(|p| a(p, "ln"));
    let ln_ref = style.and_then(|st| a(st, "lnRef")).filter(|r| r.attribute("idx") != Some("0"));
    let ln_fill = ln.and_then(|l| l.children().find(|c| c.is_element() && matches!(c.tag_name().name(), "solidFill" | "noFill" | "gradFill")));
    s.line = match ln_fill {
        Some(f) if f.tag_name().name() == "noFill" => None,
        Some(f) => theme.color(f).map(|(c, _)| c),
        None => ln_ref.and_then(|r| theme.color(r)).map(|(c, _)| c),
    };
    s.line_width = ln.and_then(|l| attr_f64(l, "w")).map(|w| (w / 12700.0 * 100.0).round() / 100.0).or_else(|| ln_ref.map(|_| 0.75));
    s.dash = ln.and_then(|l| a(l, "prstDash")).and_then(|d| d.attribute("val")).filter(|v| *v != "solid").map(String::from);
    s.head = ln.and_then(|l| a(l, "headEnd")).and_then(|e| e.attribute("type")).filter(|v| *v != "none").map(String::from);
    s.tail = ln.and_then(|l| a(l, "tailEnd")).and_then(|e| e.attribute("type")).filter(|v| *v != "none").map(String::from);
    // 글
    // 수식 (a14:m 안 m:oMathPara)
    if let Some(m) = sp.descendants().find(|n| n.is_element() && n.tag_name().name() == "oMath") {
        s.mathml = Some(super::omml::to_mathml(m));
        let para = m.ancestors().find(|n| n.is_element() && n.tag_name().name() == "oMathPara").unwrap_or(m);
        let doc_text = para.document().input_text();
        s.omml = Some(doc_text[para.range()].to_string());
    }
    if let Some(tx) = sp.children().find(|n| n.is_element() && n.tag_name().name() == "txBody") {
        let paras: Vec<String> = tx.children().filter(|n| n.has_tag_name((A, "p"))).map(|p| p.descendants().filter(|n| n.has_tag_name((A, "t"))).filter_map(|t| t.text()).collect::<String>()).collect();
        let text = paras.join("\n");
        if !text.trim().is_empty() {
            s.text = Some(text);
        }
        s.anchor = a(tx, "bodyPr").and_then(|b| b.attribute("anchor")).map(String::from);
        s.align = tx.descendants().find(|n| n.has_tag_name((A, "pPr"))).and_then(|p| p.attribute("algn")).map(String::from);
        if let Some(rpr) = tx.descendants().find(|n| n.has_tag_name((A, "rPr")) || n.has_tag_name((A, "defRPr")) || n.has_tag_name((A, "endParaRPr"))) {
            s.font_size = attr_f64(rpr, "sz").map(|v| v / 100.0);
            s.bold = on(rpr, "b");
            s.italic = on(rpr, "i");
            s.underline = rpr.attribute("u").is_some_and(|u| u != "none");
            s.color = a(rpr, "solidFill").and_then(|f| theme.color(f)).map(|(c, _)| c);
            s.font = a(rpr, "ea").or_else(|| a(rpr, "latin")).and_then(|f| f.attribute("typeface")).filter(|t| !t.starts_with('+')).map(String::from);
        }
    }
    if s.color.is_none() {
        s.color = style.and_then(|st| a(st, "fontRef")).and_then(|r| theme.color(r)).map(|(c, _)| c);
    }
    s
}

/// SmartArt: 데이터 모델 → 레이아웃 · 글 목록, 그려 둔 도형 (diagramDrawing) → 도형들
fn read_smartart<Rd: Read + Seek>(zip: &mut ZipArchive<Rd>, drawing_rels: &HashMap<String, super::docx::Rel>, ids: Node, theme: &Theme) -> Option<SmartArt> {
    let dm = ids.attributes().find(|a| a.name() == "dm").map(|a| a.value().to_string())?;
    let data_path = drawing_rels.get(&dm)?.target.clone();
    let data = read_entry(zip, &data_path).ok()?;
    let doc = Document::parse(&data).ok()?;
    let el = |n: Node, name: &str| n.is_element() && n.tag_name().name() == name;
    let pts: Vec<Node> = doc.descendants().filter(|n| el(*n, "pt")).collect();
    let root = pts.iter().find(|p| p.attribute("type") == Some("doc"))?;
    let pr = root.children().find(|n| el(*n, "prSet"));
    let mut art = SmartArt {
        layout: pr.and_then(|p| p.attribute("loTypeId")).unwrap_or("urn:microsoft.com/office/officeart/2005/8/layout/default").to_string(),
        category: pr.and_then(|p| p.attribute("loCatId")).map(String::from),
        style: pr.and_then(|p| p.attribute("qsTypeId")).map(String::from),
        colors: pr.and_then(|p| p.attribute("csTypeId")).map(String::from),
        ..Default::default()
    };
    // 부모 → 자식 (parOf 연결, srcOrd 차례)
    let mut kids: HashMap<String, Vec<(u32, String)>> = HashMap::new();
    for c in doc.descendants().filter(|n| el(*n, "cxn")) {
        if c.attribute("type").is_some_and(|t| t != "parOf") {
            continue;
        }
        let (Some(src), Some(dst)) = (c.attribute("srcId"), c.attribute("destId")) else { continue };
        kids.entry(src.to_string()).or_default().push((attr_u32(c, "srcOrd").unwrap_or(0), dst.to_string()));
    }
    let text_of = |id: &str| -> Option<String> {
        let p = pts.iter().find(|p| p.attribute("modelId") == Some(id) && p.attribute("type").is_none_or(|t| t == "node"))?;
        let t = p.children().find(|n| el(*n, "t"));
        Some(t.map(|t| t.descendants().filter(|n| n.is_element() && n.tag_name().name() == "p").map(|p| p.descendants().filter(|n| n.is_element() && n.tag_name().name() == "t").filter_map(|x| x.text()).collect::<String>()).collect::<Vec<_>>().join(" ")).unwrap_or_default())
    };
    fn walk(id: &str, level: u32, kids: &HashMap<String, Vec<(u32, String)>>, text_of: &dyn Fn(&str) -> Option<String>, out: &mut Vec<SmartNode>, guard: &mut usize) {
        *guard += 1;
        if *guard > 2000 {
            return;
        }
        let mut list = kids.get(id).cloned().unwrap_or_default();
        list.sort_by_key(|x| x.0);
        for (_, child) in list {
            if let Some(text) = text_of(&child) {
                out.push(SmartNode { text, level });
                walk(&child, level + 1, kids, text_of, out, guard);
            }
        }
    }
    let mut guard = 0;
    walk(root.attribute("modelId").unwrap_or(""), 0, &kids, &text_of, &mut art.nodes, &mut guard);
    // 그려 둔 도형: dataModelExt relId → (그림 부분의) 관계
    if let Some(rel) = doc.descendants().find(|n| el(*n, "dataModelExt")).and_then(|n| n.attribute("relId")) {
        if let Some(target) = drawing_rels.get(rel).map(|r| r.target.clone()) {
            if let Ok(dx) = read_entry(zip, &target) {
                if let Ok(dd) = Document::parse(&dx) {
                    let shapes: Vec<(f64, f64, f64, f64, ShapeSpec)> = dd
                        .descendants()
                        .filter(|n| el(*n, "sp"))
                        .filter_map(|sp| {
                            let xf = sp.children().find(|n| el(*n, "spPr"))?.children().find(|n| el(*n, "xfrm"))?;
                            let off = xf.children().find(|n| el(*n, "off"))?;
                            let ext = xf.children().find(|n| el(*n, "ext"))?;
                            let mut shape = read_shape(sp, theme);
                            // dsp:txXfrm 대신 도형 전체에 글
                            if shape.font_size.is_none() {
                                shape.font_size = Some(11.0);
                            }
                            Some((attr_f64(off, "x")?, attr_f64(off, "y")?, attr_f64(ext, "cx")?, attr_f64(ext, "cy")?, shape))
                        })
                        .collect();
                    // 틀 크기는 파일에 없다: 왼쪽 · 위 여백만큼 오른쪽 · 아래에도 있다고 본다 (가운데 맞춤)
                    let min_x = shapes.iter().map(|s| s.0).fold(f64::INFINITY, f64::min).max(0.0);
                    let min_y = shapes.iter().map(|s| s.1).fold(f64::INFINITY, f64::min).max(0.0);
                    let w = shapes.iter().map(|s| s.0 + s.2).fold(1.0f64, f64::max) + if min_x.is_finite() { min_x } else { 0.0 };
                    let h = shapes.iter().map(|s| s.1 + s.3).fold(1.0f64, f64::max) + if min_y.is_finite() { min_y } else { 0.0 };
                    art.shapes = shapes.into_iter().map(|(x, y, cx, cy, shape)| GroupShape { x: x / w, y: y / h, w: cx / w, h: cy / h, shape }).collect();
                }
            }
        }
    }
    Some(art)
}

/// customXml 의 DataMashup (Power Query) → 쿼리 이름 · M 수식
fn read_mashup<Rd: Read + Seek>(zip: &mut ZipArchive<Rd>) -> Vec<Query> {
    let names: Vec<String> = zip.file_names().filter(|n| n.starts_with("customXml/item") && n.ends_with(".xml") && !n.contains("Props")).map(String::from).collect();
    for n in names {
        let Ok(mut f) = zip.by_name(&n) else { continue };
        let mut raw = Vec::new();
        if f.read_to_end(&mut raw).is_err() {
            continue;
        }
        drop(f);
        // UTF-16 으로 저장되는 경우가 많다
        let text = if raw.starts_with(&[0xFF, 0xFE]) {
            String::from_utf16_lossy(&raw[2..].chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect::<Vec<_>>())
        } else {
            String::from_utf8_lossy(&raw).into_owned()
        };
        let Some(start) = text.find("<DataMashup") else { continue };
        let Some(body_at) = text[start..].find('>').map(|e| start + e + 1) else { continue };
        let Some(end) = text[body_at..].find("</DataMashup>").map(|e| body_at + e) else { continue };
        let b64: String = text[body_at..end].chars().filter(|c| !c.is_whitespace()).collect();
        let Ok(bin) = base64::engine::general_purpose::STANDARD.decode(b64.as_bytes()) else { continue };
        if bin.len() < 8 {
            continue;
        }
        let size = u32::from_le_bytes([bin[4], bin[5], bin[6], bin[7]]) as usize;
        let Some(pkg) = bin.get(8..8 + size) else { continue };
        let Ok(mut inner) = ZipArchive::new(std::io::Cursor::new(pkg.to_vec())) else { continue };
        let Ok(m) = read_entry(&mut inner, "Formulas/Section1.m") else { continue };
        return split_section(&m);
    }
    Vec::new()
}

/// Section1.m → shared #"이름" = 수식; 들
fn split_section(m: &str) -> Vec<Query> {
    let mut out = Vec::new();
    for part in m.split("shared ").skip(1) {
        let Some((name, rest)) = part.split_once('=') else { continue };
        let name = name.trim().trim_start_matches('#').trim_matches('"').to_string();
        let formula = rest.trim().trim_end_matches(|c: char| c.is_whitespace() || c == ';').to_string();
        out.push(Query { name, formula });
    }
    out
}

/// VML 의 양식 컨트롤 (정규식으로: VML 은 XML 이 아닌 경우가 있다)
pub(crate) fn parse_controls(vml: &str) -> Vec<FormControl> {
    const KINDS: [&str; 10] = ["Button", "Checkbox", "Radio", "Drop", "List", "Scroll", "Spin", "Label", "GBox", "Edit"];
    let mut out = Vec::new();
    for chunk in vml.split("<v:shape ").skip(1) {
        let Some(end) = chunk.find("</v:shape>") else { continue };
        let body = &chunk[..end];
        let Some(kind) = body.split("ObjectType=\"").nth(1).and_then(|v| v.split('"').next()) else { continue };
        if !KINDS.contains(&kind) {
            continue;
        }
        let tag = |name: &str| -> Option<String> {
            let open = format!("<x:{name}>");
            let at = body.find(&open)? + open.len();
            let len = body[at..].find(&format!("</x:{name}>"))?;
            Some(body[at..at + len].trim().to_string())
        };
        let flag = |name: &str| body.contains(&format!("<x:{name}/>")) || body.contains(&format!("<x:{name}>"));
        let num = |name: &str| tag(name).and_then(|v| v.parse::<i64>().ok());
        let anchor: Vec<f64> = tag("Anchor").map(|a| a.split(',').filter_map(|v| v.trim().parse().ok()).collect()).unwrap_or_default();
        if anchor.len() < 8 {
            continue;
        }
        // 글: v:textbox 안 (태그를 빼고, <br> 은 줄 바꿈)
        let text = body.split("<v:textbox").nth(1).and_then(|t| t.split_once('>').map(|x| x.1)).and_then(|t| t.split("</v:textbox>").next()).map(|t| {
            // 원본 줄바꿈 · 들여쓰기는 VML 서식일 뿐 (글의 줄바꿈은 <br>)
            let t = t.replace(['\r', '\n'], " ").replace("<br>", "\n").replace("<br/>", "\n");
            let t = t.split('\n').map(|l| l.split_whitespace().collect::<Vec<_>>().join(" ")).collect::<Vec<_>>().join("\n");
            let mut plain = String::new();
            let mut inside = false;
            for ch in t.chars() {
                match ch {
                    '<' => inside = true,
                    '>' => inside = false,
                    _ if !inside => plain.push(ch),
                    _ => {}
                }
            }
            let plain = plain.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&amp;", "&");
            plain.split('\n').map(|l| l.trim()).collect::<Vec<_>>().join("\n").trim().replace("\n\n", "\n")
        });
        let id = chunk.split("id=\"_x0000_s").nth(1).and_then(|v| v.split('"').next()).and_then(|v| v.parse().ok());
        out.push(FormControl {
            kind: kind.to_string(),
            from: [anchor[0], anchor[1], anchor[2], anchor[3]],
            to: [anchor[4], anchor[5], anchor[6], anchor[7]],
            text: text.filter(|t| !t.is_empty()),
            macro_name: tag("FmlaMacro").map(|m| m.trim_start_matches("[0]!").to_string()),
            link: tag("FmlaLink"),
            range: tag("FmlaRange"),
            checked: num("Checked").unwrap_or(0) as u32,
            sel: num("Sel").unwrap_or(0) as u32,
            min: num("Min"),
            max: num("Max"),
            val: num("Val"),
            inc: num("Inc"),
            page: num("Page"),
            horiz: flag("Horiz"),
            first_button: flag("FirstButton"),
            drop_lines: num("DropLines").map(|v| v as u32),
            shape_id: id,
        });
    }
    out
}

/// threadedComments → 스레드 (첫 메모 + 답글)
fn parse_threads(xml: &str, persons: &[Person]) -> Vec<CommentThread> {
    let Ok(doc) = Document::parse(xml) else { return vec![] };
    let mut out: Vec<CommentThread> = Vec::new();
    for c in doc.descendants().filter(|n| n.is_element() && n.tag_name().name() == "threadedComment") {
        let Some((row, col)) = c.attribute("ref").and_then(parse_ref) else { continue };
        let person_id = c.attribute("personId").unwrap_or("").to_string();
        let item = ThreadComment {
            id: c.attribute("id").unwrap_or("").to_string(),
            author: persons.iter().find(|p| p.id == person_id).map(|p| p.name.clone()).unwrap_or_default(),
            person_id,
            date: c.attribute("dT").unwrap_or("").to_string(),
            text: c.children().find(|n| n.is_element() && n.tag_name().name() == "text").and_then(|t| t.text()).unwrap_or("").to_string(),
        };
        match c.attribute("parentId") {
            Some(parent) => {
                if let Some(t) = out.iter_mut().find(|t| t.id == parent) {
                    t.comments.push(item);
                }
            }
            None => out.push(CommentThread { row, col, id: item.id.clone(), done: on(c, "done"), comments: vec![item] }),
        }
    }
    out
}

/// docProps/core.xml → 문서 속성
fn read_core_props<Rd: Read + Seek>(zip: &mut ZipArchive<Rd>) -> Option<DocProps> {
    let root_rels = read_rels(zip, "");
    let path = root_rels.values().find(|r| r.kind.ends_with("/core-properties")).map(|r| r.target.clone()).unwrap_or_else(|| "docProps/core.xml".into());
    let xml = read_entry(zip, &path).ok()?;
    let doc = Document::parse(&xml).ok()?;
    let get = |name: &str| doc.descendants().find(|n| n.is_element() && n.tag_name().name() == name).and_then(|n| n.text()).map(|t| t.trim().to_string()).filter(|t| !t.is_empty());
    Some(DocProps {
        title: get("title"),
        subject: get("subject"),
        creator: get("creator"),
        keywords: get("keywords"),
        description: get("description"),
        category: get("category"),
        last_modified_by: get("lastModifiedBy"),
        created: get("created"),
        modified: get("modified"),
    })
}

/// pivotTableN.xml (+ 캐시 정의) → 피벗 테이블
fn read_pivot<Rd: Read + Seek>(zip: &mut ZipArchive<Rd>, part: &str, sheet_name: &str) -> Option<PivotTable> {
    let xml = read_entry(zip, part).ok()?;
    let doc = Document::parse(&xml).ok()?;
    let t = doc.root_element();
    let loc = parse_range(child(t, "location")?.attribute("ref")?)?;
    let rels = read_rels(zip, part);
    let cache_path = rels.values().find(|r| r.kind.ends_with("/pivotCacheDefinition"))?.target.clone();
    let cx = read_entry(zip, &cache_path).ok()?;
    let cdoc = Document::parse(&cx).ok()?;
    let croot = cdoc.root_element();
    let ws = child(croot, "cacheSource").and_then(|c| child(c, "worksheetSource"))?;
    let src_sheet = ws.attribute("sheet").unwrap_or(sheet_name);
    let src_ref = ws.attribute("ref")?;
    let quote = |n: &str| if n.chars().all(|c| c.is_alphanumeric() || c == '_' || c == '.') && !n.is_empty() { n.to_string() } else { format!("'{}'", n.replace('\'', "''")) };
    let fields: Vec<(String, Vec<String>)> = child(croot, "cacheFields")
        .map(|cf| {
            children(cf, "cacheField")
                .map(|f| {
                    // 날짜 항목은 일련번호 글로 (화면 쪽 값과 같게)
                    let items = child(f, "sharedItems")
                        .map(|si| {
                            si.children()
                                .filter(|n| n.is_element())
                                .map(|n| {
                                    let v = n.attribute("v").unwrap_or("");
                                    if n.tag_name().name() == "d" {
                                        iso_serial(v).map(num_key).unwrap_or_else(|| v.to_string())
                                    } else {
                                        v.to_string()
                                    }
                                })
                                .collect()
                        })
                        .unwrap_or_default();
                    (f.attribute("name").unwrap_or("").to_string(), items)
                })
                .collect()
        })
        .unwrap_or_default();
    let name_of = |x: i64| -> Option<String> { if x < 0 { None } else { fields.get(x as usize).map(|f| f.0.clone()) } };
    let fields_of = |list: &str| -> Vec<String> { child(t, list).map(|l| children(l, "field").filter_map(|f| f.attribute("x")?.parse::<i64>().ok()).filter_map(name_of).collect()).unwrap_or_default() };
    let pivot_fields: Vec<Node> = child(t, "pivotFields").map(|p| children(p, "pivotField").collect()).unwrap_or_default();
    let filters: Vec<PivotFilter> = child(t, "pageFields")
        .map(|pf| {
            children(pf, "pageField")
                .filter_map(|p| {
                    let fld = p.attribute("fld")?.parse::<usize>().ok()?;
                    let field = fields.get(fld)?.0.clone();
                    // item: 피벗 필드 항목 번호 → 공유 항목
                    let item = p.attribute("item").and_then(|i| i.parse::<usize>().ok()).and_then(|i| {
                        let pf = pivot_fields.get(fld)?;
                        let it = child(*pf, "items").and_then(|its| children(its, "item").nth(i))?;
                        let x = it.attribute("x")?.parse::<usize>().ok()?;
                        fields.get(fld)?.1.get(x).cloned()
                    });
                    Some(PivotFilter { field, item })
                })
                .collect()
        })
        .unwrap_or_default();
    let values = child(t, "dataFields")
        .map(|d| {
            children(d, "dataField")
                .filter_map(|f| {
                    let fld = f.attribute("fld")?.parse::<usize>().ok()?;
                    let func = match f.attribute("subtotal").unwrap_or("sum") {
                        "count" | "countNums" => "count",
                        "average" => "average",
                        "max" => "max",
                        "min" => "min",
                        "product" => "product",
                        _ => "sum",
                    };
                    Some(PivotValue { field: fields.get(fld)?.0.clone(), func: func.into(), name: f.attribute("name").map(String::from) })
                })
                .collect()
        })
        .unwrap_or_default();
    // 숨긴 항목 (h="1")
    let hidden: Vec<PivotItems> = pivot_fields
        .iter()
        .enumerate()
        .filter_map(|(i, pf)| {
            let items: Vec<String> = child(*pf, "items")?
                .children()
                .filter(|n| n.has_tag_name((S, "item")) && on(*n, "h"))
                .filter_map(|n| n.attribute("x")?.parse::<usize>().ok())
                .filter_map(|x| fields.get(i)?.1.get(x).cloned())
                .collect();
            (!items.is_empty()).then(|| PivotItems { field: fields.get(i).map(|f| f.0.clone()).unwrap_or_default(), items })
        })
        .collect();
    // 날짜 기간 필터 (시간 표시 막대)
    let date_filter = child(t, "filters").and_then(|fs| {
        children(fs, "filter").find(|f| f.attribute("type") == Some("dateBetween")).and_then(|f| {
            let field = fields.get(f.attribute("fld")?.parse::<usize>().ok()?)?.0.clone();
            let cf: Vec<Node> = f.descendants().filter(|n| n.is_element() && n.tag_name().name() == "customFilter").collect();
            let val = |op: &str| cf.iter().find(|n| n.attribute("operator") == Some(op)).and_then(|n| n.attribute("val")?.parse::<f64>().ok());
            Some(PivotDateFilter { field, start: val("greaterThanOrEqual")?, end: val("lessThanOrEqual")? })
        })
    });
    let cache_id = cdoc.descendants().find(|n| n.is_element() && n.tag_name().name() == "pivotCacheDefinition" && *n != croot).and_then(|n| attr_u32(n, "pivotCacheId"));
    let filter_area = (!filters.is_empty() && loc.r1 >= 1 + filters.len() as u32).then(|| Range { r1: loc.r1 - 1 - filters.len() as u32, c1: loc.c1, r2: loc.r1 - 2, c2: loc.c1 + 1 });
    Some(PivotTable {
        name: t.attribute("name").unwrap_or("피벗 테이블").to_string(),
        source: format!("{}!{}", quote(src_sheet), src_ref),
        row: loc.r1,
        col: loc.c1,
        rows: fields_of("rowFields"),
        cols: fields_of("colFields"),
        values,
        filters,
        style: child(t, "pivotTableStyleInfo").and_then(|s| s.attribute("name")).map(String::from),
        filter_area,
        area: Some(loc),
        raw: Some(part.to_string()),
        edited: false,
        hidden,
        date_filter,
        cache_id,
    })
}

/// "2024-01-15T00:00:00" → 일련번호 (1900 체계)
pub(crate) fn iso_serial(v: &str) -> Option<f64> {
    let (date, time) = v.split_once('T').unwrap_or((v, ""));
    let mut it = date.split('-');
    let y: i64 = it.next()?.parse().ok()?;
    let m: i64 = it.next()?.parse().ok()?;
    let d: i64 = it.next()?.parse().ok()?;
    // 1970-01-01 기준 일 수 (Howard Hinnant 의 civil 계산)
    let (yy, mm) = if m <= 2 { (y - 1, m + 9) } else { (y, m - 3) };
    let era = yy.div_euclid(400);
    let yoe = yy - era * 400;
    let doy = (153 * mm + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146097 + doe - 719468;
    let mut t = 0.0;
    for (k, part) in time.split(':').enumerate().take(3) {
        if let Ok(n) = part.parse::<f64>() {
            t += n * [3600.0, 60.0, 1.0][k];
        }
    }
    Some((days + 25569) as f64 + t / 86400.0)
}

/// 일련번호 → "2024-01-15T00:00:00"
pub(crate) fn serial_iso(serial: f64) -> String {
    let days = serial.floor() as i64 - 25569;
    let secs = ((serial - serial.floor()) * 86400.0).round() as i64;
    let z = days + 719468;
    let era = z.div_euclid(146097);
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}", secs / 3600, secs / 60 % 60, secs % 60)
}

/// 숫자 → 항목 글 (화면 쪽 String(n) 과 같게)
pub(crate) fn num_key(n: f64) -> String {
    if n.fract() == 0.0 && n.abs() < 1e15 {
        format!("{}", n as i64)
    } else {
        format!("{n}")
    }
}

/// tableN.xml → 표
fn parse_table(xml: &str, part: &str) -> Option<SheetTable> {
    let doc = Document::parse(xml).ok()?;
    let t = doc.root_element();
    let range = parse_range(t.attribute("ref")?)?;
    let info = child(t, "tableStyleInfo");
    let flag = |n: &str| info.is_some_and(|i| on(i, n));
    Some(SheetTable {
        name: t.attribute("displayName").or_else(|| t.attribute("name")).unwrap_or("").to_string(),
        id: attr_u32(t, "id").unwrap_or(0),
        range,
        header: t.attribute("headerRowCount") != Some("0"),
        totals: attr_u32(t, "totalsRowCount").unwrap_or(0) > 0,
        style: info.and_then(|i| i.attribute("name")).map(String::from),
        banded_rows: flag("showRowStripes"),
        banded_cols: flag("showColumnStripes"),
        first_col: flag("showFirstColumn"),
        last_col: flag("showLastColumn"),
        columns: child(t, "tableColumns").map(|c| children(c, "tableColumn").map(|x| x.attribute("name").unwrap_or("").to_string()).collect()).unwrap_or_default(),
        filter: child(t, "autoFilter").is_some(),
        raw: Some(part.to_string()),
        connection_id: None,
        filter_columns: child(t, "autoFilter")
            .map(|af| {
                children(af, "filterColumn")
                    .filter_map(|fc| {
                        let f = child(fc, "filters")?;
                        Some(FilterColumn { col: attr_u32(fc, "colId")?, values: children(f, "filter").filter_map(|v| v.attribute("val")).map(String::from).collect(), blank: on(f, "blank") })
                    })
                    .collect()
            })
            .unwrap_or_default(),
        filters_edited: false,
    })
}

/// comments.xml → 메모들
fn parse_comments(xml: &str) -> Vec<SheetNote> {
    let Ok(doc) = Document::parse(xml) else { return vec![] };
    let root = doc.root_element();
    let authors: Vec<String> = child(root, "authors").map(|a| children(a, "author").map(|n| n.text().unwrap_or("").to_string()).collect()).unwrap_or_default();
    let Some(list) = child(root, "commentList") else { return vec![] };
    children(list, "comment")
        .filter_map(|c| {
            let (row, col) = parse_ref(c.attribute("ref")?)?;
            let text: String = c.descendants().filter(|n| n.has_tag_name((S, "t"))).filter_map(|t| t.text()).collect();
            let author = attr_u32(c, "authorId").and_then(|i| authors.get(i as usize)).cloned().unwrap_or_default();
            Some(SheetNote { row, col, author, text })
        })
        .collect()
}

// ───────── 그림 · 차트 ─────────

const EMU_PER_PX: f64 = 9525.0;

fn read_drawing<Rd: Read + Seek>(zip: &mut ZipArchive<Rd>, path: &str, theme: &Theme, sheet: &mut Sheet, images: &mut HashMap<String, String>) {
    let Ok(xml) = read_entry(zip, path) else { return };
    let Ok(doc) = Document::parse(&xml) else { return };
    let rels = read_rels(zip, path);
    let marker = |n: Option<Node>| -> Option<[f64; 4]> {
        let n = n?;
        let v = |name: &str| n.children().find(|c| c.has_tag_name((XDR, name))).and_then(|c| c.text()).and_then(|t| t.trim().parse::<f64>().ok()).unwrap_or(0.0);
        Some([v("col"), v("colOff") / EMU_PER_PX, v("row"), v("rowOff") / EMU_PER_PX])
    };
    for (raw, anchor) in doc.root_element().children().filter(|n| n.is_element()).enumerate() {
        let kind = anchor.tag_name().name();
        if !matches!(kind, "twoCellAnchor" | "oneCellAnchor" | "absoluteAnchor") {
            continue;
        }
        let x = |name: &str| anchor.children().find(|c| c.has_tag_name((XDR, name)));
        let Some(from) = marker(x("from")).or_else(|| x("pos").map(|_| [0.0, 0.0, 0.0, 0.0])) else { continue };
        let to = marker(x("to"));
        let size = x("ext").map(|e| [attr_f64(e, "cx").unwrap_or(0.0) / EMU_PER_PX, attr_f64(e, "cy").unwrap_or(0.0) / EMU_PER_PX]);
        // 그림
        let key = if let Some(blip) = anchor.descendants().find(|n| n.has_tag_name((A, "blip"))) {
            let Some(target) = blip.attribute((R, "embed")).and_then(|id| rels.get(id)).map(|r| r.target.clone()) else { continue };
            let key = format!("xlsx:{target}");
            if !images.contains_key(&key) {
                let mut bytes = Vec::new();
                if let Ok(mut f) = zip.by_name(&target) {
                    let _ = f.read_to_end(&mut bytes);
                }
                let ext = target.rsplit('.').next().unwrap_or("png").to_ascii_lowercase();
                let url = match ext.as_str() {
                    "emf" | "wmf" => super::metafile::to_svg_url(&bytes),
                    "jpg" | "jpeg" => Some(format!("data:image/jpeg;base64,{}", base64::engine::general_purpose::STANDARD.encode(&bytes))),
                    "gif" | "bmp" | "png" | "webp" => Some(format!("data:image/{ext};base64,{}", base64::engine::general_purpose::STANDARD.encode(&bytes))),
                    _ => None,
                };
                let Some(url) = url else { continue };
                images.insert(key.clone(), url);
            }
            key
        } else if let Some(chart) = anchor.descendants().find(|n| n.has_tag_name((C, "chart"))) {
            // 차트: SVG 그림으로
            let Some(target) = chart.attribute((R, "id")).and_then(|id| rels.get(id)).map(|r| r.target.clone()) else { continue };
            let key = format!("chart:{target}");
            if !images.contains_key(&key) {
                let Ok(cx) = read_entry(zip, &target) else { continue };
                let (w, h) = match (to, size) {
                    (_, Some([w, h])) if w > 0.0 => (w * 0.75, h * 0.75),
                    _ => (480.0 * 0.75, 288.0 * 0.75),
                };
                let Some(svg) = chart::to_svg(&cx, w, h, &|holder| theme.color(holder).map(|(c, _)| c)) else { continue };
                images.insert(key.clone(), format!("data:image/svg+xml;base64,{}", base64::engine::general_purpose::STANDARD.encode(svg)));
            }
            key
        } else if let Some(sp) = anchor.children().find(|n| n.has_tag_name((XDR, "sp")) || n.has_tag_name((XDR, "cxnSp"))) {
            // 도형 · 텍스트 상자 · 선
            let shape = read_shape(sp, theme);
            let (name, alt) = shape_names(sp);
            sheet.pictures.push(SheetPicture { image: String::new(), from, to: if kind == "twoCellAnchor" { to } else { None }, size, raw: Some(raw as u32), shape: Some(shape), name, alt, ..Default::default() });
            continue;
        } else if let Some(sl) = anchor.descendants().find(|n| n.is_element() && n.tag_name().name() == "slicer" && n.tag_name().namespace().is_some_and(|ns| ns.contains("/slicer"))) {
            sheet.pictures.push(SheetPicture { image: String::new(), from, to: if kind == "twoCellAnchor" { to } else { None }, size, raw: Some(raw as u32), slicer: sl.attribute("name").map(String::from), ..Default::default() });
            continue;
        } else if let Some(ids) = anchor.descendants().find(|n| n.is_element() && n.tag_name().name() == "relIds" && n.tag_name().namespace().is_some_and(|ns| ns.ends_with("/diagram"))) {
            // SmartArt
            let smartart = read_smartart(zip, &rels, ids, theme);
            let holder = anchor.children().find(|n| n.is_element() && !matches!(n.tag_name().name(), "from" | "to" | "ext" | "pos" | "clientData"));
            let (name, alt) = holder.map(shape_names).unwrap_or_default();
            sheet.pictures.push(SheetPicture { image: String::new(), from, to: if kind == "twoCellAnchor" { to } else { None }, size, raw: Some(raw as u32), opaque: smartart.is_none(), smartart, name, alt, ..Default::default() });
            continue;
        } else if let Some(tl) = anchor.descendants().find(|n| n.is_element() && n.tag_name().name() == "timeslicer") {
            sheet.pictures.push(SheetPicture { image: String::new(), from, to: if kind == "twoCellAnchor" { to } else { None }, size, raw: Some(raw as u32), timeline: tl.attribute("name").map(String::from), ..Default::default() });
            continue;
        } else {
            // 그룹 · OLE 개체 등: 차례만 지킨다
            sheet.pictures.push(SheetPicture { image: String::new(), from, to: if kind == "twoCellAnchor" { to } else { None }, size, raw: Some(raw as u32), opaque: true, ..Default::default() });
            continue;
        };
        let chart = key.strip_prefix("chart:").and_then(|t| read_entry(zip, t).ok()).and_then(|cx| chart::to_spec(&cx, &|holder| theme.color(holder).map(|(c, _)| c)));
        let holder = anchor.children().find(|n| n.is_element() && !matches!(n.tag_name().name(), "from" | "to" | "ext" | "pos" | "clientData"));
        let (name, alt) = holder.map(shape_names).unwrap_or_default();
        let mut embedded = |id: &str, key_prefix: &str, mime: &str, images: &mut HashMap<String, String>| -> Option<String> {
            let target = rels.get(id)?.target.clone();
            let key = format!("{key_prefix}{target}");
            if !images.contains_key(&key) {
                let mut bytes = Vec::new();
                zip.by_name(&target).ok()?.read_to_end(&mut bytes).ok()?;
                images.insert(key.clone(), format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(&bytes)));
            }
            Some(key)
        };
        // SVG 그림 (blip 확장 asvg:svgBlip)
        let svg = anchor.descendants().find(|n| n.is_element() && n.tag_name().name() == "svgBlip").and_then(|b| b.attribute((R, "embed"))).and_then(|id| embedded(id, "xlsx:", "image/svg+xml", images));
        // 3D 모델 (am3d:model3d, 대체 그림은 위 blip)
        let model3d = anchor.descendants().find(|n| n.is_element() && n.tag_name().name() == "model3d").and_then(|m| {
            let glb = m.attribute((R, "embed")).and_then(|id| embedded(id, "glb:", "model/gltf-binary", images))?;
            let rot = m.descendants().find(|n| n.is_element() && n.tag_name().name() == "rot");
            let deg = |a: &str| rot.and_then(|r| attr_f64(r, a)).unwrap_or(0.0) / 60000.0;
            Some(Model3d { glb, rot: [deg("ax"), deg("ay"), deg("az")], ..Default::default() })
        });
        sheet.pictures.push(SheetPicture { image: key, from, to: if kind == "twoCellAnchor" { to } else { None }, size, raw: Some(raw as u32), moved: false, chart, name, alt, svg, model3d, ..Default::default() });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;
    use std::path::Path;

    fn sample() -> Vec<u8> {
        std::fs::read(Path::new(env!("CARGO_MANIFEST_DIR")).join("../test_file/sample.xlsx")).unwrap()
    }

    #[test]
    fn refs() {
        assert_eq!(parse_ref("A1"), Some((0, 0)));
        assert_eq!(parse_ref("$AB$12"), Some((11, 27)));
        assert_eq!(col_name(0), "A");
        assert_eq!(col_name(25), "Z");
        assert_eq!(col_name(26), "AA");
        assert_eq!(col_name(16383), "XFD");
        assert_eq!(parse_range("B2:A1"), Some(Range { r1: 0, c1: 0, r2: 1, c2: 1 }));
    }

    #[test]
    fn shifts_shared_formulas() {
        assert_eq!(shift_formula("D2*E2", 1, 0), "D3*E3");
        assert_eq!(shift_formula("SUM($A$1:B2)+LOG10(C3)", 2, 1), "SUM($A$1:C4)+LOG10(D5)");
        assert_eq!(shift_formula("\"A1\"&'My Sheet'!A1&Sheet2!$B1", 1, 1), "\"A1\"&'My Sheet'!B2&Sheet2!$B2");
        assert_eq!(shift_formula("A1", -1, 0), "#REF!");
    }

    #[test]
    fn reads_sample_xlsx() {
        let wb = read_from(Cursor::new(sample())).unwrap();
        assert_eq!(wb.sheets.len(), 2);
        let s = &wb.sheets[0];
        assert_eq!(s.name, "매출");
        let f2 = s.rows.iter().find(|r| r.index == 1).unwrap().cells.iter().find(|c| c.col == 5).unwrap();
        assert_eq!(f2.formula.as_deref(), Some("D2*E2"));
        assert!(matches!(f2.value, CellValue::Number(v) if v == 12900000.0));
        assert_eq!(wb.styles[f2.style as usize].num_fmt, "#,##0");
        let a1 = &s.rows[0].cells[0];
        assert!(matches!(&a1.value, CellValue::Text(t) if t == "월"));
    }

    /// 실제 XLSX 파일들이 오류 없이 읽히는지 (OMNIDOC_XLSX_DIR)
    #[test]
    #[ignore]
    fn real_files() {
        let dir = std::env::var("OMNIDOC_XLSX_DIR").expect("OMNIDOC_XLSX_DIR");
        for e in std::fs::read_dir(dir).unwrap().flatten() {
            let p = e.path();
            if p.extension().is_some_and(|x| x.eq_ignore_ascii_case("xlsx")) {
                let wb = read_from(Cursor::new(std::fs::read(&p).unwrap())).unwrap_or_else(|e| panic!("{p:?}: {e}"));
                let cells: usize = wb.sheets.iter().map(|s| s.rows.iter().map(|r| r.cells.len()).sum::<usize>()).sum();
                println!("{:?}: 시트 {} 셀 {} 모양 {} 그림 {}", p.file_name().unwrap(), wb.sheets.len(), cells, wb.styles.len(), wb.images.len());
            }
        }
    }

    /// 미리보기(브라우저)용 예제: test_file/sample.xlsx → src/dev/sample-xlsx.json
    #[test]
    #[ignore]
    fn export_preview_fixture() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("..");
        let mut wb = read_from(Cursor::new(std::fs::read(root.join("test_file/sample.xlsx")).unwrap())).unwrap();
        wb.source = Some(2);
        std::fs::write(root.join("src/dev/sample-xlsx.json"), serde_json::to_string(&wb).unwrap()).unwrap();
    }

    /// 임의의 XLSX를 JSON으로 (OMNIDOC_EXPORT_SRC · OMNIDOC_EXPORT_DST)
    #[test]
    #[ignore]
    fn export_json() {
        let src = std::env::var("OMNIDOC_EXPORT_SRC").expect("OMNIDOC_EXPORT_SRC");
        let dst = std::env::var("OMNIDOC_EXPORT_DST").expect("OMNIDOC_EXPORT_DST");
        let mut wb = read_from(Cursor::new(std::fs::read(src).unwrap())).unwrap();
        wb.source = Some(1);
        std::fs::write(dst, serde_json::to_string(&wb).unwrap()).unwrap();
    }
}
