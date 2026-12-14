import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlarmClock,
  Bell,
  BellOff,
  CheckCircle2,
  Clock,
  ExternalLink,
  Loader2,
  RefreshCw,
  RotateCcw,
  X,
} from 'lucide-react';
import type { ReminderStatus, ReminderView } from '../../types';
import { formatClock, formatRelativeTime } from '../../utils/reminder-time';
import { useAppStore } from '../../stores/app-store';
import { useReminderStore } from '../../stores/reminder-store';

interface ReminderCenterProps {
  onClose: () => void;
  onOpenFile: (path: string, line: number, text: string) => void;
}

type Tab = 'due' | 'upcoming' | 'dismissed';

const STATUS_META: Record<
  ReminderStatus,
  { label: string; color: string; icon: typeof Clock }
> = {
  due: { label: '已到期', color: 'var(--gp-danger)', icon: AlarmClock },
  upcoming: { label: '即将到来', color: 'var(--gp-accent)', icon: Clock },
  snoozed: { label: '已稍后', color: 'var(--gp-warning)', icon: Clock },
  dismissed: { label: '已忽略', color: 'var(--gp-text-muted)', icon: BellOff },
};

function baseName(path: string): string {
  return path.split('/').filter(Boolean).pop() ?? path;
}

function repoName(root: string): string {
  return root.split(/[\\/]/).filter(Boolean).pop() ?? root;
}

function tomorrowMinutes(): number {
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(9, 0, 0, 0);
  return Math.max(1, Math.round((tomorrow.getTime() - Date.now()) / 60_000));
}

/**
 * Reminder inbox for the active workspace.
 *
 * The document is the source of truth: this panel only exposes due / upcoming
 * items and lets the user open them, snooze the notification, or ignore it for
 * this occurrence. It never edits the document for the user.
 */
export function ReminderCenter({ onClose, onOpenFile }: ReminderCenterProps) {
  const pushToast = useAppStore((s) => s.pushToast);

  const items = useReminderStore((s) => s.items);
  const loading = useReminderStore((s) => s.loading);
  const loaded = useReminderStore((s) => s.loaded);
  const refresh = useReminderStore((s) => s.refresh);
  const rescan = useReminderStore((s) => s.rescan);
  const snooze = useReminderStore((s) => s.snooze);
  const dismiss = useReminderStore((s) => s.dismiss);
  const restore = useReminderStore((s) => s.restore);

  const [tab, setTab] = useState<Tab>('due');
  const pickedInitialTab = useRef(false);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    void refresh().catch(() => undefined);
  }, [refresh]);

  // Open on the tab that has something to act on. Wait for the first refresh
  // so a fast open does not land on an empty "已到期" tab while the queue is
  // still loading.
  useEffect(() => {
    if (!loaded || pickedInitialTab.current) return;
    pickedInitialTab.current = true;
    const hasDue = items.some((item) => item.status === 'due');
    const hasUpcoming = items.some(
      (item) => item.status === 'upcoming' || item.status === 'snoozed',
    );
    if (!hasDue && hasUpcoming) setTab('upcoming');
  }, [items, loaded]);

  // Relative labels ("还有 3 小时") should not freeze while the panel is open.
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const due = useMemo(
    () =>
      items
        .filter((item) => item.status === 'due')
        .sort((a, b) => a.dueAt - b.dueAt),
    [items],
  );
  const upcoming = useMemo(
    () =>
      items
        .filter((item) => item.status === 'upcoming' || item.status === 'snoozed')
        .sort((a, b) => (a.snoozedUntil ?? a.dueAt) - (b.snoozedUntil ?? b.dueAt)),
    [items],
  );
  const dismissed = useMemo(
    () =>
      items
        .filter((item) => item.status === 'dismissed')
        .sort((a, b) => (b.dismissedAt ?? b.dueAt) - (a.dismissedAt ?? a.dueAt)),
    [items],
  );

  const visible = tab === 'due' ? due : tab === 'upcoming' ? upcoming : dismissed;

  const handleSnooze = async (id: string, minutes: number, label: string) => {
    try {
      await snooze(id, minutes);
      pushToast({ kind: 'success', message: `已稍后：${label}` });
    } catch (error) {
      pushToast({ kind: 'error', message: `稍后提醒失败：${(error as Error).message}` });
    }
  };

  const handleDismiss = async (id: string) => {
    try {
      await dismiss(id);
      pushToast({ kind: 'info', message: '已忽略本次提醒' });
    } catch (error) {
      pushToast({ kind: 'error', message: `忽略提醒失败：${(error as Error).message}` });
    }
  };

  const handleRestore = async (id: string, message: string) => {
    try {
      await restore(id);
      pushToast({ kind: 'success', message });
    } catch (error) {
      pushToast({ kind: 'error', message: `恢复提醒失败：${(error as Error).message}` });
    }
  };

  const handleRescan = async () => {
    try {
      await rescan();
    } catch (error) {
      pushToast({ kind: 'error', message: `刷新提醒失败：${(error as Error).message}` });
    }
  };

  return (
    <div
      className="fixed inset-x-0 bottom-0 top-12 z-[70] flex items-center justify-center bg-black/35"
      onClick={onClose}
    >
      <div
        className="gp-dialog flex h-[580px] w-[760px] max-w-[94vw] flex-col rounded-lg border shadow-2xl"
        style={{ background: 'var(--gp-bg)', borderColor: 'var(--gp-border)' }}
        onClick={(event) => event.stopPropagation()}
      >
        <header
          className="flex shrink-0 items-center gap-2 border-b px-4 py-3"
          style={{ borderColor: 'var(--gp-border)' }}
        >
          <Bell size={16} style={{ color: 'var(--gp-accent)' }} />
          <div className="min-w-0 flex-1">
            <div className="text-[13px] font-semibold" style={{ color: 'var(--gp-text)' }}>
              提醒中心
            </div>
            <div className="text-[11px]" style={{ color: 'var(--gp-text-muted)' }}>
              文档任务到期提醒 · 勾选任务后自动完成
            </div>
          </div>
          <button
            type="button"
            className="rounded p-1.5"
            style={{ color: 'var(--gp-text-muted)' }}
            title="重新扫描文档"
            disabled={loading}
            onClick={() => void handleRescan()}
          >
            <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
          </button>
          <button
            type="button"
            className="rounded p-1.5"
            style={{ color: 'var(--gp-text-muted)' }}
            title="关闭"
            onClick={onClose}
          >
            <X size={15} />
          </button>
        </header>

        <div
          className="flex shrink-0 items-center gap-1 border-b px-3 py-1.5"
          style={{ borderColor: 'var(--gp-border)' }}
        >
          <TabButton
            active={tab === 'due'}
            label={`已到期 ${due.length}`}
            danger={due.length > 0}
            onClick={() => setTab('due')}
          />
          <TabButton
            active={tab === 'upcoming'}
            label={`即将到来 ${upcoming.length}`}
            onClick={() => setTab('upcoming')}
          />
          <TabButton
            active={tab === 'dismissed'}
            label={`已忽略 ${dismissed.length}`}
            onClick={() => setTab('dismissed')}
          />
          <div className="ml-auto text-[10px]" style={{ color: 'var(--gp-text-muted)' }}>
            提醒语法：- [ ] 任务 @提醒(2026-12-05 09:00)
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-auto">
          {loading && items.length === 0 ? (
            <div
              className="flex items-center justify-center gap-2 py-10 text-[12px]"
              style={{ color: 'var(--gp-text-muted)' }}
            >
              <Loader2 size={14} className="animate-spin" />
              正在扫描文档…
            </div>
          ) : visible.length === 0 ? (
            <EmptyState
              tab={tab}
              upcomingCount={upcoming.length}
              onShowUpcoming={() => setTab('upcoming')}
            />
          ) : (
            <div className="py-1">
              {visible.map((item) => (
                <ReminderRow
                  key={item.id}
                  item={item}
                  now={now}
                  onOpen={() => onOpenFile(item.path, item.line, item.text)}
                  onSnooze={(minutes, label) => void handleSnooze(item.id, minutes, label)}
                  onDismiss={() => void handleDismiss(item.id)}
                  onRestore={() =>
                    void handleRestore(
                      item.id,
                      item.status === 'snoozed' ? '已取消稍后' : '已恢复提醒',
                    )
                  }
                />
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function TabButton({
  active,
  label,
  danger,
  onClick,
}: {
  active: boolean;
  label: string;
  danger?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className="rounded px-2 py-1 text-[11px] font-medium"
      style={{
        background: active ? 'var(--gp-accent-soft)' : 'transparent',
        color: active
          ? danger
            ? 'var(--gp-danger)'
            : 'var(--gp-accent)'
          : danger
            ? 'var(--gp-danger)'
            : 'var(--gp-text-muted)',
      }}
      onClick={onClick}
    >
      {label}
    </button>
  );
}

function reminderTimeLabel(item: ReminderView, now: number): string {
  switch (item.status) {
    case 'due':
      return `已到期 · ${item.dueText} · ${formatRelativeTime(item.dueAt, now)}`;
    case 'snoozed':
      return item.snoozedUntil
        ? `已稍后 · 稍后至 ${formatClock(item.snoozedUntil)}（${formatRelativeTime(
            item.snoozedUntil,
            now,
          )}）· 原定 ${item.dueText}`
        : item.dueText;
    case 'dismissed':
      return item.autoDismissed
        ? `已过期 · 原定 ${item.dueText}`
        : `已忽略 · 原定 ${item.dueText}`;
    default:
      return `${item.dueText} · ${formatRelativeTime(item.dueAt, now)}`;
  }
}

function ReminderRow({
  item,
  now,
  onOpen,
  onSnooze,
  onDismiss,
  onRestore,
}: {
  item: ReminderView;
  now: number;
  onOpen: () => void;
  onSnooze: (minutes: number, label: string) => void;
  onDismiss: () => void;
  onRestore: () => void;
}) {
  const meta = STATUS_META[item.status];
  const Icon = meta.icon;
  const isDismissed = item.status === 'dismissed';
  const isSnoozed = item.status === 'snoozed';

  return (
    <div
      className="group flex items-start gap-3 border-b px-4 py-2.5 last:border-b-0"
      style={{ borderColor: 'var(--gp-border)' }}
    >
      <Icon size={14} style={{ color: meta.color, marginTop: 3, flexShrink: 0 }} />

      <div className="min-w-0 flex-1">
        <button
          type="button"
          className="block max-w-full truncate text-left text-[12px] font-medium hover:underline"
          style={{ color: isDismissed ? 'var(--gp-text-muted)' : 'var(--gp-text)' }}
          title={item.text}
          onClick={onOpen}
        >
          {item.text}
        </button>
        <div
          className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px]"
          style={{ color: 'var(--gp-text-muted)' }}
        >
          <span>
            {baseName(item.path)}:{item.line}
          </span>
          <span>·</span>
          <span>{repoName(item.repoRoot)}</span>
          <span>·</span>
          <span style={{ color: meta.color }}>{reminderTimeLabel(item, now)}</span>
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-1 opacity-80 group-hover:opacity-100">
        <button
          type="button"
          className="flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium"
          style={{ color: 'var(--gp-accent)' }}
          onClick={onOpen}
        >
          <ExternalLink size={11} />
          打开
        </button>

        {isDismissed ? (
          <button
            type="button"
            className="flex items-center gap-1 rounded px-1.5 py-1 text-[10px]"
            style={{ color: 'var(--gp-accent)' }}
            title="恢复这条提醒；已到期但通知过的提醒不会再次弹窗"
            onClick={onRestore}
          >
            <RotateCcw size={10} />
            恢复
          </button>
        ) : (
          <>
            {isSnoozed && (
              <button
                type="button"
                className="flex items-center gap-1 rounded px-1.5 py-1 text-[10px]"
                style={{ color: 'var(--gp-warning)' }}
                title="取消稍后，回到原定时间"
                onClick={onRestore}
              >
                <RotateCcw size={10} />
                取消稍后
              </button>
            )}
            <button
              type="button"
              className="rounded px-1.5 py-1 text-[10px]"
              style={{ color: 'var(--gp-text-muted)' }}
              title="10 分钟后再提醒"
              onClick={() => onSnooze(10, '10 分钟')}
            >
              +10 分
            </button>
            <button
              type="button"
              className="rounded px-1.5 py-1 text-[10px]"
              style={{ color: 'var(--gp-text-muted)' }}
              title="1 小时后再提醒"
              onClick={() => onSnooze(60, '1 小时')}
            >
              +1 时
            </button>
            <button
              type="button"
              className="rounded px-1.5 py-1 text-[10px]"
              style={{ color: 'var(--gp-text-muted)' }}
              title="明天 09:00 再提醒"
              onClick={() => onSnooze(tomorrowMinutes(), '明天 09:00')}
            >
              明天
            </button>
            <button
              type="button"
              className="rounded px-1.5 py-1 text-[10px]"
              style={{ color: 'var(--gp-text-muted)' }}
              title="本次不再提醒，修改文档中的提醒时间后会重新生效"
              onClick={onDismiss}
            >
              忽略
            </button>
          </>
        )}
      </div>
    </div>
  );
}

function EmptyState({
  tab,
  upcomingCount,
  onShowUpcoming,
}: {
  tab: Tab;
  upcomingCount: number;
  onShowUpcoming: () => void;
}) {
  return (
    <div
      className="flex flex-col items-center justify-center gap-2 px-6 py-12 text-center"
      style={{ color: 'var(--gp-text-muted)' }}
    >
      {tab === 'due' ? (
        <>
          <CheckCircle2 size={26} strokeWidth={1.3} style={{ color: 'var(--gp-success)' }} />
          <div className="text-[12px]">没有已到期的提醒</div>
          {upcomingCount > 0 && (
            <button
              type="button"
              className="rounded px-2 py-1 text-[11px]"
              style={{ color: 'var(--gp-accent)' }}
              onClick={onShowUpcoming}
            >
              查看 {upcomingCount} 个即将到来的提醒
            </button>
          )}
        </>
      ) : (
        <>
          <Clock size={26} strokeWidth={1.3} />
          <div className="text-[12px]">
            {tab === 'upcoming' ? '未来没有安排提醒' : '没有已忽略的提醒'}
          </div>
        </>
      )}
      <div className="max-w-sm text-[11px] leading-relaxed">
        在文档的任务项末尾写
        <code className="mx-1 rounded px-1" style={{ background: 'var(--gp-code-bg)' }}>
          @提醒(2026-12-05 09:00)
        </code>
        ，到时间后会自动出现在这里。
      </div>
    </div>
  );
}
