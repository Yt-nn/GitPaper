import { Node, mergeAttributes } from '@tiptap/core';

/**
 * Read-only block used to preserve Markdown constructs we cannot edit yet
 * (raw HTML blocks, footnote definitions, link reference definitions, ...).
 *
 * The original source is stored verbatim in the `value` attribute and written
 * back unchanged by the serializer, so nothing is ever silently dropped.
 */
export const RawBlock = Node.create({
  name: 'rawBlock',
  group: 'block',
  atom: true,
  selectable: true,
  draggable: false,

  addAttributes() {
    return {
      value: { default: '' },
      format: { default: 'unknown' },
    };
  },

  parseHTML() {
    return [{ tag: 'div[data-gp-raw-block]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      'div',
      mergeAttributes(HTMLAttributes, {
        'data-gp-raw-block': '',
        class: 'gp-raw-block',
      }),
      String(HTMLAttributes.value ?? ''),
    ];
  },

  renderText({ node }) {
    return String(node.attrs.value ?? '');
  },
});

/**
 * Inline read-only node for unsupported inline syntax (inline HTML, footnote
 * references, unresolved reference links).
 */
export const RawInline = Node.create({
  name: 'rawInline',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,

  addAttributes() {
    return { value: { default: '' } };
  },

  parseHTML() {
    return [{ tag: 'span[data-gp-raw-inline]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      'span',
      mergeAttributes(HTMLAttributes, {
        'data-gp-raw-inline': '',
        class: 'gp-raw-inline',
      }),
      String(HTMLAttributes.value ?? ''),
    ];
  },

  renderText({ node }) {
    return String(node.attrs.value ?? '');
  },
});
