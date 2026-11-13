import { execFileSync, execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { createClient } from "@libsql/client";
import type { Client } from "@libsql/client";
import {
  RestoreError,
  cleanupRuntimeLock,
  createBackup,
  isProcessAlive,
  listAppMigrations,
  migrationListHash,
  readRuntimeLock,
  restoreBackup,
  verifyBackupFile,
  writeRuntimeLock,
} from "./backup-service";

const APP_DIR = path.resolve(import.meta.dirname, "../../..");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "mjb-backup-test-"));

const templateDbPath = path.join(TMP, "template.db");
const onlineBackupDir = path.join(TMP, "backups");
let source: Client;

function migrateInto(dbFile: string): void {
  execSync("npx prisma migrate deploy", {
    cwd: APP_DIR,
    env: { ...process.env, DATABASE_URL: `file:${dbFile}` },
    stdio: "pipe",
  });
}

beforeAll(async () => {
  migrateInto(templateDbPath);
  const dbPath = path.join(TMP, "online.db");
  fs.copyFileSync(templateDbPath, dbPath);
  source = createClient({ url: `file:${dbPath}` });
  await source.execute("PRAGMA journal_mode=WAL");
});

afterAll(() => {
  source?.close();
});

function writeFixtureRows(file: string, statements: string[]): void {
  execFileSync(process.execPath, ["--input-type=module", "--eval", `
    import { createClient } from "@libsql/client";
    const [file, statements] = process.argv.slice(1);
    const client = createClient({ url: "file:" + file });
    try {
      await client.batch(JSON.parse(statements), "write");
    } finally {
      client.close();
    }
  `, file, JSON.stringify(statements)], { cwd: APP_DIR, windowsHide: true });
}

async function makeCraftedDb(file: string, migrationNames: string[]): Promise<void> {
  const crafted = createClient({ url: `file:${file}` });
  await crafted.execute("CREATE TABLE _prisma_migrations (migration_name TEXT, finished_at TEXT)");
  for (const name of migrationNames) {
    await crafted.execute("INSERT INTO _prisma_migrations (migration_name, finished_at) VALUES (?, ?)", [name, new Date().toISOString()]);
  }
  await crafted.execute("CREATE TABLE app_data (value TEXT)");
  await crafted.execute("INSERT INTO app_data VALUES ('crafted')");
  crafted.close();
}

describe("online backup via vacuum into", () => {
  test("snapshot is consistent while the source connection stays open with pending wal writes", async () => {
    await source.execute("DROP TABLE IF EXISTS backup_test");
    await source.execute("CREATE TABLE backup_test (v TEXT)");
    await source.execute("INSERT INTO backup_test VALUES ('snapshot-value')");

    const { file, meta } = await createBackup(source, { backupsDir: onlineBackupDir });

    await source.execute("INSERT INTO backup_test VALUES ('after-backup-value')");

    expect(fs.existsSync(file)).toBe(true);
    expect(meta.migrationNames).toEqual(listAppMigrations());
    expect(meta.migrationHash).toBe(migrationListHash(listAppMigrations()));
    expect(meta.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(meta.size).toBeGreaterThan(0);
    expect(meta.sqliteVersion).toMatch(/^\d/);
    expect(meta.backupVersion).toBe(1);

    const snap = createClient({ url: `file:${file}` });
    const rows = await snap.execute("SELECT v FROM backup_test ORDER BY v");
    snap.close();
    expect(rows.rows.map((r) => String((r as Record<string, unknown>).v))).toEqual(["snapshot-value"]);
  });

  test("verifies integrity and rejects corrupted files", async () => {
    const { file } = await createBackup(source, { backupsDir: onlineBackupDir });
    const ok = await verifyBackupFile(file);
    expect(ok.ok).toBe(true);

    const corrupted = path.join(TMP, "corrupted.db");
    fs.copyFileSync(file, corrupted);
    const buf = fs.readFileSync(corrupted);
    const firstBtreePageTypeOffset = 100;
    buf[firstBtreePageTypeOffset] = 0xff;
    fs.writeFileSync(corrupted, buf);
    const bad = await verifyBackupFile(corrupted);
    expect(bad.ok).toBe(false);
  });

  test("includes external Markdown edits in the snapshot without changing the live database", async () => {
    const reportId = "training-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const reportsDir = path.join(TMP, "external-reports");
    fs.mkdirSync(reportsDir, { recursive: true });
    await source.execute("INSERT INTO User (id) VALUES ('backup-report-owner')");
    await source.execute({
      sql: "INSERT INTO ReportDocument (id, userId, kind, sourceId, title, fileName, markdown, updatedAt) VALUES (?, 'backup-report-owner', 'training', 'backup-attempt', 'Report', ?, 'saved database body', CURRENT_TIMESTAMP)",
      args: [reportId, `${reportId}.md`],
    });
    const externalMarkdown = "# My external notes\n\nThis edit has not been opened in the app.";
    fs.writeFileSync(path.join(reportsDir, `${reportId}.md`), externalMarkdown);

    const { file, meta } = await createBackup(source, { backupsDir: onlineBackupDir, reportsDir });
    const snapshot = createClient({ url: `file:${file}` });
    try {
      const report = (await snapshot.execute({ sql: "SELECT markdown, revision, userEditedAt FROM ReportDocument WHERE id = ?", args: [reportId] })).rows[0];
      expect(String(report.markdown)).toBe(externalMarkdown);
      expect(String(report.revision)).toMatch(/^[a-f0-9]{64}$/);
      expect(report.userEditedAt).not.toBeNull();
      expect((await verifyBackupFile(file)).sha256).toBe(meta.sha256);
      const original = (await source.execute({ sql: "SELECT markdown FROM ReportDocument WHERE id = ?", args: [reportId] })).rows[0];
      expect(String(original.markdown)).toBe("saved database body");
    } finally {
      snapshot.close();
    }
  });

  test("rejects non-sqlite files", async () => {
    const invalid = path.join(TMP, "invalid.db");
    fs.writeFileSync(invalid, "this is not a database");
    const result = await verifyBackupFile(invalid);
    expect(result.ok).toBe(false);
  });

  test("works with spaces, unicode and single quotes in the backups dir", async () => {
    const weirdDir = path.join(TMP, "备份 目录 'quoted'");
    const { file } = await createBackup(source, { backupsDir: weirdDir });
    expect(fs.existsSync(file)).toBe(true);
    const verify = await verifyBackupFile(file);
    expect(verify.ok).toBe(true);
  });

  test("retention keeps the newest N backups", async () => {
    const retentionDir = path.join(TMP, "retention");
    for (let i = 0; i < 4; i++) {
      await createBackup(source, { backupsDir: retentionDir, maxKeep: 2 });
    }
    const kept = fs.readdirSync(retentionDir).filter((name) => name.endsWith(".db"));
    expect(kept.length).toBe(2);
  });
});

describe("offline restore", () => {
  let dbPath: string;
  let backupsDir: string;
  let dataDir: string;

  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(TMP, "restore-"));
    dbPath = path.join(dataDir, "app.db");
    backupsDir = path.join(dataDir, "backups");
    fs.copyFileSync(templateDbPath, dbPath);
  });

  test("rejects restore without explicit confirmation", async () => {
    const { file } = await createBackup(dbPath, { backupsDir });
    await expect(
      restoreBackup(file, { databasePath: dbPath, backupsDir, dataDir, confirmed: false })
    ).rejects.toThrow(RestoreError);
  });

  test("restores a backup to an absent database", async () => {
    const databasePath = path.join(dataDir, "new-install", "restored.db");
    const { file, meta } = await createBackup(dbPath, { backupsDir });

    const report = await restoreBackup(file, { databasePath, backupsDir, dataDir, confirmed: true });

    expect(report.status).toBe("ok");
    expect(report.restoredSha256).toBe(meta.sha256);
    expect(report.safetyBackupFile).toBeUndefined();
    expect(fs.existsSync(databasePath)).toBe(true);
  });

  test("archives the report directory so restored bodies rebuild from the backup", async () => {
    const { file } = await createBackup(dbPath, { backupsDir });
    const reportsDir = path.join(dataDir, "reports");
    fs.mkdirSync(reportsDir, { recursive: true });
    fs.writeFileSync(path.join(reportsDir, "training-ffffffffffffffffffffffffffffffff.md"), "stale local copy");

    const report = await restoreBackup(file, { databasePath: dbPath, backupsDir, dataDir, confirmed: true });
    expect(report.status).toBe("ok");
    expect(fs.existsSync(reportsDir)).toBe(false);
    const archived = fs.readdirSync(dataDir).find((name) => name.startsWith("reports.before-restore-"));
    expect(archived).toBeTruthy();
    expect(fs.readFileSync(path.join(dataDir, archived!, "training-ffffffffffffffffffffffffffffffff.md"), "utf8")).toBe("stale local copy");
  });

  test("rejects restore while the runtime is active", async () => {
    writeRuntimeLock(dataDir, dbPath, "0.1.0");
    const { file } = await createBackup(dbPath, { backupsDir });
    await expect(
      restoreBackup(file, { databasePath: dbPath, backupsDir, dataDir, confirmed: true })
    ).rejects.toThrow(/服务仍在运行/);
    cleanupRuntimeLock(dataDir, process.pid);
  });

  test("cleans a stale runtime lock and proceeds", async () => {
    writeRuntimeLock(dataDir, dbPath, "0.1.0");
    const lockPath = path.join(dataDir, "runtime.lock");
    const lock = JSON.parse(fs.readFileSync(lockPath, "utf8"));
    lock.pid = 99999999;
    fs.writeFileSync(lockPath, JSON.stringify(lock));
    expect(isProcessAlive(99999999)).toBe(false);
    expect(readRuntimeLock(dataDir)).not.toBeNull();

    const { file } = await createBackup(dbPath, { backupsDir });
    const report = await restoreBackup(file, { databasePath: dbPath, backupsDir, dataDir, confirmed: true });
    expect(report.removedRuntimeLock).toBe(true);
  });

  test("restores to backup-moment state and creates a pre-restore safety backup", async () => {
    writeFixtureRows(dbPath, ["CREATE TABLE restore_test (v TEXT)", "INSERT INTO restore_test VALUES ('before-backup')"]);
    const { file } = await createBackup(dbPath, { backupsDir });
    writeFixtureRows(dbPath, ["INSERT INTO restore_test VALUES ('after-backup')"]);

    const backupsBefore = fs.readdirSync(backupsDir).filter((name) => name.endsWith(".db")).length;
    const report = await restoreBackup(file, { databasePath: dbPath, backupsDir, dataDir, confirmed: true });
    expect(report.status).toBe("ok");
    expect(report.migrationCase).toBe("same");
    expect(report.safetyBackupFile).toBeDefined();
    expect(fs.existsSync(report.safetyBackupFile as string)).toBe(true);
    const backupsAfter = fs.readdirSync(backupsDir).filter((name) => name.endsWith(".db")).length;
    expect(backupsAfter).toBeGreaterThanOrEqual(backupsBefore + 1);

    const restored = createClient({ url: `file:${dbPath}` });
    const rows = await restored.execute("SELECT v FROM restore_test ORDER BY v");
    restored.close();
    expect(rows.rows.map((r) => String((r as Record<string, unknown>).v))).toEqual(["before-backup"]);

    const safetyBackup = createClient({ url: `file:${report.safetyBackupFile}` });
    const safetyRows = await safetyBackup.execute("SELECT v FROM restore_test ORDER BY v");
    safetyBackup.close();
    expect(safetyRows.rows.map((r) => String(r.v))).toEqual(["after-backup", "before-backup"]);
  });

  test("rejects backups with migrations newer than the app", async () => {
    const newerFile = path.join(TMP, "newer-schema.db");
    const appMigrations = listAppMigrations();
    await makeCraftedDb(newerFile, [...appMigrations, "20990101000000_future_migration"]);
    await expect(
      restoreBackup(newerFile, { databasePath: dbPath, backupsDir, dataDir, confirmed: true })
    ).rejects.toThrow(/BACKUP_SCHEMA_NEWER_THAN_APP|不认识的 migration/);
  });

  test("accepts backups with an older migration prefix", async () => {
    const olderFile = path.join(TMP, "older-schema.db");
    const appMigrations = listAppMigrations();
    await makeCraftedDb(olderFile, appMigrations.slice(0, 5));
    const report = await restoreBackup(olderFile, { databasePath: dbPath, backupsDir, dataDir, confirmed: true });
    expect(report.status).toBe("backup_older_than_app");
    expect(report.migrationCase).toBe("backup_older");
  });

  test("rolls back the current database when the atomic replace fails", async () => {
    const { file } = await createBackup(dbPath, { backupsDir });
    writeFixtureRows(dbPath, ["CREATE TABLE rollback_test (v TEXT)", "INSERT INTO rollback_test VALUES ('original')"]);

    const rename = fs.promises.rename;
    const renameSpy = vi.spyOn(fs.promises, "rename");
    let calls = 0;
    renameSpy.mockImplementation(async (from, to) => {
      calls++;
      if (calls === 2) throw new Error("simulated rename failure");
      return rename(from, to);
    });

    try {
      await expect(
        restoreBackup(file, { databasePath: dbPath, backupsDir, dataDir, confirmed: true })
      ).rejects.toThrow("simulated rename failure");
      expect(renameSpy).toHaveBeenCalledTimes(3);
    } finally {
      renameSpy.mockRestore();
    }

    const current = createClient({ url: `file:${dbPath}` });
    const rows = await current.execute("SELECT v FROM rollback_test");
    current.close();
    expect(rows.rows.map((r) => String((r as Record<string, unknown>).v))).toEqual(["original"]);
  });
});
