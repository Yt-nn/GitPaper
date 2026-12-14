import { useEffect, useState, type ReactNode } from 'react';
import {
  PanelLeftClose,
  PanelLeftOpen,
  Settings,
  LogOut,
  Cloud,
  CloudOff,
  Loader2,
  ChevronDown,
  Home,
  CloudUpload,
  History,
  Stethoscope,
  BookOpen,
  Bell,
  Focus,
  Wrench,
  Search,
  Link2,
} from 'lucide-react';
import { useAppStore } from '../../stores/app-store';
import { useGitStore } from '../../stores/git-store';
import { useDocumentStore } from '../../stores/document-store';
import { useReminderStore } from '../../stores/reminder-store';
import { WindowControls, useWindowDrag } from './WindowControls';
import logoUrl from '../../assets/logo.png';

interface TopBarProps {
  onOpenSettings: () => void;
  onSwitchRepository: () => void;
  /** Opens the on-demand connection dialog (workspace chrome only). */
  onOpenConnect?: () => void;
  onOpenPublish?: () => void;
  onOpenHistory?: () => void;
  onOpenHealth?: () => void;
  onOpenAsk?: () => void;
  onOpenReminders?: () => void;
  onOpenSearch?: () => void;
  /** Picker screen: brand-only chrome */
  minimal?: boolean;
}

function syncLabel(opts: {
  busy: boolean;
  phase: string;
  behind: boolean;
  conflict: boolean;
  changeCount: number;
}): string {
  if (opts.busy || opts.phase === 'publishing') return '同步中…';
  if (opts.conflict || opts.phase === 'conflict') return '有冲突';
  if (opts.behind || opts.phase === 'behind') return '需先拉取';
  if (opts.phase === 'diverged') return '需先同步';
  if (opts.changeCount > 0 || opts.phase === 'reviewing') return '同步';
  return '同步';
}

export function TopBar({
  onOpenSettings,
  onSwitchRepository,
  onOpenConnect,
  onOpenPublish,
  onOpenHistory,
  onOpenHealth,
  onOpenAsk,
  onOpenReminders,
  onOpenSearch,
  minimal = false,
}: TopBarProps) {
  const auth = useAppStore((s) => s.auth);
  const workspace = useAppStore((s) => s.workspace);
  const logout = useAppStore((s) => s.logout);
  const sidebarCollapsed = useAppStore((s) => s.sidebarCollapsed);
  const toggleSidebar = useAppStore((s) => s.toggleSidebar);
  const pushToast = useAppStore((s) => s.pushToast);
  const settings = useAppStore((s) => s.settings);
  const updateSettings = useAppStore((s) => s.updateSettings);

  const status = useGitStore((s) => s.status);
  const busy = useGitStore((s) => s.busy);
  const phase = useGitStore((s) => s.phase);
  const reminderDueCount = useReminderStore(
    (s) => s.items.filter((item) => item.status === 'due').length,
  );

  const tabs = useDocumentStore((s) => s.tabs);
  const activePath = useDocumentStore((s) => s.activePath);
  const saveAll = useDocumentStore((s) => s.saveAll);

  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [online, setOnline] = useState(navigator.onLine);
  const onDragMouseDown = useWindowDrag();

  const focusMode = settings.focusMode;

  useEffect(() => {
    const onOnline = () => setOnline(true);
    const onOffline = () => setOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key === '\\') {
        event.preventDefault();
        void updateSettings({ focusMode: !useAppStore.getState().settings.focusMode });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [updateSettings]);

  const dirtyCount = tabs.filter((t) => t.dirty).length;
  const changeCount = status?.files.length ?? 0;
  const behind = (status?.behind ?? 0) > 0;
  const conflict = Boolean(status?.hasConflicts) || status?.state === 'conflict';
  const activeTitle = activePath
    ? (tabs.find((t) => t.path === activePath)?.title ?? activePath.split('/').pop())
    : null;

  const ctaLabel = syncLabel({ busy, phase, behind, conflict, changeCount });

  if (minimal) {
    return (
      <div
        className="flex h-11 shrink-0 select-none items-center gap-2 border-b pl-3"
        style={{ borderColor: 'var(--gp-border)', background: 'var(--gp-bg-muted)' }}
        onMouseDown={onDragMouseDown}
      >
        <div className="flex items-center gap-1.5">
          <img src={logoUrl} alt="GitPaper" className="h-5 w-5 object-contain" />
          <span className="gp-brand-mark text-[14px] font-semibold" style={{ color: 'var(--gp-text)' }}>
            GitPaper
          </span>
        </div>
        <div className="h-full min-w-4 flex-1" />
        <button
          className="rounded-md p-1.5"
          style={{ color: 'var(--gp-text-muted)' }}
          onClick={onOpenSettings}
          title="设置"
        >
          <Settings size={15} />
        </button>
        <WindowControls />
      </div>
    );
  }

  return (
    <div
      className="flex h-12 shrink-0 select-none items-center gap-2 border-b pl-3"
      style={{ borderColor: 'var(--gp-border)', background: 'var(--gp-bg-muted)' }}
      onMouseDown={onDragMouseDown}
    >
      {!focusMode && (
        <button
          className="rounded-md p-1.5 transition-colors duration-150 hover:bg-black/5"
          style={{ color: 'var(--gp-text-muted)' }}
          onClick={toggleSidebar}
          title={sidebarCollapsed ? '展开文稿库' : '收起文稿库'}
        >
          {sidebarCollapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}
        </button>
      )}

      <div className="flex items-center gap-1.5">
        <img src={logoUrl} alt="GitPaper" className="h-5 w-5 object-contain" />
        <span
          className="gp-brand-mark gp-brand-mark-label text-[14px] font-semibold"
          style={{ color: 'var(--gp-text)' }}
        >
          GitPaper
        </span>
      </div>

      {workspace && (
        <>
          <div className="mx-1 h-4 w-px" style={{ background: 'var(--gp-border)' }} />
          <button
            className="flex items-center gap-1 rounded-md px-1.5 py-1 text-[13px]"
            style={{ color: 'var(--gp-text)' }}
            onClick={onSwitchRepository}
            title="返回文稿集首页"
          >
            <Home size={13} style={{ color: 'var(--gp-text-muted)' }} />
            <span className="max-w-[160px] truncate">{workspace.name}</span>
            <ChevronDown size={12} style={{ color: 'var(--gp-text-muted)' }} />
          </button>

          {activeTitle && (
            <>
              <span style={{ color: 'var(--gp-text-muted)' }}>/</span>
              <span
                className="max-w-[260px] truncate text-[13px] font-medium"
                style={{ color: 'var(--gp-text)' }}
                title={activePath ?? undefined}
              >
                {activeTitle}
              </span>
            </>
          )}
        </>
      )}

      <div className="h-full min-w-4 flex-1" />

      <div className="flex items-center gap-1.5">
        {dirtyCount > 0 ? (
          <button
            className="rounded-md px-2 py-1 text-[11px]"
            style={{ color: 'var(--gp-warning)' }}
            onClick={() => void saveAll()}
            title="保存所有文档"
          >
            {dirtyCount} 个未保存
          </button>
        ) : (
          workspace && (
            <span className="px-1.5 text-[11px]" style={{ color: 'var(--gp-text-muted)' }}>
              已保存
            </span>
          )
        )}

        {busy && <Loader2 size={14} className="animate-spin" style={{ color: 'var(--gp-accent)' }} />}

        <span
          className="gp-topbar-secondary"
          title={
            !online
              ? '网络已断开'
              : auth.offline
                ? '无法连接代码托管平台，正在使用本地数据'
                : '网络正常'
          }
        >
          {online && !auth.offline ? (
            <Cloud size={14} style={{ color: 'var(--gp-text-muted)' }} />
          ) : (
            <CloudOff size={14} style={{ color: 'var(--gp-danger)' }} />
          )}
        </span>

        {!auth.authenticated && onOpenConnect && (
          <button
            className="gp-topbar-secondary flex items-center gap-1 rounded-md border px-2 py-1 text-[11px]"
            style={{ borderColor: 'var(--gp-border)', color: 'var(--gp-text-muted)' }}
            onClick={onOpenConnect}
            title="连接 GitHub 或 Gitee 后可浏览远端仓库并推送"
          >
            <Link2 size={12} />
            连接账号
          </button>
        )}

        {workspace && (
          <button
            className="rounded-md p-1.5"
            style={{
              color: focusMode ? 'var(--gp-accent)' : 'var(--gp-text-muted)',
              background: focusMode ? 'var(--gp-accent-soft)' : 'transparent',
            }}
            onClick={() => void updateSettings({ focusMode: !focusMode })}
            title={focusMode ? '退出专注模式 (Ctrl+\\)' : '专注模式 (Ctrl+\\)'}
          >
            <Focus size={15} />
          </button>
        )}

        {workspace && (
          <div className="relative gp-topbar-secondary">
            <button
              className="rounded-md p-1.5"
              style={{
                color: toolsOpen ? 'var(--gp-accent)' : 'var(--gp-text-muted)',
                background: toolsOpen ? 'var(--gp-accent-soft)' : 'transparent',
              }}
              onClick={() => setToolsOpen((v) => !v)}
              title="工具"
            >
              <Wrench size={15} />
              {reminderDueCount > 0 && (
                <span
                  className="absolute -right-0.5 -top-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full px-0.5 text-[9px] font-semibold text-white"
                  style={{ background: 'var(--gp-danger)' }}
                >
                  {reminderDueCount > 9 ? '9+' : reminderDueCount}
                </span>
              )}
            </button>

            {toolsOpen && (
              <>
                <div
                  className="fixed inset-0 z-40"
                  data-no-drag
                  onClick={() => setToolsOpen(false)}
                />
                <div
                  className="gp-fade-in absolute right-0 top-full z-50 mt-1 w-52 rounded-md border py-1 shadow-lg"
                  style={{ background: 'var(--gp-bg)', borderColor: 'var(--gp-border)' }}
                  data-no-drag
                >
                  {onOpenSearch && (
                    <ToolItem
                      icon={<Search size={13} />}
                      label="搜索文稿"
                      hint="离线"
                      onClick={() => {
                        setToolsOpen(false);
                        onOpenSearch();
                      }}
                    />
                  )}
                  {onOpenAsk && (
                    <ToolItem
                      icon={<BookOpen size={13} />}
                      label="问仓库"
                      hint="AI"
                      onClick={() => {
                        setToolsOpen(false);
                        onOpenAsk();
                      }}
                    />
                  )}
                  {onOpenReminders && (
                    <ToolItem
                      icon={<Bell size={13} />}
                      label={
                        reminderDueCount > 0 ? `提醒（${reminderDueCount} 到期）` : '提醒中心'
                      }
                      onClick={() => {
                        setToolsOpen(false);
                        onOpenReminders();
                      }}
                    />
                  )}
                  {onOpenHealth && (
                    <ToolItem
                      icon={<Stethoscope size={13} />}
                      label="文档体检"
                      hint="维护"
                      onClick={() => {
                        setToolsOpen(false);
                        onOpenHealth();
                      }}
                    />
                  )}
                  {onOpenHistory && (
                    <ToolItem
                      icon={<History size={13} />}
                      label="完整历史"
                      onClick={() => {
                        setToolsOpen(false);
                        onOpenHistory();
                      }}
                    />
                  )}
                  <div className="my-1 h-px" style={{ background: 'var(--gp-border)' }} />
                  <ToolItem
                    icon={<Settings size={13} />}
                    label="设置"
                    onClick={() => {
                      setToolsOpen(false);
                      onOpenSettings();
                    }}
                  />
                </div>
              </>
            )}
          </div>
        )}

        {workspace && onOpenPublish && (
          <button
            className="relative flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[12px] font-medium text-white"
            style={{ background: 'var(--gp-accent)' }}
            onClick={onOpenPublish}
            title={
              status?.branch
                ? `同步到远端（${status.branch}）`
                : '审阅变更并同步到远端'
            }
          >
            <CloudUpload size={13} />
            {ctaLabel}
            {changeCount > 0 && (
              <span
                className="rounded-full px-1.5 text-[10px] font-semibold"
                style={{ background: 'rgba(255,255,255,0.22)' }}
              >
                {changeCount > 99 ? '99+' : changeCount}
              </span>
            )}
          </button>
        )}

        {!workspace && (
          <button
            className="rounded-md p-1.5"
            style={{ color: 'var(--gp-text-muted)' }}
            onClick={onOpenSettings}
            title="设置"
          >
            <Settings size={15} />
          </button>
        )}

        {auth.authenticated && auth.account && (
          <div className="relative">
            <button
              className="flex items-center gap-1.5 rounded-md px-1 py-0.5"
              onClick={() => setUserMenuOpen(!userMenuOpen)}
            >
              {auth.account.avatarUrl ? (
                <img
                  src={auth.account.avatarUrl}
                  alt={auth.account.login}
                  className="h-6 w-6 rounded-full"
                  referrerPolicy="no-referrer"
                />
              ) : (
                <span
                  className="flex h-6 w-6 items-center justify-center rounded-full text-[10px] font-semibold text-white"
                  style={{ background: 'var(--gp-accent)' }}
                >
                  {auth.account.login.slice(0, 1).toUpperCase()}
                </span>
              )}
            </button>

            {userMenuOpen && (
              <>
                <div
                  className="fixed inset-0 z-40"
                  data-no-drag
                  onClick={() => setUserMenuOpen(false)}
                />
                <div
                  className="gp-fade-in absolute right-0 top-full z-50 mt-1 w-48 rounded-md border py-1 shadow-lg"
                  style={{ background: 'var(--gp-bg)', borderColor: 'var(--gp-border)' }}
                  data-no-drag
                >
                  <div className="px-3 py-1.5 text-[11px]" style={{ color: 'var(--gp-text-muted)' }}>
                    {auth.account.name ?? auth.account.login} ·{' '}
                    {auth.account.provider === 'github' ? 'GitHub' : 'Gitee'}
                  </div>
                  <div className="my-1 h-px" style={{ background: 'var(--gp-border)' }} />
                  <button
                    className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs"
                    style={{ color: 'var(--gp-text)' }}
                    onClick={() => {
                      setUserMenuOpen(false);
                      const provider = auth.account?.provider;
                      void logout(provider).catch((error: Error) =>
                        pushToast({ kind: 'error', message: error.message }),
                      );
                    }}
                  >
                    <LogOut size={13} />
                    断开连接
                  </button>
                </div>
              </>
            )}
          </div>
        )}
      </div>

      <WindowControls />
    </div>
  );
}

function ToolItem({
  icon,
  label,
  hint,
  onClick,
}: {
  icon: ReactNode;
  label: string;
  hint?: string;
  onClick: () => void;
}) {
  return (
    <button
      className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs"
      style={{ color: 'var(--gp-text)' }}
      onClick={onClick}
    >
      <span style={{ color: 'var(--gp-text-muted)' }}>{icon}</span>
      <span className="flex-1">{label}</span>
      {hint && (
        <span className="text-[10px]" style={{ color: 'var(--gp-text-muted)' }}>
          {hint}
        </span>
      )}
    </button>
  );
}
