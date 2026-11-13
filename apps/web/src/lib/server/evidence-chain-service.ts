/**
 * 证据链服务（EvidenceChain）：结构化沉淀训练评分证据。
 *
 * - 写：任务完成（AI 评分 / manual / 自评）时经 training-task-service 统一调用
 * - 读：growth-profile 等优先读 EvidenceChain，旧数据回退 feedback 文本协议
 * - 回填：scripts/backfill-evidence-chain（只读、幂等、可重跑）
 */
import { prisma } from "../prisma";
import { getFeedbackField } from "./training-data-parser";

export type EvidenceSourceKind = "training_attempt" | "interview_session";
export type EvidenceScoreSource = "ai_scored" | "manual" | "self_reported";

/** 可空的出处字段：旧记录不猜测、不回填。 */
export interface EvidenceProvenance {
  sourceKind?: EvidenceSourceKind;
  scoreSource?: EvidenceScoreSource;
  rubricKey?: string | null;
  rubricVersion?: string | null;
  rubricBreakdownJson?: string | null;
  questionText?: string | null;
  answerExcerpt?: string | null;
  questionDifficulty?: string | null;
  scorerProviderId?: string | null;
  scorerModel?: string | null;
}

export interface EvidenceInput extends EvidenceProvenance {
  userId: string;
  taskId: string;
  caseId?: string;
  dimension: string;
  score: number;
  feedback: string;
  improvement?: string;
}

export function buildEvidenceData(input: EvidenceInput) {
  return {
    userId: input.userId,
    taskId: input.taskId,
    caseId: input.caseId ?? "",
    dimension: input.dimension,
    score: input.score,
    evidence: getFeedbackField(input.feedback, "evidence") || input.feedback.slice(0, 200),
    feedback: input.feedback.slice(0, 2000),
    improvement: (input.improvement ?? "").slice(0, 500),
    sourceKind: input.sourceKind ?? null,
    scoreSource: input.scoreSource ?? null,
    rubricKey: input.rubricKey ?? null,
    rubricVersion: input.rubricVersion ?? null,
    rubricBreakdownJson: input.rubricBreakdownJson ?? null,
    questionText: input.questionText ?? null,
    answerExcerpt: input.answerExcerpt ?? null,
    questionDifficulty: input.questionDifficulty ?? null,
    scorerProviderId: input.scorerProviderId ?? null,
    scorerModel: input.scorerModel ?? null,
  };
}

export async function recordEvidence(input: EvidenceInput): Promise<void> {
  try {
    await prisma.evidenceChain.create({ data: buildEvidenceData(input) });
  } catch (err) {
    console.error("[recordEvidence] failed", err instanceof Error ? err.message : String(err));
  }
}

export async function getEvidenceChain(
  userId: string,
  opts: { caseId?: string; dimension?: string; limit?: number } = {},
): Promise<Array<{ id: string; createdAt: Date; taskId: string; caseId: string; dimension: string; score: number; evidence: string; feedback: string; improvement: string }>> {
  try {
    const where: Record<string, unknown> = { userId, memoryStatus: "active" };
    if (opts.caseId) where.caseId = opts.caseId;
    if (opts.dimension) where.dimension = opts.dimension;
    return await prisma.evidenceChain.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: opts.limit ?? 50,
    });
  } catch (err) {
    console.error("[getEvidenceChain] failed", err instanceof Error ? err.message : String(err));
    return [];
  }
}

/** 任务是否已有证据记录（回填脚本幂等判断用）。 */
export async function hasEvidenceForTask(taskId: string): Promise<boolean> {
  try {
    const count = await prisma.evidenceChain.count({ where: { taskId } });
    return count > 0;
  } catch {
    return false;
  }
}

export interface TrainingObservation {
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
  nextAction: string;
  scoreSource: string | null;
  rubricKey: string | null;
  rubricVersion: string | null;
  memoryStatus: string;
  userNote: string;
  userCorrectedAt: string | null;
}

export interface EvidenceComparison {
  kind: "revision";
  dimension: string;
  caseId: string;
  taskId: string;
  taskTitle: string | null;
  questionText: string | null;
  previous: { attemptId: string; score: number; createdAt: string };
  latest: { attemptId: string; score: number; createdAt: string };
  delta: number;
}

const OBSERVATION_SELECT = {
  id: true,
  createdAt: true,
  taskId: true,
  caseId: true,
  dimension: true,
  score: true,
  evidence: true,
  improvement: true,
  attemptKind: true,
  questionText: true,
  answerExcerpt: true,
  scoreSource: true,
  rubricKey: true,
  rubricVersion: true,
  memoryStatus: true,
  userNote: true,
  userCorrectedAt: true,
} as const;

const COMPARISON_SELECT = {
  id: true,
  createdAt: true,
  taskId: true,
  caseId: true,
  dimension: true,
  score: true,
  attemptKind: true,
  questionFingerprint: true,
  questionText: true,
  scoreSource: true,
  rubricKey: true,
  rubricVersion: true,
  questionDifficulty: true,
  scorerProviderId: true,
  scorerModel: true,
} as const;

type ComparisonRow = {
  id: string;
  createdAt: Date;
  taskId: string;
  caseId: string;
  dimension: string;
  score: number;
  attemptKind: string | null;
  questionFingerprint: string | null;
  questionText: string | null;
  scoreSource: string | null;
  rubricKey: string | null;
  rubricVersion: string | null;
  questionDifficulty: string | null;
  scorerProviderId: string | null;
  scorerModel: string | null;
};

async function taskTitleMap(userId: string, taskIds: string[]): Promise<Map<string, string>> {
  if (taskIds.length === 0) return new Map();
  const tasks = await prisma.trainingPlan.findMany({
    where: { userId, id: { in: [...new Set(taskIds)] } },
    select: { id: true, title: true },
  });
  return new Map(tasks.map((task) => [task.id, task.title]));
}

/**
 * 最近训练作答观察。
 * 只读取 `training_attempt`；显式 caseId 时先按岗位过滤，未知或他人岗位不会回退到全局。
 */
export async function getTrainingObservations(
  userId: string,
  opts: { caseId?: string; limit?: number; includeInactive?: boolean } = {},
): Promise<TrainingObservation[]> {
  try {
    const where: { userId: string; sourceKind: string; caseId?: string; memoryStatus: string | { not: string } } = {
      userId,
      sourceKind: "training_attempt",
      memoryStatus: opts.includeInactive ? { not: "deleted" } : "active",
    };
    if (opts.caseId !== undefined) where.caseId = opts.caseId;
    const rows = await prisma.evidenceChain.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: opts.limit ?? 10,
      select: OBSERVATION_SELECT,
    });
    const titles = await taskTitleMap(userId, rows.map((row) => row.taskId));
    return rows.map((row) => ({
      attemptId: row.id,
      attemptKind: row.attemptKind,
      taskId: row.taskId,
      taskTitle: titles.get(row.taskId) ?? null,
      caseId: row.caseId,
      dimension: row.dimension,
      createdAt: row.createdAt.toISOString(),
      score: row.score,
      questionText: row.questionText,
      answerExcerpt: row.answerExcerpt,
      evidence: row.evidence,
      nextAction: row.improvement,
      scoreSource: row.scoreSource,
      rubricKey: row.rubricKey,
      rubricVersion: row.rubricVersion,
      memoryStatus: row.memoryStatus,
      userNote: row.userNote,
      userCorrectedAt: row.userCorrectedAt?.toISOString() ?? null,
    }));
  } catch (err) {
    console.error("[getTrainingObservations] failed", err instanceof Error ? err.message : String(err));
    return [];
  }
}

function hasComparableFields(row: ComparisonRow): boolean {
  return Boolean(
    row.caseId &&
      row.dimension &&
      row.questionFingerprint &&
      row.rubricKey &&
      row.rubricVersion &&
      row.questionDifficulty &&
      row.scorerProviderId &&
      row.scorerModel,
  );
}

function isComparablePair(previous: ComparisonRow, latest: ComparisonRow, parentTaskId?: string): boolean {
  return (
    previous.id !== latest.id &&
    previous.scoreSource === "ai_scored" &&
    hasComparableFields(previous) &&
    previous.caseId === latest.caseId &&
    (previous.taskId === latest.taskId || previous.taskId === parentTaskId) &&
    previous.createdAt < latest.createdAt &&
    previous.dimension === latest.dimension &&
    previous.questionFingerprint === latest.questionFingerprint &&
    previous.rubricKey === latest.rubricKey &&
    previous.rubricVersion === latest.rubricVersion &&
    previous.questionDifficulty === latest.questionDifficulty &&
    previous.scorerProviderId === latest.scorerProviderId &&
    previous.scorerModel === latest.scorerModel
  );
}

/**
 * 每个技能至多一组最新的同题对照。
 * 比较同一非空岗位的同题修订，或显式关联父任务和原观察的重练。
 * 题目、评分标准、难度和实际模型一致，原观察必须仍有效且早于修订。
 */
export async function getEvidenceComparisons(
  userId: string,
  opts: { caseId?: string; limit?: number } = {},
): Promise<EvidenceComparison[]> {
  try {
    const where: { userId: string; sourceKind: string; caseId?: string; memoryStatus?: string } = {
      userId,
      sourceKind: "training_attempt",
      memoryStatus: "active",
    };
    if (opts.caseId !== undefined) where.caseId = opts.caseId;
    const rows = await prisma.evidenceChain.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: opts.limit ?? 200,
      select: COMPARISON_SELECT,
    });
    const revisionTasks = await prisma.trainingPlan.findMany({
      where: { userId, questionKind: "revision", id: { in: rows.map((row) => row.taskId) } },
      select: { id: true, parentTaskId: true, sourceObservationId: true },
    });
    const linkedTasks = new Map(revisionTasks.map((task) => [task.id, task]));
    const byId = new Map(rows.map((row) => [row.id, row]));

    const byDimension = new Map<string, ComparisonRow[]>();
    for (const row of rows) {
      if (row.scoreSource !== "ai_scored" || !hasComparableFields(row)) continue;
      const list = byDimension.get(row.dimension);
      if (list) list.push(row);
      else byDimension.set(row.dimension, [row]);
    }

    const comparisons: EvidenceComparison[] = [];
    for (const [dimension, list] of byDimension) {
      for (let i = 0; i < list.length; i++) {
        const latest = list[i];
        if (latest.attemptKind !== "revision") continue;
        const relation = linkedTasks.get(latest.taskId);
        const linkedSource = relation && byId.get(relation.sourceObservationId);
        const previous = linkedSource && isComparablePair(linkedSource, latest, relation?.parentTaskId)
          ? linkedSource
          : list.slice(i + 1).find((candidate) => isComparablePair(candidate, latest));
        if (!previous) continue;
        comparisons.push({
          kind: "revision",
          dimension,
          caseId: latest.caseId,
          taskId: latest.taskId,
          taskTitle: null,
          questionText: latest.questionText,
          previous: { attemptId: previous.id, score: previous.score, createdAt: previous.createdAt.toISOString() },
          latest: { attemptId: latest.id, score: latest.score, createdAt: latest.createdAt.toISOString() },
          delta: latest.score - previous.score,
        });
        break;
      }
    }

    comparisons.sort((a, b) => b.latest.createdAt.localeCompare(a.latest.createdAt));
    const titles = await taskTitleMap(userId, comparisons.map((comparison) => comparison.taskId));
    for (const comparison of comparisons) {
      comparison.taskTitle = titles.get(comparison.taskId) ?? null;
    }
    return comparisons;
  } catch (err) {
    console.error("[getEvidenceComparisons] failed", err instanceof Error ? err.message : String(err));
    return [];
  }
}
