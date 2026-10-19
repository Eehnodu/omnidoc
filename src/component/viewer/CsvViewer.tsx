import { useEffect, useMemo, useState } from "react";
import { Rows3 } from "lucide-react";
import Papa from "papaparse";
import { useTextContent } from "../../hooks/useTextContent";
import { formatNumber } from "../../lib/format";
import { DocumentInfo } from "../../types/document";
import ViewerShell, { LoadMore, ToggleButton, ViewerError, ViewerLoading } from "./ViewerShell";

const PAGE = 1000;

const DELIMITER_LABEL: Record<string, string> = {
  ",": "쉼표",
  "\t": "탭",
  ";": "세미콜론",
  "|": "세로선",
};

/** 0 → A, 25 → Z, 26 → AA */
function columnName(index: number): string {
  let name = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  }
  return name;
}

const NUMERIC = /^[-+]?(\d{1,3}(,\d{3})+|\d+)(\.\d+)?%?$/;

interface Props {
  doc: DocumentInfo;
  onStatus: (details: string[]) => void;
}

export default function CsvViewer({ doc, onStatus }: Props) {
  const state = useTextContent(doc.path);
  const [firstRowHeader, setFirstRowHeader] = useState(true);
  const [shown, setShown] = useState(PAGE);

  const parsed = useMemo(() => {
    if (state.status !== "ready") return null;
    const result = Papa.parse<string[]>(state.content.text, { skipEmptyLines: "greedy" });
    const columns = result.data.reduce((max, row) => Math.max(max, row.length), 0);
    return { rows: result.data, columns, delimiter: result.meta.delimiter };
  }, [state]);

  const header = firstRowHeader && parsed ? parsed.rows[0] : null;
  const body = parsed ? (firstRowHeader ? parsed.rows.slice(1) : parsed.rows) : [];

  useEffect(() => {
    if (state.status !== "ready" || !parsed) return;
    onStatus([
      state.content.encoding,
      `${formatNumber(body.length)}행 × ${formatNumber(parsed.columns)}열`,
      `구분자: ${DELIMITER_LABEL[parsed.delimiter] ?? parsed.delimiter}`,
    ]);
  }, [state, parsed, body.length, onStatus]);

  if (state.status === "loading") return <ViewerLoading />;
  if (state.status === "error") return <ViewerError message={state.message} />;
  if (!parsed) return null;

  const columnIndexes = Array.from({ length: parsed.columns }, (_, i) => i);
  const visible = body.slice(0, shown);

  return (
    <ViewerShell
      layout="fill"
      bar={
        <ToggleButton
          pressed={firstRowHeader}
          onChange={setFirstRowHeader}
          icon={<Rows3 size={15} />}
        >
          첫 행을 머리글로
        </ToggleButton>
      }
    >
      <div className="sheet">
        <table className="sheet__table">
          <thead>
            <tr className="sheet__letters">
              <th className="sheet__corner" />
              {columnIndexes.map((c) => (
                <th key={c}>{columnName(c)}</th>
              ))}
            </tr>
            {header && (
              <tr className="sheet__header">
                <th className="sheet__rowno" />
                {columnIndexes.map((c) => (
                  <th key={c} title={header[c]}>
                    {header[c]}
                  </th>
                ))}
              </tr>
            )}
          </thead>
          <tbody>
            {visible.map((row, r) => (
              <tr key={r}>
                <th className="sheet__rowno">{r + 1}</th>
                {columnIndexes.map((c) => {
                  const value = row[c] ?? "";
                  return (
                    <td
                      key={c}
                      title={value.length > 40 ? value : undefined}
                      className={NUMERIC.test(value.trim()) ? "is-number" : undefined}
                    >
                      {value}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
        <LoadMore shown={visible.length} total={body.length} unit="행" onMore={() => setShown((n) => n + PAGE)} />
      </div>
    </ViewerShell>
  );
}
