import { NextResponse } from "next/server";
import { errorResponse, successResponse } from "@/lib/api-contract";
import { isCustomProviderType, normalizeProviderConfig, validateBaseURL } from "@mianjingbao/ai";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { getSecretConfig } from "@/lib/server/config-service";
import {
  bindLegacyProviderApiKey,
  encryptProviderApiKey,
  getAiPolicy,
  getStoredAiProviders,
  parseStoredAiProviders,
  resolveAiRuntimeConfig,
  storedAiProviderSchema,
  type AiPolicy,
  type StoredAiProvider,
} from "@/lib/server/ai-runtime";
import { maskSecret } from "@/lib/server/secret-store";
import { guardLocalSettingsMutation } from "@/lib/server/setup-auth";

const providerSchema = storedAiProviderSchema.extend({
  apiKey: z.string().optional(),
}).superRefine((value, ctx) => {
  if (isCustomProviderType(value.type) && !value.networkScope) {
    ctx.addIssue({
      code: "custom",
      path: ["networkScope"],
      message: "自定义接口必须明确选择本地或云端范围。",
    });
  }
});
type StoredProvider = z.infer<typeof providerSchema>;

const providerSettingsSchema = z.object({
  providers: z.array(providerSchema),
  policy: z.object({
    mode: z.enum(["local_only", "hybrid"]).default("local_only"),
    activeProviderId: z.string().nullable().optional(),
    fallback: z.array(z.string()).default([]),
  }).optional(),
  confirmCloud: z.boolean().optional(),
});

function parseConfig(value: string | undefined): unknown {
  try {
    return value === undefined ? null : JSON.parse(value);
  } catch {
    return null;
  }
}

function providerOrigin(input: StoredAiProvider | undefined): string | null {
  if (!input) return null;
  try {
    return new URL(normalizeProviderConfig(input).baseURL).origin;
  } catch {
    return null;
  }
}

function maskProvider(item: StoredProvider, hasKey: boolean): Record<string, unknown> {
  const { apiKey, ...rest } = item;
  return {
    ...rest,
    baseURL: validateBaseURL(item.baseURL.trim()).ok ? item.baseURL : "",
    apiKeyMasked: hasKey ? maskSecret(apiKey ?? "configured") : null,
  };
}

export async function GET(request: Request) {
  const guard = await guardLocalSettingsMutation(request);
  if (guard) return guard;

  const [stored, policy, runtime] = await Promise.all([getStoredAiProviders(), getAiPolicy(), resolveAiRuntimeConfig()]);
  const providers = await Promise.all(
    stored.map(async (item) => {
      const encrypted = await getSecretConfig(`secrets.ai.${item.id}`);
      return maskProvider(item, Boolean(encrypted));
    })
  );
  const effective = runtime.providers.find((provider) => provider.id === runtime.activeProviderId);
  return NextResponse.json(successResponse({
    providers,
    policy,
    runtime: {
      policyMode: runtime.policyMode,
      effectiveProviderId: runtime.activeProviderId,
      effectiveProviderName: effective?.name ?? null,
      effectiveModel: effective?.models.flash ?? null,
      cloudAllowed: runtime.policyMode === "hybrid",
      ...(runtime.configurationError ? { configurationError: runtime.configurationError } : {}),
    },
  }));
}

export async function PUT(request: Request) {
  const guard = await guardLocalSettingsMutation(request);
  if (guard) return guard;

  const parsed = providerSettingsSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      errorResponse(parsed.error.issues[0]?.message || "invalid_input", "validation_error"),
      { status: 400 }
    );
  }
  if (new Set(parsed.data.providers.map(({ id }) => id)).size !== parsed.data.providers.length) {
    return NextResponse.json(errorResponse("duplicate provider id", "validation_error"), { status: 400 });
  }
  const { providers, policy: requestedPolicy, confirmCloud } = parsed.data;
  const normalizedProviders: StoredProvider[] = [];

  for (const item of providers) {
    try {
      const normalized = normalizeProviderConfig(item);
      normalizedProviders.push({ ...item, baseURL: normalized.baseURL, networkScope: normalized.networkScope });
    } catch (err) {
      return NextResponse.json(
        errorResponse(err instanceof Error ? err.message : "invalid provider config", "validation_error"),
        { status: 400 }
      );
    }
  }
  const saved = await prisma.$transaction(async (tx) => {
    const credentialKeys = normalizedProviders.map((provider) => `secrets.ai.${provider.id}`);
    const configs = await tx.appConfig.findMany({ where: { key: { in: ["ai.policy", "ai.providers", ...credentialKeys] } } });
    const previousPolicy = parseConfig(configs.find(({ key }) => key === "ai.policy")?.value) as Partial<AiPolicy> | null;
    const mode = requestedPolicy?.mode ?? (previousPolicy?.mode === "hybrid" ? "hybrid" : "local_only");
    if (mode === "hybrid" && previousPolicy?.mode !== "hybrid" && confirmCloud !== true) return false;

    const previous = parseStoredAiProviders(parseConfig(configs.find(({ key }) => key === "ai.providers")?.value));
    const selection = requestedPolicy ? requestedPolicy.activeProviderId : previousPolicy?.activeProviderId;
    const selected = normalizedProviders.find((provider) => provider.id === selection && provider.enabled !== false);
    const priorSelection = previous.find((provider) => provider.id === selected?.id);
    const changedActiveCloud = selected?.networkScope === "cloud" && selected.id === previousPolicy?.activeProviderId
      && (priorSelection?.networkScope !== "cloud" || priorSelection.type !== selected.type
        || providerOrigin(priorSelection) !== new URL(selected.baseURL).origin);
    const localIds = new Set(normalizedProviders
      .filter((provider) => provider.enabled !== false && provider.networkScope === "local")
      .map((provider) => provider.id));
    const requestedFallback = requestedPolicy?.fallback ?? previousPolicy?.fallback;
    const policy: AiPolicy = {
      mode,
      activeProviderId: selected && !changedActiveCloud && (mode === "hybrid" || selected.networkScope === "local")
        ? selected.id : null,
      fallback: Array.isArray(requestedFallback) ? [...new Set(requestedFallback)].filter((id) => localIds.has(id)) : [],
    };

    const retainedKeys: string[] = [];
    for (const item of normalizedProviders) {
      const key = `secrets.ai.${item.id}`;
      if (item.apiKey) {
        const value = encryptProviderApiKey(item.baseURL, item.apiKey);
        await tx.appConfig.upsert({ where: { key }, create: { key, value, category: "secrets" }, update: { value, category: "secrets" } });
        retainedKeys.push(key);
      } else if (providerOrigin(previous.find((provider) => provider?.id === item.id)) === new URL(item.baseURL).origin) {
        retainedKeys.push(key);
        const storedKey = configs.find((row) => row.key === key && row.category === "secrets");
        const bound = storedKey && bindLegacyProviderApiKey(item.baseURL, storedKey.value);
        if (bound) await tx.appConfig.update({ where: { key }, data: { value: bound } });
      }
    }
    await tx.appConfig.deleteMany({ where: { key: { startsWith: "secrets.ai.", notIn: retainedKeys } } });

    const providerValue = JSON.stringify(normalizedProviders.map(({ apiKey: _apiKey, ...item }) => item));
    await tx.appConfig.upsert({
      where: { key: "ai.providers" },
      create: { key: "ai.providers", value: providerValue, category: "ai" },
      update: { value: providerValue },
    });
    const value = JSON.stringify(policy);
    await tx.appConfig.upsert({ where: { key: "ai.policy" }, create: { key: "ai.policy", value, category: "ai" }, update: { value } });
    return true;
  }).catch(() => null);
  if (saved === null) {
    return NextResponse.json(errorResponse("无法保存模型配置，请检查本地资料库和密钥文件。", "internal_error"), { status: 500 });
  }
  if (!saved) return NextResponse.json(errorResponse("cloud_consent_required", "forbidden"), { status: 403 });

  const masked = await Promise.all(normalizedProviders.map(async (item) =>
    maskProvider(item, Boolean(await getSecretConfig(`secrets.ai.${item.id}`)))));
  return NextResponse.json(successResponse({ providers: masked }));
}
