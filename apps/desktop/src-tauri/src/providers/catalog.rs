//! Provider 预设单一事实来源（13 个）。
//!
//! 与 021 `G3-PROVIDER-CONTRACTS.md` 逐项一致。界面与服务端不得各维护一套。
//! 费用：本轮没有可信的价格表，`estimatedCostCNY` 一律为 null / unknown，
//! 不得把未知费用写成 0。

use serde::Serialize;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Protocol {
    #[serde(rename = "openai")]
    OpenAiCompatible,
    #[serde(rename = "anthropic")]
    AnthropicMessages,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum NetworkScope {
    Local,
    Cloud,
    Custom,
}

impl NetworkScope {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Local => "local",
            Self::Cloud => "cloud",
            Self::Custom => "custom",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Capabilities {
    pub json_mode: bool,
    pub stream: bool,
    pub usage: bool,
    pub temperature: bool,
    pub thinking: bool,
    /// OpenAI 新模型使用 `max_completion_tokens` 而不是 `max_tokens`。
    pub max_completion_tokens: bool,
}

const fn caps(
    json_mode: bool,
    stream: bool,
    usage: bool,
    temperature: bool,
    thinking: bool,
    max_completion_tokens: bool,
) -> Capabilities {
    Capabilities {
        json_mode,
        stream,
        usage,
        temperature,
        thinking,
        max_completion_tokens,
    }
}

#[derive(Debug, Clone, Copy)]
pub struct ProviderPreset {
    pub id: &'static str,
    pub label: &'static str,
    pub protocol: Protocol,
    pub network_scope: NetworkScope,
    pub base_url: &'static str,
    pub default_model: &'static str,
    pub pro_model: Option<&'static str>,
    pub capabilities: Capabilities,
    pub requires_key: bool,
}

pub const PRESETS: [ProviderPreset; 13] = [
    ProviderPreset {
        id: "openai",
        label: "OpenAI",
        protocol: Protocol::OpenAiCompatible,
        network_scope: NetworkScope::Cloud,
        base_url: "https://api.openai.com/v1",
        default_model: "gpt-5.6-terra",
        pro_model: Some("gpt-6-astra"),
        capabilities: caps(true, true, true, false, false, true),
        requires_key: true,
    },
    ProviderPreset {
        id: "deepseek",
        label: "DeepSeek",
        protocol: Protocol::OpenAiCompatible,
        network_scope: NetworkScope::Cloud,
        base_url: "https://api.deepseek.com/v1",
        default_model: "deepseek-flash",
        pro_model: Some("deepseek-v4-pro"),
        capabilities: caps(true, true, true, true, true, false),
        requires_key: true,
    },
    ProviderPreset {
        id: "qwen",
        label: "通义千问",
        protocol: Protocol::OpenAiCompatible,
        network_scope: NetworkScope::Cloud,
        base_url: "https://dashscope.aliyuncs.com/compatible-mode/v1",
        default_model: "qwen-plus",
        pro_model: Some("qwen3.8-max"),
        capabilities: caps(false, true, true, true, false, false),
        requires_key: true,
    },
    ProviderPreset {
        id: "kimi",
        label: "Kimi",
        protocol: Protocol::OpenAiCompatible,
        network_scope: NetworkScope::Cloud,
        base_url: "https://api.moonshot.cn/v1",
        default_model: "kimi-k3",
        pro_model: Some("kimi-k3.1-pro"),
        capabilities: caps(false, true, true, false, false, false),
        requires_key: true,
    },
    ProviderPreset {
        id: "glm",
        label: "智谱 GLM",
        protocol: Protocol::OpenAiCompatible,
        network_scope: NetworkScope::Cloud,
        base_url: "https://open.bigmodel.cn/api/paas/v4",
        default_model: "glm-5.3-flash",
        pro_model: Some("glm-5.3"),
        capabilities: caps(false, true, true, true, false, false),
        requires_key: true,
    },
    ProviderPreset {
        id: "doubao",
        label: "豆包",
        protocol: Protocol::OpenAiCompatible,
        network_scope: NetworkScope::Cloud,
        base_url: "https://ark.cn-beijing.volces.com/api/v3",
        default_model: "doubao-seed-2-1-pro-260915",
        pro_model: None,
        capabilities: caps(false, true, true, true, false, false),
        requires_key: true,
    },
    ProviderPreset {
        id: "siliconflow",
        label: "硅基流动",
        protocol: Protocol::OpenAiCompatible,
        network_scope: NetworkScope::Cloud,
        base_url: "https://api.siliconflow.cn/v1",
        default_model: "deepseek-ai/DeepSeek-V4-Flash",
        pro_model: Some("Pro/deepseek-ai/DeepSeek-V4"),
        capabilities: caps(true, true, true, true, false, false),
        requires_key: true,
    },
    ProviderPreset {
        id: "claude",
        label: "Claude",
        protocol: Protocol::AnthropicMessages,
        network_scope: NetworkScope::Cloud,
        base_url: "https://api.anthropic.com",
        default_model: "claude-sonnet-5-5",
        pro_model: Some("claude-opus-5-5"),
        capabilities: caps(false, true, true, false, false, false),
        requires_key: true,
    },
    ProviderPreset {
        id: "gemini",
        label: "Gemini",
        protocol: Protocol::OpenAiCompatible,
        network_scope: NetworkScope::Cloud,
        base_url: "https://generativelanguage.googleapis.com/v1beta/openai",
        default_model: "gemini-3.8-flash",
        pro_model: None,
        capabilities: caps(false, true, true, true, false, false),
        requires_key: true,
    },
    ProviderPreset {
        id: "ollama",
        label: "Ollama",
        protocol: Protocol::OpenAiCompatible,
        network_scope: NetworkScope::Local,
        base_url: "http://127.0.0.1:11434/v1",
        default_model: "",
        pro_model: None,
        capabilities: caps(false, true, false, false, false, false),
        requires_key: false,
    },
    ProviderPreset {
        id: "lmstudio",
        label: "LM Studio",
        protocol: Protocol::OpenAiCompatible,
        network_scope: NetworkScope::Local,
        base_url: "http://127.0.0.1:1234/v1",
        default_model: "",
        pro_model: None,
        capabilities: caps(false, true, false, false, false, false),
        requires_key: false,
    },
    ProviderPreset {
        id: "openai-compatible",
        label: "OpenAI 兼容服务",
        protocol: Protocol::OpenAiCompatible,
        network_scope: NetworkScope::Custom,
        base_url: "",
        default_model: "",
        pro_model: None,
        capabilities: caps(false, true, false, true, false, false),
        requires_key: false,
    },
    ProviderPreset {
        id: "anthropic-compatible",
        label: "Anthropic 兼容服务",
        protocol: Protocol::AnthropicMessages,
        network_scope: NetworkScope::Custom,
        base_url: "",
        default_model: "",
        pro_model: None,
        capabilities: caps(false, true, true, false, false, false),
        requires_key: false,
    },
];

pub fn find(id: &str) -> Option<&'static ProviderPreset> {
    PRESETS.iter().find(|preset| preset.id == id)
}

pub fn is_custom(preset: &ProviderPreset) -> bool {
    preset.network_scope == NetworkScope::Custom
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    #[test]
    fn exactly_thirteen_unique_presets() {
        assert_eq!(PRESETS.len(), 13);
        let ids: HashSet<&str> = PRESETS.iter().map(|preset| preset.id).collect();
        assert_eq!(ids.len(), 13);
        assert!(find("deepseek").is_some());
        assert!(find("unknown").is_none());
    }

    #[test]
    fn cloud_presets_use_https_and_local_presets_use_loopback() {
        for preset in PRESETS {
            match preset.network_scope {
                NetworkScope::Cloud => {
                    assert!(preset.base_url.starts_with("https://"), "{}", preset.id);
                    assert!(preset.requires_key, "{}", preset.id);
                }
                NetworkScope::Local => {
                    assert!(
                        preset.base_url.starts_with("http://127.0.0.1:"),
                        "{}",
                        preset.id
                    );
                    assert!(!preset.requires_key, "{}", preset.id);
                }
                NetworkScope::Custom => {
                    assert!(preset.base_url.is_empty(), "{}", preset.id);
                }
            }
        }
    }

    #[test]
    fn provider_specific_capabilities_match_contract() {
        let claude = find("claude").unwrap();
        assert_eq!(claude.protocol, Protocol::AnthropicMessages);
        assert!(!claude.capabilities.json_mode);
        assert!(!claude.capabilities.temperature);
        assert!(find("deepseek").unwrap().capabilities.thinking);
        assert!(find("openai").unwrap().capabilities.max_completion_tokens);
        assert!(!find("ollama").unwrap().capabilities.usage);
    }
}
