import { ArrowRightLeft, FolderOpen, PanelLeft } from "lucide-react";
import BrandMark from "../common/BrandMark";
import FormatTile from "../common/FormatTile";
import WindowControls from "./WindowControls";
import UpdateButton from "./UpdateButton";
import { DocumentInfo } from "../../types/document";

interface Props {
  doc: DocumentInfo | null;
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  onOpen: () => void;
  /** 여러 파일 변환 창 */
  onConvert: () => void;
  /** 업데이트로 앱이 꺼지기 전, 저장하지 않은 고침을 버려도 되는지 묻는다 */
  confirmLeave: () => Promise<boolean>;
}

/**
 * 창 제목 표시줄을 겸하는 툴바.
 * 버튼이 아닌 곳은 data-tauri-drag-region으로 창을 끌거나 더블클릭으로 최대화한다.
 * (속성은 눌린 요소 자신에만 적용되므로 글자 · 타일에도 붙인다)
 */
export default function Toolbar({ doc, sidebarOpen, onToggleSidebar, onOpen, onConvert, confirmLeave }: Props) {
  return (
    <header className="toolbar" data-tauri-drag-region>
      <div className="toolbar__brand" data-tauri-drag-region>
        <BrandMark size={18} />
        <span className="toolbar__name" data-tauri-drag-region>
          omnidoc
        </span>
        <button
          className="icon-button"
          onClick={onToggleSidebar}
          aria-pressed={sidebarOpen}
          title={sidebarOpen ? "사이드바 접기" : "사이드바 펼치기"}
        >
          <PanelLeft size={17} />
        </button>
        <button className="button button--primary button--sm" onClick={onOpen} title="열기 (Ctrl+O)">
          <FolderOpen size={15} />
          열기
        </button>
        <button className="button button--sm" onClick={onConvert} title="여러 파일을 PDF · Word · 한글 · 글 · 그림으로 바꾸기">
          <ArrowRightLeft size={15} />
          변환
        </button>
      </div>

      <div className="toolbar__doc" data-tauri-drag-region>
        {doc && (
          <>
            <FormatTile format={doc.format} size="sm" />
            <span className="toolbar__title" title={doc.path} data-tauri-drag-region>
              {doc.name}
            </span>
          </>
        )}
      </div>

      <div className="toolbar__end" data-tauri-drag-region>
        <UpdateButton confirmLeave={confirmLeave} />
        <WindowControls />
      </div>
    </header>
  );
}
