use crate::error::AppResult;
use crate::models::{Account, ProviderId, StoredAccount};
use crate::services::config::ConfigService;
use crate::services::credentials::CredentialService;
use crate::services::token::TokenSet;

/// Joins account metadata (JSON) with secrets (credential manager).
pub struct AccountService;

impl AccountService {
    pub fn load_all(config: &ConfigService) -> Vec<Account> {
        config
            .accounts()
            .into_iter()
            .map(|stored| stored.to_account())
            .collect()
    }

    pub fn active_provider(config: &ConfigService) -> Option<ProviderId> {
        config.active_provider()
    }

    pub fn account(config: &ConfigService, provider: ProviderId) -> Option<StoredAccount> {
        config
            .accounts()
            .into_iter()
            .find(|item| item.provider == provider)
    }

    pub fn token(provider: ProviderId, login: &str) -> AppResult<Option<String>> {
        CredentialService::load(&CredentialService::token_key(provider.as_str(), login))
    }

    pub fn refresh_token(provider: ProviderId, login: &str) -> AppResult<Option<String>> {
        CredentialService::load(&CredentialService::refresh_key(provider.as_str(), login))
    }

    /// Persists a freshly exchanged token set together with the account it
    /// belongs to. Tokens go to the credential manager, metadata to JSON.
    pub fn save_session(
        config: &ConfigService,
        account: Account,
        tokens: &TokenSet,
        requested_scopes: &str,
    ) -> AppResult<Account> {
        // Signing in as a different user replaces the provider's account;
        // remove the previous credentials so they are not left behind.
        if let Some(previous) = config
            .accounts()
            .into_iter()
            .find(|item| item.provider == account.provider)
        {
            if !previous.login.eq_ignore_ascii_case(&account.login) {
                let _ = CredentialService::delete(&CredentialService::token_key(
                    account.provider.as_str(),
                    &previous.login,
                ));
                let _ = CredentialService::delete(&CredentialService::refresh_key(
                    account.provider.as_str(),
                    &previous.login,
                ));
            }
        }

        let token_key = CredentialService::token_key(account.provider.as_str(), &account.login);
        CredentialService::save(&token_key, &tokens.access_token)?;

        let refresh_key = CredentialService::refresh_key(account.provider.as_str(), &account.login);
        match tokens.refresh_token.as_deref().filter(|t| !t.is_empty()) {
            Some(refresh) => CredentialService::save(&refresh_key, refresh)?,
            None => CredentialService::delete(&refresh_key)?,
        }

        let scopes = if account.scopes.is_empty() {
            requested_scopes
                .split_whitespace()
                .map(str::to_string)
                .collect()
        } else {
            account.scopes.clone()
        };

        let stored = StoredAccount {
            provider: account.provider,
            login: account.login.clone(),
            id: account.id,
            name: account.name.clone(),
            avatar_url: account.avatar_url.clone(),
            html_url: account.html_url.clone(),
            scopes: scopes.clone(),
            expires_at: tokens.expires_at(),
            has_refresh_token: tokens
                .refresh_token
                .as_deref()
                .map(|t| !t.is_empty())
                .unwrap_or(false),
        };
        config.upsert_account(stored)?;

        Ok(Account { scopes, ..account })
    }

    /// Updates metadata for an account whose token was refreshed.
    pub fn update_after_refresh(
        config: &ConfigService,
        provider: ProviderId,
        login: &str,
        tokens: &TokenSet,
    ) -> AppResult<()> {
        let token_key = CredentialService::token_key(provider.as_str(), login);
        CredentialService::save(&token_key, &tokens.access_token)?;

        let refresh_key = CredentialService::refresh_key(provider.as_str(), login);
        let has_refresh = match tokens.refresh_token.as_deref().filter(|t| !t.is_empty()) {
            Some(refresh) => {
                CredentialService::save(&refresh_key, refresh)?;
                true
            }
            None => CredentialService::load(&refresh_key)?.is_some(),
        };

        config.update_account_tokens(provider, login, tokens.expires_at(), has_refresh)
    }

    pub fn remove(config: &ConfigService, provider: ProviderId, login: &str) -> AppResult<()> {
        CredentialService::delete(&CredentialService::token_key(provider.as_str(), login))?;
        CredentialService::delete(&CredentialService::refresh_key(provider.as_str(), login))?;
        config.remove_account(provider, login)
    }
}
