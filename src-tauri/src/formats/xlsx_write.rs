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
use super::xlsx::{add_xlfn, builtin_format, cell_ref, parse_range, range_ref, strip_xlfn, workbook_path, S};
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
            let f = match (&c.formula, &c.array) {
                (Some(f), Some(rf)) => format!(r#"<f t="array" ref="{}">{}</f>"#, escape_attr(rf), escape(&add_xlfn(f))),
                (Some(f), None) => format!("<f>{}</f>", escape(&add_xlfn(f))),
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
        _ => String::new(),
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
                let hidden = if d.name.starts_with("_xlnm._FilterDatabase") { r#" hidden="1""# } else { "" };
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

/// 원본 정의된 이름 목록 (모델과 견줘 바뀌었는지)
fn original_names(xml: &str) -> Vec<(String, String, Option<usize>)> {
    let Ok(doc) = Document::parse(xml) else { return vec![] };
    doc.descendants()
        .filter(|n| n.has_tag_name((S, "definedName")))
        .map(|n| (n.attribute("name").unwrap_or("").to_string(), strip_xlfn(n.text().unwrap_or("")), n.attribute("localSheetId").and_then(|v| v.parse().ok())))
        .collect()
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
            let x = patch_sheet_pr(&rewrite_page(&rewrite_protection(&x, sheet), sheet), sheet);
            let (x, rels) = rewrite_links(&mut zip, &x, &path, sheet);
            let (x, rels_xml) = rewrite_attached(&mut zip, x, rels.map(|r| r.1), sheet, &path, k, &base_dir, &mut content_types, wb, &mut replaced, &mut binaries, true, &mut removed, &mut next_table);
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
        if sheet.dirty {
            let x = rewrite_sheet(&original_xml, sheet, &mut sst, selected)?;
            let x = rewrite_lists(&x, &original_xml, sheet, &mut dxfs);
            let x = patch_sheet_pr(&rewrite_page(&rewrite_protection(&x, sheet), sheet), sheet);
            let (x, rels) = rewrite_links(&mut zip, &x, &sheet.part, sheet);
            let (x, rels_xml) = rewrite_attached(&mut zip, x, rels.map(|r| r.1), sheet, &sheet.part, k, &base_dir, &mut content_types, wb, &mut replaced, &mut binaries, false, &mut removed, &mut next_table);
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
    let book = rewrite_workbook(&book_xml, wb, &sheet_rels, names_changed || order_changed, any_dirty)?;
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
    replaced.push((book_rels_path, rels_xml));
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
        if (sheet.notes_edited && (kind == "comments" || kind == "vmlDrawing")) || (sheet.pics_edited && kind == "drawing") {
            continue;
        }
        let next = match kind {
            "comments" => shift_cell_attrs(&xml, "ref", &sheet.ops),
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
    if had.is_none() && color_xml.is_none() && !(sheet.page_edited && fit) {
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
    let open = &el[ts..te];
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
    if let Some(c) = color_xml {
        inner.insert_str(0, &c);
    }
    let open = if self_closing { format!("{}>", &open[..open.len() - 2]) } else { open.to_string() };
    format!("{}{open}{inner}</sheetPr>{}", &x[..s], &x[e..])
}

/// 시트 보호를 모델에서 새로 쓴다
fn rewrite_protection(xml: &str, sheet: &Sheet) -> String {
    let mut x = xml.to_string();
    if !sheet.protection_edited {
        return x;
    }
    remove_all(&mut x, "sheetProtection");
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

/// 페이지 설정을 모델에서 새로 쓴다 (printOptions · pageMargins · pageSetup)
fn rewrite_page(xml: &str, sheet: &Sheet) -> String {
    let mut x = xml.to_string();
    if !sheet.page_edited {
        return x;
    }
    let page = sheet.page.clone().unwrap_or_default();
    // pageSetup의 프린터 설정 관계(r:id)는 둔다
    let rid = find_element(&x, "pageSetup", 0).and_then(|(s, e)| x[s..e].split("r:id=\"").nth(1).and_then(|v| v.split('"').next()).map(String::from));
    for name in ["printOptions", "pageMargins", "pageSetup"] {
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
    if let Some(o) = &page.orientation {
        ps.push_str(&format!(r#" orientation="{}""#, escape_attr(o)));
    }
    if let Some(id) = rid {
        ps.push_str(&format!(r#" r:id="{}""#, escape_attr(&id)));
    }
    if !ps.is_empty() {
        insert_ordered(&mut x, "pageSetup", &format!("<pageSetup{ps}/>"));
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
                    // 우선순위는 모델 것으로 (새 규칙을 위에 더하면 원본 규칙들이 밀린다)
                    let mut el = set_element_attr(el, "sqref", &sqref);
                    let mut from = 0;
                    for r in &cf.rules {
                        let Some((rs, _)) = find_element(&el, "cfRule", from) else { break };
                        let (ts, te) = open_tag(&el, rs);
                        let tag = set_attr(&el[ts..te], "priority", &r.priority.to_string());
                        el = format!("{}{tag}{}", &el[..ts], &el[te..]);
                        from = ts + tag.len();
                    }
                    block.push_str(&el);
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
    // 새 형식 메모(스레드 메모)는 옛 메모와 어긋나므로 관계를 뗀다
    for id in existing.iter().filter(|(_, r)| r.kind.ends_with("/threadedComment")).map(|(id, _)| id.clone()).collect::<Vec<_>>() {
        if let Some((s, e)) = find_relationship(&rels_xml, &id) {
            rels_xml = format!("{}{}", &rels_xml[..s], &rels_xml[e..]);
        }
    }
    // comments
    let comments_path = match existing.values().find(|r| r.kind.ends_with("/comments")) {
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
    };
    let mut authors: Vec<String> = Vec::new();
    let mut list = String::new();
    for n in &sheet.notes {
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
    parts.push((comments_path, format!(r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><comments xmlns="{S}"><authors>{authors_xml}</authors><commentList>{list}</commentList></comments>"#)));
    // VML (legacyDrawing)
    let legacy = find_element(&x, "legacyDrawing", 0).and_then(|(s, e)| {
        let tag = &x[s..e];
        let id = tag.split("id=\"").nth(1)?.split('"').next()?.to_string();
        existing.get(&id).map(|r| r.target.clone())
    });
    let (vml_path, vml_body) = match legacy.as_ref().and_then(|p| read_entry(zip, p).ok().map(|v| (p.clone(), v))) {
        Some((p, v)) => (p, strip_note_shapes(&v)),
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
    for (z, n) in sheet.notes.iter().enumerate() {
        while vml.contains(&format!("_x0000_s{next}\"")) {
            next += 1;
        }
        shapes.push_str(&note_shape(next, n, z + 1));
        next += 1;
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
) -> (String, Option<String>) {
    let mut x = xml;
    let mut rels_xml = rels;
    if !sheet.tables.is_empty() || !sheet.removed_tables.is_empty() {
        let (nx, r, texts) = rewrite_tables(zip, &x, sheet, part, rels_xml.take(), base_dir, content_types, removed, next_table);
        x = nx;
        rels_xml = Some(r);
        replaced.extend(texts);
    }
    if sheet.notes_edited || (new_sheet && !sheet.notes.is_empty()) {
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
    (x, rels_xml)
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
fn chart_data(wb: &Workbook, spec: &ChartSpec) -> Vec<(String, Vec<String>, Vec<Option<f64>>, bool)> {
    spec.series
        .iter()
        .map(|s| {
            let name = s.name.clone().or_else(|| s.name_ref.as_ref().and_then(|r| ref_values(wb, r).0.into_iter().next())).unwrap_or_default();
            let (cats, _, cats_num) = s.cat_ref.as_ref().map(|r| ref_values(wb, r)).unwrap_or_default();
            let (_, vals, _) = ref_values(wb, &s.val_ref);
            let num = cats_num && !cats.is_empty();
            (name, cats, vals, num)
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
    // 원본 요소: 지운 것은 빼고, 옮긴 것은 위치를 고친다
    let anchors = top_children(&d);
    let mut out = String::new();
    let mut last = anchors.first().map(|(_, s, _)| *s).unwrap_or_else(|| d.rfind("</").unwrap_or(d.len()));
    let head = d[..last].to_string();
    for (i, (_, s, e)) in anchors.iter().enumerate() {
        out.push_str(&d[last..*s]);
        last = *e;
        if sheet.removed_pictures.contains(&(i as u32)) {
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
        out.push_str(&a);
    }
    let tail = d[last..].to_string();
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
    for (n, p) in sheet.pictures.iter().filter(|p| p.raw.is_none()).enumerate() {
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
            added.push_str(&match p.to {
                Some(to) => format!(r#"<xdr:twoCellAnchor>{}{}{frame}</xdr:twoCellAnchor>"#, marker_xml("from", &p.from), marker_xml("to", &to)),
                None => format!(r#"<xdr:oneCellAnchor>{}<xdr:ext cx="{cx}" cy="{cy}"/>{frame}</xdr:oneCellAnchor>"#, marker_xml("from", &p.from)),
            });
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
        let [w, h] = p.size.unwrap_or([200.0, 150.0]);
        let (cx, cy) = ((w * EMU).round() as i64, (h * EMU).round() as i64);
        let id = next_shape;
        next_shape += 1;
        let pic = format!(
            r#"<xdr:pic><xdr:nvPicPr><xdr:cNvPr id="{id}" name="그림 {id}"/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr><xdr:blipFill><a:blip xmlns:r="{R}" r:embed="{rid}"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill><xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="{cx}" cy="{cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:pic><xdr:clientData/>"#
        );
        added.push_str(&match p.to {
            Some(to) => format!(r#"<xdr:twoCellAnchor editAs="oneCell">{}{}{pic}</xdr:twoCellAnchor>"#, marker_xml("from", &p.from), marker_xml("to", &to)),
            None => format!(r#"<xdr:oneCellAnchor>{}<xdr:ext cx="{cx}" cy="{cy}"/>{pic}</xdr:oneCellAnchor>"#, marker_xml("from", &p.from)),
        });
    }
    d = format!("{head}{out}{added}{tail}");
    // 뿌리에 a: 이름공간이 없으면 더한다 (원본 그림 부분이 다른 접두어를 쓰는 경우)
    if !added.is_empty() && !d.contains("xmlns:a=") {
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

fn new_table_xml(sheet: &Sheet, t: &SheetTable, id: u32) -> String {
    let cols = table_columns(sheet, t);
    let columns: String = cols.iter().enumerate().map(|(i, n)| rebuild_column(&format!(r#"<tableColumn id="{}" name=""/>"#, i + 1), n, &totals_of(sheet, t, i))).collect();
    let header = if t.header { String::new() } else { r#" headerRowCount="0""#.to_string() };
    let totals = if t.totals { r#" totalsRowCount="1""# } else { r#" totalsRowShown="0""# };
    let filter = if t.filter && t.header { format!(r#"<autoFilter ref="{}"/>"#, table_filter_ref(t)) } else { String::new() };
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
                let id = *next_id;
                *next_id += 1;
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
        s0.rows.push(Row { index: 5, height: None, hidden: false, style: None, outline: 0, collapsed: false, cells: vec![Cell { col: 0, value: CellValue::Text("광주".into()), formula: None, array: None, style: 0, sst: None, rich: None }] });
        s0.rows.sort_by_key(|r| r.index);
        s0.rows[0].cells[2].value = CellValue::Text("개수".into());
        s0.rows[0].cells[2].sst = None;
        let tt = &mut s0.tables[0];
        tt.range.r2 = 5;
        tt.style = Some("TableStyleLight9".into());
        tt.columns[2] = "개수".into();
        tt.banded_cols = true;
        s0.rows.push(Row { index: 9, height: None, hidden: false, style: None, outline: 0, collapsed: false, cells: vec![Cell { col: 5, value: CellValue::Text("이름".into()), formula: None, array: None, style: 0, sst: None, rich: None }, Cell { col: 6, value: CellValue::Text("점수".into()), formula: None, array: None, style: 0, sst: None, rich: None }] });
        s0.rows.push(Row { index: 10, height: None, hidden: false, style: None, outline: 0, collapsed: false, cells: vec![Cell { col: 5, value: CellValue::Text("가".into()), formula: None, array: None, style: 0, sst: None, rich: None }, Cell { col: 6, value: CellValue::Number(90.0), formula: None, array: None, style: 0, sst: None, rich: None }] });
        s0.rows.sort_by_key(|r| r.index);
        s0.tables.push(SheetTable { name: "표2".into(), id: 0, range: Range { r1: 9, c1: 5, r2: 10, c2: 6 }, header: true, totals: false, style: Some("TableStyleMedium2".into()), banded_rows: true, banded_cols: false, first_col: false, last_col: false, columns: vec!["이름".into(), "점수".into()], filter: true, raw: None });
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
            series: vec![ChartSeries { name_ref: Some(q("$F$1")), name: None, cat_ref: Some(q("$A$2:$A$13")), val_ref: q("$F$2:$F$13"), color: None }],
            edited: true,
        };
        wb.sheets[0].pictures.push(SheetPicture { image: "chart:new".into(), from: [8.0, 0.0, 1.0, 0.0], to: None, size: Some([480.0, 288.0]), raw: None, moved: false, chart: Some(spec) });
        let pie = ChartSpec { kind: "pie".into(), legend: Some("r".into()), series: vec![ChartSeries { name_ref: None, name: Some("수량".into()), cat_ref: Some(q("$B$2:$B$6")), val_ref: q("$D$2:$D$6"), color: None }], ..Default::default() };
        wb.sheets[0].pictures.push(SheetPicture { image: "chart:new2".into(), from: [8.0, 0.0, 18.0, 0.0], to: None, size: Some([360.0, 240.0]), raw: None, moved: false, chart: Some(pie) });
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
            s0.pictures.push(SheetPicture { image: "new-pic".into(), from: [1.0, 0.0, 20.0, 0.0], to: None, size: Some([120.0, 80.0]), raw: None, moved: false, chart: None });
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
        wb.defined_names.push(DefinedName { name: "_xlnm.Print_Area".into(), value: "매출!$A$1:$F$14".into(), sheet: Some(1) });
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
        s0.rows[1].cells.push(Cell { col: 7, value: CellValue::Number(3.5), formula: Some("D2/2+SUM(1,2)".into()), array: None, style: 0, sst: None, rich: None });
        s0.merges.push(Range { r1: 20, c1: 0, r2: 21, c2: 2 });
        s0.cols.push(ColInfo { min: 9, max: 9, width: Some(30.0), hidden: false, style: None, outline: 0, collapsed: false });
        s0.freeze = Some([1, 0]);
        s0.dirty = true;
        wb.sheets[1].name = "요약 표".into();
        wb.sheets.push(Sheet { name: "새 시트".into(), part: String::new(), sheet_id: 99, rows: vec![Row { index: 0, height: Some(30.0), hidden: false, style: None, outline: 0, collapsed: false, cells: vec![Cell { col: 0, value: CellValue::Text("새 글".into()), formula: None, array: None, style: new_style, sst: None, rich: None }] }], cols: vec![], default_col_width: 8.43, default_row_height: 15.0, merges: vec![], freeze: None, show_grid: false, hidden: false, tab_color: None, zoom: None, pictures: vec![], ops: vec![], dirty: true, ..Default::default() });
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
        let saved = write(&std::fs::read(src).unwrap(), &wb).unwrap();
        let back = xlsx::read_from(Cursor::new(saved.clone())).unwrap();
        assert_eq!(back.sheets.len(), wb.sheets.len());
        std::fs::write(dst, saved).unwrap();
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
        row.cells.insert(0, Cell { col: 0, value: CellValue::Text("omnidoc 고침 <확인> & 완료".into()), formula: None, array: None, style: id, sst: None, rich: None });
        s0.merges.retain(|m| !(m.r1 == 0 && m.c1 == 0));
        if wb.sheets.len() > 1 {
            wb.sheets[1].name = format!("{} 고침", wb.sheets[1].name);
        }
        wb.sheets.push(Sheet { name: "omnidoc 새 시트".into(), part: String::new(), sheet_id: 999, rows: vec![Row { index: 1, height: Some(25.0), hidden: false, style: None, outline: 0, collapsed: false, cells: vec![Cell { col: 1, value: CellValue::Number(1234.5), formula: None, array: None, style: id, sst: None, rich: None }, Cell { col: 2, value: CellValue::Number(2469.0), formula: Some("B2*2".into()), array: None, style: 0, sst: None, rich: None }] }], cols: vec![ColInfo { min: 1, max: 2, width: Some(18.0), hidden: false, style: None, outline: 0, collapsed: false }], default_col_width: 8.43, default_row_height: 15.0, merges: vec![Range { r1: 3, c1: 1, r2: 4, c2: 2 }], freeze: Some([1, 1]), show_grid: true, hidden: false, tab_color: None, zoom: None, pictures: vec![], ops: vec![], dirty: true, ..Default::default() });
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
