import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveDbConfig } from "../src/lib/server/db-config";
import { loadLocalEnv } from "../src/lib/server/env-paths";
import { restoreBackup } from "../src/lib/server/backup-service";

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function resolveDataDir(): string {
  const override = process.env.MIANJINGBAO_DATA_DIR?.trim();
  return override ? path.resolve(APP_DIR, override) : path.join(APP_DIR, "data");
}

function resolveBackupsDir(dataDir: string): string {
  const override = process.env.MIANJINGBAO_BACKUP_DIR?.trim();
  return override ? path.resolve(APP_DIR, override) : path.join(dataDir, "backups");
}

function usage(): never {
  console.error("用法: npm run restore -- <备份文件.db> --yes");
  console.error("恢复前必须停止面经宝服务。--yes 为强制确认参数。");
  process.exit(2);
}

async function main() {
  const args = process.argv.slice(2);
  if (!args.includes("--yes")) usage();
  const backupFile = args.filter((arg) => arg !== "--yes")[0];
  if (!backupFile) usage();

  loadLocalEnv();
  const config = resolveDbConfig();
  if (!config.databasePath) throw new Error("备份恢复仅支持本地 SQLite 数据库");
  const dataDir = resolveDataDir();
  const report = await restoreBackup(backupFile, {
    databasePath: config.databasePath,
    backupsDir: resolveBackupsDir(dataDir),
    dataDir,
    confirmed: true,
  });

  console.log(`恢复完成 (migrationCase=${report.migrationCase})`);
  console.log(`恢复文件: ${backupFile}`);
  console.log(`恢复后 sha256: ${report.restoredSha256}`);
  if (report.safetyBackupFile) {
    console.log(`恢复前自动备份: ${report.safetyBackupFile}`);
  }
  if (report.migrationCase === "backup_older") {
    console.log("提示：备份的 migration 少于当前应用，恢复后请运行 npm run db:migrate。");
  }
  if (report.removedRuntimeLock) {
    console.log("已清理过期 runtime.lock。");
  }
}

main().catch((err) => {
  console.error("恢复失败:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
