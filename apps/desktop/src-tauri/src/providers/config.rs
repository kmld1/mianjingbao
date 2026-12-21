//! Provider 配置、授权与密钥绑定。
//!
//! - 非密钥配置存 `app_config`；API Key 只存系统凭证存储。
//! - 默认 `local_only`；云端调用必须 `hybrid` + 该来源显式同意。
//! - 内建 Provider 的 Base URL 固定，防止把密钥静默重定向到其他主机。
//! - 更换 origin 清空该 Provider 旧密钥。

use reqwest::Url;
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;

use crate::db::repo;
use crate::error::AppError;

use super::catalog::{self, ProviderPreset};
use super::errors::{AiError, AiErrorCode, AiResult};
use super::secrets::{SecretStore, origin_of};
use super::security::{UrlScope, validate_base_url};

pub const MODE_LOCAL_ONLY: &str = "local_only";
pub const MODE_HYBRID: &str = "hybrid";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProviderConfig {
    pub provider_id: String,
    pub base_url: String,
    pub model: String,
    #[serde(default)]
    pub network_scope: Option<String>,
    #[serde(default = "default_enabled")]
    pub enabled: bool,
    #[serde(default)]
    pub cloud_consent: bool,
}

fn default_enabled() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AiSettings {
    pub mode: String,
    pub active_provider: Option<String>,
    pub providers: Vec<ProviderConfig>,
    /// 密钥是否存在（不返回值本身）。
    pub has_keys: Vec<String>,
}

impl Default for AiSettings {
    fn default() -> Self {
        Self {
            mode: MODE_LOCAL_ONLY.to_string(),
            active_provider: None,
            providers: Vec::new(),
            has_keys: Vec::new(),
        }
    }
}

fn config_key(provider_id: &str) -> String {
    format!("ai.provider.{provider_id}")
}

pub fn scope_of(preset: &ProviderPreset, config: &ProviderConfig) -> AiResult<UrlScope> {
    match preset.network_scope {
        catalog::NetworkScope::Local => Ok(UrlScope::Local),
        catalog::NetworkScope::Cloud => Ok(UrlScope::Cloud),
        catalog::NetworkScope::Custom => match config.network_scope.as_deref() {
            Some("local") => Ok(UrlScope::Local),
            Some("cloud") => Ok(UrlScope::Cloud),
            _ => Err(AiError::new(AiErrorCode::NotConfigured)
                .with_message("自定义 Provider 必须明确选择本地或云端范围。")),
        },
    }
}

/// 校验并归一配置；不读取密钥。
pub fn validate_config(
    config: &ProviderConfig,
) -> AiResult<(&'static ProviderPreset, Url, UrlScope, String)> {
    let preset = catalog::find(&config.provider_id)
        .ok_or_else(|| AiError::new(AiErrorCode::NotConfigured).with_message("未知的模型来源。"))?;
    let scope = scope_of(preset, config)?;
    let base = if catalog::is_custom(preset) {
        if config.base_url.trim().is_empty() {
            return Err(AiError::new(AiErrorCode::NotConfigured)
                .with_message("自定义 Provider 必须填写 Base URL。"));
        }
        config.base_url.trim().to_string()
    } else {
        if config.base_url.trim().is_empty() {
            preset.base_url.to_string()
        } else if normalized(&config.base_url) != normalized(preset.base_url) {
            return Err(AiError::new(AiErrorCode::NotConfigured)
                .with_message("内建 Provider 的 Base URL 不可修改；请改用自定义 Provider。"));
        } else {
            preset.base_url.to_string()
        }
    };
    let url = validate_base_url(&base, scope)?;
    let model = if config.model.trim().is_empty() {
        preset.default_model.to_string()
    } else {
        config.model.trim().to_string()
    };
    if model.is_empty() {
        return Err(AiError::new(AiErrorCode::NotConfigured).with_message("必须填写模型名称。"));
    }
    Ok((preset, url, scope, model))
}

fn normalized(value: &str) -> String {
    value.trim().trim_end_matches('/').to_ascii_lowercase()
}

pub async fn load_settings(
    pool: &SqlitePool,
    store: &dyn SecretStore,
) -> Result<AiSettings, AppError> {
    let mode = repo::config::get(pool, "ai.mode")
        .await?
        .and_then(|value| value.as_str().map(str::to_string))
        .filter(|value| value == MODE_LOCAL_ONLY || value == MODE_HYBRID)
        .unwrap_or_else(|| MODE_LOCAL_ONLY.to_string());
    let active_provider = repo::config::get(pool, "ai.active_provider")
        .await?
        .and_then(|value| value.as_str().map(str::to_string))
        .filter(|value| !value.is_empty());
    let mut providers = Vec::new();
    let mut has_keys = Vec::new();
    for (key, value) in repo::config::list_by_category(pool, "ai").await? {
        let Some(provider_id) = key.strip_prefix("ai.provider.") else {
            continue;
        };
        let Ok(config) = serde_json::from_value::<ProviderConfig>(value) else {
            continue;
        };
        if config.provider_id != provider_id {
            continue;
        }
        if let Ok((_, url, _, _)) = validate_config(&config)
            && store.has(provider_id, &origin_of(&url)).await?
        {
            has_keys.push(provider_id.to_string());
        }
        providers.push(config);
    }
    providers.sort_by(|a, b| a.provider_id.cmp(&b.provider_id));
    Ok(AiSettings {
        mode,
        active_provider,
        providers,
        has_keys,
    })
}

pub async fn normalize_config(
    pool: &SqlitePool,
    store: &dyn SecretStore,
    config: &ProviderConfig,
) -> Result<ProviderConfig, AppError> {
    let (_, url, _, model) = validate_config(config).map_err(AiError::into_app_error)?;
    let previous = repo::config::get(pool, &config_key(&config.provider_id)).await?;
    if let Some(previous) =
        previous.and_then(|value| serde_json::from_value::<ProviderConfig>(value).ok())
        && let Ok((_, previous_url, _, _)) = validate_config(&previous)
        && origin_of(&previous_url) != origin_of(&url)
    {
        // 来源变化：旧密钥不得沿用。
        store.clear_provider(&config.provider_id).await?;
    }
    let normalized = ProviderConfig {
        provider_id: config.provider_id.clone(),
        base_url: url.to_string().trim_end_matches('/').to_string(),
        model,
        network_scope: config.network_scope.clone(),
        enabled: config.enabled,
        cloud_consent: config.cloud_consent,
    };
    Ok(normalized)
}

pub async fn save_config(
    pool: &SqlitePool,
    store: &dyn SecretStore,
    config: &ProviderConfig,
) -> Result<ProviderConfig, AppError> {
    let normalized = normalize_config(pool, store, config).await?;
    crate::services::adaptive::policy::replace(pool, &normalized, &[]).await?;
    Ok(normalized)
}

pub async fn set_mode(pool: &SqlitePool, mode: &str) -> Result<(), AppError> {
    if mode != MODE_LOCAL_ONLY && mode != MODE_HYBRID {
        return Err(AppError::validation("不支持的联网授权模式。"));
    }
    repo::config::set(pool, "ai.mode", &serde_json::json!(mode), "ai").await
}

pub async fn set_active_provider(pool: &SqlitePool, provider_id: &str) -> Result<(), AppError> {
    if repo::config::get(pool, &config_key(provider_id))
        .await?
        .is_none()
    {
        return Err(AppError::validation("该模型来源尚未配置。"));
    }
    repo::config::set(
        pool,
        "ai.active_provider",
        &serde_json::json!(provider_id),
        "ai",
    )
    .await
}

pub struct AuthorizedProvider {
    pub preset: &'static ProviderPreset,
    pub config: ProviderConfig,
    pub base_url: Url,
    pub scope: UrlScope,
    pub model: String,
    pub api_key: Option<String>,
}

impl std::fmt::Debug for AuthorizedProvider {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("AuthorizedProvider")
            .field("provider_id", &self.config.provider_id)
            .field("scope", &self.scope)
            .finish_non_exhaustive()
    }
}

/// 调用前授权：未授权时不得发出任何网络请求。
pub async fn authorize(
    pool: &SqlitePool,
    store: &dyn SecretStore,
    provider_id: &str,
) -> Result<AuthorizedProvider, AppError> {
    let settings = load_settings(pool, store).await?;
    let config = settings
        .providers
        .iter()
        .find(|config| config.provider_id == provider_id)
        .cloned()
        .or_else(|| {
            // 允许使用默认配置调用内建本地 Provider。
            catalog::find(provider_id).and_then(|preset| {
                if preset.network_scope == catalog::NetworkScope::Local {
                    Some(ProviderConfig {
                        provider_id: preset.id.to_string(),
                        base_url: preset.base_url.to_string(),
                        model: preset.default_model.to_string(),
                        network_scope: None,
                        enabled: true,
                        cloud_consent: false,
                    })
                } else {
                    None
                }
            })
        })
        .ok_or_else(|| {
            AppError::new(
                "AI_NOT_CONFIGURED",
                "尚未配置该模型来源。请先在设置中完成配置。",
            )
        })?;
    let (preset, url, scope, model) = validate_config(&config).map_err(AiError::into_app_error)?;
    if !config.enabled {
        return Err(AppError::new("AI_NOT_CONFIGURED", "模型来源已停用。"));
    }
    if scope == UrlScope::Cloud || !super::security::on_device(&url) {
        if settings.mode != MODE_HYBRID {
            return Err(AppError::new(
                "AI_NOT_CONFIGURED",
                "尚未授权云端模型调用。当前仅允许本地模型。",
            ));
        }
        if !config.cloud_consent {
            return Err(AppError::new(
                "AI_NOT_CONFIGURED",
                "尚未确认向该模型来源发送数据。",
            ));
        }
    }
    let api_key = if preset.requires_key {
        match store.get(&config.provider_id, &origin_of(&url)).await? {
            Some(key) => Some(key),
            None => {
                return Err(AppError::new(
                    "AI_NOT_CONFIGURED",
                    "该模型来源缺少 API Key。",
                ));
            }
        }
    } else if catalog::is_custom(preset) {
        store.get(&config.provider_id, &origin_of(&url)).await?
    } else {
        None
    };
    Ok(AuthorizedProvider {
        preset,
        config,
        base_url: url,
        scope,
        model,
        api_key,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Database;
    use crate::providers::secrets::MemorySecretStore;

    fn config(id: &str, base: &str, model: &str) -> ProviderConfig {
        ProviderConfig {
            provider_id: id.into(),
            base_url: base.into(),
            model: model.into(),
            network_scope: None,
            enabled: true,
            cloud_consent: false,
        }
    }

    #[test]
    fn built_in_base_url_is_fixed_but_custom_is_allowed() {
        assert!(
            validate_config(&config(
                "openai",
                "https://evil.example.com/v1",
                "gpt-5.6-terra"
            ))
            .is_err()
        );
        let ok = validate_config(&config(
            "openai",
            "https://api.openai.com/v1",
            "gpt-5.6-terra",
        ));
        assert!(ok.is_ok());
        let custom = ProviderConfig {
            provider_id: "openai-compatible".into(),
            base_url: "http://127.0.0.1:8080/v1".into(),
            model: "local-model".into(),
            network_scope: Some("local".into()),
            enabled: true,
            cloud_consent: false,
        };
        assert!(validate_config(&custom).is_ok());
        let missing_scope = ProviderConfig {
            network_scope: None,
            ..custom
        };
        assert!(validate_config(&missing_scope).is_err());
    }

    #[tokio::test]
    async fn save_load_and_origin_change_clears_key() {
        let db = Database::open_in_memory().await.unwrap();
        let store = MemorySecretStore::new();
        let mut custom = config("openai-compatible", "http://127.0.0.1:8080/v1", "m1");
        custom.network_scope = Some("local".into());
        let saved = save_config(db.pool(), &store, &custom).await.unwrap();
        let origin = origin_of(&Url::parse(&saved.base_url).unwrap());
        store
            .set("openai-compatible", &origin, "sk-test")
            .await
            .unwrap();
        let settings = load_settings(db.pool(), &store).await.unwrap();
        assert_eq!(settings.providers.len(), 1);
        assert_eq!(settings.has_keys, vec!["openai-compatible"]);

        let mut changed = saved.clone();
        changed.base_url = "http://127.0.0.1:9090/v1".into();
        save_config(db.pool(), &store, &changed).await.unwrap();
        assert!(
            store
                .get("openai-compatible", &origin)
                .await
                .unwrap()
                .is_none()
        );
        let settings = load_settings(db.pool(), &store).await.unwrap();
        assert!(settings.has_keys.is_empty());
        // 配置 JSON 中不得出现密钥。
        let raw = repo::config::get(db.pool(), "ai.provider.openai-compatible")
            .await
            .unwrap()
            .unwrap()
            .to_string();
        assert!(!raw.contains("sk-test"));
    }

    #[tokio::test]
    async fn cloud_requires_hybrid_and_consent_and_key() {
        let db = Database::open_in_memory().await.unwrap();
        let store = MemorySecretStore::new();
        let openai = config("openai", "https://api.openai.com/v1", "gpt-5.6-terra");
        save_config(db.pool(), &store, &openai).await.unwrap();
        let error = authorize(db.pool(), &store, "openai").await.unwrap_err();
        assert_eq!(error.code, "AI_NOT_CONFIGURED");

        repo::config::set(db.pool(), "ai.mode", &serde_json::json!("hybrid"), "ai")
            .await
            .unwrap();
        let error = authorize(db.pool(), &store, "openai").await.unwrap_err();
        assert_eq!(error.code, "AI_NOT_CONFIGURED");

        let mut consented = openai.clone();
        consented.cloud_consent = true;
        save_config(db.pool(), &store, &consented).await.unwrap();
        let error = authorize(db.pool(), &store, "openai").await.unwrap_err();
        assert_eq!(error.code, "AI_NOT_CONFIGURED");

        let url = Url::parse("https://api.openai.com/v1").unwrap();
        store
            .set("openai", &origin_of(&url), "sk-test")
            .await
            .unwrap();
        let authorized = authorize(db.pool(), &store, "openai").await.unwrap();
        assert_eq!(authorized.scope, UrlScope::Cloud);
        assert_eq!(authorized.model, "gpt-5.6-terra");
    }

    #[tokio::test]
    async fn local_provider_works_without_key_or_cloud_consent() {
        let db = Database::open_in_memory().await.unwrap();
        let store = MemorySecretStore::new();
        save_config(
            db.pool(),
            &store,
            &config("ollama", "http://127.0.0.1:11434/v1", "qwen-local"),
        )
        .await
        .unwrap();
        let authorized = authorize(db.pool(), &store, "ollama").await.unwrap();
        assert_eq!(authorized.scope, UrlScope::Local);
        assert!(authorized.api_key.is_none());
        assert_eq!(authorized.model, "qwen-local");
    }
}
