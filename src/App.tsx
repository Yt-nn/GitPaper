import { useCallback, useEffect, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { convertFileSrc } from '@tauri-apps/api/core';
import { FileText, Loader2 } from 'lucide-react';

import { TopBar } from './components/layout/TopBar';
import { TitleBarOverlay } from './components/layout/WindowControls';
import { FileDropOverlay } from './components/layout/FileDropOverlay';
import { SettingsDialog } from './components/layout/SettingsDialog';
import { ConnectDialog } from './components/repository/ConnectDialog';
import { RepositoryPicker } from './components/repository/RepositoryPicker';
import { FileExplorer } from './components/file-explorer/FileExplorer';
import { TabBar } from './components/editor/TabBar';
import { LazyMarkdownEditor } from './components/editor/LazyMarkdownEditor';
import { TextEditor } from './components/editor/TextEditor';
import { PublishSheet, clampPublishWidth } from './components/git/PublishSheet';
import { ConflictResolver } from './components/git/ConflictResolver';
import { GitHistoryPanel } from './components/git/GitHistoryPanel';
import { DocsHealthPanel } from './components/git/DocsHealthPanel';
import { RepoAskPanel } from './components/git/RepoAskPanel';
import { DiffView } from './components/git/DiffView';
import { ReminderCenter } from './components/reminders/ReminderCenter';
import { FilePreview } from './components/preview/FilePreview';
import { ErrorBoundary } from './components/common/ErrorBoundary';
import { Toasts } from './components/common/Toasts';

import { useAppStore } from './stores/app-store';
import { useDocumentStore } from './stores/document-store';
import { useGitStore } from './stores/git-store';
import { useReminderStore } from './stores/reminder-store';
import { setImageResolver } from './editor/extensions/repo-image';
import { toRepoRelative } from './editor/asset-path';
import type { PMDoc } from './editor/types';
import type { ReminderView } from './types';
import * as api from './services/api';

export default function App() {
  const authLoading = useAppStore((s) => s.authLoading);
  const refreshAuth = useAppStore((s) => s.refreshAuth);
  const workspace = useAppStore((s) => s.workspace);
  const loadSettings = useAppStore((s) => s.loadSettings);
  const settings = useAppStore((s) => s.settings);
  const pushToast = useAppStore((s) => s.pushToast);
  const sidebarWidth = useAppStore((s) => s.sidebarWidth);
  const setSidebarWidth = useAppStore((s) => s.setSidebarWidth);
  const sidebarCollapsed = useAppStore((s) => s.sidebarCollapsed);
  const toggleSidebar = useAppStore((s) => s.toggleSidebar);
  const updateSettings = useAppStore((s) => s.updateSettings);

  const tabs = useDocumentStore((s) => s.tabs);
  const activePath = useDocumentStore((s) => s.activePath);
  const openDocument = useDocumentStore((s) => s.openDocument);
  const closeDocument = useDocumentStore((s) => s.closeDocument);
  const setActive = useDocumentStore((s) => s.setActive);
  const updateDoc = useDocumentStore((s) => s.updateDoc);
  const updateSource = useDocumentStore((s) => s.updateSource);
  const toggleSourceMode = useDocumentStore((s) => s.toggleSourceMode);
  const saveDocument = useDocumentStore((s) => s.saveDocument);
  const closeAll = useDocumentStore((s) => s.closeAll);
  const reloadAllClean = useDocumentStore((s) => s.reloadAllClean);

  const refreshGit = useGitStore((s) => s.refresh);
  const resetGit = useGitStore((s) => s.reset);

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [connectOpen, setConnectOpen] = useState(false);
  const [connectReason, setConnectReason] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [healthOpen, setHealthOpen] = useState(false);
  const [askOpen, setAskOpen] = useState(false);
  const [remindersOpen, setRemindersOpen] = useState(false);
  const [publishOpen, setPublishOpen] = useState(false);
  const [publishWidth, setPublishWidth] = useState(360);
  const [conflictPaths, setConflictPaths] = useState<string[] | null>(null);
  const [bootstrapped, setBootstrapped] = useState(false);
  const resizingRef = useRef(false);
  /** Paths whose last auto-save failed; skipped until edited again. */
  const failedSavesRef = useRef<Set<string>>(new Set());

  const activeTab = tabs.find((t) => t.path === activePath) ?? null;


  // Bootstrap


  useEffect(() => {
    void (async () => {
      await loadSettings();
      await refreshAuth();
      setBootstrapped(true);
    })();
  }, [loadSettings, refreshAuth]);

  // Let the backend block window close only after the UI can handle it.
  useEffect(() => {
    if (!bootstrapped) return;
    void api.appReady().catch(() => undefined);
  }, [bootstrapped]);

  // Close protection: save everything, and only exit when the user agrees to
  // discard documents that could not be written.
  useEffect(() => {
    let unlisten: (() => void) | null = null;
    void listen('app-close-requested', async () => {
      const doc = useDocumentStore.getState();
      if (doc.tabs.some((t) => t.dirty)) {
        // A stuck save (pending image write, slow disk) must not make Quit
        // unreachable. After the grace period, ask instead of waiting forever.
        const saved = await Promise.race([
          doc.saveAll().then(() => true).catch(() => false),
          new Promise<boolean>((resolve) => {
            window.setTimeout(() => resolve(false), 8000);
          }),
        ]);
        if (!saved) {
          const confirmed = await api.dialogConfirm(
            '仍在保存',
            '部分文档还没有写入磁盘（或写入失败）。\n\n仍要退出吗？这些修改将丢失。',
          );
          if (!confirmed) return;
        }
      }
      await api.appExit();
    })
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => null);

    return () => unlisten?.();
  }, []);

  // Closing the window hides it into the tray. Saving must not sit in front of
  // the hide action: a pending image upload can wait up to 60s, during which a
  // second click on X appears to do nothing. The webview stays alive while
  // hidden, so the save continues in the background and autosave retries.
  useEffect(() => {
    let unlisten: (() => void) | null = null;
    void listen('app-hide-requested', async () => {
      const doc = useDocumentStore.getState();
      if (doc.tabs.some((t) => t.dirty)) {
        void doc.saveAll().catch(() => undefined);
      }
      try {
        await api.appHideToTray();
      } catch (error) {
        pushToast({
          kind: 'error',
          message: `最小化到托盘失败：${(error as Error).message}`,
        });
      }
    })
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => null);

    return () => unlisten?.();
  }, [pushToast]);

  // Watcher startup failures used to be silent; surface them so reminder
  // freshness for external edits is not a mystery when notify cannot attach.
  useEffect(() => {
    let unlisten: (() => void) | null = null;
    void listen<string>('workspace-watcher-failed', (event) => {
      const message =
        typeof event.payload === 'string' && event.payload.trim()
          ? event.payload
          : '文件监视未能启动，外部修改可能不会自动刷新';
      pushToast({ kind: 'error', message });
    })
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => null);
    return () => unlisten?.();
  }, [pushToast]);

  // Remote operations ask for credentials on demand instead of gating startup.
  const openConnect = useCallback((reason?: string | null) => {
    setConnectReason(reason ?? null);
    setConnectOpen(true);
  }, []);

  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<{ reason?: string }>).detail;
      openConnect(detail?.reason ?? null);
    };
    window.addEventListener('gp-connect-required', handler);
    return () => window.removeEventListener('gp-connect-required', handler);
  }, [openConnect]);

  // Restore the last workspace on startup, exactly once. Without the guard the
  // effect would re-run after `closeWorkspace()` and immediately reopen the
  // repository the user just left.
  const restoredRef = useRef(false);
  useEffect(() => {
    if (!bootstrapped || workspace || restoredRef.current) return;
    restoredRef.current = true;
    const last = settings.lastWorkspace;
    if (!last) return;
    void (async () => {
      try {
        await useAppStore.getState().openWorkspace(last);
      } catch {
        // Silently ignore: the folder may have been moved or deleted.
      }
    })();
  }, [bootstrapped, settings.lastWorkspace, workspace]);


  // Document reminders


  const refreshReminders = useReminderStore((s) => s.refresh);

  useEffect(() => {
    if (!workspace) {
      useReminderStore.getState().reset();
      setRemindersOpen(false);
      return;
    }
    // The index builds in the background; `reminders-changed` refreshes again
    // once it is ready.
    void refreshReminders().catch(() => undefined);
  }, [workspace, refreshReminders]);

  useEffect(() => {
    let unlistenChanged: (() => void) | null = null;
    let unlistenDue: (() => void) | null = null;

    void listen('reminders-changed', () => {
      void useReminderStore.getState().refresh().catch(() => undefined);
    })
      .then((fn) => {
        unlistenChanged = fn;
      })
      .catch(() => null);

    // The desktop card is the visible notification; the in-app toast is a
    // fallback for when the card window could not be created.
    void listen<ReminderView[]>('reminder-due', (event) => {
      const due = Array.isArray(event.payload) ? event.payload : [];
      void useReminderStore.getState().refresh().catch(() => undefined);
      if (due.length === 0) return;
      pushToast({
        kind: 'info',
        message:
          due.length === 1 ? `提醒到期：${due[0].text}` : `${due.length} 个提醒到期`,
      });
    })
      .then((fn) => {
        unlistenDue = fn;
      })
      .catch(() => null);

    return () => {
      unlistenChanged?.();
      unlistenDue?.();
    };
  }, [pushToast]);


  // Theme


  useEffect(() => {
    const root = document.documentElement;
    const apply = (dark: boolean) => {
      root.classList.toggle('dark', dark);
    };

    if (settings.theme === 'system') {
      const media = window.matchMedia('(prefers-color-scheme: dark)');
      apply(media.matches);
      const listener = (event: MediaQueryListEvent) => apply(event.matches);
      media.addEventListener('change', listener);
      return () => media.removeEventListener('change', listener);
    }
    apply(settings.theme === 'dark');
    return undefined;
  }, [settings.theme]);


  // Image resolution for the editor


  useEffect(() => {
    if (!workspace) {
      setImageResolver(null);
      return;
    }
    const root = workspace.root.replace(/\\/g, '/');
    setImageResolver({
      resolve: (relativePath: string, documentPath?: string) => {
        if (/^(https?:|data:|blob:)/i.test(relativePath)) return relativePath;
        // Markdown resolves image paths against the document's directory, so
        // `../assets/a.png` in `notes/x.md` means `<root>/assets/a.png`.
        const repoPath = documentPath
          ? toRepoRelative(documentPath, relativePath)
          : relativePath.replace(/\\/g, '/').replace(/^\.\//, '');
        return convertFileSrc(`${root}/${repoPath}`);
      },
    });
    return () => setImageResolver(null);
  }, [workspace]);


  // Git status polling & events


  useEffect(() => {
    if (!workspace) {
      resetGit();
      return;
    }
    void refreshGit();
    // Skip scans while the window is in the background; refresh immediately
    // when it becomes visible again.
    const tick = () => {
      if (!document.hidden) void refreshGit();
    };
    const timer = window.setInterval(tick, 8000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [workspace, refreshGit, resetGit]);

  // Saving a document changes the SCM list; refresh once after a short debounce
  // instead of waiting for the next poll.
  useEffect(() => {
    let timer: number | null = null;
    const unlisten = listen('file-saved', () => {
      if (timer) window.clearTimeout(timer);
      timer = window.setTimeout(() => void refreshGit(), 600);
    }).catch(() => null);
    return () => {
      if (timer) window.clearTimeout(timer);
      void unlisten.then((fn) => fn?.());
    };
  }, [refreshGit]);

  // Polling must not fight user input: skip a tick while a Git operation runs,
  // otherwise the status list would flicker back to a stale snapshot.
  useEffect(() => {
    const unlisten = listen('git-operation', () => {
      void refreshGit();
    }).catch(() => null);
    return () => {
      void unlisten.then((fn) => fn?.());
    };
  }, [refreshGit]);

  // Recover automatically when connectivity returns: refresh accounts and Git
  // status instead of leaving stale "offline" banners behind.
  useEffect(() => {
    const onOnline = () => {
      void refreshAuth();
      if (workspace) void refreshGit();
    };
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [refreshAuth, refreshGit, workspace]);

  // A checkout or pull rewrites files behind our back. Re-reading clean tabs
  // keeps the editor showing what is actually on disk instead of stale text
  // that the next auto-save would write back.
  useEffect(() => {
    const handler = () => {
      void reloadAllClean();
    };
    window.addEventListener('gp-reload-clean-tabs', handler);
    return () => window.removeEventListener('gp-reload-clean-tabs', handler);
  }, [reloadAllClean]);

  // Merge abort / hard reset: dirty tabs must not autosave over the restored tree.
  useEffect(() => {
    const handler = () => {
      useDocumentStore.getState().markDirtyAsExternalConflict();
    };
    window.addEventListener('gp-protect-dirty-tabs', handler);
    return () => window.removeEventListener('gp-protect-dirty-tabs', handler);
  }, []);

  // The SCM panel's history button opens the full history dialog.
  useEffect(() => {
    const handler = () => setHistoryOpen(true);
    window.addEventListener('gp-open-history', handler);
    return () => window.removeEventListener('gp-open-history', handler);
  }, []);

  // Pull / status surfaces open the heading-aware conflict resolver.
  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<string[]>).detail;
      if (Array.isArray(detail) && detail.length > 0) {
        setConflictPaths(detail);
        setPublishOpen(true);
      }
    };
    window.addEventListener('gp-open-conflicts', handler);
    return () => window.removeEventListener('gp-open-conflicts', handler);
  }, []);


  // Auto save


  // Auto save: debounce on any dirty tab, not just the active one. Otherwise
  // switching tabs would leave the previous document unsaved indefinitely.
  // Failed paths are remembered so a permanently failing save (read-only file,
  // external modification) does not retry on every keystroke and flood the UI
  // with error toasts. Editing clears `saveError` in the store — that re-arms
  // the debounce via this signature.
  const dirtySignature = tabs
    .filter((t) => t.dirty && !t.externalConflict)
    .map((t) => `${t.path}:${t.saveError ? 'err' : 'ok'}`)
    .join('|');

  useEffect(() => {
    // Re-arm autosave when the user edits after a failure (saveError cleared).
    for (const tab of tabs) {
      if (!tab.saveError) failedSavesRef.current.delete(tab.path);
    }
  }, [tabs]);

  useEffect(() => {
    if (!dirtySignature) return;
    const delay = settings.autoSaveDelayMs;
    const timer = window.setTimeout(() => {
      const dirty = useDocumentStore
        .getState()
        .tabs.filter(
          (t) =>
            t.dirty &&
            !t.externalConflict &&
            !failedSavesRef.current.has(t.path),
        );
      for (const tab of dirty) {
        void saveDocument(tab.path).catch((error: Error) => {
          failedSavesRef.current.add(tab.path);
          if (error.message.includes('已被其他程序修改')) {
            useDocumentStore.setState({
              tabs: useDocumentStore
                .getState()
                .tabs.map((t) =>
                  t.path === tab.path ? { ...t, externalConflict: true } : t,
                ),
            });
          }
          pushToast({ kind: 'error', message: `自动保存失败：${error.message}` });
        });
      }
    }, delay);
    return () => window.clearTimeout(timer);
  }, [dirtySignature, settings.autoSaveDelayMs, saveDocument, pushToast]);

  // Failed autosaves are skipped by the debounce above so they don't toast-spam.
  // Retry quietly every 20s; the sticky SaveErrorBanner remains until success.
  useEffect(() => {
    const timer = window.setInterval(() => {
      const failed = [...failedSavesRef.current];
      if (failed.length === 0) return;
      for (const path of failed) {
        const tab = useDocumentStore.getState().tabs.find((t) => t.path === path);
        if (!tab?.dirty) {
          failedSavesRef.current.delete(path);
          continue;
        }
        void saveDocument(path)
          .then(() => {
            failedSavesRef.current.delete(path);
          })
          .catch(() => undefined);
      }
    }, 20_000);
    return () => window.clearInterval(timer);
  }, [saveDocument]);


  // Keyboard shortcuts


  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      const mod = event.ctrlKey || event.metaKey;
      if (!mod) return;

      if (event.key === 'Tab' && tabs.length > 1) {
        event.preventDefault();
        const index = tabs.findIndex((t) => t.path === activePath);
        const next = event.shiftKey
          ? (index - 1 + tabs.length) % tabs.length
          : (index + 1) % tabs.length;
        setActive(tabs[next].path);
        return;
      }

      if (event.key.toLowerCase() === 'w' && activePath) {
        event.preventDefault();
        void closeDocument(activePath);
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [tabs, activePath, setActive, closeDocument]);


  // Sidebar resize


  useEffect(() => {
    const onMove = (event: MouseEvent) => {
      if (!resizingRef.current) return;
      setSidebarWidth(event.clientX);
    };
    const onUp = () => {
      resizingRef.current = false;
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [setSidebarWidth]);


  // Handlers


  const handleOpenFile = useCallback(
    async (path: string) => {
      try {
        await openDocument(path);
        const ws = useAppStore.getState().workspace;
        if (ws) {
          const title = path.split('/').pop() ?? path;
          const prev = useAppStore.getState().settings.recentDocuments.filter(
            (item) => !(item.root === ws.root && item.path === path),
          );
          void updateSettings({
            recentDocuments: [
              { root: ws.root, path, title, at: Date.now() },
              ...prev,
            ].slice(0, 40),
          });
        }
      } catch (error) {
        pushToast({ kind: 'error', message: `打开文件失败：${(error as Error).message}` });
      }
    },
    [openDocument, pushToast, updateSettings],
  );

  // Persist open tabs for the active workspace so the next launch can resume.
  useEffect(() => {
    if (!workspace) return;
    const paths = tabs
      .filter((tab) => tab.kind === 'markdown' || tab.kind === 'text')
      .map((tab) => tab.path);
    const prev = settings.sessionTabs[workspace.root];
    if (
      prev &&
      prev.activePath === activePath &&
      prev.paths.length === paths.length &&
      prev.paths.every((path, index) => path === paths[index])
    ) {
      return;
    }
    const timer = window.setTimeout(() => {
      void updateSettings({
        sessionTabs: {
          ...useAppStore.getState().settings.sessionTabs,
          [workspace.root]: { paths, activePath },
        },
      });
    }, 400);
    return () => window.clearTimeout(timer);
  }, [workspace, tabs, activePath, settings.sessionTabs, updateSettings]);

  // Restore previous session tabs once per workspace open.
  const sessionRestoredRef = useRef<string | null>(null);
  useEffect(() => {
    if (!workspace) {
      sessionRestoredRef.current = null;
      return;
    }
    if (sessionRestoredRef.current === workspace.root) return;
    sessionRestoredRef.current = workspace.root;
    const session = settings.sessionTabs[workspace.root];
    if (!session || session.paths.length === 0) return;
    void (async () => {
      const root = workspace.root;
      for (const path of session.paths.slice(0, 12)) {
        // Stop restoring if the user switched repositories mid-loop; the
        // remaining paths belong to the old repository.
        if (useAppStore.getState().workspace?.root !== root) return;
        try {
          await openDocument(path);
        } catch {
          // File may have been moved; skip.
        }
      }
      if (useAppStore.getState().workspace?.root !== root) return;
      if (session.activePath) {
        useDocumentStore.getState().setActive(session.activePath);
      }
    })();
  }, [workspace, settings.sessionTabs, openDocument]);

  const handleOpenReminder = useCallback(
    async (path: string, line: number, text: string) => {
      setRemindersOpen(false);
      await handleOpenFile(path);

      // The editor is mounted (and lazy-loaded on first open) after the tab
      // opens, so retry briefly instead of racing a single timeout. The editor
      // marks `handled` once it has scrolled, which stops later retries.
      const detail = { path, line, text, handled: false };
      const dispatch = () => {
        if (detail.handled) return;
        window.dispatchEvent(new CustomEvent('gp-jump-line', { detail }));
      };
      window.setTimeout(dispatch, 80);
      window.setTimeout(dispatch, 350);
      window.setTimeout(dispatch, 900);
    },
    [handleOpenFile],
  );

  // Messages from the desktop reminder card.
  useEffect(() => {
    let unlistenOpen: (() => void) | null = null;
    let unlistenCenter: (() => void) | null = null;

    void listen<ReminderView>('reminder-open', (event) => {
      const item = event.payload;
      if (!item) return;
      void handleOpenReminder(item.path, item.line, item.text);
    })
      .then((fn) => {
        unlistenOpen = fn;
      })
      .catch(() => null);

    void listen('reminders-open-center', () => {
      setRemindersOpen(true);
    })
      .then((fn) => {
        unlistenCenter = fn;
      })
      .catch(() => null);

    return () => {
      unlistenOpen?.();
      unlistenCenter?.();
    };
  }, [handleOpenReminder]);

  const handleCloseTab = useCallback(
    async (path: string) => {
      await closeDocument(path);
    },
    [closeDocument],
  );

  const handleSwitchRepository = useCallback(async () => {
    const dirty = useDocumentStore.getState().tabs.some((t) => t.dirty);
    if (dirty) {
      // Try to save first; only ask for confirmation if saving fails.
      try {
        await useDocumentStore.getState().saveAll();
      } catch (error) {
        const confirmed = await api.dialogConfirm(
          '未保存的修改',
          `部分文档保存失败：${(error as Error).message}\n\n继续切换仓库会丢失这些修改，确定继续吗？`,
        );
        if (!confirmed) return;
      }
    }
    closeAll();
    try {
      await useAppStore.getState().closeWorkspace();
    } catch (error) {
      // The workspace is already gone from the UI's point of view; report the
      // backend failure but still return to the picker.
      pushToast({ kind: 'error', message: `关闭仓库失败：${(error as Error).message}` });
    }
  }, [closeAll, pushToast]);

  const handleDocChange = useCallback(
    (path: string, doc: PMDoc) => {
      updateDoc(path, doc);
    },
    [updateDoc],
  );

  const handleSourceChange = useCallback(
    (path: string, source: string) => {
      updateSource(path, source);
    },
    [updateSource],
  );

  const handleSave = useCallback(
    (path: string) => {
      failedSavesRef.current.delete(path);
      void saveDocument(path).catch((error: Error) => {
        pushToast({ kind: 'error', message: `保存失败：${error.message}` });
      });
    },
    [saveDocument, pushToast],
  );

  // Watcher paths → reload clean tabs / flag dirty conflicts.
  useEffect(() => {
    const unlisten = listen<string[]>('workspace-files-changed', (event) => {
      const paths = Array.isArray(event.payload) ? event.payload : [];
      void useDocumentStore.getState().handleExternalPaths(paths);
    }).catch(() => null);
    return () => {
      void unlisten.then((fn) => fn?.());
    };
  }, []);

  // Emitted by the backend after an image is written into the repository, so
  // the file tree picks up the new assets/images folder immediately.
  const handleImageInserted = useCallback(() => {
    void refreshGit();
    window.dispatchEvent(new CustomEvent('gp-refresh-tree'));
  }, [refreshGit]);


  // Render


  if (!bootstrapped || authLoading) {
    return (
      <div
        className="flex h-full items-center justify-center"
        style={{ background: 'var(--gp-bg)' }}
      >
        <TitleBarOverlay />
        <Loader2 size={22} className="animate-spin" style={{ color: 'var(--gp-accent)' }} />
      </div>
    );
  }

  if (!workspace) {
    return (
      <>
        <div className="flex h-full flex-col">
          <TopBar
            minimal
            onOpenSettings={() => setSettingsOpen(true)}
            onSwitchRepository={() => undefined}
          />
          <div className="min-h-0 flex-1">
            <RepositoryPicker onConnect={() => openConnect()} />
          </div>
        </div>
        {settingsOpen && (
          <SettingsDialog
            onClose={() => setSettingsOpen(false)}
            onOpenConnect={() => {
              setSettingsOpen(false);
              openConnect();
            }}
          />
        )}
        <ConnectDialog
          open={connectOpen}
          reason={connectReason}
          onClose={() => setConnectOpen(false)}
          onConnected={() => setConnectOpen(false)}
        />
        <FileDropOverlay />
        <Toasts />
      </>
    );
  }

  const focusMode = settings.focusMode;
  const layoutClass =
    settings.editorLayout === 'magazine'
      ? 'gp-layout-magazine'
      : settings.editorLayout === 'compact'
        ? 'gp-layout-compact'
        : 'gp-layout-tech';

  return (
    <div
      className={`flex h-full flex-col ${focusMode ? 'gp-focus-mode' : ''} ${layoutClass}`}
      style={{ background: 'var(--gp-bg)' }}
    >
      <TopBar
        onOpenSettings={() => setSettingsOpen(true)}
        onSwitchRepository={() => void handleSwitchRepository()}
        onOpenConnect={() => openConnect()}
        onOpenPublish={() => {
          void useAppStore.getState().updateSettings({ focusMode: false });
          setPublishOpen(true);
        }}
        onOpenHistory={() => setHistoryOpen(true)}
        onOpenHealth={() => setHealthOpen(true)}
        onOpenAsk={() => setAskOpen(true)}
        onOpenReminders={() => setRemindersOpen(true)}
        onOpenSearch={() => {
          if (sidebarCollapsed) toggleSidebar();
          window.dispatchEvent(new CustomEvent('gp-focus-library-search'));
        }}
      />

      <div className="flex min-h-0 flex-1">
        {!sidebarCollapsed && !focusMode && (
          <>
            <div
              className="gp-sidebar shrink-0 overflow-hidden border-r"
              style={{
                width: sidebarWidth,
                borderColor: 'var(--gp-border)',
                background: 'var(--gp-bg-muted)',
              }}
            >
              <FileExplorer onOpenFile={(path) => void handleOpenFile(path)} />
            </div>
            <div
              className="w-1 shrink-0 cursor-col-resize"
              style={{ background: 'transparent' }}
              onMouseDown={() => {
                resizingRef.current = true;
                document.body.style.cursor = 'col-resize';
                document.body.style.userSelect = 'none';
              }}
            />
          </>
        )}

        <div
          className="gp-paper-stage flex min-w-0 flex-1 flex-col"
          style={{ background: 'var(--gp-paper)' }}
        >
          {!focusMode && <TabBar onClose={(path) => void handleCloseTab(path)} />}

          <div className="relative z-[1] min-h-0 flex-1">
            {activeTab || tabs.some((t) => t.kind === 'markdown' || t.kind === 'text') ? (
              <div className="relative h-full">
                {/* Keep markdown/text editors mounted so undo/scroll/selection survive tab switches. */}
                {tabs
                  .filter((tab) => tab.kind === 'markdown')
                  .map((tab) => (
                    <div
                      key={tab.tabId}
                      className="h-full"
                      style={{ display: tab.path === activePath ? 'block' : 'none' }}
                      aria-hidden={tab.path !== activePath}
                    >
                      <ErrorBoundary
                        label={`「${tab.title}」`}
                        onReset={() => void handleOpenFile(tab.path)}
                      >
                        <LazyMarkdownEditor
                          tab={tab}
                          active={tab.path === activePath}
                          onChange={(doc) => handleDocChange(tab.path, doc)}
                          onSourceChange={(source) => handleSourceChange(tab.path, source)}
                          onToggleSource={() => toggleSourceMode(tab.path)}
                          onSave={() => handleSave(tab.path)}
                          onImageInserted={handleImageInserted}
                        />
                      </ErrorBoundary>
                    </div>
                  ))}
                {tabs
                  .filter((tab) => tab.kind === 'text')
                  .map((tab) => (
                    <div
                      key={tab.tabId}
                      className="h-full"
                      style={{ display: tab.path === activePath ? 'block' : 'none' }}
                      aria-hidden={tab.path !== activePath}
                    >
                      <ErrorBoundary
                        label={`「${tab.title}」`}
                        onReset={() => void handleOpenFile(tab.path)}
                      >
                        {tab.externalConflict && (
                          <div
                            className="flex flex-wrap items-center gap-2 border-b px-4 py-2 text-[12px]"
                            style={{
                              borderColor: 'var(--gp-border)',
                              background:
                                'color-mix(in srgb, var(--gp-warning) 14%, var(--gp-paper))',
                            }}
                          >
                            「{tab.title}」已在外部被修改。
                            <button
                              type="button"
                              className="rounded px-2 py-1 text-white"
                              style={{ background: 'var(--gp-accent)' }}
                              onClick={() =>
                                void useDocumentStore.getState().reloadDocument(tab.path)
                              }
                            >
                              重新加载
                            </button>
                            <button
                              type="button"
                              className="rounded border px-2 py-1"
                              style={{ borderColor: 'var(--gp-border)' }}
                              onClick={() =>
                                void useDocumentStore
                                  .getState()
                                  .saveDocument(tab.path, { force: true })
                                  .catch((error: Error) =>
                                    pushToast({
                                      kind: 'error',
                                      message: `覆盖失败：${error.message}`,
                                    }),
                                  )
                              }
                            >
                              覆盖磁盘
                            </button>
                          </div>
                        )}
                        <TextEditor
                          path={tab.path}
                          value={tab.sourceText}
                          active={tab.path === activePath}
                          onChange={(source) => handleSourceChange(tab.path, source)}
                          onSave={() => handleSave(tab.path)}
                        />
                      </ErrorBoundary>
                    </div>
                  ))}
                {activeTab?.kind === 'diff' && activeTab.diff ? (
                  <div className="h-full">
                    <ErrorBoundary
                      label={`「${activeTab.title}」`}
                      onReset={() => void handleOpenFile(activeTab.path)}
                    >
                      <DiffView key={activeTab.path} info={activeTab.diff} />
                    </ErrorBoundary>
                  </div>
                ) : null}
                {activeTab &&
                activeTab.kind !== 'markdown' &&
                activeTab.kind !== 'text' &&
                activeTab.kind !== 'diff' ? (
                  <div className="h-full">
                    <ErrorBoundary
                      label={`「${activeTab.title}」`}
                      onReset={() => void handleOpenFile(activeTab.path)}
                    >
                      <FilePreview path={activeTab.path} kind={activeTab.kind} />
                    </ErrorBoundary>
                  </div>
                ) : null}
                {!activeTab && (
                  <EmptyState
                    onNewDoc={() => window.dispatchEvent(new CustomEvent('gp-new-document'))}
                  />
                )}
              </div>
            ) : (
              <EmptyState
                onNewDoc={() => window.dispatchEvent(new CustomEvent('gp-new-document'))}
              />
            )}
          </div>
        </div>

        {conflictPaths && conflictPaths.length > 0 && (
          <div
            className="flex w-[420px] shrink-0 flex-col border-l"
            style={{ borderColor: 'var(--gp-border)', background: 'var(--gp-bg-muted)' }}
          >
            <ConflictResolver
              paths={conflictPaths}
              onClose={() => setConflictPaths(null)}
              onResolved={() => {
                setConflictPaths(null);
                void refreshGit();
              }}
            />
          </div>
        )}

        <PublishSheet
          open={publishOpen}
          suppressed={focusMode}
          onClose={() => setPublishOpen(false)}
          width={publishWidth}
          onResize={(width) => setPublishWidth(clampPublishWidth(width))}
          onOpenFile={(path) => {
            // Keep publish docked — open the file/diff in the center stage.
            void handleOpenFile(path);
          }}
        />
      </div>

      {settingsOpen && (
        <SettingsDialog
          onClose={() => setSettingsOpen(false)}
          onOpenConnect={() => {
            setSettingsOpen(false);
            openConnect();
          }}
        />
      )}
      <ConnectDialog
        open={connectOpen}
        reason={connectReason}
        onClose={() => setConnectOpen(false)}
        onConnected={() => setConnectOpen(false)}
      />
      {historyOpen && <GitHistoryPanel onClose={() => setHistoryOpen(false)} />}
      {healthOpen && (
        <DocsHealthPanel
          onClose={() => setHealthOpen(false)}
          onOpenFile={(path) => {
            setHealthOpen(false);
            void handleOpenFile(path);
          }}
        />
      )}
      {askOpen && (
        <RepoAskPanel
          onClose={() => setAskOpen(false)}
          onOpenCitation={(path, section) => {
            setAskOpen(false);
            void (async () => {
              await handleOpenFile(path);
              // The editor mounts asynchronously after the tab opens, so the
              // jump request is dispatched on the next frame.
              if (section) {
                window.setTimeout(() => {
                  window.dispatchEvent(
                    new CustomEvent('gp-jump-heading', { detail: { path, section } }),
                  );
                }, 120);
              }
            })();
          }}
        />
      )}
      {remindersOpen && (
        <ReminderCenter
          onClose={() => setRemindersOpen(false)}
          onOpenFile={(path, line, text) => void handleOpenReminder(path, line, text)}
        />
      )}
      <FileDropOverlay />
      <Toasts />
    </div>
  );
}

function EmptyState({ onNewDoc }: { onNewDoc: () => void }) {
  return (
    <div
      className="flex h-full flex-col items-center justify-center gap-3"
      style={{ color: 'var(--gp-text-muted)', background: 'transparent' }}
    >
      <FileText size={36} strokeWidth={1.15} />
      <div className="gp-brand-mark text-base" style={{ color: 'var(--gp-text)' }}>
        开始写一篇文稿
      </div>
      <div className="max-w-xs text-center text-xs leading-relaxed opacity-80">
        所见即所得编辑 Markdown。写完后点右上角「同步」，审阅后推到 GitHub / Gitee。
      </div>
      <button
        type="button"
        className="mt-2 rounded-md px-3 py-1.5 text-xs font-medium text-white"
        style={{ background: 'var(--gp-accent)' }}
        onClick={onNewDoc}
      >
        新建文稿
      </button>
    </div>
  );
}
