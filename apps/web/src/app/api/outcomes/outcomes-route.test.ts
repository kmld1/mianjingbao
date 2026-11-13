/**
 * Open Source 0.8 T3.9d：/api/outcomes POST 迁移到 ai-runtime 的集成测试。
 * 全程只打 127.0.0.1 fake OpenAI-compatible server；stub 掉 DEEPSEEK/QWEN/DASHSCOPE env。
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import { createTempDbUrl, listenOnLoopback } from "@/lib/server/test-helpers";

const TEST_USER_ID = "user_outcomes";

const VALID_OUTCOME = {
  outcomeSummary: "本轮整体表现中规中矩，项目深度是主要短板。",
  likelySuccessFactors: ["对岗位核心要求理解清晰", "项目经历与岗位匹配度较高", "表达结构清晰有条理"],
  likelyRejectionReasons: ["关键问题回答不够深入", "缺乏具体数据支撑项目成果", "追问环节表现不够稳定"],
  interviewerConcerns: ["面试官可能对项目贡献边界存疑", "面试官可能关注技术深度是否足够"],
  riskyAnswerSnippets: ["部分回答可能过于笼统", "某些表述可能缺乏量化支撑"],
  nextRoundPreparation: ["准备更具体的项目数据和成果", "练习针对深挖追问的应对策略", "复盘本轮薄弱环节并针对性训练"],
  offerDecisionChecklist: ["确认薪资待遇是否符合预期", "评估团队技术栈和发展方向", "考虑通勤距离和工作强度"],
  salaryNegotiationPrep: "建议提前调研市场薪资水平，准备谈薪策略和底线。",
  nextTrainingPlan: ["针对薄弱环节进行专项训练", "练习结构化表达和STAR法则", "模拟追问场景提升应变能力"],
  growthUpdate: { logic: 5 },
  confidenceNote: "本分析基于用户主观记录和AI推测，仅供参考，不构成确定性判断。",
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
    usage: { prompt_tokens: 200, completion_tokens: 100, total_tokens: 300 },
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
    create: { id: TEST_USER_ID, name: "outcomes 测试用户", membershipTier: "pro", membershipExpiresAt: new Date(Date.now() + 30 * 86400000) },
    update: { membershipTier: "pro", membershipExpiresAt: new Date(Date.now() + 30 * 86400000) },
  });
}

beforeAll(async () => {
  tempDbUrl = createTempDbUrl("outcomes");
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
        res.end(chatBody(JSON.stringify(VALID_OUTCOME)));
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
  await prisma.interviewOutcome.deleteMany({});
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
  return new Request("http://localhost/api/outcomes", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-forwarded-for": `203.0.113.${Math.floor(Math.random() * 200) + 1}`,
      "x-idempotency-key": `test-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      cookie: `mianjingbao_session=${encodeURIComponent(sessionToken)}`,
    },
    body: JSON.stringify({
      company: "某大厂",
      role: "后端开发",
      interviewRound: "二面",
      outcome: "rejected",
      questionsAsked: "请介绍你最有挑战的项目",
      answeredWell: "项目背景讲得比较清楚",
      stuckPoints: "被追问性能指标时答不上来",
      officialFeedback: "项目深度不足",
      selfRating: 60,
    }),
  });
}

describe("POST /api/outcomes (migrated to ai-runtime)", () => {
  test("success: 复盘落库 + 训练任务 + quota attempt 成功，providerMeta 保持旧字段结构", async () => {
    const { POST } = await loadRoute();
    const res = await POST(await postRequest());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.data.outcomeSummary).toBe(VALID_OUTCOME.outcomeSummary);
    expect(body.data.recordId).toBeTruthy();
    expect(body.data.isPreview).toBe(false);
    expect(body.data.providerMeta).toEqual({ providerId: "fake-local", model: "fake-model", modelTier: "flash", isFallback: false, routeReason: "flash_for_outcome_analysis" });

    const record = await prisma.interviewOutcome.findUnique({ where: { id: body.data.recordId } });
    expect(record).not.toBeNull();
    expect(record!.outcome).toBe("rejected");

    const attempts = await prisma.eventLog.findMany({ where: { event: "quota_action_attempt" } });
    expect(attempts).toHaveLength(1);
    expect(JSON.parse(attempts[0].meta).status).toBe("success");

    const tasks = await prisma.trainingPlan.findMany({ where: { sourceType: "interview_outcome" } });
    expect(tasks.length).toBeGreaterThanOrEqual(1);

    const logs = await prisma.aiCallLog.findMany({});
    expect(logs).toHaveLength(1);
    expect(logs[0].success).toBe(true);
    expect(logs[0].taskType).toBe("outcome_analysis");

    // 用户数据进 data block；system 不含用户内容
    const messages = requestBodies[0].messages!;
    expect(messages[1].content).toContain("<interview_context>");
    expect(messages[1].content).toContain("<questions_asked>");
    expect(messages[1].content).toContain("某大厂");
    expect(messages[0].content).not.toContain("某大厂");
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
