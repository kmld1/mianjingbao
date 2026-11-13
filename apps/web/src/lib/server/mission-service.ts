/**
 * SaaS 3.0 Phase 4：求职作战计划（Mission / MissionStep）。
 *
 * 每用户每日一条作战计划：从当日训练任务（TrainingPlan）生成步骤并关联 taskId，
 * 保持训练中心旧链路完全兼容；AI 可重写当日计划（手动触发，失败回退规则）。
 */
import { prisma } from "../prisma";
import { runAI } from "./ai-runtime";
import { MissionPlanSchema, type MissionPlanData } from "@/lib/schemas";
import { MISSION_PLAN_SYSTEM_PROMPT, buildDataUserMessage } from "@mianjingbao/ai";
import { generateTrainingTasksFromAnalysis } from "./training-task-generator";

export interface MissionStepDTO {
  id: string;
  sort: number;
  title: string;
  description: string;
  kind: string;
  taskId: string;
  status: string;
  taskStatus?: string;
  taskPriority?: string;
}

export interface MissionDTO {
  id: string;
  date: string;
  title: string;
  summary: string;
  status: string;
  completion: number;
  source: "ai" | "fallback";
  generatedAt: string;
  steps: MissionStepDTO[];
}

function dateKey(): string {
  return new Date().toISOString().slice(0, 10);
}

function toMissionDTO(
  mission: {
    id: string;
    date: string;
    title: string;
    summary: string;
    status: string;
    completion: number;
    meta: string;
    createdAt: Date;
  },
  steps: Array<{
    id: string;
    sort: number;
    title: string;
    description: string;
    kind: string;
    taskId: string;
    status: string;
  }>,
  taskMap: Record<string, { status: string; priority: string }>
): MissionDTO {
  return {
    id: mission.id,
    date: mission.date,
    title: mission.title,
    summary: mission.summary,
    status: mission.status,
    completion: mission.completion,
    source: (() => {
      try {
        const meta = JSON.parse(mission.meta) as { source?: string };
        return meta.source === "ai" ? "ai" : "fallback";
      } catch {
        return "fallback";
      }
    })(),
    generatedAt: mission.createdAt.toISOString(),
    steps: steps
      .sort((a, b) => a.sort - b.sort)
      .map((s) => ({
        id: s.id,
        sort: s.sort,
        title: s.title,
        description: s.description,
        kind: s.kind,
        taskId: s.taskId,
        status: s.status,
        taskStatus: s.taskId ? taskMap[s.taskId]?.status : undefined,
        taskPriority: s.taskId ? taskMap[s.taskId]?.priority : undefined,
      })),
  };
}

/** 今日候选任务：doing 或今日创建的 pending 任务，按优先级排序。 */
async function getTodayCandidateTasks(userId: string) {
  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);
  const tasks = await prisma.trainingPlan.findMany({
    where: { userId },
    orderBy: [{ priority: "desc" }, { createdAt: "desc" }],
    take: 30,
  });
  const pending = tasks.filter((t) => t.status === "pending" || t.status === "doing");
  const priorityOrder: Record<string, number> = { high: 3, medium: 2, low: 1 };
  const candidates = pending
    .filter((t) => t.status === "doing" || t.createdAt >= todayStart)
    .sort((a, b) => (priorityOrder[b.priority] ?? 0) - (priorityOrder[a.priority] ?? 0))
    .slice(0, 6);
  // 今日无新任务时回退最近 pending（避免空计划）
  return candidates.length > 0 ? candidates : pending.slice(0, 3);
}

function parseJsonArray(value: string): string[] {
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

function dimensionLabel(key: string): string {
  const labels: Record<string, string> = {
    logic: "逻辑表达",
    expression: "表达能力",
    professionalism: "专业深度",
    structure: "结构化表达",
    depth: "项目深度",
  };
  return labels[key.toLowerCase()] ?? key;
}

async function taskStatusMap(userId: string, taskIds: string[]): Promise<Record<string, { status: string; priority: string }>> {
  if (taskIds.length === 0) return {};
  const tasks = await prisma.trainingPlan.findMany({ where: { userId, id: { in: taskIds } } });
  return Object.fromEntries(tasks.map((t) => [t.id, { status: t.status, priority: t.priority }]));
}

/** 惰性获取今日作战计划：有则重算并返回，无则规则生成（复用训练任务生成管道）。 */
export async function ensureTodayMission(userId: string): Promise<MissionDTO> {
  const today = dateKey();
  const existing = await prisma.mission.findUnique({
    where: { userId_date: { userId, date: today } },
    include: { steps: true },
  });
  if (existing) return recomputeMission(userId, existing.id);

  // 规则生成：今日无候选任务时先通过训练任务管道补齐
  let candidates = await getTodayCandidateTasks(userId);
  if (candidates.length === 0) {
    const analysis = await prisma.analysis.findFirst({ where: { userId }, orderBy: { createdAt: "desc" } });
    if (analysis) {
      try {
        const weakDimensions = parseJsonArray(analysis.weaknesses).slice(0, 3);
        if (weakDimensions.length > 0) {
          await generateTrainingTasksFromAnalysis(userId, analysis.id, {
            weakDimensions,
            topLossReasons: [],
            drillPlan: parseDrillPlan(analysis.drillPlan),
            dimensionScores: {
              logic: analysis.logic,
              expression: analysis.expression,
              professionalism: analysis.professionalism,
              structure: analysis.structure,
              depth: analysis.depth,
            },
          });
        }
      } catch (err) {
        console.error("[ensureTodayMission] generate training tasks failed:", err instanceof Error ? err.message.slice(0, 200) : String(err).slice(0, 200));
      }
    }
    candidates = await getTodayCandidateTasks(userId);
  }

  const mainDimension = candidates[0]?.weaknessDimension ?? candidates[0]?.targetWeakness ?? "";
  const title = mainDimension ? `今日作战 · 主攻${dimensionLabel(mainDimension)}` : "今日作战计划";
  const summary = candidates.length > 0
    ? `今天安排 ${candidates.length} 项训练任务，全部完成后约可提升 3-8 分`
    : "今天先做一次岗位分析，生成专属训练任务";

  const steps = candidates.slice(0, 3).map((t, i) => ({
    sort: i + 1,
    title: t.title,
    description: t.description || `针对${dimensionLabel(t.weaknessDimension || t.targetWeakness || "综合")}的专项训练`,
    kind: "training",
    taskId: t.id,
  }));
  if (steps.length === 0) {
    steps.push(
      { sort: 1, title: "完成一次岗位匹配分析", description: "用简历 + JD 生成匹配度报告与训练方向", kind: "prep", taskId: "" },
      { sort: 2, title: "复盘最近一次面试", description: "回看逐轮回答与 AI 反馈，记录 3 个改进点", kind: "review", taskId: "" },
      { sort: 3, title: "进行一场模拟面试", description: "把改进点带到真实练习中验证", kind: "mock", taskId: "" }
    );
  }

  const mission = await prisma.mission.create({
    data: {
      userId,
      date: today,
      title,
      summary,
      meta: JSON.stringify({ source: "fallback" }),
      steps: { create: steps },
    },
    include: { steps: true },
  });
  const taskMap = await taskStatusMap(userId, steps.map((s) => s.taskId));
  return toMissionDTO(mission, mission.steps, taskMap);
}

function parseDrillPlan(value: string): Array<{ type: string; title: string; targetWeakness: string; prompt: string; evaluationCriteria: string }> {
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? (parsed as Array<{ type: string; title: string; targetWeakness: string; prompt: string; evaluationCriteria: string }>) : [];
  } catch {
    return [];
  }
}

/** 重算完成度并同步关联任务状态。 */
async function recomputeMission(userId: string, missionId: string): Promise<MissionDTO> {
  const mission = await prisma.mission.findFirst({ where: { id: missionId, userId }, include: { steps: true } });
  if (!mission) return ensureTodayMission(userId);

  const doneCount = mission.steps.filter((s) => s.status === "done").length;
  const completion = mission.steps.length > 0 ? Math.round((doneCount / mission.steps.length) * 100) : 0;
  const status = mission.steps.length > 0 && doneCount === mission.steps.length ? "completed" : "active";

  if (mission.completion !== completion || mission.status !== status) {
    await prisma.mission.update({ where: { id: mission.id }, data: { completion, status } });
    mission.completion = completion;
    mission.status = status;
  }

  const taskIds = mission.steps.filter((s) => s.taskId).map((s) => s.taskId);
  const taskMap = await taskStatusMap(userId, taskIds);
  return toMissionDTO(mission, mission.steps, taskMap);
}

/** AI 重写当日计划；AI 失败或校验不过时回退规则生成。 */
export async function regenerateMissionWithAI(userId: string, opts: { locale?: string; isPaidUser: boolean }): Promise<{ mission: MissionDTO; source: "ai" | "fallback" }> {
  const today = dateKey();
  const existing = await prisma.mission.findUnique({ where: { userId_date: { userId, date: today } }, include: { steps: true } });
  const candidates = await getTodayCandidateTasks(userId);

  const fallback = async (): Promise<{ mission: MissionDTO; source: "ai" | "fallback" }> => {
    const mission = existing ? await recomputeMission(userId, existing.id) : await ensureTodayMission(userId);
    return { mission, source: "fallback" };
  };

  const weakest = candidates[0]?.weaknessDimension || candidates[0]?.targetWeakness || "";
  const recentInterview = await prisma.interviewSession.findFirst({ where: { userId, status: "completed" }, orderBy: { createdAt: "desc" } });

  try {
    const { data: plan } = await runAI<MissionPlanData>({
      taskType: "growth",
      userId,
      requestId: crypto.randomUUID(),
      modelTier: "pro",
      messages: [
        { role: "system", content: MISSION_PLAN_SYSTEM_PROMPT },
        { role: "user", content: buildMissionUserPrompt(candidates, weakest, recentInterview, opts.locale) },
      ],
      schema: MissionPlanSchema,
      maxRepairRounds: 2,
    });

    // 只允许引用候选任务；非法的 taskId 清空并标注为 prep
    const validTaskIds = new Set(candidates.map((t) => t.id));
    const steps = plan.steps
      .sort((a, b) => a.sort - b.sort)
      .map((s, i) => {
        const taskId = s.taskId && validTaskIds.has(s.taskId) ? s.taskId : "";
        return {
          sort: i + 1,
          title: s.title,
          description: s.description,
          kind: s.kind,
          taskId,
        };
      });

    const mission = await prisma.mission.upsert({
      where: { userId_date: { userId, date: today } },
      create: { userId, date: today, title: plan.title, summary: plan.summary, meta: JSON.stringify({ source: "ai" }), steps: { create: steps } },
      update: { title: plan.title, summary: plan.summary, meta: JSON.stringify({ source: "ai" }) },
      include: { steps: true },
    });
    if (existing) {
      await prisma.missionStep.deleteMany({ where: { missionId: mission.id } });
      await prisma.missionStep.createMany({ data: steps.map((s) => ({ missionId: mission.id, ...s })) });
      const refreshed = await prisma.mission.findUnique({ where: { id: mission.id }, include: { steps: true } });
      if (refreshed) {
        const taskMap = await taskStatusMap(userId, steps.map((s) => s.taskId));
        return { mission: toMissionDTO(refreshed, refreshed.steps, taskMap), source: "ai" };
      }
    }
    const taskMap = await taskStatusMap(userId, steps.map((s) => s.taskId));
    return { mission: toMissionDTO(mission, mission.steps, taskMap), source: "ai" };
  } catch (err) {
    console.error("[regenerateMissionWithAI] AI failed, fallback:", err instanceof Error ? err.message.slice(0, 200) : String(err).slice(0, 200));
    return fallback();
  }
}

/** 候选任务/弱点/面试记录等用户数据全部进 data block；system 只放角色/规则/输出协议。 */
function buildMissionUserPrompt(
  candidates: Array<{ id: string; title: string; description: string; taskType: string; weaknessDimension: string; priority: string; difficulty: string }>,
  weakest: string,
  recentInterview: { overallScore: number | null; mode: string; createdAt: Date } | null,
  locale?: string
): string {
  const outputLanguage = locale?.toLowerCase().startsWith("en") ? "English" : "简体中文";
  const data: Array<{ label: string; content: string }> = [];
  data.push({
    label: "today_candidate_tasks",
    content:
      candidates.length === 0
        ? "（今日没有训练任务）"
        : candidates.map((t) => `- taskId: ${t.id} | ${t.title} | 类型 ${t.taskType} | 弱点 ${t.weaknessDimension || "无"} | 优先级 ${t.priority}`).join("\n"),
  });
  if (weakest) data.push({ label: "weakest_dimension", content: weakest });
  if (recentInterview) {
    data.push({
      label: "recent_interview",
      content: `${recentInterview.mode === "pressure" ? "压力面" : recentInterview.mode === "hr" ? "HR 面" : "技术面"}，总分 ${recentInterview.overallScore ?? "未评分"}（${recentInterview.createdAt.toISOString().slice(0, 10)}）`,
    });
  }
  return buildDataUserMessage({
    instruction: `请用${outputLanguage}输出今日作战计划（严格 JSON）。taskId 必须从候选训练任务中选择，可只选一部分。`,
    data,
  });
}
