//! AI 调用编排：授权 → 流式 → 输出完整性门 → JSON 校验/修复 → 用量日志。
//!
//! 正式写入只能使用本模块返回的已校验 JSON；截断/未知结束/修复失败均返回错误，
//! 不产生默认分或长期记忆。

use std::time::{Duration, Instant};

use serde::de::DeserializeOwned;
use serde_json::Value;
use sqlx::SqlitePool;
use tokio::sync::watch;

use crate::db::repo;
use crate::error::AppError;

use super::config::{AuthorizedProvider, authorize};
use super::errors::{AiError, AiErrorCode, AiResult};
use super::json_pipeline::{MAX_REPAIR_ROUNDS, parse_value, repair_messages};
use super::output::ensure_complete;
use super::secrets::SecretStore;
use super::transport::{
    ChatMessage, ChatRequest, ChatUsage, Completion, LlmTransport, StreamEvent, Transport,
};
use super::usage::UsageTotals;

#[derive(Debug, Clone)]
pub struct GenerateOptions {
    pub task_type: String,
    pub json_mode: bool,
    pub max_tokens: Option<u32>,
    pub temperature: Option<f64>,
    pub thinking: bool,
    pub model_tier: String,
    /// The database snapshot used for optional past examples and preferences.
    /// This signal is never inferred by scanning user-supplied prompt text.
    pub history_revision: Option<i64>,
}

impl Default for GenerateOptions {
    fn default() -> Self {
        Self {
            task_type: "general".into(),
            json_mode: true,
            max_tokens: Some(4096),
            temperature: Some(0.2),
            thinking: false,
            model_tier: "flash".into(),
            history_revision: None,
        }
    }
}

#[derive(Debug, Clone)]
pub struct GenerateMeta {
    pub provider_id: String,
    pub model: String,
    pub attempts: u8,
    pub prompt_tokens: Option<i64>,
    pub completion_tokens: Option<i64>,
    pub total_tokens: Option<i64>,
    pub usage_status: String,
    pub estimated_cost_cny: Option<f64>,
    pub cost_status: String,
    pub latency_ms: i64,
    pub finish_reason: Option<String>,
}

/// 带授权的 JSON 生成入口。
pub async fn generate_json<T, F>(
    pool: &SqlitePool,
    store: &dyn SecretStore,
    provider_id: &str,
    messages: &[ChatMessage],
    options: &GenerateOptions,
    cancel: Option<watch::Receiver<bool>>,
    validate: F,
) -> Result<(T, GenerateMeta), AppError>
where
    T: DeserializeOwned,
    F: Fn(&Value) -> Result<T, String>,
{
    let authorized = authorize(pool, store, provider_id).await?;
    let transport = Transport::new(
        authorized.preset,
        authorized.base_url.clone(),
        authorized.api_key.clone(),
        authorized.scope,
    );
    generate_json_with(
        &transport,
        &authorized,
        messages,
        options,
        cancel,
        Some(pool),
        validate,
    )
    .await
}

/// 可注入传输的 JSON 生成实现（离线评估与测试）。
pub async fn generate_json_with<T, F>(
    llm: &dyn LlmTransport,
    authorized: &AuthorizedProvider,
    messages: &[ChatMessage],
    options: &GenerateOptions,
    cancel: Option<watch::Receiver<bool>>,
    pool: Option<&SqlitePool>,
    validate: F,
) -> Result<(T, GenerateMeta), AppError>
where
    T: DeserializeOwned,
    F: Fn(&Value) -> Result<T, String>,
{
    let started = Instant::now();
    let mut totals = UsageTotals::default();
    let mut last_error: Option<AiError> = None;
    let mut last_raw_text = String::new();
    let base_messages = messages.to_vec();
    let history = options.history_revision.is_some() || options.task_type == "training-variant";
    let policy = async || -> Result<(), AppError> {
        if let Some(db) = pool {
            crate::services::adaptive::policy::check_revision(db, options.history_revision).await?;
        }
        if let Some(endpoint) = llm.endpoint() {
            if endpoint != &authorized.base_url {
                return Err(AppError::new("AI_PERMISSION_REQUIRED", "模型来源已变化。"));
            }
            let db =
                pool.ok_or_else(|| AppError::new("AI_PERMISSION_REQUIRED", "缺少授权资料库。"))?;
            crate::services::adaptive::policy::check(db, authorized, &options.task_type, history)
                .await?;
        }
        Ok(())
    };

    for attempt in 1..=(MAX_REPAIR_ROUNDS as usize + 1) {
        let request = ChatRequest {
            model: authorized.model.clone(),
            messages: if attempt == 1 {
                base_messages.clone()
            } else {
                repair_messages(
                    &base_messages,
                    &last_raw_text,
                    last_error
                        .as_ref()
                        .map(|error| error.message.as_str())
                        .unwrap_or("JSON 校验失败"),
                )
            },
            temperature: options.temperature,
            max_tokens: options.max_tokens,
            json_mode: options.json_mode,
            thinking: options.thinking,
        };
        let (_keep_tx, internal_rx) = watch::channel(false);
        let cancel_rx = cancel.clone().unwrap_or(internal_rx);
        if *cancel_rx.borrow() {
            return Err(AiError::new(AiErrorCode::Aborted).into_app_error());
        }
        policy().await?;
        let stream_result = llm.stream_chat(&request, cancel_rx).await;
        let mut receiver = match stream_result {
            Ok(receiver) => receiver,
            Err(error) => {
                log_attempt(
                    pool,
                    authorized,
                    options,
                    &ChatUsage::default(),
                    false,
                    error.code.as_str(),
                    attempt,
                    started.elapsed(),
                )
                .await;
                return Err(error.into_app_error());
            }
        };

        let mut text = String::new();
        let mut attempt_usage = ChatUsage::default();
        let mut finish_reason: Option<String> = None;
        let mut stream_error: Option<AiError> = None;
        while let Some(event) = receiver.recv().await {
            match event {
                Ok(StreamEvent::Delta(delta)) => {
                    const MAX_OUTPUT_BYTES: usize = 4 * 1024 * 1024;
                    if text.len().saturating_add(delta.len()) > MAX_OUTPUT_BYTES {
                        stream_error = Some(AiError::new(AiErrorCode::OutputInvalid));
                        break;
                    }
                    text.push_str(&delta);
                }
                Ok(StreamEvent::Usage(usage)) => attempt_usage.merge(&usage),
                Ok(StreamEvent::Finished(reason)) => finish_reason = reason,
                Err(error) => {
                    stream_error = Some(error);
                    break;
                }
            }
        }
        totals.add(&attempt_usage);
        if let Some(error) = stream_error {
            log_attempt(
                pool,
                authorized,
                options,
                &attempt_usage,
                false,
                error.code.as_str(),
                attempt,
                started.elapsed(),
            )
            .await;
            return Err(error.into_app_error());
        }
        if let Err(error) = ensure_complete(finish_reason.as_deref()) {
            log_attempt(
                pool,
                authorized,
                options,
                &attempt_usage,
                false,
                error.code.as_str(),
                attempt,
                started.elapsed(),
            )
            .await;
            return Err(error.into_app_error());
        }

        policy().await?;
        if cancel.as_ref().is_some_and(|rx| *rx.borrow()) {
            return Err(AiError::new(AiErrorCode::Aborted).into_app_error());
        }
        let parsed = parse_value(&text).and_then(|value| {
            validate(&value)
                .map_err(|message| AiError::new(AiErrorCode::OutputInvalid).with_message(message))
        });
        match parsed {
            Ok(value) => {
                log_attempt(
                    pool,
                    authorized,
                    options,
                    &attempt_usage,
                    true,
                    "",
                    attempt,
                    started.elapsed(),
                )
                .await;
                let (cost, cost_status) = totals.cost();
                return Ok((
                    value,
                    GenerateMeta {
                        provider_id: authorized.config.provider_id.clone(),
                        model: authorized.model.clone(),
                        attempts: attempt as u8,
                        prompt_tokens: totals.prompt_tokens,
                        completion_tokens: totals.completion_tokens,
                        total_tokens: totals.total_tokens,
                        usage_status: totals.status.as_str().to_string(),
                        estimated_cost_cny: cost,
                        cost_status: cost_status.as_str().to_string(),
                        latency_ms: started.elapsed().as_millis() as i64,
                        finish_reason: finish_reason.clone(),
                    },
                ));
            }
            Err(error) => {
                log_attempt(
                    pool,
                    authorized,
                    options,
                    &attempt_usage,
                    false,
                    error.code.as_str(),
                    attempt,
                    started.elapsed(),
                )
                .await;
                last_error = Some(error);
                last_raw_text = text.chars().take(6000).collect();
            }
        }
    }

    Err(last_error
        .unwrap_or_else(|| AiError::new(AiErrorCode::OutputInvalid))
        .into_app_error())
}

#[allow(clippy::too_many_arguments)]
async fn log_attempt(
    pool: Option<&SqlitePool>,
    authorized: &AuthorizedProvider,
    options: &GenerateOptions,
    usage: &ChatUsage,
    success: bool,
    error_code: &str,
    attempt: usize,
    elapsed: Duration,
) {
    if options.task_type == crate::services::adaptive::temporary::TASK {
        return;
    }
    let Some(pool) = pool else {
        return;
    };
    let totals = {
        let mut totals = UsageTotals::default();
        totals.add(usage);
        totals
    };
    let (cost, cost_status) = totals.cost();
    let entry = repo::ai_log::AiCallLogEntry {
        task_type: options.task_type.clone(),
        provider_id: authorized.config.provider_id.clone(),
        model: authorized.model.clone(),
        model_tier: options.model_tier.clone(),
        prompt_tokens: totals.prompt_tokens,
        completion_tokens: totals.completion_tokens,
        total_tokens: totals.total_tokens,
        estimated_cost_cny: cost,
        usage_status: totals.status.as_str().to_string(),
        cost_status: cost_status.as_str().to_string(),
        request_count: Some(attempt as i64),
        latency_ms: elapsed.as_millis() as i64,
        success,
        error_code: error_code.to_string(),
        route_reason: if attempt == 1 {
            "primary".into()
        } else {
            format!("repair-{}", attempt - 1)
        },
    };
    let _ = repo::ai_log::insert(pool, &entry).await;
}

/// 非流式完成（供连接测试或简单文本任务）。
pub async fn complete_text(llm: &dyn LlmTransport, request: &ChatRequest) -> AiResult<Completion> {
    llm.complete_chat(request).await
}

/// 生成文本（不解析 JSON）；仍经过输出完整性门。
pub async fn generate_text_with(
    llm: &dyn LlmTransport,
    authorized: &AuthorizedProvider,
    messages: &[ChatMessage],
    options: &GenerateOptions,
    pool: Option<&SqlitePool>,
) -> Result<(String, GenerateMeta), AppError> {
    let started = Instant::now();
    let request = ChatRequest {
        model: authorized.model.clone(),
        messages: messages.to_vec(),
        temperature: options.temperature,
        max_tokens: options.max_tokens,
        json_mode: false,
        thinking: options.thinking,
    };
    let check = async || -> Result<(), AppError> {
        if let Some(endpoint) = llm.endpoint() {
            if endpoint != &authorized.base_url {
                return Err(AppError::new("AI_PERMISSION_REQUIRED", "模型来源已变化。"));
            }
            let db =
                pool.ok_or_else(|| AppError::new("AI_PERMISSION_REQUIRED", "缺少授权资料库。"))?;
            crate::services::adaptive::policy::check_revision(db, options.history_revision).await?;
            crate::services::adaptive::policy::check(
                db,
                authorized,
                &options.task_type,
                options.history_revision.is_some(),
            )
            .await?;
        }
        Ok(())
    };
    check().await?;
    let (keep_tx, rx) = watch::channel(false);
    drop(keep_tx);
    let mut receiver = llm
        .stream_chat(&request, rx)
        .await
        .map_err(AiError::into_app_error)?;
    let mut text = String::new();
    let mut usage = ChatUsage::default();
    let mut finish = None;
    while let Some(event) = receiver.recv().await {
        match event.map_err(|error| error.into_app_error())? {
            StreamEvent::Delta(delta) => text.push_str(&delta),
            StreamEvent::Usage(value) => usage.merge(&value),
            StreamEvent::Finished(reason) => finish = reason,
        }
    }
    check().await?;
    ensure_complete(finish.as_deref()).map_err(AiError::into_app_error)?;
    let mut totals = UsageTotals::default();
    totals.add(&usage);
    let (cost, cost_status) = totals.cost();
    log_attempt(
        pool,
        authorized,
        options,
        &usage,
        true,
        "",
        1,
        started.elapsed(),
    )
    .await;
    Ok((
        text,
        GenerateMeta {
            provider_id: authorized.config.provider_id.clone(),
            model: authorized.model.clone(),
            attempts: 1,
            prompt_tokens: totals.prompt_tokens,
            completion_tokens: totals.completion_tokens,
            total_tokens: totals.total_tokens,
            usage_status: totals.status.as_str().to_string(),
            estimated_cost_cny: cost,
            cost_status: cost_status.as_str().to_string(),
            latency_ms: started.elapsed().as_millis() as i64,
            finish_reason: finish,
        },
    ))
}

/// 连接测试只发送固定短文本；不写业务数据。
pub async fn connection_test(
    pool: &SqlitePool,
    store: &dyn SecretStore,
    provider_id: &str,
    cancel: Option<watch::Receiver<bool>>,
) -> Result<String, AppError> {
    let authorized = authorize(pool, store, provider_id).await?;
    let transport = Transport::new(
        authorized.preset,
        authorized.base_url.clone(),
        authorized.api_key.clone(),
        authorized.scope,
    )
    .with_timeout(Duration::from_secs(20));
    let started = Instant::now();
    let request = ChatRequest {
        model: authorized.model.clone(),
        messages: vec![ChatMessage {
            role: "user".into(),
            content: "ping. Reply with only pong.".into(),
        }],
        temperature: None,
        max_tokens: Some(64),
        json_mode: false,
        thinking: false,
    };
    let options = GenerateOptions {
        task_type: "connection-test".into(),
        ..Default::default()
    };
    let (_keep_tx, rx) = watch::channel(false);
    let mut cancel = cancel.unwrap_or(rx);
    crate::services::adaptive::policy::check(pool, &authorized, &options.task_type, false).await?;
    let result = tokio::select! {
        biased;
        ()=super::transport::wait_for_cancellation(&mut cancel)=>Err(AiError::new(AiErrorCode::Aborted)),
        result=transport.complete(&request)=>result,
    };
    let checked = result.and_then(|reply| {
        ensure_complete(reply.finish_reason.as_deref())?;
        if reply.text.trim().is_empty() {
            return Err(AiError::new(AiErrorCode::OutputInvalid));
        }
        Ok(reply.usage)
    });
    let code = checked.as_ref().err().map_or("", |err| err.code.as_str());
    log_attempt(
        Some(pool),
        &authorized,
        &options,
        &checked.clone().unwrap_or_default(),
        checked.is_ok(),
        code,
        1,
        started.elapsed(),
    )
    .await;
    checked.map_err(AiError::into_app_error)?;
    crate::services::adaptive::policy::check(pool, &authorized, &options.task_type, false).await?;
    // An endpoint can return arbitrary content. Never reflect it into Settings.
    Ok("ok".into())
}

/// 模型列表不可用时不清空已保存配置。
pub async fn list_models(
    pool: &SqlitePool,
    store: &dyn SecretStore,
    provider_id: &str,
) -> Result<Vec<String>, AppError> {
    let authorized = authorize(pool, store, provider_id).await?;
    Ok(vec![authorized.model.clone()])
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Database;
    use crate::providers::catalog;
    use crate::providers::config::ProviderConfig;
    use std::collections::VecDeque;
    use std::sync::Mutex;
    use tokio::sync::mpsc;

    type ScriptedResponse = (String, Option<String>, Option<AiError>);

    struct Scripted {
        responses: Mutex<VecDeque<ScriptedResponse>>,
    }

    impl Scripted {
        fn new(responses: Vec<(String, Option<String>, Option<AiError>)>) -> Self {
            Self {
                responses: Mutex::new(responses.into()),
            }
        }
    }

    #[async_trait::async_trait]
    impl LlmTransport for Scripted {
        async fn stream_chat(
            &self,
            _request: &ChatRequest,
            _cancel: watch::Receiver<bool>,
        ) -> AiResult<mpsc::Receiver<AiResult<StreamEvent>>> {
            let (tx, rx) = mpsc::channel(8);
            let response = self
                .responses
                .lock()
                .unwrap()
                .pop_front()
                .unwrap_or_else(|| ("{}".into(), Some("stop".into()), None));
            tokio::spawn(async move {
                if let Some(error) = response.2 {
                    let _ = tx.send(Err(error)).await;
                    return;
                }
                let _ = tx
                    .send(Ok(StreamEvent::Usage(ChatUsage {
                        prompt_tokens: Some(10),
                        completion_tokens: Some(5),
                        total_tokens: Some(15),
                    })))
                    .await;
                let _ = tx.send(Ok(StreamEvent::Delta(response.0))).await;
                let _ = tx.send(Ok(StreamEvent::Finished(response.1))).await;
            });
            Ok(rx)
        }

        async fn complete_chat(&self, _request: &ChatRequest) -> AiResult<Completion> {
            Err(AiError::new(AiErrorCode::ProviderError))
        }
    }

    async fn authorized() -> AuthorizedProvider {
        AuthorizedProvider {
            preset: catalog::find("openai").unwrap(),
            config: ProviderConfig {
                provider_id: "openai".into(),
                base_url: "https://api.openai.com/v1".into(),
                model: "gpt-5.6-terra".into(),
                network_scope: None,
                enabled: true,
                cloud_consent: true,
            },
            base_url: reqwest::Url::parse("https://api.openai.com/v1").unwrap(),
            scope: crate::providers::security::UrlScope::Cloud,
            model: "gpt-5.6-terra".into(),
            api_key: Some("sk-test".into()),
        }
    }

    fn options() -> GenerateOptions {
        GenerateOptions {
            task_type: "analysis".into(),
            ..GenerateOptions::default()
        }
    }

    #[derive(Debug, serde::Deserialize)]
    struct Shape {
        score: u8,
    }

    fn validate(value: &Value) -> Result<Shape, String> {
        serde_json::from_value(value.clone()).map_err(|_| "缺少 score".to_string())
    }

    #[tokio::test]
    async fn valid_json_writes_once_and_logs_usage() {
        let db = Database::open_in_memory().await.unwrap();
        let llm = Scripted::new(vec![("{\"score\":80}".into(), Some("stop".into()), None)]);
        let (value, meta) = generate_json_with(
            &llm,
            &authorized().await,
            &[ChatMessage {
                role: "user".into(),
                content: "评分".into(),
            }],
            &options(),
            None,
            Some(db.pool()),
            validate,
        )
        .await
        .unwrap();
        assert_eq!(value.score, 80);
        assert_eq!(meta.attempts, 1);
        assert_eq!(meta.total_tokens, Some(15));
        assert_eq!(meta.cost_status, "unknown");
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM ai_call_log")
            .fetch_one(db.pool())
            .await
            .unwrap();
        assert_eq!(count, 1);
    }

    #[tokio::test]
    async fn invalid_json_is_repaired_and_usage_includes_both_rounds() {
        let db = Database::open_in_memory().await.unwrap();
        let llm = Scripted::new(vec![
            ("{\"bad\":1}".into(), Some("stop".into()), None),
            ("{\"score\":70}".into(), Some("stop".into()), None),
        ]);
        let (value, meta) = generate_json_with(
            &llm,
            &authorized().await,
            &[ChatMessage {
                role: "user".into(),
                content: "评分".into(),
            }],
            &options(),
            None,
            Some(db.pool()),
            validate,
        )
        .await
        .unwrap();
        assert_eq!(value.score, 70);
        assert_eq!(meta.attempts, 2);
        assert_eq!(meta.total_tokens, Some(30));
        let logs: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM ai_call_log")
            .fetch_one(db.pool())
            .await
            .unwrap();
        assert_eq!(logs, 2);
    }

    #[tokio::test]
    async fn truncated_output_is_rejected_without_write() {
        let db = Database::open_in_memory().await.unwrap();
        let llm = Scripted::new(vec![("{\"score\":80}".into(), Some("length".into()), None)]);
        let error = generate_json_with(
            &llm,
            &authorized().await,
            &[ChatMessage {
                role: "user".into(),
                content: "评分".into(),
            }],
            &options(),
            None,
            Some(db.pool()),
            validate,
        )
        .await
        .unwrap_err();
        assert_eq!(error.code, "AI_OUTPUT_TRUNCATED");
        let logs: (i64, String) =
            sqlx::query_as("SELECT COUNT(*), COALESCE(MAX(error_code), '') FROM ai_call_log")
                .fetch_one(db.pool())
                .await
                .unwrap();
        assert_eq!(logs.0, 1);
        assert_eq!(logs.1, "AI_OUTPUT_TRUNCATED");
    }

    #[tokio::test]
    async fn missing_finish_reason_is_incomplete() {
        let db = Database::open_in_memory().await.unwrap();
        let llm = Scripted::new(vec![("{\"score\":80}".into(), None, None)]);
        let error = generate_json_with(
            &llm,
            &authorized().await,
            &[ChatMessage {
                role: "user".into(),
                content: "评分".into(),
            }],
            &options(),
            None,
            Some(db.pool()),
            validate,
        )
        .await
        .unwrap_err();
        assert_eq!(error.code, "AI_OUTPUT_INCOMPLETE");
    }

    #[tokio::test]
    async fn cancellation_between_validation_and_repair_prevents_another_attempt() {
        let llm = Scripted::new(vec![("{\"bad\":1}".into(), Some("stop".into()), None)]);
        let (stop, cancel) = watch::channel(false);
        let error = generate_json_with(
            &llm,
            &authorized().await,
            &[],
            &options(),
            Some(cancel),
            None,
            |_| {
                stop.send(true).unwrap();
                Err::<Shape, _>("缺少 score".into())
            },
        )
        .await
        .unwrap_err();
        assert_eq!(error.code, "AI_ABORTED");
    }

    #[tokio::test]
    async fn repair_exhaustion_returns_output_invalid() {
        let db = Database::open_in_memory().await.unwrap();
        let llm = Scripted::new(vec![
            ("not-json".into(), Some("stop".into()), None),
            ("still-not-json".into(), Some("stop".into()), None),
            ("{\"other\":1}".into(), Some("stop".into()), None),
        ]);
        let error = generate_json_with(
            &llm,
            &authorized().await,
            &[ChatMessage {
                role: "user".into(),
                content: "评分".into(),
            }],
            &options(),
            None,
            Some(db.pool()),
            validate,
        )
        .await
        .unwrap_err();
        assert_eq!(error.code, "AI_OUTPUT_INVALID");
        let logs: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM ai_call_log")
            .fetch_one(db.pool())
            .await
            .unwrap();
        assert_eq!(logs, 3);
    }
}
