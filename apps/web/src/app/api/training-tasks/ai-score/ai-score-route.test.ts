import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import { createTempDbUrl, listenOnLoopback } from "@/lib/server/test-helpers";

const TEST_USER_ID = "user_ai_score_route";
const TEST_TASK_ID = "task_ai_score_route";
const VALID_SECRET = "c".repeat(64);

/** 高分段评分对象：总分 ≥ 85 不触发追问任务（technical_explain rubric）。 */
const VALID_SCORE_HIGH = {
  score: 88,
  feedback: "概念准确，结构清晰，能举例说明，也解释了选型取舍。",
  evidence: "回答覆盖签名机制与防篡改要点",
  nextAction: "用 STAR 结构重写一次技术回答",
  rubricBreakdown: { accuracy: 90, structure: 85, depth: 88, clarity: 86 },
  coachProblems: "示例可以更贴近真实业务",
  coachWhy: "业务背景不足导致例子泛化",
  coachHowToFix: "补充一个真实项目的技术决策",
  coachStructure: "概念 → 机制 → 权衡 → 场景",
  coachNext: "练习在回答中主动加入取舍分析",
};

/** 低分段评分对象：structure 45 < 70，应触发 star_rewrite 追问任务。 */
const VALID_SCORE_LOW = {
  score: 64,
  feedback: "概念基本正确，但结构不够清晰，举例不够具体。",
  evidence: "回答包含基础概念但缺少取舍说明",
  nextAction: "用 STAR 结构重新组织一次回答",
  rubricBreakdown: { accuracy: 78, structure: 45, depth: 60, clarity: 66 },
  coachProblems: "结构松散",
  coachWhy: "没有先结论后展开",
  coachHowToFix: "先给出结论再分层展开",
  coachStructure: "结论 → 机制 → 权衡 → 场景",
  coachNext: "练习结论先行",
};

type Scenario = "ok" | "malformed-once" | "always-invalid" | "fail-500";

let prisma: PrismaClient;
let tempDbUrl: string;
let server: http.Server;
let port: number;
let scenario: Scenario = "ok";
let fixture: Record<string, unknown> | string = VALID_SCORE_HIGH;
let requestCount = 0;
let requestBodies: Array<Record<string, unknown>> = [];
let sessionToken = "";

async function configureProvider(baseURL: string) {
  await prisma.appConfig.upsert({
    where: { key: "ai.providers" },
    create: {
      key: "ai.providers",
      category: "ai",
      value: JSON.stringify([
        { id: "fake-local", name: "fake", type: "openai-compatible", networkScope: "local", baseURL, model: "fake-model" },
      ]),
    },
    update: {
      value: JSON.stringify([
        { id: "fake-local", name: "fake", type: "openai-compatible", networkScope: "local", baseURL, model: "fake-model" },
      ]),
    },
  });
  await prisma.appConfig.upsert({
    where: { key: "ai.policy" },
    create: { key: "ai.policy", category: "ai", value: JSON.stringify({ mode: "hybrid", activeProviderId: "fake-local", fallback: [] }) },
    update: { value: JSON.stringify({ mode: "hybrid", activeProviderId: "fake-local", fallback: [] }) },
  });
}

function chatCompletionBody(content: string, usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number }) {
  return JSON.stringify({
    choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
    ...(usage ? { usage } : {}),
  });
}

beforeAll(async () => {
  tempDbUrl = createTempDbUrl("ai-score-route");
  vi.resetModules();
  vi.stubEnv("DATABASE_URL", tempDbUrl);
  vi.stubEnv("MIANJINGBAO_EDITION", "hosted");
  vi.stubEnv("AUTH_SECRET", VALID_SECRET);
  vi.stubEnv("DEEPSEEK_API_KEY", "");
  vi.stubEnv("QWEN_API_KEY", "");
  vi.stubEnv("DASHSCOPE_API_KEY", "");
  delete (globalThis as unknown as { prisma?: PrismaClient }).prisma;
  prisma = (await import("@/lib/prisma")).prisma;
  const { createSessionToken } = await import("@/lib/server/auth-service");
  sessionToken = await createSessionToken(TEST_USER_ID);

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
      const isRepair = requestCount > 1;

      if (scenario === "fail-500") {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { message: "boom" } }));
        return;
      }
      if (scenario === "always-invalid") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(chatCompletionBody("这不是 JSON 输出", { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 }));
        return;
      }
      if (scenario === "malformed-once" && !isRepair) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(chatCompletionBody("这不是 JSON 输出", { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 }));
        return;
      }
      // ok 或修复轮：返回合法评分对象
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(chatCompletionBody(typeof fixture === "string" ? fixture : JSON.stringify(fixture), { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 }));
    });
  });
  await listenOnLoopback(server);
  port = (server.address() as AddressInfo).port;
  await configureProvider(`http://127.0.0.1:${port}/v1`);
});

beforeEach(async () => {
  vi.stubEnv("MIANJINGBAO_EDITION", "hosted");
  scenario = "ok";
  fixture = VALID_SCORE_HIGH;
  requestCount = 0;
  requestBodies = [];
  await prisma.aiCallLog.deleteMany({});
  await prisma.eventLog.deleteMany({});
  await prisma.evidenceChain.deleteMany({});
  await prisma.skillProfile.deleteMany({});
  await prisma.usageQuota.deleteMany({});
  await prisma.historyRecord.deleteMany({ where: { userId: TEST_USER_ID } });
  await prisma.analysis.deleteMany({ where: { userId: TEST_USER_ID } });
  await prisma.sprintPlan.deleteMany({ where: { userId: TEST_USER_ID } });
  await prisma.interviewOutcome.deleteMany({ where: { userId: TEST_USER_ID } });
  await prisma.trainingPlan.deleteMany({ where: { userId: TEST_USER_ID } });
  await prisma.preparationCase.deleteMany({ where: { userId: TEST_USER_ID } });
  await configureProvider(`http://127.0.0.1:${port}/v1`);
  await prisma.user.upsert({
    where: { id: TEST_USER_ID },
    create: { id: TEST_USER_ID, name: "评分测试用户" },
    update: { membershipTier: "free", membershipExpiresAt: null },
  });
  await prisma.trainingPlan.create({
    data: {
      id: TEST_TASK_ID,
      title: "解释 JWT 的签名机制",
      type: "technical",
      status: "doing",
      targetWeakness: "技术表达",
      weaknessDimension: "structure",
      taskType: "technical_explain",
      description: "请解释 JWT 的签名机制并说明为何需要防篡改",
      userId: TEST_USER_ID,
    },
  });
});

describe("history read model", () => {
  async function readHistory(params: URLSearchParams) {
    const { GET } = await import("../../history/route");
    return GET(new Request(`http://localhost/api/history?${params}`, {
      headers: { cookie: `mianjingbao_session=${encodeURIComponent(sessionToken)}` },
    }));
  }

  test("pagination accepts fractional limits and traverses equal timestamps without omissions", async () => {
    const createdAt = new Date("2026-11-01T10:00:00.000Z");
    await prisma.historyRecord.createMany({ data: ["history-a", "history-b", "history-c"].map((id) => ({
      id, userId: TEST_USER_ID, type: "mock_interview", title: id, summary: "", detail: "{}", score: 70, createdAt,
    })) });
    const params = new URLSearchParams({ limit: "1.5" });
    const ids: string[] = [];
    for (let index = 0; index < 3; index += 1) {
      const response = await readHistory(params);
      expect(response.status).toBe(200);
      const { data } = await response.json();
      expect(data.records).toHaveLength(1);
      ids.push(data.records[0].id);
      if (index < 2) {
        expect(data.nextCursor).toBeTypeOf("string");
        params.set("cursor", data.nextCursor);
      } else {
        expect(data.nextCursor).toBeNull();
      }
    }
    expect(ids).toEqual(["history-c", "history-b", "history-a"]);
  });

  test("reads a deep-linked record outside the first page and keeps owner isolation", async () => {
    await prisma.historyRecord.createMany({ data: Array.from({ length: 51 }, (_, index) => ({
      id: `history-${String(index).padStart(2, "0")}`, userId: TEST_USER_ID,
      type: "mock_interview", title: `练习 ${index}`, summary: "", detail: "{}", score: 70,
      createdAt: new Date(Date.UTC(2026, 10, 1, 0, index)),
    })) });
    const first = await readHistory(new URLSearchParams());
    expect((await first.json()).data.records.map((record: { id: string }) => record.id)).not.toContain("history-00");
    const linked = await readHistory(new URLSearchParams({ id: "history-00" }));
    expect(linked.status).toBe(200);
    expect((await linked.json()).data).toMatchObject({ records: [{ id: "history-00" }], nextCursor: null });

    await prisma.user.upsert({ where: { id: "history-other-owner" }, create: { id: "history-other-owner" }, update: {} });
    await prisma.historyRecord.create({ data: {
      id: "history-foreign", userId: "history-other-owner", type: "mock_interview", title: "private", summary: "", detail: "{}", score: 70,
    } });
    const foreign = await readHistory(new URLSearchParams({ id: "history-foreign" }));
    expect((await foreign.json()).data.records).toEqual([]);
  });
});

afterAll(async () => {
  await prisma.$disconnect();
  delete (globalThis as unknown as { prisma?: PrismaClient }).prisma;
  vi.unstubAllEnvs();
  vi.stubEnv("DATABASE_URL", tempDbUrl);
  vi.stubEnv("MIANJINGBAO_EDITION", "hosted");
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

function postRequest(taskId: string, idempotencyKey?: string, overrides: Record<string, unknown> = {}): Request {
  return new Request("http://localhost/api/training-tasks/ai-score", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      cookie: `mianjingbao_session=${encodeURIComponent(sessionToken)}`,
      ...(idempotencyKey ? { "x-idempotency-key": idempotencyKey } : {}),
    },
    body: JSON.stringify({
      taskId,
      question: "请解释 JWT 的签名机制",
      userAnswer: "JWT 由头部、载荷和签名三部分组成，签名使用 HMAC 或 RSA 算法，接收方可用密钥验证完整性，防止内容被篡改。",
      ...overrides,
    }),
  });
}

type GrowthPayload = {
  avgScore: number;
  highestScore: number;
  drillCount: number;
  weeklyCompleted: number;
  streakDays: number;
  activeDaysCount: number;
  completedTrainingCount: number;
  pendingTrainingCount: number;
  skippedTrainingCount: number;
  dbCounts: Record<string, number>;
  taskProgress: { tasksCompleted: number; tasksTotal: number; lastActiveAt: string };
  skillProfileTrend: Record<string, Array<{ date: string; score: number }>>;
  skillProfileCurrent: Record<string, { score: number; level: string; evidenceCount: number }>;
  trainingObservations: Array<{
    attemptId: string;
    attemptKind: string | null;
    taskId: string;
    taskTitle: string | null;
    caseId: string;
    dimension: string;
    createdAt: string;
    score: number;
    questionText: string | null;
    answerExcerpt: string | null;
    evidence: string;
    scoreSource: string | null;
    rubricKey: string | null;
    rubricVersion: string | null;
  }>;
  evidenceComparisons: Array<{
    dimension: string;
    caseId: string;
    taskId: string;
    questionText: string | null;
    previous: { attemptId: string; score: number; createdAt: string };
    latest: { attemptId: string; score: number; createdAt: string };
    delta: number;
  }>;
  trainingEvidenceChain: Array<{ id: string }>;
  evidenceCases: Array<{ caseId: string }>;
};

async function getGrowthProfile(caseId?: string): Promise<GrowthPayload> {
  const { GET } = await import("../../growth-profile/route");
  const url = new URL("http://localhost/api/growth-profile");
  if (caseId !== undefined) url.searchParams.set("caseId", caseId);
  const response = await GET(new Request(url, {
    headers: { cookie: `mianjingbao_session=${encodeURIComponent(sessionToken)}` },
  }));
  expect(response.status).toBe(200);
  return (await response.json()).data as GrowthPayload;
}

describe("POST /api/training-tasks/ai-score (migrated to ai-runtime)", () => {
  test("总量、本周训练和连续天数不随最近50或100条列表截断", async () => {
    const now = new Date();
    const daysAgo = (days: number) => new Date(now.getTime() - days * 86_400_000);
    await prisma.analysis.createMany({ data: Array.from({ length: 140 }, (_, index) => ({
      userId: TEST_USER_ID, overallScore: index < 120 ? 90 : 10,
      createdAt: index < 120 ? now : daysAgo(30), summary: "summary", transcript: "large transcript",
      strengths: "[]", weaknesses: "[]", suggestions: "[]", perQuestion: "[]",
    })) });
    await prisma.historyRecord.createMany({ data: Array.from({ length: 145 }, (_, index) => ({
      userId: TEST_USER_ID, type: "mock_interview", title: "练习", summary: "", detail: "{}",
      createdAt: index < 130 ? now : daysAgo(index - 129),
    })) });
    await prisma.sprintPlan.createMany({ data: Array.from({ length: 56 }, (_, index) => ({
      userId: TEST_USER_ID, company: "公司", role: "岗位", createdAt: index < 55 ? now : daysAgo(45),
    })) });
    await prisma.interviewOutcome.createMany({ data: Array.from({ length: 55 }, () => ({
      userId: TEST_USER_ID, company: "公司", role: "岗位", createdAt: now,
    })) });
    await prisma.preparationCase.createMany({ data: ["stats-case", "stats-other-case"].map((id) => ({
      id, userId: TEST_USER_ID, role: id,
    })) });
    await prisma.trainingPlan.createMany({ data: Array.from({ length: 134 }, (_, index) => ({
      userId: TEST_USER_ID, title: "训练", type: "technical", targetWeakness: "结构",
      weaknessDimension: index < 131 ? "structure" : "depth",
      caseId: index < 131 ? "stats-case" : "stats-other-case",
      status: index < 125 || index >= 131 ? "completed" : index < 127 ? "pending" : "skipped",
      createdAt: now, completedAt: index < 125 || index >= 131 ? now : null,
    })) });

    const expected = {
      drillCount: 201, weeklyCompleted: 366, streakDays: 16, activeDaysCount: 18,
      dbCounts: { historyRecords: 145, analyses: 140, sprintPlans: 56, interviewOutcomes: 55, trainingPlans: 135 },
    };
    await prisma.user.create({ data: { id: "stats-foreign-owner" } });
    const foreignCase = await prisma.preparationCase.create({ data: { userId: "stats-foreign-owner", role: "其他岗位" } });
    await prisma.analysis.create({ data: {
      userId: "stats-foreign-owner", caseId: foreignCase.id, overallScore: 100, createdAt: now,
      summary: "", transcript: "", strengths: "[]", weaknesses: "[]", suggestions: "[]", perQuestion: "[]",
    } });
    const growth = await getGrowthProfile();
    expect(growth).toMatchObject(expected);
    expect(growth).toMatchObject({
      avgScore: 79, highestScore: 90, completedTrainingCount: 128, pendingTrainingCount: 3, skippedTrainingCount: 4,
      taskProgress: { tasksCompleted: 128, tasksTotal: 131, lastActiveAt: now.toISOString() },
      highFrequencyWeaknesses: [{ weakness: "structure", count: 132 }, { weakness: "depth", count: 3 }],
    });
    const { GET } = await import("../../training-center/route");
    const response = await GET(new Request("http://localhost/api/training-center", {
      headers: { cookie: `mianjingbao_session=${encodeURIComponent(sessionToken)}` },
    }));
    expect(response.status).toBe(200);
    const center = (await response.json()).data;
    expect(center).toMatchObject(expected);
    expect(center.analyses).toHaveLength(50);
    expect(center.taskProgress).toMatchObject({ total: 135, pending: 2, doing: 1, completed: 128, skipped: 4 });

    const scoped = await getGrowthProfile("stats-case");
    expect(scoped).toMatchObject({
      completedTrainingCount: 125, pendingTrainingCount: 2, skippedTrainingCount: 4,
      taskProgress: { tasksCompleted: 125, tasksTotal: 127 },
      dbCounts: { trainingPlans: 131 },
    });
    const scopedResponse = await GET(new Request("http://localhost/api/training-center?caseId=stats-case", {
      headers: { cookie: `mianjingbao_session=${encodeURIComponent(sessionToken)}` },
    }));
    expect((await scopedResponse.json()).data.taskProgress).toMatchObject({
      total: 131, completed: 125, pending: 2, doing: 0, skipped: 4, tasksCompleted: 125, tasksTotal: 127,
    });
    for (const invalidScope of ["missing-case", "", foreignCase.id]) {
      const invalid = await getGrowthProfile(invalidScope);
      expect(invalid).toMatchObject({ completedTrainingCount: 0, pendingTrainingCount: 0, dbCounts: { trainingPlans: 0, analyses: 0 } });
    }
  });

  test("岗位筛选的能力趋势和当前值只统计该岗位的有效证据", async () => {
    await prisma.preparationCase.createMany({ data: ["growth-case-a", "growth-case-b"].map((id) => ({
      id, userId: TEST_USER_ID, role: id,
    })) });
    await prisma.evidenceChain.createMany({ data: [
      { caseId: "growth-case-a", score: 90, memoryStatus: "active" },
      { caseId: "growth-case-a", score: 70, memoryStatus: "active" },
      { caseId: "growth-case-a", score: 10, memoryStatus: "excluded" },
      { caseId: "growth-case-b", score: 20, memoryStatus: "active" },
    ].map((item, index) => ({
      ...item, userId: TEST_USER_ID, taskId: TEST_TASK_ID, dimension: "structure",
      createdAt: new Date(Date.UTC(2026, 10, index + 1)),
    })) });
    await prisma.skillProfile.create({ data: {
      userId: TEST_USER_ID, skillKey: "structure", score: 60, evidenceCount: 3, level: "developing",
    } });
    const scoped = await getGrowthProfile("growth-case-a");
    expect(scoped.skillProfileTrend.structure.map((point) => point.score)).toEqual([90, 70]);
    expect(scoped.skillProfileCurrent.structure).toEqual({ score: 80, level: "competent", evidenceCount: 2 });
    for (const invalidScope of ["", "missing-case"]) {
      const invalid = await getGrowthProfile(invalidScope);
      expect(invalid.skillProfileTrend).toEqual({});
      expect(invalid.skillProfileCurrent).toEqual({});
    }
  });

  test("正常评分：合法 JSON → 200，response shape 与迁移前一致，证据链/画像写入，AiCallLog 记录", async () => {
    scenario = "ok";
    fixture = VALID_SCORE_HIGH;
    const { POST } = await loadRoute();
    const res = await POST(postRequest(TEST_TASK_ID));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.error).toBeNull();
    expect(Object.keys(body.data)).toEqual(expect.arrayContaining([
      "taskId", "caseId", "rescored", "score", "scoreSource", "rubricBreakdown",
      "feedback", "evidence", "nextAction", "coachFeedback", "task",
      "followUpTask", "followUpReason",
    ]));
    expect(body.data.attemptId).toEqual(expect.any(String));
    expect(body.data.attemptKind).toBe("initial");
    expect(body.data.taskId).toBe(TEST_TASK_ID);
    expect(body.data.caseId).toBe("");
    expect(body.data.rescored).toBe(false);
    expect(body.data.score).toBe(88);
    expect(body.data.scoreSource).toBe("ai_scored");
    expect(body.data.rubricBreakdown).toEqual({ accuracy: 90, structure: 85, depth: 88, clarity: 86 });
    expect(body.data.feedback).toBe(VALID_SCORE_HIGH.feedback);
    expect(body.data.evidence).toBe(VALID_SCORE_HIGH.evidence);
    expect(body.data.nextAction).toBe(VALID_SCORE_HIGH.nextAction);
    // 桌面 Community 版不区分付费层级，完整教练反馈直接返回
    expect(body.data.coachFeedback).not.toBeNull();
    expect(body.data.coachFeedback?.problems).toBeTruthy();
    expect(body.data.task.status).toBe("completed");
    expect(body.data.task.postScore).toBe(88);
    expect(body.data.task.feedback).toContain("scoreSource:ai_scored");
    expect(body.data.task.feedback).toContain("feedback:");
    // 高分不触发追问任务
    expect(body.data.followUpTask).toBeNull();
    expect(body.data.followUpReason).toBe("score_sufficient_no_follow_up");

    // EvidenceChain 结构化沉淀（迁移后数据链路不回归）
    const evidences = await prisma.evidenceChain.findMany({});
    expect(evidences).toHaveLength(1);
    expect(evidences[0].userId).toBe(TEST_USER_ID);
    expect(evidences[0].taskId).toBe(TEST_TASK_ID);
    expect(evidences[0].dimension).toBe("structure");
    expect(evidences[0].score).toBe(88);
    expect(evidences[0].evidence).toBe("回答覆盖签名机制与防篡改要点");

    // SkillProfile 滚动更新
    const profiles = await prisma.skillProfile.findMany({});
    expect(profiles).toHaveLength(1);
    expect(profiles[0].skillKey).toBe("structure");
    expect(profiles[0].score).toBe(88);
    expect(profiles[0].evidenceCount).toBe(1);

    // AiCallLog：runAI 自动记录 provider/taskType/usage
    const logs = await prisma.aiCallLog.findMany({});
    expect(logs).toHaveLength(1);
    expect(logs[0].success).toBe(true);
    expect(logs[0].providerId).toBe("fake-local");
    expect(logs[0].taskType).toBe("followup");
    expect(logs[0].modelTier).toBe("flash");
    expect(logs[0].totalTokens).toBe(150);
    expect(logs[0].errorCode).toBe("");
  });

  test("畸形 JSON：一次修复成功 → 200，AiCallLog 成功，证据链仍只写一条", async () => {
    scenario = "malformed-once";
    fixture = VALID_SCORE_HIGH;
    const { POST } = await loadRoute();
    const res = await POST(postRequest(TEST_TASK_ID));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.data.score).toBe(88);

    // 修复走同 provider 的 pipeline：第二次请求携带 assistant 历史 + 修复提示
    expect(requestBodies).toHaveLength(2);
    const repairMessages = requestBodies[1].messages as Array<{ role: string; content: string }>;
    expect(repairMessages.map((m) => m.role)).toEqual(["system", "user", "assistant", "user"]);
    expect(repairMessages[3].content).toContain("校验错误");

    const logs = await prisma.aiCallLog.findMany({});
    expect(logs).toHaveLength(1);
    expect(logs[0].success).toBe(true);
    expect(logs[0]).toMatchObject({ errorCode: "", promptTokens: 105, completionTokens: 52, totalTokens: 157 });

    expect(await prisma.evidenceChain.count({})).toBe(1);
  });

  test("非 JSON：修复失败 → 502 AI_OUTPUT_INVALID（errorCode=model_error，保持迁移前 502 语义），不计费不完成任务", async () => {
    scenario = "always-invalid";
    const { POST } = await loadRoute();
    const res = await POST(postRequest(TEST_TASK_ID));
    expect(res.status).toBe(502);
    const body = await res.json();
    expect(body.success).toBe(false);
    expect(body.error).toBe("AI_OUTPUT_INVALID");
    expect(body.errorCode).toBe("model_error");

    // 初始 + 2 轮修复，全部失败后 pipeline 放弃
    expect(requestBodies).toHaveLength(3);

    const logs = await prisma.aiCallLog.findMany({});
    expect(logs).toHaveLength(1);
    expect(logs[0].success).toBe(false);
    expect(logs[0]).toMatchObject({ errorCode: "AI_OUTPUT_INVALID", promptTokens: 15, completionTokens: 6, totalTokens: 21 });
    expect(logs[0].providerId).toBe("fake-local");
    expect(logs[0].taskType).toBe("followup");

    // AI 失败：不扣次数、不完成任务、不写证据
    const consumed = await prisma.eventLog.findMany({ where: { event: "quota_action_consumed" } });
    expect(consumed).toHaveLength(0);
    const task = await prisma.trainingPlan.findUnique({ where: { id: TEST_TASK_ID } });
    expect(task?.status).toBe("doing");
    expect(await prisma.evidenceChain.count({})).toBe(0);
  });

  test("provider 500 → 502 AI_PROVIDER_ERROR，AiCallLog 记录失败", async () => {
    scenario = "fail-500";
    const { POST } = await loadRoute();
    const res = await POST(postRequest(TEST_TASK_ID));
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

  test("低分触发 followup：followUpTask 生成且字段完整（followup 触发链路不回归）", async () => {
    scenario = "ok";
    fixture = VALID_SCORE_LOW;
    const { POST } = await loadRoute();
    const res = await POST(postRequest(TEST_TASK_ID));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.score).toBe(64);
    expect(body.data.followUpTask).not.toBeNull();
    const ft = body.data.followUpTask;
    expect(ft.isFollowUp).toBe(true);
    expect(ft.followUpFromTaskId).toBe(TEST_TASK_ID);
    expect(ft.followUpLowDimension).toBe("structure");
    expect(ft.followUpLowScore).toBe(45);
    expect(ft.taskType).toBe("star_rewrite");
    expect(ft.status).toBe("pending");
    expect(ft.followUpReason).toContain("表达结构");
    expect(body.data.followUpReason).toBe("structure维度45分低于70，生成star_rewrite训练");

    // 追问任务落库且只生成一条
    const followUps = await prisma.trainingPlan.findMany({ where: { userId: TEST_USER_ID, sourceType: "follow_up" } });
    expect(followUps).toHaveLength(1);
    expect(followUps[0].taskType).toBe("star_rewrite");
  });

  test("EvidenceChain 幂等：同 actionId 重复请求只写一条，本地不计费", async () => {
    scenario = "ok";
    fixture = VALID_SCORE_HIGH;
    const { POST } = await loadRoute();
    const res1 = await POST(postRequest(TEST_TASK_ID, "idem-key-1"));
    expect(res1.status).toBe(200);

    // 相同请求返回原始评分结果，不重新调用模型。
    const res2 = await POST(postRequest(TEST_TASK_ID, "idem-key-1"));
    expect(res2.status).toBe(200);
    expect((await res2.json()).data).toEqual((await res1.json()).data);
    expect(requestCount).toBe(1);

    const conflicting = await POST(postRequest(TEST_TASK_ID, "idem-key-1", { userAnswer: "同一个请求编号却提交了不同的答案，不能返回原先的评分。" }));
    expect(conflicting.status).toBe(409);

    expect(await prisma.evidenceChain.count({})).toBe(1);
    const consumed = await prisma.eventLog.findMany({ where: { event: "quota_action_consumed" } });
    expect(consumed).toHaveLength(0);
  });

  test("区分同一答案重评、原题修改和换题作答，并记录证据出处与可比对照", async () => {
    vi.stubEnv("MIANJINGBAO_EDITION", "community");
    const caseId = "case_ai_score_provenance";
    await prisma.preparationCase.create({
      data: { id: caseId, userId: TEST_USER_ID, company: "测试公司", role: "前端工程师" },
    });
    await prisma.trainingPlan.update({ where: { id: TEST_TASK_ID }, data: { caseId } });
    const { POST } = await loadRoute();
    const score = async (key: string, overrides: Record<string, unknown> = {}) => {
      const response = await POST(postRequest(TEST_TASK_ID, key, overrides));
      expect(response.status).toBe(200);
      return (await response.json()).data;
    };

    const questionId = "task-template:technical_explain";
    const originalQuestion = "请解释该任务涉及的核心概念，并说明你的理解与应用场景";
    const originalAnswer = "JWT 由头部、载荷和签名三部分组成，签名使用 HMAC 或 RSA 算法，接收方可用密钥验证完整性，防止内容被篡改。";

    const original = await score("original", { questionId, question: originalQuestion });
    const firstEvidence = await prisma.evidenceChain.findUniqueOrThrow({ where: { id: original.attemptId } });
    expect(firstEvidence).toMatchObject({
      sourceKind: "training_attempt",
      scoreSource: "ai_scored",
      rubricKey: "technical_explain",
      rubricVersion: "v2",
      questionText: originalQuestion,
      answerExcerpt: originalAnswer,
      questionDifficulty: "medium",
      scorerProviderId: "fake-local",
      scorerModel: "fake-model",
      score: 88,
    });
    expect(JSON.parse(firstEvidence.rubricBreakdownJson!)).toEqual(VALID_SCORE_HIGH.rubricBreakdown);

    let growth = await getGrowthProfile();
    expect(growth.trainingObservations).toHaveLength(1);
    expect(growth.trainingObservations[0]).toMatchObject({
      attemptId: original.attemptId,
      attemptKind: "initial",
      taskId: TEST_TASK_ID,
      taskTitle: "解释 JWT 的签名机制",
      caseId,
      dimension: "structure",
      score: 88,
      questionText: originalQuestion,
      answerExcerpt: originalAnswer,
      evidence: VALID_SCORE_HIGH.evidence,
      scoreSource: "ai_scored",
      rubricKey: "technical_explain",
      rubricVersion: "v2",
    });
    expect(growth.evidenceComparisons).toHaveLength(0);
    // 旧任务卡仍由 trainingEvidenceChain 兼容返回，页面按 taskId 去重
    expect(growth.trainingEvidenceChain.map((item) => item.id)).toContain(TEST_TASK_ID);

    fixture = VALID_SCORE_LOW;
    const reevaluated = await score("reevaluate", { rescore: true, questionId, question: "Explain the core concepts involved in this task and your understanding with application scenarios" });
    expect(reevaluated).toMatchObject({ attemptId: original.attemptId, attemptKind: "initial", rescored: true, score: 64 });
    expect(await prisma.evidenceChain.count()).toBe(1);
    expect((await prisma.skillProfile.findFirstOrThrow()).evidenceCount).toBe(1);
    expect((await prisma.trainingPlan.findUniqueOrThrow({ where: { id: TEST_TASK_ID } })).postScore).toBe(64);

    // 同一答案重评不改变首次基线：分数、题目和标准版本都保留首答值
    const rescoredEvidence = await prisma.evidenceChain.findUniqueOrThrow({ where: { id: original.attemptId } });
    expect(rescoredEvidence.score).toBe(88);
    expect(rescoredEvidence.questionText).toBe(originalQuestion);
    expect(rescoredEvidence.rubricVersion).toBe("v2");
    expect(rescoredEvidence.scorerModel).toBe("fake-model");

    growth = await getGrowthProfile();
    expect(growth.trainingObservations).toHaveLength(1);
    expect(growth.evidenceComparisons).toHaveLength(0);

    const revised = await score("revised", { rescore: true, questionId, question: originalQuestion, userAnswer: "验证端应检查算法、签名和有效期，拒绝算法不匹配或篡改的令牌。" });
    expect(revised).toMatchObject({ attemptKind: "revision", rescored: false });
    expect(revised.attemptId).not.toBe(original.attemptId);

    growth = await getGrowthProfile();
    expect(growth.trainingObservations).toHaveLength(2);
    expect(growth.evidenceComparisons).toHaveLength(1);
    expect(growth.evidenceComparisons[0]).toMatchObject({
      dimension: "structure",
      caseId,
      taskId: TEST_TASK_ID,
      questionText: originalQuestion,
      previous: { attemptId: original.attemptId, score: 88 },
      latest: { attemptId: revised.attemptId, score: 64 },
      delta: -24,
    });

    const transfer = await score("transfer", { rescore: true, questionId, question: "为什么服务端应校验 JWT 的算法白名单？" });
    expect(transfer).toMatchObject({ attemptKind: "transfer", rescored: false });
    expect(transfer.attemptId).not.toBe(original.attemptId);
    expect(await prisma.evidenceChain.count()).toBe(3);
    expect((await prisma.skillProfile.findFirstOrThrow()).evidenceCount).toBe(3);

    growth = await getGrowthProfile();
    expect(growth.trainingObservations).toHaveLength(3);
    expect(growth.evidenceComparisons).toHaveLength(1);

    // 显式空岗位 / 未知岗位不回退到全局证据
    const unknownCase = await getGrowthProfile("missing-case");
    expect(unknownCase.trainingObservations).toHaveLength(0);
    expect(unknownCase.evidenceComparisons).toHaveLength(0);
    const emptyCase = await getGrowthProfile("");
    expect(emptyCase.trainingObservations).toHaveLength(0);
    expect(emptyCase.evidenceComparisons).toHaveLength(0);

    // 标准版本不一致时对照消失，历史观察仍可读
    await prisma.evidenceChain.update({
      where: { id: revised.attemptId },
      data: { rubricVersion: "v1" },
    });
    const afterVersionChange = await getGrowthProfile();
    expect(afterVersionChange.evidenceComparisons).toHaveLength(0);
    expect(afterVersionChange.trainingObservations).toHaveLength(3);

    const otherUser = await prisma.user.create({ data: { name: "Another owner" } });
    const foreignCase = await prisma.preparationCase.create({ data: { userId: otherUser.id, company: "另一家公司", role: "工程师" } });
    await prisma.evidenceChain.createMany({
      data: ["", "deleted-case", foreignCase.id].map((staleCaseId) => ({
        userId: TEST_USER_ID, taskId: TEST_TASK_ID, caseId: staleCaseId, sourceKind: "training_attempt", score: 70,
      })),
    });
    for (const invalidScope of ["", "deleted-case", foreignCase.id]) {
      const scoped = await getGrowthProfile(invalidScope);
      expect(scoped.trainingObservations).toEqual([]);
      expect(scoped.evidenceComparisons).toEqual([]);
      expect(scoped.evidenceCases).toEqual([expect.objectContaining({ caseId })]);
    }
  });

  test("并发使用同一请求编号提交不同答案只记录一次作答", async () => {
    vi.stubEnv("MIANJINGBAO_EDITION", "community");
    const { POST } = await loadRoute();
    expect((await POST(postRequest(TEST_TASK_ID, "first"))).status).toBe(200);

    const responses = await Promise.all([
      POST(postRequest(TEST_TASK_ID, "collision", { rescore: true, userAnswer: "验证端要显式检查签名算法白名单，并在验证签名之后处理有效期。" })),
      POST(postRequest(TEST_TASK_ID, "collision", { rescore: true, userAnswer: "签发端应保管私钥并定期轮换，验证端按密钥编号选择匹配的公钥。" })),
    ]);
    expect(responses.map((response) => response.status).sort()).toEqual([200, 409]);
    expect(await prisma.evidenceChain.count()).toBe(2);
    expect((await prisma.skillProfile.findFirstOrThrow()).evidenceCount).toBe(2);
  });

  test("并发跨任务复用请求编号不会把另一项任务误标为完成", async () => {
    vi.stubEnv("MIANJINGBAO_EDITION", "community");
    const { POST } = await loadRoute();
    const other = await prisma.trainingPlan.create({
      data: { userId: TEST_USER_ID, title: "JWT 轮换", type: "technical", targetWeakness: "技术表达", taskType: "technical_explain" },
    });

    const responses = await Promise.all([
      POST(postRequest(TEST_TASK_ID, "shared-operation")),
      POST(postRequest(other.id, "shared-operation")),
    ]);
    expect(responses.map((response) => response.status).sort()).toEqual([200, 409]);
    expect(await prisma.trainingPlan.count({ where: { id: { in: [TEST_TASK_ID, other.id] }, status: "completed" } })).toBe(1);
    expect(await prisma.evidenceChain.count()).toBe(1);
  });

  test("后续训练信息写入失败时仍能重放已保存的评分", async () => {
    const { POST } = await loadRoute();
    fixture = VALID_SCORE_LOW;
    const update = vi.spyOn(prisma.eventLog, "updateMany").mockRejectedValueOnce(new Error("receipt enrichment interrupted"));
    try {
      const first = await POST(postRequest(TEST_TASK_ID, "retry-committed"));
      expect(first.status).toBe(200);
      const firstData = (await first.json()).data;
      expect(firstData.followUpTask).not.toBeNull();
      expect(update).toHaveBeenCalledOnce();

      const replay = await POST(postRequest(TEST_TASK_ID, "retry-committed"));
      expect(replay.status).toBe(200);
      expect((await replay.json()).data).toMatchObject({ attemptId: firstData.attemptId, score: firstData.score, followUpTask: null });
      expect(await prisma.evidenceChain.count()).toBe(1);
      expect(requestCount).toBe(1);
    } finally {
      update.mockRestore();
    }
  });
});

describe("正式训练评分契约", () => {
  let modelReplies: Array<Response | Error>;
  beforeEach(() => {
    modelReplies = [];
    vi.stubGlobal("fetch", vi.fn(async () => {
      const reply = modelReplies.shift();
      if (reply instanceof Error) throw reply;
      if (reply) return reply;
      const content = typeof fixture === "string" ? fixture : JSON.stringify(fixture);
      return new Response(chatCompletionBody(content, { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 }), {
        headers: { "Content-Type": "application/json" },
      });
    }));
  });
  afterEach(() => vi.unstubAllGlobals());

  test("部分用量保留已知值且费用未知", async () => {
    modelReplies = [
      new Response(chatCompletionBody("invalid", { prompt_tokens: 5, completion_tokens: 2, total_tokens: 9 }), {
        headers: { "Content-Type": "application/json" },
      }),
      new Response(chatCompletionBody(JSON.stringify(VALID_SCORE_HIGH)), {
        headers: { "Content-Type": "application/json" },
      }),
    ];
    const { POST } = await loadRoute();
    expect((await POST(postRequest(TEST_TASK_ID))).status).toBe(200);
    expect(await prisma.aiCallLog.findFirst()).toMatchObject({
      promptTokens: 5, completionTokens: 2, totalTokens: 9, estimatedCostCNY: null,
      usageStatus: "partial", costStatus: "unknown", requestCount: 2,
    });
  });

  test.each([
    { name: "全零", dims: { accuracy: 0, structure: 0, depth: 0, clarity: 0 }, score: 0 },
    { name: "满分", dims: { accuracy: 100, structure: 100, depth: 100, clarity: 100 }, score: 100 },
    { name: "不同维度与半分舍入", dims: { accuracy: 76.5, structure: 80.25, depth: 65, clarity: 70 }, score: 73 },
  ])("$name：维度完整时可省略模型综合分", async ({ dims, score }) => {
    fixture = { ...VALID_SCORE_HIGH, score: undefined, rubricBreakdown: dims };
    const { POST } = await loadRoute();
    const response = await POST(postRequest(TEST_TASK_ID));
    expect(response.status).toBe(200);
    expect((await response.json()).data).toMatchObject({ score, rubricBreakdown: dims, task: { postScore: score } });
    expect(await prisma.evidenceChain.findFirst()).toMatchObject({ score, rubricVersion: "v2", scorerModel: "fake-model" });
    expect(await prisma.skillProfile.findFirst()).toMatchObject({ score, evidenceCount: 1 });
  });

  test.each([
    ["模型总分矛盾", { ...VALID_SCORE_HIGH, score: 10 }],
    ["维度缺失", { ...VALID_SCORE_HIGH, rubricBreakdown: { accuracy: 90 } }],
    ["非数字", { ...VALID_SCORE_HIGH, rubricBreakdown: { ...VALID_SCORE_HIGH.rubricBreakdown, depth: "88" } }],
    ["越界", { ...VALID_SCORE_HIGH, rubricBreakdown: { ...VALID_SCORE_HIGH.rubricBreakdown, depth: 101 } }],
    ["证据缺失", { ...VALID_SCORE_HIGH, evidence: undefined }],
    ["JSON 截断", JSON.stringify(VALID_SCORE_HIGH).slice(0, -1)],
  ] as const)("%s 不写正式记录", async (_name, modelOutput) => {
    fixture = modelOutput;
    const { POST } = await loadRoute();
    const response = await POST(postRequest(TEST_TASK_ID, "invalid-score"));
    expect(response.status).toBe(502);
    expect((await response.json()).error).toBe("AI_OUTPUT_INVALID");
    expect(await prisma.trainingPlan.findUnique({ where: { id: TEST_TASK_ID } })).toMatchObject({ status: "doing", completedAt: null });
    expect(await prisma.evidenceChain.count()).toBe(0);
    expect(await prisma.skillProfile.count()).toBe(0);
    expect(await prisma.eventLog.count({ where: { event: "training_task_completed" } })).toBe(0);
  });

  test("完成事件写入失败时回滚分数、证据和画像，原请求可以安全重试", async () => {
    const { POST } = await loadRoute();
    await prisma.$executeRawUnsafe(
      'CREATE TRIGGER reject_training_completion BEFORE INSERT ON "EventLog" ' +
      "WHEN NEW.event = 'training_task_completed' BEGIN SELECT RAISE(ABORT, 'synthetic write failure'); END",
    );
    try {
      const response = await POST(postRequest(TEST_TASK_ID, "db-write-retry"));
      expect(response.status).toBe(500);
      expect(await prisma.trainingPlan.findUnique({ where: { id: TEST_TASK_ID } })).toMatchObject({ status: "doing", completedAt: null });
      expect(await prisma.evidenceChain.count()).toBe(0);
      expect(await prisma.skillProfile.count()).toBe(0);
    } finally {
      await prisma.$executeRawUnsafe("DROP TRIGGER reject_training_completion");
    }
    const retried = await POST(postRequest(TEST_TASK_ID, "db-write-retry"));
    expect(retried.status).toBe(200);
    const replayed = await POST(postRequest(TEST_TASK_ID, "db-write-retry"));
    expect(replayed.status).toBe(200);
    expect(await prisma.evidenceChain.count()).toBe(1);
    expect(await prisma.skillProfile.findFirst()).toMatchObject({ evidenceCount: 1 });
    expect(await prisma.eventLog.count({ where: { event: "training_task_completed" } })).toBe(1);
  });
});
