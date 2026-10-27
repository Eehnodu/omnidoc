/** 삽입 › 아이콘: 선 아이콘 모음(Lucide, ISC 라이선스)에서 골라 SVG 그림으로 넣는다 */
import { useMemo, useRef, useState } from "react";
import { icons } from "lucide-react";
import { Dialog } from "./DataDialogs";

const CATEGORIES: { label: string; words: string[] }[] = [
  { label: "화살표", words: ["arrow", "chevron", "move", "corner", "undo", "redo", "refresh", "rotate", "repeat", "shuffle"] },
  { label: "사람", words: ["user", "person", "baby", "contact", "hand", "smile", "frown", "accessibility"] },
  { label: "의사소통", words: ["message", "mail", "phone", "send", "inbox", "at-sign", "megaphone", "bell", "rss", "share"] },
  { label: "비즈니스", words: ["briefcase", "chart", "dollar", "euro", "wallet", "trending", "banknote", "credit", "piggy", "receipt", "store", "shopping", "presentation", "target", "badge"] },
  { label: "기술", words: ["laptop", "monitor", "cpu", "server", "smartphone", "tablet", "wifi", "database", "cloud", "hard-drive", "keyboard", "mouse", "printer", "code", "terminal", "bot", "usb", "bluetooth"] },
  { label: "교육", words: ["book", "graduation", "school", "pencil", "pen", "notebook", "library", "brain", "lightbulb", "microscope", "flask", "atom"] },
  { label: "날씨 · 자연", words: ["sun", "moon", "cloud", "umbrella", "snow", "wind", "thermometer", "tree", "leaf", "flower", "sprout", "mountain", "waves", "droplet", "flame", "zap"] },
  { label: "교통 · 장소", words: ["car", "bus", "plane", "train", "bike", "ship", "truck", "map", "navigation", "home", "building", "hospital", "landmark", "tent", "globe"] },
  { label: "기호", words: ["check", "x", "plus", "minus", "circle-alert", "info", "help", "star", "heart", "flag", "bookmark", "shield", "lock", "key", "award", "trophy"] },
  { label: "파일 · 사무", words: ["file", "folder", "clipboard", "calendar", "clock", "paperclip", "archive", "scissors", "stamp", "sticky"] },
  { label: "음식", words: ["coffee", "pizza", "apple", "cake", "cookie", "utensils", "wine", "beer", "cup", "egg", "fish", "carrot", "cherry", "grape"] },
  { label: "운동 · 놀이", words: ["dumbbell", "bike", "trophy", "gamepad", "dice", "puzzle", "music", "headphones", "camera", "film", "palette", "brush"] },
];

const NAMES = Object.keys(icons);
const kebab = (n: string) => n.replace(/([a-z0-9])([A-Z])/g, "$1-$2").replace(/([A-Z])([A-Z][a-z])/g, "$1-$2").toLowerCase();

/** SVG 그림 → PNG data URL (대체 그림) */
export function svgToPng(svg: string, w: number, h: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const c = document.createElement("canvas");
      c.width = Math.round(w * 2);
      c.height = Math.round(h * 2);
      const ctx = c.getContext("2d");
      if (!ctx) return reject(new Error("캔버스를 만들 수 없습니다"));
      ctx.drawImage(img, 0, 0, c.width, c.height);
      resolve(c.toDataURL("image/png"));
    };
    img.onerror = () => reject(new Error("SVG 를 그릴 수 없습니다"));
    img.src = `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(svg)))}`;
  });
}

export const svgDataUrl = (svg: string) => `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(svg)))}`;

/** SVG 색 바꾸기 (선 · 채우기 색을 모두 한 색으로, none 은 그대로) */
export function recolorSvg(svgUrl: string, color: string): string {
  const text = decodeURIComponent(escape(atob(svgUrl.slice(svgUrl.indexOf(",") + 1))));
  const out = text.replace(/(stroke|fill)="(?!none)[^"]*"/g, `$1="${color}"`).replace(/(stroke|fill):\s*(?!none)[^;"]+/g, `$1:${color}`);
  return svgDataUrl(out);
}

export function IconDialog({ onInsert, onClose }: { onInsert: (icons: { svg: string; name: string }[]) => void; onClose: () => void }) {
  const [cat, setCat] = useState(0);
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [color, setColor] = useState("#000000");
  const holder = useRef<HTMLDivElement>(null);
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = NAMES.filter((n) => {
      const k = kebab(n);
      if (q) return k.includes(q) || n.toLowerCase().includes(q);
      return CATEGORIES[cat].words.some((w) => k === w || k.startsWith(`${w}-`) || k.endsWith(`-${w}`));
    });
    return list.slice(0, 240);
  }, [cat, query]);
  const insert = (list = picked) => {
    const out: { svg: string; name: string }[] = [];
    for (const name of list) {
      const el = holder.current?.querySelector(`[data-icon="${name}"] svg`);
      if (!el) continue;
      const clone = el.cloneNode(true) as SVGElement;
      clone.setAttribute("width", "96");
      clone.setAttribute("height", "96");
      clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
      clone.removeAttribute("class");
      out.push({ svg: clone.outerHTML.replace(/currentColor/g, color), name: kebab(name) });
    }
    onInsert(out);
  };
  return (
    <Dialog
      title="아이콘 삽입"
      className="sheet-icons"
      onClose={onClose}
      onOk={() => insert()}
      okLabel={picked.length > 1 ? `삽입 (${picked.length})` : "삽입"}
      okDisabled={!picked.length}
      extra={
        <label className="sheet-check">
          색 <input type="color" value={color} onChange={(e) => setColor(e.target.value)} />
        </label>
      }
    >
      <div className="sheet-icons__body">
        <nav className="sheet-smartart__cats">
          {CATEGORIES.map((c, i) => (
            <button key={c.label} className={!query && cat === i ? "is-on" : ""} onClick={() => (setCat(i), setQuery(""))}>
              {c.label}
            </button>
          ))}
        </nav>
        <div className="sheet-icons__main">
          <input placeholder="검색 (영어: arrow, user, chart …)" value={query} onChange={(e) => setQuery(e.target.value)} />
          <div ref={holder} className="sheet-icons__grid" role="listbox" aria-label="아이콘">
            {shown.map((n) => {
              const Icon = icons[n as keyof typeof icons];
              const on = picked.includes(n);
              return (
                <button key={n} data-icon={n} role="option" aria-selected={on} title={kebab(n)} className={on ? "is-on" : ""} onClick={() => setPicked((p) => (on ? p.filter((x) => x !== n) : [...p, n]))} onDoubleClick={() => insert([n])}>
                  <Icon size={28} strokeWidth={1.75} color={color} />
                </button>
              );
            })}
            {!shown.length && <span className="sheet-dialog__hint">맞는 아이콘이 없습니다.</span>}
          </div>
          <span className="sheet-dialog__hint">여러 개를 골라 한 번에 넣을 수 있습니다. 넣은 아이콘은 SVG 로 저장되어 Excel 에서도 깨끗하게 보입니다.</span>
        </div>
      </div>
    </Dialog>
  );
}
