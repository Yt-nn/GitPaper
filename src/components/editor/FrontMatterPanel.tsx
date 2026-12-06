import { useState } from 'react';
import { ChevronDown, FileJson2 } from 'lucide-react';

interface FrontMatterPanelProps {
  value: string | null;
  onChange: (value: string | null) => void;
}

/**
 * Collapsible YAML front matter editor at the top of a Markdown document.
 * Empty content clears the front matter on save.
 */
export function FrontMatterPanel({ value, onChange }: FrontMatterPanelProps) {
  const hasContent = Boolean(value && value.trim());
  const [open, setOpen] = useState(false);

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
