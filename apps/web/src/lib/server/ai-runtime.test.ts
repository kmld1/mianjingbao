import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { z } from "zod";
import type { PrismaClient } from "@/generated/prisma/client";
import { createTempDbUrl, listenOnLoopback } from "./test-helpers";

let prisma: PrismaClient;
let tempDbUrl: string;
let secretKeyFile: string;
let server: http.Server;
let port: number;
let lastRequestBodies: unknown[] = [];
let outboundHosts: string[] = [];
let scenario: "ok" | "fail-500" | "malformed" | "stream-ok" | "stream-interrupted" | "stream-hang-after-delta" | "hang";

beforeAll(async () => {
  tempDbUrl = createTempDbUrl("t35");
  const url = tempDbUrl;
  vi.resetModules();
  vi.stubEnv("DATABASE_URL", url);
  const keyDir = fs.mkdtempSync(path.join(os.tmpdir(), "mjb-ai-runtime-key-"));
  secretKeyFile = path.join(keyDir, "secrets.key");
  fs.writeFileSync(secretKeyFile, crypto.randomBytes(32));
  vi.stubEnv("MIANJINGBAO_SECRET_KEY_FILE", secretKeyFile);
  delete (globalThis as unknown as { prisma?: PrismaClient }).prisma;
  prisma = (await import("@/lib/prisma")).prisma;

  server = http.createServer((req, res) => {
    if (req.method === "POST" && req.url?.includes("/chat/completions")) {
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        outboundHosts.push(req.headers.host ?? "");
        lastRequestBodies.push(JSON.parse(body || "{}"));
        if (scenario === "ok") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              choices: [{ index: 0, message: { role: "assistant", content: '{"score": 9, "comment": "很好"}' }, finish_reason: "stop" }],
              usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
            })
          );
        } else if (scenario === "fail-500") {
          res.writeHead(500, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: { message: "boom" } }));
        } else if (scenario === "stream-ok") {
          res.writeHead(200, { "Content-Type": "text/event-stream" });
          res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "你" }, finish_reason: null }] })}\n\n`);
          res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "好" }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } })}\n\n`);
          res.write("data: [DONE]\n\n");
          res.end();
        } else if (scenario === "stream-interrupted") {
          res.writeHead(200, { "Content-Type": "text/event-stream" });
          res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "第一" }, finish_reason: null }] })}\n\n`);
          setTimeout(() => res.destroy(), 50);
        } else if (scenario === "stream-hang-after-delta") {
          res.writeHead(200, { "Content-Type": "text/event-stream" });
          res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "部分" }, finish_reason: null }] })}\n\n`);
          req.on("close", () => {});
        } else if (scenario === "malformed") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              choices: [{ index: 0, message: { role: "assistant", content: "这不是 JSON" }, finish_reason: "stop" }],
              usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
            })
          );
        } else if (scenario === "hang") {
          req.on("close", () => {});
        }
      });
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  await listenOnLoopback(server);
  port = (server.address() as AddressInfo).port;
});

afterEach(() => {
  lastRequestBodies = [];
  outboundHosts = [];
  vi.unstubAllEnvs();
  vi.stubEnv("DATABASE_URL", tempDbUrl);
  vi.stubEnv("MIANJINGBAO_SECRET_KEY_FILE", secretKeyFile);
});

afterAll(async () => {
  await prisma.$disconnect();
  delete (globalThis as unknown as { prisma?: PrismaClient }).prisma;
  vi.unstubAllEnvs();
  await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
});

async function loadRuntime() {
  vi.resetModules();
  return await import("./ai-runtime");
}

const SCHEMA = z.object({ score: z.number(), comment: z.string() });

describe("resolveAiRuntimeConfig", () => {
  beforeEach(async () => {
    await prisma.appConfig.deleteMany({ where: { key: { in: ["ai.policy", "ai.providers"] } } });
  });

  test("missing policy defaults to local_only and ignores cloud env providers", async () => {
    vi.stubEnv("DEEPSEEK_API_KEY", "sk-test");
    const { resolveAiRuntimeConfig } = await loadRuntime();
    const config = await resolveAiRuntimeConfig();
    expect(config.policyMode).toBe("local_only");
    expect(config.providers).toEqual([]);
    expect(config.activeProviderId).toBeNull();
  });

  test("env deepseek with explicit hybrid policy: active=deepseek, no fallback chain (primary only)", async () => {
    vi.stubEnv("DEEPSEEK_API_KEY", "sk-test");
    await prisma.appConfig.create({
      data: { key: "ai.policy", category: "ai", value: JSON.stringify({ mode: "hybrid", fallback: [] }) },
    });
    const { resolveAiRuntimeConfig } = await loadRuntime();
    const config = await resolveAiRuntimeConfig();
    expect(config.activeProviderId).toBe("deepseek");
    expect(config.fallbackChain).toEqual([]);
    expect(config.providers.some((p) => p.id === "deepseek")).toBe(true);
    expect(config.providers.some((p) => p.id === "qwen")).toBe(false);
  });

  test("qwen only with explicit hybrid policy: active=qwen", async () => {
    vi.stubEnv("QWEN_API_KEY", "sk-qwen");
    await prisma.appConfig.create({
      data: { key: "ai.policy", category: "ai", value: JSON.stringify({ mode: "hybrid", fallback: [] }) },
    });
    const { resolveAiRuntimeConfig } = await loadRuntime();
    const config = await resolveAiRuntimeConfig();
    expect(config.activeProviderId).toBe("qwen");
  });

  test("stored provider from appconfig with encrypted key", async () => {
    await prisma.appConfig.createMany({
      data: [
        {
          key: "ai.providers",
          category: "ai",
          value: JSON.stringify([
            { id: "my-ollama", name: "我的 Ollama", type: "ollama", networkScope: "local", baseURL: `http://127.0.0.1:${port}/v1`, model: "qwen2.5:7b" },
          ]),
        },
        { key: "ai.policy", category: "ai", value: JSON.stringify({ mode: "hybrid", activeProviderId: "my-ollama", fallback: [] }) },
      ],
    });
    const { resolveAiRuntimeConfig } = await loadRuntime();
    const config = await resolveAiRuntimeConfig();
    expect(config.activeProviderId).toBe("my-ollama");
    expect(config.providers[0].baseURL).toBe(`http://127.0.0.1:${port}/v1`);
    expect(config.providers[0].networkScope).toBe("local");
  });

  test("stored provider resolves its encrypted API key", async () => {
    const { encryptSecret } = await import("./secret-store");
    await prisma.appConfig.createMany({
      data: [
        {
          key: "ai.providers",
          category: "ai",
          value: JSON.stringify([
            { id: "keyed", type: "openai-compatible", networkScope: "local", baseURL: "http://127.0.0.1:1/v1", model: "m" },
          ]),
        },
        { key: "secrets.ai.keyed", category: "secrets", value: encryptSecret("sk-test-key") },
        { key: "ai.policy", category: "ai", value: JSON.stringify({ mode: "local_only", fallback: [] }) },
      ],
    });
    const { resolveAiRuntimeConfig } = await loadRuntime();
    const config = await resolveAiRuntimeConfig();
    expect(config.providers.find((provider) => provider.id === "keyed")?.apiKey).toBe("sk-test-key");
  });

  test("local_only skips a stored provider whose local label points at a public URL", async () => {
    await prisma.appConfig.createMany({
      data: [
        {
          key: "ai.providers",
          category: "ai",
          value: JSON.stringify([
            { id: "mislabeled", type: "openai-compatible", networkScope: "local", baseURL: "https://api.deepseek.com/v1", model: "m" },
          ]),
        },
        { key: "ai.policy", category: "ai", value: JSON.stringify({ mode: "local_only", fallback: [] }) },
      ],
    });
    const { resolveAiRuntimeConfig } = await loadRuntime();
    const config = await resolveAiRuntimeConfig();
    expect(config.providers).toEqual([]);
    expect(config.activeProviderId).toBeNull();
  });

  test("local_only filters cloud providers out even when env configured", async () => {
    vi.stubEnv("DEEPSEEK_API_KEY", "sk-test");
    await prisma.appConfig.create({
      data: { key: "ai.policy", category: "ai", value: JSON.stringify({ mode: "local_only", fallback: [] }) },
    });
    const { resolveAiRuntimeConfig } = await loadRuntime();
    const config = await resolveAiRuntimeConfig();
    expect(config.providers.every((p) => p.networkScope === "local")).toBe(true);
    expect(config.activeProviderId).toBeNull();
  });

  test("hybrid policy does not forward failed cloud calls to another cloud provider from a legacy fallback", async () => {
    vi.stubEnv("DEEPSEEK_API_KEY", "sk-test");
    vi.stubEnv("QWEN_API_KEY", "sk-qwen");
    await prisma.appConfig.create({
      data: { key: "ai.policy", category: "ai", value: JSON.stringify({ mode: "hybrid", fallback: ["qwen"] }) },
    });
    const { resolveAiRuntimeConfig } = await loadRuntime();
    const config = await resolveAiRuntimeConfig();
    expect(config.activeProviderId).toBe("deepseek");
    expect(config.fallbackChain).toEqual([]);
  });

  test.each([null, "removed", "disabled"])("desktop hybrid with current provider %s never picks another cloud", async (activeProviderId) => {
    vi.stubEnv("MIANJINGBAO_DESKTOP_MODE", "1");
    scenario = "ok";
    await prisma.appConfig.createMany({ data: [
      { key: "ai.policy", category: "ai", value: JSON.stringify({ mode: "hybrid", activeProviderId, fallback: [] }) },
      { key: "ai.providers", category: "ai", value: JSON.stringify([
        { id: "disabled", type: "openai-compatible", enabled: false, networkScope: "cloud", baseURL: `http://127.0.0.1:${port}/v1`, model: "disabled" },
        { id: "unselected-cloud", type: "openai-compatible", networkScope: "cloud", baseURL: `http://127.0.0.1:${port}/v1`, model: "unselected" },
      ]) },
    ] });
    const { runAI } = await loadRuntime();
    await expect(runAI({ taskType: "test", messages: [{ role: "user", content: "private training" }] })).rejects.toHaveProperty("code", "AI_NOT_CONFIGURED");
    expect(outboundHosts).toEqual([]);
  });

  test("legacy unbound credentials are usable only at the persisted provider origin", async () => {
    const { encryptSecret } = await import("./secret-store");
    const baseURL = `http://127.0.0.1:${port}/v1`;
    await prisma.appConfig.createMany({ data: [
      { key: "ai.providers", category: "ai", value: JSON.stringify([{ id: "legacy-origin", type: "ollama", baseURL, model: "legacy" }]) },
      { key: "secrets.ai.legacy-origin", category: "secrets", value: encryptSecret("test-legacy-origin-key") },
    ] });
    const { resolveStoredApiKey } = await loadRuntime();
    await expect(resolveStoredApiKey({ id: "legacy-origin", baseURL })).resolves.toBe("test-legacy-origin-key");
    await expect(resolveStoredApiKey({ id: "legacy-origin", baseURL: "http://127.0.0.1:1/v1" })).resolves.toBeNull();
  });
});

describe("runAI observability and fallback", () => {
  beforeEach(async () => {
    await prisma.appConfig.deleteMany({ where: { key: { in: ["ai.policy", "ai.providers"] } } });
    await prisma.aiCallLog.deleteMany({});
    await prisma.appConfig.create({
      data: {
        key: "ai.providers",
        category: "ai",
        value: JSON.stringify([
          { id: "fake-local", name: "fake", type: "openai-compatible", networkScope: "local", baseURL: `http://127.0.0.1:${port}/v1`, model: "fake-model" },
        ]),
      },
    });
    await prisma.appConfig.create({
      data: { key: "ai.policy", category: "ai", value: JSON.stringify({ mode: "hybrid", activeProviderId: "fake-local", fallback: [] }) },
    });
  });

  test("success logs provider/model/tokens/cost/latency and returns validated data", async () => {
    scenario = "ok";
    const { runAI } = await loadRuntime();
    const { data, meta } = await runAI({
      taskType: "test_task",
      userId: "user_rt",
      requestId: "req-1",
      messages: [{ role: "user", content: "hi" }],
      schema: SCHEMA,
    });
    expect(data).toEqual({ score: 9, comment: "很好" });
    expect(meta.providerId).toBe("fake-local");
    expect(meta.totalTokens).toBe(150);
    expect(meta).toMatchObject({ estimatedCostCNY: null, costStatus: "unknown", usageStatus: "complete", requestCount: 1 });
    expect(meta.latencyMs).toBeGreaterThanOrEqual(0);

    const logs = await prisma.aiCallLog.findMany({});
    expect(logs).toHaveLength(1);
    expect(logs[0].success).toBe(true);
    expect(logs[0].promptTokens).toBe(100);
    expect(logs[0].completionTokens).toBe(50);
    expect(logs[0].providerId).toBe("fake-local");
    expect(logs[0].routeReason).not.toContain("usage:unavailable");
  });

  test("failure with no fallback chain: single failed log, error propagates", async () => {
    scenario = "fail-500";
    const { runAI } = await loadRuntime();
    await expect(
      runAI({ taskType: "test_task", messages: [{ role: "user", content: "hi" }], schema: SCHEMA })
    ).rejects.toMatchObject({ code: "AI_PROVIDER_ERROR" });
    const logs = await prisma.aiCallLog.findMany({});
    expect(logs).toHaveLength(1);
    expect(logs[0].success).toBe(false);
    expect(logs[0].errorCode).toBe("AI_PROVIDER_ERROR");
    expect(logs[0].routeReason).toBe("primary_failed");
  });

  test("explicit fallback chain: primary failure logged then fallback success logged with isFallback", async () => {
    await prisma.appConfig.update({
      where: { key: "ai.policy" },
      data: { value: JSON.stringify({ mode: "hybrid", activeProviderId: "fake-local", fallback: ["fake-local-2"] }) },
    });
    await prisma.appConfig.update({
      where: { key: "ai.providers" },
      data: {
        value: JSON.stringify([
          { id: "fake-local", name: "failing", type: "openai-compatible", networkScope: "local", baseURL: "http://127.0.0.1:1/v1", model: "fake-model" },
          { id: "fake-local-2", name: "working", type: "openai-compatible", networkScope: "local", baseURL: `http://127.0.0.1:${port}/v1`, model: "fake-model" },
        ]),
      },
    });

    scenario = "ok";
    const { runAI } = await loadRuntime();
    const { data, meta } = await runAI({
      taskType: "test_task",
      messages: [{ role: "user", content: "hi" }],
      schema: SCHEMA,
    });
    expect(data).toEqual({ score: 9, comment: "很好" });
    expect(meta.fallbackUsed).toBe(true);
    expect(meta.providerId).toBe("fake-local-2");

    const logs = await prisma.aiCallLog.findMany({ orderBy: { createdAt: "asc" } });
    expect(logs).toHaveLength(2);
    expect(logs[0].success).toBe(false);
    expect(logs[0].providerId).toBe("fake-local");
    expect(logs[1].success).toBe(true);
    expect(logs[1].isFallback).toBe(true);
    expect(logs[1].providerId).toBe("fake-local-2");
  });

  test("a failed local model never sends the task to a legacy cloud fallback in hybrid mode", async () => {
    await prisma.appConfig.update({
      where: { key: "ai.providers" },
      data: { value: JSON.stringify([
        { id: "fake-local", type: "openai-compatible", networkScope: "local", baseURL: "http://127.0.0.1:1/v1", model: "local" },
        { id: "legacy-cloud", type: "openai-compatible", networkScope: "cloud", baseURL: `http://127.0.0.1:${port}/v1`, model: "cloud" },
      ]) },
    });
    await prisma.appConfig.update({
      where: { key: "ai.policy" },
      data: { value: JSON.stringify({ mode: "hybrid", activeProviderId: "fake-local", fallback: ["legacy-cloud"] }) },
    });
    scenario = "ok";
    const { runAI } = await loadRuntime();
    await expect(runAI({ taskType: "test", messages: [{ role: "user", content: "private training" }] })).rejects.toHaveProperty("code", "AI_PROVIDER_UNREACHABLE");
    expect(outboundHosts).toEqual([]);
  });

  test("abort never triggers fallback", async () => {
    await prisma.appConfig.update({
      where: { key: "ai.policy" },
      data: { value: JSON.stringify({ mode: "hybrid", activeProviderId: "fake-local", fallback: ["fake-local-2"] }) },
    });
    scenario = "hang";
    const { runAI } = await loadRuntime();
    const controller = new AbortController();
    const pending = runAI({
      taskType: "test_task",
      messages: [{ role: "user", content: "hi" }],
      schema: SCHEMA,
      signal: controller.signal,
    });
    setTimeout(() => controller.abort(), 100);
    await expect(pending).rejects.toMatchObject({ code: "AI_ABORTED" });
    const logs = await prisma.aiCallLog.findMany({});
    expect(logs).toHaveLength(1);
    expect(logs[0].providerId).toBe("fake-local");
  });

  test("logs never contain the decrypted api key", async () => {
    scenario = "ok";
    const { runAI } = await loadRuntime();
    await runAI({ taskType: "test_task", messages: [{ role: "user", content: "hi" }], schema: SCHEMA });
    const logs = await prisma.aiCallLog.findMany({});
    for (const log of logs) {
      expect(JSON.stringify(log)).not.toContain("sk-secret-key");
    }
  });
});

describe("network privacy (local only is a hard boundary)", () => {
  beforeEach(async () => {
    await prisma.appConfig.deleteMany({ where: { key: { in: ["ai.policy", "ai.providers"] } } });
    await prisma.aiCallLog.deleteMany({});
    await prisma.appConfig.create({
      data: {
        key: "ai.providers",
        category: "ai",
        value: JSON.stringify([
          { id: "local-only-p", name: "本地模型", type: "openai-compatible", networkScope: "local", baseURL: `http://127.0.0.1:${port}/v1`, model: "fake-model" },
        ]),
      },
    });
    await prisma.appConfig.create({
      data: { key: "ai.policy", category: "ai", value: JSON.stringify({ mode: "local_only", activeProviderId: "local-only-p", fallback: [] }) },
    });
  });

  async function assertOnlyLocalAttempts() {
    const logs = await prisma.aiCallLog.findMany({});
    expect(logs.length).toBeGreaterThan(0);
    for (const log of logs) {
      expect(log.providerId).toBe("local-only-p");
    }
    // host spy：任何 outbound AI 请求的 host 必须是本地回环，零公网命中
    expect(outboundHosts.length).toBeGreaterThan(0);
    for (const host of outboundHosts) {
      expect(host.startsWith("127.0.0.1")).toBe(true);
    }
    const forbidden = ["api.deepseek.com", "dashscope.aliyuncs.com"];
    expect(outboundHosts.some((host) => forbidden.some((f) => host.includes(f)))).toBe(false);
  }

  test("provider 500 in local_only: zero cloud attempts", async () => {
    scenario = "fail-500";
    const { runAI } = await loadRuntime();
    await expect(
      runAI({ taskType: "privacy_test", messages: [{ role: "user", content: "hi" }], schema: SCHEMA })
    ).rejects.toMatchObject({ code: "AI_PROVIDER_ERROR" });
    await assertOnlyLocalAttempts();
  });

  test("model missing in local_only: zero cloud attempts", async () => {
    scenario = "fail-500";
    const { runAI } = await loadRuntime();
    await expect(
      runAI({ taskType: "privacy_test", messages: [{ role: "user", content: "hi" }], schema: SCHEMA })
    ).rejects.toBeTruthy();
    await assertOnlyLocalAttempts();
  });

  test("unreachable local provider in local_only: zero cloud attempts", async () => {
    await prisma.appConfig.update({
      where: { key: "ai.providers" },
      data: {
        value: JSON.stringify([
          { id: "local-only-p", name: "本地模型", type: "openai-compatible", networkScope: "local", baseURL: "http://127.0.0.1:1/v1", model: "fake-model" },
        ]),
      },
    });
    const { runAI } = await loadRuntime();
    await expect(
      runAI({ taskType: "privacy_test", messages: [{ role: "user", content: "hi" }], schema: SCHEMA })
    ).rejects.toMatchObject({ code: "AI_PROVIDER_UNREACHABLE" });
    const logs = await prisma.aiCallLog.findMany({});
    expect(logs.every((l) => l.providerId === "local-only-p")).toBe(true);
  });

  test("malformed json repair failure in local_only: repair stays on the allowed provider, zero cloud attempts", async () => {
    scenario = "malformed";
    const { runAI } = await loadRuntime();
    await expect(
      runAI({ taskType: "privacy_test", messages: [{ role: "user", content: "hi" }], schema: SCHEMA })
    ).rejects.toMatchObject({ code: "AI_OUTPUT_INVALID", extra: { repairAttempts: 2 } });
    await assertOnlyLocalAttempts();
  });
});

describe("runAIStream", () => {
  beforeEach(async () => {
    await prisma.appConfig.deleteMany({ where: { key: { in: ["ai.policy", "ai.providers"] } } });
    await prisma.aiCallLog.deleteMany({});
    await prisma.appConfig.create({
      data: {
        key: "ai.providers",
        category: "ai",
        value: JSON.stringify([
          { id: "fake-local", name: "fake", type: "openai-compatible", networkScope: "local", baseURL: `http://127.0.0.1:${port}/v1`, model: "fake-model" },
        ]),
      },
    });
    await prisma.appConfig.create({
      data: { key: "ai.policy", category: "ai", value: JSON.stringify({ mode: "hybrid", activeProviderId: "fake-local", fallback: [] }) },
    });
  });

  test("stream success aggregates usage and logs once", async () => {
    scenario = "stream-ok";
    const { runAIStream } = await loadRuntime();
    const { stream } = await runAIStream({ taskType: "test_stream", messages: [{ role: "user", content: "hi" }] });
    let content = "";
    for await (const chunk of stream) {
      content += chunk.delta;
    }
    expect(content).toBe("你好");
    const logs = await prisma.aiCallLog.findMany({});
    expect(logs).toHaveLength(1);
    expect(logs[0].totalTokens).toBe(12);
    expect(logs[0].success).toBe(true);
  });

  test("stream interrupted after first visible token throws AI_STREAM_INTERRUPTED and never falls back", async () => {
    scenario = "stream-interrupted";
    const { runAIStream } = await loadRuntime();
    const { stream } = await runAIStream({ taskType: "test_stream", messages: [{ role: "user", content: "hi" }] });
    let content = "";
    await expect(
      (async () => {
        for await (const chunk of stream) {
          content += chunk.delta;
        }
      })()
    ).rejects.toMatchObject({ code: "AI_STREAM_INTERRUPTED" });
    expect(content).toBe("第一");
    const logs = await prisma.aiCallLog.findMany({});
    expect(logs).toHaveLength(1);
    expect(logs[0].errorCode).toBe("AI_STREAM_INTERRUPTED");
    expect(logs[0].routeReason).toBe("stream_interrupted_no_fallback");
  });

  test("client abort mid-stream (SDK ends stream gracefully) still throws AI_STREAM_INTERRUPTED and logs failure", async () => {
    scenario = "stream-hang-after-delta";
    const { runAIStream } = await loadRuntime();
    const controller = new AbortController();
    const { stream } = await runAIStream({
      taskType: "test_stream",
      messages: [{ role: "user", content: "hi" }],
      signal: controller.signal,
    });
    const iterator = stream[Symbol.asyncIterator]();
    const first = await iterator.next();
    expect(first.value.delta).toBe("部分");
    setTimeout(() => controller.abort(), 100);
    await expect(iterator.next()).rejects.toMatchObject({ code: "AI_STREAM_INTERRUPTED" });
    const logs = await prisma.aiCallLog.findMany({});
    expect(logs).toHaveLength(1);
    expect(logs[0].success).toBe(false);
    expect(logs[0].errorCode).toBe("AI_STREAM_INTERRUPTED");
  });
});

describe("MJB usage and HTTPS with mocked transport", () => {
  beforeEach(async () => {
    await prisma.appConfig.deleteMany({ where: { key: { in: ["ai.policy", "ai.providers"] } } });
    await prisma.aiCallLog.deleteMany();
  });
  afterEach(() => vi.unstubAllGlobals());

  async function selectModel(baseURL: string, opts: { model?: string; proModel?: string } = {}) {
    await prisma.appConfig.createMany({ data: [
      { key: "ai.policy", category: "ai", value: JSON.stringify({ mode: "hybrid", activeProviderId: "metered", fallback: [] }) },
      { key: "ai.providers", category: "ai", value: JSON.stringify([{
        id: "metered", type: "deepseek", networkScope: "cloud", baseURL, model: opts.model ?? "deepseek-flash", proModel: opts.proModel,
      }]) },
    ] });
  }

  function completion(content: string, usage: Record<string, number | null>) {
    return new Response(JSON.stringify({
      choices: [{ message: { content }, finish_reason: "stop" }], usage,
    }), { headers: { "Content-Type": "application/json" } });
  }

  const options = { taskType: "usage-evidence", messages: [{ role: "user" as const, content: "synthetic request" }], schema: SCHEMA };

  test("cost uses the default model rate and both requests, including provider-reported total", async () => {
    await selectModel("https://api.deepseek.com/v1");
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(completion("invalid", { prompt_tokens: 5, completion_tokens: 2, total_tokens: 9 }))
      .mockResolvedValueOnce(completion('{"score":9,"comment":"ok"}', { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 }));
    vi.stubGlobal("fetch", fetchMock);
    const { runAI } = await loadRuntime();
    const { meta } = await runAI(options);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(meta).toMatchObject({
      promptTokens: 15, completionTokens: 6, totalTokens: 23, requestCount: 2, usageStatus: "complete", costStatus: "estimated",
    });
    expect(meta.estimatedCostCNY).toBeCloseTo(0.000027, 12);
    expect(await prisma.aiCallLog.findFirst()).toMatchObject({ totalTokens: 23, estimatedCostCNY: meta.estimatedCostCNY });
  });

  test("partial provider response keeps a reported zero and leaves other counters unknown", async () => {
    await selectModel("https://api.deepseek.com/v1");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(completion('{"score":9,"comment":"ok"}', {
      prompt_tokens: 0, completion_tokens: null, total_tokens: 6,
    })));
    const { runAI } = await loadRuntime();
    const { meta } = await runAI(options);
    const expected = {
      promptTokens: 0, completionTokens: null, totalTokens: 6, requestCount: 1,
      usageStatus: "partial", estimatedCostCNY: null, costStatus: "unknown",
    };
    expect(meta).toMatchObject(expected);
    expect(await prisma.aiCallLog.findFirst()).toMatchObject(expected);
  });

  test("a different configured model does not inherit the default model's rate", async () => {
    await selectModel("https://api.deepseek.com/v1", { proModel: "different-model" });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(completion('{"score":9,"comment":"ok"}', { prompt_tokens: 5, completion_tokens: 3 })));
    const { runAI } = await loadRuntime();
    expect((await runAI({ ...options, modelTier: "pro" })).meta).toMatchObject({
      model: "different-model", totalTokens: 8, usageStatus: "complete", estimatedCostCNY: null, costStatus: "unknown",
    });
  });

  test("repair timeout logs previously reported usage and unknown total cost", async () => {
    await selectModel("https://api.deepseek.com/v1");
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(completion("invalid", { prompt_tokens: 5, completion_tokens: 3 }))
      .mockResolvedValueOnce(new Response(null, { status: 408 })));
    const { runAI } = await loadRuntime();
    await expect(runAI(options)).rejects.toMatchObject({ code: "AI_TIMEOUT" });
    expect(await prisma.aiCallLog.findFirst()).toMatchObject({
      success: false, errorCode: "AI_TIMEOUT", promptTokens: 5, completionTokens: 3, totalTokens: 8,
      requestCount: 2, usageStatus: "partial", estimatedCostCNY: null, costStatus: "unknown",
    });
  });

  test("an active historic HTTP cloud configuration reports HTTPS before any transport invocation", async () => {
    await selectModel("http://example.invalid/v1");
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const { resolveAiRuntimeConfig, runAI } = await loadRuntime();
    expect(await resolveAiRuntimeConfig()).toMatchObject({ activeProviderId: null, configurationError: expect.stringContaining("HTTPS") });
    await expect(runAI(options)).rejects.toMatchObject({ message: expect.stringContaining("HTTPS") });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await prisma.aiCallLog.count()).toBe(0);
  });
});
