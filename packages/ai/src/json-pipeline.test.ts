import { describe, expect, test } from "vitest";
import { z } from "zod";
import { callWithJsonPipeline, extractJsonFromContent } from "./json-pipeline";
import type { ChatRequest, ChatResponse, ChatTransport } from "./transport";

const SCHEMA = z.object({ score: z.number(), comment: z.string() });

type Scenario = "valid" | "fenced" | "prose" | "repairable" | "never-valid" | "wrong-shape";

function makeFakeTransport(scenario: Scenario) {
  const calls: ChatRequest[] = [];
  const transport: ChatTransport = {
    provider: {
      id: "fake",
      name: "fake",
      type: "openai-compatible",
      networkScope: "local",
      baseURL: "http://127.0.0.1:1/v1",
      enabled: true,
      models: { flash: "m" },
      capabilities: {},
    },
    async createChatCompletion(request: ChatRequest): Promise<ChatResponse> {
      calls.push(request);
      if (scenario === "valid") {
        return { content: '{"score": 8, "comment": "好"}', usage: null, finishReason: "stop" };
      }
      if (scenario === "fenced") {
        return { content: '```json\n{"score": 7, "comment": "fenced"}\n```', usage: null, finishReason: "stop" };
      }
      if (scenario === "prose") {
        return { content: '好的，结果如下：{"score": 6, "comment": "prose"} 以上。', usage: null, finishReason: "stop" };
      }
      if (scenario === "repairable") {
        return {
          content: calls.length === 1 ? '{"score": "8", "comment": 123}' : '{"score": 8, "comment": "repaired"}',
          usage: null,
          finishReason: "stop",
        };
      }
      if (scenario === "never-valid") {
        return { content: "not json at all", usage: null, finishReason: "stop" };
      }
      if (scenario === "wrong-shape") {
        return { content: '{"something": "else"}', usage: null, finishReason: "stop" };
      }
      throw new Error("unreachable");
    },
    async *createStream() {
      throw new Error("not used");
    },
  };
  return { transport, calls };
}

const BASE: ChatRequest = {
  model: "m",
  messages: [
    { role: "system", content: "system" },
    { role: "user", content: "user data" },
  ],
};

describe("extractJsonFromContent", () => {
  test("extracts plain json, fenced json and json embedded in prose", () => {
    expect(extractJsonFromContent('{"a":1}')).toBe('{"a":1}');
    expect(extractJsonFromContent('```json\n{"a":1}\n```')).toBe('{"a":1}');
    expect(extractJsonFromContent('前缀 {"a":1} 后缀')).toBe('{"a":1}');
    expect(extractJsonFromContent("no json here")).toBeNull();
  });
});

describe("callWithJsonPipeline", () => {
  test("passes valid json straight through without repair", async () => {
    const { transport } = makeFakeTransport("valid");
    const result = await callWithJsonPipeline({ transport, request: BASE, schema: SCHEMA });
    expect(result.data).toEqual({ score: 8, comment: "好" });
    expect(result.repaired).toBe(false);
    expect(result.repairAttempts).toBe(0);
  });

  test("handles fenced and prose-embedded json without repair", async () => {
    for (const scenario of ["fenced", "prose"] as const) {
      const { transport } = makeFakeTransport(scenario);
      const result = await callWithJsonPipeline({ transport, request: BASE, schema: SCHEMA });
      expect(result.repaired).toBe(false);
      expect(result.repairAttempts).toBe(0);
    }
  });

  test("repairs malformed json once and returns repaired data", async () => {
    const { transport, calls } = makeFakeTransport("repairable");
    const result = await callWithJsonPipeline({ transport, request: BASE, schema: SCHEMA });
    expect(result.repaired).toBe(true);
    expect(result.repairAttempts).toBe(1);
    expect(result.data).toEqual({ score: 8, comment: "repaired" });
    expect(calls).toHaveLength(2);
  });

  test("repair request includes previous raw output and schema errors", async () => {
    const { transport, calls } = makeFakeTransport("repairable");
    await callWithJsonPipeline({ transport, request: BASE, schema: SCHEMA });
    const repairCall = calls[1];
    const lastUserMessage = repairCall.messages[repairCall.messages.length - 1];
    expect(lastUserMessage.content).toContain("score");
    expect(lastUserMessage.content).toContain('{"score": "8", "comment": 123}');
  });

  test("throws AI_OUTPUT_INVALID after maxRepairRounds with attempts metadata", async () => {
    const { transport } = makeFakeTransport("never-valid");
    await expect(callWithJsonPipeline({ transport, request: BASE, schema: SCHEMA, maxRepairRounds: 2 }))
      .rejects.toMatchObject({ code: "AI_OUTPUT_INVALID" });
    await expect(callWithJsonPipeline({ transport, request: BASE, schema: SCHEMA, maxRepairRounds: 2 }))
      .rejects.toMatchObject({ extra: { repairAttempts: 2 } });
  });

  test("wrong-shaped json follows the same repair-then-fail path", async () => {
    const { transport } = makeFakeTransport("wrong-shape");
    await expect(callWithJsonPipeline({ transport, request: BASE, schema: SCHEMA }))
      .rejects.toMatchObject({ code: "AI_OUTPUT_INVALID" });
  });

  test("transport errors pass through unchanged (no fallback inside the pipeline)", async () => {
    const { AIError } = await import("./errors");
    const abortedError = new AIError("AI_ABORTED", "请求已中止。", { providerId: "fake" });
    const transport: ChatTransport = {
      ...makeFakeTransport("valid").transport,
      async createChatCompletion() {
        throw abortedError;
      },
    };
    await expect(callWithJsonPipeline({ transport, request: BASE, schema: SCHEMA })).rejects.toBe(abortedError);
  });

  test("cancelling after invalid output also cancels the repair request", async () => {
    const { AIError } = await import("./errors");
    const controller = new AbortController();
    let initial = true;
    const transport: ChatTransport = {
      ...makeFakeTransport("valid").transport,
      async createChatCompletion(request) {
        if (initial) {
          initial = false;
          controller.abort();
          return { content: "invalid output", usage: null, finishReason: "stop" };
        }
        if (request.signal?.aborted) throw new AIError("AI_ABORTED", "请求已中止。");
        return { content: '{"score": 8, "comment": "repair continued after cancellation"}', usage: null, finishReason: "stop" };
      },
    };

    await expect(callWithJsonPipeline({ transport, request: { ...BASE, signal: controller.signal }, schema: SCHEMA }))
      .rejects.toMatchObject({ code: "AI_ABORTED" });
  });
});
