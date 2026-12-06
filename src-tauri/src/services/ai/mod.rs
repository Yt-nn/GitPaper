pub mod anthropic;
pub mod context;
pub mod ollama;
pub mod openai;
pub mod prompt;
pub mod provider;
pub mod repo_qa;

use std::sync::atomic::AtomicBool;
use std::sync::Arc;
use std::time::Duration;

use serde::Serialize;
use tauri::ipc::Channel;

use crate::error::{AppError, AppResult};
use crate::models::{AiConfigState, AiProfile, AiProfileView, AppSettings};
use crate::services::ai::provider::{AiProviderKind, ResolvedAiConfig};
use crate::services::config::ConfigService;
use crate::services::credentials::CredentialService;

#[derive(Debug, Clone, Serialize)]
pub struct ChatMessage {
    pub role: String,
    pub content: String,
}

/// Events streamed back while a request runs.
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum AiStreamEvent {
    Delta {
        text: String,
    },
    Done {
        input_tokens: Option<u32>,
        output_tokens: Option<u32>,
    },
    Error {
        code: String,
        message: String,
    },
}

/// Forwards deltas and tracks token usage.
pub struct StreamSink<'a> {
    channel: &'a Channel<AiStreamEvent>,
    input_tokens: Option<u32>,
    output_tokens: Option<u32>,
}

impl<'a> StreamSink<'a> {
    pub fn new(channel: &'a Channel<AiStreamEvent>) -> Self {
        Self {
            channel,
            input_tokens: None,
            output_tokens: None,
        }
    }

    pub fn delta(&mut self, text: &str) -> AppResult<()> {
        self.channel
            .send(AiStreamEvent::Delta {
                text: text.to_string(),
            })
            .map_err(|e| AppError::new("AI_STREAM_FAILED", format!("推送生成内容失败：{e}")))
    }

    pub fn set_usage(&mut self, input: Option<u64>, output: Option<u64>) {
        if let Some(value) = input {
            self.input_tokens = Some(value as u32);
        }
        if let Some(value) = output {
            self.output_tokens = Some(value as u32);
        }
    }

    pub fn finish(&self) -> AppResult<()> {
        self.channel
            .send(AiStreamEvent::Done {
                input_tokens: self.input_tokens,
                output_tokens: self.output_tokens,
            })
            .map_err(|e| AppError::new("AI_STREAM_FAILED", format!("推送结束事件失败：{e}")))
    }

    pub fn fail(&self, error: &AppError) {
        // The frontend already has the error path; a failed send here means the
        // window is gone, so there is nothing left to report to.
        let _ = self.channel.send(AiStreamEvent::Error {
            code: error.code(),
            message: error.to_string(),
        });
    }
}

/// Credential-manager account name for one profile's API key.
///
/// Keyed by profile id rather than by wire format: two custom endpoints can
/// share the OpenAI format but must not share a credential.
fn key_account(profile_id: &str) -> String {
    format!("ai-key:profile:{profile_id}")
}

/// Masks a key so the settings page can show which one is stored without ever
/// exposing it. Only the last four characters survive.
fn mask_key(key: &str) -> String {
    let chars: Vec<char> = key.chars().collect();
    if chars.len() <= 8 {
        return "••••".to_string();
    }
    let tail: String = chars[chars.len() - 4..].iter().collect();
    format!("••••{tail}")
}

pub struct AiService {
    client: reqwest::Client,
}

impl AiService {
    pub fn new() -> AppResult<Self> {
        // No total timeout: a long generation is legitimate. Only the connect
        // phase is bounded, so an unreachable host fails fast instead of
        // hanging the UI.
        let client = reqwest::Client::builder()
            .user_agent("GitPaper/0.1.1")
            .connect_timeout(Duration::from_secs(15))
            .build()?;
        Ok(Self { client })
    }

    /// Resolves the active profile + model into a request-ready config.
    ///
    /// Fails with `AI_NOT_CONFIGURED` when nothing is set up yet, so the UI can
    /// point the user at the settings page instead of showing a network error.
    pub fn resolve(settings: &AppSettings) -> AppResult<ResolvedAiConfig> {
        let profile = settings
            .ai_active_profile
            .as_deref()
            .and_then(|id| settings.ai_profiles.iter().find(|p| p.id == id))
            .or_else(|| settings.ai_profiles.iter().find(|p| p.enabled))
            .ok_or_else(|| {
                AppError::new(
                    "AI_NOT_CONFIGURED",
                    "尚未配置任何 AI 模型，请先在设置中添加",
                )
            })?;

        if !profile.enabled {
            return Err(AppError::new(
                "AI_PROFILE_DISABLED",
                format!("模型「{}」已停用，请在设置中启用或切换", profile.name),
            ));
        }

        let kind = AiProviderKind::parse(&profile.format)?;

        let base_url = profile.base_url.trim().trim_end_matches('/').to_string();
        if base_url.is_empty() {
            return Err(AppError::new(
                "AI_NOT_CONFIGURED",
                format!("模型「{}」缺少 API 地址", profile.name),
            ));
        }

        // The active model must belong to this profile; falling back to the
        // first one keeps a stale selection from breaking every request.
        let model = settings
            .ai_active_model
            .as_deref()
            .map(str::trim)
            .filter(|m| !m.is_empty() && profile.models.iter().any(|x| x == m))
            .map(str::to_string)
            .or_else(|| profile.models.first().cloned())
            .ok_or_else(|| {
                AppError::new(
                    "AI_NOT_CONFIGURED",
                    format!("模型「{}」还没有可用模型，请先获取或手动添加", profile.name),
                )
            })?;

        let api_key = if kind.requires_key() {
            let key = CredentialService::load(&key_account(&profile.id))?.ok_or_else(|| {
                AppError::new(
                    "AI_NOT_CONFIGURED",
                    format!("模型「{}」尚未填写 API Key", profile.name),
                )
            })?;
            Some(key)
        } else {
            None
        };

        Ok(ResolvedAiConfig {
            kind,
            base_url,
            model,
            api_key,
        })
    }

    /// Full configuration state for the settings page. Never returns a key.
    pub fn config_state(config: &ConfigService) -> AiConfigState {
        let settings = config.load_settings();

        let profiles = settings
            .ai_profiles
            .iter()
            .map(|profile| {
                let kind = AiProviderKind::parse(&profile.format).unwrap_or(AiProviderKind::OpenAi);
                let key = CredentialService::load(&key_account(&profile.id))
                    .ok()
                    .flatten();
                AiProfileView {
                    id: profile.id.clone(),
                    name: profile.name.clone(),
                    format: profile.format.clone(),
                    base_url: profile.base_url.clone(),
                    models: profile.models.clone(),
                    enabled: profile.enabled,
                    requires_key: kind.requires_key(),
                    has_key: key.is_some(),
                    key_hint: key.as_deref().map(mask_key),
                }
            })
            .collect();

        AiConfigState {
            enabled: settings.ai_enabled,
            profiles,
            active_profile_id: settings.ai_active_profile.clone(),
            active_model: settings.ai_active_model.clone(),
        }
    }

    /// Inserts or replaces a profile. Returns the new state so the UI can
    /// re-render from a single source of truth.
    pub fn upsert_profile(config: &ConfigService, profile: AiProfile) -> AppResult<AiConfigState> {
        let mut settings = config.load_settings();

        let name = profile.name.trim();
        if name.is_empty() {
            return Err(AppError::new("AI_PROFILE_INVALID", "请填写模型显示名称"));
        }
        let base_url = profile.base_url.trim();
        if base_url.is_empty() {
            return Err(AppError::new("AI_PROFILE_INVALID", "请填写 API 地址"));
        }
        // Validate the format early so a typo cannot be saved and only surface
        // later as a confusing request failure.
        AiProviderKind::parse(&profile.format)?;

        let mut next = AiProfile {
            id: profile.id.trim().to_string(),
            name: name.to_string(),
            format: profile.format.trim().to_ascii_lowercase(),
            base_url: base_url.trim_end_matches('/').to_string(),
            models: profile
                .models
                .into_iter()
                .map(|m| m.trim().to_string())
                .filter(|m| !m.is_empty())
                .collect(),
            enabled: profile.enabled,
        };

        if next.id.is_empty() {
            next.id = format!("p{}", chrono::Utc::now().timestamp_millis());
        }

        match settings.ai_profiles.iter_mut().find(|p| p.id == next.id) {
            Some(existing) => *existing = next.clone(),
            None => settings.ai_profiles.push(next.clone()),
        }

        // The first profile added becomes active automatically, otherwise the
        // user would have to make two clicks before anything works.
        if settings.ai_active_profile.is_none() {
            settings.ai_active_profile = Some(next.id.clone());
        }
        if settings.ai_active_profile.as_deref() == Some(next.id.as_str())
            && settings
                .ai_active_model
                .as_deref()
                .map(|m| !next.models.iter().any(|x| x == m))
                .unwrap_or(true)
        {
            settings.ai_active_model = next.models.first().cloned();
        }

        config.save_settings(&settings)?;
        Ok(Self::config_state(config))
    }

    /// Removes a profile and its stored key.
    pub fn delete_profile(config: &ConfigService, profile_id: &str) -> AppResult<AiConfigState> {
        let mut settings = config.load_settings();
        settings.ai_profiles.retain(|p| p.id != profile_id);

        if settings.ai_active_profile.as_deref() == Some(profile_id) {
            settings.ai_active_profile = settings.ai_profiles.first().map(|p| p.id.clone());
            settings.ai_active_model = settings
                .ai_active_profile
                .as_deref()
                .and_then(|id| settings.ai_profiles.iter().find(|p| p.id == id))
                .and_then(|p| p.models.first().cloned());
        }

        config.save_settings(&settings)?;
        // Best effort: a leftover credential is harmless, a failed delete must
        // not block removing the profile itself.
        let _ = CredentialService::delete(&key_account(profile_id));
        Ok(Self::config_state(config))
    }

    /// Switches the active profile and model.
    pub fn set_active(
        config: &ConfigService,
        profile_id: &str,
        model: Option<String>,
    ) -> AppResult<AiConfigState> {
        let mut settings = config.load_settings();
        let profile = settings
            .ai_profiles
            .iter()
            .find(|p| p.id == profile_id)
            .ok_or_else(|| AppError::new("AI_PROFILE_NOT_FOUND", "模型配置不存在"))?;

        if let Some(model) = model.as_deref().map(str::trim).filter(|m| !m.is_empty()) {
            if !profile.models.iter().any(|m| m == model) {
                return Err(AppError::new(
                    "AI_MODEL_NOT_FOUND",
                    "该模型不在当前配置的模型列表中",
                ));
            }
            settings.ai_active_model = Some(model.to_string());
        } else if settings
            .ai_active_model
            .as_deref()
            .map(|m| !profile.models.iter().any(|x| x == m))
            .unwrap_or(true)
        {
            settings.ai_active_model = profile.models.first().cloned();
        }

        settings.ai_active_profile = Some(profile_id.to_string());
        config.save_settings(&settings)?;
        Ok(Self::config_state(config))
    }

    pub fn save_key(
        config: &ConfigService,
        profile_id: &str,
        key: &str,
    ) -> AppResult<AiConfigState> {
        let settings = config.load_settings();
        if !settings.ai_profiles.iter().any(|p| p.id == profile_id) {
            return Err(AppError::new("AI_PROFILE_NOT_FOUND", "模型配置不存在"));
        }
        let trimmed = key.trim();
        if trimmed.is_empty() {
            return Err(AppError::new("AI_KEY_EMPTY", "API Key 不能为空"));
        }
        CredentialService::save(&key_account(profile_id), trimmed)?;
        Ok(Self::config_state(config))
    }

    pub fn clear_key(config: &ConfigService, profile_id: &str) -> AppResult<AiConfigState> {
        CredentialService::delete(&key_account(profile_id))?;
        Ok(Self::config_state(config))
    }

    /// Lists the models a profile exposes, so the user does not have to type
    /// model ids by hand.
    pub async fn list_models(&self, profile: &AiProfile) -> AppResult<Vec<String>> {
        let kind = AiProviderKind::parse(&profile.format)?;
        let base_url = profile.base_url.trim().trim_end_matches('/');
        if base_url.is_empty() {
            return Err(AppError::new("AI_PROFILE_INVALID", "请先填写 API 地址"));
        }

        let key = if kind.requires_key() {
            let stored = CredentialService::load(&key_account(&profile.id))?;
            // Failing here beats sending an anonymous request: the provider
            // answers 401 and the user is told their key is wrong when in fact
            // none was ever saved.
            if stored.is_none() {
                return Err(AppError::new(
                    "AI_NOT_CONFIGURED",
                    format!("模型「{}」尚未填写 API Key", profile.name),
                ));
            }
            stored
        } else {
            None
        };

        match kind {
            AiProviderKind::Ollama => {
                let url = format!("{base_url}/api/tags");
                let response = self.client.get(&url).send().await?;
                let status = response.status();
                if !status.is_success() {
                    let text = response.text().await.unwrap_or_default();
                    return Err(provider::http_error(status, &text));
                }
                let value: serde_json::Value = response.json().await?;
                let models = value
                    .get("models")
                    .and_then(|m| m.as_array())
                    .map(|items| {
                        items
                            .iter()
                            .filter_map(|item| item.get("name").and_then(|n| n.as_str()))
                            .map(str::to_string)
                            .collect::<Vec<_>>()
                    })
                    .unwrap_or_default();
                Ok(models)
            }
            AiProviderKind::OpenAi => {
                let url = format!("{base_url}/models");
                let mut request = self.client.get(&url);
                if let Some(key) = key.as_deref() {
                    request = request.bearer_auth(key);
                }
                let response = request.send().await?;
                let status = response.status();
                if !status.is_success() {
                    let text = response.text().await.unwrap_or_default();
                    return Err(provider::http_error(status, &text));
                }
                let value: serde_json::Value = response.json().await?;
                let mut models = value
                    .get("data")
                    .and_then(|d| d.as_array())
                    .map(|items| {
                        items
                            .iter()
                            .filter_map(|item| item.get("id").and_then(|i| i.as_str()))
                            .map(str::to_string)
                            .collect::<Vec<_>>()
                    })
                    .unwrap_or_default();
                models.sort();
                Ok(models)
            }
            AiProviderKind::Anthropic => {
                // Anthropic has no public model-list endpoint; the documented
                // ids are returned so the picker is still useful.
                Ok(vec![
                    "claude-sonnet-4-5".into(),
                    "claude-opus-4-1".into(),
                    "claude-haiku-4-5".into(),
                ])
            }
        }
    }

    /// Sends a one-token request to verify the profile actually works.
    pub async fn test_profile(&self, profile: &AiProfile) -> AppResult<String> {
        let kind = AiProviderKind::parse(&profile.format)?;
        let model = profile
            .models
            .first()
            .cloned()
            .ok_or_else(|| AppError::new("AI_NOT_CONFIGURED", "请先添加至少一个模型"))?;

        let api_key = if kind.requires_key() {
            Some(
                CredentialService::load(&key_account(&profile.id))?
                    .ok_or_else(|| AppError::new("AI_NOT_CONFIGURED", "请先填写 API Key"))?,
            )
        } else {
            None
        };

        let config = ResolvedAiConfig {
            kind,
            base_url: profile.base_url.trim().trim_end_matches('/').to_string(),
            model,
            api_key,
        };

        let messages = vec![ChatMessage {
            role: "user".into(),
            content: "回复 OK 两个字母即可，不要输出其他内容。".into(),
        }];

        let reply = self.complete(&config, &messages).await?;
        Ok(reply.trim().chars().take(40).collect())
    }

    pub async fn stream(
        &self,
        config: &ResolvedAiConfig,
        messages: &[ChatMessage],
        cancel: &Arc<AtomicBool>,
        sink: &mut StreamSink<'_>,
    ) -> AppResult<()> {
        match config.kind {
            AiProviderKind::OpenAi => {
                openai::stream(&self.client, config, messages, cancel, sink).await
            }
            AiProviderKind::Anthropic => {
                anthropic::stream(&self.client, config, messages, cancel, sink).await
            }
            AiProviderKind::Ollama => {
                ollama::stream(&self.client, config, messages, cancel, sink).await
            }
        }
    }

    pub async fn complete(
        &self,
        config: &ResolvedAiConfig,
        messages: &[ChatMessage],
    ) -> AppResult<String> {
        match config.kind {
            AiProviderKind::OpenAi => openai::complete(&self.client, config, messages).await,
            AiProviderKind::Anthropic => anthropic::complete(&self.client, config, messages).await,
            AiProviderKind::Ollama => ollama::complete(&self.client, config, messages).await,
        }
    }
}
