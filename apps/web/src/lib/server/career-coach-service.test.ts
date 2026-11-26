/**
 * Open Source 0.8 T3.9a：career-coach-service 迁移到 ai-runtime 的集成测试。
 * 全程只打 127.0.0.1 fake OpenAI-compatible server；stub 掉 DEEPSEEK/QWEN/DASHSCOPE env。
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import { createTempDbUrl, listenOnLoopback } from "./test-helpers";

const TEST_USER_ID = "user_career_coach";

const VALID_STRATEGY = {
  competitiveness: 68,
  strengths: ["逻辑论证扎实，能引用项目数据", "技术深度足够，能说明取舍"],
  weaknesses: ["表达缺乏结构化分层", "量化结果支撑不足"],
  topRisk: "表达短板在压力面中会被追问击穿",
  roadmap: [
    { day: 1, focus: "诊断与起步", action: "完成一次简历/JD 匹配分析", expectedGain: "明确当前差距" },
    { day: 2, focus: "表达巩固", action: "用 STAR 框架重写 2 个项目经历", expectedGain: "表达维度 +5 分" },
    { day: 7, focus: "冲刺演练", action: "完成 1 轮完整模拟面试并复盘", expectedGain: "整体评分提升 5-10 分" },
  ],
  interviewStrategy: "自我介绍用总分总结构，先结论后展开，反问环节准备 3 个问题。",
  roleAdvice: "可以继续投递目标岗位，但建议优先完成训练再集中投递。",
  summary: "当前竞争力 68 分，最大短板是表达，按 7 天路线先补短板再冲刺。",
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

function chatBody(content: string) {
  return JSON.stringify({
    choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
    usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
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
  tempDbUrl = createTempDbUrl("career-coach");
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
        // 修复轮次：成功或持续无效
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(chatBody(repairScenario === "ok" ? JSON.stringify(VALID_STRATEGY) : JSON.stringify({ foo: "bar" })));
        return;
      }
      if (scenario === "ok") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(chatBody(JSON.stringify(VALID_STRATEGY)));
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

async function seedUser() {
  await prisma.user.upsert({
    where: { id: TEST_USER_ID },
    create: { id: TEST_USER_ID, name: "career-coach 测试用户" },
    update: { membershipTier: "free", membershipExpiresAt: null },
  });
}

beforeEach(async () => {
  scenario = "ok";
  repairScenario = "ok";
  requestCount = 0;
  requestBodies = [];
  await prisma.aiCallLog.deleteMany({});
  await prisma.careerStrategy.deleteMany({});
  await prisma.eventLog.deleteMany({});
  await seedUser();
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
  return import("./career-coach-service");
}

describe("generateCareerStrategy (migrated to ai-runtime)", () => {
  test("success: AI 有效策略落库，source=ai，AiCallLog 记录 taskType=growth，用户数据进 data block", async () => {
    const { generateCareerStrategy } = await loadService();
    const result = await generateCareerStrategy(TEST_USER_ID, { locale: "zh" });
    expect(result.source).toBe("ai");
    expect(result.regenerated).toBe(true);
    expect(result.strategy).not.toBeNull();
    expect(result.strategy!.competitiveness).toBe(68);
    expect(result.strategy!.source).toBe("ai");

    const row = await prisma.careerStrategy.findUnique({ where: { userId: TEST_USER_ID } });
    expect(row).not.toBeNull();
    const meta = JSON.parse(row!.meta || "{}");
    expect(meta.source ?? "ai").toBe("ai");

    const logs = await prisma.aiCallLog.findMany({});
    expect(logs).toHaveLength(1);
    expect(logs[0].success).toBe(true);
    expect(logs[0].taskType).toBe("growth");
    expect(logs[0].modelTier).toBe("flash");
    expect(logs[0].providerId).toBe("fake-local");

    // system 只放角色/规则；用户数据在 user message 的 data block 内
    const messages = requestBodies[0].messages!;
    expect(messages[0].role).toBe("system");
    expect(messages[0].content).toContain("求职教练");
    expect(messages[1].role).toBe("user");
    expect(messages[1].content).toContain("<career_goal>");
    expect(messages[1].content).toContain("<resume_excerpt>");
    expect(messages[1].content).toContain("<match_analysis>");
    expect(messages[1].content).toContain("<skill_profile>");
    expect(messages[1].content).toContain("<training_stats>");
    expect(messages[1].content).not.toContain("你是一位顶级 AI 求职教练");
  });

  test("repair success: 首轮输出无效 → 修复后有效，source=ai，1 条成功 AiCallLog", async () => {
    scenario = "invalid-once";
    repairScenario = "ok";
    const { generateCareerStrategy } = await loadService();
    const result = await generateCareerStrategy(TEST_USER_ID, { locale: "en" });
    expect(result.source).toBe("ai");
    expect(result.strategy!.competitiveness).toBe(68);

    // system prompt 带英文输出指令；修复请求拼接在原始消息之后
    const messages = requestBodies[0].messages!;
    expect(messages[0].content).toContain("请使用英文输出");
    expect(requestBodies).toHaveLength(2);
    const repairMessages = requestBodies[1].messages as Array<{ role: string; content: string }>;
    expect(repairMessages.map((m) => m.role)).toEqual(["system", "user", "assistant", "user"]);
    expect(repairMessages[3].content).toContain("请只输出符合要求的 JSON");

    const logs = await prisma.aiCallLog.findMany({});
    expect(logs).toHaveLength(1);
    expect(logs[0].success).toBe(true);
    // CLOSE-002：首轮无效输出与修复轮次均计入同一条日志（每轮 100+50）。
    expect(logs[0].promptTokens).toBe(200);
    expect(logs[0].completionTokens).toBe(100);
    expect(logs[0].totalTokens).toBe(300);
    expect(logs[0].usageStatus).toBe("complete");
    expect(logs[0].requestCount).toBe(2);
  });

  test("AI 校验始终失败: 回退规则生成，source=fallback，meta 标记 fallback", async () => {
    scenario = "always-invalid";
    repairScenario = "invalid";
    const { generateCareerStrategy } = await loadService();
    const result = await generateCareerStrategy(TEST_USER_ID);
    expect(result.source).toBe("fallback");
    expect(result.regenerated).toBe(true);
    expect(result.strategy!.source).toBe("fallback");

    const row = await prisma.careerStrategy.findUnique({ where: { userId: TEST_USER_ID } });
    expect(JSON.parse(row!.meta).source).toBe("fallback");

    const logs = await prisma.aiCallLog.findMany({});
    expect(logs).toHaveLength(1);
    expect(logs[0].success).toBe(false);
    expect(logs[0].errorCode).toBe("AI_OUTPUT_INVALID");
  });

  test("provider 失败且有旧策略: 返回缓存，source=cached，不覆盖旧数据", async () => {
    await prisma.careerStrategy.create({
      data: {
        userId: TEST_USER_ID,
        goalId: "",
        competitiveness: 55,
        strengths: JSON.stringify(["旧策略优势"]),
        weaknesses: JSON.stringify(["旧策略短板"]),
        topRisk: "旧风险",
        roadmap: JSON.stringify([{ day: 1, focus: "旧主题", action: "旧动作", expectedGain: "旧收益" }]),
        interviewStrategy: "旧策略",
        roleAdvice: "旧建议",
        summary: "旧总评",
      },
    });
    scenario = "fail-500";
    const { generateCareerStrategy } = await loadService();
    const result = await generateCareerStrategy(TEST_USER_ID);
    expect(result.source).toBe("cached");
    expect(result.regenerated).toBe(false);
    expect(result.strategy!.competitiveness).toBe(55);

    const row = await prisma.careerStrategy.findUnique({ where: { userId: TEST_USER_ID } });
    expect(JSON.parse(row!.strengths)).toEqual(["旧策略优势"]);

    const logs = await prisma.aiCallLog.findMany({});
    expect(logs).toHaveLength(1);
    expect(logs[0].success).toBe(false);
    expect(logs[0].errorCode).toBe("AI_PROVIDER_ERROR");
  });

  test("provider 失败且无旧策略: 规则兜底落库，source=fallback，接口可用", async () => {
    scenario = "fail-500";
    const { generateCareerStrategy } = await loadService();
    const result = await generateCareerStrategy(TEST_USER_ID);
    expect(result.source).toBe("fallback");
    expect(result.strategy).not.toBeNull();
    expect(result.strategy!.competitiveness).toBeGreaterThanOrEqual(0);

    const row = await prisma.careerStrategy.findUnique({ where: { userId: TEST_USER_ID } });
    expect(row).not.toBeNull();
    expect(JSON.parse(row!.meta).source).toBe("fallback");
  });
});
