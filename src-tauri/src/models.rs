use serde::{Deserialize, Serialize};


// Accounts / providers


#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ProviderId {
    GitHub,
    Gitee,
}

impl ProviderId {
    pub fn as_str(self) -> &'static str {
        match self {
            ProviderId::GitHub => "github",
            ProviderId::Gitee => "gitee",
        }
    }

    pub fn display_name(self) -> &'static str {
        match self {
            ProviderId::GitHub => "GitHub",
            ProviderId::Gitee => "Gitee",
        }
    }

    pub fn from_host(host: &str) -> Option<Self> {
        let host = host.to_ascii_lowercase();
        if host == "github.com" || host.ends_with(".github.com") {
            Some(ProviderId::GitHub)
        } else if host == "gitee.com" || host.ends_with(".gitee.com") {
            Some(ProviderId::Gitee)
        } else {
            None
        }
    }
}

impl std::str::FromStr for ProviderId {
    type Err = ();

    fn from_str(value: &str) -> Result<Self, Self::Err> {
        match value.trim().to_ascii_lowercase().as_str() {
            "github" => Ok(ProviderId::GitHub),
            "gitee" => Ok(ProviderId::Gitee),
            _ => Err(()),
        }
    }
}

/// Tokens are kept in the Windows Credential Manager, never in this struct.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub provider: ProviderId,
    pub login: String,
    pub id: u64,
    pub name: Option<String>,
    pub avatar_url: String,
    pub html_url: String,
    pub scopes: Vec<String>,
}


#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderCapability {
    pub provider: ProviderId,
    /// GitHub: GCM is installed. Gitee: personal tokens are always accepted.
    pub client_id_configured: bool,
    /// GitHub: GCM can open its own authorization dialog.
    pub browser_flow: bool,
    /// Unused now that device flow was removed; kept for wire compatibility.
    pub device_flow: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RepositorySummary {
    pub id: u64,
    pub provider: ProviderId,
    pub name: String,
    pub full_name: String,
    pub owner: String,
    pub private: bool,
    pub default_branch: String,
    pub description: Option<String>,
    pub updated_at: Option<String>,
    pub clone_url: String,
    pub html_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RepositoryPage {
    pub items: Vec<RepositorySummary>,
    pub page: u32,
    pub per_page: u32,
    pub has_more: bool,
    pub total_count: Option<u32>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateRepositoryRequest {
    pub name: String,
    pub description: Option<String>,
    pub private: bool,
    pub auto_init: bool,
    pub gitignore_template: Option<String>,
    pub license_template: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthState {
    pub authenticated: bool,
    pub active_provider: Option<ProviderId>,
    pub account: Option<Account>,
    pub accounts: Vec<Account>,
    /// True when the last validation failed because the network is unavailable.
    /// Cached accounts are intentionally kept so offline editing still works.
    pub offline: bool,
    pub error: Option<String>,
}

impl AuthState {
    pub fn empty() -> Self {
        Self {
            authenticated: false,
            active_provider: None,
            account: None,
            accounts: Vec::new(),
            offline: false,
            error: None,
        }
    }
}


// Workspace / files


#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileNode {
    pub name: String,
    /// Path relative to the repository root, always using `/` separators.
    pub path: String,
    pub is_dir: bool,
    pub size: u64,
    pub children: Option<Vec<FileNode>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceInfo {
    pub root: String,
    pub name: String,
    pub is_git_repo: bool,
    pub current_branch: Option<String>,
    pub remote_url: Option<String>,
    pub has_uncommitted_changes: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MarkdownDocument {
    pub path: String,
    pub content: String,
    pub modified_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentWorkspace {
    pub root: String,
    pub name: String,
    pub last_opened: i64,
}


// Git


#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum GitFileStatusKind {
    Added,
    Modified,
    Deleted,
    Renamed,
    Untracked,
    Conflicted,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitFileStatus {
    pub path: String,
    /// Backwards-compatible primary old path (HEAD side for staged renames).
    pub old_path: Option<String>,
    /// Every path this rename came from. A file can be staged as A→B and then
    /// renamed again in the worktree to C, in which case both A and B must be
    /// removed/restored.
    #[serde(default)]
    pub old_paths: Vec<String>,
    pub status: GitFileStatusKind,
    pub staged: bool,
    /// Working tree changes that are not represented in the index (yet).
    pub unstaged: bool,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum GitSyncState {
    Clean,
    Modified,
    Ahead,
    Behind,
    Diverged,
    Conflict,
    Syncing,
    Error,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitStatus {
    pub branch: Option<String>,
    pub upstream: Option<String>,
    pub ahead: usize,
    pub behind: usize,
    pub files: Vec<GitFileStatus>,
    pub state: GitSyncState,
    pub has_conflicts: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitRequest {
    pub message: String,
    pub paths: Vec<String>,
    pub stage_all: bool,
    /// Review checks the user explicitly dismissed as false positives.
    #[serde(default)]
    pub ignored_review_keys: Vec<String>,
    /// Filled by the backend from the connected account when Git has no
    /// configured identity. Kept optional so existing callers stay valid.
    #[serde(default)]
    pub author_name: Option<String>,
    #[serde(default)]
    pub author_email: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitResult {
    pub commit_id: String,
    pub summary: String,
    pub files_committed: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PushResult {
    pub pushed: bool,
    pub message: String,
    pub ahead: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PublishResult {
    pub commit: Option<CommitResult>,
    pub push: PushResult,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PullResult {
    pub updated: bool,
    pub fast_forward: bool,
    pub conflicts: Vec<String>,
    pub message: String,
}

/// Three sides of a conflicted file, read from the index stages.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConflictSides {
    pub path: String,
    pub ours: String,
    pub theirs: String,
    pub base: String,
    pub is_markdown: bool,
    /// True when the file is binary / not valid UTF-8.
    pub is_binary: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BranchInfo {
    pub name: String,
    pub is_current: bool,
    pub is_remote: bool,
    pub upstream: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloneRequest {
    pub url: String,
    pub target_dir: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloneProgress {
    pub received_objects: usize,
    pub total_objects: usize,
    pub received_bytes: usize,
    pub indexed_objects: usize,
    pub total_deltas: usize,
    pub indexed_deltas: usize,
    pub phase: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffHunk {
    pub header: String,
    pub lines: Vec<DiffLine>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffLine {
    pub origin: String,
    pub content: String,
    pub old_lineno: Option<u32>,
    pub new_lineno: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileDiff {
    pub path: String,
    pub old_path: Option<String>,
    pub is_binary: bool,
    pub hunks: Vec<DiffHunk>,
}

/// One file touched by a commit, used to expand a history entry in the UI.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitFileChange {
    pub path: String,
    pub old_path: Option<String>,
    pub status: GitFileStatusKind,
    pub additions: usize,
    pub deletions: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitEntry {
    pub id: String,
    pub short_id: String,
    pub summary: String,
    pub author: String,
    pub timestamp: i64,
    /// True when this commit exists locally but not on the upstream branch.
    pub unpushed: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitHistory {
    pub entries: Vec<CommitEntry>,
    pub unpushed_count: usize,
}

/// A record of a Git operation performed in this session, shown in the UI so
/// the user can see what was pushed and when.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitOperationRecord {
    pub id: String,
    pub kind: String,
    pub success: bool,
    pub message: String,
    pub detail: Option<String>,
    pub timestamp: i64,
}


// Settings


#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    pub theme: String,
    pub show_all_files: bool,
    pub auto_save_delay_ms: u64,
    pub last_workspace: Option<String>,
    pub editor_max_width: u32,
    /// Body font size in the WYSIWYG editor (px).
    #[serde(default = "default_editor_font_size")]
    pub editor_font_size: u32,
    /// Browser spellcheck inside the editor.
    #[serde(default)]
    pub editor_spell_check: bool,
    /// Hide chrome for immersive writing.
    #[serde(default)]
    pub focus_mode: bool,
    /// Close button hides to the tray instead of quitting.
    #[serde(default = "default_close_to_tray")]
    pub close_to_tray: bool,
    /// Typography density: `default` | `magazine` | `tech` | `compact`.
    #[serde(default = "default_editor_layout")]
    pub editor_layout: String,
    /// Where pasted images land: `repo` → `assets/images`, `alongside` → `<docDir>/assets`.
    #[serde(default = "default_asset_placement")]
    pub asset_placement: String,
    /// Last open tabs keyed by workspace root path.
    #[serde(default)]
    pub session_tabs: serde_json::Map<String, serde_json::Value>,
    /// Recently edited documents across workspaces.
    #[serde(default)]
    pub recent_documents: Vec<RecentDocument>,
    /// AI features stay off until the user explicitly turns them on, because
    /// enabling them means document text leaves the machine.
    #[serde(default)]
    pub ai_enabled: bool,
    /// Configured endpoints. Managed by the `ai_profile_*` commands, not by
    /// `settings_save`, so a settings write from the UI cannot wipe them.
    #[serde(default)]
    pub ai_profiles: Vec<AiProfile>,
    #[serde(default)]
    pub ai_active_profile: Option<String>,
    #[serde(default)]
    pub ai_active_model: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentDocument {
    pub root: String,
    pub path: String,
    pub title: String,
    pub at: i64,
}

fn default_editor_font_size() -> u32 {
    16
}

fn default_editor_layout() -> String {
    "tech".into()
}

fn default_asset_placement() -> String {
    "repo".into()
}

fn default_close_to_tray() -> bool {
    true
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            theme: "system".into(),
            show_all_files: false,
            auto_save_delay_ms: 500,
            last_workspace: None,
            editor_max_width: 760,
            editor_font_size: default_editor_font_size(),
            editor_spell_check: false,
            focus_mode: false,
            close_to_tray: default_close_to_tray(),
            editor_layout: default_editor_layout(),
            asset_placement: default_asset_placement(),
            session_tabs: serde_json::Map::new(),
            recent_documents: Vec::new(),
            ai_enabled: false,
            ai_profiles: Vec::new(),
            ai_active_profile: None,
            ai_active_model: None,
        }
    }
}


// AI


/// One configured AI endpoint.
///
/// Users can keep several side by side — a local Ollama plus one or more custom
/// OpenAI/Anthropic-compatible services — and switch the active model freely.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiProfile {
    pub id: String,
    pub name: String,
    /// Wire format: `openai` | `anthropic` | `ollama`.
    pub format: String,
    pub base_url: String,
    #[serde(default)]
    pub models: Vec<String>,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

fn default_true() -> bool {
    true
}

/// A profile plus its credential state. The key itself never leaves the backend.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiProfileView {
    pub id: String,
    pub name: String,
    pub format: String,
    pub base_url: String,
    pub models: Vec<String>,
    pub enabled: bool,
    pub requires_key: bool,
    pub has_key: bool,
    pub key_hint: Option<String>,
}

/// Everything the settings page and the model switcher need in one payload.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiConfigState {
    pub enabled: bool,
    pub profiles: Vec<AiProfileView>,
    pub active_profile_id: Option<String>,
    pub active_model: Option<String>,
}

/// Wire formats offered in the "API 格式" dropdown.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiFormatInfo {
    pub id: String,
    pub label: String,
    pub default_base_url: String,
    pub requires_key: bool,
}

/// One selection action request. Context is assembled on the frontend because
/// only the editor knows the selection offsets.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiSelectionRequest {
    pub request_id: String,
    /// `polish` | `rewrite` | `continue` | `translate` | `summarize`
    pub scene: String,
    pub selection: String,
    #[serde(default)]
    pub context_before: String,
    #[serde(default)]
    pub context_after: String,
    #[serde(default)]
    pub document_title: String,
    #[serde(default)]
    pub headings: Vec<String>,
    /// Free-form extra instruction typed by the user, if any.
    #[serde(default)]
    pub instruction: Option<String>,
}

/// Commit message generation request. The diff is read on the backend so the
/// frontend never has to hold a full repository diff in memory.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiCommitMessageRequest {
    /// Repository-relative paths to include; empty means every changed file.
    #[serde(default)]
    pub paths: Vec<String>,
}

/// Account metadata persisted in `config/accounts.json`. Tokens are stored
/// separately in the credential manager.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredAccount {
    pub provider: ProviderId,
    pub login: String,
    pub id: u64,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub avatar_url: String,
    #[serde(default)]
    pub html_url: String,
    #[serde(default)]
    pub scopes: Vec<String>,
    /// Unix timestamp (seconds) when the access token expires, if known.
    #[serde(default)]
    pub expires_at: Option<i64>,
    #[serde(default)]
    pub has_refresh_token: bool,
}

impl StoredAccount {
    pub fn to_account(&self) -> Account {
        Account {
            provider: self.provider,
            login: self.login.clone(),
            id: self.id,
            name: self.name.clone(),
            avatar_url: self.avatar_url.clone(),
            html_url: self.html_url.clone(),
            scopes: self.scopes.clone(),
        }
    }
}


// Repository index


/// One heading in a Markdown document.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IndexSection {
    pub level: u8,
    pub title: String,
    /// 1-based line number of the heading.
    pub line: usize,
    /// GitHub-style anchor slug.
    pub anchor: String,
}

/// One link or image reference found in a document.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IndexLink {
    pub target: String,
    /// `link` or `image`.
    pub kind: String,
    /// Link label, or the alt text for an image. Empty when omitted.
    #[serde(default)]
    pub text: String,
    pub line: usize,
}

/// Parsed metadata for one Markdown file.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocIndex {
    pub path: String,
    pub title: Option<String>,
    pub sections: Vec<IndexSection>,
    pub links: Vec<IndexLink>,
    pub code_langs: Vec<String>,
    pub has_front_matter: bool,
    pub words: usize,
    pub modified_at: i64,
    pub size: u64,
    /// Reminders extracted from unchecked task list items.
    #[serde(default)]
    pub reminders: Vec<DocReminder>,
    /// Plain source kept for search only; never sent to the frontend.
    #[serde(skip)]
    pub text: String,
}

/// One reminder extracted from an unchecked GFM task item.
///
/// The source of truth is the document text (`- [ ] 交稿 @提醒(2026-12-05 09:00)`).
/// This struct is just the parsed view used by the reminder queue.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocReminder {
    pub path: String,
    /// 1-based line number, used to jump from the reminder list to the document.
    pub line: usize,
    pub text: String,
    /// Unix timestamp in seconds, computed in the local timezone.
    pub due_at: i64,
    /// Normalized `YYYY-MM-DD HH:mm`, kept for display and stable ids.
    pub due_text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoIndexStatus {
    pub docs: usize,
    pub sections: usize,
    pub links: usize,
    pub built_at: i64,
}

/// One search result from the repository index.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IndexHit {
    pub path: String,
    pub title: Option<String>,
    pub section: Option<String>,
    pub line: Option<usize>,
    pub snippet: String,
    pub score: i32,
}


// Publish review


/// How one heading section changed between HEAD and the working tree.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SectionChange {
    pub key: String,
    pub label: String,
    /// `added` | `removed` | `modified` | `unchanged`
    pub status: String,
    pub additions: usize,
    pub deletions: usize,
    pub preview: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileReview {
    pub path: String,
    /// `added` | `modified` | `deleted` | `renamed` | `untracked`
    pub status: String,
    pub sections: Vec<SectionChange>,
    pub additions: usize,
    pub deletions: usize,
    pub is_markdown: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewIssue {
    pub id: String,
    /// `error` | `warning` | `info`
    pub severity: String,
    /// `broken_link` | `broken_anchor` | `secret` | `large_deletion`
    /// | `heading_jump` | `duplicate_heading` | `front_matter`
    pub kind: String,
    pub path: String,
    pub line: Option<usize>,
    pub message: String,
    pub detail: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewSummary {
    pub files: usize,
    pub additions: usize,
    pub deletions: usize,
    pub sections_added: usize,
    pub sections_removed: usize,
    pub sections_modified: usize,
    pub errors: usize,
    pub warnings: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PublishReview {
    pub files: Vec<FileReview>,
    pub issues: Vec<ReviewIssue>,
    pub summary: ReviewSummary,
}


// Document health


/// One document's health result.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocHealth {
    pub path: String,
    pub title: Option<String>,
    /// 0–100. Starts at 100 and loses points per issue, weighted by severity.
    pub score: u32,
    pub errors: usize,
    pub warnings: usize,
    pub words: usize,
    /// Estimated reading time in minutes, at 300 words per minute.
    pub reading_minutes: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HealthReport {
    pub docs: Vec<DocHealth>,
    pub issues: Vec<ReviewIssue>,
    /// Repository-wide score: the mean of per-document scores.
    pub score: u32,
    pub errors: usize,
    pub warnings: usize,
    pub docs_count: usize,
    pub built_at: i64,
    /// False while the Markdown index is still being built. Health data
    /// (especially orphan assets) is incomplete in that state and destructive
    /// actions must stay disabled.
    #[serde(default)]
    pub index_ready: bool,
}

/// A safe, mechanical fix the user can apply without reviewing prose.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HealthFix {
    pub id: String,
    pub path: String,
    pub kind: String,
    pub label: String,
    /// Full file content after the fix. The UI shows a diff before applying.
    pub content: String,
    pub changed_lines: usize,
    /// File mtime when the fix was generated, used as an optimistic lock so a
    /// concurrently edited file is never overwritten silently.
    #[serde(default)]
    pub modified_at: Option<i64>,
}


// Repository Q&A


/// One retrieved section, shown as a source under an answer.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QaSource {
    pub path: String,
    pub title: Option<String>,
    pub section: Option<String>,
    pub line: usize,
    /// Short excerpt so the user can judge relevance without opening the file.
    pub excerpt: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoQuestionRequest {
    pub request_id: String,
    pub question: String,
}


// Document reminders


/// A document reminder plus its local notification state, sent to the UI.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReminderView {
    pub id: String,
    pub repo_root: String,
    pub path: String,
    pub line: usize,
    pub text: String,
    pub due_at: i64,
    pub due_text: String,
    /// `upcoming` | `due` | `snoozed` | `dismissed`
    pub status: String,
    pub notified_at: Option<i64>,
    pub snoozed_until: Option<i64>,
    pub dismissed_at: Option<i64>,
    /// True when the reminder was archived as expired instead of being
    /// ignored by the user.
    #[serde(default)]
    pub auto_dismissed: bool,
}
