import { create } from 'zustand';
import type {
  AppSettings,
  AuthState,
  ProviderId,
  RecentWorkspace,
  WorkspaceInfo,
} from '../types';
import * as api from '../services/api';

export type ThemeMode = 'light' | 'dark' | 'system';

const emptyAuth: AuthState = {
  authenticated: false,
  activeProvider: null,
  account: null,
  accounts: [],
  offline: false,
  error: null,
};

interface AppStore {
  // Auth
  auth: AuthState;
  authLoading: boolean;
  refreshAuth: () => Promise<AuthState>;
  setActiveProvider: (provider: ProviderId) => Promise<void>;
  logout: (provider?: ProviderId, login?: string) => Promise<void>;

  // Workspace
  workspace: WorkspaceInfo | null;
  recentWorkspaces: RecentWorkspace[];
  openWorkspace: (path: string) => Promise<void>;
  /** Adopts a workspace the backend already opened (e.g. after a clone). */
  setWorkspace: (workspace: WorkspaceInfo) => void;
  closeWorkspace: () => Promise<void>;
  refreshRecent: () => Promise<void>;

  // Settings
  settings: AppSettings;
  loadSettings: () => Promise<void>;
  /** Persists a settings patch; resolves false and reverts when saving fails. */
  updateSettings: (patch: Partial<AppSettings>) => Promise<boolean>;

  // UI
  sidebarWidth: number;
  setSidebarWidth: (width: number) => void;
  sidebarCollapsed: boolean;
  toggleSidebar: () => void;
  showAllFiles: boolean;
  setShowAllFiles: (value: boolean) => void;
  /** Markdown outline panel beside the editor. */
  outlineVisible: boolean;
  toggleOutline: () => void;

  // Toasts
  toasts: Toast[];
  pushToast: (toast: Omit<Toast, 'id'>) => void;
  dismissToast: (id: number) => void;
}

export interface Toast {
  id: number;
  kind: 'info' | 'success' | 'error';
  message: string;
}

let toastId = 0;

/**
 * Serializes settings writes. `settings_save` stores the whole object, so two
 * overlapping writes (session-tab persistence + a theme toggle, for example)
 * could otherwise land out of order and drop one of the changes.
 */
let settingsSaveChain: Promise<unknown> = Promise.resolve();

const defaultSettings: AppSettings = {
  theme: 'system',
  showAllFiles: false,
  autoSaveDelayMs: 500,
  lastWorkspace: null,
  editorMaxWidth: 760,
  editorFontSize: 16,
  editorSpellCheck: false,
  focusMode: false,
  closeToTray: true,
  editorLayout: 'tech',
  assetPlacement: 'repo',
  sessionTabs: {},
  recentDocuments: [],
  aiEnabled: false,
  aiProfiles: [],
  aiActiveProfile: null,
  aiActiveModel: null,
};

export const useAppStore = create<AppStore>((set, get) => ({
  auth: emptyAuth,
  authLoading: true,
  refreshAuth: async () => {
    try {
      // Cached accounts render immediately; validation happens in the
      // background so a slow network never blocks startup.
      const cached = await api.authState();
      set({ auth: cached, authLoading: false });
      void api
        .authValidate()
        .then((auth) => set({ auth }))
        .catch(() => {
          const current = get().auth;
          set({ auth: { ...current, offline: true } });
        });
      return cached;
    } catch {
      set({ auth: emptyAuth, authLoading: false });
      return emptyAuth;
    }
  },
  setActiveProvider: async (provider) => {
    try {
      const auth = await api.authSetActiveProvider(provider);
      set({ auth });
    } catch (error) {
      get().pushToast({ kind: 'error', message: (error as Error).message });
    }
  },
  logout: async (provider, login) => {
    const auth = await api.authLogout(provider, login);
    set({ auth });
    get().pushToast({ kind: 'info', message: '已断开连接' });
  },

  workspace: null,
  recentWorkspaces: [],
  openWorkspace: async (path) => {
    const workspace = await api.workspaceOpen(path);
    set({ workspace });
    await get().refreshRecent();
  },
  setWorkspace: (workspace) => {
    set({ workspace });
    void get().refreshRecent();
  },
  closeWorkspace: async () => {
    await api.workspaceClose();
    set({ workspace: null });
  },
  refreshRecent: async () => {
    try {
      const recentWorkspaces = await api.recentWorkspacesList();
      set({ recentWorkspaces });
    } catch {
      // Non-fatal: recent list is a convenience only.
    }
  },

  settings: defaultSettings,
  loadSettings: async () => {
    try {
      const settings = { ...defaultSettings, ...(await api.settingsGet()) };
      set({ settings, showAllFiles: settings.showAllFiles });
    } catch {
      set({ settings: defaultSettings });
    }
  },
  updateSettings: async (patch) => {
    const previous = get().settings;
    const next = { ...previous, ...patch };
    set({ settings: next });
    if (patch.showAllFiles !== undefined) set({ showAllFiles: patch.showAllFiles });

    const task = settingsSaveChain.catch(() => undefined).then(async () => {
      try {
        await api.settingsSave(next);
        return true;
      } catch (error) {
        // Revert only when this snapshot is still the current UI state; a
        // newer patch may already have replaced it.
        if (get().settings === next) {
          set({ settings: previous, showAllFiles: previous.showAllFiles });
        }
        get().pushToast({
          kind: 'error',
          message: `保存设置失败：${(error as Error).message}`,
        });
        return false;
      }
    });
    settingsSaveChain = task;
    return task;
  },

  sidebarWidth: 260,
  setSidebarWidth: (width) => set({ sidebarWidth: Math.min(480, Math.max(180, width)) }),
  sidebarCollapsed: false,
  toggleSidebar: () => set({ sidebarCollapsed: !get().sidebarCollapsed }),
  showAllFiles: false,
  setShowAllFiles: (value) => {
    set({ showAllFiles: value });
    void get().updateSettings({ showAllFiles: value });
  },
  outlineVisible: true,
  toggleOutline: () => set({ outlineVisible: !get().outlineVisible }),

  toasts: [],
  pushToast: (toast) => {
    const id = ++toastId;
    set({ toasts: [...get().toasts, { ...toast, id }] });
    window.setTimeout(() => get().dismissToast(id), toast.kind === 'error' ? 7000 : 3500);
  },
  dismissToast: (id) => set({ toasts: get().toasts.filter((t) => t.id !== id) }),
}));
