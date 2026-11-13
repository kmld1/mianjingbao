import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { corsHeaders } from "../cors";
import { successResponse, errorResponse } from "@/lib/api-contract";
import { getRequestUserId } from "@/lib/server/auth-service";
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

export async function GET(request: Request) {
  try {
    const userId = await getRequestUserId(request);
    const caseId = new URL(request.url).searchParams.get("caseId")?.trim();
    const selectedCase = caseId ? await prisma.preparationCase.findFirst({ where: { id: caseId, userId }, select: { id: true } }) : null;
    const caseScope = caseId === undefined ? undefined : selectedCase?.id ?? null;
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    const [summary, analyses, trainingPlans] = await Promise.all([
      getTrainingSummary(userId, { caseId: caseScope }),
      caseScope === null ? [] : prisma.analysis.findMany({
        where: { userId, ...(caseScope !== undefined ? { caseId: caseScope } : {}) },
        orderBy: { createdAt: "desc" },
        take: 50,
        select: ANALYSIS_SUMMARY_SELECT,
      }),
      caseScope === null ? [] : prisma.trainingPlan.findMany({
        where: { userId, ...(caseScope !== undefined ? { caseId: caseScope } : {}) },
        orderBy: [{ priority: "desc" }, { createdAt: "desc" }],
        take: 50,
        select: {
          id: true, createdAt: true, title: true, status: true, targetWeakness: true,
          preScore: true, postScore: true, sourceType: true, sourceId: true,
          weaknessDimension: true, taskType: true, difficulty: true, priority: true,
          feedback: true, nextAction: true, completedAt: true, description: true,
          skillKey: true, questionKind: true, questionText: true, sourceObservationId: true,
          rubricKey: true, rubricVersion: true, parentTaskId: true,
        },
      }),
    ]);

    const { taskStates, weeklyCompleted, streakDays, activeDaysCount } = summary;

    const taskTotal = Object.keys(taskStates).length;
    const tasksCompleted = Object.values(taskStates).filter(Boolean).length;

    const pendingTrainingTasks = trainingPlans
      .filter((tp) => tp.status === "pending" || tp.status === "doing")
      .slice(0, 10)
      .map((tp) => ({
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
      }));

    const completedTrainingTasks = trainingPlans
      .filter((tp) => tp.status === "completed")
      .slice(0, 10)
      .map((tp) => ({
        id: tp.id,
        title: tp.title,
        sourceType: tp.sourceType,
        taskType: tp.taskType,
        priority: tp.priority,
        completedAt: tp.completedAt?.toISOString() ?? "",
        postScore: tp.postScore,
        feedback: tp.feedback,
      }));

    const skippedTrainingTasks = trainingPlans
      .filter((tp) => tp.status === "skipped")
      .slice(0, 5)
      .map((tp) => ({
        id: tp.id,
        title: tp.title,
        sourceType: tp.sourceType,
        taskType: tp.taskType,
        feedback: tp.feedback,
      }));

    const priorityOrder: Record<string, number> = { high: 3, medium: 2, low: 1 };
    const todayTasks = [...pendingTrainingTasks]
      .filter((t) => t.status === "doing" || new Date(t.createdAt) >= todayStart)
      .sort((a, b) => (priorityOrder[b.priority] ?? 0) - (priorityOrder[a.priority] ?? 0))
      .slice(0, 3);

    const recommendedNextTasks = [...pendingTrainingTasks]
      .sort((a, b) => (priorityOrder[b.priority] ?? 0) - (priorityOrder[a.priority] ?? 0))
      .slice(0, 3);

    const { total: tpTotal, pending: tpPending, doing: tpDoing, completed: tpCompleted, skipped: tpSkipped } = summary.taskCounts;
    const actionableTotal = tpPending + tpDoing + tpCompleted;

    return NextResponse.json(successResponse({
      source: "server",
      analyses: analyses.map(toStoredAnalysis),
      avgScore: summary.avgScore,
      drillCount: summary.drillCount,
      weeklyCompleted,
      taskProgress: {
        date: todayStart.toISOString(),
        tasksCompleted: caseId !== undefined || actionableTotal > 0 ? tpCompleted : tasksCompleted,
        tasksTotal: caseId !== undefined || actionableTotal > 0 ? actionableTotal : taskTotal,
        streakDays,
        activeDaysCount,
        lastActiveAt: summary.lastActiveAt,
        total: tpTotal,
        pending: tpPending,
        doing: tpDoing,
        completed: tpCompleted,
        skipped: tpSkipped,
        completionRate: tpTotal > 0 ? Math.round((tpCompleted / tpTotal) * 100) : 0,
      },
      streakDays,
      activeDaysCount,
      taskStates,
      pendingTrainingTasks,
      completedTrainingTasks,
      skippedTrainingTasks,
      todayTasks,
      recommendedNextTasks,
      dbCounts: summary.dbCounts,
    }), { headers: corsHeaders() });
  } catch (err) {
    console.error("Training center GET error:", err);
    return NextResponse.json(errorResponse("service_error", "internal_error"), { status: 500, headers: corsHeaders() });
  }
}
