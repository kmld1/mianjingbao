import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { normalizeProviderConfig } from "./providers";
import { createChatTransport, type ChatUsage } from "./transport";

type Scenario = "partial" | "ok" | "stream" | "stream-cut" | "stream-truncated" | "stream-hang" | "stream-finished-open" | "auth" | "redirect" | "models";

let scenario: Scenario;
let lastBody: Record<string, unknown> | undefined;
let lastHeaders: Headers;
let paths: string[];

const BASE = {
  model: "claude-sonnet-5-5",
  messages: [
    { role: "system" as const, content: "system instruction" },
    { role: "user" as const, content: "user data" },
  ],
  temperature: 0.1,
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function sse(signal?: AbortSignal | null) {
  const events: unknown[] = [
    { type: "message_start", message: { usage: { input_tokens: 5 } } },
    { type: "content_block_delta", delta: { type: "text_delta", text: "你" } },
  ];
  if (scenario !== "stream-cut" && scenario !== "stream-hang") {
    events.push(
      { type: "content_block_delta", delta: { type: "text_delta", text: "好" } },
      ...(scenario === "stream-truncated" ? [
        { type: "message_delta", delta: { stop_reason: "max_tokens" }, usage: { output_tokens: 2 } },
      ] : []),
      { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 2 } },
      { type: "message_stop" },
    );
  }
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder();
      for (const event of events) controller.enqueue(encoder.encode("data: " + JSON.stringify(event) + "\n\n"));
      if (scenario === "stream-finished-open" || scenario === "stream-hang") {
        signal?.addEventListener("abort", () => {
          try { controller.error(new DOMException("aborted", "AbortError")); } catch { /* stream already closed */ }
        }, { once: true });
      } else {
        controller.close();
      }
    },
  });
  return new Response(stream, { headers: { "Content-Type": "text/event-stream" } });
}

beforeEach(() => {
  paths = [];
  lastBody = undefined;
  vi.stubGlobal("fetch", vi.fn(async (input: URL, init?: RequestInit) => {
    expect(input.origin).toBe("https://claude-model.invalid");
    expect(init?.redirect).toBe("error");
    paths.push(input.pathname);
    lastHeaders = new Headers(init?.headers);
    if (input.pathname === "/v1/models" && (init?.method ?? "GET") === "GET") {
      return json({ data: [{ id: "claude-sonnet-5-5" }, { id: "claude-opus-5-5" }] });
    }
    expect(input.pathname).toBe("/v1/messages");
    expect(init?.method).toBe("POST");
    lastBody = JSON.parse(String(init?.body ?? "{}"));
    if (scenario === "auth") return json({ error: { type: "authentication_error" } }, 401);
    if (scenario === "redirect") return new Response(null, { status: 307, headers: { Location: "/target" } });
    if (scenario.startsWith("stream")) return sse(init?.signal);
    return json({
      content: [{ type: "text", text: "ok" }],
      usage: scenario === "partial" ? { input_tokens: 0 } : { input_tokens: 3, output_tokens: 2 },
      stop_reason: "end_turn",
    });
  }));
});

afterEach(() => vi.unstubAllGlobals());

function provider() {
  return normalizeProviderConfig({
    id: "claude-test",
    type: "claude",
    networkScope: "cloud",
    baseURL: "https://claude-model.invalid",
    model: "claude-sonnet-5-5",
    apiKey: "sk-ant-test",
  });
}

describe("native Claude Messages transport", () => {
  test("sends a native request without OpenAI-only fields and parses content/usage", async () => {
    scenario = "ok";
    const response = await createChatTransport(provider()).createChatCompletion(BASE);

    expect(response.content).toBe("ok");
    expect(response.usage).toEqual({ promptTokens: 3, completionTokens: 2, totalTokens: 5 });
    expect(lastHeaders.get("x-api-key")).toBe("sk-ant-test");
    expect(lastHeaders.get("anthropic-version")).toBe("2023-06-01");
    expect(lastBody?.system).toBe("system instruction");
    expect(lastBody?.messages).toEqual([{ role: "user", content: "user data" }]);
    expect(lastBody?.max_tokens).toBe(8192);
    expect(lastBody).not.toHaveProperty("temperature");
    expect(lastBody).not.toHaveProperty("response_format");
  });

  test("keeps a reported zero and does not infer absent output or total tokens", async () => {
    scenario = "partial";
    const response = await createChatTransport(provider()).createChatCompletion(BASE);
    expect(response.usage).toEqual({ promptTokens: 0, completionTokens: null, totalTokens: null });
  });

  test("streams text deltas and final usage", async () => {
    scenario = "stream";
    let content = "";
    let usage: ChatUsage | null = null;
    let finishReason: string | null = null;
    for await (const chunk of createChatTransport(provider()).createStream(BASE)) {
      content += chunk.delta;
      if (chunk.usage) usage = chunk.usage;
      if (chunk.finishReason) finishReason = chunk.finishReason;
    }
    expect(content).toBe("你好");
    expect(usage).toEqual({ promptTokens: 5, completionTokens: 2, totalTokens: 7 });
    expect(finishReason).toBe("end_turn");
  });

  test("a stream that ends without message_stop is treated as interrupted", async () => {
    scenario = "stream-cut";
    const chunks = [];
    await expect((async () => {
      for await (const chunk of createChatTransport(provider()).createStream(BASE)) chunks.push(chunk.delta);
    })()).rejects.toMatchObject({
      code: "AI_STREAM_INTERRUPTED",
      usage: { promptTokens: 5, completionTokens: null, totalTokens: null },
    });
    expect(chunks.join("")).toBe("你");
  });

  test("retains explicit max_tokens even when a later frame reports end_turn", async () => {
    scenario = "stream-truncated";
    const chunks = [];
    for await (const chunk of createChatTransport(provider()).createStream(BASE)) chunks.push(chunk);
    expect(chunks.at(-1)).toMatchObject({ finishReason: "max_tokens", usage: { totalTokens: 7 } });
  });

  test("message_stop completes the stream even if the server leaves the body open", async () => {
    scenario = "stream-finished-open";
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 500);
    try {
      const chunks = [];
      for await (const chunk of createChatTransport(provider()).createStream({ ...BASE, signal: controller.signal })) chunks.push(chunk);
      expect(chunks.map((chunk) => chunk.delta).join("")).toBe("你好");
      expect(chunks.at(-1)?.finishReason).toBe("end_turn");
      expect(controller.signal.aborted).toBe(false);
    } finally {
      clearTimeout(timeout);
    }
  });

  test("classifies authentication failures without leaking the key", async () => {
    scenario = "auth";
    await expect(createChatTransport(provider()).createChatCompletion(BASE))
      .rejects.toMatchObject({ code: "AI_AUTH_FAILED" });
  });

  test("does not follow redirects", async () => {
    scenario = "redirect";
    await expect(createChatTransport(provider()).createChatCompletion(BASE)).rejects.toBeTruthy();
    expect(paths).toEqual(["/v1/messages"]);
  });

  test("aborting a stream cancels the in-flight request", async () => {
    scenario = "stream-hang";
    const controller = new AbortController();
    const iterator = createChatTransport(provider()).createStream({ ...BASE, signal: controller.signal })[Symbol.asyncIterator]();
    const first = await iterator.next();
    expect(first.value?.delta).toBe("你");
    setTimeout(() => controller.abort(), 50);
    await expect(iterator.next()).rejects.toMatchObject({ code: "AI_ABORTED" });
  });

  test("lists models through the Messages API model endpoint", async () => {
    scenario = "models";
    const models = await createChatTransport(provider()).listModels();
    expect(models).toEqual(["claude-sonnet-5-5", "claude-opus-5-5"]);
    expect(lastHeaders.get("x-api-key")).toBe("sk-ant-test");
  });
});
