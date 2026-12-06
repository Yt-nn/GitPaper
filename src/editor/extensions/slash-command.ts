import { Extension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import type { EditorState } from '@tiptap/pm/state';

export interface SlashState {
  active: boolean;
  /** Document position of the `/`. */
  from: number;
  /** End of the query (usually the caret). */
  to: number;
  query: string;
}

export const slashPluginKey = new PluginKey<SlashState>('gp-slash');

const INACTIVE: SlashState = { active: false, from: 0, to: 0, query: '' };

function insideListItem($from: EditorState['selection']['$from']): boolean {
  for (let depth = $from.depth; depth > 0; depth -= 1) {
    const name = $from.node(depth).type.name;
    if (name === 'listItem' || name === 'taskItem') return true;
  }
  return false;
}

/** True when the characters before the caret look like an open `/query`. */
export function readSlashState(state: EditorState): SlashState {
  const { $from } = state.selection;
  if (!$from.parent.isTextblock) return INACTIVE;
  // Only trigger at the start of a block (after optional whitespace) so URLs
  // and prose never open the menu mid-sentence.
  const textBefore = $from.parent.textBetween(0, $from.parentOffset, undefined, '\ufffc');
  const match = /(?:^|\s)\/([^\s/]*)$/.exec(textBefore);
  if (!match) return INACTIVE;
  // Block text must start with the slash (leading spaces are fine) so a URL
  // or a mid-sentence slash never opens the menu. List items are the
  // exception: `/` after the item text is still a command.
  const leading = textBefore.slice(0, textBefore.length - match[0].length);
  if (leading.trim().length > 0 && !insideListItem($from)) return INACTIVE;

  const query = match[1] ?? '';
  const from = $from.pos - match[0].trimStart().length;
  return { active: true, from, to: $from.pos, query };
}

/**
 * Tracks an open `/` command query without rendering UI. The React slash menu
 * reads plugin state and inserts nodes through normal editor commands.
 */
export const SlashCommand = Extension.create({
  name: 'slashCommand',

  addProseMirrorPlugins() {
    return [
      new Plugin<SlashState>({
        key: slashPluginKey,
        state: {
          init: (_, state) => readSlashState(state),
          apply(tr, previous, _old, state) {
            if (!tr.docChanged && !tr.selectionSet) return previous;
            return readSlashState(state);
          },
        },
        props: {
          handleKeyDown(view, event) {
            const current = slashPluginKey.getState(view.state);
            if (!current?.active) return false;
            // Escape dismisses by deleting the `/query` trigger.
            if (event.key === 'Escape') {
              view.dispatch(view.state.tr.delete(current.from, current.to));
              return true;
            }
            return false;
          },
        },
      }),
    ];
  },
});
