import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@libsql/client";
import { resolveDbConfig } from "../src/lib/server/db-config";
import { loadLocalEnv } from "../src/lib/server/env-paths";
import { createBackup } from "../src/lib/server/backup-service";

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function resolveDataDir(): string {
  const override = process.env.MIANJINGBAO_DATA_DIR?.trim();
  return override ? path.resolve(APP_DIR, override) : path.join(APP_DIR, "data");
}

function resolveBackupsDir(dataDir: string): string {
  const override = process.env.MIANJINGBAO_BACKUP_DIR?.trim();
  return override ? path.resolve(APP_DIR, override) : path.join(dataDir, "backups");
}

async function main() {
  loadLocalEnv();
  const config = resolveDbConfig();
  const dataDir = resolveDataDir();
  const backupsDir = resolveBackupsDir(dataDir);
  fs.mkdirSync(backupsDir, { recursive: true });
  const client = createClient({ url: config.url });
  try {
    const { file, meta } = await createBackup(client, {
      backupsDir,
      databaseProvider: config.provider,
      reportsDir: path.join(dataDir, "reports"),
    });
    console.log(`备份完成: ${file}`);
    console.log(`sha256: ${meta.sha256}`);
    console.log(`migrations: ${meta.migrationNames.length} (${meta.migrationHash})`);
    console.log("");
    console.log("提示：该备份包含 AES 加密后的 AI Provider Secret，解密依赖 data/secrets.key。");
    console.log("跨机器恢复时需要同时迁移 secrets.key，或恢复后重新配置 Provider API Key。");
  } catch (err) {
    console.error("备份失败:", err instanceof Error ? err.message : String(err));
    process.exit(1);
  } finally {
    client.close();
  }
}

main().catch((err) => {
  console.error("备份失败:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
