import { Node, mergeAttributes } from '@tiptap/core';
import { TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state';
import { Plugin } from '@tiptap/pm/state';

import { insertBlockAtCursor } from './insert-block';

const SUMMARY_PLACEHOLDER = '折叠标题';

/**
 * Editable `<details>` block.
 *
 * Summary is its own node so the title stays inline-editable. The body is
 * normal block content. The serializer writes the HTML form the parser reads
 * back, including when a blank line splits the HTML block.
 */
export const DetailsSummary = Node.create({
  name: 'detailsSummary',
  content: 'inline*',
  defining: true,
  isolating: true,

  parseHTML() {
    return [{ tag: 'details.gp-toggle > summary' }];
  },

  renderHTML() {
    return ['summary', 0];
  },
});

export const Details = Node.create({
  name: 'details',
  group: 'block',
  content: 'detailsSummary block+',
  defining: true,

  parseHTML() {
    return [{ tag: 'details.gp-toggle' }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      'details',
      mergeAttributes(HTMLAttributes, { class: 'gp-toggle', open: 'open' }),
      0,
    ];
  },

  addKeyboardShortcuts() {
    return {
      // Enter in the summary moves into the body instead of splitting the title.
      Enter: () => {
        if (!this.editor.isActive('detailsSummary')) return false;
        return this.editor.commands.command(({ state, tr, dispatch }) => {
          const { $from } = state.selection;
          for (let depth = $from.depth; depth > 0; depth -= 1) {
            if ($from.node(depth).type.name !== 'details') continue;
            const detailsPos = $from.before(depth);
            const summary = $from.node(depth).child(0);
            const insideBody = detailsPos + 1 + summary.nodeSize + 1;
            const target = Math.min(insideBody, tr.doc.content.size);
            tr.setSelection(TextSelection.near(tr.doc.resolve(target)));
            dispatch?.(tr.scrollIntoView());
            return true;
          }
          return false;
        });
      },
    };
  },

  addProseMirrorPlugins() {
    return [
      new Plugin({
        props: {
          // Clicking the summary toggles native `<details>`. Force it open so
          // the body stays editable; collapsing is a reader concern.
          handleDOMEvents: {
            toggle: (_view, event) => {
              const target = event.target;
              if (!(target instanceof HTMLDetailsElement)) return false;
              if (!target.classList.contains('gp-toggle')) return false;
              target.open = true;
              return true;
            },
          },
        },
      }),
    ];
  },
});

/** Inserts an open toggle and selects the placeholder summary. */
export function insertDetails(
  state: EditorState,
  dispatch: ((tr: Transaction) => void) | undefined,
): boolean {
  const details = state.schema.nodes.details;
  const summary = state.schema.nodes.detailsSummary;
  const paragraph = state.schema.nodes.paragraph;
  if (!details || !summary || !paragraph) return false;
  const node = details.create(null, [
    summary.create(null, state.schema.text(SUMMARY_PLACEHOLDER)),
    paragraph.create(),
  ]);
  const length = SUMMARY_PLACEHOLDER.length;
  return insertBlockAtCursor(state, dispatch, node, (start) => ({
    from: start + 2,
    to: start + 2 + length,
  }));
}
