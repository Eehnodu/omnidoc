import { useEffect, useState } from "react";
import { readTextDocument } from "../api/document";
import { TextContent } from "../types/document";

type State =
  | { status: "loading" }
  | { status: "ready"; content: TextContent }
  | { status: "error"; message: string };

export function useTextContent(path: string): State {
  const [state, setState] = useState<State>({ status: "loading" });

  useEffect(() => {
    let cancelled = false;
    setState({ status: "loading" });
    readTextDocument(path)
      .then((content) => !cancelled && setState({ status: "ready", content }))
      .catch((e) => !cancelled && setState({ status: "error", message: String(e) }));
    return () => {
      cancelled = true;
    };
  }, [path]);

  return state;
}
