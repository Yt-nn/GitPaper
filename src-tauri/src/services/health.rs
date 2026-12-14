use std::collections::HashSet;
use std::path::Path;

use crate::error::AppResult;
use crate::models::{DocHealth, DocIndex, HealthFix, HealthReport, ReviewIssue};
use crate::services::index::DocLinkSnapshot;

/// Words per minute used for the reading-time estimate. 300 is the usual
/// figure for technical prose read by a developer.
const WORDS_PER_MINUTE: u32 = 300;

/// A section longer than this is hard to scan and usually wants subheadings.
const LONG_SECTION_LINES: usize = 120;

/// Paragraphs longer than this are a wall of text on GitHub.
const LONG_PARAGRAPH_CHARS: usize = 600;

/// Builds the repository health report.
///
/// Everything here is offline and deterministic: the same repository always
/// produces the same report, which is what makes it usable as a pre-publish
/// gate. AI review is a separate, opt-in layer on top.
pub fn build_from(
    root: &Path,
    docs: &[DocIndex],
    links: &[DocLinkSnapshot],
) -> AppResult<HealthReport> {
    let mut issues: Vec<ReviewIssue> = Vec::new();

    // Link problems are repository-wide: a rename breaks links in documents
    // that were never edited, so this cannot be scoped to one file.
    crate::services::links::check_links(root, links, &mut issues);
    // Orphan assets are informational: they do not break reading, but they
    // silently inflate the repository after a week of paste-and-delete.
    crate::services::links::check_orphan_assets(root, links, &mut issues);

    let mut health: Vec<DocHealth> = Vec::new();

    for doc in docs {
        let mut doc_issues: Vec<ReviewIssue> = Vec::new();
        check_structure(doc, &mut doc_issues);
        check_front_matter(doc, &mut doc_issues);
        check_readability(doc, &mut doc_issues);

        let errors = doc_issues.iter().filter(|i| i.severity == "error").count();
        let warnings = doc_issues
            .iter()
            .filter(|i| i.severity == "warning")
            .count();

        health.push(DocHealth {
            path: doc.path.clone(),
            title: doc.title.clone(),
            score: score_for(errors, warnings),
            errors,
            warnings,
            words: doc.words,
            reading_minutes: ((doc.words as u32) + WORDS_PER_MINUTE - 1) / WORDS_PER_MINUTE,
        });

        issues.extend(doc_issues);
    }

    // Link issues belong to the document that contains the link, so they must
    // be attributed before scoring; otherwise a file with ten broken links
    // would still score 100.
    for issue in &issues {
        if issue.kind == "broken_link" || issue.kind == "broken_anchor" {
            if let Some(entry) = health.iter_mut().find(|d| d.path == issue.path) {
                if issue.severity == "error" {
                    entry.errors += 1;
                } else {
                    entry.warnings += 1;
                }
                entry.score = score_for(entry.errors, entry.warnings);
            }
        }
    }

    health.sort_by(|a, b| a.score.cmp(&b.score).then_with(|| a.path.cmp(&b.path)));

    let errors = issues.iter().filter(|i| i.severity == "error").count();
    let warnings = issues.iter().filter(|i| i.severity == "warning").count();
    let score = if health.is_empty() {
        100
    } else {
        health.iter().map(|d| d.score as u64).sum::<u64>() as u32 / health.len() as u32
    };

    Ok(HealthReport {
        docs_count: health.len(),
        docs: health,
        issues,
        score,
        errors,
        warnings,
        built_at: chrono::Utc::now().timestamp(),
        // The caller knows whether the index finished building; default to
        // false so an incomplete report can never enable destructive cleanup.
        index_ready: false,
    })
}

/// 100 minus a weighted penalty, floored at 0.
///
/// Errors cost more than warnings so a document with one broken link ranks
/// below one with several style nits — the score should track "can a reader
/// follow this", not "how many rules fired".
fn score_for(errors: usize, warnings: usize) -> u32 {
    let penalty = errors * 15 + warnings * 4;
    100u32.saturating_sub(penalty.min(100) as u32)
}

fn check_structure(doc: &crate::models::DocIndex, issues: &mut Vec<ReviewIssue>) {
    // Heading level jumps collapse the outline on GitHub.
    let mut previous_level = 0u8;
    for section in &doc.sections {
        if previous_level > 0 && section.level > previous_level + 1 {
            issues.push(ReviewIssue {
                id: format!("heading_jump:{}:{}", doc.path, section.line),
                severity: "warning".into(),
                kind: "heading_jump".into(),
                path: doc.path.clone(),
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

    // Duplicate headings break anchor links: only the first gets the slug.
    let mut seen: HashSet<String> = HashSet::new();
    for section in &doc.sections {
        if !seen.insert(section.anchor.clone()) {
            issues.push(ReviewIssue {
                id: format!("duplicate_heading:{}:{}", doc.path, section.line),
                severity: "warning".into(),
                kind: "duplicate_heading".into(),
                path: doc.path.clone(),
                line: Some(section.line),
                message: format!("重复的标题「{}」", section.title),
                detail: Some("同名标题的锚点会冲突，指向它的链接可能跳到错误位置".into()),
            });
        }
    }

    // A document with no H1 is hard to identify in search results and tabs.
    if !doc.sections.is_empty() && !doc.sections.iter().any(|s| s.level == 1) {
        issues.push(ReviewIssue {
            id: format!("no_h1:{}", doc.path),
            severity: "warning".into(),
            kind: "no_h1".into(),
            path: doc.path.clone(),
            line: None,
            message: "文档没有一级标题".into(),
            detail: Some("建议用一行 `# 标题` 开头，便于识别与生成目录".into()),
        });
    }

    // Images without alt text are invisible to screen readers and to GitHub's
    // image search.
    for link in &doc.links {
        if link.kind == "image" && link.text.trim().is_empty() {
            issues.push(ReviewIssue {
                id: format!("image_alt:{}:{}", doc.path, link.line),
                severity: "warning".into(),
                kind: "image_alt".into(),
                path: doc.path.clone(),
                line: Some(link.line),
                message: "图片缺少替代文字".into(),
                detail: Some(format!("为 {} 补一句描述", link.target)),
            });
        }
    }

    // Empty link text is unusable: "点击这里" at least reads as a link.
    for link in &doc.links {
        if link.kind == "link" && link.text.trim().is_empty() {
            issues.push(ReviewIssue {
                id: format!("empty_link_text:{}:{}", doc.path, link.line),
                severity: "warning".into(),
                kind: "empty_link_text".into(),
                path: doc.path.clone(),
                line: Some(link.line),
                message: "链接没有可读文字".into(),
                detail: Some(format!("目标：{}", link.target)),
            });
        }
    }

    // Very long sections are hard to navigate; suggest splitting.
    let lines: Vec<&str> = doc.text.lines().collect();
    for (index, section) in doc.sections.iter().enumerate() {
        let end = doc
            .sections
            .get(index + 1)
            .map(|next| next.line.saturating_sub(1))
            .unwrap_or(lines.len());
        let length = end.saturating_sub(section.line);
        if length > LONG_SECTION_LINES {
            issues.push(ReviewIssue {
                id: format!("long_section:{}:{}", doc.path, section.line),
                severity: "info".into(),
                kind: "long_section".into(),
                path: doc.path.clone(),
                line: Some(section.line),
                message: format!("「{}」这一节有 {length} 行", section.title),
                detail: Some("考虑拆成多个小节，便于阅读和定位".into()),
            });
        }
    }

    // Long paragraphs are the most common readability problem in technical docs.
    let mut paragraph_start = 0usize;
    let mut paragraph_len = 0usize;
    for (index, line) in lines.iter().enumerate() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') || trimmed.starts_with("```") {
            if paragraph_len > LONG_PARAGRAPH_CHARS {
                issues.push(ReviewIssue {
                    id: format!("long_paragraph:{}:{}", doc.path, paragraph_start + 1),
                    severity: "info".into(),
                    kind: "long_paragraph".into(),
                    path: doc.path.clone(),
                    line: Some(paragraph_start + 1),
                    message: format!("段落过长（约 {paragraph_len} 字）"),
                    detail: Some("拆成几段，或改用列表".into()),
                });
            }
            paragraph_len = 0;
            paragraph_start = index + 1;
            continue;
        }
        if paragraph_len == 0 {
            paragraph_start = index;
        }
        paragraph_len += trimmed.chars().count();
    }
}

fn check_front_matter(doc: &crate::models::DocIndex, issues: &mut Vec<ReviewIssue>) {
    if !doc.has_front_matter {
        return;
    }
    let mut lines = doc.text.lines();
    if lines.next().map(str::trim) != Some("---") {
        return;
    }

    let mut closed = false;
    let mut keys: HashSet<String> = HashSet::new();
    for (index, line) in lines.enumerate() {
        let trimmed = line.trim();
        if trimmed == "---" || trimmed == "..." {
            closed = true;
            break;
        }
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        // Only top-level keys matter; nested indentation is valid YAML.
        if line.starts_with(' ') || line.starts_with('\t') {
            continue;
        }
        match trimmed.split_once(':') {
            Some((key, _)) => {
                let key = key.trim();
                if key.is_empty() {
                    issues.push(ReviewIssue {
                        id: format!("front_matter:{}:{}", doc.path, index + 2),
                        severity: "warning".into(),
                        kind: "front_matter".into(),
                        path: doc.path.clone(),
                        line: Some(index + 2),
                        message: "Front Matter 行缺少字段名".into(),
                        detail: None,
                    });
                } else if !keys.insert(key.to_string()) {
                    issues.push(ReviewIssue {
                        id: format!("front_matter_dup:{}:{}", doc.path, index + 2),
                        severity: "warning".into(),
                        kind: "front_matter".into(),
                        path: doc.path.clone(),
                        line: Some(index + 2),
                        message: format!("Front Matter 字段「{key}」重复"),
                        detail: Some("重复字段只有最后一个生效".into()),
                    });
                }
            }
            None => {
                issues.push(ReviewIssue {
                    id: format!("front_matter:{}:{}", doc.path, index + 2),
                    severity: "warning".into(),
                    kind: "front_matter".into(),
                    path: doc.path.clone(),
                    line: Some(index + 2),
                    message: "Front Matter 行不是 `键: 值` 格式".into(),
                    detail: Some(trimmed.chars().take(60).collect()),
                });
            }
        }
    }

    if !closed {
        issues.push(ReviewIssue {
            id: format!("front_matter_unclosed:{}", doc.path),
            severity: "error".into(),
            kind: "front_matter".into(),
            path: doc.path.clone(),
            line: Some(1),
            message: "Front Matter 没有结束标记".into(),
            detail: Some("缺少第二行 `---`，正文会被当成元数据".into()),
        });
    }
}

fn check_readability(doc: &crate::models::DocIndex, issues: &mut Vec<ReviewIssue>) {
    // A document with headings but no body text is a stub.
    if !doc.sections.is_empty() && doc.words < 10 {
        issues.push(ReviewIssue {
            id: format!("stub:{}", doc.path),
            severity: "info".into(),
            kind: "stub".into(),
            path: doc.path.clone(),
            line: None,
            message: "文档内容很少".into(),
            detail: Some("可能还是草稿，或只有标题没有正文".into()),
        });
    }
}

/// Produces mechanical fixes that cannot change meaning.
///
/// Deliberately conservative: only whitespace, heading level and alt-text
/// repairs. Anything that rewrites prose belongs to the AI layer, where the
/// user reviews a diff.
pub fn fixes_from(root: &Path, docs: &[DocIndex]) -> AppResult<Vec<HealthFix>> {
    let mut out = Vec::new();

    for doc in docs {
        let Ok(absolute) = crate::services::workspace::WorkspaceService::resolve(root, &doc.path)
        else {
            continue;
        };
        let Ok(content) = std::fs::read_to_string(&absolute) else {
            continue;
        };
        let modified_at = std::fs::metadata(&absolute)
            .ok()
            .and_then(|meta| meta.modified().ok())
            .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|duration| duration.as_millis() as i64);

        // 1. Normalize heading levels so the outline has no gaps.
        if let Some((fixed, changed)) = normalize_heading_levels(&content) {
            out.push(HealthFix {
                id: format!("heading_levels:{}", doc.path),
                path: doc.path.clone(),
                kind: "heading_levels".into(),
                label: "修正标题层级跳跃".into(),
                content: fixed,
                changed_lines: changed,
                modified_at,
            });
        }

        // 2. Fill in missing image alt text with the file name, which is at
        //    least better than nothing for screen readers.
        if let Some((fixed, changed)) = fill_image_alt(&content) {
            out.push(HealthFix {
                id: format!("image_alt:{}", doc.path),
                path: doc.path.clone(),
                kind: "image_alt".into(),
                label: "为图片补上替代文字".into(),
                content: fixed,
                changed_lines: changed,
                modified_at,
            });
        }
    }

    Ok(out)
}

/// Restores the file's original line ending after a fix that works on LF text.
fn restore_line_endings(text: String, crlf: bool) -> String {
    if crlf {
        text.replace('\n', "\r\n")
    } else {
        text
    }
}

/// Rewrites headings so each level is at most one deeper than the previous.
fn normalize_heading_levels(content: &str) -> Option<(String, usize)> {
    let crlf = content.contains("\r\n");
    let mut out: Vec<String> = Vec::new();
    let mut previous = 0u8;
    let mut changed = 0usize;
    let mut in_fence = false;

    for line in content.replace("\r\n", "\n").split('\n') {
        let trimmed = line.trim_start();
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            in_fence = !in_fence;
            out.push(line.to_string());
            continue;
        }
        if in_fence {
            out.push(line.to_string());
            continue;
        }

        let level = trimmed.chars().take_while(|c| *c == '#').count();
        let is_heading = level > 0
            && level <= 6
            && (trimmed[level..].starts_with(' ') || trimmed[level..].is_empty());

        if !is_heading {
            out.push(line.to_string());
            continue;
        }

        let target = if previous == 0 {
            1u8
        } else {
            (level as u8).min(previous + 1)
        };
        if target != level as u8 {
            let title = trimmed[level..].trim_start();
            out.push(format!("{} {}", "#".repeat(target as usize), title));
            changed += 1;
        } else {
            out.push(line.to_string());
        }
        previous = target;
    }

    if changed == 0 {
        return None;
    }
    Some((restore_line_endings(out.join("\n"), crlf), changed))
}

/// Adds a file-name-derived alt text to images that have none.
fn fill_image_alt(content: &str) -> Option<(String, usize)> {
    let crlf = content.contains("\r\n");
    let mut changed = 0usize;
    let mut out_lines: Vec<String> = Vec::new();
    let mut in_fence = false;

    for line in content.replace("\r\n", "\n").split('\n') {
        let trimmed = line.trim_start();
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            in_fence = !in_fence;
            out_lines.push(line.to_string());
            continue;
        }
        if in_fence {
            out_lines.push(line.to_string());
            continue;
        }

        let mut result = String::new();
        let chars: Vec<char> = line.chars().collect();
        let mut index = 0usize;
        while index < chars.len() {
            if chars[index] == '!' && chars.get(index + 1) == Some(&'[') {
                // Find the closing bracket of the alt text.
                if let Some(close) = chars[index + 2..].iter().position(|c| *c == ']') {
                    let close = index + 2 + close;
                    let alt: String = chars[index + 2..close].iter().collect();
                    if alt.trim().is_empty() && chars.get(close + 1) == Some(&'(') {
                        if let Some(end) = chars[close + 2..].iter().position(|c| *c == ')') {
                            let end = close + 2 + end;
                            let target: String = chars[close + 2..end].iter().collect();
                            let name = target
                                .rsplit('/')
                                .next()
                                .unwrap_or("图片")
                                .split('.')
                                .next()
                                .unwrap_or("图片");
                            result.push_str(&format!("![{name}]"));
                            result.extend(chars[close + 1..=end].iter());
                            changed += 1;
                            index = end + 1;
                            continue;
                        }
                    }
                }
            }
            result.push(chars[index]);
            index += 1;
        }

        out_lines.push(result);
    }

    if changed == 0 {
        return None;
    }
    // `split('\n')` yields a trailing empty element for a file that ends with a
    // newline; joining restores the original byte layout exactly.
    Some((restore_line_endings(out_lines.join("\n"), crlf), changed))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn score_drops_faster_for_errors() {
        assert_eq!(score_for(0, 0), 100);
        assert_eq!(score_for(1, 0), 85);
        assert_eq!(score_for(0, 1), 96);
        assert_eq!(score_for(10, 10), 0);
    }

    #[test]
    fn heading_levels_are_normalized() {
        let input = "# A\n\n### C\n\n## B\n";
        let (fixed, changed) = normalize_heading_levels(input).unwrap();
        assert_eq!(changed, 1);
        assert!(fixed.contains("## C"));
    }

    #[test]
    fn fixes_preserve_crlf_line_endings() {
        let (fixed, _) = normalize_heading_levels("# A\r\n\r\n### C\r\n").unwrap();
        assert_eq!(fixed, "# A\r\n\r\n## C\r\n");

        let (alt, _) = fill_image_alt("![](assets/a.png)\r\n").unwrap();
        assert_eq!(alt, "![a](assets/a.png)\r\n");
    }

    #[test]
    fn headings_inside_code_are_not_rewritten() {
        let input = "# A\n\n```bash\n### not a heading\n```\n";
        assert!(normalize_heading_levels(input).is_none());
    }

    #[test]
    fn image_alt_is_filled_from_the_file_name() {
        let input = "![](assets/screenshot.png)\n";
        let (fixed, changed) = fill_image_alt(input).unwrap();
        assert_eq!(changed, 1);
        assert_eq!(fixed, "![screenshot](assets/screenshot.png)\n");
    }

    #[test]
    fn existing_alt_text_is_left_alone() {
        let input = "![架构图](assets/a.png)\n";
        assert!(fill_image_alt(input).is_none());
    }
}
