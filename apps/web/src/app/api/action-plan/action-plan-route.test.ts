/**
 * Open Source 0.8 T3.9e：/api/action-plan 迁移到 ai-runtime 的集成测试。
 * 全程只打 127.0.0.1 fake OpenAI-compatible server；stub 掉 DEEPSEEK/QWEN/DASHSCOPE env。
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import { createTempDbUrl, listenOnLoopback } from "@/lib/server/test-helpers";

const VALID_ACTION_PLAN = {
  weeklyTasks: [
    { day: "Day1", task: "练习用STAR法则回答行为面试题", description: "选择3个常见行为面试题，用STAR法则写出完整答案", estimatedMinutes: 30 },
    { day: "Day2", task: "项目深挖训练", description: "对最拿手的项目做一次深度深挖演练", estimatedMinutes: 45 },
  ],
  focusAreas: ["结构化表达", "项目深度"],
  resources: [{ title: "STAR法则面试回答指南", type: "article" }],
};

let prisma: PrismaClient;
let tempDbUrl: string;
let server: http.Server;
let port: number;
let requestBodies: Array<{ messages?: Array<{ role: string; content: string }> }> = [];
type Scenario = "ok" | "invalid-json" | "fail-500";
let scenario: Scenario = "ok";

function chatBody(content: string) {
  return JSON.stringify({
    choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
    usage: { prompt_tokens: 100, completion_tokens: 70, total_tokens: 170 },
  });
}

async function configureProvider(baseURL: string) {
  await prisma.appConfig.upsert({
    where: { key: "ai.providers" },
    create: { key: "ai.providers", category: "ai", value: JSON.stringify([{ id: "fake-local", name: "fake", type: "openai-compatible", networkScope: "local", baseURL, model: "fake-model" }]) },
    update: { value: JSON.stringify([{ id: "fake-local", name: "fake", type: "openai-compatible", networkScope: "local", baseURL, model: "fake-model" }]) },
  });
  await prisma.appConfig.upsert({
    where: { key: "ai.policy" },
    create: { key: "ai.policy", category: "ai", value: JSON.stringify({ mode: "hybrid", activeProviderId: "fake-local", fallback: [] }) },
    update: { value: JSON.stringify({ mode: "hybrid", activeProviderId: "fake-local", fallback: [] }) },
  });
}

beforeAll(async () => {
  tempDbUrl = createTempDbUrl("action-plan");
  vi.resetModules();
  vi.stubEnv("DATABASE_URL", tempDbUrl);
  vi.stubEnv("DEEPSEEK_API_KEY", "");
  vi.stubEnv("QWEN_API_KEY", "");
  vi.stubEnv("DASHSCOPE_API_KEY", "");
  delete (globalThis as unknown as { prisma?: PrismaClient }).prisma;
  prisma = (await import("@/lib/prisma")).prisma;

  server = http.createServer((req, res) => {
    if (req.method !== "POST" || !req.url?.includes("/chat/completions")) {
      res.writeHead(404);
      res.end();
      return;
    }
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      requestBodies.push(JSON.parse(body || "{}"));
      if (scenario === "ok") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(chatBody(JSON.stringify(VALID_ACTION_PLAN)));
        return;
      }
      if (scenario === "invalid-json") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(chatBody("这不是一个 JSON"));
        return;
      }
      if (scenario === "fail-500") {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { message: "boom" } }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
  });
  await listenOnLoopback(server);
  port = (server.address() as AddressInfo).port;
  await configureProvider(`http://127.0.0.1:${port}/v1`);
});

beforeEach(async () => {
  scenario = "ok";
  requestBodies = [];
  await prisma.aiCallLog.deleteMany({});
  await configureProvider(`http://127.0.0.1:${port}/v1`);
});

afterAll(async () => {
  await prisma.$disconnect();
  delete (globalThis as unknown as { prisma?: PrismaClient }).prisma;
  vi.unstubAllEnvs();
  await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
});

async function loadRoute() {
  vi.resetModules();
  vi.stubEnv("DATABASE_URL", tempDbUrl);
  vi.stubEnv("DEEPSEEK_API_KEY", "");
  vi.stubEnv("QWEN_API_KEY", "");
  vi.stubEnv("DASHSCOPE_API_KEY", "");
  delete (globalThis as unknown as { prisma?: PrismaClient }).prisma;
  prisma = (await import("@/lib/prisma")).prisma;
  return import("./route");
}

function postRequest(): Request {
  return new Request("http://localhost/api/action-plan", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-forwarded-for": `203.0.113.${Math.floor(Math.random() * 200) + 1}`,
    },
    body: JSON.stringify({
      analysisResult: {
        overallScore: 72,
        dimensions: { logic: 70, expression: 65, professionalism: 75, structure: 68, depth: 72 },
        strengths: ["逻辑清晰"],
        weaknesses: ["表达缺乏结构化"],
        suggestions: ["用 STAR 重写项目经历"],
        summary: "表达是最大短板。",
        nextBestAction: "先练 STAR 表达",
      },
      jobType: "general",
    }),
  });
}

describe("POST /api/action-plan (migrated to ai-runtime)", () => {
  test("success: 行动计划返回，providerMeta 保持旧字段结构，AiCallLog taskType=action_plan", async () => {
    const { POST } = await loadRoute();
    const res = await POST(postRequest());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.data.focusAreas).toEqual(["结构化表达", "项目深度"]);
    expect(body.data.providerMeta).toEqual({ providerId: "fake-local", model: "fake-model", modelTier: "flash", isFallback: false, routeReason: "flash_for_action_plan" });

    const logs = await prisma.aiCallLog.findMany({});
    expect(logs).toHaveLength(1);
    expect(logs[0].success).toBe(true);
    expect(logs[0].taskType).toBe("action_plan");

    // 分析结果进 data block；system 不含用户内容
    const messages = requestBodies[0].messages!;
    expect(messages[1].content).toContain("<analysis_result>");
    expect(messages[1].content).toContain("overallScore");
    expect(messages[0].content).not.toContain("overallScore");
  });

  test("invalid output: 500 plan_generation_failed model_error（迁移前同语义）", async () => {
    scenario = "invalid-json";
    const { POST } = await loadRoute();
    const res = await POST(postRequest());
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.success).toBe(false);
    expect(body.error).toBe("plan_generation_failed");
    expect(body.errorCode).toBe("model_error");
  });

  test("provider 500: 502 AI_PROVIDER_ERROR model_error", async () => {
    scenario = "fail-500";
    const { POST } = await loadRoute();
    const res = await POST(postRequest());
    expect(res.status).toBe(502);
    const body = await res.json();
    expect(body.success).toBe(false);
    expect(body.error).toBe("AI_PROVIDER_ERROR");
    expect(body.errorCode).toBe("model_error");
  });
});
