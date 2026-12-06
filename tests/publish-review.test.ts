import { describe, expect, it } from 'vitest';
import { splitMarkdownSections } from '../src/editor/conflict-merge';

/**
 * The publish review groups changes by heading, so its section boundaries must
 * match the conflict resolver's. These tests pin the behaviour the review
 * relies on: fenced code is not a heading, and the preamble is its own section.
 */
describe('publish review section grouping', () => {
  it('treats a heading inside a code fence as content, not a section', () => {
    const sections = splitMarkdownSections(
      ['# 安装', '', '```bash', '# 这是注释', '```', '', '## 验证'].join('\n'),
    );
    expect(sections.map((s) => s.key)).toEqual(['安装', '验证']);
    expect(sections[0].raw).toContain('# 这是注释');
  });

  it('keeps the preamble separate from the first heading', () => {
    const sections = splitMarkdownSections(['前言内容', '', '# 标题', '正文'].join('\n'));
    expect(sections[0].key).toBe('');
    expect(sections[0].label).toBe('文首');
    expect(sections[1].key).toBe('标题');
  });

  it('normalizes heading keys so the same section matches across versions', () => {
    const before = splitMarkdownSections('# 安装步骤：\n\n旧内容\n');
    const after = splitMarkdownSections('# 安装步骤\n\n新内容\n');
    expect(before[0].key).toBe(after[0].key);
  });

  it('produces one section per heading for a multi-section document', () => {
    const sections = splitMarkdownSections(
      ['# A', 'a', '## B', 'b', '### C', 'c'].join('\n'),
    );
    expect(sections).toHaveLength(3);
    expect(sections.map((s) => s.level)).toEqual([1, 2, 3]);
  });
});
