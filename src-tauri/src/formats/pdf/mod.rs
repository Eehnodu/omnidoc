//! PDF 읽기 · 고쳐 저장하기.
//!
//! 화면은 pdf.js 가 그리고, 여기서는 고친 내용(PdfEdits)을 원본 위에 적용해 새 PDF 를 쓴다.
//! 쪽 구성 · 주석 · 양식 값 · 내용 넣기 · 가리기 · 책갈피 · 첨부 · 문서 정보 · 암호를 다룬다.

pub mod annot;
pub mod content;
pub mod crypt;
pub mod draw;
pub mod edit;
pub mod export;
pub mod file;
pub mod filters;
pub mod font;
pub mod form;
pub mod object;
pub mod parse;
pub mod write;

use serde::{Deserialize, Serialize};

pub type Rect = [f64; 4];
pub type Rgb = [f64; 3];

/// 저장할 때 적용할 고침 (화면 → Rust). 좌표는 회전 전 쪽 사용자 공간 (pt, 왼쪽 아래 원점).
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PdfEdits {
    /// 새 쪽 구성 (None 이면 그대로)
    pub pages: Option<Vec<PageSpec>>,
    /// 다른 PDF 에서 가져온 쪽의 파일
    pub files: Vec<SourceFile>,
    /// 새 주석 (쪽 = 새 구성 기준 차례)
    pub annots: Vec<NewAnnot>,
    /// 원래 있던 주석 고치기 · 지우기
    pub annot_changes: Vec<AnnotChange>,
    /// 쪽 내용에 넣기 (글자 · 그림 · 도형)
    pub content: Vec<ContentItem>,
    /// 가리기 적용 (영역 안 내용을 지우고 칠한다)
    pub redactions: Vec<Redaction>,
    /// 양식 값 (위젯 id → 값)
    pub fields: Vec<FieldValue>,
    /// 새 양식 필드
    pub new_fields: Vec<NewField>,
    /// 지울 양식 필드 (위젯 id)
    pub remove_fields: Vec<String>,
    pub info: Option<DocInfo>,
    /// 책갈피 전체 (None 이면 그대로)
    pub outline: Option<Vec<OutlineItem>>,
    pub attachments_add: Vec<Attachment>,
    pub attachments_remove: Vec<String>,
    pub security: Option<Security>,
    /// 지울 꾸밈 (Watermark · Header · Footer · Background)
    pub remove_artifacts: Vec<String>,
    /// 주석 · 양식을 쪽 내용으로 합치기
    pub flatten: bool,
    /// 객체 스트림으로 줄여 쓰기 · 안 쓰는 객체 정리
    pub compact: bool,
    pub view: Option<ViewPrefs>,
    /// 쪽 번호 매기기 (None 이면 그대로)
    pub page_labels: Option<Vec<PageLabel>>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceFile {
    pub path: String,
    #[serde(default)]
    pub password: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageSpec {
    /// 0 = 이 문서, 1.. = files[src-1], -1 = 빈 쪽
    pub src: i32,
    #[serde(default)]
    pub index: usize,
    /// 원래 쪽에 더할 회전 (90 의 배수)
    #[serde(default)]
    pub rotate: i32,
    /// 새 자르기 상자
    #[serde(default)]
    pub crop: Option<Rect>,
    /// 빈 쪽 크기 (pt)
    #[serde(default)]
    pub size: Option<[f64; 2]>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct NewAnnot {
    /// 화면에서 붙인 id (답글이 가리킬 때)
    pub id: String,
    pub page: usize,
    /// highlight · underline · strikeout · squiggly · note · freetext · ink · line · square · circle · polygon · polyline · stamp · link · redact · caret
    pub kind: String,
    pub rect: Option<Rect>,
    /// 글자 표시: 사각형마다 8개 (왼위 · 오위 · 왼아래 · 오아래)
    pub quads: Vec<f64>,
    /// 펜: 선마다 x,y 쌍
    pub paths: Vec<Vec<f64>>,
    /// 다각형 · 꺾은선 꼭짓점, 선은 [x1,y1,x2,y2]
    pub points: Vec<f64>,
    pub color: Option<Rgb>,
    pub fill: Option<Rgb>,
    pub width: f64,
    pub opacity: Option<f64>,
    pub contents: String,
    pub author: String,
    pub subject: String,
    /// 글상자 · 도장 글자
    pub text: String,
    pub font: String,
    pub font_size: f64,
    pub text_color: Option<Rgb>,
    pub align: u8,
    pub bold: bool,
    /// 선 끝 모양 [시작, 끝]: None · OpenArrow · ClosedArrow · Circle · Square · Diamond · Butt
    pub line_ends: Option<[String; 2]>,
    pub dash: Option<Vec<f64>>,
    /// 메모 아이콘 (Comment · Note · Key · Help · Paragraph · Insert)
    pub icon: String,
    /// 그림 도장: JPEG 바이트 또는 RGBA 픽셀 (base64)
    pub image: Option<ImageData>,
    /// 링크: 웹 주소 또는 쪽
    pub uri: String,
    pub dest_page: Option<usize>,
    /// 답글: 원래 주석 id (기존 주석은 "12R", 새 주석은 화면 id)
    pub irt: String,
    /// 상태 (Accepted · Rejected · Cancelled · Completed · None)
    pub state: String,
    /// 쪽 회전 (글상자 글자를 바로 세워 보이게)
    pub rotation: i32,
    /// 가리기 표시 위에 쓸 글자
    pub overlay: String,
    /// 주석 읽기 전용 · 인쇄
    pub print: Option<bool>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageData {
    /// jpeg · rgba
    pub format: String,
    pub data: String,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AnnotChange {
    /// pdf.js 주석 id ("12R")
    pub id: String,
    pub delete: bool,
    /// 새 내용으로 바꾸기 (같은 객체 번호, 팝업 · 답글 관계 유지)
    pub replace: Option<NewAnnot>,
    /// 옮기기 · 크기 바꾸기 (모양은 그대로)
    pub rect: Option<Rect>,
    pub contents: Option<String>,
    pub author: Option<String>,
    pub state: Option<String>,
    pub hidden: Option<bool>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ContentItem {
    pub page: usize,
    /// text · image · rect · ellipse · line · whiteout
    pub kind: String,
    /// 글자 기준선 시작점
    pub x: f64,
    pub y: f64,
    pub rect: Option<Rect>,
    pub points: Vec<f64>,
    /// 줄마다
    pub lines: Vec<String>,
    pub font: String,
    pub size: f64,
    pub bold: bool,
    pub italic: bool,
    pub underline: bool,
    /// 0 왼쪽 · 1 가운데 · 2 오른쪽 (x 기준)
    pub align: u8,
    pub line_height: f64,
    pub color: Option<Rgb>,
    pub fill: Option<Rgb>,
    pub width: f64,
    pub opacity: Option<f64>,
    /// 반시계 회전 (도, x·y 기준)
    pub rotate: f64,
    pub image: Option<ImageData>,
    /// 내용 뒤에 (배경)
    pub behind: bool,
    /// 꾸밈 표시 (Watermark · Header · Footer · Background) — 나중에 지울 수 있게
    pub artifact: String,
    /// 보이지 않는 글자 (글자 인식 결과: 찾기 · 복사용)
    pub invisible: bool,
    /// 글자 줄을 이 너비(pt)에 맞춘다 (가로 비율)
    pub fit_width: Option<f64>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Redaction {
    pub page: usize,
    pub rects: Vec<Rect>,
    /// 칠할 색 (None 이면 칠하지 않고 지우기만 — 글자 고치기)
    pub fill: Option<Rgb>,
    pub overlay: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FieldValue {
    /// 위젯 id ("12R")
    pub id: String,
    pub value: serde_json::Value,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct NewField {
    pub page: usize,
    /// text · checkbox · radio · combo · list · button · signature
    pub kind: String,
    pub name: String,
    pub rect: Rect,
    pub value: String,
    pub options: Vec<String>,
    pub multiline: bool,
    pub font_size: f64,
    pub checked: bool,
    /// 라디오 단추 내보내기 값
    pub export: String,
    pub tooltip: String,
    pub required: bool,
    pub readonly: bool,
    pub max_len: Option<u32>,
    pub label: String,
    pub border: Option<Rgb>,
    pub background: Option<Rgb>,
    pub rotation: i32,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DocInfo {
    pub title: String,
    pub author: String,
    pub subject: String,
    pub keywords: String,
    pub creator: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct OutlineItem {
    pub title: String,
    pub page: Option<usize>,
    /// 쪽 안 위치 (pt, 위쪽)
    pub top: Option<f64>,
    pub left: Option<f64>,
    pub zoom: Option<f64>,
    pub uri: String,
    pub color: Option<Rgb>,
    pub bold: bool,
    pub italic: bool,
    pub open: bool,
    pub children: Vec<OutlineItem>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Attachment {
    pub name: String,
    pub path: String,
    #[serde(default)]
    pub description: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Security {
    /// 암호 풀기
    pub remove: bool,
    pub user: String,
    pub owner: String,
    pub print: bool,
    pub modify: bool,
    pub copy: bool,
    pub annotate: bool,
    pub fill: bool,
    pub assemble: bool,
    /// AES-128 (오래된 보기 프로그램과 맞게). 아니면 AES-256
    pub aes128: bool,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ViewPrefs {
    /// SinglePage · OneColumn · TwoColumnLeft · TwoColumnRight · TwoPageLeft · TwoPageRight
    pub page_layout: String,
    /// UseNone · UseOutlines · UseThumbs · FullScreen · UseAttachments
    pub page_mode: String,
    pub open_page: Option<usize>,
    /// Fit · FitH · FitW 또는 배율 (%)
    pub open_zoom: String,
    pub fit_window: bool,
    pub center_window: bool,
    pub display_doc_title: bool,
    pub hide_toolbar: bool,
    pub hide_menubar: bool,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PageLabel {
    /// 시작 쪽 차례
    pub start: usize,
    /// D (1,2,3) · r (i,ii) · R (I,II) · a · A · 빈 값 (번호 없음)
    pub style: String,
    pub prefix: String,
    pub first: u32,
}

/// 문서를 열 때 화면에 알려 줄 것 (pdf.js 가 모르는 것)
#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfMeta {
    pub encrypted: bool,
    /// 주인 암호로 열었거나 제한이 없음
    pub owner: bool,
    pub permissions: i32,
    /// 암호 방식 (RC4 40 · AES-128 · AES-256)
    pub encryption: String,
    pub signatures: Vec<SignatureInfo>,
    pub version: String,
    pub fonts: Vec<FontRow>,
    pub tagged: bool,
    pub linearized: bool,
    /// 쪽 차례 → 그 쪽 객체 번호 (주석 id 와 맞추기)
    pub page_objs: Vec<u32>,
    pub page_labels: Vec<PageLabelOut>,
    pub view: ViewOut,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SignatureInfo {
    pub field: String,
    pub name: String,
    pub reason: String,
    pub location: String,
    pub date: String,
    pub filter: String,
    /// 서명 뒤로 바뀐 내용이 있는지 (ByteRange 가 파일 끝까지 덮지 않음)
    pub covers_whole: bool,
    pub page: Option<usize>,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FontRow {
    pub name: String,
    pub kind: String,
    pub encoding: String,
    pub embedded: bool,
    pub subset: bool,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PageLabelOut {
    pub start: usize,
    pub style: String,
    pub prefix: String,
    pub first: u32,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ViewOut {
    pub page_layout: String,
    pub page_mode: String,
    pub fit_window: bool,
    pub center_window: bool,
    pub display_doc_title: bool,
    pub hide_toolbar: bool,
    pub hide_menubar: bool,
}

