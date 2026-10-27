//! 고친 통합 문서를 XLSX로 저장한다.
//!
//! 원본 패키지를 그대로 옮기고 바뀐 부분만 새로 쓴다.
//! - 고친 시트: 셀 데이터(sheetData) · 열 너비(cols) · 병합(mergeCells) · 틀 고정을 모델에서 새로 쓰고,
//!   나머지(조건부 서식 · 데이터 유효성 · 인쇄 설정 · 그림 …)는 원본 XML을 두되 행 · 열을 넣고 지운 만큼 범위를 옮긴다.
//! - 편집으로 만들거나 지운 자동 필터 · 조건부 서식 · 데이터 유효성 · 메모는 모델에서 새로 쓴다
//!   (원본에 있던 요소는 원본 XML을 두고 범위 · 우선순위만 바꾸고, 새 조건부 서식 모양은 dxfs 뒤에 붙인다).
//! - 공유 문자열: 원본 항목은 그대로, 새 글만 뒤에 붙인다.
//! - 스타일: 원본 cellXfs는 그대로, 편집으로 만든 모양만 글꼴 · 채우기 · 테두리 · 숫자 모양과 함께 붙인다.
//! - workbook.xml: 시트 목록(이름 · 순서 · 숨김) · 정의된 이름 · 활성 시트, 다시 계산 표시(fullCalcOnLoad).
//! - 수식을 고쳤으면 calcChain.xml을 지운다 (Excel이 다시 만든다).

use super::chart;
use super::docx::{read_entry, read_rels, rels_path, REL};
use super::xlsx::{add_xlfn, builtin_format, cell_ref, parse_range, range_ref, serial_iso, strip_xlfn, workbook_path, S};
use crate::workbook::*;
use roxmltree::Document;
use std::collections::HashMap;
use std::io::{Cursor, Write};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

const R: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const WORKSHEET_TYPE: &str = "application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml";

fn escape(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

fn escape_attr(s: &str) -> String {
    escape(s).replace('"', "&quot;")
}

/// XML 글 안 <tag ...>…</tag> (또는 <tag/>) 범위 [시작, 끝)
fn find_element(xml: &str, tag: &str, from: usize) -> Option<(usize, usize)> {
    let open = format!("<{tag}");
    let mut search = from;
    loop {
        let at = search + xml[search..].find(&open)?;
        let next = xml.as_bytes().get(at + open.len()).copied().unwrap_or(b'>');
        if !(next == b' ' || next == b'>' || next == b'/' || next == b'\n' || next == b'\r' || next == b'\t') {
            search = at + 1;
            continue;
        }
        let tag_end = at + xml[at..].find('>')?;
        if xml[..tag_end].ends_with('/') {
            return Some((at, tag_end + 1));
        }
        // 같은 이름 요소가 안에 겹칠 수 있으면 깊이를 센다
        let close = format!("</{tag}>");
        let mut depth = 1;
        let mut i = tag_end + 1;
        while depth > 0 {
            let next_open = xml[i..].find(&open).map(|p| p + i);
            let next_close = xml[i..].find(&close).map(|p| p + i)?;
            match next_open {
                Some(o) if o < next_close => {
                    let ch = xml.as_bytes().get(o + open.len()).copied().unwrap_or(b'>');
                    let te = o + xml[o..].find('>')?;
                    if (ch == b' ' || ch == b'>' || ch == b'\n' || ch == b'\t' || ch == b'\r') && !xml[..te].ends_with('/') {
                        depth += 1;
                    }
                    i = te + 1;
                }
                _ => {
                    depth -= 1;
                    i = next_close + close.len();
                }
            }
        }
        return Some((at, i));
    }
}

/// 태그 안 속성 값을 바꾸거나 더한다 (start..end가 여는 태그)
fn set_attr(tag: &str, name: &str, value: &str) -> String {
    let key = format!(" {name}=\"");
    if let Some(at) = tag.find(&key) {
        let start = at + key.len();
        let end = start + tag[start..].find('"').unwrap_or(0);
        return format!("{}{}{}", &tag[..start], escape_attr(value), &tag[end..]);
    }
    let close = if tag.ends_with("/>") { tag.len() - 2 } else { tag.len() - 1 };
    format!("{} {name}=\"{}\"{}", &tag[..close], escape_attr(value), &tag[close..])
}

fn remove_attr(tag: &str, name: &str) -> String {
    let key = format!(" {name}=\"");
    if let Some(at) = tag.find(&key) {
        let start = at + key.len();
        let end = start + tag[start..].find('"').unwrap_or(0) + 1;
        return format!("{}{}", &tag[..at], &tag[end..]);
    }
    tag.to_string()
}

/// 요소의 여는 태그 범위 [시작, 끝)
fn open_tag(xml: &str, at: usize) -> (usize, usize) {
    let end = at + xml[at..].find('>').map(|e| e + 1).unwrap_or(0);
    (at, end)
}

// ───────── 공유 문자열 ─────────

struct Sst {
    /// 원본 항목 글 (서식 없는 글)
    texts: Vec<String>,
    lookup: HashMap<String, u32>,
    added: Vec<String>,
}

impl Sst {
    fn read(xml: Option<&str>) -> Sst {
        let mut s = Sst { texts: vec![], lookup: HashMap::new(), added: vec![] };
        let Some(doc) = xml.and_then(|x| Document::parse(x).ok()) else { return s };
        for si in doc.root_element().children().filter(|n| n.has_tag_name((S, "si"))) {
            let rich = si.children().any(|n| n.has_tag_name((S, "r")));
            let text: String = if rich {
                si.children().filter(|n| n.has_tag_name((S, "r"))).flat_map(|r| r.children().filter(|t| t.has_tag_name((S, "t"))).filter_map(|t| t.text())).collect()
            } else {
                si.children().find(|n| n.has_tag_name((S, "t"))).and_then(|t| t.text()).unwrap_or("").to_string()
            };
            let i = s.texts.len() as u32;
            if !rich {
                s.lookup.entry(text.clone()).or_insert(i);
            }
            s.texts.push(text);
        }
        s
    }

    /// 글의 번호: 원본 번호가 그대로면 그것(글자 서식 보존), 아니면 같은 글 또는 새 항목
    fn index(&mut self, text: &str, original: Option<u32>) -> u32 {
        if let Some(i) = original.filter(|&i| self.texts.get(i as usize).is_some_and(|t| t == text)) {
            return i;
        }
        if let Some(&i) = self.lookup.get(text) {
            return i;
        }
        let i = (self.texts.len() + self.added.len()) as u32;
        self.added.push(text.to_string());
        self.lookup.insert(text.to_string(), i);
        i
    }

    fn write(&self, original: Option<&str>) -> String {
        let items: String = self.added.iter().map(|t| format!(r#"<si><t xml:space="preserve">{}</t></si>"#, escape(t))).collect();
        let total = self.texts.len() + self.added.len();
        match original {
            Some(x) => {
                let close = x.rfind("</sst>").unwrap_or(x.len());
                let (start, end) = find_element(x, "sst", 0).map(|(a, _)| open_tag(x, a)).unwrap_or((0, 0));
                let mut tag = x[start..end].to_string();
                tag = remove_attr(&tag, "count");
                tag = set_attr(&tag, "uniqueCount", &total.to_string());
                if tag.ends_with("/>") {
                    // 빈 목록 <sst/>
                    let open = format!("{}>", &tag[..tag.len() - 2]);
                    return format!("{}{open}{items}</sst>{}", &x[..start], &x[end..]);
                }
                format!("{}{tag}{}{items}{}", &x[..start], &x[end..close], &x[close..])
            }
            None => format!(r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><sst xmlns="{S}" uniqueCount="{total}">{items}</sst>"#),
        }
    }
}

// ───────── 스타일 ─────────

struct StylesOut {
    xml: String,
    changed: bool,
}

fn color_attr(c: &str) -> String {
    format!(r#"rgb="FF{}""#, c.trim_start_matches('#').to_ascii_uppercase())
}

fn font_xml(f: &Font) -> String {
    let mut x = String::from("<font>");
    if f.bold {
        x.push_str("<b/>");
    }
    if f.italic {
        x.push_str("<i/>");
    }
    if f.strike {
        x.push_str("<strike/>");
    }
    match f.underline.as_deref() {
        Some("double") => x.push_str(r#"<u val="double"/>"#),
        Some(_) => x.push_str("<u/>"),
        None => {}
    }
    if let Some(v) = &f.vert {
        x.push_str(&format!(r#"<vertAlign val="{}"/>"#, escape_attr(v)));
    }
    x.push_str(&format!(r#"<sz val="{}"/>"#, f.size));
    // 색이 없으면(자동) 색 요소를 쓰지 않는다
    if let Some(c) = &f.color {
        x.push_str(&format!("<color {}/>", color_attr(c)));
    }
    x.push_str(&format!(r#"<name val="{}"/><family val="3"/><charset val="129"/>"#, escape_attr(&f.name)));
    x.push_str("</font>");
    x
}

fn fill_xml(c: &str) -> String {
    format!(r#"<fill><patternFill patternType="solid"><fgColor {}/><bgColor indexed="64"/></patternFill></fill>"#, color_attr(c))
}

fn border_xml(st: &CellStyle) -> String {
    let side = |name: &str, e: &Option<Edge>| match e {
        Some(e) => format!(r#"<{name} style="{}"><color {}/></{name}>"#, escape_attr(&e.style), color_attr(&e.color)),
        None => format!("<{name}/>"),
    };
    format!("<border>{}{}{}{}<diagonal/></border>", side("left", &st.left), side("right", &st.right), side("top", &st.top), side("bottom", &st.bottom))
}

/// 목록 요소(fonts 등)에 항목을 붙이고 count를 고친다. 목록이 없으면 before 요소 앞에 만든다.
fn append_list(xml: &mut String, list: &str, items: &[String], before: &[&str]) {
    if items.is_empty() {
        return;
    }
    let joined: String = items.concat();
    if let Some((start, end)) = find_element(xml, list, 0) {
        let (ts, te) = open_tag(xml, start);
        let tag = &xml[ts..te];
        let count = tag.split(" count=\"").nth(1).and_then(|r| r.split('"').next()).and_then(|v| v.parse::<usize>().ok());
        let existing = count.unwrap_or_else(|| xml[te..end].matches(&format!("<{}", &list[..list.len() - 1])).count());
        let new_tag = set_attr(tag, "count", &(existing + items.len()).to_string());
        if new_tag.ends_with("/>") {
            let open = format!("{}>", &new_tag[..new_tag.len() - 2]);
            *xml = format!("{}{open}{joined}</{list}>{}", &xml[..ts], &xml[end..]);
        } else {
            let close_at = end - format!("</{list}>").len();
            *xml = format!("{}{new_tag}{}{joined}{}", &xml[..ts], &xml[te..close_at], &xml[close_at..]);
        }
    } else {
        let at = before.iter().find_map(|b| find_element(xml, b, 0).map(|(s, _)| s)).unwrap_or_else(|| xml.rfind("</styleSheet>").unwrap_or(xml.len()));
        let block = format!(r#"<{list} count="{}">{joined}</{list}>"#, items.len());
        xml.insert_str(at, &block);
    }
}

fn write_styles(original: Option<&str>, wb: &Workbook) -> StylesOut {
    let base = original.map(String::from).unwrap_or_else(|| {
        format!(r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="{S}"><fonts count="1"><font><sz val="11"/><name val="맑은 고딕"/><family val="3"/><charset val="129"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>"#)
    });
    let created = original.is_none();
    if wb.styles.len() <= wb.original_styles && !created {
        return StylesOut { xml: base, changed: false };
    }
    let doc_counts = Document::parse(&base).ok().map(|d| {
        let root = d.root_element();
        let count = |name: &str, item: &str| root.children().find(|n| n.has_tag_name((S, name))).map(|l| l.children().filter(|n| n.has_tag_name((S, item))).count()).unwrap_or(0);
        let custom: Vec<(u32, String)> = root
            .children()
            .find(|n| n.has_tag_name((S, "numFmts")))
            .map(|l| l.children().filter(|n| n.has_tag_name((S, "numFmt"))).filter_map(|n| Some((n.attribute("numFmtId")?.parse().ok()?, n.attribute("formatCode")?.to_string()))).collect())
            .unwrap_or_default();
        (count("fonts", "font"), count("fills", "fill"), count("borders", "border"), custom, count("cellXfs", "xf"))
    });
    let (font_count, fill_count, border_count, custom, xf_count) = doc_counts.unwrap_or((1, 2, 1, vec![], 1));
    let mut fonts: Vec<String> = Vec::new();
    let mut fills: Vec<String> = Vec::new();
    let mut borders: Vec<String> = Vec::new();
    let mut formats: Vec<(u32, String)> = Vec::new();
    let mut next_fmt = custom.iter().map(|(i, _)| *i).max().unwrap_or(163).max(163) + 1;
    let mut xfs: Vec<String> = Vec::new();
    let start = if created { 0 } else { wb.original_styles.min(xf_count) };
    // 원본 cellXfs보다 모델 모양이 적게 들어온 경우(읽기 실패 등)는 모자란 만큼 새로
    for st in wb.styles.iter().skip(start) {
        let fx = font_xml(&st.font);
        let font_id = match fonts.iter().position(|f| *f == fx) {
            Some(i) => font_count + i,
            None => {
                fonts.push(fx);
                font_count + fonts.len() - 1
            }
        };
        let fill_id = match &st.fill {
            None => 0,
            Some(c) => {
                let x = fill_xml(c);
                match fills.iter().position(|f| *f == x) {
                    Some(i) => fill_count + i,
                    None => {
                        fills.push(x);
                        fill_count + fills.len() - 1
                    }
                }
            }
        };
        let border_id = if st.top.is_none() && st.bottom.is_none() && st.left.is_none() && st.right.is_none() {
            0
        } else {
            let x = border_xml(st);
            match borders.iter().position(|b| *b == x) {
                Some(i) => border_count + i,
                None => {
                    borders.push(x);
                    border_count + borders.len() - 1
                }
            }
        };
        let fmt_id = (0..=58).find(|&i| builtin_format(i) == Some(st.num_fmt.as_str()) && !matches!(i, 5..=8 | 14 | 22 | 27..=36 | 41..=44 | 50..=58))
            .or_else(|| custom.iter().chain(formats.iter()).find(|(_, c)| *c == st.num_fmt).map(|(i, _)| *i))
            .unwrap_or_else(|| {
                let id = next_fmt;
                next_fmt += 1;
                formats.push((id, st.num_fmt.clone()));
                id
            });
        let mut al = String::new();
        if let Some(h) = &st.h_align {
            al.push_str(&format!(r#" horizontal="{}""#, escape_attr(h)));
        }
        if let Some(v) = &st.v_align {
            al.push_str(&format!(r#" vertical="{}""#, escape_attr(v)));
        }
        if st.wrap {
            al.push_str(r#" wrapText="1""#);
        }
        if st.shrink {
            al.push_str(r#" shrinkToFit="1""#);
        }
        if st.indent > 0 {
            al.push_str(&format!(r#" indent="{}""#, st.indent));
        }
        if st.rotation != 0 {
            al.push_str(&format!(r#" textRotation="{}""#, st.rotation));
        }
        let mut body = if al.is_empty() { String::new() } else { format!("<alignment{al}/>") };
        let protect = st.unlocked || st.hidden_formula;
        if protect {
            body.push_str(&format!("<protection{}{}/>", if st.unlocked { r#" locked="0""# } else { "" }, if st.hidden_formula { r#" hidden="1""# } else { "" }));
        }
        xfs.push(format!(
            r#"<xf numFmtId="{fmt_id}" fontId="{font_id}" fillId="{fill_id}" borderId="{border_id}" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1"{}{}>{body}</xf>"#,
            if al.is_empty() { "" } else { r#" applyAlignment="1""# },
            if protect { r#" applyProtection="1""# } else { "" }
        ));
    }
    let mut xml = base;
    let fmts: Vec<String> = formats.iter().map(|(i, c)| format!(r#"<numFmt numFmtId="{i}" formatCode="{}"/>"#, escape_attr(c))).collect();
    append_list(&mut xml, "numFmts", &fmts, &["fonts", "fills", "borders", "cellStyleXfs", "cellXfs"]);
    append_list(&mut xml, "fonts", &fonts, &["fills", "borders", "cellStyleXfs", "cellXfs"]);
    append_list(&mut xml, "fills", &fills, &["borders", "cellStyleXfs", "cellXfs"]);
    append_list(&mut xml, "borders", &borders, &["cellStyleXfs", "cellXfs"]);
    if created {
        // 새로 만든 스타일 파일: 기본 cellXfs 1개를 모델 첫 모양으로 바꾼다
        if let Some((s0, e0)) = find_element(&xml, "cellXfs", 0) {
            xml = format!(r#"{}<cellXfs count="{}">{}</cellXfs>{}"#, &xml[..s0], xfs.len(), xfs.concat(), &xml[e0..]);
        }
    } else {
        append_list(&mut xml, "cellXfs", &xfs, &["cellStyles"]);
    }
    StylesOut { xml, changed: true }
}

// ───────── 시트 ─────────

fn num_text(v: f64) -> String {
    if v == v.trunc() && v.abs() < 1e15 {
        format!("{}", v as i64)
    } else {
        format!("{v}")
    }
}

fn cells_xml(sheet: &Sheet, sst: &mut Sst) -> String {
    let mut out = String::with_capacity(sheet.rows.len() * 64);
    for row in &sheet.rows {
        let mut attrs = format!(r#" r="{}""#, row.index + 1);
        if let Some(h) = row.height {
            attrs.push_str(&format!(r#" ht="{h}" customHeight="1""#));
        }
        if row.hidden {
            attrs.push_str(r#" hidden="1""#);
        }
        if let Some(s) = row.style {
            attrs.push_str(&format!(r#" s="{s}" customFormat="1""#));
        }
        if row.outline > 0 {
            attrs.push_str(&format!(r#" outlineLevel="{}""#, row.outline));
        }
        if row.collapsed {
            attrs.push_str(r#" collapsed="1""#);
        }
        if row.cells.is_empty() {
            out.push_str(&format!("<row{attrs}/>"));
            continue;
        }
        out.push_str(&format!("<row{attrs}>"));
        for c in &row.cells {
            let r = cell_ref(row.index, c.col);
            let s = if c.style != 0 { format!(r#" s="{}""#, c.style) } else { String::new() };
            let f = match (&c.formula, &c.array, &c.data_table) {
                (Some(f), Some(rf), _) => format!(r#"<f t="array" ref="{}">{}</f>"#, escape_attr(rf), escape(&add_xlfn(f))),
                (Some(f), None, _) => format!("<f>{}</f>", escape(&add_xlfn(f))),
                (None, _, Some(dt)) => {
                    let mut a = format!(r#" t="dataTable" ref="{}""#, escape_attr(&dt.area));
                    if dt.two_d {
                        a.push_str(r#" dt2D="1""#);
                    }
                    if dt.dtr {
                        a.push_str(r#" dtr="1""#);
                    }
                    if let Some(v) = &dt.r1 {
                        a.push_str(&format!(r#" r1="{}""#, escape_attr(v)));
                    }
                    if let Some(v) = &dt.r2 {
                        a.push_str(&format!(r#" r2="{}""#, escape_attr(v)));
                    }
                    format!("<f{a}/>")
                }
                _ => String::new(),
            };
            match &c.value {
                CellValue::Empty => {
                    if f.is_empty() {
                        out.push_str(&format!(r#"<c r="{r}"{s}/>"#));
                    } else {
                        out.push_str(&format!(r#"<c r="{r}"{s}>{f}</c>"#));
                    }
                }
                CellValue::Number(v) => out.push_str(&format!(r#"<c r="{r}"{s}>{f}<v>{}</v></c>"#, num_text(*v))),
                CellValue::Bool(b) => out.push_str(&format!(r#"<c r="{r}"{s} t="b">{f}<v>{}</v></c>"#, u8::from(*b))),
                CellValue::Error(e) => out.push_str(&format!(r#"<c r="{r}"{s} t="e">{f}<v>{}</v></c>"#, escape(e))),
                CellValue::Text(t) => {
                    if c.formula.is_some() {
                        out.push_str(&format!(r#"<c r="{r}"{s} t="str">{f}<v>{}</v></c>"#, escape(t)));
                    } else {
                        let i = sst.index(t, c.sst);
                        out.push_str(&format!(r#"<c r="{r}"{s} t="s"><v>{i}</v></c>"#));
                    }
                }
            }
        }
        out.push_str("</row>");
    }
    out
}

fn cols_xml(sheet: &Sheet) -> String {
    if sheet.cols.is_empty() {
        return String::new();
    }
    let items: String = sheet
        .cols
        .iter()
        .map(|c| {
            let mut a = format!(r#"<col min="{}" max="{}""#, c.min + 1, c.max + 1);
            a.push_str(&format!(r#" width="{}""#, c.width.unwrap_or(sheet.default_col_width)));
            if let Some(s) = c.style {
                a.push_str(&format!(r#" style="{s}""#));
            }
            if c.hidden {
                a.push_str(r#" hidden="1""#);
            }
            if c.width.is_some() {
                a.push_str(r#" customWidth="1""#);
            }
            if c.outline > 0 {
                a.push_str(&format!(r#" outlineLevel="{}""#, c.outline));
            }
            if c.collapsed {
                a.push_str(r#" collapsed="1""#);
            }
            a.push_str("/>");
            a
        })
        .collect();
    format!("<cols>{items}</cols>")
}

fn merges_xml(sheet: &Sheet) -> String {
    if sheet.merges.is_empty() {
        return String::new();
    }
    let items: String = sheet.merges.iter().map(|m| format!(r#"<mergeCell ref="{}"/>"#, range_ref(m))).collect();
    format!(r#"<mergeCells count="{}">{items}</mergeCells>"#, sheet.merges.len())
}

fn dimension(sheet: &Sheet) -> String {
    let mut r2 = 0;
    let mut c2 = 0;
    let mut r1 = u32::MAX;
    let mut c1 = u32::MAX;
    for row in &sheet.rows {
        for c in &row.cells {
            r1 = r1.min(row.index);
            r2 = r2.max(row.index);
            c1 = c1.min(c.col);
            c2 = c2.max(c.col);
        }
    }
    if r1 == u32::MAX {
        return "A1".into();
    }
    range_ref(&Range { r1, c1, r2, c2 })
}

/// 넣기/지우기 차례를 범위 하나에 적용 (다 지워지면 None)
fn adjust_range(mut r: Range, ops: &[StructOp]) -> Option<Range> {
    for op in ops {
        let (lo, hi) = if op.rows { (r.r1, r.r2) } else { (r.c1, r.c2) };
        let at = op.at;
        let (nlo, nhi) = if op.count > 0 {
            let n = op.count as u32;
            (if lo >= at { lo + n } else { lo }, if hi >= at { hi + n } else { hi })
        } else {
            let n = (-op.count) as u32;
            let end = at + n - 1;
            if lo >= at && hi <= end {
                return None;
            }
            (
                if lo < at { lo } else if lo <= end { at } else { lo - n },
                if hi < at { hi } else if hi <= end { at.saturating_sub(1) } else { hi - n },
            )
        };
        if op.rows {
            r.r1 = nlo.min(1_048_575);
            r.r2 = nhi.min(1_048_575);
        } else {
            r.c1 = nlo.min(16_383);
            r.c2 = nhi.min(16_383);
        }
    }
    Some(r)
}

/// "A1:B2 D5" 같은 범위 목록을 옮긴다 (다 지워진 항목은 뺀다)
fn adjust_sqref(sqref: &str, ops: &[StructOp]) -> String {
    sqref
        .split_whitespace()
        .filter_map(|part| {
            // 열 · 행 전체 범위는 그대로
            let r = parse_range(part)?;
            adjust_range(r, ops).map(|r| range_ref(&r))
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// 원본 시트 XML의 범위 속성(조건부 서식 · 데이터 유효성 · 하이퍼링크 · 자동 필터)을 넣기/지우기에 맞춘다.
/// 범위가 다 지워진 요소는 뺀다.
fn adjust_refs(xml: &str, ops: &[StructOp]) -> String {
    if ops.is_empty() {
        return xml.to_string();
    }
    let mut out = String::with_capacity(xml.len());
    let mut i = 0;
    while let Some(rel) = xml[i..].find('<') {
        let at = i + rel;
        out.push_str(&xml[i..at]);
        let end = at + xml[at..].find('>').map(|e| e + 1).unwrap_or(xml.len() - at);
        let tag = &xml[at..end];
        let name = tag[1..].split(|c: char| c.is_whitespace() || c == '>' || c == '/').next().unwrap_or("").to_string();
        let attr = match name.as_str() {
            "conditionalFormatting" | "dataValidation" => Some("sqref"),
            "hyperlink" | "autoFilter" => Some("ref"),
            _ => None,
        };
        let mut t = tag.to_string();
        if let Some(a) = attr {
            let key = format!(" {a}=\"");
            if let Some(p) = t.find(&key) {
                let s = p + key.len();
                let e = s + t[s..].find('"').unwrap_or(0);
                let v = adjust_sqref(&t[s..e], ops);
                if v.is_empty() {
                    // 다 지워졌다: 요소째 건너뛴다
                    let skip = find_element(xml, &name, at).map(|(_, e)| e).unwrap_or(end);
                    i = skip;
                    continue;
                }
                t = format!("{}{}{}", &t[..s], v, &t[e..]);
            }
        }
        out.push_str(&t);
        i = end;
    }
    out.push_str(&xml[i..]);
    // 비게 된 목록 요소는 뺀다
    let mut x = out;
    for list in ["hyperlinks", "dataValidations"] {
        if let Some((s, e)) = find_element(&x, list, 0) {
            let inner = &x[s..e];
            let item = &list[..list.len() - 1];
            if !inner.contains(&format!("<{item} ")) && !inner.contains(&format!("<{item}>")) {
                x = format!("{}{}", &x[..s], &x[e..]);
            }
        }
    }
    x
}

/// 틀 고정 · 눈금선 · 선택 탭을 sheetView에 반영한다
fn patch_view(xml: &str, sheet: &Sheet, selected: bool) -> String {
    let Some((vs, ve)) = find_element(xml, "sheetView", 0) else { return xml.to_string() };
    let (ts, te) = open_tag(xml, vs);
    let mut tag = xml[ts..te].to_string();
    tag = if sheet.show_grid { remove_attr(&tag, "showGridLines") } else { set_attr(&tag, "showGridLines", "0") };
    tag = if selected { set_attr(&tag, "tabSelected", "1") } else { remove_attr(&tag, "tabSelected") };
    tag = if sheet.hide_headers { set_attr(&tag, "showRowColHeaders", "0") } else { remove_attr(&tag, "showRowColHeaders") };
    tag = if sheet.show_formulas { set_attr(&tag, "showFormulas", "1") } else { remove_attr(&tag, "showFormulas") };
    tag = if sheet.hide_zeros { set_attr(&tag, "showZeros", "0") } else { remove_attr(&tag, "showZeros") };
    tag = match &sheet.view {
        Some(v) => set_attr(&tag, "view", v),
        None => remove_attr(&tag, "view"),
    };
    tag = match sheet.zoom {
        Some(z) => set_attr(&tag, "zoomScale", &z.to_string()),
        None => remove_attr(&tag, "zoomScale"),
    };
    let self_closing = tag.ends_with("/>");
    let inner = if self_closing { "" } else { &xml[te..ve - "</sheetView>".len()] };
    // 기존 pane · selection은 빼고 새로 (행 · 열이 바뀌면 선택 위치가 틀어질 수 있다)
    let mut rest = String::new();
    let mut k = 0;
    while k < inner.len() {
        let Some(rel) = inner[k..].find('<') else {
            rest.push_str(&inner[k..]);
            break;
        };
        let at = k + rel;
        rest.push_str(&inner[k..at]);
        let name = inner[at + 1..].split(|c: char| c.is_whitespace() || c == '>' || c == '/').next().unwrap_or("").to_string();
        let end = find_element(inner, &name, at).map(|(_, e)| e).unwrap_or(inner.len());
        if name != "pane" && name != "selection" {
            rest.push_str(&inner[at..end]);
        }
        k = end;
    }
    let pane = match sheet.freeze {
        Some([rows, cols]) if rows + cols > 0 => {
            let active = match (rows > 0, cols > 0) {
                (true, true) => "bottomRight",
                (true, false) => "bottomLeft",
                _ => "topRight",
            };
            let mut p = String::from("<pane");
            if cols > 0 {
                p.push_str(&format!(r#" xSplit="{cols}""#));
            }
            if rows > 0 {
                p.push_str(&format!(r#" ySplit="{rows}""#));
            }
            p.push_str(&format!(r#" topLeftCell="{}" activePane="{active}" state="frozen"/><selection pane="{active}"/>"#, cell_ref(rows, cols)));
            p
        }
        _ => match &sheet.split {
            // 창 나누기: 너비 · 높이는 1/20 pt
            Some(sp) if sp.x > 0.0 || sp.y > 0.0 => {
                let active = match (sp.y > 0.0, sp.x > 0.0) {
                    (true, true) => "bottomRight",
                    (true, false) => "bottomLeft",
                    _ => "topRight",
                };
                let mut p = String::from("<pane");
                if sp.x > 0.0 {
                    p.push_str(&format!(r#" xSplit="{}""#, (sp.x * 20.0).round()));
                }
                if sp.y > 0.0 {
                    p.push_str(&format!(r#" ySplit="{}""#, (sp.y * 20.0).round()));
                }
                p.push_str(&format!(r#" topLeftCell="{}" activePane="{active}"/><selection pane="{active}"/>"#, cell_ref(sp.top_row, sp.left_col)));
                p
            }
            _ => String::new(),
        },
    };
    let open = if self_closing { format!("{}>", &tag[..tag.len() - 2]) } else { tag };
    format!("{}{open}{pane}{rest}</sheetView>{}", &xml[..ts], &xml[ve..])
}

/// 원본 시트 XML에서 셀 데이터 · 열 · 병합 · 크기 · 보기를 바꾼다
fn rewrite_sheet(xml: &str, sheet: &Sheet, sst: &mut Sst, selected: bool) -> Result<String, String> {
    let mut x = adjust_refs(xml, &sheet.ops);
    // 셀 데이터
    let data = format!("<sheetData>{}</sheetData>", cells_xml(sheet, sst));
    let (ds, de) = find_element(&x, "sheetData", 0).ok_or("시트에 sheetData가 없습니다.")?;
    x = format!("{}{data}{}", &x[..ds], &x[de..]);
    // 열
    let cols = cols_xml(sheet);
    match find_element(&x, "cols", 0) {
        Some((cs, ce)) => x = format!("{}{cols}{}", &x[..cs], &x[ce..]),
        None if !cols.is_empty() => {
            let at = find_element(&x, "sheetData", 0).map(|(s, _)| s).unwrap_or(0);
            x.insert_str(at, &cols);
        }
        None => {}
    }
    // 병합 (sheetData 뒤 정해진 자리에)
    if let Some((ms, me)) = find_element(&x, "mergeCells", 0) {
        x = format!("{}{}", &x[..ms], &x[me..]);
    }
    let merges = merges_xml(sheet);
    if !merges.is_empty() {
        let mut at = find_element(&x, "sheetData", 0).map(|(_, e)| e).unwrap_or(x.len());
        for name in ["sheetCalcPr", "sheetProtection", "protectedRanges", "scenarios", "autoFilter", "sortState", "dataConsolidate", "customSheetViews"] {
            if let Some((_, e)) = find_element(&x, name, 0) {
                at = at.max(e);
            }
        }
        x.insert_str(at, &merges);
    }
    // 윤곽 수준 (Excel이 윤곽 단추를 그릴 칸 수)
    let row_level = sheet.rows.iter().map(|r| r.outline).max().unwrap_or(0);
    let col_level = sheet.cols.iter().map(|c| c.outline).max().unwrap_or(0);
    if let Some((fs, _)) = find_element(&x, "sheetFormatPr", 0) {
        let (ts, te) = open_tag(&x, fs);
        let mut tag = x[ts..te].to_string();
        tag = if row_level > 0 { set_attr(&tag, "outlineLevelRow", &row_level.to_string()) } else { remove_attr(&tag, "outlineLevelRow") };
        tag = if col_level > 0 { set_attr(&tag, "outlineLevelCol", &col_level.to_string()) } else { remove_attr(&tag, "outlineLevelCol") };
        x = format!("{}{tag}{}", &x[..ts], &x[te..]);
    }
    // 크기
    if let Some((ds, _)) = find_element(&x, "dimension", 0) {
        let (ts, te) = open_tag(&x, ds);
        let tag = set_attr(&x[ts..te], "ref", &dimension(sheet));
        x = format!("{}{tag}{}", &x[..ts], &x[te..]);
    }
    Ok(patch_view(&x, sheet, selected))
}

fn new_sheet_xml(sheet: &Sheet, sst: &mut Sst, selected: bool) -> String {
    let view = format!(r#"<sheetViews><sheetView{}{} workbookViewId="0"/></sheetViews>"#, if selected { r#" tabSelected="1""# } else { "" }, if sheet.show_grid { "" } else { r#" showGridLines="0""# });
    let xml = format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="{S}" xmlns:r="{R}"><dimension ref="{}"/>{view}<sheetFormatPr defaultRowHeight="{}"{}/>{}<sheetData>{}</sheetData>{}<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/></worksheet>"#,
        dimension(sheet),
        sheet.default_row_height,
        {
            let rl = sheet.rows.iter().map(|r| r.outline).max().unwrap_or(0);
            let cl = sheet.cols.iter().map(|c| c.outline).max().unwrap_or(0);
            format!("{}{}", if rl > 0 { format!(r#" outlineLevelRow="{rl}""#) } else { String::new() }, if cl > 0 { format!(r#" outlineLevelCol="{cl}""#) } else { String::new() })
        },
        cols_xml(sheet),
        cells_xml(sheet, sst),
        merges_xml(sheet)
    );
    patch_view(&xml, sheet, selected)
}

// ───────── 통합 문서 ─────────

/// 시트 이름 · 숨김 · 순서, 정의된 이름, 활성 시트, 다시 계산
fn rewrite_workbook(xml: &str, wb: &Workbook, sheet_rels: &[String], names_changed: bool, recalc: bool) -> Result<String, String> {
    let mut x = xml.to_string();
    // 원본 sheet 요소들 (r:id → 요소 글)
    let (ss, se) = find_element(&x, "sheets", 0).ok_or("workbook.xml에 시트 목록이 없습니다.")?;
    let doc = Document::parse(xml).map_err(|e| e.to_string())?;
    let mut originals: HashMap<String, String> = HashMap::new();
    if let Some(list) = doc.root_element().children().find(|n| n.has_tag_name((S, "sheets"))) {
        for n in list.children().filter(|n| n.has_tag_name((S, "sheet"))) {
            if let Some(id) = n.attribute((R, "id")) {
                originals.insert(id.to_string(), xml[n.range()].to_string());
            }
        }
    }
    let prefix = {
        // r: 접두어가 다른 문서도 있다
        let tag = &x[ss..se];
        tag.split_whitespace().find_map(|w| w.split_once(":id=\"").map(|(p, _)| p.to_string())).unwrap_or_else(|| "r".into())
    };
    let mut items = String::new();
    for (sheet, rid) in wb.sheets.iter().zip(sheet_rels) {
        let el = match originals.get(rid) {
            Some(o) => {
                let mut t = set_attr(o, "name", &sheet.name);
                t = if sheet.hidden {
                    if o.contains("state=\"veryHidden\"") { t } else { set_attr(&t, "state", "hidden") }
                } else {
                    remove_attr(&t, "state")
                };
                t
            }
            None => format!(r#"<sheet name="{}" sheetId="{}" {prefix}:id="{rid}"{}/>"#, escape_attr(&sheet.name), sheet.sheet_id, if sheet.hidden { r#" state="hidden""# } else { "" }),
        };
        items.push_str(&el);
    }
    let (ts, te) = open_tag(&x, ss);
    let open = &x[ts..te];
    let open = if open.ends_with("/>") { format!("{}>", &open[..open.len() - 2]) } else { open.to_string() };
    x = format!("{}{open}{items}</sheets>{}", &x[..ss], &x[se..]);
    // 정의된 이름
    if names_changed {
        let names: String = wb
            .defined_names
            .iter()
            .map(|d| {
                let local = d.sheet.map(|s| format!(r#" localSheetId="{s}""#)).unwrap_or_default();
                let hidden = if d.hidden || d.name.starts_with("_xlnm._FilterDatabase") { r#" hidden="1""# } else { "" };
                format!(r#"<definedName name="{}"{local}{hidden}>{}</definedName>"#, escape_attr(&d.name), escape(&add_xlfn(&d.value)))
            })
            .collect();
        let block = if names.is_empty() { String::new() } else { format!("<definedNames>{names}</definedNames>") };
        match find_element(&x, "definedNames", 0) {
            Some((ns, ne)) => x = format!("{}{block}{}", &x[..ns], &x[ne..]),
            None if !block.is_empty() => {
                let at = find_element(&x, "sheets", 0).map(|(_, e)| e).unwrap_or(x.len());
                x.insert_str(at, &block);
            }
            None => {}
        }
    }
    // 활성 시트
    if let Some((vs, _)) = find_element(&x, "workbookView", 0) {
        let (ts, te) = open_tag(&x, vs);
        let mut tag = set_attr(&x[ts..te], "activeTab", &wb.active.to_string());
        tag = remove_attr(&tag, "firstSheet");
        x = format!("{}{tag}{}", &x[..ts], &x[te..]);
    }
    // 통합 문서 보호 (workbookPr · fileSharing 뒤, bookViews 앞)
    if wb.book_protection_edited {
        if let Some((ps, pe)) = find_element(&x, "workbookProtection", 0) {
            x = format!("{}{}", &x[..ps], &x[pe..]);
        }
        if let Some(p) = wb.book_protection.as_ref().filter(|p| p.structure || p.windows) {
            let mut a = String::new();
            if let (Some(alg), Some(h), Some(salt)) = (&p.algorithm, &p.hash, &p.salt) {
                a.push_str(&format!(r#" workbookAlgorithmName="{}" workbookHashValue="{}" workbookSaltValue="{}" workbookSpinCount="{}""#, escape_attr(alg), escape_attr(h), escape_attr(salt), p.spin.unwrap_or(100000)));
            } else if let Some(pw) = &p.password {
                a.push_str(&format!(r#" workbookPassword="{}""#, escape_attr(pw)));
            }
            if p.structure {
                a.push_str(r#" lockStructure="1""#);
            }
            if p.windows {
                a.push_str(r#" lockWindows="1""#);
            }
            // Excel 차례: workbookPr · (mc:AlternateContent · xr:revisionPtr) 다음, bookViews 바로 앞
            let at = match find_element(&x, "bookViews", 0).or_else(|| find_element(&x, "sheets", 0)) {
                Some((s, _)) => s,
                None => continue_after(&x),
            };
            x.insert_str(at, &format!("<workbookProtection{a}/>"));
        }
    }
    // 계산 옵션
    if wb.calc_edited {
        let attrs = |tag: &str| -> String {
            let mut t = match &wb.calc_mode {
                Some(m) => set_attr(tag, "calcMode", m),
                None => remove_attr(tag, "calcMode"),
            };
            t = if wb.iterate { set_attr(&t, "iterate", "1") } else { remove_attr(&t, "iterate") };
            t = match wb.iterate_count {
                Some(n) if wb.iterate => set_attr(&t, "iterateCount", &n.to_string()),
                _ => remove_attr(&t, "iterateCount"),
            };
            match wb.iterate_delta {
                Some(d) if wb.iterate => set_attr(&t, "iterateDelta", &d.to_string()),
                _ => remove_attr(&t, "iterateDelta"),
            }
        };
        match find_element(&x, "calcPr", 0) {
            Some((cs, _)) => {
                let (ts, te) = open_tag(&x, cs);
                let tag = attrs(&x[ts..te]);
                x = format!("{}{tag}{}", &x[..ts], &x[te..]);
            }
            None => {
                let mut at = find_element(&x, "sheets", 0).map(|(_, e)| e).unwrap_or(x.len());
                for name in ["functionGroups", "externalReferences", "definedNames"] {
                    if let Some((_, e)) = find_element(&x, name, 0) {
                        at = at.max(e);
                    }
                }
                x.insert_str(at, &attrs("<calcPr/>"));
            }
        }
    }
    // 사용자 지정 보기 (calcPr · oleSize 뒤, pivotCaches 앞)
    if wb.custom_views_edited {
        if let Some((vs, ve)) = find_element(&x, "customWorkbookViews", 0) {
            x = format!("{}{}", &x[..vs], &x[ve..]);
        }
        if !wb.custom_views.is_empty() {
            let items: String = wb
                .custom_views
                .iter()
                .map(|v| match &v.raw {
                    Some(r) => set_attr(r, "name", &v.name),
                    None => format!(r#"<customWorkbookView name="{}" guid="{}" maximized="1" windowWidth="1920" windowHeight="1000" activeSheetId="{}"/>"#, escape_attr(&v.name), escape_attr(&v.guid), v.active_sheet_id.max(1)),
                })
                .collect();
            let next = ["pivotCaches", "smartTagPr", "smartTagTypes", "webPublishing", "fileRecoveryPr", "webPublishObjects", "extLst"].iter().filter_map(|n| find_element(&x, n, 0).map(|(s, _)| s)).min();
            let at = next.unwrap_or_else(|| {
                let mut at = find_element(&x, "sheets", 0).map(|(_, e)| e).unwrap_or(x.len());
                for name in ["functionGroups", "externalReferences", "definedNames", "calcPr", "oleSize"] {
                    if let Some((_, e)) = find_element(&x, name, 0) {
                        at = at.max(e);
                    }
                }
                at
            });
            x.insert_str(at, &format!("<customWorkbookViews>{items}</customWorkbookViews>"));
        }
    }
    // 다시 계산: 수식을 고쳤으면 Excel이 열 때 모두 다시 계산하게
    if recalc {
        match find_element(&x, "calcPr", 0) {
            Some((cs, _)) => {
                let (ts, te) = open_tag(&x, cs);
                let tag = set_attr(&x[ts..te], "fullCalcOnLoad", "1");
                x = format!("{}{tag}{}", &x[..ts], &x[te..]);
            }
            None => {
                let mut at = find_element(&x, "sheets", 0).map(|(_, e)| e).unwrap_or(x.len());
                for name in ["functionGroups", "externalReferences", "definedNames"] {
                    if let Some((_, e)) = find_element(&x, name, 0) {
                        at = at.max(e);
                    }
                }
                x.insert_str(at, r#"<calcPr fullCalcOnLoad="1"/>"#);
            }
        }
    }
    Ok(x)
}

/// bookViews · sheets 가 없는 이상한 workbook.xml: workbookPr 뒤
fn continue_after(x: &str) -> usize {
    ["workbookPr", "fileSharing", "fileVersion"].iter().find_map(|n| find_element(x, n, 0).map(|(_, e)| e)).unwrap_or(0)
}

/// docProps/core.xml 의 제목 · 작성자 등을 바꾼다 (없는 값은 요소를 뺀다). 수정한 날짜는 지금으로
fn patch_core_props(xml: &str, p: &DocProps) -> String {
    let mut x = xml.to_string();
    let now = {
        let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0) as i64;
        let days = secs.div_euclid(86400);
        let rem = secs.rem_euclid(86400);
        // 1970-01-01 부터 날짜 (civil from days)
        let z = days + 719468;
        let era = z.div_euclid(146097);
        let doe = z - era * 146097;
        let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
        let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
        let mp = (5 * doy + 2) / 153;
        let d = doy - (153 * mp + 2) / 5 + 1;
        let m = if mp < 10 { mp + 3 } else { mp - 9 };
        let y = yoe + era * 400 + i64::from(m <= 2);
        format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z", rem / 3600, rem % 3600 / 60, rem % 60)
    };
    let fields: [(&str, Option<String>, &str); 8] = [
        ("dc:title", p.title.clone(), ""),
        ("dc:subject", p.subject.clone(), ""),
        ("dc:creator", p.creator.clone(), ""),
        ("cp:keywords", p.keywords.clone(), ""),
        ("dc:description", p.description.clone(), ""),
        ("cp:category", p.category.clone(), ""),
        ("cp:lastModifiedBy", p.last_modified_by.clone(), ""),
        ("dcterms:modified", Some(now), r#" xsi:type="dcterms:W3CDTF""#),
    ];
    for (tag, value, attrs) in fields {
        // 원본 요소 (짧은 태그 · 긴 태그 모두)
        let open = format!("<{tag}");
        let found = x.find(&format!("{open}>")).or_else(|| x.find(&format!("{open} "))).or_else(|| x.find(&format!("{open}/>")));
        if let Some(s) = found {
            let close = format!("</{tag}>");
            let gt = s + x[s..].find('>').unwrap_or(0);
            let e = if x[..gt].ends_with('/') { gt + 1 } else { x[s..].find(&close).map(|k| s + k + close.len()).unwrap_or(gt + 1) };
            x.replace_range(s..e, "");
        }
        let Some(v) = value.filter(|v| !v.is_empty()) else { continue };
        let ns = tag.split(':').next().unwrap_or("");
        if !x.contains(&format!("xmlns:{ns}=")) {
            continue;
        }
        let el = format!("<{tag}{attrs}>{}</{tag}>", escape(&v));
        match x.rfind("</cp:coreProperties>") {
            Some(at) => x.insert_str(at, &el),
            None => {
                // <cp:coreProperties .../> 꼴
                if let Some(at) = x.rfind("/>") {
                    x.replace_range(at..at + 2, &format!(">{el}</cp:coreProperties>"));
                }
            }
        }
    }
    x
}

/// 원본 정의된 이름 목록 (모델과 견줘 바뀌었는지)
fn original_names(xml: &str) -> Vec<(String, String, Option<usize>)> {
    let Ok(doc) = Document::parse(xml) else { return vec![] };
    doc.descendants()
        .filter(|n| n.has_tag_name((S, "definedName")))
        .map(|n| (n.attribute("name").unwrap_or("").to_string(), strip_xlfn(n.text().unwrap_or("")), n.attribute("localSheetId").and_then(|v| v.parse().ok())))
        .collect()
}

/// 빈 통합 문서 (새로 만들기 · CSV 열기): 시트 하나, 맑은 고딕 11pt
pub fn blank_xlsx() -> Vec<u8> {
    let now = {
        let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0) as i64;
        let days = secs.div_euclid(86400);
        let rem = secs.rem_euclid(86400);
        let z = days + 719468;
        let era = z.div_euclid(146097);
        let doe = z - era * 146097;
        let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
        let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
        let mp = (5 * doy + 2) / 153;
        let d = doy - (153 * mp + 2) / 5 + 1;
        let m = if mp < 10 { mp + 3 } else { mp - 9 };
        let y = yoe + era * 400 + i64::from(m <= 2);
        format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z", rem / 3600, rem % 3600 / 60, rem % 60)
    };
    let parts: [(&str, String); 8] = [
        ("[Content_Types].xml", r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/></Types>"#.to_string()),
        ("_rels/.rels", r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>"#.to_string()),
        ("xl/workbook.xml", r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><workbookPr defaultThemeVersion="164011"/><bookViews><workbookView xWindow="0" yWindow="0" windowWidth="28800" windowHeight="12300"/></bookViews><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets><calcPr calcId="191029"/></workbook>"#.to_string()),
        ("xl/_rels/workbook.xml.rels", r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>"#.to_string()),
        ("xl/worksheets/sheet1.xml", r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><dimension ref="A1"/><sheetViews><sheetView tabSelected="1" workbookViewId="0"/></sheetViews><sheetFormatPr defaultRowHeight="16.5"/><sheetData/><pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/></worksheet>"#.to_string()),
        ("xl/styles.xml", r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="1"><font><sz val="11"/><color theme="1"/><name val="맑은 고딕"/><family val="2"/><charset val="129"/><scheme val="minor"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"><alignment vertical="center"/></xf></cellStyleXfs><cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"><alignment vertical="center"/></xf></cellXfs><cellStyles count="1"><cellStyle name="표준" xfId="0" builtinId="0"/></cellStyles><dxfs count="0"/><tableStyles count="0" defaultTableStyle="TableStyleMedium2" defaultPivotStyle="PivotStyleLight16"/></styleSheet>"#.to_string()),
        ("docProps/core.xml", format!(r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:creator>omnidoc</dc:creator><cp:lastModifiedBy>omnidoc</cp:lastModifiedBy><dcterms:created xsi:type="dcterms:W3CDTF">{now}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">{now}</dcterms:modified></cp:coreProperties>"#)),
        ("docProps/app.xml", r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><Application>Microsoft Excel</Application><DocSecurity>0</DocSecurity><ScaleCrop>false</ScaleCrop></Properties>"#.to_string()),
    ];
    let mut out = ZipWriter::new(Cursor::new(Vec::new()));
    for (name, text) in parts {
        if out.start_file(name, SimpleFileOptions::default().compression_method(CompressionMethod::Deflated)).is_ok() {
            let _ = out.write_all(text.as_bytes());
        }
    }
    out.finish().map(|c| c.into_inner()).unwrap_or_default()
}

/// 저장할 확장자에 맞게 통합 문서 종류를 바꾼다.
/// .xlsx · .xltx 로 저장하면 Excel 처럼 매크로(vbaProject)를 빼고, .xlsm · .xltm 이면 매크로 사용 형식으로 둔다.
pub fn write_as(original: &[u8], wb: &Workbook, ext: &str) -> Result<Vec<u8>, String> {
    let bytes = write(original, wb)?;
    let ext = ext.to_ascii_lowercase();
    let main = match ext.as_str() {
        "xlsm" => "application/vnd.ms-excel.sheet.macroEnabled.main+xml",
        "xltx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.template.main+xml",
        "xltm" => "application/vnd.ms-excel.template.macroEnabled.main+xml",
        _ => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml",
    };
    let keep_macros = ext.ends_with('m');
    let mut zip = ZipArchive::new(Cursor::new(&bytes[..])).map_err(|e| e.to_string())?;
    let book_path = workbook_path(&mut zip)?;
    let mut types = read_entry(&mut zip, "[Content_Types].xml")?;
    let key = format!("PartName=\"/{book_path}\"");
    let Some(at) = types.find(&key) else { return Ok(bytes) };
    let s = types[..at].rfind('<').unwrap_or(at);
    let e = at + types[at..].find("/>").map(|x| x + 2).unwrap_or(0);
    let current = types[s..e].split("ContentType=\"").nth(1).and_then(|x| x.split('"').next()).unwrap_or("").to_string();
    let rels = read_rels(&mut zip, &book_path);
    let vba: Vec<String> = rels.values().filter(|r| r.kind.ends_with("/vbaProject")).map(|r| r.target.clone()).collect();
    if current == main && (keep_macros || vba.is_empty()) {
        return Ok(bytes);
    }
    types = format!("{}<Override PartName=\"/{book_path}\" ContentType=\"{main}\"/>{}", &types[..s], &types[e..]);
    let mut removed: Vec<String> = Vec::new();
    let mut replaced: Vec<(String, String)> = Vec::new();
    if !keep_macros && !vba.is_empty() {
        let rels_name = rels_path(&book_path);
        let mut rx = read_entry(&mut zip, &rels_name)?;
        for el in all_elements(&rx, "Relationship") {
            if el.contains("/vbaProject\"") {
                rx = rx.replacen(&el, "", 1);
            }
        }
        for part in &vba {
            removed.push(part.clone());
            // 서명 · 그 부분의 관계 파일도 함께
            let part_rels = rels_path(part);
            for r in read_rels(&mut zip, part).values() {
                removed.push(r.target.clone());
            }
            removed.push(part_rels);
            let k = format!("PartName=\"/{part}\"");
            if let Some(p) = types.find(&k) {
                let a = types[..p].rfind('<').unwrap_or(p);
                let b = p + types[p..].find("/>").map(|x| x + 2).unwrap_or(0);
                types = format!("{}{}", &types[..a], &types[b..]);
            }
        }
        replaced.push((rels_name, rx));
    }
    replaced.push(("[Content_Types].xml".into(), types));
    let mut out = ZipWriter::new(Cursor::new(Vec::new()));
    for i in 0..zip.len() {
        let file = zip.by_index_raw(i).map_err(|e| e.to_string())?;
        let name = file.name().to_string();
        if removed.contains(&name) {
            continue;
        }
        if let Some((_, text)) = replaced.iter().find(|(n, _)| *n == name) {
            drop(file);
            out.start_file(name.clone(), SimpleFileOptions::default().compression_method(CompressionMethod::Deflated)).map_err(|e| e.to_string())?;
            out.write_all(text.as_bytes()).map_err(|e| e.to_string())?;
        } else {
            out.raw_copy_file(file).map_err(|e| e.to_string())?;
        }
    }
    Ok(out.finish().map_err(|e| e.to_string())?.into_inner())
}

pub fn write(original: &[u8], wb: &Workbook) -> Result<Vec<u8>, String> {
    let mut zip = ZipArchive::new(Cursor::new(original)).map_err(|_| "원본 XLSX를 열 수 없습니다.".to_string())?;
    let book_path = workbook_path(&mut zip)?;
    let book_xml = read_entry(&mut zip, &book_path)?;
    let rels = read_rels(&mut zip, &book_path);
    let book_rels_path = rels_path(&book_path);
    let mut rels_xml = read_entry(&mut zip, &book_rels_path).unwrap_or_else(|_| format!(r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="{REL}"></Relationships>"#));
    let mut content_types = read_entry(&mut zip, "[Content_Types].xml")?;
    let base_dir = book_path.rsplit_once('/').map(|(d, _)| d.to_string()).unwrap_or_default();

    let kind_target = |kind: &str| rels.iter().find(|(_, r)| r.kind.ends_with(kind)).map(|(id, r)| (id.clone(), r.target.clone()));
    let sst_part = kind_target("/sharedStrings");
    let styles_part = kind_target("/styles");
    let calc_chain = kind_target("/calcChain");
    let sst_original = sst_part.as_ref().and_then(|(_, p)| read_entry(&mut zip, p).ok());
    let mut sst = Sst::read(sst_original.as_deref());
    let styles_original = styles_part.as_ref().and_then(|(_, p)| read_entry(&mut zip, p).ok());
    let mut dxfs = Dxfs::read(styles_original.as_deref());

    // 시트 XML
    let mut replaced: Vec<(String, String)> = Vec::new();
    let mut binaries: Vec<(String, Vec<u8>)> = Vec::new();
    let mut removed: Vec<String> = Vec::new();
    let mut next_table = wb.sheets.iter().flat_map(|s| s.tables.iter().map(|t| t.id)).max().unwrap_or(0) + 1;
    let mut pivot_book = PivotBook {
        next: book_xml.split("cacheId=\"").skip(1).filter_map(|p| p.split('"').next()?.parse::<u32>().ok()).max().unwrap_or(0) + 1,
        ..Default::default()
    };
    let mut sheet_rels: Vec<String> = Vec::new();
    let mut next_rel = 1;
    let mut next_part = 1;
    let any_dirty = wb.sheets.iter().any(|s| s.dirty || s.part.is_empty());
    let original_active = Document::parse(&book_xml).ok().and_then(|d| d.descendants().find(|n| n.has_tag_name((S, "workbookView"))).and_then(|v| v.attribute("activeTab")).and_then(|v| v.parse::<usize>().ok())).unwrap_or(0);
    let original_order: Vec<String> = Document::parse(&book_xml)
        .ok()
        .map(|d| d.descendants().filter(|n| n.has_tag_name((S, "sheet"))).filter_map(|n| n.attribute((R, "id")).and_then(|id| rels.get(id)).map(|r| r.target.clone())).collect())
        .unwrap_or_default();
    let active_changed = original_order.get(original_active) != wb.sheets.get(wb.active).map(|s| &s.part);
    for (k, sheet) in wb.sheets.iter().enumerate() {
        let selected = k == wb.active;
        if sheet.part.is_empty() {
            // 새 시트: 부분 · 관계 · 내용 형식을 만든다
            let path = loop {
                let p = format!("{base_dir}/worksheets/sheet_omni{next_part}.xml");
                next_part += 1;
                if zip.by_name(&p).is_err() && !replaced.iter().any(|(n, _)| *n == p) {
                    break p;
                }
            };
            let rid = loop {
                let id = format!("rIdOmni{next_rel}");
                next_rel += 1;
                if !rels.contains_key(&id) {
                    break id;
                }
            };
            let target = path.strip_prefix(&format!("{base_dir}/")).unwrap_or(&path).to_string();
            let at = rels_xml.rfind("</Relationships>").ok_or("관계 파일이 이상합니다.")?;
            rels_xml.insert_str(at, &format!(r#"<Relationship Id="{rid}" Type="{R}/worksheet" Target="{target}"/>"#));
            let at = content_types.rfind("</Types>").ok_or("[Content_Types].xml이 이상합니다.")?;
            content_types.insert_str(at, &format!(r#"<Override PartName="/{path}" ContentType="{WORKSHEET_TYPE}"/>"#));
            let x = new_sheet_xml(sheet, &mut sst, selected);
            let x = rewrite_lists(&x, "", sheet, &mut dxfs);
            let x = patch_sheet_pr(&rewrite_misc(&rewrite_page(&rewrite_protection(&x, sheet), sheet), sheet), sheet);
            let x = rewrite_sparklines(&x, sheet);
            let (x, rels) = rewrite_links(&mut zip, &x, &path, sheet);
            let (x, rels_xml) = rewrite_attached(&mut zip, x, rels.map(|r| r.1), sheet, &path, k, &base_dir, &mut content_types, wb, &mut replaced, &mut binaries, true, &mut removed, &mut next_table, &mut pivot_book);
            if let Some(r) = rels_xml {
                replaced.push((rels_path(&path), r));
            }
            replaced.push((path, x));
            sheet_rels.push(rid);
            continue;
        }
        let rid = rels.iter().find(|(_, r)| r.target == sheet.part).map(|(id, _)| id.clone()).ok_or_else(|| format!("{} 시트의 원본을 찾을 수 없습니다.", sheet.name))?;
        sheet_rels.push(rid);
        let original_xml = read_entry(&mut zip, &sheet.part)?;
        // 차트 시트 · 매크로 시트는 셀이 없다: 원본 그대로 (선택 탭 표시만)
        if sheet.kind.is_some() {
            if active_changed {
                replaced.push((sheet.part.clone(), patch_tab_selected(&original_xml, selected)));
            }
            continue;
        }
        if sheet.dirty {
            let x = rewrite_sheet(&original_xml, sheet, &mut sst, selected)?;
            let x = rewrite_lists(&x, &original_xml, sheet, &mut dxfs);
            let x = patch_sheet_pr(&rewrite_misc(&rewrite_page(&rewrite_protection(&x, sheet), sheet), sheet), sheet);
            let x = rewrite_sparklines(&x, sheet);
            let (x, rels) = rewrite_links(&mut zip, &x, &sheet.part, sheet);
            let (x, rels_xml) = rewrite_attached(&mut zip, x, rels.map(|r| r.1), sheet, &sheet.part, k, &base_dir, &mut content_types, wb, &mut replaced, &mut binaries, false, &mut removed, &mut next_table, &mut pivot_book);
            replaced.push((sheet.part.clone(), x));
            if let Some(r) = rels_xml {
                replaced.push((rels_path(&sheet.part), r));
            }
        } else if active_changed {
            // 활성 시트가 바뀌면 선택 탭 표시만 고친다 (여러 시트가 함께 골라져 있지 않게)
            replaced.push((sheet.part.clone(), patch_tab_selected(&original_xml, selected)));
        }
    }
    // 행 · 열을 넣고 지운 시트에 딸린 메모 · 그림 · 표, 그리고 차트 계열 · 이름 바꾼 시트 참조
    let all_parts: Vec<String> = zip.file_names().map(String::from).collect();
    let put = |name: String, xml: String, replaced: &mut Vec<(String, String)>| match replaced.iter_mut().find(|(n, _)| *n == name) {
        Some(slot) => slot.1 = xml,
        None => replaced.push((name, xml)),
    };
    for sheet in &wb.sheets {
        for (name, xml) in shift_sheet_parts(&mut zip, sheet, &all_parts) {
            put(name, xml, &mut replaced);
        }
    }
    let sheet_names_by_part: HashMap<String, String> = Document::parse(&book_xml)
        .ok()
        .map(|d| d.descendants().filter(|n| n.has_tag_name((S, "sheet"))).filter_map(|n| Some((rels.get(n.attribute((R, "id"))?)?.target.clone(), n.attribute("name")?.to_string()))).collect())
        .unwrap_or_default();
    let chart_sheets: Vec<(String, String, Vec<StructOp>)> = wb
        .sheets
        .iter()
        .filter_map(|s| sheet_names_by_part.get(&s.part).map(|old| (old.clone(), s.name.clone(), s.ops.clone())))
        .collect();
    for (name, xml) in fix_charts(&mut zip, &all_parts, &chart_sheets) {
        put(name, xml, &mut replaced);
    }
    // 이름 바꾼 시트를 가리키는 조건부 서식 · 유효성 수식 (모든 시트)
    let renames: Vec<(String, String)> = chart_sheets.iter().filter(|(o, n, _)| o != n).map(|(o, n, _)| (o.clone(), n.clone())).collect();
    if !renames.is_empty() {
        for sheet in wb.sheets.iter().filter(|s| !s.part.is_empty()) {
            let current = match replaced.iter().find(|(n, _)| *n == sheet.part) {
                Some((_, x)) => x.clone(),
                None => read_entry(&mut zip, &sheet.part)?,
            };
            let mut x = current.clone();
            for tag in ["formula", "formula1", "formula2", "xm:f"] {
                x = map_texts(&x, tag, |f| renames.iter().fold(f.to_string(), |t, (o, n)| rename_sheet_refs(&t, o, n)));
            }
            if x != current {
                put(sheet.part.clone(), x, &mut replaced);
            }
        }
    }
    // 공유 문자열
    if !sst.added.is_empty() {
        let xml = sst.write(sst_original.as_deref());
        match &sst_part {
            Some((_, p)) => replaced.push((p.clone(), xml)),
            None => {
                let path = format!("{base_dir}/sharedStrings.xml");
                let at = rels_xml.rfind("</Relationships>").ok_or("관계 파일이 이상합니다.")?;
                rels_xml.insert_str(at, &format!(r#"<Relationship Id="rIdOmniSst" Type="{R}/sharedStrings" Target="sharedStrings.xml"/>"#));
                let at = content_types.rfind("</Types>").ok_or("[Content_Types].xml이 이상합니다.")?;
                content_types.insert_str(at, &format!(r#"<Override PartName="/{path}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>"#));
                replaced.push((path, xml));
            }
        }
    }
    // 스타일
    let mut styles = write_styles(styles_original.as_deref(), wb);
    if !dxfs.items.is_empty() {
        append_list(&mut styles.xml, "dxfs", &dxfs.items, &["tableStyles", "colors", "extLst"]);
        styles.changed = true;
    }
    if styles.changed {
        match &styles_part {
            Some((_, p)) => replaced.push((p.clone(), styles.xml)),
            None => {
                let path = format!("{base_dir}/styles.xml");
                let at = rels_xml.rfind("</Relationships>").ok_or("관계 파일이 이상합니다.")?;
                rels_xml.insert_str(at, &format!(r#"<Relationship Id="rIdOmniStyles" Type="{R}/styles" Target="styles.xml"/>"#));
                let at = content_types.rfind("</Types>").ok_or("[Content_Types].xml이 이상합니다.")?;
                content_types.insert_str(at, &format!(r#"<Override PartName="/{path}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>"#));
                replaced.push((path, styles.xml));
            }
        }
    }
    // 통합 문서
    let model_names: Vec<(String, String, Option<usize>)> = wb.defined_names.iter().map(|d| (d.name.clone(), d.value.clone(), d.sheet)).collect();
    let names_changed = original_names(&book_xml) != model_names;
    let order_changed = original_order != wb.sheets.iter().map(|s| s.part.clone()).collect::<Vec<_>>();
    let mut book = rewrite_workbook(&book_xml, wb, &sheet_rels, names_changed || order_changed, any_dirty)?;
    // VBA: 고친 모듈을 vbaProject.bin 에 (서명은 맞지 않게 되므로 뺀다)
    if wb.macros_edited {
        let existing = rels.iter().find(|(_, r)| r.kind.ends_with("/vbaProject")).map(|(_, r)| r.target.clone());
        match existing {
            Some(part) => {
                let mut orig = Vec::new();
                std::io::Read::read_to_end(&mut zip.by_name(&part).map_err(|e| e.to_string())?, &mut orig).map_err(|e| e.to_string())?;
                binaries.push((part.clone(), super::vba::write_project(Some(&orig), &wb.macros)?));
                for r in read_rels(&mut zip, &part).values() {
                    removed.push(r.target.clone());
                    let key = format!("PartName=\"/{}\"", r.target);
                    if let Some(p) = content_types.find(&key) {
                        let a = content_types[..p].rfind('<').unwrap_or(p);
                        let b = p + content_types[p..].find("/>").map(|v| v + 2).unwrap_or(0);
                        content_types = format!("{}{}", &content_types[..a], &content_types[b..]);
                    }
                }
                removed.push(rels_path(&part));
            }
            None if !wb.macros.is_empty() => {
                let path = format!("{base_dir}/vbaProject.bin");
                binaries.push((path.clone(), super::vba::write_project(None, &wb.macros)?));
                let at = rels_xml.rfind("</Relationships>").ok_or("관계 파일이 이상합니다.")?;
                rels_xml.insert_str(at, r#"<Relationship Id="rIdOmniVba" Type="http://schemas.microsoft.com/office/2006/relationships/vbaProject" Target="vbaProject.bin"/>"#);
                if let Some(at) = content_types.rfind("</Types>") {
                    content_types.insert_str(at, &format!(r#"<Override PartName="/{path}" ContentType="application/vnd.ms-office.vbaProject"/>"#));
                }
                // 통합 문서 코드 이름
                match find_element(&book, "workbookPr", 0) {
                    Some((ps, _)) => {
                        let (a, b) = open_tag(&book, ps);
                        let tag = set_attr(&book[a..b], "codeName", "ThisWorkbook");
                        book = format!("{}{tag}{}", &book[..a], &book[b..]);
                    }
                    None => {
                        let at = ["fileSharing", "fileVersion"].iter().find_map(|n| find_element(&book, n, 0).map(|(_, e)| e)).unwrap_or_else(|| open_tag(&book, find_element(&book, "workbook", 0).map(|(s, _)| s).unwrap_or(0)).1);
                        book.insert_str(at, r#"<workbookPr codeName="ThisWorkbook"/>"#);
                    }
                }
            }
            None => {}
        }
    }
    if !pivot_book.caches.is_empty() {
        let items: String = pivot_book.caches.iter().map(|(id, rid)| format!(r#"<pivotCache cacheId="{id}" r:id="{rid}"/>"#)).collect();
        match find_element(&book, "pivotCaches", 0) {
            Some((_, e)) => book.insert_str(e - "</pivotCaches>".len(), &items),
            None => {
                let at = ["smartTagPr", "smartTagTypes", "webPublishing", "fileRecoveryPr", "webPublishObjects", "extLst"].iter().find_map(|n| find_element(&book, n, 0).map(|(s, _)| s)).or_else(|| book.rfind("</workbook>")).unwrap_or(book.len());
                book.insert_str(at, &format!("<pivotCaches>{items}</pivotCaches>"));
            }
        }
        let at = rels_xml.rfind("</Relationships>").ok_or("관계 파일이 이상합니다.")?;
        rels_xml.insert_str(at, &pivot_book.rels);
    }
    if wb.sheets.iter().any(|s| s.slicers_edited) {
        let used: Vec<&SheetSlicer> = wb.sheets.iter().flat_map(|s| s.slicers.iter()).collect();
        // 쓰지 않는 캐시: 부분 · 관계 · 확장 목록 항목 · 내용 형식 빼기
        for c in &wb.slicer_caches {
            if used.iter().any(|sl| sl.cache == c.name) {
                continue;
            }
            let rid = rels.iter().find(|(_, r)| r.target == c.part).map(|(id, _)| id.clone());
            if let Some(id) = rid {
                if let Some((a, b)) = find_relationship(&rels_xml, &id) {
                    rels_xml = format!("{}{}", &rels_xml[..a], &rels_xml[b..]);
                }
                for el in all_elements(&book, "x14:slicerCache") {
                    if el.contains(&format!("\"{id}\"")) {
                        book = book.replacen(&el, "", 1);
                    }
                }
            }
            removed.push(c.part.clone());
            let key = format!("PartName=\"/{}\"", c.part);
            if let Some(p) = content_types.find(&key) {
                let a = content_types[..p].rfind('<').unwrap_or(p);
                let b = p + content_types[p..].find("/>").map(|v| v + 2).unwrap_or(0);
                content_types = format!("{}{}", &content_types[..a], &content_types[b..]);
            }
        }
        // 새 캐시 (표 슬라이서)
        let mut added = String::new();
        let mut done: Vec<String> = Vec::new();
        for sl in &used {
            if wb.slicer_caches.iter().any(|c| c.name == sl.cache) || done.contains(&sl.cache) || sl.pivot {
                continue;
            }
            let Some(t) = wb.sheets.iter().flat_map(|s| s.tables.iter()).find(|t| Some(&t.name) == sl.table.as_ref()) else { continue };
            let Some(col) = sl.column.as_ref().and_then(|c| t.columns.iter().position(|x| x == c)) else { continue };
            done.push(sl.cache.clone());
            let path = (1..).map(|n| format!("{base_dir}/slicerCaches/slicerCache_omni{n}.xml")).find(|p| zip.by_name(p).is_err() && !replaced.iter().any(|(x, _)| x == p)).unwrap_or_default();
            let xml = format!(
                r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><slicerCacheDefinition xmlns="{X14}" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" mc:Ignorable="x" xmlns:x="{S}" name="{}" sourceName="{}"><extLst><x:ext uri="{{2F2917AC-EB37-4324-AD4E-5DD8C200BD13}}" xmlns:x15="http://schemas.microsoft.com/office/spreadsheetml/2010/11/main"><x15:tableSlicerCache tableId="{}" column="{}"/></x:ext></extLst></slicerCacheDefinition>"#,
                escape_attr(&sl.cache),
                escape_attr(sl.column.as_deref().unwrap_or("")),
                t.id,
                col + 1
            );
            let rid = (1..).map(|n| format!("rIdOmniSc{n}")).find(|i| !rels_xml.contains(&format!("Id=\"{i}\""))).unwrap_or_default();
            let at = rels_xml.rfind("</Relationships>").ok_or("관계 파일이 이상합니다.")?;
            let target = path.strip_prefix(&format!("{base_dir}/")).unwrap_or(&path).to_string();
            rels_xml.insert_str(at, &format!(r#"<Relationship Id="{rid}" Type="http://schemas.microsoft.com/office/2007/relationships/slicerCache" Target="{target}"/>"#));
            if let Some(at) = content_types.rfind("</Types>") {
                content_types.insert_str(at, &format!(r#"<Override PartName="/{path}" ContentType="application/vnd.ms-excel.slicerCache+xml"/>"#));
            }
            replaced.push((path, xml));
            added.push_str(&format!(r#"<x14:slicerCache r:id="{rid}"/>"#));
        }
        if !added.is_empty() {
            const TABLE_CACHES_URI: &str = "{46BE6895-7355-4a93-B00E-2C351335B9C9}";
            let current = find_element(&book, "extLst", 0).and_then(|(ls, le)| {
                let list = &book[ls..le];
                let mut from = 0;
                while let Some((es, ee)) = find_element(list, "ext", from) {
                    if list[es..ee].contains(TABLE_CACHES_URI) {
                        return Some(list[es..ee].to_string());
                    }
                    from = ee;
                }
                None
            });
            let block = match current {
                Some(ext) => {
                    let at = ext.rfind("</x15:slicerCaches>").unwrap_or(ext.len());
                    let mut e = ext.clone();
                    e.insert_str(at, &added);
                    e
                }
                None => format!(r#"<ext uri="{TABLE_CACHES_URI}" xmlns:x15="http://schemas.microsoft.com/office/spreadsheetml/2010/11/main"><x15:slicerCaches xmlns:x14="{X14}">{added}</x15:slicerCaches></ext>"#),
            };
            book = set_sheet_ext(&book, TABLE_CACHES_URI, Some(&block), "workbook");
            ensure_r_namespace(&mut book);
        }
    }
    // 피벗 슬라이서 캐시: 이번에 새로 쓴 피벗에 붙은 것은 새 캐시 번호 · 항목 순서로 다시 쓴다
    if !pivot_book.generated.is_empty() {
        const PIVOT_CACHES_URI: &str = "{BBE1A952-AA13-448e-AADC-164F8A28A991}";
        let mut added = String::new();
        let mut done: Vec<String> = Vec::new();
        for sl in wb.sheets.iter().flat_map(|sh| sh.slicers.iter()) {
            if !sl.pivot || done.contains(&sl.cache) {
                continue;
            }
            let Some(g) = pivot_book.generated.iter().find(|g| Some(&g.name) == sl.table.as_ref()) else { continue };
            let Some(f) = sl.column.as_ref().and_then(|c| g.fields.iter().find(|f| f.0.eq_ignore_ascii_case(c))) else { continue };
            done.push(sl.cache.clone());
            let hidden: Vec<&String> = wb.sheets.iter().flat_map(|s| s.pivots.iter()).find(|p| p.name == g.name).map(|p| p.hidden.iter().filter(|h| h.field.eq_ignore_ascii_case(&f.0)).flat_map(|h| h.items.iter()).collect()).unwrap_or_default();
            let items: String = f.1.iter().enumerate().map(|(k, (_, v))| if hidden.iter().any(|h| same_item(h, v)) { format!(r#"<i x="{k}"/>"#) } else { format!(r#"<i x="{k}" s="1"/>"#) }).collect();
            let xml = format!(
                r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><slicerCacheDefinition xmlns="{X14}" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" mc:Ignorable="x" xmlns:x="{S}" name="{}" sourceName="{}"><pivotTables><pivotTable tabId="{}" name="{}"/></pivotTables><data><tabular pivotCacheId="{}"><items count="{}">{items}</items></tabular></data></slicerCacheDefinition>"#,
                escape_attr(&sl.cache),
                escape_attr(&f.0),
                g.tab_id,
                escape_attr(&g.name),
                g.pivot_cache_id,
                f.1.len()
            );
            match wb.slicer_caches.iter().find(|c| c.name == sl.cache) {
                Some(c) => replaced.push((c.part.clone(), xml)),
                None => {
                    let path = (1..).map(|n| format!("{base_dir}/slicerCaches/slicerCache_omniP{n}.xml")).find(|p| zip.by_name(p).is_err() && !replaced.iter().any(|(x, _)| x == p)).unwrap_or_default();
                    let rid = (1..).map(|n| format!("rIdOmniPsc{n}")).find(|i| !rels_xml.contains(&format!("Id=\"{i}\""))).unwrap_or_default();
                    let at = rels_xml.rfind("</Relationships>").ok_or("관계 파일이 이상합니다.")?;
                    let target = path.strip_prefix(&format!("{base_dir}/")).unwrap_or(&path).to_string();
                    rels_xml.insert_str(at, &format!(r#"<Relationship Id="{rid}" Type="http://schemas.microsoft.com/office/2007/relationships/slicerCache" Target="{target}"/>"#));
                    if let Some(at) = content_types.rfind("</Types>") {
                        content_types.insert_str(at, &format!(r#"<Override PartName="/{path}" ContentType="application/vnd.ms-excel.slicerCache+xml"/>"#));
                    }
                    replaced.push((path, xml));
                    added.push_str(&format!(r#"<x14:slicerCache r:id="{rid}"/>"#));
                }
            }
        }
        if !added.is_empty() {
            book = merge_ext(&book, PIVOT_CACHES_URI, "x14:slicerCaches", &format!(r#"xmlns:x14="{X14}""#), &added, "workbook");
            ensure_r_namespace(&mut book);
        }
    }
    // 시간 표시 막대 캐시
    if wb.sheets.iter().any(|s| s.timelines_edited) || !pivot_book.generated.is_empty() {
        const TIMELINE_CACHES_URI: &str = "{D0CA8CA8-9F24-4464-BF8E-62219DCF47F9}";
        let used: Vec<&SheetTimeline> = wb.sheets.iter().flat_map(|s| s.timelines.iter()).collect();
        if wb.sheets.iter().any(|s| s.timelines_edited) {
            for c in wb.timeline_caches.iter().filter(|c| !used.iter().any(|t| t.cache == c.name)) {
                if let Some(id) = rels.iter().find(|(_, r)| r.target == c.part).map(|(id, _)| id.clone()) {
                    if let Some((a, b)) = find_relationship(&rels_xml, &id) {
                        rels_xml = format!("{}{}", &rels_xml[..a], &rels_xml[b..]);
                    }
                    for el in all_elements(&book, "x15:timelineCacheRef") {
                        if el.contains(&format!("\"{id}\"")) {
                            book = book.replacen(&el, "", 1);
                        }
                    }
                }
                removed.push(c.part.clone());
                let key = format!("PartName=\"/{}\"", c.part);
                if let Some(p) = content_types.find(&key) {
                    let a = content_types[..p].rfind('<').unwrap_or(p);
                    let b = p + content_types[p..].find("/>").map(|v| v + 2).unwrap_or(0);
                    content_types = format!("{}{}", &content_types[..a], &content_types[b..]);
                }
            }
            if !book.contains("<x15:timelineCacheRef ") {
                book = set_sheet_ext(&book, TIMELINE_CACHES_URI, None, "workbook");
            }
        }
        let mut added = String::new();
        let mut done: Vec<String> = Vec::new();
        for t in &used {
            if done.contains(&t.cache) {
                continue;
            }
            let Some(g) = pivot_book.generated.iter().find(|g| g.name == t.pivot) else { continue };
            let Some(f) = g.fields.iter().find(|f| f.0.eq_ignore_ascii_case(&t.field)) else { continue };
            done.push(t.cache.clone());
            let year = |v: f64| serial_iso(v)[..4].parse::<i32>().unwrap_or(1900);
            let (y1, y2) = if f.3.is_finite() { (year(f.3), year(f.4) + 1) } else { (2000, 2001) };
            let filter = wb.sheets.iter().flat_map(|s| s.pivots.iter()).find(|p| p.name == g.name).and_then(|p| p.date_filter.as_ref()).filter(|d| d.field.eq_ignore_ascii_case(&f.0));
            let (ft, sel) = match filter {
                Some(d) => ("dateBetween", format!(r#"<selection startDate="{}" endDate="{}"/>"#, serial_iso(d.start), serial_iso(d.end))),
                None => ("unknown", String::new()),
            };
            let xml = format!(
                r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><timelineCacheDefinition xmlns="{X15}" xmlns:x15="{X15}" name="{}" sourceName="{}"><pivotTables><pivotTable tabId="{}" name="{}"/></pivotTables><state minimalRefreshVersion="6" lastRefreshVersion="6" pivotCacheId="{}" filterType="{ft}">{sel}<bounds startDate="{y1:04}-01-01T00:00:00" endDate="{y2:04}-01-01T00:00:00"/></state></timelineCacheDefinition>"#,
                escape_attr(&t.cache),
                escape_attr(&f.0),
                g.tab_id,
                escape_attr(&g.name),
                g.pivot_cache_id
            );
            match wb.timeline_caches.iter().find(|c| c.name == t.cache) {
                Some(c) => replaced.push((c.part.clone(), xml)),
                None => {
                    let path = (1..).map(|n| format!("{base_dir}/timelineCaches/timelineCache_omni{n}.xml")).find(|p| zip.by_name(p).is_err() && !replaced.iter().any(|(x, _)| x == p)).unwrap_or_default();
                    let rid = (1..).map(|n| format!("rIdOmniTc{n}")).find(|i| !rels_xml.contains(&format!("Id=\"{i}\""))).unwrap_or_default();
                    let at = rels_xml.rfind("</Relationships>").ok_or("관계 파일이 이상합니다.")?;
                    let target = path.strip_prefix(&format!("{base_dir}/")).unwrap_or(&path).to_string();
                    rels_xml.insert_str(at, &format!(r#"<Relationship Id="{rid}" Type="http://schemas.microsoft.com/office/2011/relationships/timelineCache" Target="{target}"/>"#));
                    if let Some(at) = content_types.rfind("</Types>") {
                        content_types.insert_str(at, &format!(r#"<Override PartName="/{path}" ContentType="application/vnd.ms-excel.timelineCache+xml"/>"#));
                    }
                    replaced.push((path, xml));
                    added.push_str(&format!(r#"<x15:timelineCacheRef r:id="{rid}"/>"#));
                }
            }
        }
        if !added.is_empty() {
            book = merge_ext(&book, TIMELINE_CACHES_URI, "x15:timelineCacheRefs", &format!(r#"xmlns:x15="{X15}""#), &added, "workbook");
            ensure_r_namespace(&mut book);
        }
    }
    // 피벗을 고치거나 지웠으면 어느 피벗도 쓰지 않는 캐시는 뺀다 (남아 있으면 Excel이 열 때 새로 고치지 않는다)
    if wb.sheets.iter().any(|s| s.pivots_edited || !s.removed_pivots.is_empty()) {
        let mut used: Vec<String> = Vec::new();
        let names: Vec<String> = zip.file_names().map(String::from).chain(replaced.iter().map(|(n, _)| n.clone())).collect();
        for part in names.iter().filter(|n| n.contains("/pivotTables/") && n.ends_with(".xml") && !n.contains("/_rels/") && !removed.contains(n)) {
            let rp = rels_path(part);
            let rels_text = replaced.iter().find(|(n, _)| *n == rp).map(|(_, x)| x.clone()).or_else(|| read_entry(&mut zip, &rp).ok()).unwrap_or_default();
            for t in rels_text.split("Target=\"").skip(1).filter_map(|v| v.split('"').next()) {
                used.push(super::docx::resolve_target(part, t));
            }
        }
        let book_rels = {
            let doc = Document::parse(&rels_xml).ok();
            doc.map(|d| d.descendants().filter(|n| n.attribute("Type").is_some_and(|t| t.ends_with("/pivotCacheDefinition"))).filter_map(|n| Some((n.attribute("Id")?.to_string(), super::docx::resolve_target(&book_path, n.attribute("Target")?)))).collect::<Vec<_>>()).unwrap_or_default()
        };
        for (id, target) in book_rels {
            if used.contains(&target) {
                continue;
            }
            if let Some((s, e)) = find_relationship(&rels_xml, &id) {
                rels_xml = format!("{}{}", &rels_xml[..s], &rels_xml[e..]);
            }
            let key = format!(r#" r:id="{id}""#);
            if let Some(p) = book.find(&key) {
                let s = book[..p].rfind('<').unwrap_or(p);
                let e = p + book[p..].find("/>").map(|v| v + 2).unwrap_or(0);
                book = format!("{}{}", &book[..s], &book[e..]);
            }
            // 캐시 · 레코드 부분과 내용 형식
            let records = read_rels(&mut zip, &target).values().map(|r| r.target.clone()).collect::<Vec<_>>();
            for path in std::iter::once(target.clone()).chain(records) {
                let key = format!("PartName=\"/{path}\"");
                if let Some(p) = content_types.find(&key) {
                    let s = content_types[..p].rfind('<').unwrap_or(p);
                    let e = p + content_types[p..].find("/>").map(|v| v + 2).unwrap_or(0);
                    content_types = format!("{}{}", &content_types[..s], &content_types[e..]);
                }
                replaced.retain(|(n, _)| *n != path);
                removed.push(path.clone());
                let rp = rels_path(&path);
                removed.push(rp);
            }
        }
        if book.contains("<pivotCaches></pivotCaches>") {
            book = book.replace("<pivotCaches></pivotCaches>", "");
        }
    }
    replaced.push((book_path.clone(), book));
    // 계산 순서 파일은 지운다 (수식을 고치면 맞지 않는다)
    if any_dirty {
        if let Some((id, path)) = &calc_chain {
            removed.push(path.clone());
            if let Some((s, e)) = find_relationship(&rels_xml, id) {
                rels_xml = format!("{}{}", &rels_xml[..s], &rels_xml[e..]);
            }
            let key = format!("PartName=\"/{path}\"");
            if let Some(p) = content_types.find(&key) {
                let s = content_types[..p].rfind('<').unwrap_or(p);
                let e = p + content_types[p..].find("/>").map(|x| x + 2).unwrap_or(0);
                content_types = format!("{}{}", &content_types[..s], &content_types[e..]);
            }
        }
    }
    if wb.persons_edited && !wb.persons.is_empty() {
        let items: String = wb
            .persons
            .iter()
            .map(|p| format!(r#"<person displayName="{}" id="{}" userId="{}" providerId="{}"/>"#, escape_attr(&p.name), escape_attr(&p.id), escape_attr(p.user_id.as_deref().unwrap_or(&p.name)), escape_attr(p.provider_id.as_deref().unwrap_or("None"))))
            .collect();
        let xml = format!(r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><personList xmlns="http://schemas.microsoft.com/office/spreadsheetml/2018/threadedcomments" xmlns:x="{S}">{items}</personList>"#);
        match rels.values().find(|r| r.kind.ends_with("/person")).map(|r| r.target.clone()) {
            Some(path) => replaced.push((path, xml)),
            None => {
                let path = format!("{base_dir}/persons/person.xml");
                let at = rels_xml.rfind("</Relationships>").unwrap_or(rels_xml.len());
                rels_xml.insert_str(at, &format!(r#"<Relationship Id="rIdOmniPerson" Type="http://schemas.microsoft.com/office/2017/10/relationships/person" Target="persons/person.xml"/>"#));
                if let Some(at) = content_types.rfind("</Types>") {
                    content_types.insert_str(at, &format!(r#"<Override PartName="/{path}" ContentType="application/vnd.ms-excel.person+xml"/>"#));
                }
                replaced.push((path, xml));
            }
        }
    }
    replaced.push((book_rels_path, rels_xml));
    if wb.props_edited {
        if let Some(p) = &wb.props {
            let root_rels = read_rels(&mut zip, "");
            match root_rels.values().find(|r| r.kind.ends_with("/core-properties")).map(|r| r.target.clone()) {
                Some(path) => {
                    if let Ok(xml) = read_entry(&mut zip, &path) {
                        replaced.push((path, patch_core_props(&xml, p)));
                    }
                }
                None => {
                    let path = "docProps/core.xml".to_string();
                    let xml = patch_core_props(r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"></cp:coreProperties>"#, p);
                    let mut rx = read_entry(&mut zip, "_rels/.rels").unwrap_or_else(|_| format!(r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="{REL}"></Relationships>"#));
                    let at = rx.rfind("</Relationships>").unwrap_or(rx.len());
                    rx.insert_str(at, r#"<Relationship Id="rIdOmniCore" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>"#);
                    replaced.push(("_rels/.rels".into(), rx));
                    if let Some(at) = content_types.rfind("</Types>") {
                        content_types.insert_str(at, r#"<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>"#);
                    }
                    replaced.push((path, xml));
                }
            }
        }
    }
    replaced.push(("[Content_Types].xml".into(), content_types));

    // 패키지 쓰기
    let mut out = ZipWriter::new(Cursor::new(Vec::new()));
    let mut written: Vec<String> = Vec::new();
    for i in 0..zip.len() {
        let file = zip.by_index_raw(i).map_err(|e| e.to_string())?;
        let name = file.name().to_string();
        if removed.contains(&name) {
            continue;
        }
        if let Some((_, text)) = replaced.iter().find(|(n, _)| *n == name) {
            drop(file);
            out.start_file(name.clone(), SimpleFileOptions::default().compression_method(CompressionMethod::Deflated)).map_err(|e| e.to_string())?;
            out.write_all(text.as_bytes()).map_err(|e| e.to_string())?;
        } else if let Some((_, bytes)) = binaries.iter().find(|(n, _)| *n == name) {
            // 원본 이진 부분을 새로 쓴 것 (vbaProject.bin)
            drop(file);
            out.start_file(name.clone(), SimpleFileOptions::default().compression_method(CompressionMethod::Deflated)).map_err(|e| e.to_string())?;
            out.write_all(bytes).map_err(|e| e.to_string())?;
        } else {
            out.raw_copy_file(file).map_err(|e| e.to_string())?;
        }
        written.push(name);
    }
    for (name, text) in &replaced {
        if written.contains(name) {
            continue;
        }
        out.start_file(name.clone(), SimpleFileOptions::default().compression_method(CompressionMethod::Deflated)).map_err(|e| e.to_string())?;
        out.write_all(text.as_bytes()).map_err(|e| e.to_string())?;
        written.push(name.clone());
    }
    for (name, bytes) in &binaries {
        if written.contains(name) {
            continue;
        }
        out.start_file(name.clone(), SimpleFileOptions::default().compression_method(CompressionMethod::Stored)).map_err(|e| e.to_string())?;
        out.write_all(bytes).map_err(|e| e.to_string())?;
        written.push(name.clone());
    }
    Ok(out.finish().map_err(|e| e.to_string())?.into_inner())
}

// ───────── 행 · 열을 넣고 지운 시트에 딸린 부분 ─────────

/// 번호 하나를 넣기/지우기에 맞춰 옮긴다 (지운 자리면 그 자리 첫 번호)
fn shift_index(mut i: u32, rows: bool, ops: &[StructOp]) -> u32 {
    for op in ops.iter().filter(|o| o.rows == rows) {
        if op.count > 0 {
            if i >= op.at {
                i += op.count as u32;
            }
        } else {
            let n = (-op.count) as u32;
            if i >= op.at + n {
                i -= n;
            } else if i >= op.at {
                i = op.at;
            }
        }
    }
    i
}

/// <tag>숫자</tag> 꼴 값들을 옮긴다 (그림 고정 위치 · 메모 위치)
fn shift_numbers(xml: &str, tag: &str, rows: bool, ops: &[StructOp]) -> String {
    let open = format!("<{tag}>");
    let close = format!("</{tag}>");
    let mut out = String::with_capacity(xml.len());
    let mut i = 0;
    while let Some(p) = xml[i..].find(&open) {
        let s = i + p + open.len();
        let Some(e) = xml[s..].find(&close).map(|e| s + e) else { break };
        out.push_str(&xml[i..s]);
        match xml[s..e].trim().parse::<u32>() {
            Ok(v) => out.push_str(&shift_index(v, rows, ops).to_string()),
            Err(_) => out.push_str(&xml[s..e]),
        }
        i = e;
    }
    out.push_str(&xml[i..]);
    out
}

/// 속성 값(셀 · 범위)을 옮긴다: ref="B2" · sqref 등
#[cfg(test)]
fn shift_attr_refs(xml: &str, attr: &str, ops: &[StructOp]) -> String {
    let key = format!(" {attr}=\"");
    let mut out = String::with_capacity(xml.len());
    let mut i = 0;
    while let Some(p) = xml[i..].find(&key) {
        let s = i + p + key.len();
        let Some(e) = xml[s..].find('"').map(|e| s + e) else { break };
        out.push_str(&xml[i..s]);
        let v = &xml[s..e];
        let shifted = adjust_sqref(v, ops);
        out.push_str(if shifted.is_empty() { v } else { &shifted });
        i = e;
    }
    out.push_str(&xml[i..]);
    out
}

/// 칸 하나를 가리키는 속성(메모 ref)을 옮긴다. 지운 칸이면 지운 자리 첫 칸으로 (VML 위치와 맞게)
fn shift_cell_attrs(xml: &str, attr: &str, ops: &[StructOp]) -> String {
    let key = format!(" {attr}=\"");
    let mut out = String::with_capacity(xml.len());
    let mut i = 0;
    while let Some(p) = xml[i..].find(&key) {
        let s = i + p + key.len();
        let Some(e) = xml[s..].find('"').map(|e| s + e) else { break };
        out.push_str(&xml[i..s]);
        match super::xlsx::parse_ref(&xml[s..e]) {
            Some((r, c)) => out.push_str(&cell_ref(shift_index(r, true, ops), shift_index(c, false, ops))),
            None => out.push_str(&xml[s..e]),
        }
        i = e;
    }
    out.push_str(&xml[i..]);
    out
}

/// 수식 글 안의 시트 이름을 바꾼다 ('옛 이름'! · 옛이름! → 새 이름!)
fn rename_sheet_refs(f: &str, old: &str, new: &str) -> String {
    let quoted_new = quote_sheet(new);
    let quoted_old = format!("'{}'!", old.replace('\'', "''"));
    let mut out = f.replace(&quoted_old, &format!("{quoted_new}!"));
    // 따옴표 없는 이름: 앞이 이름 글자가 아니어야 한다
    let bare = format!("{old}!");
    let mut i = 0;
    let mut result = String::with_capacity(out.len());
    while let Some(p) = out[i..].find(&bare) {
        let at = i + p;
        let prev = out[..at].chars().last();
        let ok = prev.is_none_or(|c| !(c.is_alphanumeric() || c == '_' || c == '.' || c == '\''));
        result.push_str(&out[i..at]);
        result.push_str(if ok { &quoted_new } else { old });
        result.push('!');
        i = at + bare.len();
    }
    result.push_str(&out[i..]);
    out = result;
    out
}

fn quote_sheet(name: &str) -> String {
    let simple = name.chars().next().is_some_and(|c| c.is_alphabetic() || c == '_') && name.chars().all(|c| c.is_alphanumeric() || c == '_' || c == '.');
    let looks_ref = super::xlsx::parse_ref(name).is_some();
    if simple && !looks_ref { name.to_string() } else { format!("'{}'", name.replace('\'', "''")) }
}

/// 요소 글(<tag>…</tag>)마다 바꾸기
fn map_texts(xml: &str, tag: &str, f: impl Fn(&str) -> String) -> String {
    let open = format!("<{tag}>");
    let close = format!("</{tag}>");
    let mut out = String::with_capacity(xml.len());
    let mut i = 0;
    while let Some(p) = xml[i..].find(&open) {
        let s = i + p + open.len();
        let Some(e) = xml[s..].find(&close).map(|e| s + e) else { break };
        out.push_str(&xml[i..s]);
        out.push_str(&f(&xml[s..e]));
        i = e;
    }
    out.push_str(&xml[i..]);
    out
}

/// 수식(차트 계열 등) 안에서 그 시트를 가리키는 참조를 옮긴다
fn shift_sheet_formula(f: &str, sheet: &str, ops: &[StructOp]) -> String {
    let mut out = String::with_capacity(f.len());
    let mut i = 0;
    let lower = sheet.to_lowercase();
    while let Some(p) = f[i..].find('!') {
        let bang = i + p;
        // ! 앞 시트 이름
        let before = &f[i..bang];
        let (name_start, name) = if before.ends_with('\'') {
            let q = before[..before.len() - 1].rfind('\'').map(|q| i + q).unwrap_or(i);
            (q, f[q + 1..bang - 1].replace("''", "'"))
        } else {
            let s = before.rfind(|c: char| !(c.is_alphanumeric() || c == '_' || c == '.')).map(|s| i + s + 1).unwrap_or(i);
            (s, f[s..bang].to_string())
        };
        out.push_str(&f[i..bang + 1]);
        let rest = &f[bang + 1..];
        let end = rest.find(|c: char| !(c.is_ascii_alphanumeric() || c == '$' || c == ':')).unwrap_or(rest.len());
        let token = &rest[..end];
        let _ = name_start;
        if name.to_lowercase() == lower {
            if let Some(r) = parse_range(token) {
                match adjust_range(r, ops) {
                    Some(nr) => {
                        // $ 고정 표시는 원래 글처럼 붙인다
                        let abs = token.contains('$');
                        let text = range_ref(&nr);
                        out.push_str(&if abs { absolute(&text) } else { text });
                    }
                    None => out.push_str("#REF!"),
                }
            } else {
                out.push_str(token);
            }
        } else {
            out.push_str(token);
        }
        i = bang + 1 + end;
    }
    out.push_str(&f[i..]);
    out
}

fn absolute(r: &str) -> String {
    r.split(':')
        .map(|part| {
            let split = part.find(|c: char| c.is_ascii_digit()).unwrap_or(part.len());
            format!("${}${}", &part[..split], &part[split..])
        })
        .collect::<Vec<_>>()
        .join(":")
}

/// 행 · 열을 넣고 지운 시트의 메모 · 그림 · 표 · 차트 위치를 옮긴 부분들
fn shift_sheet_parts<Rd: std::io::Read + std::io::Seek>(zip: &mut ZipArchive<Rd>, sheet: &Sheet, all_parts: &[String]) -> Vec<(String, String)> {
    let mut out = Vec::new();
    if sheet.ops.is_empty() || sheet.part.is_empty() {
        return out;
    }
    let rels = read_rels(zip, &sheet.part);
    for r in rels.values().filter(|r| !r.external) {
        let Ok(xml) = read_entry(zip, &r.target) else { continue };
        let kind = r.kind.rsplit('/').next().unwrap_or("");
        // 모델에서 새로 쓴 메모는 이미 옮겨져 있다
        if ((sheet.notes_edited || sheet.threads_edited) && (kind == "comments" || kind == "vmlDrawing" || kind == "threadedComment")) || (sheet.pics_edited && kind == "drawing") {
            continue;
        }
        let next = match kind {
            "comments" | "threadedComment" => shift_cell_attrs(&xml, "ref", &sheet.ops),
            "vmlDrawing" => {
                let x = shift_numbers(&xml, "x:Row", true, &sheet.ops);
                shift_numbers(&x, "x:Column", false, &sheet.ops)
            }
            "drawing" => {
                let x = shift_numbers(&xml, "xdr:row", true, &sheet.ops);
                shift_numbers(&x, "xdr:col", false, &sheet.ops)
            }
            // 표는 모델 범위로 새로 쓴다 (rewrite_tables)
            "table" => continue,
            _ => continue,
        };
        if next != xml {
            out.push((r.target.clone(), next));
        }
    }
    let _ = all_parts;
    out
}

/// 차트 계열 수식: 행 · 열을 넣고 지운 시트(원래 이름)를 옮기고, 이름을 바꾼 시트는 새 이름으로
fn fix_charts<Rd: std::io::Read + std::io::Seek>(zip: &mut ZipArchive<Rd>, all_parts: &[String], sheets: &[(String, String, Vec<StructOp>)]) -> Vec<(String, String)> {
    let mut out = Vec::new();
    if sheets.iter().all(|(old, new, ops)| old == new && ops.is_empty()) {
        return out;
    }
    for part in all_parts.iter().filter(|p| p.contains("/charts/chart") && p.ends_with(".xml")) {
        let Ok(xml) = read_entry(zip, part) else { continue };
        let changed = map_texts(&xml, "c:f", |f| {
            let mut t = f.to_string();
            for (old, _, ops) in sheets {
                if !ops.is_empty() {
                    t = shift_sheet_formula(&t, old, ops);
                }
            }
            for (old, new, _) in sheets {
                if old != new {
                    t = rename_sheet_refs(&t, old, new);
                }
            }
            t
        });
        if changed != xml {
            out.push((part.clone(), changed));
        }
    }
    out
}


/// 고친 시트의 하이퍼링크 목록을 모델에서 새로 쓴다 (문서 밖 주소는 시트 관계에 넣는다). → (시트 XML, 바뀐 관계 파일)
fn rewrite_links<Rd: std::io::Read + std::io::Seek>(zip: &mut ZipArchive<Rd>, xml: &str, part: &str, sheet: &Sheet) -> (String, Option<(String, String)>) {
    let rels_name = rels_path(part);
    let existing = read_rels(zip, part);
    let mut items = String::new();
    let mut added = String::new();
    let mut n = 1;
    let mut new_ids: Vec<(String, String)> = Vec::new();
    for l in &sheet.links {
        let r = range_ref(&l.range);
        match (&l.url, &l.location) {
            (Some(url), _) => {
                let id = existing
                    .iter()
                    .find(|(_, rel)| rel.external && rel.target == *url && rel.kind.ends_with("/hyperlink"))
                    .map(|(id, _)| id.clone())
                    .or_else(|| new_ids.iter().find(|(_, u)| u == url).map(|(id, _)| id.clone()))
                    .unwrap_or_else(|| loop {
                        let id = format!("rIdOmniL{n}");
                        n += 1;
                        if !existing.contains_key(&id) {
                            added.push_str(&format!(r#"<Relationship Id="{id}" Type="{R}/hyperlink" Target="{}" TargetMode="External"/>"#, escape_attr(url)));
                            new_ids.push((id.clone(), url.clone()));
                            break id;
                        }
                    });
                items.push_str(&format!(r#"<hyperlink ref="{r}" r:id="{id}"/>"#));
            }
            (None, Some(loc)) => items.push_str(&format!(r#"<hyperlink ref="{r}" location="{}" display="{}"/>"#, escape_attr(loc), escape_attr(loc))),
            _ => {}
        }
    }
    let mut x = xml.to_string();
    if let Some((s, e)) = find_element(&x, "hyperlinks", 0) {
        x = format!("{}{}", &x[..s], &x[e..]);
    }
    if !items.is_empty() {
        // 자리: dataValidations · conditionalFormatting … 뒤, printOptions · pageMargins 앞
        let mut at = find_element(&x, "sheetData", 0).map(|(_, e)| e).unwrap_or(x.len());
        for name in ["sheetCalcPr", "sheetProtection", "protectedRanges", "scenarios", "autoFilter", "sortState", "dataConsolidate", "customSheetViews", "mergeCells", "phoneticPr", "conditionalFormatting", "dataValidations"] {
            let mut from = 0;
            while let Some((_, e)) = find_element(&x, name, from) {
                at = at.max(e);
                from = e;
            }
        }
        x.insert_str(at, &format!("<hyperlinks>{items}</hyperlinks>"));
        // r: 이름공간이 없는 시트면 더한다
        if !x.contains("xmlns:r=") {
            if let Some((ws, _)) = find_element(&x, "worksheet", 0) {
                let (ts, te) = open_tag(&x, ws);
                let tag = set_attr(&x[ts..te], "xmlns:r", R);
                x = format!("{}{tag}{}", &x[..ts], &x[te..]);
            }
        }
    }
    let rels = if added.is_empty() {
        None
    } else {
        let xml = match read_entry(zip, &rels_name) {
            Ok(o) => {
                let at = o.rfind("</Relationships>").unwrap_or(o.len());
                format!("{}{added}{}", &o[..at], &o[at..])
            }
            Err(_) => format!(r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="{REL}">{added}</Relationships>"#),
        };
        Some((rels_name, xml))
    };
    (x, rels)
}

// ───────── 모델에서 새로 쓰는 목록: 자동 필터 · 조건부 서식 · 데이터 유효성 · 메모 ─────────

/// 워크시트 요소 차례 (CT_Worksheet)
const SHEET_ORDER: &[&str] = &[
    "sheetPr", "dimension", "sheetViews", "sheetFormatPr", "cols", "sheetData", "sheetCalcPr", "sheetProtection", "protectedRanges", "scenarios", "autoFilter", "sortState", "dataConsolidate", "customSheetViews", "mergeCells", "phoneticPr", "conditionalFormatting", "dataValidations", "hyperlinks", "printOptions", "pageMargins", "pageSetup", "headerFooter", "rowBreaks", "colBreaks", "customProperties", "cellWatches", "ignoredErrors", "smartTags", "drawing", "legacyDrawing", "legacyDrawingHF", "drawingHF", "picture", "oleObjects", "controls", "webPublishItems", "tableParts", "extLst",
];

/// 정해진 차례에 맞는 자리에 요소를 넣는다 (앞에 와야 하는 요소들 뒤)
fn insert_ordered(x: &mut String, name: &str, block: &str) {
    if block.is_empty() {
        return;
    }
    let idx = SHEET_ORDER.iter().position(|n| *n == name).unwrap_or(SHEET_ORDER.len());
    let mut at = find_element(x, "sheetData", 0).map(|(_, e)| e).unwrap_or(0);
    for earlier in &SHEET_ORDER[..idx] {
        let mut from = 0;
        while let Some((_, e)) = find_element(x, earlier, from) {
            at = at.max(e);
            from = e;
        }
    }
    if at == 0 {
        at = x.rfind("</worksheet>").unwrap_or(x.len());
    }
    x.insert_str(at, block);
}

/// 요소를 모두 뺀다
fn remove_all(x: &mut String, name: &str) {
    while let Some((s, e)) = find_element(x, name, 0) {
        *x = format!("{}{}", &x[..s], &x[e..]);
    }
}

/// 요소들 (차례대로)
fn all_elements(x: &str, name: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut from = 0;
    while let Some((s, e)) = find_element(x, name, from) {
        out.push(x[s..e].to_string());
        from = e;
    }
    out
}

/// 요소 여는 태그의 속성 하나를 바꾼다
fn set_element_attr(el: &str, name: &str, value: &str) -> String {
    let (ts, te) = open_tag(el, 0);
    format!("{}{}", set_attr(&el[ts..te], name, value), &el[te..])
}

fn sqref_of(ranges: &[Range]) -> String {
    ranges.iter().map(range_ref).collect::<Vec<_>>().join(" ")
}

/// 조건부 서식 모양 (dxf) 목록: 원본 뒤에 붙인다
struct Dxfs {
    base: usize,
    items: Vec<String>,
}

impl Dxfs {
    fn read(styles: Option<&str>) -> Dxfs {
        let base = styles
            .and_then(|x| find_element(x, "dxfs", 0).map(|(s, e)| x[s..e].matches("<dxf>").count() + x[s..e].matches("<dxf ").count() + x[s..e].matches("<dxf/>").count()))
            .unwrap_or(0);
        Dxfs { base, items: Vec::new() }
    }

    fn id(&mut self, st: &CondStyle) -> usize {
        let mut font = String::new();
        if st.bold == Some(true) {
            font.push_str("<b/>");
        }
        if st.italic == Some(true) {
            font.push_str("<i/>");
        }
        if st.strike == Some(true) {
            font.push_str("<strike/>");
        }
        if st.underline == Some(true) {
            font.push_str("<u/>");
        }
        if let Some(c) = &st.color {
            font.push_str(&format!("<color {}/>", color_attr(c)));
        }
        let mut x = String::from("<dxf>");
        if !font.is_empty() {
            x.push_str(&format!("<font>{font}</font>"));
        }
        if let Some(c) = &st.fill {
            x.push_str(&format!("<fill><patternFill><bgColor {}/></patternFill></fill>", color_attr(c)));
        }
        x.push_str("</dxf>");
        match self.items.iter().position(|i| *i == x) {
            Some(i) => self.base + i,
            None => {
                self.items.push(x);
                self.base + self.items.len() - 1
            }
        }
    }
}

fn cf_rule_xml(r: &CondRule, priority: i32, dxfs: &mut Dxfs) -> String {
    let mut a = format!(r#"<cfRule type="{}""#, escape_attr(&r.kind));
    let scale = matches!(r.kind.as_str(), "colorScale" | "dataBar" | "iconSet");
    if let (Some(st), false) = (&r.style, scale) {
        a.push_str(&format!(r#" dxfId="{}""#, dxfs.id(st)));
    }
    a.push_str(&format!(r#" priority="{priority}""#));
    if r.stop {
        a.push_str(r#" stopIfTrue="1""#);
    }
    if r.above == Some(false) {
        a.push_str(r#" aboveAverage="0""#);
    }
    if r.kind == "top10" {
        a.push_str(&format!(r#" rank="{}""#, r.rank.unwrap_or(10)));
        if r.percent {
            a.push_str(r#" percent="1""#);
        }
        if r.bottom {
            a.push_str(r#" bottom="1""#);
        }
    }
    if let Some(op) = &r.operator {
        a.push_str(&format!(r#" operator="{}""#, escape_attr(op)));
    }
    if let Some(t) = &r.text {
        a.push_str(&format!(r#" text="{}""#, escape_attr(t)));
    }
    a.push('>');
    let cfvo = |s: &CondStop| match &s.value {
        Some(v) => format!(r#"<cfvo type="{}" val="{}"/>"#, escape_attr(&s.kind), escape_attr(v)),
        None => format!(r#"<cfvo type="{}"/>"#, escape_attr(&s.kind)),
    };
    match r.kind.as_str() {
        "colorScale" => {
            a.push_str("<colorScale>");
            for s in &r.stops {
                a.push_str(&cfvo(s));
            }
            for s in &r.stops {
                a.push_str(&format!("<color {}/>", color_attr(s.color.as_deref().unwrap_or("#FFFFFF"))));
            }
            a.push_str("</colorScale>");
        }
        "iconSet" => {
            let mut attrs = format!(r#" iconSet="{}""#, escape_attr(r.icon_set.as_deref().unwrap_or("3TrafficLights1")));
            if r.reverse {
                attrs.push_str(r#" reverse="1""#);
            }
            if r.icon_only {
                attrs.push_str(r#" showValue="0""#);
            }
            a.push_str(&format!("<iconSet{attrs}>"));
            for s in &r.stops {
                a.push_str(&cfvo(s));
            }
            a.push_str("</iconSet>");
        }
        "dataBar" => {
            a.push_str("<dataBar>");
            let stops: Vec<CondStop> = if r.stops.len() >= 2 { r.stops.clone() } else { vec![CondStop { kind: "min".into(), value: None, color: None }, CondStop { kind: "max".into(), value: None, color: None }] };
            for s in stops.iter().take(2) {
                a.push_str(&cfvo(s));
            }
            let color = r.stops.iter().find_map(|s| s.color.clone()).unwrap_or_else(|| "#638EC6".into());
            a.push_str(&format!("<color {}/>", color_attr(&color)));
            a.push_str("</dataBar>");
        }
        _ => {}
    }
    for f in &r.formulas {
        a.push_str(&format!("<formula>{}</formula>", escape(&add_xlfn(f))));
    }
    a.push_str("</cfRule>");
    a
}

fn validation_xml(v: &Validation, sqref: &str) -> String {
    let mut a = String::from("<dataValidation");
    if v.kind != "none" && v.kind != "any" {
        a.push_str(&format!(r#" type="{}""#, escape_attr(&v.kind)));
    }
    if let Some(es) = v.error_style.as_ref().filter(|s| *s != "stop") {
        a.push_str(&format!(r#" errorStyle="{}""#, escape_attr(es)));
    }
    if let Some(op) = v.operator.as_ref().filter(|_| !matches!(v.kind.as_str(), "list" | "custom" | "none" | "any")) {
        a.push_str(&format!(r#" operator="{}""#, escape_attr(op)));
    }
    if v.allow_blank {
        a.push_str(r#" allowBlank="1""#);
    }
    a.push_str(r#" showInputMessage="1" showErrorMessage="1""#);
    for (name, val) in [("errorTitle", &v.error_title), ("error", &v.error), ("promptTitle", &v.prompt_title), ("prompt", &v.prompt)] {
        if let Some(t) = val {
            a.push_str(&format!(r#" {name}="{}""#, escape_attr(t)));
        }
    }
    a.push_str(&format!(r#" sqref="{sqref}">"#));
    if let Some(f) = &v.source {
        a.push_str(&format!("<formula1>{}</formula1>", escape(&add_xlfn(f))));
    }
    if let Some(f) = &v.formula2 {
        a.push_str(&format!("<formula2>{}</formula2>", escape(&add_xlfn(f))));
    }
    a.push_str("</dataValidation>");
    a
}

fn auto_filter_xml(af: &AutoFilter) -> String {
    let mut cols = String::new();
    for c in &af.columns {
        let vals: String = c.values.iter().map(|v| format!(r#"<filter val="{}"/>"#, escape_attr(v))).collect();
        cols.push_str(&format!(r#"<filterColumn colId="{}"><filters{}>{vals}</filters></filterColumn>"#, c.col, if c.blank { r#" blank="1""# } else { "" }));
    }
    if cols.is_empty() {
        format!(r#"<autoFilter ref="{}"/>"#, range_ref(&af.range))
    } else {
        format!(r#"<autoFilter ref="{}">{cols}</autoFilter>"#, range_ref(&af.range))
    }
}

/// sheetPr: 탭 색 (모델대로), 페이지 설정을 바꿨으면 한 페이지에 맞추기
fn patch_sheet_pr(xml: &str, sheet: &Sheet) -> String {
    let mut x = xml.to_string();
    let had = find_element(&x, "sheetPr", 0);
    let original_color = had.and_then(|(s, e)| find_element(&x[s..e], "tabColor", 0).map(|(a, b)| x[s + a..s + b].to_string()));
    let fit = sheet.page.as_ref().map(|p| p.fit).unwrap_or(false);
    // 아무것도 바꿀 게 없으면 그대로 (원본 tabColor가 테마 색이라 모델과 다른 꼴이어도 같은 색이면 둔다)
    let model_color = sheet.tab_color.as_ref().map(|c| format!("<tabColor {}/>", color_attr(c)));
    let color_xml = match (&original_color, &model_color) {
        (Some(o), Some(_)) if !sheet.tab_color_edited => Some(o.clone()),
        (_, m) => m.clone(),
    };
    let code_missing = sheet.code_name.as_ref().is_some_and(|c| !had.is_some_and(|(s, e)| x[s..e].contains(&format!("codeName=\"{}\"", escape_attr(c)))));
    if had.is_none() && color_xml.is_none() && !(sheet.page_edited && fit) && !sheet.summary_above && !sheet.summary_left && !code_missing {
        return x;
    }
    let (s, e) = match had {
        Some(r) => r,
        None => {
            let (ws, _) = find_element(&x, "worksheet", 0).unwrap_or((0, 0));
            let (_, te) = open_tag(&x, ws);
            x.insert_str(te, "<sheetPr/>");
            (te, te + "<sheetPr/>".len())
        }
    };
    let el = &x[s..e];
    let (ts, te) = open_tag(el, 0);
    let open_owned = match &sheet.code_name {
        Some(c) => set_attr(&el[ts..te], "codeName", c),
        None => el[ts..te].to_string(),
    };
    let open = open_owned.as_str();
    let self_closing = open.ends_with("/>");
    let mut inner = if self_closing { String::new() } else { el[te..el.len() - "</sheetPr>".len()].to_string() };
    remove_all(&mut inner, "tabColor");
    if sheet.page_edited {
        match find_element(&inner, "pageSetUpPr", 0) {
            Some((ps, pe)) => {
                let (a, b) = open_tag(&inner, ps);
                let tag = if fit { set_attr(&inner[a..b], "fitToPage", "1") } else { remove_attr(&inner[a..b], "fitToPage") };
                inner = format!("{}{tag}{}", &inner[..a], &inner[b..]);
                let _ = pe;
            }
            None if fit => inner.push_str(r#"<pageSetUpPr fitToPage="1"/>"#),
            None => {}
        }
    }
    // 윤곽 요약 위치 (tabColor 다음, pageSetUpPr 앞)
    match find_element(&inner, "outlinePr", 0) {
        Some((os, _)) => {
            let (a, b) = open_tag(&inner, os);
            let mut tag = if sheet.summary_above { set_attr(&inner[a..b], "summaryBelow", "0") } else { remove_attr(&inner[a..b], "summaryBelow") };
            tag = if sheet.summary_left { set_attr(&tag, "summaryRight", "0") } else { remove_attr(&tag, "summaryRight") };
            inner = format!("{}{tag}{}", &inner[..a], &inner[b..]);
        }
        None if sheet.summary_above || sheet.summary_left => {
            let mut tag = String::from("<outlinePr");
            if sheet.summary_above {
                tag.push_str(r#" summaryBelow="0""#);
            }
            if sheet.summary_left {
                tag.push_str(r#" summaryRight="0""#);
            }
            tag.push_str("/>");
            let at = find_element(&inner, "pageSetUpPr", 0).map(|(a, _)| a).unwrap_or(inner.len());
            inner.insert_str(at, &tag);
        }
        None => {}
    }
    if let Some(c) = color_xml {
        inner.insert_str(0, &c);
    }
    let open = if self_closing { format!("{}>", &open[..open.len() - 2]) } else { open.to_string() };
    format!("{}{open}{inner}</sheetPr>{}", &x[..s], &x[e..])
}

const SPARK_URI: &str = "{05C60535-1F16-4fd2-B633-F4F36F0B64E0}";

/// 스파크라인을 모델에서 새로 쓴다 (extLst 안 묶음)
fn rewrite_sparklines(xml: &str, sheet: &Sheet) -> String {
    let mut x = xml.to_string();
    if !sheet.sparklines_edited {
        return x;
    }
    // 원본 스파크라인 ext 빼기
    if let Some((ls, le)) = find_element(&x, "extLst", 0) {
        let mut list = x[ls..le].to_string();
        let mut from = 0;
        while let Some((es, ee)) = find_element(&list, "ext", from) {
            if list[es..ee].contains(SPARK_URI) {
                list = format!("{}{}", &list[..es], &list[ee..]);
            } else {
                from = ee;
            }
        }
        let empty = !list.contains("<ext");
        x = format!("{}{}{}", &x[..ls], if empty { "" } else { &list }, &x[le..]);
    }
    if sheet.sparklines.is_empty() {
        return x;
    }
    let rgb = |c: &Option<String>, d: &str| format!(r#"rgb="FF{}""#, c.as_deref().unwrap_or(d).trim_start_matches('#').to_ascii_uppercase());
    let mut groups = String::new();
    for g in &sheet.sparklines {
        let mut a = String::new();
        if g.kind != "line" {
            a.push_str(&format!(r#" type="{}""#, escape_attr(&g.kind)));
        }
        for (on, name) in [(g.markers, "markers"), (g.high, "high"), (g.low, "low"), (g.first, "first"), (g.last, "last"), (g.negative, "negative")] {
            if on {
                a.push_str(&format!(r#" {name}="1""#));
            }
        }
        let items: String = g
            .items
            .iter()
            .map(|sp| format!("<x14:sparkline><xm:f>{}</xm:f><xm:sqref>{}</xm:sqref></x14:sparkline>", escape(&sp.source), cell_ref(sp.row, sp.col)))
            .collect();
        groups.push_str(&format!(
            r#"<x14:sparklineGroup displayEmptyCellsAs="gap"{a}><x14:colorSeries {}/><x14:colorNegative {}/><x14:colorAxis rgb="FF000000"/><x14:colorMarkers {}/><x14:colorFirst rgb="FFD00000"/><x14:colorLast rgb="FFD00000"/><x14:colorHigh rgb="FFD00000"/><x14:colorLow rgb="FFD00000"/><x14:sparklines>{items}</x14:sparklines></x14:sparklineGroup>"#,
            rgb(&g.color, "#376092"),
            rgb(&g.negative_color, "#D00000"),
            rgb(&g.marker_color, "#D00000")
        ));
    }
    let ext = format!(r#"<ext uri="{SPARK_URI}" xmlns:x14="http://schemas.microsoft.com/office/spreadsheetml/2009/9/main"><x14:sparklineGroups xmlns:xm="http://schemas.microsoft.com/office/excel/2006/main">{groups}</x14:sparklineGroups></ext>"#);
    match find_element(&x, "extLst", 0) {
        Some((_, le)) => {
            let at = le - "</extLst>".len();
            x.insert_str(at, &ext);
        }
        None => {
            let at = x.rfind("</worksheet>").unwrap_or(x.len());
            x.insert_str(at, &format!("<extLst>{ext}</extLst>"));
        }
    }
    x
}

/// 시트 보호를 모델에서 새로 쓴다
fn rewrite_protection(xml: &str, sheet: &Sheet) -> String {
    let mut x = xml.to_string();
    if !sheet.protection_edited {
        return x;
    }
    remove_all(&mut x, "sheetProtection");
    remove_all(&mut x, "protectedRanges");
    insert_ordered(&mut x, "protectedRanges", &protected_ranges_xml(sheet));
    let Some(p) = &sheet.protection else { return x };
    let mut a = String::new();
    if let (Some(alg), Some(h), Some(salt)) = (&p.algorithm, &p.hash, &p.salt) {
        a.push_str(&format!(r#" algorithmName="{}" hashValue="{}" saltValue="{}" spinCount="{}""#, escape_attr(alg), escape_attr(h), escape_attr(salt), p.spin.unwrap_or(100000)));
    } else if let Some(pw) = &p.password {
        a.push_str(&format!(r#" password="{}""#, escape_attr(pw)));
    }
    a.push_str(r#" sheet="1" objects="1" scenarios="1""#);
    for k in &p.allow {
        a.push_str(&format!(r#" {}="0""#, escape_attr(k)));
    }
    if p.no_select_locked {
        a.push_str(r#" selectLockedCells="1""#);
    }
    if p.no_select_unlocked {
        a.push_str(r#" selectUnlockedCells="1""#);
    }
    insert_ordered(&mut x, "sheetProtection", &format!("<sheetProtection{a}/>"));
    x
}

fn protected_ranges_xml(sheet: &Sheet) -> String {
    let items: String = sheet
        .protected_ranges
        .iter()
        .filter(|p| !p.ranges.is_empty())
        .map(|p| {
            let mut a = format!(r#" sqref="{}" name="{}""#, sqref_of(&p.ranges), escape_attr(&p.name));
            if let (Some(alg), Some(h), Some(salt)) = (&p.algorithm, &p.hash, &p.salt) {
                a.push_str(&format!(r#" algorithmName="{}" hashValue="{}" saltValue="{}" spinCount="{}""#, escape_attr(alg), escape_attr(h), escape_attr(salt), p.spin.unwrap_or(100000)));
            } else if let Some(pw) = &p.password {
                a.push_str(&format!(r#" password="{}""#, escape_attr(pw)));
            }
            format!("<protectedRange{a}/>")
        })
        .collect();
    if items.is_empty() { String::new() } else { format!("<protectedRanges>{items}</protectedRanges>") }
}

/// 페이지 설정을 모델에서 새로 쓴다 (printOptions · pageMargins · pageSetup)
fn rewrite_page(xml: &str, sheet: &Sheet) -> String {
    let mut x = xml.to_string();
    if !sheet.page_edited {
        return x;
    }
    let page = sheet.page.clone().unwrap_or_default();
    // pageSetup의 프린터 설정 관계(r:id)는 둔다
    let rid = find_element(&x, "pageSetup", 0).and_then(|(s, e)| x[s..e].split("r:id=\"").nth(1).and_then(|v| v.split('"').next()).map(String::from));
    for name in ["printOptions", "pageMargins", "pageSetup", "headerFooter"] {
        remove_all(&mut x, name);
    }
    let mut po = String::new();
    for (on, name) in [(page.center_h, "horizontalCentered"), (page.center_v, "verticalCentered"), (page.headings, "headings"), (page.gridlines, "gridLines")] {
        if on {
            po.push_str(&format!(r#" {name}="1""#));
        }
    }
    if !po.is_empty() {
        insert_ordered(&mut x, "printOptions", &format!("<printOptions{po}/>"));
    }
    let m = page.margins.unwrap_or([0.7, 0.7, 0.75, 0.75, 0.3, 0.3]);
    insert_ordered(&mut x, "pageMargins", &format!(r#"<pageMargins left="{}" right="{}" top="{}" bottom="{}" header="{}" footer="{}"/>"#, m[0], m[1], m[2], m[3], m[4], m[5]));
    let mut ps = String::new();
    if let Some(p) = page.paper {
        ps.push_str(&format!(r#" paperSize="{p}""#));
    }
    if let Some(v) = page.scale {
        ps.push_str(&format!(r#" scale="{v}""#));
    }
    if page.fit {
        ps.push_str(&format!(r#" fitToWidth="{}" fitToHeight="{}""#, page.fit_width.unwrap_or(1), page.fit_height.unwrap_or(0)));
    }
    if page.over_then_down {
        ps.push_str(r#" pageOrder="overThenDown""#);
    }
    if let Some(o) = &page.orientation {
        ps.push_str(&format!(r#" orientation="{}""#, escape_attr(o)));
    }
    if page.black_and_white {
        ps.push_str(r#" blackAndWhite="1""#);
    }
    if page.draft {
        ps.push_str(r#" draft="1""#);
    }
    if let Some(n) = page.first_page {
        ps.push_str(&format!(r#" firstPageNumber="{n}" useFirstPageNumber="1""#));
    }
    if let Some(id) = rid {
        ps.push_str(&format!(r#" r:id="{}""#, escape_attr(&id)));
    }
    if !ps.is_empty() {
        insert_ordered(&mut x, "pageSetup", &format!("<pageSetup{ps}/>"));
    }
    let mut hf = String::new();
    for (tag, v) in [("oddHeader", &page.header), ("oddFooter", &page.footer), ("evenHeader", &page.even_header), ("evenFooter", &page.even_footer), ("firstHeader", &page.first_header), ("firstFooter", &page.first_footer)] {
        if let Some(t) = v.as_ref().filter(|t| !t.is_empty()) {
            hf.push_str(&format!("<{tag}>{}</{tag}>", escape(t)));
        }
    }
    if !hf.is_empty() || page.different_first || page.different_odd_even {
        let mut a = String::new();
        if page.different_odd_even {
            a.push_str(r#" differentOddEven="1""#);
        }
        if page.different_first {
            a.push_str(r#" differentFirst="1""#);
        }
        insert_ordered(&mut x, "headerFooter", &format!("<headerFooter{a}>{hf}</headerFooter>"));
    }
    x
}

/// 사용자 지정 보기 하나 (시트 쪽)
fn custom_sheet_view_xml(v: &SheetCustomView) -> String {
    if let Some(r) = &v.raw {
        return r.clone();
    }
    let mut a = format!(r#" guid="{}""#, escape_attr(&v.guid));
    if let Some(z) = v.zoom {
        a.push_str(&format!(r#" scale="{z}""#));
    }
    for (on, attr) in [(v.show_formulas, r#" showFormulas="1""#), (v.hide_grid, r#" showGridLines="0""#), (v.hide_headers, r#" showRowCol="0""#), (v.hide_zeros, r#" zeroValues="0""#), (v.hidden_rows, r#" hiddenRows="1""#), (v.hidden_cols, r#" hiddenColumns="1""#), (v.hidden, r#" state="hidden""#)] {
        if on {
            a.push_str(attr);
        }
    }
    if let Some(view) = &v.view {
        a.push_str(&format!(r#" view="{}""#, escape_attr(view)));
    }
    if let Some(t) = &v.top_left {
        a.push_str(&format!(r#" topLeftCell="{}""#, escape_attr(t)));
    }
    let mut body = String::new();
    if let Some(page) = &v.page {
        let mut po = String::new();
        for (on, name) in [(page.center_h, "horizontalCentered"), (page.center_v, "verticalCentered"), (page.headings, "headings"), (page.gridlines, "gridLines")] {
            if on {
                po.push_str(&format!(r#" {name}="1""#));
            }
        }
        if !po.is_empty() {
            body.push_str(&format!("<printOptions{po}/>"));
        }
        let m = page.margins.unwrap_or([0.7, 0.7, 0.75, 0.75, 0.3, 0.3]);
        body.push_str(&format!(r#"<pageMargins left="{}" right="{}" top="{}" bottom="{}" header="{}" footer="{}"/>"#, m[0], m[1], m[2], m[3], m[4], m[5]));
        let mut ps = String::new();
        if let Some(p) = page.paper {
            ps.push_str(&format!(r#" paperSize="{p}""#));
        }
        if let Some(s) = page.scale {
            ps.push_str(&format!(r#" scale="{s}""#));
        }
        if page.fit {
            ps.push_str(&format!(r#" fitToWidth="{}" fitToHeight="{}""#, page.fit_width.unwrap_or(1), page.fit_height.unwrap_or(0)));
        }
        if let Some(o) = &page.orientation {
            ps.push_str(&format!(r#" orientation="{}""#, escape_attr(o)));
        }
        if !ps.is_empty() {
            body.push_str(&format!("<pageSetup{ps}/>"));
        }
    } else {
        body.push_str(r#"<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/>"#);
    }
    format!("<customSheetView{a}>{body}</customSheetView>")
}

/// 오류 무시 · 페이지 나누기 · 시나리오 · 사용자 지정 보기를 모델에서 새로 쓴다
fn rewrite_misc(xml: &str, sheet: &Sheet) -> String {
    let mut x = xml.to_string();
    if sheet.custom_views_edited {
        remove_all(&mut x, "customSheetViews");
        if !sheet.custom_views.is_empty() {
            let items: String = sheet.custom_views.iter().map(custom_sheet_view_xml).collect();
            insert_ordered(&mut x, "customSheetViews", &format!("<customSheetViews>{items}</customSheetViews>"));
        }
    }
    if sheet.ignored_edited {
        remove_all(&mut x, "ignoredErrors");
        let items: String = sheet
            .ignored_errors
            .iter()
            .filter(|g| !g.ranges.is_empty() && !g.kinds.is_empty())
            .map(|g| format!(r#"<ignoredError sqref="{}"{}/>"#, sqref_of(&g.ranges), g.kinds.iter().map(|k| format!(r#" {}="1""#, escape_attr(k))).collect::<String>()))
            .collect();
        if !items.is_empty() {
            insert_ordered(&mut x, "ignoredErrors", &format!("<ignoredErrors>{items}</ignoredErrors>"));
        }
    }
    if sheet.breaks_edited {
        remove_all(&mut x, "rowBreaks");
        remove_all(&mut x, "colBreaks");
        for (name, list, max) in [("rowBreaks", &sheet.row_breaks, 16383u32), ("colBreaks", &sheet.col_breaks, 1048575u32)] {
            let mut ids: Vec<u32> = list.iter().copied().filter(|v| *v > 0).collect();
            ids.sort_unstable();
            ids.dedup();
            if ids.is_empty() {
                continue;
            }
            let brks: String = ids.iter().map(|id| format!(r#"<brk id="{id}" max="{max}" man="1"/>"#)).collect();
            insert_ordered(&mut x, name, &format!(r#"<{name} count="{n}" manualBreakCount="{n}">{brks}</{name}>"#, n = ids.len()));
        }
    }
    if sheet.scenarios_edited {
        remove_all(&mut x, "scenarios");
        if !sheet.scenarios.is_empty() {
            let items: String = sheet
                .scenarios
                .iter()
                .map(|sc| {
                    let mut a = format!(r#" name="{}" count="{}""#, escape_attr(&sc.name), sc.cells.len());
                    if sc.locked {
                        a.push_str(r#" locked="1""#);
                    }
                    if sc.hidden {
                        a.push_str(r#" hidden="1""#);
                    }
                    if let Some(u) = &sc.user {
                        a.push_str(&format!(r#" user="{}""#, escape_attr(u)));
                    }
                    if let Some(c) = &sc.comment {
                        a.push_str(&format!(r#" comment="{}""#, escape_attr(c)));
                    }
                    let cells: String = sc.cells.iter().map(|c| format!(r#"<inputCells r="{}" val="{}"/>"#, cell_ref(c.row, c.col), escape_attr(&c.value))).collect();
                    format!("<scenario{a}>{cells}</scenario>")
                })
                .collect();
            insert_ordered(&mut x, "scenarios", &format!(r#"<scenarios current="0" show="0">{items}</scenarios>"#));
        }
    }
    x
}

/// 편집으로 바꾼 자동 필터 · 조건부 서식 · 데이터 유효성을 모델에서 새로 쓴다.
/// 원본에 있던 요소(raw 번호)는 원본 XML을 두고 범위만 모델 것으로 바꾼다.
fn rewrite_lists(xml: &str, original: &str, sheet: &Sheet, dxfs: &mut Dxfs) -> String {
    let mut x = xml.to_string();
    if sheet.filter_edited {
        remove_all(&mut x, "autoFilter");
        if let Some(af) = &sheet.auto_filter {
            insert_ordered(&mut x, "autoFilter", &auto_filter_xml(af));
        }
    }
    if sheet.cond_edited {
        let originals = all_elements(original, "conditionalFormatting");
        remove_all(&mut x, "conditionalFormatting");
        let mut priority = sheet.conditional.iter().flat_map(|c| c.rules.iter().map(|r| r.priority)).max().unwrap_or(0);
        let mut block = String::new();
        for cf in &sheet.conditional {
            let sqref = sqref_of(&cf.ranges);
            if sqref.is_empty() {
                continue;
            }
            match cf.raw.and_then(|i| originals.get(i as usize)) {
                Some(el) => {
                    // 규칙은 모델 차례대로: 고치지 않은 원본 규칙은 원본 요소 (우선순위 · 중지만 모델 것), 고친 · 새 규칙은 새로 쓴다
                    let el = set_element_attr(el, "sqref", &sqref);
                    let orig_rules = all_elements(&el, "cfRule");
                    let rules: String = cf
                        .rules
                        .iter()
                        .map(|r| match r.raw.and_then(|j| orig_rules.get(j as usize)).filter(|_| !r.edited) {
                            Some(rx) => {
                                let mut rx = set_element_attr(rx, "priority", &r.priority.to_string());
                                let (ts, te) = open_tag(&rx, 0);
                                let tag = if r.stop { set_attr(&rx[ts..te], "stopIfTrue", "1") } else { remove_attr(&rx[ts..te], "stopIfTrue") };
                                rx = format!("{}{tag}{}", &rx[..ts], &rx[te..]);
                                rx
                            }
                            None => cf_rule_xml(r, if r.priority > 0 { r.priority } else { priority += 1; priority }, dxfs),
                        })
                        .collect();
                    if rules.is_empty() {
                        continue;
                    }
                    // 원본 묶음의 여는 태그 · cfRule 밖 요소(extLst 등)는 그대로
                    let (ts, te) = open_tag(&el, 0);
                    let mut inner = el[te..el.len() - "</conditionalFormatting>".len().min(el.len() - te)].to_string();
                    if el.ends_with("/>") {
                        inner.clear();
                    }
                    remove_all(&mut inner, "cfRule");
                    let open = if el[ts..te].ends_with("/>") { format!("{}>", &el[ts..te - 2]) } else { el[ts..te].to_string() };
                    block.push_str(&format!("{open}{rules}{inner}</conditionalFormatting>"));
                }
                None => {
                    let rules: String = cf
                        .rules
                        .iter()
                        .map(|r| {
                            let p = if r.priority > 0 {
                                r.priority
                            } else {
                                priority += 1;
                                priority
                            };
                            cf_rule_xml(r, p, dxfs)
                        })
                        .collect();
                    if !rules.is_empty() {
                        block.push_str(&format!(r#"<conditionalFormatting sqref="{sqref}">{rules}</conditionalFormatting>"#));
                    }
                }
            }
        }
        insert_ordered(&mut x, "conditionalFormatting", &block);
    }
    if sheet.valid_edited {
        let originals = all_elements(original, "dataValidation");
        remove_all(&mut x, "dataValidations");
        let mut items = Vec::new();
        for v in &sheet.validations {
            let sqref = sqref_of(&v.ranges);
            if sqref.is_empty() {
                continue;
            }
            items.push(match v.raw.and_then(|i| originals.get(i as usize)) {
                Some(el) => set_element_attr(el, "sqref", &sqref),
                None => validation_xml(v, &sqref),
            });
        }
        if !items.is_empty() {
            insert_ordered(&mut x, "dataValidations", &format!(r#"<dataValidations count="{}">{}</dataValidations>"#, items.len(), items.concat()));
        }
    }
    x
}

fn ensure_r_namespace(x: &mut String) {
    if x.contains("xmlns:r=") {
        return;
    }
    if let Some((ws, _)) = find_element(x, "worksheet", 0) {
        let (ts, te) = open_tag(x, ws);
        let tag = set_attr(&x[ts..te], "xmlns:r", R);
        *x = format!("{}{tag}{}", &x[..ts], &x[te..]);
    }
}

const VML_HEAD: &str = r#"<xml xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel">"#;
const NOTE_SHAPETYPE: &str = r#"<v:shapetype id="_x0000_t202" coordsize="21600,21600" o:spt="202" path="m,l,21600r21600,l21600,xe"><v:stroke joinstyle="miter"/><v:path gradientshapeok="t" o:connecttype="rect"/></v:shapetype>"#;

fn note_shape(id: u32, n: &SheetNote, z: usize) -> String {
    format!(
        r##"<v:shape id="_x0000_s{id}" type="#_x0000_t202" style="position:absolute;margin-left:80pt;margin-top:2pt;width:120pt;height:60pt;z-index:{z};visibility:hidden" fillcolor="#ffffe1" o:insetmode="auto"><v:fill color2="#ffffe1"/><v:shadow on="t" color="black" obscured="t"/><v:path o:connecttype="none"/><v:textbox style="mso-direction-alt:auto"><div style="text-align:left"></div></v:textbox><x:ClientData ObjectType="Note"><x:MoveWithCells/><x:SizeWithCells/><x:Anchor>{}, 15, {}, 2, {}, 15, {}, 16</x:Anchor><x:AutoFill>False</x:AutoFill><x:Row>{}</x:Row><x:Column>{}</x:Column></x:ClientData></v:shape>"##,
        n.col + 1,
        n.row,
        n.col + 3,
        n.row + 4,
        n.row,
        n.col
    )
}

/// VML에서 메모 모양만 뺀다
const CONTROL_SHAPETYPE: &str = r#"<v:shapetype id="_x0000_t201" coordsize="21600,21600" o:spt="201" path="m,l,21600r21600,l21600,xe"><v:stroke joinstyle="miter"/><v:path shadowok="f" o:extrusionok="f" strokeok="f" fillok="f" o:connecttype="rect"/><o:lock v:ext="edit" shapetype="t"/></v:shapetype>"#;

/// 양식 컨트롤 VML 모양
fn control_shape(id: u32, c: &FormControl, z: usize) -> String {
    let anchor = format!("{}, {}, {}, {}, {}, {}, {}, {}", c.from[0] as i64, c.from[1].round() as i64, c.from[2] as i64, c.from[3].round() as i64, c.to[0] as i64, c.to[1].round() as i64, c.to[2] as i64, c.to[3].round() as i64);
    let text = c.text.as_deref().unwrap_or("");
    let font = |align: &str, size: u32| format!(r#"<v:textbox style='mso-direction-alt:auto' o:singleclick="f"><div style='text-align:{align}'><font face="맑은 고딕" size="{size}" color="auto">{}</font></div></v:textbox>"#, escape(text).replace('\n', "<br>"));
    let mut data = format!("<x:Anchor>{anchor}</x:Anchor>");
    let opt = |data: &mut String, name: &str, v: Option<String>| {
        if let Some(v) = v {
            data.push_str(&format!("<x:{name}>{}</x:{name}>", escape(&v)));
        }
    };
    let (attrs, inner) = match c.kind.as_str() {
        "Button" => {
            data.push_str("<x:PrintObject>False</x:PrintObject><x:AutoFill>False</x:AutoFill>");
            opt(&mut data, "FmlaMacro", c.macro_name.clone());
            data.push_str("<x:TextHAlign>Center</x:TextHAlign><x:TextVAlign>Center</x:TextVAlign>");
            (r#" o:button="t" fillcolor="buttonFace [67]" o:insetmode="auto""#, format!(r#"<v:fill color2="buttonFace [67]" o:detectmouseclick="t"/><o:lock v:ext="edit" rotation="t"/>{}"#, font("center", 220)))
        }
        "Label" | "GBox" => {
            data.push_str("<x:AutoFill>False</x:AutoFill><x:AutoLine>False</x:AutoLine>");
            opt(&mut data, "FmlaMacro", c.macro_name.clone());
            if c.kind == "GBox" {
                data.push_str("<x:NoThreeD/>");
            }
            (r#" filled="f" stroked="f" o:insetmode="auto""#, format!(r#"<o:lock v:ext="edit" rotation="t"/>{}"#, font("left", 180)))
        }
        _ => {
            data.push_str("<x:AutoFill>False</x:AutoFill>");
            if matches!(c.kind.as_str(), "Checkbox" | "Radio") {
                data.push_str("<x:AutoLine>False</x:AutoLine><x:TextVAlign>Center</x:TextVAlign>");
                if c.checked > 0 {
                    data.push_str(&format!("<x:Checked>{}</x:Checked>", c.checked));
                }
            }
            opt(&mut data, "FmlaMacro", c.macro_name.clone());
            opt(&mut data, "FmlaLink", c.link.clone());
            opt(&mut data, "FmlaRange", c.range.clone());
            if matches!(c.kind.as_str(), "Drop" | "List") {
                data.push_str(&format!("<x:Sel>{}</x:Sel>", c.sel));
                if c.kind == "Drop" {
                    data.push_str(&format!("<x:DropStyle>Combo</x:DropStyle><x:DropLines>{}</x:DropLines>", c.drop_lines.unwrap_or(8)));
                } else {
                    data.push_str("<x:SelType>Single</x:SelType>");
                }
                data.push_str("<x:NoThreeD/>");
            }
            if matches!(c.kind.as_str(), "Scroll" | "Spin") {
                for (name, v) in [("Val", c.val), ("Min", c.min), ("Max", c.max), ("Inc", c.inc), ("Page", c.page)] {
                    opt(&mut data, name, v.map(|n| n.to_string()));
                }
                if c.horiz {
                    data.push_str("<x:Horiz/>");
                }
            }
            if matches!(c.kind.as_str(), "Checkbox" | "Radio") {
                data.push_str("<x:NoThreeD/>");
                if c.first_button {
                    data.push_str("<x:FirstButton/>");
                }
            }
            let tb = if matches!(c.kind.as_str(), "Checkbox" | "Radio") { font("left", 180) } else { String::new() };
            (r#" filled="f" fillcolor="window [65]" stroked="f" strokecolor="windowText [64]" o:insetmode="auto""#, format!(r#"<v:fill color2="window [65]"/><o:lock v:ext="edit" rotation="t"/>{tb}"#))
        }
    };
    format!(
        r##"<v:shape id="_x0000_s{id}" type="#_x0000_t201" style='position:absolute;margin-left:0;margin-top:0;width:72pt;height:24pt;z-index:{z};mso-wrap-style:tight'{attrs}>{inner}<x:ClientData ObjectType="{}">{data}</x:ClientData></v:shape>"##,
        escape_attr(&c.kind)
    )
}

/// 양식 컨트롤 모양 빼기 (메모 · 다른 모양은 둔다)
fn strip_control_shapes(vml: &str) -> String {
    let mut out = String::with_capacity(vml.len());
    let mut i = 0;
    while let Some(p) = vml[i..].find("<v:shape") {
        let at = i + p;
        let next = vml.as_bytes().get(at + 8).copied().unwrap_or(b'>');
        if next == b' ' || next == b'>' {
            if let Some(end) = vml[at..].find("</v:shape>").map(|e| at + e + "</v:shape>".len()) {
                out.push_str(&vml[i..at]);
                let seg = &vml[at..end];
                let control = seg.split("ObjectType=\"").nth(1).and_then(|v| v.split('"').next()).is_some_and(|k| matches!(k, "Button" | "Checkbox" | "Radio" | "Drop" | "List" | "Scroll" | "Spin" | "Label" | "GBox" | "Edit"));
                if !control {
                    out.push_str(seg);
                }
                i = end;
                continue;
            }
        }
        out.push_str(&vml[i..at + 8]);
        i = at + 8;
    }
    out.push_str(&vml[i..]);
    out
}

fn strip_note_shapes(vml: &str) -> String {
    let mut out = String::with_capacity(vml.len());
    let mut i = 0;
    while let Some(p) = vml[i..].find("<v:shape") {
        let at = i + p;
        let next = vml.as_bytes().get(at + 8).copied().unwrap_or(b'>');
        if next == b' ' || next == b'>' {
            if let Some(end) = vml[at..].find("</v:shape>").map(|e| at + e + "</v:shape>".len()) {
                out.push_str(&vml[i..at]);
                if !vml[at..end].contains("ObjectType=\"Note\"") {
                    out.push_str(&vml[at..end]);
                }
                i = end;
                continue;
            }
        }
        out.push_str(&vml[i..at + 8]);
        i = at + 8;
    }
    out.push_str(&vml[i..]);
    out
}

/// 메모를 모델에서 새로 쓴다: comments 부분 · VML 메모 모양 · 시트 관계 · 내용 형식.
/// → (시트 XML, 시트 관계 XML, 새로 쓸 부분들)
#[allow(clippy::too_many_arguments)]
fn rewrite_notes<Rd: std::io::Read + std::io::Seek>(zip: &mut ZipArchive<Rd>, xml: &str, sheet: &Sheet, part: &str, sheet_index: usize, rels_in: Option<String>, base_dir: &str, content_types: &mut String) -> (String, String, Vec<(String, String)>) {
    let mut x = xml.to_string();
    let mut rels_xml = rels_in.or_else(|| read_entry(zip, &rels_path(part)).ok()).unwrap_or_else(|| format!(r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="{REL}"></Relationships>"#));
    let existing = read_rels(zip, part);
    let mut parts = Vec::new();
    let new_id = |rels: &str, stem: &str| (1..).map(|n| format!("rIdOmni{stem}{n}")).find(|id| !rels.contains(&format!("Id=\"{id}\""))).unwrap_or_default();
    // 스레드 메모: threadedComments 부분을 모델에서 새로 쓴다 (없으면 만들고, 다 지웠으면 관계를 뗀다)
    let tc_existing = existing.iter().find(|(_, r)| r.kind.ends_with("/threadedComment")).map(|(id, r)| (id.clone(), r.target.clone()));
    if sheet.threads_edited || !sheet.threads.is_empty() {
        if sheet.threads.is_empty() {
            if let Some((id, _)) = &tc_existing {
                if let Some((s, e)) = find_relationship(&rels_xml, id) {
                    rels_xml = format!("{}{}", &rels_xml[..s], &rels_xml[e..]);
                }
            }
        } else if sheet.threads_edited || tc_existing.is_none() {
            let path = match &tc_existing {
                Some((_, p)) => p.clone(),
                None => {
                    let path = (0..).map(|k| if k == 0 { format!("{base_dir}/threadedComments/threadedComment_omni{sheet_index}.xml") } else { format!("{base_dir}/threadedComments/threadedComment_omni{sheet_index}_{k}.xml") }).find(|p| zip.by_name(p).is_err()).unwrap_or_default();
                    let id = new_id(&rels_xml, "T");
                    let at = rels_xml.rfind("</Relationships>").unwrap_or(rels_xml.len());
                    rels_xml.insert_str(at, &format!(r#"<Relationship Id="{id}" Type="http://schemas.microsoft.com/office/2017/10/relationships/threadedComment" Target="/{path}"/>"#));
                    if let Some(at) = content_types.rfind("</Types>") {
                        content_types.insert_str(at, &format!(r#"<Override PartName="/{path}" ContentType="application/vnd.ms-excel.threadedcomments+xml"/>"#));
                    }
                    path
                }
            };
            let mut items = String::new();
            for t in &sheet.threads {
                for (k, c) in t.comments.iter().enumerate() {
                    let mut a = format!(r#" ref="{}" dT="{}" personId="{}" id="{}""#, cell_ref(t.row, t.col), escape_attr(&c.date), escape_attr(&c.person_id), escape_attr(&c.id));
                    if k > 0 {
                        a.push_str(&format!(r#" parentId="{}""#, escape_attr(&t.id)));
                    } else if t.done {
                        a.push_str(r#" done="1""#);
                    }
                    items.push_str(&format!("<threadedComment{a}><text>{}</text></threadedComment>", escape(&c.text)));
                }
            }
            parts.push((path, format!(r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><ThreadedComments xmlns="http://schemas.microsoft.com/office/spreadsheetml/2018/threadedcomments" xmlns:x="{S}">{items}</ThreadedComments>"#)));
        }
    }
    let notes_on = sheet.notes_edited || sheet.threads_edited || (sheet.part.is_empty() && (!sheet.notes.is_empty() || !sheet.threads.is_empty()));
    // 옛 메모 목록 = 노트 + 스레드마다 대신 글 (작성자 tc={id})
    let mut all_notes = sheet.notes.clone();
    for t in &sheet.threads {
        let mut text = String::from("[스레드 메모]\n\n사용하는 Excel 버전에서 이 스레드 메모를 읽을 수 있지만, 최신 버전의 Excel에서 파일을 열면 메모 편집 내용이 사라집니다. 자세한 정보: https://go.microsoft.com/fwlink/?linkid=870924\n\n");
        for (k, c) in t.comments.iter().enumerate() {
            text.push_str(if k == 0 { "메모:\n    " } else { "\n회신:\n    " });
            text.push_str(&c.text);
        }
        all_notes.push(SheetNote { row: t.row, col: t.col, author: format!("tc={}", t.id), text });
    }
    // comments
    let comments_path = if !notes_on {
        String::new()
    } else { match existing.values().find(|r| r.kind.ends_with("/comments")) {
        Some(r) => r.target.clone(),
        None => {
            let path = (0..).map(|k| if k == 0 { format!("{base_dir}/comments_omni{sheet_index}.xml") } else { format!("{base_dir}/comments_omni{sheet_index}_{k}.xml") }).find(|p| zip.by_name(p).is_err()).unwrap_or_default();
            let id = new_id(&rels_xml, "C");
            let at = rels_xml.rfind("</Relationships>").unwrap_or(rels_xml.len());
            rels_xml.insert_str(at, &format!(r#"<Relationship Id="{id}" Type="{R}/comments" Target="/{path}"/>"#));
            if let Some(at) = content_types.rfind("</Types>") {
                content_types.insert_str(at, &format!(r#"<Override PartName="/{path}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.comments+xml"/>"#));
            }
            path
        }
    } };
    let mut authors: Vec<String> = Vec::new();
    let mut list = String::new();
    for n in all_notes.iter().filter(|_| notes_on) {
        let a = match authors.iter().position(|x| *x == n.author) {
            Some(i) => i,
            None => {
                authors.push(n.author.clone());
                authors.len() - 1
            }
        };
        list.push_str(&format!(
            r#"<comment ref="{}" authorId="{a}"><text><r><rPr><sz val="9"/><color indexed="81"/><rFont val="맑은 고딕"/><family val="3"/><charset val="129"/></rPr><t xml:space="preserve">{}</t></r></text></comment>"#,
            cell_ref(n.row, n.col),
            escape(&n.text)
        ));
    }
    if authors.is_empty() {
        authors.push(String::new());
    }
    let authors_xml: String = authors.iter().map(|a| format!("<author>{}</author>", escape(a))).collect();
    if notes_on {
        parts.push((comments_path, format!(r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><comments xmlns="{S}"><authors>{authors_xml}</authors><commentList>{list}</commentList></comments>"#)));
    }
    // VML (legacyDrawing)
    let legacy = find_element(&x, "legacyDrawing", 0).and_then(|(s, e)| {
        let tag = &x[s..e];
        let id = tag.split("id=\"").nth(1)?.split('"').next()?.to_string();
        existing.get(&id).map(|r| r.target.clone())
    });
    let (vml_path, vml_body) = match legacy.as_ref().and_then(|p| read_entry(zip, p).ok().map(|v| (p.clone(), v))) {
        Some((p, v)) => {
            let v = if notes_on { strip_note_shapes(&v) } else { v };
            (p, if sheet.controls_edited { strip_control_shapes(&v) } else { v })
        }
        None => {
            // 다른 VML과 겹치지 않는 모양 번호 묶음
            let names: Vec<String> = zip.file_names().filter(|n| n.ends_with(".vml")).map(String::from).collect();
            let mut used = 0u32;
            for n in names {
                if let Ok(v) = read_entry(zip, &n) {
                    for chunk in v.split("data=\"").skip(1) {
                        for d in chunk.split('"').next().unwrap_or("").split(',') {
                            used = used.max(d.trim().parse().unwrap_or(0));
                        }
                    }
                }
            }
            let data = used.max(sheet_index as u32) + 1;
            let path = (0..).map(|k| if k == 0 { format!("{base_dir}/drawings/vmlDrawing_omni{sheet_index}.vml") } else { format!("{base_dir}/drawings/vmlDrawing_omni{sheet_index}_{k}.vml") }).find(|p| zip.by_name(p).is_err()).unwrap_or_default();
            let id = new_id(&rels_xml, "V");
            let at = rels_xml.rfind("</Relationships>").unwrap_or(rels_xml.len());
            rels_xml.insert_str(at, &format!(r#"<Relationship Id="{id}" Type="{R}/vmlDrawing" Target="/{path}"/>"#));
            if !content_types.contains("Extension=\"vml\"") {
                if let Some(at) = content_types.find("<Default ").or_else(|| content_types.rfind("</Types>")) {
                    content_types.insert_str(at, r#"<Default Extension="vml" ContentType="application/vnd.openxmlformats-officedocument.vmlDrawing"/>"#);
                }
            }
            insert_ordered(&mut x, "legacyDrawing", &format!(r#"<legacyDrawing r:id="{id}"/>"#));
            ensure_r_namespace(&mut x);
            (path, format!(r#"{VML_HEAD}<o:shapelayout v:ext="edit"><o:idmap v:ext="edit" data="{data}"/></o:shapelayout></xml>"#))
        }
    };
    let mut vml = vml_body;
    if !vml.contains("_x0000_t202") {
        if let Some(at) = vml.rfind("</xml>") {
            vml.insert_str(at, NOTE_SHAPETYPE);
        }
    }
    let data: u32 = vml.split("data=\"").nth(1).and_then(|p| p.split(|c: char| !c.is_ascii_digit()).next()).and_then(|d| d.parse().ok()).unwrap_or(1);
    let mut next = data * 1024 + 1;
    let mut shapes = String::new();
    for (z, n) in all_notes.iter().enumerate().filter(|_| notes_on) {
        while vml.contains(&format!("_x0000_s{next}\"")) {
            next += 1;
        }
        shapes.push_str(&note_shape(next, n, z + 1));
        next += 1;
    }
    // 양식 컨트롤: 원래 모양 번호는 그대로 (Excel 2010 의 controls 목록 · 그림 쪽 compatExt 가 가리킨다)
    if sheet.controls_edited && !sheet.controls.is_empty() {
        if !vml.contains("_x0000_t201") {
            if let Some(at) = vml.rfind("</xml>") {
                vml.insert_str(at, CONTROL_SHAPETYPE);
            }
        }
        for (z, c) in sheet.controls.iter().enumerate() {
            let id = match c.shape_id.filter(|id| !shapes.contains(&format!("_x0000_s{id}\"")) && !vml.contains(&format!("_x0000_s{id}\""))) {
                Some(id) => id,
                None => {
                    while vml.contains(&format!("_x0000_s{next}\"")) || shapes.contains(&format!("_x0000_s{next}\"")) || sheet.controls.iter().any(|x| x.shape_id == Some(next)) {
                        next += 1;
                    }
                    next += 1;
                    next - 1
                }
            };
            shapes.push_str(&control_shape(id, c, all_notes.len() + z + 1));
        }
    }
    // 컨트롤을 고쳤으면 Excel 2010 의 controls 목록 · ctrlProp 관계는 뺀다 (VML 이 기준이 된다)
    if sheet.controls_edited {
        loop {
            let Some(cs) = x.find("<controls>") else { break };
            let start = x[..cs].rfind("<mc:AlternateContent").filter(|a| !x[*a..cs].contains("</mc:AlternateContent>")).unwrap_or(cs);
            let end = if start < cs {
                // 바깥 AlternateContent 끝: controls 다음의 첫 바깥 닫기
                let after = x[cs..].find("</controls>").map(|e| cs + e + "</controls>".len()).unwrap_or(x.len());
                x[after..].find("</mc:AlternateContent>").map(|e| after + e + "</mc:AlternateContent>".len()).unwrap_or(after)
            } else {
                x[cs..].find("</controls>").map(|e| cs + e + "</controls>".len()).unwrap_or(x.len())
            };
            x = format!("{}{}", &x[..start], &x[end..]);
        }
        for el in all_elements(&rels_xml, "Relationship") {
            if el.contains("/ctrlProp\"") {
                rels_xml = rels_xml.replacen(&el, "", 1);
            }
        }
    }
    if let Some(at) = vml.rfind("</xml>") {
        vml.insert_str(at, &shapes);
    }
    parts.push((vml_path, vml));
    (x, rels_xml, parts)
}

// ───────── 그림: 넣기 · 옮기기 · 크기 · 지우기 ─────────

const XDR: &str = "http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing";
const DML: &str = "http://schemas.openxmlformats.org/drawingml/2006/main";
const EMU: f64 = 9525.0;

/// 뿌리 요소 바로 아래 요소들 [(이름, 시작, 끝)]
fn top_children(xml: &str) -> Vec<(String, usize, usize)> {
    let mut out = Vec::new();
    let Some(root_at) = xml.find("<xdr:wsDr").or_else(|| xml.find("<wsDr")) else { return out };
    let (_, mut i) = open_tag(xml, root_at);
    while let Some(rel) = xml[i..].find('<') {
        let at = i + rel;
        if xml[at..].starts_with("</") {
            break;
        }
        if xml[at..].starts_with("<?") || xml[at..].starts_with("<!--") {
            i = at + xml[at..].find('>').map(|e| e + 1).unwrap_or(1);
            continue;
        }
        let name = xml[at + 1..].split(|c: char| c.is_whitespace() || c == '>' || c == '/').next().unwrap_or("").to_string();
        let Some((_, end)) = find_element(xml, &name, at) else { break };
        out.push((name, at, end));
        i = end;
    }
    out
}

fn marker_xml(tag: &str, m: &[f64; 4]) -> String {
    format!(
        "<xdr:{tag}><xdr:col>{}</xdr:col><xdr:colOff>{}</xdr:colOff><xdr:row>{}</xdr:row><xdr:rowOff>{}</xdr:rowOff></xdr:{tag}>",
        m[0].max(0.0) as u32,
        (m[1].max(0.0) * EMU).round() as i64,
        m[2].max(0.0) as u32,
        (m[3].max(0.0) * EMU).round() as i64
    )
}

/// 원본 고정 위치 요소를 새 값으로 (접두어가 xdr가 아닌 문서도 있어 이름을 찾아 바꾼다)
fn replace_marker(anchor: &str, tag: &str, m: &[f64; 4]) -> String {
    for name in [format!("xdr:{tag}"), tag.to_string()] {
        if let Some((s, e)) = find_element(anchor, &name, 0) {
            let prefix = name.strip_suffix(tag).unwrap_or("");
            let x = marker_xml(tag, m).replace("xdr:", prefix);
            return format!("{}{x}{}", &anchor[..s], &anchor[e..]);
        }
    }
    anchor.to_string()
}

/// 시트에 딸린 메모 · 그림을 모델대로 새로 쓴다 (바꾼 것만). 시트 관계 XML은 이어서 고친다.
#[allow(clippy::too_many_arguments)]
fn rewrite_attached<Rd: std::io::Read + std::io::Seek>(
    zip: &mut ZipArchive<Rd>,
    xml: String,
    rels: Option<String>,
    sheet: &Sheet,
    part: &str,
    k: usize,
    base_dir: &str,
    content_types: &mut String,
    wb: &Workbook,
    replaced: &mut Vec<(String, String)>,
    binaries: &mut Vec<(String, Vec<u8>)>,
    new_sheet: bool,
    removed: &mut Vec<String>,
    next_table: &mut u32,
    pivot_book: &mut PivotBook,
) -> (String, Option<String>) {
    let mut x = xml;
    let mut rels_xml = rels;
    if sheet.pivots_edited || !sheet.removed_pivots.is_empty() || (new_sheet && !sheet.pivots.is_empty()) {
        let (r, texts) = rewrite_pivots(zip, sheet, part, k, rels_xml.take(), base_dir, content_types, wb, pivot_book, removed);
        rels_xml = Some(r);
        replaced.extend(texts);
    }
    if !sheet.tables.is_empty() || !sheet.removed_tables.is_empty() {
        let (nx, r, texts) = rewrite_tables(zip, &x, sheet, part, rels_xml.take(), base_dir, content_types, removed, next_table);
        x = nx;
        rels_xml = Some(r);
        replaced.extend(texts);
    }
    if sheet.notes_edited || sheet.threads_edited || sheet.controls_edited || (new_sheet && (!sheet.notes.is_empty() || !sheet.threads.is_empty() || !sheet.controls.is_empty())) {
        let (nx, r, parts) = rewrite_notes(zip, &x, sheet, part, k, rels_xml.take(), base_dir, content_types);
        x = nx;
        rels_xml = Some(r);
        replaced.extend(parts);
    }
    if sheet.pics_edited || (new_sheet && !sheet.pictures.is_empty()) {
        let (nx, r, texts, bins) = rewrite_pictures(zip, &x, sheet, part, k, rels_xml.take(), base_dir, content_types, wb);
        x = nx;
        rels_xml = Some(r);
        replaced.extend(texts);
        binaries.extend(bins);
    }
    if sheet.slicers_edited || (new_sheet && !sheet.slicers.is_empty()) {
        let (nx, r, texts) = rewrite_slicers(zip, &x, sheet, part, k, rels_xml.take(), base_dir, content_types, removed);
        x = nx;
        rels_xml = Some(r);
        replaced.extend(texts);
    }
    if sheet.timelines_edited || (new_sheet && !sheet.timelines.is_empty()) {
        let (nx, r, texts) = rewrite_timelines(zip, &x, sheet, part, k, rels_xml.take(), base_dir, content_types, removed);
        x = nx;
        rels_xml = Some(r);
        replaced.extend(texts);
    }
    if sheet.background_edited || (new_sheet && sheet.background.is_some()) {
        let mut r = rels_xml.take().or_else(|| read_entry(zip, &rels_path(part)).ok()).unwrap_or_else(|| format!(r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="{REL}"></Relationships>"#));
        // 원본 배경 그림 관계 빼기
        if let Some((ps, pe)) = find_element(&x, "picture", 0) {
            if let Some(id) = x[ps..pe].split("id=\"").nth(1).and_then(|v| v.split('"').next()).map(String::from) {
                for el in all_elements(&r, "Relationship") {
                    if el.contains(&format!("Id=\"{id}\"")) {
                        r = r.replacen(&el, "", 1);
                    }
                }
            }
        }
        remove_all(&mut x, "picture");
        if let Some(key) = &sheet.background {
            let target = match key.strip_prefix("xlsx:").filter(|p| zip.by_name(p).is_ok()) {
                Some(p) => Some(p.to_string()),
                None => wb.images.get(key).and_then(|v| crate::images::bytes_of(v)).map(|(mime, bytes)| {
                    let ext = match mime.as_str() {
                        "image/jpeg" => "jpeg",
                        "image/gif" => "gif",
                        "image/bmp" => "bmp",
                        _ => "png",
                    };
                    let media = (0..).map(|n| format!("{base_dir}/media/background_omni{k}_{n}.{ext}")).find(|m| zip.by_name(m).is_err()).unwrap_or_default();
                    if !content_types.contains(&format!("Extension=\"{ext}\"")) {
                        if let Some(at) = content_types.find("<Default ").or_else(|| content_types.rfind("</Types>")) {
                            content_types.insert_str(at, &format!(r#"<Default Extension="{ext}" ContentType="{mime}"/>"#));
                        }
                    }
                    binaries.push((media.clone(), bytes));
                    media
                }),
            };
            if let Some(target) = target {
                let rid = (1..).map(|n| format!("rIdOmniBg{n}")).find(|id| !r.contains(&format!("Id=\"{id}\""))).unwrap_or_default();
                let at = r.rfind("</Relationships>").unwrap_or(r.len());
                r.insert_str(at, &format!(r#"<Relationship Id="{rid}" Type="{R}/image" Target="/{target}"/>"#));
                ensure_r_namespace(&mut x);
                insert_ordered(&mut x, "picture", &format!(r#"<picture r:id="{rid}"/>"#));
            }
        }
        rels_xml = Some(r);
    }
    (x, rels_xml)
}

fn hex6(c: &str) -> String {
    c.trim_start_matches('#').to_uppercase()
}

/// 도형 명세 → 그림 요소 (twoCellAnchor · oneCellAnchor)
const DGM_NS: &str = "http://schemas.openxmlformats.org/drawingml/2006/diagram";

/// SmartArt 레이아웃 정의: 짧지만 올바른 정의 (uniqueId 가 Office 내장 레이아웃이면 Excel 이 내장 정의로 다시 그린다)
fn smartart_layout_def(id: &str, category: &str) -> String {
    format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><dgm:layoutDef xmlns:dgm="{DGM_NS}" xmlns:a="{DML}" uniqueId="{id}"><dgm:title val=""/><dgm:desc val=""/><dgm:catLst><dgm:cat type="{}" pri="1000"/></dgm:catLst><dgm:layoutNode name="diagram"><dgm:alg type="snake"/><dgm:shape xmlns:r="{R}" r:blip=""><dgm:adjLst/></dgm:shape><dgm:presOf/><dgm:constrLst><dgm:constr type="w" for="ch" forName="node" refType="w"/><dgm:constr type="h" for="ch" forName="node" refType="w" refFor="ch" refForName="node" fact="0.6"/></dgm:constrLst><dgm:ruleLst/><dgm:forEach name="nodes" axis="ch" ptType="node"><dgm:layoutNode name="node"><dgm:alg type="tx"/><dgm:shape type="rect" xmlns:r="{R}" r:blip=""><dgm:adjLst/></dgm:shape><dgm:presOf axis="desOrSelf" ptType="node"/><dgm:constrLst/><dgm:ruleLst/></dgm:layoutNode></dgm:forEach></dgm:layoutNode></dgm:layoutDef>"#,
        escape_attr(category)
    )
}

/// SmartArt 스타일 정의 (uniqueId 의 내장 스타일로 다시 그린다)
fn smartart_style_def(id: &str) -> String {
    format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><dgm:styleDef xmlns:dgm="{DGM_NS}" xmlns:a="{DML}" uniqueId="{id}"><dgm:title val=""/><dgm:desc val=""/><dgm:catLst><dgm:cat type="simple" pri="10100"/></dgm:catLst><dgm:scene3d><a:camera prst="orthographicFront"/><a:lightRig rig="threePt" dir="t"/></dgm:scene3d><dgm:styleLbl name="node0"><dgm:scene3d><a:camera prst="orthographicFront"/><a:lightRig rig="threePt" dir="t"/></dgm:scene3d><dgm:sp3d/><dgm:txPr/><dgm:style><a:lnRef idx="2"><a:scrgbClr r="0" g="0" b="0"/></a:lnRef><a:fillRef idx="1"><a:scrgbClr r="0" g="0" b="0"/></a:fillRef><a:effectRef idx="0"><a:scrgbClr r="0" g="0" b="0"/></a:effectRef><a:fontRef idx="minor"><a:schemeClr val="lt1"/></a:fontRef></dgm:style></dgm:styleLbl></dgm:styleDef>"#
    )
}

/// SmartArt 색 정의 (uniqueId 의 내장 색으로 다시 그린다)
fn smartart_colors_def(id: &str) -> String {
    let accent = id.rsplit('/').next().and_then(|t| t.strip_prefix("accent")).and_then(|t| t.chars().next()).filter(|c| c.is_ascii_digit()).map(|c| format!("accent{c}")).unwrap_or_else(|| "accent1".into());
    format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><dgm:colorsDef xmlns:dgm="{DGM_NS}" xmlns:a="{DML}" uniqueId="{id}"><dgm:title val=""/><dgm:desc val=""/><dgm:catLst><dgm:cat type="{accent}" pri="11200"/></dgm:catLst><dgm:styleLbl name="node0"><dgm:fillClrLst meth="repeat"><a:schemeClr val="{accent}"/></dgm:fillClrLst><dgm:linClrLst meth="repeat"><a:schemeClr val="lt1"/></dgm:linClrLst><dgm:effectClrLst/><dgm:txLinClrLst/><dgm:txFillClrLst meth="repeat"><a:schemeClr val="lt1"/></dgm:txFillClrLst><dgm:txEffectClrLst/></dgm:styleLbl></dgm:colorsDef>"#
    )
}

/// SmartArt 데이터 모델: 문서 점 + 글 점들 (수준으로 부모 · 자식) + 연결
fn smartart_data(art: &SmartArt) -> String {
    const DGM: &str = "http://schemas.openxmlformats.org/drawingml/2006/diagram";
    let seed = (std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(1) & 0xFFFF_FFFF) as u32;
    let mut counter = 0u64;
    let mut guid = || {
        counter += 1;
        format!("{{{seed:08X}-0000-4000-8000-{counter:012X}}}")
    };
    let empty_t = r#"<dgm:t><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="ko-KR" altLang="en-US"/></a:p></dgm:t>"#;
    let doc = guid();
    let cat = escape_attr(art.category.as_deref().unwrap_or("list"));
    let style = escape_attr(art.style.as_deref().unwrap_or("urn:microsoft.com/office/officeart/2005/8/quickstyle/simple1"));
    let colors = escape_attr(art.colors.as_deref().unwrap_or("urn:microsoft.com/office/officeart/2005/8/colors/accent1_2"));
    let mut pts = format!(
        r#"<dgm:pt modelId="{doc}" type="doc"><dgm:prSet loTypeId="{}" loCatId="{cat}" qsTypeId="{style}" qsCatId="simple" csTypeId="{colors}" csCatId="accent1" phldr="1"/><dgm:spPr/>{empty_t}</dgm:pt>"#,
        escape_attr(&art.layout)
    );
    let mut cxns = String::new();
    // 수준별 마지막 점 (부모 찾기) · 부모마다 자식 수
    let mut stack: Vec<String> = vec![doc.clone()];
    let mut ords: HashMap<String, u32> = HashMap::new();
    for node in &art.nodes {
        let level = (node.level as usize).min(stack.len() - 1);
        stack.truncate(level + 1);
        let parent = stack[level].clone();
        let id = guid();
        let cxn = guid();
        let (par, sib) = (guid(), guid());
        let t = if node.text.is_empty() {
            empty_t.to_string()
        } else {
            format!(r#"<dgm:t><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="ko-KR" altLang="en-US"/><a:t>{}</a:t></a:r></a:p></dgm:t>"#, escape(&node.text))
        };
        pts.push_str(&format!(r#"<dgm:pt modelId="{id}"><dgm:prSet phldrT="[텍스트]"/><dgm:spPr/>{t}</dgm:pt>"#));
        pts.push_str(&format!(r#"<dgm:pt modelId="{par}" type="parTrans" cxnId="{cxn}"><dgm:prSet/><dgm:spPr/>{empty_t}</dgm:pt><dgm:pt modelId="{sib}" type="sibTrans" cxnId="{cxn}"><dgm:prSet/><dgm:spPr/>{empty_t}</dgm:pt>"#));
        let ord = ords.entry(parent.clone()).or_insert(0);
        cxns.push_str(&format!(r#"<dgm:cxn modelId="{cxn}" srcId="{parent}" destId="{id}" srcOrd="{ord}" destOrd="0" parTransId="{par}" sibTransId="{sib}"/>"#));
        *ord += 1;
        stack.push(id);
    }
    format!(r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><dgm:dataModel xmlns:dgm="{DGM}" xmlns:a="{DML}"><dgm:ptLst>{pts}</dgm:ptLst><dgm:cxnLst>{cxns}</dgm:cxnLst><dgm:bg/><dgm:whole/></dgm:dataModel>"#)
}

fn shape_anchor(p: &SheetPicture, sp: &ShapeSpec, id: u32) -> String {
    let [w, h] = p.size.unwrap_or([160.0, 100.0]);
    let (cx, cy) = ((w * EMU).round() as i64, (h * EMU).round() as i64);
    let mut xfrm = String::from("<a:xfrm");
    if sp.rot != 0.0 {
        xfrm.push_str(&format!(r#" rot="{}""#, (sp.rot * 60000.0).round() as i64));
    }
    if sp.flip_h {
        xfrm.push_str(r#" flipH="1""#);
    }
    if sp.flip_v {
        xfrm.push_str(r#" flipV="1""#);
    }
    xfrm.push_str(&format!(r#"><a:off x="0" y="0"/><a:ext cx="{cx}" cy="{cy}"/></a:xfrm>"#));
    let fill = match (&sp.fill, sp.connector) {
        (Some(c), false) => format!(r#"<a:solidFill><a:srgbClr val="{}"/></a:solidFill>"#, hex6(c)),
        _ => "<a:noFill/>".to_string(),
    };
    let line = match &sp.line {
        Some(c) => {
            let mut l = format!(r#"<a:ln w="{}"><a:solidFill><a:srgbClr val="{}"/></a:solidFill>"#, (sp.line_width.unwrap_or(0.75) * 12700.0).round() as i64, hex6(c));
            if let Some(d) = &sp.dash {
                l.push_str(&format!(r#"<a:prstDash val="{}"/>"#, escape_attr(d)));
            }
            if let Some(t) = &sp.head {
                l.push_str(&format!(r#"<a:headEnd type="{}"/>"#, escape_attr(t)));
            }
            if let Some(t) = &sp.tail {
                l.push_str(&format!(r#"<a:tailEnd type="{}"/>"#, escape_attr(t)));
            }
            l.push_str("</a:ln>");
            l
        }
        None => "<a:ln><a:noFill/></a:ln>".to_string(),
    };
    let sppr = format!(r#"<xdr:spPr>{xfrm}<a:prstGeom prst="{}"><a:avLst/></a:prstGeom>{fill}{line}</xdr:spPr>"#, escape_attr(&sp.prst));
    // 이름: 원래 이름은 그대로, 새 도형은 종류 + 번호
    let name = escape_attr(&p.name.clone().unwrap_or_else(|| format!("{} {id}", if sp.text_box { "TextBox" } else if sp.connector { "직선 연결선" } else { "도형" })));
    let descr = p.alt.as_ref().map(|a| format!(r#" descr="{}""#, escape_attr(a))).unwrap_or_default();
    let body = if sp.connector {
        format!(r#"<xdr:cxnSp macro=""><xdr:nvCxnSpPr><xdr:cNvPr id="{id}" name="{name}"{descr}/><xdr:cNvCxnSpPr/></xdr:nvCxnSpPr>{sppr}</xdr:cxnSp>"#)
    } else {
        let mut rpr = String::from(r#"<a:rPr lang="ko-KR" altLang="en-US""#);
        rpr.push_str(&format!(r#" sz="{}""#, (sp.font_size.unwrap_or(11.0) * 100.0).round() as i64));
        if sp.bold {
            rpr.push_str(r#" b="1""#);
        }
        if sp.italic {
            rpr.push_str(r#" i="1""#);
        }
        if sp.underline {
            rpr.push_str(r#" u="sng""#);
        }
        rpr.push('>');
        rpr.push_str(&format!(r#"<a:solidFill><a:srgbClr val="{}"/></a:solidFill>"#, hex6(sp.color.as_deref().unwrap_or(if sp.fill.is_some() && !sp.text_box { "#FFFFFF" } else { "#000000" }))));
        if let Some(f) = &sp.font {
            rpr.push_str(&format!(r#"<a:latin typeface="{0}"/><a:ea typeface="{0}"/>"#, escape_attr(f)));
        }
        rpr.push_str("</a:rPr>");
        let algn = sp.align.as_deref().unwrap_or(if sp.text_box { "l" } else { "ctr" });
        let paras: String = sp
            .text
            .as_deref()
            .unwrap_or("")
            .split('\n')
            .map(|line| if line.is_empty() { format!(r#"<a:p><a:pPr algn="{algn}"/><a:endParaRPr lang="ko-KR" altLang="en-US" sz="{}"/></a:p>"#, (sp.font_size.unwrap_or(11.0) * 100.0).round() as i64) } else { format!(r#"<a:p><a:pPr algn="{algn}"/><a:r>{rpr}<a:t>{}</a:t></a:r></a:p>"#, escape(line)) })
            .collect();
        let anchor = sp.anchor.as_deref().unwrap_or(if sp.text_box { "t" } else { "ctr" });
        let tx = format!(r#"<xdr:txBody><a:bodyPr vertOverflow="clip" horzOverflow="clip" wrap="square" rtlCol="0" anchor="{anchor}"/><a:lstStyle/>{paras}</xdr:txBody>"#);
        let txbox = if sp.text_box { r#" txBox="1""# } else { "" };
        match &sp.omml {
            // 수식: a14:m 안 Office Math, 옛 Excel 은 글 (선형 꼴)
            Some(omml) => {
                const MATH: &str = "http://schemas.openxmlformats.org/officeDocument/2006/math";
                let omml = if omml.contains("xmlns:m=") { omml.clone() } else { omml.replacen("<m:oMathPara", &format!(r#"<m:oMathPara xmlns:m="{MATH}""#), 1) };
                let math_tx = format!(r#"<xdr:txBody><a:bodyPr vertOverflow="clip" horzOverflow="clip" wrap="none" rtlCol="0" anchor="t"><a:spAutoFit/></a:bodyPr><a:lstStyle/><a:p><a14:m>{omml}</a14:m><a:endParaRPr lang="ko-KR" altLang="en-US" sz="1100"/></a:p></xdr:txBody>"#);
                format!(
                    r#"<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:Choice xmlns:a14="http://schemas.microsoft.com/office/drawing/2010/main" Requires="a14"><xdr:sp macro="" textlink=""><xdr:nvSpPr><xdr:cNvPr id="{id}" name="{name}"{descr}/><xdr:cNvSpPr txBox="1"/></xdr:nvSpPr>{sppr}{math_tx}</xdr:sp></mc:Choice><mc:Fallback><xdr:sp macro="" textlink=""><xdr:nvSpPr><xdr:cNvPr id="{id}" name="{name}"{descr}/><xdr:cNvSpPr txBox="1"/></xdr:nvSpPr>{sppr}{tx}</xdr:sp></mc:Fallback></mc:AlternateContent>"#
                )
            }
            None => format!(r#"<xdr:sp macro="" textlink=""><xdr:nvSpPr><xdr:cNvPr id="{id}" name="{name}"{descr}/><xdr:cNvSpPr{txbox}/></xdr:nvSpPr>{sppr}{tx}</xdr:sp>"#),
        }
    };
    match p.to {
        Some(to) => format!(r#"<xdr:twoCellAnchor>{}{}{body}<xdr:clientData/></xdr:twoCellAnchor>"#, marker_xml("from", &p.from), marker_xml("to", &to)),
        None => format!(r#"<xdr:oneCellAnchor>{}<xdr:ext cx="{cx}" cy="{cy}"/>{body}<xdr:clientData/></xdr:oneCellAnchor>"#, marker_xml("from", &p.from)),
    }
}

const SLICER_LIST_URI: &str = "{3A4CF648-6AED-40f4-86FF-DC5316D8AED3}";
const X14: &str = "http://schemas.microsoft.com/office/spreadsheetml/2009/9/main";

/// 시트 extLst 에서 uri 가 같은 ext 를 빼고 (block 이 있으면) 넣는다
fn set_sheet_ext(xml: &str, uri: &str, block: Option<&str>, root: &str) -> String {
    let mut x = xml.to_string();
    if let Some((ls, le)) = find_element(&x, "extLst", 0) {
        let mut list = x[ls..le].to_string();
        let mut from = 0;
        while let Some((es, ee)) = find_element(&list, "ext", from) {
            if list[es..ee].contains(uri) {
                list = format!("{}{}", &list[..es], &list[ee..]);
            } else {
                from = ee;
            }
        }
        let empty = !list.contains("<ext");
        x = format!("{}{}{}", &x[..ls], if empty { "" } else { &list }, &x[le..]);
    }
    let Some(block) = block else { return x };
    match find_element(&x, "extLst", 0) {
        Some((_, le)) => {
            let at = le - "</extLst>".len();
            x.insert_str(at, block);
        }
        None => {
            let at = x.rfind(&format!("</{root}>")).unwrap_or(x.len());
            x.insert_str(at, &format!("<extLst>{block}</extLst>"));
        }
    }
    x
}

const PIVOT_SLICER_URI: &str = "{A8765BA9-456A-4dab-B4F3-ACF838C121DE}";
const TIMELINE_REFS_URI: &str = "{7E03D99C-DC04-49d9-9315-930204A7B6E9}";
const X15: &str = "http://schemas.microsoft.com/office/spreadsheetml/2010/11/main";

/// 확장 목록에서 uri 확장 요소 글
fn ext_block(xml: &str, uri: &str) -> Option<String> {
    let (ls, le) = find_element(xml, "extLst", 0)?;
    let list = &xml[ls..le];
    let mut from = 0;
    while let Some((es, ee)) = find_element(list, "ext", from) {
        if list[es..ee].contains(uri) {
            return Some(list[es..ee].to_string());
        }
        from = ee;
    }
    None
}

/// 확장 목록의 uri 확장 안 list_tag 목록에 항목을 더한다 (없으면 새 확장)
fn merge_ext(xml: &str, uri: &str, list_tag: &str, ns: &str, added: &str, root: &str) -> String {
    let block = match ext_block(xml, uri) {
        Some(ext) => {
            let close = format!("</{list_tag}>");
            let mut e = ext.clone();
            match e.rfind(&close) {
                Some(at) => e.insert_str(at, added),
                None => {
                    let at = e.rfind("</").unwrap_or(e.len());
                    e.insert_str(at, &format!("<{list_tag}>{added}</{list_tag}>"));
                }
            }
            e
        }
        None => format!(r#"<ext uri="{uri}" {ns}><{list_tag}>{added}</{list_tag}></ext>"#),
    };
    set_sheet_ext(xml, uri, Some(&block), root)
}

/// 시트의 슬라이서 부분을 모델대로: 표 슬라이서 (x15 목록) · 피벗 슬라이서 (x14 목록) 를 따로 쓴다.
/// 원본 슬라이서 요소는 그대로, 새 슬라이서는 새로 쓴다
#[allow(clippy::too_many_arguments)]
fn rewrite_slicers<Rd: std::io::Read + std::io::Seek>(zip: &mut ZipArchive<Rd>, xml: &str, sheet: &Sheet, part: &str, sheet_index: usize, rels_in: Option<String>, base_dir: &str, content_types: &mut String, removed: &mut Vec<String>) -> (String, String, Vec<(String, String)>) {
    let mut rels_xml = rels_in.or_else(|| read_entry(zip, &rels_path(part)).ok()).unwrap_or_else(|| format!(r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="{REL}"></Relationships>"#));
    let existing: Vec<(String, String)> = read_rels(zip, part).into_iter().filter(|(_, r)| r.kind.ends_with("/slicer")).map(|(id, r)| (id, r.target)).collect();
    let mut originals: HashMap<String, String> = HashMap::new();
    for (_, p) in &existing {
        if let Ok(sx) = read_entry(zip, p) {
            for el in all_elements(&sx, "slicer") {
                if let Some(n) = el.split("name=\"").nth(1).and_then(|v| v.split('"').next()) {
                    originals.insert(xml_unescape(n), el.clone());
                }
            }
        }
    }
    let pivot_ext = ext_block(xml, PIVOT_SLICER_URI).unwrap_or_default();
    let mut texts = Vec::new();
    let mut x = xml.to_string();
    for pivot in [false, true] {
        let uri = if pivot { PIVOT_SLICER_URI } else { SLICER_LIST_URI };
        let parts: Vec<&(String, String)> = existing.iter().filter(|(id, _)| pivot_ext.contains(&format!("\"{id}\"")) == pivot).collect();
        let list: Vec<&SheetSlicer> = sheet.slicers.iter().filter(|sl| sl.pivot == pivot).collect();
        // 첫 부분만 남기고 나머지 관계 · 부분은 뗀다 (슬라이서가 없으면 모두)
        for (id, p) in parts.iter().skip(usize::from(!list.is_empty())) {
            if let Some((a, b)) = find_relationship(&rels_xml, id) {
                rels_xml = format!("{}{}", &rels_xml[..a], &rels_xml[b..]);
            }
            removed.push(p.clone());
        }
        if list.is_empty() {
            x = set_sheet_ext(&x, uri, None, "worksheet");
            continue;
        }
        let items: String = list
            .iter()
            .map(|sl| match originals.get(&sl.name).filter(|_| sl.raw) {
                Some(el) => {
                    // 캡션 · 스타일은 모델 것으로
                    let mut el = set_element_attr(el, "caption", &sl.caption);
                    if let Some(st) = &sl.style {
                        el = set_element_attr(&el, "style", st);
                    }
                    el
                }
                None => {
                    let mut a = format!(r#"<slicer name="{}" cache="{}" caption="{}" rowHeight="241300""#, escape_attr(&sl.name), escape_attr(&sl.cache), escape_attr(&sl.caption));
                    if let Some(st) = &sl.style {
                        a.push_str(&format!(r#" style="{}""#, escape_attr(st)));
                    }
                    if let Some(n) = sl.column_count.filter(|n| *n > 1) {
                        a.push_str(&format!(r#" columnCount="{n}""#));
                    }
                    a.push_str("/>");
                    a
                }
            })
            .collect();
        // 원본 부분이 있으면 그 뿌리 태그(이름공간 선언 · mc:Ignorable)를 그대로 쓴다 (원본 요소의 xr10:uid 등)
        let root = parts.first().and_then(|(_, p)| read_entry(zip, p).ok()).and_then(|sx| {
            let (s0, _) = find_element(&sx, "slicers", 0)?;
            let (ts, te) = open_tag(&sx, s0);
            let tag = sx[ts..te].to_string();
            Some(if tag.ends_with("/>") { format!("{}>", &tag[..tag.len() - 2]) } else { tag })
        });
        let open = root.unwrap_or_else(|| format!(r#"<slicers xmlns="{X14}" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" mc:Ignorable="x" xmlns:x="{S}">"#));
        let body = format!(r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>{open}{items}</slicers>"#);
        let rid = match parts.first() {
            Some((id, p)) => {
                texts.push((p.clone(), body));
                id.clone()
            }
            None => {
                let tag = if pivot { "p" } else { "" };
                let path = (0..).map(|n| if n == 0 { format!("{base_dir}/slicers/slicer_omni{sheet_index}{tag}.xml") } else { format!("{base_dir}/slicers/slicer_omni{sheet_index}{tag}_{n}.xml") }).find(|p| zip.by_name(p).is_err()).unwrap_or_default();
                let id = (1..).map(|n| format!("rIdOmniSl{n}")).find(|i| !rels_xml.contains(&format!("Id=\"{i}\""))).unwrap_or_default();
                let at = rels_xml.rfind("</Relationships>").unwrap_or(rels_xml.len());
                rels_xml.insert_str(at, &format!(r#"<Relationship Id="{id}" Type="http://schemas.microsoft.com/office/2007/relationships/slicer" Target="/{path}"/>"#));
                if let Some(at) = content_types.rfind("</Types>") {
                    content_types.insert_str(at, &format!(r#"<Override PartName="/{path}" ContentType="application/vnd.ms-excel.slicer+xml"/>"#));
                }
                texts.push((path, body));
                id
            }
        };
        ensure_r_namespace(&mut x);
        let ext = if pivot {
            format!(r#"<ext uri="{PIVOT_SLICER_URI}" xmlns:x14="{X14}"><x14:slicerList><x14:slicer r:id="{rid}"/></x14:slicerList></ext>"#)
        } else {
            format!(r#"<ext uri="{SLICER_LIST_URI}" xmlns:x15="{X15}"><x14:slicerList xmlns:x14="{X14}"><x14:slicer r:id="{rid}"/></x14:slicerList></ext>"#)
        };
        x = set_sheet_ext(&x, uri, Some(&ext), "worksheet");
    }
    (x, rels_xml, texts)
}

/// 시트의 시간 표시 막대 부분을 모델대로
#[allow(clippy::too_many_arguments)]
fn rewrite_timelines<Rd: std::io::Read + std::io::Seek>(zip: &mut ZipArchive<Rd>, xml: &str, sheet: &Sheet, part: &str, sheet_index: usize, rels_in: Option<String>, base_dir: &str, content_types: &mut String, removed: &mut Vec<String>) -> (String, String, Vec<(String, String)>) {
    let mut rels_xml = rels_in.or_else(|| read_entry(zip, &rels_path(part)).ok()).unwrap_or_else(|| format!(r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="{REL}"></Relationships>"#));
    let existing: Vec<(String, String)> = read_rels(zip, part).into_iter().filter(|(_, r)| r.kind.ends_with("/timeline")).map(|(id, r)| (id, r.target)).collect();
    let mut originals: HashMap<String, String> = HashMap::new();
    for (_, p) in &existing {
        if let Ok(tx) = read_entry(zip, p) {
            for el in all_elements(&tx, "timeline") {
                if let Some(n) = el.split("name=\"").nth(1).and_then(|v| v.split('"').next()) {
                    originals.insert(xml_unescape(n), el.clone());
                }
            }
        }
    }
    for (id, p) in existing.iter().skip(usize::from(!sheet.timelines.is_empty())) {
        if let Some((a, b)) = find_relationship(&rels_xml, id) {
            rels_xml = format!("{}{}", &rels_xml[..a], &rels_xml[b..]);
        }
        removed.push(p.clone());
    }
    let mut texts = Vec::new();
    if sheet.timelines.is_empty() {
        return (set_sheet_ext(xml, TIMELINE_REFS_URI, None, "worksheet"), rels_xml, texts);
    }
    let items: String = sheet
        .timelines
        .iter()
        .map(|t| match originals.get(&t.name).filter(|_| t.raw) {
            Some(el) => {
                let mut el = set_element_attr(el, "caption", &t.caption);
                el = set_element_attr(&el, "level", &t.level.to_string());
                if let Some(st) = &t.style {
                    el = set_element_attr(&el, "style", st);
                }
                el
            }
            None => {
                let style = t.style.as_ref().map(|st| format!(r#" style="{}""#, escape_attr(st))).unwrap_or_default();
                format!(r#"<timeline name="{}" cache="{}" caption="{}" level="{l}" selectionLevel="{l}"{style}/>"#, escape_attr(&t.name), escape_attr(&t.cache), escape_attr(&t.caption), l = t.level)
            }
        })
        .collect();
    let root = existing.first().and_then(|(_, p)| read_entry(zip, p).ok()).and_then(|tx| {
        let (s0, _) = find_element(&tx, "timelines", 0)?;
        let (ts, te) = open_tag(&tx, s0);
        let tag = tx[ts..te].to_string();
        Some(if tag.ends_with("/>") { format!("{}>", &tag[..tag.len() - 2]) } else { tag })
    });
    let open = root.unwrap_or_else(|| format!(r#"<timelines xmlns="{X15}" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" mc:Ignorable="x" xmlns:x="{S}">"#));
    let body = format!(r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>{open}{items}</timelines>"#);
    let rid = match existing.first() {
        Some((id, p)) => {
            texts.push((p.clone(), body));
            id.clone()
        }
        None => {
            let path = (0..).map(|n| if n == 0 { format!("{base_dir}/timelines/timeline_omni{sheet_index}.xml") } else { format!("{base_dir}/timelines/timeline_omni{sheet_index}_{n}.xml") }).find(|p| zip.by_name(p).is_err()).unwrap_or_default();
            let id = (1..).map(|n| format!("rIdOmniTl{n}")).find(|i| !rels_xml.contains(&format!("Id=\"{i}\""))).unwrap_or_default();
            let at = rels_xml.rfind("</Relationships>").unwrap_or(rels_xml.len());
            rels_xml.insert_str(at, &format!(r#"<Relationship Id="{id}" Type="http://schemas.microsoft.com/office/2011/relationships/timeline" Target="/{path}"/>"#));
            if let Some(at) = content_types.rfind("</Types>") {
                content_types.insert_str(at, &format!(r#"<Override PartName="/{path}" ContentType="application/vnd.ms-excel.timeline+xml"/>"#));
            }
            texts.push((path, body));
            id
        }
    };
    let mut x = xml.to_string();
    ensure_r_namespace(&mut x);
    let ext = format!(r#"<ext uri="{TIMELINE_REFS_URI}" xmlns:x15="{X15}"><x15:timelineRefs><x15:timelineRef r:id="{rid}"/></x15:timelineRefs></ext>"#);
    (set_sheet_ext(&x, TIMELINE_REFS_URI, Some(&ext), "worksheet"), rels_xml, texts)
}

/// 같은 항목인지 (숫자는 값으로)
fn same_item(a: &str, b: &str) -> bool {
    a == b || matches!((a.parse::<f64>(), b.parse::<f64>()), (Ok(x), Ok(y)) if x == y)
}

fn xml_unescape(s: &str) -> String {
    s.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&apos;", "'").replace("&amp;", "&")
}

/// "시트!$A$1:$A$5" → 칸 값들 (글 · 숫자) 과 모두 숫자인지
fn ref_values(wb: &Workbook, reference: &str) -> (Vec<String>, Vec<Option<f64>>, bool) {
    let (sheet_name, addr) = match reference.rsplit_once('!') {
        Some((s, a)) => (s.trim_matches('\'').replace("''", "'"), a.replace('$', "")),
        None => (String::new(), reference.replace('$', "")),
    };
    let Some(sheet) = wb.sheets.iter().find(|s| s.name.eq_ignore_ascii_case(&sheet_name)).or_else(|| if sheet_name.is_empty() { wb.sheets.first() } else { None }) else { return (vec![], vec![], false) };
    let Some(rg) = parse_range(&addr) else { return (vec![], vec![], false) };
    let mut texts = Vec::new();
    let mut nums = Vec::new();
    let mut all_num = true;
    for r in rg.r1..=rg.r2.min(rg.r1 + 100000) {
        let row = sheet.rows.iter().find(|x| x.index == r);
        for c in rg.c1..=rg.c2.min(rg.c1 + 16383) {
            let v = row.and_then(|x| x.cells.iter().find(|y| y.col == c)).map(|y| &y.value);
            match v {
                Some(CellValue::Number(n)) => {
                    texts.push(num_text(*n));
                    nums.push(Some(*n));
                }
                Some(CellValue::Text(t)) => {
                    texts.push(t.clone());
                    nums.push(t.trim().parse().ok());
                    all_num = false;
                }
                Some(CellValue::Bool(b)) => {
                    texts.push(if *b { "TRUE".into() } else { "FALSE".into() });
                    nums.push(None);
                    all_num = false;
                }
                _ => {
                    texts.push(String::new());
                    nums.push(None);
                }
            }
        }
    }
    (texts, nums, all_num)
}

/// 차트 계열마다 (이름, 항목, 값, 항목이 숫자인지)
fn chart_data(wb: &Workbook, spec: &ChartSpec) -> Vec<chart::SerData> {
    spec.series
        .iter()
        .map(|s| {
            let name = s.name.clone().or_else(|| s.name_ref.as_ref().and_then(|r| ref_values(wb, r).0.into_iter().next())).unwrap_or_default();
            let (cats, _, cats_num) = s.cat_ref.as_ref().map(|r| ref_values(wb, r)).unwrap_or_default();
            let (_, vals, _) = ref_values(wb, &s.val_ref);
            let sizes = s.size_ref.as_ref().map(|r| ref_values(wb, r).1).unwrap_or_default();
            let num = cats_num && !cats.is_empty();
            chart::SerData { name, cats, vals, cats_num: num, sizes }
        })
        .collect()
}

/// 그림을 모델대로: 옮긴(moved) 그림은 위치 · 크기를 고치고, 지운 그림은 빼고, 새 그림은 붙인다.
/// → (시트 XML, 시트 관계 XML, 새로 쓸 글 부분들, 새로 쓸 그림 파일들)
#[allow(clippy::too_many_arguments, clippy::type_complexity)]
fn rewrite_pictures<Rd: std::io::Read + std::io::Seek>(
    zip: &mut ZipArchive<Rd>,
    xml: &str,
    sheet: &Sheet,
    part: &str,
    sheet_index: usize,
    rels_in: Option<String>,
    base_dir: &str,
    content_types: &mut String,
    wb: &Workbook,
) -> (String, String, Vec<(String, String)>, Vec<(String, Vec<u8>)>) {
    let images = &wb.images;
    let mut x = xml.to_string();
    let mut rels_xml = rels_in.or_else(|| read_entry(zip, &rels_path(part)).ok()).unwrap_or_else(|| format!(r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="{REL}"></Relationships>"#));
    let existing = read_rels(zip, part);
    let mut texts = Vec::new();
    let mut bins = Vec::new();
    let new_id = |rels: &str, stem: &str| (1..).map(|n| format!("rIdOmni{stem}{n}")).find(|id| !rels.contains(&format!("Id=\"{id}\""))).unwrap_or_default();
    // 그림 부분 (없으면 만든다)
    let current = find_element(&x, "drawing", 0).and_then(|(s, e)| {
        let tag = &x[s..e];
        let id = tag.split("id=\"").nth(1)?.split('"').next()?.to_string();
        existing.get(&id).map(|r| r.target.clone())
    });
    let (drawing_path, mut d) = match current.as_ref().and_then(|p| read_entry(zip, p).ok().map(|v| (p.clone(), v))) {
        Some((p, v)) => {
            // 행 · 열을 넣고 지운 만큼 먼저 옮긴다 (모델에 없는 도형도)
            let v = shift_numbers(&v, "xdr:row", true, &sheet.ops);
            (p.clone(), shift_numbers(&v, "xdr:col", false, &sheet.ops))
        }
        None => {
            if sheet.pictures.iter().all(|p| p.raw.is_some()) {
                return (x, rels_xml, texts, bins);
            }
            let path = (0..).map(|k| if k == 0 { format!("{base_dir}/drawings/drawing_omni{sheet_index}.xml") } else { format!("{base_dir}/drawings/drawing_omni{sheet_index}_{k}.xml") }).find(|p| zip.by_name(p).is_err()).unwrap_or_default();
            let id = new_id(&rels_xml, "D");
            let at = rels_xml.rfind("</Relationships>").unwrap_or(rels_xml.len());
            rels_xml.insert_str(at, &format!(r#"<Relationship Id="{id}" Type="{R}/drawing" Target="/{path}"/>"#));
            if let Some(at) = content_types.rfind("</Types>") {
                content_types.insert_str(at, &format!(r#"<Override PartName="/{path}" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>"#));
            }
            insert_ordered(&mut x, "drawing", &format!(r#"<drawing r:id="{id}"/>"#));
            ensure_r_namespace(&mut x);
            (path, format!(r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><xdr:wsDr xmlns:xdr="{XDR}" xmlns:a="{DML}" xmlns:r="{R}"></xdr:wsDr>"#))
        }
    };
    // 원본 요소: 지운 것은 빼고, 옮긴 것은 위치를 고친다 (번호별로 모아 두고 모델 차례대로 다시 늘어놓는다)
    let anchors = top_children(&d);
    let first = anchors.first().map(|(_, s, _)| *s).unwrap_or_else(|| d.rfind("</").unwrap_or(d.len()));
    let end = anchors.last().map(|(_, _, e)| *e).unwrap_or(first);
    let head = d[..first].to_string();
    let mut raw_xml: Vec<Option<String>> = Vec::new();
    for (i, (_, s, e)) in anchors.iter().enumerate() {
        if sheet.removed_pictures.contains(&(i as u32)) {
            raw_xml.push(None);
            continue;
        }
        let mut a = d[*s..*e].to_string();
        if let Some(p) = sheet.pictures.iter().find(|p| p.raw == Some(i as u32) && p.moved) {
            a = replace_marker(&a, "from", &p.from);
            match (p.to, p.size) {
                (Some(to), _) => a = replace_marker(&a, "to", &to),
                (None, Some([w, h])) => {
                    for name in ["xdr:ext", "ext"] {
                        if let Some((es, ee)) = find_element(&a, name, 0) {
                            let (ts, te) = open_tag(&a, es);
                            let mut tag = set_attr(&a[ts..te], "cx", &((w * EMU).round() as i64).to_string());
                            tag = set_attr(&tag, "cy", &((h * EMU).round() as i64).to_string());
                            a = format!("{}{tag}{}", &a[..ts], &a[te.max(ee.min(te))..]);
                            break;
                        }
                    }
                }
                _ => {}
            }
        }
        raw_xml.push(Some(a));
    }
    let tail = d[end..].to_string();
    // 고친 원본 차트: 차트 부분을 명세로 새로 쓴다
    for p in sheet.pictures.iter().filter(|p| p.raw.is_some()) {
        if let (Some(spec), Some(target)) = (p.chart.as_ref().filter(|c| c.edited), p.image.strip_prefix("chart:")) {
            texts.push((target.to_string(), chart::spec_to_xml(spec, &chart_data(wb, spec))));
        }
    }
    // 새 그림
    let mut drawing_rels = read_entry(zip, &rels_path(&drawing_path)).unwrap_or_else(|_| format!(r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="{REL}"></Relationships>"#));
    let mut next_shape = d.split("<xdr:cNvPr id=\"").skip(1).filter_map(|p| p.split('"').next()?.parse::<u32>().ok()).max().unwrap_or(1) + 1;
    let mut added = String::new();
    let mut fresh: HashMap<usize, String> = HashMap::new();
    for (n, (k, p)) in sheet.pictures.iter().enumerate().filter(|(_, p)| p.raw.is_none() || p.shape.as_ref().is_some_and(|sp| sp.edited) || p.model3d.as_ref().is_some_and(|m| m.edited) || p.smartart.as_ref().is_some_and(|a| a.edited)).enumerate() {
        let _ = n;
        // 슬라이서: AlternateContent 안 graphicFrame (옛 Excel 은 대신 상자)
        if let Some(name) = p.slicer.as_ref().filter(|_| p.raw.is_none()) {
            let id = next_shape;
            next_shape += 1;
            let [w, h] = p.size.unwrap_or([192.0, 200.0]);
            let (cx, cy) = ((w * EMU).round() as i64, (h * EMU).round() as i64);
            let frame = format!(
                r#"<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:Choice xmlns:sle15="http://schemas.microsoft.com/office/drawing/2012/slicer" Requires="sle15"><xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="{id}" name="{n}"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm><a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/drawing/2010/slicer"><sle:slicer xmlns:sle="http://schemas.microsoft.com/office/drawing/2010/slicer" name="{n}"/></a:graphicData></a:graphic></xdr:graphicFrame></mc:Choice><mc:Fallback><xdr:sp macro="" textlink=""><xdr:nvSpPr><xdr:cNvPr id="0" name=""/><xdr:cNvSpPr><a:spLocks noTextEdit="1"/></xdr:cNvSpPr></xdr:nvSpPr><xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="{cx}" cy="{cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:prstClr val="white"/></a:solidFill><a:ln w="1"><a:solidFill><a:prstClr val="green"/></a:solidFill></a:ln></xdr:spPr><xdr:txBody><a:bodyPr vertOverflow="clip" horzOverflow="clip"/><a:lstStyle/><a:p><a:r><a:rPr lang="ko-KR" altLang="en-US" sz="1100"/><a:t>이 도형은 표 슬라이서를 나타냅니다. 표 슬라이서는 이 버전의 Excel에서 지원되지 않습니다.</a:t></a:r></a:p></xdr:txBody></xdr:sp></mc:Fallback></mc:AlternateContent>"#,
                n = escape_attr(name)
            );
            let xml = match p.to {
                Some(to) => format!(r#"<xdr:twoCellAnchor editAs="absolute">{}{}{frame}<xdr:clientData/></xdr:twoCellAnchor>"#, marker_xml("from", &p.from), marker_xml("to", &to)),
                None => format!(r#"<xdr:oneCellAnchor>{}<xdr:ext cx="{cx}" cy="{cy}"/>{frame}<xdr:clientData/></xdr:oneCellAnchor>"#, marker_xml("from", &p.from)),
            };
            fresh.insert(k, xml);
            continue;
        }
        // 시간 표시 막대
        if let Some(name) = p.timeline.as_ref().filter(|_| p.raw.is_none()) {
            let id = next_shape;
            next_shape += 1;
            let [w, h] = p.size.unwrap_or([400.0, 152.0]);
            let (cx, cy) = ((w * EMU).round() as i64, (h * EMU).round() as i64);
            let frame = format!(
                r#"<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:Choice xmlns:tsle="http://schemas.microsoft.com/office/drawing/2012/timeslicer" Requires="tsle"><xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="{id}" name="{n}"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm><a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/drawing/2012/timeslicer"><tsle:timeslicer xmlns:tsle="http://schemas.microsoft.com/office/drawing/2012/timeslicer" name="{n}"/></a:graphicData></a:graphic></xdr:graphicFrame></mc:Choice><mc:Fallback><xdr:sp macro="" textlink=""><xdr:nvSpPr><xdr:cNvPr id="0" name=""/><xdr:cNvSpPr><a:spLocks noTextEdit="1"/></xdr:cNvSpPr></xdr:nvSpPr><xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="{cx}" cy="{cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:prstClr val="white"/></a:solidFill><a:ln w="1"><a:solidFill><a:prstClr val="green"/></a:solidFill></a:ln></xdr:spPr><xdr:txBody><a:bodyPr vertOverflow="clip" horzOverflow="clip"/><a:lstStyle/><a:p><a:r><a:rPr lang="ko-KR" altLang="en-US" sz="1100"/><a:t>시간 표시 막대: Excel 2013 이상에서 작동합니다.</a:t></a:r></a:p></xdr:txBody></xdr:sp></mc:Fallback></mc:AlternateContent>"#,
                n = escape_attr(name)
            );
            let xml = match p.to {
                Some(to) => format!(r#"<xdr:twoCellAnchor editAs="oneCell">{}{}{frame}<xdr:clientData/></xdr:twoCellAnchor>"#, marker_xml("from", &p.from), marker_xml("to", &to)),
                None => format!(r#"<xdr:oneCellAnchor>{}<xdr:ext cx="{cx}" cy="{cy}"/>{frame}<xdr:clientData/></xdr:oneCellAnchor>"#, marker_xml("from", &p.from)),
            };
            fresh.insert(k, xml);
            continue;
        }
        // 3D 모델: AlternateContent (am3d) + 대체 그림
        if let Some(m) = p.model3d.as_ref().filter(|m| p.raw.is_none() || m.edited) {
            let Some((_, glb)) = images.get(&m.glb).and_then(|v| crate::images::bytes_of(v)) else { continue };
            let Some((_, png)) = images.get(&p.image).and_then(|v| crate::images::bytes_of(v)) else { continue };
            let stem = (0..).map(|k| format!("{base_dir}/media/model3d_omni{sheet_index}_{n}_{k}")).find(|m| zip.by_name(&format!("{m}.glb")).is_err()).unwrap_or_default();
            bins.push((format!("{stem}.glb"), glb));
            bins.push((format!("{stem}.png"), png));
            for (ext, mime) in [("glb", "model/gltf.binary"), ("png", "image/png")] {
                if !content_types.contains(&format!("Extension=\"{ext}\"")) {
                    if let Some(at) = content_types.find("<Default ").or_else(|| content_types.rfind("</Types>")) {
                        content_types.insert_str(at, &format!(r#"<Default Extension="{ext}" ContentType="{mime}"/>"#));
                    }
                }
            }
            let mrid = new_id(&drawing_rels, "P");
            let at = drawing_rels.rfind("</Relationships>").unwrap_or(drawing_rels.len());
            drawing_rels.insert_str(at, &format!(r#"<Relationship Id="{mrid}" Type="http://schemas.microsoft.com/office/2017/06/relationships/model3d" Target="/{stem}.glb"/>"#));
            let irid = new_id(&drawing_rels, "P");
            let at = drawing_rels.rfind("</Relationships>").unwrap_or(drawing_rels.len());
            drawing_rels.insert_str(at, &format!(r#"<Relationship Id="{irid}" Type="{R}/image" Target="/{stem}.png"/>"#));
            let [w, h] = p.size.unwrap_or([200.0, 200.0]);
            let (cx, cy) = ((w * EMU).round() as i64, (h * EMU).round() as i64);
            let id = next_shape;
            next_shape += 1;
            let name = escape_attr(&p.name.clone().unwrap_or_else(|| format!("3D 모델 {id}")));
            let [mpu, ox, oy, oz] = m.fit.unwrap_or([0.5, 0.0, 0.0, 0.0]);
            let ang = |d: f64| (d * 60000.0).round() as i64;
            let fixed = |v: f64| (v * 1_000_000.0).round() as i64;
            let frame = format!(
                r#"<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:Choice xmlns:am3d="http://schemas.microsoft.com/office/drawing/2017/model3d" Requires="am3d"><xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="{id}" name="{name}"/><xdr:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></xdr:cNvGraphicFramePr></xdr:nvGraphicFramePr><xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm><a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/drawing/2017/model3d"><am3d:model3d xmlns:r="{R}" r:embed="{mrid}"><am3d:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="{cx}" cy="{cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></am3d:spPr><am3d:camera><am3d:pos x="0" y="0" z="81469202"/><am3d:up dx="0" dy="36000000" dz="0"/><am3d:lookAt x="0" y="0" z="0"/><am3d:perspective fov="2700000"/></am3d:camera><am3d:trans><am3d:meterPerModelUnit n="{mpu_n}" d="1000000"/><am3d:preTrans dx="{dx}" dy="{dy}" dz="{dz}"/><am3d:scale><am3d:sx n="1000000" d="1000000"/><am3d:sy n="1000000" d="1000000"/><am3d:sz n="1000000" d="1000000"/></am3d:scale><am3d:rot ax="{ax}" ay="{ay}" az="{az}"/><am3d:postTrans dx="0" dy="0" dz="0"/></am3d:trans><am3d:raster rName="Office3DRenderer" rVer="16.0.8326"><am3d:blip r:embed="{irid}"/></am3d:raster><am3d:objViewport viewportSz="{vp}"/><am3d:ambientLight><am3d:clr><a:scrgbClr r="50000" g="50000" b="50000"/></am3d:clr><am3d:illuminance n="500000" d="1000000"/></am3d:ambientLight><am3d:ptLight rad="0"><am3d:clr><a:scrgbClr r="100000" g="75000" b="50000"/></am3d:clr><am3d:intensity n="9765625" d="1000000"/><am3d:pos x="21959998" y="70920001" z="16344003"/></am3d:ptLight><am3d:ptLight rad="0"><am3d:clr><a:scrgbClr r="40000" g="60000" b="95000"/></am3d:clr><am3d:intensity n="12250000" d="1000000"/><am3d:pos x="-37964106" y="51130435" z="57631972"/></am3d:ptLight><am3d:ptLight rad="0"><am3d:clr><a:scrgbClr r="86837" g="72700" b="100000"/></am3d:clr><am3d:intensity n="3125000" d="1000000"/><am3d:pos x="-37739122" y="58056624" z="-34769649"/></am3d:ptLight></am3d:model3d></a:graphicData></a:graphic></xdr:graphicFrame></mc:Choice><mc:Fallback><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="{id}" name="{name}"/><xdr:cNvPicPr><a:picLocks noGrp="1" noRot="1" noChangeAspect="1" noMove="1" noResize="1" noEditPoints="1" noAdjustHandles="1" noChangeArrowheads="1" noChangeShapeType="1" noCrop="1"/></xdr:cNvPicPr></xdr:nvPicPr><xdr:blipFill><a:blip xmlns:r="{R}" r:embed="{irid}"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill><xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="{cx}" cy="{cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:pic></mc:Fallback></mc:AlternateContent>"#,
                mpu_n = fixed(mpu),
                dx = fixed(-ox),
                dy = fixed(-oy),
                dz = fixed(-oz),
                ax = ang(m.rot[0]),
                ay = ang(m.rot[1]),
                az = ang(m.rot[2]),
                vp = (cx.max(cy) as f64 * 1.4576).round() as i64,
            );
            let xml = match p.to {
                Some(to) => format!(r#"<xdr:twoCellAnchor editAs="oneCell">{}{}{frame}<xdr:clientData/></xdr:twoCellAnchor>"#, marker_xml("from", &p.from), marker_xml("to", &to)),
                None => format!(r#"<xdr:oneCellAnchor>{}<xdr:ext cx="{cx}" cy="{cy}"/>{frame}<xdr:clientData/></xdr:oneCellAnchor>"#, marker_xml("from", &p.from)),
            };
            added.push_str(&xml);
            fresh.insert(k, xml);
            continue;
        }
        // SmartArt: 데이터 · 레이아웃 · 스타일 · 색 부분 (그림 캐시는 쓰지 않는다: Excel 이 열 때 다시 그린다)
        if let Some(art) = p.smartart.as_ref().filter(|a| p.raw.is_none() || a.edited) {
            let stem = (0..).map(|k| format!("{base_dir}/diagrams/data_omni{sheet_index}_{n}_{k}.xml")).find(|m| zip.by_name(m).is_err()).unwrap_or_default();
            let tag = stem.trim_start_matches(&format!("{base_dir}/diagrams/data")).trim_end_matches(".xml").to_string();
            const DGM: &str = "http://schemas.openxmlformats.org/drawingml/2006/diagram";
            let layout = escape_attr(&art.layout);
            let style = escape_attr(art.style.as_deref().unwrap_or("urn:microsoft.com/office/officeart/2005/8/quickstyle/simple1"));
            let colors = escape_attr(art.colors.as_deref().unwrap_or("urn:microsoft.com/office/officeart/2005/8/colors/accent1_2"));
            let parts = [
                (format!("{base_dir}/diagrams/data{tag}.xml"), smartart_data(art), "diagramData", "application/vnd.openxmlformats-officedocument.drawingml.diagramData+xml"),
                (format!("{base_dir}/diagrams/layout{tag}.xml"), smartart_layout_def(&layout, art.category.as_deref().unwrap_or("list")), "diagramLayout", "application/vnd.openxmlformats-officedocument.drawingml.diagramLayout+xml"),
                (format!("{base_dir}/diagrams/quickStyle{tag}.xml"), smartart_style_def(&style), "diagramQuickStyle", "application/vnd.openxmlformats-officedocument.drawingml.diagramStyle+xml"),
                (format!("{base_dir}/diagrams/colors{tag}.xml"), smartart_colors_def(&colors), "diagramColors", "application/vnd.openxmlformats-officedocument.drawingml.diagramColors+xml"),
            ];
            let mut ids = Vec::new();
            for (path, xml, kind, ct) in parts {
                texts.push((path.clone(), xml));
                if let Some(at) = content_types.rfind("</Types>") {
                    content_types.insert_str(at, &format!(r#"<Override PartName="/{path}" ContentType="{ct}"/>"#));
                }
                let rid = new_id(&drawing_rels, "P");
                let at = drawing_rels.rfind("</Relationships>").unwrap_or(drawing_rels.len());
                drawing_rels.insert_str(at, &format!(r#"<Relationship Id="{rid}" Type="{R}/{kind}" Target="/{path}"/>"#));
                ids.push(rid);
            }
            let id = next_shape;
            next_shape += 1;
            let name = escape_attr(&p.name.clone().unwrap_or_else(|| format!("다이어그램 {id}")));
            let [w, h] = p.size.unwrap_or([400.0, 260.0]);
            let (cx, cy) = ((w * EMU).round() as i64, (h * EMU).round() as i64);
            let frame = format!(
                r#"<xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="{id}" name="{name}"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm><a:graphic><a:graphicData uri="{DGM}"><dgm:relIds xmlns:dgm="{DGM}" xmlns:r="{R}" r:dm="{}" r:lo="{}" r:qs="{}" r:cs="{}"/></a:graphicData></a:graphic></xdr:graphicFrame>"#,
                ids[0], ids[1], ids[2], ids[3]
            );
            let xml = match p.to {
                Some(to) => format!(r#"<xdr:twoCellAnchor>{}{}{frame}<xdr:clientData/></xdr:twoCellAnchor>"#, marker_xml("from", &p.from), marker_xml("to", &to)),
                None => format!(r#"<xdr:oneCellAnchor>{}<xdr:ext cx="{cx}" cy="{cy}"/>{frame}<xdr:clientData/></xdr:oneCellAnchor>"#, marker_xml("from", &p.from)),
            };
            added.push_str(&xml);
            fresh.insert(k, xml);
            continue;
        }
        // 도형 · 텍스트 상자 · 선: 새로 쓰기 (원본 도형도 고쳤으면)
        if let Some(sp) = &p.shape {
            let id = next_shape;
            next_shape += 1;
            fresh.insert(k, shape_anchor(p, sp, id));
            continue;
        }
        if p.opaque || p.raw.is_some() {
            continue;
        }
        // 새 차트: 차트 부분 + graphicFrame
        if let Some(spec) = &p.chart {
            let path = (0..).map(|k| format!("{base_dir}/charts/chart_omni{sheet_index}_{n}_{k}.xml")).find(|m| zip.by_name(m).is_err()).unwrap_or_default();
            texts.push((path.clone(), chart::spec_to_xml(spec, &chart_data(wb, spec))));
            if let Some(at) = content_types.rfind("</Types>") {
                content_types.insert_str(at, &format!(r#"<Override PartName="/{path}" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/>"#));
            }
            let rid = new_id(&drawing_rels, "P");
            let at = drawing_rels.rfind("</Relationships>").unwrap_or(drawing_rels.len());
            drawing_rels.insert_str(at, &format!(r#"<Relationship Id="{rid}" Type="{R}/chart" Target="/{path}"/>"#));
            let [w, h] = p.size.unwrap_or([480.0, 288.0]);
            let (cx, cy) = ((w * EMU).round() as i64, (h * EMU).round() as i64);
            let id = next_shape;
            next_shape += 1;
            let frame = format!(
                r#"<xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="{id}" name="차트 {id}"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:r="{R}" r:id="{rid}"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/>"#
            );
            let xml = match p.to {
                Some(to) => format!(r#"<xdr:twoCellAnchor>{}{}{frame}</xdr:twoCellAnchor>"#, marker_xml("from", &p.from), marker_xml("to", &to)),
                None => format!(r#"<xdr:oneCellAnchor>{}<xdr:ext cx="{cx}" cy="{cy}"/>{frame}</xdr:oneCellAnchor>"#, marker_xml("from", &p.from)),
            };
            added.push_str(&xml);
            fresh.insert(k, xml);
            continue;
        }
        let Some((mime, bytes)) = images.get(&p.image).and_then(|v| crate::images::bytes_of(v)) else { continue };
        let ext = match mime.as_str() {
            "image/jpeg" => "jpeg",
            "image/gif" => "gif",
            "image/bmp" => "bmp",
            "image/webp" => "webp",
            _ => "png",
        };
        let media = (0..).map(|k| format!("{base_dir}/media/image_omni{sheet_index}_{n}_{k}.{ext}")).find(|m| zip.by_name(m).is_err()).unwrap_or_default();
        bins.push((media.clone(), bytes));
        if !content_types.contains(&format!("Extension=\"{ext}\"")) {
            if let Some(at) = content_types.find("<Default ").or_else(|| content_types.rfind("</Types>")) {
                content_types.insert_str(at, &format!(r#"<Default Extension="{ext}" ContentType="{mime}"/>"#));
            }
        }
        let rid = new_id(&drawing_rels, "P");
        let at = drawing_rels.rfind("</Relationships>").unwrap_or(drawing_rels.len());
        drawing_rels.insert_str(at, &format!(r#"<Relationship Id="{rid}" Type="{R}/image" Target="/{media}"/>"#));
        // SVG 그림 (아이콘): PNG 는 대체 그림, SVG 는 blip 확장
        let mut blip_ext = String::new();
        if let Some((_, svg)) = p.svg.as_ref().and_then(|k| images.get(k)).and_then(|v| crate::images::bytes_of(v)) {
            let svg_path = media.rsplit_once('.').map(|(a, _)| format!("{a}.svg")).unwrap_or_default();
            bins.push((svg_path.clone(), svg));
            if !content_types.contains("Extension=\"svg\"") {
                if let Some(at) = content_types.find("<Default ").or_else(|| content_types.rfind("</Types>")) {
                    content_types.insert_str(at, r#"<Default Extension="svg" ContentType="image/svg+xml"/>"#);
                }
            }
            let srid = new_id(&drawing_rels, "P");
            let at = drawing_rels.rfind("</Relationships>").unwrap_or(drawing_rels.len());
            drawing_rels.insert_str(at, &format!(r#"<Relationship Id="{srid}" Type="{R}/image" Target="/{svg_path}"/>"#));
            blip_ext = format!(r#"<a:extLst><a:ext uri="{{96DAC541-7B7A-43D3-8B79-37D633B846F1}}"><asvg:svgBlip xmlns:asvg="http://schemas.microsoft.com/office/drawing/2016/SVG/main" r:embed="{srid}"/></a:ext></a:extLst>"#);
        }
        let [w, h] = p.size.unwrap_or([200.0, 150.0]);
        let (cx, cy) = ((w * EMU).round() as i64, (h * EMU).round() as i64);
        let id = next_shape;
        next_shape += 1;
        let pic = format!(
            r#"<xdr:pic><xdr:nvPicPr><xdr:cNvPr id="{id}" name="그림 {id}"/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr><xdr:blipFill><a:blip xmlns:r="{R}" r:embed="{rid}">{blip_ext}</a:blip><a:stretch><a:fillRect/></a:stretch></xdr:blipFill><xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="{cx}" cy="{cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:pic><xdr:clientData/>"#
        );
        let xml = match p.to {
            Some(to) => format!(r#"<xdr:twoCellAnchor editAs="oneCell">{}{}{pic}</xdr:twoCellAnchor>"#, marker_xml("from", &p.from), marker_xml("to", &to)),
            None => format!(r#"<xdr:oneCellAnchor>{}<xdr:ext cx="{cx}" cy="{cy}"/>{pic}</xdr:oneCellAnchor>"#, marker_xml("from", &p.from)),
        };
        added.push_str(&xml);
        fresh.insert(k, xml);
    }
    // 모델에 없는 원본 요소(예전 파일 · 읽지 못한 것)는 맨 뒤(아래)에, 나머지는 모델 차례대로
    let mut out = String::new();
    let used: std::collections::HashSet<u32> = sheet.pictures.iter().filter_map(|p| p.raw).collect();
    for (i, x) in raw_xml.iter().enumerate() {
        if let Some(x) = x.as_ref().filter(|_| !used.contains(&(i as u32))) {
            out.push_str(x);
        }
    }
    for (k, p) in sheet.pictures.iter().enumerate() {
        if let Some(x) = fresh.get(&k) {
            out.push_str(x);
        } else if let Some(x) = p.raw.and_then(|i| raw_xml.get(i as usize)).and_then(|x| x.as_ref()) {
            out.push_str(x);
        }
    }
    let shapes_added = sheet.pictures.iter().any(|p| p.shape.as_ref().is_some_and(|sp| sp.edited) || (p.raw.is_none() && (p.shape.is_some() || p.slicer.is_some() || p.timeline.is_some())));
    d = format!("{head}{out}{tail}");
    // 뿌리에 a: 이름공간이 없으면 더한다 (원본 그림 부분이 다른 접두어를 쓰는 경우)
    if (!added.is_empty() || shapes_added) && !d.contains("xmlns:a=") {
        if let Some(at) = d.find("<xdr:wsDr") {
            let (ts, te) = open_tag(&d, at);
            let tag = set_attr(&d[ts..te], "xmlns:a", DML);
            d = format!("{}{tag}{}", &d[..ts], &d[te..]);
        }
    }
    if !added.is_empty() {
        texts.push((rels_path(&drawing_path), drawing_rels));
    }
    texts.push((drawing_path, d));
    (x, rels_xml, texts, bins)
}

// ───────── 표 (ListObject) ─────────

/// 표 열 이름: 머리글이 있으면 머리글 칸 글 (Excel은 둘이 다르면 파일을 열지 못한다), 없으면 모델 이름, 그도 없으면 "열N"
fn table_columns(sheet: &Sheet, t: &SheetTable) -> Vec<String> {
    let width = (t.range.c2 - t.range.c1 + 1) as usize;
    let header_row = sheet.rows.iter().find(|r| r.index == t.range.r1).filter(|_| t.header);
    let mut out: Vec<String> = Vec::with_capacity(width);
    for i in 0..width {
        let from_cell = header_row.and_then(|r| r.cells.iter().find(|c| c.col == t.range.c1 + i as u32)).and_then(|c| match &c.value {
            CellValue::Text(v) => Some(v.clone()),
            CellValue::Number(n) => Some(num_text(*n)),
            CellValue::Bool(b) => Some(if *b { "TRUE".into() } else { "FALSE".into() }),
            _ => None,
        });
        let mut name = from_cell.or_else(|| t.columns.get(i).cloned()).filter(|n| !n.trim().is_empty()).unwrap_or_else(|| format!("열{}", i + 1));
        let base = name.clone();
        let mut k = 2;
        while out.iter().any(|x| x.eq_ignore_ascii_case(&name)) {
            name = format!("{base}{k}");
            k += 1;
        }
        out.push(name);
    }
    out
}

/// 요약 행 칸 → tableColumn 속성 · 자식 (글은 totalsRowLabel, 수식은 custom + totalsRowFormula)
fn totals_of(sheet: &Sheet, t: &SheetTable, i: usize) -> (String, String) {
    if !t.totals {
        return (String::new(), String::new());
    }
    let c = t.range.c1 + i as u32;
    let cell = sheet.rows.iter().find(|r| r.index == t.range.r2).and_then(|r| r.cells.iter().find(|x| x.col == c));
    match cell {
        Some(Cell { formula: Some(f), .. }) => (r#" totalsRowFunction="custom""#.to_string(), format!("<totalsRowFormula>{}</totalsRowFormula>", escape(&add_xlfn(f)))),
        Some(Cell { value: CellValue::Text(v), .. }) if !v.is_empty() => (format!(r#" totalsRowLabel="{}""#, escape_attr(v)), String::new()),
        _ => (String::new(), String::new()),
    }
}

/// 원본 tableColumn 요소에 이름 · 요약 행 정보를 다시 넣는다 (계산 열 수식 등은 둔다)
fn rebuild_column(el: &str, name: &str, totals: &(String, String)) -> String {
    let mut e = set_element_attr(el, "name", name);
    for a in ["totalsRowFunction", "totalsRowLabel"] {
        let (ts, te) = open_tag(&e, 0);
        e = format!("{}{}", remove_attr(&e[ts..te], a), &e[te..]);
    }
    remove_all(&mut e, "totalsRowFormula");
    if !totals.0.is_empty() {
        let (ts, te) = open_tag(&e, 0);
        let tag = &e[ts..te];
        let close = if tag.ends_with("/>") { tag.len() - 2 } else { tag.len() - 1 };
        e = format!("{}{}{}{}", &tag[..close], totals.0, &tag[close..], &e[te..]);
    }
    if !totals.1.is_empty() {
        if e.ends_with("/>") {
            e = format!("{}>{}</tableColumn>", &e[..e.len() - 2], totals.1);
        } else if let Some(at) = e.rfind("</tableColumn>") {
            e.insert_str(at, &totals.1);
        }
    }
    e
}

fn table_style_xml(t: &SheetTable) -> String {
    let b = |v: bool| if v { "1" } else { "0" };
    format!(
        r#"<tableStyleInfo name="{}" showFirstColumn="{}" showLastColumn="{}" showRowStripes="{}" showColumnStripes="{}"/>"#,
        escape_attr(t.style.as_deref().unwrap_or("TableStyleMedium2")),
        b(t.first_col),
        b(t.last_col),
        b(t.banded_rows),
        b(t.banded_cols)
    )
}

/// 필터를 걸 범위 (요약 행 빼고)
fn table_filter_ref(t: &SheetTable) -> String {
    let mut r = t.range;
    if t.totals && r.r2 > r.r1 {
        r.r2 -= 1;
    }
    range_ref(&r)
}

/// 표 autoFilter (거른 값이 있으면 filterColumn 들)
fn table_auto_filter(t: &SheetTable) -> String {
    let cols: String = t
        .filter_columns
        .iter()
        .map(|c| {
            let vals: String = c.values.iter().map(|v| format!(r#"<filter val="{}"/>"#, escape_attr(v))).collect();
            format!(r#"<filterColumn colId="{}"><filters{}>{vals}</filters></filterColumn>"#, c.col, if c.blank { r#" blank="1""# } else { "" })
        })
        .collect();
    if cols.is_empty() { format!(r#"<autoFilter ref="{}"/>"#, table_filter_ref(t)) } else { format!(r#"<autoFilter ref="{}">{cols}</autoFilter>"#, table_filter_ref(t)) }
}

fn new_table_xml(sheet: &Sheet, t: &SheetTable, id: u32) -> String {
    let cols = table_columns(sheet, t);
    let columns: String = cols.iter().enumerate().map(|(i, n)| rebuild_column(&format!(r#"<tableColumn id="{}" name=""/>"#, i + 1), n, &totals_of(sheet, t, i))).collect();
    let header = if t.header { String::new() } else { r#" headerRowCount="0""#.to_string() };
    let totals = if t.totals { r#" totalsRowCount="1""# } else { r#" totalsRowShown="0""# };
    let filter = if t.filter && t.header { table_auto_filter(t) } else { String::new() };
    format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><table xmlns="{S}" id="{id}" name="{}" displayName="{}" ref="{}"{header}{totals}>{filter}<tableColumns count="{}">{columns}</tableColumns>{}</table>"#,
        escape_attr(&t.name),
        escape_attr(&t.name),
        range_ref(&t.range),
        cols.len(),
        table_style_xml(t)
    )
}

/// 원본 표 XML을 모델대로 고친다 (범위 · 이름 · 머리글/요약 행 · 필터 · 열 이름 · 스타일)
fn patch_table_xml(sheet: &Sheet, xml: &str, t: &SheetTable) -> String {
    let mut x = xml.to_string();
    let Some((ts_, _)) = find_element(&x, "table", 0) else { return x };
    let (ts, te) = open_tag(&x, ts_);
    let mut tag = set_attr(&x[ts..te], "ref", &range_ref(&t.range));
    tag = set_attr(&tag, "name", &t.name);
    tag = set_attr(&tag, "displayName", &t.name);
    tag = if t.header { remove_attr(&tag, "headerRowCount") } else { set_attr(&tag, "headerRowCount", "0") };
    tag = if t.totals { set_attr(&remove_attr(&tag, "totalsRowShown"), "totalsRowCount", "1") } else { remove_attr(&tag, "totalsRowCount") };
    x = format!("{}{tag}{}", &x[..ts], &x[te..]);
    // 필터
    if t.filter && t.header {
        match find_element(&x, "autoFilter", 0) {
            // 고친 필터는 모델에서 새로 쓴다
            Some((fs, fe)) if t.filters_edited => {
                x = format!("{}{}{}", &x[..fs], table_auto_filter(t), &x[fe..]);
            }
            Some((fs, _)) => {
                let (a, b) = open_tag(&x, fs);
                let ft = set_attr(&x[a..b], "ref", &table_filter_ref(t));
                x = format!("{}{ft}{}", &x[..a], &x[b..]);
            }
            None => {
                let (_, te2) = open_tag(&x, find_element(&x, "table", 0).map(|(s, _)| s).unwrap_or(0));
                x.insert_str(te2, &format!(r#"<autoFilter ref="{}"/>"#, table_filter_ref(t)));
            }
        }
    } else {
        remove_all(&mut x, "autoFilter");
        remove_all(&mut x, "sortState");
    }
    // 열 이름
    let names = table_columns(sheet, t);
    if let Some((cs, ce)) = find_element(&x, "tableColumns", 0) {
        let cols = all_elements(&x[cs..ce], "tableColumn");
        let block = if cols.len() == names.len() {
            let items: String = cols.iter().zip(&names).enumerate().map(|(i, (el, n))| rebuild_column(el, n, &totals_of(sheet, t, i))).collect();
            format!(r#"<tableColumns count="{}">{items}</tableColumns>"#, names.len())
        } else {
            let items: String = names.iter().enumerate().map(|(i, n)| rebuild_column(&format!(r#"<tableColumn id="{}" name=""/>"#, i + 1), n, &totals_of(sheet, t, i))).collect();
            format!(r#"<tableColumns count="{}">{items}</tableColumns>"#, names.len())
        };
        x = format!("{}{block}{}", &x[..cs], &x[ce..]);
    }
    // 스타일
    remove_all(&mut x, "tableStyleInfo");
    let at = find_element(&x, "extLst", 0).map(|(s, _)| s).or_else(|| x.rfind("</table>")).unwrap_or(x.len());
    x.insert_str(at, &table_style_xml(t));
    x
}

/// 표를 모델대로 쓴다: 원본 표는 고치고, 새 표는 부분을 만들고, 지운 표는 뺀다. tableParts도 새로.
#[allow(clippy::too_many_arguments)]
fn rewrite_tables<Rd: std::io::Read + std::io::Seek>(
    zip: &mut ZipArchive<Rd>,
    xml: &str,
    sheet: &Sheet,
    part: &str,
    rels_in: Option<String>,
    base_dir: &str,
    content_types: &mut String,
    removed: &mut Vec<String>,
    next_id: &mut u32,
) -> (String, String, Vec<(String, String)>) {
    let mut x = xml.to_string();
    let mut rels_xml = rels_in.or_else(|| read_entry(zip, &rels_path(part)).ok()).unwrap_or_else(|| format!(r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="{REL}"></Relationships>"#));
    let existing = read_rels(zip, part);
    let mut texts = Vec::new();
    // 지운 표: 관계 · 내용 형식 · 부분
    for path in &sheet.removed_tables {
        if let Some(id) = existing.iter().find(|(_, r)| r.target == *path).map(|(id, _)| id.clone()) {
            if let Some((s, e)) = find_relationship(&rels_xml, &id) {
                rels_xml = format!("{}{}", &rels_xml[..s], &rels_xml[e..]);
            }
        }
        let key = format!("PartName=\"/{path}\"");
        if let Some(p) = content_types.find(&key) {
            let s = content_types[..p].rfind('<').unwrap_or(p);
            let e = p + content_types[p..].find("/>").map(|v| v + 2).unwrap_or(0);
            *content_types = format!("{}{}", &content_types[..s], &content_types[e..]);
        }
        removed.push(path.clone());
        let rels_name = rels_path(path);
        if zip.by_name(&rels_name).is_ok() {
            removed.push(rels_name);
        }
    }
    let mut ids: Vec<String> = Vec::new();
    for t in &sheet.tables {
        match t.raw.as_ref().and_then(|p| read_entry(zip, p).ok().map(|v| (p.clone(), v))) {
            Some((path, orig)) => {
                texts.push((path.clone(), patch_table_xml(sheet, &orig, t)));
                if let Some(id) = existing.iter().find(|(_, r)| r.target == path).map(|(id, _)| id.clone()) {
                    ids.push(id);
                }
            }
            None => {
                // 화면에서 정한 번호가 있으면 그대로 (슬라이서가 표 번호로 가리킨다)
                let id = if t.id > 0 { t.id } else { *next_id };
                *next_id = (*next_id).max(id + 1);
                let path = (0..).map(|k| if k == 0 { format!("{base_dir}/tables/table_omni{id}.xml") } else { format!("{base_dir}/tables/table_omni{id}_{k}.xml") }).find(|p| zip.by_name(p).is_err()).unwrap_or_default();
                texts.push((path.clone(), new_table_xml(sheet, t, id)));
                let rid = (1..).map(|n| format!("rIdOmniT{n}")).find(|r| !rels_xml.contains(&format!("Id=\"{r}\""))).unwrap_or_default();
                let at = rels_xml.rfind("</Relationships>").unwrap_or(rels_xml.len());
                rels_xml.insert_str(at, &format!(r#"<Relationship Id="{rid}" Type="{R}/table" Target="/{path}"/>"#));
                if let Some(at) = content_types.rfind("</Types>") {
                    content_types.insert_str(at, &format!(r#"<Override PartName="/{path}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.table+xml"/>"#));
                }
                ids.push(rid);
            }
        }
    }
    remove_all(&mut x, "tableParts");
    if !ids.is_empty() {
        let parts: String = ids.iter().map(|id| format!(r#"<tablePart r:id="{id}"/>"#)).collect();
        insert_ordered(&mut x, "tableParts", &format!(r#"<tableParts count="{}">{parts}</tableParts>"#, ids.len()));
        ensure_r_namespace(&mut x);
    }
    (x, rels_xml, texts)
}

// ───────── 피벗 테이블 ─────────

/// 통합 문서 수준에 더할 피벗 캐시 (cacheId · 관계 id)
#[derive(Default)]
struct PivotBook {
    caches: Vec<(u32, String)>,
    rels: String,
    next: u32,
    /// 이번에 새로 쓴 피벗들
    generated: Vec<PivotGen>,
}

/// 날짜 서식인지 (y · m · d · h · s, 따옴표 · 대괄호 안은 빼고)
fn is_date_fmt(fmt: &str) -> bool {
    let mut plain = String::new();
    let mut quoted = false;
    let mut bracket = false;
    for ch in fmt.chars() {
        match ch {
            '"' => quoted = !quoted,
            '[' if !quoted => bracket = true,
            ']' if !quoted => bracket = false,
            _ if !quoted && !bracket => plain.push(ch.to_ascii_lowercase()),
            _ => {}
        }
    }
    plain != "general" && plain.chars().any(|c| matches!(c, 'y' | 'd' | 'h' | 'm' | 's')) && !plain.contains("e+")
}

/// 원본 범위 → (시트 이름, A1 범위, 필드마다 (이름, 값들, 날짜 서식인지))
#[allow(clippy::type_complexity)]
fn pivot_source(wb: &Workbook, source: &str) -> Option<(String, String, Vec<(String, Vec<CellValue>, bool)>)> {
    let (sheet_name, addr) = match source.rsplit_once('!') {
        Some((s, a)) => (s.trim_matches('\'').replace("''", "'"), a.replace('$', "")),
        None => (wb.sheets.first()?.name.clone(), source.replace('$', "")),
    };
    let sheet = wb.sheets.iter().find(|s| s.name.eq_ignore_ascii_case(&sheet_name))?;
    let rg = parse_range(&addr)?;
    let at = |r: u32, c: u32| sheet.rows.iter().find(|x| x.index == r).and_then(|x| x.cells.iter().find(|y| y.col == c));
    let cell = |r: u32, c: u32| at(r, c).map(|y| y.value.clone()).unwrap_or(CellValue::Empty);
    let fields = (rg.c1..=rg.c2)
        .map(|c| {
            let name = match cell(rg.r1, c) {
                CellValue::Text(t) if !t.is_empty() => t,
                CellValue::Number(n) => num_text(n),
                _ => format!("열{}", c - rg.c1 + 1),
            };
            let date = ((rg.r1 + 1)..=rg.r2).filter_map(|r| at(r, c)).find(|x| matches!(x.value, CellValue::Number(_))).and_then(|x| wb.styles.get(x.style as usize)).is_some_and(|st| is_date_fmt(&st.num_fmt));
            (name, ((rg.r1 + 1)..=rg.r2).map(|r| cell(r, c)).collect(), date)
        })
        .collect();
    Some((sheet.name.clone(), range_ref(&rg), fields))
}

fn item_key(v: &CellValue) -> Option<(bool, String)> {
    match v {
        CellValue::Text(t) => Some((false, t.clone())),
        CellValue::Number(n) => Some((true, num_text(*n))),
        CellValue::Bool(b) => Some((false, if *b { "TRUE".into() } else { "FALSE".into() })),
        _ => None,
    }
}

/// 축에 쓰는 필드의 항목들 (숫자 먼저 오름차순, 그다음 글 가나다)
fn distinct_items(vals: &[CellValue]) -> Vec<(bool, String)> {
    let mut out: Vec<(bool, String)> = Vec::new();
    for v in vals {
        if let Some(k) = item_key(v) {
            if !out.contains(&k) {
                out.push(k);
            }
        }
    }
    out.sort_by(|a, b| match (a.0, b.0) {
        (true, true) => a.1.parse::<f64>().unwrap_or(0.0).partial_cmp(&b.1.parse::<f64>().unwrap_or(0.0)).unwrap_or(std::cmp::Ordering::Equal),
        (true, false) => std::cmp::Ordering::Less,
        (false, true) => std::cmp::Ordering::Greater,
        _ => a.1.cmp(&b.1),
    });
    out
}

/// 새로 쓴 피벗의 캐시 정보 (슬라이서 · 시간 표시 막대 캐시가 가리킨다)
#[derive(Default, Clone)]
struct PivotGen {
    name: String,
    tab_id: u32,
    pivot_cache_id: u32,
    /// 필드마다 (이름, 항목들, 날짜인지, 최소 · 최대 값)
    fields: Vec<(String, Vec<(bool, String)>, bool, f64, f64)>,
}

/// 슬라이서 · 시간 표시 막대가 이 피벗에 붙어 있는지 (필드 이름들)
fn linked_fields(wb: &Workbook, pivot: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for sh in &wb.sheets {
        for sl in sh.slicers.iter().filter(|sl| sl.pivot && sl.table.as_deref() == Some(pivot)) {
            out.extend(sl.column.clone());
        }
        for t in sh.timelines.iter().filter(|t| t.pivot == pivot) {
            out.push(t.field.clone());
        }
    }
    out
}

fn pivot_cache_id(p: &PivotTable) -> u32 {
    p.cache_id.unwrap_or_else(|| {
        // 이름 · 원본으로 정한 번호 (FNV-1a)
        let mut h: u32 = 0x811c9dc5;
        for b in p.name.bytes().chain(p.source.bytes()) {
            h ^= b as u32;
            h = h.wrapping_mul(0x01000193);
        }
        (h & 0x7fff_ffff) | 0x1000_0000
    })
}

/// 캐시 정의 · 피벗 표 정의 XML
fn pivot_xml(wb: &Workbook, p: &PivotTable, cache_id: u32, tab_id: u32) -> Option<(String, String, PivotGen)> {
    let (sheet_name, src_ref, fields) = pivot_source(wb, &p.source)?;
    let idx = |name: &str| fields.iter().position(|(n, _, _)| n.eq_ignore_ascii_case(name));
    let axis: Vec<usize> = p.rows.iter().chain(&p.cols).chain(p.filters.iter().map(|f| &f.field)).filter_map(|n| idx(n)).collect();
    // 항목 목록이 필요한 필드: 축 · 숨긴 항목 · 날짜 필터 · 슬라이서 · 시간 표시 막대
    let linked = linked_fields(wb, &p.name);
    let mut listed: Vec<usize> = axis.clone();
    listed.extend(p.hidden.iter().filter_map(|h| idx(&h.field)));
    listed.extend(p.date_filter.iter().filter_map(|d| idx(&d.field)));
    listed.extend(linked.iter().filter_map(|f| idx(f)));
    let pivot_cache_id = pivot_cache_id(p);
    let mut cache_fields = String::new();
    let mut items_of: Vec<Vec<(bool, String)>> = Vec::new();
    let mut info = PivotGen { name: p.name.clone(), tab_id, pivot_cache_id, fields: Vec::new() };
    for (i, (name, vals, date)) in fields.iter().enumerate() {
        let nums: Vec<f64> = vals.iter().filter_map(|v| if let CellValue::Number(n) = v { Some(*n) } else { None }).collect();
        let all_num = !nums.is_empty() && vals.iter().all(|v| matches!(v, CellValue::Number(_) | CellValue::Empty));
        let date = *date && all_num;
        let has_blank = vals.iter().any(|v| matches!(v, CellValue::Empty));
        let items = if listed.contains(&i) || !all_num { distinct_items(vals) } else { vec![] };
        let min = nums.iter().cloned().fold(f64::INFINITY, f64::min);
        let max = nums.iter().cloned().fold(f64::NEG_INFINITY, f64::max);
        let shared = if date {
            let list: String = items.iter().map(|(_, v)| format!(r#"<d v="{}"/>"#, serial_iso(v.parse::<f64>().unwrap_or(0.0)))).collect();
            let count = if items.is_empty() { String::new() } else { format!(r#" count="{}""#, items.len()) };
            format!(
                r#"<sharedItems containsSemiMixedTypes="0" containsNonDate="0" containsDate="1" containsString="0"{} minDate="{}" maxDate="{}"{count}>{list}</sharedItems>"#,
                if has_blank { r#" containsBlank="1""# } else { "" },
                serial_iso(min),
                serial_iso(max.floor() + 1.0)
            )
        } else if all_num && !listed.contains(&i) {
            let int = nums.iter().all(|n| n.fract() == 0.0);
            format!(
                r#"<sharedItems containsSemiMixedTypes="0" containsString="0" containsNumber="1"{}{} minValue="{}" maxValue="{}"/>"#,
                if int { r#" containsInteger="1""# } else { "" },
                if has_blank { r#" containsBlank="1""# } else { "" },
                num_text(min),
                num_text(max)
            )
        } else {
            let any_num = items.iter().any(|(n, _)| *n);
            let any_text = items.iter().any(|(n, _)| !*n);
            let mut attrs = String::new();
            if any_num {
                attrs.push_str(if any_text { r#" containsMixedTypes="1" containsNumber="1""# } else { r#" containsSemiMixedTypes="0" containsString="0" containsNumber="1""# });
            }
            if has_blank {
                attrs.push_str(r#" containsBlank="1""#);
            }
            let list: String = items.iter().map(|(n, v)| if *n { format!(r#"<n v="{}"/>"#, escape_attr(v)) } else { format!(r#"<s v="{}"/>"#, escape_attr(v)) }).collect();
            format!(r#"<sharedItems{attrs} count="{}">{list}</sharedItems>"#, items.len())
        };
        cache_fields.push_str(&format!(r#"<cacheField name="{}" numFmtId="{}">{shared}</cacheField>"#, escape_attr(name), if date { 14 } else { 0 }));
        info.fields.push((name.clone(), items.clone(), date, min, max));
        items_of.push(items);
    }
    let cache = format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><pivotCacheDefinition xmlns="{S}" xmlns:r="{R}" saveData="0" refreshOnLoad="1" createdVersion="6" refreshedVersion="6" minRefreshableVersion="3" recordCount="0"><cacheSource type="worksheet"><worksheetSource ref="{src_ref}" sheet="{}"/></cacheSource><cacheFields count="{}">{cache_fields}</cacheFields><extLst><ext uri="{{725AE2AE-9491-48be-B2B4-4EB974FC3084}}" xmlns:x14="{X14}"><x14:pivotCacheDefinition pivotCacheId="{pivot_cache_id}"/></ext></extLst></pivotCacheDefinition>"#,
        escape_attr(&sheet_name),
        fields.len()
    );
    // 피벗 필드
    let row_ix: Vec<usize> = p.rows.iter().filter_map(|n| idx(n)).collect();
    let col_ix: Vec<usize> = p.cols.iter().filter_map(|n| idx(n)).collect();
    let page_ix: Vec<(usize, Option<String>)> = p.filters.iter().filter_map(|f| idx(&f.field).map(|i| (i, f.item.clone()))).collect();
    let data_ix: Vec<(usize, &PivotValue)> = p.values.iter().filter_map(|v| idx(&v.field).map(|i| (i, v))).collect();
    let same = |a: &str, b: &str| a == b || matches!((a.parse::<f64>(), b.parse::<f64>()), (Ok(x), Ok(y)) if x == y);
    let mut pf = String::new();
    for (i, items) in items_of.iter().enumerate() {
        let ax = if row_ix.contains(&i) { Some("axisRow") } else if col_ix.contains(&i) { Some("axisCol") } else if page_ix.iter().any(|(k, _)| *k == i) { Some("axisPage") } else { None };
        let data = if data_ix.iter().any(|(k, _)| *k == i) { r#" dataField="1""# } else { "" };
        let fmt = if info.fields[i].2 { r#" numFmtId="14""# } else { "" };
        let hidden: Vec<&String> = p.hidden.iter().filter(|h| h.field.eq_ignore_ascii_case(&fields[i].0)).flat_map(|h| h.items.iter()).collect();
        let list: String = (0..items.len()).map(|k| if hidden.iter().any(|h| same(h, &items[k].1)) { format!(r#"<item h="1" x="{k}"/>"#) } else { format!(r#"<item x="{k}"/>"#) }).collect();
        let axis_attr = ax.map(|a| format!(r#" axis="{a}""#)).unwrap_or_default();
        if listed.contains(&i) && !items.is_empty() {
            pf.push_str(&format!(r#"<pivotField{axis_attr}{data}{fmt} showAll="0"><items count="{}">{list}<item t="default"/></items></pivotField>"#, items.len() + 1));
        } else {
            pf.push_str(&format!(r#"<pivotField{axis_attr}{data}{fmt} showAll="0"/>"#));
        }
    }
    let rows: String = row_ix.iter().map(|i| format!(r#"<field x="{i}"/>"#)).collect();
    let mut cols: String = col_ix.iter().map(|i| format!(r#"<field x="{i}"/>"#)).collect();
    if data_ix.len() > 1 {
        cols.push_str(r#"<field x="-2"/>"#);
    }
    let col_count = col_ix.len() + usize::from(data_ix.len() > 1);
    let pages: String = page_ix
        .iter()
        .map(|(i, item)| {
            let at = item.as_ref().and_then(|it| items_of[*i].iter().position(|(_, v)| same(v, it)));
            match at {
                Some(k) => format!(r#"<pageField fld="{i}" item="{k}" hier="-1"/>"#),
                None => format!(r#"<pageField fld="{i}" hier="-1"/>"#),
            }
        })
        .collect();
    let datas: String = data_ix
        .iter()
        .map(|(i, v)| {
            let sub = if v.func == "sum" { String::new() } else { format!(r#" subtotal="{}""#, escape_attr(&v.func)) };
            let label = v.name.clone().unwrap_or_else(|| {
                let f = match v.func.as_str() {
                    "count" => "개수",
                    "average" => "평균",
                    "max" => "최대",
                    "min" => "최소",
                    "product" => "곱",
                    _ => "합계",
                };
                format!("{f} : {}", v.field)
            });
            format!(r#"<dataField name="{}" fld="{i}"{sub} baseField="0" baseItem="0"/>"#, escape_attr(&label))
        })
        .collect();
    let area = p.area.unwrap_or(Range { r1: p.row, c1: p.col, r2: p.row + 2, c2: p.col + 1 });
    let first_data_row = if col_count > 0 { 2 } else { 1 };
    let page_counts = if page_ix.is_empty() { String::new() } else { format!(r#" rowPageCount="{}" colPageCount="1""#, page_ix.len()) };
    let mut body = format!(r#"<location ref="{}" firstHeaderRow="1" firstDataRow="{first_data_row}" firstDataCol="1"{page_counts}/><pivotFields count="{}">{pf}</pivotFields>"#, range_ref(&area), fields.len());
    if !rows.is_empty() {
        body.push_str(&format!(r#"<rowFields count="{}">{rows}</rowFields>"#, row_ix.len()));
    }
    if !cols.is_empty() {
        body.push_str(&format!(r#"<colFields count="{col_count}">{cols}</colFields>"#));
    }
    if !pages.is_empty() {
        body.push_str(&format!(r#"<pageFields count="{}">{pages}</pageFields>"#, page_ix.len()));
    }
    if !datas.is_empty() {
        body.push_str(&format!(r#"<dataFields count="{}">{datas}</dataFields>"#, data_ix.len()));
    }
    body.push_str(&format!(r#"<pivotTableStyleInfo name="{}" showRowHeaders="1" showColHeaders="1" showRowStripes="0" showColStripes="0" showLastColumn="1"/>"#, escape_attr(p.style.as_deref().unwrap_or("PivotStyleLight16"))));
    if let Some((df, fld)) = p.date_filter.as_ref().and_then(|d| idx(&d.field).map(|i| (d, i))) {
        body.push_str(&format!(
            r#"<filters count="1"><filter fld="{fld}" type="dateBetween" evalOrder="-1" id="1" name="{}"><autoFilter ref="A1"><filterColumn colId="0"><customFilters and="1"><customFilter operator="greaterThanOrEqual" val="{}"/><customFilter operator="lessThanOrEqual" val="{}"/></customFilters></filterColumn></autoFilter></filter></filters>"#,
            escape_attr(&df.field),
            num_text(df.start),
            num_text(df.end)
        ));
    }
    let table = format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><pivotTableDefinition xmlns="{S}" name="{}" cacheId="{cache_id}" applyNumberFormats="0" applyBorderFormats="0" applyFontFormats="0" applyPatternFormats="0" applyAlignmentFormats="0" applyWidthHeightFormats="1" dataCaption="값" updatedVersion="6" minRefreshableVersion="3" useAutoFormatting="1" itemPrintTitles="1" createdVersion="6" indent="0" outline="1" outlineData="1" multipleFieldFilters="0">{body}</pivotTableDefinition>"#,
        escape_attr(&p.name)
    );
    Some((cache, table, info))
}

/// 피벗 테이블을 모델대로: 새 피벗 · 고친 피벗은 캐시와 표 부분을 쓰고, 지운 피벗은 뺀다
#[allow(clippy::too_many_arguments)]
fn rewrite_pivots<Rd: std::io::Read + std::io::Seek>(zip: &mut ZipArchive<Rd>, sheet: &Sheet, part: &str, sheet_index: usize, rels_in: Option<String>, base_dir: &str, content_types: &mut String, wb: &Workbook, book: &mut PivotBook, removed: &mut Vec<String>) -> (String, Vec<(String, String)>) {
    let mut rels_xml = rels_in.or_else(|| read_entry(zip, &rels_path(part)).ok()).unwrap_or_else(|| format!(r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="{REL}"></Relationships>"#));
    let existing = read_rels(zip, part);
    let mut texts = Vec::new();
    let drop_override = |ct: &mut String, path: &str| {
        let key = format!("PartName=\"/{path}\"");
        if let Some(p) = ct.find(&key) {
            let s = ct[..p].rfind('<').unwrap_or(p);
            let e = p + ct[p..].find("/>").map(|v| v + 2).unwrap_or(0);
            *ct = format!("{}{}", &ct[..s], &ct[e..]);
        }
    };
    for path in &sheet.removed_pivots {
        if let Some(id) = existing.iter().find(|(_, r)| r.target == *path).map(|(id, _)| id.clone()) {
            if let Some((s, e)) = find_relationship(&rels_xml, &id) {
                rels_xml = format!("{}{}", &rels_xml[..s], &rels_xml[e..]);
            }
        }
        drop_override(content_types, path);
        removed.push(path.clone());
        let rp = rels_path(path);
        if zip.by_name(&rp).is_ok() {
            removed.push(rp);
        }
    }
    for (n, p) in sheet.pivots.iter().enumerate() {
        if p.raw.is_some() && !p.edited {
            continue;
        }
        let id = book.next;
        book.next += 1;
        let Some((cache, table, info)) = pivot_xml(wb, p, id, sheet.sheet_id) else { continue };
        book.generated.push(info);
        let cache_path = format!("{base_dir}/pivotCache/pivotCacheDefinition_omni{id}.xml");
        texts.push((cache_path.clone(), cache));
        if let Some(at) = content_types.rfind("</Types>") {
            content_types.insert_str(at, &format!(r#"<Override PartName="/{cache_path}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.pivotCacheDefinition+xml"/>"#));
        }
        let book_rel = format!("rIdOmniPC{id}");
        book.rels.push_str(&format!(r#"<Relationship Id="{book_rel}" Type="{R}/pivotCacheDefinition" Target="/{cache_path}"/>"#));
        book.caches.push((id, book_rel));
        let table_path = match &p.raw {
            Some(raw) => raw.clone(),
            None => {
                let path = (0..).map(|k| format!("{base_dir}/pivotTables/pivotTable_omni{sheet_index}_{n}_{k}.xml")).find(|m| zip.by_name(m).is_err()).unwrap_or_default();
                if let Some(at) = content_types.rfind("</Types>") {
                    content_types.insert_str(at, &format!(r#"<Override PartName="/{path}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.pivotTable+xml"/>"#));
                }
                let rid = (1..).map(|k| format!("rIdOmniPT{k}")).find(|r| !rels_xml.contains(&format!("Id=\"{r}\""))).unwrap_or_default();
                let at = rels_xml.rfind("</Relationships>").unwrap_or(rels_xml.len());
                rels_xml.insert_str(at, &format!(r#"<Relationship Id="{rid}" Type="{R}/pivotTable" Target="/{path}"/>"#));
                path
            }
        };
        texts.push((table_path.clone(), table));
        texts.push((rels_path(&table_path), format!(r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="{REL}"><Relationship Id="rId1" Type="{R}/pivotCacheDefinition" Target="/{cache_path}"/></Relationships>"#)));
    }
    (rels_xml, texts)
}

fn find_relationship(xml: &str, id: &str) -> Option<(usize, usize)> {
    let key = format!("Id=\"{id}\"");
    let p = xml.find(&key)?;
    let s = xml[..p].rfind('<')?;
    let e = p + xml[p..].find('>')? + 1;
    Some((s, e))
}

fn patch_tab_selected(xml: &str, selected: bool) -> String {
    let Some((vs, _)) = find_element(xml, "sheetView", 0) else { return xml.to_string() };
    let (ts, te) = open_tag(xml, vs);
    let tag = if selected { set_attr(&xml[ts..te], "tabSelected", "1") } else { remove_attr(&xml[ts..te], "tabSelected") };
    format!("{}{tag}{}", &xml[..ts], &xml[te..])
}

#[cfg(test)]
mod tests {
    use super::super::xlsx;
    use super::*;
    use std::path::Path;

    fn sample() -> Vec<u8> {
        std::fs::read(Path::new(env!("CARGO_MANIFEST_DIR")).join("../test_file/sample.xlsx")).unwrap()
    }

    fn cell<'a>(wb: &'a Workbook, s: usize, r: u32, c: u32) -> Option<&'a Cell> {
        wb.sheets[s].rows.iter().find(|x| x.index == r)?.cells.iter().find(|x| x.col == c)
    }

    #[test]
    fn unchanged_round_trip() {
        let bytes = sample();
        let wb = xlsx::read_from(Cursor::new(bytes.clone())).unwrap();
        let saved = write(&bytes, &wb).unwrap();
        let back = xlsx::read_from(Cursor::new(saved)).unwrap();
        assert_eq!(serde_json::to_value(&back.sheets[0].rows).unwrap(), serde_json::to_value(&wb.sheets[0].rows).unwrap());
    }

    #[test]
    fn lists_round_trip() {
        // 자동 필터 · 조건부 서식 · 데이터 유효성 · 메모를 새로 만들고, 원본 것은 지운다
        for (k, bytes) in [sample(), std::fs::read(Path::new(env!("CARGO_MANIFEST_DIR")).join("../test_file/private/external/xlsx/excel_rich.xlsx")).unwrap_or_default()].into_iter().enumerate() {
            if bytes.is_empty() {
                continue;
            }
            let mut wb = xlsx::read_from(Cursor::new(bytes.clone())).unwrap();
            let before_cf = wb.sheets[0].conditional.len();
            let s0 = &mut wb.sheets[0];
            s0.auto_filter = Some(AutoFilter { range: Range { r1: 0, c1: 0, r2: 12, c2: 5 }, columns: vec![FilterColumn { col: 1, values: vec!["서울".into(), "부산".into()], blank: false }] });
            s0.filter_edited = true;
            s0.conditional.push(CondFormat {
                ranges: vec![Range { r1: 1, c1: 3, r2: 12, c2: 3 }],
                rules: vec![CondRule { kind: "cellIs".into(), operator: Some("greaterThan".into()), formulas: vec!["77".into()], style: Some(CondStyle { color: Some("#9C0006".into()), fill: Some("#FFC7CE".into()), ..Default::default() }), ..Default::default() }],
                raw: None,
            });
            s0.conditional.push(CondFormat {
                ranges: vec![Range { r1: 1, c1: 5, r2: 12, c2: 5 }],
                rules: vec![CondRule { kind: "dataBar".into(), stops: vec![CondStop { kind: "min".into(), value: None, color: Some("#638EC6".into()) }, CondStop { kind: "max".into(), value: None, color: Some("#638EC6".into()) }], ..Default::default() }],
                raw: None,
            });
            s0.conditional.push(CondFormat {
                ranges: vec![Range { r1: 1, c1: 4, r2: 12, c2: 4 }],
                rules: vec![CondRule { kind: "colorScale".into(), stops: vec![CondStop { kind: "min".into(), value: None, color: Some("#F8696B".into()) }, CondStop { kind: "max".into(), value: None, color: Some("#63BE7B".into()) }], ..Default::default() }],
                raw: None,
            });
            s0.cond_edited = true;
            s0.validations.retain(|v| v.kind != "list");
            s0.validations.push(Validation { ranges: vec![Range { r1: 1, c1: 2, r2: 20, c2: 2 }], kind: "list".into(), source: Some("\"노트북,모니터,키보드\"".into()), allow_blank: true, error: Some("목록에서 고르세요".into()), ..Default::default() });
            s0.validations.push(Validation { ranges: vec![Range { r1: 1, c1: 3, r2: 20, c2: 3 }], kind: "whole".into(), operator: Some("between".into()), source: Some("0".into()), formula2: Some("1000".into()), prompt: Some("0~1000".into()), ..Default::default() });
            s0.valid_edited = true;
            s0.notes.push(SheetNote { row: 2, col: 1, author: "omnidoc".into(), text: "새 메모 <확인>".into() });
            s0.notes_edited = true;
            s0.dirty = true;
            let saved = write(&bytes, &wb).unwrap();
            let back = xlsx::read_from(Cursor::new(saved.clone())).unwrap();
            let b0 = &back.sheets[0];
            let af = b0.auto_filter.as_ref().unwrap();
            assert_eq!(af.range, Range { r1: 0, c1: 0, r2: 12, c2: 5 });
            assert_eq!(af.columns[0].values, vec!["서울".to_string(), "부산".to_string()]);
            assert_eq!(b0.conditional.len(), before_cf + 3, "{k}");
            let cell_is = b0.conditional.iter().find(|c| c.rules[0].kind == "cellIs" && c.rules[0].formulas == ["77"]).unwrap();
            assert_eq!(cell_is.rules[0].style.as_ref().unwrap().fill.as_deref(), Some("#FFC7CE"));
            assert!(b0.conditional.iter().any(|c| c.rules[0].kind == "dataBar"));
            assert!(b0.validations.iter().any(|v| v.kind == "list" && v.source.as_deref() == Some("\"노트북,모니터,키보드\"") && v.error.as_deref() == Some("목록에서 고르세요")));
            assert!(b0.validations.iter().any(|v| v.kind == "whole" && v.formula2.as_deref() == Some("1000")));
            assert!(b0.notes.iter().any(|n| n.row == 2 && n.col == 1 && n.text.contains("새 메모 <확인>")));
            // 다 지우기
            let mut wb2 = back.clone();
            let t0 = &mut wb2.sheets[0];
            t0.auto_filter = None;
            t0.filter_edited = true;
            t0.conditional.clear();
            t0.cond_edited = true;
            t0.validations.clear();
            t0.valid_edited = true;
            t0.notes.clear();
            t0.notes_edited = true;
            t0.dirty = true;
            let saved2 = write(&saved, &wb2).unwrap();
            let back2 = xlsx::read_from(Cursor::new(saved2.clone())).unwrap();
            let c0 = &back2.sheets[0];
            assert!(c0.auto_filter.is_none() && c0.conditional.is_empty() && c0.validations.is_empty() && c0.notes.is_empty());
            let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../test_file/private");
            if dir.exists() {
                std::fs::write(dir.join(format!("lists_out{k}.xlsx")), &saved).unwrap();
                std::fs::write(dir.join(format!("lists_cleared{k}.xlsx")), &saved2).unwrap();
            }
        }
    }

    #[test]
    fn tables_round_trip() {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../test_file/private/external/xlsx/excel_table.xlsx");
        let Ok(bytes) = std::fs::read(&path) else { return };
        let mut wb = xlsx::read_from(Cursor::new(bytes.clone())).unwrap();
        let t = wb.sheets[0].tables[0].clone();
        assert_eq!(t.name, "판매표");
        assert_eq!(t.range, Range { r1: 0, c1: 0, r2: 4, c2: 3 });
        assert_eq!(t.columns, vec!["지역", "제품", "수량", "단가"]);
        assert_eq!(t.style.as_deref(), Some("TableStyleMedium9"));
        assert!(t.header && t.filter && t.banded_rows);
        // 고치기: 범위 한 행 늘리기 · 스타일 · 머리글 이름, 새 표 하나
        let s0 = &mut wb.sheets[0];
        s0.rows.push(Row { index: 5, height: None, hidden: false, style: None, outline: 0, collapsed: false, cells: vec![Cell { col: 0, value: CellValue::Text("광주".into()), formula: None, array: None, style: 0, sst: None, rich: None, data_table: None }] });
        s0.rows.sort_by_key(|r| r.index);
        s0.rows[0].cells[2].value = CellValue::Text("개수".into());
        s0.rows[0].cells[2].sst = None;
        let tt = &mut s0.tables[0];
        tt.range.r2 = 5;
        tt.style = Some("TableStyleLight9".into());
        tt.columns[2] = "개수".into();
        tt.banded_cols = true;
        s0.rows.push(Row { index: 9, height: None, hidden: false, style: None, outline: 0, collapsed: false, cells: vec![Cell { col: 5, value: CellValue::Text("이름".into()), formula: None, array: None, style: 0, sst: None, rich: None, data_table: None }, Cell { col: 6, value: CellValue::Text("점수".into()), formula: None, array: None, style: 0, sst: None, rich: None, data_table: None }] });
        s0.rows.push(Row { index: 10, height: None, hidden: false, style: None, outline: 0, collapsed: false, cells: vec![Cell { col: 5, value: CellValue::Text("가".into()), formula: None, array: None, style: 0, sst: None, rich: None, data_table: None }, Cell { col: 6, value: CellValue::Number(90.0), formula: None, array: None, style: 0, sst: None, rich: None, data_table: None }] });
        s0.rows.sort_by_key(|r| r.index);
        s0.tables.push(SheetTable { name: "표2".into(), id: 0, range: Range { r1: 9, c1: 5, r2: 10, c2: 6 }, header: true, totals: false, style: Some("TableStyleMedium2".into()), banded_rows: true, banded_cols: false, first_col: false, last_col: false, columns: vec!["이름".into(), "점수".into()], filter: true, raw: None, ..Default::default() });
        s0.tables_edited = true;
        s0.dirty = true;
        let saved = write(&bytes, &wb).unwrap();
        let back = xlsx::read_from(Cursor::new(saved.clone())).unwrap();
        let b = &back.sheets[0].tables;
        assert_eq!(b.len(), 2);
        let first = b.iter().find(|t| t.name == "판매표").unwrap();
        assert_eq!(first.range.r2, 5);
        assert_eq!(first.columns[2], "개수");
        assert_eq!(first.style.as_deref(), Some("TableStyleLight9"));
        assert!(first.banded_cols);
        let second = b.iter().find(|t| t.name == "표2").unwrap();
        assert_eq!(second.range, Range { r1: 9, c1: 5, r2: 10, c2: 6 });
        assert!(second.id > first.id);
        // 원본 표 지우기 (범위로 바꾸기)
        let mut wb2 = back.clone();
        let raw = wb2.sheets[0].tables.iter().find(|t| t.name == "판매표").and_then(|t| t.raw.clone()).unwrap();
        wb2.sheets[0].tables.retain(|t| t.name != "판매표");
        wb2.sheets[0].removed_tables.push(raw.clone());
        wb2.sheets[0].tables_edited = true;
        wb2.sheets[0].dirty = true;
        let saved2 = write(&saved, &wb2).unwrap();
        let back2 = xlsx::read_from(Cursor::new(saved2.clone())).unwrap();
        assert_eq!(back2.sheets[0].tables.len(), 1);
        let mut z = ZipArchive::new(Cursor::new(saved2.clone())).unwrap();
        assert!(z.by_name(&raw).is_err());
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../test_file/private");
        std::fs::write(dir.join("tables_edit.xlsx"), &saved).unwrap();
        std::fs::write(dir.join("tables_removed.xlsx"), &saved2).unwrap();
    }

    #[test]
    fn xlfn_prefixes() {
        assert_eq!(add_xlfn("XLOOKUP(A1,B:B,C:C)+SUM(1)"), "_xlfn.XLOOKUP(A1,B:B,C:C)+SUM(1)");
        assert_eq!(add_xlfn("SORT(FILTER(A1:A9,B1:B9>0))&\"IFS(\""), "_xlfn._xlws.SORT(_xlfn._xlws.FILTER(A1:A9,B1:B9>0))&\"IFS(\"");
        assert_eq!(add_xlfn("'TEXTJOIN(x'!A1+textjoin(\",\",1,A1:A3)"), "'TEXTJOIN(x'!A1+_xlfn.textjoin(\",\",1,A1:A3)");
        assert_eq!(strip_xlfn("_xlfn._xlws.SORT(_xlfn.UNIQUE(A:A))+_xlfn.SINGLE(B1:B3)"), "SORT(UNIQUE(A:A))+_xlfn.SINGLE(B1:B3)");
        let f = "_xlfn.IFS(A1>1,_xlfn.CONCAT(\"a\",\"b\"),TRUE,\"c\")";
        assert_eq!(add_xlfn(&strip_xlfn(f)), f);
    }

    #[test]
    fn pivots_round_trip() {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../test_file/private/external/xlsx/excel_pivot.xlsx");
        let Ok(bytes) = std::fs::read(&path) else { return };
        let mut wb = xlsx::read_from(Cursor::new(bytes.clone())).unwrap();
        let p = wb.sheets[0].pivots[0].clone();
        assert_eq!(p.name, "피벗1");
        assert_eq!(p.source, "data!A1:E7");
        assert_eq!((p.row, p.col), (2, 7));
        assert_eq!(p.rows, vec!["지역"]);
        assert_eq!(p.cols, vec!["제품"]);
        assert_eq!(p.filters[0].field, "분기");
        assert_eq!(p.values[0].field, "매출");
        assert_eq!(p.filter_area, Some(Range { r1: 0, c1: 7, r2: 0, c2: 8 }));
        // 고치기: 열 필드 빼고 값 둘 · 필터 항목
        let q = &mut wb.sheets[0].pivots[0];
        q.cols.clear();
        q.values.push(PivotValue { field: "수량".into(), func: "average".into(), name: None });
        q.filters[0].item = Some("1분기".into());
        q.area = Some(Range { r1: 2, c1: 7, r2: 6, c2: 9 });
        q.edited = true;
        // 새 피벗
        wb.sheets[0].pivots.push(PivotTable { name: "새 피벗".into(), source: "data!A1:E7".into(), row: 12, col: 0, rows: vec!["제품".into(), "지역".into()], cols: vec![], values: vec![PivotValue { field: "매출".into(), func: "sum".into(), name: None }], filters: vec![], area: Some(Range { r1: 12, c1: 0, r2: 18, c2: 1 }), ..Default::default() });
        wb.sheets[0].pivots_edited = true;
        wb.sheets[0].dirty = true;
        let saved = write(&bytes, &wb).unwrap();
        let back = xlsx::read_from(Cursor::new(saved.clone())).unwrap();
        let ps = &back.sheets[0].pivots;
        assert_eq!(ps.len(), 2);
        let a = ps.iter().find(|p| p.name == "피벗1").unwrap();
        assert!(a.cols.is_empty());
        assert_eq!(a.values.len(), 2);
        assert_eq!(a.values[1].func, "average");
        assert_eq!(a.filters[0].item.as_deref(), Some("1분기"));
        let b = ps.iter().find(|p| p.name == "새 피벗").unwrap();
        assert_eq!(b.rows, vec!["제품", "지역"]);
        // 지우기
        let mut wb2 = back.clone();
        let raw = wb2.sheets[0].pivots.iter().find(|p| p.name == "새 피벗").and_then(|p| p.raw.clone()).unwrap();
        wb2.sheets[0].pivots.retain(|p| p.name != "새 피벗");
        wb2.sheets[0].removed_pivots.push(raw);
        wb2.sheets[0].pivots_edited = true;
        wb2.sheets[0].dirty = true;
        let saved2 = write(&saved, &wb2).unwrap();
        assert_eq!(xlsx::read_from(Cursor::new(saved2.clone())).unwrap().sheets[0].pivots.len(), 1);
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../test_file/private");
        std::fs::write(dir.join("pivots_edit.xlsx"), &saved).unwrap();
        std::fs::write(dir.join("pivots_removed.xlsx"), &saved2).unwrap();
    }

    #[test]
    fn sparklines_round_trip() {
        let bytes = sample();
        let mut wb = xlsx::read_from(Cursor::new(bytes.clone())).unwrap();
        let name = wb.sheets[0].name.clone();
        let items = (1..4).map(|r| Sparkline { source: format!("{name}!D{}:F{}", r + 1, r + 1), row: r, col: 7 }).collect();
        wb.sheets[0].sparklines.push(SparklineGroup { kind: "line".into(), color: Some("#376092".into()), markers: true, high: true, items, ..Default::default() });
        wb.sheets[0].sparklines.push(SparklineGroup { kind: "column".into(), negative: true, items: vec![Sparkline { source: format!("{name}!D2:D13"), row: 14, col: 3 }], ..Default::default() });
        wb.sheets[0].sparklines_edited = true;
        wb.sheets[0].dirty = true;
        let saved = write(&bytes, &wb).unwrap();
        let back = xlsx::read_from(Cursor::new(saved.clone())).unwrap();
        let g = &back.sheets[0].sparklines;
        assert_eq!(g.len(), 2);
        assert_eq!(g[0].kind, "line");
        assert!(g[0].markers && g[0].high);
        assert_eq!(g[0].items.len(), 3);
        assert_eq!(g[0].items[1].source, format!("{name}!D3:F3"));
        assert_eq!((g[1].items[0].row, g[1].items[0].col), (14, 3));
        // 지우기
        let mut wb2 = back.clone();
        wb2.sheets[0].sparklines.clear();
        wb2.sheets[0].sparklines_edited = true;
        wb2.sheets[0].dirty = true;
        let saved2 = write(&saved, &wb2).unwrap();
        assert!(xlsx::read_from(Cursor::new(saved2.clone())).unwrap().sheets[0].sparklines.is_empty());
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../test_file/private");
        if dir.exists() {
            std::fs::write(dir.join("sparklines.xlsx"), &saved).unwrap();
            std::fs::write(dir.join("sparklines_removed.xlsx"), &saved2).unwrap();
        }
    }

    #[test]
    fn charts_round_trip() {
        // 새 차트 (세로 막대) · 원본 차트 고치기 (꺾은선 · 제목)
        let mut wb = xlsx::read_from(Cursor::new(sample())).unwrap();
        let name = wb.sheets[0].name.clone();
        let q = |a: &str| format!("{name}!{a}");
        let spec = ChartSpec {
            kind: "column".into(),
            grouping: None,
            title: Some("월별 매출".into()),
            legend: Some("b".into()),
            data_labels: true,
            series: vec![ChartSeries { name_ref: Some(q("$F$1")), name: None, cat_ref: Some(q("$A$2:$A$13")), val_ref: q("$F$2:$F$13"), color: None, ..Default::default() }],
            edited: true,
        };
        wb.sheets[0].pictures.push(SheetPicture { image: "chart:new".into(), from: [8.0, 0.0, 1.0, 0.0], to: None, size: Some([480.0, 288.0]), raw: None, moved: false, chart: Some(spec), ..Default::default() });
        let pie = ChartSpec { kind: "pie".into(), legend: Some("r".into()), series: vec![ChartSeries { name_ref: None, name: Some("수량".into()), cat_ref: Some(q("$B$2:$B$6")), val_ref: q("$D$2:$D$6"), color: None, ..Default::default() }], ..Default::default() };
        wb.sheets[0].pictures.push(SheetPicture { image: "chart:new2".into(), from: [8.0, 0.0, 18.0, 0.0], to: None, size: Some([360.0, 240.0]), raw: None, moved: false, chart: Some(pie), ..Default::default() });
        wb.sheets[0].pics_edited = true;
        wb.sheets[0].dirty = true;
        let bytes = sample();
        let saved = write(&bytes, &wb).unwrap();
        let back = xlsx::read_from(Cursor::new(saved.clone())).unwrap();
        let charts: Vec<&ChartSpec> = back.sheets[0].pictures.iter().filter_map(|p| p.chart.as_ref()).collect();
        assert_eq!(charts.len(), 2);
        let col = charts.iter().find(|c| c.kind == "column").unwrap();
        assert_eq!(col.title.as_deref(), Some("월별 매출"));
        assert_eq!(col.series[0].val_ref, q("$F$2:$F$13"));
        assert!(col.data_labels);
        assert!(charts.iter().any(|c| c.kind == "pie"));
        // 원본 차트 고치기
        let mut wb2 = back.clone();
        let p = wb2.sheets[0].pictures.iter_mut().find(|p| p.chart.as_ref().is_some_and(|c| c.kind == "column")).unwrap();
        let c = p.chart.as_mut().unwrap();
        c.kind = "line".into();
        c.title = Some("추이".into());
        c.edited = true;
        wb2.sheets[0].pics_edited = true;
        wb2.sheets[0].dirty = true;
        let saved2 = write(&saved, &wb2).unwrap();
        let back2 = xlsx::read_from(Cursor::new(saved2.clone())).unwrap();
        assert!(back2.sheets[0].pictures.iter().any(|p| p.chart.as_ref().is_some_and(|c| c.kind == "line" && c.title.as_deref() == Some("추이"))));
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../test_file/private");
        if dir.exists() {
            std::fs::write(dir.join("charts_new.xlsx"), &saved).unwrap();
            std::fs::write(dir.join("charts_edit.xlsx"), &saved2).unwrap();
        }
    }

    #[test]
    fn pictures_round_trip() {
        // 새 그림 넣기 · 원본 그림 옮기기 · 지우기 (그림 없는 시트 · 그림 있는 시트)
        const PNG: &str = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
        let rich = std::fs::read(Path::new(env!("CARGO_MANIFEST_DIR")).join("../test_file/private/external/xlsx/excel_rich.xlsx")).unwrap_or_default();
        for (k, bytes) in [sample(), rich].into_iter().enumerate() {
            if bytes.is_empty() {
                continue;
            }
            let mut wb = xlsx::read_from(Cursor::new(bytes.clone())).unwrap();
            wb.images.insert("new-pic".into(), PNG.into());
            let before = wb.sheets[0].pictures.len();
            let s0 = &mut wb.sheets[0];
            if let Some(p) = s0.pictures.first_mut() {
                p.from = [7.0, 4.0, 2.0, 3.0];
                p.moved = true;
            }
            s0.pictures.push(SheetPicture { image: "new-pic".into(), from: [1.0, 0.0, 20.0, 0.0], to: None, size: Some([120.0, 80.0]), raw: None, moved: false, chart: None, ..Default::default() });
            s0.pics_edited = true;
            s0.dirty = true;
            let saved = write(&bytes, &wb).unwrap();
            let back = xlsx::read_from(Cursor::new(saved.clone())).unwrap();
            let pics = &back.sheets[0].pictures;
            assert_eq!(pics.len(), before + 1, "{k}");
            let added = pics.iter().find(|p| p.from[0] == 1.0 && p.from[2] == 20.0).unwrap();
            assert_eq!(added.size.map(|s| s[0].round()), Some(120.0));
            if before > 0 {
                assert!(pics.iter().any(|p| p.from[0] == 7.0 && p.from[2] == 2.0 && (p.from[1] - 4.0).abs() < 0.01));
            }
            // 지우기: 원본 첫 그림
            let mut wb2 = back.clone();
            let t0 = &mut wb2.sheets[0];
            if let Some(raw) = t0.pictures.first().and_then(|p| p.raw) {
                t0.removed_pictures.push(raw);
                t0.pictures.remove(0);
            }
            t0.pics_edited = true;
            t0.dirty = true;
            let saved2 = write(&saved, &wb2).unwrap();
            let back2 = xlsx::read_from(Cursor::new(saved2.clone())).unwrap();
            assert_eq!(back2.sheets[0].pictures.len(), before, "{k}");
            let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../test_file/private");
            if dir.exists() {
                std::fs::write(dir.join(format!("pics{k}.xlsx")), &saved).unwrap();
                std::fs::write(dir.join(format!("pics{k}_removed.xlsx")), &saved2).unwrap();
            }
        }
    }

    #[test]
    fn page_tabs_round_trip() {
        // 페이지 설정 · 탭 색 · 시트 순서 바꾸기 · 시트 복사(새 시트에 메모 · 조건부 서식)
        let bytes = sample();
        let mut wb = xlsx::read_from(Cursor::new(bytes.clone())).unwrap();
        let s0 = &mut wb.sheets[0];
        s0.page = Some(PageSetup { orientation: Some("landscape".into()), paper: Some(8), fit: true, fit_width: Some(1), fit_height: Some(0), margins: Some([0.25, 0.25, 0.75, 0.75, 0.3, 0.3]), gridlines: true, center_h: true, ..Default::default() });
        s0.page_edited = true;
        s0.tab_color = Some("#FF0000".into());
        s0.tab_color_edited = true;
        s0.dirty = true;
        let mut copy = wb.sheets[0].clone();
        copy.name = "복사본".into();
        copy.part = String::new();
        copy.sheet_id = 77;
        copy.notes = vec![SheetNote { row: 0, col: 0, author: "a".into(), text: "복사 메모".into() }];
        copy.notes_edited = true;
        copy.conditional = vec![CondFormat { ranges: vec![Range { r1: 1, c1: 3, r2: 5, c2: 3 }], rules: vec![CondRule { kind: "cellIs".into(), operator: Some("greaterThan".into()), formulas: vec!["1".into()], style: Some(CondStyle { fill: Some("#FFC7CE".into()), ..Default::default() }), priority: 1, ..Default::default() }], raw: None }];
        copy.cond_edited = true;
        // 시트 순서: [메모, 매출, 복사본]
        let first = wb.sheets.remove(0);
        wb.sheets.push(first);
        wb.sheets.push(copy);
        wb.defined_names.push(DefinedName { name: "_xlnm.Print_Area".into(), value: "매출!$A$1:$F$14".into(), sheet: Some(1), hidden: false });
        wb.active = 1;
        let saved = write(&bytes, &wb).unwrap();
        let back = xlsx::read_from(Cursor::new(saved.clone())).unwrap();
        let names: Vec<&str> = back.sheets.iter().map(|s| s.name.as_str()).collect();
        assert_eq!(names, vec![wb.sheets[0].name.as_str(), "매출", "복사본"]);
        let b1 = &back.sheets[1];
        assert_eq!(b1.tab_color.as_deref(), Some("#FF0000"));
        let page = b1.page.as_ref().unwrap();
        assert_eq!(page.orientation.as_deref(), Some("landscape"));
        assert_eq!(page.paper, Some(8));
        assert!(page.fit && page.gridlines && page.center_h);
        assert_eq!(page.fit_width, Some(1));
        assert_eq!(page.margins.unwrap()[0], 0.25);
        assert!(back.defined_names.iter().any(|d| d.name == "_xlnm.Print_Area" && d.sheet == Some(1)));
        let b2 = &back.sheets[2];
        assert_eq!(b2.tab_color.as_deref(), Some("#FF0000"));
        assert!(b2.notes.iter().any(|n| n.text.contains("복사 메모")));
        assert_eq!(b2.conditional.len(), 1);
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../test_file/private");
        if dir.exists() {
            std::fs::write(dir.join("page_tabs.xlsx"), &saved).unwrap();
        }
    }

    #[test]
    fn edits_round_trip() {
        let bytes = sample();
        let mut wb = xlsx::read_from(Cursor::new(bytes.clone())).unwrap();
        // 글 · 수식 · 새 모양 · 병합 · 너비 · 틀 고정 · 새 시트 · 이름 바꾸기
        let mut style = wb.styles[0].clone();
        style.font.bold = true;
        style.fill = Some("#FFFF00".into());
        style.num_fmt = "0.0%".into();
        style.top = Some(Edge { style: "thin".into(), color: "#000000".into() });
        wb.styles.push(style);
        let new_style = (wb.styles.len() - 1) as u32;
        let s0 = &mut wb.sheets[0];
        s0.rows[0].cells[0].value = CellValue::Text("고친 <제목> & 끝".into());
        s0.rows[0].cells[0].style = new_style;
        s0.rows[1].cells.push(Cell { col: 7, value: CellValue::Number(3.5), formula: Some("D2/2+SUM(1,2)".into()), array: None, style: 0, sst: None, rich: None, data_table: None });
        s0.merges.push(Range { r1: 20, c1: 0, r2: 21, c2: 2 });
        s0.cols.push(ColInfo { min: 9, max: 9, width: Some(30.0), hidden: false, style: None, outline: 0, collapsed: false });
        s0.freeze = Some([1, 0]);
        s0.dirty = true;
        wb.sheets[1].name = "요약 표".into();
        wb.sheets.push(Sheet { name: "새 시트".into(), part: String::new(), sheet_id: 99, rows: vec![Row { index: 0, height: Some(30.0), hidden: false, style: None, outline: 0, collapsed: false, cells: vec![Cell { col: 0, value: CellValue::Text("새 글".into()), formula: None, array: None, style: new_style, sst: None, rich: None, data_table: None }] }], cols: vec![], default_col_width: 8.43, default_row_height: 15.0, merges: vec![], freeze: None, show_grid: false, hidden: false, tab_color: None, zoom: None, pictures: vec![], ops: vec![], dirty: true, ..Default::default() });
        wb.active = 2;
        let saved = write(&bytes, &wb).unwrap();
        let back = xlsx::read_from(Cursor::new(saved.clone())).unwrap();
        assert_eq!(back.sheets.len(), 3);
        assert_eq!(back.sheets[1].name, "요약 표");
        assert_eq!(back.active, 2);
        let a1 = cell(&back, 0, 0, 0).unwrap();
        assert!(matches!(&a1.value, CellValue::Text(t) if t == "고친 <제목> & 끝"));
        let st = &back.styles[a1.style as usize];
        assert!(st.font.bold && st.fill.as_deref() == Some("#FFFF00") && st.num_fmt == "0.0%" && st.top.is_some());
        assert_eq!(cell(&back, 0, 1, 7).unwrap().formula.as_deref(), Some("D2/2+SUM(1,2)"));
        assert!(back.sheets[0].merges.contains(&Range { r1: 20, c1: 0, r2: 21, c2: 2 }));
        assert_eq!(back.sheets[0].freeze, Some([1, 0]));
        assert!(back.sheets[0].cols.iter().any(|c| c.min == 9 && c.width == Some(30.0)));
        let s2 = &back.sheets[2];
        assert_eq!(s2.name, "새 시트");
        assert!(!s2.show_grid);
        assert!(matches!(&cell(&back, 2, 0, 0).unwrap().value, CellValue::Text(t) if t == "새 글"));
        // 나머지 셀은 그대로
        let f3 = cell(&back, 0, 2, 5).unwrap();
        assert_eq!(f3.formula.as_deref(), Some("D3*E3"));
        // calcChain은 지웠다
        let mut z = ZipArchive::new(Cursor::new(saved)).unwrap();
        assert!(z.by_name("xl/calcChain.xml").is_err());
        let ct = read_entry(&mut z, "[Content_Types].xml").unwrap();
        assert!(!ct.contains("calcChain"));
    }

    #[test]
    fn renames_and_removals() {
        assert_eq!(rename_sheet_refs("판매!$A$1+'판매'!B2+X판매!C3", "판매", "판매 2026"), "'판매 2026'!$A$1+'판매 2026'!B2+X판매!C3");
        let ops = [StructOp { rows: true, at: 4, count: -1 }];
        let xml = r#"<worksheet><hyperlinks><hyperlink ref="E5" r:id="rId1"/></hyperlinks><dataValidations count="1"><dataValidation sqref="B5"><formula1>1</formula1></dataValidation></dataValidations><conditionalFormatting sqref="A1:A9"><cfRule/></conditionalFormatting></worksheet>"#;
        let out = adjust_refs(xml, &ops);
        assert!(!out.contains("hyperlink"), "{out}");
        assert!(!out.contains("dataValidation"), "{out}");
        assert!(out.contains(r#"sqref="A1:A8""#), "{out}");
        assert_eq!(shift_cell_attrs(r#"<comment ref="F5"/>"#, "ref", &ops), r#"<comment ref="F5"/>"#);
    }

    #[test]
    fn part_shifts() {
        let ops = [StructOp { rows: true, at: 2, count: 2 }, StructOp { rows: false, at: 0, count: 1 }];
        assert_eq!(shift_sheet_formula("판매!$C$3:$D$8", "판매", &ops), "판매!$D$5:$E$10");
        assert_eq!(shift_sheet_formula("'My S'!A1+Other!A5", "My S", &ops), "'My S'!B1+Other!A5");
        assert_eq!(shift_numbers("<xdr:row>4</xdr:row><xdr:row>1</xdr:row>", "xdr:row", true, &ops), "<xdr:row>6</xdr:row><xdr:row>1</xdr:row>");
        assert_eq!(shift_attr_refs(r#"<comment ref="F30"/>"#, "ref", &ops), r#"<comment ref="G32"/>"#);
    }

    #[test]
    fn sqref_shifts() {
        let ops = [StructOp { rows: true, at: 2, count: 2 }];
        assert_eq!(adjust_sqref("A1:A5 C3", &ops), "A1:A7 C5");
        let del = [StructOp { rows: true, at: 1, count: -2 }];
        assert_eq!(adjust_sqref("B2:B3 A1:A5", &del), "A1:A3");
    }

    /// 프런트엔드에서 고친 통합 문서(JSON)를 원본 위에 저장한다 (OMNIDOC_XLSX_SRC · OMNIDOC_XLSX_JSON → OMNIDOC_XLSX_DST)
    #[test]
    #[ignore]
    fn write_from_json() {
        let src = std::env::var("OMNIDOC_XLSX_SRC").expect("OMNIDOC_XLSX_SRC");
        let json = std::env::var("OMNIDOC_XLSX_JSON").expect("OMNIDOC_XLSX_JSON");
        let dst = std::env::var("OMNIDOC_XLSX_DST").expect("OMNIDOC_XLSX_DST");
        let wb: Workbook = serde_json::from_str(&std::fs::read_to_string(json).unwrap()).unwrap();
        let saved = match std::env::var("OMNIDOC_XLSX_EXT") {
            Ok(ext) => write_as(&std::fs::read(src).unwrap(), &wb, &ext).unwrap(),
            Err(_) => write(&std::fs::read(src).unwrap(), &wb).unwrap(),
        };
        let back = xlsx::read_from(Cursor::new(saved.clone())).unwrap();
        assert_eq!(back.sheets.len(), wb.sheets.len());
        std::fs::write(dst, saved).unwrap();
    }

    /// 표 + 슬라이서: 캐시 · 슬라이서 부분 · 그림 요소 · 표 필터가 저장 뒤 다시 읽힌다
    #[test]
    fn round_trips_table_slicer() {
        let bytes = sample();
        let mut wb = xlsx::read_from(Cursor::new(bytes.clone())).unwrap();
        let sh = &mut wb.sheets[0];
        sh.dirty = true;
        let columns: Vec<String> = ["월", "지역", "제품", "수량", "단가", "매출"].iter().map(|x| x.to_string()).collect();
        sh.tables.push(SheetTable { name: "표9".into(), id: 9, range: Range { r1: 0, c1: 0, r2: 12, c2: 5 }, header: true, style: Some("TableStyleMedium2".into()), banded_rows: true, columns, filter: true, filter_columns: vec![FilterColumn { col: 1, values: vec!["서울".into()], blank: false }], filters_edited: true, ..Default::default() });
        sh.slicers.push(SheetSlicer { name: "지역".into(), caption: "지역".into(), cache: "슬라이서_지역".into(), table: Some("표9".into()), column: Some("지역".into()), ..Default::default() });
        sh.slicers_edited = true;
        sh.pictures.push(SheetPicture { from: [8.0, 0.0, 1.0, 0.0], size: Some([192.0, 200.0]), slicer: Some("지역".into()), ..Default::default() });
        sh.pics_edited = true;
        wb.defined_names.push(DefinedName { name: "슬라이서_지역".into(), value: "#N/A".into(), sheet: None, hidden: false });
        let out = write(&bytes, &wb).unwrap();
        let back = xlsx::read_from(Cursor::new(out.clone())).unwrap();
        assert_eq!(back.slicer_caches.len(), 1);
        assert_eq!(back.slicer_caches[0].table_id, Some(9));
        assert_eq!(back.slicer_caches[0].column, Some(2));
        let s0 = &back.sheets[0];
        assert_eq!(s0.slicers[0].table.as_deref(), Some("표9"));
        assert_eq!(s0.slicers[0].column.as_deref(), Some("지역"));
        assert!(s0.pictures.iter().any(|p| p.slicer.as_deref() == Some("지역")));
        let t = s0.tables.iter().find(|t| t.name == "표9").unwrap();
        assert_eq!(t.filter_columns[0].values, vec!["서울".to_string()]);
        // 슬라이서를 지우면 캐시 · 부분도 빠진다
        let mut wb2 = back.clone();
        wb2.sheets[0].slicers.clear();
        wb2.sheets[0].slicers_edited = true;
        let raw = wb2.sheets[0].pictures.iter().position(|p| p.slicer.is_some()).unwrap();
        let r = wb2.sheets[0].pictures[raw].raw.unwrap();
        wb2.sheets[0].pictures.remove(raw);
        wb2.sheets[0].removed_pictures.push(r);
        wb2.sheets[0].pics_edited = true;
        wb2.sheets[0].dirty = true;
        wb2.defined_names.retain(|n| n.name != "슬라이서_지역");
        let out2 = write(&out, &wb2).unwrap();
        let back2 = xlsx::read_from(Cursor::new(out2.clone())).unwrap();
        assert!(back2.slicer_caches.is_empty());
        let mut z = ZipArchive::new(Cursor::new(out2)).unwrap();
        assert!(z.by_name("xl/slicerCaches/slicerCache_omni1.xml").is_err());
    }

    /// 빈 통합 문서: 읽히고, 칸을 넣어 저장할 수 있다 (OMNIDOC_BLANK_DST 가 있으면 파일로)
    #[test]
    fn blank_workbook_round_trips() {
        let bytes = blank_xlsx();
        let mut wb = xlsx::read_from(Cursor::new(bytes.clone())).unwrap();
        assert_eq!(wb.sheets.len(), 1);
        assert_eq!(wb.default_font.name, "맑은 고딕");
        let sh = &mut wb.sheets[0];
        sh.dirty = true;
        sh.rows.push(Row { index: 0, height: None, hidden: false, style: None, outline: 0, collapsed: false, cells: vec![Cell { col: 0, value: CellValue::Text("새 문서".into()), formula: None, array: None, style: 0, sst: None, rich: None, data_table: None }, Cell { col: 1, value: CellValue::Number(3.0), formula: Some("1+2".into()), array: None, style: 0, sst: None, rich: None, data_table: None }] });
        let out = write(&bytes, &wb).unwrap();
        let back = xlsx::read_from(Cursor::new(out.clone())).unwrap();
        assert_eq!(back.sheets[0].rows[0].cells.len(), 2);
        if let Ok(dst) = std::env::var("OMNIDOC_BLANK_DST") {
            std::fs::write(dst, out).unwrap();
        }
    }

    /// 보기 · 인쇄 · 보호 · 계산 옵션 · 시나리오 · 데이터 표 · 문서 속성이 저장 뒤 그대로 읽히는지
    #[test]
    fn round_trips_sheet_options() {
        let bytes = sample();
        let mut wb = xlsx::read_from(Cursor::new(bytes.clone())).unwrap();
        {
            let sh = &mut wb.sheets[0];
            sh.dirty = true;
            sh.row_breaks = vec![10];
            sh.col_breaks = vec![3];
            sh.breaks_edited = true;
            sh.ignored_errors = vec![IgnoredError { ranges: vec![Range { r1: 0, c1: 0, r2: 1, c2: 1 }], kinds: vec!["numberStoredAsText".into()] }];
            sh.ignored_edited = true;
            sh.scenarios = vec![Scenario { name: "가".into(), cells: vec![ScenarioCell { row: 0, col: 7, value: "5".into() }], comment: Some("설명".into()), ..Default::default() }];
            sh.scenarios_edited = true;
            let mut page = sh.page.clone().unwrap_or_default();
            page.header = Some("&L&A&C제목".into());
            page.footer = Some("&C&P / &N".into());
            page.different_first = true;
            page.first_header = Some("&C첫".into());
            page.first_page = Some(3);
            page.over_then_down = true;
            sh.page = Some(page);
            sh.page_edited = true;
            sh.protected_ranges = vec![ProtectedRange { name: "입력".into(), ranges: vec![Range { r1: 0, c1: 7, r2: 0, c2: 7 }], password: Some("CC3D".into()), ..Default::default() }];
            sh.protection = Some(SheetProtection { password: Some("CC3D".into()), ..Default::default() });
            sh.protection_edited = true;
            sh.hide_headers = true;
            sh.hide_zeros = true;
            sh.show_formulas = true;
            sh.view = Some("pageBreakPreview".into());
            sh.split = Some(SplitPane { x: 0.0, y: 60.0, top_row: 4, left_col: 0 });
            sh.summary_above = true;
            let row = sh.rows.iter_mut().find(|r| r.index == 1).unwrap();
            row.cells.push(Cell { col: 9, value: CellValue::Number(1.0), formula: None, array: None, style: 0, sst: None, rich: None, data_table: Some(DataTable { area: "J2:J3".into(), r1: Some("H1".into()), ..Default::default() }) });
            row.cells.sort_by_key(|c| c.col);
        }
        wb.calc_mode = Some("manual".into());
        wb.iterate = true;
        wb.iterate_count = Some(50);
        wb.calc_edited = true;
        wb.book_protection = Some(BookProtection { structure: true, password: Some("CA5D".into()), ..Default::default() });
        wb.book_protection_edited = true;
        wb.props = Some(DocProps { title: Some("제목 <&>".into()), creator: Some("omnidoc".into()), ..Default::default() });
        wb.props_edited = true;
        let out = write(&bytes, &wb).unwrap();
        let back = xlsx::read_from(Cursor::new(out.clone())).unwrap();
        let sh = &back.sheets[0];
        assert_eq!(sh.row_breaks, vec![10]);
        assert_eq!(sh.col_breaks, vec![3]);
        assert_eq!(sh.ignored_errors.len(), 1);
        assert_eq!(sh.scenarios[0].name, "가");
        assert_eq!(sh.scenarios[0].cells[0].value, "5");
        let page = sh.page.as_ref().unwrap();
        assert_eq!(page.header.as_deref(), Some("&L&A&C제목"));
        assert_eq!(page.first_header.as_deref(), Some("&C첫"));
        assert!(page.different_first && page.over_then_down);
        assert_eq!(page.first_page, Some(3));
        assert_eq!(sh.protected_ranges[0].name, "입력");
        assert!(sh.hide_headers && sh.hide_zeros && sh.show_formulas && sh.summary_above);
        assert_eq!(sh.view.as_deref(), Some("pageBreakPreview"));
        assert_eq!(sh.split.as_ref().map(|p| (p.y, p.top_row)), Some((60.0, 4)));
        let dt = sh.rows.iter().find(|r| r.index == 1).unwrap().cells.iter().find(|c| c.col == 9).unwrap().data_table.clone().unwrap();
        assert_eq!((dt.area.as_str(), dt.r1.as_deref()), ("J2:J3", Some("H1")));
        assert_eq!(back.calc_mode.as_deref(), Some("manual"));
        assert!(back.iterate);
        assert!(back.book_protection.as_ref().unwrap().structure);
        assert_eq!(back.props.as_ref().unwrap().title.as_deref(), Some("제목 <&>"));
        // 통합 문서 보호는 bookViews 바로 앞
        let mut z = ZipArchive::new(Cursor::new(out)).unwrap();
        let book = read_entry(&mut z, "xl/workbook.xml").unwrap();
        assert!(book.contains("<workbookProtection") && book.find("<workbookProtection").unwrap() < book.find("<bookViews").unwrap());
    }

    /// 매크로 통합 문서: 셀을 고쳐 .xlsm 으로 (매크로 유지) · .xlsx 로 (매크로 빼기) 저장한다
    /// OMNIDOC_XLSX_SRC=macro.xlsm OMNIDOC_XLSX_DST=폴더
    #[test]
    #[ignore]
    fn write_macro_formats() {
        let src = std::env::var("OMNIDOC_XLSX_SRC").expect("OMNIDOC_XLSX_SRC");
        let dst = std::env::var("OMNIDOC_XLSX_DST").expect("OMNIDOC_XLSX_DST");
        let bytes = std::fs::read(src).unwrap();
        let mut wb = xlsx::read_from(Cursor::new(bytes.clone())).unwrap();
        assert!(!wb.macros.is_empty(), "매크로를 읽지 못함");
        println!("modules: {:?}", wb.macros.iter().map(|m| (&m.name, &m.kind, m.procs.iter().filter(|p| p.runnable).count())).collect::<Vec<_>>());
        let sh = &mut wb.sheets[0];
        sh.dirty = true;
        if let Some(row) = sh.rows.iter_mut().find(|r| r.index == 1) {
            if let Some(c) = row.cells.iter_mut().find(|c| c.col == 1) {
                c.value = CellValue::Text("edited".into());
                c.sst = None;
            }
        }
        for ext in ["xlsm", "xlsx", "xltm"] {
            let out = write_as(&bytes, &wb, ext).unwrap();
            let back = xlsx::read_from(Cursor::new(out.clone())).unwrap();
            assert_eq!(back.macros.is_empty(), ext == "xlsx", "{ext}");
            let mut z = ZipArchive::new(Cursor::new(out.clone())).unwrap();
            let types = read_entry(&mut z, "[Content_Types].xml").unwrap();
            assert_eq!(types.contains("macroEnabled"), ext != "xlsx", "{ext}");
            assert_eq!(z.by_name("xl/vbaProject.bin").is_ok(), ext != "xlsx", "{ext}");
            std::fs::write(format!("{dst}/macro_out.{ext}"), out).unwrap();
        }
    }

    /// 진단: 고친 사본을 만든다 (Excel로 열어 보기용). OMNIDOC_XLSX_SRC → OMNIDOC_XLSX_DST
    /// 모든 시트를 고친 것으로 하고, 첫 시트 A1에 새 모양 · 새 글, 새 시트 하나, 둘째 시트 이름 바꾸기
    #[test]
    #[ignore]
    fn export_edited() {
        let src = std::env::var("OMNIDOC_XLSX_SRC").expect("OMNIDOC_XLSX_SRC");
        let dst = std::env::var("OMNIDOC_XLSX_DST").expect("OMNIDOC_XLSX_DST");
        let bytes = std::fs::read(src).unwrap();
        let mut wb = xlsx::read_from(Cursor::new(bytes.clone())).unwrap();
        let mut style = wb.styles[0].clone();
        style.font.bold = true;
        style.fill = Some("#FFF2CC".into());
        style.num_fmt = "#,##0.0\"원\"".into();
        style.bottom = Some(Edge { style: "medium".into(), color: "#C00000".into() });
        style.h_align = Some("center".into());
        style.wrap = true;
        wb.styles.push(style);
        let id = (wb.styles.len() - 1) as u32;
        for s in &mut wb.sheets {
            s.dirty = true;
        }
        let s0 = &mut wb.sheets[0];
        if s0.rows.first().is_none_or(|r| r.index != 0) {
            s0.rows.insert(0, Row { index: 0, height: None, hidden: false, style: None, outline: 0, collapsed: false, cells: vec![] });
        }
        let row = &mut s0.rows[0];
        row.cells.retain(|c| c.col != 0);
        row.cells.insert(0, Cell { col: 0, value: CellValue::Text("omnidoc 고침 <확인> & 완료".into()), formula: None, array: None, style: id, sst: None, rich: None, data_table: None });
        s0.merges.retain(|m| !(m.r1 == 0 && m.c1 == 0));
        if wb.sheets.len() > 1 {
            wb.sheets[1].name = format!("{} 고침", wb.sheets[1].name);
        }
        wb.sheets.push(Sheet { name: "omnidoc 새 시트".into(), part: String::new(), sheet_id: 999, rows: vec![Row { index: 1, height: Some(25.0), hidden: false, style: None, outline: 0, collapsed: false, cells: vec![Cell { col: 1, value: CellValue::Number(1234.5), formula: None, array: None, style: id, sst: None, rich: None, data_table: None }, Cell { col: 2, value: CellValue::Number(2469.0), formula: Some("B2*2".into()), array: None, style: 0, sst: None, rich: None, data_table: None }] }], cols: vec![ColInfo { min: 1, max: 2, width: Some(18.0), hidden: false, style: None, outline: 0, collapsed: false }], default_col_width: 8.43, default_row_height: 15.0, merges: vec![Range { r1: 3, c1: 1, r2: 4, c2: 2 }], freeze: Some([1, 1]), show_grid: true, hidden: false, tab_color: None, zoom: None, pictures: vec![], ops: vec![], dirty: true, ..Default::default() });
        std::fs::write(dst, write(&bytes, &wb).unwrap()).unwrap();
    }

    /// 실제 XLSX: 모든 시트를 고친 것으로 표시해 다시 써도 셀 · 모양이 같은지 (OMNIDOC_XLSX_DIR)
    #[test]
    #[ignore]
    fn real_files_round_trip() {
        let dir = std::env::var("OMNIDOC_XLSX_DIR").expect("OMNIDOC_XLSX_DIR");
        for e in std::fs::read_dir(dir).unwrap().flatten() {
            let p = e.path();
            if !p.extension().is_some_and(|x| x.eq_ignore_ascii_case("xlsx")) {
                continue;
            }
            let bytes = std::fs::read(&p).unwrap();
            let mut wb = xlsx::read_from(Cursor::new(bytes.clone())).unwrap();
            for s in &mut wb.sheets {
                s.dirty = true;
            }
            let saved = write(&bytes, &wb).unwrap_or_else(|e| panic!("{p:?}: {e}"));
            let back = xlsx::read_from(Cursor::new(saved)).unwrap_or_else(|e| panic!("{p:?}: {e}"));
            for (a, b) in back.sheets.iter().zip(&wb.sheets) {
                let strip = |s: &Sheet| {
                    let mut v = serde_json::to_value(&s.rows).unwrap();
                    // 원본 공유 문자열 번호 · 공유 수식은 다시 쓰면 달라질 수 있다
                    for row in v.as_array_mut().unwrap() {
                        for c in row["cells"].as_array_mut().unwrap() {
                            c.as_object_mut().unwrap().remove("sst");
                        }
                    }
                    v
                };
                assert_eq!(strip(a), strip(b), "{p:?} {}", a.name);
                assert_eq!(a.merges, b.merges, "{p:?}");
            }
            println!("{:?}: ok", p.file_name().unwrap());
        }
    }
}
