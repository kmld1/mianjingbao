import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { Client } from "@libsql/client";

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const MIGRATIONS_DIR = path.join(APP_DIR, "prisma", "migrations");
const RUNTIME_LOCK_FILENAME = "runtime.lock";
const execFileAsync = promisify(execFile);

export interface BackupMeta {
  backupVersion: 1;
  createdAt: string;
  appVersion: string;
  databaseProvider: string;
  sha256: string;
  size: number;
  sqliteVersion: string;
  migrationNames: string[];
  migrationHash: string;
}

export interface RestoreReport {
  status: "ok" | "backup_older_than_app";
  backupFile: string;
  restoredSha256: string;
  safetyBackupFile?: string;
  migrationCase: "same" | "backup_older" | "backup_newer";
  removedRuntimeLock: boolean;
}

export class RestoreError extends Error {
  constructor(message: string, public readonly code: string) {
    super(message);
    this.name = "RestoreError";
  }
}

export function migrationListHash(names: string[]): string {
  return crypto.createHash("sha256").update(names.join("\n")).digest("hex").slice(0, 16);
}

export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

export function escapeSqlLiteral(value: string): string {
  return value.replace(/'/g, "''");
}

function timestamp(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}` +
    `-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  );
}

function sha256File(file: string): string {
  const hash = crypto.createHash("sha256");
  hash.update(fs.readFileSync(file));
  return hash.digest("hex");
}

export function listAppMigrations(): string[] {
  return fs
    .readdirSync(MIGRATIONS_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && /^\d+_/.test(entry.name))
    .map((entry) => entry.name)
    .sort();
}

async function inspectSqliteFile(databasePath: string, snapshotPath?: string, reportsDir?: string): Promise<{
  integrity: string;
  migrationNames: string[];
  sqliteVersion: string;
}> {
  // Windows 上 libsql.close() 后原生语句可能仍占用文件，子进程退出后才能安全删除或替换。
  const script = path.join(/* turbopackIgnore: true */ APP_DIR, "scripts", "sqlite-file-task.mjs");
  const args = [script, databasePath, snapshotPath ?? "", reportsDir ?? ""];
  const { stdout } = await execFileAsync(process.execPath, args, { windowsHide: true });
  return JSON.parse(stdout);
}

export interface CreateBackupOptions {
  backupsDir: string;
  reportsDir?: string;
  appVersion?: string;
  databaseProvider?: string;
  maxKeep?: number;
}

export async function createBackup(
  source: Client | string,
  opts: CreateBackupOptions
): Promise<{ file: string; meta: BackupMeta }> {
  fs.mkdirSync(opts.backupsDir, { recursive: true });
  let file = path.join(opts.backupsDir, `mianjingbao-${timestamp()}.db`);
  let attempt = 0;
  while (fs.existsSync(file) && attempt < 100) {
    attempt += 1;
    file = path.join(opts.backupsDir, `mianjingbao-${timestamp()}-${attempt}.db`);
  }

  if (typeof source === "string") {
    const { integrity } = await inspectSqliteFile(source, file);
    if (integrity !== "ok") {
      throw new RestoreError(`当前数据库完整性异常，已中止恢复：${integrity}`, "CURRENT_DB_BROKEN");
    }
  } else {
    await source.execute(`VACUUM INTO '${escapeSqlLiteral(file)}'`);
  }

  if (opts.reportsDir) {
    try {
      await inspectSqliteFile(file, undefined, opts.reportsDir);
    } catch (error) {
      for (const suffix of ["", "-wal", "-shm"]) fs.rmSync(`${file}${suffix}`, { force: true });
      throw error;
    }
  }

  const verify = await verifyBackupFile(file);
  if (!verify.ok) {
    fs.rmSync(file, { force: true });
    throw new RestoreError(`备份完整性校验失败：${verify.error ?? "unknown"}`, "BACKUP_VERIFY_FAILED");
  }

  const meta: BackupMeta = {
    backupVersion: 1,
    createdAt: new Date().toISOString(),
    appVersion: opts.appVersion ?? "0.1.0",
    databaseProvider: opts.databaseProvider ?? "sqlite",
    sha256: verify.sha256,
    size: verify.size,
    sqliteVersion: verify.sqliteVersion,
    migrationNames: verify.migrationNames,
    migrationHash: migrationListHash(verify.migrationNames),
  };
  fs.writeFileSync(`${file}.meta.json`, JSON.stringify(meta, null, 2));

  applyRetention(opts.backupsDir, opts.maxKeep ?? 10);
  return { file, meta };
}

export interface VerifyBackupResult {
  ok: boolean;
  error?: string;
  sha256: string;
  size: number;
  sqliteVersion: string;
  migrationNames: string[];
}

export async function verifyBackupFile(file: string): Promise<VerifyBackupResult> {
  const failure = (error: string): VerifyBackupResult => ({
    ok: false,
    error,
    sha256: "",
    size: 0,
    sqliteVersion: "",
    migrationNames: [],
  });

  if (!fs.existsSync(file)) return failure("文件不存在");

  const header = fs.readFileSync(file).subarray(0, 16);
  if (!header.equals(Buffer.from("SQLite format 3\u0000", "binary"))) {
    return failure("不是有效的 SQLite 数据库文件");
  }

  try {
    const { integrity, migrationNames, sqliteVersion } = await inspectSqliteFile(file);
    if (integrity !== "ok") return failure(`integrity_check: ${integrity}`);
    return {
      ok: true,
      sha256: sha256File(file),
      size: fs.statSync(file).size,
      sqliteVersion,
      migrationNames,
    };
  } catch (err) {
    return failure(err instanceof Error ? err.message : String(err));
  }
}

export interface RuntimeLock {
  pid: number;
  startedAt: string;
  databasePath: string;
  appVersion: string;
}

export function runtimeLockPath(dataDir: string): string {
  return path.join(/* turbopackIgnore: true */ dataDir, RUNTIME_LOCK_FILENAME);
}

export function writeRuntimeLock(dataDir: string, databasePath: string, appVersion: string): RuntimeLock {
  const lock: RuntimeLock = {
    pid: process.pid,
    startedAt: new Date().toISOString(),
    databasePath,
    appVersion,
  };
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(runtimeLockPath(dataDir), JSON.stringify(lock, null, 2));
  return lock;
}

export function cleanupRuntimeLock(dataDir: string, ownPid: number): boolean {
  const lockPath = runtimeLockPath(dataDir);
  if (!fs.existsSync(lockPath)) return false;
  try {
    const lock = JSON.parse(fs.readFileSync(lockPath, "utf8")) as RuntimeLock;
    if (lock.pid !== ownPid) return false;
    fs.rmSync(lockPath, { force: true });
    return true;
  } catch {
    return false;
  }
}

export function readRuntimeLock(dataDir: string): RuntimeLock | null {
  const lockPath = runtimeLockPath(dataDir);
  if (!fs.existsSync(lockPath)) return null;
  try {
    const lock = JSON.parse(fs.readFileSync(lockPath, "utf8")) as RuntimeLock;
    if (!Number.isFinite(lock.pid)) return null;
    return lock;
  } catch {
    return null;
  }
}

async function replaceDatabaseFile(databasePath: string, stagingPath: string): Promise<void> {
  const oldPath = `${databasePath}.pre-restore`;
  fs.rmSync(oldPath, { force: true });
  await fs.promises.rename(databasePath, oldPath);
  try {
    await fs.promises.rename(stagingPath, databasePath);
  } catch (err) {
    await fs.promises.rename(oldPath, databasePath);
    throw err;
  }
  for (const suffix of ["-wal", "-shm"]) {
    fs.rmSync(`${databasePath}${suffix}`, { force: true });
    fs.rmSync(`${oldPath}${suffix}`, { force: true });
  }
  fs.rmSync(oldPath, { force: true });
}

export interface RestoreOptions {
  databasePath: string;
  backupsDir: string;
  dataDir: string;
  confirmed: boolean;
  appVersion?: string;
}

export async function restoreBackup(
  backupFile: string,
  opts: RestoreOptions
): Promise<RestoreReport> {
  if (!opts.confirmed) {
    throw new RestoreError("需要 --yes 显式确认才能执行恢复", "CONFIRM_REQUIRED");
  }

  const lock = readRuntimeLock(opts.dataDir);
  let removedRuntimeLock = false;
  if (lock) {
    if (isProcessAlive(lock.pid)) {
      throw new RestoreError("面经宝服务仍在运行。请先停止服务，再执行数据库恢复。", "RUNTIME_ACTIVE");
    }
    fs.rmSync(runtimeLockPath(opts.dataDir), { force: true });
    removedRuntimeLock = true;
  }

  const verify = await verifyBackupFile(backupFile);
  if (!verify.ok) {
    throw new RestoreError(`备份文件校验失败：${verify.error ?? "unknown"}`, "BACKUP_INVALID");
  }

  const appMigrations = listAppMigrations();
  const backupNames = verify.migrationNames;
  const isPrefix = backupNames.every((name, index) => appMigrations[index] === name);
  let migrationCase: RestoreReport["migrationCase"];
  if (backupNames.length === appMigrations.length && isPrefix) {
    migrationCase = "same";
  } else if (backupNames.length < appMigrations.length && isPrefix) {
    migrationCase = "backup_older";
  } else {
    throw new RestoreError("备份包含当前应用不认识的 migration，拒绝恢复（备份版本可能比应用新）", "BACKUP_SCHEMA_NEWER_THAN_APP");
  }

  fs.mkdirSync(opts.backupsDir, { recursive: true });
  let safetyBackupFile: string | undefined;
  const hadCurrent = fs.existsSync(opts.databasePath);
  if (hadCurrent) {
    const safety = await createBackup(opts.databasePath, {
      backupsDir: opts.backupsDir,
      reportsDir: path.join(opts.dataDir, "reports"),
      appVersion: opts.appVersion,
      maxKeep: 999,
    });
    safetyBackupFile = safety.file;
  }

  const databaseDir = path.dirname(opts.databasePath);
  const stagingPath = path.join(databaseDir, `restore-staging-${crypto.randomUUID()}.db`);
  // 文档正文随数据库恢复；旧目录先归档，避免外部旧文件被误同步回新库。
  const reportsDir = path.join(opts.dataDir, "reports");
  const reportsArchive = `${reportsDir}.before-restore-${timestamp()}-${crypto.randomUUID()}`;
  let reportsMoved = false;
  try {
    if (!hadCurrent) fs.mkdirSync(databaseDir, { recursive: true });
    fs.copyFileSync(backupFile, stagingPath);
    if (sha256File(stagingPath) !== verify.sha256) {
      throw new RestoreError("staging 校验失败：备份文件哈希不匹配", "STAGING_INVALID");
    }
    if (fs.existsSync(reportsDir)) {
      fs.renameSync(reportsDir, reportsArchive);
      reportsMoved = true;
    }

    if (hadCurrent) {
      await replaceDatabaseFile(opts.databasePath, stagingPath);
    } else {
      await fs.promises.link(stagingPath, opts.databasePath);
    }
  } catch (err) {
    if (reportsMoved) fs.renameSync(reportsArchive, reportsDir);
    if (err instanceof RestoreError) throw err;
    throw new RestoreError(`原子替换失败，已回滚：${err instanceof Error ? err.message : String(err)}`, "REPLACE_FAILED");
  } finally {
    await fs.promises.rm(stagingPath, { force: true }).catch(() => {});
  }

  const finalVerify = await verifyBackupFile(opts.databasePath);
  if (!finalVerify.ok) {
    throw new RestoreError(`恢复后校验失败：${finalVerify.error ?? "unknown"}`, "POST_RESTORE_VERIFY_FAILED");
  }

  return {
    status: migrationCase === "backup_older" ? "backup_older_than_app" : "ok",
    backupFile,
    restoredSha256: finalVerify.sha256,
    safetyBackupFile,
    migrationCase,
    removedRuntimeLock,
  };
}

function applyRetention(backupsDir: string, maxKeep: number): void {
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
