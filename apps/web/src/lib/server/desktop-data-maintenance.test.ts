import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, test, vi } from "vitest";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../..");
const bootstrapPath = path.join(repoRoot, "apps", "desktop", "scripts", "desktop-bootstrap.mjs");
const maintenancePath = path.join(repoRoot, "apps", "desktop", "scripts", "data-maintenance.mjs");
const migrationsDir = path.join(repoRoot, "apps", "web", "prisma", "migrations");

describe("performance fixture data safety", () => {
  test.each(["foreign-owner", "additional-owner", "wrong-owner-setting", "desktop-initialized"])("benchmark guard validates %s in a marked library", async (scenario) => {
    const { createClient } = await import("@libsql/client");
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "mjb-perf-owner-"));
    for (const child of ["database", "reports", "backups"]) fs.mkdirSync(path.join(root, "data", child), { recursive: true });
    fs.writeFileSync(path.join(root, "data", "secrets.key"), crypto.randomBytes(32));
    fs.writeFileSync(path.join(root, "perf-library.json"), JSON.stringify({ format: "mianjingbao-perf-fixture-v1", owner: "perf_local_owner", size: "small" }));
    const db = createClient({ url: `file:${path.join(root, "data", "database", "mianjingbao.db")}` });
    try {
      await db.executeMultiple("CREATE TABLE User (id TEXT); CREATE TABLE AppConfig (key TEXT, value TEXT);");
      await db.execute({ sql: "INSERT INTO User VALUES (?)", args: [scenario === "foreign-owner" ? "real-user" : "perf_local_owner"] });
      if (scenario === "additional-owner") await db.execute("INSERT INTO User VALUES ('real-user')");
      if (scenario === "desktop-initialized") await db.execute("INSERT INTO User VALUES ('system_seed_001')");
      await db.execute({ sql: "INSERT INTO AppConfig VALUES ('system.localUser', ?)", args: [JSON.stringify(scenario === "wrong-owner-setting" ? "real-user" : "perf_local_owner")] });
    } finally { db.close(); }
    const helper = await import(/* @vite-ignore */ pathToFileURL(path.join(repoRoot, "scripts/perf/fixture-utils.mjs")).href);
    if (scenario === "desktop-initialized") await expect(helper.requireFixtureLibrary(root)).resolves.toMatchObject({ root });
    else await expect(helper.requireFixtureLibrary(root)).rejects.toThrow(/非性能用户/);
    expect(fs.existsSync(path.join(root, "data", "database", "mianjingbao.db"))).toBe(true);
  });
  test("benchmark tools reject ordinary folders before touching data", async () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), "mjb-perf-unmarked-"));
    const personal = path.join(folder, "personal.md");
    fs.writeFileSync(personal, "keep ordinary data");
    const helper = await import(/* @vite-ignore */ pathToFileURL(path.join(repoRoot, "scripts/perf/fixture-utils.mjs")).href);
    await expect(helper.requireFixtureLibrary(folder)).rejects.toThrow(/性能/);
    expect(fs.readFileSync(personal, "utf8")).toBe("keep ordinary data");
  });
  test("fixture destination links are refused without changing their target", async () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), "mjb-perf-link-"));
    const target = path.join(folder, "target");
    const link = path.join(folder, "link");
    fs.mkdirSync(target);
    fs.symlinkSync(target, link, process.platform === "win32" ? "junction" : "dir");
    const helper = await import(/* @vite-ignore */ pathToFileURL(path.join(repoRoot, "scripts/perf/fixture-utils.mjs")).href);
    expect(() => helper.prepareFixtureRoot(link)).toThrow(/空/);
    expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
    expect(fs.readdirSync(target)).toEqual([]);
  });

  test("seeding refuses a nonempty directory and preserves existing files", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "mjb-perf-protected-"));
    const sentinel = path.join(directory, "personal.md");
    fs.writeFileSync(sentinel, "existing personal content");
    let error: unknown;
    try {
      execFileSync(process.execPath, [path.join(repoRoot, "scripts/perf/seed-library.mjs"), "--size", "empty", "--dir", directory], {
        cwd: repoRoot, env: { ...process.env, PRISMA_SCHEMA_ENGINE_BINARY: path.join(directory, "missing-engine") }, stdio: "pipe", timeout: 15_000,
      });
    } catch (caught) { error = caught; }
    expect(fs.existsSync(sentinel)).toBe(true);
    expect(fs.readFileSync(sentinel, "utf8")).toBe("existing personal content");
    expect(String(error)).toMatch(/空|empty/i);
  });
});

async function loadMaintenance(): Promise<{
  inspectFile: (file: string) => Promise<{
    ok: boolean;
    profiles: Array<{ id: string; name: string }>;
    migrationNames: string[];
  }>;
  createBackup: (options: {
    databasePath: string;
    backupsDir: string;
    appVersion: string;
    reason: string;
  }) => Promise<{ file: string; meta: { sha256: string } }>;
  restoreBackup: (options: {
    databasePath: string;
    backupFile: string;
    backupsDir: string;
    appVersion: string;
    migrationsDir: string;
  }) => Promise<unknown>;
}> {
  return import(/* @vite-ignore */ pathToFileURL(maintenancePath).href);
}

function tempRoot(name: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `mjb-data-${name}-`));
}

function paths(dataDir: string) {
  return {
    dataDir,
    databasePath: path.join(dataDir, "data", "database", "mianjingbao.db"),
    backupsDir: path.join(dataDir, "data", "backups"),
  };
}

function sha256(file: string): string {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function runBootstrapCli(dataDir: string): { status: string; ownerId?: string } {
  const stdout = execFileSync(
    process.execPath,
    [bootstrapPath, "--data-dir", dataDir, "--migrations-dir", migrationsDir, "--app-version", "0.1.0"],
    { encoding: "utf8", windowsHide: true },
  );
  return JSON.parse(stdout.trim().split("\n").filter(Boolean).pop() || "{}");
}

function runDataCli(command: string, args: string[]): Record<string, unknown> {
  const stdout = execFileSync(
    process.execPath,
    [maintenancePath, command, ...args],
    { encoding: "utf8", windowsHide: true },
  );
  return JSON.parse(stdout.trim().split("\n").filter(Boolean).pop() || "{}");
}

function execWalSql(databasePath: string, sql: string, args: unknown[] = []): void {
  const code = [
    "const { createClient } = require('@libsql/client');",
    "const c = createClient({ url: 'file:' + process.argv[1] });",
    "(async () => {",
    "  await c.execute('PRAGMA journal_mode=WAL');",
    "  await c.execute('PRAGMA wal_autocheckpoint=0');",
    "  await c.execute({ sql: process.argv[2], args: JSON.parse(process.argv[3] || '[]') });",
    "  // 不 close，模拟仍在 WAL 中、尚未 checkpoint 的旧库。",
    "  process.exit(0);",
    "})().catch((err) => { console.error(err); process.exit(1); });",
  ].join("\n");
  execFileSync(process.execPath, ["-e", code, databasePath, sql, JSON.stringify(args)], {
    cwd: repoRoot,
    encoding: "utf8",
    windowsHide: true,
  });
}

function queryCount(databasePath: string, table: string): number {
  const code = [
    "const { createClient } = require('@libsql/client');",
    "const c = createClient({ url: 'file:' + process.argv[1] });",
    "c.execute('SELECT COUNT(*) AS n FROM ' + process.argv[2])",
    "  .then((r) => { console.log(String(r.rows[0].n)); return c.close(); })",
    "  .catch((err) => { console.error(err); process.exit(1); });",
  ].join("\n");
  const stdout = execFileSync(process.execPath, ["-e", code, databasePath, table], {
    cwd: repoRoot,
    encoding: "utf8",
    windowsHide: true,
  });
  return Number(stdout.trim());
}

function execSql(databasePath: string, sql: string, args: unknown[] = []): void {
  const code = [
    "const { createClient } = require('@libsql/client');",
    "const c = createClient({ url: 'file:' + process.argv[1] });",
    "c.execute({ sql: process.argv[2], args: JSON.parse(process.argv[3] || '[]') })",
    "  .then(() => c.close())",
    "  .catch((err) => { console.error(err); process.exit(1); });",
  ].join("\n");
  execFileSync(process.execPath, ["-e", code, databasePath, sql, JSON.stringify(args)], {
    cwd: repoRoot,
    encoding: "utf8",
    windowsHide: true,
  });
}

describe("desktop data maintenance", { timeout: 30_000 }, () => {
  test("inspect reports profiles and migrations without modifying the source", async () => {
    const maintenance = await loadMaintenance();
    const source = tempRoot("source");
    runBootstrapCli(source);
    const sourceDb = paths(source).databasePath;
    const before = sha256(sourceDb);

    const inspected = await maintenance.inspectFile(sourceDb);
    expect(inspected.ok).toBe(true);
    expect(inspected.profiles.some((profile) => profile.id === "local_owner")).toBe(true);
    expect(inspected.migrationNames.length).toBeGreaterThan(0);
    expect(sha256(sourceDb)).toBe(before);
  });

  test("backup creates a verified file that can be listed by metadata", async () => {
    const maintenance = await loadMaintenance();
    const dataDir = tempRoot("backup");
    runBootstrapCli(dataDir);
    const target = paths(dataDir);

    const backup = await maintenance.createBackup({
      databasePath: target.databasePath,
      backupsDir: target.backupsDir,
      appVersion: "0.1.0",
      reason: "manual",
    });

    expect(fs.existsSync(backup.file)).toBe(true);
    expect(fs.existsSync(`${backup.file}.meta.json`)).toBe(true);
    expect(backup.meta.sha256).toBe(sha256(backup.file));
  });

  test("backup includes externally edited Markdown and restore preserves old files separately", async () => {
    const maintenance = await loadMaintenance();
    const root = tempRoot("report-backup");
    runBootstrapCli(root);
    const target = paths(root);
    const id = "training-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const directory = path.join(root, "data", "reports");
    fs.mkdirSync(directory);
    fs.writeFileSync(path.join(directory, `${id}.md`), "# External edit\nKept without opening the app.");
    execSql(target.databasePath, "INSERT INTO ReportDocument (id, userId, kind, sourceId, title, fileName, markdown, revision, generatedRevision, updatedAt) VALUES (?, 'local_owner', 'training', 'task-1', 'Training report', ?, 'old', '', '', CURRENT_TIMESTAMP)", [
      id, `${id}.md`,
    ]);
    const backup = await maintenance.createBackup({ databasePath: target.databasePath, backupsDir: target.backupsDir, appVersion: "0.1.0", reason: "manual" });
    const { createClient } = await import("@libsql/client");
    const client = createClient({ url: `file:${backup.file}` });
    try {
      const row = await client.execute({ sql: "SELECT markdown FROM ReportDocument WHERE id=?", args: [id] });
      expect(String(row.rows[0].markdown)).toContain("External edit");
    } finally { client.close(); }
    fs.writeFileSync(path.join(directory, `${id}.md`), "# More recent note");
    runDataCli("restore", ["--database", target.databasePath, "--file", backup.file, "--backups-dir", target.backupsDir, "--migrations-dir", migrationsDir]);
    expect(fs.readFileSync(path.join(directory, `${id}.md`), "utf8")).toContain("External edit");
    const archived = fs.readdirSync(path.join(root, "data")).find((name) => name.startsWith("reports.before-restore-"));
    expect(archived).toBeTruthy();
    expect(fs.readFileSync(path.join(root, "data", archived!, `${id}.md`), "utf8")).toBe("# More recent note");
  });

  test("import snapshots WAL content instead of only copying the main database file", () => {
    const source = tempRoot("import-wal-source");
    const destination = tempRoot("import-wal-dest");
    runBootstrapCli(source);
    runBootstrapCli(destination);

    execWalSql(paths(source).databasePath, 'CREATE TABLE "WalProbe" ("id" TEXT NOT NULL PRIMARY KEY, "value" TEXT)');
    execWalSql(paths(source).databasePath, 'INSERT INTO "WalProbe" ("id", "value") VALUES (?, ?)', ["row-1", "from-wal"]);
    execWalSql(paths(source).databasePath, "UPDATE AppConfig SET value = ? WHERE key = 'ai.policy'", [
      JSON.stringify({ mode: "hybrid", activeProviderId: "cloud", fallback: ["cloud"] }),
    ]);
    expect(fs.existsSync(`${paths(source).databasePath}-wal`)).toBe(true);
    expect(fs.statSync(`${paths(source).databasePath}-wal`).size).toBeGreaterThan(0);
    const sourceFiles = ["", "-wal", "-shm"].map((suffix) => paths(source).databasePath + suffix).filter(fs.existsSync);
    const hashes = sourceFiles.map(sha256);

    const result = runDataCli("import", [
      "--file", paths(source).databasePath,
      "--database", paths(destination).databasePath,
      "--backups-dir", paths(destination).backupsDir,
      "--migrations-dir", migrationsDir,
      "--app-version", "0.1.0",
      "--select-profile", "local_owner",
    ]);
    expect(result.status).toBe("ok");
    expect(queryCount(paths(destination).databasePath, "WalProbe")).toBe(1);
    expect(queryCount(paths(destination).databasePath, "AppConfig WHERE key = 'ai.policy' AND json_extract(value, '$.mode') = 'local_only'")).toBe(1);
    expect(sourceFiles.map(sha256)).toEqual(hashes);
  });

  test("a failed report publication rolls the restored database and original reports back together", async () => {
    const source = paths(tempRoot("report-publish-source"));
    const target = paths(tempRoot("report-publish-target"));
    runBootstrapCli(source.dataDir);
    runBootstrapCli(target.dataDir);
    execSql(target.databasePath, "CREATE TABLE RestoreRollbackProbe (id TEXT)");
    const reports = path.join(target.dataDir, "data", "reports");
    fs.mkdirSync(reports);
    fs.writeFileSync(path.join(reports, "personal.md"), "original notes");
    const maintenance = await loadMaintenance();
    const renameSync = fs.renameSync;
    const rename = fs.promises.rename;
    const failPublication = (from: fs.PathLike, to: fs.PathLike) => {
      if (String(from).includes("reports.incoming-") && String(to) === reports) {
        throw Object.assign(new Error("report publication fixture failure"), { code: "ENOSPC" });
      }
    };
    const syncSpy = vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
      failPublication(from, to);
      return renameSync(from, to);
    });
    const asyncSpy = vi.spyOn(fs.promises, "rename").mockImplementation(async (from, to) => {
      failPublication(from, to);
      return rename(from, to);
    });
    try {
      await expect(maintenance.restoreBackup({
        databasePath: target.databasePath, backupFile: source.databasePath,
        backupsDir: target.backupsDir, migrationsDir, appVersion: "0.1.0",
      })).rejects.toThrow("report publication fixture failure");
    } finally {
      syncSpy.mockRestore();
      asyncSpy.mockRestore();
    }
    expect(queryCount(target.databasePath, "sqlite_master WHERE name = 'RestoreRollbackProbe'")).toBe(1);
    expect(fs.readFileSync(path.join(reports, "personal.md"), "utf8")).toBe("original notes");
    expect(fs.existsSync(`${target.databasePath}.replace-journal`)).toBe(false);
  });

  test("report extraction refuses an existing destination and preserves its contents", () => {
    const source = paths(tempRoot("extract-existing-source"));
    runBootstrapCli(source.dataDir);
    const directory = tempRoot("extract-existing-destination");
    const existing = path.join(directory, "personal.md");
    fs.writeFileSync(existing, "existing report contents");
    expect(() => runDataCli("extract-reports", [
      "--database", source.databasePath, "--directory", directory,
    ])).toThrow(/目标文档目录已存在/);
    expect(fs.readFileSync(existing, "utf8")).toBe("existing report contents");
  });

  test("import runs in its own process, keeps the source intact and selects a profile", () => {
    const source = tempRoot("import-source");
    const destination = tempRoot("import-dest");
    runBootstrapCli(source);
    runBootstrapCli(destination);

    execSql(paths(source).databasePath, "INSERT INTO User (id, name, email) VALUES (?, ?, ?)", [
      "imported_profile",
      "旧资料",
      "old@example.com",
    ]);
    const sourceDb = paths(source).databasePath;
    const sourceHash = sha256(sourceDb);

    const result = runDataCli("import", [
      "--file", sourceDb,
      "--database", paths(destination).databasePath,
      "--backups-dir", paths(destination).backupsDir,
      "--migrations-dir", migrationsDir,
      "--app-version", "0.1.0",
      "--select-profile", "imported_profile",
    ]);

    expect(result.status).toBe("ok");
    expect(result.importedProfileId).toBe("imported_profile");
    expect(sha256(sourceDb)).toBe(sourceHash);

    const inspected = runDataCli("inspect", ["--file", paths(destination).databasePath]);
    expect((inspected.profiles as Array<{ id: string }>).some((profile) => profile.id === "imported_profile")).toBe(true);
  });

  test("restore still works when the current database is corrupt, preserving it separately", () => {
    const dataDir = tempRoot("restore-corrupt");
    runBootstrapCli(dataDir);
    const target = paths(dataDir);
    const backup = runDataCli("backup", [
      "--database", target.databasePath,
      "--backups-dir", target.backupsDir,
      "--app-version", "0.1.0",
    ]);
    fs.writeFileSync(target.databasePath, "corrupt-not-a-sqlite-file");

    const restored = runDataCli("restore", [
      "--database", target.databasePath,
      "--file", String(backup.file),
      "--backups-dir", target.backupsDir,
      "--migrations-dir", migrationsDir,
      "--app-version", "0.1.0",
    ]);
    expect(restored.status).toBe("ok");
    expect(restored.corruptCurrentPath).toBeTruthy();
    expect(fs.existsSync(String(restored.corruptCurrentPath))).toBe(true);
    expect(fs.readFileSync(String(restored.corruptCurrentPath), "utf8")).toContain("corrupt-not-a-sqlite-file");
  });

  test("restore creates a safety backup and rejects a backup with unknown migrations", () => {
    const dataDir = tempRoot("restore");
    runBootstrapCli(dataDir);
    const target = paths(dataDir);

    const backup = runDataCli("backup", [
      "--database", target.databasePath,
      "--backups-dir", target.backupsDir,
      "--app-version", "0.1.0",
    ]);
    const backupFile = String(backup.file);

    const restored = runDataCli("restore", [
      "--database", target.databasePath,
      "--file", backupFile,
      "--backups-dir", target.backupsDir,
      "--migrations-dir", migrationsDir,
      "--app-version", "0.1.0",
    ]);
    expect(restored.status).toBe("ok");
    expect(fs.existsSync(String(restored.safetyBackupFile))).toBe(true);

    const newer = path.join(target.backupsDir, "newer.db");
    fs.copyFileSync(backupFile, newer);
    execSql(
      newer,
      "INSERT INTO _prisma_migrations (id, checksum, finished_at, migration_name, started_at, applied_steps_count) VALUES (?, ?, CURRENT_TIMESTAMP, ?, CURRENT_TIMESTAMP, 1)",
      ["future", "0".repeat(64), "29990101000000_future"],
    );

    expect(() =>
      runDataCli("restore", [
        "--database", target.databasePath,
        "--file", newer,
        "--backups-dir", target.backupsDir,
        "--migrations-dir", migrationsDir,
        "--app-version", "0.1.0",
      ]),
    ).toThrow(/当前应用不认识/);
  });

  test("restore rejects incompatible migration content without replacing the live database", () => {
    const incoming = paths(tempRoot("checksum-incoming"));
    const target = paths(tempRoot("checksum-live"));
    runBootstrapCli(incoming.dataDir);
    runBootstrapCli(target.dataDir);
    execSql(incoming.databasePath, "UPDATE _prisma_migrations SET checksum = ?", ["0".repeat(64)]);
    const original = sha256(target.databasePath);

    expect(() => runDataCli("restore", [
      "--database", target.databasePath, "--file", incoming.databasePath,
      "--backups-dir", target.backupsDir, "--migrations-dir", migrationsDir,
    ])).toThrow(/迁移校验不一致/);
    expect(sha256(target.databasePath)).toBe(original);
  });

  test("bootstrap recovers the original database if the previous replacement was interrupted", () => {
    const target = paths(tempRoot("interrupted-replace"));
    runBootstrapCli(target.dataDir);
    execSql(target.databasePath, 'CREATE TABLE "RecoveryProbe" (id TEXT)');
    execSql(target.databasePath, 'INSERT INTO "RecoveryProbe" VALUES (?)', ["kept"]);
    fs.renameSync(target.databasePath, `${target.databasePath}.pre-replace`);

    expect(runBootstrapCli(target.dataDir).status).toBe("ready");
    expect(queryCount(target.databasePath, "RecoveryProbe")).toBe(1);
  });

  test("bootstrap rolls back an interrupted database, key and report replacement together", () => {
    const target = paths(tempRoot("journaled-replace"));
    runBootstrapCli(target.dataDir);
    execSql(target.databasePath, 'CREATE TABLE "RecoveryProbe" (id TEXT)');
    const keyFile = path.join(target.dataDir, "data", "secrets.key");
    const oldKey = crypto.randomBytes(32);
    const operationId = crypto.randomUUID();
    const journal = `${target.databasePath}.replace-journal`;
    const reports = path.join(target.dataDir, "data", "reports");
    const archivedReports = `${reports}.before-restore-${operationId}`;
    fs.mkdirSync(archivedReports);
    fs.writeFileSync(path.join(archivedReports, "personal.md"), "original report");
    fs.mkdirSync(reports);
    fs.writeFileSync(path.join(reports, "personal.md"), "interrupted replacement");
    fs.renameSync(target.databasePath, `${target.databasePath}.pre-replace-${operationId}`);
    fs.writeFileSync(target.databasePath, "interrupted replacement");
    fs.writeFileSync(`${keyFile}.pre-replace-${operationId}`, oldKey);
    fs.writeFileSync(keyFile, crypto.randomBytes(32));
    fs.writeFileSync(journal, JSON.stringify({
      pid: 99_999_999, operationId, replaceKey: true, replaceReports: true,
      existed: [true, false, false, false, true, true],
    }));

    expect(runBootstrapCli(target.dataDir).status).toBe("ready");
    expect(queryCount(target.databasePath, "RecoveryProbe")).toBe(0);
    expect(fs.readFileSync(keyFile)).toEqual(oldKey);
    expect(fs.readFileSync(path.join(reports, "personal.md"), "utf8")).toBe("original report");
    expect(fs.existsSync(archivedReports)).toBe(false);
    expect(fs.existsSync(journal)).toBe(false);
  });

  test("rejects the live database as an import or restore source", () => {
    const target = paths(tempRoot("same-file"));
    runBootstrapCli(target.dataDir);
    const original = sha256(target.databasePath);
    for (const command of ["import", "restore"]) {
      expect(() => runDataCli(command, [
        "--database", target.databasePath, "--file", target.databasePath,
        "--backups-dir", target.backupsDir, "--migrations-dir", migrationsDir,
      ])).toThrow(/请选择与当前数据库不同/);
    }
    expect(sha256(target.databasePath)).toBe(original);
  });

  test("checks that an imported key decrypts stored secrets before replacing the existing key", () => {
    const source = paths(tempRoot("key-source"));
    const target = paths(tempRoot("key-target"));
    runBootstrapCli(source.dataDir);
    runBootstrapCli(target.dataDir);
    const sourceKey = crypto.randomBytes(32);
    const oldKey = crypto.randomBytes(32);
    const keyPath = (dataDir: string) => path.join(dataDir, "data", "secrets.key");
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", sourceKey, iv);
    const encrypted = Buffer.concat([cipher.update("fixture-key"), cipher.final()]);
    const payload = ["origin-v1:v1", iv.toString("base64"), cipher.getAuthTag().toString("base64"), encrypted.toString("base64")].join(".");
    execSql(source.databasePath, "INSERT INTO AppConfig (id, key, category, value, updatedAt) VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)", [
      "fixture", "secrets.ai.test", "secrets", JSON.stringify(payload),
    ]);
    fs.writeFileSync(keyPath(source.dataDir), oldKey);
    fs.writeFileSync(keyPath(target.dataDir), oldKey);
    const args = [
      "--database", target.databasePath, "--file", source.databasePath,
      "--backups-dir", target.backupsDir, "--migrations-dir", migrationsDir,
      "--select-profile", "local_owner", "--secret-key", keyPath(source.dataDir),
    ];

    expect(runDataCli("import", args)).toMatchObject({ status: "ok", secretKeyCopied: false, secretKeyInvalid: true });
    expect(fs.readFileSync(keyPath(target.dataDir))).toEqual(oldKey);
    fs.writeFileSync(keyPath(source.dataDir), sourceKey);
    expect(runDataCli("import", args)).toMatchObject({ status: "ok", secretKeyCopied: true, secretKeyInvalid: false });
    expect(fs.readFileSync(keyPath(target.dataDir))).toEqual(sourceKey);
    const targetDataDir = path.dirname(keyPath(target.dataDir));
    const archivedKey = fs.readdirSync(targetDataDir).find((file) => file.startsWith("secrets.key.pre-import-"));
    expect(archivedKey).toBeDefined();
    expect(fs.readFileSync(path.join(targetDataDir, archivedKey!))).toEqual(oldKey);
  });

  test("moves a verified library to an empty folder while preserving reports, keys and the original", () => {
    const source = paths(tempRoot("move-source"));
    const destination = tempRoot("move-destination");
    runBootstrapCli(source.dataDir);
    const sourceData = path.join(source.dataDir, "data");
    const key = crypto.randomBytes(32);
    fs.writeFileSync(path.join(sourceData, "secrets.key"), key);
    fs.mkdirSync(path.join(sourceData, "reports"));
    const report = "# 手动补充的复盘\n保留我的 Markdown 修改。\n";
    fs.writeFileSync(path.join(sourceData, "reports", "interview-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.md"), report);
    const before = sha256(source.databasePath);

    const result = runDataCli("move-directory", [
      "--source-dir", sourceData, "--destination-dir", destination,
      "--migrations-dir", migrationsDir, "--app-version", "0.1.0",
    ]);
    const movedData = path.join(destination, "data");
    expect(result).toMatchObject({ status: "ok", dataDir: movedData });
    expect(fs.readFileSync(path.join(movedData, "secrets.key"))).toEqual(key);
    expect(fs.readFileSync(path.join(movedData, "reports", "interview-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.md"), "utf8")).toBe(report);
    expect(runBootstrapCli(destination).status).toBe("ready");
    expect(sha256(source.databasePath)).toBe(before);
    expect(fs.readFileSync(path.join(sourceData, "secrets.key"))).toEqual(key);
  });

  test("validates an existing library, its key state and document count before switching", () => {
    const source = paths(tempRoot("validate-library"));
    runBootstrapCli(source.dataDir);
    const id = "training-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    execSql(source.databasePath, "INSERT INTO ReportDocument (id, userId, kind, sourceId, title, fileName, markdown, revision, generatedRevision, updatedAt) VALUES (?, 'local_owner', 'training', 'task-2', 'Validated report', ?, '# saved', '', '', CURRENT_TIMESTAMP)", [
      id, `${id}.md`,
    ]);
    const result = runDataCli("validate-directory", [
      "--directory", path.join(source.dataDir, "data"),
      "--migrations-dir", migrationsDir, "--app-version", "0.1.0",
    ]);
    expect(result).toMatchObject({
      status: "ok",
      dataDir: path.join(source.dataDir, "data"),
      secretKeyStatus: "none",
      encryptedSecretCount: 0,
      reportCount: 1,
    });
  });

  test("reports a missing key when encrypted model secrets exist", () => {
    const source = paths(tempRoot("validate-key-missing"));
    runBootstrapCli(source.dataDir);
    execSql(source.databasePath, "INSERT INTO AppConfig (id, key, value, category, updatedAt) VALUES ('secret-fixture', 'secrets.ai.local', '\"origin-v1:v1.a.b.c\"', 'secrets', CURRENT_TIMESTAMP)");
    const result = runDataCli("validate-directory", [
      "--directory", path.join(source.dataDir, "data"),
      "--migrations-dir", migrationsDir, "--app-version", "0.1.0",
    ]);
    expect(result).toMatchObject({ status: "ok", secretKeyStatus: "missing", encryptedSecretCount: 1 });
  });

  test("refuses a nonempty destination without overwriting either library", () => {
    const source = paths(tempRoot("move-nonempty-source"));
    const destination = tempRoot("move-nonempty-target");
    runBootstrapCli(source.dataDir);
    const protectedFile = path.join(destination, "personal.md");
    fs.writeFileSync(protectedFile, "existing content");
    const before = sha256(source.databasePath);
    expect(() => runDataCli("move-directory", [
      "--source-dir", path.join(source.dataDir, "data"), "--destination-dir", destination,
      "--migrations-dir", migrationsDir,
    ])).toThrow(/空文件夹/);
    expect(fs.readFileSync(protectedFile, "utf8")).toBe("existing content");
    expect(sha256(source.databasePath)).toBe(before);
  });

  test("preserves existing destination contents even when their directory name resembles migration staging", () => {
    const source = paths(tempRoot("move-staging-source"));
    const destination = tempRoot("move-staging-target");
    runBootstrapCli(source.dataDir);
    const existing = path.join(destination, ".mianjingbao-incoming-ABC123");
    fs.mkdirSync(existing);
    const protectedFile = path.join(existing, "personal.md");
    fs.writeFileSync(protectedFile, "unconfirmed migration contents");
    expect(() => runDataCli("move-directory", [
      "--source-dir", path.join(source.dataDir, "data"), "--destination-dir", destination,
      "--migrations-dir", migrationsDir,
    ])).toThrow(/空文件夹/);
    expect(fs.readFileSync(protectedFile, "utf8")).toBe("unconfirmed migration contents");
  });

  test("rolls back an interrupted storage activation and commits a successful activation", async () => {
    const storage = await import(/* @vite-ignore */ pathToFileURL(path.join(repoRoot, "apps", "desktop", "lib", "storage.cjs")).href);
    const configRoot = tempRoot("storage-config");
    const oldData = path.join(configRoot, "data");
    const nextData = tempRoot("storage-selected");
    fs.mkdirSync(oldData);
    storage.beginStorageSwitch(configRoot, nextData, oldData);
    expect(storage.resolveStorageDataDir(configRoot)).toBe(nextData);
    expect(storage.resolveStorageDataDir(configRoot)).toBe(oldData);
    storage.beginStorageSwitch(configRoot, nextData, oldData);
    expect(storage.resolveStorageDataDir(configRoot)).toBe(nextData);
    storage.confirmStorageSwitch(configRoot);
    expect(storage.resolveStorageDataDir(configRoot)).toBe(nextData);
  });
});
