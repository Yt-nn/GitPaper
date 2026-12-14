import { useEffect, useMemo, useState } from 'react';
import katex from 'katex';
import { Sigma, X } from 'lucide-react';

interface MathEditDialogProps {
  displayMode: boolean;
  initialValue: string;
  onCancel: () => void;
  onConfirm: (value: string) => void;
  onRemove?: () => void;
}

/**
 * Inline LaTeX editor with live KaTeX preview. Math nodes stay atoms in the
 * document; this dialog is the only edit surface in WYSIWYG mode.
 */
export function MathEditDialog({
  displayMode,
  initialValue,
  onCancel,
  onConfirm,
  onRemove,
}: MathEditDialogProps) {
  const [value, setValue] = useState(initialValue);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel]);

  const preview = useMemo(() => {
    try {
      return katex.renderToString(value || ' ', {
        displayMode,
        throwOnError: false,
        output: 'html',
        strict: false,
      });
    } catch {
      return '';
    }
  }, [value, displayMode]);

  return (
    <div
      className="fixed inset-x-0 bottom-0 top-12 z-50 flex items-center justify-center bg-black/30"
      onClick={onCancel}
    >
      <div
        className="gp-dialog w-[520px] max-w-[92vw] rounded-lg border p-4 shadow-xl"
        style={{ background: 'var(--gp-bg)', borderColor: 'var(--gp-border)' }}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="mb-3 flex items-center justify-between">
          <div className="flex items-center gap-1.5 text-sm font-medium">
            <Sigma size={15} style={{ color: 'var(--gp-accent)' }} />
            {displayMode ? '块级公式' : '行内公式'}
          </div>
          <button
            type="button"
            className="rounded p-1"
            style={{ color: 'var(--gp-text-muted)' }}
            onClick={onCancel}
          >
            <X size={14} />
          </button>
        </div>

        <textarea
          autoFocus
          rows={4}
          className="w-full resize-y rounded border px-3 py-2 font-mono text-sm outline-none"
          style={{
            background: 'var(--gp-bg-muted)',
            borderColor: 'var(--gp-border)',
            color: 'var(--gp-text)',
          }}
          placeholder={displayMode ? 'E = mc^2' : 'a^2 + b^2 = c^2'}
          value={value}
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
              event.preventDefault();
              onConfirm(value.trim());
            }
          }}
        />

        <div
          className="mt-3 min-h-[48px] overflow-auto rounded border px-3 py-3 text-center"
          style={{
            borderColor: 'var(--gp-border)',
            background: 'var(--gp-paper)',
            color: 'var(--gp-text)',
          }}
          // KaTeX HTML is generated locally from the user's own LaTeX.
          dangerouslySetInnerHTML={{ __html: preview || '<span style="opacity:.5">预览</span>' }}
        />

        <div className="mt-3 flex items-center justify-between gap-2">
          {onRemove ? (
            <button
              type="button"
              className="rounded px-2 py-1.5 text-sm"
              style={{ color: 'var(--gp-danger)' }}
              onClick={onRemove}
            >
              删除公式
            </button>
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            <button
              type="button"
              className="rounded px-3 py-1.5 text-sm"
              style={{ color: 'var(--gp-text-muted)' }}
              onClick={onCancel}
            >
              取消
            </button>
            <button
              type="button"
              className="rounded px-3 py-1.5 text-sm text-white"
              style={{ background: 'var(--gp-accent)' }}
              onClick={() => onConfirm(value.trim())}
            >
              确定
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
