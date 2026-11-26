/**
 * 本地请求去重与结果重放。
 *
 * 旧版本以“quota”命名这些函数并附带永远放行的返回；个人本地版不再计费或
 * 限制次数，但请求 ID、持久结果重放、失败重试和所有者隔离仍需保留。
 * 持久事件名保持 quota_action_attempt，以便升级前未完成的请求继续重放。
 */
import { prisma } from "../prisma";

export type RequestActionType =
  | "analysis"
  | "reanalysis"
  | "mock_interview"
  | "match_analysis"
  | "action_plan"
  | "jd_breakdown"
  | "role_gap"
  | "star_story"
  | "question_gen"
  | "followup"
  | "weak_points"
  | "pressure_interview"
  | "company_style_sim"
  | "rejection_debrief"
  | "video_analysis"
  | "avatar_advanced"
  | "deep_agent"
  | "growth"
  | "sprint_plan"
  | "role_task"
  | "outcome_analysis";

export type RequestAttemptStatus = "success" | "failed";
export type RequestAttemptRecord = {
  status: RequestAttemptStatus;
  action: RequestActionType;
  actionId: string;
  createdAt: number;
  error?: string;
  data?: unknown;
};

export function getRequestActionId(request: Request, action: RequestActionType): string | undefined {
  const raw = request.headers.get("x-idempotency-key") || request.headers.get("x-request-id") || "";
  const normalized = raw.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 80);
  return normalized ? `${action}_${normalized}` : undefined;
}

function getAttemptEventId(userId: string, actionId: string) {
  return `quota_attempt_${userId}_${actionId}`.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 180);
}

export async function getStoredAttempt(userId: string, actionId?: string): Promise<RequestAttemptRecord | null> {
  if (!actionId) return null;
  const existing = await prisma.eventLog.findUnique({
    where: { id: getAttemptEventId(userId, actionId) },
  });
  if (!existing?.meta || existing.userId !== userId) return null;
  try {
    return JSON.parse(existing.meta) as RequestAttemptRecord;
  } catch {
    return null;
  }
}

export async function recordRequestAttempt(
  userId: string,
  action: RequestActionType,
  actionId: string | undefined,
  status: RequestAttemptStatus,
  payload: { error?: string; data?: unknown } = {}
) {
  if (!actionId) return;
  const eventId = getAttemptEventId(userId, actionId);
  const meta: RequestAttemptRecord = {
    status,
    action,
    actionId,
    createdAt: Date.now(),
    ...payload,
  };
  await prisma.eventLog.upsert({
    where: { id: eventId },
    update: {
      meta: JSON.stringify(meta),
    },
    create: {
      id: eventId,
      userId,
      event: "quota_action_attempt",
      meta: JSON.stringify(meta),
    },
  });
}