import { CSSProperties, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  ArrowDownToLine,
  ArrowUpToLine,
  Bold,
  Columns3,
  Grid2x2,
  Italic,
  Merge,
  Minus,
  PanelTopClose,
  Plus,
  Redo2,
  Rows3,
  Save,
  SaveAll,
  Sigma,
  Strikethrough,
  Underline,
  Undo2,
  WrapText,
  FoldVertical,
  ArrowDownAZ,
  ArrowDownZA,
  Search,
  X,
  Printer,
  Link2,
  Scissors,
  Copy,
  ClipboardPaste,
  Eraser,
  FunctionSquare,
  Calculator,
  Eye,
  FileDown,
  FileSpreadsheet,
  Table2,
  Paintbrush,
  PanelLeftClose,
  ListOrdered,
  Landmark,
  ToggleLeft,
  Type,
  CalendarClock,
  BookOpen,
  Pi,
  BarChart3,
  Info,
  Filter,
  RefreshCw,
  CopyMinus,
  ShieldCheck,
  BookLock,
  SquareDashedMousePointer,
  ChartNoAxesColumn,
  Accessibility,
  Highlighter,
  MessageSquarePlus,
  MessageSquareX,
  MessagesSquare,
  ChevronLeft,
  ChevronRight,
  Tags,
  PaintRoller,
  ListIndentDecrease,
  ListIndentIncrease,
  Maximize2,
  Columns2,
  FileCog,
  RotateCcw,
  Scaling,
  Ruler,
  StickyNote,
  ImagePlus,
  Palette,
  ListChecks,
  ChartColumn,
  ChartBar,
  ChartLine,
  ChartPie,
  ChartArea,
  ChartScatter,
  ArrowLeftRight,
  Type as TypeIcon,
  Tag,
  FileCode,
  ListVideo,
  ListPlus,
  ArrowRightToLine,
  ArrowLeftFromLine,
  TriangleAlert,
  ScanEye,
  Settings2,
  ListFilter,
  FilterX,
  ChartNetwork,
  FileInput,
  Wand2,
  SeparatorHorizontal,
  ImageOff,
  BringToFront,
  SendToBack,
  ZoomIn,
  Scan,
  Grid2x2Plus,
  FileText,
  FilePlus2,
  FileType2,
  ScanSearch,
  Shapes,
  TextCursorInput,
  PanelTop,
  Omega,
  PaintBucket,
  PenLine,
  MoveRight,
  Baseline,
  AlignVerticalJustifyCenter,
  RotateCw,
  MessageSquareText,
  Combine,
  FlaskConical,
  TrendingUp,
  LayoutTemplate,
  CalendarRange,
  Sparkles,
  Box,
  Network,
  Circle,
  Square,
  SquarePlus,
  SpellCheck,
  Database,
  PencilRuler,
  SlidersHorizontal,
} from "lucide-react";
import { autoFillTarget, columnChoices, copySheet, deleteCells, fillBack, fillInput, insertCells, moveCells, moveSheet, pasteSpecial, PasteOptions, printName, setPage, setPrintName, sortLevels, textToColumns } from "./editing";
import { MARGIN_PRESETS, MoveSheetDialog, PageSetupDialog, PAPERS, PasswordDialog, PasteSpecialDialog, ProtectDialog, ShiftChoice, ShiftDialog, SizeDialog, SortDialog, SparklineDialog, TableDialog, TextColumnsDialog } from "./EditDialogs";
import { addConditional, applyFilter, clearConditional, filterChoices, noteAt, refilter, removeDuplicates, setAutoFilter, setNote, setValidation, shownText, validationAt } from "./data";
import { CondDialog, CondKind, DuplicatesDialog, FilterMenu, NameManager, NoteDialog, ValidationDialog } from "./DataDialogs";
import Papa from "papaparse";
import SheetRibbon, { RibbonItem, RibbonTab } from "./SheetRibbon";
import FunctionDialog from "./FunctionDialog";
import FormatDialog from "./FormatDialog";
import { CATALOG, CATEGORIES, formulaContext, functionInfo, suggest, syntaxOf, toggleAbsolute } from "./formula/catalog";
import { openUrl } from "@tauri-apps/plugin-opener";
import PrintSheet, { PageLayoutView, printableSheets } from "./PrintSheet";
import { layoutPages } from "./pages";
import { CondManager } from "./CondManager";
import { addPivotSlicers, addSlicers, pickSlicerItem, removeSlicer, SLICER_STYLES, slicerColors } from "./slicers";
import { addTimeline, pickTimeline, removeTimeline, setTimelineLevel, TIMELINE_LEVELS } from "./timelines";
import { IconDialog, recolorSvg, svgDataUrl, svgToPng } from "./icons";
import { glbFit, loadGlb, snapshotGlb, VIEW_PRESETS } from "./model3d";
import { layoutName, SMARTART_COLORS, SMARTART_STYLES, SmartArtDialog, SmartArtTextPane } from "./smartart";
import { EquationDialog } from "./equation";
import { SpellDialog, SpellHit, spellCheck } from "./spell";
import { applyRefresh, QueriesPane, refreshSource } from "./queries";
import { anchorAt, CONTROL_KINDS, controlActions, controlRect, FormControlDialog } from "./formControls";
import { SlicerInsertDialog } from "./ViewDialogs";
import { addThread, CommentsPane, deleteThread, editComment, notesToThreads, replyThread, resolveThread, threadAt } from "./comments";
import { fillSeries, GotoDialog, GotoSpecialDialog, SeriesDialog, SpecialOptions, specialCells } from "./GotoTools";
import { InspectDialog } from "./ViewDialogs";
import { CustomViewsDialog, addCustomView, deleteCustomView, showCustomView } from "./customViews";
import { DocPropsDialog, EnterMove, KindSheet, OptionsDialog, PicturePropsDialog, SymbolDialog, ZoomDialog } from "./ViewDialogs";
import { newShape, SHAPE_COLORS, SHAPE_GROUPS } from "./shapes";
import { autoFill, currentRegion, findAll, FindHit, hideCols, hideRows, looksLikeHeader, replaceIn, sortRange } from "./ops";
import { loadImage, loadModel3d, newXlsxDocument, pickExportPath, pickImagePath, pickModelPath, pickSavePath, pickTextPath, readTextDocument, readXlsxDocument, saveTextFile, saveXlsxDocument } from "../../../api/document";
import { useLoaded } from "../../../hooks/useLoaded";
import { DocumentInfo } from "../../../types/document";
import { CellStyle, Connection, FormControl, PageSetup, Range, ShapeSpec, SheetPicture, VbaModule, Workbook } from "../../../types/sheet";
import ViewerShell, { ViewerError, ViewerLoading } from "../ViewerShell";
import { applyBorders, BorderKind, cellStyles, changeDecimals, NUMBER_FORMATS, SHEET_FONTS, SHEET_SIZES } from "./format";
import { quoteSheet } from "./formula/parse";
import { moveFormula } from "./formula/shift";
import {
  addSheet,
  applyStyle,
  autoSumFormula,
  Calc,
  cellName,
  Clip,
  clearRange,
  copyRange,
  deleteSheet,
  digitWidth,
  extent,
  fill,
  getCell,
  inputOf,
  insertDelete,
  MAX_COLS,
  MAX_ROWS,
  mergeAt,
  mergeRange,
  parseRangeName,
  paste,
  pxToWidth,
  rangeName,
  renameSheet,
  setColWidth,
  setInput,
  setLink,
  setRowHeight,
  sheetNameError,
  toScalar,
  unmergeRange,
  PT_TO_PX,
  recalc,
  circularCells,
  updateSheet,
  putCell,
  parseInput,
  rowPx,
  colInfo,
} from "./model";
import { formatValue } from "./numfmt";
import SheetGrid, { fontCss, indexAt, useGeometry } from "./SheetGrid";
import { CondEval } from "./conditional";
import { buildChart, CHART_KINDS, chartRange, PALETTE, parseRef } from "./chart";
import { addSparklines, sparklineMap, updateSparkGroup } from "./sparkline";
import { dateFields, newPivotName, pivotAt, pivotSource, renderPivot, updatePivot } from "./pivot";
import { MacroDialog, runnableSubs, VbaViewer } from "./MacroDialog";
import { fireEvent, MacroRun, runImmediate, runMacro, withMacros } from "./vba";
import { a1ToR1c1 } from "./vba/excel";
import { addSubtotals, applyAdvancedFilter, consolidate, flashFill, hasAdvancedFilter, importRows, invalidCells, removeSubtotals, showAllData } from "./datatools";
import { createDataTable, forecastSheet, goalSeek, scenarioSummary, showScenario } from "./whatif";
import { parseDelimited } from "./DataToolDialogs";
import { AdvancedFilterDialog, ConsolidateDialog, DataTableDialog, ForecastDialog, GoalSeekDialog, GoalSeekStatus, ImportTextDialog, ScenarioManager, SubtotalDialog } from "./DataToolDialogs";
import { cellIssue, IssueKind, sheetIssues, traceDependents, tracePrecedents, TraceArrow } from "./audit";
import { createNamesFromSelection, CreateNamesDialog, DefineNameDialog, ErrorCheckDialog, ErrorTag, EvaluateDialog, IterationDialog, toName, Watch, WatchWindow } from "./FormulaTools";
import PivotPanel, { PivotDialog } from "./PivotPanel";
import { checkPassword, isLocked, legacyHash, lockedRangeAt, PROTECT_OPTIONS, PROTECTED_MESSAGE, protectionViolation, unlockedRanges, inAllowedRange } from "./protect";
import { accessibilityIssues, AccessibilityPanel, AllowRangesDialog, BookProtectDialog, StatsDialog } from "./ReviewTools";
import { collapseCols, collapseRows, groupCols, groupRows, maxColLevel, showColLevel, showRowLevel } from "./outline";
import { createTable, filterTable, resizeTable, syncTableHeaders, TABLE_STYLES, tableAt, tableChoices, tableStyleLabel, tableToRange, toggleHeader, toggleTotals, updateTable } from "./tables";
import { parse, tokenize } from "./formula/parse";
import { Pos, SheetSel, selRange, useSheetEditor } from "./useSheetEditor";

const SHEET_SAVE_FORMATS = ["xlsx", "xlsm", "xltx", "xltm"];
import "../../../styles/sheet.css";
import "../../../styles/sheet-ribbon.css";
import { modernName, readXlsDocument } from "../../../api/legacy";

interface Props {
  doc: DocumentInfo;
  onStatus: (details: string[]) => void;
  onModified?: (modified: boolean) => void;
  onReopen?: (path: string) => void;
  onNew?: () => void;
}

/** 문서 불러오기: XLSX 는 그대로, 새 문서는 빈 통합 문서, CSV 는 빈 통합 문서에 칸으로 */
export async function loadSheetDoc(key: string): Promise<Workbook> {
  const [kind, path] = key.split("\u0000");
  if (kind === "new") return newXlsxDocument();
  if (kind === "csv") {
    const [wb, text] = await Promise.all([newXlsxDocument(), readTextDocument(path)]);
    const head = text.text.split(/\r?\n/).slice(0, 5).join("\n");
    const count = (d: string) => head.split(d).length - 1;
    const delimiter = [",", "\t", ";"].sort((a, b) => count(b) - count(a))[0];
    const stem = (path.split(/[\\/]/).pop() ?? "Sheet1").replace(/\.[^.]+$/, "").replace(/[\\/?*[\]:]/g, "_").slice(0, 31) || "Sheet1";
    const named = { ...wb, sheets: wb.sheets.map((x, i) => (i === 0 ? { ...x, name: stem, dirty: true } : x)) };
    return importRows(named, 0, { r: 0, c: 0 }, parseDelimited(text.text, delimiter), true);
  }
  // Excel 97-2003 (.xls) 은 XLSX 로 바꿔 연다 — 저장은 .xlsx 로
  if (kind === "xls") return readXlsDocument(path);
  return readXlsxDocument(path);
}

/** XLSX 시트 보기 · 고치기 */
export default function SheetViewer(props: Props) {
  const key = props.doc.path === "" ? "new\u0000" : props.doc.format === "csv" ? `csv\u0000${props.doc.path}` : props.doc.format === "xls" ? `xls\u0000${props.doc.path}` : `xlsx\u0000${props.doc.path}`;
  const state = useLoaded(loadSheetDoc, key);
  if (state.status === "loading") return <ViewerLoading />;
  if (state.status === "error") return <ViewerError message={state.message} />;
  return <SheetEditorView {...props} initial={state.value} />;
}

interface Editing {
  r: number;
  c: number;
  text: string;
  /** "enter": 바로 친 글 (방향키는 입력을 마치고 옮긴다), "edit": F2 · 두 번 누르기 (방향키는 글 안에서) */
  mode: "enter" | "edit";
  /** 수식에 참조를 고르는 중이면 그 참조가 시작하는 글 위치 */
  pickFrom?: number;
  /** 고르는 참조 범위 (점선) */
  pick?: { r1: number; c1: number; r2: number; c2: number } | null;
  /** 수식 입력줄에서 고치는 중 */
  bar?: boolean;
}

const ZOOMS = [50, 75, 90, 100, 125, 150, 200];
/** 새 메모 작성자 */
const NOTE_AUTHOR = "omnidoc";

function SheetEditorView({ doc, initial, onStatus, onModified, onReopen, onNew }: Props & { initial: Workbook }) {
  const ed = useSheetEditor(initial, syncTableHeaders, protectionViolation);
  const { wb, sheet: s, sel } = ed;
  const sheet = wb.sheets[s];
  const [editing, setEditing] = useState<Editing | null>(null);
  // 배율 · 수식 보기는 시트 보기 설정 (파일에 저장, 되돌리기 기록 없음)
  const zoom = (sheet.zoom ?? 100) / 100;
  const setZoom = useCallback((z: number | ((cur: number) => number)) => {
    ed.view((book, sh) => {
      const cur = (book.sheets[sh].zoom ?? 100) / 100;
      const pct = Math.round((typeof z === "function" ? z(cur) : z) * 100);
      const next = pct === 100 ? undefined : Math.max(10, Math.min(400, pct));
      return next === book.sheets[sh].zoom ? book : updateSheet(book, sh, (x) => ({ ...x, zoom: next }));
    });
  }, [ed]);
  const [notice, setNotice] = useState<string | null>(null);
  // 인쇄할 시트들 · PDF 로 저장할 경로 (없으면 인쇄 창)
  const [printing, setPrinting] = useState<{ sheets: number[]; pdf?: string } | null>(null);
  const [fnDialog, setFnDialog] = useState<{ category?: (typeof CATEGORIES)[number] } | null>(null);
  const [formatDialog, setFormatDialog] = useState(false);
  const showFormulas = !!sheet.showFormulas;
  const setShowFormulas = useCallback((f: (cur: boolean) => boolean) => ed.view((book, sh) => updateSheet(book, sh, (x) => ({ ...x, showFormulas: f(!!x.showFormulas) || undefined }))), [ed]);
  /** 수식 분석: 추적 화살표 · 이미 추적한 칸 · 오류 검사 · 조사식 · 수식 계산 */
  const [trace, setTrace] = useState<{ sheet: number; arrows: TraceArrow[]; prec: Set<string>; dep: Set<string> }>({ sheet: -1, arrows: [], prec: new Set(), dep: new Set() });
  const [errorCheckOn, setErrorCheckOn] = useState(true);
  const [errorDialog, setErrorDialog] = useState<number | null>(null);
  const [evalDialog, setEvalDialog] = useState(false);
  const [watches, setWatches] = useState<Watch[]>([]);
  const [watchOpen, setWatchOpen] = useState(false);
  const [defineName, setDefineName] = useState(false);
  const [createNames, setCreateNames] = useState(false);
  const [iterDialog, setIterDialog] = useState(false);
  const [condMgr, setCondMgr] = useState(false);
  /** 슬라이서 삽입 (표 열 고르기) */
  const [slicerDlg, setSlicerDlg] = useState(false);
  const [timelineDlg, setTimelineDlg] = useState(false);
  /** 스레드 메모 창 */
  const [commentsOpen, setCommentsOpen] = useState(false);
  /** 여러 범위 선택 (Ctrl+누르기 · 이동 옵션): 지금 범위 말고 더 고른 범위들 */
  const [extraSel, setExtraSel] = useState<Range[]>([]);
  const addingSel = useRef(false);
  const [gotoDlg, setGotoDlg] = useState<"goto" | "special" | null>(null);
  const [seriesDlg, setSeriesDlg] = useState(false);
  /** 파일: 속성 · 옵션 · Enter 뒤 이동 방향 (이 컴퓨터에 기억) */
  const [propsDlg, setPropsDlg] = useState(false);
  const [inspectDlg, setInspectDlg] = useState(false);
  const [optionsDlg, setOptionsDlg] = useState(false);
  const [enterMove, setEnterMove] = useState<EnterMove>(() => {
    try {
      return (localStorage.getItem("omnidoc.enterMove") as EnterMove) || "down";
    } catch {
      return "down";
    }
  });
  const enterStep = (back: boolean) => {
    const d = { down: [1, 0], up: [-1, 0], right: [0, 1], left: [0, -1], none: [0, 0] }[enterMove];
    return { dr: back ? -d[0] : d[0], dc: back ? -d[1] : d[1] };
  };
  /** 검토: 통합 문서 보호 · 범위 편집 허용 · 통계 · 접근성 */
  const [bookProtDlg, setBookProtDlg] = useState<"protect" | "unprotect" | null>(null);
  const [rangesDlg, setRangesDlg] = useState(false);
  const [statsDlg, setStatsDlg] = useState(false);
  const [a11yOpen, setA11yOpen] = useState(false);
  /** 글을 고치고 있는 도형 · 기호 대화 상자 · 크기 및 속성 */
  const [shapeEdit, setShapeEdit] = useState<number | null>(null);
  const [symbolDlg, setSymbolDlg] = useState(false);
  const [picPropsDlg, setPicPropsDlg] = useState(false);
  /** 보기: 수식 입력줄 보이기 · 확대/축소 대화 상자 */
  const [formulaBar, setFormulaBar] = useState(true);
  const [zoomDlg, setZoomDlg] = useState(false);
  /** 창 나누기: 두 번째 · 세 번째 창 스크롤 */
  const paneRefs = { tl: useRef<HTMLDivElement>(null), tr: useRef<HTMLDivElement>(null), bl: useRef<HTMLDivElement>(null) };
  /** 데이터 탭 대화 상자 */
  const [importDlg, setImportDlg] = useState<{ name: string; text: string; encoding: string } | null>(null);
  const [subtotalDlg, setSubtotalDlg] = useState(false);
  const [advDlg, setAdvDlg] = useState(false);
  const [consDlg, setConsDlg] = useState(false);
  const [goalDlg, setGoalDlg] = useState(false);
  const [goalStatus, setGoalStatus] = useState<{ before: Workbook; set: string; found: boolean; target: number; value: number | null } | null>(null);
  const [scenDlg, setScenDlg] = useState(false);
  const [dtDlg, setDtDlg] = useState(false);
  const [forecastDlg, setForecastDlg] = useState<{ timeline: string; values: string; last: number; step: number; dates: boolean } | null>(null);
  /** 잘못된 데이터 표시 (빨간 동그라미) */
  const [circles, setCircles] = useState<{ sheet: number; cells: { r: number; c: number }[] } | null>(null);
  /** 수동 계산: 마지막으로 계산한 통합 문서 (다르면 상태 줄에 "계산") */
  const calcBase = useRef(initial);
  /** 순환 참조 (반복 계산이 꺼져 있을 때, 이 시트 칸 먼저) */
  const circular = useMemo(() => {
    if (wb.iterate) return [];
    const n = sheet.rows.reduce((k, row) => k + row.cells.filter((c) => c.formula).length, 0);
    if (!n || n > 20000) return [];
    const all = circularCells(wb, s);
    return [...all.filter((k) => k.startsWith(`${s}:`)), ...all.filter((k) => !k.startsWith(`${s}:`))];
  }, [wb, s, sheet]);
  const [suggestIndex, setSuggestIndex] = useState(0);
  const [caret, setCaret] = useState<number | null>(null);
  const [filterMenu, setFilterMenu] = useState<{ col: number; left: number; top: number } | null>(null);
  const [dupDialog, setDupDialog] = useState(false);
  const [validDialog, setValidDialog] = useState(false);
  const [condDialog, setCondDialog] = useState<CondKind | null>(null);
  const [noteDialog, setNoteDialog] = useState<{ r: number; c: number } | null>(null);
  const [nameDialog, setNameDialog] = useState(false);
  const [showNotes, setShowNotes] = useState(false);
  const [pasteDialog, setPasteDialog] = useState(false);
  const [sortDialog, setSortDialog] = useState(false);
  const [splitDialog, setSplitDialog] = useState(false);
  const [sizeDialog, setSizeDialog] = useState<"row" | "col" | null>(null);
  const [moveDialog, setMoveDialog] = useState<number | null>(null);
  const [colorDialog, setColorDialog] = useState<number | null>(null);
  const [pageDialog, setPageDialog] = useState<false | "페이지" | "여백" | "머리글/바닥글" | "시트">(false);
  /** 표 만들기 (스타일) · 표 크기 바꾸기 */
  const [tableDialog, setTableDialog] = useState<{ style: string; resize?: string } | null>(null);
  /** 피벗 테이블 만들기 · 필드 목록 */
  const [pivotDialog, setPivotDialog] = useState(false);
  const [pivotPanel, setPivotPanel] = useState<string | null>(null);
  /** 스파크라인 만들기 (종류) */
  const [sparkDialog, setSparkDialog] = useState<string | null>(null);
  /** 시트 보호 · 해제 대화 상자 */
  const [protectDialog, setProtectDialog] = useState<"protect" | "unprotect" | null>(null);
  /** 표 필터 메뉴 */
  const [tableFilter, setTableFilter] = useState<{ table: string; col: number; left: number; top: number } | null>(null);
  /** 셀 삽입 · 삭제 (밀 방향 고르기) */
  const [shiftDialog, setShiftDialog] = useState<"insert" | "delete" | null>(null);
  /** 서식 복사: 고른 칸 모양을 다음에 고르는 범위에 (sticky면 Esc까지 계속) */
  const [painter, setPainter] = useState<{ clip: Clip; sticky: boolean } | null>(null);
  /** 고른 그림 (sheet.pictures 번호) */
  const [selectedPic, setSelectedPic] = useState<number | null>(null);
  useEffect(() => setSelectedPic(null), [s]);
  /** Alt+↓ 열 값 목록 */
  const [pickList, setPickList] = useState<string[] | null>(null);
  /** F4: 마지막 서식 동작 되풀이 */
  const repeatRef = useRef<((rg: Range) => void) | null>(null);
  // Ctrl+휠: 확대/축소 (10%씩, 10~400%)
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      setZoom((z) => Math.max(0.1, Math.min(4, Math.round((z + (e.deltaY < 0 ? 0.1 : -0.1)) * 10) / 10)));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);
  /** 입력을 마칠 때 데이터 유효성 검사 (계산기가 뒤에서 만들어지므로 ref로) */
  const validateRef = useRef<(r: number, c: number, text: string) => boolean>(() => true);
  const [linkDialog, setLinkDialog] = useState<{ url: string } | null>(null);
  const currentLink = sheet.links?.find((l) => sel.focus.r >= l.range.r1 && sel.focus.r <= l.range.r2 && sel.focus.c >= l.range.c1 && sel.focus.c <= l.range.c2);
  const [clip, setClip] = useState<{ clip: Clip; cut: boolean; sheet: number } | null>(null);
  const [view, setView] = useState({ left: 0, top: 0, w: 800, h: 600 });
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const barRef = useRef<HTMLInputElement>(null);
  const geo = useGeometry(sheet, wb, sel.focus, view);
  const range = selRange(sel);
  const focusCell = getCell(sheet, sel.focus.r, sel.focus.c);
  const focusStyle: CellStyle | undefined = wb.styles[focusCell?.style ?? 0];
  const focusNote = noteAt(sheet, sel.focus.r, sel.focus.c);

  useEffect(() => {
    onModified?.(ed.modified);
  }, [ed.modified, onModified]);
  useEffect(() => () => onModified?.(false), [onModified]);
  useEffect(() => {
    if (!notice || notice.endsWith("…")) return;
    const t = window.setTimeout(() => setNotice(null), 3500);
    return () => window.clearTimeout(t);
  }, [notice]);

  // 상태 줄: 고른 칸들의 합계 · 평균 · 개수 (Excel처럼, 여러 범위면 모두)
  useEffect(() => {
    const ext = extent(sheet);
    let count = 0;
    let nums = 0;
    let sum = 0;
    for (const one of [...extraSel, range]) {
      const r2 = Math.min(one.r2, ext.rows - 1);
      const c2 = Math.min(one.c2, ext.cols - 1);
      if ((r2 - one.r1 + 1) * (c2 - one.c1 + 1) > 200000) continue;
      for (const row of sheet.rows) {
        if (row.index < one.r1 || row.index > r2) continue;
        for (const cell of row.cells) {
          if (cell.col < one.c1 || cell.col > c2) continue;
          if (cell.value.t === "empty") continue;
          count++;
          if (cell.value.t === "number") {
            nums++;
            sum += cell.value.v;
          }
        }
      }
    }
    const details = [`시트 ${wb.sheets.length}개`];
    if (count > 1 || nums > 0) {
      const fmt = (v: number) => formatValue({ t: "number", v }, focusStyle?.numFmt && focusStyle.numFmt !== "General" && !focusStyle.numFmt.includes("y") ? focusStyle.numFmt : "#,##0.##########", wb.date1904).text;
      if (nums) details.push(`평균: ${fmt(sum / nums)}`);
      details.push(`개수: ${count}`);
      if (nums) details.push(`합계: ${fmt(sum)}`);
    }
    if (wb.calcMode === "manual" && wb !== calcBase.current) details.unshift("계산");
    if (circular.length) {
      const [, r, c] = circular[0].split(":").map(Number);
      details.unshift(`순환 참조: ${cellName(r, c)}`);
    }
    onStatus(details);
  }, [sheet, range.r1, range.r2, range.c1, range.c2, wb.sheets.length, wb.date1904, focusStyle, onStatus, wb, circular, extraSel]);

  const refocus = useCallback(() => inputRef.current?.focus({ preventScroll: true }), []);
  const deleteNote = () => {
    if (!focusNote) return;
    ed.apply((book, sh) => setNote(book, sh, sel.focus.r, sel.focus.c, null, ""));
    refocus();
  };
  useEffect(() => {
    if (!editing?.bar) refocus();
  }, [s, refocus, editing?.bar]);

  // ───── 고른 칸이 보이게 스크롤 ─────
  const reveal = useCallback(
    (p: Pos) => {
      const el = scrollRef.current;
      if (!el) return;
      const { rows, cols, headerW, frozenW, frozenH, fr, fc } = geo;
      if (p.c >= fc && p.c < cols.length - 1) {
        const left = cols[p.c] - frozenW;
        const right = cols[p.c + 1] - frozenW;
        const viewW = el.clientWidth / zoom - headerW - frozenW;
        if (left < el.scrollLeft / zoom) el.scrollLeft = left * zoom;
        else if (right > el.scrollLeft / zoom + viewW) el.scrollLeft = (right - viewW) * zoom;
      }
      if (p.r >= fr && p.r < rows.length - 1) {
        const top = rows[p.r] - frozenH;
        const bottom = rows[p.r + 1] - frozenH;
        const viewH = el.clientHeight / zoom - geo.headerH - frozenH;
        if (top < el.scrollTop / zoom) el.scrollTop = top * zoom;
        else if (bottom > el.scrollTop / zoom + viewH) el.scrollTop = (bottom - viewH) * zoom;
      }
    },
    [geo, zoom],
  );

  // ───── 입력 마치기 ─────
  /** Worksheet_Change 대기 (매크로 상태는 아래에서 정한다) */
  const queueChangeRef = useRef<((s: number, rg: Range) => void) | null>(null);
  // ───── 매크로 기록 ─────
  const [recording, setRecording] = useState<string | null>(null);
  const [recRelative, setRecRelative] = useState(false);
  const recLines = useRef<string[]>([]);
  const recPrev = useRef<{ s: number; r: number; c: number; rg: string } | null>(null);
  const vbaText = (t: string) => `"${t.replace(/"/g, '""')}"`;
  const record = (line: string) => {
    if (recording !== null) recLines.current.push(line);
  };
  const recordStyle = (before: CellStyle | undefined, after: CellStyle) => {
    if (recording === null || !before) return;
    const out: string[] = [];
    const f0 = before.font;
    const f1 = after.font;
    if (!!f0.bold !== !!f1.bold) out.push(`Selection.Font.Bold = ${f1.bold ? "True" : "False"}`);
    if (!!f0.italic !== !!f1.italic) out.push(`Selection.Font.Italic = ${f1.italic ? "True" : "False"}`);
    if (f0.underline !== f1.underline) out.push(`Selection.Font.Underline = ${f1.underline === "double" ? "xlUnderlineStyleDouble" : f1.underline ? "xlUnderlineStyleSingle" : "xlUnderlineStyleNone"}`);
    if (!!f0.strike !== !!f1.strike) out.push(`Selection.Font.Strikethrough = ${f1.strike ? "True" : "False"}`);
    if (f0.size !== f1.size) out.push(`Selection.Font.Size = ${f1.size}`);
    if (f0.name !== f1.name) out.push(`Selection.Font.Name = ${vbaText(f1.name)}`);
    const rgbOf = (hex: string) => `RGB(${parseInt(hex.slice(1, 3), 16)}, ${parseInt(hex.slice(3, 5), 16)}, ${parseInt(hex.slice(5, 7), 16)})`;
    if (f0.color !== f1.color) out.push(f1.color ? `Selection.Font.Color = ${rgbOf(f1.color)}` : "Selection.Font.ColorIndex = xlAutomatic");
    if (before.fill !== after.fill) out.push(after.fill ? `Selection.Interior.Color = ${rgbOf(after.fill)}` : "Selection.Interior.Pattern = xlNone");
    if (before.numFmt !== after.numFmt) out.push(`Selection.NumberFormat = ${vbaText(after.numFmt)}`);
    const h: Record<string, string> = { left: "xlLeft", center: "xlCenter", right: "xlRight", justify: "xlJustify", centerContinuous: "xlCenterAcrossSelection", distributed: "xlDistributed" };
    if (before.hAlign !== after.hAlign) out.push(`Selection.HorizontalAlignment = ${h[after.hAlign ?? ""] ?? "xlGeneral"}`);
    const v: Record<string, string> = { top: "xlTop", center: "xlCenter", justify: "xlJustify", distributed: "xlDistributed" };
    if (before.vAlign !== after.vAlign) out.push(`Selection.VerticalAlignment = ${v[after.vAlign ?? ""] ?? "xlBottom"}`);
    if (!!before.wrap !== !!after.wrap) out.push(`Selection.WrapText = ${after.wrap ? "True" : "False"}`);
    if (before.indent !== after.indent) out.push(`Selection.IndentLevel = ${after.indent}`);
    for (const side of ["top", "bottom", "left", "right"] as const)
      if (JSON.stringify(before[side]) !== JSON.stringify(after[side])) {
        const idx = { top: "xlEdgeTop", bottom: "xlEdgeBottom", left: "xlEdgeLeft", right: "xlEdgeRight" }[side];
        const e = after[side];
        out.push(e ? `Selection.Borders(${idx}).LineStyle = xlContinuous` : `Selection.Borders(${idx}).LineStyle = xlNone`);
        if (e && e.style !== "thin") out.push(`Selection.Borders(${idx}).Weight = ${e.style === "thick" ? "xlThick" : e.style === "medium" ? "xlMedium" : "xlThin"}`);
      }
    recLines.current.push(...out);
  };
  const startRecording = () => {
    let n = 1;
    const taken = new Set((wb.macros ?? []).flatMap((m) => m.code.match(/sub\s+[\p{L}\p{N}_]+/giu) ?? []).map((x) => x.replace(/^sub\s+/i, "").toLowerCase()));
    while (taken.has(`매크로${n}`)) n++;
    const name = window.prompt("매크로 이름", `매크로${n}`)?.trim();
    if (!name || !/^[\p{L}_][\p{L}\p{N}_]*$/u.test(name)) return;
    recLines.current = [];
    recPrev.current = { s, r: sel.focus.r, c: sel.focus.c, rg: rangeName(clipRange(range, sheet)) };
    setRecording(name);
  };
  const stopRecording = () => {
    const name = recording;
    setRecording(null);
    if (!name) return;
    const body = recLines.current.map((l) => `    ${l}`).join("\n");
    const mods = [...(wb.macros ?? [])];
    let k = mods.findIndex((m) => m.kind === "standard");
    if (k < 0) {
      mods.push({ name: "Module1", kind: "standard", code: "", edited: true });
      k = mods.length - 1;
    }
    const code = `${mods[k].code.replace(/\s*$/, "")}${mods[k].code.trim() ? "\n\n" : ""}Sub ${name}()\n'\n' ${name} 매크로\n'\n${body}\nEnd Sub\n`;
    mods[k] = { ...mods[k], code, procs: undefined, edited: true };
    ed.apply((book) => withMacros(book, mods));
  };
  // 선택 · 시트 바뀜 기록
  useEffect(() => {
    if (recording === null) return;
    const prev = recPrev.current;
    const rg = rangeName(clipRange(range, sheet));
    if (prev && prev.s === s && prev.rg === rg && prev.r === sel.focus.r && prev.c === sel.focus.c) return;
    const lines = recLines.current;
    if (prev && prev.s !== s) lines.push(`Sheets(${vbaText(sheet.name)}).Select`);
    let line: string;
    if (recRelative && prev) {
      const dr = range.r1 - prev.r;
      const dc = range.c1 - prev.c;
      const size = rangeName({ r1: 0, c1: 0, r2: range.r2 - range.r1, c2: range.c2 - range.c1 });
      line = `ActiveCell.Offset(${dr}, ${dc}).Range(${vbaText(size)}).Select`;
    } else line = `Range(${vbaText(rg)}).Select`;
    // 이어지는 선택은 마지막 것만
    if (lines.length && /\.Select$/.test(lines[lines.length - 1]) && !/^Sheets\(/.test(lines[lines.length - 1])) lines[lines.length - 1] = line;
    else lines.push(line);
    recPrev.current = { s, r: sel.focus.r, c: sel.focus.c, rg };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recording, sel, s]);

  const commit = useCallback(
    (move?: { dr: number; dc: number }) => {
      if (!editing) return;
      const { r, c, text } = editing;
      const original = inputOf(getCell(wb.sheets[s], r, c), wb.styles[getCell(wb.sheets[s], r, c)?.style ?? 0]);
      if (text !== original && !validateRef.current(r, c, text)) return;
      setEditing(null);
      const next = move ? clampPos({ r: r + move.dr, c: c + move.dc }) : { r, c };
      const nextSel = { anchor: next, focus: next };
      if (text !== original) {
        // 괄호를 닫지 않은 수식은 닫아 준다
        let t = text;
        if (t.startsWith("=")) {
          const open = (t.match(/\(/g) ?? []).length - (t.match(/\)/g) ?? []).length;
          if (open > 0) t += ")".repeat(open);
        }
        ed.apply((book, sh) => setInput(book, sh, r, c, t), nextSel);
        queueChangeRef.current?.(s, { r1: r, c1: c, r2: r, c2: c });
        if (recording !== null) {
          recLines.current.push(`ActiveCell.FormulaR1C1 = ${vbaText(t.startsWith("=") ? `=${a1ToR1c1(t.slice(1), r, c)}` : t)}`);
          // Enter 로 옮긴 선택은 Select 로 따로 기록된다
          recPrev.current = { s, r, c, rg: rangeName({ r1: r, c1: c, r2: r, c2: c }) };
        }
      } else ed.setSel(nextSel);
      reveal(next);
      refocus();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [editing, wb, s, ed, reveal, refocus, recording],
  );

  const cancel = useCallback(() => {
    setEditing(null);
    refocus();
  }, [refocus]);

  /** 보호된 시트의 암호 범위: 처음 고칠 때 암호를 묻는다 (맞으면 이번 동안 풀린다) */
  const askRangePassword = async (r: number, c: number) => {
    if (!sheet.protection) return true;
    const pr = lockedRangeAt(sheet, r, c);
    if (!pr || !isLocked(wb, sheet, getCell(sheet, r, c))) return true;
    const pw = window.prompt(`변경하려는 셀은 암호로 보호되어 있습니다 (${pr.name}).\n셀을 변경하려면 암호를 입력하십시오.`);
    if (pw === null) return false;
    if (!(await checkPassword({ password: pr.password, hash: pr.hash, salt: pr.salt, algorithm: pr.algorithm, spin: pr.spin, allow: [] }, pw))) {
      window.alert("입력한 암호가 올바르지 않습니다.");
      return false;
    }
    unlockedRanges.add(`${sheet.name}:${pr.name}`);
    return true;
  };
  const startEdit = useCallback(
    (p: Pos, text: string | null, mode: Editing["mode"]) => {
      const cell = getCell(sheet, p.r, p.c);
      if (isLocked(wb, sheet, cell) && !inAllowedRange(sheet, p.r, p.c)) {
        // 암호 걸린 편집 허용 범위면 암호를 묻고 맞으면 다시
        if (lockedRangeAt(sheet, p.r, p.c)) {
          void askRangePassword(p.r, p.c).then((ok) => ok && startEditRef.current(p, text, mode));
          return;
        }
        window.alert(PROTECTED_MESSAGE);
        return;
      }
      if (pivotAt(sheet, p.r, p.c)) {
        window.alert("피벗 테이블의 일부는 바꿀 수 없습니다. 필드 목록에서 바꾸세요.");
        return;
      }
      const initialText = text ?? inputOf(cell, wb.styles[cell?.style ?? 0]);
      setEditing({ r: p.r, c: p.c, text: initialText, mode });
      setCaret(null);
      requestAnimationFrame(() => {
        const el = inputRef.current;
        if (!el) return;
        el.focus({ preventScroll: true });
        el.setSelectionRange(el.value.length, el.value.length);
      });
    },
    [sheet, wb],
  );

  const startEditRef = useRef(startEdit);
  startEditRef.current = startEdit;

  // ───── 저장 ─────
  /** 지금 시트를 CSV (UTF-8, Excel 처럼 보이는 값) 로 */
  const saveCsv = async (path: string) => {
    const ext = extent(sheet);
    const rows: string[][] = [];
    for (let r = 0; r < ext.rows; r++) {
      const row: string[] = [];
      for (let c = 0; c < ext.cols; c++) {
        const cell = getCell(sheet, r, c);
        row.push(cell ? formatValue(cell.value, wb.styles[cell.style]?.numFmt ?? "General", wb.date1904).text : "");
      }
      rows.push(row);
    }
    try {
      await saveTextFile(path, Papa.unparse(rows, { newline: "\r\n" }), true);
      ed.markSaved();
      setNotice(wb.sheets.length > 1 ? `"${sheet.name}" 시트만 CSV로 저장했어요 (CSV는 시트 하나만 담습니다)` : "저장했어요");
      return true;
    } catch (e) {
      setNotice(`저장하지 못했어요: ${String(e)}`);
      return false;
    }
  };
  const writeTo = useCallback(
    async (path: string) => {
      if (wb.source == null) {
        setNotice("이 문서는 저장할 수 없어요.");
        return false;
      }
      setNotice("저장하는 중…");
      try {
        await saveXlsxDocument({ ...wb, active: s }, path);
        ed.markSaved();
        setNotice("저장했어요");
        return true;
      } catch (e) {
        setNotice(`저장하지 못했어요: ${String(e)}`);
        return false;
      }
    },
    [wb, s, ed],
  );
  const save = useCallback(() => {
    if (editing) commit();
    // 새 문서는 저장할 곳을 고르고, CSV 는 지금 시트를 CSV 로
    // 새 문서 · 옛 형식 (.xls) 은 저장할 곳 (.xlsx) 을 고른다
    if (!doc.path || doc.format === "xls") return saveAsRef.current();
    if (doc.format === "csv") return saveCsv(doc.path);
    // 매크로를 만든 .xlsx 는 .xlsm 으로 저장해야 매크로가 남는다 (Excel 처럼 묻는다)
    if (wb.macros?.length && wb.macrosEdited && /\.xl[st]x$/i.test(doc.path) && window.confirm("VB 프로젝트는 매크로 없는 통합 문서에 저장할 수 없어요.\n매크로 사용 통합 문서(.xlsm)로 다른 이름으로 저장할까요?\n(취소하면 매크로를 빼고 지금 형식으로 저장합니다)")) return saveAsRef.current();
    return writeTo(doc.path);
  }, [writeTo, doc.path, doc.format, editing, commit, wb.macros, wb.macrosEdited]);
  const saveAs = useCallback(async () => {
    const ext = doc.path.split(".").pop()?.toLowerCase() ?? "xlsx";
    const path = await pickSavePath(modernName(doc.path || doc.name), SHEET_SAVE_FORMATS.includes(ext) ? ext : "xlsx", [...SHEET_SAVE_FORMATS, "csv"]);
    if (!path) return;
    if (/\.csv$/i.test(path)) {
      if (await saveCsv(path)) onReopen?.(path);
      return;
    }
    // 매크로 없는 형식으로 저장하면 VBA 프로젝트가 빠진다 (Excel 도 묻는다)
    if (wb.macros?.length && !/\.xl[st]m$/i.test(path) && !window.confirm("VBA 프로젝트는 매크로 없는 통합 문서에 저장할 수 없어요.\n매크로를 빼고 저장할까요? (매크로를 남기려면 .xlsm 으로 저장하세요)")) return;
    if ((await writeTo(path)) && path !== doc.path) onReopen?.(path);
  }, [doc.path, doc.name, writeTo, onReopen, wb.macros]);
  const saveAsRef = useRef(saveAs);
  saveAsRef.current = saveAs;

  // ───── 서식 ─────
  const style = (patch: (st: CellStyle) => CellStyle) => {
    if (editing) commit();
    if (recording !== null) {
      const before = wb.styles[getCell(sheet, sel.focus.r, sel.focus.c)?.style ?? 0];
      if (before) recordStyle(before, patch(before));
    }
    const run = (rg: Range) => ed.apply((book, sh) => applyStyle(book, sh, rg, patch));
    // 여러 범위를 골랐으면 모두 (되돌리기 한 번)
    if (extraSel.length) ed.apply((book, sh) => [...extraSel, range].reduce((b, rg) => applyStyle(b, sh, rg, patch), book));
    else run(range);
    repeatRef.current = run;
    refocus();
  };
  const font = (patch: Partial<CellStyle["font"]>) => style((st) => ({ ...st, font: { ...st.font, ...patch } }));
  const merged = !!mergeAt(sheet, range.r1, range.c1) && mergeAt(sheet, range.r1, range.c1)?.r1 === range.r1;
  const toggleMerge = () => {
    if (editing) commit();
    if (mergeAt(sheet, sel.focus.r, sel.focus.c)) ed.apply((book, sh) => unmergeRange(book, sh, range));
    else {
      ed.apply((book, sh) => applyStyle(mergeRange(book, sh, range), sh, { ...range, r2: range.r1, c2: range.c1 }, (st) => ({ ...st, hAlign: "center" })), { anchor: { r: range.r1, c: range.c1 }, focus: { r: range.r1, c: range.c1 } });
    }
    refocus();
  };
  const structure = (rows: boolean, insert: boolean) => {
    if (editing) commit();
    const at = rows ? range.r1 : range.c1;
    const n = rows ? Math.min(range.r2 - range.r1 + 1, 1000) : Math.min(range.c2 - range.c1 + 1, 200);
    ed.apply((book, sh) => insertDelete(book, sh, rows, at, insert ? n : -n));
    repeatRef.current = (rg) => ed.apply((book, sh) => insertDelete(book, sh, rows, rows ? rg.r1 : rg.c1, insert ? n : -n));
    refocus();
  };
  const borders = (kind: BorderKind) => {
    const run = (rg: Range) => ed.apply((book, sh) => applyBorders(book, sh, rg, kind));
    run(range);
    repeatRef.current = run;
    refocus();
  };
  const sortSelection = (desc: boolean) => {
    if (editing) commit();
    const multi = range.r1 !== range.r2 || range.c1 !== range.c2;
    const rg = multi ? clipRange(range, sheet) : currentRegion(sheet, sel.focus.r, sel.focus.c);
    const header = looksLikeHeader(wb, s, rg, sel.focus.c);
    ed.apply((book, sh) => sortRange(book, sh, rg, sel.focus.c, desc, header));
    refocus();
  };
  const autoSum = () => {
    if (editing) return;
    const formula = autoSumFormula(wb, s, sel.focus.r, sel.focus.c);
    startEdit(sel.focus, `=${formula}`, "edit");
  };

  // ───── 클립보드 ─────
  const doCopy = (cut: boolean) => {
    const c = copyRange(wb, s, clipRange(range, sheet));
    setClip({ clip: c, cut, sheet: s });
    navigator.clipboard?.writeText(c.text).catch(() => {});
    setNotice(cut ? "잘라 냈어요 (붙여 넣을 곳을 고르세요)" : "복사했어요");
  };
  const doPaste = (text: string | null) => {
    const at = { r: range.r1, c: range.c1 };
    if (clip && (text === null || text.replace(/\r\n/g, "\n").trimEnd() === clip.clip.text.trimEnd())) {
      const { clip: c, cut, sheet: from } = clip;
      ed.apply((book, sh) => {
        if (cut && from === sh) return moveCells(book, sh, c.from, at);
        let next = paste(book, sh, at, c, range);
        if (cut) {
          // 잘라 내기: 원래 자리는 비운다 (붙인 곳과 겹치는 칸은 두고)
          const src = c.from;
          if (!(from === sh && src.r1 === at.r && src.c1 === at.c)) next = clearRange(next, from, src);
        }
        return next;
      });
      if (cut) setClip(null);
    } else if (text) ed.apply((book, sh) => paste(book, sh, at, text));
    refocus();
  };

  // ───── 키보드 ─────
  const move = (dr: number, dc: number, extendSel: boolean, jump: boolean) => {
    if (extraSel.length) setExtraSel([]);
    let target = { ...sel.focus };
    if (jump) target = jumpEdge(sheet, sel.focus, dr, dc);
    else {
      // 병합 칸은 한 칸처럼 건너뛴다
      const m = mergeAt(sheet, sel.focus.r, sel.focus.c);
      if (m && !extendSel) {
        if (dr > 0) target.r = m.r2;
        if (dc > 0) target.c = m.c2;
        if (dr < 0) target.r = m.r1;
        if (dc < 0) target.c = m.c1;
      }
      target = { r: target.r + dr, c: target.c + dc };
      // 숨긴 행 · 열은 건너뛴다
      let guard = 0;
      while (guard++ < 1000 && ((dr && geo.rows[target.r + 1] - geo.rows[target.r] === 0) || (dc && geo.cols[target.c + 1] - geo.cols[target.c] === 0))) target = { r: target.r + dr, c: target.c + dc };
    }
    target = clampPos(target);
    const m = !extendSel ? mergeAt(sheet, target.r, target.c) : undefined;
    if (m) target = { r: m.r1, c: m.c1 };
    ed.setSel(extendSel ? { anchor: sel.anchor, focus: target } : { anchor: target, focus: target });
    reveal(target);
  };

  // ───── 수식 자동 완성 ─────
  const caretOf = () => Math.min(caret ?? editing?.text.length ?? 0, editing?.text.length ?? 0);
  const trackCaret = (e: React.SyntheticEvent<HTMLInputElement | HTMLTextAreaElement>) => setCaret(e.currentTarget.selectionStart);
  const fctx = editing && editing.text.startsWith("=") ? formulaContext(editing.text.slice(0, Math.min(caretOf(), editing.text.length))) : null;
  const suggestions = fctx?.typing ? suggest(fctx.typing).slice(0, 8) : [];
  const hint = !suggestions.length && fctx?.inside ? functionInfo(fctx.inside.name) : null;
  const acceptSuggest = (name: string) => {
    if (!editing || !fctx?.typing) return;
    const at = caretOf();
    const text = editing.text.slice(0, fctx.typingStart) + name + "(" + editing.text.slice(at);
    const pos = fctx.typingStart + name.length + 1;
    setEditing({ ...editing, text, pickFrom: undefined, pick: null });
    setCaret(pos);
    setSuggestIndex(0);
    requestAnimationFrame(() => {
      const el = editing.bar ? barRef.current : inputRef.current;
      el?.focus({ preventScroll: true });
      el?.setSelectionRange(pos, pos);
      // 같은 키 이벤트에서 React onSelect가 옛 커서 자리를 다시 넣으므로 한 번 더
      setCaret(pos);
    });
  };
  // 글을 바꾼 뒤 커서를 둘 자리 (그린 다음에 놓는다)
  const pendingCaret = useRef<{ el: HTMLInputElement | HTMLTextAreaElement; at: number } | null>(null);
  useEffect(() => {
    const p = pendingCaret.current;
    if (!p) return;
    pendingCaret.current = null;
    p.el.setSelectionRange(p.at, p.at);
    setCaret(p.at);
  }, [editing]);
  /** F4: 커서 자리 참조의 $ 바꾸기 (A1 → $A$1 → A$1 → $A1). 처리했으면 true */
  const absoluteKey = (e: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    if (e.key !== "F4" || !editing) return false;
    e.preventDefault();
    e.stopPropagation();
    const el = e.currentTarget;
    const res = toggleAbsolute(editing.text, el.selectionStart ?? editing.text.length, el.selectionEnd ?? editing.text.length);
    if (!res) return true;
    setEditing({ ...editing, text: res.text, pickFrom: undefined, pick: null, mode: "edit" });
    pendingCaret.current = { el, at: res.end };
    return true;
  };
  /** 자동 완성 목록이 열려 있을 때 키 처리. 처리했으면 true */
  const suggestKey = (e: React.KeyboardEvent) => {
    if (!suggestions.length) return false;
    const i = Math.min(suggestIndex, suggestions.length - 1);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      e.stopPropagation();
      setSuggestIndex((i + (e.key === "ArrowDown" ? 1 : suggestions.length - 1)) % suggestions.length);
      return true;
    }
    if (e.key === "Tab" || (e.key === "Enter" && suggestIndex > 0)) {
      e.preventDefault();
      e.stopPropagation();
      acceptSuggest(suggestions[i].name);
      return true;
    }
    return false;
  };
  useEffect(() => setSuggestIndex(0), [fctx?.typing]);

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const ctrl = e.ctrlKey || e.metaKey;
    const key = e.key;
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    const stop = (fn: () => void) => {
      e.preventDefault();
      e.stopPropagation();
      fn();
    };
    if (ctrl && (key === "`" || e.code === "Backquote")) return stop(() => setShowFormulas((v) => !v));
    if (editing && suggestKey(e)) return;
    if (editing && e.shiftKey && key === "F3") return stop(() => setFnDialog({}));
    if (editing) {
      if (key === "Enter" && e.altKey) return stop(() => {
        const el = e.currentTarget;
        const at = el.selectionStart;
        const text = editing.text.slice(0, at) + "\n" + editing.text.slice(el.selectionEnd);
        setEditing({ ...editing, text, pickFrom: undefined });
        requestAnimationFrame(() => el.setSelectionRange(at + 1, at + 1));
      });
      if (key === "Enter") return stop(() => commit(enterStep(e.shiftKey)));
      if (key === "Enter" && ctrl) return stop(ctrlEnter);
      if (ctrl && (e.code === "Semicolon" || key === ";" || key === ":")) return stop(() => insertAtCaret(e.currentTarget, e.shiftKey || key === ":" ? nowTime() : today()));
      if (key === "Tab") return stop(() => commit({ dr: 0, dc: e.shiftKey ? -1 : 1 }));
      if (key === "Escape") return stop(cancel);
      if (editing.mode === "enter" && ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(key)) {
        const d = key === "ArrowUp" ? [-1, 0] : key === "ArrowDown" ? [1, 0] : key === "ArrowLeft" ? [0, -1] : [0, 1];
        return stop(() => commit({ dr: d[0], dc: d[1] }));
      }
      if (key === "F2") return stop(() => setEditing({ ...editing, mode: editing.mode === "enter" ? "edit" : "enter" }));
      if (absoluteKey(e)) return;
      return;
    }
    if (selectedPic !== null && !editing) {
      if (key === "Delete" || key === "Backspace") return stop(() => deletePicture(selectedPic));
      if (key === "Escape") return stop(() => setSelectedPic(null));
    }
    if (ctrl && e.altKey && key.toLowerCase() === "v") return stop(() => setPasteDialog(true));
    if (e.altKey && key === "F5") return stop(() => (refreshPivots(ctrl), ctrl && calcNow()));
    if (ctrl && !e.altKey && !e.shiftKey && key.toLowerCase() === "e") return stop(runFlashFill);
    if (ctrl && !e.altKey && !e.shiftKey && key.toLowerCase() === "g") return stop(() => setGotoDlg("goto"));
    if (ctrl && e.altKey && key.toLowerCase() === "m") return stop(() => setCommentsOpen(true));
    if (e.altKey && key === "F8") return stop(() => setMacroDialog(true));
    if (e.altKey && key === "F11") return stop(() => setVbaView({ module: "" }));
    if (e.altKey && e.shiftKey && (key === "ArrowRight" || key === "ArrowLeft")) return stop(() => outlineGroup(key === "ArrowRight" ? 1 : -1));
    if (e.altKey && key === "ArrowDown") return stop(() => {
      const list = columnChoices(wb, s, sel.focus.r, sel.focus.c);
      if (list.length) setPickList(list);
    });
    if (key === "F4" && !ctrl && !e.altKey) return stop(() => repeatRef.current?.(range));
    if (key === "F11" && e.shiftKey) return stop(() => {
      const at = s;
      ed.apply((book) => addSheet(book, at));
      switchSheet(at);
    });
    if (key === "F5" || (ctrl && key.toLowerCase() === "g")) return stop(() => (document.querySelector(".sheet-formula__name") as HTMLInputElement | null)?.focus());
    if (key === " " && (ctrl || e.shiftKey) && !(ctrl && e.shiftKey)) return stop(() => {
      if (ctrl) ed.setSel({ anchor: { r: 0, c: range.c1 }, focus: { r: MAX_ROWS - 1, c: range.c2 } });
      else ed.setSel({ anchor: { r: range.r1, c: 0 }, focus: { r: range.r2, c: MAX_COLS - 1 } });
    });
    if (ctrl && !e.altKey) {
      // 숫자 줄 단축키 (Shift를 누르면 글자가 바뀌므로 e.code로)
      const digit = /^Digit(\d)$/.exec(e.code)?.[1];
      if (digit && e.shiftKey) {
        const fmts: Record<string, string> = { "1": "#,##0.00", "2": "h:mm AM/PM", "3": "yyyy-mm-dd", "4": '"₩"#,##0', "5": "0%", "6": "0.00E+00" };
        if (fmts[digit]) return stop(() => style((st) => ({ ...st, numFmt: fmts[digit] })));
        if (digit === "7") return stop(() => borders("outside"));
        if (digit === "9") return stop(() => ed.apply((book, sh) => hideRows(book, sh, Math.max(0, range.r1 - 1), range.r2 + 1, false)));
        if (digit === "0") return stop(() => ed.apply((book, sh) => hideCols(book, sh, Math.max(0, range.c1 - 1), range.c2 + 1, false)));
      }
      if (e.shiftKey && e.code === "Backquote") return stop(() => style((st) => ({ ...st, numFmt: "General" })));
      if (e.shiftKey && e.code === "Minus") return stop(() => borders("none"));
      if (digit === "5" && !e.shiftKey) return stop(() => font({ strike: !focusStyle?.font.strike }));
      if (digit === "9" && !e.shiftKey) return stop(() => ed.apply((book, sh) => hideRows(book, sh, range.r1, range.r2, true)));
      if (digit === "0" && !e.shiftKey) return stop(() => ed.apply((book, sh) => hideCols(book, sh, range.c1, range.c2, true)));
      if (e.code === "Semicolon" || key === ";" || key === ":") return stop(() => startEdit(sel.focus, e.shiftKey || key === ":" ? nowTime() : today(), "enter"));
      const k = key.toLowerCase();
      if (k === "s") return stop(() => (e.shiftKey ? saveAs() : save()));
      if (key === "1") return stop(() => setFormatDialog(true));
      if (k === "l" && e.shiftKey) return stop(toggleFilter);
      if ((k === "t" || k === "l") && !e.shiftKey) return stop(() => openTableDialog("TableStyleMedium2"));
      if (key === "F3") return stop(() => setNameDialog(true));
      if (k === "p") return stop(() => setPrinting((p) => p ?? { sheets: [s] }));
      if (k === "z") return stop(ed.undo);
      if (k === "y") return stop(ed.redo);
      if (k === "c") return stop(() => doCopy(false));
      if (k === "x") return stop(() => doCopy(true));
      if (k === "b") return stop(() => font({ bold: !focusStyle?.font.bold }));
      if (k === "i") return stop(() => font({ italic: !focusStyle?.font.italic }));
      if (k === "u") return stop(() => font({ underline: focusStyle?.font.underline ? undefined : "single" }));
      if (k === "d") return stop(() => ed.apply((book, sh) => fill(book, sh, range, true)));
      if (k === "r") return stop(() => ed.apply((book, sh) => fill(book, sh, range, false)));
      if (k === "a") return stop(() => ed.setSel({ anchor: { r: 0, c: 0 }, focus: { r: MAX_ROWS - 1, c: MAX_COLS - 1 } }));
      if (key === "Home") return stop(() => {
        ed.setSel({ anchor: { r: 0, c: 0 }, focus: { r: 0, c: 0 } });
        reveal({ r: 0, c: 0 });
      });
      if (key === "End") return stop(() => {
        const ext = extent(sheet);
        const p = { r: Math.max(0, ext.rows - 1), c: Math.max(0, ext.cols - 1) };
        ed.setSel({ anchor: p, focus: p });
        reveal(p);
      });
      if (key === "PageDown" || key === "PageUp") return stop(() => switchSheet(nextVisible(wb, s, key === "PageDown" ? 1 : -1)));
      // Ctrl+- · Ctrl++: 행 · 열 전체를 골랐으면 바로, 아니면 밀 방향을 묻는다
      const wholeRows = range.c1 === 0 && range.c2 === MAX_COLS - 1;
      const wholeCols = range.r1 === 0 && range.r2 === MAX_ROWS - 1;
      if (key === "-") return stop(() => (wholeRows || wholeCols ? structure(wholeRows, false) : setShiftDialog("delete")));
      if (key === "+" || (key === "=" && e.shiftKey)) return stop(() => (wholeRows || wholeCols ? structure(wholeRows, true) : setShiftDialog("insert")));
    }
    if (e.altKey && (key === "=" || e.code === "Equal")) return stop(autoSum);
    switch (key) {
      case "ArrowUp":
        return stop(() => move(-1, 0, e.shiftKey, ctrl));
      case "ArrowDown":
        return stop(() => move(1, 0, e.shiftKey, ctrl));
      case "ArrowLeft":
        return stop(() => move(0, -1, e.shiftKey, ctrl));
      case "ArrowRight":
        return stop(() => move(0, 1, e.shiftKey, ctrl));
      case "Tab":
        return stop(() => move(0, e.shiftKey ? -1 : 1, false, false));
      case "Enter": {
        const st = enterStep(e.shiftKey);
        return stop(() => (st.dr || st.dc ? move(st.dr, st.dc, false, false) : undefined));
      }
      case "Home":
        return stop(() => {
          const p = { r: sel.focus.r, c: 0 };
          ed.setSel(e.shiftKey ? { anchor: sel.anchor, focus: p } : { anchor: p, focus: p });
          reveal(p);
        });
      case "PageDown":
      case "PageUp": {
        const rows = Math.max(1, Math.floor((view.h - geo.headerH) / 20) - 1);
        return stop(() => move(key === "PageDown" ? rows : -rows, 0, e.shiftKey, false));
      }
      case "F3":
        if (ctrl && e.shiftKey) return stop(() => setCreateNames(true));
        if (e.shiftKey) return stop(() => setFnDialog({}));
        return;
      case "F2":
        if (e.shiftKey) return stop(() => setNoteDialog({ r: sel.focus.r, c: sel.focus.c }));
        return stop(() => startEdit(sel.focus, null, "edit"));
      case "F5":
        if (!e.altKey) return stop(() => setGotoDlg("goto"));
        return;
      case "F9":
        return stop(() => calcNow(e.shiftKey));
      case "F7":
        return stop(() => void runSpell());
      case "Delete":
      case "Backspace":
        return stop(() => {
          if (key === "Backspace") startEdit(sel.focus, "", "enter");
          else {
            ed.apply((book, sh) => [...extraSel, range].reduce((b, rg) => clearRange(b, sh, clipRange(rg, sheet)), book));
            record("Selection.ClearContents");
            queueChangeRef.current?.(s, clipRange(range, sheet));
          }
        });
      case "Escape":
        return stop(() => {
          setExtraSel([]);
          setClip(null);
          setPainter(null);
          setPickList(null);
        });
    }
  };

  /** 숨은 입력칸에 글자가 들어오면 그 칸 입력을 시작한다 (한글 조합 포함) */
  const onInput = (e: React.FormEvent<HTMLTextAreaElement>) => {
    const text = e.currentTarget.value;
    if (!editing && isLocked(wb, sheet, getCell(sheet, sel.focus.r, sel.focus.c))) {
      e.currentTarget.value = "";
      window.alert(PROTECTED_MESSAGE);
      return;
    }
    if (!editing && pivotAt(sheet, sel.focus.r, sel.focus.c)) {
      e.currentTarget.value = "";
      window.alert("피벗 테이블의 일부는 바꿀 수 없습니다. 필드 목록에서 바꾸세요.");
      return;
    }
    if (!editing) {
      setEditing({ r: sel.focus.r, c: sel.focus.c, text, mode: "enter" });
      return;
    }
    setEditing({ ...editing, text, pickFrom: undefined, pick: null });
  };
  const onCompositionStart = () => {
    if (!editing) setEditing({ r: sel.focus.r, c: sel.focus.c, text: "", mode: "enter" });
  };

  // ───── 칸 고르기 (수식 입력 중이면 참조 넣기) ─────
  const canPick = (ed: Editing | null) => {
    if (!ed || !ed.text.startsWith("=")) return false;
    if (ed.pickFrom !== undefined) return true;
    const el = ed.bar ? barRef.current : inputRef.current;
    const at = el?.selectionStart ?? ed.text.length;
    return at === ed.text.length && /[=(,+\-*/^&<>:;]$/.test(ed.text);
  };
  const onSelect = (next: SheetSel, _extend: boolean, kind: string, dragging: boolean) => {
    if (editing && canPick(editing) && kind === "cell") {
      const rg = selRange(next);
      const from = editing.pickFrom ?? editing.text.length;
      const ref = (s !== editing.r ? "" : "") + rangeName(rg);
      setEditing({ ...editing, text: editing.text.slice(0, from) + ref, pickFrom: from, pick: rg });
      setCaret(null);
      if (!dragging) requestAnimationFrame(() => (editing.bar ? barRef.current : inputRef.current)?.focus({ preventScroll: true }));
      return;
    }
    if (editing) commit();
    if (selectedPic !== null) setSelectedPic(null);
    // Ctrl+누르기가 아니면 더 고른 범위는 버린다
    if (!addingSel.current && !dragging && extraSel.length) setExtraSel([]);
    if (!dragging) addingSel.current = false;
    // 병합 칸을 누르면 병합 범위 전체
    let sel2 = next;
    if (kind === "cell" && next.anchor.r === next.focus.r && next.anchor.c === next.focus.c) {
      const m = mergeAt(sheet, next.focus.r, next.focus.c);
      if (m) sel2 = { anchor: { r: m.r1, c: m.c1 }, focus: { r: m.r1, c: m.c1 } };
    }
    ed.setSel(sel2);
    if (!dragging && painter) {
      const rg = selRange(sel2);
      ed.apply((book, sh) => pasteSpecial(book, sh, { r: rg.r1, c: rg.c1 }, painter.clip, { mode: "formats" }, rg));
      if (!painter.sticky) setPainter(null);
    }
    if (!dragging) refocus();
  };

  const switchSheet = (k: number) => {
    if (editing) commit();
    ed.setSheet(k);
    ed.setSel({ anchor: { r: 0, c: 0 }, focus: { r: 0, c: 0 } });
    scrollRef.current?.scrollTo(0, 0);
  };

  // ───── 붙여 넣기 (시스템 클립보드) ─────
  const onPasteEvent = (e: React.ClipboardEvent) => {
    if (editing) return;
    e.preventDefault();
    doPaste(e.clipboardData.getData("text/plain"));
  };

  // ───── 열 너비 · 행 높이 ─────
  const mdw = digitWidth(wb.defaultFont);
  const onResizeCol = (c: number, px: number) => {
    const inSel = range.c1 <= c && c <= range.c2 && range.r1 === 0 && range.r2 === MAX_ROWS - 1;
    ed.apply((book, sh) => setColWidth(book, sh, inSel ? range.c1 : c, inSel ? range.c2 : c, px < 4 ? 0 : pxToWidth(px, mdw)));
  };
  const onResizeRow = (r: number, px: number) => {
    const inSel = range.r1 <= r && r <= range.r2 && range.c1 === 0 && range.c2 === MAX_COLS - 1;
    ed.apply((book, sh) => setRowHeight(book, sh, inSel ? range.r1 : r, inSel ? range.r2 : r, px < 3 ? 0 : Math.round((px / PT_TO_PX) * 4) / 4));
  };
  const onAutoFitCol = (c: number) => {
    // 그 열 글의 가장 긴 너비 (대충: 글자 수 × 글자 너비)
    const canvas = document.createElement("canvas").getContext("2d")!;
    let max = 0;
    for (const row of sheet.rows) {
      const cell = row.cells.find((x) => x.col === c);
      if (!cell || cell.value.t === "empty") continue;
      const st = wb.styles[cell.style];
      const css = fontCss(st, wb.defaultFont.name);
      canvas.font = `${css.fontWeight ?? 400} ${css.fontSize} ${css.fontFamily}`;
      const text = formatValue(cell.value, st?.numFmt ?? "General", wb.date1904).text;
      for (const line of text.split("\n")) max = Math.max(max, canvas.measureText(line).width);
    }
    if (max > 0) ed.apply((book, sh) => setColWidth(book, sh, c, c, pxToWidth(max + 10, mdw)));
  };

  // ───── 편집 칸 위치 ─────
  const editPos = editing ?? { r: sel.focus.r, c: sel.focus.c };
  const editBox = useMemo((): CSSProperties => {
    const { rows, cols, headerW, frozenW, frozenH, fr, fc } = geo;
    const m = mergeAt(sheet, editPos.r, editPos.c);
    const r2 = m ? m.r2 : editPos.r;
    const c2 = m ? m.c2 : editPos.c;
    const x = cols[Math.min(editPos.c, cols.length - 1)];
    const y = rows[Math.min(editPos.r, rows.length - 1)];
    const w = cols[Math.min(c2 + 1, cols.length - 1)] - x;
    const h = rows[Math.min(r2 + 1, rows.length - 1)] - y;
    const left = headerW + x - (editPos.c >= fc ? view.left : 0);
    const top = geo.headerH + y - (editPos.r >= fr ? view.top : 0);
    void frozenW;
    void frozenH;
    return { left: left * zoom, top: top * zoom, minWidth: Math.max(w, 40) * zoom, minHeight: h * zoom };
  }, [geo, sheet, editPos.r, editPos.c, view, zoom]);
  const editStyle = wb.styles[getCell(sheet, editPos.r, editPos.c)?.style ?? 0];

  // 수식 입력줄 · 이름 상자
  const barText = editing ? editing.text : sheet.protection && focusStyle?.hiddenFormula ? "" : inputOf(focusCell, focusStyle);
  const [nameBox, setNameBox] = useState<string | null>(null);
  // Excel처럼 범위를 골라도 이름 상자에는 활성 칸 주소
  const shownName = nameBox ?? cellName(sel.anchor.r, sel.anchor.c);

  const calc = useMemo(() => new Calc(wb), [wb]);
  const cond = useMemo(() => (sheet.conditional?.length ? new CondEval(sheet, s, calc) : null), [sheet, s, calc]);

  // 데이터 유효성 목록: 고른 칸에 ▾ 단추, 누르면 고를 값들
  const validation = !editing ? sheet.validations?.find((v) => v.kind === "list" && v.ranges.some((rg) => sel.focus.r >= rg.r1 && sel.focus.r <= rg.r2 && sel.focus.c >= rg.c1 && sel.focus.c <= rg.c2)) : undefined;
  const [listOpen, setListOpen] = useState(false);
  const [macroDialog, setMacroDialog] = useState(false);
  const [vbaView, setVbaView] = useState<{ module: string; proc?: string; line?: number } | null>(null);
  const [macroOut, setMacroOut] = useState<string[]>([]);
  /** 매크로 사용 (보안 경고에서 콘텐츠 사용을 눌렀다) */
  const [macrosOn, setMacrosOn] = useState(false);
  const [macroBar, setMacroBar] = useState(() => !!initial.macros?.length);
  /** mods: 편집기에서 막 고친 모듈 (상태에 들어가기 전에 바로 실행할 때) */
  const macroInput = (mods?: VbaModule[]) => ({ wb: mods ? withMacros(ed.wb, mods) : ed.wb, active: ed.sheet, sel: { rg: clipRange(range, sheet), cell: sel.focus }, fileName: doc.name });
  /** 매크로 결과를 한 번에 (Ctrl+Z 로 한 번에 되돌린다) */
  const applyMacro = (out: MacroRun | null, label: string) => {
    if (!out) return;
    if (out.output.length) setMacroOut((o) => [...o, ...out.output].slice(-500));
    if (out.wb !== ed.wb) ed.apply(() => out.wb);
    if (out.active !== ed.sheet) ed.setSheet(out.active);
    const rg = out.sel.rg;
    const cur = clipRange(range, sheet);
    if (out.active !== ed.sheet || rg.r1 !== cur.r1 || rg.c1 !== cur.c1 || rg.r2 !== cur.r2 || rg.c2 !== cur.c2) {
      ed.setSel({ anchor: { r: rg.r1, c: rg.c1 }, focus: { r: Math.min(rg.r2, MAX_ROWS - 1), c: Math.min(rg.c2, MAX_COLS - 1) } });
      lastSelEvent.current = `${out.active}:${rg.r1}:${rg.c1}:${rg.r2}:${rg.c2}`;
    }
    if (out.error) {
      const where = out.error.module ? ` (${out.error.module}${out.error.line ? ` ${out.error.line}행` : ""})` : out.error.line ? ` (${out.error.line}행)` : "";
      if (window.confirm(`${label}\n\n${out.error.message}${where}\n\n코드를 볼까요?`) && out.error.module) setVbaView({ module: out.error.module, line: out.error.line });
    }
  };
  const runMacroNow = (name: string, mods?: VbaModule[]) => {
    if (!name) {
      setMacroDialog(true);
      return;
    }
    if (editing) commit();
    applyMacro(runMacro(macroInput(mods), name), `매크로 '${name}' 실행 중 오류`);
  };
  /** 이벤트: Workbook_Open · Worksheet_Change · Worksheet_SelectionChange · Worksheet_Activate */
  const fire = (module: string | undefined, proc: string, target?: { s: number; rg: Range }) => {
    if (!macrosOn || !module || firing.current) return;
    firing.current = true;
    try {
      applyMacro(fireEvent(macroInput(), module, proc, target), `${module}.${proc} 실행 중 오류`);
    } finally {
      firing.current = false;
    }
  };
  const firing = useRef(false);
  /** 고친 뒤 (새 통합 문서로) 실행할 이벤트 */
  const pendingEvents = useRef<{ module?: string; proc: string; target?: { s: number; rg: Range } }[]>([]);
  const [eventTick, setEventTick] = useState(0);
  useEffect(() => {
    if (!macrosOn) {
      pendingEvents.current = [];
      return;
    }
    const list = pendingEvents.current;
    pendingEvents.current = [];
    for (const ev of list) fire(ev.module, ev.proc, ev.target);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [eventTick, macrosOn]);
  /** 셀을 고친 뒤 Worksheet_Change (매크로를 켰을 때) */
  const queueChange = (sheetIndex: number, rg: Range) => {
    if (!macrosOn) return;
    const module = docModule(sheetIndex);
    if (!module) return;
    pendingEvents.current.push({ module, proc: "Worksheet_Change", target: { s: sheetIndex, rg } });
    setEventTick((t) => t + 1);
  };
  queueChangeRef.current = queueChange;
  // 선택 바뀜 · 시트 활성화
  const lastSelEvent = useRef("");
  useEffect(() => {
    if (!macrosOn || firing.current) return;
    const key = `${s}:${range.r1}:${range.c1}:${range.r2}:${range.c2}`;
    if (key === lastSelEvent.current) return;
    const prevSheet = lastSelEvent.current.split(":")[0];
    lastSelEvent.current = key;
    const module = docModule(s);
    if (prevSheet !== "" && prevSheet !== String(s)) pendingEvents.current.push({ module, proc: "Worksheet_Activate" });
    pendingEvents.current.push({ module, proc: "Worksheet_SelectionChange", target: { s, rg: clipRange(range, sheet) } });
    setEventTick((t) => t + 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [macrosOn, s, range.r1, range.c1, range.r2, range.c2]);
  const docModule = (k: number) => {
    const sh = ed.wb.sheets[k];
    if (!sh) return undefined;
    return ed.wb.macros?.find((m) => m.kind === "document" && (m.name.toLowerCase() === (sh.codeName ?? "").toLowerCase() || (!sh.codeName && m.name.toLowerCase() === `sheet${sh.sheetId}`)))?.name;
  };
  useEffect(() => setListOpen(false), [sel.focus.r, sel.focus.c, s]);
  const options = useMemo(() => (validation?.source ? listOptions(wb, s, validation.source, calc) : []), [validation, wb, s, calc]);

  // ───── 찾기 · 바꾸기 ─────
  const [find, setFind] = useState<{ replace: boolean; query: string; with: string; matchCase: boolean; all: boolean; at: number } | null>(null);
  const hits: FindHit[] = useMemo(() => (find?.query ? findAll(wb, find.query, { sheet: find.all ? undefined : s, matchCase: find.matchCase }) : []), [find?.query, find?.matchCase, find?.all, wb, s]);
  const goHit = (k: number) => {
    if (!hits.length || !find) return;
    const i = ((k % hits.length) + hits.length) % hits.length;
    const h = hits[i];
    setFind({ ...find, at: i });
    if (h.sheet !== s) ed.setSheet(h.sheet);
    const p = { r: h.r, c: h.c };
    ed.setSel({ anchor: p, focus: p });
    requestAnimationFrame(() => reveal(p));
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.code === "KeyK") {
        e.preventDefault();
        setLinkDialog({ url: (document.querySelector(".sheet-view") as HTMLElement | null)?.dataset.link || "https://" });
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.code === "KeyP") {
        e.preventDefault();
        setPrinting((p) => p ?? { sheets: [s] });
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.code === "KeyF" || e.code === "KeyH")) {
        e.preventDefault();
        setFind((f) => ({ replace: e.code === "KeyH", query: f?.query ?? "", with: f?.with ?? "", matchCase: f?.matchCase ?? false, all: f?.all ?? false, at: 0 }));
        requestAnimationFrame(() => document.querySelector<HTMLInputElement>(".sheet-find__query")?.select());
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // ───── 오른쪽 단추 메뉴 ─────
  const [cellMenu, setCellMenu] = useState<{ x: number; y: number; kind: "cell" | "row" | "col" | "all" } | null>(null);
  const onGridMenu = (e: React.MouseEvent, at: { r: number; c: number; kind: "cell" | "row" | "col" | "all" }) => {
    if (editing) commit();
    const inside = at.r >= range.r1 && at.r <= range.r2 && at.c >= range.c1 && at.c <= range.c2;
    if (!inside) {
      const p = { r: at.r, c: at.c };
      if (at.kind === "row") ed.setSel({ anchor: { r: at.r, c: 0 }, focus: { r: at.r, c: MAX_COLS - 1 } });
      else if (at.kind === "col") ed.setSel({ anchor: { r: 0, c: at.c }, focus: { r: MAX_ROWS - 1, c: at.c } });
      else ed.setSel({ anchor: p, focus: p });
    }
    setCellMenu({ x: e.clientX, y: e.clientY, kind: at.kind });
  };
  const pasteFromClipboard = async () => {
    try {
      const text = await navigator.clipboard.readText();
      doPaste(text);
    } catch {
      doPaste(null);
    }
  };
  const menuItems: { label: string; run: () => void; disabled?: boolean }[] | null = cellMenu
    ? [
        { label: "잘라내기", run: () => doCopy(true) },
        { label: "복사", run: () => doCopy(false) },
        { label: "붙여넣기", run: pasteFromClipboard },
        { label: "-", run: () => {} },
        ...(cellMenu.kind === "cell" ? [{ label: "삽입…", run: () => setShiftDialog("insert") }, { label: "삭제…", run: () => setShiftDialog("delete") }] : []),
        ...(cellMenu.kind !== "col" ? [{ label: "행 삽입", run: () => structure(true, true) }, { label: "행 삭제", run: () => structure(true, false) }] : []),
        ...(cellMenu.kind !== "row" ? [{ label: "열 삽입", run: () => structure(false, true) }, { label: "열 삭제", run: () => structure(false, false) }] : []),
        { label: "내용 지우기", run: () => ed.apply((book, sh) => clearRange(book, sh, clipRange(range, sheet))) },
        { label: "-", run: () => {} },
        { label: focusNote ? "메모 편집" : "새 메모", run: () => setNoteDialog({ r: sel.focus.r, c: sel.focus.c }) },
        ...(focusNote ? [{ label: "메모 삭제", run: deleteNote }] : []),
        { label: "셀 서식…", run: () => setFormatDialog(true) },
        { label: "-", run: () => {} },
        { label: "오름차순 정렬", run: () => sortSelection(false) },
        { label: "내림차순 정렬", run: () => sortSelection(true) },
        ...(cellMenu.kind === "row"
          ? [
              { label: "행 숨기기", run: () => ed.apply((book, sh) => hideRows(book, sh, range.r1, range.r2, true)) },
              { label: "행 숨기기 취소", run: () => ed.apply((book, sh) => hideRows(book, sh, Math.max(0, range.r1 - 1), range.r2 + 1, false)) },
            ]
          : []),
        ...(cellMenu.kind === "col"
          ? [
              { label: "열 숨기기", run: () => ed.apply((book, sh) => hideCols(book, sh, range.c1, range.c2, true)) },
              { label: "열 숨기기 취소", run: () => ed.apply((book, sh) => hideCols(book, sh, Math.max(0, range.c1 - 1), range.c2 + 1, false)) },
            ]
          : []),
      ]
    : null;

  const visibleSheets = wb.sheets.map((x, k) => ({ x, k })).filter(({ x }) => !x.hidden);
  const [renaming, setRenaming] = useState<{ k: number; text: string } | null>(null);
  const [menu, setMenu] = useState<{ k: number; x: number; y: number } | null>(null);
  const finishRename = () => {
    if (!renaming) return;
    const err = sheetNameError(wb, renaming.k, renaming.text);
    if (err) setNotice(err);
    else ed.apply((book) => renameSheet(book, renaming.k, renaming.text));
    setRenaming(null);
    refocus();
  };

  const tool = (label: string, icon: React.ReactNode, onClick: () => void, opts: { on?: boolean; disabled?: boolean; active?: boolean } = {}) => (
    <button
      className={`ribbon__tool${opts.on ? " is-on" : ""}${opts.active ? " is-active" : ""}`}
      title={label}
      aria-label={label}
      aria-pressed={opts.on}
      disabled={opts.disabled}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
    >
      {icon}
    </button>
  );

  const currentFmt = focusStyle?.numFmt ?? "General";
  const fmtOption = NUMBER_FORMATS.find((f) => f.code === currentFmt);

  // ───── 표 ─────
  const focusTable = tableAt(sheet, sel.focus.r, sel.focus.c);
  const openTableDialog = (style: string) => {
    if (editing) commit();
    if (focusTable) {
      ed.apply((book, sh) => updateTable(book, sh, focusTable.name, { style }));
      return;
    }
    setTableDialog({ style });
  };
  const tableDefaultRange = () => {
    const multi = range.r1 !== range.r2 || range.c1 !== range.c2;
    return multi ? clipRange(range, sheet) : currentRegion(sheet, sel.focus.r, sel.focus.c);
  };
  const tableOpt = (patch: Partial<NonNullable<typeof focusTable>>) => focusTable && ed.apply((book, sh) => updateTable(book, sh, focusTable.name, patch));
  const [tableName, setTableName] = useState<string | null>(null);
  const finishTableName = () => {
    if (!focusTable || tableName === null) return;
    const n = tableName.trim();
    setTableName(null);
    if (!n || n === focusTable.name) return;
    if (!/^[A-Za-z_\\가-힣][\w.가-힣]*$/.test(n) || /^[A-Za-z]{1,3}\d+$/.test(n) || /^[RrCc]$/.test(n)) return setNotice("표 이름은 글자나 _로 시작하고 빈칸 없이, 셀 주소처럼 보이지 않게 써 주세요");
    if (wb.sheets.some((x) => x.tables?.some((t) => t !== focusTable && t.name.toLowerCase() === n.toLowerCase())) || wb.definedNames?.some((d) => d.name.toLowerCase() === n.toLowerCase())) return setNotice("같은 이름이 이미 있습니다");
    ed.apply((book, sh) => updateTable(book, sh, focusTable.name, { name: n }));
  };

  // ───── 그룹(윤곽) ─────
  /** 행 전체 · 열 전체를 골랐으면 그쪽, 아니면 행 */
  const outlineGroup = (delta: 1 | -1) => {
    if (editing) commit();
    const wholeCols = range.r1 === 0 && range.r2 === MAX_ROWS - 1;
    if (wholeCols) ed.apply((book, sh) => groupCols(book, sh, range.c1, range.c2, delta));
    else ed.apply((book, sh) => groupRows(book, sh, range.r1, Math.min(range.r2, range.r1 + 100000), delta));
    refocus();
  };
  const outlineCollapse = (hide: boolean) => {
    if (editing) commit();
    const wholeCols = range.r1 === 0 && range.r2 === MAX_ROWS - 1;
    if (wholeCols) ed.apply((book, sh) => collapseCols(book, sh, sel.focus.c, hide));
    else ed.apply((book, sh) => collapseRows(book, sh, sel.focus.r, hide));
    refocus();
  };

  // ───── 피벗 테이블 ─────
  const focusPivot = pivotAt(sheet, sel.focus.r, sel.focus.c);
  const panelPivot = pivotPanel && focusPivot?.name === pivotPanel ? focusPivot : undefined;
  useEffect(() => {
    if (focusPivot && !pivotPanel) setPivotPanel(focusPivot.name);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusPivot?.name]);
  const createPivot = (sourceText: string, newSheet: boolean, atText: string) => {
    const source = sourceText.includes("!") ? sourceText.trim() : `${quoteSheet(sheet.name)}!${sourceText.trim()}`;
    if (!parseRef(wb, source)) return setNotice("원본 범위를 A1:E100처럼 써 주세요");
    let target = s;
    let row = 2;
    let col = 0;
    if (!newSheet) {
      const at = parseRef(wb, atText.includes("!") ? atText : `${quoteSheet(sheet.name)}!${atText}`);
      if (!at) return setNotice("위치를 H3처럼 써 주세요");
      target = at.sheet;
      row = at.range.r1;
      col = at.range.c1;
    }
    setPivotDialog(false);
    const name = newPivotName(wb);
    ed.apply((book) => {
      let next = newSheet ? addSheet(book, s) : book;
      const k = newSheet ? s : target;
      const sheets = [...next.sheets];
      sheets[k] = { ...sheets[k], pivots: [...(sheets[k].pivots ?? []), { name, source, row, col, rows: [], cols: [], values: [], filters: [], edited: true }], pivotsEdited: true, dirty: true };
      next = { ...next, sheets };
      return renderPivot(next, k, name);
    });
    if (newSheet) switchSheet(s);
    else if (target !== s) switchSheet(target);
    ed.setSel({ anchor: { r: row, c: col }, focus: { r: row, c: col } });
    setPivotPanel(name);
  };
  const refreshPivots = (all: boolean) => {
    if (editing) commit();
    ed.apply((book, sh) => {
      let next = book;
      book.sheets.forEach((x, k) => {
        if (!all && k !== sh) return;
        for (const p of x.pivots ?? []) if (all || p.name === focusPivot?.name) next = renderPivot(next, k, p.name);
      });
      return next;
    });
    setNotice("피벗 테이블을 새로 고쳤어요");
  };
  const deletePivot = (name: string) => {
    ed.apply((book, sh) => {
      const p = book.sheets[sh].pivots?.find((x) => x.name === name);
      if (!p) return book;
      let next = book;
      const areas = [p.area, p.filterArea].filter(Boolean) as Range[];
      for (const a of areas) next = clearRange(next, sh, a);
      const sheets = [...next.sheets];
      sheets[sh] = { ...sheets[sh], pivots: sheets[sh].pivots?.filter((x) => x.name !== name), removedPivots: p.raw ? [...(sheets[sh].removedPivots ?? []), p.raw] : sheets[sh].removedPivots, pivotsEdited: true, dirty: true };
      return { ...next, sheets };
    });
    setPivotPanel(null);
  };

  // ───── 차트 ─────
  const insertChart = (kind: string, grouping?: string) => {
    if (editing) commit();
    const multi = range.r1 !== range.r2 || range.c1 !== range.c2;
    const rg = multi ? clipRange(range, sheet) : currentRegion(sheet, sel.focus.r, sel.focus.c);
    if (rg.r1 === rg.r2 && rg.c1 === rg.c2 && !getCell(sheet, rg.r1, rg.c1)) {
      setNotice("차트로 만들 데이터 범위를 먼저 고르세요");
      return;
    }
    const chart = buildChart(wb, s, rg, kind, grouping);
    const at = sheet.pictures?.length ?? 0;
    ed.apply((book, sh) => {
      const sheets = [...book.sheets];
      const cur = sheets[sh];
      sheets[sh] = { ...cur, pictures: [...(cur.pictures ?? []), { image: `chart:new-${Date.now()}`, from: [Math.max(rg.c2, currentRegion(cur, rg.r1, rg.c1).c2) + 2, 0, rg.r1, 0], size: [480, 288], chart }], picsEdited: true, dirty: true };
      return { ...book, sheets };
    });
    setSelectedPic(at);
  };
  const selectedChart = selectedPic !== null ? sheet.pictures?.[selectedPic]?.chart : undefined;
  const changeChart = (patch: Partial<NonNullable<typeof selectedChart>>) => {
    if (selectedPic === null || !selectedChart) return;
    const i = selectedPic;
    ed.apply((book, sh) => {
      const sheets = [...book.sheets];
      const cur = sheets[sh];
      sheets[sh] = { ...cur, pictures: cur.pictures?.map((p, k) => (k === i && p.chart ? { ...p, chart: { ...p.chart, ...patch, edited: true } } : p)), picsEdited: true, dirty: true };
      return { ...book, sheets };
    });
  };
  const [chartTitle, setChartTitle] = useState<string | null>(null);
  const switchRowCol = () => {
    if (!selectedChart) return;
    const area = chartRange(wb, selectedChart);
    if (!area) return;
    const byRows = selectedChart.series.length > 1 ? !selectedChart.series[0].valRef.includes(":") || (() => {
      const p = selectedChart.series[0].valRef.replace(/^.*!/, "").replace(/\$/g, "").split(":");
      return p.length === 2 && p[0].replace(/[A-Z]+/, "") === p[1].replace(/[A-Z]+/, "");
    })() : false;
    const next = buildChart(wb, area.sheet, area.range, selectedChart.kind, selectedChart.grouping, !byRows);
    changeChart({ series: next.series, legend: selectedChart.legend ?? next.legend });
  };

  // ───── 시트 보호 ─────
  const setProtection = (p: Workbook["sheets"][number]["protection"]) =>
    ed.apply((book, sh) => {
      const sheets = [...book.sheets];
      sheets[sh] = { ...sheets[sh], protection: p, protectionEdited: true, dirty: true };
      return { ...book, sheets };
    });
  const unprotect = () => {
    const p = sheet.protection;
    if (!p) return;
    if (!p.password && !p.hash) setProtection(undefined);
    else setProtectDialog("unprotect");
  };

  // ───── 그림 ─────
  const changePictures = (fn: (sh: Workbook["sheets"][number]) => Partial<Workbook["sheets"][number]>) =>
    ed.apply((book, k) => {
      const sheets = [...book.sheets];
      sheets[k] = { ...sheets[k], ...fn(sheets[k]), picsEdited: true, dirty: true };
      return { ...book, sheets };
    });
  // ───── 아이콘 · 3D 모델 · SmartArt · 수식 ─────
  const [iconDlg, setIconDlg] = useState(false);
  const [smartArtDlg, setSmartArtDlg] = useState<{ index?: number } | null>(null);
  const [textPane, setTextPane] = useState<number | null>(null);
  const [equationDlg, setEquationDlg] = useState<{ index?: number } | null>(null);
  const newPicture = (pics: Workbook["sheets"][number]["pictures"], images: Record<string, string>) => {
    const before = sheet.pictures?.length ?? 0;
    ed.apply((book, sh) => {
      const sheets = [...book.sheets];
      sheets[sh] = { ...sheets[sh], pictures: [...(sheets[sh].pictures ?? []), ...(pics ?? [])], picsEdited: true, dirty: true };
      return { ...book, sheets, images: { ...book.images, ...images } };
    });
    setSelectedPic(before);
  };
  const insertIcons = async (list: { svg: string; name: string }[]) => {
    setIconDlg(false);
    const at = sel.focus;
    const pics: NonNullable<Workbook["sheets"][number]["pictures"]> = [];
    const images: Record<string, string> = {};
    const stamp = Date.now();
    for (const [i, it] of list.entries()) {
      try {
        const png = await svgToPng(it.svg, 96, 96);
        const key = `icon:${stamp}:${i}`;
        images[`${key}.png`] = png;
        images[`${key}.svg`] = svgDataUrl(it.svg);
        pics.push({ image: `${key}.png`, svg: `${key}.svg`, from: [at.c, 8 + i * 100, at.r, 8], size: [96, 96], name: `그래픽 ${it.name}` });
      } catch (e) {
        setNotice(`아이콘을 넣지 못했어요: ${String(e)}`);
      }
    }
    if (pics.length) newPicture(pics, images);
    refocus();
  };
  const insertModel3d = async () => {
    if (editing) commit();
    const path = await pickModelPath();
    if (!path) return;
    try {
      const url = await loadModel3d(path);
      const g = loadGlb(url);
      if (!g) throw new Error("모델에 그릴 메시가 없습니다");
      const rot: [number, number, number] = [-20, 30, 0];
      const png = snapshotGlb(g, rot, 200, 200);
      if (!png) throw new Error("3D 그리기(WebGL)를 쓸 수 없습니다");
      const key = `model3d:${Date.now()}`;
      newPicture([{ image: `${key}.png`, from: [sel.focus.c, 0, sel.focus.r, 0], size: [200, 200], model3d: { glb: `${key}.glb`, rot, fit: glbFit(g), edited: true }, name: path.split(/[\\/]/).pop()?.replace(/\.glb$/i, "") }], { [`${key}.png`]: png, [`${key}.glb`]: url });
    } catch (e) {
      setNotice(`3D 모델을 넣지 못했어요: ${String(e)}`);
    }
    refocus();
  };
  const patchPicture = (i: number, patch: Partial<NonNullable<Workbook["sheets"][number]["pictures"]>[number]>, images?: Record<string, string>) =>
    ed.apply((book, sh) => {
      const sheets = [...book.sheets];
      sheets[sh] = { ...sheets[sh], pictures: sheets[sh].pictures?.map((p, k) => (k === i ? { ...p, ...patch } : p)), picsEdited: true, dirty: true };
      return { ...book, sheets, images: images ? { ...book.images, ...images } : book.images };
    });
  const rotateModel = (i: number, rot: [number, number, number]) => {
    const p = sheet.pictures?.[i];
    if (!p?.model3d) return;
    const g = loadGlb(wb.images[p.model3d.glb]);
    const png = g ? snapshotGlb(g, rot, p.size?.[0] ?? 200, p.size?.[1] ?? 200) : null;
    const key = `model3d:${Date.now()}.png`;
    patchPicture(i, { model3d: { ...p.model3d, rot, fit: p.model3d.fit ?? (g ? glbFit(g) : undefined), edited: true }, ...(png ? { image: key } : {}) }, png ? { [key]: png } : undefined);
  };
  // ───── 쿼리 및 연결 ─────
  const [queriesOpen, setQueriesOpen] = useState(false);
  const refreshConnection = async (c: Connection): Promise<boolean> => {
    const src = refreshSource(wb, c);
    if (!src) return false;
    try {
      const doc = await readTextDocument(src.path);
      const rows = parseDelimited(doc.text, src.delimiter).filter((r) => r.some((x) => x !== ""));
      ed.apply((book) => applyRefresh(book, c, rows, src.headers));
      return true;
    } catch (e) {
      setNotice(`'${c.name}' 을(를) 새로 고치지 못했어요: ${String(e)}`);
      return false;
    }
  };
  const refreshAll = async () => {
    for (const c of wb.connections ?? []) if (refreshSource(wb, c)) await refreshConnection(c);
    refreshPivots(true);
    calcNow();
  };
  // ───── 맞춤법 검사 ─────
  const [spell, setSpell] = useState<{ hits: SpellHit[]; languages: string[] } | null>(null);
  const runSpell = async () => {
    if (editing) commit();
    const rg = clipRange(range, sheet);
    const multi = rg.r1 !== rg.r2 || rg.c1 !== rg.c2;
    const cells: { r: number; c: number; text: string }[] = [];
    for (const row of sheet.rows) {
      if (multi && (row.index < rg.r1 || row.index > rg.r2)) continue;
      for (const c of row.cells) {
        if (multi && (c.col < rg.c1 || c.col > rg.c2)) continue;
        if (c.formula || c.value.t !== "text" || !c.value.v.trim()) continue;
        cells.push({ r: row.index, c: c.col, text: c.value.v });
      }
    }
    const res = await spellCheck(cells.map((x) => x.text));
    const hits: SpellHit[] = cells.flatMap((x, i) => res.issues[i].map((issue) => ({ ...x, issue })));
    setSpell({ hits, languages: res.languages });
    if (hits[0]) ed.setSel({ anchor: { r: hits[0].r, c: hits[0].c }, focus: { r: hits[0].r, c: hits[0].c } });
  };
  const spellReplace = (h: SpellHit, to: string, all: boolean) => {
    const targets = all ? (spell?.hits ?? []).filter((x) => x.issue.word === h.issue.word) : [h];
    const done = new Set<string>();
    ed.apply((book, sh) => {
      let b = book;
      for (const t of targets) {
        const key = `${t.r}:${t.c}`;
        if (done.has(key) && !all) continue;
        done.add(key);
        const cur = getCell(b.sheets[sh], t.r, t.c)?.value;
        if (!cur || cur.t !== "text") continue;
        const text = all ? cur.v.split(h.issue.word).join(to) : cur.v.slice(0, t.issue.start) + to + cur.v.slice(t.issue.start + t.issue.len);
        if (text !== cur.v) b = setInput(b, sh, t.r, t.c, text);
      }
      return b;
    });
  };
  // ───── 양식 컨트롤 ─────
  const [designMode, setDesignMode] = useState(false);
  const [selControl, setSelControl] = useState<number | null>(null);
  const [controlDlg, setControlDlg] = useState<number | null>(null);
  const setControls = (fn: (list: FormControl[]) => FormControl[], book?: Workbook) =>
    ed.apply((b0, sh) => {
      const b = book ?? b0;
      const sheets = [...b.sheets];
      sheets[sh] = { ...sheets[sh], controls: fn(sheets[sh].controls ?? []), controlsEdited: true, dirty: true };
      return { ...b, sheets };
    });
  const actControl = (k: number, input: { checked?: boolean; sel?: number; val?: number }) => {
    const acts = controlActions(wb, s, k, input, geo.cols, geo.rows);
    ed.apply((book, sh) => {
      let b = book;
      for (const a of acts) if (a.link) b = setInput(b, a.link.s, a.link.r, a.link.c, a.link.value);
      const sheets = [...b.sheets];
      sheets[sh] = { ...sheets[sh], controls: sheets[sh].controls?.map((c, i) => { const a = acts.find((x) => x.k === i); return a ? { ...c, ...(a.checked !== undefined ? { checked: a.checked } : {}), ...(a.sel !== undefined ? { sel: a.sel } : {}), ...(a.val !== undefined ? { val: a.val } : {}) } : c; }), controlsEdited: true, dirty: true };
      return { ...b, sheets };
    });
    const c = sheet.controls?.[k];
    if (c) queueChangeRef.current?.(s, { r1: 0, c1: 0, r2: 0, c2: 0 });
  };
  const controlMacro = (k: number) => {
    const name = sheet.controls?.[k]?.macro?.replace(/^.*!/, "");
    if (!name) return;
    if (!wb.macros?.length) {
      setNotice(`매크로 '${name}'을(를) 실행할 수 없습니다. 이 통합 문서에 매크로가 없습니다.`);
      return;
    }
    if (!macrosOn) {
      if (!window.confirm("이 통합 문서의 매크로를 사용하도록 설정할까요? (보안 경고의 [콘텐츠 사용]과 같습니다)")) return;
      setMacrosOn(true);
      setMacroBar(false);
    }
    runMacroNow(name);
  };
  const moveControl = (k: number, dx: number, dy: number) => {
    const c = sheet.controls?.[k];
    if (!c) return;
    const r = controlRect(c, geo.cols, geo.rows);
    const x = r.l + dx / zoom;
    const y = r.t + dy / zoom;
    setControls((list) => list.map((x0, i) => (i === k ? { ...x0, from: anchorAt(x, y, geo.cols, geo.rows), to: anchorAt(x + r.w, y + r.h, geo.cols, geo.rows) } : x0)));
  };
  const insertControl = (kind: string) => {
    if (editing) commit();
    const def = CONTROL_KINDS.find((x) => x.kind === kind)!;
    const x = geo.cols[sel.focus.c] + 4;
    const y = geo.rows[sel.focus.r] + 4;
    const c: FormControl = { kind, from: anchorAt(x, y, geo.cols, geo.rows), to: anchorAt(x + def.size[0], y + def.size[1], geo.cols, geo.rows), text: def.text, ...(kind === "Scroll" ? { min: 0, max: 100, val: 0, inc: 1, page: 10 } : kind === "Spin" ? { min: 0, max: 100, val: 0, inc: 1 } : {}) };
    const k = sheet.controls?.length ?? 0;
    setControls((list) => [...list, c]);
    setDesignMode(true);
    setSelControl(k);
    if (kind === "Button" || kind === "Drop" || kind === "List") setControlDlg(k);
  };
  const editObject = (i: number) => {
    const p = sheet.pictures?.[i];
    if (p?.smartart) setTextPane(i);
    else if (p?.shape?.mathml) setEquationDlg({ index: i });
  };
  const deletePicture = (i: number) => {
    const sl = sheet.pictures?.[i]?.slicer;
    if (sl) {
      ed.apply((book, sh) => removeSlicer(book, sh, sl));
      setSelectedPic(null);
      refocus();
      return;
    }
    changePictures((sh) => {
      const p = sh.pictures?.[i];
      return { pictures: sh.pictures?.filter((_, k) => k !== i), removedPictures: p?.raw !== undefined ? [...(sh.removedPictures ?? []), p.raw] : sh.removedPictures };
    });
    setSelectedPic(null);
    refocus();
  };
  const insertPicture = async () => {
    if (editing) commit();
    const path = await pickImagePath();
    if (!path) return;
    try {
      const img = await loadImage(path);
      // 너무 큰 그림은 화면에 맞게 줄인다 (가로 최대 480px)
      const k = Math.min(1, 480 / Math.max(1, img.width));
      const at = sel.focus;
      ed.apply((book, sh) => {
        const sheets = [...book.sheets];
        const cur = sheets[sh];
        sheets[sh] = { ...cur, pictures: [...(cur.pictures ?? []), { image: img.image, from: [at.c, 0, at.r, 0], size: [Math.round(img.width * k), Math.round(img.height * k)] }], picsEdited: true, dirty: true };
        return { ...book, sheets, images: { ...book.images, [img.image]: img.image } };
      });
      setSelectedPic(sheet.pictures?.length ?? 0);
    } catch (e) {
      setNotice(`그림을 넣지 못했어요: ${String(e)}`);
    }
    refocus();
  };

  // ───── 편집 도우미 ─────
  const today = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };
  const nowTime = () => {
    const d = new Date();
    return `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
  };
  const insertAtCaret = (el: HTMLInputElement | HTMLTextAreaElement, piece: string) => {
    if (!editing) return;
    const a = el.selectionStart ?? editing.text.length;
    const b = el.selectionEnd ?? a;
    setEditing({ ...editing, text: editing.text.slice(0, a) + piece + editing.text.slice(b), pickFrom: undefined, pick: null });
    pendingCaret.current = { el, at: a + piece.length };
  };
  /** Ctrl+Enter: 고른 칸 모두에 같은 입력 */
  const ctrlEnter = () => {
    if (!editing) return;
    let t = editing.text;
    if (t.startsWith("=")) {
      const open = (t.match(/\(/g) ?? []).length - (t.match(/\)/g) ?? []).length;
      if (open > 0) t += ")".repeat(open);
    }
    if (!validateRef.current(editing.r, editing.c, t)) return;
    const origin = { r: editing.r, c: editing.c };
    setEditing(null);
    const rg = clipRange(range, sheet);
    const multi = rg.r1 !== rg.r2 || rg.c1 !== rg.c2;
    ed.apply((book, sh) => (multi ? fillInput(book, sh, rg, origin, t) : setInput(book, sh, origin.r, origin.c, t)));
    refocus();
  };
  const runPasteSpecial = (opts: PasteOptions) => {
    if (!clip) {
      setNotice("먼저 복사할 범위를 고르고 Ctrl+C를 누르세요");
      return;
    }
    const rg = clipRange(range, sheet);
    const multi = rg.r1 !== rg.r2 || rg.c1 !== rg.c2;
    ed.apply((book, sh) => pasteSpecial(book, sh, { r: rg.r1, c: rg.c1 }, clip.clip, opts, multi ? rg : undefined));
    refocus();
  };
  const startPainter = (sticky: boolean) => {
    if (editing) commit();
    if (painter && !sticky) {
      setPainter(null);
      return;
    }
    setPainter({ clip: copyRange(wb, s, clipRange(range, sheet)), sticky });
    setNotice(sticky ? "서식 복사: 칠할 범위를 차례로 고르세요 (Esc로 끝)" : "서식 복사: 칠할 범위를 고르세요");
    refocus();
  };
  const sortColumns = () => {
    const multi = range.r1 !== range.r2 || range.c1 !== range.c2;
    const rg = multi ? clipRange(range, sheet) : currentRegion(sheet, sel.focus.r, sel.focus.c);
    return { rg, columns: Array.from({ length: rg.c2 - rg.c1 + 1 }, (_, i) => ({ col: rg.c1 + i, name: cellName(0, rg.c1 + i).replace(/\d+$/, ""), headerName: shownText(wb, sheet, rg.r1, rg.c1 + i) })) };
  };
  const page: PageSetup = sheet.page ?? {};
  const changePage = (patch: Partial<PageSetup>) => ed.apply((book, sh) => setPage(book, sh, { ...(book.sheets[sh].page ?? {}), ...patch }));
  const fontStep = (up: boolean) => {
    const size = focusStyle?.font.size ?? 11;
    const next = up ? SHEET_SIZES.find((v) => v > size) ?? size + 2 : [...SHEET_SIZES].reverse().find((v) => v < size) ?? Math.max(1, size - 1);
    font({ size: next });
  };
  const sheetTabColor = (k: number, color: string | undefined) =>
    ed.apply((book) => {
      const sheets = [...book.sheets];
      sheets[k] = { ...sheets[k], tabColor: color, tabColorEdited: true, dirty: true };
      return { ...book, sheets };
    });

  // ───── 데이터 유효성 검사 ─────
  validateRef.current = (r, c, t) => {
    // 수식: 문법이 틀렸거나 어느 표인지 모를 [@열]이 있으면 넣지 않는다 (Excel처럼)
    if (t.startsWith("=") && t.length > 1) {
      const problem = formulaProblem(t.slice(1), tableAt(sheet, r, c)?.name);
      if (problem) {
        window.alert(problem);
        return false;
      }
    }
    const v = validationAt(sheet, r, c);
    if (!v || ["none", "any", "custom"].includes(v.kind) || t === "" || t.startsWith("=")) return true;
    const num = (f?: string) => {
      if (f === undefined || f.trim() === "") return NaN;
      const x = parseInput(f.trim()).value;
      return x.t === "number" ? x.v : NaN;
    };
    const cmp = (x: number) => {
      const a = num(v.source);
      const b = num(v.formula2);
      if (isNaN(a)) return true;
      switch (v.operator ?? "between") {
        case "between":
          return x >= a && (isNaN(b) || x <= b);
        case "notBetween":
          return x < a || (!isNaN(b) && x > b);
        case "equal":
          return x === a;
        case "notEqual":
          return x !== a;
        case "greaterThan":
          return x > a;
        case "lessThan":
          return x < a;
        case "greaterThanOrEqual":
          return x >= a;
        case "lessThanOrEqual":
          return x <= a;
      }
      return true;
    };
    let ok = true;
    if (v.kind === "list") {
      const opts = v.source ? listOptions(wb, s, v.source, calc) : [];
      ok = !opts.length || opts.some((o) => o.toLowerCase() === t.trim().toLowerCase());
    } else if (v.kind === "textLength") ok = cmp(t.length);
    else {
      const x = parseInput(t).value;
      ok = x.t === "number" && (v.kind !== "whole" || Number.isInteger(x.v)) && cmp(x.v);
    }
    if (ok) return true;
    const msg = `${v.errorTitle ? `${v.errorTitle}\n\n` : ""}${v.error || "이 값은 이 셀에 정의된 데이터 유효성 검사 제한과 일치하지 않습니다."}`;
    if (v.errorStyle === "warning") return window.confirm(`${msg}\n\n그래도 넣을까요?`);
    window.alert(msg);
    return v.errorStyle === "information";
  };

  // ───── 필터 · 중복 · 조건부 서식 · 메모 ─────
  const af = sheet.autoFilter;
  const toggleFilter = () => {
    if (editing) commit();
    if (af) {
      ed.apply((book, sh) => setAutoFilter(book, sh, null));
      setNotice("필터를 껐어요");
    } else {
      const multi = range.r1 !== range.r2 || range.c1 !== range.c2;
      const rg = multi ? clipRange(range, sheet) : currentRegion(sheet, sel.focus.r, sel.focus.c);
      if (rg.r1 === rg.r2) {
        setNotice("필터를 걸 데이터 범위를 고르세요 (머리글 행과 데이터)");
        return;
      }
      ed.apply((book, sh) => setAutoFilter(book, sh, rg));
    }
    refocus();
  };
  const clearFilters = () => {
    if (!af?.columns?.length) return;
    ed.apply((book, sh) => {
      let next = book;
      for (const fc of af.columns ?? []) next = applyFilter(next, sh, af.range.c1 + fc.col, null);
      return next;
    });
    refocus();
  };
  const reapplyFilter = () => {
    if (!af) return;
    const region = currentRegion(sheet, af.range.r1, af.range.c1);
    const grown = { ...af.range, r2: Math.max(af.range.r2, region.r2) };
    ed.apply((book, sh) => {
      const sheets = [...book.sheets];
      sheets[sh] = { ...sheets[sh], autoFilter: { ...af, range: grown }, filterEdited: true, dirty: true };
      return refilter({ ...book, sheets }, sh);
    });
    refocus();
  };
  const openFilterMenu = (col: number, left: number, top: number) => {
    if (editing) commit();
    setFilterMenu({ col, left, top });
  };
  const dupColumns = useMemo(() => {
    if (!dupDialog) return [];
    const multi = range.r1 !== range.r2 || range.c1 !== range.c2;
    const rg = multi ? clipRange(range, sheet) : currentRegion(sheet, sel.focus.r, sel.focus.c);
    return Array.from({ length: rg.c2 - rg.c1 + 1 }, (_, i) => ({ col: rg.c1 + i, name: cellName(0, rg.c1 + i).replace(/\d+$/, ""), headerName: shownText(wb, sheet, rg.r1, rg.c1 + i) }));
  }, [dupDialog, range, sheet, sel.focus, wb]);
  const dupRange = () => {
    const multi = range.r1 !== range.r2 || range.c1 !== range.c2;
    return multi ? clipRange(range, sheet) : currentRegion(sheet, sel.focus.r, sel.focus.c);
  };
  const dataBar = (color: string) => {
    const rg = clipRange(range, sheet);
    ed.apply((book, sh) => addConditional(book, sh, rg, { kind: "dataBar", stops: [{ kind: "min", color }, { kind: "max", color }] }));
    refocus();
  };
  const iconSet = (set: string, n: number) => {
    const rg = clipRange(range, sheet);
    const stops = Array.from({ length: n }, (_, i) => ({ kind: "percent", value: String(Math.round((i * 100) / n)) }));
    ed.apply((book, sh) => addConditional(book, sh, rg, { kind: "iconSet", iconSet: set, stops }));
    refocus();
  };
  const colorScale = (colors: string[]) => {
    const rg = clipRange(range, sheet);
    const stops = colors.length === 3 ? [{ kind: "min", color: colors[0] }, { kind: "percentile", value: "50", color: colors[1] }, { kind: "max", color: colors[2] }] : [{ kind: "min", color: colors[0] }, { kind: "max", color: colors[1] }];
    ed.apply((book, sh) => addConditional(book, sh, rg, { kind: "colorScale", stops }));
    refocus();
  };
  const jumpNote = (dir: 1 | -1) => {
    const list = [...(sheet.notes ?? [])].sort((a, b) => a.row - b.row || a.col - b.col);
    if (!list.length) return setNotice("이 시트에는 메모가 없어요");
    const key = (n: { row: number; col: number }) => n.row * 20000 + n.col;
    const cur = sel.focus.r * 20000 + sel.focus.c;
    const next = dir > 0 ? list.find((n) => key(n) > cur) ?? list[0] : [...list].reverse().find((n) => key(n) < cur) ?? list[list.length - 1];
    const p = { r: next.row, c: next.col };
    ed.setSel({ anchor: p, focus: p });
    reveal(p);
    setNoteDialog(p);
  };
  const condMenu: (RibbonItem | "-")[] = [
    { label: "셀 강조 규칙", disabled: true },
    { label: "  보다 큼…", run: () => setCondDialog("greaterThan") },
    { label: "  보다 작음…", run: () => setCondDialog("lessThan") },
    { label: "  다음 값의 사이에 있음…", run: () => setCondDialog("between") },
    { label: "  같음…", run: () => setCondDialog("equal") },
    { label: "  텍스트 포함…", run: () => setCondDialog("containsText") },
    { label: "  발생 날짜 (오늘)…", run: () => setCondDialog("dateToday") },
    { label: "  중복 값…", run: () => setCondDialog("duplicateValues") },
    "-",
    { label: "상위/하위 규칙", disabled: true },
    { label: "  상위 10개 항목…", run: () => setCondDialog("top") },
    { label: "  상위 10%…", run: () => setCondDialog("topPercent") },
    { label: "  하위 10개 항목…", run: () => setCondDialog("bottom") },
    { label: "  하위 10%…", run: () => setCondDialog("bottomPercent") },
    { label: "  평균 초과…", run: () => setCondDialog("aboveAverage") },
    { label: "  평균 미만…", run: () => setCondDialog("belowAverage") },
    "-",
    { label: "데이터 막대", disabled: true },
    { label: "  파랑 데이터 막대", run: () => dataBar("#638EC6") },
    { label: "  녹색 데이터 막대", run: () => dataBar("#63C384") },
    { label: "  빨강 데이터 막대", run: () => dataBar("#FF555A") },
    { label: "  주황 데이터 막대", run: () => dataBar("#FFB628") },
    "-",
    { label: "아이콘 집합", disabled: true },
    { label: "  방향: 화살표 3개", run: () => iconSet("3Arrows", 3) },
    { label: "  방향: 화살표 5개", run: () => iconSet("5Arrows", 5) },
    { label: "  도형: 신호등 3개", run: () => iconSet("3TrafficLights1", 3) },
    { label: "  도형: 삼각형 3개", run: () => iconSet("3Triangles", 3) },
    { label: "  표시기: 기호 3개", run: () => iconSet("3Symbols", 3) },
    { label: "  표시기: 깃발 3개", run: () => iconSet("3Flags", 3) },
    { label: "  평가: 별 3개", run: () => iconSet("3Stars", 3) },
    { label: "  평가: 등급 5개", run: () => iconSet("5Rating", 5) },
    { label: "  평가: 4분면 5개", run: () => iconSet("5Quarters", 5) },
    "-",
    { label: "색조", disabled: true },
    { label: "  녹색 - 노랑 - 빨강", run: () => colorScale(["#63BE7B", "#FFEB84", "#F8696B"]) },
    { label: "  빨강 - 노랑 - 녹색", run: () => colorScale(["#F8696B", "#FFEB84", "#63BE7B"]) },
    { label: "  흰색 - 녹색", run: () => colorScale(["#FCFCFF", "#63BE7B"]) },
    { label: "  흰색 - 빨강", run: () => colorScale(["#FCFCFF", "#F8696B"]) },
    "-",
    { label: "새 규칙 (수식 사용)…", run: () => setCondDialog("formula") },
    { label: "규칙 관리…", run: () => setCondMgr(true) },
    { label: "규칙 지우기: 선택한 셀", run: () => ed.apply((book, sh) => clearConditional(book, sh, clipRange(range, sheet))) },
    { label: "규칙 지우기: 시트 전체", disabled: !sheet.conditional?.length, run: () => ed.apply((book, sh) => clearConditional(book, sh, null)) },
  ];

  // ───── 함수 넣기 · 자동 합계 종류 ─────
  const insertFunction = (name: string) => {
    setFnDialog(null);
    const base = editing ? editing.text : "=";
    const text = (base.startsWith("=") ? base : "=") + `${name}(`;
    setEditing({ r: editing?.r ?? sel.focus.r, c: editing?.c ?? sel.focus.c, text, mode: "edit", bar: editing?.bar });
    setCaret(null);
    requestAnimationFrame(() => {
      const el = editing?.bar ? barRef.current : inputRef.current;
      el?.focus({ preventScroll: true });
      el?.setSelectionRange(text.length, text.length);
    });
  };
  const autoFn = (fn: string) => {
    if (editing) return;
    const formula = autoSumFormula(wb, s, sel.focus.r, sel.focus.c).replace(/^SUM/, fn);
    startEdit(sel.focus, `=${formula}`, "edit");
  };
  const clearKind = (kind: "all" | "formats" | "contents") => {
    if (editing) commit();
    ed.apply((book, sh) => {
      let next = book;
      for (const one of [...extraSel, range]) {
        const rg = clipRange(one, sheet);
        if (kind !== "formats") next = clearRange(next, sh, rg);
        if (kind !== "contents") next = applyStyle(next, sh, rg, () => ({ ...book.styles[0] }));
      }
      return next;
    });
    refocus();
  };
  const setFreeze = (f: [number, number] | undefined) => {
    ed.apply((book, sh) => {
      const sheets = [...book.sheets];
      sheets[sh] = { ...sheets[sh], freeze: f, dirty: true };
      return { ...book, sheets };
    });
    refocus();
  };
  const exportPdf = async (which: "all" | "one") => {
    const sheets = which === "one" ? [s] : printableSheets(wb);
    if (!sheets.length) return setNotice("PDF로 저장할 내용이 없어요");
    const path = await pickExportPath(doc.path || doc.name, "pdf", "PDF 문서");
    if (!path) return;
    setNotice("PDF로 저장하는 중…");
    setPrinting({ sheets, pdf: path });
  };
  const exportCsv = async () => {
    const path = await pickExportPath(doc.path, "csv", "CSV (쉼표로 분리)");
    if (!path) return;
    const ext = extent(sheet);
    const rows: string[][] = [];
    for (let r = 0; r < ext.rows; r++) {
      const row: string[] = [];
      for (let c = 0; c < ext.cols; c++) {
        const cell = getCell(sheet, r, c);
        row.push(cell ? formatValue(cell.value, wb.styles[cell.style]?.numFmt ?? "General", wb.date1904).text : "");
      }
      rows.push(row);
    }
    try {
      await saveTextFile(path, Papa.unparse(rows, { newline: "\r\n" }), true);
      setNotice(`"${sheet.name}" 시트를 CSV로 저장했어요`);
    } catch (e) {
      setNotice(`CSV로 저장하지 못했어요: ${String(e)}`);
    }
  };
  const toggleGrid = () =>
    ed.apply((book, sh) => {
      const sheets = [...book.sheets];
      sheets[sh] = { ...sheets[sh], showGrid: !sheets[sh].showGrid, dirty: true };
      return { ...book, sheets };
    });

  const quickTools = (
    <>
      {tool("저장 (Ctrl+S)", <Save size={15} />, save, { active: ed.modified })}
      {tool("되돌리기 (Ctrl+Z)", <Undo2 size={15} />, ed.undo, { disabled: !ed.canUndo })}
      {tool("다시 실행 (Ctrl+Y)", <Redo2 size={15} />, ed.redo, { disabled: !ed.canRedo })}
    </>
  );
  const ribbonRight = (
    <>
      {notice && <span className="viewer__bar-note">{notice}</span>}
      <select className="ribbon__select" title="확대/축소" aria-label="확대/축소" value={Math.round(zoom * 100)} onChange={(e) => setZoom(Number(e.target.value) / 100)}>
        {[...new Set([...ZOOMS, Math.round(zoom * 100)])].sort((a, b) => a - b).map((z) => (
          <option key={z} value={z}>
            {z}%
          </option>
        ))}
      </select>
    </>
  );
  const FN_ICONS: Record<(typeof CATEGORIES)[number], React.ReactNode> = {
    재무: <Landmark size={20} />,
    논리: <ToggleLeft size={20} />,
    텍스트: <Type size={20} />,
    "날짜/시간": <CalendarClock size={20} />,
    "찾기/참조": <BookOpen size={20} />,
    "수학/삼각": <Pi size={20} />,
    통계: <BarChart3 size={20} />,
    정보: <Info size={20} />,
  };
  const fnMenu = (cat: (typeof CATEGORIES)[number]): RibbonItem => ({
    label: cat,
    icon: FN_ICONS[cat],
    big: true,
    menu: [
      ...CATALOG.filter((x) => x.category === cat).map((x) => ({ label: x.name, title: `${syntaxOf(x)} — ${x.desc}`, run: () => insertFunction(x.name) })),
      "-" as const,
      { label: "함수 삽입…", run: () => setFnDialog({ category: cat }) },
    ],
  });
  const autoSumMenu: (RibbonItem | "-")[] = [
    { label: "합계", run: () => autoFn("SUM") },
    { label: "평균", run: () => autoFn("AVERAGE") },
    { label: "숫자 개수", run: () => autoFn("COUNT") },
    { label: "최대값", run: () => autoFn("MAX") },
    { label: "최소값", run: () => autoFn("MIN") },
    "-",
    { label: "기타 함수…", run: () => setFnDialog({}) },
  ];
  const fontNode = (
    <span className="xr__row">
      <select className="ribbon__select" title="글꼴" aria-label="글꼴" value={focusStyle?.font.name ?? ""} onChange={(e) => font({ name: e.target.value })}>
        {!SHEET_FONTS.includes(focusStyle?.font.name ?? "") && <option value={focusStyle?.font.name ?? ""}>{focusStyle?.font.name}</option>}
        {SHEET_FONTS.map((f) => (
          <option key={f} value={f}>
            {f}
          </option>
        ))}
      </select>
      <select className="ribbon__select ribbon__size" title="글꼴 크기" aria-label="글꼴 크기" value={focusStyle?.font.size ?? 11} onChange={(e) => font({ size: Number(e.target.value) })}>
        {!SHEET_SIZES.includes(focusStyle?.font.size ?? 11) && <option value={focusStyle?.font.size}>{focusStyle?.font.size}</option>}
        {SHEET_SIZES.map((v) => (
          <option key={v} value={v}>
            {v}
          </option>
        ))}
      </select>
    </span>
  );
  const colorNode = (
    <span className="xr__row">
      <label className="ribbon__color" title="글꼴 색">
        <span style={{ borderColor: focusStyle?.font.color ?? "#000000" }}>가</span>
        <input type="color" value={focusStyle?.font.color ?? "#000000"} onChange={(e) => font({ color: e.target.value.toUpperCase() })} />
      </label>
      <label className="ribbon__color" title="채우기 색">
        <span className="ribbon__fill" style={{ borderColor: focusStyle?.fill ?? "#FFFF00" }}>
          ▧
        </span>
        <input type="color" value={focusStyle?.fill ?? "#FFFF00"} onChange={(e) => style((st) => ({ ...st, fill: e.target.value.toUpperCase() }))} />
      </label>
    </span>
  );
  const numFmtNode = (
    <select className="ribbon__select" title="표시 형식" aria-label="표시 형식" value={fmtOption ? fmtOption.code : "__custom"} onChange={(e) => (e.target.value === "__more" ? setFormatDialog(true) : style((st) => ({ ...st, numFmt: e.target.value })))}>
      {!fmtOption && <option value="__custom">사용자 지정</option>}
      {NUMBER_FORMATS.map((f) => (
        <option key={f.code} value={f.code}>
          {f.label}
        </option>
      ))}
      <option value="__more">기타 표시 형식…</option>
    </select>
  );
  // ───── 스레드 메모 ─────
  const jumpThread = (d: -1 | 1) => {
    const list = [...(sheet.threads ?? [])].sort((a, b) => a.row - b.row || a.col - b.col);
    if (!list.length) return;
    const cur = list.findIndex((t) => t.row > sel.focus.r || (t.row === sel.focus.r && t.col >= sel.focus.c));
    const here = threadAt(sheet, sel.focus.r, sel.focus.c);
    let i = d > 0 ? (here ? list.indexOf(here) + 1 : cur < 0 ? 0 : cur) : (here ? list.indexOf(here) - 1 : (cur < 0 ? list.length : cur) - 1);
    i = (i + list.length) % list.length;
    const p = { r: list[i].row, c: list[i].col };
    ed.setSel({ anchor: p, focus: p });
    setCommentsOpen(true);
    requestAnimationFrame(() => reveal(p));
  };

  // ───── 이동 · 이동 옵션 ─────
  const goSpecial = (o: SpecialOptions) => {
    const found = specialCells(wb, s, o, extraSel.length || range.r1 !== range.r2 || range.c1 !== range.c2 ? [...extraSel, clipRange(range, sheet)] : null, sel.focus);
    if (!found.length) return setNotice("해당하는 셀이 없습니다.");
    const last = found[found.length - 1];
    setExtraSel(found.slice(0, -1));
    addingSel.current = false;
    ed.setSel({ anchor: { r: last.r1, c: last.c1 }, focus: { r: last.r2, c: last.c2 } });
    requestAnimationFrame(() => reveal({ r: found[0].r1, c: found[0].c1 }));
  };

  // ───── 도형 · 텍스트 상자 · 기호 ─────
  const insertShape = (prst: string, textBox = false) => {
    if (editing) commit();
    const at = sheet.pictures?.length ?? 0;
    const pic = newShape(wb, prst, sel.focus, textBox);
    ed.apply((book, sh) => updateSheet(book, sh, (x) => ({ ...x, pictures: [...(x.pictures ?? []), pic], picsEdited: true, dirty: true })));
    setSelectedPic(at);
    if (textBox) setShapeEdit(at);
  };
  const selectedShape = selectedPic !== null ? sheet.pictures?.[selectedPic]?.shape : undefined;
  const selectedPicture = selectedPic !== null ? sheet.pictures?.[selectedPic] : undefined;
  const changeShape = (patch: Partial<ShapeSpec>) => {
    if (selectedPic === null || !selectedShape) return;
    const i = selectedPic;
    ed.apply((book, sh) => updateSheet(book, sh, (x) => ({ ...x, pictures: x.pictures?.map((p, k) => (k === i && p.shape ? { ...p, shape: { ...p.shape, ...patch, edited: true } } : p)), picsEdited: true, dirty: true })));
  };
  const setShapeText = (i: number, text: string | null) => {
    setShapeEdit(null);
    if (text === null) return refocus();
    ed.apply((book, sh) => updateSheet(book, sh, (x) => ({ ...x, pictures: x.pictures?.map((p, k) => (k === i && p.shape && (p.shape.text ?? "") !== text ? { ...p, shape: { ...p.shape, text: text || undefined, edited: true } } : p)), picsEdited: true, dirty: true })));
    refocus();
  };
  const insertSymbol = (ch: string) => {
    if (editing) {
      const at = caret ?? editing.text.length;
      setEditing({ ...editing, text: editing.text.slice(0, at) + ch + editing.text.slice(at) });
      setCaret(at + ch.length);
      return;
    }
    const cur = getCell(sheet, sel.focus.r, sel.focus.c);
    startEdit(sel.focus, `${cur && !cur.formula ? inputOf(cur, wb.styles[cur.style]) : ""}${ch}`, "edit");
  };
  const changePicture = (patch: Partial<SheetPicture>) => {
    if (selectedPic === null) return;
    const i = selectedPic;
    // 칸에 붙은 그림(to 가 있는)은 새 크기로 끝 칸을 다시 잡는다
    const marker = (x: number, y: number): [number, number, number, number] => {
      const c = Math.max(0, indexAt(geo.cols, x));
      const r = Math.max(0, indexAt(geo.rows, y));
      return [c, x - geo.cols[c], r, y - geo.rows[r]];
    };
    ed.apply((book, sh) =>
      updateSheet(book, sh, (x) => ({
        ...x,
        pictures: x.pictures?.map((p, k) => {
          if (k !== i) return p;
          const next = { ...p, ...patch, moved: true };
          if (patch.size && p.to) {
            const left = geo.cols[Math.min(p.from[0], geo.cols.length - 1)] + p.from[1];
            const top = geo.rows[Math.min(p.from[2], geo.rows.length - 1)] + p.from[3];
            next.to = marker(left + patch.size[0], top + patch.size[1]);
          }
          return next;
        }),
        picsEdited: true,
        dirty: true,
      })),
    );
  };

  // ───── 보기 ─────
  const [viewsDlg, setViewsDlg] = useState(false);
  const setSheetView = (view: "pageBreakPreview" | "pageLayout" | undefined) => ed.view((book, sh) => updateSheet(book, sh, (x) => ({ ...x, view, dirty: true })));
  const pageLayoutInfo = useMemo(() => (sheet.view === "pageBreakPreview" ? layoutPages(wb, s) : null), [sheet.view, wb, s]);
  const zoomToSelection = () => {
    const rg = clipRange(range, sheet);
    const w = geo.cols[Math.min(rg.c2 + 1, geo.cols.length - 1)] - geo.cols[rg.c1];
    const h = geo.rows[Math.min(rg.r2 + 1, geo.rows.length - 1)] - geo.rows[rg.r1];
    const el = scrollRef.current;
    if (!el || w <= 0 || h <= 0) return;
    const z = Math.max(0.1, Math.min(4, Math.min((el.clientWidth - geo.headerW) / w, (el.clientHeight - geo.headerH) / h)));
    setZoom(Math.floor(z * 100) / 100);
    requestAnimationFrame(() => reveal({ r: rg.r1, c: rg.c1 }));
  };
  /** 창 나누기: 고른 칸 위 · 왼쪽에서 (A1 이면 화면 가운데) */
  const toggleSplit = () => {
    if (sheet.split) return ed.view((book, sh) => updateSheet(book, sh, (x) => ({ ...x, split: undefined, dirty: true })));
    const el = scrollRef.current;
    const viewW = (el?.clientWidth ?? 800) / zoom - geo.headerW;
    const viewH = (el?.clientHeight ?? 600) / zoom - geo.headerH;
    const { r, c } = sel.focus;
    let y = r > 0 ? geo.rows[r] - view.top : 0;
    let x = c > 0 ? geo.cols[c] - view.left : 0;
    if (y <= 0 || y >= viewH) y = r > 0 ? viewH / 2 : 0;
    if (x <= 0 || x >= viewW) x = c > 0 ? viewW / 2 : 0;
    if (!x && !y) {
      x = viewW / 2;
      y = viewH / 2;
    }
    ed.view((book, sh) => updateSheet(book, sh, (sx) => ({ ...sx, split: { x: Math.round(x * 0.75), y: Math.round(y * 0.75), topRow: r, leftCol: c }, freeze: undefined, dirty: true })));
  };
  // 페이지 나누기 (고른 칸 위 · 왼쪽)
  const insertBreak = () =>
    ed.apply((book, sh) =>
      updateSheet(book, sh, (x) => {
        const { r, c } = sel.focus;
        const rows = r > 0 ? [...new Set([...(x.rowBreaks ?? []), r])].sort((a, b) => a - b) : x.rowBreaks;
        const cols = c > 0 ? [...new Set([...(x.colBreaks ?? []), c])].sort((a, b) => a - b) : x.colBreaks;
        return { ...x, rowBreaks: rows, colBreaks: cols, breaksEdited: true, dirty: true };
      }),
    );
  const removeBreak = () =>
    ed.apply((book, sh) => updateSheet(book, sh, (x) => ({ ...x, rowBreaks: x.rowBreaks?.filter((b) => b !== sel.focus.r), colBreaks: x.colBreaks?.filter((b) => b !== sel.focus.c), breaksEdited: true, dirty: true })));
  const resetBreaks = () => ed.apply((book, sh) => updateSheet(book, sh, (x) => ({ ...x, rowBreaks: [], colBreaks: [], breaksEdited: true, dirty: true })));
  const setBackground = async () => {
    const path = await pickImagePath();
    if (!path) return;
    try {
      const img = await loadImage(path);
      ed.apply((book, sh) => updateSheet({ ...book, images: { ...book.images, [img.image]: img.image } }, sh, (x) => ({ ...x, background: img.image, backgroundEdited: true, dirty: true })));
    } catch (e) {
      setNotice(`그림을 넣지 못했어요: ${String(e)}`);
    }
  };
  const splitPx = (sheet.split ? { x: (sheet.split.x * 96) / 72 * zoom, y: (sheet.split.y * 96) / 72 * zoom } : null);
  /** 나눈 창 스크롤 맞추기: 같은 행 창은 세로, 같은 열 창은 가로를 함께 */
  const syncPanes = (key: "main" | "tl" | "tr" | "bl", sc: { left: number; top: number; w: number; h: number }) => {
    const set = (el: HTMLDivElement | null, left?: number, top?: number) => {
      if (!el) return;
      if (left !== undefined && Math.abs(el.scrollLeft - left) > 1) el.scrollLeft = left;
      if (top !== undefined && Math.abs(el.scrollTop - top) > 1) el.scrollTop = top;
    };
    const L = sc.left * zoom;
    const T = sc.top * zoom;
    if (key === "main") {
      setView(sc);
      set(paneRefs.tr.current, L, undefined);
      set(paneRefs.bl.current, undefined, T);
    } else if (key === "tr") {
      set(scrollRef.current, L, undefined);
      set(paneRefs.tl.current, undefined, T);
    } else if (key === "bl") {
      set(scrollRef.current, undefined, T);
      set(paneRefs.tl.current, L, undefined);
    } else {
      set(paneRefs.tr.current, undefined, T);
      set(paneRefs.bl.current, L, undefined);
    }
  };
  /** 나누기 막대 끌기 */
  const dragSplit = (e: React.MouseEvent, axis: "x" | "y") => {
    e.preventDefault();
    const start = axis === "x" ? e.clientX : e.clientY;
    const base = sheet.split ? sheet.split[axis] : 0;
    const move = (ev: MouseEvent) => {
      const d = ((axis === "x" ? ev.clientX : ev.clientY) - start) / zoom * 0.75;
      const next = Math.max(0, Math.round(base + d));
      ed.view((book, sh) => updateSheet(book, sh, (x) => (x.split ? { ...x, split: { ...x.split, [axis]: next } } : x)));
    };
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      // 끝까지 끌면 나누기 없애기
      ed.view((book, sh) => updateSheet(book, sh, (x) => (x.split && x.split.x < 8 && x.split.y < 8 ? { ...x, split: undefined } : x)));
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };
  const renderPane = (key: "tl" | "tr" | "bl", style: CSSProperties) => (
              <div key={key} className="sheet-pane" style={style}>
                <SheetGrid
                  wb={wb}
                  sheet={sheet}
                  sheetIndex={s}
                  sel={sel}
                  geo={geo}
                  zoom={zoom}
                  cond={cond}
                  showFormulas={showFormulas}
                  errorCheck={errorCheckOn}
                  arrows={arrowsHere}
                  circles={circles?.sheet === s ? circles.cells : undefined}
                  pages={pageLayoutInfo}
                  onSelect={onSelect}
                  onDoubleClick={(p) => startEdit(mergeTopLeft(sheet, p), null, "edit")}
                  onContextMenu={onGridMenu}
                  onResizeCol={onResizeCol}
                  onResizeRow={onResizeRow}
                  onAutoFitCol={onAutoFitCol}
                  onScroll={(sc) => syncPanes(key, sc)}
                  scrollRef={paneRefs[key]}
                />
              </div>
            );
  /** 그림 · 차트 앞뒤 순서 (정렬 › 앞으로 가져오기 등) */
  const orderPicture = (to: "front" | "back" | "forward" | "backward") => {
    if (selectedPic === null) return;
    const list = sheet.pictures ?? [];
    const i = selectedPic;
    const j = to === "front" ? list.length - 1 : to === "back" ? 0 : to === "forward" ? Math.min(list.length - 1, i + 1) : Math.max(0, i - 1);
    if (i === j) return;
    ed.apply((book, sh) =>
      updateSheet(book, sh, (x) => {
        const pics = [...(x.pictures ?? [])];
        const [p] = pics.splice(i, 1);
        pics.splice(j, 0, { ...p, moved: true });
        return { ...x, pictures: pics, picsEdited: true, dirty: true };
      }),
    );
    setSelectedPic(j);
  };

  // ───── 데이터 탭 ─────
  /** "시트!A1" 이나 "A1" → 이 시트 칸 */
  const cellOf = (text: string) => {
    const ref = parseRef(wb, text.includes("!") ? text : `${quoteSheet(sheet.name)}!${text}`);
    return ref && ref.range.r1 === ref.range.r2 && ref.range.c1 === ref.range.c2 ? { sheet: ref.sheet, r: ref.range.r1, c: ref.range.c1 } : null;
  };
  const absName = (rg: Range) => `${quoteSheet(sheet.name)}!${rangeName(rg).replace(/([A-Z]+)(\d+)/g, "$$$1$$$2")}`;
  /** 목록 범위: 여러 칸을 골랐으면 그 범위, 아니면 고른 칸이 든 데이터 영역 */
  const listRange = () => (range.r1 !== range.r2 || range.c1 !== range.c2 ? clipRange(range, sheet) : currentRegion(sheet, sel.focus.r, sel.focus.c));
  const importText = async () => {
    if (editing) commit();
    const path = await pickTextPath();
    if (!path) return;
    try {
      const doc = await readTextDocument(path);
      setImportDlg({ name: path.split(/[\\/]/).pop() ?? path, text: doc.text, encoding: doc.encoding });
    } catch (e) {
      setNotice(`파일을 읽지 못했어요: ${String(e)}`);
    }
  };
  const runFlashFill = () => {
    if (editing) commit();
    const out = flashFill(wb, s, sel.focus.r, sel.focus.c);
    if (!out) {
      setNotice("빠른 채우기: 패턴을 찾지 못했어요. 옆 열 데이터와 함께 예를 한두 개 입력한 뒤 다시 해 보세요.");
      return;
    }
    ed.apply(() => out.wb);
    setNotice(`빠른 채우기로 ${out.filled}개 칸을 채웠어요`);
  };
  const toggleCircles = (on: boolean) => {
    if (!on) return setCircles(null);
    const cells = invalidCells(wb, s);
    setCircles({ sheet: s, cells });
    setNotice(cells.length ? `잘못된 데이터 ${cells.length}개를 표시했어요` : "잘못된 데이터가 없어요");
  };
  const openForecast = () => {
    const rg = listRange();
    if (rg.c2 - rg.c1 < 1 || rg.r2 - rg.r1 < 2) return setNotice("예측 시트: 타임라인 열과 값 열(두 열)을 고르세요");
    const header = getCell(sheet, rg.r1, rg.c1)?.value.t === "text" || getCell(sheet, rg.r1, rg.c1 + 1)?.value.t === "text";
    const r1 = header ? rg.r1 + 1 : rg.r1;
    const t = { r1, c1: rg.c1, r2: rg.r2, c2: rg.c1 };
    const v = { r1, c1: rg.c1 + 1, r2: rg.r2, c2: rg.c1 + 1 };
    const nums: number[] = [];
    for (let r = r1; r <= rg.r2; r++) {
      const x = getCell(sheet, r, rg.c1)?.value;
      if (x?.t === "number") nums.push(x.v);
    }
    if (nums.length < 3) return setNotice("예측 시트: 타임라인 열에 날짜나 숫자가 있어야 해요");
    const sorted = [...nums].sort((a, b) => a - b);
    const step = sorted.slice(1).reduce((m, x, i) => Math.min(m, x - sorted[i] || m), Infinity);
    const fmt = wb.styles[getCell(sheet, r1, rg.c1)?.style ?? 0]?.numFmt ?? "General";
    setForecastDlg({ timeline: absName(t), values: absName(v), last: sorted[sorted.length - 1], step: Number.isFinite(step) ? step : 1, dates: /[ymd]/i.test(fmt.replace(/"[^"]*"/g, "")) });
  };

  // ───── 수식 분석 ─────
  const arrowsHere = trace.sheet === s ? trace.arrows : [];
  const tracePrec = (errorsOnly = false) => {
    if (editing) commit();
    const base = trace.sheet === s ? trace : { sheet: s, arrows: [], prec: new Set<string>(), dep: new Set<string>() };
    const out = tracePrecedents(wb, s, sel.focus, base.arrows, errorsOnly ? new Set() : base.prec, errorsOnly);
    if (out.arrows.length === base.arrows.length) setNotice(errorsOnly ? "오류의 원인이 되는 칸을 찾지 못했어요." : "이 칸이 참조하는 칸이 없어요 (또는 이미 모두 추적했어요).");
    setTrace({ ...base, sheet: s, arrows: out.arrows, prec: out.traced });
  };
  const traceDep = () => {
    if (editing) commit();
    const base = trace.sheet === s ? trace : { sheet: s, arrows: [], prec: new Set<string>(), dep: new Set<string>() };
    const out = traceDependents(wb, s, sel.focus, base.arrows, base.dep);
    if (out.arrows.length === base.arrows.length) setNotice("이 칸을 참조하는 수식이 없어요 (또는 이미 모두 추적했어요).");
    setTrace({ ...base, sheet: s, arrows: out.arrows, dep: out.traced });
  };
  const clearArrows = (kind?: "prec" | "dep") =>
    setTrace((t) => (kind ? { ...t, arrows: t.arrows.filter((a) => (kind === "dep" ? a.kind !== "dep" : a.kind === "dep")), [kind]: new Set<string>() } : { sheet: -1, arrows: [], prec: new Set(), dep: new Set() }));
  const issues = useMemo(() => (errorDialog !== null ? sheetIssues(sheet) : []), [errorDialog !== null, sheet]);
  const goIssue = (i: number) => {
    const it = issues[i];
    setErrorDialog(i);
    if (!it) return;
    const p = { r: it.r, c: it.c };
    ed.setSel({ anchor: p, focus: p });
    requestAnimationFrame(() => reveal(p));
  };
  const ignoreIssue = (r: number, c: number, kind: IssueKind) =>
    ed.apply((book, sh) => updateSheet(book, sh, (x) => ({ ...x, ignoredErrors: [...(x.ignoredErrors ?? []), { ranges: [{ r1: r, c1: c, r2: r, c2: c }], kinds: [kind] }], ignoredEdited: true, dirty: true })));
  const fixIssue = (r: number, c: number, kind: IssueKind) => {
    const cell = getCell(sheet, r, c);
    if (!cell) return;
    if (kind === "numberStoredAsText" && cell.value.t === "text") {
      const text = cell.value.v.trim();
      const pct = text.endsWith("%");
      const v = Number(text.replace(/[,%]/g, "")) / (pct ? 100 : 1);
      if (Number.isFinite(v)) ed.apply((book, sh) => recalc(updateSheet(book, sh, (x) => putCell(x, r, c, (old) => (old ? { ...old, value: { t: "number", v }, sst: undefined } : null)))));
    }
    if (kind === "formula") {
      // 위(없으면 왼쪽) 칸 수식을 이 자리로 옮겨 쓴다
      const up = r > 0 ? getCell(sheet, r - 1, c)?.formula : undefined;
      const left = c > 0 ? getCell(sheet, r, c - 1)?.formula : undefined;
      const f = up ? moveFormula(up, 1, 0) : left ? moveFormula(left, 0, 1) : null;
      if (f) ed.apply((book, sh) => setInput(book, sh, r, c, `=${f}`));
    }
  };
  // 고른 칸의 오류 표시 (스마트 태그)
  const focusIssue = errorCheckOn && !editing ? cellIssue(sheet, sel.focus.r, sel.focus.c) : null;
  const addWatch = () => {
    const rg = clipRange(range, sheet);
    const add: Watch[] = [];
    for (let r = rg.r1; r <= Math.min(rg.r2, rg.r1 + 200); r++) for (let c = rg.c1; c <= Math.min(rg.c2, rg.c1 + 50); c++) if (!watches.some((w) => w.sheet === s && w.r === r && w.c === c)) add.push({ sheet: s, r, c });
    setWatches([...watches, ...add]);
    setWatchOpen(true);
  };
  const setCalcMode = (mode: Workbook["calcMode"]) =>
    ed.apply((book) => {
      const next = { ...book, calcMode: mode, calcEdited: true };
      // 자동으로 돌아오면 바로 계산
      if (!mode) {
        const out = recalc(next, true);
        calcBase.current = out;
        return out;
      }
      return next;
    });
  const calcNow = (sheetOnly = false) =>
    ed.apply((book, sh) => {
      const out = recalc(book, true);
      const next = sheetOnly ? { ...book, sheets: book.sheets.map((x, k) => (k === sh ? out.sheets[k] : x)) } : out;
      calcBase.current = next;
      return next;
    });
  const nameSuggestion = () => {
    // 고른 칸 왼쪽 · 위 칸 글
    const left = sel.focus.c > 0 ? getCell(sheet, sel.focus.r, sel.focus.c - 1)?.value : undefined;
    const up = sel.focus.r > 0 ? getCell(sheet, sel.focus.r - 1, sel.focus.c)?.value : undefined;
    const t = left?.t === "text" ? left.v : up?.t === "text" ? up.v : "";
    return toName(t);
  };
  const insertName = (name: string) => {
    if (editing) {
      const text = editing.text;
      const at = caret ?? text.length;
      const next = text.slice(0, at) + name + text.slice(at);
      setEditing({ ...editing, text: next });
      setCaret(at + name.length);
      return;
    }
    startEdit(sel.focus, `=${name}`, "edit");
  };
  /** 이름 붙여넣기 › 목록 붙여넣기: 이름과 참조 대상을 두 열로 */
  const pasteNameList = () => {
    const names = (wb.definedNames ?? []).filter((n) => !n.name.startsWith("_xlnm.") && (n.sheet === undefined || n.sheet === s)).sort((a, b) => a.name.localeCompare(b.name));
    if (!names.length) return setNotice("정의된 이름이 없어요.");
    ed.apply((book, sh) => {
      let out = book;
      names.forEach((n, i) => {
        out = setInput(out, sh, sel.focus.r + i, sel.focus.c, n.name);
        out = setInput(out, sh, sel.focus.r + i, sel.focus.c + 1, `'=${n.value}`);
      });
      return out;
    });
  };

  const ribbonTabs: RibbonTab[] = [
    {
      name: "파일",
      groups: [
        {
          name: "저장",
          items: [
            ...(onNew ? [{ label: "새로 만들기", icon: <FilePlus2 size={20} />, big: true, run: onNew, title: "새 통합 문서 (Ctrl+N)" }] : []),
            { label: "저장", icon: <Save size={20} />, big: true, run: save, dot: ed.modified, title: "저장 (Ctrl+S)" },
            { label: "다른 이름으로 저장", icon: <SaveAll size={20} />, big: true, run: saveAs, title: "다른 이름으로 저장 (Ctrl+Shift+S)" },
            { label: "CSV로 저장", icon: <FileDown size={20} />, big: true, run: exportCsv, title: "지금 시트를 CSV(쉼표로 분리)로 저장" },
          ],
        },
        {
          name: "인쇄 · 내보내기",
          items: [
            { label: "인쇄", icon: <Printer size={20} />, big: true, run: () => setPrinting((p) => p ?? { sheets: [s] }), title: "인쇄 (Ctrl+P)" },
            { label: "PDF로 저장", icon: <FileType2 size={20} />, big: true, run: () => void exportPdf("all"), menu: [{ label: "모든 시트", run: () => void exportPdf("all") }, { label: "지금 시트만", run: () => void exportPdf("one") }], title: "쪽 나누기 · 머리글/바닥글을 그대로 PDF로" },
          ],
        },
        {
          name: "정보",
          items: [
            { label: "속성", icon: <Info size={20} />, big: true, run: () => setPropsDlg(true), title: "제목 · 만든 이 · 키워드 등 문서 속성" },
            { label: "문서 검사", icon: <ScanSearch size={20} />, big: true, run: () => setInspectDlg(true), title: "숨겨진 데이터 · 개인 정보 찾기" },
            { label: "옵션", icon: <Settings2 size={20} />, big: true, run: () => setOptionsDlg(true), title: "Excel 옵션: 계산 · 오류 검사 · 표시 · 편집" },
          ],
        },
      ],
    },
    {
      name: "홈",
      groups: [
        {
          name: "클립보드",
          items: [
            {
              label: "붙여넣기",
              icon: <ClipboardPaste size={20} />,
              big: true,
              run: pasteFromClipboard,
              title: "붙여넣기 (Ctrl+V)",
              menu: [
                { label: "붙여넣기", run: pasteFromClipboard },
                { label: "값 붙여넣기", run: () => runPasteSpecial({ mode: "values" }) },
                { label: "수식 붙여넣기", run: () => runPasteSpecial({ mode: "formulas" }) },
                { label: "서식 붙여넣기", run: () => runPasteSpecial({ mode: "formats" }) },
                { label: "값 및 서식 붙여넣기", run: () => runPasteSpecial({ mode: "valuesFormats" }) },
                { label: "행/열 바꿈", run: () => runPasteSpecial({ mode: "all", transpose: true }) },
                "-",
                { label: "선택하여 붙여넣기… (Ctrl+Alt+V)", run: () => setPasteDialog(true) },
              ],
            },
            { label: "잘라내기", icon: <Scissors size={15} />, run: () => doCopy(true), title: "잘라내기 (Ctrl+X)" },
            { label: "복사", icon: <Copy size={15} />, run: () => doCopy(false), title: "복사 (Ctrl+C)" },
            { label: "서식 복사", icon: <PaintRoller size={15} />, run: () => startPainter(false), double: () => startPainter(true), on: !!painter, title: "서식 복사 (두 번 누르면 여러 곳에)" },
          ],
        },
        {
          name: "글꼴",
          items: [
            { node: fontNode },
            { label: "글꼴 크기 크게", icon: <span className="ribbon__text">가<sup>+</sup></span>, run: () => fontStep(true) },
            { label: "글꼴 크기 작게", icon: <span className="ribbon__text">가<sup>−</sup></span>, run: () => fontStep(false) },
            { label: "굵게", icon: <Bold size={15} />, run: () => font({ bold: !focusStyle?.font.bold }), on: !!focusStyle?.font.bold, title: "굵게 (Ctrl+B)" },
            { label: "기울임꼴", icon: <Italic size={15} />, run: () => font({ italic: !focusStyle?.font.italic }), on: !!focusStyle?.font.italic, title: "기울임꼴 (Ctrl+I)" },
            {
              label: "밑줄",
              icon: <Underline size={15} />,
              run: () => font({ underline: focusStyle?.font.underline ? undefined : "single" }),
              on: !!focusStyle?.font.underline,
              title: "밑줄 (Ctrl+U)",
              menu: [
                { label: "밑줄", run: () => font({ underline: "single" }) },
                { label: "이중 밑줄", run: () => font({ underline: "double" }) },
                { label: "밑줄 없음", run: () => font({ underline: undefined }) },
              ],
            },
            { label: "취소선", icon: <Strikethrough size={15} />, run: () => font({ strike: !focusStyle?.font.strike }), on: !!focusStyle?.font.strike },
            {
              label: "테두리",
              icon: <Table2 size={15} />,
              menu: [
                { label: "아래쪽 테두리", run: () => borders("bottom") },
                { label: "위쪽 테두리", run: () => borders("top") },
                { label: "왼쪽 테두리", run: () => borders("left") },
                { label: "오른쪽 테두리", run: () => borders("right") },
                "-",
                { label: "모든 테두리", run: () => borders("all") },
                { label: "바깥쪽 테두리", run: () => borders("outside") },
                { label: "굵은 바깥쪽 테두리", run: () => borders("thickOutside") },
                { label: "굵은 아래쪽 테두리", run: () => borders("thickBottom") },
                "-",
                { label: "테두리 없음", run: () => borders("none") },
                { label: "다른 테두리…", run: () => setFormatDialog(true) },
              ],
            },
            { node: colorNode },
          ],
        },
        {
          name: "맞춤",
          items: [
            { label: "위쪽 맞춤", icon: <ArrowUpToLine size={15} />, run: () => style((st) => ({ ...st, vAlign: "top" })), on: focusStyle?.vAlign === "top" },
            { label: "가운데 맞춤", icon: <FoldVertical size={15} />, run: () => style((st) => ({ ...st, vAlign: "center" })), on: focusStyle?.vAlign === "center", title: "세로 가운데 맞춤" },
            { label: "아래쪽 맞춤", icon: <ArrowDownToLine size={15} />, run: () => style((st) => ({ ...st, vAlign: undefined })), on: !focusStyle?.vAlign || focusStyle.vAlign === "bottom" },
            { label: "왼쪽", icon: <AlignLeft size={15} />, run: () => style((st) => ({ ...st, hAlign: st.hAlign === "left" ? undefined : "left" })), on: focusStyle?.hAlign === "left", title: "텍스트 왼쪽 맞춤" },
            { label: "가운데", icon: <AlignCenter size={15} />, run: () => style((st) => ({ ...st, hAlign: st.hAlign === "center" ? undefined : "center" })), on: focusStyle?.hAlign === "center", title: "가운데 맞춤" },
            { label: "오른쪽", icon: <AlignRight size={15} />, run: () => style((st) => ({ ...st, hAlign: st.hAlign === "right" ? undefined : "right" })), on: focusStyle?.hAlign === "right", title: "텍스트 오른쪽 맞춤" },
            { label: "들여쓰기 줄임", icon: <ListIndentDecrease size={15} />, run: () => style((st) => ({ ...st, indent: Math.max(0, (st.indent ?? 0) - 1), hAlign: st.hAlign ?? "left" })) },
            { label: "들여쓰기 늘림", icon: <ListIndentIncrease size={15} />, run: () => style((st) => ({ ...st, indent: Math.min(15, (st.indent ?? 0) + 1), hAlign: st.hAlign === "right" ? "right" : "left" })) },
            {
              label: "방향",
              icon: <RotateCcw size={15} />,
              on: !!focusStyle?.rotation,
              menu: [
                { label: "시계 반대 방향 각도", run: () => style((st) => ({ ...st, rotation: 45 })) },
                { label: "시계 방향 각도", run: () => style((st) => ({ ...st, rotation: 135 })) },
                { label: "세로 쓰기", run: () => style((st) => ({ ...st, rotation: 255 })) },
                { label: "텍스트 위로 회전", run: () => style((st) => ({ ...st, rotation: 90 })) },
                { label: "텍스트 아래로 회전", run: () => style((st) => ({ ...st, rotation: 180 })) },
                { label: "회전 없음", run: () => style((st) => ({ ...st, rotation: 0 })) },
                "-",
                { label: "셀 맞춤 서식…", run: () => setFormatDialog(true) },
              ],
            },
            { label: "자동 줄 바꿈", icon: <WrapText size={15} />, run: () => style((st) => ({ ...st, wrap: !st.wrap || undefined })), on: !!focusStyle?.wrap },
            {
              label: "병합하고 가운데 맞춤",
              icon: <Merge size={15} />,
              run: toggleMerge,
              on: merged,
              menu: [
                { label: "병합하고 가운데 맞춤", run: toggleMerge },
                { label: "전체 병합", run: () => ed.apply((book, sh) => {
                  let next = book;
                  for (let r = range.r1; r <= Math.min(range.r2, range.r1 + 5000); r++) next = mergeRange(next, sh, { ...range, r1: r, r2: r });
                  return next;
                }) },
                { label: "셀 병합", run: () => ed.apply((book, sh) => mergeRange(book, sh, range)) },
                { label: "셀 분할", run: () => ed.apply((book, sh) => unmergeRange(book, sh, range)) },
              ],
            },
          ],
        },
        {
          name: "표시 형식",
          items: [
            { node: numFmtNode },
            { label: "통화", icon: <span className="ribbon__text">₩</span>, run: () => style((st) => ({ ...st, numFmt: '"₩"#,##0' })), title: "통화 표시 형식" },
            { label: "백분율", icon: <span className="ribbon__text">%</span>, run: () => style((st) => ({ ...st, numFmt: "0%" })), title: "백분율 스타일" },
            { label: "쉼표", icon: <span className="ribbon__text">,</span>, run: () => style((st) => ({ ...st, numFmt: "#,##0" })), title: "쉼표 스타일" },
            { label: "자릿수 늘림", icon: <span className="ribbon__text">.0+</span>, run: () => style((st) => ({ ...st, numFmt: changeDecimals(st.numFmt, 1) })) },
            { label: "자릿수 줄임", icon: <span className="ribbon__text">.0−</span>, run: () => style((st) => ({ ...st, numFmt: changeDecimals(st.numFmt, -1) })) },
          ],
        },
        {
          name: "스타일",
          items: [
            { label: "조건부 서식", icon: <Highlighter size={20} />, big: true, menu: condMenu },
            { label: "표 서식", icon: <Table2 size={20} />, big: true, menu: TABLE_STYLES.map((st) => ({ label: tableStyleLabel(st), on: focusTable?.style === st, run: () => openTableDialog(st) })) },
            {
              label: "셀 스타일",
              icon: <Palette size={20} />,
              big: true,
              menu: cellStyles(wb.theme).flatMap((it, i, all) => [
                ...(i === 0 || all[i - 1].group !== it.group ? [{ label: it.group, disabled: true } as RibbonItem] : []),
                { label: `  ${it.label}`, run: () => style(it.apply) },
              ]),
            },
          ],
        },
        {
          name: "셀",
          items: [
            {
              label: "삽입",
              icon: <Plus size={18} />,
              big: true,
              menu: [
                { label: "셀 삽입…", run: () => setShiftDialog("insert") },
                { label: "시트 행 삽입", run: () => structure(true, true) },
                { label: "시트 열 삽입", run: () => structure(false, true) },
                { label: "시트 삽입", run: () => {
                  const at = s + 1;
                  ed.apply((book) => addSheet(book, at));
                  switchSheet(at);
                } },
              ],
            },
            {
              label: "삭제",
              icon: <Minus size={18} />,
              big: true,
              menu: [
                { label: "셀 삭제…", run: () => setShiftDialog("delete") },
                { label: "시트 행 삭제", run: () => structure(true, false) },
                { label: "시트 열 삭제", run: () => structure(false, false) },
                { label: "시트 삭제", disabled: visibleSheets.length <= 1, run: () => {
                  if (!window.confirm(`"${sheet.name}" 시트를 지울까요? 이 시트를 가리키는 수식은 #REF!가 됩니다.`)) return;
                  const k = s;
                  ed.apply((book) => deleteSheet(book, k));
                  ed.setSheet(Math.max(0, k - 1));
                } },
              ],
            },
            {
              label: "서식",
              icon: <Paintbrush size={18} />,
              big: true,
              menu: [
                { label: "셀 서식… (Ctrl+1)", run: () => setFormatDialog(true) },
                "-",
                { label: "행 높이…", run: () => setSizeDialog("row") },
                { label: "열 너비…", run: () => setSizeDialog("col") },
                { label: "행 높이 자동 맞춤", run: () => ed.apply((book, sh) => setRowHeight(book, sh, range.r1, Math.min(range.r2, extent(sheet).rows), null)) },
                { label: "열 너비 자동 맞춤", run: () => { for (let c = range.c1; c <= Math.min(range.c2, extent(sheet).cols); c++) onAutoFitCol(c); } },
                "-",
                { label: "행 숨기기", run: () => ed.apply((book, sh) => hideRows(book, sh, range.r1, range.r2, true)) },
                { label: "행 숨기기 취소", run: () => ed.apply((book, sh) => hideRows(book, sh, Math.max(0, range.r1 - 1), range.r2 + 1, false)) },
                { label: "열 숨기기", run: () => ed.apply((book, sh) => hideCols(book, sh, range.c1, range.c2, true)) },
                { label: "열 숨기기 취소", run: () => ed.apply((book, sh) => hideCols(book, sh, Math.max(0, range.c1 - 1), range.c2 + 1, false)) },
                "-",
                { label: "시트 이름 바꾸기", run: () => setRenaming({ k: s, text: sheet.name }) },
                { label: "시트 이동/복사…", run: () => setMoveDialog(s) },
                { label: "탭 색…", run: () => setColorDialog(s) },
              ],
            },
          ],
        },
        {
          name: "편집",
          items: [
            { label: "자동 합계", icon: <Sigma size={15} />, run: autoSum, menu: autoSumMenu, title: "자동 합계 (Alt+=)" },
            {
              label: "채우기",
              icon: <ListOrdered size={15} />,
              menu: [
                { label: "아래쪽 (Ctrl+D)", run: () => ed.apply((book, sh) => fill(book, sh, range, true)) },
                { label: "오른쪽 (Ctrl+R)", run: () => ed.apply((book, sh) => fill(book, sh, range, false)) },
                { label: "위쪽", run: () => ed.apply((book, sh) => fillBack(book, sh, clipRange(range, sheet), true)) },
                { label: "왼쪽", run: () => ed.apply((book, sh) => fillBack(book, sh, clipRange(range, sheet), false)) },
                { label: "계열…", run: () => setSeriesDlg(true) },
                { label: "빠른 채우기 (Ctrl+E)", run: runFlashFill },
              ],
            },
            {
              label: "지우기",
              icon: <Eraser size={15} />,
              menu: [
                { label: "모두 지우기", run: () => clearKind("all") },
                { label: "서식 지우기", run: () => clearKind("formats") },
                { label: "내용 지우기 (Delete)", run: () => clearKind("contents") },
                { label: "메모 지우기", run: () => ed.apply((book, sh) => {
                  let next = book;
                  for (const n of book.sheets[sh].notes ?? []) if (n.row >= range.r1 && n.row <= range.r2 && n.col >= range.c1 && n.col <= range.c2) next = setNote(next, sh, n.row, n.col, null, "");
                  return next;
                }) },
                { label: "하이퍼링크 제거", run: () => ed.apply((book, sh) => setLink(book, sh, clipRange(range, sheet), null)) },
              ],
            },
            {
              label: "정렬 및 필터",
              icon: <ArrowDownAZ size={15} />,
              menu: [
                { label: "텍스트 오름차순 정렬", run: () => sortSelection(false) },
                { label: "텍스트 내림차순 정렬", run: () => sortSelection(true) },
                { label: "사용자 지정 정렬…", run: () => setSortDialog(true) },
                "-",
                { label: "필터 (Ctrl+Shift+L)", run: toggleFilter, on: !!af },
              ],
            },
            {
              label: "찾기 및 선택",
              icon: <Search size={15} />,
              run: () => setFind({ replace: false, query: find?.query ?? "", with: find?.with ?? "", matchCase: false, all: false, at: 0 }),
              title: "찾기 (Ctrl+F) · 바꾸기 (Ctrl+H)",
              menu: [
                { label: "찾기… (Ctrl+F)", run: () => setFind({ replace: false, query: find?.query ?? "", with: find?.with ?? "", matchCase: false, all: false, at: 0 }) },
                { label: "바꾸기… (Ctrl+H)", run: () => setFind({ replace: true, query: find?.query ?? "", with: find?.with ?? "", matchCase: false, all: false, at: 0 }) },
                { label: "이동… (F5)", run: () => setGotoDlg("goto") },
                { label: "이동 옵션…", run: () => setGotoDlg("special") },
                "-",
                { label: "수식", run: () => goSpecial({ kind: "formulas" }) },
                { label: "메모", run: () => goSpecial({ kind: "notes" }) },
                { label: "조건부 서식", run: () => goSpecial({ kind: "conditional" }) },
                { label: "상수", run: () => goSpecial({ kind: "constants" }) },
                { label: "데이터 유효성 검사", run: () => goSpecial({ kind: "validation" }) },
                { label: "개체 선택", run: () => (sheet.pictures?.length ? setSelectedPic(0) : setNotice("이 시트에는 개체가 없어요")) },
              ],
            },
          ],
        },
      ],
    },
    {
      name: "삽입",
      groups: [
        {
          name: "셀 · 시트",
          items: [
            { label: "행", icon: <Rows3 size={20} />, big: true, run: () => structure(true, true), title: "행 삽입" },
            { label: "열", icon: <Columns3 size={20} />, big: true, run: () => structure(false, true), title: "열 삽입" },
            { label: "시트", icon: <FileSpreadsheet size={20} />, big: true, run: () => {
              const at = s + 1;
              ed.apply((book) => addSheet(book, at));
              switchSheet(at);
            }, title: "새 시트" },
          ],
        },
        {
          name: "표",
          items: [
            { label: "피벗 테이블", icon: <Rows3 size={20} />, big: true, run: () => setPivotDialog(true), title: "피벗 테이블 만들기" },
            { label: "표", icon: <Table2 size={20} />, big: true, run: () => openTableDialog("TableStyleMedium2"), title: "표 만들기 (Ctrl+T)" },
          ],
        },
        {
          name: "차트",
          items: [
            { label: "세로 막대형", icon: <ChartColumn size={20} />, big: true, run: () => insertChart("column"), menu: CHART_KINDS.filter((k) => k.kind === "column").map((k) => ({ label: k.label, run: () => insertChart(k.kind, k.grouping) })) },
            { label: "가로 막대형", icon: <ChartBar size={20} />, big: true, run: () => insertChart("bar"), menu: CHART_KINDS.filter((k) => k.kind === "bar").map((k) => ({ label: k.label, run: () => insertChart(k.kind, k.grouping) })) },
            { label: "꺾은선형", icon: <ChartLine size={20} />, big: true, run: () => insertChart("line"), menu: CHART_KINDS.filter((k) => k.kind === "line").map((k) => ({ label: k.label, run: () => insertChart(k.kind, k.grouping) })) },
            { label: "원형", icon: <ChartPie size={20} />, big: true, run: () => insertChart("pie"), menu: CHART_KINDS.filter((k) => k.kind === "pie" || k.kind === "doughnut").map((k) => ({ label: k.label, run: () => insertChart(k.kind, k.grouping) })) },
            { label: "영역형", icon: <ChartArea size={20} />, big: true, run: () => insertChart("area"), menu: CHART_KINDS.filter((k) => k.kind === "area").map((k) => ({ label: k.label, run: () => insertChart(k.kind, k.grouping) })) },
            { label: "분산형", icon: <ChartScatter size={20} />, big: true, run: () => insertChart("scatter"), menu: [{ label: "분산형", run: () => insertChart("scatter") }, { label: "거품형 (X · Y · 크기 열)", run: () => insertChart("bubble") }] },
            {
              label: "기타 차트",
              icon: <ChartNetwork size={20} />,
              big: true,
              run: () => insertChart("radar"),
              menu: CHART_KINDS.filter((k) => ["radar", "combo", "stock"].includes(k.kind)).map((k) => ({ label: k.label, run: () => insertChart(k.kind, k.grouping) })),
            },
          ],
        },
        {
          name: "스파크라인",
          items: [
            { label: "꺾은선형", icon: <ChartLine size={15} />, run: () => setSparkDialog("line"), title: "꺾은선형 스파크라인" },
            { label: "열", icon: <ChartColumn size={15} />, run: () => setSparkDialog("column"), title: "열 스파크라인" },
            { label: "승패", icon: <span className="ribbon__text">±</span>, run: () => setSparkDialog("stacked"), title: "승패 스파크라인" },
          ],
        },
        {
          name: "일러스트레이션",
          items: [
            { label: "그림", icon: <ImagePlus size={20} />, big: true, run: insertPicture, title: "그림 넣기 (PNG · JPG · GIF · BMP)" },
            { label: "아이콘", icon: <Sparkles size={20} />, big: true, run: () => setIconDlg(true), title: "아이콘 넣기 (SVG)" },
            { label: "3D 모델", icon: <Box size={20} />, big: true, run: insertModel3d, title: "3D 모델 넣기 (GLB) · 끌어서 돌리기" },
            { label: "SmartArt", icon: <Network size={20} />, big: true, run: () => setSmartArtDlg({}), title: "정보를 시각적으로 나타내는 SmartArt 그래픽" },
            {
              label: "도형",
              icon: <Shapes size={20} />,
              big: true,
              run: () => insertShape("rect"),
              menu: SHAPE_GROUPS.flatMap((g) => [{ label: g.name, disabled: true }, ...g.items.map((it) => ({ label: it.label, run: () => insertShape(it.prst) }))]),
            },
          ],
        },
        { name: "링크", items: [{ label: "링크", icon: <Link2 size={20} />, big: true, run: () => setLinkDialog({ url: currentLink?.url ?? "https://" }), title: "하이퍼링크 (Ctrl+K)" }] },
        {
          name: "필터",
          items: [
            { label: "슬라이서", icon: <ListFilter size={20} />, big: true, disabled: !focusTable && !focusPivot, run: () => setSlicerDlg(true), title: focusTable || focusPivot ? "표 · 피벗 테이블을 단추로 거르는 슬라이서 넣기" : "표나 피벗 테이블 안의 칸을 고른 뒤 넣을 수 있습니다" },
            { label: "시간 표시 막대", icon: <CalendarRange size={20} />, big: true, disabled: !focusPivot, run: () => setTimelineDlg(true), title: focusPivot ? "피벗 테이블을 날짜 기간으로 거르기" : "피벗 테이블 안의 칸을 고른 뒤 넣을 수 있습니다" },
          ],
        },
        {
          name: "텍스트",
          items: [
            { label: "텍스트 상자", icon: <TextCursorInput size={20} />, big: true, run: () => insertShape("rect", true), title: "텍스트 상자 넣기" },
            { label: "머리글/바닥글", icon: <PanelTop size={20} />, big: true, run: () => (setSheetView("pageLayout"), setPageDialog("머리글/바닥글")), title: "쪽마다 찍을 머리글 · 바닥글" },
          ],
        },
        {
          name: "기호",
          items: [
            { label: "함수", icon: <FunctionSquare size={20} />, big: true, run: () => setFnDialog({}), title: "함수 삽입 (Shift+F3)" },
            { label: "기호", icon: <Omega size={20} />, big: true, run: () => setSymbolDlg(true), title: "특수 문자 넣기" },
            { label: "수식", icon: <Sigma size={20} />, big: true, run: () => setEquationDlg({}), title: "수식 넣기 (수식 편집기)" },
          ],
        },
      ],
    },
    {
      name: "페이지 레이아웃",
      groups: [
        {
          name: "페이지 설정",
          items: [
            {
              label: "여백",
              icon: <Ruler size={20} />,
              big: true,
              menu: [...MARGIN_PRESETS.map((x) => ({ label: x.label, on: JSON.stringify(page.margins ?? MARGIN_PRESETS[0].m) === JSON.stringify(x.m), run: () => changePage({ margins: x.m }) })), "-" as const, { label: "사용자 지정 여백…", run: () => setPageDialog("여백") }],
            },
            {
              label: "용지 방향",
              icon: <RotateCcw size={20} />,
              big: true,
              menu: [
                { label: "세로", on: page.orientation !== "landscape", run: () => changePage({ orientation: "portrait" }) },
                { label: "가로", on: page.orientation === "landscape", run: () => changePage({ orientation: "landscape" }) },
              ],
            },
            { label: "크기", icon: <FileCog size={20} />, big: true, menu: PAPERS.map((x) => ({ label: x.label, on: (page.paper ?? 9) === x.id, run: () => changePage({ paper: x.id }) })) },
            {
              label: "인쇄 영역",
              icon: <Printer size={20} />,
              big: true,
              menu: [
                { label: "인쇄 영역 설정 (고른 범위)", run: () => ed.apply((book, sh) => setPrintName(book, sh, "Print_Area", rangeName(clipRange(range, sheet))) ?? book) },
                { label: "인쇄 영역 해제", disabled: !printName(wb, s, "Print_Area"), run: () => ed.apply((book, sh) => setPrintName(book, sh, "Print_Area", "") ?? book) },
              ],
            },
            {
              label: "나누기",
              icon: <SeparatorHorizontal size={20} />,
              big: true,
              menu: [
                { label: "페이지 나누기 삽입", run: insertBreak },
                { label: "페이지 나누기 제거", disabled: !sheet.rowBreaks?.includes(sel.focus.r) && !sheet.colBreaks?.includes(sel.focus.c), run: removeBreak },
                { label: "페이지 나누기 모두 원래대로", disabled: !sheet.rowBreaks?.length && !sheet.colBreaks?.length, run: resetBreaks },
              ],
            },
            sheet.background
              ? { label: "배경 삭제", icon: <ImageOff size={20} />, big: true, run: () => ed.apply((book, sh) => updateSheet(book, sh, (x) => ({ ...x, background: undefined, backgroundEdited: true, dirty: true }))) }
              : { label: "배경", icon: <ImagePlus size={20} />, big: true, run: setBackground, title: "시트 배경 그림" },
            { label: "인쇄 제목", icon: <Rows3 size={20} />, big: true, run: () => setPageDialog("시트"), title: "쪽마다 반복할 행 · 열" },
            { label: "페이지 설정", icon: <Scaling size={20} />, big: true, run: () => setPageDialog("페이지") },
          ],
        },
        {
          name: "크기 조정",
          items: [
            {
              label: "맞춤",
              icon: <Maximize2 size={20} />,
              big: true,
              menu: [
                { label: "배율 100%", on: !page.fit && (page.scale ?? 100) === 100, run: () => changePage({ fit: false, scale: 100 }) },
                { label: "한 페이지에 시트 맞추기", on: !!page.fit && page.fitWidth === 1 && page.fitHeight === 1, run: () => changePage({ fit: true, fitWidth: 1, fitHeight: 1 }) },
                { label: "한 페이지에 모든 열 맞추기", on: !!page.fit && page.fitWidth === 1 && !page.fitHeight, run: () => changePage({ fit: true, fitWidth: 1, fitHeight: 0 }) },
                { label: "한 페이지에 모든 행 맞추기", on: !!page.fit && !page.fitWidth && page.fitHeight === 1, run: () => changePage({ fit: true, fitWidth: 0, fitHeight: 1 }) },
                "-",
                { label: "사용자 지정 배율…", run: () => setPageDialog("페이지") },
              ],
            },
          ],
        },
        {
          name: "시트 옵션",
          items: [
            { label: "눈금선 보기", icon: <Grid2x2 size={15} />, on: sheet.showGrid, run: toggleGrid },
            { label: "눈금선 인쇄", icon: <Grid2x2 size={15} />, on: !!page.gridlines, run: () => changePage({ gridlines: !page.gridlines || undefined }) },
            { label: "제목 보기", icon: <Columns2 size={15} />, on: !sheet.hideHeaders, run: () => ed.view((book, sh) => updateSheet(book, sh, (x) => ({ ...x, hideHeaders: !x.hideHeaders || undefined, dirty: true }))), title: "행 · 열 머리글 보이기" },
            { label: "제목 인쇄", icon: <Columns2 size={15} />, on: !!page.headings, run: () => changePage({ headings: !page.headings || undefined }) },
            { label: "인쇄", icon: <Printer size={20} />, big: true, run: () => setPrinting((p) => p ?? { sheets: [s] }), title: "인쇄 (Ctrl+P)" },
          ],
        },
        {
          name: "정렬",
          items: [
            { label: "앞으로 가져오기", icon: <BringToFront size={15} />, disabled: selectedPic === null, run: () => orderPicture("forward"), menu: [{ label: "앞으로 가져오기", run: () => orderPicture("forward") }, { label: "맨 앞으로 가져오기", run: () => orderPicture("front") }] },
            { label: "뒤로 보내기", icon: <SendToBack size={15} />, disabled: selectedPic === null, run: () => orderPicture("backward"), menu: [{ label: "뒤로 보내기", run: () => orderPicture("backward") }, { label: "맨 뒤로 보내기", run: () => orderPicture("back") }] },
          ],
        },
      ],
    },
    {
      name: "수식",
      groups: [
        {
          name: "함수 라이브러리",
          items: [
            { label: "함수 삽입", icon: <FunctionSquare size={20} />, big: true, run: () => setFnDialog({}), title: "함수 삽입 (Shift+F3)" },
            { label: "자동 합계", icon: <Sigma size={20} />, big: true, run: autoSum, menu: autoSumMenu },
            fnMenu("재무"),
            fnMenu("논리"),
            fnMenu("텍스트"),
            fnMenu("날짜/시간"),
            fnMenu("찾기/참조"),
            fnMenu("수학/삼각"),
            fnMenu("통계"),
            fnMenu("정보"),
          ],
        },
        {
          name: "정의된 이름",
          items: [
            { label: "이름 관리자", icon: <Tags size={20} />, big: true, run: () => setNameDialog(true), title: "이름 관리자 (Ctrl+F3)" },
            { label: "이름 정의", icon: <Tag size={15} />, run: () => setDefineName(true), title: "고른 범위에 이름 붙이기" },
            {
              label: "수식에서 사용",
              icon: <FunctionSquare size={15} />,
              run: () => undefined,
              menu: [
                ...(wb.definedNames ?? []).filter((n) => !n.name.startsWith("_xlnm.") && (n.sheet === undefined || n.sheet === s)).map((n) => ({ label: n.name, run: () => insertName(n.name) })),
                { label: "이름 붙여넣기 › 목록 붙여넣기", run: pasteNameList },
              ],
            },
            { label: "선택 영역에서 만들기", icon: <ListPlus size={15} />, run: () => setCreateNames(true), title: "선택 영역에서 이름 만들기 (Ctrl+Shift+F3)" },
          ],
        },
        {
          name: "수식 분석",
          items: [
            { label: "참조되는 셀 추적", icon: <ArrowRightToLine size={15} />, run: () => tracePrec(), title: "고른 칸 수식이 읽는 칸을 화살표로 (다시 누르면 한 단계 더)" },
            { label: "참조하는 셀 추적", icon: <ArrowLeftFromLine size={15} />, run: traceDep, title: "고른 칸을 읽는 수식 칸을 화살표로" },
            {
              label: "연결선 제거",
              icon: <Eraser size={15} />,
              run: () => clearArrows(),
              disabled: !arrowsHere.length,
              menu: [
                { label: "연결선 제거", run: () => clearArrows() },
                { label: "참조되는 셀 추적 연결선 제거", run: () => clearArrows("prec") },
                { label: "참조하는 셀 추적 연결선 제거", run: () => clearArrows("dep") },
              ],
            },
            { label: "수식 표시", icon: <Eye size={15} />, run: () => setShowFormulas((v) => !v), on: showFormulas, title: "칸에 결과 대신 수식 보이기 (Ctrl+`)" },
            {
              label: "오류 검사",
              icon: <TriangleAlert size={15} />,
              run: () => setErrorDialog(0),
              menu: [
                { label: "오류 검사…", run: () => setErrorDialog(0) },
                { label: "오류 추적", run: () => tracePrec(true) },
                ...(circular.length
                  ? circular.slice(0, 20).map((k) => {
                      const [ks, r, c] = k.split(":").map(Number);
                      return { label: `순환 참조: ${ks === s ? "" : `${wb.sheets[ks]?.name}!`}${cellName(r, c)}`, run: () => (ks !== s && ed.setSheet(ks), ed.setSel({ anchor: { r, c }, focus: { r, c } }), requestAnimationFrame(() => reveal({ r, c }))) };
                    })
                  : [{ label: "순환 참조 없음", run: () => undefined }]),
                { label: errorCheckOn ? "✓ 백그라운드 오류 검사" : "백그라운드 오류 검사", run: () => setErrorCheckOn((v) => !v) },
              ],
            },
            { label: "수식 계산", icon: <ListChecks size={15} />, run: () => setEvalDialog(true), title: "수식을 한 단계씩 계산해 보기" },
            { label: "조사식 창", icon: <ScanEye size={20} />, big: true, on: watchOpen, run: () => setWatchOpen((v) => !v), title: "칸 값 · 수식을 늘 보이게" },
          ],
        },
        {
          name: "계산",
          items: [
            {
              label: "계산 옵션",
              icon: <Settings2 size={20} />,
              big: true,
              run: () => undefined,
              menu: [
                { label: `${!wb.calcMode ? "✓ " : ""}자동`, run: () => setCalcMode(undefined) },
                { label: `${wb.calcMode === "autoNoTable" ? "✓ " : ""}데이터 표만 제외하고 자동`, run: () => setCalcMode("autoNoTable") },
                { label: `${wb.calcMode === "manual" ? "✓ " : ""}수동`, run: () => setCalcMode("manual") },
                { label: `${wb.iterate ? "✓ " : ""}반복 계산…`, run: () => setIterDialog(true) },
              ],
            },
            { label: "지금 계산", icon: <Calculator size={15} />, run: () => calcNow(), title: "통합 문서 전체를 계산 (F9)" },
            { label: "시트 계산", icon: <Calculator size={15} />, run: () => calcNow(true), title: "이 시트만 계산 (Shift+F9)" },
          ],
        },
      ],
    },
    {
      name: "데이터",
      groups: [
        {
          name: "데이터 가져오기 및 변환",
          items: [{ label: "텍스트/CSV에서", icon: <FileInput size={20} />, big: true, run: importText, title: "텍스트 · CSV 파일의 데이터를 가져오기" }],
        },
        {
          name: "쿼리 및 연결",
          items: [
            { label: "모두 새로 고침", icon: <RefreshCw size={20} />, big: true, run: () => void refreshAll(), title: "쿼리 · 연결 · 피벗 테이블 · 수식을 모두 새로 고침 (Ctrl+Alt+F5)" },
            { label: "쿼리 및 연결", icon: <Database size={20} />, big: true, on: queriesOpen, run: () => setQueriesOpen((v) => !v), title: "Power Query 쿼리와 데이터 연결 보기 · 새로 고침" },
          ],
        },
        {
          name: "정렬 및 필터",
          items: [
            { label: "오름차순", icon: <ArrowDownAZ size={20} />, big: true, run: () => sortSelection(false), title: "텍스트 오름차순 정렬" },
            { label: "내림차순", icon: <ArrowDownZA size={20} />, big: true, run: () => sortSelection(true), title: "텍스트 내림차순 정렬" },
            { label: "정렬", icon: <ListOrdered size={20} />, big: true, run: () => setSortDialog(true), title: "여러 기준으로 정렬" },
            { label: "필터", icon: <Filter size={20} />, big: true, run: toggleFilter, on: !!af, title: "필터 (Ctrl+Shift+L)" },
            { label: "지우기", icon: <Eraser size={20} />, big: true, run: () => (hasAdvancedFilter(wb, s) ? ed.apply((book, sh) => showAllData(book, sh)) : clearFilters()), disabled: !af?.columns?.length && !hasAdvancedFilter(wb, s), title: "필터 조건 모두 지우기" },
            { label: "다시 적용", icon: <RefreshCw size={20} />, big: true, run: reapplyFilter, disabled: !af },
            { label: "고급", icon: <Filter size={15} />, run: () => setAdvDlg(true), title: "복잡한 조건으로 필터 (조건 범위)" },
          ],
        },
        {
          name: "데이터 도구",
          items: [
            { label: "텍스트 나누기", icon: <Columns3 size={20} />, big: true, run: () => setSplitDialog(true) },
            { label: "빠른 채우기", icon: <Wand2 size={15} />, run: runFlashFill, title: "빠른 채우기 (Ctrl+E): 입력한 예의 패턴으로 나머지 칸 채우기" },
            { label: "중복된 항목 제거", icon: <CopyMinus size={15} />, run: () => setDupDialog(true) },
            { label: "통합", icon: <Combine size={15} />, run: () => setConsDlg(true), title: "여러 범위의 데이터를 하나로 합쳐 계산" },
            {
              label: "데이터 유효성 검사",
              icon: <ShieldCheck size={20} />,
              big: true,
              run: () => setValidDialog(true),
              menu: [
                { label: "데이터 유효성 검사…", run: () => setValidDialog(true) },
                { label: "잘못된 데이터 표시", run: () => toggleCircles(true) },
                { label: "유효성 표시 지우기", run: () => toggleCircles(false) },
                { label: "유효성 지우기 (고른 칸)", run: () => ed.apply((book, sh) => setValidation(book, sh, clipRange(range, sheet), null)) },
              ],
            },
          ],
        },
        {
          name: "예측",
          items: [
            {
              label: "가상 분석",
              icon: <FlaskConical size={20} />,
              big: true,
              run: () => undefined,
              menu: [
                { label: "시나리오 관리자…", run: () => setScenDlg(true) },
                { label: "목표값 찾기…", run: () => setGoalDlg(true) },
                { label: "데이터 표…", run: () => setDtDlg(true) },
              ],
            },
            { label: "예측 시트", icon: <TrendingUp size={20} />, big: true, run: openForecast, title: "타임라인 · 값 두 열을 고르고 예측 시트 만들기" },
          ],
        },
        {
          name: "윤곽선",
          items: [
            {
              label: "그룹",
              icon: <ListIndentIncrease size={20} />,
              big: true,
              title: "그룹 (Shift+Alt+→)",
              run: () => outlineGroup(1),
              menu: [
                { label: "행 그룹", run: () => ed.apply((book, sh) => groupRows(book, sh, range.r1, Math.min(range.r2, range.r1 + 100000), 1)) },
                { label: "열 그룹", run: () => ed.apply((book, sh) => groupCols(book, sh, range.c1, Math.min(range.c2, range.c1 + 16383), 1)) },
              ],
            },
            {
              label: "그룹 해제",
              icon: <ListIndentDecrease size={20} />,
              big: true,
              title: "그룹 해제 (Shift+Alt+←)",
              run: () => outlineGroup(-1),
              menu: [
                { label: "행 그룹 해제", run: () => ed.apply((book, sh) => groupRows(book, sh, range.r1, Math.min(range.r2, range.r1 + 100000), -1)) },
                { label: "열 그룹 해제", run: () => ed.apply((book, sh) => groupCols(book, sh, range.c1, Math.min(range.c2, range.c1 + 16383), -1)) },
              ],
            },
            { label: "부분합", icon: <Sigma size={20} />, big: true, run: () => setSubtotalDlg(true), title: "그룹마다 부분합 행 넣기" },
            { label: "하위 수준 숨기기", icon: <Minus size={15} />, run: () => outlineCollapse(true) },
            { label: "하위 수준 표시", icon: <Plus size={15} />, run: () => outlineCollapse(false) },
            {
              label: "열 수준",
              icon: <Columns2 size={15} />,
              disabled: !maxColLevel(sheet),
              menu: Array.from({ length: maxColLevel(sheet) + 1 }, (_, i) => ({ label: `열 수준 ${i + 1}까지 보기`, run: () => ed.apply((book, sh) => showColLevel(book, sh, i + 1)) })),
            },
          ],
        },
      ],
    },
    {
      name: "검토",
      groups: [
        {
          name: "메모",
          items: [
            { label: "새 메모", icon: <MessageSquarePlus size={20} />, big: true, run: () => setCommentsOpen(true), title: "스레드 메모 (답글을 달 수 있는 메모) (Ctrl+Alt+M)" },
            { label: "삭제", icon: <MessageSquareX size={20} />, big: true, disabled: !threadAt(sheet, sel.focus.r, sel.focus.c), run: () => { const t = threadAt(sheet, sel.focus.r, sel.focus.c); if (t) ed.apply((book, sh) => deleteThread(book, sh, t.id)); } },
            { label: "이전 메모", icon: <ChevronLeft size={15} />, disabled: !sheet.threads?.length, run: () => jumpThread(-1) },
            { label: "다음 메모", icon: <ChevronRight size={15} />, disabled: !sheet.threads?.length, run: () => jumpThread(1) },
            { label: "메모 표시", icon: <MessagesSquare size={20} />, big: true, on: commentsOpen, run: () => setCommentsOpen((v) => !v) },
          ],
        },
        {
          name: "노트",
          items: [
            { label: focusNote ? "노트 편집" : "새 노트", icon: <StickyNote size={20} />, big: true, run: () => setNoteDialog({ r: sel.focus.r, c: sel.focus.c }), title: "노트 (Shift+F2)" },
            { label: "노트 삭제", icon: <MessageSquareX size={15} />, run: deleteNote, disabled: !focusNote },
            { label: "이전 노트", icon: <ChevronLeft size={15} />, run: () => jumpNote(-1), disabled: !sheet.notes?.length },
            { label: "다음 노트", icon: <ChevronRight size={15} />, run: () => jumpNote(1), disabled: !sheet.notes?.length },
            { label: "모든 노트 표시", icon: <MessagesSquare size={15} />, run: () => setShowNotes((v) => !v), on: showNotes },
            { label: "메모로 변환", icon: <MessageSquareText size={15} />, disabled: !sheet.notes?.length, run: () => window.confirm("이 시트의 모든 노트를 스레드 메모로 바꿀까요?") && ed.apply((book, sh) => notesToThreads(book, sh)), title: "노트를 스레드 메모로" },
            { label: "노트 지우기", icon: <Eraser size={15} />, disabled: !sheet.notes?.length, run: () => {
              if (window.confirm("이 시트의 노트를 모두 지울까요?")) ed.apply((book, sh) => {
                const sheets = [...book.sheets];
                sheets[sh] = { ...sheets[sh], notes: [], notesEdited: true, dirty: true };
                return { ...book, sheets };
              });
            } },
          ],
        },
        {
          name: "보호",
          items: [
            sheet.protection
              ? { label: "시트 보호 해제", icon: <ShieldCheck size={20} />, big: true, on: true, run: unprotect }
              : { label: "시트 보호", icon: <ShieldCheck size={20} />, big: true, run: () => setProtectDialog("protect") },
            wb.bookProtection?.structure
              ? { label: "통합 문서 보호 해제", icon: <BookLock size={20} />, big: true, on: true, run: () => (wb.bookProtection?.password || wb.bookProtection?.hash ? setBookProtDlg("unprotect") : ed.apply((book) => ({ ...book, bookProtection: undefined, bookProtectionEdited: true }))) }
              : { label: "통합 문서 보호", icon: <BookLock size={20} />, big: true, run: () => setBookProtDlg("protect"), title: "시트 추가 · 삭제 · 이름 바꾸기 · 숨기기를 막기" },
            { label: "범위 편집 허용", icon: <SquareDashedMousePointer size={20} />, big: true, run: () => setRangesDlg(true), disabled: !!sheet.protection, title: sheet.protection ? "시트 보호를 해제한 뒤 바꿀 수 있습니다" : "보호된 시트에서도 고칠 수 있는 범위" },
            { label: "셀 잠금", icon: <span className="ribbon__text">{focusStyle?.unlocked ? "☐" : "☑"}</span>, big: true, run: () => style((st) => ({ ...st, unlocked: st.unlocked ? undefined : true })), title: "시트를 보호하면 잠긴 셀은 고칠 수 없습니다", disabled: !!sheet.protection },
          ],
        },
        {
          name: "언어 교정 · 접근성",
          items: [
            { label: "맞춤법 검사", icon: <SpellCheck size={20} />, big: true, run: () => void runSpell(), title: "맞춤법 검사 (F7)" },
            { label: "통합 문서 통계", icon: <ChartNoAxesColumn size={20} />, big: true, run: () => setStatsDlg(true) },
            { label: "접근성 검사", icon: <Accessibility size={20} />, big: true, on: a11yOpen, run: () => setA11yOpen((v) => !v) },
          ],
        },
        { name: "찾기", items: [{ label: "찾기 · 바꾸기", icon: <Search size={20} />, big: true, run: () => setFind({ replace: true, query: find?.query ?? "", with: find?.with ?? "", matchCase: false, all: false, at: 0 }) }] },
      ],
    },
    {
      name: "보기",
      groups: [
        {
          name: "통합 문서 보기",
          items: [
            { label: "기본", icon: <Table2 size={20} />, big: true, on: !sheet.view, run: () => setSheetView(undefined) },
            { label: "페이지 나누기 미리 보기", icon: <SeparatorHorizontal size={20} />, big: true, on: sheet.view === "pageBreakPreview", run: () => setSheetView("pageBreakPreview") },
            { label: "페이지 레이아웃", icon: <FileText size={20} />, big: true, on: sheet.view === "pageLayout", run: () => setSheetView("pageLayout") },
            { label: "사용자 지정 보기", icon: <LayoutTemplate size={20} />, big: true, run: () => setViewsDlg(true), title: "화면 · 인쇄 설정 · 숨긴 행 열을 이름 붙여 저장하고 불러오기" },
          ],
        },
        {
          name: "표시",
          items: [
            { label: "눈금선", icon: <Grid2x2 size={15} />, run: toggleGrid, on: sheet.showGrid },
            { label: "수식 입력줄", icon: <FunctionSquare size={15} />, run: () => setFormulaBar((v) => !v), on: formulaBar },
            { label: "머리글", icon: <Columns2 size={15} />, run: () => ed.view((book, sh) => updateSheet(book, sh, (x) => ({ ...x, hideHeaders: !x.hideHeaders || undefined, dirty: true }))), on: !sheet.hideHeaders, title: "행 · 열 머리글" },
            { label: "수식 표시", icon: <Eye size={15} />, run: () => setShowFormulas((v) => !v), on: showFormulas },
            { label: "0 값 표시", icon: <span className="ribbon__text">0</span>, run: () => ed.view((book, sh) => updateSheet(book, sh, (x) => ({ ...x, hideZeros: !x.hideZeros || undefined, dirty: true }))), on: !sheet.hideZeros, title: "0인 칸에 0 보이기" },
          ],
        },
        {
          name: "확대/축소",
          items: [
            { label: "확대/축소", icon: <ZoomIn size={20} />, big: true, run: () => setZoomDlg(true) },
            { label: "100%", icon: <span className="ribbon__text">100</span>, big: true, run: () => setZoom(1) },
            { label: "선택 영역 확대/축소", icon: <Scan size={20} />, big: true, run: zoomToSelection, title: "고른 범위가 창에 꽉 차게" },
          ],
        },
        {
          name: "창",
          items: [
            {
              label: "틀 고정",
              icon: <PanelTopClose size={20} />,
              big: true,
              on: !!sheet.freeze,
              menu: [
                { label: sheet.freeze ? "틀 고정 취소" : "틀 고정 (고른 칸 위 · 왼쪽)", run: () => (ed.view((book, sh) => updateSheet(book, sh, (x) => ({ ...x, split: undefined }))), setFreeze(sheet.freeze ? undefined : sel.focus.r + sel.focus.c > 0 ? [sel.focus.r, sel.focus.c] : undefined)) },
                { label: "첫 행 고정", run: () => setFreeze([1, 0]) },
                { label: "첫 열 고정", icon: <PanelLeftClose size={14} />, run: () => setFreeze([0, 1]) },
              ],
            },
            { label: "나누기", icon: <Grid2x2Plus size={20} />, big: true, on: !!sheet.split, run: toggleSplit, title: "창을 나눠 떨어진 곳을 함께 보기 (고른 칸 위 · 왼쪽)" },
          ],
        },
        {
          name: "매크로",
          items: [
            { label: "매크로", icon: <ListVideo size={20} />, big: true, title: "매크로 보기 (Alt+F8)", run: () => setMacroDialog(true) },
          ],
        },
      ],
    },
    {
      name: "개발 도구",
      groups: [
        {
          name: "컨트롤",
          items: [
            { label: "삽입", icon: <SquarePlus size={20} />, big: true, menu: [{ label: "양식 컨트롤", disabled: true }, ...CONTROL_KINDS.map((k) => ({ label: k.label, run: () => insertControl(k.kind) }))] },
            { label: "디자인 모드", icon: <PencilRuler size={20} />, big: true, on: designMode, run: () => (setDesignMode((v) => !v), setSelControl(null)), title: "컨트롤을 고르고 옮기기 (끄면 누르면 동작)" },
            { label: "속성", icon: <SlidersHorizontal size={15} />, disabled: selControl === null, run: () => selControl !== null && setControlDlg(selControl), title: "컨트롤 서식" },
            { label: "코드 보기", icon: <FileCode size={15} />, disabled: selControl === null || !sheet.controls?.[selControl]?.macro, run: () => { const m = selControl !== null ? sheet.controls?.[selControl]?.macro : undefined; const mod = wb.macros?.find((x) => new RegExp(`\\bsub\\s+${m}\\b`, "i").test(x.code)); if (mod) setVbaView({ module: mod.name, proc: m }); } },
            { label: "컨트롤 삭제", icon: <Eraser size={15} />, disabled: selControl === null, run: () => { const k = selControl; if (k === null) return; setControls((list) => list.filter((_, i) => i !== k)); setSelControl(null); } },
          ],
        },
        {
          name: "코드",
          items: [
            { label: "Visual Basic", icon: <FileCode size={20} />, big: true, title: "VBA 편집기 (Alt+F11)", run: () => setVbaView({ module: "" }) },
            { label: "매크로", icon: <ListVideo size={20} />, big: true, title: "매크로 (Alt+F8)", run: () => setMacroDialog(true) },
            recording
              ? { label: "기록 중지", icon: <Square size={20} />, big: true, on: true, run: stopRecording }
              : { label: "매크로 기록", icon: <Circle size={20} />, big: true, run: startRecording, title: "셀 입력 · 선택 · 서식을 VBA 코드로 기록" },
            { label: "상대 참조로 기록", icon: <span className="ribbon__text">R</span>, on: recRelative, run: () => setRecRelative((v) => !v) },
            { label: "매크로 보안", icon: <ShieldCheck size={15} />, run: () => window.alert(macrosOn ? "이 통합 문서의 매크로를 사용하고 있어요. 다시 열면 보안 경고가 다시 나와요." : "매크로가 꺼져 있어요. 위쪽 보안 경고에서 [콘텐츠 사용]을 누르면 Workbook_Open 같은 이벤트 매크로도 실행돼요.") },
          ],
        },
      ],
    },
  ];
  if (focusPivot) {
    const p = focusPivot;
    ribbonTabs.push({
      name: "피벗 테이블 분석",
      contextual: true,
      groups: [
        { name: "피벗 테이블", items: [{ label: "필드 목록", icon: <ListChecks size={20} />, big: true, on: pivotPanel === p.name, run: () => setPivotPanel(pivotPanel === p.name ? null : p.name) }] },
        {
          name: "데이터",
          items: [
            { label: "새로 고침", icon: <RefreshCw size={20} />, big: true, run: () => refreshPivots(false), title: "새로 고침 (Alt+F5)", menu: [{ label: "새로 고침", run: () => refreshPivots(false) }, { label: "모두 새로 고침", run: () => refreshPivots(true) }] },
            { label: "데이터 원본 변경", icon: <Table2 size={20} />, big: true, run: () => {
              const text = window.prompt("원본 범위 (예: 시트!A1:E100)", p.source);
              if (text && parseRef(wb, text.includes("!") ? text : `${quoteSheet(sheet.name)}!${text}`)) ed.apply((book, sh) => updatePivot(book, sh, p.name, { source: text.includes("!") ? text : `${quoteSheet(sheet.name)}!${text}` }));
            } },
          ],
        },
        {
          name: "필터",
          items: [
            { label: "슬라이서 삽입", icon: <ListFilter size={20} />, big: true, run: () => setSlicerDlg(true) },
            { label: "시간 표시 막대 삽입", icon: <CalendarRange size={20} />, big: true, run: () => setTimelineDlg(true) },
            { label: "필터 모두 지우기", icon: <FilterX size={20} />, big: true, run: () => ed.apply((book, sh) => updatePivot(book, sh, p.name, { hidden: [], dateFilter: undefined, filters: p.filters.map((f) => ({ field: f.field })) })) },
          ],
        },
        { name: "동작", items: [{ label: "피벗 테이블 지우기", icon: <Eraser size={20} />, big: true, run: () => window.confirm(`"${p.name}"을(를) 지울까요?`) && deletePivot(p.name) }] },
      ],
    });
  }
  const focusSpark = sparklineMap(sheet.sparklines).get(`${sel.focus.r}:${sel.focus.c}`)?.group;
  if (focusSpark) {
    const g = focusSpark;
    const set = (patch: Parameters<typeof updateSparkGroup>[4]) => ed.apply((book, sh) => updateSparkGroup(book, sh, sel.focus.r, sel.focus.c, patch));
    ribbonTabs.push({
      name: "스파크라인",
      contextual: true,
      groups: [
        {
          name: "종류",
          items: [
            { label: "꺾은선형", icon: <ChartLine size={20} />, big: true, on: g.kind === "line", run: () => set({ kind: "line" }) },
            { label: "열", icon: <ChartColumn size={20} />, big: true, on: g.kind === "column", run: () => set({ kind: "column" }) },
            { label: "승패", icon: <span className="ribbon__text">±</span>, big: true, on: g.kind === "stacked", run: () => set({ kind: "stacked" }) },
          ],
        },
        {
          name: "표시",
          items: [
            { label: `${g.high ? "☑" : "☐"} 높은 점`, run: () => set({ high: !g.high || undefined }) },
            { label: `${g.low ? "☑" : "☐"} 낮은 점`, run: () => set({ low: !g.low || undefined }) },
            { label: `${g.negative ? "☑" : "☐"} 음수 점`, run: () => set({ negative: !g.negative || undefined }) },
            { label: `${g.first ? "☑" : "☐"} 첫 점`, run: () => set({ first: !g.first || undefined }) },
            { label: `${g.last ? "☑" : "☐"} 마지막 점`, run: () => set({ last: !g.last || undefined }) },
            { label: `${g.markers ? "☑" : "☐"} 표식`, run: () => set({ markers: !g.markers || undefined }), disabled: g.kind !== "line" },
          ],
        },
        {
          name: "스타일",
          items: [
            {
              node: (
                <span className="xr__row">
                  <label className="ribbon__color" title="스파크라인 색">
                    <span style={{ borderColor: g.color ?? "#376092" }}>선</span>
                    <input type="color" value={g.color ?? "#376092"} onChange={(e) => set({ color: e.target.value.toUpperCase() })} />
                  </label>
                  <label className="ribbon__color" title="표식 색">
                    <span style={{ borderColor: g.markerColor ?? "#D00000" }}>●</span>
                    <input type="color" value={g.markerColor ?? "#D00000"} onChange={(e) => set({ markerColor: e.target.value.toUpperCase() })} />
                  </label>
                </span>
              ),
            },
          ],
        },
        { name: "그룹", items: [{ label: "지우기", icon: <Eraser size={20} />, big: true, run: () => set(null), title: "스파크라인 그룹 지우기" }] },
      ],
    });
  }
  const selectedSlicer = selectedPicture?.slicer ? sheet.slicers?.find((x) => x.name === selectedPicture.slicer) : undefined;
  const selectedTimeline = selectedPicture?.timeline ? sheet.timelines?.find((x) => x.name === selectedPicture.timeline) : undefined;
  const selArt = selectedPicture?.smartart;
  const selModel = selectedPicture?.model3d;
  const selSvg = selectedPicture?.svg;
  if (selArt && selectedPic !== null) {
    const k = selectedPic;
    const setArt = (patch: Partial<typeof selArt>) => patchPicture(k, { smartart: { ...selArt, ...patch, shapes: [], edited: true } });
    ribbonTabs.push({
      name: "SmartArt 디자인",
      contextual: true,
      groups: [
        {
          name: "그래픽 만들기",
          items: [
            { label: "텍스트 창", icon: <TextCursorInput size={20} />, big: true, run: () => setTextPane(k) },
            { label: "도형 추가", icon: <Plus size={20} />, big: true, run: () => setArt({ nodes: [...selArt.nodes, { text: "", level: selArt.nodes[selArt.nodes.length - 1]?.level ?? 0 }] }) },
            { label: "도형 삭제", icon: <Minus size={20} />, big: true, disabled: selArt.nodes.length <= 1, run: () => setArt({ nodes: selArt.nodes.slice(0, -1) }) },
          ],
        },
        {
          name: "레이아웃",
          items: [{ label: layoutName(selArt), icon: <Network size={20} />, big: true, run: () => setSmartArtDlg({ index: k }), title: "레이아웃 변경" }],
        },
        {
          name: "SmartArt 스타일",
          items: [
            { label: "색 변경", icon: <Palette size={20} />, big: true, menu: SMARTART_COLORS.map((c) => ({ label: c.label, on: (selArt.colors ?? "").endsWith(c.id), run: () => setArt({ colors: `urn:microsoft.com/office/officeart/2005/8/colors/${c.id}` }) })) },
            { label: "스타일", icon: <Paintbrush size={20} />, big: true, menu: SMARTART_STYLES.map((st) => ({ label: st.label, on: (selArt.style ?? "simple1").endsWith(st.id), run: () => setArt({ style: `urn:microsoft.com/office/officeart/2005/8/quickstyle/${st.id}` }) })) },
          ],
        },
        { name: "원래대로", items: [{ label: "그래픽 원래대로", icon: <RotateCcw size={20} />, big: true, run: () => setArt({ colors: undefined, style: undefined }) }] },
      ],
    });
  } else if (selModel && selectedPic !== null) {
    const k = selectedPic;
    ribbonTabs.push({
      name: "3D 모델",
      contextual: true,
      groups: [
        { name: "3D 모델 보기", items: VIEW_PRESETS.map((v) => ({ label: v.label, icon: <Box size={15} />, run: () => rotateModel(k, v.rot) })) },
        { name: "조정", items: [{ label: "3D 모델 원래대로", icon: <RotateCcw size={20} />, big: true, run: () => rotateModel(k, [0, 0, 0]) }] },
      ],
    });
  } else if (selSvg && selectedPic !== null) {
    const k = selectedPic;
    const pic = selectedPicture!;
    const fillWith = async (color: string) => {
      const svg = recolorSvg(wb.images[selSvg], color);
      const text = decodeURIComponent(escape(atob(svg.slice(svg.indexOf(",") + 1))));
      const png = await svgToPng(text, pic.size?.[0] ?? 96, pic.size?.[1] ?? 96);
      const key = `icon:${Date.now()}`;
      patchPicture(k, { svg: `${key}.svg`, image: `${key}.png`, raw: undefined }, { [`${key}.svg`]: svg, [`${key}.png`]: png });
    };
    ribbonTabs.push({
      name: "그래픽 형식",
      contextual: true,
      groups: [{ name: "그래픽 스타일", items: [{ label: "그래픽 채우기", icon: <PaintBucket size={20} />, big: true, menu: SHAPE_COLORS.map((c) => ({ label: c.label, icon: <span className="xr__swatch" style={{ background: c.v }} />, run: () => void fillWith(c.v) })) }] }],
    });
  }
  if (selectedTimeline) {
    const tl = selectedTimeline;
    const setTl = (patch: Partial<typeof tl>) => ed.apply((book, sh) => updateSheet(book, sh, (x) => ({ ...x, timelines: x.timelines?.map((y) => (y.name === tl.name ? { ...y, ...patch } : y)), timelinesEdited: true, dirty: true })));
    ribbonTabs.push({
      name: "시간 표시 막대",
      contextual: true,
      groups: [
        {
          name: "시간 표시 막대",
          items: [
            { label: "캡션", icon: <TextCursorInput size={20} />, big: true, run: () => { const t = window.prompt("시간 표시 막대 캡션", tl.caption); if (t !== null) setTl({ caption: t }); } },
            { label: "필터 지우기", icon: <FilterX size={20} />, big: true, run: () => ed.apply((book) => pickTimeline(book, tl, null)) },
            { label: "시간 수준", icon: <CalendarRange size={20} />, big: true, menu: TIMELINE_LEVELS.map((l, i) => ({ label: l, on: tl.level === i, run: () => setTl({ level: i }) })) },
          ],
        },
        { name: "정렬", items: [{ label: "삭제", icon: <Eraser size={20} />, big: true, run: () => (ed.apply((book, sh) => removeTimeline(book, sh, tl.name)), setSelectedPic(null)) }] },
      ],
    });
  } else if (selectedSlicer) {
    const sl = selectedSlicer;
    const setSlicer = (patch: Partial<typeof sl>) => ed.apply((book, sh) => updateSheet(book, sh, (x) => ({ ...x, slicers: x.slicers?.map((y) => (y.name === sl.name ? { ...y, ...patch } : y)), slicersEdited: true, dirty: true })));
    ribbonTabs.push({
      name: "슬라이서",
      contextual: true,
      groups: [
        {
          name: "슬라이서",
          items: [
            { label: "캡션", icon: <TextCursorInput size={20} />, big: true, run: () => { const t = window.prompt("슬라이서 캡션", sl.caption); if (t !== null) setSlicer({ caption: t }); } },
            { label: "필터 지우기", icon: <FilterX size={20} />, big: true, run: () => ed.apply((book, sh) => pickSlicerItem(book, sh, sl, null, false)) },
          ],
        },
        { name: "슬라이서 스타일", items: [{ label: "스타일", icon: <Palette size={20} />, big: true, menu: SLICER_STYLES.map((st) => ({ label: st.replace("SlicerStyle", "").replace("Light", "밝게 ").replace("Dark", "어둡게 ").replace("Other", "기타 "), on: (sl.style ?? "SlicerStyleLight1") === st, icon: <span className="xr__swatch" style={{ background: slicerColors(st).on }} />, run: () => setSlicer({ style: st }) })) }] },
        { name: "단추", items: [{ label: "열", icon: <Columns3 size={20} />, big: true, menu: [1, 2, 3, 4].map((n) => ({ label: `${n}열`, on: (sl.columnCount ?? 1) === n, run: () => setSlicer({ columnCount: n }) })) }] },
        { name: "정렬", items: [{ label: "삭제", icon: <Eraser size={20} />, big: true, run: () => (ed.apply((book, sh) => removeSlicer(book, sh, sl.name)), setSelectedPic(null)) }] },
      ],
    });
  } else if (selectedShape && selectedPic !== null) {
    const sp = selectedShape;
    ribbonTabs.push({
      name: "도형 서식",
      contextual: true,
      groups: [
        {
          name: "도형 삽입",
          items: [
            { label: "도형 모양 변경", icon: <Shapes size={20} />, big: true, disabled: !!sp.connector, menu: SHAPE_GROUPS.filter((g) => g.name !== "선").flatMap((g) => [{ label: g.name, disabled: true }, ...g.items.map((it) => ({ label: it.label, on: sp.prst === it.prst, run: () => changeShape({ prst: it.prst }) }))]) },
            { label: "텍스트 편집", icon: <TextCursorInput size={20} />, big: true, disabled: !!sp.connector, run: () => setShapeEdit(selectedPic) },
          ],
        },
        {
          name: "도형 스타일",
          items: [
            { label: "도형 채우기", icon: <PaintBucket size={15} />, disabled: !!sp.connector, menu: [{ label: "채우기 없음", on: !sp.fill, run: () => changeShape({ fill: undefined }) }, ...SHAPE_COLORS.map((c) => ({ label: c.label, icon: <span className="xr__swatch" style={{ background: c.v }} />, on: sp.fill?.toUpperCase() === c.v, run: () => changeShape({ fill: c.v }) }))] },
            { label: "도형 윤곽선", icon: <PenLine size={15} />, menu: [{ label: "윤곽선 없음", on: !sp.line, run: () => changeShape({ line: undefined }) }, ...SHAPE_COLORS.map((c) => ({ label: c.label, icon: <span className="xr__swatch" style={{ background: c.v }} />, on: sp.line?.toUpperCase() === c.v, run: () => changeShape({ line: c.v }) })), "-" as const, ...[0.25, 0.5, 0.75, 1, 1.5, 2.25, 3, 4.5, 6].map((w) => ({ label: `두께 ${w}pt`, on: (sp.lineWidth ?? 0.75) === w, run: () => changeShape({ lineWidth: w, line: sp.line ?? "#000000" }) })), "-" as const, ...[["실선", undefined], ["둥근 점선", "sysDot"], ["사각 점선", "sysDash"], ["파선", "dash"], ["긴 파선", "lgDash"], ["파선-점선", "dashDot"]].map(([l, d]) => ({ label: `대시: ${l}`, on: sp.dash === d, run: () => changeShape({ dash: d }) }))] },
            ...(sp.connector
              ? [{ label: "화살표", icon: <MoveRight size={15} />, menu: [["없음", undefined, undefined], ["끝에 화살표", undefined, "triangle"], ["시작에 화살표", "triangle", undefined], ["양쪽 화살표", "triangle", "triangle"], ["끝에 원", undefined, "oval"]].map(([l, h, t]) => ({ label: l as string, on: sp.head === h && sp.tail === t, run: () => changeShape({ head: h, tail: t }) })) }]
              : []),
          ],
        },
        ...(sp.connector
          ? []
          : [
              {
                name: "텍스트",
                items: [
                  { label: "글꼴 크기", icon: <span className="ribbon__text">{sp.fontSize ?? 11}</span>, menu: [8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 36, 48].map((n) => ({ label: `${n}pt`, on: (sp.fontSize ?? 11) === n, run: () => changeShape({ fontSize: n }) })) },
                  { label: "굵게", icon: <Bold size={15} />, on: !!sp.bold, run: () => changeShape({ bold: !sp.bold || undefined }) },
                  { label: "기울임꼴", icon: <Italic size={15} />, on: !!sp.italic, run: () => changeShape({ italic: !sp.italic || undefined }) },
                  { label: "밑줄", icon: <Underline size={15} />, on: !!sp.underline, run: () => changeShape({ underline: !sp.underline || undefined }) },
                  { label: "텍스트 채우기", icon: <Baseline size={15} />, menu: SHAPE_COLORS.map((c) => ({ label: c.label, icon: <span className="xr__swatch" style={{ background: c.v }} />, on: sp.color?.toUpperCase() === c.v, run: () => changeShape({ color: c.v }) })) },
                  { label: "가로 맞춤", icon: <AlignCenter size={15} />, menu: [["왼쪽", "l"], ["가운데", "ctr"], ["오른쪽", "r"]].map(([l, a]) => ({ label: l, on: (sp.align ?? (sp.textBox ? "l" : "ctr")) === a, run: () => changeShape({ align: a }) })) },
                  { label: "세로 맞춤", icon: <AlignVerticalJustifyCenter size={15} />, menu: [["위쪽", "t"], ["가운데", "ctr"], ["아래쪽", "b"]].map(([l, a]) => ({ label: l, on: (sp.anchor ?? (sp.textBox ? "t" : "ctr")) === a, run: () => changeShape({ anchor: a }) })) },
                ],
              },
            ]),
        {
          name: "정렬",
          items: [
            { label: "앞으로 가져오기", icon: <BringToFront size={15} />, run: () => orderPicture("forward"), menu: [{ label: "앞으로 가져오기", run: () => orderPicture("forward") }, { label: "맨 앞으로 가져오기", run: () => orderPicture("front") }] },
            { label: "뒤로 보내기", icon: <SendToBack size={15} />, run: () => orderPicture("backward"), menu: [{ label: "뒤로 보내기", run: () => orderPicture("backward") }, { label: "맨 뒤로 보내기", run: () => orderPicture("back") }] },
            {
              label: "회전",
              icon: <RotateCw size={15} />,
              menu: [
                { label: "오른쪽으로 90도 회전", run: () => changeShape({ rot: (((sp.rot ?? 0) + 90) % 360) || undefined }) },
                { label: "왼쪽으로 90도 회전", run: () => changeShape({ rot: (((sp.rot ?? 0) + 270) % 360) || undefined }) },
                { label: "상하 대칭", run: () => changeShape({ flipV: !sp.flipV || undefined }) },
                { label: "좌우 대칭", run: () => changeShape({ flipH: !sp.flipH || undefined }) },
              ],
            },
          ],
        },
        { name: "크기", items: [{ label: "크기 및 속성", icon: <Scaling size={20} />, big: true, run: () => setPicPropsDlg(true) }] },
      ],
    });
  } else if (selectedPicture && !selectedPicture.chart && !selectedPicture.opaque && !selectedPicture.slicer) {
    ribbonTabs.push({
      name: "그림 서식",
      contextual: true,
      groups: [
        {
          name: "정렬",
          items: [
            { label: "앞으로 가져오기", icon: <BringToFront size={15} />, run: () => orderPicture("forward"), menu: [{ label: "앞으로 가져오기", run: () => orderPicture("forward") }, { label: "맨 앞으로 가져오기", run: () => orderPicture("front") }] },
            { label: "뒤로 보내기", icon: <SendToBack size={15} />, run: () => orderPicture("backward"), menu: [{ label: "뒤로 보내기", run: () => orderPicture("backward") }, { label: "맨 뒤로 보내기", run: () => orderPicture("back") }] },
          ],
        },
        { name: "접근성", items: [{ label: "대체 텍스트", icon: <MessageSquareText size={20} />, big: true, run: () => setPicPropsDlg(true) }] },
        { name: "크기", items: [{ label: "크기 및 속성", icon: <Scaling size={20} />, big: true, run: () => setPicPropsDlg(true) }] },
      ],
    });
  }
  if (selectedChart) {
    const c = selectedChart;
    ribbonTabs.push({
      name: "차트 디자인",
      contextual: true,
      groups: [
        {
          name: "종류",
          items: [{ label: "차트 종류 변경", icon: <ChartColumn size={20} />, big: true, menu: CHART_KINDS.map((k) => ({ label: k.label, on: c.kind === k.kind && (c.grouping ?? undefined) === k.grouping, run: () => changeChart({ kind: k.kind, grouping: k.grouping, series: k.kind === "pie" || k.kind === "doughnut" ? c.series.slice(0, 1) : c.series }) })) }],
        },
        {
          name: "데이터",
          items: [
            { label: "행/열 전환", icon: <ArrowLeftRight size={20} />, big: true, run: switchRowCol, disabled: c.kind === "pie" || c.kind === "doughnut" },
            { label: "데이터 선택", icon: <Table2 size={20} />, big: true, run: () => {
              const area = chartRange(wb, c);
              const text = window.prompt("차트 데이터 범위 (예: A1:F13)", area ? rangeName(area.range) : "");
              const rg = text ? parseRangeName(text.replace(/\$/g, "").replace(/^.*!/, "")) : null;
              if (!rg) return;
              const next = buildChart(wb, s, rg, c.kind, c.grouping);
              changeChart({ series: next.series });
            } },
          ],
        },
        {
          name: "차트 요소",
          items: [
            {
              node: (
                <span className="xr__row">
                  <TypeIcon size={14} />
                  <input
                    className="xr__name-input"
                    aria-label="차트 제목"
                    placeholder="차트 제목"
                    value={chartTitle ?? c.title ?? ""}
                    onFocus={() => setChartTitle(c.title ?? "")}
                    onChange={(e) => setChartTitle(e.target.value)}
                    onBlur={() => {
                      if (chartTitle !== null && chartTitle !== (c.title ?? "")) changeChart({ title: chartTitle.trim() || undefined });
                      setChartTitle(null);
                    }}
                    onKeyDown={(e) => {
                      e.stopPropagation();
                      if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                    }}
                  />
                </span>
              ),
            },
            {
              label: "범례",
              icon: <Tag size={15} />,
              menu: [
                { label: "없음", on: !c.legend, run: () => changeChart({ legend: undefined }) },
                { label: "오른쪽", on: c.legend === "r", run: () => changeChart({ legend: "r" }) },
                { label: "아래쪽", on: c.legend === "b", run: () => changeChart({ legend: "b" }) },
                { label: "위쪽", on: c.legend === "t", run: () => changeChart({ legend: "t" }) },
                { label: "왼쪽", on: c.legend === "l", run: () => changeChart({ legend: "l" }) },
              ],
            },
            { label: `${c.dataLabels ? "☑" : "☐"} 데이터 레이블`, run: () => changeChart({ dataLabels: !c.dataLabels }) },
          ],
        },
        {
          name: "차트 스타일",
          items: [
            {
              label: "색 변경",
              icon: <Palette size={20} />,
              big: true,
              menu: [
                { label: "기본 색", run: () => changeChart({ series: c.series.map((x) => ({ ...x, color: undefined })) }) },
                ...[0, 1, 3, 5].map((k) => ({ label: `단색 ${k + 1}`, run: () => changeChart({ series: c.series.map((x, i) => ({ ...x, color: shade(PALETTE[k], i / Math.max(1, c.series.length)) })) }) })),
                { label: "회색조", run: () => changeChart({ series: c.series.map((x, i) => ({ ...x, color: shade("#404040", i / Math.max(1, c.series.length)) })) }) },
              ],
            },
          ],
        },
      ],
    });
  }
  if (focusTable) {
    const t = focusTable;
    ribbonTabs.push({
      name: "표 디자인",
      contextual: true,
      groups: [
        {
          name: "속성",
          items: [
            {
              node: (
                <span className="xr__row">
                  표 이름:
                  <input
                    className="xr__name-input"
                    aria-label="표 이름"
                    value={tableName ?? t.name}
                    onFocus={() => setTableName(t.name)}
                    onChange={(e) => setTableName(e.target.value)}
                    onBlur={finishTableName}
                    onKeyDown={(e) => {
                      e.stopPropagation();
                      if (e.key === "Enter") {
                        finishTableName();
                        refocus();
                      }
                      if (e.key === "Escape") {
                        setTableName(null);
                        refocus();
                      }
                    }}
                  />
                </span>
              ),
            },
            { label: "표 크기 조정", icon: <Scaling size={20} />, big: true, run: () => setTableDialog({ style: t.style ?? "TableStyleMedium2", resize: rangeName(t.range) }) },
          ],
        },
        {
          name: "도구",
          items: [
            { label: "범위로 변환", icon: <Table2 size={20} />, big: true, run: () => {
              if (window.confirm("표를 보통 범위로 바꿀까요? 표를 가리키던 수식은 셀 주소로 바뀝니다.")) ed.apply((book, sh) => tableToRange(book, sh, t.name));
            } },
            { label: "중복된 항목 제거", icon: <CopyMinus size={20} />, big: true, run: () => {
              ed.setSel({ anchor: { r: t.range.r1, c: t.range.c1 }, focus: { r: t.range.r2, c: t.range.c2 } });
              setDupDialog(true);
            } },
          ],
        },
        {
          name: "표 스타일 옵션",
          items: [
            { label: `${t.header ? "☑" : "☐"} 머리글 행`, run: () => ed.apply((book, sh) => toggleHeader(book, sh, t.name)), on: t.header },
            { label: `${t.totals ? "☑" : "☐"} 요약 행`, run: () => ed.apply((book, sh) => toggleTotals(book, sh, t.name)), on: !!t.totals },
            { label: `${t.bandedRows ? "☑" : "☐"} 줄무늬 행`, run: () => tableOpt({ bandedRows: !t.bandedRows }), on: !!t.bandedRows },
            { label: `${t.firstCol ? "☑" : "☐"} 첫째 열`, run: () => tableOpt({ firstCol: !t.firstCol }), on: !!t.firstCol },
            { label: `${t.lastCol ? "☑" : "☐"} 마지막 열`, run: () => tableOpt({ lastCol: !t.lastCol }), on: !!t.lastCol },
            { label: `${t.bandedCols ? "☑" : "☐"} 줄무늬 열`, run: () => tableOpt({ bandedCols: !t.bandedCols }), on: !!t.bandedCols },
            { label: `${t.filter ? "☑" : "☐"} 필터 단추`, run: () => tableOpt({ filter: !t.filter }), on: !!t.filter, disabled: !t.header },
          ],
        },
        {
          name: "표 스타일",
          items: [{ label: "표 스타일", icon: <Paintbrush size={20} />, big: true, menu: TABLE_STYLES.map((st) => ({ label: tableStyleLabel(st), on: t.style === st, run: () => tableOpt({ style: st }) })) }],
        },
      ],
    });
  }

  return (
    <ViewerShell
      layout="fill"
      bar={<SheetRibbon tabs={ribbonTabs} quick={quickTools} right={ribbonRight} />}
    >
      <div className="sheet-view" data-link={currentLink?.url ?? ""}>
        {macroBar && (
          <div className="sheet-security" role="alert">
            <b>보안 경고</b>
            <span>매크로를 사용할 수 없도록 설정했습니다.</span>
            <button
              onClick={() => {
                setMacroBar(false);
                setMacrosOn(true);
                pendingEvents.current.push({ module: wb.macros?.find((m) => m.name.toLowerCase() === "thisworkbook")?.name ?? "ThisWorkbook", proc: "Workbook_Open" });
                setEventTick((t) => t + 1);
              }}
            >
              콘텐츠 사용
            </button>
            <button className="sheet-security__close" aria-label="닫기" onClick={() => setMacroBar(false)}>
              ×
            </button>
          </div>
        )}
        {formulaBar && (
        <div className="sheet-formula">
          <input
            className="sheet-formula__name"
            aria-label="이름 상자"
            value={shownName}
            onFocus={(e) => {
              setNameBox(shownName);
              requestAnimationFrame(() => e.target.select());
            }}
            onChange={(e) => setNameBox(e.target.value)}
            onBlur={() => setNameBox(null)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                const rg = parseRangeName(nameBox ?? "");
                if (rg) {
                  ed.setSel({ anchor: { r: rg.r1, c: rg.c1 }, focus: { r: rg.r2, c: rg.c2 } });
                  reveal({ r: rg.r1, c: rg.c1 });
                } else setNotice("주소를 알 수 없어요 (예: B3, A1:C5)");
                setNameBox(null);
                refocus();
              } else if (e.key === "Escape") {
                setNameBox(null);
                refocus();
              }
            }}
          />
          <button className="sheet-formula__fx" title="함수 삽입 (Shift+F3)" aria-label="함수 삽입" onMouseDown={(e) => e.preventDefault()} onClick={() => setFnDialog({})}>
            fx
          </button>
          <input
            ref={barRef}
            className="sheet-formula__input"
            aria-label="수식 입력줄"
            value={barText}
            onFocus={() => {
              if (!editing) setEditing({ r: sel.focus.r, c: sel.focus.c, text: barText, mode: "edit", bar: true });
              else setEditing({ ...editing, bar: true, mode: "edit" });
            }}
            onChange={(e) => {
              trackCaret(e);
              setEditing({ ...(editing ?? { r: sel.focus.r, c: sel.focus.c, mode: "edit" }), text: e.target.value, bar: true, pickFrom: undefined, pick: null });
            }}
            onSelect={trackCaret}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (suggestKey(e) || absoluteKey(e)) return;
              if (e.key === "F3" && e.shiftKey) {
                e.preventDefault();
                setFnDialog({});
              } else if (e.key === "Enter" && !e.altKey) {
                e.preventDefault();
                commit(enterStep(e.shiftKey));
              } else if (e.key === "Escape") {
                e.preventDefault();
                cancel();
              } else if (e.key === "Tab") {
                e.preventDefault();
                commit({ dr: 0, dc: 1 });
              }
            }}
          />
        </div>
        )}
        {sheet.kind ? (
          <KindSheet wb={wb} sheet={sheet} />
        ) : sheet.view === "pageLayout" ? (
          <PageLayoutView wb={wb} sheet={sheet} sheetIndex={s} file={doc.name} path={doc.path} />
        ) : (
          <div className="sheet-panes">
            {splitPx && splitPx.y > 0 && (
              <div className="sheet-panes__row" style={{ height: splitPx.y }}>
                {splitPx.x > 0 && renderPane("tl", { width: splitPx.x })}
                {splitPx.x > 0 && <div className="sheet-split-bar sheet-split-bar--v" onMouseDown={(e) => dragSplit(e, "x")} />}
                {renderPane("tr", { flex: 1 })}
              </div>
            )}
            {splitPx && splitPx.y > 0 && <div className="sheet-split-bar sheet-split-bar--h" onMouseDown={(e) => dragSplit(e, "y")} />}
            <div className="sheet-panes__row" style={{ flex: 1 }}>
              {splitPx && splitPx.x > 0 && renderPane("bl", { width: splitPx.x })}
              {splitPx && splitPx.x > 0 && <div className="sheet-split-bar sheet-split-bar--v" onMouseDown={(e) => dragSplit(e, "x")} />}
              <div className={`sheet-grid${painter ? " is-painting" : ""}`} onPaste={onPasteEvent}>
                <SheetGrid
                  wb={wb}
                  sheet={sheet}
                  sheetIndex={s}
                  sel={sel}
                  geo={geo}
                  zoom={zoom}
                  pickRange={editing?.pick ?? null}
                  cond={cond}
                  showFormulas={showFormulas}
                  showNotes={showNotes}
                  errorCheck={errorCheckOn}
                  arrows={arrowsHere}
                  circles={circles?.sheet === s ? circles.cells : undefined}
                  onOutline={(summary, k) => {
                    if (editing) commit();
                    // 그룹 안 첫 칸: 요약 행 바로 위 (요약을 위에 두었으면 바로 아래)
                    const inner = sheet.summaryAbove ? summary + 1 : summary - 1;
                    const hidden = (geo.rows[inner + 1] - geo.rows[inner]) <= 0;
                    ed.apply((book, sh) => collapseRows(book, sh, inner, !hidden, k));
                    refocus();
                  }}
                  onOutlineLevel={(n) => {
                    if (editing) commit();
                    ed.apply((book, sh) => showRowLevel(book, sh, n));
                    refocus();
                  }}
                  selectedPic={selectedPic}
                  onPicSelect={(i) => {
                    if (editing) commit();
                    setSelectedPic(i);
                    refocus();
                  }}
                  onPicChange={(i, pic) => changePictures((sh) => ({ pictures: sh.pictures?.map((p, k) => (k === i ? pic : p)) }))}
                  onMoveCells={(src, dest, copy) => {
                    if (editing) commit();
                    const target = { r1: dest.r, c1: dest.c, r2: dest.r + src.r2 - src.r1, c2: dest.c + src.c2 - src.c1 };
                    ed.apply((book, sh) => (copy ? paste(book, sh, dest, copyRange(book, sh, src)) : moveCells(book, sh, src, dest)), { anchor: { r: target.r1, c: target.c1 }, focus: { r: target.r2, c: target.c2 } });
                    refocus();
                  }}
                  onFillAuto={() => {
                    const target = autoFillTarget(sheet, range);
                    if (!target) return;
                    if (editing) commit();
                    ed.apply((book, sh) => autoFill(book, sh, range, target), { anchor: { r: target.r1, c: target.c1 }, focus: { r: target.r2, c: target.c2 } });
                    refocus();
                  }}
                  onFill={(src, target) => {
                    if (editing) commit();
                    ed.apply((book, sh) => autoFill(book, sh, src, target), { anchor: { r: target.r1, c: target.c1 }, focus: { r: target.r2, c: target.c2 } });
                    refocus();
                  }}
                  onContextMenu={onGridMenu}
                  onSelect={onSelect}
                  onDoubleClick={(p) => startEdit(mergeTopLeft(sheet, p), null, "edit")}
                  onResizeCol={onResizeCol}
                  onResizeRow={onResizeRow}
                  onAutoFitCol={onAutoFitCol}
                  onScroll={(sc) => (splitPx ? syncPanes("main", sc) : setView(sc))}
                  scrollRef={scrollRef}
                  pages={pageLayoutInfo}
                  onSlicerPick={(name, value, multi) => {
                    const sl = sheet.slicers?.find((x) => x.name === name);
                    if (sl) ed.apply((book, sh) => pickSlicerItem(book, sh, sl, value, multi));
                  }}
                  onTimelinePick={(name, range) => {
                    const tl = sheet.timelines?.find((x) => x.name === name);
                    if (tl) ed.apply((book) => pickTimeline(book, tl, range));
                  }}
                  onTimelineLevel={(name, level) => ed.apply((book, sh) => setTimelineLevel(book, sh, name, level))}
                  onObjectEdit={editObject}
                  controls={{ design: designMode, selected: selControl, onAct: actControl, onMacro: controlMacro, onSelect: (k) => (setSelControl(k), setSelectedPic(null)), onMove: moveControl }}
                  onModelRotate={(i, rot, done) => done && rotateModel(i, rot)}
                  extraSel={extraSel}
                  onSelectAdd={() => {
                    addingSel.current = true;
                    setExtraSel((xs) => [...xs, range]);
                  }}
                  shapeEdit={shapeEdit}
                  onShapeEdit={(i) => (setSelectedPic(i), setShapeEdit(i))}
                  onShapeText={setShapeText}
                />
                {find && (
                  <div className="sheet-find" onKeyDown={(e) => e.stopPropagation()}>
                    <div className="sheet-find__row">
                      <input
                        className="sheet-find__query"
                        autoFocus
                        placeholder="찾을 내용"
                        value={find.query}
                        onChange={(e) => setFind({ ...find, query: e.target.value, at: 0 })}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") goHit(find.at + (e.shiftKey ? -1 : hits.length && wb.sheets[hits[find.at]?.sheet] && sel.focus.r === hits[find.at]?.r && sel.focus.c === hits[find.at]?.c ? 1 : 0));
                          if (e.key === "Escape") {
                            setFind(null);
                            refocus();
                          }
                        }}
                      />
                      <span className="sheet-find__count">{find.query ? `${hits.length ? find.at + 1 : 0}/${hits.length}` : ""}</span>
                      <button title="이전" onClick={() => goHit(find.at - 1)} disabled={!hits.length}>
                        ↑
                      </button>
                      <button title="다음" onClick={() => goHit(find.at + 1)} disabled={!hits.length}>
                        ↓
                      </button>
                      <button title="바꾸기 칸 보이기" className={find.replace ? "is-on" : ""} onClick={() => setFind({ ...find, replace: !find.replace })}>
                        바꾸기
                      </button>
                      <button
                        title="닫기"
                        onClick={() => {
                          setFind(null);
                          refocus();
                        }}
                      >
                        <X size={13} />
                      </button>
                    </div>
                    {find.replace && (
                      <div className="sheet-find__row">
                        <input placeholder="바꿀 내용" value={find.with} onChange={(e) => setFind({ ...find, with: e.target.value })} />
                        <button
                          disabled={!hits.length}
                          onClick={() => {
                            const h = hits[find.at];
                            if (h) ed.apply((book) => replaceIn(book, [h], find.query, find.with, find.matchCase));
                          }}
                        >
                          바꾸기
                        </button>
                        <button
                          disabled={!hits.length}
                          onClick={() => {
                            const n = hits.length;
                            ed.apply((book) => replaceIn(book, hits, find.query, find.with, find.matchCase));
                            setNotice(`${n}개를 바꿨어요`);
                          }}
                        >
                          모두 바꾸기
                        </button>
                      </div>
                    )}
                    <div className="sheet-find__row sheet-find__opts">
                      <label>
                        <input type="checkbox" checked={find.matchCase} onChange={(e) => setFind({ ...find, matchCase: e.target.checked })} /> 대/소문자 구분
                      </label>
                      <label>
                        <input type="checkbox" checked={find.all} onChange={(e) => setFind({ ...find, all: e.target.checked })} /> 모든 시트
                      </label>
                    </div>
                  </div>
                )}
                {validation && options.length > 0 && (
                  <div className="sheet-list" style={{ left: (editBox.left as number) + (editBox.minWidth as number) + 1, top: editBox.top as number }}>
                    <button
                      className="sheet-list__toggle"
                      aria-label="목록에서 고르기"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => setListOpen((v) => !v)}
                    >
                      ▾
                    </button>
                    {listOpen && (
                      <div className="sheet-list__menu" role="listbox">
                        {options.map((o, i) => (
                          <button
                            key={i}
                            role="option"
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => {
                              setListOpen(false);
                              ed.apply((book, sh) => setInput(book, sh, sel.focus.r, sel.focus.c, o));
                              refocus();
                            }}
                          >
                            {o}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}
                {focusIssue &&
                  (() => {
                    const { rows, cols, headerW, fr, fc } = geo;
                    const { r, c } = sel.focus;
                    if (c >= cols.length - 1 || r >= rows.length - 1) return null;
                    const left = (headerW + cols[c] - (c >= fc ? view.left : 0)) * zoom - 20;
                    const top = (geo.headerH + rows[r] - (r >= fr ? view.top : 0)) * zoom;
                    if (left < 0 || top < geo.headerH * zoom) return null;
                    return (
                      <ErrorTag
                        key={`${s}:${r}:${c}`}
                        left={left}
                        top={top}
                        kind={focusIssue}
                        onFix={() => fixIssue(r, c, focusIssue)}
                        onIgnore={() => ignoreIssue(r, c, focusIssue)}
                        onEdit={() => startEdit({ r, c }, null, "edit")}
                        onTrace={() => tracePrec(true)}
                        onCheck={() => setErrorDialog(0)}
                      />
                    );
                  })()}
                {af &&
                  Array.from({ length: af.range.c2 - af.range.c1 + 1 }, (_, i) => af.range.c1 + i).map((c) => {
                    const { rows, cols, headerW, fr, fc } = geo;
                    if (c + 1 >= cols.length || af.range.r1 + 1 >= rows.length) return null;
                    const left = (headerW + cols[c + 1] - (c >= fc ? view.left : 0)) * zoom - 17;
                    const top = (geo.headerH + rows[af.range.r1 + 1] - (af.range.r1 >= fr ? view.top : 0)) * zoom - 17;
                    if (left < headerW * zoom || top < geo.headerH * zoom - 2) return null;
                    const on = af.columns?.some((x) => x.col === c - af.range.c1);
                    return (
                      <button
                        key={c}
                        className={`sheet-filter-btn${on ? " is-on" : ""}`}
                        style={{ left, top }}
                        title={on ? "필터 적용됨" : "필터"}
                        aria-label={`${cellName(0, c).replace(/\d+$/, "")}열 필터`}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={(e) => {
                          const rect = e.currentTarget.getBoundingClientRect();
                          openFilterMenu(c, Math.min(rect.left, window.innerWidth - 260), rect.bottom + 2);
                        }}
                      >
                        {on ? <Filter size={10} /> : "▾"}
                      </button>
                    );
                  })}
                {sheet.tables
                  ?.filter((t) => t.filter && t.header)
                  .flatMap((t) =>
                    Array.from({ length: t.range.c2 - t.range.c1 + 1 }, (_, i) => t.range.c1 + i).map((c) => {
                      const { rows, cols, headerW, fr, fc } = geo;
                      if (c + 1 >= cols.length || t.range.r1 + 1 >= rows.length) return null;
                      const left = (headerW + cols[c + 1] - (c >= fc ? view.left : 0)) * zoom - 17;
                      const top = (geo.headerH + rows[t.range.r1 + 1] - (t.range.r1 >= fr ? view.top : 0)) * zoom - 17;
                      if (left < headerW * zoom || top < geo.headerH * zoom - 2) return null;
                      const on = t.filterColumns?.some((x) => x.col === c - t.range.c1);
                      return (
                        <button
                          key={`${t.name}:${c}`}
                          className={`sheet-filter-btn${on ? " is-on" : ""}`}
                          style={{ left, top }}
                          title={on ? "필터 적용됨" : "필터"}
                          aria-label={`${t.name} ${t.columns[c - t.range.c1] ?? ""} 필터`}
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={(e) => {
                            if (editing) commit();
                            const rect = e.currentTarget.getBoundingClientRect();
                            setTableFilter({ table: t.name, col: c, left: Math.min(rect.left, window.innerWidth - 260), top: rect.bottom + 2 });
                          }}
                        >
                          {on ? <Filter size={10} /> : "▾"}
                        </button>
                      );
                    }),
                  )}
                {pickList && !editing && (
                  <div className="sheet-list" style={{ left: editBox.left as number, top: (editBox.top as number) + (editBox.minHeight as number) }}>
                    <div className="sheet-list__menu sheet-list__menu--open" role="listbox" aria-label="열 값 목록">
                      {pickList.map((o, i) => (
                        <button
                          key={i}
                          role="option"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => {
                            setPickList(null);
                            ed.apply((book, sh) => setInput(book, sh, sel.focus.r, sel.focus.c, o));
                            refocus();
                          }}
                        >
                          {o}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                {!editing && validationAt(sheet, sel.focus.r, sel.focus.c)?.prompt && (
                  <div className="sheet-prompt" style={{ left: editBox.left as number, top: (editBox.top as number) + (editBox.minHeight as number) + 4 }}>
                    {validationAt(sheet, sel.focus.r, sel.focus.c)?.promptTitle && <b>{validationAt(sheet, sel.focus.r, sel.focus.c)?.promptTitle}</b>}
                    <span>{validationAt(sheet, sel.focus.r, sel.focus.c)?.prompt}</span>
                  </div>
                )}
                {clip?.sheet === s && <ClipMarquee geo={geo} range={clip.clip.from} view={view} zoom={zoom} />}
                <textarea
                  ref={inputRef}
                  className={`sheet-editor${editing && !editing.bar ? " is-editing" : ""}`}
                  style={{ ...editBox, ...(editing && !editing.bar ? { ...fontCss(editStyle, wb.defaultFont.name), fontSize: `${(editStyle?.font.size ?? 11) * PT_TO_PX * zoom}px`, textAlign: (editStyle?.hAlign === "center" || editStyle?.hAlign === "right" ? editStyle.hAlign : "left") as CSSProperties["textAlign"] } : {}) }}
                  value={editing && !editing.bar ? editing.text : ""}
                  spellCheck={false}
                  aria-label="셀 입력"
                  onChange={(e) => {
                    trackCaret(e);
                    onInput(e);
                  }}
                  onSelect={trackCaret}
                  onCompositionStart={onCompositionStart}
                  onKeyDown={onKeyDown}
                  onCopy={(e) => {
                    if (editing) return;
                    e.preventDefault();
                    doCopy(false);
                  }}
                  onCut={(e) => {
                    if (editing) return;
                    e.preventDefault();
                    doCopy(true);
                  }}
                />
                {editing && (suggestions.length > 0 || hint) && (
                  <div className="sheet-suggest" style={editing.bar ? { left: 0, top: 0 } : { left: (editBox.left as number) ?? 0, top: ((editBox.top as number) ?? 0) + ((editBox.height as number) ?? 20) + 2 }}>
                    {suggestions.length > 0 ? (
                      <ul role="listbox" aria-label="함수 자동 완성">
                        {suggestions.map((f, i) => (
                          <li key={f.name} role="option" aria-selected={i === Math.min(suggestIndex, suggestions.length - 1)} className={i === Math.min(suggestIndex, suggestions.length - 1) ? "is-on" : ""} onMouseDown={(e) => {
                            e.preventDefault();
                            acceptSuggest(f.name);
                          }}>
                            <b>{f.name}</b>
                            <span>{f.desc}</span>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      hint && (
                        <div className="sheet-suggest__hint">
                          <b>{hint.name}</b>(
                          {hint.args.map((a, i) => (
                            <span key={i}>
                              {i > 0 && ", "}
                              <span className={i === Math.min(fctx!.inside!.arg, hint.args.length - 1) ? "is-on" : ""}>{a}</span>
                            </span>
                          ))}
                          )
                        </div>
                      )
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
        <div className="sheet-tabs" role="tablist">
          <button
            className="sheet-tabs__add"
            title="새 시트"
            aria-label="새 시트"
            onClick={() => {
              const at = s + 1;
              ed.apply((book) => addSheet(book, at));
              switchSheet(at);
            }}
          >
            <Plus size={14} />
          </button>
          {visibleSheets.map(({ x, k }) =>
            renaming?.k === k ? (
              <input
                key={k}
                className="sheet-tabs__rename"
                autoFocus
                value={renaming.text}
                onChange={(e) => setRenaming({ k, text: e.target.value })}
                onBlur={finishRename}
                onKeyDown={(e) => {
                  if (e.key === "Enter") finishRename();
                  if (e.key === "Escape") {
                    setRenaming(null);
                    refocus();
                  }
                }}
              />
            ) : (
              <button
                key={k}
                role="tab"
                aria-selected={k === s}
                className={`sheet-tabs__tab${k === s ? " is-active" : ""}`}
                style={x.tabColor ? { borderBottomColor: x.tabColor } : undefined}
                onClick={() => k !== s && switchSheet(k)}
                onDoubleClick={() => setRenaming({ k, text: x.name })}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setMenu({ k, x: e.clientX, y: e.clientY });
                }}
              >
                {x.name}
              </button>
            ),
          )}
        </div>
        {linkDialog && (
          <div className="sheet-menu-backdrop sheet-dialog-backdrop" onMouseDown={() => setLinkDialog(null)}>
            <div className="sheet-dialog" role="dialog" aria-label="하이퍼링크" onMouseDown={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
              <div className="sheet-dialog__title">하이퍼링크 ({rangeName(clipRange(range, sheet))})</div>
              <input
                autoFocus
                value={linkDialog.url}
                onChange={(e) => setLinkDialog({ url: e.target.value })}
                onFocus={(e) => e.target.select()}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    const v = linkDialog.url.trim();
                    const url = !v || v === "https://" ? null : /^(https?:|mailto:)/i.test(v) ? v : v.includes("@") && !v.includes("/") ? `mailto:${v}` : `https://${v}`;
                    ed.apply((book, sh) => setLink(book, sh, clipRange(range, sheet), url));
                    setLinkDialog(null);
                    refocus();
                  }
                  if (e.key === "Escape") {
                    setLinkDialog(null);
                    refocus();
                  }
                }}
              />
              <div className="sheet-dialog__buttons">
                {currentLink?.url && (
                  <button onClick={() => openUrl(currentLink.url!)}>열기</button>
                )}
                {currentLink && (
                  <button
                    onClick={() => {
                      ed.apply((book, sh) => setLink(book, sh, clipRange(range, sheet), null));
                      setLinkDialog(null);
                      refocus();
                    }}
                  >
                    링크 지우기
                  </button>
                )}
                <button
                  className="is-primary"
                  onClick={() => {
                    const v = linkDialog.url.trim();
                    const url = !v || v === "https://" ? null : /^(https?:|mailto:)/i.test(v) ? v : v.includes("@") && !v.includes("/") ? `mailto:${v}` : `https://${v}`;
                    ed.apply((book, sh) => setLink(book, sh, clipRange(range, sheet), url));
                    setLinkDialog(null);
                    refocus();
                  }}
                >
                  확인
                </button>
              </div>
            </div>
          </div>
        )}
        {printing && <PrintSheet wb={wb} sheets={printing.sheets} file={doc.name} path={doc.path} pdfPath={printing.pdf} onDone={(error) => (setPrinting(null), printing.pdf && setNotice(error ? `PDF로 저장하지 못했어요: ${error}` : "PDF로 저장했어요"))} />}
        {pivotDialog && (
          <PivotDialog
            source={(() => {
              const multi = range.r1 !== range.r2 || range.c1 !== range.c2;
              const rg = multi ? clipRange(range, sheet) : currentRegion(sheet, sel.focus.r, sel.focus.c);
              return `${quoteSheet(sheet.name)}!${rangeName(rg)}`;
            })()}
            sheetName={quoteSheet(sheet.name)}
            onClose={() => {
              setPivotDialog(false);
              refocus();
            }}
            onApply={createPivot}
          />
        )}
        {watchOpen && (
          <WatchWindow
            wb={wb}
            watches={watches}
            onAdd={addWatch}
            onRemove={(i) => setWatches(watches.filter((_, k) => k !== i))}
            onGo={(w) => {
              if (w.sheet !== s) ed.setSheet(w.sheet);
              ed.setSel({ anchor: { r: w.r, c: w.c }, focus: { r: w.r, c: w.c } });
              requestAnimationFrame(() => reveal({ r: w.r, c: w.c }));
            }}
            onClose={() => setWatchOpen(false)}
          />
        )}
        {queriesOpen && <QueriesPane wb={wb} onClose={() => setQueriesOpen(false)} onRefresh={(c) => void refreshConnection(c)} onRefreshAll={() => void refreshAll()} />}
        {panelPivot && (
          <PivotPanel
            wb={wb}
            pivot={panelPivot}
            onClose={() => setPivotPanel(null)}
            onChange={(patch) => ed.apply((book, sh) => updatePivot(book, sh, panelPivot.name, patch))}
          />
        )}
        {sparkDialog && (
          <SparklineDialog
            data={rangeName(clipRange(range, sheet))}
            place={(() => {
              const rg = clipRange(range, sheet);
              return rangeName({ r1: rg.r1, c1: rg.c2 + 1, r2: rg.r2, c2: rg.c2 + 1 });
            })()}
            onClose={() => {
              setSparkDialog(null);
              refocus();
            }}
            onApply={(dataText, placeText) => {
              const data = parseRef(wb, dataText.includes("!") ? dataText : `${quoteSheet(sheet.name)}!${dataText}`);
              const place = parseRangeName(placeText.replace(/\$/g, "").replace(/^.*!/, ""));
              if (!data || !place) {
                setNotice("범위를 A2:E5처럼 써 주세요");
                return;
              }
              const next = addSparklines(wb, s, data, place, sparkDialog);
              if (!next) {
                window.alert("위치 범위가 데이터 범위와 맞지 않습니다. 데이터의 행 수(또는 열 수)만큼 칸을 고르세요.");
                return;
              }
              setSparkDialog(null);
              ed.apply(() => next);
              refocus();
            }}
          />
        )}
        {protectDialog === "protect" && (
          <ProtectDialog
            options={PROTECT_OPTIONS}
            onClose={() => {
              setProtectDialog(null);
              refocus();
            }}
            onApply={(pw, allow) => {
              setProtectDialog(null);
              setProtection({ password: pw ? legacyHash(pw) : undefined, allow });
              setNotice("시트를 보호했어요. 잠기지 않은 셀만 고칠 수 있어요");
              refocus();
            }}
          />
        )}
        {protectDialog === "unprotect" && (
          <PasswordDialog
            title="시트 보호 해제"
            onClose={() => {
              setProtectDialog(null);
              refocus();
            }}
            onApply={async (pw) => {
              const p = sheet.protection;
              if (p && !(await checkPassword(p, pw))) {
                window.alert("입력한 암호가 올바르지 않습니다. CapsLock이 켜져 있는지 확인하고 대/소문자를 올바르게 입력하세요.");
                return;
              }
              setProtectDialog(null);
              setProtection(undefined);
              refocus();
            }}
          />
        )}
        {tableDialog && (
          <TableDialog
            initialRange={tableDialog.resize ?? rangeName(tableDefaultRange())}
            initialHeader={tableDialog.resize ? true : looksLikeHeader(wb, s, tableDefaultRange(), tableDefaultRange().c1)}
            styles={TABLE_STYLES}
            initialStyle={tableDialog.style}
            styleLabel={tableStyleLabel}
            onClose={() => {
              setTableDialog(null);
              refocus();
            }}
            onApply={(text, header, style) => {
              const rg = parseRangeName(text.replace(/\$/g, ""));
              if (!rg) {
                setNotice("범위를 A1:D10처럼 써 주세요");
                return;
              }
              const resize = tableDialog.resize && focusTable;
              if (!resize && wb.sheets[s].tables?.some((t) => !(t.range.r2 < rg.r1 || t.range.r1 > rg.r2 || t.range.c2 < rg.c1 || t.range.c1 > rg.c2))) {
                setNotice("이미 표가 있는 범위와 겹칩니다");
                return;
              }
              setTableDialog(null);
              if (resize) {
                if (rg.r1 !== focusTable.range.r1) {
                  setNotice("머리글 행은 그대로 두고 크기를 바꿔 주세요");
                  return;
                }
                ed.apply((book, sh) => updateTable(resizeTable(book, sh, focusTable.name, rg), sh, focusTable.name, { style }));
              } else ed.apply((book, sh) => createTable(book, sh, rg, header, style), { anchor: { r: rg.r1, c: rg.c1 }, focus: { r: rg.r1, c: rg.c1 } });
              refocus();
            }}
          />
        )}
        {tableFilter && (() => {
          const t = sheet.tables?.find((x) => x.name === tableFilter.table);
          if (!t) return null;
          const fc = t.filterColumns?.find((x) => x.col === tableFilter.col - t.range.c1);
          return (
            <FilterMenu
              left={tableFilter.left}
              top={tableFilter.top}
              choices={tableChoices(wb, s, t, tableFilter.col)}
              current={fc ? [...fc.values, ...(fc.blank ? [""] : [])] : null}
              onClose={() => {
                setTableFilter(null);
                refocus();
              }}
              onSort={(desc) => {
                const col = tableFilter.col;
                setTableFilter(null);
                const data = { ...t.range, r2: t.totals ? t.range.r2 - 1 : t.range.r2 };
                ed.apply((book, sh) => sortRange(book, sh, data, col, desc, t.header));
                refocus();
              }}
              onClear={() => {
                const col = tableFilter.col;
                setTableFilter(null);
                ed.apply((book, sh) => filterTable(book, sh, t.name, col, null));
                refocus();
              }}
              onApply={(values) => {
                const col = tableFilter.col;
                setTableFilter(null);
                ed.apply((book, sh) => filterTable(book, sh, t.name, col, values));
                refocus();
              }}
            />
          );
        })()}
        {shiftDialog && (
          <ShiftDialog
            insert={shiftDialog === "insert"}
            onClose={() => {
              setShiftDialog(null);
              refocus();
            }}
            onApply={(c: ShiftChoice) => {
              const insert = shiftDialog === "insert";
              setShiftDialog(null);
              if (c === "rows" || c === "cols") structure(c === "rows", insert);
              else {
                if (editing) commit();
                const rg = { ...range };
                ed.apply((book, sh) => (insert ? insertCells(book, sh, rg, c === "down") : deleteCells(book, sh, rg, c === "up")));
              }
              refocus();
            }}
          />
        )}
        {pasteDialog && (
          <PasteSpecialDialog
            onClose={() => {
              setPasteDialog(false);
              refocus();
            }}
            onApply={(o) => {
              setPasteDialog(false);
              runPasteSpecial(o);
            }}
          />
        )}
        {sortDialog && (
          <SortDialog
            columns={sortColumns().columns}
            header={looksLikeHeader(wb, s, sortColumns().rg, sortColumns().rg.c1)}
            onClose={() => {
              setSortDialog(false);
              refocus();
            }}
            onApply={(levels, header) => {
              setSortDialog(false);
              const rg = sortColumns().rg;
              ed.apply((book, sh) => sortLevels(book, sh, rg, levels, header));
              refocus();
            }}
          />
        )}
        {splitDialog && (
          <TextColumnsDialog
            samples={Array.from({ length: Math.min(6, clipRange(range, sheet).r2 - range.r1 + 1) }, (_, i) => shownText(wb, sheet, range.r1 + i, range.c1))}
            onClose={() => {
              setSplitDialog(false);
              refocus();
            }}
            onApply={(o) => {
              setSplitDialog(false);
              ed.apply((book, sh) => textToColumns(book, sh, clipRange(range, sheet), o));
              refocus();
            }}
          />
        )}
        {sizeDialog && (
          <SizeDialog
            title={sizeDialog === "row" ? "행 높이" : "열 너비"}
            label={sizeDialog === "row" ? "행 높이 (pt)" : "열 너비 (글자 수)"}
            initial={sizeDialog === "row" ? rowPx(sheet, range.r1) / PT_TO_PX : colInfo(sheet, range.c1)?.width ?? sheet.defaultColWidth}
            max={sizeDialog === "row" ? 409 : 255}
            onClose={() => {
              setSizeDialog(null);
              refocus();
            }}
            onApply={(v) => {
              const kind = sizeDialog;
              setSizeDialog(null);
              const rg = clipRange(range, sheet);
              ed.apply((book, sh) => (kind === "row" ? setRowHeight(book, sh, rg.r1, rg.r2, v) : setColWidth(book, sh, rg.c1, rg.c2, v)));
              refocus();
            }}
          />
        )}
        {moveDialog !== null && (
          <MoveSheetDialog
            name={wb.sheets[moveDialog].name}
            sheets={wb.sheets.map((x) => x.name)}
            current={moveDialog}
            onClose={() => {
              setMoveDialog(null);
              refocus();
            }}
            onApply={(before, copy) => {
              const k = moveDialog;
              setMoveDialog(null);
              if (copy) {
                ed.apply((book) => copySheet(book, k, before));
                switchSheet(before);
              } else {
                const to = before > k ? before - 1 : before;
                ed.apply((book) => moveSheet(book, k, to));
                ed.setSheet(to);
              }
              refocus();
            }}
          />
        )}
        {colorDialog !== null && (
          <div className="sheet-menu-backdrop sheet-dialog-backdrop" onMouseDown={() => setColorDialog(null)}>
            <div className="sheet-dialog sheet-tabcolor" role="dialog" aria-label="탭 색" onMouseDown={(e) => e.stopPropagation()}>
              <div className="sheet-dialog__title">탭 색</div>
              <div className="sheet-format__palette">
                {["#C00000", "#FF0000", "#FFC000", "#FFFF00", "#92D050", "#00B050", "#00B0F0", "#0070C0", "#002060", "#7030A0", "#000000", "#7F7F7F", "#D9D9D9", "#F4B183", "#A9D18E", "#9DC3E6"].map((c) => (
                  <button
                    key={c}
                    className={`sheet-format__swatch${wb.sheets[colorDialog].tabColor?.toUpperCase() === c ? " is-on" : ""}`}
                    style={{ background: c }}
                    aria-label={c}
                    onClick={() => {
                      sheetTabColor(colorDialog, c);
                      setColorDialog(null);
                    }}
                  />
                ))}
              </div>
              <div className="sheet-dialog__buttons">
                <label className="sheet-check">
                  다른 색
                  <input type="color" value={wb.sheets[colorDialog].tabColor ?? "#000000"} onChange={(e) => sheetTabColor(colorDialog, e.target.value.toUpperCase())} />
                </label>
                <span className="sheet-dialog__spacer" />
                <button
                  onClick={() => {
                    sheetTabColor(colorDialog, undefined);
                    setColorDialog(null);
                  }}
                >
                  색 없음
                </button>
                <button className="is-primary" onClick={() => setColorDialog(null)}>
                  닫기
                </button>
              </div>
            </div>
          </div>
        )}
        {pageDialog && (
          <PageSetupDialog
            page={page}
            initialTab={pageDialog}
            printArea={printName(wb, s, "Print_Area")}
            printTitles={printName(wb, s, "Print_Titles")}
            onClose={() => {
              setPageDialog(false);
              refocus();
            }}
            onApply={(p, area, titles) => {
              const a = setPrintName(setPage(wb, s, p), s, "Print_Area", area);
              const b = a && setPrintName(a, s, "Print_Titles", titles);
              if (!b) {
                setNotice("인쇄 영역은 A1:F20, 반복할 행은 1:2, 반복할 열은 A:B처럼 써 주세요");
                return;
              }
              setPageDialog(false);
              ed.apply(() => b);
              refocus();
            }}
          />
        )}
        {filterMenu && af && (
          <FilterMenu
            left={filterMenu.left}
            top={filterMenu.top}
            choices={filterChoices(wb, s, filterMenu.col)}
            current={(() => {
              const fc = af.columns?.find((x) => x.col === filterMenu.col - af.range.c1);
              return fc ? [...fc.values, ...(fc.blank ? [""] : [])] : null;
            })()}
            onClose={() => {
              setFilterMenu(null);
              refocus();
            }}
            onSort={(desc) => {
              const col = filterMenu.col;
              setFilterMenu(null);
              ed.apply((book, sh) => refilter(sortRange(book, sh, af.range, col, desc, true), sh));
              refocus();
            }}
            onClear={() => {
              const col = filterMenu.col;
              setFilterMenu(null);
              ed.apply((book, sh) => applyFilter(book, sh, col, null));
              refocus();
            }}
            onApply={(values) => {
              const col = filterMenu.col;
              setFilterMenu(null);
              ed.apply((book, sh) => applyFilter(book, sh, col, values));
              refocus();
            }}
          />
        )}
        {dupDialog && (
          <DuplicatesDialog
            columns={dupColumns}
            header={looksLikeHeader(wb, s, dupRange(), dupRange().c1)}
            onClose={() => {
              setDupDialog(false);
              refocus();
            }}
            onApply={(cols, header) => {
              setDupDialog(false);
              const rg = dupRange();
              const res = removeDuplicates(wb, s, rg, cols, header);
              if (res.removed) ed.apply(() => res.wb);
              window.alert(res.removed ? `중복된 값 ${res.removed}개를 찾아 지웠습니다. 고유한 값 ${res.kept}개가 남아 있습니다.` : "중복된 값이 없습니다.");
              refocus();
            }}
          />
        )}
        {validDialog && (
          <ValidationDialog
            initial={validationAt(sheet, sel.focus.r, sel.focus.c)}
            onClose={() => {
              setValidDialog(false);
              refocus();
            }}
            onClear={() => {
              setValidDialog(false);
              ed.apply((book, sh) => setValidation(book, sh, clipRange(range, sheet), null));
              refocus();
            }}
            onApply={(v) => {
              setValidDialog(false);
              ed.apply((book, sh) => setValidation(book, sh, clipRange(range, sheet), v.kind === "none" && !v.prompt ? null : v));
              refocus();
            }}
          />
        )}
        {condDialog && (
          <CondDialog
            kind={condDialog}
            topLeft={cellName(clipRange(range, sheet).r1, clipRange(range, sheet).c1)}
            onClose={() => {
              setCondDialog(null);
              refocus();
            }}
            onApply={(rule) => {
              setCondDialog(null);
              ed.apply((book, sh) => addConditional(book, sh, clipRange(range, sheet), rule));
              refocus();
            }}
          />
        )}
        {noteDialog && (
          <NoteDialog
            cell={cellName(noteDialog.r, noteDialog.c)}
            initial={noteAt(sheet, noteDialog.r, noteDialog.c)?.text ?? ""}
            author={noteAt(sheet, noteDialog.r, noteDialog.c)?.author ?? NOTE_AUTHOR}
            onClose={() => {
              setNoteDialog(null);
              refocus();
            }}
            onDelete={
              noteAt(sheet, noteDialog.r, noteDialog.c)
                ? () => {
                    const at = noteDialog;
                    setNoteDialog(null);
                    ed.apply((book, sh) => setNote(book, sh, at.r, at.c, null, ""));
                    refocus();
                  }
                : undefined
            }
            onApply={(text) => {
              const at = noteDialog;
              setNoteDialog(null);
              ed.apply((book, sh) => setNote(book, sh, at.r, at.c, text, NOTE_AUTHOR));
              refocus();
            }}
          />
        )}
        {gotoDlg === "goto" && (
          <GotoDialog
            names={(wb.definedNames ?? []).filter((n) => !n.name.startsWith("_xlnm.") && (n.sheet === undefined || n.sheet === s)).map((n) => n.name)}
            onSpecial={() => setGotoDlg("special")}
            onClose={() => (setGotoDlg(null), refocus())}
            onApply={(text) => {
              const def = wb.definedNames?.find((n) => n.name.toLowerCase() === text.toLowerCase());
              const ref = parseRef(wb, def ? def.value : text.includes("!") ? text : `${quoteSheet(sheet.name)}!${text}`);
              if (!ref) return window.alert("참조가 올바르지 않습니다.");
              setGotoDlg(null);
              if (ref.sheet !== s) ed.setSheet(ref.sheet);
              setExtraSel([]);
              ed.setSel({ anchor: { r: ref.range.r1, c: ref.range.c1 }, focus: { r: ref.range.r2, c: ref.range.c2 } });
              requestAnimationFrame(() => reveal({ r: ref.range.r1, c: ref.range.c1 }));
              refocus();
            }}
          />
        )}
        {gotoDlg === "special" && (
          <GotoSpecialDialog
            onClose={() => (setGotoDlg(null), refocus())}
            onApply={(o) => {
              setGotoDlg(null);
              goSpecial(o);
              refocus();
            }}
          />
        )}
        {seriesDlg && (
          <SeriesDialog
            byRows={clipRange(range, sheet).c2 - clipRange(range, sheet).c1 > clipRange(range, sheet).r2 - clipRange(range, sheet).r1}
            onClose={() => (setSeriesDlg(false), refocus())}
            onApply={(o) => {
              setSeriesDlg(false);
              ed.apply((book, sh) => fillSeries(book, sh, clipRange(range, sheet), o));
              refocus();
            }}
          />
        )}
        {commentsOpen && (
          <CommentsPane
            sheet={sheet}
            focus={sel.focus}
            onClose={() => (setCommentsOpen(false), refocus())}
            onAdd={(text) => ed.apply((book, sh) => addThread(book, sh, sel.focus.r, sel.focus.c, text))}
            onReply={(id, text) => ed.apply((book, sh) => replyThread(book, sh, id, text))}
            onResolve={(id, done) => ed.apply((book, sh) => resolveThread(book, sh, id, done))}
            onDelete={(id) => ed.apply((book, sh) => deleteThread(book, sh, id))}
            onEdit={(tid, cid, text) => ed.apply((book, sh) => editComment(book, sh, tid, cid, text))}
            onGo={(t) => {
              const p = { r: t.row, c: t.col };
              ed.setSel({ anchor: p, focus: p });
              requestAnimationFrame(() => reveal(p));
            }}
          />
        )}
        {slicerDlg && !focusTable && focusPivot && (
          <SlicerInsertDialog
            columns={pivotSource(wb, focusPivot)?.fields ?? []}
            onClose={() => (setSlicerDlg(false), refocus())}
            onApply={(cols) => {
              setSlicerDlg(false);
              const p = focusPivot;
              const before = sheet.pictures?.length ?? 0;
              ed.apply((book, sh) => addPivotSlicers(book, sh, p.name, cols, { r: p.area?.r1 ?? p.row, c: (p.area?.c2 ?? p.col) + 2 }));
              setSelectedPic(before);
              refocus();
            }}
          />
        )}
        {timelineDlg && focusPivot && (
          <SlicerInsertDialog
            title="시간 표시 막대 삽입"
            empty="이 피벗 테이블 원본에는 날짜 서식 열이 없습니다."
            columns={dateFields(wb, focusPivot)}
            onClose={() => (setTimelineDlg(false), refocus())}
            onApply={(cols) => {
              setTimelineDlg(false);
              const p = focusPivot;
              const before = sheet.pictures?.length ?? 0;
              ed.apply((book, sh) => cols.reduce((b, f, i) => addTimeline(b, sh, p.name, f, { r: (p.area?.r1 ?? p.row) + i * 9, c: (p.area?.c2 ?? p.col) + 2 }), book));
              setSelectedPic(before);
              refocus();
            }}
          />
        )}
        {slicerDlg && focusTable && (
          <SlicerInsertDialog
            columns={focusTable.columns}
            onClose={() => (setSlicerDlg(false), refocus())}
            onApply={(cols) => {
              setSlicerDlg(false);
              const t = focusTable;
              const before = sheet.pictures?.length ?? 0;
              ed.apply((book, sh) => addSlicers(book, sh, t.name, cols, { r: t.range.r1, c: t.range.c2 + 2 }));
              setSelectedPic(before);
              refocus();
            }}
          />
        )}
        {condMgr && (
          <CondManager
            list={sheet.conditional ?? []}
            selection={clipRange(range, sheet)}
            onClose={() => (setCondMgr(false), refocus())}
            onNew={() => (setCondMgr(false), setCondDialog("formula"))}
            onApply={(next) => {
              setCondMgr(false);
              ed.apply((book, sh) => updateSheet(book, sh, (x) => ({ ...x, conditional: next, condEdited: true, dirty: true })));
              refocus();
            }}
          />
        )}
        {inspectDlg && (
          <InspectDialog
            wb={wb}
            onClose={() => (setInspectDlg(false), refocus())}
            onFix={(key) =>
              ed.apply((book) => {
                const sheets = (fn: (x: Workbook["sheets"][number]) => Workbook["sheets"][number]) => ({ ...book, sheets: book.sheets.map(fn) });
                switch (key) {
                  case "comments":
                    return sheets((x) => (x.notes?.length || x.threads?.length ? { ...x, notes: [], notesEdited: true, threads: [], threadsEdited: true, dirty: true } : x));
                  case "props":
                    return { ...book, props: { created: book.props?.created, modified: book.props?.modified }, propsEdited: true, persons: book.persons?.map((pp) => ({ ...pp, name: "작성자", userId: "작성자" })), personsEdited: !!book.persons?.length };
                  case "headers":
                    return sheets((x) => (x.page?.header || x.page?.footer || x.page?.firstHeader || x.page?.evenHeader ? { ...x, page: { ...x.page, header: undefined, footer: undefined, firstHeader: undefined, firstFooter: undefined, evenHeader: undefined, evenFooter: undefined, differentFirst: undefined, differentOddEven: undefined }, pageEdited: true, dirty: true } : x));
                  case "hiddenRows":
                    return sheets((x) => (x.rows.some((r) => r.hidden) || x.cols.some((c) => c.hidden) ? { ...x, rows: x.rows.map((r) => (r.hidden ? { ...r, hidden: false } : r)), cols: x.cols.map((c) => (c.hidden ? { ...c, hidden: undefined, width: c.width || undefined } : c)), dirty: true } : x));
                  case "hiddenSheets":
                    return sheets((x) => (x.hidden ? { ...x, hidden: false } : x));
                  case "names":
                    return { ...book, definedNames: (book.definedNames ?? []).filter((n) => n.name.startsWith("_xlnm.") || !/#REF!/.test(n.value)) };
                  default:
                    return book;
                }
              })
            }
          />
        )}
        {propsDlg && (
          <DocPropsDialog
            props={wb.props ?? {}}
            file={doc.name}
            onClose={() => (setPropsDlg(false), refocus())}
            onApply={(p) => {
              setPropsDlg(false);
              ed.apply((book) => ({ ...book, props: { ...book.props, ...p }, propsEdited: true }));
              refocus();
            }}
          />
        )}
        {optionsDlg && (
          <OptionsDialog
            initial={{ calcMode: wb.calcMode, iterate: !!wb.iterate, iterateCount: wb.iterateCount ?? 100, iterateDelta: wb.iterateDelta ?? 0.001, errorCheck: errorCheckOn, enterMove, formulaBar, showGrid: sheet.showGrid, hideZeros: !!sheet.hideZeros, hideHeaders: !!sheet.hideHeaders }}
            onClose={() => (setOptionsDlg(false), refocus())}
            onApply={(o) => {
              setOptionsDlg(false);
              setErrorCheckOn(o.errorCheck);
              setEnterMove(o.enterMove);
              try {
                localStorage.setItem("omnidoc.enterMove", o.enterMove);
              } catch {
                /* 기억 못 해도 괜찮다 */
              }
              setFormulaBar(o.formulaBar);
              if (o.calcMode !== wb.calcMode || o.iterate !== !!wb.iterate || o.iterateCount !== (wb.iterateCount ?? 100) || o.iterateDelta !== (wb.iterateDelta ?? 0.001))
                ed.apply((book) => recalc({ ...book, calcMode: o.calcMode, iterate: o.iterate || undefined, iterateCount: o.iterate ? o.iterateCount : undefined, iterateDelta: o.iterate ? o.iterateDelta : undefined, calcEdited: true }, !o.calcMode));
              if (o.showGrid !== sheet.showGrid || o.hideZeros !== !!sheet.hideZeros || o.hideHeaders !== !!sheet.hideHeaders)
                ed.view((book, sh) => updateSheet(book, sh, (x) => ({ ...x, showGrid: o.showGrid, hideZeros: o.hideZeros || undefined, hideHeaders: o.hideHeaders || undefined, dirty: true })));
              refocus();
            }}
          />
        )}
        {bookProtDlg === "protect" && (
          <BookProtectDialog
            onClose={() => (setBookProtDlg(null), refocus())}
            onApply={(pw) => {
              setBookProtDlg(null);
              ed.apply((book) => ({ ...book, bookProtection: { structure: true, password: pw ? legacyHash(pw) : undefined }, bookProtectionEdited: true }));
              setNotice("통합 문서 구조를 보호했어요");
              refocus();
            }}
          />
        )}
        {bookProtDlg === "unprotect" && (
          <PasswordDialog
            title="통합 문서 보호 해제"
            onClose={() => (setBookProtDlg(null), refocus())}
            onApply={async (pw) => {
              const p = wb.bookProtection;
              if (p && !(await checkPassword({ password: p.password, hash: p.hash, salt: p.salt, algorithm: p.algorithm, spin: p.spin, allow: [] }, pw))) {
                window.alert("입력한 암호가 올바르지 않습니다. CapsLock이 켜져 있는지 확인하고 대/소문자를 올바르게 입력하세요.");
                return;
              }
              setBookProtDlg(null);
              ed.apply((book) => ({ ...book, bookProtection: undefined, bookProtectionEdited: true }));
              refocus();
            }}
          />
        )}
        {rangesDlg && (
          <AllowRangesDialog
            ranges={sheet.protectedRanges ?? []}
            sheetName={sheet.name}
            selection={rangeName(clipRange(range, sheet))}
            onClose={() => (setRangesDlg(false), refocus())}
            onApply={(list) => {
              setRangesDlg(false);
              ed.apply((book, sh) => updateSheet(book, sh, (x) => ({ ...x, protectedRanges: list.length ? list : undefined, protectionEdited: true, dirty: true })));
              refocus();
            }}
          />
        )}
        {statsDlg && <StatsDialog wb={wb} s={s} onClose={() => (setStatsDlg(false), refocus())} />}
        {a11yOpen && (
          <AccessibilityPanel
            issues={accessibilityIssues(wb)}
            onClose={() => setA11yOpen(false)}
            onGo={(it) => {
              if (it.sheet !== s) ed.setSheet(it.sheet);
              if (it.pic !== undefined) setSelectedPic(it.pic);
              if (it.cell) {
                const p = it.cell;
                ed.setSel({ anchor: p, focus: p });
                requestAnimationFrame(() => reveal(p));
              }
            }}
          />
        )}
        {symbolDlg && (
          <SymbolDialog
            onInsert={(ch) => insertSymbol(ch)}
            onClose={() => setSymbolDlg(false)}
          />
        )}
        {picPropsDlg && selectedPicture && (
          <PicturePropsDialog
            pic={(() => {
              // 칸에 붙은 그림은 지금 그려진 크기로
              const p = selectedPicture;
              if (!p.to) return p;
              const at = (m: [number, number, number, number]) => [geo.cols[Math.min(m[0], geo.cols.length - 1)] + m[1], geo.rows[Math.min(m[2], geo.rows.length - 1)] + m[3]];
              const [x1, y1] = at(p.from);
              const [x2, y2] = at(p.to);
              return { ...p, size: [Math.max(1, x2 - x1), Math.max(1, y2 - y1)] as [number, number] };
            })()}
            onClose={() => (setPicPropsDlg(false), refocus())}
            onApply={(patch) => {
              setPicPropsDlg(false);
              changePicture(patch);
              refocus();
            }}
          />
        )}
        {viewsDlg && (
        <CustomViewsDialog
          wb={wb}
          onClose={() => setViewsDlg(false)}
          onShow={(guid) => (ed.apply((book) => showCustomView(book, guid)), setViewsDlg(false))}
          onAdd={(name, print, hidden) => (ed.apply((book) => addCustomView(book, name, print, hidden)), setViewsDlg(false))}
          onDelete={(guid) => ed.apply((book) => deleteCustomView(book, guid))}
        />
      )}
      {zoomDlg && (
          <ZoomDialog
            zoom={zoom}
            onClose={() => (setZoomDlg(false), refocus())}
            onApply={(z) => {
              setZoomDlg(false);
              if (z === "fit") zoomToSelection();
              else setZoom(z);
              refocus();
            }}
          />
        )}
        {importDlg && (
          <ImportTextDialog
            name={importDlg.name}
            text={importDlg.text}
            encoding={importDlg.encoding}
            onClose={() => (setImportDlg(null), refocus())}
            onApply={(rows, o) => {
              setImportDlg(null);
              if (o.newSheet) {
                const at = wb.sheets.length;
                const stem = importDlg.name.replace(/\.[^.]+$/, "").replace(/[\\/?*[\]:]/g, "_").slice(0, 31) || "가져온 데이터";
                ed.apply((book) => {
                  let next = addSheet(book, at);
                  let nm = stem;
                  for (let i = 2; next.sheets.some((x, j) => j !== at && x.name.toLowerCase() === nm.toLowerCase()); i++) nm = `${stem.slice(0, 27)} (${i})`;
                  next = renameSheet(next, at, nm);
                  return importRows(next, at, { r: 0, c: 0 }, rows, o.detect);
                });
                ed.setSheet(at);
                ed.setSel({ anchor: { r: 0, c: 0 }, focus: { r: 0, c: 0 } });
              } else ed.apply((book, sh) => importRows(book, sh, sel.focus, rows, o.detect));
              setNotice(`${rows.length.toLocaleString()}줄을 가져왔어요`);
              refocus();
            }}
          />
        )}
        {subtotalDlg && (
          <SubtotalDialog
            wb={wb}
            s={s}
            range={listRange()}
            onClose={() => (setSubtotalDlg(false), refocus())}
            onRemove={() => {
              setSubtotalDlg(false);
              ed.apply((book, sh) => removeSubtotals(book, sh, listRange()).wb);
              refocus();
            }}
            onApply={(o) => {
              setSubtotalDlg(false);
              const rg = listRange();
              ed.apply((book, sh) => addSubtotals(book, sh, rg, o).wb);
              refocus();
            }}
          />
        )}
        {advDlg && (
          <AdvancedFilterDialog
            list={absName(listRange())}
            criteria={(() => {
              const c = wb.definedNames?.find((n) => n.name === "_xlnm.Criteria" && n.sheet === s);
              return c ? c.value : "";
            })()}
            onClose={() => (setAdvDlg(false), refocus())}
            onApply={(o) => {
              const ref = (t: string) => parseRef(wb, t.includes("!") ? t : `${quoteSheet(sheet.name)}!${t}`);
              const list = ref(o.list);
              const crit = o.criteria.trim() ? ref(o.criteria) : null;
              const to = o.copyTo ? ref(o.copyTo) : null;
              if (!list || list.sheet !== s || (o.criteria.trim() && !crit) || (o.copyTo && !to)) return window.alert("범위 참조가 올바르지 않습니다. 목록 범위는 이 시트에 있어야 합니다.");
              setAdvDlg(false);
              let count = 0;
              ed.apply((book, sh) => {
                const out = applyAdvancedFilter(book, sh, { list: list.range, criteria: crit ? { sheet: crit.sheet, range: crit.range } : null, copyTo: to ? { sheet: to.sheet, r: to.range.r1, c: to.range.c1 } : null, unique: o.unique });
                count = out.count;
                return out.wb;
              });
              setNotice(`${list.range.r2 - list.range.r1}개 레코드 중 ${count}개를 찾았어요`);
              refocus();
            }}
          />
        )}
        {consDlg && (
          <ConsolidateDialog
            initial={absName(listRange())}
            onClose={() => (setConsDlg(false), refocus())}
            onApply={(o) => {
              const out = consolidate(wb, s, sel.focus, o.refs, o.func, o.top, o.left, o.link);
              if (out.error) return window.alert(out.error);
              setConsDlg(false);
              ed.apply(() => out.wb);
              refocus();
            }}
          />
        )}
        {goalDlg && (
          <GoalSeekDialog
            initial={cellName(sel.focus.r, sel.focus.c)}
            onClose={() => (setGoalDlg(false), refocus())}
            onApply={(setText, target, changeText) => {
              const setCell = cellOf(setText);
              const change = cellOf(changeText);
              if (!setCell || setCell.sheet !== s || !getCell(sheet, setCell.r, setCell.c)?.formula) return window.alert("수식 셀은 이 시트의 수식이 든 칸 하나여야 합니다.");
              if (!change || change.sheet !== s || getCell(sheet, change.r, change.c)?.formula) return window.alert("값을 바꿀 셀은 이 시트의 값(수식 아님) 칸 하나여야 합니다.");
              setGoalDlg(false);
              const before = wb;
              const out = goalSeek(wb, s, setCell, target, change);
              ed.apply(() => out.wb);
              setGoalStatus({ before, set: cellName(setCell.r, setCell.c), found: out.found, target, value: out.value });
            }}
          />
        )}
        {goalStatus && (
          <GoalSeekStatus
            set={goalStatus.set}
            found={goalStatus.found}
            target={goalStatus.target}
            value={goalStatus.value}
            onKeep={() => (setGoalStatus(null), refocus())}
            onCancel={() => {
              ed.undo();
              setGoalStatus(null);
              refocus();
            }}
          />
        )}
        {scenDlg && (
          <ScenarioManager
            wb={wb}
            s={s}
            selection={rangeName(clipRange(range, sheet))}
            onClose={() => (setScenDlg(false), refocus())}
            onChange={(list) => ed.apply((book, sh) => updateSheet(book, sh, (x) => ({ ...x, scenarios: list, scenariosEdited: true, dirty: true })))}
            onShow={(sc) => ed.apply((book, sh) => showScenario(book, sh, sc))}
            onSummary={(results) => {
              setScenDlg(false);
              let k = 0;
              ed.apply((book, sh) => {
                const out = scenarioSummary(book, sh, results);
                k = out.sheet;
                return out.wb;
              });
              ed.setSheet(k);
            }}
          />
        )}
        {dtDlg && (
          <DataTableDialog
            onClose={() => (setDtDlg(false), refocus())}
            onApply={(row, col) => {
              const out = createDataTable(wb, s, clipRange(range, sheet), row, col);
              if (out.error) return window.alert(out.error);
              setDtDlg(false);
              ed.apply(() => out.wb);
              refocus();
            }}
          />
        )}
        {forecastDlg && (
          <ForecastDialog
            {...forecastDlg}
            onClose={() => (setForecastDlg(null), refocus())}
            onApply={(o) => {
              const out = forecastSheet(wb, s, o);
              if (out.error) return window.alert(out.error);
              setForecastDlg(null);
              ed.apply(() => out.wb);
              ed.setSheet(out.sheet);
              ed.setSel({ anchor: { r: 0, c: 0 }, focus: { r: 0, c: 0 } });
              refocus();
            }}
          />
        )}
        {defineName && (
          <DefineNameDialog
            wb={wb}
            sheet={s}
            suggest={nameSuggestion()}
            defaultRef={`=${quoteSheet(sheet.name)}!${rangeName(clipRange(range, sheet)).replace(/([A-Z]+)(\d+)/g, "$$$1$$$2")}`}
            onClose={() => (setDefineName(false), refocus())}
            onApply={(n) => {
              setDefineName(false);
              ed.apply((book) => recalc({ ...book, definedNames: [...(book.definedNames ?? []), n] }));
              refocus();
            }}
          />
        )}
        {createNames && (
          <CreateNamesDialog
            initial={(() => {
              // 첫 행이 머리글 같으면 첫 행, 첫 열이 모두 글이면 왼쪽 열
              const rg = clipRange(range, sheet);
              const top = rg.r2 > rg.r1 && looksLikeHeader(wb, s, rg, rg.c1);
              let left = rg.c2 > rg.c1;
              for (let r = rg.r1 + (top ? 1 : 0); r <= rg.r2 && left; r++) left = getCell(sheet, r, rg.c1)?.value.t === "text";
              return { top, left };
            })()}
            onClose={() => (setCreateNames(false), refocus())}
            onApply={(opt) => {
              setCreateNames(false);
              const { names, skipped } = createNamesFromSelection(wb, s, clipRange(range, sheet), opt);
              if (names.length) ed.apply((book) => recalc({ ...book, definedNames: [...(book.definedNames ?? []).filter((d) => !names.some((n) => n.name.toLowerCase() === d.name.toLowerCase() && d.sheet === undefined)), ...names] }));
              setNotice(`이름 ${names.length}개를 만들었어요${skipped ? ` (${skipped}개는 이름으로 쓸 수 없어 건너뜀)` : ""}`);
              refocus();
            }}
          />
        )}
        {evalDialog && <EvaluateDialog wb={wb} s={s} r={sel.focus.r} c={sel.focus.c} onClose={() => (setEvalDialog(false), refocus())} />}
        {iterDialog && (
          <IterationDialog
            wb={wb}
            onClose={() => (setIterDialog(false), refocus())}
            onApply={(iterate, count, delta) => {
              setIterDialog(false);
              ed.apply((book) => recalc({ ...book, iterate: iterate || undefined, iterateCount: iterate ? count : undefined, iterateDelta: iterate ? delta : undefined, calcEdited: true }, true));
              refocus();
            }}
          />
        )}
        {errorDialog !== null && (
          <ErrorCheckDialog
            wb={wb}
            s={s}
            list={issues}
            at={Math.min(errorDialog, Math.max(0, issues.length - 1))}
            onGo={goIssue}
            onFix={(i) => issues[i] && fixIssue(issues[i].r, issues[i].c, issues[i].kind)}
            onIgnore={(i) => issues[i] && ignoreIssue(issues[i].r, issues[i].c, issues[i].kind)}
            onEdit={(i) => {
              const it = issues[i];
              if (!it) return;
              setErrorDialog(null);
              startEdit({ r: it.r, c: it.c }, null, "edit");
            }}
            onClose={() => (setErrorDialog(null), refocus())}
          />
        )}
        {spell && (
          <SpellDialog
            hits={spell.hits}
            languages={spell.languages}
            onGo={(h) => ed.setSel({ anchor: { r: h.r, c: h.c }, focus: { r: h.r, c: h.c } })}
            onReplace={spellReplace}
            onClose={() => (setSpell(null), refocus())}
          />
        )}
        {controlDlg !== null && sheet.controls?.[controlDlg] && (
          <FormControlDialog
            control={sheet.controls[controlDlg]}
            macros={(wb.macros ?? []).flatMap((m) => runnableSubs(m.code).map((p) => (m.kind === "standard" ? p : `${m.name}.${p}`)))}
            onClose={() => (setControlDlg(null), refocus())}
            onApply={(c) => {
              const k = controlDlg;
              setControlDlg(null);
              setControls((list) => list.map((x, i) => (i === k ? c : x)));
              refocus();
            }}
          />
        )}
        {iconDlg && <IconDialog onClose={() => (setIconDlg(false), refocus())} onInsert={insertIcons} />}
        {smartArtDlg && (
          <SmartArtDialog
            wb={wb}
            current={smartArtDlg.index !== undefined ? sheet.pictures?.[smartArtDlg.index]?.smartart : undefined}
            onClose={() => (setSmartArtDlg(null), refocus())}
            onApply={(art) => {
              const k = smartArtDlg.index;
              setSmartArtDlg(null);
              if (k !== undefined) patchPicture(k, { smartart: art });
              else {
                newPicture([{ image: "", from: [sel.focus.c, 0, sel.focus.r, 0], size: [400, 260], smartart: art }], {});
                setTextPane(sheet.pictures?.length ?? 0);
              }
              refocus();
            }}
          />
        )}
        {textPane !== null && sheet.pictures?.[textPane]?.smartart && (
          <SmartArtTextPane art={sheet.pictures[textPane].smartart!} onClose={() => (setTextPane(null), refocus())} onChange={(nodes) => patchPicture(textPane, { smartart: { ...sheet.pictures![textPane].smartart!, nodes, shapes: [], edited: true } })} />
        )}
        {equationDlg && (
          <EquationDialog
            initial={equationDlg.index !== undefined ? sheet.pictures?.[equationDlg.index]?.shape?.text : undefined}
            onClose={() => (setEquationDlg(null), refocus())}
            onApply={(eq) => {
              const k = equationDlg.index;
              setEquationDlg(null);
              const w = Math.min(600, Math.max(80, eq.script.length * 9));
              const shape = { prst: "rect", textBox: true, mathml: eq.mathml, omml: eq.omml, text: eq.script, fontSize: 14, edited: true };
              if (k !== undefined) patchPicture(k, { shape: { ...sheet.pictures![k].shape!, ...shape } });
              else newPicture([{ image: "", from: [sel.focus.c, 4, sel.focus.r, 4], size: [w, 48], shape, name: "수식" }], {});
              refocus();
            }}
          />
        )}
        {macroDialog && (
          <MacroDialog
            modules={wb.macros ?? []}
            onClose={() => {
              setMacroDialog(false);
              refocus();
            }}
            onEdit={(module, proc) => {
              setMacroDialog(false);
              setVbaView({ module, proc });
            }}
            onRun={(name) => {
              setMacroDialog(false);
              runMacroNow(name);
              refocus();
            }}
            onCreate={(name) => {
              setMacroDialog(false);
              const mods = [...(wb.macros ?? [])];
              let k = mods.findIndex((m) => m.kind === "standard");
              if (k < 0) {
                mods.push({ name: "Module1", kind: "standard", code: "Option Explicit\n", edited: true });
                k = mods.length - 1;
              }
              const code = `${mods[k].code.replace(/\s*$/, "")}\n\nSub ${name}()\n    \nEnd Sub\n`;
              mods[k] = { ...mods[k], code, procs: undefined, edited: true };
              ed.apply((book) => withMacros(book, mods));
              setVbaView({ module: mods[k].name, line: code.split("\n").length - 2 });
            }}
            onDelete={(module, proc) => {
              const mods = (wb.macros ?? []).map((m) => {
                if (m.name !== module) return m;
                const lines = m.code.split("\n");
                const start = lines.findIndex((l) => new RegExp(`^\\s*((public|private)\\s+)?sub\\s+${proc}\\b`, "i").test(l));
                if (start < 0) return m;
                const stop = lines.findIndex((l, i) => i > start && /^\s*end\s+sub\b/i.test(l));
                lines.splice(start, (stop < 0 ? lines.length : stop + 1) - start);
                return { ...m, code: lines.join("\n"), procs: undefined, edited: true };
              });
              ed.apply((book) => withMacros(book, mods));
            }}
          />
        )}
        {vbaView && (
          <VbaViewer
            modules={wb.macros ?? []}
            initial={vbaView}
            output={macroOut}
            onClose={() => {
              setVbaView(null);
              refocus();
            }}
            onChange={(mods) => ed.apply((book) => withMacros(book, mods))}
            onRun={runMacroNow}
            onImmediate={(line, mods) => applyMacro(runImmediate(macroInput(mods), line), "직접 실행 창 오류")}
          />
        )}
        {nameDialog && (
          <NameManager
            names={wb.definedNames ?? []}
            sheets={wb.sheets.map((x) => x.name)}
            defaultRef={`=${quoteSheet(sheet.name)}!${rangeName(clipRange(range, sheet)).replace(/([A-Z]+)(\d+)/g, "$$$1$$$2")}`}
            onClose={() => {
              setNameDialog(false);
              refocus();
            }}
            onApply={(names) => {
              setNameDialog(false);
              ed.apply((book) => recalc({ ...book, definedNames: names }));
              refocus();
            }}
          />
        )}
        {fnDialog && <FunctionDialog initialCategory={fnDialog.category} onClose={() => {
          setFnDialog(null);
          if (editing) requestAnimationFrame(() => (editing.bar ? barRef.current : inputRef.current)?.focus({ preventScroll: true }));
          else refocus();
        }} onInsert={(f) => insertFunction(f.name)} />}
        {formatDialog && focusStyle && (
          <FormatDialog
            style={focusStyle}
            sample={focusCell?.value}
            onClose={() => {
              setFormatDialog(false);
              refocus();
            }}
            onApply={(res) => {
              setFormatDialog(false);
              if (editing) commit();
              ed.apply((book, sh) => {
                let next = applyStyle(book, sh, range, res.patch);
                if (res.border) next = applyBorders(next, sh, range, res.border.kind, res.border.edge);
                return next;
              });
              refocus();
            }}
          />
        )}
        {cellMenu && menuItems && (
          <div className="sheet-menu-backdrop" onMouseDown={() => setCellMenu(null)} onContextMenu={(e) => e.preventDefault()}>
            <div className="sheet-menu" style={{ left: Math.min(cellMenu.x, window.innerWidth - 170), top: Math.min(cellMenu.y, window.innerHeight - 360) }} onMouseDown={(e) => e.stopPropagation()}>
              {menuItems.map((item, i) =>
                item.label === "-" ? (
                  <span key={i} className="sheet-menu__sep" />
                ) : (
                  <button
                    key={i}
                    disabled={item.disabled}
                    onClick={() => {
                      setCellMenu(null);
                      item.run();
                      refocus();
                    }}
                  >
                    {item.label}
                  </button>
                ),
              )}
            </div>
          </div>
        )}
        {menu && (
          <div className="sheet-menu-backdrop" onMouseDown={() => setMenu(null)}>
            <div className="sheet-menu" style={{ left: menu.x, top: Math.max(8, menu.y - 230) }} onMouseDown={(e) => e.stopPropagation()}>
              <button
                onClick={() => {
                  const at = menu.k;
                  setMenu(null);
                  ed.apply((book) => addSheet(book, at));
                  switchSheet(at);
                }}
              >
                삽입
              </button>
              <button
                onClick={() => {
                  setRenaming({ k: menu.k, text: wb.sheets[menu.k].name });
                  setMenu(null);
                }}
              >
                이름 바꾸기
              </button>
              <button
                onClick={() => {
                  setMoveDialog(menu.k);
                  setMenu(null);
                }}
              >
                이동/복사…
              </button>
              <button
                onClick={() => {
                  setColorDialog(menu.k);
                  setMenu(null);
                }}
              >
                탭 색…
              </button>
              <button
                disabled={visibleSheets.length <= 1}
                onClick={() => {
                  const k = menu.k;
                  setMenu(null);
                  if (!window.confirm(`"${wb.sheets[k].name}" 시트를 지울까요? 이 시트를 가리키는 수식은 #REF!가 됩니다.`)) return;
                  ed.apply((book) => deleteSheet(book, k));
                  ed.setSheet(Math.max(0, Math.min(k === s ? s - 1 : s > k ? s - 1 : s, wb.sheets.length - 2)));
                }}
              >
                삭제
              </button>
              <button
                disabled={visibleSheets.length <= 1}
                onClick={() => {
                  const k = menu.k;
                  setMenu(null);
                  ed.apply((book) => {
                    const sheets = [...book.sheets];
                    sheets[k] = { ...sheets[k], hidden: true, dirty: true };
                    return { ...book, sheets };
                  });
                  if (k === s) switchSheet(nextVisible({ ...wb, sheets: wb.sheets.map((x, i) => (i === k ? { ...x, hidden: true } : x)) }, s, 1));
                }}
              >
                숨기기
              </button>
              {wb.sheets.some((x) => x.hidden) && (
                <button
                  onClick={() => {
                    setMenu(null);
                    ed.apply((book) => ({ ...book, sheets: book.sheets.map((x) => (x.hidden ? { ...x, hidden: false, dirty: true } : x)) }));
                  }}
                >
                  숨긴 시트 모두 보이기
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </ViewerShell>
  );
}

/** 넣을 수 없는 수식이면 까닭 */
function formulaProblem(formula: string, table: string | undefined): string | null {
  try {
    parse(formula);
  } catch {
    return "이 수식에 문제가 있습니다. 괄호 · 따옴표 · 연산자를 확인해 주세요.";
  }
  if (!table && tokenize(formula).some((t) => t.k === "struct" && !t.table)) return "[@열] 같은 표 참조는 표 안에서만 쓸 수 있습니다. 표 이름을 붙여 주세요 (예: 표1[열]).";
  return null;
}

/** 색을 t(0~1)만큼 밝게 */
function shade(hex: string, t: number): string {
  const n = parseInt(hex.slice(1), 16);
  return "#" + [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => Math.round(v + (255 - v) * t * 0.7).toString(16).padStart(2, "0")).join("").toUpperCase();
}

function clampPos(p: Pos): Pos {
  return { r: Math.max(0, Math.min(MAX_ROWS - 1, p.r)), c: Math.max(0, Math.min(MAX_COLS - 1, p.c)) };
}

function mergeTopLeft(sheet: Workbook["sheets"][number], p: Pos): Pos {
  const m = mergeAt(sheet, p.r, p.c);
  return m ? { r: m.r1, c: m.c1 } : p;
}

/** 열 · 행 전체를 고르면 쓰는 칸까지만 (복사 · 지우기) */
function clipRange(rg: { r1: number; c1: number; r2: number; c2: number }, sheet: Workbook["sheets"][number]) {
  const ext = extent(sheet);
  return { ...rg, r2: Math.min(rg.r2, Math.max(rg.r1, ext.rows - 1)), c2: Math.min(rg.c2, Math.max(rg.c1, ext.cols - 1)) };
}


/** Ctrl+방향키: 데이터 끝 · 다음 데이터로 */
function jumpEdge(sheet: Workbook["sheets"][number], p: Pos, dr: number, dc: number): Pos {
  const filled = (r: number, c: number) => {
    const cell = getCell(sheet, r, c);
    return !!cell && (cell.value.t !== "empty" || !!cell.formula);
  };
  const ext = extent(sheet);
  const limitR = dr > 0 ? Math.max(ext.rows, p.r + 1) : 0;
  const limitC = dc > 0 ? Math.max(ext.cols, p.c + 1) : 0;
  let r = p.r;
  let c = p.c;
  const step = () => {
    r += dr;
    c += dc;
  };
  const inside = () => r >= 0 && c >= 0 && (dr <= 0 || r < limitR) && (dc <= 0 || c < limitC);
  const startFilled = filled(r, c);
  step();
  if (!inside()) return clampPos(dr > 0 ? { r: limitR > p.r ? Math.max(p.r, ext.rows - 1) : p.r, c } : dc > 0 ? { r, c: Math.max(p.c, ext.cols - 1) } : { r: Math.max(0, r), c: Math.max(0, c) });
  if (startFilled && filled(r, c)) {
    while (inside() && filled(r + dr, c + dc)) step();
    return clampPos({ r, c });
  }
  while (inside() && !filled(r, c)) step();
  if (!inside()) return clampPos({ r: dr > 0 ? MAX_ROWS - 1 : Math.max(0, r), c: dc > 0 ? MAX_COLS - 1 : Math.max(0, c) });
  return clampPos({ r, c });
}

/** 데이터 유효성 목록 값: "가,나,다" 또는 범위 · 이름 */
function listOptions(wb: Workbook, s: number, source: string, calc: Calc): string[] {
  const src = source.trim();
  if (src.startsWith('"')) return src.replace(/^"|"$/g, "").split(",").map((x) => x.trim()).filter(Boolean);
  let toks = tokenize(src);
  // 정의된 이름이면 그 값으로
  if (toks.length === 1 && toks[0].k === "name") {
    const name = (toks[0] as { v: string }).v.toLowerCase();
    const def = wb.definedNames?.find((d) => d.name.toLowerCase() === name);
    if (!def) return [];
    toks = tokenize(def.value);
  }
  const refs = toks.filter((t) => t.k === "ref") as Extract<ReturnType<typeof tokenize>[number], { k: "ref" }>[];
  if (!refs.length) return [];
  const a = refs[0];
  const b = refs[1] ?? a;
  const sheetIndex = a.sheet ? wb.sheets.findIndex((x) => x.name.toLowerCase() === a.sheet!.toLowerCase()) : s;
  if (sheetIndex < 0 || a.row === undefined || a.col === undefined || b.row === undefined || b.col === undefined) return [];
  const out: string[] = [];
  for (let r = Math.min(a.row, b.row); r <= Math.max(a.row, b.row) && out.length < 500; r++)
    for (let c = Math.min(a.col, b.col); c <= Math.max(a.col, b.col); c++) {
      const v = calc.cell(sheetIndex, r, c);
      if (v !== null && v !== "") out.push(typeof v === "object" ? v.e : String(v));
    }
  return out;
}

function nextVisible(wb: Workbook, s: number, dir: 1 | -1): number {
  const n = wb.sheets.length;
  for (let k = 1; k <= n; k++) {
    const i = (s + dir * k + n * 2) % n;
    if (!wb.sheets[i].hidden) return i;
  }
  return s;
}

/** 복사한 범위 둘레의 움직이는 점선 */
function ClipMarquee({ geo, range, view, zoom }: { geo: ReturnType<typeof useGeometry>; range: { r1: number; c1: number; r2: number; c2: number }; view: { left: number; top: number }; zoom: number }) {
  const { rows, cols, headerW, fr, fc } = geo;
  if (range.r1 >= rows.length - 1 || range.c1 >= cols.length - 1) return null;
  const x = cols[range.c1];
  const y = rows[range.r1];
  const w = cols[Math.min(range.c2 + 1, cols.length - 1)] - x;
  const h = rows[Math.min(range.r2 + 1, rows.length - 1)] - y;
  const left = (headerW + x - (range.c1 >= fc ? view.left : 0)) * zoom;
  const top = (geo.headerH + y - (range.r1 >= fr ? view.top : 0)) * zoom;
  return <div className="sheet-marquee" style={{ left, top, width: w * zoom, height: h * zoom }} />;
}

export { toScalar, quoteSheet };
