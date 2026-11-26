/**
 * 训练任务生成（从 training-task-service 拆出，纯搬移不改逻辑）。
 * 负责：各来源（analysis/mock_interview/sprint/interview_outcome/failure_debrief/
 * role_task/next_round_advice/follow_up）的训练任务生成与落库。
 */
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "../prisma";
import { isDuplicateToday } from "./training-task-dedup";
import {
  mapWeaknessToTaskType,
  classifyDrillToTaskType,
  classifyLossReasonToTaskType,
  mapWeaknessToDifficulty,
  mapWeaknessToPriority,
  mapWeaknessToTaskTypeForNextRound,
  RUBRIC_FOLLOW_UP_MAP,
} from "./training-task-mapper";

interface TaskCreateData {
  title: string;
  type: string;
  targetWeakness: string;
  sourceType: string;
  sourceId: string;
  weaknessDimension: string;
  taskType: string;
  difficulty: string;
  priority: string;
  description: string;
  analysisId?: string;
  caseId?: string;
  userId: string;
  status: string;
  preScore: number;
}

async function createTrainingTasks(tasks: TaskCreateData[], client?: Prisma.TransactionClient): Promise<number> {
  if (!tasks.length) return 0;
  if (!client) return prisma.$transaction((tx) => createTrainingTasks(tasks, tx));

  let firstTaskId: string | undefined;
  for (const task of tasks) {
    const created = await client.trainingPlan.create({ data: task, select: { id: true } });
    firstTaskId ??= created.id;
  }

  const caseId = tasks[0].caseId;
  if (caseId && firstTaskId) {
    await client.preparationCase.update({
      where: { id: caseId, userId: tasks[0].userId },
      data: { currentTaskId: firstTaskId, currentStage: "training", status: "active" },
    });
  }
  return tasks.length;
}

export async function generateTrainingTasksFromAnalysis(
  userId: string,
  analysisId: string,
  analysisData: {
    weakDimensions: string[];
    topLossReasons: string[];
    drillPlan: Array<{ type: string; title: string; targetWeakness: string; prompt: string; evaluationCriteria: string }>;
    dimensionScores?: Record<string, number>;
    caseId?: string;
  },
  db?: Prisma.TransactionClient,
): Promise<number> {
  if (!db) return prisma.$transaction((tx) => generateTrainingTasksFromAnalysis(userId, analysisId, analysisData, tx));
  const { weakDimensions, topLossReasons, drillPlan, dimensionScores, caseId } = analysisData;
  const tasksToCreate: TaskCreateData[] = [];

  for (const dim of weakDimensions.slice(0, 3)) {
    if (await isDuplicateToday(userId, "analysis", dim, caseId, undefined, db)) continue;

    const drill = drillPlan.find((d) => d.targetWeakness === dim);
    const taskType = mapWeaknessToTaskType(dim);
    const difficulty = mapWeaknessToDifficulty(dimensionScores?.[dim]);
    const priority = mapWeaknessToPriority(dimensionScores?.[dim]);

    tasksToCreate.push({
      title: drill?.title ?? `${dim} 强化训练`,
      type: taskType,
      targetWeakness: dim,
      sourceType: "analysis",
      sourceId: analysisId,
      weaknessDimension: dim,
      taskType,
      difficulty,
      priority,
      description: drill?.prompt ?? `针对 ${dim} 维度进行专项训练`,
      analysisId,
      caseId,
      userId,
      status: "pending",
      preScore: dimensionScores?.[dim] ?? 0,
    });
  }

  if (topLossReasons.length > 0) {
    if (!(await isDuplicateToday(userId, "analysis", "top_loss_reasons", caseId, undefined, db))) {
      const lossTaskType = classifyLossReasonToTaskType(topLossReasons.join(" "));
      tasksToCreate.push({
        title: lossTaskType === "technical_explain" ? "技术原理强化训练" : "失分点修复训练",
        type: lossTaskType,
        targetWeakness: "top_loss_reasons",
        sourceType: "analysis",
        sourceId: analysisId,
        weaknessDimension: "top_loss_reasons",
        taskType: lossTaskType,
        difficulty: "medium",
        priority: "high",
        description: `修复高频失分点：${topLossReasons.slice(0, 3).join("、")}`,
        analysisId,
        caseId,
        userId,
        status: "pending",
        preScore: 0,
      });
    }
  }

  const existingTaskTypes = new Set(tasksToCreate.map((t) => t.taskType));
  for (const drill of drillPlan) {
    if (tasksToCreate.length >= 3) break;
    const drillTaskType = classifyDrillToTaskType(drill);
    if (drillTaskType !== "technical_explain") continue;
    if (existingTaskTypes.has("technical_explain")) continue;
    const weaknessKey = `drill_${drill.type}_${drill.targetWeakness}`.slice(0, 40);
    if (await isDuplicateToday(userId, "analysis", weaknessKey, caseId, undefined, db)) continue;

    tasksToCreate.push({
      title: drill.title.length > 50 ? drill.title.slice(0, 50) + "…" : drill.title,
      type: drillTaskType,
      targetWeakness: drill.targetWeakness,
      sourceType: "analysis",
      sourceId: analysisId,
      weaknessDimension: weaknessKey,
      taskType: drillTaskType,
      difficulty: "medium",
      priority: "high",
      description: drill.prompt ?? drill.evaluationCriteria ?? `技术解释训练：${drill.title}`,
      analysisId,
      caseId,
      userId,
      status: "pending",
      preScore: 0,
    });
    existingTaskTypes.add(drillTaskType);
  }

  return createTrainingTasks(tasksToCreate, db);
}

export async function generateTrainingTasksFromMockInterview(
  userId: string,
  historyRecordId: string,
  mockData: {
    weaknesses: string[];
    drillPlan: Array<{ type: string; title: string; targetWeakness: string }>;
    interviewType?: string;
    dimensions?: Record<string, number>;
    overallScore?: number;
    caseId?: string;
  }
): Promise<number> {
  const { weaknesses, drillPlan, interviewType, dimensions, overallScore, caseId } = mockData;
  const tasksToCreate: TaskCreateData[] = [];
  let source = "weaknesses";

  const effectiveWeaknesses = weaknesses.filter(Boolean);
  if (effectiveWeaknesses.length === 0) {
    source = "fallbackDimensions";
    if (dimensions) {
      for (const [dim, score] of Object.entries(dimensions)) {
        if (score < 60) {
          effectiveWeaknesses.push(dim);
        }
      }
    }
    if (effectiveWeaknesses.length === 0 && (overallScore ?? 0) < 70) {
      source = "fallbackOverallScore";
      effectiveWeaknesses.push("综合表现提升");
    }
  }

  for (const w of effectiveWeaknesses.slice(0, 2)) {
    if (await isDuplicateToday(userId, "mock_interview", w, caseId, historyRecordId || undefined)) continue;

    const drill = drillPlan.find((d) => d.targetWeakness === w);
    let taskType: string;
    if (/表达|沟通|陈述|自我介绍/.test(w)) {
      taskType = "motivation_answer";
    } else if (/技术|算法|系统|架构|代码/.test(w)) {
      taskType = "technical_explain";
    } else if (/STAR|叙事|故事/.test(w)) {
      taskType = "star_rewrite";
    } else {
      taskType = "pressure_mock";
    }

    tasksToCreate.push({
      title: drill?.title ?? `${w} 针对训练`,
      type: taskType,
      targetWeakness: w,
      sourceType: "mock_interview",
      sourceId: historyRecordId || "mock_session",
      weaknessDimension: w,
      taskType,
      difficulty: "medium",
      priority: "high",
      description: `模拟面试暴露的弱点：${w}${interviewType ? `（${interviewType}）` : ""}`,
      caseId,
      userId,
      status: "pending",
      preScore: overallScore ?? 0,
    });
  }

  await createTrainingTasks(tasksToCreate);

  console.info("[generateTrainingTasksFromMockInterview] source:", source, "count:", tasksToCreate.length);
  return tasksToCreate.length;
}

export async function generateTrainingTasksFromSprint(
  userId: string,
  sprintPlanId: string,
  sprintData: {
    sprintTrainingTasks: Array<{ task: string; type: string; estimatedMinutes: number }>;
    company: string;
    role: string;
    projectRiskPoints?: Array<{ riskPoint: string; likelyFollowUp: string }>;
    pressureFollowUps?: Array<{ question: string; purpose: string }>;
  }
) {
  try {
    const { sprintTrainingTasks, company, role, projectRiskPoints, pressureFollowUps } = sprintData;
    const tasksToCreate: TaskCreateData[] = [];
    let source = "sprintTrainingTasks";

    let effectiveTasks = sprintTrainingTasks.filter((t) => t.task);
    if (effectiveTasks.length === 0) {
      source = "fallbackRiskPoints";
      if (projectRiskPoints && projectRiskPoints.length > 0) {
        effectiveTasks = projectRiskPoints.slice(0, 2).map((rp) => ({
          task: rp.riskPoint,
          type: "risk",
          estimatedMinutes: 15,
        }));
      } else if (pressureFollowUps && pressureFollowUps.length > 0) {
        source = "fallbackPressureFollowUps";
        effectiveTasks = pressureFollowUps.slice(0, 2).map((pf) => ({
          task: pf.question,
          type: "pressure",
          estimatedMinutes: 10,
        }));
      } else {
        effectiveTasks = [
          { task: `练习${company}${role}岗位核心问题回答`, type: "practice", estimatedMinutes: 15 },
          { task: "准备项目追问应对策略", type: "project", estimatedMinutes: 15 },
        ];
        source = "fallbackDefault";
      }
    }

    for (const st of effectiveTasks.slice(0, 3)) {
      const weaknessKey = `sprint_${st.type}`;
      if (await isDuplicateToday(userId, "sprint", weaknessKey)) continue;

      let taskType: string;
      if (/模拟|面试|mock/.test(st.type)) {
        taskType = "pressure_mock";
      } else if (/技术|算法|系统|架构/.test(st.type)) {
        taskType = "technical_explain";
      } else if (/风险|risk/.test(st.type)) {
        taskType = "risk_fix";
      } else {
        taskType = "project_deep_dive";
      }

      tasksToCreate.push({
        title: st.task.length > 50 ? st.task.slice(0, 50) + "…" : st.task,
        type: taskType,
        targetWeakness: weaknessKey,
        sourceType: "sprint",
        sourceId: sprintPlanId,
        weaknessDimension: weaknessKey,
        taskType,
        difficulty: "medium",
        priority: "high",
        description: `临面冲刺训练：${company} ${role}（预计${st.estimatedMinutes}分钟）`,
        userId,
        status: "pending",
        preScore: 0,
      });
    }

    if (tasksToCreate.length) await prisma.trainingPlan.createMany({ data: tasksToCreate });

    console.info("[generateTrainingTasksFromSprint] source:", source, "count:", tasksToCreate.length, "company:", company);
  } catch (err) {
    console.error("[generateTrainingTasksFromSprint] failed", err instanceof Error ? err.message : String(err));
  }
}

export async function generateTrainingTasksFromOutcome(
  userId: string,
  outcomeId: string,
  outcomeData: {
    nextTrainingPlan: Array<{ task: string; type?: string }>;
    outcome: string;
    interviewerConcerns?: string[];
    likelyRejectionReasons?: string[];
    stuckPoints?: string;
    selfRating?: number;
  }
) {
  try {
    const { nextTrainingPlan, outcome, interviewerConcerns, likelyRejectionReasons, stuckPoints, selfRating } = outcomeData;
    const tasksToCreate: TaskCreateData[] = [];
    const isRejected = outcome === "rejected";
    const defaultType = isRejected ? "risk_fix" : "project_deep_dive";
    let source = "nextTrainingPlan";

    let effectivePlans = nextTrainingPlan.filter((p) => p.task);
    if (effectivePlans.length === 0) {
      source = "fallbackConcerns";
      if (interviewerConcerns && interviewerConcerns.length > 0) {
        effectivePlans = interviewerConcerns.slice(0, 2).map((c) => ({ task: c, type: "concern" }));
      } else if (likelyRejectionReasons && likelyRejectionReasons.length > 0) {
        source = "fallbackRejectionReasons";
        effectivePlans = likelyRejectionReasons.slice(0, 2).map((r) => ({ task: r, type: "rejection" }));
      } else if (stuckPoints) {
        source = "fallbackStuckPoints";
        effectivePlans = [{ task: stuckPoints.slice(0, 50), type: "stuck" }];
      } else if ((selfRating ?? 0) < 60) {
        source = "fallbackLowRating";
        effectivePlans = [{ task: isRejected ? "针对拒面原因进行专项训练" : "综合提升面试表现", type: "general" }];
      } else {
        console.info("[generateTrainingTasksFromOutcome] no tasks generated, outcome:", outcome);
        return;
      }
    }

    for (const plan of effectivePlans.slice(0, 3)) {
      const weaknessKey = `outcome_${plan.type ?? "general"}`;
      if (await isDuplicateToday(userId, "interview_outcome", weaknessKey)) continue;

      let taskType = defaultType;
      if (/STAR|叙事|故事/.test(plan.task)) {
        taskType = "star_rewrite";
      } else if (/表达|沟通|动机/.test(plan.task)) {
        taskType = "motivation_answer";
      } else if (/模拟|面试|追问/.test(plan.task)) {
        taskType = "pressure_mock";
      } else if (/技术|算法|系统/.test(plan.task)) {
        taskType = "technical_explain";
      } else if (/风险|拒|挂/.test(plan.task)) {
        taskType = "risk_fix";
      }

      tasksToCreate.push({
        title: plan.task.length > 50 ? plan.task.slice(0, 50) + "…" : plan.task,
        type: taskType,
        targetWeakness: weaknessKey,
        sourceType: "interview_outcome",
        sourceId: outcomeId,
        weaknessDimension: weaknessKey,
        taskType,
        difficulty: isRejected ? "hard" : "medium",
        priority: isRejected ? "high" : "medium",
        description: `面试复盘训练（${outcome}）`,
        userId,
        status: "pending",
        preScore: selfRating ?? 0,
      });
    }

    if (tasksToCreate.length) await prisma.trainingPlan.createMany({ data: tasksToCreate });

    console.info("[generateTrainingTasksFromOutcome] source:", source, "count:", tasksToCreate.length, "outcome:", outcome);
  } catch (err) {
    console.error("[generateTrainingTasksFromOutcome] failed", err instanceof Error ? err.message : String(err));
  }
}

export async function generateTrainingTasksFromRejectionDebrief(
  userId: string,
  debriefId: string,
  debriefData: {
    nextTraining: string;
    needStarRewrite: boolean;
    howToRedo: string;
    biggestConcern?: string;
    riskySnippets?: string[];
    topReasons?: string[];
  }
) {
  try {
    const { nextTraining, needStarRewrite, howToRedo, biggestConcern, riskySnippets, topReasons } = debriefData;
    const tasksToCreate: TaskCreateData[] = [];
    let source = "nextTraining";

    if (needStarRewrite) {
      if (!(await isDuplicateToday(userId, "failure_debrief", "star_rewrite"))) {
        tasksToCreate.push({
          title: "STAR 叙事重写训练",
          type: "star_rewrite",
          targetWeakness: "star_rewrite",
          sourceType: "failure_debrief",
          sourceId: debriefId,
          weaknessDimension: "star_rewrite",
          taskType: "star_rewrite",
          difficulty: "hard",
          priority: "high",
          description: howToRedo ? `重写方向：${howToRedo}` : "重新组织 STAR 叙事结构",
          userId,
          status: "pending",
          preScore: 0,
        });
      }
    }

    if (nextTraining) {
      if (!(await isDuplicateToday(userId, "failure_debrief", "next_training"))) {
        let taskType = "pressure_mock";
        if (/STAR|叙事|故事/.test(nextTraining)) taskType = "star_rewrite";
        else if (/技术|算法|系统|架构/.test(nextTraining)) taskType = "technical_explain";
        else if (/项目|深挖/.test(nextTraining)) taskType = "project_deep_dive";

        tasksToCreate.push({
          title: nextTraining.length > 50 ? nextTraining.slice(0, 50) + "…" : nextTraining,
          type: taskType,
          targetWeakness: "next_training",
          sourceType: "failure_debrief",
          sourceId: debriefId,
          weaknessDimension: "next_training",
          taskType,
          difficulty: "medium",
          priority: "high",
          description: howToRedo ? `改进方向：${howToRedo}` : nextTraining,
          userId,
          status: "pending",
          preScore: 0,
        });
      }
    }

    if (tasksToCreate.length === 0) {
      source = "fallbackConcern";
      const fallbackDesc = biggestConcern || (riskySnippets && riskySnippets[0]) || (topReasons && topReasons[0]) || "面试表现需要提升";
      if (!(await isDuplicateToday(userId, "failure_debrief", "debrief_fallback"))) {
        tasksToCreate.push({
          title: "面试复盘改进训练",
          type: "risk_fix",
          targetWeakness: "debrief_fallback",
          sourceType: "failure_debrief",
          sourceId: debriefId,
          weaknessDimension: "debrief_fallback",
          taskType: "risk_fix",
          difficulty: "hard",
          priority: "high",
          description: fallbackDesc.slice(0, 100),
          userId,
          status: "pending",
          preScore: 0,
        });
      }
    }

    if (tasksToCreate.length) await prisma.trainingPlan.createMany({ data: tasksToCreate.slice(0, 3) });

    console.info("[generateTrainingTasksFromRejectionDebrief] source:", source, "count:", tasksToCreate.length);
  } catch (err) {
    console.error("[generateTrainingTasksFromRejectionDebrief] failed", err instanceof Error ? err.message : String(err));
  }
}

export async function generateTrainingTasksFromRoleTask(
  userId: string,
  roleTaskResultId: string,
  roleTaskData: {
    roleKey: string;
    totalScore: number;
    biggestConcern: string;
    improvementPlan: string[];
    nextTrainingTasks: string[];
    correctionAdvice?: string;
    scores?: Record<string, { score: number }>;
    evidenceCard?: { nextTrainingAdvice?: string; missingEvidence?: string[] };
  }
) {
  try {
    const { roleKey, totalScore, biggestConcern, correctionAdvice, scores, evidenceCard } = roleTaskData;
    let { improvementPlan, nextTrainingTasks } = roleTaskData;
    const tasksToCreate: TaskCreateData[] = [];
    const priority = totalScore < 50 ? "high" : totalScore < 70 ? "medium" : "low";
    const difficulty = totalScore < 50 ? "hard" : totalScore < 70 ? "medium" : "easy";
    let source: string;

    const allTasks = [...nextTrainingTasks, ...improvementPlan].filter(Boolean);
    if (allTasks.length > 0) {
      source = nextTrainingTasks.length > 0 ? "nextTrainingTasks" : "improvementPlan";
    } else {
      source = "fallbackScores";
      const lowDimensions: string[] = [];
      if (scores) {
        for (const [dim, data] of Object.entries(scores)) {
          if (data.score < 60) {
            lowDimensions.push(dim);
          }
        }
      }

      if (lowDimensions.length > 0) {
        for (const dim of lowDimensions.slice(0, 2)) {
          const advice = correctionAdvice || biggestConcern || `${dim} 维度得分偏低`;
          improvementPlan = [`${dim} 维度强化训练：${advice}`];
          nextTrainingTasks = [];
          break;
        }
      } else if (totalScore < 70) {
        source = "fallbackTotalScore";
        const advice = correctionAdvice || biggestConcern || "综合表现需要提升";
        improvementPlan = [`综合改进训练：${advice}`];
        nextTrainingTasks = [];
      } else if (evidenceCard?.nextTrainingAdvice) {
        source = "fallbackEvidenceCard";
        improvementPlan = [evidenceCard.nextTrainingAdvice];
        nextTrainingTasks = [];
      } else {
        console.info("[generateTrainingTasksFromRoleTask] no tasks generated, totalScore:", totalScore);
        return;
      }
    }

    const finalTasks = [...nextTrainingTasks, ...improvementPlan].filter(Boolean);
    for (const taskDesc of finalTasks.slice(0, 2)) {
      const weaknessKey = `role_task_${roleKey}`;
      if (await isDuplicateToday(userId, "role_task", weaknessKey)) continue;

      let taskType = "project_deep_dive";
      if (/模拟|面试|mock|追问/.test(taskDesc)) {
        taskType = "pressure_mock";
      } else if (/技术|算法|系统|架构|代码/.test(taskDesc)) {
        taskType = "technical_explain";
      } else if (/STAR|叙事|故事/.test(taskDesc)) {
        taskType = "star_rewrite";
      }

      tasksToCreate.push({
        title: taskDesc.length > 50 ? taskDesc.slice(0, 50) + "…" : taskDesc,
        type: taskType,
        targetWeakness: weaknessKey,
        sourceType: "role_task",
        sourceId: roleTaskResultId,
        weaknessDimension: weaknessKey,
        taskType,
        difficulty,
        priority,
        description: biggestConcern ? `岗位任务暴露问题：${biggestConcern}` : `岗位任务训练（${roleKey}）`,
        userId,
        status: "pending",
        preScore: totalScore,
      });
    }

    if (tasksToCreate.length) await prisma.trainingPlan.createMany({ data: tasksToCreate });

    console.info("[generateTrainingTasksFromRoleTask] source:", source, "count:", tasksToCreate.length, "roleKey:", roleKey);
  } catch (err) {
    console.error("[generateTrainingTasksFromRoleTask] failed", err instanceof Error ? err.message : String(err));
  }
}

export async function generateNextRoundTasks(
  userId: string,
  caseId: string,
): Promise<{ success: boolean; createdCount: number; tasks: Array<{ id: string; title: string; taskType: string; weaknessDimension: string; priority: string; status: string }>; error?: string }> {
  try {
    const { buildPreparationCases } = await import("./preparation-case-service");
    const cases = await buildPreparationCases(userId);
    const targetCase = cases.find((c) => c.caseId === caseId);

    if (!targetCase) {
      return { success: false, createdCount: 0, tasks: [], error: "case_not_found" };
    }

    if (targetCase.pendingTrainingTasks > 0) {
      const existingPending = targetCase.pendingTasks.map((t) => ({
        id: t.id, title: t.title, taskType: t.taskType,
        weaknessDimension: t.weaknessDimension, priority: t.priority, status: t.status,
      }));
      return { success: true, createdCount: 0, tasks: existingPending };
    }

    if (!targetCase.nextRoundAdvice?.shouldContinueTraining) {
      return { success: false, createdCount: 0, tasks: [], error: "should_not_continue_training" };
    }

    const existingNextRound = await prisma.trainingPlan.count({
      where: {
        userId,
        sourceType: "next_round_advice",
        sourceId: caseId,
        caseId,
        status: { in: ["pending", "doing"] },
      },
    });
    if (existingNextRound > 0) {
      const existing = await prisma.trainingPlan.findMany({
        where: { userId, sourceType: "next_round_advice", sourceId: caseId, caseId, status: { in: ["pending", "doing"] } },
      });
      return {
        success: true,
        createdCount: 0,
        tasks: existing.map((t) => ({
          id: t.id, title: t.title, taskType: t.taskType,
          weaknessDimension: t.weaknessDimension, priority: t.priority, status: t.status,
        })),
      };
    }

    const nra = targetCase.nextRoundAdvice;
    const cs = targetCase.completionSummary;
    const lowItems = targetCase.lowScoreEvidenceItems;

    const weaknesses: Array<{ dimension: string; score: number }> = [];

    if (lowItems.length > 0) {
      const sorted = [...lowItems].sort((a, b) => (a.postScore ?? 100) - (b.postScore ?? 100));
      for (const item of sorted.slice(0, 2)) {
        weaknesses.push({ dimension: item.weaknessDimension, score: item.postScore ?? 0 });
      }
    }

    if (weaknesses.length === 0 && nra.suggestedFocus) {
      weaknesses.push({ dimension: nra.suggestedFocus, score: cs?.averageScore ?? 0 });
    }

    if (weaknesses.length === 0 && cs?.remainingWeaknesses?.length) {
      for (const w of cs.remainingWeaknesses.slice(0, 2)) {
        weaknesses.push({ dimension: w, score: cs.averageScore ?? 0 });
      }
    }

    if (weaknesses.length === 0 && cs?.coveredWeaknesses?.length) {
      weaknesses.push({ dimension: cs.coveredWeaknesses[0], score: cs.averageScore ?? 0 });
    }

    if (weaknesses.length === 0) {
      weaknesses.push({ dimension: "综合能力", score: cs?.averageScore ?? 0 });
    }

    const tasksToCreate: TaskCreateData[] = [];
    const avgScore = cs?.averageScore ?? 0;
    const difficulty = avgScore < 50 ? "hard" : avgScore < 70 ? "medium" : "easy";

    for (const w of weaknesses.slice(0, 3)) {
      const taskType = mapWeaknessToTaskTypeForNextRound(w.dimension, nra.reason, nra.suggestedTaskType);
      const preScore = w.score > 0 ? w.score : avgScore;

      tasksToCreate.push({
        title: `下一轮专项训练：${w.dimension}`,
        type: taskType,
        targetWeakness: w.dimension,
        sourceType: "next_round_advice",
        sourceId: caseId,
        caseId,
        weaknessDimension: w.dimension,
        taskType,
        difficulty,
        priority: "high",
        description: `基于本轮训练总结生成，重点关注：${w.dimension}${nra.suggestedFocus ? `。建议方向：${nra.suggestedFocus}` : ""}`,
        userId,
        status: "pending",
        preScore,
      });
    }

    await createTrainingTasks(tasksToCreate);

    const created = await prisma.trainingPlan.findMany({
      where: { userId, sourceType: "next_round_advice", sourceId: caseId, caseId, status: "pending" },
      orderBy: { createdAt: "desc" },
      take: 3,
    });

    return {
      success: true,
      createdCount: tasksToCreate.length,
      tasks: created.map((t) => ({
        id: t.id, title: t.title, taskType: t.taskType,
        weaknessDimension: t.weaknessDimension, priority: t.priority, status: t.status,
      })),
    };
  } catch (err) {
    console.error("[generateNextRoundTasks] failed", err instanceof Error ? err.message : String(err));
    return { success: false, createdCount: 0, tasks: [], error: "generation_failed" };
  }
}

const LOW_SCORE_THRESHOLD = 70;
const SKIP_FOLLOW_UP_TOTAL_SCORE = 85;

export async function generateFollowUpTrainingFromCompletedTask(
  userId: string,
  completedTaskId: string,
  data: {
    taskType: string;
    postScore: number;
    rubricBreakdown: Record<string, number>;
    scoreSource: string;
    weaknessDimension: string;
    nextAction: string;
  }
): Promise<{ followUpTask: { id: string; title: string; taskType: string; weaknessDimension: string; priority: string; status: string; isFollowUp: boolean; followUpFromTaskId: string; followUpLowDimension: string; followUpLowScore: number; followUpReason: string; followUpRecommendedTaskType: string } | null; followUpReason: string }> {
  try {
    if (data.scoreSource !== "ai_scored") {
      return { followUpTask: null, followUpReason: "self_reported_no_auto_follow_up" };
    }

    if (data.postScore >= SKIP_FOLLOW_UP_TOTAL_SCORE) {
      return { followUpTask: null, followUpReason: "score_sufficient_no_follow_up" };
    }

    const rubricMap = RUBRIC_FOLLOW_UP_MAP[data.taskType];
    if (!rubricMap) {
      return { followUpTask: null, followUpReason: `no_rubric_map_for_${data.taskType}` };
    }

    let lowestDim = "";
    let lowestScore = 101;
    for (const [dim, score] of Object.entries(data.rubricBreakdown)) {
      if (score < lowestScore && rubricMap[dim]) {
        lowestScore = score;
        lowestDim = dim;
      }
    }

    if (!lowestDim || lowestScore >= LOW_SCORE_THRESHOLD) {
      return { followUpTask: null, followUpReason: "no_low_rubric_dimension" };
    }

    const followUp = rubricMap[lowestDim];

    const existingPending = await prisma.trainingPlan.count({
      where: {
        userId,
        sourceType: "follow_up",
        sourceId: completedTaskId,
        taskType: followUp.taskType,
        status: { in: ["pending", "doing"] },
      },
    });
    if (existingPending > 0) {
      return { followUpTask: null, followUpReason: "duplicate_pending_follow_up" };
    }

    const priority = lowestScore < 40 ? "high" : lowestScore < 55 ? "medium" : "low";
    const difficulty = lowestScore < 40 ? "hard" : "medium";
    const parentTask = await prisma.trainingPlan.findFirst({
      where: { id: completedTaskId, userId },
      select: { caseId: true },
    });

    const followUpReasonText = `${lowestDim}维度${lowestScore}分低于${LOW_SCORE_THRESHOLD}，建议针对「${followUp.weakness}」进行强化训练`;
    const descriptionLines = [
      followUpReasonText,
      `followUpFromTaskId:${completedTaskId}`,
      `followUpLowDimension:${lowestDim}`,
      `followUpLowScore:${lowestScore}`,
      `followUpReason:${followUpReasonText}`,
      `followUpRecommendedTaskType:${followUp.taskType}`,
    ];

    const created = await prisma.trainingPlan.create({
      data: {
        title: `基于上次训练结果的专项训练：${followUp.weakness}`,
        type: followUp.taskType,
        targetWeakness: followUp.weakness,
        sourceType: "follow_up",
        sourceId: completedTaskId,
        caseId: parentTask?.caseId || undefined,
        weaknessDimension: followUp.weakness,
        taskType: followUp.taskType,
        difficulty,
        priority,
        description: descriptionLines.join("\n"),
        userId,
        status: "pending",
        preScore: data.postScore,
        nextAction: data.nextAction || `重点提升${followUp.weakness}`,
      },
    });

    if (created.caseId) {
      await prisma.preparationCase.update({
        where: { id: created.caseId },
        data: {
          currentTaskId: created.id,
          currentStage: "training",
          status: "active",
        },
      }).catch(() => {});
    }

    console.info("[generateFollowUpTrainingFromCompletedTask] created", created.id, "taskType:", followUp.taskType, "weakness:", followUp.weakness, "from:", lowestDim, lowestScore);

    return {
      followUpTask: {
        id: created.id,
        title: created.title,
        taskType: created.taskType,
        weaknessDimension: created.weaknessDimension,
        priority: created.priority,
        status: created.status,
        isFollowUp: true,
        followUpFromTaskId: completedTaskId,
        followUpLowDimension: lowestDim,
        followUpLowScore: lowestScore,
        followUpReason: followUpReasonText,
        followUpRecommendedTaskType: followUp.taskType,
      },
      followUpReason: `${lowestDim}维度${lowestScore}分低于${LOW_SCORE_THRESHOLD}，生成${followUp.taskType}训练`,
    };
  } catch (err) {
    console.error("[generateFollowUpTrainingFromCompletedTask] failed", err instanceof Error ? err.message : String(err));
    return { followUpTask: null, followUpReason: "follow_up_generation_failed" };
  }
}
