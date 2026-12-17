import { ReactNode, useEffect, useState } from "react";
import {
  AlignCenter,
  AlignJustify,
  AlignLeft,
  AlignRight,
  Bold,
  Eraser,
  FileText,
  Highlighter,
  ImagePlus,
  MessageSquareQuote,
  Italic,
  Link2,
  IndentDecrease,
  IndentIncrease,
  List,
  ListOrdered,
  Minus,
  Pilcrow,
  Plus,
  Redo2,
  Save,
  SaveAll,
  SeparatorHorizontal,
  Strikethrough,
  Type,
  Underline,
  Undo2,
} from "lucide-react";
import { CharStyle, ParaStyle } from "../../../../types/flow";
import { CharDialog, FONTS, LinkDialog, looksSerif, PageDialog, ParaDialog } from "./Dialogs";
import { applyCharStyle, applyLink, applyMark, applyParaStyle, currentCharStyle, currentParaStyle, insertNote, isCollapsed, linkAt, pageBreak, sectionOf, setPage } from "./model";
import { Editor } from "./useEditor";
import TableMenu from "./TableMenu";
import { insertPicture } from "./objects";
import { changeListLevel, listKind, toggleList } from "./lists";
import { loadImage, pickImagePath } from "../../../../api/document";

interface Props {
  editor: Editor;
  onSave: () => void;
  onSaveAs: () => void;
  /** 버튼을 누른 뒤 입력창으로 초점을 돌려 커서 · 선택을 이어 간다 */
  refocus: () => void;
}

const SIZES = [8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 32, 36, 48, 72];
const LINE_SPACINGS = [100, 130, 160, 180, 200, 250, 300];
/** Word 배수 줄 간격 (%: 100 = 1줄) */
const LINE_MULTIPLES = [100, 115, 150, 200, 250, 300];
/** 글머리표를 켤 때 내어쓰기 폭 (HWPUNIT) */

/** 한컴독스 리본의 [편집] 탭에 해당하는 도구: 저장 · 되돌리기 · 글자 모양 · 문단 모양 */
export default function EditRibbon({ editor, onSave, onSaveAs, refocus }: Props) {
  const sel = editor.sel;
  const [dialog, setDialog] = useState<"char" | "para" | "page" | "link" | null>(null);
  // 형광펜 색 (한글 기본 노랑)
  const [markColor, setMarkColor] = useState("#FFFF00");
  // 한글과 같은 단축키: Alt+L 글자 모양, Alt+T 문단 모양
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // F7: 편집 용지
      if (e.key === "F7" && !e.altKey && !e.ctrlKey) {
        e.preventDefault();
        setDialog("page");
        return;
      }
      // Ctrl+K: 하이퍼링크
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.code === "KeyK") {
        e.preventDefault();
        setDialog("link");
        return;
      }
      if (!e.altKey || e.ctrlKey || e.metaKey) return;
      const k = e.key.toLowerCase();
      if (k === "l" || k === "t") {
        e.preventDefault();
        setDialog(k === "l" ? "char" : "para");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const base = sel ? currentCharStyle(editor.doc, sel) : undefined;
  // 커서만 둔 채 고른 모양(다음에 칠 글자)까지 합쳐 보여 준다
  const char = base && { ...base, ...editor.pending };
  const para = sel ? currentParaStyle(editor.doc, sel) : undefined;

  const setChar = (patch: Partial<CharStyle>) => {
    if (sel && isCollapsed(sel)) editor.setPending({ ...editor.pending, ...patch });
    else editor.apply((d, s) => applyCharStyle(d, s, patch));
    refocus();
  };
  const setPara = (patch: Partial<ParaStyle>) => {
    editor.apply((d, s) => applyParaStyle(d, s, patch));
    refocus();
  };
  const size = char?.size ?? 10;
  const step = (dir: 1 | -1) => {
    const next = dir > 0 ? SIZES.find((s) => s > size) ?? size + 2 : [...SIZES].reverse().find((s) => s < size) ?? Math.max(1, size - 1);
    setChar({ size: next });
  };
  // Word 문서는 "1.15줄"처럼 배수로, 한글 문서는 %로
  const multiple = para?.lineSpacing.kind === "multiple";
  const spacing = para?.lineSpacing.kind === "percent" || multiple ? para!.lineSpacing.value : null;
  const choices = multiple ? LINE_MULTIPLES : LINE_SPACINGS;
  const spacingLabel = (v: number) => (multiple ? `${(v / 100).toFixed(v % 100 === 0 ? 1 : 2)}줄` : `${v}%`);
  const face = char?.fonts[char.fonts.length - 1] ?? "";

  const kind = listKind(editor.doc, para);
  const list = (k: "bullet" | "number") => {
    editor.apply((d, s) => toggleList(d, s, k));
    refocus();
  };
  const level = (delta: 1 | -1) => {
    editor.apply((d, s) => changeListLevel(d, s, delta) ?? { doc: d, sel: s });
    refocus();
  };

  return (
    <>
      <div
        className="ribbon"
        onMouseDown={(e) => {
          const tag = (e.target as HTMLElement).tagName;
          if (tag !== "SELECT" && tag !== "INPUT" && tag !== "OPTION") e.preventDefault();
        }}
      >
        <Tool label="저장 (Ctrl+S)" onClick={onSave} active={editor.modified}>
          <Save size={16} />
        </Tool>
        <Tool label="다른 이름 · 다른 형식으로 저장 (Ctrl+Shift+S)" onClick={onSaveAs}>
          <SaveAll size={16} />
        </Tool>
        <Tool label="되돌리기 (Ctrl+Z)" onClick={editor.undo} disabled={!editor.canUndo}>
          <Undo2 size={16} />
        </Tool>
        <Tool label="다시 실행 (Ctrl+Y)" onClick={editor.redo} disabled={!editor.canRedo}>
          <Redo2 size={16} />
        </Tool>
        <span className="ribbon__sep" />

        <select
          className="ribbon__select ribbon__font"
          aria-label="글꼴"
          title="글꼴"
          value={FONTS.includes(face) ? face : ""}
          disabled={!sel}
          onChange={(e) => setChar({ fonts: [e.target.value], serif: looksSerif(e.target.value) })}
        >
          {!FONTS.includes(face) && <option value="">{face || "글꼴"}</option>}
          {FONTS.map((f) => (
            <option key={f} value={f}>
              {f}
            </option>
          ))}
        </select>
        <Tool label="글자 크기 줄이기" onClick={() => step(-1)} disabled={!sel}>
          <Minus size={14} />
        </Tool>
        <select
          className="ribbon__select ribbon__size"
          aria-label="글자 크기"
          value={SIZES.includes(size) ? size : ""}
          disabled={!sel}
          onChange={(e) => setChar({ size: Number(e.target.value) })}
        >
          {!SIZES.includes(size) && <option value="">{size}</option>}
          {SIZES.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
        <Tool label="글자 크기 키우기" onClick={() => step(1)} disabled={!sel}>
          <Plus size={14} />
        </Tool>
        <Tool label="진하게 (Ctrl+B)" pressed={char?.bold} onClick={() => setChar({ bold: !char?.bold })} disabled={!sel}>
          <Bold size={16} />
        </Tool>
        <Tool label="기울임 (Ctrl+I)" pressed={char?.italic} onClick={() => setChar({ italic: !char?.italic })} disabled={!sel}>
          <Italic size={16} />
        </Tool>
        <Tool label="밑줄 (Ctrl+U)" pressed={char?.underline} onClick={() => setChar({ underline: !char?.underline })} disabled={!sel}>
          <Underline size={16} />
        </Tool>
        <Tool label="취소선" pressed={char?.strike} onClick={() => setChar({ strike: !char?.strike })} disabled={!sel}>
          <Strikethrough size={16} />
        </Tool>
        <label className="ribbon__color" title="글자 색">
          <span style={{ borderBottomColor: char?.color ?? "#000000" }}>가</span>
          <input type="color" value={char?.color ?? "#000000"} disabled={!sel} onChange={(e) => setChar({ color: e.target.value.toUpperCase() })} />
        </label>
        <Tool
          label="형광펜 (고른 글자에 칠하기)"
          onClick={() => {
            editor.apply((d, s) => applyMark(d, s, markColor));
            refocus();
          }}
          disabled={!sel || isCollapsed(sel)}
        >
          <Highlighter size={16} style={{ color: markColor === "#FFFF00" ? undefined : markColor }} />
        </Tool>
        <label className="ribbon__color" title="형광펜 색">
          <span style={{ borderBottomColor: markColor }}>펜</span>
          <input
            type="color"
            value={markColor.toLowerCase()}
            onChange={(e) => {
              const color = e.target.value.toUpperCase();
              setMarkColor(color);
              if (sel && !isCollapsed(sel)) editor.apply((d, s) => applyMark(d, s, color));
            }}
          />
        </label>
        <Tool
          label="형광펜 지우기"
          onClick={() => {
            editor.apply((d, s) => applyMark(d, s, null));
            refocus();
          }}
          disabled={!sel || isCollapsed(sel)}
        >
          <Eraser size={16} />
        </Tool>
        <Tool label="글자 모양 (Alt+L)" onClick={() => setDialog("char")} disabled={!char}>
          <Type size={16} />
        </Tool>
        <span className="ribbon__sep" />

        {(
          [
            ["left", "왼쪽 정렬", <AlignLeft size={16} key="l" />],
            ["center", "가운데 정렬", <AlignCenter size={16} key="c" />],
            ["right", "오른쪽 정렬", <AlignRight size={16} key="r" />],
            ["justify", "양쪽 정렬", <AlignJustify size={16} key="j" />],
          ] as [ParaStyle["align"], string, ReactNode][]
        ).map(([align, label, icon]) => (
          <Tool key={align} label={label} pressed={para?.align === align} onClick={() => setPara({ align })} disabled={!sel}>
            {icon}
          </Tool>
        ))}
        <select
          className="ribbon__select"
          aria-label="줄 간격"
          title="줄 간격"
          value={spacing != null && choices.includes(spacing) ? spacing : ""}
          disabled={!sel}
          onChange={(e) => setPara({ lineSpacing: { kind: multiple ? "multiple" : "percent", value: Number(e.target.value) } })}
        >
          {(spacing == null || !choices.includes(spacing)) && <option value="">{spacing != null ? spacingLabel(spacing) : "줄 간격"}</option>}
          {choices.map((v) => (
            <option key={v} value={v}>
              {spacingLabel(v)}
            </option>
          ))}
        </select>
        <Tool label="글머리표" pressed={kind === "bullet"} onClick={() => list("bullet")} disabled={!sel}>
          <List size={16} />
        </Tool>
        <Tool label="문단 번호" pressed={kind === "number"} onClick={() => list("number")} disabled={!sel}>
          <ListOrdered size={16} />
        </Tool>
        <Tool label="한 수준 감소 (Shift+Tab)" onClick={() => level(-1)} disabled={!para?.list}>
          <IndentDecrease size={16} />
        </Tool>
        <Tool label="한 수준 증가 (Tab)" onClick={() => level(1)} disabled={!para?.list}>
          <IndentIncrease size={16} />
        </Tool>
        <Tool label="문단 모양 (Alt+T)" onClick={() => setDialog("para")} disabled={!para}>
          <Pilcrow size={16} />
        </Tool>
        <span className="ribbon__sep" />
        <Tool label="편집 용지 (F7)" onClick={() => setDialog("page")} disabled={!sel}>
          <FileText size={16} />
        </Tool>
        <TableMenu editor={editor} refocus={refocus} />
        <Tool
          label="쪽 나누기 (Ctrl+Enter)"
          disabled={!sel}
          onClick={() => {
            editor.apply(pageBreak);
            refocus();
          }}
        >
          <SeparatorHorizontal size={16} />
        </Tool>
        <Tool
          label="각주 (Ctrl+N, N)"
          disabled={!sel}
          onClick={() => {
            editor.apply((d, s) => insertNote(d, s));
            refocus();
          }}
        >
          <MessageSquareQuote size={16} />
        </Tool>
        <Tool label="하이퍼링크 (Ctrl+K)" disabled={!sel} onClick={() => setDialog("link")}>
          <Link2 size={16} />
        </Tool>
        <Tool
          label="그림 넣기"
          disabled={!sel}
          onClick={async () => {
            const path = await pickImagePath();
            if (!path) return refocus();
            try {
              const image = await loadImage(path);
              editor.apply((d, s) => insertPicture(d, s, { value: image.image, width: image.width, height: image.height }));
            } catch (e) {
              window.alert(String(e));
            }
            refocus();
          }}
        >
          <ImagePlus size={16} />
        </Tool>
      </div>

      {dialog === "char" && char && (
        <CharDialog
          style={char}
          onClose={() => {
            setDialog(null);
            refocus();
          }}
          onApply={(patch) => {
            setDialog(null);
            if (Object.keys(patch).length) setChar(patch);
            else refocus();
          }}
        />
      )}
      {dialog === "page" && sel && (
        <PageDialog
          page={editor.doc.sections[sectionOf(sel.focus.path)]?.page ?? editor.doc.sections[0].page}
          onClose={() => {
            setDialog(null);
            refocus();
          }}
          onApply={(page) => {
            setDialog(null);
            editor.apply((d, s) => setPage(d, s, page));
            refocus();
          }}
        />
      )}
      {dialog === "link" && sel && (
        <LinkDialog
          url={linkAt(editor.doc, sel)}
          onClose={() => {
            setDialog(null);
            refocus();
          }}
          onApply={(url) => {
            setDialog(null);
            editor.apply((d, s) => applyLink(d, s, url));
            refocus();
          }}
        />
      )}
      {dialog === "para" && para && (
        <ParaDialog
          style={para}
          onClose={() => {
            setDialog(null);
            refocus();
          }}
          onApply={(patch) => {
            setDialog(null);
            if (Object.keys(patch).length) setPara(patch);
            else refocus();
          }}
        />
      )}
    </>
  );
}

function Tool({
  label,
  onClick,
  pressed,
  disabled,
  active,
  children,
}: {
  label: string;
  onClick: () => void;
  pressed?: boolean;
  disabled?: boolean;
  active?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className={`ribbon__tool${pressed ? " is-on" : ""}${active ? " is-active" : ""}`}
      title={label}
      aria-label={label}
      aria-pressed={pressed}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </button>
  );
}
