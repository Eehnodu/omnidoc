//! 문서(워드프로세서) 공통 모델.
//!
//! HWPX · HWP 파서가 이 모델로 변환하고, 프런트엔드는 이 모델만 보고 그린다.
//! 길이 단위는 모두 HWPUNIT (1/7200 인치, 100 = 1pt). 화면에서는 75로 나누면 96DPI 픽셀이 된다.

use serde::Serialize;
use std::collections::{BTreeMap, HashMap};

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FlowDocument {
    pub sections: Vec<Section>,
    pub char_styles: BTreeMap<u32, CharStyle>,
    pub para_styles: BTreeMap<u32, ParaStyle>,
    pub border_fills: BTreeMap<u32, BorderFill>,
    /// 이미지 id → data URL
    pub images: HashMap<String, String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Section {
    pub page: Page,
    pub paragraphs: Vec<Paragraph>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    pub width: i32,
    pub height: i32,
    pub margin: PageMargin,
}

impl Default for Page {
    /// A4 세로, 한글 기본 여백
    fn default() -> Self {
        Self {
            width: 59528,
            height: 84186,
            margin: PageMargin {
                top: 5668,
                bottom: 4252,
                left: 8504,
                right: 8504,
                header: 4252,
                footer: 4252,
            },
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PageMargin {
    pub top: i32,
    pub bottom: i32,
    pub left: i32,
    pub right: i32,
    pub header: i32,
    pub footer: i32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Paragraph {
    pub style: u32,
    /// 첫 글자 묶음의 글자 모양. 빈 문단의 줄 높이 · 글머리표 모양에 쓴다.
    pub char_style: u32,
    /// 이 문단 앞에서 새 쪽을 시작한다.
    pub page_break: bool,
    pub inlines: Vec<Inline>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Inline {
    Text { style: u32, text: String },
    Tab { style: u32 },
    LineBreak,
    Image(Image),
    Table(Table),
    Shape(Shape),
}

/// 그리기 개체: 사각형 · 타원 · 선 · 다각형 · 그림 · 묶음. 글상자는 text가 있는 도형이다.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Shape {
    pub kind: ShapeKind,
    pub width: i32,
    pub height: i32,
    /// 묶음 안에서의 위치 (묶음의 자식일 때만 의미가 있다)
    pub x: i32,
    pub y: i32,
    /// None이면 글자처럼 취급(본문 흐름 안에 놓임)
    pub placement: Option<Placement>,
    pub line: Option<ShapeLine>,
    pub fill: Option<ShapeFill>,
    pub shadow: Option<ShapeShadow>,
    pub text: Option<TextBox>,
    /// 시계 방향 회전 (도)
    pub rotation: f32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum ShapeKind {
    /// radius: 모서리 곡률 (짧은 변 대비 %, 50이면 반원)
    Rect { radius: f32 },
    Ellipse,
    /// 시작 · 끝 점 (도형 크기 대비 비율 0~1)
    Line { x1: f32, y1: f32, x2: f32, y2: f32 },
    /// 꼭짓점들 (도형 크기 대비 비율 0~1)
    Polygon { points: Vec<[f32; 2]>, closed: bool },
    Picture { image: String, clip: Option<Clip> },
    Group { children: Vec<Shape> },
}

/// 본문 흐름 밖에 놓이는 개체의 위치
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Placement {
    pub horz_rel: RelTo,
    pub vert_rel: RelTo,
    pub horz_align: PosAlign,
    pub vert_align: PosAlign,
    /// 기준 위치에서의 거리 (HWPUNIT)
    pub x: i32,
    pub y: i32,
    pub wrap: TextWrap,
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum RelTo {
    /// 종이 전체
    Paper,
    /// 쪽 (본문 영역)
    Page,
    Column,
    Para,
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum PosAlign {
    Start,
    Center,
    End,
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum TextWrap {
    /// 어울림 (글이 옆으로 흐름)
    Square,
    /// 자리 차지 (위아래로만 글)
    TopAndBottom,
    /// 글 뒤로
    BehindText,
    /// 글 앞으로
    InFrontOfText,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShapeLine {
    pub color: String,
    /// 선 굵기 (HWPUNIT)
    pub width: i32,
    pub style: BorderStyle,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum ShapeFill {
    Color { color: String, opacity: f32 },
    Gradient { colors: Vec<String>, angle: i32 },
    Image { image: String },
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShapeShadow {
    pub color: String,
    /// 그림자 위치 (HWPUNIT)
    pub x: i32,
    pub y: i32,
    pub opacity: f32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TextBox {
    pub paragraphs: Vec<Paragraph>,
    /// 위 · 오른쪽 · 아래 · 왼쪽 안쪽 여백
    pub padding: [i32; 4],
    pub v_align: VAlign,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Image {
    pub id: String,
    pub width: i32,
    pub height: i32,
    /// 잘라 낸 영역 (원본 대비 비율 0~1). 자르지 않았으면 None.
    pub clip: Option<Clip>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Clip {
    pub left: f32,
    pub top: f32,
    pub right: f32,
    pub bottom: f32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Table {
    pub width: i32,
    pub col_widths: Vec<i32>,
    pub border_fill: Option<u32>,
    pub rows: Vec<Vec<Cell>>,
    /// 쪽이 넘어갈 때 다시 그릴 머리글 행 수 (표 머리글 반복이 꺼져 있으면 0)
    pub repeat_rows: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Cell {
    pub col_span: u32,
    pub row_span: u32,
    pub width: i32,
    pub height: i32,
    pub border_fill: Option<u32>,
    pub v_align: VAlign,
    /// 위 · 오른쪽 · 아래 · 왼쪽 안쪽 여백
    pub padding: [i32; 4],
    pub paragraphs: Vec<Paragraph>,
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum VAlign {
    Top,
    Middle,
    Bottom,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CharStyle {
    /// 글자 크기 (pt)
    pub size: f32,
    pub color: String,
    /// 글자 배경(형광펜) 색
    pub shade: Option<String>,
    pub bold: bool,
    pub italic: bool,
    pub underline: bool,
    pub strike: bool,
    pub superscript: bool,
    pub subscript: bool,
    /// 자간 (글자 크기 대비 %)
    pub letter_spacing: i32,
    /// 앞쪽이 우선. 영문 글꼴, 한글 글꼴 순.
    pub fonts: Vec<String>,
    pub serif: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ParaStyle {
    pub align: Align,
    /// 첫 줄 들여쓰기(+) · 내어쓰기(-)
    pub indent: i32,
    pub left: i32,
    pub right: i32,
    pub before: i32,
    pub after: i32,
    pub line_spacing: LineSpacing,
    pub page_break_before: bool,
    /// 글머리표 문자
    pub bullet: Option<String>,
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Align {
    Left,
    Right,
    Center,
    Justify,
    Distribute,
}

#[derive(Debug, Serialize)]
#[serde(tag = "kind", content = "value", rename_all = "camelCase")]
pub enum LineSpacing {
    /// 글자 크기 대비 %
    Percent(i32),
    /// 고정 줄 높이 (HWPUNIT)
    Fixed(i32),
    /// 줄과 줄 사이 여백 (HWPUNIT)
    BetweenLines(i32),
    /// 최소 줄 높이 (HWPUNIT)
    AtLeast(i32),
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BorderFill {
    pub left: Option<Border>,
    pub right: Option<Border>,
    pub top: Option<Border>,
    pub bottom: Option<Border>,
    pub background: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Border {
    pub style: BorderStyle,
    /// 선 굵기 (mm)
    pub width: f32,
    pub color: String,
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum BorderStyle {
    Solid,
    Dashed,
    Dotted,
    Double,
}
