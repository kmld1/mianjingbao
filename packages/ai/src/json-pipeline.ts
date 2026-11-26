import type { ZodType } from "zod";
import { AIError } from "./errors";
import {
  classifyGenerationCompletion,
  requireCompleteGeneration,
  type ChatRequest,
  type ChatTransport,
  type GenerationCompletion,
} from "./transport";
import { summarizeUsage, type ChatUsage, type UsageSummary } from "./usage";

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
  rejectTruncatedOutput?: boolean;
  requireCompleteOutput?: boolean;
  /** Reports usage even when transport or validation ultimately fails. */
  onUsage?: (summary: UsageSummary) => void;
  /** 业务可选的 typed fallback（由调用方显式提供；runtime 记录 fallbackType=business）。 */
  fallback?: () => T;
}

export interface JsonPipelineResult<T> extends UsageSummary {
  data: T;
  completion: GenerationCompletion | null;
  repaired: boolean;
  repairAttempts: number;
  /** 使用了业务 fallback（不伪装成 AI 成功） */
  usedBusinessFallback: boolean;
}

export async function callWithJsonPipeline<T>(opts: JsonPipelineOptions<T>): Promise<JsonPipelineResult<T>> {
  const maxRepairRounds = opts.maxRepairRounds ?? 2;
  const providerId = opts.transport.provider.id;

  let repairAttempts = 0;
  const samples: (ChatUsage | null)[] = [];

  async function complete(request: ChatRequest) {
    if (request.signal?.aborted) throw new AIError("AI_ABORTED", "请求已中止。", { providerId });
    const index = samples.push(null) - 1;
    const response = await opts.transport.createChatCompletion(request);
    samples[index] = response.usage;
    if (request.signal?.aborted) throw new AIError("AI_ABORTED", "请求已中止。", { providerId });
    return response;
  }

  function validate(content: string, completion: GenerationCompletion) {
    if (opts.requireCompleteOutput) requireCompleteGeneration(completion, providerId);
    const truncated = opts.rejectTruncatedOutput && completion.kind === "truncated";
    return opts.schema.safeParse(truncated ? null : extractAndParse(content));
  }

  function extractAndParse(content: string): unknown {
    const extracted = extractJsonFromContent(content);
    if (!extracted) return null;
    try {
      return JSON.parse(extracted);
    } catch {
      return null;
    }
  }

  try {
    // transport 错误（含 AI_ABORTED 等）原样透传，pipeline 不吞、不 fallback
    let response = await complete({
      ...opts.request,
      responseFormat: opts.transport.provider.capabilities.jsonMode ? { type: "json_object" } : undefined,
    });
    let raw = response.content ?? "";
    let completion = classifyGenerationCompletion(response.finishReason);
    let validation = validate(raw, completion);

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
      response = await complete({
        model: opts.request.model,
        messages: repairMessages,
        temperature: opts.request.temperature,
        maxTokens: opts.request.maxTokens,
        signal: opts.request.signal,
        responseFormat: opts.transport.provider.capabilities.jsonMode ? { type: "json_object" } : undefined,
      });
      raw = response.content ?? "";
      repairAttempts += 1;
      completion = classifyGenerationCompletion(response.finishReason);
      validation = validate(raw, completion);
    }

    if (validation.success) {
      return { data: validation.data, completion, repaired: repairAttempts > 0, repairAttempts, usedBusinessFallback: false, ...summarizeUsage(samples) };
    }

    if (opts.fallback) {
      return { data: opts.fallback(), completion: null, repaired: repairAttempts > 0, repairAttempts, usedBusinessFallback: true, ...summarizeUsage(samples) };
    }

    throw new AIError("AI_OUTPUT_INVALID", "模型输出无法解析为有效结果，请重试。", {
      providerId,
      extra: { repairAttempts },
    });
  } finally {
    opts.onUsage?.(summarizeUsage(samples));
  }
}
