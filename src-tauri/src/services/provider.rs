use std::time::Duration;

use serde::Deserialize;
use serde_json::Value;

use crate::error::{AppError, AppResult};
use crate::models::{
    Account, CreateRepositoryRequest, ProviderId, RepositoryPage, RepositorySummary,
};
use crate::services::token::TokenSet;

const USER_AGENT: &str = "GitPaper/0.1.3";

const GITHUB_API: &str = "https://api.github.com";
const GITEE_API: &str = "https://gitee.com/api/v5";

/// SSH remotes authenticate with keys, not OAuth tokens.
pub fn is_ssh_remote(url: &str) -> bool {
    let trimmed = url.trim();
    trimmed.starts_with("git@")
        || trimmed.starts_with("ssh://")
        || trimmed.starts_with("git+ssh://")
}

/// Extracts the provider from an HTTPS or SSH Git remote URL.
pub fn provider_from_git_url(url: &str) -> Option<ProviderId> {
    let trimmed = url.trim();
    let host_part = if let Some(rest) = trimmed.strip_prefix("git@") {
        rest.split(':').next()?
    } else if let Some((_, rest)) = trimmed.split_once("://") {
        rest.split('/').next()?
    } else {
        return None;
    };
    let host = host_part.split('@').next_back()?.split(':').next()?;
    ProviderId::from_host(host)
}

/// REST endpoints that differ per provider. Login is handled by GCM (GitHub)
/// and a personal access token (Gitee), so only API bases are needed here.
pub struct Endpoints {
    pub api_base: &'static str,
}

pub fn endpoints(provider: ProviderId) -> Endpoints {
    match provider {
        ProviderId::GitHub => Endpoints {
            api_base: GITHUB_API,
        },
        ProviderId::Gitee => Endpoints {
            api_base: GITEE_API,
        },
    }
}

#[derive(Debug, Deserialize)]
struct ApiRepo {
    id: u64,
    name: String,
    full_name: String,
    private: bool,
    default_branch: Option<String>,
    description: Option<String>,
    updated_at: Option<String>,
    html_url: Option<String>,
    clone_url: Option<String>,
    owner: Option<ApiOwner>,
}

#[derive(Debug, Deserialize)]
struct ApiOwner {
    login: String,
}

#[derive(Debug, Deserialize)]
struct ApiUser {
    login: String,
    id: u64,
    name: Option<String>,
    avatar_url: Option<String>,
    html_url: Option<String>,
}

#[derive(Debug, Deserialize)]
struct SearchResponse {
    #[serde(default)]
    total_count: u32,
    #[serde(default)]
    items: Vec<ApiRepo>,
}

/// Small REST client for GitHub and Gitee metadata APIs.
///
/// Git transport (clone/commit/pull/push) stays in `git.rs`; this service only
/// handles identity and repository discovery.
pub struct ProviderApi {
    client: reqwest::Client,
}

impl ProviderApi {
    pub fn new() -> AppResult<Self> {
        let client = reqwest::Client::builder()
            .user_agent(USER_AGENT)
            .timeout(Duration::from_secs(30))
            .connect_timeout(Duration::from_secs(15))
            .build()?;
        Ok(Self { client })
    }

    pub fn client(&self) -> &reqwest::Client {
        &self.client
    }

    fn request(&self, provider: ProviderId, token: &str, url: &str) -> reqwest::RequestBuilder {
        let builder = self.client.get(url);
        match provider {
            ProviderId::GitHub => builder
                .header("Accept", "application/vnd.github+json")
                .header("Authorization", format!("Bearer {token}"))
                .header("X-GitHub-Api-Version", "2022-11-28"),
            ProviderId::Gitee => builder
                .header("Accept", "application/json")
                .query(&[("access_token", token)]),
        }
    }

    fn api_error(provider: ProviderId, status: reqwest::StatusCode, action: &str) -> AppError {
        let name = provider.display_name();
        match status {
            reqwest::StatusCode::UNAUTHORIZED => AppError::new(
                "TOKEN_INVALID",
                format!("{name} 访问令牌已失效，请重新连接账号"),
            ),
            reqwest::StatusCode::FORBIDDEN => AppError::new(
                "RATE_LIMITED",
                format!("{name} 请求被拒绝，可能已达到 API 频率限制，请稍后再试"),
            ),
            reqwest::StatusCode::NOT_FOUND => {
                AppError::new("REPO_NOT_FOUND", "仓库不存在或当前账号无权访问")
            }
            _ => AppError::new(
                "PROVIDER_API_ERROR",
                format!("{name} {action}失败（HTTP {status}）"),
            ),
        }
    }

    pub async fn fetch_account(&self, provider: ProviderId, token: &str) -> AppResult<Account> {
        let url = format!("{}/user", endpoints(provider).api_base);
        let resp = self.request(provider, token, &url).send().await?;

        let status = resp.status();
        if !status.is_success() {
            return Err(Self::api_error(provider, status, "获取用户信息"));
        }

        let user: ApiUser = resp.json().await.map_err(|e| {
            AppError::new(
                "PROVIDER_API_ERROR",
                format!("解析 {} 用户信息失败: {e}", provider.display_name()),
            )
        })?;

        Ok(Account {
            provider,
            login: user.login,
            id: user.id,
            name: user.name,
            avatar_url: user.avatar_url.unwrap_or_default(),
            html_url: user.html_url.unwrap_or_default(),
            scopes: Vec::new(),
        })
    }

    /// Reads the scopes GitHub reports for a token. Gitee does not expose an
    /// equivalent header, so the requested scopes are recorded at login time.
    pub async fn fetch_github_scopes(&self, token: &str) -> Vec<String> {
        let resp = self
            .client
            .get(format!("{GITHUB_API}/user"))
            .header("Accept", "application/vnd.github+json")
            .header("Authorization", format!("Bearer {token}"))
            .send()
            .await;

        match resp {
            Ok(r) => r
                .headers()
                .get("x-oauth-scopes")
                .and_then(|v| v.to_str().ok())
                .map(|s| {
                    s.split(',')
                        .map(|x| x.trim().to_string())
                        .filter(|x| !x.is_empty())
                        .collect()
                })
                .unwrap_or_default(),
            Err(_) => Vec::new(),
        }
    }

    pub async fn list_repositories(
        &self,
        provider: ProviderId,
        token: &str,
        login: &str,
        page: u32,
        per_page: u32,
        query: Option<&str>,
    ) -> AppResult<RepositoryPage> {
        let per_page = per_page.clamp(1, 100);
        let page = page.max(1);
        let query = query.map(str::trim).filter(|q| !q.is_empty());

        match provider {
            ProviderId::GitHub => {
                self.list_github_repositories(token, login, page, per_page, query)
                    .await
            }
            ProviderId::Gitee => {
                self.list_gitee_repositories(token, page, per_page, query)
                    .await
            }
        }
    }

    async fn list_github_repositories(
        &self,
        token: &str,
        login: &str,
        page: u32,
        per_page: u32,
        query: Option<&str>,
    ) -> AppResult<RepositoryPage> {
        if let Some(q) = query {
            // `user:@me` is not a documented repository-search qualifier; use
            // the authenticated login so the query returns the user's repos.
            let search_query = if login.is_empty() {
                format!("{q} in:name")
            } else {
                format!("{q} in:name user:{login}")
            };
            let resp = self
                .client
                .get(format!("{GITHUB_API}/search/repositories"))
                .query(&[
                    ("q", search_query),
                    ("page", page.to_string()),
                    ("per_page", per_page.to_string()),
                    ("sort", "updated".to_string()),
                ])
                .header("Accept", "application/vnd.github+json")
                .header("Authorization", format!("Bearer {token}"))
                .send()
                .await?;

            if !resp.status().is_success() {
                return Err(Self::api_error(
                    ProviderId::GitHub,
                    resp.status(),
                    "搜索仓库",
                ));
            }

            let search: SearchResponse = resp.json().await?;
            let items = search
                .items
                .into_iter()
                .map(|repo| map_repo(ProviderId::GitHub, repo))
                .collect();
            return Ok(RepositoryPage {
                items,
                page,
                per_page,
                has_more: (page * per_page) < search.total_count,
                total_count: Some(search.total_count),
            });
        }

        let resp = self
            .client
            .get(format!("{GITHUB_API}/user/repos"))
            .query(&[
                ("page", page.to_string()),
                ("per_page", per_page.to_string()),
                ("sort", "updated".to_string()),
                (
                    "affiliation",
                    "owner,collaborator,organization_member".to_string(),
                ),
            ])
            .header("Accept", "application/vnd.github+json")
            .header("Authorization", format!("Bearer {token}"))
            .send()
            .await?;

        let status = resp.status();
        if !status.is_success() {
            return Err(Self::api_error(ProviderId::GitHub, status, "获取仓库列表"));
        }

        let link_has_more = resp
            .headers()
            .get("link")
            .and_then(|v| v.to_str().ok())
            .map(|v| v.contains("rel=\"next\""))
            .unwrap_or(false);

        let repos: Vec<ApiRepo> = resp.json().await?;
        let has_more = link_has_more || repos.len() == per_page as usize;
        Ok(RepositoryPage {
            items: repos
                .into_iter()
                .map(|repo| map_repo(ProviderId::GitHub, repo))
                .collect(),
            page,
            per_page,
            has_more,
            total_count: None,
        })
    }

    async fn list_gitee_repositories(
        &self,
        token: &str,
        page: u32,
        per_page: u32,
        query: Option<&str>,
    ) -> AppResult<RepositoryPage> {
        let url = match query {
            Some(_) => format!("{GITEE_API}/search/repositories"),
            None => format!("{GITEE_API}/user/repos"),
        };

        let mut builder = self
            .client
            .get(&url)
            .header("Accept", "application/json")
            .query(&[
                ("access_token", token.to_string()),
                ("page", page.to_string()),
                ("per_page", per_page.to_string()),
            ]);

        if let Some(q) = query {
            builder = builder.query(&[
                ("q", q.to_string()),
                ("sort", "updated".to_string()),
                ("order", "desc".to_string()),
            ]);
        } else {
            builder = builder.query(&[
                ("sort", "updated".to_string()),
                ("direction", "desc".to_string()),
            ]);
        }

        let resp = builder.send().await?;
        let status = resp.status();
        if !status.is_success() {
            return Err(Self::api_error(ProviderId::Gitee, status, "获取仓库列表"));
        }

        let value: Value = resp.json().await.map_err(|e| {
            AppError::new(
                "PROVIDER_API_ERROR",
                format!("解析 Gitee 仓库列表失败: {e}"),
            )
        })?;

        let total_count = value
            .get("total_count")
            .and_then(Value::as_u64)
            .map(|v| v as u32);
        let raw_items = match &value {
            Value::Array(items) => items.clone(),
            Value::Object(map) => map
                .get("items")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default(),
            _ => Vec::new(),
        };

        let mut items = Vec::with_capacity(raw_items.len());
        for raw in raw_items {
            match serde_json::from_value::<ApiRepo>(raw) {
                Ok(repo) => items.push(map_repo(ProviderId::Gitee, repo)),
                Err(_) => continue,
            }
        }

        let has_more = match total_count {
            Some(total) => page * per_page < total,
            None => items.len() == per_page as usize,
        };

        Ok(RepositoryPage {
            items,
            page,
            per_page,
            has_more,
            total_count,
        })
    }

    pub async fn create_repository(
        &self,
        provider: ProviderId,
        token: &str,
        request: &CreateRepositoryRequest,
    ) -> AppResult<RepositorySummary> {
        let name = request.name.trim();
        if name.is_empty() {
            return Err(AppError::new("INVALID_REPO_NAME", "仓库名称不能为空"));
        }

        let resp = match provider {
            ProviderId::GitHub => {
                let mut body = serde_json::json!({
                    "name": name,
                    "private": request.private,
                    "auto_init": request.auto_init,
                });
                if let Some(desc) = request
                    .description
                    .as_ref()
                    .map(|d| d.trim())
                    .filter(|d| !d.is_empty())
                {
                    body["description"] = Value::String(desc.to_string());
                }
                if let Some(tpl) = request
                    .gitignore_template
                    .as_ref()
                    .filter(|t| !t.is_empty())
                {
                    body["gitignore_template"] = Value::String(tpl.clone());
                }
                if let Some(tpl) = request.license_template.as_ref().filter(|t| !t.is_empty()) {
                    body["license_template"] = Value::String(tpl.clone());
                }
                self.client
                    .post(format!("{GITHUB_API}/user/repos"))
                    .header("Accept", "application/vnd.github+json")
                    .header("Authorization", format!("Bearer {token}"))
                    .json(&body)
                    .send()
                    .await?
            }
            ProviderId::Gitee => {
                let mut form = vec![
                    ("access_token", token.to_string()),
                    ("name", name.to_string()),
                    ("private", request.private.to_string()),
                    ("auto_init", request.auto_init.to_string()),
                ];
                if let Some(desc) = request
                    .description
                    .as_ref()
                    .map(|d| d.trim())
                    .filter(|d| !d.is_empty())
                {
                    form.push(("description", desc.to_string()));
                }
                self.client
                    .post(format!("{GITEE_API}/user/repos"))
                    .header("Accept", "application/json")
                    .form(&form)
                    .send()
                    .await?
            }
        };

        let status = resp.status();
        if status == reqwest::StatusCode::UNPROCESSABLE_ENTITY {
            return Err(AppError::new(
                "REPO_CREATE_FAILED",
                "创建仓库失败：名称可能已存在或格式不合法",
            ));
        }
        if !status.is_success() {
            return Err(Self::api_error(provider, status, "创建仓库"));
        }

        let repo: ApiRepo = resp.json().await?;
        Ok(map_repo(provider, repo))
    }

    pub async fn list_branches(
        &self,
        provider: ProviderId,
        token: &str,
        owner: &str,
        repo: &str,
    ) -> AppResult<Vec<String>> {
        #[derive(Deserialize)]
        struct Branch {
            name: String,
        }

        let url = format!("{}/{owner}/{repo}/branches", endpoints(provider).api_base);
        let resp = self
            .request(provider, token, &url)
            .query(&[("per_page", "100")])
            .send()
            .await?;

        let status = resp.status();
        if !status.is_success() {
            return Err(Self::api_error(provider, status, "获取分支列表"));
        }

        let branches: Vec<Branch> = resp.json().await?;
        Ok(branches.into_iter().map(|b| b.name).collect())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_provider_only_for_known_hosts() {
        assert_eq!(
            provider_from_git_url("https://github.com/acme/docs.git"),
            Some(ProviderId::GitHub)
        );
        assert_eq!(
            provider_from_git_url("git@gitee.com:acme/docs.git"),
            Some(ProviderId::Gitee)
        );
        assert_eq!(
            provider_from_git_url("ssh://git@github.com/acme/docs.git"),
            Some(ProviderId::GitHub)
        );
        assert_eq!(
            provider_from_git_url("https://user:token@github.com/acme/docs.git"),
            Some(ProviderId::GitHub)
        );
        // Unknown hosts must not receive a provider token.
        assert_eq!(
            provider_from_git_url("https://gitlab.com/acme/docs.git"),
            None
        );
        assert_eq!(provider_from_git_url("git@example.com:acme/docs.git"), None);
    }
}

fn map_repo(provider: ProviderId, repo: ApiRepo) -> RepositorySummary {
    let owner = repo.owner.map(|o| o.login).unwrap_or_else(|| {
        repo.full_name
            .split('/')
            .next()
            .unwrap_or_default()
            .to_string()
    });

    let clone_url = repo.clone_url.unwrap_or_else(|| match provider {
        ProviderId::GitHub => format!("https://github.com/{}.git", repo.full_name),
        ProviderId::Gitee => format!("https://gitee.com/{}.git", repo.full_name),
    });

    let html_url = repo.html_url.unwrap_or_else(|| match provider {
        ProviderId::GitHub => format!("https://github.com/{}", repo.full_name),
        ProviderId::Gitee => format!("https://gitee.com/{}", repo.full_name),
    });

    RepositorySummary {
        id: repo.id,
        provider,
        name: repo.name,
        full_name: repo.full_name,
        owner,
        private: repo.private,
        default_branch: repo.default_branch.unwrap_or_else(|| "main".into()),
        description: repo.description,
        updated_at: repo.updated_at,
        clone_url,
        html_url,
    }
}
