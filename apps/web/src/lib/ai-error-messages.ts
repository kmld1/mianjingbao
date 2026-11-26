/**
 * AI 错误码 → i18n message key 安全解析器（白名单）。
 *
 * 禁止把任意 server string 直接传给 next-intl t()：未知 key 会先抛
 * MISSING_MESSAGE，`|| fallback` 无法兜底。任何未识别的错误码一律
 * 归一为通用 serviceError，绝不透传。
 */

const CANONICAL_TO_KEY: Record<string, string> = {
  AI_NOT_CONFIGURED: "aiNotConfigured",
  AI_PROVIDER_UNREACHABLE: "providerUnreachable",
  AI_AUTH_FAILED: "authFailed",
  AI_MODEL_NOT_FOUND: "modelNotFound",
  AI_TIMEOUT: "timeout",
  AI_OUTPUT_INVALID: "parseFailed",
  AI_OUTPUT_TRUNCATED: "streamReadError",
  AI_OUTPUT_INCOMPLETE: "streamReadError",
  AI_RATE_LIMIT: "rateLimited",
  AI_PROVIDER_ERROR: "serviceError",
  AI_ABORTED: "aborted",
  AI_STREAM_INTERRUPTED: "streamReadError",
};

/** legacy 错误码归一（Phase 3 之前的历史码） */
const LEGACY_TO_KEY: Record<string, string> = {
  model_error: "serviceError",
  provider_unknown_error: "serviceError",
  apiKeyMissing: "apiKeyMissing",
  api_key_missing: "apiKeyMissing",
  timeout: "timeout",
  provider_timeout: "timeout",
  rate_limited: "rateLimited",
  input_too_short: "inputTooShort",
  input_too_long: "inputTooLong",
  parse_failed: "parseFailed",
  provider_invalid_json: "parseFailed",
  analysis_validation_failed: "parseFailed",
  analysis_normalize_failed: "parseFailed",
  analysis_normalize_failed_after_repair: "parseFailed",
  analysis_runtime_failed: "analysisFailed",
  analysisFailed: "analysisFailed",
  no_analysis_result: "analysisFailed",
  plan_generation_failed: "planFailed",
  no_messages: "noMessages",
  quota_exceeded: "serviceError",
  payment_required: "serviceError",
  quota_attempt_failed: "serviceError",
  database_error: "serviceError",
  quota_error: "serviceError",
  service_error: "serviceError",
  serviceError: "serviceError",
  inputRequired: "inputRequired",
};

/**
 * 返回一个保证存在于 errors 命名空间的 message key。
 * 未知输入 → "serviceError"（通用文案），绝不返回未白名单的 key。
 */
export function resolveAIErrorMessageKey(raw: string | null | undefined): string {
  if (!raw) return "serviceError";
  if (CANONICAL_TO_KEY[raw]) return CANONICAL_TO_KEY[raw];
  if (LEGACY_TO_KEY[raw]) return LEGACY_TO_KEY[raw];
  return "serviceError";
}

/** resolver 用到的全部 message key（供 zh/en 完整性测试） */
export const AI_ERROR_MESSAGE_KEYS = Array.from(
  new Set([...Object.values(CANONICAL_TO_KEY), ...Object.values(LEGACY_TO_KEY)])
).sort();
