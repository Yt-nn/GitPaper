import { create } from 'zustand';
import type { PMDoc } from '../editor/types';
import { emptyDoc } from '../editor/types';
import { parseMarkdown } from '../editor/markdown-parser';
import { serializeMarkdown } from '../editor/markdown-serializer';
import {
  hasPendingImages,
  hasTransientImageSrcs,
  remapPendingImages,
  waitForPendingImages,
} from '../editor/pending-images';
import { toRepoRelative } from '../editor/asset-path';
import { fileKind, type FileKind } from '../utils/file-kind';
import * as api from '../services/api';

export interface DocumentTab {
  /** Stable React key; survives rename/move so the editor keeps undo history. */
  tabId: string;
  /** Repository-relative path (changes on rename/move). */
  path: string;
  title: string;
  /** How this tab is rendered. */
  kind: FileKind | 'diff';
  /** Editor document model (markdown tabs only). */
  doc: PMDoc;
  /** Raw YAML front matter, preserved verbatim. */
  frontMatter: string | null;
  /** Last content written to / read from disk. */
  savedContent: string;
  /** Disk line ending, preserved on save (CRLF files stay CRLF). */
  lineEnding: '\n' | '\r\n';
  /** Disk mtime (ms) when the file was last read or written. */
  diskModifiedAt: number | null;
  dirty: boolean;
  saving: boolean;
  saveError: string | null;
  /**
   * Disk changed while this tab had local edits. The editor shows a banner
   * instead of silently overwriting either side.
   */
  externalConflict: boolean;
  /** True when the file contains syntax we can only preserve verbatim. */
  hasUnsupportedContent: boolean;
  /** Source mode toggle per tab (markdown only). */
  sourceMode: boolean;
  /** Raw text shown in source mode / plain-text editor. */
  sourceText: string;
  /** Set on read-only diff tabs; `commitId` is null for working-tree diffs. */
  diff: DiffTabInfo | null;
}

/** What a diff tab should render. */
export interface DiffTabInfo {
  /** Repository-relative path of the file being compared. */
  filePath: string;
  /** Commit to compare against its parent; null means HEAD vs working tree. */
  commitId: string | null;
  /** Short commit id shown in the tab subtitle. */
  commitLabel: string | null;
}

interface DocumentStore {
  tabs: DocumentTab[];
  activePath: string | null;
  loading: boolean;
  /**
   * Incremented whenever the workspace is closed. Reads that started before
   * the switch must not append a tab from the previous repository afterwards.
   */
  workspaceGeneration: number;

  openDocument: (path: string) => Promise<void>;
  /** Opens (or focuses) a read-only diff tab. */
  openDiff: (info: DiffTabInfo) => void;
  closeDocument: (path: string) => Promise<boolean>;
  setActive: (path: string) => void;
  updateDoc: (path: string, doc: PMDoc) => void;
  updateSource: (path: string, source: string) => void;
  updateFrontMatter: (path: string, frontMatter: string | null) => void;
  toggleSourceMode: (path: string) => void;
  saveDocument: (path: string, options?: { force?: boolean }) => Promise<void>;
  saveAll: () => Promise<void>;
  hasUnsavedChanges: () => boolean;
  renameTab: (from: string, to: string) => void;
  dropTabsUnder: (path: string) => void;
  /** Re-reads a tab from disk, discarding in-memory edits. */
  reloadDocument: (path: string) => Promise<void>;
  /** Re-reads every clean tab after an external change (checkout/pull). */
  reloadAllClean: () => Promise<void>;
  /**
   * Reacts to filesystem watcher paths: reload clean tabs, flag dirty ones.
   * Ignores mtimes that still match our baseline (our own saves).
   */
  handleExternalPaths: (paths: string[]) => Promise<void>;
  clearExternalConflict: (path: string) => void;
  /**
   * After hard resets (merge abort / checkout), dirty tabs must not autosave
   * over the restored tree — flag them so the user picks Keep / Reload.
   */
  markDirtyAsExternalConflict: () => void;
  /** Repo-relative image paths still referenced by open markdown tabs. */
  openTabImageRefs: (exceptPath?: string) => string[];
  closeAll: () => void;
}

/**
 * In-flight save loops keyed by path. Concurrent callers await the same flush
 * instead of returning early, so closing the window can never race a save.
 */
const inFlightSaves = new Map<string, Promise<void>>();

/** Debounced dirty reconciliation timers (avoid serializing on every keystroke). */
const dirtyTimers = new Map<string, number>();

/**
 * In-flight document reads keyed by path.
 *
 * Session restore and a user click can race on the same path; without this
 * guard both reads finish and append two tabs for one file.
 */
const openingDocuments = new Map<string, Promise<void>>();

function titleOf(path: string): string {
  const parts = path.split('/');
  return parts[parts.length - 1] || path;
}

/** Detects the line ending used by the first newline in a file. */
function detectLineEnding(content: string): '\n' | '\r\n' {
  const newline = content.indexOf('\n');
  return newline > 0 && content[newline - 1] === '\r' ? '\r\n' : '\n';
}

/** In-memory text is always LF; the disk convention is re-applied on save. */
function toLf(text: string): string {
  return text.replace(/\r\n/g, '\n');
}

/** Rewrites every newline to the tab's on-disk convention. */
function applyLineEnding(text: string, ending: '\n' | '\r\n'): string {
  const normalized = text.replace(/\r\n/g, '\n');
  return ending === '\r\n' ? normalized.replace(/\n/g, '\r\n') : normalized;
}

/** Serializes a tab's current editor state back to its on-disk text form. */
export function tabToText(tab: DocumentTab): string {
  if (tab.kind === 'diff') return '';
  if (tab.kind === 'text') return applyLineEnding(tab.sourceText, tab.lineEnding);
  if (tab.sourceMode) return applyLineEnding(tab.sourceText, tab.lineEnding);
  return applyLineEnding(
    serializeMarkdown(tab.doc, { frontMatter: tab.frontMatter }),
    tab.lineEnding,
  );
}

/** Collects repo-relative image paths still held in an open markdown tab. */
function collectImageRefsFromTab(tab: DocumentTab, into: Set<string>): void {
  const addSrc = (src: string) => {
    if (!src || /^(https?:|data:|blob:)/i.test(src)) return;
    into.add(toRepoRelative(tab.path, src));
  };

  const walk = (nodes: unknown): void => {
    if (!Array.isArray(nodes)) return;
    for (const node of nodes) {
      if (!node || typeof node !== 'object') continue;
      const n = node as { type?: string; attrs?: { src?: unknown }; content?: unknown };
      if (n.type === 'image') addSrc(String(n.attrs?.src ?? ''));
      walk(n.content);
    }
  };

  if (tab.sourceMode) {
    // Source mode: doc may be stale; scrape Markdown image targets.
    const text = tab.sourceText;
    const re = /!\[[^\]]*]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
    let match: RegExpExecArray | null;
    while ((match = re.exec(text)) !== null) {
      addSrc(match[1]);
    }
    return;
  }
  walk(tab.doc?.content);
}

/** Tab identity for a diff view: one tab per file per commit. */
function diffTabPath(info: DiffTabInfo): string {
  return `diff:${info.commitId ?? 'worktree'}:${info.filePath}`;
}

function newTabId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `tab-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function blankTab(partial: Partial<DocumentTab> & Pick<DocumentTab, 'path' | 'title' | 'kind'>): DocumentTab {
  return {
    tabId: newTabId(),
    doc: emptyDoc(),
    frontMatter: null,
    savedContent: '',
    lineEnding: '\n',
    diskModifiedAt: null,
    dirty: false,
    saving: false,
    saveError: null,
    externalConflict: false,
    hasUnsupportedContent: false,
    sourceMode: false,
    sourceText: '',
    diff: null,
    ...partial,
  };
}

/** Compare serialized content against savedContent without blocking the keystroke. */
function scheduleDirtyReconcile(path: string, get: () => DocumentStore, set: (partial: Partial<DocumentStore>) => void) {
  const previous = dirtyTimers.get(path);
  if (previous) window.clearTimeout(previous);
  const timer = window.setTimeout(() => {
    dirtyTimers.delete(path);
    const tab = get().tabs.find((t) => t.path === path);
    if (!tab || (tab.kind !== 'markdown' && tab.kind !== 'text')) return;
    const content = tabToText(tab);
    const dirty = content !== tab.savedContent;
    if (tab.dirty === dirty) return;
    set({
      tabs: get().tabs.map((t) => (t.path === path ? { ...t, dirty } : t)),
    });
  }, 280);
  dirtyTimers.set(path, timer);
}

/** Same 1s tolerance as the backend `ensure_unchanged`. */
function mtimeMatches(expected: number | null, actual: number | null): boolean {
  if (expected == null || actual == null) return false;
  return Math.abs(actual - expected) <= 1000;
}

export const useDocumentStore = create<DocumentStore>((set, get) => ({
  tabs: [],
  activePath: null,
  loading: false,
  workspaceGeneration: 0,

  openDocument: async (path) => {
    const existing = get().tabs.find((t) => t.path === path);
    if (existing) {
      set({ activePath: path });
      return;
    }

    const inFlight = openingDocuments.get(path);
    if (inFlight) {
      // The previous read may have been discarded because the workspace
      // changed (or it failed). Wait for it, then retry under the current
      // generation instead of leaving the user with no tab.
      try {
        await inFlight;
      } catch {
        // Fall through to the retry; the retry owns error reporting.
      }
      const tab = get().tabs.find((t) => t.path === path);
      if (tab) {
        set({ activePath: path });
        return;
      }
      return get().openDocument(path);
    }

    const generation = get().workspaceGeneration;
    const task = (async () => {
      const kind = fileKind(path);

      // Preview-only files carry no editable content; the viewer loads them
      // directly from disk.
      if (kind !== 'markdown' && kind !== 'text') {
        const tab = blankTab({ path, title: titleOf(path), kind });
        set({ tabs: [...get().tabs, tab], activePath: path });
        return;
      }

      set({ loading: true });
      try {
        const file =
          kind === 'markdown' ? await api.markdownRead(path) : await api.textRead(path);

        // The workspace was closed/replaced while this read was in flight.
        // Never append a file from the previous repository to the new one.
        if (get().workspaceGeneration !== generation) return;

        if (kind === 'text') {
          const tab = blankTab({
            path,
            title: titleOf(path),
            kind,
            savedContent: file.content,
            lineEnding: detectLineEnding(file.content),
            diskModifiedAt: file.modifiedAt,
            sourceText: toLf(file.content),
          });
          set({ tabs: [...get().tabs, tab], activePath: path, loading: false });
          return;
        }

        const parsed = parseMarkdown(file.content);
        const tab = blankTab({
          path,
          title: titleOf(path),
          kind,
          doc: parsed.doc,
          frontMatter: parsed.frontMatter,
          savedContent: file.content,
          lineEnding: detectLineEnding(file.content),
          diskModifiedAt: file.modifiedAt,
          hasUnsupportedContent: parsed.hasUnsupportedContent,
          sourceText: toLf(file.content),
        });
        set({ tabs: [...get().tabs, tab], activePath: path, loading: false });
      } catch (error) {
        // A stale read from a closed workspace should not surface an error in
        // the new one, and must not clear the new workspace's loading state.
        if (get().workspaceGeneration !== generation) return;
        set({ loading: false });
        throw error;
      }
    })();

    openingDocuments.set(path, task);
    try {
      await task;
    } finally {
      if (openingDocuments.get(path) === task) openingDocuments.delete(path);
    }
  },

  openDiff: (info) => {
    const path = diffTabPath(info);
    const existing = get().tabs.find((t) => t.path === path);
    if (existing) {
      set({ activePath: path });
      return;
    }
    const name = titleOf(info.filePath);
    const tab = blankTab({
      path,
      title: info.commitLabel ? `${name} (${info.commitLabel})` : `${name} (差异)`,
      kind: 'diff',
      diff: info,
    });
    set({ tabs: [...get().tabs, tab], activePath: path });
  },

  closeDocument: async (path) => {
    const tab = get().tabs.find((t) => t.path === path);
    if (!tab) return true;

    if (tab.dirty) {
      // Three-way close: save, discard, or stay.
      const choice = await api.dialogConfirm(
        '未保存的修改',
        `「${tab.title}」有未保存的修改。\n\n确定 = 保存并关闭\n取消 = 留在编辑器\n\n（若要丢弃修改，请先取消，再在提示中选择丢弃）`,
      );
      if (!choice) {
        const discard = await api.dialogConfirm(
          '丢弃修改？',
          `不保存「${tab.title}」的修改并关闭吗？`,
        );
        if (!discard) return false;
      } else {
        try {
          await get().saveDocument(path);
        } catch {
          return false;
        }
      }
    }

    const tabs = get().tabs.filter((t) => t.path !== path);
    let activePath = get().activePath;
    if (activePath === path) {
      activePath = tabs.length > 0 ? tabs[tabs.length - 1].path : null;
    }
    set({ tabs, activePath });
    return true;
  },

  setActive: (path) => set({ activePath: path }),

  updateDoc: (path, doc) => {
    set({
      tabs: get().tabs.map((tab) => {
        if (tab.path !== path) return tab;
        // Mark dirty immediately without serializing the whole document on
        // every keystroke; a short debounce reconciles against savedContent.
        // Clear saveError so a later edit re-arms autosave (App watches this).
        return { ...tab, doc, dirty: true, saveError: null };
      }),
    });
    scheduleDirtyReconcile(path, get, set);
  },

  updateSource: (path, source) => {
    set({
      tabs: get().tabs.map((tab) => {
        if (tab.path !== path) return tab;
        return {
          ...tab,
          sourceText: source,
          dirty: applyLineEnding(source, tab.lineEnding) !== tab.savedContent,
          saveError: null,
        };
      }),
    });
  },

  updateFrontMatter: (path, frontMatter) => {
    set({
      tabs: get().tabs.map((tab) => {
        if (tab.path !== path || tab.kind !== 'markdown') return tab;
        return { ...tab, frontMatter, dirty: true, saveError: null };
      }),
    });
    scheduleDirtyReconcile(path, get, set);
  },

  toggleSourceMode: (path) => {
    set({
      tabs: get().tabs.map((tab) => {
        if (tab.path !== path || tab.kind !== 'markdown') return tab;
        if (!tab.sourceMode) {
          // Entering source mode: render the current editor state as Markdown.
          // Stored text stays LF; `tabToText` restores the file's line ending.
          const sourceText = serializeMarkdown(tab.doc, { frontMatter: tab.frontMatter });
          return {
            ...tab,
            sourceMode: true,
            sourceText,
            dirty: applyLineEnding(sourceText, tab.lineEnding) !== tab.savedContent,
          };
        }
        // Leaving source mode: re-parse the edited Markdown into the editor.
        const parsed = parseMarkdown(tab.sourceText);
        return {
          ...tab,
          sourceMode: false,
          doc: parsed.doc,
          frontMatter: parsed.frontMatter,
          hasUnsupportedContent: parsed.hasUnsupportedContent,
          dirty: applyLineEnding(tab.sourceText, tab.lineEnding) !== tab.savedContent,
        };
      }),
    });
  },

  saveDocument: (path, options) => {
    const existing = inFlightSaves.get(path);
    if (existing) {
      // Wait for the running flush instead of returning early. If the user
      // typed after that flush captured its snapshot, run one more flush so
      // callers (including window close) only resolve once content is on disk.
      return existing.then(() => {
        const tab = get().tabs.find((t) => t.path === path);
        return tab?.dirty ? get().saveDocument(path, options) : Promise.resolve();
      });
    }

    const force = options?.force === true;

    const task = (async () => {
      const initial = get().tabs.find((t) => t.path === path);
      // Preview-only tabs are never written back.
      if (!initial || (initial.kind !== 'markdown' && initial.kind !== 'text')) return;

      // Optimistic image pastes still use blob: URLs until disk write finishes.
      // Serializing now would silently drop them from the Markdown file.
      if (initial.kind === 'markdown' && hasPendingImages(path)) {
        await waitForPendingImages(path);
      }

      // Loop so edits made *during* a write are flushed too. Clearing `dirty`
      // based on the text that was actually written (not blindly) is what
      // prevents the old "saved an older snapshot" race.
      for (;;) {
        const tab = get().tabs.find((t) => t.path === path);
        if (!tab || (tab.kind !== 'markdown' && tab.kind !== 'text')) return;

        if (tab.kind === 'markdown' && hasTransientImageSrcs(tab.doc)) {
          throw new Error('图片仍在写入磁盘，请稍后再保存');
        }

        const content = tabToText(tab);
        if (content === tab.savedContent && !tab.externalConflict) {
          set({
            tabs: get().tabs.map((t) =>
              t.path === path
                ? { ...t, dirty: false, saveError: null, externalConflict: false }
                : t,
            ),
          });
          return;
        }

        set({
          tabs: get().tabs.map((t) => (t.path === path ? { ...t, saving: true } : t)),
        });

        try {
          // `force` skips the mtime CAS so the user can overwrite after an
          // external-change banner. Normal saves keep the safety check.
          const expected = force ? null : tab.diskModifiedAt;
          const nextModifiedAt =
            tab.kind === 'markdown'
              ? await api.markdownWrite(path, content, expected)
              : await api.textWrite(path, content, expected);

          set({
            tabs: get().tabs.map((current) => {
              if (current.path !== path) return current;
              // Edits typed while the write was in flight mean the file still
              // differs from what is now on disk.
              const stillDirty = tabToText(current) !== content;
              return {
                ...current,
                saving: false,
                dirty: stillDirty,
                savedContent: content,
                saveError: null,
                externalConflict: false,
                diskModifiedAt: nextModifiedAt ?? current.diskModifiedAt,
              };
            }),
          });
        } catch (error) {
          // Keep the in-memory content; surface the failure instead of losing data.
          set({
            tabs: get().tabs.map((t) =>
              t.path === path
                ? { ...t, saving: false, saveError: (error as Error).message }
                : t,
            ),
          });
          throw error;
        }

        const after = get().tabs.find((t) => t.path === path);
        if (!after || !after.dirty) return;
      }
    })();

    inFlightSaves.set(path, task);
    // `finally` runs before any awaiting caller resumes, so a later save call
    // starts a fresh flush rather than reusing a settled promise.
    void task
      .finally(() => {
        if (inFlightSaves.get(path) === task) inFlightSaves.delete(path);
      })
      .catch(() => undefined);
    return task;
  },

  saveAll: async () => {
    const dirty = get().tabs.filter((t) => t.dirty);
    const failures: string[] = [];
    // Attempt every tab so one failure does not block the others.
    for (const tab of dirty) {
      try {
        await get().saveDocument(tab.path);
      } catch (error) {
        failures.push(`${tab.title}: ${(error as Error).message}`);
      }
    }
    if (failures.length > 0) {
      throw new Error(failures.join('；'));
    }
  },

  hasUnsavedChanges: () => get().tabs.some((t) => t.dirty),

  renameTab: (from, to) => {
    const prefix = `${from}/`;
    const remapPath = (path: string): string => {
      if (path === from) return to;
      if (path.startsWith(prefix)) return `${to}/${path.slice(prefix.length)}`;
      return path;
    };

    // Keep in-flight save / dirty timers / pending image uploads on the new path.
    remapPendingImages(from, to);
    for (const [path, task] of [...inFlightSaves.entries()]) {
      const next = remapPath(path);
      if (next !== path) {
        inFlightSaves.delete(path);
        inFlightSaves.set(next, task);
      }
    }
    for (const [path, timer] of [...dirtyTimers.entries()]) {
      const next = remapPath(path);
      if (next !== path) {
        dirtyTimers.delete(path);
        dirtyTimers.set(next, timer);
      }
    }

    set({
      tabs: get().tabs.map((tab) => {
        // Renaming a folder must move the tabs underneath it too, otherwise a
        // later save would recreate the old path on disk. `tabId` stays put so
        // the editor instance (and its undo stack) is not remounted.
        if (tab.path === from) {
          return { ...tab, path: to, title: titleOf(to), kind: fileKind(to) };
        }
        if (tab.path.startsWith(prefix)) {
          const nextPath = `${to}/${tab.path.slice(prefix.length)}`;
          return { ...tab, path: nextPath, title: titleOf(nextPath), kind: fileKind(nextPath) };
        }
        return tab;
      }),
      activePath: (() => {
        const current = get().activePath;
        if (!current) return current;
        return remapPath(current);
      })(),
    });
  },

  /** Drops tabs whose files were deleted or moved outside the app. */
  dropTabsUnder: (path: string) => {
    const prefix = `${path}/`;
    const remaining = get().tabs.filter(
      (tab) => tab.path !== path && !tab.path.startsWith(prefix),
    );
    if (remaining.length === get().tabs.length) return;
    let activePath = get().activePath;
    if (activePath && !remaining.some((t) => t.path === activePath)) {
      activePath = remaining.length > 0 ? remaining[remaining.length - 1].path : null;
    }
    set({ tabs: remaining, activePath });
  },

  reloadDocument: async (path) => {
    const tab = get().tabs.find((t) => t.path === path);
    if (!tab) return;
    if (tab.kind !== 'markdown' && tab.kind !== 'text') return;

    try {
      const file =
        tab.kind === 'markdown' ? await api.markdownRead(path) : await api.textRead(path);

      if (tab.kind === 'text') {
        set({
          tabs: get().tabs.map((t) =>
            t.path === path
              ? {
                  ...t,
                  sourceText: toLf(file.content),
                  savedContent: file.content,
                  lineEnding: detectLineEnding(file.content),
                  diskModifiedAt: file.modifiedAt,
                  dirty: false,
                  saveError: null,
                  externalConflict: false,
                }
              : t,
          ),
        });
        return;
      }

      const parsed = parseMarkdown(file.content);
      set({
        tabs: get().tabs.map((t) =>
          t.path === path
            ? {
                ...t,
                doc: parsed.doc,
                frontMatter: parsed.frontMatter,
                sourceText: toLf(file.content),
                savedContent: file.content,
                lineEnding: detectLineEnding(file.content),
                diskModifiedAt: file.modifiedAt,
                dirty: false,
                saveError: null,
                externalConflict: false,
                hasUnsupportedContent: parsed.hasUnsupportedContent,
              }
            : t,
        ),
      });
    } catch (error) {
      // The file may have been deleted or renamed on disk; leave the tab as is
      // so the user does not lose unsaved text — but block autosave so we do
      // not recreate a discarded/aborted path with stale memory.
      set({
        tabs: get().tabs.map((t) =>
          t.path === path
            ? {
                ...t,
                externalConflict: true,
                saveError: (error as Error).message || '无法从磁盘重新加载',
              }
            : t,
        ),
      });
    }
  },

  reloadAllClean: async () => {
    // Only tabs without local edits are reloaded: pulling must never discard
    // work the user has not saved.
    const clean = get().tabs.filter(
      (t) => !t.dirty && (t.kind === 'markdown' || t.kind === 'text'),
    );
    for (const tab of clean) {
      await get().reloadDocument(tab.path);
    }
  },

  markDirtyAsExternalConflict: () => {
    set({
      tabs: get().tabs.map((t) =>
        t.dirty && (t.kind === 'markdown' || t.kind === 'text')
          ? { ...t, externalConflict: true }
          : t,
      ),
    });
  },

  openTabImageRefs: (exceptPath) => {
    const refs = new Set<string>();
    for (const tab of get().tabs) {
      if (tab.kind !== 'markdown') continue;
      if (exceptPath && tab.path === exceptPath) continue;
      collectImageRefsFromTab(tab, refs);
    }
    return [...refs];
  },

  handleExternalPaths: async (paths) => {
    if (paths.length === 0) return;
    const normalized = new Set(paths.map((p) => p.replace(/\\/g, '/')));
    const open = get().tabs.filter((t) => t.kind === 'markdown' || t.kind === 'text');

    for (const tab of open) {
      if (!normalized.has(tab.path)) continue;

      let actual: number | null = null;
      try {
        actual = await api.workspaceFileMtime(tab.path);
      } catch {
        continue;
      }

      // Our own atomic save updates diskModifiedAt; ignore the echo.
      if (mtimeMatches(tab.diskModifiedAt, actual)) continue;

      if (!tab.dirty) {
        await get().reloadDocument(tab.path);
        continue;
      }

      set({
        tabs: get().tabs.map((t) =>
          t.path === tab.path ? { ...t, externalConflict: true } : t,
        ),
      });
    }
  },

  clearExternalConflict: (path) => {
    set({
      tabs: get().tabs.map((t) =>
        t.path === path ? { ...t, externalConflict: false } : t,
      ),
    });
  },

  closeAll: () =>
    set((state) => ({
      tabs: [],
      activePath: null,
      loading: false,
      // Invalidate reads that started in the old workspace.
      workspaceGeneration: state.workspaceGeneration + 1,
    })),
}));

/** Creates an empty in-memory document (used for new files). */
export function createEmptyTab(path: string): DocumentTab {
  return blankTab({
    path,
    title: titleOf(path),
    kind: fileKind(path),
  });
}
