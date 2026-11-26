import type { ChatUsage } from "./usage";

export const AI_ERROR_CODES = [
  "AI_NOT_CONFIGURED",
  "AI_PROVIDER_UNREACHABLE",
  "AI_AUTH_FAILED",
  "AI_MODEL_NOT_FOUND",
  "AI_TIMEOUT",
  "AI_OUTPUT_INVALID",
  "AI_OUTPUT_TRUNCATED",
  "AI_OUTPUT_INCOMPLETE",
  "AI_RATE_LIMIT",
  "AI_PROVIDER_ERROR",
  "AI_ABORTED",
  "AI_STREAM_INTERRUPTED",
] as const;

export type AIErrorCode = (typeof AI_ERROR_CODES)[number];

const HTTP_STATUS_BY_CODE: Record<AIErrorCode, number> = {
  AI_NOT_CONFIGURED: 503,
  AI_PROVIDER_UNREACHABLE: 502,
  AI_AUTH_FAILED: 502,
  AI_MODEL_NOT_FOUND: 502,
  AI_TIMEOUT: 504,
  AI_OUTPUT_INVALID: 502,
  AI_OUTPUT_TRUNCATED: 422,
  AI_OUTPUT_INCOMPLETE: 422,
  AI_RATE_LIMIT: 429,
  AI_PROVIDER_ERROR: 502,
  AI_ABORTED: 408,
  AI_STREAM_INTERRUPTED: 502,
};

export function httpStatusFor(code: AIErrorCode): number {
  return HTTP_STATUS_BY_CODE[code];
}

export interface AIErrorOptions {
  providerId?: string;
  /** provider 原始 HTTP 状态（仅内部日志/metadata，不进入用户文案） */
  providerStatus?: number;
  /** provider 原始错误码（仅内部日志/metadata） */
  providerCode?: string;
  /** 内部 metadata（如 repairAttempts），仅日志使用 */
  extra?: Record<string, unknown>;
  /** Known usage reported before a transport failure. */
  usage?: ChatUsage | null;
}

export class AIError extends Error {
  readonly code: AIErrorCode;
  readonly providerId?: string;
  readonly providerStatus?: number;
  readonly providerCode?: string;
  readonly extra?: Record<string, unknown>;
  readonly usage?: ChatUsage | null;

  constructor(code: AIErrorCode, message: string, opts: AIErrorOptions = {}) {
    super(message);
    this.name = "AIError";
    this.code = code;
    this.providerId = opts.providerId;
    this.providerStatus = opts.providerStatus;
    this.providerCode = opts.providerCode;
    this.extra = opts.extra;
    this.usage = opts.usage;
  }
}

export function isOutputCompletionError(error: unknown): error is AIError & {
  code: "AI_OUTPUT_TRUNCATED" | "AI_OUTPUT_INCOMPLETE";
} {
  return error instanceof AIError && (error.code === "AI_OUTPUT_TRUNCATED" || error.code === "AI_OUTPUT_INCOMPLETE");
}

function connectionCauseCode(err: unknown): string | undefined {
  const cause = (err as { cause?: unknown } | null | undefined)?.cause;
  if (cause && typeof cause === "object") {
    const code = (cause as { code?: unknown }).code;
    if (typeof code === "string") return code;
  }
  return undefined;
}

/**
 * 将 provider/SDK 原始错误归一为 AIError。
 * 用户可见 message 不包含 provider 原始响应；原始状态/码只进入 metadata。
 */
export function classifyProviderError(err: unknown, providerId?: string): AIError {
  const e = err as { name?: string; message?: unknown; status?: number; code?: string; type?: string };
  const name = e?.name ?? "";
  const message = typeof e?.message === "string" ? e.message : "";
  const status = typeof e?.status === "number" ? e.status : undefined;
  const causeCode = connectionCauseCode(err);

  const constructorName = (err as { constructor?: { name?: string } })?.constructor?.name ?? "";

  if (
    name === "APIUserAbortError" ||
    name === "AbortError" ||
    constructorName === "APIUserAbortError" ||
    causeCode === "ABORT_ERR" ||
    /request was aborted/i.test(message)
  ) {
    return new AIError("AI_ABORTED", "请求已中止。", { providerId, providerStatus: status });
  }

  const kind = e?.code ?? e?.type;
  if (status === 401 || status === 403 || kind === "authentication_error" || kind === "permission_error") {
    return new AIError("AI_AUTH_FAILED", "模型服务认证失败，请检查 API Key 配置。", { providerId, providerStatus: status });
  }

  if (status === 404 || kind === "model_not_found" || kind === "not_found_error" || /model.*(not found|does not exist|不存在)/i.test(message)) {
    return new AIError("AI_MODEL_NOT_FOUND", "模型不存在，请检查模型名称配置。", { providerId, providerStatus: status });
  }

  if (status === 408 || status === 504 || name === "APIConnectionTimeoutError" || constructorName === "APIConnectionTimeoutError" || causeCode === "ETIMEDOUT") {
    return new AIError("AI_TIMEOUT", "模型请求超时，请稍后重试。", { providerId, providerStatus: status });
  }

  if (status === 429 || name === "RateLimitError" || kind === "rate_limit_error" || kind === "rate_limit_exceeded" || kind === "insufficient_quota") {
    return new AIError("AI_RATE_LIMIT", "模型服务限流，请稍后重试。", { providerId, providerStatus: status });
  }

  if (name === "APIConnectionError" || constructorName === "APIConnectionError" || causeCode === "ECONNREFUSED" || causeCode === "ENOTFOUND" || causeCode === "ECONNRESET" || /fetch failed|connection error/i.test(message)) {
    return new AIError("AI_PROVIDER_UNREACHABLE", "无法连接模型服务，请检查网络或 Base URL 配置。", { providerId, providerStatus: status });
  }

  return new AIError("AI_PROVIDER_ERROR", "模型服务返回错误，请稍后重试。", { providerId, providerStatus: status });
}
