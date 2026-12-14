use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use git2::{
    build::CheckoutBuilder, AutotagOption, Cred, FetchOptions, Oid, PushOptions, RemoteCallbacks,
    Repository, RepositoryState, Status, StatusOptions,
};

use crate::error::{AppError, AppResult};
use crate::models::{
    BranchInfo, CloneProgress, CommitEntry, CommitFileChange, CommitHistory, CommitRequest,
    CommitResult, ConflictSides, DiffHunk, DiffLine, FileDiff, GitFileStatus, GitFileStatusKind,
    GitStatus, GitSyncState, ProviderId, PublishResult, PullResult, PushResult,
};

/// Credentials used for HTTPS Git operations.
#[derive(Clone, Default)]
pub struct GitCredentials {
    pub username: String,
    pub token: Option<String>,
}

impl GitCredentials {
    pub fn anonymous() -> Self {
        Self {
            username: "x-access-token".into(),
            token: None,
        }
    }

    /// GitHub expects the literal `x-access-token` user for OAuth tokens;
    /// Gitee accepts the account name.
    pub fn for_account(provider: ProviderId, login: &str, token: String) -> Self {
        let username = match provider {
            ProviderId::GitHub => "x-access-token".to_string(),
            ProviderId::Gitee => login.to_string(),
        };
        Self {
            username,
            token: Some(token),
        }
    }
}

pub struct GitService;

impl GitService {
    fn open(root: &Path) -> AppResult<Repository> {
        Repository::open(root).map_err(|e| {
            if e.code() == git2::ErrorCode::NotFound {
                AppError::new("NOT_A_GIT_REPO", "当前目录不是有效的 Git 仓库")
            } else {
                AppError::new("GIT_OPEN_FAILED", format!("打开 Git 仓库失败: {e}"))
            }
        })
    }

    pub fn is_repo(root: &Path) -> bool {
        Repository::open(root).is_ok()
    }


    // Status


    pub fn status(root: &Path) -> AppResult<GitStatus> {
        let repo = Self::open(root)?;
        let mut opts = StatusOptions::new();
        opts.include_untracked(true)
            .recurse_untracked_dirs(true)
            .include_ignored(false)
            .renames_head_to_index(true)
            .renames_index_to_workdir(true);

        let statuses = repo.statuses(Some(&mut opts))?;
        let mut files = Vec::new();
        let mut has_conflicts = false;

        for entry in statuses.iter() {
            let s = entry.status();
            // libgit2 reports the OLD path in `entry.path()` for a rename. The
            // new path lives in the delta, and the UI must key the tab/actions
            // on the new file while still knowing the old one.
            let renamed = s.contains(Status::INDEX_RENAMED) || s.contains(Status::WT_RENAMED);
            let entry_path = entry.path().unwrap_or_default().to_string();
            let path = if renamed {
                entry
                    .index_to_workdir()
                    .and_then(|d| d.new_file().path().map(|p| p.to_string_lossy().to_string()))
                    .or_else(|| {
                        entry
                            .head_to_index()
                            .and_then(|d| d.new_file().path().map(|p| p.to_string_lossy().to_string()))
                    })
                    .unwrap_or(entry_path)
            } else {
                entry_path
            };
            // A rename can be staged (head -> index) or still only in the
            // worktree (index -> workdir). A file can even move twice (A→B
            // staged, then B→C in the worktree), so keep every old path.
            let mut old_paths: Vec<String> = Vec::new();
            if renamed {
                if let Some(path) = entry
                    .head_to_index()
                    .and_then(|d| d.old_file().path().map(|p| p.to_string_lossy().to_string()))
                {
                    old_paths.push(path);
                }
                if let Some(path) = entry
                    .index_to_workdir()
                    .and_then(|d| d.old_file().path().map(|p| p.to_string_lossy().to_string()))
                {
                    if !old_paths.contains(&path) {
                        old_paths.push(path);
                    }
                }
            }
            old_paths.retain(|old| old != &path);
            let old_path = old_paths.first().cloned();

            if s.is_conflicted() {
                has_conflicts = true;
                files.push(GitFileStatus {
                    path,
                    old_path,
                    old_paths,
                    status: GitFileStatusKind::Conflicted,
                    staged: false,
                    unstaged: true,
                });
                continue;
            }

            let staged = s.intersects(
                Status::INDEX_NEW
                    | Status::INDEX_MODIFIED
                    | Status::INDEX_DELETED
                    | Status::INDEX_RENAMED
                    | Status::INDEX_TYPECHANGE,
            );
            let worktree = s.intersects(
                Status::WT_NEW
                    | Status::WT_MODIFIED
                    | Status::WT_DELETED
                    | Status::WT_RENAMED
                    | Status::WT_TYPECHANGE,
            );

            let kind = if s.contains(Status::INDEX_NEW) || s.contains(Status::WT_NEW) {
                GitFileStatusKind::Untracked
            } else if s.contains(Status::INDEX_DELETED) || s.contains(Status::WT_DELETED) {
                GitFileStatusKind::Deleted
            } else if s.contains(Status::INDEX_RENAMED) || s.contains(Status::WT_RENAMED) {
                GitFileStatusKind::Renamed
            } else if s.contains(Status::INDEX_NEW) {
                GitFileStatusKind::Added
            } else {
                GitFileStatusKind::Modified
            };

            // One entry per file. A file that is both staged and modified in the
            // worktree is reported once with `staged: true`, so the UI never
            // shows duplicate rows for the same path.
            files.push(GitFileStatus {
                path,
                old_path,
                old_paths,
                status: if staged && s.contains(Status::INDEX_NEW) {
                    GitFileStatusKind::Added
                } else {
                    kind
                },
                staged,
                unstaged: worktree,
            });
        }

        let branch = current_branch_name(&repo);
        let upstream = upstream_name(&repo);
        let (ahead, behind) = ahead_behind(&repo);

        let state = if has_conflicts {
            GitSyncState::Conflict
        } else if repo.state() != RepositoryState::Clean {
            GitSyncState::Conflict
        } else if ahead > 0 && behind > 0 {
            GitSyncState::Diverged
        } else if ahead > 0 {
            GitSyncState::Ahead
        } else if behind > 0 {
            GitSyncState::Behind
        } else if !files.is_empty() {
            GitSyncState::Modified
        } else {
            GitSyncState::Clean
        };

        Ok(GitStatus {
            branch,
            upstream,
            ahead,
            behind,
            files,
            state,
            has_conflicts,
        })
    }


    // Commit


    pub fn commit(root: &Path, request: &CommitRequest) -> AppResult<CommitResult> {
        let repo = Self::open(root)?;

        if request.message.trim().is_empty() {
            return Err(AppError::new("COMMIT_MESSAGE_REQUIRED", "请填写提交说明"));
        }

        let mut preserved_staged: Vec<git2::IndexEntry> = Vec::new();

        let tree_id = if request.stage_all {
            let mut index = repo.index()?;
            // `add_all` stages new and modified files; `update_all` stages
            // deletions and modifications of already-tracked files.
            index.add_all(["*"].iter(), git2::IndexAddOption::DEFAULT, None)?;
            index.update_all(["*"].iter(), None)?;
            index.write()?;
            index.write_tree()?
        } else {
            if request.paths.is_empty() {
                return Err(AppError::new("NO_FILES_SELECTED", "请至少选择一个文件"));
            }

            let status = Self::status(root)?;
            let selected: std::collections::HashSet<&str> =
                request.paths.iter().map(String::as_str).collect();

            let mut index = repo.index()?;

            // Remember staged-but-unselected entries so pathspec commits never
            // swallow them, and so we can put them back after the commit.
            for file in &status.files {
                if file.staged && !selected.contains(file.path.as_str()) {
                    if let Some(entry) = index.get_path(Path::new(&file.path), 0) {
                        preserved_staged.push(entry);
                    }
                }
            }

            // Snapshot staged versions of selected files that also have newer
            // worktree edits — those staged blobs are what the commit should use.
            let mut keep_staged: Vec<git2::IndexEntry> = Vec::new();
            for path in &request.paths {
                if let Some(file) = status.files.iter().find(|f| &f.path == path) {
                    if file.staged && file.unstaged {
                        if let Some(entry) = index.get_path(Path::new(path), 0) {
                            keep_staged.push(entry);
                        }
                    }
                }
            }

            // Reset the index to HEAD, then overlay only the selected paths.
            match repo.head().ok().and_then(|h| h.peel_to_tree().ok()) {
                Some(tree) => {
                    index.read_tree(&tree).map_err(|e| {
                        AppError::new("GIT_INDEX_FAILED", format!("读取 HEAD 树失败: {e}"))
                    })?;
                }
                None => {
                    let paths: Vec<Vec<u8>> = index.iter().map(|e| e.path.clone()).collect();
                    for raw in paths {
                        let _ =
                            index.remove_path(Path::new(std::str::from_utf8(&raw).unwrap_or("")));
                    }
                }
            }

            for entry in &keep_staged {
                let _ = index.add(entry);
            }

            for path in &request.paths {
                if keep_staged.iter().any(|e| e.path == path.as_bytes()) {
                    continue;
                }
                // Committing a rename must also drop the old path from the
                // index; otherwise Git records "new file" while keeping the old
                // one, turning a rename into a silent copy.
                if let Some(file) = status.files.iter().find(|f| &f.path == path) {
                    let mut old_paths = file.old_paths.clone();
                    if let Some(primary) = &file.old_path {
                        if !old_paths.contains(primary) {
                            old_paths.push(primary.clone());
                        }
                    }
                    for old_path in old_paths {
                        if old_path != *path {
                            let _ = index.remove_path(Path::new(&old_path));
                        }
                    }
                }
                let abs = crate::services::workspace::WorkspaceService::resolve(root, path)?;
                if abs.exists() {
                    index.add_path(Path::new(path)).map_err(|e| {
                        AppError::new("GIT_STAGE_FAILED", format!("暂存文件失败 ({path}): {e}"))
                    })?;
                } else {
                    let _ = index.remove_path(Path::new(path));
                }
            }

            index.write()?;
            index.write_tree()?
        };
        let tree = repo.find_tree(tree_id)?;

        let sig = signature(
            &repo,
            match (
                request.author_name.as_deref(),
                request.author_email.as_deref(),
            ) {
                (Some(name), Some(email)) => Some((name, email)),
                _ => None,
            },
        )?;
        let parent = match repo.head() {
            Ok(head) => {
                let commit = head.peel_to_commit()?;
                Some(commit)
            }
            Err(_) => None,
        };

        let parents: Vec<&git2::Commit> = parent.iter().collect();
        let oid = repo.commit(
            Some("HEAD"),
            &sig,
            &sig,
            request.message.trim(),
            &tree,
            &parents,
        )?;

        // Restore staged-but-unselected entries on top of the new HEAD index.
        if !preserved_staged.is_empty() {
            if let Ok(mut index) = repo.index() {
                for entry in &preserved_staged {
                    let _ = index.add(entry);
                }
                let _ = index.write();
            }
        }

        let files_committed = if request.stage_all {
            request.paths.len().max(1)
        } else {
            request.paths.len()
        };
        Ok(CommitResult {
            commit_id: oid.to_string(),
            summary: request.message.trim().to_string(),
            files_committed,
        })
    }

    /// Commit selected paths and push in one transaction for the publish UX.
    pub fn publish(
        root: &Path,
        request: &CommitRequest,
        creds: &GitCredentials,
    ) -> AppResult<PublishResult> {
        let status = Self::status(root)?;
        if status.has_conflicts || status.state == GitSyncState::Conflict {
            return Err(AppError::new(
                "CONFLICT",
                "存在合并冲突，请先解决冲突后再发布",
            ));
        }
        if status.state == GitSyncState::Behind {
            return Err(AppError::new(
                "BEHIND",
                "本地落后于远程，请先拉取更新再发布",
            ));
        }
        if status.state == GitSyncState::Diverged {
            return Err(AppError::new(
                "DIVERGED",
                "本地与远程已分叉，请先拉取并处理差异后再发布",
            ));
        }

        let mut commit = None;
        let had_paths = request.stage_all || !request.paths.is_empty();
        let has_changes = !status.files.is_empty();

        if had_paths && has_changes {
            commit = Some(Self::commit(root, request)?);
        } else if status.ahead == 0 && !has_changes {
            return Err(AppError::new("NOTHING_TO_PUBLISH", "没有可发布的本地修改"));
        }

        let push = Self::push(root, creds)?;
        Ok(PublishResult {
            commit,
            push,
            message: "已发布到远程".into(),
        })
    }

    /// Lists conflicted paths in the current merge/rebase state.
    pub fn conflict_list(root: &Path) -> AppResult<Vec<String>> {
        let status = Self::status(root)?;
        Ok(status
            .files
            .into_iter()
            .filter(|f| f.status == GitFileStatusKind::Conflicted)
            .map(|f| f.path)
            .collect())
    }

    /// Reads ancestor / ours / theirs blobs for one conflicted path.
    pub fn conflict_sides(root: &Path, path: &str) -> AppResult<ConflictSides> {
        let repo = Self::open(root)?;
        let mut index = repo.index()?;
        let (ancestor, our, their) = find_conflict_entries(&mut index, path).ok_or_else(|| {
            AppError::new("NOT_CONFLICTED", format!("「{path}」当前没有未解决的冲突"))
        })?;

        let (base, base_bin) = blob_text(&repo, ancestor.as_ref());
        let (ours, ours_bin) = blob_text(&repo, our.as_ref());
        let (theirs, theirs_bin) = blob_text(&repo, their.as_ref());
        let is_binary = base_bin || ours_bin || theirs_bin;
        let is_markdown = is_markdown_path(path) && !is_binary;

        Ok(ConflictSides {
            path: path.to_string(),
            ours,
            theirs,
            base,
            is_markdown,
            is_binary,
        })
    }

    /// Resolves a conflicted file by keeping ours or theirs, then stages it.
    pub fn resolve_conflict(root: &Path, path: &str, side: &str) -> AppResult<()> {
        let repo = Self::open(root)?;
        let mut builder = CheckoutBuilder::new();
        builder.path(path);
        match side {
            "ours" => {
                builder.use_ours(true);
            }
            "theirs" => {
                builder.use_theirs(true);
            }
            _ => {
                return Err(AppError::new(
                    "INVALID_CONFLICT_SIDE",
                    "side 只能是 ours 或 theirs",
                ));
            }
        }
        builder.force();
        repo.checkout_index(None, Some(&mut builder))?;
        let mut index = repo.index()?;
        let abs = crate::services::workspace::WorkspaceService::resolve(root, path)?;
        if abs.exists() {
            index.add_path(Path::new(path))?;
        } else {
            let _ = index.remove_path(Path::new(path));
        }
        index.write()?;
        Ok(())
    }

    /// Writes a fully resolved file body and stages it, clearing conflict
    /// stages for that path. Used by the Markdown block merge UI.
    pub fn conflict_apply(root: &Path, path: &str, content: &str) -> AppResult<()> {
        let repo = Self::open(root)?;
        let abs = crate::services::workspace::WorkspaceService::resolve(root, path)?;
        if let Some(parent) = abs.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| AppError::new("WRITE_FAILED", format!("创建目录失败: {e}")))?;
        }
        // Atomic write so a crash never leaves a half-resolved conflict file.
        crate::services::workspace::WorkspaceService::write_text(root, path, content)?;

        let mut index = repo.index()?;
        // Drop any leftover conflict stages for this path before re-adding.
        let _ = index.remove_path(Path::new(path));
        if abs.exists() {
            index.add_path(Path::new(path)).map_err(|e| {
                AppError::new("GIT_STAGE_FAILED", format!("暂存已解决文件失败: {e}"))
            })?;
        }
        index.write()?;
        Ok(())
    }

    /// Aborts an in-progress merge (`git merge --abort`).
    ///
    /// This is an explicit user action that restores HEAD via a hard reset —
    /// the same destructive step Git itself takes. Callers must confirm first.
    pub fn abort_merge(root: &Path) -> AppResult<()> {
        let repo = Self::open(root)?;
        if repo.state() != RepositoryState::Merge {
            return Err(AppError::new("NOT_IN_MERGE", "当前不在合并状态"));
        }
        let head = repo
            .head()
            .map_err(|e| AppError::new("GIT_ABORT_FAILED", format!("读取 HEAD 失败: {e}")))?
            .peel_to_commit()
            .map_err(|e| AppError::new("GIT_ABORT_FAILED", format!("解析 HEAD 失败: {e}")))?;
        let mut checkout = CheckoutBuilder::new();
        checkout.force();
        repo.reset(
            head.as_object(),
            git2::ResetType::Hard,
            Some(&mut checkout),
        )
        .map_err(|e| AppError::new("GIT_ABORT_FAILED", format!("取消合并失败: {e}")))?;
        // `reset --hard` usually clears merge state; call this in case any
        // MERGE_* files linger on a partial failure path.
        let _ = repo.cleanup_state();
        Ok(())
    }

    /// Discards working-tree (and index) changes for the given paths.
    ///
    /// Tracked files are restored from HEAD. Untracked files are deleted.
    /// Never touches paths outside the repository root.
    pub fn discard_paths(root: &Path, paths: &[String]) -> AppResult<()> {
        if paths.is_empty() {
            return Ok(());
        }
        let repo = Self::open(root)?;
        let status = Self::status(root)?;
        let head_tree = repo.head().ok().and_then(|h| h.peel_to_tree().ok());
        let in_head = |path: &str| {
            head_tree
                .as_ref()
                .and_then(|tree| tree.get_path(Path::new(path)).ok())
                .is_some()
        };

        let mut tracked_set = std::collections::HashSet::new();
        let mut tracked = Vec::new();
        let mut untracked = Vec::new();
        let mut remove_from_index = Vec::new();

        for path in paths {
            let abs = crate::services::workspace::WorkspaceService::resolve(root, path)?;
            let entry = status.files.iter().find(|file| &file.path == path);
            let mut old_paths = entry.map(|file| file.old_paths.clone()).unwrap_or_default();
            if let Some(primary) = entry.and_then(|file| file.old_path.as_ref()) {
                if !old_paths.contains(primary) {
                    old_paths.push(primary.clone());
                }
            }
            old_paths.retain(|old| old != path);

            if !old_paths.is_empty() {
                // Worktree/staged rename: restore every HEAD-side old path and
                // remove every intermediate path, so a two-step rename
                // (A→B staged, B→C in worktree) still ends at A on disk.
                for old_path in &old_paths {
                    let old_abs =
                        crate::services::workspace::WorkspaceService::resolve(root, old_path)?;
                    if in_head(old_path) {
                        if tracked_set.insert(old_path.clone()) {
                            tracked.push(old_path.clone());
                        }
                    } else {
                        if old_abs.exists() {
                            untracked.push(old_abs);
                        }
                        remove_from_index.push(old_path.clone());
                    }
                }
                if !in_head(path) {
                    if abs.exists() {
                        untracked.push(abs);
                    }
                    remove_from_index.push(path.clone());
                }
                continue;
            }

            if in_head(path) {
                if tracked_set.insert(path.clone()) {
                    tracked.push(path.clone());
                }
            } else if abs.exists() {
                untracked.push(abs);
            } else {
                // Already gone (e.g. discarded twice) — ignore.
            }
        }

        if !tracked.is_empty() {
            let head = repo
                .head()
                .map_err(|e| AppError::new("GIT_DISCARD_FAILED", format!("读取 HEAD 失败: {e}")))?
                .peel_to_tree()
                .map_err(|e| AppError::new("GIT_DISCARD_FAILED", format!("解析 HEAD 失败: {e}")))?;
            let mut builder = CheckoutBuilder::new();
            builder.force();
            for path in &tracked {
                builder.path(path);
            }
            repo.checkout_tree(head.as_object(), Some(&mut builder))
                .map_err(|e| AppError::new("GIT_DISCARD_FAILED", format!("还原文件失败: {e}")))?;
        }

        if !tracked.is_empty() || !remove_from_index.is_empty() {
            let mut index = repo.index()?;
            for path in &tracked {
                let _ = index.add_path(Path::new(path));
            }
            for path in &remove_from_index {
                let _ = index.remove_path(Path::new(path));
            }
            index.write()?;
        }

        untracked.sort();
        untracked.dedup();
        for abs in untracked {
            if abs.is_dir() {
                std::fs::remove_dir_all(&abs).map_err(|e| {
                    AppError::new("GIT_DISCARD_FAILED", format!("删除未跟踪目录失败: {e}"))
                })?;
            } else if abs.exists() {
                std::fs::remove_file(&abs).map_err(|e| {
                    AppError::new("GIT_DISCARD_FAILED", format!("删除未跟踪文件失败: {e}"))
                })?;
            }
            // Also clear from the index if it was somehow staged as intent-to-add.
            if let Ok(rel) = crate::services::workspace::WorkspaceService::to_relative(root, &abs) {
                let mut index = repo.index()?;
                let _ = index.remove_path(Path::new(&rel));
                let _ = index.write();
            }
        }

        Ok(())
    }

    /// Creates the merge commit after all conflicts are resolved.
    pub fn continue_merge(root: &Path, message: Option<&str>) -> AppResult<CommitResult> {
        let repo = Self::open(root)?;
        if repo.state() != RepositoryState::Merge {
            return Err(AppError::new("NOT_IN_MERGE", "当前不在合并状态"));
        }
        let mut index = repo.index()?;
        if index.has_conflicts() {
            return Err(AppError::new(
                "CONFLICT",
                "仍有未解决的冲突，请先处理完再继续",
            ));
        }
        let tree_id = index.write_tree()?;
        let tree = repo.find_tree(tree_id)?;
        let sig = signature(&repo, None)?;
        let head = repo.head()?.peel_to_commit()?;
        let merge_head_path = root.join(".git").join("MERGE_HEAD");
        let merge_oid = std::fs::read_to_string(&merge_head_path)
            .map_err(|e| AppError::new("MERGE_HEAD_MISSING", format!("无法读取 MERGE_HEAD: {e}")))?
            .trim()
            .parse::<Oid>()
            .map_err(|e| AppError::new("MERGE_HEAD_INVALID", format!("无效的 MERGE_HEAD: {e}")))?;
        let theirs = repo.find_commit(merge_oid)?;
        let msg = message
            .map(str::trim)
            .filter(|m| !m.is_empty())
            .map(|m| m.to_string())
            .unwrap_or_else(|| format!("Merge commit {}", &merge_oid.to_string()[..7]));
        let oid = repo.commit(Some("HEAD"), &sig, &sig, &msg, &tree, &[&head, &theirs])?;
        let _ = std::fs::remove_file(merge_head_path);
        let _ = std::fs::remove_file(root.join(".git").join("MERGE_MSG"));
        let _ = std::fs::remove_file(root.join(".git").join("MERGE_MODE"));
        Ok(CommitResult {
            commit_id: oid.to_string(),
            summary: msg,
            files_committed: 0,
        })
    }


    // Push


    pub fn push(root: &Path, creds: &GitCredentials) -> AppResult<PushResult> {
        let repo = Self::open(root)?;
        let branch = current_branch_name(&repo)
            .ok_or_else(|| AppError::new("DETACHED_HEAD", "当前处于游离 HEAD 状态，无法推送"))?;

        let mut remote = repo
            .find_remote("origin")
            .map_err(|_| AppError::new("NO_REMOTE", "仓库未配置 origin 远程地址"))?;

        let mut callbacks = RemoteCallbacks::new();
        let creds = creds.clone();
        callbacks.credentials(move |url, username_from_url, allowed| {
            if allowed.contains(git2::CredentialType::SSH_KEY) {
                return Cred::ssh_key_from_agent(username_from_url.unwrap_or("git"));
            }
            if allowed.contains(git2::CredentialType::USER_PASS_PLAINTEXT) {
                if let Some(token) = &creds.token {
                    return Cred::userpass_plaintext(&creds.username, token);
                }
            }
            if allowed.contains(git2::CredentialType::USERNAME) {
                return Cred::username(&creds.username);
            }
            let _ = url;
            Cred::default()
        });

        let mut push_opts = PushOptions::new();
        push_opts.remote_callbacks(callbacks);

        // Push with `--set-upstream` semantics: without an upstream the local
        // branch never reports ahead/behind, so the UI would keep showing zero
        // pending commits and disallow the next push.
        let refspec = format!("refs/heads/{branch}:refs/heads/{branch}");

        remote
            .push(&[refspec.as_str()], Some(&mut push_opts))
            .map_err(|e| map_push_error(&e))?;

        // Configure the tracking branch after a successful push so subsequent
        // status/push requests know where this branch belongs.
        set_upstream(&repo, &branch);

        let (ahead, _) = ahead_behind(&repo);
        Ok(PushResult {
            pushed: true,
            message: format!("已推送分支 {branch}"),
            ahead,
        })
    }


    // Fetch / Pull


    pub fn fetch(root: &Path, creds: &GitCredentials) -> AppResult<()> {
        let repo = Self::open(root)?;
        let mut remote = repo
            .find_remote("origin")
            .map_err(|_| AppError::new("NO_REMOTE", "仓库未配置 origin 远程地址"))?;

        let mut callbacks = RemoteCallbacks::new();
        let creds = creds.clone();
        callbacks.credentials(move |_url, username_from_url, allowed| {
            if allowed.contains(git2::CredentialType::SSH_KEY) {
                return Cred::ssh_key_from_agent(username_from_url.unwrap_or("git"));
            }
            if allowed.contains(git2::CredentialType::USER_PASS_PLAINTEXT) {
                if let Some(token) = &creds.token {
                    return Cred::userpass_plaintext(&creds.username, token);
                }
            }
            Cred::default()
        });

        let mut fetch_opts = FetchOptions::new();
        fetch_opts.remote_callbacks(callbacks);
        fetch_opts.download_tags(AutotagOption::All);

        remote.fetch(&[] as &[&str], Some(&mut fetch_opts), None)?;
        Ok(())
    }

    pub fn pull(root: &Path, creds: &GitCredentials) -> AppResult<PullResult> {
        // Refuse to pull over uncommitted tracked work: never silently
        // overwrite. Untracked files are allowed — libgit2's safe checkout
        // still refuses when an incoming file would overwrite one.
        let status = Self::status(root)?;
        if status
            .files
            .iter()
            .any(|file| file.status != GitFileStatusKind::Untracked)
        {
            return Err(AppError::new(
                "DIRTY_WORKTREE",
                "存在未提交的已跟踪文件修改，请先提交或撤销后再拉取",
            ));
        }
        if status.has_conflicts {
            return Err(AppError::new(
                "GIT_CONFLICT",
                "仓库存在未解决的冲突，请先解决冲突",
            ));
        }

        Self::fetch(root, creds)?;

        let repo = Self::open(root)?;
        let branch = current_branch_name(&repo)
            .ok_or_else(|| AppError::new("DETACHED_HEAD", "当前处于游离 HEAD 状态，无法拉取"))?;

        // Prefer the remote-tracking ref; FETCH_HEAD is not a regular reference
        // in libgit2 and cannot always be resolved.
        let remote_ref = format!("refs/remotes/origin/{branch}");
        let fetch_head = repo.find_reference(&remote_ref).map_err(|_| {
            AppError::new(
                "NO_UPSTREAM",
                format!("远程分支 origin/{branch} 不存在，无法拉取"),
            )
        })?;
        let fetch_commit = repo.reference_to_annotated_commit(&fetch_head)?;

        let (analysis, _) = repo.merge_analysis(&[&fetch_commit])?;

        if analysis.is_up_to_date() {
            return Ok(PullResult {
                updated: false,
                fast_forward: false,
                conflicts: Vec::new(),
                message: "已经是最新版本".into(),
            });
        }

        if analysis.is_fast_forward() {
            let refname = format!("refs/heads/{branch}");
            let mut reference = repo.find_reference(&refname)?;
            // Check out first and move the branch only after a successful
            // checkout: if an untracked file blocks the update, HEAD must stay
            // where it was instead of pointing at a tree that is not on disk.
            let target = repo.find_object(fetch_commit.id(), None)?;
            let mut checkout = CheckoutBuilder::default();
            repo.checkout_tree(&target, Some(&mut checkout))
                .map_err(|e| map_worktree_error(e, "拉取"))?;
            reference.set_target(fetch_commit.id(), "Fast-Forward")?;
            repo.set_head(&refname)?;
            return Ok(PullResult {
                updated: true,
                fast_forward: true,
                conflicts: Vec::new(),
                message: "已快进到远程最新版本".into(),
            });
        }

        // Normal merge.
        repo.merge(&[&fetch_commit], None, None)
            .map_err(|e| map_worktree_error(e, "拉取"))?;
        let mut index = repo.index()?;
        if index.has_conflicts() {
            let conflicts = collect_conflicts(&mut index);
            return Ok(PullResult {
                updated: false,
                fast_forward: false,
                conflicts,
                message: "合并产生冲突，请手动解决".into(),
            });
        }

        let tree_id = index.write_tree()?;
        let tree = repo.find_tree(tree_id)?;
        let sig = signature(&repo, None)?;
        let head_commit = repo.head()?.peel_to_commit()?;
        let fetch_commit_obj = repo.find_commit(fetch_commit.id())?;
        repo.commit(
            Some("HEAD"),
            &sig,
            &sig,
            &format!("Merge remote-tracking branch 'origin/{branch}'"),
            &tree,
            &[&head_commit, &fetch_commit_obj],
        )?;
        repo.cleanup_state()?;

        Ok(PullResult {
            updated: true,
            fast_forward: false,
            conflicts: Vec::new(),
            message: "已合并远程更新".into(),
        })
    }


    // Branches


    pub fn branches(root: &Path) -> AppResult<Vec<BranchInfo>> {
        let repo = Self::open(root)?;
        let mut out = Vec::new();
        let head_name = current_branch_name(&repo);

        for item in repo.branches(None)? {
            let (branch, kind) = item?;
            let name = branch.name().ok().flatten().unwrap_or_default().to_string();
            if name.is_empty() {
                continue;
            }
            let is_remote = kind == git2::BranchType::Remote;
            let upstream = branch
                .upstream()
                .ok()
                .and_then(|u| u.name().ok().flatten().map(|s| s.to_string()));
            out.push(BranchInfo {
                is_current: !is_remote && head_name.as_deref() == Some(name.as_str()),
                name,
                is_remote,
                upstream,
            });
        }

        out.sort_by(|a, b| match (a.is_current, b.is_current) {
            (true, false) => std::cmp::Ordering::Less,
            (false, true) => std::cmp::Ordering::Greater,
            _ => a.name.cmp(&b.name),
        });
        Ok(out)
    }

    pub fn checkout_branch(root: &Path, name: &str) -> AppResult<()> {
        let repo = Self::open(root)?;
        let status = Self::status(root)?;
        if status
            .files
            .iter()
            .any(|file| file.status != GitFileStatusKind::Untracked)
        {
            return Err(AppError::new(
                "DIRTY_WORKTREE",
                "存在未提交的已跟踪文件修改，请先提交后再切换分支",
            ));
        }

        let (object, reference) = repo.revparse_ext(name)?;
        repo.checkout_tree(&object, None)
            .map_err(|e| map_worktree_error(e, "切换分支"))?;
        match reference {
            Some(r) => {
                let refname = r
                    .name()
                    .map_err(|_| AppError::new("GIT_CHECKOUT_FAILED", "无效的分支引用"))?
                    .to_string();
                repo.set_head(&refname)?;
            }
            None => repo.set_head_detached(object.id())?,
        }
        Ok(())
    }

    /// Creates a local branch at HEAD. When `checkout` is true, switches to it
    /// afterwards (same dirty-worktree rules as `checkout_branch`).
    pub fn create_branch(root: &Path, name: &str, checkout: bool) -> AppResult<()> {
        let name = name.trim();
        validate_branch_name(name)?;

        if checkout {
            let status = Self::status(root)?;
            if status
                .files
                .iter()
                .any(|file| file.status != GitFileStatusKind::Untracked)
            {
                return Err(AppError::new(
                    "DIRTY_WORKTREE",
                    "存在未提交的已跟踪文件修改，请先提交后再切换分支",
                ));
            }
        }

        let repo = Self::open(root)?;
        let commit = repo
            .head()
            .map_err(|_| AppError::new("NO_HEAD", "仓库还没有任何提交，无法创建分支"))?
            .peel_to_commit()?;

        match repo.branch(name, &commit, false) {
            Ok(_) => {}
            Err(err) if err.code() == git2::ErrorCode::Exists => {
                return Err(AppError::new(
                    "BRANCH_EXISTS",
                    format!("分支 {name} 已存在"),
                ));
            }
            Err(err) => return Err(err.into()),
        }

        if checkout {
            Self::checkout_branch(root, name)?;
        }
        Ok(())
    }


    // Diff


    pub fn diff_file(root: &Path, relative: &str) -> AppResult<FileDiff> {
        let repo = Self::open(root)?;
        let mut opts = git2::DiffOptions::new();
        opts.pathspec(relative);
        opts.context_lines(3);
        opts.include_untracked(true);

        // Compare HEAD against the working tree *including* the index, so a
        // file that was already staged still shows its changes instead of an
        // empty diff.
        let head_tree = repo.head().ok().and_then(|h| h.peel_to_tree().ok());
        let diff = repo.diff_tree_to_workdir_with_index(head_tree.as_ref(), Some(&mut opts))?;
        Ok(Self::collect_diff(diff, relative))
    }

    /// Reads a file's content as of HEAD.
    ///
    /// Returns an empty string when the file is new or the repository has no
    /// commits yet, so callers can treat "no previous version" uniformly.
    pub fn head_file_content(root: &Path, relative: &str) -> AppResult<String> {
        let repo = Self::open(root)?;
        let head_tree = match repo.head().ok().and_then(|h| h.peel_to_tree().ok()) {
            Some(tree) => tree,
            None => return Ok(String::new()),
        };
        let entry = match head_tree.get_path(Path::new(relative)) {
            Ok(entry) => entry,
            Err(_) => return Ok(String::new()),
        };
        let blob = repo.find_blob(entry.id())?;
        Ok(String::from_utf8_lossy(blob.content()).to_string())
    }

    /// Files touched by one commit, with per-file line counts.
    pub fn commit_files(root: &Path, commit_id: &str) -> AppResult<Vec<CommitFileChange>> {
        let repo = Self::open(root)?;
        let commit = Self::find_commit(&repo, commit_id)?;
        let tree = commit.tree()?;
        let parent_tree = Self::parent_tree(&commit)?;
        let diff = repo.diff_tree_to_tree(parent_tree.as_ref(), Some(&tree), None)?;

        let mut files = Vec::new();
        for (index, delta) in diff.deltas().enumerate() {
            let status = match delta.status() {
                git2::Delta::Added => GitFileStatusKind::Added,
                git2::Delta::Deleted => GitFileStatusKind::Deleted,
                git2::Delta::Renamed => GitFileStatusKind::Renamed,
                _ => GitFileStatusKind::Modified,
            };
            let path = delta
                .new_file()
                .path()
                .or_else(|| delta.old_file().path())
                .map(|p| p.to_string_lossy().replace('\\', "/"))
                .unwrap_or_default();
            let old_path = if status == GitFileStatusKind::Renamed {
                delta
                    .old_file()
                    .path()
                    .map(|p| p.to_string_lossy().replace('\\', "/"))
            } else {
                None
            };
            // `line_stats` returns (context, additions, deletions).
            let (additions, deletions) = match git2::Patch::from_diff(&diff, index) {
                Ok(Some(patch)) => patch
                    .line_stats()
                    .map(|(_, adds, dels)| (adds, dels))
                    .unwrap_or((0, 0)),
                _ => (0, 0),
            };
            files.push(CommitFileChange {
                path,
                old_path,
                status,
                additions,
                deletions,
            });
        }
        Ok(files)
    }

    /// Diff of a single file inside one commit, against its first parent.
    pub fn commit_diff(root: &Path, commit_id: &str, relative: &str) -> AppResult<FileDiff> {
        let repo = Self::open(root)?;
        let commit = Self::find_commit(&repo, commit_id)?;
        let tree = commit.tree()?;
        let parent_tree = Self::parent_tree(&commit)?;

        let mut opts = git2::DiffOptions::new();
        opts.pathspec(relative);
        opts.context_lines(3);
        let diff = repo.diff_tree_to_tree(parent_tree.as_ref(), Some(&tree), Some(&mut opts))?;
        Ok(Self::collect_diff(diff, relative))
    }

    fn find_commit<'a>(repo: &'a Repository, commit_id: &str) -> AppResult<git2::Commit<'a>> {
        let oid = Oid::from_str(commit_id)
            .map_err(|e| AppError::new("GIT_BAD_COMMIT", format!("无效的提交 ID: {e}")))?;
        repo.find_commit(oid)
            .map_err(|e| AppError::new("GIT_COMMIT_NOT_FOUND", format!("找不到该提交: {e}")))
    }

    /// First parent of a commit; `None` for the initial commit.
    fn parent_tree<'a>(commit: &'a git2::Commit<'a>) -> AppResult<Option<git2::Tree<'a>>> {
        if commit.parent_count() == 0 {
            return Ok(None);
        }
        Ok(Some(commit.parent(0)?.tree()?))
    }

    /// Converts a libgit2 diff into the wire format used by the UI.
    fn collect_diff(diff: git2::Diff<'_>, relative: &str) -> FileDiff {
        let mut result = FileDiff {
            path: relative.to_string(),
            old_path: None,
            is_binary: false,
            hunks: Vec::new(),
        };

        // `foreach` takes all four callbacks at once, so the hunk buffer must be
        // shared between the hunk and line callbacks via interior mutability.
        let hunks: std::cell::RefCell<Vec<DiffHunk>> = std::cell::RefCell::new(Vec::new());
        let is_binary = std::cell::Cell::new(false);

        let _ = diff.foreach(
            &mut |_delta, _progress| true,
            Some(&mut |_delta, _binary| {
                is_binary.set(true);
                true
            }),
            Some(&mut |_delta, hunk| {
                hunks.borrow_mut().push(DiffHunk {
                    header: String::from_utf8_lossy(hunk.header())
                        .trim_end()
                        .to_string(),
                    lines: Vec::new(),
                });
                true
            }),
            Some(&mut |_delta, _hunk, line| {
                if let Some(last) = hunks.borrow_mut().last_mut() {
                    last.lines.push(DiffLine {
                        origin: (line.origin() as u8 as char).to_string(),
                        content: String::from_utf8_lossy(line.content())
                            .trim_end_matches('\n')
                            .to_string(),
                        old_lineno: line.old_lineno(),
                        new_lineno: line.new_lineno(),
                    });
                }
                true
            }),
        );

        result.is_binary = is_binary.get();
        result.hunks = hunks.into_inner();
        result
    }


    // Clone


    pub fn clone(
        url: &str,
        target: &Path,
        creds: &GitCredentials,
        cancel: Arc<AtomicBool>,
        on_progress: impl Fn(CloneProgress) + 'static,
    ) -> AppResult<()> {
        if target.exists() {
            let is_empty = std::fs::read_dir(target)
                .map(|mut d| d.next().is_none())
                .unwrap_or(false);
            if !is_empty {
                return Err(AppError::new(
                    "TARGET_NOT_EMPTY",
                    "目标目录已存在且不为空，请选择其他位置",
                ));
            }
        }

        let mut callbacks = RemoteCallbacks::new();
        let creds = creds.clone();
        callbacks.credentials(move |_url, username_from_url, allowed| {
            if allowed.contains(git2::CredentialType::SSH_KEY) {
                return Cred::ssh_key_from_agent(username_from_url.unwrap_or("git"));
            }
            if allowed.contains(git2::CredentialType::USER_PASS_PLAINTEXT) {
                if let Some(token) = &creds.token {
                    return Cred::userpass_plaintext(&creds.username, token);
                }
            }
            Cred::default()
        });

        let progress = std::sync::Arc::new(std::sync::Mutex::new(CloneProgress {
            received_objects: 0,
            total_objects: 0,
            received_bytes: 0,
            indexed_objects: 0,
            total_deltas: 0,
            indexed_deltas: 0,
            phase: "starting".into(),
        }));
        let on_progress = std::sync::Arc::new(on_progress);
        let cancel_for_cb = cancel.clone();

        {
            let progress = progress.clone();
            let on_progress = on_progress.clone();
            callbacks.transfer_progress(move |stats| {
                let snapshot = {
                    let mut p = progress.lock().unwrap();
                    p.received_objects = stats.received_objects();
                    p.total_objects = stats.total_objects();
                    p.received_bytes = stats.received_bytes();
                    p.indexed_objects = stats.indexed_objects();
                    p.total_deltas = stats.total_deltas();
                    p.indexed_deltas = stats.indexed_deltas();
                    p.phase = if stats.received_objects() < stats.total_objects() {
                        "receiving".to_string()
                    } else {
                        "resolving".to_string()
                    };
                    p.clone()
                };
                on_progress(snapshot);
                !cancel_for_cb.load(Ordering::Relaxed)
            });
        }

        let mut fetch_opts = FetchOptions::new();
        fetch_opts.remote_callbacks(callbacks);

        let mut builder = git2::build::RepoBuilder::new();
        builder.fetch_options(fetch_opts);

        builder.clone(url, target).map_err(|e| {
            if cancel.load(Ordering::Relaxed) {
                AppError::new("CLONE_CANCELLED", "克隆已取消")
            } else {
                map_clone_error(&e)
            }
        })?;

        Ok(())
    }

    /// Creates a brand new repository at `target` with `main` as the initial
    /// branch (matching GitHub's default).
    pub fn init_repo(target: &Path) -> AppResult<()> {
        std::fs::create_dir_all(target)?;
        let mut opts = git2::RepositoryInitOptions::new();
        opts.initial_head("main");
        Repository::init_opts(target, &opts)?;
        Ok(())
    }

    pub fn set_remote(root: &Path, url: &str) -> AppResult<()> {
        let repo = Self::open(root)?;
        match repo.find_remote("origin") {
            Ok(_) => repo.remote_set_url("origin", url)?,
            Err(_) => {
                repo.remote("origin", url)?;
            }
        }
        Ok(())
    }

    pub fn remote_url(root: &Path) -> Option<String> {
        let repo = Repository::open(root).ok()?;
        let remote = repo.find_remote("origin").ok()?;
        remote.url().ok().map(|s| s.to_string())
    }

    pub fn head_commit_id(root: &Path) -> Option<String> {
        let repo = Repository::open(root).ok()?;
        let head = repo.head().ok()?;
        head.target().map(|oid| oid.to_string())
    }

    pub fn has_commits(root: &Path) -> bool {
        Repository::open(root)
            .ok()
            .and_then(|r| r.head().ok().map(|_| ()))
            .is_some()
    }

    pub fn commit_count(root: &Path) -> usize {
        let repo = match Repository::open(root) {
            Ok(r) => r,
            Err(_) => return 0,
        };
        let mut walk = match repo.revwalk() {
            Ok(w) => w,
            Err(_) => return 0,
        };
        if walk.push_head().is_err() {
            return 0;
        }
        walk.count()
    }

    pub fn resolve_oid(root: &Path, rev: &str) -> Option<Oid> {
        let repo = Repository::open(root).ok()?;
        repo.revparse_single(rev).ok().map(|o| o.id())
    }


    // History


    /// Returns the most recent commits on HEAD, marking those that have not
    /// been pushed to the upstream branch yet.
    pub fn history(root: &Path, limit: usize) -> AppResult<CommitHistory> {
        let repo = Self::open(root)?;
        let limit = limit.clamp(1, 200);

        let mut walk = repo.revwalk()?;
        if walk.push_head().is_err() {
            // Repository without any commit yet.
            return Ok(CommitHistory {
                entries: Vec::new(),
                unpushed_count: 0,
            });
        }
        walk.set_sorting(git2::Sort::TIME)?;

        // Collect the set of commit ids already present upstream.
        //
        // A repository imported from disk often has no tracking branch
        // configured even though `origin/<branch>` exists. Falling back to the
        // remote-tracking ref prevents every historical commit from being
        // reported as "unpushed".
        let mut pushed: std::collections::HashSet<Oid> = std::collections::HashSet::new();
        let upstream_oid = repo
            .head()
            .ok()
            .filter(|head| head.is_branch())
            .and_then(|head| {
                let branch = git2::Branch::wrap(head);
                branch
                    .upstream()
                    .ok()
                    .and_then(|up| up.get().target())
                    .or_else(|| {
                        let name = branch.name().ok().flatten()?.to_string();
                        repo.find_reference(&format!("refs/remotes/origin/{name}"))
                            .ok()
                            .and_then(|r| r.target())
                    })
            });

        if let Some(oid) = upstream_oid {
            if let Ok(mut up_walk) = repo.revwalk() {
                if up_walk.push(oid).is_ok() {
                    for id in up_walk.flatten() {
                        pushed.insert(id);
                    }
                }
            }
        }

        let mut entries = Vec::new();
        let mut unpushed_count = 0;

        for oid in walk.flatten().take(limit) {
            let commit = match repo.find_commit(oid) {
                Ok(c) => c,
                Err(_) => continue,
            };
            let unpushed = !pushed.contains(&oid);
            if unpushed {
                unpushed_count += 1;
            }
            let id = oid.to_string();
            entries.push(CommitEntry {
                short_id: id.chars().take(7).collect(),
                id,
                summary: commit
                    .summary()
                    .ok()
                    .flatten()
                    .map(|s| s.to_string())
                    .unwrap_or_else(|| "(无提交说明)".to_string()),
                author: commit
                    .author()
                    .name()
                    .ok()
                    .map(|s| s.to_string())
                    .unwrap_or_else(|| "unknown".to_string()),
                timestamp: commit.time().seconds(),
                unpushed,
            });
        }

        Ok(CommitHistory {
            entries,
            unpushed_count,
        })
    }
}


// Helpers


/// Rejects names that git itself would refuse, plus a few that make the UI
/// confusing (leading dashes look like flags; spaces break shell copy-paste).
fn validate_branch_name(name: &str) -> AppResult<()> {
    if name.is_empty() {
        return Err(AppError::new("BRANCH_INVALID", "分支名不能为空"));
    }
    if name.starts_with('-') || name.starts_with('.') || name.ends_with('.') || name.ends_with('/')
    {
        return Err(AppError::new("BRANCH_INVALID", "分支名格式无效"));
    }
    if name.contains("..") || name.contains('\\') || name.contains(' ') || name.contains('\t')
    {
        return Err(AppError::new("BRANCH_INVALID", "分支名不能包含空格或 .."));
    }
    if name
        .bytes()
        .any(|b| matches!(b, b'~' | b'^' | b':' | b'?' | b'*' | b'[' | b'@' | 0x7f..=0xff))
    {
        return Err(AppError::new("BRANCH_INVALID", "分支名包含非法字符"));
    }
    Ok(())
}

fn signature(
    repo: &Repository,
    fallback: Option<(&str, &str)>,
) -> AppResult<git2::Signature<'static>> {
    if let Ok(sig) = repo.signature() {
        return Ok(sig.to_owned());
    }
    let (name, email) = fallback.unwrap_or(("GitPaper User", "gitpaper@localhost"));
    git2::Signature::now(name, email).map_err(|e| {
        AppError::new(
            "GIT_SIGNATURE_FAILED",
            format!("无法创建提交签名，请检查 Git 用户名配置: {e}"),
        )
    })
}

fn current_branch_name(repo: &Repository) -> Option<String> {
    let head = repo.head().ok()?;
    if head.is_branch() {
        head.shorthand().ok().map(|s| s.to_string())
    } else {
        None
    }
}

/// Points the local branch at `origin/<branch>` so ahead/behind tracking works.
/// Failures are ignored: the push itself already succeeded, and the user can
/// still push again (the refspec is explicit).
fn set_upstream(repo: &Repository, branch_name: &str) {
    let Ok(mut branch) = repo.find_branch(branch_name, git2::BranchType::Local) else {
        return;
    };
    let _ = branch.set_upstream(Some(&format!("origin/{branch_name}")));
}

fn upstream_name(repo: &Repository) -> Option<String> {
    let head = repo.head().ok()?;
    if !head.is_branch() {
        return None;
    }
    let branch = git2::Branch::wrap(head);
    let upstream = branch.upstream().ok()?;
    upstream.name().ok().flatten().map(|s| s.to_string())
}

fn ahead_behind(repo: &Repository) -> (usize, usize) {
    let head = match repo.head() {
        Ok(h) => h,
        Err(_) => return (0, 0),
    };
    if !head.is_branch() {
        return (0, 0);
    }
    let branch = git2::Branch::wrap(head);
    let upstream = match branch.upstream() {
        Ok(u) => u,
        Err(_) => return (0, 0),
    };
    let local_oid = match branch.get().target() {
        Some(o) => o,
        None => return (0, 0),
    };
    let remote_oid = match upstream.get().target() {
        Some(o) => o,
        None => return (0, 0),
    };
    match repo.graph_ahead_behind(local_oid, remote_oid) {
        Ok((ahead, behind)) => (ahead, behind),
        Err(_) => (0, 0),
    }
}

fn collect_conflicts(index: &mut git2::Index) -> Vec<String> {
    let mut paths = Vec::new();
    if let Ok(conflicts) = index.conflicts() {
        for conflict in conflicts.flatten() {
            let path = conflict
                .our
                .as_ref()
                .or(conflict.their.as_ref())
                .or(conflict.ancestor.as_ref())
                .and_then(|e| String::from_utf8(e.path.clone()).ok());
            if let Some(p) = path {
                if !paths.contains(&p) {
                    paths.push(p);
                }
            }
        }
    }
    paths
}

fn find_conflict_entries(
    index: &mut git2::Index,
    path: &str,
) -> Option<(
    Option<git2::IndexEntry>,
    Option<git2::IndexEntry>,
    Option<git2::IndexEntry>,
)> {
    let Ok(conflicts) = index.conflicts() else {
        return None;
    };
    for conflict in conflicts.flatten() {
        let entry_path = conflict
            .our
            .as_ref()
            .or(conflict.their.as_ref())
            .or(conflict.ancestor.as_ref())
            .and_then(|e| String::from_utf8(e.path.clone()).ok());
        if entry_path.as_deref() == Some(path) {
            return Some((conflict.ancestor, conflict.our, conflict.their));
        }
    }
    None
}

fn blob_text(repo: &Repository, entry: Option<&git2::IndexEntry>) -> (String, bool) {
    let Some(entry) = entry else {
        return (String::new(), false);
    };
    match repo.find_blob(entry.id) {
        Ok(blob) => match std::str::from_utf8(blob.content()) {
            Ok(text) => (text.to_string(), false),
            Err(_) => (String::new(), true),
        },
        Err(_) => (String::new(), false),
    }
}

fn is_markdown_path(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    lower.ends_with(".md")
        || lower.ends_with(".markdown")
        || lower.ends_with(".mdx")
        || lower.ends_with(".mdown")
}

fn map_push_error(e: &git2::Error) -> AppError {
    let msg = e.message().to_string();
    if msg.contains("protected branch") || msg.contains("protected") {
        return AppError::new(
            "PUSH_PROTECTED_BRANCH",
            "远程分支受保护，无法直接推送。请在 GitHub 上调整分支保护规则",
        );
    }
    if msg.contains("non-fast-forward") || msg.contains("rejected") {
        return AppError::new(
            "PUSH_REJECTED",
            "推送被拒绝：远程有新提交。请先拉取（Pull）后再推送",
        );
    }
    if e.code() == git2::ErrorCode::Auth {
        return AppError::new(
            "GIT_AUTH_FAILED",
            "Git 认证失败：访问令牌无效或缺少仓库写入权限",
        );
    }
    AppError::new("PUSH_FAILED", format!("推送失败: {msg}"))
}

fn map_clone_error(e: &git2::Error) -> AppError {
    let msg = e.message().to_string();
    if e.code() == git2::ErrorCode::Auth {
        return AppError::new(
            "GIT_AUTH_FAILED",
            "克隆失败：认证失败，请确认已连接账号且拥有该仓库访问权限",
        );
    }
    if msg.contains("not found") || msg.contains("404") {
        return AppError::new("REPO_NOT_FOUND", "仓库不存在或无权访问");
    }
    AppError::new("CLONE_FAILED", format!("克隆失败: {msg}"))
}

/// Turns libgit2 checkout/merge failures into an actionable message.
///
/// Untracked files are intentionally allowed before a pull/branch switch; if
/// the incoming tree would overwrite one, libgit2 aborts with a cryptic
/// message. Surface a clear, non-destructive explanation instead.
fn map_worktree_error(error: git2::Error, action: &str) -> AppError {
    let message = error.message().to_string();
    let lower = message.to_ascii_lowercase();
    if lower.contains("untracked")
        || lower.contains("would be overwritten")
        || lower.contains("conflict prevents checkout")
    {
        return AppError::new(
            "WORKTREE_CONFLICT",
            format!(
                "{action}会覆盖本地未跟踪文件，已中止。请先移动、删除或提交这些文件后再试"
            ),
        );
    }
    if error.code() == git2::ErrorCode::Auth {
        return AppError::new("GIT_AUTH_FAILED", format!("{action}失败：Git 认证失败"));
    }
    AppError::new("GIT_WORKTREE_FAILED", format!("{action}失败：{message}"))
}

/// Normalises a GitHub HTTPS URL so it can be used with token auth.
pub fn normalize_clone_url(url: &str) -> String {
    let trimmed = url.trim();
    if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        return trimmed.to_string();
    }
    if let Some(rest) = trimmed.strip_prefix("git@github.com:") {
        return format!("https://github.com/{}", rest.trim_end_matches(".git"));
    }
    if let Some(rest) = trimmed.strip_prefix("git@gitee.com:") {
        return format!("https://gitee.com/{}", rest.trim_end_matches(".git"));
    }
    trimmed.to_string()
}

pub fn repo_root_of(path: &Path) -> Option<PathBuf> {
    Repository::discover(path)
        .ok()
        .and_then(|r| r.workdir().map(|p| p.to_path_buf()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::CommitRequest;
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn init_repo_with_file() -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "gitpaper-git-{}-{nanos}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();

        let repo = Repository::init(&dir).unwrap();
        {
            let mut config = repo.config().unwrap();
            config.set_str("user.name", "GitPaper Test").unwrap();
            config
                .set_str("user.email", "gitpaper-test@example.com")
                .unwrap();
        }
        fs::write(dir.join("old.md"), "# Title\n\nbody\n").unwrap();
        let mut index = repo.index().unwrap();
        index.add_path(Path::new("old.md")).unwrap();
        index.write().unwrap();
        let tree_id = index.write_tree().unwrap();
        let tree = repo.find_tree(tree_id).unwrap();
        let signature = repo.signature().unwrap();
        repo.commit(Some("HEAD"), &signature, &signature, "init", &tree, &[])
            .unwrap();
        dir
    }

    fn rename_old_to_new(dir: &Path) {
        fs::rename(dir.join("old.md"), dir.join("new.md")).unwrap();
    }

    fn commit_request(paths: Vec<String>) -> CommitRequest {
        CommitRequest {
            message: "rename".into(),
            paths,
            stage_all: false,
            ignored_review_keys: Vec::new(),
            author_name: None,
            author_email: None,
        }
    }

    #[test]
    fn status_exposes_the_old_path_of_a_worktree_rename() {
        let dir = init_repo_with_file();
        rename_old_to_new(&dir);

        let status = GitService::status(&dir).unwrap();
        let entry = status
            .files
            .iter()
            .find(|file| file.path == "new.md")
            .expect("renamed file should be listed");
        assert_eq!(entry.status, GitFileStatusKind::Renamed);
        assert_eq!(entry.old_path.as_deref(), Some("old.md"));

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn committing_a_rename_removes_the_old_path() {
        let dir = init_repo_with_file();
        rename_old_to_new(&dir);

        GitService::commit(&dir, &commit_request(vec!["new.md".into()])).unwrap();

        let status = GitService::status(&dir).unwrap();
        assert!(
            status.files.is_empty(),
            "rename commit left changes behind: {:?}",
            status.files
        );
        let repo = Repository::open(&dir).unwrap();
        let tree = repo.head().unwrap().peel_to_tree().unwrap();
        assert!(tree.get_path(Path::new("new.md")).is_ok());
        assert!(
            tree.get_path(Path::new("old.md")).is_err(),
            "old path must not survive a rename commit"
        );

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn discarding_a_rename_restores_the_old_file() {
        let dir = init_repo_with_file();
        rename_old_to_new(&dir);

        GitService::discard_paths(&dir, &["new.md".into()]).unwrap();

        assert!(dir.join("old.md").is_file());
        assert!(!dir.join("new.md").exists());
        assert!(GitService::status(&dir).unwrap().files.is_empty());

        let _ = fs::remove_dir_all(dir);
    }

    /// Simulates a rename staged as old→mid, followed by a worktree rename
    /// mid→new before committing.
    fn init_two_step_rename() -> PathBuf {
        let dir = init_repo_with_file();
        fs::rename(dir.join("old.md"), dir.join("mid.md")).unwrap();
        {
            let repo = Repository::open(&dir).unwrap();
            let mut index = repo.index().unwrap();
            index.remove_path(Path::new("old.md")).unwrap();
            index.add_path(Path::new("mid.md")).unwrap();
            index.write().unwrap();
        }
        fs::rename(dir.join("mid.md"), dir.join("new.md")).unwrap();
        dir
    }

    #[test]
    fn two_step_rename_exposes_all_old_paths() {
        let dir = init_two_step_rename();
        let status = GitService::status(&dir).unwrap();
        let entry = status
            .files
            .iter()
            .find(|file| file.path == "new.md")
            .expect("renamed file should be listed");
        assert_eq!(entry.status, GitFileStatusKind::Renamed);
        assert_eq!(entry.old_path.as_deref(), Some("old.md"));
        assert!(entry.old_paths.contains(&"old.md".to_string()));
        assert!(entry.old_paths.contains(&"mid.md".to_string()));

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn discarding_a_two_step_rename_restores_head_and_removes_intermediates() {
        let dir = init_two_step_rename();

        GitService::discard_paths(&dir, &["new.md".into()]).unwrap();

        assert!(dir.join("old.md").is_file());
        assert!(!dir.join("mid.md").exists());
        assert!(!dir.join("new.md").exists());
        assert!(GitService::status(&dir).unwrap().files.is_empty());

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn committing_a_two_step_rename_removes_both_old_paths() {
        let dir = init_two_step_rename();

        GitService::commit(&dir, &commit_request(vec!["new.md".into()])).unwrap();

        let repo = Repository::open(&dir).unwrap();
        let tree = repo.head().unwrap().peel_to_tree().unwrap();
        assert!(tree.get_path(Path::new("new.md")).is_ok());
        assert!(tree.get_path(Path::new("old.md")).is_err());
        assert!(tree.get_path(Path::new("mid.md")).is_err());
        assert!(GitService::status(&dir).unwrap().files.is_empty());

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn untracked_conflicts_map_to_a_friendly_error() {
        let error = git2::Error::from_str(
            "untracked working tree file 'a.md' would be overwritten by merge",
        );
        let mapped = map_worktree_error(error, "拉取");
        assert_eq!(mapped.code(), "WORKTREE_CONFLICT");
        assert!(mapped.to_string().contains("未跟踪文件"));

        let other = map_worktree_error(git2::Error::from_str("disk full"), "拉取");
        assert_eq!(other.code(), "GIT_WORKTREE_FAILED");
    }
}
