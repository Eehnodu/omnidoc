import { useMemo } from "react";
import { readTextDocument } from "../api/document";
import { TextContent } from "../types/document";
import { useLoaded } from "./useLoaded";

type State =
  | { status: "loading" }
  | { status: "ready"; content: TextContent }
  | { status: "error"; message: string };

export function useTextContent(path: string): State {
  const state = useLoaded(readTextDocument, path);
  // 뷰어들이 이 값을 effect 의존성으로 쓰므로 렌더마다 새 객체를 만들지 않는다
  return useMemo(
    () => (state.status === "ready" ? { status: "ready", content: state.value } : state),
    [state],
  );
}
