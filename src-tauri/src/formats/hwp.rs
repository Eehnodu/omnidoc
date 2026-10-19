//! HWP 5.0 (바이너리) 읽기.
//!
//! - 컨테이너: OLE 복합 파일. FileHeader · DocInfo · BodyText/SectionN · BinData/BINxxxx.ext 스트림
//! - DocInfo · BodyText 스트림은 (FileHeader 압축 플래그가 켜져 있으면) raw deflate로 압축돼 있다
//! - 스트림 안은 레코드의 연속: 4바이트 머리(태그 10비트 · 깊이 10비트 · 크기 12비트) + 데이터.
//!   깊이(level)로 부모/자식 관계를 나타낸다.
//! - 사양: 한컴 공개 "한글 문서 파일 형식 5.0". 실제 파일과 다른 부분은 hwp-rs(Apache-2.0)의
//!   주석을 참고해 맞췄다 (예: 셀 문단 수가 4바이트).
//!
//! 결과는 HWPX와 같은 공통 모델(crate::model)이다. 참조 id도 HWPX와 같게 맞춘다
//! (글자 · 문단 모양은 0부터, 테두리/배경은 1부터).

use super::resolve_col_widths;
use crate::model::*;
use base64::Engine;
use flate2::read::DeflateDecoder;
use std::collections::HashMap;
use std::fs::File;
use std::io::{Read, Seek};
use std::path::Path;

const MAX_IMAGE_BYTES: usize = 30 * 1024 * 1024;

// DocInfo 레코드 태그
const TAG_ID_MAPPINGS: u16 = 0x11;
const TAG_BIN_DATA: u16 = 0x12;
const TAG_FACE_NAME: u16 = 0x13;
const TAG_BORDER_FILL: u16 = 0x14;
const TAG_CHAR_SHAPE: u16 = 0x15;
const TAG_BULLET: u16 = 0x18;
const TAG_PARA_SHAPE: u16 = 0x19;

// BodyText 레코드 태그
const TAG_PARA_HEADER: u16 = 0x42;
const TAG_PARA_TEXT: u16 = 0x43;
const TAG_PARA_CHAR_SHAPE: u16 = 0x44;
const TAG_CTRL_HEADER: u16 = 0x47;
const TAG_LIST_HEADER: u16 = 0x48;
const TAG_PAGE_DEF: u16 = 0x49;
const TAG_SHAPE_COMPONENT: u16 = 0x4C;
const TAG_TABLE: u16 = 0x4D;
const TAG_SHAPE_PICTURE: u16 = 0x55;

const fn ctrl_id(s: &[u8; 4]) -> u32 {
    ((s[0] as u32) << 24) | ((s[1] as u32) << 16) | ((s[2] as u32) << 8) | s[3] as u32
}
const CTRL_TABLE: u32 = ctrl_id(b"tbl ");
const CTRL_GSO: u32 = ctrl_id(b"gso ");
const CTRL_SECTION: u32 = ctrl_id(b"secd");
const SHAPE_PICTURE: u32 = ctrl_id(b"$pic");

pub fn read(path: &Path) -> Result<FlowDocument, String> {
    let file = File::open(path).map_err(|e| format!("파일을 열 수 없습니다: {e}"))?;
    read_from(file)
}

pub fn read_from<R: Read + Seek>(reader: R) -> Result<FlowDocument, String> {
    let mut cfb = cfb::CompoundFile::open(reader).map_err(|_| "HWP(OLE) 형식이 아닙니다.".to_string())?;

    let header = FileHeader::parse(&read_stream(&mut cfb, "/FileHeader")?)?;
    if header.password {
        return Err("암호가 걸린 문서는 아직 열 수 없습니다.".into());
    }
    if header.distribution {
        return Err("배포용으로 보호된 문서는 아직 열 수 없습니다.".into());
    }

    let doc_info = header.unpack(read_stream(&mut cfb, "/DocInfo")?)?;
    let info = DocInfo::parse(&records(&doc_info)?, &header)?;

    let mut doc = FlowDocument {
        char_styles: info.char_styles,
        para_styles: info.para_styles,
        border_fills: info.border_fills,
        ..Default::default()
    };

    for i in 0.. {
        let path = format!("/BodyText/Section{i}");
        if !cfb.is_stream(&path) {
            break;
        }
        let data = header.unpack(read_stream(&mut cfb, &path)?)?;
        doc.sections.push(parse_section(&records(&data)?, &header));
    }
    if doc.sections.is_empty() {
        return Err("본문(BodyText)이 없는 문서입니다.".into());
    }

    for (index, bin) in info.bin_data.iter().enumerate() {
        let Some(bin) = bin else { continue };
        let path = format!("/BinData/BIN{:04X}.{}", bin.storage_id, bin.extension);
        let Ok(raw) = read_stream(&mut cfb, &path) else { continue };
        let compressed = match bin.compress {
            1 => true,
            2 => false,
            _ => header.compressed,
        };
        let bytes = if compressed { inflate(&raw).unwrap_or(raw) } else { raw };
        if bytes.len() > MAX_IMAGE_BYTES {
            continue;
        }
        let Some(mime) = image_mime(&bin.extension) else { continue };
        let data = base64::engine::general_purpose::STANDARD.encode(&bytes);
        doc.images.insert(image_key(index as u16 + 1), format!("data:{mime};base64,{data}"));
    }
    fix_image_clips(&mut doc, &info.bin_data, &mut cfb, &header);

    Ok(doc)
}

/// 그림 참조 번호(1부터) → 이미지 키
fn image_key(bin_id: u16) -> String {
    format!("bin{bin_id}")
}

fn image_mime(ext: &str) -> Option<&'static str> {
    Some(match ext {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "bmp" => "image/bmp",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        // WMF · EMF 등은 브라우저가 못 그린다
        _ => return None,
    })
}

// ───────── 스트림 · 레코드 ─────────

fn read_stream<R: Read + Seek>(cfb: &mut cfb::CompoundFile<R>, path: &str) -> Result<Vec<u8>, String> {
    let mut stream = cfb.open_stream(path).map_err(|_| format!("문서 안에 {path} 이(가) 없습니다."))?;
    let mut buf = Vec::new();
    stream.read_to_end(&mut buf).map_err(|e| format!("{path} 읽기 실패: {e}"))?;
    Ok(buf)
}

fn inflate(data: &[u8]) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    DeflateDecoder::new(data)
        .read_to_end(&mut out)
        .map_err(|e| format!("압축 해제 실패: {e}"))?;
    Ok(out)
}

struct FileHeader {
    version: u32,
    compressed: bool,
    password: bool,
    distribution: bool,
}

impl FileHeader {
    fn parse(data: &[u8]) -> Result<Self, String> {
        if data.len() < 40 || !data.starts_with(b"HWP Document File") {
            return Err("HWP 5.0 문서가 아닙니다. (한글 97 이전 형식은 지원하지 않습니다)".into());
        }
        let flags = u32_at(data, 36);
        Ok(Self {
            // 0xMMnnPPrr = 5.0.PP.rr
            version: u32_at(data, 32),
            compressed: flags & 1 != 0,
            password: flags & 2 != 0,
            distribution: flags & 4 != 0,
        })
    }

    fn at_least(&self, major: u8, minor: u8, build: u8, rev: u8) -> bool {
        self.version >= u32::from_be_bytes([major, minor, build, rev])
    }

    fn unpack(&self, data: Vec<u8>) -> Result<Vec<u8>, String> {
        if self.compressed { inflate(&data) } else { Ok(data) }
    }
}

struct Record<'a> {
    tag: u16,
    level: u16,
    data: &'a [u8],
}

fn records(data: &[u8]) -> Result<Vec<Record<'_>>, String> {
    let mut out = Vec::new();
    let mut pos = 0;
    while pos + 4 <= data.len() {
        let head = u32_at(data, pos);
        pos += 4;
        let tag = (head & 0x3FF) as u16;
        let level = ((head >> 10) & 0x3FF) as u16;
        let mut size = (head >> 20) as usize;
        if size == 0xFFF {
            if pos + 4 > data.len() {
                break;
            }
            size = u32_at(data, pos) as usize;
            pos += 4;
        }
        let end = pos.checked_add(size).filter(|&e| e <= data.len()).ok_or("레코드 크기가 잘못된 문서입니다.")?;
        out.push(Record { tag, level, data: &data[pos..end] });
        pos = end;
    }
    Ok(out)
}

/// i번 레코드의 자식들(더 깊은 레코드)이 끝나는 위치
fn subtree_end(recs: &[Record], i: usize) -> usize {
    let level = recs[i].level;
    let mut j = i + 1;
    while j < recs.len() && recs[j].level > level {
        j += 1;
    }
    j
}

/// i번 레코드의 바로 아래 자식들의 인덱스
fn children(recs: &[Record], i: usize) -> Vec<usize> {
    let end = subtree_end(recs, i);
    let level = recs[i].level + 1;
    (i + 1..end).filter(|&j| recs[j].level == level).collect()
}

// ───────── 바이트 읽기 ─────────

fn u8_at(d: &[u8], p: usize) -> u8 {
    d.get(p).copied().unwrap_or(0)
}
fn u16_at(d: &[u8], p: usize) -> u16 {
    d.get(p..p + 2).map(|b| u16::from_le_bytes([b[0], b[1]])).unwrap_or(0)
}
fn i16_at(d: &[u8], p: usize) -> i16 {
    u16_at(d, p) as i16
}
fn u32_at(d: &[u8], p: usize) -> u32 {
    d.get(p..p + 4).map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]])).unwrap_or(0)
}
fn i32_at(d: &[u8], p: usize) -> i32 {
    u32_at(d, p) as i32
}
fn bits(v: u32, from: u32, to: u32) -> u32 {
    (v >> from) & ((1 << (to - from + 1)) - 1)
}

/// 길이(u16) + UTF-16 문자열. (문자열, 다음 위치)
fn string_at(d: &[u8], p: usize) -> (String, usize) {
    let len = u16_at(d, p) as usize;
    let units: Vec<u16> = (0..len).map(|i| u16_at(d, p + 2 + i * 2)).collect();
    (String::from_utf16_lossy(&units), p + 2 + len * 2)
}

/// COLORREF(0x00BBGGRR) → #RRGGBB. 상위 바이트가 차 있으면 "색 없음"으로 본다.
fn color(v: u32) -> Option<String> {
    if v >> 24 != 0 {
        return None;
    }
    Some(format!("#{:02X}{:02X}{:02X}", v & 0xFF, (v >> 8) & 0xFF, (v >> 16) & 0xFF))
}

// ───────── DocInfo ─────────

struct BinItem {
    storage_id: u16,
    extension: String,
    compress: u32,
}

struct DocInfo {
    char_styles: std::collections::BTreeMap<u32, CharStyle>,
    para_styles: std::collections::BTreeMap<u32, ParaStyle>,
    border_fills: std::collections::BTreeMap<u32, BorderFill>,
    /// BIN_DATA 순서대로. 링크 그림처럼 문서에 들어 있지 않으면 None.
    bin_data: Vec<Option<BinItem>>,
}

struct Font {
    face: String,
    serif: bool,
}

impl DocInfo {
    fn parse(recs: &[Record], header: &FileHeader) -> Result<Self, String> {
        // 글꼴은 언어별로 개수만큼 이어서 나온다 (한글, 영어, 한자, 일어, 기타, 기호, 사용자)
        let mut font_counts = [0usize; 7];
        let mut fonts: Vec<Font> = Vec::new();
        let mut bin_data = Vec::new();
        let mut border_fills = std::collections::BTreeMap::new();
        let mut char_shapes: Vec<&[u8]> = Vec::new();
        let mut para_shapes: Vec<&[u8]> = Vec::new();
        let mut bullets: Vec<String> = Vec::new();

        for r in recs {
            let d = r.data;
            match r.tag {
                TAG_ID_MAPPINGS => {
                    for (i, c) in font_counts.iter_mut().enumerate() {
                        *c = i32_at(d, 4 + i * 4).max(0) as usize;
                    }
                }
                TAG_BIN_DATA => bin_data.push(parse_bin_data(d)),
                TAG_FACE_NAME => {
                    let (face, _) = string_at(d, 1);
                    fonts.push(Font { serif: looks_serif(&face), face });
                }
                TAG_BORDER_FILL => {
                    border_fills.insert(border_fills.len() as u32 + 1, parse_border_fill(d));
                }
                TAG_CHAR_SHAPE => char_shapes.push(d),
                TAG_BULLET => {
                    // 문단 머리 정보 12바이트 뒤에 글머리표 문자
                    let ch = char::from_u32(u16_at(d, 12) as u32).unwrap_or('•');
                    bullets.push(ch.to_string());
                }
                TAG_PARA_SHAPE => para_shapes.push(d),
                _ => {}
            }
        }

        // 언어별 글꼴 목록의 시작 위치
        let mut starts = [0usize; 7];
        for i in 1..7 {
            starts[i] = starts[i - 1] + font_counts[i - 1];
        }
        let font = |lang: usize, id: u16| fonts.get(starts[lang] + id as usize);

        let char_styles = char_shapes
            .iter()
            .enumerate()
            .map(|(i, d)| (i as u32, parse_char_shape(d, &font)))
            .collect();
        let para_styles = para_shapes
            .iter()
            .enumerate()
            .map(|(i, d)| (i as u32, parse_para_shape(d, header, &bullets)))
            .collect();

        Ok(Self { char_styles, para_styles, border_fills, bin_data })
    }
}

fn looks_serif(name: &str) -> bool {
    ["명조", "바탕", "신명", "궁서", "Myungjo", "Batang", "Serif", "Times", "Gungsuh"]
        .iter()
        .any(|k| name.contains(k))
}

fn parse_bin_data(d: &[u8]) -> Option<BinItem> {
    let attr = u16_at(d, 0) as u32;
    // 0: 링크(문서 밖 파일), 1: 포함, 2: 스토리지(OLE)
    if bits(attr, 0, 3) != 1 {
        return None;
    }
    let storage_id = u16_at(d, 2);
    let (ext, _) = string_at(d, 4);
    Some(BinItem { storage_id, extension: ext.to_ascii_lowercase(), compress: bits(attr, 4, 5) })
}

fn parse_char_shape<'a>(d: &[u8], font: &impl Fn(usize, u16) -> Option<&'a Font>) -> CharStyle {
    // 언어별 글꼴 id 7개(u16) → 장평 7 → 자간 7 → 상대 크기 7 → 위치 7 → 기준 크기 → 속성
    let hangul = font(0, u16_at(d, 0));
    let latin = font(1, u16_at(d, 2));
    let mut faces = Vec::new();
    for f in [latin, hangul].into_iter().flatten() {
        if !f.face.is_empty() && !faces.contains(&f.face) {
            faces.push(f.face.clone());
        }
    }
    let attr = u32_at(d, 46);
    // 밑줄 · 취소선의 선 모양이 15면 선이 없는 것이다. 최신 한글은 "없음"을 이렇게 저장한다
    // (같은 서식의 HWPX가 모두 NONE인데 바이너리는 종류 비트가 켜져 있고 모양만 15).
    const NO_LINE: u32 = 15;
    let underline_kind = if bits(attr, 4, 7) == NO_LINE { 0 } else { bits(attr, 2, 3) };
    let strike = bits(attr, 18, 20) != 0 && bits(attr, 26, 29) != NO_LINE;
    CharStyle {
        size: i32_at(d, 42) as f32 / 100.0,
        color: color(u32_at(d, 52)).unwrap_or_else(|| "#000000".into()),
        shade: color(u32_at(d, 60)).filter(|c| c != "#FFFFFF"),
        bold: attr & (1 << 1) != 0,
        italic: attr & 1 != 0,
        // 밑줄 위치: 1 아래, 2 가운데(취소선처럼 보임), 3 위
        underline: matches!(underline_kind, 1 | 3),
        strike: strike || underline_kind == 2,
        superscript: attr & (1 << 15) != 0,
        subscript: attr & (1 << 16) != 0,
        letter_spacing: d.get(21).map(|&b| b as i8 as i32).unwrap_or(0),
        fonts: faces,
        serif: hangul.is_some_and(|f| f.serif),
    }
}

fn parse_para_shape(d: &[u8], header: &FileHeader, bullets: &[String]) -> ParaStyle {
    let attr = u32_at(d, 0);
    let align = match bits(attr, 2, 4) {
        1 => Align::Left,
        2 => Align::Right,
        3 => Align::Center,
        4 | 5 => Align::Distribute,
        _ => Align::Justify,
    };

    // 5.0.2.5부터는 줄 간격 종류 · 값이 뒤쪽에 따로 있다
    let (kind, value) = if header.at_least(5, 0, 2, 5) && d.len() >= 54 {
        (bits(u32_at(d, 46), 0, 4), i32_at(d, 50))
    } else {
        (bits(attr, 0, 1), i32_at(d, 24))
    };
    let line_spacing = match kind {
        1 => LineSpacing::Fixed(value),
        2 => LineSpacing::BetweenLines(value),
        3 => LineSpacing::AtLeast(value),
        _ => LineSpacing::Percent(value),
    };

    // 문단 머리: 3 = 글머리표. 번호는 1부터 센다.
    let bullet = (bits(attr, 23, 24) == 3)
        .then(|| u16_at(d, 30) as usize)
        .and_then(|id| bullets.get(id.checked_sub(1)?).cloned());

    // 여백 · 간격은 HWPX hp:default처럼 실제 값의 두 배로 저장된다
    ParaStyle {
        align,
        left: i32_at(d, 4) / 2,
        right: i32_at(d, 8) / 2,
        indent: i32_at(d, 12) / 2,
        before: i32_at(d, 16) / 2,
        after: i32_at(d, 20) / 2,
        line_spacing,
        page_break_before: attr & (1 << 19) != 0,
        bullet,
    }
}

/// 선 굵기 번호 → mm
const BORDER_WIDTHS: [f32; 16] = [0.1, 0.12, 0.15, 0.2, 0.25, 0.3, 0.4, 0.5, 0.6, 0.7, 1.0, 1.5, 2.0, 3.0, 4.0, 5.0];

fn parse_border_fill(d: &[u8]) -> BorderFill {
    // 속성(u16) 뒤로 왼쪽 · 오른쪽 · 위 · 아래 · 대각선 순서로 (종류 u8, 굵기 u8, 색 u32)
    let border = |i: usize| -> Option<Border> {
        let p = 2 + i * 6;
        let style = match u8_at(d, p) {
            0 => return None,
            1 => BorderStyle::Solid,
            2 | 4 | 5 | 6 => BorderStyle::Dashed,
            3 | 7 => BorderStyle::Dotted,
            8..=12 => BorderStyle::Double,
            _ => BorderStyle::Solid,
        };
        Some(Border {
            style,
            width: BORDER_WIDTHS.get(u8_at(d, p + 1) as usize).copied().unwrap_or(0.12),
            color: color(u32_at(d, p + 2)).unwrap_or_else(|| "#000000".into()),
        })
    };
    let fill_at = 2 + 5 * 6;
    // 채우기 종류 비트: 1 단색, 2 그림, 4 그러데이션
    let fill_kind = u32_at(d, fill_at);
    let background = if fill_kind & 1 != 0 {
        color(u32_at(d, fill_at + 4))
    } else if fill_kind & 4 != 0 {
        // 그러데이션은 HWPX처럼 첫 색으로 대신한다.
        // 종류(u8) · 각도 · 중심 X · 중심 Y · 번짐(u32 ×4) · 색 수(u32) · [색이 3개 이상이면 변곡점 u32] · 색들
        let g = fill_at + 4;
        let count = u32_at(d, g + 17);
        color(u32_at(d, g + 21 + if count > 2 { 4 } else { 0 }))
    } else {
        None
    };
    BorderFill { left: border(0), right: border(1), top: border(2), bottom: border(3), background }
}

// ───────── BodyText ─────────

fn parse_section(recs: &[Record], header: &FileHeader) -> Section {
    let page = recs
        .iter()
        .position(|r| r.tag == TAG_CTRL_HEADER && u32_at(r.data, 0) == CTRL_SECTION)
        .and_then(|i| children(recs, i).into_iter().find(|&j| recs[j].tag == TAG_PAGE_DEF))
        .map(|j| parse_page_def(recs[j].data))
        .unwrap_or_default();

    let top: Vec<usize> = (0..recs.len()).filter(|&i| recs[i].level == 0 && recs[i].tag == TAG_PARA_HEADER).collect();
    let mut paragraphs: Vec<Paragraph> = top.into_iter().map(|i| parse_paragraph(recs, i, header)).collect();
    if let Some(first) = paragraphs.first_mut() {
        first.page_break = false;
    }
    Section { page, paragraphs }
}

fn parse_page_def(d: &[u8]) -> Page {
    let mut page = Page {
        width: i32_at(d, 0),
        height: i32_at(d, 4),
        margin: PageMargin {
            left: i32_at(d, 8),
            right: i32_at(d, 12),
            top: i32_at(d, 16),
            bottom: i32_at(d, 20),
            header: i32_at(d, 24),
            footer: i32_at(d, 28),
        },
    };
    // 속성 0번 비트: 0 = 세로, 1 = 가로. 용지 크기는 세로 기준으로 저장돼 있어 가로면 눕힌다.
    // (실제 A4 세로 문서가 59528 × 84186, 비트 0으로 저장돼 있다)
    if u32_at(d, 36) & 1 == 1 && page.width < page.height {
        std::mem::swap(&mut page.width, &mut page.height);
    }
    page
}

fn parse_paragraph(recs: &[Record], i: usize, header: &FileHeader) -> Paragraph {
    let h = recs[i].data;
    let style = u16_at(h, 8) as u32;
    // 나눔 종류: 0 구역 · 1 다단 · 2 쪽 · 3 단
    let breaks = u8_at(h, 11);

    let kids = children(recs, i);
    let text: Vec<u16> = kids
        .iter()
        .find(|&&j| recs[j].tag == TAG_PARA_TEXT)
        .map(|&j| recs[j].data.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect())
        .unwrap_or_default();
    let shapes: Vec<(u32, u32)> = kids
        .iter()
        .find(|&&j| recs[j].tag == TAG_PARA_CHAR_SHAPE)
        .map(|&j| recs[j].data.chunks_exact(8).map(|c| (u32_at(c, 0), u32_at(c, 4))).collect())
        .unwrap_or_default();
    let ctrls: Vec<usize> = kids.iter().copied().filter(|&j| recs[j].tag == TAG_CTRL_HEADER).collect();

    let char_style_at = |pos: u32| shapes.iter().take_while(|(start, _)| *start <= pos).last().map(|s| s.1).unwrap_or(0);

    let mut inlines = Vec::new();
    let mut run: Vec<u16> = Vec::new();
    let mut run_style = char_style_at(0);
    let mut next_ctrl = 0;
    let mut pos: u32 = 0;
    let mut k = 0;

    let flush = |run: &mut Vec<u16>, style: u32, inlines: &mut Vec<Inline>| {
        if !run.is_empty() {
            push_text(inlines, style, &String::from_utf16_lossy(run));
            run.clear();
        }
    };

    while k < text.len() {
        let code = text[k];
        let style = char_style_at(pos);
        if style != run_style {
            flush(&mut run, run_style, &mut inlines);
            run_style = style;
        }

        if code > 31 {
            run.push(code);
            k += 1;
            pos += 1;
            continue;
        }

        match code {
            // 글자 컨트롤 (1글자 크기)
            0 | 25..=29 => {}
            10 => {
                flush(&mut run, run_style, &mut inlines);
                inlines.push(Inline::LineBreak);
            }
            13 => break,
            24 => run.push('-' as u16),
            30 => run.push(0x00A0),
            31 => run.push(0x3000),
            _ => {
                // 인라인 · 확장 컨트롤 (8글자 크기)
                if code == 9 {
                    flush(&mut run, run_style, &mut inlines);
                    inlines.push(Inline::Tab { style: run_style });
                }
                let extended = matches!(code, 1 | 2 | 3 | 11 | 12 | 14..=18 | 21..=23);
                if extended {
                    if let Some(&c) = ctrls.get(next_ctrl) {
                        if code == 11 {
                            if let Some(obj) = parse_object(recs, c, header) {
                                flush(&mut run, run_style, &mut inlines);
                                inlines.push(obj);
                            }
                        }
                    }
                    next_ctrl += 1;
                }
                k += 8;
                pos += 8;
                continue;
            }
        }
        k += 1;
        pos += 1;
    }
    flush(&mut run, run_style, &mut inlines);

    Paragraph { style, char_style: char_style_at(0), page_break: breaks & 0b0100 != 0, inlines }
}

fn push_text(out: &mut Vec<Inline>, style: u32, s: &str) {
    if let Some(Inline::Text { style: last, text }) = out.last_mut() {
        if *last == style {
            text.push_str(s);
            return;
        }
    }
    out.push(Inline::Text { style, text: s.to_string() });
}

/// 그리기 개체 · 표 컨트롤
fn parse_object(recs: &[Record], c: usize, header: &FileHeader) -> Option<Inline> {
    let d = recs[c].data;
    // 개체 공통 속성: id · 속성 · 세로 · 가로 오프셋 뒤에 너비 · 높이
    let width = i32_at(d, 16);
    let height = i32_at(d, 20);
    match u32_at(d, 0) {
        CTRL_TABLE => parse_table(recs, c, width, header).map(Inline::Table),
        CTRL_GSO => parse_picture(recs, c, width, height).map(Inline::Image),
        _ => None,
    }
}

fn parse_table(recs: &[Record], c: usize, width: i32, header: &FileHeader) -> Option<Table> {
    let kids = children(recs, c);
    let t = recs[*kids.iter().find(|&&j| recs[j].tag == TAG_TABLE)?].data;
    let attr = u32_at(t, 0);
    let row_count = u16_at(t, 4) as usize;
    let col_count = (u16_at(t, 6) as usize).max(1);
    let border_fill_at = 18 + row_count * 2;
    let table_border = u16_at(t, border_fill_at);
    // 표 기본 안쪽 여백: 왼쪽 · 오른쪽 · 위 · 아래 (i16)
    let table_padding = [i16_at(t, 14) as i32, i16_at(t, 12) as i32, i16_at(t, 16) as i32, i16_at(t, 10) as i32];

    // 셀: 문단 목록 머리(LIST_HEADER) 다음에 그 셀의 문단들이 형제로 이어진다
    let mut cells: Vec<(u16, bool, Cell)> = Vec::new();
    let mut col_widths: Vec<Option<i32>> = vec![None; col_count];
    let mut spans = Vec::new();
    let mut idx = 0;
    while idx < kids.len() {
        let j = kids[idx];
        idx += 1;
        if recs[j].tag != TAG_LIST_HEADER {
            continue;
        }
        let l = recs[j].data;
        let para_count = u32_at(l, 0) as usize;
        let list_attr = u32_at(l, 4);
        let (col, row) = (u16_at(l, 8), u16_at(l, 10));
        let (col_span, row_span) = (u16_at(l, 12).max(1), u16_at(l, 14).max(1));
        let (cell_width, cell_height) = (i32_at(l, 16), i32_at(l, 20));
        // 셀 속성 16번 비트: 셀 안 여백 따로 지정, 18번 비트: 제목 셀(쪽마다 반복할 머리글)
        let padding = if list_attr & (1 << 16) != 0 {
            // 왼쪽 · 오른쪽 · 위 · 아래 순으로 저장돼 있다
            [u16_at(l, 28) as i32, u16_at(l, 26) as i32, u16_at(l, 30) as i32, u16_at(l, 24) as i32]
        } else {
            table_padding
        };
        let is_header = list_attr & (1 << 18) != 0;
        let border = u16_at(l, 32);

        let mut paragraphs = Vec::new();
        while paragraphs.len() < para_count && idx < kids.len() && recs[kids[idx]].tag == TAG_PARA_HEADER {
            let mut p = parse_paragraph(recs, kids[idx], header);
            p.page_break = false;
            paragraphs.push(p);
            idx += 1;
        }

        if col_span == 1 && (col as usize) < col_count {
            col_widths[col as usize].get_or_insert(cell_width);
        } else {
            spans.push((col as usize, col_span as usize, cell_width));
        }

        cells.push((
            row,
            is_header,
            Cell {
                col_span: col_span as u32,
                row_span: row_span as u32,
                width: cell_width,
                height: cell_height,
                border_fill: (border > 0).then_some(border as u32),
                v_align: match bits(list_attr, 5, 6) {
                    0 => VAlign::Top,
                    2 => VAlign::Bottom,
                    _ => VAlign::Middle,
                },
                padding,
                paragraphs,
            },
        ));
    }

    let mut rows: Vec<Vec<Cell>> = (0..row_count.max(1)).map(|_| Vec::new()).collect();
    let mut header_rows = vec![false; rows.len()];
    for (row, is_header, cell) in cells {
        let r = (row as usize).min(rows.len() - 1);
        header_rows[r] |= is_header;
        rows[r].push(cell);
    }

    Some(Table {
        width,
        col_widths: resolve_col_widths(col_widths, &spans, width),
        border_fill: (table_border > 0).then_some(table_border as u32),
        rows,
        // 머리글 반복이 켜져 있으면 맨 위의 제목 셀 행들을 쪽마다 다시 그린다
        repeat_rows: if attr & (1 << 2) != 0 { header_rows.iter().take_while(|h| **h).count() } else { 0 },
    })
}

fn parse_picture(recs: &[Record], c: usize, width: i32, height: i32) -> Option<Image> {
    let shape = children(recs, c).into_iter().find(|&j| recs[j].tag == TAG_SHAPE_COMPONENT)?;
    if u32_at(recs[shape].data, 0) != SHAPE_PICTURE {
        return None;
    }
    let pic = children(recs, shape).into_iter().find(|&j| recs[j].tag == TAG_SHAPE_PICTURE)?;
    let d = recs[pic].data;
    // 테두리(12) + 꼭짓점 4개(32) 뒤에 자르기 left · top · right · bottom, 여백(8), 그림 정보
    let crop = [i32_at(d, 44), i32_at(d, 48), i32_at(d, 52), i32_at(d, 56)];
    let bin_id = u16_at(d, 71);
    Some(Image {
        id: image_key(bin_id),
        width,
        height,
        // 이미지 원본 크기를 알아야 비율로 바꿀 수 있어서 나중에(fix_image_clips) 채운다
        clip: Some(Clip { left: crop[0] as f32, top: crop[1] as f32, right: crop[2] as f32, bottom: crop[3] as f32 }),
    })
}

/// 자르기 값(원본 픽셀 × 75 단위)을 원본 대비 비율로 바꾼다. 자르지 않았으면 없앤다.
fn fix_image_clips<R: Read + Seek>(doc: &mut FlowDocument, bins: &[Option<BinItem>], cfb: &mut cfb::CompoundFile<R>, header: &FileHeader) {
    let mut dims: HashMap<String, (f32, f32)> = HashMap::new();
    for (i, bin) in bins.iter().enumerate() {
        let Some(bin) = bin else { continue };
        let path = format!("/BinData/BIN{:04X}.{}", bin.storage_id, bin.extension);
        let Ok(raw) = read_stream(cfb, &path) else { continue };
        let compressed = match bin.compress {
            1 => true,
            2 => false,
            _ => header.compressed,
        };
        let bytes = if compressed { inflate(&raw).unwrap_or(raw) } else { raw };
        if let Ok(size) = imagesize::blob_size(&bytes) {
            dims.insert(image_key(i as u16 + 1), (size.width as f32 * 75.0, size.height as f32 * 75.0));
        }
    }

    let fix = |img: &mut Image| {
        let Some(c) = img.clip.take() else { return };
        let Some(&(w, h)) = dims.get(&img.id) else { return };
        if w <= 0.0 || h <= 0.0 {
            return;
        }
        let clip = Clip {
            left: (c.left / w).clamp(0.0, 1.0),
            top: (c.top / h).clamp(0.0, 1.0),
            right: ((w - c.right) / w).clamp(0.0, 1.0),
            bottom: ((h - c.bottom) / h).clamp(0.0, 1.0),
        };
        let cropped = [clip.left, clip.top, clip.right, clip.bottom].iter().any(|v| *v > 0.001);
        img.clip = cropped.then_some(clip);
    };

    fn walk(paragraphs: &mut [Paragraph], fix: &impl Fn(&mut Image)) {
        for p in paragraphs {
            for inline in &mut p.inlines {
                match inline {
                    Inline::Image(img) => fix(img),
                    Inline::Table(t) => {
                        for cell in t.rows.iter_mut().flatten() {
                            walk(&mut cell.paragraphs, fix);
                        }
                    }
                    _ => {}
                }
            }
        }
    }
    for s in &mut doc.sections {
        walk(&mut s.paragraphs, &fix);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_record_headers() {
        // 태그 0x42 · 깊이 1 · 크기 2, 그리고 크기가 0xFFF라서 다음 4바이트가 실제 크기인 레코드
        let mut data = Vec::new();
        data.extend_from_slice(&(0x42u32 | (1 << 10) | (2 << 20)).to_le_bytes());
        data.extend_from_slice(&[0xAA, 0xBB]);
        data.extend_from_slice(&(0x43u32 | (0xFFF << 20)).to_le_bytes());
        data.extend_from_slice(&3u32.to_le_bytes());
        data.extend_from_slice(&[1, 2, 3]);
        let recs = records(&data).unwrap();
        assert_eq!(recs.len(), 2);
        assert_eq!((recs[0].tag, recs[0].level, recs[0].data), (0x42, 1, &[0xAA, 0xBB][..]));
        assert_eq!((recs[1].tag, recs[1].level, recs[1].data.len()), (0x43, 0, 3));
    }

    #[test]
    fn rejects_truncated_record() {
        let data = (0x42u32 | (10 << 20)).to_le_bytes();
        assert!(records(&data).is_err());
    }

    #[test]
    fn decodes_colorref() {
        assert_eq!(color(0x00332211).as_deref(), Some("#112233"));
        assert_eq!(color(0xFFFFFFFF), None);
    }

    fn sample(name: &str) -> FlowDocument {
        read(&Path::new(env!("CARGO_MANIFEST_DIR")).join("../test_file/hwp-rs").join(name)).unwrap()
    }

    #[test]
    fn reads_hello_world() {
        let doc = sample("hello_world.hwp");
        let page = &doc.sections[0].page;
        assert_eq!((page.width, page.height), (59528, 84186), "A4 세로");
        let text: String = doc.sections[0].paragraphs[0]
            .inlines
            .iter()
            .filter_map(|i| if let Inline::Text { text, .. } = i { Some(text.as_str()) } else { None })
            .collect();
        assert_eq!(text, "Hello World!");
    }

    #[test]
    fn reads_gradation_fill_as_first_color() {
        let doc = sample("gradation_fill.hwp");
        assert!(doc.border_fills.values().any(|b| b.background.is_some()));
    }

    #[test]
    fn opens_all_hwp_rs_samples() {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../test_file/hwp-rs");
        for entry in std::fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            if path.extension().and_then(|e| e.to_str()) == Some("hwp") {
                read(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
            }
        }
    }

    #[test]
    fn rejects_non_ole() {
        let err = read_from(std::io::Cursor::new(b"not an ole file".to_vec())).unwrap_err();
        assert!(err.contains("OLE"));
    }

    /// 실제 HWP 파일 확인용. 저장소에 올리지 않는 문서가 들어 있는 폴더를 지정해서 돌린다.
    ///   OMNIDOC_HWP_DIR=... cargo test hwp::tests::real_files -- --ignored --nocapture
    #[test]
    #[ignore]
    fn real_files() {
        let dir = std::env::var("OMNIDOC_HWP_DIR").expect("OMNIDOC_HWP_DIR");
        for entry in std::fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            if path.extension().and_then(|e| e.to_str()) != Some("hwp") {
                continue;
            }
            let started = std::time::Instant::now();
            match read(&path) {
                Ok(doc) => {
                    let paragraphs: usize = doc.sections.iter().map(|s| s.paragraphs.len()).sum();
                    let inlines = || doc.sections.iter().flat_map(|s| &s.paragraphs).flat_map(|p| &p.inlines);
                    let text: String = inlines()
                        .filter_map(|i| if let Inline::Text { text, .. } = i { Some(text.as_str()) } else { None })
                        .collect::<String>()
                        .chars()
                        .take(40)
                        .collect();
                    println!(
                        "{}: {} ms, 구역 {}, 문단 {paragraphs}, 표 {}, 그림 {}, 이미지 {}, 글자 모양 {}, 문단 모양 {}, 테두리 {}
  용지 {:?}
  본문 앞부분: {text}",
                        path.file_name().unwrap().to_string_lossy(),
                        started.elapsed().as_millis(),
                        doc.sections.len(),
                        inlines().filter(|i| matches!(i, Inline::Table(_))).count(),
                        inlines().filter(|i| matches!(i, Inline::Image(_))).count(),
                        doc.images.len(),
                        doc.char_styles.len(),
                        doc.para_styles.len(),
                        doc.border_fills.len(),
                        (doc.sections[0].page.width, doc.sections[0].page.height),
                    );
                }
                Err(e) => println!("{}: 실패 - {e}", path.file_name().unwrap().to_string_lossy()),
            }
        }
    }
}

/// 임의의 HWP를 JSON으로 내보낸다 (로컬 확인용, 결과는 커밋하지 않는 위치에 둔다).
///   OMNIDOC_EXPORT_SRC=... OMNIDOC_EXPORT_DST=... cargo test hwp::export_json -- --ignored
#[cfg(test)]
#[test]
#[ignore]
fn export_json() {
    let src = std::env::var("OMNIDOC_EXPORT_SRC").expect("OMNIDOC_EXPORT_SRC");
    let dst = std::env::var("OMNIDOC_EXPORT_DST").expect("OMNIDOC_EXPORT_DST");
    let doc = read(Path::new(&src)).unwrap();
    std::fs::write(dst, serde_json::to_string(&doc).unwrap()).unwrap();
}
