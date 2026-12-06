import { Extension } from '@tiptap/core';
import { InputRule } from '@tiptap/core';

/**
 * Extra Markdown shortcuts beyond StarterKit: task items and fenced code blocks.
 */
export const MarkdownInputRules = Extension.create({
  name: 'markdownInputRules',

  addInputRules() {
    const rules: InputRule[] = [];

    if (this.editor.schema.nodes.taskList && this.editor.schema.nodes.taskItem) {
      rules.push(
        new InputRule({
          find: /^\s*[-*+]\s\[( |x|X)\]\s$/,
          handler: ({ chain, range, match }) => {
            const checked = match[1] !== ' ';
            chain()
              .deleteRange(range)
              .toggleTaskList()
              .updateAttributes('taskItem', { checked })
              .run();
          },
        }),
      );
    }

    if (this.editor.schema.nodes.codeBlock) {
      rules.push(
        new InputRule({
          find: /^```([a-zA-Z0-9_-]*)?$/,
          handler: ({ chain, range, match }) => {
            const language = match[1] ?? '';
            chain()
              .deleteRange(range)
              .command(({ commands }) =>
                commands.setNode('codeBlock', { language }),
              )
              .run();
          },
        }),
      );
    }

    return rules;
  },
});
