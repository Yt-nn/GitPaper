/**
 * Tracks in-flight optimistic image uploads per document path.
 *
 * Autosave / manual save must wait (or refuse) while a blob: preview is still
 * being persisted — otherwise the serializer drops the image silently.
 */

const pendingCounts = new Map<string, number>();
const waiters = new Map<string, Set<() => void>>();

export function beginPendingImage(documentPath: string): void {
  pendingCounts.set(documentPath, (pendingCounts.get(documentPath) ?? 0) + 1);
}

export function endPendingImage(documentPath: string): void {
  const next = (pendingCounts.get(documentPath) ?? 1) - 1;
  if (next <= 0) {
    pendingCounts.delete(documentPath);
    const pending = waiters.get(documentPath);
    if (pending) {
      waiters.delete(documentPath);
      for (const wake of pending) wake();
    }
    return;
  }
  pendingCounts.set(documentPath, next);
}

export function hasPendingImages(documentPath?: string): boolean {
  if (documentPath) return (pendingCounts.get(documentPath) ?? 0) > 0;
  for (const count of pendingCounts.values()) {
    if (count > 0) return true;
  }
  return false;
}

/**
 * Keeps pending upload counters attached after a rename/move. Without this,
 * `saveDocument(newPath)` would skip `waitForPendingImages` and serialize
 * away in-flight blob: previews.
 */
export function remapPendingImages(from: string, to: string): void {
  if (from === to) return;
  const prefix = `${from}/`;
  const remap = (path: string): string => {
    if (path === from) return to;
    if (path.startsWith(prefix)) return `${to}/${path.slice(prefix.length)}`;
    return path;
  };

  for (const [path, count] of [...pendingCounts.entries()]) {
    const next = remap(path);
    if (next === path) continue;
    pendingCounts.delete(path);
    pendingCounts.set(next, (pendingCounts.get(next) ?? 0) + count);
  }

  for (const [path, set] of [...waiters.entries()]) {
    const next = remap(path);
    if (next === path) continue;
    waiters.delete(path);
    const existing = waiters.get(next);
    if (existing) {
      for (const wake of set) existing.add(wake);
    } else {
      waiters.set(next, set);
    }
    // If the remapped path is already drained, wake anyone still waiting.
    if (!hasPendingImages(next)) {
      const pending = waiters.get(next);
      if (pending) {
        waiters.delete(next);
        for (const wake of pending) wake();
      }
    }
  }
}

/** Resolves when no uploads remain for `documentPath`, or rejects on timeout. */
export function waitForPendingImages(
  documentPath: string,
  timeoutMs = 60_000,
): Promise<void> {
  if (!hasPendingImages(documentPath)) return Promise.resolve();

  return new Promise((resolve, reject) => {
    const wake = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      const set = waiters.get(documentPath);
      set?.delete(wake);
      if (set && set.size === 0) waiters.delete(documentPath);
      reject(new Error('图片写入超时，请重试保存'));
    }, timeoutMs);

    const set = waiters.get(documentPath) ?? new Set<() => void>();
    set.add(wake);
    waiters.set(documentPath, set);

    // Count may have drained between the check and the subscribe.
    if (!hasPendingImages(documentPath)) {
      set.delete(wake);
      if (set.size === 0) waiters.delete(documentPath);
      clearTimeout(timer);
      resolve();
    }
  });
}

/** Max bytes accepted for a single pasted / dropped / imported asset. */
export const MAX_ASSET_BYTES = 64 * 1024 * 1024;

type WalkNode = {
  type: string;
  attrs?: Record<string, unknown> | null;
  content?: WalkNode[];
};

/** True when the live editor doc still points at blob:/data: previews. */
export function hasTransientImageSrcs(doc: { content?: WalkNode[] } | null | undefined): boolean {
  const walk = (nodes?: WalkNode[]): boolean => {
    if (!nodes) return false;
    for (const node of nodes) {
      if (node.type === 'image') {
        const src = String(node.attrs?.src ?? '');
        if (/^(blob:|data:)/i.test(src)) return true;
      }
      if (walk(node.content)) return true;
    }
    return false;
  };
  return walk(doc?.content);
}
