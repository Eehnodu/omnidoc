//! 문서(워드프로세서) 공통 모델.
//!
//! HWPX · HWP 파서가 이 모델로 변환하고, 프런트엔드는 이 모델만 보고 그린다.
//! 길이 단위는 모두 HWPUNIT (1/7200 인치, 100 = 1pt). 화면에서는 75로 나누면 96DPI 픽셀이 된다.

use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};

/// 원본 파일 안 XML 조각의 위치 (저장할 때 고치지 않은 부분을 그대로 옮겨 쓰는 데 쓴다)
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Src {
    /// 0 = header.xml, 1.. = 구역 파일 (구역 번호 + 1)
    pub part: u32,
    /// 바이트 범위 [start, end)
    pub start: u32,
    pub end: u32,
}

pub const HEADER_PART: u32 = 0;

fn is_false(v: &bool) -> bool {
    !*v
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FlowDocument {
    pub sections: Vec<Section>,
    pub char_styles: BTreeMap<u32, CharStyle>,
    pub para_styles: BTreeMap<u32, ParaStyle>,
    pub border_fills: BTreeMap<u32, BorderFill>,
    /// 이미지 id → data URL
    pub images: HashMap<String, String>,
    /// 작성자가 복사를 막아 둔 문서 (배포용 문서)
    pub copy_protected: bool,
    /// 저장할 때 쓸 원본 패키지 (Rust 쪽 보관소 번호). 원본 위치를 모르는 문서는 None.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<u64>,
    /// 기본 탭 간격 (HWPUNIT, 없으면 한글 기본 40pt)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_tab: Option<i32>,
    /// 본문 각주 번호 뒤 글자 (없으면 한글처럼 ")", Word는 빈 글자)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note_suffix: Option<String>,
    /// 문단 번호 · 글머리표 목록 정의 (목록 id → 수준들). 문단 모양의 list가 가리킨다.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub lists: BTreeMap<String, ListDef>,
}

/// 문단 번호 목록 한 벌 (수준 0부터)
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListDef {
    pub levels: Vec<ListLevel>,
}

/// 목록 한 수준
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListLevel {
    /// 번호 글자 틀: "%1." 처럼 %n 자리에 n수준 번호가 들어간다 (글머리표면 그 글자)
    pub text: String,
    /// 이 수준 번호 모양 (None이면 번호를 쓰지 않는다: 글머리표 · 번호 없음)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub format: Option<NumberFormat>,
    pub start: u32,
    /// 다시 세기 시작하는 윗수준 (1부터, 0이면 다시 세지 않는다). None이면 윗수준이 셀 때마다.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub restart: Option<u32>,
    /// 윗수준 번호를 아라비아 숫자로 (Word "법률 스타일 번호")
    #[serde(default, skip_serializing_if = "is_false")]
    pub legal: bool,
    /// 번호 뒤 글자 (Word: 탭 · 빈칸)
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub suffix: String,
}

/// 문단이 속한 목록과 수준. id "outline"은 구역의 개요 번호 목록(Section.outline)을 가리킨다.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListRef {
    pub id: String,
    pub level: u32,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Section {
    pub page: Page,
    pub paragraphs: Vec<Paragraph>,
    pub headers: Vec<HeaderFooter>,
    pub footers: Vec<HeaderFooter>,
    /// 쪽 번호 표시 위치 · 모양 (없으면 쪽 번호를 찍지 않는다)
    pub page_number: Option<PageNumber>,
    /// 다단 (한 단이면 None)
    pub columns: Option<Columns>,
    /// 본문 문단 목록의 원본 위치 (첫 문단 시작 ~ 마지막 문단 끝)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub list: Option<Src>,
    /// 바탕쪽 · 쪽 테두리/배경 · 첫 쪽 감추기 (보기 전용, 저장할 때는 원본을 그대로 둔다)
    #[serde(default)]
    pub decor: PageDecor,
    /// 구역 중간에서 단 설정이 바뀌는 곳: (문단 번호, 그 문단부터의 다단. None이면 한 단)
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub column_changes: Vec<ColumnChange>,
    /// Word 구역 설정(w:sectPr) 원본 위치 (저장할 때 구역 마지막 문단에 다시 붙인다)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sect: Option<Src>,
    /// 앞 구역 마지막 쪽에 이어서 시작한다 (Word "구역 나누기(이어서)")
    #[serde(default, skip_serializing_if = "is_false")]
    pub continuous: bool,
    /// 이 구역의 개요 번호 목록 id (한글: 구역마다 개요 번호 모양이 다를 수 있다)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub outline: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ColumnChange {
    pub paragraph: usize,
    pub columns: Option<Columns>,
}

/// 쪽 꾸밈: 바탕쪽 · 쪽 테두리/배경 · 구역 첫 쪽 감추기
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageDecor {
    #[serde(default)]
    pub master_pages: Vec<MasterPage>,
    #[serde(default)]
    pub borders: Vec<PageBorder>,
    #[serde(default)]
    pub first: FirstPageHide,
}

/// 바탕쪽: 쪽마다 본문 뒤에 깔리는 내용
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MasterPage {
    pub apply: MasterApply,
    pub paragraphs: Vec<Paragraph>,
    /// 글 영역 크기 (HWPUNIT, 0이면 본문 크기)
    pub width: i32,
    pub height: i32,
    /// 양쪽용과 겹쳐 함께 찍는다 (홀수 · 짝수 · 마지막 쪽용)
    pub duplicate: bool,
    /// 본문 앞에 그린다
    pub front: bool,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum MasterApply {
    Both,
    Even,
    Odd,
    /// 구역 마지막 쪽
    Last,
    /// 구역 안 몇째 쪽 (1부터)
    Page(u32),
}

/// 쪽 테두리 · 배경
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageBorder {
    pub apply: PageApply,
    pub border_fill: u32,
    /// 위치 기준이 종이(true)인지 본문(false)인지
    pub from_paper: bool,
    pub header_inside: bool,
    pub footer_inside: bool,
    /// 배경을 채울 영역
    pub fill_area: FillArea,
    /// 기준에서 띄울 거리: 왼쪽 · 오른쪽 · 위 · 아래 (HWPUNIT)
    pub offset: [i32; 4],
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FillArea {
    Paper,
    Page,
    Border,
}

/// 구역 첫 쪽에서 감추거나(hide) 첫 쪽에만 보이는(only) 것들
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FirstPageHide {
    #[serde(default)]
    pub header: bool,
    #[serde(default)]
    pub footer: bool,
    #[serde(default)]
    pub master_page: bool,
    #[serde(default)]
    pub page_number: bool,
    #[serde(default)]
    pub border: ShowOn,
    #[serde(default)]
    pub fill: ShowOn,
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ShowOn {
    #[default]
    All,
    HideFirst,
    FirstOnly,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Columns {
    pub count: u32,
    /// 단 사이 간격 (HWPUNIT)
    pub gap: i32,
    /// 단 구분선 (없으면 None)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line: Option<Border>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HeaderFooter {
    pub apply: PageApply,
    pub paragraphs: Vec<Paragraph>,
    /// 머리말은 보통 위, 꼬리말은 아래에 붙인다
    pub v_align: VAlign,
    /// 문단 목록의 원본 위치 (고친 머리말 · 꼬리말을 저장할 때 이 자리를 바꿔 끼운다)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub list: Option<Src>,
}

/// 머리말 · 꼬리말을 적용할 쪽
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PageApply {
    Both,
    Even,
    Odd,
    /// 구역 첫 쪽에만 (Word "첫 페이지를 다르게")
    First,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageNumber {
    pub position: PageNumberPosition,
    pub format: NumberFormat,
    /// 번호 앞뒤에 붙는 장식 문자 (예: "- 1 -")
    pub prefix: String,
    pub suffix: String,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PageNumberPosition {
    TopLeft,
    TopCenter,
    TopRight,
    BottomLeft,
    BottomCenter,
    BottomRight,
    /// 바깥쪽 · 안쪽은 짝수/홀수 쪽에 따라 좌우가 바뀐다
    OutsideTop,
    OutsideBottom,
    InsideTop,
    InsideBottom,
}

/// 번호 모양
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum NumberFormat {
    Digit,
    CircledDigit,
    RomanUpper,
    RomanLower,
    LatinUpper,
    LatinLower,
    CircledLatinUpper,
    CircledLatinLower,
    Hangul,
    CircledHangul,
    HangulJamo,
    CircledHangulJamo,
    HangulNumber,
    HanjaNumber,
    CircledHanjaNumber,
    /// 01, 02 … (Word decimalZero)
    DigitZero,
}

impl NumberFormat {
    /// HWP 번호 모양 번호 → 모양. 모르는 값은 아라비아 숫자로.
    pub fn from_hwp(v: u32) -> Self {
        match v {
            1 => Self::CircledDigit,
            2 => Self::RomanUpper,
            3 => Self::RomanLower,
            4 => Self::LatinUpper,
            5 => Self::LatinLower,
            6 => Self::CircledLatinUpper,
            7 => Self::CircledLatinLower,
            8 => Self::Hangul,
            9 => Self::CircledHangul,
            10 => Self::HangulJamo,
            11 => Self::CircledHangulJamo,
            12 => Self::HangulNumber,
            13 => Self::HanjaNumber,
            14 => Self::CircledHanjaNumber,
            _ => Self::Digit,
        }
    }
}

/// 쪽 감추기: 이 문단이 놓인 쪽에서 감출 것들
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageHide {
    pub header: bool,
    pub footer: bool,
    pub page_number: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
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

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageMargin {
    pub top: i32,
    pub bottom: i32,
    pub left: i32,
    pub right: i32,
    pub header: i32,
    pub footer: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Paragraph {
    pub style: u32,
    /// 첫 글자 묶음의 글자 모양. 빈 문단의 줄 높이 · 글머리표 모양에 쓴다.
    pub char_style: u32,
    /// 이 문단 앞에서 새 쪽을 시작한다.
    pub page_break: bool,
    pub inlines: Vec<Inline>,
    /// 이 문단이 놓인 쪽부터 쪽 번호를 이 값으로 새로 시작한다
    #[serde(skip_serializing_if = "Option::is_none")]
    pub page_number_reset: Option<u32>,
    /// 이 문단이 놓인 쪽에서 머리말 · 꼬리말 · 쪽 번호 감추기
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hide: Option<PageHide>,
    /// 문단 번호 · 개요 번호 (예: "1.", "가)"). 앞 문단들을 세어 정한 글자다.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub marker: Option<String>,
    /// 원본 <hp:p> 위치
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub src: Option<Src>,
    /// 편집으로 내용이 바뀐 문단 (저장할 때 새로 쓴다)
    #[serde(default, skip_serializing_if = "is_false")]
    pub dirty: bool,
}

impl Paragraph {
    pub fn new(style: u32, char_style: u32, page_break: bool, inlines: Vec<Inline>) -> Self {
        Self {
            style,
            char_style,
            page_break,
            inlines,
            page_number_reset: None,
            hide: None,
            marker: None,
            src: None,
            dirty: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Inline {
    Text {
        style: u32,
        text: String,
        /// 하이퍼링크 주소 (문서 밖으로 가는 http · https · mailto만)
        #[serde(skip_serializing_if = "Option::is_none")]
        link: Option<String>,
        /// 형광펜 색 (#RRGGBB)
        #[serde(default, skip_serializing_if = "Option::is_none")]
        mark: Option<String>,
    },
    Tab { style: u32 },
    LineBreak,
    Table(Table),
    Shape(Shape),
    /// 자동 번호. 쪽 번호는 그릴 때 그 쪽 번호로 바꾼다.
    AutoNumber {
        style: u32,
        kind: AutoNumberKind,
        format: NumberFormat,
        number: u32,
        /// 번호 앞뒤 문자 (예: 각주 "1)"의 ")")
        prefix: String,
        suffix: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        src: Option<Src>,
    },
    /// 각주 · 미주. 본문에는 번호만 찍고, 내용은 구역 끝에 모아 그린다.
    Note {
        style: u32,
        endnote: bool,
        paragraphs: Vec<Paragraph>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        src: Option<Src>,
        /// 주석 문단 목록의 원본 위치
        #[serde(default, skip_serializing_if = "Option::is_none")]
        list: Option<Src>,
    },
    Equation(Equation),
    /// 화면에 그리지 않는 원본 조각 (구역 정의 · 머리말 · 필드 등). 저장할 때 그대로 옮긴다.
    Hidden {
        src: Src,
        /// 편집하지 않지만 화면에 그리는 것 (글자 겹치기 · 덧말)
        #[serde(default, skip_serializing_if = "Option::is_none")]
        show: Option<Shown>,
    },
}

/// 수식. 스크립트는 한컴 수식 문법 그대로 두고 프런트엔드에서 MathML로 바꿔 그린다.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Equation {
    /// 수식이 놓인 글자 묶음의 글자 모양
    pub style: u32,
    pub script: String,
    /// 한글이 계산해 둔 수식 상자 크기 (HWPUNIT)
    pub width: i32,
    pub height: i32,
    /// 기준선 위치 (상자 높이 대비 %, 위에서부터)
    pub baseline: i32,
    pub color: String,
    /// 기본 글자 크기 (HWPUNIT, 1000 = 10pt)
    pub font_size: i32,
    /// Word 수식(OMML)을 바꾼 MathML. 있으면 스크립트 대신 이것을 그린다.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mathml: Option<String>,
    /// None이면 글자처럼 취급
    pub placement: Option<Placement>,
    /// 바깥 여백: 왼쪽 · 오른쪽 (HWPUNIT)
    pub margin: [i32; 2],
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub src: Option<Src>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AutoNumberKind {
    Page,
    /// 전체 쪽 수 (Word NUMPAGES)
    TotalPages,
    Footnote,
    Endnote,
    Picture,
    Table,
    Equation,
}

/// 그리기 개체: 사각형 · 타원 · 선 · 다각형 · 그림 · 묶음. 글상자는 text가 있는 도형이다.
#[derive(Debug, Clone, Serialize, Deserialize)]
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
    /// 그림 · 도형 캡션
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub caption: Option<Caption>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub src: Option<Src>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum ShapeKind {
    /// radius: 모서리 곡률 (짧은 변 대비 %, 50이면 반원)
    Rect { radius: f32 },
    Ellipse,
    /// 시작 · 끝 점 (도형 크기 대비 비율 0~1)
    Line { x1: f32, y1: f32, x2: f32, y2: f32 },
    /// 꼭짓점들 (도형 크기 대비 비율 0~1)
    Polygon { points: Vec<[f32; 2]>, closed: bool },
    Picture {
        image: String,
        clip: Option<Clip>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        effect: Option<ImageEffect>,
    },
    Group { children: Vec<Shape> },
}

/// 본문 흐름 밖에 놓이는 개체의 위치
#[derive(Debug, Clone, Serialize, Deserialize)]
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

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RelTo {
    /// 종이 전체
    Paper,
    /// 쪽 (본문 영역)
    Page,
    Column,
    Para,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PosAlign {
    Start,
    Center,
    End,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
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

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShapeLine {
    pub color: String,
    /// 선 굵기 (HWPUNIT)
    pub width: i32,
    pub style: BorderStyle,
    /// 선 시작 · 끝 화살표
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub head: Option<Arrow>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tail: Option<Arrow>,
}

/// 화살표 모양: arrow · spear · concave · diamond · circle · box, size 0(작게)~8(크게)
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Arrow {
    pub kind: String,
    pub filled: bool,
    pub size: u8,
}

/// 그림 효과
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageEffect {
    #[serde(default, skip_serializing_if = "is_false")]
    pub gray: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub black_white: bool,
    /// 밝기 · 대비 (-100 ~ 100)
    #[serde(default)]
    pub bright: i32,
    #[serde(default)]
    pub contrast: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum ShapeFill {
    Color { color: String, opacity: f32 },
    Gradient { colors: Vec<String>, angle: i32 },
    Image { image: String },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShapeShadow {
    pub color: String,
    /// 그림자 위치 (HWPUNIT)
    pub x: i32,
    pub y: i32,
    pub opacity: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextBox {
    pub paragraphs: Vec<Paragraph>,
    /// 위 · 오른쪽 · 아래 · 왼쪽 안쪽 여백
    pub padding: [i32; 4],
    pub v_align: VAlign,
    /// 문단 목록의 원본 위치
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub list: Option<Src>,
}

/// 그림에서 잘라 낸 영역 (원본 대비 비율 0~1)
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Clip {
    pub left: f32,
    pub top: f32,
    pub right: f32,
    pub bottom: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Table {
    pub width: i32,
    pub col_widths: Vec<i32>,
    pub border_fill: Option<u32>,
    pub rows: Vec<Vec<Cell>>,
    /// 쪽이 넘어갈 때 다시 그릴 머리글 행 수 (표 머리글 반복이 꺼져 있으면 0)
    pub repeat_rows: usize,
    pub caption: Option<Caption>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub src: Option<Src>,
    /// 줄 · 칸을 넣거나 지우거나 셀을 합쳐 구조가 바뀐 표 (저장할 때 표를 통째로 새로 쓴다)
    #[serde(default, skip_serializing_if = "is_false")]
    pub dirty: bool,
}

/// 표 · 그림 캡션
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Caption {
    pub side: CaptionSide,
    pub paragraphs: Vec<Paragraph>,
    /// 왼쪽 · 오른쪽 캡션의 폭 (HWPUNIT)
    #[serde(default)]
    pub width: i32,
    /// 캡션과 개체 사이 (HWPUNIT)
    #[serde(default)]
    pub gap: i32,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CaptionSide {
    Left,
    Right,
    Top,
    Bottom,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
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
    /// 문단 목록의 원본 위치
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub list: Option<Src>,
    /// 문단을 넣거나 지워 목록이 바뀐 칸 (저장할 때 목록 전체를 새로 쓴다)
    #[serde(default, skip_serializing_if = "is_false")]
    pub dirty: bool,
    /// Word 칸 속성(w:tcPr) · 행 속성(w:trPr) 원본 위치. 줄 · 칸을 넣거나 합쳐 표를 새로 쓸 때 이어받는다
    /// (새 줄 · 칸은 복사해 온 이웃 칸의 속성을 따른다).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub props: Option<Src>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub row_props: Option<Src>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum VAlign {
    Top,
    Middle,
    Bottom,
}

#[derive(Debug, Serialize, Deserialize)]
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
    /// 장평 (글자 폭 %, 100이 보통)
    #[serde(default = "hundred")]
    pub ratio: i32,
    /// 글자 그림자
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text_shadow: Option<TextShadow>,
    /// 외곽선 · 양각 · 음각
    #[serde(default, skip_serializing_if = "is_false")]
    pub outline: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub emboss: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub engrave: bool,
    /// 대문자 · 작은 대문자로 보이기 (Word)
    #[serde(default, skip_serializing_if = "is_false")]
    pub caps: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub small_caps: bool,
    /// 밑줄 모양 (없으면 실선): double · dotted · dashed · wavy · thick
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub underline_style: Option<String>,
    /// 밑줄 색 (없으면 글자 색)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub underline_color: Option<String>,
    /// 강조점: dot · circle · sesame · under-dot …
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub emphasis: Option<String>,
    /// 변경 내용 추적으로 넣은 글 (보기 전용 표시, 저장할 때 w:ins로 다시 감싼다)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub revision: Option<Revision>,
    /// 메모가 달린 글 (보기 전용 바탕색)
    #[serde(default, skip_serializing_if = "is_false")]
    pub comment: bool,
    /// 앞쪽이 우선. 영문 글꼴, 한글 글꼴 순.
    pub fonts: Vec<String>,
    pub serif: bool,
    /// 원본 정의(header.xml) 위치
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub src: Option<Src>,
    /// 편집으로 새로 만든 모양이면 바탕이 된 모양 번호 (저장할 때 그 정의를 고쳐 쓴다)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base: Option<u32>,
}

#[derive(Debug, Serialize, Deserialize)]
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
    /// 문단 번호 목록 (글머리표와 함께 쓰지 않는다)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub list: Option<ListRef>,
    /// 문단 테두리/배경 (테두리/배경 id, 1부터)
    pub border_fill: Option<u32>,
    /// 문단 테두리 안쪽 간격: 위 · 오른쪽 · 아래 · 왼쪽
    pub border_offset: [i32; 4],
    /// 같은 테두리를 쓰는 이웃 문단과 테두리를 이어 한 상자로
    #[serde(default, skip_serializing_if = "is_false")]
    pub border_connect: bool,
    /// 탭 위치 (문단 왼쪽 여백 기준)
    pub tabs: Vec<TabStop>,
    /// 문단 오른쪽 끝에 자동 오른쪽 탭
    pub auto_tab_right: bool,
    /// 원본 정의(header.xml) 위치
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub src: Option<Src>,
    /// 편집으로 새로 만든 모양이면 바탕이 된 모양 번호 (저장할 때 그 정의를 고쳐 쓴다)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TabStop {
    pub pos: i32,
    pub kind: TabKind,
    /// 채울 모양 (없으면 빈칸)
    pub leader: Option<BorderStyle>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TabKind {
    Left,
    Right,
    Center,
    Decimal,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Align {
    Left,
    Right,
    Center,
    Justify,
    Distribute,
}

#[derive(Debug, Serialize, Deserialize)]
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
    /// 글꼴 기본 줄 높이의 배수 (%, Word의 "배수" 줄 간격)
    Multiple(i32),
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BorderFill {
    pub left: Option<Border>,
    pub right: Option<Border>,
    pub top: Option<Border>,
    pub bottom: Option<Border>,
    pub background: Option<String>,
    /// 칸 대각선: 오른쪽 위로(/) · 오른쪽 아래로(\)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub slash: Option<Border>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub back_slash: Option<Border>,
    /// 원본 정의 위치. 편집으로 새로 만든 테두리/배경은 None
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub src: Option<Src>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Border {
    pub style: BorderStyle,
    /// 선 굵기 (mm)
    pub width: f32,
    pub color: String,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum BorderStyle {
    Solid,
    Dashed,
    Dotted,
    Double,
}

/// 그리기만 하는 조각의 내용
/// 변경 내용 추적: 누가 언제 넣었나
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Revision {
    pub author: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub date: Option<String>,
    /// 원본 w:id (없으면 저장할 때 새로)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Shown {
    /// 글자 겹치기: 글자들을 한 칸에 겹치거나(펼침이 아니면) 나란히 놓고 테두리 모양(circle)을 두른다
    Compose { style: u32, text: String, circle: String, spread: bool, size: i32 },
    /// 덧말: 본말 위(아래)에 작은 글자
    Dutmal { style: u32, main: String, sub: String, below: bool },
    /// 변경 내용 추적으로 지운 글 (취소선으로 보인다)
    Deleted { style: u32, text: String, author: String },
    /// 메모 (본문 자리에 표시, 내용은 마우스를 올리면)
    Comment { author: String, text: String, #[serde(default, skip_serializing_if = "Option::is_none")] date: Option<String> },
}

fn hundred() -> i32 {
    100
}

/// 글자 그림자: 색과 글자 크기 대비 % 거리
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextShadow {
    pub color: String,
    pub x: i32,
    pub y: i32,
}
