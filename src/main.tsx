import React from "react";
import ReactDOM from "react-dom/client";
import { isTauri } from "@tauri-apps/api/core";
import App from "./App";
import "./styles/theme.css";

async function bootstrap() {
  // 일반 브라우저에서 `npm run dev`로 열면 Tauri 백엔드가 없으니 샘플 응답으로 대신한다.
  if (import.meta.env.DEV && !isTauri()) {
    const { installMockTauri } = await import("./dev/mockTauri");
    installMockTauri();
  }

  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
}

bootstrap();
