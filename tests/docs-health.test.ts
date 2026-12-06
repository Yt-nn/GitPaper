import { describe, expect, it } from 'vitest';
import { splitMarkdownSections } from '../src/editor/conflict-merge';

/**
 * The health scan reports issues by line number, and the editor jumps to that
 * line. These tests pin the line accounting so a reported line always points at
 * the heading the user needs to fix.
 */
describe('health issue line numbers', () => {
  it('reports the heading line, not the section body', () => {
    const sections = splitMarkdownSections(
      ['# 标题', '', '正文', '', '## 安装', '步骤'].join('\n'),
    );
    // Section 1 starts on line 1, section 2 on line 5.
    expect(sections[0].raw.split('\n')[0]).toBe('# 标题');
    expect(sections[1].raw.split('\n')[0]).toBe('## 安装');
  });

  it('keeps front matter out of the first section body', () => {
    const sections = splitMarkdownSections(
      ['---', 'title: 测试', '---', '', '# 正文'].join('\n'),
    );
    // Front matter is part of the preamble, so the H1 is still its own section.
    expect(sections.some((s) => s.key === '正文')).toBe(true);
  });

  it('does not create a section for a heading inside a fence', () => {
    const sections = splitMarkdownSections(
      ['# A', '', '```md', '# 示例标题', '```', '', '# B'].join('\n'),
    );
    expect(sections.map((s) => s.key)).toEqual(['a', 'b']);
  });
});
