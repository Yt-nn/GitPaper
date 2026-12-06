import { useEffect, useRef } from 'react';
import { Link2, Trash2, X } from 'lucide-react';

interface LinkPopoverProps {
  value: string;
  onChange: (value: string) => void;
  onApply: () => void;
  onRemove: () => void;
  onClose: () => void;
  /** Viewport coordinates for the caret/selection. */
  anchor: { top: number; left: number };
}

/**
 * Compact link editor anchored near the selection — replaces the old modal.
 */
export function LinkPopover({
  value,
  onChange,
  onApply,
  onRemove,
  onClose,
  anchor,
}: LinkPopoverProps) {
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div
      className="fixed z-[60] flex items-center gap-1 rounded-lg border p-1.5 shadow-lg"
      style={{
        top: Math.min(anchor.top + 8, window.innerHeight - 56),
        left: Math.min(Math.max(8, anchor.left), window.innerWidth - 360),
        background: 'var(--gp-bg)',
        borderColor: 'var(--gp-border)',
      }}
      onMouseDown={(event) => event.stopPropagation()}
    >
      <Link2 size={13} style={{ color: 'var(--gp-text-muted)' }} />
      <input
        ref={inputRef}
        className="w-56 rounded border px-2 py-1 text-xs outline-none"
        style={{
          background: 'var(--gp-bg-muted)',
          borderColor: 'var(--gp-border)',
          color: 'var(--gp-text)',
        }}
        placeholder="https://example.com"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            onApply();
          }
        }}
      />
      <button
        type="button"
        className="rounded px-2 py-1 text-xs text-white"
        style={{ background: 'var(--gp-accent)' }}
        onClick={onApply}
      >
        确定
      </button>
      <button
        type="button"
        className="rounded p-1"
        style={{ color: 'var(--gp-danger)' }}
        title="移除链接"
        onClick={onRemove}
      >
        <Trash2 size={13} />
      </button>
      <button
        type="button"
        className="rounded p-1"
        style={{ color: 'var(--gp-text-muted)' }}
        title="关闭"
        onClick={onClose}
      >
        <X size={13} />
      </button>
    </div>
  );
}
