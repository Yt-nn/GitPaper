import type { Editor } from '@tiptap/react';
import type { PMNode } from './types';
import { parseMarkdown } from './markdown-parser';
import { serializeMarkdown } from './markdown-serializer';

export interface SelectionPayload {
  /** Text sent to the model. Markdown when `isBlock` is true. */
  text: string;
  /** True when the selection covers whole top-level blocks. */
  isBlock: boolean;
  /** Index of the first covered top-level block. */
  startIndex: number;
  /** Index of the last covered top-level block. */
  endIndex: number;
}

/**
 * Sends Markdown for whole-block selections so list and heading structure is
 * preserved. Partial selections stay plain text to avoid rewriting the block.
 */
export function extractSelection(editor: Editor, from: number, to: number): SelectionPayload {
  const doc = editor.state.doc;
  const $from = doc.resolve(from);
  const $to = doc.resolve(to);

  const plain = doc.textBetween(from, to, '\n', '\n');

  // A selection ending on a boundary must not pull in the following block.
  const starts: number[] = [];
  let offset = 0;
  for (let i = 0; i < doc.childCount; i += 1) {
    starts.push(offset);
    offset += doc.child(i).nodeSize;
  }

  const lastIndex = Math.max(0, doc.childCount - 1);
  const startIndex = Math.min($from.index(0), lastIndex);
  let endIndex = Math.min($to.index(0), lastIndex);
  if (endIndex > startIndex && to === starts[endIndex]) endIndex -= 1;

  if (startIndex > endIndex) {
    return { text: plain, isBlock: false, startIndex, endIndex };
  }

  // Whole-block selections must match the concatenated block text exactly.
  const parts: string[] = [];
  for (let i = startIndex; i <= endIndex; i += 1) {
    const child = doc.child(i);
    parts.push(child.textBetween(0, child.content.size, '\n', '\n'));
  }
  // Match `textBetween`'s newline block separator.
  const blockText = parts.join('\n');

  if (plain !== blockText) {
    return { text: plain, isBlock: false, startIndex, endIndex };
  }

  const nodes: PMNode[] = [];
  for (let i = startIndex; i <= endIndex; i += 1) {
    nodes.push(doc.child(i).toJSON() as PMNode);
  }

  const markdown = serializeMarkdown(
    { type: 'doc', content: nodes },
    { trailingNewline: false },
  );

  if (!markdown.trim()) {
    return { text: plain, isBlock: false, startIndex, endIndex };
  }

  return { text: markdown, isBlock: true, startIndex, endIndex };
}

/** Position range covering the top-level blocks `[startIndex, endIndex]`. */
export function blockRange(
  editor: Editor,
  startIndex: number,
  endIndex: number,
): { from: number; to: number } {
  const doc = editor.state.doc;
  let from = 0;
  for (let i = 0; i < startIndex; i += 1) from += doc.child(i).nodeSize;
  let to = from;
  for (let i = startIndex; i <= endIndex; i += 1) to += doc.child(i).nodeSize;
  return { from, to };
}

/** Snapshot of the top-level blocks `[startIndex, endIndex]`, for later reuse. */
export function blockNodes(editor: Editor, startIndex: number, endIndex: number): PMNode[] {
  const doc = editor.state.doc;
  const nodes: PMNode[] = [];
  for (let i = startIndex; i <= endIndex; i += 1) {
    nodes.push(doc.child(i).toJSON() as PMNode);
  }
  return nodes;
}

/**
 * True when the text already carries block-level Markdown syntax.
 *
 * Used to decide whether bare newlines should be promoted to paragraph breaks:
 * doing that to a list would turn it into a loose list with blank lines between
 * items.
 */
export function hasBlockMarkers(text: string): boolean {
  return /^\s*(?:[-*+]\s|\d+[.)]\s|#{1,6}\s|>)/m.test(text);
}

const LIST_TYPES = new Set(['taskList', 'bulletList', 'orderedList']);

/**
 * Writes a model answer back into the block structure of the original selection.
 *
 * Models reliably drop structural markers when polishing or translating: a task
 * list comes back as one item plus bare paragraphs, and a blockquote comes back
 * as plain paragraphs. Replacing the selection with that answer flattens the
 * document. When the answer has exactly one line per original text block, the
 * wording can be mapped back onto the original tree instead.
 *
 * Returns null when the answer cannot be mapped safely (different line count,
 * or blocks with no text slot such as code and tables), so the caller keeps the
 * model's own structure.
 */
export function restoreBlockStructure(original: PMNode[], generated: PMNode[]): PMNode[] | null {
  // Only selections that carry structure worth protecting are restored. For
  // plain paragraphs and headings the model's own answer is already correct,
  // and forcing it back could drop a list the user actually asked for.
  if (!hasStructuralBlock(original)) return null;

  const slots: PMNode[] = [];
  if (!collectTextSlots(original, slots) || slots.length === 0) return null;

  const lines = collectLines(generated);
  if (lines.length !== slots.length) return null;

  const rebuilt = original.map(cloneNode);
  const targets: PMNode[] = [];
  if (!collectTextSlots(rebuilt, targets)) return null;

  targets.forEach((block, index) => {
    block.content = inlineFromLine(lines[index]);
  });

  return rebuilt;
}

/** True when the selection contains a list or a blockquote. */
function hasStructuralBlock(nodes: PMNode[]): boolean {
  return nodes.some((node) => {
    if (LIST_TYPES.has(node.type) || node.type === 'blockquote') return true;
    return hasStructuralBlock(node.content ?? []);
  });
}

/** Fence languages that mean "this is Markdown", not "this is code". */
const MARKDOWN_LANGS = new Set(['markdown', 'md', 'mdx', 'gfm']);

/**
 * Unwraps an answer the model wrapped in a Markdown code fence.
 *
 * Asked to generate or rewrite a document, models often answer with
 * ```` ```markdown … ``` ````. Parsed literally that becomes one code block, so
 * the user gets a grey box instead of headings and lists. A fence tagged as
 * Markdown is always a wrapper; a bare fence is unwrapped only when its content
 * clearly parses as document structure, so a real code snippet is left alone.
 */
export function unwrapMarkdownFence(nodes: PMNode[]): PMNode[] {
  if (nodes.length !== 1 || nodes[0].type !== 'codeBlock') return nodes;

  const language = String(nodes[0].attrs?.language ?? '').toLowerCase();
  const code = (nodes[0].content ?? []).map((child) => child.text ?? '').join('');
  if (!code.trim()) return nodes;

  const inner = parseMarkdown(code).doc.content;
  if (inner.length === 0) return nodes;

  if (MARKDOWN_LANGS.has(language)) return inner;

  // A bare fence is ambiguous. Only unwrap it when the content is unmistakably
  // a document: several blocks, at least one of them structural.
  if (language === '' && inner.length > 1 && hasStructuralBlock(inner)) return inner;

  return nodes;
}

/**
 * Collects every block that holds one line of the answer, in document order.
 *
 * Returns false for blocks that have no line slot (code, tables, raw blocks,
 * images): mapping the answer back would silently drop them.
 */
function collectTextSlots(nodes: PMNode[], out: PMNode[]): boolean {
  for (const node of nodes) {
    switch (node.type) {
      case 'paragraph':
      case 'heading':
        out.push(node);
        break;
      case 'blockquote':
        if (!collectTextSlots(node.content ?? [], out)) return false;
        break;
      case 'bulletList':
      case 'orderedList':
      case 'taskList':
        if (!collectItemParagraphs(node, out)) return false;
        break;
      default:
        return false;
    }
  }
  return true;
}

/**
 * Collects the leading paragraph of every item, depth first.
 *
 * Returns false when an item carries anything besides its leading paragraph and
 * nested lists: those extra blocks have no slot in the answer, so mapping the
 * answer back would silently drop them.
 */
function collectItemParagraphs(list: PMNode, out: PMNode[]): boolean {
  for (const item of list.content ?? []) {
    const blocks = item.content ?? [];
    const first = blocks[0];
    if (!first || first.type !== 'paragraph') return false;
    out.push(first);
    for (const child of blocks.slice(1)) {
      if (!LIST_TYPES.has(child.type)) return false;
      if (!collectItemParagraphs(child, out)) return false;
    }
  }
  return true;
}

/**
 * Flattens generated blocks into one line per text block, in document order.
 *
 * Serializing first keeps inline marks (`**bold**`, links) in the line, so the
 * wording can be re-parsed into the original tree without losing formatting.
 */
function collectLines(nodes: PMNode[]): string[] {
  const markdown = serializeMarkdown(
    { type: 'doc', content: nodes },
    { trailingNewline: false },
  );
  return markdown
    .split('\n')
    .map((line) => line.replace(BLOCK_MARKER, '').trim())
    .filter((line) => line.length > 0);
}

/**
 * Leading block marker: heading hashes, quote markers, list bullets and GFM
 * checkboxes. The slot already knows its own block type, so the marker the
 * model repeated must not end up as literal text inside it.
 */
const BLOCK_MARKER = /^\s*(?:#{1,6}\s+|>\s?|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)/;

/**
 * Turns one answer line into inline content.
 *
 * The line may still carry a block marker (models often keep it on the first
 * item only), and it may contain emphasis or links, so it goes through the
 * Markdown parser rather than becoming a plain text node.
 */
function inlineFromLine(line: string): PMNode[] | undefined {
  const text = line.replace(BLOCK_MARKER, '').trim();
  if (!text) return undefined;
  const first = parseMarkdown(text).doc.content[0];
  if (first && first.type === 'paragraph') return first.content;
  return [{ type: 'text', text }];
}

function cloneNode(node: PMNode): PMNode {
  return {
    ...node,
    attrs: node.attrs ? { ...node.attrs } : undefined,
    marks: node.marks?.map((mark) => ({
      ...mark,
      attrs: mark.attrs ? { ...mark.attrs } : undefined,
    })),
    content: node.content?.map(cloneNode),
  };
}
