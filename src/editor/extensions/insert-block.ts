import { type Node as ProseNode } from '@tiptap/pm/model';
import { TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state';

/**
 * Inserts a block at the caret.
 *
 * An empty paragraph is replaced when the parent schema allows it (a normal
 * block at the start of the document). Inside a list item the leading
 * paragraph is required, so the block is inserted after that paragraph.
 */
export function insertBlockAtCursor(
  state: EditorState,
  dispatch: ((tr: Transaction) => void) | undefined,
  node: ProseNode,
  placeCursor: (start: number) => { from: number; to: number },
): boolean {
  const { $from } = state.selection;
  if (!$from.parent.isTextblock || $from.depth < 1) return false;

  const container = $from.node($from.depth - 1);
  const index = $from.index($from.depth - 1);
  const replaceEmpty =
    $from.parent.content.size === 0 &&
    container.canReplaceWith(index, index + 1, node.type);

  let start = 0;
  const tr = state.tr;

  if (replaceEmpty) {
    start = $from.before();
    tr.replaceWith(start, $from.after(), node);
  } else {
    const after = $from.after();
    const $after = state.doc.resolve(after);
    const insertAt = $after.index();
    if (!$after.parent.canReplaceWith(insertAt, insertAt, node.type)) return false;
    start = after;
    tr.insert(after, node);
  }

  if (dispatch) {
    const range = placeCursor(start);
    const from = Math.max(0, Math.min(range.from, tr.doc.content.size));
    const to = Math.max(from, Math.min(range.to, tr.doc.content.size));
    tr.setSelection(TextSelection.create(tr.doc, from, to));
    dispatch(tr.scrollIntoView());
  }
  return true;
}
