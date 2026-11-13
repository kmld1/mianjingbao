/**
 * Open Source 0.8 T3.9c：/api/role-tasks POST 迁移到 ai-runtime 的集成测试。
 * 全程只打 127.0.0.1 fake OpenAI-compatible server；stub 掉 DEEPSEEK/QWEN/DASHSCOPE env。
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import { createTempDbUrl, listenOnLoopback } from "@/lib/server/test-helpers";

const TEST_USER_ID = "user_role_tasks";
const TEST_ROLE_TASK_ID = "role-task-1";

const VALID_ROLE_TASK_RESULT = {
  scores: {
    problemUnderstanding: { score: 80, evidence: "能快速定位问题核心", deduction: "缺少数据支撑", improvement: "补充量化指标" },
    structuredThinking: { score: 75, evidence: "回答有总分总结构", deduction: "缺少边界条件", improvement: "补充边界情况" },
    roleExpertise: { score: 70, evidence: "岗位术语使用准确", deduction: "技术深度不足", improvement: "深挖底层原理" },
    dataAwareness: { score: 65, evidence: "有数据意识", deduction: "缺少具体指标", improvement: "补充性能数据" },
    riskAwareness: { score: 72, evidence: "能识别主要风险", deduction: "缺少应急预案", improvement: "补充备选方案" },
    communication: { score: 78, evidence: "表达清晰有层次", deduction: "缺少具体例证", improvement: "补充案例细节" },
    aiCollaboration: { score: 82, evidence: "展示 AI 提效能力", deduction: "缺少可靠性验证", improvement: "补充验证步骤" },
  },
  totalScore: 74,
  biggestConcern: "回答证据不足，可能影响面试官对参与度的判断",
  concernSource: "用户回答缺少具体数据与决策过程",
  riskySnippets: ["我负责了这个功能"],
  correctionAdvice: "补充可验证数据、具体行动和复盘结论后再进入下一轮模拟。",
  evidenceCard: {
    role: "后端开发",
    scenario: "订单系统重构",
    highlights: ["技术选型合理"],
    starStory: "订单系统重构中通过缓存方案解决穿透问题，峰值 QPS 提升三倍。",
    missingEvidence: ["性能量化数据"],
    resumeLine: "主导订单系统重构，解决缓存穿透问题",
    reverseQuestionPrep: "准备数据来源与个人贡献边界的追问",
    nextTrainingAdvice: "先补充证据，再进行同岗位模拟面试。",
  },
  improvementPlan: ["补充任务背景和约束", "补充个人行动和结果证据"],
  nextTrainingTasks: ["完成同岗位追问训练", "整理一版STAR故事"],
  confidenceNote: "本评估基于用户输入和训练任务生成，仅供练习参考；证据不足处需要补充事实。",
};

let prisma: PrismaClient;
let tempDbUrl: string;
let server: http.Server;
let port: number;
let requestCount = 0;
let requestBodies: Array<{ messages?: Array<{ role: string; content: string }> }> = [];
type Scenario = "ok" | "invalid-once" | "always-invalid" | "fail-500";
let scenario: Scenario = "ok";
let repairScenario: "ok" | "invalid" = "ok";

const VALID_SECRET = "m".repeat(64);

function chatBody(content: string) {
  return JSON.stringify({
    choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
    usage: { prompt_tokens: 150, completion_tokens: 80, total_tokens: 230 },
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
    create: { id: TEST_USER_ID, name: "role-tasks 测试用户", membershipTier: "pro" },
    update: { membershipTier: "pro", membershipExpiresAt: null },
  });
}

async function seedRoleTask() {
  await prisma.roleTask.create({
    data: {
      id: TEST_ROLE_TASK_ID,
      roleKey: "backend",
      taskType: "system_design",
      titleZh: "设计订单查询接口",
      titleEn: "Design order query API",
      scenarioZh: "高并发场景下设计订单查询服务",
      scenarioEn: "Design order query service under high concurrency",
      businessGoalZh: "支撑大促峰值流量",
      businessGoalEn: "Support peak traffic",
      knownInfoZh: "订单量日均千万级",
      knownInfoEn: "10M orders daily",
      constraintsZh: "延迟要求 p99 < 200ms",
      constraintsEn: "p99 latency < 200ms",
      outputReqZh: "给出架构方案与接口设计",
      outputReqEn: "Provide architecture and API design",
      scoreDimensions: "[]",
      difficulty: "hard",
      visible: true,
      status: "published",
    },
  });
}

beforeAll(async () => {
  tempDbUrl = createTempDbUrl("role-tasks");
  vi.resetModules();
  vi.stubEnv("DATABASE_URL", tempDbUrl);
  vi.stubEnv("AUTH_SECRET", VALID_SECRET);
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
        res.end(chatBody(repairScenario === "ok" ? JSON.stringify(VALID_ROLE_TASK_RESULT) : JSON.stringify({ foo: "bar" })));
        return;
      }
      if (scenario === "ok") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(chatBody(JSON.stringify(VALID_ROLE_TASK_RESULT)));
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
  await prisma.roleTaskResult.deleteMany({});
  await prisma.trainingPlan.deleteMany({});
  await prisma.roleTask.deleteMany({});
  await seedUser();
  await seedRoleTask();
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
  vi.stubEnv("AUTH_SECRET", VALID_SECRET);
  vi.stubEnv("DEEPSEEK_API_KEY", "");
  vi.stubEnv("QWEN_API_KEY", "");
  vi.stubEnv("DASHSCOPE_API_KEY", "");
  delete (globalThis as unknown as { prisma?: PrismaClient }).prisma;
  prisma = (await import("@/lib/prisma")).prisma;
  return import("./route");
}

async function postRequest(): Promise<Request> {
  const { createSessionToken } = await import("@/lib/server/auth-service");
  const sessionToken = await createSessionToken(TEST_USER_ID);
  return new Request("http://localhost/api/role-tasks", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-forwarded-for": `203.0.113.${Math.floor(Math.random() * 200) + 1}`,
      cookie: `mianjingbao_session=${encodeURIComponent(sessionToken)}`,
    },
    body: JSON.stringify({ roleTaskId: TEST_ROLE_TASK_ID, userAnswer: "我会先设计缓存层，再考虑分库分表方案，并补充监控告警。", prepMode: "standard" }),
  });
}

describe("POST /api/role-tasks (migrated to ai-runtime)", () => {
  test("success: 评估落库 + 训练任务 + providerMeta，AiCallLog taskType=role_task，用户数据进 data block", async () => {
    const { POST } = await loadRoute();
    const res = await POST(await postRequest());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.data.totalScore).toBe(74);
    expect(body.data.isPreview).toBe(false);
    expect(body.data.recordId).toBeTruthy();
    expect(body.data.providerMeta).toEqual({ providerId: "fake-local", model: "fake-model", modelTier: "flash", isFallback: false, routeReason: "flash_for_role_task" });

    const record = await prisma.roleTaskResult.findUnique({ where: { id: body.data.recordId } });
    expect(record).not.toBeNull();
    expect(record!.roleTaskId).toBe(TEST_ROLE_TASK_ID);
    expect(record!.isPreview).toBe(false);

    const tasks = await prisma.trainingPlan.findMany({ where: { sourceType: "role_task" } });
    expect(tasks.length).toBeGreaterThanOrEqual(1);

    const logs = await prisma.aiCallLog.findMany({});
    expect(logs).toHaveLength(1);
    expect(logs[0].success).toBe(true);
    expect(logs[0].taskType).toBe("role_task");
    expect(logs[0].totalTokens).toBe(230);

    const messages = requestBodies[0].messages!;
    expect(messages[1].content).toContain("<role_task>");
    expect(messages[1].content).toContain("<user_answer>");
    expect(messages[1].content).toContain("订单查询接口");
    expect(messages[0].content).not.toContain("订单查询接口");
  });

  test("repair success: 首轮无效 → 修复后有效，1 条成功 AiCallLog", async () => {
    scenario = "invalid-once";
    repairScenario = "ok";
    const { POST } = await loadRoute();
    const res = await POST(await postRequest());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.totalScore).toBe(74);
    expect(requestBodies).toHaveLength(2);
    const repairMessages = requestBodies[1].messages as Array<{ role: string; content: string }>;
    expect(repairMessages.map((m) => m.role)).toEqual(["system", "user", "assistant", "user"]);
  });

  test("repair 耗尽: 422 parse_failed model_error（迁移前同语义）", async () => {
    scenario = "always-invalid";
    repairScenario = "invalid";
    const { POST } = await loadRoute();
    const res = await POST(await postRequest());
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.success).toBe(false);
    expect(body.error).toBe("parse_failed");
    expect(body.errorCode).toBe("model_error");

    const logs = await prisma.aiCallLog.findMany({});
    expect(logs).toHaveLength(1);
    expect(logs[0].success).toBe(false);
    expect(logs[0].errorCode).toBe("AI_OUTPUT_INVALID");
  });

  test("provider 500: 502 AI_PROVIDER_ERROR model_error", async () => {
    scenario = "fail-500";
    const { POST } = await loadRoute();
    const res = await POST(await postRequest());
    expect(res.status).toBe(502);
    const body = await res.json();
    expect(body.success).toBe(false);
    expect(body.error).toBe("AI_PROVIDER_ERROR");
    expect(body.errorCode).toBe("model_error");
    expect(await prisma.roleTaskResult.count()).toBe(0);
  });
});
