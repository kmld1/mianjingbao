import { config as loadDotenv } from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

/** .env.local 优先于 .env，与 Next.js 运行时加载顺序一致；process.env 由 dotenv 语义天然最高优先。 */
export function resolveLocalEnvPaths(appDir: string = DEFAULT_APP_DIR): string[] {
  return [path.join(appDir, ".env.local"), path.join(appDir, ".env")];
}

export function loadLocalEnv(appDir?: string): void {
  loadDotenv({ path: resolveLocalEnvPaths(appDir), quiet: true });
}
