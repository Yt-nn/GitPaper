use serde::{Deserialize, Serialize};

/// A credential set for one account.
///
/// GitHub tokens come from Git Credential Manager and Gitee tokens are
/// personal access tokens, so neither flow produces a refresh token. The
/// optional fields are kept because the credential store and account metadata
/// still record expiry when a provider reports one.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TokenSet {
    #[serde(alias = "accessToken")]
    pub access_token: String,
    #[serde(default, alias = "refreshToken")]
    pub refresh_token: Option<String>,
    #[serde(default, alias = "expiresIn")]
    pub expires_in: Option<u64>,
    #[serde(default)]
    pub scope: Option<String>,
    #[serde(default, alias = "tokenType")]
    pub token_type: Option<String>,
}

impl TokenSet {
    pub fn expires_at(&self) -> Option<i64> {
        self.expires_in.map(|seconds| {
            chrono::Utc::now()
                .timestamp()
                .saturating_add(seconds as i64)
        })
    }
}
