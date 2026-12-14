import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { WrapText, Hash, FileCode2, Search, X, ChevronDown, ChevronUp } from 'lucide-react';
import { languageOf } from '../../utils/file-kind';
import { clearInternalCopy } from '../../editor/extensions/clipboard';

interface TextEditorProps {
  path: string;
  value: string;
  onChange: (value: string) => void;
  onSave: () => void;
  /** False while keep-alive-hidden; skips global shortcuts. */
  active?: boolean;
  /** Optional label override (e.g. Markdown source mode). */
  languageLabel?: string;
}

/**
 * Plain-text editor for txt/json/yaml/code files and Markdown source mode.
 *
 * A `<textarea>` is used deliberately: it keeps the bundle small, handles IME
 * input correctly, and preserves the file byte-for-byte (no reformatting).
 */
export function TextEditor({
  path,
  value,
  onChange,
  onSave,
  active = true,
  languageLabel,
}: TextEditorProps) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const lineNumbersRef = useRef<HTMLDivElement>(null);
  const findInputRef = useRef<HTMLInputElement>(null);
  const [wrap, setWrap] = useState(true);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [findIndex, setFindIndex] = useState(0);

  const lineCount = value.split('\n').length;
  const language = languageLabel ?? languageOf(path);

  const matches = useMemo(() => {
    const needle = findQuery;
    if (!needle) return [] as { start: number; end: number }[];
    const lower = value.toLowerCase();
    const target = needle.toLowerCase();
    const result: { start: number; end: number }[] = [];
    let from = 0;
    while (from < lower.length) {
      const hit = lower.indexOf(target, from);
      if (hit === -1) break;
      result.push({ start: hit, end: hit + needle.length });
      from = hit + Math.max(1, needle.length);
    }
    return result;
  }, [value, findQuery]);

  const syncScroll = useCallback(() => {
    if (lineNumbersRef.current && textareaRef.current) {
      lineNumbersRef.current.scrollTop = textareaRef.current.scrollTop;
    }
  }, []);

  useEffect(() => {
    if (!active) return;
    const handler = (event: KeyboardEvent) => {
      const mod = event.ctrlKey || event.metaKey;
      if (!mod) return;
      if (event.key.toLowerCase() === 's') {
        event.preventDefault();
        onSave();
      }
      if (event.key.toLowerCase() === 'f') {
        event.preventDefault();
        const selected = textareaRef.current
          ? value.slice(textareaRef.current.selectionStart, textareaRef.current.selectionEnd)
          : '';
        if (selected && !selected.includes('\n')) setFindQuery(selected);
        setFindOpen(true);
        requestAnimationFrame(() => findInputRef.current?.focus());
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [active, onSave, value]);

  useEffect(() => {
    if (!active || !findOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setFindOpen(false);
        textareaRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active, findOpen]);

  useEffect(() => {
    setFindIndex(0);
  }, [findQuery]);

  // Publish review clicked an issue in a plain-text file (or Markdown source
  // mode): select the reported line so the caret lands on the problem.
  useEffect(() => {
    if (!active) return;
    const handler = (event: Event) => {
      const info = (
        event as CustomEvent<{ path: string; line: number; handled?: boolean }>
      ).detail;
      if (!info || info.path !== path || !info.line) return;
      const target = textareaRef.current;
      if (!target) return;

      const lines = value.split('\n');
      const lineIndex = Math.min(Math.max(0, info.line - 1), Math.max(0, lines.length - 1));
      const start = lines
        .slice(0, lineIndex)
        .reduce((sum, line) => sum + line.length + 1, 0);
      const end = start + (lines[lineIndex]?.length ?? 0);

      target.focus();
      target.setSelectionRange(start, end);
      const computed = window.getComputedStyle(target);
      const lineHeight = Number.parseFloat(computed.lineHeight) || 22;
      target.scrollTop = Math.max(0, (lineIndex - 3) * lineHeight);
      syncScroll();
      info.handled = true;
    };
    window.addEventListener('gp-jump-source-line', handler);
    return () => window.removeEventListener('gp-jump-source-line', handler);
  }, [active, path, value, syncScroll]);

  const selectMatch = (index: number) => {
    if (matches.length === 0) return;
    const next = ((index % matches.length) + matches.length) % matches.length;
    setFindIndex(next);
    const match = matches[next];
    const target = textareaRef.current;
    if (!target) return;
    target.focus();
    target.setSelectionRange(match.start, match.end);
    // Approximate scroll so the hit is visible.
    const line = value.slice(0, match.start).split('\n').length;
    const lineHeight = 13 * 1.7;
    target.scrollTop = Math.max(0, (line - 3) * lineHeight);
    syncScroll();
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== 'Tab') return;
    event.preventDefault();
    const target = event.currentTarget;
    const start = target.selectionStart;
    const end = target.selectionEnd;
    const selected = value.slice(start, end);

    if (selected.includes('\n') || start !== end) {
      // Indent / outdent the selected lines.
      const lineStart = value.lastIndexOf('\n', start - 1) + 1;
      const lineEnd = end;
      const block = value.slice(lineStart, lineEnd);
      const lines = block.split('\n');
      const nextLines = event.shiftKey
        ? lines.map((line) => (line.startsWith('  ') ? line.slice(2) : line.replace(/^\t/, '')))
        : lines.map((line) => `  ${line}`);
      const nextBlock = nextLines.join('\n');
      const next = `${value.slice(0, lineStart)}${nextBlock}${value.slice(lineEnd)}`;
      onChange(next);
      requestAnimationFrame(() => {
        target.selectionStart = lineStart;
        target.selectionEnd = lineStart + nextBlock.length;
      });
      return;
    }

    if (event.shiftKey) return;
    const next = `${value.slice(0, start)}  ${value.slice(end)}`;
    onChange(next);
    requestAnimationFrame(() => {
      target.selectionStart = start + 2;
      target.selectionEnd = start + 2;
    });
  };

  return (
    <div className="flex h-full flex-col" style={{ background: 'var(--gp-bg)' }}>
      <div
        className="flex shrink-0 items-center gap-2 border-b px-3 py-1.5 text-[11px]"
        style={{ borderColor: 'var(--gp-border)', color: 'var(--gp-text-muted)' }}
      >
        <FileCode2 size={12} />
        <span className="font-mono">{language}</span>
        <span className="opacity-60">·</span>
        <span>{lineCount} 行</span>
        <span className="ml-auto flex items-center gap-1">
          <button
            className="flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-black/5"
            style={{ color: findOpen ? 'var(--gp-accent)' : 'inherit' }}
            onClick={() => {
              setFindOpen((open) => !open);
              requestAnimationFrame(() => findInputRef.current?.focus());
            }}
            title="查找 (Ctrl+F)"
          >
            <Search size={12} />
            查找
          </button>
          <button
            className="flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-black/5"
            style={{ color: wrap ? 'var(--gp-accent)' : 'inherit' }}
            onClick={() => setWrap((current) => !current)}
            title="切换自动换行"
          >
            <WrapText size={12} />
            换行
          </button>
          <span className="flex items-center gap-1 px-1.5 py-0.5">
            <Hash size={12} />
            UTF-8
          </span>
        </span>
      </div>

      {findOpen && (
        <div
          className="flex items-center gap-1 border-b px-3 py-1.5"
          style={{ borderColor: 'var(--gp-border)', background: 'var(--gp-bg-muted)' }}
        >
          <input
            ref={findInputRef}
            className="w-52 rounded border px-2 py-1 text-xs outline-none"
            style={{
              background: 'var(--gp-bg)',
              borderColor: 'var(--gp-border)',
              color: 'var(--gp-text)',
            }}
            placeholder="查找"
            value={findQuery}
            onChange={(event) => setFindQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                selectMatch(event.shiftKey ? findIndex - 1 : findIndex + 1);
              }
            }}
          />
          <span
            className="min-w-[46px] text-center text-[11px] tabular-nums"
            style={{
              color:
                findQuery && matches.length === 0 ? 'var(--gp-danger)' : 'var(--gp-text-muted)',
            }}
          >
            {findQuery
              ? matches.length === 0
                ? '无结果'
                : `${Math.min(findIndex + 1, matches.length)}/${matches.length}`
              : ''}
          </span>
          <button
            type="button"
            className="rounded p-1 disabled:opacity-35"
            style={{ color: 'var(--gp-text-muted)' }}
            disabled={matches.length === 0}
            onClick={() => selectMatch(findIndex - 1)}
          >
            <ChevronUp size={13} />
          </button>
          <button
            type="button"
            className="rounded p-1 disabled:opacity-35"
            style={{ color: 'var(--gp-text-muted)' }}
            disabled={matches.length === 0}
            onClick={() => selectMatch(findIndex + 1)}
          >
            <ChevronDown size={13} />
          </button>
          <button
            type="button"
            className="rounded p-1"
            style={{ color: 'var(--gp-text-muted)' }}
            onClick={() => {
              setFindOpen(false);
              textareaRef.current?.focus();
            }}
          >
            <X size={13} />
          </button>
        </div>
      )}

      <div className="flex min-h-0 flex-1">
        <div
          ref={lineNumbersRef}
          className="shrink-0 select-none overflow-hidden py-3 text-right font-mono text-[13px] leading-[1.7]"
          style={{
            background: 'var(--gp-bg-muted)',
            color: 'var(--gp-text-muted)',
            width: 52,
            paddingRight: 10,
            opacity: 0.65,
            whiteSpace: 'pre',
          }}
        >
          {Array.from({ length: lineCount }, (_, index) => (
            <div key={index}>{index + 1}</div>
          ))}
        </div>

        <textarea
          ref={textareaRef}
          className="min-w-0 flex-1 resize-none border-none py-3 pl-3 pr-4 font-mono text-[13px] leading-[1.7] outline-none"
          style={{
            background: 'var(--gp-bg)',
            color: 'var(--gp-text)',
            whiteSpace: wrap ? 'pre-wrap' : 'pre',
            overflowX: wrap ? 'hidden' : 'auto',
            tabSize: 2,
          }}
          value={value}
          spellCheck={false}
          wrap={wrap ? 'soft' : 'off'}
          onChange={(event) => onChange(event.target.value)}
          onCopy={clearInternalCopy}
          onCut={clearInternalCopy}
          onScroll={syncScroll}
          onKeyDown={handleKeyDown}
        />
      </div>
    </div>
  );
}
