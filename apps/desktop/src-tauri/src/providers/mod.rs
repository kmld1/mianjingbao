//! G3 AI Provider Runtime。
//!
//! 分层：
//! - `catalog`：13 个预设的单一事实来源。
//! - `security`：HTTPS/SSRF/重定向/DNS 固定。
//! - `secrets`：系统凭证存储与 origin 绑定。
//! - `transport`：OpenAI-compatible / Anthropic Messages 传输。
//! - `output` / `json_pipeline`：输出完整性与 JSON 修复。
//! - `usage`：Token 与费用状态。
//! - `config` / `runtime`：配置校验、授权与调用编排。

pub mod catalog;
pub mod config;
pub mod errors;
pub mod json_pipeline;
pub mod output;
pub mod runtime;
pub mod secrets;
pub mod security;
pub mod transport;
pub mod usage;
