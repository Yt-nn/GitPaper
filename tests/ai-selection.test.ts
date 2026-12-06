import { describe, expect, it } from 'vitest';

import { parseMarkdown } from '../src/editor/markdown-parser';
import { restoreBlockStructure, unwrapMarkdownFence } from '../src/editor/ai-selection';
import type { PMNode } from '../src/editor/types';

/**
 * Models routinely answer a polished task list with one list item followed by
 * bare paragraphs, and a blockquote with plain paragraphs.
 * `restoreBlockStructure` maps such an answer back onto the original tree so
 * checkboxes, nesting and quote markers survive the replacement.
 */

const ORIGINAL = `- [ ] 舆情平台功能优化
  - [ ] AI摘要功能开发以及相关工作流搭建
  - [ ] 二三次预警的字段确认
  - [ ] 其他功能优化
- [ ] 信息化月刊整理
  - [ ] 向各个科室确认已经有哪些内容
  - [ ] 软件开发科室整理内容
  - [ ] 输出一稿
- [ ] OCR模型测试
  - [ ] 看一下百度的几个OCR模型
`;

/** The flattened shape the model actually returned in the bug report. */
const FLATTENED = `- [ ] 舆情平台功能优化

AI摘要功能开发以及相关工作流搭建

二、三次预警的字段确认

其他功能优化

信息化月刊整理

向各个科室确认已经有哪些内容

软件开发科室整理内容

输出一稿

OCR模型测试

看一下百度的几个OCR模型
`;

function blocks(source: string): PMNode[] {
  return parseMarkdown(source).doc.content;
}

function itemTexts(list: PMNode): string[] {
  const out: string[] = [];
  const walk = (node: PMNode) => {
    if (node.type === 'taskItem') {
      const paragraph = node.content?.[0];
      out.push((paragraph?.content ?? []).map((c) => c.text ?? '').join(''));
    }
    for (const child of node.content ?? []) walk(child);
  };
  walk(list);
  return out;
}

describe('restoreBlockStructure', () => {
  it('maps a flattened answer back onto the original task tree', () => {
    const original = blocks(ORIGINAL);
    const restored = restoreBlockStructure(original, blocks(FLATTENED));

    expect(restored).not.toBeNull();
    const list = restored![0];
    expect(list.type).toBe('taskList');
    expect(list.content).toHaveLength(3);

    // Nesting is back: each top-level item owns its own sub-list.
    expect(list.content?.[0].content?.map((c) => c.type)).toEqual(['paragraph', 'taskList']);
    expect(list.content?.[1].content?.map((c) => c.type)).toEqual(['paragraph', 'taskList']);

    expect(itemTexts(list)).toEqual([
      '舆情平台功能优化',
      'AI摘要功能开发以及相关工作流搭建',
      '二、三次预警的字段确认',
      '其他功能优化',
      '信息化月刊整理',
      '向各个科室确认已经有哪些内容',
      '软件开发科室整理内容',
      '输出一稿',
      'OCR模型测试',
      '看一下百度的几个OCR模型',
    ]);
  });

  it('keeps the checked state of every item', () => {
    const original = blocks(`- [x] done\n- [ ] todo\n`);
    const restored = restoreBlockStructure(original, blocks(`- [x] done\n- [ ] todo\n`));

    expect(restored?.[0].content?.map((item) => item.attrs?.checked)).toEqual([true, false]);
  });

  it('keeps inline marks from the answer', () => {
    const original = blocks(`- [ ] 第一项\n- [ ] 第二项\n`);
    const restored = restoreBlockStructure(original, blocks(`- [ ] **第一项**\n- [ ] 第二项\n`));

    const first = restored?.[0].content?.[0].content?.[0];
    expect(first?.content?.[0].marks?.map((m) => m.type)).toEqual(['bold']);
  });

  it('keeps a blockquote when the answer drops the quote markers', () => {
    const original = blocks(`> 第一段引用\n>\n> 第二段引用\n`);
    const restored = restoreBlockStructure(original, blocks(`第一段引用\n\n第二段引用\n`));

    expect(restored?.[0].type).toBe('blockquote');
    expect(restored?.[0].content?.map((c) => c.type)).toEqual(['paragraph', 'paragraph']);
  });

  it('keeps headings and paragraphs in a mixed selection', () => {
    const original = blocks(`## 标题\n\n- 一\n- 二\n`);
    const restored = restoreBlockStructure(original, blocks(`## 新标题\n\n- 新一\n- 新二\n`));

    expect(restored?.map((n) => n.type)).toEqual(['heading', 'bulletList']);
    expect(restored?.[0].attrs?.level).toBe(2);
  });

  it('leaves a plain paragraph selection to the model', () => {
    const original = blocks(`第一段\n\n第二段\n`);
    expect(restoreBlockStructure(original, blocks(`第一段\n\n第二段\n`))).toBeNull();
  });

  it('returns null when the answer has a different number of lines', () => {
    const original = blocks(`- [ ] 一\n- [ ] 二\n- [ ] 三\n`);
    expect(restoreBlockStructure(original, blocks(`- [ ] 一\n- [ ] 二\n`))).toBeNull();
  });

  it('returns null when a block has no text slot', () => {
    const original = blocks(`- [ ] 一\n\n  \`\`\`js\n  code\n  \`\`\`\n- [ ] 二\n`);
    expect(restoreBlockStructure(original, blocks(`- [ ] 一\n- [ ] 二\n`))).toBeNull();
  });

  it('returns null when the selection contains a code block', () => {
    const original = blocks(`说明\n\n\`\`\`js\ncode\n\`\`\`\n`);
    expect(restoreBlockStructure(original, blocks(`说明\n\ncode\n`))).toBeNull();
  });
});

describe('unwrapMarkdownFence', () => {
  it('unwraps a fence tagged as markdown', () => {
    const nodes = blocks('```markdown\n# 周报\n\n- 完成 A\n- 完成 B\n```\n');
    const unwrapped = unwrapMarkdownFence(nodes);

    expect(unwrapped.map((n) => n.type)).toEqual(['heading', 'bulletList']);
  });

  it('unwraps a bare fence that holds a document', () => {
    const nodes = blocks('```\n# 周报\n\n- 完成 A\n```\n');
    expect(unwrapMarkdownFence(nodes).map((n) => n.type)).toEqual(['heading', 'bulletList']);
  });

  it('leaves a real code snippet alone', () => {
    const nodes = blocks('```js\nconst a = 1;\n```\n');
    expect(unwrapMarkdownFence(nodes).map((n) => n.type)).toEqual(['codeBlock']);
  });

  it('leaves a bare fence with a single code line alone', () => {
    const nodes = blocks('```\nnpm install\n```\n');
    expect(unwrapMarkdownFence(nodes).map((n) => n.type)).toEqual(['codeBlock']);
  });

  it('leaves ordinary content untouched', () => {
    const nodes = blocks('# 标题\n\n正文\n');
    expect(unwrapMarkdownFence(nodes).map((n) => n.type)).toEqual(['heading', 'paragraph']);
  });
});
