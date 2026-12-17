//! 본 제품은 한글과컴퓨터의 글 문서 파일(.hwp) 공개 문서를 참고하여 개발하였습니다.
//!
//! 변환 시험: 읽기 → 바꾸기 → 다시 읽기로 글 · 표 모양 · 그림 · 글자 모양 · 정렬 · 쪽 설정이 그대로인지 본다.
//! 견주는 문서는 저장소 표본(test_file 의 sample.* · hwp-rs/*.hwp)과 시험 안에서 만든 문서(fixture)뿐이다.

use super::fixture::{self, para};
use super::*;
use crate::formats::{docx, hwp, hwpx};
use std::io::Cursor;
use std::path::PathBuf;

pub(super) fn root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..")
}

fn images(v: &str) -> Option<(String, Vec<u8>)> {
    crate::images::bytes_of(v)
}

/// 바이트에서 읽기 (원본 바이트를 앱처럼 보관해 둔다)
pub(super) fn read(bytes: Vec<u8>, target: Target) -> FlowDocument {
    let mut doc = match target {
        Target::Hwp => hwp::read_from(Cursor::new(bytes.as_slice())),
        Target::Hwpx => hwpx::read_from(Cursor::new(bytes.as_slice())),
        Target::Docx => docx::read_from(Cursor::new(bytes.as_slice())),
    }
    .unwrap_or_else(|e| panic!("{target:?} 다시 읽기 실패: {e}"));
    doc.source = Some(crate::packages::keep(bytes));
    doc
}

pub(super) fn load(name: &str) -> (FlowDocument, Target) {
    let path = root().join("test_file").join(name);
    let bytes = std::fs::read(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
    let target = match path.extension().and_then(|e| e.to_str()) {
        Some("hwp") => Target::Hwp,
        Some("hwpx") => Target::Hwpx,
        _ => Target::Docx,
    };
    (read(bytes, target), target)
}

/// 바꾸고, 형식 검사기로 짜임을 본다
pub(super) fn run(doc: &FlowDocument, target: Target) -> (Vec<u8>, Vec<String>) {
    let (bytes, notes) = convert(doc, target, &images).unwrap_or_else(|e| panic!("{target:?}로 바꾸기 실패: {e}"));
    match target {
        Target::Hwp => {
            if let Err(e) = check::hwp(&bytes) {
                panic!("HWP 짜임 검사 실패:\n{}", e.join("\n"));
            }
        }
        Target::Hwpx => {
            if let Err(e) = check::hwpx(&bytes) {
                panic!("HWPX 짜임 검사 실패:\n{}", e.join("\n"));
            }
        }
        Target::Docx => {}
    }
    (bytes, notes)
}

// ───── 견줄 요약 ─────

#[derive(Debug, Default, PartialEq)]
pub(super) struct Digest {
    /// 빈 문단을 뺀 문단 글 (본문 · 표 칸 · 글상자 순서대로)
    pub texts: Vec<String>,
    /// (행 수, 열 수, 칸마다 (행, 열, 행 걸침, 열 걸침, 배경))
    pub tables: Vec<(usize, usize, Vec<(usize, usize, u32, u32, String)>)>,
    /// 그림 바이트의 지문 (정렬)
    pub pictures: Vec<(usize, u64)>,
    /// 공백이 아닌 글자마다 글자 모양 (굵게 · 기울임 · 크기 · 색 · 글꼴 · 밑줄 · 취소선 · 위/아래 첨자 · 장평 · 자간 · 형광펜)
    pub chars: Vec<String>,
    /// 글이 있는 문단의 정렬
    pub aligns: Vec<String>,
    /// 글이 있는 문단의 (줄 간격 종류, 값, 첫 줄 시작, 둘째 줄부터 시작, 오른쪽 여백)
    pub spacing: Vec<(char, i32, i32, i32, i32)>,
    /// 글이 있는 문단의 번호 · 글머리표
    pub lists: Vec<String>,
    /// 구역마다 (너비, 높이, 왼, 오른, 위, 아래, 머리, 꼬리)
    pub pages: Vec<[i32; 8]>,
    /// 구역마다 단 수
    pub columns: Vec<u32>,
    pub headers: Vec<String>,
    pub footers: Vec<String>,
    /// 각주 "fn:" · 미주 "en:"
    pub notes: Vec<String>,
    pub links: Vec<String>,
    /// 그리기 개체 (종류, 너비, 높이, 글자처럼, 선 색, 채우기 색)
    pub shapes: Vec<String>,
    pub equations: usize,
    /// 칸마다 (안 여백, 아래 테두리)
    pub cells: Vec<String>,
    /// 글이 있는 문단의 탭 위치
    pub tabs: Vec<String>,
    /// 구역마다 쪽 번호가 있는가 (위치 지정 또는 머리말 · 꼬리말 안 쪽 번호 필드)
    pub page_numbers: Vec<bool>,
}

fn hash(b: &[u8]) -> u64 {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    b.hash(&mut h);
    h.finish()
}

pub(super) fn text_of(p: &Paragraph) -> String {
    let mut s = String::new();
    for i in &p.inlines {
        match i {
            Inline::Text { text, .. } => s.push_str(text),
            Inline::Tab { .. } => s.push('\t'),
            Inline::LineBreak => s.push('\n'),
            _ => {}
        }
    }
    s
}

fn paras_text(ps: &[Paragraph]) -> String {
    let mut out = Vec::new();
    each_paragraph(ps, &mut |p| {
        let t = text_of(p);
        if !t.trim().is_empty() {
            out.push(t.trim().to_string());
        }
    });
    out.join("/")
}

/// 쪽 번호 꾸밈("-  -")처럼 글자 없이 기호만 있는 머리말 · 꼬리말 조각은 뺀다 (Word 로 갈 때 쪽 번호를 꼬리말 글로 옮긴다)
fn hf_text(ps: &[Paragraph]) -> String {
    paras_text(ps).split('/').filter(|t| t.chars().any(|c| c.is_alphanumeric())).collect::<Vec<_>>().join("/")
}

pub(super) fn digest(doc: &FlowDocument, fmt: Target) -> Digest {
    let mut d = Digest::default();
    for s in &doc.sections {
        let m = &s.page.margin;
        d.pages.push([s.page.width, s.page.height, m.left, m.right, m.top, m.bottom, m.header, m.footer]);
        d.columns.push(s.columns.as_ref().map(|c| c.count).unwrap_or(1));
        for h in &s.headers {
            let t = hf_text(&h.paragraphs);
            if !t.is_empty() {
                d.headers.push(t);
            }
        }
        for h in &s.footers {
            let t = hf_text(&h.paragraphs);
            if !t.is_empty() {
                d.footers.push(t);
            }
        }
        let mut field = false;
        for h in s.headers.iter().chain(&s.footers) {
            each_paragraph(&h.paragraphs, &mut |p| field |= p.inlines.iter().any(|i| matches!(i, Inline::AutoNumber { kind: AutoNumberKind::Page, .. })));
        }
        d.page_numbers.push(s.page_number.is_some() || field);
        walk(&s.paragraphs, doc, fmt, &mut d);
    }
    d.pictures.sort();
    d.headers.dedup();
    d.footers.dedup();
    d
}

fn spacing_of(s: &ParaStyle, fmt: Target) -> (char, i32, i32, i32, i32) {
    let (kind, v) = match s.line_spacing {
        LineSpacing::Percent(v) => ('%', v),
        LineSpacing::Multiple(v) => ('%', layout::percent_of(v)),
        LineSpacing::Fixed(v) => ('=', v),
        LineSpacing::AtLeast(v) => ('>', v),
        LineSpacing::BetweenLines(v) => ('+', v),
    };
    // 첫 줄 · 둘째 줄부터의 시작 자리 (한글은 내어쓰기면 첫 줄이 왼쪽 여백, Word 는 둘째 줄이 왼쪽 여백)
    let (first, rest) = if fmt == Target::Docx { (s.left + s.indent, s.left) } else { (s.left + s.indent.max(0), s.left + (-s.indent).max(0)) };
    (kind, v, first, rest, s.right)
}

fn walk(ps: &[Paragraph], doc: &FlowDocument, fmt: Target, d: &mut Digest) {
    for p in ps {
        let t = text_of(p);
        let style = doc.para_styles.get(&p.style);
        if !t.trim().is_empty() {
            d.texts.push(t.trim().to_string());
            d.aligns.push(style.map(|s| format!("{:?}", s.align)).unwrap_or_default());
            let label = style.and_then(|s| s.bullet.clone()).or_else(|| p.marker.clone()).unwrap_or_default();
            let mut spacing = style.map(|s| spacing_of(s, fmt)).unwrap_or(('?', 0, 0, 0, 0));
            // 번호 문단의 둘째 줄 자리는 번호 너비만큼 저절로 들어간다 (한글 자동 내어쓰기 = Word 내어쓰기)
            if !label.is_empty() {
                spacing.3 = 0;
            }
            d.spacing.push(spacing);
            // Word 는 번호 뒤 탭 · 빈칸을 번호 글에 붙여 읽는다
            d.lists.push(label.trim_end().to_string());
            d.tabs.push(style.map(|s| s.tabs.iter().map(|t| format!("{}{:?}", (t.pos + 25) / 50, t.kind)).collect::<Vec<_>>().join(",")).unwrap_or_default());
        }
        for i in &p.inlines {
            match i {
                Inline::Text { style, text, link, mark } => {
                    if let Some(l) = link {
                        if d.links.last() != Some(l) {
                            d.links.push(l.clone());
                        }
                    }
                    let Some(s) = doc.char_styles.get(style) else { continue };
                    for c in text.chars().filter(|c| !c.is_whitespace()) {
                        let font = if layout::is_wide(c) { s.fonts.last() } else { s.fonts.first() };
                        d.chars.push(format!(
                            "{c} b{} i{} {} {} {} u{} s{} ^{} _{} r{} l{} m{}",
                            s.bold as u8,
                            s.italic as u8,
                            (s.size * 10.0).round() as i32,
                            s.color.to_ascii_uppercase(),
                            font.cloned().unwrap_or_default(),
                            s.underline as u8,
                            s.strike as u8,
                            s.superscript as u8,
                            s.subscript as u8,
                            s.ratio,
                            s.letter_spacing,
                            mark.as_deref().unwrap_or("").to_ascii_uppercase()
                        ));
                    }
                }
                Inline::Table(t) => {
                    let (cols, at) = cell_columns(t);
                    let mut cells = Vec::new();
                    for (r, row) in t.rows.iter().enumerate() {
                        for (k, c) in row.iter().enumerate() {
                            let bg = c.border_fill.and_then(|f| doc.border_fills.get(&f)).and_then(|f| f.background.clone()).unwrap_or_default();
                            cells.push((r, at[r][k], c.row_span, c.col_span, bg.to_ascii_uppercase()));
                        }
                    }
                    d.tables.push((t.rows.len(), cols, cells));
                    for c in t.rows.iter().flatten() {
                        let bottom = c.border_fill.and_then(|f| doc.border_fills.get(&f)).and_then(|f| f.bottom.as_ref()).map(|b| format!("{:?} {}", b.style, b.color.to_ascii_uppercase())).unwrap_or_default();
                        d.cells.push(format!("{:?} {bottom}", c.padding.map(|v| (v + 2) / 5)));
                    }
                    for c in t.rows.iter().flatten() {
                        walk(&c.paragraphs, doc, fmt, d);
                    }
                }
                Inline::Shape(s) => shape(s, doc, fmt, d),
                Inline::Note { paragraphs, endnote, .. } => d.notes.push(format!("{}:{}", if *endnote { "en" } else { "fn" }, paras_text(paragraphs))),
                Inline::Equation(_) => d.equations += 1,
                _ => {}
            }
        }
    }
}

fn shape(s: &Shape, doc: &FlowDocument, fmt: Target, d: &mut Digest) {
    let kind = match &s.kind {
        ShapeKind::Picture { image, .. } => {
            if let Some((_, b)) = doc.images.get(image).and_then(|v| images(v)) {
                d.pictures.push((b.len(), hash(&b)));
            }
            "pic"
        }
        ShapeKind::Group { children } => {
            children.iter().for_each(|c| shape(c, doc, fmt, d));
            "group"
        }
        ShapeKind::Rect { .. } => "rect",
        ShapeKind::Ellipse => "ellipse",
        ShapeKind::Line { .. } => "line",
        ShapeKind::Polygon { .. } => "polygon",
    };
    let fill = match &s.fill {
        Some(ShapeFill::Color { color, .. }) => color.to_ascii_uppercase(),
        Some(ShapeFill::Gradient { .. }) => "gradient".into(),
        Some(ShapeFill::Image { .. }) => "image".into(),
        None => String::new(),
    };
    let line = s.line.as_ref().map(|l| l.color.to_ascii_uppercase()).unwrap_or_default();
    // 크기는 Word 의 EMU 반올림으로 몇 단위 어긋날 수 있어 50 단위로 본다
    d.shapes.push(format!("{kind} {}x{} inline{} {line} {fill}", (s.width + 25) / 50, (s.height + 25) / 50, s.placement.is_none() as u8));
    if let Some(t) = &s.text {
        walk(&t.paragraphs, doc, fmt, d);
    }
}

/// 두 요약의 다른 곳 (같으면 빈 목록). tol: 쪽 · 여백 · 줄 간격 값에 허용할 차이 (Word 의 1/20pt 반올림)
pub(super) fn differences(a: &Digest, b: &Digest, tol: i32) -> Vec<String> {
    let mut out = Vec::new();
    let mut cmp = |name: &str, x: String, y: String| {
        if x != y {
            out.push(format!("{name}:\n  전 {x}\n  후 {y}"));
        }
    };
    cmp("글", format!("{:?}", a.texts), format!("{:?}", b.texts));
    cmp("표", format!("{:?}", a.tables), format!("{:?}", b.tables));
    cmp("그림", format!("{:?}", a.pictures), format!("{:?}", b.pictures));
    if a.chars != b.chars {
        let at = a.chars.iter().zip(&b.chars).position(|(x, y)| x != y).unwrap_or(a.chars.len().min(b.chars.len()));
        cmp("글자 모양", format!("{} 글자, {}번째 {:?}", a.chars.len(), at, a.chars.get(at)), format!("{} 글자, {:?}", b.chars.len(), b.chars.get(at)));
    }
    cmp("정렬", format!("{:?}", a.aligns), format!("{:?}", b.aligns));
    let close = |x: i32, y: i32, t: i32| (x - y).abs() <= t;
    let spacing_same = a.spacing.len() == b.spacing.len()
        && a.spacing.iter().zip(&b.spacing).all(|(x, y)| {
            // Word 에는 "줄 사이 여백" 방식이 없어 최소 줄 간격으로 옮긴다 (알림)
            let between = tol > 0 && (x.0 == '+') != (y.0 == '+') && (x.0 == '>' || y.0 == '>');
            (between || (x.0 == y.0 && close(x.1, y.1, if x.0 == '%' { 2 } else { tol }))) && close(x.2, y.2, tol) && close(x.3, y.3, tol) && close(x.4, y.4, tol)
        });
    if !spacing_same {
        cmp("줄 간격 · 들여쓰기", format!("{:?}", a.spacing), format!("{:?}", b.spacing));
    }
    cmp("목록", format!("{:?}", a.lists), format!("{:?}", b.lists));
    let pages_same = a.pages.len() == b.pages.len() && a.pages.iter().zip(&b.pages).all(|(x, y)| x.iter().zip(y).all(|(p, q)| close(*p, *q, tol)));
    if !pages_same {
        cmp("쪽", format!("{:?}", a.pages), format!("{:?}", b.pages));
    }
    cmp("단", format!("{:?}", a.columns), format!("{:?}", b.columns));
    cmp("머리말", format!("{:?}", a.headers), format!("{:?}", b.headers));
    cmp("꼬리말", format!("{:?}", a.footers), format!("{:?}", b.footers));
    cmp("주석", format!("{:?}", a.notes), format!("{:?}", b.notes));
    cmp("링크", format!("{:?}", a.links), format!("{:?}", b.links));
    cmp("개체", format!("{:?}", a.shapes), format!("{:?}", b.shapes));
    cmp("수식", format!("{}", a.equations), format!("{}", b.equations));
    cmp("칸", format!("{:?}", a.cells), format!("{:?}", b.cells));
    cmp("탭", format!("{:?}", a.tabs), format!("{:?}", b.tabs));
    cmp("쪽 번호", format!("{:?}", a.page_numbers), format!("{:?}", b.page_numbers));
    out
}

fn tolerance(a: Target, b: Target) -> i32 {
    if a == Target::Docx || b == Target::Docx { 5 } else { 0 }
}

const ALL: [Target; 3] = [Target::Hwp, Target::Hwpx, Target::Docx];

/// doc(fmt 형식에서 읽은 것)을 다른 두 형식으로 바꿔 다시 읽고 견준다. 다른 곳을 모아 돌려준다.
fn other_directions(name: &str, doc: &FlowDocument, fmt: Target, skip: &dyn Fn(Target, &str) -> bool) -> Vec<String> {
    let before = digest(doc, fmt);
    let mut problems = Vec::new();
    for to in ALL.into_iter().filter(|t| *t != fmt) {
        let (bytes, notes) = run(doc, to);
        let back = read(bytes, to);
        let diff: Vec<String> = differences(&before, &digest(&back, to), tolerance(fmt, to)).into_iter().filter(|d| !skip(to, d)).collect();
        eprintln!("== {name} ({fmt:?}) → {to:?}: 알림 {notes:?}{}", if diff.is_empty() { " / 같음".to_string() } else { format!("\n{}", diff.join("\n")) });
        problems.extend(diff.into_iter().map(|d| format!("{name} {fmt:?}→{to:?} {d}")));
    }
    problems
}

// ───── 시험 ─────

/// 시험 안에서 만든 문서: 각 형식으로 만든 뒤, 그것을 나머지 두 형식으로 바꿔 견준다 (여섯 방향 모두)
#[test]
fn convert_rich_document_six_directions() {
    let rich = fixture::rich();
    let mut problems = Vec::new();
    for from in ALL {
        let (bytes, notes) = run(&rich, from);
        let expected: Vec<String> = match from {
            Target::Docx => vec!["주석 번호 2개는 Word 방식(위 첨자 숫자)으로 바꿨습니다".into(), "줄 사이 여백으로 정한 줄 간격 1곳은 최소 줄 간격으로 바꿨습니다".into()],
            _ => vec![],
        };
        assert_eq!(notes, expected, "{from:?}: 알림");
        let doc = read(bytes, from);
        let d = digest(&doc, from);
        // 시험 문서의 내용이 처음 형식에 다 들어갔는지 (빈 요약끼리 견주지 않게)
        assert_eq!(d.pages.len(), 2, "{from:?} 구역");
        assert_eq!(d.columns, vec![1, 2], "{from:?} 단");
        assert_eq!(d.tables.len(), 1, "{from:?} 표");
        assert_eq!(d.tables[0].2.len(), 7, "{from:?} 표 칸");
        assert_eq!(d.pictures.len(), 1, "{from:?} 그림");
        assert_eq!(d.notes, vec!["fn:각주 내용", "en:미주 내용"], "{from:?} 주석");
        assert_eq!(d.links, vec!["https://example.com/a?b=1"], "{from:?} 링크");
        assert_eq!(d.headers, vec!["머리말 Header", "둘째 구역 머리말"], "{from:?} 머리말");
        assert_eq!(d.footers, vec!["꼬리말 Footer"], "{from:?} 꼬리말");
        assert_eq!(d.equations, 1, "{from:?} 수식");
        assert_eq!(d.page_numbers, vec![true, true], "{from:?} 쪽 번호");
        assert!(d.tabs.iter().any(|t| t == "400Right"), "{from:?} 탭 {:?}", d.tabs);
        assert!(d.cells.iter().any(|c| c.ends_with("Double #1F4E79")), "{from:?} 칸 테두리 {:?}", d.cells);
        assert_eq!(&d.lists[3..7], &["1.", "a)", "2.", "●"], "{from:?} 목록");
        assert!(d.chars.iter().any(|c| c.starts_with("형") && c.ends_with("m#FFFF00")), "{from:?} 형광펜");
        assert!(d.chars.iter().any(|c| c.starts_with("위") && c.contains("^1")), "{from:?} 위 첨자");
        assert!(d.chars.iter().any(|c| c.starts_with("아") && c.contains("_1")), "{from:?} 아래 첨자");
        assert!(d.chars.iter().any(|c| c.starts_with("장") && c.contains("r80 l10")), "{from:?} 장평 · 자간");
        assert!(d.shapes.iter().any(|s| s.starts_with("rect") && s.contains("#DEEBF7")), "{from:?} 글상자 {:?}", d.shapes);
        problems.extend(other_directions("rich", &doc, from, &|_, _| false));
    }
    assert!(problems.is_empty(), "다른 곳:\n{}", problems.join("\n"));
}

/// 저장소 표본: 원래 형식에서 나머지 두 형식으로
#[test]
fn convert_samples_to_other_formats() {
    let mut problems = Vec::new();
    let mut names = vec!["sample.hwpx".to_string(), "sample.docx".to_string()];
    names.extend(HWP_SAMPLES.iter().map(|n| format!("hwp-rs/{n}.hwp")));
    for name in &names {
        let (doc, fmt) = load(name);
        // docx 읽기가 도형의 그림 채우기(blipFill)를 읽지 않는다 (쓰기는 한다 · Word 로 확인)
        let reader_gap = |to: Target, d: &str| to == Target::Docx && d.starts_with("개체") && d.contains(" image\"]");
        problems.extend(other_directions(name, &doc, fmt, &reader_gap));
    }
    assert!(problems.is_empty(), "다른 곳:\n{}", problems.join("\n"));
}

const HWP_SAMPLES: [&str; 8] = ["hello_world", "draw_text", "group_with_draw_text", "color_fill", "image_fill", "shadow", "outline", "gradation_fill"];

/// 검사기 규칙이 한글이 만든 파일에서도 맞는지
#[test]
fn checkers_accept_hancom_files() {
    for name in HWP_SAMPLES {
        let bytes = std::fs::read(root().join("test_file/hwp-rs").join(format!("{name}.hwp"))).unwrap();
        if let Err(e) = check::hwp(&bytes) {
            panic!("{name}: {}", e.join("\n"));
        }
    }
    let bytes = std::fs::read(root().join("test_file/sample.hwpx")).unwrap();
    check::hwpx(&bytes).unwrap_or_else(|e| panic!("sample.hwpx: {}", e.join("\n")));
}

/// 같은 내용을 새로 쓴 HWP 의 레코드 짜임(종류 · 수준 순서)과 고정 크기 레코드가 한글이 만든 표본과 같은지
#[test]
fn hwp_records_follow_hancom_samples() {
    for name in HWP_SAMPLES {
        let bytes = std::fs::read(root().join("test_file/hwp-rs").join(format!("{name}.hwp"))).unwrap();
        let theirs = check::hwp(&bytes).unwrap();
        let (doc, _) = load(&format!("hwp-rs/{name}.hwp"));
        let (ours, _) = run(&doc, Target::Hwp);
        let ours = check::hwp(&ours).unwrap();
        assert_eq!(theirs.shape, ours.shape, "{name}: 레코드 짜임");
        assert_eq!(theirs.controls, ours.controls, "{name}: 컨트롤");
        // 문단 머리 · 용지 · 각주 모양 · 쪽 테두리 · 표 · 사각형 (같은 크기여야 한다. 줄 배치는 문단마다 첫 줄만 적으므로 견주지 않는다)
        for tag in [0x42u16, 0x49, 0x4A, 0x4B, 0x4D, 0x4F] {
            assert_eq!(theirs.sizes.get(&tag), ours.sizes.get(&tag), "{name}: 레코드 {tag:#x} 크기");
        }
        // 표 칸 · 글상자 목록 머리 (묶음 안 글상자는 한글이 12바이트를 더 적는다)
        if name != "group_with_draw_text" {
            assert_eq!(theirs.sizes.get(&0x48), ours.sizes.get(&0x48), "{name}: 목록 머리 크기");
        }
    }
}

#[test]
fn convert_empty_document() {
    let mut doc = FlowDocument::default();
    doc.char_styles.insert(0, fixture::char_style(10.0, "#000000", &[]));
    doc.para_styles.insert(0, plain_para(Align::Justify, LineSpacing::Percent(160)));
    doc.sections.push(fixture::section(Page::default(), vec![para(0, 0, vec![])]));
    for to in ALL {
        let (bytes, notes) = run(&doc, to);
        assert!(notes.is_empty(), "{to:?} {notes:?}");
        let back = read(bytes, to);
        assert_eq!(back.sections.len(), 1);
        let d = digest(&back, to);
        assert!(d.texts.is_empty() && d.tables.is_empty() && d.pictures.is_empty(), "{to:?} {d:?}");
        // 빈 문서를 다시 다른 형식으로
        for again in ALL.into_iter().filter(|t| *t != to) {
            let (b, _) = run(&back, again);
            assert_eq!(read(b, again).sections.len(), 1);
        }
    }
    // 구역이 없는 모델은 거절한다
    assert!(convert(&FlowDocument::default(), Target::Hwp, &images).is_err());
}

#[test]
fn convert_refuses_copy_protected() {
    let mut doc = fixture::rich();
    doc.copy_protected = true;
    for to in ALL {
        assert!(convert(&doc, to, &images).is_err());
    }
}

/// 옮기지 못한 것은 알림으로 묶어 센다
#[test]
fn notes_are_grouped_with_counts() {
    let mut doc = fixture::rich();
    let memo = || Inline::Hidden { src: Src { part: 0, start: 0, end: 0 }, show: Some(Shown::Comment { author: "a".into(), text: "memo".into(), date: None }) };
    doc.sections[0].paragraphs[1].inlines.extend([memo(), memo(), memo()]);
    for to in ALL {
        let (_, notes) = run(&doc, to);
        assert!(notes.contains(&"메모 3개는 옮기지 않았습니다".to_string()), "{to:?} {notes:?}");
    }
}

/// 두 번 건너도 남는지 (HWP → DOCX → HWPX 등)
#[test]
fn convert_twice_keeps_content() {
    let (b, _) = run(&fixture::rich(), Target::Hwp);
    let first = digest(&read(b.clone(), Target::Hwp), Target::Hwp);
    for path in [[Target::Docx, Target::Hwpx], [Target::Hwpx, Target::Docx], [Target::Docx, Target::Hwp], [Target::Hwpx, Target::Hwp]] {
        let mut doc = read(b.clone(), Target::Hwp);
        let mut fmt = Target::Hwp;
        for to in path {
            let (x, _) = run(&doc, to);
            doc = read(x, to);
            fmt = to;
        }
        let diff = differences(&first, &digest(&doc, fmt), 10);
        assert!(diff.is_empty(), "HWP → {path:?}:\n{}", diff.join("\n"));
    }
}

/// Word 로 열어 견줄 값: 본문(표 밖) 글 문단, 본문 표 수, 본문 그림 수, 구역마다 쪽 크기(pt)
fn expectation(doc: &FlowDocument) -> serde_json::Value {
    fn norm(t: &str) -> String {
        t.replace('\n', "\u{b}").trim().to_string()
    }
    fn pictures(ps: &[Paragraph]) -> usize {
        fn shape(s: &Shape) -> usize {
            match &s.kind {
                ShapeKind::Picture { .. } => 1,
                ShapeKind::Group { children } => children.iter().map(shape).sum(),
                _ => 0,
            }
        }
        ps.iter()
            .flat_map(|p| &p.inlines)
            .map(|i| match i {
                Inline::Shape(s) => shape(s),
                Inline::Table(t) => t.rows.iter().flatten().map(|c| pictures(&c.paragraphs)).sum(),
                _ => 0,
            })
            .sum()
    }
    let mut texts = Vec::new();
    let mut tables = 0;
    let mut pics = 0;
    let mut pages = Vec::new();
    for s in &doc.sections {
        for p in &s.paragraphs {
            let t = norm(&text_of(p));
            if !t.is_empty() {
                texts.push(t);
            }
            tables += p.inlines.iter().filter(|i| matches!(i, Inline::Table(_))).count();
        }
        pics += pictures(&s.paragraphs);
        pages.push([s.page.width as f64 / 100.0, s.page.height as f64 / 100.0]);
    }
    serde_json::json!({ "texts": texts, "tables": tables, "pictures": pics, "pages": pages })
}

fn write_docx(dir: &std::path::Path, name: &str, bytes: &[u8], source: &FlowDocument) {
    std::fs::write(dir.join(name), bytes).unwrap();
    std::fs::write(dir.join(format!("{name}.expect.json")), expectation(source).to_string()).unwrap();
}

/// Word · 한글로 열어 볼 파일을 내보낸다: OMNIDOC_EXPORT=폴더 (OMNIDOC_WORD_DOCX=Word 가 만든 docx 가 있으면 그것을 HWP · HWPX 로 갔다 오게 한다)
/// docx 마다 옆에 <이름>.expect.json (바꾸기 전 모델에서 셈한 값)을 둔다.
#[test]
#[ignore]
fn export_for_real_apps() {
    let Ok(dir) = std::env::var("OMNIDOC_EXPORT") else { return };
    let dir = PathBuf::from(dir);
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("pic.png"), fixture::png(16, 12, 7)).unwrap();
    let rich = fixture::rich();
    for to in ALL {
        let (b, _) = run(&rich, to);
        if to == Target::Docx {
            write_docx(&dir, "rich.docx", &b, &rich);
        } else {
            std::fs::write(dir.join(format!("rich.{}", ext(to))), &b).unwrap();
        }
        let doc = read(b, to);
        for again in ALL.into_iter().filter(|t| *t != to) {
            let (b2, _) = run(&doc, again);
            let name = format!("rich_{}_to.{}", ext(to), ext(again));
            if again == Target::Docx {
                write_docx(&dir, &name, &b2, &doc);
            } else {
                std::fs::write(dir.join(name), &b2).unwrap();
            }
        }
    }
    let mut names = vec!["sample.hwpx".to_string(), "sample.docx".to_string()];
    names.extend(HWP_SAMPLES.iter().map(|n| format!("hwp-rs/{n}.hwp")));
    for name in &names {
        let (doc, fmt) = load(name);
        let stem = name.rsplit('/').next().unwrap().replace('.', "_");
        for to in ALL.into_iter().filter(|t| *t != fmt) {
            let (b, _) = run(&doc, to);
            let out = format!("{stem}_to.{}", ext(to));
            if to == Target::Docx {
                write_docx(&dir, &out, &b, &doc);
            } else {
                std::fs::write(dir.join(out), &b).unwrap();
            }
        }
    }
    if let Ok(word) = std::env::var("OMNIDOC_WORD_DOCX") {
        let bytes = std::fs::read(&word).unwrap();
        let doc = read(bytes, Target::Docx);
        std::fs::write(dir.join("word.docx.expect.json"), expectation(&doc).to_string()).unwrap();
        let before = digest(&doc, Target::Docx);
        for mid in [Target::Hwp, Target::Hwpx] {
            let (b, notes) = run(&doc, mid);
            std::fs::write(dir.join(format!("word_to.{}", ext(mid))), &b).unwrap();
            let m = read(b, mid);
            eprintln!("== Word docx → {mid:?}: 알림 {notes:?}\n{}", differences(&before, &digest(&m, mid), 5).join("\n"));
            let (b2, notes2) = run(&m, Target::Docx);
            write_docx(&dir, &format!("word_{}_back.docx", ext(mid)), &b2, &doc);
            let back = read(b2, Target::Docx);
            eprintln!("== Word docx → {mid:?} → docx: 알림 {notes2:?}\n{}", differences(&before, &digest(&back, Target::Docx), 5).join("\n"));
        }
    }
}

fn ext(t: Target) -> &'static str {
    match t {
        Target::Hwp => "hwp",
        Target::Hwpx => "hwpx",
        Target::Docx => "docx",
    }
}
