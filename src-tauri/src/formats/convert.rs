//! 본 제품은 한글과컴퓨터의 글 문서 파일(.hwp) 공개 문서를 참고하여 개발하였습니다.
//!
//! 문서 형식 변환: 공통 문서 모델 → 새 HWP · HWPX · DOCX.
//!
//! 저장기(hwp_write · hwpx_write · docx_write)는 원본 패키지에서 고친 곳만 바꿔 쓰지만, 형식이 바뀌면
//! 이어받을 원본이 없다. 그래서 여기서는 모델만 보고 패키지를 처음부터 끝까지 새로 쓴다.
//!
//! 1. prepare: 모델을 복사해 원본 형식에 매인 것(원본 위치 · 그리지 않는 조각)을 떼고, 두 형식이 다르게
//!    나타내는 것(이어지는 구역 ↔ 구역 안 단 바뀜, 첫 쪽 머리말 …)을 받는 쪽에 맞춘다.
//! 2. to_docx · to_hwp · to_hwpx: 패키지를 쓴다. 빈 문서의 뼈대도 코드로 만든다 (남의 파일을 쓰지 않는다).
//! 3. 옮기지 못했거나 단순하게 바꾼 것은 notes에 모아 사용자에게 보인다.

mod emf;
mod equation;
mod hancom;
mod layout;
mod lost;
mod prepare;
mod to_docx;
mod to_hwp;
mod to_hwpx;
#[cfg(test)]
mod check;
#[cfg(test)]
mod fixture;
#[cfg(test)]
mod tests;

use super::hwpx_write::ImageSource;
use crate::model::*;
use serde::Deserialize;
use std::cell::RefCell;

/// 바꿀 형식
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Target {
    Hwp,
    Hwpx,
    Docx,
}

/// 문서를 다른 형식의 새 파일로 바꾼다.
/// images: 그림 값(열쇠 · data: URL) → (MIME, 바이트). 저장기와 같은 것(images::bytes_of)을 넘긴다.
/// 돌려주는 둘째 값은 옮기지 못했거나 단순하게 바꾼 것들 (사용자에게 그대로 보일 말)
pub fn convert(doc: &FlowDocument, target: Target, images: ImageSource) -> Result<(Vec<u8>, Vec<String>), String> {
    if doc.copy_protected {
        return Err("배포용 문서는 다른 형식으로 바꿀 수 없습니다.".into());
    }
    if doc.sections.is_empty() {
        return Err("본문이 없는 문서는 바꿀 수 없습니다.".into());
    }
    let notes = Notes::default();
    let work = prepare::prepare(doc, target, images, &notes);
    let bytes = match target {
        Target::Docx => to_docx::write(&work)?,
        Target::Hwp => to_hwp::write(&work)?,
        Target::Hwpx => to_hwpx::write(&work)?,
    };
    Ok((bytes, notes.finish()))
}

/// 옮기지 못했거나 단순하게 바꾼 것들. 같은 말은 묶어 개수를 센다 ("{}" 자리에 개수가 들어간다).
#[derive(Default)]
pub(super) struct Notes(RefCell<Vec<(String, usize)>>);

impl Notes {
    fn add(&self, template: &str) {
        self.add_n(template, 1);
    }

    fn add_n(&self, template: &str, n: usize) {
        if n == 0 {
            return;
        }
        let mut list = self.0.borrow_mut();
        match list.iter_mut().find(|(t, _)| t == template) {
            Some(e) => e.1 += n,
            None => list.push((template.to_string(), n)),
        }
    }

    fn finish(&self) -> Vec<String> {
        self.0.borrow().iter().map(|(t, n)| t.replace("{}", &n.to_string())).collect()
    }
}

/// 어느 형식에서 읽은 모델인가. 들여쓰기 · 기본 글꼴처럼 같은 칸의 뜻이 형식마다 다른 것에 쓴다.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Origin {
    Hwp,
    Hwpx,
    Docx,
}

/// 패키지에 넣을 그림 하나
struct Pic {
    mime: String,
    ext: &'static str,
    bytes: Vec<u8>,
    /// 픽셀 크기 (벡터 그림은 짐작한 크기)
    px: (u32, u32),
}

/// 바꿀 준비가 끝난 문서
struct Work<'a> {
    doc: &'a FlowDocument,
    origin: Origin,
    target: Target,
    notes: &'a Notes,
    secs: Vec<Sec>,
    /// 모델 그림 번호 → pics 자리
    pic_ids: std::collections::HashMap<String, usize>,
    pics: Vec<Pic>,
    /// 변환하면서 새로 만든 문단 모양 (번호는 EXTRA_STYLE부터)
    extra_paras: Vec<ParaStyle>,
}

const EXTRA_STYLE: u32 = 0x4000_0000;

/// 구역 하나 (원본 위치를 뗀 모델 복사본)
struct Sec {
    page: Page,
    paras: Vec<Paragraph>,
    headers: Vec<HeaderFooter>,
    footers: Vec<HeaderFooter>,
    page_number: Option<PageNumber>,
    columns: Option<Columns>,
    column_changes: Vec<ColumnChange>,
    decor: PageDecor,
    continuous: bool,
    /// 앞 구역에서 나눠 낸 구역 (머리말 등을 다시 적지 않는다)
    split: bool,
    outline: Option<String>,
}

impl Work<'_> {
    fn chr(&self, id: u32) -> &CharStyle {
        self.doc.char_styles.get(&id).unwrap_or_else(|| default_char())
    }

    fn para(&self, id: u32) -> &ParaStyle {
        if id >= EXTRA_STYLE {
            return self.extra_paras.get((id - EXTRA_STYLE) as usize).unwrap_or_else(|| default_para());
        }
        self.doc.para_styles.get(&id).unwrap_or_else(|| default_para())
    }

    fn fill(&self, id: Option<u32>) -> Option<&BorderFill> {
        id.and_then(|id| self.doc.border_fills.get(&id))
    }

    fn pic(&self, image: &str) -> Option<(usize, &Pic)> {
        let i = *self.pic_ids.get(image)?;
        Some((i, &self.pics[i]))
    }

    /// (영문 글꼴, 한글 글꼴)
    fn fonts<'s>(&self, s: &'s CharStyle) -> (&'s str, &'s str) {
        match (s.fonts.first(), s.fonts.last()) {
            (Some(a), Some(b)) => (a, b),
            _ if self.origin == Origin::Docx => ("Times New Roman", "바탕"),
            _ => ("함초롬바탕", "함초롬바탕"),
        }
    }

    /// 한글 방식 (왼쪽 여백, 첫 줄): 내어쓰기(-)는 첫 줄이 왼쪽 여백에서 시작하고 둘째 줄부터 들어간다
    fn indent_hwp(&self, s: &ParaStyle) -> (i32, i32) {
        if self.origin == Origin::Docx && s.indent < 0 {
            let left = s.left + s.indent;
            // 첫 줄이 여백 밖으로 나가는 문단은 본문 여백에 붙인다
            return if left >= 0 { (left, s.indent) } else { (0, -s.left) };
        }
        (s.left, s.indent)
    }

    /// Word 방식 (왼쪽 여백, 첫 줄): 왼쪽 여백은 둘째 줄부터의 자리, 내어쓰기는 첫 줄만 앞으로 나온다
    fn indent_word(&self, s: &ParaStyle) -> (i32, i32) {
        if self.origin != Origin::Docx && s.indent < 0 {
            return (s.left - s.indent, s.indent);
        }
        (s.left, s.indent)
    }

    /// 문단 모양의 목록 정의 (개요 번호는 구역의 목록으로 바꾼다): (목록 id, 수준, 정의)
    fn list_of<'s>(&'s self, s: &'s ParaStyle, sec: &'s Sec) -> Option<(&'s str, u32, &'s ListDef)> {
        let r = s.list.as_ref()?;
        let id = if r.id == "outline" { sec.outline.as_deref()? } else { r.id.as_str() };
        Some((id, r.level, self.doc.lists.get(id)?))
    }
}

fn default_char() -> &'static CharStyle {
    static S: std::sync::OnceLock<CharStyle> = std::sync::OnceLock::new();
    S.get_or_init(|| CharStyle {
        size: 10.0,
        color: "#000000".into(),
        shade: None,
        bold: false,
        italic: false,
        underline: false,
        strike: false,
        superscript: false,
        subscript: false,
        letter_spacing: 0,
        ratio: 100,
        text_shadow: None,
        outline: false,
        emboss: false,
        engrave: false,
        caps: false,
        small_caps: false,
        underline_style: None,
        underline_color: None,
        emphasis: None,
        revision: None,
        comment: false,
        fonts: vec![],
        serif: true,
        src: None,
        base: None,
    })
}

fn default_para() -> &'static ParaStyle {
    static S: std::sync::OnceLock<ParaStyle> = std::sync::OnceLock::new();
    S.get_or_init(|| plain_para(Align::Justify, LineSpacing::Percent(160)))
}

fn plain_para(align: Align, line_spacing: LineSpacing) -> ParaStyle {
    ParaStyle {
        align,
        indent: 0,
        left: 0,
        right: 0,
        before: 0,
        after: 0,
        line_spacing,
        page_break_before: false,
        bullet: None,
        list: None,
        border_fill: None,
        border_offset: [0; 4],
        border_connect: false,
        tabs: vec![],
        auto_tab_right: false,
        src: None,
        base: None,
    }
}

/// 글머리표 목록 수준이면 그 글자
fn bullet_of(def: &ListDef, level: u32) -> Option<&str> {
    let l = def.levels.get(level as usize).or(def.levels.last())?;
    (l.format.is_none() && !l.text.contains('%')).then_some(l.text.as_str()).filter(|t| !t.is_empty())
}

/// 테두리도 배경도 없는 정의인가
fn blank_fill(f: &BorderFill) -> bool {
    f.left.is_none() && f.right.is_none() && f.top.is_none() && f.bottom.is_none() && f.background.is_none() && f.slash.is_none() && f.back_slash.is_none()
}

/// 문단 · 개체 안쪽까지 모든 문단을 돈다
fn each_paragraph<'a>(ps: &'a [Paragraph], f: &mut dyn FnMut(&'a Paragraph)) {
    for p in ps {
        f(p);
        for i in &p.inlines {
            match i {
                Inline::Table(t) => {
                    t.rows.iter().flatten().for_each(|c| each_paragraph(&c.paragraphs, f));
                    if let Some(c) = &t.caption {
                        each_paragraph(&c.paragraphs, f);
                    }
                }
                Inline::Shape(s) => each_shape_paragraph(s, f),
                Inline::Note { paragraphs, .. } => each_paragraph(paragraphs, f),
                _ => {}
            }
        }
    }
}

fn each_shape_paragraph<'a>(s: &'a Shape, f: &mut dyn FnMut(&'a Paragraph)) {
    if let Some(t) = &s.text {
        each_paragraph(&t.paragraphs, f);
    }
    if let Some(c) = &s.caption {
        each_paragraph(&c.paragraphs, f);
    }
    if let ShapeKind::Group { children } = &s.kind {
        children.iter().for_each(|c| each_shape_paragraph(c, f));
    }
}

impl Sec {
    /// 본문 · 머리말 · 꼬리말 · 바탕쪽의 모든 문단 (안쪽까지)
    fn each<'a>(&'a self, f: &mut dyn FnMut(&'a Paragraph)) {
        each_paragraph(&self.paras, f);
        for h in self.headers.iter().chain(&self.footers) {
            each_paragraph(&h.paragraphs, f);
        }
        for m in &self.decor.master_pages {
            each_paragraph(&m.paragraphs, f);
        }
    }

    fn body_width(&self) -> i32 {
        (self.page.width - self.page.margin.left - self.page.margin.right).max(1000)
    }

    fn body_height(&self) -> i32 {
        let m = &self.page.margin;
        (self.page.height - m.top - m.header - m.bottom - m.footer).max(1000)
    }
}

/// 표의 칸마다 열 자리: 위 줄에서 걸쳐 내려온 칸이 차지한 자리를 건너뛴다. (행마다 (열, 칸 번호))
fn cell_columns(t: &Table) -> (usize, Vec<Vec<usize>>) {
    let rows = t.rows.len();
    let mut taken: Vec<Vec<bool>> = vec![Vec::new(); rows];
    let mut out = Vec::with_capacity(rows);
    let mut cols = t.col_widths.len();
    for (r, row) in t.rows.iter().enumerate() {
        let mut c = 0;
        let mut at = Vec::with_capacity(row.len());
        for cell in row {
            while taken[r].get(c) == Some(&true) {
                c += 1;
            }
            at.push(c);
            let (cs, rs) = (cell.col_span.max(1) as usize, cell.row_span.max(1) as usize);
            for line in taken.iter_mut().skip(r).take(rs) {
                if line.len() < c + cs {
                    line.resize(c + cs, false);
                }
                line[c..c + cs].fill(true);
            }
            c += cs;
            cols = cols.max(c);
        }
        out.push(at);
    }
    (cols.max(1), out)
}

/// 열 너비 (모자라거나 0인 열은 칸 너비로 채운다)
fn column_widths(t: &Table, cols: usize, at: &[Vec<usize>]) -> Vec<i32> {
    let mut w: Vec<i32> = (0..cols).map(|i| t.col_widths.get(i).copied().unwrap_or(0).max(0)).collect();
    for (row, places) in t.rows.iter().zip(at) {
        for (cell, &c) in row.iter().zip(places) {
            if cell.col_span <= 1 && w[c] == 0 {
                w[c] = cell.width.max(0);
            }
        }
    }
    w.into_iter().map(|v| if v <= 0 { 1000 } else { v }).collect()
}

/// 행 높이: 한 줄짜리 칸 높이의 최댓값, 걸친 칸만 있는 행은 남은 높이를 나눠 갖는다
fn row_heights(t: &Table) -> Vec<i32> {
    let n = t.rows.len();
    let mut h: Vec<i32> = t.rows.iter().map(|r| r.iter().filter(|c| c.row_span <= 1).map(|c| c.height).max().unwrap_or(0)).collect();
    for (r, row) in t.rows.iter().enumerate() {
        for c in row.iter().filter(|c| c.row_span > 1) {
            let end = (r + c.row_span as usize).min(n);
            let have: i32 = h[r..end].iter().sum();
            let blank: Vec<usize> = (r..end).filter(|&i| h[i] == 0).collect();
            if have < c.height && !blank.is_empty() {
                let each = (c.height - have) / blank.len() as i32;
                blank.iter().for_each(|&i| h[i] = each);
            }
        }
    }
    h
}

fn escape(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

fn escape_attr(s: &str) -> String {
    escape(s).replace('"', "&quot;")
}
