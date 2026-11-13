import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { describe, expect, test } from "vitest";

const require = createRequire(import.meta.url);
const storage = require("../../../../desktop/lib/storage.cjs") as {
  hasStorageConfig: (root: string) => boolean;
  defaultDataDir: (root: string) => string;
  setStorageDataDir: (root: string, dataDir: string) => void;
  beginStorageSwitch: (root: string, dataDir: string, previous: string) => void;
  confirmStorageSwitch: (root: string) => void;
  resolveStorageDataDir: (root: string) => string;
  storageState: (root: string) => { dataDir: string; lastActivation?: { dataDir: string } } | null;
};

function tempRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "mjb-storage-"));
}

describe("desktop storage state", () => {
  test("desktop startup opens the selected library and confirms it without rolling back", async () => {
    const root = tempRoot();
    const previous = path.join(root, "previous");
    const selected = path.join(root, "selected");
    fs.mkdirSync(previous);
    fs.mkdirSync(selected);
    fs.mkdirSync(path.join(root, "logs"));
    storage.setStorageDataDir(root, previous);
    storage.beginStorageSwitch(root, selected, previous);
    const mainPath = path.resolve(import.meta.dirname, "../../../../desktop/main.js");
    const desktopRequire = createRequire(mainPath);
    const context = vm.createContext({
      require: (id: string) => id === "electron" ? {
        app: {
          isPackaged: false, setName() {}, enableSandbox() {}, setPath() {},
          getVersion() { return "0.1.0"; },
          requestSingleInstanceLock() { return false; }, quit() {},
        },
        ipcMain: { handle() {} }, nativeTheme: { on() {} },
        dialog: { showErrorBox(_title: string, message: string) { throw new Error(message); } },
      } : desktopRequire(id),
      process: { env: { MIANJINGBAO_DESKTOP_USER_DATA: root }, platform: process.platform },
    });
    vm.runInContext(fs.readFileSync(mainPath, "utf8"), context);
    await vm.runInContext(`
      ensureDirectories = () => {};
      prepareDesktopData = async () => {};
      startServer = async () => ({});
      createWindow = async () => {};
      bootstrap().finally(() => logStream?.end());
    `, context);
    expect(vm.runInContext("activeDataDir", context)).toBe(selected);
    expect(storage.storageState(root)).toMatchObject({ dataDir: selected, lastActivation: { dataDir: selected } });
  });

  test("first run uses the compatible default location without writing state", () => {
    const root = tempRoot();
    expect(storage.hasStorageConfig(root)).toBe(false);
    expect(storage.resolveStorageDataDir(root)).toBe(path.join(root, "data"));
    expect(storage.hasStorageConfig(root)).toBe(false);
  });

  test("a selected library is activated only after startup confirms it", () => {
    const root = tempRoot();
    const first = path.join(root, "first");
    const second = path.join(root, "second");
    fs.mkdirSync(first);
    fs.mkdirSync(second);
    storage.setStorageDataDir(root, first);
    expect(storage.resolveStorageDataDir(root)).toBe(first);

    storage.beginStorageSwitch(root, second, first);
    expect(storage.resolveStorageDataDir(root)).toBe(second);
    storage.confirmStorageSwitch(root);
    expect(storage.storageState(root)).toMatchObject({ dataDir: second, lastActivation: { dataDir: second } });
  });

  test("an interrupted activation rolls back to the previous library", () => {
    const root = tempRoot();
    const previous = path.join(root, "previous");
    const missing = path.join(root, "unplugged");
    fs.mkdirSync(previous);
    storage.setStorageDataDir(root, previous);
    storage.beginStorageSwitch(root, missing, previous);
    expect(storage.resolveStorageDataDir(root)).toBe(previous);
    expect(storage.resolveStorageDataDir(root)).toBe(previous);
  });

  test("a missing library reports its path and previous location for recovery", () => {
    const root = tempRoot();
    const first = path.join(root, "first");
    const missing = path.join(root, "missing");
    fs.mkdirSync(first);
    storage.setStorageDataDir(root, first);
    storage.beginStorageSwitch(root, missing, first);
    storage.confirmStorageSwitch(root);
    try {
      storage.resolveStorageDataDir(root);
      throw new Error("expected missing path");
    } catch (error) {
      expect(error).toMatchObject({ code: "STORAGE_PATH_MISSING", dataDir: missing, previousDataDir: first });
    }
  });
});
