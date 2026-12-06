import { useEffect, useState } from 'react';
import type { Editor } from '@tiptap/react';
import { useEditorState } from '@tiptap/react';

interface EditorStatusBarProps {
  editor: Editor | null;
  sourceMode: boolean;
  sourceText: string;
  saving: boolean;
  dirty: boolean;
  saveError: string | null;
}

interface Counts {
  words: number;
  chars: number;
}

/** Counts CJK characters individually and other scripts by whitespace runs. */
function countText(text: string): Counts {
  const chars = text.replace(/\s/g, '').length;
  const cjk = (text.match(/[\u3400-\u4dbf\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g) ?? []).length;
  const latin = text
    .replace(/[\u3400-\u4dbf\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean).length;
  return { words: cjk + latin, chars };
}

export function EditorStatusBar({
  editor,
  sourceMode,
  sourceText,
  saving,
  dirty,
  saveError,
}: EditorStatusBarProps) {
  const [counts, setCounts] = useState<Counts>({ words: 0, chars: 0 });

  // Selection length is derived from editor state, so it updates on every
  // selection change without re-scanning the whole document.
  // Character count of the selected text (not ProseMirror position span).
  const selectionChars = useEditorState({
    editor,
    selector: ({ editor: instance }) => {
      if (!instance) return 0;
      const { from, to } = instance.state.selection;
      if (from === to) return 0;
      return instance.state.doc.textBetween(from, to, '', '').length;
    },
  });

  useEffect(() => {
    if (sourceMode) {
      setCounts(countText(sourceText));
      return;
    }
    if (!editor || editor.isDestroyed) return;

    const update = () => {
      const text = editor.state.doc.textBetween(0, editor.state.doc.content.size, '\n', ' ');
      setCounts(countText(text));
    };

    update();
    editor.on('update', update);
    return () => {
      editor.off('update', update);
    };
  }, [editor, sourceMode, sourceText]);

  const saveLabel = saveError
    ? '保存失败'
    : saving
      ? '保存中…'
      : dirty
        ? '未保存'
        : '已保存';

  const saveColor = saveError
    ? 'var(--gp-danger)'
    : dirty
      ? 'var(--gp-warning)'
      : 'var(--gp-text-muted)';

  return (
    <div
      className="flex h-6 shrink-0 items-center gap-3 border-t px-3 text-[11px]"
      style={{
        borderColor: 'var(--gp-border)',
        background: 'var(--gp-bg-muted)',
        color: 'var(--gp-text-muted)',
      }}
    >
      <span style={{ color: saveColor }}>{saveLabel}</span>
      <span className="opacity-40">|</span>
      <span>{counts.words} 字</span>
      <span>{counts.chars} 字符</span>
      {!sourceMode && (selectionChars ?? 0) > 0 && <span>已选 {selectionChars} 字</span>}
      <span className="ml-auto">{sourceMode ? 'Markdown 源码' : '所见即所得'}</span>
    </div>
  );
}
