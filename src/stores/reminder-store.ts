import { create } from 'zustand';
import type { ReminderView } from '../types';
import * as api from '../services/api';

interface ReminderStore {
  items: ReminderView[];
  loading: boolean;
  loaded: boolean;
  /** Re-reads the queue from the backend. Safe for event-driven refreshes. */
  refresh: () => Promise<void>;
  /** Rebuilds the queue from the current Markdown index. */
  rescan: () => Promise<void>;
  snooze: (id: string, minutes: number) => Promise<void>;
  dismiss: (id: string) => Promise<void>;
  /** Undoes an ignore or snooze and returns the reminder to the inbox. */
  restore: (id: string) => Promise<void>;
  reset: () => void;
}

export const useReminderStore = create<ReminderStore>((set) => ({
  items: [],
  loading: false,
  loaded: false,

  refresh: async () => {
    const items = await api.remindersList();
    set({ items, loaded: true });
  },

  rescan: async () => {
    set({ loading: true });
    try {
      const items = await api.remindersRefresh();
      set({ items, loaded: true });
    } finally {
      set({ loading: false });
    }
  },

  snooze: async (id, minutes) => {
    const items = await api.reminderSnooze(id, minutes);
    set({ items });
  },

  dismiss: async (id) => {
    const items = await api.reminderDismiss(id);
    set({ items });
  },

  restore: async (id) => {
    const items = await api.reminderRestore(id);
    set({ items });
  },

  reset: () => set({ items: [], loading: false, loaded: false }),
}));
