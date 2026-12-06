use crate::error::{AppError, AppResult};
use crate::services::ai::ChatMessage;

/// The writing actions offered in the selection menu. Each one maps to a fixed
/// system prompt so the model cannot drift into unrelated tasks.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AiScene {
    Polish,
    Rewrite,
    Continue,
    Translate,
    Summarize,
    CommitMessage,
    /// Free-form instruction typed by the user in the editor panel.
    Custom,
}

impl AiScene {
    pub fn parse(value: &str) -> AppResult<Self> {
        match value.trim().to_ascii_lowercase().as_str() {
            "polish" => Ok(Self::Polish),
            "rewrite" => Ok(Self::Rewrite),
            "continue" => Ok(Self::Continue),
            "translate" => Ok(Self::Translate),
            "summarize" => Ok(Self::Summarize),
            "commit_message" | "commitmessage" => Ok(Self::CommitMessage),
            "custom" => Ok(Self::Custom),
            other => Err(AppError::new(
                "AI_SCENE_UNKNOWN",
                format!("未知的 AI 操作：{other}"),
            )),
        }
    }
}

const BASE_RULES: &str = "\
你是一名专业的技术写作助手，服务于一个 Markdown 编辑器。

通用规则：
1. 只输出结果本身。不要解释、不要寒暄、不要用「以下是」「好的」之类的开头。
2. 保持 Markdown 语法。不要新增或删除标题层级，除非任务明确要求。
3. 不要编造事实、数据、链接或引用。
4. 保持原文的术语和专有名词，不要随意替换成同义词。
5. 输出语言与输入内容的主要语言一致：中文输入用中文输出，英文输入用英文输出。翻译任务除外。
6. 如果输入内容不足以完成任务，直接说明缺少什么，不要猜测。
7. 直接输出 Markdown 正文，不要用 ```markdown 之类的代码围栏把整篇内容包起来。";

fn system_prompt(scene: AiScene) -> String {
    let task = match scene {
        AiScene::Polish => {
            "任务：润色选中的文字。

规则：
1. 修正错别字、语病、标点误用和不通顺的表达。
2. 不改变原意，不增删信息，不调整段落顺序。
3. 完整保留原有的 Markdown 标记（加粗、斜体、链接、行内代码）和标题层级。
4. 列表必须保持列表：保留每一项的 `- [ ]` / `- [x]` 复选框、缩进层级和条目数量，不要把子项合并成段落。
5. 保持原文的语气和术语，不要为了变化而替换同义词。
6. 如果原文已经通顺，原样返回即可，不要强行改写。"
        }
        AiScene::Rewrite => {
            "任务：改写选中的文字。

规则：
1. 保留全部事实信息，不新增也不遗漏。
2. 可以调整句子顺序、拆分或合并句子、更换措辞。
3. 目标是更清晰、更有条理，避免冗长、重复和口语化。
4. 保持原有的 Markdown 结构和标题层级；列表仍是列表，保留复选框、缩进层级和条目数量。
5. 输出长度与原文相当，不要扩写成一篇长文。"
        }
        AiScene::Continue => {
            "任务：接着已有内容继续往下写。

规则：
1. 只输出新增的内容，第一句必须自然承接已有内容的结尾。
2. 绝对不要重复、改写或总结已有内容里的任何句子，包括标题。
3. 保持同样的语气、人称、详略程度和 Markdown 结构。
4. 如果已有内容已经是一个完整段落，另起一段继续写。
5. 不要输出「续写：」「以下是」之类的引导语。"
        }
        AiScene::Translate => {
            "任务：翻译选中的文字。

规则：
1. 默认中文译为英文，其他语言译为中文。如果【额外要求】中指定了目标语言，以用户指定为准。
2. 完整保留 Markdown 结构，逐项对应：
   - 有序列表保持有序列表，编号从 1 开始，每项单独一行；
   - 无序列表保持无序列表，每项单独一行；
   - 标题保持相同层级，加粗/斜体/行内代码保持原样；
   - 代码块、表格、引用块保持原有结构。
3. 列表项之间不要合并，也不要把多个列表项写成一段话。
4. 代码、命令、文件路径、变量名、API 名称、专有名词不翻译。
5. 译文要符合目标语言的自然表达习惯，不要逐字直译。
6. 只输出译文，不要附上原文、音标或解释。"
        }
        AiScene::Summarize => {
            "任务：把选中的文字压缩成要点。

规则：
1. 用无序列表输出，每条一句话。
2. 最多 5 条，按重要性从高到低排列。
3. 只保留关键结论和事实，去掉例子、铺垫和重复表述。
4. 不要引入原文没有的信息。
5. 如果原文本身已经很短（少于 3 句），直接返回原文，不要强行压缩。"
        }
        AiScene::CommitMessage => {
            "任务：根据代码差异生成一条 Git 提交说明，严格遵循 Conventional Commits 规范。

输出格式（不要输出其他任何内容）：
<type>(<scope>): <subject>

<body>

规则：
1. type 只能取以下之一：feat、fix、docs、style、refactor、perf、test、build、ci、chore、revert。
2. scope 可选，取改动最集中的模块名（如 editor、git、settings、ai）；无法判断时省略括号。
3. subject 和 body 必须使用中文。type 和 scope 保持英文小写。
4. subject 用祈使句描述做了什么，不超过 50 个字符，结尾不加句号。
5. body 可选。仅当改动涉及多个不相关的方面时才写，每行不超过 72 个字符，用 `- ` 开头，最多 3 条，每条只写一个改动点。
6. 只描述差异中真实存在的改动，不要推测意图，不要罗列文件名。
7. 禁止输出：diff 内容、解释性文字、代码块围栏、「提交说明：」之类的前缀、markdown 标题。"
        }
        // The instruction itself is appended by `instruction_messages`, so the
        // system prompt only carries the shared rules.
        AiScene::Custom => "",
    };
    if task.is_empty() {
        BASE_RULES.to_string()
    } else {
        format!("{BASE_RULES}\n\n{task}")
    }
}

/// Builds the message list for a selection action.
///
/// Context is deliberately narrow: the selection plus a bounded window on each
/// side. Sending the whole document would multiply cost per keystroke and
/// usually makes the model worse at staying on task.
pub fn selection_messages(
    scene: AiScene,
    selection: &str,
    context_before: &str,
    context_after: &str,
    document_title: &str,
    headings: &[String],
    instruction: Option<&str>,
) -> Vec<ChatMessage> {
    // A custom scene is driven entirely by the user's instruction, so it gets
    // its own builder instead of the fixed task templates.
    if scene == AiScene::Custom {
        let text = instruction.unwrap_or("").trim();
        if text.is_empty() {
            return Vec::new();
        }
        return instruction_messages(
            text,
            selection,
            context_before,
            context_after,
            document_title,
        );
    }

    let mut user = String::new();

    if !document_title.is_empty() {
        user.push_str(&format!("文档标题：{document_title}\n"));
    }
    if !headings.is_empty() {
        let outline: Vec<&str> = headings.iter().take(20).map(String::as_str).collect();
        user.push_str(&format!("文档大纲：{}\n", outline.join(" / ")));
    }

    // Continuation needs a different framing: the selection is the text to
    // continue *from*, not text to transform. Labelling it as "选中内容" made
    // models echo it back before writing anything new.
    if scene == AiScene::Continue {
        if !context_before.trim().is_empty() {
            user.push_str("\n【更早的内容（仅供理解上下文，不要重复）】\n");
            user.push_str(context_before.trim());
            user.push('\n');
        }
        user.push_str("\n【已有内容（从这里接着写，不要重复）】\n");
        user.push_str(selection.trim());
        user.push('\n');
        user.push_str("\n请直接输出接在【已有内容】之后的新内容。\n");

        return vec![
            ChatMessage {
                role: "system".into(),
                content: system_prompt(scene),
            },
            ChatMessage {
                role: "user".into(),
                content: user,
            },
        ];
    }

    if !context_before.trim().is_empty() {
        user.push_str("\n【上文】\n");
        user.push_str(context_before.trim());
        user.push('\n');
    }

    user.push_str("\n【选中内容】\n");
    user.push_str(selection.trim());
    user.push('\n');

    if !context_after.trim().is_empty() {
        user.push_str("\n【下文】\n");
        user.push_str(context_after.trim());
        user.push('\n');
    }

    // The selection is serialized as Markdown, so the model must answer in the
    // same shape. Without this line it tends to flatten lists into prose.
    user.push_str(
        "\n【输出要求】\n保持【选中内容】的 Markdown 结构：列表仍是列表且每项单独一行，\
         复选框 `- [ ]` / `- [x]` 和缩进层级原样保留，标题层级不变，不要合并或拆分行。\n",
    );

    if let Some(extra) = instruction.map(str::trim).filter(|s| !s.is_empty()) {
        user.push_str(&format!("\n【额外要求】\n{extra}\n"));
    }

    vec![
        ChatMessage {
            role: "system".into(),
            content: system_prompt(scene),
        },
        ChatMessage {
            role: "user".into(),
            content: user,
        },
    ]
}

/// Builds the message list for commit message generation from a diff.
pub fn commit_messages(diff: &str, branch: Option<&str>) -> Vec<ChatMessage> {
    let mut user = String::new();
    if let Some(branch) = branch.filter(|b| !b.is_empty()) {
        user.push_str(&format!("当前分支：{branch}\n\n"));
    }
    user.push_str("代码差异：\n");
    user.push_str(diff);

    vec![
        ChatMessage {
            role: "system".into(),
            content: system_prompt(AiScene::CommitMessage),
        },
        ChatMessage {
            role: "user".into(),
            content: user,
        },
    ]
}

/// Second attempt used when the first answer came back in English.
///
/// Repeating the same prompt rarely helps; naming the failure explicitly does.
pub fn commit_messages_retry(diff: &str, branch: Option<&str>) -> Vec<ChatMessage> {
    let mut messages = commit_messages(diff, branch);
    messages.push(ChatMessage {
        role: "assistant".into(),
        content: "（上一次输出使用了英文）".into(),
    });
    messages.push(ChatMessage {
        role: "user".into(),
        content: "上一次输出使用了英文，不符合要求。请重新生成：subject 和 body 必须全部使用中文，\
                  只有 type 和 scope 保持英文小写。不要输出任何其他内容。"
            .into(),
    });
    messages
}

/// Builds the message list for a free-form instruction typed by the user.
///
/// Used by the editor's AI panel, where the user describes what they want
/// instead of picking a fixed action.
pub fn instruction_messages(
    instruction: &str,
    selection: &str,
    context_before: &str,
    context_after: &str,
    document_title: &str,
) -> Vec<ChatMessage> {
    let mut user = String::new();

    if !document_title.is_empty() {
        user.push_str(&format!("文档标题：{document_title}\n"));
    }
    if !context_before.trim().is_empty() {
        user.push_str("\n【上文】\n");
        user.push_str(context_before.trim());
        user.push('\n');
    }
    if !selection.trim().is_empty() {
        user.push_str("\n【选中内容】\n");
        user.push_str(selection.trim());
        user.push('\n');
    }
    if !context_after.trim().is_empty() {
        user.push_str("\n【下文】\n");
        user.push_str(context_after.trim());
        user.push('\n');
    }
    user.push_str("\n【要求】\n");
    user.push_str(instruction.trim());
    user.push_str(
        "\n\n【输出要求】\n直接输出 Markdown 正文，不要用代码围栏包裹整篇内容；\
         需要保留的结构（列表、复选框、引用、标题层级）按 Markdown 语法输出。\n",
    );

    vec![
        ChatMessage {
            role: "system".into(),
            content: BASE_RULES.to_string(),
        },
        ChatMessage {
            role: "user".into(),
            content: user,
        },
    ]
}
