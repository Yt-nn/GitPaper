import { create } from 'zustand';
import type { AiConfigState, AiFormatInfo, AiProfile, AiScene } from '../types';
import * as api from '../services/api';

/** A generated result waiting for the user to accept or discard it. */
export interface AiSuggestion {
  id: string;
  scene: AiScene;
  /** Text the suggestion replaces (empty for insert-style scenes). */
  original: string;
  /** Streamed result so far. */
  text: string;
  /** True while tokens are still arriving. */
  streaming: boolean;
  error: string | null;
  /** Editor range the result applies to, captured when the request started. */
  from: number;
  to: number;
  /**
   * Top-level block indices covered by the selection, when it covered whole
   * blocks. Replacing by block index keeps list and heading structure intact.
   */
  blockRange: { startIndex: number; endIndex: number } | null;
  /**
   * Collapsed-caret continuation. Rendered as ghost text, not the comparison
   * panel. Tab accepts it, Escape drops it.
   */
  ghost: boolean;
  /** Tab that started the request, so other open editors ignore it. */
  ownerPath: string | null;
  /**
   * Serialized document at request time. Accepting a suggestion after further
   * edits would replace the wrong range, so the apply step refuses when this
   * no longer matches.
   */
  documentSignature: string;
}

interface AiStore {
  config: AiConfigState | null;
  formats: AiFormatInfo[];
  /** The suggestion currently shown in the preview dialog. */
  suggestion: AiSuggestion | null;
  /** Request id of the in-flight generation, if any. */
  activeRequestId: string | null;

  loadConfig: () => Promise<void>;
  loadFormats: () => Promise<void>;
  saveProfile: (profile: AiProfile) => Promise<boolean>;
  deleteProfile: (profileId: string) => Promise<void>;
  setActive: (profileId: string, model?: string | null) => Promise<void>;
  setKey: (profileId: string, key: string) => Promise<boolean>;
  clearKey: (profileId: string) => Promise<void>;
  listModels: (profileId: string) => Promise<string[]>;
  testProfile: (profileId: string) => Promise<string>;

  /** Starts a selection action; resolves when the stream ends. */
  runSelection: (params: {
    scene: AiScene;
    selection: string;
    contextBefore: string;
    contextAfter: string;
    documentTitle: string;
    headings: string[];
    from: number;
    to: number;
    instruction?: string;
    blockRange?: { startIndex: number; endIndex: number } | null;
    ghost?: boolean;
    ownerPath?: string | null;
    documentSignature?: string;
  }) => Promise<void>;
  cancel: () => Promise<void>;
  dismiss: () => void;
}

let suggestionSeq = 0;

function newRequestId(): string {
  suggestionSeq += 1;
  return `ai-${Date.now()}-${suggestionSeq}`;
}

export const useAiStore = create<AiStore>((set, get) => ({
  config: null,
  formats: [],
  suggestion: null,
  activeRequestId: null,

  loadConfig: async () => {
    try {
      set({ config: await api.aiConfig() });
    } catch {
      // A missing config only disables the AI entry points; it must not break
      // the rest of the app.
      set({ config: null });
    }
  },

  loadFormats: async () => {
    try {
      set({ formats: await api.aiFormats() });
    } catch {
      set({ formats: [] });
    }
  },

  saveProfile: async (profile) => {
    try {
      set({ config: await api.aiProfileSave(profile) });
      return true;
    } catch {
      return false;
    }
  },

  deleteProfile: async (profileId) => {
    try {
      set({ config: await api.aiProfileDelete(profileId) });
    } catch {
      // Nothing to recover: the profile simply stays.
    }
  },

  setActive: async (profileId, model) => {
    try {
      set({ config: await api.aiSetActive(profileId, model) });
    } catch {
      // Keep the previous selection rather than showing a state the backend
      // did not accept.
    }
  },

  setKey: async (profileId, key) => {
    try {
      set({ config: await api.aiSetKey(profileId, key) });
      return true;
    } catch {
      return false;
    }
  },

  clearKey: async (profileId) => {
    try {
      set({ config: await api.aiClearKey(profileId) });
    } catch {
      // The key simply stays stored.
    }
  },

  listModels: async (profileId) => api.aiListModels(profileId),

  testProfile: async (profileId) => api.aiTestProfile(profileId),

  runSelection: async (params) => {
    const requestId = newRequestId();
    const suggestion: AiSuggestion = {
      id: requestId,
      scene: params.scene,
      original: params.selection,
      text: '',
      streaming: true,
      error: null,
      from: params.from,
      to: params.to,
      blockRange: params.blockRange ?? null,
      ghost: params.ghost ?? false,
      ownerPath: params.ownerPath ?? null,
      documentSignature: params.documentSignature ?? '',
    };
    set({ suggestion, activeRequestId: requestId });

    const patch = (update: (current: AiSuggestion) => AiSuggestion) => {
      const current = get().suggestion;
      // A newer request may have replaced this one; ignore stale chunks.
      if (!current || current.id !== requestId) return;
      set({ suggestion: update(current) });
    };

    try {
      await api.aiSelectionStream(
        {
          requestId,
          scene: params.scene,
          selection: params.selection,
          contextBefore: params.contextBefore,
          contextAfter: params.contextAfter,
          documentTitle: params.documentTitle,
          headings: params.headings,
          instruction: params.instruction ?? null,
        },
        (event) => {
          if (event.type === 'delta') {
            patch((current) => ({ ...current, text: current.text + event.text }));
          } else if (event.type === 'error') {
            patch((current) => ({
              ...current,
              streaming: false,
              error: event.message,
            }));
          } else {
            patch((current) => ({ ...current, streaming: false }));
          }
        },
      );
      patch((current) => ({ ...current, streaming: false }));
    } catch (error) {
      const message = (error as Error).message;
      // Cancellation is a user action, not a failure worth showing in red.
      const cancelled = (error as { code?: string }).code === 'AI_CANCELLED';
      patch((current) => ({
        ...current,
        streaming: false,
        error: cancelled ? null : message,
      }));
    } finally {
      if (get().activeRequestId === requestId) set({ activeRequestId: null });
    }
  },

  cancel: async () => {
    const requestId = get().activeRequestId;
    if (!requestId) return;
    try {
      await api.aiCancel(requestId);
    } catch {
      // The request may have finished between the click and the call.
    }
  },

  dismiss: () => set({ suggestion: null }),
}));

/** The profile currently selected for requests, if any. */
export function activeProfile(config: AiConfigState | null) {
  if (!config?.activeProfileId) return null;
  return config.profiles.find((p) => p.id === config.activeProfileId) ?? null;
}
