/** 앱 아이콘(src-tauri/icons/source.svg)을 단순화한 로고. */
export default function BrandMark({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden="true">
      <defs>
        <linearGradient id="brand-bg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#5B7CFA" />
          <stop offset="1" stopColor="#3346C9" />
        </linearGradient>
      </defs>
      <rect width="64" height="64" rx="15" fill="url(#brand-bg)" />
      <path d="M19 12h19l9 9v31a3 3 0 0 1-3 3H19a3 3 0 0 1-3-3V15a3 3 0 0 1 3-3z" fill="#fff" />
      <path d="M38 12v6a3 3 0 0 0 3 3h6z" fill="#C9D3FF" />
      <rect x="22" y="27" width="20" height="4" rx="2" fill="#1592C9" />
      <rect x="22" y="34" width="15" height="4" rx="2" fill="#1E7B47" />
      <rect x="22" y="41" width="18" height="4" rx="2" fill="#C9472A" />
    </svg>
  );
}
