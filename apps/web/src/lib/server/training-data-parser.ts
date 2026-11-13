/**
 * 训练数据文本协议统一解析模块。
 *
 * 背景：TrainingPlan 的 feedback/nextAction/description 字段以 `key:value` 换行
 * 文本协议承载结构化数据（scoreSource、evidence、followUpFromTaskId 等）。
 * 历史上该解析逻辑散落在 training-tasks/route.ts、preparation-case-service.ts、
 * training-task-service.ts 三处，此处统一为单一实现。
 *
 * 注意：协议格式（key 名、行格式）是跨文件的数据契约，改动前必须确认所有读写方。
 */

/** 从 feedback 文本中按 `key:` 行提取字段值（如 evidence、completionLevel、reviewerNote）。 */
export function getFeedbackField(feedback: string | null | undefined, key: string): string {
  if (!feedback) return "";
  const line = feedback.split("\n").find((item) => item.startsWith(`${key}:`));
  return line ? line.replace(`${key}:`, "").trim() : "";
}

/** 从 feedback + nextAction 文本中提取评分来源（ai_scored / self_reported / manual）。 */
export function getScoreSource(feedback: string | null | undefined, nextAction: string | null | undefined): string {
  const text = `${feedback || ""}\n${nextAction || ""}`;
  const match = text.match(/scoreSource:([a-zA-Z0-9_-]+)/);
  return match?.[1] || "";
}

export interface FollowUpMeta {
  isFollowUp: true;
  followUpFromTaskId: string;
  followUpLowDimension: string;
  followUpLowScore: number;
  followUpReason: string;
  followUpRecommendedTaskType: string;
}

/** 从 description 文本中解析 follow_up 追问任务的元数据；非 follow_up 返回 null。 */
export function parseFollowUpMeta(description: string | null | undefined): FollowUpMeta | null {
  if (!description) return null;
  const fromId = description.match(/followUpFromTaskId:([^\n]+)/)?.[1];
  if (!fromId) return null;
  return {
    isFollowUp: true as const,
    followUpFromTaskId: fromId,
    followUpLowDimension: description.match(/followUpLowDimension:([^\n]+)/)?.[1] || "",
    followUpLowScore: Number(description.match(/followUpLowScore:([^\n]+)/)?.[1]) || 0,
    followUpReason: description.match(/followUpReason:([^\n]+)/)?.[1] || "",
    followUpRecommendedTaskType: description.match(/followUpRecommendedTaskType:([^\n]+)/)?.[1] || "",
  };
}

/**
 * 旧版解析的兼容别名（preparation-case-service 历史实现）。
 * 字段为 parseFollowUpMeta 返回值的子集，直接复用统一实现。
 */
export const parseFollowUpMetaLocal = parseFollowUpMeta;
