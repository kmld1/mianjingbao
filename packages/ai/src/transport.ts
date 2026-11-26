import OpenAI from "openai";
import type { ChatCompletionChunk } from "openai/resources/chat/completions";
import { AIError, classifyProviderError } from "./errors";
import { getProviderProtocol, providerEndpoint } from "./provider-catalog";
import type { ProviderConfig } from "./providers";
import { normalizeChatUsage, type ChatUsage } from "./usage";

export type { ChatUsage } from "./usage";

export type GenerationCompletion =
  | { kind: "complete"; finishReason: string }
  | { kind: "truncated"; finishReason: "length" | "max_tokens" }
  | { kind: "unknown"; finishReason: string | null };

export function classifyGenerationCompletion(finishReason: unknown): GenerationCompletion {
  switch (finishReason) {
    case "stop":
    case "end_turn":
    case "stop_sequence":
      return { kind: "complete", finishReason };
    case "length":
    case "max_tokens":
      return { kind: "truncated", finishReason };
    default:
      return { kind: "unknown", finishReason: typeof finishReason === "string" ? finishReason : null };
  }
}

/** Ignore empty frames and never let a later stop override earlier truncation. */
export function updateGenerationCompletion(previous: GenerationCompletion, finishReason: unknown): GenerationCompletion {
  if (finishReason == null || previous.kind === "truncated") return previous;
  const observed = classifyGenerationCompletion(finishReason);
  return previous.finishReason === null || observed.kind !== "complete" ? observed : previous;
}

export function requireCompleteGeneration(completion: GenerationCompletion, providerId: string): void {
  if (completion.kind === "truncated") {
    throw new AIError("AI_OUTPUT_TRUNCATED", "模型输出达到长度上限，请重试。", { providerId });
  }
  if (completion.kind === "unknown") {
    throw new AIError("AI_OUTPUT_INCOMPLETE", "模型未确认输出完整结束，请重试。", { providerId });
  }
}

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface ChatRequest {
  model: string;
  messages: ChatMessage[];
  temperature?: number;
  maxTokens?: number;
  responseFormat?: { type: "json_object" };
  stream?: boolean;
  signal?: AbortSignal;
}

export interface ChatResponse {
  content: string | null;
  usage: ChatUsage | null;
  finishReason: string | null;
}

export interface StreamChunk {
  delta: string;
  finishReason: string | null;
  /** 仅 provider 支持 includeUsage 且有值时非空；不伪造 token */
  usage: ChatUsage | null;
}

/**
 * 只注入该 provider adapter 声明的私有参数（requestParams），并按能力过滤请求字段。
 * 禁止把 DeepSeek 的 thinking 等参数发给任何其他 provider。
 */
export function buildChatParams(
  provider: ProviderConfig,
  request: ChatRequest
): Record<string, unknown> {
  const params: Record<string, unknown> = {
    model: request.model,
    messages: request.messages.map((message) => ({ role: message.role, content: message.content })),
  };
  if (request.temperature !== undefined && provider.capabilities.temperature !== false) params.temperature = request.temperature;
  if (request.maxTokens !== undefined) {
    const tokenLimitField = provider.type === "openai" ? "max_completion_tokens" : "max_tokens";
    params[tokenLimitField] = request.maxTokens;
  }
  if (request.responseFormat && provider.capabilities.jsonMode) params.response_format = request.responseFormat;
  if (request.stream) {
    params.stream = true;
    if (provider.capabilities.includeUsage) {
      params.stream_options = { include_usage: true };
    }
  }
  Object.assign(params, provider.requestParams ?? {});
  return params;
}

/** 请求被本地 abort 时无论 SDK 表层错误形态如何都归类 AI_ABORTED，且不触发任何 fallback。 */
function normalizeTransportError(err: unknown, providerId: string, signal?: AbortSignal, timed?: TimedSignal): AIError {
  if (signal?.aborted) {
    return new AIError("AI_ABORTED", "请求已中止。", { providerId });
  }
  if (timed?.timedOut()) {
    return new AIError("AI_TIMEOUT", "模型请求超时，请稍后重试。", { providerId });
  }
  if (err instanceof AIError) return err;
  return classifyProviderError(err, providerId);
}

function toUsage(usage?: { prompt_tokens?: number | null; completion_tokens?: number | null; total_tokens?: number | null } | null): ChatUsage | null {
  return normalizeChatUsage(usage?.prompt_tokens, usage?.completion_tokens, usage?.total_tokens);
}

export interface ChatTransport {
  provider: ProviderConfig;
  createChatCompletion(request: ChatRequest): Promise<ChatResponse>;
  createStream(request: ChatRequest): AsyncGenerator<StreamChunk>;
  listModels(signal?: AbortSignal): Promise<string[]>;
}

const CHAT_TIMEOUT_MS = 90_000;
const MODELS_TIMEOUT_MS = 20_000;

function createOpenAITransport(provider: ProviderConfig, baseURL: URL): ChatTransport {
  const client = new OpenAI({
    baseURL: baseURL.origin + baseURL.pathname,
    defaultQuery: Object.fromEntries(baseURL.searchParams),
    apiKey: provider.apiKey ?? "not-required",
    timeout: CHAT_TIMEOUT_MS,
    maxRetries: 0,
    logLevel: "off",
    fetch: (input, init) => globalThis.fetch(input, { ...init, redirect: "error" }),
  });

  async function createChatCompletion(request: ChatRequest): Promise<ChatResponse> {
    const timed = createTimedSignal(request.signal, CHAT_TIMEOUT_MS);
    try {
      const completion = await client.chat.completions.create(
        buildChatParams(provider, { ...request, stream: false }) as unknown as OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming,
        { signal: timed.signal }
      );
      return {
        content: completion.choices?.[0]?.message?.content ?? null,
        usage: toUsage(completion.usage),
        finishReason: completion.choices?.[0]?.finish_reason ?? null,
      };
    } catch (err) {
      throw normalizeTransportError(err, provider.id, request.signal, timed);
    } finally {
      timed.clear();
    }
  }

  async function* createStream(request: ChatRequest): AsyncGenerator<StreamChunk> {
    const timed = createTimedSignal(request.signal, CHAT_TIMEOUT_MS);
    let finishedChoice = false;
    try {
      const response = await client.chat.completions.create(
        buildChatParams(provider, { ...request, stream: true }) as unknown as OpenAI.Chat.Completions.ChatCompletionCreateParamsStreaming,
        { signal: timed.signal }
      ).asResponse();
      for await (const data of readSse(response)) {
        if (data === "[DONE]") return;
        const chunk = parseSseData<ChatCompletionChunk & { error?: unknown }>(data, provider.id);
        if (chunk.error) throw classifyProviderError(chunk.error, provider.id);
        const choice = chunk.choices?.[0];
        if (choice?.finish_reason) finishedChoice = true;
        yield {
          delta: choice?.delta?.content ?? "",
          finishReason: choice?.finish_reason ?? null,
          usage: toUsage(chunk.usage),
        };
      }
      if (!finishedChoice) throw streamInterrupted(provider.id);
    } catch (err) {
      throw normalizeTransportError(err, provider.id, request.signal, timed);
    } finally {
      timed.clear();
    }
  }

  async function listModels(signal?: AbortSignal): Promise<string[]> {
    const timed = createTimedSignal(signal, MODELS_TIMEOUT_MS);
    try {
      const page = await client.models.list({ signal: timed.signal });
      return page.data.map((model) => model.id).filter(Boolean);
    } catch (err) {
      throw normalizeTransportError(err, provider.id, signal, timed);
    } finally {
      timed.clear();
    }
  }

  return { provider, createChatCompletion, createStream, listModels };
}

/* -------------------------------------------------------------------------------------------------
 * Anthropic Messages（原生协议）
 * Claude 的 OpenAI 兼容层不允许 json_object、且新模型对 temperature 很严格；这里直接实现
 * Messages API，保留流式、取消、超时和 usage，避免用名字伪装成 OpenAI-compatible。
 * ------------------------------------------------------------------------------------------------- */

const ANTHROPIC_VERSION = "2023-06-01";
const ANTHROPIC_DEFAULT_MAX_TOKENS = 8_192;

function anthropicEndpoint(baseURL: URL, path: "/messages" | "/models"): URL {
  const endpoint = new URL(baseURL);
  const prefix = endpoint.pathname.replace(/\/+$/, "");
  endpoint.pathname = prefix.endsWith("/v1") ? prefix + path : prefix + "/v1" + path;
  return endpoint;
}

interface TimedSignal {
  signal: AbortSignal;
  timedOut: () => boolean;
  clear: () => void;
}

function createTimedSignal(signal: AbortSignal | undefined, timeoutMs: number): TimedSignal {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  return {
    signal: signal ? AbortSignal.any([signal, controller.signal]) : controller.signal,
    timedOut: () => timedOut,
    clear: () => clearTimeout(timer),
  };
}

async function anthropicHttpError(response: Response): Promise<Error> {
  let providerCode: string | undefined;
  try {
    const body = await response.json() as { error?: { type?: string; code?: string } };
    providerCode = body.error?.type ?? body.error?.code;
  } catch {
    // 不保留 provider 原始正文，避免其回显密钥。
  }
  const error = new Error(`Anthropic request failed (${response.status})`) as Error & { status: number; code?: string };
  error.status = response.status;
  error.code = providerCode;
  return error;
}

interface AnthropicPayload {
  content?: Array<{ type?: string; text?: string }>;
  usage?: { input_tokens?: number; output_tokens?: number };
  stop_reason?: string | null;
}

function sseData(block: string): string {
  return block.split("\n")
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trim())
    .join("\n");
}

function streamInterrupted(providerId: string): AIError {
  return new AIError("AI_STREAM_INTERRUPTED", "AI 回答中断，请重试。", { providerId });
}

function parseSseData<T extends object>(data: string, providerId: string): T {
  try {
    const value = JSON.parse(data);
    if (value && typeof value === "object" && !Array.isArray(value)) return value as T;
  } catch {
    // 上游帧可能包含作答或密钥，错误只保留本地文案。
  }
  throw streamInterrupted(providerId);
}

async function* readSse(response: Response): AsyncGenerator<string> {
  const body = response.body;
  if (!body) return;
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let skipLeadingNewline = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      let text = decoder.decode(value, { stream: true });
      if (!text) continue;
      if (skipLeadingNewline && text.startsWith("\n")) text = text.slice(1);
      skipLeadingNewline = text.endsWith("\r");
      buffer += text.replace(/\r\n?/g, "\n");
      let boundary = buffer.indexOf("\n\n");
      while (boundary >= 0) {
        const block = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        const data = sseData(block);
        if (data) yield data;
        boundary = buffer.indexOf("\n\n");
      }
    }
    buffer += decoder.decode().replace(/\r\n?/g, "\n");
    const remaining = sseData(buffer);
    if (remaining) yield remaining;
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

interface AnthropicBody {
  model: string;
  max_tokens: number;
  messages: Array<{ role: "user" | "assistant"; content: string }>;
  system?: string;
  stream?: boolean;
}

function anthropicRequestBody(request: ChatRequest): AnthropicBody {
  const system = request.messages.filter((message) => message.role === "system").map((message) => message.content).join("\n\n");
  const messages = request.messages
    .filter((message): message is ChatMessage & { role: "user" | "assistant" } => message.role === "user" || message.role === "assistant")
    .map((message) => ({ role: message.role, content: message.content }));
  return {
    model: request.model,
    max_tokens: request.maxTokens ?? ANTHROPIC_DEFAULT_MAX_TOKENS,
    ...(system ? { system } : {}),
    messages,
    ...(request.stream ? { stream: true } : {}),
  };
}

function createAnthropicTransport(provider: ProviderConfig, baseURL: URL): ChatTransport {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "anthropic-version": ANTHROPIC_VERSION,
    ...(provider.apiKey ? { "x-api-key": provider.apiKey } : {}),
  };

  async function postMessages(request: ChatRequest, timed: TimedSignal): Promise<Response> {
    const response = await fetch(anthropicEndpoint(baseURL, "/messages"), {
      method: "POST",
      headers,
      body: JSON.stringify(anthropicRequestBody(request)),
      redirect: "error",
      signal: timed.signal,
    });
    if (!response.ok) throw await anthropicHttpError(response);
    return response;
  }

  async function createChatCompletion(request: ChatRequest): Promise<ChatResponse> {
    const timed = createTimedSignal(request.signal, CHAT_TIMEOUT_MS);
    try {
      const response = await postMessages({ ...request, stream: false }, timed);
      const payload = await response.json() as AnthropicPayload;
      const content = (payload.content ?? [])
        .filter((block) => block.type === "text" && typeof block.text === "string")
        .map((block) => block.text)
        .join("");
      return {
        content: content || null,
        usage: normalizeChatUsage(payload.usage?.input_tokens, payload.usage?.output_tokens),
        finishReason: payload.stop_reason ?? null,
      };
    } catch (err) {
      throw normalizeTransportError(err, provider.id, request.signal, timed);
    } finally {
      timed.clear();
    }
  }

  async function* createStream(request: ChatRequest): AsyncGenerator<StreamChunk> {
    const timed = createTimedSignal(request.signal, CHAT_TIMEOUT_MS);
    let promptTokens: number | null = null;
    let completionTokens: number | null = null;
    let completion = classifyGenerationCompletion(null);
    try {
      const response = await postMessages({ ...request, stream: true }, timed);
      for await (const data of readSse(response)) {
        const payload = parseSseData<Record<string, unknown>>(data, provider.id);
        if (payload.type === "error") {
          throw classifyProviderError(payload.error, provider.id);
        }
        if (payload.type === "message_start") {
          const message = payload.message as AnthropicPayload | undefined;
          promptTokens = message?.usage?.input_tokens ?? promptTokens;
          continue;
        }
        if (payload.type === "content_block_start") {
          const block = payload.content_block as { type?: string; text?: string } | undefined;
          if (block?.type === "text" && block.text) yield { delta: block.text, finishReason: null, usage: null };
          continue;
        }
        if (payload.type === "content_block_delta") {
          const delta = payload.delta as { type?: string; text?: string } | undefined;
          if (delta?.type === "text_delta" && delta.text) yield { delta: delta.text, finishReason: null, usage: null };
          continue;
        }
        if (payload.type === "message_delta") {
          const usage = payload.usage as AnthropicPayload["usage"] | undefined;
          completionTokens = usage?.output_tokens ?? completionTokens;
          const delta = payload.delta as { stop_reason?: string | null } | undefined;
          completion = updateGenerationCompletion(completion, delta?.stop_reason);
          continue;
        }
        if (payload.type === "message_stop") {
          yield {
            delta: "",
            finishReason: completion.finishReason,
            usage: normalizeChatUsage(promptTokens, completionTokens),
          };
          return;
        }
      }
      throw streamInterrupted(provider.id);
    } catch (err) {
      const error = normalizeTransportError(err, provider.id, request.signal, timed);
      // Anthropic may report usage before message_stop, even if the stream then breaks.
      throw new AIError(error.code, error.message, {
        ...error,
        usage: normalizeChatUsage(promptTokens, completionTokens),
      });
    } finally {
      timed.clear();
    }
  }

  async function listModels(signal?: AbortSignal): Promise<string[]> {
    const timed = createTimedSignal(signal, MODELS_TIMEOUT_MS);
    try {
      const response = await fetch(anthropicEndpoint(baseURL, "/models"), {
        headers,
        redirect: "error",
        signal: timed.signal,
      });
      if (!response.ok) throw await anthropicHttpError(response);
      const payload = await response.json() as { data?: Array<{ id?: string }> };
      return (payload.data ?? []).map((model) => model.id).filter((id): id is string => Boolean(id));
    } catch (err) {
      throw normalizeTransportError(err, provider.id, signal, timed);
    } finally {
      timed.clear();
    }
  }

  return { provider, createChatCompletion, createStream, listModels };
}

export function createChatTransport(provider: ProviderConfig): ChatTransport {
  let baseURL: URL;
  try {
    baseURL = new URL(providerEndpoint(provider.type, provider.networkScope, provider.baseURL));
  } catch (error) {
    throw new AIError("AI_PROVIDER_UNREACHABLE", (error as Error).message, { providerId: provider.id });
  }
  return getProviderProtocol(provider.type) === "anthropic"
    ? createAnthropicTransport(provider, baseURL)
    : createOpenAITransport(provider, baseURL);
}
