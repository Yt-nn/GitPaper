use crate::models::FileDiff;

/// Upper bound for the diff sent with a commit message request. Beyond this the
/// model gains nothing and the request starts to hit context limits.
pub const DIFF_BUDGET_CHARS: usize = 8_000;

/// Lines kept per file when a diff has to be truncated.
const DIFF_LINES_PER_FILE: usize = 40;

/// Renders a diff as `+`/`-` lines only.
///
/// Context lines are dropped on purpose: they are the bulk of a diff and carry
/// almost no signal about what changed. When the result still exceeds the
/// budget, each file keeps its first `DIFF_LINES_PER_FILE` changed lines and the
/// truncation is stated explicitly so the model does not invent the rest.
pub fn diff_for_prompt(diffs: &[FileDiff]) -> String {
    let mut out = String::new();
    let mut truncated = false;

    for diff in diffs {
        if diff.is_binary {
            out.push_str(&format!("### {}\n（二进制文件，内容略）\n\n", diff.path));
            continue;
        }

        let mut changed: Vec<String> = Vec::new();
        for hunk in &diff.hunks {
            for line in &hunk.lines {
                let marker = line.origin.as_str();
                if marker != "+" && marker != "-" {
                    continue;
                }
                changed.push(format!("{marker}{}", line.content));
            }
        }

        if changed.is_empty() {
            continue;
        }

        let total = changed.len();
        if total > DIFF_LINES_PER_FILE {
            changed.truncate(DIFF_LINES_PER_FILE);
            truncated = true;
        }

        out.push_str(&format!("### {}\n", diff.path));
        for line in &changed {
            out.push_str(line);
            out.push('\n');
        }
        if total > DIFF_LINES_PER_FILE {
            out.push_str(&format!(
                "…（该文件另有 {} 行改动未列出）\n",
                total - DIFF_LINES_PER_FILE
            ));
        }
        out.push('\n');
    }

    if out.chars().count() > DIFF_BUDGET_CHARS {
        truncated = true;
        out = out.chars().take(DIFF_BUDGET_CHARS).collect();
        // Never end mid-line: a dangling `+` prefix would read as a real change.
        if let Some(index) = out.rfind('\n') {
            out.truncate(index);
        }
    }

    if truncated {
        out.push_str("\n（差异已截断，仅包含部分改动）\n");
    }

    out
}

/// Extracts heading texts from a Markdown source, used to give the model a
/// cheap outline of the document without sending the whole body.
#[cfg(test)]
pub fn headings_of(markdown: &str) -> Vec<String> {
    markdown
        .lines()
        .filter_map(|line| {
            let trimmed = line.trim_start();
            if !trimmed.starts_with('#') {
                return None;
            }
            let level = trimmed.chars().take_while(|c| *c == '#').count();
            if level == 0 || level > 6 {
                return None;
            }
            let text = trimmed[level..].trim();
            if text.is_empty() {
                None
            } else {
                Some(text.to_string())
            }
        })
        .take(40)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn headings_are_extracted_in_order() {
        let md = "# 标题\n\n正文\n\n## 小节\n### 更深\n";
        assert_eq!(headings_of(md), vec!["标题", "小节", "更深"]);
    }
}
