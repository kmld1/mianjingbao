import { NextResponse } from "next/server";
import { AIError, classifyProviderError, createChatTransport, normalizeProviderConfig } from "@mianjingbao/ai";
import { errorResponse, successResponse } from "@/lib/api-contract";
import { aiDiagnosticInputSchema, getAiPolicy, getStoredAiProviders, resolveStoredApiKey } from "@/lib/server/ai-runtime";
import { guardLocalSettingsMutation } from "@/lib/server/setup-auth";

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

  let input: Parameters<typeof normalizeProviderConfig>[0];

  if (stored) {
    // 已保存 provider：只使用服务端配置与已存密钥，拒绝渲染进程改写的地址。
    input = { ...stored, apiKey: undefined };
  } else {
    if (!body.baseURL || !body.model) {
      return NextResponse.json(errorResponse("missing baseURL or model", "validation_error"), { status: 400 });
    }
    input = {
      id: body.id ?? "test-candidate",
      type: body.type ?? "openai-compatible",
      networkScope: body.networkScope,
      baseURL: body.baseURL,
      model: body.model,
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
      errorResponse("仅本地模式禁止连接云端模型；请先切换到混合模式并确认发送范围。", "forbidden"),
      { status: 403 }
    );
  }

  if (stored) provider.apiKey = await resolveStoredApiKey(provider) ?? undefined;
  const transport = createChatTransport(provider);
  const startedAt = Date.now();
  try {
    const result = await transport.createChatCompletion({
      model: provider.models.flash,
      messages: [{ role: "user", content: "只回复 ok" }],
      temperature: 0,
      maxTokens: 16,
      signal: request.signal,
    });
    if (!result.content?.trim()) {
      throw new AIError("AI_OUTPUT_INVALID", "模型未返回可用文本，请检查模型名称和配置。");
    }
    return NextResponse.json(
      successResponse({
        ok: true,
        provider: provider.id,
        model: provider.models.flash,
        networkScope: provider.networkScope,
        latencyMs: Date.now() - startedAt,
      })
    );
  } catch (err) {
    const aiError = err instanceof AIError ? err : classifyProviderError(err, provider.id);
    return NextResponse.json(
      errorResponse(aiError.message, aiError.code),
      { status: aiError.code === "AI_RATE_LIMIT" ? 429 : aiError.code === "AI_TIMEOUT" ? 504 : 502 }
    );
  }
}
