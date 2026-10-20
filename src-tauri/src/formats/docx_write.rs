//! 고친 문서를 DOCX로 저장한다.
//!
//! 원본 패키지를 그대로 옮기고, 바뀐 XML 부분만 새로 쓴다.
//! - 고치지 않은 문단 · 표는 원본 XML 그대로, 안쪽(표 칸 · 글상자 · 각주)만 바뀐 것은 그 부분만 바꿔 끼운다.
//! - 고친 문단은 모델에서 새로 쓴다: 문단 · 글자 모양은 원본 서식(w:pPr · w:rPr)을 옮기고,
//!   편집으로 새로 만든 모양은 바탕 모양의 서식에 바뀐 값만 고쳐 쓴다 (스타일 정의는 건드리지 않는다).
//! - 문단 목록은 원본 사이사이의 다른 요소(책갈피 · 내용 컨트롤 테두리 …)를 지키며 다시 엮는다.
//! - 구역 설정(w:sectPr)은 구역 마지막 문단에 다시 붙이고 용지 · 여백을 모델 값으로 고친다.

use super::docx::{part_names, read_entry, read_rels, rels_path, word_format_name, R, REL, W};
use super::hwpx_write::ImageSource;
use crate::model::*;
use roxmltree::Document;
use std::collections::HashMap;
use std::io::{Cursor, Write};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

/// HWPUNIT → twip
fn tw_back(v: i32) -> i32 {
    (v as f32 / 5.0).round() as i32
}

pub fn write(original: &[u8], doc: &FlowDocument, images: ImageSource) -> Result<Vec<u8>, String> {
    let mut zip = ZipArchive::new(Cursor::new(original)).map_err(|_| "원본 DOCX를 열 수 없습니다.".to_string())?;
    let (main, names) = part_names(&mut zip)?;
    let mut parts: Vec<String> = vec![String::new()];
    for name in names.iter().skip(1) {
        parts.push(read_entry(&mut zip, name)?);
    }
    // 새로 쓰는 XML은 w: 접두어를 쓴다. 본문이 다른 접두어를 쓰는 드문 문서는 망가뜨리지 않게 막는다.
    if !parts[1].contains(&format!(r#"xmlns:w="{W}""#)) {
        return Err("이 DOCX는 표준과 다른 방식으로 저장되어 있어 고쳐 저장할 수 없습니다. 다른 이름으로 저장도 같은 형식이라 안 됩니다.".into());
    }
    let mut rels: HashMap<usize, Rels> = HashMap::new();
    for (i, name) in names.iter().enumerate().skip(1) {
        rels.insert(i, Rels::read(&mut zip, name));
    }
    let footnotes_part = names.iter().position(|n| n.ends_with("footnotes.xml"));
    let endnotes_part = names.iter().position(|n| n.ends_with("endnotes.xml"));
    let numbering_name = read_rels(&mut zip, &main).into_values().find(|r| r.kind.ends_with("/numbering")).map(|r| r.target);
    let numbering_xml = numbering_name.as_ref().and_then(|n| read_entry(&mut zip, n).ok());
    let mut ctx = Ctx {
        numbering: NumberingOut::read(numbering_xml.as_deref()),
        next_revision: 900_000,
        parts: &parts,
        names: &names,
        doc,
        rels,
        media: Vec::new(),
        images,
        new_notes: Vec::new(),
        next_note: next_note_id(&parts, footnotes_part, endnotes_part),
        existing_media: zip.file_names().map(String::from).collect(),
        part: 1,
    };

    // 부분마다 바꿔 끼울 범위
    let mut reps: HashMap<usize, Vec<(Src, String)>> = HashMap::new();
    let last = doc.sections.len().saturating_sub(1);
    for (i, section) in doc.sections.iter().enumerate() {
        ctx.part = 1;
        let sect = match section.sect {
            Some(s) => Some(patch_sect(ctx.slice(s)?, &section.page)),
            None => None,
        };
        if let Some(list) = section.list {
            // 마지막 구역의 설정은 본문 끝(w:body 바로 아래)에 있다
            let carry = if i < last { sect.clone() } else { None };
            let xml = ctx.list_xml(list, &section.paragraphs, carry.as_deref())?;
            reps.entry(list.part as usize).or_default().push((list, xml));
        }
        if let (Some(s), Some(xml)) = (section.sect, sect) {
            let inside_list = section.list.is_some_and(|l| s.start >= l.start && s.end <= l.end);
            if !inside_list {
                reps.entry(s.part as usize).or_default().push((s, xml));
            }
        }
        for hf in section.headers.iter().chain(&section.footers) {
            let Some(list) = hf.list else { continue };
            if hf.paragraphs.iter().all(clean_paragraph) {
                continue;
            }
            ctx.part = list.part as usize;
            let xml = ctx.list_xml(list, &hf.paragraphs, None)?;
            let entry = reps.entry(list.part as usize).or_default();
            if !entry.iter().any(|(r, _)| *r == list) {
                entry.push((list, xml));
            }
        }
    }
    // 각주 · 미주 내용 (본문 문단을 쓰면서 모은다)
    let note_reps = ctx.note_lists()?;
    for (src, xml) in note_reps {
        reps.entry(src.part as usize).or_default().push((src, xml));
    }

    // 부분마다 새 XML
    let mut replaced: Vec<(String, String)> = Vec::new();
    for (part, list) in reps {
        let text = &parts[part];
        let xml = splice_all(text, list)?;
        replaced.push((names[part].clone(), xml));
    }
    // 새 각주 · 미주
    if !ctx.new_notes.is_empty() {
        add_new_notes(&mut ctx, &mut replaced, footnotes_part, endnotes_part, &main)?;
    }
    // 새 번호 정의
    if !ctx.numbering.added.is_empty() {
        let (name, xml) = ctx.numbering.write(numbering_name.as_deref(), numbering_xml.as_deref(), &main)?;
        if numbering_name.is_none() {
            let rels = ctx.rels.entry(1).or_insert_with(|| Rels { original: None, existing: vec![], added: vec![] });
            rels.id_for("numbering", "numbering.xml", &name, false);
        }
        replaced.push((name, xml));
    }
    // 관계 · 그림 · 내용 형식
    for (part, r) in &ctx.rels {
        if r.added.is_empty() {
            continue;
        }
        replaced.push((rels_path(&names[*part]), r.xml()));
    }
    let mut content_types = read_entry(&mut zip, "[Content_Types].xml")?;
    let mut types_changed = false;
    for (path, mime, _) in &ctx.media {
        let ext = path.rsplit('.').next().unwrap_or("png");
        let key = format!(r#"Extension="{ext}""#);
        if !content_types.to_ascii_lowercase().contains(&key.to_ascii_lowercase()) {
            let at = content_types.find("</Types>").ok_or("[Content_Types].xml이 이상합니다.")?;
            content_types.insert_str(at, &format!(r#"<Default Extension="{ext}" ContentType="{mime}"/>"#));
            types_changed = true;
        }
    }
    for (name, xml) in &replaced {
        if name.starts_with("word/") && name.ends_with(".xml") && !name.contains("/_rels/") && !content_types.contains(&format!("/{name}\"")) && !ctx.existing_media.iter().any(|n| n == name) {
            let kind = if name.ends_with("footnotes.xml") {
                "footnotes"
            } else if name.ends_with("numbering.xml") {
                "numbering"
            } else {
                "endnotes"
            };
            let at = content_types.find("</Types>").ok_or("[Content_Types].xml이 이상합니다.")?;
            content_types.insert_str(
                at,
                &format!(r#"<Override PartName="/{name}" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.{kind}+xml"/>"#),
            );
            types_changed = true;
            let _ = xml;
        }
    }
    if types_changed {
        replaced.push(("[Content_Types].xml".into(), content_types));
    }

    let mut out = ZipWriter::new(Cursor::new(Vec::new()));
    let mut written: Vec<String> = Vec::new();
    for i in 0..zip.len() {
        let file = zip.by_index_raw(i).map_err(|e| e.to_string())?;
        let name = file.name().to_string();
        if let Some((_, text)) = replaced.iter().find(|(n, _)| *n == name) {
            drop(file);
            let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
            out.start_file(name.clone(), options).map_err(|e| e.to_string())?;
            out.write_all(text.as_bytes()).map_err(|e| e.to_string())?;
        } else {
            out.raw_copy_file(file).map_err(|e| e.to_string())?;
        }
        written.push(name);
    }
    // 원본에 없던 부분 (새 관계 파일 · 새 각주 파일)
    for (name, text) in &replaced {
        if written.contains(name) {
            continue;
        }
        let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        out.start_file(name.clone(), options).map_err(|e| e.to_string())?;
        out.write_all(text.as_bytes()).map_err(|e| e.to_string())?;
    }
    for (path, _, bytes) in &ctx.media {
        let options = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
        out.start_file(path.clone(), options).map_err(|e| e.to_string())?;
        out.write_all(bytes).map_err(|e| e.to_string())?;
    }
    Ok(out.finish().map_err(|e| e.to_string())?.into_inner())
}

/// 한 부분에서 여러 범위를 바꿔 끼운다 (겹치면 안쪽 범위는 버린다: 바깥 범위가 이미 새로 썼다)
fn splice_all(text: &str, mut reps: Vec<(Src, String)>) -> Result<String, String> {
    reps.sort_by_key(|(r, _)| (r.start, std::cmp::Reverse(r.end)));
    let mut out = String::new();
    let mut at = 0usize;
    for (r, xml) in reps {
        if (r.start as usize) < at {
            continue;
        }
        out.push_str(text.get(at..r.start as usize).ok_or("원본 위치가 맞지 않습니다.")?);
        out.push_str(&xml);
        at = r.end as usize;
    }
    out.push_str(&text[at..]);
    Ok(out)
}

/// 쓰지 않은 각주 · 미주 번호
fn next_note_id(parts: &[String], foot: Option<usize>, end: Option<usize>) -> i64 {
    let mut max = 0i64;
    for p in [foot, end].into_iter().flatten() {
        for cap in parts[p].split("w:id=\"").skip(1) {
            if let Some(n) = cap.split('"').next().and_then(|v| v.parse::<i64>().ok()) {
                max = max.max(n);
            }
        }
    }
    max + 1
}

// ───────── 관계 ─────────

struct Rels {
    /// 원본 관계 파일 (없으면 새로 만든다)
    original: Option<String>,
    /// (id, 종류, 대상, 외부인지)
    existing: Vec<(String, String, String)>,
    added: Vec<(String, String, String, bool)>,
}

impl Rels {
    fn read(zip: &mut ZipArchive<Cursor<&[u8]>>, part: &str) -> Rels {
        let original = read_entry(zip, &rels_path(part)).ok();
        let existing = read_rels(zip, part).into_iter().map(|(id, r)| (id, r.kind, r.target)).collect();
        Rels { original, existing, added: Vec::new() }
    }

    /// 대상이 같은 관계가 있으면 그 id, 없으면 새로 만든다 (target은 외부 주소 또는 부분 기준 상대 경로)
    fn id_for(&mut self, kind: &str, target: &str, resolved: &str, external: bool) -> String {
        if let Some((id, _, _)) = self.existing.iter().find(|(_, k, t)| k.ends_with(kind) && (t == resolved || t == target)) {
            return id.clone();
        }
        if let Some((id, _, _, _)) = self.added.iter().find(|(_, _, t, _)| t == target) {
            return id.clone();
        }
        let mut n = self.existing.len() + self.added.len() + 1;
        let id = loop {
            let id = format!("rIdOmni{n}");
            if !self.existing.iter().any(|(i, _, _)| *i == id) {
                break id;
            }
            n += 1;
        };
        self.added.push((id.clone(), format!("http://schemas.openxmlformats.org/officeDocument/2006/relationships/{kind}"), target.to_string(), external));
        id
    }

    fn xml(&self) -> String {
        let items: String = self
            .added
            .iter()
            .map(|(id, kind, target, external)| {
                format!(
                    r#"<Relationship Id="{id}" Type="{kind}" Target="{}"{}/>"#,
                    escape_attr(target),
                    if *external { r#" TargetMode="External""# } else { "" }
                )
            })
            .collect();
        match &self.original {
            Some(x) => match x.rfind("</Relationships>") {
                Some(at) => format!("{}{items}{}", &x[..at], &x[at..]),
                None => x.clone(),
            },
            None => format!(r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="{REL}">{items}</Relationships>"#),
        }
    }
}

// ───────── 쓰기 ─────────

struct Ctx<'a> {
    parts: &'a [String],
    names: &'a [String],
    doc: &'a FlowDocument,
    rels: HashMap<usize, Rels>,
    /// 새로 넣는 그림 (패키지 경로, MIME, 바이트)
    media: Vec<(String, String, Vec<u8>)>,
    images: ImageSource<'a>,
    /// 새로 넣은 각주 · 미주 (번호, 미주인지, 내용 XML)
    new_notes: Vec<(i64, bool, String)>,
    next_note: i64,
    existing_media: Vec<String>,
    /// 지금 쓰는 부분 (관계 · 그림 경로 기준)
    part: usize,
    /// 번호 정의 (편집으로 새로 켠 목록 · 글머리표)
    numbering: NumberingOut,
    /// 새로 쓰는 변경 표시(w:ins) 번호
    next_revision: u64,
}

/// numbering.xml에 더할 번호 정의
struct NumberingOut {
    /// 원본에 있는 numId들
    existing: Vec<String>,
    next_num: u32,
    next_abstract: u32,
    /// (열쇠, numId, w:abstractNum XML, w:num XML)
    added: Vec<(String, String, String, String)>,
}

impl NumberingOut {
    fn read(xml: Option<&str>) -> NumberingOut {
        let mut out = NumberingOut { existing: vec![], next_num: 1, next_abstract: 0, added: vec![] };
        let Some(doc) = xml.and_then(|x| Document::parse(x).ok()) else { return out };
        for n in doc.root_element().children().filter(|n| n.is_element()) {
            let attr = |name: &str| n.attribute((W, name)).and_then(|v| v.parse::<u32>().ok());
            if n.has_tag_name((W, "num")) {
                if let Some(id) = n.attribute((W, "numId")) {
                    out.existing.push(id.to_string());
                }
                out.next_num = out.next_num.max(attr("numId").unwrap_or(0) + 1);
            } else if n.has_tag_name((W, "abstractNum")) {
                out.next_abstract = out.next_abstract.max(attr("abstractNumId").unwrap_or(0) + 1);
            }
        }
        out
    }

    /// 목록 정의의 numId (원본에 있으면 그것, 없으면 정의를 새로 만든다)
    fn for_list(&mut self, id: &str, def: Option<&ListDef>) -> Option<String> {
        if self.existing.iter().any(|e| e == id) {
            return Some(id.to_string());
        }
        let key = format!("list:{id}");
        if let Some((_, num, _, _)) = self.added.iter().find(|(k, ..)| *k == key) {
            return Some(num.clone());
        }
        Some(self.add(key, def?, id.starts_with("omnidoc:")))
    }

    /// 글머리표 글자의 numId (같은 글자는 한 정의를 같이 쓴다)
    fn for_bullet(&mut self, ch: &str) -> String {
        let key = format!("bullet:{ch}");
        if let Some((_, num, _, _)) = self.added.iter().find(|(k, ..)| *k == key) {
            return num.clone();
        }
        let level = |_i: usize| ListLevel { text: ch.to_string(), format: None, start: 1, restart: None, legal: false, suffix: "\u{2003}".into() };
        let def = ListDef { levels: (0..9).map(level).collect() };
        self.add(key, &def, true)
    }

    /// tab_default: 편집으로 만든 목록은 번호 뒤를 탭으로 (한글처럼 내어쓰기 자리까지 띄운다)
    fn add(&mut self, key: String, def: &ListDef, tab_default: bool) -> String {
        let (num, abs) = (self.next_num, self.next_abstract);
        self.next_num += 1;
        self.next_abstract += 1;
        let mut levels = String::new();
        for (i, l) in def.levels.iter().enumerate().take(9) {
            let suff = match l.suffix.as_str() {
                " " => r#"<w:suff w:val="space"/>"#,
                "" if !tab_default => r#"<w:suff w:val="nothing"/>"#,
                _ => "",
            };
            let restart = l.restart.map(|r| format!(r#"<w:lvlRestart w:val="{r}"/>"#)).unwrap_or_default();
            let legal = if l.legal { "<w:isLgl/>" } else { "" };
            let fmt = if l.format.is_none() && !l.text.contains('%') && !l.text.is_empty() { "bullet" } else if l.format.is_none() { "none" } else { word_format_name(l.format) };
            levels.push_str(&format!(
                r#"<w:lvl w:ilvl="{i}"><w:start w:val="{}"/><w:numFmt w:val="{fmt}"/>{restart}{legal}{suff}<w:lvlText w:val="{}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="{}" w:hanging="300"/></w:pPr></w:lvl>"#,
                l.start,
                escape_attr(&l.text),
                300 * (i + 1)
            ));
        }
        let abs_xml = format!(r#"<w:abstractNum w:abstractNumId="{abs}"><w:multiLevelType w:val="hybridMultilevel"/>{levels}</w:abstractNum>"#);
        let num_xml = format!(r#"<w:num w:numId="{num}"><w:abstractNumId w:val="{abs}"/></w:num>"#);
        self.added.push((key, num.to_string(), abs_xml, num_xml));
        num.to_string()
    }

    /// 고친 numbering.xml (원본이 없으면 새로) → (부분 이름, XML)
    fn write(&self, name: Option<&str>, original: Option<&str>, main: &str) -> Result<(String, String), String> {
        let abstracts: String = self.added.iter().map(|(_, _, a, _)| a.as_str()).collect();
        let nums: String = self.added.iter().map(|(_, _, _, n)| n.as_str()).collect();
        match (name, original) {
            (Some(name), Some(x)) => {
                // 스키마 순서: abstractNum들 다음에 num들
                let close = x.rfind("</w:numbering>").ok_or("numbering.xml이 이상합니다.")?;
                let first_num = x.find("<w:num ").or_else(|| x.find("<w:num>")).filter(|&at| at < close).unwrap_or(close);
                let xml = format!("{}{abstracts}{}{nums}{}", &x[..first_num], &x[first_num..close], &x[close..]);
                Ok((name.to_string(), xml))
            }
            _ => {
                let dir = main.rsplit_once('/').map(|(d, _)| d).unwrap_or("word");
                let xml = format!(r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:numbering xmlns:w="{W}">{abstracts}{nums}</w:numbering>"#);
                Ok((format!("{dir}/numbering.xml"), xml))
            }
        }
    }
}

/// 문단 안에 넣으면 w:r로 감싸야 하는 글자 묶음 안쪽 요소들
const RUN_CHILDREN: &[&str] = &[
    "w:t", "w:tab", "w:br", "w:cr", "w:fldChar", "w:instrText", "w:delText", "w:drawing", "w:pict", "w:object", "w:footnoteReference",
    "w:endnoteReference", "w:footnoteRef", "w:endnoteRef", "w:sym", "w:noBreakHyphen", "w:softHyphen", "w:ptab", "w:separator",
    "w:continuationSeparator", "w:annotationRef", "w:commentReference", "w:lastRenderedPageBreak", "mc:AlternateContent", "w:ruby",
];

fn tag_of(xml: &str) -> &str {
    let s = xml.trim_start().trim_start_matches('<');
    let end = s.find(|c: char| c.is_whitespace() || c == '>' || c == '/').unwrap_or(s.len());
    &s[..end]
}

impl Ctx<'_> {
    fn slice(&self, src: Src) -> Result<&str, String> {
        self.parts
            .get(src.part as usize)
            .and_then(|t| t.get(src.start as usize..src.end as usize))
            .ok_or_else(|| "원본 위치가 맞지 않습니다.".to_string())
    }

    /// 범위 안쪽 몇 곳을 바꿔 끼운 원본 조각
    fn splice(&self, src: Src, reps: Vec<(Src, String)>) -> Result<String, String> {
        let text = self.slice(src)?;
        let shifted: Vec<(Src, String)> = reps
            .into_iter()
            .filter(|(r, _)| r.part == src.part && r.start >= src.start && r.end <= src.end)
            .map(|(r, x)| (Src { part: 0, start: r.start - src.start, end: r.end - src.start }, x))
            .collect();
        splice_all(text, shifted)
    }

    /// 고친 각주 · 미주 내용 목록 (본문에서 고친 각주를 찾아)
    fn note_lists(&mut self) -> Result<Vec<(Src, String)>, String> {
        let mut out: Vec<(Src, String)> = Vec::new();
        let mut notes: Vec<(Src, Vec<Paragraph>)> = Vec::new();
        fn collect(ps: &[Paragraph], out: &mut Vec<(Src, Vec<Paragraph>)>) {
            for p in ps {
                for i in &p.inlines {
                    match i {
                        Inline::Note { list: Some(list), paragraphs, .. } => {
                            if !paragraphs.iter().all(clean_paragraph) && !out.iter().any(|(r, _)| r == list) {
                                out.push((*list, paragraphs.iter().map(clone_paragraph).collect()));
                            }
                            collect(paragraphs, out);
                        }
                        Inline::Table(t) => t.rows.iter().flatten().for_each(|c| collect(&c.paragraphs, out)),
                        Inline::Shape(s) => {
                            if let Some(t) = &s.text {
                                collect(&t.paragraphs, out);
                            }
                        }
                        _ => {}
                    }
                }
            }
        }
        for s in &self.doc.sections {
            collect(&s.paragraphs, &mut notes);
        }
        for (list, paragraphs) in notes {
            self.part = list.part as usize;
            out.push((list, self.list_xml(list, &paragraphs, None)?));
        }
        Ok(out)
    }

    // ───── 문단 목록 ─────

    /// 문단 목록 원본(list)을 고친 문단들로 다시 엮는다. 원본 문단 사이의 다른 요소는 지키고,
    /// 지운 문단 · 표는 뺀다. carry: 이 목록 마지막 문단에 붙일 구역 설정.
    fn list_xml(&mut self, list: Src, paragraphs: &[Paragraph], carry: Option<&str>) -> Result<String, String> {
        let text = self.parts[list.part as usize].clone();
        let mut out = String::new();
        let mut at = list.start as usize;
        let n = paragraphs.len();
        for (i, p) in paragraphs.iter().enumerate() {
            let is_last = i + 1 == n;
            let mut xml = self.block_xml(p)?;
            // 구역 설정은 구역 마지막 문단에만
            if !is_last || carry.is_some() {
                xml = strip_sect(&xml);
            }
            if let (true, Some(sect)) = (is_last, carry) {
                xml = add_sect(&xml, sect);
            }
            // 원본 순서대로 놓인 문단이면 그 앞의 원본 사이 글(책갈피 등)을 지키고, 그 사이 지운 블록은 뺀다
            match p.src.filter(|s| s.part == list.part && s.part & 0x8000_0000 == 0) {
                Some(s) if s.start as usize >= at && s.end <= list.end => {
                    out.push_str(&remove_blocks(&text[at..s.start as usize]));
                    at = s.end as usize;
                }
                _ => {}
            }
            out.push_str(&xml);
        }
        out.push_str(&remove_blocks(&text[at.min(list.end as usize)..list.end as usize]));
        Ok(out)
    }

    /// 문단 하나(본문 표만 든 문단이면 그 표)
    fn block_xml(&mut self, p: &Paragraph) -> Result<String, String> {
        let table_only = p.inlines.iter().filter(|i| !matches!(i, Inline::Hidden { .. })).count() == 1 && p.inlines.iter().any(|i| matches!(i, Inline::Table(_)));
        if let (Some(src), true) = (p.src, table_only) {
            if self.slice(src)?.trim_start().starts_with("<w:tbl") {
                let t = p.inlines.iter().find_map(|i| if let Inline::Table(t) = i { Some(t) } else { None }).expect("표");
                return self.table_xml(t);
            }
        }
        if let Some(src) = p.src {
            if clean_paragraph(p) {
                return Ok(self.slice(src)?.to_string());
            }
            if !p.dirty && self.slice(src)?.trim_start().starts_with("<w:p") {
                // 문단은 그대로 두고 안쪽(표 칸 · 글상자 · 각주)만 바꿔 끼운다
                let mut reps = Vec::new();
                for inline in &p.inlines {
                    if let Some(r) = inline_src(inline).filter(|_| !clean_inline(inline)) {
                        if let Some(x) = self.inner_object_xml(inline)? {
                            reps.push((r, x));
                        }
                    }
                }
                return self.splice(src, reps);
            }
        }
        self.regenerate(p)
    }

    /// 원본이 있는 개체에서 안쪽 문단 목록만 바꿔 끼운 XML (바꿀 것이 없으면 None)
    fn inner_object_xml(&mut self, inline: &Inline) -> Result<Option<String>, String> {
        match inline {
            Inline::Table(t) => Ok(Some(self.table_xml(t)?)),
            Inline::Shape(s) => {
                let Some(src) = s.src else { return Ok(None) };
                let mut reps = Vec::new();
                self.shape_reps(s, &mut reps)?;
                Ok(Some(self.splice(src, reps)?))
            }
            // 각주 내용은 각주 부분에서 바꾼다
            _ => Ok(None),
        }
    }

    fn shape_reps(&mut self, s: &Shape, reps: &mut Vec<(Src, String)>) -> Result<(), String> {
        if let Some(t) = &s.text {
            if let (Some(list), false) = (t.list, t.paragraphs.iter().all(clean_paragraph)) {
                reps.push((list, self.list_xml(list, &t.paragraphs, None)?));
            }
        }
        if let ShapeKind::Group { children } = &s.kind {
            for c in children {
                self.shape_reps(c, reps)?;
            }
        }
        Ok(())
    }

    // ───── 표 ─────

    fn table_xml(&mut self, t: &Table) -> Result<String, String> {
        if let (Some(src), false) = (t.src, t.dirty) {
            // 구조는 그대로: 고친 칸 내용만 바꿔 끼운다
            let mut reps = Vec::new();
            for cell in t.rows.iter().flatten() {
                if let (Some(list), false) = (cell.list, !cell.dirty && cell.paragraphs.iter().all(clean_paragraph)) {
                    reps.push((list, self.list_xml(list, &cell.paragraphs, None)?));
                } else if cell.list.is_none() && !cell.paragraphs.iter().all(clean_paragraph) {
                    return self.new_table_xml(t);
                }
            }
            return self.splice(src, reps);
        }
        self.new_table_xml(t)
    }

    /// 표를 모델에서 통째로 쓴다 (줄 · 칸을 넣고 지우거나 합친 표, 새 표). 원본 표 속성은 이어받는다.
    fn new_table_xml(&mut self, t: &Table) -> Result<String, String> {
        let ncols = t.col_widths.len().max(1);
        let tblpr = match t.src {
            Some(src) => {
                let text = self.slice(src)?.to_string();
                cut_element(&text, "w:tblPr").unwrap_or_default()
            }
            None => String::new(),
        };
        let tblpr = if tblpr.is_empty() {
            format!(r#"<w:tblPr><w:tblW w:w="{}" w:type="dxa"/><w:tblLayout w:type="fixed"/><w:tblLook w:val="0000"/></w:tblPr>"#, tw_back(t.width))
        } else {
            tblpr
        };
        let grid: String = t.col_widths.iter().map(|w| format!(r#"<w:gridCol w:w="{}"/>"#, tw_back(*w))).collect();
        // 행마다 칸 자리 (세로 병합으로 덮인 칸은 vMerge continue로 채운다)
        let nrows = t.rows.len();
        let mut covered: Vec<Vec<Option<(usize, usize)>>> = vec![vec![None; ncols]; nrows];
        let mut placed: Vec<Vec<(usize, &Cell)>> = vec![Vec::new(); nrows];
        for (r, row) in t.rows.iter().enumerate() {
            let mut c = 0;
            for cell in row {
                while c < ncols && covered[r][c].is_some() {
                    c += 1;
                }
                placed[r].push((c, cell));
                for rr in r..(r + cell.row_span.max(1) as usize).min(nrows) {
                    for cc in c..(c + cell.col_span.max(1) as usize).min(ncols) {
                        covered[rr][cc] = Some((r, c));
                    }
                }
                c += cell.col_span.max(1) as usize;
            }
        }
        let mut rows_xml = String::new();
        for r in 0..nrows {
            let h = t.rows[r].iter().filter(|c| c.row_span <= 1).map(|c| c.height).max().unwrap_or(0);
            // 원본 행 속성(높이 규칙 · 나누지 않기 등)은 이어받고, 머리 행 반복만 모델 값으로
            let original = match t.rows[r].iter().find_map(|c| c.row_props) {
                Some(src) => split_element(self.slice(src)?, "w:trPr").map(|(_, inner, _)| inner.to_string()),
                None => None,
            };
            let mut trpr = match original {
                Some(inner) => strip_children_xml(&format!("<w:trPr>{inner}</w:trPr>"), &["w:tblHeader"]).trim_start_matches("<w:trPr>").trim_end_matches("</w:trPr>").to_string(),
                None if h > 0 => format!(r#"<w:trHeight w:val="{}"/>"#, tw_back(h)),
                None => String::new(),
            };
            if r < t.repeat_rows {
                trpr.push_str("<w:tblHeader/>");
            }
            let trpr = if trpr.is_empty() { trpr } else { reorder(&format!("<w:trPr>{trpr}</w:trPr>"), "w:trPr", TRPR_ORDER).trim_start_matches("<w:trPr>").trim_end_matches("</w:trPr>").to_string() };
            let mut cells = String::new();
            let mut c = 0;
            while c < ncols {
                match covered[r][c] {
                    Some((sr, sc)) if sr == r && sc == c => {
                        let cell = placed[r].iter().find(|(col, _)| *col == c).map(|(_, cell)| *cell).expect("칸");
                        let span = cell.col_span.max(1) as usize;
                        cells.push_str(&self.cell_xml(cell, span, if cell.row_span > 1 { Some("restart") } else { None })?);
                        c += span;
                    }
                    Some((sr, sc)) => {
                        // 위 칸이 세로로 덮은 자리
                        let origin = placed[sr].iter().find(|(col, _)| *col == sc).map(|(_, cell)| *cell).expect("칸");
                        let span = origin.col_span.max(1) as usize;
                        let mut blank = clone_cell(origin);
                        blank.paragraphs = vec![Paragraph::new(0, 0, false, vec![])];
                        blank.list = None;
                        cells.push_str(&self.cell_xml(&blank, span, Some("continue"))?);
                        c += span;
                    }
                    None => {
                        cells.push_str(r#"<w:tc><w:tcPr><w:tcW w:w="0" w:type="auto"/></w:tcPr><w:p/></w:tc>"#);
                        c += 1;
                    }
                }
            }
            rows_xml.push_str(&format!("<w:tr>{}{cells}</w:tr>", if trpr.is_empty() { String::new() } else { format!("<w:trPr>{trpr}</w:trPr>") }));
        }
        Ok(format!("<w:tbl>{tblpr}<w:tblGrid>{grid}</w:tblGrid>{rows_xml}</w:tbl>"))
    }

    fn cell_xml(&mut self, cell: &Cell, span: usize, vmerge: Option<&str>) -> Result<String, String> {
        let pr = match cell.props {
            // 원본 칸 속성(음영 · 테두리 · 글자 방향 …)은 그대로, 너비 · 병합만 새로
            Some(src) => {
                let mut xml = strip_children_xml(self.slice(src)?, &["w:tcW", "w:gridSpan", "w:hMerge", "w:vMerge"]);
                if !xml.contains("</w:tcPr>") {
                    xml = "<w:tcPr></w:tcPr>".into();
                }
                let mut add = format!(r#"<w:tcW w:w="{}" w:type="dxa"/>"#, tw_back(cell.width));
                if span > 1 {
                    add.push_str(&format!(r#"<w:gridSpan w:val="{span}"/>"#));
                }
                if let Some(v) = vmerge {
                    add.push_str(&format!(r#"<w:vMerge w:val="{v}"/>"#));
                }
                let xml = insert_in(&xml, "w:tcPr", &add);
                let xml = reorder(&xml, "w:tcPr", TCPR_ORDER);
                xml.trim_start_matches("<w:tcPr>").trim_end_matches("</w:tcPr>").to_string()
            }
            None => self.new_cell_props(cell, span, vmerge),
        };
        let mut body = String::new();
        for p in &cell.paragraphs {
            body.push_str(&strip_sect(&self.block_xml(p)?));
        }
        // 칸은 문단으로 끝나야 한다
        if !body.trim_end().ends_with("</w:p>") && !body.trim_end().ends_with("<w:p/>") {
            body.push_str("<w:p/>");
        }
        Ok(format!("<w:tc><w:tcPr>{pr}</w:tcPr>{body}</w:tc>"))
    }

    /// 원본 속성이 없는 칸(새 표)의 w:tcPr 안쪽
    fn new_cell_props(&self, cell: &Cell, span: usize, vmerge: Option<&str>) -> String {
        let mut pr = format!(r#"<w:tcW w:w="{}" w:type="dxa"/>"#, tw_back(cell.width));
        if span > 1 {
            pr.push_str(&format!(r#"<w:gridSpan w:val="{span}"/>"#));
        }
        if let Some(v) = vmerge {
            pr.push_str(&format!(r#"<w:vMerge w:val="{v}"/>"#));
        }
        if let Some(f) = cell.border_fill.and_then(|id| self.doc.border_fills.get(&id)) {
            let side = |name: &str, b: &Option<Border>| match b {
                Some(b) => format!(r#"<w:{name} w:val="{}" w:sz="{}" w:space="0" w:color="{}"/>"#, border_kind(b), border_size(b), b.color.trim_start_matches('#')),
                None => format!(r#"<w:{name} w:val="nil"/>"#),
            };
            let mut borders = format!("{}{}{}{}", side("top", &f.top), side("left", &f.left), side("bottom", &f.bottom), side("right", &f.right));
            if let Some(b) = &f.back_slash {
                borders.push_str(&side("tl2br", &Some(b.clone())));
            }
            if let Some(b) = &f.slash {
                borders.push_str(&side("tr2bl", &Some(b.clone())));
            }
            pr.push_str(&format!("<w:tcBorders>{borders}</w:tcBorders>"));
            if let Some(bg) = &f.background {
                pr.push_str(&format!(r#"<w:shd w:val="clear" w:color="auto" w:fill="{}"/>"#, bg.trim_start_matches('#')));
            }
        }
        let [t, r, b, l] = cell.padding;
        pr.push_str(&format!(
            r#"<w:tcMar><w:top w:w="{}" w:type="dxa"/><w:left w:w="{}" w:type="dxa"/><w:bottom w:w="{}" w:type="dxa"/><w:right w:w="{}" w:type="dxa"/></w:tcMar>"#,
            tw_back(t),
            tw_back(l),
            tw_back(b),
            tw_back(r)
        ));
        let va = match cell.v_align {
            VAlign::Middle => "center",
            VAlign::Bottom => "bottom",
            VAlign::Top => "top",
        };
        pr.push_str(&format!(r#"<w:vAlign w:val="{va}"/>"#));
        pr
    }

    // ───── 문단 새로 쓰기 ─────

    fn regenerate(&mut self, p: &Paragraph) -> Result<String, String> {
        // 표가 든 문단: 표 앞 · 뒤 글을 각각 문단으로, 표는 w:tbl로
        if let Some(k) = p.inlines.iter().position(|i| matches!(i, Inline::Table(_))) {
            let mut out = String::new();
            let before = &p.inlines[..k];
            let after = &p.inlines[k + 1..];
            if before.iter().any(|i| !matches!(i, Inline::Hidden { .. })) || (k == 0 && false) {
                out.push_str(&self.paragraph_with(p, before)?);
            } else {
                // 책갈피 같은 것만 있으면 표 앞에 그대로 (문단 밖에 둘 수 있는 것만)
                for i in before {
                    if let Inline::Hidden { src, .. } = i {
                        let x = self.slice(*src)?;
                        if !RUN_CHILDREN.contains(&tag_of(x)) && !tag_of(x).ends_with(":r") {
                            out.push_str(x);
                        }
                    }
                }
            }
            if let Inline::Table(t) = &p.inlines[k] {
                out.push_str(&self.table_xml(t)?);
            }
            if !after.is_empty() {
                let rest = Paragraph { inlines: after.to_vec(), src: None, ..clone_paragraph_head(p) };
                out.push_str(&self.regenerate(&rest)?);
            }
            return Ok(out);
        }
        self.paragraph_with(p, &p.inlines)
    }

    fn paragraph_with(&mut self, p: &Paragraph, inlines: &[Inline]) -> Result<String, String> {
        let mut ppr = self.ppr_xml(p.style)?;
        // 문단 표시 글자 모양 (숨김 표시도 그대로 둔다)
        let mark = self.rpr_with(p.char_style, None, false)?;
        if !mark.is_empty() {
            ppr = insert_in(&ppr, "w:pPr", &mark);
        }
        // 쪽 나누기: 문단 모양에 있거나 문단 안 쪽 나누기 글자(w:br page)로 이미 나뉘면 더하지 않는다.
        // (앞 문단 끝의 쪽 나누기로 이미 새 쪽이면 "앞에서 쪽 나누기"는 아무 일도 하지 않는다)
        if p.page_break && !self.doc.para_styles.get(&p.style).is_some_and(|s| s.page_break_before) && !self.has_page_br(inlines)? {
            ppr = insert_in(&ppr, "w:pPr", "<w:pageBreakBefore/>");
        }
        let mut body = String::new();
        let mut field_style: Option<u32> = None;
        for inline in inlines {
            match inline {
                Inline::Text { style, text, link, mark } => {
                    field_style = Some(*style);
                    let rpr = self.rpr_xml(*style, mark.as_deref())?;
                    let run = self.tracked(*style, format!(r#"<w:r>{rpr}<w:t xml:space="preserve">{}</w:t></w:r>"#, escape(text)));
                    match link {
                        Some(url) => {
                            let part = self.part;
                            let rels = self.rels.entry(part).or_insert_with(|| Rels { original: None, existing: vec![], added: vec![] });
                            let id = rels.id_for("hyperlink", url, url, true);
                            body.push_str(&format!(r#"<w:hyperlink r:id="{id}" xmlns:r="{R}">{run}</w:hyperlink>"#));
                        }
                        None => body.push_str(&run),
                    }
                }
                Inline::Tab { style } => {
                    let rpr = self.rpr_xml(*style, None)?;
                    let run = self.tracked(*style, format!("<w:r>{rpr}<w:tab/></w:r>"));
                    body.push_str(&run);
                }
                Inline::LineBreak => body.push_str("<w:r><w:br/></w:r>"),
                Inline::Hidden { src, .. } => {
                    let x = self.slice(*src)?;
                    if RUN_CHILDREN.contains(&tag_of(x)) {
                        let rpr = match field_style {
                            Some(s) => self.rpr_xml(s, None)?,
                            None => String::new(),
                        };
                        body.push_str(&format!("<w:r>{rpr}{x}</w:r>"));
                    } else {
                        body.push_str(x);
                    }
                }
                Inline::Note { src: Some(src), style, .. } | Inline::AutoNumber { src: Some(src), style, .. } => {
                    let rpr = self.rpr_xml(*style, None)?;
                    let x = self.slice(*src)?;
                    body.push_str(&format!("<w:r>{rpr}{x}</w:r>"));
                }
                Inline::Note { src: None, style, endnote, paragraphs, .. } => {
                    let id = self.next_note;
                    self.next_note += 1;
                    let mut content = String::new();
                    for (k, q) in paragraphs.iter().enumerate() {
                        let mut x = self.block_xml(q)?;
                        if k == 0 && !x.contains("w:footnoteRef") && !x.contains("w:endnoteRef") {
                            let r#ref = if *endnote { "<w:endnoteRef/>" } else { "<w:footnoteRef/>" };
                            x = insert_first_run(&x, &format!(r#"<w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr>{}</w:r>"#, r#ref));
                        }
                        content.push_str(&x);
                    }
                    self.new_notes.push((id, *endnote, content));
                    let rpr = insert_in(&self.rpr_xml(*style, None)?, "w:rPr", r#"<w:vertAlign w:val="superscript"/>"#);
                    let tag = if *endnote { "w:endnoteReference" } else { "w:footnoteReference" };
                    body.push_str(&format!(r#"<w:r>{rpr}<{tag} w:id="{id}"/></w:r>"#));
                }
                Inline::AutoNumber { src: None, .. } => {
                    // 쪽 번호 필드 결과 자리: 필드 요소들은 숨김 조각으로 따로 옮긴다
                }
                Inline::Equation(e) => {
                    if let Some(src) = e.src {
                        body.push_str(self.slice(src)?);
                    }
                }
                Inline::Shape(s) => match s.src {
                    Some(src) => {
                        let mut reps = Vec::new();
                        self.shape_reps(s, &mut reps)?;
                        let x = self.splice(src, reps)?;
                        if RUN_CHILDREN.contains(&tag_of(&x)) {
                            body.push_str(&format!("<w:r>{x}</w:r>"));
                        } else {
                            body.push_str(&x);
                        }
                    }
                    None => {
                        if let ShapeKind::Picture { image, .. } = &s.kind {
                            if let Some(x) = self.new_picture(image, s)? {
                                body.push_str(&x);
                            }
                        }
                    }
                },
                Inline::Table(t) => body.push_str(&self.table_xml(t)?),
            }
        }
        Ok(format!("<w:p>{ppr}{body}</w:p>"))
    }

    /// 숨김 조각에 쪽 나누기 글자(w:br w:type="page")가 있나
    fn has_page_br(&self, inlines: &[Inline]) -> Result<bool, String> {
        for i in inlines {
            if let Inline::Hidden { src, .. } = i {
                let x = self.slice(*src)?;
                if tag_of(x) == "w:br" && x.contains(r#"w:type="page""#) {
                    return Ok(true);
                }
            }
        }
        Ok(false)
    }

    /// 변경 내용 추적으로 넣은 글이면 w:ins로 감싼다 (고친 문단을 새로 써도 넣은 표시가 남게)
    fn tracked(&mut self, style: u32, run: String) -> String {
        let Some(r) = self.doc.char_styles.get(&style).and_then(|s| s.revision.as_ref()) else { return run };
        self.next_revision += 1;
        let date = r.date.as_deref().map(|d| format!(r#" w:date="{}""#, escape_attr(d))).unwrap_or_default();
        format!(r#"<w:ins w:id="{}" w:author="{}"{date}>{run}</w:ins>"#, self.next_revision, escape_attr(&r.author))
    }

    /// 문단 모양 → w:pPr (원본 서식을 옮기거나, 새 모양이면 바탕 서식에 바뀐 값만)
    fn ppr_xml(&mut self, id: u32) -> Result<String, String> {
        let Some(style) = self.doc.para_styles.get(&id) else { return Ok(String::new()) };
        if let Some(src) = style.src {
            return Ok(strip_children_xml(self.slice(src)?, &["w:sectPr", "w:rPr"]));
        }
        let Some(base_id) = style.base else { return Ok(String::new()) };
        let base = self.doc.para_styles.get(&base_id);
        let base_xml = match base.and_then(|b| b.src) {
            Some(src) => strip_children_xml(self.slice(src)?, &["w:sectPr", "w:rPr"]),
            None => "<w:pPr></w:pPr>".to_string(),
        };
        let mut xml = patch_ppr(&base_xml, base, style);
        // 번호 · 글머리표를 켜거나 끄거나 바꿨으면 w:numPr를 고친다
        if base.is_none_or(|b| b.list != style.list || b.bullet != style.bullet) {
            let num = match (&style.list, &style.bullet) {
                (Some(r), _) => self.numbering.for_list(&r.id, self.doc.lists.get(&r.id)).map(|n| (n, r.level)),
                (None, Some(ch)) => Some((self.numbering.for_bullet(ch), 0)),
                // numId 0: 스타일에 번호가 있어도 이 문단은 번호 없음
                (None, None) => Some(("0".to_string(), 0)),
            };
            if let Some((num, level)) = num {
                xml = remove_element(&xml, "w:numPr");
                xml = insert_in(&xml, "w:pPr", &format!(r#"<w:numPr><w:ilvl w:val="{level}"/><w:numId w:val="{num}"/></w:numPr>"#));
                // 들여쓰기는 번호 정의를 따르지 않고 화면 값 그대로
                xml = remove_element(&xml, "w:ind");
                xml = insert_in(&xml, "w:pPr", &ind_xml(style));
                xml = order_ppr(&xml);
            }
        }
        Ok(xml)
    }

    /// 글자 모양 → w:rPr. mark: 형광펜 색
    fn rpr_xml(&self, id: u32, mark: Option<&str>) -> Result<String, String> {
        self.rpr_with(id, mark, true)
    }

    /// visible: 글자 묶음용이면 숨김 서식을 뺀다 (글자 모양은 보이는 글에서만 나온다.
    /// 숨긴 문단 표시의 모양을 빈 문단에 친 글이 물려받아도 글이 숨지 않게)
    fn rpr_with(&self, id: u32, mark: Option<&str>, visible: bool) -> Result<String, String> {
        let Some(style) = self.doc.char_styles.get(&id) else { return Ok(String::new()) };
        let mut xml = if let Some(src) = style.src {
            self.slice(src)?.to_string()
        } else if let Some(base_id) = style.base {
            let base = self.doc.char_styles.get(&base_id);
            let base_xml = match base.and_then(|b| b.src) {
                Some(src) => self.slice(src)?.to_string(),
                None => "<w:rPr></w:rPr>".to_string(),
            };
            patch_rpr(&base_xml, base, style)
        } else {
            String::new()
        };
        if visible {
            for hidden in ["w:vanish", "w:specVanish", "w:webHidden"] {
                xml = remove_element(&xml, hidden);
            }
        }
        // 형광펜은 글자 조각 값을 따른다
        xml = remove_element(&xml, "w:highlight");
        if let Some(color) = mark {
            let el = match highlight_name(color) {
                Some(name) => format!(r#"<w:highlight w:val="{name}"/>"#),
                None => format!(r#"<w:shd w:val="clear" w:color="auto" w:fill="{}"/>"#, color.trim_start_matches('#')),
            };
            xml = if xml.is_empty() { format!("<w:rPr>{el}</w:rPr>") } else { insert_in(&xml, "w:rPr", &el) };
        }
        Ok(xml)
    }

    /// 새로 넣은 그림: 패키지에 넣고 글자처럼 놓는 w:drawing
    fn new_picture(&mut self, image: &str, s: &Shape) -> Result<Option<String>, String> {
        let Some((mime, bytes)) = self.doc.images.get(image).and_then(|v| (self.images)(v)) else { return Ok(None) };
        let ext = match mime.as_str() {
            "image/jpeg" => "jpeg",
            "image/gif" => "gif",
            "image/bmp" => "bmp",
            _ => "png",
        };
        let mut n = self.media.len() + 1;
        let path = loop {
            let p = format!("word/media/omnidoc{n}.{ext}");
            if !self.existing_media.contains(&p) {
                break p;
            }
            n += 1;
        };
        let part = self.part;
        let base_dir = self.names[part].rsplit_once('/').map(|(d, _)| d.to_string()).unwrap_or_default();
        let target = path.strip_prefix(&format!("{base_dir}/")).unwrap_or(&path).to_string();
        let rels = self.rels.entry(part).or_insert_with(|| Rels { original: None, existing: vec![], added: vec![] });
        let id = rels.id_for("image", &target, &path, false);
        self.media.push((path, mime, bytes));
        let (cx, cy) = (s.width as i64 * 127, s.height as i64 * 127);
        let pid = 9000 + n;
        Ok(Some(format!(
            r#"<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><wp:extent cx="{cx}" cy="{cy}"/><wp:docPr id="{pid}" name="그림 {pid}"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="{pid}" name="그림 {pid}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="{id}" xmlns:r="{R}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="{cx}" cy="{cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>"#
        )))
    }
}

/// 새 각주 · 미주를 각주 부분 끝에 붙인다 (각주 부분이 없으면 만든다)
fn add_new_notes(ctx: &mut Ctx, replaced: &mut Vec<(String, String)>, foot: Option<usize>, end: Option<usize>, main: &str) -> Result<(), String> {
    for endnote in [false, true] {
        let items: Vec<&(i64, bool, String)> = ctx.new_notes.iter().filter(|n| n.1 == endnote).collect();
        if items.is_empty() {
            continue;
        }
        let (tag, file, rel_kind) = if endnote { ("w:endnote", "endnotes.xml", "endnotes") } else { ("w:footnote", "footnotes.xml", "footnotes") };
        let xml_items: String = items.iter().map(|(id, _, content)| format!(r#"<{tag} w:id="{id}">{content}</{tag}>"#)).collect();
        let existing = if endnote { end } else { foot };
        match existing {
            Some(part) => {
                let name = ctx.names[part].clone();
                let current = replaced.iter().find(|(n, _)| *n == name).map(|(_, x)| x.clone()).unwrap_or_else(|| ctx.parts[part].clone());
                let close = format!("</{tag}s>");
                let at = current.rfind(&close).ok_or("각주 부분이 이상합니다.")?;
                let xml = format!("{}{xml_items}{}", &current[..at], &current[at..]);
                replaced.retain(|(n, _)| *n != name);
                replaced.push((name, xml));
            }
            None => {
                let dir = main.rsplit_once('/').map(|(d, _)| d).unwrap_or("word");
                let name = format!("{dir}/{file}");
                let sep = r#"<w:p><w:r><w:separator/></w:r></w:p>"#;
                let cont = r#"<w:p><w:r><w:continuationSeparator/></w:r></w:p>"#;
                let xml = format!(
                    r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><{tag}s xmlns:w="{W}" xmlns:r="{R}"><{tag} w:type="separator" w:id="-1">{sep}</{tag}><{tag} w:type="continuationSeparator" w:id="0">{cont}</{tag}>{xml_items}</{tag}s>"#
                );
                replaced.push((name.clone(), xml));
                let rels = ctx.rels.entry(1).or_insert_with(|| Rels { original: None, existing: vec![], added: vec![] });
                rels.id_for(rel_kind, file, &name, false);
            }
        }
    }
    Ok(())
}

// ───────── 모양 고쳐 쓰기 ─────────

fn patch_rpr(base_xml: &str, base: Option<&CharStyle>, s: &CharStyle) -> String {
    let mut xml = if base_xml.trim().is_empty() { "<w:rPr></w:rPr>".to_string() } else { base_xml.to_string() };
    let differs = |f: &dyn Fn(&CharStyle) -> String| base.is_none_or(|b| f(b) != f(s));
    let mut set = |name: &str, el: Option<String>| {
        xml = remove_element(&xml, name);
        if let Some(el) = el {
            xml = insert_in(&xml, "w:rPr", &el);
        }
    };
    if differs(&|c| c.bold.to_string()) {
        set("w:b", Some(format!(r#"<w:b w:val="{}"/>"#, if s.bold { 1 } else { 0 })));
    }
    if differs(&|c| c.italic.to_string()) {
        set("w:i", Some(format!(r#"<w:i w:val="{}"/>"#, if s.italic { 1 } else { 0 })));
    }
    if differs(&|c| c.underline.to_string()) {
        set("w:u", Some(format!(r#"<w:u w:val="{}"/>"#, if s.underline { "single" } else { "none" })));
    }
    if differs(&|c| c.strike.to_string()) {
        set("w:strike", Some(format!(r#"<w:strike w:val="{}"/>"#, if s.strike { 1 } else { 0 })));
    }
    if differs(&|c| c.color.clone()) {
        set("w:color", Some(format!(r#"<w:color w:val="{}"/>"#, s.color.trim_start_matches('#'))));
    }
    if differs(&|c| format!("{}", c.size)) {
        let half = (s.size * 2.0).round() as i32;
        set("w:sz", Some(format!(r#"<w:sz w:val="{half}"/>"#)));
        set("w:szCs", Some(format!(r#"<w:szCs w:val="{half}"/>"#)));
    }
    if differs(&|c| c.fonts.join("|")) {
        if let Some(face) = s.fonts.last() {
            let f = escape_attr(face);
            set("w:rFonts", Some(format!(r#"<w:rFonts w:ascii="{f}" w:hAnsi="{f}" w:eastAsia="{f}" w:cs="{f}"/>"#)));
        }
    }
    if differs(&|c| format!("{}{}", c.superscript, c.subscript)) {
        let v = if s.superscript { Some("superscript") } else if s.subscript { Some("subscript") } else { None };
        set("w:vertAlign", v.map(|v| format!(r#"<w:vertAlign w:val="{v}"/>"#)));
    }
    if differs(&|c| format!("{:?}", c.shade)) {
        set("w:shd", s.shade.as_ref().map(|c| format!(r#"<w:shd w:val="clear" w:color="auto" w:fill="{}"/>"#, c.trim_start_matches('#'))));
    }
    if differs(&|c| c.letter_spacing.to_string()) {
        let twips = (s.letter_spacing as f32 / 100.0 * s.size * 20.0).round() as i32;
        set("w:spacing", Some(format!(r#"<w:spacing w:val="{twips}"/>"#)));
    }
    if differs(&|c| c.ratio.to_string()) {
        set("w:w", Some(format!(r#"<w:w w:val="{}"/>"#, s.ratio)));
    }
    order_rpr(&xml)
}

fn patch_ppr(base_xml: &str, base: Option<&ParaStyle>, s: &ParaStyle) -> String {
    let mut xml = base_xml.to_string();
    let differs = |f: &dyn Fn(&ParaStyle) -> String| base.is_none_or(|b| f(b) != f(s));
    let mut set = |name: &str, el: Option<String>| {
        xml = remove_element(&xml, name);
        if let Some(el) = el {
            xml = insert_in(&xml, "w:pPr", &el);
        }
    };
    if differs(&|p| format!("{:?}", p.align)) {
        let v = match s.align {
            Align::Center => "center",
            Align::Right => "right",
            Align::Justify => "both",
            Align::Distribute => "distribute",
            Align::Left => "left",
        };
        set("w:jc", Some(format!(r#"<w:jc w:val="{v}"/>"#)));
    }
    if differs(&|p| format!("{}|{}|{}", p.left, p.right, p.indent)) {
        set("w:ind", Some(ind_xml(s)));
    }
    if differs(&|p| format!("{}|{}|{:?}", p.before, p.after, p.line_spacing)) {
        let (line, rule) = match s.line_spacing {
            LineSpacing::Multiple(v) => (v * 240 / 100, "auto"),
            LineSpacing::Percent(v) => (v * 240 / 100 * 10 / 12, "auto"),
            LineSpacing::Fixed(v) => (tw_back(v), "exact"),
            LineSpacing::AtLeast(v) => (tw_back(v), "atLeast"),
            LineSpacing::BetweenLines(v) => (240 + tw_back(v), "atLeast"),
        };
        set(
            "w:spacing",
            Some(format!(r#"<w:spacing w:before="{}" w:after="{}" w:line="{line}" w:lineRule="{rule}"/>"#, tw_back(s.before), tw_back(s.after))),
        );
    }
    if differs(&|p| p.page_break_before.to_string()) {
        set("w:pageBreakBefore", s.page_break_before.then(|| "<w:pageBreakBefore/>".to_string()));
    }
    order_ppr(&xml)
}

fn ind_xml(s: &ParaStyle) -> String {
    let first = if s.indent >= 0 { format!(r#" w:firstLine="{}""#, tw_back(s.indent)) } else { format!(r#" w:hanging="{}""#, tw_back(-s.indent)) };
    format!(r#"<w:ind w:left="{}" w:right="{}"{first}/>"#, tw_back(s.left), tw_back(s.right))
}

/// w:rPr 자식 순서 (스키마 순서를 지켜야 Word가 연다)
const RPR_ORDER: &[&str] = &[
    "w:rStyle", "w:rFonts", "w:b", "w:bCs", "w:i", "w:iCs", "w:caps", "w:smallCaps", "w:strike", "w:dstrike", "w:outline", "w:shadow", "w:emboss",
    "w:imprint", "w:noProof", "w:snapToGrid", "w:vanish", "w:webHidden", "w:color", "w:spacing", "w:w", "w:kern", "w:position", "w:sz", "w:szCs",
    "w:highlight", "w:u", "w:effect", "w:bdr", "w:shd", "w:fitText", "w:vertAlign", "w:rtl", "w:cs", "w:em", "w:lang", "w:eastAsianLayout",
    "w:specVanish", "w:oMath",
];

const PPR_ORDER: &[&str] = &[
    "w:pStyle", "w:keepNext", "w:keepLines", "w:pageBreakBefore", "w:framePr", "w:widowControl", "w:numPr", "w:suppressLineNumbers", "w:pBdr",
    "w:shd", "w:tabs", "w:suppressAutoHyphens", "w:kinsoku", "w:wordWrap", "w:overflowPunct", "w:topLinePunct", "w:autoSpaceDE", "w:autoSpaceDN",
    "w:bidi", "w:adjustRightInd", "w:snapToGrid", "w:spacing", "w:ind", "w:contextualSpacing", "w:mirrorIndents", "w:suppressOverlap", "w:jc",
    "w:textDirection", "w:textAlignment", "w:textboxTightWrap", "w:outlineLvl", "w:divId", "w:cnfStyle", "w:rPr", "w:sectPr", "w:pPrChange",
];

const TCPR_ORDER: &[&str] = &[
    "w:cnfStyle", "w:tcW", "w:gridSpan", "w:hMerge", "w:vMerge", "w:tcBorders", "w:shd", "w:noWrap", "w:tcMar", "w:textDirection", "w:tcFitText",
    "w:vAlign", "w:hideMark", "w:headers", "w:cellIns", "w:cellDel", "w:cellMerge", "w:tcPrChange",
];

const TRPR_ORDER: &[&str] = &[
    "w:cnfStyle", "w:divId", "w:gridBefore", "w:gridAfter", "w:wBefore", "w:wAfter", "w:cantSplit", "w:trHeight", "w:tblHeader", "w:tblCellSpacing",
    "w:jc", "w:hidden", "w:ins", "w:del", "w:trPrChange",
];

fn order_rpr(xml: &str) -> String {
    reorder(xml, "w:rPr", RPR_ORDER)
}

fn order_ppr(xml: &str) -> String {
    reorder(xml, "w:pPr", PPR_ORDER)
}

/// 요소의 자식들을 스키마 순서대로 다시 놓는다
fn reorder(xml: &str, tag: &str, order: &[&str]) -> String {
    let Some((open, inner, close)) = split_element(xml, tag) else { return xml.to_string() };
    let kids = top_children(inner);
    let mut sorted = kids.clone();
    sorted.sort_by_key(|k| order.iter().position(|o| *o == tag_of(k)).unwrap_or(order.len()));
    format!("{open}{}{close}", sorted.concat())
}

// ───────── XML 조각 다루기 ─────────

fn escape(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

fn escape_attr(s: &str) -> String {
    escape(s).replace('"', "&quot;")
}

/// "<tag ...>inner</tag>" → (여는 태그, 안쪽, 닫는 태그). 빈 요소 "<tag/>"면 안쪽이 빈 짝으로.
fn split_element<'a>(xml: &'a str, tag: &str) -> Option<(String, &'a str, String)> {
    let s = xml.trim();
    if !s.starts_with(&format!("<{tag}")) {
        return None;
    }
    let open_end = s.find('>')?;
    if s[..open_end].ends_with('/') {
        return Some((format!("{}>", &s[..open_end - 1]), "", format!("</{tag}>")));
    }
    let close = format!("</{tag}>");
    let close_at = s.rfind(&close)?;
    Some((s[..=open_end].to_string(), &s[open_end + 1..close_at], close))
}

/// 조각의 맨 위 자식 요소들 (각각 완결된 요소 글)
fn top_children(inner: &str) -> Vec<String> {
    let bytes = inner.as_bytes();
    let mut out = Vec::new();
    let mut i = 0;
    while i < bytes.len() {
        let Some(rel) = inner[i..].find('<') else { break };
        let start = i + rel;
        let end = element_end(inner, start);
        out.push(inner[start..end].to_string());
        i = end;
    }
    out
}

/// start의 요소가 끝나는 자리 (같은 이름의 중첩을 센다)
fn element_end(text: &str, start: usize) -> usize {
    let name = tag_of(&text[start..]).to_string();
    let open_end = match text[start..].find('>') {
        Some(e) => start + e,
        None => return text.len(),
    };
    if text[..open_end].ends_with('/') {
        return open_end + 1;
    }
    let open_pat = format!("<{name}");
    let close_pat = format!("</{name}>");
    let mut depth = 1;
    let mut at = open_end + 1;
    while depth > 0 {
        let next_open = text[at..].find(&open_pat).map(|p| at + p).filter(|&p| {
            let c = text.as_bytes().get(p + open_pat.len()).copied().unwrap_or(b'>');
            c == b' ' || c == b'>' || c == b'/'
        });
        let next_close = match text[at..].find(&close_pat) {
            Some(p) => at + p,
            None => return text.len(),
        };
        match next_open {
            Some(o) if o < next_close => {
                let oe = text[o..].find('>').map(|e| o + e).unwrap_or(text.len());
                if !text[..oe].ends_with('/') {
                    depth += 1;
                }
                at = oe + 1;
            }
            _ => {
                depth -= 1;
                at = next_close + close_pat.len();
            }
        }
    }
    at
}

/// 조각 안 첫 element 요소를 잘라 낸다
fn cut_element(xml: &str, name: &str) -> Option<String> {
    let mut search = 0;
    while let Some(p) = xml[search..].find(&format!("<{name}")) {
        let at = search + p;
        let c = xml.as_bytes().get(at + name.len() + 1).copied().unwrap_or(b'>');
        if c == b' ' || c == b'>' || c == b'/' {
            return Some(xml[at..element_end(xml, at)].to_string());
        }
        search = at + 1;
    }
    None
}

/// 조각에서 이름이 같은 요소들을 모두 지운다
fn remove_element(xml: &str, name: &str) -> String {
    let mut out = xml.to_string();
    while let Some(el) = cut_element(&out, name) {
        out = out.replacen(&el, "", 1);
    }
    out
}

/// 요소 안 맨 끝에 자식을 넣는다 (빈 요소면 열어서)
fn insert_in(xml: &str, tag: &str, child: &str) -> String {
    if xml.trim().is_empty() {
        return format!("<{tag}>{child}</{tag}>");
    }
    match split_element(xml, tag) {
        Some((open, inner, close)) => format!("{open}{inner}{child}{close}"),
        None => xml.to_string(),
    }
}

/// 요소(w:pPr 등)의 자식 중 몇 가지를 뺀 글
fn strip_children_xml(xml: &str, names: &[&str]) -> String {
    let mut out = xml.to_string();
    for n in names {
        out = remove_element(&out, n);
    }
    out
}

/// 문단 XML에서 구역 설정을 뺀다
fn strip_sect(p: &str) -> String {
    if !p.contains("<w:sectPr") {
        return p.to_string();
    }
    // 문단의 pPr 안 sectPr만 (글상자 안 문단 것은 그대로)
    let Some(ppr) = cut_element(p, "w:pPr") else { return p.to_string() };
    let cleaned = remove_element(&ppr, "w:sectPr");
    p.replacen(&ppr, &cleaned, 1)
}

/// 문단 XML의 w:pPr 끝에 구역 설정을 붙인다 (본문 표면 빈 문단을 하나 더 만든다)
fn add_sect(p: &str, sect: &str) -> String {
    let t = p.trim_start();
    if !t.starts_with("<w:p") || t.starts_with("<w:pPr") {
        return format!("{p}<w:p><w:pPr>{sect}</w:pPr></w:p>");
    }
    let open_end = t.find('>').unwrap_or(t.len());
    if t[..open_end].ends_with('/') {
        return format!("{}><w:pPr>{sect}</w:pPr></w:p>", &t[..open_end - 1]);
    }
    match cut_element(t, "w:pPr") {
        Some(ppr) if t.find("<w:pPr").is_some_and(|a| a <= open_end + 1) => {
            let new = order_ppr(&insert_in(&ppr, "w:pPr", sect));
            t.replacen(&ppr, &new, 1)
        }
        _ => format!("{}<w:pPr>{sect}</w:pPr>{}", &t[..=open_end], &t[open_end + 1..]),
    }
}

/// 문단의 첫 글자 묶음 앞(pPr 뒤)에 넣는다
fn insert_first_run(p: &str, run: &str) -> String {
    let t = p.trim_start();
    let open_end = t.find('>').unwrap_or(t.len());
    if t[..open_end].ends_with('/') {
        return format!("{}>{run}</w:p>", &t[..open_end - 1]);
    }
    let after_ppr = match cut_element(t, "w:pPr") {
        Some(ppr) if t.find("<w:pPr").is_some_and(|a| a <= open_end + 1) => t.find(&ppr).map(|a| a + ppr.len()).unwrap_or(open_end + 1),
        _ => open_end + 1,
    };
    format!("{}{run}{}", &t[..after_ppr], &t[after_ppr..])
}

/// 원본 사이 글에서 지운 문단 · 표 블록을 뺀다
fn remove_blocks(gap: &str) -> String {
    let mut out = String::new();
    let mut i = 0;
    while i < gap.len() {
        let rest = &gap[i..];
        let next = ["<w:p ", "<w:p>", "<w:tbl>", "<w:tbl ", "<w:p/>"].iter().filter_map(|pat| rest.find(pat)).min();
        match next {
            Some(p) => {
                out.push_str(&rest[..p]);
                let start = i + p;
                i = element_end(gap, start).max(start + 1);
            }
            None => {
                out.push_str(rest);
                break;
            }
        }
    }
    out
}

/// 구역 설정의 용지 · 여백을 모델 값으로 (Word: 위 여백 = 머리말 영역 + 한글 위 여백)
fn patch_sect(xml: &str, page: &Page) -> String {
    let m = &page.margin;
    let size = format!(r#"<w:pgSz w:w="{}" w:h="{}"{}/>"#, tw_back(page.width), tw_back(page.height), if page.width > page.height { r#" w:orient="landscape""# } else { "" });
    let gutter = cut_element(xml, "w:pgMar").and_then(|g| attr_value(&g, "w:gutter")).unwrap_or_else(|| "0".into());
    let gutter_tw: i32 = gutter.parse().unwrap_or(0);
    let margin = format!(
        r#"<w:pgMar w:top="{}" w:right="{}" w:bottom="{}" w:left="{}" w:header="{}" w:footer="{}" w:gutter="{gutter}"/>"#,
        tw_back(m.top + m.header),
        tw_back(m.right),
        tw_back(m.bottom + m.footer),
        tw_back(m.left) - gutter_tw,
        tw_back(m.top),
        tw_back(m.bottom)
    );
    let mut out = xml.to_string();
    out = match cut_element(&out, "w:pgSz") {
        Some(old) => out.replacen(&old, &size, 1),
        None => insert_in(&out, "w:sectPr", &size),
    };
    out = match cut_element(&out, "w:pgMar") {
        Some(old) => out.replacen(&old, &margin, 1),
        None => insert_in(&out, "w:sectPr", &margin),
    };
    out
}

fn attr_value(tag: &str, name: &str) -> Option<String> {
    let key = format!("{name}=\"");
    let at = tag.find(&key)? + key.len();
    let end = tag[at..].find('"')?;
    Some(tag[at..at + end].to_string())
}

fn border_kind(b: &Border) -> &'static str {
    match b.style {
        BorderStyle::Solid => "single",
        BorderStyle::Dashed => "dashed",
        BorderStyle::Dotted => "dotted",
        BorderStyle::Double => "double",
    }
}

/// mm → 1/8pt
fn border_size(b: &Border) -> i32 {
    ((b.width / 25.4 * 72.0 * 8.0).round() as i32).clamp(2, 96)
}

fn highlight_name(color: &str) -> Option<&'static str> {
    Some(match color.to_ascii_uppercase().as_str() {
        "#FFFF00" => "yellow",
        "#00FF00" => "green",
        "#00FFFF" => "cyan",
        "#FF00FF" => "magenta",
        "#0000FF" => "blue",
        "#FF0000" => "red",
        "#000080" => "darkBlue",
        "#008080" => "darkCyan",
        "#008000" => "darkGreen",
        "#800080" => "darkMagenta",
        "#800000" => "darkRed",
        "#808000" => "darkYellow",
        "#808080" => "darkGray",
        "#C0C0C0" => "lightGray",
        "#000000" => "black",
        _ => return None,
    })
}

// ───────── 바뀌었나 ─────────

fn inline_src(inline: &Inline) -> Option<Src> {
    match inline {
        Inline::Table(t) => t.src,
        Inline::Shape(s) => s.src,
        Inline::Equation(e) => e.src,
        Inline::AutoNumber { src, .. } | Inline::Note { src, .. } => *src,
        Inline::Hidden { src, .. } => Some(*src),
        _ => None,
    }
}

fn clean_paragraph(p: &Paragraph) -> bool {
    !p.dirty && p.src.is_some() && p.inlines.iter().all(clean_inline)
}

fn clean_inline(inline: &Inline) -> bool {
    match inline {
        Inline::Table(t) => !t.dirty && t.src.is_some() && t.rows.iter().flatten().all(|c| !c.dirty && c.paragraphs.iter().all(clean_paragraph)),
        Inline::Shape(s) => clean_shape(s),
        // 각주 내용은 각주 부분에서 따로 바꾼다
        Inline::Note { src, .. } => src.is_some(),
        _ => true,
    }
}

fn clean_shape(s: &Shape) -> bool {
    s.src.is_some()
        && s.text.as_ref().is_none_or(|t| t.paragraphs.iter().all(clean_paragraph))
        && match &s.kind {
            ShapeKind::Group { children } => children.iter().all(|c| c.text.as_ref().is_none_or(|t| t.paragraphs.iter().all(clean_paragraph))),
            _ => true,
        }
}

fn clone_paragraph(p: &Paragraph) -> Paragraph {
    serde_json::from_value(serde_json::to_value(p).unwrap_or_default()).unwrap_or_else(|_| Paragraph::new(p.style, p.char_style, p.page_break, vec![]))
}

/// 문단 머리(모양 · 쪽 나눔 등)만 같은 빈 문단
fn clone_paragraph_head(p: &Paragraph) -> Paragraph {
    let mut q = Paragraph::new(p.style, p.char_style, false, vec![]);
    q.dirty = true;
    q
}

fn clone_cell(c: &Cell) -> Cell {
    serde_json::from_value(serde_json::to_value(c).unwrap_or_default()).expect("칸 복사")
}

/// 문단 · 표 XML이 문법에 맞는지 (시험용)
#[allow(dead_code)]
fn well_formed(xml: &str) -> bool {
    Document::parse(&format!(r#"<root xmlns:w="{W}" xmlns:r="{R}" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">{xml}</root>"#)).is_ok()
}

#[cfg(test)]
mod tests {
    use super::super::docx;
    use super::*;
    use std::path::Path;

    fn no_images(_: &str) -> Option<(String, Vec<u8>)> {
        None
    }

    fn sample() -> Vec<u8> {
        std::fs::read(Path::new(env!("CARGO_MANIFEST_DIR")).join("../test_file/sample.docx")).unwrap()
    }

    fn texts(doc: &FlowDocument) -> Vec<String> {
        doc.sections
            .iter()
            .flat_map(|s| &s.paragraphs)
            .map(|p| p.inlines.iter().filter_map(|i| if let Inline::Text { text, .. } = i { Some(text.as_str()) } else { None }).collect())
            .collect()
    }

    #[test]
    fn unchanged_round_trip_keeps_document() {
        let bytes = sample();
        let doc = docx::read_from(Cursor::new(bytes.clone())).unwrap();
        let saved = write(&bytes, &doc, &no_images).unwrap();
        let back = docx::read_from(Cursor::new(saved)).unwrap();
        assert_eq!(texts(&doc), texts(&back));
    }

    #[test]
    fn edited_paragraphs_round_trip() {
        let bytes = sample();
        let mut doc = docx::read_from(Cursor::new(bytes.clone())).unwrap();
        let s0 = &mut doc.sections[0];
        let style = s0.paragraphs[0].inlines.iter().find_map(|i| if let Inline::Text { style, .. } = i { Some(*style) } else { None }).unwrap_or(0);
        s0.paragraphs[0].inlines.retain(|i| matches!(i, Inline::Hidden { .. }));
        s0.paragraphs[0].inlines.push(Inline::Text { style, text: "고친 <첫> 문단 & 끝".into(), link: None, mark: Some("#FFFF00".into()) });
        s0.paragraphs[0].dirty = true;
        let mut added = Paragraph::new(s0.paragraphs[0].style, s0.paragraphs[0].char_style, false, vec![Inline::Text { style, text: "새 문단".into(), link: Some("https://example.com".into()), mark: None }]);
        added.dirty = true;
        s0.paragraphs.insert(1, added);
        let n = s0.paragraphs.len();
        s0.paragraphs.remove(n - 1);
        let saved = write(&bytes, &doc, &no_images).unwrap();
        let back = docx::read_from(Cursor::new(saved)).unwrap();
        let t = texts(&back);
        assert_eq!(t[0], "고친 <첫> 문단 & 끝");
        assert_eq!(t[1], "새 문단");
        assert_eq!(t.len(), texts(&doc).len());
        let first_mark = back.sections[0].paragraphs[0].inlines.iter().find_map(|i| if let Inline::Text { mark, .. } = i { Some(mark.clone()) } else { None }).flatten();
        assert_eq!(first_mark.as_deref(), Some("#FFFF00"));
        let link = back.sections[0].paragraphs[1].inlines.iter().find_map(|i| if let Inline::Text { link, .. } = i { link.clone() } else { None });
        assert_eq!(link.as_deref(), Some("https://example.com"));
    }

    /// 편집으로 켠 문단 번호 · 글머리표 · 끈 번호가 numbering.xml · w:numPr로 저장되는지
    #[test]
    fn list_toggles_round_trip() {
        let bytes = sample();
        let mut doc = docx::read_from(Cursor::new(bytes.clone())).unwrap();
        let derive = |doc: &mut FlowDocument, base: u32, f: &dyn Fn(&mut ParaStyle)| {
            let mut s: ParaStyle = serde_json::from_value(serde_json::to_value(&doc.para_styles[&base]).unwrap()).unwrap();
            s.src = None;
            s.base = Some(base);
            f(&mut s);
            let id = doc.para_styles.keys().max().unwrap() + 1;
            doc.para_styles.insert(id, s);
            id
        };
        let level = |text: &str, format| ListLevel { text: text.into(), format, start: 1, restart: None, legal: false, suffix: String::new() };
        doc.lists.insert("omnidoc:number".into(), ListDef { levels: vec![level("%1.", Some(NumberFormat::Digit)), level("%2.", Some(NumberFormat::Hangul))] });
        let base = doc.sections[0].paragraphs[0].style;
        let numbered = derive(&mut doc, base, &|s| {
            s.list = Some(ListRef { id: "omnidoc:number".into(), level: 0 });
            s.bullet = None;
        });
        let sub = derive(&mut doc, base, &|s| {
            s.list = Some(ListRef { id: "omnidoc:number".into(), level: 1 });
            s.bullet = None;
        });
        let bulleted = derive(&mut doc, base, &|s| {
            s.bullet = Some("●".into());
            s.list = None;
        });
        let ps = &mut doc.sections[0].paragraphs;
        for (i, st) in [numbered, numbered, sub, bulleted].into_iter().enumerate() {
            ps[i].style = st;
            ps[i].dirty = true;
        }
        let saved = write(&bytes, &doc, &no_images).unwrap();
        let back = docx::read_from(Cursor::new(saved)).unwrap();
        let ps = &back.sections[0].paragraphs;
        let markers: Vec<_> = ps.iter().take(4).map(|p| p.marker.clone().unwrap_or_default().trim_end_matches('\u{2003}').to_string()).collect();
        assert_eq!(markers, ["1.", "2.", "가.", "●"]);
        let r = back.para_styles[&ps[0].style].list.clone().expect("번호");
        assert_eq!(back.lists[&r.id].levels[0].text, "%1.");
        assert_eq!(texts(&back), texts(&doc));
    }

    /// 줄을 더해 표를 새로 써도 원본 칸 속성(음영 · 테두리)과 행 속성이 남는지
    #[test]
    fn table_rows_keep_cell_properties() {
        let bytes = sample();
        let mut doc = docx::read_from(Cursor::new(bytes.clone())).unwrap();
        let fills = |doc: &FlowDocument, t: &Table| -> Vec<Vec<Option<String>>> {
            t.rows.iter().map(|r| r.iter().map(|c| c.border_fill.and_then(|f| doc.border_fills.get(&f)).and_then(|f| f.background.clone())).collect()).collect()
        };
        let find = |doc: &FlowDocument| -> Option<(usize, usize)> {
            doc.sections[0].paragraphs.iter().enumerate().find_map(|(i, p)| p.inlines.iter().position(|x| matches!(x, Inline::Table(t) if t.rows.len() >= 2)).map(|k| (i, k)))
        };
        let Some((pi, k)) = find(&doc) else { return };
        let Inline::Table(t) = &doc.sections[0].paragraphs[pi].inlines[k] else { unreachable!() };
        let before = fills(&doc, t);
        let Inline::Table(t) = &mut doc.sections[0].paragraphs[pi].inlines[k] else { unreachable!() };
        // 마지막 줄 아래에 같은 모양 줄 (편집기 blankCell처럼 이웃 칸 속성을 복사)
        let last: Vec<Cell> = t.rows.last().unwrap().iter().map(|c| {
            let mut n = clone_cell(c);
            n.paragraphs = vec![Paragraph::new(c.paragraphs[0].style, c.paragraphs[0].char_style, false, vec![])];
            n.list = None;
            n
        }).collect();
        t.rows.push(last);
        t.dirty = true;
        doc.sections[0].paragraphs[pi].dirty = true;
        let saved = write(&bytes, &doc, &no_images).unwrap();
        let back = docx::read_from(Cursor::new(saved)).unwrap();
        let (bi, bk) = find(&back).unwrap();
        let Inline::Table(bt) = &back.sections[0].paragraphs[bi].inlines[bk] else { unreachable!() };
        let after = fills(&back, bt);
        assert_eq!(after.len(), before.len() + 1);
        assert_eq!(after[..before.len()], before[..]);
        assert_eq!(after[before.len()], before[before.len() - 1]);
    }

    /// 변경 추적 · 메모 · 덧말 · 밑줄 모양이 든 작은 DOCX
    fn review_docx() -> Vec<u8> {
        let run = |t: &str, rpr: &str| format!(r#"<w:r>{rpr}<w:t xml:space="preserve">{t}</w:t></w:r>"#);
        let body = [
            format!(
                r#"<w:p>{}<w:ins w:id="1" w:author="김검토" w:date="2026-10-01T09:00:00Z">{}</w:ins>{}<w:del w:id="2" w:author="김검토"><w:r><w:delText>지운 글</w:delText></w:r></w:del>{}</w:p>"#,
                run("변경 추적: 원래 글 ", ""),
                run("넣은 글", ""),
                run(" 그리고 ", ""),
                run(" 끝.", "")
            ),
            format!(
                r#"<w:p>{}<w:commentRangeStart w:id="0"/>{}<w:commentRangeEnd w:id="0"/><w:r><w:commentReference w:id="0"/></w:r>{}</w:p>"#,
                run("메모 앞 ", ""),
                run("메모가 달린 글", ""),
                run(" 메모 뒤.", "")
            ),
            format!(
                r#"<w:p>{}<w:r><w:ruby><w:rubyPr><w:hps w:val="10"/></w:rubyPr><w:rt><w:r><w:t>한자</w:t></w:r></w:rt><w:rubyBase><w:r><w:t>漢字</w:t></w:r></w:rubyBase></w:ruby></w:r>{}</w:p>"#,
                run("덧말: ", ""),
                run(" 뒤 글.", "")
            ),
            format!("<w:p>{}{}</w:p>", run("이중 밑줄", r#"<w:rPr><w:u w:val="double" w:color="FF0000"/></w:rPr>"#), run("강조점", r#"<w:rPr><w:em w:val="dot"/></w:rPr>"#)),
        ]
        .concat();
        let document = format!(r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="{W}" xmlns:r="{R}"><w:body>{body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:body></w:document>"#);
        let comments = format!(r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:comments xmlns:w="{W}"><w:comment w:id="0" w:author="이메모" w:date="2026-10-02T10:00:00Z"><w:p><w:r><w:t>이 부분을 확인해 주세요.</w:t></w:r></w:p></w:comment></w:comments>"#);
        let files = [
            ("[Content_Types].xml", r#"<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>"#.to_string()),
            ("_rels/.rels", r#"<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>"#.to_string()),
            ("word/_rels/document.xml.rels", r#"<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="comments.xml"/></Relationships>"#.to_string()),
            ("word/document.xml", document),
            ("word/comments.xml", comments),
        ];
        let mut z = ZipWriter::new(Cursor::new(Vec::new()));
        for (name, text) in files {
            z.start_file(name, SimpleFileOptions::default()).unwrap();
            z.write_all(text.as_bytes()).unwrap();
        }
        z.finish().unwrap().into_inner()
    }

    #[test]
    fn review_marks_read_and_survive_edits() {
        let bytes = review_docx();
        let check = |doc: &FlowDocument| {
            let ps = &doc.sections[0].paragraphs;
            let style_of = |p: &Paragraph, text: &str| {
                p.inlines.iter().find_map(|i| match i {
                    Inline::Text { style, text: t, .. } if t.contains(text) => Some(&doc.char_styles[style]),
                    _ => None,
                })
            };
            assert_eq!(style_of(&ps[0], "넣은").and_then(|s| s.revision.clone()).map(|r| r.author).as_deref(), Some("김검토"));
            assert!(style_of(&ps[0], "원래").is_some_and(|s| s.revision.is_none()));
            assert!(ps[0].inlines.iter().any(|i| matches!(i, Inline::Hidden { show: Some(Shown::Deleted { text, .. }), .. } if text == "지운 글")));
            assert!(style_of(&ps[1], "메모가").is_some_and(|s| s.comment));
            assert!(style_of(&ps[1], "메모 뒤").is_some_and(|s| !s.comment));
            assert!(ps[1].inlines.iter().any(|i| matches!(i, Inline::Hidden { show: Some(Shown::Comment { author, text, .. }), .. } if author == "이메모" && text.contains("확인"))));
            assert!(ps[2].inlines.iter().any(|i| matches!(i, Inline::Hidden { show: Some(Shown::Dutmal { main, sub, .. }), .. } if main == "漢字" && sub == "한자")));
            let u = style_of(&ps[3], "이중").unwrap();
            assert_eq!((u.underline_style.as_deref(), u.underline_color.as_deref()), (Some("double"), Some("#FF0000")));
            assert_eq!(style_of(&ps[3], "강조점").and_then(|s| s.emphasis.clone()).as_deref(), Some("dot"));
        };
        let mut doc = docx::read_from(Cursor::new(bytes.clone())).unwrap();
        check(&doc);
        // 모든 문단을 고친 것으로 표시해 다시 써도 표시가 남는다
        for p in &mut doc.sections[0].paragraphs {
            p.dirty = true;
        }
        let back = docx::read_from(Cursor::new(write(&bytes, &doc, &no_images).unwrap())).unwrap();
        check(&back);
    }

    #[test]
    fn hyperlink_round_trip() {
        let read = |b: &[u8]| docx::read_from(Cursor::new(b.to_vec())).unwrap();
        let write = |b: &[u8], d: &FlowDocument| write(b, d, &no_images).unwrap();
        super::super::common::link_round_trip(&sample(), &read, &write);
    }

    #[test]
    fn xml_helpers() {
        assert_eq!(remove_blocks("<w:bookmarkEnd w:id=\"1\"/><w:p><w:r><w:t>x</w:t></w:r></w:p><w:tbl><w:tr/></w:tbl>"), "<w:bookmarkEnd w:id=\"1\"/>");
        let p = "<w:p><w:pPr><w:jc w:val=\"center\"/><w:sectPr><w:pgSz/></w:sectPr></w:pPr><w:r/></w:p>";
        assert_eq!(strip_sect(p), "<w:p><w:pPr><w:jc w:val=\"center\"/></w:pPr><w:r/></w:p>");
        let with = add_sect("<w:p><w:r/></w:p>", "<w:sectPr/>");
        assert_eq!(with, "<w:p><w:pPr><w:sectPr/></w:pPr><w:r/></w:p>");
        assert!(well_formed(&with));
        assert_eq!(order_rpr("<w:rPr><w:sz w:val=\"20\"/><w:b/></w:rPr>"), "<w:rPr><w:b/><w:sz w:val=\"20\"/></w:rPr>");
    }

    /// 실제 문서: 모든 문단을 고친 것으로 표시해 다시 쓰고 글이 같은지 (OMNIDOC_DOCX_DIR)
    #[test]
    #[ignore]
    fn real_files_round_trip() {
        let dir = std::env::var("OMNIDOC_DOCX_DIR").expect("OMNIDOC_DOCX_DIR");
        for e in std::fs::read_dir(dir).unwrap().flatten() {
            let p = e.path();
            if !p.extension().is_some_and(|x| x.eq_ignore_ascii_case("docx")) {
                continue;
            }
            let bytes = std::fs::read(&p).unwrap();
            let Ok(mut doc) = docx::read_from(Cursor::new(bytes.clone())) else { continue };
            let before = texts(&doc);
            for s in &mut doc.sections {
                for para in &mut s.paragraphs {
                    para.dirty = true;
                }
            }
            let saved = write(&bytes, &doc, &no_images).unwrap_or_else(|e| panic!("{p:?}: {e}"));
            let back = docx::read_from(Cursor::new(saved)).unwrap_or_else(|e| panic!("{p:?} 다시 읽기: {e}"));
            assert_eq!(before, texts(&back), "{p:?}");
            println!("{:?} ok", p.file_name().unwrap());
        }
    }
}
