use std::path::{Component, Path, PathBuf};

use sha2::{Digest, Sha256};

use crate::error::{AppError, AppResult};
use crate::models::{FileNode, MarkdownDocument, WorkspaceInfo};

const IGNORED_DIRS: &[&str] = &[
    ".git",
    "node_modules",
    ".DS_Store",
    "target",
    "dist",
    ".idea",
    ".vscode",
    "__pycache__",
    ".next",
    ".cache",
];

const MARKDOWN_EXTS: &[&str] = &["md", "markdown", "mdx"];
const IMAGE_EXTS: &[&str] = &[
    "png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "avif", "ico",
];
/// Plain-text formats the app can edit directly.
const TEXT_EXTS: &[&str] = &[
    "txt",
    "json",
    "yaml",
    "yml",
    "toml",
    "ini",
    "cfg",
    "conf",
    "env",
    "log",
    "csv",
    "tsv",
    "xml",
    "html",
    "htm",
    "css",
    "scss",
    "less",
    "js",
    "jsx",
    "ts",
    "tsx",
    "vue",
    "svelte",
    "py",
    "rs",
    "go",
    "java",
    "kt",
    "c",
    "h",
    "cpp",
    "hpp",
    "cs",
    "rb",
    "php",
    "swift",
    "sh",
    "bash",
    "ps1",
    "bat",
    "sql",
    "graphql",
    "proto",
    "dockerfile",
    "gitignore",
    "editorconfig",
    "lock",
];
/// Office / document formats shown as read-only previews.
const DOC_EXTS: &[&str] = &[
    "pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "odt", "ods", "odp",
];
/// Well-known extensionless files that are still plain text. Without these a
/// repository's README, LICENSE or Dockerfile would vanish from the tree.
const TEXT_FILENAMES: &[&str] = &[
    "dockerfile",
    "makefile",
    "license",
    "readme",
    "changelog",
    "authors",
    "contributing",
    "codeowners",
    ".gitignore",
    ".gitattributes",
    ".editorconfig",
    ".env",
    ".npmrc",
    ".nvmrc",
    ".prettierrc",
    ".dockerignore",
];

/// Filesystem operations scoped to a single workspace root.
///
/// Every incoming relative path is normalised and verified to stay inside the
/// root, so the frontend can never escape the repository boundary.
pub struct WorkspaceService;

impl WorkspaceService {
    /// Resolves `relative` against `root`, rejecting traversal attempts.
    pub fn resolve(root: &Path, relative: &str) -> AppResult<PathBuf> {
        let rel = relative.replace('\\', "/");
        let rel = rel.trim_start_matches('/');
        let candidate = Path::new(&rel);

        for component in candidate.components() {
            match component {
                Component::ParentDir => {
                    return Err(AppError::new(
                        "PATH_OUTSIDE_WORKSPACE",
                        "路径超出仓库范围，操作已被拒绝",
                    ))
                }
                Component::RootDir | Component::Prefix(_) => {
                    return Err(AppError::new(
                        "PATH_INVALID",
                        "不允许使用绝对路径访问仓库文件",
                    ))
                }
                _ => {}
            }
        }

        let joined = root.join(candidate);
        let normalized = normalize(&joined);
        let normalized_root = normalize(root);

        // The webview must never create, rename or delete Git's own metadata
        // (a hook written through the file API would execute on the next Git
        // command). All repository file operations go through this check.
        if let Some(first) = candidate
            .components()
            .find(|component| !matches!(component, Component::CurDir))
        {
            if first.as_os_str().to_string_lossy().eq_ignore_ascii_case(".git") {
                return Err(AppError::new(
                    "PATH_INVALID",
                    "不允许通过文稿操作访问 .git 目录",
                ));
            }
        }

        if !normalized.starts_with(&normalized_root) {
            return Err(AppError::new(
                "PATH_OUTSIDE_WORKSPACE",
                "路径超出仓库范围，操作已被拒绝",
            ));
        }

        // Lexical checks cannot see junctions or symlinks. Resolve the deepest
        // existing ancestor and make sure the real path still lives inside the
        // real repository root.
        let canonical_root =
            std::fs::canonicalize(root).unwrap_or_else(|_| normalized_root.clone());
        let mut existing = normalized.as_path();
        while !existing.exists() {
            match existing.parent() {
                Some(parent) if parent.starts_with(&normalized_root) => existing = parent,
                _ => break,
            }
        }
        if let Ok(canonical_existing) = std::fs::canonicalize(existing) {
            if !canonical_existing.starts_with(&canonical_root) {
                return Err(AppError::new(
                    "PATH_OUTSIDE_WORKSPACE",
                    "路径通过符号链接指向仓库之外，操作已被拒绝",
                ));
            }
        }

        Ok(normalized)
    }

    pub fn to_relative(root: &Path, path: &Path) -> AppResult<String> {
        let rel = path
            .strip_prefix(root)
            .map_err(|_| AppError::new("PATH_OUTSIDE_WORKSPACE", "路径不在当前仓库内"))?;
        Ok(rel.to_string_lossy().replace('\\', "/"))
    }

    pub fn info(root: &Path) -> AppResult<WorkspaceInfo> {
        if !root.exists() {
            return Err(AppError::new("WORKSPACE_NOT_FOUND", "仓库目录不存在"));
        }
        if !root.is_dir() {
            return Err(AppError::new("WORKSPACE_NOT_DIR", "所选路径不是目录"));
        }

        let is_git_repo = git2::Repository::open(root).is_ok();
        let mut current_branch = None;
        let mut remote_url = None;
        let mut has_uncommitted_changes = false;

        if is_git_repo {
            if let Ok(repo) = git2::Repository::open(root) {
                if let Ok(head) = repo.head() {
                    if head.is_branch() {
                        current_branch = head.shorthand().ok().map(|s| s.to_string());
                    }
                }
                if let Ok(remote) = repo.find_remote("origin") {
                    remote_url = remote.url().ok().map(|s| s.to_string());
                }
                if let Ok(statuses) = repo.statuses(Some(
                    git2::StatusOptions::new()
                        .include_untracked(true)
                        .recurse_untracked_dirs(true),
                )) {
                    has_uncommitted_changes = !statuses.is_empty();
                }
            }
        }

        Ok(WorkspaceInfo {
            root: root.to_string_lossy().to_string(),
            name: root
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_else(|| root.to_string_lossy().to_string()),
            is_git_repo,
            current_branch,
            remote_url,
            has_uncommitted_changes,
        })
    }

    /// Builds the file tree. Only markdown files, images and directories are
    /// returned unless `show_all` is set.
    pub fn tree(root: &Path, show_all: bool) -> AppResult<Vec<FileNode>> {
        if !root.is_dir() {
            return Err(AppError::new("WORKSPACE_NOT_FOUND", "仓库目录不存在"));
        }
        let mut nodes = build_dir(root, root, show_all, 0)?;
        sort_nodes(&mut nodes);
        Ok(nodes)
    }

    pub fn create_file(root: &Path, relative: &str, content: &str) -> AppResult<String> {
        let path = Self::resolve(root, relative)?;
        if path.exists() {
            return Err(AppError::new("FILE_EXISTS", "同名文件已存在"));
        }
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        write_atomic(&path, content.as_bytes())?;
        Self::to_relative(root, &path)
    }

    pub fn create_folder(root: &Path, relative: &str) -> AppResult<String> {
        let path = Self::resolve(root, relative)?;
        if path.exists() {
            return Err(AppError::new("FILE_EXISTS", "同名目录已存在"));
        }
        std::fs::create_dir_all(&path)?;
        Self::to_relative(root, &path)
    }

    pub fn rename(root: &Path, from: &str, to: &str) -> AppResult<String> {
        let source = Self::resolve(root, from)?;
        let target = Self::resolve(root, to)?;
        if !source.exists() {
            return Err(AppError::new("FILE_NOT_FOUND", "要重命名的文件不存在"));
        }
        if target.exists() {
            return Err(AppError::new("FILE_EXISTS", "目标名称已存在"));
        }
        if let Some(parent) = target.parent() {
            std::fs::create_dir_all(parent)?;
        }
        std::fs::rename(&source, &target)?;
        let new_rel = Self::to_relative(root, &target)?;
        // Path already moved; surface rewrite failures so the UI can warn
        // instead of leaving half-updated relative links silently.
        crate::services::links::rewrite_after_path_change(root, from, &new_rel).map_err(|e| {
            // First line is the new path so the UI can remap tabs even when
            // link rewrite failed after the filesystem rename succeeded.
            AppError::new(
                "LINK_REWRITE_FAILED",
                format!(
                    "{new_rel}\n已重命名为 {new_rel}，但更新相对链接时出错：{e}。请运行文档体检检查断链"
                ),
            )
        })?;
        Ok(new_rel)
    }

    pub fn delete(root: &Path, relative: &str) -> AppResult<()> {
        let path = Self::resolve(root, relative)?;
        if path == normalize(root) {
            return Err(AppError::new("PATH_INVALID", "不能删除仓库根目录"));
        }
        if !path.exists() {
            return Err(AppError::new("FILE_NOT_FOUND", "要删除的文件不存在"));
        }
        if path.is_dir() {
            std::fs::remove_dir_all(&path)?;
        } else {
            std::fs::remove_file(&path)?;
        }
        Ok(())
    }

    pub fn read_markdown(root: &Path, relative: &str) -> AppResult<MarkdownDocument> {
        let path = Self::resolve(root, relative)?;
        if !path.is_file() {
            return Err(AppError::new("FILE_NOT_FOUND", "文件不存在"));
        }
        let content = std::fs::read_to_string(&path).map_err(|e| {
            AppError::new(
                "FILE_READ_FAILED",
                format!("读取文件失败（可能不是 UTF-8 文本）: {e}"),
            )
        })?;
        let modified_at = std::fs::metadata(&path)
            .ok()
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as i64);

        Ok(MarkdownDocument {
            path: Self::to_relative(root, &path)?,
            content,
            modified_at,
        })
    }

    /// Reads any UTF-8 text file (txt/json/yaml/code/...).
    pub fn read_text(root: &Path, relative: &str) -> AppResult<MarkdownDocument> {
        Self::read_markdown(root, relative)
    }

    /// Writes any UTF-8 text file atomically.
    pub fn write_text(root: &Path, relative: &str, content: &str) -> AppResult<()> {
        Self::write_markdown(root, relative, content)
    }

    pub fn write_markdown(root: &Path, relative: &str, content: &str) -> AppResult<()> {
        let path = Self::resolve(root, relative)?;
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        write_atomic(&path, content.as_bytes())
    }

    /// Writes a text file and reports the new mtime, so the caller can keep an
    /// accurate external-change baseline without re-reading the file.
    pub fn write_text_with_mtime(
        root: &Path,
        relative: &str,
        content: &str,
    ) -> AppResult<Option<i64>> {
        Self::write_markdown(root, relative, content)?;
        Self::modified_at(root, relative)
    }

    /// Returns the file's last-modified time in milliseconds since the epoch.
    /// Used to detect external edits before overwriting a document.
    pub fn modified_at(root: &Path, relative: &str) -> AppResult<Option<i64>> {
        let path = Self::resolve(root, relative)?;
        Ok(std::fs::metadata(&path)
            .ok()
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as i64))
    }

    /// Saves binary data (pasted / dropped image) into the repository and
    /// returns the repository-relative path.
    ///
    /// Identical bytes already present under `dir` are reused instead of
    /// writing a duplicate file — pasting the same screenshot twice must not
    /// inflate `assets/`.
    pub fn save_asset(root: &Path, dir: &str, file_name: &str, bytes: &[u8]) -> AppResult<String> {
        if let Some(existing) = find_duplicate_asset(root, dir, bytes) {
            return Ok(existing);
        }
        let safe_name = sanitize_file_name(file_name);
        let candidate = Self::unique_relative(root, dir, &safe_name)?;
        let path = Self::resolve(root, &candidate)?;
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        write_atomic(&path, bytes)?;
        Self::to_relative(root, &path)
    }

    /// Lists image files living under any directory named `assets` (the only
    /// places GitPaper writes pasted images).
    pub fn list_managed_assets(root: &Path) -> AppResult<Vec<String>> {
        let mut out = Vec::new();
        collect_assets_under(root, root, &mut out)?;
        out.sort();
        Ok(out)
    }

    /// Deletes repository-relative paths. Each path must resolve inside the
    /// workspace; missing files are skipped so a stale GC list is not fatal.
    pub fn delete_assets(root: &Path, paths: &[String]) -> AppResult<usize> {
        let mut deleted = 0usize;
        for relative in paths {
            let path = Self::resolve(root, relative)?;
            if !path.is_file() {
                continue;
            }
            let ext = path
                .extension()
                .map(|e| e.to_string_lossy().to_lowercase())
                .unwrap_or_default();
            if !IMAGE_EXTS.contains(&ext.as_str()) {
                return Err(AppError::new(
                    "PATH_INVALID",
                    format!("只能删除图片资源：{relative}"),
                ));
            }
            std::fs::remove_file(&path).map_err(|e| {
                AppError::new("FILE_DELETE_FAILED", format!("删除 {relative} 失败: {e}"))
            })?;
            deleted += 1;
            // Best-effort: drop empty parent dirs so `assets/` does not linger.
            if let Some(mut parent) = path.parent().map(|p| p.to_path_buf()) {
                while parent != normalize(root) {
                    if std::fs::remove_dir(&parent).is_err() {
                        break;
                    }
                    match parent.parent() {
                        Some(next) => parent = next.to_path_buf(),
                        None => break,
                    }
                }
            }
        }
        Ok(deleted)
    }

    /// Copies a file the user picked (or dropped) from an absolute path into
    /// the repository. Avoids shipping megabytes through the webview IPC.
    pub fn import_asset(
        root: &Path,
        source: &Path,
        dir: &str,
        file_name: Option<&str>,
    ) -> AppResult<String> {
        if !source.is_file() {
            return Err(AppError::new("FILE_NOT_FOUND", "所选文件不存在"));
        }
        let metadata = std::fs::metadata(source)?;
        if metadata.len() > 64 * 1024 * 1024 {
            return Err(AppError::new("FILE_TOO_LARGE", "文件超过 64MB，无法导入"));
        }
        let name = file_name
            .map(str::to_string)
            .or_else(|| {
                source
                    .file_name()
                    .map(|n| n.to_string_lossy().to_string())
            })
            .unwrap_or_else(|| "file.bin".into());
        let bytes = std::fs::read(source)
            .map_err(|e| AppError::new("FILE_READ_FAILED", format!("读取文件失败: {e}")))?;
        Self::save_asset(root, dir, &name, &bytes)
    }

    /// Moves a path into `to_dir`. Name collisions get a numeric suffix instead
    /// of overwriting. Does not rewrite Markdown references — callers should
    /// warn the user that relative links may break.
    pub fn move_path(root: &Path, from: &str, to_dir: &str) -> AppResult<String> {
        let source = Self::resolve(root, from)?;
        if !source.exists() {
            return Err(AppError::new("FILE_NOT_FOUND", "要移动的文件不存在"));
        }
        // Refuse moving the repository root itself.
        if source == normalize(root) {
            return Err(AppError::new("PATH_INVALID", "不能移动仓库根目录"));
        }
        let file_name = source
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .ok_or_else(|| AppError::new("PATH_INVALID", "无效的源路径"))?;
        let target_rel = Self::unique_relative(root, to_dir, &file_name)?;
        let target = Self::resolve(root, &target_rel)?;
        // Compare with a trailing separator so `docs` does not block `docs-old`.
        if source.is_dir() {
            let source_prefix = source.as_os_str().to_string_lossy();
            let target_str = target.as_os_str().to_string_lossy();
            if target_str == source_prefix
                || target_str.starts_with(&format!(
                    "{}{}",
                    source_prefix,
                    std::path::MAIN_SEPARATOR
                ))
            {
                return Err(AppError::new("PATH_INVALID", "不能把文件夹移进它自己"));
            }
        }
        if let Some(parent) = target.parent() {
            std::fs::create_dir_all(parent)?;
        }
        std::fs::rename(&source, &target).map_err(|e| {
            AppError::new("FILE_MOVE_FAILED", format!("移动失败: {e}"))
        })?;
        let new_rel = Self::to_relative(root, &target)?;
        crate::services::links::rewrite_after_path_change(root, from, &new_rel).map_err(|e| {
            AppError::new(
                "LINK_REWRITE_FAILED",
                format!(
                    "{new_rel}\n已移动到 {new_rel}，但更新相对链接时出错：{e}。请运行文档体检检查断链"
                ),
            )
        })?;
        Ok(new_rel)
    }

    /// Public for link rewrite / alongside relocate when a name collides.
    pub fn unique_relative_pub(root: &Path, dir: &str, safe_name: &str) -> AppResult<String> {
        Self::unique_relative(root, dir, safe_name)
    }

    fn unique_relative(root: &Path, dir: &str, safe_name: &str) -> AppResult<String> {
        let rel_dir = dir.trim_matches('/');
        let mut candidate = if rel_dir.is_empty() {
            safe_name.to_string()
        } else {
            format!("{rel_dir}/{safe_name}")
        };

        let mut counter = 1;
        while Self::resolve(root, &candidate)?.exists() {
            let (stem, ext) = split_ext(safe_name);
            let name = if ext.is_empty() {
                format!("{stem}-{counter}")
            } else {
                format!("{stem}-{counter}.{ext}")
            };
            candidate = if rel_dir.is_empty() {
                name
            } else {
                format!("{rel_dir}/{name}")
            };
            counter += 1;
            if counter > 9999 {
                return Err(AppError::new(
                    "ASSET_SAVE_FAILED",
                    "无法生成唯一的文件名",
                ));
            }
        }
        Ok(candidate)
    }

    pub fn read_binary(root: &Path, relative: &str) -> AppResult<Vec<u8>> {
        let path = Self::resolve(root, relative)?;
        std::fs::read(&path)
            .map_err(|e| AppError::new("FILE_READ_FAILED", format!("读取文件失败: {e}")))
    }
}

fn build_dir(root: &Path, dir: &Path, show_all: bool, depth: usize) -> AppResult<Vec<FileNode>> {
    if depth > 24 {
        return Ok(Vec::new());
    }
    let mut nodes = Vec::new();
    let entries = match std::fs::read_dir(dir) {
        Ok(e) => e,
        Err(_) => return Ok(nodes),
    };

    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        let path = entry.path();
        let is_dir = path.is_dir();

        if is_dir {
            if IGNORED_DIRS.contains(&name.as_str()) {
                continue;
            }
            let children = build_dir(root, &path, show_all, depth + 1)?;
            // Directories are always listed, even when empty: a folder the user
            // just created must be visible immediately.
            nodes.push(FileNode {
                name,
                path: WorkspaceService::to_relative(root, &path)?,
                is_dir: true,
                size: 0,
                children: Some(children),
            });
        } else {
            if name.starts_with('.') && !show_all {
                continue;
            }
            if name.ends_with('~') || name.ends_with(".tmp") || name.ends_with(".swp") {
                continue;
            }
            let ext = path
                .extension()
                .map(|e| e.to_string_lossy().to_lowercase())
                .unwrap_or_default();
            let relevant = MARKDOWN_EXTS.contains(&ext.as_str())
                || IMAGE_EXTS.contains(&ext.as_str())
                || TEXT_EXTS.contains(&ext.as_str())
                || DOC_EXTS.contains(&ext.as_str())
                || TEXT_FILENAMES.contains(&name.to_lowercase().as_str());
            if !relevant && !show_all {
                continue;
            }
            let size = entry.metadata().map(|m| m.len()).unwrap_or(0);
            nodes.push(FileNode {
                name,
                path: WorkspaceService::to_relative(root, &path)?,
                is_dir: false,
                size,
                children: None,
            });
        }
    }

    sort_nodes(&mut nodes);
    Ok(nodes)
}

fn sort_nodes(nodes: &mut [FileNode]) {
    nodes.sort_by(|a, b| match (a.is_dir, b.is_dir) {
        (true, false) => std::cmp::Ordering::Less,
        (false, true) => std::cmp::Ordering::Greater,
        _ => a.name.to_lowercase().cmp(&b.name.to_lowercase()),
    });
}

fn normalize(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

fn split_ext(name: &str) -> (String, String) {
    match name.rsplit_once('.') {
        Some((stem, ext)) if !stem.is_empty() => (stem.to_string(), ext.to_string()),
        _ => (name.to_string(), String::new()),
    }
}

/// SHA-256 hex digest of `bytes`. Used for content-addressed reuse.
fn content_hash(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    digest.iter().map(|b| format!("{b:02x}")).collect()
}

/// Looks for an existing file under `dir` with the same content as `bytes`.
fn find_duplicate_asset(root: &Path, dir: &str, bytes: &[u8]) -> Option<String> {
    let rel_dir = dir.trim_matches('/');
    let dir_path = if rel_dir.is_empty() {
        root.to_path_buf()
    } else {
        root.join(rel_dir)
    };
    if !dir_path.is_dir() {
        return None;
    }
    let want = content_hash(bytes);
    let want_len = bytes.len() as u64;
    let entries = std::fs::read_dir(&dir_path).ok()?;
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let ext = path
            .extension()
            .map(|e| e.to_string_lossy().to_lowercase())
            .unwrap_or_default();
        if !IMAGE_EXTS.contains(&ext.as_str()) {
            continue;
        }
        let meta = entry.metadata().ok()?;
        if meta.len() != want_len {
            continue;
        }
        let existing = std::fs::read(&path).ok()?;
        if content_hash(&existing) == want {
            return WorkspaceService::to_relative(root, &path).ok();
        }
    }
    None
}

/// Recursively collects image files under every directory named `assets`.
fn collect_assets_under(root: &Path, dir: &Path, out: &mut Vec<String>) -> AppResult<()> {
    let entries = match std::fs::read_dir(dir) {
        Ok(e) => e,
        Err(_) => return Ok(()),
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        let path = entry.path();
        if path.is_dir() {
            if IGNORED_DIRS.contains(&name.as_str()) {
                continue;
            }
            if name == "assets" {
                collect_images_recursive(root, &path, out)?;
            } else {
                collect_assets_under(root, &path, out)?;
            }
        }
    }
    Ok(())
}

fn collect_images_recursive(root: &Path, dir: &Path, out: &mut Vec<String>) -> AppResult<()> {
    let entries = match std::fs::read_dir(dir) {
        Ok(e) => e,
        Err(_) => return Ok(()),
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            let name = entry.file_name().to_string_lossy().to_string();
            if IGNORED_DIRS.contains(&name.as_str()) {
                continue;
            }
            collect_images_recursive(root, &path, out)?;
        } else {
            let ext = path
                .extension()
                .map(|e| e.to_string_lossy().to_lowercase())
                .unwrap_or_default();
            if IMAGE_EXTS.contains(&ext.as_str()) {
                out.push(WorkspaceService::to_relative(root, &path)?);
            }
        }
    }
    Ok(())
}

fn sanitize_file_name(name: &str) -> String {
    let base = name
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("image")
        .trim()
        .to_string();
    // Characters that break a Markdown destination (spaces, `#`, `%`,
    // brackets, parentheses) are folded into `-`. Without this, an image named
    // `my photo.png` is written as `![x](assets/my photo.png)` and is no longer
    // parsed as an image on the next open or on GitHub.
    let replaced: String = base
        .chars()
        .map(|c| {
            if c.is_whitespace()
                || matches!(
                    c,
                    '<' | '>'
                        | ':'
                        | '"'
                        | '|'
                        | '?'
                        | '*'
                        | '#'
                        | '%'
                        | '['
                        | ']'
                        | '('
                        | ')'
                        | '\\'
                        | '\0'
                )
                || c.is_control()
            {
                '-'
            } else {
                c
            }
        })
        .collect();
    let mut cleaned = String::with_capacity(replaced.len());
    for ch in replaced.chars() {
        if ch == '-' && cleaned.ends_with('-') {
            continue;
        }
        cleaned.push(ch);
    }
    // Do not leave a separator directly before the extension (`final-.png`).
    let cleaned = cleaned.replace("-.", ".");
    let cleaned = cleaned
        .trim_matches(|c: char| c == '.' || c == '-' || c == '_')
        .to_string();
    if cleaned.is_empty() {
        "image.png".to_string()
    } else {
        cleaned
    }
}

/// Atomic write: write to a sibling temp file, then swap it into place.
///
/// The existing file is moved aside rather than deleted before the rename, so a
/// failed swap can always be rolled back — the user's original content is never
/// the thing that gets lost.
pub fn write_atomic(path: &Path, bytes: &[u8]) -> AppResult<()> {
    let parent = path
        .parent()
        .ok_or_else(|| AppError::new("FILE_WRITE_FAILED", "无效的文件路径"))?;
    std::fs::create_dir_all(parent)?;

    let file_name = path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| "file".into());
    let tmp = parent.join(format!(".{file_name}.gitpaper-tmp"));
    let backup = parent.join(format!(".{file_name}.gitpaper-bak"));

    std::fs::write(&tmp, bytes).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        AppError::new("FILE_WRITE_FAILED", format!("写入临时文件失败: {e}"))
    })?;

    if !path.exists() {
        return std::fs::rename(&tmp, path).map_err(|e| {
            let _ = std::fs::remove_file(&tmp);
            AppError::new("FILE_WRITE_FAILED", format!("保存文件失败: {e}"))
        });
    }

    // Windows cannot rename over an existing file. Move the original aside
    // first and restore it if the swap fails.
    let _ = std::fs::remove_file(&backup);
    std::fs::rename(path, &backup).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        AppError::new(
            "FILE_WRITE_FAILED",
            format!("准备写入失败（文件可能被占用）: {e}"),
        )
    })?;

    match std::fs::rename(&tmp, path) {
        Ok(()) => {
            let _ = std::fs::remove_file(&backup);
            Ok(())
        }
        Err(e) => {
            // Roll back to the untouched original.
            let _ = std::fs::rename(&backup, path);
            let _ = std::fs::remove_file(&tmp);
            Err(AppError::new(
                "FILE_WRITE_FAILED",
                format!("保存文件失败（磁盘已满或文件被占用）: {e}"),
            ))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn save_asset_reuses_identical_bytes() {
        let dir = std::env::temp_dir().join(format!("gitpaper-dedup-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        let first =
            WorkspaceService::save_asset(&dir, "assets/images", "shot.png", b"same-bytes").unwrap();
        let second =
            WorkspaceService::save_asset(&dir, "assets/images", "shot.png", b"same-bytes").unwrap();
        assert_eq!(first, second);
        assert_eq!(first, "assets/images/shot.png");

        let third =
            WorkspaceService::save_asset(&dir, "assets/images", "shot.png", b"other-bytes").unwrap();
        assert_ne!(first, third);
        assert!(dir.join(&third).is_file());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn asset_file_names_are_markdown_safe() {
        assert_eq!(sanitize_file_name("my photo.png"), "my-photo.png");
        assert_eq!(sanitize_file_name("图 #1 (final).png"), "图-1-final.png");
        assert_eq!(sanitize_file_name("a%20b.png"), "a-20b.png");
        assert_eq!(sanitize_file_name("   "), "image.png");
    }

    #[test]
    fn git_metadata_paths_are_rejected() {
        let root = std::env::temp_dir().join(format!(
            "gitpaper-resolve-{}",
            std::process::id()
        ));
        let _ = std::fs::create_dir_all(&root);
        assert!(WorkspaceService::resolve(&root, ".git/config").is_err());
        assert!(WorkspaceService::resolve(&root, "./.git/config").is_err());
        assert!(WorkspaceService::resolve(&root, r".\.git\hooks\pre-commit").is_err());
        assert!(WorkspaceService::resolve(&root, ".GIT/hooks/pre-commit").is_err());
        assert!(WorkspaceService::resolve(&root, "notes/.gitkeep").is_ok());
        let _ = std::fs::remove_dir_all(&root);
    }
}
