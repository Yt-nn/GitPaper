import { describe, expect, it } from 'vitest';
import { Schema, type Node as PMNode } from '@tiptap/pm/model';
import { findMatches } from '../src/editor/extensions/find';

/**
 * `findMatches` drives both the highlight decorations and the "3/12" counter,
 * so its positions must line up exactly with ProseMirror document offsets.
 *
 * A minimal schema is used instead of the full editor schema: the search only
 * walks text nodes, so block types beyond paragraph/heading/codeBlock add no
 * coverage.
 */

const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { group: 'block', content: 'inline*' },
    heading: { group: 'block', content: 'inline*', attrs: { level: { default: 1 } } },
    codeBlock: { group: 'block', content: 'text*', marks: '', code: true },
    text: { group: 'inline' },
  },
});

/** Builds a document from `[type, text]` pairs, one block per entry. */
function docOf(...blocks: [string, string][]): PMNode {
  return schema.node(
    'doc',
    null,
    blocks.map(([type, text]) =>
      schema.node(type, type === 'heading' ? { level: 1 } : null, text ? [schema.text(text)] : []),
    ),
  );
}

describe('findMatches', () => {
  it('returns nothing for an empty query', () => {
    expect(findMatches(docOf(['paragraph', 'hello world']), '')).toEqual([]);
  });

  it('finds every occurrence in a paragraph', () => {
    expect(findMatches(docOf(['paragraph', 'alpha beta alpha gamma alpha']), 'alpha')).toHaveLength(
      3,
    );
  });

  it('is case-insensitive', () => {
    expect(findMatches(docOf(['paragraph', 'Hello HELLO hello']), 'hello')).toHaveLength(3);
  });

  it('does not match across block boundaries', () => {
    expect(findMatches(docOf(['paragraph', 'foo'], ['paragraph', 'bar']), 'foobar')).toEqual([]);
  });

  it('finds matches inside headings and code blocks', () => {
    const doc = docOf(['heading', 'target'], ['paragraph', 'target'], ['codeBlock', 'target']);
    expect(findMatches(doc, 'target')).toHaveLength(3);
  });

  it('returns positions that select the matched text', () => {
    const matches = findMatches(docOf(['paragraph', 'one two one']), 'one');
    expect(matches).toHaveLength(2);
    for (const match of matches) {
      expect(match.to - match.from).toBe(3);
    }
    expect(matches[1].from).toBeGreaterThan(matches[0].to);
  });

  it('does not report overlapping hits', () => {
    // "aaaa" contains "aa" at 0, 1 and 2; only non-overlapping hits are useful
    // for stepping through results.
    expect(findMatches(docOf(['paragraph', 'aaaa']), 'aa')).toHaveLength(2);
  });

  it('returns positions that resolve to the matched text', () => {
    const doc = docOf(['paragraph', 'one two one']);
    const matches = findMatches(doc, 'one');
    expect(doc.textBetween(matches[0].from, matches[0].to)).toBe('one');
    expect(doc.textBetween(matches[1].from, matches[1].to)).toBe('one');
  });
});
