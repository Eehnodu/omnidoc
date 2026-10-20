import { ReactNode } from "react";
import {
  AlignCenter,
  AlignJustify,
  AlignLeft,
  AlignRight,
  Bold,
  Italic,
  Minus,
  Plus,
  Redo2,
  Save,
  Strikethrough,
  Underline,
  Undo2,
} from "lucide-react";
import { CharStyle, ParaStyle } from "../../../../types/flow";
import { applyCharStyle, applyParaStyle, currentCharStyle, currentParaStyle } from "./model";
import { Editor } from "./useEditor";

interface Props {
  editor: Editor;
  onSave: () => void;
  /** 버튼을 누른 뒤 입력창으로 초점을 돌려 커서 · 선택을 이어 간다 */
  refocus: () => void;
}

const SIZES = [8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 32, 36, 48, 72];
const LINE_SPACINGS = [100, 130, 160, 180, 200, 250, 300];

/** 한컴독스 리본의 [편집] 탭에 해당하는 도구: 저장 · 되돌리기 · 글자 모양 · 문단 모양 */
export default function EditRibbon({ editor, onSave, refocus }: Props) {
  const sel = editor.sel;
  const char = sel ? currentCharStyle(editor.doc, sel) : undefined;
  const para = sel ? currentParaStyle(editor.doc, sel) : undefined;

  const setChar = (patch: Partial<CharStyle>) => {
    editor.apply((d, s) => applyCharStyle(d, s, patch));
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
  const spacing = para?.lineSpacing.kind === "percent" ? para.lineSpacing.value : null;

  return (
    <div className="ribbon" onMouseDown={(e) => (e.target as HTMLElement).tagName !== "SELECT" && (e.target as HTMLElement).tagName !== "INPUT" && e.preventDefault()}>
      <Tool label="저장 (Ctrl+S)" onClick={onSave} active={editor.modified}>
        <Save size={16} />
      </Tool>
      <Tool label="되돌리기 (Ctrl+Z)" onClick={editor.undo} disabled={!editor.canUndo}>
        <Undo2 size={16} />
      </Tool>
      <Tool label="다시 실행 (Ctrl+Y)" onClick={editor.redo} disabled={!editor.canRedo}>
        <Redo2 size={16} />
      </Tool>
      <span className="ribbon__sep" />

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
        value={spacing != null && LINE_SPACINGS.includes(spacing) ? spacing : ""}
        disabled={!sel}
        onChange={(e) => setPara({ lineSpacing: { kind: "percent", value: Number(e.target.value) } })}
      >
        {(spacing == null || !LINE_SPACINGS.includes(spacing)) && <option value="">{spacing != null ? `${spacing}%` : "줄 간격"}</option>}
        {LINE_SPACINGS.map((v) => (
          <option key={v} value={v}>
            {v}%
          </option>
        ))}
      </select>
    </div>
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
