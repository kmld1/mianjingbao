import http from "node:http";
import { listenOnLoopback } from "../../../apps/web/src/lib/server/test-helpers";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { DEEPSEEK_PRESET, OLLAMA_PRESET, OPENAI_PRESET, QWEN_PRESET, normalizeProviderConfig } from "./providers";
import { buildChatParams, createChatTransport } from "./transport";

const BASE = {
  model: "test-model",
  messages: [
    { role: "system" as const, content: "system instruction" },
    { role: "user" as const, content: "user data" },
  ],
};

describe("buildChatParams per-provider param injection", () => {
  test("deepseek gets its thinking adapter param", () => {
    const params = buildChatParams(DEEPSEEK_PRESET, { ...BASE, temperature: 0.1 });
    expect(params.thinking).toEqual({ type: "disabled" });
    expect(params.model).toBe("test-model");
    expect(params.temperature).toBe(0.1);
  });

  test("qwen, ollama, lmstudio and custom never receive thinking", () => {
    for (const provider of [
      QWEN_PRESET,
      OLLAMA_PRESET,
      normalizeProviderConfig({ id: "custom-1", type: "openai-compatible", baseURL: "https://x.example/v1", model: "m" }),
    ]) {
      const params = buildChatParams(provider, BASE) as Record<string, unknown>;
      expect(params.thinking).toBeUndefined();
      expect(JSON.stringify(params)).not.toContain("thinking");
    }
  });

  test("stream requests include usage only for capable providers", () => {
    const deepseek = buildChatParams(DEEPSEEK_PRESET, { ...BASE, stream: true }) as Record<string, unknown>;
    expect(deepseek.stream).toBe(true);
    expect(deepseek.stream_options).toEqual({ include_usage: true });

    const ollama = buildChatParams(OLLAMA_PRESET, { ...BASE, stream: true }) as Record<string, unknown>;
    expect(ollama.stream).toBe(true);
    expect(ollama.stream_options).toBeUndefined();

    const custom = buildChatParams(normalizeProviderConfig({
      id: "custom",
      type: "openai-compatible",
      baseURL: "http://127.0.0.1:1234/v1",
      networkScope: "local",
      model: "local-model",
    }), { ...BASE, stream: true });
    expect(custom.stream_options).toBeUndefined();
  });

  test("OpenAI reasoning presets use the current token limit and omit temperature", () => {
    for (const model of [OPENAI_PRESET.models.flash, OPENAI_PRESET.models.pro!]) {
      const params = buildChatParams(OPENAI_PRESET, { ...BASE, model, maxTokens: 16, temperature: 0.1 });
      expect(params.max_completion_tokens).toBe(16);
      expect(params).not.toHaveProperty("max_tokens");
      expect(params).not.toHaveProperty("temperature");
    }
  });

  test("responseFormat is only sent to providers that advertise jsonMode", () => {
    const deepseek = buildChatParams(DEEPSEEK_PRESET, { ...BASE, responseFormat: { type: "json_object" } }) as Record<string, unknown>;
    expect(deepseek.response_format).toEqual({ type: "json_object" });

    const ollama = buildChatParams(OLLAMA_PRESET, { ...BASE, responseFormat: { type: "json_object" } }) as Record<string, unknown>;
    expect(ollama.response_format).toBeUndefined();
  });
});

// ---- 本地 fake OpenAI-compatible HTTP server ----

type Scenario =
  | { kind: "ok"; content: string; usage?: { prompt: number; completion: number } }
  | { kind: "stream"; chunks: string[]; withUsage?: boolean; truncated?: boolean; holdOpen?: boolean }
  | { kind: "status"; status: number; body: unknown }
  | { kind: "hang" };

let server: http.Server;
let port: number;
let lastRequestBody: unknown;
let lastRequestURL: string | undefined;
let scenario: Scenario;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    if (req.method === "POST" && req.url?.includes("/chat/completions")) {
      lastRequestURL = req.url;
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        lastRequestBody = JSON.parse(body || "{}");
        if (scenario.kind === "ok") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              choices: [{ index: 0, message: { role: "assistant", content: scenario.content }, finish_reason: "stop" }],
              usage: scenario.usage
                ? { prompt_tokens: scenario.usage.prompt, completion_tokens: scenario.usage.completion, total_tokens: scenario.usage.prompt + scenario.usage.completion }
                : undefined,
            })
          );
        } else if (scenario.kind === "stream") {
          res.writeHead(200, { "Content-Type": "text/event-stream" });
          for (const [i, chunk] of scenario.chunks.entries()) {
            const payload: Record<string, unknown> = {
              choices: [{ index: 0, delta: { content: chunk }, finish_reason: !scenario.truncated && i === scenario.chunks.length - 1 ? "stop" : null }],
            };
            if (scenario.withUsage && i === scenario.chunks.length - 1) {
              payload.usage = { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 };
            }
            res.write(`data: ${JSON.stringify(payload)}\n\n`);
          }
          if (!scenario.truncated) res.write("data: [DONE]\n\n");
          if (!scenario.holdOpen) res.end();
        } else if (scenario.kind === "status") {
          res.writeHead(scenario.status, { "Content-Type": "application/json" });
          res.end(JSON.stringify(scenario.body));
        } else if (scenario.kind === "hang") {
          // 真正挂起：不写响应、不销毁，等客户端 abort 关闭连接
          req.on("close", () => {});
        }
      });
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  await listenOnLoopback(server);
  port = (server.address() as AddressInfo).port;
});

afterEach(() => {
  lastRequestBody = undefined;
  lastRequestURL = undefined;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
});

function providerForTest(extra?: Partial<Parameters<typeof normalizeProviderConfig>[0]>) {
  return normalizeProviderConfig({
    id: "fake-local",
    type: "openai-compatible",
    networkScope: "local",
    baseURL: `http://127.0.0.1:${port}/v1`,
    model: "fake-model",
    ...extra,
  });
}

describe("transport over real http (fake server)", () => {
  test("never resends a scoring request to a redirect destination", async () => {
    let redirected = false;
    const listener = http.createServer((req, res) => {
      req.resume();
      if (req.url === "/target") {
        redirected = true;
        res.writeHead(200, { "Content-Type": "application/json" }).end('{"choices":[]}');
        return;
      }
      res.writeHead(307, { Location: "/target" }).end();
    });
    await listenOnLoopback(listener);
    try {
      const redirectPort = (listener.address() as AddressInfo).port;
      const transport = createChatTransport(providerForTest({ baseURL: `http://127.0.0.1:${redirectPort}/v1` }));
      await expect(transport.createChatCompletion(BASE)).rejects.toThrow();
      expect(redirected).toBe(false);
    } finally {
      await new Promise<void>((resolve) => listener.close(() => resolve()));
    }
  });

  test("non-stream completion returns content and usage", async () => {
    scenario = { kind: "ok", content: "hello from fake", usage: { prompt: 5, completion: 2 } };
    const transport = createChatTransport(providerForTest());
    const response = await transport.createChatCompletion(BASE);
    expect(response.content).toBe("hello from fake");
    expect(response.usage).toEqual({ promptTokens: 5, completionTokens: 2, totalTokens: 7 });
    const body = lastRequestBody as { model?: string };
    expect(body.model).toBe("test-model");
  });

  test("preserves API version queries without replacing the completion path", async () => {
    scenario = { kind: "ok", content: "ok" };
    const transport = createChatTransport(providerForTest({ baseURL: `http://127.0.0.1:${port}/v1?api-version=2025-01-01` }));
    await transport.createChatCompletion(BASE);
    expect(lastRequestURL).toBe("/v1/chat/completions?api-version=2025-01-01");
  });

  test("a clean EOF without a finish event rejects the partial text", async () => {
    scenario = { kind: "stream", chunks: ["partial"], truncated: true };
    const transport = createChatTransport(providerForTest());
    const stream = transport.createStream(BASE);
    expect((await stream.next()).value?.delta).toBe("partial");
    await expect(stream.next()).rejects.toMatchObject({ code: "AI_STREAM_INTERRUPTED" });
  });

  test("a DONE frame completes without waiting for the server to close the body", async () => {
    scenario = { kind: "stream", chunks: ["complete"], holdOpen: true };
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 500);
    try {
      const transport = createChatTransport(providerForTest());
      let content = "";
      for await (const chunk of transport.createStream({ ...BASE, signal: controller.signal })) content += chunk.delta;
      expect(content).toBe("complete");
      expect(controller.signal.aborted).toBe(false);
    } finally {
      clearTimeout(timeout);
    }
  });

  test("the OpenAI-compatible stream timeout includes the body", async () => {
    const controller = new AbortController();
    vi.useFakeTimers();
    try {
      let received: () => void = () => {};
      const headersReceived = new Promise<void>((resolve) => { received = resolve; });
      vi.stubGlobal("fetch", async (_input: unknown, init: RequestInit) => {
        const body = new ReadableStream({
          start(stream) {
            init.signal?.addEventListener("abort", () => stream.error(init.signal?.reason), { once: true });
          },
        });
        received();
        return new Response(body, { headers: { "Content-Type": "text/event-stream" } });
      });
      const transport = createChatTransport(providerForTest());
      const pending = transport.createStream({ ...BASE, signal: controller.signal }).next();
      const check = expect(pending).rejects.toMatchObject({ code: "AI_TIMEOUT" });
      await headersReceived;
      await vi.advanceTimersByTimeAsync(90_000);
      controller.abort();
      await check;
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  test("streaming yields chunks and extracts usage when includeUsage is on", async () => {
    scenario = { kind: "stream", chunks: ["你", "好"], withUsage: true };
    const provider = providerForTest();
    provider.capabilities.includeUsage = true;
    const transport = createChatTransport(provider);
    let content = "";
    let usage: { promptTokens: number; completionTokens: number; totalTokens: number } | null = null;
    for await (const chunk of transport.createStream(BASE)) {
      content += chunk.delta;
      if (chunk.usage) usage = chunk.usage;
    }
    expect(content).toBe("你好");
    expect(usage).toEqual({ promptTokens: 5, completionTokens: 3, totalTokens: 8 });
  });

  test("streaming without includeUsage reports no fabricated usage", async () => {
    scenario = { kind: "stream", chunks: ["a"], withUsage: false };
    const provider = providerForTest();
    provider.capabilities.includeUsage = false;
    const transport = createChatTransport(provider);
    let usage: unknown = undefined;
    for await (const chunk of transport.createStream(BASE)) {
      if (chunk.usage) usage = chunk.usage;
    }
    expect(usage).toBeUndefined();
  });

  test("provider-specific adapter params reach only that provider over the wire", async () => {
    // 云端预设必须为 HTTPS（CLOSE-002 安全契约）；用 HTTPS Mock Fetch 捕获实际请求，
    // 既不发起网络调用，也不关闭或绕过 HTTPS 校验。
    const cloudRequests: Array<{ url: string; init: RequestInit; body: Record<string, unknown> }> = [];
    vi.stubGlobal("fetch", vi.fn(async (input: unknown, init?: RequestInit) => {
      cloudRequests.push({
        url: String(input),
        init: init ?? {},
        body: JSON.parse(String(init?.body ?? "{}")),
      });
      return new Response(JSON.stringify({
        choices: [{ index: 0, message: { role: "assistant", content: "x" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 5, completion_tokens: 1, total_tokens: 6 },
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }));
    try {
      const deepseek = createChatTransport({
        ...DEEPSEEK_PRESET,
        baseURL: "https://deepseek.invalid/v1",
      });
      expect(deepseek.provider.type).toBe("deepseek");
      const response = await deepseek.createChatCompletion(BASE);
      expect(response.content).toBe("x");
      expect(response.usage).toEqual({ promptTokens: 5, completionTokens: 1, totalTokens: 6 });
      expect(cloudRequests).toHaveLength(1);
      expect(cloudRequests[0].url).toBe("https://deepseek.invalid/v1/chat/completions");
      expect(cloudRequests[0].init.method).toBe("POST");
      expect(cloudRequests[0].init.redirect).toBe("error");
      expect(cloudRequests[0].body.model).toBe("test-model");
      expect(cloudRequests[0].body.messages).toEqual(BASE.messages);
      expect(cloudRequests[0].body.thinking).toEqual({ type: "disabled" });
    } finally {
      vi.unstubAllGlobals();
    }

    // 本地预设仍走真实 HTTP 本地服务，且不携带云端专属参数。
    scenario = { kind: "ok", content: "x" };
    const ollama = createChatTransport({
      ...OLLAMA_PRESET,
      baseURL: `http://127.0.0.1:${port}/v1`,
    });
    expect(ollama.provider.type).toBe("ollama");
    const ollamaResponse = await ollama.createChatCompletion(BASE);
    expect(ollamaResponse.content).toBe("x");
    expect(lastRequestURL).toBe("/v1/chat/completions");
    expect((lastRequestBody as Record<string, unknown>).thinking).toBeUndefined();
  });

  test("abort signal interrupts an in-flight request and is classified as aborted", async () => {
    scenario = { kind: "hang" };
    const transport = createChatTransport(providerForTest());
    const controller = new AbortController();
    const pending = transport.createChatCompletion({ ...BASE, signal: controller.signal });
    setTimeout(() => controller.abort(), 100);
    await expect(pending).rejects.toMatchObject({ code: "AI_ABORTED" });
  });

  test("http errors are normalized through the error taxonomy", async () => {
    scenario = { kind: "status", status: 401, body: { error: { message: "bad key" } } };
    const transport = createChatTransport(providerForTest());
    await expect(transport.createChatCompletion(BASE)).rejects.toMatchObject({ code: "AI_AUTH_FAILED", providerStatus: 401 });
  });
});
