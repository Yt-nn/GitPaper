import type { ReviewIssue } from '../types';
import * as api from '../services/api';

/**
 * Stable identity for an issue across line shifts.
 *
 * The backend uses the same `kind:path:message` formula when it filters the
 * publish gate, so an issue ignored in the panel is also ignored by the
 * backend. Line numbers are deliberately excluded: editing above a line must
 * not resurrect a false positive the user already judged.
 */
export function reviewIssueKey(issue: ReviewIssue): string {
  return `${issue.kind}:${issue.path}:${issue.message}:${issue.detail ?? ''}`;
}

/** In-memory mirror so the publish gate can read keys without waiting. */
const cache = new Map<string, Set<string>>();

function legacyKey(root: string): string {
  return `gitpaper.review-ignored.${root}`;
}

/**
 * Loads ignored checks from the application config. Falls back to the old
 * localStorage entry once, then clears it so a later config write wins.
 */
export async function loadIgnoredReviewKeys(root: string | null): Promise<Set<string>> {
  if (!root) return new Set();
  const cached = cache.get(root);
  if (cached) return new Set(cached);

  let keys: string[] = [];
  try {
    keys = await api.reviewIgnoredLoad(root);
  } catch {
    keys = [];
  }

  if (keys.length === 0) {
    try {
      const raw = window.localStorage.getItem(legacyKey(root));
      if (raw) {
        const parsed: unknown = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          keys = parsed.filter((item): item is string => typeof item === 'string');
          if (keys.length > 0) void api.reviewIgnoredSave(root, keys).catch(() => undefined);
        }
      }
      window.localStorage.removeItem(legacyKey(root));
    } catch {
      // A corrupt legacy entry must not break the panel.
    }
  }

  const set = new Set(keys);
  cache.set(root, set);
  return new Set(set);
}

export async function saveIgnoredReviewKeys(
  root: string,
  keys: Set<string>,
): Promise<void> {
  cache.set(root, new Set(keys));
  try {
    await api.reviewIgnoredSave(root, [...keys]);
  } catch {
    // Best effort: the in-memory set still filters this session.
  }
}
