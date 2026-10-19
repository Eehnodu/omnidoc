import { useEffect, useMemo, useState } from "react";
import { ListOrdered, WrapText } from "lucide-react";
import { useTextContent } from "../../hooks/useTextContent";
import { formatNumber } from "../../lib/format";
import { DocumentInfo } from "../../types/document";
import TextLines, { splitLines } from "./TextLines";
import ViewerShell, { ToggleButton, ViewerError, ViewerLoading } from "./ViewerShell";

interface Props {
  doc: DocumentInfo;
  onStatus: (details: string[]) => void;
}

export default function TextViewer({ doc, onStatus }: Props) {
  const state = useTextContent(doc.path);
  const [wrap, setWrap] = useState(true);
  const [lineNumbers, setLineNumbers] = useState(true);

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
        <>
          <ToggleButton pressed={wrap} onChange={setWrap} icon={<WrapText size={15} />}>
            줄 바꿈
          </ToggleButton>
          <ToggleButton
            pressed={lineNumbers}
            onChange={setLineNumbers}
            icon={<ListOrdered size={15} />}
          >
            줄 번호
          </ToggleButton>
        </>
      }
    >
      <article className="paper paper--text">
        <TextLines lines={lines} wrap={wrap} lineNumbers={lineNumbers} />
      </article>
    </ViewerShell>
  );
}
