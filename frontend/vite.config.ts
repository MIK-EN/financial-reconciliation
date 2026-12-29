import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// E2E runs a second backend; avoid adding @types/node for one variable.
declare const process: { env: Record<string, string | undefined> };

export default defineConfig({
  cacheDir: process.env.API_URL ? "node_modules/.vite-e2e" : "node_modules/.vite",
  plugins: [react()],
  build: {
    // The CSP has no `data:` for fonts: even a small font subset must stay a file.
    assetsInlineLimit: (file: string) => (/\.woff2?$/.test(file) ? false : undefined),
  },
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    proxy: {
      "/api": {
        target: process.env.API_URL ?? "http://127.0.0.1:8000",
        changeOrigin: false,
      },
    },
  },
});
