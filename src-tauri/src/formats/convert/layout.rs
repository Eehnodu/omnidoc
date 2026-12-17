//! 본 제품은 한글과컴퓨터의 글 문서 파일(.hwp) 공개 문서를 참고하여 개발하였습니다.
//!
//! 줄 배치 어림셈.
//!
//! 한글 문서는 표 줄 높이와 문단의 줄 배치(줄마다 시작 글자 · 높이)를 파일에 적어 둔다. Word 문서에는 없으니
//! 글자 폭을 어림해 줄을 나눈다. 한글은 문서를 열고 고치면서 다시 계산하므로 정확할 필요는 없지만,
//! 여러 줄짜리 문단을 한 줄로 적어 두면 다시 계산하기 전까지 글이 겹쳐 보일 수 있다.

use super::*;

#[derive(Debug, Clone, Copy, PartialEq)]
pub(super) enum Brk {
    /// 앞뒤 어디서나 줄을 나눌 수 있다 (한글 · 한자 · 개체)
    Any,
    /// 낱말 안 글자 (빈칸에서만 나눈다)
    Word,
    Space,
    Newline,
}

/// 글자(또는 개체) 하나
#[derive(Debug, Clone, Copy)]
pub(super) struct Item {
    pub w: f32,
    /// 글자 크기 (HWPUNIT)
    pub size: i32,
    /// 글자처럼 놓인 개체의 높이
    pub obj: i32,
    pub brk: Brk,
}

impl Item {
    /// 자리를 차지하지 않는 것 (컨트롤 글자의 뒤쪽 등)
    pub(super) fn none(size: i32) -> Item {
        Item { w: 0.0, size, obj: 0, brk: Brk::Word }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub(super) struct Line {
    pub start: usize,
    pub size: i32,
    pub obj: i32,
}

/// 글자 폭 (글자 크기 대비). 글꼴을 열어 보지 않고 흔한 글꼴의 평균으로 어림한다.
pub(super) fn em(c: char) -> f32 {
    match c {
        ' ' | '\u{A0}' => 0.33,
        'i' | 'j' | 'l' | 'I' | '.' | ',' | ':' | ';' | '\'' | '|' | '!' => 0.28,
        'f' | 'r' | 't' | '(' | ')' | '[' | ']' | '/' | '\\' | '-' | '"' | '`' => 0.36,
        'm' | 'w' | 'M' | 'W' | '@' | '%' => 0.85,
        'A'..='Z' => 0.66,
        '0'..='9' => 0.55,
        // 첫가끝 자모의 가운뎃소리 · 끝소리는 첫소리 글자에 겹쳐 그린다
        '\u{1160}'..='\u{11FF}' | '\u{300}'..='\u{36F}' => 0.0,
        '\u{1100}'..='\u{115F}' | '\u{2E80}'..='\u{FFEF}' => 1.0,
        '\u{2460}'..='\u{27BF}' | '\u{2190}'..='\u{22FF}' => 1.0,
        c if (c as u32) >= 0x20000 => 1.0,
        _ => 0.52,
    }
}

pub(super) fn is_wide(c: char) -> bool {
    matches!(c, '\u{1100}'..='\u{11FF}' | '\u{2E80}'..='\u{FFEF}') || (c as u32) >= 0x20000
}

pub(super) fn char_item(c: char, s: &CharStyle) -> Item {
    let size = (s.size * 100.0).round() as i32;
    let shown = if s.superscript || s.subscript { 0.6 } else { 1.0 };
    let w = em(c) * size as f32 * shown * s.ratio as f32 / 100.0 + size as f32 * s.letter_spacing as f32 / 100.0;
    let brk = if c == ' ' {
        Brk::Space
    } else if is_wide(c) {
        Brk::Any
    } else {
        Brk::Word
    };
    Item { w: w.max(0.0), size, obj: 0, brk }
}

pub(super) fn text_width(text: &str, s: &CharStyle) -> f32 {
    text.chars().map(|c| char_item(c, s).w).sum()
}

/// 폭에 맞춰 줄을 나눈다 (첫 줄과 나머지 줄의 폭이 다를 수 있다)
pub(super) fn break_lines(items: &[Item], first: f32, rest: f32, default_size: i32) -> Vec<Line> {
    let mut starts = vec![0usize];
    let mut x = 0.0f32;
    // 마지막으로 나눌 수 있던 자리 (그 글자부터 다음 줄)
    let mut can: Option<usize> = None;
    let mut k = 0;
    while k < items.len() {
        let it = &items[k];
        let start = *starts.last().unwrap_or(&0);
        let limit = if starts.len() == 1 { first } else { rest }.max(1.0);
        if it.brk == Brk::Newline {
            if k + 1 < items.len() {
                starts.push(k + 1);
            }
            x = 0.0;
            can = None;
            k += 1;
            continue;
        }
        if it.brk == Brk::Any && k > start {
            can = Some(k);
        }
        if x + it.w > limit && it.brk != Brk::Space && k > start && it.w > 0.0 {
            let at = can.filter(|&c| c > start).unwrap_or(k);
            starts.push(at);
            x = 0.0;
            can = None;
            k = at;
            continue;
        }
        x += it.w;
        if matches!(it.brk, Brk::Space | Brk::Any) {
            can = Some(k + 1);
        }
        k += 1;
    }
    let n = starts.len();
    (0..n)
        .map(|i| {
            let end = if i + 1 < n { starts[i + 1] } else { items.len() };
            let part = &items[starts[i]..end];
            Line {
                start: starts[i],
                size: part.iter().map(|it| it.size).max().unwrap_or(default_size).max(100),
                obj: part.iter().map(|it| it.obj).max().unwrap_or(0),
            }
        })
        .collect()
}

/// 줄 높이 · 다음 줄과의 사이 (HWPUNIT)
pub(super) fn line_box(ls: &LineSpacing, line: &Line) -> (i32, i32) {
    let height = line.size.max(line.obj);
    let gap = match *ls {
        LineSpacing::Percent(v) => line.size * (v - 100) / 100,
        LineSpacing::Multiple(v) => line.size * (percent_of(v) - 100) / 100,
        LineSpacing::Fixed(v) => return (line.size, v - line.size),
        LineSpacing::AtLeast(v) => (v - height).max(0),
        LineSpacing::BetweenLines(v) => v,
    };
    (height, gap)
}

/// Word 배수 줄 간격(%) → 한글 글자 크기 대비 %. 한 줄은 글자 크기의 1.2배로 본다 (저장기와 같은 기준).
pub(super) fn percent_of(multiple: i32) -> i32 {
    (multiple as f32 * 1.2).round() as i32
}

fn items_of(w: &Work, p: &Paragraph) -> Vec<Item> {
    let mut out = Vec::new();
    for i in &p.inlines {
        let size = |id: u32| (w.chr(id).size * 100.0).round() as i32;
        match i {
            Inline::Text { style, text, .. } => out.extend(text.chars().map(|c| char_item(c, w.chr(*style)))),
            Inline::Tab { style } => out.push(Item { w: 2000.0, size: size(*style), obj: 0, brk: Brk::Space }),
            Inline::LineBreak => out.push(Item { brk: Brk::Newline, ..Item::none(size(p.char_style)) }),
            Inline::Table(t) => out.push(Item { w: t.width as f32, size: 100, obj: row_heights(t).iter().sum(), brk: Brk::Any }),
            Inline::Shape(s) => match &s.placement {
                Some(pl) if !matches!(pl.wrap, TextWrap::TopAndBottom) => {}
                _ => out.push(Item { w: s.width as f32, size: 100, obj: s.height, brk: Brk::Any }),
            },
            Inline::Equation(e) => {
                let (ew, eh, _) = equation::size_of(e);
                out.push(Item { w: ew as f32, size: 100, obj: eh, brk: Brk::Any });
            }
            Inline::AutoNumber { style, .. } | Inline::Note { style, .. } => out.push(Item { w: size(*style) as f32 * 0.5, ..Item::none(size(*style)) }),
            Inline::Hidden { .. } => {}
        }
    }
    out
}

/// 문단들을 width 폭에 놓았을 때의 높이 (표 칸 높이를 정할 때)
pub(super) fn measure(w: &Work, ps: &[Paragraph], width: i32) -> i32 {
    ps.iter()
        .map(|p| {
            let s = w.para(p.style);
            let (left, indent) = w.indent_hwp(s);
            let full = (width - left - s.right) as f32;
            let (first, rest) = if indent >= 0 { (full - indent as f32, full) } else { (full, full + indent as f32) };
            let size = (w.chr(p.char_style).size * 100.0).round() as i32;
            let lines = break_lines(&items_of(w, p), first, rest, size);
            lines.iter().map(|l| line_box(&s.line_spacing, l)).map(|(h, g)| h + g).sum::<i32>() + s.before + s.after
        })
        .sum()
}
