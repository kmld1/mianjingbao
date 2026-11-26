import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { getFeedbackField, getScoreSource, parseFollowUpMetaLocal } from "./training-data-parser";

function caseIdFromCompanyRole(company: string, role: string) {
  const raw = `${company}||${role}`.toLowerCase().trim();
  let hash = 0;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw.charCodeAt(i);
    hash = ((hash << 5) - hash + ch) | 0;
  }
  return `case_${Math.abs(hash).toString(36)}`;
}

function normalizeCaseText(value: string | undefined, fallback = "") {
  const text = (value || "").trim();
  if (!text || text === "未知公司" || text === "未知职位") return fallback;
  return text;
}

export async function upsertPreparationCaseForAnalysis(params: {
  userId: string;
  resumeId?: string;
  jdId?: string;
  company?: string;
  role?: string;
}, db: Prisma.TransactionClient = prisma) {
  const jd = params.jdId ? await db.jobDescription.findFirst({
    where: { id: params.jdId, userId: params.userId },
    select: { company: true, position: true },
  }) : null;

  const company = normalizeCaseText(jd?.company || params.company, "未归类");
  const role = normalizeCaseText(jd?.position || params.role, "");

  let existing = params.jdId ? await db.preparationCase.findFirst({
    where: { userId: params.userId, jdId: params.jdId, status: "active" },
    orderBy: { updatedAt: "desc" },
  }) : null;

  if (!existing && (company !== "未归类" || role)) {
    existing = await db.preparationCase.findFirst({
      where: { userId: params.userId, company, role, status: "active" },
      orderBy: { updatedAt: "desc" },
    });
  }

  if (existing) {
    return db.preparationCase.update({
      where: { id: existing.id },
      data: {
        company,
        role,
        resumeId: params.resumeId || existing.resumeId || undefined,
        jdId: params.jdId || existing.jdId || undefined,
        currentStage: "analysis",
        status: "active",
      },
    });
  }

  return db.preparationCase.create({
    data: {
      userId: params.userId,
      resumeId: params.resumeId || undefined,
      jdId: params.jdId || undefined,
      company,
      role,
      status: "active",
      currentStage: "analysis",
    },
  });
}

export async function markPreparationCaseAnalyzed(caseId: string, analysisId: string, db: Prisma.TransactionClient = prisma) {
  return db.preparationCase.update({
    where: { id: caseId },
    data: {
      latestAnalysisId: analysisId,
      currentStage: "training",
      status: "active",
    },
  });
}

interface TaskSummary {
  id: string;
  title: string;
  taskType: string;
  weaknessDimension: string;
  status: string;
  priority: string;
  sourceType: string;
  sourceId: string;
  postScore: number | null;
  scoreSource: string;
  evidence: string;
  nextAction: string;
  completedAt: string;
  isFollowUp: boolean;
  followUpFromTaskId: string;
  followUpReason: string;
  followUpLowDimension: string;
  followUpLowScore: number;
  followUpRecommendedTaskType: string;
}

interface CompletionSummary {
  isCaseTrainingCompleted: boolean;
  completedCount: number;
  pendingCount: number;
  averageScore: number;
  scoreLevel: "excellent" | "good" | "risky" | "weak";
  coveredWeaknesses: string[];
  remainingWeaknesses: string[];
  scoreSources: { aiScored: number; selfReported: number; manual: number };
  strongestEvidenceItem: string;
  weakestEvidenceItem: string;
}

interface NextRoundAdvice {
  headline: string;
  reason: string;
  suggestedFocus: string;
  suggestedTaskType: string;
  suggestedActionText: string;
  shouldContinueTraining: boolean;
  shouldReviewEvidence: boolean;
  shouldPrepareNextInterview: boolean;
}

interface PreparationCase {
  caseId: string;
  company: string;
  role: string;
  title: string;
  sourceCount: number;
  totalTrainingTasks: number;
  pendingTrainingTasks: number;
  completedTrainingTasks: number;
  isCaseTrainingCompleted: boolean;
  aiScoredCount: number;
  selfReportedCount: number;
  manualCount: number;
  followUpCount: number;
  averageScore: number;
  latestActivityAt: string;
  topWeaknesses: Array<{ weakness: string; count: number }>;
  nextRecommendedTask: {
    id: string;
    title: string;
    taskType: string;
    priority: string;
    sourceType: string;
  } | null;
  recentEvidenceItems: Array<{
    id: string;
    title: string;
    taskType: string;
    postScore: number | null;
    scoreSource: string;
    evidence: string;
    completedAt: string;
  }>;
  pendingTasks: TaskSummary[];
  completedTasks: TaskSummary[];
  followUpTasks: TaskSummary[];
  lowScoreEvidenceItems: TaskSummary[];
  nextActionSummary: string;
  companySource: string;
  roleSource: string;
  attributionStatus: "resolved" | "inferred" | "uncategorized";
  attributionReason: string;
  completionSummary: CompletionSummary | null;
  nextRoundAdvice: NextRoundAdvice | null;
}

export async function buildPreparationCases(userId: string): Promise<PreparationCase[]> {
  const [preparationCases, sprintPlans, interviewOutcomes, failureDebriefs, trainingPlans] = await Promise.all([
    prisma.preparationCase.findMany({ where: { userId }, orderBy: { updatedAt: "desc" }, take: 50 }),
    prisma.sprintPlan.findMany({ where: { userId }, orderBy: { createdAt: "desc" }, take: 50 }),
    prisma.interviewOutcome.findMany({ where: { userId }, orderBy: { createdAt: "desc" }, take: 50 }),
    prisma.failureDebrief.findMany({ where: { userId }, orderBy: { createdAt: "desc" }, take: 50 }),
    prisma.trainingPlan.findMany({
      where: { userId, OR: [{ caseId: { not: null } }, { sourceType: { not: "skill_practice" } }] },
      orderBy: { createdAt: "desc" }, take: 100,
    }),
  ]);

  const sourceCompanyRole = new Map<string, { company: string; role: string; companySource?: string; roleSource?: string; caseId?: string }>();

  for (const pc of preparationCases) {
    sourceCompanyRole.set(pc.id, {
      company: pc.company || "未归类",
      role: pc.role || "",
      companySource: "preparation_case",
      roleSource: "preparation_case",
      caseId: pc.id,
    });
  }

  for (const sp of sprintPlans) {
    if (sp.company) sourceCompanyRole.set(sp.id, { company: sp.company, role: sp.role || "", companySource: "explicit", roleSource: "explicit" });
  }
  for (const io of interviewOutcomes) {
    if (io.company) sourceCompanyRole.set(io.id, { company: io.company, role: io.role || "", companySource: "explicit", roleSource: "explicit" });
  }
  for (const fd of failureDebriefs) {
    if (fd.company) sourceCompanyRole.set(fd.id, { company: fd.company, role: fd.role || "", companySource: "explicit", roleSource: "explicit" });
  }

  const analysisSourceIds = new Set<string>();
  for (const tp of trainingPlans) {
    if (tp.sourceType === "analysis" && tp.sourceId && !sourceCompanyRole.has(tp.sourceId)) {
      analysisSourceIds.add(tp.sourceId);
    }
  }

  if (analysisSourceIds.size > 0) {
    const analyses = await prisma.analysis.findMany({
      where: { id: { in: [...analysisSourceIds] } },
      select: { id: true, jdId: true, caseId: true },
    });

    const jdIds = new Set(analyses.filter((a) => a.jdId).map((a) => a.jdId!));
    const jdMap = new Map<string, { company: string; position: string }>();
    if (jdIds.size > 0) {
      const jds = await prisma.jobDescription.findMany({
        where: { id: { in: [...jdIds] } },
        select: { id: true, company: true, position: true },
      });
      for (const jd of jds) {
        jdMap.set(jd.id, { company: jd.company, position: jd.position });
      }
    }

    for (const a of analyses) {
      if (a.caseId && sourceCompanyRole.has(a.caseId)) {
        const cr = sourceCompanyRole.get(a.caseId)!;
        sourceCompanyRole.set(a.id, cr);
        continue;
      }
      if (a.jdId && jdMap.has(a.jdId)) {
        const jd = jdMap.get(a.jdId)!;
        sourceCompanyRole.set(a.id, {
          company: jd.company && jd.company !== "未知公司" ? jd.company : "",
          role: jd.position && jd.position !== "未知职位" ? jd.position : "",
          companySource: jd.company && jd.company !== "未知公司" ? "jd_record" : "",
          roleSource: jd.position && jd.position !== "未知职位" ? "jd_record" : "",
          caseId: a.caseId || undefined,
        });
      }
    }

    const unlinkedAnalysisIds = analyses.filter((a) => !a.jdId || !jdMap.has(a.jdId!)).map((a) => a.id);
    if (unlinkedAnalysisIds.length > 0) {
      const recentJd = await prisma.jobDescription.findFirst({
        where: { userId },
        orderBy: { createdAt: "desc" },
        select: { company: true, position: true },
      });
      if (recentJd && (recentJd.company !== "未知公司" || recentJd.position !== "未知职位")) {
        for (const aid of unlinkedAnalysisIds) {
          sourceCompanyRole.set(aid, {
            company: recentJd.company !== "未知公司" ? recentJd.company : "",
            role: recentJd.position !== "未知职位" ? recentJd.position : "",
            companySource: recentJd.company !== "未知公司" ? "inferred" : "",
            roleSource: recentJd.position !== "未知职位" ? "inferred" : "",
          });
        }
      }
    }
  }

  const nextRoundCaseIds = new Set<string>();
  for (const tp of trainingPlans) {
    if (tp.sourceType === "next_round_advice" && tp.sourceId) {
      nextRoundCaseIds.add(tp.sourceId);
    }
  }

  if (nextRoundCaseIds.size > 0) {
    const caseCompanyRoleMap = new Map<string, { company: string; role: string }>();
    for (const [_sourceId, cr] of sourceCompanyRole) {
      const effectiveCompany = cr.company || "未归类";
      const effectiveRole = cr.role || "";
      const key = caseIdFromCompanyRole(effectiveCompany, effectiveRole);
      caseCompanyRoleMap.set(key, { company: effectiveCompany, role: effectiveRole });
    }
    for (const caseId of nextRoundCaseIds) {
      if (!caseCompanyRoleMap.has(caseId)) {
        for (const tp of trainingPlans) {
          if (tp.sourceType !== "next_round_advice" && tp.sourceId && sourceCompanyRole.has(tp.sourceId)) {
            const cr = sourceCompanyRole.get(tp.sourceId)!;
            const effectiveCompany = cr.company || "未归类";
            const effectiveRole = cr.role || "";
            const key = caseIdFromCompanyRole(effectiveCompany, effectiveRole);
            if (key === caseId) {
              caseCompanyRoleMap.set(caseId, { company: effectiveCompany, role: effectiveRole });
              break;
            }
          }
        }
      }
      if (caseCompanyRoleMap.has(caseId)) {
        const cr = caseCompanyRoleMap.get(caseId)!;
        const isUncategorized = !cr.company || cr.company === "未归类";
        sourceCompanyRole.set(caseId, {
          company: cr.company || "未归类",
          role: cr.role || "",
          companySource: isUncategorized ? "uncategorized" : "next_round_advice",
          roleSource: isUncategorized ? "uncategorized" : "next_round_advice",
        });
      }
    }
  }

  const taskSourceMap = new Map<string, { company: string; role: string; companySource?: string; roleSource?: string; caseId?: string }>();
  for (const tp of trainingPlans) {
    if (tp.caseId && sourceCompanyRole.has(tp.caseId)) {
      taskSourceMap.set(tp.id, sourceCompanyRole.get(tp.caseId)!);
      continue;
    }
    if (tp.sourceId && sourceCompanyRole.has(tp.sourceId)) {
      taskSourceMap.set(tp.id, sourceCompanyRole.get(tp.sourceId)!);
    }
  }

  const trainingPlanById = new Map<string, typeof trainingPlans[0]>();
  for (const tp of trainingPlans) {
    trainingPlanById.set(tp.id, tp);
  }

  let changed = true;
  let iterations = 0;
  while (changed && iterations < 10) {
    changed = false;
    iterations++;
    for (const tp of trainingPlans) {
      if (tp.sourceType === "follow_up" && !taskSourceMap.has(tp.id)) {
        const visited = new Set<string>();
        let currentId: string | undefined = tp.sourceId;
        let found = false;
        while (currentId && !found) {
          if (visited.has(currentId)) break;
          visited.add(currentId);
          if (taskSourceMap.has(currentId)) {
            taskSourceMap.set(tp.id, taskSourceMap.get(currentId)!);
            found = true;
            changed = true;
            break;
          }
          const ancestor = trainingPlanById.get(currentId);
          if (!ancestor) break;
          if (ancestor.sourceId && sourceCompanyRole.has(ancestor.sourceId)) {
            taskSourceMap.set(tp.id, sourceCompanyRole.get(ancestor.sourceId)!);
            found = true;
            changed = true;
            break;
          }
          currentId = ancestor.sourceId;
        }
        if (found) continue;
        const descMeta = tp.description ? parseFollowUpMetaLocal(tp.description) : null;
        if (descMeta?.followUpFromTaskId) {
          currentId = descMeta.followUpFromTaskId;
          while (currentId && !found) {
            if (visited.has(currentId)) break;
            visited.add(currentId);
            if (taskSourceMap.has(currentId)) {
              taskSourceMap.set(tp.id, taskSourceMap.get(currentId)!);
              found = true;
              changed = true;
              break;
            }
            const ancestor = trainingPlanById.get(currentId);
            if (!ancestor) break;
            if (ancestor.sourceId && sourceCompanyRole.has(ancestor.sourceId)) {
              taskSourceMap.set(tp.id, sourceCompanyRole.get(ancestor.sourceId)!);
              found = true;
              changed = true;
              break;
            }
            currentId = ancestor.sourceId;
          }
        }
      }
    }
  }

  const caseGroups = new Map<string, {
    caseId: string;
    company: string;
    role: string;
    companySource: string;
    roleSource: string;
    attributionStatus: "resolved" | "inferred" | "uncategorized";
    attributionReason: string;
    sourceIds: Set<string>;
    tasks: typeof trainingPlans;
  }>();

  for (const [sourceId, cr] of sourceCompanyRole) {
    const effectiveCompany = cr.company || "未归类";
    const effectiveRole = cr.role || "";
    const key = `${effectiveCompany}||${effectiveRole}`;
    if (!caseGroups.has(key)) {
      let attrStatus: "resolved" | "inferred" | "uncategorized" = "uncategorized";
      let attrReason = "no_company_role_source";
      if (effectiveCompany !== "未归类") {
        if (cr.companySource === "explicit" || cr.companySource === "jd_record" || cr.companySource === "preparation_case") {
          attrStatus = "resolved";
          attrReason = cr.companySource === "explicit" ? "explicit_request" : cr.companySource;
        } else if (cr.companySource === "inferred" || cr.companySource === "next_round_advice") {
          attrStatus = "inferred";
          attrReason = cr.companySource;
        }
      } else {
        attrReason = "no_company_provided";
      }
      caseGroups.set(key, { caseId: cr.caseId || caseIdFromCompanyRole(effectiveCompany, effectiveRole), company: effectiveCompany, role: effectiveRole, companySource: cr.companySource || (effectiveCompany === "未归类" ? "uncategorized" : "inferred"), roleSource: cr.roleSource || (effectiveRole ? "inferred" : "uncategorized"), attributionStatus: attrStatus, attributionReason: attrReason, sourceIds: new Set(), tasks: [] });
    }
    caseGroups.get(key)!.sourceIds.add(sourceId);
  }

  for (const tp of trainingPlans) {
    const cr = taskSourceMap.get(tp.id);
    if (cr) {
      const effectiveCompany = cr.company || "未归类";
      const effectiveRole = cr.role || "";
      const key = `${effectiveCompany}||${effectiveRole}`;
      if (!caseGroups.has(key)) {
        caseGroups.set(key, { caseId: cr.caseId || caseIdFromCompanyRole(effectiveCompany, effectiveRole), company: effectiveCompany, role: effectiveRole, companySource: cr.companySource || (effectiveCompany === "未归类" ? "uncategorized" : "inferred"), roleSource: cr.roleSource || (effectiveRole ? "inferred" : "uncategorized"), attributionStatus: effectiveCompany === "未归类" ? "uncategorized" : "inferred", attributionReason: effectiveCompany === "未归类" ? "no_company_provided" : "inferred_from_task_source", sourceIds: new Set(), tasks: [] });
      }
      caseGroups.get(key)!.tasks.push(tp);
    } else {
      const uncategorizedKey = "未归类||";
      if (!caseGroups.has(uncategorizedKey)) {
        caseGroups.set(uncategorizedKey, { caseId: caseIdFromCompanyRole("未归类", ""), company: "未归类", role: "", companySource: "uncategorized", roleSource: "uncategorized", attributionStatus: "uncategorized", attributionReason: "no_source_mapping", sourceIds: new Set(), tasks: [] });
      }
      caseGroups.get(uncategorizedKey)!.tasks.push(tp);
    }
  }

  const cases: PreparationCase[] = [];

  for (const [, group] of caseGroups) {
    const tasks = group.tasks;
    const pending = tasks.filter((t) => t.status === "pending" || t.status === "doing");
    const completed = tasks.filter((t) => t.status === "completed");
    const followUps = tasks.filter((t) => t.sourceType === "follow_up");

    let aiScored = 0;
    let selfReported = 0;
    let manualCount = 0;
    let scoreSum = 0;
    let scoreCount = 0;

    for (const t of completed) {
      const ss = getScoreSource(t.feedback, t.nextAction);
      if (ss === "ai_scored") aiScored++;
      else if (ss === "self_reported") selfReported++;
      else if (ss === "manual") manualCount++;
      if (t.postScore > 0) {
        scoreSum += t.postScore;
        scoreCount++;
      }
    }

    const weaknessFreq: Record<string, number> = {};
    for (const t of tasks) {
      if (t.weaknessDimension) {
        weaknessFreq[t.weaknessDimension] = (weaknessFreq[t.weaknessDimension] || 0) + 1;
      }
    }
    const topWeaknesses = Object.entries(weaknessFreq)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([weakness, count]) => ({ weakness, count }));

    const priorityOrder: Record<string, number> = { high: 3, medium: 2, low: 1 };
    const nextPending = [...pending]
      .sort((a, b) => (priorityOrder[b.priority] ?? 0) - (priorityOrder[a.priority] ?? 0))[0];

    const recentEvidence = completed.slice(0, 5).map((t) => ({
      id: t.id,
      title: t.title,
      taskType: t.taskType,
      postScore: t.postScore || null,
      scoreSource: getScoreSource(t.feedback, t.nextAction),
      evidence: getFeedbackField(t.feedback, "evidence"),
      completedAt: t.completedAt?.toISOString() ?? "",
    }));

    const toTaskSummary = (t: typeof tasks[0]): TaskSummary => {
      const meta = t.sourceType === "follow_up" && t.description ? parseFollowUpMetaLocal(t.description) : null;
      return {
        id: t.id,
        title: t.title,
        taskType: t.taskType,
        weaknessDimension: t.weaknessDimension || "",
        status: t.status,
        priority: t.priority || "",
        sourceType: t.sourceType || "",
        sourceId: t.sourceId || "",
        postScore: t.postScore || null,
        scoreSource: getScoreSource(t.feedback, t.nextAction),
        evidence: getFeedbackField(t.feedback, "evidence"),
        nextAction: t.nextAction || "",
        completedAt: t.completedAt?.toISOString() ?? "",
        isFollowUp: t.sourceType === "follow_up",
        followUpFromTaskId: meta?.followUpFromTaskId || "",
        followUpReason: meta?.followUpReason || "",
        followUpLowDimension: meta?.followUpLowDimension || "",
        followUpLowScore: meta?.followUpLowScore || 0,
        followUpRecommendedTaskType: meta?.followUpRecommendedTaskType || "",
      };
    };

    const pendingTaskList = pending.map(toTaskSummary);
    const completedTaskList = completed.map(toTaskSummary);
    const followUpTaskList = followUps.map(toTaskSummary);
    const lowScoreItems = completed
      .filter((t) => (t.postScore || 0) > 0 && (t.postScore || 0) < 70)
      .map(toTaskSummary);

    const nextActionParts: string[] = [];
    for (const t of completed.slice(0, 3)) {
      if (t.nextAction) nextActionParts.push(t.nextAction);
    }
    const nextActionSummary = nextActionParts.length > 0 ? nextActionParts.join("；") : "";

    const allDates = [
      ...[...group.sourceIds].map(() => ""),
      ...tasks.map((t) => t.createdAt.toISOString()),
      ...completed.map((t) => t.completedAt?.toISOString() ?? ""),
    ].filter(Boolean).sort().reverse();

    const avgScore = scoreCount > 0 ? Math.round(scoreSum / scoreCount) : 0;
    const pendingCount = pending.length;
    const completedCount = completed.length;

    const coveredWeaknesses = [...new Set(completed.filter((t) => t.weaknessDimension).map((t) => t.weaknessDimension!))];
    const remainingWeaknesses = [...new Set(pending.filter((t) => t.weaknessDimension).map((t) => t.weaknessDimension!))];

    let strongestEvidenceItem = "";
    let weakestEvidenceItem = "";
    if (completedCount > 0) {
      const scored = completed.filter((t) => (t.postScore || 0) > 0).sort((a, b) => (b.postScore || 0) - (a.postScore || 0));
      if (scored.length > 0) {
        const ev = getFeedbackField(scored[0].feedback, "evidence");
        strongestEvidenceItem = ev || scored[0].title;
      }
      if (scored.length > 1) {
        const ev = getFeedbackField(scored[scored.length - 1].feedback, "evidence");
        weakestEvidenceItem = ev || scored[scored.length - 1].title;
      } else if (scored.length === 1 && lowScoreItems.length > 0) {
        weakestEvidenceItem = lowScoreItems[0].evidence || lowScoreItems[0].title;
      }
    }

    let scoreLevel: CompletionSummary["scoreLevel"] = "weak";
    if (completedCount > 0 && scoreCount > 0) {
      if (avgScore >= 85) scoreLevel = "excellent";
      else if (avgScore >= 70) scoreLevel = "good";
      else if (avgScore >= 50) scoreLevel = "risky";
    }

    const completionSummary: CompletionSummary | null = completedCount === 0 ? null : {
      isCaseTrainingCompleted: pendingCount === 0,
      completedCount,
      pendingCount,
      averageScore: avgScore,
      scoreLevel,
      coveredWeaknesses,
      remainingWeaknesses,
      scoreSources: { aiScored: aiScored, selfReported: selfReported, manual: manualCount },
      strongestEvidenceItem,
      weakestEvidenceItem,
    };

    let nextRoundAdvice: NextRoundAdvice | null = null;
    if (completedCount > 0) {
      const selfRatio = completedCount > 0 ? selfReported / completedCount : 0;
      const aiRatio = completedCount > 0 ? aiScored / completedCount : 0;

      if (pendingCount === 0) {
        const reasons: string[] = [];
        if (selfRatio > 0.6 && aiRatio < 0.2) {
          reasons.push("当前评分主要来自自评，建议补一次 AI 模拟评分以获得更客观的参考。");
        }
        if (scoreLevel === "excellent") {
          nextRoundAdvice = {
            headline: "本轮训练已完成",
            reason: reasons.length > 0 ? reasons.join("") : "整体表现优秀，建议整理面试表达，准备实战复盘。",
            suggestedFocus: remainingWeaknesses.length > 0 ? remainingWeaknesses[0] : "实战模拟",
            suggestedTaskType: "mock_interview",
            suggestedActionText: "整理面试表达，准备实战复盘",
            shouldContinueTraining: false,
            shouldReviewEvidence: true,
            shouldPrepareNextInterview: true,
          };
        } else if (scoreLevel === "good") {
          nextRoundAdvice = {
            headline: "本轮训练已完成",
            reason: reasons.length > 0 ? reasons.join("") : "整体表现良好，建议针对最低分弱点补一轮训练。",
            suggestedFocus: lowScoreItems.length > 0 ? lowScoreItems[0].weaknessDimension || remainingWeaknesses[0] || "薄弱环节" : remainingWeaknesses[0] || "薄弱环节",
            suggestedTaskType: lowScoreItems.length > 0 ? lowScoreItems[0].taskType || "technical_explain" : "technical_explain",
            suggestedActionText: "针对最低分弱点补一轮训练",
            shouldContinueTraining: true,
            shouldReviewEvidence: true,
            shouldPrepareNextInterview: false,
          };
        } else {
          nextRoundAdvice = {
            headline: "本轮训练已完成",
            reason: reasons.length > 0 ? reasons.join("") : "整体分数偏低，建议继续专项训练，不建议直接进入真实面试。",
            suggestedFocus: remainingWeaknesses.length > 0 ? remainingWeaknesses[0] : (lowScoreItems.length > 0 ? lowScoreItems[0].weaknessDimension || "基础能力" : "基础能力"),
            suggestedTaskType: "technical_explain",
            suggestedActionText: "继续专项训练，提升基础分数",
            shouldContinueTraining: true,
            shouldReviewEvidence: true,
            shouldPrepareNextInterview: false,
          };
        }
      } else {
        if (scoreLevel === "excellent") {
          nextRoundAdvice = {
            headline: "训练进展优秀",
            reason: selfRatio > 0.6 && aiRatio < 0.2 ? "当前评分主要来自自评，建议补一次 AI 模拟评分。" : "已完成任务表现优秀，继续完成剩余任务。",
            suggestedFocus: remainingWeaknesses[0] || "剩余任务",
            suggestedTaskType: nextPending?.taskType || "technical_explain",
            suggestedActionText: "继续完成剩余训练任务",
            shouldContinueTraining: true,
            shouldReviewEvidence: false,
            shouldPrepareNextInterview: false,
          };
        } else if (scoreLevel === "good") {
          nextRoundAdvice = {
            headline: "训练进展良好",
            reason: selfRatio > 0.6 && aiRatio < 0.2 ? "当前评分主要来自自评，建议补一次 AI 模拟评分。" : "整体表现良好，继续完成剩余任务并关注薄弱环节。",
            suggestedFocus: lowScoreItems.length > 0 ? lowScoreItems[0].weaknessDimension || remainingWeaknesses[0] || "薄弱环节" : remainingWeaknesses[0] || "薄弱环节",
            suggestedTaskType: nextPending?.taskType || "technical_explain",
            suggestedActionText: "继续完成剩余任务，关注薄弱环节",
            shouldContinueTraining: true,
            shouldReviewEvidence: false,
            shouldPrepareNextInterview: false,
          };
        } else {
          nextRoundAdvice = {
            headline: "需要加强训练",
            reason: selfRatio > 0.6 && aiRatio < 0.2 ? "当前评分主要来自自评，建议补一次 AI 模拟评分。" : "当前分数偏低，建议集中精力完成专项训练。",
            suggestedFocus: remainingWeaknesses.length > 0 ? remainingWeaknesses[0] : (lowScoreItems.length > 0 ? lowScoreItems[0].weaknessDimension || "基础能力" : "基础能力"),
            suggestedTaskType: "technical_explain",
            suggestedActionText: "集中精力完成专项训练",
            shouldContinueTraining: true,
            shouldReviewEvidence: true,
            shouldPrepareNextInterview: false,
          };
        }
      }
    }

    cases.push({
      caseId: group.caseId,
      company: group.company,
      role: group.role,
      title: group.role ? `${group.company} · ${group.role}` : group.company,
      sourceCount: group.sourceIds.size,
      totalTrainingTasks: tasks.length,
      pendingTrainingTasks: pendingCount,
      completedTrainingTasks: completedCount,
      isCaseTrainingCompleted: pendingCount === 0 && completedCount > 0,
      aiScoredCount: aiScored,
      selfReportedCount: selfReported,
      manualCount,
      followUpCount: followUps.length,
      averageScore: avgScore,
      latestActivityAt: allDates[0] || "",
      topWeaknesses,
      nextRecommendedTask: nextPending ? {
        id: nextPending.id,
        title: nextPending.title,
        taskType: nextPending.taskType,
        priority: nextPending.priority,
        sourceType: nextPending.sourceType,
      } : null,
      recentEvidenceItems: recentEvidence,
      pendingTasks: pendingTaskList,
      completedTasks: completedTaskList,
      followUpTasks: followUpTaskList,
      lowScoreEvidenceItems: lowScoreItems,
      nextActionSummary,
      companySource: group.companySource,
      roleSource: group.roleSource,
      attributionStatus: group.attributionStatus,
      attributionReason: group.attributionReason,
      completionSummary,
      nextRoundAdvice,
    });
  }

  cases.sort((a, b) => {
    if (a.company === "未归类" && b.company !== "未归类") return 1;
    if (a.company !== "未归类" && b.company === "未归类") return -1;
    return b.latestActivityAt.localeCompare(a.latestActivityAt);
  });

  return cases;
}

export function getTaskCompanyRole(
  taskId: string,
  preparationCases: PreparationCase[],
): { company: string; role: string } | null {
  for (const c of preparationCases) {
    for (const e of c.recentEvidenceItems) {
      if (e.id === taskId) return { company: c.company, role: c.role };
    }
  }
  return null;
}
