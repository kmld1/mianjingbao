/**
 * Open Source 0.8 T3.9a：mission-service（AI 重排当日作战计划）迁移到 ai-runtime 的集成测试。
 * 全程只打 127.0.0.1 fake OpenAI-compatible server；stub 掉 DEEPSEEK/QWEN/DASHSCOPE env。
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import { createTempDbUrl, listenOnLoopback } from "./test-helpers";

const TEST_USER_ID = "user_mission";

const VALID_MISSION_PLAN = {
  title: "攻克表达短板日",
  summary: "今天主攻表达与结构化训练",
  steps: [
    { sort: 1, title: "STAR 重写项目经历", description: "用 STAR 框架重写 1 个核心项目并朗读录音", kind: "training", taskId: "candidate-task-1" },
    { sort: 2, title: "复盘最近面试", description: "回看逐轮回答与 AI 反馈，记录 3 个改进点", kind: "review", taskId: "" },
  ],
};

let prisma: PrismaClient;
let tempDbUrl: string;
let server: http.Server;
let port: number;
let requestCount = 0;
let requestBodies: Array<{ messages?: Array<{ role: string; content: string }> }> = [];
type Scenario = "ok" | "invalid-once" | "always-invalid" | "fail-500" | "bad-task-id";
let scenario: Scenario = "ok";
let repairScenario: "ok" | "invalid" = "ok";

const PLAN_WITH_BAD_TASK_ID = {
  title: "攻克表达短板日",
  summary: "今天主攻表达与结构化训练",
  steps: [
    { sort: 1, title: "STAR 重写项目经历", description: "用 STAR 框架重写 1 个核心项目", kind: "training", taskId: "not-a-candidate" },
    { sort: 2, title: "准备简历", description: "更新简历中的项目描述", kind: "prep", taskId: "" },
  ],
};

function chatBody(content: string) {
  return JSON.stringify({
    choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
    usage: { prompt_tokens: 60, completion_tokens: 30, total_tokens: 90 },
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

async function seedUser() {
  await prisma.user.upsert({
    where: { id: TEST_USER_ID },
    create: { id: TEST_USER_ID, name: "mission 测试用户" },
    update: { membershipTier: "free", membershipExpiresAt: null },
  });
}

async function seedCandidateTasks() {
  const now = new Date();
  await prisma.trainingPlan.createMany({
    data: [
      {
        id: "candidate-task-1",
        userId: TEST_USER_ID,
        title: "STAR 重写：量化结果",
        description: "用 STAR 结构重写项目经历并补充量化指标",
        type: "training",
        targetWeakness: "表达结构",
        taskType: "star_rewrite",
        weaknessDimension: "expression",
        priority: "high",
        status: "doing",
        difficulty: "medium",
        createdAt: now,
        updatedAt: now,
      },
      {
        id: "candidate-task-2",
        userId: TEST_USER_ID,
        title: "技术深挖：缓存穿透",
        description: "针对项目中的技术难点做一次深度讲解",
        type: "training",
        targetWeakness: "项目深度",
        taskType: "project_deep_dive",
        weaknessDimension: "depth",
        priority: "medium",
        status: "pending",
        difficulty: "hard",
        createdAt: now,
        updatedAt: now,
      },
    ],
  });
}

beforeAll(async () => {
  tempDbUrl = createTempDbUrl("mission");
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
      requestCount++;
      requestBodies.push(JSON.parse(body || "{}"));

      if (requestCount > 1) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(chatBody(repairScenario === "ok" ? JSON.stringify(VALID_MISSION_PLAN) : JSON.stringify({ foo: "bar" })));
        return;
      }
      if (scenario === "ok") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(chatBody(JSON.stringify(VALID_MISSION_PLAN)));
        return;
      }
      if (scenario === "invalid-once") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(chatBody(JSON.stringify({ foo: "bar" })));
        return;
      }
      if (scenario === "always-invalid") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(chatBody(JSON.stringify({ foo: "bar" })));
        return;
      }
      if (scenario === "bad-task-id") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(chatBody(JSON.stringify(PLAN_WITH_BAD_TASK_ID)));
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
  repairScenario = "ok";
  requestCount = 0;
  requestBodies = [];
  await prisma.aiCallLog.deleteMany({});
  await prisma.missionStep.deleteMany({});
  await prisma.mission.deleteMany({});
  await prisma.trainingPlan.deleteMany({});
  await seedUser();
  await seedCandidateTasks();
  await configureProvider(`http://127.0.0.1:${port}/v1`);
});

afterAll(async () => {
  await prisma.$disconnect();
  delete (globalThis as unknown as { prisma?: PrismaClient }).prisma;
  vi.unstubAllEnvs();
  await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
});

async function loadService() {
  vi.resetModules();
  vi.stubEnv("DATABASE_URL", tempDbUrl);
  vi.stubEnv("DEEPSEEK_API_KEY", "");
  vi.stubEnv("QWEN_API_KEY", "");
  vi.stubEnv("DASHSCOPE_API_KEY", "");
  delete (globalThis as unknown as { prisma?: PrismaClient }).prisma;
  prisma = (await import("@/lib/prisma")).prisma;
  return import("./mission-service");
}

describe("regenerateMissionWithAI (migrated to ai-runtime)", () => {
  test("success: AI 计划落库，source=ai，taskId 只引用候选任务，用户数据进 data block", async () => {
    const { regenerateMissionWithAI } = await loadService();
    const result = await regenerateMissionWithAI(TEST_USER_ID, { locale: "zh", isPaidUser: false });
    expect(result.source).toBe("ai");
    expect(result.mission.title).toBe("攻克表达短板日");
    expect(result.mission.steps).toHaveLength(2);
    expect(result.mission.steps[0].taskId).toBe("candidate-task-1");
    expect(result.mission.steps[1].taskId).toBe("");
    expect(result.mission.source).toBe("ai");

    const mission = await prisma.mission.findUnique({ where: { userId_date: { userId: TEST_USER_ID, date: new Date().toISOString().slice(0, 10) } } });
    expect(mission).not.toBeNull();
    expect(JSON.parse(mission!.meta).source).toBe("ai");

    const logs = await prisma.aiCallLog.findMany({});
    expect(logs).toHaveLength(1);
    expect(logs[0].success).toBe(true);
    expect(logs[0].taskType).toBe("growth");
    expect(logs[0].modelTier).toBe("pro");

    const messages = requestBodies[0].messages!;
    expect(messages[0].content).toContain("今日作战计划");
    expect(messages[1].content).toContain("<today_candidate_tasks>");
    expect(messages[1].content).toContain("candidate-task-1");
    expect(messages[1].content).toContain("taskId 必须从候选训练任务中选择");
  });

  test("AI 非法 taskId 被清空：只允许引用候选任务", async () => {
    scenario = "bad-task-id";
    const { regenerateMissionWithAI } = await loadService();
    const result = await regenerateMissionWithAI(TEST_USER_ID, { locale: "zh", isPaidUser: false });
    expect(result.source).toBe("ai");
    const badStep = result.mission.steps.find((s) => s.title === "STAR 重写项目经历");
    expect(badStep!.taskId).toBe("");
    expect(badStep!.kind).toBe("training");
  });

  test("provider 失败: 回退规则版作战计划，source=fallback，mission 仍可用", async () => {
    scenario = "fail-500";
    const { regenerateMissionWithAI } = await loadService();
    const result = await regenerateMissionWithAI(TEST_USER_ID, { locale: "zh", isPaidUser: true });
    expect(result.source).toBe("fallback");
    expect(result.mission.steps.length).toBeGreaterThanOrEqual(1);
    expect(result.mission.source).toBe("fallback");

    const mission = await prisma.mission.findUnique({ where: { userId_date: { userId: TEST_USER_ID, date: new Date().toISOString().slice(0, 10) } } });
    expect(mission).not.toBeNull();
    expect(JSON.parse(mission!.meta).source).toBe("fallback");

    const logs = await prisma.aiCallLog.findMany({});
    expect(logs).toHaveLength(1);
    expect(logs[0].success).toBe(false);
    expect(logs[0].errorCode).toBe("AI_PROVIDER_ERROR");
  });

  test("AI 输出持续无效: 修复耗尽后回退规则版，source=fallback", async () => {
    scenario = "always-invalid";
    repairScenario = "invalid";
    const { regenerateMissionWithAI } = await loadService();
    const result = await regenerateMissionWithAI(TEST_USER_ID, { locale: "zh", isPaidUser: false });
    expect(result.source).toBe("fallback");
    expect(result.mission.steps.length).toBeGreaterThanOrEqual(1);

    const logs = await prisma.aiCallLog.findMany({});
    expect(logs).toHaveLength(1);
    expect(logs[0].success).toBe(false);
    expect(logs[0].errorCode).toBe("AI_OUTPUT_INVALID");
  });
});
