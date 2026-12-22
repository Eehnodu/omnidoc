import { CSSProperties } from "react";
import { ArrowRight, ArrowRightLeft, FilePlus2, FileUp, FolderOpen, Presentation } from "lucide-react";
import FormatTile from "../common/FormatTile";
import { FORMAT_GROUPS } from "../../lib/format";
import { ConvertTarget, targetOf } from "../convert/targets";

/** 자주 쓰는 변환 바로 가기: 원본 타일 (글자 · 색) → 바꿀 형식 */
const QUICK: { from: string; color: string; to: ConvertTarget }[] = [
  { from: "HWP", color: "#1592C9", to: "pdf" },
  { from: "HWP", color: "#1592C9", to: "docx" },
  { from: "DOCX", color: "#2B5CB8", to: "hwp" },
  { from: "PDF", color: "#D63B3B", to: "docx" },
  { from: "PDF", color: "#D63B3B", to: "jpg" },
  { from: "XLSX", color: "#1E7B47", to: "csv" },
];

const tile = (label: string, color: string) => (
  <span className="format-tile format-tile--sm" style={{ "--format-color": color } as CSSProperties}>
    {label}
  </span>
);

export default function EmptyState({ onOpen, onNew, onNewSlides, onConvert }: { onOpen: () => void; onNew?: () => void; onNewSlides?: () => void; onConvert?: (target?: ConvertTarget) => void }) {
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
        </div>
        <p className="empty__hint">
          <kbd>Ctrl</kbd> + <kbd>O</kbd> 열기 · <kbd>Ctrl</kbd> + <kbd>N</kbd> 새 통합 문서
        </p>
      </div>

      {onConvert && (
        <div className="quick">
          <div className="quick__head">
            <span className="quick__mark">
              <ArrowRightLeft size={15} />
            </span>
            <b>파일 변환</b>
            <span>여러 파일을 한 번에 다른 형식으로</span>
            <button className="quick__all" onClick={() => onConvert()}>
              변환 창 열기
              <ArrowRight size={13} />
            </button>
          </div>
          <div className="quick__chips">
            {QUICK.map((q) => {
              const to = targetOf(q.to);
              return (
                <button key={`${q.from}-${q.to}`} className="quick__chip" onClick={() => onConvert(q.to)} title={`${q.from} → ${to.label} 변환`}>
                  {tile(q.from, q.color)}
                  <ArrowRight size={13} />
                  {tile(to.label, to.color)}
                </button>
              );
            })}
          </div>
        </div>
      )}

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
