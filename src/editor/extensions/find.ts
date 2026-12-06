import { Extension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import type { Node as PMNode } from '@tiptap/pm/model';

export interface FindMatch {
  from: number;
  to: number;
}

export interface FindState {
  query: string;
  matches: FindMatch[];
  activeIndex: number;
}

export const findPluginKey = new PluginKey<FindState>('gp-find');

/** Case-insensitive literal search across every text node in the document. */
export function findMatches(doc: PMNode, query: string): FindMatch[] {
  const needle = query.toLowerCase();
  if (!needle) return [];

  const matches: FindMatch[] = [];
  doc.descendants((node, pos) => {
    if (!node.isText || !node.text) return;
    const haystack = node.text.toLowerCase();
    let index = haystack.indexOf(needle);
    while (index !== -1) {
      matches.push({ from: pos + index, to: pos + index + needle.length });
      index = haystack.indexOf(needle, index + needle.length);
    }
  });
  return matches;
}

interface FindMeta {
  query?: string;
  activeIndex?: number;
}

/**
 * Highlights search hits with decorations instead of rewriting the document,
 * so searching never touches the undo history or the saved content.
 */
export const FindExtension = Extension.create({
  name: 'gpFind',

  addProseMirrorPlugins() {
    return [
      new Plugin<FindState>({
        key: findPluginKey,
        state: {
          init: () => ({ query: '', matches: [], activeIndex: 0 }),
          apply(tr, previous) {
            const meta = tr.getMeta(findPluginKey) as FindMeta | undefined;

            if (meta) {
              const query = meta.query ?? previous.query;
              const matches = findMatches(tr.doc, query);
              const requested = meta.activeIndex ?? previous.activeIndex;
              const activeIndex =
                matches.length === 0
                  ? 0
                  : Math.min(Math.max(requested, 0), matches.length - 1);
              return { query, matches, activeIndex };
            }

            // Keep the highlight list in sync while the user edits.
            if (tr.docChanged && previous.query) {
              const matches = findMatches(tr.doc, previous.query);
              const activeIndex =
                matches.length === 0 ? 0 : Math.min(previous.activeIndex, matches.length - 1);
              return { query: previous.query, matches, activeIndex };
            }

            return previous;
          },
        },
        props: {
          decorations(state) {
            const current = findPluginKey.getState(state);
            if (!current || current.matches.length === 0) return null;
            return DecorationSet.create(
              state.doc,
              current.matches.map((match, index) =>
                Decoration.inline(match.from, match.to, {
                  class: index === current.activeIndex ? 'gp-find-active' : 'gp-find-match',
                }),
              ),
            );
          },
        },
      }),
    ];
  },
});
