import { Extension } from '@tiptap/core';

/**
 * Final Tab handler in the editor's keymap chain.
 *
 * List items, tables and code blocks install their own Tab shortcuts. Those
 * handlers return `false` when the action is impossible (for example Tab on the
 * first list item), and the browser would then move focus to the toolbar or the
 * sidebar. This extension runs after them, swallows Tab/Shift-Tab, and provides
 * a predictable indentation fallback for ordinary paragraphs.
 */
export const TabKeymap = Extension.create({
  name: 'gpTabKeymap',

  addKeyboardShortcuts() {
    return {
      Tab: () => {
        const editor = this.editor;
        // The table extension already tried to move to the next cell and add a
        // row; nothing more to do, but never let focus escape the editor.
        if (editor.isActive('table')) return true;
        // ListItem consumed the key when sinking was possible. Swallow it
        // otherwise instead of jumping to another control.
        if (editor.isActive('listItem') || editor.isActive('taskItem')) return true;
        if (editor.isActive('codeBlock')) {
          if (!editor.state.selection.empty) return true;
          editor.commands.insertContent('  ');
          return true;
        }
        // Two spaces are Markdown-safe at the start of a line (four would turn
        // the paragraph into an indented code block). A selection is left
        // untouched: inserting here would delete the selected text.
        if (!editor.state.selection.empty) return true;
        editor.commands.insertContent('  ');
        return true;
      },

      'Shift-Tab': () => {
        const editor = this.editor;
        if (editor.isActive('table')) return true;
        // ListItem's own shortcut already attempted the lift.
        if (editor.isActive('listItem') || editor.isActive('taskItem')) return true;
        if (!editor.state.selection.empty) return true;

        const { $from } = editor.state.selection;
        const before = $from.parent.textBetween(
          Math.max(0, $from.parentOffset - 2),
          $from.parentOffset,
        );
        const spaces = before.match(/ +$/)?.[0].length ?? 0;
        if (spaces > 0) {
          editor.commands.deleteRange({ from: $from.pos - spaces, to: $from.pos });
        }
        return true;
      },
    };
  },
});
