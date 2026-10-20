//! HWP(5.x 바이너리) 저장.
//!
//! HWPX 저장과 같은 생각으로, 원본 레코드를 바탕으로 고친 부분만 새로 쓴다.
//! - 고치지 않은 문단은 원본 레코드(문단 머리 · 글자 · 글자 모양 · 줄 배치 · 컨트롤)를 그대로 옮긴다
//!   (목록의 마지막 문단 표시만 맞춘다)
//! - 안쪽(표 칸 · 글상자 · 머리말 · 각주 목록)만 고친 문단은 그 목록만 바꿔 끼운다
//! - 고친 문단은 문단 머리 · 글자 · 글자 모양 · 줄 배치 레코드를 새로 쓰고, 컨트롤은 원본 레코드를 옮긴다
//! - 새 글자 · 문단 모양 · 글꼴 · 글머리표 · 테두리는 DocInfo 끝에 더하고 개수(ID_MAPPINGS)를 늘린다
//! - 편집 용지는 구역 정의의 PAGE_DEF를 고친다

use super::hwp::{records, INLINE_CTRL};
use crate::model::*;
use flate2::read::DeflateDecoder;
use flate2::write::DeflateEncoder;
use flate2::Compression;
use std::io::{Cursor, Read, Write};

const TAG_ID_MAPPINGS: u16 = 0x11;
const TAG_FACE_NAME: u16 = 0x13;
const TAG_BORDER_FILL: u16 = 0x14;
const TAG_CHAR_SHAPE: u16 = 0x15;
const TAG_BULLET: u16 = 0x18;
const TAG_PARA_SHAPE: u16 = 0x19;
const TAG_PARA_HEADER: u16 = 0x42;
const TAG_PARA_TEXT: u16 = 0x43;
const TAG_PARA_CHAR_SHAPE: u16 = 0x44;
const TAG_PARA_LINE_SEG: u16 = 0x45;
const TAG_CTRL_HEADER: u16 = 0x47;
const TAG_PAGE_DEF: u16 = 0x49;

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
pub fn write(original: &[u8], doc: &FlowDocument) -> Result<Vec<u8>, String> {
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

    let mut ctx = Ctx { parts: &parts, recs: &recs, doc, extras: Vec::new() };
    ctx.extras = ctx.header_footer_lists()?;

    let mut streams: Vec<(String, Vec<u8>)> = vec![("/DocInfo".into(), pack(&write_doc_info(&ctx)?)?)];
    for (i, section) in doc.sections.iter().enumerate() {
        let mut bytes = ctx.paragraphs_bytes(&section.paragraphs, 0)?;
        patch_page_def(&mut bytes, &section.page)?;
        streams.push((format!("/BodyText/Section{i}"), pack(&bytes)?));
    }

    // 원본 복합 파일의 저장소 · 스트림을 같은 순서로 옮기고, 바꾼 스트림만 갈아 끼운다
    let mut out = cfb::CompoundFile::create(Cursor::new(Vec::new())).map_err(|e| e.to_string())?;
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
    out.flush().map_err(|e| e.to_string())?;
    Ok(out.into_inner().into_inner())
}

struct Ctx<'a> {
    /// 0 = DocInfo, 1.. = 구역 (풀어 둔 스트림)
    parts: &'a [Vec<u8>],
    recs: &'a [Vec<Rec>],
    doc: &'a FlowDocument,
    /// 고친 머리말 · 꼬리말 목록 (원본 위치, 새 바이트)
    extras: Vec<(Src, Vec<u8>)>,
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

    /// 개체 컨트롤 레코드들. 안쪽 문단 목록을 바꿔 끼운다.
    fn object_bytes(&self, inline: &Inline) -> Result<Vec<u8>, String> {
        let Some(src) = inline_src(inline) else {
            return Err("새로 넣은 표 · 그림 · 각주는 아직 HWP로 저장할 수 없습니다. HWPX로 저장해 주세요.".into());
        };
        let mut reps = Vec::new();
        match inline {
            Inline::Table(t) => {
                if t.dirty {
                    return Err("줄 · 칸을 바꾼 표는 아직 HWP로 저장할 수 없습니다. HWPX로 저장해 주세요.".into());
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
        let mut set_style = |shapes: &mut Vec<(u32, u32)>, pos: usize, style: u32| {
            if shapes.last().map(|s| s.1) != Some(style) {
                if shapes.last().is_some_and(|s| s.0 == pos as u32) {
                    shapes.pop();
                }
                if shapes.last().map(|s| s.1) != Some(style) {
                    shapes.push((pos as u32, style));
                }
            }
        };

        for inline in &p.inlines {
            match inline {
                Inline::Text { style, text, .. } => {
                    style_now = *style;
                    set_style(&mut shapes, units.len(), *style);
                    for u in text.encode_utf16() {
                        match u {
                            // 묶음 빈칸 · 고정폭 빈칸은 글자 컨트롤로
                            0x00A0 => units.push(30),
                            0x3000 => units.push(31),
                            _ => units.push(u),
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
                Inline::Hidden { src } if src.part & INLINE_CTRL != 0 => {
                    set_style(&mut shapes, units.len(), style_now);
                    let bytes = self.slice(*src)?;
                    let code = u16_at(bytes, 0);
                    units.extend(bytes.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])));
                    mask |= 1 << code.min(31);
                }
                other => {
                    let src = inline_src(other)
                        .ok_or("새로 넣은 표 · 그림 · 각주는 아직 HWP로 저장할 수 없습니다. HWPX로 저장해 주세요.")?;
                    set_style(&mut shapes, units.len(), object_style(other).unwrap_or(style_now));
                    let ctrl = self.ctrl_units(src)?;
                    mask |= 1 << ctrl[0].min(31);
                    units.extend_from_slice(&ctrl);
                    ctrls.extend(self.object_bytes(other)?);
                }
            }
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
        put_u16(&mut head, 14, 0);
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
        Inline::Hidden { src } => Some(*src),
        _ => None,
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
        if style.bullet != base_style.bullet {
            let attr = u32_at(&d, 0);
            match &style.bullet {
                Some(ch) => {
                    let unit = ch.encode_utf16().next().unwrap_or(0x25CF);
                    let index = match bullet_chars.iter().position(|&c| c == unit) {
                        Some(i) => i,
                        None => {
                            bullet_chars.push(unit);
                            bullet_chars.len() - 1
                        }
                    };
                    put_u32(&mut d, 0, set_bits(attr, 23, 24, 3));
                    put_u16(&mut d, 30, index as u16 + 1);
                }
                None => put_u32(&mut d, 0, set_bits(attr, 23, 24, 0)),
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

    let mut out = Vec::with_capacity(data.len() + 1024);
    for (i, r) in recs.iter().enumerate() {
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
            put_u32(&mut d, 32, (fill_count + new_fills.len()) as u32);
            put_u32(&mut d, 36, (char_count + new_chars.len()) as u32);
            put_u32(&mut d, 48, bullet_chars.len() as u32);
            put_u32(&mut d, 52, (para_count + new_paras.len()) as u32);
            out.extend(record(r.tag, r.level, &d));
        } else {
            out.extend_from_slice(&data[r.start..r.end]);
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
    let mut d = vec![0u8; 2];
    for b in [&f.left, &f.right, &f.top, &f.bottom] {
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
    // 대각선: 없음
    d.extend_from_slice(&[0, 0, 0, 0, 0, 0]);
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
        LineSpacing::Fixed(v) => (1, v),
        LineSpacing::BetweenLines(v) => (2, v),
        LineSpacing::AtLeast(v) => (3, v),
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
            let saved = write(&bytes, &doc).unwrap();
            let back = hwp::read_from(Cursor::new(saved)).unwrap();
            assert_eq!(texts(&back), texts(&doc), "{name}");
        }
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
        p.inlines.push(Inline::Text { style: 0, text: "고친 첫 문단 ".into(), link: None });
        p.inlines.push(Inline::Text { style: next, text: "굵은 빨강".into(), link: None });
        p.style = pnext;
        p.dirty = true;
        let mut added = Paragraph::new(0, 0, false, vec![Inline::Text { style: 0, text: "새 문단".into(), link: None }]);
        added.dirty = true;
        doc.sections[0].paragraphs.insert(1, added);

        let saved = write(&bytes, &doc).unwrap();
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
            match write(&bytes, &doc).and_then(|saved| hwp::read_from(Cursor::new(saved))) {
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
