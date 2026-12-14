use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};
use crate::models::{AppSettings, ProviderId, RecentWorkspace, StoredAccount};

/// Owns the application data directory layout:
///
/// ```text
/// GitPaper/
///   config/settings.json
///   config/recent-workspaces.json
///   config/accounts.json
///   config/review-ignored.json
///   cache/
///   logs/
/// ```
pub struct ConfigService {
    base: PathBuf,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
struct RecentWorkspacesFile {
    items: Vec<RecentWorkspace>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
struct AccountsFile {
    #[serde(default)]
    items: Vec<StoredAccount>,
    #[serde(default)]
    active: Option<ProviderId>,
}

impl ConfigService {
    pub fn new(base: PathBuf) -> AppResult<Self> {
        let service = Self { base };
        service.ensure_dirs()?;
        Ok(service)
    }

    /// Root of the application data directory. Services that own their own
    /// file (for example the reminder queue) use this to stay inside the same
    /// layout instead of inventing a second storage location.
    pub fn data_dir(&self) -> &Path {
        &self.base
    }

    fn ensure_dirs(&self) -> AppResult<()> {
        for dir in ["config", "cache", "logs"] {
            std::fs::create_dir_all(self.base.join(dir))?;
        }
        Ok(())
    }

    fn settings_path(&self) -> PathBuf {
        self.base.join("config").join("settings.json")
    }

    fn recent_path(&self) -> PathBuf {
        self.base.join("config").join("recent-workspaces.json")
    }

    fn accounts_path(&self) -> PathBuf {
        self.base.join("config").join("accounts.json")
    }

    pub fn load_settings(&self) -> AppSettings {
        read_json(&self.settings_path()).unwrap_or_default()
    }

    pub fn save_settings(&self, settings: &AppSettings) -> AppResult<()> {
        write_json(&self.settings_path(), settings)
    }

    fn review_ignored_path(&self) -> PathBuf {
        self.base.join("config").join("review-ignored.json")
    }

    /// Publish-review checks the user dismissed, keyed by workspace root. This
    /// lives outside `settings.json` so settings writes cannot drop them.
    pub fn load_review_ignored(&self, root: &str) -> Vec<String> {
        use std::collections::HashMap;
        read_json::<HashMap<String, Vec<String>>>(&self.review_ignored_path())
            .and_then(|map| map.get(root).cloned())
            .unwrap_or_default()
    }

    pub fn save_review_ignored(&self, root: &str, keys: &[String]) -> AppResult<()> {
        use std::collections::HashMap;
        let mut map = read_json::<HashMap<String, Vec<String>>>(&self.review_ignored_path())
            .unwrap_or_default();
        if keys.is_empty() {
            map.remove(root);
        } else {
            map.insert(root.to_string(), keys.to_vec());
        }
        write_json(&self.review_ignored_path(), &map)
    }

    pub fn recent_workspaces(&self) -> Vec<RecentWorkspace> {
        read_json::<RecentWorkspacesFile>(&self.recent_path())
            .map(|f| f.items)
            .unwrap_or_default()
    }

    pub fn touch_recent_workspace(&self, root: &Path) -> AppResult<()> {
        let mut file = read_json::<RecentWorkspacesFile>(&self.recent_path()).unwrap_or_default();
        let root_str = root.to_string_lossy().to_string();
        let name = root
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| root_str.clone());

        file.items.retain(|item| item.root != root_str);
        file.items.insert(
            0,
            RecentWorkspace {
                root: root_str,
                name,
                last_opened: chrono::Utc::now().timestamp(),
            },
        );
        file.items.truncate(12);
        write_json(&self.recent_path(), &file)
    }

    pub fn remove_recent_workspace(&self, root: &str) -> AppResult<()> {
        let mut file = read_json::<RecentWorkspacesFile>(&self.recent_path()).unwrap_or_default();
        file.items.retain(|item| item.root != root);
        write_json(&self.recent_path(), &file)
    }


    // Accounts (metadata only; tokens live in the credential manager)


    fn accounts_file(&self) -> AccountsFile {
        read_json::<AccountsFile>(&self.accounts_path()).unwrap_or_default()
    }

    pub fn accounts(&self) -> Vec<StoredAccount> {
        self.accounts_file().items
    }

    pub fn active_provider(&self) -> Option<ProviderId> {
        let file = self.accounts_file();
        file.active
            .or_else(|| file.items.first().map(|item| item.provider))
    }

    pub fn account(&self, provider: ProviderId, login: &str) -> Option<StoredAccount> {
        self.accounts()
            .into_iter()
            .find(|item| item.provider == provider && item.login.eq_ignore_ascii_case(login))
    }

    pub fn upsert_account(&self, account: StoredAccount) -> AppResult<()> {
        let mut file = self.accounts_file();
        let provider = account.provider;
        // One account per provider keeps the UI and credential selection
        // unambiguous: signing in again replaces the previous login.
        file.items.retain(|item| item.provider != account.provider);
        file.items.push(account);
        file.items.sort_by(|a, b| {
            (a.provider.as_str(), a.login.to_ascii_lowercase())
                .cmp(&(b.provider.as_str(), b.login.to_ascii_lowercase()))
        });
        // The account that just signed in becomes the active provider.
        file.active = Some(provider);
        write_json(&self.accounts_path(), &file)
    }

    pub fn remove_account(&self, provider: ProviderId, login: &str) -> AppResult<()> {
        let mut file = self.accounts_file();
        file.items
            .retain(|item| !(item.provider == provider && item.login.eq_ignore_ascii_case(login)));
        if file.active == Some(provider) && !file.items.iter().any(|item| item.provider == provider)
        {
            file.active = file.items.first().map(|item| item.provider);
        }
        write_json(&self.accounts_path(), &file)
    }

    pub fn set_active_provider(&self, provider: Option<ProviderId>) -> AppResult<()> {
        let mut file = self.accounts_file();
        if let Some(provider) = provider {
            if !file.items.iter().any(|item| item.provider == provider) {
                return Err(AppError::new("AUTH_REQUIRED", "该平台尚未连接账号"));
            }
        }
        file.active = provider;
        write_json(&self.accounts_path(), &file)
    }

    pub fn update_account_tokens(
        &self,
        provider: ProviderId,
        login: &str,
        expires_at: Option<i64>,
        has_refresh_token: bool,
    ) -> AppResult<()> {
        let mut file = self.accounts_file();
        for item in &mut file.items {
            if item.provider == provider && item.login.eq_ignore_ascii_case(login) {
                item.expires_at = expires_at;
                item.has_refresh_token = has_refresh_token;
            }
        }
        write_json(&self.accounts_path(), &file)
    }
}

pub(crate) fn read_json<T: for<'de> Deserialize<'de>>(path: &Path) -> Option<T> {
    let raw = std::fs::read_to_string(path).ok()?;
    serde_json::from_str(&raw).ok()
}

/// Writes JSON atomically (temp file + rename) so a crash cannot truncate the
/// existing configuration.
pub(crate) fn write_json<T: Serialize>(path: &Path, value: &T) -> AppResult<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let data = serde_json::to_vec_pretty(value)?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, &data)?;
    std::fs::rename(&tmp, path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        AppError::new("CONFIG_WRITE_FAILED", format!("写入配置失败: {e}"))
    })
}
