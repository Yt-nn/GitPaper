import { useEffect, useState } from 'react';
import type { Editor } from '@tiptap/react';
import { Code2 } from 'lucide-react';

interface CodeBlockToolbarProps {
  editor: Editor | null;
}

interface Position {
  top: number;
  left: number;
}

/** Languages offered in the picker; any other value can be typed in. */
const LANGUAGES = [
  'text',
  'ts',
  'tsx',
  'js',
  'jsx',
  'json',
  'rust',
  'python',
  'go',
  'java',
  'c',
  'cpp',
  'csharp',
  'bash',
  'shell',
  'sql',
  'html',
  'css',
  'yaml',
  'toml',
  'markdown',
];

/**
 * Language picker shown above the code block that currently holds the caret.
 *
 * The fence info string is part of the Markdown output, so it needs a UI —
 * otherwise the only way to set it is to leave the WYSIWYG view.
 */
export function CodeBlockToolbar({ editor }: CodeBlockToolbarProps) {
  const [position, setPosition] = useState<Position | null>(null);
  const [language, setLanguage] = useState('');
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;

    const update = () => {
      if (!editor.isEditable || !editor.isActive('codeBlock')) {
        setPosition(null);
        setOpen(false);
        return;
      }
      const { from } = editor.state.selection;
      const dom = editor.view.domAtPos(from).node;
      const element = dom instanceof HTMLElement ? dom : dom.parentElement;
      const pre = element?.closest('pre');
      if (!pre) {
        setPosition(null);
        return;
      }
      const rect = pre.getBoundingClientRect();
      const host = editor.view.dom.getBoundingClientRect();
      const next = {
        top: rect.top - host.top - 34,
        left: Math.max(0, rect.left - host.left),
      };
      setPosition((previous) =>
        previous && previous.top === next.top && previous.left === next.left ? previous : next,
      );
      setLanguage((editor.getAttributes('codeBlock').language as string | null) ?? '');
    };

    update();
    editor.on('selectionUpdate', update);
    editor.on('transaction', update);
    editor.on('focus', update);
    editor.on('blur', update);
    return () => {
      editor.off('selectionUpdate', update);
      editor.off('transaction', update);
      editor.off('focus', update);
      editor.off('blur', update);
    };
  }, [editor]);

  if (!editor || !position) return null;

  const apply = (value: string) => {
    editor
      .chain()
      .focus()
      .updateAttributes('codeBlock', { language: value.trim() || null })
      .run();
    setOpen(false);
  };

  return (
    <div
      className="gp-code-toolbar absolute z-20"
      style={{ top: position.top, left: position.left }}
      onMouseDown={(event) => event.preventDefault()}
    >
      <button
        type="button"
        className="gp-bubble-btn flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] shadow-sm"
        style={{
          background: 'var(--gp-bg)',
          borderColor: 'var(--gp-border)',
          color: 'var(--gp-text-muted)',
        }}
        title="设置代码块语言"
        onClick={() => setOpen((value) => !value)}
      >
        <Code2 size={12} />
        {language || '纯文本'}
      </button>

      {open && (
        <div
          className="gp-bubble-submenu absolute left-0 top-full mt-1 max-h-64 w-36 overflow-auto rounded-lg border p-1"
          style={{ background: 'var(--gp-bg)', borderColor: 'var(--gp-border)' }}
        >
          {LANGUAGES.map((item) => (
            <button
              key={item}
              type="button"
              className="gp-bubble-item flex w-full items-center rounded px-2 py-1 text-left text-[11px]"
              style={{
                background: language === item ? 'var(--gp-accent-soft)' : 'transparent',
                color: language === item ? 'var(--gp-accent)' : 'var(--gp-text)',
              }}
              onClick={() => apply(item === 'text' ? '' : item)}
            >
              {item}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
