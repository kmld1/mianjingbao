import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const SQLITE_SIDECARS = ["-wal", "-shm", "-journal"];

export function secretKeyPath(databasePath) {
  return path.join(path.dirname(path.dirname(databasePath)), "secrets.key");
}

function reportsPath(databasePath) {
  return path.join(path.dirname(path.dirname(databasePath)), "reports");
}

function replacementFiles(databasePath, replaceKey, replaceReports = false) {
  const files = [databasePath, ...SQLITE_SIDECARS.map((suffix) => databasePath + suffix)];
  if (replaceKey) files.push(secretKeyPath(databasePath));
  if (replaceReports) files.push(reportsPath(databasePath));
  return files;
}

function rollbackPath(file, operationId, reports) {
  if (file === reports) return `${file}.before-restore-${operationId}`;
  return `${file}.pre-replace${operationId ? `-${operationId}` : ""}`;
}

function journalPath(databasePath) {
  return `${databasePath}.replace-journal`;
}

function publishJournal(journal, state) {
  const temporary = `${journal}-${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, JSON.stringify(state), { flag: "wx", mode: 0o600, flush: true });
    // Publish only a complete journal, without overwriting another operation's journal.
    fs.linkSync(temporary, journal);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

async function renameWithRetry(from, to) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await fs.promises.rename(from, to);
      return;
    } catch (error) {
      if (attempt >= 39 || !["EBUSY", "EPERM", "EACCES"].includes(error?.code)) throw error;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

export async function recoverDatabaseReplacement(databasePath) {
  const journal = journalPath(databasePath);
  if (!fs.existsSync(journal)) {
    // 旧版可能在把原库移走后、提交新库前中断。
    if (!fs.existsSync(databasePath) && fs.existsSync(rollbackPath(databasePath))) {
      await renameWithRetry(rollbackPath(databasePath), databasePath);
    }
    return;
  }

  const state = JSON.parse(fs.readFileSync(journal, "utf8"));
  if (!state || typeof state.replaceKey !== "boolean" || !Number.isSafeInteger(state.pid) || state.pid <= 0 ||
      (state.replaceReports !== undefined && typeof state.replaceReports !== "boolean") ||
      typeof state.operationId !== "string" || !/^[0-9a-f-]{36}$/.test(state.operationId)) {
    throw new Error("数据库恢复日志损坏，已保留文件并停止启动。");
  }
  const reports = state.replaceReports ? reportsPath(databasePath) : undefined;
  const files = replacementFiles(databasePath, state.replaceKey, state.replaceReports);
  if (!Array.isArray(state.existed) || state.existed.length !== files.length || state.existed.some((item) => typeof item !== "boolean")) {
    throw new Error("数据库恢复日志损坏，已保留文件并停止启动。");
  }
  if (state.pid !== process.pid && isAlive(state.pid)) {
    throw new Error("上一次数据操作尚未结束，请稍后重新打开应用。");
  }

  for (const [index, file] of files.entries()) {
    const previous = rollbackPath(file, state.operationId, reports);
    if (!state.existed[index]) {
      fs.rmSync(file, { force: true, recursive: file === reports });
    } else if (fs.existsSync(previous)) {
      if (file === reports) fs.rmSync(file, { recursive: true, force: true });
      await renameWithRetry(previous, file);
    } else if (!fs.existsSync(file)) {
      throw new Error("找不到替换前的数据文件，已停止启动。");
    }
  }
  fs.unlinkSync(journal);
}

export async function replaceDatabase(databasePath, stagingPath, stagedKey, stagedReports) {
  await recoverDatabaseReplacement(databasePath);
  const replaceKey = Boolean(stagedKey);
  const replaceReports = stagedReports !== undefined;
  const reports = replaceReports ? reportsPath(databasePath) : undefined;
  const files = replacementFiles(databasePath, replaceKey, replaceReports);
  const existed = files.map((file) => fs.existsSync(file));
  const journal = journalPath(databasePath);
  const operationId = crypto.randomUUID();

  publishJournal(journal, { pid: process.pid, operationId, replaceKey, replaceReports, existed });
  try {
    for (const [index, file] of files.entries()) {
      if (existed[index]) await renameWithRetry(file, rollbackPath(file, operationId, reports));
    }
    await renameWithRetry(stagingPath, databasePath);
    if (stagedKey) await renameWithRetry(stagedKey, secretKeyPath(databasePath));
    if (stagedReports) await renameWithRetry(stagedReports, reports);
    fs.unlinkSync(journal);
  } catch (error) {
    await recoverDatabaseReplacement(databasePath);
    throw error;
  }

  for (const file of files) {
    if (file === reports) continue;
    try { fs.rmSync(rollbackPath(file, operationId), { force: true }); } catch {}
  }
}
