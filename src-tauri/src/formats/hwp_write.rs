//! HWP(5.x 바이너리) 저장.
//!
//! HWPX 저장과 같은 생각으로, 원본 레코드를 바탕으로 고친 부분만 새로 쓴다.
//! - 고치지 않은 문단은 원본 레코드(문단 머리 · 글자 · 글자 모양 · 줄 배치 · 컨트롤)를 그대로 옮긴다
//!   (목록의 마지막 문단 표시만 맞춘다)
//! - 안쪽(표 칸 · 글상자 · 머리말 · 각주 목록)만 고친 문단은 그 목록만 바꿔 끼운다
//! - 고친 문단은 문단 머리 · 글자 · 글자 모양 · 줄 배치 레코드를 새로 쓰고, 컨트롤은 원본 레코드를 옮긴다
//! - 새 글자 · 문단 모양 · 글꼴 · 글머리표 · 테두리는 DocInfo 끝에 더하고 개수(ID_MAPPINGS)를 늘린다
//! - 편집 용지는 구역 정의의 PAGE_DEF를 고친다
//!
//! 본 제품은 한글과컴퓨터의 글 문서 파일(.hwp) 공개 문서를 참고하여 개발하였습니다.

use super::common::{hwp_format, hyperlink_command, link_plan, wanted_link, FieldMark, LinkAct};
use std::collections::HashMap;
use super::hwp::{records, INLINE_CTRL, RANGE_MARKPEN, TAG_PARA_RANGE_TAG};
use crate::model::*;
use flate2::read::DeflateDecoder;
use flate2::write::DeflateEncoder;
use flate2::Compression;
use std::io::{Cursor, Read, Write};

const TAG_ID_MAPPINGS: u16 = 0x11;
const TAG_FACE_NAME: u16 = 0x13;
const TAG_BORDER_FILL: u16 = 0x14;
const TAG_CHAR_SHAPE: u16 = 0x15;
const TAG_NUMBERING: u16 = 0x17;
const TAG_BULLET: u16 = 0x18;
const TAG_PARA_SHAPE: u16 = 0x19;
const TAG_PARA_HEADER: u16 = 0x42;
const TAG_PARA_TEXT: u16 = 0x43;
const TAG_PARA_CHAR_SHAPE: u16 = 0x44;
const TAG_PARA_LINE_SEG: u16 = 0x45;
const TAG_CTRL_HEADER: u16 = 0x47;
const TAG_LIST_HEADER: u16 = 0x48;
const TAG_PAGE_DEF: u16 = 0x49;
const TAG_TABLE: u16 = 0x4D;

/// 컨트롤 id (파일에는 리틀 엔디언 u32로 들어 있다: "tbl " → 20 6C 62 74)
const fn ctrl_id(s: &[u8; 4]) -> u32 {
    ((s[0] as u32) << 24) | ((s[1] as u32) << 16) | ((s[2] as u32) << 8) | s[3] as u32
}
const CTRL_TABLE: u32 = ctrl_id(b"tbl ");
const CTRL_FOOTNOTE: u32 = ctrl_id(b"fn  ");
const FIELD_HYPERLINK: u32 = ctrl_id(b"%hlk");
/// 하이퍼링크 필드 끝 글자 (인라인 컨트롤 4). 한글이 쓰는 그대로: id 자리에 "klh\0"
const FIELD_END_UNITS: [u16; 8] = [4, 0x6C6B, 0x0068, 0, 0, 0, 0, 4];
const CTRL_ENDNOTE: u32 = ctrl_id(b"en  ");
const CTRL_AUTO_NUMBER: u32 = ctrl_id(b"atno");
const CTRL_GSO: u32 = ctrl_id(b"gso ");
const SHAPE_PICTURE: u32 = ctrl_id(b"$pic");
const TAG_BIN_DATA: u16 = 0x12;
const TAG_SHAPE_COMPONENT: u16 = 0x4C;
const TAG_SHAPE_PICTURE: u16 = 0x55;

/// 편집으로 넣은 그림 하나 (BinData에 새로 넣는다)
struct NewBin {
    image: String,
    /// BIN_DATA 순서 (1부터, 그림 정보가 가리킨다)
    bin_id: u16,
    /// BinData 스트림 번호 (BIN000N)
    storage_id: u16,
    ext: &'static str,
    bytes: Vec<u8>,
    /// 원본 픽셀 크기
    px: (u32, u32),
}

/// 그림 값 → (MIME, 바이트)
pub type ImageSource<'a> = &'a dyn Fn(&str) -> Option<(String, Vec<u8>)>;

/// 확장 컨트롤의 글자 레코드 표현: 코드, id(2글자), 빈 4글자, 코드
fn ctrl_text(code: u16, id: u32) -> [u16; 8] {
    [code, (id & 0xFFFF) as u16, (id >> 16) as u16, 0, 0, 0, 0, code]
}

/// 문단 글자 수의 최상위 비트: 목록의 마지막 문단
const LAST_IN_LIST: u32 = 0x8000_0000;

/// 레코드 위치 정보 (원본 스트림을 빌리지 않게 따로 들고 있는다)
#[derive(Clone, Copy)]
struct Rec {
    tag: u16,
    level: u16,
    start: usize,
    data_start: usize,
    end: usize,
}

fn rec_list(data: &[u8]) -> Result<Vec<Rec>, String> {
    Ok(records(data)?
        .iter()
        .map(|r| Rec { tag: r.tag, level: r.level, start: r.start, data_start: r.end - r.data.len(), end: r.end })
        .collect())
}

/// 레코드 하나 (머리 + 데이터)
fn record(tag: u16, level: u16, data: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(data.len() + 8);
    let size = data.len();
    let head = tag as u32 | ((level as u32) << 10) | ((size.min(0xFFF) as u32) << 20);
    out.extend_from_slice(&head.to_le_bytes());
    if size >= 0xFFF {
        out.extend_from_slice(&(size as u32).to_le_bytes());
    }
    out.extend_from_slice(data);
    out
}

fn u16_at(d: &[u8], p: usize) -> u16 {
    d.get(p..p + 2).map(|b| u16::from_le_bytes([b[0], b[1]])).unwrap_or(0)
}
fn u32_at(d: &[u8], p: usize) -> u32 {
    d.get(p..p + 4).map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]])).unwrap_or(0)
}
fn put_u16(d: &mut [u8], p: usize, v: u16) {
    if let Some(b) = d.get_mut(p..p + 2) {
        b.copy_from_slice(&v.to_le_bytes());
    }
}
fn put_u32(d: &mut [u8], p: usize, v: u32) {
    if let Some(b) = d.get_mut(p..p + 4) {
        b.copy_from_slice(&v.to_le_bytes());
    }
}
fn put_i32(d: &mut [u8], p: usize, v: i32) {
    put_u32(d, p, v as u32);
}
fn set_bits(v: u32, from: u32, to: u32, value: u32) -> u32 {
    let mask = ((1u32 << (to - from + 1)) - 1) << from;
    (v & !mask) | ((value << from) & mask)
}

/// #RRGGBB → COLORREF(0x00BBGGRR)
fn colorref(c: &str) -> u32 {
    let hex = c.trim_start_matches('#');
    let v = u32::from_str_radix(hex, 16).unwrap_or(0);
    ((v & 0xFF) << 16) | (v & 0xFF00) | ((v >> 16) & 0xFF)
}

fn inflate(data: &[u8]) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    DeflateDecoder::new(data).read_to_end(&mut out).map_err(|e| format!("압축 해제 실패: {e}"))?;
    Ok(out)
}

fn deflate(data: &[u8]) -> Result<Vec<u8>, String> {
    let mut enc = DeflateEncoder::new(Vec::new(), Compression::default());
    enc.write_all(data).map_err(|e| e.to_string())?;
    enc.finish().map_err(|e| e.to_string())
}

fn read_stream<R: Read + std::io::Seek>(cfb: &mut cfb::CompoundFile<R>, path: &str) -> Result<Vec<u8>, String> {
    let mut s = cfb.open_stream(path).map_err(|_| format!("문서 안에 {path} 이(가) 없습니다."))?;
    let mut buf = Vec::new();
    s.read_to_end(&mut buf).map_err(|e| e.to_string())?;
    Ok(buf)
}

/// 원본 HWP(바이트)와 고친 문서로 새 HWP를 만든다
pub fn write(original: &[u8], doc: &FlowDocument, images: ImageSource) -> Result<Vec<u8>, String> {
    let mut cfb = cfb::CompoundFile::open(Cursor::new(original)).map_err(|_| "원본 HWP를 열 수 없습니다.".to_string())?;
    let file_header = read_stream(&mut cfb, "/FileHeader")?;
    let flags = u32_at(&file_header, 36);
    if flags & 4 != 0 {
        return Err("배포용 문서는 저장할 수 없습니다.".into());
    }
    if flags & 2 != 0 {
        return Err("암호가 걸린 문서는 저장할 수 없습니다.".into());
    }
    let compressed = flags & 1 != 0;
    let unpack = |d: Vec<u8>| if compressed { inflate(&d) } else { Ok(d) };
    let pack = |d: &[u8]| if compressed { deflate(d) } else { Ok(d.to_vec()) };

    let mut parts = vec![unpack(read_stream(&mut cfb, "/DocInfo")?)?];
    for i in 0..doc.sections.len() {
        parts.push(unpack(read_stream(&mut cfb, &format!("/BodyText/Section{i}"))?)?);
    }
    if cfb.is_stream(&format!("/BodyText/Section{}", doc.sections.len())) {
        return Err("구역 수가 원본과 달라 저장할 수 없습니다.".into());
    }
    let recs = parts.iter().map(|p| rec_list(p)).collect::<Result<Vec<_>, _>>()?;

    // 편집으로 넣은 그림: 기존 BIN_DATA 뒤 번호와 새 BinData 스트림 번호를 붙인다
    let info = &parts[0];
    let bin_recs: Vec<&Rec> = recs[0].iter().filter(|r| r.tag == TAG_BIN_DATA).collect();
    let mut next_storage = bin_recs.iter().map(|r| u16_at(&info[r.data_start..r.end], 2)).max().unwrap_or(0);
    let mut new_bins: Vec<NewBin> = Vec::new();
    for image in new_pictures(doc) {
        let Some((mime, bytes)) = doc.images.get(&image).and_then(|v| images(v)) else {
            return Err("넣은 그림을 찾을 수 없습니다. 그림을 다시 넣어 주세요.".into());
        };
        let size = imagesize::blob_size(&bytes).map_err(|_| "그림 크기를 알 수 없습니다.".to_string())?;
        next_storage += 1;
        new_bins.push(NewBin {
            image,
            bin_id: (bin_recs.len() + new_bins.len() + 1) as u16,
            storage_id: next_storage,
            ext: match mime.as_str() {
                "image/jpeg" => "jpg",
                "image/gif" => "gif",
                "image/bmp" => "bmp",
                _ => "png",
            },
            bytes,
            px: (size.width as u32, size.height as u32),
        });
    }

    let mut ctx = Ctx { parts: &parts, recs: &recs, doc, extras: Vec::new(), new_bins: &new_bins, next_field: std::cell::Cell::new(0x6D00_0000) };
    ctx.extras = ctx.header_footer_lists()?;

    let mut streams: Vec<(String, Vec<u8>)> = vec![("/DocInfo".into(), pack(&write_doc_info(&ctx)?)?)];
    let mut added_streams: Vec<(String, Vec<u8>)> = Vec::new();
    for b in &new_bins {
        added_streams.push((format!("/BinData/BIN{:04X}.{}", b.storage_id, b.ext), pack(&b.bytes)?));
    }
    for (i, section) in doc.sections.iter().enumerate() {
        let mut bytes = ctx.paragraphs_bytes(&section.paragraphs, 0)?;
        patch_page_def(&mut bytes, &section.page)?;
        streams.push((format!("/BodyText/Section{i}"), pack(&bytes)?));
    }

    // 원본 복합 파일의 저장소 · 스트림을 같은 순서로 옮기고, 바꾼 스트림만 갈아 끼운다
    // 한글이 만드는 HWP 처럼 OLE 판 3 (섹터 512) 으로 — create 의 기본값은 판 4 (4096) 다
    let mut out = cfb::CompoundFile::create_with_version(cfb::Version::V3, Cursor::new(Vec::new())).map_err(|e| e.to_string())?;
    let entries: Vec<(String, bool)> = cfb
        .walk()
        .filter(|e| !e.is_root())
        .map(|e| (e.path().to_string_lossy().replace('\\', "/"), e.is_storage()))
        .collect();
    for (path, is_storage) in entries {
        if is_storage {
            out.create_storage(&path).map_err(|e| format!("{path}: {e}"))?;
            continue;
        }
        let data = match streams.iter().find(|(p, _)| *p == path) {
            Some((_, d)) => d.clone(),
            None => read_stream(&mut cfb, &path)?,
        };
        let mut s = out.create_stream(&path).map_err(|e| format!("{path}: {e}"))?;
        s.write_all(&data).map_err(|e| e.to_string())?;
    }
    // 새 그림 스트림 (그림 저장소가 없던 문서면 만든다)
    if !added_streams.is_empty() && !out.is_storage("/BinData") {
        out.create_storage("/BinData").map_err(|e| e.to_string())?;
    }
    for (path, data) in &added_streams {
        let mut s = out.create_stream(path).map_err(|e| format!("{path}: {e}"))?;
        s.write_all(data).map_err(|e| e.to_string())?;
    }
    out.flush().map_err(|e| e.to_string())?;
    Ok(out.into_inner().into_inner())
}

struct Ctx<'a> {
    /// 0 = DocInfo, 1.. = 구역 (풀어 둔 스트림)
    parts: &'a [Vec<u8>],
    recs: &'a [Vec<Rec>],
    doc: &'a FlowDocument,
    new_bins: &'a [NewBin],
    /// 고친 머리말 · 꼬리말 목록 (원본 위치, 새 바이트)
    extras: Vec<(Src, Vec<u8>)>,
    /// 새 하이퍼링크 필드 번호
    next_field: std::cell::Cell<u32>,
}

impl Ctx<'_> {
    fn part(&self, src: Src) -> usize {
        (src.part & !INLINE_CTRL) as usize
    }

    fn slice(&self, src: Src) -> Result<&[u8], String> {
        self.parts
            .get(self.part(src))
            .and_then(|p| p.get(src.start as usize..src.end as usize))
            .ok_or_else(|| "원본 위치가 맞지 않습니다.".to_string())
    }

    /// part 스트림에서 start에 시작하는 레코드 번호
    fn rec_at(&self, part: usize, start: u32) -> Option<usize> {
        let recs = self.recs.get(part)?;
        recs.binary_search_by_key(&(start as usize), |r| r.start).ok()
    }

    fn header_footer_lists(&self) -> Result<Vec<(Src, Vec<u8>)>, String> {
        let mut out: Vec<(Src, Vec<u8>)> = Vec::new();
        for section in &self.doc.sections {
            for hf in section.headers.iter().chain(&section.footers) {
                let Some(list) = hf.list else { continue };
                if out.iter().any(|(r, _)| *r == list) || hf.paragraphs.iter().all(clean_paragraph) {
                    continue;
                }
                out.push((list, self.list_bytes(list, &hf.paragraphs)?));
            }
        }
        Ok(out)
    }

    fn has_extras(&self, src: Src) -> bool {
        self.extras.iter().any(|(r, _)| r.part == src.part && r.start >= src.start && r.end <= src.end)
    }

    /// src 범위를 옮기며 안쪽 범위들을 바꿔 끼운다 (고친 머리말 · 꼬리말 목록도 함께)
    fn splice(&self, src: Src, mut reps: Vec<(Src, Vec<u8>)>) -> Result<Vec<u8>, String> {
        for (r, bytes) in &self.extras {
            if !reps.iter().any(|(o, _)| o.part == r.part && o.start < r.end && r.start < o.end) {
                reps.push((*r, bytes.clone()));
            }
        }
        reps.retain(|(r, _)| r.part == src.part && r.start >= src.start && r.end <= src.end);
        reps.sort_by_key(|(r, _)| r.start);
        let text = &self.parts[self.part(src)];
        let mut out = Vec::new();
        let mut at = src.start as usize;
        for (r, bytes) in reps {
            if (r.start as usize) < at {
                return Err("바꿔 끼울 범위가 겹칩니다.".into());
            }
            out.extend_from_slice(&text[at..r.start as usize]);
            out.extend_from_slice(&bytes);
            at = r.end as usize;
        }
        out.extend_from_slice(&text[at..src.end as usize]);
        Ok(out)
    }

    fn paragraphs_bytes(&self, paragraphs: &[Paragraph], level: u16) -> Result<Vec<u8>, String> {
        let mut out = Vec::new();
        let count = paragraphs.len().max(1);
        if paragraphs.is_empty() {
            // 목록에는 문단이 하나는 있어야 한다
            out.extend(self.regenerate(&Paragraph::new(0, 0, false, vec![]), level, true)?);
        }
        for (i, p) in paragraphs.iter().enumerate() {
            out.extend(self.paragraph_bytes(p, level, i + 1 == count)?);
        }
        Ok(out)
    }

    fn paragraph_bytes(&self, p: &Paragraph, level: u16, last: bool) -> Result<Vec<u8>, String> {
        match p.src {
            Some(src) if !p.dirty && src.part & INLINE_CTRL == 0 => {
                let mut bytes = if clean_paragraph(p) && !self.has_extras(src) {
                    self.slice(src)?.to_vec()
                } else {
                    let mut reps = Vec::new();
                    for inline in &p.inlines {
                        if let (Some(r), false) = (inline_src(inline), clean_inline(inline)) {
                            reps.push((r, self.object_bytes(inline)?));
                        }
                    }
                    self.splice(src, reps)?
                };
                mark_last(&mut bytes, last);
                Ok(bytes)
            }
            _ => self.regenerate(p, level, last),
        }
    }

    /// 문단 목록: 목록 머리(LIST_HEADER)의 문단 수를 고치고 문단들을 잇는다
    fn list_bytes(&self, list: Src, paragraphs: &[Paragraph]) -> Result<Vec<u8>, String> {
        let part = self.part(list);
        let i = self.rec_at(part, list.start).ok_or("목록 머리를 찾을 수 없습니다.")?;
        let r = self.recs[part][i];
        let mut data = self.parts[part][r.data_start..r.end].to_vec();
        put_u32(&mut data, 0, paragraphs.len().max(1) as u32);
        let mut out = record(r.tag, r.level, &data);
        out.extend(self.paragraphs_bytes(paragraphs, r.level)?);
        Ok(out)
    }

    /// 개체 컨트롤 레코드들 (컨트롤 머리 깊이 level). 새 개체는 새로 쓴다.
    fn object_bytes_at(&self, inline: &Inline, level: u16) -> Result<Vec<u8>, String> {
        match inline {
            Inline::Table(t) if t.src.is_none() || t.dirty => self.table_bytes(t, level),
            Inline::Note { src: None, endnote, paragraphs, .. } => self.note_bytes(*endnote, paragraphs, level),
            Inline::Shape(sh @ Shape { kind: ShapeKind::Picture { image, .. }, src: None, .. }) => {
                let bin = self.new_bins.iter().find(|b| b.image == *image).ok_or("넣은 그림을 찾을 수 없습니다.")?;
                Ok(picture_bytes(sh, bin, level))
            }
            Inline::AutoNumber { src: None, kind, format, number, prefix, suffix, .. } => {
                let mut d = vec![0u8; 16];
                put_u32(&mut d, 0, CTRL_AUTO_NUMBER);
                let kind = match kind {
                    // 전체 쪽 수는 HWP 자동 번호에 없어 쪽 번호로 둔다
                    AutoNumberKind::Page | AutoNumberKind::TotalPages => 0,
                    AutoNumberKind::Footnote => 1,
                    AutoNumberKind::Endnote => 2,
                    AutoNumberKind::Picture => 3,
                    AutoNumberKind::Table => 4,
                    AutoNumberKind::Equation => 5,
                };
                put_u32(&mut d, 4, kind | (number_format_code(*format) << 4));
                put_u16(&mut d, 8, *number as u16);
                put_u16(&mut d, 12, prefix.encode_utf16().next().unwrap_or(0));
                put_u16(&mut d, 14, suffix.encode_utf16().next().unwrap_or(0));
                Ok(record(TAG_CTRL_HEADER, level, &d))
            }
            _ => self.object_bytes(inline),
        }
    }

    /// 원본에 있는 개체 컨트롤 레코드들. 안쪽 문단 목록을 바꿔 끼운다.
    fn object_bytes(&self, inline: &Inline) -> Result<Vec<u8>, String> {
        let Some(src) = inline_src(inline) else {
            return Err("새로 넣은 그림은 아직 HWP로 저장할 수 없습니다. HWPX로 저장해 주세요.".into());
        };
        let mut reps = Vec::new();
        match inline {
            Inline::Table(t) => {
                if t.dirty {
                    let level = self.rec_at(self.part(src), src.start).map(|k| self.recs[self.part(src)][k].level).unwrap_or(1);
                    return self.table_bytes(t, level);
                }
                for cell in t.rows.iter().flatten() {
                    if let Some(list) = cell.list {
                        if !cell.paragraphs.iter().all(clean_paragraph) || cell.dirty {
                            reps.push((list, self.list_bytes(list, &cell.paragraphs)?));
                        }
                    }
                }
                if let Some(caption) = &t.caption {
                    self.paragraph_reps(&caption.paragraphs, &mut reps)?;
                }
            }
            Inline::Shape(s) => self.shape_reps(s, &mut reps)?,
            Inline::Note { paragraphs, list: Some(list), .. } => {
                if !paragraphs.iter().all(clean_paragraph) {
                    reps.push((*list, self.list_bytes(*list, paragraphs)?));
                }
            }
            Inline::Note { paragraphs, .. } => self.paragraph_reps(paragraphs, &mut reps)?,
            _ => {}
        }
        self.splice(src, reps)
    }

    fn shape_reps(&self, shape: &Shape, reps: &mut Vec<(Src, Vec<u8>)>) -> Result<(), String> {
        if let Some(text) = &shape.text {
            if let (Some(list), false) = (text.list, text.paragraphs.iter().all(clean_paragraph)) {
                reps.push((list, self.list_bytes(list, &text.paragraphs)?));
            }
        }
        if let Some(caption) = &shape.caption {
            self.paragraph_reps(&caption.paragraphs, reps)?;
        }
        if let ShapeKind::Group { children } = &shape.kind {
            for c in children {
                self.shape_reps(c, reps)?;
            }
        }
        Ok(())
    }

    fn paragraph_reps(&self, paragraphs: &[Paragraph], reps: &mut Vec<(Src, Vec<u8>)>) -> Result<(), String> {
        let count = paragraphs.len();
        for (i, p) in paragraphs.iter().enumerate() {
            if let (Some(src), false) = (p.src, clean_paragraph(p)) {
                let level = self.rec_at(self.part(src), src.start).map(|k| self.recs[self.part(src)][k].level).unwrap_or(0);
                reps.push((src, self.paragraph_bytes(p, level, i + 1 == count)?));
            }
        }
        Ok(())
    }

    /// 문서 안 첫 레코드(견본): 컨트롤 id가 ctrl인 컨트롤 머리, 또는 태그가 tag인 레코드
    fn sample_record(&self, tag: u16, ctrl: Option<u32>) -> Option<Vec<u8>> {
        for part in 1..self.parts.len() {
            for r in &self.recs[part] {
                let d = &self.parts[part][r.data_start..r.end];
                if r.tag == tag && ctrl.is_none_or(|c| u32_at(d, 0) == c) {
                    return Some(d.to_vec());
                }
            }
        }
        None
    }

    /// 표 (새 표 · 줄 · 칸을 바꾼 표)를 컨트롤 머리 · 표 · 칸 목록으로 쓴다
    fn table_bytes(&self, t: &Table, level: u16) -> Result<Vec<u8>, String> {
        let rows = t.rows.len();
        let cols = t.col_widths.len().max(1);
        let height: i32 = t
            .rows
            .iter()
            .map(|row| row.iter().filter(|c| c.row_span <= 1).map(|c| c.height).max().unwrap_or(1000))
            .sum();
        let fill = t.border_fill.unwrap_or(1) as u16;

        // 원본 표가 있으면 그 레코드를, 없으면 문서의 다른 표를, 그것도 없으면 사양 기본값을 바탕으로
        let original = t.src.and_then(|src| {
            let part = self.part(src);
            let i = self.rec_at(part, src.start)?;
            Some((part, i))
        });
        let mut head = match original {
            Some((part, i)) => self.parts[part][self.recs[part][i].data_start..self.recs[part][i].end].to_vec(),
            None => self.sample_record(TAG_CTRL_HEADER, Some(CTRL_TABLE)).unwrap_or_else(|| {
                let mut d = vec![0u8; 44];
                put_u32(&mut d, 4, 0x082A_2211);
                for k in 0..4 {
                    put_u16(&mut d, 28 + k * 2, 283);
                }
                d
            }),
        };
        put_u32(&mut head, 0, CTRL_TABLE);
        put_i32(&mut head, 16, t.width);
        put_i32(&mut head, 20, height);
        if original.is_none() {
            // 새 표는 글자처럼 취급 (화면 모델과 같게)
            let attr = u32_at(&head, 4);
            put_u32(&mut head, 4, attr | 1);
        }
        let mut out = record(TAG_CTRL_HEADER, level, &head);

        // 원본 표의 캡션 목록(표 레코드 앞)은 그대로 옮긴다
        let (table_base, first_cell_lh) = match original {
            Some((part, i)) => {
                let recs = &self.recs[part];
                let kids = child_indices(recs, i);
                let table_at = kids.iter().position(|&k| recs[k].tag == TAG_TABLE).ok_or("표 레코드가 없습니다.")?;
                if table_at > 0 {
                    let from = recs[kids[0]].start;
                    let to = recs[kids[table_at]].start;
                    let mut reps = Vec::new();
                    if let Some(caption) = &t.caption {
                        self.paragraph_reps(&caption.paragraphs, &mut reps)?;
                    }
                    out.extend(self.splice(Src { part: part as u32, start: from as u32, end: to as u32 }, reps)?);
                }
                let tr = recs[kids[table_at]];
                let lh = kids.iter().find(|&&k| recs[k].tag == TAG_LIST_HEADER && recs[k].start > tr.start).map(|&k| {
                    let r = recs[k];
                    self.parts[part][r.data_start..r.end].to_vec()
                });
                (Some(self.parts[part][tr.data_start..tr.end].to_vec()), lh)
            }
            None => (self.sample_record(TAG_TABLE, None), None),
        };
        let base = table_base.unwrap_or_else(|| {
            let mut d = vec![0u8; 18];
            put_u32(&mut d, 0, 0x0000_0006);
            put_u16(&mut d, 10, 510);
            put_u16(&mut d, 12, 510);
            put_u16(&mut d, 14, 141);
            put_u16(&mut d, 16, 141);
            d
        });
        let mut table = base[..18.min(base.len())].to_vec();
        table.resize(18, 0);
        let attr = u32_at(&table, 0);
        put_u32(&mut table, 0, if t.repeat_rows > 0 { attr | 4 } else { attr & !4 });
        put_u16(&mut table, 4, rows as u16);
        put_u16(&mut table, 6, cols as u16);
        for row in &t.rows {
            table.extend_from_slice(&(row.len() as u16).to_le_bytes());
        }
        table.extend_from_slice(&fill.to_le_bytes());
        table.extend_from_slice(&0u16.to_le_bytes()); // 영역 속성 개수
        out.extend(record(TAG_TABLE, level + 1, &table));

        // 칸: 목록 머리(칸 속성) + 문단들
        let cell_template = first_cell_lh.or_else(|| self.sample_cell_list_header());
        let mut taken = vec![vec![false; cols]; rows];
        for (r, row) in t.rows.iter().enumerate() {
            let mut c = 0;
            for cell in row {
                while c < cols && taken[r][c] {
                    c += 1;
                }
                let (cs, rs) = (cell.col_span.max(1) as usize, cell.row_span.max(1) as usize);
                for rr in r..(r + rs).min(rows) {
                    for cc in c..(c + cs).min(cols) {
                        taken[rr][cc] = true;
                    }
                }
                let width: i32 = t.col_widths.iter().skip(c).take(cs).sum();
                let mut lh = cell
                    .list
                    .and_then(|list| {
                        let part = self.part(list);
                        let k = self.rec_at(part, list.start)?;
                        let rec = self.recs[part][k];
                        Some(self.parts[part][rec.data_start..rec.end].to_vec())
                    })
                    .or_else(|| cell_template.clone())
                    .unwrap_or_else(|| vec![0u8; 46]);
                lh.resize(lh.len().max(38), 0);
                let mut attr = u32_at(&lh, 4);
                attr = set_bits(attr, 5, 6, match cell.v_align {
                    VAlign::Top => 0,
                    VAlign::Middle => 1,
                    VAlign::Bottom => 2,
                });
                attr |= 1 << 16; // 칸 여백 따로 지정
                attr = set_bits(attr, 18, 18, (r < t.repeat_rows) as u32);
                put_u32(&mut lh, 0, cell.paragraphs.len().max(1) as u32);
                put_u32(&mut lh, 4, attr);
                put_u16(&mut lh, 8, c as u16);
                put_u16(&mut lh, 10, r as u16);
                put_u16(&mut lh, 12, cs as u16);
                put_u16(&mut lh, 14, rs as u16);
                put_i32(&mut lh, 16, width);
                put_i32(&mut lh, 20, cell.height);
                let [top, right, bottom, left] = cell.padding;
                put_u16(&mut lh, 24, left as u16);
                put_u16(&mut lh, 26, right as u16);
                put_u16(&mut lh, 28, top as u16);
                put_u16(&mut lh, 30, bottom as u16);
                put_u16(&mut lh, 32, cell.border_fill.map(|f| f as u16).unwrap_or(fill));
                put_i32(&mut lh, 34, width);
                out.extend(record(TAG_LIST_HEADER, level + 1, &lh));
                let paras: Vec<Paragraph> = cell
                    .paragraphs
                    .iter()
                    .map(|p| {
                        let mut q = p.clone();
                        q.page_break = false;
                        q
                    })
                    .collect();
                out.extend(self.paragraphs_bytes(&paras, level + 1)?);
                c += cs;
            }
        }
        Ok(out)
    }

    fn sample_cell_list_header(&self) -> Option<Vec<u8>> {
        for part in 1..self.parts.len() {
            let recs = &self.recs[part];
            for (i, r) in recs.iter().enumerate() {
                if r.tag == TAG_TABLE {
                    if let Some(lh) = recs[i + 1..].iter().find(|x| x.tag == TAG_LIST_HEADER && x.level == r.level) {
                        return Some(self.parts[part][lh.data_start..lh.end].to_vec());
                    }
                }
            }
        }
        None
    }

    /// 새 각주 · 미주: 컨트롤 머리(번호 · 앞뒤 장식 · 번호 모양) + 목록 머리 + 문단들
    fn note_bytes(&self, endnote: bool, paragraphs: &[Paragraph], level: u16) -> Result<Vec<u8>, String> {
        let id = if endnote { CTRL_ENDNOTE } else { CTRL_FOOTNOTE };
        let mut head = self.sample_record(TAG_CTRL_HEADER, Some(id)).unwrap_or_else(|| vec![0u8; 20]);
        put_u32(&mut head, 0, id);
        if head.len() >= 12 {
            put_u16(&mut head, 10, if endnote { '.' as u16 } else { ')' as u16 });
        }
        let mut out = record(TAG_CTRL_HEADER, level, &head);
        let mut lh = vec![0u8; 16];
        put_u32(&mut lh, 0, paragraphs.len().max(1) as u32);
        out.extend(record(TAG_LIST_HEADER, level + 1, &lh));
        out.extend(self.paragraphs_bytes(paragraphs, level + 1)?);
        Ok(out)
    }

    /// 컨트롤의 글자 레코드 표현 (8글자). 원본 문단의 글자 레코드에서 그 컨트롤 자리를 찾아 옮긴다.
    fn ctrl_units(&self, src: Src) -> Result<[u16; 8], String> {
        let part = self.part(src);
        let recs = &self.recs[part];
        let j = self.rec_at(part, src.start).ok_or("컨트롤을 찾을 수 없습니다.")?;
        let level = recs[j].level;
        let parent = (0..j).rev().find(|&k| recs[k].level + 1 == level && recs[k].tag == TAG_PARA_HEADER).ok_or("컨트롤의 문단을 찾을 수 없습니다.")?;
        let data = &self.parts[part];
        let kids = child_indices(recs, parent);
        let ordinal = kids.iter().filter(|&&k| recs[k].tag == TAG_CTRL_HEADER).position(|&k| k == j).ok_or("컨트롤 순서를 찾을 수 없습니다.")?;
        let text = kids.iter().find(|&&k| recs[k].tag == TAG_PARA_TEXT).ok_or("문단 글자가 없습니다.")?;
        let units: Vec<u16> = data[recs[*text].data_start..recs[*text].end].chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
        let mut k = 0;
        let mut seen = 0;
        while k < units.len() {
            let code = units[k];
            if code > 31 || matches!(code, 0 | 10 | 13 | 24..=31) {
                k += 1;
                continue;
            }
            if is_extended(code) {
                if seen == ordinal {
                    let mut out = [0u16; 8];
                    out.copy_from_slice(units.get(k..k + 8).ok_or("컨트롤 글자가 잘렸습니다.")?);
                    return Ok(out);
                }
                seen += 1;
            }
            k += 8;
        }
        Err("컨트롤 글자를 찾을 수 없습니다.".into())
    }

    /// 원본 조각이 하이퍼링크 필드 시작(컨트롤 레코드) · 끝(인라인 컨트롤 4)인가
    fn field_mark(&self, inline: &Inline) -> FieldMark {
        let Inline::Hidden { src, .. } = inline else { return FieldMark::Other };
        let Ok(bytes) = self.slice(*src) else { return FieldMark::Other };
        if src.part & INLINE_CTRL != 0 {
            return if u16_at(bytes, 0) == 4 { FieldMark::End } else { FieldMark::Other };
        }
        let data = &bytes[record_head_len(bytes).min(bytes.len())..];
        if data.len() < 11 || u32_at(data, 0) != FIELD_HYPERLINK {
            return FieldMark::Other;
        }
        let url = field_command(data).map(|(c, _)| c.split(';').next().unwrap_or("").replace("\\:", ":")).unwrap_or_default();
        let lower = url.to_ascii_lowercase();
        FieldMark::Begin((lower.starts_with("http://") || lower.starts_with("https://") || lower.starts_with("mailto:")).then_some(url))
    }

    /// 고친 문단을 새로 쓴다
    fn regenerate(&self, p: &Paragraph, level: u16, last: bool) -> Result<Vec<u8>, String> {
        // 문단 머리: 원본이 있으면 그것을, 없으면 같은 문서의 첫 문단 머리를 바탕으로
        let (mut head, line_seg) = match p.src.filter(|s| s.part & INLINE_CTRL == 0) {
            Some(src) => {
                let part = self.part(src);
                let i = self.rec_at(part, src.start).ok_or("문단을 찾을 수 없습니다.")?;
                let r = self.recs[part][i];
                let seg = child_indices(&self.recs[part], i)
                    .into_iter()
                    .find(|&k| self.recs[part][k].tag == TAG_PARA_LINE_SEG)
                    .map(|k| self.parts[part][self.recs[part][k].data_start..self.recs[part][k].end].to_vec());
                (self.parts[part][r.data_start..r.end].to_vec(), seg)
            }
            None => (self.template_header(), None),
        };

        let mut units: Vec<u16> = Vec::new();
        let mut shapes: Vec<(u32, u32)> = Vec::new();
        let mut ctrls: Vec<u8> = Vec::new();
        let mut mask: u32 = 0;
        let mut style_now = p.char_style;
        // 형광펜 영역 (시작, 끝, 색)
        let mut marks: Vec<(u32, u32, String)> = Vec::new();
        let set_style = |shapes: &mut Vec<(u32, u32)>, pos: usize, style: u32| {
            if shapes.last().map(|s| s.1) != Some(style) {
                if shapes.last().is_some_and(|s| s.0 == pos as u32) {
                    shapes.pop();
                }
                if shapes.last().map(|s| s.1) != Some(style) {
                    shapes.push((pos as u32, style));
                }
            }
        };

        // 하이퍼링크: 원본 필드는 그대로 두되 지우거나 주소를 바꾼 것은 고치고, 새로 단 링크는 필드를 만든다
        let plan = link_plan(&p.inlines, |x| self.field_mark(x));
        let mut open_link: Option<String> = None;
        for (k, inline) in p.inlines.iter().enumerate() {
            let want = wanted_link(inline, plan.covered[k], open_link.as_deref()).map(String::from);
            if want != open_link {
                let style = match inline {
                    Inline::Text { style, .. } | Inline::Tab { style } => *style,
                    _ => style_now,
                };
                if open_link.take().is_some() {
                    set_style(&mut shapes, units.len(), style_now);
                    units.extend_from_slice(&FIELD_END_UNITS);
                    mask |= 1 << 4;
                }
                if let Some(url) = want {
                    let id = self.next_field.get();
                    self.next_field.set(id + 1);
                    set_style(&mut shapes, units.len(), style);
                    units.extend_from_slice(&ctrl_text(3, FIELD_HYPERLINK));
                    mask |= 1 << 3;
                    ctrls.extend(record(TAG_CTRL_HEADER, level + 1, &hyperlink_record(&url, id, None)));
                    open_link = Some(url);
                }
            }
            match inline {
                Inline::Hidden { src, .. } if plan.acts[k] != LinkAct::Keep => {
                    if let LinkAct::Retarget(url) = &plan.acts[k] {
                        let bytes = self.slice(*src)?;
                        let data = &bytes[record_head_len(bytes)..];
                        set_style(&mut shapes, units.len(), style_now);
                        units.extend_from_slice(&ctrl_text(3, FIELD_HYPERLINK));
                        mask |= 1 << 3;
                        ctrls.extend(record(TAG_CTRL_HEADER, level + 1, &hyperlink_record(url, 0, Some(data))));
                    }
                }
                Inline::Text { style, text, mark, .. } => {
                    style_now = *style;
                    set_style(&mut shapes, units.len(), *style);
                    let start = units.len() as u32;
                    for u in text.encode_utf16() {
                        match u {
                            // 묶음 빈칸 · 고정폭 빈칸은 글자 컨트롤로
                            0x00A0 => units.push(30),
                            0x3000 => units.push(31),
                            _ => units.push(u),
                        }
                    }
                    if let Some(color) = mark {
                        let end = units.len() as u32;
                        match marks.last_mut() {
                            Some(last) if last.1 == start && &last.2 == color => last.1 = end,
                            _ => marks.push((start, end, color.clone())),
                        }
                    }
                }
                Inline::Tab { style } => {
                    style_now = *style;
                    set_style(&mut shapes, units.len(), *style);
                    units.extend_from_slice(&[9, 0, 0, 0, 0, 0, 0, 9]);
                    mask |= 1 << 9;
                }
                Inline::LineBreak => {
                    set_style(&mut shapes, units.len(), style_now);
                    units.push(10);
                    mask |= 1 << 10;
                }
                Inline::Hidden { src, .. } if src.part & INLINE_CTRL != 0 => {
                    set_style(&mut shapes, units.len(), style_now);
                    let bytes = self.slice(*src)?;
                    let code = u16_at(bytes, 0);
                    units.extend(bytes.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])));
                    mask |= 1 << code.min(31);
                }
                other => {
                    set_style(&mut shapes, units.len(), object_style(other).unwrap_or(style_now));
                    let ctrl = match (other, inline_src(other)) {
                        // 새로 만든 개체: 컨트롤 글자를 새로 쓴다
                        (Inline::Table(_), None) => ctrl_text(11, CTRL_TABLE),
                        (Inline::Note { endnote, .. }, None) => ctrl_text(17, if *endnote { CTRL_ENDNOTE } else { CTRL_FOOTNOTE }),
                        (Inline::AutoNumber { .. }, None) => ctrl_text(18, CTRL_AUTO_NUMBER),
                        (Inline::Shape(Shape { kind: ShapeKind::Picture { .. }, .. }), None) => ctrl_text(11, CTRL_GSO),
                        (_, Some(src)) => self.ctrl_units(src)?,
                        _ => return Err("새로 넣은 그림은 아직 HWP로 저장할 수 없습니다. HWPX로 저장해 주세요.".into()),
                    };
                    mask |= 1 << ctrl[0].min(31);
                    units.extend_from_slice(&ctrl);
                    ctrls.extend(self.object_bytes_at(other, level + 1)?);
                }
            }
        }
        if open_link.is_some() {
            set_style(&mut shapes, units.len(), style_now);
            units.extend_from_slice(&FIELD_END_UNITS);
            mask |= 1 << 4;
        }
        units.push(13);
        if shapes.is_empty() {
            shapes.push((0, p.char_style));
        }

        let style_break = self.doc.para_styles.get(&p.style).is_some_and(|s| s.page_break_before);
        put_u32(&mut head, 0, units.len() as u32 | if last { LAST_IN_LIST } else { 0 });
        put_u32(&mut head, 4, mask);
        put_u16(&mut head, 8, p.style as u16);
        if let Some(b) = head.get_mut(11) {
            *b = if p.page_break && !style_break { *b | 0b0100 } else { *b & !0b0100 };
        }
        put_u16(&mut head, 12, shapes.len() as u16);
        put_u16(&mut head, 14, marks.len() as u16);
        put_u16(&mut head, 16, 1);

        let mut out = record(TAG_PARA_HEADER, level, &head);
        if units.len() > 1 {
            let text: Vec<u8> = units.iter().flat_map(|u| u.to_le_bytes()).collect();
            out.extend(record(TAG_PARA_TEXT, level + 1, &text));
        }
        let cs: Vec<u8> = shapes.iter().flat_map(|(pos, id)| [pos.to_le_bytes(), id.to_le_bytes()].concat()).collect();
        out.extend(record(TAG_PARA_CHAR_SHAPE, level + 1, &cs));
        // 줄 배치는 한글이 다시 계산한다. 첫 줄 하나만 (원본이 있으면 그 줄 높이로) 둔다.
        let mut seg = line_seg.map(|s| s[..s.len().min(36)].to_vec()).unwrap_or_else(default_line_seg);
        seg.resize(36, 0);
        put_u32(&mut seg, 0, 0);
        out.extend(record(TAG_PARA_LINE_SEG, level + 1, &seg));
        if !marks.is_empty() {
            let tags: Vec<u8> = marks
                .iter()
                .flat_map(|(a, b, color)| [a.to_le_bytes(), b.to_le_bytes(), ((RANGE_MARKPEN << 24) | colorref(color)).to_le_bytes()].concat())
                .collect();
            out.extend(record(TAG_PARA_RANGE_TAG, level + 1, &tags));
        }
        out.extend(ctrls);
        Ok(out)
    }

    /// 새 문단의 문단 머리 바탕: 첫 구역 첫 문단 머리
    fn template_header(&self) -> Vec<u8> {
        if let Some(r) = self.recs.get(1).and_then(|recs| recs.iter().find(|r| r.tag == TAG_PARA_HEADER)) {
            let mut d = self.parts[1][r.data_start..r.end].to_vec();
            // 구역 · 단 나눔 표시는 지운다
            if let Some(b) = d.get_mut(11) {
                *b = 0;
            }
            return d;
        }
        vec![0; 24]
    }
}

/// 문서에 새로 넣은 그림들 (원본 위치가 없는 그림 개체)
fn new_pictures(doc: &FlowDocument) -> Vec<String> {
    fn paras(ps: &[Paragraph], out: &mut Vec<String>) {
        for p in ps {
            for i in &p.inlines {
                match i {
                    Inline::Shape(Shape { kind: ShapeKind::Picture { image, .. }, src: None, .. }) if !out.contains(image) => out.push(image.clone()),
                    Inline::Table(t) => t.rows.iter().flatten().for_each(|c| paras(&c.paragraphs, out)),
                    Inline::Note { paragraphs, .. } => paras(paragraphs, out),
                    Inline::Shape(s) => {
                        if let Some(t) = &s.text {
                            paras(&t.paragraphs, out);
                        }
                    }
                    _ => {}
                }
            }
        }
    }
    let mut out = Vec::new();
    for s in &doc.sections {
        paras(&s.paragraphs, &mut out);
        for hf in s.headers.iter().chain(&s.footers) {
            paras(&hf.paragraphs, &mut out);
        }
    }
    out
}

/// 새 그림 개체: 개체 머리(글자처럼 취급) + 그리기 개체 공통 정보 + 그림 정보
fn picture_bytes(s: &Shape, bin: &NewBin, level: u16) -> Vec<u8> {
    let (w, h) = (s.width.max(1), s.height.max(1));
    let instance = 0x2000_0000 | (bin.bin_id as u32);

    let mut head = vec![0u8; 44];
    put_u32(&mut head, 0, CTRL_GSO);
    put_u32(&mut head, 4, 0x042A_2311);
    put_i32(&mut head, 16, w);
    put_i32(&mut head, 20, h);
    put_u32(&mut head, 36, instance);
    let mut out = record(TAG_CTRL_HEADER, level, &head);

    // 그리기 개체 공통: id 두 번, 묶음 안 위치, 크기, 회전 중심, 변환 행렬(이동 + 크기 · 회전 한 쌍, 모두 단위 행렬)
    let mut comp = vec![0u8; 196];
    put_u32(&mut comp, 0, SHAPE_PICTURE);
    put_u32(&mut comp, 4, SHAPE_PICTURE);
    put_u16(&mut comp, 18, 1);
    for at in [20, 28] {
        put_i32(&mut comp, at, w);
        put_i32(&mut comp, at + 4, h);
    }
    put_u32(&mut comp, 36, 0x2408_0000);
    put_i32(&mut comp, 42, w / 2);
    put_i32(&mut comp, 46, h / 2);
    put_u16(&mut comp, 50, 1);
    for m in 0..3 {
        let at = 52 + m * 48;
        comp[at..at + 8].copy_from_slice(&1f64.to_le_bytes());
        comp[at + 32..at + 40].copy_from_slice(&1f64.to_le_bytes());
    }
    out.extend(record(TAG_SHAPE_COMPONENT, level + 1, &comp));

    // 그림: 테두리 없음, 네 모서리, 자르기(원본 픽셀 × 75 = 자르지 않음), 그림 정보(BinData 번호)
    let mut pic = vec![0u8; 78];
    for (k, (x, y)) in [(0, 0), (w, 0), (w, h), (0, h)].into_iter().enumerate() {
        put_i32(&mut pic, 12 + k * 8, x);
        put_i32(&mut pic, 16 + k * 8, y);
    }
    put_i32(&mut pic, 52, (bin.px.0 * 75) as i32);
    put_i32(&mut pic, 56, (bin.px.1 * 75) as i32);
    put_u16(&mut pic, 71, bin.bin_id);
    put_u32(&mut pic, 74, instance);
    out.extend(record(TAG_SHAPE_PICTURE, level + 2, &pic));
    out
}

fn child_indices(recs: &[Rec], i: usize) -> Vec<usize> {
    let level = recs[i].level;
    let mut j = i + 1;
    let mut out = Vec::new();
    while j < recs.len() && recs[j].level > level {
        if recs[j].level == level + 1 {
            out.push(j);
        }
        j += 1;
    }
    out
}

fn default_line_seg() -> Vec<u8> {
    let mut s = vec![0u8; 36];
    put_i32(&mut s, 8, 1000); // 줄 높이
    put_i32(&mut s, 12, 1000); // 글자 높이
    put_i32(&mut s, 16, 850); // 기준선
    put_i32(&mut s, 20, 600); // 줄 간격
    put_u32(&mut s, 32, 0x0006_0000); // 첫 줄 · 마지막 줄
    s
}

/// 확장 컨트롤(뒤에 컨트롤 레코드가 따로 있는 8글자)
fn is_extended(code: u16) -> bool {
    matches!(code, 1 | 2 | 3 | 11 | 12 | 14..=18 | 21..=23)
}

/// 옮겨 쓴 문단의 "목록의 마지막 문단" 표시를 고친다
fn mark_last(bytes: &mut [u8], last: bool) {
    let head = u32_at(bytes, 0);
    let data = if (head >> 20) == 0xFFF { 8 } else { 4 };
    let n = u32_at(bytes, data);
    put_u32(bytes, data, if last { n | LAST_IN_LIST } else { n & !LAST_IN_LIST });
}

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

/// 번호 모양 → HWP 번호 모양 번호 (NumberFormat::from_hwp의 반대)
fn number_format_code(f: NumberFormat) -> u32 {
    match f {
        NumberFormat::Digit | NumberFormat::DigitZero => 0,
        NumberFormat::CircledDigit => 1,
        NumberFormat::RomanUpper => 2,
        NumberFormat::RomanLower => 3,
        NumberFormat::LatinUpper => 4,
        NumberFormat::LatinLower => 5,
        NumberFormat::CircledLatinUpper => 6,
        NumberFormat::CircledLatinLower => 7,
        NumberFormat::Hangul => 8,
        NumberFormat::CircledHangul => 9,
        NumberFormat::HangulJamo => 10,
        NumberFormat::CircledHangulJamo => 11,
        NumberFormat::HangulNumber => 12,
        NumberFormat::HanjaNumber => 13,
        NumberFormat::CircledHanjaNumber => 14,
    }
}

fn object_style(inline: &Inline) -> Option<u32> {
    match inline {
        Inline::Equation(e) => Some(e.style),
        Inline::AutoNumber { style, .. } | Inline::Note { style, .. } => Some(*style),
        _ => None,
    }
}

fn clean_paragraph(p: &Paragraph) -> bool {
    !p.dirty && p.src.is_some() && p.inlines.iter().all(clean_inline)
}

fn clean_inline(inline: &Inline) -> bool {
    match inline {
        Inline::Table(t) => {
            !t.dirty
                && t.src.is_some()
                && t.rows.iter().flatten().all(|c| !c.dirty && c.paragraphs.iter().all(clean_paragraph))
                && t.caption.as_ref().is_none_or(|c| c.paragraphs.iter().all(clean_paragraph))
        }
        Inline::Shape(s) => clean_shape(s),
        Inline::Note { paragraphs, src, .. } => src.is_some() && paragraphs.iter().all(clean_paragraph),
        _ => true,
    }
}

fn clean_shape(s: &Shape) -> bool {
    s.text.as_ref().is_none_or(|t| t.paragraphs.iter().all(clean_paragraph))
        && s.caption.as_ref().is_none_or(|c| c.paragraphs.iter().all(clean_paragraph))
        && match &s.kind {
            ShapeKind::Group { children } => children.iter().all(clean_shape),
            _ => true,
        }
}

// ───────── 편집 용지 ─────────

fn patch_page_def(bytes: &mut [u8], page: &Page) -> Result<(), String> {
    let recs = rec_list(bytes)?;
    let Some(r) = recs.iter().find(|r| r.tag == TAG_PAGE_DEF) else { return Ok(()) };
    let d = &mut bytes[r.data_start..r.end];
    let num = |d: &[u8], p: usize| u32_at(d, p) as i32;
    let (mut w, mut h) = (num(d, 0), num(d, 4));
    if u32_at(d, 36) & 1 == 1 && w < h {
        std::mem::swap(&mut w, &mut h);
    }
    let m = &page.margin;
    let margins = [m.left, m.right, m.top, m.bottom, m.header, m.footer];
    let same = w == page.width && h == page.height && margins.iter().enumerate().all(|(i, v)| num(d, 8 + i * 4) == *v);
    if same {
        return Ok(());
    }
    let landscape = page.width > page.height;
    let (pw, ph) = if landscape { (page.height, page.width) } else { (page.width, page.height) };
    put_i32(d, 0, pw);
    put_i32(d, 4, ph);
    for (i, v) in margins.iter().enumerate() {
        put_i32(d, 8 + i * 4, *v);
    }
    let attr = u32_at(d, 36);
    put_u32(d, 36, if landscape { attr | 1 } else { attr & !1 });
    Ok(())
}

// ───────── DocInfo ─────────

const LANGS: usize = 7;

fn write_doc_info(ctx: &Ctx) -> Result<Vec<u8>, String> {
    let doc = ctx.doc;
    let data = &ctx.parts[0];
    let recs = &ctx.recs[0];
    let rec_data = |r: &Rec| &data[r.data_start..r.end];

    // 언어별 글꼴 목록과 개수
    let id_map = recs.iter().find(|r| r.tag == TAG_ID_MAPPINGS).ok_or("DocInfo에 ID_MAPPINGS가 없습니다.")?;
    let counts: Vec<usize> = (0..LANGS).map(|i| u32_at(rec_data(id_map), 4 + i * 4) as usize).collect();
    let face_recs: Vec<&Rec> = recs.iter().filter(|r| r.tag == TAG_FACE_NAME).collect();
    let face_name = |r: &Rec| {
        let d = rec_data(r);
        let len = u16_at(d, 1) as usize;
        String::from_utf16_lossy(&(0..len).map(|i| u16_at(d, 3 + i * 2)).collect::<Vec<_>>())
    };
    let mut lang_faces: Vec<Vec<String>> = Vec::new();
    let mut at = 0;
    for &c in &counts {
        lang_faces.push(face_recs.iter().skip(at).take(c).map(|r| face_name(r)).collect());
        at += c;
    }
    let mut new_fonts: Vec<Vec<String>> = vec![Vec::new(); LANGS];
    let mut font_id = |lang: usize, face: &str| -> u16 {
        if let Some(i) = lang_faces[lang].iter().position(|f| f == face) {
            return i as u16;
        }
        if let Some(i) = new_fonts[lang].iter().position(|f| f == face) {
            return (lang_faces[lang].len() + i) as u16;
        }
        new_fonts[lang].push(face.to_string());
        (lang_faces[lang].len() + new_fonts[lang].len() - 1) as u16
    };

    // 문단 번호 정의: 편집으로 켠 목록은 같은 모양의 원본 정의를 다시 쓰고, 없으면 새로 더한다
    let numbering_datas: Vec<&[u8]> = recs.iter().filter(|r| r.tag == TAG_NUMBERING).map(|r| rec_data(r)).collect();
    let numbering_count = numbering_datas.len();
    let mut new_numberings: Vec<Vec<u8>> = Vec::new();
    let mut list_numbering: HashMap<String, u16> = HashMap::new();
    for style in doc.para_styles.values().filter(|s| s.src.is_none()) {
        let Some(r) = &style.list else { continue };
        if r.id == "outline" || list_numbering.contains_key(&r.id) {
            continue;
        }
        if let Some(n) = r.id.strip_prefix('n').and_then(|n| n.parse::<u16>().ok()) {
            list_numbering.insert(r.id.clone(), n);
            continue;
        }
        let Some(def) = doc.lists.get(&r.id) else { continue };
        let wanted = numbering_levels(def);
        let id = match numbering_datas.iter().position(|d| parse_numbering_levels(d).as_deref() == Some(&wanted[..])) {
            Some(i) => i + 1,
            None => {
                new_numberings.push(numbering_bytes(&wanted, numbering_datas.first().copied()));
                numbering_count + new_numberings.len()
            }
        };
        list_numbering.insert(r.id.clone(), id as u16);
    }

    let bullet_recs: Vec<&Rec> = recs.iter().filter(|r| r.tag == TAG_BULLET).collect();
    let mut bullet_chars: Vec<u16> = bullet_recs.iter().map(|r| u16_at(rec_data(r), 12)).collect();
    let bullets_before = bullet_chars.len();

    // 새 글자 모양
    let char_count = recs.iter().filter(|r| r.tag == TAG_CHAR_SHAPE).count();
    let mut new_chars: Vec<Vec<u8>> = Vec::new();
    for (k, (&id, style)) in doc.char_styles.iter().filter(|(_, s)| s.src.is_none()).enumerate() {
        if id as usize != char_count + k {
            return Err("글자 모양 번호가 이어지지 않아 HWP로 저장할 수 없습니다.".into());
        }
        let base_style = style.base.and_then(|b| doc.char_styles.get(&b)).ok_or("새 글자 모양의 바탕을 찾을 수 없습니다.")?;
        let base = ctx.slice(base_style.src.ok_or("바탕 글자 모양의 원본이 없습니다.")?)?;
        let mut d = base[record_head_len(base)..].to_vec();
        if style.fonts != base_style.fonts {
            if let Some(face) = style.fonts.last() {
                for lang in 0..LANGS {
                    let id = font_id(lang, face);
                    put_u16(&mut d, lang * 2, id);
                }
            }
        }
        patch_char_shape(&mut d, style);
        new_chars.push(d);
    }

    // 새 문단 모양
    let para_count = recs.iter().filter(|r| r.tag == TAG_PARA_SHAPE).count();
    let mut new_paras: Vec<Vec<u8>> = Vec::new();
    for (k, (&id, style)) in doc.para_styles.iter().filter(|(_, s)| s.src.is_none()).enumerate() {
        if id as usize != para_count + k {
            return Err("문단 모양 번호가 이어지지 않아 HWP로 저장할 수 없습니다.".into());
        }
        let base_style = style.base.and_then(|b| doc.para_styles.get(&b)).ok_or("새 문단 모양의 바탕을 찾을 수 없습니다.")?;
        let base = ctx.slice(base_style.src.ok_or("바탕 문단 모양의 원본이 없습니다.")?)?;
        let mut d = base[record_head_len(base)..].to_vec();
        patch_para_shape(&mut d, style);
        if style.bullet != base_style.bullet || style.list != base_style.list {
            let attr = u32_at(&d, 0);
            match (&style.list, &style.bullet) {
                (Some(r), _) => {
                    // 머리 종류(23~24비트): 1 개요 · 2 번호, 수준(25~27비트), 번호 정의 번호(30바이트)
                    let level = r.level.min(6);
                    if r.id == "outline" {
                        put_u32(&mut d, 0, set_bits(set_bits(attr, 23, 24, 1), 25, 27, level));
                    } else if let Some(&n) = list_numbering.get(&r.id) {
                        put_u32(&mut d, 0, set_bits(set_bits(attr, 23, 24, 2), 25, 27, level));
                        put_u16(&mut d, 30, n);
                    }
                }
                (None, Some(ch)) => {
                    let unit = ch.encode_utf16().next().unwrap_or(0x25CF);
                    let index = match bullet_chars.iter().position(|&c| c == unit) {
                        Some(i) => i,
                        None => {
                            bullet_chars.push(unit);
                            bullet_chars.len() - 1
                        }
                    };
                    put_u32(&mut d, 0, set_bits(set_bits(attr, 23, 24, 3), 25, 27, 0));
                    put_u16(&mut d, 30, index as u16 + 1);
                }
                (None, None) => put_u32(&mut d, 0, set_bits(attr, 23, 24, 0)),
            }
        }
        new_paras.push(d);
    }

    // 새 테두리/배경 (번호는 1부터)
    let fill_count = recs.iter().filter(|r| r.tag == TAG_BORDER_FILL).count();
    let mut new_fills: Vec<Vec<u8>> = Vec::new();
    for (k, (&id, fill)) in doc.border_fills.iter().filter(|(_, f)| f.src.is_none()).enumerate() {
        if id as usize != fill_count + 1 + k {
            continue;
        }
        new_fills.push(border_fill_bytes(fill));
    }

    // 원본 레코드를 차례로 옮기며 각 목록 끝에 새 항목을 끼운다
    let last_of = |tag: u16| recs.iter().rposition(|r| r.tag == tag);
    let last_char = last_of(TAG_CHAR_SHAPE);
    let last_para = last_of(TAG_PARA_SHAPE);
    let last_fill = last_of(TAG_BORDER_FILL);
    let last_bullet = last_of(TAG_BULLET);
    let last_numbering = last_of(TAG_NUMBERING);
    let first_bullet = recs.iter().position(|r| r.tag == TAG_BULLET);
    let first_para = recs.iter().position(|r| r.tag == TAG_PARA_SHAPE);
    // 언어별 글꼴 목록의 마지막 레코드 (그 뒤에 새 글꼴)
    let mut face_ends: Vec<Option<usize>> = vec![None; LANGS];
    {
        let face_indices: Vec<usize> = recs.iter().enumerate().filter(|(_, r)| r.tag == TAG_FACE_NAME).map(|(i, _)| i).collect();
        let mut at = 0;
        for (lang, &c) in counts.iter().enumerate() {
            if c > 0 {
                face_ends[lang] = face_indices.get(at + c - 1).copied();
            }
            at += c;
        }
    }
    let face_level = face_recs.first().map(|r| r.level).unwrap_or(1);
    let level_of = |i: Option<usize>, fallback: u16| i.map(|i| recs[i].level).unwrap_or(fallback);

    // 새 그림의 BIN_DATA: 속성(포함 · 문서 압축 설정 따름) · 스트림 번호 · 확장자
    let new_bin_recs: Vec<Vec<u8>> = ctx
        .new_bins
        .iter()
        .map(|b| {
            let mut d = Vec::new();
            d.extend_from_slice(&1u16.to_le_bytes());
            d.extend_from_slice(&b.storage_id.to_le_bytes());
            let ext: Vec<u16> = b.ext.encode_utf16().collect();
            d.extend_from_slice(&(ext.len() as u16).to_le_bytes());
            for u in ext {
                d.extend_from_slice(&u.to_le_bytes());
            }
            d
        })
        .collect();
    let bin_count = recs.iter().filter(|r| r.tag == TAG_BIN_DATA).count();
    let last_bin = last_of(TAG_BIN_DATA).or_else(|| recs.iter().position(|r| r.tag == TAG_ID_MAPPINGS));

    let mut out = Vec::with_capacity(data.len() + 1024);
    for (i, r) in recs.iter().enumerate() {
        // 번호 정의가 없던 문서는 글머리표(없으면 문단 모양) 목록 앞에 새 번호 정의를 둔다
        if last_numbering.is_none() && Some(i) == first_bullet.or(first_para) {
            for n in &new_numberings {
                out.extend(record(TAG_NUMBERING, r.level, n));
            }
        }
        // 글머리표가 하나도 없던 문서는 문단 모양 목록 앞에 새 글머리표를 둔다
        if last_bullet.is_none() && Some(i) == first_para {
            for &ch in &bullet_chars[bullets_before..] {
                out.extend(record(TAG_BULLET, r.level, &bullet_bytes(ch)));
            }
        }
        if r.tag == TAG_ID_MAPPINGS {
            let mut d = rec_data(r).to_vec();
            for (lang, fonts) in new_fonts.iter().enumerate() {
                put_u32(&mut d, 4 + lang * 4, (counts[lang] + fonts.len()) as u32);
            }
            put_u32(&mut d, 0, (bin_count + new_bin_recs.len()) as u32);
            put_u32(&mut d, 32, (fill_count + new_fills.len()) as u32);
            put_u32(&mut d, 36, (char_count + new_chars.len()) as u32);
            put_u32(&mut d, 44, (numbering_count + new_numberings.len()) as u32);
            put_u32(&mut d, 48, bullet_chars.len() as u32);
            put_u32(&mut d, 52, (para_count + new_paras.len()) as u32);
            out.extend(record(r.tag, r.level, &d));
        } else {
            out.extend_from_slice(&data[r.start..r.end]);
        }
        if Some(i) == last_bin {
            for b in &new_bin_recs {
                out.extend(record(TAG_BIN_DATA, r.level, b));
            }
        }
        for (lang, end) in face_ends.iter().enumerate() {
            if *end == Some(i) {
                for face in &new_fonts[lang] {
                    out.extend(record(TAG_FACE_NAME, r.level, &face_bytes(face)));
                }
            }
        }
        if Some(i) == last_fill {
            for f in &new_fills {
                out.extend(record(TAG_BORDER_FILL, r.level, f));
            }
        }
        if Some(i) == last_char {
            for c in &new_chars {
                out.extend(record(TAG_CHAR_SHAPE, r.level, c));
            }
        }
        if Some(i) == last_numbering {
            for n in &new_numberings {
                out.extend(record(TAG_NUMBERING, r.level, n));
            }
        }
        if Some(i) == last_bullet {
            for &ch in &bullet_chars[bullets_before..] {
                out.extend(record(TAG_BULLET, r.level, &bullet_bytes(ch)));
            }
        }
        if Some(i) == last_para {
            for p in &new_paras {
                out.extend(record(TAG_PARA_SHAPE, r.level, p));
            }
        }
    }
    // 원래 비어 있던 언어의 글꼴은 그 언어 자리를 찾기 어려워 쓰지 않는다 (한글 문서는 언어마다 글꼴이 있다)
    if new_fonts.iter().enumerate().any(|(l, f)| !f.is_empty() && face_ends[l].is_none()) {
        return Err("글꼴 목록이 비어 있는 언어가 있어 새 글꼴을 넣을 수 없습니다.".into());
    }
    let _ = (level_of(last_char, face_level), face_level);
    Ok(out)
}

fn record_head_len(bytes: &[u8]) -> usize {
    if (u32_at(bytes, 0) >> 20) == 0xFFF { 8 } else { 4 }
}

fn face_bytes(face: &str) -> Vec<u8> {
    let units: Vec<u16> = face.encode_utf16().collect();
    let mut d = vec![0u8]; // 속성: 대체 글꼴 · 글꼴 유형 정보 없음
    d.extend_from_slice(&(units.len() as u16).to_le_bytes());
    for u in units {
        d.extend_from_slice(&u.to_le_bytes());
    }
    d
}

/// 목록 정의 → 한글 번호 정의 수준 7개 (형식 문자열 "^1.", 번호 모양 번호, 시작 번호)
fn numbering_levels(def: &ListDef) -> Vec<(String, u32, u32)> {
    (0..7)
        .filter_map(|i| def.levels.get(i).or(def.levels.last()))
        .map(|l| (hwp_format(&l.text), number_format_code(l.format.unwrap_or(NumberFormat::Digit)), l.start.max(1)))
        .collect()
}

/// 번호 정의 레코드의 수준 7개 (모양이 같은지 견줄 때)
fn parse_numbering_levels(d: &[u8]) -> Option<Vec<(String, u32, u32)>> {
    let mut p = 0;
    let mut out = Vec::new();
    for _ in 0..7 {
        let len = d.get(p + 12..p + 14).map(|b| u16::from_le_bytes([b[0], b[1]]))? as usize;
        let units: Vec<u16> = d.get(p + 14..p + 14 + len * 2)?.chunks(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
        out.push((String::from_utf16_lossy(&units), (u32_at(d, p) >> 5) & 0xF, 1));
        p += 14 + len * 2;
    }
    let first = u16_at(d, p) as u32;
    if p + 2 + 28 <= d.len() {
        for (i, level) in out.iter_mut().enumerate() {
            level.2 = u32_at(d, p + 2 + i * 4).max(1);
        }
    } else {
        out[0].2 = first.max(1);
    }
    Some(out)
}

/// 새 번호 정의 레코드. 원본 정의가 있으면 그 수준 머리 · 뒤쪽 확장 자료를 본떠 문서 버전에 맞춘다.
fn numbering_bytes(levels: &[(String, u32, u32)], model: Option<&[u8]>) -> Vec<u8> {
    let mut d = Vec::new();
    let mut p = 0;
    for (format, code, _) in levels {
        // 수준 머리: 속성(5~8비트 번호 모양, 3비트 자동 내어쓰기) · 너비 보정 · 본문과의 거리(%) · 글자 모양(문단 따름)
        let mut head = match model.and_then(|m| m.get(p..p + 12)) {
            Some(h) => h.to_vec(),
            None => {
                let mut h = vec![0u8; 12];
                put_u32(&mut h, 0, 1 << 3);
                put_u16(&mut h, 6, 50);
                put_u32(&mut h, 8, 0xFFFF_FFFF);
                h
            }
        };
        let attr = u32_at(&head, 0);
        put_u32(&mut head, 0, (attr & !(0xF << 5)) | (code & 0xF) << 5);
        d.extend_from_slice(&head);
        let units: Vec<u16> = format.encode_utf16().collect();
        d.extend_from_slice(&(units.len() as u16).to_le_bytes());
        for u in units {
            d.extend_from_slice(&u.to_le_bytes());
        }
        if let Some(m) = model {
            let len = if p + 14 <= m.len() { u16_at(m, p + 12) as usize } else { 0 };
            p += 14 + len * 2;
        }
    }
    d.extend_from_slice(&(levels.first().map_or(1, |l| l.2) as u16).to_le_bytes());
    for (_, _, start) in levels {
        d.extend_from_slice(&start.to_le_bytes());
    }
    // 원본 정의 뒤쪽(8~10수준 등 확장 자료)은 그대로 붙인다
    if let Some(m) = model {
        let tail = p + 2 + 28;
        if tail < m.len() {
            d.extend_from_slice(&m[tail..]);
        }
    }
    d
}

/// 필드 컨트롤의 명령 문자열과 그 끝 위치 (id 4 · 속성 4 · 기타 속성 1 · 길이 2 · 글자)
fn field_command(data: &[u8]) -> Option<(String, usize)> {
    let len = data.get(9..11).map(|b| u16::from_le_bytes([b[0], b[1]]))? as usize;
    let units: Vec<u16> = data.get(11..11 + len * 2)?.chunks(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
    Some((String::from_utf16_lossy(&units), 11 + len * 2))
}

/// 하이퍼링크 필드 컨트롤 레코드. 원본이 있으면 속성 · 필드 id 등은 그대로 두고 명령만 바꾼다.
fn hyperlink_record(url: &str, id: u32, original: Option<&[u8]>) -> Vec<u8> {
    let command: Vec<u16> = hyperlink_command(url).encode_utf16().collect();
    let mut d = Vec::new();
    match original.filter(|o| o.len() >= 11) {
        Some(o) => d.extend_from_slice(&o[..9]),
        None => {
            d.extend_from_slice(&FIELD_HYPERLINK.to_le_bytes());
            d.extend_from_slice(&0x0000_8800u32.to_le_bytes());
            d.push(0);
        }
    }
    d.extend_from_slice(&(command.len() as u16).to_le_bytes());
    for u in command {
        d.extend_from_slice(&u.to_le_bytes());
    }
    match original.and_then(|o| field_command(o).map(|(_, end)| &o[end.min(o.len())..])) {
        Some(rest) => d.extend_from_slice(rest),
        None => {
            d.extend_from_slice(&id.to_le_bytes());
            d.extend_from_slice(&[0u8; 4]);
        }
    }
    d
}

fn bullet_bytes(ch: u16) -> Vec<u8> {
    let mut d = vec![0u8; 24];
    put_u16(&mut d, 6, 50); // 본문과의 거리 (%)
    put_u32(&mut d, 8, 0xFFFF_FFFF); // 글자 모양: 문단 글자 모양 따름
    put_u16(&mut d, 12, ch);
    d
}

/// 선 굵기(mm) → 번호
fn width_index(mm: f32) -> u8 {
    const W: [f32; 16] = [0.1, 0.12, 0.15, 0.2, 0.25, 0.3, 0.4, 0.5, 0.6, 0.7, 1.0, 1.5, 2.0, 3.0, 4.0, 5.0];
    W.iter().enumerate().min_by(|a, b| (a.1 - mm).abs().total_cmp(&(b.1 - mm).abs())).map(|(i, _)| i as u8).unwrap_or(1)
}

fn border_fill_bytes(f: &BorderFill) -> Vec<u8> {
    // 속성: 2~4비트 / 대각선, 5~7비트 \ 대각선 (1 = 가운데)
    let attr: u16 = if f.slash.is_some() { 1 << 2 } else { 0 } | if f.back_slash.is_some() { 1 << 5 } else { 0 };
    let mut d = attr.to_le_bytes().to_vec();
    let diagonal = f.slash.clone().or_else(|| f.back_slash.clone());
    for b in [&f.left, &f.right, &f.top, &f.bottom, &diagonal] {
        match b {
            Some(b) => {
                d.push(match b.style {
                    BorderStyle::Solid => 1,
                    BorderStyle::Dashed => 2,
                    BorderStyle::Dotted => 3,
                    BorderStyle::Double => 8,
                });
                d.push(width_index(b.width));
                d.extend_from_slice(&colorref(&b.color).to_le_bytes());
            }
            None => d.extend_from_slice(&[0, 0, 0, 0, 0, 0]),
        }
    }
    match &f.background {
        Some(c) => {
            d.extend_from_slice(&1u32.to_le_bytes());
            d.extend_from_slice(&colorref(c).to_le_bytes());
            d.extend_from_slice(&0u32.to_le_bytes());
            d.extend_from_slice(&(-1i32).to_le_bytes());
        }
        None => d.extend_from_slice(&0u32.to_le_bytes()),
    }
    d.extend_from_slice(&0u32.to_le_bytes()); // 추가 채우기 정보 크기
    d
}

fn patch_char_shape(d: &mut [u8], s: &CharStyle) {
    put_i32(d, 42, (s.size * 100.0).round() as i32);
    let mut attr = u32_at(d, 46);
    attr = set_bits(attr, 0, 0, s.italic as u32);
    attr = set_bits(attr, 1, 1, s.bold as u32);
    if s.underline {
        attr = set_bits(attr, 2, 3, 1);
        attr = set_bits(attr, 4, 7, 0);
    } else {
        attr = set_bits(attr, 2, 3, 0);
    }
    if s.strike {
        attr = set_bits(attr, 18, 20, 1);
        attr = set_bits(attr, 26, 29, 0);
    } else {
        attr = set_bits(attr, 18, 20, 0);
    }
    attr = set_bits(attr, 15, 15, s.superscript as u32);
    attr = set_bits(attr, 16, 16, s.subscript as u32);
    put_u32(d, 46, attr);
    put_u32(d, 52, colorref(&s.color));
    put_u32(d, 60, s.shade.as_deref().map(colorref).unwrap_or(0xFFFF_FFFF));
    for i in 0..LANGS {
        if let Some(b) = d.get_mut(21 + i) {
            *b = s.letter_spacing.clamp(-50, 50) as i8 as u8;
        }
    }
    // 장평은 바뀌었을 때만 (언어마다 다른 원래 값을 지키려고)
    if d.get(14).is_some_and(|&b| b as i32 != s.ratio) {
        for i in 0..LANGS {
            if let Some(b) = d.get_mut(14 + i) {
                *b = s.ratio.clamp(50, 200) as u8;
            }
        }
    }
}

fn patch_para_shape(d: &mut [u8], s: &ParaStyle) {
    let mut attr = u32_at(d, 0);
    attr = set_bits(
        attr,
        2,
        4,
        match s.align {
            Align::Justify => 0,
            Align::Left => 1,
            Align::Right => 2,
            Align::Center => 3,
            Align::Distribute => 4,
        },
    );
    attr = set_bits(attr, 19, 19, s.page_break_before as u32);
    let (kind, value) = match s.line_spacing {
        LineSpacing::Percent(v) => (0, v),
        LineSpacing::Fixed(v) => (1, v.saturating_mul(2)),
        LineSpacing::BetweenLines(v) => (2, v.saturating_mul(2)),
        LineSpacing::AtLeast(v) => (3, v.saturating_mul(2)),
        // Word 배수 줄 간격: 한 줄(글자 크기의 약 1.2배)을 한글 % 줄 간격으로
        LineSpacing::Multiple(v) => (0, v * 12 / 10),
    };
    attr = set_bits(attr, 0, 1, kind.min(2));
    put_u32(d, 0, attr);
    // 여백 · 간격은 두 배 값으로 저장한다
    put_i32(d, 4, s.left * 2);
    put_i32(d, 8, s.right * 2);
    put_i32(d, 12, s.indent * 2);
    put_i32(d, 16, s.before * 2);
    put_i32(d, 20, s.after * 2);
    put_i32(d, 24, value);
    if d.len() >= 54 {
        let a3 = u32_at(d, 46);
        put_u32(d, 46, set_bits(a3, 0, 4, kind));
        put_i32(d, 50, value);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::formats::hwp;
    use std::path::Path;

    fn texts(doc: &FlowDocument) -> Vec<String> {
        doc.sections
            .iter()
            .flat_map(|s| &s.paragraphs)
            .map(|p| {
                p.inlines
                    .iter()
                    .filter_map(|i| match i {
                        Inline::Text { text, .. } => Some(text.as_str()),
                        _ => None,
                    })
                    .collect()
            })
            .collect()
    }

    fn sample(name: &str) -> Vec<u8> {
        std::fs::read(Path::new(env!("CARGO_MANIFEST_DIR")).join("../test_file/hwp-rs").join(name)).unwrap()
    }

    #[test]
    fn unchanged_round_trip_keeps_text() {
        for name in ["hello_world.hwp", "outline.hwp", "draw_text.hwp", "group_with_draw_text.hwp"] {
            let bytes = sample(name);
            let doc = hwp::read_from(Cursor::new(bytes.clone())).unwrap();
            let saved = write(&bytes, &doc, &no_images).unwrap();
            let back = hwp::read_from(Cursor::new(saved)).unwrap();
            assert_eq!(texts(&back), texts(&doc), "{name}");
        }
    }

    /// OLE 머리말의 (주 판 번호, 섹터 크기)
    fn ole_header(bytes: &[u8]) -> (u16, usize) {
        (u16_at(bytes, 26), 1 << u16_at(bytes, 30))
    }

    /// 복합 파일의 모든 항목 (저장소는 None, 스트림은 내용)
    fn ole_entries(bytes: &[u8]) -> std::collections::BTreeMap<String, Option<Vec<u8>>> {
        let mut cfb = cfb::CompoundFile::open_strict(Cursor::new(bytes)).unwrap();
        let list: Vec<(String, bool)> =
            cfb.walk().filter(|e| !e.is_root()).map(|e| (e.path().to_string_lossy().replace('\\', "/"), e.is_storage())).collect();
        list.into_iter()
            .map(|(p, storage)| {
                let data = (!storage).then(|| read_stream(&mut cfb, &p).unwrap());
                (p, data)
            })
            .collect()
    }

    /// 한글이 만든 HWP 는 OLE 판 3 (섹터 512) 이다. cfb 의 기본값 (판 4 · 4096) 으로 저장한 파일은
    /// 다른 PC 의 한글에서 열리지 않았다 (2026-12-15 제보)
    #[test]
    fn saves_as_ole_v3_like_hangul() {
        for name in ["hello_world.hwp", "outline.hwp", "draw_text.hwp", "group_with_draw_text.hwp", "image_fill.hwp"] {
            let bytes = sample(name);
            assert_eq!(ole_header(&bytes), (3, 512), "원본 {name}");
            let doc = hwp::read_from(Cursor::new(bytes.clone())).unwrap();
            let saved = write(&bytes, &doc, &no_images).unwrap();
            assert_eq!(ole_header(&saved), (3, 512), "{name}");
            assert_eq!(saved.len() % 512, 0, "{name}");

            let (before, after) = (ole_entries(&bytes), ole_entries(&saved));
            assert_eq!(before.keys().collect::<Vec<_>>(), after.keys().collect::<Vec<_>>(), "{name}");
            // DocInfo · 본문은 다시 압축해 쓴다 — 나머지 스트림은 바이트까지 같아야 한다
            for (path, data) in &before {
                if path != "/DocInfo" && !path.starts_with("/BodyText/") {
                    assert!(after[path] == *data, "{name} {path}");
                }
            }
            let back = hwp::read_from(Cursor::new(saved)).unwrap();
            assert_eq!(texts(&back), texts(&doc), "{name}");
        }
    }

    /// 예전 omnidoc 이 판 4 로 저장한 파일도 다시 저장하면 판 3 이 된다.
    /// 8MB 스트림을 넣어 FAT 섹터가 머리말의 109개를 넘는 경우 (DIFAT 섹터) 도 함께 본다
    #[test]
    fn resaving_v4_file_makes_v3() {
        let bytes = sample("hello_world.hwp");
        let big: Vec<u8> = (0..8_000_000u32).map(|i| (i.wrapping_mul(2_654_435_761) >> 24) as u8).collect();
        let mut v4 = cfb::CompoundFile::create_with_version(cfb::Version::V4, Cursor::new(Vec::new())).unwrap();
        for (path, data) in ole_entries(&bytes) {
            match data {
                None => v4.create_storage(&path).unwrap(),
                Some(d) => v4.create_stream(&path).unwrap().write_all(&d).unwrap(),
            }
        }
        v4.create_storage_all("/BinData").unwrap();
        v4.create_stream("/BinData/BIN0099.png").unwrap().write_all(&big).unwrap();
        v4.flush().unwrap();
        let v4 = v4.into_inner().into_inner();
        assert_eq!(ole_header(&v4), (4, 4096));

        let doc = hwp::read_from(Cursor::new(v4.clone())).unwrap();
        let saved = write(&v4, &doc, &no_images).unwrap();
        assert_eq!(ole_header(&saved), (3, 512));
        assert!(u32_at(&saved, 72) > 0, "DIFAT 섹터를 쓰는 크기여야 한다");
        assert!(ole_entries(&saved)["/BinData/BIN0099.png"].as_deref() == Some(&big[..]));
        assert_eq!(texts(&hwp::read_from(Cursor::new(saved)).unwrap()), texts(&doc));
    }

    #[test]
    fn regenerated_paragraphs_and_new_styles() {
        let bytes = sample("hello_world.hwp");
        let mut doc = hwp::read_from(Cursor::new(bytes.clone())).unwrap();
        let next = doc.char_styles.keys().max().unwrap() + 1;
        let base: CharStyle = serde_json::from_value(serde_json::to_value(&doc.char_styles[&0]).unwrap()).unwrap();
        doc.char_styles.insert(next, CharStyle { bold: true, size: 17.0, color: "#FF0000".into(), src: None, base: Some(0), ..base });
        let pnext = doc.para_styles.keys().max().unwrap() + 1;
        let pbase: ParaStyle = serde_json::from_value(serde_json::to_value(&doc.para_styles[&0]).unwrap()).unwrap();
        doc.para_styles.insert(pnext, ParaStyle { align: Align::Center, left: 1000, src: None, base: Some(0), ..pbase });

        let p = &mut doc.sections[0].paragraphs[0];
        p.inlines.retain(|i| matches!(i, Inline::Hidden { .. }));
        p.inlines.push(Inline::Text { style: 0, text: "고친 첫 문단 ".into(), link: None, mark: None });
        p.inlines.push(Inline::Text { style: next, text: "굵은 빨강".into(), link: None, mark: None });
        p.style = pnext;
        p.dirty = true;
        let mut added = Paragraph::new(0, 0, false, vec![Inline::Text { style: 0, text: "새 문단".into(), link: None, mark: None }]);
        added.dirty = true;
        doc.sections[0].paragraphs.insert(1, added);

        let saved = write(&bytes, &doc, &no_images).unwrap();
        let back = hwp::read_from(Cursor::new(saved)).unwrap();
        assert_eq!(texts(&back)[0], "고친 첫 문단 굵은 빨강");
        assert_eq!(texts(&back)[1], "새 문단");
        assert_eq!(back.sections[0].paragraphs[0].style, pnext);
        let s = &back.char_styles[&next];
        assert!(s.bold && (s.size - 17.0).abs() < 0.01 && s.color == "#FF0000");
        assert!(matches!(back.para_styles[&pnext].align, Align::Center));
        assert_eq!(back.para_styles[&pnext].left, 1000);
        // 구역 정의(첫 문단 컨트롤)가 살아 있어 용지 크기를 읽는다
        assert_eq!(back.sections[0].page.width, doc.sections[0].page.width);
    }

    #[test]
    fn list_numbering_round_trip() {
        for name in ["hello_world.hwp", "outline.hwp"] {
            let bytes = sample(name);
            let mut doc = hwp::read_from(Cursor::new(bytes.clone())).unwrap();
            super::super::common::add_list_paragraphs(&mut doc);
            let back = hwp::read_from(Cursor::new(write(&bytes, &doc, &no_images).unwrap())).unwrap();
            let markers: Vec<_> = back.sections[0].paragraphs[1..5].iter().map(|p| p.marker.clone().unwrap_or_default()).collect();
            assert_eq!(markers, ["1.", "가.", "2.", "A)"], "{name}");
            assert_eq!(texts(&back)[1], "목록 0");
        }
    }

    #[test]
    fn hyperlink_round_trip() {
        let read = |b: &[u8]| hwp::read_from(Cursor::new(b.to_vec())).unwrap();
        let write = |b: &[u8], d: &FlowDocument| write(b, d, &no_images).unwrap();
        super::super::common::link_round_trip(&sample("hello_world.hwp"), &read, &write);
    }

    #[test]
    fn markpen_round_trip() {
        let bytes = sample("hello_world.hwp");
        let mut doc = hwp::read_from(Cursor::new(bytes.clone())).unwrap();
        let p = &mut doc.sections[0].paragraphs[0];
        p.inlines.retain(|i| matches!(i, Inline::Hidden { .. }));
        p.inlines.push(Inline::Text { style: 0, text: "앞 ".into(), link: None, mark: None });
        p.inlines.push(Inline::Text { style: 0, text: "칠한 글".into(), link: None, mark: Some("#00FF00".into()) });
        p.dirty = true;
        let saved = write(&bytes, &doc, &no_images).unwrap();
        let back = hwp::read_from(Cursor::new(saved)).unwrap();
        let marked: Vec<(String, Option<String>)> = back.sections[0].paragraphs[0]
            .inlines
            .iter()
            .filter_map(|i| if let Inline::Text { text, mark, .. } = i { Some((text.clone(), mark.clone())) } else { None })
            .collect();
        assert_eq!(marked, vec![("앞 ".into(), None), ("칠한 글".into(), Some("#00FF00".into()))]);
    }

        fn no_images(_: &str) -> Option<(String, Vec<u8>)> {
        None
    }

    #[test]
    fn new_pictures_go_to_bin_data() {
        let bytes = sample("hello_world.hwp");
        let mut doc = hwp::read_from(Cursor::new(bytes.clone())).unwrap();
        let png = std::fs::read(Path::new(env!("CARGO_MANIFEST_DIR")).join("icons/32x32.png")).unwrap();
        doc.images.insert("image9".into(), "key".into());
        let pic = Shape {
            kind: ShapeKind::Picture { image: "image9".into(), clip: None, effect: None },
            width: 2400,
            height: 2400,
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
        let mut p = Paragraph::new(0, 0, false, vec![Inline::Text { style: 0, text: "그림 ".into(), link: None, mark: None }, Inline::Shape(pic)]);
        p.dirty = true;
        doc.sections[0].paragraphs.push(p);
        let source = |v: &str| (v == "key").then(|| ("image/png".to_string(), png.clone()));
        let saved = write(&bytes, &doc, &source).unwrap();
        let back = hwp::read_from(Cursor::new(saved)).unwrap();
        let last = back.sections[0].paragraphs.last().unwrap();
        let shape = last.inlines.iter().find_map(|i| if let Inline::Shape(s) = i { Some(s) } else { None }).expect("그림");
        assert_eq!((shape.width, shape.height), (2400, 2400));
        let ShapeKind::Picture { image, clip, .. } = &shape.kind else { panic!("그림 개체") };
        assert!(back.images[image].starts_with("data:image/png;base64,"), "BinData에서 그림을 읽는다");
        assert!(clip.is_none(), "자르지 않은 그림");
    }

    fn text_para(text: &str) -> Paragraph {
        let mut p = Paragraph::new(0, 0, false, vec![Inline::Text { style: 0, text: text.into(), link: None, mark: None }]);
        p.dirty = true;
        p
    }

    #[test]
    fn new_tables_and_footnotes() {
        let bytes = sample("hello_world.hwp");
        let mut doc = hwp::read_from(Cursor::new(bytes.clone())).unwrap();
        let cell = |text: &str| Cell {
            col_span: 1,
            row_span: 1,
            width: 10000,
            height: 1500,
            border_fill: None,
            v_align: VAlign::Middle,
            padding: [141, 510, 141, 510],
            paragraphs: vec![text_para(text)],
            list: None,
            dirty: false,
            props: None,
            row_props: None,
        };
        let mut merged = cell("가");
        merged.col_span = 2;
        let table = Table {
            width: 20000,
            col_widths: vec![10000, 10000],
            border_fill: Some(1),
            rows: vec![vec![merged], vec![cell("다"), cell("라")]],
            repeat_rows: 0,
            caption: None,
            src: None,
            dirty: true,
        };
        let note = Inline::Note {
            style: 0,
            endnote: false,
            paragraphs: vec![{
                let mut p = Paragraph::new(
                    0,
                    0,
                    false,
                    vec![
                        Inline::AutoNumber { style: 0, kind: AutoNumberKind::Footnote, format: NumberFormat::Digit, number: 1, prefix: String::new(), suffix: ")".into(), src: None },
                        Inline::Text { style: 0, text: " 각주 글".into(), link: None, mark: None },
                    ],
                );
                p.dirty = true;
                p
            }],
            src: None,
            list: None,
        };
        let mut with_table = Paragraph::new(0, 0, false, vec![Inline::Text { style: 0, text: "표 앞".into(), link: None, mark: None }, Inline::Table(table), note]);
        with_table.dirty = true;
        doc.sections[0].paragraphs.push(with_table);

        let saved = write(&bytes, &doc, &no_images).unwrap();
        let back = hwp::read_from(Cursor::new(saved)).unwrap();
        let last = back.sections[0].paragraphs.last().unwrap();
        let t = last.inlines.iter().find_map(|i| if let Inline::Table(t) = i { Some(t) } else { None }).expect("표");
        assert_eq!(t.rows.len(), 2);
        assert_eq!(t.rows[0][0].col_span, 2);
        assert_eq!(t.rows[1].len(), 2);
        let first: String = t.rows[1][1].paragraphs[0].inlines.iter().filter_map(|i| if let Inline::Text { text, .. } = i { Some(text.as_str()) } else { None }).collect();
        assert_eq!(first, "라");
        let n = last.inlines.iter().find_map(|i| if let Inline::Note { paragraphs, .. } = i { Some(paragraphs) } else { None }).expect("각주");
        assert!(matches!(&n[0].inlines[0], Inline::AutoNumber { kind: AutoNumberKind::Footnote, suffix, .. } if suffix == ")"));
    }

    /// 실제 문서: 모든 본문 문단을 새로 써서 저장해도 글이 같아야 한다 (저장소 밖 문서)
    ///   OMNIDOC_HWP_DIR=... cargo test hwp_real_round_trip -- --ignored --nocapture
    #[test]
    #[ignore]
    fn hwp_real_round_trip() {
        let dir = std::env::var("OMNIDOC_HWP_DIR").expect("OMNIDOC_HWP_DIR");
        let mut failed = 0;
        for entry in std::fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            if path.extension().and_then(|e| e.to_str()) != Some("hwp") {
                continue;
            }
            let name = path.file_name().unwrap().to_string_lossy().into_owned();
            let bytes = std::fs::read(&path).unwrap();
            let Ok(mut doc) = hwp::read_from(Cursor::new(bytes.clone())) else { continue };
            if doc.copy_protected {
                println!("{name}: 배포용 (건너뜀)");
                continue;
            }
            for s in &mut doc.sections {
                for p in &mut s.paragraphs {
                    p.dirty = true;
                }
            }
            match write(&bytes, &doc, &no_images).and_then(|saved| hwp::read_from(Cursor::new(saved))) {
                Ok(back) if texts(&back) == texts(&doc) => println!("{name}: ok"),
                Ok(_) => {
                    failed += 1;
                    println!("{name}: 글이 달라짐");
                }
                Err(e) => {
                    failed += 1;
                    println!("{name}: 실패 - {e}");
                }
            }
        }
        assert_eq!(failed, 0);
    }

    /// 진단: 개체 레코드 모양 (OMNIDOC_HWP_FILE)
    #[test]
    #[ignore]
    fn print_object_records() {
        let bytes = std::fs::read(std::env::var("OMNIDOC_HWP_FILE").unwrap()).unwrap();
        let mut cfb = cfb::CompoundFile::open(Cursor::new(bytes)).unwrap();
        let fh = read_stream(&mut cfb, "/FileHeader").unwrap();
        println!("version {:#x}", u32_at(&fh, 32));
        let raw = read_stream(&mut cfb, "/BodyText/Section0").unwrap();
        let data = if u32_at(&fh, 36) & 1 != 0 { inflate(&raw).unwrap() } else { raw };
        let recs = rec_list(&data).unwrap();
        let mut seen = std::collections::HashSet::new();
        for (i, r) in recs.iter().enumerate() {
            let d = &data[r.data_start..r.end];
            if r.tag == TAG_CTRL_HEADER {
                let id = u32_at(d, 0).to_be_bytes();
                let name = String::from_utf8_lossy(&id).to_string();
                if !seen.insert(name.clone()) {
                    continue;
                }
                println!("ctrl {name:?} level {} len {} data {:02x?}", r.level, d.len(), &d[..d.len().min(64)]);
                for k in i + 1..recs.len().min(i + 8) {
                    let c = recs[k];
                    if c.level <= r.level {
                        break;
                    }
                    let cd = &data[c.data_start..c.end];
                    println!("   child tag {:#x} level {} len {} data {:02x?}", c.tag, c.level, cd.len(), &cd[..cd.len().min(80)]);
                }
            }
            if r.tag == TAG_PARA_TEXT && seen.insert(format!("text{}", seen.len())) && seen.len() < 6 {
                let units: Vec<u16> = d.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
                println!("text {:?}", &units[..units.len().min(40)]);
            }
        }
    }

    /// 진단: 하이퍼링크 필드 레코드와 그 문단 글자 (OMNIDOC_HWP_FILE)
    #[test]
    #[ignore]
    fn print_hyperlink() {
        let bytes = std::fs::read(std::env::var("OMNIDOC_HWP_FILE").unwrap()).unwrap();
        let mut cfb = cfb::CompoundFile::open(Cursor::new(bytes)).unwrap();
        let fh = read_stream(&mut cfb, "/FileHeader").unwrap();
        let raw = read_stream(&mut cfb, "/BodyText/Section0").unwrap();
        let data = if u32_at(&fh, 36) & 1 != 0 { inflate(&raw).unwrap() } else { raw };
        let recs = rec_list(&data).unwrap();
        for (i, r) in recs.iter().enumerate() {
            let d = &data[r.data_start..r.end];
            if r.tag == TAG_CTRL_HEADER && &d[..4] == b"klh%" {
                println!("hlk level {} {:02x?}", r.level, d);
                let parent = (0..i).rev().find(|&k| recs[k].tag == TAG_PARA_HEADER && recs[k].level + 1 == r.level).unwrap();
                for k in parent..i {
                    let c = recs[k];
                    let cd = &data[c.data_start..c.end];
                    if c.tag == TAG_PARA_TEXT {
                        let units: Vec<u16> = cd.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
                        println!("text {:?}", units);
                    }
                }
                for k in i + 1..recs.len().min(i + 4) {
                    if recs[k].level <= r.level {
                        break;
                    }
                    println!("child {:#x}", recs[k].tag);
                }
                break;
            }
        }
    }

    /// 진단: 구역 정의(secd) 아래 레코드들 (쪽 테두리 · 바탕쪽) (OMNIDOC_HWP_FILE)
    #[test]
    #[ignore]
    fn print_secd() {
        let bytes = std::fs::read(std::env::var("OMNIDOC_HWP_FILE").unwrap()).unwrap();
        let mut cfb = cfb::CompoundFile::open(Cursor::new(bytes)).unwrap();
        let fh = read_stream(&mut cfb, "/FileHeader").unwrap();
        let raw = read_stream(&mut cfb, "/BodyText/Section0").unwrap();
        let data = if u32_at(&fh, 36) & 1 != 0 { inflate(&raw).unwrap() } else { raw };
        let recs = rec_list(&data).unwrap();
        let Some(i) = recs.iter().position(|r| r.tag == TAG_CTRL_HEADER && &data[r.data_start..r.data_start + 4] == b"dces") else { return };
        let r = recs[i];
        println!("secd level {} data {:02x?}", r.level, &data[r.data_start..r.end]);
        for c in recs[i + 1..].iter().take_while(|c| c.level > r.level).take(40) {
            let cd = &data[c.data_start..c.end];
            println!("  tag {:#x} level {} len {} {:02x?}", c.tag, c.level, cd.len(), &cd[..cd.len().min(48)]);
        }
    }

    /// 진단: 영역 태그(형광펜 등) 레코드 (OMNIDOC_HWP_FILE, 모든 구역)
    #[test]
    #[ignore]
    fn print_range_tags() {
        let bytes = std::fs::read(std::env::var("OMNIDOC_HWP_FILE").unwrap()).unwrap();
        let mut cfb = cfb::CompoundFile::open(Cursor::new(bytes)).unwrap();
        let fh = read_stream(&mut cfb, "/FileHeader").unwrap();
        for s in 0.. {
            let Ok(raw) = read_stream(&mut cfb, &format!("/BodyText/Section{s}")) else { break };
            let data = if u32_at(&fh, 36) & 1 != 0 { inflate(&raw).unwrap() } else { raw };
            for r in rec_list(&data).unwrap().iter().filter(|r| r.tag == 0x46) {
                let d = &data[r.data_start..r.end];
                let items: Vec<(u32, u32, u32)> = d.chunks_exact(12).map(|c| (u32_at(c, 0), u32_at(c, 4), u32_at(c, 8))).collect();
                println!("section {s} range tags {items:x?}");
            }
        }
    }

    /// 진단: 실제 문서의 문단 머리 값 (컨트롤 마스크 · 마지막 문단 표시)
    #[test]
    #[ignore]
    fn print_para_headers() {
        let bytes = sample("hello_world.hwp");
        let mut cfb = cfb::CompoundFile::open(Cursor::new(bytes)).unwrap();
        let fh = read_stream(&mut cfb, "/FileHeader").unwrap();
        let raw = read_stream(&mut cfb, "/BodyText/Section0").unwrap();
        let data = if u32_at(&fh, 36) & 1 != 0 { inflate(&raw).unwrap() } else { raw };
        let recs = rec_list(&data).unwrap();
        for (i, r) in recs.iter().enumerate().filter(|(_, r)| r.tag == TAG_PARA_HEADER) {
            let d = &data[r.data_start..r.end];
            println!("#{i} level {} len {} nchars {:#x} mask {:#x} shape {} break {} cs {} lineseg {}", r.level, d.len(), u32_at(d, 0), u32_at(d, 4), u16_at(d, 8), d[11], u16_at(d, 12), u16_at(d, 16));
        }
    }
}
