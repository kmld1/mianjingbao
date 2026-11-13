import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
      "@mianjingbao/ai": fileURLToPath(new URL("../../packages/ai/src", import.meta.url)),
    },
  },
  server: {
    fs: {
      allow: ["../.."],
    },
  },
  test: {
    env: { RUST_LOG: "info", DATABASE_PROVIDER: "sqlite", NEXT_TELEMETRY_DISABLED: "1" },
    environment: "node",
    include: ["src/**/*.test.ts", "scripts/**/*.test.ts", "../../packages/*/src/**/*.test.ts"],
    exclude: ["**/node_modules/**"],
  },
});
