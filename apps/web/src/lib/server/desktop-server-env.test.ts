import { EventEmitter } from "node:events";
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import net from "node:net";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import vm from "node:vm";
import { describe, expect, test, vi } from "vitest";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../..");
const modulePath = path.join(repoRoot, "apps", "desktop", "lib", "server-env.cjs");
const requireModule = createRequire(path.join(repoRoot, "apps", "desktop", "main.js"));

function closeHarness() {
  let closeRequest: { requestId?: string } = {};
  const ipcMain = Object.assign(new EventEmitter(), { handle() {} });
  const ipcRenderer = Object.assign(new EventEmitter(), {
    send(channel: string, payload: unknown) { ipcMain.emit(channel, trustedEvent, payload); },
    invoke() {},
  });
  const webContents = {
    mainFrame: { url: "http://127.0.0.1:4321/zh-CN/resume" },
    send(channel: string, payload: { requestId: string }) {
      closeRequest = payload;
      ipcRenderer.emit(channel, {}, payload);
    },
    isDestroyed() { return false; },
  };
  const trustedEvent = { sender: webContents, senderFrame: webContents.mainFrame };
  const quit = vi.fn();
  const showMessageBox = vi.fn().mockResolvedValue({ response: 1 });
  const app = {
    isPackaged: true, setName() {}, enableSandbox() {}, setPath() {},
    getPath() { return path.join(repoRoot, ".next", "desktop-close-fixture"); },
    requestSingleInstanceLock() { return false; }, quit,
  };
  const context = vm.createContext({
    require: (id: string) => id === "electron" ? { app, ipcMain, nativeTheme: { on() {} }, dialog: { showMessageBox } } :
      id === "./lib/server-env.cjs" ? {} : requireModule(id),
    process: { env: {}, platform: process.platform }, setTimeout, clearTimeout, URL,
    fixtureWindow: { webContents, isDestroyed() { return false; } },
  });
  vm.runInContext(fs.readFileSync(path.join(repoRoot, "apps", "desktop", "main.js"), "utf8"), context);
  vm.runInContext("mainWindow = fixtureWindow; currentOrigin = 'http://127.0.0.1:4321'", context);
  quit.mockClear();
  let bridge: { onBeforeClose: (callback: () => Promise<void>, onFinished?: () => void) => () => void };
  vm.runInNewContext(fs.readFileSync(path.join(repoRoot, "apps", "desktop", "preload.js"), "utf8"), {
    require: () => ({ ipcRenderer, contextBridge: { exposeInMainWorld(_name: string, api: typeof bridge) { bridge = api; } } }),
  });
  return { bridge: bridge!, quit, showMessageBox, context, ipcMain, trustedEvent,
    closeRequest: () => closeRequest,
    close: () => vm.runInContext("quitApp()", context) as Promise<void> };
}

function portProbe(errorCode?: string) {
  let assignedPort = 0;
  const probe = Object.assign(new EventEmitter(), {
    unref() {},
    listen(options: number | net.ListenOptions, hostOrListener: string | (() => void), listener?: () => void) {
      assignedPort = (typeof options === "number" ? options : options.port) || 10080;
      const onListening = typeof hostOrListener === "function" ? hostOrListener : listener!;
      queueMicrotask(() => errorCode
        ? probe.emit("error", Object.assign(new Error(errorCode), { code: errorCode }))
        : onListening());
    },
    address() { return { port: assignedPort }; },
    close(callback: () => void) { queueMicrotask(callback); },
  });
  return probe as unknown as net.Server;
}

describe("desktop runtime ports", () => {
  test("avoids a Chromium-blocked port even when the OS would allocate it for listen zero", async () => {
    const createServer = vi.spyOn(net, "createServer").mockImplementation(() => portProbe());
    try {
      const shell = closeHarness();
      const port = await vm.runInContext("getFreePort()", shell.context) as number;
      expect(port).toBeGreaterThanOrEqual(49152);
      expect(port).toBeLessThanOrEqual(65535);
    } finally { createServer.mockRestore(); }
  });

  test.each(["EADDRINUSE", "EACCES", "EPERM"])("retries a refused loopback bind for %s", async (code) => {
    const createServer = vi.spyOn(net, "createServer")
      .mockImplementationOnce(() => portProbe(code))
      .mockImplementation(() => portProbe());
    try {
      const shell = closeHarness();
      const port = await vm.runInContext("getFreePort()", shell.context) as number;
      expect(port).toBeGreaterThanOrEqual(49152);
      expect(createServer).toHaveBeenCalledTimes(2);
    } finally { createServer.mockRestore(); }
  });

  test("stops after bounded bind attempts and propagates unrelated errors immediately", async () => {
    const createServer = vi.spyOn(net, "createServer").mockImplementation(() => portProbe("EADDRINUSE"));
    try {
      const shell = closeHarness();
      await expect(vm.runInContext("getFreePort()", shell.context)).rejects.toMatchObject({ code: "EADDRINUSE" });
      expect(createServer).toHaveBeenCalledTimes(32);
      createServer.mockClear().mockImplementation(() => portProbe("EMFILE"));
      await expect(vm.runInContext("getFreePort()", shell.context)).rejects.toMatchObject({ code: "EMFILE" });
      expect(createServer).toHaveBeenCalledOnce();
    } finally { createServer.mockRestore(); }
  });

  test("repeated real loopback allocations remain reachable through fetch", async () => {
    const shell = closeHarness();
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const port = await vm.runInContext("getFreePort()", shell.context) as number;
      expect(port).toBeGreaterThanOrEqual(49152);
      expect(port).toBeLessThanOrEqual(65535);
      const server = http.createServer((_request, response) => response.end("desktop-port-ok"));
      try {
        await new Promise<void>((resolve, reject) => {
          server.once("error", reject);
          server.listen({ port, host: "127.0.0.1", exclusive: true }, resolve);
        });
        const response = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(2000) });
        expect(await response.text()).toBe("desktop-port-ok");
      } finally { await new Promise<void>((resolve) => server.close(() => resolve())); }
    }
  });
});

async function loadEnvModule(): Promise<{
  buildServerEnv: (options: {
    baseEnv: Record<string, string | undefined>;
    port: number;
    userDataRoot: string;
    databasePath: string;
    dataDir: string;
    desktopToken: string;
    appVersion: string;
    allowEnvOverrides?: boolean;
  }) => NodeJS.ProcessEnv;
}> {
  const loaded = await import(/* @vite-ignore */ pathToFileURL(modulePath).href);
  return loaded.default ?? loaded;
}

const base = {
  PATH: "/usr/bin",
  SystemRoot: "C:\\Windows",
  TEMP: "C:\\temp",
  HOME: "/home/user",
  DATABASE_URL: "file:/prod/db.sqlite",
  DATABASE_PROVIDER: "turso",
  TURSO_AUTH_TOKEN: "prod-token",
  DEEPSEEK_API_KEY: "sk-cloud",
  QWEN_API_KEY: "qwen-cloud",
  OPENAI_API_KEY: "openai-cloud",
  PORT: "3000",
  HOSTNAME: "0.0.0.0",
  NODE_ENV: "development",
  NODE_OPTIONS: "--require=evil.js",
  NODE_PATH: "/evil",
  AUTH_SECRET: "inherited-auth-secret",
  ADMIN_SECRET: "inherited-admin-secret",
  SESSION_SECRET: "inherited-session-secret",
  MIANJINGBAO_EDITION: "hosted",
  MIANJINGBAO_DATA_DIR: "/prod/data",
  NEXT_PUBLIC_SITE_URL: "https://example.com",
};

function options(overrides: Partial<Parameters<Awaited<ReturnType<typeof loadEnvModule>>["buildServerEnv"]>[0]> = {}) {
  return {
    baseEnv: base,
    port: 41234,
    userDataRoot: "C:\\Users\\me\\AppData\\Roaming\\MianJingBao",
    databasePath: "C:\\Users\\me\\AppData\\Roaming\\MianJingBao\\data\\database\\mianjingbao.db",
    dataDir: "C:\\Users\\me\\AppData\\Roaming\\MianJingBao\\data",
    desktopToken: "desktop-token",
    appVersion: "0.1.0",
    ...overrides,
  };
}

describe("desktop server env", () => {
  test("drops inherited database, model, business and debugging overrides", async () => {
    const { buildServerEnv } = await loadEnvModule();
    const env = buildServerEnv(options());

    expect(env.PATH).toBe("/usr/bin");
    expect(env.TEMP).toBe("C:\\temp");
    expect(env.DATABASE_URL).toBe(`file:${options().databasePath}`);
    expect(env.DATABASE_PROVIDER).toBe("sqlite");
    expect(env.TURSO_AUTH_TOKEN).toBeUndefined();
    expect(env.DEEPSEEK_API_KEY).toBeUndefined();
    expect(env.QWEN_API_KEY).toBeUndefined();
    expect(env.OPENAI_API_KEY).toBeUndefined();
    expect(env.PORT).toBe("41234");
    expect(env.HOSTNAME).toBe("127.0.0.1");
    expect(env.NODE_ENV).toBe("production");
    expect(env.NODE_OPTIONS).toBeUndefined();
    expect(env.NODE_PATH).toBeUndefined();
    expect(env.MIANJINGBAO_EDITION).toBe("community");
    expect(env.MIANJINGBAO_DATA_DIR).toBe(options().dataDir);
    expect(env.MIANJINGBAO_DESKTOP_MODE).toBe("1");
    expect(env.MIANJINGBAO_DESKTOP_TOKEN).toBe("desktop-token");
    expect(env.AUTH_SECRET).toBeUndefined();
    expect(env.ADMIN_SECRET).toBeUndefined();
    expect(env.SESSION_SECRET).toBeUndefined();
    expect(env.NEXT_TELEMETRY_DISABLED).toBe("1");
    expect(env.NEXT_PUBLIC_SITE_URL).toBeUndefined();
  });

  test("development override keeps the desktop database and auth boundary", async () => {
    const { buildServerEnv } = await loadEnvModule();
    const env = buildServerEnv(options({ allowEnvOverrides: true }));

    expect(env.DEEPSEEK_API_KEY).toBe("sk-cloud");
    expect(env.MIANJINGBAO_EDITION).toBe("hosted");
    expect(env.DATABASE_URL).toBe(`file:${options().databasePath}`);
    expect(env.DATABASE_PROVIDER).toBe("sqlite");
    expect(env.MIANJINGBAO_DESKTOP_TOKEN).toBe("desktop-token");
    expect(env.NODE_ENV).toBe("production");
    expect(env.NODE_OPTIONS).toBeUndefined();
    expect(env.AUTH_SECRET).toBeUndefined();
    expect(env.ADMIN_SECRET).toBeUndefined();
    expect(env.SESSION_SECRET).toBeUndefined();
  });
});

describe("desktop close preserves drafts", () => {
  test("an immediate startup close waits for renderer registration and its actual save queue", async () => {
    const shell = closeHarness();
    const closing = shell.close();
    await new Promise((resolve) => setImmediate(resolve));
    expect(shell.quit).not.toHaveBeenCalled();
    expect(shell.showMessageBox).not.toHaveBeenCalled();

    let finishFlush!: () => void;
    shell.bridge.onBeforeClose(() => new Promise<void>((resolve) => { finishFlush = resolve; }));
    await new Promise((resolve) => setImmediate(resolve));
    expect(finishFlush).toBeTypeOf("function");
    expect(shell.quit).not.toHaveBeenCalled();
    finishFlush();
    await closing;
    expect(shell.quit).toHaveBeenCalledOnce();
    expect(shell.showMessageBox).not.toHaveBeenCalled();
  });

  test("losing a registered close listener never acknowledges an unsaved renderer as clean", async () => {
    vi.useFakeTimers();
    try {
      const shell = closeHarness();
      const flush = vi.fn(async () => {});
      const unsubscribe = shell.bridge.onBeforeClose(flush);
      unsubscribe();
      const closing = shell.close();
      await vi.advanceTimersByTimeAsync(9_999);
      expect(shell.quit).not.toHaveBeenCalled();
      expect(shell.showMessageBox).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      await closing;
      expect(shell.quit).not.toHaveBeenCalled();
      expect(shell.showMessageBox).toHaveBeenCalledOnce();
      shell.bridge.onBeforeClose(flush);
      expect(flush).not.toHaveBeenCalled();
      await shell.close();
      expect(flush).toHaveBeenCalledOnce();
      expect(shell.quit).toHaveBeenCalledOnce();
    } finally { vi.useRealTimers(); }
  });

  test("waits for the renderer save queue before quitting and ignores an untrusted acknowledgement", async () => {
    const shell = closeHarness();
    let finishFlush!: () => void;
    shell.bridge.onBeforeClose(() => new Promise<void>((resolve) => { finishFlush = resolve; }));
    const closing = shell.close();
    await new Promise((resolve) => setImmediate(resolve));
    expect(shell.quit).not.toHaveBeenCalled();
    shell.ipcMain.emit("desktop:before-close-result", {
      ...shell.trustedEvent, senderFrame: { url: "http://127.0.0.1:4321/iframe" },
    }, { ...shell.closeRequest(), ok: true });
    expect(shell.quit).not.toHaveBeenCalled();
    finishFlush();
    await closing;
    expect(shell.quit).toHaveBeenCalledOnce();
  });

  test("cancel keeps the app open after a failed flush and a later close can retry", async () => {
    const shell = closeHarness();
    shell.showMessageBox.mockResolvedValueOnce({ response: 1 });
    const unsubscribe = shell.bridge.onBeforeClose(async () => { throw new Error("disk unavailable"); });
    await shell.close();
    expect(shell.quit).not.toHaveBeenCalled();
    expect(shell.showMessageBox).toHaveBeenCalledOnce();
    unsubscribe();
    shell.bridge.onBeforeClose(async () => {});
    await shell.close();
    expect(shell.quit).toHaveBeenCalledOnce();
  });

  test("an unresponsive renderer keeps input locked until the user cancels closing", async () => {
    vi.useFakeTimers();
    try {
      const shell = closeHarness();
      shell.showMessageBox.mockResolvedValueOnce({ response: 1 });
      let locked = false;
      shell.bridge.onBeforeClose(() => {
        locked = true;
        return new Promise<void>(() => {});
      }, () => { locked = false; });
      const closing = shell.close();
      await vi.advanceTimersByTimeAsync(9_999);
      expect(shell.quit).not.toHaveBeenCalled();
      expect(shell.showMessageBox).not.toHaveBeenCalled();
      expect(locked).toBe(true);
      await vi.advanceTimersByTimeAsync(1);
      await closing;
      expect(shell.showMessageBox).toHaveBeenCalledOnce();
      expect(shell.quit).not.toHaveBeenCalled();
      expect(locked).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
