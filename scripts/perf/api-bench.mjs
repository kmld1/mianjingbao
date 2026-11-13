/**
 * 同一台机器、同一构建、同一虚构资料库的本地 API 基线。
 * 启动 apps/web 的 standalone 生产运行时，按顺序请求页面首屏依赖的接口。
 *
 * 用法：node scripts/perf/api-bench.mjs --dir <资料库根> --label before --out <json>
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { freeLoopbackPort, requireFixtureLibrary } from "./fixture-utils.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const serverEntry = path.join(repoRoot, "apps", "web", ".next", "standalone", "apps", "web", "server.js");
const TOKEN = "perf-desktop-token";

function parseArgs(argv) {
  const args = { dir: "", label: "run", out: "", runs: 5 };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--dir") args.dir = argv[++i];
    else if (argv[i] === "--label") args.label = argv[++i];
    else if (argv[i] === "--out") args.out = argv[++i];
    else if (argv[i] === "--runs") args.runs = Number(argv[++i]);
  }
  return args;
}

function percentile(values, p) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(index, 0)];
}

async function waitForHealth(origin, deadlineMs) {
  const started = performance.now();
  while (performance.now() - started < deadlineMs) {
    try {
      const response = await fetch(`${origin}/api/health`, { headers: { "x-mianjingbao-desktop-token": TOKEN } });
      if (response.ok) return performance.now() - started;
      await response.arrayBuffer();
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("本地服务启动超时");
}

async function timedFetch(url, options) {
  const started = performance.now();
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(180_000) });
  const body = await response.arrayBuffer();
  return { ms: performance.now() - started, status: response.status, bytes: body.byteLength, text: Buffer.from(body).toString("utf8") };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.dir) throw new Error("必须指定 --dir");
  if (!Number.isInteger(args.runs) || args.runs < 1 || args.runs > 1000) throw new Error("--runs 必须是1到1000的整数。");
  if (!fs.existsSync(serverEntry)) throw new Error(`找不到 standalone 运行时：${serverEntry}，请先 npm run build`);
  const { root, dataDir, databasePath } = await requireFixtureLibrary(args.dir);
  const secretFile = path.join(dataDir, "secrets.key");
  if (!fs.existsSync(secretFile)) fs.writeFileSync(secretFile, crypto.randomBytes(32), { mode: 0o600 });
  const port = await freeLoopbackPort();
  const origin = `http://127.0.0.1:${port}`;
  const logFile = path.join(root, "server-bench.log");
  const log = fs.createWriteStream(logFile, { flags: "a" });
  const spawnAt = performance.now();
  const child = spawn(process.execPath, [serverEntry], {
    cwd: path.dirname(serverEntry),
    env: {
      ...process.env,
      NODE_ENV: "production",
      HOSTNAME: "127.0.0.1",
      PORT: String(port),
      DATABASE_PROVIDER: "sqlite",
      DATABASE_URL: `file:${databasePath}`,
      MIANJINGBAO_EDITION: "community",
      MIANJINGBAO_DESKTOP_MODE: "1",
      MIANJINGBAO_DESKTOP_TOKEN: TOKEN,
      MIANJINGBAO_DATA_DIR: dataDir,
      MIANJINGBAO_SECRET_KEY_FILE: secretFile,
      MIANJINGBAO_SETUP_TOKEN_FILE: path.join(dataDir, "setup-token"),
      MIANJINGBAO_BACKUP_DIR: path.join(dataDir, "backups"),
      MIANJINGBAO_LOG_DIR: path.join(root, "logs"),
      MIANJINGBAO_DESKTOP_USER_DATA: root,
      MIANJINGBAO_APP_VERSION: "0.1.0",
      NEXT_TELEMETRY_DISABLED: "1",
    },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  child.stdout.on("data", (chunk) => log.write(chunk));
  child.stderr.on("data", (chunk) => log.write(chunk));
  const headers = { "x-mianjingbao-desktop-token": TOKEN };
  const results = {};
  let startupMs = 0;

  async function measure(name, url, { runs = args.runs, method = "GET", body } = {}) {
    const options = { method, headers: { ...headers, ...(body ? { "Content-Type": "application/json" } : {}) }, ...(body ? { body } : {}) };
    const warmup = await timedFetch(url, options);
    if (warmup.status >= 400) throw new Error(`${name} 预热失败：HTTP ${warmup.status} ${warmup.text.slice(0, 200)}`);
    const samples = [];
    let bytes = 0;
    for (let index = 0; index < runs; index += 1) {
      const result = await timedFetch(url, options);
      if (result.status >= 400) throw new Error(`${name} 失败：HTTP ${result.status} ${result.text.slice(0, 200)}`);
      samples.push(result.ms);
      bytes = result.bytes;
    }
    results[name] = {
      warmupMs: Number(warmup.ms.toFixed(2)),
      p50: Number(percentile(samples, 50).toFixed(2)),
      p95: Number(percentile(samples, 95).toFixed(2)),
      min: Number(Math.min(...samples).toFixed(2)),
      max: Number(Math.max(...samples).toFixed(2)),
      samples: samples.map((value) => Number(value.toFixed(2))),
      bytes,
    };
    console.log(`${name.padEnd(28)} p50=${results[name].p50}ms p95=${results[name].p95}ms bytes=${bytes}`);
    return warmup;
  }

  try {
    startupMs = await waitForHealth(origin, 120_000);
    results.__startup = { serverReadyMs: Number(startupMs.toFixed(2)) };
    console.log(`server ready in ${results.__startup.serverReadyMs}ms`);

    const coldReports = await timedFetch(`${origin}/api/reports`, { headers });
    results["api/reports (cold first call)"] = {
      ms: Number(coldReports.ms.toFixed(2)),
      status: coldReports.status,
      bytes: coldReports.bytes,
    };
    console.log(`api/reports cold first call ${results["api/reports (cold first call)"].ms}ms`);

    const reportsWarmup = await measure("api/reports", `${origin}/api/reports`, { runs: Math.min(args.runs, 3) });
    let reportId = "";
    try {
      const parsed = JSON.parse(reportsWarmup.text);
      const list = parsed?.data?.reports ?? [];
      reportId = list.find((item) => !item.deleted)?.id ?? "";
    } catch {}

    await measure("api/history", `${origin}/api/history`);
    await measure("api/growth-profile", `${origin}/api/growth-profile`);
    await measure("api/training-center", `${origin}/api/training-center`);
    await measure("api/training-tasks", `${origin}/api/training-tasks?limit=50`);
    await measure("api/training-skills", `${origin}/api/training-skills`);
    await measure("api/desktop/drafts GET", `${origin}/api/desktop/drafts`);
    await measure("api/desktop/drafts PUT", `${origin}/api/desktop/drafts`, {
      method: "PUT",
      runs: 5,
      body: JSON.stringify({ resumeText: "性能基线草稿写入", trainingAnswers: { perf_task_00001: "基线回答" } }),
    });
    if (reportId) await measure("api/reports detail", `${origin}/api/reports?id=${encodeURIComponent(reportId)}`, { runs: 3 });

    const { createClient } = await import("@libsql/client");
    const db = createClient({ url: `file:${databasePath}` });
    try {
      const owner = "perf_local_owner";
      const plans = {
        history_user_created: `SELECT id FROM "HistoryRecord" WHERE userId = '${owner}' ORDER BY createdAt DESC LIMIT 50`,
        analysis_user_created: `SELECT id FROM "Analysis" WHERE userId = '${owner}' ORDER BY createdAt DESC LIMIT 100`,
        training_user_status_completed: `SELECT id FROM "TrainingPlan" WHERE userId = '${owner}' AND status = 'completed' ORDER BY completedAt DESC LIMIT 50`,
        evidence_user_active_created: `SELECT id FROM "EvidenceChain" WHERE userId = '${owner}' AND memoryStatus = 'active' ORDER BY createdAt DESC LIMIT 200`,
        reports_user_created: `SELECT id FROM "ReportDocument" WHERE userId = '${owner}' ORDER BY createdAt DESC LIMIT 100`,
      };
      results.__queryPlans = {};
      for (const [name, sql] of Object.entries(plans)) {
        const plan = await db.execute(`EXPLAIN QUERY PLAN ${sql}`);
        results.__queryPlans[name] = plan.rows.map((row) => String(row.detail ?? ""));
      }
    } finally {
      db.close();
    }

    const output = {
      label: args.label,
      generatedAt: new Date().toISOString(),
      platform: `${process.platform}-${process.arch}`,
      node: process.version,
      library: JSON.parse(fs.readFileSync(path.join(root, "perf-library.json"), "utf8")),
      results,
    };
    if (args.out) {
      fs.mkdirSync(path.dirname(path.resolve(args.out)), { recursive: true });
      fs.writeFileSync(path.resolve(args.out), JSON.stringify(output, null, 2));
      console.log(`written ${args.out}`);
    } else {
      console.log(JSON.stringify(output, null, 2));
    }
  } finally {
    child.kill("SIGTERM");
    await new Promise((resolve) => setTimeout(resolve, 800));
    if (child.exitCode === null) child.kill("SIGKILL");
    log.end();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack : String(error));
  process.exitCode = 1;
});
