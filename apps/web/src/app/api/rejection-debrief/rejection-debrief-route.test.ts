/**
 * Open Source 0.8 T3.9b：/api/rejection-debrief 迁移到 ai-runtime 的集成测试。
 * 全程只打 127.0.0.1 fake OpenAI-compatible server；stub 掉 DEEPSEEK/QWEN/DASHSCOPE env。
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import { createTempDbUrl, listenOnLoopback } from "@/lib/server/test-helpers";

const VALID_DEBRIEF = {
  interviewerIntent: "考察候选人在压力下的复盘能力与项目真实性",
  mostDangerousLine: "这个功能是我负责的，但我记不清具体细节了",
  exposedSignal: "对自己负责的模块细节不清楚，参与度存疑",
  whyFailed: "项目细节经不起追问，面试官对贡献真实性产生怀疑",
  howToRedo: "先给项目结论与量化结果，再讲个人职责与技术决策，最后主动复盘改进。",
  howToAvoid: "准备 3 个项目的细节深挖素材，包括技术选型与踩坑复盘。",
  shareCardCopy: "面挂了？最危险的那句话可能就藏在你的回答里。",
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
    usage: { prompt_tokens: 90, completion_tokens: 45, total_tokens: 135 },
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
  tempDbUrl = createTempDbUrl("rejection-debrief");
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
        res.end(chatBody(JSON.stringify(VALID_DEBRIEF)));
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
  await prisma.failureDebrief.deleteMany({});
  await prisma.historyRecord.deleteMany({});
  await prisma.trainingPlan.deleteMany({});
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
  return new Request("http://localhost/api/rejection-debrief", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-forwarded-for": `203.0.113.${Math.floor(Math.random() * 200) + 1}`,
    },
    body: JSON.stringify({
      company: "某大厂",
      round: "一面",
      questions: "请介绍你最有挑战的项目，并说明你遇到的性能瓶颈",
      answers: "我负责订单系统重构，解决了缓存穿透问题",
      feltWrong: "被追问细节时答不上来",
    }),
  });
}

describe("POST /api/rejection-debrief (migrated to ai-runtime)", () => {
  test("success: 复盘落库 + 训练任务 + 扣配额，providerMeta 保持旧字段结构", async () => {
    const { POST } = await loadRoute();
    const res = await POST(postRequest());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.data.result.whyFailed).toBe(VALID_DEBRIEF.whyFailed);
    expect(body.data.recordId).toBeTruthy();
    expect(body.data.providerMeta).toEqual({ providerId: "fake-local", model: "fake-model", modelTier: "flash", isFallback: false, routeReason: "flash_for_rejection_debrief" });

    const record = await prisma.failureDebrief.findUnique({ where: { id: body.data.recordId } });
    expect(record).not.toBeNull();
    expect(record!.result).toBe("rejected");
    expect(record!.biggestConcern).toBe(VALID_DEBRIEF.whyFailed);

    const history = await prisma.historyRecord.findMany({});
    expect(history.length).toBeGreaterThanOrEqual(1);
    expect(history[0].type).toBe("rejection_debrief");

    const logs = await prisma.aiCallLog.findMany({});
    expect(logs).toHaveLength(1);
    expect(logs[0].success).toBe(true);
    expect(logs[0].taskType).toBe("rejection_debrief");

    // 用户回答进 data block；system 不包含用户内容
    const messages = requestBodies[0].messages!;
    expect(messages[1].content).toContain("<user_answer>");
    expect(messages[1].content).toContain("订单系统重构");
    expect(messages[0].content).not.toContain("订单系统重构");
  });

  test("invalid output: 422 parse_failed model_error，不扣配额", async () => {
    scenario = "invalid-json";
    const { POST } = await loadRoute();
    const res = await POST(postRequest());
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.success).toBe(false);
    expect(body.error).toBe("parse_failed");
    expect(body.errorCode).toBe("model_error");
    expect(await prisma.failureDebrief.count()).toBe(0);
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
