/**
 * SaaS 3.0 Phase 2：岗位竞争力评分服务（纯规则计算，零 AI 成本）。
 *
 * 五维：技术匹配 / 经验匹配 / 表达能力 / 项目深度 / 岗位匹配
 * → 综合竞争力 totalScore → Offer Probability（训练目标评分，非真实预测）
 * → level 等级 + gaps 差距 + improvementPath 提升路线。
 *
 * 每次调用重算并覆盖（每用户一条快照），失败返回上次缓存或默认值。
 */
import { prisma } from "../prisma";

const DIMENSION_KEYS = ["logic", "expression", "professionalism", "structure", "depth"] as const;
type DimKey = (typeof DIMENSION_KEYS)[number];

export interface ImprovementStep {
  dimension: string;
  action: string;
  targetScore: number;
  expectedTotal: number;
}

export interface OfferReadinessDTO {
  totalScore: number;
  techMatch: number;
  experienceMatch: number;
  expressionScore: number;
  projectDepth: number;
  roleMatch: number;
  probability: number;
  level: "strong" | "ready" | "developing" | "weak";
  gaps: string[];
  improvementPath: ImprovementStep[];
  updatedAt: string;
}

function clamp(value: number): number {
  return Math.min(100, Math.max(0, Math.round(value)));
}

function parseJsonArray(value: string): string[] {
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

const DIM_LABELS: Record<string, string> = {
  logic: "逻辑论证",
  expression: "表达能力",
  professionalism: "专业深度",
  structure: "结构化表达",
  depth: "项目深度",
  tech: "技术匹配",
  experience: "经验匹配",
  role: "岗位匹配",
};

const IMPROVEMENT_TEMPLATES: Record<string, { action: string; target: number }> = {
  expression: { action: "完成 3 次模拟面试，练习结构化表达与数据支撑", target: 8 },
  depth: { action: "对核心项目做 2 次深度深挖演练（project_deep_dive）", target: 8 },
  logic: { action: "完成技术模拟面试，练习分点论证与因果链表达", target: 7 },
  structure: { action: "用 STAR/总分总框架重写 2 个回答并复盘", target: 7 },
  professionalism: { action: "梳理岗位核心知识清单，每天补 2 个知识点", target: 6 },
  tech: { action: "完成 1 轮技术模拟面试 + 技术解释训练，补齐岗位技术栈差距", target: 6 },
  experience: { action: "完成 5 个训练任务并沉淀到成长档案，积累可讲的项目证据", target: 6 },
  role: { action: "基于 JD 差距更新简历与 STAR 素材，提升匹配度", target: 10 },
};

function toDTO(row: {
  updatedAt: Date;
  totalScore: number;
  techMatch: number;
  experienceMatch: number;
  expressionScore: number;
  projectDepth: number;
  roleMatch: number;
  probability: number;
  level: string;
  gaps: string;
  improvementPath: string;
}): OfferReadinessDTO {
  return {
    totalScore: row.totalScore,
    techMatch: row.techMatch,
    experienceMatch: row.experienceMatch,
    expressionScore: row.expressionScore,
    projectDepth: row.projectDepth,
    roleMatch: row.roleMatch,
    probability: row.probability,
    level: (row.level === "strong" || row.level === "ready" || row.level === "weak" ? row.level : "developing") as OfferReadinessDTO["level"],
    gaps: parseJsonArray(row.gaps),
    improvementPath: (() => {
      try {
        const parsed = JSON.parse(row.improvementPath);
        return Array.isArray(parsed) ? (parsed as ImprovementStep[]) : [];
      } catch {
        return [];
      }
    })(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** 重算并入库岗位竞争力（每用户一条快照）。失败回退上次缓存，再失败规则默认值。 */
export async function computeOfferReadiness(userId: string): Promise<OfferReadinessDTO> {
  const fallback = async () => {
    const existing = await prisma.offerReadiness.findUnique({ where: { userId } });
    if (existing) return toDTO(existing);
    return toDTO({
      updatedAt: new Date(),
      totalScore: 0,
      techMatch: 50,
      experienceMatch: 50,
      expressionScore: 50,
      projectDepth: 50,
      roleMatch: 50,
      probability: 0,
      level: "developing",
      gaps: "[]",
      improvementPath: "[]",
    });
  };

  try {
    const [careerGoal, analysis, skillProfiles, trainingPlans, interviewSessions] = await Promise.all([
      prisma.careerGoal.findFirst({ where: { userId, status: "active" }, orderBy: { updatedAt: "desc" } }),
      prisma.analysis.findFirst({ where: { userId }, orderBy: { createdAt: "desc" } }),
      prisma.skillProfile.findMany({ where: { userId } }),
      prisma.trainingPlan.findMany({ where: { userId } }),
      prisma.interviewSession.findMany({ where: { userId, status: "completed" } }),
    ]);

    // 能力值：SkillProfile 优先，回退最新 Analysis 五维，再回退 50
    const skillMap: Record<string, number> = {};
    for (const sp of skillProfiles) {
      const key = sp.skillKey.toLowerCase();
      if (DIMENSION_KEYS.includes(key as DimKey)) skillMap[key] = sp.score;
    }
    const dimScore = (key: DimKey): number => {
      const fromSkill = skillMap[key];
      if (typeof fromSkill === "number") return fromSkill;
      if (analysis) return analysis[key];
      return 50;
    };

    const logic = dimScore("logic");
    const expression = dimScore("expression");
    const professionalism = dimScore("professionalism");
    const depth = dimScore("depth");

    const completedTasks = trainingPlans.filter((t) => t.status === "completed");
    const deepDiveCount = completedTasks.filter((t) => t.taskType === "project_deep_dive").length;
    const interviewCount = interviewSessions.length;
    const avgInterviewScore = interviewCount > 0
      ? Math.round(interviewSessions.reduce((s, v) => s + (v.overallScore ?? 0), 0) / interviewCount)
      : 0;

    // 五维计算
    const techMatch = clamp(logic * 0.4 + professionalism * 0.3 + depth * 0.3);
    const experienceMatch = clamp(50 + completedTasks.length * 1.5 + interviewCount * 4);
    const expressionScore = clamp(expression);
    const projectDepth = clamp(depth + deepDiveCount * 3);
    const roleMatch = clamp(analysis?.jdMatchScore ?? 50);

    const totalScore = clamp(techMatch * 0.2 + experienceMatch * 0.15 + expressionScore * 0.2 + projectDepth * 0.2 + roleMatch * 0.25);
    const probability = totalScore;
    const level: OfferReadinessDTO["level"] = totalScore >= 80 ? "strong" : totalScore >= 65 ? "ready" : totalScore >= 50 ? "developing" : "weak";

    // 差距
    const gaps: string[] = [];
    if (techMatch < 65) gaps.push(`${DIM_LABELS.tech}不足（${techMatch}）`);
    if (experienceMatch < 65) gaps.push(`${DIM_LABELS.experience}偏少（${experienceMatch}）`);
    if (expressionScore < 65) gaps.push(`${DIM_LABELS.expression}待提升（${expressionScore}）`);
    if (projectDepth < 65) gaps.push(`${DIM_LABELS.depth}待深挖（${projectDepth}）`);
    if (roleMatch < 60) gaps.push(`${DIM_LABELS.role}与目标岗位有差距（${roleMatch}）`);
    if (gaps.length === 0) gaps.push("核心维度已达标，进入冲刺阶段");

    // 提升路线：按最弱维度排序取前 3
    const dimScores: Array<{ key: string; score: number }> = [
      { key: "tech", score: techMatch },
      { key: "experience", score: experienceMatch },
      { key: "expression", score: expressionScore },
      { key: "depth", score: projectDepth },
      { key: "role", score: roleMatch },
    ];
    const weakest = [...dimScores].sort((a, b) => a.score - b.score).slice(0, 3);
    const improvementPath: ImprovementStep[] = weakest.map((d) => {
      const tmpl = IMPROVEMENT_TEMPLATES[d.key] ?? { action: "完成针对性训练任务并复盘", target: 6 };
      const targetScore = clamp(d.score + tmpl.target);
      return {
        dimension: DIM_LABELS[d.key] ?? d.key,
        action: tmpl.action,
        targetScore,
        expectedTotal: clamp(totalScore + Math.round(tmpl.target * 0.6)),
      };
    });

    const data = {
      goalId: careerGoal?.id ?? "",
      totalScore,
      techMatch,
      experienceMatch,
      expressionScore,
      projectDepth,
      roleMatch,
      probability,
      level,
      gaps: JSON.stringify(gaps),
      improvementPath: JSON.stringify(improvementPath),
      meta: JSON.stringify({ avgInterviewScore, completedTasks: completedTasks.length, interviewCount }),
    };

    const row = await prisma.offerReadiness.upsert({
      where: { userId },
      create: { userId, ...data },
      update: data,
    });
    return toDTO(row);
  } catch (err) {
    console.error("[computeOfferReadiness] failed, fallback", err instanceof Error ? err.message.slice(0, 200) : String(err).slice(0, 200));
    return fallback();
  }
}

/** 只读当前快照（不重算）。 */
export async function getOfferReadiness(userId: string): Promise<OfferReadinessDTO | null> {
  const row = await prisma.offerReadiness.findUnique({ where: { userId } });
  return row ? toDTO(row) : null;
}
