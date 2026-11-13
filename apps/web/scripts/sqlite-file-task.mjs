import { createClient } from "@libsql/client";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

async function includeReportFiles(client, directory) {
  const directoryInfo = fs.lstatSync(directory, { throwIfNoEntry: false });
  if (!directoryInfo) return;
  if (!directoryInfo.isDirectory() || directoryInfo.isSymbolicLink()) throw new Error("文档文件夹无效或为链接，无法安全备份。");
  const table = await client.execute("SELECT name FROM sqlite_master WHERE type='table' AND name='ReportDocument'");
  if (!table.rows.length) return;
  const rows = await client.execute("SELECT id, markdown FROM ReportDocument WHERE status = 'active'");
  for (const row of rows.rows) {
    const id = String(row.id);
    if (!/^(interview|training|history)-[a-f0-9]{32}$/.test(id)) continue;
    const file = path.join(directory, `${id}.md`);
    const info = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!info) continue;
    if (!info.isFile() || info.isSymbolicLink() || info.size > 2 * 1024 * 1024) throw new Error("文档文件过大或无法读取，请检查后重试备份。");
    const markdown = fs.readFileSync(file, "utf8");
    if (markdown === String(row.markdown)) continue;
    await client.execute({
      sql: "UPDATE ReportDocument SET markdown = ?, revision = ?, userEditedAt = COALESCE(userEditedAt, CURRENT_TIMESTAMP) WHERE id = ?",
      args: [markdown, crypto.createHash("sha256").update(markdown).digest("hex"), id],
    });
  }
  await client.execute("PRAGMA wal_checkpoint(TRUNCATE)");
}

async function main() {
  const [databasePath, snapshotPath, reportsDir] = process.argv.slice(2);
  if (!databasePath) throw new Error("SQLite 数据库路径不能为空");

  const client = createClient({ url: `file:${databasePath}` });
  try {
    const { rows } = await client.execute("PRAGMA integrity_check");
    const integrity = String(rows[0]?.integrity_check ?? "");
    const result = { integrity, migrationNames: [], sqliteVersion: "" };

    if (integrity === "ok") {
      if (reportsDir) await includeReportFiles(client, reportsDir);
      if (snapshotPath) {
        await client.execute({ sql: "VACUUM INTO ?", args: [snapshotPath] });
      } else {
        const migrations = await client.execute("SELECT migration_name FROM _prisma_migrations ORDER BY finished_at, migration_name");
        const version = await client.execute("SELECT sqlite_version() AS v");
        result.migrationNames = migrations.rows.map((row) => String(row.migration_name));
        result.sqliteVersion = String(version.rows[0]?.v ?? "");
      }
    }

    console.log(JSON.stringify(result));
  } finally {
    client.close();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
