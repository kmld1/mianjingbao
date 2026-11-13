/**
 * 训练任务当日去重（从 training-task-service 拆出，纯搬移不改逻辑）。
 */
import { prisma } from "../prisma";

/** 判断今日是否已存在同类任务（按 sourceType + weaknessDimension + caseId/sourceId）。 */
export async function isDuplicateToday(userId: string, sourceType: string, weaknessDimension: string, caseId?: string, sourceId?: string): Promise<boolean> {
  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);
  const count = await prisma.trainingPlan.count({
    where: {
      userId,
      sourceType,
      weaknessDimension,
      ...(caseId ? { caseId } : {}),
      ...(sourceId ? { sourceId } : {}),
      createdAt: { gte: todayStart },
    },
  });
  return count > 0;
}
