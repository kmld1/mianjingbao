//! 统一错误类型。
//!
//! 规则：
//! - `code` 与 `packages/contracts` 的 `AppErrorCode` 一一对应；
//! - `message` 面向用户，可操作，不含密钥、绝对路径或 provider 原始正文；
//! - 序列化后由前端 `IpcError` 承载。

use serde::Serialize;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AppError {
    pub code: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub request_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub details: Option<serde_json::Value>,
}

impl AppError {
    pub fn new(code: &str, message: impl Into<String>) -> Self {
        Self {
            code: code.to_string(),
            message: message.into(),
            request_id: None,
            details: None,
        }
    }

    pub fn platform(message: impl Into<String>) -> Self {
        Self::new("PLATFORM_ERROR", message)
    }

    pub fn validation(message: impl Into<String>) -> Self {
        Self::new("VALIDATION_ERROR", message)
    }

    /// 高版本数据保护：拒绝写入并提示升级，不覆盖更高版本内容。
    pub fn conflict(message: impl Into<String>) -> Self {
        Self::new("CONFLICT", message)
    }

    pub fn internal(message: impl Into<String>) -> Self {
        Self::new("INTERNAL_ERROR", message)
    }

    pub fn database(message: impl Into<String>) -> Self {
        Self::new("DATABASE_ERROR", message)
    }

    /// 结构化细节只允许非敏感字段（字段名、原因码、限制值）。
    pub fn with_details(mut self, details: serde_json::Value) -> Self {
        self.details = Some(details);
        self
    }
}

impl std::fmt::Display for AppError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "[{}] {}", self.code, self.message)
    }
}

impl std::error::Error for AppError {}

impl From<std::io::Error> for AppError {
    fn from(err: std::io::Error) -> Self {
        // 文件系统错误不向用户暴露绝对路径。
        Self::platform(format!("本地文件操作失败：{}", err.kind()))
    }
}

impl From<serde_json::Error> for AppError {
    fn from(_err: serde_json::Error) -> Self {
        // 不向用户暴露 serde 内部细节（可能包含输入片段）。
        Self::internal("数据格式错误，已保留原文件。")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serializes_camel_case_and_skips_empty() {
        let err = AppError::validation("参数无效");
        let json = serde_json::to_string(&err).unwrap();
        assert!(json.contains("\"code\":\"VALIDATION_ERROR\""));
        assert!(json.contains("\"message\":\"参数无效\""));
        assert!(!json.contains("requestId"));
        assert!(!json.contains("details"));
    }

    #[test]
    fn io_error_does_not_leak_path() {
        let io = std::io::Error::new(std::io::ErrorKind::NotFound, "C:\\secret\\path");
        let err = AppError::from(io);
        assert!(!err.message.contains("secret"));
    }
}
