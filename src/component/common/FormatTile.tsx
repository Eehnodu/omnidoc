import { CSSProperties } from "react";
import { FORMAT_META } from "../../lib/format";
import { Format } from "../../types/document";

interface Props {
  format: Format;
  size?: "sm" | "md" | "lg";
}

/** 포맷 색으로 칠한 작은 파일 모양 타일. 목록 · 배지에 같이 쓴다. */
export default function FormatTile({ format, size = "md" }: Props) {
  const meta = FORMAT_META[format];
  return (
    <span
      className={`format-tile format-tile--${size}`}
      style={{ "--format-color": meta.color } as CSSProperties}
      aria-label={meta.label}
    >
      {meta.label}
    </span>
  );
}
