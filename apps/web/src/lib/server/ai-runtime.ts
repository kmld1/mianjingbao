import { prisma } from "@/lib/prisma";
import {
  AIError,
  PRESETS,
  PROVIDER_TYPES,
  callWithJsonPipeline,
  createChatTransport,
  getProviderPreset,
  normalizeProviderConfig,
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

async function storedProviders(raw: StoredAiProvider[], mode: AiPolicyMode): Promise<ProviderConfig[]> {
  const providers: ProviderConfig[] = [];
  for (const item of raw) {
    if (item.enabled === false || (mode === "local_only" && item.networkScope !== "local")) continue;
    try {
      const provider = normalizeProviderConfig(item);
      providers.push({ ...provider, apiKey: await resolveStoredApiKey(provider) ?? undefined });
    } catch {
      console.error("[ai-runtime] 跳过无效模型配置，请在设置中检查连接。");
    }
  }
  return providers;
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
  const configured = await storedProviders(stored, policy.mode);
  const providers = [...configured, ...env];
  const legacyDevDefault = policy.activeProviderId === undefined && process.env.MIANJINGBAO_DESKTOP_MODE !== "1" ? env[0] : undefined;
  const active = providers.find((provider) => provider.id === policy.activeProviderId)
    ?? configured.find((provider) => provider.networkScope === "local")
    ?? legacyDevDefault;
  const localIds = new Set(configured.filter((provider) => provider.networkScope === "local").map((provider) => provider.id));
  const fallbackChain = active?.networkScope === "local"
    ? [...new Set(policy.fallback)].filter((id) => id !== active.id && localIds.has(id))
    : [];
  return { providers, activeProviderId: active?.id ?? null, fallbackChain, policyMode: policy.mode };
}

export interface RunMeta {
  providerId: string;
  model: string;
  modelTier: "flash" | "pro";
  latencyMs: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  estimatedCostCNY: number;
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
  fallback?: () => T;
  signal?: AbortSignal;
}

export class AiNotConfiguredError extends AIError {
  constructor() {
    super("AI_NOT_CONFIGURED", "尚未配置 AI 模型。请先完成 AI Provider 设置。");
  }
}

function costFor(provider: ProviderConfig, promptTokens: number, completionTokens: number): number {
  if (!provider.costPer1kTokens) return 0;
  return (promptTokens / 1000) * provider.costPer1kTokens.input + (completionTokens / 1000) * provider.costPer1kTokens.output;
}

interface AttemptLog {
  providerId: string;
  model: string;
  modelTier: "flash" | "pro";
  isFallback: boolean;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  estimatedCostCNY: number;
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
        latencyMs: opts.latencyMs,
        success: opts.success,
        errorCode: opts.errorCode,
        routeReason: opts.routeReason,
      },
    });
  } catch (err) {
    console.error("[ai-runtime] AiCallLog 写入失败（不影响主流程）:", err instanceof Error ? err.message : String(err));
  }
}

/** Web AI 唯一入口：provider 选择、显式 fallback、observability、local-only 硬边界。 */
export async function runAI<T>(opts: RunAIOptions<T>): Promise<{ data: T; meta: RunMeta }> {
  const config = await resolveAiRuntimeConfig();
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
    const transport = createChatTransport(provider);
    const model = modelTier === "pro" ? (provider.models.pro ?? provider.models.flash) : provider.models.flash;
    const isFallback = index > 0;
    const startedAt = Date.now();

    try {
      const result = await executeWithSchema<T>({
        transport,
        provider,
        model,
        messages: opts.messages,
        schema: opts.schema,
        maxRepairRounds: opts.maxRepairRounds,
        fallback: opts.fallback,
        signal: opts.signal,
      });

      const usage = result.usage;
      const promptTokens = usage?.promptTokens ?? 0;
      const completionTokens = usage?.completionTokens ?? 0;
      const estimatedCost = costFor(provider, promptTokens, completionTokens);
      const routeReasons: string[] = [];
      if (!usage) routeReasons.push("usage:unavailable");
      if (!provider.costPer1kTokens && provider.networkScope === "cloud") routeReasons.push("cost:unknown");

      await writeAttemptLog({
        taskType: opts.taskType,
        userId: opts.userId,
        requestId: opts.requestId,
        providerId,
        model,
        modelTier,
        isFallback,
        promptTokens,
        completionTokens,
        totalTokens: promptTokens + completionTokens,
        estimatedCostCNY: estimatedCost,
        latencyMs: Date.now() - startedAt,
        success: true,
        errorCode: "",
        routeReason: routeReasons.join(";"),
      });

      return {
        data: result.data,
        meta: {
          providerId,
          model,
          modelTier,
          latencyMs: Date.now() - startedAt,
          promptTokens,
          completionTokens,
          totalTokens: promptTokens + completionTokens,
          estimatedCostCNY: estimatedCost,
          fallbackUsed: isFallback,
          repaired: result.repaired,
          repairAttempts: result.repairAttempts,
          usedBusinessFallback: result.usedBusinessFallback,
          usageAvailable: Boolean(usage),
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
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        estimatedCostCNY: 0,
        latencyMs: Date.now() - startedAt,
        success: false,
        errorCode: aiError.code,
        routeReason: isFallback ? "fallback_failed" : "primary_failed",
      });
      // abort 永不 fallback
      if (aiError.code === "AI_ABORTED" || opts.signal?.aborted) {
        throw aiError;
      }
    }
  }

  throw lastError ?? new AiNotConfiguredError();
}

interface ExecuteResult<T> {
  data: T;
  usage: { promptTokens: number; completionTokens: number; totalTokens: number } | null;
  repaired: boolean;
  repairAttempts: number;
  usedBusinessFallback: boolean;
}

async function executeWithSchema<T>(opts: {
  transport: ReturnType<typeof createChatTransport>;
  provider: ProviderConfig;
  model: string;
  messages: ChatMessage[];
  schema?: ZodType<T>;
  maxRepairRounds?: number;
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
    const response = await opts.transport.createChatCompletion(request);
    return {
      data: (response.content ?? "") as T,
      usage: response.usage,
      repaired: false,
      repairAttempts: 0,
      usedBusinessFallback: false,
    };
  }

  const pipeline = await callWithJsonPipeline<T>({
    transport: opts.transport,
    request,
    schema: opts.schema,
    maxRepairRounds: opts.maxRepairRounds,
    fallback: opts.fallback,
  });
  return {
    data: pipeline.data,
    usage: pipeline.usage,
    repaired: pipeline.repaired,
    repairAttempts: pipeline.repairAttempts,
    usedBusinessFallback: pipeline.usedBusinessFallback,
  };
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
}): Promise<{ meta: RunMeta; stream: AsyncIterable<StreamChunk> }> {
  const config = await resolveAiRuntimeConfig();
  if (!config.activeProviderId) throw new AiNotConfiguredError();
  const provider = config.providers.find((p) => p.id === config.activeProviderId)!;
  const modelTier = opts.modelTier ?? "flash";
  const model = modelTier === "pro" ? (provider.models.pro ?? provider.models.flash) : provider.models.flash;
  const transport = createChatTransport(provider);
  const startedAt = Date.now();

  let firstDeltaEmitted = false;
  let promptTokens = 0;
  let completionTokens = 0;

  const stream = (async function* (): AsyncGenerator<StreamChunk> {
    try {
      for await (const chunk of transport.createStream({ model, messages: opts.messages, signal: opts.signal })) {
        if (!firstDeltaEmitted && chunk.delta) {
          firstDeltaEmitted = true;
        }
        if (chunk.usage) {
          promptTokens = chunk.usage.promptTokens;
          completionTokens = chunk.usage.completionTokens;
        }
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
      await writeAttemptLog({
        taskType: opts.taskType,
        userId: opts.userId,
        requestId: opts.requestId,
        providerId: provider.id,
        model,
        modelTier,
        isFallback: false,
        promptTokens,
        completionTokens,
        totalTokens: promptTokens + completionTokens,
        estimatedCostCNY: costFor(provider, promptTokens, completionTokens),
        latencyMs: Date.now() - startedAt,
        success: true,
        errorCode: "",
        routeReason: promptTokens + completionTokens === 0 ? "usage:unavailable" : "",
      });
    } catch (err) {
      const aiError =
        err instanceof AIError
          ? err
          : new AIError("AI_PROVIDER_ERROR", "模型服务返回错误，请稍后重试。", { providerId: provider.id });
      const errorCode = firstDeltaEmitted ? "AI_STREAM_INTERRUPTED" : aiError.code;
      await writeAttemptLog({
        taskType: opts.taskType,
        userId: opts.userId,
        requestId: opts.requestId,
        providerId: provider.id,
        model,
        modelTier,
        isFallback: false,
        promptTokens,
        completionTokens,
        totalTokens: promptTokens + completionTokens,
        estimatedCostCNY: 0,
        latencyMs: Date.now() - startedAt,
        success: false,
        errorCode,
        routeReason: firstDeltaEmitted ? "stream_interrupted_no_fallback" : "stream_failed_before_first_token",
      });
      throw new AIError(errorCode, firstDeltaEmitted ? "AI 回答中断，请重试。" : aiError.message, {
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
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      estimatedCostCNY: 0,
      fallbackUsed: false,
      repaired: false,
      repairAttempts: 0,
      usedBusinessFallback: false,
      usageAvailable: false,
    },
  };
}

