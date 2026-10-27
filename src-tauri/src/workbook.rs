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
    /// VBA 매크로 (.xlsm) — 읽기만, 저장할 때는 vbaProject.bin 을 그대로 둔다
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub macros: Vec<crate::formats::vba::VbaModule>,
    /// 모듈을 고치거나 더하거나 지웠다 (저장할 때 vbaProject.bin 을 새로 쓴다)
    #[serde(default, skip_serializing_if = "is_false")]
    pub macros_edited: bool,
    /// 계산 옵션: manual (수동) · autoNoTable (데이터 표 제외 자동). 없으면 자동
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub calc_mode: Option<String>,
    /// 반복 계산 (순환 참조 허용) · 최대 횟수 · 최대 변화
    #[serde(default, skip_serializing_if = "is_false")]
    pub iterate: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub iterate_count: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub iterate_delta: Option<f64>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub calc_edited: bool,
    /// 통합 문서 보호 (구조 · 창)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub book_protection: Option<BookProtection>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub book_protection_edited: bool,
    /// 슬라이서 캐시 (파일에서 읽은 것)
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub slicer_caches: Vec<SlicerCache>,
    /// 스레드 메모를 쓴 사람들
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub persons: Vec<Person>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub persons_edited: bool,
    /// 문서 속성
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub props: Option<DocProps>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub props_edited: bool,
    /// 사용자 지정 보기
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub custom_views: Vec<CustomView>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub custom_views_edited: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub timeline_caches: Vec<TimelineCache>,
    /// 데이터 연결 (connections.xml)
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub connections: Vec<Connection>,
    /// Power Query 쿼리 (DataMashup 의 M 수식)
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub queries: Vec<Query>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Connection {
    pub id: u32,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    /// 1 ODBC · 5 OLE DB · 6 텍스트 · 4 웹 …
    #[serde(default)]
    pub kind: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub connection: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub command: Option<String>,
    /// 텍스트 파일 원본 · 구분 기호
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_file: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub delimiter: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub refresh_on_load: bool,
    /// Power Query 연결 (Microsoft.Mashup)
    #[serde(default, skip_serializing_if = "is_false")]
    pub mashup: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QueryTableRef {
    pub name: String,
    pub connection_id: u32,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Query {
    pub name: String,
    /// M 수식 (let … in …)
    pub formula: String,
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
    /// 이름 관리자에 안 보이는 이름 (ExternalData_1 · 슬라이서 캐시 등)
    #[serde(default, skip_serializing_if = "is_false")]
    pub hidden: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Sheet {
    pub name: String,
    /// VBA 코드 이름 (sheetPr codeName)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub code_name: Option<String>,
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
    /// 피벗 테이블
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub pivots: Vec<PivotTable>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub pivots_edited: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub removed_pivots: Vec<String>,
    /// 스파크라인 묶음
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub sparklines: Vec<SparklineGroup>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub sparklines_edited: bool,
    /// 시트 보호
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub protection: Option<SheetProtection>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub protection_edited: bool,
    /// 범위 편집 허용 (시트 보호 중에도 고칠 수 있는 범위)
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub protected_ranges: Vec<ProtectedRange>,
    /// 오류 검사에서 무시한 칸
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub ignored_errors: Vec<IgnoredError>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub ignored_edited: bool,
    /// 수동 페이지 나누기: 이 행 · 열 번호(0부터)에서 새 페이지가 시작한다
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub row_breaks: Vec<u32>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub col_breaks: Vec<u32>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub breaks_edited: bool,
    /// 윤곽 요약 행이 데이터 위 · 요약 열이 왼쪽 (outlinePr summaryBelow · summaryRight = 0)
    #[serde(default, skip_serializing_if = "is_false")]
    pub summary_above: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub summary_left: bool,
    /// 행 · 열 머리글 숨김 (보기 › 머리글)
    #[serde(default, skip_serializing_if = "is_false")]
    pub hide_headers: bool,
    /// 결과 대신 수식 보이기 (Ctrl+`)
    #[serde(default, skip_serializing_if = "is_false")]
    pub show_formulas: bool,
    /// 0 값 숨기기
    #[serde(default, skip_serializing_if = "is_false")]
    pub hide_zeros: bool,
    /// 창 나누기 (틀 고정 아님): 위쪽 높이 · 왼쪽 너비 (pt)와 아래 · 오른쪽 창의 첫 칸
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub split: Option<SplitPane>,
    /// 통합 문서 보기: normal · pageBreakPreview · pageLayout
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub view: Option<String>,
    /// 차트 시트 · 매크로 시트 · 대화 상자 시트 (셀 없는 시트: chart · macro · dialog)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    /// 시트 배경 그림 (images 의 id)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub background: Option<String>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub background_edited: bool,
    /// 슬라이서 (표 · 피벗 필터 단추 창)
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub slicers: Vec<SheetSlicer>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub slicers_edited: bool,
    /// 스레드 메모 (Microsoft 365 메모: 답글 · 해결)
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub threads: Vec<CommentThread>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub threads_edited: bool,
    /// 시나리오 (가상 분석)
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub scenarios: Vec<Scenario>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub scenarios_edited: bool,
    /// 사용자 지정 보기 (시트 쪽 설정, guid 로 통합 문서 보기와 짝)
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub custom_views: Vec<SheetCustomView>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub custom_views_edited: bool,
    /// 범위에 붙은 쿼리 표 (이름 = 시트 범위 이름, 데이터 연결 번호)
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub query_tables: Vec<QueryTableRef>,
    /// 양식 컨트롤 (단추 · 확인란 · 옵션 단추 · 콤보 상자 · 목록 상자 · 스크롤 막대 · 스핀 단추 · 레이블 · 그룹 상자)
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub controls: Vec<FormControl>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub controls_edited: bool,
    /// 시간 표시 막대
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub timelines: Vec<SheetTimeline>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub timelines_edited: bool,
}

/// 사용자 지정 보기의 시트 설정
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SheetCustomView {
    pub guid: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub zoom: Option<u32>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub hide_grid: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub hide_headers: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub show_formulas: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub hide_zeros: bool,
    /// 숨긴 행 · 열이 있다 (목록은 Z_guid_.wvu.Rows · Cols 이름에)
    #[serde(default, skip_serializing_if = "is_false")]
    pub hidden_rows: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub hidden_cols: bool,
    /// 시트 숨김
    #[serde(default, skip_serializing_if = "is_false")]
    pub hidden: bool,
    /// pageBreakPreview · pageLayout
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub view: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub top_left: Option<String>,
    /// 인쇄 설정을 담았다
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page: Option<PageSetup>,
    /// 원본 XML (고치지 않은 보기는 그대로 쓴다)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub raw: Option<String>,
}

/// 사용자 지정 보기 (통합 문서 쪽: 이름 · 활성 시트)
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomView {
    pub name: String,
    pub guid: String,
    #[serde(default)]
    pub active_sheet_id: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub raw: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SplitPane {
    /// 위쪽 창 높이 · 왼쪽 창 너비 (pt, 0 이면 나누지 않음)
    pub y: f64,
    pub x: f64,
    /// 아래 · 오른쪽 창의 첫 행 · 열
    #[serde(default)]
    pub top_row: u32,
    #[serde(default)]
    pub left_col: u32,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SheetSlicer {
    pub name: String,
    pub caption: String,
    /// 슬라이서 캐시 이름 (정의된 이름과 같다)
    pub cache: String,
    /// 표 슬라이서: 표 이름 · 열 이름
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub table: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub column: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub style: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub column_count: Option<u32>,
    /// 피벗 슬라이서 (보기만)
    #[serde(default, skip_serializing_if = "is_false")]
    pub pivot: bool,
    /// 파일에 있던 슬라이서
    #[serde(default, skip_serializing_if = "is_false")]
    pub raw: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SlicerCache {
    pub name: String,
    pub part: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub table_id: Option<u32>,
    /// 표 안 열 번호 (1부터)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub column: Option<u32>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub pivot: bool,
    /// 피벗 슬라이서: 피벗 테이블 이름 · 필드 이름
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pivot_table: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
}

/// 양식 컨트롤 (VML x:ClientData)
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FormControl {
    /// Button · Checkbox · Radio · Drop · List · Scroll · Spin · Label · GBox · Edit
    pub kind: String,
    /// [열, 열 안 px, 행, 행 안 px]
    pub from: [f64; 4],
    pub to: [f64; 4],
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    /// 지정한 매크로 (FmlaMacro)
    #[serde(default, rename = "macro", skip_serializing_if = "Option::is_none")]
    pub macro_name: Option<String>,
    /// 셀 연결 (FmlaLink) · 입력 범위 (FmlaRange)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub link: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub range: Option<String>,
    /// 확인란 · 옵션 단추: 0 꺼짐 · 1 켜짐 · 2 혼합
    #[serde(default, skip_serializing_if = "is_zero_u32")]
    pub checked: u32,
    /// 콤보 · 목록: 고른 항목 (1부터, 0 없음)
    #[serde(default, skip_serializing_if = "is_zero_u32")]
    pub sel: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub val: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub inc: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page: Option<i64>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub horiz: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub first_button: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub drop_lines: Option<u32>,
    /// VML 모양 번호 (_x0000_s1025 → 1025)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shape_id: Option<u32>,
}

fn is_zero_u32(v: &u32) -> bool {
    *v == 0
}

/// 시간 표시 막대 캐시 (파일에서 읽은 것)
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimelineCache {
    pub name: String,
    pub part: String,
    #[serde(default)]
    pub pivot: String,
    #[serde(default)]
    pub field: String,
}

/// 시간 표시 막대 (피벗 테이블 날짜 필드를 기간으로 거르는 창)
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SheetTimeline {
    pub name: String,
    pub caption: String,
    pub cache: String,
    /// 거르는 피벗 테이블 · 날짜 필드
    #[serde(default)]
    pub pivot: String,
    #[serde(default)]
    pub field: String,
    /// 0 연 · 1 분기 · 2 월 · 3 일
    #[serde(default)]
    pub level: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub style: Option<String>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub raw: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommentThread {
    pub row: u32,
    pub col: u32,
    /// 첫 메모 id (GUID)
    pub id: String,
    #[serde(default, skip_serializing_if = "is_false")]
    pub done: bool,
    pub comments: Vec<ThreadComment>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreadComment {
    pub id: String,
    pub person_id: String,
    /// 표시 이름 (사람 목록에서)
    #[serde(default)]
    pub author: String,
    /// ISO 날짜 · 시간
    #[serde(default)]
    pub date: String,
    pub text: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Person {
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub user_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider_id: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProtectedRange {
    pub name: String,
    pub ranges: Vec<Range>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub password: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub algorithm: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hash: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub salt: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spin: Option<u32>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IgnoredError {
    pub ranges: Vec<Range>,
    /// evalError · numberStoredAsText · formula · formulaRange · unlockedFormula · emptyCellReference · twoDigitTextYear · listDataValidation · calculatedColumn
    pub kinds: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Scenario {
    pub name: String,
    /// 바꿀 칸과 값
    pub cells: Vec<ScenarioCell>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub comment: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub user: Option<String>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub locked: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub hidden: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScenarioCell {
    pub row: u32,
    pub col: u32,
    pub value: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BookProtection {
    #[serde(default, skip_serializing_if = "is_false")]
    pub structure: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub windows: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub password: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub algorithm: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hash: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub salt: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spin: Option<u32>,
}

/// 문서 속성 (docProps/core.xml)
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocProps {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subject: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub creator: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub keywords: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub category: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_modified_by: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub created: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub modified: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PivotTable {
    pub name: String,
    /// 원본 범위 ("시트!A1:E100")
    pub source: String,
    /// 표 왼쪽 위
    pub row: u32,
    pub col: u32,
    #[serde(default)]
    pub rows: Vec<String>,
    #[serde(default)]
    pub cols: Vec<String>,
    #[serde(default)]
    pub values: Vec<PivotValue>,
    #[serde(default)]
    pub filters: Vec<PivotFilter>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub style: Option<String>,
    /// 그린 범위 (location)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub area: Option<Range>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub filter_area: Option<Range>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub raw: Option<String>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub edited: bool,
    /// 숨긴 항목 (행 레이블 필터 · 슬라이서)
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub hidden: Vec<PivotItems>,
    /// 날짜 기간 필터 (시간 표시 막대)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub date_filter: Option<PivotDateFilter>,
    /// 캐시 번호 (x14 pivotCacheId: 슬라이서 · 시간 표시 막대가 가리킨다)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cache_id: Option<u32>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PivotItems {
    pub field: String,
    pub items: Vec<String>,
}

/// 날짜 기간 (일련번호, 끝 날 포함)
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PivotDateFilter {
    pub field: String,
    pub start: f64,
    pub end: f64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PivotValue {
    pub field: String,
    /// sum · count · average · max · min · product
    pub func: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PivotFilter {
    pub field: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub item: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SparklineGroup {
    /// line · column · stacked(승패)
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub negative_color: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub marker_color: Option<String>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub markers: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub high: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub low: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub first: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub last: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub negative: bool,
    /// 스파크라인들: 데이터 범위("시트!A2:E2") · 그릴 칸
    pub items: Vec<Sparkline>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Sparkline {
    pub source: String,
    pub row: u32,
    pub col: u32,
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
    /// 쿼리 표: 데이터 연결 번호 (queryTable connectionId)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub connection_id: Option<u32>,
    /// 원본 표 부분 경로 (새 표는 없음)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub raw: Option<String>,
    /// 표 필터 (열 번호는 표 안에서 0부터) · 고쳤다
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub filter_columns: Vec<FilterColumn>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub filters_edited: bool,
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
    /// 머리글 · 바닥글 (Excel 코드: &L &C &R · &P 쪽 번호 · &N 전체 쪽 · &D 날짜 · &T 시간 · &F 파일 · &A 시트)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub header: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub footer: Option<String>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub different_first: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub first_header: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub first_footer: Option<String>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub different_odd_even: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub even_header: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub even_footer: Option<String>,
    /// 첫 페이지 번호 (없으면 자동)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub first_page: Option<u32>,
    /// 페이지 순서: 행 우선(overThenDown)
    #[serde(default, skip_serializing_if = "is_false")]
    pub over_then_down: bool,
    /// 흑백 · 간단하게 인쇄
    #[serde(default, skip_serializing_if = "is_false")]
    pub black_and_white: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub draft: bool,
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
    /// 데이터 표 (가상 분석 › 데이터 표, {=TABLE(...)}): 결과 범위의 왼쪽 위 칸에만
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data_table: Option<DataTable>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct DataTable {
    /// 결과 범위 ("B2:D5")
    #[serde(rename = "ref")]
    pub area: String,
    /// 행 입력 칸 (1변수 행 방향이거나 2변수) · 열 입력 칸
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub r1: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub r2: Option<String>,
    /// 2변수 표
    #[serde(default, rename = "dt2D", skip_serializing_if = "is_false")]
    pub two_d: bool,
    /// 1변수 표가 행 방향 (입력 값이 한 행에)
    #[serde(default, skip_serializing_if = "is_false")]
    pub dtr: bool,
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
    /// 원본 묶음 안 몇째 cfRule 인지 (고치지 않았으면 원본 요소를 쓴다)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub raw: Option<u32>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub edited: bool,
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
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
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
    /// 도형 · 텍스트 상자 · 선
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shape: Option<ShapeSpec>,
    /// 슬라이서 (Sheet.slicers 의 이름)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub slicer: Option<String>,
    /// 시간 표시 막대 (Sheet.timelines 의 이름)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub timeline: Option<String>,
    /// SVG 그림 (Workbook.images 열쇠, image 는 PNG 대체 그림)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub svg: Option<String>,
    /// 3D 모델
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model3d: Option<Model3d>,
    /// SmartArt
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub smartart: Option<SmartArt>,
    /// 그리지 못하는 원본 요소 (그룹 · OLE 개체 등): 차례만 지키고 그대로 옮긴다
    #[serde(default, skip_serializing_if = "is_false")]
    pub opaque: bool,
    /// 대체 텍스트 (접근성)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub alt: Option<String>,
    /// 이름 (cNvPr name)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
}

/// 3D 모델 (GLB)
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Model3d {
    /// GLB (Workbook.images 열쇠, data URL)
    pub glb: String,
    /// 회전 (도): x · y · z
    #[serde(default)]
    pub rot: [f64; 3],
    /// 모델 단위 → 미터 · 가운데 (모델 단위): 새로 넣을 때 화면 쪽이 잰다
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fit: Option<[f64; 4]>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub edited: bool,
}

/// SmartArt: 레이아웃 · 글 목록 · (그려 둔) 도형들
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SmartArt {
    /// 레이아웃 uniqueId (urn:microsoft.com/office/officeart/2005/8/layout/default)
    pub layout: String,
    /// 레이아웃 범주 (list · process · cycle · hierarchy · relationship · matrix · pyramid …)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub category: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub style: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub colors: Option<String>,
    #[serde(default)]
    pub nodes: Vec<SmartNode>,
    /// Excel 이 그려 둔 도형 (틀 안 비율 0~1)
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub shapes: Vec<GroupShape>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub edited: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SmartNode {
    pub text: String,
    /// 0 부터 (들여쓰기 수준)
    #[serde(default)]
    pub level: u32,
}

/// 묶음 안 도형 (틀에 대한 비율)
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupShape {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    pub shape: ShapeSpec,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShapeSpec {
    /// 미리 정한 모양 (rect · roundRect · ellipse · triangle · rightArrow · line · straightConnector1 …)
    pub prst: String,
    /// 수식 (Office Math): 그리기용 MathML · 저장용 OMML (m:oMathPara)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mathml: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub omml: Option<String>,
    /// 텍스트 상자
    #[serde(default, skip_serializing_if = "is_false")]
    pub text_box: bool,
    /// 선 (연결선): cxnSp
    #[serde(default, skip_serializing_if = "is_false")]
    pub connector: bool,
    /// 채우기 색 (없으면 채우기 없음)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fill: Option<String>,
    /// 윤곽선 색 · 두께(pt) · 대시 (없으면 선 없음)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line_width: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dash: Option<String>,
    /// 선 끝 모양 (triangle · arrow · stealth · oval · diamond)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub head: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tail: Option<String>,
    /// 글 (문단은 줄바꿈)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub font_size: Option<f64>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub bold: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub italic: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub underline: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub font: Option<String>,
    /// 가로 맞춤 (l · ctr · r) · 세로 (t · ctr · b)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub align: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub anchor: Option<String>,
    /// 회전 (도) · 뒤집기
    #[serde(default, skip_serializing_if = "is_zero_f")]
    pub rot: f64,
    #[serde(default, skip_serializing_if = "is_false")]
    pub flip_h: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub flip_v: bool,
    /// 고쳤다 (저장할 때 요소를 새로 쓴다)
    #[serde(default, skip_serializing_if = "is_false")]
    pub edited: bool,
}

fn is_zero_f(v: &f64) -> bool {
    *v == 0.0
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
    /// 거품형: 거품 크기 범위
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub size_ref: Option<String>,
    /// 혼합형: 이 계열의 종류 (column · line · area) · 보조 축
    #[serde(default, rename = "type", skip_serializing_if = "Option::is_none")]
    pub series_type: Option<String>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub secondary: bool,
}
