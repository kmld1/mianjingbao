/**
 * 厂商预设与协议能力的唯一来源。
 *
 * 界面（apps/web）只从这里生成预设表单，服务端运输层也只从这里选择协议与默认参数，
 * 避免客户端和服务端各自维护一份相互矛盾的厂商清单。
 *
 * 地址与模型依据 2026-11-08 的官方文档核对：
 * - OpenAI: https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create
 * - DeepSeek: https://api-docs.deepseek.com/
 * - 通义千问: https://help.aliyun.com/zh/model-studio/compatibility-of-openai-with-dashscope
 * - Kimi: https://platform.kimi.com/docs/api/overview
 * - 智谱 GLM: https://docs.bigmodel.cn/cn/guide/develop/openai/introduction
 * - 豆包: https://docs.volcengine.com/docs/82379/1330626
 * - 硅基流动: https://docs.siliconflow.cn/cn/api-reference/chat-completions/chat-completions
 * - Claude: https://platform.claude.com/docs/en/cli-sdks-libraries/libraries/openai-sdk
 * - Gemini: https://aistudio.google.com/docs/openai
 */

export const PROVIDER_TYPES = [
  "openai",
  "deepseek",
  "qwen",
  "kimi",
  "glm",
  "doubao",
  "siliconflow",
  "claude",
  "gemini",
  "ollama",
  "lmstudio",
  "openai-compatible",
  "anthropic-compatible",
] as const;

export type ProviderType = (typeof PROVIDER_TYPES)[number];
export type NetworkScope = "local" | "cloud";
export type ProviderProtocol = "openai" | "anthropic";
export type ProviderGroup = "cloud" | "local" | "custom";

/** 可执行能力：只有当前 transport + 模型配置确实支持才为 true。 */
export interface ProviderCapabilities {
  /** provider 支持 thinking 类参数（由 adapter 注入，如 DeepSeek） */
  thinking?: boolean;
  /** 支持 response_format=json_object */
  jsonMode?: boolean;
  /** transport 真实发送图像/视频 payload 且模型支持 */
  multimodal?: boolean;
  /** 支持流式输出 */
  streaming?: boolean;
  /** 流式末 chunk 携带 usage */
  includeUsage?: boolean;
  /** 接受 temperature；Claude 原生 API 与 Kimi K3 不接受任意值。 */
  temperature?: boolean;
}

export interface ProviderRegion {
  id: string;
  labelKey: string;
  baseURL: string;
}

export interface ProviderPreset {
  id: string;
  type: ProviderType;
  protocol: ProviderProtocol;
  group: ProviderGroup;
  name: string;
  nameKey: string;
  baseURL: string;
  model: string;
  proModel?: string;
  /** null/undefined 表示必须由用户明确选择，不能沿用上一个厂商的范围。 */
  networkScope?: NetworkScope;
  requiresApiKey?: boolean;
  regions?: ProviderRegion[];
  capabilities: ProviderCapabilities;
  requestParams?: Record<string, unknown>;
  noteKey?: string;
  modelHintKey?: string;
  modelPlaceholder?: string;
}

export const PROVIDER_PRESETS: readonly ProviderPreset[] = [
  {
    id: "openai",
    type: "openai",
    protocol: "openai",
    group: "cloud",
    name: "OpenAI",
    nameKey: "providers.openai",
    baseURL: "https://api.openai.com/v1",
    model: "gpt-5.6-terra",
    proModel: "gpt-6-astra",
    networkScope: "cloud",
    requiresApiKey: true,
    capabilities: { jsonMode: true, streaming: true, includeUsage: true, temperature: false },
    noteKey: "providerNotes.openai",
  },
  {
    id: "deepseek",
    type: "deepseek",
    protocol: "openai",
    group: "cloud",
    name: "DeepSeek",
    nameKey: "providers.deepseek",
    baseURL: "https://api.deepseek.com/v1",
    model: "deepseek-flash",
    proModel: "deepseek-v4-pro",
    networkScope: "cloud",
    requiresApiKey: true,
    capabilities: { thinking: true, jsonMode: true, streaming: true, includeUsage: true, temperature: true },
    requestParams: { thinking: { type: "disabled" } },
    noteKey: "providerNotes.deepseek",
  },
  {
    id: "qwen",
    type: "qwen",
    protocol: "openai",
    group: "cloud",
    name: "Qwen / DashScope",
    nameKey: "providers.qwen",
    baseURL: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    model: "qwen-plus",
    proModel: "qwen3.8-max",
    networkScope: "cloud",
    requiresApiKey: true,
    regions: [
      { id: "cn", labelKey: "providerRegions.cn", baseURL: "https://dashscope.aliyuncs.com/compatible-mode/v1" },
      { id: "intl", labelKey: "providerRegions.intl", baseURL: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1" },
    ],
    capabilities: { streaming: true, includeUsage: true, temperature: true },
    noteKey: "providerNotes.qwen",
  },
  {
    id: "kimi",
    type: "kimi",
    protocol: "openai",
    group: "cloud",
    name: "Kimi",
    nameKey: "providers.kimi",
    baseURL: "https://api.moonshot.cn/v1",
    model: "kimi-k3",
    proModel: "kimi-k3.1-pro",
    networkScope: "cloud",
    requiresApiKey: true,
    regions: [
      { id: "cn", labelKey: "providerRegions.cn", baseURL: "https://api.moonshot.cn/v1" },
      { id: "intl", labelKey: "providerRegions.intl", baseURL: "https://api.moonshot.ai/v1" },
    ],
    capabilities: { streaming: true, includeUsage: true, temperature: false },
    noteKey: "providerNotes.kimi",
  },
  {
    id: "glm",
    type: "glm",
    protocol: "openai",
    group: "cloud",
    name: "Zhipu GLM",
    nameKey: "providers.glm",
    baseURL: "https://open.bigmodel.cn/api/paas/v4",
    model: "glm-5.3-flash",
    proModel: "glm-5.3",
    networkScope: "cloud",
    requiresApiKey: true,
    capabilities: { streaming: true, includeUsage: true, temperature: true },
    noteKey: "providerNotes.glm",
  },
  {
    id: "doubao",
    type: "doubao",
    protocol: "openai",
    group: "cloud",
    name: "Doubao / Ark",
    nameKey: "providers.doubao",
    baseURL: "https://ark.cn-beijing.volces.com/api/v3",
    model: "doubao-seed-2-1-pro-260915",
    networkScope: "cloud",
    requiresApiKey: true,
    capabilities: { streaming: true, includeUsage: true, temperature: true },
    noteKey: "providerNotes.doubao",
    modelHintKey: "providerNotes.doubaoModel",
  },
  {
    id: "siliconflow",
    type: "siliconflow",
    protocol: "openai",
    group: "cloud",
    name: "SiliconFlow",
    nameKey: "providers.siliconflow",
    baseURL: "https://api.siliconflow.cn/v1",
    model: "deepseek-ai/DeepSeek-V4-Flash",
    proModel: "Pro/deepseek-ai/DeepSeek-V4",
    networkScope: "cloud",
    requiresApiKey: true,
    capabilities: { jsonMode: true, streaming: true, includeUsage: true, temperature: true },
    noteKey: "providerNotes.siliconflow",
  },
  {
    id: "claude",
    type: "claude",
    protocol: "anthropic",
    group: "cloud",
    name: "Claude",
    nameKey: "providers.claude",
    baseURL: "https://api.anthropic.com",
    model: "claude-sonnet-5-5",
    proModel: "claude-opus-5-5",
    networkScope: "cloud",
    requiresApiKey: true,
    capabilities: { streaming: true, includeUsage: true, jsonMode: false, temperature: false },
    noteKey: "providerNotes.claude",
  },
  {
    id: "gemini",
    type: "gemini",
    protocol: "openai",
    group: "cloud",
    name: "Gemini",
    nameKey: "providers.gemini",
    baseURL: "https://generativelanguage.googleapis.com/v1beta/openai",
    model: "gemini-3.8-flash",
    networkScope: "cloud",
    requiresApiKey: true,
    capabilities: { streaming: true, includeUsage: true, temperature: true },
    noteKey: "providerNotes.gemini",
  },
  {
    id: "ollama",
    type: "ollama",
    protocol: "openai",
    group: "local",
    name: "Ollama",
    nameKey: "providers.ollama",
    baseURL: "http://127.0.0.1:11434/v1",
    model: "",
    networkScope: "local",
    requiresApiKey: false,
    capabilities: { streaming: true },
    noteKey: "providerNotes.ollama",
    modelPlaceholder: "qwen2.5:7b",
  },
  {
    id: "lmstudio",
    type: "lmstudio",
    protocol: "openai",
    group: "local",
    name: "LM Studio",
    nameKey: "providers.lmstudio",
    baseURL: "http://127.0.0.1:1234/v1",
    model: "",
    networkScope: "local",
    requiresApiKey: false,
    capabilities: { streaming: true },
    noteKey: "providerNotes.lmstudio",
    modelPlaceholder: "local-model",
  },
  {
    id: "openai-compatible",
    type: "openai-compatible",
    protocol: "openai",
    group: "custom",
    name: "OpenAI-compatible",
    nameKey: "providers.openaiCompatible",
    baseURL: "",
    model: "",
    capabilities: { streaming: true, temperature: true },
    noteKey: "providerNotes.openaiCompatible",
  },
  {
    id: "anthropic-compatible",
    type: "anthropic-compatible",
    protocol: "anthropic",
    group: "custom",
    name: "Anthropic-compatible",
    nameKey: "providers.anthropicCompatible",
    baseURL: "",
    model: "",
    capabilities: { streaming: true, includeUsage: true, jsonMode: false, temperature: false },
    noteKey: "providerNotes.anthropicCompatible",
  },
];

const PRESET_BY_TYPE = new Map<string, ProviderPreset>(PROVIDER_PRESETS.map((preset) => [preset.type, preset]));

export function getProviderPreset(type: ProviderType): ProviderPreset {
  return PRESET_BY_TYPE.get(type) ?? PROVIDER_PRESETS[0];
}

export function getProviderProtocol(type: ProviderType): ProviderProtocol {
  return getProviderPreset(type).protocol;
}

export function isCustomProviderType(type: ProviderType): boolean {
  return type === "openai-compatible" || type === "anthropic-compatible";
}

export function isLocalPresetType(type: ProviderType): boolean {
  return type === "ollama" || type === "lmstudio";
}

export interface BaseURLValidation {
  ok: boolean;
  error?: string;
  normalized: string;
}

const CREDENTIAL_QUERY_PARAMETER = /^(?:apikey|xapikey|subscriptionkey|ocpapimsubscriptionkey|key|token|apitoken|accesstoken|refreshtoken|idtoken|auth|authorization|secret|clientsecret|password|signature|sig|credential|xamzsignature|xamzcredential)$/i;

/** 接受本机与私网地址以及 API 版本等普通查询，凭证通过独立字段设置。 */
export function validateBaseURL(raw: string): BaseURLValidation {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, error: "invalid_url", normalized: "" };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { ok: false, error: "unsupported_protocol", normalized: "" };
  }
  if (url.username || url.password || [...url.searchParams.keys()].some((key) => CREDENTIAL_QUERY_PARAMETER.test(key.replace(/[-_]/g, "")))) {
    return { ok: false, error: "credentials_in_url", normalized: "" };
  }
  if (url.hash) return { ok: false, error: "fragment_in_url", normalized: "" };
  return { ok: true, normalized: url.origin + url.pathname.replace(/\/+$/, "") + url.search };
}

/** 固定 localhost 到回环地址，其他本地地址必须是字面 IP，避免 DNS 改写目的地。 */
export function localNetworkBaseURL(raw: string): string | null {
  const base = validateBaseURL(raw);
  if (!base.ok) return null;
  const url = new URL(base.normalized);
  if (url.hostname === "localhost") url.hostname = "127.0.0.1";
  const hostname = url.hostname;
  const ipv4 = hostname.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  const a = Number(ipv4?.[1]);
  const b = Number(ipv4?.[2]);
  const localV4 = a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
  const localV6 = hostname === "[::1]" || /^\[(?:f[cd][0-9a-f]{2}|fe[89ab][0-9a-f]{2}):/.test(hostname);
  return localV4 || localV6 ? url.origin + url.pathname.replace(/\/+$/, "") + url.search : null;
}

export function isLocalNetworkURL(raw: string): boolean {
  return localNetworkBaseURL(raw) !== null;
}

/** 保存配置和实际发起请求共用此校验，凭证仅在校验通过后交给 transport。 */
export function providerEndpoint(type: ProviderType, scope: NetworkScope, baseURL: string): string {
  const preset = getProviderPreset(type);
  if (preset.group === "local" && scope !== "local") {
    throw new Error("本地模型服务的网络范围只能是本地。");
  }
  if (preset.group === "cloud" && scope !== "cloud") {
    throw new Error("云端模型服务的网络范围只能是云端，且必须使用 HTTPS。");
  }
  const base = validateBaseURL(baseURL.trim());
  if (!base.ok) {
    if (base.error === "credentials_in_url") throw new Error("请将 Base URL 中的凭证移到单独的 API Key 字段。");
    if (base.error === "fragment_in_url") throw new Error("Base URL 不能包含 # 片段。");
    throw new Error("无效的 Base URL，只允许 http/https 地址。");
  }
  if (scope === "local") {
    const local = localNetworkBaseURL(base.normalized);
    if (!local) throw new Error("本地范围只允许本机或私有网络的 IP 地址，也可以使用 localhost。");
    return local;
  }
  if (scope !== "cloud" || new URL(base.normalized).protocol !== "https:") {
    throw new Error("云端模型服务必须使用 HTTPS，请在设置中更新 Base URL。");
  }
  return base.normalized;
}
