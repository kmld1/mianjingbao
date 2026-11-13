/**
 * 本机数据维护：备份、校验、导入与离线恢复。
 *
 * 由 Electron 主进程以 Electron-as-Node 调用；文件路径只来自主进程对话框，
 * 脚本自身不读取渲染进程提供的任意路径。
 */
import crypto from "node:crypto";
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { createClient } from "@libsql/client";
import { recoverDatabaseReplacement, replaceDatabase, secretKeyPath, SQLITE_SIDECARS } from "./replace-database.mjs";

const execFileAsync = promisify(execFile);
const scriptDir = path.dirname(fileURLToPath(import.meta.url));

function sqliteTaskPath() {
  const candidates = [
    path.join(scriptDir, "sqlite-file-task.mjs"),
    path.resolve(scriptDir, "..", "..", "web", "scripts", "sqlite-file-task.mjs"),
  ];
  const found = candidates.find((candidate) => fs.existsSync(candidate));
  if (!found) throw new DataError("SQLITE_TASK_MISSING", "找不到 sqlite-file-task.mjs");
  return found;
}

async function runSqliteTask(args) {
  const { stdout } = await execFileAsync(process.execPath, [sqliteTaskPath(), ...args], {
    windowsHide: true,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
  });
  return JSON.parse(stdout.trim().split("\n").filter(Boolean).pop() || "{}");
}

async function snapshotDatabase(databasePath, snapshotPath) {
  let result;
  try {
    result = await runSqliteTask([databasePath, snapshotPath]);
  } catch (err) {
    throw new DataError("DATABASE_BROKEN", `数据库无法读取或完整性异常：${err instanceof Error ? err.message : String(err)}`, err);
  }
  if (result.integrity !== "ok") {
    throw new DataError("DATABASE_BROKEN", `当前数据库完整性异常：${result.integrity}`);
  }
}

async function inspectViaTask(file) {
  return runSqliteTask([file]);
}

async function runJsonScript(script, args) {
  try {
    const { stdout } = await execFileAsync(process.execPath, [script, ...args], {
      windowsHide: true,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
    });
    return JSON.parse(stdout.trim().split("\n").pop() || "{}");
  } catch (error) {
    let details;
    try { details = JSON.parse(error.stderr?.trim().split("\n").pop() || "{}").error; } catch {}
    if (details?.code && details?.message) throw new DataError(details.code, details.message, error);
    throw error;
  }
}

const SQLITE_HEADER = Buffer.from("SQLite format 3\u0000", "binary");

class DataError extends Error {
  constructor(code, message, cause) {
    super(message, { cause });
    this.name = "DataError";
    this.code = code;
  }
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

function backupFileName(backupsDir) {
  fs.mkdirSync(backupsDir, { recursive: true });
  let file = path.join(backupsDir, `mianjingbao-${timestamp()}.db`);
  let attempt = 0;
  while (fs.existsSync(file) && attempt < 100) {
    attempt += 1;
    file = path.join(backupsDir, `mianjingbao-${timestamp()}-${attempt}.db`);
  }
  return file;
}

function applyRetention(backupsDir, protectedFile, maxKeep = 20) {
  const files = fs
    .readdirSync(backupsDir)
    .filter((name) => /^mianjingbao-\d{8}-\d{6}(-\d+)?\.db$/.test(name))
    .map((name) => ({ name, mtime: fs.statSync(path.join(backupsDir, name)).mtimeMs }))
    .sort((a, b) => a.mtime - b.mtime);
  const protectedPath = protectedFile && fs.realpathSync(protectedFile);
  const removable = files.filter(({ name }) => !protectedPath || fs.realpathSync(path.join(backupsDir, name)) !== protectedPath);
  for (const file of removable.slice(0, Math.max(0, files.length - maxKeep))) {
    fs.rmSync(path.join(backupsDir, file.name), { force: true });
    fs.rmSync(path.join(backupsDir, `${file.name}.meta.json`), { force: true });
  }
}

async function withSnapshotClient(file, fn) {
  if (!fs.existsSync(file)) throw new DataError("FILE_NOT_FOUND", `文件不存在：${file}`);
  const stat = fs.statSync(file);
  if (stat.size < 512) throw new DataError("FILE_TOO_SMALL", "不是有效的 SQLite 数据库文件");
  const header = fs.readFileSync(file).subarray(0, 16);
  if (!header.equals(SQLITE_HEADER)) {
    throw new DataError("NOT_SQLITE", "不是有效的 SQLite 数据库文件");
  }
  const client = createClient({ url: `file:${file}` });
  try {
    await client.execute("PRAGMA query_only = ON");
    return await fn(client);
  } finally {
    try {
      await client.close();
    } catch {
      // 关闭失败不影响校验结果。
    }
  }
}

function inputFiles(file) {
  return ["", "-wal", "-journal"].map((suffix) => {
    const stat = fs.statSync(file + suffix, { throwIfNoEntry: false });
    return { suffix, stat };
  });
}

async function removeWithRetry(target) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      fs.rmSync(target, { recursive: true, force: true });
      return;
    } catch (error) {
      if (attempt >= 19 || !["EPERM", "EBUSY", "ENOTEMPTY"].includes(error?.code)) throw error;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
}

async function withInputCopy(file, useCopy) {
  const before = inputFiles(file);
  if (!before[0].stat?.isFile()) throw new DataError("FILE_NOT_FOUND", "找不到可读取的数据库文件。");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "mjb-database-input-"));
  const copy = path.join(directory, "input.db");
  try {
    for (const { suffix, stat } of before) {
      if (stat) fs.copyFileSync(file + suffix, copy + suffix);
    }
    const after = inputFiles(file);
    if (before.some(({ stat }, index) => {
      const next = after[index].stat;
      return stat?.ino !== next?.ino || stat?.size !== next?.size ||
        stat?.mtimeMs !== next?.mtimeMs || stat?.ctimeMs !== next?.ctimeMs;
    })) {
      throw new DataError("SOURCE_CHANGED", "源数据库正在变化，请停止使用旧库后重试。");
    }
    return await useCopy(copy);
  } finally {
    await removeWithRetry(directory);
  }
}

function assertExternalSource(source, destination) {
  if (!fs.existsSync(destination)) return;
  const from = fs.realpathSync(source);
  const to = fs.realpathSync(destination);
  const fromStat = fs.statSync(from);
  const toStat = fs.statSync(to);
  if (from === to || (fromStat.ino && fromStat.ino === toStat.ino && fromStat.dev === toStat.dev)) {
    throw new DataError("SAME_DATABASE", "请选择与当前数据库不同的备份或旧数据库。");
  }
}

async function readMigrationNames(client) {
  const table = await client.execute(
    "SELECT name FROM sqlite_master WHERE type='table' AND name='_prisma_migrations'",
  );
  if (table.rows.length === 0) {
    throw new DataError("UNMANAGED_DATABASE", "数据库缺少 _prisma_migrations，无法确认版本");
  }
  const rows = await client.execute(
    "SELECT migration_name, finished_at, rolled_back_at FROM _prisma_migrations",
  );
  return rows.rows
    .filter((row) => row.finished_at !== null && row.rolled_back_at === null)
    .map((row) => String(row.migration_name))
    .sort();
}

async function readProfiles(client) {
  const table = await client.execute(
    "SELECT name FROM sqlite_master WHERE type='table' AND name='User'",
  );
  if (table.rows.length === 0) return [];
  const result = await client.execute(
    "SELECT id, name, email FROM User WHERE id <> 'system_seed_001' ORDER BY createdAt ASC, id ASC",
  );
  return result.rows.map((row) => ({
    id: String(row.id),
    name: String(row.name ?? ""),
    email: row.email === null ? null : String(row.email),
  }));
}

async function readEncryptedSecrets(client) {
  const table = await client.execute(
    "SELECT name FROM sqlite_master WHERE type='table' AND name='AppConfig'",
  );
  if (table.rows.length === 0) return [];
  const result = await client.execute(
    "SELECT value FROM AppConfig WHERE key LIKE 'secrets.ai.%'",
  );
  return result.rows.map((row) => String(row.value));
}

function keyDecryptsSecrets(file, encryptedSecrets) {
  if (!file || encryptedSecrets.length === 0) return false;
  try {
    const key = fs.readFileSync(file);
    if (key.length !== 32) return false;
    for (const raw of encryptedSecrets) {
      const value = raw.startsWith('"') ? JSON.parse(raw) : raw;
      const [version, iv, tag, encrypted, ...rest] = value.replace(/^origin-v1:/, "").split(".");
      if (version !== "v1" || !iv || !tag || !encrypted || rest.length) return false;
      const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64"));
      decipher.setAuthTag(Buffer.from(tag, "base64"));
      decipher.update(Buffer.from(encrypted, "base64"));
      decipher.final();
    }
    return true;
  } catch {
    return false;
  }
}

async function inspectSnapshot(file, candidateKeyFile) {
  const info = await withSnapshotClient(file, async (client) => {
    const integrity = await client.execute("PRAGMA integrity_check");
    const integrityValue = String(integrity.rows[0]?.integrity_check ?? "unknown");
    if (integrityValue !== "ok") {
      throw new DataError("INTEGRITY_FAILED", `数据库完整性检查失败：${integrityValue}`);
    }
    const encryptedSecrets = await readEncryptedSecrets(client);
    const reportTable = await client.execute("SELECT name FROM sqlite_master WHERE type='table' AND name='ReportDocument'");
    const reportCount = reportTable.rows.length
      ? Number((await client.execute("SELECT COUNT(*) AS count FROM ReportDocument WHERE status = 'active'")).rows[0]?.count ?? 0)
      : 0;
    return {
      migrationNames: await readMigrationNames(client),
      profiles: await readProfiles(client),
      encryptedSecretCount: encryptedSecrets.length,
      reportCount,
      ...(candidateKeyFile ? { keyMatches: keyDecryptsSecrets(candidateKeyFile, encryptedSecrets) } : {}),
    };
  });

  return {
    ok: true,
    sha256: sha256File(file),
    size: fs.statSync(file).size,
    profiles: info.profiles,
    migrationNames: info.migrationNames,
    encryptedSecretCount: info.encryptedSecretCount,
    reportCount: info.reportCount,
    ...(candidateKeyFile ? { keyMatches: info.keyMatches } : {}),
    needsProfileSelection: info.profiles.length > 1,
  };
}

function inspectInChild(file, candidateKeyFile) {
  const args = ["inspect-snapshot", "--file", file];
  if (candidateKeyFile) args.push("--secret-key", candidateKeyFile);
  return runJsonScript(fileURLToPath(import.meta.url), args);
}

async function inspectFile(file) {
  return withInputCopy(file, (copy) => inspectInChild(copy));
}

async function prepareReplacement(stagingPath, { migrationsDir, appVersion, selectProfileId, candidateKeyFile }) {
  const args = ["--staging-database", stagingPath, "--migrations-dir", migrationsDir, "--app-version", appVersion];
  if (selectProfileId) args.push("--select-profile", selectProfileId, "--reset-ai-policy");
  const result = await runJsonScript(path.join(scriptDir, "desktop-bootstrap.mjs"), args);
  if (result.status !== "ready") {
    throw new DataError("PROFILE_SELECTION_REQUIRED", "此数据库含多个资料，请使用导入并选择要继续使用的资料。");
  }
  return inspectInChild(stagingPath, candidateKeyFile);
}

async function createBackup({ databasePath, backupsDir, appVersion, reason = "manual", protectedFile }) {
  if (!fs.existsSync(databasePath)) {
    throw new DataError("DATABASE_MISSING", "当前还没有可备份的数据库");
  }
  const file = backupFileName(backupsDir);
  await snapshotDatabase(databasePath, file);
  try {
    await includeReportFiles(file, path.join(path.dirname(path.dirname(databasePath)), "reports"));
  } catch (error) {
    fs.rmSync(file, { force: true });
    throw error;
  }

  const verify = await inspectViaTask(file);
  if (verify.integrity !== "ok") {
    fs.rmSync(file, { force: true });
    throw new DataError("BACKUP_VERIFY_FAILED", `备份完整性检查失败：${verify.integrity}`);
  }
  const inspected = {
    migrationNames: Array.isArray(verify.migrationNames) ? verify.migrationNames : [],
  };

  const meta = {
    backupVersion: 1,
    createdAt: new Date().toISOString(),
    appVersion,
    databaseProvider: "sqlite",
    sha256: sha256File(file),
    size: fs.statSync(file).size,
    migrationNames: inspected.migrationNames,
    migrationHash: crypto
      .createHash("sha256")
      .update(inspected.migrationNames.join("\n"))
      .digest("hex")
      .slice(0, 16),
    reason,
  };
  fs.writeFileSync(`${file}.meta.json`, JSON.stringify(meta, null, 2));
  applyRetention(backupsDir, protectedFile);
  return { file, meta };
}

async function includeReportFiles(snapshotPath, directory) {
  if (!fs.existsSync(directory)) return;
  if (fs.lstatSync(directory).isSymbolicLink()) throw new DataError("REPORT_LINK_UNSUPPORTED", "文档文件夹是链接，无法安全备份。");
  const client = createClient({ url: `file:${snapshotPath}` });
  try {
    const table = await client.execute("SELECT name FROM sqlite_master WHERE type='table' AND name='ReportDocument'");
    if (!table.rows.length) return;
    const rows = await client.execute("SELECT id, markdown FROM ReportDocument WHERE status = 'active'");
    for (const row of rows.rows) {
      const id = String(row.id);
      if (!/^(interview|training|history)-[a-f0-9]{32}$/.test(id)) continue;
      const file = path.join(directory, `${id}.md`);
      const info = fs.lstatSync(file, { throwIfNoEntry: false });
      if (!info) continue;
      if (!info.isFile() || info.isSymbolicLink() || info.size > 2 * 1024 * 1024) throw new DataError("REPORT_INVALID", "文档文件过大或无法读取，请检查后重试备份。");
      const markdown = fs.readFileSync(file, "utf8");
      if (markdown === String(row.markdown)) continue;
      await client.execute({
        sql: "UPDATE ReportDocument SET markdown = ?, revision = ?, userEditedAt = COALESCE(userEditedAt, CURRENT_TIMESTAMP) WHERE id = ?",
        args: [markdown, crypto.createHash("sha256").update(markdown).digest("hex"), id],
      });
    }
    await client.execute("PRAGMA wal_checkpoint(TRUNCATE)");
  } finally { await client.close(); }
}

/** 在独立进程中写出文档目录，避免 Windows 上数据库句柄阻塞随后的目录替换。 */
async function extractReportFiles({ database, directory }) {
  const client = createClient({ url: `file:${database}` });
  let created = false;
  try {
    const table = await client.execute("SELECT name FROM sqlite_master WHERE type='table' AND name='ReportDocument'");
    if (!table.rows.length) return { status: "ok", count: 0, created: false };
    const target = fs.lstatSync(directory, { throwIfNoEntry: false });
    if (target) throw new DataError("REPORT_TARGET_EXISTS", "目标文档目录已存在，已停止恢复。");
    fs.mkdirSync(directory, { mode: 0o700 });
    created = true;
    const rows = await client.execute("SELECT id, markdown FROM ReportDocument WHERE status = 'active'");
    let count = 0;
    for (const row of rows.rows) {
      const id = String(row.id);
      if (!/^(interview|training|history)-[a-f0-9]{32}$/.test(id)) continue;
      const markdown = String(row.markdown);
      const file = path.join(directory, `${id}.md`);
      fs.writeFileSync(file, markdown, { flag: "wx", mode: 0o600 });
      if (fs.readFileSync(file, "utf8") !== markdown) {
        throw new DataError("REPORT_WRITE_FAILED", "恢复文档校验失败，原资料库未改动。");
      }
      count += 1;
    }
    return { status: "ok", count, created: true };
  } catch (error) {
    if (created) fs.rmSync(directory, { recursive: true, force: true });
    throw error;
  } finally { await client.close(); }
}

async function buildReportDirectory(stagedDatabase) {
  const directory = `${path.dirname(stagedDatabase)}/reports.incoming-${crypto.randomUUID()}`;
  try {
    const result = await runJsonScript(fileURLToPath(import.meta.url), [
      "extract-reports", "--database", stagedDatabase, "--directory", directory,
    ]);
    return result.created ? directory : null;
  } catch (error) {
    fs.rmSync(directory, { recursive: true, force: true });
    throw error;
  }
}

async function replaceWithReportArchive(databasePath, stagedDatabase, stagedKey) {
  const incoming = await buildReportDirectory(stagedDatabase);
  try {
    await replaceDatabase(databasePath, stagedDatabase, stagedKey, incoming);
  } finally {
    if (incoming) fs.rmSync(incoming, { recursive: true, force: true });
  }
}

function replacementPath(databasePath) {
  const directory = path.dirname(databasePath);
  fs.mkdirSync(directory, { recursive: true });
  return path.join(directory, `replacement-${crypto.randomUUID()}.db`);
}

function preserveCorruptDatabase(databasePath) {
  const preserved = `${databasePath}.corrupt-${timestamp()}-${crypto.randomUUID()}`;
  for (const suffix of ["", ...SQLITE_SIDECARS]) {
    if (fs.existsSync(databasePath + suffix)) fs.copyFileSync(databasePath + suffix, preserved + suffix);
  }
  return preserved;
}

async function restoreBackup({ databasePath, backupFile, backupsDir, appVersion, migrationsDir }) {
  assertExternalSource(backupFile, databasePath);
  const stagingPath = replacementPath(databasePath);
  try {
    await withInputCopy(backupFile, (copy) => snapshotDatabase(copy, stagingPath));
    const prepared = await prepareReplacement(stagingPath, { migrationsDir, appVersion });
    let safetyBackupFile;
    let corruptCurrentPath;
    if (fs.existsSync(databasePath)) {
      try {
        const safety = await createBackup({ databasePath, backupsDir, appVersion, reason: "pre-restore", protectedFile: backupFile });
        safetyBackupFile = safety.file;
      } catch (error) {
        if (error?.code !== "DATABASE_BROKEN" && error?.code !== "BACKUP_VERIFY_FAILED") throw error;
        corruptCurrentPath = preserveCorruptDatabase(databasePath);
      }
    }
    await replaceWithReportArchive(databasePath, stagingPath);
    return {
      status: "ok",
      restoredSha256: prepared.sha256,
      safetyBackupFile,
      corruptCurrentPath,
      migrationNames: prepared.migrationNames,
    };
  } finally {
    fs.rmSync(stagingPath, { force: true });
  }
}

function stageSecretKey(file, destination) {
  if (!file) return false;
  let key;
  try { key = fs.readFileSync(file); } catch { return false; }
  if (key.length !== 32) return false;
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.writeFileSync(destination, key, { mode: 0o600, flag: "wx" });
  return true;
}

async function importDatabase({ sourceFile, databasePath, backupsDir, appVersion, migrationsDir, selectProfileId, secretKeyFile }) {
  assertExternalSource(sourceFile, databasePath);
  return withInputCopy(sourceFile, async (copy) => {
    const inspected = await inspectInChild(copy);
    if (inspected.profiles.length === 0) {
      throw new DataError("NO_PROFILE", "旧库中没有可继续使用的本地资料");
    }
    if (!selectProfileId) {
      return { status: "needs_profile_selection", profiles: inspected.profiles };
    }
    if (!inspected.profiles.some((profile) => profile.id === selectProfileId)) {
      throw new DataError("PROFILE_NOT_FOUND", "选择的资料不在旧库中");
    }

    const stagingPath = replacementPath(databasePath);
    const keyPath = secretKeyPath(databasePath);
    const stagedKey = `${keyPath}.incoming-${crypto.randomUUID()}`;
    try {
      await snapshotDatabase(copy, stagingPath);
      const hasCandidateKey = stageSecretKey(secretKeyFile, stagedKey);
      const prepared = await prepareReplacement(stagingPath, {
        migrationsDir, appVersion, selectProfileId,
        candidateKeyFile: hasCandidateKey ? stagedKey : undefined,
      });
      const secretKeyCopied = prepared.keyMatches === true;
      let safetyBackupFile;
      if (fs.existsSync(databasePath)) {
        const safety = await createBackup({ databasePath, backupsDir, appVersion, reason: "pre-import", protectedFile: sourceFile });
        safetyBackupFile = safety.file;
      }
      if (secretKeyCopied && fs.existsSync(keyPath)) {
        fs.copyFileSync(keyPath, `${keyPath}.pre-import-${timestamp()}-${crypto.randomUUID()}`, fs.constants.COPYFILE_EXCL);
      }
      await replaceWithReportArchive(databasePath, stagingPath, secretKeyCopied ? stagedKey : undefined);
      return {
        status: "ok",
        importedProfileId: selectProfileId,
        restoredSha256: prepared.sha256,
        safetyBackupFile,
        secretKeyCopied,
        secretKeyInvalid: Boolean(secretKeyFile) && prepared.encryptedSecretCount > 0 && !secretKeyCopied,
        migrationNames: prepared.migrationNames,
      };
    } finally {
      fs.rmSync(stagingPath, { force: true });
      fs.rmSync(stagedKey, { force: true });
    }
  });
}

function assertLibraryOffline(dataDir) {
  const lockFile = path.join(dataDir, "runtime.lock");
  if (!fs.existsSync(lockFile)) return;
  let pid;
  try { pid = JSON.parse(fs.readFileSync(lockFile, "utf8")).pid; } catch {}
  if (!Number.isSafeInteger(pid) || pid <= 0) {
    throw new DataError("LIBRARY_LOCK_INVALID", "资料库的运行状态无法确认，请先确认对应应用已退出。");
  }
  try {
    process.kill(pid, 0);
  } catch (error) {
    if (error.code === "ESRCH") return;
  }
  throw new DataError("LIBRARY_IN_USE", "此资料库仍在使用，请先关闭使用它的应用。");
}

function libraryFiles(directory, relative = "") {
  return fs.readdirSync(path.join(directory, relative), { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap((entry) => {
      if (!relative && entry.name === "runtime.lock") return [];
      const name = path.join(relative, entry.name);
      if (entry.isSymbolicLink()) throw new DataError("LIBRARY_LINK_UNSUPPORTED", "资料库含有链接文件，请先移出链接再迁移。");
      if (entry.isDirectory()) return libraryFiles(directory, name);
      if (!entry.isFile()) throw new DataError("LIBRARY_FILE_UNSUPPORTED", "资料库含有无法迁移的特殊文件。");
      return [name];
    });
}

function isInside(parent, candidate) {
  const relative = path.relative(parent, candidate);
  return !relative || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
}

async function moveDataDirectory({ sourceDir, destinationDir, migrationsDir, appVersion }) {
  const source = fs.realpathSync(sourceDir);
  const destination = fs.realpathSync(destinationDir);
  if (isInside(source, destination) || isInside(destination, source)) {
    throw new DataError("LIBRARY_SAME_DIRECTORY", "请选择与当前资料库相互独立的空文件夹。");
  }
  if (fs.readdirSync(destination).length !== 0) {
    throw new DataError("LIBRARY_NOT_EMPTY", "请选择空文件夹，已有文件不会被覆盖。");
  }
  assertWritableDirectory(destination);
  assertLibraryOffline(source);
  const staging = fs.mkdtempSync(path.join(destination, ".mianjingbao-incoming-"));
  try {
    const files = libraryFiles(source);
    const hashes = new Map();
    for (const file of files) {
      const from = path.join(source, file);
      const to = path.join(staging, file);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      const hash = sha256File(from);
      fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
      if (sha256File(to) !== hash) throw new DataError("LIBRARY_COPY_FAILED", "资料文件复制校验失败，当前资料库已保留。");
      hashes.set(file, hash);
    }
    if (JSON.stringify(libraryFiles(source)) !== JSON.stringify(files) ||
        files.some((file) => sha256File(path.join(source, file)) !== hashes.get(file))) {
      throw new DataError("SOURCE_CHANGED", "资料文件正在变化，请停止使用旧目录后重试。");
    }
    await prepareReplacement(path.join(staging, "database", "mianjingbao.db"), { migrationsDir, appVersion });
    if (fs.readdirSync(destination).some((name) => name !== path.basename(staging))) {
      throw new DataError("LIBRARY_NOT_EMPTY", "目标文件夹出现了其他文件，已取消迁移。");
    }
    const dataDir = path.join(destination, "data");
    fs.renameSync(staging, dataDir);
    return { status: "ok", dataDir };
  } finally {
    try { fs.rmSync(staging, { recursive: true, force: true }); } catch {}
  }
}

function assertWritableDirectory(directory) {
  const info = fs.lstatSync(directory, { throwIfNoEntry: false });
  if (!info?.isDirectory() || info.isSymbolicLink()) {
    throw new DataError("LIBRARY_NOT_DIRECTORY", "请选择普通文件夹作为资料库。");
  }
  const probe = path.join(directory, `.mianjingbao-write-${crypto.randomUUID()}`);
  try {
    fs.writeFileSync(probe, "ok", { flag: "wx", mode: 0o600, flush: true });
    if (fs.readFileSync(probe, "utf8") !== "ok") throw new DataError("LIBRARY_WRITE_FAILED", "资料库写入校验失败。");
  } catch (error) {
    if (error instanceof DataError) throw error;
    if (error?.code === "ENOSPC") throw new DataError("LIBRARY_DISK_FULL", "目标磁盘空间不足，请清理空间后重试。", error);
    if (["EROFS", "EACCES", "EPERM"].includes(error?.code)) {
      throw new DataError("LIBRARY_READ_ONLY", "目标文件夹不可写，请选择有写入权限的位置。", error);
    }
    throw error;
  } finally {
    fs.rmSync(probe, { force: true });
  }
}

async function validateDataDirectory({ directory, migrationsDir, appVersion }) {
  const selected = fs.realpathSync(directory);
  const dataDir = fs.existsSync(path.join(selected, "database", "mianjingbao.db")) ? selected : path.join(selected, "data");
  assertLibraryOffline(dataDir);
  assertWritableDirectory(dataDir);
  const databasePath = path.join(dataDir, "database", "mianjingbao.db");
  await recoverDatabaseReplacement(databasePath);
  return withInputCopy(databasePath, async (copy) => {
    const snapshot = `${copy}.verified`;
    await snapshotDatabase(copy, snapshot);
    const keyPath = secretKeyPath(databasePath);
    let prepared;
    try {
      prepared = await prepareReplacement(snapshot, {
        migrationsDir,
        appVersion,
        candidateKeyFile: fs.existsSync(keyPath) ? keyPath : undefined,
      });
    } catch (error) {
      if (error?.code === "PROFILE_SELECTION_REQUIRED") {
        const inspected = await inspectInChild(snapshot);
        return {
          status: "needs_profile_selection",
          dataDir: fs.realpathSync(dataDir),
          profiles: inspected.profiles,
          secretKeyStatus: inspected.encryptedSecretCount === 0 ? "none" : fs.existsSync(keyPath) ? "unverified" : "missing",
          encryptedSecretCount: inspected.encryptedSecretCount,
          reportCount: inspected.reportCount ?? 0,
        };
      }
      throw error;
    }
    const secretKeyStatus = prepared.encryptedSecretCount === 0
      ? "none"
      : !fs.existsSync(keyPath) ? "missing" : prepared.keyMatches === true ? "ok" : "mismatch";
    return {
      status: "ok",
      dataDir: fs.realpathSync(dataDir),
      profiles: prepared.profiles,
      encryptedSecretCount: prepared.encryptedSecretCount,
      secretKeyStatus,
      reportCount: prepared.reportCount ?? 0,
      databaseSize: prepared.size,
      migrationNames: prepared.migrationNames,
    };
  });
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
  const [command] = process.argv.slice(2);
  const args = parseArgs(process.argv.slice(3));
  const databasePath = args["database"];
  const backupsDir = args["backups-dir"];
  const migrationsDir = args["migrations-dir"];
  const appVersion = args["app-version"] || "0.1.0";

  if (command === "move-directory") {
    return moveDataDirectory({ sourceDir: args["source-dir"], destinationDir: args["destination-dir"], migrationsDir, appVersion });
  }
  if (command === "validate-directory") {
    return validateDataDirectory({ directory: args.directory, migrationsDir, appVersion });
  }

  if (command === "inspect") {
    return inspectFile(args.file);
  }
  if (command === "inspect-snapshot") {
    return inspectSnapshot(args.file, args["secret-key"]);
  }
  if (command === "extract-reports") {
    return extractReportFiles({ database: databasePath, directory: args.directory });
  }
  if (command === "backup") {
    return createBackup({ databasePath, backupsDir, appVersion, reason: args.reason || "manual" });
  }
  if (command === "restore") {
    return restoreBackup({
      databasePath,
      backupFile: args.file,
      backupsDir,
      appVersion,
      migrationsDir,
    });
  }
  if (command === "import") {
    return importDatabase({
      sourceFile: args.file,
      databasePath,
      backupsDir,
      appVersion,
      migrationsDir,
      selectProfileId: args["select-profile"],
      secretKeyFile: args["secret-key"],
    });
  }
  throw new DataError("INVALID_COMMAND", `未知命令：${command}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main()
    .then((result) => process.stdout.write(`${JSON.stringify(result)}\n`))
    .catch((err) => {
      const code = err instanceof DataError ? err.code : "DATA_OPERATION_FAILED";
      const message = err instanceof Error ? err.message : String(err);
      process.stderr.write(`${JSON.stringify({ error: { code, message } })}\n`);
      process.exit(1);
    });
}

export { createBackup, importDatabase, inspectFile, restoreBackup };
