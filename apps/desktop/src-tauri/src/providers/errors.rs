//! AI Runtime 错误分类（12 类，与 021 契约一致）。

use serde::Serialize;

use crate::error::AppError;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum AiErrorCode {
    NotConfigured,
    ProviderUnreachable,
    AuthFailed,
    ModelNotFound,
    Timeout,
    OutputInvalid,
    OutputTruncated,
    OutputIncomplete,
    RateLimit,
    ProviderError,
    Aborted,
    StreamInterrupted,
}

impl AiErrorCode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::NotConfigured => "AI_NOT_CONFIGURED",
            Self::ProviderUnreachable => "AI_PROVIDER_UNREACHABLE",
            Self::AuthFailed => "AI_AUTH_FAILED",
            Self::ModelNotFound => "AI_MODEL_NOT_FOUND",
            Self::Timeout => "AI_TIMEOUT",
            Self::OutputInvalid => "AI_OUTPUT_INVALID",
            Self::OutputTruncated => "AI_OUTPUT_TRUNCATED",
            Self::OutputIncomplete => "AI_OUTPUT_INCOMPLETE",
            Self::RateLimit => "AI_RATE_LIMIT",
            Self::ProviderError => "AI_PROVIDER_ERROR",
            Self::Aborted => "AI_ABORTED",
            Self::StreamInterrupted => "AI_STREAM_INTERRUPTED",
        }
    }

    pub fn user_message(self) -> &'static str {
        match self {
            Self::NotConfigured => "尚未配置可用的模型。请先在设置中选择并授权模型来源。",
            Self::ProviderUnreachable => "无法连接模型服务。请检查网络或 Base URL。",
            Self::AuthFailed => "模型服务认证失败。请检查 API Key。",
            Self::ModelNotFound => "模型不存在。请检查模型名称。",
            Self::Timeout => "模型服务请求超时。",
            Self::OutputInvalid => "模型输出无效，未写入正式数据。请重试。",
            Self::OutputTruncated => "模型输出达到长度上限，未写入正式数据。",
            Self::OutputIncomplete => "模型输出未确认完整结束，未写入正式数据。",
            Self::RateLimit => "模型服务限流，请稍后再试。",
            Self::ProviderError => "模型服务返回错误。",
            Self::Aborted => "请求已中止。",
            Self::StreamInterrupted => "回答中断，未写入正式数据。",
        }
    }
}

#[derive(Debug, Clone)]
pub struct AiError {
    pub code: AiErrorCode,
    pub message: String,
    pub retryable: bool,
}

impl AiError {
    pub fn new(code: AiErrorCode) -> Self {
        Self {
            code,
            message: code.user_message().to_string(),
            retryable: matches!(
                code,
                AiErrorCode::ProviderUnreachable
                    | AiErrorCode::Timeout
                    | AiErrorCode::RateLimit
                    | AiErrorCode::ProviderError
            ),
        }
    }

    pub fn with_message(mut self, message: impl Into<String>) -> Self {
        self.message = message.into();
        self
    }

    pub fn into_app_error(self) -> AppError {
        AppError::new(self.code.as_str(), self.message)
            .with_details(serde_json::json!({ "retryable": self.retryable }))
    }

    /// 状态码映射。不读取或回显上游响应正文。
    pub fn from_status(status: u16) -> Self {
        let code = match status {
            401 | 403 => AiErrorCode::AuthFailed,
            404 => AiErrorCode::ModelNotFound,
            408 | 504 => AiErrorCode::Timeout,
            429 => AiErrorCode::RateLimit,
            500..=599 => AiErrorCode::ProviderError,
            _ => AiErrorCode::ProviderError,
        };
        Self::new(code)
    }
}

impl std::fmt::Display for AiError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "[{}] {}", self.code.as_str(), self.message)
    }
}

impl std::error::Error for AiError {}

pub type AiResult<T> = Result<T, AiError>;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn twelve_error_codes_have_stable_names() {
        let codes = [
            AiErrorCode::NotConfigured,
            AiErrorCode::ProviderUnreachable,
            AiErrorCode::AuthFailed,
            AiErrorCode::ModelNotFound,
            AiErrorCode::Timeout,
            AiErrorCode::OutputInvalid,
            AiErrorCode::OutputTruncated,
            AiErrorCode::OutputIncomplete,
            AiErrorCode::RateLimit,
            AiErrorCode::ProviderError,
            AiErrorCode::Aborted,
            AiErrorCode::StreamInterrupted,
        ];
        assert_eq!(codes.len(), 12);
        let names: std::collections::HashSet<&str> =
            codes.iter().map(|code| code.as_str()).collect();
        assert_eq!(names.len(), 12);
        assert_eq!(AiError::from_status(401).code, AiErrorCode::AuthFailed);
        assert_eq!(AiError::from_status(404).code, AiErrorCode::ModelNotFound);
        assert_eq!(AiError::from_status(429).code, AiErrorCode::RateLimit);
        assert_eq!(AiError::from_status(503).code, AiErrorCode::ProviderError);
    }

    #[test]
    fn app_error_contains_no_provider_body() {
        let error = AiError::new(AiErrorCode::AuthFailed)
            .with_message("认证失败，检查 API Key")
            .into_app_error();
        assert_eq!(error.code, "AI_AUTH_FAILED");
        assert!(!error.message.contains("sk-"));
        assert_eq!(error.details.unwrap()["retryable"], false);
    }
}
