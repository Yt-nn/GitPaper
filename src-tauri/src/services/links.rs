use std::collections::{HashMap, HashSet};
use std::path::Path;

use crate::error::AppResult;
use crate::models::ReviewIssue;
use crate::services::index::{self, DocLinkSnapshot};

/// Resolves a relative link against the directory of the linking document.
pub fn resolve_relative(from: &str, target: &str) -> String {
    let mut stack: Vec<&str> = from.split('/').collect();
    stack.pop(); // drop the file name

    for segment in target.split('/') {
        match segment {
            "" | "." => {}
            ".." => {
                stack.pop();
            }
            other => stack.push(other),
        }
    }
    stack.join("/")
}

/// True for targets that must not be resolved against the filesystem.
pub fn is_external(target: &str) -> bool {
    target.starts_with("http://")
        || target.starts_with("https://")
        || target.starts_with("mailto:")
        || target.starts_with("tel:")
        || target.starts_with("data:")
        || target.starts_with("//")
}

/// Checks whether a repository-relative path exists on disk.
///
/// Deliberately does *not* go through `WorkspaceService::resolve`: that helper
/// canonicalizes symlinks for security, and any canonicalization failure would
/// be indistinguishable from "file missing". A false "链接目标不存在" on a file
/// the user can see in the tree destroys trust in the whole check, so this uses
/// a direct join after rejecting traversal.
fn target_exists(root: &Path, relative: &str) -> bool {
    if relative.split('/').any(|segment| segment == "..") {
        return false;
    }
    root.join(relative).exists()
}

/// Verifies that relative links and images resolve inside the repository.
///
/// Shared by the publish review and the document health scan so both report the
/// same problem with the same wording — a user who fixes a link in one place
/// must not see it reappear under a different name in the other.
pub fn check_links(root: &Path, docs: &[DocLinkSnapshot], issues: &mut Vec<ReviewIssue>) {
    check_links_scoped(root, docs, None, &HashSet::new(), issues);
}

/// Link check limited to the documents a publish actually touches.
///
/// A repository-wide check is right for the health panel, but wrong for the
/// publish review: a broken link in a document that is not part of this publish
/// is already broken on the remote, and blocking the publish for it is both
/// confusing and impossible to fix from the publish panel.
///
/// `removed_targets` keeps the one cross-document case that does matter: if this
/// publish deletes or renames a file, links to it break *because of* this
/// publish, so they are reported even from documents outside the scope.
pub fn check_links_scoped(
    root: &Path,
    docs: &[DocLinkSnapshot],
    only_paths: Option<&HashSet<String>>,
    removed_targets: &HashSet<String>,
    issues: &mut Vec<ReviewIssue>,
) {
    // Anchor lookups need the target document's headings, so build a map once
    // instead of scanning the snapshot per link.
    let anchors: HashMap<&str, &Vec<String>> = docs
        .iter()
        .map(|doc| (doc.path.as_str(), &doc.anchors))
        .collect();

    for doc in docs {
        let in_scope = only_paths
            .map(|set| set.contains(&doc.path))
            .unwrap_or(true);

        for link in &doc.links {
            let target = link.target.as_str();
            if is_external(target) {
                continue;
            }
            if target.starts_with('#') {
                if in_scope {
                    check_anchor(&doc.path, &doc.anchors, target, link.line, issues);
                }
                continue;
            }

            let (file_part, anchor) = match target.split_once('#') {
                Some((file, anchor)) => (file, Some(anchor)),
                None => (target, None),
            };

            if file_part.is_empty() {
                continue;
            }

            // Markdown allows percent-encoded paths (`my%20file.png`); the
            // filesystem stores the decoded name.
            let decoded = percent_decode(file_part);
            let resolved = resolve_relative(&doc.path, &decoded);

            if !target_exists(root, &resolved) {
                // Outside the publish set, only report links this publish breaks.
                if !in_scope && !removed_targets.contains(&resolved) {
                    continue;
                }
                issues.push(ReviewIssue {
                    id: format!("broken_link:{}:{}:{}", doc.path, link.line, target),
                    severity: "error".into(),
                    kind: "broken_link".into(),
                    path: doc.path.clone(),
                    line: Some(link.line),
                    message: format!("链接目标不存在：{target}"),
                    detail: Some(format!(
                        "相对「{}」解析为 {resolved}，该路径不存在",
                        parent_dir(&doc.path)
                    )),
                });
                continue;
            }

            if let Some(anchor) = anchor {
                if in_scope && index::is_markdown_path(&resolved) {
                    if let Some(target_anchors) = anchors.get(resolved.as_str()) {
                        let slug = index::slugify(anchor);
                        if !target_anchors.iter().any(|a| *a == slug) {
                            issues.push(ReviewIssue {
                                id: format!("broken_anchor:{}:{}:{}", doc.path, link.line, target),
                                severity: "warning".into(),
                                kind: "broken_anchor".into(),
                                path: doc.path.clone(),
                                line: Some(link.line),
                                message: format!("锚点不存在：{target}"),
                                detail: Some(format!("「{resolved}」中没有 #{anchor} 对应的标题")),
                            });
                        }
                    }
                }
            }
        }
    }
}

/// Repository-root-relative paths of every image still referenced by Markdown.
pub fn referenced_assets(docs: &[DocLinkSnapshot]) -> HashSet<String> {
    let mut refs = HashSet::new();
    for doc in docs {
        for link in &doc.links {
            if link.kind != "image" {
                continue;
            }
            let target = link.target.as_str();
            if is_external(target) || target.starts_with('#') || target.starts_with("blob:") {
                continue;
            }
            let (file_part, _) = match target.split_once('#') {
                Some((file, anchor)) => (file, Some(anchor)),
                None => (target, None),
            };
            if file_part.is_empty() {
                continue;
            }
            let decoded = percent_decode(file_part);
            refs.insert(resolve_relative(&doc.path, &decoded));
        }
    }
    refs
}

/// Images under managed `assets/` directories that no Markdown file points at.
pub fn find_orphan_assets(root: &Path, docs: &[DocLinkSnapshot]) -> AppResult<Vec<String>> {
    let referenced = referenced_assets(docs);
    let mut orphans = Vec::new();
    for asset in crate::services::workspace::WorkspaceService::list_managed_assets(root)? {
        if !referenced.contains(&asset) {
            orphans.push(asset);
        }
    }
    Ok(orphans)
}

/// Reports unreferenced managed images as info-level health issues.
pub fn check_orphan_assets(root: &Path, docs: &[DocLinkSnapshot], issues: &mut Vec<ReviewIssue>) {
    let Ok(orphans) = find_orphan_assets(root, docs) else {
        return;
    };
    for asset in orphans {
        issues.push(ReviewIssue {
            id: format!("orphan_asset:{asset}"),
            severity: "info".into(),
            kind: "orphan_asset".into(),
            path: asset.clone(),
            line: None,
            message: format!("未引用的图片：{asset}"),
            detail: Some("没有 Markdown 文档引用该文件，可安全删除以减小仓库体积".into()),
        });
    }
}

/// Deletes `path` when no document outside `ignore_document` still references it.
///
/// `ignore_document` covers the live editor case: the user just removed the
/// image node, but the on-disk index still lists the old reference.
pub fn delete_asset_if_orphan(
    root: &Path,
    path: &str,
    docs: &[DocLinkSnapshot],
    ignore_document: Option<&str>,
) -> AppResult<bool> {
    let normalized = path.replace('\\', "/");
    for doc in docs {
        if ignore_document.is_some_and(|p| p == doc.path) {
            continue;
        }
        for link in &doc.links {
            if link.kind != "image" {
                continue;
            }
            let target = link.target.as_str();
            if is_external(target) {
                continue;
            }
            let (file_part, _) = match target.split_once('#') {
                Some((file, _)) => (file, ()),
                None => (target, ()),
            };
            if file_part.is_empty() {
                continue;
            }
            let resolved = resolve_relative(&doc.path, &percent_decode(file_part));
            if resolved == normalized {
                return Ok(false);
            }
        }
    }
    let deleted = crate::services::workspace::WorkspaceService::delete_assets(
        root,
        &[normalized.clone()],
    )?;
    Ok(deleted > 0)
}

/// Directory part of a repository path, for explaining relative resolution.
fn parent_dir(path: &str) -> String {
    match path.rsplit_once('/') {
        Some((dir, _)) => format!("{dir}/"),
        None => "仓库根目录".to_string(),
    }
}

/// Decodes `%20`-style escapes so a link matches the real file name.
///
/// Works on bytes rather than `&str` slices: a malformed escape such as `%中`
/// would make `&text[1..3]` land inside a multi-byte character and panic. An
/// invalid sequence is left as-is rather than dropped, so the reported path
/// still resembles what the user wrote.
fn percent_decode(text: &str) -> String {
    if !text.contains('%') {
        return text.to_string();
    }
    let bytes = text.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut index = 0usize;
    while index < bytes.len() {
        if bytes[index] == b'%' && index + 2 < bytes.len() {
            if let (Some(high), Some(low)) =
                (hex_value(bytes[index + 1]), hex_value(bytes[index + 2]))
            {
                out.push(high * 16 + low);
                index += 3;
                continue;
            }
        }
        out.push(bytes[index]);
        index += 1;
    }
    String::from_utf8(out).unwrap_or_else(|_| text.to_string())
}

fn hex_value(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

/// Builds a repo-relative path from `from_doc` to `target_abs`.
pub fn relativize(from_doc: &str, target_abs: &str) -> String {
    let mut from_parts: Vec<&str> = from_doc.split('/').collect();
    from_parts.pop();
    let target_parts: Vec<&str> = target_abs.split('/').filter(|s| !s.is_empty()).collect();

    let mut shared = 0usize;
    while shared < from_parts.len()
        && shared < target_parts.len()
        && from_parts[shared] == target_parts[shared]
    {
        shared += 1;
    }

    let ups = from_parts.len() - shared;
    let mut out: Vec<&str> = std::iter::repeat("..").take(ups).collect();
    out.extend_from_slice(&target_parts[shared..]);
    if out.is_empty() {
        // Same directory file referenced somehow — keep the basename.
        target_parts.last().copied().unwrap_or(".").to_string()
    } else {
        out.join("/")
    }
}

/// After `from` was moved/renamed to `to`, rewrite Markdown relative links.
///
/// Returns how many documents were modified. Best-effort: a single file write
/// failure does not roll back the move (the path change already happened).
pub fn rewrite_after_path_change(root: &Path, from: &str, to: &str) -> AppResult<usize> {
    let from = from.replace('\\', "/").trim_matches('/').to_string();
    let to = to.replace('\\', "/").trim_matches('/').to_string();
    if from == to || from.is_empty() || to.is_empty() {
        return Ok(0);
    }

    let mut remap = build_path_remap(root, &from, &to);
    if remap.is_empty() {
        return Ok(0);
    }

    // Move per-document `…/assets` files that the relocated Markdown still
    // references, then fold those path changes into the same rewrite pass.
    for (old_doc, new_doc) in remap.clone() {
        if is_markdown_path(&old_doc) {
            let _ = relocate_alongside_assets(root, &old_doc, &new_doc, &mut remap);
        }
    }

    let reverse: HashMap<String, String> = remap
        .iter()
        .map(|(old, new)| (new.clone(), old.clone()))
        .collect();

    // Plan every rewrite before touching disk so a mid-loop failure does not
    // leave a half-rewritten repository (still best-effort across writes).
    let mut planned: Vec<(String, String)> = Vec::new();
    for doc_path in collect_markdown_paths(root)? {
        let abs = root.join(&doc_path);
        let Ok(original) = std::fs::read_to_string(&abs) else {
            continue;
        };
        let resolve_as = reverse.get(&doc_path).cloned().unwrap_or_else(|| doc_path.clone());
        let updated = rewrite_document_links(&original, &doc_path, &resolve_as, &remap);
        if updated != original {
            planned.push((doc_path, updated));
        }
    }

    let mut changed_docs = 0usize;
    for (doc_path, updated) in planned {
        crate::services::workspace::WorkspaceService::write_text(root, &doc_path, &updated)?;
        changed_docs += 1;
    }
    Ok(changed_docs)
}

fn is_markdown_path(path: &str) -> bool {
    let ext = path
        .rsplit('.')
        .next()
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default();
    matches!(ext.as_str(), "md" | "markdown" | "mdx")
}

fn dir_of(path: &str) -> String {
    match path.rfind('/') {
        Some(i) => path[..i].to_string(),
        None => String::new(),
    }
}

fn alongside_assets_dir(doc_path: &str) -> String {
    let dir = dir_of(doc_path);
    if dir.is_empty() {
        "assets".to_string()
    } else {
        format!("{dir}/assets")
    }
}

/// Moves images under the old document's `assets/` folder into the new one.
fn relocate_alongside_assets(
    root: &Path,
    old_doc: &str,
    new_doc: &str,
    remap: &mut HashMap<String, String>,
) -> AppResult<usize> {
    let old_base = alongside_assets_dir(old_doc);
    let new_base = alongside_assets_dir(new_doc);
    if old_base == new_base {
        return Ok(0);
    }

    let abs_doc = root.join(new_doc);
    let Ok(content) = std::fs::read_to_string(&abs_doc) else {
        return Ok(0);
    };

    let mut moved = 0usize;
    for target in collect_link_targets(&content) {
        let (path_part, _) = match target.split_once('#') {
            Some((p, a)) => (p, Some(a)),
            None => (target.as_str(), None),
        };
        if path_part.is_empty() || is_external(path_part) {
            continue;
        }
        // Content still uses paths relative to the *old* document location.
        let abs = resolve_relative(old_doc, path_part);
        let prefix = format!("{old_base}/");
        if abs != old_base && !abs.starts_with(&prefix) {
            continue;
        }
        let suffix = if abs == old_base {
            String::new()
        } else {
            abs[old_base.len()..].trim_start_matches('/').to_string()
        };
        let new_abs = if suffix.is_empty() {
            new_base.clone()
        } else {
            format!("{new_base}/{suffix}")
        };
        if abs == new_abs {
            continue;
        }

        let from_path = root.join(&abs);
        let to_path = root.join(&new_abs);
        if !from_path.is_file() {
            continue;
        }
        if to_path.exists() {
            let from_bytes = std::fs::read(&from_path).unwrap_or_default();
            let to_bytes = std::fs::read(&to_path).unwrap_or_default();
            if from_bytes == to_bytes {
                // Identical duplicate at the destination — drop the old copy.
                let _ = std::fs::remove_file(&from_path);
                remap.insert(abs, new_abs);
                moved += 1;
            } else {
                // Different file already occupies the slot: keep both, land
                // under a unique name so GC cannot confuse the two.
                let file_name = to_path
                    .file_name()
                    .map(|n| n.to_string_lossy().to_string())
                    .unwrap_or_else(|| "asset.bin".into());
                let unique = crate::services::workspace::WorkspaceService::unique_relative_pub(
                    root, &new_base, &file_name,
                )?;
                let unique_abs = root.join(&unique);
                if let Some(parent) = unique_abs.parent() {
                    std::fs::create_dir_all(parent)?;
                }
                std::fs::rename(&from_path, &unique_abs)?;
                remap.insert(abs, unique);
                moved += 1;
            }
            continue;
        }
        if let Some(parent) = to_path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        std::fs::rename(&from_path, &to_path)?;
        remap.insert(abs, new_abs);
        moved += 1;
    }
    Ok(moved)
}

fn collect_link_targets(content: &str) -> Vec<String> {
    let mut out = Vec::new();
    let bytes = content.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'!' && i + 1 < bytes.len() && bytes[i + 1] == b'[' {
            i += 1;
            continue;
        }
        if bytes[i] == b'[' {
            if let Some((_, target_start, target_end)) = find_md_link(bytes, i) {
                out.push(content[target_start..target_end].to_string());
                i = target_end + 1;
                continue;
            }
        }
        let ch = content[i..].chars().next().unwrap_or('\u{fffd}');
        i += ch.len_utf8();
    }
    out
}

fn build_path_remap(root: &Path, from: &str, to: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    let dest = root.join(to);
    if dest.is_file() || !dest.exists() {
        map.insert(from.to_string(), to.to_string());
        return map;
    }
    // Directory move: every file now under `to` used to live under `from`.
    let mut stack = vec![dest.clone()];
    while let Some(dir) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                stack.push(path);
                continue;
            }
            let Ok(rel_to) = path.strip_prefix(root) else {
                continue;
            };
            let rel_to = rel_to.to_string_lossy().replace('\\', "/");
            let suffix = rel_to
                .strip_prefix(to)
                .map(|s| s.trim_start_matches('/'))
                .unwrap_or("");
            let rel_from = if suffix.is_empty() {
                from.to_string()
            } else {
                format!("{from}/{suffix}")
            };
            map.insert(rel_from, rel_to);
        }
    }
    map
}

fn collect_markdown_paths(root: &Path) -> AppResult<Vec<String>> {
    let mut out = Vec::new();
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let name = entry.file_name().to_string_lossy().to_string();
            if path.is_dir() {
                if matches!(
                    name.as_str(),
                    ".git" | "node_modules" | "target" | "dist" | ".gitpaper"
                ) {
                    continue;
                }
                stack.push(path);
                continue;
            }
            let ext = path
                .extension()
                .map(|e| e.to_string_lossy().to_lowercase())
                .unwrap_or_default();
            if matches!(ext.as_str(), "md" | "markdown" | "mdx") {
                if let Ok(rel) = path.strip_prefix(root) {
                    out.push(rel.to_string_lossy().replace('\\', "/"));
                }
            }
        }
    }
    Ok(out)
}

fn remap_target(abs: &str, remap: &HashMap<String, String>) -> String {
    if let Some(next) = remap.get(abs) {
        return next.clone();
    }
    // Directory prefix: `notes/a.md` when `notes/` moved.
    let mut best: Option<(&str, &str)> = None;
    for (old, new) in remap {
        let prefix = format!("{old}/");
        if abs.starts_with(&prefix) {
            let longer = best.map(|(o, _)| old.len() > o.len()).unwrap_or(true);
            if longer {
                best = Some((old.as_str(), new.as_str()));
            }
        }
    }
    if let Some((old, new)) = best {
        return format!("{new}{}", &abs[old.len()..]);
    }
    abs.to_string()
}

/// Rewrites `[text](url)` / `![alt](url)` targets. Leaves autolinks and bare URLs alone.
fn rewrite_document_links(
    content: &str,
    doc_path: &str,
    resolve_as: &str,
    remap: &HashMap<String, String>,
) -> String {
    let mut out = String::with_capacity(content.len());
    let bytes = content.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        // Image marker is just punctuation in front of a normal link.
        if bytes[i] == b'!' && i + 1 < bytes.len() && bytes[i + 1] == b'[' {
            out.push('!');
            i += 1;
            continue;
        }
        if bytes[i] == b'[' {
            if let Some((_label_end, target_start, target_end)) = find_md_link(bytes, i) {
                let target = &content[target_start..target_end];
                let (path_part, anchor) = match target.split_once('#') {
                    Some((p, a)) => (p, Some(a)),
                    None => (target, None),
                };
                let replacement = if path_part.is_empty() || is_external(path_part) {
                    None
                } else {
                    let abs = resolve_relative(resolve_as, path_part);
                    let new_abs = remap_target(&abs, remap);
                    if new_abs != abs || resolve_as != doc_path {
                        let mut rel = relativize(doc_path, &new_abs);
                        if let Some(a) = anchor {
                            rel.push('#');
                            rel.push_str(a);
                        }
                        Some(rel)
                    } else {
                        None
                    }
                };

                out.push_str(&content[i..target_start]);
                out.push_str(replacement.as_deref().unwrap_or(target));
                out.push(')');
                i = target_end + 1;
                continue;
            }
        }

        // Copy one UTF-8 character (or a single byte on invalid sequences).
        let ch = content[i..].chars().next().unwrap_or('\u{fffd}');
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn find_md_link(bytes: &[u8], start: usize) -> Option<(usize, usize, usize)> {
    // start at '['
    let mut i = start + 1;
    let mut depth = 1i32;
    while i < bytes.len() {
        match bytes[i] {
            b'[' => depth += 1,
            b']' => {
                depth -= 1;
                if depth == 0 {
                    break;
                }
            }
            b'\\' => i += 1,
            _ => {}
        }
        i += 1;
    }
    if depth != 0 || i + 1 >= bytes.len() || bytes[i] != b']' || bytes[i + 1] != b'(' {
        return None;
    }
    let label_end = i;
    let target_start = i + 2;
    let mut j = target_start;
    let mut paren = 1i32;
    while j < bytes.len() {
        match bytes[j] {
            b'(' => paren += 1,
            b')' => {
                paren -= 1;
                if paren == 0 {
                    return Some((label_end, target_start, j));
                }
            }
            b'\\' => j += 1,
            _ => {}
        }
        j += 1;
    }
    None
}

fn check_anchor(
    path: &str,
    anchors: &[String],
    target: &str,
    line: usize,
    issues: &mut Vec<ReviewIssue>,
) {
    let slug = index::slugify(target.trim_start_matches('#'));
    if slug.is_empty() {
        return;
    }
    if !anchors.iter().any(|a| *a == slug) {
        issues.push(ReviewIssue {
            id: format!("broken_anchor:{path}:{line}:{target}"),
            severity: "warning".into(),
            kind: "broken_anchor".into(),
            path: path.to_string(),
            line: Some(line),
            message: format!("页内锚点不存在：{target}"),
            detail: None,
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::services::index::RepoIndex;

    #[test]
    fn relative_links_resolve_from_the_document_directory() {
        assert_eq!(
            resolve_relative("docs/guide.md", "../assets/a.png"),
            "assets/a.png"
        );
        assert_eq!(resolve_relative("README.md", "docs/a.md"), "docs/a.md");
        assert_eq!(resolve_relative("a/b/c.md", "./d.md"), "a/b/d.md");
    }

    #[test]
    fn relativize_round_trips_with_resolve_relative() {
        assert_eq!(
            relativize("2026-11/notes.md", "assets/images/a.png"),
            "../assets/images/a.png"
        );
        assert_eq!(relativize("docs/guide.md", "docs/images/a.png"), "images/a.png");
        assert_eq!(relativize("README.md", "assets/a.png"), "assets/a.png");
    }

    #[test]
    fn rewrite_updates_inbound_and_outbound_links_after_move() {
        let dir = std::env::temp_dir().join(format!("gitpaper-rewrite-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("notes")).unwrap();
        std::fs::create_dir_all(dir.join("assets")).unwrap();
        std::fs::write(dir.join("assets/a.png"), b"png").unwrap();
        std::fs::write(
            dir.join("notes/a.md"),
            "# A\n\n![图](../assets/a.png)\n",
        )
        .unwrap();
        std::fs::write(dir.join("README.md"), "see [A](notes/a.md#A)\n").unwrap();

        std::fs::create_dir_all(dir.join("archive")).unwrap();
        std::fs::rename(dir.join("notes/a.md"), dir.join("archive/a.md")).unwrap();
        let changed = rewrite_after_path_change(&dir, "notes/a.md", "archive/a.md").unwrap();
        assert!(changed >= 1);

        let moved = std::fs::read_to_string(dir.join("archive/a.md")).unwrap();
        assert!(
            moved.contains("](../assets/a.png)"),
            "outbound image path should stay correct: {moved}"
        );
        let readme = std::fs::read_to_string(dir.join("README.md")).unwrap();
        assert!(
            readme.contains("](archive/a.md#A)"),
            "inbound link should follow the move: {readme}"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn orphan_assets_are_detected_and_deletable() {
        let dir = std::env::temp_dir().join(format!("gitpaper-orphan-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("assets/images")).unwrap();
        std::fs::write(dir.join("assets/images/kept.png"), b"kept").unwrap();
        std::fs::write(dir.join("assets/images/orphan.png"), b"orphan").unwrap();
        std::fs::write(
            dir.join("README.md"),
            "![图](assets/images/kept.png)\n",
        )
        .unwrap();

        let mut index = RepoIndex::new();
        index.build(&dir).unwrap();
        let links = index.link_snapshot();

        let orphans = find_orphan_assets(&dir, &links).unwrap();
        assert_eq!(orphans, vec!["assets/images/orphan.png".to_string()]);

        assert!(delete_asset_if_orphan(&dir, "assets/images/orphan.png", &links, None).unwrap());
        assert!(!dir.join("assets/images/orphan.png").exists());
        assert!(
            !delete_asset_if_orphan(&dir, "assets/images/kept.png", &links, None).unwrap(),
            "referenced asset must stay"
        );
        assert!(dir.join("assets/images/kept.png").is_file());

        // Ignoring the only referencing document lets the editor clean up
        // before the on-disk index catches up.
        assert!(delete_asset_if_orphan(
            &dir,
            "assets/images/kept.png",
            &links,
            Some("README.md"),
        )
        .unwrap());
        assert!(!dir.join("assets/images/kept.png").exists());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn alongside_assets_move_with_the_document() {
        let dir = std::env::temp_dir().join(format!("gitpaper-along-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("notes/assets")).unwrap();
        std::fs::write(dir.join("notes/assets/pic.png"), b"png").unwrap();
        std::fs::write(
            dir.join("notes/a.md"),
            "# A\n\n![图](assets/pic.png)\n",
        )
        .unwrap();

        std::fs::create_dir_all(dir.join("archive")).unwrap();
        std::fs::rename(dir.join("notes/a.md"), dir.join("archive/a.md")).unwrap();
        rewrite_after_path_change(&dir, "notes/a.md", "archive/a.md").unwrap();

        assert!(
            dir.join("archive/assets/pic.png").is_file(),
            "alongside asset should move next to the document"
        );
        assert!(!dir.join("notes/assets/pic.png").exists());
        let moved = std::fs::read_to_string(dir.join("archive/a.md")).unwrap();
        assert!(
            moved.contains("](assets/pic.png)"),
            "link should stay document-relative: {moved}"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn external_targets_are_not_resolved_locally() {
        assert!(is_external("https://example.com"));
        assert!(is_external("mailto:a@b.com"));
        assert!(!is_external("docs/a.md"));
        assert!(!is_external("#anchor"));
    }

    /// Regression: an image that exists on disk must never be reported missing.
    #[test]
    fn existing_image_is_not_reported_missing() {
        let dir = std::env::temp_dir().join(format!("gitpaper-links-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("assets/images")).unwrap();
        std::fs::write(dir.join("assets/images/image-3.png"), b"png").unwrap();
        std::fs::write(
            dir.join("README.md"),
            "# 文档\n\n![图](assets/images/image-3.png)\n",
        )
        .unwrap();

        let mut index = RepoIndex::new();
        index.build(&dir).unwrap();

        let mut issues = Vec::new();
        check_links(&dir, &index.link_snapshot(), &mut issues);
        assert!(issues.is_empty(), "存在文件却被报告缺失: {issues:?}");

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A genuinely missing target must still be reported.
    #[test]
    fn missing_image_is_reported() {
        let dir = std::env::temp_dir().join(format!("gitpaper-links-miss-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("README.md"), "![图](assets/images/none.png)\n").unwrap();

        let mut index = RepoIndex::new();
        index.build(&dir).unwrap();

        let mut issues = Vec::new();
        check_links(&dir, &index.link_snapshot(), &mut issues);
        assert_eq!(issues.len(), 1);
        assert_eq!(issues[0].kind, "broken_link");

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A broken link in a file outside the publish set must not block it.
    ///
    /// Regression: the publish review used to scan the whole repository, so an
    /// already-broken link in an untouched document blocked an unrelated
    /// publish — and the panel offered no way to fix it.
    #[test]
    fn out_of_scope_document_does_not_block_publish() {
        let dir = std::env::temp_dir().join(format!("gitpaper-scope-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("notes")).unwrap();
        std::fs::write(dir.join("README.md"), "# 首页\n\n正常内容\n").unwrap();
        std::fs::write(
            dir.join("notes/old.md"),
            "![图](assets/images/missing.png)\n",
        )
        .unwrap();

        let mut index = RepoIndex::new();
        index.build(&dir).unwrap();

        let mut scope = HashSet::new();
        scope.insert("README.md".to_string());

        let mut issues = Vec::new();
        check_links_scoped(
            &dir,
            &index.link_snapshot(),
            Some(&scope),
            &HashSet::new(),
            &mut issues,
        );
        assert!(issues.is_empty(), "范围外文件不应阻断发布: {issues:?}");

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Deleting a file must surface links to it, even from untouched documents.
    #[test]
    fn links_to_a_deleted_file_are_reported() {
        let dir = std::env::temp_dir().join(format!("gitpaper-del-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("README.md"), "见 [指南](guide.md)\n").unwrap();
        std::fs::write(dir.join("guide.md"), "# 指南\n").unwrap();

        let mut index = RepoIndex::new();
        index.build(&dir).unwrap();

        // Simulate the publish deleting guide.md while only README is edited.
        std::fs::remove_file(dir.join("guide.md")).unwrap();
        let mut scope = HashSet::new();
        scope.insert("README.md".to_string());
        let mut removed = HashSet::new();
        removed.insert("guide.md".to_string());

        let mut issues = Vec::new();
        check_links_scoped(
            &dir,
            &index.link_snapshot(),
            Some(&scope),
            &removed,
            &mut issues,
        );
        assert_eq!(issues.len(), 1);
        assert_eq!(issues[0].kind, "broken_link");

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A malformed escape must not panic on a multi-byte character.
    #[test]
    fn malformed_percent_escape_is_left_alone() {
        assert_eq!(percent_decode("a%中b.png"), "a%中b.png");
        assert_eq!(percent_decode("100%.png"), "100%.png");
        assert_eq!(percent_decode("a%2"), "a%2");
    }

    /// Images written as HTML (resized / side-by-side) or through a reference
    /// definition are still real references and must not be treated as orphans.
    #[test]
    fn html_and_reference_images_are_not_orphans() {
        let dir = std::env::temp_dir().join(format!(
            "gitpaper-links-html-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("assets/images")).unwrap();
        std::fs::write(dir.join("assets/images/resized.png"), b"png").unwrap();
        std::fs::write(dir.join("assets/images/referenced.png"), b"png").unwrap();
        std::fs::write(
            dir.join("README.md"),
            "# 文档\n\n<img src=\"assets/images/resized.png\" width=\"240\" />\n\n\
             ![图][shot]\n\n[shot]: assets/images/referenced.png\n",
        )
        .unwrap();

        let mut index = RepoIndex::new();
        index.build(&dir).unwrap();

        let orphans = find_orphan_assets(&dir, &index.link_snapshot()).unwrap();
        assert!(orphans.is_empty(), "unexpected orphans: {orphans:?}");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn valid_percent_escape_is_decoded() {
        assert_eq!(percent_decode("my%20file.png"), "my file.png");
        assert_eq!(percent_decode("%E5%9B%BE.png"), "图.png");
    }

    /// A link written in a subdirectory resolves against that directory.
    #[test]
    fn subdirectory_links_resolve_against_their_own_directory() {
        let dir = std::env::temp_dir().join(format!("gitpaper-sub-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("assets/images")).unwrap();
        std::fs::create_dir_all(dir.join("notes")).unwrap();
        std::fs::write(dir.join("assets/images/a.png"), b"png").unwrap();
        // From notes/, the image is one level up.
        std::fs::write(dir.join("notes/a.md"), "![图](../assets/images/a.png)\n").unwrap();
        // The same text without `..` points at notes/assets/..., which is wrong.
        std::fs::write(dir.join("notes/b.md"), "![图](assets/images/a.png)\n").unwrap();

        let mut index = RepoIndex::new();
        index.build(&dir).unwrap();

        let mut issues = Vec::new();
        check_links(&dir, &index.link_snapshot(), &mut issues);
        assert_eq!(issues.len(), 1, "只有 b.md 的写法是错的: {issues:?}");
        assert_eq!(issues[0].path, "notes/b.md");

        let _ = std::fs::remove_dir_all(&dir);
    }
}
