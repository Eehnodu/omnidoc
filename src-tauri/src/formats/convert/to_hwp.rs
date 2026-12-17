//! 본 제품은 한글과컴퓨터의 글 문서 파일(.hwp) 공개 문서를 참고하여 개발하였습니다.
//!
//! 새 HWP (5.x 바이너리) 쓰기. 한글이 만든 hello_world.hwp 와 같은 짜임으로 처음부터 만든다:
//! OLE 판 3 복합 파일에 FileHeader · DocInfo · BodyText/SectionN · BinData · PrvText · DocOptions · Scripts ·
//! 요약 정보. DocInfo · 본문 · 그림 모두 raw deflate 로 압축한다 (저장기와 같다).
//! 줄 배치(PARA_LINE_SEG)는 저장기(hwp_write)처럼 문단마다 첫 줄 하나만 적는다 (나머지는 한글이 다시 계산한다).

use super::hancom::*;
use super::layout::{self, Brk, Item};
use super::prepare::{has_content, lone_table};
use super::*;
use crate::formats::common::hyperlink_command;
use flate2::write::DeflateEncoder;
use flate2::Compression;
use std::io::{Cursor, Write};

pub(super) const TAG_DOCUMENT_PROPERTIES: u16 = 0x10;
pub(super) const TAG_ID_MAPPINGS: u16 = 0x11;
pub(super) const TAG_BIN_DATA: u16 = 0x12;
pub(super) const TAG_FACE_NAME: u16 = 0x13;
pub(super) const TAG_BORDER_FILL: u16 = 0x14;
pub(super) const TAG_CHAR_SHAPE: u16 = 0x15;
pub(super) const TAG_TAB_DEF: u16 = 0x16;
pub(super) const TAG_NUMBERING: u16 = 0x17;
pub(super) const TAG_BULLET: u16 = 0x18;
pub(super) const TAG_PARA_SHAPE: u16 = 0x19;
pub(super) const TAG_STYLE: u16 = 0x1A;
const TAG_COMPATIBLE_DOCUMENT: u16 = 0x1E;
const TAG_LAYOUT_COMPATIBILITY: u16 = 0x1F;
pub(super) const TAG_PARA_HEADER: u16 = 0x42;
pub(super) const TAG_PARA_TEXT: u16 = 0x43;
pub(super) const TAG_PARA_CHAR_SHAPE: u16 = 0x44;
pub(super) const TAG_PARA_LINE_SEG: u16 = 0x45;
pub(super) const TAG_PARA_RANGE_TAG: u16 = 0x46;
pub(super) const TAG_CTRL_HEADER: u16 = 0x47;
pub(super) const TAG_LIST_HEADER: u16 = 0x48;
const TAG_PAGE_DEF: u16 = 0x49;
const TAG_FOOTNOTE_SHAPE: u16 = 0x4A;
const TAG_PAGE_BORDER_FILL: u16 = 0x4B;
pub(super) const TAG_SHAPE_COMPONENT: u16 = 0x4C;
pub(super) const TAG_TABLE: u16 = 0x4D;
const TAG_SHAPE_LINE: u16 = 0x4E;
const TAG_SHAPE_RECT: u16 = 0x4F;
const TAG_SHAPE_ELLIPSE: u16 = 0x50;
const TAG_SHAPE_POLYGON: u16 = 0x52;
const TAG_SHAPE_CURVE: u16 = 0x53;
pub(super) const TAG_SHAPE_PICTURE: u16 = 0x55;
const TAG_EQEDIT: u16 = 0x58;

pub(super) const fn ctrl_id(s: &[u8; 4]) -> u32 {
    ((s[0] as u32) << 24) | ((s[1] as u32) << 16) | ((s[2] as u32) << 8) | s[3] as u32
}

const CTRL_SECTION: u32 = ctrl_id(b"secd");
const CTRL_COLUMNS: u32 = ctrl_id(b"cold");
const CTRL_HEADER_TEXT: u32 = ctrl_id(b"head");
const CTRL_FOOTER_TEXT: u32 = ctrl_id(b"foot");
const CTRL_PAGE_NUMBER: u32 = ctrl_id(b"pgnp");
const CTRL_PAGE_HIDE: u32 = ctrl_id(b"pghd");
const CTRL_NEW_NUMBER: u32 = ctrl_id(b"nwno");
const CTRL_AUTO_NUMBER: u32 = ctrl_id(b"atno");
const CTRL_FOOTNOTE: u32 = ctrl_id(b"fn  ");
const CTRL_ENDNOTE: u32 = ctrl_id(b"en  ");
pub(super) const CTRL_TABLE: u32 = ctrl_id(b"tbl ");
pub(super) const CTRL_GSO: u32 = ctrl_id(b"gso ");
const CTRL_EQUATION: u32 = ctrl_id(b"eqed");
const CTRL_DUTMAL: u32 = ctrl_id(b"tdut");
const CTRL_COMPOSE: u32 = ctrl_id(b"tcmp");
const FIELD_HYPERLINK: u32 = ctrl_id(b"%hlk");
const SHAPE_PICTURE: u32 = ctrl_id(b"$pic");
const SHAPE_RECT: u32 = ctrl_id(b"$rec");
const SHAPE_ELLIPSE: u32 = ctrl_id(b"$ell");
const SHAPE_LINE: u32 = ctrl_id(b"$lin");
const SHAPE_POLYGON: u32 = ctrl_id(b"$pol");
const SHAPE_CURVE: u32 = ctrl_id(b"$cur");
const SHAPE_CONTAINER: u32 = ctrl_id(b"$con");

/// 필드 끝 (인라인 컨트롤 4, 8글자). 저장기(hwp_write)와 같은 값.
const FIELD_END_UNITS: [u16; 8] = [4, 0x6C6B, 0x0068, 0, 0, 0, 0, 4];
/// 문단 글자 수의 최상위 비트: 목록의 마지막 문단
pub(super) const LAST_IN_LIST: u32 = 0x8000_0000;
/// 줄 배치 꼬리표: 줄의 첫 조각 · 마지막 조각 (한글 문서의 보통 줄)
const LINE_TAG: u32 = 0x0006_0000;

pub(super) fn write(w: &Work) -> Result<Vec<u8>, String> {
    let mut ids = Ids::new(w);
    ids.scan();
    let mut h = Hw { ids, field: 0, inst: 0x5A00_0000 };
    let sections: Vec<Vec<u8>> = w.secs.iter().map(|s| h.section(s)).collect();
    let doc_info = h.doc_info(sections.len());
    h.pack(doc_info, sections)
}

// ───── 바이트 ─────

/// 레코드 하나 (머리 + 데이터). 크기가 0xFFF 이상이면 크기를 따로 적는다.
pub(super) fn rec(out: &mut Vec<u8>, tag: u16, level: u16, data: &[u8]) {
    let size = data.len();
    let head = tag as u32 | ((level as u32) << 10) | ((size.min(0xFFF) as u32) << 20);
    out.extend_from_slice(&head.to_le_bytes());
    if size >= 0xFFF {
        out.extend_from_slice(&(size as u32).to_le_bytes());
    }
    out.extend_from_slice(data);
}

#[derive(Default)]
struct B(Vec<u8>);

impl B {
    fn new() -> B {
        B(Vec::new())
    }
    fn u8(mut self, v: u8) -> B {
        self.0.push(v);
        self
    }
    fn u16(mut self, v: u16) -> B {
        self.0.extend_from_slice(&v.to_le_bytes());
        self
    }
    fn i16(self, v: i32) -> B {
        self.u16(v.clamp(i16::MIN as i32, i16::MAX as i32) as i16 as u16)
    }
    fn h16(self, v: i32) -> B {
        self.u16(v.clamp(0, u16::MAX as i32) as u16)
    }
    fn u32(mut self, v: u32) -> B {
        self.0.extend_from_slice(&v.to_le_bytes());
        self
    }
    fn i32(self, v: i32) -> B {
        self.u32(v as u32)
    }
    fn f64(mut self, v: f64) -> B {
        self.0.extend_from_slice(&v.to_le_bytes());
        self
    }
    /// 글자 수(u16) + UTF-16
    fn str(self, s: &str) -> B {
        let units: Vec<u16> = s.encode_utf16().take(u16::MAX as usize).collect();
        let mut b = self.u16(units.len() as u16);
        for u in units {
            b = b.u16(u);
        }
        b
    }
    fn zeros(mut self, n: usize) -> B {
        let len = self.0.len() + n;
        self.0.resize(len, 0);
        self
    }
    /// 길이를 len 으로 맞춘다 (모자라면 0으로 채운다)
    fn pad(mut self, len: usize) -> B {
        self.0.resize(len.max(self.0.len()), 0);
        self
    }
    fn matrix(self, m: [f64; 6]) -> B {
        m.iter().fold(self, |b, v| b.f64(*v))
    }
}

fn ctrl_text(code: u16, id: u32) -> [u16; 8] {
    [code, (id & 0xFFFF) as u16, (id >> 16) as u16, 0, 0, 0, 0, code]
}

fn deflate(data: &[u8]) -> Result<Vec<u8>, String> {
    let mut enc = DeflateEncoder::new(Vec::new(), Compression::default());
    enc.write_all(data).map_err(|e| e.to_string())?;
    enc.finish().map_err(|e| e.to_string())
}

fn line_code(s: BorderStyle) -> u8 {
    match s {
        BorderStyle::Solid => 1,
        BorderStyle::Dashed => 2,
        BorderStyle::Dotted => 3,
        BorderStyle::Double => 8,
    }
}

fn first_char_code(s: &str) -> u16 {
    s.chars().next().map(|c| {
        let mut b = [0u16; 2];
        c.encode_utf16(&mut b)[0]
    }).unwrap_or(0)
}

// ───── 문단 쓰기 ─────

#[derive(Clone, Copy, PartialEq)]
enum Place {
    Body,
    HeaderFooter,
    Note,
    Other,
}

/// 문단 안 컨트롤 하나: 글자 코드 · 컨트롤 id · 컨트롤 레코드들 (문단 수준 + 1에서 시작)
struct Ctrl {
    code: u16,
    id: u32,
    bytes: Vec<u8>,
}

/// 개체가 문단에 남기는 것
enum Out {
    Ctrl(Ctrl, Item),
    Text(String),
    Nothing,
}

/// 문단 하나를 모으는 곳: 글자(UTF-16) · 글자 모양 바뀌는 곳 · 형광펜 · 줄 나눔용 글자 폭 · 컨트롤 레코드
#[derive(Default)]
struct Buf {
    units: Vec<u16>,
    shapes: Vec<(u32, u32)>,
    marks: Vec<(u32, u32, u32)>,
    open_mark: Option<(u32, u32)>,
    items: Vec<Item>,
    at: Vec<u32>,
    ctrls: Vec<u8>,
    mask: u32,
}

impl Buf {
    fn pos(&self) -> u32 {
        self.units.len() as u32
    }

    fn char(&mut self, c: u32) {
        let pos = self.pos();
        match self.shapes.last_mut() {
            Some(l) if l.1 == c => {}
            Some(l) if l.0 == pos => {
                l.1 = c;
                let n = self.shapes.len();
                if n >= 2 && self.shapes[n - 2].1 == c {
                    self.shapes.pop();
                }
            }
            _ => self.shapes.push((pos, c)),
        }
    }

    /// 형광펜 (색 COLORREF). 바뀌면 앞 구간을 닫는다.
    fn mark(&mut self, color: Option<u32>) {
        let pos = self.pos();
        if let Some((start, c)) = self.open_mark {
            if Some(c) == color {
                return;
            }
            if pos > start {
                self.marks.push((start, pos, c));
            }
            self.open_mark = None;
        }
        if let Some(c) = color {
            self.open_mark = Some((pos, c));
        }
    }

    fn text(&mut self, text: &str, style: &CharStyle) {
        for ch in text.chars() {
            let mut b = [0u16; 2];
            let units = ch.encode_utf16(&mut b);
            self.at.push(self.pos());
            self.items.push(layout::char_item(ch, style));
            self.units.extend_from_slice(units);
        }
    }

    fn units8(&mut self, units: [u16; 8], item: Item) {
        self.at.push(self.pos());
        self.items.push(item);
        self.mask |= 1 << units[0];
        self.units.extend_from_slice(&units);
    }

    fn ctrl(&mut self, c: Ctrl, item: Item) {
        self.units8(ctrl_text(c.code, c.id), item);
        self.ctrls.extend(c.bytes);
    }
}

struct Hw<'a> {
    ids: Ids<'a>,
    field: u32,
    inst: u32,
}

impl<'a> Hw<'a> {
    fn next_inst(&mut self) -> u32 {
        self.inst += 1;
        self.inst
    }

    fn size_of(&self, char_id: u32) -> i32 {
        ((self.ids.char_style(char_id).size * 100.0).round() as i32).max(100)
    }

    // ───── 구역 ─────

    fn section(&mut self, s: &Sec) -> Vec<u8> {
        let mut out = Vec::new();
        let width = column_width(s, s.columns.as_ref());
        let mut vpos = 0;
        let n = s.paras.len();
        for (i, p) in s.paras.iter().enumerate() {
            let mut lead = Vec::new();
            let mut brk = 0u8;
            let mut width = width;
            if i == 0 {
                // 구역 정의 · 단 정의 · 머리말 · 꼬리말 · 쪽 번호 위치는 구역 첫 문단 앞머리 컨트롤
                lead.push(self.secd(s, 1));
                lead.push(cold(s.columns.as_ref()));
                for (footer, list) in [(false, &s.headers), (true, &s.footers)] {
                    for h in list {
                        lead.push(self.header_footer(s, h, footer, 1));
                    }
                }
                if let Some(pn) = &s.page_number {
                    lead.push(self.page_number(pn));
                }
                // 나눔: 구역(1) · 다단(2)
                brk = 3;
            } else if let Some(c) = s.column_changes.iter().rev().find(|c| c.paragraph == i) {
                lead.push(cold(c.columns.as_ref()));
                width = column_width(s, c.columns.as_ref());
                brk = 2;
            }
            self.paragraph(&mut out, p, 0, i + 1 == n, Place::Body, width, lead, brk, &mut vpos, s.body_height());
        }
        out
    }

    fn secd(&mut self, s: &Sec, level: u16) -> Ctrl {
        let w = self.ids.w;
        let first = &s.decor.first;
        let show = |v: ShowOn, hide: u32, only: u32| match v {
            ShowOn::All => 0,
            ShowOn::HideFirst => 1 << hide,
            ShowOn::FirstOnly => 1 << only,
        };
        let attr = first.header as u32 | (first.footer as u32) << 1 | (first.master_page as u32) << 2 | show(first.border, 3, 8) | show(first.fill, 4, 9) | (first.page_number as u32) << 5;
        let outline = self.ids.outline_id(s);
        let gap = s.columns.as_ref().map(|c| c.gap).unwrap_or(1134);
        let tab = w.doc.default_tab.unwrap_or(4000);
        let head = B::new().u32(CTRL_SECTION).u32(attr).h16(gap).u16(0).u16(0).u32((tab * 2).max(0) as u32).u16(outline as u16).u16(0).u16(0).u16(0).u16(0).pad(47);
        let mut out = Vec::new();
        rec(&mut out, TAG_CTRL_HEADER, level, &head.0);

        // 용지: 가로 용지도 세로 크기로 적고 속성 0번 비트를 켠다
        let (p, m) = (&s.page, &s.page.margin);
        let landscape = p.width > p.height;
        let (pw, ph) = if landscape { (p.height, p.width) } else { (p.width, p.height) };
        let page = B::new().i32(pw).i32(ph).i32(m.left).i32(m.right).i32(m.top).i32(m.bottom).i32(m.header).i32(m.footer).i32(0).u32(landscape as u32);
        rec(&mut out, TAG_PAGE_DEF, level + 1, &page.0);

        // 각주 · 미주 모양: Word 에서 온 문서는 번호 뒤 글자 없이 위 첨자로
        let docx = w.origin == Origin::Docx;
        let suffix = if docx { 0 } else { first_char_code(w.doc.note_suffix.as_deref().unwrap_or(")")) };
        for (length, between) in [(-1i32, 283), (14692344, 0)] {
            let attr = if docx { 1 << 12 } else { 0 };
            let d = B::new().u32(attr).u16(0).u16(0).u16(suffix).u16(1).i32(length).u16(850).u16(567).h16(between).u8(1).u8(1).u32(0);
            rec(&mut out, TAG_FOOTNOTE_SHAPE, level + 1, &d.0);
        }

        // 쪽 테두리/배경: 양쪽 · 짝수 · 홀수 순서
        for apply in [PageApply::Both, PageApply::Even, PageApply::Odd] {
            let b = s.decor.borders.iter().find(|b| std::mem::discriminant(&b.apply) == std::mem::discriminant(&apply));
            let d = match b {
                Some(b) => {
                    let area = match b.fill_area {
                        FillArea::Paper => 0,
                        FillArea::Page => 1,
                        FillArea::Border => 2,
                    };
                    let attr = b.from_paper as u32 | (b.header_inside as u32) << 1 | (b.footer_inside as u32) << 2 | area << 3;
                    let fill = self.ids.fill_id(Some(b.border_fill));
                    B::new().u32(attr).h16(b.offset[0]).h16(b.offset[1]).h16(b.offset[2]).h16(b.offset[3]).u16(fill as u16)
                }
                None => B::new().u32(1).u16(1417).u16(1417).u16(1417).u16(1417).u16(1),
            };
            rec(&mut out, TAG_PAGE_BORDER_FILL, level + 1, &d.0);
        }

        // 바탕쪽: 양쪽 · 홀수 · 짝수 순서로 읽히므로 그 자리에 둔다 (앞자리가 비면 빈 바탕쪽)
        let mut slots: [Option<&MasterPage>; 3] = [None, None, None];
        for mp in s.decor.master_pages.iter().filter(|m| has_content(&m.paragraphs)) {
            let k = match mp.apply {
                MasterApply::Both => 0,
                MasterApply::Odd => 1,
                MasterApply::Even => 2,
                _ => {
                    w.notes.add("마지막 쪽 · 지정한 쪽 바탕쪽 {}개는 HWP로 옮기지 못했습니다");
                    continue;
                }
            };
            slots[k] = Some(mp);
        }
        let used = slots.iter().rposition(|m| m.is_some()).map(|k| k + 1).unwrap_or(0);
        let empty: Vec<Paragraph> = Vec::new();
        for slot in slots.iter().take(used) {
            let (ps, mw, mh) = match slot {
                Some(mp) => (&mp.paragraphs, if mp.width > 0 { mp.width } else { s.body_width() }, if mp.height > 0 { mp.height } else { s.body_height() }),
                None => (&empty, s.body_width(), s.body_height()),
            };
            let n = ps.len().max(1) as u32;
            let d = B::new().u32(n).u32(0).i32(mw).i32(mh).u8(0).u8(0);
            rec(&mut out, TAG_LIST_HEADER, level + 1, &d.0);
            self.list(&mut out, ps, level + 1, Place::Other, mw);
        }
        Ctrl { code: 2, id: CTRL_SECTION, bytes: out }
    }

    fn header_footer(&mut self, s: &Sec, h: &HeaderFooter, footer: bool, level: u16) -> Ctrl {
        let apply = match h.apply {
            PageApply::Even => 1,
            PageApply::Odd => 2,
            _ => 0,
        };
        let id = if footer { CTRL_FOOTER_TEXT } else { CTRL_HEADER_TEXT };
        let width = s.body_width();
        let height = if footer { s.page.margin.footer } else { s.page.margin.header };
        let mut out = Vec::new();
        rec(&mut out, TAG_CTRL_HEADER, level, &B::new().u32(id).u32(apply).u32(0).0);
        let n = h.paragraphs.len().max(1) as u32;
        let d = B::new().u32(n).u32(v_align_code(h.v_align) << 5).i32(width).i32(height).u8(0).u8(0).pad(34);
        rec(&mut out, TAG_LIST_HEADER, level + 1, &d.0);
        self.list(&mut out, &h.paragraphs, level + 1, Place::HeaderFooter, width);
        Ctrl { code: 16, id, bytes: out }
    }

    fn page_number(&mut self, pn: &PageNumber) -> Ctrl {
        let side = side_char(pn, self.ids.w.notes).map(|c| first_char_code(&c.to_string())).unwrap_or(0);
        let attr = number_code(pn.format) | page_number_pos(pn.position) << 8;
        let d = B::new().u32(CTRL_PAGE_NUMBER).u32(attr).u16(0).u16(side).u16(side).u16('-' as u16);
        let mut out = Vec::new();
        rec(&mut out, TAG_CTRL_HEADER, 1, &d.0);
        Ctrl { code: 21, id: CTRL_PAGE_NUMBER, bytes: out }
    }

    /// 문단 목록 (표 칸 · 글상자 · 머리말 · 각주 · 바탕쪽): 문단이 하나는 있어야 한다. 쓴 문단 수를 돌려준다.
    fn list(&mut self, out: &mut Vec<u8>, ps: &[Paragraph], level: u16, place: Place, width: i32) -> u32 {
        let mut vpos = 0;
        if ps.is_empty() {
            let p = Paragraph::new(u32::MAX, u32::MAX, false, vec![]);
            self.paragraph(out, &p, level, true, place, width, Vec::new(), 0, &mut vpos, i32::MAX);
            return 1;
        }
        for (i, p) in ps.iter().enumerate() {
            self.paragraph(out, p, level, i + 1 == ps.len(), place, width, Vec::new(), 0, &mut vpos, i32::MAX);
        }
        ps.len() as u32
    }

    #[allow(clippy::too_many_arguments)]
    fn paragraph(&mut self, out: &mut Vec<u8>, p: &Paragraph, level: u16, last: bool, place: Place, width: i32, lead: Vec<Ctrl>, brk: u8, vpos: &mut i32, page_height: i32) {
        let w = self.ids.w;
        let pid = self.ids.para_id(p.style);
        let mut field = self.field;
        let pieces = pieces(&mut self.ids, p, &mut field);
        self.field = field;
        let first_char = pieces.first().map(|x| x.char_id()).unwrap_or_else(|| self.ids.char_id(p.char_style));
        let mut b = Buf::default();
        b.char(first_char);
        let mut lead = lead;
        if place == Place::Body {
            if let Some(h) = &p.hide {
                let attr = h.header as u32 | (h.footer as u32) << 1 | (h.page_number as u32) << 5;
                let mut c = Vec::new();
                rec(&mut c, TAG_CTRL_HEADER, level + 1, &B::new().u32(CTRL_PAGE_HIDE).u32(attr).0);
                lead.push(Ctrl { code: 21, id: CTRL_PAGE_HIDE, bytes: c });
            }
            if let Some(n) = p.page_number_reset {
                let mut c = Vec::new();
                rec(&mut c, TAG_CTRL_HEADER, level + 1, &B::new().u32(CTRL_NEW_NUMBER).u32(0).h16(n as i32).0);
                lead.push(Ctrl { code: 21, id: CTRL_NEW_NUMBER, bytes: c });
            }
        }
        let size = self.size_of(first_char);
        for c in lead {
            b.ctrl(c, Item::none(size));
        }
        let lone = lone_table(p);
        for piece in &pieces {
            let c = piece.char_id();
            if !matches!(piece, Piece::Text(..)) {
                b.mark(None);
            }
            b.char(c);
            let size = self.size_of(c);
            match piece {
                Piece::Text(_, text, mark) => {
                    b.mark((*mark).map(colorref));
                    b.text(text, self.ids.char_style(c));
                }
                Piece::Tab(_) => b.units8([9, 0, 0, 0, 0, 0, 0, 9], Item { w: 2000.0, size, obj: 0, brk: Brk::Space }),
                Piece::Break(_) => {
                    b.at.push(b.pos());
                    b.items.push(Item { brk: Brk::Newline, ..Item::none(size) });
                    b.mask |= 1 << 10;
                    b.units.push(10);
                }
                Piece::Begin(_, id, url) => {
                    let mut bytes = Vec::new();
                    rec(&mut bytes, TAG_CTRL_HEADER, level + 1, &hyperlink(url, *id));
                    b.ctrl(Ctrl { code: 3, id: FIELD_HYPERLINK, bytes }, Item::none(size));
                }
                Piece::End(..) => b.units8(FIELD_END_UNITS, Item::none(size)),
                Piece::Object(_, inline) => match self.object(inline, p, place, lone, level + 1, size) {
                    Out::Ctrl(ctrl, item) => b.ctrl(ctrl, item),
                    Out::Text(t) => b.text(&t, self.ids.char_style(c)),
                    Out::Nothing => {}
                },
            }
        }
        b.mark(None);

        let page_break = place == Place::Body && p.page_break && !self.ids.paras[pid as usize].page_break_before;
        let brk = brk | if page_break { 4 } else { 0 };
        if page_break || *vpos > page_height {
            *vpos = 0;
        }
        let lines = self.line_segs(&b, pid, first_char, width, vpos);
        let count = if b.units.is_empty() { 1 } else { b.units.len() as u32 + 1 };
        let head = B::new()
            .u32(count | if last { LAST_IN_LIST } else { 0 })
            .u32(b.mask)
            .u16(pid as u16)
            .u8(0)
            .u8(brk)
            .u16(b.shapes.len() as u16)
            .u16(b.marks.len() as u16)
            .u16((lines.len() / 36) as u16)
            .u32(0)
            .u16(0);
        rec(out, TAG_PARA_HEADER, level, &head.0);
        if !b.units.is_empty() {
            let mut t = B::new();
            for u in b.units.iter().copied().chain([13]) {
                t = t.u16(u);
            }
            rec(out, TAG_PARA_TEXT, level + 1, &t.0);
        }
        let shapes = b.shapes.iter().fold(B::new(), |d, (pos, id)| d.u32(*pos).u32(*id));
        rec(out, TAG_PARA_CHAR_SHAPE, level + 1, &shapes.0);
        rec(out, TAG_PARA_LINE_SEG, level + 1, &lines);
        if !b.marks.is_empty() {
            // 형광펜: 시작 · 끝 · 꼬리표(위 8비트 종류 2, 아래 24비트 색)
            let d = b.marks.iter().fold(B::new(), |d, (a, z, c)| d.u32(*a).u32(*z).u32((2 << 24) | (c & 0xFF_FFFF)));
            rec(out, TAG_PARA_RANGE_TAG, level + 1, &d.0);
        }
        out.extend_from_slice(&b.ctrls);
        let _ = w;
    }

    /// 줄 배치: 글자 폭을 어림해 줄을 나누고 줄마다 시작 글자 · 세로 위치 · 높이 · 기준선 · 간격 · 가로 시작 · 너비
    fn line_segs(&self, b: &Buf, pid: u32, first_char: u32, width: i32, vpos: &mut i32) -> Vec<u8> {
        let ps = &self.ids.paras[pid as usize];
        let ls = match ps.spacing {
            (Spacing::Percent, v) => LineSpacing::Percent(v),
            (Spacing::Fixed, v) => LineSpacing::Fixed(v),
            (Spacing::Between, v) => LineSpacing::BetweenLines(v),
            (Spacing::AtLeast, v) => LineSpacing::AtLeast(v),
        };
        let first_x = (ps.left + ps.indent.max(0)).max(0);
        let rest_x = (ps.left + (-ps.indent).max(0)).max(0);
        let full = width - ps.right.max(0);
        let (fw, rw) = ((full - first_x).max(1000), (full - rest_x).max(1000));
        let size = self.size_of(first_char);
        let lines = if b.items.is_empty() { vec![layout::Line { start: 0, size, obj: 0 }] } else { layout::break_lines(&b.items, fw as f32, rw as f32, size) };
        *vpos += ps.before.max(0);
        let mut out = B::new();
        for (k, l) in lines.iter().enumerate() {
            let (h, gap) = layout::line_box(&ls, l);
            let start = if b.items.is_empty() { 0 } else { b.at[l.start] };
            let (x, sw) = if k == 0 { (first_x, fw) } else { (rest_x, rw) };
            // 첫 줄만 적는다: 어림한 줄 나눔을 다 적으면 한글이 그대로 믿고 그려 글이 겹칠 수 있다
            if k == 0 {
                out = out.u32(start).i32(*vpos).i32(h).i32(l.size).i32(h * 85 / 100).i32(gap).i32(x).i32(sw).u32(LINE_TAG);
            }
            *vpos += h + gap;
        }
        *vpos += ps.after.max(0);
        out.0
    }

    // ───── 개체 ─────

    fn object(&mut self, i: &Inline, p: &Paragraph, place: Place, lone: bool, level: u16, size: i32) -> Out {
        let w = self.ids.w;
        let none = Item::none(size);
        let obj_item = |o: &Obj| if o.inline { Item { w: o.w as f32, size: 100, obj: o.h, brk: Brk::Any } } else { none };
        match i {
            Inline::Table(t) => {
                let o = table_obj(w, t, p, lone);
                let item = obj_item(&o);
                Out::Ctrl(Ctrl { code: 11, id: CTRL_TABLE, bytes: self.table(t, &o, level) }, item)
            }
            Inline::Shape(s) => {
                let o = Obj::of(s.placement.as_ref(), s.width.max(1), s.height.max(1));
                let item = obj_item(&o);
                Out::Ctrl(Ctrl { code: 11, id: CTRL_GSO, bytes: self.gso(s, &o, level) }, item)
            }
            Inline::Equation(e) => {
                let (ew, eh, base) = equation::size_of(e);
                let mut o = Obj::of(e.placement.as_ref(), ew, eh);
                o.margin = [e.margin[0].max(0), e.margin[1].max(0), 0, 0];
                let item = obj_item(&o);
                let inst = self.next_inst();
                let mut out = Vec::new();
                rec(&mut out, TAG_CTRL_HEADER, level, &obj_head(CTRL_EQUATION, &o, 3, inst));
                let d = B::new()
                    .u32(0)
                    .str(&equation::to_script(e))
                    .i32(e.font_size.max(100))
                    .u32(colorref(&e.color))
                    .i16(base)
                    .u16(0)
                    .str("Equation Version 60")
                    .str("HancomEQN");
                rec(&mut out, TAG_EQEDIT, level + 1, &d.0);
                Out::Ctrl(Ctrl { code: 11, id: CTRL_EQUATION, bytes: out }, item)
            }
            Inline::AutoNumber { kind, format, number, prefix, suffix, .. } => {
                let code = match kind {
                    AutoNumberKind::Page => 0,
                    AutoNumberKind::Footnote => 1,
                    AutoNumberKind::Endnote => 2,
                    AutoNumberKind::Picture => 3,
                    AutoNumberKind::Table => 4,
                    AutoNumberKind::Equation => 5,
                    AutoNumberKind::TotalPages => 6,
                };
                if prefix.chars().count() > 1 || suffix.chars().count() > 1 {
                    w.notes.add("자동 번호 앞뒤 글자 {}곳은 한 글자만 옮겼습니다");
                }
                let sup = place == Place::Note && w.origin == Origin::Docx;
                let attr = code | number_code(*format) << 4 | (sup as u32) << 12;
                let d = B::new().u32(CTRL_AUTO_NUMBER).u32(attr).h16((*number).max(1) as i32).u16(0).u16(first_char_code(prefix)).u16(first_char_code(suffix));
                let mut out = Vec::new();
                rec(&mut out, TAG_CTRL_HEADER, level, &d.0);
                Out::Ctrl(Ctrl { code: 18, id: CTRL_AUTO_NUMBER, bytes: out }, Item { w: size as f32 * 0.5, ..none })
            }
            Inline::Note { endnote, paragraphs, .. } => {
                if place != Place::Body {
                    w.notes.add("머리말 · 글상자 · 표 안의 주석 {}개는 글 안에 풀어 썼습니다");
                    let mut text = String::new();
                    each_paragraph(paragraphs, &mut |q| {
                        for i in &q.inlines {
                            if let Inline::Text { text: t, .. } = i {
                                text.push_str(t);
                            }
                        }
                        text.push(' ');
                    });
                    return Out::Text(format!(" ({})", text.trim()));
                }
                let kind = if *endnote { AutoNumberKind::Endnote } else { AutoNumberKind::Footnote };
                let mut ps = paragraphs.clone();
                if ps.is_empty() {
                    ps.push(Paragraph::new(p.style, p.char_style, false, vec![]));
                }
                let numbered = ps[0].inlines.iter().any(|i| matches!(i, Inline::AutoNumber { kind: AutoNumberKind::Footnote | AutoNumberKind::Endnote, .. }));
                if !numbered {
                    let chr = ps[0].char_style;
                    ps[0].inlines.insert(0, Inline::AutoNumber { style: chr, kind, format: NumberFormat::Digit, number: 0, prefix: String::new(), suffix: String::new(), src: None });
                    ps[0].inlines.insert(1, Inline::Text { style: chr, text: " ".into(), link: None, mark: None });
                }
                let id = if *endnote { CTRL_ENDNOTE } else { CTRL_FOOTNOTE };
                let suffix = if w.origin == Origin::Docx { 0 } else { first_char_code(w.doc.note_suffix.as_deref().unwrap_or(")")) };
                let mut out = Vec::new();
                rec(&mut out, TAG_CTRL_HEADER, level, &B::new().u32(id).u32(0).u16(0).u16(suffix).pad(20).0);
                rec(&mut out, TAG_LIST_HEADER, level + 1, &B::new().u32(ps.len() as u32).u32(0).pad(16).0);
                let width = self.note_width();
                self.list(&mut out, &ps, level + 1, Place::Note, width);
                Out::Ctrl(Ctrl { code: 17, id, bytes: out }, Item { w: size as f32 * 0.5, ..none })
            }
            Inline::Hidden { show: Some(Shown::Dutmal { main, sub, below, .. }), .. } => {
                let d = B::new().u32(CTRL_DUTMAL).str(main).str(sub).u32(*below as u32).u32(0).u32(4).u32(0).u32(1);
                let mut out = Vec::new();
                rec(&mut out, TAG_CTRL_HEADER, level, &d.0);
                let cid = self.ids.char_id(p.char_style);
                let item = Item { w: layout::text_width(main, self.ids.char_style(cid)), ..none };
                Out::Ctrl(Ctrl { code: 23, id: CTRL_DUTMAL, bytes: out }, item)
            }
            Inline::Hidden { show: Some(Shown::Compose { style, text, circle, spread, size: inner, .. }), .. } => {
                let circle = COMPOSE_CIRCLES.iter().position(|c| *c == circle.as_str()).unwrap_or(0) as u8;
                let c = self.ids.char_id(*style);
                let mut d = B::new().u32(CTRL_COMPOSE).str(text).u8(circle).u8(*inner as i8 as u8).u8(*spread as u8).u8(10);
                for _ in 0..10 {
                    d = d.u32(c);
                }
                let mut out = Vec::new();
                rec(&mut out, TAG_CTRL_HEADER, level, &d.0);
                Out::Ctrl(Ctrl { code: 23, id: CTRL_COMPOSE, bytes: out }, Item { w: size as f32, ..none })
            }
            Inline::Hidden { show: Some(s), .. } => Out::Text(shown_text(s)),
            _ => Out::Nothing,
        }
    }

    fn note_width(&self) -> i32 {
        self.ids.w.secs.first().map(|s| s.body_width()).unwrap_or(42520)
    }

    /// 캡션 목록 (개체 요소보다 앞에 둔다)
    fn caption(&mut self, out: &mut Vec<u8>, c: &Caption, width: i32, level: u16) {
        let side = match c.side {
            CaptionSide::Left => 0,
            CaptionSide::Right => 1,
            CaptionSide::Top => 2,
            CaptionSide::Bottom => 3,
        };
        let cw = if c.width > 0 { c.width } else { width };
        let n = c.paragraphs.len().max(1) as u32;
        let d = B::new().u32(n).u32(0).u32(side).i32(cw).i16(c.gap).i32(width);
        rec(out, TAG_LIST_HEADER, level, &d.0);
        self.list(out, &c.paragraphs, level, Place::Other, cw);
    }

    fn table(&mut self, t: &Table, o: &Obj, level: u16) -> Vec<u8> {
        let (cols, at) = cell_columns(t);
        let heights = row_heights(t);
        let inst = self.next_inst();
        let mut out = Vec::new();
        let o = Obj { w: t.width.max(1), h: heights.iter().sum::<i32>().max(1), margin: o.margin, ..*o };
        rec(&mut out, TAG_CTRL_HEADER, level, &obj_head(CTRL_TABLE, &o, 2, inst));
        if let Some(c) = &t.caption {
            self.caption(&mut out, c, t.width, level + 1);
        }
        let fill = self.ids.fill_id(t.border_fill);
        let pad = t.rows.iter().flatten().next().map(|c| c.padding).unwrap_or([141, 510, 141, 510]);
        // 속성: 0~1비트 쪽 나눔(2 = 칸 단위), 2비트 제목 줄 반복
        let mut d = B::new().u32(2 | 1 << 2).h16(t.rows.len() as i32).h16(cols as i32).u16(0).h16(pad[3]).h16(pad[1]).h16(pad[0]).h16(pad[2]);
        for row in &t.rows {
            d = d.h16(row.len() as i32);
        }
        d = d.u16(fill as u16).u16(0);
        rec(&mut out, TAG_TABLE, level + 1, &d.0);
        for (r, row) in t.rows.iter().enumerate() {
            for (k, c) in row.iter().enumerate() {
                let h: i32 = heights[r..(r + c.row_span.max(1) as usize).min(heights.len())].iter().sum();
                let fill = self.ids.fill_id(c.border_fill);
                let inner = (c.width - c.padding[1] - c.padding[3]).max(0);
                let header = r < t.repeat_rows;
                // 속성: 5~6비트 세로 정렬, 16비트 칸 안 여백 따로, 18비트 제목 칸 (26비트는 한글이 쓰는 값)
                let attr = v_align_code(c.v_align) << 5 | 1 << 16 | (header as u32) << 18 | 1 << 26;
                let n = c.paragraphs.len().max(1) as u32;
                let l = B::new()
                    .u32(n)
                    .u32(attr)
                    .h16(at[r][k] as i32)
                    .h16(r as i32)
                    .h16(c.col_span.max(1) as i32)
                    .h16(c.row_span.max(1) as i32)
                    .i32(c.width)
                    .i32(h.max(c.height))
                    .h16(c.padding[3])
                    .h16(c.padding[1])
                    .h16(c.padding[0])
                    .h16(c.padding[2])
                    .u16(fill as u16)
                    .i32(inner)
                    .zeros(9);
                rec(&mut out, TAG_LIST_HEADER, level + 1, &l.0);
                self.list(&mut out, &c.paragraphs, level + 1, Place::Other, inner);
            }
        }
        out
    }

    fn gso(&mut self, s: &Shape, o: &Obj, level: u16) -> Vec<u8> {
        let inst = self.next_inst();
        let mut out = Vec::new();
        rec(&mut out, TAG_CTRL_HEADER, level, &obj_head(CTRL_GSO, o, 1, inst));
        if let Some(c) = &s.caption {
            self.caption(&mut out, c, s.width.max(1), level + 1);
        }
        self.component(&mut out, s, true, 0, level + 1);
        out
    }

    /// 그리기 개체 요소 (SHAPE_COMPONENT) 와 그 아래. top 이면 맨 바깥 개체 (개체 id 를 두 번 적는다).
    fn component(&mut self, out: &mut Vec<u8>, s: &Shape, top: bool, depth: u16, level: u16) {
        let w = self.ids.w;
        let (sw, sh) = (s.width.max(1), s.height.max(1));
        let picture = match &s.kind {
            ShapeKind::Picture { image, .. } => w.pic(image),
            _ => None,
        };
        let kind = match &s.kind {
            ShapeKind::Rect { .. } => SHAPE_RECT,
            ShapeKind::Ellipse => SHAPE_ELLIPSE,
            ShapeKind::Line { .. } => SHAPE_LINE,
            ShapeKind::Polygon { closed: true, .. } => SHAPE_POLYGON,
            ShapeKind::Polygon { closed: false, .. } => SHAPE_CURVE,
            ShapeKind::Picture { .. } if picture.is_some() => SHAPE_PICTURE,
            ShapeKind::Picture { .. } => SHAPE_RECT,
            ShapeKind::Group { .. } => SHAPE_CONTAINER,
        };
        let mut d = B::new().u32(kind);
        if top {
            d = d.u32(kind);
        }
        let (x, y) = if top { (0, 0) } else { (s.x, s.y) };
        let flags: u32 = if kind == SHAPE_PICTURE {
            0x2408_0000
        } else if s.text.is_some() {
            0x0108_0000
        } else {
            0x0008_0000
        };
        let rot = s.rotation.rem_euclid(360.0);
        d = d.i32(x).i32(y).u16(depth).u16(1).i32(sw).i32(sh).i32(sw).i32(sh).u32(flags).i16(rot.round() as i32).i32(sw / 2).i32(sh / 2).u16(depth + 1);
        // 변환 행렬: 이동, 그리고 묶음 깊이마다 (크기, 회전)
        let identity = [1.0, 0.0, 0.0, 0.0, 1.0, 0.0];
        d = d.matrix([1.0, 0.0, x as f64, 0.0, 1.0, y as f64]);
        for k in 0..=depth {
            d = d.matrix(identity);
            d = d.matrix(if k == depth { rotation(rot as f64, sw as f64 / 2.0, sh as f64 / 2.0) } else { identity });
        }
        match &s.kind {
            ShapeKind::Group { children } => {
                d = d.u16(children.len() as u16);
                for c in children {
                    d = d.u32(component_id(c, w));
                }
                d = d.u32(self.next_inst());
                rec(out, TAG_SHAPE_COMPONENT, level, &d.0);
                for c in children {
                    self.component(out, c, false, depth + 1, level + 1);
                }
            }
            ShapeKind::Picture { clip, effect, .. } if picture.is_some() => {
                rec(out, TAG_SHAPE_COMPONENT, level, &d.0);
                let (i, pic) = picture.unwrap_or((0, &w.pics[0]));
                let (dw, dh) = ((pic.px.0 * 75) as i32, (pic.px.1 * 75) as i32);
                let (cl, ct, cr, cb) = match clip {
                    Some(c) => ((c.left * dw as f32) as i32, (c.top * dh as f32) as i32, dw - (c.right * dw as f32) as i32, dh - (c.bottom * dh as f32) as i32),
                    None => (0, 0, dw, dh),
                };
                let e = effect.clone().unwrap_or_default();
                let fx = if e.gray {
                    1
                } else if e.black_white {
                    2
                } else {
                    0
                };
                let (lc, lw, la) = match &s.line {
                    Some(l) => (colorref(&l.color), l.width.max(0), line_code(l.style) as u32 | 1 << 6),
                    None => (0, 0, 0),
                };
                let mut p = B::new().u32(lc).i32(lw).u32(la);
                for (px, py) in [(0, 0), (sw, 0), (sw, sh), (0, sh)] {
                    p = p.i32(px).i32(py);
                }
                let inst = self.next_inst();
                p = p.i32(cl).i32(ct).i32(cr).i32(cb).zeros(8).u8(e.bright.clamp(-100, 100) as i8 as u8).u8(e.contrast.clamp(-100, 100) as i8 as u8).u8(fx).u16(i as u16 + 1).u8(0).u32(inst);
                rec(out, TAG_SHAPE_PICTURE, level + 1, &p.0);
            }
            k => {
                let missing = matches!(k, ShapeKind::Picture { .. });
                let line = if missing { Some(ShapeLine { color: "#BFBFBF".into(), width: 75, style: BorderStyle::Dashed, head: None, tail: None }) } else { s.line.clone() };
                d = line_bytes(d, line.as_ref());
                let fill = if matches!(k, ShapeKind::Line { .. }) { None } else { s.fill.as_ref() };
                d = self.fill_bytes(d, fill);
                d = shadow_bytes(d, s.shadow.as_ref(), self.next_inst());
                rec(out, TAG_SHAPE_COMPONENT, level, &d.0);
                if let Some(t) = &s.text {
                    let [pt, pr, pb, pl] = t.padding;
                    let n = t.paragraphs.len().max(1) as u32;
                    let inner = (sw - pl - pr).max(0);
                    let l = B::new().u32(n).u32(v_align_code(t.v_align) << 5).i16(pl).i16(pr).i16(pt).i16(pb).i32(inner).zeros(13);
                    rec(out, TAG_LIST_HEADER, level + 1, &l.0);
                    self.list(out, &t.paragraphs, level + 1, Place::Other, inner);
                }
                let pt = |px: f32, py: f32| ((px * sw as f32).round() as i32, (py * sh as f32).round() as i32);
                match k {
                    ShapeKind::Ellipse => {
                        let e = B::new().u32(0).i32(sw / 2).i32(sh / 2).i32(sw).i32(sh / 2).i32(sw / 2).i32(sh).zeros(32);
                        rec(out, TAG_SHAPE_ELLIPSE, level + 1, &e.0);
                    }
                    ShapeKind::Line { x1, y1, x2, y2 } => {
                        let (a, z) = (pt(*x1, *y1), pt(*x2, *y2));
                        rec(out, TAG_SHAPE_LINE, level + 1, &B::new().i32(a.0).i32(a.1).i32(z.0).i32(z.1).u32(0).0);
                    }
                    ShapeKind::Polygon { points, closed } => {
                        let mut p = B::new().u32(points.len() as u32);
                        for q in points {
                            let (a, z) = pt(q[0], q[1]);
                            p = p.i32(a).i32(z);
                        }
                        if *closed {
                            rec(out, TAG_SHAPE_POLYGON, level + 1, &p.u32(0).0);
                        } else {
                            // 곡선: 점들 뒤에 마디 종류 (0 = 직선)
                            p = p.zeros(points.len().saturating_sub(1));
                            rec(out, TAG_SHAPE_CURVE, level + 1, &p.u32(0).0);
                        }
                    }
                    _ => {
                        let radius = match k {
                            ShapeKind::Rect { radius } => radius.round().clamp(0.0, 50.0) as u8,
                            _ => 0,
                        };
                        let r = B::new().u8(radius).i32(0).i32(0).i32(sw).i32(0).i32(sw).i32(sh).i32(0).i32(sh);
                        rec(out, TAG_SHAPE_RECT, level + 1, &r.0);
                    }
                }
            }
        }
    }

    /// 채우기: 종류 · [자료] · 추가 정보 길이 · [추가 정보] · 투명도
    fn fill_bytes(&mut self, d: B, f: Option<&ShapeFill>) -> B {
        match f {
            None => d.u32(0).u32(0),
            Some(ShapeFill::Color { color, opacity }) => {
                let alpha = ((1.0 - opacity.clamp(0.0, 1.0)) * 255.0).round() as u8;
                d.u32(1).u32(colorref(color)).u32(0).i32(-1).u32(0).u8(alpha)
            }
            Some(ShapeFill::Gradient { colors, angle }) => {
                let w = self.ids.w;
                if colors.len() > 2 {
                    w.notes.add("세 가지 색 이상의 그러데이션 {}개는 처음과 끝 색만 옮겼습니다");
                }
                let first = colors.first().map(String::as_str).unwrap_or("#FFFFFF");
                let last = colors.last().map(String::as_str).unwrap_or("#000000");
                d.u32(4).u8(1).i32(angle.rem_euclid(360)).i32(0).i32(0).i32(255).u32(2).u32(colorref(first)).u32(colorref(last)).u32(1).u8(50).u8(0)
            }
            Some(ShapeFill::Image { image }) => match self.ids.w.pic(image) {
                Some((i, _)) => d.u32(2).u8(5).u8(0).u8(0).u8(0).u16(i as u16 + 1).u32(0).u8(0),
                None => d.u32(0).u32(0),
            },
        }
    }

    // ───── DocInfo ─────

    fn doc_info(&mut self, sections: usize) -> Vec<u8> {
        let w = self.ids.w;
        let ids = &mut self.ids;
        if ids.fonts.is_empty() {
            ids.fonts.push("함초롬바탕".into());
        }
        let mut out = Vec::new();
        let props = B::new().h16(sections as i32).u16(1).u16(1).u16(1).u16(1).u16(1).u16(1).u32(0).u32(0).u32(0);
        rec(&mut out, TAG_DOCUMENT_PROPERTIES, 0, &props.0);
        let nf = ids.fonts.len() as u32;
        let counts = [w.pics.len() as u32, nf, nf, nf, nf, nf, nf, nf, ids.fills.len() as u32, ids.chars.len() as u32, ids.tabs.len() as u32, ids.numberings.len() as u32, ids.bullets.len() as u32, ids.paras.len() as u32, 1, 0, 0, 0];
        rec(&mut out, TAG_ID_MAPPINGS, 0, &counts.iter().fold(B::new(), |b, c| b.u32(*c)).0);
        for (i, p) in w.pics.iter().enumerate() {
            // 속성: 0~3비트 1 = 문서 안에 넣음, 4~5비트 0 = 문서 설정대로 (압축)
            let d = B::new().u16(1).h16(i as i32 + 1).str(p.ext);
            rec(&mut out, TAG_BIN_DATA, 1, &d.0);
        }
        for _ in 0..7 {
            for f in &ids.fonts {
                rec(&mut out, TAG_FACE_NAME, 1, &B::new().u8(1).str(f).0);
            }
        }
        for (i, f) in ids.fills.iter().enumerate() {
            rec(&mut out, TAG_BORDER_FILL, 1, &border_fill(i as u32 + 1, f));
        }
        for c in &ids.chars {
            rec(&mut out, TAG_CHAR_SHAPE, 1, &char_shape(c, w.chr(c.style)));
        }
        for t in &ids.tabs {
            let mut d = B::new().u32((t.auto_right as u32) << 1).u32(t.stops.len() as u32);
            for (pos, kind, leader) in &t.stops {
                let kind = match kind {
                    TabKind::Left => 0,
                    TabKind::Right => 1,
                    TabKind::Center => 2,
                    TabKind::Decimal => 3,
                };
                d = d.u32((pos * 2).max(0) as u32).u8(kind).u8(leader.map(line_code).unwrap_or(0)).u16(0);
            }
            rec(&mut out, TAG_TAB_DEF, 1, &d.0);
        }
        for levels in &ids.numberings {
            let mut d = B::new();
            for l in levels {
                // 문단 머리: 속성(2비트 너비 따름 · 3비트 자동 내어쓰기 · 5~8비트 번호 모양) · 너비 보정 · 본문과의 거리(%) · 글자 모양(문단 따름)
                d = d.u32(0x0C | number_code(l.shape) << 5).u16(0).u16(50).u32(0xFFFF_FFFF).str(&l.format);
            }
            d = d.u16(0);
            for l in levels {
                d = d.u32(l.start);
            }
            // 8~10수준 (한글 2010 이후 확장)
            for _ in 0..3 {
                d = d.u32(0x08).u16(0).u16(50).u32(0xFFFF_FFFF).u16(0);
            }
            for _ in 0..3 {
                d = d.u32(1);
            }
            rec(&mut out, TAG_NUMBERING, 1, &d.0);
        }
        for b in &ids.bullets {
            let d = B::new().u32(0).u16(0).u16(50).u32(0xFFFF_FFFF).u16(first_char_code(b)).pad(24);
            rec(&mut out, TAG_BULLET, 1, &d.0);
        }
        for p in &ids.paras {
            rec(&mut out, TAG_PARA_SHAPE, 1, &para_shape(p));
        }
        let style = B::new().str("바탕글").str("Normal").u8(0).u8(0).u16(0x0412).u16(0).u16(0).u16(0);
        rec(&mut out, TAG_STYLE, 1, &style.0);
        rec(&mut out, TAG_COMPATIBLE_DOCUMENT, 0, &[0; 4]);
        rec(&mut out, TAG_LAYOUT_COMPATIBILITY, 1, &[0; 20]);
        out
    }

    // ───── 패키지 ─────

    fn pack(&self, doc_info: Vec<u8>, sections: Vec<Vec<u8>>) -> Result<Vec<u8>, String> {
        let w = self.ids.w;
        let mut cfb = cfb::CompoundFile::create_with_version(cfb::Version::V3, Cursor::new(Vec::new())).map_err(|e| e.to_string())?;
        let put = |cfb: &mut cfb::CompoundFile<Cursor<Vec<u8>>>, path: &str, data: &[u8]| -> Result<(), String> {
            let mut s = cfb.create_stream(path).map_err(|e| format!("{path}: {e}"))?;
            s.write_all(data).map_err(|e| e.to_string())
        };
        // 파일 인식 정보: 서명 32바이트, 판 5.1.0.1, 속성 1(압축), 암호 판 4
        let header = B(b"HWP Document File".to_vec()).pad(32).u32(0x0501_0001).u32(1).u32(0).u32(4).pad(256);
        put(&mut cfb, "/FileHeader", &header.0)?;
        put(&mut cfb, "/DocInfo", &deflate(&doc_info)?)?;
        cfb.create_storage("/BodyText").map_err(|e| e.to_string())?;
        for (i, s) in sections.iter().enumerate() {
            put(&mut cfb, &format!("/BodyText/Section{i}"), &deflate(s)?)?;
        }
        if !w.pics.is_empty() {
            cfb.create_storage("/BinData").map_err(|e| e.to_string())?;
            for (i, p) in w.pics.iter().enumerate() {
                put(&mut cfb, &format!("/BinData/BIN{:04X}.{}", i + 1, p.ext), &deflate(&p.bytes)?)?;
            }
        }
        put(&mut cfb, "/\u{5}HwpSummaryInformation", &summary_information())?;
        put(&mut cfb, "/PrvText", &preview_text(w))?;
        cfb.create_storage("/DocOptions").map_err(|e| e.to_string())?;
        put(&mut cfb, "/DocOptions/_LinkDoc", &[0u8; 524])?;
        cfb.create_storage("/Scripts").map_err(|e| e.to_string())?;
        // 빈 스크립트 (한글 문서에 늘 들어 있는 압축된 빈 값)
        put(&mut cfb, "/Scripts/DefaultJScript", &[0x63, 0x60, 0x40, 0x05, 0xFF, 0x81, 0x00, 0x00, 0x6E, 0xBB, 0x6E, 0xD1, 0x14, 0x00, 0x00, 0x00])?;
        put(&mut cfb, "/Scripts/JScriptVersion", &[0x63, 0x64, 0x80, 0x00, 0x00, 0xF7, 0xDF, 0x88, 0xA9, 0x08, 0x00, 0x00, 0x00])?;
        cfb.flush().map_err(|e| e.to_string())?;
        Ok(cfb.into_inner().into_inner())
    }
}

/// 개체 공통 속성 (CTRL_HEADER): id · 속성 · 세로 · 가로 위치 · 너비 · 높이 · z 순서 · 바깥 여백(왼 · 오른 · 위 · 아래) ·
/// 인스턴스 id · 쪽 나눔 막기 · 설명 글
fn obj_head(id: u32, o: &Obj, kind: u32, inst: u32) -> Vec<u8> {
    B::new()
        .u32(id)
        .u32(o.attr(kind))
        .i32(o.y)
        .i32(o.x)
        .i32(o.w.max(0))
        .i32(o.h.max(0))
        .i32(0)
        .i16(o.margin[0])
        .i16(o.margin[1])
        .i16(o.margin[2])
        .i16(o.margin[3])
        .u32(inst)
        .i32(0)
        .u16(0)
        .0
}

fn v_align_code(v: VAlign) -> u32 {
    match v {
        VAlign::Top => 0,
        VAlign::Middle => 1,
        VAlign::Bottom => 2,
    }
}

/// 단 정의: 속성(2~9비트 단 수, 12비트 너비 같음) · 간격 · 속성 윗부분 · 구분선(종류 · 굵기 · 색)
fn cold(c: Option<&Columns>) -> Ctrl {
    let (count, gap, line) = match c {
        Some(c) => (c.count.clamp(1, 255), c.gap, c.line.as_ref()),
        None => (1, 0, None),
    };
    let (lt, lw, lc) = match line {
        Some(l) => (line_code(l.style), width_index(l.width), colorref(&l.color)),
        None => (0, 0, 0),
    };
    let d = B::new().u32(CTRL_COLUMNS).u16((count << 2 | 1 << 12) as u16).h16(gap).u16(0).u8(lt).u8(lw).u32(lc);
    let mut out = Vec::new();
    rec(&mut out, TAG_CTRL_HEADER, 1, &d.0);
    Ctrl { code: 2, id: CTRL_COLUMNS, bytes: out }
}

fn column_width(s: &Sec, c: Option<&Columns>) -> i32 {
    let body = s.body_width();
    match c {
        Some(c) if c.count > 1 => ((body - c.gap * (c.count as i32 - 1)) / c.count as i32).max(1000),
        _ => body,
    }
}

/// 하이퍼링크 필드 시작: id · 속성 · 기타 속성 · 명령 · 필드 id · 0
fn hyperlink(url: &str, id: u32) -> Vec<u8> {
    B::new().u32(FIELD_HYPERLINK).u32(0x0000_8800).u8(0).str(&hyperlink_command(url)).u32(id).u32(0).0
}

fn component_id(s: &Shape, w: &Work) -> u32 {
    match &s.kind {
        ShapeKind::Rect { .. } => SHAPE_RECT,
        ShapeKind::Ellipse => SHAPE_ELLIPSE,
        ShapeKind::Line { .. } => SHAPE_LINE,
        ShapeKind::Polygon { closed: true, .. } => SHAPE_POLYGON,
        ShapeKind::Polygon { closed: false, .. } => SHAPE_CURVE,
        ShapeKind::Picture { image, .. } if w.pic(image).is_some() => SHAPE_PICTURE,
        ShapeKind::Picture { .. } => SHAPE_RECT,
        ShapeKind::Group { .. } => SHAPE_CONTAINER,
    }
}

/// 가운데를 축으로 도는 회전 행렬 (도)
fn rotation(deg: f64, cx: f64, cy: f64) -> [f64; 6] {
    if deg == 0.0 {
        return [1.0, 0.0, 0.0, 0.0, 1.0, 0.0];
    }
    let (s, c) = deg.to_radians().sin_cos();
    [c, -s, cx - c * cx + s * cy, s, c, cy - s * cx - c * cy]
}

/// 테두리선: 색 · 굵기 · 속성(0~5비트 종류, 화살표 10~31비트) · 바깥선 모양
fn line_bytes(d: B, l: Option<&ShapeLine>) -> B {
    let Some(l) = l else { return d.u32(0).i32(0).u32(0).u8(0) };
    let arrow = |a: &Option<Arrow>| match a {
        None => (0u32, 0u32, 0u32),
        Some(a) => {
            let kind = match a.kind.as_str() {
                "spear" => 2,
                "concave" => 3,
                "diamond" => 4,
                "circle" => 5,
                "box" => 6,
                _ => 1,
            };
            (kind, (a.size as u32).min(8), a.filled as u32)
        }
    };
    let (hk, hs, hf) = arrow(&l.head);
    let (tk, ts, tf) = arrow(&l.tail);
    let attr = line_code(l.style) as u32 | 1 << 6 | hk << 10 | tk << 16 | hs << 22 | ts << 26 | hf << 30 | tf << 31;
    d.u32(colorref(&l.color)).i32(l.width.max(0)).u32(attr).u8(0)
}

/// 그림자: 종류 · 색 · 가로 · 세로 어긋남 · 인스턴스 id · 0 · 불투명도
fn shadow_bytes(d: B, s: Option<&ShapeShadow>, inst: u32) -> B {
    match s {
        None => d.u32(0).u32(0x00B2_B2B2).i32(0).i32(0).u32(inst).u8(0).u8(0),
        Some(s) => {
            let kind = match (s.x >= 0, s.y >= 0) {
                (false, false) => 1,
                (true, false) => 2,
                (false, true) => 3,
                (true, true) => 4,
            };
            let alpha = (s.opacity.clamp(0.0, 1.0) * 255.0).round().max(1.0) as u8;
            d.u32(kind).u32(colorref(&s.color)).i32(s.x).i32(s.y).u32(inst).u8(0).u8(alpha)
        }
    }
}

/// 테두리/배경: 속성 · 왼 · 오른 · 위 · 아래 · 대각선 (종류, 굵기, 색) · 채우기.
/// 1번은 아무것도 없는 것, 2번은 "채우기 없음" (글자 모양이 가리킨다) — 한글 문서와 같다.
fn border_fill(id: u32, f: &Fill) -> Vec<u8> {
    let attr: u16 = if f.slash.is_some() { 1 << 2 } else { 0 } | if f.back_slash.is_some() { 1 << 5 } else { 0 };
    let mut d = B::new().u16(attr);
    let side = |d: B, b: &Option<Border>| match b {
        Some(b) => d.u8(line_code(b.style)).u8(width_index(b.width)).u32(colorref(&b.color)),
        None => d.u8(0).u8(0).u32(0),
    };
    for b in [&f.left, &f.right, &f.top, &f.bottom] {
        d = side(d, b);
    }
    d = match f.slash.as_ref().or(f.back_slash.as_ref()) {
        Some(b) => d.u8(line_code(b.style)).u8(width_index(b.width)).u32(colorref(&b.color)),
        None => d.u8(1).u8(0).u32(0),
    };
    match &f.background {
        Some(c) => d.u32(1).u32(colorref(c)).u32(0x0099_9999).i32(-1).u32(0).u8(0).0,
        None if id == 2 => d.u32(1).u32(0xFFFF_FFFF).u32(0x0099_9999).i32(-1).u32(0).u8(0).0,
        None => d.u32(0).u32(0).0,
    }
}

/// 글자 모양 (74바이트)
fn char_shape(c: &Char, s: &CharStyle) -> Vec<u8> {
    let (h, l) = (c.hangul, c.latin);
    let mut d = B::new().u16(h).u16(l).u16(h).u16(h).u16(l).u16(l).u16(l);
    let ratio = s.ratio.clamp(50, 200) as u8;
    let spacing = s.letter_spacing.clamp(-50, 50) as i8 as u8;
    d = (0..7).fold(d, |d, _| d.u8(ratio));
    d = (0..7).fold(d, |d, _| d.u8(spacing));
    d = (0..7).fold(d, |d, _| d.u8(100));
    d = (0..7).fold(d, |d, _| d.u8(0));
    d = d.i32(((s.size * 100.0).round() as i32).clamp(100, 409600));
    let shape = match s.underline_style.as_deref() {
        Some("dashed") => 1,
        Some("dotted") => 2,
        Some("double") => 7,
        Some("wavy") => 11,
        Some("thick") => 13,
        _ => 0,
    };
    let emphasis = match s.emphasis.as_deref() {
        Some("circle") => 2,
        Some(_) => 1,
        None => 0,
    };
    let mut attr = s.italic as u32 | (s.bold as u32) << 1;
    if s.underline {
        attr |= 1 << 2 | shape << 4;
    }
    attr |= (s.outline as u32) << 8;
    attr |= (s.text_shadow.is_some() as u32) << 11;
    attr |= (s.emboss as u32) << 13 | (s.engrave as u32) << 14;
    if s.superscript {
        attr |= 1 << 15;
    } else if s.subscript {
        attr |= 1 << 16;
    }
    if s.strike {
        attr |= 1 << 18;
    }
    attr |= emphasis << 21;
    let (sx, sy, sc) = match &s.text_shadow {
        Some(t) => (t.x.clamp(-100, 100) as i8 as u8, t.y.clamp(-100, 100) as i8 as u8, colorref(&t.color)),
        None => (10, 10, 0x00B2_B2B2),
    };
    let shade = s.shade.as_deref().map(colorref).unwrap_or(0xFFFF_FFFF);
    let underline = s.underline_color.as_deref().map(colorref).unwrap_or_else(|| colorref(&s.color));
    d.u32(attr).u8(sx).u8(sy).u32(colorref(&s.color)).u32(underline).u32(shade).u32(sc).u16(2).u32(colorref(&s.color)).0
}

/// 문단 모양 (58바이트). 여백 · 간격은 두 배로 적는다.
fn para_shape(p: &Para) -> Vec<u8> {
    let align = match p.align {
        Align::Justify => 0,
        Align::Left => 1,
        Align::Right => 2,
        Align::Center => 3,
        Align::Distribute => 4,
    };
    let kind = match p.spacing.0 {
        Spacing::Percent => 0,
        Spacing::Fixed => 1,
        Spacing::Between => 2,
        Spacing::AtLeast => 3,
    };
    // 고정 · 여백만 · 최소 줄 간격은 여백처럼 두 배로 적는다
    let spacing = if kind == 0 { p.spacing.1 } else { p.spacing.1.saturating_mul(2) };
    let head = match p.head.0 {
        Head::None => 0,
        Head::Outline => 1,
        Head::Number => 2,
        Head::Bullet => 3,
    };
    // 0x180: 한글 아닌 낱말 나눔 · 격자에 맞춤 (한글 기본값)
    let attr = 0x180 | kind.min(3) | align << 2 | (p.page_break_before as u32) << 19 | head << 23 | p.head.2.min(6) << 25 | (p.connect as u32) << 28;
    let [t, r, b, l] = p.offset;
    let fill = if p.fill == 1 { 2 } else { p.fill };
    B::new()
        .u32(attr)
        .i32(p.left.saturating_mul(2))
        .i32(p.right.saturating_mul(2))
        .i32(p.indent.saturating_mul(2))
        .i32(p.before.saturating_mul(2))
        .i32(p.after.saturating_mul(2))
        .i32(spacing)
        .h16(p.tab as i32)
        .h16(p.head.1 as i32)
        .h16(fill as i32)
        .i16(l)
        .i16(r)
        .i16(t)
        .i16(b)
        .u32(0)
        .u32(kind)
        .i32(spacing)
        .u32(0)
        .0
}

/// 요약 정보 (빈 속성 묶음 하나): 바이트 순서 · 판 · 운영체제 · CLSID · 묶음 수 · FMTID · 위치 · 묶음
fn summary_information() -> Vec<u8> {
    const FMTID: [u8; 16] = [0x60, 0xB6, 0xA2, 0x9F, 0x61, 0x10, 0xD4, 0x11, 0xB4, 0xC6, 0x00, 0x60, 0x97, 0xC0, 0x9D, 0x8C];
    let mut d = B::new().u16(0xFFFE).u16(0).u32(0x0002_0A00).zeros(16).u32(1);
    d.0.extend_from_slice(&FMTID);
    d = d.u32(48);
    // 묶음: 크기 · 속성 수 · (속성 1 = 코드 페이지 VT_I2 1200)
    d.u32(24).u32(1).u32(1).u32(16).u16(2).u16(0).u16(1200).u16(0).0
}

/// 미리보기 글 (UTF-16, 앞부분 1000자 정도)
fn preview_text(w: &Work) -> Vec<u8> {
    let mut t = String::new();
    'out: for s in &w.secs {
        for p in &s.paras {
            for i in &p.inlines {
                if let Inline::Text { text, .. } = i {
                    t.push_str(text);
                }
            }
            t.push_str("\r\n");
            if t.chars().count() > 1000 {
                break 'out;
            }
        }
    }
    t.encode_utf16().flat_map(|u| u.to_le_bytes()).collect()
}

/// 글자 겹치기 테두리 이름 (HWPX 이름 순서 = HWP 번호)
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
