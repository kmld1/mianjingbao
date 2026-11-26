/**
 * 版本化训练技能：把岗位目标、作答观察和练习方法分开。
 *
 * 首个技能「讲清个人贡献和结果」使用同一套 rubric 的原题与换题。
 * 同题重评不增加独立证据；只有可比的跨题表现才更新推荐结论。
 */
import { prisma } from "../prisma";
import type { PrismaClient } from "@/generated/prisma/client";
import {
  PERSONAL_CONTRIBUTION_RUBRIC,
  PERSONAL_CONTRIBUTION_SKILL,
  SKILL_PRACTICE_QUESTIONS,
  type TrainingRubric,
} from "./training-rubrics";

export const SKILL_PRACTICE_SOURCE_TYPE = "skill_practice";

export type MemoryStatus = "active" | "excluded" | "paused";

export interface SkillMemoryItem {
  attemptId: string;
  taskId: string;
  taskTitle: string | null;
  caseId: string;
  score: number;
  attemptKind: string | null;
  questionText: string | null;
  answerExcerpt: string | null;
  evidence: string;
  nextAction: string;
  rubricKey: string | null;
  rubricVersion: string | null;
  questionDifficulty: string | null;
  scorerProviderId: string | null;
  scorerModel: string | null;
  memoryStatus: MemoryStatus;
  userNote: string;
  userCorrectedAt: string | null;
  createdAt: string;
}

export interface SkillTransferComparison {
  skillKey: string;
  rubricKey: string;
  rubricVersion: string;
  difficulty: string;
  original: { attemptId: string; score: number; answerExcerpt: string | null; questionText: string | null; createdAt: string };
  transfer: { attemptId: string; score: number; answerExcerpt: string | null; questionText: string | null; createdAt: string };
  delta: number;
}

export interface SkillPracticeTask {
  id: string;
  title: string;
  status: string;
  questionKind: string;
  questionText: string;
  difficulty: string;
  caseId: string;
  sourceObservationId: string;
  rubricKey: string;
  rubricVersion: string;
}

export interface SkillEvidenceBasis {
  attemptId: string;
  taskId: string;
  attemptKind: string | null;
  score: number;
  questionKind: string;
  used: boolean;
  reason: string;
  reasonKey: "baseline" | "transfer" | "revision" | "self_reported" | "unpaired" | "missing_rubric" | "missing_difficulty" | "observation";
  reasonValues: Record<string, string | number>;
}

export type SkillRecommendation = "need_evidence" | "practice_original" | "verify_transfer" | "practice_again" | "reduce_priority";

export interface SkillPracticeState {
  skillKey: string;
  rubric: TrainingRubric;
  status: "unverified" | "waiting_transfer" | "verified";
  observations: SkillMemoryItem[];
  independentSupport: number;
  transferComparison: SkillTransferComparison | null;
  nextTask: SkillPracticeTask | null;
  nextReason: string;
  nextReasonKey: "verified" | "unchanged" | "dropped" | "verify_transfer" | "practice_original" | "need_evidence";
  nextReasonValues: Record<string, string | number>;
  recommendation: SkillRecommendation;
  evidenceBasis: SkillEvidenceBasis[];
  sourceObservation: SkillMemoryItem | null;
}

const SKILL = PERSONAL_CONTRIBUTION_SKILL;
const RUBRIC = PERSONAL_CONTRIBUTION_RUBRIC;
const QUESTIONS = SKILL_PRACTICE_QUESTIONS[SKILL];

function rubricText(rubric: TrainingRubric = RUBRIC): string {
  return rubric.criteria.map((criterion, index) => `${index + 1}. ${criterion}`).join("\n");
}

function taskTitle(questionKind: string): string {
  if (questionKind === "transfer") return "换题复测：讲清个人贡献和结果";
  if (questionKind === "revision") return "原题重练：讲清个人贡献和结果";
  return "讲清个人贡献和结果";
}

function questionForKind(questionKind: string): string {
  return questionKind === "transfer" ? QUESTIONS.transfer : QUESTIONS.original;
}

function normalizedStatus(value: string | null): MemoryStatus {
  return value === "excluded" || value === "paused" ? value : "active";
}

const EVIDENCE_SELECT = {
  id: true,
  createdAt: true,
  taskId: true,
  caseId: true,
  dimension: true,
  score: true,
  evidence: true,
  improvement: true,
  attemptKind: true,
  questionFingerprint: true,
  questionText: true,
  answerExcerpt: true,
  questionDifficulty: true,
  scoreSource: true,
  scorerProviderId: true,
  scorerModel: true,
  rubricKey: true,
  rubricVersion: true,
  memoryStatus: true,
  userNote: true,
  userCorrectedAt: true,
} as const;

type EvidenceRow = {
  id: string;
  createdAt: Date;
  taskId: string;
  caseId: string;
  dimension: string;
  score: number;
  evidence: string;
  improvement: string;
  attemptKind: string | null;
  questionFingerprint: string | null;
  questionText: string | null;
  answerExcerpt: string | null;
  questionDifficulty: string | null;
  scoreSource: string | null;
  scorerProviderId: string | null;
  scorerModel: string | null;
  rubricKey: string | null;
  rubricVersion: string | null;
  memoryStatus: string;
  userNote: string;
  userCorrectedAt: Date | null;
};

async function taskTitles(userId: string, taskIds: string[]): Promise<Map<string, string>> {
  const unique = [...new Set(taskIds)];
  if (unique.length === 0) return new Map();
  const rows = await prisma.trainingPlan.findMany({
    where: { userId, id: { in: unique } },
    select: { id: true, title: true },
  });
  return new Map(rows.map((row) => [row.id, row.title]));
}

async function skillEvidenceRows(
  userId: string,
  opts: { caseId?: string; includeInactive?: boolean } = {},
): Promise<EvidenceRow[]> {
  const where: Record<string, unknown> = {
    userId,
    dimension: SKILL,
    sourceKind: "training_attempt",
  };
  if (opts.caseId !== undefined) where.caseId = opts.caseId;
  where.memoryStatus = opts.includeInactive ? { not: "deleted" } : "active";
  return (await prisma.evidenceChain.findMany({
    where,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: 200,
    select: EVIDENCE_SELECT,
  })) as EvidenceRow[];
}

function toMemoryItem(row: EvidenceRow, titles: Map<string, string>): SkillMemoryItem {
  return {
    attemptId: row.id,
    taskId: row.taskId,
    taskTitle: titles.get(row.taskId) ?? null,
    caseId: row.caseId,
    score: row.score,
    attemptKind: row.attemptKind,
    questionText: row.questionText,
    answerExcerpt: row.answerExcerpt,
    evidence: row.evidence,
    nextAction: row.improvement,
    rubricKey: row.rubricKey,
    rubricVersion: row.rubricVersion,
    questionDifficulty: row.questionDifficulty,
    scorerProviderId: row.scorerProviderId,
    scorerModel: row.scorerModel,
    memoryStatus: normalizedStatus(row.memoryStatus),
    userNote: row.userNote,
    userCorrectedAt: row.userCorrectedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

function isComparable(a: EvidenceRow, b: EvidenceRow): boolean {
  return Boolean(
    a.rubricKey &&
      a.rubricVersion &&
      a.questionDifficulty &&
      a.scorerProviderId &&
      a.scorerModel &&
      a.questionFingerprint &&
      b.questionFingerprint &&
      a.rubricKey === b.rubricKey &&
      a.rubricVersion === b.rubricVersion &&
      a.questionDifficulty === b.questionDifficulty &&
      a.scorerProviderId === b.scorerProviderId &&
      a.scorerModel === b.scorerModel &&
      a.scoreSource === "ai_scored" &&
      b.scoreSource === "ai_scored" &&
      a.caseId === b.caseId &&
      a.createdAt < b.createdAt &&
      a.questionFingerprint !== b.questionFingerprint,
  );
}

async function buildTransferComparison(userId: string, rows: EvidenceRow[]): Promise<SkillTransferComparison | null> {
  const transfers = rows.filter((row) => row.attemptKind === "transfer");
  if (transfers.length === 0) return null;
  const tasks = await prisma.trainingPlan.findMany({
    where: { userId, skillKey: SKILL, questionKind: "transfer", id: { in: transfers.map((row) => row.taskId) } },
    select: { id: true, parentTaskId: true, sourceObservationId: true },
  });
  const tasksById = new Map(tasks.map((task) => [task.id, task]));
  const observationsById = new Map(rows.map((row) => [row.id, row]));
  for (const transfer of transfers) {
    const task = tasksById.get(transfer.taskId);
    const original = task && observationsById.get(task.sourceObservationId);
    if (!original || original.taskId !== task?.parentTaskId || original.attemptKind === "transfer" || !isComparable(original, transfer)) continue;
    return {
      skillKey: SKILL,
      rubricKey: transfer.rubricKey ?? RUBRIC.key,
      rubricVersion: transfer.rubricVersion ?? RUBRIC.version,
      difficulty: transfer.questionDifficulty ?? "medium",
      original: {
        attemptId: original.id,
        score: original.score,
        answerExcerpt: original.answerExcerpt,
        questionText: original.questionText,
        createdAt: original.createdAt.toISOString(),
      },
      transfer: {
        attemptId: transfer.id,
        score: transfer.score,
        answerExcerpt: transfer.answerExcerpt,
        questionText: transfer.questionText,
        createdAt: transfer.createdAt.toISOString(),
      },
      delta: transfer.score - original.score,
    };
  }
  return null;
}

function independentSupportCount(rows: EvidenceRow[]): number {
  const fingerprints = new Set(
    rows
      .filter((row) => row.attemptKind !== "revision")
      .map((row) => row.questionFingerprint)
      .filter((value): value is string => Boolean(value)),
  );
  return fingerprints.size;
}

function toPracticeTask(task: {
  id: string;
  title: string;
  status: string;
  questionKind: string;
  questionText: string;
  difficulty: string;
  caseId: string | null;
  sourceObservationId: string;
  rubricKey: string;
  rubricVersion: string;
}): SkillPracticeTask {
  return {
    id: task.id,
    title: task.title,
    status: task.status,
    questionKind: task.questionKind,
    questionText: task.questionText,
    difficulty: task.difficulty,
    caseId: task.caseId ?? "",
    sourceObservationId: task.sourceObservationId,
    rubricKey: task.rubricKey,
    rubricVersion: task.rubricVersion,
  };
}

async function createSkillTask(
  userId: string,
  opts: {
    caseId?: string;
    questionKind: "original" | "transfer" | "revision";
    parentTaskId?: string;
    sourceObservationId?: string;
    difficulty?: string;
    rubricKey?: string;
    rubricVersion?: string;
    questionText?: string;
  },
) {
  const questionText = opts.questionText || questionForKind(opts.questionKind);
  const caseId = opts.caseId?.trim() || null;
  return prisma.trainingPlan.create({
    data: {
      userId,
      title: taskTitle(opts.questionKind),
      type: "skill_practice",
      status: "pending",
      targetWeakness: RUBRIC.criteria.join("；"),
      tasks: "[]",
      sourceType: SKILL_PRACTICE_SOURCE_TYPE,
      sourceId: opts.sourceObservationId || "initial",
      weaknessDimension: SKILL,
      taskType: "star_rewrite",
      difficulty: opts.difficulty || "medium",
      priority: "high",
      description: `练习问题：${questionText}\n\n评分标准：\n${rubricText()}`,
      caseId,
      skillKey: SKILL,
      questionKind: opts.questionKind,
      questionText,
      sourceObservationId: opts.sourceObservationId || "",
      rubricKey: opts.rubricKey || RUBRIC.key,
      rubricVersion: opts.rubricVersion || RUBRIC.version,
      parentTaskId: opts.parentTaskId || "",
    },
  });
}

function questionKindLabel(row: EvidenceRow): string {
  if (row.attemptKind === "transfer") return "换题";
  if (row.attemptKind === "revision") return "原题重练";
  return "原题";
}

function evidenceBasis(rows: EvidenceRow[], comparison: SkillTransferComparison | null): SkillEvidenceBasis[] {
  const usedIds = new Set<string>();
  if (comparison) usedIds.add(comparison.original.attemptId).add(comparison.transfer.attemptId);
  return rows.slice(0, 8).map((row) => {
    let reason = "保留为观察，未作为本次主依据。";
    let reasonKey: SkillEvidenceBasis["reasonKey"] = "observation";
    let reasonValues: Record<string, string | number> = {};
    const used = usedIds.has(row.id);
    if (row.attemptKind === "revision") {
      reason = "同题重练不增加独立证据，只更新同题表现。";
      reasonKey = "revision";
    } else if (row.scoreSource !== "ai_scored") {
      reason = "自评或旧评分，只作线索，不用于换题结论。";
      reasonKey = "self_reported";
    } else if (comparison && used) {
      reason = row.id === comparison.original.attemptId
        ? `原题 ${row.score} 分，作为对照基线。`
        : `换题 ${row.score} 分，与同标准、同难度原题对照。`;
      reasonKey = row.id === comparison.original.attemptId ? "baseline" : "transfer";
      reasonValues = { score: row.score };
    } else if (row.attemptKind === "transfer") {
      reason = row.rubricKey && row.rubricVersion && row.scorerModel
        ? "换题证据尚未配对到可比较的原题。"
        : "缺少评分标准、难度或模型来源，暂不比较。";
      reasonKey = "unpaired";
    } else if (!row.rubricKey || !row.rubricVersion) {
      reason = "缺少评分标准版本，不能与其他作答比较。";
      reasonKey = "missing_rubric";
    } else if (!row.questionDifficulty || !row.scorerModel) {
      reason = "缺少难度或实际评分模型，暂不比较。";
      reasonKey = "missing_difficulty";
    }
    return {
      attemptId: row.id,
      taskId: row.taskId,
      attemptKind: row.attemptKind,
      score: row.score,
      questionKind: questionKindLabel(row),
      used,
      reason,
      reasonKey,
      reasonValues,
    };
  });
}

/**
 * 工作台/训练中心的下一步。读取当前技能状态，并按需创建原题或换题任务。
 * 同一状态下最多一个未完成任务；重复调用不会生成重复练习。
 */
export async function ensureSkillPracticeTask(
  userId: string,
  opts: { caseId?: string; createTask?: boolean } = {},
): Promise<SkillPracticeState> {
  const rows = await skillEvidenceRows(userId, { caseId: opts.caseId });
  const pending = await prisma.trainingPlan.findFirst({
    where: {
      userId, skillKey: SKILL, status: { in: ["pending", "doing"] },
      ...(opts.caseId ? { caseId: opts.caseId } : {}),
      OR: [{ sourceObservationId: "" }, { sourceObservationId: { in: rows.map((row) => row.id) } }],
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
  const titles = await taskTitles(userId, rows.map((row) => row.taskId));
  const observations = rows.map((row) => toMemoryItem(row, titles));
  const transferComparison = await buildTransferComparison(userId, rows);
  const independentSupport = independentSupportCount(rows);
  const latest = observations[0] ?? null;
  const basis = evidenceBasis(rows, transferComparison);

  if (transferComparison && transferComparison.delta > 0) {
    return {
      skillKey: SKILL,
      rubric: RUBRIC,
      status: "verified",
      observations,
      independentSupport,
      transferComparison,
      nextTask: pending ? toPracticeTask(pending) : null,
      nextReason: `换题 ${transferComparison.original.score} 分 → ${transferComparison.transfer.score} 分，本次提高 ${transferComparison.delta} 分。标准、难度和评分模型一致，当前可以把更多练习时间留给其他薄弱项。`,
      nextReasonKey: "verified",
      nextReasonValues: { original: transferComparison.original.score, transfer: transferComparison.transfer.score, delta: transferComparison.delta },
      recommendation: "reduce_priority",
      evidenceBasis: basis,
      sourceObservation: observations.find((row) => row.attemptId === transferComparison.transfer.attemptId) ?? null,
    };
  }

  if (transferComparison) {
    const unchanged = transferComparison.delta === 0;
    return {
      skillKey: SKILL,
      rubric: RUBRIC,
      status: "waiting_transfer",
      observations,
      independentSupport,
      transferComparison,
      nextTask: pending ? toPracticeTask(pending) : null,
      nextReason: unchanged
        ? `原题和换题均为 ${transferComparison.original.score} 分。先在原题回答中补一处可验证的证据，再用新题复测。`
        : `换题 ${transferComparison.original.score} 分 → ${transferComparison.transfer.score} 分，没有保持原题表现。先重练原题，稳定后再用新题复测。`,
      nextReasonKey: unchanged ? "unchanged" : "dropped",
      nextReasonValues: { original: transferComparison.original.score, transfer: transferComparison.transfer.score },
      recommendation: "practice_again",
      evidenceBasis: basis,
      sourceObservation: observations.find((row) => row.attemptId === transferComparison.transfer.attemptId) ?? null,
    };
  }

  if (pending) {
    return {
      skillKey: SKILL,
      rubric: RUBRIC,
      status: latest ? "waiting_transfer" : "unverified",
      observations,
      independentSupport,
      transferComparison: null,
      nextTask: toPracticeTask(pending),
      nextReason: pending.questionKind === "transfer"
        ? `原题已记录 ${latest?.score ?? "-"} 分，完成换题后按同一标准、同一难度对照。`
        : "先完成原题，建立可回查出处的第一条证据。",
      nextReasonKey: pending.questionKind === "transfer" ? "verify_transfer" : "practice_original",
      nextReasonValues: latest ? { score: latest.score } : {},
      recommendation: pending.questionKind === "transfer" ? "verify_transfer" : "practice_original",
      evidenceBasis: basis,
      sourceObservation: observations.find((row) => row.attemptId === pending.sourceObservationId) ?? null,
    };
  }

  const baseline = rows.find((row) => row.attemptKind !== "transfer" && row.scoreSource === "ai_scored");
  const completed = baseline ? await prisma.trainingPlan.findFirst({
    where: { id: baseline.taskId, userId, skillKey: SKILL, status: "completed", questionKind: { in: ["original", "revision"] } },
  }) : null;
  if (opts.createTask !== false && opts.caseId && completed && baseline) {
    const hasTransferTask = await prisma.trainingPlan.findFirst({
      where: { userId, skillKey: SKILL, questionKind: "transfer", sourceObservationId: baseline.id },
      select: { id: true },
    });
    if (!hasTransferTask) {
      const task = await createSkillTask(userId, {
        caseId: opts.caseId,
        questionKind: "transfer",
        parentTaskId: completed.id,
        sourceObservationId: baseline.id,
        difficulty: completed.difficulty,
        rubricKey: completed.rubricKey || RUBRIC.key,
        rubricVersion: completed.rubricVersion || RUBRIC.version,
      });
      return {
        skillKey: SKILL,
        rubric: RUBRIC,
        status: "waiting_transfer",
        observations,
        independentSupport,
        transferComparison: null,
        nextTask: toPracticeTask(task),
        nextReason: `原题已记录 ${baseline.score} 分；用一道同标准、同难度的新题验证是否真的掌握。`,
        nextReasonKey: "verify_transfer",
        nextReasonValues: { score: baseline.score },
        recommendation: "verify_transfer",
        evidenceBasis: basis,
        sourceObservation: observations.find((row) => row.attemptId === baseline.id) ?? null,
      };
    }
  }

  if (opts.createTask !== false && opts.caseId && !completed) {
    const task = await createSkillTask(userId, {
      caseId: opts.caseId,
      questionKind: "original",
    });
    return {
      skillKey: SKILL,
      rubric: RUBRIC,
      status: "unverified",
      observations,
      independentSupport,
      transferComparison: null,
      nextTask: toPracticeTask(task),
      nextReason: "还没有可回查的个人贡献作答，先完成一次原题练习建立基线。",
      nextReasonKey: "practice_original",
      nextReasonValues: {},
      recommendation: "practice_original",
      evidenceBasis: basis,
      sourceObservation: null,
    };
  }

  if (baseline && completed) {
    return {
      skillKey: SKILL,
      rubric: RUBRIC,
      status: "waiting_transfer",
      observations,
      independentSupport,
      transferComparison: null,
      nextTask: null,
      nextReason: `原题已记录 ${baseline.score} 分；还需要一道同标准、同难度的新题验证。`,
      nextReasonKey: "verify_transfer",
      nextReasonValues: { score: baseline.score },
      recommendation: "verify_transfer",
      evidenceBasis: basis,
      sourceObservation: observations.find((row) => row.attemptId === baseline.id) ?? null,
    };
  }

  if (baseline) {
    return {
      skillKey: SKILL,
      rubric: RUBRIC,
      status: "unverified",
      observations,
      independentSupport,
      transferComparison: null,
      nextTask: null,
      nextReason: "原题还没有完成评分；完成作答后才能建立可比较的基线。",
      nextReasonKey: "practice_original",
      nextReasonValues: {},
      recommendation: "practice_original",
      evidenceBasis: basis,
      sourceObservation: observations.find((row) => row.attemptId === baseline.id) ?? null,
    };
  }

  return {
    skillKey: SKILL,
    rubric: RUBRIC,
    status: "unverified",
    observations,
    independentSupport,
    transferComparison: null,
    nextTask: null,
    nextReason: "还没有可回查的个人贡献作答，先完成一次原题练习建立基线。",
    nextReasonKey: "practice_original",
    nextReasonValues: {},
    recommendation: "practice_original",
    evidenceBasis: basis,
    sourceObservation: latest,
  };
}

export async function createTransferTask(userId: string, taskId: string) {
  const task = await prisma.trainingPlan.findFirst({ where: { id: taskId, userId } });
  if (!task || task.skillKey !== SKILL || task.status !== "completed" || task.questionKind === "transfer") return null;
  const evidence = await prisma.evidenceChain.findFirst({
    where: { userId, taskId: task.id, memoryStatus: "active", sourceKind: "training_attempt", scoreSource: "ai_scored" },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
  if (!evidence) return null;
  const existing = await prisma.trainingPlan.findFirst({
    where: { userId, parentTaskId: task.id, sourceObservationId: evidence.id, questionKind: "transfer", status: { in: ["pending", "doing"] } },
  });
  if (existing) return existing;
  return createSkillTask(userId, {
    caseId: task.caseId ?? undefined,
    questionKind: "transfer",
    parentTaskId: task.id,
    sourceObservationId: evidence.id,
    difficulty: task.difficulty,
    rubricKey: task.rubricKey || RUBRIC.key,
    rubricVersion: task.rubricVersion || RUBRIC.version,
  });
}

export async function createRevisionTask(userId: string, taskId: string) {
  const task = await prisma.trainingPlan.findFirst({ where: { id: taskId, userId } });
  if (!task || task.skillKey !== SKILL || task.status !== "completed") return null;
  const existing = await prisma.trainingPlan.findFirst({
    where: { userId, parentTaskId: task.id, questionKind: "revision", status: { in: ["pending", "doing"] } },
  });
  if (existing) return existing;
  const evidence = await prisma.evidenceChain.findFirst({
    where: { userId, taskId: task.id, memoryStatus: "active", sourceKind: "training_attempt", scoreSource: "ai_scored" },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
  return createSkillTask(userId, {
    caseId: task.caseId ?? undefined,
    questionKind: "revision",
    parentTaskId: task.id,
    questionText: task.questionText || questionForKind(task.questionKind),
    sourceObservationId: evidence?.id,
    difficulty: task.difficulty,
    rubricKey: task.rubricKey || RUBRIC.key,
    rubricVersion: task.rubricVersion || RUBRIC.version,
  });
}

export async function listSkillMemory(
  userId: string,
  opts: { caseId?: string } = {},
): Promise<SkillMemoryItem[]> {
  const rows = await skillEvidenceRows(userId, { ...opts, includeInactive: true });
  const titles = await taskTitles(userId, rows.map((row) => row.taskId));
  return rows.map((row) => toMemoryItem(row, titles));
}

async function recalculateSkillProfile(client: Pick<PrismaClient, "evidenceChain" | "skillProfile">, userId: string, skillKey: string): Promise<void> {
  const rows = await client.evidenceChain.findMany({
    where: { userId, dimension: skillKey, memoryStatus: "active" },
    select: { score: true },
  });
  if (rows.length === 0) {
    await client.skillProfile.deleteMany({ where: { userId, skillKey } });
    return;
  }
  const score = Math.round(rows.reduce((sum, row) => sum + row.score, 0) / rows.length);
  const level = score >= 85 ? "strong" : score >= 70 ? "competent" : "developing";
  await client.skillProfile.upsert({
    where: { userId_skillKey: { userId, skillKey } },
    create: { userId, skillKey, score, level, evidenceCount: rows.length },
    update: { score, level, evidenceCount: rows.length },
  });
}

export async function updateSkillMemory(
  userId: string,
  attemptId: string,
  action: "correct" | "exclude" | "pause" | "restore" | "delete",
  patch: { evidence?: string; nextAction?: string; userNote?: string } = {},
): Promise<SkillMemoryItem | null> {
  const data: Record<string, unknown> = {};
  if (action === "correct") {
    if (typeof patch.evidence === "string" && patch.evidence.trim()) {
      data.evidence = patch.evidence.trim().slice(0, 2000);
    }
    if (typeof patch.nextAction === "string") {
      data.improvement = patch.nextAction.trim().slice(0, 500);
    }
    if (typeof patch.userNote === "string") {
      data.userNote = patch.userNote.trim().slice(0, 500);
    }
    data.userCorrectedAt = new Date();
  } else if (action === "exclude") {
    data.memoryStatus = "excluded";
  } else if (action === "pause") {
    data.memoryStatus = "paused";
  } else if (action === "restore") {
    data.memoryStatus = "active";
  } else {
    // Retain the attempt identity to prevent an identical answer from re-creating memory.
    Object.assign(data, {
      memoryStatus: "deleted", score: 0, evidence: "", feedback: "", improvement: "", userNote: "",
      questionText: null, answerExcerpt: null, rubricBreakdownJson: null, userCorrectedAt: null,
    });
  }

  const updated = await prisma.$transaction(async (tx) => {
    const changed = await tx.evidenceChain.updateMany({
      where: { id: attemptId, userId, dimension: SKILL, memoryStatus: { not: "deleted" } }, data,
    });
    if (changed.count === 0) return null;
    if (action === "delete") {
      await tx.$executeRaw`
        UPDATE EventLog SET meta = json_remove(meta, '$.result')
        WHERE userId = ${userId}
          AND CASE WHEN json_valid(meta) THEN json_extract(meta, '$.attemptId') END = ${attemptId}
      `;
    }
    if (action === "delete" || action === "pause" || action === "exclude") {
      await tx.trainingPlan.updateMany({
        where: { userId, skillKey: SKILL, sourceObservationId: attemptId, status: { in: ["pending", "doing"] } },
        data: { status: "skipped" },
      });
    }
    await recalculateSkillProfile(tx, userId, SKILL);
    return action === "delete" ? null : tx.evidenceChain.findUnique({ where: { id: attemptId } });
  });
  if (!updated) return null;
  const titles = await taskTitles(userId, [updated.taskId]);
  return toMemoryItem(updated as EvidenceRow, titles);
}
