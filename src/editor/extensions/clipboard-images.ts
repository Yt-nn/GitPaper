import { Extension } from '@tiptap/core';
import { Plugin } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';
import { workspaceReadAsset } from '../../services/api';

interface ClipboardImageCacheOptions {
  /** Repository-relative path of the document being edited. */
  documentPath: string;
}

const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_CACHE_BYTES = 48 * 1024 * 1024;
const cache = new Map<string, string>();
const pending = new Set<string>();
let cachedBytes = 0;

/** Resolved image URL -> data URL, populated by the background primer. */
export function cachedImageData(resolvedSrc: string): string | null {
  return cache.get(resolvedSrc) ?? null;
}

function mimeOf(path: string): string {
  const extension = path.split('.').pop()?.toLowerCase() ?? '';
  switch (extension) {
    case 'png':
      return 'image/png';
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg';
    case 'gif':
      return 'image/gif';
    case 'webp':
      return 'image/webp';
    case 'svg':
      return 'image/svg+xml';
    case 'bmp':
      return 'image/bmp';
    case 'avif':
      return 'image/avif';
    default:
      return 'application/octet-stream';
  }
}

/**
 * Markdown stores image paths relative to the document (`../assets/x.png`).
 * Resolve them to a workspace-relative path accepted by the backend.
 */
function resolveRepoPath(src: string, documentPath: string): string {
  if (/^(https?:|data:|blob:|asset:)/i.test(src)) return '';
  const documentDir = documentPath.includes('/')
    ? documentPath.slice(0, documentPath.lastIndexOf('/'))
    : '';
  const combined = src.startsWith('/')
    ? src.replace(/^\/+/, '')
    : `${documentDir}/${src.replace(/\\/g, '/')}`;
  const parts: string[] = [];
  for (const part of combined.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (parts.length === 0) return '';
      parts.pop();
      continue;
    }
    parts.push(part);
  }
  return parts.join('/');
}

function toBase64(bytes: number[]): string {
  let binary = '';
  const chunk = 0x2000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.slice(index, index + chunk));
  }
  return window.btoa(binary);
}

async function primeOne(resolvedSrc: string, repoPath: string): Promise<void> {
  if (!resolvedSrc || !repoPath) return;
  if (cache.has(resolvedSrc) || pending.has(resolvedSrc)) return;
  pending.add(resolvedSrc);
  try {
    const bytes = await workspaceReadAsset(repoPath);
    if (!bytes.length || bytes.length > MAX_IMAGE_BYTES) return;
    const dataUrl = `data:${mimeOf(repoPath)};base64,${toBase64(bytes)}`;
    if (cachedBytes + dataUrl.length > MAX_CACHE_BYTES) return;
    cachedBytes += dataUrl.length;
    cache.set(resolvedSrc, dataUrl);
  } catch {
    // Missing or unreadable images simply keep their original URL.
  } finally {
    pending.delete(resolvedSrc);
  }
}

function primeVisibleImages(view: EditorView, documentPath: string): void {
  view.dom.querySelectorAll<HTMLImageElement>('img[data-gp-src]').forEach((image) => {
    const original = image.getAttribute('data-gp-src');
    const resolved = image.getAttribute('src');
    if (!original || !resolved) return;
    void primeOne(resolved, resolveRepoPath(original, documentPath));
  });
}

/**
 * Caches repository images as data URLs so copying to an external editor can
 * embed the pixels instead of an `asset://` URL it cannot read.
 */
export const ClipboardImageCache = Extension.create<ClipboardImageCacheOptions>({
  name: 'clipboardImageCache',

  addOptions() {
    return { documentPath: '' };
  },

  addProseMirrorPlugins() {
    const documentPath = this.options.documentPath;
    return [
      new Plugin({
        view: (view) => {
          let timer = window.setTimeout(() => primeVisibleImages(view, documentPath), 400);
          return {
            update: () => {
              window.clearTimeout(timer);
              timer = window.setTimeout(() => primeVisibleImages(view, documentPath), 800);
            },
            destroy: () => window.clearTimeout(timer),
          };
        },
      }),
    ];
  },
});
