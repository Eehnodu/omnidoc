import { useState } from "react";
import { LoadMore } from "./ViewerShell";

const PAGE = 3000;

interface Props {
  lines: string[];
  wrap: boolean;
  lineNumbers: boolean;
  mono?: boolean;
}

/** 줄 번호가 붙은 텍스트 본문. 긴 파일은 PAGE 줄씩 나눠 그린다. */
export default function TextLines({ lines, wrap, lineNumbers, mono = false }: Props) {
  const [shown, setShown] = useState(PAGE);
  const visible = lines.slice(0, shown);

  return (
    <>
      <div
        className={[
          "text-lines",
          wrap ? "is-wrap" : "",
          lineNumbers ? "has-numbers" : "",
          mono ? "is-mono" : "",
        ].join(" ")}
        style={{ ["--ln-digits" as string]: String(lines.length).length }}
      >
        {visible.map((line, i) => (
          <div className="text-line" key={i}>
            {lineNumbers && <span className="text-line__no">{i + 1}</span>}
            <span className="text-line__text">{line || "​"}</span>
          </div>
        ))}
      </div>
      <LoadMore shown={visible.length} total={lines.length} unit="줄" onMore={() => setShown((n) => n + PAGE)} />
    </>
  );
}

export function splitLines(text: string): string[] {
  return text.split(/\r\n|\r|\n/);
}
