import { useEffect, useRef } from 'react';
import { ChevronDown, ChevronUp, Replace, ReplaceAll, X } from 'lucide-react';

interface FindBarProps {
  query: string;
  onQueryChange: (value: string) => void;
  replaceValue: string;
  onReplaceChange: (value: string) => void;
  showReplace: boolean;
  onToggleReplace: () => void;
  matchCount: number;
  activeIndex: number;
  onPrev: () => void;
  onNext: () => void;
  onReplace: () => void;
  onReplaceAll: () => void;
  onClose: () => void;
}

/**
 * Inline find/replace bar pinned to the top-right of the editor area.
 *
 * It is a plain DOM panel rather than a modal so the document stays visible and
 * the caret keeps its place while the user steps through matches.
 */
export function FindBar({
  query,
  onQueryChange,
  replaceValue,
  onReplaceChange,
  showReplace,
  onToggleReplace,
  matchCount,
  activeIndex,
  onPrev,
  onNext,
  onReplace,
  onReplaceAll,
  onClose,
}: FindBarProps) {
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  const counter = query ? (matchCount === 0 ? '无结果' : `${activeIndex + 1}/${matchCount}`) : '';

  return (
    <div
      className="gp-find-bar absolute right-4 top-2 z-30 flex flex-col gap-1 rounded-lg border p-1.5 shadow-lg"
      style={{ background: 'var(--gp-bg)', borderColor: 'var(--gp-border)' }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          if (event.shiftKey) onPrev();
          else onNext();
        }
      }}
    >
      <div className="flex items-center gap-1">
        <button
          type="button"
          className="gp-bubble-btn flex h-6 w-6 items-center justify-center rounded"
          style={{ color: 'var(--gp-text-muted)' }}
          title={showReplace ? '隐藏替换' : '显示替换'}
          onClick={onToggleReplace}
        >
          <ChevronDown
            size={13}
            style={{ transform: showReplace ? 'rotate(0deg)' : 'rotate(-90deg)', transition: 'transform 0.14s ease' }}
          />
        </button>

        <input
          ref={inputRef}
          className="w-44 rounded border px-2 py-1 text-xs outline-none"
          style={{
            background: 'var(--gp-bg-muted)',
            borderColor: 'var(--gp-border)',
            color: 'var(--gp-text)',
          }}
          placeholder="查找"
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
        />

        <span
          className="min-w-[46px] text-center text-[11px] tabular-nums"
          style={{ color: matchCount === 0 && query ? 'var(--gp-danger)' : 'var(--gp-text-muted)' }}
        >
          {counter}
        </span>

        <button
          type="button"
          className="gp-bubble-btn flex h-6 w-6 items-center justify-center rounded disabled:opacity-35"
          style={{ color: 'var(--gp-text-muted)' }}
          title="上一个 (Shift+Enter)"
          disabled={matchCount === 0}
          onClick={onPrev}
        >
          <ChevronUp size={13} />
        </button>
        <button
          type="button"
          className="gp-bubble-btn flex h-6 w-6 items-center justify-center rounded disabled:opacity-35"
          style={{ color: 'var(--gp-text-muted)' }}
          title="下一个 (Enter)"
          disabled={matchCount === 0}
          onClick={onNext}
        >
          <ChevronDown size={13} />
        </button>
        <button
          type="button"
          className="gp-bubble-btn flex h-6 w-6 items-center justify-center rounded"
          style={{ color: 'var(--gp-text-muted)' }}
          title="关闭 (Esc)"
          onClick={onClose}
        >
          <X size={13} />
        </button>
      </div>

      {showReplace && (
        <div className="flex items-center gap-1 pl-7">
          <input
            className="w-44 rounded border px-2 py-1 text-xs outline-none"
            style={{
              background: 'var(--gp-bg-muted)',
              borderColor: 'var(--gp-border)',
              color: 'var(--gp-text)',
            }}
            placeholder="替换为"
            value={replaceValue}
            onChange={(event) => onReplaceChange(event.target.value)}
          />
          <button
            type="button"
            className="gp-bubble-btn flex h-6 w-6 items-center justify-center rounded disabled:opacity-35"
            style={{ color: 'var(--gp-text-muted)' }}
            title="替换当前"
            disabled={matchCount === 0}
            onClick={onReplace}
          >
            <Replace size={13} />
          </button>
          <button
            type="button"
            className="gp-bubble-btn flex h-6 w-6 items-center justify-center rounded disabled:opacity-35"
            style={{ color: 'var(--gp-text-muted)' }}
            title="全部替换"
            disabled={matchCount === 0}
            onClick={onReplaceAll}
          >
            <ReplaceAll size={13} />
          </button>
        </div>
      )}
    </div>
  );
}
