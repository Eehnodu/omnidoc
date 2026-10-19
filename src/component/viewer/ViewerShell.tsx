import { ReactNode } from "react";
import { AlertTriangle, Loader2 } from "lucide-react";

interface Props {
  /** 뷰어 상단 옵션 바. 없으면 바를 그리지 않는다. */
  bar?: ReactNode;
  children: ReactNode;
  /** 종이처럼 가운데 놓을지(문서), 꽉 채울지(표) */
  layout?: "paper" | "fill";
}

export default function ViewerShell({ bar, children, layout = "paper" }: Props) {
  return (
    <div className="viewer">
      {bar && <div className="viewer__bar">{bar}</div>}
      <div className={`viewer__body viewer__body--${layout}`}>{children}</div>
    </div>
  );
}

export function ViewerLoading() {
  return (
    <div className="viewer-message">
      <Loader2 className="spin" size={22} />
      <span>불러오는 중…</span>
    </div>
  );
}

export function ViewerError({ message }: { message: string }) {
  return (
    <div className="viewer-message viewer-message--error">
      <AlertTriangle size={22} />
      <span>{message}</span>
    </div>
  );
}

interface ToggleProps {
  pressed: boolean;
  onChange: (next: boolean) => void;
  icon: ReactNode;
  children: ReactNode;
}

export function ToggleButton({ pressed, onChange, icon, children }: ToggleProps) {
  return (
    <button
      className={`chip${pressed ? " is-on" : ""}`}
      aria-pressed={pressed}
      onClick={() => onChange(!pressed)}
    >
      {icon}
      {children}
    </button>
  );
}

interface SegmentedProps<T extends string> {
  value: T;
  options: { value: T; label: string; icon?: ReactNode }[];
  onChange: (value: T) => void;
}

export function Segmented<T extends string>({ value, options, onChange }: SegmentedProps<T>) {
  return (
    <div className="segmented" role="tablist">
      {options.map((o) => (
        <button
          key={o.value}
          role="tab"
          aria-selected={o.value === value}
          className={o.value === value ? "is-on" : ""}
          onClick={() => onChange(o.value)}
        >
          {o.icon}
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function LoadMore({
  shown,
  total,
  unit,
  onMore,
}: {
  shown: number;
  total: number;
  unit: string;
  onMore: () => void;
}) {
  if (shown >= total) return null;
  return (
    <div className="load-more">
      <span>
        {total.toLocaleString("ko-KR")}
        {unit} 중 {shown.toLocaleString("ko-KR")}
        {unit} 표시
      </span>
      <button className="button" onClick={onMore}>
        더 보기
      </button>
    </div>
  );
}
