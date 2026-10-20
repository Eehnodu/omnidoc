import { useEffect, useRef, useState } from "react";
import { Table2 } from "lucide-react";
import { insertTable, tableAt, tableCommand, TableCommand } from "./table";
import { Editor } from "./useEditor";

const MAX_ROWS = 10;
const MAX_COLS = 10;

const COMMANDS: { cmd: TableCommand; label: string; needsCells?: boolean }[] = [
  { cmd: "rowAbove", label: "위에 줄 추가" },
  { cmd: "rowBelow", label: "아래에 줄 추가" },
  { cmd: "colLeft", label: "왼쪽에 칸 추가" },
  { cmd: "colRight", label: "오른쪽에 칸 추가" },
  { cmd: "deleteRow", label: "줄 지우기" },
  { cmd: "deleteCol", label: "칸 지우기" },
  { cmd: "merge", label: "셀 합치기 (선택한 칸들)", needsCells: true },
  { cmd: "split", label: "셀 나누기" },
  { cmd: "deleteTable", label: "표 지우기" },
];

/** [입력] > 표: 칸을 골라 표 만들기, 커서가 든 표의 줄 · 칸 · 셀 명령 */
export default function TableMenu({ editor, refocus }: { editor: Editor; refocus: () => void }) {
  const [open, setOpen] = useState(false);
  const [hover, setHover] = useState<[number, number]>([0, 0]);
  const ref = useRef<HTMLDivElement>(null);
  const sel = editor.sel;
  const inTable = !!(sel && tableAt(editor.doc, sel.focus.path));
  const cellsSelected = !!(sel && inTable && tableAt(editor.doc, sel.anchor.path) && sel.anchor.path !== sel.focus.path);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [open]);

  const run = (fn: Parameters<Editor["apply"]>[0]) => {
    setOpen(false);
    editor.apply(fn);
    refocus();
  };

  return (
    <div className="menu" ref={ref}>
      <button
        type="button"
        className={`ribbon__tool${open ? " is-on" : ""}`}
        title="표"
        aria-label="표"
        aria-expanded={open}
        disabled={!sel}
        onClick={() => setOpen((v) => !v)}
      >
        <Table2 size={16} />
      </button>
      {open && (
        <div className="menu__panel">
          <div className="menu__title">표 만들기 {hover[0] > 0 ? `${hover[0]} × ${hover[1]}` : ""}</div>
          <div className="table-picker" onMouseLeave={() => setHover([0, 0])}>
            {Array.from({ length: MAX_ROWS }, (_, r) =>
              Array.from({ length: MAX_COLS }, (_, c) => (
                <button
                  key={`${r}-${c}`}
                  type="button"
                  className={`table-picker__cell${r < hover[0] && c < hover[1] ? " is-on" : ""}`}
                  aria-label={`${r + 1}줄 ${c + 1}칸 표`}
                  onMouseEnter={() => setHover([r + 1, c + 1])}
                  onClick={() => run((d, s) => insertTable(d, s, r + 1, c + 1))}
                />
              )),
            )}
          </div>
          <div className="menu__sep" />
          {COMMANDS.map(({ cmd, label, needsCells }) => (
            <button
              key={cmd}
              type="button"
              className="menu__item"
              disabled={!inTable || (needsCells && !cellsSelected)}
              onClick={() => run((d, s) => tableCommand(d, s, cmd))}
            >
              {label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
