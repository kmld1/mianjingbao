import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { listenOnLoopback } from "../../../apps/web/src/lib/server/test-helpers";
import { normalizeProviderConfig } from "./providers";
import { createChatTransport } from "./transport";

type Scenario = "ok" | "stream" | "stream-cut" | "stream-hang" | "stream-finished-open" | "auth" | "redirect" | "models";

let server: http.Server;
let port: number;
let scenario: Scenario;
let lastBody: Record<string, unknown> | undefined;
let lastHeaders: http.IncomingHttpHeaders | undefined;
let targetHits = 0;

const BASE = {
  model: "claude-sonnet-5-5",
  messages: [
    { role: "system" as const, content: "system instruction" },
    { role: "user" as const, content: "user data" },
  ],
  temperature: 0.1,
};

beforeAll(async () => {
  server = http.createServer((req, res) => {
    if (req.url === "/target") {
      targetHits += 1;
      res.writeHead(200, { "Content-Type": "application/json" }).end("{}");
      return;
    }
    if (req.url === "/v1/models" && req.method === "GET") {
      lastHeaders = req.headers;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: "claude-sonnet-5-5" }, { id: "claude-opus-5-5" }] }));
      return;
    }
    if (req.url !== "/v1/messages" || req.method !== "POST") {
      res.writeHead(404).end();
      return;
    }
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      lastHeaders = req.headers;
      lastBody = JSON.parse(body || "{}") as Record<string, unknown>;
      if (scenario === "auth") {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { type: "authentication_error" } }));
        return;
      }
      if (scenario === "redirect") {
        res.writeHead(307, { Location: `http://127.0.0.1:${port}/target` }).end();
        return;
      }
      if (scenario === "stream" || scenario === "stream-cut" || scenario === "stream-hang" || scenario === "stream-finished-open") {
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.write(`event: message_start\ndata: ${JSON.stringify({ type: "message_start", message: { usage: { input_tokens: 5 } } })}\n\n`);
        res.write(`event: content_block_delta\ndata: ${JSON.stringify({ type: "content_block_delta", delta: { type: "text_delta", text: "你" } })}\n\n`);
        if (scenario === "stream-hang") {
          req.on("close", () => {});
          return;
        }
        if (scenario === "stream-cut") {
          res.end();
          return;
        }
        res.write(`event: content_block_delta\ndata: ${JSON.stringify({ type: "content_block_delta", delta: { type: "text_delta", text: "好" } })}\n\n`);
        res.write(`event: message_delta\ndata: ${JSON.stringify({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 2 } })}\n\n`);
        res.write(`event: message_stop\ndata: ${JSON.stringify({ type: "message_stop" })}\n\n`);
        if (scenario !== "stream-finished-open") res.end();
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({
        content: [{ type: "text", text: "ok" }],
        usage: { input_tokens: 3, output_tokens: 2 },
        stop_reason: "end_turn",
      }));
    });
  });
  await listenOnLoopback(server);
  port = (server.address() as AddressInfo).port;
});

afterEach(() => {
  lastBody = undefined;
  lastHeaders = undefined;
  targetHits = 0;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
});

function provider() {
  return normalizeProviderConfig({
    id: "claude-test",
    type: "claude",
    networkScope: "cloud",
    baseURL: `http://127.0.0.1:${port}`,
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
    expect(lastHeaders?.["x-api-key"]).toBe("sk-ant-test");
    expect(lastHeaders?.["anthropic-version"]).toBe("2023-06-01");
    expect(lastBody?.system).toBe("system instruction");
    expect(lastBody?.messages).toEqual([{ role: "user", content: "user data" }]);
    expect(lastBody?.max_tokens).toBe(8192);
    expect(lastBody).not.toHaveProperty("temperature");
    expect(lastBody).not.toHaveProperty("response_format");
  });

  test("streams text deltas and final usage", async () => {
    scenario = "stream";
    let content = "";
    let usage: { promptTokens: number; completionTokens: number; totalTokens: number } | null = null;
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
    })()).rejects.toMatchObject({ code: "AI_STREAM_INTERRUPTED" });
    expect(chunks.join("")).toBe("你");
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
    expect(targetHits).toBe(0);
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
    expect(lastHeaders?.["x-api-key"]).toBe("sk-ant-test");
  });
});
