import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import {
  Search,
  RefreshCw,
  Lock,
  Globe,
  FolderOpen,
  Plus,
  Download,
  Loader2,
  Clock,
  X,
} from 'lucide-react';
import type { CloneProgress, ProviderId, RepositorySummary } from '../../types';
import * as api from '../../services/api';
import { useAppStore } from '../../stores/app-store';

interface RepositoryPickerProps {
  /** Opens the on-demand connection dialog. */
  onConnect: () => void;
}

type Mode = 'list' | 'create' | 'clone';

const PROVIDER_LABEL: Record<ProviderId, string> = {
  github: 'GitHub',
  gitee: 'Gitee',
};

function repoCacheKey(provider: ProviderId, login: string): string {
  return `gitpaper.repos.${provider}.${login.toLowerCase()}`;
}

export function RepositoryPicker({ onConnect }: RepositoryPickerProps) {
  const auth = useAppStore((s) => s.auth);
  const recentWorkspaces = useAppStore((s) => s.recentWorkspaces);
  const refreshRecent = useAppStore((s) => s.refreshRecent);
  const openWorkspace = useAppStore((s) => s.openWorkspace);
  const setWorkspace = useAppStore((s) => s.setWorkspace);
  const setActiveProvider = useAppStore((s) => s.setActiveProvider);
  const pushToast = useAppStore((s) => s.pushToast);

  const [mode, setMode] = useState<Mode>('list');
  const [provider, setProvider] = useState<ProviderId>(
    auth.activeProvider ?? auth.account?.provider ?? 'github',
  );
  const [repos, setRepos] = useState<RepositorySummary[]>([]);
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fromCache, setFromCache] = useState(false);
  const requestSeq = useRef(0);

  const account = auth.accounts.find((item) => item.provider === provider) ?? null;
  const availableProviders = [...new Set(auth.accounts.map((item) => item.provider))];

  useEffect(() => {
    if (auth.activeProvider) setProvider(auth.activeProvider);
  }, [auth.activeProvider]);

  // Create form
  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [isPrivate, setIsPrivate] = useState(false);
  const [autoInit, setAutoInit] = useState(true);
  const [creating, setCreating] = useState(false);

  // Clone state
  const [cloneTarget, setCloneTarget] = useState<RepositorySummary | null>(null);
  const [cloneDir, setCloneDir] = useState('');
  const [cloneProgress, setCloneProgress] = useState<CloneProgress | null>(null);
  const [cloning, setCloning] = useState(false);

  useEffect(() => {
    void refreshRecent();
  }, [refreshRecent]);

  // Subscribe to clone progress emitted by the backend.
  useEffect(() => {
    const unlisten = listen<CloneProgress>('clone-progress', (event) => {
      setCloneProgress(event.payload);
    }).catch(() => null);
    return () => {
      void unlisten.then((fn) => fn?.());
    };
  }, []);

  const loadRepos = useCallback(
    async (nextPage: number, search: string, append: boolean) => {
      if (!account) return;
      const seq = ++requestSeq.current;
      setLoading(true);
      setError(null);
      setFromCache(false);
      try {
        const result = await api.repositoryList(
          provider,
          nextPage,
          30,
          search || undefined,
        );
        // A slow response must not overwrite a newer search.
        if (seq !== requestSeq.current) return;
        setRepos((prev) => (append ? [...prev, ...result.items] : result.items));
        setHasMore(result.hasMore);
        setPage(nextPage);

        if (!search && nextPage === 1) {
          try {
            window.localStorage.setItem(
              repoCacheKey(provider, account.login),
              JSON.stringify(result.items),
            );
          } catch {
            // Cache is best-effort only.
          }
        }
      } catch (loadError) {
        if (seq !== requestSeq.current) return;
        const message = (loadError as Error).message;
        if (!search && nextPage === 1) {
          try {
            const raw = window.localStorage.getItem(repoCacheKey(provider, account.login));
            const cached = raw ? (JSON.parse(raw) as RepositorySummary[]) : [];
            if (cached.length > 0) {
              setRepos(cached);
              setHasMore(false);
              setFromCache(true);
              setError(message);
              return;
            }
          } catch {
            // Fall through to the plain error.
          }
        }
        setError(message);
      } finally {
        if (seq === requestSeq.current) setLoading(false);
      }
    },
    [account, provider],
  );

  useEffect(() => {
    if (!auth.authenticated || !account) return;
    void loadRepos(1, '', false);
  }, [auth.authenticated, account, loadRepos]);

  // Disconnecting must not leave a stale remote list (and its clone buttons)
  // visible without credentials. Bumping the sequence also discards a list
  // request that was already in flight.
  useEffect(() => {
    if (account) return;
    requestSeq.current += 1;
    setRepos([]);
    setHasMore(false);
    setPage(1);
    setLoading(false);
    setError(null);
  }, [account]);

  // Debounced search.
  useEffect(() => {
    if (!auth.authenticated || !account) return;
    const timer = window.setTimeout(() => {
      void loadRepos(1, query, false);
    }, 350);
    return () => window.clearTimeout(timer);
  }, [query, auth.authenticated, account, loadRepos]);

  const switchProvider = async (next: ProviderId) => {
    if (next === provider) return;
    setProvider(next);
    setRepos([]);
    setError(null);
    setQuery('');
    setPage(1);
    await setActiveProvider(next);
  };

  const handleOpenLocal = async () => {
    try {
      const picked = await api.dialogPickFolder('选择本地 Git 仓库');
      if (!picked) return;
      await openWorkspace(picked);
    } catch (openError) {
      pushToast({ kind: 'error', message: (openError as Error).message });
    }
  };

  const handleCreate = async () => {
    if (!account) {
      onConnect();
      return;
    }
    if (!newName.trim()) {
      pushToast({ kind: 'error', message: '请填写仓库名称' });
      return;
    }
    setCreating(true);
    try {
      const repo = await api.repositoryCreate(provider, {
        name: newName.trim(),
        description: newDesc.trim() || null,
        private: isPrivate,
        autoInit,
      });

      // Ask where to store it locally. If the user cancels, the remote repo
      // still exists — we surface that instead of creating a duplicate.
      const dir = await api.dialogPickFolder('选择本地存储位置');
      if (!dir) {
        pushToast({
          kind: 'info',
          message: `远程仓库 ${repo.fullName} 已创建，可稍后从列表克隆`,
        });
        setMode('list');
        await loadRepos(1, '', false);
        return;
      }

      setCloneTarget(repo);
      setCloneDir(dir);
      setMode('clone');
      await startClone(repo, dir);
    } catch (createError) {
      pushToast({ kind: 'error', message: (createError as Error).message });
    } finally {
      setCreating(false);
    }
  };

  const startClone = async (repo: RepositorySummary, dir: string) => {
    setCloning(true);
    setCloneProgress(null);
    try {
      // The backend opens the repository as part of cloning, so adopt the
      // returned info instead of leaving the store without a workspace.
      const info = await api.workspaceClone({
        url: repo.cloneUrl,
        targetDir: dir,
        name: repo.name,
      });
      setWorkspace(info);
      pushToast({ kind: 'success', message: `已克隆 ${repo.fullName}` });
    } catch (cloneError) {
      pushToast({ kind: 'error', message: (cloneError as Error).message });
    } finally {
      setCloning(false);
      setCloneProgress(null);
    }
  };

  const handleCloneClick = async (repo: RepositorySummary) => {
    const dir = await api.dialogPickFolder('选择克隆位置');
    if (!dir) return;
    setCloneTarget(repo);
    setCloneDir(dir);
    setMode('clone');
    await startClone(repo, dir);
  };

  const progressPercent = useMemo(() => {
    if (!cloneProgress || cloneProgress.totalObjects === 0) return 0;
    return Math.min(100, Math.round((cloneProgress.receivedObjects / cloneProgress.totalObjects) * 100));
  }, [cloneProgress]);

  return (
    <div className="flex h-full" style={{ background: 'var(--gp-bg)' }}>
      {/* Sidebar */}
      <div
        className="flex w-56 shrink-0 flex-col border-r px-3 py-4"
        style={{ borderColor: 'var(--gp-border)', background: 'var(--gp-bg-muted)' }}
      >
        <div className="mb-1 px-1">
          <div className="gp-brand-mark text-[15px] font-semibold" style={{ color: 'var(--gp-text)' }}>
            选择文稿集
          </div>
          <div className="mt-0.5 text-[11px] leading-relaxed" style={{ color: 'var(--gp-text-muted)' }}>
            每个 Git 仓库就是一本可发布的文档集
          </div>
        </div>
        <div className="mb-4 mt-3 px-1 text-[11px] font-medium" style={{ color: 'var(--gp-text-muted)' }}>
          来源
        </div>

        {availableProviders.length > 0 && (
          <div className="mb-3 space-y-1">
            {availableProviders.map((item) => {
              const itemAccount = auth.accounts.find((a) => a.provider === item);
              const active = provider === item;
              return (
                <button
                  key={item}
                  className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs"
                  style={{
                    background: active ? 'var(--gp-accent-soft)' : 'transparent',
                    color: active ? 'var(--gp-accent)' : 'var(--gp-text)',
                  }}
                  onClick={() => void switchProvider(item)}
                  title={itemAccount?.login}
                >
                  <span
                    className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[9px] font-bold text-white"
                    style={{ background: item === 'github' ? '#181717' : '#c71d23' }}
                  >
                    G
                  </span>
                  <span className="truncate">{PROVIDER_LABEL[item]}</span>
                  <span className="ml-auto truncate text-[10px]" style={{ color: 'var(--gp-text-muted)' }}>
                    {itemAccount?.login}
                  </span>
                </button>
              );
            })}
          </div>
        )}

        {!account && (
          <div
            className="mb-3 rounded border px-2 py-2 text-[11px] leading-relaxed"
            style={{ borderColor: 'var(--gp-border)', color: 'var(--gp-text-muted)' }}
          >
            未连接也可以打开本地文稿集；连接后可浏览远端。
          </div>
        )}

        <button
          className="mb-1 flex items-center gap-2 rounded px-2 py-1.5 text-left text-[13px]"
          style={{
            background: mode === 'list' ? 'var(--gp-accent-soft)' : 'transparent',
            color: mode === 'list' ? 'var(--gp-accent)' : 'var(--gp-text)',
          }}
          onClick={() => setMode('list')}
        >
          <Globe size={14} />
          远端文稿集
        </button>
        <button
          className="mb-1 flex items-center gap-2 rounded px-2 py-1.5 text-left text-[13px]"
          style={{
            background: mode === 'create' ? 'var(--gp-accent-soft)' : 'transparent',
            color: mode === 'create' ? 'var(--gp-accent)' : 'var(--gp-text)',
          }}
          onClick={() => setMode('create')}
        >
          <Plus size={14} />
          新建文稿集
        </button>
        <button
          className="mb-4 flex items-center gap-2 rounded px-2 py-1.5 text-left text-[13px]"
          style={{ color: 'var(--gp-text)' }}
          onClick={() => void handleOpenLocal()}
        >
          <FolderOpen size={14} />
          打开本地文稿集
        </button>
      </div>

      {/* Main */}
      <div className="flex min-w-0 flex-1 flex-col">
        {mode === 'list' && (
          <>
            <div className="flex items-center gap-2 border-b px-4 py-3" style={{ borderColor: 'var(--gp-border)' }}>
              <div className="relative flex-1">
                <Search
                  size={14}
                  className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2"
                  style={{ color: 'var(--gp-text-muted)' }}
                />
                <input
                  className="w-full rounded-md border py-1.5 pl-8 pr-3 text-sm outline-none"
                  style={{
                    background: 'var(--gp-bg-muted)',
                    borderColor: 'var(--gp-border)',
                    color: 'var(--gp-text)',
                  }}
                  placeholder="搜索远端文稿集"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                />
              </div>
              <button
                className="rounded p-1.5"
                style={{ color: 'var(--gp-text-muted)' }}
                onClick={() => void loadRepos(1, query, false)}
                title="刷新"
              >
                <RefreshCw size={15} className={loading ? 'animate-spin' : ''} />
              </button>
            </div>

            <div className="flex-1 overflow-auto px-4 py-3">
              {recentWorkspaces.length > 0 && (
                <div className="mb-5">
                  <div
                    className="mb-2 text-[11px] font-semibold uppercase tracking-wide"
                    style={{ color: 'var(--gp-text-muted)' }}
                  >
                    继续写
                  </div>
                  <div className="grid gap-2 sm:grid-cols-2">
                    {recentWorkspaces.slice(0, 6).map((item) => (
                      <div
                        key={item.root}
                        className="group flex items-center gap-2 rounded-xl border px-3 py-3"
                        style={{
                          borderColor: 'var(--gp-border)',
                          background: 'var(--gp-paper)',
                          boxShadow: 'var(--gp-shadow)',
                        }}
                      >
                        <button
                          className="min-w-0 flex-1 text-left"
                          title={item.root}
                          onClick={async () => {
                            try {
                              await openWorkspace(item.root);
                            } catch (openError) {
                              pushToast({ kind: 'error', message: (openError as Error).message });
                            }
                          }}
                        >
                          <div className="flex items-center gap-1.5">
                            <Clock size={12} style={{ color: 'var(--gp-accent)' }} />
                            <span
                              className="truncate text-sm font-semibold"
                              style={{ color: 'var(--gp-text)' }}
                            >
                              {item.name}
                            </span>
                          </div>
                          <div className="mt-0.5 truncate text-[11px]" style={{ color: 'var(--gp-text-muted)' }}>
                            {item.root}
                          </div>
                        </button>
                        <button
                          className="shrink-0 rounded-md px-2 py-1 text-[11px] font-medium text-white"
                          style={{ background: 'var(--gp-accent)' }}
                          onClick={async () => {
                            try {
                              await openWorkspace(item.root);
                            } catch (openError) {
                              pushToast({ kind: 'error', message: (openError as Error).message });
                            }
                          }}
                        >
                          继续写
                        </button>
                        <button
                          className="shrink-0 rounded p-0.5 opacity-0 group-hover:opacity-100"
                          title="从最近打开中移除"
                          onClick={async (event) => {
                            event.stopPropagation();
                            try {
                              await api.recentWorkspacesRemove(item.root);
                              await refreshRecent();
                            } catch (removeError) {
                              pushToast({ kind: 'error', message: (removeError as Error).message });
                            }
                          }}
                        >
                          <X size={12} style={{ color: 'var(--gp-text-muted)' }} />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div
                className="mb-2 text-[11px] font-semibold uppercase tracking-wide"
                style={{ color: 'var(--gp-text-muted)' }}
              >
                从远端添加
              </div>

              {error && (
                <div
                  className="mb-3 rounded-md border px-3 py-2 text-xs"
                  style={{
                    borderColor: fromCache
                      ? 'color-mix(in srgb, var(--gp-warning) 40%, transparent)'
                      : 'color-mix(in srgb, var(--gp-danger) 40%, transparent)',
                    color: fromCache ? 'var(--gp-warning)' : 'var(--gp-danger)',
                  }}
                >
                  {fromCache
                    ? `网络不可用，正在显示上次缓存的仓库列表。（${error}）`
                    : error}
                  <button
                    className="ml-2 underline"
                    onClick={() => void loadRepos(1, query, false)}
                  >
                    重试
                  </button>
                  {!fromCache && (
                    <button className="ml-2 underline" onClick={onConnect}>
                      连接账号
                    </button>
                  )}
                </div>
              )}

              {!account && (
                <div className="py-12 text-center text-sm" style={{ color: 'var(--gp-text-muted)' }}>
                  <div>连接 {PROVIDER_LABEL[provider]} 后可浏览远端仓库</div>
                  <button
                    className="mt-3 rounded px-3 py-1.5 text-xs text-white"
                    style={{ background: 'var(--gp-accent)' }}
                    onClick={onConnect}
                  >
                    连接账号
                  </button>
                </div>
              )}

              {account && loading && repos.length === 0 && (
                <div
                  className="flex items-center justify-center gap-2 py-12 text-sm"
                  style={{ color: 'var(--gp-text-muted)' }}
                >
                  <Loader2 size={15} className="animate-spin" />
                  正在加载 {PROVIDER_LABEL[provider]} 仓库…
                </div>
              )}

              {account && repos.length === 0 && !loading && !error && (
                <div className="py-12 text-center text-sm" style={{ color: 'var(--gp-text-muted)' }}>
                  没有找到仓库
                  <div className="mt-1 text-[11px] opacity-80">
                    私有仓库需要在连接时授权访问
                  </div>
                </div>
              )}

              <div className="grid gap-2 sm:grid-cols-1">
                {repos.map((repo) => (
                  <div
                    key={repo.id}
                    className="group flex items-center gap-3 rounded-xl border px-3 py-3 transition-colors"
                    style={{
                      borderColor: 'var(--gp-border)',
                      background: 'var(--gp-paper)',
                    }}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        {repo.private ? (
                          <Lock size={12} style={{ color: 'var(--gp-text-muted)' }} />
                        ) : (
                          <Globe size={12} style={{ color: 'var(--gp-text-muted)' }} />
                        )}
                        <span className="truncate text-sm font-medium" style={{ color: 'var(--gp-text)' }}>
                          {repo.fullName}
                        </span>
                        <span
                          className="rounded px-1 py-0.5 text-[10px]"
                          style={{ background: 'var(--gp-bg-sunken)', color: 'var(--gp-text-muted)' }}
                        >
                          {repo.defaultBranch}
                        </span>
                      </div>
                      {repo.description && (
                        <div className="mt-0.5 truncate text-xs" style={{ color: 'var(--gp-text-muted)' }}>
                          {repo.description}
                        </div>
                      )}
                    </div>
                    <button
                      className="flex shrink-0 items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium text-white disabled:opacity-50"
                      style={{ background: 'var(--gp-accent)' }}
                      disabled={cloning || creating}
                      onClick={() => void handleCloneClick(repo)}
                      title="克隆到本地并开始写"
                    >
                      <Download size={12} />
                      添加并打开
                    </button>
                  </div>
                ))}
              </div>

              {hasMore && (
                <button
                  className="mt-3 w-full rounded border py-1.5 text-xs"
                  style={{ borderColor: 'var(--gp-border)', color: 'var(--gp-text-muted)' }}
                  disabled={loading}
                  onClick={() => void loadRepos(page + 1, query, true)}
                >
                  {loading ? '加载中…' : '加载更多'}
                </button>
              )}
            </div>
          </>
        )}

        {mode === 'create' && (
          <div className="flex-1 overflow-auto px-6 py-5">
            <h2 className="mb-4 text-base font-semibold" style={{ color: 'var(--gp-text)' }}>
              新建 {PROVIDER_LABEL[provider]} 文稿集
            </h2>

            <div className="max-w-lg space-y-4">
              <div>
                <label className="mb-1 block text-xs font-medium" style={{ color: 'var(--gp-text)' }}>
                  文稿集名称
                </label>
                <input
                  className="w-full rounded-md border px-3 py-1.5 text-sm outline-none"
                  style={{
                    background: 'var(--gp-bg-muted)',
                    borderColor: 'var(--gp-border)',
                    color: 'var(--gp-text)',
                  }}
                  placeholder="my-docs"
                  value={newName}
                  onChange={(event) => setNewName(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && !creating) void handleCreate();
                  }}
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium" style={{ color: 'var(--gp-text)' }}>
                  描述（可选）
                </label>
                <input
                  className="w-full rounded-md border px-3 py-1.5 text-sm outline-none"
                  style={{
                    background: 'var(--gp-bg-muted)',
                    borderColor: 'var(--gp-border)',
                    color: 'var(--gp-text)',
                  }}
                  placeholder="我的技术文档"
                  value={newDesc}
                  onChange={(event) => setNewDesc(event.target.value)}
                />
              </div>

              <div className="space-y-2">
                <label className="flex cursor-pointer items-center gap-2 text-sm" style={{ color: 'var(--gp-text)' }}>
                  <input
                    type="radio"
                    checked={!isPrivate}
                    onChange={() => setIsPrivate(false)}
                    style={{ accentColor: 'var(--gp-accent)' }}
                  />
                  Public — 任何人可见
                </label>
                <label className="flex cursor-pointer items-center gap-2 text-sm" style={{ color: 'var(--gp-text)' }}>
                  <input
                    type="radio"
                    checked={isPrivate}
                    onChange={() => setIsPrivate(true)}
                    style={{ accentColor: 'var(--gp-accent)' }}
                  />
                  Private — 仅自己可见
                </label>
              </div>

              <label className="flex cursor-pointer items-center gap-2 text-sm" style={{ color: 'var(--gp-text)' }}>
                <input
                  type="checkbox"
                  checked={autoInit}
                  onChange={(event) => setAutoInit(event.target.checked)}
                  style={{ accentColor: 'var(--gp-accent)' }}
                />
                使用 README 初始化
              </label>

              <button
                className="flex items-center gap-2 rounded-md px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
                style={{ background: 'var(--gp-accent)' }}
                disabled={creating}
                onClick={() => void handleCreate()}
              >
                {creating && <Loader2 size={14} className="animate-spin" />}
                创建文稿集
              </button>
            </div>
          </div>
        )}

        {mode === 'clone' && cloneTarget && (
          <div className="flex flex-1 flex-col items-center justify-center px-6">
            <div className="w-full max-w-md">
              <div className="mb-4 flex items-center justify-between">
                <h2 className="text-base font-semibold" style={{ color: 'var(--gp-text)' }}>
                  正在克隆 {cloneTarget.fullName}
                </h2>
                {cloning && (
                  <button
                    className="rounded p-1"
                    style={{ color: 'var(--gp-text-muted)' }}
                    onClick={() => void api.workspaceCancelClone()}
                    title="取消克隆"
                  >
                    <X size={15} />
                  </button>
                )}
              </div>

              <div className="mb-2 text-xs" style={{ color: 'var(--gp-text-muted)' }}>
                {cloneDir}
              </div>

              <div
                className="h-1.5 w-full overflow-hidden rounded-full"
                style={{ background: 'var(--gp-bg-sunken)' }}
              >
                <div
                  className="h-full rounded-full transition-all"
                  style={{ width: `${progressPercent}%`, background: 'var(--gp-accent)' }}
                />
              </div>

              <div className="mt-2 flex justify-between text-[11px]" style={{ color: 'var(--gp-text-muted)' }}>
                <span>
                  {cloneProgress
                    ? `${cloneProgress.receivedObjects} / ${cloneProgress.totalObjects} 对象`
                    : '准备中…'}
                </span>
                <span>{progressPercent}%</span>
              </div>

              {!cloning && (
                <button
                  className="mt-4 rounded border px-3 py-1.5 text-xs"
                  style={{ borderColor: 'var(--gp-border)', color: 'var(--gp-text)' }}
                  onClick={() => setMode('list')}
                >
                  返回仓库列表
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
