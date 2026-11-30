import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
// @ts-expect-error type error without @types/node package
import process from "node:process";
const host = process.env.TAURI_DEV_HOST;

// pdf.js 가 쓰는 CMap · 표준 글꼴: 개발 중엔 node_modules 에서 내주고, 빌드하면 pdfjs/ 아래로 복사한다
const PDFJS_DIRS = ["cmaps", "standard_fonts"];
function pdfjsAssets() {
  const root = join(process.cwd(), "node_modules", "pdfjs-dist");
  return {
    name: "omnidoc-pdfjs-assets",
    configureServer(server: { middlewares: { use: (fn: (req: { url?: string }, res: { setHeader: (k: string, v: string) => void; end: (b: Buffer) => void }, next: () => void) => void) => void } }) {
      server.middlewares.use((req, res, next) => {
        const m = /^\/pdfjs\/(cmaps|standard_fonts)\/([^/?]+)/.exec(req.url ?? "");
        if (!m) return next();
        try {
          const body = readFileSync(join(root, m[1], decodeURIComponent(m[2])));
          res.setHeader("Content-Type", "application/octet-stream");
          res.end(body);
        } catch {
          next();
        }
      });
    },
    generateBundle(this: { emitFile: (f: { type: "asset"; fileName: string; source: Uint8Array }) => void }) {
      for (const dir of PDFJS_DIRS) {
        for (const name of readdirSync(join(root, dir))) {
          this.emitFile({ type: "asset", fileName: `pdfjs/${dir}/${name}`, source: readFileSync(join(root, dir, name)) });
        }
      }
    },
  };
}

/** 브라우저 미리보기 (가짜 Tauri) 에서 "저장" 한 파일을 test_file/private/mock-saved/ 에 쓴다 — 저장 결과를 실제 Office 로 열어 확인하는 용도. 개발 서버에만 있다 */
function mockSave() {
  const dir = join(process.cwd(), "test_file", "private", "mock-saved");
  return {
    name: "omnidoc-mock-save",
    configureServer(server: { middlewares: { use: (fn: (req: NodeLikeReq, res: { statusCode: number; end: (b?: string) => void }, next: () => void) => void) => void } }) {
      server.middlewares.use((req, res, next) => {
        const m = /^\/__mock-save\?name=([^&]+)/.exec(req.url ?? "");
        if (!m || req.method !== "POST") return next();
        const name = basename(decodeURIComponent(m[1])).replace(/[^\w.\-가-힣 ]/g, "_");
        const chunks: Buffer[] = [];
        req.on("data", (c: Buffer) => chunks.push(c));
        req.on("end", () => {
          mkdirSync(dir, { recursive: true });
          writeFileSync(join(dir, name), Buffer.from(Buffer.concat(chunks).toString("utf8"), "base64"));
          res.statusCode = 204;
          res.end();
        });
      });
    },
  };
}
type NodeLikeReq = { url?: string; method?: string; on: (ev: string, fn: (c: Buffer) => void) => void };

// https://vite.dev/config/
export default defineConfig(() => ({
  plugins: [react(), pdfjsAssets(), mockSave()],
  build: { target: "es2022" },

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },
}));
