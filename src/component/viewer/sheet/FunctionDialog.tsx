import { useMemo, useState } from "react";
import { CATALOG, CATEGORIES, Category, FunctionInfo, syntaxOf } from "./formula/catalog";

/** 함수 마법사: 범주 · 검색으로 함수를 골라 넣는다 */
export default function FunctionDialog({ onInsert, onClose, initialCategory }: { onInsert: (fn: FunctionInfo) => void; onClose: () => void; initialCategory?: Category }) {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<Category | "모두">(initialCategory ?? "모두");
  const list = useMemo(() => {
    const q = query.trim().toUpperCase();
    const word = query.trim();
    // 이름이 맞는 것 먼저, 설명에서 찾으면 앞쪽에 나오는 것 먼저
    const score = (f: FunctionInfo) => (!q ? 0 : f.name.startsWith(q) ? 0 : f.name.includes(q) ? 1 : 2 + f.desc.indexOf(word) / 100);
    return CATALOG.filter((f) => (category === "모두" || f.category === category) && (!q || f.name.includes(q) || f.desc.includes(word)))
      .map((f, i) => ({ f, k: score(f) + i / 1e6 }))
      .sort((a, b) => a.k - b.k)
      .map((x) => x.f);
  }, [query, category]);
  const [picked, setPicked] = useState<FunctionInfo | null>(null);
  const current = picked && list.includes(picked) ? picked : list[0] ?? null;
  return (
    <div className="sheet-menu-backdrop sheet-dialog-backdrop" onMouseDown={onClose}>
      <div className="sheet-dialog sheet-fn" role="dialog" aria-label="함수 삽입" onMouseDown={(e) => e.stopPropagation()} onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") onClose();
        if (e.key === "Enter" && current) onInsert(current);
      }}>
        <div className="sheet-dialog__title">함수 삽입</div>
        <div className="sheet-fn__search">
          <input autoFocus placeholder="함수 이름이나 하려는 일 (예: 합계, VLOOKUP)" value={query} onChange={(e) => setQuery(e.target.value)} />
          <select value={category} onChange={(e) => setCategory(e.target.value as Category | "모두")}>
            <option value="모두">모두</option>
            {CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </div>
        <div className="sheet-fn__list" role="listbox">
          {list.map((f) => (
            <button key={f.name} role="option" aria-selected={f === current} className={f === current ? "is-on" : ""} onClick={() => setPicked(f)} onDoubleClick={() => onInsert(f)}>
              {f.name}
            </button>
          ))}
          {!list.length && <span className="sheet-fn__empty">맞는 함수가 없어요</span>}
        </div>
        {current && (
          <div className="sheet-fn__info">
            <code>{syntaxOf(current)}</code>
            <p>{current.desc}</p>
          </div>
        )}
        <div className="sheet-dialog__buttons">
          <button onClick={onClose}>취소</button>
          <button className="is-primary" disabled={!current} onClick={() => current && onInsert(current)}>
            확인
          </button>
        </div>
      </div>
    </div>
  );
}
