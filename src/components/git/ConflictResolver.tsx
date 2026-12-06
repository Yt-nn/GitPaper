import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronLeft,
  ChevronRight,
  Loader2,
  GitMerge,
  Columns2,
  FileWarning,
  XCircle,
} from 'lucide-react';
import type { ConflictSides } from '../../types';
import * as api from '../../services/api';
import { useAppStore } from '../../stores/app-store';
import { useGitStore } from '../../stores/git-store';
import {
  applyChoice,
  allConflictsResolved,
  buildMergePlan,
  composeMerged,
  type ConflictChoice,
  type MergeBlock,
} from '../../editor/conflict-merge';

interface ConflictResolverProps {
  paths: string[];
  onClose: () => void;
  onResolved: () => void;
}

/**
 * Heading-aware conflict UI (side rail): walk conflicted Markdown files
 * section by section, pick 保留本地 / 用远端 / 两边都要, then stage + continue.
 */
export function ConflictResolver({ paths, onClose, onResolved }: ConflictResolverProps) {
  const pushToast = useAppStore((s) => s.pushToast);
  const refreshGit = useGitStore((s) => s.refresh);

  const [index, setIndex] = useState(0);
  const [sides, setSides] = useState<ConflictSides | null>(null);
  const [blocks, setBlocks] = useState<MergeBlock[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [remaining, setRemaining] = useState(paths);

  const path = remaining[index] ?? remaining[0] ?? null;
  const unresolved = useMemo(
    () => blocks.filter((b) => b.status === 'conflict').length,
    [blocks],
  );

  const loadPath = useCallback(
    async (target: string) => {
      setLoading(true);
      setError(null);
      setSides(null);
      setBlocks([]);
      try {
        const result = await api.gitConflictSides(target);
        setSides(result);
        if (result.isBinary) {
          setBlocks([]);
        } else if (result.isMarkdown) {
          const plan = buildMergePlan(result.base, result.ours, result.theirs);
          setBlocks(plan.blocks);
        } else {
          const plan = buildMergePlan(result.base, result.ours, result.theirs);
          setBlocks(plan.blocks);
        }
      } catch (err) {
        setError((err as Error).message);
      } finally {
        setLoading(false);
      }
    },
    [],
  );

  useEffect(() => {
    if (!path) return;
    void loadPath(path);
  }, [path, loadPath]);

  const choose = (id: string, choice: ConflictChoice) => {
    setBlocks((prev) => prev.map((b) => (b.id === id ? applyChoice(b, choice) : b)));
  };

  const resolveWhole = async (side: 'ours' | 'theirs') => {
    if (!path) return;
    setBusy(true);
    try {
      await api.gitResolveConflict(path, side);
      pushToast({
        kind: 'success',
        message: side === 'ours' ? `已保留本地版本：${path}` : `已采用远程版本：${path}`,
      });
      await advanceAfterFile(path);
    } catch (err) {
      pushToast({ kind: 'error', message: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const applyMerged = async () => {
    if (!path || !sides) return;
    if (!allConflictsResolved(blocks)) {
      pushToast({ kind: 'error', message: `还有 ${unresolved} 处冲突未选择` });
      return;
    }
    setBusy(true);
    try {
      const content = composeMerged(blocks);
      await api.gitConflictApply(path, content);
      pushToast({ kind: 'success', message: `已按章节合并：${path}` });
      await advanceAfterFile(path);
    } catch (err) {
      pushToast({ kind: 'error', message: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const advanceAfterFile = async (donePath: string) => {
    const nextRemaining = remaining.filter((p) => p !== donePath);
    setRemaining(nextRemaining);
    await refreshGit();
    window.dispatchEvent(new CustomEvent('gp-reload-clean-tabs'));
    window.dispatchEvent(new CustomEvent('gp-refresh-tree'));

    if (nextRemaining.length === 0) {
      try {
        const result = await api.gitContinueMerge();
        pushToast({ kind: 'success', message: `合并完成：${result.summary}` });
        await refreshGit();
        onResolved();
        onClose();
      } catch (err) {
        // Not in merge state (e.g. already cleaned) — still close the UI.
        pushToast({
          kind: 'info',
          message: `冲突文件已处理。（${(err as Error).message}）`,
        });
        await refreshGit();
        onResolved();
        onClose();
      }
      return;
    }
    setIndex(0);
  };

  const abortMerge = async () => {
    const confirmed = await api.dialogConfirm(
      '取消合并',
      '将丢弃本次合并产生的所有改动，工作区恢复到合并前的提交。此操作不可撤销。',
    );
    if (!confirmed) return;
    setBusy(true);
    try {
      await api.gitAbortMerge();
      pushToast({ kind: 'success', message: '已取消合并，仓库恢复到合并前状态' });
      await refreshGit();
      window.dispatchEvent(new CustomEvent('gp-reload-clean-tabs'));
      window.dispatchEvent(new CustomEvent('gp-protect-dirty-tabs'));
      window.dispatchEvent(new CustomEvent('gp-refresh-tree'));
      onResolved();
      onClose();
    } catch (err) {
      pushToast({ kind: 'error', message: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  if (remaining.length === 0) {
    return null;
  }

  return (
    <div
      className="flex h-full flex-col"
      style={{ background: 'var(--gp-paper)' }}
    >
      <header
        className="flex shrink-0 items-center gap-2 border-b px-4 py-2.5"
        style={{ borderColor: 'var(--gp-border)', background: 'var(--gp-bg-muted)' }}
      >
        <GitMerge size={16} style={{ color: 'var(--gp-accent)' }} />
        <div className="min-w-0 flex-1">
          <div className="text-[13px] font-semibold" style={{ color: 'var(--gp-text)' }}>
            段落级合并冲突
          </div>
          <div className="truncate text-[11px]" style={{ color: 'var(--gp-text-muted)' }}>
            {path} · {index + 1}/{remaining.length} 个冲突文件
            {unresolved > 0 && ` · 本文件剩 ${unresolved} 处待选`}
          </div>
        </div>
        <button
          type="button"
          className="rounded p-1.5 disabled:opacity-40"
          style={{ color: 'var(--gp-text-muted)' }}
          disabled={index <= 0}
          onClick={() => setIndex((v) => Math.max(0, v - 1))}
          title="上一个文件"
        >
          <ChevronLeft size={16} />
        </button>
        <button
          type="button"
          className="rounded p-1.5 disabled:opacity-40"
          style={{ color: 'var(--gp-text-muted)' }}
          disabled={index >= remaining.length - 1}
          onClick={() => setIndex((v) => Math.min(remaining.length - 1, v + 1))}
          title="下一个文件"
        >
          <ChevronRight size={16} />
        </button>
        <button
          type="button"
          className="flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] disabled:opacity-40"
          style={{ borderColor: 'var(--gp-danger)', color: 'var(--gp-danger)' }}
          disabled={busy}
          onClick={() => void abortMerge()}
          title="丢弃本次合并，回到合并前"
        >
          <XCircle size={12} />
          取消合并
        </button>
        <button
          type="button"
          className="rounded-md border px-2 py-1 text-[11px]"
          style={{ borderColor: 'var(--gp-border)', color: 'var(--gp-text)' }}
          onClick={onClose}
        >
          稍后处理
        </button>
      </header>

      {loading && (
        <div
          className="flex flex-1 items-center justify-center gap-2 text-sm"
          style={{ color: 'var(--gp-text-muted)' }}
        >
          <Loader2 size={16} className="animate-spin" />
          读取三方内容…
        </div>
      )}

      {error && (
        <div className="m-4 rounded-md border px-3 py-2 text-xs" style={{ color: 'var(--gp-danger)' }}>
          {error}
        </div>
      )}

      {!loading && sides?.isBinary && (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6">
          <FileWarning size={28} style={{ color: 'var(--gp-warning)' }} />
          <div className="text-sm" style={{ color: 'var(--gp-text)' }}>
            二进制文件无法做段落合并
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              className="rounded-md px-3 py-1.5 text-xs text-white"
              style={{ background: 'var(--gp-accent)' }}
              disabled={busy}
              onClick={() => void resolveWhole('ours')}
            >
              保留本地
            </button>
            <button
              type="button"
              className="rounded-md border px-3 py-1.5 text-xs"
              style={{ borderColor: 'var(--gp-border)', color: 'var(--gp-text)' }}
              disabled={busy}
              onClick={() => void resolveWhole('theirs')}
            >
              采用远程
            </button>
          </div>
        </div>
      )}

      {!loading && sides && !sides.isBinary && (
        <>
          <div className="min-h-0 flex-1 overflow-auto px-4 py-3">
            <div className="mx-auto flex max-w-4xl flex-col gap-3">
              {blocks.map((block) => (
                <BlockCard key={block.id} block={block} onChoose={choose} />
              ))}
            </div>
          </div>

          <footer
            className="flex shrink-0 items-center gap-2 border-t px-4 py-2.5"
            style={{ borderColor: 'var(--gp-border)', background: 'var(--gp-bg-muted)' }}
          >
            <button
              type="button"
              className="rounded-md border px-2.5 py-1.5 text-[11px] disabled:opacity-40"
              style={{ borderColor: 'var(--gp-border)', color: 'var(--gp-text)' }}
              disabled={busy}
              onClick={() => void resolveWhole('ours')}
            >
              整文件保留本地
            </button>
            <button
              type="button"
              className="rounded-md border px-2.5 py-1.5 text-[11px] disabled:opacity-40"
              style={{ borderColor: 'var(--gp-border)', color: 'var(--gp-text)' }}
              disabled={busy}
              onClick={() => void resolveWhole('theirs')}
            >
              整文件采用远程
            </button>
            <div className="ml-auto flex items-center gap-2">
              {unresolved > 0 && (
                <span className="flex items-center gap-1 text-[11px]" style={{ color: 'var(--gp-warning)' }}>
                  <AlertTriangle size={12} />
                  {unresolved} 处待选
                </span>
              )}
              <button
                type="button"
                className="flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium text-white disabled:opacity-40"
                style={{ background: 'var(--gp-accent)' }}
                disabled={busy || unresolved > 0}
                onClick={() => void applyMerged()}
              >
                {busy ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />}
                应用合并并继续
              </button>
            </div>
          </footer>
        </>
      )}
    </div>
  );
}

function BlockCard({
  block,
  onChoose,
}: {
  block: MergeBlock;
  onChoose: (id: string, choice: ConflictChoice) => void;
}) {
  const isConflict = block.status === 'conflict';

  return (
    <section
      className="overflow-hidden rounded-xl border"
      style={{
        borderColor: isConflict ? 'color-mix(in srgb, var(--gp-warning) 55%, var(--gp-border))' : 'var(--gp-border)',
        background: 'var(--gp-bg)',
      }}
    >
      <div
        className="flex items-center gap-2 border-b px-3 py-1.5"
        style={{
          borderColor: 'var(--gp-border)',
          background: isConflict
            ? 'color-mix(in srgb, var(--gp-warning) 10%, var(--gp-bg-muted))'
            : 'var(--gp-bg-muted)',
        }}
      >
        {isConflict ? (
          <AlertTriangle size={13} style={{ color: 'var(--gp-warning)' }} />
        ) : (
          <Check size={13} style={{ color: 'var(--gp-success)' }} />
        )}
        <span className="min-w-0 flex-1 truncate text-[12px] font-medium" style={{ color: 'var(--gp-text)' }}>
          {block.label}
        </span>
        <span className="text-[10px]" style={{ color: 'var(--gp-text-muted)' }}>
          {block.reason}
        </span>
      </div>

      {isConflict ? (
        <div className="grid gap-0 md:grid-cols-2">
          <SidePane
            title="本地 (ours)"
            text={block.ours || '（空 / 已删除）'}
            accent="var(--gp-accent)"
            active={block.choice === 'ours'}
            onPick={() => onChoose(block.id, 'ours')}
          />
          <SidePane
            title="远程 (theirs)"
            text={block.theirs || '（空 / 已删除）'}
            accent="var(--gp-success)"
            active={block.choice === 'theirs'}
            onPick={() => onChoose(block.id, 'theirs')}
          />
        </div>
      ) : (
        <pre
          className="max-h-48 overflow-auto whitespace-pre-wrap break-words px-3 py-2 font-mono text-[11px] leading-relaxed"
          style={{ color: 'var(--gp-text)', margin: 0 }}
        >
          {block.content || '（空）'}
        </pre>
      )}

      {isConflict && (
        <div
          className="flex flex-wrap items-center gap-1.5 border-t px-3 py-1.5"
          style={{ borderColor: 'var(--gp-border)' }}
        >
          <ChoiceButton active={block.choice === 'ours'} onClick={() => onChoose(block.id, 'ours')}>
            保留本地
          </ChoiceButton>
          <ChoiceButton active={block.choice === 'theirs'} onClick={() => onChoose(block.id, 'theirs')}>
            采用远程
          </ChoiceButton>
          <ChoiceButton active={block.choice === 'both'} onClick={() => onChoose(block.id, 'both')}>
            <Columns2 size={11} />
            两边都要
          </ChoiceButton>
          {block.base ? (
            <ChoiceButton active={block.choice === 'base'} onClick={() => onChoose(block.id, 'base')}>
              用祖先版本
            </ChoiceButton>
          ) : null}
        </div>
      )}
    </section>
  );
}

function SidePane({
  title,
  text,
  accent,
  active,
  onPick,
}: {
  title: string;
  text: string;
  accent: string;
  active: boolean;
  onPick: () => void;
}) {
  return (
    <button
      type="button"
      className="border-b px-3 py-2 text-left md:border-b-0 md:border-r"
      style={{
        borderColor: 'var(--gp-border)',
        background: active ? 'color-mix(in srgb, var(--gp-accent-soft) 80%, transparent)' : 'transparent',
      }}
      onClick={onPick}
    >
      <div className="mb-1 text-[10px] font-semibold" style={{ color: accent }}>
        {title}
        {active ? ' · 已选' : ''}
      </div>
      <pre
        className="max-h-40 overflow-auto whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed"
        style={{ color: 'var(--gp-text)', margin: 0 }}
      >
        {text}
      </pre>
    </button>
  );
}

function ChoiceButton({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      className="flex items-center gap-1 rounded-md px-2 py-1 text-[11px]"
      style={{
        background: active ? 'var(--gp-accent)' : 'transparent',
        color: active ? '#fff' : 'var(--gp-text)',
        border: active ? '1px solid transparent' : '1px solid var(--gp-border)',
      }}
      onClick={onClick}
    >
      {children}
    </button>
  );
}
