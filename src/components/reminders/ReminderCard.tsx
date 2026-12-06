import { useCallback, useEffect, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { AlarmClock, X } from 'lucide-react';
import type { ReminderView } from '../../types';
import { formatRelativeTime, formatShortDue } from '../../utils/reminder-time';
import * as api from '../../services/api';
import logoUrl from '../../assets/logo.png';

const AUTO_HIDE_MS = 30_000;

function baseName(path: string): string {
  return path.split('/').filter(Boolean).pop() ?? path;
}

/**
 * Small always-on-top card shown at the bottom-right of the desktop when a
 * reminder fires. It lives in its own Tauri window (`reminder-card`) so it can
 * appear even when the main window is hidden in the tray.
 *
 * The visual language is deliberately close to a Windows notification: neutral
 * surface, app identity line, task title, then text actions.
 */
export function ReminderCard() {
  const [items, setItems] = useState<ReminderView[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [hovered, setHovered] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const timerRef = useRef<number | null>(null);
  const hoveredRef = useRef(false);
  hoveredRef.current = hovered;

  // Keep "已逾期 5 分钟" accurate while the card stays open.
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  // Escape is the expected way to dismiss a notification-style surface.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        void api.reminderCardHide().catch(() => undefined);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const scheduleHide = useCallback(() => {
    if (timerRef.current) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      if (hoveredRef.current) {
        scheduleHide();
        return;
      }
      void api.reminderCardHide().catch(() => undefined);
    }, AUTO_HIDE_MS);
  }, []);

  const show = useCallback(
    (next: ReminderView[]) => {
      if (next.length === 0) return;
      setItems(next);
      setError(null);
      scheduleHide();
    },
    [scheduleHide],
  );

  useEffect(() => {
    void api
      .reminderCardCurrent()
      .then((current) => show(current))
      .catch(() => undefined);

    let unlisten: (() => void) | null = null;
    void listen<ReminderView[]>('reminder-card-show', (event) => {
      const next = Array.isArray(event.payload) ? event.payload : [];
      show(next);
    })
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => null);

    return () => {
      unlisten?.();
      if (timerRef.current) window.clearTimeout(timerRef.current);
    };
  }, [show]);

  const first = items[0];
  if (!first) {
    return <div className="gp-reminder-card-shell" />;
  }

  const extra = items.length - 1;

  const close = () => {
    void api.reminderCardHide().catch(() => undefined);
  };

  const advanceOrClose = (id: string) => {
    const rest = items.filter((item) => item.id !== id);
    if (rest.length === 0) {
      close();
      return;
    }
    setItems(rest);
    scheduleHide();
  };

  const open = async () => {
    try {
      await api.reminderCardOpen(first.id);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const snooze = async () => {
    try {
      await api.reminderSnooze(first.id, 10);
      advanceOrClose(first.id);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const dismiss = async () => {
    try {
      await api.reminderDismiss(first.id);
      advanceOrClose(first.id);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const openCenter = async () => {
    try {
      await api.reminderCardOpenCenter();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <div className="gp-reminder-card-shell">
      <div
        className="gp-reminder-card"
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
      >
        <header className="gp-reminder-card-header">
          <img src={logoUrl} alt="" className="gp-reminder-card-app-icon" />
          <span className="gp-reminder-card-app">GitPaper</span>
          <span className="gp-reminder-card-sep">·</span>
          <span className="gp-reminder-card-kind">文档提醒</span>
          {extra > 0 && (
            <button
              type="button"
              className="gp-reminder-card-count"
              title="查看全部到期提醒"
              onClick={() => void openCenter()}
            >
              +{extra}
            </button>
          )}
          <button type="button" className="gp-reminder-card-icon-btn" title="关闭" onClick={close}>
            <X size={13} />
          </button>
        </header>

        <div className="gp-reminder-card-body">
          <div className="gp-reminder-card-task" title={first.text}>
            {first.text}
          </div>
          <div className="gp-reminder-card-meta">
            <AlarmClock size={11} className="gp-reminder-card-meta-icon" />
            <span className="gp-reminder-card-due">
              {formatRelativeTime(first.dueAt, now)}
            </span>
            <span className="gp-reminder-card-sep">·</span>
            <span>{formatShortDue(first.dueText)}</span>
            <span className="gp-reminder-card-sep">·</span>
            <span className="gp-reminder-card-file">{baseName(first.path)}</span>
          </div>
          {error && <div className="gp-reminder-card-error">{error}</div>}
        </div>

        <footer className="gp-reminder-card-footer">
          <button type="button" className="gp-reminder-card-link" onClick={() => void openCenter()}>
            查看全部
          </button>
          <button type="button" className="gp-reminder-card-link" onClick={() => void dismiss()}>
            忽略
          </button>
          <div className="gp-reminder-card-actions">
            <button type="button" className="gp-reminder-card-ghost" onClick={() => void snooze()}>
              稍后 10 分钟
            </button>
            <button type="button" className="gp-reminder-card-primary" onClick={() => void open()}>
              打开
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}
