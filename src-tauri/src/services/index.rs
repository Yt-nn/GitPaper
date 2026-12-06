use std::collections::HashMap;
use std::path::{Path, PathBuf};

use crate::error::AppResult;
use crate::models::{DocIndex, DocReminder, IndexHit, IndexLink, IndexSection, RepoIndexStatus};

/// Directories that never contain user documentation worth indexing.
const IGNORED_DIRS: &[&str] = &[
    ".git",
    "node_modules",
    "target",
    "dist",
    "build",
    ".next",
    ".venv",
    "venv",
    "__pycache__",
    ".cache",
    ".idea",
    ".vscode",
];

/// Upper bound on indexed files. A repository with more Markdown than this is
/// almost certainly generated output, and indexing it would only slow startup.
const MAX_DOCS: usize = 5_000;

/// Upper bound on a single file. Larger files are skipped rather than read into
/// memory, since they are usually data dumps rather than prose.
const MAX_FILE_BYTES: u64 = 2 * 1024 * 1024;

/// In-memory index of every Markdown document in the workspace.
///
/// The index is the shared foundation for publish review, document health and
/// repository Q&A: all three need the same headings, links and front matter, so
/// parsing once avoids three independent scans of the repository.
#[derive(Default)]
pub struct RepoIndex {
    docs: HashMap<String, DocIndex>,
    built_at: i64,
}

impl RepoIndex {
    pub fn new() -> Self {
        Self::default()
    }

    /// Full rebuild. Used when a workspace is opened or the index is missing.
    pub fn build(&mut self, root: &Path) -> AppResult<RepoIndexStatus> {
        self.docs.clear();
        let mut files = Vec::new();
        collect_markdown(root, root, &mut files, 0);

        for path in files {
            if self.docs.len() >= MAX_DOCS {
                break;
            }
            if let Some(doc) = parse_file(root, &path) {
                self.docs.insert(doc.path.clone(), doc);
            }
        }

        self.built_at = chrono::Utc::now().timestamp();
        Ok(self.status())
    }

    /// Re-parses only the given paths. Deleted files are dropped.
    ///
    /// The watcher reports a burst of paths after a bulk copy; re-reading just
    /// those keeps the index fresh without rescanning the whole repository.
    pub fn refresh(&mut self, root: &Path, paths: &[String]) -> AppResult<RepoIndexStatus> {
        for relative in paths {
            let absolute =
                match crate::services::workspace::WorkspaceService::resolve(root, relative) {
                    Ok(path) => path,
                    Err(_) => continue,
                };
            if !absolute.is_file() || !is_markdown(relative) {
                self.docs.remove(relative);
                continue;
            }
            match parse_file(root, &absolute) {
                Some(doc) => {
                    self.docs.insert(doc.path.clone(), doc);
                }
                None => {
                    self.docs.remove(relative);
                }
            }
        }
        self.built_at = chrono::Utc::now().timestamp();
        Ok(self.status())
    }

    /// True once a build has completed, even when the repository has no
    /// Markdown files. Used to avoid syncing reminders against an empty index
    /// that has simply not been built yet.
    pub fn is_built(&self) -> bool {
        self.built_at > 0
    }

    pub fn status(&self) -> RepoIndexStatus {
        RepoIndexStatus {
            docs: self.docs.len(),
            sections: self.docs.values().map(|d| d.sections.len()).sum(),
            links: self.docs.values().map(|d| d.links.len()).sum(),
            built_at: self.built_at,
        }
    }

    /// Iterates over every indexed document.
    pub fn docs(&self) -> impl Iterator<Item = &DocIndex> {
        self.docs.values()
    }

    /// Retrieves the sections most relevant to a question.
    ///
    /// Retrieval is section-level rather than document-level: a 2000-line
    /// handbook would otherwise consume the whole context budget for one
    /// paragraph that happens to match. Each chunk carries its heading so the
    /// answer can cite `path#section` and the UI can jump there.
    pub fn retrieve(&self, query: &str, limit: usize) -> Vec<RetrievedChunk> {
        let terms = query_terms(query);
        if terms.is_empty() {
            return Vec::new();
        }

        let mut scored: Vec<(i32, RetrievedChunk)> = Vec::new();

        for doc in self.docs.values() {
            let sections = split_sections(&doc.text);
            let title_lower = doc.title.as_deref().unwrap_or("").to_lowercase();

            for section in sections {
                let body_lower = section.raw.to_lowercase();
                let heading_lower = section.label.to_lowercase();

                let mut score = 0i32;
                let mut matched = 0usize;
                for term in &terms {
                    let mut hit = 0;
                    if heading_lower.contains(term.as_str()) {
                        hit += 40;
                    }
                    if body_lower.contains(term.as_str()) {
                        hit += 10;
                    }
                    if hit > 0 {
                        matched += 1;
                        score += hit;
                    }
                }
                // Require at least half the terms: a single common word would
                // otherwise pull in unrelated sections and dilute the answer.
                if matched == 0 || matched * 2 < terms.len() {
                    continue;
                }
                if title_lower.contains(terms[0].as_str()) {
                    score += 15;
                }

                // Trim the chunk so one huge section cannot crowd out others.
                let text: String = section.raw.chars().take(2_000).collect();
                scored.push((
                    score,
                    RetrievedChunk {
                        path: doc.path.clone(),
                        title: doc.title.clone(),
                        section: if section.key.is_empty() {
                            None
                        } else {
                            Some(section.label.trim_start_matches('#').trim().to_string())
                        },
                        line: section_line(&doc.text, &section.raw),
                        text,
                    },
                ));
            }
        }

        scored.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.path.cmp(&b.1.path)));
        scored
            .into_iter()
            .take(limit)
            .map(|(_, chunk)| chunk)
            .collect()
    }

    /// Keyword search across titles, headings and body text.
    ///
    /// Deliberately simple: substring matching with a title/heading boost. It
    /// needs no model, works offline, and is fast enough to run on every
    /// keystroke for repositories of a few thousand documents.
    pub fn search(&self, query: &str, limit: usize) -> Vec<IndexHit> {
        let needle = query.trim().to_lowercase();
        if needle.is_empty() {
            return Vec::new();
        }
        let terms: Vec<&str> = needle.split_whitespace().collect();

        let mut hits = Vec::new();
        for doc in self.docs.values() {
            let title_lower = doc.title.as_deref().unwrap_or("").to_lowercase();
            let body_lower = doc.text.to_lowercase();

            let mut score = 0i32;
            let mut matched_all = true;
            for term in &terms {
                let mut term_score = 0;
                if title_lower.contains(term) {
                    term_score += 60;
                }
                if doc
                    .sections
                    .iter()
                    .any(|s| s.title.to_lowercase().contains(term))
                {
                    term_score += 30;
                }
                if body_lower.contains(term) {
                    term_score += 10;
                }
                if term_score == 0 {
                    matched_all = false;
                    break;
                }
                score += term_score;
            }
            if !matched_all {
                continue;
            }

            // Prefer the section whose heading matches, so the result points at
            // the most relevant part of a long document.
            let section = doc
                .sections
                .iter()
                .find(|s| terms.iter().any(|t| s.title.to_lowercase().contains(t)));

            let (snippet, line) = match section {
                Some(section) => (section.title.clone(), Some(section.line)),
                None => match snippet_for(&doc.text, &terms) {
                    Some((text, line)) => (text, Some(line)),
                    None => (String::new(), None),
                },
            };

            hits.push(IndexHit {
                path: doc.path.clone(),
                title: doc.title.clone(),
                section: section.map(|s| s.title.clone()),
                line,
                snippet,
                score,
            });
        }

        hits.sort_by(|a, b| b.score.cmp(&a.score).then_with(|| a.path.cmp(&b.path)));
        hits.truncate(limit);
        hits
    }
}

/// Splits a question into searchable terms.
///
/// Chinese has no spaces, so splitting on whitespace alone would turn
/// 「这个项目的部署流程是什么」 into one long term that matches nothing. CJK runs
/// are therefore broken into overlapping bigrams, which is the standard cheap
/// approach for Chinese retrieval without a tokenizer dependency.
fn query_terms(query: &str) -> Vec<String> {
    let mut terms: Vec<String> = Vec::new();
    let mut cjk_run: Vec<char> = Vec::new();
    let mut latin = String::new();

    fn flush_cjk(run: &mut Vec<char>, out: &mut Vec<String>) {
        if run.len() >= 2 {
            for window in run.windows(2) {
                let term: String = window.iter().collect();
                if !out.contains(&term) {
                    out.push(term);
                }
            }
        } else if let Some(ch) = run.first() {
            let term = ch.to_string();
            if !out.contains(&term) {
                out.push(term);
            }
        }
        run.clear();
    }

    fn flush_latin(word: &mut String, out: &mut Vec<String>) {
        if word.chars().count() >= 2 && !out.contains(word) {
            out.push(word.clone());
        }
        word.clear();
    }

    for ch in query.to_lowercase().chars() {
        if is_cjk(ch) {
            flush_latin(&mut latin, &mut terms);
            cjk_run.push(ch);
            continue;
        }
        flush_cjk(&mut cjk_run, &mut terms);
        if ch.is_whitespace() || ch.is_ascii_punctuation() {
            flush_latin(&mut latin, &mut terms);
            continue;
        }
        latin.push(ch);
    }
    flush_cjk(&mut cjk_run, &mut terms);
    flush_latin(&mut latin, &mut terms);

    terms
}

fn is_cjk(ch: char) -> bool {
    matches!(ch as u32,
        0x4E00..=0x9FFF     // CJK Unified Ideographs
        | 0x3400..=0x4DBF   // Extension A
        | 0xF900..=0xFAFF   // Compatibility Ideographs
    )
}

/// Compact view of one document's links and anchors.
///
/// Link checking needs the whole repository but not the document bodies, so the
/// review takes this snapshot instead of cloning the full index (which would
/// copy every file's text).
#[derive(Clone)]
pub struct DocLinkSnapshot {
    pub path: String,
    pub links: Vec<IndexLink>,
    pub anchors: Vec<String>,
}

impl RepoIndex {
    pub fn link_snapshot(&self) -> Vec<DocLinkSnapshot> {
        self.docs
            .values()
            .map(|doc| DocLinkSnapshot {
                path: doc.path.clone(),
                links: doc.links.clone(),
                anchors: doc.sections.iter().map(|s| s.anchor.clone()).collect(),
            })
            .collect()
    }
}

/// One section of text retrieved for a question, with enough metadata to cite
/// it and to jump back to the exact heading.
#[derive(Debug, Clone)]
pub struct RetrievedChunk {
    pub path: String,
    pub title: Option<String>,
    pub section: Option<String>,
    pub line: usize,
    pub text: String,
}

/// Finds the 1-based line where a section's raw text starts.
///
/// The section splitter does not track line numbers, so this locates the
/// heading line by searching for the section's first line. Duplicate headings
/// resolve to the first occurrence, which matches how anchors behave.
fn section_line(text: &str, raw: &str) -> usize {
    let first = raw.lines().next().unwrap_or("").trim();
    if first.is_empty() {
        return 1;
    }
    text.lines()
        .position(|line| line.trim() == first)
        .map(|index| index + 1)
        .unwrap_or(1)
}

/// Returns a one-line excerpt around the first matching term.
fn snippet_for(text: &str, terms: &[&str]) -> Option<(String, usize)> {
    for (index, line) in text.lines().enumerate() {
        let lower = line.to_lowercase();
        if terms.iter().any(|term| lower.contains(term)) {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            let snippet: String = trimmed.chars().take(160).collect();
            return Some((snippet, index + 1));
        }
    }
    None
}

fn collect_markdown(root: &Path, dir: &Path, out: &mut Vec<PathBuf>, depth: usize) {
    if depth > 24 || out.len() >= MAX_DOCS {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        if path.is_dir() {
            if IGNORED_DIRS.contains(&name.as_str()) {
                continue;
            }
            collect_markdown(root, &path, out, depth + 1);
        } else if is_markdown(&name) {
            let size = entry.metadata().map(|m| m.len()).unwrap_or(0);
            if size > 0 && size <= MAX_FILE_BYTES {
                out.push(path);
            }
        }
    }
}

fn is_markdown(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.ends_with(".md") || lower.ends_with(".markdown") || lower.ends_with(".mdx")
}

/// True when the path points at a Markdown document.
pub fn is_markdown_path(path: &str) -> bool {
    is_markdown(path)
}

/// Normalized key used to match the same heading across two versions.
pub fn normalize_key(title: &str) -> String {
    title
        .trim()
        .to_lowercase()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .trim_end_matches([':', '：'])
        .to_string()
}

fn parse_file(root: &Path, path: &Path) -> Option<DocIndex> {
    let content = std::fs::read_to_string(path).ok()?;
    let relative = crate::services::workspace::WorkspaceService::to_relative(root, path).ok()?;
    let metadata = std::fs::metadata(path).ok();
    let modified_at = metadata
        .as_ref()
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    let size = metadata.map(|m| m.len()).unwrap_or(0);

    Some(parse_document(relative, content, modified_at, size))
}

/// Parses one Markdown document into index metadata.
///
/// This is intentionally a line scanner rather than a full CommonMark parser:
/// the index only needs headings, links and code fences, and a scanner keeps
/// the cost proportional to file size without pulling in a parser dependency.
pub fn parse_document(path: String, content: String, modified_at: i64, size: u64) -> DocIndex {
    let normalized = content.replace("\r\n", "\n");
    let lines: Vec<&str> = normalized.split('\n').collect();

    let mut sections = Vec::new();
    let mut links = Vec::new();
    let mut reminders = Vec::new();
    let mut code_langs: Vec<String> = Vec::new();
    let mut has_front_matter = false;
    let mut in_fence = false;
    let mut fence_marker = String::new();
    let mut front_matter_end = 0usize;

    // Front matter must start on the very first line.
    if lines.first().map(|l| l.trim()) == Some("---") {
        if let Some(end) = lines
            .iter()
            .enumerate()
            .skip(1)
            .find(|(_, line)| line.trim() == "---" || line.trim() == "...")
            .map(|(index, _)| index)
        {
            has_front_matter = true;
            front_matter_end = end + 1;
        }
    }

    for (index, raw) in lines.iter().enumerate() {
        let line_no = index + 1;
        if index < front_matter_end {
            continue;
        }
        let trimmed = raw.trim_start();

        // Fenced code blocks: track the marker so a `#` inside code is not
        // mistaken for a heading.
        if let Some(rest) = trimmed
            .strip_prefix("```")
            .or_else(|| trimmed.strip_prefix("~~~"))
        {
            if in_fence {
                in_fence = false;
                fence_marker.clear();
            } else {
                in_fence = true;
                fence_marker = trimmed.chars().take(3).collect();
                let lang = rest.trim().split_whitespace().next().unwrap_or("");
                if !lang.is_empty() && !code_langs.iter().any(|l| l == lang) {
                    code_langs.push(lang.to_string());
                }
            }
            continue;
        }
        if in_fence {
            continue;
        }

        if let Some((level, title)) = parse_heading(trimmed) {
            sections.push(IndexSection {
                level,
                anchor: slugify(&title),
                title,
                line: line_no,
            });
            continue;
        }

        collect_links(raw, line_no, &mut links);

        // Reminders live inside task list items. Parsing them here means the
        // watcher keeps the reminder queue in sync with no extra file scan.
        if let Some(parsed) = parse_task_reminder(raw) {
            reminders.push(DocReminder {
                path: path.clone(),
                line: line_no,
                text: parsed.text,
                due_at: parsed.due_at,
                due_text: parsed.due_text,
            });
        }
    }

    // The document title is the first H1, falling back to the first heading.
    let title = sections
        .iter()
        .find(|s| s.level == 1)
        .or_else(|| sections.first())
        .map(|s| s.title.clone());

    let words = normalized
        .split_whitespace()
        .filter(|w| !w.is_empty())
        .count();

    DocIndex {
        path,
        title,
        sections,
        links,
        code_langs,
        has_front_matter,
        words,
        modified_at,
        size,
        reminders,
        text: normalized,
    }
}

/// One heading-delimited chunk of a document, used for section-level diffing.
pub struct RawSection {
    pub key: String,
    pub label: String,
    /// Full section text including the heading line.
    pub raw: String,
}

/// Splits Markdown into preamble + heading sections.
///
/// Mirrors the frontend's `splitMarkdownSections` so the publish review and the
/// conflict resolver agree on what a "section" is.
pub fn split_sections(content: &str) -> Vec<RawSection> {
    let normalized = content.replace("\r\n", "\n");
    if normalized.trim().is_empty() {
        return Vec::new();
    }

    let mut sections: Vec<RawSection> = Vec::new();
    let mut current: Option<(String, String, Vec<String>)> = None;
    let mut in_fence = false;

    let flush = |current: &mut Option<(String, String, Vec<String>)>,
                 sections: &mut Vec<RawSection>| {
        if let Some((key, label, lines)) = current.take() {
            let raw = lines.join("\n").trim_end().to_string();
            if raw.is_empty() && key.is_empty() {
                return;
            }
            sections.push(RawSection {
                key,
                label,
                raw: if raw.is_empty() {
                    raw
                } else {
                    format!("{raw}\n")
                },
            });
        }
    };

    for line in normalized.split('\n') {
        let trimmed = line.trim_start();
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            in_fence = !in_fence;
        }

        if !in_fence {
            if let Some((_, title)) = parse_heading(trimmed) {
                flush(&mut current, &mut sections);
                current = Some((
                    normalize_key(&title),
                    line.trim().to_string(),
                    vec![line.to_string()],
                ));
                continue;
            }
        }

        match current.as_mut() {
            Some((_, _, lines)) => lines.push(line.to_string()),
            None => current = Some((String::new(), "文首".to_string(), vec![line.to_string()])),
        }
    }
    flush(&mut current, &mut sections);
    sections
}

fn parse_heading(line: &str) -> Option<(u8, String)> {
    if !line.starts_with('#') {
        return None;
    }
    let level = line.chars().take_while(|c| *c == '#').count();
    if level == 0 || level > 6 {
        return None;
    }
    let rest = &line[level..];
    // ATX headings require a space after the hashes.
    if !rest.starts_with(' ') && !rest.is_empty() {
        return None;
    }
    let title = rest.trim().trim_end_matches('#').trim();
    if title.is_empty() {
        return None;
    }
    Some((level as u8, title.to_string()))
}

/// Extracts inline links and images from one line.
///
/// Inline code spans are skipped so `[x](y)` inside backticks is not reported
/// as a real link.
fn collect_links(line: &str, line_no: usize, out: &mut Vec<IndexLink>) {
    let bytes: Vec<char> = line.chars().collect();
    let mut index = 0usize;
    let mut in_code = false;

    while index < bytes.len() {
        let ch = bytes[index];
        if ch == '`' {
            in_code = !in_code;
            index += 1;
            continue;
        }
        if in_code {
            index += 1;
            continue;
        }

        let is_image = ch == '!' && bytes.get(index + 1) == Some(&'[');
        if ch == '[' || is_image {
            let open = if is_image { index + 1 } else { index };
            if let Some((text, target, next)) = parse_link_target(&bytes, open) {
                out.push(IndexLink {
                    target,
                    kind: if is_image { "image" } else { "link" }.to_string(),
                    text,
                    line: line_no,
                });
                index = next;
                continue;
            }
        }
        index += 1;
    }
}

/// Parses `[text](target)` starting at the `[` position.
///
/// Returns the label, the target and the index just past the closing paren.
fn parse_link_target(chars: &[char], open: usize) -> Option<(String, String, usize)> {
    let mut depth = 0i32;
    let mut close = None;
    for (offset, ch) in chars.iter().enumerate().skip(open) {
        match ch {
            '[' => depth += 1,
            ']' => {
                depth -= 1;
                if depth == 0 {
                    close = Some(offset);
                    break;
                }
            }
            _ => {}
        }
    }
    let close = close?;
    if chars.get(close + 1) != Some(&'(') {
        return None;
    }
    let mut depth = 0i32;
    let mut end = None;
    for (offset, ch) in chars.iter().enumerate().skip(close + 1) {
        match ch {
            '(' => depth += 1,
            ')' => {
                depth -= 1;
                if depth == 0 {
                    end = Some(offset);
                    break;
                }
            }
            _ => {}
        }
    }
    let end = end?;
    let text: String = chars[open + 1..close].iter().collect();
    let target: String = chars[close + 2..end].iter().collect();
    let target = target.trim();
    // Drop an optional title: `(url "title")`.
    let target = target.split_whitespace().next().unwrap_or("").to_string();
    if target.is_empty() {
        return None;
    }
    Some((text.trim().to_string(), target, end + 1))
}

/// One reminder parsed from a task list item.
struct TaskReminder {
    text: String,
    due_at: i64,
    due_text: String,
}

/// Parses `- [ ] 交稿 @提醒(2026-12-05 09:00)`.
///
/// Only unchecked GFM task items create reminders: checking the box is the
/// user's "done" signal, so a completed item must not keep firing. The marker
/// is plain text, which keeps the document valid Markdown everywhere else.
fn parse_task_reminder(line: &str) -> Option<TaskReminder> {
    let content = task_item_content(line)?;
    let (start, end, raw_due) = find_reminder_marker(content)?;
    let (due_at, due_text) = parse_due_at(raw_due)?;

    let mut text = String::new();
    text.push_str(&content[..start]);
    text.push_str(&content[end..]);
    let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let text = if text.is_empty() {
        "未命名提醒".to_string()
    } else {
        text
    };

    Some(TaskReminder {
        text,
        due_at,
        due_text,
    })
}

/// Returns the text after the checkbox of an unchecked task item.
fn task_item_content(line: &str) -> Option<&str> {
    let mut rest = line.trim_start();
    // Blockquote prefixes can stack: `> > - [ ] ...`.
    while let Some(after) = rest.strip_prefix('>') {
        rest = after.trim_start();
    }

    let rest = if let Some(after) = rest
        .strip_prefix("- ")
        .or_else(|| rest.strip_prefix("* "))
        .or_else(|| rest.strip_prefix("+ "))
    {
        after
    } else {
        // Ordered task: `1. [ ] ...` or `1) [ ] ...`.
        let digits = rest.chars().take_while(|c| c.is_ascii_digit()).count();
        if digits == 0 {
            return None;
        }
        let after_digits = &rest[digits..];
        after_digits
            .strip_prefix(". ")
            .or_else(|| after_digits.strip_prefix(") "))?
    };

    // Only `[ ]` is active. `[x]` / `[X]` means the user already handled it.
    let content = rest.trim_start().strip_prefix("[ ]")?;
    Some(content.trim_start())
}

/// Finds `@提醒(...)` or `@remind(...)`, ignoring inline code spans.
///
/// Returns `(start, end, inside)`, where `start..end` covers the whole marker
/// including the tag and parentheses. A Chinese IME easily produces the
/// full-width `＠`, `（`, `）` and `：` variants; accepting them here keeps the
/// backend in sync with the editor chip instead of silently dropping a marker
/// the editor already rendered.
fn find_reminder_marker(content: &str) -> Option<(usize, usize, &str)> {
    let mut in_code = false;

    for (offset, ch) in content.char_indices() {
        if ch == '`' {
            in_code = !in_code;
            continue;
        }
        if in_code || (ch != '@' && ch != '＠') {
            continue;
        }

        let rest = &content[offset..];
        let bytes = rest.as_bytes();
        let starts_with = |prefix: &str| {
            bytes
                .get(..prefix.len())
                .map(|head| head.eq_ignore_ascii_case(prefix.as_bytes()))
                .unwrap_or(false)
        };
        let tag_len = if starts_with("@提醒") {
            "@提醒".len()
        } else if starts_with("＠提醒") {
            "＠提醒".len()
        } else if starts_with("@remind") {
            "@remind".len()
        } else if starts_with("＠remind") {
            "＠remind".len()
        } else {
            continue;
        };

        let after_tag = &rest[tag_len..];
        let trimmed = after_tag.trim_start();
        let gap = after_tag.len() - trimmed.len();
        // A bare `@提醒` in prose is not a marker; keep scanning instead of
        // giving up on the whole line.
        let open_len = if trimmed.starts_with('(') {
            '('.len_utf8()
        } else if trimmed.starts_with('（') {
            '（'.len_utf8()
        } else {
            continue;
        };
        let after_open = &trimmed[open_len..];
        let Some(close) = after_open.find(|c: char| c == ')' || c == '）') else {
            continue;
        };
        let close_len = after_open[close..].chars().next()?.len_utf8();

        let open = offset + tag_len + gap;
        let close_abs = open + open_len + close;
        return Some((
            offset,
            close_abs + close_len,
            &content[open + open_len..close_abs],
        ));
    }

    None
}

/// Parses `2026-12-05 09:00`, `2026-12-05T09:00` or `2026-12-05`.
///
/// A date without a time defaults to 09:00 local time. Times are interpreted in
/// the local timezone, which is what a writer means when they type a reminder.
fn parse_due_at(raw: &str) -> Option<(i64, String)> {
    use chrono::TimeZone as _;

    let raw = raw.trim().replace('：', ":");
    let (date_part, time_part) = if let Some((date, time)) = raw.split_once('T') {
        (date.trim(), Some(time.trim()))
    } else {
        let mut parts = raw.split_whitespace();
        let date = parts.next().unwrap_or(raw.as_str());
        let time = parts.next();
        (date, time)
    };

    let date = chrono::NaiveDate::parse_from_str(date_part, "%Y-%m-%d").ok()?;
    let time = match time_part {
        Some(value) if !value.is_empty() => parse_clock(value)?,
        _ => chrono::NaiveTime::from_hms_opt(9, 0, 0)?,
    };

    let naive = date.and_time(time);
    // `earliest()` handles ambiguous local times; a non-existent time (DST gap)
    // yields None and the marker is ignored rather than firing at the wrong hour.
    let local = chrono::Local.from_local_datetime(&naive).earliest()?;
    Some((
        local.timestamp(),
        format!("{} {}", date.format("%Y-%m-%d"), time.format("%H:%M")),
    ))
}

/// Parses `9:00` as well as `09:00`.
///
/// The editor accepts one-digit hours, and chrono's `%H` padding rules are
/// easy to get wrong across versions, so parse the clock by hand.
fn parse_clock(raw: &str) -> Option<chrono::NaiveTime> {
    let mut parts = raw.trim().split(':');
    let hour: u32 = parts.next()?.trim().parse().ok()?;
    let minute: u32 = parts.next()?.trim().parse().ok()?;
    if parts.next().is_some() {
        return None;
    }
    chrono::NaiveTime::from_hms_opt(hour, minute, 0)
}

/// GitHub-compatible heading anchor.
///
/// Mirrors `github-slugger`: lowercase, keep letters/digits/`-`/`_`, turn each
/// space into a hyphen, drop everything else. Repeated hyphens are *not*
/// collapsed, because GitHub does not collapse them either — a link that only
/// works under a forgiving slugger would still 404 on the real site.
pub fn slugify(title: &str) -> String {
    let mut out = String::new();
    for ch in title.chars() {
        if ch.is_alphanumeric() || ch == '-' || ch == '_' {
            out.extend(ch.to_lowercase());
        } else if ch == ' ' {
            out.push('-');
        }
        // All other punctuation is dropped, matching GitHub's slugger.
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(content: &str) -> DocIndex {
        parse_document("doc.md".into(), content.into(), 0, 0)
    }

    #[test]
    fn headings_are_indexed_with_anchors() {
        let doc = parse("# 标题\n\n正文\n\n## 安装步骤\n");
        assert_eq!(doc.title.as_deref(), Some("标题"));
        assert_eq!(doc.sections.len(), 2);
        assert_eq!(doc.sections[1].anchor, "安装步骤");
        assert_eq!(doc.sections[1].level, 2);
    }

    #[test]
    fn headings_inside_code_fences_are_ignored() {
        let doc = parse("# 真标题\n\n```bash\n# 这是注释\n```\n");
        assert_eq!(doc.sections.len(), 1);
        assert_eq!(doc.code_langs, vec!["bash"]);
    }

    #[test]
    fn links_and_images_are_collected() {
        let doc = parse("[文档](docs/a.md) 和 ![图](assets/a.png)\n");
        assert_eq!(doc.links.len(), 2);
        assert_eq!(doc.links[0].kind, "link");
        assert_eq!(doc.links[0].target, "docs/a.md");
        assert_eq!(doc.links[1].kind, "image");
    }

    #[test]
    fn links_inside_inline_code_are_ignored() {
        let doc = parse("写作 `[x](y.md)` 不是链接\n");
        assert!(doc.links.is_empty());
    }

    #[test]
    fn front_matter_is_detected_and_skipped() {
        let doc = parse("---\ntitle: 测试\n---\n\n# 正文标题\n");
        assert!(doc.has_front_matter);
        assert_eq!(doc.sections.len(), 1);
        assert_eq!(doc.sections[0].title, "正文标题");
    }

    #[test]
    fn search_prefers_title_matches() {
        let mut index = RepoIndex::new();
        index.docs.insert(
            "a.md".into(),
            parse_document("a.md".into(), "# 部署指南\n\n内容\n".into(), 0, 0),
        );
        index.docs.insert(
            "b.md".into(),
            parse_document("b.md".into(), "# 其他\n\n部署相关内容\n".into(), 0, 0),
        );
        let hits = index.search("部署", 10);
        assert_eq!(hits.len(), 2);
        assert_eq!(hits[0].path, "a.md");
    }

    #[test]
    fn slug_matches_github_style() {
        assert_eq!(slugify("Hello World"), "hello-world");
        assert_eq!(slugify("安装 / 配置"), "安装--配置");
        assert_eq!(slugify("API: 参考"), "api-参考");
    }

    #[test]
    fn chinese_questions_split_into_bigrams() {
        let terms = query_terms("部署流程");
        assert!(terms.contains(&"部署".to_string()));
        assert!(terms.contains(&"署流".to_string()));
        assert!(terms.contains(&"流程".to_string()));
    }

    #[test]
    fn latin_words_are_not_merged_across_spaces() {
        let terms = query_terms("deploy guide");
        assert!(terms.contains(&"deploy".to_string()));
        assert!(terms.contains(&"guide".to_string()));
        assert!(!terms.contains(&"deployguide".to_string()));
    }

    #[test]
    fn mixed_query_keeps_both_scripts() {
        let terms = query_terms("如何 deploy 到生产");
        assert!(terms.contains(&"deploy".to_string()));
        assert!(terms.contains(&"生产".to_string()));
    }

    #[test]
    fn task_item_reminder_is_parsed() {
        let doc = parse("- [ ] 发布前检查 SEO @提醒(2026-12-05 09:00)\n");
        assert_eq!(doc.reminders.len(), 1);
        assert_eq!(doc.reminders[0].text, "发布前检查 SEO");
        assert_eq!(doc.reminders[0].due_text, "2026-12-05 09:00");
        assert_eq!(doc.reminders[0].line, 1);
        assert!(doc.reminders[0].due_at > 0);
    }

    #[test]
    fn checked_task_does_not_create_a_reminder() {
        let doc = parse("- [x] 已交稿 @提醒(2026-12-05 09:00)\n");
        assert!(doc.reminders.is_empty());
    }

    #[test]
    fn reminder_inside_code_is_ignored() {
        let fenced = parse("```\n- [ ] 交稿 @提醒(2026-12-05 09:00)\n```\n");
        assert!(fenced.reminders.is_empty());

        let inline = parse("- [ ] 写作 `@提醒(2026-12-05 09:00)`\n");
        assert!(inline.reminders.is_empty());
    }

    #[test]
    fn date_only_reminder_defaults_to_nine() {
        let doc = parse("- [ ] 交稿 @提醒(2026-12-05)\n");
        assert_eq!(doc.reminders.len(), 1);
        assert_eq!(doc.reminders[0].due_text, "2026-12-05 09:00");
    }

    #[test]
    fn ordered_and_blockquoted_task_reminders_are_parsed() {
        let doc = parse("> 1. [ ] 回复邮件 @提醒(2026-12-05 18:30)\n");
        assert_eq!(doc.reminders.len(), 1);
        assert_eq!(doc.reminders[0].text, "回复邮件");
    }

    #[test]
    fn english_alias_and_invalid_dates() {
        let doc = parse("- [ ] 发布 @remind(2026-12-05T09:00)\n");
        assert_eq!(doc.reminders.len(), 1);

        let invalid = parse("- [ ] 发布 @提醒(2026-13-45 09:00)\n");
        assert!(invalid.reminders.is_empty());
    }

    #[test]
    fn full_width_punctuation_and_single_digit_hours_are_parsed() {
        let full_width = parse("- [ ] 交稿 @提醒（2026-12-05 09：00）\n");
        assert_eq!(full_width.reminders.len(), 1);
        assert_eq!(full_width.reminders[0].text, "交稿");
        assert_eq!(full_width.reminders[0].due_text, "2026-12-05 09:00");

        let single_digit = parse("- [ ] 交稿 @提醒(2026-12-05 9:05)\n");
        assert_eq!(single_digit.reminders.len(), 1);
        assert_eq!(single_digit.reminders[0].due_text, "2026-12-05 09:05");

        let wide_at = parse("- [ ] 交稿 ＠remind(2026-12-05 9:05)\n");
        assert_eq!(wide_at.reminders.len(), 1);
        assert_eq!(wide_at.reminders[0].due_text, "2026-12-05 09:05");

        let wide_space = parse("- [ ] 交稿 @提醒(2026-12-05　9:05)\n");
        assert_eq!(wide_space.reminders.len(), 1);
        assert_eq!(wide_space.reminders[0].due_text, "2026-12-05 09:05");
    }

    #[test]
    fn retrieval_finds_a_chinese_section() {
        let mut index = RepoIndex::new();
        index.docs.insert(
            "deploy.md".into(),
            parse_document(
                "deploy.md".into(),
                "# 部署指南\n\n## 部署流程\n\n先安装依赖，再运行脚本。\n".into(),
                0,
                0,
            ),
        );
        let chunks = index.retrieve("部署流程是什么", 5);
        assert!(!chunks.is_empty(), "中文问题应能检索到章节");
        assert_eq!(chunks[0].path, "deploy.md");
    }
}
