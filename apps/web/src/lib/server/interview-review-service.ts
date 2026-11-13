/**
 * SaaS 3.0 Phase 3：AI 面试历史复盘中心。
 *
 * 复用 InterviewSession / InterviewRound / HistoryRecord（无新表）：
 * - 面试列表（含逐轮摘要）与单场完整详情
 * - AI 对比两场面试（Pro 权益，taskType "growth"），AI 失败回退纯规则对比
 */
import { prisma } from "../prisma";
import { InterviewReviewCompareSchema, type InterviewReviewCompareData } from "@/lib/schemas";
import { INTERVIEW_REVIEW_SYSTEM_PROMPT, buildDataUserMessage } from "@mianjingbao/ai";
import { runAI } from "./ai-runtime";

export interface ReviewRoundSummary {
  roundIndex: number;
  question: string;
  score: number;
  feedback: string;
}

export interface ReviewSessionItem {
  id: string;
  mode: string;
  status: string;
  targetRole: string;
  createdAt: string;
  overallScore: number | null;
  totalRounds: number;
  roundCount: number;
  avgRoundScore: number;
  rounds: ReviewRoundSummary[];
}

export interface ReviewRoundDetail extends ReviewRoundSummary {
  answer: string;
  improvementTip: string;
  followUpType: string;
  dimensions: string;
}

export interface ReviewSessionDetail {
  id: string;
  mode: string;
  targetRole: string;
  createdAt: string;
  overallScore: number | null;
  totalRounds: number;
  historyRecordId: string;
  rounds: ReviewRoundDetail[];
}

export interface InterviewCompareResult {
  data: InterviewReviewCompareData;
  source: "ai" | "fallback";
}

/** 面试列表（最近 limit 场，含逐轮摘要，控制体积）。 */
export async function listInterviewReviews(userId: string, limit = 30): Promise<ReviewSessionItem[]> {
  const sessions = await prisma.interviewSession.findMany({
    where: { userId },
    orderBy: { createdAt: "desc" },
    take: limit,
    include: { rounds: { orderBy: { roundIndex: "asc" } } },
  });

  return sessions.map((s) => {
    const roundCount = s.rounds.length;
    return {
      id: s.id,
      mode: s.mode,
      status: s.status,
      targetRole: s.targetRole,
      createdAt: s.createdAt.toISOString(),
      overallScore: s.overallScore,
      totalRounds: s.totalRounds,
      roundCount,
      avgRoundScore: roundCount > 0 ? Math.round(s.rounds.reduce((sum, r) => sum + r.score, 0) / roundCount) : 0,
      rounds: s.rounds.map((r) => ({
        roundIndex: r.roundIndex,
        question: r.question.slice(0, 120),
        score: r.score,
        feedback: r.feedback.slice(0, 160),
      })),
    };
  });
}

/** 单场完整详情（逐轮完整回答与反馈），不属于该用户时返回 null。 */
export async function getInterviewReviewDetail(userId: string, sessionId: string): Promise<ReviewSessionDetail | null> {
  const session = await prisma.interviewSession.findFirst({
    where: { id: sessionId, userId },
    include: { rounds: { orderBy: { roundIndex: "asc" } } },
  });
  if (!session) return null;

  return {
    id: session.id,
    mode: session.mode,
    targetRole: session.targetRole,
    createdAt: session.createdAt.toISOString(),
    overallScore: session.overallScore,
    totalRounds: session.totalRounds,
    historyRecordId: session.historyRecordId,
    rounds: session.rounds.map((r) => ({
      roundIndex: r.roundIndex,
      question: r.question,
      answer: r.answer,
      score: r.score,
      feedback: r.feedback,
      improvementTip: r.improvementTip,
      followUpType: r.followUpType,
      dimensions: r.dimensions,
    })),
  };
}

interface SessionWithRounds {
  id: string;
  mode: string;
  targetRole: string;
  createdAt: Date;
  overallScore: number | null;
  rounds: Array<{
    roundIndex: number;
    question: string;
    answer: string;
    score: number;
    dimensions: string;
  }>;
}

/** AI 对比两场面试；AI 失败或校验不过时回退纯规则对比，保证接口可用。 */
export async function compareInterviewSessions(
  userId: string,
  sessionAId: string,
  sessionBId: string,
  opts: { locale?: string; isPaidUser: boolean }
): Promise<InterviewCompareResult> {
  const [a, b] = await Promise.all([
    prisma.interviewSession.findFirst({
      where: { id: sessionAId, userId },
      include: { rounds: { orderBy: { roundIndex: "asc" } } },
    }),
    prisma.interviewSession.findFirst({
      where: { id: sessionBId, userId },
      include: { rounds: { orderBy: { roundIndex: "asc" } } },
    }),
  ]);
  if (!a || !b) throw new Error("interview_session_not_found");

  // 固定顺序：旧场在前，新场在后
  const oldSession = a.createdAt <= b.createdAt ? a : b;
  const newSession = a.createdAt <= b.createdAt ? b : a;

  const fallback = () => ruleBasedCompare(oldSession, newSession);

  try {
    const { data, meta } = await runAI<InterviewReviewCompareData>({
      taskType: "growth",
      userId,
      requestId: crypto.randomUUID(),
      modelTier: "pro",
      messages: [
        { role: "system", content: INTERVIEW_REVIEW_SYSTEM_PROMPT },
        { role: "user", content: buildCompareUserPrompt(oldSession, newSession, opts.locale) },
      ],
      schema: InterviewReviewCompareSchema,
      maxRepairRounds: 1,
      fallback,
    });
    if (meta.usedBusinessFallback) {
      console.error("[compareInterviewSessions] AI output invalid, fallback to rules");
      return { data, source: "fallback" };
    }
    return { data, source: "ai" };
  } catch (err) {
    console.error("[compareInterviewSessions] AI failed, fallback to rules:", err instanceof Error ? err.message.slice(0, 200) : String(err).slice(0, 200));
    return { data: fallback(), source: "fallback" };
  }
}

function buildCompareUserPrompt(oldS: SessionWithRounds, newS: SessionWithRounds, locale?: string): string {
  const outputLanguage = locale?.toLowerCase().startsWith("en") ? "English" : "简体中文";
  const fmt = (s: SessionWithRounds) => {
    const tag = s.mode === "technical" ? "技术面" : s.mode === "pressure" ? "压力面" : s.mode === "hr" ? "HR 面" : "模拟面试";
    const lines = s.rounds.map((r) => {
      const answer = r.answer ? r.answer.slice(0, 600) : "（未作答）";
      return `- 第${r.roundIndex}轮 评分${r.score}/100\n  问题：${r.question.slice(0, 120)}\n  我的回答：${answer}`;
    });
    return `【${tag}】目标岗位：${s.targetRole || "未设置"}，总分：${s.overallScore ?? "未评分"}（${s.rounds.length} 轮）\n${lines.join("\n")}`;
  };
  // 两场面试的逐轮记录属于用户数据：只进 user message 的 data block，不进 system
  return buildDataUserMessage({
    instruction: `请对比上一次面试与本次面试的表现，用${outputLanguage}输出对比报告（严格 JSON）。`,
    data: [
      { label: "interview_session_old", content: fmt(oldS) },
      { label: "interview_session_new", content: fmt(newS) },
    ],
  });
}

/** 纯规则对比：按轮次一一对比分数，五维取每轮 dimensions 平均差。 */
function ruleBasedCompare(oldS: SessionWithRounds, newS: SessionWithRounds): InterviewReviewCompareData {
  const DIM_KEYS = ["logic", "expression", "professionalism", "structure", "depth"] as const;

  const avgDims = (rounds: SessionWithRounds["rounds"]): Record<string, number> => {
    const acc: Record<string, { total: number; count: number }> = {};
    for (const r of rounds) {
      try {
        const dims = JSON.parse(r.dimensions || "{}") as Record<string, number>;
        for (const k of DIM_KEYS) {
          const v = Number(dims[k]);
          if (!Number.isFinite(v)) continue;
          if (!acc[k]) acc[k] = { total: 0, count: 0 };
          acc[k].total += v;
          acc[k].count += 1;
        }
      } catch {
        // 忽略格式异常的 dimensions
      }
    }
    return Object.fromEntries(DIM_KEYS.map((k) => [k, acc[k] && acc[k].count > 0 ? Math.round(acc[k].total / acc[k].count) : 50]));
  };

  const oldDims = avgDims(oldS.rounds);
  const newDims = avgDims(newS.rounds);
  const dimensionDiffs = Object.fromEntries(DIM_KEYS.map((k) => [k, newDims[k] - oldDims[k]])) as InterviewReviewCompareData["dimensionDiffs"];

  const pairs = Math.min(oldS.rounds.length, newS.rounds.length);
  const roundComparisons: InterviewReviewCompareData["roundComparisons"] = [];
  let totalDiff = 0;
  for (let i = 0; i < pairs; i++) {
    const o = oldS.rounds[i];
    const n = newS.rounds[i];
    const diff = n.score - o.score;
    totalDiff += diff;
    roundComparisons.push({
      roundIndex: n.roundIndex,
      question: n.question.slice(0, 80),
      oldScore: o.score,
      newScore: n.score,
      insight: diff > 0 ? `本轮提升 ${diff} 分` : diff < 0 ? `本轮下降 ${-diff} 分` : "本轮与上次持平",
    });
  }
  for (let i = pairs; i < newS.rounds.length; i++) {
    const n = newS.rounds[i];
    totalDiff += n.score;
    roundComparisons.push({
      roundIndex: n.roundIndex,
      question: n.question.slice(0, 80),
      oldScore: 0,
      newScore: n.score,
      insight: "本次新增轮次",
    });
  }

  const avgDiff = pairs > 0 ? Math.round(totalDiff / Math.max(pairs, 1)) : 0;
  const summary = `本次${newS.mode === "pressure" ? "压力面" : newS.mode === "hr" ? "HR 面" : "技术面"}相比上次${avgDiff > 0 ? `表现更稳（轮均 +${avgDiff}）` : avgDiff < 0 ? `有所波动（轮均 ${avgDiff}）` : "水平持平"}，重点回顾退步轮次并针对性训练。`;

  const improved = DIM_KEYS.filter((k) => dimensionDiffs[k] > 2).map((k) => `${k} 维度提升 ${dimensionDiffs[k]} 分`);
  const regressed = DIM_KEYS.filter((k) => dimensionDiffs[k] < -2).map((k) => `${k} 维度下降 ${-dimensionDiffs[k]} 分`);
  const kept = DIM_KEYS.filter((k) => Math.abs(dimensionDiffs[k]) <= 2).map((k) => `${k} 维度保持稳定`);

  const weakest = DIM_KEYS.filter((k) => newDims[k] < 70).sort((a, b) => newDims[a] - newDims[b]);
  const advice = [
    ...(regressed.length > 0 ? [`针对 ${regressed[0]}，安排 2 次模拟面试重点练习并复盘`] : []),
    ...(weakest.length > 0 ? [`最弱维度 ${weakest[0]}（${newDims[weakest[0]]} 分），完成对应训练任务提升`] : []),
    "把两场面试中分数最高的回答整理成 STAR 素材库，重复使用",
    "每次面试后立即看 AI 反馈与改进建议，下一场开场前读一遍",
  ].slice(0, 4);

  return {
    summary,
    improved: improved.slice(0, 6),
    regressed: regressed.slice(0, 6),
    kept: kept.slice(0, 4),
    dimensionDiffs,
    roundComparisons,
    advice,
  };
}
