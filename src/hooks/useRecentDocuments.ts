import { useCallback, useState } from "react";
import { DocumentInfo } from "../types/document";

const STORAGE_KEY = "omnidoc.recent";
const MAX_ITEMS = 20;

export interface RecentDocument extends DocumentInfo {
  openedAt: number;
}

function load(): RecentDocument[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as RecentDocument[]) : [];
  } catch {
    return [];
  }
}

function save(items: RecentDocument[]) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
  } catch {
    // 저장 공간을 못 쓰는 환경이면 이번 실행 동안만 유지한다.
  }
}

export function useRecentDocuments() {
  const [items, setItems] = useState<RecentDocument[]>(load);

  const update = useCallback((fn: (prev: RecentDocument[]) => RecentDocument[]) => {
    setItems((prev) => {
      const next = fn(prev);
      save(next);
      return next;
    });
  }, []);

  const add = useCallback(
    (doc: DocumentInfo) =>
      update((prev) =>
        [{ ...doc, openedAt: Date.now() }, ...prev.filter((d) => d.path !== doc.path)].slice(
          0,
          MAX_ITEMS,
        ),
      ),
    [update],
  );

  const remove = useCallback(
    (path: string) => update((prev) => prev.filter((d) => d.path !== path)),
    [update],
  );

  const clear = useCallback(() => update(() => []), [update]);

  return { items, add, remove, clear };
}
