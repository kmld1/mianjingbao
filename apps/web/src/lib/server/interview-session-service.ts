/**
 * AI 模拟面试 2.0 服务：会话化多轮面试（技术/HR/压力模式）。
 *
 * 链路：创建会话（AI 出第一题）→ 每轮提交（AI 评分 + 改进建议 + 追问下一题）
 *      → 末轮完成：生成面试报告 → HistoryRecord + 五维 EvidenceChain +
 *        updateSkillProfile + 生成训练任务。
 *
 * 数据：InterviewSession / InterviewRound（纯新增表），旧 mock-interview 链路不受影响。
 */
import { prisma } from "../prisma";
import { z } from "zod";
import { DrillTaskSchema, MockInterviewTurnSchema, ScoreDimensionsSchema } from "@/lib/schemas";
import { MOCK_INTERVIEW_SYSTEM_PROMPT, MOCK_INTERVIEW_FINAL_PROMPT, INTERVIEW_MODE_PROMPTS, buildDataUserMessage } from "@mianjingbao/ai";
import { runAI, type RunMeta } from "./ai-runtime";
import { buildEvidenceData } from "./evidence-chain-service";
import { incrementSkillProfile } from "./skill-profile-service";
import { generateTrainingTasksFromMockInterview } from "./training-task-generator";
import type { TaskType, ScoreDimensions } from "@/lib/types";
import { captureInterviewReport } from "./report-service";

type MockInterviewTurnData = z.infer<typeof MockInterviewTurnSchema>;

export type InterviewMode = "technical" | "hr" | "pressure";

export interface InterviewSessionInput {
  mode: InterviewMode;
  caseId?: string;
  targetRole?: string;
  totalRounds?: number;
  pressureMode?: string;
  interviewType?: string;
  companyStyle?: string;
  locale?: string;
}

export interface InterviewContext {
  caseId: string;
  targetRole: string;
  jdSummary: string;
  jdFitPoints: string[];
  riskPoints: string[];
  gapAnalysis: string;
}

const JD_SUMMARY_MAX = 2000;
const MODE_INTERVIEW_TYPE: Record<InterviewMode, string> = {
  technical: "technical",
  hr: "behavioral",
  pressure: "first_round",
};
const MODE_PRESSURE: Record<InterviewMode, string> = {
  technical: "standard",
  hr: "standard",
  pressure: "pressure",
};
const DIMENSION_KEYS = ["logic", "expression", "professionalism", "structure", "depth"] as const;
const FIRST_QUESTION_SCHEMA = MockInterviewTurnSchema.pick({ nextQuestion: true });
const FINAL_REPORT_SCHEMA = z.object({
  overallScore: z.number().min(0).max(100),
  dimensions: ScoreDimensionsSchema,
  strengths: z.array(z.string().min(1)),
  weaknesses: z.array(z.string().min(1)),
  suggestions: z.array(z.string().min(1)),
  summary: z.string().min(1),
  drillPlan: z.array(DrillTaskSchema),
  nextBestAction: z.string().min(1),
  pressurePerformance: z.record(z.string(), z.unknown()).optional(),
  emotionFeedback: z.record(z.string(), z.unknown()).optional(),
  roast: z.string().optional(),
});

function clampScore(value: unknown): number {
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.min(100, Math.max(0, Math.round(num)));
}

function cleanStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.map((v) => String(v).trim()).filter(Boolean).slice(0, 10) : [];
}

/** 读取用户当前（或指定）case 的岗位/JD 上下文，供 prompt 注入与动态追问。 */
export async function getInterviewContext(userId: string, opts: { caseId?: string; targetRole?: string } = {}): Promise<InterviewContext> {
  const preparationCase = opts.caseId
    ? await prisma.preparationCase.findFirst({ where: { id: opts.caseId, userId } })
    : await prisma.preparationCase.findFirst({ where: { userId, status: "active" }, orderBy: { updatedAt: "desc" } });
  const caseId = preparationCase?.id ?? "";

  let targetRole = opts.targetRole || "";
  let jdSummary = "";
  let jdFitPoints: string[] = [];
  let riskPoints: string[] = [];
  let gapAnalysis = "";
  if (preparationCase) {
    targetRole = targetRole || preparationCase.role || "";
    const jd = preparationCase.jdId ? await prisma.jobDescription.findUnique({ where: { id: preparationCase.jdId, userId } }) : null;
    if (jd?.content) jdSummary = jd.content.slice(0, JD_SUMMARY_MAX);
    const analysis = await prisma.analysis.findFirst({
      where: { caseId, userId },
      orderBy: { createdAt: "desc" },
    });
    if (analysis) {
      try { jdFitPoints = cleanStringArray(JSON.parse(analysis.jdFitPoints || "[]")); } catch {}
      try { riskPoints = cleanStringArray(JSON.parse(analysis.riskPoints || "[]")); } catch {}
      gapAnalysis = analysis.gapAnalysis || "";
    }
  }

  if (!targetRole) {
    const goal = await prisma.careerGoal.findFirst({
      where: { userId, status: "active" },
      orderBy: { updatedAt: "desc" },
    });
    if (goal) targetRole = goal.targetRole;
  }

  return { caseId, targetRole, jdSummary, jdFitPoints, riskPoints, gapAnalysis };
}

/** system 只放角色/规则/输出协议（不包含任何用户数据）。 */
export function buildInterviewSystemPrompt(
  mode: InterviewMode,
  pressureMode: string,
  outputLanguage: string,
): string {
  const modePersona = INTERVIEW_MODE_PROMPTS[mode] || "";
  const pressureContext = pressureMode && pressureMode !== "standard"
    ? `\n\n当前面试压力模式：${pressureMode}。${pressureMode === "gentle" ? "请温和鼓励，给提示引导，不追问太深。" : pressureMode === "pressure" ? "请适度施压，会打断、质疑、追问、要求举证，但保持专业。" : pressureMode === "brutal" ? "请像最严格的大厂面试官，不羞辱但有真实压迫感，会打断、质疑、深挖、反问、要求举证。" : ""}`
    : "";
  return MOCK_INTERVIEW_SYSTEM_PROMPT + modePersona + pressureContext + `\n\n输出语言：${outputLanguage}。所有用户可见内容必须使用该语言。`;
}

/** 用户数据（JD/岗位/风险点/弱项等 untrusted 内容）只进 user message 的 data block。 */
function buildInterviewDataBlocks(ctx: InterviewContext, weakAreas: string[]): { label: string; content: string }[] {
  const blocks: { label: string; content: string }[] = [];
  if (ctx.targetRole) blocks.push({ label: "target_role", content: ctx.targetRole });
  if (ctx.jdSummary) blocks.push({ label: "jd_summary", content: ctx.jdSummary });
  if (ctx.jdFitPoints.length > 0) blocks.push({ label: "jd_fit_points", content: ctx.jdFitPoints.join("、") });
  if (ctx.riskPoints.length > 0) blocks.push({ label: "risk_points", content: ctx.riskPoints.join("、") });
  if (ctx.gapAnalysis) blocks.push({ label: "gap_analysis", content: ctx.gapAnalysis.slice(0, 300) });
  if (weakAreas.length > 0) blocks.push({ label: "weak_areas", content: weakAreas.join("、") });
  return blocks;
}

function providerMetaFrom(meta: RunMeta, taskType: string): Record<string, unknown> {
  return {
    providerId: meta.providerId,
    model: meta.model,
    modelTier: meta.modelTier,
    isFallback: meta.fallbackUsed,
    routeReason: `${meta.modelTier}_for_${taskType}`,
  };
}

interface AiAccessLike {
  isPaidUser: boolean;
}

interface FirstQuestionResult {
  question: string;
  providerMeta: Record<string, unknown>;
}

/** AI 生成第一题。 */
export async function generateFirstQuestion(
  userId: string,
  systemPrompt: string,
  _aiAccess: AiAccessLike,
  ctx: InterviewContext,
  weakAreas: string[],
): Promise<FirstQuestionResult> {
  const { data, meta } = await runAI<{ nextQuestion: string }>({
    taskType: "mock_interview",
    userId,
    requestId: crypto.randomUUID(),
    modelTier: "flash",
    messages: [
      { role: "system", content: systemPrompt },
      {
        role: "user",
        content: buildDataUserMessage({
          instruction: "请直接开始面试，只输出严格 JSON：{\"nextQuestion\":\"<第一题，40字以内>\"}。不要生成评估报告。",
          data: buildInterviewDataBlocks(ctx, weakAreas),
        }),
      },
    ],
    schema: FIRST_QUESTION_SCHEMA,
    maxRepairRounds: 1,
  });
  return {
    question: data.nextQuestion,
    providerMeta: providerMetaFrom(meta, "mock_interview"),
  };
}

export interface CreatedSession {
  session: {
    id: string;
    mode: string;
    targetRole: string;
    totalRounds: number;
    currentRound: number;
    status: string;
    createdAt: Date;
  };
  firstQuestion: string;
  providerMeta: Record<string, unknown>;
}

/** 创建面试会话：落库 session + 第一轮问题。 */
export async function createInterviewSession(userId: string, input: InterviewSessionInput, ctx: InterviewContext, firstQuestion: string, providerMeta: Record<string, unknown>): Promise<CreatedSession> {
  const mode = input.mode;
  const totalRounds = Math.min(8, Math.max(3, input.totalRounds || 6));
  const pressureMode = input.pressureMode || MODE_PRESSURE[mode];
  const interviewType = input.interviewType || MODE_INTERVIEW_TYPE[mode];
  const session = await prisma.interviewSession.create({
    data: {
      userId,
      caseId: ctx.caseId,
      targetRole: ctx.targetRole,
      jdSummary: ctx.jdSummary.slice(0, JD_SUMMARY_MAX),
      mode,
      status: "active",
      totalRounds,
      pressureMode,
      interviewType,
      companyStyle: input.companyStyle || "",
    },
  });
  await prisma.interviewRound.create({
    data: {
      sessionId: session.id,
      roundIndex: 0,
      question: firstQuestion,
    },
  });
  await prisma.eventLog.create({
    data: {
      userId,
      event: "interview_session_started",
      meta: JSON.stringify({ sessionId: session.id, mode, targetRole: ctx.targetRole }),
    },
  });
  return {
    session: {
      id: session.id,
      mode: session.mode,
      targetRole: session.targetRole,
      totalRounds: session.totalRounds,
      currentRound: 0,
      status: session.status,
      createdAt: session.createdAt,
    },
    firstQuestion,
    providerMeta,
  };
}

export interface ReportResult {
  overallScore: number;
  dimensions: Partial<ScoreDimensions>;
  strengths: string[];
  weaknesses: string[];
  suggestions: string[];
  summary: string;
  drillPlan: Array<{ type: string; title: string; targetWeakness: string; prompt: string; evaluationCriteria: string }>;
  nextBestAction: string;
  pressurePerformance?: Record<string, unknown>;
  emotionFeedback?: Record<string, unknown>;
  roast?: string;
  trainingCreatedCount: number;
  historyRecordId: string;
  reportId: string | null;
}

export interface SubmitAnswerResult {
  finished: boolean;
  round: {
    roundIndex: number;
    question: string;
    answer: string;
    score: number;
    feedback: string;
    improvementTip: string;
    followUpQuestion: string;
    followUpType: string;
    followUpReason: string;
  };
  nextQuestion?: string;
  report?: ReportResult;
  providerMeta: Record<string, unknown>;
}

/** 提交一轮回答：AI 评分 + 改进建议 + 追问下一题；最后一轮自动生成报告并闭环。 */
export async function submitInterviewAnswer(
  userId: string,
  sessionId: string,
  answer: string,
  opts: { locale?: string; weakAreas?: string[]; isPaidUser?: boolean },
): Promise<SubmitAnswerResult> {
  const session = await prisma.interviewSession.findFirst({ where: { id: sessionId, userId } });
  if (!session) throw new Error("session_not_found");
  if (session.status !== "active") throw new Error("session_not_active");

  const rounds = await prisma.interviewRound.findMany({
    where: { sessionId },
    orderBy: { roundIndex: "asc" },
  });
  const currentRound = rounds[rounds.length - 1];
  if (!currentRound || currentRound.answer) throw new Error("round_already_answered");

  const history: { role: "assistant" | "user"; content: string }[] = [];
  for (const r of rounds) {
    history.push({ role: "assistant", content: r.question });
    if (r.answer) history.push({ role: "user", content: r.answer });
  }
  history.push({ role: "user", content: answer });

  const outputLanguage = opts.locale?.toLowerCase().startsWith("en") ? "English" : "简体中文";
  const ctx = await getInterviewContext(userId, { caseId: session.caseId || undefined });
  const systemContent = buildInterviewSystemPrompt(session.mode as InterviewMode, session.pressureMode, outputLanguage);

  const taskType: TaskType = session.mode === "pressure" ? "pressure_interview" : "mock_interview";
  const isLastRound = currentRound.roundIndex + 1 >= session.totalRounds;

  const { data: turn, meta } = await runAI<MockInterviewTurnData>({
    taskType,
    userId,
    requestId: crypto.randomUUID(),
    modelTier: "flash",
    messages: [
      { role: "system", content: systemContent },
      {
        role: "user",
        content: buildDataUserMessage({
          instruction: "以下是本次面试的岗位上下文与候选人历史薄弱项，请据此评估本轮回答并追问下一题。",
          data: buildInterviewDataBlocks(ctx, opts.weakAreas || []),
        }),
      },
      ...history,
    ],
    schema: MockInterviewTurnSchema,
    maxRepairRounds: 1,
  });

  const providerMeta = providerMetaFrom(meta, taskType);

  const score = clampScore(turn.score);
  const feedback = String(turn.feedback ?? "");
  const improvementTip = String(turn.improvementTip ?? "");
  const nextQuestion = String(turn.nextQuestion ?? "");
  const followupType = String(turn.followupType ?? "none");
  const followupReason = String(turn.followupReason ?? "");
  const aiFinished = turn.isFinished;

  const roundUpdate = {
    answer,
    score,
    feedback,
    improvementTip,
    followUpQuestion: nextQuestion,
    followUpType: followupType,
    followUpReason: followupReason,
  };
  await prisma.interviewRound.update({ where: { id: currentRound.id }, data: roundUpdate });

  const finished = aiFinished || isLastRound;
  if (!finished) {
    await prisma.interviewRound.create({
      data: {
        sessionId,
        roundIndex: currentRound.roundIndex + 1,
        question: nextQuestion || "请继续回答。",
      },
    });
    await prisma.interviewSession.update({
      where: { id: sessionId },
      data: { currentRound: currentRound.roundIndex + 1 },
    });
  } else {
    await prisma.interviewSession.update({
      where: { id: sessionId },
      data: { currentRound: currentRound.roundIndex + 1, status: "completed" },
    });
  }

  const result: SubmitAnswerResult = {
    finished,
    round: {
      roundIndex: currentRound.roundIndex,
      question: currentRound.question,
      answer,
      score,
      feedback,
      improvementTip,
      followUpQuestion: nextQuestion,
      followUpType: followupType,
      followUpReason: followupReason,
    },
    providerMeta,
  };
  if (!finished) {
    result.nextQuestion = nextQuestion;
    return result;
  }

  try { result.report = await completeInterviewSession(userId, sessionId, { locale: opts.locale }); }
  finally { await captureInterviewReport(userId, sessionId); }
  return result;
}

/** 生成面试报告并闭环：HistoryRecord + EvidenceChain + SkillProfile + 训练任务。 */
const pendingCompletions = new Map<string, Promise<ReportResult>>();
export async function completeInterviewSession(
  userId: string,
  sessionId: string,
  opts: { locale?: string; isPaidUser?: boolean },
): Promise<ReportResult> {
  const key = JSON.stringify([userId, sessionId]);
  const pending = pendingCompletions.get(key);
  if (pending) return pending;
  const current = completeInterviewSessionInternal(userId, sessionId, opts);
  pendingCompletions.set(key, current);
  try { return await current; }
  finally { if (pendingCompletions.get(key) === current) pendingCompletions.delete(key); }
}

async function completeInterviewSessionInternal(
  userId: string,
  sessionId: string,
  opts: { locale?: string; isPaidUser?: boolean },
): Promise<ReportResult> {
  const session = await prisma.interviewSession.findFirst({ where: { id: sessionId, userId } });
  if (!session) throw new Error("session_not_found");
  if (session.historyRecordId) {
    const saved = await prisma.historyRecord.findFirst({ where: { id: session.historyRecordId, userId } });
    if (saved) {
      const detail = JSON.parse(saved.detail || "{}") as ReportResult;
      const report = await captureInterviewReport(userId, sessionId);
      return {
        ...detail, overallScore: saved.score, dimensions: detail.dimensions ?? {},
        strengths: detail.strengths ?? [], weaknesses: detail.weaknesses ?? [], suggestions: detail.suggestions ?? [],
        summary: saved.summary, drillPlan: detail.drillPlan ?? [], nextBestAction: detail.nextBestAction ?? "",
        trainingCreatedCount: await prisma.trainingPlan.count({ where: { userId, sourceId: saved.id } }),
        historyRecordId: saved.id, reportId: report?.id ?? null,
      };
    }
  }
  const rounds = await prisma.interviewRound.findMany({
    where: { sessionId },
    orderBy: { roundIndex: "asc" },
  });

  const history: { role: "assistant" | "user"; content: string }[] = [];
  for (const r of rounds) {
    history.push({ role: "assistant", content: r.question });
    if (r.answer) history.push({ role: "user", content: r.answer });
  }

  const outputLanguage = opts.locale?.toLowerCase().startsWith("en") ? "English" : "简体中文";
  const ctx = await getInterviewContext(userId, { caseId: session.caseId || undefined });
  const caseId = session.caseId === ctx.caseId ? session.caseId || undefined : undefined;
  const modePersona = INTERVIEW_MODE_PROMPTS[session.mode] || "";
  const systemContent = MOCK_INTERVIEW_SYSTEM_PROMPT + modePersona
    + `\n\n输出语言：${outputLanguage}。`
    + MOCK_INTERVIEW_FINAL_PROMPT;

  const { data } = await runAI<z.infer<typeof FINAL_REPORT_SCHEMA>>({
    taskType: session.mode === "pressure" ? "pressure_interview" : "mock_interview",
    userId,
    requestId: crypto.randomUUID(),
    modelTier: "flash",
    messages: [
      { role: "system", content: systemContent },
      {
        role: "user",
        content: buildDataUserMessage({
          instruction: "面试已结束，请基于以下岗位上下文与逐轮对话记录生成完整评估报告（严格 JSON，所有字段必填）。",
          data: buildInterviewDataBlocks(ctx, []),
        }),
      },
      ...history,
    ],
    schema: FINAL_REPORT_SCHEMA,
    maxRepairRounds: 1,
  });

  const dimensions = data.dimensions;
  for (const k of DIMENSION_KEYS) {
    dimensions[k] = clampScore(dimensions[k]);
  }
  const overallScore = clampScore(data.overallScore);
  const strengths = cleanStringArray(data.strengths);
  const weaknesses = cleanStringArray(data.weaknesses);
  const suggestions = cleanStringArray(data.suggestions);
  const summary = String(data.summary || "").slice(0, 2000);
  const nextBestAction = String(data.nextBestAction || "").slice(0, 500);
  const drillPlan = Array.isArray(data.drillPlan)
    ? (data.drillPlan as unknown[]).map((d) => {
        const item = (d || {}) as Record<string, unknown>;
        return {
          type: String(item.type || "star"),
          title: String(item.title || ""),
          targetWeakness: String(item.targetWeakness || ""),
          prompt: String(item.prompt || ""),
          evaluationCriteria: String(item.evaluationCriteria || ""),
        };
      }).filter((d) => d.title).slice(0, 5)
    : [];

  const roundPayload = rounds.map((r) => ({
    roundIndex: r.roundIndex,
    question: r.question,
    answer: r.answer,
    followUpQuestion: r.followUpQuestion,
    followUpType: r.followUpType,
    score: r.score,
    feedback: r.feedback,
    improvementTip: r.improvementTip,
  }));

  const detailPayload = {
    status: "completed",
    source: "interview_session_2",
    sessionId,
    mode: session.mode,
    targetRole: session.targetRole,
    interviewType: session.interviewType,
    pressureMode: session.pressureMode,
    dimensions,
    strengths,
    weaknesses,
    suggestions,
    summary,
    drillPlan,
    nextBestAction,
    pressurePerformance: data.pressurePerformance || undefined,
    emotionFeedback: data.emotionFeedback || undefined,
    roast: data.roast ? String(data.roast) : undefined,
    rounds: roundPayload,
  };

  const hr = await prisma.$transaction(async (tx) => {
    const claimed = await tx.interviewSession.updateMany({
      where: { id: sessionId, userId, historyRecordId: session.historyRecordId },
      data: { status: "completed" },
    });
    if (claimed.count === 0) return null;
    const saved = await tx.historyRecord.create({
      data: {
        type: "mock_interview",
        title: `Mock Interview - ${session.mode}`,
        summary,
        score: overallScore,
        detail: JSON.stringify(detailPayload),
        userId,
      },
    });
    for (const k of DIMENSION_KEYS) {
      await tx.evidenceChain.create({
        data: buildEvidenceData({
          userId,
          taskId: sessionId,
          caseId,
          dimension: k,
          score: dimensions[k],
          feedback: summary || `模拟面试（${session.mode}）${k} 维度评分`,
          improvement: suggestions[0] || nextBestAction,
          sourceKind: "interview_session",
          scoreSource: "ai_scored",
        }),
      });
      await incrementSkillProfile(tx, userId, k, dimensions[k]);
    }
    await tx.interviewSession.update({
      where: { id: sessionId },
      data: { overallScore, historyRecordId: saved.id, status: "completed" },
    });
    await tx.eventLog.create({
      data: {
        userId,
        event: "interview_session_completed",
        meta: JSON.stringify({ sessionId, mode: session.mode, overallScore, rounds: rounds.length }),
      },
    });
    return saved;
  });
  if (!hr) return completeInterviewSessionInternal(userId, sessionId, opts);

  let trainingCreatedCount = 0;
  try {
    const dimensionScores: Record<string, number> = {};
    for (const k of DIMENSION_KEYS) dimensionScores[k] = dimensions[k]!;
    trainingCreatedCount = await generateTrainingTasksFromMockInterview(userId, hr.id, {
      weaknesses,
      drillPlan,
      interviewType: session.interviewType,
      dimensions: dimensionScores,
      overallScore,
      caseId,
    });
  } catch (err) {
    console.error("[completeInterviewSession] generate training tasks failed:", err instanceof Error ? err.message : String(err));
  }

  const report = await captureInterviewReport(userId, sessionId);

  return {
    overallScore,
    dimensions,
    strengths,
    weaknesses,
    suggestions,
    summary,
    drillPlan,
    nextBestAction,
    pressurePerformance: data.pressurePerformance as Record<string, unknown> | undefined,
    emotionFeedback: data.emotionFeedback as Record<string, unknown> | undefined,
    roast: data.roast ? String(data.roast) : undefined,
    trainingCreatedCount,
    historyRecordId: hr.id,
    reportId: report?.id ?? null,
  };
}

/** 会话详情（含轮次），供工作台刷新/恢复。 */
export async function getInterviewSession(userId: string, sessionId: string) {
  const session = await prisma.interviewSession.findFirst({ where: { id: sessionId, userId } });
  if (!session) return null;
  const rounds = await prisma.interviewRound.findMany({
    where: { sessionId },
    orderBy: { roundIndex: "asc" },
  });
  return {
    id: session.id,
    caseId: session.caseId,
    mode: session.mode,
    targetRole: session.targetRole,
    status: session.status,
    currentRound: session.currentRound,
    totalRounds: session.totalRounds,
    overallScore: session.overallScore,
    historyRecordId: session.historyRecordId,
    pressureMode: session.pressureMode,
    interviewType: session.interviewType,
    createdAt: session.createdAt,
    rounds: rounds.map((r) => ({
      roundIndex: r.roundIndex,
      question: r.question,
      answer: r.answer,
      followUpQuestion: r.followUpQuestion,
      followUpType: r.followUpType,
      followUpReason: r.followUpReason,
      score: r.score,
      feedback: r.feedback,
      improvementTip: r.improvementTip,
    })),
  };
}
