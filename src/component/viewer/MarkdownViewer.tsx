import { useEffect, useMemo, useState } from "react";
import { Code, Eye } from "lucide-react";
import Markdown, { Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useTextContent } from "../../hooks/useTextContent";
import { formatNumber } from "../../lib/format";
import { DocumentInfo } from "../../types/document";
import TextLines, { splitLines } from "./TextLines";
import ViewerShell, { Segmented, ViewerError, ViewerLoading } from "./ViewerShell";

type Mode = "render" | "source";

// 앱 창 안에서 링크를 따라가지 않고, 웹 주소만 기본 브라우저로 연다.
const components: Components = {
  a: ({ href, children }) => (
    <a
      href={href}
      onClick={(e) => {
        e.preventDefault();
        if (href && /^https?:\/\//.test(href)) openUrl(href);
      }}
    >
      {children}
    </a>
  ),
};

interface Props {
  doc: DocumentInfo;
  onStatus: (details: string[]) => void;
}

export default function MarkdownViewer({ doc, onStatus }: Props) {
  const state = useTextContent(doc.path);
  const [mode, setMode] = useState<Mode>("render");

  const lines = useMemo(
    () => (state.status === "ready" ? splitLines(state.content.text) : []),
    [state],
  );

  useEffect(() => {
    if (state.status !== "ready") return;
    onStatus([
      state.content.encoding,
      `${formatNumber(lines.length)}줄`,
      `${formatNumber(state.content.text.length)}자`,
    ]);
  }, [state, lines, onStatus]);

  if (state.status === "loading") return <ViewerLoading />;
  if (state.status === "error") return <ViewerError message={state.message} />;

  return (
    <ViewerShell
      bar={
        <Segmented<Mode>
          value={mode}
          onChange={setMode}
          options={[
            { value: "render", label: "보기", icon: <Eye size={15} /> },
            { value: "source", label: "원문", icon: <Code size={15} /> },
          ]}
        />
      }
    >
      {mode === "render" ? (
        <article className="paper markdown">
          <Markdown remarkPlugins={[remarkGfm]} components={components}>
            {state.content.text}
          </Markdown>
        </article>
      ) : (
        <article className="paper paper--text">
          <TextLines lines={lines} wrap lineNumbers mono />
        </article>
      )}
    </ViewerShell>
  );
}
