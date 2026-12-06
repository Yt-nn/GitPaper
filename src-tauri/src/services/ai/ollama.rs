use std::sync::atomic::AtomicBool;
use std::sync::Arc;

use serde_json::{json, Value};

use crate::error::{AppError, AppResult};
use crate::services::ai::provider::{http_error, read_lines, ResolvedAiConfig};
use crate::services::ai::{ChatMessage, StreamSink};

/// Local Ollama `/api/chat`.
///
/// Ollama streams newline-delimited JSON rather than SSE, and it has no
/// authentication, so the key is never read here.
pub async fn stream(
    client: &reqwest::Client,
    config: &ResolvedAiConfig,
    messages: &[ChatMessage],
    cancel: &Arc<AtomicBool>,
    sink: &mut StreamSink<'_>,
) -> AppResult<()> {
    let url = format!("{}/api/chat", config.base_url.trim_end_matches('/'));

    let body = json!({
        "model": config.model,
        "stream": true,
        "messages": messages
            .iter()
            .map(|m| json!({ "role": m.role, "content": m.content }))
            .collect::<Vec<_>>(),
    });

    let response = client.post(&url).json(&body).send().await?;
    let status = response.status();
    if !status.is_success() {
        let text = response.text().await.unwrap_or_default();
        return Err(http_error(status, &text));
    }

    read_lines(response, cancel, |line| {
        let line = line.trim();
        if line.is_empty() {
            return Ok(true);
        }
        let Ok(value) = serde_json::from_str::<Value>(line) else {
            return Ok(true);
        };

        if let Some(error) = value.get("error").and_then(Value::as_str) {
            return Err(AppError::new("AI_REQUEST_FAILED", error.to_string()));
        }

        if let Some(text) = value.pointer("/message/content").and_then(Value::as_str) {
            if !text.is_empty() {
                sink.delta(text)?;
            }
        }

        if value.get("done").and_then(Value::as_bool).unwrap_or(false) {
            sink.set_usage(
                value.get("prompt_eval_count").and_then(Value::as_u64),
                value.get("eval_count").and_then(Value::as_u64),
            );
            return Ok(false);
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
    let url = format!("{}/api/chat", config.base_url.trim_end_matches('/'));

    let body = json!({
        "model": config.model,
        "stream": false,
        "messages": messages
            .iter()
            .map(|m| json!({ "role": m.role, "content": m.content }))
            .collect::<Vec<_>>(),
    });

    let response = client.post(&url).json(&body).send().await?;
    let status = response.status();
    if !status.is_success() {
        let text = response.text().await.unwrap_or_default();
        return Err(http_error(status, &text));
    }

    let value: Value = response.json().await?;
    value
        .pointer("/message/content")
        .and_then(Value::as_str)
        .map(str::to_string)
        .ok_or_else(|| AppError::new("AI_EMPTY_RESPONSE", "AI 未返回任何内容"))
}
