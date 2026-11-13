/**
 * 真实 Electron 窗口探针：冷启动到可操作、切页耗时、长任务、JS 堆与连续输入写入数。
 * 使用虚构资料库；不会读取或写入真实用户资料。
 *
 * 用法：node scripts/perf/electron-probe.mjs --dir .perf/large --label before --out .perf/electron-before.json
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { freeLoopbackPort, requireFixtureLibrary } from "./fixture-utils.mjs";

const require = createRequire(import.meta.url);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const appDir = path.join(repoRoot, "apps", "desktop");
const stageDir = path.join(appDir, "stage");
const electron = require("electron");

function parseArgs(argv) {
  const args = { dir: "", label: "run", out: "", rounds: 3, exe: "", ui: false };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--dir") args.dir = argv[++i];
    else if (argv[i] === "--label") args.label = argv[++i];
    else if (argv[i] === "--out") args.out = argv[++i];
    else if (argv[i] === "--rounds") args.rounds = Number(argv[++i]);
    else if (argv[i] === "--exe") args.exe = argv[++i];
    else if (argv[i] === "--ui") args.ui = true;
  }
  return args;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function percentile(values, p) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
}

async function waitForTargets(port, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/list`);
      const targets = await response.json();
      const page = targets.find((target) => target.type === "page" && target.webSocketDebuggerUrl);
      if (page) return page;
    } catch {}
    await sleep(120);
  }
  throw new Error("Electron 调试目标未就绪");
}

function connectCdp(url) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    const pending = new Map();
    let nextId = 0;
    socket.onopen = () => {
      resolve({
        send(method, params = {}) {
          return new Promise((res, rej) => {
            const id = ++nextId;
            pending.set(id, (message) => {
              pending.delete(id);
              if (message.error) rej(new Error(`${method}: ${message.error.message}`));
              else res(message.result);
            });
            socket.send(JSON.stringify({ id, method, params }));
          });
        },
        close() { try { socket.close(); } catch {} },
      });
    };
    socket.onerror = () => reject(new Error("CDP WebSocket 连接失败"));
    socket.onmessage = (event) => {
      const message = JSON.parse(event.data);
      if (message.id && pending.has(message.id)) pending.get(message.id)(message);
    };
  });
}

async function evaluate(cdp, expression) {
  const result = await cdp.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.text || "evaluate failed");
  return result.result?.value;
}

async function waitFor(cdp, expression, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try { if (await evaluate(cdp, expression)) return; } catch {}
    await sleep(16);
  }
  throw new Error(`等待超时：${expression}`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.dir) throw new Error("必须指定 --dir");
  if (!Number.isInteger(args.rounds) || args.rounds < 1 || args.rounds > 100) throw new Error("--rounds 必须是1到100的整数。");
  if (!fs.existsSync(path.join(stageDir, "apps", "web", "server.js"))) throw new Error("缺少 desktop stage，请先 npm run desktop:stage");
  const { root: libraryRoot, dataDir } = await requireFixtureLibrary(args.dir);
  const userDataRoot = fs.mkdtempSync(path.join(libraryRoot, "userdata-"));
  fs.writeFileSync(path.join(userDataRoot, "desktop-storage.json"), JSON.stringify({ version: 1, dataDir }));
  fs.writeFileSync(path.join(userDataRoot, "desktop-token"), `${crypto.randomBytes(16).toString("hex")}\n`, { mode: 0o600 });

  const port = await freeLoopbackPort();
  const logFile = path.join(libraryRoot, "electron-probe.log");
  const log = fs.createWriteStream(logFile, { flags: "a" });
  const spawnedAt = performance.now();
  const executable = args.exe ? path.resolve(args.exe) : electron;
  const executableArgs = args.exe ? [`--remote-debugging-port=${port}`] : [appDir, `--remote-debugging-port=${port}`];
  const child = spawn(executable, executableArgs, {
    cwd: repoRoot,
    env: {
      ...process.env,
      MIANJINGBAO_DESKTOP_USER_DATA: userDataRoot,
      ...(args.exe ? { MIANJINGBAO_DESKTOP_DEV_ENV: "1" } : { MIANJINGBAO_DESKTOP_RUNTIME: stageDir }),
      ELECTRON_ENABLE_LOGGING: "0",
    },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  child.stdout.on("data", (chunk) => log.write(chunk));
  child.stderr.on("data", (chunk) => log.write(chunk));
  let cdp;
  const result = { label: args.label, platform: `${process.platform}-${process.arch}`, rounds: args.rounds };
  try {
    const target = await waitForTargets(port, 60_000);
    cdp = await connectCdp(target.webSocketDebuggerUrl);
    await cdp.send("Runtime.enable");
    await cdp.send("Page.enable");
    await cdp.send("Performance.enable");

    await waitFor(cdp, `document.readyState === "complete" && document.querySelector("main h1") && !document.querySelector('main [role="status"], main [aria-busy="true"]')`, 45_000);
    result.coldStartToPageShellMs = Number((performance.now() - spawnedAt).toFixed(1));
    result.longTaskScope = "renderer";
    result.initialUrl = await evaluate(cdp, "location.href");

    const instrument = `
      (() => {
        window.__mjbPerf = { longTasks: [], draftPuts: 0, draftGets: 0, completedGets: {} };
        try {
          new PerformanceObserver((list) => {
            for (const entry of list.getEntries()) window.__mjbPerf.longTasks.push({ start: entry.startTime, duration: entry.duration });
          }).observe({ entryTypes: ["longtask"] });
        } catch {}
        const originalFetch = window.fetch.bind(window);
        window.fetch = (input, init) => {
          const url = typeof input === "string" ? input : input.url || input.href;
          const method = (init?.method || input.method || "GET").toUpperCase();
          if (url.includes("/api/desktop/drafts")) {
            if (method === "PUT") window.__mjbPerf.draftPuts += 1;
            else if (method === "GET") window.__mjbPerf.draftGets += 1;
          }
          return originalFetch(input, init).then(response => {
            if (method === "GET" && response.ok) window.__mjbPerf.completedGets[new URL(url, location.href).pathname] = Date.now();
            return response;
          });
        };
        return true;
      })()
    `;
    await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: instrument });
    await evaluate(cdp, instrument);

    const routes = [
      { path: "/zh-CN/history", title: "历史记录", api: "/api/reports" },
      { path: "/zh-CN/growth", title: "成长档案", api: "/api/growth-profile" },
      { path: "/zh-CN/training-center", title: "训练中心", api: "/api/growth-profile" },
      { path: "/zh-CN/dashboard", title: "工作台", api: "/api/growth-profile" },
    ];
    const navigations = [];
    for (let round = 0; round < args.rounds; round += 1) {
      for (const route of routes) {
        const started = Date.now();
        const longTaskStart = await evaluate(cdp, "window.__mjbPerf ? window.__mjbPerf.longTasks.length : 0");
        const clicked = await evaluate(cdp, `(() => {
          const link = [...document.querySelectorAll("a")].find((a) => (a.getAttribute("href") || "").endsWith(${JSON.stringify(route.path)}));
          if (!link) return false;
          link.click();
          return true;
        })()`);
        if (!clicked) {
          // 没有对应导航链接时退回完整导航，仍记录同条件耗时。
          await evaluate(cdp, `location.href = ${JSON.stringify(route.path)}`);
        }
        try {
          await waitFor(cdp, `location.pathname.endsWith(${JSON.stringify(route.path.replace("/zh-CN", ""))}) && document.querySelector("main h1")?.textContent.trim() === ${JSON.stringify(route.title)} && !document.querySelector('main[aria-busy="true"], main [aria-busy="true"]') && (window.__mjbPerf?.completedGets[${JSON.stringify(route.api)}] || 0) >= ${started}`, 30_000);
          await evaluate(cdp, "new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
        } catch (error) {
          const debug = await evaluate(cdp, `JSON.stringify({ path: location.pathname, links: [...document.querySelectorAll("a")].map((a) => a.getAttribute("href")).filter(Boolean).slice(0, 20), text: document.body.innerText.slice(0, 120) })`);
          throw new Error(`${error.message}\n${debug}`);
        }
        const finished = Date.now();
        console.log(`nav round ${round + 1} ${route.path} ${(finished - started).toFixed(1)}ms`);
        const longTasks = await evaluate(cdp, `window.__mjbPerf ? window.__mjbPerf.longTasks.slice(${longTaskStart}) : []`);
        navigations.push({
          round: round + 1,
          route: route.path,
          ms: finished - started,
          longTaskCount: longTasks.length,
          longTaskMs: Number(longTasks.reduce((sum, entry) => sum + entry.duration, 0).toFixed(1)),
          maxLongTaskMs: Number(Math.max(0, ...longTasks.map((entry) => entry.duration)).toFixed(1)),
        });
      }
    }
    result.navigation = {
      readiness: "main heading, fresh successful primary GET, no busy status, two animation frames",
      samples: navigations,
      p50: Number(percentile(navigations.map((item) => item.ms), 50).toFixed(1)),
      p95: Number(percentile(navigations.map((item) => item.ms), 95).toFixed(1)),
      max: Number(Math.max(...navigations.map((item) => item.ms)).toFixed(1)),
      longTasks: navigations.reduce((sum, item) => sum + item.longTaskCount, 0),
      longTaskMs: Number(navigations.reduce((sum, item) => sum + item.longTaskMs, 0).toFixed(1)),
    };

    // 连续输入草稿：模拟 40 次按键（每 50ms 一次），统计 PUT 次数。
    const toResume = await evaluate(cdp, `(() => {
      const link = [...document.querySelectorAll("a")].find((a) => (a.getAttribute("href") || "").endsWith("/zh-CN/resume"));
      if (link) { link.click(); return true; }
      location.href = "/zh-CN/resume";
      return false;
    })()`);
    if (!toResume) await waitFor(cdp, `location.pathname.endsWith("/resume")`, 30_000);
    await waitFor(cdp, `Boolean(document.querySelector("textarea"))`, 30_000);
    await evaluate(cdp, "window.__mjbPerf.draftPuts = 0");
    const typingStarted = Date.now();
    await evaluate(cdp, `
      (() => {
        const textarea = document.querySelector("textarea");
        const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set;
        let index = 0;
        window.__mjbTyping = setInterval(() => {
          setter.call(textarea, "连续输入 " + index);
          textarea.dispatchEvent(new Event("input", { bubbles: true }));
          index += 1;
          if (index >= 40) clearInterval(window.__mjbTyping);
        }, 50);
        return true;
      })()
    `);
    await sleep(2_400);
    const typingFinished = Date.now();
    const draftPuts = await evaluate(cdp, "window.__mjbPerf.draftPuts");
    const draftText = await evaluate(cdp, `(async () => { const response = await fetch("/api/desktop/drafts", { cache: "no-store" }); const json = await response.json(); return json?.data?.resumeText ?? null; })()`);
    result.draftTyping = {
      inputs: 40,
      durationMs: Number((typingFinished - typingStarted).toFixed(1)),
      writes: draftPuts,
      writesPerSecond: Number((draftPuts / ((typingFinished - typingStarted) / 1000)).toFixed(2)),
      serverValue: draftText,
    };

    // 切页强制排空：停止输入后立即切到历史，随后读取服务器草稿。
    const putsBeforeSwitch = draftPuts;
    await evaluate(cdp, `(() => {
      const link = [...document.querySelectorAll("a")].find((a) => (a.getAttribute("href") || "").endsWith("/zh-CN/history"));
      if (link) { link.click(); return true; }
      location.href = "/zh-CN/history";
      return false;
    })()`);
    await waitFor(cdp, `location.pathname.endsWith("/history")`, 30_000);
    await sleep(500);
    const serverAfterSwitch = await evaluate(cdp, `(async () => { const response = await fetch("/api/desktop/drafts", { cache: "no-store" }); const json = await response.json(); return json?.data?.resumeText ?? null; })()`);
    result.draftSwitchFlush = { writesBeforeSwitch: putsBeforeSwitch, serverValue: serverAfterSwitch };

    if (args.ui) {
      const englishStarted = Date.now();
      await evaluate(cdp, `location.href = "/en/history"`);
      try {
        await waitFor(cdp, `document.documentElement.lang.startsWith("en") && document.body.innerText.includes("History")`, 30_000);
      } catch (error) {
        const debug = await evaluate(cdp, `JSON.stringify({ path: location.pathname, lang: document.documentElement.lang, text: document.body.innerText.slice(0, 200) })`);
        throw new Error(`${error.message}\n${debug}`);
      }
      result.english = { readyMs: Date.now() - englishStarted, lang: await evaluate(cdp, "document.documentElement.lang") };

      await cdp.send("Emulation.setDeviceMetricsOverride", { width: 960, height: 800, deviceScaleFactor: 1, mobile: false });
      await sleep(600);
      result.narrow = await evaluate(cdp, `({ width: window.innerWidth, scrollWidth: document.documentElement.scrollWidth, overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1 })`);
      await cdp.send("Emulation.clearDeviceMetricsOverride");

      await evaluate(cdp, `document.cookie = "mianjingbao_mode=dark;Path=/"; location.reload()`);
      await waitFor(cdp, `document.documentElement.classList.contains("dark")`, 30_000);
      result.darkTheme = { applied: true };
      await evaluate(cdp, `document.cookie = "mianjingbao_mode=light;Path=/"; location.reload()`);
      await waitFor(cdp, `!document.documentElement.classList.contains("dark")`, 30_000);
      result.lightTheme = { applied: true };
    }

    const metrics = await cdp.send("Performance.getMetrics");
    const metricMap = Object.fromEntries(metrics.metrics.map((item) => [item.name, item.value]));
    result.heap = {
      jsHeapUsedBytes: metricMap.JSHeapUsedSize ?? null,
      jsHeapTotalBytes: metricMap.JSHeapTotalSize ?? null,
      taskDurationSeconds: metricMap.TaskDuration ?? null,
      scriptDurationSeconds: metricMap.ScriptDuration ?? null,
    };

    // 原生关闭前保存：Page.close 触发窗口 close → 主进程 flush。
    result.closeRequested = true;
    await cdp.send("Page.close").catch(() => {});
    const exited = await Promise.race([
      new Promise((resolve) => child.once("exit", () => resolve(true))),
      sleep(20_000).then(() => false),
    ]);
    result.exitedAfterClose = exited;
    if (!exited) child.kill("SIGKILL");
  } finally {
    cdp?.close();
    if (child.exitCode === null) child.kill("SIGKILL");
    log.end();
  }

  // 关闭后核对数据库中的最后输入。
  try {
    const { createClient } = await import("@libsql/client");
    const db = createClient({ url: `file:${path.join(dataDir, "database", "mianjingbao.db")}` });
    try {
      const row = await db.execute({ sql: `SELECT value FROM "AppConfig" WHERE key = ?`, args: ["desktop.drafts.perf_local_owner"] });
      const parsed = row.rows[0]?.value ? JSON.parse(String(row.rows[0].value)) : {};
      result.draftAfterClose = parsed.resumeText ?? null;
    } finally { db.close(); }
  } catch (error) {
    result.draftAfterCloseError = error instanceof Error ? error.message : String(error);
  }

  if (args.out) {
    fs.mkdirSync(path.dirname(path.resolve(args.out)), { recursive: true });
    fs.writeFileSync(path.resolve(args.out), JSON.stringify(result, null, 2));
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(JSON.stringify(result, null, 2));
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack : String(error));
  process.exitCode = 1;
});
