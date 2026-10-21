//! 스프레드시트(XLSX) 문서 모델.
//!
//! 행 · 열 번호는 0부터. 셀 값은 파일에 저장된 값(수식이면 마지막 계산 결과)을 그대로 들고,
//! 표시 서식(숫자 모양)과 수식 다시 계산은 프런트엔드가 한다.

use serde::{Deserialize, Serialize};

fn is_false(v: &bool) -> bool {
    !*v
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Workbook {
    pub sheets: Vec<Sheet>,
    /// 셀 모양 (번호 = 파일의 cellXfs 순서). 편집으로 만든 모양은 뒤에 붙는다.
    pub styles: Vec<CellStyle>,
    /// 원본 cellXfs 개수 (이보다 뒤 번호는 저장할 때 새로 쓴다)
    #[serde(default)]
    pub original_styles: usize,
    /// 1904 날짜 체계 (Mac Excel)
    #[serde(default, skip_serializing_if = "is_false")]
    pub date1904: bool,
    /// 처음 보이는 시트
    #[serde(default)]
    pub active: usize,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub defined_names: Vec<DefinedName>,
    /// 기본 글꼴 (열 너비 계산)
    pub default_font: Font,
    /// 저장할 때 쓸 원본 패키지 (Rust 보관소 번호)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<u64>,
    /// 그림 id → data URL
    #[serde(default)]
    pub images: std::collections::HashMap<String, String>,
    /// 테마 색 (표 스타일 그리기용): dk1 · lt1 · dk2 · lt2 · accent1~6
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub theme: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DefinedName {
    pub name: String,
    /// 가리키는 범위 · 식 ("Sheet1!$A$1:$B$3")
    pub value: String,
    /// 이 시트에서만 쓰는 이름 (시트 번호)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sheet: Option<usize>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Sheet {
    pub name: String,
    /// 원본 패키지 안 시트 XML 경로 (새 시트는 빈 글)
    #[serde(default)]
    pub part: String,
    /// 원본 workbook.xml의 sheetId
    #[serde(default)]
    pub sheet_id: u32,
    /// 행 (번호 순, 빈 행은 없다)
    pub rows: Vec<Row>,
    /// 열 너비 · 숨김 (Excel 글자 수 단위)
    pub cols: Vec<ColInfo>,
    pub default_col_width: f64,
    /// 기본 행 높이 (pt)
    pub default_row_height: f64,
    pub merges: Vec<Range>,
    /// 틀 고정: 위쪽 행 수 · 왼쪽 열 수
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub freeze: Option<[u32; 2]>,
    pub show_grid: bool,
    /// 숨긴 시트
    #[serde(default, skip_serializing_if = "is_false")]
    pub hidden: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tab_color: Option<String>,
    /// 화면 배율 (%)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub zoom: Option<u32>,
    /// 그림 · 차트 (보기 전용)
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub pictures: Vec<SheetPicture>,
    /// 조건부 서식 · 하이퍼링크 · 메모 · 데이터 유효성 (보기 · 입력 도움용, 저장할 때는 원본 XML을 옮긴다)
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub conditional: Vec<CondFormat>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub links: Vec<SheetLink>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub notes: Vec<SheetNote>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub validations: Vec<Validation>,
    /// 편집으로 행 · 열을 넣고 지운 차례 (저장할 때 원본 XML 속 범위 참조를 옮긴다)
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub ops: Vec<StructOp>,
    /// 고친 시트 (저장할 때 셀 데이터를 새로 쓴다)
    #[serde(default, skip_serializing_if = "is_false")]
    pub dirty: bool,
    /// 자동 필터
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub auto_filter: Option<AutoFilter>,
    /// 편집으로 바꾼 목록: 저장할 때 이 부분은 모델에서 새로 쓴다 (원본 요소는 raw 번호로 옮긴다)
    #[serde(default, skip_serializing_if = "is_false")]
    pub cond_edited: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub valid_edited: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub notes_edited: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub filter_edited: bool,
    /// 페이지 설정 (용지 방향 · 크기 · 배율 · 여백 · 인쇄 옵션)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page: Option<PageSetup>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub page_edited: bool,
    /// 탭 색을 바꿨다
    #[serde(default, skip_serializing_if = "is_false")]
    pub tab_color_edited: bool,
    /// 그림을 넣거나 옮기거나 지웠다
    #[serde(default, skip_serializing_if = "is_false")]
    pub pics_edited: bool,
    /// 지운 원본 그림 (원본 그림 부분의 요소 번호)
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub removed_pictures: Vec<u32>,
    /// 표 (ListObject)
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tables: Vec<SheetTable>,
    /// 표를 만들거나 바꾸거나 지웠다
    #[serde(default, skip_serializing_if = "is_false")]
    pub tables_edited: bool,
    /// 지운 원본 표 부분 경로
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub removed_tables: Vec<String>,
    /// 시트 보호
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub protection: Option<SheetProtection>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub protection_edited: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SheetProtection {
    /// 옛 16비트 암호 해시 (16진수 4자리)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub password: Option<String>,
    /// 새 암호 해시 (SHA-512 등)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub algorithm: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hash: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub salt: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spin: Option<u32>,
    /// 보호 중에도 허용할 일 (formatCells · formatColumns · formatRows · insertColumns · insertRows · insertHyperlinks ·
    /// deleteColumns · deleteRows · sort · autoFilter · pivotTables · objects · scenarios), 잠긴/잠기지 않은 칸 고르기 막기
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub allow: Vec<String>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub no_select_locked: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub no_select_unlocked: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SheetTable {
    /// 표 이름 (displayName)
    pub name: String,
    #[serde(default)]
    pub id: u32,
    pub range: Range,
    /// 머리글 행이 있다
    #[serde(default)]
    pub header: bool,
    /// 요약 행이 있다
    #[serde(default, skip_serializing_if = "is_false")]
    pub totals: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub style: Option<String>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub banded_rows: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub banded_cols: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub first_col: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub last_col: bool,
    /// 열 이름 (머리글 글)
    #[serde(default)]
    pub columns: Vec<String>,
    /// 필터 단추
    #[serde(default, skip_serializing_if = "is_false")]
    pub filter: bool,
    /// 원본 표 부분 경로 (새 표는 없음)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub raw: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageSetup {
    /// portrait · landscape
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub orientation: Option<String>,
    /// 용지 번호 (9 = A4, 1 = Letter, 8 = A3, 11 = A5, 5 = Legal, 13 = B5)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub paper: Option<u32>,
    /// 배율 (%)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scale: Option<u32>,
    /// 한 페이지에 맞추기 (너비 · 높이 쪽 수, 0은 자동)
    #[serde(default, skip_serializing_if = "is_false")]
    pub fit: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fit_width: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fit_height: Option<u32>,
    /// 여백 (인치): 왼쪽 · 오른쪽 · 위쪽 · 아래쪽 · 머리글 · 바닥글
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub margins: Option<[f64; 6]>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub gridlines: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub headings: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub center_h: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub center_v: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoFilter {
    pub range: Range,
    /// 거른 열 (범위 안 몇째 열 · 보일 값들)
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub columns: Vec<FilterColumn>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FilterColumn {
    pub col: u32,
    pub values: Vec<String>,
    /// 빈 칸도 보인다
    #[serde(default, skip_serializing_if = "is_false")]
    pub blank: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Row {
    pub index: u32,
    /// 행 높이 (pt). 없으면 기본 높이.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub height: Option<f64>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub hidden: bool,
    /// 행 전체 모양
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub style: Option<u32>,
    /// 그룹(윤곽) 수준 1~7 (0 = 없음)
    #[serde(default, skip_serializing_if = "is_zero")]
    pub outline: u8,
    /// 이 행 위(또는 아래) 그룹을 접었다 (요약 행에 붙는다)
    #[serde(default, skip_serializing_if = "is_false")]
    pub collapsed: bool,
    pub cells: Vec<Cell>,
}

fn is_zero(v: &u8) -> bool {
    *v == 0
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Cell {
    pub col: u32,
    pub value: CellValue,
    /// 수식 ("=" 없이, 파일 그대로)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub formula: Option<String>,
    /// 배열 수식 범위 ("A1:B3")
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub array: Option<String>,
    pub style: u32,
    /// 원본 공유 문자열 번호 (글이 그대로면 저장할 때 다시 쓴다)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sst: Option<u32>,
    /// 글자별 서식이 있는 글 (보기용)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rich: Option<Vec<RichRun>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "t", content = "v", rename_all = "camelCase")]
pub enum CellValue {
    Empty,
    Number(f64),
    Text(String),
    Bool(bool),
    Error(String),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RichRun {
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub font: Option<Font>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ColInfo {
    /// 첫 열 · 마지막 열 (0부터, 포함)
    pub min: u32,
    pub max: u32,
    /// 너비 (Excel 글자 수 단위)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub width: Option<f64>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub hidden: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub style: Option<u32>,
    #[serde(default, skip_serializing_if = "is_zero")]
    pub outline: u8,
    #[serde(default, skip_serializing_if = "is_false")]
    pub collapsed: bool,
}

/// 셀 범위 (0부터, 포함)
#[derive(Default, Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Range {
    pub r1: u32,
    pub c1: u32,
    pub r2: u32,
    pub c2: u32,
}

/// 행 · 열 넣기/지우기 (count가 음수면 지우기)
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StructOp {
    /// true면 행, false면 열
    pub rows: bool,
    pub at: u32,
    pub count: i32,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Font {
    pub name: String,
    pub size: f64,
    #[serde(default, skip_serializing_if = "is_false")]
    pub bold: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub italic: bool,
    /// single · double
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub underline: Option<String>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub strike: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    /// superscript · subscript
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub vert: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Edge {
    /// thin · medium · thick · dashed · dotted · double · hair …
    pub style: String,
    pub color: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CellStyle {
    pub font: Font,
    /// 배경색
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fill: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub top: Option<Edge>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bottom: Option<Edge>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub left: Option<Edge>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub right: Option<Edge>,
    /// 가로 맞춤: left · center · right · justify · fill · centerContinuous · distributed
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub h_align: Option<String>,
    /// 세로 맞춤: top · center · bottom (기본 bottom)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub v_align: Option<String>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub wrap: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub shrink: bool,
    #[serde(default)]
    pub indent: u32,
    /// 글자 회전 (도, 255는 세로 쓰기)
    #[serde(default)]
    pub rotation: i32,
    /// 숫자 모양 ("General", "#,##0", "yyyy-mm-dd" …)
    pub num_fmt: String,
    /// 시트 보호 때 고칠 수 있는 칸 (잠금 해제)
    #[serde(default, skip_serializing_if = "is_false")]
    pub unlocked: bool,
    /// 시트 보호 때 수식을 숨긴다
    #[serde(default, skip_serializing_if = "is_false")]
    pub hidden_formula: bool,
}

/// 조건부 서식 한 묶음 (같은 범위에 걸린 규칙들)
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CondFormat {
    pub ranges: Vec<Range>,
    pub rules: Vec<CondRule>,
    /// 원본 시트 XML의 몇째 conditionalFormatting인지 (새로 만든 것은 없음)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub raw: Option<u32>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CondRule {
    /// cellIs · expression · colorScale · dataBar · top10 · aboveAverage · duplicateValues · uniqueValues ·
    /// containsText · notContainsText · beginsWith · endsWith · containsBlanks · notContainsBlanks · containsErrors · notContainsErrors
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub operator: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub formulas: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub style: Option<CondStyle>,
    pub priority: i32,
    #[serde(default, skip_serializing_if = "is_false")]
    pub stop: bool,
    /// top10: 순위 · 백분율 · 아래쪽
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rank: Option<u32>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub percent: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub bottom: bool,
    /// aboveAverage: false면 평균 아래
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub above: Option<bool>,
    /// colorScale · dataBar 기준값 (min · max · num · percent · percentile · formula)과 색
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub stops: Vec<CondStop>,
    /// iconSet: 아이콘 모음 이름 (3Arrows · 3TrafficLights1 · 5Rating …)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon_set: Option<String>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub reverse: bool,
    /// 아이콘만 보이기 (값 숨김)
    #[serde(default, skip_serializing_if = "is_false")]
    pub icon_only: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CondStop {
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
}

/// 조건부 서식이 덧씌우는 모양
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CondStyle {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fill: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bold: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub italic: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub underline: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub strike: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub num_fmt: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SheetLink {
    pub range: Range,
    /// 문서 밖 주소
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    /// 문서 안 위치 ("Sheet2!A1")
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub location: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SheetNote {
    pub row: u32,
    pub col: u32,
    pub author: String,
    pub text: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Validation {
    pub ranges: Vec<Range>,
    /// list · whole · decimal · date · textLength …
    pub kind: String,
    /// 목록 원본 ("\"가,나\"" 또는 범위 "$A$1:$A$5"), 또는 첫째 값 (formula1)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
    /// between · notBetween · equal · notEqual · greaterThan · lessThan · greaterThanOrEqual · lessThanOrEqual
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub operator: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub formula2: Option<String>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub allow_blank: bool,
    /// stop · warning · information
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error_style: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error_title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prompt_title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prompt: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub raw: Option<u32>,
}

/// 시트 위 그림 · 차트
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SheetPicture {
    /// 그림 id (Workbook.images 열쇠)
    pub image: String,
    /// 왼쪽 위 칸 · 칸 안 오프셋(px)
    pub from: [f64; 4],
    /// 오른쪽 아래 칸 · 칸 안 오프셋(px). 없으면 크기(px)를 쓴다.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub to: Option<[f64; 4]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub size: Option<[f64; 2]>,
    /// 원본 그림 부분의 몇째 요소인지 (새로 넣은 그림은 없음)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub raw: Option<u32>,
    /// 옮기거나 크기를 바꿨다
    #[serde(default, skip_serializing_if = "is_false")]
    pub moved: bool,
    /// 차트 (데이터 범위로 그린다). 원본 차트도 읽을 수 있으면 채운다.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chart: Option<ChartSpec>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChartSpec {
    /// column · bar · line · area · pie · doughnut · scatter
    pub kind: String,
    /// clustered · stacked · percentStacked
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub grouping: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    /// r · b · t · l (없으면 범례 없음)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub legend: Option<String>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub data_labels: bool,
    pub series: Vec<ChartSeries>,
    /// 차트 종류 · 제목 등을 고쳤다 (저장할 때 차트 XML을 새로 쓴다)
    #[serde(default, skip_serializing_if = "is_false")]
    pub edited: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChartSeries {
    /// 계열 이름 칸 ("시트!$B$1") 또는 글
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name_ref: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    /// 항목(가로축) · 분산형 X 값
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cat_ref: Option<String>,
    pub val_ref: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
}
