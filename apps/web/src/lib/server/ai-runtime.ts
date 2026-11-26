import { prisma } from "@/lib/prisma";
import {
  AIError,
  PRESETS,
  PROVIDER_TYPES,
  callWithJsonPipeline,
  classifyGenerationCompletion,
  createChatTransport,
  getProviderPreset,
  normalizeProviderConfig,
  providerEndpoint,
  isOutputCompletionError,
  requireCompleteGeneration,
  summarizeUsage,
  updateGenerationCompletion,
  type ChatUsage,
  type GenerationCompletion,
  type UsageStatus,
  type UsageSummary,
  type ChatMessage,
  type ProviderConfig,
  type StreamChunk,
} from "@mianjingbao/ai";
import { z, type ZodType } from "zod";
import { getAppConfig, getSecretConfig } from "@/lib/server/config-service";
import { decryptSecret, encryptSecret } from "@/lib/server/secret-store";

export type AiPolicyMode = "local_only" | "hybrid";

export interface AiPolicy {
  mode: AiPolicyMode;
  activeProviderId?: string | null;
  fallback: string[];
}

export interface AiRuntimeConfig {
  providers: ProviderConfig[];
  activeProviderId: string | null;
  fallbackChain: string[];
  policyMode: AiPolicyMode;
  configurationError?: string;
}

export const storedAiProviderSchema = z.object({
  id: z.string().trim().min(1),
  name: z.string().optional(),
  type: z.enum(PROVIDER_TYPES),
  networkScope: z.enum(["local", "cloud"]).optional(),
  baseURL: z.string().min(1),
  model: z.string().trim().min(1),
  proModel: z.string().optional(),
  enabled: z.boolean().optional(),
});

export type StoredAiProvider = z.infer<typeof storedAiProviderSchema>;

export const aiDiagnosticInputSchema = storedAiProviderSchema.pick({
  id: true, type: true, networkScope: true, baseURL: true, model: true,
}).partial().extend({ apiKey: z.string().optional() });

export function parseStoredAiProviders(raw: unknown): StoredAiProvider[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item) => {
    const parsed = storedAiProviderSchema.safeParse(item);
    if (!parsed.success) return [];
    const provider = parsed.data;
    // Use the same scope older versions inferred, including cloud for custom connections.
    return [{ ...provider, networkScope: provider.networkScope ?? getProviderPreset(provider.type).networkScope ?? "cloud" }];
  });
}

export async function getStoredAiProviders(): Promise<StoredAiProvider[]> {
  return parseStoredAiProviders(await getAppConfig<unknown>("ai.providers", []));
}

function envConfiguredProviders(): ProviderConfig[] {
  const providers: ProviderConfig[] = [];
  if (process.env.DEEPSEEK_API_KEY) {
    providers.push({
      ...PRESETS.deepseek,
      baseURL: process.env.DEEPSEEK_BASE_URL || PRESETS.deepseek.baseURL,
      apiKey: process.env.DEEPSEEK_API_KEY,
      models: {
        flash: process.env.DEEPSEEK_FLASH_MODEL || process.env.DEEPSEEK_FAST_MODEL || process.env.DEEPSEEK_DEFAULT_MODEL || PRESETS.deepseek.models.flash,
        pro: process.env.DEEPSEEK_PRO_MODEL || process.env.DEEPSEEK_DEEP_MODEL,
      },
    });
  }
  if (process.env.QWEN_API_KEY || process.env.DASHSCOPE_API_KEY) {
    providers.push({
      ...PRESETS.qwen,
      baseURL: process.env.QWEN_BASE_URL || PRESETS.qwen.baseURL,
      apiKey: process.env.QWEN_API_KEY || process.env.DASHSCOPE_API_KEY,
      models: {
        flash: process.env.QWEN_FLASH_MODEL || PRESETS.qwen.models.flash,
        pro: process.env.QWEN_PRO_MODEL,
      },
    });
  }
  return providers;
}

async function storedProviders(raw: StoredAiProvider[], mode: AiPolicyMode) {
  const providers: ProviderConfig[] = [];
  const invalid = new Map<string, string>();
  for (const item of raw) {
    if (item.enabled === false || (mode === "local_only" && item.networkScope !== "local")) continue;
    try {
      const provider = normalizeProviderConfig(item);
      providers.push({ ...provider, apiKey: await resolveStoredApiKey(provider) ?? undefined });
    } catch (error) {
      invalid.set(item.id, error instanceof Error ? error.message : "模型配置无效，请在设置中检查连接。");
    }
  }
  return { providers, invalid };
}

const ORIGIN_BOUND_SECRET_PREFIX = "origin-v1:";

export function encryptProviderApiKey(baseURL: string, apiKey: string): string {
  const origin = new URL(baseURL).origin;
  return ORIGIN_BOUND_SECRET_PREFIX + encryptSecret(JSON.stringify({ origin, apiKey }));
}

export function bindLegacyProviderApiKey(baseURL: string, encrypted: string): string | null {
  if (encrypted.startsWith(ORIGIN_BOUND_SECRET_PREFIX)) return null;
  try {
    return encryptProviderApiKey(baseURL, decryptSecret(encrypted));
  } catch {
    // An unreadable historical key is preserved until the user supplies a replacement.
    return null;
  }
}

export async function resolveStoredApiKey(provider: Pick<ProviderConfig, "id" | "baseURL">): Promise<string | null> {
  try {
    const key = `secrets.ai.${provider.id}`;
    const encrypted = await getSecretConfig(key);
    if (!encrypted) return null;
    const origin = new URL(provider.baseURL).origin;
    if (!encrypted.startsWith(ORIGIN_BOUND_SECRET_PREFIX)) {
      // Legacy ciphertext has no origin. Read its current metadata and ciphertext together.
      const rows = await prisma.appConfig.findMany({ where: { key: { in: ["ai.providers", key] } } });
      const current = rows.find((row) => row.key === key && row.category === "secrets");
      if (current?.value !== encrypted) return null;
      const stored = parseStoredAiProviders(JSON.parse(rows.find((row) => row.key === "ai.providers")?.value ?? "[]"))
        .find((item) => item.id === provider.id);
      if (!stored || new URL(normalizeProviderConfig(stored).baseURL).origin !== origin) return null;
      return decryptSecret(encrypted);
    }
    const value = JSON.parse(decryptSecret(encrypted.slice(ORIGIN_BOUND_SECRET_PREFIX.length)));
    return value?.origin === origin && typeof value?.apiKey === "string" ? value.apiKey : null;
  } catch {
    console.error("[ai-runtime] 模型密钥无法解密，请重新配置。");
    return null;
  }
}

export async function getAiPolicy(): Promise<AiPolicy> {
  const policy = await getAppConfig<Partial<AiPolicy> | null>("ai.policy", null);
  return {
    mode: policy?.mode === "hybrid" ? "hybrid" : "local_only",
    activeProviderId: typeof policy?.activeProviderId === "string" || policy?.activeProviderId === null ? policy.activeProviderId : undefined,
    fallback: Array.isArray(policy?.fallback) ? policy.fallback.filter((id) => typeof id === "string") : [],
  };
}

/** Desktop cloud connections require an explicit selection. Legacy fallback is local to local only. */
export async function resolveAiRuntimeConfig(): Promise<AiRuntimeConfig> {
  const [policy, stored] = await Promise.all([getAiPolicy(), getStoredAiProviders()]);
  const storedIds = new Set(stored.map((provider) => provider.id));
  const env = policy.mode === "hybrid"
    ? envConfiguredProviders().filter((provider) => !storedIds.has(provider.id))
    : [];
  const { providers: configured, invalid } = await storedProviders(stored, policy.mode);
  const providers = [...configured, ...env];
  const legacyDevDefault = policy.activeProviderId === undefined && process.env.MIANJINGBAO_DESKTOP_MODE !== "1" ? env[0] : undefined;
  const active = providers.find((provider) => provider.id === policy.activeProviderId)
    ?? configured.find((provider) => provider.networkScope === "local")
    ?? legacyDevDefault;
  let configurationError = policy.activeProviderId ? invalid.get(policy.activeProviderId) : undefined;
  if (!configurationError && active) {
    try {
      providerEndpoint(active.type, active.networkScope, active.baseURL);
    } catch (error) {
      configurationError = error instanceof Error ? error.message : "模型配置无效，请在设置中检查连接。";
    }
  }
  if (configurationError) {
    return { providers, activeProviderId: null, fallbackChain: [], policyMode: policy.mode, configurationError };
  }
  const localIds = new Set(configured.filter((provider) => provider.networkScope === "local").map((provider) => provider.id));
  const fallbackChain = active?.networkScope === "local"
    ? [...new Set(policy.fallback)].filter((id) => id !== active.id && localIds.has(id))
    : [];
  return { providers, activeProviderId: active?.id ?? null, fallbackChain, policyMode: policy.mode };
}

export interface RunMeta extends UsageMetrics {
  providerId: string;
  model: string;
  modelTier: "flash" | "pro";
  latencyMs: number;
  fallbackUsed: boolean;
  repaired: boolean;
  repairAttempts: number;
  usedBusinessFallback: boolean;
  usageAvailable: boolean;
}

export interface RunAIOptions<T> {
  taskType: string;
  userId?: string;
  requestId?: string;
  modelTier?: "flash" | "pro";
  messages: ChatMessage[];
  schema?: ZodType<T>;
  maxRepairRounds?: number;
  rejectTruncatedOutput?: boolean;
  requireCompleteOutput?: boolean;
  fallback?: () => T;
  signal?: AbortSignal;
}

export class AiNotConfiguredError extends AIError {
  constructor() {
    super("AI_NOT_CONFIGURED", "尚未配置 AI 模型。请先完成 AI Provider 设置。");
  }
}

interface UsageMetrics extends ChatUsage {
  usageStatus: UsageStatus;
  requestCount: number;
  estimatedCostCNY: number | null;
  costStatus: "estimated" | "unknown";
}

function usageMetrics(provider: ProviderConfig, model: string, summary: UsageSummary): UsageMetrics {
  const { usage, usageStatus, requestCount } = summary;
  const promptTokens = usage?.promptTokens ?? null;
  const completionTokens = usage?.completionTokens ?? null;
  const totalTokens = usage?.totalTokens ?? null;
  const preset = PRESETS[provider.type];
  // The existing preset prices are for its default model and endpoint only.
  const price = provider.baseURL === preset.baseURL && model === preset.models.flash ? preset.costPer1kTokens : undefined;
  const estimatedCostCNY = price && usageStatus === "complete" && promptTokens !== null && completionTokens !== null
    ? (promptTokens * price.input + completionTokens * price.output) / 1000
    : null;
  return {
    promptTokens, completionTokens, totalTokens, usageStatus, requestCount, estimatedCostCNY,
    costStatus: estimatedCostCNY === null ? "unknown" : "estimated",
  };
}

interface AttemptLog extends UsageMetrics {
  providerId: string;
  model: string;
  modelTier: "flash" | "pro";
  isFallback: boolean;
  latencyMs: number;
  success: boolean;
  errorCode: string;
  routeReason: string;
}

async function writeAttemptLog(opts: { taskType: string; userId?: string; requestId?: string } & AttemptLog): Promise<void> {
  try {
    await prisma.aiCallLog.create({
      data: {
        userId: opts.userId ?? "",
        requestId: opts.requestId ?? "",
        endpoint: opts.taskType,
        taskType: opts.taskType,
        providerId: opts.providerId,
        model: opts.model,
        modelTier: opts.modelTier,
        isFallback: opts.isFallback,
        promptTokens: opts.promptTokens,
        completionTokens: opts.completionTokens,
        totalTokens: opts.totalTokens,
        estimatedCostCNY: opts.estimatedCostCNY,
        usageStatus: opts.usageStatus,
        costStatus: opts.costStatus,
        requestCount: opts.requestCount,
        latencyMs: opts.latencyMs,
        success: opts.success,
        errorCode: opts.errorCode,
        routeReason: opts.routeReason,
      },
    });
  } catch {
    console.error("[ai-runtime] AiCallLog 写入失败（不影响主流程）。");
  }
}

/** Web AI 唯一入口：provider 选择、显式 fallback、observability、local-only 硬边界。 */
export async function runAI<T>(opts: RunAIOptions<T>): Promise<{ data: T; meta: RunMeta; completion: GenerationCompletion | null }> {
  const config = await resolveAiRuntimeConfig();
  if (config.configurationError) throw new AIError("AI_PROVIDER_UNREACHABLE", config.configurationError);
  if (!config.activeProviderId) {
    throw new AiNotConfiguredError();
  }

  const modelTier = opts.modelTier ?? "flash";
  const chainIds = [config.activeProviderId, ...config.fallbackChain];
  const seenAttempts = new Set<string>();

  let lastError: AIError | null = null;
  for (const [index, providerId] of chainIds.entries()) {
    if (seenAttempts.has(providerId)) continue;
    seenAttempts.add(providerId);
    const provider = config.providers.find((p) => p.id === providerId);
    if (!provider) continue;
    const model = modelTier === "pro" ? (provider.models.pro ?? provider.models.flash) : provider.models.flash;
    const isFallback = index > 0;
    const startedAt = Date.now();
    let summary = summarizeUsage([]);

    try {
      const result = await executeWithSchema<T>({
        transport: createChatTransport(provider),
        model,
        messages: opts.messages,
        schema: opts.schema,
        maxRepairRounds: opts.maxRepairRounds,
        rejectTruncatedOutput: opts.rejectTruncatedOutput,
        requireCompleteOutput: opts.requireCompleteOutput,
        onUsage: (usage) => { summary = usage; },
        fallback: opts.fallback,
        signal: opts.signal,
      });

      const metrics = usageMetrics(provider, model, summary);

      await writeAttemptLog({
        taskType: opts.taskType,
        userId: opts.userId,
        requestId: opts.requestId,
        providerId,
        model,
        modelTier,
        isFallback,
        ...metrics,
        latencyMs: Date.now() - startedAt,
        success: true,
        errorCode: "",
        routeReason: "",
      });

      return {
        data: result.data,
        completion: result.completion,
        meta: {
          providerId,
          model,
          modelTier,
          latencyMs: Date.now() - startedAt,
          ...metrics,
          fallbackUsed: isFallback,
          repaired: result.repaired,
          repairAttempts: result.repairAttempts,
          usedBusinessFallback: result.usedBusinessFallback,
          usageAvailable: summary.usage !== null,
        },
      };
    } catch (err) {
      const aiError = err instanceof AIError ? err : new AIError("AI_PROVIDER_ERROR", "模型服务返回错误，请稍后重试。", { providerId });
      lastError = aiError;
      await writeAttemptLog({
        taskType: opts.taskType,
        userId: opts.userId,
        requestId: opts.requestId,
        providerId,
        model,
        modelTier,
        isFallback,
        ...usageMetrics(provider, model, summary),
        latencyMs: Date.now() - startedAt,
        success: false,
        errorCode: aiError.code,
        routeReason: isFallback ? "fallback_failed" : "primary_failed",
      });
      // Model truncation and an unconfirmed finish go back to the caller without generating again.
      if (aiError.code === "AI_ABORTED" || opts.signal?.aborted || isOutputCompletionError(aiError)) {
        throw aiError;
      }
    }
  }

  throw lastError ?? new AiNotConfiguredError();
}

interface ExecuteResult<T> {
  data: T;
  completion: GenerationCompletion | null;
  repaired: boolean;
  repairAttempts: number;
  usedBusinessFallback: boolean;
}

async function executeWithSchema<T>(opts: {
  transport: ReturnType<typeof createChatTransport>;
  model: string;
  messages: ChatMessage[];
  schema?: ZodType<T>;
  maxRepairRounds?: number;
  rejectTruncatedOutput?: boolean;
  requireCompleteOutput?: boolean;
  onUsage: (summary: UsageSummary) => void;
  fallback?: () => T;
  signal?: AbortSignal;
}): Promise<ExecuteResult<T>> {
  const request = {
    model: opts.model,
    messages: opts.messages,
    signal: opts.signal,
    temperature: 0.1,
  };

  if (!opts.schema) {
    if (request.signal?.aborted) throw new AIError("AI_ABORTED", "请求已中止。", { providerId: opts.transport.provider.id });
    let usage: ChatUsage | null = null;
    let response;
    try {
      response = await opts.transport.createChatCompletion(request);
      usage = response.usage;
    } finally {
      opts.onUsage(summarizeUsage([usage]));
    }
    const completion = classifyGenerationCompletion(response.finishReason);
    if (opts.requireCompleteOutput) requireCompleteGeneration(completion, opts.transport.provider.id);
    return {
      data: (response.content ?? "") as T,
      completion,
      repaired: false,
      repairAttempts: 0,
      usedBusinessFallback: false,
    };
  }

  return callWithJsonPipeline<T>({
    transport: opts.transport,
    request,
    schema: opts.schema,
    maxRepairRounds: opts.maxRepairRounds,
    rejectTruncatedOutput: opts.rejectTruncatedOutput,
    requireCompleteOutput: opts.requireCompleteOutput,
    onUsage: opts.onUsage,
    fallback: opts.fallback,
  });
}

/** 流式执行：首个用户可见 token 发出后禁止 fallback，中断一律 AI_STREAM_INTERRUPTED。 */
export async function runAIStream(opts: {
  taskType: string;
  userId?: string;
  requestId?: string;
  modelTier?: "flash" | "pro";
  messages: ChatMessage[];
  signal?: AbortSignal;
  onDelta?: (delta: string) => void;
  requireCompleteOutput?: boolean;
}): Promise<{ meta: RunMeta; stream: AsyncIterable<StreamChunk> }> {
  const config = await resolveAiRuntimeConfig();
  if (config.configurationError) throw new AIError("AI_PROVIDER_UNREACHABLE", config.configurationError);
  if (!config.activeProviderId) throw new AiNotConfiguredError();
  const provider = config.providers.find((p) => p.id === config.activeProviderId)!;
  const modelTier = opts.modelTier ?? "flash";
  const model = modelTier === "pro" ? (provider.models.pro ?? provider.models.flash) : provider.models.flash;
  const transport = createChatTransport(provider);
  const startedAt = Date.now();

  let firstDeltaEmitted = false;
  let usage: ChatUsage | null = null;
  let dispatched = false;
  let completion = classifyGenerationCompletion(null);

  const stream = (async function* (): AsyncGenerator<StreamChunk> {
    try {
      if (opts.signal?.aborted) throw new AIError("AI_ABORTED", "请求已中止。", { providerId: provider.id });
      dispatched = true;
      for await (const chunk of transport.createStream({ model, messages: opts.messages, signal: opts.signal })) {
        if (!firstDeltaEmitted && chunk.delta) {
          firstDeltaEmitted = true;
        }
        if (chunk.usage) usage = chunk.usage;
        if (opts.requireCompleteOutput) completion = updateGenerationCompletion(completion, chunk.finishReason);
        if (opts.onDelta && chunk.delta) opts.onDelta(chunk.delta);
        yield chunk;
      }
      // 部分 OpenAI-compatible SDK 在 abort 时以正常结束代替抛错：此处显式把 abort 归为失败（首个 token 后 → AI_STREAM_INTERRUPTED），避免被误记为成功。
      if (opts.signal?.aborted) {
        throw new AIError(
          firstDeltaEmitted ? "AI_STREAM_INTERRUPTED" : "AI_ABORTED",
          firstDeltaEmitted ? "AI 回答中断，请重试。" : "请求已中止。",
          { providerId: provider.id }
        );
      }
      if (opts.requireCompleteOutput) requireCompleteGeneration(completion, provider.id);
      await writeAttemptLog({
        taskType: opts.taskType,
        userId: opts.userId,
        requestId: opts.requestId,
        providerId: provider.id,
        model,
        modelTier,
        isFallback: false,
        ...usageMetrics(provider, model, summarizeUsage([usage])),
        latencyMs: Date.now() - startedAt,
        success: true,
        errorCode: "",
        routeReason: "",
      });
    } catch (err) {
      const aiError =
        err instanceof AIError
          ? err
          : new AIError("AI_PROVIDER_ERROR", "模型服务返回错误，请稍后重试。", { providerId: provider.id });
      const interrupted = firstDeltaEmitted && !isOutputCompletionError(aiError);
      const errorCode = interrupted ? "AI_STREAM_INTERRUPTED" : aiError.code;
      usage = aiError.usage ?? usage;
      await writeAttemptLog({
        taskType: opts.taskType,
        userId: opts.userId,
        requestId: opts.requestId,
        providerId: provider.id,
        model,
        modelTier,
        isFallback: false,
        ...usageMetrics(provider, model, summarizeUsage(dispatched ? [usage] : [])),
        latencyMs: Date.now() - startedAt,
        success: false,
        errorCode,
        routeReason: isOutputCompletionError(aiError)
          ? "stream_incomplete_output"
          : firstDeltaEmitted ? "stream_interrupted_no_fallback" : "stream_failed_before_first_token",
      });
      throw new AIError(errorCode, interrupted ? "AI 回答中断，请重试。" : aiError.message, {
        providerId: provider.id,
        providerStatus: aiError.providerStatus,
        providerCode: aiError.providerCode,
      });
    }
  })();

  return {
    stream,
    meta: {
      providerId: provider.id,
      model,
      modelTier,
      latencyMs: 0,
      ...usageMetrics(provider, model, summarizeUsage([])),
      fallbackUsed: false,
      repaired: false,
      repairAttempts: 0,
      usedBusinessFallback: false,
      usageAvailable: false,
    },
  };
}

