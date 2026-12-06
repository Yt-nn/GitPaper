import { describe, expect, it } from 'vitest';
import { extractOutline } from '../src/components/editor/OutlinePanel';
import { parseMarkdown } from '../src/editor/markdown-parser';
import type { PMDoc } from '../src/editor/types';

/**
 * The outline panel maps a heading to a ProseMirror document position so the
 * editor can jump to it. An off-by-one here silently scrolls to the wrong
 * place, so the position maths is pinned down by tests.
 */

function outlineOf(markdown: string) {
  const { doc } = parseMarkdown(markdown);
  return extractOutline(doc);
}

describe('extractOutline', () => {
  it('returns nothing for a document without headings', () => {
    expect(outlineOf('just a paragraph\n')).toEqual([]);
  });

  it('lists headings in document order with their level', () => {
    const items = outlineOf('# One\n\ntext\n\n## Two\n\n### Three\n');
    expect(items.map((i) => [i.level, i.text])).toEqual([
      [1, 'One'],
      [2, 'Two'],
      [3, 'Three'],
    ]);
  });

  it('computes positions that point at the heading node', () => {
    const { doc } = parseMarkdown('# One\n\nparagraph\n\n## Two\n');
    const items = extractOutline(doc);

    // First heading starts at position 0; the second must come after the
    // first heading plus the paragraph that follows it.
    expect(items[0].pos).toBe(0);
    expect(items[1].pos).toBeGreaterThan(items[0].pos);
  });

  it('handles headings with inline marks by using their text', () => {
    const items = outlineOf('## **Bold** and `code`\n');
    expect(items).toHaveLength(1);
    expect(items[0].text).toBe('Bold and code');
  });

  it('falls back to a placeholder for empty headings', () => {
    const items = outlineOf('#\n');
    expect(items[0].text).toBe('(空标题)');
  });

  it('keeps positions increasing across mixed block types', () => {
    const items = outlineOf(
      '# A\n\n- item one\n- item two\n\n```js\ncode\n```\n\n## B\n\n> quote\n\n### C\n',
    );
    const positions = items.map((i) => i.pos);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
    expect(new Set(positions).size).toBe(positions.length);
  });

  it('matches ProseMirror node sizes for a simple document', () => {
    // "# Hi" is a heading with 2 characters: 1 + 2 + 1 = 4.
    const doc: PMDoc = {
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Hi' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'abc' }] },
        { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Yo' }] },
      ],
    };
    const items = extractOutline(doc);
    expect(items.map((i) => i.pos)).toEqual([0, 4 + 5]);
  });
});
