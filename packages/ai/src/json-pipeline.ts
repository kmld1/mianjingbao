import type { ZodType } from "zod";
import { AIError } from "./errors";
import type { ChatRequest, ChatTransport, ChatUsage } from "./transport";

/** 从模型输出中提取 JSON：容忍 code fence 与前后散文本。 */
export function extractJsonFromContent(content: string): string | null {
  const text = content.trim();
  if (!text) return null;

  const tryParse = (candidate: string): string | null => {
    try {
      JSON.parse(candidate);
      return candidate;
    } catch {
      return null;
    }
  };

  const direct = tryParse(text);
  if (direct) return direct;

  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fenced?.[1]) {
    const parsed = tryParse(fenced[1].trim());
    if (parsed) return parsed;
  }

  const firstBrace = text.indexOf("{");
  const firstBracket = text.indexOf("[");
  const starts = [firstBrace, firstBracket].filter((i) => i >= 0);
  if (starts.length === 0) return null;
  const start = Math.min(...starts);
  const open = text[start];
  const close = open === "{" ? "}" : "]";
  const end = text.lastIndexOf(close);
  if (end <= start) return null;
  return tryParse(text.slice(start, end + 1));
}

function summarizeZodErrors(errors: unknown): string[] {
  if (!errors || typeof errors !== "object") return [];
  const issues = (errors as { issues?: { path?: (string | number)[]; message?: string }[] }).issues ?? [];
  return issues.slice(0, 8).map((issue) => {
    const path = (issue.path ?? []).join(".");
    return path ? `${path}: ${issue.message}` : (issue.message ?? "invalid");
  });
}

export interface JsonPipelineOptions<T> {
  transport: ChatTransport;
  request: ChatRequest;
  schema: ZodType<T>;
  maxRepairRounds?: number;
  /** 业务可选的 typed fallback（由调用方显式提供；runtime 记录 fallbackType=business）。 */
  fallback?: () => T;
}

export interface JsonPipelineResult<T> {
  data: T;
  repaired: boolean;
  repairAttempts: number;
  /** 使用了业务 fallback（不伪装成 AI 成功） */
  usedBusinessFallback: boolean;
  /** 最终一次成功调用的 token usage（repair 轮次的 usage 不计入，如实反映在 repairAttempts） */
  usage: ChatUsage | null;
}

export async function callWithJsonPipeline<T>(opts: JsonPipelineOptions<T>): Promise<JsonPipelineResult<T>> {
  const maxRepairRounds = opts.maxRepairRounds ?? 2;
  const providerId = opts.transport.provider.id;

  let raw = "";
  let repairAttempts = 0;
  let usage: ChatUsage | null = null;

  function extractAndParse(content: string): unknown {
    const extracted = extractJsonFromContent(content);
    if (!extracted) return null;
    try {
      return JSON.parse(extracted);
    } catch {
      return null;
    }
  }

  // transport 错误（含 AI_ABORTED 等）原样透传，pipeline 不吞、不 fallback
  let response = await opts.transport.createChatCompletion({
    ...opts.request,
    responseFormat: opts.transport.provider.capabilities.jsonMode ? { type: "json_object" } : undefined,
  });
  raw = response.content ?? "";
  usage = response.usage;

  let validation = opts.schema.safeParse(extractAndParse(raw));

  while (!validation.success && repairAttempts < maxRepairRounds) {
    const errors = summarizeZodErrors(validation.error);
    const repairMessages: ChatRequest["messages"] = [
      ...opts.request.messages,
      { role: "assistant", content: raw },
      {
        role: "user",
        content:
          `你上一次的输出无法通过校验。请只输出符合要求的 JSON，不要输出任何其他内容。\n` +
          `校验错误：\n${errors.join("\n")}\n` +
          `上一次输出：\n${raw}`,
      },
    ];
    response = await opts.transport.createChatCompletion({
      model: opts.request.model,
      messages: repairMessages,
      temperature: opts.request.temperature,
      maxTokens: opts.request.maxTokens,
      signal: opts.request.signal,
      responseFormat: opts.transport.provider.capabilities.jsonMode ? { type: "json_object" } : undefined,
    });
    raw = response.content ?? "";
    usage = response.usage;
    repairAttempts += 1;
    validation = opts.schema.safeParse(extractAndParse(raw));
  }

  if (validation.success) {
    return { data: validation.data, repaired: repairAttempts > 0, repairAttempts, usedBusinessFallback: false, usage };
  }

  if (opts.fallback) {
    return { data: opts.fallback(), repaired: repairAttempts > 0, repairAttempts, usedBusinessFallback: true, usage };
  }

  throw new AIError("AI_OUTPUT_INVALID", "模型输出无法解析为有效结果，请重试。", {
    providerId,
    extra: { repairAttempts },
  });
}
