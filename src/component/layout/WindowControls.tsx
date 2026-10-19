import { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";

/** 기본 제목 표시줄을 끈 대신 그리는 최소화 · 최대화 · 닫기 버튼 (Windows 스타일). */
export default function WindowControls() {
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    const win = getCurrentWindow();
    const sync = () => win.isMaximized().then(setMaximized).catch(() => {});
    sync();
    const unlisten = win.onResized(sync);
    return () => {
      unlisten.then((fn) => fn());
    };
  }, []);

  const win = getCurrentWindow();

  return (
    <div className="window-controls">
      <button onClick={() => win.minimize()} title="최소화" aria-label="최소화">
        <svg width="10" height="10" viewBox="0 0 10 10">
          <path d="M0 5h10" stroke="currentColor" />
        </svg>
      </button>
      <button
        onClick={() => win.toggleMaximize()}
        title={maximized ? "이전 크기로" : "최대화"}
        aria-label={maximized ? "이전 크기로" : "최대화"}
      >
        {maximized ? (
          <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
            <path d="M2.5 0.5h7v7M0.5 2.5h7v7h-7z" stroke="currentColor" />
          </svg>
        ) : (
          <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
            <rect x="0.5" y="0.5" width="9" height="9" stroke="currentColor" />
          </svg>
        )}
      </button>
      <button
        className="window-controls__close"
        onClick={() => win.close()}
        title="닫기"
        aria-label="닫기"
      >
        <svg width="10" height="10" viewBox="0 0 10 10">
          <path d="M0 0l10 10M10 0L0 10" stroke="currentColor" />
        </svg>
      </button>
    </div>
  );
}
