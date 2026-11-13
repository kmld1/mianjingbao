/**
 * 长期能力画像服务（SkillProfile）：跨 case 按 skillKey（弱点维度）聚合能力得分。
 *
 * - 写：EvidenceChain 写入时经 training-task-service.completeTrainingTask 同步调用
 *   updateSkillProfile（滚动加权平均 + 等级映射）
 * - 读：getSkillProfile 供成长档案展示
 */
import { prisma } from "../prisma";
import type { PrismaClient } from "@/generated/prisma/client";

const CORE_DIMENSIONS = new Set(["logic", "expression", "professionalism", "structure", "depth"]);

function normalizeSkillKey(dimension: string): string {
  const dim = (dimension || "").trim().toLowerCase();
  if (CORE_DIMENSIONS.has(dim)) return dim;
  const normalized = dim.replace(/\s+/g, "_").replace(/[^a-zA-Z0-9_一-龥]/g, "").slice(0, 40);
  return normalized || "general";
}

function levelForScore(score: number): string {
  if (score >= 85) return "strong";
  if (score >= 70) return "competent";
  return "developing";
}

export async function incrementSkillProfile(client: Pick<PrismaClient, "skillProfile">, userId: string, dimension: string, score: number): Promise<void> {
  const skillKey = normalizeSkillKey(dimension);
  const existing = await client.skillProfile.findUnique({
    where: { userId_skillKey: { userId, skillKey } },
    select: { score: true, evidenceCount: true },
  });
  const nextCount = (existing?.evidenceCount ?? 0) + 1;
  const nextScore = existing
    ? Math.round((existing.score * existing.evidenceCount + score) / nextCount)
    : Math.round(score);
  await client.skillProfile.upsert({
    where: { userId_skillKey: { userId, skillKey } },
    create: { userId, skillKey, score: nextScore, level: levelForScore(nextScore), evidenceCount: nextCount },
    update: { score: nextScore, level: levelForScore(nextScore), evidenceCount: nextCount },
  });
}

export async function updateSkillProfile(userId: string, dimension: string, score: number): Promise<void> {
  try {
    await incrementSkillProfile(prisma, userId, dimension, score);
  } catch (err) {
    console.error("[updateSkillProfile] failed", err instanceof Error ? err.message : String(err));
  }
}

export async function getSkillProfile(userId: string): Promise<Array<{ skillKey: string; score: number; level: string; evidenceCount: number; updatedAt: Date }>> {
  try {
    return await prisma.skillProfile.findMany({
      where: { userId },
      orderBy: { updatedAt: "desc" },
    });
  } catch (err) {
    console.error("[getSkillProfile] failed", err instanceof Error ? err.message : String(err));
    return [];
  }
}

export async function getCaseSkillProfile(userId: string, caseId: string) {
  const dimensions = await prisma.evidenceChain.groupBy({
    by: ["dimension"],
    where: { userId, caseId, memoryStatus: "active" },
    _avg: { score: true },
    _count: { _all: true },
  });
  return dimensions.map((dimension) => {
    const score = Math.round(dimension._avg.score ?? 0);
    return {
      skillKey: normalizeSkillKey(dimension.dimension),
      score,
      level: levelForScore(score),
      evidenceCount: dimension._count._all,
    };
  });
}
