//! 본 제품은 한글과컴퓨터의 글 문서 파일(.hwp) 공개 문서를 참고하여 개발하였습니다.
//!
//! 변환 준비: 모델을 복사해 원본에 매인 것을 떼고, 받는 형식에 맞춰 구역 · 표 · 머리말을 다듬는다.

use super::lost::{self, Source};
use super::*;
use std::collections::{HashMap, HashSet};

pub(super) fn prepare<'a>(doc: &'a FlowDocument, target: Target, images: ImageSource, notes: &'a Notes) -> Work<'a> {
    let source = Source::open(doc);
    let origin = source.origin;
    lost::count(doc, &source, notes);

    let mut cleaner = Cleaner { doc, target, notes };
    let mut secs: Vec<Sec> = doc
        .sections
        .iter()
        .map(|s| {
            let mut decor = s.decor.clone();
            decor.master_pages.iter_mut().for_each(|m| cleaner.paragraphs(&mut m.paragraphs));
            let mut hf = |list: &[HeaderFooter]| -> Vec<HeaderFooter> {
                let mut list: Vec<HeaderFooter> = list.to_vec();
                // "첫 페이지를 다르게"를 켜지 않은 구역은 앞 구역에서 첫 쪽용이 이어져 와도 쓰지 않는다
                if origin == Origin::Docx && source.title_page(s.sect) == Some(false) {
                    list.retain(|h| !matches!(h.apply, PageApply::First));
                }
                for h in &mut list {
                    h.list = None;
                    cleaner.paragraphs(&mut h.paragraphs);
                }
                list
            };
            let (headers, footers) = (hf(&s.headers), hf(&s.footers));
            let mut paras = s.paragraphs.clone();
            cleaner.paragraphs(&mut paras);
            if paras.is_empty() {
                let style = doc.para_styles.keys().next().copied().unwrap_or(0);
                let chr = doc.char_styles.keys().next().copied().unwrap_or(0);
                paras.push(Paragraph::new(style, chr, false, vec![]));
            }
            Sec {
                page: s.page.clone(),
                paras,
                headers,
                footers,
                page_number: s.page_number.clone(),
                columns: s.columns.clone(),
                column_changes: s.column_changes.clone(),
                decor,
                continuous: s.continuous,
                split: false,
                outline: s.outline.clone(),
            }
        })
        .collect();
    if let Some(first) = secs.first_mut() {
        first.continuous = false;
    }

    let mut extra_paras = Vec::new();
    if target == Target::Docx {
        secs = secs.into_iter().flat_map(split_section).collect();
        for s in &mut secs {
            for_docx(doc, &mut s.paras, true, notes, &mut extra_paras);
            for h in s.headers.iter_mut().chain(&mut s.footers) {
                for_docx(doc, &mut h.paragraphs, false, notes, &mut extra_paras);
            }
            for m in &mut s.decor.master_pages {
                for_docx(doc, &mut m.paragraphs, false, notes, &mut extra_paras);
            }
        }
    } else {
        secs = merge_sections(secs, notes);
    }

    let mut work = Work { doc, origin, target, notes, secs, pic_ids: HashMap::new(), pics: Vec::new(), extra_paras };
    collect_pictures(&mut work, &source, images);
    if target != Target::Docx {
        let mut secs = std::mem::take(&mut work.secs);
        for s in &mut secs {
            first_page_parts(&work, s);
        }
        if origin == Origin::Docx {
            for s in &mut secs {
                let width = s.body_width();
                grow_tables(&work, &mut s.paras, width);
                s.headers.iter_mut().chain(&mut s.footers).for_each(|h| grow_tables(&work, &mut h.paragraphs, width));
            }
        }
        work.secs = secs;
    }
    work
}

// ───────── 글 정리 ─────────

struct Cleaner<'a> {
    doc: &'a FlowDocument,
    target: Target,
    notes: &'a Notes,
}

impl Cleaner<'_> {
    fn paragraphs(&mut self, ps: &mut [Paragraph]) {
        for p in ps {
            p.src = None;
            p.dirty = false;
            let mut out: Vec<Inline> = Vec::with_capacity(p.inlines.len());
            for i in std::mem::take(&mut p.inlines) {
                self.inline(i, &mut out);
            }
            p.inlines = out;
        }
    }

    fn inline(&mut self, i: Inline, out: &mut Vec<Inline>) {
        match i {
            Inline::Text { style, text, link, mark } => self.text(style, &text, link, mark, out),
            Inline::Table(mut t) => {
                if t.rows.iter().all(|r| r.is_empty()) {
                    return;
                }
                t.src = None;
                for c in t.rows.iter_mut().flatten() {
                    c.list = None;
                    c.props = None;
                    c.row_props = None;
                    self.paragraphs(&mut c.paragraphs);
                    fill_empty(&mut c.paragraphs);
                }
                if let Some(c) = &mut t.caption {
                    self.paragraphs(&mut c.paragraphs);
                }
                square_up(&mut t);
                out.push(Inline::Table(t));
            }
            Inline::Shape(mut s) => {
                self.shape(&mut s);
                out.push(Inline::Shape(s));
            }
            Inline::Note { style, endnote, mut paragraphs, .. } => {
                self.paragraphs(&mut paragraphs);
                out.push(Inline::Note { style, endnote, paragraphs, src: None, list: None });
            }
            Inline::AutoNumber { style, kind, format, number, prefix, suffix, .. } => out.push(Inline::AutoNumber { style, kind, format, number, prefix, suffix, src: None }),
            Inline::Equation(mut e) => {
                e.src = None;
                out.push(Inline::Equation(e));
            }
            Inline::Hidden { src, show } => match show {
                Some(Shown::Compose { .. } | Shown::Dutmal { .. }) => out.push(Inline::Hidden { src, show }),
                Some(Shown::Deleted { .. }) => self.notes.add("변경 내용 추적으로 지운 글 {}곳은 옮기지 않았습니다"),
                Some(Shown::Comment { .. }) => self.notes.add("메모 {}개는 옮기지 않았습니다"),
                None => {}
            },
            other => out.push(other),
        }
    }

    fn shape(&mut self, s: &mut Shape) {
        s.src = None;
        if let Some(t) = &mut s.text {
            t.list = None;
            self.paragraphs(&mut t.paragraphs);
            fill_empty(&mut t.paragraphs);
        }
        if let Some(c) = &mut s.caption {
            self.paragraphs(&mut c.paragraphs);
        }
        if let ShapeKind::Group { children } = &mut s.kind {
            children.iter_mut().for_each(|c| self.shape(c));
        }
    }

    /// 글자 안 줄바꿈 · 탭은 제 조각으로, 파일에 쓸 수 없는 제어 문자는 뺀다
    fn text(&mut self, style: u32, text: &str, link: Option<String>, mark: Option<String>, out: &mut Vec<Inline>) {
        let chr = self.doc.char_styles.get(&style).unwrap_or_else(|| default_char());
        if chr.revision.is_some() {
            self.notes.add("변경 내용 추적으로 넣은 글 {}곳은 확정된 글로 옮겼습니다");
        }
        let upper;
        let mut text = text;
        if self.target != Target::Docx {
            if chr.caps && text.chars().any(|c| c.is_lowercase()) {
                self.notes.add("모두 대문자 서식 {}곳은 글자를 대문자로 바꿨습니다");
                upper = text.to_uppercase();
                text = &upper;
            }
            if chr.small_caps {
                self.notes.add("작은 대문자 서식 {}곳은 보통 글자로 옮겼습니다");
            }
            if !(-50..=50).contains(&chr.letter_spacing) || !(50..=200).contains(&chr.ratio) {
                self.notes.add("자간 · 장평이 한글 한도를 넘는 글 {}곳은 한도에 맞췄습니다");
            }
            if chr.emphasis.as_deref().is_some_and(|e| e == "sesame" || (e == "under-dot" && self.target == Target::Hwp)) {
                self.notes.add("강조점 {}곳은 점 모양으로 바꿨습니다");
            }
        }
        let mut run = String::new();
        let flush = |run: &mut String, out: &mut Vec<Inline>| {
            if run.is_empty() {
                return;
            }
            if let Some(Inline::Text { style: s, text, link: l, mark: m }) = out.last_mut() {
                if *s == style && *l == link && *m == mark {
                    text.push_str(run);
                    run.clear();
                    return;
                }
            }
            out.push(Inline::Text { style, text: std::mem::take(run), link: link.clone(), mark: mark.clone() });
        };
        for c in text.chars() {
            match c {
                '\n' => {
                    flush(&mut run, out);
                    out.push(Inline::LineBreak);
                }
                '\t' => {
                    flush(&mut run, out);
                    out.push(Inline::Tab { style });
                }
                '\0'..='\u{1F}' | '\u{7F}' | '\u{FFFE}' | '\u{FFFF}' => {}
                c => run.push(c),
            }
        }
        flush(&mut run, out);
    }
}

fn fill_empty(ps: &mut Vec<Paragraph>) {
    if ps.is_empty() {
        ps.push(Paragraph::new(0, 0, false, vec![]));
    }
}

/// 표를 빈틈없는 격자로: 줄마다 모자란 칸을 테두리 없는 빈 칸으로 채우고, 넘치는 병합은 줄인다.
/// 너비는 열 너비의 합으로 맞춘다 (한글은 격자가 어긋난 표를 깨진 문서로 본다).
fn square_up(t: &mut Table) {
    let rows = t.rows.len();
    let (cols, _) = cell_columns(t);
    let mut taken = vec![vec![false; cols]; rows];
    for r in 0..rows {
        let mut c = 0;
        for cell in &mut t.rows[r] {
            while c < cols && taken[r][c] {
                c += 1;
            }
            let free = (c..cols).take_while(|&k| !taken[r][k]).count().max(1);
            cell.col_span = cell.col_span.clamp(1, free as u32);
            cell.row_span = cell.row_span.clamp(1, (rows - r) as u32);
            for line in taken.iter_mut().skip(r).take(cell.row_span as usize) {
                for slot in line.iter_mut().skip(c).take(cell.col_span as usize) {
                    *slot = true;
                }
            }
            c += cell.col_span as usize;
        }
        while let Some(start) = (0..cols).find(|&k| !taken[r][k]) {
            let len = (start..cols).take_while(|&k| !taken[r][k]).count();
            taken[r][start..start + len].fill(true);
            let like = t.rows[r].last().or_else(|| t.rows.iter().flatten().next()).cloned();
            let (style, chr) = like.as_ref().and_then(|c| c.paragraphs.first()).map(|p| (p.style, p.char_style)).unwrap_or((0, 0));
            t.rows[r].push(Cell {
                col_span: len as u32,
                row_span: 1,
                width: 0,
                height: 0,
                border_fill: None,
                v_align: VAlign::Top,
                padding: like.map(|c| c.padding).unwrap_or([0; 4]),
                paragraphs: vec![Paragraph::new(style, chr, false, vec![])],
                list: None,
                dirty: false,
                props: None,
                row_props: None,
            });
        }
    }
    let (cols, at) = cell_columns(t);
    let widths = column_widths(t, cols, &at);
    for (row, places) in t.rows.iter_mut().zip(&at) {
        for (cell, &c) in row.iter_mut().zip(places) {
            cell.width = widths[c..(c + cell.col_span as usize).min(cols)].iter().sum();
        }
    }
    t.width = widths.iter().sum();
    t.col_widths = widths;
}

// ───────── 구역 ─────────

/// DOCX로: 구역 안에서 단이 바뀌거나 쪽 번호를 새로 시작하거나 쪽 감추기가 있는 문단에서 구역을 나눈다
fn split_section(mut s: Sec) -> Vec<Sec> {
    if let Some(h) = s.paras.first_mut().and_then(|p| p.hide.take()) {
        s.decor.first.header |= h.header;
        s.decor.first.footer |= h.footer;
        s.decor.first.page_number |= h.page_number;
    }
    // 자리마다 새 단 설정 (없으면 앞 단 그대로)
    let mut cuts: Vec<(usize, Option<Option<Columns>>)> = Vec::new();
    for c in &s.column_changes {
        if c.paragraph == 0 {
            s.columns = c.columns.clone();
        } else if c.paragraph < s.paras.len() {
            cuts.retain(|(at, _)| *at != c.paragraph);
            cuts.push((c.paragraph, Some(c.columns.clone())));
        }
    }
    for (i, p) in s.paras.iter().enumerate().skip(1) {
        if p.page_break && (p.page_number_reset.is_some() || p.hide.is_some()) && !cuts.iter().any(|(at, _)| *at == i) {
            cuts.push((i, None));
        }
    }
    cuts.sort_by_key(|c| c.0);
    s.column_changes.clear();
    if cuts.is_empty() {
        return vec![s];
    }
    let mut paras = std::mem::take(&mut s.paras);
    let mut tails = Vec::new();
    for (at, _) in cuts.iter().rev() {
        tails.push(paras.split_off(*at));
    }
    tails.reverse();
    let mut columns = s.columns.clone();
    let mut out = Vec::new();
    let later = |paras: Vec<Paragraph>, columns: Option<Columns>, s: &Sec| Sec {
        page: s.page.clone(),
        continuous: !paras[0].page_break,
        paras,
        headers: s.headers.clone(),
        footers: s.footers.clone(),
        page_number: s.page_number.clone(),
        columns,
        column_changes: vec![],
        decor: PageDecor { first: FirstPageHide::default(), ..s.decor.clone() },
        split: true,
        outline: s.outline.clone(),
    };
    let mut rest = Vec::new();
    for ((_, change), tail) in cuts.into_iter().zip(tails) {
        if let Some(c) = change {
            columns = c;
        }
        let mut next = later(tail, columns.clone(), &s);
        next.paras[0].page_break = false;
        if let (false, Some(h)) = (next.continuous, next.paras[0].hide.take()) {
            next.decor.first = FirstPageHide { header: h.header, footer: h.footer, page_number: h.page_number, ..Default::default() };
        }
        rest.push(next);
    }
    s.paras = paras;
    out.push(s);
    out.extend(rest);
    out
}

/// HWP · HWPX로: 앞 쪽에 이어지는 구역은 앞 구역에 붙이고 단 설정만 바꾼다
fn merge_sections(secs: Vec<Sec>, notes: &Notes) -> Vec<Sec> {
    let same_parts = |a: &Sec, b: &Sec| {
        let key = |s: &Sec| serde_json::to_string(&(&s.headers, &s.footers)).unwrap_or_default();
        key(a) == key(b)
    };
    let mut out: Vec<Sec> = Vec::new();
    for mut s in secs {
        let joined = s.continuous && out.last().is_some_and(|p| (p.page.width, p.page.height) == (s.page.width, s.page.height));
        if !joined {
            if s.continuous {
                notes.add("종이 크기가 바뀌는 이어지는 구역 {}개는 새 쪽에서 시작합니다");
                s.continuous = false;
            }
            out.push(s);
            continue;
        }
        let Some(prev) = out.last_mut() else { continue };
        if !same_parts(prev, &s) {
            notes.add("쪽 중간에서 시작하는 구역 {}개의 머리말 · 꼬리말은 앞 구역 것을 씁니다");
        }
        if s.page.margin.left != prev.page.margin.left || s.page.margin.right != prev.page.margin.right {
            notes.add("쪽 중간에서 시작하는 구역 {}개의 쪽 여백은 앞 구역 것을 씁니다");
        }
        let at = prev.paras.len();
        let now = prev.column_changes.last().map(|c| &c.columns).unwrap_or(&prev.columns);
        let key = |c: &Option<Columns>| serde_json::to_string(c).unwrap_or_default();
        // 같은 단이 이어져도 여러 단이면 새로 시작해야 앞 글의 단이 고르게 나뉜다
        if key(now) != key(&s.columns) || s.columns.is_some() {
            prev.column_changes.push(ColumnChange { paragraph: at, columns: s.columns.clone() });
        }
        prev.column_changes.extend(s.column_changes.iter().map(|c| ColumnChange { paragraph: at + c.paragraph, columns: c.columns.clone() }));
        prev.paras.append(&mut s.paras);
    }
    out
}

/// 문단들이 실제로 무언가를 보이는가
pub(super) fn has_content(ps: &[Paragraph]) -> bool {
    ps.iter().any(|p| {
        p.inlines.iter().any(|i| match i {
            Inline::Text { text, .. } => !text.trim().is_empty(),
            Inline::Tab { .. } | Inline::LineBreak => false,
            _ => true,
        })
    })
}

/// 첫 쪽에만 쓰는 머리말 · 꼬리말은 한글에 없다: 첫 쪽에서는 감추고, 그 내용은 종이에 붙인 글상자로 첫 쪽에 둔다
fn first_page_parts(work: &Work, s: &mut Sec) {
    let page = s.page.clone();
    let width = s.body_width();
    for footer in [false, true] {
        let list = if footer { &mut s.footers } else { &mut s.headers };
        let Some(i) = list.iter().position(|h| matches!(h.apply, PageApply::First)) else { continue };
        let part = list.remove(i);
        list.retain(|h| !matches!(h.apply, PageApply::First));
        if footer {
            s.decor.first.footer = true;
        } else {
            s.decor.first.header = true;
        }
        if !has_content(&part.paragraphs) {
            continue;
        }
        work.notes.add("첫 쪽에만 쓰는 머리말 · 꼬리말 {}개는 첫 쪽의 글상자로 옮겼습니다");
        let height = layout::measure(work, &part.paragraphs, width).max(1000);
        let y = if footer { page.height - page.margin.bottom - height } else { page.margin.top };
        let shape = Shape {
            kind: ShapeKind::Rect { radius: 0.0 },
            width,
            height,
            x: 0,
            y: 0,
            placement: Some(Placement {
                horz_rel: RelTo::Paper,
                vert_rel: RelTo::Paper,
                horz_align: PosAlign::Start,
                vert_align: PosAlign::Start,
                x: page.margin.left,
                y: y.max(0),
                wrap: TextWrap::BehindText,
            }),
            line: None,
            fill: None,
            shadow: None,
            text: Some(TextBox { paragraphs: part.paragraphs, padding: [0; 4], v_align: if footer { VAlign::Bottom } else { VAlign::Top }, list: None }),
            rotation: 0.0,
            caption: None,
            src: None,
        };
        s.paras[0].inlines.insert(0, Inline::Shape(shape));
    }
}

// ───────── 표 높이 ─────────

/// Word 표는 행 높이가 대개 "자동"이라, 글 양으로 어림해 칸 높이를 채운다
fn grow_tables(work: &Work, ps: &mut [Paragraph], width: i32) {
    for p in ps {
        for i in &mut p.inlines {
            match i {
                Inline::Table(t) => grow_table(work, t),
                Inline::Shape(Shape { text: Some(b), width, .. }) => grow_tables(work, &mut b.paragraphs, *width),
                Inline::Note { paragraphs, .. } => grow_tables(work, paragraphs, width),
                _ => {}
            }
        }
    }
}

fn grow_table(work: &Work, t: &mut Table) {
    for c in t.rows.iter_mut().flatten() {
        grow_tables(work, &mut c.paragraphs, c.width);
    }
    let need = |c: &Cell| {
        let inner = (c.width - c.padding[1] - c.padding[3]).max(500);
        layout::measure(work, &c.paragraphs, inner) + c.padding[0] + c.padding[2]
    };
    for c in t.rows.iter_mut().flatten() {
        c.height = c.height.max(need(c)).max(200);
    }
    let mut h = row_heights(t);
    // 걸친 칸이 더 높으면 마지막 행을 키운다
    for r in 0..t.rows.len() {
        for c in &t.rows[r] {
            let end = r + c.row_span as usize;
            let have: i32 = h[r..end].iter().sum();
            if c.row_span > 1 && have < need(c) {
                h[end - 1] += need(c) - have;
            }
        }
    }
    for r in 0..t.rows.len() {
        for c in &mut t.rows[r] {
            c.height = h[r..r + c.row_span as usize].iter().sum();
        }
    }
}

// ───────── DOCX로 갈 문단 ─────────

fn floating(i: &Inline) -> bool {
    matches!(i, Inline::Shape(s) if s.placement.is_some())
}

/// 표 하나만 든 문단인가 (떠 있는 개체는 함께 있어도 된다)
pub(super) fn lone_table(p: &Paragraph) -> bool {
    let mut solid = p.inlines.iter().filter(|i| !floating(i));
    matches!(solid.next(), Some(Inline::Table(_))) && solid.next().is_none()
}

fn copy_para(s: &ParaStyle) -> ParaStyle {
    let line_spacing = match s.line_spacing {
        LineSpacing::Percent(v) => LineSpacing::Percent(v),
        LineSpacing::Fixed(v) => LineSpacing::Fixed(v),
        LineSpacing::BetweenLines(v) => LineSpacing::BetweenLines(v),
        LineSpacing::AtLeast(v) => LineSpacing::AtLeast(v),
        LineSpacing::Multiple(v) => LineSpacing::Multiple(v),
    };
    ParaStyle {
        bullet: s.bullet.clone(),
        list: s.list.clone(),
        border_fill: s.border_fill,
        border_offset: s.border_offset,
        border_connect: s.border_connect,
        tabs: s.tabs.clone(),
        auto_tab_right: s.auto_tab_right,
        page_break_before: s.page_break_before,
        indent: s.indent,
        left: s.left,
        right: s.right,
        before: s.before,
        after: s.after,
        ..plain_para(s.align, line_spacing)
    }
}

/// 표는 문단 밖에만 놓을 수 있으니 떼어 내고, 캡션은 개체 앞뒤 문단으로 옮긴다
fn for_docx(doc: &FlowDocument, ps: &mut Vec<Paragraph>, body: bool, notes: &Notes, extra: &mut Vec<ParaStyle>) {
    let mut out: Vec<Paragraph> = Vec::with_capacity(ps.len());
    for (n, mut p) in std::mem::take(ps).into_iter().enumerate() {
        if p.hide.take().is_some() && body {
            notes.add("쪽 감추기 {}곳은 옮기지 못했습니다");
        }
        if body && n > 0 && p.page_number_reset.take().is_some() {
            notes.add("쪽 중간에서 쪽 번호를 새로 시작하는 곳 {}곳은 옮기지 못했습니다");
        }
        let (mut above, mut below) = (Vec::new(), Vec::new());
        for i in &mut p.inlines {
            match i {
                Inline::Table(t) => {
                    for c in t.rows.iter_mut().flatten() {
                        for_docx(doc, &mut c.paragraphs, false, notes, extra);
                    }
                    take_caption(doc, &mut t.caption, notes, extra, &mut above, &mut below);
                }
                Inline::Shape(s) => shape_for_docx(doc, s, notes, extra, &mut above, &mut below),
                Inline::Note { paragraphs, .. } => for_docx(doc, paragraphs, false, notes, extra),
                _ => {}
            }
        }
        let tables = p.inlines.iter().filter(|i| matches!(i, Inline::Table(_))).count();
        if tables == 0 || (tables == 1 && p.inlines.len() == 1) {
            let page_break = p.page_break && !above.is_empty();
            if page_break {
                p.page_break = false;
                above[0].page_break = true;
            }
            out.append(&mut above);
            out.push(p);
            out.append(&mut below);
            continue;
        }
        // 표 앞 · 표 · 표 뒤로 나눈다
        let solid = p.inlines.iter().filter(|i| !matches!(i, Inline::Table(_)) && !floating(i)).count();
        if solid > 0 {
            notes.add("글과 한 줄에 놓인 표 {}개는 따로 떼어 놓았습니다");
        }
        let plain = {
            let mut s = copy_para(doc.para_styles.get(&p.style).unwrap_or_else(|| default_para()));
            s.list = None;
            s.bullet = None;
            s.page_break_before = false;
            extra.push(s);
            EXTRA_STYLE + extra.len() as u32 - 1
        };
        let mut pieces: Vec<Paragraph> = Vec::new();
        let mut run: Vec<Inline> = Vec::new();
        let piece = |inlines: Vec<Inline>, pieces: &mut Vec<Paragraph>| {
            let first = pieces.is_empty();
            let mut q = Paragraph::new(if first { p.style } else { plain }, p.char_style, p.page_break && first, inlines);
            q.marker = p.marker.clone().filter(|_| first);
            q.page_number_reset = p.page_number_reset.filter(|_| first);
            pieces.push(q);
        };
        let items = std::mem::take(&mut p.inlines);
        for i in items {
            if matches!(i, Inline::Table(_)) {
                if !run.is_empty() {
                    piece(std::mem::take(&mut run), &mut pieces);
                }
                piece(vec![i], &mut pieces);
            } else {
                run.push(i);
            }
        }
        if !run.is_empty() {
            piece(run, &mut pieces);
        }
        out.append(&mut above);
        out.append(&mut pieces);
        out.append(&mut below);
    }
    *ps = out;
}

fn shape_for_docx(doc: &FlowDocument, s: &mut Shape, notes: &Notes, extra: &mut Vec<ParaStyle>, above: &mut Vec<Paragraph>, below: &mut Vec<Paragraph>) {
    if let Some(t) = &mut s.text {
        for_docx(doc, &mut t.paragraphs, false, notes, extra);
    }
    if s.caption.is_some() && s.placement.as_ref().is_some_and(|p| !matches!(p.wrap, TextWrap::TopAndBottom)) {
        notes.add("떠 있는 그림의 캡션 {}개는 본문 문단으로 옮겼습니다");
    }
    take_caption(doc, &mut s.caption, notes, extra, above, below);
    if let ShapeKind::Group { children } = &mut s.kind {
        children.iter_mut().for_each(|c| shape_for_docx(doc, c, notes, extra, above, below));
    }
}

fn take_caption(doc: &FlowDocument, caption: &mut Option<Caption>, notes: &Notes, extra: &mut Vec<ParaStyle>, above: &mut Vec<Paragraph>, below: &mut Vec<Paragraph>) {
    let Some(mut c) = caption.take() else { return };
    for_docx(doc, &mut c.paragraphs, false, notes, extra);
    match c.side {
        CaptionSide::Top => above.append(&mut c.paragraphs),
        CaptionSide::Bottom => below.append(&mut c.paragraphs),
        CaptionSide::Left | CaptionSide::Right => {
            notes.add("옆에 붙은 캡션 {}개는 아래로 옮겼습니다");
            below.append(&mut c.paragraphs);
        }
    }
}

// ───────── 그림 ─────────

/// 바이트 앞부분으로 그림 종류를 알아낸다
pub(super) fn sniff(b: &[u8]) -> Option<(&'static str, &'static str)> {
    Some(match b {
        [0x89, b'P', b'N', b'G', ..] => ("image/png", "png"),
        [0xFF, 0xD8, 0xFF, ..] => ("image/jpeg", "jpg"),
        [b'G', b'I', b'F', b'8', ..] => ("image/gif", "gif"),
        [b'B', b'M', ..] => ("image/bmp", "bmp"),
        [b'I', b'I', 42, 0, ..] | [b'M', b'M', 0, 42, ..] => ("image/tiff", "tif"),
        [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P', ..] => ("image/webp", "webp"),
        [0xD7, 0xCD, 0xC6, 0x9A, ..] | [1, 0, 9, 0, ..] => ("image/x-wmf", "wmf"),
        [1, 0, 0, 0, ..] if b.get(40..44) == Some(b" EMF") => ("image/x-emf", "emf"),
        _ => return None,
    })
}

fn collect_pictures(work: &mut Work, source: &Source, images: ImageSource) {
    let mut keys: Vec<String> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    let mut sizes: HashMap<String, (i32, i32)> = HashMap::new();
    fn shape(s: &Shape, f: &mut dyn FnMut(&str, i32, i32)) {
        match &s.kind {
            ShapeKind::Picture { image, .. } => f(image, s.width, s.height),
            ShapeKind::Group { children } => children.iter().for_each(|c| shape(c, f)),
            _ => {}
        }
        if let Some(ShapeFill::Image { image }) = &s.fill {
            f(image, s.width, s.height);
        }
    }
    for s in &work.secs {
        s.each(&mut |p| {
            for i in &p.inlines {
                if let Inline::Shape(sh) = i {
                    shape(sh, &mut |k, w, h| {
                        sizes.entry(k.to_string()).or_insert((w, h));
                        if seen.insert(k.to_string()) {
                            keys.push(k.to_string());
                        }
                    });
                }
            }
        });
    }
    for key in keys {
        let Some(bytes) = picture_bytes(work, source, images, &key) else {
            work.notes.add("그림 {}개는 읽을 수 없어 옮기지 못했습니다");
            continue;
        };
        let Some((mime, ext)) = sniff(&bytes) else {
            work.notes.add("그림 {}개는 읽을 수 없어 옮기지 못했습니다");
            continue;
        };
        if ext == "webp" {
            work.notes.add("WebP 그림 {}개는 받는 프로그램 버전에 따라 보이지 않을 수 있습니다");
        }
        let px = imagesize::blob_size(&bytes).ok().map(|s| (s.width as u32, s.height as u32)).filter(|s| s.0 > 0 && s.1 > 0);
        // 벡터 그림은 놓인 크기(96DPI)로 본다
        let px = px.unwrap_or_else(|| sizes.get(&key).map(|&(w, h)| ((w / 75).max(1) as u32, (h / 75).max(1) as u32)).unwrap_or((100, 100)));
        work.pic_ids.insert(key, work.pics.len());
        work.pics.push(Pic { mime: mime.into(), ext, bytes, px });
    }
}

fn picture_bytes(work: &Work, source: &Source, images: ImageSource, key: &str) -> Option<Vec<u8>> {
    let value = work.doc.images.get(key)?;
    let (_, bytes) = images(value)?;
    if sniff(&bytes).is_some() {
        return Some(bytes);
    }
    // 화면에 보이려고 SVG로 바꿔 둔 WMF · EMF는 원본 파일에서 원래 바이트를 되찾는다
    if let Some(raw) = source.picture(key).filter(|b| sniff(b).is_some()) {
        return Some(raw);
    }
    let emf = emf::from_svg(&bytes)?;
    work.notes.add("차트 · SVG 그림 {}개는 고칠 수 없는 벡터 그림(EMF)으로 옮겼습니다");
    Some(emf)
}
