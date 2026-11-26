import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import { createTempDbUrl, listenOnLoopback } from "@/lib/server/test-helpers";

/** 通过 web AnalysisResultSchemaStrict 校验的完整分析结果（strict-valid fixture）。 */
const VALID_ANALYSIS = {
  overallScore: 72,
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

type Scenario =
  | "stream-ok"
  | "stream-invalid"
  | "stream-hang-after-delta"
  | "nonstream-ok"
  | "nonstream-invalid"
  | "fail-500"
  | "hang";

let prisma: PrismaClient;
let tempDbUrl: string;
let server: http.Server;
let port: number;
let scenario: Scenario = "stream-ok";
let responseContent: string | undefined;
let repairScenario: "ok" | "invalid" = "ok";
let requestCount = 0;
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

function streamResponse(res: http.ServerResponse, content: string, usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number }) {
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  const mid = Math.floor(content.length / 2);
  const firstHalf = content.slice(0, mid);
  const secondHalf = content.slice(mid);
  if (firstHalf) {
    res.write(sseFrame({ choices: [{ index: 0, delta: { content: firstHalf }, finish_reason: null }] }));
  }
  res.write(sseFrame({ choices: [{ index: 0, delta: { content: secondHalf }, finish_reason: "stop" }], ...(usage ? { usage } : {}) }));
  res.write("data: [DONE]\n\n");
  res.end();
}

beforeAll(async () => {
  tempDbUrl = createTempDbUrl("analyze-route");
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
      const parsed = JSON.parse(body || "{}");
      requestBodies.push(parsed);

      if (scenario === "hang") return;

      const isRepair = requestCount > 1;
      if (isRepair) {
        if (repairScenario === "ok") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              choices: [{ index: 0, message: { role: "assistant", content: JSON.stringify(VALID_ANALYSIS) }, finish_reason: "stop" }],
              usage: { prompt_tokens: 8, completion_tokens: 16, total_tokens: 24 },
            })
          );
        } else {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              choices: [{ index: 0, message: { role: "assistant", content: JSON.stringify({ foo: "bar" }) }, finish_reason: "stop" }],
              usage: { prompt_tokens: 8, completion_tokens: 4, total_tokens: 12 },
            })
          );
        }
        return;
      }

      if (scenario === "stream-ok") {
        streamResponse(res, responseContent ?? JSON.stringify(VALID_ANALYSIS), { prompt_tokens: 12, completion_tokens: 34, total_tokens: 46 });
        return;
      }
      if (scenario === "stream-invalid") {
        streamResponse(res, JSON.stringify({ foo: "bar" }), { prompt_tokens: 12, completion_tokens: 34, total_tokens: 46 });
        return;
      }
      if (scenario === "stream-hang-after-delta") {
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.write(sseFrame({ choices: [{ index: 0, delta: { content: '{"fo' }, finish_reason: null }] }));
        req.on("close", () => {});
        return;
      }
      if (scenario === "nonstream-ok") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            choices: [{ index: 0, message: { role: "assistant", content: responseContent ?? JSON.stringify(VALID_ANALYSIS) }, finish_reason: "stop" }],
            usage: { prompt_tokens: 12, completion_tokens: 34, total_tokens: 46 },
          })
        );
        return;
      }
      if (scenario === "nonstream-invalid") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            choices: [{ index: 0, message: { role: "assistant", content: JSON.stringify({ foo: "bar" }) }, finish_reason: "stop" }],
            usage: { prompt_tokens: 12, completion_tokens: 5, total_tokens: 17 },
          })
        );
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
  scenario = "stream-ok";
  responseContent = undefined;
  repairScenario = "ok";
  requestCount = 0;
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

function postRequest(options: { signal?: AbortSignal; acceptJson?: boolean; ip?: string; resumeText?: string; saveToDb?: boolean } = {}): Request {
  return new Request("http://localhost/api/analyze", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-forwarded-for": options.ip ?? `203.0.113.${Math.floor(Math.random() * 200) + 1}`,
      ...(options.acceptJson ? { accept: "application/json" } : {}),
    },
    body: JSON.stringify({ content: "我负责了订单系统重构，使用 Node.js 和 Redis，解决了缓存穿透问题。", jobType: "general", saveToDb: options.saveToDb ?? false, resumeText: options.resumeText }),
    ...(options.signal ? { signal: options.signal } : {}),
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

describe("POST /api/analyze (migrated to ai-runtime)", () => {
  test.each(["json", "sse"] as const)("%s saves an explicit zero in analysis and history", async (transport) => {
    const acceptJson = transport === "json";
    scenario = acceptJson ? "nonstream-ok" : "stream-ok";
    responseContent = JSON.stringify({ ...VALID_ANALYSIS, overallScore: 0, dimensions: { ...VALID_ANALYSIS.dimensions, logic: 0 } });
    const { POST } = await loadRoute();
    const res = await POST(postRequest({ acceptJson, saveToDb: true }));
    const done = acceptJson
      ? (await res.json()).data
      : parseEvents(await collectSse(res)).find((event) => (event as { type?: string }).type === "done");
    expect(done).toMatchObject({ dbId: expect.any(String), saveStatus: "saved" });
    expect(await prisma.analysis.findUnique({ where: { id: done.dbId } })).toMatchObject({ overallScore: 0, logic: 0 });
    expect(await prisma.historyRecord.findFirst({ where: { analysisId: done.dbId } })).toMatchObject({ score: 0 });
  });

  test.each([
    ["json", "missing total"],
    ["sse", "missing total"],
    ["json", "truncated"],
    ["sse", "truncated"],
  ])("%s rejects %s without creating analysis, history or training", async (transport, defect) => {
    const acceptJson = transport === "json";
    scenario = acceptJson ? "nonstream-ok" : "stream-ok";
    repairScenario = "invalid";
    responseContent = defect === "truncated"
      ? JSON.stringify(VALID_ANALYSIS).slice(0, -1)
      : JSON.stringify({ ...VALID_ANALYSIS, overallScore: undefined });
    const { POST } = await loadRoute();
    const counts = () => Promise.all([
      prisma.analysis.count(), prisma.historyRecord.count(), prisma.trainingPlan.count(),
      prisma.preparationCase.count(), prisma.evidenceChain.count(),
    ]);
    const before = await counts();
    const res = await POST(postRequest({ acceptJson, saveToDb: true }));
    if (acceptJson) {
      expect(res.status).toBe(422);
    } else {
      const events = parseEvents(await collectSse(res));
      expect(events).toContainEqual(expect.objectContaining({ type: "error" }));
      expect(events).not.toContainEqual(expect.objectContaining({ type: "done" }));
    }
    expect(await counts()).toEqual(before);
  });

  test("SSE success: delta -> done -> [DONE], done fields identical to pre-migration contract", async () => {
    scenario = "stream-ok";
    const { POST } = await loadRoute();
    const res = await POST(postRequest());
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    expect(res.headers.get("x-ratelimit-remaining")).toBe("4");

    const frames = await collectSse(res);
    const events = parseEvents(frames);
    expect(events).toHaveLength(4);
    // delta 事件：与 provider 流 chunk 一一对应（含两段 content）
    expect(events[0]).toEqual({ type: "delta", content: expect.any(String) });
    expect(events[1]).toEqual({ type: "delta", content: expect.any(String) });
    const fullContent = (events[0] as { content: string }).content + (events[1] as { content: string }).content;
    expect(JSON.parse(fullContent)).toEqual(VALID_ANALYSIS);
    // done 事件：字段与迁移前完全一致（saveToDb=false 时 dbId/caseId 不出现）
    const done = events[2] as Record<string, unknown>;
    // JSON 对象键顺序不属于 SSE 契约；严格比较字段集合，字段值逐项精确断言。
    expect(Object.keys(done).sort()).toEqual(["type", "result", "remaining", "saveStatus", "trainingTasksCreated", "providerMeta"].sort());
    expect(done.type).toBe("done");
    expect(done.result).toEqual(VALID_ANALYSIS);
    expect(done.remaining).toBe(4);
    expect(done.saveStatus).toBe("skipped");
    expect(done.trainingTasksCreated).toBe(0);
    expect(done.providerMeta).toEqual({ providerId: "fake-local", model: "fake-model", isFallback: false, routeReason: "flash_for_analysis" });
    expect(events[3]).toBe("[DONE]");

    // runAIStream 自动记账：一条成功 AiCallLog，含 usage
    const logs = await prisma.aiCallLog.findMany({});
    expect(logs).toHaveLength(1);
    expect(logs[0].success).toBe(true);
    expect(logs[0].totalTokens).toBe(46);
    expect(logs[0].endpoint).toBe("analysis");
    expect(logs[0].providerId).toBe("fake-local");

    // 请求不携带 thinking 参数（thinking 注入已消失）
    expect(requestBodies).toHaveLength(1);
    expect(requestBodies[0].stream).toBe(true);
    expect("thinking" in requestBodies[0]).toBe(false);
  });

  test("invalid JSON: validating -> repair success -> done(repaired:true)", async () => {
    scenario = "stream-invalid";
    repairScenario = "ok";
    const { POST } = await loadRoute();
    const res = await POST(postRequest());
    const events = parseEvents(await collectSse(res));
    expect(events.map((e) => (typeof e === "string" ? e : (e as { type: string }).type))).toEqual(["delta", "delta", "validating", "done", "[DONE]"]);

    const validating = events[2] as Record<string, unknown>;
    expect(validating).toEqual({ type: "validating", message: "validating" });

    const done = events[3] as Record<string, unknown>;
    // JSON 对象键顺序不属于 SSE 契约；严格比较字段集合，字段值逐项精确断言。
    expect(Object.keys(done).sort()).toEqual(["type", "result", "remaining", "saveStatus", "trainingTasksCreated", "providerMeta", "repaired"].sort());
    expect(done.repaired).toBe(true);
    expect(done.result).toEqual(VALID_ANALYSIS);

    // 修复走 runAI：第 2 个请求是 repair（非流——不带 stream 参数、带修复 prompt、无 thinking）
    expect(requestBodies).toHaveLength(2);
    expect(requestBodies[1].stream).toBeUndefined();
    expect("thinking" in requestBodies[1]).toBe(false);
    const repairMessages = requestBodies[1].messages as Array<{ role: string; content: string }>;
    expect(repairMessages.map((m) => m.role)).toEqual(["system", "user", "assistant", "user"]);
    expect(repairMessages[3].content).toContain("Please fix these errors");

    const logs = await prisma.aiCallLog.findMany({ orderBy: { createdAt: "asc" } });
    expect(logs).toHaveLength(2);
    expect(logs.every((l) => l.success)).toBe(true);
  });

  test("repair failure: error event 'analysis_normalize_failed' (HTTP/SSE semantics same as before), repair attempt logged as AI_OUTPUT_INVALID", async () => {
    scenario = "stream-invalid";
    repairScenario = "invalid";
    const { POST } = await loadRoute();
    const res = await POST(postRequest());
    const events = parseEvents(await collectSse(res));
    expect(events.map((e) => (typeof e === "string" ? e : (e as { type: string }).type))).toEqual(["delta", "delta", "validating", "error", "[DONE]"]);

    const errorEvent = events[3] as Record<string, unknown>;
    // 与迁移前一致：SSE error 事件字段与错误串保持原样
    expect(errorEvent).toEqual({ type: "error", error: "analysis_normalize_failed", errorCode: "analysis_normalize_failed", code: "AI_PROVIDER_ERROR", remaining: 4 });

    // 新平台语义：修复 attempt 以 AI_OUTPUT_INVALID 记账（pipeline 最终放弃）
    const logs = await prisma.aiCallLog.findMany({ orderBy: { createdAt: "asc" } });
    expect(logs).toHaveLength(2);
    expect(logs[0].success).toBe(true);
    expect(logs[1].success).toBe(false);
    expect(logs[1].errorCode).toBe("AI_OUTPUT_INVALID");
  });

  test("provider unreachable (dead port): setup failure surfaces as JSON 502 with AI_PROVIDER_UNREACHABLE", async () => {
    scenario = "stream-ok";
    await configureProvider("http://127.0.0.1:1/v1");
    const { POST } = await loadRoute();
    const res = await POST(postRequest());
    expect(res.status).toBe(502);
    const body = await res.json();
    expect(body.success).toBe(false);
    expect(body.error).toBe("AI_PROVIDER_UNREACHABLE");
    expect(body.errorCode).toBe("AI_PROVIDER_UNREACHABLE");

    const logs = await prisma.aiCallLog.findMany({});
    expect(logs).toHaveLength(1);
    expect(logs[0].success).toBe(false);
    expect(logs[0].errorCode).toBe("AI_PROVIDER_UNREACHABLE");
  });

  test("timeout via abort while provider hangs: JSON 408 AI_ABORTED", async () => {
    scenario = "hang";
    const { POST } = await loadRoute();
    const controller = new AbortController();
    const pending = POST(postRequest({ signal: controller.signal }));
    setTimeout(() => controller.abort(), 200);
    const res = await pending;
    expect(res.status).toBe(408);
    const body = await res.json();
    expect(body.success).toBe(false);
    expect(body.error).toBe("AI_ABORTED");
    expect(body.errorCode).toBe("AI_ABORTED");
  });

  test("abort mid-stream: delta -> error(AI_STREAM_INTERRUPTED) -> [DONE]", async () => {
    scenario = "stream-hang-after-delta";
    const { POST } = await loadRoute();
    const controller = new AbortController();
    const resPromise = POST(postRequest({ signal: controller.signal }));
    const res = await resPromise;
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    const frames: string[] = [];
    setTimeout(() => controller.abort(), 200);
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
    const events = parseEvents(frames);
    expect(events[0]).toEqual({ type: "delta", content: '{"fo' });
    const errorEvent = events[1] as Record<string, unknown>;
    expect(errorEvent.type).toBe("error");
    expect(errorEvent.error).toBe("AI_STREAM_INTERRUPTED");
    expect(errorEvent.errorCode).toBe("AI_STREAM_INTERRUPTED");
    expect(errorEvent.code).toBe("AI_STREAM_INTERRUPTED");
    expect(events[2]).toBe("[DONE]");

    const logs = await prisma.aiCallLog.findMany({});
    expect(logs).toHaveLength(1);
    expect(logs[0].success).toBe(false);
    expect(logs[0].errorCode).toBe("AI_STREAM_INTERRUPTED");
  });

  test("JSON preview returns the analysis without saving application records", async () => {
    scenario = "nonstream-ok";
    const { POST } = await loadRoute();
    const countApplicationRecords = () => Promise.all([
      prisma.resume.count(),
      prisma.jobDescription.count(),
      prisma.analysis.count(),
      prisma.preparationCase.count(),
      prisma.historyRecord.count(),
      prisma.trainingPlan.count(),
    ]);
    const before = await countApplicationRecords();
    const res = await POST(postRequest({ acceptJson: true, resumeText: "我有五年的后端开发经验，负责维护订单系统。" }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.error).toBeNull();
    expect(body.data.result).toEqual(VALID_ANALYSIS);
    expect(body.data.remaining).toBe(4);
    expect(body.data.repaired).toBeUndefined();
    expect(body.data.providerMeta).toEqual({ providerId: "fake-local", model: "fake-model", isFallback: false, routeReason: "flash_for_analysis" });
    expect(await countApplicationRecords()).toEqual(before);

    const logs = await prisma.aiCallLog.findMany({});
    expect(logs).toHaveLength(1);
    expect(logs[0].success).toBe(true);
  });

  test("JSON transport invalid JSON -> repair success -> successResponse with repaired:true", async () => {
    scenario = "nonstream-invalid";
    repairScenario = "ok";
    const { POST } = await loadRoute();
    const res = await POST(postRequest({ acceptJson: true }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.data.repaired).toBe(true);
    expect(body.data.result).toEqual(VALID_ANALYSIS);
    expect(body.data.providerMeta).toEqual({ providerId: "fake-local", model: "fake-model", isFallback: false, routeReason: "flash_for_analysis" });
  });

  test("JSON transport provider 500: JSON 502 with AI_PROVIDER_ERROR", async () => {
    scenario = "fail-500";
    const { POST } = await loadRoute();
    const res = await POST(postRequest({ acceptJson: true }));
    expect(res.status).toBe(502);
    const body = await res.json();
    expect(body.success).toBe(false);
    expect(body.error).toBe("AI_PROVIDER_ERROR");
    expect(body.errorCode).toBe("AI_PROVIDER_ERROR");
  });
});

describe("analysis database gate", () => {
  let sequence = 0;
  const modelData = {
    ...VALID_ANALYSIS,
    overallScore: 0,
    dimensions: { ...VALID_ANALYSIS.dimensions, logic: 30, expression: 40 },
  };

  function modelResponse(content = JSON.stringify(modelData), stream = false) {
    if (stream) {
      return new Response(
        sseFrame({ choices: [{ delta: { content }, finish_reason: "stop" }] }) + "data: [DONE]\n\n",
        { headers: { "content-type": "text/event-stream" } },
      );
    }
    return Response.json({ choices: [{ message: { content }, finish_reason: "stop" }] });
  }

  function modelMock() {
    return vi.fn(async (_: unknown, init?: RequestInit) => modelResponse(
      JSON.stringify(modelData), JSON.parse(String(init?.body ?? "{}")).stream === true,
    ));
  }

  beforeEach(() => {
    vi.stubEnv("AUTH_SECRET", "e".repeat(64));
    vi.stubGlobal("fetch", modelMock());
  });
  afterEach(() => vi.unstubAllGlobals());

  async function owner() {
    const { createSessionToken } = await import("@/lib/server/auth-service");
    const id = (await prisma.user.create({ data: { name: "isolated synthetic owner" } })).id;
    return { id, cookie: "mianjingbao_session=" + encodeURIComponent(await createSessionToken(id)) };
  }

  function submission(cookie: string, key: string, sse = false, content = "Synthetic answers for testing transaction integrity only.") {
    const headers = {
      "content-type": "application/json",
      accept: sse ? "text/event-stream" : "application/json",
      "x-forwarded-for": "203.0.113." + (++sequence),
      "x-idempotency-key": key,
      cookie,
    };
    return new Request("http://localhost/api/analyze", {
      method: "POST",
      headers,
      body: JSON.stringify({
        content, resumeText: "Synthetic test resume description only.",
        companyName: "Example test company", role: "Example role", saveToDb: true,
      }),
    });
  }

  async function counts(userId: string) {
    const where = { userId };
    return Promise.all([
      prisma.analysis.count({ where }), prisma.historyRecord.count({ where }),
      prisma.trainingPlan.count({ where }), prisma.preparationCase.count({ where }),
      prisma.resume.count({ where }), prisma.jobDescription.count({ where }),
      prisma.eventLog.count({ where: { userId, event: "quota_action_attempt" } }),
    ]);
  }

  test.each([
    ["second training insert", 'BEFORE INSERT ON "TrainingPlan" WHEN NEW.weaknessDimension = \'expression\'', false],
    ["history insert", 'BEFORE INSERT ON "HistoryRecord" WHEN NEW.type = \'analysis\'', false],
    ["history insert through SSE", 'BEFORE INSERT ON "HistoryRecord" WHEN NEW.type = \'analysis\'', true],
  ] as const)("%s rolls back the entire submission and allows same-key retry", async (_, trigger, sse) => {
    const { POST } = await loadRoute();
    const { id, cookie } = await owner();
    const key = "gate003-rollback";
    await prisma.$executeRawUnsafe(
      'CREATE TRIGGER gate003_fail ' + trigger + " BEGIN SELECT RAISE(ABORT, 'synthetic write failure'); END",
    );
    try {
      const failure = await POST(submission(cookie, key, sse));
      if (sse) {
        const events = parseEvents(await collectSse(failure));
        expect(events).toContainEqual(expect.objectContaining({ type: "error", error: "analysis_save_failed" }));
        expect(events).not.toContainEqual(expect.objectContaining({ type: "done" }));
      } else {
        expect(failure.status).toBe(500);
        expect(await failure.json()).toMatchObject({ error: "analysis_save_failed", errorCode: "database_error" });
      }
      expect(await counts(id)).toEqual([0, 0, 0, 0, 0, 0, 0]);
    } finally {
      await prisma.$executeRawUnsafe("DROP TRIGGER gate003_fail");
    }
    const retry = await POST(submission(cookie, key));
    expect(retry.status).toBe(200);
    const { data } = await retry.json();
    expect(data).toMatchObject({ saveStatus: "saved", result: { overallScore: 0 } });
    expect(await prisma.historyRecord.findFirst({ where: { userId: id } })).toMatchObject({ analysisId: data.dbId, score: 0 });
    const afterRetry = await counts(id);
    expect(afterRetry).toEqual([1, 1, expect.any(Number), 1, 1, 1, 1]);
    expect(afterRetry[2]).toBeGreaterThanOrEqual(2);
    const replay = await POST(submission(cookie, key));
    expect((await replay.json()).data.dbId).toBe(data.dbId);
    expect(await counts(id)).toEqual(afterRetry);
  });

  test("two concurrent requests commit once and replay the same result across transports", async () => {
    const { POST } = await loadRoute();
    const { id, cookie } = await owner();
    const { cookie: otherCookie, id: otherId } = await owner();
    const key = "gate003-parallel";
    let arrivals = 0;
    let release!: () => void;
    const bothAtModel = new Promise<void>((resolve) => { release = resolve; });
    const mock = vi.fn(async (_: unknown, init?: RequestInit) => {
      if (++arrivals === 2) release();
      await bothAtModel;
      return modelResponse(JSON.stringify(modelData), JSON.parse(String(init?.body ?? "{}")).stream === true);
    });
    vi.stubGlobal("fetch", mock);
    const [first, second] = await Promise.all([POST(submission(cookie, key)), POST(submission(cookie, key, true))]);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    const { data } = await first.json();
    const events = parseEvents(await collectSse(second));
    expect(events).toContainEqual(expect.objectContaining({ type: "done", dbId: data.dbId }));
    expect(await counts(id)).toEqual([1, 1, expect.any(Number), 1, 1, 1, 1]);
    expect(mock).toHaveBeenCalledTimes(2);

    const replay = await POST(submission(cookie, key));
    expect((await replay.json()).data.dbId).toBe(data.dbId);
    expect(mock).toHaveBeenCalledTimes(2);

    const conflict = await POST(submission(cookie, key, false, "Different synthetic answers with a reused key."));
    expect(conflict.status).toBe(409);
    expect(mock).toHaveBeenCalledTimes(2);

    const other = await POST(submission(otherCookie, key));
    expect(other.status).toBe(200);
    expect((await other.json()).data.dbId).not.toBe(data.dbId);
    expect((await counts(otherId))[0]).toBe(1);
  });

  test.each(["missing total", "truncated"] as const)("%s cannot create derived data", async (defect) => {
    const { POST } = await loadRoute();
    const { id, cookie } = await owner();
    const content = defect === "missing total"
      ? JSON.stringify({ ...modelData, overallScore: undefined })
      : JSON.stringify(modelData).slice(0, -1);
    vi.stubGlobal("fetch", vi.fn(async () => modelResponse(content)));
    const response = await POST(submission(cookie, "gate003-invalid"));
    expect(response.status).toBe(422);
    expect((await counts(id)).slice(0, 6)).toEqual([0, 0, 0, 0, 0, 0]);
  });
});
