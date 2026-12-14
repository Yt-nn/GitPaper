import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  GitBranch,
  GitCommitHorizontal,
  History,
  RefreshCw,
  AlertTriangle,
  Loader2,
  FilePlus2,
  FileMinus2,
  FilePen,
  FileQuestion,
  FolderSearch,
  RotateCw,
  CloudUpload,
  Sparkles,
  Undo2,
  XCircle,
} from 'lucide-react';
import type { CommitEntry, CommitFileChange, GitFileStatus, GitFileStatusKind } from '../../types';
import * as api from '../../services/api';
import { useAppStore } from '../../stores/app-store';
import { useAiStore } from '../../stores/ai-store';
import { useDocumentStore } from '../../stores/document-store';
import { useGitStore } from '../../stores/git-store';

interface SourceControlPanelProps {
  onOpenFile: (path: string) => void;
  /** When true, the primary CTA is a single「同步」action (commit + push). */
  publishMode?: boolean;
  initialMessage?: string | null;
  onInitialMessageConsumed?: () => void;
  reviewSummary?: { errors: number; warnings: number } | null;
}

const STATUS_META: Record<
  GitFileStatusKind,
  { label: string; color: string; icon: typeof FilePen }
> = {
  added: { label: 'A', color: 'var(--gp-success)', icon: FilePlus2 },
  modified: { label: 'M', color: 'var(--gp-warning)', icon: FilePen },
  deleted: { label: 'D', color: 'var(--gp-danger)', icon: FileMinus2 },
  renamed: { label: 'R', color: 'var(--gp-accent)', icon: FilePen },
  untracked: { label: 'U', color: 'var(--gp-text-muted)', icon: FileQuestion },
  conflicted: { label: '!', color: 'var(--gp-danger)', icon: AlertTriangle },
};

/**
 * Repositories whose remote state was fetched once in this session.
 *
 * `git_status` compares against the local remote-tracking refs; without a
 * fetch, `behind` stays at zero forever and the pull action never appears.
 */
const fetchedWorkspaces = new Set<string>();

function formatTime(timestamp: number): string {
  const date = new Date(timestamp * 1000);
  const diffMs = Date.now() - date.getTime();
  const minutes = Math.floor(diffMs / 60000);
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days} 天前`;
  return date.toLocaleDateString('zh-CN');
}

/**
 * Source control panel: branch, changes, commit message and history.
 * In `publishMode` the primary action is a single「发布」button.
 */
export function SourceControlPanel({
  onOpenFile,
  publishMode = false,
  initialMessage = null,
  onInitialMessageConsumed,
  reviewSummary = null,
}: SourceControlPanelProps) {
  const workspace = useAppStore((s) => s.workspace);
  const pushToast = useAppStore((s) => s.pushToast);
  const status = useGitStore((s) => s.status);
  const busy = useGitStore((s) => s.busy);
  const busyLabel = useGitStore((s) => s.busyLabel);
  const refresh = useGitStore((s) => s.refresh);
  const setBusy = useGitStore((s) => s.setBusy);
  const publish = useGitStore((s) => s.publish);

  const saveAll = useDocumentStore((s) => s.saveAll);
  const hasUnsavedChanges = useDocumentStore((s) => s.hasUnsavedChanges);
  const openDiff = useDocumentStore((s) => s.openDiff);

  const [message, setMessage] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [changesOpen, setChangesOpen] = useState(true);
  const [historyOpen, setHistoryOpen] = useState(!publishMode);
  const [commits, setCommits] = useState<CommitEntry[]>([]);
  const [unpushedCount, setUnpushedCount] = useState(0);
  const [branches, setBranches] = useState<string[]>([]);
  const [branchMenuOpen, setBranchMenuOpen] = useState(false);
  const [creatingBranch, setCreatingBranch] = useState(false);
  const [newBranchName, setNewBranchName] = useState('');
  const [lastPushFailed, setLastPushFailed] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [messageHeight, setMessageHeight] = useState(72);
  const messageResizeRef = useRef<{ startY: number; startHeight: number } | null>(null);
  /** Commit whose file list is expanded, plus its lazily loaded files. */
  const [expandedCommit, setExpandedCommit] = useState<string | null>(null);
  const [commitFiles, setCommitFiles] = useState<Record<string, CommitFileChange[]>>({});
  const [commitFilesLoading, setCommitFilesLoading] = useState<string | null>(null);

  const aiConfig = useAiStore((s) => s.config);
  const loadAiConfig = useAiStore((s) => s.loadConfig);

  useEffect(() => {
    void loadAiConfig();
  }, [loadAiConfig]);

  useEffect(() => {
    if (!initialMessage) return;
    setMessage(initialMessage);
    onInitialMessageConsumed?.();
  }, [initialMessage, onInitialMessageConsumed]);

  const deselectedRef = useRef<Set<string>>(new Set());

  // Drag handle above the commit message box: dragging up grows the box.
  useEffect(() => {
    const onMove = (event: MouseEvent) => {
      const drag = messageResizeRef.current;
      if (!drag) return;
      const next = drag.startHeight + (drag.startY - event.clientY);
      // Keep the box from swallowing the whole panel on small windows.
      const max = Math.min(320, Math.max(120, Math.round(window.innerHeight * 0.35)));
      setMessageHeight(Math.min(max, Math.max(48, next)));
    };
    const onUp = () => {
      if (!messageResizeRef.current) return;
      messageResizeRef.current = null;
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, []);

  const files = status?.files ?? [];

  // Expanding a commit loads its file list once; collapsing keeps the cache so
  // re-expanding is instant.
  const toggleCommit = useCallback(
    async (commit: CommitEntry) => {
      if (expandedCommit === commit.id) {
        setExpandedCommit(null);
        return;
      }
      setExpandedCommit(commit.id);
      if (commitFiles[commit.id]) return;
      setCommitFilesLoading(commit.id);
      try {
        const list = await api.gitCommitFiles(commit.id);
        setCommitFiles((prev) => ({ ...prev, [commit.id]: list }));
      } catch (error) {
        pushToast({ kind: 'error', message: `读取提交文件失败：${(error as Error).message}` });
        setExpandedCommit(null);
      } finally {
        setCommitFilesLoading(null);
      }
    },
    [expandedCommit, commitFiles, pushToast],
  );

  const loadHistory = useCallback(async () => {
    if (!workspace) return;
    try {
      const history = await api.gitHistory(20);
      setCommits(history.entries);
      setUnpushedCount(history.unpushedCount);
    } catch {
      // History is informational; ignore failures.
    }
  }, [workspace]);

  useEffect(() => {
    if (!workspace) return;
    void refresh();
    void loadHistory();
    // Fetch once per repository per session so `behind` is accurate before the
    // user tries to publish. Failures stay silent: offline editing still works
    // and the explicit「获取」button surfaces authentication problems.
    if (!fetchedWorkspaces.has(workspace.root)) {
      fetchedWorkspaces.add(workspace.root);
      void api
        .gitFetch()
        .then(() => refresh())
        .catch(() => undefined);
    }
  }, [workspace, refresh, loadHistory]);

  useEffect(() => {
    if (!workspace) return;
    void api
      .gitGetBranches()
      .then((list) => setBranches(list.filter((b) => !b.isRemote).map((b) => b.name)))
      .catch(() => setBranches([]));
  }, [workspace, status?.branch]);

  // Keep selection in sync; files the user deselected stay deselected.
  useEffect(() => {
    if (!status) return;
    const paths = new Set(status.files.map((f) => f.path));
    for (const path of [...deselectedRef.current]) {
      if (!paths.has(path)) deselectedRef.current.delete(path);
    }
    setSelected((prev) => {
      const next = new Set<string>();
      for (const path of paths) {
        if (prev.has(path)) next.add(path);
        else if (!deselectedRef.current.has(path)) next.add(path);
      }
      return next;
    });
  }, [status]);

  const allSelected = files.length > 0 && files.every((f) => selected.has(f.path));

  const toggleFile = (path: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(path)) {
        next.delete(path);
        deselectedRef.current.add(path);
      } else {
        next.add(path);
        deselectedRef.current.delete(path);
      }
      return next;
    });
  };

  const toggleAll = () => {
    if (allSelected) {
      for (const file of files) deselectedRef.current.add(file.path);
      setSelected(new Set());
    } else {
      deselectedRef.current.clear();
      setSelected(new Set(files.map((f) => f.path)));
    }
  };

  const ensureSaved = useCallback(async () => {
    if (hasUnsavedChanges()) await saveAll();
  }, [hasUnsavedChanges, saveAll]);

  // Generates a commit message from the selected files' diff. The diff is read
  // on the backend, so only the paths cross the IPC boundary.
  const generateMessage = useCallback(async () => {
    if (selected.size === 0) {
      pushToast({ kind: 'error', message: '请至少选择一个文件' });
      return;
    }
    setGenerating(true);
    try {
      // Unsaved edits are not in the diff yet; flush them first so the message
      // describes what is actually about to be committed.
      await ensureSaved();
      const text = await api.aiCommitMessage({ paths: [...selected] });
      if (text.trim()) {
        setMessage(text.trim());
      } else {
        pushToast({ kind: 'error', message: 'AI 未返回提交说明' });
      }
    } catch (error) {
      pushToast({ kind: 'error', message: `生成提交说明失败：${(error as Error).message}` });
    } finally {
      setGenerating(false);
    }
  }, [selected, ensureSaved, pushToast]);

  const doCommit = useCallback(async (): Promise<boolean> => {
    if (!message.trim()) {
      pushToast({ kind: 'error', message: '请填写提交说明' });
      return false;
    }
    if (selected.size === 0) {
      pushToast({ kind: 'error', message: '请至少选择一个文件' });
      return false;
    }
    await ensureSaved();
    await api.gitCommit({
      message: message.trim(),
      paths: [...selected],
      stageAll: false,
    });
    setMessage('');
    setSelected(new Set());
    deselectedRef.current.clear();
    await refresh();
    await loadHistory();
    return true;
  }, [message, selected, ensureSaved, refresh, loadHistory, pushToast]);

  const handleCommit = async () => {
    setBusy(true, '正在提交…');
    try {
      const ok = await doCommit();
      if (ok) pushToast({ kind: 'success', message: '已创建本地提交' });
    } catch (error) {
      pushToast({ kind: 'error', message: `提交失败：${(error as Error).message}` });
    } finally {
      setBusy(false);
    }
  };

  const handleCommitAndPush = async () => {
    if (publishMode) {
      if (!message.trim() && selected.size > 0) {
        pushToast({ kind: 'error', message: '请填写提交说明' });
        return;
      }
      if (selected.size === 0 && (status?.ahead ?? 0) === 0) {
        pushToast({ kind: 'error', message: '请至少选择一个文件' });
        return;
      }
      try {
        await ensureSaved();
        const result = await publish({
          message: message.trim() || 'publish',
          paths: [...selected],
          stageAll: false,
        });
        setMessage('');
        setSelected(new Set());
        deselectedRef.current.clear();
        setLastPushFailed(false);
        pushToast({ kind: 'success', message: result.message });
        await loadHistory();
      } catch (error) {
        const code = error instanceof api.CommandError ? error.code : '';
        if (code === 'BEHIND' || code === 'DIVERGED') {
          pushToast({
            kind: 'error',
            message: `${(error as Error).message}（先点下方「先拉取再同步」）`,
          });
        } else if (code === 'COMMIT_BLOCKED') {
          pushToast({ kind: 'error', message: (error as Error).message });
        } else if (code === 'PUSH_REJECTED') {
          // Fetch before refreshing so `behind` becomes accurate and the pull
          // action appears; otherwise the user is told to pull with no way to.
          setLastPushFailed(true);
          await api.gitFetch().catch(() => undefined);
          await refresh();
          pushToast({
            kind: 'error',
            message: `${(error as Error).message}（已获取远端最新状态，请先拉取再同步）`,
          });
        } else if (code === 'AUTH_REQUIRED') {
          window.dispatchEvent(
            new CustomEvent('gp-connect-required', {
              detail: { reason: (error as Error).message },
            }),
          );
        } else {
          setLastPushFailed(true);
          pushToast({ kind: 'error', message: `同步失败：${(error as Error).message}` });
        }
        await refresh();
        await loadHistory();
      }
      return;
    }

    setBusy(true, '正在提交并推送…');
    try {
      const ok = await doCommit();
      if (!ok) {
        setBusy(false);
        return;
      }
    } catch (error) {
      setBusy(false);
      pushToast({ kind: 'error', message: `提交失败：${(error as Error).message}` });
      return;
    }

    try {
      const result = await api.gitPush();
      setLastPushFailed(false);
      pushToast({ kind: 'success', message: result.message });
    } catch (error) {
      // The commit is already created locally; never discard it.
      setLastPushFailed(true);
      const code = error instanceof api.CommandError ? error.code : '';
      if (code === 'AUTH_REQUIRED') {
        window.dispatchEvent(
          new CustomEvent('gp-connect-required', {
            detail: { reason: (error as Error).message },
          }),
        );
      } else {
        pushToast({
          kind: 'error',
          message: `推送失败（本地提交已保留，可点击「重试推送」）：${(error as Error).message}`,
        });
      }
    } finally {
      setBusy(false);
      await refresh();
      await loadHistory();
    }
  };

  const handlePush = async () => {
    setBusy(true, '正在推送…');
    try {
      // Saving inside the try means a failed save is reported as a save error
      // rather than surfacing as a bogus push failure.
      await ensureSaved().catch((error: Error) => {
        throw new Error(`保存文档失败：${error.message}`);
      });
      const result = await api.gitPush();
      setLastPushFailed(false);
      pushToast({ kind: 'success', message: result.message });
    } catch (error) {
      setLastPushFailed(true);
      const code = error instanceof api.CommandError ? error.code : '';
      if (code === 'AUTH_REQUIRED') {
        window.dispatchEvent(
          new CustomEvent('gp-connect-required', {
            detail: { reason: (error as Error).message },
          }),
        );
      } else if (code === 'PUSH_REJECTED') {
        await api.gitFetch().catch(() => undefined);
        pushToast({
          kind: 'error',
          message: `${(error as Error).message}（已获取远端最新状态，请先拉取）`,
        });
      } else {
        pushToast({ kind: 'error', message: (error as Error).message });
      }
    } finally {
      setBusy(false);
      await refresh();
      await loadHistory();
    }
  };

  const handlePull = async () => {
    if (hasUnsavedChanges()) {
      pushToast({ kind: 'error', message: '请先保存当前文档再拉取' });
      return;
    }
    setBusy(true, '正在拉取…');
    try {
      const result = await api.gitPull();
      if (result.conflicts.length > 0) {
        pushToast({
          kind: 'error',
          message: `合并冲突：${result.conflicts.length} 个文件。已打开段落合并界面`,
        });
        window.dispatchEvent(
          new CustomEvent('gp-open-conflicts', { detail: result.conflicts }),
        );
      } else {
        pushToast({ kind: 'success', message: result.message });
      }
      // Files on disk changed: make open editors show the new content.
      window.dispatchEvent(new CustomEvent('gp-reload-clean-tabs'));
      window.dispatchEvent(new CustomEvent('gp-refresh-tree'));
    } catch (error) {
      const code = error instanceof api.CommandError ? error.code : '';
      if (code === 'AUTH_REQUIRED') {
        window.dispatchEvent(
          new CustomEvent('gp-connect-required', {
            detail: { reason: (error as Error).message },
          }),
        );
      } else {
        pushToast({ kind: 'error', message: (error as Error).message });
      }
    } finally {
      setBusy(false);
      await refresh();
      await loadHistory();
    }
  };

  /** Fetches remote refs without merging, so `behind` and push warnings are real. */
  const handleFetch = async () => {
    setBusy(true, '正在获取远端状态…');
    try {
      await api.gitFetch();
      await refresh();
      await loadHistory();
      pushToast({ kind: 'success', message: '已获取远端最新状态' });
    } catch (error) {
      const code = error instanceof api.CommandError ? error.code : '';
      if (code === 'AUTH_REQUIRED') {
        window.dispatchEvent(
          new CustomEvent('gp-connect-required', {
            detail: { reason: (error as Error).message },
          }),
        );
      } else {
        pushToast({ kind: 'error', message: `获取远端状态失败：${(error as Error).message}` });
      }
    } finally {
      setBusy(false);
    }
  };

  const reloadAfterBranchChange = useCallback(async () => {
    await refresh();
    await loadHistory();
    // Checkout replaces the working tree, so open tabs must be re-read.
    window.dispatchEvent(new CustomEvent('gp-reload-clean-tabs'));
    window.dispatchEvent(new CustomEvent('gp-refresh-tree'));
    void api
      .gitGetBranches()
      .then((list) => setBranches(list.filter((b) => !b.isRemote).map((b) => b.name)))
      .catch(() => setBranches([]));
  }, [refresh, loadHistory]);

  const handleCheckout = async (name: string) => {
    setBranchMenuOpen(false);
    setCreatingBranch(false);
    if (hasUnsavedChanges()) {
      pushToast({ kind: 'error', message: '请先保存所有文档再切换分支' });
      return;
    }
    setBusy(true, '正在切换分支…');
    try {
      await api.gitCheckoutBranch(name);
      await reloadAfterBranchChange();
      pushToast({ kind: 'success', message: `已切换到 ${name}` });
    } catch (error) {
      pushToast({ kind: 'error', message: (error as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const handleCreateBranch = async () => {
    const name = newBranchName.trim();
    if (!name) {
      pushToast({ kind: 'error', message: '请输入分支名' });
      return;
    }
    if (hasUnsavedChanges()) {
      pushToast({ kind: 'error', message: '请先保存所有文档再创建并切换分支' });
      return;
    }
    setBusy(true, '正在创建分支…');
    try {
      await api.gitCreateBranch(name, true);
      setBranchMenuOpen(false);
      setCreatingBranch(false);
      setNewBranchName('');
      await reloadAfterBranchChange();
      pushToast({ kind: 'success', message: `已创建并切换到 ${name}` });
    } catch (error) {
      pushToast({ kind: 'error', message: (error as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const stateLabel = useMemo(() => {
    if (!status) return '未知';
    const map: Record<string, string> = {
      clean: '已同步',
      modified: '有本地改动',
      ahead: '待推送',
      behind: '落后远端',
      diverged: '已分叉',
      conflict: '有冲突',
      syncing: '同步中',
      error: '出错',
    };
    return map[status.state] ?? 'Error';
  }, [status]);

  if (!workspace) return null;

  // A branch without an upstream reports ahead = 0 even when it has commits
  // that were never pushed. Allowing the push in that case is what makes the
  // very first push of a repository possible.
  const hasCommits = commits.length > 0;
  const needsFirstPush = !!status && !status.upstream && hasCommits;
  const canPush = (status?.ahead ?? 0) > 0 || lastPushFailed || needsFirstPush;
  const pushTitle = lastPushFailed
    ? '上次推送失败，点击重试'
    : (status?.ahead ?? 0) > 0
      ? `推送 ${status?.ahead} 个本地提交`
      : needsFirstPush
        ? '首次推送：将当前分支发布到 origin'
        : '没有待推送的提交';

  return (
    <div className="flex h-full flex-col" style={{ background: 'var(--gp-bg-muted)' }}>
      {/* Header: branch + actions */}
      <div className="flex items-center gap-1 px-2 py-1.5">
        <div className="relative min-w-0 flex-1">
          <button
            className="flex w-full items-center gap-1 rounded px-1.5 py-1 text-xs"
            style={{ color: 'var(--gp-text)' }}
            onClick={() => setBranchMenuOpen(!branchMenuOpen)}
            title="切换分支"
          >
            <GitBranch size={13} style={{ color: 'var(--gp-text-muted)' }} />
            <span className="truncate">{status?.branch ?? 'detached'}</span>
            <ChevronDown size={11} style={{ color: 'var(--gp-text-muted)' }} />
          </button>
          {branchMenuOpen && (
            <>
              <div
                className="fixed inset-0 z-30"
                onClick={() => {
                  setBranchMenuOpen(false);
                  setCreatingBranch(false);
                }}
              />
              <div
                className="gp-fade-in absolute left-0 top-full z-40 mt-1 max-h-72 w-56 overflow-auto rounded-md border py-1 shadow-lg"
                style={{ background: 'var(--gp-bg)', borderColor: 'var(--gp-border)' }}
              >
                {branches.length === 0 && !creatingBranch && (
                  <div className="px-3 py-2 text-xs" style={{ color: 'var(--gp-text-muted)' }}>
                    没有本地分支
                  </div>
                )}
                {branches.map((name) => (
                  <button
                    key={name}
                    className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs"
                    style={{
                      color: name === status?.branch ? 'var(--gp-accent)' : 'var(--gp-text)',
                    }}
                    onClick={() => void handleCheckout(name)}
                  >
                    {name === status?.branch && <Check size={12} />}
                    <span className="truncate">{name}</span>
                  </button>
                ))}
                <div
                  className="my-1 border-t"
                  style={{ borderColor: 'var(--gp-border)' }}
                />
                {creatingBranch ? (
                  <form
                    className="flex flex-col gap-1 px-2 py-1.5"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void handleCreateBranch();
                    }}
                  >
                    <input
                      autoFocus
                      className="w-full rounded border px-1.5 py-1 text-xs outline-none"
                      style={{
                        background: 'var(--gp-bg-muted)',
                        borderColor: 'var(--gp-border)',
                        color: 'var(--gp-text)',
                      }}
                      placeholder="新分支名"
                      value={newBranchName}
                      onChange={(event) => setNewBranchName(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Escape') {
                          setCreatingBranch(false);
                          setNewBranchName('');
                        }
                      }}
                    />
                    <div className="flex gap-1">
                      <button
                        type="submit"
                        className="flex-1 rounded px-1.5 py-1 text-[11px]"
                        style={{
                          background: 'var(--gp-accent)',
                          color: 'var(--gp-accent-fg, #fff)',
                        }}
                        disabled={busy}
                      >
                        创建并切换
                      </button>
                      <button
                        type="button"
                        className="rounded px-1.5 py-1 text-[11px]"
                        style={{ color: 'var(--gp-text-muted)' }}
                        onClick={() => {
                          setCreatingBranch(false);
                          setNewBranchName('');
                        }}
                      >
                        取消
                      </button>
                    </div>
                  </form>
                ) : (
                  <button
                    type="button"
                    className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs"
                    style={{ color: 'var(--gp-text)' }}
                    onClick={() => {
                      setCreatingBranch(true);
                      setNewBranchName('');
                    }}
                  >
                    <GitBranch size={12} style={{ color: 'var(--gp-text-muted)' }} />
                    新建分支…
                  </button>
                )}
              </div>
            </>
          )}
        </div>

        <button
          className="rounded p-1"
          style={{ color: 'var(--gp-text-muted)' }}
          title="刷新"
          onClick={() => {
            void refresh();
            void loadHistory();
          }}
          disabled={busy}
        >
          <RefreshCw size={13} className={busy ? 'animate-spin' : ''} />
        </button>
        <button
          className="flex items-center gap-0.5 rounded px-1 py-1 text-[10px]"
          style={{ color: 'var(--gp-text-muted)' }}
          title="获取远端最新状态（不合并）"
          onClick={() => void handleFetch()}
          disabled={busy}
        >
          <ArrowDown size={12} />
          获取
        </button>
        <button
          className="rounded p-1"
          style={{ color: 'var(--gp-text-muted)' }}
          title="在资源管理器中打开仓库"
          onClick={() => {
            void api.revealInExplorer().catch((error: Error) =>
              pushToast({ kind: 'error', message: error.message }),
            );
          }}
        >
          <FolderSearch size={13} />
        </button>
      </div>

      {/* Sync status row */}
      <div
        className="flex items-center gap-2 border-y px-2 py-1 text-[11px]"
        style={{ borderColor: 'var(--gp-border)', color: 'var(--gp-text-muted)' }}
      >
        <span
          className="rounded px-1.5 py-0.5"
          style={{
            background:
              status?.state === 'clean'
                ? 'color-mix(in srgb, var(--gp-success) 15%, transparent)'
                : status?.state === 'conflict'
                  ? 'color-mix(in srgb, var(--gp-danger) 15%, transparent)'
                  : 'color-mix(in srgb, var(--gp-warning) 15%, transparent)',
            color:
              status?.state === 'clean'
                ? 'var(--gp-success)'
                : status?.state === 'conflict'
                  ? 'var(--gp-danger)'
                  : 'var(--gp-warning)',
          }}
        >
          {stateLabel}
        </span>
        {status && status.ahead > 0 && (
          <span className="flex items-center gap-0.5">
            <ArrowUp size={10} />
            {status.ahead}
          </span>
        )}
        {status && status.behind > 0 && (
          <span className="flex items-center gap-0.5">
            <ArrowDown size={10} />
            {status.behind}
          </span>
        )}
        {busyLabel && (
          <span className="ml-auto flex items-center gap-1">
            <Loader2 size={10} className="animate-spin" />
            {busyLabel}
          </span>
        )}
        {status?.hasConflicts && (
          <span className="ml-auto flex items-center gap-1">
            <button
              type="button"
              className="rounded px-1.5 py-0.5 text-[10px] font-medium"
              style={{
                background: 'color-mix(in srgb, var(--gp-danger) 14%, transparent)',
                color: 'var(--gp-danger)',
              }}
              onClick={() => {
                void api.gitConflictList().then((paths) => {
                  if (paths.length === 0) {
                    pushToast({ kind: 'info', message: '当前没有未解决的冲突' });
                    return;
                  }
                  window.dispatchEvent(
                    new CustomEvent('gp-open-conflicts', { detail: paths }),
                  );
                });
              }}
            >
              解决冲突
            </button>
            <button
              type="button"
              className="flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] font-medium disabled:opacity-40"
              style={{ color: 'var(--gp-danger)' }}
              disabled={busy}
              title="取消合并，恢复到合并前"
              onClick={() => {
                void (async () => {
                  const confirmed = await api.dialogConfirm(
                    '取消合并',
                    '将丢弃本次合并产生的所有改动，工作区恢复到合并前的提交。此操作不可撤销。',
                  );
                  if (!confirmed) return;
                  setBusy(true, '取消合并…');
                  try {
                    await api.gitAbortMerge();
                    pushToast({ kind: 'success', message: '已取消合并' });
                    await refresh();
                    window.dispatchEvent(new CustomEvent('gp-reload-clean-tabs'));
                    window.dispatchEvent(new CustomEvent('gp-protect-dirty-tabs'));
                    window.dispatchEvent(new CustomEvent('gp-refresh-tree'));
                  } catch (error) {
                    pushToast({ kind: 'error', message: (error as Error).message });
                  } finally {
                    setBusy(false);
                  }
                })();
              }}
            >
              <XCircle size={10} />
              取消合并
            </button>
          </span>
        )}
      </div>

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {/* Changes */}
        <div className="flex shrink-0 items-center gap-1 px-2 py-1">
          <button
            className="flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wide"
            style={{ color: 'var(--gp-text-muted)' }}
            onClick={() => setChangesOpen(!changesOpen)}
          >
            {changesOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            更改
          </button>
          <span className="text-[11px]" style={{ color: 'var(--gp-text-muted)' }}>
            {files.length}
          </span>
          {files.length > 0 && (
            <>
              <button
                type="button"
                className="ml-auto flex items-center gap-0.5 rounded px-1 py-0.5 text-[10px] disabled:opacity-40"
                style={{ color: 'var(--gp-danger)' }}
                disabled={busy || selected.size === 0}
                title="丢弃勾选文件的本地改动"
                onClick={() => {
                  void (async () => {
                    const paths = [...selected];
                    const confirmed = await api.dialogConfirm(
                      '丢弃更改',
                      `确定丢弃 ${paths.length} 个文件的本地改动吗？未跟踪文件会被删除，已跟踪文件将恢复为上次提交的内容。`,
                    );
                    if (!confirmed) return;
                    setBusy(true, '丢弃更改…');
                    try {
                      await api.gitDiscardPaths(paths);
                      for (const path of paths) {
                        deselectedRef.current.delete(path);
                        void useDocumentStore.getState().reloadDocument(path).catch(() => undefined);
                      }
                      pushToast({ kind: 'success', message: `已丢弃 ${paths.length} 个文件的改动` });
                      await refresh();
                      window.dispatchEvent(new CustomEvent('gp-refresh-tree'));
                    } catch (error) {
                      pushToast({ kind: 'error', message: (error as Error).message });
                    } finally {
                      setBusy(false);
                    }
                  })();
                }}
              >
                <Undo2 size={10} />
                丢弃勾选
              </button>
              <label
                className="flex cursor-pointer items-center gap-1 text-[10px]"
                style={{ color: 'var(--gp-text-muted)' }}
              >
                <input
                  type="checkbox"
                  checked={allSelected}
                  onChange={toggleAll}
                  className="h-3 w-3"
                  style={{ accentColor: 'var(--gp-accent)' }}
                />
                全选
              </label>
            </>
          )}
        </div>

        {changesOpen && (
          <div
            className="min-h-0 flex-1 overflow-auto pb-1"
            style={historyOpen ? { maxHeight: '40%' } : undefined}
          >
            {files.length === 0 ? (
              <div className="px-3 py-2 text-[11px]" style={{ color: 'var(--gp-text-muted)' }}>
                没有未提交的修改
              </div>
            ) : (
              files.map((file) => (
                <ChangeRow
                  key={file.path}
                  file={file}
                  checked={selected.has(file.path)}
                  onToggle={() => toggleFile(file.path)}
                  onOpen={() => onOpenFile(file.path)}
                  onShowDiff={() =>
                    openDiff({ filePath: file.path, commitId: null, commitLabel: null })
                  }
                  onDiscard={() => {
                    void (async () => {
                      const confirmed = await api.dialogConfirm(
                        '丢弃更改',
                        file.status === 'untracked'
                          ? `确定删除未跟踪文件「${file.path}」吗？`
                          : `确定将「${file.path}」恢复为上次提交的内容吗？`,
                      );
                      if (!confirmed) return;
                      setBusy(true, '丢弃更改…');
                      try {
                        await api.gitDiscardPaths([file.path]);
                        deselectedRef.current.delete(file.path);
                        void useDocumentStore
                          .getState()
                          .reloadDocument(file.path)
                          .catch(() => undefined);
                        pushToast({ kind: 'success', message: `已丢弃 ${file.path}` });
                        await refresh();
                        window.dispatchEvent(new CustomEvent('gp-refresh-tree'));
                      } catch (error) {
                        pushToast({ kind: 'error', message: (error as Error).message });
                      } finally {
                        setBusy(false);
                      }
                    })();
                  }}
                />
              ))
            )}
          </div>
        )}

        {/* Commit box */}
        <div className="shrink-0 border-t px-2 py-2" style={{ borderColor: 'var(--gp-border)' }}>
          <div className="mb-1 flex items-center justify-between">
            <span className="text-[11px]" style={{ color: 'var(--gp-text-muted)' }}>
              提交说明
            </span>
            {aiConfig?.enabled && (
              <button
                type="button"
                className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] disabled:opacity-40"
                style={{ color: 'var(--gp-accent)' }}
                title="根据选中的改动生成提交说明"
                disabled={generating || busy || files.length === 0}
                onClick={() => void generateMessage()}
              >
                {generating ? (
                  <Loader2 size={11} className="animate-spin" />
                ) : (
                  <Sparkles size={11} />
                )}
                {generating ? '生成中' : 'AI 生成'}
              </button>
            )}
          </div>

          {/* Drag handle: pull up to grow the message box. */}
          <div
            className="group -mx-2 mb-1 flex h-2 cursor-row-resize items-center justify-center"
            title="拖动调整提交说明框高度"
            onMouseDown={(event) => {
              event.preventDefault();
              messageResizeRef.current = { startY: event.clientY, startHeight: messageHeight };
              document.body.style.cursor = 'row-resize';
              document.body.style.userSelect = 'none';
            }}
          >
            <div
              className="h-0.5 w-8 rounded-full opacity-0 transition-opacity group-hover:opacity-100"
              style={{ background: 'var(--gp-text-muted)' }}
            />
          </div>

          <textarea
            className="mb-1.5 w-full resize-none rounded border px-2 py-1.5 text-xs outline-none"
            style={{
              background: 'var(--gp-bg)',
              borderColor: 'var(--gp-border)',
              color: 'var(--gp-text)',
              height: messageHeight,
              maxHeight: '45vh',
            }}
            placeholder="提交说明（Ctrl+Enter 提交并推送）"
            value={message}
            onChange={(event) => setMessage(event.target.value)}
            onKeyDown={(event) => {
              if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
                event.preventDefault();
                void handleCommitAndPush();
              }
            }}
          />

          {publishMode && reviewSummary && (reviewSummary.errors > 0 || reviewSummary.warnings > 0) && (
            <div
              className="mb-1.5 rounded border px-2 py-1.5 text-[11px]"
              style={{
                borderColor:
                  reviewSummary.errors > 0
                    ? 'color-mix(in srgb, var(--gp-danger) 40%, transparent)'
                    : 'color-mix(in srgb, var(--gp-warning) 40%, transparent)',
                color:
                  reviewSummary.errors > 0 ? 'var(--gp-danger)' : 'var(--gp-warning)',
              }}
            >
              审阅：
              {reviewSummary.errors > 0
                ? `${reviewSummary.errors} 项必须处理（后端将拒绝同步）`
                : `${reviewSummary.warnings} 项建议检查`}
            </div>
          )}

          {publishMode && ((status?.behind ?? 0) > 0 || status?.state === 'behind' || status?.state === 'diverged') && (
            <button
              className="mb-1.5 flex w-full items-center justify-center gap-1 rounded-md border px-2 py-2 text-xs font-medium disabled:opacity-50"
              style={{
                borderColor: 'var(--gp-warning)',
                color: 'var(--gp-warning)',
                background: 'color-mix(in srgb, var(--gp-warning) 10%, transparent)',
              }}
              disabled={busy}
              onClick={() => void handlePull()}
            >
              <ArrowDown size={13} />
              先拉取再同步
            </button>
          )}

          {publishMode &&
            !((status?.behind ?? 0) > 0 || status?.state === 'behind' || status?.state === 'diverged') && (
              <button
                className="mb-1.5 flex w-full items-center justify-center gap-1 rounded-md border px-2 py-1.5 text-[11px] disabled:opacity-50"
                style={{ borderColor: 'var(--gp-border)', color: 'var(--gp-text)' }}
                disabled={busy}
                onClick={() => void handlePull()}
                title="从远端拉取更新（需要先保存所有文档）"
              >
                <ArrowDown size={12} />
                拉取远程更新
              </button>
            )}

          <div className="flex items-center gap-1.5">
            {publishMode ? (
              <button
                className="flex flex-1 items-center justify-center gap-1 rounded-md px-2 py-2 text-xs font-medium text-white disabled:opacity-50"
                style={{ background: 'var(--gp-accent)' }}
                disabled={
                  busy ||
                  (files.length === 0 && !canPush) ||
                  (reviewSummary?.errors ?? 0) > 0
                }
                onClick={() => {
                  if (files.length > 0) void handleCommitAndPush();
                  else void handlePush();
                }}
                title="保存、提交并推送到远端"
              >
                <CloudUpload size={13} />
                {busyLabel?.includes('推送') ||
                busyLabel?.includes('提交') ||
                busyLabel?.includes('发布')
                  ? busyLabel
                  : '同步到远端'}
              </button>
            ) : (
              <>
                <button
                  className="flex flex-1 items-center justify-center gap-1 rounded px-2 py-1.5 text-xs text-white disabled:opacity-50"
                  style={{ background: 'var(--gp-accent)' }}
                  disabled={busy || files.length === 0}
                  onClick={() => void handleCommit()}
                >
                  <GitCommitHorizontal size={13} />
                  提交
                </button>
                <button
                  className="flex flex-1 items-center justify-center gap-1 rounded border px-2 py-1.5 text-xs disabled:opacity-50"
                  style={{ borderColor: 'var(--gp-border)', color: 'var(--gp-text)' }}
                  disabled={busy || files.length === 0}
                  onClick={() => void handleCommitAndPush()}
                >
                  <CloudUpload size={13} />
                  提交并推送
                </button>
              </>
            )}
          </div>

          {!publishMode && (
            <div className="mt-1.5 flex items-center gap-1.5">
              <button
                className="flex flex-1 items-center justify-center gap-1 rounded border px-2 py-1 text-[11px] disabled:opacity-40"
                style={{
                  borderColor: lastPushFailed ? 'var(--gp-danger)' : 'var(--gp-border)',
                  color: lastPushFailed ? 'var(--gp-danger)' : 'var(--gp-text)',
                }}
                disabled={busy || !canPush}
                onClick={() => void handlePush()}
                title={pushTitle}
              >
                {lastPushFailed ? <RotateCw size={11} /> : <ArrowUp size={11} />}
                {lastPushFailed ? '重试推送' : '推送'}
              </button>
              <button
                className="flex flex-1 items-center justify-center gap-1 rounded border px-2 py-1 text-[11px] disabled:opacity-40"
                style={{ borderColor: 'var(--gp-border)', color: 'var(--gp-text)' }}
                disabled={busy}
                onClick={() => void handlePull()}
                title="拉取远程更新"
              >
                <ArrowDown size={11} />
                拉取
              </button>
            </div>
          )}

          {publishMode && lastPushFailed && (
            <button
              className="mt-1.5 flex w-full items-center justify-center gap-1 rounded border px-2 py-1 text-[11px] disabled:opacity-40"
              style={{ borderColor: 'var(--gp-danger)', color: 'var(--gp-danger)' }}
              disabled={busy || !canPush}
              onClick={() => void handlePush()}
            >
              <RotateCw size={11} />
              重试推送（本地提交已保留）
            </button>
          )}
        </div>

        {/* Commit history */}
        <div
          className={`flex min-h-0 flex-col border-t ${historyOpen ? 'flex-1' : 'shrink-0'}`}
          style={{ borderColor: 'var(--gp-border)' }}
        >
          <div className="flex shrink-0 items-center gap-1 px-2 py-1">
            <button
              className="flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wide"
              style={{ color: 'var(--gp-text-muted)' }}
              onClick={() => setHistoryOpen(!historyOpen)}
            >
              {historyOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
              提交记录
            </button>
            {unpushedCount > 0 && (
              <span
                className="rounded px-1 text-[10px]"
                style={{
                  background: 'color-mix(in srgb, var(--gp-warning) 18%, transparent)',
                  color: 'var(--gp-warning)',
                }}
              >
                {unpushedCount} 未推送
              </span>
            )}
            <button
              className="ml-auto rounded p-0.5"
              style={{ color: 'var(--gp-text-muted)' }}
              title="查看完整历史与操作记录"
              onClick={() => window.dispatchEvent(new CustomEvent('gp-open-history'))}
            >
              <History size={12} />
            </button>
          </div>

          {historyOpen && (
            <div className="min-h-0 flex-1 overflow-auto pb-2">
              {commits.length === 0 ? (
                <div className="px-3 py-2 text-[11px]" style={{ color: 'var(--gp-text-muted)' }}>
                  还没有任何提交
                </div>
              ) : (
                commits.map((commit) => {
                  const expanded = expandedCommit === commit.id;
                  const changedFiles = commitFiles[commit.id];
                  return (
                    <div key={commit.id}>
                      <button
                        className="flex w-full items-start gap-1.5 px-2 py-1 text-left"
                        style={{
                          background: commit.unpushed ? 'var(--gp-accent-soft)' : 'transparent',
                        }}
                        title={`${commit.shortId} · ${commit.author}\n单击展开改动的文件`}
                        onClick={() => void toggleCommit(commit)}
                      >
                        {expanded ? (
                          <ChevronDown
                            size={11}
                            style={{ color: 'var(--gp-text-muted)', marginTop: 2, flexShrink: 0 }}
                          />
                        ) : (
                          <ChevronRight
                            size={11}
                            style={{ color: 'var(--gp-text-muted)', marginTop: 2, flexShrink: 0 }}
                          />
                        )}
                        <GitCommitHorizontal
                          size={11}
                          style={{
                            color: commit.unpushed ? 'var(--gp-accent)' : 'var(--gp-text-muted)',
                            marginTop: 2,
                            flexShrink: 0,
                          }}
                        />
                        <div className="min-w-0 flex-1">
                          <div
                            className="truncate text-[11px]"
                            style={{ color: 'var(--gp-text)' }}
                          >
                            {commit.summary}
                          </div>
                          <div
                            className="flex items-center gap-1.5 text-[10px]"
                            style={{ color: 'var(--gp-text-muted)' }}
                          >
                            <span className="font-mono">{commit.shortId}</span>
                            <span>{formatTime(commit.timestamp)}</span>
                            {commit.unpushed && (
                              <span style={{ color: 'var(--gp-accent)' }}>未推送</span>
                            )}
                          </div>
                        </div>
                      </button>

                      {expanded && (
                        <div className="pb-1 pl-6 pr-2">
                          {commitFilesLoading === commit.id && (
                            <div
                              className="flex items-center gap-1 px-1 py-1 text-[10px]"
                              style={{ color: 'var(--gp-text-muted)' }}
                            >
                              <Loader2 size={10} className="animate-spin" />
                              读取中…
                            </div>
                          )}
                          {changedFiles?.length === 0 && (
                            <div
                              className="px-1 py-1 text-[10px]"
                              style={{ color: 'var(--gp-text-muted)' }}
                            >
                              该提交没有文件改动
                            </div>
                          )}
                          {changedFiles?.map((change) => (
                            <CommitFileRow
                              key={`${change.oldPath ?? ''}:${change.path}`}
                              change={change}
                              onShowDiff={() =>
                                openDiff({
                                  filePath: change.path,
                                  commitId: commit.id,
                                  commitLabel: commit.shortId,
                                })
                              }
                            />
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function CommitFileRow({
  change,
  onShowDiff,
}: {
  change: CommitFileChange;
  onShowDiff: () => void;
}) {
  const meta = STATUS_META[change.status];
  const Icon = meta.icon;
  const name = change.path.split('/').pop() ?? change.path;
  const dir = change.path.includes('/')
    ? change.path.slice(0, change.path.lastIndexOf('/'))
    : '';

  return (
    <button
      className="flex w-full items-center gap-1.5 rounded px-1 py-[2px] text-left text-[10px] hover:underline"
      style={{ color: 'var(--gp-text)' }}
      onClick={onShowDiff}
      title={`${change.path}\n单击查看该提交中的差异`}
    >
      <Icon size={10} style={{ color: meta.color, flexShrink: 0 }} />
      <span className="min-w-0 flex-1 truncate">
        {name}
        {dir && <span style={{ color: 'var(--gp-text-muted)', opacity: 0.7 }}> {dir}</span>}
      </span>
      {change.additions > 0 && (
        <span className="shrink-0" style={{ color: 'var(--gp-success)' }}>
          +{change.additions}
        </span>
      )}
      {change.deletions > 0 && (
        <span className="shrink-0" style={{ color: 'var(--gp-danger)' }}>
          -{change.deletions}
        </span>
      )}
    </button>
  );
}

function ChangeRow({
  file,
  checked,
  onToggle,
  onOpen,
  onShowDiff,
  onDiscard,
}: {
  file: GitFileStatus;
  checked: boolean;
  onToggle: () => void;
  onOpen: () => void;
  onShowDiff: () => void;
  onDiscard: () => void;
}) {
  const meta = STATUS_META[file.status];
  const Icon = meta.icon;
  const name = file.path.split('/').pop() ?? file.path;
  const dir = file.path.includes('/')
    ? file.path.slice(0, file.path.lastIndexOf('/'))
    : '';

  return (
    <div className="group flex items-center gap-1.5 px-2 py-[3px] text-[11px]">
      <input
        type="checkbox"
        checked={checked}
        onChange={onToggle}
        className="h-3 w-3 shrink-0"
        style={{ accentColor: 'var(--gp-accent)' }}
      />
      <Icon size={11} style={{ color: meta.color, flexShrink: 0 }} />
      <button
        className="min-w-0 flex-1 truncate text-left hover:underline"
        style={{ color: 'var(--gp-text)' }}
        onClick={onShowDiff}
        onDoubleClick={onOpen}
        title={`${file.path}\n单击查看差异，双击打开文件`}
      >
        {name}
        {dir && (
          <span style={{ color: 'var(--gp-text-muted)', opacity: 0.7 }}> {dir}</span>
        )}
      </button>
      {file.staged && file.unstaged && (
        <span
          className="shrink-0 text-[10px]"
          style={{ color: 'var(--gp-warning)' }}
          title="已暂存的部分会被提交；之后的新修改会保留在工作区"
        >
          +
        </span>
      )}
      <button
        type="button"
        className="hidden shrink-0 rounded p-0.5 group-hover:inline-flex"
        style={{ color: 'var(--gp-danger)' }}
        title={file.status === 'untracked' ? '删除未跟踪文件' : '丢弃本地改动'}
        onClick={(event) => {
          event.stopPropagation();
          onDiscard();
        }}
      >
        <Undo2 size={11} />
      </button>
      <span className="w-3 shrink-0 text-center font-mono text-[10px]" style={{ color: meta.color }}>
        {meta.label}
      </span>
    </div>
  );
}
