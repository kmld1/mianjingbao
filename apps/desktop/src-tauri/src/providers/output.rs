//! 输出完整性门：所有正式写入前必须检查 `finishReason`。

use super::errors::{AiError, AiErrorCode, AiResult};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OutputCompleteness {
    Complete,
    Truncated,
    Unknown,
}

pub fn classify_finish_reason(reason: Option<&str>) -> OutputCompleteness {
    match reason
        .map(str::trim)
        .map(str::to_ascii_lowercase)
        .as_deref()
    {
        Some("stop") | Some("end_turn") | Some("stop_sequence") => OutputCompleteness::Complete,
        Some("length") | Some("max_tokens") => OutputCompleteness::Truncated,
        _ => OutputCompleteness::Unknown,
    }
}

/// 写入前置门禁。截断/未知结束一律拒绝写入正式成绩或长期记忆。
pub fn ensure_complete(reason: Option<&str>) -> AiResult<()> {
    match classify_finish_reason(reason) {
        OutputCompleteness::Complete => Ok(()),
        OutputCompleteness::Truncated => Err(AiError::new(AiErrorCode::OutputTruncated)),
        OutputCompleteness::Unknown => Err(AiError::new(AiErrorCode::OutputIncomplete)),
    }
}

pub fn is_complete(reason: Option<&str>) -> bool {
    classify_finish_reason(reason) == OutputCompleteness::Complete
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognizes_complete_reasons() {
        for reason in ["stop", "end_turn", "stop_sequence", " STOP "] {
            assert_eq!(
                classify_finish_reason(Some(reason)),
                OutputCompleteness::Complete,
                "{reason}"
            );
            assert!(ensure_complete(Some(reason)).is_ok());
        }
    }

    #[test]
    fn rejects_truncated_and_unknown() {
        for reason in ["length", "max_tokens"] {
            assert_eq!(
                ensure_complete(Some(reason)).unwrap_err().code,
                AiErrorCode::OutputTruncated
            );
        }
        for reason in [None, Some("content_filter"), Some(""), Some("tool_calls")] {
            assert_eq!(
                ensure_complete(reason).unwrap_err().code,
                AiErrorCode::OutputIncomplete
            );
        }
    }
}
