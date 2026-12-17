import { ArrowRightLeft, FilePlus2, FileUp, FolderOpen, Presentation } from "lucide-react";
import FormatTile from "../common/FormatTile";
import { FORMAT_GROUPS } from "../../lib/format";

export default function EmptyState({ onOpen, onNew, onNewSlides, onConvert }: { onOpen: () => void; onNew?: () => void; onNewSlides?: () => void; onConvert?: () => void }) {
  return (
    <div className="empty">
      <div className="empty__drop">
        <div className="empty__icon">
          <FileUp size={28} strokeWidth={1.75} />
        </div>
        <h1 className="empty__title">문서를 여기로 끌어다 놓으세요</h1>
        <p className="empty__subtitle">한글 · 오피스 · PDF 문서를 프로그램 설치 없이 바로 엽니다.</p>
        <div className="empty__actions">
          <button className="button button--primary button--lg" onClick={onOpen}>
            <FolderOpen size={18} />
            파일 열기
          </button>
          {onNew && (
            <button className="button button--lg" onClick={onNew}>
              <FilePlus2 size={18} />새 통합 문서
            </button>
          )}
          {onNewSlides && (
            <button className="button button--lg" onClick={onNewSlides}>
              <Presentation size={18} />새 프레젠테이션
            </button>
          )}
          {onConvert && (
            <button className="button button--lg" onClick={onConvert}>
              <ArrowRightLeft size={18} />
              여러 파일 PDF로
            </button>
          )}
        </div>
        <p className="empty__hint">
          <kbd>Ctrl</kbd> + <kbd>O</kbd> 열기 · <kbd>Ctrl</kbd> + <kbd>N</kbd> 새 통합 문서
        </p>
      </div>

      <div className="empty__formats">
        {FORMAT_GROUPS.map((group) => (
          <div key={group.title} className="format-group">
            <span className="format-group__title">{group.title}</span>
            <div className="format-group__tiles">
              {group.formats.map((f) => (
                <FormatTile key={f} format={f} />
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
