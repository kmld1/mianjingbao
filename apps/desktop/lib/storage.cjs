"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

function configFile(configRoot) {
  return path.join(configRoot, "desktop-storage.json");
}

function defaultDataDir(configRoot) {
  return path.join(configRoot, "data");
}

function hasStorageConfig(configRoot) {
  return fs.existsSync(configFile(configRoot));
}

function readState(configRoot) {
  let state;
  try {
    state = JSON.parse(fs.readFileSync(configFile(configRoot), "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw new Error("资料目录配置无法读取，请保留配置文件后重试。", { cause: error });
  }
  if (state?.version !== 1 || typeof state.dataDir !== "string" || !path.isAbsolute(state.dataDir) ||
      (state.previousDataDir !== undefined && (typeof state.previousDataDir !== "string" || !path.isAbsolute(state.previousDataDir))) ||
      (state.activation && (!["selected", "starting"].includes(state.activation.phase) ||
        typeof state.activation.previousDataDir !== "string" || !path.isAbsolute(state.activation.previousDataDir))) ||
      (state.lastActivation && (typeof state.lastActivation.dataDir !== "string" || !path.isAbsolute(state.lastActivation.dataDir)))) {
    throw new Error("资料目录配置无效，已保留配置文件并停止启动。");
  }
  return state;
}

function writeState(configRoot, state) {
  fs.mkdirSync(configRoot, { recursive: true });
  const file = configFile(configRoot);
  const temporary = `${file}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, JSON.stringify(state), { flag: "wx", mode: 0o600, flush: true });
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

function marker(dataDir, code, message) {
  const error = new Error(message);
  error.code = code;
  error.dataDir = dataDir;
  return error;
}

function rollbackStorageSwitch(configRoot) {
  const state = readState(configRoot);
  if (!state?.activation) return;
  writeState(configRoot, {
    version: 1,
    dataDir: state.activation.previousDataDir,
    ...(state.previousDataDir ? { previousDataDir: state.previousDataDir } : {}),
    ...(state.lastActivation ? { lastActivation: state.lastActivation } : {}),
  });
}

function resolveStorageDataDir(configRoot) {
  let state = readState(configRoot);
  if (!state) return defaultDataDir(configRoot);
  if (state.activation?.phase === "starting") {
    rollbackStorageSwitch(configRoot);
    state = readState(configRoot);
  }
  if (!fs.statSync(state.dataDir, { throwIfNoEntry: false })?.isDirectory()) {
    // 切换尚未成功时自动回到旧库；已确认的库失联则交给启动恢复流程。
    if (state.activation) {
      rollbackStorageSwitch(configRoot);
      return resolveStorageDataDir(configRoot);
    }
    const error = marker(state.dataDir, "STORAGE_PATH_MISSING",
      `资料库位置无法访问：${state.dataDir}\n请重新连接对应磁盘，或重新定位资料库。`);
    error.previousDataDir = state.previousDataDir || "";
    throw error;
  }
  if (state.activation?.phase === "selected") {
    writeState(configRoot, { ...state, activation: { ...state.activation, phase: "starting" } });
  }
  return state.dataDir;
}

function beginStorageSwitch(configRoot, dataDir, previousDataDir) {
  const state = readState(configRoot);
  const previous = path.resolve(previousDataDir);
  writeState(configRoot, {
    version: 1,
    dataDir: path.resolve(dataDir),
    previousDataDir: previous,
    activation: { phase: "selected", previousDataDir: previous },
    ...(state?.lastActivation ? { lastActivation: state.lastActivation } : {}),
  });
}

function confirmStorageSwitch(configRoot) {
  const state = readState(configRoot);
  if (!state) return;
  writeState(configRoot, {
    version: 1,
    dataDir: state.dataDir,
    ...(state.activation ? { previousDataDir: state.activation.previousDataDir } : state.previousDataDir ? { previousDataDir: state.previousDataDir } : {}),
    ...(state.activation ? {
      lastActivation: { dataDir: state.dataDir, at: new Date().toISOString() },
    } : state.lastActivation ? { lastActivation: state.lastActivation } : {}),
  });
}

function setStorageDataDir(configRoot, dataDir) {
  const state = readState(configRoot);
  const next = path.resolve(dataDir);
  const previous = state && state.dataDir !== next ? state.dataDir : state?.previousDataDir;
  writeState(configRoot, {
    version: 1,
    dataDir: next,
    ...(previous ? { previousDataDir: previous } : {}),
    ...(state?.lastActivation ? { lastActivation: state.lastActivation } : {}),
  });
}

function storageState(configRoot) {
  return readState(configRoot);
}

exports.resolveStorageDataDir = resolveStorageDataDir;
exports.beginStorageSwitch = beginStorageSwitch;
exports.confirmStorageSwitch = confirmStorageSwitch;
exports.rollbackStorageSwitch = rollbackStorageSwitch;
exports.hasStorageConfig = hasStorageConfig;
exports.defaultDataDir = defaultDataDir;
exports.setStorageDataDir = setStorageDataDir;
exports.storageState = storageState;