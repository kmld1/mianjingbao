//! Provider 传输层：OpenAI-compatible Chat Completions 与 Anthropic Messages。
//!
//! - SSE 流式 + 非流式；取消、超时、错误分类。
//! - 错误消息不回显上游正文；日志不记录正文/密钥。
//! - 流结束必须有终止帧；缺失终止帧 → `AI_STREAM_INTERRUPTED`。

use std::time::Duration;

use futures_util::StreamExt;
use reqwest::Url;
use reqwest::header::{ACCEPT, CONTENT_TYPE, HeaderMap, HeaderValue};
use serde_json::{Value, json};
use tokio::sync::{mpsc, watch};

use super::catalog::{Protocol, ProviderPreset};
use super::errors::{AiError, AiErrorCode, AiResult};
use super::security::{UrlScope, build_client};

pub const CHAT_TIMEOUT: Duration = Duration::from_secs(90);
pub const MODEL_LIST_TIMEOUT: Duration = Duration::from_secs(20);

#[derive(Debug, Clone)]
pub struct ChatMessage {
    pub role: String,
    pub content: String,
}

#[derive(Debug, Clone)]
pub struct ChatRequest {
    pub model: String,
    pub messages: Vec<ChatMessage>,
    pub temperature: Option<f64>,
    pub max_tokens: Option<u32>,
    pub json_mode: bool,
    pub thinking: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ChatUsage {
    pub prompt_tokens: Option<i64>,
    pub completion_tokens: Option<i64>,
    pub total_tokens: Option<i64>,
}

impl ChatUsage {
    pub fn merge(&mut self, other: &ChatUsage) {
        if other.prompt_tokens.is_some() {
            self.prompt_tokens = other.prompt_tokens;
        }
        if other.completion_tokens.is_some() {
            self.completion_tokens = other.completion_tokens;
        }
        if other.total_tokens.is_some() {
            self.total_tokens = other.total_tokens;
        }
    }

    pub fn status(&self) -> crate::providers::usage::UsageStatus {
        match (self.prompt_tokens, self.completion_tokens) {
            (Some(_), Some(_)) => crate::providers::usage::UsageStatus::Complete,
            (None, None) => crate::providers::usage::UsageStatus::Unavailable,
            _ => crate::providers::usage::UsageStatus::Partial,
        }
    }
}

#[derive(Debug, Clone)]
pub enum StreamEvent {
    Delta(String),
    Usage(ChatUsage),
    Finished(Option<String>),
}

#[derive(Debug, Clone)]
pub struct Completion {
    pub text: String,
    pub finish_reason: Option<String>,
    pub usage: ChatUsage,
}

/// 传输抽象，供运行时与离线测试复用。
#[async_trait::async_trait]
pub trait LlmTransport: Send + Sync {
    /// Offline transports have no network endpoint.
    fn endpoint(&self) -> Option<&Url> {
        None
    }
    async fn stream_chat(
        &self,
        request: &ChatRequest,
        cancel: watch::Receiver<bool>,
    ) -> AiResult<mpsc::Receiver<AiResult<StreamEvent>>>;

    async fn complete_chat(&self, request: &ChatRequest) -> AiResult<Completion>;
}

#[async_trait::async_trait]
impl LlmTransport for Transport {
    fn endpoint(&self) -> Option<&Url> {
        Some(&self.base_url)
    }
    async fn stream_chat(
        &self,
        request: &ChatRequest,
        cancel: watch::Receiver<bool>,
    ) -> AiResult<mpsc::Receiver<AiResult<StreamEvent>>> {
        self.stream(request, cancel).await
    }

    async fn complete_chat(&self, request: &ChatRequest) -> AiResult<Completion> {
        self.complete(request).await
    }
}

pub struct Transport {
    preset: &'static ProviderPreset,
    base_url: Url,
    api_key: Option<String>,
    scope: UrlScope,
    timeout: Duration,
}

impl Transport {
    pub fn new(
        preset: &'static ProviderPreset,
        base_url: Url,
        api_key: Option<String>,
        scope: UrlScope,
    ) -> Self {
        Self {
            preset,
            base_url,
            api_key,
            scope,
            timeout: CHAT_TIMEOUT,
        }
    }

    pub fn with_timeout(mut self, timeout: Duration) -> Self {
        self.timeout = timeout;
        self
    }

    fn headers(&self) -> AiResult<HeaderMap> {
        let mut headers = HeaderMap::new();
        headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
        headers.insert(
            ACCEPT,
            HeaderValue::from_static("text/event-stream, application/json"),
        );
        if let Some(key) = &self.api_key {
            let value = match self.preset.protocol {
                Protocol::OpenAiCompatible => format!("Bearer {key}"),
                Protocol::AnthropicMessages => key.clone(),
            };
            let header_name = match self.preset.protocol {
                Protocol::OpenAiCompatible => "authorization",
                Protocol::AnthropicMessages => "x-api-key",
            };
            headers.insert(
                reqwest::header::HeaderName::from_static(header_name),
                HeaderValue::from_str(&value).map_err(|_| {
                    AiError::new(AiErrorCode::NotConfigured).with_message("API Key 格式无效。")
                })?,
            );
        }
        if self.preset.protocol == Protocol::AnthropicMessages {
            headers.insert(
                reqwest::header::HeaderName::from_static("anthropic-version"),
                HeaderValue::from_static("2023-06-01"),
            );
        }
        Ok(headers)
    }

    fn endpoint(&self) -> String {
        let base = self.base_url.as_str().trim_end_matches('/');
        match self.preset.protocol {
            Protocol::OpenAiCompatible => format!("{base}/chat/completions"),
            Protocol::AnthropicMessages => {
                if base.ends_with("/v1") {
                    format!("{base}/messages")
                } else {
                    format!("{base}/v1/messages")
                }
            }
        }
    }

    fn body(&self, request: &ChatRequest, stream: bool) -> Value {
        match self.preset.protocol {
            Protocol::OpenAiCompatible => {
                let mut body = json!({
                    "model": request.model,
                    "messages": request.messages.iter().map(|message| json!({
                        "role": message.role,
                        "content": message.content,
                    })).collect::<Vec<_>>(),
                    "stream": stream,
                });
                if self.preset.capabilities.usage && stream {
                    body["stream_options"] = json!({ "include_usage": true });
                }
                if self.preset.capabilities.temperature
                    && let Some(temperature) = request.temperature
                {
                    body["temperature"] = json!(temperature);
                }
                if let Some(max_tokens) = request.max_tokens {
                    if self.preset.capabilities.max_completion_tokens {
                        body["max_completion_tokens"] = json!(max_tokens);
                    } else {
                        body["max_tokens"] = json!(max_tokens);
                    }
                }
                if self.preset.capabilities.json_mode && request.json_mode {
                    body["response_format"] = json!({ "type": "json_object" });
                }
                if self.preset.capabilities.thinking && request.thinking {
                    body["thinking"] = json!({ "type": "enabled" });
                }
                body
            }
            Protocol::AnthropicMessages => {
                let system: String = request
                    .messages
                    .iter()
                    .filter(|message| message.role == "system")
                    .map(|message| message.content.as_str())
                    .collect::<Vec<_>>()
                    .join("\n\n");
                let messages: Vec<Value> = request
                    .messages
                    .iter()
                    .filter(|message| message.role != "system")
                    .map(|message| {
                        json!({
                            "role": message.role,
                            "content": message.content,
                        })
                    })
                    .collect();
                let mut body = json!({
                    "model": request.model,
                    "messages": messages,
                    "max_tokens": request.max_tokens.unwrap_or(8192),
                    "stream": stream,
                });
                if !system.is_empty() {
                    body["system"] = json!(system);
                }
                if self.preset.capabilities.temperature
                    && let Some(temperature) = request.temperature
                {
                    body["temperature"] = json!(temperature);
                }
                body
            }
        }
    }

    fn client(&self) -> impl std::future::Future<Output = AiResult<reqwest::Client>> + '_ {
        build_client(&self.base_url, self.scope, self.timeout)
    }

    pub async fn stream(
        &self,
        request: &ChatRequest,
        mut cancel: watch::Receiver<bool>,
    ) -> AiResult<mpsc::Receiver<AiResult<StreamEvent>>> {
        if !self.preset.capabilities.stream {
            return Err(AiError::new(AiErrorCode::NotConfigured)
                .with_message("该 Provider 不支持流式输出。"));
        }
        let send = async {
            self.client()
                .await?
                .post(self.endpoint())
                .headers(self.headers()?)
                .json(&self.body(request, true))
                .send()
                .await
                .map_err(map_request_error)
        };
        let response = tokio::select! {
            biased;
            () = wait_for_cancellation(&mut cancel) => return Err(AiError::new(AiErrorCode::Aborted)),
            result = send => result?,
        };
        if !response.status().is_success() {
            return Err(AiError::from_status(response.status().as_u16()));
        }
        let protocol = self.preset.protocol;
        let (tx, rx) = mpsc::channel(64);
        tokio::spawn(async move {
            let mut stream = response.bytes_stream();
            let mut buffer = Vec::new();
            let mut saw_delta = false;
            let mut saw_terminal = false;
            let mut finish_reason: Option<String> = None;
            let mut usage = ChatUsage::default();
            loop {
                tokio::select! {
                    biased;
                    _ = tx.closed() => return,
                    () = wait_for_cancellation(&mut cancel) => {
                        let _ = tx.send(Err(AiError::new(AiErrorCode::Aborted))).await;
                        return;
                    }
                    chunk = stream.next() => {
                        match chunk {
                            Some(Ok(bytes)) => {
                                const MAX_PENDING_SSE_BYTES: usize = 1024 * 1024;
                                if buffer.len().saturating_add(bytes.len()) > MAX_PENDING_SSE_BYTES {
                                    let _ = tx.send(Err(AiError::new(AiErrorCode::StreamInterrupted))).await;
                                    return;
                                }
                                buffer.extend_from_slice(&bytes);
                                while let Some(event) = next_sse_event(&mut buffer) {
                                    let Ok(event) = event else {
                                        let _ = tx.send(Err(AiError::new(AiErrorCode::StreamInterrupted))).await;
                                        return;
                                    };
                                    match protocol {
                                        Protocol::OpenAiCompatible => {
                                            match process_openai_event(
                                                &event,
                                                &tx,
                                                &mut saw_delta,
                                                &mut saw_terminal,
                                                &mut finish_reason,
                                                &mut usage,
                                            ).await {
                                                Ok(true) => return,
                                                Ok(false) => {}
                                                Err(error) => {
                                                    let _ = tx.send(Err(error)).await;
                                                    return;
                                                }
                                            }
                                        }
                                        Protocol::AnthropicMessages => {
                                            match process_anthropic_event(
                                                &event,
                                                &tx,
                                                &mut saw_delta,
                                                &mut saw_terminal,
                                                &mut finish_reason,
                                                &mut usage,
                                            ).await {
                                                Ok(true) => return,
                                                Ok(false) => {}
                                                Err(error) => {
                                                    let _ = tx.send(Err(error)).await;
                                                    return;
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                            Some(Err(error)) => {
                                let code = if error.is_timeout() {
                                    AiErrorCode::Timeout
                                } else if saw_delta {
                                    AiErrorCode::StreamInterrupted
                                } else {
                                    AiErrorCode::ProviderUnreachable
                                };
                                let _ = tx.send(Err(AiError::new(code))).await;
                                return;
                            }
                            None => break,
                        }
                    }
                }
            }
            if !saw_terminal {
                let _ = tx
                    .send(Err(AiError::new(AiErrorCode::StreamInterrupted)))
                    .await;
            }
        });
        Ok(rx)
    }

    pub async fn complete(&self, request: &ChatRequest) -> AiResult<Completion> {
        let client = self.client().await?;
        let mut response = client
            .post(self.endpoint())
            .headers(self.headers()?)
            .json(&self.body(request, false))
            .send()
            .await
            .map_err(map_request_error)?;
        if !response.status().is_success() {
            return Err(AiError::from_status(response.status().as_u16()));
        }
        if response
            .content_length()
            .is_some_and(|length| length > MAX_JSON_RESPONSE_BYTES as u64)
        {
            return Err(AiError::new(AiErrorCode::OutputInvalid));
        }
        let mut body = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(map_request_error)? {
            append_json_chunk(&mut body, &chunk, MAX_JSON_RESPONSE_BYTES)?;
        }
        let value: Value = serde_json::from_slice(&body).map_err(|_| {
            AiError::new(AiErrorCode::ProviderError).with_message("模型服务返回了无法解析的响应。")
        })?;
        match self.preset.protocol {
            Protocol::OpenAiCompatible => parse_openai_completion(&value),
            Protocol::AnthropicMessages => parse_anthropic_completion(&value),
        }
    }
}

const MAX_JSON_RESPONSE_BYTES: usize = 8 * 1024 * 1024;

fn append_json_chunk(body: &mut Vec<u8>, chunk: &[u8], limit: usize) -> AiResult<()> {
    if chunk.len() > limit.saturating_sub(body.len()) {
        return Err(AiError::new(AiErrorCode::OutputInvalid));
    }
    body.extend_from_slice(chunk);
    Ok(())
}

fn map_request_error(error: reqwest::Error) -> AiError {
    if error.is_timeout() {
        AiError::new(AiErrorCode::Timeout)
    } else if error.is_connect() {
        AiError::new(AiErrorCode::ProviderUnreachable)
    } else {
        AiError::new(AiErrorCode::ProviderError)
    }
}

pub(super) async fn wait_for_cancellation(cancel: &mut watch::Receiver<bool>) {
    loop {
        if *cancel.borrow_and_update() {
            return;
        }
        if cancel.changed().await.is_err() {
            std::future::pending::<()>().await;
        }
    }
}

fn next_sse_event(buffer: &mut Vec<u8>) -> Option<Result<String, std::string::FromUtf8Error>> {
    let short = buffer.windows(2).position(|bytes| bytes == b"\n\n");
    let long = buffer.windows(4).position(|bytes| bytes == b"\r\n\r\n");
    let (position, delimiter) = short
        .map(|position| (position, 2))
        .into_iter()
        .chain(long.map(|position| (position, 4)))
        .min()?;
    let frame: Vec<_> = buffer.drain(..position + delimiter).collect();
    Some(String::from_utf8(frame[..position].to_vec()))
}

fn sse_parts(event: &str) -> (Option<String>, Option<String>) {
    let mut event_name = None;
    let mut data = Vec::new();
    for line in event.lines() {
        if let Some(value) = line.strip_prefix("event:") {
            event_name = Some(value.trim().to_string());
        } else if let Some(value) = line.strip_prefix("data:") {
            data.push(value.trim_start().to_string());
        }
    }
    (
        event_name,
        if data.is_empty() {
            None
        } else {
            Some(data.join("\n"))
        },
    )
}

async fn process_openai_event(
    event: &str,
    tx: &mpsc::Sender<AiResult<StreamEvent>>,
    saw_delta: &mut bool,
    saw_terminal: &mut bool,
    finish_reason: &mut Option<String>,
    usage: &mut ChatUsage,
) -> AiResult<bool> {
    let (_, data) = sse_parts(event);
    let Some(data) = data else {
        return Ok(false);
    };
    if data.trim() == "[DONE]" {
        *saw_terminal = true;
        let _ = tx
            .send(Ok(StreamEvent::Finished(finish_reason.take())))
            .await;
        return Ok(true);
    }
    let value: Value = serde_json::from_str(&data).map_err(|_| {
        AiError::new(AiErrorCode::StreamInterrupted).with_message("模型流式响应格式无效。")
    })?;
    if let Some(choice) = value["choices"]
        .as_array()
        .and_then(|choices| choices.first())
    {
        if let Some(text) = choice["delta"]["content"].as_str()
            && !text.is_empty()
        {
            *saw_delta = true;
            let _ = tx.send(Ok(StreamEvent::Delta(text.to_string()))).await;
        }
        if let Some(reason) = choice["finish_reason"].as_str() {
            *finish_reason = Some(reason.to_string());
        }
    }
    if let Some(usage_value) = value.get("usage").and_then(Value::as_object) {
        let parsed = ChatUsage {
            prompt_tokens: usage_value.get("prompt_tokens").and_then(Value::as_i64),
            completion_tokens: usage_value.get("completion_tokens").and_then(Value::as_i64),
            total_tokens: usage_value.get("total_tokens").and_then(Value::as_i64),
        };
        usage.merge(&parsed);
        let _ = tx.send(Ok(StreamEvent::Usage(parsed))).await;
    }
    Ok(false)
}

async fn process_anthropic_event(
    event: &str,
    tx: &mpsc::Sender<AiResult<StreamEvent>>,
    saw_delta: &mut bool,
    saw_terminal: &mut bool,
    finish_reason: &mut Option<String>,
    usage: &mut ChatUsage,
) -> AiResult<bool> {
    let (event_name, data) = sse_parts(event);
    let Some(data) = data else {
        return Ok(false);
    };
    let value: Value = serde_json::from_str(&data).map_err(|_| {
        AiError::new(AiErrorCode::StreamInterrupted).with_message("模型流式响应格式无效。")
    })?;
    match event_name.as_deref() {
        Some("message_start") => {
            if let Some(input) = value["message"]["usage"]["input_tokens"].as_i64() {
                usage.prompt_tokens = Some(input);
            }
        }
        Some("content_block_delta") => {
            if let Some(text) = value["delta"]["text"].as_str()
                && !text.is_empty()
            {
                *saw_delta = true;
                let _ = tx.send(Ok(StreamEvent::Delta(text.to_string()))).await;
            }
        }
        Some("message_delta") => {
            if let Some(reason) = value["delta"]["stop_reason"].as_str() {
                *finish_reason = Some(reason.to_string());
            }
            if let Some(output) = value["usage"]["output_tokens"].as_i64() {
                usage.completion_tokens = Some(output);
            }
        }
        Some("message_stop") => {
            *saw_terminal = true;
            if usage.prompt_tokens.is_some() || usage.completion_tokens.is_some() {
                let _ = tx.send(Ok(StreamEvent::Usage(usage.clone()))).await;
            }
            let _ = tx
                .send(Ok(StreamEvent::Finished(finish_reason.take())))
                .await;
            return Ok(true);
        }
        Some("error") => {
            return Err(AiError::new(AiErrorCode::ProviderError));
        }
        _ => {}
    }
    Ok(false)
}

fn parse_openai_completion(value: &Value) -> AiResult<Completion> {
    let choice = value["choices"]
        .as_array()
        .and_then(|choices| choices.first())
        .ok_or_else(|| AiError::new(AiErrorCode::OutputInvalid))?;
    let text = choice["message"]["content"]
        .as_str()
        .ok_or_else(|| AiError::new(AiErrorCode::OutputInvalid))?
        .to_string();
    let finish_reason = choice["finish_reason"].as_str().map(str::to_string);
    let usage = value.get("usage").map(|usage| ChatUsage {
        prompt_tokens: usage["prompt_tokens"].as_i64(),
        completion_tokens: usage["completion_tokens"].as_i64(),
        total_tokens: usage["total_tokens"].as_i64(),
    });
    Ok(Completion {
        text,
        finish_reason,
        usage: usage.unwrap_or_default(),
    })
}

fn parse_anthropic_completion(value: &Value) -> AiResult<Completion> {
    let content = value["content"]
        .as_array()
        .ok_or_else(|| AiError::new(AiErrorCode::OutputInvalid))?;
    let text: String = content
        .iter()
        .filter_map(|block| block["text"].as_str())
        .collect::<Vec<_>>()
        .join("");
    if text.is_empty() {
        return Err(AiError::new(AiErrorCode::OutputInvalid));
    }
    Ok(Completion {
        text,
        finish_reason: value["stop_reason"].as_str().map(str::to_string),
        usage: ChatUsage {
            prompt_tokens: value["usage"]["input_tokens"].as_i64(),
            completion_tokens: value["usage"]["output_tokens"].as_i64(),
            total_tokens: None,
        },
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn json_body_respects_budget_across_chunks() {
        let mut body = Vec::new();
        append_json_chunk(&mut body, b"{}", 2).unwrap();
        assert!(append_json_chunk(&mut body, b" ", 2).is_err());
        assert_eq!(body, b"{}");
    }
    use crate::providers::catalog;
    use std::net::SocketAddr;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::{TcpListener, TcpStream};
    use tokio::task::JoinHandle;

    #[derive(Clone)]
    enum MockMode {
        OpenAiStream {
            text: String,
            finish: Option<String>,
            close_early: bool,
        },
        OpenAiJson {
            text: String,
            finish: String,
        },
        AnthropicStream {
            text: String,
            close_early: bool,
        },
        Status(u16),
    }

    struct FakeServer {
        addr: SocketAddr,
        task: JoinHandle<()>,
        requests: Arc<AtomicUsize>,
    }

    impl FakeServer {
        async fn start(mode: MockMode) -> Self {
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = listener.local_addr().unwrap();
            let requests = Arc::new(AtomicUsize::new(0));
            let count = requests.clone();
            let task = tokio::spawn(async move {
                loop {
                    let Ok((stream, _)) = listener.accept().await else {
                        return;
                    };
                    count.fetch_add(1, Ordering::SeqCst);
                    let mode = mode.clone();
                    tokio::spawn(async move {
                        let _ = handle(stream, mode).await;
                    });
                }
            });
            Self {
                addr,
                task,
                requests,
            }
        }

        fn url(&self, suffix: &str) -> Url {
            Url::parse(&format!("http://127.0.0.1:{}{suffix}", self.addr.port())).unwrap()
        }

        fn requests(&self) -> usize {
            self.requests.load(Ordering::SeqCst)
        }
    }

    impl Drop for FakeServer {
        fn drop(&mut self) {
            self.task.abort();
        }
    }

    async fn handle(mut stream: TcpStream, mode: MockMode) -> std::io::Result<()> {
        let mut buffer = Vec::new();
        let mut chunk = [0u8; 4096];
        loop {
            let read = stream.read(&mut chunk).await?;
            if read == 0 {
                return Ok(());
            }
            buffer.extend_from_slice(&chunk[..read]);
            if let Some(position) = find_headers_end(&buffer) {
                let headers = String::from_utf8_lossy(&buffer[..position]).to_string();
                let content_length = headers
                    .lines()
                    .find_map(|line| {
                        line.to_ascii_lowercase()
                            .strip_prefix("content-length:")
                            .map(|value| value.trim().parse::<usize>().unwrap_or(0))
                    })
                    .unwrap_or(0);
                if buffer.len() >= position + 4 + content_length {
                    break;
                }
            }
        }
        match mode {
            MockMode::Status(status) => {
                stream
                    .write_all(
                        format!(
                            "HTTP/1.1 {status} Error\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                        )
                        .as_bytes(),
                    )
                    .await?;
            }
            MockMode::OpenAiJson { text, finish } => {
                let body = json!({
                    "choices": [{
                        "message": { "role": "assistant", "content": text },
                        "finish_reason": finish
                    }],
                    "usage": { "prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15 }
                })
                .to_string();
                stream
                    .write_all(
                        format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                            body.len(),
                            body
                        )
                        .as_bytes(),
                    )
                    .await?;
            }
            MockMode::OpenAiStream {
                text,
                finish,
                close_early,
            } => {
                stream
                    .write_all(
                        b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n",
                    )
                    .await?;
                let chunks: Vec<String> = split_chunks(&text);
                for chunk in &chunks {
                    let payload = json!({
                        "choices": [{
                            "delta": { "content": chunk },
                            "finish_reason": null
                        }]
                    })
                    .to_string();
                    stream
                        .write_all(format!("data: {payload}\n\n").as_bytes())
                        .await?;
                    stream.flush().await?;
                    tokio::time::sleep(Duration::from_millis(20)).await;
                }
                if close_early {
                    return Ok(());
                }
                if let Some(finish) = finish {
                    let payload = json!({
                        "choices": [{ "delta": {}, "finish_reason": finish }]
                    })
                    .to_string();
                    stream
                        .write_all(format!("data: {payload}\n\n").as_bytes())
                        .await?;
                }
                let usage = json!({
                    "choices": [],
                    "usage": { "prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15 }
                })
                .to_string();
                stream
                    .write_all(format!("data: {usage}\n\n").as_bytes())
                    .await?;
                stream.write_all(b"data: [DONE]\n\n").await?;
                stream.flush().await?;
            }
            MockMode::AnthropicStream { text, close_early } => {
                stream
                    .write_all(
                        b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n",
                    )
                    .await?;
                stream
                    .write_all(
                        b"event: message_start\ndata: {\"message\":{\"usage\":{\"input_tokens\":10}}}\n\n",
                    )
                    .await?;
                for chunk in split_chunks(&text) {
                    let payload = json!({
                        "type": "content_block_delta",
                        "delta": { "type": "text_delta", "text": chunk }
                    })
                    .to_string();
                    stream
                        .write_all(
                            format!("event: content_block_delta\ndata: {payload}\n\n").as_bytes(),
                        )
                        .await?;
                    stream.flush().await?;
                    tokio::time::sleep(Duration::from_millis(20)).await;
                }
                if close_early {
                    return Ok(());
                }
                stream
                    .write_all(
                        b"event: message_delta\ndata: {\"delta\":{\"stop_reason\":\"end_turn\"},\"usage\":{\"output_tokens\":5}}\n\n",
                    )
                    .await?;
                stream
                    .write_all(b"event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n")
                    .await?;
                stream.flush().await?;
            }
        }
        Ok(())
    }

    fn find_headers_end(buffer: &[u8]) -> Option<usize> {
        buffer.windows(4).position(|window| window == b"\r\n\r\n")
    }

    fn split_chunks(text: &str) -> Vec<String> {
        let chars: Vec<char> = text.chars().collect();
        chars
            .chunks(3)
            .map(|chunk| chunk.iter().collect())
            .collect()
    }

    fn transport(server: &FakeServer, preset_id: &str) -> Transport {
        let preset = catalog::find(preset_id).unwrap();
        Transport::new(
            preset,
            server.url("/v1"),
            Some("sk-test".into()),
            UrlScope::Local,
        )
    }

    fn request() -> ChatRequest {
        ChatRequest {
            model: "test-model".into(),
            messages: vec![ChatMessage {
                role: "user".into(),
                content: "你好".into(),
            }],
            temperature: Some(0.2),
            max_tokens: Some(64),
            json_mode: false,
            thinking: false,
        }
    }

    async fn collect(
        mut rx: mpsc::Receiver<AiResult<StreamEvent>>,
    ) -> (String, Option<String>, Vec<AiError>) {
        let mut text = String::new();
        let mut finish = None;
        let mut errors = Vec::new();
        while let Some(event) = rx.recv().await {
            match event {
                Ok(StreamEvent::Delta(delta)) => text.push_str(&delta),
                Ok(StreamEvent::Finished(reason)) => finish = reason,
                Ok(StreamEvent::Usage(_)) => {}
                Err(error) => errors.push(error),
            }
        }
        (text, finish, errors)
    }

    #[test]
    fn sse_frames_preserve_split_unicode_and_wire_order() {
        let first = "data: 简\n\n".as_bytes();
        let second = b"data: second\r\n\r\n";
        let mut buffer = first[..7].to_vec();
        assert!(next_sse_event(&mut buffer).is_none());
        buffer.extend_from_slice(&first[7..]);
        buffer.extend_from_slice(second);
        assert_eq!(next_sse_event(&mut buffer).unwrap().unwrap(), "data: 简");
        assert_eq!(
            next_sse_event(&mut buffer).unwrap().unwrap(),
            "data: second"
        );
    }

    #[tokio::test]
    async fn openai_streams_deltas_finish_and_usage() {
        let server = FakeServer::start(MockMode::OpenAiStream {
            text: "你好世界".into(),
            finish: Some("stop".into()),
            close_early: false,
        })
        .await;
        let transport = transport(&server, "openai");
        let (_, cancel) = watch::channel(false);
        let rx = transport.stream(&request(), cancel).await.unwrap();
        let (text, finish, errors) = collect(rx).await;
        assert_eq!(text, "你好世界");
        assert_eq!(finish.as_deref(), Some("stop"));
        assert!(errors.is_empty(), "{errors:?}");
        assert_eq!(server.requests(), 1);
    }

    #[tokio::test]
    async fn stream_without_terminal_frame_is_interrupted() {
        let server = FakeServer::start(MockMode::OpenAiStream {
            text: "截断".into(),
            finish: Some("stop".into()),
            close_early: true,
        })
        .await;
        let transport = transport(&server, "openai");
        let (_, cancel) = watch::channel(false);
        let rx = transport.stream(&request(), cancel).await.unwrap();
        let (text, _, errors) = collect(rx).await;
        assert_eq!(text, "截断");
        assert_eq!(errors.last().unwrap().code, AiErrorCode::StreamInterrupted);
    }

    #[tokio::test]
    async fn anthropic_streams_and_aggregates_usage() {
        let server = FakeServer::start(MockMode::AnthropicStream {
            text: "你好世界".into(),
            close_early: false,
        })
        .await;
        let transport = transport(&server, "claude");
        let (_, cancel) = watch::channel(false);
        let mut rx = transport.stream(&request(), cancel).await.unwrap();
        let mut text = String::new();
        let mut finish = None;
        let mut usage = ChatUsage::default();
        while let Some(event) = rx.recv().await {
            match event.unwrap() {
                StreamEvent::Delta(delta) => text.push_str(&delta),
                StreamEvent::Finished(reason) => finish = reason,
                StreamEvent::Usage(value) => usage.merge(&value),
            }
        }
        assert_eq!(text, "你好世界");
        assert_eq!(finish.as_deref(), Some("end_turn"));
        assert_eq!(usage.prompt_tokens, Some(10));
        assert_eq!(usage.completion_tokens, Some(5));
    }

    #[tokio::test]
    async fn non_stream_completion_parses_text_and_finish() {
        let server = FakeServer::start(MockMode::OpenAiJson {
            text: "完整回答".into(),
            finish: "stop".into(),
        })
        .await;
        let transport = transport(&server, "openai");
        let completion = transport.complete(&request()).await.unwrap();
        assert_eq!(completion.text, "完整回答");
        assert_eq!(completion.finish_reason.as_deref(), Some("stop"));
        assert_eq!(completion.usage.total_tokens, Some(15));
    }

    #[tokio::test]
    async fn connection_test_obeys_cancellation_and_revocation_and_never_echoes_text() {
        use crate::providers::{
            config::{ProviderConfig, save_config},
            runtime::connection_test,
            secrets::MemorySecretStore,
        };
        let server = FakeServer::start(MockMode::OpenAiJson {
            text: "private test response".into(),
            finish: "stop".into(),
        })
        .await;
        let db = crate::db::Database::open_in_memory().await.unwrap();
        let p = db.pool();
        let store = MemorySecretStore::new();
        let cfg = ProviderConfig {
            provider_id: "openai-compatible".into(),
            base_url: server.url("/v1").to_string(),
            model: "test".into(),
            network_scope: Some("local".into()),
            enabled: true,
            cloud_consent: false,
        };
        save_config(p, &store, &cfg).await.unwrap();
        let (_tx, cancel) = watch::channel(true);
        assert_eq!(
            connection_test(p, &store, &cfg.provider_id, Some(cancel))
                .await
                .unwrap_err()
                .code,
            "AI_ABORTED"
        );
        assert_eq!(server.requests(), 0);
        assert_eq!(
            connection_test(p, &store, &cfg.provider_id, None)
                .await
                .unwrap(),
            "ok"
        );
        assert_eq!(server.requests(), 1);
        crate::services::adaptive::policy::revoke(p, &cfg.provider_id)
            .await
            .unwrap();
        assert_eq!(
            connection_test(p, &store, &cfg.provider_id, None)
                .await
                .unwrap_err()
                .code,
            "AI_NOT_CONFIGURED"
        );
        assert_eq!(server.requests(), 1);
        let logs:Vec<(bool,String)>=sqlx::query_as("SELECT success,error_code FROM ai_call_log WHERE task_type='connection-test' ORDER BY success")
            .fetch_all(p).await.unwrap();
        assert_eq!(logs, vec![(false, "AI_ABORTED".into()), (true, "".into())]);
    }

    #[tokio::test]
    async fn http_errors_map_to_contract_codes() {
        for (status, expected) in [
            (401, AiErrorCode::AuthFailed),
            (404, AiErrorCode::ModelNotFound),
            (429, AiErrorCode::RateLimit),
            (500, AiErrorCode::ProviderError),
        ] {
            let server = FakeServer::start(MockMode::Status(status)).await;
            let transport = transport(&server, "openai");
            let error = transport.complete(&request()).await.unwrap_err();
            assert_eq!(error.code, expected, "status {status}");
        }
    }

    #[tokio::test]
    async fn cancellation_after_first_token_is_aborted() {
        let server = FakeServer::start(MockMode::OpenAiStream {
            text: "第一段第二段第三段".into(),
            finish: Some("stop".into()),
            close_early: false,
        })
        .await;
        let transport = transport(&server, "openai");
        let (cancel_tx, cancel_rx) = watch::channel(false);
        let mut rx = transport.stream(&request(), cancel_rx).await.unwrap();
        // 读取第一个 delta 后取消。
        let first = rx.recv().await.unwrap().unwrap();
        assert!(matches!(first, StreamEvent::Delta(_)));
        cancel_tx.send(true).unwrap();
        let mut errors = Vec::new();
        while let Some(event) = rx.recv().await {
            if let Err(error) = event {
                errors.push(error);
            }
        }
        assert_eq!(errors.last().unwrap().code, AiErrorCode::Aborted);
    }
}
