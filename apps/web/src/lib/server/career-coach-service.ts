/**
 * SaaS 3.0 Phase 1：AI 职业教练服务。
 *
 * 聚合 CareerGoal + Resume + Analysis + InterviewSession + EvidenceChain +
 * SkillProfile + 训练统计 → AI 生成个人求职策略（CareerStrategy，每用户一条，生成即覆盖）。
 *
 * 失败回退链：AI 校验失败 → 返回上次缓存 → 规则生成兜底，保证接口可用。
 */
import { prisma } from "../prisma";
import { runAI } from "./ai-runtime";
import { CareerStrategySchema, type CareerStrategyData } from "@/lib/schemas";
import { CAREER_COACH_SYSTEM_PROMPT, buildDataUserMessage } from "@mianjingbao/ai";

const DIMENSION_KEYS = ["logic", "expression", "professionalism", "structure", "depth"] as const;

export interface CareerStrategyDTO {
  competitiveness: number;
  strengths: string[];
  weaknesses: string[];
  topRisk: string;
  roadmap: Array<{ day: number; focus: string; action: string; expectedGain: string }>;
  interviewStrategy: string;
  roleAdvice: string;
  summary: string;
  generatedAt: string;
  source: "ai" | "fallback";
}

export interface CoachAdvice {
  action: string;
  reason: string;
  expectedGain: string;
  day?: number;
  taskId?: string;
  source: "roadmap" | "fallback";
  generatedAt: string;
}

export interface GenerateStrategyResult {
  strategy: CareerStrategyDTO | null;
  source: "ai" | "fallback" | "cached";
  regenerated: boolean;
}

function parseJsonArray(value: string): string[] {
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

function parseRoadmap(value: string): CareerStrategyData["roadmap"] {
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? (parsed as CareerStrategyData["roadmap"]) : [];
  } catch {
    return [];
  }
}

function toDTO(row: {
  updatedAt: Date;
  competitiveness: number;
  strengths: string;
  weaknesses: string;
  topRisk: string;
  roadmap: string;
  interviewStrategy: string;
  roleAdvice: string;
  summary: string;
  meta: string;
}): CareerStrategyDTO {
  let source: "ai" | "fallback" = "ai";
  try {
    const meta = JSON.parse(row.meta) as { source?: string };
    if (meta?.source === "fallback") source = "fallback";
  } catch {}
  return {
    competitiveness: row.competitiveness,
    strengths: parseJsonArray(row.strengths),
    weaknesses: parseJsonArray(row.weaknesses),
    topRisk: row.topRisk,
    roadmap: parseRoadmap(row.roadmap),
    interviewStrategy: row.interviewStrategy,
    roleAdvice: row.roleAdvice,
    summary: row.summary,
    generatedAt: row.updatedAt.toISOString(),
    source,
  };
}

/** 取用户最新求职策略，无则 null。 */
export async function getCareerStrategy(userId: string): Promise<CareerStrategyDTO | null> {
  const row = await prisma.careerStrategy.findUnique({ where: { userId } });
  if (!row) return null;
  return toDTO(row);
}

/** 聚合教练上下文：目标/简历/JD 分析/面试/能力画像/训练统计。 */
async function buildCoachContext(userId: string) {
  const [careerGoal, resume, analysis, interviews, skillProfiles, evidenceChain, trainingPlans] = await Promise.all([
    prisma.careerGoal.findFirst({ where: { userId, status: "active" }, orderBy: { updatedAt: "desc" } }),
    prisma.resume.findFirst({ where: { userId }, orderBy: [{ isDefault: "desc" }, { updatedAt: "desc" }] }),
    prisma.analysis.findFirst({ where: { userId }, orderBy: { createdAt: "desc" } }),
    prisma.interviewSession.findMany({ where: { userId, status: "completed" }, orderBy: { createdAt: "desc" }, take: 3 }),
    prisma.skillProfile.findMany({ where: { userId } }),
    prisma.evidenceChain.findMany({ where: { userId, memoryStatus: "active" }, orderBy: { createdAt: "desc" }, take: 200 }),
    prisma.trainingPlan.findMany({ where: { userId, skillKey: "" }, orderBy: { createdAt: "desc" }, take: 200 }),
  ]);

  const completedTasks = trainingPlans.filter((t) => t.status === "completed");
  const pendingTasks = trainingPlans.filter((t) => t.status === "pending" || t.status === "doing");
  const dimAgg: Record<string, { total: number; count: number }> = {};
  for (const ev of evidenceChain) {
    const dim = String(ev.dimension || "").toLowerCase();
    if (!DIMENSION_KEYS.includes(dim as (typeof DIMENSION_KEYS)[number])) continue;
    if (!dimAgg[dim]) dimAgg[dim] = { total: 0, count: 0 };
    dimAgg[dim].total += ev.score;
    dimAgg[dim].count += 1;
  }

  const skillMap: Record<string, { score: number; level: string; evidenceCount: number }> = {};
  for (const sp of skillProfiles) {
    const key = sp.skillKey.toLowerCase();
    if (DIMENSION_KEYS.includes(key as (typeof DIMENSION_KEYS)[number])) {
      skillMap[key] = { score: sp.score, level: sp.level, evidenceCount: sp.evidenceCount };
    }
  }

  return {
    careerGoal,
    resumeContent: resume?.content?.slice(0, 1500) ?? "",
    analysis: analysis
      ? {
          overallScore: analysis.overallScore,
          logic: analysis.logic,
          expression: analysis.expression,
          professionalism: analysis.professionalism,
          structure: analysis.structure,
          depth: analysis.depth,
          summary: analysis.summary?.slice(0, 300) ?? "",
          strengths: parseJsonArray(analysis.strengths).slice(0, 5),
          weaknesses: parseJsonArray(analysis.weaknesses).slice(0, 5),
          jdMatchScore: analysis.jdMatchScore,
          gapAnalysis: analysis.gapAnalysis?.slice(0, 300) ?? "",
          bestFitRoles: parseJsonArray(analysis.bestFitRoles).slice(0, 3),
        }
      : null,
    interviews: interviews.map((s) => ({ mode: s.mode, overallScore: s.overallScore ?? 0, rounds: s.currentRound + 1, createdAt: s.createdAt.toISOString().slice(0, 10) })),
    skillProfile: skillMap,
    evidenceStats: Object.fromEntries(Object.entries(dimAgg).map(([k, v]) => [k, { avg: Math.round(v.total / v.count), count: v.count }])),
    trainingStats: {
      completedCount: completedTasks.length,
      pendingCount: pendingTasks.length,
      avgPostScore: completedTasks.length > 0 ? Math.round(completedTasks.reduce((s, t) => s + (t.postScore ?? 0), 0) / completedTasks.length) : 0,
      topWeaknessDimensions: Object.entries(
        trainingPlans.reduce<Record<string, number>>((acc, t) => {
          const dim = t.weaknessDimension || t.taskType || "";
          if (dim) acc[dim] = (acc[dim] || 0) + 1;
          return acc;
        }, {})
      ).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([dim]) => dim),
    },
  };
}

/** 用户数据全部进 data block；system 只放角色/规则/输出协议。 */
function buildCoachUserPrompt(ctx: Awaited<ReturnType<typeof buildCoachContext>>): string {
  const data: Array<{ label: string; content: string }> = [];
  data.push({
    label: "career_goal",
    content: ctx.careerGoal
      ? `目标岗位：${ctx.careerGoal.targetRole}${ctx.careerGoal.targetCompany ? `（${ctx.careerGoal.targetCompany}）` : ""}${ctx.careerGoal.targetIndustry ? `，行业：${ctx.careerGoal.targetIndustry}` : ""}${ctx.careerGoal.deadline ? `，期望 deadline：${ctx.careerGoal.deadline.toISOString().slice(0, 10)}` : ""}`
      : "目标岗位：未设置",
  });
  data.push({ label: "resume_excerpt", content: ctx.resumeContent || "无" });
  data.push({
    label: "match_analysis",
    content: ctx.analysis
      ? `总分 ${ctx.analysis.overallScore}（逻辑 ${ctx.analysis.logic}/表达 ${ctx.analysis.expression}/专业度 ${ctx.analysis.professionalism}/结构化 ${ctx.analysis.structure}/深度 ${ctx.analysis.depth}），JD 匹配度 ${ctx.analysis.jdMatchScore}，` +
        `优势：${ctx.analysis.strengths.join("、") || "无"}，弱点：${ctx.analysis.weaknesses.join("、") || "无"}，gap 分析：${ctx.analysis.gapAnalysis || "无"}，最佳匹配岗位：${ctx.analysis.bestFitRoles.join("、") || "无"}，总评：${ctx.analysis.summary}`
      : "无",
  });
  data.push({
    label: "recent_interviews",
    content:
      ctx.interviews.length > 0
        ? ctx.interviews.map((i) => `【${i.mode}面】总分 ${i.overallScore}（${i.rounds} 轮，${i.createdAt}）`).join("，")
        : "无记录",
  });
  const dimLines = DIMENSION_KEYS.map((k) => {
    const sp = ctx.skillProfile[k];
    const ev = ctx.evidenceStats[k];
    return `${k}: ${sp ? `画像 ${sp.score}(${sp.level}, ${sp.evidenceCount}条证据)` : "无画像"}${ev ? `，近期均分 ${ev.avg}(${ev.count}条)` : ""}`;
  });
  data.push({ label: "skill_profile", content: dimLines.join("\n") });
  data.push({
    label: "training_stats",
    content: `已完成 ${ctx.trainingStats.completedCount} 个任务（均分 ${ctx.trainingStats.avgPostScore}），待完成 ${ctx.trainingStats.pendingCount} 个，高频薄弱维度：${ctx.trainingStats.topWeaknessDimensions.join("、") || "无"}`,
  });
  return buildDataUserMessage({
    instruction: "请基于以下用户求职档案生成个人求职策略，严格按系统提示的 JSON 结构输出。",
    data,
  });
}

/** 规则兜底：AI 不可用时基于现有数据生成一份基础策略。 */
function buildFallbackStrategy(ctx: Awaited<ReturnType<typeof buildCoachContext>>): CareerStrategyData {
  const dims = DIMENSION_KEYS.map((k) => ({ key: k, score: ctx.skillProfile[k]?.score ?? ctx.analysis?.[k] ?? 50 }));
  const avg = dims.length > 0 ? Math.round(dims.reduce((s, d) => s + d.score, 0) / dims.length) : 0;
  const weakest = [...dims].sort((a, b) => a.score - b.score)[0];
  const strongest = [...dims].sort((a, b) => b.score - a.score)[0];
  const weaknessLabels: Record<string, string> = { logic: "逻辑论证", expression: "表达输出", professionalism: "专业深度", structure: "结构化表达", depth: "项目深度" };
  const taskActions: Record<string, string> = {
    logic: "完成 1 轮技术模拟面试，练习分点论证与数据支撑",
    expression: "用 STAR 框架重写 2 个项目经历并朗读录音",
    professionalism: "梳理岗位核心知识清单，每天补 2 个知识点",
    structure: "练习总分总结构回答，每题先给结论再展开",
    depth: "对最拿手的项目做一次深度深挖演练",
  };
  const target = ctx.careerGoal?.targetRole || "目标岗位";
  const roadmap: CareerStrategyData["roadmap"] = [];
  for (let i = 0; i < 7; i++) {
    roadmap.push({
      day: i + 1,
      focus: i === 0 ? `诊断与起步` : i === 6 ? `冲刺演练` : `${weaknessLabels[weakest.key] ?? "能力"}巩固（第${i + 1}天）`,
      action: i === 0 ? `完成 1 次简历/JD 匹配分析，明确 ${target} 的差距` : i === 6 ? `完成 1 轮完整模拟面试并复盘` : taskActions[weakest.key] ?? `完成 1 个针对性训练任务`,
      expectedGain: i === 0 ? `明确当前差距，竞争力评估基准` : i === 6 ? `整体评分提升 5-10 分` : `${weaknessLabels[weakest.key] ?? "能力"}提升 3-5 分`,
    });
  }
  return {
    competitiveness: Math.round(avg * 0.7 + Math.min(ctx.trainingStats.completedCount, 20) * 1.5),
    strengths: [`${weaknessLabels[strongest.key] ?? "综合"}表现稳定（${strongest.score} 分）`, `已完成 ${ctx.trainingStats.completedCount} 个训练任务`].filter(Boolean),
    weaknesses: [`${weaknessLabels[weakest.key] ?? "综合"}是当前最短板（${weakest.score} 分）`, ...(ctx.analysis?.weaknesses ?? []).slice(0, 2)],
    topRisk: `短板维度【${weaknessLabels[weakest.key] ?? weakest.key}】未补强，面试中大概率被追问击穿`,
    roadmap,
    interviewStrategy: `面试时先讲结论再展开，主动引用项目数据；对 ${weaknessLabels[weakest.key] ?? "薄弱"}类问题提前准备 2 套 STAR 回答；反问环节准备 3 个关于团队与业务的问题。`,
    roleAdvice: `${target} 方向可以继续投递，但建议优先完成训练再集中投递，避免浪费面试机会。`,
    summary: `当前竞争力约 ${Math.round(avg * 0.7 + Math.min(ctx.trainingStats.completedCount, 20) * 1.5)} 分。最大短板是【${weaknessLabels[weakest.key] ?? weakest.key}】，按 7 天路线先补短板再冲刺模拟面试。`,
  };
}

/** 生成个人求职策略：AI 优先，失败回退缓存，再失败规则兜底。 */
export async function generateCareerStrategy(
  userId: string,
  opts: { locale?: string; isPaidUser?: boolean; weakAreas?: string[] } = {}
): Promise<GenerateStrategyResult> {
  const ctx = await buildCoachContext(userId);
  const existing = await prisma.careerStrategy.findUnique({ where: { userId } });

  try {
    const systemPrompt = CAREER_COACH_SYSTEM_PROMPT + (opts.locale === "en" ? "\n\n请使用英文输出。" : "\n\n请使用中文输出。");
    const { data } = await runAI<CareerStrategyData>({
      taskType: "growth",
      userId,
      requestId: `career_coach_${Date.now()}`,
      modelTier: "flash",
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: buildCoachUserPrompt(ctx) },
      ],
      schema: CareerStrategySchema,
      maxRepairRounds: 2,
    });
    await prisma.careerStrategy.upsert({
      where: { userId },
      create: {
        userId,
        goalId: ctx.careerGoal?.id ?? "",
        competitiveness: data.competitiveness,
        strengths: JSON.stringify(data.strengths),
        weaknesses: JSON.stringify(data.weaknesses),
        topRisk: data.topRisk,
        roadmap: JSON.stringify(data.roadmap),
        interviewStrategy: data.interviewStrategy,
        roleAdvice: data.roleAdvice,
        summary: data.summary,
      },
      update: {
        goalId: ctx.careerGoal?.id ?? "",
        competitiveness: data.competitiveness,
        strengths: JSON.stringify(data.strengths),
        weaknesses: JSON.stringify(data.weaknesses),
        topRisk: data.topRisk,
        roadmap: JSON.stringify(data.roadmap),
        interviewStrategy: data.interviewStrategy,
        roleAdvice: data.roleAdvice,
        summary: data.summary,
      },
    });
    await prisma.eventLog.create({
      data: { userId, event: "career_strategy_generated", meta: JSON.stringify({ source: "ai", competitiveness: data.competitiveness }) },
    });
    const fresh = await prisma.careerStrategy.findUnique({ where: { userId } });
    return { strategy: fresh ? toDTO(fresh) : null, source: "ai", regenerated: true };
  } catch (err) {
    console.error("[generateCareerStrategy] AI failed, fallback", err instanceof Error ? err.message.slice(0, 200) : String(err).slice(0, 200));
    if (existing) {
      return { strategy: toDTO(existing), source: "cached", regenerated: false };
    }
    const fallback = buildFallbackStrategy(ctx);
    await prisma.careerStrategy.upsert({
      where: { userId },
      create: {
        userId,
        goalId: ctx.careerGoal?.id ?? "",
        competitiveness: fallback.competitiveness,
        strengths: JSON.stringify(fallback.strengths),
        weaknesses: JSON.stringify(fallback.weaknesses),
        topRisk: fallback.topRisk,
        roadmap: JSON.stringify(fallback.roadmap),
        interviewStrategy: fallback.interviewStrategy,
        roleAdvice: fallback.roleAdvice,
        summary: fallback.summary,
        meta: JSON.stringify({ source: "fallback" }),
      },
      update: { meta: JSON.stringify({ source: "fallback" }) },
    });
    const fresh = await prisma.careerStrategy.findUnique({ where: { userId } });
    return { strategy: fresh ? toDTO(fresh) : null, source: "fallback", regenerated: true };
  }
}

/** 今日教练建议：roadmap 当日项 + 规则补充（待办训练优先）。 */
export async function getTodayCoachAdvice(userId: string): Promise<CoachAdvice | null> {
  const [strategy, pendingTasks] = await Promise.all([
    getCareerStrategy(userId),
    prisma.trainingPlan.findMany({
      where: { userId, status: { in: ["pending", "doing"] } },
      orderBy: [{ priority: "desc" }, { createdAt: "asc" }],
      take: 5,
    }),
  ]);

  if (strategy && strategy.roadmap.length > 0) {
    const daysSince = Math.max(0, Math.floor((Date.now() - new Date(strategy.generatedAt).getTime()) / 86400000));
    const day = Math.min(daysSince + 1, strategy.roadmap.length);
    const roadmapItem = strategy.roadmap[day - 1];
    const topPending = pendingTasks[0];
    const action =
      topPending && daysSince === 0
        ? `${topPending.title}`
        : roadmapItem.action;
    const reason =
      topPending && daysSince === 0
        ? `你还有 ${pendingTasks.length} 个训练任务待完成，先清今日任务，优先级最高的任务是 ${topPending.title}`
        : `${roadmapItem.focus}：${topPending ? `另外还有 ${pendingTasks.length} 个训练任务待完成` : "按 30 天路线推进"}`;
    return {
      action,
      reason,
      expectedGain: roadmapItem.expectedGain,
      day,
      taskId: topPending?.id,
      source: "roadmap",
      generatedAt: strategy.generatedAt,
    };
  }

  if (pendingTasks.length > 0) {
    return {
      action: pendingTasks[0].title,
      reason: `你还有 ${pendingTasks.length} 个训练任务待完成，先完成最高优先级任务`,
      expectedGain: "训练完成率提升，能力画像持续更新",
      taskId: pendingTasks[0].id,
      source: "fallback",
      generatedAt: new Date().toISOString(),
    };
  }

  return null;
}
