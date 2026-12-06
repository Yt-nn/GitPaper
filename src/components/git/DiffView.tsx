import { useEffect, useState } from 'react';
import { FileWarning, Loader2, RefreshCw } from 'lucide-react';
import type { FileDiff } from '../../types';
import * as api from '../../services/api';
import { useAppStore } from '../../stores/app-store';
import type { DiffTabInfo } from '../../stores/document-store';

interface DiffViewProps {
  info: DiffTabInfo;
}

/**
 * Read-only unified diff for one file, either against the working tree or
 * against the parent of a specific commit.
 */
export function DiffView({ info }: DiffViewProps) {
  const pushToast = useAppStore((s) => s.pushToast);
  const [diff, setDiff] = useState<FileDiff | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);

    void (async () => {
      try {
        const result = info.commitId
          ? await api.gitCommitDiff(info.commitId, info.filePath)
          : await api.gitDiffFile(info.filePath);
        if (!cancelled) setDiff(result);
      } catch (err) {
        if (!cancelled) setError((err as Error).message);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [info.commitId, info.filePath, reloadKey]);

  const refresh = () => {
    setReloadKey((key) => key + 1);
    if (!info.commitId) {
      // The working tree may have changed since the tab was opened.
      pushToast({ kind: 'info', message: '已重新读取差异' });
    }
  };

  const additions =
    diff?.hunks.reduce(
      (sum, hunk) => sum + hunk.lines.filter((line) => line.origin === '+').length,
      0,
    ) ?? 0;
  const deletions =
    diff?.hunks.reduce(
      (sum, hunk) => sum + hunk.lines.filter((line) => line.origin === '-').length,
      0,
    ) ?? 0;

  return (
    <div className="flex h-full flex-col" style={{ background: 'var(--gp-bg)' }}>
      <div
        className="flex shrink-0 items-center gap-2 border-b px-3 py-1.5 text-[11px]"
        style={{ borderColor: 'var(--gp-border)', color: 'var(--gp-text-muted)' }}
      >
        <span className="truncate font-mono" style={{ color: 'var(--gp-text)' }}>
          {info.filePath}
        </span>
        {info.commitLabel && <span>· {info.commitLabel}</span>}
        {diff && !diff.isBinary && (
          <span className="flex items-center gap-1.5">
            <span style={{ color: 'var(--gp-success)' }}>+{additions}</span>
            <span style={{ color: 'var(--gp-danger)' }}>-{deletions}</span>
          </span>
        )}
        <button
          className="ml-auto flex items-center gap-1 rounded px-1.5 py-0.5"
          style={{ color: 'var(--gp-text-muted)' }}
          onClick={refresh}
          disabled={loading}
          title="重新读取差异"
        >
          <RefreshCw size={11} className={loading ? 'animate-spin' : ''} />
          刷新
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-auto">
        {loading && !diff && (
          <div className="flex items-center justify-center py-10">
            <Loader2 size={16} className="animate-spin" style={{ color: 'var(--gp-accent)' }} />
          </div>
        )}

        {error && (
          <div
            className="m-3 flex items-start gap-2 rounded border px-3 py-2 text-xs"
            style={{ borderColor: 'var(--gp-danger)', color: 'var(--gp-danger)' }}
          >
            <FileWarning size={13} style={{ marginTop: 2, flexShrink: 0 }} />
            <span>读取差异失败：{error}</span>
          </div>
        )}

        {diff && !error && (
          <>
            {diff.isBinary && (
              <div className="px-3 py-4 text-xs" style={{ color: 'var(--gp-text-muted)' }}>
                二进制文件，无法显示文本差异。
              </div>
            )}
            {!diff.isBinary && diff.hunks.length === 0 && (
              <div className="px-3 py-4 text-xs" style={{ color: 'var(--gp-text-muted)' }}>
                没有可显示的差异（文件内容未变化）。
              </div>
            )}
            {!diff.isBinary && diff.hunks.length > 0 && (
              <table className="w-full border-collapse font-mono text-[12px] leading-[1.6]">
                <tbody>
                  {diff.hunks.map((hunk, hunkIndex) => (
                    <HunkRows key={hunkIndex} header={hunk.header} lines={hunk.lines} />
                  ))}
                </tbody>
              </table>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function HunkRows({
  header,
  lines,
}: {
  header: string;
  lines: FileDiff['hunks'][number]['lines'];
}) {
  return (
    <>
      <tr>
        <td
          colSpan={3}
          className="select-none whitespace-pre px-3 py-1 text-[11px]"
          style={{
            background: 'var(--gp-bg-sunken)',
            color: 'var(--gp-text-muted)',
          }}
        >
          {header}
        </td>
      </tr>
      {lines.map((line, index) => {
        const added = line.origin === '+';
        const removed = line.origin === '-';
        const background = added
          ? 'color-mix(in srgb, var(--gp-success) 12%, transparent)'
          : removed
            ? 'color-mix(in srgb, var(--gp-danger) 12%, transparent)'
            : 'transparent';
        return (
          <tr key={index} style={{ background }}>
            <td
              className="w-10 select-none px-1 text-right align-top text-[11px]"
              style={{ color: 'var(--gp-text-muted)', opacity: 0.7 }}
            >
              {line.oldLineno ?? ''}
            </td>
            <td
              className="w-10 select-none px-1 text-right align-top text-[11px]"
              style={{ color: 'var(--gp-text-muted)', opacity: 0.7 }}
            >
              {line.newLineno ?? ''}
            </td>
            <td
              className="whitespace-pre-wrap break-all px-2 align-top"
              style={{
                color: added
                  ? 'var(--gp-success)'
                  : removed
                    ? 'var(--gp-danger)'
                    : 'var(--gp-text)',
              }}
            >
              <span className="select-none opacity-60">{line.origin === ' ' ? ' ' : line.origin}</span>
              {line.content}
            </td>
          </tr>
        );
      })}
    </>
  );
}
