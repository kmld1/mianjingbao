import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { corsHeaders } from "../cors";
import { successResponse, errorResponse } from "@/lib/api-contract";
import { getRequestUserId } from "@/lib/server/auth-service";
import { completeTrainingTask, skipTrainingTask, updateTrainingTaskFeedback, generateNextRoundTasks } from "@/lib/server/training-task-service";
import { createRevisionTask, createTransferTask } from "@/lib/server/training-skill-service";
import { getFeedbackField, getScoreSource, parseFollowUpMeta } from "@/lib/server/training-data-parser";
import { getTrainingRubric } from "@/lib/server/training-rubrics";

function enrichTask(task: Record<string, unknown>) {
  const feedback = task.feedback as string | null | undefined;
  const nextAction = task.nextAction as string | null | undefined;
  const enriched: Record<string, unknown> = {
    ...task,
    scoreSource: getScoreSource(feedback, nextAction),
    evidence: getFeedbackField(feedback, "evidence"),
    reviewerNote: getFeedbackField(feedback, "reviewerNote"),
    completionLevel: getFeedbackField(feedback, "completionLevel"),
    difficultyFelt: getFeedbackField(feedback, "difficultyFelt"),
    isFollowUp: false,
    followUpFromTaskId: "",
    followUpLowDimension: "",
    followUpLowScore: 0,
    followUpReason: "",
    followUpRecommendedTaskType: "",
  };
  if (task.sourceType === "follow_up" && task.description) {
    const meta = parseFollowUpMeta(task.description as string);
    if (meta) {
      enriched.isFollowUp = true;
      enriched.followUpFromTaskId = meta.followUpFromTaskId;
      enriched.followUpLowDimension = meta.followUpLowDimension;
      enriched.followUpLowScore = meta.followUpLowScore;
      enriched.followUpReason = meta.followUpReason;
      enriched.followUpRecommendedTaskType = meta.followUpRecommendedTaskType;
    }
  }
  return enriched;
}

const TARGET_ROUTE_BY_TASK_TYPE: Record<string, string> = {
  project_deep_dive: "/mock-interview",
  star_rewrite: "/mock-interview",
  pressure_mock: "/mock-interview",
  technical_explain: "/mock-interview",
  risk_fix: "/mock-interview",
  next_round_preparation: "/mock-interview",
  motivation_answer: "/mock-interview",
};

function buildTaskStartContext(task: {
  id: string;
  sourceType: string;
  sourceId: string;
  weaknessDimension: string;
  targetWeakness: string;
  taskType: string;
  title: string;
  description: string;
  difficulty: string;
  priority: string;
  status: string;
  preScore: number;
  postScore: number;
  feedback: string;
  nextAction: string;
  caseId?: string | null;
  skillKey?: string;
  questionKind?: string;
  questionText?: string;
  sourceObservationId?: string;
  rubricKey?: string;
  rubricVersion?: string;
  parentTaskId?: string;
}) {
  const targetRoute = TARGET_ROUTE_BY_TASK_TYPE[task.taskType] ?? "/mock-interview";
  const targetQuery = {
    taskId: task.id,
    ...(task.caseId ? { caseId: task.caseId } : {}),
    sourceType: task.sourceType,
    sourceId: task.sourceId,
    weaknessDimension: task.weaknessDimension,
    taskType: task.taskType,
  };

  const followUpMeta = task.sourceType === "follow_up" ? parseFollowUpMeta(task.description) : null;

  return {
    id: task.id,
    taskId: task.id,
    caseId: task.caseId || "",
    sourceType: task.sourceType,
    sourceId: task.sourceId,
    weaknessDimension: task.weaknessDimension,
    targetWeakness: task.targetWeakness,
    taskType: task.taskType,
    title: task.title,
    description: task.description,
    difficulty: task.difficulty,
    priority: task.priority,
    status: task.status,
    preScore: task.preScore,
    postScore: task.postScore,
    feedback: task.feedback,
    nextAction: task.nextAction,
    targetRoute,
    targetQuery,
    skillKey: task.skillKey ?? "",
    questionKind: task.questionKind ?? "",
    questionText: task.questionText ?? "",
    sourceObservationId: task.sourceObservationId ?? "",
    rubricKey: task.rubricKey ?? "",
    rubricVersion: task.rubricVersion ?? "",
    parentTaskId: task.parentTaskId ?? "",
    scoringRubric: getTrainingRubric(task.taskType, task.rubricKey).criteria,
    ...(followUpMeta ? {
      isFollowUp: true,
      followUpFromTaskId: followUpMeta.followUpFromTaskId,
      followUpLowDimension: followUpMeta.followUpLowDimension,
      followUpLowScore: followUpMeta.followUpLowScore,
      followUpReason: followUpMeta.followUpReason,
      followUpRecommendedTaskType: followUpMeta.followUpRecommendedTaskType,
    } : {}),
  };
}

function parseSelfAssessment(body: Record<string, unknown>) {
  const completionLevel = typeof body.completionLevel === "number" ? body.completionLevel : NaN;
  const difficultyFelt = typeof body.difficultyFelt === "string" ? body.difficultyFelt : "";
  const evidence = typeof body.evidence === "string" ? body.evidence.trim() : "";
  const selfScore = typeof body.selfScore === "number" ? body.selfScore : NaN;
  const nextAction = typeof body.nextAction === "string" ? body.nextAction.trim() : "";

  if (!Number.isInteger(completionLevel) || completionLevel < 1 || completionLevel > 5) {
    return { error: "invalid_completion_level" as const };
  }
  if (!["easy", "medium", "hard"].includes(difficultyFelt)) {
    return { error: "invalid_difficulty_felt" as const };
  }
  if (evidence.length < 10) {
    return { error: "invalid_evidence" as const };
  }
  if (!Number.isFinite(selfScore) || selfScore < 0 || selfScore > 100) {
    return { error: "invalid_self_score" as const };
  }
  if (nextAction.length < 2) {
    return { error: "invalid_next_action" as const };
  }

  return {
    data: {
      completionLevel,
      difficultyFelt,
      evidence: evidence.slice(0, 500),
      selfScore: Math.round(selfScore),
      nextAction: nextAction.slice(0, 500),
    },
  };
}

export async function GET(request: Request) {
  try {
    const userId = await getRequestUserId(request);
    if (!userId) {
      return NextResponse.json(errorResponse("unauthorized", "unauthorized"), { status: 401, headers: corsHeaders() });
    }

    const { searchParams } = new URL(request.url);
    const statusFilter = searchParams.get("status");
    const limit = Math.min(parseInt(searchParams.get("limit") ?? "50"), 100);
    const sourceType = searchParams.get("sourceType");
    const taskType = searchParams.get("taskType");
    const id = searchParams.get("id");

    if (id) {
      const task = await prisma.trainingPlan.findFirst({ where: { id, userId } });
      if (!task) {
        return NextResponse.json(errorResponse("task not found", "not_found"), { status: 404, headers: corsHeaders() });
      }
      return NextResponse.json(successResponse(buildTaskStartContext(task)), { headers: corsHeaders() });
    }

    const where: Record<string, unknown> = { userId };
    if (statusFilter) where.status = statusFilter;
    if (sourceType) where.sourceType = sourceType;
    if (taskType) where.taskType = taskType;

    const [pendingTasks, completedTasks, skippedTasks, doingTasks] = await Promise.all([
      prisma.trainingPlan.findMany({ where: { ...where, status: "pending" }, orderBy: [{ createdAt: "desc" }], take: limit }),
      prisma.trainingPlan.findMany({ where: { ...where, status: "completed" }, orderBy: { completedAt: "desc" }, take: limit }),
      prisma.trainingPlan.findMany({ where: { ...where, status: "skipped" }, orderBy: { updatedAt: "desc" }, take: limit }),
      prisma.trainingPlan.findMany({ where: { ...where, status: "doing" }, orderBy: [{ createdAt: "desc" }], take: limit }),
    ]);

    const priorityOrder: Record<string, number> = { high: 3, medium: 2, low: 1 };

    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    const todayTasks = [...doingTasks, ...pendingTasks]
      .filter((t) => t.createdAt >= todayStart || t.status === "doing")
      .sort((a, b) => (priorityOrder[b.priority] ?? 0) - (priorityOrder[a.priority] ?? 0))
      .slice(0, 3);

    const recommendedNextTasks = [...pendingTasks]
      .sort((a, b) => (priorityOrder[b.priority] ?? 0) - (priorityOrder[a.priority] ?? 0))
      .slice(0, 3);

    const total = pendingTasks.length + completedTasks.length + skippedTasks.length + doingTasks.length;
    const taskProgress = {
      total,
      pending: pendingTasks.length,
      doing: doingTasks.length,
      completed: completedTasks.length,
      skipped: skippedTasks.length,
      completionRate: total > 0 ? Math.round((completedTasks.length / total) * 100) : 0,
    };

    return NextResponse.json(successResponse({
      pendingTasks: pendingTasks.map((t) => enrichTask(t as unknown as Record<string, unknown>)),
      completedTasks: completedTasks.map((t) => enrichTask(t as unknown as Record<string, unknown>)),
      skippedTasks: skippedTasks.map((t) => enrichTask(t as unknown as Record<string, unknown>)),
      todayTasks: todayTasks.map((t) => enrichTask(t as unknown as Record<string, unknown>)),
      recommendedNextTasks: recommendedNextTasks.map((t) => enrichTask(t as unknown as Record<string, unknown>)),
      taskProgress,
    }), { headers: corsHeaders() });
  } catch (err) {
    console.error("[training-tasks GET] error", err instanceof Error ? err.message : String(err));
    return NextResponse.json(errorResponse("service_error", "internal_error"), { status: 500, headers: corsHeaders() });
  }
}

export async function PATCH(request: Request) {
  try {
    const userId = await getRequestUserId(request);
    if (!userId) {
      return NextResponse.json(errorResponse("unauthorized", "unauthorized"), { status: 401, headers: corsHeaders() });
    }

    const body = await request.json();
    const { id, action, score, feedback, nextAction } = body;

    if (action === "create_transfer" || action === "create_revision") {
      const taskId = typeof body.id === "string" ? body.id : "";
      if (!taskId) {
        return NextResponse.json(errorResponse("id is required", "validation_error"), { status: 400, headers: corsHeaders() });
      }
      const created = action === "create_transfer"
        ? await createTransferTask(userId, taskId)
        : await createRevisionTask(userId, taskId);
      if (!created) {
        return NextResponse.json(errorResponse("task not found or not a skill practice", "not_found"), { status: 404, headers: corsHeaders() });
      }
      return NextResponse.json(successResponse(buildTaskStartContext(created)), { headers: corsHeaders() });
    }

    if (action === "generate_next_round") {
      const caseId = typeof body.caseId === "string" ? body.caseId.trim() : "";
      if (!caseId) {
        return NextResponse.json(errorResponse("caseId is required for generate_next_round", "validation_error"), { status: 400, headers: corsHeaders() });
      }
      const result = await generateNextRoundTasks(userId, caseId);
      if (!result.success) {
        return NextResponse.json(errorResponse(result.error || "generation_failed", result.error === "case_not_found" ? "not_found" : "validation_error"), { status: result.error === "case_not_found" ? 404 : 400, headers: corsHeaders() });
      }
      return NextResponse.json(successResponse({ createdCount: result.createdCount, tasks: result.tasks }), { headers: corsHeaders() });
    }

    if (!id || !action) {
      return NextResponse.json(errorResponse("id and action are required", "validation_error"), { status: 400, headers: corsHeaders() });
    }

    const validActions = ["start", "complete", "skip", "feedback", "manual_score", "generate_next_round", "create_transfer", "create_revision"];
    if (!validActions.includes(action)) {
      return NextResponse.json(errorResponse("invalid action", "validation_error"), { status: 400, headers: corsHeaders() });
    }

    const clampedScore = typeof score === "number" ? Math.max(0, Math.min(100, Math.round(score))) : undefined;
    const trimmedFeedback = typeof feedback === "string" ? feedback.slice(0, 500) : undefined;
    const trimmedNextAction = typeof nextAction === "string" ? nextAction.slice(0, 500) : undefined;

    if (action === "start") {
      const task = await prisma.trainingPlan.findFirst({ where: { id, userId } });
      if (!task) {
        return NextResponse.json(errorResponse("task not found", "not_found"), { status: 404, headers: corsHeaders() });
      }
      if (task.status !== "pending" && task.status !== "doing") {
        return NextResponse.json(errorResponse("task already started", "validation_error"), { status: 400, headers: corsHeaders() });
      }
      const updated = task.status === "doing" ? task : await prisma.trainingPlan.update({ where: { id }, data: { status: "doing" } });
      if (updated.caseId) {
        await prisma.preparationCase.update({
          where: { id: updated.caseId },
          data: {
            currentTaskId: updated.id,
            currentStage: "training",
            status: "active",
          },
        }).catch(() => {});
      }
      return NextResponse.json(successResponse(buildTaskStartContext(updated)), { headers: corsHeaders() });
    }

    if (action === "complete") {
      const task = await prisma.trainingPlan.findFirst({ where: { id, userId } });
      if (!task) {
        return NextResponse.json(errorResponse("task not found", "not_found"), { status: 404, headers: corsHeaders() });
      }
      if (task.status === "completed") {
        return NextResponse.json(errorResponse("task already completed", "validation_error"), { status: 400, headers: corsHeaders() });
      }
      if (task.status === "skipped") {
        return NextResponse.json(errorResponse("task already skipped", "validation_error"), { status: 400, headers: corsHeaders() });
      }
      const parsedAssessment = parseSelfAssessment(body as Record<string, unknown>);
      if ("error" in parsedAssessment) {
        return NextResponse.json(errorResponse(parsedAssessment.error || "invalid_self_assessment", "validation_error"), { status: 400, headers: corsHeaders() });
      }
      const assessmentFeedback = [
        "scoreSource:self_reported",
        `completionLevel:${parsedAssessment.data.completionLevel}`,
        `difficultyFelt:${parsedAssessment.data.difficultyFelt}`,
        `evidence:${parsedAssessment.data.evidence}`,
      ].join("\n");
      const updated = await completeTrainingTask(userId, id, {
        score: parsedAssessment.data.selfScore,
        feedback: assessmentFeedback,
        nextAction: parsedAssessment.data.nextAction,
        provenance: { sourceKind: "training_attempt", scoreSource: "self_reported" },
      });
      if (!updated) return NextResponse.json(errorResponse("task already resolved", "conflict"), { status: 409, headers: corsHeaders() });
      return NextResponse.json(successResponse({ ...updated, followUpTask: null, followUpReason: "self_reported_no_auto_follow_up" }), { headers: corsHeaders() });
    }

    if (action === "skip") {
      const task = await prisma.trainingPlan.findFirst({ where: { id, userId } });
      if (!task) {
        return NextResponse.json(errorResponse("task not found", "not_found"), { status: 404, headers: corsHeaders() });
      }
      if (task.status === "completed" || task.status === "skipped") {
        return NextResponse.json(errorResponse("task already resolved", "validation_error"), { status: 400, headers: corsHeaders() });
      }
      const updated = await skipTrainingTask(userId, id, { feedback: trimmedFeedback });
      if (!updated) return NextResponse.json(errorResponse("task already resolved", "conflict"), { status: 409, headers: corsHeaders() });
      return NextResponse.json(successResponse(updated), { headers: corsHeaders() });
    }

    if (action === "feedback") {
      const updated = await updateTrainingTaskFeedback(userId, id, { score: clampedScore, feedback: trimmedFeedback, nextAction: trimmedNextAction });
      if (!updated) {
        return NextResponse.json(errorResponse("task not found", "not_found"), { status: 404, headers: corsHeaders() });
      }
      return NextResponse.json(successResponse(updated), { headers: corsHeaders() });
    }

    if (action === "manual_score") {
      const task = await prisma.trainingPlan.findFirst({ where: { id, userId } });
      if (!task) {
        return NextResponse.json(errorResponse("task not found", "not_found"), { status: 404, headers: corsHeaders() });
      }
      if (task.status === "completed") {
        return NextResponse.json(errorResponse("task already completed", "validation_error"), { status: 400, headers: corsHeaders() });
      }
      if (task.status === "skipped") {
        return NextResponse.json(errorResponse("task already skipped", "validation_error"), { status: 400, headers: corsHeaders() });
      }
      const manualScore = typeof body.manualScore === "number" ? body.manualScore : NaN;
      const evidence = typeof body.evidence === "string" ? body.evidence.trim() : "";
      const manualNextAction = typeof body.nextAction === "string" ? body.nextAction.trim() : "";
      const reviewerNote = typeof body.reviewerNote === "string" ? body.reviewerNote.trim() : "";

      if (!Number.isFinite(manualScore) || manualScore < 0 || manualScore > 100) {
        return NextResponse.json(errorResponse("invalid_manual_score", "validation_error"), { status: 400, headers: corsHeaders() });
      }
      if (evidence.length < 10) {
        return NextResponse.json(errorResponse("invalid_evidence", "validation_error"), { status: 400, headers: corsHeaders() });
      }
      if (manualNextAction.length < 2) {
        return NextResponse.json(errorResponse("invalid_next_action", "validation_error"), { status: 400, headers: corsHeaders() });
      }

      const manualFeedback = [
        "scoreSource:manual",
        `evidence:${evidence.slice(0, 500)}`,
        ...(reviewerNote ? [`reviewerNote:${reviewerNote.slice(0, 500)}`] : []),
      ].join("\n");

      const updated = await completeTrainingTask(userId, id, {
        score: Math.round(manualScore),
        feedback: manualFeedback,
        nextAction: manualNextAction.slice(0, 500),
        provenance: { sourceKind: "training_attempt", scoreSource: "manual" },
      });
      if (!updated) return NextResponse.json(errorResponse("task already resolved", "conflict"), { status: 409, headers: corsHeaders() });
      return NextResponse.json(successResponse({ ...updated, followUpTask: null, followUpReason: "manual_no_auto_follow_up" }), { headers: corsHeaders() });
    }

    return NextResponse.json(errorResponse("invalid action", "validation_error"), { status: 400, headers: corsHeaders() });
  } catch (err) {
    console.error("[training-tasks PATCH] error", err instanceof Error ? err.message : String(err));
    return NextResponse.json(errorResponse("service_error", "internal_error"), { status: 500, headers: corsHeaders() });
  }
}

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: corsHeaders() });
}
