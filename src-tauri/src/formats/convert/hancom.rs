//! 본 제품은 한글과컴퓨터의 글 문서 파일(.hwp) 공개 문서를 참고하여 개발하였습니다.
//!
//! HWP · HWPX가 함께 쓰는 번호 표: 글꼴 · 테두리/배경 · 글자 모양 · 문단 모양 · 탭 · 번호 · 글머리표.
//! 모델의 스타일 번호를 한글 번호로 바꾸며 필요한 것만 만든다. 두 형식은 같은 표를 XML과 레코드로 적을 뿐이다.

use super::*;
use crate::formats::common::hwp_format;
use std::collections::HashMap;

/// 테두리/배경 하나 (BorderFill은 복제할 수 없어 필요한 칸만 옮긴다)
#[derive(Debug, Clone, Default)]
pub(super) struct Fill {
    pub left: Option<Border>,
    pub right: Option<Border>,
    pub top: Option<Border>,
    pub bottom: Option<Border>,
    pub slash: Option<Border>,
    pub back_slash: Option<Border>,
    pub background: Option<String>,
}

/// 글자 모양: 모델 글자 스타일 + 글꼴 번호
pub(super) struct Char {
    pub style: u32,
    pub latin: u16,
    pub hangul: u16,
}

/// 줄 간격 종류 (HWP 번호 순서)
#[derive(Debug, Clone, Copy, PartialEq)]
pub(super) enum Spacing {
    Percent,
    Fixed,
    Between,
    AtLeast,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub(super) enum Head {
    None,
    Outline,
    Number,
    Bullet,
}

pub(super) struct Para {
    pub align: Align,
    pub left: i32,
    pub right: i32,
    pub indent: i32,
    pub before: i32,
    pub after: i32,
    pub spacing: (Spacing, i32),
    pub head: (Head, u32, u32),
    pub tab: u32,
    pub fill: u32,
    /// 테두리 간격 (위, 오른쪽, 아래, 왼쪽)
    pub offset: [i32; 4],
    pub connect: bool,
    pub page_break_before: bool,
}

#[derive(Debug, Clone)]
pub(super) struct Tabs {
    pub stops: Vec<(i32, TabKind, Option<BorderStyle>)>,
    pub auto_right: bool,
}

/// 번호 수준 하나: 형식("^1."), 모양, 시작 번호
#[derive(Debug, Clone)]
pub(super) struct Level {
    pub format: String,
    pub shape: NumberFormat,
    pub start: u32,
}

pub(super) struct Ids<'a> {
    pub w: &'a Work<'a>,
    pub fonts: Vec<String>,
    pub fills: Vec<Fill>,
    fill_map: HashMap<u32, u32>,
    pub chars: Vec<Char>,
    char_map: HashMap<u32, u32>,
    pub paras: Vec<Para>,
    para_map: HashMap<u32, u32>,
    pub tabs: Vec<Tabs>,
    tab_map: HashMap<String, u32>,
    pub numberings: Vec<Vec<Level>>,
    num_map: HashMap<String, u32>,
    pub bullets: Vec<String>,
    /// 기본 개요 번호 (구역에 개요 번호 정의가 없을 때)
    default_outline: Option<u32>,
}

/// 한글 기본 개요 번호: 1. 가. 1) 가) (1) (가) ①
const OUTLINE: [(&str, NumberFormat); 7] = [
    ("^1.", NumberFormat::Digit),
    ("^2.", NumberFormat::Hangul),
    ("^3)", NumberFormat::Digit),
    ("^4)", NumberFormat::Hangul),
    ("(^5)", NumberFormat::Digit),
    ("(^6)", NumberFormat::Hangul),
    ("^7", NumberFormat::CircledDigit),
];

impl<'a> Ids<'a> {
    pub(super) fn new(w: &'a Work<'a>) -> Self {
        let mut ids = Ids {
            w,
            fonts: Vec::new(),
            fills: vec![Fill::default(), Fill::default()],
            fill_map: HashMap::new(),
            chars: Vec::new(),
            char_map: HashMap::new(),
            paras: Vec::new(),
            para_map: HashMap::new(),
            tabs: vec![Tabs { stops: vec![], auto_right: false }],
            tab_map: HashMap::new(),
            numberings: Vec::new(),
            num_map: HashMap::new(),
            bullets: Vec::new(),
            default_outline: None,
        };
        ids.tab_map.insert(String::from("[]false"), 0);
        // 0번 글자 · 문단 모양은 "바탕글" 스타일이 가리킨다: 본문 첫 문단 것
        let first = w.secs.first().and_then(|s| s.paras.first());
        ids.char_id(first.map(|p| p.char_style).unwrap_or(u32::MAX));
        ids.para_id(first.map(|p| p.style).unwrap_or(u32::MAX));
        ids
    }

    fn font(&mut self, face: &str) -> u16 {
        match self.fonts.iter().position(|f| f == face) {
            Some(i) => i as u16,
            None => {
                self.fonts.push(face.to_string());
                (self.fonts.len() - 1) as u16
            }
        }
    }

    /// 모델 테두리/배경 → 한글 번호 (1부터). 없으면 1번(빈 것).
    pub(super) fn fill_id(&mut self, id: Option<u32>) -> u32 {
        let Some(id) = id else { return 1 };
        if let Some(&n) = self.fill_map.get(&id) {
            return n;
        }
        let n = match self.w.fill(Some(id)).filter(|f| !blank_fill(f)) {
            Some(f) => {
                self.fills.push(Fill {
                    left: f.left.clone(),
                    right: f.right.clone(),
                    top: f.top.clone(),
                    bottom: f.bottom.clone(),
                    slash: f.slash.clone(),
                    back_slash: f.back_slash.clone(),
                    background: f.background.clone(),
                });
                self.fills.len() as u32
            }
            None => 1,
        };
        self.fill_map.insert(id, n);
        n
    }

    /// 새 테두리/배경 (모델에 없는 것: 표 바깥 선 등)
    pub(super) fn add_fill(&mut self, f: Fill) -> u32 {
        self.fills.push(f);
        self.fills.len() as u32
    }

    pub(super) fn char_id(&mut self, style: u32) -> u32 {
        if let Some(&n) = self.char_map.get(&style) {
            return n;
        }
        let s = self.w.chr(style);
        let (latin, hangul) = self.w.fonts(s);
        let (latin, hangul) = (latin.to_string(), hangul.to_string());
        let (latin, hangul) = (self.font(&latin), self.font(&hangul));
        self.chars.push(Char { style, latin, hangul });
        let n = (self.chars.len() - 1) as u32;
        self.char_map.insert(style, n);
        n
    }

    pub(super) fn para_id(&mut self, style: u32) -> u32 {
        if let Some(&n) = self.para_map.get(&style) {
            return n;
        }
        let w = self.w;
        let s = w.para(style);
        let (left, indent) = w.indent_hwp(s);
        let (kind, value) = match s.line_spacing {
            LineSpacing::Percent(v) => (Spacing::Percent, v),
            LineSpacing::Multiple(v) => (Spacing::Percent, layout::percent_of(v)),
            LineSpacing::Fixed(v) => (Spacing::Fixed, v),
            LineSpacing::AtLeast(v) => (Spacing::AtLeast, v),
            LineSpacing::BetweenLines(v) => (Spacing::Between, v),
        };
        let head = self.head_of(s);
        // 탭 위치는 문단 왼쪽 여백 기준이라 여백이 바뀐 만큼 옮긴다
        let shift = s.left - left;
        let mut stops: Vec<(i32, TabKind, Option<BorderStyle>)> = s.tabs.iter().map(|t| (t.pos + shift, t.kind, t.leader)).filter(|t| t.0 > 0).collect();
        // Word 내어쓰기 문단은 첫 탭이 둘째 줄 자리로 간다 (한글에는 그런 규칙이 없다)
        if w.origin == Origin::Docx && indent < 0 && head.0 == Head::None && !stops.iter().any(|t| t.0 <= -indent) {
            stops.push((-indent, TabKind::Left, None));
        }
        stops.sort_by_key(|t| t.0);
        let tab = self.tab_id(Tabs { stops, auto_right: s.auto_tab_right });
        let fill = match s.border_fill {
            Some(id) => self.fill_id(Some(id)),
            None => 1,
        };
        self.paras.push(Para {
            align: s.align,
            left: left.clamp(-0x3FFF_FFFF, 0x3FFF_FFFF),
            right: s.right,
            indent,
            before: s.before,
            after: s.after,
            spacing: (kind, value),
            head,
            tab,
            fill,
            offset: s.border_offset,
            connect: s.border_connect,
            page_break_before: s.page_break_before,
        });
        let n = (self.paras.len() - 1) as u32;
        self.para_map.insert(style, n);
        n
    }

    fn tab_id(&mut self, t: Tabs) -> u32 {
        let key = format!("{:?}{}", t.stops, t.auto_right);
        if let Some(&n) = self.tab_map.get(&key) {
            return n;
        }
        self.tabs.push(t);
        let n = (self.tabs.len() - 1) as u32;
        self.tab_map.insert(key, n);
        n
    }

    fn head_of(&mut self, s: &ParaStyle) -> (Head, u32, u32) {
        if let Some(b) = &s.bullet {
            return (Head::Bullet, self.bullet_id(b), 0);
        }
        let Some(r) = &s.list else { return (Head::None, 0, 0) };
        if r.level > 6 {
            self.w.notes.add("7수준보다 깊은 목록 문단 {}개는 7수준으로 옮겼습니다");
        }
        let level = r.level.min(6);
        if r.id == "outline" {
            return (Head::Outline, 0, level);
        }
        let Some(def) = self.w.doc.lists.get(&r.id) else { return (Head::None, 0, 0) };
        if let Some(ch) = bullet_of(def, r.level) {
            let ch = ch.to_string();
            return (Head::Bullet, self.bullet_id(&ch), 0);
        }
        (Head::Number, self.numbering_id(&r.id), level)
    }

    fn bullet_id(&mut self, ch: &str) -> u32 {
        // 글머리표는 한 글자 (Word의 기호 글꼴 글자는 그대로 둔다)
        let ch: String = ch.chars().next().map(String::from).unwrap_or_else(|| "●".into());
        match self.bullets.iter().position(|b| *b == ch) {
            Some(i) => i as u32 + 1,
            None => {
                self.bullets.push(ch);
                self.bullets.len() as u32
            }
        }
    }

    /// 목록 정의 → 번호 정의 번호 (1부터)
    pub(super) fn numbering_id(&mut self, list: &str) -> u32 {
        if let Some(&n) = self.num_map.get(list) {
            return n;
        }
        let def = self.w.doc.lists.get(list);
        let levels: Vec<Level> = (0..7)
            .map(|i| match def.and_then(|d| d.levels.get(i)) {
                Some(l) => Level { format: clean_format(&hwp_format(&l.text)), shape: l.format.unwrap_or(NumberFormat::Digit), start: l.start.max(1) },
                None => Level { format: OUTLINE[i].0.into(), shape: OUTLINE[i].1, start: 1 },
            })
            .collect();
        if def.is_some_and(|d| d.levels.iter().any(|l| matches!(l.format, Some(NumberFormat::DigitZero)))) {
            self.w.notes.add("앞에 0을 붙이는 번호 {}개는 보통 숫자로 옮겼습니다");
        }
        self.numberings.push(levels);
        let n = self.numberings.len() as u32;
        self.num_map.insert(list.to_string(), n);
        n
    }

    /// 구역의 개요 번호 정의 번호
    pub(super) fn outline_id(&mut self, sec: &Sec) -> u32 {
        if let Some(id) = sec.outline.as_deref().filter(|id| self.w.doc.lists.contains_key(*id)) {
            return self.numbering_id(id);
        }
        if let Some(n) = self.default_outline {
            return n;
        }
        self.numberings.push(OUTLINE.iter().map(|(f, s)| Level { format: (*f).into(), shape: *s, start: 1 }).collect());
        let n = self.numberings.len() as u32;
        self.default_outline = Some(n);
        n
    }

    /// 모든 문단 · 글자 모양을 미리 만든다 (번호 표를 본문보다 먼저 적으려고)
    pub(super) fn scan(&mut self) {
        let w = self.w;
        for s in &w.secs {
            self.outline_id(s);
            s.each(&mut |p| self.paragraph(p));
            if let Some(n) = &s.page_number {
                let _ = n;
            }
            for b in &s.decor.borders {
                self.fill_id(Some(b.border_fill));
            }
        }
    }

    fn paragraph(&mut self, p: &Paragraph) {
        self.para_id(p.style);
        self.char_id(p.char_style);
        for i in &p.inlines {
            match i {
                Inline::Text { style, .. } | Inline::Tab { style } | Inline::AutoNumber { style, .. } | Inline::Note { style, .. } => {
                    self.char_id(*style);
                }
                Inline::Equation(e) => {
                    self.char_id(e.style);
                }
                Inline::Hidden { show: Some(Shown::Compose { style, .. } | Shown::Dutmal { style, .. } | Shown::Deleted { style, .. }), .. } => {
                    self.char_id(*style);
                }
                Inline::Table(t) => {
                    self.fill_id(t.border_fill);
                    for c in t.rows.iter().flatten() {
                        self.fill_id(c.border_fill);
                    }
                }
                _ => {}
            }
        }
    }

    pub(super) fn char_style(&self, id: u32) -> &CharStyle {
        self.w.chr(self.chars[id as usize].style)
    }
}

/// ^8 · ^9처럼 한글에 없는 수준을 가리키는 자리는 뺀다
fn clean_format(f: &str) -> String {
    let mut out = String::new();
    let mut chars = f.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '^' && chars.peek().is_some_and(|d| matches!(d, '8' | '9')) {
            chars.next();
            continue;
        }
        out.push(c);
    }
    out
}

/// 하이퍼링크를 필드로 묶은 글자 흐름: 문단 안 조각 + 필드 시작 · 끝
pub(super) enum Piece<'p> {
    /// 글자 (글자 모양, 글, 형광펜 색)
    Text(u32, &'p str, Option<&'p str>),
    Tab(u32),
    Break(u32),
    /// 필드 시작 (필드 번호, 주소)
    Begin(u32, u32, &'p str),
    End(u32, u32),
    Object(u32, &'p Inline),
}

impl Piece<'_> {
    pub(super) fn char_id(&self) -> u32 {
        match *self {
            Piece::Text(c, ..) | Piece::Tab(c) | Piece::Break(c) | Piece::Begin(c, ..) | Piece::End(c, _) | Piece::Object(c, _) => c,
        }
    }
}

/// 문단의 조각을 글자 모양 번호와 함께 늘어놓는다. 링크가 이어지는 글은 필드 하나로 묶는다.
pub(super) fn pieces<'p>(ids: &mut Ids, p: &'p Paragraph, field: &mut u32) -> Vec<Piece<'p>> {
    let mut out = Vec::new();
    let mut open: Option<(&str, u32)> = None;
    let mut last_char = ids.char_id(p.char_style);
    for i in &p.inlines {
        let link = match i {
            Inline::Text { link, .. } => link.as_deref(),
            Inline::Tab { .. } | Inline::LineBreak => open.map(|o| o.0),
            _ => None,
        };
        if link != open.map(|o| o.0) {
            if let Some((_, id)) = open.take() {
                out.push(Piece::End(last_char, id));
            }
            if let Some(url) = link {
                *field += 1;
                let c = match i {
                    Inline::Text { style, .. } => ids.char_id(*style),
                    _ => last_char,
                };
                out.push(Piece::Begin(c, *field, url));
                open = Some((url, *field));
            }
        }
        match i {
            Inline::Text { style, text, mark, .. } => {
                last_char = ids.char_id(*style);
                out.push(Piece::Text(last_char, text, mark.as_deref()));
            }
            Inline::Tab { style } => {
                last_char = ids.char_id(*style);
                out.push(Piece::Tab(last_char));
            }
            Inline::LineBreak => out.push(Piece::Break(last_char)),
            Inline::Hidden { show: None, .. } => {}
            other => {
                let c = match other {
                    Inline::AutoNumber { style, .. } | Inline::Note { style, .. } => ids.char_id(*style),
                    Inline::Equation(e) => ids.char_id(e.style),
                    Inline::Hidden { show: Some(Shown::Compose { style, .. } | Shown::Dutmal { style, .. }), .. } => ids.char_id(*style),
                    _ => last_char,
                };
                out.push(Piece::Object(c, other));
            }
        }
    }
    if let Some((_, id)) = open {
        out.push(Piece::End(last_char, id));
    }
    out
}

/// 개체 위치 (한글 개체 공통 속성)
pub(super) struct Obj {
    pub inline: bool,
    pub vert_rel: u32,
    pub horz_rel: u32,
    pub vert_align: u32,
    pub horz_align: u32,
    pub x: i32,
    pub y: i32,
    /// 0 어울림 · 1 자리 차지 · 2 글 뒤로 · 3 글 앞으로
    pub wrap: u32,
    pub flow: bool,
    pub overlap: bool,
    pub w: i32,
    pub h: i32,
    pub margin: [i32; 4],
}

pub(super) const REL_NAMES: [&str; 4] = ["PAPER", "PAGE", "COLUMN", "PARA"];
pub(super) const VERT_ALIGN_NAMES: [&str; 5] = ["TOP", "CENTER", "BOTTOM", "INSIDE", "OUTSIDE"];
pub(super) const HORZ_ALIGN_NAMES: [&str; 5] = ["LEFT", "CENTER", "RIGHT", "INSIDE", "OUTSIDE"];
pub(super) const WRAP_NAMES: [&str; 4] = ["SQUARE", "TOP_AND_BOTTOM", "BEHIND_TEXT", "IN_FRONT_OF_TEXT"];

impl Obj {
    pub(super) fn of(p: Option<&Placement>, w: i32, h: i32) -> Obj {
        let rel = |r: RelTo| match r {
            RelTo::Paper => 0,
            RelTo::Page => 1,
            RelTo::Column => 2,
            RelTo::Para => 3,
        };
        let align = |a: PosAlign| match a {
            PosAlign::Start => 0,
            PosAlign::Center => 1,
            PosAlign::End => 2,
        };
        match p {
            None => Obj { inline: true, vert_rel: 3, horz_rel: 3, vert_align: 0, horz_align: 0, x: 0, y: 0, wrap: 1, flow: true, overlap: false, w, h, margin: [0; 4] },
            Some(p) => {
                let wrap = match p.wrap {
                    TextWrap::Square => 0,
                    TextWrap::TopAndBottom => 1,
                    TextWrap::BehindText => 2,
                    TextWrap::InFrontOfText => 3,
                };
                // 문단 기준 세로 위치는 가운데 · 아래 맞춤이 없다
                let vert_rel = rel(p.vert_rel);
                let vert_align = if vert_rel == 3 { 0 } else { align(p.vert_align) };
                let horz_rel = rel(p.horz_rel);
                Obj {
                    inline: false,
                    vert_rel,
                    horz_rel,
                    vert_align,
                    horz_align: align(p.horz_align),
                    x: p.x,
                    y: p.y,
                    wrap,
                    flow: vert_rel == 3,
                    overlap: wrap >= 2,
                    w,
                    h,
                    margin: [0; 4],
                }
            }
        }
    }

    /// HWP 개체 공통 속성 비트. kind: 번호 매길 종류 (1 그림 · 2 표 · 3 수식)
    pub(super) fn attr(&self, kind: u32) -> u32 {
        let mut a = self.inline as u32;
        // 세로 기준은 종이 0 · 쪽 1 · 문단 2 (단 기준이 없다)
        a |= self.vert_rel.min(2) << 3;
        a |= self.vert_align << 5;
        a |= self.horz_rel << 8;
        a |= self.horz_align << 10;
        a |= (self.flow as u32) << 13;
        a |= (self.overlap as u32) << 14;
        // 15~17 너비 기준 · 18~19 높이 기준 (절대값 = 4, 2) · 20 크기 보호 없음
        a |= 4 << 15;
        a |= 2 << 18;
        // 21~23 배치: 0 어울림 · 1 자리 차지 · 2 글 뒤로 · 3 글 앞으로
        a |= self.wrap << 21;
        // 24~25 글 배치: 양쪽
        a |= kind << 26;
        a
    }
}

/// 표만 있는 문단의 표: 자리를 차지하며 쪽을 넘어 나뉠 수 있게 (글자처럼 취급하면 나뉘지 않는다)
pub(super) fn table_obj(w: &Work, t: &Table, p: &Paragraph, lone: bool) -> Obj {
    let h: i32 = row_heights(t).iter().sum();
    let mut o = Obj::of(None, t.width, h.max(1));
    let margin = if w.origin == Origin::Docx { 0 } else { 283 };
    o.margin = [margin; 4];
    if lone {
        o.inline = false;
        o.vert_rel = 3;
        o.horz_rel = 2;
        o.flow = true;
        o.wrap = 1;
        o.horz_align = match w.para(p.style).align {
            Align::Center => 1,
            Align::Right => 2,
            _ => 0,
        };
        if o.horz_align == 0 {
            let (left, indent) = w.indent_hwp(w.para(p.style));
            o.x = (left + indent.max(0)).max(0);
        }
    }
    o
}

/// HWP 번호 모양 번호
pub(super) fn number_code(f: NumberFormat) -> u32 {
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

/// HWPX 번호 모양 이름
pub(super) fn number_name(f: NumberFormat) -> &'static str {
    match f {
        NumberFormat::Digit | NumberFormat::DigitZero => "DIGIT",
        NumberFormat::CircledDigit => "CIRCLED_DIGIT",
        NumberFormat::RomanUpper => "ROMAN_CAPITAL",
        NumberFormat::RomanLower => "ROMAN_SMALL",
        NumberFormat::LatinUpper => "LATIN_CAPITAL",
        NumberFormat::LatinLower => "LATIN_SMALL",
        NumberFormat::CircledLatinUpper => "CIRCLED_LATIN_CAPITAL",
        NumberFormat::CircledLatinLower => "CIRCLED_LATIN_SMALL",
        NumberFormat::Hangul => "HANGUL_SYLLABLE",
        NumberFormat::CircledHangul => "CIRCLED_HANGUL_SYLLABLE",
        NumberFormat::HangulJamo => "HANGUL_JAMO",
        NumberFormat::CircledHangulJamo => "CIRCLED_HANGUL_JAMO",
        NumberFormat::HangulNumber => "HANGUL_PHONETIC",
        NumberFormat::HanjaNumber => "IDEOGRAPH",
        NumberFormat::CircledHanjaNumber => "CIRCLED_IDEOGRAPH",
    }
}

/// 선 굵기(mm) → HWP 굵기 번호
pub(super) fn width_index(mm: f32) -> u8 {
    const W: [f32; 16] = [0.1, 0.12, 0.15, 0.2, 0.25, 0.3, 0.4, 0.5, 0.6, 0.7, 1.0, 1.5, 2.0, 3.0, 4.0, 5.0];
    W.iter().enumerate().min_by(|a, b| (a.1 - mm).abs().total_cmp(&(b.1 - mm).abs())).map(|(i, _)| i as u8).unwrap_or(1)
}

pub(super) const WIDTH_MM: [&str; 16] = ["0.1", "0.12", "0.15", "0.2", "0.25", "0.3", "0.4", "0.5", "0.6", "0.7", "1.0", "1.5", "2.0", "3.0", "4.0", "5.0"];

/// "#RRGGBB" → COLORREF (0x00BBGGRR)
pub(super) fn colorref(c: &str) -> u32 {
    let v = u32::from_str_radix(c.trim_start_matches('#'), 16).unwrap_or(0);
    ((v & 0xFF) << 16) | (v & 0xFF00) | ((v >> 16) & 0xFF)
}

/// 쪽 번호 위치 번호 (HWP 1~10)
pub(super) fn page_number_pos(p: PageNumberPosition) -> u32 {
    use PageNumberPosition::*;
    match p {
        TopLeft => 1,
        TopCenter => 2,
        TopRight => 3,
        BottomLeft => 4,
        BottomCenter => 5,
        BottomRight => 6,
        OutsideTop => 7,
        OutsideBottom => 8,
        InsideTop => 9,
        InsideBottom => 10,
    }
}

pub(super) const PAGE_NUMBER_NAMES: [&str; 11] =
    ["NONE", "TOP_LEFT", "TOP_CENTER", "TOP_RIGHT", "BOTTOM_LEFT", "BOTTOM_CENTER", "BOTTOM_RIGHT", "OUTSIDE_TOP", "OUTSIDE_BOTTOM", "INSIDE_TOP", "INSIDE_BOTTOM"];

/// 쪽 번호 양옆 꾸밈 글자 (한글은 한 글자만 양쪽에 같게 둔다)
pub(super) fn side_char(n: &PageNumber, notes: &Notes) -> Option<char> {
    let (a, b) = (n.prefix.trim(), n.suffix.trim());
    if a.is_empty() && b.is_empty() {
        return None;
    }
    let c = a.chars().next().or_else(|| b.chars().next());
    if a.chars().count() > 1 || b.chars().count() > 1 || (!a.is_empty() && !b.is_empty() && a != b) || a.is_empty() != b.is_empty() {
        notes.add("쪽 번호 앞뒤 글자 {}곳은 한 글자 꾸밈으로 바꿨습니다");
    }
    c
}

/// 글자 겹치기 · 덧말 · 지운 글은 글자로 (모양 그대로 옮길 수 없는 것)
pub(super) fn shown_text(s: &Shown) -> String {
    match s {
        Shown::Compose { text, .. } => text.clone(),
        Shown::Dutmal { main, sub, .. } => format!("{main}({sub})"),
        Shown::Deleted { text, .. } => text.clone(),
        #[allow(unreachable_patterns)]
        _ => String::new(),
    }
}
