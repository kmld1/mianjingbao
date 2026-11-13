/**
 * Open Source 0.8 T3.9a：/api/generate-questions 迁移到 ai-runtime 的集成测试。
 * 全程只打 127.0.0.1 fake OpenAI-compatible server；stub 掉 DEEPSEEK/QWEN/DASHSCOPE env。
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import { createTempDbUrl, listenOnLoopback } from "@/lib/server/test-helpers";

const VALID_QUESTIONS = [
  {
    category: "项目经验",
    question: "请介绍一个你最有挑战的项目，以及你如何解决其中的难点",
    intent: "考察项目深度与技术决策能力",
    answerFramework: "STAR 框架，先讲背景再讲个人职责",
    followUpDirections: ["追问技术选型原因", "追问性能瓶颈"],
    hints: ["突出个人职责", "量化结果"],
    scoringCriteria: { 深度: "有技术决策与权衡", 结果: "有量化指标" },
  },
  {
    category: "行为面试",
    question: "你如何在团队冲突中推动项目落地",
    intent: "考察协作与冲突处理能力",
    answerFramework: "先说结论再讲过程",
    followUpDirections: ["追问冲突升级场景"],
    hints: ["突出沟通方式"],
    scoringCriteria: { 协作: "有具体沟通动作" },
  },
];

let prisma: PrismaClient;
let tempDbUrl: string;
let server: http.Server;
let port: number;
let requestBodies: Array<{ messages?: Array<{ role: string; content: string }> }> = [];
type Scenario = "ok" | "invalid-json" | "empty-array" | "fail-500" | "hang";
let scenario: Scenario = "ok";

function chatBody(content: string) {
  return JSON.stringify({
    choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
    usage: { prompt_tokens: 80, completion_tokens: 40, total_tokens: 120 },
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
  tempDbUrl = createTempDbUrl("generate-questions");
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

      if (scenario === "hang") return;
      if (scenario === "ok") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(chatBody(JSON.stringify(VALID_QUESTIONS)));
        return;
      }
      if (scenario === "invalid-json") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(chatBody("这不是一个 JSON"));
        return;
      }
      if (scenario === "empty-array") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(chatBody("[]"));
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
  await prisma.interviewQuestion.deleteMany({});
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

function postRequest(options: { ip?: string } = {}): Request {
  return new Request("http://localhost/api/generate-questions", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-forwarded-for": options.ip ?? `203.0.113.${Math.floor(Math.random() * 200) + 1}`,
    },
    body: JSON.stringify({ jdText: "负责后端服务开发，要求掌握 Node.js、Redis 与分布式系统设计，参与过缓存与消息队列的落地实践。", jobType: "general" }),
  });
}

describe("POST /api/generate-questions (migrated to ai-runtime)", () => {
  test("success: 题集落库并返回，providerMeta 保持旧字段结构，AiCallLog 记录 taskType=question_gen", async () => {
    const { POST } = await loadRoute();
    const res = await POST(postRequest());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.data.questions).toHaveLength(2);
    expect(body.data.questions[0].category).toBe("项目经验");
    expect(body.data.questions[0].followUpDirections).toEqual(["追问技术选型原因", "追问性能瓶颈"]);
    expect(body.data.providerMeta).toEqual({ providerId: "fake-local", model: "fake-model", modelTier: "flash", isFallback: false, routeReason: "flash_for_question_gen" });
    expect(typeof body.data.remaining).toBe("number");

    const saved = await prisma.interviewQuestion.findMany({});
    expect(saved).toHaveLength(2);
    expect(saved[0].userId).toBeTruthy();

    const logs = await prisma.aiCallLog.findMany({});
    expect(logs).toHaveLength(1);
    expect(logs[0].success).toBe(true);
    expect(logs[0].taskType).toBe("question_gen");
    expect(logs[0].totalTokens).toBe(120);

    // JD（untrusted 用户数据）进 user message 的 data block，不进 system
    const messages = requestBodies[0].messages!;
    expect(messages[0].role).toBe("system");
    expect(messages[1].role).toBe("user");
    expect(messages[1].content).toContain("<job_description>");
    expect(messages[1].content).toContain("负责后端服务开发");
    expect(messages[0].content).not.toContain("负责后端服务开发");
  });

  test("invalid output: 422 parse_failed model_error（迁移前同语义）", async () => {
    scenario = "invalid-json";
    const { POST } = await loadRoute();
    const res = await POST(postRequest());
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.success).toBe(false);
    expect(body.error).toBe("parse_failed");
    expect(body.errorCode).toBe("model_error");
  });

  test("no valid questions: 422 no_valid_questions model_error", async () => {
    scenario = "empty-array";
    const { POST } = await loadRoute();
    const res = await POST(postRequest());
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.success).toBe(false);
    expect(body.error).toBe("no_valid_questions");
    expect(body.errorCode).toBe("model_error");
  });

  test("provider 500: 502 AI_PROVIDER_ERROR model_error，AiCallLog 记失败", async () => {
    scenario = "fail-500";
    const { POST } = await loadRoute();
    const res = await POST(postRequest());
    expect(res.status).toBe(502);
    const body = await res.json();
    expect(body.success).toBe(false);
    expect(body.error).toBe("AI_PROVIDER_ERROR");
    expect(body.errorCode).toBe("model_error");

    const logs = await prisma.aiCallLog.findMany({});
    expect(logs).toHaveLength(1);
    expect(logs[0].success).toBe(false);
    expect(logs[0].errorCode).toBe("AI_PROVIDER_ERROR");
  });
});
