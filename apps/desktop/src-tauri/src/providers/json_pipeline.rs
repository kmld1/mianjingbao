//! JSON 提取与修复管线。
//!
//! - 容忍 Markdown code fence 与前后说明文字。
//! - 严格 serde 校验；修复轮最多 2 次（由调用方循环控制）。
//! - 修复失败不得填默认分。

use serde::de::DeserializeOwned;
use serde_json::Value;

use super::errors::{AiError, AiErrorCode, AiResult};
use super::transport::ChatMessage;

pub const MAX_REPAIR_ROUNDS: u8 = 2;

/// 从模型文本中提取 JSON 主体。
pub fn extract_json(text: &str) -> AiResult<String> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Err(
            AiError::new(AiErrorCode::OutputInvalid).with_message("模型输出为空，未写入正式数据。")
        );
    }
    if let Some(fenced) = strip_code_fence(trimmed) {
        return Ok(fenced.to_string());
    }
    if starts_like_json(trimmed) {
        return Ok(trimmed.to_string());
    }
    if let Some(slice) = first_json_slice(trimmed) {
        return Ok(slice.to_string());
    }
    Err(AiError::new(AiErrorCode::OutputInvalid).with_message("模型输出中没有可识别的 JSON。"))
}

fn strip_code_fence(text: &str) -> Option<&str> {
    let start = text.find("```")?;
    let after = &text[start + 3..];
    let content_start = after.find('\n').map(|index| index + 1)?;
    let content = &after[content_start..];
    let end = content.find("```")?;
    Some(content[..end].trim())
}

fn starts_like_json(text: &str) -> bool {
    text.starts_with('{') || text.starts_with('[')
}

fn first_json_slice(text: &str) -> Option<&str> {
    let start = text.find(['{', '['])?;
    let opening = text.as_bytes()[start];
    let closing = if opening == b'{' { b'}' } else { b']' };
    let end = text.rfind(closing as char)?;
    if end <= start {
        return None;
    }
    Some(&text[start..=end])
}

pub fn parse_value(text: &str) -> AiResult<Value> {
    let extracted = extract_json(text)?;
    serde_json::from_str(&extracted).map_err(|_| {
        AiError::new(AiErrorCode::OutputInvalid)
            .with_message("模型输出不是有效 JSON，未写入正式数据。")
    })
}

pub fn parse_into<T: DeserializeOwned>(text: &str) -> AiResult<T> {
    let value = parse_value(text)?;
    serde_json::from_value(value).map_err(|_| {
        AiError::new(AiErrorCode::OutputInvalid)
            .with_message("模型输出不符合要求的字段结构，未写入正式数据。")
    })
}

/// 构造修复轮消息。修复请求必须携带原始输出与校验错误，但不包含密钥。
pub fn repair_messages(
    original: &[ChatMessage],
    invalid_output: &str,
    validation_error: &str,
) -> Vec<ChatMessage> {
    let mut messages = original.to_vec();
    messages.push(ChatMessage {
        role: "assistant".into(),
        content: invalid_output.chars().take(6000).collect(),
    });
    messages.push(ChatMessage {
        role: "user".into(),
        content: format!(
            "上面的输出无法通过严格 JSON 校验。错误：{validation_error}。\
             请只输出修复后的完整 JSON，不要添加解释或 Markdown 代码块。"
        ),
    });
    messages
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_plain_fenced_and_preamble_json() {
        assert_eq!(extract_json("{\"a\":1}").unwrap(), "{\"a\":1}");
        assert_eq!(
            extract_json("```json\n{\"a\": 2}\n```").unwrap(),
            "{\"a\": 2}"
        );
        assert_eq!(
            extract_json("说明文字\n```\n{\"a\": 3}\n```\n更多").unwrap(),
            "{\"a\": 3}"
        );
        assert_eq!(
            extract_json("以下是结果：{\"a\": 4} 请查收").unwrap(),
            "{\"a\": 4}"
        );
        assert_eq!(extract_json("[1,2,3]").unwrap(), "[1,2,3]");
    }

    #[test]
    fn rejects_empty_and_invalid_output() {
        assert_eq!(
            extract_json("   ").unwrap_err().code,
            AiErrorCode::OutputInvalid
        );
        assert_eq!(
            extract_json("没有 JSON").unwrap_err().code,
            AiErrorCode::OutputInvalid
        );
        assert_eq!(
            parse_value("{\"a\":").unwrap_err().code,
            AiErrorCode::OutputInvalid
        );
        assert_eq!(
            parse_value("{\"a\":1").unwrap_err().code,
            AiErrorCode::OutputInvalid
        );
    }

    #[test]
    fn parse_into_requires_exact_shape() {
        #[derive(Debug, serde::Deserialize)]
        struct Answer {
            score: u8,
        }
        assert_eq!(parse_into::<Answer>("{\"score\":80}").unwrap().score, 80);
        assert_eq!(
            parse_into::<Answer>("{\"other\":80}").unwrap_err().code,
            AiErrorCode::OutputInvalid
        );
    }

    #[test]
    fn repair_messages_carry_original_and_error_without_secrets() {
        let original = vec![ChatMessage {
            role: "system".into(),
            content: "你是评分器".into(),
        }];
        let messages = repair_messages(&original, "{\"bad\":", "缺少 score");
        assert_eq!(messages.len(), 3);
        assert_eq!(messages[1].role, "assistant");
        assert!(messages[2].content.contains("缺少 score"));
        assert!(
            !messages
                .iter()
                .any(|message| message.content.contains("sk-"))
        );
    }
}
