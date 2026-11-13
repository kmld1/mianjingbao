"use strict";

const http = require("node:http");
const net = require("node:net");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const readline = require("node:readline");
const { spawn, spawnSync } = require("node:child_process");
const { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, screen, session, shell } = require("electron");
const { buildServerEnv } = require("./lib/server-env.cjs");
const {
  resolveStorageDataDir, beginStorageSwitch, confirmStorageSwitch, rollbackStorageSwitch,
  hasStorageConfig, defaultDataDir: defaultStorageDataDir, setStorageDataDir, storageState,
} = require("./lib/storage.cjs");

const APP_NAME = "MianJingBao";
const SERVER_READY_TIMEOUT_MS = 60_000;
const PORT_BIND_MAX_ATTEMPTS = 32;

app.setName(APP_NAME);
app.enableSandbox();

const USER_DATA_ROOT = resolveUserDataRoot();
app.setPath("userData", USER_DATA_ROOT);
let activeDataDir = path.join(USER_DATA_ROOT, "data");

let mainWindow = null;
let serverProcess = null;
let serverPort = null;
let currentOrigin = null;
let isQuitting = false;
let logStream = null;
let maintenanceTask = null;
let quitTask = null;
let serverStop = null;
const plannedServerStops = new WeakSet();
const dataFileTokens = new Map();

function syncWindowTheme() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const dark = nativeTheme.shouldUseDarkColors;
  const color = dark ? "#191c1a" : "#f8f7f4";
  mainWindow.setBackgroundColor(color);
  if (process.platform === "win32") mainWindow.setTitleBarOverlay({ color, symbolColor: dark ? "#e8eae4" : "#252b27", height: 40 });
}
nativeTheme.on("updated", syncWindowTheme);

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function ensureSecretKey(file) {
  try {
    fs.writeFileSync(file, crypto.randomBytes(32), { mode: 0o600, flag: "wx" });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
}

function allowDesktopDevOverrides() {
  return !app.isPackaged || process.env.MIANJINGBAO_DESKTOP_DEV_ENV === "1";
}

function resolveUserDataRoot() {
  const override = allowDesktopDevOverrides() ? process.env.MIANJINGBAO_DESKTOP_USER_DATA : "";
  if (override && override.trim()) return path.resolve(override.trim());
  return path.join(app.getPath("appData"), APP_NAME);
}

function resolveRuntimeRoot() {
  const override = allowDesktopDevOverrides() ? process.env.MIANJINGBAO_DESKTOP_RUNTIME : "";
  if (override && override.trim()) return path.resolve(override.trim());
  if (app.isPackaged) return path.join(process.resourcesPath, "app-runtime");
  return path.join(__dirname, "stage");
}

function findServerEntry(runtimeRoot) {
  const candidates = [
    path.join(runtimeRoot, "apps", "web", "server.js"),
    path.join(runtimeRoot, "server.js"),
  ];
  return candidates.find((candidate) => fs.existsSync(candidate)) || null;
}

async function getFreePort() {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await new Promise((resolve, reject) => {
        const port = crypto.randomInt(49_152, 65_536);
        const probe = net.createServer();
        probe.unref();
        probe.once("error", reject);
        probe.listen({ port, host: "127.0.0.1", exclusive: true }, () => {
          probe.close((error) => error ? reject(error) : resolve(port));
        });
      });
    } catch (error) {
      if (attempt >= PORT_BIND_MAX_ATTEMPTS || !["EADDRINUSE", "EACCES", "EPERM"].includes(error?.code)) throw error;
    }
  }
}

function probeHealth(origin, desktopToken) {
  return new Promise((resolve) => {
    const request = http.get(
      `${origin}/api/health`,
      { headers: { "x-mianjingbao-desktop-token": desktopToken }, timeout: 1_500 },
      (response) => {
        response.resume();
        resolve(response.statusCode === 200);
      },
    );
    request.once("timeout", () => {
      request.destroy();
      resolve(false);
    });
    request.once("error", () => resolve(false));
  });
}

function isServerRunning(child) {
  return !!child && child.exitCode === null && child.signalCode === null;
}

async function waitForServer(child, origin, desktopToken, isListening) {
  const deadline = Date.now() + SERVER_READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (serverProcess !== child || !isServerRunning(child)) throw new Error("桌面服务进程已退出");
    if (isListening() && (await probeHealth(origin, desktopToken)) && isServerRunning(child)) return;
    await delay(250);
  }
  throw new Error("桌面服务启动超时");
}

function appendServerLog(line) {
  if (!logStream) return;
  logStream.write(`[${new Date().toISOString()}] ${line}\n`);
}

function stopServerSync() {
  const child = serverProcess;
  if (!isServerRunning(child)) return;
  plannedServerStops.add(child);
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true });
    return;
  }
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    try {
      child.kill("SIGKILL");
    } catch {
      // 进程可能已经退出。
    }
  }
}

function signalServer(child, signal) {
  try {
    process.kill(-child.pid, signal);
  } catch {
    child.kill(signal);
  }
}

function waitForServerExit(child, timeoutMs) {
  if (!isServerRunning(child)) return Promise.resolve(true);
  return new Promise((resolve) => {
    function onExit() {
      clearTimeout(timeout);
      resolve(true);
    }
    const timeout = setTimeout(() => {
      child.removeListener("exit", onExit);
      resolve(!isServerRunning(child));
    }, timeoutMs);
    child.once("exit", onExit);
  });
}

async function stopServer() {
  if (serverStop) return serverStop;
  const child = serverProcess;
  if (!isServerRunning(child)) return;
  plannedServerStops.add(child);
  serverStop = (async () => {
    if (process.platform === "win32") {
      spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true, timeout: 5_000 });
    } else {
      signalServer(child, "SIGTERM");
      if (await waitForServerExit(child, 1_500)) return;
      signalServer(child, "SIGKILL");
    }
    if (!(await waitForServerExit(child, 5_000))) throw new Error("无法停止本地服务，数据操作未执行");
  })();
  try {
    await serverStop;
  } catch (error) {
    plannedServerStops.delete(child);
    throw error;
  } finally {
    serverStop = null;
  }
}

function requestDraftFlush(purpose) {
  const window = mainWindow;
  if (!window || window.isDestroyed()) return Promise.resolve({ ok: true, release() {} });
  return new Promise((resolve) => {
    const requestId = crypto.randomUUID();
    let finished = false;
    const timeout = setTimeout(() => finish(false), 10_000);
    function finish(ok) {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      ipcMain.removeListener("desktop:before-close-result", onResult);
      resolve({ ok, release() {
        try {
          window.webContents.send("desktop:before-close-finished", { requestId });
        } catch {
          // The renderer may have exited while the save request was pending.
        }
      } });
    }
    function onResult(event, payload) {
      if (mainWindow !== window || !isTrustedSender(event) ||
          event.senderFrame !== window.webContents.mainFrame || payload?.requestId !== requestId) return;
      finish(payload.ok === true);
    }
    ipcMain.on("desktop:before-close-result", onResult);
    try {
      window.webContents.send("desktop:before-close", { requestId, purpose });
    } catch {
      finish(false);
    }
  });
}

async function flushDraftsBeforeClosing(purpose = "quit") {
  const maintenance = purpose === "maintenance";
  while (true) {
    const result = await requestDraftFlush(purpose);
    if (result.ok) return result;
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: "warning",
      title: "草稿尚未保存",
      message: "部分修改还没有保存，是否重试？",
      detail: maintenance
        ? "草稿或专项练习尚未保存到当前资料库。取消本次操作可以保留这些内容。"
        : "取消关闭可以继续编辑。放弃后，最近未保存的修改会丢失。",
      buttons: maintenance ? ["重试保存", "取消操作"] : ["重试保存", "取消关闭", "放弃未保存内容并关闭"],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    });
    if (!maintenance && response === 2) return { ...result, ok: true };
    result.release();
    if (response !== 0) return result;
  }
}

async function quitApp({ skipDraftFlush = false } = {}) {
  if (isQuitting) return;
  if (quitTask) return quitTask;
  quitTask = (async () => {
    await maintenanceTask?.catch(() => {});
    if (!skipDraftFlush && !(await flushDraftsBeforeClosing()).ok) return;
    isQuitting = true;
    try {
      await stopServer();
    } catch (error) {
      appendServerLog(`server stop failed: ${error.message}`);
      stopServerSync();
    }
    app.quit();
  })();
  try {
    await quitTask;
  } finally {
    quitTask = null;
  }
}

function ensureDirectories(userDataRoot) {
  const dirs = [
    path.join(activeDataDir, "database"),
    path.join(activeDataDir, "backups"),
    path.join(activeDataDir, "reports"),
    path.join(userDataRoot, "logs"),
  ];
  for (const dir of dirs) fs.mkdirSync(dir, { recursive: true });
}

function desktopServerEnv({ userDataRoot, dataDir, databasePath, desktopToken }) {
  return buildServerEnv({
    baseEnv: process.env,
    port: serverPort,
    userDataRoot,
    dataDir,
    databasePath,
    desktopToken,
    appVersion: app.getVersion(),
    allowEnvOverrides: !app.isPackaged && process.env.MIANJINGBAO_DESKTOP_DEV_ENV === "1",
  });
}

function bootstrapScriptPath(runtimeRoot, serverEntry) {
  const candidates = [
    path.join(path.dirname(serverEntry), "scripts", "desktop-bootstrap.mjs"),
    path.join(runtimeRoot, "scripts", "desktop-bootstrap.mjs"),
  ];
  return candidates.find((candidate) => fs.existsSync(candidate)) || null;
}

function migrationsDirFor(serverEntry) {
  const candidates = [
    path.join(path.dirname(serverEntry), "prisma", "migrations"),
    path.join(process.resourcesPath, "app-runtime", "apps", "web", "prisma", "migrations"),
  ];
  return candidates.find((candidate) => fs.existsSync(candidate)) || candidates[0];
}

function runBootstrap(args) {
  return new Promise((resolve, reject) => {
    const runtimeRoot = resolveRuntimeRoot();
    const serverEntry = findServerEntry(runtimeRoot);
    if (!serverEntry) {
      reject(new Error(`找不到桌面运行时 server.js：${runtimeRoot}`));
      return;
    }
    const script = bootstrapScriptPath(runtimeRoot, serverEntry);
    if (!script) {
      reject(new Error("找不到离线初始化脚本 desktop-bootstrap.mjs"));
      return;
    }

    const userDataRoot = USER_DATA_ROOT;
    const dataDir = activeDataDir;
    const env = buildServerEnv({
      baseEnv: process.env,
      port: 0,
      userDataRoot,
      dataDir,
      databasePath: path.join(dataDir, "database", "mianjingbao.db"),
      desktopToken: "bootstrap",
      appVersion: app.getVersion(),
      allowEnvOverrides: false,
    });

    const child = spawn(
      process.execPath,
      [
        script,
        "--data-dir",
        userDataRoot,
        "--storage-data-dir",
        dataDir,
        "--migrations-dir",
        migrationsDirFor(serverEntry),
        "--app-version",
        app.getVersion(),
        ...args,
      ],
      { cwd: path.dirname(serverEntry), env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
    );

    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += String(chunk)));
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
      appendServerLog(`bootstrap err ${String(chunk).trimEnd()}`);
    });
    child.once("error", reject);
    child.once("close", (code) => {
      if (code !== 0) {
        let parsed = null;
        try {
          parsed = JSON.parse(stderr.trim().split("\n").filter(Boolean).pop() || "null");
        } catch {
          parsed = null;
        }
        const error = new Error(parsed?.error?.message || stderr.trim() || `初始化失败（code=${code}）`);
        error.code = parsed?.error?.code || "BOOTSTRAP_FAILED";
        reject(error);
        return;
      }
      try {
        resolve(JSON.parse(stdout.trim().split("\n").filter(Boolean).pop() || "{}"));
      } catch {
        reject(new Error("初始化输出无法解析"));
      }
    });
  });
}

async function ensureProfileSelection(result) {
  if (result.status !== "needs_profile_selection") return result;
  const profiles = Array.isArray(result.profiles) ? result.profiles.slice(0, 8) : [];
  if (profiles.length === 0) return result;
  const { response } = await dialog.showMessageBox({
    type: "question",
    title: "选择要沿用的资料",
    message: "检测到多个本地资料。请选择一个继续使用；其他资料仍保留在数据库中。",
    buttons: [...profiles.map((profile) => `${profile.name || profile.id}${profile.email ? `（${profile.email}）` : ""}`), "退出"],
    cancelId: profiles.length,
    defaultId: 0,
    noLink: true,
  });
  if (response < 0 || response >= profiles.length) {
    throw new Error("用户取消选择本地资料");
  }
  return runBootstrap(["--select-profile", profiles[response].id]);
}

async function prepareDesktopData() {
  let result = await runBootstrap([]);
  result = await ensureProfileSelection(result);
  return result;
}

function desktopPaths() {
  const dataDir = activeDataDir;
  const runtimeRoot = resolveRuntimeRoot();
  const serverEntry = findServerEntry(runtimeRoot);
  return {
    dataDir,
    databasePath: path.join(dataDir, "database", "mianjingbao.db"),
    backupsDir: path.join(dataDir, "backups"),
    logsDir: path.join(USER_DATA_ROOT, "logs"),
    migrationsDir: serverEntry ? migrationsDirFor(serverEntry) : "",
  };
}

function runDataCommand(command, args) {
  return new Promise((resolve, reject) => {
    const runtimeRoot = resolveRuntimeRoot();
    const serverEntry = findServerEntry(runtimeRoot);
    if (!serverEntry) {
      reject(new Error(`找不到桌面运行时 server.js：${runtimeRoot}`));
      return;
    }
    const candidates = [
      path.join(path.dirname(serverEntry), "scripts", "desktop-data.mjs"),
      path.join(runtimeRoot, "scripts", "desktop-data.mjs"),
    ];
    const script = candidates.find((candidate) => fs.existsSync(candidate));
    if (!script) {
      reject(new Error("找不到本机数据维护脚本 desktop-data.mjs"));
      return;
    }
    const env = buildServerEnv({
      baseEnv: process.env,
      port: 0,
      userDataRoot: USER_DATA_ROOT,
      dataDir: activeDataDir,
      databasePath: path.join(activeDataDir, "database", "mianjingbao.db"),
      desktopToken: "maintenance",
      appVersion: app.getVersion(),
      allowEnvOverrides: false,
    });
    const child = spawn(process.execPath, [script, command, ...args], {
      cwd: path.dirname(serverEntry),
      env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += String(chunk)));
    child.stderr.on("data", (chunk) => (stderr += String(chunk)));
    child.once("error", reject);
    child.once("close", (code) => {
      const lastLine = (value) => value.trim().split("\n").filter(Boolean).pop() || "{}";
      if (code !== 0) {
        let parsed = null;
        try {
          parsed = JSON.parse(lastLine(stderr));
        } catch {
          parsed = null;
        }
        const error = new Error(parsed?.error?.message || stderr.trim() || `数据操作失败（code=${code}）`);
        error.code = parsed?.error?.code || "DATA_OPERATION_FAILED";
        reject(error);
        return;
      }
      try {
        resolve(JSON.parse(lastLine(stdout)));
      } catch {
        reject(new Error("数据操作输出无法解析"));
      }
    });
  });
}

function isTrustedSender(event) {
  if (!mainWindow || event.sender !== mainWindow.webContents) return false;
  const frameUrl = event.senderFrame?.url || "";
  try {
    return new URL(frameUrl).origin === currentOrigin;
  } catch {
    return false;
  }
}

function requireTrustedSender(event) {
  if (!isTrustedSender(event)) {
    throw new Error("desktop_ipc_untrusted_sender");
  }
}

async function confirmNative(message, detail) {
  const { response } = await dialog.showMessageBox(mainWindow, {
    type: "warning",
    buttons: ["取消", "继续"],
    defaultId: 0,
    cancelId: 0,
    message,
    detail,
    noLink: true,
  });
  return response === 1;
}

async function runMaintenance(operation, { offline = false } = {}) {
  if (maintenanceTask || quitTask || isQuitting) throw new Error("另一个本机数据操作正在进行");
  let stopped = false;
  maintenanceTask = (async () => {
    if (offline) {
      const flush = await flushDraftsBeforeClosing("maintenance");
      if (!flush.ok) return { status: "cancelled" };
      try {
        await stopServer();
      } catch (error) {
        flush.release();
        throw error;
      }
      stopped = true;
    }
    return operation();
  })();
  try {
    return await maintenanceTask;
  } finally {
    if (stopped && !isQuitting) {
      setTimeout(() => {
        if (isQuitting) return;
        isQuitting = true;
        app.relaunch();
        app.exit(0);
      }, 400);
    } else {
      maintenanceTask = null;
    }
  }
}

function listBackups(backupsDir) {
  if (!fs.existsSync(backupsDir)) return [];
  return fs
    .readdirSync(backupsDir)
    .filter((name) => /^mianjingbao-\d{8}-\d{6}(-\d+)?\.db$/.test(name))
    .map((name) => {
      const file = path.join(backupsDir, name);
      let meta = null;
      try {
        meta = JSON.parse(fs.readFileSync(`${file}.meta.json`, "utf8"));
      } catch {
        meta = null;
      }
      return {
        name,
        size: fs.statSync(file).size,
        createdAt: meta?.createdAt || fs.statSync(file).mtime.toISOString(),
        reason: meta?.reason || "manual",
      };
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

ipcMain.handle("desktop:data-info", async (event) => {
  requireTrustedSender(event);
  const paths = desktopPaths();
  let databaseSize = 0;
  try {
    databaseSize = fs.statSync(paths.databasePath).size;
  } catch {
    databaseSize = 0;
  }
  let lastActivation = null;
  try {
    const activation = storageState(USER_DATA_ROOT)?.lastActivation;
    if (activation?.dataDir && activation?.at) lastActivation = activation;
  } catch {
    lastActivation = null;
  }
  return {
    appVersion: app.getVersion(),
    dataDir: paths.dataDir,
    defaultDataDir: path.join(USER_DATA_ROOT, "data"),
    isCustomDataDir: paths.dataDir !== path.join(USER_DATA_ROOT, "data"),
    lastActivation,
    databasePath: paths.databasePath,
    backupsDir: paths.backupsDir,
    databaseSize,
    backups: listBackups(paths.backupsDir),
  };
});

ipcMain.handle("desktop:set-theme", (event, theme) => {
  requireTrustedSender(event);
  if (!["system", "light", "dark"].includes(theme)) throw new Error("invalid_theme");
  nativeTheme.themeSource = theme;
  syncWindowTheme();
});

async function openLocalDirectory(directory) {
  fs.mkdirSync(directory, { recursive: true });
  const info = fs.lstatSync(directory);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("invalid_directory");
  const error = await shell.openPath(directory);
  if (error) throw new Error(error);
}
ipcMain.handle("desktop:open-data-directory", async (event) => {
  requireTrustedSender(event);
  await openLocalDirectory(activeDataDir);
});
ipcMain.handle("desktop:open-reports-directory", async (event) => {
  requireTrustedSender(event);
  await openLocalDirectory(path.join(activeDataDir, "reports"));
});
ipcMain.handle("desktop:open-report", async (event, id) => {
  requireTrustedSender(event);
  if (typeof id !== "string" || !/^(interview|training|history)-[a-f0-9]{32}$/.test(id)) throw new Error("invalid_report");
  const directory = path.join(activeDataDir, "reports");
  if (fs.lstatSync(directory).isSymbolicLink()) throw new Error("invalid_directory");
  const file = path.join(directory, `${id}.md`);
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("invalid_report");
  const error = await shell.openPath(file);
  if (error) throw new Error(error);
});

function isLibraryRoot(directory) {
  return fs.existsSync(path.join(directory, "database", "mianjingbao.db")) ||
    fs.existsSync(path.join(directory, "data", "database", "mianjingbao.db"));
}

function probeWritableDirectory(directory) {
  fs.mkdirSync(directory, { recursive: true });
  const info = fs.lstatSync(directory);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("请选择普通文件夹作为资料库。");
  const probe = path.join(directory, `.mianjingbao-write-${crypto.randomUUID()}`);
  try {
    fs.writeFileSync(probe, "ok", { flag: "wx", mode: 0o600, flush: true });
    if (fs.readFileSync(probe, "utf8") !== "ok") throw new Error("资料库写入校验失败。");
  } catch (error) {
    if (error.code === "ENOSPC") throw new Error("目标磁盘空间不足，请清理空间后重试。");
    if (["EROFS", "EACCES", "EPERM"].includes(error.code)) throw new Error("目标文件夹不可写，请选择有写入权限的位置。");
    throw error;
  } finally {
    fs.rmSync(probe, { force: true });
  }
}

async function validateLibraryDirectory(directory) {
  return runDataCommand("validate-directory", [
    "--directory", directory,
    "--migrations-dir", desktopPaths().migrationsDir,
    "--app-version", app.getVersion(),
  ]);
}

function librarySummary(result) {
  const secrets = result.secretKeyStatus === "ok" ? "模型密钥可解密"
    : result.secretKeyStatus === "missing" ? "缺少模型密钥（已保存的云模型配置将不可用）"
      : result.secretKeyStatus === "mismatch" ? "模型密钥与数据库不匹配（已保存的云模型配置将不可用）"
        : "无加密模型密钥";
  return `数据库迁移 ${Array.isArray(result.migrationNames) ? result.migrationNames.length : "?"} 项；本地文档 ${result.reportCount ?? 0} 份；${secrets}。`;
}

async function chooseFirstLibrary() {
  const fallback = defaultStorageDataDir(USER_DATA_ROOT);
  while (true) {
    const { response } = await dialog.showMessageBox({
      type: "question",
      title: "选择资料库位置",
      message: "面经宝把数据库、模型密钥、备份和 Markdown 文档保存在一个资料库文件夹中。",
      detail: `默认位置：${fallback}\n你可以继续使用默认位置，或选择其他磁盘上的空文件夹。原资料不会被移动。`,
      buttons: ["使用默认位置", "选择文件夹…", "退出"],
      defaultId: 0,
      cancelId: 2,
      noLink: true,
    });
    if (response === 2) throw Object.assign(new Error("user_cancelled"), { code: "USER_CANCELLED" });
    if (response === 0) {
      probeWritableDirectory(fallback);
      setStorageDataDir(USER_DATA_ROOT, fallback);
      return fallback;
    }
    const selected = await dialog.showOpenDialog({
      title: "选择资料库文件夹",
      properties: ["openDirectory", "createDirectory"],
    });
    if (selected.canceled || !selected.filePaths[0]) continue;
    const directory = selected.filePaths[0];
    try {
      if (isLibraryRoot(directory)) {
        const result = await validateLibraryDirectory(directory);
        setStorageDataDir(USER_DATA_ROOT, result.dataDir);
        return result.dataDir;
      }
      if (fs.readdirSync(directory).length !== 0) {
        throw new Error("该文件夹已有其他文件。请选择空文件夹，或选择包含面经宝资料库的文件夹。");
      }
      probeWritableDirectory(directory);
      const dataDir = path.join(directory, "data");
      probeWritableDirectory(dataDir);
      setStorageDataDir(USER_DATA_ROOT, dataDir);
      return dataDir;
    } catch (error) {
      dialog.showErrorBox("无法使用该文件夹", error instanceof Error ? error.message : String(error));
    }
  }
}

async function recoverMissingLibrary(error) {
  const missing = error.dataDir || activeDataDir;
  const previous = error.previousDataDir || "";
  while (true) {
    const canPrevious = Boolean(previous && previous !== missing && fs.existsSync(previous) &&
      fs.statSync(previous, { throwIfNoEntry: false })?.isDirectory());
    const fallback = defaultStorageDataDir(USER_DATA_ROOT);
    const canDefault = fallback !== missing && fs.existsSync(fallback) &&
      Boolean(fs.statSync(fallback, { throwIfNoEntry: false })?.isDirectory());
    const buttons = ["重新定位资料库…", ...(canPrevious ? ["回到旧资料库"] : []), ...(canDefault ? ["使用默认资料库"] : []), "退出"];
    const { response } = await dialog.showMessageBox({
      type: "warning",
      title: "资料库位置无法访问",
      message: `找不到资料库：${missing}`,
      detail: "请重新连接对应磁盘后选择该文件夹，或回到之前使用的资料库。应用不会自动创建空资料库来替代它。",
      buttons,
      defaultId: 0,
      cancelId: buttons.length - 1,
      noLink: true,
    });
    const exitIndex = buttons.length - 1;
    if (response === exitIndex) throw Object.assign(new Error("user_cancelled"), { code: "USER_CANCELLED" });
    const label = buttons[response];
    if (label === "回到旧资料库") {
      setStorageDataDir(USER_DATA_ROOT, previous);
      return previous;
    }
    if (label === "使用默认资料库") {
      setStorageDataDir(USER_DATA_ROOT, fallback);
      return fallback;
    }
    const selected = await dialog.showOpenDialog({
      title: "重新定位面经宝资料库",
      properties: ["openDirectory"],
    });
    if (selected.canceled || !selected.filePaths[0]) continue;
    const directory = selected.filePaths[0];
    if (!isLibraryRoot(directory)) {
      dialog.showErrorBox("不是面经宝资料库", "该文件夹中没有 database/mianjingbao.db。请选择原资料库文件夹，或回到旧资料库。");
      continue;
    }
    try {
      const result = await validateLibraryDirectory(directory);
      setStorageDataDir(USER_DATA_ROOT, result.dataDir);
      return result.dataDir;
    } catch (validationError) {
      dialog.showErrorBox("资料库无法使用", validationError instanceof Error ? validationError.message : String(validationError));
    }
  }
}

async function ensureInitialStorage() {
  if (!hasStorageConfig(USER_DATA_ROOT)) {
    await chooseFirstLibrary();
    return resolveStorageDataDir(USER_DATA_ROOT);
  }
  try {
    return resolveStorageDataDir(USER_DATA_ROOT);
  } catch (error) {
    if (error?.code !== "STORAGE_PATH_MISSING") throw error;
    return recoverMissingLibrary(error);
  }
}

async function clearLibraryScopedRendererState() {
  if (!mainWindow || mainWindow.isDestroyed() || !currentOrigin) return;
  const librarySession = mainWindow.webContents.session;
  // Only the active renderer has had a chance to migrate its legacy records.
  await librarySession.clearStorageData({ origin: currentOrigin, storages: ["localstorage", "indexdb", "cachestorage"] });
  await librarySession.clearCache();
}

async function selectLibrary(event, move) {
  requireTrustedSender(event);
  if (maintenanceTask || quitTask || isQuitting) throw new Error("另一个本机数据操作正在进行");
  const selected = await dialog.showOpenDialog(mainWindow, {
    title: move ? "迁移到空的资料库文件夹" : "打开已有面经宝资料库",
    properties: ["openDirectory", "createDirectory"],
  });
  if (selected.canceled || !selected.filePaths[0]) return { status: "cancelled" };
  const directory = selected.filePaths[0];
  if (move && fs.readdirSync(directory).length) throw new Error("请选择空文件夹，已有文件不会被覆盖。");
  let checked = null;
  if (!move) {
    checked = await validateLibraryDirectory(directory);
    if (checked.dataDir === activeDataDir) throw new Error("这已经是当前资料库。");
  }
  const keyWarning = checked && (checked.secretKeyStatus === "missing" || checked.secretKeyStatus === "mismatch")
    ? "\n\n注意：数据库中的模型密钥无法解密，云模型配置需要重新填写；训练资料不受影响。" : "";
  const confirmed = await confirmNative(move ? "迁移资料库并重启？" : "切换资料库并重启？",
    move
      ? `数据库、模型密钥、备份和 Markdown 文档将复制到：\n${directory}\n\n复制后会逐文件校验。原资料库保留，请勿同时使用两份。`
      : `将打开：\n${checked.dataDir}\n\n${checked.profiles?.length > 1 ? "该库含多个资料，启动时会让你选择继续使用的一份。" : ""}${librarySummary(checked)}${keyWarning}\n\n当前资料库保留，切换后只使用新库。`);
  if (!confirmed) return { status: "cancelled" };
  return runMaintenance(async () => {
    const result = move ? await runDataCommand("move-directory", [
      "--source-dir", activeDataDir, "--destination-dir", directory,
      "--migrations-dir", desktopPaths().migrationsDir, "--app-version", app.getVersion(),
    ]) : checked;
    await clearLibraryScopedRendererState();
    beginStorageSwitch(USER_DATA_ROOT, result.dataDir, activeDataDir);
    return result;
  }, { offline: true });
}
ipcMain.handle("desktop:choose-data-directory", (event) => selectLibrary(event, true));
ipcMain.handle("desktop:switch-data-directory", (event) => selectLibrary(event, false));

ipcMain.handle("desktop:choose-data-file", async (event) => {
  requireTrustedSender(event);
  const result = await dialog.showOpenDialog(mainWindow, {
    title: "选择备份或旧数据库",
    properties: ["openFile"],
    filters: [
      { name: "SQLite 数据库", extensions: ["db", "sqlite", "sqlite3"] },
      { name: "全部文件", extensions: ["*"] },
    ],
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  const filePath = result.filePaths[0];
  const token = crypto.randomUUID();
  dataFileTokens.set(token, filePath);
  return { token, name: path.basename(filePath) };
});

ipcMain.handle("desktop:inspect-data-file", async (event, token) => {
  requireTrustedSender(event);
  const filePath = dataFileTokens.get(token);
  if (!filePath) throw new Error("data_file_token_invalid");
  return runDataCommand("inspect", ["--file", filePath]);
});

ipcMain.handle("desktop:backup", async (event) => {
  requireTrustedSender(event);
  const paths = desktopPaths();
  return runMaintenance(() => runDataCommand("backup", [
    "--database",
    paths.databasePath,
    "--backups-dir",
    paths.backupsDir,
    "--app-version",
    app.getVersion(),
    "--reason",
    "manual",
  ]));
});

ipcMain.handle("desktop:import-data-file", async (event, payload) => {
  requireTrustedSender(event);
  const filePath = dataFileTokens.get(payload?.token);
  if (!filePath) throw new Error("data_file_token_invalid");
  const paths = desktopPaths();

  let secretKeyFile = null;
  if (payload?.copySecretKey) {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: "选择旧数据目录中的 secrets.key（可取消）",
      properties: ["openFile"],
      filters: [{ name: "密钥文件", extensions: ["key"] }, { name: "全部文件", extensions: ["*"] }],
    });
    if (!result.canceled && result.filePaths.length > 0) secretKeyFile = result.filePaths[0];
  }

  if (payload?.profileId) {
    const confirmed = await confirmNative(
      "导入旧资料？",
      "导入会替换当前本机数据库；旧数据库文件不会被修改。导入前会自动备份当前数据库。",
    );
    if (!confirmed) return { status: "cancelled" };
  }

  const args = [
    "--file",
    filePath,
    "--database",
    paths.databasePath,
    "--backups-dir",
    paths.backupsDir,
    "--migrations-dir",
    paths.migrationsDir,
    "--app-version",
    app.getVersion(),
  ];
  if (payload?.profileId) args.push("--select-profile", String(payload.profileId));
  if (secretKeyFile) args.push("--secret-key", secretKeyFile);

  if (!payload?.profileId) {
    return runDataCommand("import", args);
  }

  return runMaintenance(async () => {
    const result = await runDataCommand("import", args);
    if (result.status === "ok") dataFileTokens.delete(payload.token);
    return result;
  }, { offline: true });
});

ipcMain.handle("desktop:restore-data-file", async (event, payload) => {
  requireTrustedSender(event);
  const filePath = dataFileTokens.get(payload?.token);
  if (!filePath) throw new Error("data_file_token_invalid");
  const paths = desktopPaths();
  const confirmed = await confirmNative(
    "恢复备份？",
    "恢复会替换当前本机数据库并重新启动应用。恢复前会自动保存当前数据库，恢复失败会保留原库。",
  );
  if (!confirmed) return { status: "cancelled" };

  return runMaintenance(async () => {
    const result = await runDataCommand("restore", [
      "--database",
      paths.databasePath,
      "--file",
      filePath,
      "--backups-dir",
      paths.backupsDir,
      "--migrations-dir",
      paths.migrationsDir,
      "--app-version",
      app.getVersion(),
    ]);
    dataFileTokens.delete(payload.token);
    return result;
  }, { offline: true });
});

ipcMain.handle("desktop:clear-data", async (event, payload) => {
  requireTrustedSender(event);
  if (payload?.confirmed !== true) throw new Error("clear_data_confirmation_required");
  const english = payload?.locale === "en";
  const dataDir = activeDataDir;
  const removedDir = `${dataDir}.removed-${timestamp()}-${crypto.randomUUID()}`;
  const { response } = await dialog.showMessageBox(mainWindow, {
    type: "warning",
    title: english ? "Archive and reset the library?" : "归档并重置资料库？",
    message: english
      ? `The current library will be moved to:\n${removedDir}`
      : `当前资料库会整体移动到：\n${removedDir}`,
    detail: english
      ? "The archive contains the database, model decryption material, Markdown reports, and backups. An empty library is then created and the app restarts. The archive is not deleted automatically. To recover it, open Library, choose \"Open an existing library\", and select the archive folder. Both libraries are kept."
      : "归档包含数据库、模型密钥解密材料、Markdown 复盘和备份。之后会创建一个空资料库并重新启动；归档不会自动删除。要找回，请在应用的「本地资料库」页点击「打开已有资料库」，选择该归档文件夹；新旧两份资料库都会保留。",
    buttons: english ? ["Cancel", "Continue"] : ["取消", "继续"],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  });
  if (response !== 1) return { status: "cancelled" };

  return runMaintenance(async () => {
    // The new library must not inherit body text cached by the renderer for the old one.
    await clearLibraryScopedRendererState();
    if (fs.existsSync(dataDir)) await fs.promises.rename(dataDir, removedDir);
    fs.mkdirSync(dataDir, { recursive: true });
    return { status: "ok", removedDir };
  }, { offline: true });
});

function timestamp() {
  const now = new Date();
  const pad = (value) => String(value).padStart(2, "0");
  return (
    `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}` +
    `-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  );
}

async function startServer() {
  const userDataRoot = USER_DATA_ROOT;
  ensureDirectories(userDataRoot);

  const dataDir = activeDataDir;
  const databasePath = path.join(dataDir, "database", "mianjingbao.db");
  // 每次启动生成，仅驻留主进程内存并注入子进程环境；旧令牌重启后失效。
  const desktopToken = crypto.randomBytes(32).toString("hex");
  if (allowDesktopDevOverrides()) {
    // 显式开发/测试入口才落盘，供本机冒烟读取；正式启动不写令牌文件。
    fs.writeFileSync(path.join(userDataRoot, "desktop-token"), `${desktopToken}\n`, { mode: 0o600 });
  }
  ensureSecretKey(path.join(dataDir, "secrets.key"));

  const runtimeRoot = resolveRuntimeRoot();
  const serverEntry = findServerEntry(runtimeRoot);
  if (!serverEntry) {
    throw new Error(`找不到桌面运行时 server.js：${runtimeRoot}`);
  }
  const appBase = path.dirname(serverEntry);

  appendServerLog(`runtime=${runtimeRoot}`);
  appendServerLog(`server=${serverEntry}`);

  serverPort = await getFreePort();
  const origin = `http://127.0.0.1:${serverPort}`;
  const env = desktopServerEnv({ userDataRoot, dataDir, databasePath, desktopToken });

  const child = spawn(process.execPath, [serverEntry], {
    cwd: appBase,
    env,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
    detached: process.platform !== "win32",
  });
  serverProcess = child;
  let listening = false;
  let ready = false;
  let spawnError;
  appendServerLog(`server pid=${child.pid} port=${serverPort}`);
  const stdout = readline.createInterface({ input: child.stdout });
  stdout.on("line", (line) => {
    appendServerLog(`out ${line}`);
    // Next prints its Local URL from the listening callback, after binding the port.
    if (line.trim().match(/^-\s*Local:\s*(\S+)$/)?.[1] === origin) listening = true;
  });
  child.stderr.on("data", (chunk) => appendServerLog(`err ${String(chunk).trimEnd()}`));
  child.once("error", (error) => {
    spawnError = error;
    if (!child.pid && serverProcess === child) serverProcess = null;
    appendServerLog(`spawn error: ${error.message}`);
  });
  child.once("exit", (code, signal) => {
    appendServerLog(`server exited code=${code} signal=${signal}`);
    if (serverProcess === child) serverProcess = null;
    if (ready && !isQuitting && !plannedServerStops.has(child)) {
      dialog.showErrorBox("面经宝已停止", `本地服务意外退出（code=${code}）。日志位于 ${path.join(userDataRoot, "logs", "server.log")}`);
      void quitApp({ skipDraftFlush: true });
    }
  });

  try {
    await waitForServer(child, origin, desktopToken, () => listening);
  } catch (error) {
    throw spawnError || error;
  }
  ready = true;
  appendServerLog("server ready");
  return { origin, desktopToken };
}

function installWindowsMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    {
      label: "编辑",
      submenu: [
        { role: "undo", label: "撤销" },
        { role: "redo", label: "重做" },
        { type: "separator" },
        { role: "cut", label: "剪切" },
        { role: "copy", label: "复制" },
        { role: "paste", label: "粘贴" },
        { role: "selectAll", label: "全选" },
      ],
    },
    {
      label: "视图",
      submenu: [
        { role: "reload", label: "重新加载" },
        { type: "separator" },
        { role: "resetZoom", label: "实际大小" },
        { role: "zoomIn", label: "放大" },
        { role: "zoomOut", label: "缩小" },
        { role: "togglefullscreen", label: "切换全屏" },
      ],
    },
    {
      label: "窗口",
      submenu: [
        { role: "minimize", label: "最小化" },
        { role: "close", label: "关闭窗口" },
      ],
    },
  ]));
}

function createWindow({ origin, desktopToken }) {
  const isWindows = process.platform === "win32";
  currentOrigin = origin;
  if (isWindows) installWindowsMenu();
  const { width, height } = screen.getPrimaryDisplay().workAreaSize;
  mainWindow = new BrowserWindow({
    width: Math.min(1_280, width),
    height: Math.min(860, height),
    minWidth: Math.min(960, width),
    minHeight: Math.min(640, height),
    autoHideMenuBar: isWindows,
    show: false,
    title: "面经宝",
    titleBarStyle: process.platform === "darwin" ? "hiddenInset" : "hidden",
    ...(isWindows ? { titleBarOverlay: { color: nativeTheme.shouldUseDarkColors ? "#191c1a" : "#f8f7f4", symbolColor: nativeTheme.shouldUseDarkColors ? "#e8eae4" : "#252b27", height: 40 } } : {}),
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#191c1a" : "#f8f7f4",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webviewTag: false,
      spellcheck: false,
    },
  });

  const appSession = mainWindow.webContents.session || session.defaultSession;
  appSession.webRequest.onBeforeSendHeaders(
    { urls: [`${origin}/*`] },
    (details, callback) => {
      details.requestHeaders["x-mianjingbao-desktop-token"] = desktopToken;
      callback({ requestHeaders: details.requestHeaders });
    },
  );
  // 会话级兜底：CDP 等方式触发的远程主框架导航不一定经过 will-navigate。
  appSession.webRequest.onBeforeRequest(
    { urls: ["http://*/*", "https://*/*", "ws://*/*", "wss://*/*"] },
    (details, callback) => {
      let isLocal = false;
      try {
        isLocal = new URL(details.url).origin === origin;
      } catch {
        isLocal = false;
      }
      if (!isLocal) appendServerLog(`blocked request: ${details.resourceType} ${details.url}`);
      callback({ cancel: !isLocal });
    },
  );

  const isLocalUrl = (value) => {
    try {
      const url = new URL(value);
      return url.origin === origin;
    } catch {
      return false;
    }
  };

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (!isLocalUrl(url)) {
      event.preventDefault();
      appendServerLog(`blocked navigation: ${url}`);
    }
  });
  mainWindow.webContents.on("will-frame-navigate", (event) => {
    if (!isLocalUrl(event.url)) {
      event.preventDefault();
      appendServerLog(`blocked frame navigation: ${event.url}`);
    }
  });
  // 最终兜底：即使远程请求被取消后 Chromium 仍提交了错误页 URL，也把窗口拉回本地工作台。
  let recovering = false;
  const recoverLocalWindow = () => {
    if (recovering || !mainWindow || mainWindow.isDestroyed()) return;
    recovering = true;
    mainWindow.loadURL(`${origin}/zh-CN/dashboard`)
      .catch((error) => {
        appendServerLog(`recovery load failed: ${error instanceof Error ? error.message : String(error)}`);
      })
      .finally(() => {
        recovering = false;
      });
  };
  mainWindow.webContents.on("did-start-navigation", (_event, url, _isInPlace, isMainFrame) => {
    if (isMainFrame && !isLocalUrl(url)) {
      appendServerLog(`recovering from start navigation: ${url}`);
      setImmediate(recoverLocalWindow);
    }
  });
  mainWindow.webContents.on("did-navigate", (_event, url) => {
    if (!isLocalUrl(url)) {
      appendServerLog(`recovering from external navigation: ${url}`);
      recoverLocalWindow();
    }
  });
  mainWindow.webContents.on("did-fail-load", (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    appendServerLog(`did-fail-load ${errorCode} ${errorDescription} ${validatedURL}`);
    if (isMainFrame && !isLocalUrl(validatedURL)) recoverLocalWindow();
  });
  mainWindow.once("ready-to-show", () => mainWindow.show());
  mainWindow.on("close", (event) => {
    if (isQuitting) return;
    event.preventDefault();
    void quitApp();
  });
  mainWindow.on("closed", () => {
    mainWindow = null;
  });

  return mainWindow.loadURL(`${origin}/zh-CN/dashboard`);
}

async function bootstrap() {
  try {
    activeDataDir = await ensureInitialStorage();
    ensureDirectories(USER_DATA_ROOT);
    logStream = fs.createWriteStream(path.join(USER_DATA_ROOT, "logs", "server.log"), { flags: "a" });
    appendServerLog(`desktop version=${app.getVersion()} packaged=${app.isPackaged}`);
    await prepareDesktopData();
    const runtime = await startServer();
    await createWindow(runtime);
    confirmStorageSwitch(USER_DATA_ROOT);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (typeof error?.dataDir === "string") activeDataDir = error.dataDir;
    if (error?.code === "USER_CANCELLED") {
      appendServerLog("bootstrap cancelled by user");
      await quitApp({ skipDraftFlush: true });
      return;
    }
    try { rollbackStorageSwitch(USER_DATA_ROOT); } catch {}
    appendServerLog(`bootstrap error: ${message}`);
    dialog.showErrorBox(
      "面经宝启动失败",
      `${message}\n\n数据与升级前备份保留在：${activeDataDir}\n日志：${path.join(USER_DATA_ROOT, "logs", "server.log")}`,
    );
    await quitApp({ skipDraftFlush: true });
  }
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  app.on("window-all-closed", () => {
    void quitApp();
  });

  app.on("before-quit", (event) => {
    if (isQuitting) return;
    event.preventDefault();
    void quitApp();
  });

  process.on("exit", () => {
    stopServerSync();
    try {
      logStream?.end();
    } catch {
      // 退出阶段忽略日志收尾错误。
    }
  });

  app.whenReady().then(bootstrap);
}
