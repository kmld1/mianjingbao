import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@libsql/client";
import { resolveDbConfig } from "../src/lib/server/db-config";
import { loadLocalEnv } from "../src/lib/server/env-paths";

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);

async function main() {
  loadLocalEnv();
  const config = resolveDbConfig();
  const dataDir = process.env.MIANJINGBAO_DATA_DIR?.trim()
    ? path.resolve(appDir, process.env.MIANJINGBAO_DATA_DIR.trim()) : path.join(appDir, "data");
  fs.mkdirSync(path.dirname(config.databasePath), { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });
  const keyPath = path.join(dataDir, "secrets.key");
  if (!fs.existsSync(keyPath)) fs.writeFileSync(keyPath, crypto.randomBytes(32), { mode: 0o600, flag: "wx" });
  const prismaCli = path.join(path.dirname(require.resolve("prisma/package.json")), "build", "index.js");
  for (const args of [["generate"], ["migrate", "deploy"]]) {
    execFileSync(process.execPath, [prismaCli, ...args], { cwd: appDir, stdio: "inherit", env: { ...process.env, RUST_LOG: "info" } });
  }
  execFileSync(process.execPath, [require.resolve("tsx/cli"), "prisma/seed.ts"], { cwd: appDir, stdio: "inherit", env: process.env });
  const db = createClient({ url: config.url });
  try {
    const result = await db.execute("PRAGMA integrity_check");
    if (result.rows[0]?.integrity_check !== "ok") throw new Error("本地数据库完整性检查失败");
  } finally { db.close(); }
  console.log("本地开发资料库初始化完成。运行 npm run dev，在设置中配置模型。");
}
main().catch(error => { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; });
