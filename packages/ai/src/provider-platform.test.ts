import { describe, expect, test, vi } from "vitest";
import {
  AIError,
  classifyProviderError,
  httpStatusFor,
} from "./errors";
import {
  CLAUDE_PRESET,
  DEEPSEEK_PRESET,
  KIMI_PRESET,
  LMSTUDIO_PRESET,
  OLLAMA_PRESET,
  QWEN_PRESET,
  getProviderProtocol,
  normalizeProviderConfig,
  validateBaseURL,
} from "./providers";
import { PROVIDER_PRESETS, getProviderPreset } from "./provider-catalog";

describe("provider presets", () => {
  test("deepseek is cloud with thinking capability and adapter params", () => {
    expect(DEEPSEEK_PRESET.type).toBe("deepseek");
    expect(DEEPSEEK_PRESET.networkScope).toBe("cloud");
    expect(DEEPSEEK_PRESET.capabilities.thinking).toBe(true);
    expect(DEEPSEEK_PRESET.requestParams).toEqual({ thinking: { type: "disabled" } });
    expect(DEEPSEEK_PRESET.baseURL).toBe("https://api.deepseek.com/v1");
  });

  test("qwen is cloud without thinking params", () => {
    expect(QWEN_PRESET.type).toBe("qwen");
    expect(QWEN_PRESET.networkScope).toBe("cloud");
    expect(QWEN_PRESET.requestParams).toBeUndefined();
  });

  test("ollama and lmstudio are local presets", () => {
    expect(OLLAMA_PRESET.networkScope).toBe("local");
    expect(OLLAMA_PRESET.baseURL).toBe("http://localhost:11434/v1");
    expect(LMSTUDIO_PRESET.networkScope).toBe("local");
    expect(LMSTUDIO_PRESET.baseURL).toBe("http://localhost:1234/v1");
  });

  test("local presets do not carry cloud-only request params", () => {
    expect(OLLAMA_PRESET.requestParams).toBeUndefined();
    expect(LMSTUDIO_PRESET.requestParams).toBeUndefined();
  });

  test("presets claim no multimodal capability without real support", () => {
    for (const preset of [DEEPSEEK_PRESET, QWEN_PRESET, OLLAMA_PRESET, LMSTUDIO_PRESET, CLAUDE_PRESET]) {
      expect(preset.capabilities.multimodal ?? false).toBe(false);
    }
  });

  test("claude uses the native messages protocol and never advertises json_object or temperature", () => {
    expect(CLAUDE_PRESET.type).toBe("claude");
    expect(getProviderProtocol("claude")).toBe("anthropic");
    expect(CLAUDE_PRESET.baseURL).toBe("https://api.anthropic.com");
    expect(CLAUDE_PRESET.capabilities.jsonMode ?? false).toBe(false);
    expect(CLAUDE_PRESET.capabilities.temperature).toBe(false);
  });

  test("Kimi keeps region-specific endpoints and never sends an arbitrary temperature", () => {
    const preset = getProviderPreset("kimi");
    expect(getProviderProtocol("kimi")).toBe("openai");
    expect(KIMI_PRESET.capabilities.temperature).toBe(false);
    expect(preset.regions?.map((region) => region.baseURL)).toEqual([
      "https://api.moonshot.cn/v1",
      "https://api.moonshot.ai/v1",
    ]);
  });

  test("custom presets have no implicit network scope", () => {
    for (const type of ["openai-compatible", "anthropic-compatible"] as const) {
      const preset = getProviderPreset(type);
      expect(preset.group).toBe("custom");
      expect(preset.networkScope).toBeUndefined();
    }
  });

  test("the catalog covers every provider type exactly once", () => {
    expect(new Set(PROVIDER_PRESETS.map((preset) => preset.type)).size).toBe(PROVIDER_PRESETS.length);
  });

  test.each([
    ["openai", "https://api.openai.com/v1", "gpt-5.6-terra", "openai"],
    ["deepseek", "https://api.deepseek.com/v1", "deepseek-flash", "openai"],
    ["qwen", "https://dashscope.aliyuncs.com/compatible-mode/v1", "qwen-plus", "openai"],
    ["glm", "https://open.bigmodel.cn/api/paas/v4", "glm-5.3-flash", "openai"],
    ["doubao", "https://ark.cn-beijing.volces.com/api/v3", "doubao-seed-2-1-pro-260915", "openai"],
    ["siliconflow", "https://api.siliconflow.cn/v1", "deepseek-ai/DeepSeek-V4-Flash", "openai"],
    ["gemini", "https://generativelanguage.googleapis.com/v1beta/openai", "gemini-3.8-flash", "openai"],
    ["claude", "https://api.anthropic.com", "claude-sonnet-5-5", "anthropic"],
  ] as const)("%s follows the documented endpoint/model/protocol", (type, baseURL, model, protocol) => {
    const preset = getProviderPreset(type);
    expect(preset.baseURL).toBe(baseURL);
    expect(preset.model).toBe(model);
    expect(getProviderProtocol(type)).toBe(protocol);
  });
});

describe("normalizeProviderConfig", () => {
  test("rejects credentials in query parameters and URL fragments", () => {
    for (const address of [
      "https://example.com/v1?API-KEY=secret",
      "https://example.com/v1?access_token=secret",
      "https://example.com/v1?subscription-key=secret",
      "https://example.com/v1?ocp-apim-subscription-key=secret",
      "https://example.com/v1#secret",
    ]) {
      expect(validateBaseURL(address).ok).toBe(false);
    }
    expect(validateBaseURL("https://example.com/v1/?api-version=2025-01-01").normalized)
      .toBe("https://example.com/v1?api-version=2025-01-01");
  });

  test("builds a custom openai-compatible instance with explicit scope", () => {
    const cfg = normalizeProviderConfig({
      id: "my-local-qwen",
      name: "本地 Qwen",
      type: "ollama",
      networkScope: "local",
      baseURL: "http://192.168.1.50:11434/v1",
      model: "qwen2.5:7b",
    });
    expect(cfg.id).toBe("my-local-qwen");
    expect(cfg.type).toBe("ollama");
    expect(cfg.networkScope).toBe("local");
    expect(cfg.enabled).toBe(true);
    expect(cfg.models).toEqual({ flash: "qwen2.5:7b" });
    expect(cfg.baseURL).toBe("http://192.168.1.50:11434/v1");
  });

  test("defaults scope to cloud for cloud types and local for local presets", () => {
    expect(normalizeProviderConfig({ id: "c1", type: "openai-compatible", baseURL: "https://x.example/v1", model: "m" }).networkScope).toBe("cloud");
    expect(normalizeProviderConfig({ id: "l1", type: "lmstudio", baseURL: "http://127.0.0.1:1234/v1", model: "m" }).networkScope).toBe("local");
  });

  test("rejects a public URL labeled as local", () => {
    expect(() =>
      normalizeProviderConfig({
        id: "mislabeled",
        type: "openai-compatible",
        networkScope: "local",
        baseURL: "https://api.deepseek.com/v1",
        model: "m",
      }),
    ).toThrow(/本机或私有网络/);
  });

  test("uses literal local addresses and rejects DNS names for local providers", () => {
    for (const baseURL of ["http://127.0.0.1:11434/v1", "http://192.168.1.50:11434/v1", "http://[fd00::1]:11434/v1", "http://[::1]:11434/v1"]) {
      expect(
        normalizeProviderConfig({ id: "local", type: "openai-compatible", networkScope: "local", baseURL, model: "m" }).networkScope,
      ).toBe("local");
    }
    expect(normalizeProviderConfig({ id: "local", type: "ollama", baseURL: "http://localhost:11434/v1", model: "m" }).baseURL).toBe("http://127.0.0.1:11434/v1");
    for (const baseURL of ["http://ollama.local:11434/v1", "http://[2001:4860::1]:11434/v1"]) {
      expect(() => normalizeProviderConfig({ id: "local", type: "ollama", baseURL, model: "m" })).toThrow(/本地范围|私有网络/);
    }
  });

  test("normalizes new vendor types with their protocol capabilities and adapter params", () => {
    const deepseek = normalizeProviderConfig({
      id: "deepseek-work",
      type: "deepseek",
      baseURL: "https://api.deepseek.com/v1",
      model: "deepseek-flash",
    });
    expect(deepseek.capabilities.thinking).toBe(true);
    expect(deepseek.requestParams).toEqual({ thinking: { type: "disabled" } });

    const claude = normalizeProviderConfig({
      id: "claude-work",
      type: "claude",
      baseURL: "https://api.anthropic.com",
      model: "claude-sonnet-5-5",
      networkScope: "cloud",
    });
    expect(getProviderProtocol(claude.type)).toBe("anthropic");
    expect(claude.capabilities.temperature).toBe(false);
  });

  test("local preset types cannot be saved as cloud", () => {
    expect(() => normalizeProviderConfig({
      id: "ollama-cloud",
      type: "ollama",
      networkScope: "cloud",
      baseURL: "https://example.com/v1",
      model: "m",
    })).toThrow(/本地/);
  });

  test("keeps id and type separate for multiple instances", () => {
    const a = normalizeProviderConfig({ id: "custom-1", type: "openai-compatible", baseURL: "https://a.example/v1", model: "m" });
    const b = normalizeProviderConfig({ id: "custom-2", type: "openai-compatible", baseURL: "https://b.example/v1", model: "m" });
    expect(a.id).not.toBe(b.id);
    expect(a.type).toBe(b.type);
  });

  test("rejects invalid base urls", () => {
    expect(() => normalizeProviderConfig({ id: "x", type: "openai-compatible", baseURL: "file:///etc/passwd", model: "m" })).toThrow(/http/);
    expect(() => normalizeProviderConfig({ id: "x", type: "openai-compatible", baseURL: "javascript:alert(1)", model: "m" })).toThrow(/http/);
    expect(() => normalizeProviderConfig({ id: "x", type: "openai-compatible", baseURL: "not a url", model: "m" })).toThrow(/url/i);
  });

  test("rejects embedded credentials in urls", () => {
    expect(() => normalizeProviderConfig({ id: "x", type: "openai-compatible", baseURL: "https://user:pass@x.example/v1", model: "m" })).toThrow(/单独的 API Key 字段/);
  });

  test("allows localhost and lan urls (local ai is a core need)", () => {
    for (const url of ["http://localhost:11434/v1", "http://127.0.0.1:11434/v1", "http://[::1]:11434/v1", "http://host.docker.internal:11434/v1", "http://192.168.1.50:11434/v1"]) {
      const result = validateBaseURL(url);
      expect(result.ok).toBe(true);
    }
  });
});

describe("ai error taxonomy", () => {
  test("classifies auth, model-not-found, timeout, rate limit, unreachable, abort", () => {
    const auth = new Error("401 Authentication") as Error & { status?: number };
    auth.status = 401;
    expect(classifyProviderError(auth, "deepseek").code).toBe("AI_AUTH_FAILED");

    const model404 = new Error("The model 'x' does not exist") as Error & { status?: number };
    model404.status = 404;
    expect(classifyProviderError(model404, "ollama").code).toBe("AI_MODEL_NOT_FOUND");

    const timeout = new Error("Request timed out") as Error & { status?: number; name?: string };
    timeout.status = 408;
    expect(classifyProviderError(timeout, "deepseek").code).toBe("AI_TIMEOUT");

    const rateLimit = new Error("429") as Error & { status?: number };
    rateLimit.status = 429;
    expect(classifyProviderError(rateLimit, "deepseek").code).toBe("AI_RATE_LIMIT");

    const refused = new Error("fetch failed") as Error & { cause?: unknown; name?: string };
    refused.name = "TypeError";
    refused.cause = { code: "ECONNREFUSED" };
    expect(classifyProviderError(refused, "ollama").code).toBe("AI_PROVIDER_UNREACHABLE");

    const aborted = new Error("aborted") as Error & { name?: string };
    aborted.name = "APIUserAbortError";
    expect(classifyProviderError(aborted, "deepseek").code).toBe("AI_ABORTED");
  });

  test("maps unknown provider failures to AI_PROVIDER_ERROR with internal metadata", () => {
    const weird = new Error("something") as Error & { status?: number };
    weird.status = 500;
    const classified = classifyProviderError(weird, "qwen");
    expect(classified.code).toBe("AI_PROVIDER_ERROR");
    expect(classified.providerId).toBe("qwen");
    expect(classified.providerStatus).toBe(500);
  });

  test("http status mapping is unified", () => {
    expect(httpStatusFor("AI_NOT_CONFIGURED")).toBe(503);
    expect(httpStatusFor("AI_TIMEOUT")).toBe(504);
    expect(httpStatusFor("AI_RATE_LIMIT")).toBe(429);
    expect(httpStatusFor("AI_OUTPUT_INVALID")).toBe(502);
    expect(httpStatusFor("AI_ABORTED")).toBe(408);
    expect(httpStatusFor("AI_STREAM_INTERRUPTED")).toBe(502);
    expect(httpStatusFor("AI_PROVIDER_ERROR")).toBe(502);
  });

  test("AIError carries code without leaking provider internals to users", () => {
    const err = new AIError("AI_AUTH_FAILED", "模型服务认证失败，请检查 API Key 配置。", {
      providerId: "deepseek",
      providerStatus: 401,
      providerCode: "invalid_api_key",
    });
    expect(err.message).not.toContain("invalid_api_key");
    expect(err.code).toBe("AI_AUTH_FAILED");
    expect(err.providerCode).toBe("invalid_api_key");
  });

  test("normalized model errors do not retain the provider response for logging", () => {
    const raw = Object.assign(new Error("private provider response"), {
      status: 400,
      code: "echoed-private-key",
      cause: new Error("echoed-private-answer"),
    });
    const err = classifyProviderError(raw);
    expect(err).not.toHaveProperty("cause");
    expect(err.providerCode).toBeUndefined();
    expect(err.message).not.toContain(raw.message);
  });
});

describe("provider connection security", () => {
  test.each(["openai-compatible", "anthropic-compatible", "deepseek"] as const)(
    "%s cloud configuration requires HTTPS",
    (type) => {
      expect(() => normalizeProviderConfig({
        id: "cloud", type, networkScope: "cloud", baseURL: "http://example.invalid/v1", model: "test",
      })).toThrow(/HTTPS/);
    },
  );

  test("a cloud preset requires cloud scope", () => {
    expect(() => normalizeProviderConfig({
      id: "cloud", type: "deepseek", networkScope: "local", baseURL: "http://127.0.0.1:1234/v1", model: "test",
    })).toThrow(/云端/);
  });

  test("the transport checks the same policy for direct callers before constructing a client", async () => {
    const { createChatTransport } = await import("./transport");
    expect(() => createChatTransport({ ...DEEPSEEK_PRESET, baseURL: "http://example.invalid/v1" })).toThrow(/HTTPS/);
    expect(() => createChatTransport({ ...OLLAMA_PRESET, networkScope: "cloud", baseURL: "https://example.invalid/v1" })).toThrow(/本地/);
    expect(() => createChatTransport(LMSTUDIO_PRESET)).not.toThrow();
  });
});

test.each([
  { type: "openai-compatible", endpoint: "https://example.invalid/v1/chat/completions", header: "authorization", credential: "Bearer test-key" },
  { type: "anthropic-compatible", endpoint: "https://example.invalid/v1/messages", header: "x-api-key", credential: "test-key" },
] as const)("$type keeps the credential at the configured HTTPS endpoint and rejects redirects", async ({ type, endpoint, header, credential }) => {
  const { createChatTransport } = await import("./transport");
  const fetchMock = vi.fn(async (_input: unknown, init?: RequestInit) => {
    expect(init?.redirect).toBe("error");
    return new Response(null, { status: 307, headers: { Location: "https://other.invalid/" } });
  });
  vi.stubGlobal("fetch", fetchMock);
  try {
    const transport = createChatTransport(normalizeProviderConfig({
      id: "test", type, networkScope: "cloud", baseURL: "https://example.invalid/v1", model: "test", apiKey: "test-key",
    }));
    await expect(transport.createChatCompletion({ model: "test", messages: [] })).rejects.toBeInstanceOf(AIError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [input, init] = fetchMock.mock.calls[0];
    expect(String(input)).toBe(endpoint);
    expect(new Headers(init?.headers).get(header)).toBe(credential);
  } finally {
    vi.unstubAllGlobals();
  }
});
