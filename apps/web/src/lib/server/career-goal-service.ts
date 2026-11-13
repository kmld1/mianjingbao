import { prisma } from "@/lib/prisma";

export type CareerGoalInput = {
  targetRole: string;
  targetCompany?: string;
  targetIndustry?: string;
  deadline?: string | null;
  status?: string;
};

/** 取用户当前生效的目标岗位（status=active 最新一条），无则返回 null。 */
export async function getCareerGoal(userId: string) {
  return prisma.careerGoal.findFirst({
    where: { userId, status: "active" },
    orderBy: { updatedAt: "desc" },
  });
}

/** 设置目标岗位：已有 active 目标则原地更新，否则新建。 */
export async function upsertCareerGoal(userId: string, input: CareerGoalInput) {
  const existing = await prisma.careerGoal.findFirst({
    where: { userId, status: "active" },
    orderBy: { updatedAt: "desc" },
  });
  const data = {
    targetRole: input.targetRole.trim(),
    targetCompany: input.targetCompany?.trim() ?? "",
    targetIndustry: input.targetIndustry?.trim() ?? "",
    deadline: input.deadline ? new Date(input.deadline) : null,
    ...(input.status ? { status: input.status } : {}),
  };
  if (existing) {
    return prisma.careerGoal.update({ where: { id: existing.id }, data });
  }
  return prisma.careerGoal.create({ data: { ...data, userId } });
}
