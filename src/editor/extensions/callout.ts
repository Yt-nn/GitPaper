import { Node, mergeAttributes } from '@tiptap/core';
import type { EditorState, Transaction } from '@tiptap/pm/state';

import { insertBlockAtCursor } from './insert-block';

/** GFM alert kinds. Serialized as `> [!NOTE]` and the three siblings. */
export type CalloutKind = 'note' | 'tip' | 'warning' | 'important';

const LABELS: Record<CalloutKind, string> = {
  note: '注意',
  tip: '提示',
  warning: '警告',
  important: '重要',
};

function isKind(value: string): value is CalloutKind {
  return value === 'note' || value === 'tip' || value === 'warning' || value === 'important';
}

/**
 * Editable GFM alert.
 *
 * The kind is an attribute; the title shown in the editor is not part of the
 * document, so the serializer can emit the canonical `> [!KIND]` marker.
 */
export const Callout = Node.create({
  name: 'callout',
  group: 'block',
  content: 'block+',
  defining: true,

  addAttributes() {
    return {
      kind: {
        default: 'note',
        parseHTML: (element) => element.getAttribute('data-callout') || 'note',
        renderHTML: (attributes) => ({
          'data-callout': String(attributes.kind ?? 'note'),
        }),
      },
    };
  },

  parseHTML() {
    return [{ tag: 'div.gp-callout' }];
  },

  renderHTML({ node, HTMLAttributes }) {
    const kind = String(node.attrs.kind ?? 'note');
    const label = isKind(kind) ? LABELS[kind] : LABELS.note;
    return [
      'div',
      mergeAttributes(HTMLAttributes, { class: 'gp-callout' }),
      ['div', { class: 'gp-callout-title', contenteditable: 'false' }, label],
      ['div', 0],
    ];
  },
});

/** Replaces the `/` trigger paragraph with a callout the user can type into. */
export function insertCallout(
  state: EditorState,
  dispatch: ((tr: Transaction) => void) | undefined,
  kind: CalloutKind,
): boolean {
  const type = state.schema.nodes.callout;
  const paragraph = state.schema.nodes.paragraph;
  if (!type || !paragraph) return false;
  const node = type.create({ kind }, paragraph.create());
  // +1 enters the callout, +1 enters its paragraph.
  return insertBlockAtCursor(state, dispatch, node, (start) => ({
    from: start + 2,
    to: start + 2,
  }));
}
