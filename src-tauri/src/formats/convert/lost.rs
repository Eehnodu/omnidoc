//! 본 제품은 한글과컴퓨터의 글 문서 파일(.hwp) 공개 문서를 참고하여 개발하였습니다.
//!
//! 원본 파일을 들여다보는 일: 어느 형식이었나, 모델에 담기지 않는 것이 무엇인가, 그림의 원래 바이트.
//!
//! 읽기는 화면에 그리지 않는 것(책갈피 · 필드 · 양식 개체 …)을 원본 위치(Hidden)로만 남긴다. 새 파일에는
//! 옮길 수 없으니, 무엇이 빠지는지 원본에서 찾아 세어 알린다.
//!
//! 본 제품은 한글과컴퓨터의 글 문서 파일(.hwp) 공개 문서를 참고하여 개발하였습니다.

use super::*;
use crate::formats::{docx, hwp, hwpx};
use std::collections::{HashMap, HashSet};
use std::io::{Cursor, Read};
use std::sync::Arc;
use zip::ZipArchive;

pub(super) struct Source {
    pub origin: Origin,
    bytes: Option<Arc<Vec<u8>>>,
    /// Src.part → 풀어 둔 부분 (DOCX 본문 · 머리말 …, HWPX 구역, HWP 구역 스트림)
    parts: HashMap<u32, Vec<u8>>,
    /// HWP: 본문 스트림이 압축돼 있나
    packed: bool,
}

const FIELD: &str = "필드(상호 참조 · 누름틀 · 날짜 등) {}개는 지금 보이는 글자로 옮겼습니다";
const BOOKMARK: &str = "책갈피 {}개는 옮기지 않았습니다";
const INNER_LINK: &str = "문서 안 링크 {}개는 글자만 옮겼습니다";
const OBJECT: &str = "그리지 못하는 개체(OLE · 양식 등) {}개는 옮기지 못했습니다";
const TOC: &str = "차례 {}개는 지금 글자 그대로 옮겼습니다 (자동으로 고쳐지지 않습니다)";

impl Source {
    pub(super) fn open(doc: &FlowDocument) -> Source {
        let bytes = doc.source.and_then(crate::packages::get);
        let guess = if doc.note_suffix.is_some() { Origin::Docx } else { Origin::Hwpx };
        let mut s = Source { origin: guess, bytes, parts: HashMap::new(), packed: false };
        let Some(b) = s.bytes.clone() else { return s };
        if b.starts_with(&[0xD0, 0xCF, 0x11, 0xE0]) {
            s.origin = Origin::Hwp;
            s.read_hwp(&b, doc.sections.len());
        } else if let Ok(mut zip) = ZipArchive::new(Cursor::new(b.as_slice())) {
            if zip.by_name("Contents/content.hpf").is_ok() {
                s.origin = Origin::Hwpx;
                if let Ok(p) = hwpx::read_package(&mut zip) {
                    for (i, name) in p.sections.iter().enumerate() {
                        s.parts.extend(entry(&mut zip, name).map(|x| (i as u32 + 1, x)));
                    }
                }
            } else {
                s.origin = Origin::Docx;
                if let Ok((_, names)) = docx::part_names(&mut zip) {
                    for (i, name) in names.iter().enumerate().skip(1) {
                        s.parts.extend(entry(&mut zip, name).map(|x| (i as u32, x)));
                    }
                }
            }
        }
        s
    }

    fn read_hwp(&mut self, b: &[u8], sections: usize) {
        let Ok(mut cfb) = cfb::CompoundFile::open(Cursor::new(b)) else { return };
        let Some(head) = stream(&mut cfb, "/FileHeader") else { return };
        self.packed = head.get(36).is_some_and(|f| f & 1 != 0);
        for i in 0..sections {
            if let Some(d) = stream(&mut cfb, &format!("/BodyText/Section{i}")) {
                self.parts.insert(i as u32 + 1, self.unpack(d));
            }
        }
        if let Some(d) = stream(&mut cfb, "/DocInfo") {
            self.parts.insert(HEADER_PART, self.unpack(d));
        }
    }

    fn unpack(&self, d: Vec<u8>) -> Vec<u8> {
        if self.packed { inflate(&d).unwrap_or(d) } else { d }
    }

    fn slice(&self, src: Src) -> Option<&[u8]> {
        self.parts.get(&src.part)?.get(src.start as usize..src.end as usize)
    }

    /// Word 구역이 "첫 페이지를 다르게"를 켰나 (모르면 None)
    pub(super) fn title_page(&self, sect: Option<Src>) -> Option<bool> {
        let xml = std::str::from_utf8(self.slice(sect?)?).ok()?;
        let Some(at) = xml.find("<w:titlePg") else { return Some(false) };
        let tag = &xml[at..at + xml[at..].find('>')?];
        Some(!["\"0\"", "\"false\"", "\"off\""].iter().any(|v| tag.contains(v)))
    }

    /// 그림의 원래 바이트 (화면용으로 바꾸기 전)
    pub(super) fn picture(&self, key: &str) -> Option<Vec<u8>> {
        let b: &[u8] = self.bytes.as_deref()?;
        match self.origin {
            Origin::Hwp => {
                let n: usize = key.strip_prefix("bin")?.parse().ok()?;
                let recs = hwp::records(self.parts.get(&HEADER_PART)?).ok()?;
                let d = recs.iter().filter(|r| r.tag == 0x12).nth(n.checked_sub(1)?)?.data;
                let u16_at = |p: usize| d.get(p..p + 2).map(|b| u16::from_le_bytes([b[0], b[1]])).unwrap_or(0);
                let ext: String = char::decode_utf16((0..u16_at(4) as usize).map(|i| u16_at(6 + i * 2))).filter_map(|c| c.ok()).collect();
                let mut cfb = cfb::CompoundFile::open(Cursor::new(b)).ok()?;
                let raw = stream(&mut cfb, &format!("/BinData/BIN{:04X}.{}", u16_at(2), ext.to_ascii_lowercase()))?;
                let packed = match (u16_at(0) >> 4) & 3 {
                    1 => true,
                    2 => false,
                    _ => self.packed,
                };
                Some(if packed { inflate(&raw).unwrap_or(raw) } else { raw })
            }
            Origin::Docx => entry(&mut ZipArchive::new(Cursor::new(b)).ok()?, key),
            Origin::Hwpx => {
                let mut zip = ZipArchive::new(Cursor::new(b)).ok()?;
                let name = hwpx::read_package(&mut zip).ok()?.images.get(key)?.0.clone();
                entry(&mut zip, &name)
            }
        }
    }
}

fn entry(zip: &mut ZipArchive<Cursor<&[u8]>>, name: &str) -> Option<Vec<u8>> {
    let mut e = zip.by_name(name).ok()?;
    let mut out = Vec::new();
    e.read_to_end(&mut out).ok()?;
    Some(out)
}

fn stream(cfb: &mut cfb::CompoundFile<Cursor<&[u8]>>, path: &str) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    cfb.open_stream(path).ok()?.read_to_end(&mut out).ok()?;
    Some(out)
}

fn inflate(d: &[u8]) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    flate2::read::DeflateDecoder::new(d).read_to_end(&mut out).ok()?;
    Some(out)
}

/// 원본에만 있고 새 파일로 옮기지 못하는 것들을 센다
pub(super) fn count(doc: &FlowDocument, source: &Source, notes: &Notes) {
    // 머리말은 여러 구역에 복사돼 있으니 같은 자리는 한 번만
    let mut seen: HashSet<(u32, u32)> = HashSet::new();
    let mut hidden: Vec<Src> = Vec::new();
    let mut visit = |p: &Paragraph| {
        for i in &p.inlines {
            if let Inline::Hidden { src, show: None } = i {
                if seen.insert((src.part, src.start)) {
                    hidden.push(*src);
                }
            }
        }
    };
    for s in &doc.sections {
        each_paragraph(&s.paragraphs, &mut visit);
        for h in s.headers.iter().chain(&s.footers) {
            each_paragraph(&h.paragraphs, &mut visit);
        }
    }
    for src in hidden {
        let Some(bytes) = source.slice(src) else { continue };
        if let Some(note) = match source.origin {
            Origin::Hwp => hwp_note(bytes),
            Origin::Hwpx => std::str::from_utf8(bytes).ok().and_then(hwpx_note),
            Origin::Docx => std::str::from_utf8(bytes).ok().and_then(docx_note),
        } {
            notes.add(note);
        }
    }
    if source.origin == Origin::Docx {
        // 문단 밖에 있거나 안의 글만 읽는 것은 본문 XML에서 바로 센다
        let Some(xml) = source.parts.get(&1).and_then(|b| std::str::from_utf8(b).ok()) else { return };
        let inner = xml.match_indices("<w:hyperlink ").filter(|(at, _)| xml[*at..].split('>').next().is_some_and(|t| t.contains("w:anchor=") && !t.contains("r:id="))).count();
        notes.add_n(INNER_LINK, inner);
        let toc = xml.matches("w:docPartGallery w:val=\"Table of Contents\"").count();
        notes.add_n("내용 컨트롤 {}개는 안의 글만 옮겼습니다", xml.matches("<w:sdt>").count().saturating_sub(toc));
    }
}

fn hwp_note(bytes: &[u8]) -> Option<&'static str> {
    let recs = hwp::records(bytes).ok()?;
    let first = recs.first().filter(|r| r.tag == 0x47)?;
    let mut id = [first.data.first().copied()?, *first.data.get(1)?, *first.data.get(2)?, *first.data.get(3)?];
    id.reverse();
    match &id {
        b"secd" | b"cold" | b"head" | b"foot" | b"pgnp" | b"nwno" | b"pghd" => None,
        b"bokm" => Some(BOOKMARK),
        b"%hlk" => {
            // 문서 밖 주소는 링크로 옮긴다
            let text: String = first.data.chunks_exact(2).skip(5).map(|c| c[0] as char).collect();
            let odd: String = first.data.get(1..).unwrap_or(&[]).chunks_exact(2).skip(5).map(|c| c[0] as char).collect();
            let outside = [text, odd].iter().any(|t| ["http", "mailto"].iter().any(|k| t.to_ascii_lowercase().contains(k)));
            (!outside).then_some(INNER_LINK)
        }
        b"%toc" => Some(TOC),
        b"%%me" => Some("메모 {}개는 옮기지 않았습니다"),
        [b'%', ..] => Some(FIELD),
        b"idxm" => Some("찾아보기 표시 {}개는 옮기지 않았습니다"),
        b"pgct" => Some("홀수 · 짝수 쪽 맞춤 {}곳은 옮기지 못했습니다"),
        b"tcps" => None,
        b"nwnn" => None,
        _ => Some(OBJECT),
    }
}

fn hwpx_note(xml: &str) -> Option<&'static str> {
    let has = |t: &str| xml.contains(t);
    if has("<hp:fieldBegin") {
        if has(r#"type="HYPERLINK""#) {
            return (!has("http") && !has("mailto")).then_some(INNER_LINK);
        }
        return Some(match () {
            _ if has(r#"type="MEMO""#) => "메모 {}개는 옮기지 않았습니다",
            _ if has(r#"type="TABLEOFCONTENTS""#) => TOC,
            _ if has(r#"type="BOOKMARK""#) => BOOKMARK,
            _ => FIELD,
        });
    }
    if has("<hp:bookmark") {
        return Some(BOOKMARK);
    }
    if has("<hp:indexmark") {
        return Some("찾아보기 표시 {}개는 옮기지 않았습니다");
    }
    if has("<hp:pageNumCtrl") {
        return Some("홀수 · 짝수 쪽 맞춤 {}곳은 옮기지 못했습니다");
    }
    let known = ["<hp:ctrl", "<hp:secPr", "<hp:fieldEnd", "<hp:t", "<hp:newNum"];
    (!known.iter().any(|k| xml.starts_with(k))).then_some(OBJECT)
}

fn docx_note(xml: &str) -> Option<&'static str> {
    let tag = xml.get(1..)?.split([' ', '>', '/']).next()?;
    match tag {
        "w:bookmarkStart" => (!xml.contains("\"_")).then_some(BOOKMARK),
        "w:instrText" => {
            let text = xml.split('>').nth(1)?.split('<').next()?.trim_start().to_ascii_uppercase();
            let name = text.split(|c: char| c.is_whitespace() || c == '\\').next()?;
            match name {
                "" | "PAGE" | "NUMPAGES" | "SEQ" | "PAGEREF" => None,
                "HYPERLINK" => (text.contains("\\L") && !text.contains("://")).then_some(INNER_LINK),
                "TOC" => Some(TOC),
                // 명령이 여러 조각으로 나뉘어 있으면 이름이 아닌 조각이 온다
                n if n.len() > 2 && n.chars().all(|c| c.is_ascii_alphabetic()) => Some(FIELD),
                _ => None,
            }
        }
        "w:r" => Some("숨긴 글자 {}곳은 옮기지 않았습니다"),
        "w:drawing" | "w:pict" | "w:object" | "mc:AlternateContent" => Some(OBJECT),
        "w:tbl" => Some("지나치게 깊이 겹친 표 {}개는 옮기지 못했습니다"),
        "w:footnoteReference" | "w:endnoteReference" => Some("내용이 없는 주석 {}개는 옮기지 않았습니다"),
        _ => None,
    }
}
