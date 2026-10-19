import { useEffect, useState } from "react";

export type Loaded<T> =
  | { status: "loading" }
  | { status: "ready"; value: T }
  | { status: "error"; message: string };

/** path가 바뀔 때마다 load(path)를 다시 부르고, 늦게 도착한 이전 결과는 버린다. */
export function useLoaded<T>(load: (path: string) => Promise<T>, path: string): Loaded<T> {
  const [state, setState] = useState<Loaded<T>>({ status: "loading" });

  useEffect(() => {
    let cancelled = false;
    setState({ status: "loading" });
    load(path)
      .then((value) => !cancelled && setState({ status: "ready", value }))
      .catch((e) => !cancelled && setState({ status: "error", message: String(e) }));
    return () => {
      cancelled = true;
    };
  }, [load, path]);

  return state;
}
