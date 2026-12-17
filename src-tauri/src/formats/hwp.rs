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
//!
//! 본 제품은 한글과컴퓨터의 글 문서 파일(.hwp) 공개 문서를 참고하여 개발하였습니다.

use super::common::{apply_numbering, carry_page_decorations, export_lists, HeadInfo, NumberLevel, Numbering};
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
const TAG_TAB_DEF: u16 = 0x16;
const TAG_NUMBERING: u16 = 0x17;
const TAG_BULLET: u16 = 0x18;
const TAG_PARA_SHAPE: u16 = 0x19;

// BodyText 레코드 태그
const TAG_PARA_HEADER: u16 = 0x42;
const TAG_PARA_TEXT: u16 = 0x43;
const TAG_PARA_CHAR_SHAPE: u16 = 0x44;
const TAG_CTRL_HEADER: u16 = 0x47;
const TAG_LIST_HEADER: u16 = 0x48;
const TAG_PAGE_DEF: u16 = 0x49;
pub(super) const TAG_PARA_RANGE_TAG: u16 = 0x46;
/// 영역 태그 종류: 형광펜
pub(super) const RANGE_MARKPEN: u32 = 2;
const TAG_PAGE_BORDER_FILL: u16 = 0x4B;
const TAG_SHAPE_COMPONENT: u16 = 0x4C;
const TAG_TABLE: u16 = 0x4D;
const TAG_SHAPE_LINE: u16 = 0x4E;
const TAG_SHAPE_RECT: u16 = 0x4F;
const TAG_SHAPE_POLYGON: u16 = 0x52;
const TAG_SHAPE_CURVE: u16 = 0x53;
const TAG_SHAPE_PICTURE: u16 = 0x55;
const TAG_EQEDIT: u16 = 0x58;

const fn ctrl_id(s: &[u8; 4]) -> u32 {
    ((s[0] as u32) << 24) | ((s[1] as u32) << 16) | ((s[2] as u32) << 8) | s[3] as u32
}
const CTRL_TABLE: u32 = ctrl_id(b"tbl ");
const CTRL_GSO: u32 = ctrl_id(b"gso ");
const CTRL_EQUATION: u32 = ctrl_id(b"eqed");
const CTRL_SECTION: u32 = ctrl_id(b"secd");
const CTRL_COLUMNS: u32 = ctrl_id(b"cold");
const CTRL_HEADER_TEXT: u32 = ctrl_id(b"head");
const CTRL_FOOTER_TEXT: u32 = ctrl_id(b"foot");
const CTRL_PAGE_NUMBER: u32 = ctrl_id(b"pgnp");
const CTRL_AUTO_NUMBER: u32 = ctrl_id(b"atno");
const CTRL_NEW_NUMBER: u32 = ctrl_id(b"nwno");
const CTRL_PAGE_HIDE: u32 = ctrl_id(b"pghd");
const CTRL_FOOTNOTE: u32 = ctrl_id(b"fn  ");
const CTRL_ENDNOTE: u32 = ctrl_id(b"en  ");
const CTRL_COMPOSE: u32 = ctrl_id(b"tcmp");
const CTRL_DUTMAL: u32 = ctrl_id(b"tdut");

/// 글자 겹치기 테두리 번호 → HWPX 이름
const COMPOSE_CIRCLES: [&str; 14] = [
    "CHAR",
    "SHAPE_CIRCLE",
    "SHAPE_REVERSAL_CIRCLE",
    "SHAPE_RECTANGLE",
    "SHAPE_REVERSAL_RECTANGLE",
    "SHAPE_TRIANGLE",
    "SHAPE_REVERSAL_TIRANGLE",
    "SHAPE_LIGHT",
    "SHAPE_RHOMBUS",
    "SHAPE_REVERSAL_RHOMBUS",
    "SHAPE_ROUNDED_RECT",
    "SHAPE_EMPTY_CIRCULATE_TRIANGLE",
    "SHAPE_THIN_CIRCULATE_TRIANGLE",
    "SHAPE_THICK_CIRCULATE_TRIANGLE",
];

/// 글자 겹치기(tcmp: 글자 수 · 글자들 · 테두리 · 안 글자 크기 · 펼침) · 덧말(tdut: 본말 · 덧말 · 위치)의 그릴 내용
fn hwp_shown(d: &[u8], style: u32) -> Option<Shown> {
    match u32_at(d, 0) {
        CTRL_COMPOSE => {
            let (text, p) = string_at(d, 4);
            let text: String = text.chars().filter(|c| *c != '\0').collect();
            (!text.is_empty()).then(|| Shown::Compose {
                style,
                text,
                circle: COMPOSE_CIRCLES.get(u8_at(d, p) as usize).unwrap_or(&"CHAR").to_string(),
                size: u8_at(d, p + 1) as i8 as i32,
                spread: u8_at(d, p + 2) != 0,
            })
        }
        CTRL_DUTMAL => {
            let (main, p) = string_at(d, 4);
            let (sub, p) = string_at(d, p);
            Some(Shown::Dutmal { style, main, sub, below: u32_at(d, p) == 1 })
        }
        _ => None,
    }
}
const FIELD_HYPERLINK: u32 = ctrl_id(b"%hlk");
const SHAPE_PICTURE: u32 = ctrl_id(b"$pic");
const SHAPE_RECT: u32 = ctrl_id(b"$rec");
const SHAPE_ELLIPSE: u32 = ctrl_id(b"$ell");
const SHAPE_ARC: u32 = ctrl_id(b"$arc");
const SHAPE_LINE: u32 = ctrl_id(b"$lin");
const SHAPE_CONNECT_LINE: u32 = ctrl_id(b"$col");
const SHAPE_POLYGON: u32 = ctrl_id(b"$pol");
const SHAPE_CURVE: u32 = ctrl_id(b"$cur");
const SHAPE_CONTAINER: u32 = ctrl_id(b"$con");

/// 파일 경로로 읽기 (테스트 · JSON 내보내기용. 앱은 원본을 보관하려고 read_from을 쓴다)
#[allow(dead_code)]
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

    let doc_info = header.unpack(read_stream(&mut cfb, "/DocInfo")?)?;
    PART.with(|p| p.set(HEADER_PART));
    let mut info = DocInfo::parse(&records(&doc_info)?, &header)?;

    // 스타일 표는 문서로 옮기고, 번호 정의 · 그림 목록은 아래에서 더 쓴다
    let mut doc = FlowDocument {
        char_styles: std::mem::take(&mut info.char_styles),
        para_styles: std::mem::take(&mut info.para_styles),
        border_fills: std::mem::take(&mut info.border_fills),
        ..Default::default()
    };

    // 배포용 문서는 본문이 ViewText 아래에 암호화돼 있다. 열람은 누구나 할 수 있게 만든 형식이라
    // 풀어서 보여 주되, 작성자가 막아 둔 복사는 화면에서도 막는다(copy_protected).
    doc.copy_protected = header.distribution;
    let storage = if header.distribution { "ViewText" } else { "BodyText" };
    let mut outline_ids = Vec::new();
    for i in 0.. {
        let path = format!("/{storage}/Section{i}");
        if !cfb.is_stream(&path) {
            break;
        }
        let mut raw = read_stream(&mut cfb, &path)?;
        if header.distribution {
            raw = decrypt_distribution(&raw)?;
        }
        let data = header.unpack(raw)?;
        let recs = records(&data)?;
        PART.with(|p| p.set(i + 1));
        outline_ids.push(outline_numbering_id(&recs) as u32);
        doc.sections.push(parse_section(&recs, &header));
    }
    PART.with(|p| p.set(HEADER_PART));
    if doc.sections.is_empty() {
        return Err("본문(BodyText)이 없는 문서입니다.".into());
    }
    carry_page_decorations(&mut doc.sections);
    apply_numbering(&mut doc.sections, &info.numbering, &outline_ids);
    export_lists(&mut doc, &info.numbering, &outline_ids);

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
        // WMF · EMF는 브라우저가 못 그려서 SVG로 바꾼다
        if let Some(svg) = super::metafile::to_svg_url(&bytes) {
            doc.images.insert(image_key(index as u16 + 1), svg);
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

/// 배포용 문서 본문 풀기.
/// 첫 레코드(배포용 문서 데이터, 256바이트)를 시드로 만든 난수열과 XOR 해서 AES-128 키를 꺼내고,
/// 나머지를 AES-128 ECB로 푼다. (한컴 공개 사양 "배포용 문서" 절)
fn decrypt_distribution(raw: &[u8]) -> Result<Vec<u8>, String> {
    use aes::cipher::{generic_array::GenericArray, BlockDecrypt, KeyInit};

    const TAG_DISTRIBUTE_DOC_DATA: u32 = 0x1C;
    let head = u32_at(raw, 0);
    if head & 0x3FF != TAG_DISTRIBUTE_DOC_DATA || (head >> 20) != 256 || raw.len() < 260 {
        return Err("배포용 문서의 암호 정보가 올바르지 않습니다.".into());
    }
    let data = &raw[4..260];

    // MS C 런타임 rand()와 같은 선형 합동 생성기
    let seed = u32_at(data, 0);
    let mut state = seed;
    let mut rand = || {
        state = state.wrapping_mul(214013).wrapping_add(2531011);
        (state >> 16) & 0x7FFF
    };
    let mut mask = [0u8; 256];
    let mut i = 0;
    while i < 256 {
        let value = (rand() & 0xFF) as u8;
        let times = (rand() & 0x0F) + 1;
        for _ in 0..times {
            if i == 256 {
                break;
            }
            mask[i] = value;
            i += 1;
        }
    }
    let decoded: Vec<u8> = data.iter().zip(mask.iter()).map(|(d, m)| d ^ m).collect();
    let offset = ((seed & 0xF) + 4) as usize;
    let key = &decoded[offset..offset + 16];

    let body = &raw[260..];
    let cipher = aes::Aes128::new_from_slice(key).map_err(|e| e.to_string())?;
    let mut out = body[..body.len() / 16 * 16].to_vec();
    for block in out.chunks_exact_mut(16) {
        cipher.decrypt_block(GenericArray::from_mut_slice(block));
    }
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

pub(super) struct Record<'a> {
    pub(super) tag: u16,
    pub(super) level: u16,
    pub(super) data: &'a [u8],
    /// 레코드 머리가 시작하는 바이트 위치 (풀어 둔 스트림 기준)
    pub(super) start: usize,
    /// 데이터가 끝나는 위치
    pub(super) end: usize,
}

pub(super) fn records(data: &[u8]) -> Result<Vec<Record<'_>>, String> {
    let mut out = Vec::new();
    let mut pos = 0;
    while pos + 4 <= data.len() {
        let start = pos;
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
        out.push(Record { tag, level, data: &data[pos..end], start, end });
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

// ───────── 원본 위치 ─────────

thread_local! {
    /// 지금 읽는 스트림 (Src.part): 0 = DocInfo, 1.. = 구역
    static PART: std::cell::Cell<u32> = const { std::cell::Cell::new(HEADER_PART) };
}

/// 문단 안 인라인 컨트롤(필드 끝 등, CTRL_HEADER가 없는 8글자)의 위치는 이 표시를 단 part로 둔다
pub(super) const INLINE_CTRL: u32 = 0x8000_0000;

/// i번 레코드와 그 자식들의 바이트 범위
fn rec_src(recs: &[Record], i: usize) -> Src {
    let end = subtree_end(recs, i);
    Src { part: PART.with(|p| p.get()), start: recs[i].start as u32, end: recs[end - 1].end as u32 }
}

/// 문단 목록: 목록 머리(LIST_HEADER)부터 마지막 문단 끝까지
fn list_src(recs: &[Record], kids: &[usize], lh: usize, count: usize) -> Src {
    let paras: Vec<usize> = kids[lh + 1..].iter().copied().filter(|&j| recs[j].tag == TAG_PARA_HEADER).take(count).collect();
    let last = paras.last().map(|&j| subtree_end(recs, j) - 1).unwrap_or(kids[lh]);
    Src { part: PART.with(|p| p.get()), start: recs[kids[lh]].start as u32, end: recs[last].end as u32 }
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
    numbering: Numbering,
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
        let mut char_srcs: Vec<Src> = Vec::new();
        let mut para_srcs: Vec<Src> = Vec::new();
        let mut fill_srcs: Vec<Src> = Vec::new();
        let src = |r: &Record| Src { part: HEADER_PART, start: r.start as u32, end: r.end as u32 };
        let mut bullets: Vec<String> = Vec::new();
        let mut numberings = Vec::new();
        let mut tab_defs: Vec<(Vec<TabStop>, bool)> = Vec::new();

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
                    fill_srcs.push(src(r));
                }
                TAG_CHAR_SHAPE => {
                    char_shapes.push(d);
                    char_srcs.push(src(r));
                }
                TAG_BULLET => {
                    // 문단 머리 정보 12바이트 뒤에 글머리표 문자
                    let ch = char::from_u32(u16_at(d, 12) as u32).unwrap_or('•');
                    bullets.push(ch.to_string());
                }
                TAG_PARA_SHAPE => {
                    para_shapes.push(d);
                    para_srcs.push(src(r));
                }
                TAG_NUMBERING => numberings.push(parse_numbering(d, header)),
                TAG_TAB_DEF => tab_defs.push(parse_tab_def(d)),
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
            .map(|(i, d)| {
                let mut style = parse_char_shape(d, &font);
                style.src = char_srcs.get(i).copied();
                (i as u32, style)
            })
            .collect();
        let para_styles = para_shapes
            .iter()
            .enumerate()
            .map(|(i, d)| {
                let mut style = parse_para_shape(d, header, &bullets);
                style.src = para_srcs.get(i).copied();
                // 탭 정의 번호(u16 @28)는 0부터
                if let Some((tabs, auto_right)) = tab_defs.get(u16_at(d, 28) as usize) {
                    style.tabs = tabs.clone();
                    style.auto_tab_right = *auto_right;
                }
                (i as u32, style)
            })
            .collect();

        // 문단 모양마다 머리 정보, 번호 정의는 1부터 센 번호로
        let numbering = Numbering {
            heads: para_shapes
                .iter()
                .enumerate()
                .map(|(i, d)| {
                    let attr = u32_at(d, 0);
                    (i as u32, HeadInfo { kind: bits(attr, 23, 24), level: bits(attr, 25, 27) as usize, numbering: u16_at(d, 30) as u32 })
                })
                .collect(),
            definitions: numberings.into_iter().enumerate().map(|(i, levels)| (i as u32 + 1, levels)).collect(),
        };

        for (k, fill) in border_fills.values_mut().enumerate() {
            fill.src = fill_srcs.get(k).copied();
        }
        Ok(Self { numbering, char_styles, para_styles, border_fills, bin_data })
    }
}

fn looks_serif(name: &str) -> bool {
    ["명조", "바탕", "신명", "궁서", "Myungjo", "Batang", "Serif", "Times", "Gungsuh"]
        .iter()
        .any(|k| name.contains(k))
}

/// 문단 번호 정의: 수준 7개 × (문단 머리 12바이트 + 형식 문자열) · 시작 번호(u16) · [수준별 시작 번호 u32 × 7]
/// 번호 모양은 문단 머리 속성 5~8비트 (한컴 기본 개요 번호 1. 가. 1) 가) … 로 확인)
fn parse_numbering(d: &[u8], header: &FileHeader) -> Vec<NumberLevel> {
    let mut p = 0;
    let mut levels = Vec::new();
    for _ in 0..7 {
        let attr = u32_at(d, p);
        let (format, next) = string_at(d, p + 12);
        levels.push(NumberLevel { format, shape: NumberFormat::from_hwp(bits(attr, 5, 8)), start: 1 });
        p = next;
    }
    let start = u16_at(d, p) as u32;
    p += 2;
    if header.at_least(5, 0, 2, 5) && p + 28 <= d.len() {
        for (i, level) in levels.iter_mut().enumerate() {
            level.start = u32_at(d, p + i * 4);
        }
    } else if start > 0 {
        levels[0].start = start;
    }
    for level in &mut levels {
        // 0은 기본값(1부터)으로 본다
        level.start = level.start.max(1);
    }
    levels
}

/// 탭 정의: 속성(0비트 왼쪽 · 1비트 오른쪽 끝 자동 탭) · 개수(i32) · 항목(위치 u32 · 종류 u8 · 채움 u8 · 예약 u16).
/// 위치는 문단 여백처럼 두 배로 저장돼 있다.
fn parse_tab_def(d: &[u8]) -> (Vec<TabStop>, bool) {
    let count = (i32_at(d, 4).max(0) as usize).min(d.len().saturating_sub(8) / 8);
    let tabs = (0..count)
        .map(|k| {
            let p = 8 + k * 8;
            TabStop {
                pos: u32_at(d, p) as i32 / 2,
                kind: match u8_at(d, p + 4) {
                    1 => TabKind::Right,
                    2 => TabKind::Center,
                    3 => TabKind::Decimal,
                    _ => TabKind::Left,
                },
                leader: line_style(u8_at(d, p + 5) as u32),
            }
        })
        .collect();
    (tabs, u32_at(d, 0) & 2 != 0)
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
    // 밑줄 모양(4~7비트, 선 종류) · 색(56바이트), 강조점(21~24비트)
    let underline_style = match bits(attr, 4, 7) {
        1 | 3 | 4 | 5 => Some("dashed"),
        2 | 6 => Some("dotted"),
        7..=10 => Some("double"),
        11 | 12 => Some("wavy"),
        13 | 14 => Some("thick"),
        _ => None,
    }
    .map(String::from);
    let emphasis = match bits(attr, 21, 24) {
        1 | 5 => Some("dot"),
        2 => Some("circle"),
        _ => None,
    }
    .map(String::from);
    let underline_color = if d.len() >= 60 { color(u32_at(d, 56)) } else { None };
    CharStyle { src: None, base: None, caps: false, small_caps: false, underline_style, underline_color, emphasis, revision: None, comment: false,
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
        // 장평(언어별 u8, 한글이 처음) · 속성 8~10비트 외곽선, 11~12비트 그림자, 13 양각, 14 음각
        ratio: d.get(14).map(|&b| b as i32).filter(|r| *r > 0).unwrap_or(100),
        text_shadow: (bits(attr, 11, 12) != 0).then(|| TextShadow {
            color: color(u32_at(d, 64)).unwrap_or_else(|| "#B2B2B2".into()),
            x: u8_at(d, 50) as i8 as i32,
            y: u8_at(d, 51) as i8 as i32,
        }),
        outline: bits(attr, 8, 10) != 0,
        emboss: attr & (1 << 13) != 0,
        engrave: attr & (1 << 14) != 0,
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
    // 고정 · 여백만 · 최소 줄 간격도 여백처럼 실제 값의 두 배로 저장된다 (HWPX hp:default 와 같다)
    let line_spacing = match kind {
        1 => LineSpacing::Fixed(value / 2),
        2 => LineSpacing::BetweenLines(value / 2),
        3 => LineSpacing::AtLeast(value / 2),
        _ => LineSpacing::Percent(value),
    };

    // 문단 머리: 3 = 글머리표. 번호는 1부터 센다.
    let bullet = (bits(attr, 23, 24) == 3)
        .then(|| u16_at(d, 30) as usize)
        .and_then(|id| bullets.get(id.checked_sub(1)?).cloned());

    // 여백 · 간격은 HWPX hp:default처럼 실제 값의 두 배로 저장된다
    ParaStyle { src: None, base: None,
        align,
        left: i32_at(d, 4) / 2,
        right: i32_at(d, 8) / 2,
        indent: i32_at(d, 12) / 2,
        before: i32_at(d, 16) / 2,
        after: i32_at(d, 20) / 2,
        line_spacing,
        page_break_before: attr & (1 << 19) != 0,
        bullet,
        list: None,
        // 테두리/배경 id(u16) 뒤로 간격 왼쪽 · 오른쪽 · 위 · 아래(i16)
        border_fill: Some(u16_at(d, 32) as u32).filter(|&id| id > 0),
        border_offset: [i16_at(d, 38) as i32, i16_at(d, 36) as i32, i16_at(d, 40) as i32, i16_at(d, 34) as i32],
        // 속성 28비트: 문단 테두리 연결
        border_connect: attr & (1 << 28) != 0,
        tabs: Vec::new(),
        auto_tab_right: false,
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
    // 대각선: 속성 2~4비트(/) · 5~7비트(\)가 켜져 있으면 다섯째 선 모양으로 긋는다
    let attr = u16_at(d, 0) as u32;
    let diagonal = border(4);
    BorderFill {
        left: border(0),
        right: border(1),
        top: border(2),
        bottom: border(3),
        background,
        slash: diagonal.clone().filter(|_| bits(attr, 2, 4) != 0),
        back_slash: diagonal.filter(|_| bits(attr, 5, 7) != 0),
        src: None,
    }
}

// ───────── BodyText ─────────

/// 구역 정의(secd)가 가리키는 개요 번호 정의 번호 (1부터)
fn outline_numbering_id(recs: &[Record]) -> u16 {
    recs.iter()
        .find(|r| r.tag == TAG_CTRL_HEADER && u32_at(r.data, 0) == CTRL_SECTION)
        .map(|r| u16_at(r.data, 18))
        .unwrap_or(0)
}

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

    // 머리말 · 꼬리말 · 쪽 번호 위치는 본문 문단 안 컨트롤로 들어 있지만 구역 전체에 적용한다
    let mut headers = Vec::new();
    let mut footers = Vec::new();
    let mut page_number = None;
    for c in (0..recs.len()).filter(|&i| recs[i].tag == TAG_CTRL_HEADER) {
        let d = recs[c].data;
        match u32_at(d, 0) {
            id @ (CTRL_HEADER_TEXT | CTRL_FOOTER_TEXT) => {
                let apply = match bits(u32_at(d, 4), 0, 1) {
                    1 => PageApply::Even,
                    2 => PageApply::Odd,
                    _ => PageApply::Both,
                };
                let kids = children(recs, c);
                let lh = kids.iter().position(|&j| recs[j].tag == TAG_LIST_HEADER);
                let paragraphs = lh.map(|lh| list_paragraphs(recs, &kids, lh, header)).unwrap_or_default();
                let list = lh.map(|lh| list_src(recs, &kids, lh, paragraphs.len()));
                // 문단 목록 머리 속성 5~6비트: 세로 정렬
                let v_align = match lh.map(|lh| bits(u32_at(recs[kids[lh]].data, 4), 5, 6)) {
                    Some(1) => VAlign::Middle,
                    Some(2) => VAlign::Bottom,
                    _ if id == CTRL_FOOTER_TEXT => VAlign::Bottom,
                    _ => VAlign::Top,
                };
                let target = if id == CTRL_HEADER_TEXT { &mut headers } else { &mut footers };
                target.push(HeaderFooter { apply, paragraphs, v_align, list });
            }
            CTRL_PAGE_NUMBER => page_number = parse_page_number(d),
            _ => {}
        }
    }

    // 다단: 구역 처음의 단 정의를 쓴다
    let columns = recs.iter().find(|r| r.tag == TAG_CTRL_HEADER && u32_at(r.data, 0) == CTRL_COLUMNS).and_then(|r| parse_columns(r.data));

    let decor = recs
        .iter()
        .position(|r| r.tag == TAG_CTRL_HEADER && u32_at(r.data, 0) == CTRL_SECTION)
        .map(|i| parse_decor(recs, i, header))
        .unwrap_or_default();

    // 단 정의(cold)가 둘째부터 나오는 본문 문단에서 단 설정이 바뀐다
    let mut column_changes = Vec::new();
    let tops: Vec<usize> = (0..recs.len()).filter(|&i| recs[i].level == 0 && recs[i].tag == TAG_PARA_HEADER).collect();
    let mut seen_first = false;
    for (k, &i) in tops.iter().enumerate() {
        for c in children(recs, i).into_iter().filter(|&c| recs[c].tag == TAG_CTRL_HEADER && u32_at(recs[c].data, 0) == CTRL_COLUMNS) {
            if !seen_first {
                seen_first = true;
                continue;
            }
            column_changes.push(ColumnChange { paragraph: k, columns: parse_columns(recs[c].data) });
        }
    }

    Section { list: None, page, paragraphs, headers, footers, page_number, columns, decor, column_changes, sect: None, continuous: false, outline: None }
}

/// 단 정의(cold): 속성(u16: 2~9비트 단 수, 12비트 단 너비 같음) · 단 간격(i16) · [다른 너비면 단마다 너비(u16)]
/// · 속성 윗부분(u16) · 구분선 종류(u8) · 굵기(u8) · 색(u32). 한 단이면 None.
fn parse_columns(d: &[u8]) -> Option<Columns> {
    let attr = u16_at(d, 4) as u32;
    let count = bits(attr, 2, 9);
    if count <= 1 {
        return None;
    }
    let mut p = 8;
    if bits(attr, 12, 12) == 0 {
        p += count as usize * 2;
    }
    p += 2;
    let line = if p + 6 <= d.len() {
        line_style(u8_at(d, p) as u32).map(|style| Border {
            style,
            width: BORDER_WIDTHS.get(u8_at(d, p + 1) as usize).copied().unwrap_or(0.12),
            color: color(u32_at(d, p + 2)).unwrap_or_else(|| "#000000".into()),
        })
    } else {
        None
    };
    Some(Columns { count, gap: i16_at(d, 6) as i32, line })
}

/// 구역 정의(secd) 속성의 첫 쪽 감추기 · 쪽 테두리/배경(양쪽 · 짝수 · 홀수) · 바탕쪽(양쪽 · 홀수 · 짝수 순서)
fn parse_decor(recs: &[Record], secd: usize, header: &FileHeader) -> PageDecor {
    let attr = u32_at(recs[secd].data, 4);
    let on = |bit: u32| attr & (1 << bit) != 0;
    let show = |hide_first: u32, first_only: u32| {
        if on(first_only) {
            ShowOn::FirstOnly
        } else if on(hide_first) {
            ShowOn::HideFirst
        } else {
            ShowOn::All
        }
    };
    let mut decor = PageDecor {
        first: FirstPageHide {
            header: on(0),
            footer: on(1),
            master_page: on(2),
            border: show(3, 8),
            fill: show(4, 9),
            page_number: on(5),
        },
        ..Default::default()
    };
    let kids = children(recs, secd);
    let applies = [PageApply::Both, PageApply::Even, PageApply::Odd];
    for (k, &j) in kids.iter().filter(|&&j| recs[j].tag == TAG_PAGE_BORDER_FILL).enumerate() {
        let d = recs[j].data;
        let a = u32_at(d, 0);
        let border_fill = u16_at(d, 12) as u32;
        if border_fill == 0 {
            continue;
        }
        decor.borders.push(PageBorder {
            apply: applies.get(k).copied().unwrap_or(PageApply::Both),
            border_fill,
            from_paper: a & 1 != 0,
            header_inside: a & 2 != 0,
            footer_inside: a & 4 != 0,
            fill_area: match bits(a, 3, 4) {
                1 => FillArea::Page,
                2 => FillArea::Border,
                _ => FillArea::Paper,
            },
            offset: [u16_at(d, 4) as i32, u16_at(d, 6) as i32, u16_at(d, 8) as i32, u16_at(d, 10) as i32],
        });
    }
    // 바탕쪽: 문단 목록 머리(LIST_HEADER, 뒤에 글 영역 너비 · 높이) + 문단들
    let masters = [MasterApply::Both, MasterApply::Odd, MasterApply::Even];
    for (k, lh) in kids.iter().enumerate().filter(|(_, j)| recs[**j].tag == TAG_LIST_HEADER).map(|(k, _)| k).enumerate() {
        let d = recs[kids[lh]].data;
        decor.master_pages.push(MasterPage {
            apply: masters.get(k).copied().unwrap_or(MasterApply::Both),
            paragraphs: list_paragraphs(recs, &kids, lh, header),
            width: i32_at(d, 8),
            height: i32_at(d, 12),
            duplicate: false,
            front: false,
        });
    }
    decor
}

/// 캡션: 문단 목록 머리 뒤 캡션 속성(0~1비트 방향) · 캡션 폭(u32) · 개체와 사이(i16)
fn parse_caption(recs: &[Record], kids: &[usize], lh: usize, header: &FileHeader) -> Caption {
    let d = recs[kids[lh]].data;
    Caption {
        side: match bits(u32_at(d, 8), 0, 1) {
            0 => CaptionSide::Left,
            1 => CaptionSide::Right,
            2 => CaptionSide::Top,
            _ => CaptionSide::Bottom,
        },
        paragraphs: list_paragraphs(recs, kids, lh, header),
        width: i32_at(d, 12),
        gap: i16_at(d, 16) as i32,
    }
}

/// kids[lh]의 문단 목록 머리(LIST_HEADER) 뒤에 형제로 이어지는 문단들
fn list_paragraphs(recs: &[Record], kids: &[usize], lh: usize, header: &FileHeader) -> Vec<Paragraph> {
    let count = u32_at(recs[kids[lh]].data, 0) as usize;
    kids[lh + 1..]
        .iter()
        .filter(|&&j| recs[j].tag == TAG_PARA_HEADER)
        .take(count)
        .map(|&j| {
            let mut para = parse_paragraph(recs, j, header);
            para.page_break = false;
            para
        })
        .collect()
}

/// 쪽 번호 위치(pgnp): 속성(번호 모양 0~7비트 · 위치 8~11비트) · 사용자 기호 · 앞 · 뒤 장식 문자
fn parse_page_number(d: &[u8]) -> Option<PageNumber> {
    let attr = u32_at(d, 4);
    let position = match bits(attr, 8, 11) {
        1 => PageNumberPosition::TopLeft,
        2 => PageNumberPosition::TopCenter,
        3 => PageNumberPosition::TopRight,
        4 => PageNumberPosition::BottomLeft,
        5 => PageNumberPosition::BottomCenter,
        6 => PageNumberPosition::BottomRight,
        7 => PageNumberPosition::OutsideTop,
        8 => PageNumberPosition::OutsideBottom,
        9 => PageNumberPosition::InsideTop,
        10 => PageNumberPosition::InsideBottom,
        _ => return None,
    };
    let ch = |p: usize| char::from_u32(u16_at(d, p) as u32).filter(|c| *c != '\0').map(String::from).unwrap_or_default();
    Some(PageNumber { position, format: NumberFormat::from_hwp(bits(attr, 0, 7)), prefix: ch(10), suffix: ch(12) })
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
    // 글자 레코드 데이터의 시작 위치 (인라인 컨트롤 위치를 적는 데 쓴다)
    let text_at = kids.iter().find(|&&j| recs[j].tag == TAG_PARA_TEXT).map(|&j| recs[j].end - recs[j].data.len()).unwrap_or(0);

    let char_style_at = |pos: u32| shapes.iter().take_while(|(start, _)| *start <= pos).last().map(|s| s.1).unwrap_or(0);
    // 영역 태그: 시작 · 끝(글자 위치) · 태그(위 8비트 종류, 아래 24비트 값). 종류 2는 형광펜(값은 색).
    let marks: Vec<(u32, u32, String)> = kids
        .iter()
        .find(|&&j| recs[j].tag == TAG_PARA_RANGE_TAG)
        .map(|&j| {
            recs[j]
                .data
                .chunks_exact(12)
                .filter(|c| u32_at(c, 8) >> 24 == RANGE_MARKPEN)
                .filter_map(|c| Some((u32_at(c, 0), u32_at(c, 4), color(u32_at(c, 8) & 0xFF_FFFF)?)))
                .collect()
        })
        .unwrap_or_default();
    let mark_at = |pos: u32| marks.iter().find(|(a, b, _)| *a <= pos && pos < *b).map(|m| m.2.clone());

    let mut inlines = Vec::new();
    let mut run: Vec<u16> = Vec::new();
    let mut run_style = char_style_at(0);
    let mut run_mark = mark_at(0);
    let mut next_ctrl = 0;
    let mut new_page_number = None;
    let mut hide = None;
    let mut pos: u32 = 0;
    let mut k = 0;

    // 하이퍼링크 필드 안의 글자는 주소를 달아 둔다 (필드 시작 = 확장 컨트롤 3, 필드 끝 = 인라인 컨트롤 4)
    let mut link: Option<String> = None;
    let flush = |run: &mut Vec<u16>, style: u32, inlines: &mut Vec<Inline>, link: &Option<String>, mark: &Option<String>| {
        if !run.is_empty() {
            push_text(inlines, style, &String::from_utf16_lossy(run), link.as_deref(), mark.as_deref());
            run.clear();
        }
    };

    while k < text.len() {
        let code = text[k];
        let style = char_style_at(pos);
        let mark = mark_at(pos);
        if style != run_style || mark != run_mark {
            flush(&mut run, run_style, &mut inlines, &link, &run_mark);
            run_style = style;
            run_mark = mark;
        }

        if code > 31 {
            match hanyang_pua(code) {
                Some(jamo) => run.extend_from_slice(jamo),
                None => run.push(code),
            }
            k += 1;
            pos += 1;
            continue;
        }

        match code {
            // 글자 컨트롤 (1글자 크기)
            0 | 25..=29 => {}
            10 => {
                flush(&mut run, run_style, &mut inlines, &link, &run_mark);
                inlines.push(Inline::LineBreak);
            }
            13 => break,
            24 => run.push('-' as u16),
            30 => run.push(0x00A0),
            31 => run.push(0x3000),
            _ => {
                // 인라인 · 확장 컨트롤 (8글자 크기)
                if code == 9 {
                    flush(&mut run, run_style, &mut inlines, &link, &run_mark);
                    inlines.push(Inline::Tab { style: run_style });
                }
                if code == 4 && link.is_some() {
                    flush(&mut run, run_style, &mut inlines, &link, &run_mark);
                    link = None;
                }
                let extended = matches!(code, 1 | 2 | 3 | 11 | 12 | 14..=18 | 21..=23);
                if !extended && code != 9 {
                    // 필드 끝 등 인라인 컨트롤은 그리지 않지만 저장할 때 그대로 옮긴다 (글자 레코드 안 16바이트)
                    flush(&mut run, run_style, &mut inlines, &link, &run_mark);
                    let at = (text_at + k * 2) as u32;
                    inlines.push(Inline::Hidden { src: Src { part: PART.with(|p| p.get()) | INLINE_CTRL, start: at, end: at + 16 }, show: None });
                }
                if extended {
                    if let Some(&c) = ctrls.get(next_ctrl) {
                        // 컨트롤 앞까지의 글자를 먼저 내보내야 컨트롤이 만든 개체 하나만 세어 원본 위치를 단다
                        flush(&mut run, run_style, &mut inlines, &link, &run_mark);
                        let before = inlines.len();
                        let d = recs[c].data;
                        match u32_at(d, 0) {
                            CTRL_TABLE | CTRL_GSO | CTRL_EQUATION => {
                                if let Some(obj) = parse_object(recs, c, run_style, header) {
                                    flush(&mut run, run_style, &mut inlines, &link, &run_mark);
                                    inlines.push(obj);
                                }
                            }
                            // 자동 번호: 속성(종류 0~3비트 · 번호 모양 4~11비트) · 번호(u16)
                            CTRL_AUTO_NUMBER => {
                                flush(&mut run, run_style, &mut inlines, &link, &run_mark);
                                let attr = u32_at(d, 4);
                                let kind = match bits(attr, 0, 3) {
                                    0 => AutoNumberKind::Page,
                                    1 => AutoNumberKind::Footnote,
                                    2 => AutoNumberKind::Endnote,
                                    3 => AutoNumberKind::Picture,
                                    4 => AutoNumberKind::Table,
                                    _ => AutoNumberKind::Equation,
                                };
                                // 번호(u16) 뒤로 사용자 기호 · 앞 · 뒤 장식 문자(u16)
                                let ch = |p: usize| char::from_u32(u16_at(d, p) as u32).filter(|c| *c != '\0').map(String::from).unwrap_or_default();
                                inlines.push(Inline::AutoNumber { src: None,
                                    style: run_style,
                                    kind,
                                    format: NumberFormat::from_hwp(bits(attr, 4, 11)),
                                    number: u16_at(d, 8) as u32,
                                    prefix: ch(12),
                                    suffix: ch(14),
                                });
                            }
                            // 새 번호로 시작: 종류가 쪽 번호(0)일 때만 쓴다
                            CTRL_NEW_NUMBER if bits(u32_at(d, 4), 0, 3) == 0 => {
                                new_page_number = Some(u16_at(d, 8) as u32);
                            }
                            // 감추기: 0 머리말 · 1 꼬리말 · 5 쪽 번호
                            CTRL_PAGE_HIDE => {
                                let attr = u32_at(d, 4);
                                hide = Some(PageHide { header: attr & 1 != 0, footer: attr & 2 != 0, page_number: attr & 0x20 != 0 });
                            }
                            FIELD_HYPERLINK => {
                                flush(&mut run, run_style, &mut inlines, &link, &run_mark);
                                link = hyperlink_url(&string_at(d, 9).0);
                            }
                            id @ (CTRL_FOOTNOTE | CTRL_ENDNOTE) => {
                                flush(&mut run, run_style, &mut inlines, &link, &run_mark);
                                let kids = children(recs, c);
                                let lh = kids.iter().position(|&j| recs[j].tag == TAG_LIST_HEADER);
                                let paragraphs = lh.map(|lh| list_paragraphs(recs, &kids, lh, header)).unwrap_or_default();
                                let list = lh.map(|lh| list_src(recs, &kids, lh, paragraphs.len()));
                                inlines.push(Inline::Note { src: None, list, style: run_style, endnote: id == CTRL_ENDNOTE, paragraphs });
                            }
                            _ => {}
                        }
                        // 컨트롤 하나: 개체가 생겼으면 원본 위치를 달고, 아니면 그리지 않는 조각으로 남긴다
                        if inlines.len() == before {
                            flush(&mut run, run_style, &mut inlines, &link, &run_mark);
                            inlines.push(Inline::Hidden { src: rec_src(recs, c), show: hwp_shown(recs[c].data, run_style) });
                        } else if inlines.len() == before + 1 {
                            let src = Some(rec_src(recs, c));
                            match inlines.last_mut() {
                                Some(Inline::Table(t)) => t.src = src,
                                Some(Inline::Shape(sh)) => sh.src = src,
                                Some(Inline::Equation(e)) => e.src = src,
                                Some(Inline::AutoNumber { src: s, .. }) | Some(Inline::Note { src: s, .. }) => *s = src,
                                _ => {}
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
    flush(&mut run, run_style, &mut inlines, &link, &run_mark);

    let mut para = Paragraph::new(style, char_style_at(0), breaks & 0b0100 != 0, inlines);
    para.page_number_reset = new_page_number;
    para.hide = hide;
    para.src = Some(rec_src(recs, i));
    para
}

/// 한컴 옛한글 사용자 정의 영역(한양 PUA) 글자 → 첫가끝 자모 (KTUG 변환표)
fn hanyang_pua(code: u16) -> Option<&'static [u16]> {
    super::hanyang::to_jamo(code)
}

fn push_text(out: &mut Vec<Inline>, style: u32, s: &str, link: Option<&str>, mark: Option<&str>) {
    if let Some(Inline::Text { style: last, text, link: last_link, mark: last_mark }) = out.last_mut() {
        if *last == style && last_link.as_deref() == link && last_mark.as_deref() == mark {
            text.push_str(s);
            return;
        }
    }
    out.push(Inline::Text { style, text: s.to_string(), link: link.map(String::from), mark: mark.map(String::from) });
}

/// 하이퍼링크 필드 명령("http\\://주소;1;0;0;")에서 문서 밖 주소만 꺼낸다. "?#…"는 문서 안 책갈피라 뺀다.
fn hyperlink_url(command: &str) -> Option<String> {
    let url = command.split(';').next()?.replace("\\:", ":");
    let lower = url.to_ascii_lowercase();
    (lower.starts_with("http://") || lower.starts_with("https://") || lower.starts_with("mailto:")).then_some(url)
}

/// 그리기 개체 · 표 · 수식 컨트롤
fn parse_object(recs: &[Record], c: usize, style: u32, header: &FileHeader) -> Option<Inline> {
    let d = recs[c].data;
    // 개체 공통 속성: id · 속성 · 세로 · 가로 오프셋 뒤에 너비 · 높이
    let width = i32_at(d, 16);
    let height = i32_at(d, 20);
    match u32_at(d, 0) {
        CTRL_TABLE => parse_table(recs, c, width, header).map(Inline::Table),
        CTRL_GSO => {
            let kids = children(recs, c);
            let at = kids.iter().position(|&j| recs[j].tag == TAG_SHAPE_COMPONENT)?;
            let component = kids[at];
            let mut shape = parse_shape(recs, component, true, header)?;
            // 개체 요소보다 앞에 있는 문단 목록은 캡션이다
            shape.caption = kids[..at].iter().position(|&j| recs[j].tag == TAG_LIST_HEADER).map(|lh| parse_caption(recs, &kids, lh, header));
            // 맨 바깥 개체의 크기 · 위치는 공통 속성 값이 기준이다
            shape.width = width;
            shape.height = height;
            shape.x = 0;
            shape.y = 0;
            shape.placement = parse_placement(d);
            Some(Inline::Shape(shape))
        }
        CTRL_EQUATION => {
            // 수식 정보: 속성(u32) · 스크립트 · 글자 크기(HWPUNIT) · 글자 색 · 기준선(i16) · 버전 · 글꼴 이름
            let e = recs[children(recs, c).into_iter().find(|&j| recs[j].tag == TAG_EQEDIT)?].data;
            let (script, p) = string_at(e, 4);
            let font_size = i32_at(e, p);
            let baseline = i16_at(e, p + 8) as i32;
            Some(Inline::Equation(Equation { src: None, mathml: None,
                style,
                script,
                width,
                height,
                baseline: if baseline > 0 { baseline } else { 85 },
                color: color(u32_at(e, p + 4)).unwrap_or_else(|| "#000000".into()),
                font_size: if font_size > 0 { font_size } else { 1000 },
                placement: parse_placement(d),
                // 개체 공통 속성의 바깥 여백(HWPUNIT16): 왼쪽 · 오른쪽 · 위 · 아래
                margin: [i16_at(d, 28) as i32, i16_at(d, 30) as i32],
            }))
        }
        _ => None,
    }
}

/// 개체 공통 속성의 위치 정보. 글자처럼 취급하면 None.
fn parse_placement(d: &[u8]) -> Option<Placement> {
    let attr = u32_at(d, 4);
    if attr & 1 != 0 {
        return None;
    }
    let align = |v: u32| match v {
        1 => PosAlign::Center,
        2 | 4 => PosAlign::End,
        _ => PosAlign::Start,
    };
    Some(Placement {
        vert_rel: match bits(attr, 3, 4) {
            0 => RelTo::Paper,
            1 => RelTo::Page,
            _ => RelTo::Para,
        },
        horz_rel: match bits(attr, 8, 9) {
            0 => RelTo::Paper,
            1 => RelTo::Page,
            2 => RelTo::Column,
            _ => RelTo::Para,
        },
        vert_align: align(bits(attr, 5, 7)),
        horz_align: align(bits(attr, 10, 12)),
        y: i32_at(d, 8),
        x: i32_at(d, 12),
        // 0 어울림 · 1 자리 차지 · 2 글 뒤로 · 3 글 앞으로 (한글이 만든 파일: 표는 1, 그린 개체는 3 이 기본)
        wrap: match bits(attr, 21, 23) {
            1 => TextWrap::TopAndBottom,
            2 => TextWrap::BehindText,
            3 => TextWrap::InFrontOfText,
            _ => TextWrap::Square,
        },
    })
}

/// 도형 요소(SHAPE_COMPONENT) 하나. top_level이면 개체 id가 두 번 들어 있다.
fn parse_shape(recs: &[Record], i: usize, top_level: bool, header: &FileHeader) -> Option<Shape> {
    let d = recs[i].data;
    let kind_id = u32_at(d, 0);
    let mut p = if top_level { 8 } else { 4 };
    let (x, y) = (i32_at(d, p), i32_at(d, p + 4));
    p += 8 + 4; // 묶음 깊이 · 버전
    let (orig_w, orig_h) = (i32_at(d, p), i32_at(d, p + 4));
    let (cur_w, cur_h) = (i32_at(d, p + 8), i32_at(d, p + 12));
    p += 16 + 4; // 뒤집기 속성
    let rotation = i16_at(d, p) as f32;
    p += 2 + 8; // 회전 중심
    let matrices = u16_at(d, p) as usize;
    p += 2 + 48 + matrices * 96; // 이동 행렬 + (크기 · 회전 행렬) × n
    if kind_id == SHAPE_CONTAINER {
        let count = u16_at(d, p) as usize;
        p += 2 + count * 4 + 4;
    }

    // 테두리선: 색 · 굵기 · 속성(종류 0~5비트) · 바깥/안쪽
    let line = (p + 13 <= d.len())
        .then(|| {
            let attr = u32_at(d, p + 8);
            // 화살표: 시작 10~15비트 · 끝 16~21비트 모양, 22~25 · 26~29비트 크기, 30 · 31비트 채움
            let arrow = |kind: u32, size: u32, fill: bool| -> Option<Arrow> {
                let kind = match kind {
                    1 => "arrow",
                    2 => "spear",
                    3 => "concave",
                    4 => "diamond",
                    5 => "circle",
                    6 => "box",
                    _ => return None,
                };
                Some(Arrow { kind: kind.into(), filled: fill || matches!(kind, "arrow" | "spear" | "concave"), size: size.min(8) as u8 })
            };
            line_style(bits(attr, 0, 5)).map(|style| ShapeLine {
                color: color(u32_at(d, p)).unwrap_or_else(|| "#000000".into()),
                width: i32_at(d, p + 4),
                style,
                head: arrow(bits(attr, 10, 15), bits(attr, 22, 25), attr & (1 << 30) != 0),
                tail: arrow(bits(attr, 16, 21), bits(attr, 26, 29), attr & (1 << 31) != 0),
            })
        })
        .flatten();
    p += 13;
    let (fill, after_fill) = if p + 4 <= d.len() { parse_fill(d, p) } else { (None, None) };
    let shadow = after_fill.filter(|&q| q + 22 <= d.len() && u32_at(d, q) != 0).map(|q| ShapeShadow {
        color: color(u32_at(d, q + 4)).unwrap_or_else(|| "#808080".into()),
        x: i32_at(d, q + 8),
        y: i32_at(d, q + 12),
        // 채우기와 달리 그림자의 마지막 바이트는 불투명도다 (그림자 있는 샘플이 0xFF, 없는 도형은 0)
        opacity: match u8_at(d, q + 21) {
            0 => 1.0,
            a => a as f32 / 255.0,
        },
    });

    let kids = children(recs, i);
    let child = |tag: u16| kids.iter().copied().find(|&j| recs[j].tag == tag);
    let norm = |px: i32, py: i32| [px as f32 / orig_w.max(1) as f32, py as f32 / orig_h.max(1) as f32];

    let kind = match kind_id {
        SHAPE_RECT => ShapeKind::Rect { radius: child(TAG_SHAPE_RECT).map(|j| u8_at(recs[j].data, 0) as f32).unwrap_or(0.0) },
        SHAPE_ELLIPSE | SHAPE_ARC => ShapeKind::Ellipse,
        SHAPE_LINE | SHAPE_CONNECT_LINE => {
            let l = recs[child(TAG_SHAPE_LINE)?].data;
            let [x1, y1] = norm(i32_at(l, 0), i32_at(l, 4));
            let [x2, y2] = norm(i32_at(l, 8), i32_at(l, 12));
            ShapeKind::Line { x1, y1, x2, y2 }
        }
        SHAPE_POLYGON | SHAPE_CURVE => {
            let (tag, closed) = if kind_id == SHAPE_POLYGON { (TAG_SHAPE_POLYGON, true) } else { (TAG_SHAPE_CURVE, false) };
            let r = recs[child(tag)?].data;
            let count = (u32_at(r, 0) as usize).min(r.len().saturating_sub(4) / 8);
            let points = (0..count).map(|k| norm(i32_at(r, 4 + k * 8), i32_at(r, 8 + k * 8))).collect();
            ShapeKind::Polygon { points, closed }
        }
        SHAPE_PICTURE => {
            let pic = recs[child(TAG_SHAPE_PICTURE)?].data;
            // 테두리(12) + 꼭짓점 4개(32) 뒤에 자르기 left · top · right · bottom, 여백(8), 그림 정보
            let crop = [i32_at(pic, 44), i32_at(pic, 48), i32_at(pic, 52), i32_at(pic, 56)];
            // 그림 정보: 밝기(i8) · 대비(i8) · 효과(0 그대로, 1 회색조, 2 흑백) · 그림 번호
            let fx = u8_at(pic, 70);
            let effect = ImageEffect { gray: fx == 1, black_white: fx == 2, bright: u8_at(pic, 68) as i8 as i32, contrast: u8_at(pic, 69) as i8 as i32 };
            let plain = !effect.gray && !effect.black_white && effect.bright == 0 && effect.contrast == 0;
            ShapeKind::Picture {
                image: image_key(u16_at(pic, 71)),
                effect: (!plain).then_some(effect),
                // 이미지 원본 크기를 알아야 비율로 바꿀 수 있어서 나중에(fix_image_clips) 채운다
                clip: Some(Clip { left: crop[0] as f32, top: crop[1] as f32, right: crop[2] as f32, bottom: crop[3] as f32 }),
            }
        }
        SHAPE_CONTAINER => {
            // 자식들의 위치 · 크기는 묶음의 원래 크기 기준이라, 지금 크기에 맞춰 늘리거나 줄인다
            let (sx, sy) = (cur_w as f32 / orig_w.max(1) as f32, cur_h as f32 / orig_h.max(1) as f32);
            let children = kids
                .iter()
                .filter(|&&j| recs[j].tag == TAG_SHAPE_COMPONENT)
                .filter_map(|&j| parse_shape(recs, j, false, header))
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

    // 글상자: 문단 목록 머리 뒤에 그 문단들이 형제로 이어진다
    let text = kids.iter().position(|&j| recs[j].tag == TAG_LIST_HEADER).map(|lh_pos| {
        let l = recs[kids[lh_pos]].data;
        let attr = u32_at(l, 4);
        let paragraphs = list_paragraphs(recs, &kids, lh_pos, header);
        TextBox { list: Some(list_src(recs, &kids, lh_pos, paragraphs.len())),
            paragraphs,
            // 왼쪽 · 오른쪽 · 위 · 아래 (i16)
            padding: [i16_at(l, 12) as i32, i16_at(l, 10) as i32, i16_at(l, 14) as i32, i16_at(l, 8) as i32],
            v_align: match bits(attr, 5, 6) {
                1 => VAlign::Middle,
                2 => VAlign::Bottom,
                _ => VAlign::Top,
            },
        }
    });

    Some(Shape { src: None, kind, width: cur_w, height: cur_h, x, y, placement: None, line, fill, shadow, text, rotation, caption: None })
}

/// 선 종류 번호 → 모양. 0은 선 없음 (테두리/배경과 같은 번호 체계).
fn line_style(kind: u32) -> Option<BorderStyle> {
    Some(match kind {
        0 => return None,
        1 => BorderStyle::Solid,
        2 | 4 | 5 | 6 => BorderStyle::Dashed,
        3 | 7 => BorderStyle::Dotted,
        8..=12 => BorderStyle::Double,
        _ => BorderStyle::Solid,
    })
}

/// 채우기 정보. 두 번째 값은 채우기 다음 위치 (그림 채우기처럼 길이를 모르면 None).
fn parse_fill(d: &[u8], p: usize) -> (Option<ShapeFill>, Option<usize>) {
    let q = p + 4;
    match u32_at(d, p) {
        0 => (None, Some(q + 4)),
        1 => {
            // 배경색 · 무늬색 · 무늬 종류 · 투명도(u8) · 추가 정보 길이(u32)
            let alpha = u8_at(d, q + 12);
            let fill = color(u32_at(d, q)).map(|c| ShapeFill::Color { color: c, opacity: 1.0 - alpha as f32 / 255.0 });
            (fill, Some(q + 17))
        }
        4 => {
            // 종류(u8) · 각도 · 중심 X · 중심 Y · 번짐(u32 ×4) · 색 수 · [변곡점] · 색들 · 추가 정보 수 · 번짐 중심 · 투명도
            let angle = i32_at(d, q + 1);
            let count = (u32_at(d, q + 17) as usize).min(64);
            let colors_at = q + 21 + if count > 2 { 4 } else { 0 };
            let colors = (0..count).filter_map(|k| color(u32_at(d, colors_at + k * 4))).collect();
            (Some(ShapeFill::Gradient { colors, angle }), Some(colors_at + count * 4 + 4 + 2))
        }
        2 => {
            // 채우기 방식(u8) 뒤 그림 정보: 밝기 · 대비 · 효과 · 그림 번호(u16)
            (Some(ShapeFill::Image { image: image_key(u16_at(d, q + 4)) }), None)
        }
        _ => (None, None),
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

    // 표 레코드보다 앞에 있는 문단 목록은 캡션이다. 목록 머리 뒤 캡션 속성 0~1비트가 방향.
    let table_at = kids.iter().position(|&j| recs[j].tag == TAG_TABLE)?;
    let caption = kids[..table_at]
        .iter()
        .position(|&j| recs[j].tag == TAG_LIST_HEADER)
        .map(|lh| parse_caption(recs, &kids, lh, header));

    // 셀: 문단 목록 머리(LIST_HEADER) 다음에 그 셀의 문단들이 형제로 이어진다
    let mut cells: Vec<(u16, bool, Cell)> = Vec::new();
    let mut col_widths: Vec<Option<i32>> = vec![None; col_count];
    let mut spans = Vec::new();
    let mut idx = table_at + 1;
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

        let list_at = idx - 1;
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
            Cell { list: Some(list_src(recs, &kids, list_at, paragraphs.len())), dirty: false, props: None, row_props: None,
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

    Some(Table { src: None, dirty: false,
        width,
        col_widths: resolve_col_widths(col_widths, &spans, width),
        border_fill: (table_border > 0).then_some(table_border as u32),
        rows,
        // 머리글 반복이 켜져 있으면 맨 위의 제목 셀 행들을 쪽마다 다시 그린다
        repeat_rows: if attr & (1 << 2) != 0 { header_rows.iter().take_while(|h| **h).count() } else { 0 },
        caption,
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

    let fix = |image: &str, slot: &mut Option<Clip>| {
        let Some(c) = slot.take() else { return };
        let Some(&(w, h)) = dims.get(image) else { return };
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
        *slot = cropped.then_some(clip);
    };

    fn walk_shape(shape: &mut Shape, fix: &impl Fn(&str, &mut Option<Clip>)) {
        match &mut shape.kind {
            ShapeKind::Picture { image, clip, .. } => fix(image, clip),
            ShapeKind::Group { children } => children.iter_mut().for_each(|c| walk_shape(c, fix)),
            _ => {}
        }
        if let Some(text) = &mut shape.text {
            walk(&mut text.paragraphs, fix);
        }
    }

    fn walk(paragraphs: &mut [Paragraph], fix: &impl Fn(&str, &mut Option<Clip>)) {
        for p in paragraphs {
            for inline in &mut p.inlines {
                match inline {
                    Inline::Shape(shape) => walk_shape(shape, fix),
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
    fn reads_equation_control() {
        // 개체 공통 속성: 글자처럼 취급 · 너비 1953 · 높이 1035 · 바깥 여백 왼쪽 56 · 오른쪽 56
        let mut ctrl = Vec::new();
        ctrl.extend(CTRL_EQUATION.to_le_bytes());
        ctrl.extend(1u32.to_le_bytes());
        ctrl.extend([0u8; 8]);
        ctrl.extend(1953i32.to_le_bytes());
        ctrl.extend(1035i32.to_le_bytes());
        ctrl.extend(0i32.to_le_bytes());
        for m in [56i16, 56, 0, 0] {
            ctrl.extend(m.to_le_bytes());
        }
        let script = "{1} over {2}";
        let mut eq = Vec::new();
        eq.extend(0u32.to_le_bytes());
        eq.extend((script.encode_utf16().count() as u16).to_le_bytes());
        script.encode_utf16().for_each(|u| eq.extend(u.to_le_bytes()));
        eq.extend(900i32.to_le_bytes());
        eq.extend(0x0000FFu32.to_le_bytes());
        eq.extend(86i16.to_le_bytes());
        let recs = [
            Record { tag: TAG_CTRL_HEADER, level: 1, data: &ctrl, start: 0, end: 0 },
            Record { tag: TAG_EQEDIT, level: 2, data: &eq, start: 0, end: 0 },
        ];
        let header = FileHeader { version: 0x05000000, compressed: false, password: false, distribution: false };
        let Some(Inline::Equation(e)) = parse_object(&recs, 0, 3, &header) else { panic!("수식이 아닙니다") };
        assert_eq!(e.script, script);
        assert_eq!((e.width, e.height, e.baseline, e.font_size, e.style), (1953, 1035, 86, 900, 3));
        assert_eq!(e.color, "#FF0000");
        assert_eq!(e.margin, [56, 56]);
        assert!(e.placement.is_none());
    }

    #[test]
    fn extracts_external_hyperlinks() {
        assert_eq!(hyperlink_url("http\\://hangeul.naver.com/font;1;0;0;").as_deref(), Some("http://hangeul.naver.com/font"));
        assert_eq!(hyperlink_url("?#645989673;0;1;0;"), None, "문서 안 책갈피");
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

    fn shapes(doc: &FlowDocument) -> Vec<&Shape> {
        doc.sections[0]
            .paragraphs
            .iter()
            .flat_map(|p| &p.inlines)
            .filter_map(|i| if let Inline::Shape(s) = i { Some(s) } else { None })
            .collect()
    }

    fn text_of(shape: &Shape) -> String {
        shape.text.as_ref().map(|t| t.paragraphs.iter().flat_map(|p| &p.inlines).filter_map(|i| if let Inline::Text { text, .. } = i { Some(text.as_str()) } else { None }).collect()).unwrap_or_default()
    }

    #[test]
    fn reads_text_boxes() {
        let doc = sample("draw_text.hwp");
        let boxes = shapes(&doc);
        assert_eq!(boxes.len(), 2);
        assert!(matches!(boxes[0].kind, ShapeKind::Rect { .. }));
        assert_eq!(text_of(boxes[0]), "글상자1");
        assert_eq!(text_of(boxes[1]), "글상자2");
        let p = boxes[0].placement.as_ref().expect("글 앞/뒤 · 자리 차지 개체");
        assert!(matches!(p.wrap, TextWrap::InFrontOfText));
    }

    #[test]
    fn reads_group_children() {
        let doc = sample("group_with_draw_text.hwp");
        let ShapeKind::Group { children } = &shapes(&doc)[0].kind else { panic!("묶음이어야 함") };
        assert_eq!(children.len(), 2);
        assert!(children.iter().all(|c| matches!(c.kind, ShapeKind::Ellipse)));
        assert!(children[1].x > children[0].x, "두 번째 타원이 오른쪽에 있다");
        assert_eq!(text_of(&children[1]), "테스트2");
    }

    #[test]
    fn reads_shape_fill_line_and_shadow() {
        let image = sample("image_fill.hwp");
        assert!(matches!(shapes(&image)[0].fill, Some(ShapeFill::Image { .. })));

        let shadow = sample("shadow.hwp");
        let s = shapes(&shadow)[0].shadow.clone().expect("그림자");
        assert_eq!((s.color.as_str(), s.x, s.y), ("#318BB2", -1700, 2266));
        assert!(s.opacity > 0.9);

        let line = sample("outline.hwp");
        assert!(matches!(shapes(&line)[0].kind, ShapeKind::Line { .. }));
        assert_eq!(shapes(&line)[0].line.as_ref().map(|l| l.width), Some(33));
    }

    #[test]
    fn carries_headers_and_page_number_to_next_sections() {
        let footer = HeaderFooter { apply: PageApply::Both, paragraphs: vec![], v_align: VAlign::Bottom, list: None };
        let mut sections = vec![
            Section { list: None, page: Page::default(), paragraphs: vec![], headers: vec![HeaderFooter { apply: PageApply::Odd, paragraphs: vec![], v_align: VAlign::Top, list: None }], footers: vec![footer], page_number: None, columns: None, decor: Default::default(), column_changes: vec![], sect: None, continuous: false, outline: None },
            Section { list: None, page: Page::default(), paragraphs: vec![], headers: vec![HeaderFooter { apply: PageApply::Even, paragraphs: vec![], v_align: VAlign::Top, list: None }], footers: vec![], page_number: None, columns: None, decor: Default::default(), column_changes: vec![], sect: None, continuous: false, outline: None },
        ];
        sections[0].page_number = parse_page_number(&[0, 0, 0, 0, 0, 5, 0, 0]);
        carry_page_decorations(&mut sections);
        assert_eq!(sections[1].headers.len(), 2, "홀수용은 이어받고 짝수용은 새것");
        assert_eq!(sections[1].footers.len(), 1);
        assert!(matches!(sections[1].page_number.as_ref().map(|p| p.position), Some(PageNumberPosition::BottomCenter)));
    }

    #[test]
    fn numbers_outline_levels() {
        let level = |format: &str, shape| NumberLevel { format: format.into(), shape, start: 1 };
        let levels = vec![
            level("^1.", NumberFormat::Digit),
            level("^2.", NumberFormat::Hangul),
            level("^3)", NumberFormat::Digit),
            level("^4)", NumberFormat::Hangul),
            level("(^5)", NumberFormat::Digit),
            level("(^6)", NumberFormat::Hangul),
            level("^7", NumberFormat::CircledDigit),
        ];
        let numbering = Numbering {
            heads: [
                (0, HeadInfo { kind: 0, level: 0, numbering: 0 }),
                (1, HeadInfo { kind: 1, level: 0, numbering: 0 }),
                (2, HeadInfo { kind: 1, level: 1, numbering: 0 }),
            ]
            .into_iter()
            .collect(),
            definitions: [(1, levels)].into_iter().collect(),
        };
        let para = |style| Paragraph::new(style, 0, false, vec![]);
        let mut sections = vec![Section { list: None,
            page: Page::default(),
            paragraphs: vec![para(1), para(2), para(2), para(0), para(1), para(2)],
            headers: vec![],
            footers: vec![],
            page_number: None,
            columns: None,
            decor: Default::default(),
            column_changes: vec![],
            sect: None,
            continuous: false,
            outline: None,
        }];
        apply_numbering(&mut sections, &numbering, &[1]);
        let markers: Vec<_> = sections[0].paragraphs.iter().map(|p| p.marker.clone()).collect();
        let s = |v: &str| Some(v.to_string());
        assert_eq!(markers, vec![s("1."), s("가."), s("나."), None, s("2."), s("가.")]);
        assert_eq!(super::super::common::format_number_text("^1.^2.", &numbering.definitions[&1], &[Some(3), Some(2), None, None, None, None, None]), "3.나.");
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
                        inlines().filter(|i| matches!(i, Inline::Shape(_))).count(),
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

/// 진단용: 폴더 안 HWP들에 어떤 컨트롤이 몇 개씩 들어 있는지 센다.
///   OMNIDOC_HWP_DIR=... cargo test hwp::control_census -- --ignored --nocapture
#[cfg(test)]
#[test]
#[ignore]
fn control_census() {
    let dir = std::env::var("OMNIDOC_HWP_DIR").expect("OMNIDOC_HWP_DIR");
    for entry in std::fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        if path.extension().and_then(|e| e.to_str()) != Some("hwp") {
            continue;
        }
        let Ok(mut cfb) = cfb::CompoundFile::open(File::open(&path).unwrap()) else { continue };
        let Ok(header) = FileHeader::parse(&read_stream(&mut cfb, "/FileHeader").unwrap()) else { continue };
        let mut counts = std::collections::BTreeMap::new();
        for i in 0.. {
            let storage = if header.distribution { "ViewText" } else { "BodyText" };
            let Ok(mut raw) = read_stream(&mut cfb, &format!("/{storage}/Section{i}")) else { break };
            if header.distribution {
                raw = decrypt_distribution(&raw).unwrap();
            }
            let body = header.unpack(raw).unwrap();
            for r in records(&body).unwrap().iter().filter(|r| r.tag == TAG_CTRL_HEADER) {
                let mut id = String::from_utf8_lossy(&u32_at(r.data, 0).to_be_bytes()).to_string();
                if u32_at(r.data, 0) == ctrl_id(b"cold") {
                    id = format!("cold×{}", bits(u16_at(r.data, 4) as u32, 2, 9).max(1));
                }
                *counts.entry(id).or_insert(0) += 1;
            }
        }
        println!("{}: {counts:?}", path.file_name().unwrap().to_string_lossy());
    }
}
