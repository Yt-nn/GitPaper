use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use futures_util::StreamExt;

use crate::error::{AppError, AppResult};

/// The wire protocol used by the provider.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AiProviderKind {
    /// OpenAI `/chat/completions` SSE. Also covers DeepSeek, Moonshot,
    /// 通义千问 compatible mode and self-hosted vLLM.
    OpenAi,
    /// Anthropic `/v1/messages` SSE.
    Anthropic,
    /// Local Ollama `/api/chat` NDJSON.
    Ollama,
}

impl AiProviderKind {
    pub fn parse(value: &str) -> AppResult<Self> {
        match value.trim().to_ascii_lowercase().as_str() {
            "" | "openai" => Ok(Self::OpenAi),
            "anthropic" => Ok(Self::Anthropic),
            "ollama" => Ok(Self::Ollama),
            other => Err(AppError::new(
                "AI_PROVIDER_UNKNOWN",
                format!("不支持的 AI 服务商：{other}"),
            )),
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::OpenAi => "openai",
            Self::Anthropic => "anthropic",
            Self::Ollama => "ollama",
        }
    }

    pub fn default_base_url(self) -> &'static str {
        match self {
            Self::OpenAi => "https://api.openai.com/v1",
            Self::Anthropic => "https://api.anthropic.com",
            Self::Ollama => "http://127.0.0.1:11434",
        }
    }

    pub fn default_model(self) -> &'static str {
        match self {
            Self::OpenAi => "gpt-4o-mini",
            Self::Anthropic => "claude-sonnet-4-5",
            Self::Ollama => "qwen2.5:7b",
        }
    }

    pub fn requires_key(self) -> bool {
        !matches!(self, Self::Ollama)
    }
}

/// The API key never leaves the backend.
pub struct ResolvedAiConfig {
    pub kind: AiProviderKind,
    pub base_url: String,
    pub model: String,
    pub api_key: Option<String>,
}

/// Maps HTTP errors to codes the UI can act on.
pub fn http_error(status: reqwest::StatusCode, body: &str) -> AppError {
    // Keep the provider's reason when it is short enough to be useful.
    let detail: String = body.chars().take(240).collect();
    let detail = detail.trim();
    let suffix = if detail.is_empty() {
        String::new()
    } else {
        format!("（{detail}）")
    };

    if status == reqwest::StatusCode::UNAUTHORIZED || status == reqwest::StatusCode::FORBIDDEN {
        return AppError::new(
            "AI_AUTH_FAILED",
            format!("API Key 无效或没有访问权限，请在设置中重新填写{suffix}"),
        );
    }
    if status == reqwest::StatusCode::TOO_MANY_REQUESTS {
        return AppError::new(
            "AI_RATE_LIMITED",
            format!("请求过于频繁或额度已用尽，请稍后重试{suffix}"),
        );
    }
    if status == reqwest::StatusCode::NOT_FOUND {
        return AppError::new(
            "AI_ENDPOINT_NOT_FOUND",
            format!("接口地址不存在，请检查 API 地址是否以 /v1 结尾{suffix}"),
        );
    }

    let lower = body.to_ascii_lowercase();
    if lower.contains("context length")
        || lower.contains("context_length_exceeded")
        || lower.contains("maximum context")
        || lower.contains("too many tokens")
    {
        return AppError::new(
            "AI_CONTEXT_TOO_LONG",
            "内容超出模型上下文长度，请缩短选区后重试",
        );
    }

    AppError::new(
        "AI_REQUEST_FAILED",
        format!("AI 服务返回错误（{status}）：{detail}"),
    )
}

/// Reads a streaming body line by line.
///
/// The buffer stays as bytes until a full line is available: decoding each
/// network chunk on its own would split multi-byte UTF-8 characters (every
/// Chinese character is three bytes) and corrupt the output. `\n` can never
/// appear inside a multi-byte sequence, so line boundaries are always safe.
///
/// `on_line` returns `false` to stop early (e.g. after `data: [DONE]`).
pub async fn read_lines(
    response: reqwest::Response,
    cancel: &Arc<AtomicBool>,
    mut on_line: impl FnMut(&str) -> AppResult<bool>,
) -> AppResult<()> {
    let mut stream = response.bytes_stream();
    let mut buffer: Vec<u8> = Vec::new();

    while let Some(chunk) = stream.next().await {
        if cancel.load(Ordering::Relaxed) {
            return Err(AppError::new("AI_CANCELLED", "已取消生成"));
        }
        let chunk = chunk
            .map_err(|e| AppError::new("AI_STREAM_FAILED", format!("读取 AI 响应失败：{e}")))?;
        buffer.extend_from_slice(&chunk);

        while let Some(index) = buffer.iter().position(|&b| b == b'\n') {
            let line: Vec<u8> = buffer.drain(..=index).collect();
            let text = String::from_utf8_lossy(&line);
            let text = text.trim_end_matches(['\r', '\n']);
            if !on_line(text)? {
                return Ok(());
            }
        }
    }

    // A final line without a trailing newline still carries data.
    if !buffer.is_empty() {
        let text = String::from_utf8_lossy(&buffer);
        let text = text.trim();
        if !text.is_empty() {
            on_line(text)?;
        }
    }

    Ok(())
}
