import { Mark, mergeAttributes } from '@tiptap/core';

/**
 * Text highlight, stored in Markdown as `<mark>…</mark>`.
 *
 * Markdown has no colour syntax, so inline HTML is the only lossless option.
 * `<mark>` is used instead of `<span style="background:…">` because it is
 * semantic, renders in every Markdown viewer, and survives GitHub's HTML
 * sanitizer (which strips `style` attributes).
 */
export const Highlight = Mark.create({
  name: 'highlight',
  // Keep it exclusive with code: a highlighted code span is not valid Markdown.
  excludes: 'code',

  parseHTML() {
    return [{ tag: 'mark' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ['mark', mergeAttributes(HTMLAttributes, { class: 'gp-highlight' }), 0];
  },

  addKeyboardShortcuts() {
    return {
      'Mod-Shift-h': () => this.editor.commands.toggleMark(this.name),
    };
  },
});
