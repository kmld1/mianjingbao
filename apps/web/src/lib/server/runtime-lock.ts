import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveDbConfig } from "@/lib/server/db-config";
import { cleanupRuntimeLock, writeRuntimeLock } from "@/lib/server/backup-service";

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

function getDataDir(): string {
  const override = process.env.MIANJINGBAO_DATA_DIR;
  return override && override.trim() ? path.resolve(APP_DIR, override.trim()) : path.join(APP_DIR, "data");
}

export function initRuntimeLock(): void {
  try {
    const config = resolveDbConfig();
    writeRuntimeLock(getDataDir(), config.databasePath ?? config.url, "0.1.0");
  } catch (err) {
    console.error("[runtime-lock] 写入失败（restore 保护将不可用）:", err instanceof Error ? err.message : String(err));
  }
  process.on("exit", () => {
    cleanupRuntimeLock(getDataDir(), process.pid);
  });
}
