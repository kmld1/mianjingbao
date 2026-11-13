import { NextResponse } from "next/server";
import { AIError, classifyProviderError, createChatTransport, normalizeProviderConfig } from "@mianjingbao/ai";
import { errorResponse, successResponse } from "@/lib/api-contract";
import { aiDiagnosticInputSchema, getAiPolicy, getStoredAiProviders, resolveStoredApiKey } from "@/lib/server/ai-runtime";
import { guardLocalSettingsMutation } from "@/lib/server/setup-auth";

/** 仅拉取模型 ID；测试连接与模型列表都只使用固定元数据，不发送简历或训练内容。 */
export async function POST(request: Request) {
  const guard = await guardLocalSettingsMutation(request);
  if (guard) return guard;

  const parsed = aiDiagnosticInputSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(errorResponse("invalid_input", "validation_error"), { status: 400 });
  }
  const body = parsed.data;

  const [storedProviders, policy] = await Promise.all([
    getStoredAiProviders(),
    getAiPolicy(),
  ]);
  const stored = body.id ? storedProviders.find((provider) => provider.id === body.id) : undefined;

  let input;
  if (stored) {
    input = { ...stored, apiKey: undefined };
  } else {
    if (!body.baseURL || !body.type) {
      return NextResponse.json(errorResponse("missing baseURL or type", "validation_error"), { status: 400 });
    }
    input = {
      id: "model-list-candidate",
      type: body.type,
      networkScope: body.networkScope,
      baseURL: body.baseURL,
      model: "model-list",
      apiKey: body.apiKey,
    };
  }

  let provider;
  try {
    provider = normalizeProviderConfig(input);
  } catch (err) {
    return NextResponse.json(
      errorResponse(err instanceof Error ? err.message : "invalid provider config", "validation_error"),
      { status: 400 }
    );
  }

  if (policy.mode === "local_only" && provider.networkScope !== "local") {
    return NextResponse.json(
      errorResponse("仅本地模式禁止连接云端模型；请先确认并启用云端。", "forbidden"),
      { status: 403 }
    );
  }

  if (stored) provider.apiKey = await resolveStoredApiKey(provider) ?? undefined;
  try {
    const models = await createChatTransport(provider).listModels(request.signal);
    return NextResponse.json(successResponse({
      models: Array.from(new Set(models)).sort((a, b) => a.localeCompare(b)).slice(0, 200),
      networkScope: provider.networkScope,
    }));
  } catch (err) {
    const aiError = err instanceof AIError ? err : classifyProviderError(err, provider.id);
    return NextResponse.json(
      errorResponse(aiError.message, aiError.code),
      { status: aiError.code === "AI_RATE_LIMIT" ? 429 : aiError.code === "AI_TIMEOUT" ? 504 : 502 }
    );
  }
}
