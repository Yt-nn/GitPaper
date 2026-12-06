import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseMarkdown } from '../src/editor/markdown-parser';
import type { PMNode } from '../src/editor/types';

/**
 * Structural validation of the parsed document model.
 *
 * TipTap's schema is strict: `bulletList` may only contain `listItem`, and
 * `taskList` may only contain `taskItem`. Violations cause ProseMirror to
 * silently split nodes on `setContent`, which previously produced stray empty
 * lists. These tests guard against that class of bug.
 */

const FIXTURE_DIR = join(dirname(fileURLToPath(import.meta.url)), 'markdown-fixtures');

const INLINE_TYPES = new Set([
  'text',
  'hardBreak',
  'image',
  'inlineMath',
  'rawInline',
]);

const ALLOWED_CHILDREN: Record<string, string[]> = {
  doc: [
    'paragraph',
    'heading',
    'blockquote',
    'bulletList',
    'orderedList',
    'taskList',
    'codeBlock',
    'horizontalRule',
    'table',
    'rawBlock',
    'mathBlock',
    'image',
    'callout',
    'details',
  ],
  bulletList: ['listItem'],
  orderedList: ['listItem'],
  taskList: ['taskItem'],
  listItem: ['paragraph', 'bulletList', 'orderedList', 'taskList', 'codeBlock', 'blockquote', 'table', 'rawBlock', 'mathBlock', 'callout', 'details'],
  taskItem: ['paragraph', 'bulletList', 'orderedList', 'taskList', 'codeBlock', 'blockquote', 'table', 'rawBlock', 'mathBlock', 'callout', 'details'],
  blockquote: ['paragraph', 'heading', 'bulletList', 'orderedList', 'taskList', 'codeBlock', 'horizontalRule', 'rawBlock', 'mathBlock', 'callout', 'details'],
  callout: ['paragraph', 'heading', 'bulletList', 'orderedList', 'taskList', 'codeBlock', 'blockquote', 'horizontalRule', 'rawBlock', 'mathBlock'],
  details: ['detailsSummary', 'paragraph', 'heading', 'bulletList', 'orderedList', 'taskList', 'codeBlock', 'blockquote', 'horizontalRule', 'rawBlock', 'mathBlock', 'callout'],
  detailsSummary: [...INLINE_TYPES],
  table: ['tableRow'],
  tableRow: ['tableHeader', 'tableCell'],
  tableHeader: ['paragraph'],
  tableCell: ['paragraph'],
  paragraph: [...INLINE_TYPES],
  heading: [...INLINE_TYPES],
  codeBlock: ['text'],
};

function validate(node: PMNode, path: string, errors: string[]) {
  const allowed = ALLOWED_CHILDREN[node.type];
  if (allowed === undefined) {
    // Inline nodes and unknown leaf types are not validated here.
    return;
  }
  for (const child of node.content ?? []) {
    if (!allowed.includes(child.type)) {
      errors.push(`${path} > ${node.type} cannot contain ${child.type}`);
    }
    validate(child, `${path}/${node.type}`, errors);
  }
}

const fixtures = readdirSync(FIXTURE_DIR).filter((f: string) => f.endsWith('.md'));

describe('Parsed document structure is schema-valid', () => {
  it.each(fixtures)('%s produces valid nesting', (name: string) => {
    const source = readFileSync(join(FIXTURE_DIR, name), 'utf8');
    const parsed = parseMarkdown(source);

    const errors: string[] = [];
    validate(parsed.doc, '', errors);
    expect(errors).toEqual([]);
  });

  it('splits mixed task and bullet items into separate lists', () => {
    const source = `- plain item
- [x] done item
- [ ] todo item
- another plain item
`;
    const parsed = parseMarkdown(source);

    const types = parsed.doc.content.map((n) => n.type);
    expect(types).toEqual(['bulletList', 'taskList', 'bulletList']);

    const taskList = parsed.doc.content[1];
    expect(taskList.content?.map((i) => i.type)).toEqual(['taskItem', 'taskItem']);
    expect(taskList.content?.map((i) => i.attrs?.checked)).toEqual([true, false]);
  });

  it('keeps a pure task list as a single taskList', () => {
    const source = `- [x] one
- [ ] two
`;
    const parsed = parseMarkdown(source);
    expect(parsed.doc.content.map((n) => n.type)).toEqual(['taskList']);
  });

  it('keeps a pure bullet list as a single bulletList', () => {
    const source = `- one
- two
`;
    const parsed = parseMarkdown(source);
    expect(parsed.doc.content.map((n) => n.type)).toEqual(['bulletList']);
  });
});
