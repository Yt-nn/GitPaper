import { Node, mergeAttributes } from '@tiptap/core';
import katex from 'katex';
import 'katex/dist/katex.min.css';

/**
 * Math nodes rendered with KaTeX.
 *
 * KaTeX output is injected through a NodeView (real DOM) rather than through
 * `renderHTML` attributes, because ProseMirror's `renderSpec` treats unknown
 * attribute keys as plain `setAttribute` calls — `innerHTML` would end up as a
 * literal attribute instead of parsed markup.
 */

export interface MathEditRequest {
  pos: number;
  value: string;
  displayMode: boolean;
}

export type MathEditHandler = (request: MathEditRequest) => void;

function renderMath(value: string, displayMode: boolean): string {
  try {
    return katex.renderToString(value, {
      displayMode,
      throwOnError: false,
      output: 'html',
      strict: false,
    });
  } catch {
    return '';
  }
}

function createMathView(displayMode: boolean, onEdit: MathEditHandler | null) {
  return ({
    node,
    getPos,
  }: {
    node: { attrs: Record<string, unknown> };
    getPos: () => number | undefined;
  }) => {
    const dom = document.createElement(displayMode ? 'div' : 'span');
    dom.className = displayMode ? 'gp-math-block' : 'gp-math-inline';
    dom.setAttribute(displayMode ? 'data-gp-math-block' : 'data-gp-math-inline', '');
    dom.contentEditable = 'false';
    dom.title = '双击编辑公式';

    const render = (value: string) => {
      const html = renderMath(value, displayMode);
      if (html) {
        dom.innerHTML = html;
        dom.classList.remove('gp-math-error');
      } else {
        dom.textContent = displayMode ? `$$${value}$$` : `$${value}$`;
        dom.classList.add('gp-math-error');
      }
    };

    render(String(node.attrs.value ?? ''));

    const openEditor = (event: Event) => {
      event.preventDefault();
      event.stopPropagation();
      const pos = getPos();
      if (typeof pos !== 'number' || !onEdit) return;
      onEdit({
        pos,
        value: String(node.attrs.value ?? ''),
        displayMode,
      });
    };

    dom.addEventListener('dblclick', openEditor);
    // Single click selects the atom; Enter opens the editor when focused.
    const onKeyDown = (event: Event) => {
      const key = (event as KeyboardEvent).key;
      if (key === 'Enter' || key === 'F2') openEditor(event);
    };
    dom.addEventListener('keydown', onKeyDown);

    return {
      dom,
      stopEvent: (event: Event) => {
        // Let dblclick / keyboard open the dialog without ProseMirror eating them.
        return event.type === 'dblclick' || event.type === 'keydown';
      },
      update: (updated: { attrs: Record<string, unknown> }) => {
        if (updated.attrs.value === node.attrs.value) return false;
        node = updated;
        render(String(updated.attrs.value ?? ''));
        return true;
      },
      destroy: () => {
        dom.removeEventListener('dblclick', openEditor);
        dom.removeEventListener('keydown', onKeyDown);
      },
    };
  };
}

export const MathBlock = Node.create<{ onEdit: MathEditHandler | null }>({
  name: 'mathBlock',
  group: 'block',
  atom: true,
  selectable: true,

  addOptions() {
    return { onEdit: null };
  },

  addAttributes() {
    return { value: { default: '' } };
  },

  parseHTML() {
    return [{ tag: 'div[data-gp-math-block]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      'div',
      mergeAttributes(HTMLAttributes, {
        'data-gp-math-block': '',
        class: 'gp-math-block',
      }),
    ];
  },

  addNodeView() {
    return createMathView(true, this.options.onEdit);
  },

  renderText({ node }) {
    return `$$\n${String(node.attrs.value ?? '')}\n$$`;
  },
});

export const InlineMath = Node.create<{ onEdit: MathEditHandler | null }>({
  name: 'inlineMath',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,

  addOptions() {
    return { onEdit: null };
  },

  addAttributes() {
    return { value: { default: '' } };
  },

  parseHTML() {
    return [{ tag: 'span[data-gp-math-inline]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      'span',
      mergeAttributes(HTMLAttributes, {
        'data-gp-math-inline': '',
        class: 'gp-math-inline',
      }),
    ];
  },

  addNodeView() {
    return createMathView(false, this.options.onEdit);
  },

  renderText({ node }) {
    return `$${String(node.attrs.value ?? '')}$`;
  },
});
