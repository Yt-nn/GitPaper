import { describe, expect, it } from 'vitest';
import { parseMarkdown } from '../src/editor/markdown-parser';
import { serializeMarkdown } from '../src/editor/markdown-serializer';
import type { PMDoc, PMNode } from '../src/editor/types';

/**
 * Highlight is stored as `<mark>…</mark>` because Markdown has no colour
 * syntax. These tests pin the round-trip and the fallback behaviour for
 * malformed input, which must never lose source text.
 */

function roundTrip(source: string): string {
  const parsed = parseMarkdown(source);
  return serializeMarkdown(parsed.doc, { frontMatter: parsed.frontMatter });
}

/** Collects every mark type used in the document. */
function markTypes(doc: PMDoc): string[] {
  const types: string[] = [];
  const walk = (node: PMNode) => {
    for (const mark of node.marks ?? []) types.push(mark.type);
    for (const child of node.content ?? []) walk(child);
  };
  for (const node of doc.content) walk(node);
  return types;
}

describe('highlight round-trip', () => {
  it('parses <mark> into a highlight mark', () => {
    const parsed = parseMarkdown('这是 <mark>高亮</mark> 文字\n');
    expect(markTypes(parsed.doc)).toContain('highlight');
    expect(parsed.hasUnsupportedContent).toBe(false);
  });

  it('serializes a highlight mark back to <mark>', () => {
    const parsed = parseMarkdown('这是 <mark>高亮</mark> 文字\n');
    expect(roundTrip('这是 <mark>高亮</mark> 文字\n')).toBe('这是 <mark>高亮</mark> 文字\n');
    expect(parsed.hasUnsupportedContent).toBe(false);
  });

  it('keeps surrounding text outside the mark', () => {
    const parsed = parseMarkdown('前 <mark>中</mark> 后\n');
    const paragraph = parsed.doc.content[0];
    const texts = (paragraph.content ?? []).map((n) => ({
      text: n.text,
      highlighted: (n.marks ?? []).some((m) => m.type === 'highlight'),
    }));
    expect(texts).toEqual([
      { text: '前 ', highlighted: false },
      { text: '中', highlighted: true },
      { text: ' 后', highlighted: false },
    ]);
  });

  it('combines highlight with bold and italic', () => {
    const source = '<mark>**粗体高亮**</mark>\n';
    const parsed = parseMarkdown(source);
    const marks = markTypes(parsed.doc);
    expect(marks).toContain('highlight');
    expect(marks).toContain('bold');
    expect(roundTrip(source)).toBe(source);
  });

  it('handles multiple highlights in one paragraph', () => {
    const source = '<mark>一</mark> 和 <mark>二</mark>\n';
    const parsed = parseMarkdown(source);
    const highlighted = markTypes(parsed.doc).filter((m) => m === 'highlight');
    expect(highlighted).toHaveLength(2);
    expect(roundTrip(source)).toBe(source);
  });

  it('handles highlight inside a heading', () => {
    const source = '## <mark>标题高亮</mark>\n';
    expect(roundTrip(source)).toBe(source);
  });

  it('handles highlight inside a list item', () => {
    const source = '- <mark>列表高亮</mark>\n';
    expect(roundTrip(source)).toBe(source);
  });

  it('keeps an unclosed <mark> verbatim instead of swallowing the paragraph', () => {
    const source = '前 <mark>未闭合\n';
    const parsed = parseMarkdown(source);
    // The text must survive; it is reported as unsupported rather than dropped.
    expect(parsed.hasUnsupportedContent).toBe(true);
    expect(roundTrip(source)).toContain('未闭合');
  });

  it('keeps a stray </mark> verbatim', () => {
    const source = '前 </mark> 后\n';
    const parsed = parseMarkdown(source);
    expect(parsed.hasUnsupportedContent).toBe(true);
    expect(roundTrip(source)).toContain('</mark>');
  });

  it('leaves other inline HTML untouched', () => {
    const source = '前 <span style="color:red">红</span> 后\n';
    const parsed = parseMarkdown(source);
    expect(parsed.hasUnsupportedContent).toBe(true);
    expect(markTypes(parsed.doc)).not.toContain('highlight');
    expect(roundTrip(source)).toContain('<span style="color:red">');
  });

  it('does not treat <mark> inside a code block as a mark', () => {
    const source = '```\n<mark>code</mark>\n```\n';
    const parsed = parseMarkdown(source);
    expect(markTypes(parsed.doc)).not.toContain('highlight');
    expect(roundTrip(source)).toBe(source);
  });

  it('does not treat <mark> inside inline code as a mark', () => {
    const source = '`<mark>x</mark>`\n';
    const parsed = parseMarkdown(source);
    expect(markTypes(parsed.doc)).not.toContain('highlight');
    expect(roundTrip(source)).toBe(source);
  });
});
