import { useEffect, useRef, useState } from 'react';
import { ChevronDown, FileJson2 } from 'lucide-react';

interface FrontMatterPanelProps {
  /** Repository path, used to ignore jumps meant for another tab. */
  path: string;
  value: string | null;
  onChange: (value: string | null) => void;
}

/**
 * Collapsible YAML front matter editor at the top of a Markdown document.
 * Empty content clears the front matter on save.
 */
export function FrontMatterPanel({ path, value, onChange }: FrontMatterPanelProps) {
  const hasContent = Boolean(value && value.trim());
  const [open, setOpen] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [pendingLine, setPendingLine] = useState<number | null>(null);

  // Publish review may flag a secret in the front matter. Those lines are not
  // part of the ProseMirror document, so the panel claims the jump itself.
  useEffect(() => {
    const handler = (event: Event) => {
      const info = (
        event as CustomEvent<{ path: string; line: number; handled?: boolean }>
      ).detail;
      if (!info || info.path !== path || !info.line || !hasContent) return;
      const contentLines = (value ?? '').split('\n').length;
      const totalLines = contentLines + 2; // opening and closing `---`
      if (info.line < 1 || info.line > totalLines) return;
      setOpen(true);
      setPendingLine(info.line);
      info.handled = true;
    };
    window.addEventListener('gp-jump-source-line', handler);
    return () => window.removeEventListener('gp-jump-source-line', handler);
  }, [path, value, hasContent]);

  useEffect(() => {
    if (pendingLine == null || !open) return;
    const frame = window.requestAnimationFrame(() => {
      const textarea = textareaRef.current;
      if (!textarea) return;
      const lines = (value ?? '').split('\n');
      // Line 1 is the opening fence; content starts at line 2.
      const contentLine = Math.min(Math.max(1, pendingLine - 2), Math.max(1, lines.length));
      const start = lines
        .slice(0, contentLine - 1)
        .reduce((sum, line) => sum + line.length + 1, 0);
      const end = start + (lines[contentLine - 1]?.length ?? 0);
      textarea.focus();
      textarea.setSelectionRange(start, end);
      const lineHeight = Number.parseFloat(window.getComputedStyle(textarea).lineHeight) || 20;
      textarea.scrollTop = Math.max(0, (contentLine - 3) * lineHeight);
      setPendingLine(null);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [pendingLine, open, value]);

  if (!hasContent && !open) {
    return (
      <div className="border-b" style={{ borderColor: 'var(--gp-border)' }}>
        <button
          type="button"
          className="flex w-full items-center gap-2 px-3 py-1 text-left text-[10px] opacity-50 hover:opacity-80"
          style={{ color: 'var(--gp-text-muted)' }}
          onClick={() => setOpen(true)}
        >
          <FileJson2 size={11} />
          添加文稿属性
        </button>
      </div>
    );
  }

  return (
    <div
      className="border-b"
      style={{ borderColor: 'var(--gp-border)', background: 'var(--gp-bg-muted)' }}
    >
      <button
        type="button"
        className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[11px]"
        style={{ color: 'var(--gp-text-muted)' }}
        onClick={() => setOpen((current) => !current)}
      >
        <ChevronDown
          size={12}
          style={{
            transform: open ? 'rotate(0deg)' : 'rotate(-90deg)',
            transition: 'transform 120ms ease',
          }}
        />
        <FileJson2 size={12} />
        文稿属性
        {!hasContent && <span className="opacity-60">（空）</span>}
      </button>

      {open && (
        <div className="px-3 pb-2">
          <textarea
            ref={textareaRef}
            className="w-full resize-y rounded border px-2 py-1.5 font-mono text-[12px] leading-relaxed outline-none"
            style={{
              background: 'var(--gp-bg)',
              borderColor: 'var(--gp-border)',
              color: 'var(--gp-text)',
              minHeight: 72,
            }}
            placeholder={'title: 文档标题\ntags: [draft]'}
            value={value ?? ''}
            spellCheck={false}
            onChange={(event) => {
              const next = event.target.value;
              onChange(next.trim() === '' ? null : next);
            }}
          />
        </div>
      )}
    </div>
  );
}
