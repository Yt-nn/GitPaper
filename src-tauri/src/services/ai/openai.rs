use std::sync::atomic::AtomicBool;
use std::sync::Arc;

use serde_json::{json, Value};

use crate::error::{AppError, AppResult};
use crate::services::ai::provider::{http_error, read_lines, ResolvedAiConfig};
use crate::services::ai::{ChatMessage, StreamSink};

/// OpenAI-compatible `/chat/completions` streaming.
///
/// The same code path serves OpenAI, DeepSeek, Moonshot, 通义千问 compatible
/// mode and self-hosted vLLM, because they all speak the same SSE dialect.
pub async fn stream(
    client: &reqwest::Client,
    config: &ResolvedAiConfig,
    messages: &[ChatMessage],
    cancel: &Arc<AtomicBool>,
    sink: &mut StreamSink<'_>,
) -> AppResult<()> {
    let url = format!("{}/chat/completions", config.base_url.trim_end_matches('/'));

    let body = json!({
        "model": config.model,
        "stream": true,
        // Without this the final chunk carries no token counts.
        "stream_options": { "include_usage": true },
        "messages": messages
            .iter()
            .map(|m| json!({ "role": m.role, "content": m.content }))
            .collect::<Vec<_>>(),
    });

    let mut request = client.post(&url).json(&body);
    if let Some(key) = config.api_key.as_deref() {
        request = request.bearer_auth(key);
    }

    let response = request.send().await?;
    let status = response.status();
    if !status.is_success() {
        let text = response.text().await.unwrap_or_default();
        return Err(http_error(status, &text));
    }

    read_lines(response, cancel, |line| {
        let Some(payload) = line.strip_prefix("data:") else {
            // Blank separators and `event:` lines carry nothing we need.
            return Ok(true);
        };
        let payload = payload.trim();
        if payload.is_empty() {
            return Ok(true);
        }
        if payload == "[DONE]" {
            return Ok(false);
        }

        let Ok(value) = serde_json::from_str::<Value>(payload) else {
            // A malformed chunk must not abort a stream that is otherwise fine.
            return Ok(true);
        };

        if let Some(text) = value
            .pointer("/choices/0/delta/content")
            .and_then(Value::as_str)
        {
            if !text.is_empty() {
                sink.delta(text)?;
            }
        }

        if let Some(usage) = value.get("usage").filter(|u| !u.is_null()) {
            sink.set_usage(
                usage.get("prompt_tokens").and_then(Value::as_u64),
                usage.get("completion_tokens").and_then(Value::as_u64),
            );
        }

        Ok(true)
    })
    .await
}

/// Non-streaming variant used for short outputs such as commit messages.
pub async fn complete(
    client: &reqwest::Client,
    config: &ResolvedAiConfig,
    messages: &[ChatMessage],
) -> AppResult<String> {
    let url = format!("{}/chat/completions", config.base_url.trim_end_matches('/'));

    let body = json!({
        "model": config.model,
        "stream": false,
        "messages": messages
            .iter()
            .map(|m| json!({ "role": m.role, "content": m.content }))
            .collect::<Vec<_>>(),
    });

    let mut request = client.post(&url).json(&body);
    if let Some(key) = config.api_key.as_deref() {
        request = request.bearer_auth(key);
    }

    let response = request.send().await?;
    let status = response.status();
    if !status.is_success() {
        let text = response.text().await.unwrap_or_default();
        return Err(http_error(status, &text));
    }

    let value: Value = response.json().await?;
    value
        .pointer("/choices/0/message/content")
        .and_then(Value::as_str)
        .map(str::to_string)
        .ok_or_else(|| AppError::new("AI_EMPTY_RESPONSE", "AI 未返回任何内容"))
}
