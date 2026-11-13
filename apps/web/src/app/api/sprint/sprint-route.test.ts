/**
 * Open Source 0.8 T3.9d：/api/sprint POST 迁移到 ai-runtime 的集成测试。
 * 全程只打 127.0.0.1 fake OpenAI-compatible server；stub 掉 DEEPSEEK/QWEN/DASHSCOPE env。
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import { createTempDbUrl, listenOnLoopback } from "@/lib/server/test-helpers";

const TEST_USER_ID = "user_sprint";

const VALID_SPRINT = {
  sprintSummary: "围绕岗位匹配、项目证据与追问风险做面试前冲刺准备。",
  mustPracticeQuestions: [
    {
      question: "请结合岗位要求讲一个最能证明匹配度的项目经历",
      whyPriority: "同时考察岗位理解、项目证据与表达结构",
      interviewerFocus: "面试官关注项目贡献是否可验证",
      commonMistakes: "只描述过程不说明结果",
      answerStructure: "按背景、任务、行动、结果、复盘五段组织",
      followUpQuestions: ["这个项目里你最关键的个人贡献是什么？"],
      mockInterviewTopic: "后端项目经历追问",
    },
    {
      question: "介绍一个你解决过的性能瓶颈",
      whyPriority: "考察技术深度与调优方法",
      interviewerFocus: "关注定位问题与量化结果",
      commonMistakes: "缺少前后数据对比",
      answerStructure: "先说指标再说方案最后说收益",
      followUpQuestions: ["瓶颈的根因是什么？"],
      mockInterviewTopic: "性能调优深挖",
    },
    {
      question: "你如何看待缓存与消息队列的选型",
      whyPriority: "考察系统设计权衡能力",
      interviewerFocus: "关注 trade-off 分析",
      commonMistakes: "只罗列组件不比较取舍",
      answerStructure: "按场景、备选、权衡、结论组织",
      followUpQuestions: ["极端场景下如何兜底？"],
      mockInterviewTopic: "系统设计权衡",
    },
    {
      question: "讲一个团队协作中推动落地的经历",
      whyPriority: "考察协作与推动力",
      interviewerFocus: "关注个人角色与沟通方式",
      commonMistakes: "功劳边界不清",
      answerStructure: "先说目标再说分歧最后说结果",
      followUpQuestions: ["分歧最大时你做了什么？"],
      mockInterviewTopic: "协作案例追问",
    },
    {
      question: "你未来三年的技术规划",
      whyPriority: "考察稳定性与成长性",
      interviewerFocus: "关注规划是否具体",
      commonMistakes: "回答空泛",
      answerStructure: "按短期、中期、长期组织",
      followUpQuestions: ["为什么选择这个方向？"],
      mockInterviewTopic: "职业规划",
    },
  ],
  projectRiskPoints: [
    {
      riskPoint: "订单重构项目的性能数据需要提前补证据",
      likelyFollowUp: "面试官会追问具体指标与调优过程",
      easyToFail: "容易停留在功能描述",
      suggestedEvidence: "准备 QPS、延迟、资源占用等前后对比",
      starStructure: "按情境、任务、行动、结果组织并补充反思",
    },
    {
      riskPoint: "技术选型理由需要能自圆其说",
      likelyFollowUp: "追问为什么不用其他方案",
      easyToFail: "只说主流不说约束",
      suggestedEvidence: "准备选型时的约束条件与对比结论",
      starStructure: "先结论再对比最后落决定",
    },
    {
      riskPoint: "个人贡献边界要讲清楚",
      likelyFollowUp: "追问哪些部分是你独立完成的",
      easyToFail: "团队成果说成个人成果",
      suggestedEvidence: "明确列出个人负责模块与协作方式",
      starStructure: "先角色再行动最后结果",
    },
  ],
  selfIntroduction: {
    zhVersion: "面试官好，我是【姓名】，有【年限】后端开发经验。最近一个项目是订单系统重构，我负责缓存方案设计，解决了缓存穿透问题。",
    enVersion: "",
    structureNote: "控制在一分钟内，先讲岗位匹配，再讲关键项目证据。",
    commonIssues: ["时间过长", "缺少岗位匹配点"],
  },
  reverseQuestions: [
    { question: "这个岗位未来三个月最希望解决的关键问题是什么？", category: "business", whyGood: "了解业务目标与团队重点。" },
    { question: "团队如何评价这个岗位的产出质量？", category: "team", whyGood: "了解评价标准。" },
    { question: "加入后前期最需要补齐什么能力？", category: "growth", whyGood: "判断成长空间。" },
  ],
  preInterviewChecklist: [
    { item: "确认岗位关键词", category: "prepare", done: false },
    { item: "准备一分钟自我介绍", category: "prepare", done: false },
    { item: "复盘核心项目证据", category: "prepare", done: false },
    { item: "列出三类追问", category: "prepare", done: false },
    { item: "准备反问问题", category: "prepare", done: false },
    { item: "检查设备和环境", category: "prepare", done: false },
  ],
  pressureFollowUps: [
    { question: "如果项目结果不理想，你认为主要责任在哪里？", purpose: "观察复盘稳定性", strategy: "先承认风险再说明约束与补救" },
    { question: "这个方案上线后如果故障了怎么办？", purpose: "考察应急预案", strategy: "讲监控、回滚与复盘" },
    { question: "你凭什么认为你能胜任？", purpose: "考察自信与证据", strategy: "用数据与案例说话" },
  ],
  sprintTrainingTasks: [
    { task: "练习自我介绍", type: "practice", estimatedMinutes: 15 },
    { task: "复盘核心项目", type: "practice", estimatedMinutes: 30 },
    { task: "模拟岗位追问", type: "practice", estimatedMinutes: 30 },
    { task: "准备反问问题", type: "practice", estimatedMinutes: 15 },
    { task: "检查面试材料", type: "practice", estimatedMinutes: 10 },
  ],
  estimatedPrepTime: "约3-4小时",
  nextBestAction: "先从第一道必练题开始，完成一轮口头模拟后再修正项目证据。",
  confidenceNote: "本计划基于公开信息、岗位要求和输入材料生成，仅作为训练参考，来源不确定处按未验证处理。",
};

let prisma: PrismaClient;
let tempDbUrl: string;
let server: http.Server;
let port: number;
let requestBodies: Array<{ messages?: Array<{ role: string; content: string }> }> = [];
type Scenario = "ok" | "invalid-json" | "fail-500";
let scenario: Scenario = "ok";

const VALID_SECRET = "m".repeat(64);

function chatBody(content: string) {
  return JSON.stringify({
    choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
    usage: { prompt_tokens: 250, completion_tokens: 120, total_tokens: 370 },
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
    create: { id: TEST_USER_ID, name: "sprint 测试用户", membershipTier: "pro", membershipExpiresAt: new Date(Date.now() + 30 * 86400000) },
    update: { membershipTier: "pro", membershipExpiresAt: new Date(Date.now() + 30 * 86400000) },
  });
}

beforeAll(async () => {
  tempDbUrl = createTempDbUrl("sprint");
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
      requestBodies.push(JSON.parse(body || "{}"));
      if (scenario === "ok") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(chatBody(JSON.stringify(VALID_SPRINT)));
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
  await prisma.sprintPlan.deleteMany({});
  await prisma.historyRecord.deleteMany({});
  await prisma.trainingPlan.deleteMany({});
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
  return new Request("http://localhost/api/sprint", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-forwarded-for": `203.0.113.${Math.floor(Math.random() * 200) + 1}`,
      "x-idempotency-key": `test-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      cookie: `mianjingbao_session=${encodeURIComponent(sessionToken)}`,
    },
    body: JSON.stringify({
      company: "字节跳动",
      role: "后端开发",
      interviewTime: "2026-08-16 10:00",
      interviewRound: "一面",
      resumeSnippet: "3 年后端经验，熟悉 Node.js 与 Redis，主导过订单系统重构。",
      jdSnippet: "要求掌握 Node.js、Redis 与分布式系统设计。",
      biggestWorry: "系统设计题回答深度不足",
      needPressure: true,
    }),
  });
}

describe("POST /api/sprint (migrated to ai-runtime)", () => {
  test("success: 冲刺计划落库 + 训练任务 + quota attempt 成功，providerMeta 保持旧字段结构", async () => {
    const { POST } = await loadRoute();
    const res = await POST(await postRequest());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.data.sprintSummary).toBe(VALID_SPRINT.sprintSummary);
    expect(body.data.recordId).toBeTruthy();
    expect(body.data.isPreview).toBe(false);
    expect(body.data.sourceCredibility).toBe("unverified");
    expect(body.data.providerMeta).toEqual({ providerId: "fake-local", model: "fake-model", modelTier: "flash", isFallback: false, routeReason: "flash_for_sprint_plan" });

    const record = await prisma.sprintPlan.findUnique({ where: { id: body.data.recordId } });
    expect(record).not.toBeNull();
    expect(record!.company).toBe("字节跳动");
    expect(record!.needPressure).toBe(true);

    const attempts = await prisma.eventLog.findMany({ where: { event: "quota_action_attempt" } });
    expect(attempts).toHaveLength(1);
    expect(JSON.parse(attempts[0].meta).status).toBe("success");

    const tasks = await prisma.trainingPlan.findMany({ where: { sourceType: "sprint" } });
    expect(tasks.length).toBeGreaterThanOrEqual(1);

    const logs = await prisma.aiCallLog.findMany({});
    expect(logs).toHaveLength(1);
    expect(logs[0].success).toBe(true);
    expect(logs[0].taskType).toBe("sprint_plan");

    // 用户数据进 data block；system 不含用户内容
    const messages = requestBodies[0].messages!;
    expect(messages[1].content).toContain("<interview_context>");
    expect(messages[1].content).toContain("<resume_snippet>");
    expect(messages[1].content).toContain("<jd_snippet>");
    expect(messages[1].content).toContain("订单系统重构");
    expect(messages[0].content).not.toContain("订单系统重构");
  });

  test("invalid output: 422 provider_invalid_json model_error + quota attempt 记失败（迁移前同语义）", async () => {
    scenario = "invalid-json";
    const { POST } = await loadRoute();
    const res = await POST(await postRequest());
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.success).toBe(false);
    expect(body.error).toBe("provider_invalid_json");
    expect(body.errorCode).toBe("model_error");

    const attempts = await prisma.eventLog.findMany({ where: { event: "quota_action_attempt" } });
    expect(attempts).toHaveLength(1);
    expect(JSON.parse(attempts[0].meta).status).toBe("failed");
    expect(JSON.parse(attempts[0].meta).error).toBe("provider_invalid_json");
  });

  test("provider 500: 502 provider_unknown_error model_error（迁移前 classifyProviderError 同语义）", async () => {
    scenario = "fail-500";
    const { POST } = await loadRoute();
    const res = await POST(await postRequest());
    expect(res.status).toBe(502);
    const body = await res.json();
    expect(body.success).toBe(false);
    expect(body.error).toBe("provider_unknown_error");
    expect(body.errorCode).toBe("model_error");

    const logs = await prisma.aiCallLog.findMany({});
    expect(logs).toHaveLength(1);
    expect(logs[0].success).toBe(false);
    expect(logs[0].errorCode).toBe("AI_PROVIDER_ERROR");
  });
});
