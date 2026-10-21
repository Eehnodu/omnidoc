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
}

export interface DefinedName {
  name: string;
  value: string;
  sheet?: number;
}

export interface Sheet {
  name: string;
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
  /** 화면에서 건 필터 (저장하지 않는다: 숨긴 행만 남는다) */
  filterColumns?: FilterColumn[];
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
}

export interface ChartSpec {
  /** column · bar · line · area · pie · doughnut · scatter */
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
