
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import { createTempDbUrl } from "@/lib/server/test-helpers";

const fixture = {
  overallScore: 0,
  jdMatchScore: 0,
  dimensions: { logic: 70, expression: 65, professionalism: 75, structure: 68, depth: 72 },
  strengths: ["项目技术选型有明确的 trade-off 权衡", "回答中能引用具体的数据和指标"],
  weaknesses: ["表达缺乏结构化分层", "对业务背景理解较浅"],
  suggestions: ["用 STAR 结构重新组织项目经历", "补充对业务指标的拆解练习"],
  perQuestion: [
    {
      question: "请介绍一下你最有挑战的项目",
      answer: "我负责了订单系统的重构",
      score: 68,
      interviewerIntent: "考察项目深度和复盘能力",
      problemDiagnosis: "回答停留在功能描述，缺少决策过程",
      betterAnswerDirection: "先说结论再说过程，突出技术决策",
      drillSuggestion: "针对项目深挖做一轮模拟练习",
      followUpQuestion: "这个重构的瓶颈是什么？",
      improvementTip: "准备 30 秒的项目一句话总结",
    },
  ],
  summary: "整体表现中规中矩，项目深度是最大短板，需要加强结构化表达和业务理解。",
  actionPlan: {
    focusAreas: ["结构化表达", "项目深挖"],
    weeklyTasks: [{ day: "Day1", task: "STAR 重写项目经历", description: "用 STAR 法则重写两个核心项目经历", estimatedMinutes: 30 }],
    resources: [{ title: "结构化表达课程", type: "video" }],
  },
  drillPlan: [
    { type: "star", title: "STAR 重写训练", targetWeakness: "表达结构", prompt: "用 STAR 描述项目", evaluationCriteria: "四要素完整" },
    { type: "deep_dive", title: "项目深挖训练", targetWeakness: "项目深度", prompt: "深挖技术决策", evaluationCriteria: "有 trade-off" },
    { type: "knowledge", title: "原理补强", targetWeakness: "原理理解", prompt: "解释底层原理", evaluationCriteria: "有原理层面" },
  ],
  mockInterviewTopics: ["项目深挖", "压力追问", "行为面试"],
  roleFitSummary: { fitScore: 75, bestFitRoles: ["后端开发工程师"], gapAnalysis: "技术深度匹配但业务理解不足" },
  nextBestAction: "先用 STAR 法则重写项目经历再约一次模拟面试",
  personalityType: "balanced",
  personalityProfile: {
    type: "balanced",
    name: "均衡型",
    description: "综合素质均衡，无明显短板，需要进一步突出个人特色",
    strengths: ["逻辑清晰", "表达稳定"],
    weaknesses: ["缺乏亮点", "深度不足"],
    bestFitRoles: ["后端开发", "测试开发", "数据分析"],
    trainingAdvice: ["加强项目深度", "练习亮点表达", "补充业务理解"],
    interviewTips: ["先结论后过程", "多引用数据", "准备反问问题"],
    passProbability: 70,
  },
  interviewerCritique: {
    lossPoints: ["项目描述缺乏细节", "回答缺少数据支撑", "技术选型没有说明原因"],
    followUpTriggers: ["技术选型追问", "项目细节深挖", "性能指标追问"],
    suspicions: ["项目参与度存疑", "回答可能背稿"],
    improvements: ["补充量化结果", "说明决策过程", "加入反思复盘"],
    roast: "功底不错但像在背稿",
  },
  interviewerConcernAnalysis: {
    biggestConcern: "回答缺乏具体细节和量化成果",
    concernKey: "vague_answer",
    concernSource: "项目描述停留在功能层面",
    riskyAnswerSnippets: ["回答过于抽象", "缺乏数据支撑"],
    correctionAdvice: "用具体案例和数据替代泛泛描述",
    nextTrainingTask: "练习用 STAR 结构描述项目经历",
  },
  roleExpressionAdvice: {
    roleKey: "backend",
    expressionTips: ["用具体案例替代抽象描述", "量化你的成果和贡献", "准备核心故事"],
    starAdvice: "每个项目经历用 STAR 结构组织",
  },
  aiUsageExpressionAdvice: {
    hasAiCapabilitySignal: false,
    aiUsageTips: ["准备 1-2 个 AI 提效案例", "说明如何验证 AI 输出可靠性"],
    aiTrainingRecommended: true,
  },
  trendForecast: {
    shortTerm30d: "重点强化表达生动性，每天练习一个技术故事化表达",
    midTerm90d: "系统提升开放性问题应对能力，建立个人回答素材库",
    longTerm365d: "全面发展综合面试能力，从技术深度到沟通表达全面突破",
    riskAlerts: ["长期忽视表达训练可能导致面试通过率停滞", "过度依赖逻辑可能限制职业发展空间"],
  },
  topLossReasons: ["回答缺乏具体案例和细节", "表达方式偏干涩缺乏感染力", "对业务理解深度不足"],
  trainingPlan: {
    title: "面试能力提升计划",
    tasks: [{ day: "Day1", task: "技术故事化表达训练", description: "用 STAR 法则将一个技术项目转化为生动故事", estimatedMinutes: 30 }],
    preTestScore: 50,
    targetScore: 75,
  },
  shareCardCopy: "我的面试人格是均衡型，综合评分 72 分，通过概率 70%。来面经宝测测你的面试人格！",
  companyQuestionPattern: {
    patternType: "behavioral_star",
    sourceCredibility: "unverified",
    trainingQuestions: ["描述一个你解决复杂问题的经历", "说明你如何处理项目中的冲突", "举例说明你的学习能力"],
  },
};

const databaseTables = [
  "analysis", "historyRecord", "trainingPlan", "evidenceChain", "skillProfile",
  "resume", "jobDescription", "preparationCase",
] as const;
const usage = { prompt_tokens: 7, completion_tokens: 3, total_tokens: 11 };
const transportCases = ["analysis JSON", "analysis SSE", "match SSE"] as const;
type Route = typeof transportCases[number];
type Reply = { reason: string | null; body?: object | string; omitDone?: boolean; omitSentinel?: boolean; missingUsage?: boolean };
let prisma: PrismaClient;
let analyze: typeof import("./route").POST;
let match: typeof import("../match-analysis/route").POST;
let nextIp = 0;

beforeAll(async () => {
  vi.stubEnv("DATABASE_URL", createTempDbUrl("output-integrity"));
  vi.stubEnv("MIANJINGBAO_DESKTOP_MODE", "1");
  vi.stubEnv("MIANJINGBAO_DESKTOP_TOKEN", "output-integrity-test-token");
  ({ prisma } = await import("@/lib/prisma"));
  ({ POST: analyze } = await import("./route"));
  ({ POST: match } = await import("../match-analysis/route"));
  await prisma.user.upsert({ where: { id: "local_owner" }, update: {}, create: { id: "local_owner" } });
  const config = {
    "system.localUser": "local_owner",
    "ai.providers": [{ id: "fake-local", name: "Fixture", type: "openai-compatible", networkScope: "local", baseURL: "http://127.0.0.1:49408/v1", model: "fixture-model" }],
    "ai.policy": { mode: "local_only", activeProviderId: "fake-local", fallback: [] },
  };
  for (const [key, value] of Object.entries(config)) {
    await prisma.appConfig.upsert({
      where: { key },
      create: { key, category: "test", value: JSON.stringify(value) },
      update: { value: JSON.stringify(value) },
    });
  }
}, 45_000);

beforeEach(() => {
  // The fake is reset per test, through the existing transport rather than a mocked runtime.
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Unexpected fixture provider request"); }));
});

afterEach(() => vi.unstubAllGlobals());
afterAll(async () => {
  await prisma?.$disconnect();
  vi.unstubAllEnvs();
});

function frame(value: unknown): string {
  return "data: " + JSON.stringify(value) + "\n\n";
}

function provider(replies: Reply[]) {
  const fake = vi.fn(async (input: string | Request, init?: RequestInit) => {
    expect(new URL(input instanceof Request ? input.url : input).origin).toBe("http://127.0.0.1:49408");
    const request = JSON.parse(String(init?.body)) as { stream?: boolean };
    const reply = replies.shift();
    if (!reply) throw new Error("Unexpected fixture provider request");
    const candidate = reply.body ?? fixture;
    const content = typeof candidate === "string" ? candidate : JSON.stringify(candidate);
    const stats = reply.missingUsage ? {} : { usage };
    if (!request.stream) {
      return Response.json({ choices: [{ index: 0, message: { content }, finish_reason: reply.reason }], ...stats });
    }
    const frames = frame({ choices: [{ index: 0, delta: { content }, finish_reason: null }], ...(reply.omitDone ? stats : {}) })
      + (reply.omitDone ? "" : frame({ choices: [{ index: 0, delta: {}, finish_reason: reply.reason }], ...stats }) + (reply.omitSentinel ? "" : "data: [DONE]\n\n"));
    return new Response(frames, { headers: { "content-type": "text/event-stream" } });
  });
  vi.stubGlobal("fetch", fake);
  return fake;
}

function submit(route: Route, key = crypto.randomUUID(), resumeText = "Synthetic résumé for the output integrity regression.") {
  const isMatch = route === "match SSE";
  const pathname = isMatch ? "/api/match-analysis" : "/api/analyze";
  return (isMatch ? match : analyze)(new Request("http://localhost" + pathname, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-transport": route === "analysis JSON" ? "json" : "sse",
      "x-real-ip": "127.0.8." + (++nextIp),
      "x-idempotency-key": key,
      "x-mianjingbao-desktop-token": "output-integrity-test-token",
    },
    body: JSON.stringify({
      content: "Synthetic interview response for the output integrity regression.",
      resumeText: resumeText + " " + key,
      jdText: "Synthetic position description for validating transactional publication. " + key,
      locale: "en",
    }),
  }));
}

async function readOutcome(response: Response) {
  if (!response.headers.get("content-type")?.includes("text/event-stream")) {
    const body = await response.json();
    return { status: response.status, ...body, events: [], sentinel: false };
  }
  const text = await response.text();
  const frames = text.split("\n").filter(line => line.startsWith("data: "));
  const events = frames.filter(line => line !== "data: [DONE]").map(line => JSON.parse(line.slice(6)));
  return { status: response.status, ...events.at(-1), events, sentinel: frames.at(-1) === "data: [DONE]" };
}

async function snapshot() {
  const rows = await Promise.all([
    prisma.analysis.count(), prisma.historyRecord.count(), prisma.trainingPlan.count(), prisma.evidenceChain.count(),
    prisma.skillProfile.count(), prisma.resume.count(), prisma.jobDescription.count(), prisma.preparationCase.count(),
  ]);
  return Object.fromEntries(databaseTables.map((table, index) => [table, rows[index]]));
}

function evidence(route: Route, reason: string | null, before: Record<string, number>, after: Record<string, number>, outcome: Awaited<ReturnType<typeof readOutcome>>) {
  console.info("[output-integrity]", JSON.stringify({
    route, reason, http: outcome.status, event: outcome.type ?? null, error: outcome.errorCode ?? outcome.code ?? null,
    done: outcome.events.some((event: { type: string }) => event.type === "done"), sentinel: outcome.sentinel,
    delta: Object.fromEntries(databaseTables.map(table => [table, after[table] - before[table]])),
  }));
}

const truncationCases = transportCases.flatMap(route => ["length", "max_tokens"].map(reason => [route, reason] as const));
test.each(truncationCases)("%s rejects schema-valid output marked %s", async (route, reason) => {
  const fake = provider([{ reason }]);
  const before = await snapshot();
  const previousLogs = await prisma.aiCallLog.count();
  const outcome = await readOutcome(await submit(route));
  const after = await snapshot();
  evidence(route, reason, before, after, outcome);
  expect(after).toEqual(before);
  expect(outcome.status).toBe(route === "analysis JSON" ? 422 : 200);
  expect(outcome.errorCode ?? outcome.code).toBe("AI_OUTPUT_TRUNCATED");
  expect(outcome.events.every((event: { type: string }) => event.type !== "done")).toBe(true);
  if (route !== "analysis JSON") expect(outcome).toMatchObject({ type: "error", sentinel: true });
  expect(fake).toHaveBeenCalledTimes(1);
  expect(await prisma.aiCallLog.count()).toBe(previousLogs + 1);
  const log = await prisma.aiCallLog.findFirstOrThrow({ orderBy: [{ createdAt: "desc" }, { id: "desc" }] });
  expect(log).toMatchObject({ success: false, errorCode: "AI_OUTPUT_TRUNCATED", totalTokens: 11, requestCount: 1, usageStatus: "complete", estimatedCostCNY: null });
});

test.each(transportCases)("%s rejects missing finish reason and keeps unavailable usage null", async route => {
  provider([{ reason: null, missingUsage: true }]);
  const before = await snapshot();
  const outcome = await readOutcome(await submit(route));
  const after = await snapshot();
  evidence(route, null, before, after, outcome);
  expect(after).toEqual(before);
  expect(outcome.errorCode ?? outcome.code).toBe("AI_OUTPUT_INCOMPLETE");
  const log = await prisma.aiCallLog.findFirstOrThrow({ orderBy: [{ createdAt: "desc" }, { id: "desc" }] });
  expect(log).toMatchObject({ errorCode: "AI_OUTPUT_INCOMPLETE", totalTokens: null, usageStatus: "unavailable", estimatedCostCNY: null });
});

test.each(["analysis SSE", "match SSE"] as const)("%s interrupted stream never emits a success event", async route => {
  provider([{ reason: null, omitDone: true }]);
  const before = await snapshot();
  const outcome = await readOutcome(await submit(route));
  const after = await snapshot();
  evidence(route, "EOF before finish", before, after, outcome);
  expect(outcome).toMatchObject({ type: "error", code: "AI_STREAM_INTERRUPTED", sentinel: true });
  expect(outcome.events.some((event: { type: string }) => event.type === "done")).toBe(false);
  expect(after).toEqual(before);
  expect(await prisma.aiCallLog.findFirstOrThrow({ orderBy: [{ createdAt: "desc" }, { id: "desc" }] })).toMatchObject({
    success: false, totalTokens: 11,
  });
});

test.each(transportCases)("%s rejects a truncated schema-repair completion", async route => {
  const incomplete = { ...fixture, overallScore: undefined };
  provider([{ reason: "stop", body: incomplete }, { reason: "length" }]);
  const before = await snapshot();
  const outcome = await readOutcome(await submit(route));
  const after = await snapshot();
  evidence(route, "stop → length", before, after, outcome);
  expect(after).toEqual(before);
  expect(outcome.errorCode ?? outcome.code).toBe("AI_OUTPUT_TRUNCATED");
  const repair = await prisma.aiCallLog.findFirstOrThrow({ orderBy: [{ createdAt: "desc" }, { id: "desc" }] });
  expect(repair).toMatchObject({ userId: "local_owner", success: false, totalTokens: 11, requestCount: 1 });
  expect(repair.requestId).not.toBe("");
  const attempts = await prisma.aiCallLog.findMany({ where: { requestId: repair.requestId } });
  expect(attempts).toHaveLength(2);
  expect(attempts.reduce((sum, log) => sum + (log.totalTokens ?? 0), 0)).toBe(22);
});

test.each(transportCases)("%s saves valid zero normally and replays one published record", async route => {
  const fake = provider([{ reason: "stop" }]);
  const before = await snapshot();
  const key = crypto.randomUUID();
  const first = await readOutcome(await submit(route, key));
  const replay = await readOutcome(await submit(route, key));
  const after = await snapshot();
  evidence(route, "stop", before, after, first);
  expect(first.status).toBe(200);
  const result = first.data ?? first;
  expect(result.result.overallScore).toBe(0);
  expect((replay.data ?? replay).dbId).toBe(result.dbId);
  expect(after.analysis).toBe(before.analysis + 1);
  expect(after.historyRecord).toBe(before.historyRecord + 1);
  expect((await prisma.historyRecord.findFirstOrThrow({ where: { analysisId: result.dbId } })).score).toBe(0);
  expect(fake).toHaveBeenCalledTimes(1);
});

test.each(transportCases)("%s can repair a complete response with a missing field", async route => {
  const fake = provider([{ reason: "stop", body: { ...fixture, overallScore: undefined } }, { reason: "stop" }]);
  const result = await readOutcome(await submit(route));
  expect(result.status).toBe(200);
  expect((result.data ?? result)).toMatchObject({ repaired: true, result: { overallScore: 0 } });
  expect(fake).toHaveBeenCalledTimes(2);
});

test("JSON to SSE replays an already committed result without a second provider call", async () => {
  const fake = provider([{ reason: "stop" }]);
  const before = await snapshot();
  const key = crypto.randomUUID();
  const first = await readOutcome(await submit("analysis JSON", key));
  const replay = await readOutcome(await submit("analysis SSE", key));
  expect(replay).toMatchObject({ type: "done", dbId: first.data.dbId, result: { overallScore: 0 } });
  expect((await snapshot()).analysis).toBe(before.analysis + 1);
  expect(fake).toHaveBeenCalledTimes(1);
});


test.each(["analysis SSE", "match SSE"] as const)("%s accepts known stop followed by orderly EOF", async route => {
  provider([{ reason: "stop", omitSentinel: true }]);
  expect(await readOutcome(await submit(route))).toMatchObject({ type: "done", sentinel: true });
});

test.each(transportCases)("%s rolls back related data and allows retry after history write failure", async route => {
  provider([{ reason: "stop" }, { reason: "stop" }]);
  const before = await snapshot();
  const key = crypto.randomUUID();
  await prisma.$executeRawUnsafe(
    "CREATE TRIGGER output_integrity_rollback BEFORE INSERT ON HistoryRecord BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END",
  );
  try {
    const failed = await readOutcome(await submit(route, key));
    expect(failed.error).toBe("analysis_save_failed");
    expect(await snapshot()).toEqual(before);
  } finally {
    await prisma.$executeRawUnsafe("DROP TRIGGER output_integrity_rollback");
  }
  const retry = await readOutcome(await submit(route, key));
  expect((retry.data ?? retry).result.overallScore).toBe(0);
  expect((await snapshot()).analysis).toBe(before.analysis + 1);
});


test("Rubric v2 still derives the persisted score and evidence from the supplied dimensions", async () => {
  const { POST: score } = await import("../training-tasks/ai-score/route");
  for (const [dimension, expected] of [[0, 0], [88.5, 89]]) {
    const task = await prisma.trainingPlan.create({
      data: {
        title: "Synthetic output integrity training",
        type: "technical",
        status: "doing",
        taskType: "technical_explain",
        targetWeakness: "Technical explanation",
        weaknessDimension: "structure",
        description: "Explain a programming concept.",
        userId: "local_owner",
      },
    });
    const fake = provider([{
      reason: "stop",
      body: {
        feedback: "The explanation should include a concrete example.",
        evidence: "The synthetic answer discussed sequential traversal.",
        nextAction: "Explain the tradeoff of indexed access.",
        rubricBreakdown: { accuracy: dimension, structure: dimension, depth: dimension, clarity: dimension },
        coachProblems: "The example can be more precise.",
        coachWhy: "It will make the tradeoff easier to understand.",
        coachHowToFix: "Describe the smallest case first.",
        coachStructure: "Introduce the idea, then give an example.",
        coachNext: "Use a comparison with alternate approaches.",
      },
    }]);
    const response = await score(new Request("http://localhost/api/training-tasks/ai-score", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-mianjingbao-desktop-token": "output-integrity-test-token",
        "x-idempotency-key": crypto.randomUUID(),
      },
      body: JSON.stringify({
        taskId: task.id,
        question: "How does array indexing work?",
        userAnswer: "A sequential answer about offsets and array elements, made for this test.",
      }),
    }));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ data: { score: expected } });
    expect(await prisma.evidenceChain.findFirstOrThrow({ where: { taskId: task.id } }))
      .toMatchObject({ score: expected, rubricVersion: "v2" });
    expect(fake).toHaveBeenCalledTimes(1);
  }
});

