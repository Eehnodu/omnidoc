import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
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

// https://vite.dev/config/
export default defineConfig(() => ({
  plugins: [react(), pdfjsAssets()],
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
