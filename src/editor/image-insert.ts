/**
 * Helpers for inserting pasted / dropped / picked images into the editor.
 *
 * The optimistic path shows a blob URL immediately, then swaps it for a
 * repository-relative path once the bytes land on disk. The Markdown
 * serializer refuses to emit blob/data URLs so a mid-upload save cannot pollute
 * the file.
 */

import type { Editor } from '@tiptap/react';
import { toDocumentRelative } from './asset-path';

/** Custom DnD payload: a repository-relative path from the file tree. */
export const GP_REPO_PATH_MIME = 'application/x-gitpaper-path';

/** Where pasted images are written inside the repository. */
export type AssetPlacement = 'repo' | 'alongside';

export function assetDirFor(documentPath: string, placement: AssetPlacement): string {
  if (placement !== 'alongside') return 'assets/images';
  const normalized = documentPath.replace(/\\/g, '/');
  const slash = normalized.lastIndexOf('/');
  const dir = slash === -1 ? '' : normalized.slice(0, slash);
  return dir ? `${dir}/assets` : 'assets/images';
}

/** Clipboard pastes often arrive as generic `image.png` — stamp them. */
export function pasteFileName(file: File): string {
  const raw = (file.name || 'image.png').trim();
  const generic = /^(image|img|screenshot|untitled|paste)(\(\d+\))?\.(png|jpe?g|gif|webp|bmp)$/i;
  if (!generic.test(raw) && raw !== 'image.png') return raw;

  const ext = raw.includes('.') ? raw.slice(raw.lastIndexOf('.') + 1).toLowerCase() : 'png';
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(
    now.getHours(),
  )}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `paste-${stamp}.${ext}`;
}

/** Encode binary for IPC without exploding into a million JSON numbers. */
export function bytesToBase64(bytes: Uint8Array): string {
  const chunk = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

type WalkNode = {
  type: string;
  attrs?: Record<string, unknown> | null;
  content?: WalkNode[];
};

/** Rewrites blob/data previews inside a stored PMDoc (tab closed mid-upload). */
export function patchDocImageSrc<T extends WalkNode>(doc: T, fromSrc: string, toSrc: string): T {
  const walk = (node: WalkNode): WalkNode => {
    if (node.type === 'image' && node.attrs?.src === fromSrc) {
      return { ...node, attrs: { ...node.attrs, src: toSrc } };
    }
    if (!node.content) return node;
    return { ...node, content: node.content.map(walk) };
  };
  return walk(doc) as T;
}

/** Drops image nodes that still point at a failed blob preview. */
export function removeDocImageSrc<T extends WalkNode>(doc: T, src: string): T {
  const walk = (node: WalkNode): WalkNode | null => {
    if (node.type === 'image' && node.attrs?.src === src) return null;
    if (!node.content) return node;
    return {
      ...node,
      content: node.content.map(walk).filter((child): child is WalkNode => child !== null),
    };
  };
  return (walk(doc) ?? doc) as T;
}

/** Replace every image whose `src` still points at `fromSrc`. */
export function replaceImageSrc(editor: Editor, fromSrc: string, toSrc: string): boolean {
  const { tr, doc } = editor.state;
  let changed = false;
  doc.descendants((node, pos) => {
    if (node.type.name === 'image' && node.attrs.src === fromSrc) {
      tr.setNodeMarkup(pos, undefined, { ...node.attrs, src: toSrc });
      changed = true;
    }
  });
  if (changed) editor.view.dispatch(tr);
  return changed;
}

/** Remove images that failed to persist (still on a blob URL). */
export function removeImageBySrc(editor: Editor, src: string): void {
  const { tr, doc } = editor.state;
  const ranges: { from: number; to: number }[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name === 'image' && node.attrs.src === src) {
      ranges.push({ from: pos, to: pos + node.nodeSize });
    }
  });
  if (ranges.length === 0) return;
  // Delete from the back so earlier positions stay valid.
  for (let i = ranges.length - 1; i >= 0; i -= 1) {
    tr.delete(ranges[i].from, ranges[i].to);
  }
  editor.view.dispatch(tr);
}

export function insertRepoImage(
  editor: Editor,
  documentPath: string,
  repoPath: string,
  alt?: string,
  at?: number | null,
): void {
  const src = toDocumentRelative(documentPath, repoPath);
  const attrs = alt ? { src, alt } : { src };
  const chain = editor.chain().focus();
  if (typeof at === 'number') {
    chain.setTextSelection(at).setImage(attrs).run();
  } else {
    chain.setImage(attrs).run();
  }
}
