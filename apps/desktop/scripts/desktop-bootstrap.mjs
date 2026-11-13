/**
 * 桌面离线初始化：建库、增量迁移、最小 seed 与本地所有者。
 *
 * 该脚本由 Electron 主进程用随包的 Electron-as-Node 在启动 Next 之前执行，
 * 只依赖随包运行时里的 @libsql/client，不调用系统 Node/npm 或 Prisma CLI。
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createClient } from "@libsql/client";
import { recoverDatabaseReplacement } from "./replace-database.mjs";

const SYSTEM_USER_ID = "system_seed_001";
const SYSTEM_USER_EMAIL = "system@mianjingbao.local";
const LOCAL_OWNER_EMAIL = "local@mianjingbao.local";

export class DesktopBootstrapError extends Error {
  constructor(code, message, cause) {
    super(message, { cause });
    this.name = "DesktopBootstrapError";
    this.code = code;
  }
}

function databasePath(dataDir) {
  return path.join(dataDir, "data", "database", "mianjingbao.db");
}

function defaultBackupsDir(dataDir) {
  return path.join(dataDir, "data", "backups");
}

function sqlLiteral(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

function sha256File(file) {
  const hash = crypto.createHash("sha256");
  hash.update(fs.readFileSync(file));
  return hash.digest("hex");
}

function timestamp() {
  const now = new Date();
  const pad = (value) => String(value).padStart(2, "0");
  return (
    `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}` +
    `-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  );
}

export function listBundledMigrations(migrationsDir) {
  if (!fs.existsSync(migrationsDir)) {
    throw new DesktopBootstrapError("MIGRATIONS_MISSING", `找不到迁移目录：${migrationsDir}`);
  }
  return fs
    .readdirSync(migrationsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && /^\d+_/.test(entry.name))
    .map((entry) => entry.name)
    .sort()
    .map((name) => {
      const file = path.join(migrationsDir, name, "migration.sql");
      if (!fs.existsSync(file)) {
        throw new DesktopBootstrapError("MIGRATION_MISSING_SQL", `迁移缺少 migration.sql：${name}`);
      }
      const sql = fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n");
      const checksum = crypto.createHash("sha256").update(sql).digest("hex");
      const windowsChecksum = crypto.createHash("sha256").update(sql.replace(/\n/g, "\r\n")).digest("hex");
      return { name, sql, checksum, windowsChecksum };
    });
}

async function tableExists(client, name) {
  const result = await client.execute({
    sql: "SELECT name FROM sqlite_master WHERE type='table' AND name = ?",
    args: [name],
  });
  return result.rows.length > 0;
}

async function countUserTables(client) {
  const result = await client.execute(
    "SELECT COUNT(*) AS count FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'",
  );
  return Number(result.rows[0]?.count ?? 0);
}

async function ensureMigrationsTable(client) {
  await client.execute(`
    CREATE TABLE IF NOT EXISTS _prisma_migrations (
      id TEXT PRIMARY KEY NOT NULL,
      checksum TEXT NOT NULL,
      finished_at DATETIME,
      migration_name TEXT NOT NULL,
      logs TEXT,
      rolled_back_at DATETIME,
      started_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      applied_steps_count INTEGER NOT NULL DEFAULT 0
    )
  `);
}

async function readAppliedMigrations(client) {
  if (!(await tableExists(client, "_prisma_migrations"))) return [];
  const result = await client.execute(
    "SELECT migration_name, checksum, finished_at, rolled_back_at FROM _prisma_migrations ORDER BY migration_name",
  );
  if (result.rows.some((row) => row.finished_at === null && row.rolled_back_at === null)) {
    throw new DesktopBootstrapError("MIGRATION_INCOMPLETE", "数据库包含未完成迁移，已保留原文件。");
  }
  return result.rows
    .filter((row) => row.finished_at !== null && row.rolled_back_at === null)
    .map((row) => ({ name: String(row.migration_name), checksum: String(row.checksum) }));
}

async function readConfigValue(client, key) {
  const result = await client.execute({ sql: "SELECT value FROM AppConfig WHERE key = ?", args: [key] });
  if (result.rows.length === 0) return null;
  try {
    return JSON.parse(String(result.rows[0].value));
  } catch {
    return null;
  }
}

async function writeConfigValue(client, key, category, value) {
  const json = JSON.stringify(value);
  await client.execute({
    sql: `
      INSERT INTO AppConfig (id, key, category, value, updatedAt)
      VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(key) DO UPDATE SET category = excluded.category, value = excluded.value, updatedAt = CURRENT_TIMESTAMP
    `,
    args: [crypto.randomUUID(), key, category, json],
  });
}

async function writeConfigValueIfAbsent(client, key, category, value) {
  const existing = await client.execute({ sql: "SELECT key FROM AppConfig WHERE key = ?", args: [key] });
  if (existing.rows.length > 0) return;
  await writeConfigValue(client, key, category, value);
}

function applyRetention(backupsDir, maxKeep = 10) {
  const files = fs
    .readdirSync(backupsDir)
    .filter((name) => /^mianjingbao-\d{8}-\d{6}(-\d+)?\.db$/.test(name))
    .map((name) => ({ name, mtime: fs.statSync(path.join(backupsDir, name)).mtimeMs }))
    .sort((a, b) => a.mtime - b.mtime);
  for (const file of files.slice(0, Math.max(0, files.length - maxKeep))) {
    fs.rmSync(path.join(backupsDir, file.name), { force: true });
    fs.rmSync(path.join(backupsDir, `${file.name}.meta.json`), { force: true });
  }
}

async function createPreUpgradeBackup(client, { backupsDir, appVersion, applied }) {
  fs.mkdirSync(backupsDir, { recursive: true });
  let file = path.join(backupsDir, `mianjingbao-${timestamp()}.db`);
  let attempt = 0;
  while (fs.existsSync(file) && attempt < 100) {
    attempt += 1;
    file = path.join(backupsDir, `mianjingbao-${timestamp()}-${attempt}.db`);
  }

  try {
    await client.execute(`VACUUM INTO ${sqlLiteral(file)}`);
  } catch (err) {
    throw new DesktopBootstrapError("BACKUP_FAILED", `升级前备份失败：${err instanceof Error ? err.message : String(err)}`, err);
  }

  try {
    const verifyClient = createClient({ url: `file:${file}` });
    const integrity = await verifyClient.execute("PRAGMA integrity_check");
    verifyClient.close();
    if (String(integrity.rows[0]?.integrity_check ?? "") !== "ok") {
      throw new Error(`integrity_check=${String(integrity.rows[0]?.integrity_check ?? "unknown")}`);
    }
  } catch (err) {
    fs.rmSync(file, { force: true });
    throw new DesktopBootstrapError("BACKUP_VERIFY_FAILED", `升级前备份校验失败：${err instanceof Error ? err.message : String(err)}`, err);
  }

  const meta = {
    backupVersion: 1,
    createdAt: new Date().toISOString(),
    appVersion,
    databaseProvider: "sqlite",
    sha256: sha256File(file),
    size: fs.statSync(file).size,
    migrationNames: applied.map((item) => item.name),
    migrationHash: crypto
      .createHash("sha256")
      .update(applied.map((item) => item.name).join("\n"))
      .digest("hex")
      .slice(0, 16),
    reason: "pre-upgrade",
  };
  fs.writeFileSync(`${file}.meta.json`, JSON.stringify(meta, null, 2));
  applyRetention(backupsDir);
  return file;
}

async function applyMigrations(tx, pending) {
  for (const migration of pending) {
    try {
      await tx.executeMultiple(migration.sql);
      await tx.execute({
        sql: `
          INSERT INTO _prisma_migrations
            (id, checksum, finished_at, migration_name, started_at, applied_steps_count)
          VALUES (?, ?, CURRENT_TIMESTAMP, ?, CURRENT_TIMESTAMP, 1)
        `,
        args: [crypto.randomUUID(), migration.checksum, migration.name],
      });
    } catch (err) {
      throw new DesktopBootstrapError(
        "MIGRATION_FAILED",
        `迁移失败：${migration.name}。原数据库与升级前备份保留：${err instanceof Error ? err.message : String(err)}`,
        err,
      );
    }
  }
}

async function listProfiles(client) {
  const result = await client.execute({
    sql: "SELECT id, name, email FROM User WHERE id <> ? ORDER BY createdAt ASC, id ASC",
    args: [SYSTEM_USER_ID],
  });
  return result.rows.map((row) => ({
    id: String(row.id),
    name: String(row.name ?? ""),
    email: row.email === null ? null : String(row.email),
  }));
}

async function resolveOwner(client, { profiles, selectProfileId }) {
  if (selectProfileId) {
    const chosen = profiles.find((profile) => profile.id === selectProfileId);
    if (!chosen) {
      throw new DesktopBootstrapError("PROFILE_NOT_FOUND", `找不到要导入的资料：${selectProfileId}`);
    }
    return { ownerId: chosen.id };
  }

  const pointer = await readConfigValue(client, "system.localUser");
  if (typeof pointer === "string" && pointer && pointer !== SYSTEM_USER_ID) {
    const result = await client.execute({ sql: "SELECT id FROM User WHERE id = ?", args: [pointer] });
    if (result.rows.length > 0) return { ownerId: pointer };
  }

  if (profiles.length === 0) {
    const ownerId = "local_owner";
    await client.execute({
      sql: "INSERT INTO User (id, name, email, meta) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO NOTHING",
      args: [ownerId, "本机用户", LOCAL_OWNER_EMAIL, JSON.stringify({ localOwner: true, desktop: true })],
    });
    return { ownerId };
  }

  if (profiles.length === 1) return { ownerId: profiles[0].id };

  return { needsSelection: true, profiles };
}

async function seed(client, { ownerId, appVersion, resetAiPolicy }) {
  await client.execute({
    sql: `
      INSERT INTO User (id, email, name)
      VALUES (?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET email = excluded.email, name = excluded.name
    `,
    args: [SYSTEM_USER_ID, SYSTEM_USER_EMAIL, "System Seed"],
  });

  await writeConfigValue(client, "system.localUser", "system", ownerId);

  const setup = await readConfigValue(client, "system.setup");
  if (!setup || typeof setup !== "object" || !setup.completedAt) {
    await writeConfigValue(client, "system.setup", "system", {
      completedAt: new Date().toISOString(),
      version: 1,
      source: "desktop",
    });
  }

  const localOnly = { mode: "local_only", fallback: [] };
  if (resetAiPolicy) {
    await writeConfigValue(client, "ai.policy", "ai", localOnly);
  } else {
    await writeConfigValueIfAbsent(client, "ai.policy", "ai", localOnly);
  }
  await writeConfigValue(client, "desktop.appVersion", "system", appVersion);
}

export async function initializeDesktopData({
  dataDir,
  appVersion,
  migrationsDir,
  backupsDir,
  selectProfileId,
  stagingDatabasePath,
  storageDataDir,
  resetAiPolicy = false,
}) {
  const dbPath = stagingDatabasePath || (storageDataDir ? path.join(storageDataDir, "database", "mianjingbao.db") : databasePath(dataDir));
  const resolvedBackupsDir = backupsDir || (storageDataDir ? path.join(storageDataDir, "backups") : dataDir && defaultBackupsDir(dataDir));
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  if (!stagingDatabasePath) await recoverDatabaseReplacement(dbPath);

  const bundled = listBundledMigrations(migrationsDir);
  const client = createClient({ url: `file:${dbPath}` });

  try {
    let userTableCount;
    try {
      userTableCount = await countUserTables(client);
    } catch (err) {
      throw new DesktopBootstrapError(
        "DB_UNREADABLE",
        `数据库无法读取，已保留原文件：${err instanceof Error ? err.message : String(err)}`,
        err,
      );
    }

    const fresh = userTableCount === 0;
    if (fresh) {
      await ensureMigrationsTable(client);
    } else if (!(await tableExists(client, "_prisma_migrations"))) {
      throw new DesktopBootstrapError(
        "UNMANAGED_DATABASE",
        "数据库缺少 _prisma_migrations，无法确认版本；已停止启动并保留原文件。请使用应用内导入流程。",
      );
    }

    const applied = await readAppliedMigrations(client);
    for (const [index, migration] of applied.entries()) {
      const expected = bundled[index];
      if (!expected || expected.name !== migration.name) {
        throw new DesktopBootstrapError(
          "DB_NEWER_THAN_APP",
          `数据库包含当前应用不认识的迁移：${migration.name}。请升级应用后再打开。`,
        );
      }
      if (migration.checksum !== expected.checksum && migration.checksum !== expected.windowsChecksum) {
        throw new DesktopBootstrapError(
          "MIGRATION_CHECKSUM_MISMATCH",
          `迁移校验不一致：${migration.name}。数据库可能被修改，已停止启动并保留原文件。`,
        );
      }
    }

    const pending = bundled.slice(applied.length);

    let backupFile;
    if (!fresh && !stagingDatabasePath) {
      const storedVersion = await readConfigValue(client, "desktop.appVersion").catch(() => null);
      const needsBackup = pending.length > 0 || storedVersion !== appVersion;
      if (needsBackup) {
        backupFile = await createPreUpgradeBackup(client, {
          backupsDir: resolvedBackupsDir,
          appVersion,
          applied,
        });
      }
    }

    const tx = await client.transaction("write");
    try {
      await applyMigrations(tx, pending);
      const profiles = await listProfiles(tx);
      const owner = await resolveOwner(tx, { profiles, selectProfileId });
      if (owner.needsSelection) {
        await tx.rollback();
        return { status: "needs_profile_selection", profiles: owner.profiles };
      }
      await seed(tx, { ownerId: owner.ownerId, appVersion, resetAiPolicy });
      if (pending.length > 0 || stagingDatabasePath) {
        const integrity = await tx.execute("PRAGMA integrity_check");
        if (integrity.rows[0]?.integrity_check !== "ok") {
          throw new DesktopBootstrapError("DB_INTEGRITY_FAILED", "数据库完整性校验失败，已撤销初始化。");
        }
      }
      await tx.commit();
      return {
        status: "ready",
        ownerId: owner.ownerId,
        appliedMigrations: pending.map((item) => item.name),
        backupFile,
      };
    } catch (error) {
      await tx.rollback().catch(() => {});
      throw error;
    }
  } finally {
    try {
      client.close();
    } catch {
      // 关闭失败不影响已完成的初始化结果。
    }
  }
}

function parseArgs(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
    if (!key.startsWith("--")) continue;
    const value = argv[index + 1];
    if (value === undefined || value.startsWith("--")) {
      args[key.slice(2)] = true;
      continue;
    }
    args[key.slice(2)] = value;
    index += 1;
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const dataDir = args["data-dir"];
  const migrationsDir = args["migrations-dir"];
  const appVersion = args["app-version"] || "0.1.0";
  if ((!dataDir && !args["staging-database"]) || !migrationsDir) {
    throw new DesktopBootstrapError("INVALID_ARGS", "缺少数据库目录或迁移目录");
  }
  const result = await initializeDesktopData({
    dataDir,
    migrationsDir,
    appVersion,
    backupsDir: args["backups-dir"],
    selectProfileId: args["select-profile"],
    stagingDatabasePath: args["staging-database"],
    storageDataDir: args["storage-data-dir"],
    resetAiPolicy: args["reset-ai-policy"] === true,
  });
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    const code = err instanceof DesktopBootstrapError ? err.code : "BOOTSTRAP_FAILED";
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`${JSON.stringify({ error: { code, message } })}\n`);
    process.exit(1);
  });
}
