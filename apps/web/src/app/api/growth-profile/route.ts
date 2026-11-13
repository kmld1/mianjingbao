import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { corsHeaders } from "../cors";
import { successResponse, errorResponse } from "@/lib/api-contract";
import { getRequestUserId } from "@/lib/server/auth-service";
import { getCareerStrategy, getTodayCoachAdvice } from "@/lib/server/career-coach-service";
import { computeOfferReadiness } from "@/lib/server/offer-readiness-service";
import { getFeedbackField, getScoreSource, parseFollowUpMeta } from "@/lib/server/training-data-parser";
import { buildPreparationCases, getTaskCompanyRole } from "@/lib/server/preparation-case-service";
import { getEvidenceComparisons, getTrainingObservations } from "@/lib/server/evidence-chain-service";
import { ensureSkillPracticeTask } from "@/lib/server/training-skill-service";
import { getCaseSkillProfile } from "@/lib/server/skill-profile-service";
import { getTrainingSummary } from "@/lib/server/training-task-service";
import type { ScoreDimensions, StoredAnalysis } from "@/lib/types";

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: corsHeaders() });
}

function parseJsonArray(value: string): string[] {
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

function parseDrillPlan(value: string): StoredAnalysis["drillPlan"] {
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

type AnalysisSummaryRow = {
  id: string;
  createdAt: Date;
  overallScore: number;
  logic: number;
  expression: number;
  professionalism: number;
  structure: number;
  depth: number;
  summary: string;
  strengths: string;
  weaknesses: string;
  drillPlan: string;
  nextBestAction: string;
};

const ANALYSIS_SUMMARY_SELECT = {
  id: true, createdAt: true, overallScore: true, logic: true, expression: true,
  professionalism: true, structure: true, depth: true, summary: true,
  strengths: true, weaknesses: true, drillPlan: true, nextBestAction: true,
} as const;

function toStoredAnalysis(analysis: AnalysisSummaryRow): StoredAnalysis {
  const dimensions: ScoreDimensions = {
    logic: analysis.logic,
    expression: analysis.expression,
    professionalism: analysis.professionalism,
    structure: analysis.structure,
    depth: analysis.depth,
  };
  return {
    id: analysis.id,
    createdAt: analysis.createdAt.toISOString(),
    jobType: "general",
    overallScore: analysis.overallScore,
    dimensions,
    summary: analysis.summary,
    strengths: parseJsonArray(analysis.strengths),
    weaknesses: parseJsonArray(analysis.weaknesses),
    transcript: "",
    drillPlan: parseDrillPlan(analysis.drillPlan),
    nextBestAction: analysis.nextBestAction,
  };
}

const DIMENSION_KEYS: (keyof ScoreDimensions)[] = ["logic", "expression", "professionalism", "structure", "depth"];

function extractTopLossReasons(analyses: StoredAnalysis[]): string[] {
  const allReasons: string[] = [];
  for (const a of analyses.slice(0, 10)) {
    allReasons.push(...a.weaknesses);
  }
  const freq: Record<string, number> = {};
  for (const r of allReasons) {
    freq[r] = (freq[r] || 0) + 1;
  }
  return Object.entries(freq)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([r]) => r);
}

function computeWeakDimensions(avgDims: ScoreDimensions): string[] {
  return DIMENSION_KEYS.filter((k) => avgDims[k] < 60).sort((a, b) => avgDims[a] - avgDims[b]);
}

function computeStrongDimensions(avgDims: ScoreDimensions): string[] {
  return DIMENSION_KEYS.filter((k) => avgDims[k] >= 70).sort((a, b) => avgDims[b] - avgDims[a]);
}

export async function GET(request: Request) {
  try {
    const userId = await getRequestUserId(request);
    const caseId = new URL(request.url).searchParams.get("caseId")?.trim();
    const [selectedCase, evidenceCases] = await Promise.all([
      caseId ? prisma.preparationCase.findFirst({ where: { id: caseId, userId }, select: { id: true } }) : null,
      prisma.preparationCase.findMany({
        where: { userId },
        orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
        take: 50,
        select: { id: true, company: true, role: true },
      }),
    ]);
    const canReadCaseEvidence = caseId === undefined || selectedCase !== null;
    const skillPractice = canReadCaseEvidence
      ? await ensureSkillPracticeTask(userId, { caseId: selectedCase?.id, createTask: false })
      : null;
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    const [summary, analyses, sprintPlans, interviewOutcomes, failureDebriefs, trainingPlans, firstQuestion, careerGoal, skillProfiles, evidenceChain, trainingObservations, evidenceComparisons, preparationCases, careerStrategy, todayCoachAdvice, offerReadiness] = await Promise.all([
      getTrainingSummary(userId, { caseId: caseId === undefined ? undefined : selectedCase?.id ?? null }),
      canReadCaseEvidence ? prisma.analysis.findMany({
        where: { userId, ...(selectedCase ? { caseId: selectedCase.id } : {}) },
        orderBy: { createdAt: "desc" },
        take: 100,
        select: ANALYSIS_SUMMARY_SELECT,
      }) : [],
      prisma.sprintPlan.findMany({
        where: { userId },
        orderBy: { createdAt: "desc" },
        take: 50,
        select: { id: true, company: true, role: true, createdAt: true, sprintSummary: true },
      }),
      prisma.interviewOutcome.findMany({
        where: { userId },
        orderBy: { createdAt: "desc" },
        take: 50,
        select: { id: true, company: true, role: true, outcome: true, createdAt: true, outcomeSummary: true },
      }),
      prisma.failureDebrief.findMany({
        where: { userId },
        orderBy: { createdAt: "desc" },
        take: 50,
        select: { id: true, company: true, round: true, createdAt: true, biggestConcern: true },
      }),
      canReadCaseEvidence ? prisma.trainingPlan.findMany({
        where: { userId, ...(selectedCase ? { caseId: selectedCase.id } : {}) },
        orderBy: { createdAt: "desc" },
        take: 50,
        select: {
          id: true, createdAt: true, title: true, status: true, targetWeakness: true,
          preScore: true, postScore: true, sourceType: true, sourceId: true,
          weaknessDimension: true, taskType: true, difficulty: true, priority: true,
          feedback: true, nextAction: true, completedAt: true, description: true,
          skillKey: true, questionKind: true, questionText: true, sourceObservationId: true,
          rubricKey: true, rubricVersion: true, parentTaskId: true,
        },
      }) : [],
      prisma.interviewQuestion.findFirst({
        where: { userId },
        select: { id: true },
      }),
      prisma.careerGoal.findFirst({
        where: { userId, status: "active" },
        orderBy: { updatedAt: "desc" },
        select: { id: true, targetRole: true, targetCompany: true, targetIndustry: true, deadline: true, status: true, updatedAt: true },
      }),
      caseId !== undefined ? (selectedCase ? getCaseSkillProfile(userId, selectedCase.id) : []) : prisma.skillProfile.findMany({
        where: { userId },
        orderBy: { updatedAt: "desc" },
        select: { skillKey: true, score: true, level: true, evidenceCount: true },
      }),
      canReadCaseEvidence ? prisma.evidenceChain.findMany({
        where: { userId, memoryStatus: "active", ...(selectedCase ? { caseId: selectedCase.id } : {}) },
        orderBy: { createdAt: "desc" },
        take: 200,
        select: { dimension: true, score: true, createdAt: true },
      }) : [],
      canReadCaseEvidence ? getTrainingObservations(userId, { caseId: selectedCase?.id, limit: 20, includeInactive: true }) : [],
      canReadCaseEvidence ? getEvidenceComparisons(userId, { caseId: selectedCase?.id }) : [],
      buildPreparationCases(userId),
      getCareerStrategy(userId),
      getTodayCoachAdvice(userId),
      computeOfferReadiness(userId),
    ]);

    const storedAnalyses = analyses.map(toStoredAnalysis);

    const scores = storedAnalyses.map((a) => a.overallScore);
    const { avgScore, highestScore, avgDimensions, taskStates, weeklyCompleted, drillCount, streakDays, activeDaysCount } = summary;
    // 趋势和文字归因仍基于最近100条；累计次数和平均分由全量聚合提供。
    const scoreTrend = scores.length >= 2 ? scores[0] - scores[scores.length - 1] : 0;
    const recentProgress = scores.length >= 2 ? scores[0] - scores[1] : 0;

    const weakDimensions = computeWeakDimensions(avgDimensions);
    const strongDimensions = computeStrongDimensions(avgDimensions);
    const topLossReasons = extractTopLossReasons(storedAnalyses);

    const tasksCompleted = Object.values(taskStates).filter(Boolean).length;

    const recentSprints = sprintPlans.slice(0, 3).map((s) => ({
      id: s.id,
      company: s.company,
      role: s.role,
      createdAt: s.createdAt.toISOString(),
      sprintSummary: s.sprintSummary,
    }));

    const recentOutcomes = interviewOutcomes.slice(0, 3).map((o) => ({
      id: o.id,
      company: o.company,
      role: o.role,
      outcome: o.outcome,
      createdAt: o.createdAt.toISOString(),
      outcomeSummary: o.outcomeSummary,
    }));

    const recentDebriefs = failureDebriefs.slice(0, 3).map((d) => ({
      id: d.id,
      company: d.company,
      round: d.round,
      createdAt: d.createdAt.toISOString(),
      biggestConcern: d.biggestConcern,
    }));

    const recentTrainingRows = await prisma.historyRecord.findMany({
      where: { userId, type: { in: ["mock_interview", "sprint", "rejection_debrief"] } },
      orderBy: { createdAt: "desc" },
      take: 5,
      select: { id: true, type: true, title: true, summary: true, score: true, createdAt: true, detail: true },
    });
    const recentTrainings = recentTrainingRows.map((h) => {
      let detail: Record<string, unknown> = {};
      try { detail = JSON.parse(h.detail || "{}") as Record<string, unknown>; } catch { detail = {}; }
      const interviewType = typeof detail.interviewType === "string" ? detail.interviewType : "";
      const pressureMode = typeof detail.pressureMode === "string" ? detail.pressureMode : "";
      const status = typeof detail.status === "string"
        ? detail.status
        : h.type === "mock_interview"
          ? "legacy_completed"
          : "";
      return {
        id: h.id,
        type: h.type,
        title: h.title,
        summary: h.summary,
        score: h.score,
        interviewType,
        pressureMode,
        status,
        createdAt: h.createdAt.toISOString(),
      };
    });

    let recommendedNextStep = "start_first_analysis";
    if (storedAnalyses.length > 0) {
      if (storedAnalyses.length <= 1) recommendedNextStep = "complete_more_analyses";
      else if (weakDimensions.length === 0) recommendedNextStep = "try_mock_interview";
      else recommendedNextStep = `improve_${weakDimensions[0]}`;
    }

    const pendingTrainingTasks = trainingPlans
      .filter((tp) => tp.status === "pending" || tp.status === "doing")
      .slice(0, 10)
      .map((tp) => {
        const base: Record<string, unknown> = {
          id: tp.id,
          title: tp.title,
          sourceType: tp.sourceType,
          sourceId: tp.sourceId,
          weaknessDimension: tp.weaknessDimension,
          taskType: tp.taskType,
          difficulty: tp.difficulty,
          priority: tp.priority,
          description: tp.description,
          status: tp.status,
          createdAt: tp.createdAt.toISOString(),
          skillKey: tp.skillKey,
          questionKind: tp.questionKind,
          questionText: tp.questionText,
          sourceObservationId: tp.sourceObservationId,
          rubricKey: tp.rubricKey,
          rubricVersion: tp.rubricVersion,
          parentTaskId: tp.parentTaskId,
        };
        if (tp.sourceType === "follow_up" && tp.description) {
          const meta = parseFollowUpMeta(tp.description);
          if (meta) {
            base.isFollowUp = true;
            base.followUpFromTaskId = meta.followUpFromTaskId;
            base.followUpLowDimension = meta.followUpLowDimension;
            base.followUpLowScore = meta.followUpLowScore;
            base.followUpReason = meta.followUpReason;
            base.followUpRecommendedTaskType = meta.followUpRecommendedTaskType;
          }
        }
        const cr = getTaskCompanyRole(tp.id, preparationCases);
        if (cr) base.companyRole = cr;
        return base;
      });

    const completedTrainingTasks = trainingPlans
      .filter((tp) => tp.status === "completed")
      .slice(0, 10)
      .map((tp) => ({
        id: tp.id,
        title: tp.title,
        sourceType: tp.sourceType,
        sourceId: tp.sourceId,
        weaknessDimension: tp.weaknessDimension,
        targetWeakness: tp.targetWeakness,
        taskType: tp.taskType,
        priority: tp.priority,
        completedAt: tp.completedAt?.toISOString() ?? "",
        postScore: tp.postScore,
        questionText: tp.questionText,
        feedback: tp.feedback,
        nextAction: tp.nextAction,
        scoreSource: getScoreSource(tp.feedback, tp.nextAction),
        evidence: getFeedbackField(tp.feedback, "evidence"),
      }));

    const nextRecommendedTask = pendingTrainingTasks.length > 0 ? pendingTrainingTasks[0] : null;

    const completedTrainingCount = summary.taskCounts.completed;
    const skippedTrainingCount = summary.taskCounts.skipped;
    const pendingTrainingCount = summary.taskCounts.pending + summary.taskCounts.doing;

    const recentCompletedTrainings = trainingPlans
      .filter((tp) => tp.status === "completed")
      .slice(0, 5)
      .map((tp) => ({
        id: tp.id,
        title: tp.title,
        sourceType: tp.sourceType,
        taskType: tp.taskType,
        weaknessDimension: tp.weaknessDimension,
        postScore: tp.postScore,
        feedback: tp.feedback,
        scoreSource: getScoreSource(tp.feedback, tp.nextAction),
        evidence: getFeedbackField(tp.feedback, "evidence"),
        nextAction: tp.nextAction,
        completedAt: tp.completedAt?.toISOString() ?? "",
      }));

    const followUpTaskMap = new Map<string, { id: string; title: string; taskType: string; status: string }>();
    for (const tp of trainingPlans) {
      if (tp.sourceType === "follow_up" && tp.sourceId) {
        if (!followUpTaskMap.has(tp.sourceId)) {
          followUpTaskMap.set(tp.sourceId, { id: tp.id, title: tp.title, taskType: tp.taskType, status: tp.status });
        }
      }
    }

    const trainingEvidenceChain = trainingPlans
      .filter((tp) => tp.status === "completed")
      .slice(0, 10)
      .map((tp) => {
        const followUpInfo = followUpTaskMap.get(tp.id) || null;
        return {
          id: tp.id,
          weakness: tp.targetWeakness || tp.weaknessDimension,
          sourceType: tp.sourceType,
          sourceId: tp.sourceId,
          title: tp.title,
          taskType: tp.taskType,
          postScore: tp.postScore,
          scoreSource: getScoreSource(tp.feedback, tp.nextAction),
          evidence: getFeedbackField(tp.feedback, "evidence"),
          nextAction: tp.nextAction,
          completedAt: tp.completedAt?.toISOString() ?? "",
          ...(followUpInfo ? { generatedFollowUp: true, followUpTask: followUpInfo } : {}),
        };
      });

    const highFrequencyWeaknesses = summary.highFrequencyWeaknesses;

    const weaknessImprovement: Record<string, { preScore: number; postScore: number; improvement: number }> = {};
    const weaknessAgg: Record<string, { preScore: number; postScore: number; count: number }> = {};
    for (const tp of trainingPlans.filter((t) => t.status === "completed" && t.weaknessDimension)) {
      const dim = tp.weaknessDimension;
      if (!weaknessAgg[dim]) {
        weaknessAgg[dim] = { preScore: 0, postScore: 0, count: 0 };
      }
      weaknessAgg[dim].preScore += tp.preScore;
      weaknessAgg[dim].postScore += tp.postScore;
      weaknessAgg[dim].count += 1;
    }
    for (const [dim, agg] of Object.entries(weaknessAgg)) {
      const count = agg.count || 1;
      weaknessImprovement[dim] = {
        preScore: Math.round(agg.preScore / count),
        postScore: Math.round(agg.postScore / count),
        improvement: Math.round((agg.postScore - agg.preScore) / count),
      };
    }

    const priorityOrder: Record<string, number> = { high: 3, medium: 2, low: 1 };
    const nextRecommendedTasks = [...pendingTrainingTasks]
      .sort((a, b) => (priorityOrder[String(b.priority)] ?? 0) - (priorityOrder[String(a.priority)] ?? 0))
      .slice(0, 3);

    const weaknessTrend: Record<string, { current: number; previous: number; trend: string }> = {};
    for (const k of DIMENSION_KEYS) {
      const recent = storedAnalyses.slice(0, 3);
      const older = storedAnalyses.slice(3, 6);
      const currentAvg = recent.length > 0 ? Math.round(recent.reduce((s, a) => s + (a.dimensions?.[k] ?? 0), 0) / recent.length) : 0;
      const previousAvg = older.length > 0 ? Math.round(older.reduce((s, a) => s + (a.dimensions?.[k] ?? 0), 0) / older.length) : 0;
      weaknessTrend[k] = {
        current: currentAvg,
        previous: previousAvg,
        trend: currentAvg > previousAvg ? "improving" : currentAvg < previousAvg ? "declining" : "stable",
      };
    }

    const realTaskTotal = pendingTrainingCount + completedTrainingCount;
    const realTaskCompleted = completedTrainingCount;

    // 求职准备度：能力均分 60% + 训练完成量（10 次封顶）25% + 连续训练（30 天封顶）15%
    const trainingCap = Math.min(completedTrainingCount / 10, 1);
    const streakCap = Math.min(streakDays / 30, 1);
    const readinessScore = Math.round(avgScore * 0.6 + trainingCap * 100 * 0.25 + streakCap * 100 * 0.15);

    // 能力画像：EvidenceChain 聚合五维时间序列（升序）+ SkillProfile 当前值 + 累计提升
    const skillProfileTrend: Record<string, Array<{ date: string; score: number }>> = {};
    for (const ev of evidenceChain) {
      const dim = String(ev.dimension || "").toLowerCase();
      if (!DIMENSION_KEYS.includes(dim as keyof ScoreDimensions)) continue;
      if (!skillProfileTrend[dim]) skillProfileTrend[dim] = [];
      skillProfileTrend[dim].push({ date: ev.createdAt.toISOString().slice(0, 10), score: ev.score });
    }
    for (const k of Object.keys(skillProfileTrend)) skillProfileTrend[k].reverse();

    const skillProfileCurrent: Record<string, { score: number; level: string; evidenceCount: number }> = {};
    for (const sp of skillProfiles) {
      const key = sp.skillKey.toLowerCase();
      if (DIMENSION_KEYS.includes(key as keyof ScoreDimensions)) {
        skillProfileCurrent[key] = { score: sp.score, level: sp.level, evidenceCount: sp.evidenceCount };
      }
    }

    const skillImprovement: Record<string, number> = {};
    for (const k of DIMENSION_KEYS) {
      const trend = skillProfileTrend[k];
      const current = skillProfileCurrent[k]?.score;
      if (trend && trend.length > 0 && current !== undefined) {
        skillImprovement[k] = current - trend[0].score;
      }
    }
    const totalImprovement = DIMENSION_KEYS.reduce((s, k) => s + (skillImprovement[k] ?? 0), 0);

    return NextResponse.json(successResponse({
      source: "server",
      analyses: storedAnalyses,
      avgScore,
      highestScore,
      scoreTrend,
      recentProgress,
      avgDimensions,
      weakDimensions,
      strongDimensions,
      topLossReasons,
      drillCount,
      weeklyCompleted,
      careerGoal: careerGoal
        ? {
            id: careerGoal.id,
            targetRole: careerGoal.targetRole,
            targetCompany: careerGoal.targetCompany,
            targetIndustry: careerGoal.targetIndustry,
            deadline: careerGoal.deadline?.toISOString() ?? null,
            status: careerGoal.status,
            updatedAt: careerGoal.updatedAt.toISOString(),
          }
        : null,
      readinessScore,
      streakDays,
      activeDaysCount,
      taskStates,
      taskProgress: {
        date: todayStart.toISOString(),
        tasksCompleted: caseId !== undefined || realTaskTotal > 0 ? realTaskCompleted : tasksCompleted,
        tasksTotal: caseId !== undefined || realTaskTotal > 0 ? realTaskTotal : 4,
        streakDays,
        activeDaysCount,
        lastActiveAt: summary.lastActiveAt,
      },
      recentSprints,
      recentOutcomes,
      recentDebriefs,
      recentTrainings,
      recommendedNextStep,
      pendingTrainingTasks,
      completedTrainingTasks,
      nextRecommendedTask,
      nextRecommendedTasks,
      weaknessTrend,
      completedTrainingCount,
      skippedTrainingCount,
      pendingTrainingCount,
      skillProfileTrend,
      skillProfileCurrent,
      skillImprovement,
      totalImprovement,
      recentCompletedTrainings,
      trainingEvidenceChain,
      trainingObservations,
      evidenceComparisons,
      skillPractice,
      evidenceCases: evidenceCases.map(({ id, company, role }) => ({ caseId: id, company, role })),
      highFrequencyWeaknesses,
      weaknessImprovement,
      dbCounts: summary.dbCounts,
      hasGeneratedQuestions: Boolean(firstQuestion),
      preparationCases,
      careerStrategy,
      todayCoachAdvice,
      offerReadiness,
    }), { headers: corsHeaders() });
  } catch (err) {
    console.error("Growth profile GET error:", err);
    return NextResponse.json(errorResponse("service_error", "internal_error"), { status: 500, headers: corsHeaders() });
  }
}
