import { MAX_ORCHESTRATE_INPUT_CHARS } from "./ai-cost-limits";

export type OrchestrateInputValidationError = {
  error: "missing_fields" | "validation_error" | "input_too_long";
  message: string;
  limit?: number;
};

const CORE_TEXT_FIELDS = ["resumeText", "jobDescription", "task", "context", "prompt"] as const;
const LEGACY_TEXT_FIELDS = ["resume", "jd", "transcript"] as const;
const CONTEXT_TEXT_FIELDS = [...CORE_TEXT_FIELDS, ...LEGACY_TEXT_FIELDS, "companyName", "pressureMode", "jobType"] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function getNonEmptyText(value: unknown): string {
  return typeof value === "string" && value.trim().length > 0 ? value : "";
}

function getMessageContent(message: unknown): string {
  if (!isRecord(message)) return "";
  return getNonEmptyText(message.content);
}

function getMessagesInputLength(messages: unknown[]) {
  return messages.reduce<number>((total, message) => total + getMessageContent(message).length, 0);
}

function hasMessageContent(messages: unknown[]) {
  return messages.some((message) => getMessageContent(message).length > 0);
}

export function validateOrchestrateInput(body: unknown): OrchestrateInputValidationError | null {
  if (!isRecord(body)) {
    return { error: "missing_fields", message: "缺少必要输入，请补充任务内容后再试。" };
  }

  if (body.messages !== undefined && !Array.isArray(body.messages)) {
    return { error: "validation_error", message: "messages 必须是数组。" };
  }

  const messages = Array.isArray(body.messages) ? body.messages : [];
  const hasCoreText = CORE_TEXT_FIELDS.some((field) => getNonEmptyText(body[field]).length > 0);
  const hasLegacyText = LEGACY_TEXT_FIELDS.some((field) => getNonEmptyText(body[field]).length > 0);
  if (!hasCoreText && !hasLegacyText && !hasMessageContent(messages)) {
    return { error: "missing_fields", message: "缺少必要输入，请补充任务内容后再试。" };
  }

  const textLength = CONTEXT_TEXT_FIELDS.reduce<number>((total, field) => total + getNonEmptyText(body[field]).length, 0);
  const totalInputLength = textLength + getMessagesInputLength(messages);
  if (totalInputLength > MAX_ORCHESTRATE_INPUT_CHARS) {
    return {
      error: "input_too_long",
      message: "输入内容过长，请精简后再试。",
      limit: MAX_ORCHESTRATE_INPUT_CHARS,
    };
  }

  return null;
}

export function buildOrchestrateContext(body: Record<string, unknown>) {
  const labels: Array<[keyof typeof body, string]> = [
    ["resumeText", "简历"],
    ["resume", "简历"],
    ["jobDescription", "JD"],
    ["jd", "JD"],
    ["transcript", "面试记录"],
    ["task", "任务"],
    ["context", "补充背景"],
    ["prompt", "用户诉求"],
    ["companyName", "公司"],
    ["pressureMode", "压力模式"],
    ["jobType", "岗位类型"],
  ];
  const lines = labels
    .map(([field, label]) => {
      const value = getNonEmptyText(body[field]);
      return value ? `【${label}】${value}` : "";
    })
    .filter(Boolean);

  const messages = Array.isArray(body.messages) ? body.messages : [];
  for (const message of messages) {
    const content = getMessageContent(message);
    if (!content) continue;
    const role = isRecord(message) && message.role === "assistant" ? "助手" : "用户";
    lines.push(`【${role}消息】${content}`);
  }

  return lines.join("\n");
}
