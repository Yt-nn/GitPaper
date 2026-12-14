import type { Editor } from '@tiptap/react';

/**
 * Finds the number a new ordered list should start from when the caret sits in
 * prose that interrupted an earlier list.
 *
 * Only paragraphs can be crossed: a heading, code block, quote, table or any
 * other block ends the chain, because continuing numbering across those would
 * be surprising. Returns null when there is no preceding list to continue.
 */
export function nextOrderedListStart(editor: Editor): number | null {
  const { $from } = editor.state.selection;
  if (editor.isActive('listItem') || editor.isActive('taskItem')) return null;

  const depth = $from.depth;
  if (depth < 1) return null;
  const container = $from.node(depth - 1);
  const index = $from.index(depth - 1);

  for (let i = index - 1; i >= 0; i -= 1) {
    const sibling = container.child(i);
    if (sibling.type.name === 'orderedList') {
      return Number(sibling.attrs.start ?? 1) + sibling.childCount;
    }
    if (sibling.type.name !== 'paragraph') return null;
  }
  return null;
}

/**
 * Toolbar/slash-menu ordered-list toggle that continues the numbering of a
 * list this block interrupted instead of always restarting at 1.
 */
export function toggleOrderedListContinue(editor: Editor): void {
  if (editor.isActive('orderedList')) {
    editor.chain().focus().toggleOrderedList().run();
    return;
  }

  const start = nextOrderedListStart(editor);
  editor.chain().focus().toggleOrderedList().run();
  if (start !== null && editor.isActive('orderedList')) {
    editor.chain().focus().updateAttributes('orderedList', { start }).run();
  }
}
