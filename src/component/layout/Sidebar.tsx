import { X } from "lucide-react";
import FormatTile from "../common/FormatTile";
import { RecentDocument } from "../../hooks/useRecentDocuments";
import { parentDir } from "../../lib/format";

interface Props {
  open: boolean;
  items: RecentDocument[];
  activePath: string | null;
  onSelect: (path: string) => void;
  onRemove: (path: string) => void;
  onClear: () => void;
}

export default function Sidebar({ open, items, activePath, onSelect, onRemove, onClear }: Props) {
  // 접혀도 DOM에 남겨 두고 너비만 줄여서 스르륵 접히게 한다. 접힌 동안은 inert로 포커스를 막는다.
  return (
    <aside className={`sidebar${open ? "" : " is-collapsed"}`} inert={!open}>
      <div className="sidebar__inner">
        <div className="sidebar__header">
          <span>최근 문서</span>
          {items.length > 0 && (
            <button className="link-button" onClick={onClear}>
              모두 지우기
            </button>
          )}
        </div>

        {items.length === 0 ? (
          <p className="sidebar__empty">열어 본 문서가 여기에 쌓입니다.</p>
        ) : (
          <ul className="recent-list">
            {items.map((item) => (
              <li key={item.path}>
                <div
                  className={`recent-item${item.path === activePath ? " is-active" : ""}`}
                  role="button"
                  tabIndex={0}
                  onClick={() => onSelect(item.path)}
                  onKeyDown={(e) => e.key === "Enter" && onSelect(item.path)}
                  title={item.path}
                >
                  <FormatTile format={item.format} />
                  <span className="recent-item__text">
                    <span className="recent-item__name">{item.name}</span>
                    <span className="recent-item__path">{parentDir(item.path)}</span>
                  </span>
                  <button
                    className="icon-button icon-button--ghost recent-item__remove"
                    onClick={(e) => {
                      e.stopPropagation();
                      onRemove(item.path);
                    }}
                    title="목록에서 빼기"
                  >
                    <X size={14} />
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </aside>
  );
}
