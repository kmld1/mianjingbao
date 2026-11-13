import {
  getProviderPreset,
  isLocalPresetType,
  localNetworkBaseURL,
  validateBaseURL,
  type NetworkScope,
  type ProviderCapabilities,
  type ProviderType,
} from "./provider-catalog";

export type { NetworkScope, ProviderCapabilities, ProviderProtocol, ProviderType } from "./provider-catalog";
export { getProviderPreset, getProviderProtocol, isCustomProviderType, isLocalPresetType, isLocalNetworkURL, localNetworkBaseURL, validateBaseURL } from "./provider-catalog";

export interface ProviderConfig {
  /** 实例 id，允许多个同 type 实例（如 custom-1 / custom-2） */
  id: string;
  name: string;
  type: ProviderType;
  /** local：仅本地网络（Ollama/LM Studio/LAN）；cloud：公网 API */
  networkScope: NetworkScope;
  /** 已校验的 baseURL，不含内嵌凭证 */
  baseURL: string;
  apiKey?: string;
  enabled: boolean;
  models: { flash: string; pro?: string };
  capabilities: ProviderCapabilities;
  /** adapter 注入的 provider 私有参数（只发给该 provider） */
  requestParams?: Record<string, unknown>;
  /** CNY / 1k tokens；本地 provider 不设置 */
  costPer1kTokens?: { input: number; output: number };
}

function presetConfig(type: ProviderType, overrides: Partial<ProviderConfig> = {}): ProviderConfig {
  const preset = getProviderPreset(type);
  return {
    id: preset.type,
    name: preset.name,
    type: preset.type,
    networkScope: preset.networkScope ?? "cloud",
    baseURL: preset.baseURL || "https://api.example.com/v1",
    enabled: true,
    models: { flash: preset.model, ...(preset.proModel ? { pro: preset.proModel } : {}) },
    capabilities: { ...preset.capabilities },
    ...(preset.requestParams ? { requestParams: { ...preset.requestParams } } : {}),
    ...overrides,
  };
}

export const OPENAI_PRESET = presetConfig("openai");
export const DEEPSEEK_PRESET = presetConfig("deepseek", {
  costPer1kTokens: { input: 0.001, output: 0.002 },
});
export const QWEN_PRESET = presetConfig("qwen", {
  costPer1kTokens: { input: 0.002, output: 0.006 },
});
export const KIMI_PRESET = presetConfig("kimi");
export const GLM_PRESET = presetConfig("glm");
export const DOUBAO_PRESET = presetConfig("doubao");
export const SILICONFLOW_PRESET = presetConfig("siliconflow");
export const CLAUDE_PRESET = presetConfig("claude");
export const GEMINI_PRESET = presetConfig("gemini");
export const OLLAMA_PRESET = presetConfig("ollama", { baseURL: "http://localhost:11434/v1" });
export const LMSTUDIO_PRESET = presetConfig("lmstudio", { baseURL: "http://localhost:1234/v1" });
export const CUSTOM_OPENAI_PRESET = presetConfig("openai-compatible");
export const CUSTOM_ANTHROPIC_PRESET = presetConfig("anthropic-compatible", {
  baseURL: "https://api.anthropic.com",
});

export const PRESETS: Record<ProviderType, ProviderConfig> = {
  openai: OPENAI_PRESET,
  deepseek: DEEPSEEK_PRESET,
  qwen: QWEN_PRESET,
  kimi: KIMI_PRESET,
  glm: GLM_PRESET,
  doubao: DOUBAO_PRESET,
  siliconflow: SILICONFLOW_PRESET,
  claude: CLAUDE_PRESET,
  gemini: GEMINI_PRESET,
  ollama: OLLAMA_PRESET,
  lmstudio: LMSTUDIO_PRESET,
  "openai-compatible": CUSTOM_OPENAI_PRESET,
  "anthropic-compatible": CUSTOM_ANTHROPIC_PRESET,
};

export interface NormalizeProviderInput {
  id: string;
  name?: string;
  type: ProviderType;
  networkScope?: NetworkScope;
  baseURL: string;
  apiKey?: string;
  model: string;
  proModel?: string;
}

export function normalizeProviderConfig(input: NormalizeProviderInput): ProviderConfig {
  const preset = getProviderPreset(input.type);
  const base = validateBaseURL(input.baseURL.trim());
  if (!base.ok) {
    if (base.error === "credentials_in_url") throw new Error("请将 Base URL 中的凭证移到单独的 API Key 字段。");
    if (base.error === "fragment_in_url") throw new Error("Base URL 不能包含 # 片段。");
    throw new Error(`无效的 Base URL（${base.error}）：只允许 http/https 地址。`);
  }
  const requestedScope: NetworkScope = input.networkScope ?? preset.networkScope ?? "cloud";
  if (isLocalPresetType(input.type) && requestedScope !== "local") {
    throw new Error(`${preset.name} 是本地模型服务，网络范围只能是本地。`);
  }
  const baseURL = requestedScope === "local" ? localNetworkBaseURL(base.normalized) : base.normalized;
  if (!baseURL) {
    throw new Error("本地范围只允许本机或私有网络的 IP 地址，也可以使用 localhost。");
  }
  const model = input.model.trim();
  if (!model) {
    throw new Error("模型名称不能为空。");
  }
  const proModel = input.proModel?.trim();
  return {
    id: input.id,
    name: input.name?.trim() || preset.name,
    type: input.type,
    networkScope: requestedScope,
    baseURL,
    apiKey: input.apiKey,
    enabled: true,
    models: { flash: model, ...(proModel ? { pro: proModel } : {}) },
    capabilities: { ...preset.capabilities },
    ...(preset.requestParams ? { requestParams: { ...preset.requestParams } } : {}),
  };
}
