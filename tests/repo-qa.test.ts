import { describe, expect, it } from 'vitest';
import { splitCitations } from '../src/components/git/RepoAskPanel';

/**
 * Citations are the trust mechanism of repository Q&A: every claim must point
 * at a real file. These tests pin the rule that only repository-looking paths
 * become links, so ordinary bracketed prose never renders as a dead source.
 */
describe('splitCitations', () => {
  it('turns a path citation into a link segment', () => {
    const segments = splitCitations('部署见 [docs/deploy.md#安装]。');
    expect(segments).toHaveLength(3);
    expect(segments[0]).toEqual({ text: '部署见 ', citation: false });
    expect(segments[1]).toEqual({ text: 'docs/deploy.md#安装', citation: true });
    expect(segments[2]).toEqual({ text: '。', citation: false });
  });

  it('keeps bracketed prose as plain text', () => {
    const segments = splitCitations('注意 [重要] 这一点。');
    expect(segments.every((s) => !s.citation)).toBe(true);
  });

  it('handles multiple citations in one answer', () => {
    const segments = splitCitations('[a.md] 和 [b.md] 都相关。');
    const citations = segments.filter((s) => s.citation).map((s) => s.text);
    expect(citations).toEqual(['a.md', 'b.md']);
  });

  it('preserves text after the last citation', () => {
    const segments = splitCitations('见 [a.md]，然后继续。');
    expect(segments[segments.length - 1]).toEqual({ text: '，然后继续。', citation: false });
  });

  it('returns a single plain segment when there is no citation', () => {
    const segments = splitCitations('仓库文档中没有找到相关内容。');
    expect(segments).toEqual([{ text: '仓库文档中没有找到相关内容。', citation: false }]);
  });
});
