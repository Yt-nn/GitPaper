use crate::error::{AppError, AppResult};

const SERVICE: &str = "GitPaper";
/// Key used by versions that only supported GitHub. Kept so an existing login
/// survives the upgrade to multi-account storage.
const LEGACY_GITHUB_ACCOUNT: &str = "github-oauth-token";

/// Stores OAuth secrets in the Windows Credential Manager.
///
/// Tokens are never written to a JSON config file, never logged and never
/// returned to the frontend.
pub struct CredentialService;

impl CredentialService {
    fn entry(account: &str) -> AppResult<keyring::Entry> {
        keyring::Entry::new(SERVICE, account)
            .map_err(|e| AppError::new("CREDENTIAL_ERROR", format!("无法访问系统凭据存储: {e}")))
    }

    pub fn token_key(provider: &str, login: &str) -> String {
        format!("oauth-token:{provider}:{login}")
    }

    pub fn refresh_key(provider: &str, login: &str) -> String {
        format!("oauth-refresh:{provider}:{login}")
    }

    pub fn save(account: &str, value: &str) -> AppResult<()> {
        Self::entry(account)?
            .set_password(value)
            .map_err(|e| AppError::new("CREDENTIAL_ERROR", format!("保存凭据失败: {e}")))
    }

    pub fn load(account: &str) -> AppResult<Option<String>> {
        match Self::entry(account)?.get_password() {
            Ok(value) if !value.is_empty() => Ok(Some(value)),
            Ok(_) => Ok(None),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(AppError::new(
                "CREDENTIAL_ERROR",
                format!("读取凭据失败: {e}"),
            )),
        }
    }

    pub fn delete(account: &str) -> AppResult<()> {
        match Self::entry(account)?.delete_credential() {
            Ok(()) => Ok(()),
            Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(AppError::new(
                "CREDENTIAL_ERROR",
                format!("删除凭据失败: {e}"),
            )),
        }
    }

    /// Reads the token stored by the single-account (GitHub-only) version.
    pub fn legacy_github_token() -> Option<String> {
        Self::load(LEGACY_GITHUB_ACCOUNT).ok().flatten()
    }

    pub fn delete_legacy_github_token() -> AppResult<()> {
        Self::delete(LEGACY_GITHUB_ACCOUNT)
    }
}
