use crate::error::AppResult;
use crate::models::{
    FileReview, GitFileStatusKind, PublishReview, ReviewIssue, ReviewSummary, SectionChange,
};
use crate::services::git::GitService;
use crate::services::index::{self, DocLinkSnapshot};
use std::collections::HashSet;
use std::path::Path;

/// Files larger than this are not scanned for secrets: a generated lock file or
/// minified bundle would produce noise without any real risk of a leaked key.
const MAX_SCAN_BYTES: u64 = 512 * 1024;

/// Deleting more than this fraction of a document in one publish is flagged.
const LARGE_DELETION_RATIO: f64 = 0.5;

/// Minimum line count before the deletion ratio is meaningful.
const LARGE_DELETION_MIN_LINES: usize = 20;

/// Builds the publish review: section-level changes plus pre-flight checks.
///
/// Everything here runs locally. Secret scanning in particular must never send
/// the matched text to a model or a log, so it is a pure Rust pass over the
/// working tree.
pub fn build(root: &Path, docs: &[DocLinkSnapshot]) -> AppResult<PublishReview> {
    let status = GitService::status(root)?;
    let mut files = Vec::new();
    let mut issues = Vec::new();

    // The index is refreshed by the watcher, which debounces and can lag behind
    // a burst of writes. Re-parsing the changed documents here guarantees the
    // review describes what is on disk right now — a stale "链接目标不存在" on a
    // file the user just added is worse than no check at all.
    let mut snapshot: Vec<DocLinkSnapshot> = docs.to_vec();
    // A deleted document (or the old path of a rename) no longer exists. Its
    // stale links must not be checked, otherwise deleting two documents that
    // link to each other reports those links as broken and blocks the publish.
    snapshot.retain(|doc| {
        !status.files.iter().any(|file| {
            (file.status == GitFileStatusKind::Deleted && file.path == doc.path)
                || (file.status == GitFileStatusKind::Renamed
                    && file.old_path.as_deref() == Some(doc.path.as_str()))
        })
    });
    for file in &status.files {
        if !index::is_markdown_path(&file.path) {
            continue;
        }
        let Ok(absolute) = crate::services::workspace::WorkspaceService::resolve(root, &file.path)
        else {
            continue;
        };
        let Ok(content) = std::fs::read_to_string(&absolute) else {
            continue;
        };
        let parsed = index::parse_document(file.path.clone(), content, 0, 0);
        let fresh = DocLinkSnapshot {
            path: file.path.clone(),
            links: parsed.links,
            anchors: parsed.sections.iter().map(|s| s.anchor.clone()).collect(),
        };
        match snapshot.iter_mut().find(|doc| doc.path == file.path) {
            Some(existing) => *existing = fresh,
            None => snapshot.push(fresh),
        }
    }
    for file in &status.files {
        if file.status == GitFileStatusKind::Conflicted {
            issues.push(ReviewIssue {
                id: format!("conflict:{}", file.path),
                severity: "error".into(),
                kind: "conflict".into(),
                path: file.path.clone(),
                line: None,
                message: "文件存在未解决的合并冲突".into(),
                detail: Some("解决冲突后才能发布".into()),
            });
            continue;
        }

        let is_markdown = index::is_markdown_path(&file.path);
        let diff = GitService::diff_file(root, &file.path).ok();

        let (additions, deletions) = diff
            .as_ref()
            .map(|d| {
                let mut adds = 0;
                let mut dels = 0;
                for hunk in &d.hunks {
                    for line in &hunk.lines {
                        match line.origin.as_str() {
                            "+" => adds += 1,
                            "-" => dels += 1,
                            _ => {}
                        }
                    }
                }
                (adds, dels)
            })
            .unwrap_or((0, 0));

        let sections = if is_markdown {
            section_changes(root, &file.path, file.old_path.as_deref(), &file.status)
        } else {
            Vec::new()
        };

        files.push(FileReview {
            path: file.path.clone(),
            status: status_name(file.status).to_string(),
            sections,
            additions,
            deletions,
            is_markdown,
        });

        if is_markdown {
            check_markdown(root, &file.path, &file.status, deletions, &mut issues);
        }
        check_secrets(root, &file.path, &file.status, &mut issues);
    }

    // Broken links are checked only for the documents in this publish.
    //
    // A repository-wide check belongs in the health panel. Here it would block
    // a publish because of a link that was already broken on the remote, in a
    // file the user did not touch — and the publish panel offers no way to fix
    // it. The exception is a file this publish deletes or renames: links to it
    // break *because of* this publish, so those are reported wherever they live.
    let mut publish_paths: HashSet<String> = HashSet::new();
    let mut removed_targets: HashSet<String> = HashSet::new();
    for file in &status.files {
        publish_paths.insert(file.path.clone());
        if file.status == GitFileStatusKind::Deleted {
            removed_targets.insert(file.path.clone());
        }
        for old in &file.old_paths {
            removed_targets.insert(old.clone());
        }
        if let Some(old) = &file.old_path {
            removed_targets.insert(old.clone());
        }
    }

    crate::services::links::check_links_scoped(
        root,
        &snapshot,
        Some(&publish_paths),
        &removed_targets,
        &mut issues,
    );

    let summary = summarize(&files, &issues);
    Ok(PublishReview {
        files,
        issues,
        summary,
    })
}

fn status_name(kind: GitFileStatusKind) -> &'static str {
    match kind {
        GitFileStatusKind::Added => "added",
        GitFileStatusKind::Modified => "modified",
        GitFileStatusKind::Deleted => "deleted",
        GitFileStatusKind::Renamed => "renamed",
        GitFileStatusKind::Untracked => "untracked",
        GitFileStatusKind::Conflicted => "conflicted",
    }
}

/// Compares the HEAD version of a file with the working tree, section by
/// section. This is what makes the review readable for writers: they see
/// "「安装」这一节改了 3 行" instead of a line-number diff.
fn section_changes(
    root: &Path,
    path: &str,
    old_path: Option<&str>,
    status: &GitFileStatusKind,
) -> Vec<SectionChange> {
    // A rename has no HEAD content under the new path; compare against the old
    // path so the panel shows the real edits instead of "whole file added".
    let head_path = old_path.unwrap_or(path);
    let old = GitService::head_file_content(root, head_path).unwrap_or_default();

    // A read failure must not be treated as "the file is now empty": that would
    // report every section as deleted. Returning no section detail is honest —
    // the file row still shows the line counts from the diff.
    let Ok(absolute) = crate::services::workspace::WorkspaceService::resolve(root, path) else {
        return Vec::new();
    };
    let Ok(new) = std::fs::read_to_string(&absolute) else {
        return Vec::new();
    };

    let old_sections = index::split_sections(&old);
    let new_sections = index::split_sections(&new);

    let mut changes = Vec::new();
    let mut used: HashSet<usize> = HashSet::new();

    for section in &new_sections {
        let matched = old_sections
            .iter()
            .enumerate()
            .find(|(index, candidate)| !used.contains(index) && candidate.key == section.key);

        match matched {
            Some((index, previous)) => {
                used.insert(index);
                if previous.raw == section.raw {
                    continue;
                }
                let (additions, deletions) = line_delta(&previous.raw, &section.raw);
                changes.push(SectionChange {
                    key: section.key.clone(),
                    label: section.label.clone(),
                    status: "modified".into(),
                    additions,
                    deletions,
                    preview: first_content_line(&section.raw),
                });
            }
            None => {
                // A brand-new file has no meaningful "added section" list; the
                // whole file is new, which the file row already says.
                if *status == GitFileStatusKind::Added || *status == GitFileStatusKind::Untracked {
                    continue;
                }
                changes.push(SectionChange {
                    key: section.key.clone(),
                    label: section.label.clone(),
                    status: "added".into(),
                    additions: section.raw.lines().count(),
                    deletions: 0,
                    preview: first_content_line(&section.raw),
                });
            }
        }
    }

    if *status != GitFileStatusKind::Added && *status != GitFileStatusKind::Untracked {
        for (index, section) in old_sections.iter().enumerate() {
            if used.contains(&index) {
                continue;
            }
            changes.push(SectionChange {
                key: section.key.clone(),
                label: section.label.clone(),
                status: "removed".into(),
                additions: 0,
                deletions: section.raw.lines().count(),
                preview: first_content_line(&section.raw),
            });
        }
    }

    changes
}

/// Cheap line-level delta between two section bodies.
fn line_delta(old: &str, new: &str) -> (usize, usize) {
    let old_lines: Vec<&str> = old.lines().collect();
    let new_lines: Vec<&str> = new.lines().collect();
    let old_set: HashSet<&str> = old_lines.iter().copied().collect();
    let new_set: HashSet<&str> = new_lines.iter().copied().collect();

    let additions = new_lines.iter().filter(|l| !old_set.contains(*l)).count();
    let deletions = old_lines.iter().filter(|l| !new_set.contains(*l)).count();
    (additions, deletions)
}

fn first_content_line(raw: &str) -> Option<String> {
    raw.lines()
        .skip(1)
        .map(str::trim)
        .find(|line| !line.is_empty())
        .map(|line| line.chars().take(120).collect())
}

fn check_markdown(
    root: &Path,
    path: &str,
    status: &GitFileStatusKind,
    deletions: usize,
    issues: &mut Vec<ReviewIssue>,
) {
    if *status == GitFileStatusKind::Deleted {
        return;
    }
    let Ok(absolute) = crate::services::workspace::WorkspaceService::resolve(root, path) else {
        return;
    };
    let Ok(content) = std::fs::read_to_string(&absolute) else {
        return;
    };
    let doc = index::parse_document(path.to_string(), content.clone(), 0, 0);

    // Heading level jumps make the outline collapse on GitHub.
    let mut previous_level = 0u8;
    for section in &doc.sections {
        if previous_level > 0 && section.level > previous_level + 1 {
            issues.push(ReviewIssue {
                id: format!("heading_jump:{path}:{}", section.line),
                severity: "warning".into(),
                kind: "heading_jump".into(),
                path: path.to_string(),
                line: Some(section.line),
                message: format!("标题层级从 H{previous_level} 跳到 H{}", section.level),
                detail: Some(format!(
                    "「{}」建议改为 H{}",
                    section.title,
                    previous_level + 1
                )),
            });
        }
        previous_level = section.level;
    }

    // Duplicate headings break anchor links: only the first one gets the slug.
    let mut seen: HashSet<String> = HashSet::new();
    for section in &doc.sections {
        if !seen.insert(section.anchor.clone()) {
            issues.push(ReviewIssue {
                id: format!("duplicate_heading:{path}:{}", section.line),
                severity: "warning".into(),
                kind: "duplicate_heading".into(),
                path: path.to_string(),
                line: Some(section.line),
                message: format!("重复的标题「{}」", section.title),
                detail: Some("同名标题的锚点会冲突，指向它的链接可能跳到错误位置".into()),
            });
        }
    }

    // A large deletion is usually an accident (bad paste, wrong branch).
    if deletions >= LARGE_DELETION_MIN_LINES {
        let total = content.lines().count() + deletions;
        if total > 0 && deletions as f64 / total as f64 >= LARGE_DELETION_RATIO {
            issues.push(ReviewIssue {
                id: format!("large_deletion:{path}"),
                severity: "warning".into(),
                kind: "large_deletion".into(),
                path: path.to_string(),
                line: None,
                message: format!("本次发布删除了 {deletions} 行，超过该文档的一半"),
                detail: Some("确认不是误删或错误分支后再发布".into()),
            });
        }
    }
}

/// Patterns that indicate a credential was pasted into a document.
///
/// Kept narrow on purpose: a broad "high entropy string" rule flags hashes,
/// base64 images and UUIDs, which trains users to ignore the warning.
const SECRET_PATTERNS: &[(&str, &str)] = &[
    ("ghp_", "GitHub 个人访问令牌"),
    ("gho_", "GitHub OAuth 令牌"),
    ("ghu_", "GitHub 用户令牌"),
    ("ghs_", "GitHub 服务令牌"),
    ("github_pat_", "GitHub 细粒度令牌"),
    ("sk-", "API Key"),
    ("AKIA", "AWS Access Key"),
    ("-----BEGIN RSA PRIVATE KEY-----", "RSA 私钥"),
    ("-----BEGIN OPENSSH PRIVATE KEY-----", "OpenSSH 私钥"),
    ("-----BEGIN PRIVATE KEY-----", "私钥"),
    ("xoxb-", "Slack Bot Token"),
    ("xoxp-", "Slack User Token"),
];

fn check_secrets(
    root: &Path,
    path: &str,
    status: &GitFileStatusKind,
    issues: &mut Vec<ReviewIssue>,
) {
    if *status == GitFileStatusKind::Deleted {
        return;
    }
    let Ok(absolute) = crate::services::workspace::WorkspaceService::resolve(root, path) else {
        return;
    };
    let Ok(metadata) = std::fs::metadata(&absolute) else {
        return;
    };
    if metadata.len() > MAX_SCAN_BYTES {
        return;
    }
    let Ok(content) = std::fs::read_to_string(&absolute) else {
        return;
    };

    for (line_index, line) in content.lines().enumerate() {
        for (pattern, label) in SECRET_PATTERNS {
            if let Some(position) = find_secret_pattern(line, pattern) {
                // Report the location but never echo the secret itself.
                let masked = mask_secret(&line[position..]);
                issues.push(ReviewIssue {
                    id: format!("secret:{path}:{}:{pattern}", line_index + 1),
                    severity: "error".into(),
                    kind: "secret".into(),
                    path: path.to_string(),
                    line: Some(line_index + 1),
                    message: format!("疑似包含{label}"),
                    detail: Some(format!("匹配到 {masked}，发布前请移除或改用环境变量")),
                });
                break;
            }
        }
    }
}

/// Finds a token prefix with word boundaries.
///
/// A plain substring search turns everyday prose into a publish blocker:
/// `task-list` and `risk-management` both contain `sk-`. Requiring a
/// non-alphanumeric boundary before the prefix and an alphanumeric body after
/// it keeps real keys (`sk-proj-…`, `ghp_…`, `AKIA…`) while ignoring English
/// words that merely end in those letters.
fn find_secret_pattern(line: &str, pattern: &str) -> Option<usize> {
    if pattern.starts_with("-----BEGIN") {
        return line.find(pattern);
    }

    let mut search_from = 0usize;
    while let Some(relative) = line[search_from..].find(pattern) {
        let start = search_from + relative;
        let before_ok = line[..start]
            .chars()
            .next_back()
            .map(|ch| !(ch.is_ascii_alphanumeric() || ch == '_' || ch == '-'))
            .unwrap_or(true);
        let after = &line[start + pattern.len()..];
        let after_ok = after
            .chars()
            .next()
            .map(|ch| ch.is_ascii_alphanumeric() || ch == '_' || ch == '-')
            .unwrap_or(false);
        if before_ok && after_ok {
            return Some(start);
        }
        search_from = start + pattern.len();
    }
    None
}

/// Stable identity for an issue, matching the frontend's ignore-list key.
///
/// Line numbers are intentionally excluded so an ignored false positive stays
/// ignored after edits above it shift the line down.
pub fn issue_key(issue: &ReviewIssue) -> String {
    format!(
        "{}:{}:{}:{}",
        issue.kind,
        issue.path,
        issue.message,
        issue.detail.as_deref().unwrap_or("")
    )
}

/// Keeps only the recognizable prefix so the user can locate the line without
/// the full credential ever appearing in the UI or a log.
fn mask_secret(text: &str) -> String {
    let head: String = text.chars().take(12).collect();
    format!("{head}…")
}

fn summarize(files: &[FileReview], issues: &[ReviewIssue]) -> ReviewSummary {
    let mut summary = ReviewSummary {
        files: files.len(),
        additions: 0,
        deletions: 0,
        sections_added: 0,
        sections_removed: 0,
        sections_modified: 0,
        errors: 0,
        warnings: 0,
    };

    for file in files {
        summary.additions += file.additions;
        summary.deletions += file.deletions;
        for section in &file.sections {
            match section.status.as_str() {
                "added" => summary.sections_added += 1,
                "removed" => summary.sections_removed += 1,
                "modified" => summary.sections_modified += 1,
                _ => {}
            }
        }
    }

    for issue in issues {
        match issue.severity.as_str() {
            "error" => summary.errors += 1,
            "warning" => summary.warnings += 1,
            _ => {}
        }
    }

    summary
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn secrets_are_masked_to_a_prefix() {
        let masked = mask_secret("ghp_abcdefghijklmnop");
        assert!(masked.starts_with("ghp_"));
        assert!(masked.ends_with('…'));
        assert!(!masked.contains("mnop"));
    }

    #[test]
    fn secret_prefixes_respect_word_boundaries() {
        // English words containing `sk-` must not block a publish.
        assert!(find_secret_pattern("a task-list and risk-management note", "sk-").is_none());
        assert!(find_secret_pattern("see sk-proj-abc123", "sk-").is_some());
        assert!(find_secret_pattern("ghp_abc123", "ghp_").is_some());
        assert!(find_secret_pattern("token: AKIAABCDEF", "AKIA").is_some());
    }

    #[test]
    fn line_delta_counts_changed_lines() {
        let (adds, dels) = line_delta("a\nb\nc\n", "a\nB\nc\nd\n");
        assert_eq!(adds, 2);
        assert_eq!(dels, 1);
    }

    #[test]
    fn deleting_mutually_linked_documents_does_not_report_their_links() {
        use std::fs;
        use std::time::{SystemTime, UNIX_EPOCH};

        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "gitpaper-review-delete-{}-{nanos}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let repo = git2::Repository::init(&dir).unwrap();
        {
            let mut config = repo.config().unwrap();
            config.set_str("user.name", "GitPaper Test").unwrap();
            config
                .set_str("user.email", "gitpaper-test@example.com")
                .unwrap();
        }
        fs::write(dir.join("a.md"), "# A\n\n见 [B](b.md)\n").unwrap();
        fs::write(dir.join("b.md"), "# B\n\n见 [A](a.md)\n").unwrap();
        let mut index = repo.index().unwrap();
        index.add_path(std::path::Path::new("a.md")).unwrap();
        index.add_path(std::path::Path::new("b.md")).unwrap();
        index.write().unwrap();
        let tree_id = index.write_tree().unwrap();
        let tree = repo.find_tree(tree_id).unwrap();
        let signature = repo.signature().unwrap();
        repo.commit(Some("HEAD"), &signature, &signature, "init", &tree, &[])
            .unwrap();

        let mut repo_index = index::RepoIndex::new();
        repo_index.build(&dir).unwrap();
        let snapshot = repo_index.link_snapshot();

        fs::remove_file(dir.join("a.md")).unwrap();
        fs::remove_file(dir.join("b.md")).unwrap();

        let review = build(&dir, &snapshot).unwrap();
        assert!(
            !review
                .issues
                .iter()
                .any(|issue| issue.kind == "broken_link"),
            "deleted documents must not block the publish: {:?}",
            review.issues
        );

        let _ = fs::remove_dir_all(dir);
    }
}
