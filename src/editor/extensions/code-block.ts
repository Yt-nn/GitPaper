import { Node, mergeAttributes } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { createLowlight, common } from 'lowlight';

const lowlight = createLowlight(common);

/**
 * Code block with a language label and a language picker.
 *
 * The `language` attribute maps directly to the Markdown fence info string, so
 * ` ```rust ` round-trips unchanged.
 */
export const CodeBlock = Node.create({
  name: 'codeBlock',
  group: 'block',
  content: 'text*',
  marks: '',
  code: true,
  defining: true,
  isolating: true,

  addAttributes() {
    return {
      language: {
        default: null,
        parseHTML: (element) => element.getAttribute('data-language'),
        renderHTML: (attributes) => {
          if (!attributes.language) return {};
          return { 'data-language': attributes.language };
        },
      },
      meta: {
        default: null,
        parseHTML: (element) => element.getAttribute('data-meta'),
        renderHTML: (attributes) => {
          if (!attributes.meta) return {};
          return { 'data-meta': attributes.meta };
        },
      },
    };
  },

  parseHTML() {
    return [{ tag: 'pre', preserveWhitespace: 'full' }];
  },

  // StarterKit's built-in code block is disabled, so this extension must
  // provide the commands itself — otherwise `toggleCodeBlock` does not exist
  // and the toolbar button silently throws.
  addCommands() {
    return {
      setCodeBlock:
        (attributes) =>
        ({ commands }) =>
          commands.setNode(this.name, attributes),
      toggleCodeBlock:
        (attributes) =>
        ({ commands }) =>
          commands.toggleNode(this.name, 'paragraph', attributes),
    };
  },

  renderHTML({ node, HTMLAttributes }) {
    const language = (node.attrs.language as string | null) ?? '';
    return [
      'pre',
      mergeAttributes(HTMLAttributes, {
        'data-language': language || null,
        spellcheck: 'false',
      }),
      ['code', { class: language ? `language-${language}` : null }, 0],
    ];
  },

  addKeyboardShortcuts() {
    return {
      'Mod-Alt-c': () => this.editor.commands.toggleCodeBlock(),
      'Shift-Ctrl-\\': () => this.editor.commands.toggleCodeBlock(),
      // Tab must indent inside a code block instead of moving focus out of the
      // editor, which is what the browser would otherwise do.
      Tab: () => {
        if (!this.editor.isActive(this.name)) return false;
        this.editor.commands.insertContent('  ');
        return true;
      },
      'Shift-Tab': () => {
        if (!this.editor.isActive(this.name)) return false;
        const { $from } = this.editor.state.selection;
        // Only strip spaces directly before the caret, never a line break.
        const before = $from.parent.textBetween(
          Math.max(0, $from.parentOffset - 2),
          $from.parentOffset,
        );
        const spaces = before.match(/ +$/)?.[0].length ?? 0;
        if (spaces > 0) {
          this.editor.commands.deleteRange({ from: $from.pos - spaces, to: $from.pos });
        }
        return true;
      },
      // Backspace at the very start of an empty code block removes it, matching
      // the behaviour of the built-in extension.
      Backspace: () => {
        const { empty, $anchor } = this.editor.state.selection;
        if (!empty || $anchor.parent.type.name !== this.name) return false;
        if ($anchor.pos === 1 || !$anchor.parent.textContent.length) {
          return this.editor.commands.clearNodes();
        }
        return false;
      },
    };
  },

  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey('gp-code-language-label'),
        props: {
          decorations: (state) => {
            const decorations: Decoration[] = [];
            state.doc.descendants((node, pos) => {
              if (node.type.name !== 'codeBlock') return;
              const language = (node.attrs.language as string | null) ?? '';
              decorations.push(
                Decoration.widget(
                  pos + 1,
                  () => {
                    const span = document.createElement('span');
                    span.className = 'gp-code-language';
                    span.textContent = language || '纯文本';
                    span.contentEditable = 'false';
                    return span;
                  },
                  { side: -1 },
                ),
              );

              // Syntax highlight via lowlight when the language is registered.
              const text = node.textContent;
              if (!text || !language || !lowlight.registered(language)) return;
              try {
                const tree = lowlight.highlight(language, text);
                const flat = flattenHast(tree);
                let offset = 0;
                for (const piece of flat) {
                  const from = pos + 1 + offset;
                  const to = from + piece.value.length;
                  offset += piece.value.length;
                  if (piece.classes.length === 0) continue;
                  decorations.push(
                    Decoration.inline(from, to, {
                      class: piece.classes.map((c) => `hljs-${c}`).join(' '),
                    }),
                  );
                }
              } catch {
                // Highlight failures must never break editing.
              }
            });
            return DecorationSet.create(state.doc, decorations);
          },
        },
      }),
    ];
  },
});

interface FlatToken {
  value: string;
  classes: string[];
}

function flattenHast(
  node: { type?: string; value?: string; children?: unknown[]; properties?: { className?: string[] } },
  classes: string[] = [],
): FlatToken[] {
  if (node.type === 'text' && typeof node.value === 'string') {
    return [{ value: node.value, classes }];
  }
  const nextClasses =
    node.type === 'element' && node.properties?.className
      ? [...classes, ...node.properties.className]
      : classes;
  const children = (node.children ?? []) as typeof node[];
  return children.flatMap((child) => flattenHast(child, nextClasses));
}
