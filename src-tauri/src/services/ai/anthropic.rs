use std::sync::atomic::AtomicBool;
use std::sync::Arc;

use serde_json::{json, Value};

use crate::error::{AppError, AppResult};
use crate::services::ai::provider::{http_error, read_lines, ResolvedAiConfig};
use crate::services::ai::{ChatMessage, StreamSink};

const ANTHROPIC_VERSION: &str = "2023-06-01";

/// Anthropic Messages API.
///
/// Two protocol differences from OpenAI matter here:
/// - the system prompt is a top-level field, not a message;
/// - streaming events are typed (`content_block_delta`, `message_delta`, …).
pub async fn stream(
    client: &reqwest::Client,
    config: &ResolvedAiConfig,
    messages: &[ChatMessage],
    cancel: &Arc<AtomicBool>,
    sink: &mut StreamSink<'_>,
) -> AppResult<()> {
    let url = format!("{}/v1/messages", config.base_url.trim_end_matches('/'));

    let system: String = messages
        .iter()
        .filter(|m| m.role == "system")
        .map(|m| m.content.as_str())
        .collect::<Vec<_>>()
        .join("\n\n");

    let turns: Vec<Value> = messages
        .iter()
        .filter(|m| m.role != "system")
        .map(|m| json!({ "role": m.role, "content": m.content }))
        .collect();

    let mut body = json!({
        "model": config.model,
        "max_tokens": 4096,
        "stream": true,
        "messages": turns,
    });
    if !system.is_empty() {
        body["system"] = json!(system);
    }

    let mut request = client
        .post(&url)
        .header("anthropic-version", ANTHROPIC_VERSION)
        .json(&body);
    if let Some(key) = config.api_key.as_deref() {
        request = request.header("x-api-key", key);
    }

    let response = request.send().await?;
    let status = response.status();
    if !status.is_success() {
        let text = response.text().await.unwrap_or_default();
        return Err(http_error(status, &text));
    }

    read_lines(response, cancel, |line| {
        let Some(payload) = line.strip_prefix("data:") else {
            return Ok(true);
        };
        let payload = payload.trim();
        if payload.is_empty() {
            return Ok(true);
        }

        let Ok(value) = serde_json::from_str::<Value>(payload) else {
            return Ok(true);
        };

        match value.get("type").and_then(Value::as_str) {
            Some("content_block_delta") => {
                if let Some(text) = value.pointer("/delta/text").and_then(Value::as_str) {
                    if !text.is_empty() {
                        sink.delta(text)?;
                    }
                }
            }
            Some("message_start") => {
                if let Some(usage) = value.pointer("/message/usage") {
                    sink.set_usage(
                        usage.get("input_tokens").and_then(Value::as_u64),
                        usage.get("output_tokens").and_then(Value::as_u64),
                    );
                }
            }
            Some("message_delta") => {
                if let Some(usage) = value.get("usage") {
                    sink.set_usage(None, usage.get("output_tokens").and_then(Value::as_u64));
                }
            }
            Some("error") => {
                let message = value
                    .pointer("/error/message")
                    .and_then(Value::as_str)
                    .unwrap_or("AI 服务返回错误");
                return Err(AppError::new("AI_REQUEST_FAILED", message.to_string()));
            }
            Some("message_stop") => return Ok(false),
            _ => {}
        }

        Ok(true)
    })
    .await
}

pub async fn complete(
    client: &reqwest::Client,
    config: &ResolvedAiConfig,
    messages: &[ChatMessage],
) -> AppResult<String> {
    let url = format!("{}/v1/messages", config.base_url.trim_end_matches('/'));

    let system: String = messages
        .iter()
        .filter(|m| m.role == "system")
        .map(|m| m.content.as_str())
        .collect::<Vec<_>>()
        .join("\n\n");

    let turns: Vec<Value> = messages
        .iter()
        .filter(|m| m.role != "system")
        .map(|m| json!({ "role": m.role, "content": m.content }))
        .collect();

    let mut body = json!({
        "model": config.model,
        "max_tokens": 1024,
        "messages": turns,
    });
    if !system.is_empty() {
        body["system"] = json!(system);
    }

    let mut request = client
        .post(&url)
        .header("anthropic-version", ANTHROPIC_VERSION)
        .json(&body);
    if let Some(key) = config.api_key.as_deref() {
        request = request.header("x-api-key", key);
    }

    let response = request.send().await?;
    let status = response.status();
    if !status.is_success() {
        let text = response.text().await.unwrap_or_default();
        return Err(http_error(status, &text));
    }

    let value: Value = response.json().await?;
    value
        .pointer("/content/0/text")
        .and_then(Value::as_str)
        .map(str::to_string)
        .ok_or_else(|| AppError::new("AI_EMPTY_RESPONSE", "AI 未返回任何内容"))
}
