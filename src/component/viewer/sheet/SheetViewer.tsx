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
} from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";
import PrintSheet from "./PrintSheet";
import { autoFill, currentRegion, findAll, FindHit, hideCols, hideRows, looksLikeHeader, replaceIn, sortRange } from "./ops";
import { pickSavePath, readXlsxDocument, saveXlsxDocument } from "../../../api/document";
import { useLoaded } from "../../../hooks/useLoaded";
import { DocumentInfo } from "../../../types/document";
import { CellStyle, Workbook } from "../../../types/sheet";
import ViewerShell, { ViewerError, ViewerLoading } from "../ViewerShell";
import { applyBorders, BorderKind, changeDecimals, NUMBER_FORMATS, SHEET_FONTS, SHEET_SIZES } from "./format";
import { quoteSheet } from "./formula/parse";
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
} from "./model";
import { formatValue } from "./numfmt";
import SheetGrid, { fontCss, HEADER_H, useGeometry } from "./SheetGrid";
import { CondEval } from "./conditional";
import { tokenize } from "./formula/parse";
import { Pos, SheetSel, selRange, useSheetEditor } from "./useSheetEditor";
import "../../../styles/sheet.css";

interface Props {
  doc: DocumentInfo;
  onStatus: (details: string[]) => void;
  onModified?: (modified: boolean) => void;
  onReopen?: (path: string) => void;
}

/** XLSX 시트 보기 · 고치기 */
export default function SheetViewer(props: Props) {
  const state = useLoaded(readXlsxDocument, props.doc.path);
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

function SheetEditorView({ doc, initial, onStatus, onModified, onReopen }: Props & { initial: Workbook }) {
  const ed = useSheetEditor(initial);
  const { wb, sheet: s, sel } = ed;
  const sheet = wb.sheets[s];
  const [editing, setEditing] = useState<Editing | null>(null);
  const [zoom, setZoom] = useState((sheet.zoom ?? 100) / 100);
  const [notice, setNotice] = useState<string | null>(null);
  const [printing, setPrinting] = useState(false);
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

  useEffect(() => {
    onModified?.(ed.modified);
  }, [ed.modified, onModified]);
  useEffect(() => () => onModified?.(false), [onModified]);
  useEffect(() => {
    if (!notice || notice.endsWith("…")) return;
    const t = window.setTimeout(() => setNotice(null), 3500);
    return () => window.clearTimeout(t);
  }, [notice]);

  // 상태 줄: 고른 칸들의 합계 · 평균 · 개수 (Excel처럼)
  useEffect(() => {
    const ext = extent(sheet);
    const r2 = Math.min(range.r2, ext.rows - 1);
    const c2 = Math.min(range.c2, ext.cols - 1);
    let count = 0;
    let nums = 0;
    let sum = 0;
    if ((r2 - range.r1 + 1) * (c2 - range.c1 + 1) <= 200000) {
      for (const row of sheet.rows) {
        if (row.index < range.r1 || row.index > r2) continue;
        for (const cell of row.cells) {
          if (cell.col < range.c1 || cell.col > c2) continue;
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
    onStatus(details);
  }, [sheet, range.r1, range.r2, range.c1, range.c2, wb.sheets.length, wb.date1904, focusStyle, onStatus]);

  const refocus = useCallback(() => inputRef.current?.focus({ preventScroll: true }), []);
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
        const viewH = el.clientHeight / zoom - HEADER_H - frozenH;
        if (top < el.scrollTop / zoom) el.scrollTop = top * zoom;
        else if (bottom > el.scrollTop / zoom + viewH) el.scrollTop = (bottom - viewH) * zoom;
      }
    },
    [geo, zoom],
  );

  // ───── 입력 마치기 ─────
  const commit = useCallback(
    (move?: { dr: number; dc: number }) => {
      if (!editing) return;
      const { r, c, text } = editing;
      setEditing(null);
      const original = inputOf(getCell(wb.sheets[s], r, c), wb.styles[getCell(wb.sheets[s], r, c)?.style ?? 0]);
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
      } else ed.setSel(nextSel);
      reveal(next);
      refocus();
    },
    [editing, wb, s, ed, reveal, refocus],
  );

  const cancel = useCallback(() => {
    setEditing(null);
    refocus();
  }, [refocus]);

  const startEdit = useCallback(
    (p: Pos, text: string | null, mode: Editing["mode"]) => {
      const cell = getCell(sheet, p.r, p.c);
      const initialText = text ?? inputOf(cell, wb.styles[cell?.style ?? 0]);
      setEditing({ r: p.r, c: p.c, text: initialText, mode });
      requestAnimationFrame(() => {
        const el = inputRef.current;
        if (!el) return;
        el.focus({ preventScroll: true });
        el.setSelectionRange(el.value.length, el.value.length);
      });
    },
    [sheet, wb.styles],
  );

  // ───── 저장 ─────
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
    return writeTo(doc.path);
  }, [writeTo, doc.path, editing, commit]);
  const saveAs = useCallback(async () => {
    const path = await pickSavePath(doc.path, "xlsx");
    if (!path) return;
    if ((await writeTo(path)) && path !== doc.path) onReopen?.(path);
  }, [doc.path, writeTo, onReopen]);

  // ───── 서식 ─────
  const style = (patch: (st: CellStyle) => CellStyle) => {
    if (editing) commit();
    ed.apply((book, sh) => applyStyle(book, sh, range, patch));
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
    refocus();
  };
  const freeze = () => {
    ed.apply((book, sh) => {
      const sheets = [...book.sheets];
      const cur = sheets[sh];
      sheets[sh] = { ...cur, freeze: cur.freeze ? undefined : sel.focus.r + sel.focus.c > 0 ? [sel.focus.r, sel.focus.c] : undefined, dirty: true };
      return { ...book, sheets };
    });
    refocus();
  };
  const borders = (kind: BorderKind) => {
    ed.apply((book, sh) => applyBorders(book, sh, range, kind));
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

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const ctrl = e.ctrlKey || e.metaKey;
    const key = e.key;
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    const stop = (fn: () => void) => {
      e.preventDefault();
      e.stopPropagation();
      fn();
    };
    if (editing) {
      if (key === "Enter" && e.altKey) return stop(() => {
        const el = e.currentTarget;
        const at = el.selectionStart;
        const text = editing.text.slice(0, at) + "\n" + editing.text.slice(el.selectionEnd);
        setEditing({ ...editing, text, pickFrom: undefined });
        requestAnimationFrame(() => el.setSelectionRange(at + 1, at + 1));
      });
      if (key === "Enter") return stop(() => commit({ dr: e.shiftKey ? -1 : 1, dc: 0 }));
      if (key === "Tab") return stop(() => commit({ dr: 0, dc: e.shiftKey ? -1 : 1 }));
      if (key === "Escape") return stop(cancel);
      if (editing.mode === "enter" && ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(key)) {
        const d = key === "ArrowUp" ? [-1, 0] : key === "ArrowDown" ? [1, 0] : key === "ArrowLeft" ? [0, -1] : [0, 1];
        return stop(() => commit({ dr: d[0], dc: d[1] }));
      }
      if (key === "F2") return stop(() => setEditing({ ...editing, mode: editing.mode === "enter" ? "edit" : "enter" }));
      return;
    }
    if (ctrl && !e.altKey) {
      const k = key.toLowerCase();
      if (k === "s") return stop(() => (e.shiftKey ? saveAs() : save()));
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
      if (key === "-" ) return stop(() => structure(!(range.c1 === 0 && range.c2 === MAX_COLS - 1) ? range.r1 === 0 && range.r2 === MAX_ROWS - 1 ? false : true : true, false));
      if (key === "+" || key === "=") {
        if (e.shiftKey || key === "+") return stop(() => structure(!(range.r1 === 0 && range.r2 === MAX_ROWS - 1), true));
      }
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
      case "Enter":
        return stop(() => move(e.shiftKey ? -1 : 1, 0, false, false));
      case "Home":
        return stop(() => {
          const p = { r: sel.focus.r, c: 0 };
          ed.setSel(e.shiftKey ? { anchor: sel.anchor, focus: p } : { anchor: p, focus: p });
          reveal(p);
        });
      case "PageDown":
      case "PageUp": {
        const rows = Math.max(1, Math.floor((view.h - HEADER_H) / 20) - 1);
        return stop(() => move(key === "PageDown" ? rows : -rows, 0, e.shiftKey, false));
      }
      case "F2":
        return stop(() => startEdit(sel.focus, null, "edit"));
      case "Delete":
      case "Backspace":
        return stop(() => {
          if (key === "Backspace") startEdit(sel.focus, "", "enter");
          else ed.apply((book, sh) => clearRange(book, sh, clipRange(range, sheet)));
        });
      case "Escape":
        return stop(() => setClip(null));
    }
  };

  /** 숨은 입력칸에 글자가 들어오면 그 칸 입력을 시작한다 (한글 조합 포함) */
  const onInput = (e: React.FormEvent<HTMLTextAreaElement>) => {
    const text = e.currentTarget.value;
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
      if (!dragging) requestAnimationFrame(() => (editing.bar ? barRef.current : inputRef.current)?.focus({ preventScroll: true }));
      return;
    }
    if (editing) commit();
    // 병합 칸을 누르면 병합 범위 전체
    let sel2 = next;
    if (kind === "cell" && next.anchor.r === next.focus.r && next.anchor.c === next.focus.c) {
      const m = mergeAt(sheet, next.focus.r, next.focus.c);
      if (m) sel2 = { anchor: { r: m.r1, c: m.c1 }, focus: { r: m.r1, c: m.c1 } };
    }
    ed.setSel(sel2);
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
    const top = HEADER_H + y - (editPos.r >= fr ? view.top : 0);
    void frozenW;
    void frozenH;
    return { left: left * zoom, top: top * zoom, minWidth: Math.max(w, 40) * zoom, minHeight: h * zoom };
  }, [geo, sheet, editPos.r, editPos.c, view, zoom]);
  const editStyle = wb.styles[getCell(sheet, editPos.r, editPos.c)?.style ?? 0];

  // 수식 입력줄 · 이름 상자
  const barText = editing ? editing.text : inputOf(focusCell, focusStyle);
  const [nameBox, setNameBox] = useState<string | null>(null);
  const shownName = nameBox ?? (range.r1 === range.r2 && range.c1 === range.c2 ? cellName(range.r1, range.c1) : rangeText(range));

  const calc = useMemo(() => new Calc(wb), [wb]);
  const cond = useMemo(() => (sheet.conditional?.length ? new CondEval(sheet, s, calc) : null), [sheet, s, calc]);

  // 데이터 유효성 목록: 고른 칸에 ▾ 단추, 누르면 고를 값들
  const validation = !editing ? sheet.validations?.find((v) => v.kind === "list" && v.ranges.some((rg) => sel.focus.r >= rg.r1 && sel.focus.r <= rg.r2 && sel.focus.c >= rg.c1 && sel.focus.c <= rg.c2)) : undefined;
  const [listOpen, setListOpen] = useState(false);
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
        setPrinting(true);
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
        ...(cellMenu.kind !== "col" ? [{ label: "행 삽입", run: () => structure(true, true) }, { label: "행 삭제", run: () => structure(true, false) }] : []),
        ...(cellMenu.kind !== "row" ? [{ label: "열 삽입", run: () => structure(false, true) }, { label: "열 삭제", run: () => structure(false, false) }] : []),
        { label: "내용 지우기", run: () => ed.apply((book, sh) => clearRange(book, sh, clipRange(range, sheet))) },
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

  return (
    <ViewerShell
      layout="fill"
      bar={
        <div className="ribbon" onMouseDown={(e) => (e.target as HTMLElement).tagName !== "SELECT" && (e.target as HTMLElement).tagName !== "INPUT" && e.preventDefault()}>
          {tool("저장 (Ctrl+S)", <Save size={16} />, save, { active: ed.modified })}
          {tool("다른 이름으로 저장 (Ctrl+Shift+S)", <SaveAll size={16} />, saveAs)}
          {tool("되돌리기 (Ctrl+Z)", <Undo2 size={16} />, ed.undo, { disabled: !ed.canUndo })}
          {tool("다시 실행 (Ctrl+Y)", <Redo2 size={16} />, ed.redo, { disabled: !ed.canRedo })}
          <span className="ribbon__sep" />
          <select className="ribbon__select" title="글꼴" aria-label="글꼴" value={focusStyle?.font.name ?? ""} onChange={(e) => font({ name: e.target.value })}>
            {!SHEET_FONTS.includes(focusStyle?.font.name ?? "") && <option value={focusStyle?.font.name ?? ""}>{focusStyle?.font.name}</option>}
            {SHEET_FONTS.map((f) => (
              <option key={f} value={f}>
                {f}
              </option>
            ))}
          </select>
          <select className="ribbon__select ribbon__size" title="글자 크기" aria-label="글자 크기" value={focusStyle?.font.size ?? 11} onChange={(e) => font({ size: Number(e.target.value) })}>
            {!SHEET_SIZES.includes(focusStyle?.font.size ?? 11) && <option value={focusStyle?.font.size}>{focusStyle?.font.size}</option>}
            {SHEET_SIZES.map((v) => (
              <option key={v} value={v}>
                {v}
              </option>
            ))}
          </select>
          {tool("진하게 (Ctrl+B)", <Bold size={16} />, () => font({ bold: !focusStyle?.font.bold }), { on: !!focusStyle?.font.bold })}
          {tool("기울임 (Ctrl+I)", <Italic size={16} />, () => font({ italic: !focusStyle?.font.italic }), { on: !!focusStyle?.font.italic })}
          {tool("밑줄 (Ctrl+U)", <Underline size={16} />, () => font({ underline: focusStyle?.font.underline ? undefined : "single" }), { on: !!focusStyle?.font.underline })}
          {tool("취소선", <Strikethrough size={16} />, () => font({ strike: !focusStyle?.font.strike }), { on: !!focusStyle?.font.strike })}
          <label className="ribbon__color" title="글자 색">
            <span style={{ borderColor: focusStyle?.font.color ?? "#000000" }}>가</span>
            <input type="color" value={focusStyle?.font.color ?? "#000000"} onChange={(e) => font({ color: e.target.value.toUpperCase() })} />
          </label>
          <label className="ribbon__color" title="채우기 색">
            <span className="ribbon__fill" style={{ borderColor: focusStyle?.fill ?? "#FFFF00" }}>
              ▧
            </span>
            <input type="color" value={focusStyle?.fill ?? "#FFFF00"} onChange={(e) => style((st) => ({ ...st, fill: e.target.value.toUpperCase() }))} />
          </label>
          {tool("채우기 없음", <span className="ribbon__text">⊘</span>, () => style((st) => ({ ...st, fill: undefined })))}
          <span className="ribbon__sep" />
          {tool("왼쪽 맞춤", <AlignLeft size={16} />, () => style((st) => ({ ...st, hAlign: st.hAlign === "left" ? undefined : "left" })), { on: focusStyle?.hAlign === "left" })}
          {tool("가운데 맞춤", <AlignCenter size={16} />, () => style((st) => ({ ...st, hAlign: st.hAlign === "center" ? undefined : "center" })), { on: focusStyle?.hAlign === "center" })}
          {tool("오른쪽 맞춤", <AlignRight size={16} />, () => style((st) => ({ ...st, hAlign: st.hAlign === "right" ? undefined : "right" })), { on: focusStyle?.hAlign === "right" })}
          {tool("위쪽 맞춤", <ArrowUpToLine size={16} />, () => style((st) => ({ ...st, vAlign: "top" })), { on: focusStyle?.vAlign === "top" })}
          {tool("세로 가운데 맞춤", <FoldVertical size={16} />, () => style((st) => ({ ...st, vAlign: "center" })), { on: focusStyle?.vAlign === "center" })}
          {tool("아래쪽 맞춤", <ArrowDownToLine size={16} />, () => style((st) => ({ ...st, vAlign: undefined })), { on: !focusStyle?.vAlign || focusStyle.vAlign === "bottom" })}
          {tool("자동 줄 바꿈", <WrapText size={16} />, () => style((st) => ({ ...st, wrap: !st.wrap || undefined })), { on: !!focusStyle?.wrap })}
          {tool("병합하고 가운데 맞춤", <Merge size={16} />, toggleMerge, { on: merged })}
          <span className="ribbon__sep" />
          <select
            className="ribbon__select"
            title="표시 형식"
            aria-label="표시 형식"
            value={fmtOption ? fmtOption.code : "__custom"}
            onChange={(e) => style((st) => ({ ...st, numFmt: e.target.value }))}
          >
            {!fmtOption && <option value="__custom">사용자 지정</option>}
            {NUMBER_FORMATS.map((f) => (
              <option key={f.code} value={f.code}>
                {f.label}
              </option>
            ))}
          </select>
          {tool("쉼표 스타일", <span className="ribbon__text">,</span>, () => style((st) => ({ ...st, numFmt: "#,##0" })))}
          {tool("백분율", <span className="ribbon__text">%</span>, () => style((st) => ({ ...st, numFmt: "0%" })))}
          {tool("자릿수 늘림", <span className="ribbon__text">.0+</span>, () => style((st) => ({ ...st, numFmt: changeDecimals(st.numFmt, 1) })))}
          {tool("자릿수 줄임", <span className="ribbon__text">.0−</span>, () => style((st) => ({ ...st, numFmt: changeDecimals(st.numFmt, -1) })))}
          <span className="ribbon__sep" />
          <select className="ribbon__select" title="테두리" aria-label="테두리" value="" onChange={(e) => e.target.value && borders(e.target.value as BorderKind)}>
            <option value="">테두리</option>
            <option value="all">모든 테두리</option>
            <option value="outside">바깥쪽 테두리</option>
            <option value="thickOutside">굵은 바깥쪽 테두리</option>
            <option value="bottom">아래쪽 테두리</option>
            <option value="thickBottom">굵은 아래쪽 테두리</option>
            <option value="top">위쪽 테두리</option>
            <option value="left">왼쪽 테두리</option>
            <option value="right">오른쪽 테두리</option>
            <option value="none">테두리 없음</option>
          </select>
          <span className="ribbon__sep" />
          {tool("행 삽입", <span className="ribbon__icon2"><Rows3 size={15} /><Plus size={10} /></span>, () => structure(true, true))}
          {tool("행 삭제", <span className="ribbon__icon2"><Rows3 size={15} /><Minus size={10} /></span>, () => structure(true, false))}
          {tool("열 삽입", <span className="ribbon__icon2"><Columns3 size={15} /><Plus size={10} /></span>, () => structure(false, true))}
          {tool("열 삭제", <span className="ribbon__icon2"><Columns3 size={15} /><Minus size={10} /></span>, () => structure(false, false))}
          {tool("자동 합계 (Alt+=)", <Sigma size={16} />, autoSum)}
          {tool("오름차순 정렬", <ArrowDownAZ size={16} />, () => sortSelection(false))}
          {tool("내림차순 정렬", <ArrowDownZA size={16} />, () => sortSelection(true))}
          {tool("하이퍼링크 (Ctrl+K)", <Link2 size={16} />, () => setLinkDialog({ url: currentLink?.url ?? "https://" }), { on: !!currentLink })}
          {tool("인쇄 (Ctrl+P)", <Printer size={16} />, () => setPrinting(true), { disabled: printing })}
          {tool("찾기 (Ctrl+F) · 바꾸기 (Ctrl+H)", <Search size={16} />, () => setFind({ replace: false, query: find?.query ?? "", with: find?.with ?? "", matchCase: false, all: false, at: 0 }))}
          {tool(sheet.freeze ? "틀 고정 취소" : "틀 고정 (고른 칸 위 · 왼쪽)", <PanelTopClose size={16} />, freeze, { on: !!sheet.freeze })}
          {tool("눈금선", <Grid2x2 size={16} />, () => ed.apply((book, sh) => { const sheets = [...book.sheets]; sheets[sh] = { ...sheets[sh], showGrid: !sheets[sh].showGrid, dirty: true }; return { ...book, sheets }; }), { on: sheet.showGrid })}
          {notice && <span className="viewer__bar-note">{notice}</span>}
          <span className="viewer__bar-spacer" />
          <select className="ribbon__select" title="확대/축소" aria-label="확대/축소" value={Math.round(zoom * 100)} onChange={(e) => setZoom(Number(e.target.value) / 100)}>
            {ZOOMS.map((z) => (
              <option key={z} value={z}>
                {z}%
              </option>
            ))}
          </select>
        </div>
      }
    >
      <div className="sheet-view" data-link={currentLink?.url ?? ""}>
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
          <span className="sheet-formula__fx">fx</span>
          <input
            ref={barRef}
            className="sheet-formula__input"
            aria-label="수식 입력줄"
            value={barText}
            onFocus={() => {
              if (!editing) setEditing({ r: sel.focus.r, c: sel.focus.c, text: barText, mode: "edit", bar: true });
              else setEditing({ ...editing, bar: true, mode: "edit" });
            }}
            onChange={(e) => setEditing({ ...(editing ?? { r: sel.focus.r, c: sel.focus.c, mode: "edit" }), text: e.target.value, bar: true, pickFrom: undefined, pick: null })}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "Enter" && !e.altKey) {
                e.preventDefault();
                commit({ dr: 1, dc: 0 });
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
        <div className="sheet-grid" onPaste={onPasteEvent}>
          <SheetGrid
            wb={wb}
            sheet={sheet}
            sheetIndex={s}
            sel={sel}
            geo={geo}
            zoom={zoom}
            pickRange={editing?.pick ?? null}
            cond={cond}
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
            onScroll={setView}
            scrollRef={scrollRef}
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
          {clip?.sheet === s && <ClipMarquee geo={geo} range={clip.clip.from} view={view} zoom={zoom} />}
          <textarea
            ref={inputRef}
            className={`sheet-editor${editing && !editing.bar ? " is-editing" : ""}`}
            style={{ ...editBox, ...(editing && !editing.bar ? { ...fontCss(editStyle, wb.defaultFont.name), fontSize: `${(editStyle?.font.size ?? 11) * PT_TO_PX * zoom}px`, textAlign: (editStyle?.hAlign === "center" || editStyle?.hAlign === "right" ? editStyle.hAlign : "left") as CSSProperties["textAlign"] } : {}) }}
            value={editing && !editing.bar ? editing.text : ""}
            spellCheck={false}
            aria-label="셀 입력"
            onChange={onInput}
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
        </div>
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
        {printing && <PrintSheet wb={wb} sheet={sheet} sheetIndex={s} onDone={() => setPrinting(false)} />}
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
            <div className="sheet-menu" style={{ left: menu.x, top: menu.y - 90 }} onMouseDown={(e) => e.stopPropagation()}>
              <button
                onClick={() => {
                  setRenaming({ k: menu.k, text: wb.sheets[menu.k].name });
                  setMenu(null);
                }}
              >
                이름 바꾸기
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

function rangeText(rg: { r1: number; c1: number; r2: number; c2: number }): string {
  const rows = rg.r2 - rg.r1 + 1;
  const cols = rg.c2 - rg.c1 + 1;
  if (rg.r1 === 0 && rg.r2 === MAX_ROWS - 1 && rg.c1 === 0 && rg.c2 === MAX_COLS - 1) return "전체";
  if (rg.r1 === 0 && rg.r2 === MAX_ROWS - 1) return `${cols}C`;
  if (rg.c1 === 0 && rg.c2 === MAX_COLS - 1) return `${rows}R`;
  return `${rows}R x ${cols}C`;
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
  const top = (HEADER_H + y - (range.r1 >= fr ? view.top : 0)) * zoom;
  return <div className="sheet-marquee" style={{ left, top, width: w * zoom, height: h * zoom }} />;
}

export { toScalar, quoteSheet };
