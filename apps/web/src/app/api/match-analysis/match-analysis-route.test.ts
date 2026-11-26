import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import { createTempDbUrl, listenOnLoopback } from "@/lib/server/test-helpers";

/** 通过 web AnalysisResultSchemaStrict 校验的完整分析结果（match 也复用该 schema）。 */
const VALID_ANALYSIS = {
  overallScore: 72,
  jdMatchScore: 68,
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

/** 岗位匹配的提示词不要求通用分析扩展字段和逐题附加说明。 */
const LOOSE_VALID_ANALYSIS = {
  ...VALID_ANALYSIS,
  overallScore: 60,
  interviewerConcernAnalysis: undefined,
  roleExpressionAdvice: undefined,
  aiUsageExpressionAdvice: undefined,
  companyQuestionPattern: undefined,
  perQuestion: VALID_ANALYSIS.perQuestion.map((question) => ({
    ...question,
    followUpQuestion: undefined,
    improvementTip: undefined,
  })),
};

type Scenario = "stream-ok" | "stream-loose-valid" | "stream-malformed";

let prisma: PrismaClient;
let tempDbUrl: string;
let server: http.Server;
let port: number;
let scenario: Scenario = "stream-ok";
let responseContent: string | undefined;
let requestBodies: Array<Record<string, unknown>> = [];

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

function sseFrame(payload: unknown): string {
  return `data: ${JSON.stringify(payload)}\n\n`;
}

beforeAll(async () => {
  tempDbUrl = createTempDbUrl("match-route");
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
      const parsed = JSON.parse(body || "{}");
      requestBodies.push(parsed);
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      const content = responseContent ?? (
        scenario === "stream-ok"
          ? JSON.stringify(VALID_ANALYSIS)
          : scenario === "stream-loose-valid"
            ? JSON.stringify(LOOSE_VALID_ANALYSIS)
            : "这不是JSON");
      const mid = Math.floor(content.length / 2);
      const firstHalf = content.slice(0, mid);
      const secondHalf = content.slice(mid);
      if (firstHalf) {
        res.write(sseFrame({ choices: [{ index: 0, delta: { content: firstHalf }, finish_reason: null }] }));
      }
      res.write(
        sseFrame({
          choices: [{ index: 0, delta: { content: secondHalf }, finish_reason: "stop" }],
          usage: { prompt_tokens: 12, completion_tokens: 34, total_tokens: 46 },
        })
      );
      res.write("data: [DONE]\n\n");
      res.end();
    });
  });
  await listenOnLoopback(server);
  port = (server.address() as AddressInfo).port;
  await configureProvider(`http://127.0.0.1:${port}/v1`);
});

beforeEach(async () => {
  scenario = "stream-ok";
  responseContent = undefined;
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

function postRequest(overrides: Record<string, unknown> = {}, cookie?: string): Request {
  return new Request("http://localhost/api/match-analysis", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-forwarded-for": `198.51.100.${Math.floor(Math.random() * 200) + 1}`,
      ...(cookie ? { cookie } : {}),
    },
    body: JSON.stringify({
      resumeText: "负责订单系统重构，使用 Node.js、Redis、PostgreSQL，解决缓存穿透与接口性能问题，主导了技术方案设计。",
      jdText: "招聘高级后端工程师：要求精通 Node.js，熟悉 Redis、PostgreSQL，有高并发系统设计与性能优化经验，具备良好的沟通能力。",
      jobType: "general",
      ...overrides,
    }),
  });
}

async function collectSse(res: Response): Promise<string[]> {
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  const frames: string[] = [];
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let idx: number;
    while ((idx = buf.indexOf("\n\n")) >= 0) {
      const frame = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      const line = frame.split("\n").find((l) => l.startsWith("data:"));
      if (line) frames.push(line.slice(5).trim());
    }
  }
  return frames;
}

function parseEvents(frames: string[]): unknown[] {
  return frames.map((frame) => (frame === "[DONE]" ? frame : JSON.parse(frame)));
}

describe("POST /api/match-analysis (migrated to ai-runtime)", () => {
  test("SSE preserves explicit overall and JD zeros in analysis and history", async () => {
    responseContent = JSON.stringify({ ...VALID_ANALYSIS, overallScore: 0, jdMatchScore: 0 });
    const { POST } = await loadRoute();
    const events = parseEvents(await collectSse(await POST(postRequest())));
    const done = events.find((event) => (event as { type?: string }).type === "done") as { dbId: string };
    expect(done).toMatchObject({ dbId: expect.any(String), result: { overallScore: 0, jdMatchScore: 0 } });
    expect(await prisma.analysis.findUnique({ where: { id: done.dbId } })).toMatchObject({ overallScore: 0, jdMatchScore: 0 });
    expect(await prisma.historyRecord.findFirst({ where: { analysisId: done.dbId } })).toMatchObject({ score: 0 });
  });

  test.each(["overallScore", "jdMatchScore", "dimensions", "truncated"])("SSE rejects incomplete %s without saving derived data", async (field) => {
    responseContent = field === "truncated"
      ? JSON.stringify(VALID_ANALYSIS).slice(0, -1)
      : JSON.stringify({ ...VALID_ANALYSIS, [field]: undefined });
    const { POST } = await loadRoute();
    const counts = () => Promise.all([
      prisma.analysis.count(), prisma.historyRecord.count(), prisma.trainingPlan.count(),
      prisma.preparationCase.count(), prisma.evidenceChain.count(),
    ]);
    const before = await counts();
    const events = parseEvents(await collectSse(await POST(postRequest())));
    expect(events).toContainEqual(expect.objectContaining({ type: "error" }));
    expect(events).not.toContainEqual(expect.objectContaining({ type: "done" }));
    expect(await counts()).toEqual(before);
  });

  test("SSE success: delta -> done -> [DONE] with pre-migration done fields", async () => {
    scenario = "stream-ok";
    const { POST } = await loadRoute();
    const res = await POST(postRequest());
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");

    const events = parseEvents(await collectSse(res));
    expect(events.map((e) => (typeof e === "string" ? e : (e as { type: string }).type))).toEqual(["delta", "delta", "done", "[DONE]"]);

    const done = events[2] as Record<string, unknown>;
    expect(Object.keys(done)).toEqual(["type", "result", "remaining", "dbId", "caseId", "saveStatus", "trainingTasksCreated", "providerMeta"]);
    expect(done.type).toBe("done");
    expect(done.result).toEqual(VALID_ANALYSIS);
    expect(done.remaining).toBe(4);
    expect(typeof done.dbId).toBe("string");
    expect(typeof done.caseId).toBe("string");
    expect(done.saveStatus).toBe("saved");
    expect(done.trainingTasksCreated).toBeGreaterThanOrEqual(0);
    expect(done.providerMeta).toEqual({ providerId: "fake-local", model: "fake-model", isFallback: false, routeReason: "flash_for_match_analysis" });
    expect(events[3]).toBe("[DONE]");

    const logs = await prisma.aiCallLog.findMany({});
    expect(logs).toHaveLength(1);
    expect(logs[0].success).toBe(true);
    expect(logs[0].endpoint).toBe("match_analysis");

    expect(requestBodies).toHaveLength(1);
    expect(requestBodies[0].stream).toBe(true);
    expect("thinking" in requestBodies[0]).toBe(false);
  });

  test("accepts complete scored output following the match prompt without general analysis extras", async () => {
    scenario = "stream-loose-valid";
    const { POST } = await loadRoute();
    const res = await POST(postRequest());
    const events = parseEvents(await collectSse(res));
    expect(events.map((e) => (typeof e === "string" ? e : (e as { type: string }).type))).toEqual(["delta", "delta", "done", "[DONE]"]);
    const done = events[2] as Record<string, unknown>;
    expect(done.type).toBe("done");
    expect(done.result).toEqual(JSON.parse(JSON.stringify(LOOSE_VALID_ANALYSIS)));
    expect(done.saveStatus).toBe("saved");
  });

  test("malformed non-JSON output: error(parse_failed) -> [DONE]", async () => {
    scenario = "stream-malformed";
    const { POST } = await loadRoute();
    const res = await POST(postRequest());
    const events = parseEvents(await collectSse(res));
    expect(events.map((e) => (typeof e === "string" ? e : (e as { type: string }).type))).toEqual(["delta", "delta", "error", "[DONE]"]);
    const errorEvent = events[2] as Record<string, unknown>;
    expect(errorEvent).toEqual({ type: "error", error: "parse_failed", remaining: 4 });
  });

  test("keeps interleaved applications separate when the draft carries stale saved IDs", async () => {
    const { POST } = await loadRoute();
    vi.stubEnv("AUTH_SECRET", "match-analysis-test-session-secret-0123456789");
    const { createSessionToken } = await import("@/lib/server/auth-service");
    const user = await prisma.user.create({ data: { name: "Case owner" } });
    const cookie = `mianjingbao_session=${await createSessionToken(user.id)}`;
    const oldResume = await prisma.resume.create({ data: { userId: user.id, title: "Old", content: "负责网站后台维护和前端页面更新，参与跨团队需求交付和线上问题排查。" } });
    const oldJd = await prisma.jobDescription.create({ data: { userId: user.id, company: "甲公司", position: "前端工程师", content: "负责网站前端交互、页面性能优化以及跨团队需求交付，要求熟悉 TypeScript。" } });
    const newResumeText = "主导支付平台重构，负责后端接口设计、数据库迁移和线上监控，保障交易系统稳定上线。";
    const newJdText = "招聘后端工程师，负责支付系统服务设计和稳定性治理，要求有高并发与数据库优化经验。";

    const run = async (body: Record<string, unknown>) => {
      const response = await POST(postRequest(body, cookie));
      expect(response.status).toBe(200);
      const frames = parseEvents(await collectSse(response)) as Array<{ type?: string; caseId?: string; dbId?: string }>;
      const done = frames.find((frame) => frame.type === "done");
      expect(done?.caseId).toBeTruthy();
      return done!;
    };

    const a = await run({ resumeId: oldResume.id, jdId: oldJd.id, resumeText: undefined, jdText: undefined });
    const updatedDraft = { resumeId: oldResume.id, jdId: oldJd.id, resumeText: newResumeText, jdText: newJdText, companyName: "乙公司", role: "后端工程师" };
    const b = await run(updatedDraft);
    const repeated = await run(updatedDraft);
    expect(b.caseId).not.toBe(a.caseId);
    expect(repeated.caseId).toBe(b.caseId);
    expect(requestBodies[1].messages).toEqual(expect.arrayContaining([expect.objectContaining({ role: "user", content: expect.stringContaining(newResumeText) })]));

    const stored = await prisma.analysis.findUniqueOrThrow({ where: { id: b.dbId }, include: { resume: true, jd: true } });
    expect(stored).toMatchObject({
      caseId: b.caseId,
      resume: { content: newResumeText },
      jd: { company: "乙公司", position: "后端工程师", content: newJdText },
    });
    expect(await prisma.resume.count({ where: { userId: user.id } })).toBe(2);
    expect(await prisma.jobDescription.count({ where: { userId: user.id } })).toBe(2);
  });
});

describe("match analysis database gate", () => {
  afterEach(() => vi.unstubAllGlobals());

  function respondWith(output: string) {
    vi.stubGlobal("fetch", vi.fn(async (_: unknown, init?: RequestInit) => {
      if (JSON.parse(String(init?.body ?? "{}")).stream === true) {
        const events = sseFrame({ choices: [{ delta: { content: output }, finish_reason: "stop" }] });
        return new Response(events + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
      }
      return Response.json({ choices: [{ message: { content: output }, finish_reason: "stop" }] });
    }));
  }

  async function counts() {
    return Promise.all([
      prisma.analysis.count(), prisma.historyRecord.count(), prisma.trainingPlan.count(),
      prisma.preparationCase.count(), prisma.resume.count(), prisma.jobDescription.count(),
    ]);
  }

  test("history failure rolls back the match and its inputs, retry persists explicit zero scores", async () => {
    const { POST } = await loadRoute();
    respondWith(JSON.stringify({ ...VALID_ANALYSIS, overallScore: 0, jdMatchScore: 0 }));
    const before = await counts();
    await prisma.$executeRawUnsafe(
      'CREATE TRIGGER gate003_fail_match BEFORE INSERT ON "HistoryRecord" ' +
      "WHEN NEW.type='match_analysis' BEGIN SELECT RAISE(ABORT, 'synthetic write failure'); END",
    );
    try {
      const events = parseEvents(await collectSse(await POST(postRequest())));
      expect(events).toContainEqual(expect.objectContaining({ type: "error", error: "analysis_save_failed" }));
      expect(events).not.toContainEqual(expect.objectContaining({ type: "done" }));
      expect(await counts()).toEqual(before);
    } finally {
      await prisma.$executeRawUnsafe("DROP TRIGGER gate003_fail_match");
    }

    const events = parseEvents(await collectSse(await POST(postRequest())));
    const saved = events.find((event) => (event as { type?: string }).type === "done") as { dbId: string };
    expect(saved).toMatchObject({ dbId: expect.any(String), saveStatus: "saved" });
    expect(await prisma.analysis.findUnique({ where: { id: saved.dbId } })).toMatchObject({ overallScore: 0, jdMatchScore: 0 });
    expect(await prisma.historyRecord.findFirst({ where: { analysisId: saved.dbId } })).toMatchObject({ score: 0 });
  });

  test.each(["missing total", "truncated"])("%s cannot create a match or its input records", async (defect) => {
    const { POST } = await loadRoute();
    const before = await counts();
    respondWith(defect === "truncated"
      ? JSON.stringify(VALID_ANALYSIS).slice(0, -1)
      : JSON.stringify({ ...VALID_ANALYSIS, overallScore: undefined }));
    const events = parseEvents(await collectSse(await POST(postRequest())));
    expect(events).toContainEqual(expect.objectContaining({ type: "error" }));
    expect(events).not.toContainEqual(expect.objectContaining({ type: "done" }));
    expect(await counts()).toEqual(before);
  });

  test("a saved request ID replays without new model or history writes", async () => {
    const { POST } = await loadRoute();
    vi.stubEnv("AUTH_SECRET", "f".repeat(64));
    const { createSessionToken } = await import("@/lib/server/auth-service");
    const user = await prisma.user.create({ data: { name: "isolated match owner" } });
    const cookie = "mianjingbao_session=" + encodeURIComponent(await createSessionToken(user.id));
    respondWith(JSON.stringify(VALID_ANALYSIS));
    const request = () => {
      const req = postRequest({}, cookie);
      req.headers.set("x-idempotency-key", "gate003-match-replay");
      return req;
    };
    const initial = parseEvents(await collectSse(await POST(request())));
    const done = initial.find((event) => (event as { type?: string }).type === "done");
    expect(done).toMatchObject({ dbId: expect.any(String), saveStatus: "saved" });
    const snapshot = await counts();
    const replay = parseEvents(await collectSse(await POST(request())));
    expect(replay).toContainEqual(done);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(await counts()).toEqual(snapshot);
  });
});
