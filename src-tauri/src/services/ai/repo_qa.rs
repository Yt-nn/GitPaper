use crate::services::ai::ChatMessage;
use crate::services::index::RetrievedChunk;

/// Maximum number of sections sent with one question.
///
/// More context is not better: past a handful of sections the model starts
/// blending unrelated documents, and every extra chunk costs tokens on each
/// follow-up question.
pub const MAX_CHUNKS: usize = 6;

/// Character budget for retrieved context. Roughly 6k tokens for mixed
/// Chinese/English, which leaves room for the answer on a 16k model.
pub const CONTEXT_BUDGET_CHARS: usize = 12_000;

const SYSTEM_PROMPT: &str = "\
你是一个仓库文档助手。用户会就当前 Git 仓库里的文档提问。

规则：
1. 只依据【参考资料】回答。不要使用参考资料之外的知识，也不要推测。
2. 每个结论后面必须标注来源，格式为 `[文件名#章节]`，例如 `[docs/deploy.md#部署步骤]`。
   如果引用的是文首内容，写成 `[docs/deploy.md]`。
3. 如果参考资料不足以回答，直接说「仓库文档中没有找到相关内容」，并说明你查了什么。
   绝对不要编造文件、章节、命令或配置项。
4. 回答用中文，简洁直接。先给结论，再给必要的步骤或细节。
5. 涉及命令、路径、配置项时保持原文，不要改写。
6. 不要输出「根据参考资料」之类的开场白，直接回答。";

/// Builds the message list for a repository question.
///
/// The retrieved chunks are numbered and labelled with their citation key so
/// the model has an exact string to copy into its answer. Asking it to invent
/// a citation format from scratch is where hallucinated paths come from.
pub fn question_messages(question: &str, chunks: &[RetrievedChunk]) -> Vec<ChatMessage> {
    let mut context = String::new();
    let mut used = 0usize;

    for (index, chunk) in chunks.iter().enumerate() {
        let citation = match &chunk.section {
            Some(section) => format!("{}#{}", chunk.path, section),
            None => chunk.path.clone(),
        };
        let block = format!(
            "--- 资料 {} ---\n来源：{citation}\n{}\n\n",
            index + 1,
            chunk.text.trim()
        );
        if used + block.chars().count() > CONTEXT_BUDGET_CHARS {
            break;
        }
        used += block.chars().count();
        context.push_str(&block);
    }

    let user = format!(
        "【参考资料】\n{context}\n【问题】\n{}\n\n请依据参考资料回答，并在每个结论后标注来源。",
        question.trim()
    );

    vec![
        ChatMessage {
            role: "system".into(),
            content: SYSTEM_PROMPT.to_string(),
        },
        ChatMessage {
            role: "user".into(),
            content: user,
        },
    ]
}

/// Message list used when the repository has no matching content at all.
///
/// Answering without context is the single most common source of invented
/// documentation, so this path never calls the model: it returns a fixed,
/// honest reply instead.
pub fn no_context_answer(question: &str) -> String {
    format!(
        "仓库文档中没有找到与「{}」相关的内容。\n\n可以试试：\n- 换一个更具体的关键词\n- 确认相关文档已经保存到仓库\n- 在左侧文稿库中直接搜索",
        question.trim()
    )
}

/// Extracts `[path#section]` citations from an answer.
///
/// Kept for tests and future structured-output work. The UI parses citations
/// itself so a malformed one degrades to plain text instead of breaking the
/// whole answer.
#[cfg(test)]
pub fn extract_citations(answer: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let chars: Vec<char> = answer.chars().collect();
    let mut index = 0usize;

    while index < chars.len() {
        if chars[index] != '[' {
            index += 1;
            continue;
        }
        let Some(close) = chars[index + 1..].iter().position(|c| *c == ']') else {
            break;
        };
        let close = index + 1 + close;
        let inner: String = chars[index + 1..close].iter().collect();
        // A citation must look like a repository path, optionally with an
        // anchor. This rejects markdown links and ordinary bracketed prose.
        if is_citation(&inner) && !out.iter().any(|c| c == &inner) {
            out.push(inner);
        }
        index = close + 1;
    }

    out
}

#[cfg(test)]
fn is_citation(text: &str) -> bool {
    let text = text.trim();
    if text.is_empty() || text.contains(' ') {
        return false;
    }
    let (path, _) = match text.split_once('#') {
        Some((path, anchor)) => (path, Some(anchor)),
        None => (text, None),
    };
    // Require a file extension so `[注意]` or `[1]` are not treated as sources.
    let lower = path.to_ascii_lowercase();
    lower.ends_with(".md")
        || lower.ends_with(".markdown")
        || lower.ends_with(".mdx")
        || lower.ends_with(".txt")
        || lower.ends_with(".yml")
        || lower.ends_with(".yaml")
        || lower.ends_with(".json")
        || lower.ends_with(".toml")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn chunk(path: &str, section: Option<&str>, text: &str) -> RetrievedChunk {
        RetrievedChunk {
            path: path.into(),
            title: None,
            section: section.map(str::to_string),
            line: 1,
            text: text.into(),
        }
    }

    #[test]
    fn citations_are_extracted_from_an_answer() {
        let answer = "部署需要先安装依赖 [docs/deploy.md#安装]，然后运行脚本 [README.md]。";
        let citations = extract_citations(answer);
        assert_eq!(citations, vec!["docs/deploy.md#安装", "README.md"]);
    }

    #[test]
    fn bracketed_prose_is_not_a_citation() {
        let answer = "注意 [重要] 这一点，参考 [1]。";
        assert!(extract_citations(answer).is_empty());
    }

    #[test]
    fn duplicate_citations_are_collapsed() {
        let answer = "[a.md] 和 [a.md] 是同一处。";
        assert_eq!(extract_citations(answer), vec!["a.md"]);
    }

    #[test]
    fn context_respects_the_budget() {
        let chunks: Vec<RetrievedChunk> = (0..20)
            .map(|i| chunk(&format!("doc{i}.md"), None, &"x".repeat(2_000)))
            .collect();
        let messages = question_messages("问题", &chunks);
        let user = &messages[1].content;
        assert!(user.chars().count() < CONTEXT_BUDGET_CHARS + 500);
    }

    #[test]
    fn citation_key_includes_the_section() {
        let messages = question_messages("怎么部署", &[chunk("docs/a.md", Some("部署"), "步骤")]);
        assert!(messages[1].content.contains("docs/a.md#部署"));
    }
}
