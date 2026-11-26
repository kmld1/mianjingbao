import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// M1 骨架：前端只构建纯静态资源，由 Tauri 加载；生产环境不启动任何 HTTP 服务。
const host = process.env.TAURI_DEV_HOST;

export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host ? { protocol: "ws", host, port: 1421 } : undefined,
    watch: { ignored: ["**/src-tauri/**", "**/release/**", "**/stage/**", "**/node_modules/**"] },
  },
  build: {
    target: "es2022",
    sourcemap: false,
  },
});