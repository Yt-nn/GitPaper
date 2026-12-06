import { Extension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import type { EditorView } from '@tiptap/pm/view';

export interface GhostState {
  text: string;
  pos: number;
  streaming: boolean;
}

export const ghostPluginKey = new PluginKey<GhostState | null>('gp-ai-ghost');

/**
 * Inline continuation preview. The text is a decoration, so it is not part of
 * the document until the user accepts it.
 */
export const AiGhost = Extension.create({
  name: 'aiGhost',

  addProseMirrorPlugins() {
    return [
      new Plugin<GhostState | null>({
        key: ghostPluginKey,
        state: {
          init: () => null,
          apply(tr, previous) {
            const meta = tr.getMeta(ghostPluginKey) as GhostState | null | undefined;
            if (meta !== undefined) return meta;
            if (!previous) return null;
            if (!tr.docChanged) return previous;
            const pos = tr.mapping.map(previous.pos, -1);
            if (pos < 0 || pos > tr.doc.content.size) return null;
            return { ...previous, pos };
          },
        },
        props: {
          decorations(state) {
            const current = ghostPluginKey.getState(state);
            if (!current) return null;
            const text = current.text || (current.streaming ? '…' : '');
            if (!text) return null;
            const pos = Math.max(0, Math.min(current.pos, state.doc.content.size));
            return DecorationSet.create(state.doc, [
              Decoration.widget(
                pos,
                () => {
                  const span = document.createElement('span');
                  span.className = 'gp-ai-ghost';
                  span.textContent = text;
                  span.title = 'Tab 接受，Esc 取消';
                  return span;
                },
                { side: 1, ignoreSelection: true, key: `ghost:${text}:${current.streaming ? 1 : 0}` },
              ),
            ]);
          },
        },
      }),
    ];
  },
});

/** Shows or clears the ghost. `null` removes it. Identical updates are skipped. */
export function setAiGhost(view: EditorView, next: GhostState | null) {
  const current = ghostPluginKey.getState(view.state);
  if (!next && !current) return;
  if (
    next &&
    current &&
    next.text === current.text &&
    next.pos === current.pos &&
    next.streaming === current.streaming
  ) {
    return;
  }
  view.dispatch(view.state.tr.setMeta(ghostPluginKey, next));
}
