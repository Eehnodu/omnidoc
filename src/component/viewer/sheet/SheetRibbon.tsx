import { ReactNode, useEffect, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";

/** 리본 단추: 누르면 run, menu가 있으면 펼침 메뉴 */
export interface RibbonItem {
  label: string;
  icon?: ReactNode;
  run?: () => void;
  on?: boolean;
  disabled?: boolean;
  menu?: (RibbonItem | "-")[];
  /** 큰 단추 (아이콘 위, 글자 아래) */
  big?: boolean;
  /** 마우스를 올리면 보이는 설명 (없으면 label) */
  title?: string;
  /** 저장하지 않은 고침 표시 점 */
  dot?: boolean;
  /** 두 번 누르기 (서식 복사 계속 쓰기 등) */
  double?: () => void;
}

export type RibbonEntry = RibbonItem | { node: ReactNode };

export interface RibbonGroup {
  name: string;
  items: RibbonEntry[];
}

export interface RibbonTab {
  name: string;
  groups: RibbonGroup[];
  /** 상황에 따라 나타나는 탭 (표 디자인 등) */
  contextual?: boolean;
}

const isItem = (e: RibbonEntry): e is RibbonItem => "label" in e;

/** Excel처럼 탭이 있는 리본 (탭 이름 줄 + 고른 탭의 도구 묶음들) */
export default function SheetRibbon({ tabs, quick, right, initial = "홈" }: { tabs: RibbonTab[]; quick: ReactNode; right?: ReactNode; initial?: string }) {
  const [active, setActive] = useState(() => {
    try {
      return localStorage.getItem("omnidoc.sheetTab") ?? initial;
    } catch {
      return initial;
    }
  });
  const tab = tabs.find((t) => t.name === active) ?? tabs.find((t) => t.name === initial) ?? tabs[0];
  const choose = (name: string) => {
    setActive(name);
    try {
      localStorage.setItem("omnidoc.sheetTab", name);
    } catch {
      /* 저장 못 해도 괜찮다 */
    }
  };
  return (
    <div className="xr" onMouseDown={(e) => !["SELECT", "INPUT", "OPTION"].includes((e.target as HTMLElement).tagName) && e.preventDefault()}>
      <div className="xr__tabs" role="tablist">
        <div className="xr__quick">{quick}</div>
        {tabs.map((t) => (
          <button key={t.name} role="tab" aria-selected={t === tab} className={`xr__tab${t === tab ? " is-active" : ""}${t.contextual ? " is-contextual" : ""}`} onClick={() => choose(t.name)}>
            {t.name}
          </button>
        ))}
        <span className="xr__spacer" />
        {right}
      </div>
      <div className="xr__body" role="tabpanel" aria-label={tab.name}>
        {tab.groups.map((g) => (
          <div key={g.name} className="xr__group">
            <div className="xr__items">
              {g.items.map((item, i) => (isItem(item) ? <RibbonButton key={i} item={item} /> : <span key={i} className="xr__node">{item.node}</span>))}
            </div>
            <div className="xr__group-name">{g.name}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

function RibbonButton({ item }: { item: RibbonItem }) {
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState({ left: 0, top: 0 });
  const ref = useRef<HTMLDivElement>(null);
  // 리본은 옆으로 스크롤되므로 메뉴는 화면 기준 자리에 띄운다
  const toggle = () => {
    const rect = ref.current?.getBoundingClientRect();
    if (rect) setAt({ left: Math.min(rect.left, window.innerWidth - 200), top: rect.bottom + 2 });
    setOpen((v) => !v);
  };
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [open]);
  const click = () => {
    if (item.menu && !item.run) toggle();
    else item.run?.();
  };
  return (
    <div ref={ref} className="xr__btn-wrap">
      <button
        className={`xr__btn${item.big ? " xr__btn--big" : ""}${item.on ? " is-on" : ""}${item.dot ? " has-dot" : ""}`}
        title={item.title ?? item.label}
        aria-label={item.label}
        aria-pressed={item.on}
        disabled={item.disabled}
        onClick={click}
        onDoubleClick={item.double}
      >
        {item.icon && <span className="xr__icon">{item.icon}</span>}
        <span className="xr__label">{item.label}</span>
        {item.menu && (
          <span
            className="xr__caret"
            onClick={(e) => {
              if (!item.run) return;
              e.stopPropagation();
              toggle();
            }}
          >
            <ChevronDown size={11} />
          </span>
        )}
      </button>
      {open && item.menu && (
        <div className="xr__menu" role="menu" style={{ left: at.left, top: at.top }}>
          {item.menu.map((m, i) =>
            m === "-" ? (
              <span key={i} className="xr__menu-sep" />
            ) : m.disabled && !m.run ? (
              <span key={i} className="xr__menu-head">
                {m.label}
              </span>
            ) : (
              <button
                key={i}
                role="menuitem"
                disabled={m.disabled}
                className={m.on ? "is-on" : ""}
                onClick={() => {
                  setOpen(false);
                  m.run?.();
                }}
              >
                {m.icon && <span className="xr__icon">{m.icon}</span>}
                {m.label}
              </button>
            ),
          )}
        </div>
      )}
    </div>
  );
}
