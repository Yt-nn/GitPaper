import { Table } from '@tiptap/extension-table';
import { NodeSelection } from '@tiptap/pm/state';

/**
 * Table with an extra deletion path.
 *
 * The stock extension only deletes a table when every cell is selected with a
 * CellSelection. Clicking the table's edge (or pressing Escape) produces a
 * NodeSelection instead, and Backspace there did nothing — users had no way to
 * remove a table without selecting all its cells first.
 */
export const GpTable = Table.extend({
  addKeyboardShortcuts() {
    const parent = this.parent?.() ?? {};
    return {
      ...parent,
      Backspace: ({ editor }) => {
        const { selection } = editor.state;
        if (selection instanceof NodeSelection && selection.node.type.name === 'table') {
          return editor.commands.deleteTable();
        }
        return parent.Backspace?.({ editor }) ?? false;
      },
      Delete: ({ editor }) => {
        const { selection } = editor.state;
        if (selection instanceof NodeSelection && selection.node.type.name === 'table') {
          return editor.commands.deleteTable();
        }
        return parent.Delete?.({ editor }) ?? false;
      },
    };
  },
});
