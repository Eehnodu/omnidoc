/** 스프레드시트(XLSX) 모델 — src-tauri/src/workbook.rs와 같은 모양. 행 · 열 번호는 0부터. */

export interface Workbook {
  sheets: Sheet[];
  /** 셀 모양 (번호 = 파일의 cellXfs 순서, 편집으로 만든 모양은 뒤에) */
  styles: CellStyle[];
  /** 원본 cellXfs 개수 */
  originalStyles: number;
  date1904?: boolean;
  active: number;
  definedNames?: DefinedName[];
  defaultFont: Font;
  source?: number;
  images: Record<string, string>;
  /** 테마 색: dk1 · lt1 · dk2 · lt2 · accent1~6 (표 스타일 그리기용) */
  theme?: string[];
  /** VBA 매크로 (.xlsm) */
  macros?: VbaModule[];
  /** 모듈을 고치거나 더하거나 지웠다 */
  macrosEdited?: boolean;
  /** 계산 옵션: manual (수동) · autoNoTable (데이터 표 제외 자동). 없으면 자동 */
  calcMode?: "manual" | "autoNoTable";
  /** 반복 계산 (순환 참조) */
  iterate?: boolean;
  iterateCount?: number;
  iterateDelta?: number;
  calcEdited?: boolean;
  /** 통합 문서 보호 (구조 · 창) */
  bookProtection?: BookProtection;
  bookProtectionEdited?: boolean;
  /** 슬라이서 캐시 (파일에서 읽은 것) */
  slicerCaches?: { name: string; part: string; tableId?: number; column?: number; pivot?: boolean; pivotTable?: string; source?: string }[];
  timelineCaches?: { name: string; part: string; pivot: string; field: string }[];
  /** 스레드 메모를 쓴 사람들 */
  persons?: Person[];
  personsEdited?: boolean;
  /** 문서 속성 */
  props?: DocProps;
  propsEdited?: boolean;
  /** 사용자 지정 보기 */
  customViews?: CustomView[];
  customViewsEdited?: boolean;
  /** 데이터 연결 · Power Query */
  connections?: Connection[];
  queries?: { name: string; formula: string }[];
}

export interface Connection {
  id: number;
  name: string;
  description?: string;
  /** 1 ODBC · 4 웹 · 5 OLE DB · 6 텍스트 */
  kind: number;
  connection?: string;
  command?: string;
  sourceFile?: string;
  delimiter?: string;
  url?: string;
  refreshOnLoad?: boolean;
  mashup?: boolean;
}

export interface CustomView {
  name: string;
  guid: string;
  activeSheetId: number;
  raw?: string;
}

/** 사용자 지정 보기의 시트 설정 (숨긴 행 · 열 목록은 Z_guid_.wvu.Rows · Cols 이름에) */
export interface SheetCustomView {
  guid: string;
  zoom?: number;
  hideGrid?: boolean;
  hideHeaders?: boolean;
  showFormulas?: boolean;
  hideZeros?: boolean;
  hiddenRows?: boolean;
  hiddenCols?: boolean;
  hidden?: boolean;
  view?: string;
  topLeft?: string;
  page?: PageSetup;
  raw?: string;
}

export interface DefinedName {
  name: string;
  value: string;
  sheet?: number;
  /** 이름 관리자에 안 보이는 이름 */
  hidden?: boolean;
}

export interface Sheet {
  name: string;
  /** VBA 코드 이름 (Sheet1) */
  codeName?: string;
  part: string;
  sheetId: number;
  rows: Row[];
  cols: ColInfo[];
  /** 기본 열 너비 (Excel 글자 수) */
  defaultColWidth: number;
  /** 기본 행 높이 (pt) */
  defaultRowHeight: number;
  merges: Range[];
  /** 틀 고정: [위 행 수, 왼쪽 열 수] */
  freeze?: [number, number];
  showGrid: boolean;
  hidden?: boolean;
  tabColor?: string;
  zoom?: number;
  pictures?: SheetPicture[];
  conditional?: CondFormat[];
  links?: SheetLink[];
  notes?: SheetNote[];
  validations?: Validation[];
  ops?: StructOp[];
  dirty?: boolean;
  autoFilter?: AutoFilter;
  /** 편집으로 바꾼 목록 (저장할 때 모델에서 새로 쓴다) */
  condEdited?: boolean;
  validEdited?: boolean;
  notesEdited?: boolean;
  filterEdited?: boolean;
  page?: PageSetup;
  pageEdited?: boolean;
  tabColorEdited?: boolean;
  picsEdited?: boolean;
  /** 지운 원본 그림 (원본 그림 부분의 요소 번호) */
  removedPictures?: number[];
  /** 표 (ListObject) */
  tables?: SheetTable[];
  tablesEdited?: boolean;
  /** 지운 원본 표 부분 경로 */
  removedTables?: string[];
  protection?: SheetProtection;
  protectionEdited?: boolean;
  /** 범위 편집 허용 */
  protectedRanges?: ProtectedRange[];
  /** 오류 검사에서 무시한 칸 */
  ignoredErrors?: IgnoredError[];
  ignoredEdited?: boolean;
  /** 수동 페이지 나누기: 이 행 · 열(0부터)에서 새 페이지 */
  rowBreaks?: number[];
  colBreaks?: number[];
  breaksEdited?: boolean;
  /** 윤곽 요약 행이 데이터 위 (부분합 "데이터 아래에 요약 표시" 끔) · 요약 열이 왼쪽 */
  summaryAbove?: boolean;
  summaryLeft?: boolean;
  /** 행 · 열 머리글 숨김 */
  hideHeaders?: boolean;
  /** 결과 대신 수식 */
  showFormulas?: boolean;
  /** 0 값 숨기기 */
  hideZeros?: boolean;
  /** 창 나누기 (pt) */
  split?: SplitPane;
  /** 통합 문서 보기 */
  view?: "pageBreakPreview" | "pageLayout";
  /** 셀 없는 시트: 차트 시트 · 매크로 시트 · 대화 상자 시트 */
  kind?: "chart" | "macro" | "dialog";
  /** 배경 그림 (images 의 id) */
  background?: string;
  backgroundEdited?: boolean;
  /** 슬라이서 */
  slicers?: SheetSlicer[];
  slicersEdited?: boolean;
  /** 스레드 메모 (답글 · 해결) */
  threads?: CommentThread[];
  threadsEdited?: boolean;
  /** 시나리오 */
  scenarios?: Scenario[];
  scenariosEdited?: boolean;
  sparklines?: SparklineGroup[];
  sparklinesEdited?: boolean;
  pivots?: PivotTable[];
  pivotsEdited?: boolean;
  /** 지운 원본 피벗 테이블 부분 경로 */
  removedPivots?: string[];
  customViews?: SheetCustomView[];
  customViewsEdited?: boolean;
  timelines?: SheetTimeline[];
  timelinesEdited?: boolean;
  /** 범위에 붙은 쿼리 표 (이름 = 시트 범위 이름) */
  queryTables?: { name: string; connectionId: number }[];
  /** 양식 컨트롤 */
  controls?: FormControl[];
  controlsEdited?: boolean;
}

/** 양식 컨트롤 (단추 · 확인란 · 옵션 단추 · 콤보 상자 · 목록 상자 · 스크롤 막대 · 스핀 단추 · 레이블 · 그룹 상자) */
export interface FormControl {
  /** Button · Checkbox · Radio · Drop · List · Scroll · Spin · Label · GBox · Edit */
  kind: string;
  from: [number, number, number, number];
  to: [number, number, number, number];
  text?: string;
  macro?: string;
  link?: string;
  range?: string;
  checked?: number;
  sel?: number;
  min?: number;
  max?: number;
  val?: number;
  inc?: number;
  page?: number;
  horiz?: boolean;
  firstButton?: boolean;
  dropLines?: number;
  shapeId?: number;
}

export interface PivotTable {
  name: string;
  /** 원본 범위 ("시트!A1:E100", 첫 행이 필드 이름) */
  source: string;
  /** 표 왼쪽 위 (필터는 그 위 행들에) */
  row: number;
  col: number;
  rows: string[];
  cols: string[];
  values: { field: string; func: string; name?: string }[];
  filters: { field: string; item?: string }[];
  style?: string;
  /** 지금 그린 범위 · 필터 범위 */
  area?: Range;
  filterArea?: Range;
  /** 원본 피벗 테이블 부분 경로 */
  raw?: string;
  edited?: boolean;
  /** 숨긴 항목 (행 레이블 필터 · 슬라이서) */
  hidden?: { field: string; items: string[] }[];
  /** 날짜 기간 필터 (시간 표시 막대, 일련번호 · 끝 날 포함) */
  dateFilter?: { field: string; start: number; end: number };
  /** 캐시 번호 (슬라이서 · 시간 표시 막대가 가리킨다) */
  cacheId?: number;
}

/** 시간 표시 막대 */
export interface SheetTimeline {
  name: string;
  caption: string;
  cache: string;
  pivot: string;
  field: string;
  /** 0 연 · 1 분기 · 2 월 · 3 일 */
  level: number;
  style?: string;
  raw?: boolean;
}

export interface SparklineGroup {
  /** line · column · stacked(승패) */
  kind: string;
  color?: string;
  negativeColor?: string;
  markerColor?: string;
  markers?: boolean;
  high?: boolean;
  low?: boolean;
  first?: boolean;
  last?: boolean;
  negative?: boolean;
  items: { source: string; row: number; col: number }[];
}

export interface SheetProtection {
  /** 옛 16비트 암호 해시 */
  password?: string;
  algorithm?: string;
  hash?: string;
  salt?: string;
  spin?: number;
  /** 보호 중에도 허용할 일 (formatCells · insertRows · sort · autoFilter …) */
  allow?: string[];
  noSelectLocked?: boolean;
  noSelectUnlocked?: boolean;
}

export interface SheetTable {
  /** 표 이름 */
  name: string;
  id?: number;
  range: Range;
  /** 머리글 행 */
  header: boolean;
  /** 요약 행 */
  totals?: boolean;
  /** 표 스타일 (TableStyleMedium2 …) */
  style?: string;
  bandedRows?: boolean;
  bandedCols?: boolean;
  firstCol?: boolean;
  lastCol?: boolean;
  /** 열 이름 (머리글 글) */
  columns: string[];
  /** 필터 단추 */
  filter?: boolean;
  /** 원본 표 부분 경로 (새 표는 없음) */
  raw?: string;
  /** 쿼리 표: 데이터 연결 번호 */
  connectionId?: number;
  /** 표 필터 (열 번호는 표 안에서 0부터) · 고쳤다 (저장할 때 autoFilter 를 새로 쓴다) */
  filterColumns?: FilterColumn[];
  filtersEdited?: boolean;
}

export interface PageSetup {
  orientation?: "portrait" | "landscape";
  /** 용지 번호 (9 = A4, 1 = Letter, 8 = A3, 11 = A5, 5 = Legal, 13 = B5) */
  paper?: number;
  /** 배율 (%) */
  scale?: number;
  /** 한 페이지에 맞추기 (너비 · 높이 쪽 수, 0은 자동) */
  fit?: boolean;
  fitWidth?: number;
  fitHeight?: number;
  /** 여백 (인치): 왼쪽 · 오른쪽 · 위쪽 · 아래쪽 · 머리글 · 바닥글 */
  margins?: [number, number, number, number, number, number];
  gridlines?: boolean;
  headings?: boolean;
  centerH?: boolean;
  centerV?: boolean;
  /** 머리글 · 바닥글 (&L &C &R 구역, &P 쪽 · &N 전체 쪽 · &D 날짜 · &T 시간 · &F 파일 · &A 시트) */
  header?: string;
  footer?: string;
  differentFirst?: boolean;
  firstHeader?: string;
  firstFooter?: string;
  differentOddEven?: boolean;
  evenHeader?: string;
  evenFooter?: string;
  firstPage?: number;
  overThenDown?: boolean;
  blackAndWhite?: boolean;
  draft?: boolean;
}

export interface AutoFilter {
  range: Range;
  /** 거른 열 (범위 안 몇째 열 · 보일 값들) */
  columns?: FilterColumn[];
}

export interface FilterColumn {
  col: number;
  values: string[];
  /** 빈 칸도 보인다 */
  blank?: boolean;
}

export interface Row {
  index: number;
  height?: number;
  hidden?: boolean;
  style?: number;
  /** 그룹(윤곽) 수준 1~7 */
  outline?: number;
  /** 그룹을 접었다 (요약 행) */
  collapsed?: boolean;
  cells: Cell[];
}

export type CellValue =
  | { t: "empty" }
  | { t: "number"; v: number }
  | { t: "text"; v: string }
  | { t: "bool"; v: boolean }
  | { t: "error"; v: string };

export interface Cell {
  col: number;
  value: CellValue;
  /** 수식 ("=" 없이) */
  formula?: string;
  array?: string;
  style: number;
  /** 원본 공유 문자열 번호 */
  sst?: number;
  /** 넘침(동적 배열) 자리에 사용자가 직접 넣은 값 (넘친 값으로 덮지 않는다) */
  pinned?: boolean;
  rich?: RichRun[];
  /** 데이터 표 (가상 분석): 결과 범위 왼쪽 위 칸에만 */
  dataTable?: DataTable;
}

export interface RichRun {
  text: string;
  font?: Font;
}

export interface ColInfo {
  min: number;
  max: number;
  width?: number;
  hidden?: boolean;
  style?: number;
  outline?: number;
  collapsed?: boolean;
}

export interface Range {
  r1: number;
  c1: number;
  r2: number;
  c2: number;
}

export interface StructOp {
  rows: boolean;
  at: number;
  count: number;
}

export interface Font {
  name: string;
  size: number;
  bold?: boolean;
  italic?: boolean;
  underline?: "single" | "double";
  strike?: boolean;
  color?: string;
  vert?: "superscript" | "subscript";
}

export interface Edge {
  style: string;
  color: string;
}

export interface CellStyle {
  font: Font;
  fill?: string;
  top?: Edge;
  bottom?: Edge;
  left?: Edge;
  right?: Edge;
  hAlign?: "left" | "center" | "right" | "justify" | "fill" | "centerContinuous" | "distributed";
  vAlign?: "top" | "center" | "bottom" | "justify" | "distributed";
  wrap?: boolean;
  shrink?: boolean;
  indent: number;
  rotation: number;
  numFmt: string;
  /** 시트 보호 때 고칠 수 있는 칸 (잠금 해제) */
  unlocked?: boolean;
  /** 시트 보호 때 수식 숨김 */
  hiddenFormula?: boolean;
}

export interface SheetPicture {
  image: string;
  /** [열, 열 안 px, 행, 행 안 px] */
  from: [number, number, number, number];
  to?: [number, number, number, number];
  size?: [number, number];
  /** 원본 그림 부분의 몇째 요소인지 (새로 넣은 그림은 없음) */
  raw?: number;
  /** 옮기거나 크기를 바꿨다 */
  moved?: boolean;
  /** 차트 (데이터 범위로 그린다) */
  chart?: ChartSpec;
  /** 도형 · 텍스트 상자 · 선 */
  shape?: ShapeSpec;
  /** 슬라이서 (Sheet.slicers 의 이름) */
  slicer?: string;
  /** 시간 표시 막대 (Sheet.timelines 의 이름) */
  timeline?: string;
  /** SVG 그림 (images 열쇠, image 는 PNG 대체 그림) */
  svg?: string;
  model3d?: Model3d;
  smartart?: SmartArt;
  /** 그리지 못하는 원본 요소 (그룹 · OLE): 차례만 지킨다 */
  opaque?: boolean;
  /** 대체 텍스트 · 이름 */
  alt?: string;
  name?: string;
}

export interface Model3d {
  /** GLB data URL 열쇠 */
  glb: string;
  /** 회전 (도) x · y · z */
  rot: [number, number, number];
  /** 모델 단위 → 미터 · 가운데 */
  fit?: [number, number, number, number];
  edited?: boolean;
}

export interface SmartNode {
  text: string;
  level: number;
}

export interface GroupShape {
  x: number;
  y: number;
  w: number;
  h: number;
  shape: ShapeSpec;
}

export interface SmartArt {
  layout: string;
  category?: string;
  style?: string;
  colors?: string;
  nodes: SmartNode[];
  /** Excel 이 그려 둔 도형 (틀 비율) */
  shapes?: GroupShape[];
  edited?: boolean;
}

export interface ShapeSpec {
  prst: string;
  /** 수식: 그리기용 MathML · 저장용 OMML */
  mathml?: string;
  omml?: string;
  textBox?: boolean;
  connector?: boolean;
  fill?: string;
  line?: string;
  /** pt */
  lineWidth?: number;
  dash?: string;
  head?: string;
  tail?: string;
  text?: string;
  fontSize?: number;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  color?: string;
  font?: string;
  /** l · ctr · r */
  align?: string;
  /** t · ctr · b */
  anchor?: string;
  rot?: number;
  flipH?: boolean;
  flipV?: boolean;
  edited?: boolean;
}

export interface ChartSpec {
  /** column · bar · line · area · pie · doughnut · scatter · radar · bubble · combo · stock */
  kind: string;
  /** clustered · stacked · percentStacked */
  grouping?: string;
  title?: string;
  /** r · b · t · l (없으면 범례 없음) */
  legend?: string;
  dataLabels?: boolean;
  series: ChartSeries[];
  /** 고쳤다 (저장할 때 차트 XML을 새로 쓴다) */
  edited?: boolean;
}

export interface ChartSeries {
  nameRef?: string;
  name?: string;
  catRef?: string;
  valRef: string;
  color?: string;
  /** 거품형: 거품 크기 */
  sizeRef?: string;
  /** 혼합형: 이 계열의 종류 (column · line · area) 와 보조 축 */
  type?: string;
  secondary?: boolean;
}

export interface CondFormat {
  ranges: Range[];
  rules: CondRule[];
  /** 원본 XML의 몇째 묶음인지 (새로 만든 것은 없음) */
  raw?: number;
}

export interface CondRule {
  kind: string;
  operator?: string;
  formulas?: string[];
  text?: string;
  style?: CondStyle;
  priority: number;
  stop?: boolean;
  rank?: number;
  percent?: boolean;
  bottom?: boolean;
  above?: boolean;
  stops?: { kind: string; value?: string; color?: string }[];
  /** 아이콘 집합 이름 (3Arrows · 3TrafficLights1 · 5Rating …) */
  iconSet?: string;
  reverse?: boolean;
  /** 아이콘만 보이기 */
  iconOnly?: boolean;
  /** 원본 묶음 안 몇째 규칙인지 · 고쳤다 (저장할 때 새로 쓴다) */
  raw?: number;
  edited?: boolean;
}

export interface CondStyle {
  color?: string;
  fill?: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  numFmt?: string;
}

export interface SheetLink {
  range: Range;
  url?: string;
  location?: string;
}

export interface SheetNote {
  row: number;
  col: number;
  author: string;
  text: string;
}

export interface Validation {
  ranges: Range[];
  /** list · whole · decimal · date · time · textLength · custom · none */
  kind: string;
  /** 첫째 값 (formula1) */
  source?: string;
  operator?: string;
  formula2?: string;
  allowBlank?: boolean;
  /** stop · warning · information */
  errorStyle?: string;
  errorTitle?: string;
  error?: string;
  promptTitle?: string;
  prompt?: string;
  raw?: number;
}

export interface VbaProc {
  name: string;
  kind: "sub" | "function" | "property";
  public: boolean;
  /** 인수 없는 Public Sub (매크로 대화 상자에 나온다) */
  runnable: boolean;
}

export interface VbaModule {
  name: string;
  kind: "standard" | "document" | "form" | "class";
  code: string;
  procs?: VbaProc[];
  /** 고친 모듈 (저장할 때 vbaProject.bin 에 새로 쓴다) */
  edited?: boolean;
}

export interface SplitPane {
  /** 위쪽 창 높이 · 왼쪽 창 너비 (pt) */
  y: number;
  x: number;
  topRow: number;
  leftCol: number;
}

export interface ProtectedRange {
  name: string;
  ranges: Range[];
  password?: string;
  algorithm?: string;
  hash?: string;
  salt?: string;
  spin?: number;
}

export interface IgnoredError {
  ranges: Range[];
  kinds: string[];
}

export interface ScenarioCell {
  row: number;
  col: number;
  value: string;
}

export interface Scenario {
  name: string;
  cells: ScenarioCell[];
  comment?: string;
  user?: string;
  locked?: boolean;
  hidden?: boolean;
}

export interface BookProtection {
  structure?: boolean;
  windows?: boolean;
  password?: string;
  algorithm?: string;
  hash?: string;
  salt?: string;
  spin?: number;
}

export interface DocProps {
  title?: string;
  subject?: string;
  creator?: string;
  keywords?: string;
  description?: string;
  category?: string;
  lastModifiedBy?: string;
  created?: string;
  modified?: string;
}

export interface DataTable {
  /** 결과 범위 ("B2:D5") */
  ref: string;
  /** 1변수: 입력 칸, 2변수: 행 입력 칸 */
  r1?: string;
  /** 2변수: 열 입력 칸 */
  r2?: string;
  dt2D?: boolean;
  /** 1변수 표가 행 방향 */
  dtr?: boolean;
}

export interface ThreadComment {
  id: string;
  personId: string;
  author: string;
  date: string;
  text: string;
}

export interface CommentThread {
  row: number;
  col: number;
  id: string;
  done?: boolean;
  comments: ThreadComment[];
}

export interface Person {
  id: string;
  name: string;
  userId?: string;
  providerId?: string;
}

export interface SheetSlicer {
  name: string;
  caption: string;
  cache: string;
  table?: string;
  column?: string;
  style?: string;
  columnCount?: number;
  pivot?: boolean;
  raw?: boolean;
}
