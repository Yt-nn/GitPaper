import { useCallback, useEffect, useState } from 'react';
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  CheckCircle2,
  Clock,
  GitCommitHorizontal,
  Loader2,
  RefreshCw,
  Trash2,
  XCircle,
} from 'lucide-react';
import type { CommitEntry, GitOperationRecord } from '../../types';
import * as api from '../../services/api';
import { useAppStore } from '../../stores/app-store';
import { useGitStore } from '../../stores/git-store';

interface GitHistoryPanelProps {
  onClose: () => void;
}

type Tab = 'commits' | 'operations';

const KIND_META: Record<string, { label: string; icon: typeof GitCommitHorizontal }> = {
  commit: { label: '提交', icon: GitCommitHorizontal },
  push: { label: '推送', icon: ArrowUpFromLine },
  pull: { label: '拉取', icon: ArrowDownToLine },
  fetch: { label: '获取', icon: RefreshCw },
};

function formatTime(timestamp: number): string {
  const date = new Date(timestamp * 1000);
  const now = Date.now();
  const diffMs = now - date.getTime();
  const minutes = Math.floor(diffMs / 60000);
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days} 天前`;
  return date.toLocaleDateString('zh-CN');
}

export function GitHistoryPanel({ onClose }: GitHistoryPanelProps) {
  const workspace = useAppStore((s) => s.workspace);
  const pushToast = useAppStore((s) => s.pushToast);
  const status = useGitStore((s) => s.status);

  const [tab, setTab] = useState<Tab>('commits');
  const [commits, setCommits] = useState<CommitEntry[]>([]);
  const [unpushedCount, setUnpushedCount] = useState(0);
  const [operations, setOperations] = useState<GitOperationRecord[]>([]);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    if (!workspace) return;
    setLoading(true);
    try {
      const [history, ops] = await Promise.all([
        api.gitHistory(60),
        api.gitOperationsList(),
      ]);
      setCommits(history.entries);
      setUnpushedCount(history.unpushedCount);
      setOperations(ops);
    } catch (error) {
      pushToast({ kind: 'error', message: `读取历史失败：${(error as Error).message}` });
    } finally {
      setLoading(false);
    }
  }, [workspace, pushToast]);

  useEffect(() => {
    void load();
  }, [load]);

  // Reload when a Git operation completes.
  useEffect(() => {
    const timer = window.setInterval(() => void load(), 6000);
    return () => window.clearInterval(timer);
  }, [load]);

  return (
    <div
      className="fixed inset-x-0 bottom-0 top-12 z-[70] flex items-center justify-center bg-black/35"
      onClick={onClose}
    >
      <div
        className="gp-dialog flex h-[560px] w-[680px] max-w-[94vw] flex-col rounded-lg border shadow-2xl"
        style={{ background: 'var(--gp-bg)', borderColor: 'var(--gp-border)' }}
        onClick={(event) => event.stopPropagation()}
      >
        <div
          className="flex items-center gap-3 border-b px-4 py-2.5"
          style={{ borderColor: 'var(--gp-border)' }}
        >
          <div className="flex gap-1">
            <button
              className="rounded px-2.5 py-1 text-xs"
              style={{
                background: tab === 'commits' ? 'var(--gp-accent-soft)' : 'transparent',
                color: tab === 'commits' ? 'var(--gp-accent)' : 'var(--gp-text-muted)',
              }}
              onClick={() => setTab('commits')}
            >
              提交历史
            </button>
            <button
              className="rounded px-2.5 py-1 text-xs opacity-70"
              style={{
                background: tab === 'operations' ? 'var(--gp-accent-soft)' : 'transparent',
                color: tab === 'operations' ? 'var(--gp-accent)' : 'var(--gp-text-muted)',
              }}
              onClick={() => setTab('operations')}
              title="会话内 Git 操作审计（可选）"
            >
              操作记录
            </button>
          </div>

          {tab === 'commits' && unpushedCount > 0 && (
            <span
              className="rounded px-1.5 py-0.5 text-[11px]"
              style={{
                background: 'color-mix(in srgb, var(--gp-warning) 15%, transparent)',
                color: 'var(--gp-warning)',
              }}
            >
              {unpushedCount} 个未推送
            </span>
          )}

          <span className="ml-auto flex items-center gap-1">
            {loading && (
              <Loader2 size={13} className="animate-spin" style={{ color: 'var(--gp-text-muted)' }} />
            )}
            <button
              className="rounded p-1"
              style={{ color: 'var(--gp-text-muted)' }}
              onClick={() => void load()}
              title="刷新"
            >
              <RefreshCw size={13} />
            </button>
            {tab === 'operations' && operations.length > 0 && (
              <button
                className="rounded p-1"
                style={{ color: 'var(--gp-text-muted)' }}
                title="清空记录"
                onClick={() => {
                  void api.gitOperationsClear().then(() => setOperations([]));
                }}
              >
                <Trash2 size={13} />
              </button>
            )}
            <button
              className="rounded px-2 py-1 text-xs"
              style={{ color: 'var(--gp-text-muted)' }}
              onClick={onClose}
            >
              关闭
            </button>
          </span>
        </div>

        <div className="min-h-0 flex-1 overflow-auto px-4 py-3">
          {tab === 'commits' && (
            <>
              {commits.length === 0 && !loading && (
                <div className="py-12 text-center text-xs" style={{ color: 'var(--gp-text-muted)' }}>
                  还没有任何提交
                </div>
              )}
              <div className="space-y-0.5">
                {commits.map((commit) => (
                  <div
                    key={commit.id}
                    className="flex items-start gap-2 rounded px-2 py-1.5"
                    style={{ background: commit.unpushed ? 'var(--gp-accent-soft)' : 'transparent' }}
                  >
                    <GitCommitHorizontal
                      size={13}
                      style={{
                        color: commit.unpushed ? 'var(--gp-accent)' : 'var(--gp-text-muted)',
                        marginTop: 2,
                        flexShrink: 0,
                      }}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span
                          className="truncate text-xs"
                          style={{ color: 'var(--gp-text)' }}
                          title={commit.summary}
                        >
                          {commit.summary}
                        </span>
                        {commit.unpushed && (
                          <span
                            className="shrink-0 rounded px-1 text-[10px]"
                            style={{
                              background: 'color-mix(in srgb, var(--gp-accent) 18%, transparent)',
                              color: 'var(--gp-accent)',
                            }}
                          >
                            未推送
                          </span>
                        )}
                      </div>
                      <div
                        className="mt-0.5 flex items-center gap-2 text-[11px]"
                        style={{ color: 'var(--gp-text-muted)' }}
                      >
                        <span className="font-mono">{commit.shortId}</span>
                        <span>{commit.author}</span>
                        <span className="flex items-center gap-0.5">
                          <Clock size={10} />
                          {formatTime(commit.timestamp)}
                        </span>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}

          {tab === 'operations' && (
            <>
              {operations.length === 0 && !loading && (
                <div className="py-12 text-center text-xs" style={{ color: 'var(--gp-text-muted)' }}>
                  本次会话还没有 Git 操作记录
                </div>
              )}
              <div className="space-y-1">
                {operations.map((op) => {
                  const meta = KIND_META[op.kind] ?? { label: op.kind, icon: GitCommitHorizontal };
                  const Icon = meta.icon;
                  return (
                    <div
                      key={op.id}
                      className="flex items-start gap-2 rounded border px-2.5 py-2"
                      style={{ borderColor: 'var(--gp-border)' }}
                    >
                      {op.success ? (
                        <CheckCircle2
                          size={13}
                          style={{ color: 'var(--gp-success)', marginTop: 2, flexShrink: 0 }}
                        />
                      ) : (
                        <XCircle
                          size={13}
                          style={{ color: 'var(--gp-danger)', marginTop: 2, flexShrink: 0 }}
                        />
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 text-xs">
                          <Icon size={11} style={{ color: 'var(--gp-text-muted)' }} />
                          <span style={{ color: 'var(--gp-text-muted)' }}>{meta.label}</span>
                          <span className="truncate" style={{ color: 'var(--gp-text)' }}>
                            {op.message}
                          </span>
                        </div>
                        {op.detail && (
                          <div
                            className="mt-0.5 truncate text-[11px]"
                            style={{ color: 'var(--gp-text-muted)' }}
                            title={op.detail}
                          >
                            {op.detail}
                          </div>
                        )}
                      </div>
                      <span
                        className="shrink-0 text-[11px]"
                        style={{ color: 'var(--gp-text-muted)' }}
                      >
                        {formatTime(op.timestamp)}
                      </span>
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>

        {status?.upstream && (
          <div
            className="border-t px-4 py-2 text-[11px]"
            style={{ borderColor: 'var(--gp-border)', color: 'var(--gp-text-muted)' }}
          >
            跟踪分支：{status.upstream}
            {status.ahead > 0 && ` · 领先 ${status.ahead}`}
            {status.behind > 0 && ` · 落后 ${status.behind}`}
          </div>
        )}
      </div>
    </div>
  );
}
