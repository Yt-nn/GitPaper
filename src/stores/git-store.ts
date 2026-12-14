import { create } from 'zustand';
import type { CommitRequest, GitStatus, PublishResult } from '../types';
import { CommandError } from '../services/api';
import * as api from '../services/api';
import { useAppStore } from './app-store';
import { loadIgnoredReviewKeys } from '../utils/review-ignore';

export type PublishPhase =
  | 'idle'
  | 'reviewing'
  | 'publishing'
  | 'behind'
  | 'diverged'
  | 'conflict'
  | 'error';

interface GitStore {
  status: GitStatus | null;
  loading: boolean;
  busy: boolean;
  busyLabel: string | null;
  lastError: string | null;
  phase: PublishPhase;
  lastPublish: PublishResult | null;

  refresh: () => Promise<void>;
  setBusy: (busy: boolean, label?: string | null) => void;
  setError: (message: string | null) => void;
  setPhase: (phase: PublishPhase) => void;
  /** Saves are expected to be flushed by the caller before invoking publish. */
  publish: (request: CommitRequest) => Promise<PublishResult>;
  reset: () => void;
}

function phaseFromStatus(status: GitStatus | null): PublishPhase {
  if (!status) return 'idle';
  if (status.hasConflicts || status.state === 'conflict') return 'conflict';
  if (status.state === 'diverged') return 'diverged';
  if (status.state === 'behind') return 'behind';
  if (status.files.length > 0 || status.ahead > 0) return 'reviewing';
  return 'idle';
}

export const useGitStore = create<GitStore>((set, get) => ({
  status: null,
  loading: false,
  busy: false,
  busyLabel: null,
  lastError: null,
  phase: 'idle',
  lastPublish: null,

  refresh: async () => {
    set({ loading: true });
    try {
      const status = await api.gitStatus();
      set({
        status,
        loading: false,
        lastError: null,
        phase: get().phase === 'publishing' ? 'publishing' : phaseFromStatus(status),
      });
    } catch (error) {
      set({
        loading: false,
        lastError: (error as Error).message,
        phase: 'error',
      });
    }
  },

  setBusy: (busy, label = null) => set({ busy, busyLabel: busy ? label : null }),
  setError: (message) => set({ lastError: message }),
  setPhase: (phase) => set({ phase }),

  publish: async (request) => {
    set({ busy: true, busyLabel: '正在发布…', phase: 'publishing', lastError: null });
    try {
      // The review panel stores dismissed false positives per workspace; the
      // backend re-runs its gate, so the same keys must travel with the request.
      const root = useAppStore.getState().workspace?.root ?? null;
      const ignoredReviewKeys = [...(await loadIgnoredReviewKeys(root))];
      const result = await api.gitPublish({ ...request, ignoredReviewKeys });
      const status = await api.gitStatus().catch(() => get().status);
      set({
        busy: false,
        busyLabel: null,
        lastPublish: result,
        status,
        phase: phaseFromStatus(status),
      });
      return result;
    } catch (error) {
      const code = error instanceof CommandError ? error.code : '';
      const phase: PublishPhase =
        code === 'BEHIND'
          ? 'behind'
          : code === 'DIVERGED'
            ? 'diverged'
            : code === 'CONFLICT'
              ? 'conflict'
              : code === 'COMMIT_BLOCKED'
                ? 'reviewing'
                : 'error';
      set({
        busy: false,
        busyLabel: null,
        lastError: (error as Error).message,
        phase,
      });
      throw error;
    }
  },

  reset: () =>
    set({
      status: null,
      loading: false,
      busy: false,
      busyLabel: null,
      lastError: null,
      phase: 'idle',
      lastPublish: null,
    }),
}));
