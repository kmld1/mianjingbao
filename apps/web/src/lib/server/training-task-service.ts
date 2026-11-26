/**
 * 训练任务服务门面（re-export 门面，保持原 API 不变）。
 *
 * 拆分结构：
 * - training-task-generator.ts：各来源的任务生成（generateTrainingTasksFromX /
 *   generateNextRoundTasks / generateFollowUpTrainingFromCompletedTask）
 * - training-task-mapper.ts：弱点维度 ↔ 任务类型映射、rubric 维度映射
 * - training-task-dedup.ts：当日去重
 * 本文件保留：任务完成/跳过/反馈更新 + 全量 re-export。
 */
import { prisma } from "../prisma";
import { Prisma, type PrismaClient } from "@/generated/prisma/client";
import { buildEvidenceData, type EvidenceProvenance } from "./evidence-chain-service";
import { incrementSkillProfile } from "./skill-profile-service";
import { captureTrainingReport } from "./report-service";

export {
  generateTrainingTasksFromAnalysis,
  generateTrainingTasksFromMockInterview,
  generateTrainingTasksFromSprint,
  generateTrainingTasksFromOutcome,
  generateTrainingTasksFromRejectionDebrief,
  generateTrainingTasksFromRoleTask,
  generateNextRoundTasks,
  generateFollowUpTrainingFromCompletedTask,
} from "./training-task-generator";

export { isDuplicateToday } from "./training-task-dedup";

export {
  WEAKNESS_TO_TASK_TYPE,
  TECHNICAL_KEYWORDS,
  TECHNICAL_DRILL_TYPES,
  TECHNICAL_LOSS_PATTERNS,
  mapWeaknessToTaskType,
  classifyDrillToTaskType,
  classifyLossReasonToTaskType,
  mapWeaknessToDifficulty,
  mapWeaknessToPriority,
  mapWeaknessToTaskTypeForNextRound,
  RUBRIC_FOLLOW_UP_MAP,
} from "./training-task-mapper";

/**
 * 全量统计只读取日期、类型、分数和计数；详细列表仍由调用方保留最近记录窗口。
 * 周统计沿用滚动7天，活动日/连续天沿用UTC，当日任务沿用本机自然日。
 * 完成次数记录已发生的练习；长期能力证据是否有效仍由独立的active记忆查询决定。
 */
export async function getTrainingSummary(userId: string, opts: { caseId?: string | null; now?: Date } = {}) {
  const now = opts.now ?? new Date();
  const todayStart = new Date(now);
  todayStart.setHours(0, 0, 0, 0);
  const weekStart = now.getTime() - 7 * 86_400_000;
  const caseId = opts.caseId;
  const caseFilter = caseId === undefined ? Prisma.empty : Prisma.sql`AND "caseId" = ${caseId}`;
  const historyFilter = caseId === undefined ? Prisma.empty : Prisma.sql`AND (
    "analysisId" IN (SELECT "id" FROM "Analysis" WHERE "userId" = ${userId} AND "caseId" = ${caseId}) OR
    "id" IN (SELECT "historyRecordId" FROM "InterviewSession" WHERE "userId" = ${userId} AND "caseId" = ${caseId})
  )`;
  const sourceFilter = (sourceType: string) => caseId === undefined ? Prisma.empty : Prisma.sql`AND "id" IN (
    SELECT "sourceId" FROM "TrainingPlan" WHERE "userId" = ${userId} AND "caseId" = ${caseId} AND "sourceType" = ${sourceType}
  )`;
  type ActivityDay = { source: string; kind: string; day: string; total: number | bigint; weekly: number | bigint; today: number | bigint; latest: number | bigint };
  const [days, taskGroups, analysisStats] = await Promise.all([
    caseId === null ? [] : prisma.$queryRaw<ActivityDay[]>(Prisma.sql`
      WITH entries AS (
        SELECT 'historyRecords' AS source, "type" AS kind, "createdAt" FROM "HistoryRecord" WHERE "userId" = ${userId} ${historyFilter}
        UNION ALL SELECT 'analyses', 'analysis', "createdAt" FROM "Analysis" WHERE "userId" = ${userId} ${caseFilter}
        UNION ALL SELECT 'sprintPlans', 'sprint', "createdAt" FROM "SprintPlan" WHERE "userId" = ${userId} ${sourceFilter("sprint")}
        UNION ALL SELECT 'interviewOutcomes', 'outcome', "createdAt" FROM "InterviewOutcome" WHERE "userId" = ${userId} ${sourceFilter("interview_outcome")}
        UNION ALL SELECT 'failureDebriefs', 'debrief', "createdAt" FROM "FailureDebrief" WHERE "userId" = ${userId} ${sourceFilter("failure_debrief")}
      ), timestamps AS (
        SELECT source, kind, CASE WHEN typeof("createdAt") IN ('integer', 'real') THEN "createdAt"
          ELSE CAST(ROUND((julianday("createdAt") - 2440587.5) * 86400000) AS INTEGER) END AS occurredAt FROM entries
      )
      SELECT source, kind, strftime('%Y-%m-%d', occurredAt / 1000.0, 'unixepoch') AS day,
        COUNT(*) AS total, SUM(CASE WHEN occurredAt >= ${weekStart} THEN 1 ELSE 0 END) AS weekly,
        MAX(CASE WHEN occurredAt >= ${todayStart.getTime()} THEN 1 ELSE 0 END) AS today, MAX(occurredAt) AS latest
      FROM timestamps GROUP BY source, kind, day
    `),
    caseId === null ? [] : prisma.trainingPlan.groupBy({
      by: ["status", "weaknessDimension"], where: { userId, ...(caseId !== undefined ? { caseId } : {}) }, _count: { _all: true },
    }),
    caseId === null ? null : prisma.analysis.aggregate({
      where: { userId, ...(caseId !== undefined ? { caseId } : {}) },
      _avg: { overallScore: true, logic: true, expression: true, professionalism: true, structure: true, depth: true },
      _max: { overallScore: true },
    }),
  ]);
  const dbCounts = { historyRecords: 0, analyses: 0, sprintPlans: 0, interviewOutcomes: 0, failureDebriefs: 0, trainingPlans: 0 };
  const taskCounts = { pending: 0, doing: 0, completed: 0, skipped: 0, total: 0 };
  const weaknessCounts = new Map<string, number>();
  for (const group of taskGroups) {
    const count = group._count._all;
    if (group.status in taskCounts && group.status !== "total") taskCounts[group.status as keyof typeof taskCounts] += count;
    taskCounts.total += count;
    if (group.weaknessDimension) weaknessCounts.set(group.weaknessDimension, (weaknessCounts.get(group.weaknessDimension) ?? 0) + count);
  }
  dbCounts.trainingPlans = taskCounts.total;
  const taskStates = { analyze: false, mockInterview: false, sprint: false, outcome: false };
  const activeDates = new Set<string>();
  let weeklyCompleted = 0;
  let drillCount = 0;
  let lastActiveAt = 0;
  for (const day of days) {
    dbCounts[day.source as keyof typeof dbCounts] += Number(day.total);
    const activeHistory = day.source === "historyRecords" && ["mock_interview", "rejection_debrief"].includes(day.kind);
    const activeSource = ["analyses", "sprintPlans", "interviewOutcomes"].includes(day.source) || activeHistory;
    if (activeSource) {
      if (day.day) activeDates.add(day.day);
      weeklyCompleted += Number(day.weekly);
      lastActiveAt = Math.max(lastActiveAt, Number(day.latest));
    }
    if (day.source === "sprintPlans" || (day.source === "historyRecords" && day.kind === "mock_interview")) drillCount += Number(day.total);
    if (Number(day.today)) {
      if (day.source === "analyses" || (day.source === "historyRecords" && day.kind === "analysis")) taskStates.analyze = true;
      if (day.source === "historyRecords" && day.kind === "mock_interview") taskStates.mockInterview = true;
      if (day.source === "sprintPlans" || (day.source === "historyRecords" && day.kind === "sprint")) taskStates.sprint = true;
      if (day.source === "interviewOutcomes" || (day.source === "historyRecords" && ["outcomes", "rejection_debrief"].includes(day.kind))) taskStates.outcome = true;
    }
  }
  // 沿用资料库活动日的 UTC 口径，一次聚合覆盖全部日期，无逐日查询。
  const today = now.toISOString().slice(0, 10);
  let current = new Date(`${today}T00:00:00Z`).getTime();
  if (!activeDates.has(today)) current -= 86_400_000;
  let streakDays = 0;
  while (activeDates.has(new Date(current).toISOString().slice(0, 10))) { streakDays += 1; current -= 86_400_000; }
  const average = analysisStats?._avg;
  return {
    dbCounts, taskCounts, taskStates, weeklyCompleted, drillCount, streakDays, activeDaysCount: activeDates.size,
    highFrequencyWeaknesses: [...weaknessCounts].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([weakness, count]) => ({ weakness, count })),
    lastActiveAt: lastActiveAt ? new Date(lastActiveAt).toISOString() : "",
    avgScore: Math.round(average?.overallScore ?? 0), highestScore: analysisStats?._max.overallScore ?? 0,
    avgDimensions: {
      logic: Math.round(average?.logic ?? 0), expression: Math.round(average?.expression ?? 0),
      professionalism: Math.round(average?.professionalism ?? 0), structure: Math.round(average?.structure ?? 0), depth: Math.round(average?.depth ?? 0),
    },
  };
}

export async function completeTrainingTask(
  userId: string,
  taskId: string,
  data: { score?: number; feedback?: string; nextAction?: string; provenance?: EvidenceProvenance }
) {
  const updateData: {
    status: string;
    completedAt: Date;
    feedback: string;
    nextAction: string;
    postScore?: number;
  } = {
    status: "completed",
    completedAt: new Date(),
    feedback: data.feedback ?? "用户已完成该训练任务",
    nextAction: data.nextAction ?? "继续完成下一项高优先级训练",
  };
  if (data.score !== undefined) updateData.postScore = data.score;

  const updated = await prisma.$transaction(async (tx) => {
    const changed = await tx.trainingPlan.updateMany({
      where: { id: taskId, userId, status: { in: ["pending", "doing"] } },
      data: updateData,
    });
    if (changed.count === 0) return null;
    const task = await tx.trainingPlan.findUniqueOrThrow({ where: { id: taskId } });

    await tx.eventLog.create({
      data: {
        event: "training_task_completed",
        meta: JSON.stringify({ taskId, caseId: task.caseId, taskType: task.taskType, weaknessDimension: task.weaknessDimension, score: data.score }),
        userId,
      },
    });

    if (data.score !== undefined) {
      const dimension = task.weaknessDimension || task.taskType || "general";
      await tx.evidenceChain.create({
        data: buildEvidenceData({
          userId,
          taskId: task.id,
          caseId: task.caseId ?? undefined,
          dimension,
          score: data.score,
          feedback: updateData.feedback,
          improvement: updateData.nextAction,
          ...data.provenance,
        }),
      });
      await incrementSkillProfile(tx, userId, dimension, data.score);
    }

    if (task.caseId) await updateCaseAfterTraining(tx, userId, task.caseId);
    return task;
  });
  if (!updated) return null;
  const report = await captureTrainingReport(userId, taskId);

  return { ...updated, reportId: report?.id ?? null };
}

async function updateCaseAfterTraining(client: Pick<PrismaClient, "trainingPlan" | "preparationCase">, userId: string, caseId: string) {
  const nextTask = await client.trainingPlan.findFirst({
    where: { userId, caseId, status: { in: ["pending", "doing"] } },
    orderBy: [{ priority: "desc" }, { createdAt: "asc" }],
    select: { id: true },
  });
  await client.preparationCase.updateMany({
    where: { id: caseId, userId },
    data: { currentTaskId: nextTask?.id || "", currentStage: nextTask ? "training" : "growth", status: "active" },
  });
}

class DuplicateScoreOperationError extends Error {}
export class DeletedTrainingObservationError extends Error {}

/** 首次观察作为进步基线。对同一答案的重评只更新任务的最新反馈。 */
export async function saveTrainingAttemptScore(
  userId: string,
  taskId: string,
  data: {
    score: number;
    feedback: string;
    nextAction: string;
    questionFingerprint: string;
    attemptFingerprint: string;
    allowCompleted: boolean;
    operationId?: string;
    requestFingerprint: string;
    operationResult: Record<string, unknown>;
    provenance?: EvidenceProvenance;
  },
) {
  const result = await prisma.$transaction(async (tx) => {
    const scoreFields = {
      postScore: data.score,
      feedback: data.feedback,
      nextAction: data.nextAction,
      ...(data.provenance?.rubricKey ? { rubricKey: data.provenance.rubricKey } : {}),
      ...(data.provenance?.rubricVersion ? { rubricVersion: data.provenance.rubricVersion } : {}),
    };
    const completed = await tx.trainingPlan.updateMany({
      where: { id: taskId, userId, status: { in: ["pending", "doing"] } },
      data: { ...scoreFields, status: "completed", completedAt: new Date() },
    });
    const firstCompletion = completed.count === 1;
    if (data.operationId && await tx.eventLog.findUnique({ where: { id: data.operationId }, select: { id: true } })) {
      throw new DuplicateScoreOperationError();
    }
    const task = await tx.trainingPlan.findFirst({ where: { id: taskId, userId, status: "completed" } });
    if (!task || (!firstCompletion && !data.allowCompleted)) return null;

    const existing = await tx.evidenceChain.findUnique({
      where: { userId_taskId_attemptFingerprint: { userId, taskId, attemptFingerprint: data.attemptFingerprint } },
    });
    if (existing?.memoryStatus === "deleted" || (task.skillKey && await tx.evidenceChain.findFirst({
      where: { userId, caseId: task.caseId ?? "", dimension: task.skillKey, attemptFingerprint: data.attemptFingerprint, memoryStatus: "deleted" },
      select: { id: true },
    }))) throw new DeletedTrainingObservationError();
    const updated = firstCompletion ? task : await tx.trainingPlan.update({ where: { id: taskId }, data: scoreFields });
    let evidence = existing;
    if (!evidence) {
      const previousAnswers = await tx.evidenceChain.findMany({
        where: { userId, taskId, attemptFingerprint: { not: null } },
        select: { questionFingerprint: true },
      });
      const hasSameQuestion = previousAnswers.some(({ questionFingerprint }) => questionFingerprint === data.questionFingerprint);
      const attemptKind =
        task.questionKind === "transfer"
          ? "transfer"
          : task.questionKind === "revision"
            ? "revision"
            : hasSameQuestion
              ? "revision"
              : previousAnswers.length > 0
                ? "transfer"
                : "initial";
      const dimension = task.weaknessDimension || task.taskType || "general";
      evidence = await tx.evidenceChain.create({
        data: {
          ...buildEvidenceData({
            userId,
            taskId,
            caseId: task.caseId ?? undefined,
            dimension,
            score: data.score,
            feedback: data.feedback,
            improvement: data.nextAction,
            ...data.provenance,
          }),
          questionFingerprint: data.questionFingerprint,
          attemptFingerprint: data.attemptFingerprint,
          attemptKind,
        },
      });
      await incrementSkillProfile(tx, userId, dimension, data.score);
    }
    const attempt = { attemptId: evidence.id, attemptKind: evidence.attemptKind, rescored: Boolean(existing) };
    const eventMeta = {
      taskId, caseId: task.caseId, taskType: task.taskType, weaknessDimension: task.weaknessDimension,
      score: data.score, attemptId: evidence.id, attemptKind: evidence.attemptKind,
      ...(data.operationId ? {
        requestFingerprint: data.requestFingerprint,
        result: { ...data.operationResult, ...attempt, task: updated, followUpTask: null, followUpReason: "" },
      } : {}),
    };
    if (firstCompletion || !existing || data.operationId) {
      await tx.eventLog.create({
        data: {
          id: data.operationId,
          event: firstCompletion ? "training_task_completed" : existing ? "training_task_rescored" : "training_task_answered",
          meta: JSON.stringify(eventMeta),
          userId,
        },
      });
    }
    if (firstCompletion && task.caseId) await updateCaseAfterTraining(tx, userId, task.caseId);
    return { task: updated, ...attempt, firstCompletion, eventMeta };
  }).catch((error: unknown) => {
    if (error instanceof DuplicateScoreOperationError) return null;
    throw error;
  });
  if (result) {
    const report = await captureTrainingReport(userId, taskId, result.attemptId);
    return { ...result, reportId: report?.id ?? null };
  }
  return result;
}

export async function skipTrainingTask(
  userId: string,
  taskId: string,
  data: { feedback?: string }
) {
  return prisma.$transaction(async (tx) => {
    const changed = await tx.trainingPlan.updateMany({
      where: { id: taskId, userId, status: { in: ["pending", "doing"] } },
      data: { status: "skipped", feedback: data.feedback ?? "用户跳过该训练任务" },
    });
    if (changed.count === 0) return null;
    const task = await tx.trainingPlan.findUniqueOrThrow({ where: { id: taskId } });
    await tx.eventLog.create({
      data: {
        event: "training_task_skipped",
        meta: JSON.stringify({ taskId, taskType: task.taskType, weaknessDimension: task.weaknessDimension }),
        userId,
      },
    });
    return task;
  });
}

export async function updateTrainingTaskFeedback(
  userId: string,
  taskId: string,
  data: { score?: number; feedback?: string; nextAction?: string }
) {
  const task = await prisma.trainingPlan.findFirst({ where: { id: taskId, userId } });
  if (!task) return null;

  const updateData: Record<string, unknown> = {};
  if (data.score !== undefined) updateData.postScore = data.score;
  if (data.feedback !== undefined) updateData.feedback = data.feedback;
  if (data.nextAction !== undefined) updateData.nextAction = data.nextAction;

  if (Object.keys(updateData).length === 0) return task;

  return prisma.trainingPlan.update({
    where: { id: taskId },
    data: updateData,
  });
}
