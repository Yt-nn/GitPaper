import Image from '@tiptap/extension-image';
import { getRenderedAttributes, ResizableNodeView } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';

/**
 * Image node that resolves repository-relative paths to a displayable URL.
 *
 * Markdown stores `../assets/images/x.png`; the editor needs an absolute URL to
 * render it. The `src` attribute always keeps the original relative path so the
 * serializer writes it back unchanged.
 */
export interface ImageResolver {
  /**
   * Converts a document-relative path into a URL the webview can load.
   *
   * `documentPath` is the repository path of the document containing the image:
   * Markdown resolves `../assets/x.png` against that document's directory, not
   * against the repository root.
   */
  resolve: (relativePath: string, documentPath?: string) => string | null;
}

let resolver: ImageResolver | null = null;

export function setImageResolver(next: ImageResolver | null) {
  resolver = next;
}

export interface RepoImageOptions {
  /** Repository path of the document being edited. */
  documentPath: string;
  inline?: boolean;
  allowBase64?: boolean;
  resize?: {
    enabled?: boolean;
    minWidth?: number;
    minHeight?: number;
    alwaysPreserveAspectRatio?: boolean;
  };
}

/** Corner handles, matching the visual language of `ResizableNodeView`. */
const RESIZE_DIRECTIONS = ['bottom-left', 'bottom-right', 'top-left', 'top-right'] as const;

export const RepoImage = Image.extend<RepoImageOptions>({
  addOptions() {
    return {
      ...this.parent?.(),
      documentPath: '',
      inline: true,
      allowBase64: true,
      resize: {
        enabled: true,
        minWidth: 48,
        minHeight: 32,
        alwaysPreserveAspectRatio: true,
      },
    };
  },

  addAttributes() {
    return {
      ...this.parent?.(),
      src: {
        default: null,
        // Clipboard HTML rendered by this editor keeps the original relative
        // path in `data-gp-src`; prefer it so copy/paste does not replace a
        // repository image with an `asset://` preview URL.
        parseHTML: (element) =>
          element.getAttribute('data-gp-src') || element.getAttribute('src'),
        renderHTML: (attributes) => {
          const src = String(attributes.src ?? '');
          if (!src) return {};
          // Remote and data URLs are used as-is.
          if (/^(https?:|data:|blob:)/i.test(src)) {
            return { src };
          }
          const resolved = resolver?.resolve(src, this.options.documentPath);
          return { src: resolved ?? src, 'data-gp-src': src };
        },
      },
      alt: { default: null },
      title: { default: null },
      // Pixel width from `<img width="…">`. Percentage values cannot be applied
      // as a pixel width without knowing the content width, so they fall back
      // to the natural size instead of rendering a broken image.
      width: {
        default: null,
        parseHTML: (element) => {
          const raw = element.getAttribute('width');
          // Percentages are layout expressions, not a pixel size.
          if (!raw || raw.trim().endsWith('%')) return null;
          const value = Number.parseInt(raw, 10);
          return Number.isFinite(value) && value > 0 ? value : null;
        },
        renderHTML: (attributes) => {
          const width = Number(attributes.width);
          if (!Number.isFinite(width) || width <= 0) return {};
          return { width: String(Math.round(width)) };
        },
      },
    };
  },

  addNodeView() {
    if (typeof document === 'undefined' || this.options.resize?.enabled === false) return null;
    const name = this.name;

    return ({ node, getPos, editor }) => {
      const img = document.createElement('img');
      img.draggable = false;

      const extensionAttributes = editor.extensionManager.attributes.filter(
        (attribute) => attribute.type === name,
      );

      // `renderHTML` runs the repository-path resolver, so the attributes here
      // are already displayable. Width/height are applied as inline styles so
      // the resize handles and the toolbar presets share one source of truth.
      const sync = (target: PMNode) => {
        const rendered = getRenderedAttributes(target, extensionAttributes);
        const width = Number(rendered.width);
        const height = Number(rendered.height);
        for (const [key, value] of Object.entries(rendered)) {
          if (key === 'width' || key === 'height') continue;
          if (value == null) img.removeAttribute(key);
          else img.setAttribute(key, String(value));
        }
        img.style.width = Number.isFinite(width) && width > 0 ? `${width}px` : '';
        img.style.height = Number.isFinite(height) && height > 0 ? `${height}px` : '';
      };

      sync(node);

      const resolvePos = (): number | undefined =>
        typeof getPos === 'function' ? getPos() : undefined;

      const view = new ResizableNodeView({
        element: img,
        editor,
        node,
        getPos: resolvePos,
        onResize: (width, height) => {
          img.style.width = `${width}px`;
          img.style.height = `${height}px`;
        },
        onCommit: (width) => {
          const pos = resolvePos();
          if (typeof pos !== 'number') return;
          // Height stays auto so the image keeps its aspect ratio when the
          // Markdown is rendered elsewhere.
          editor
            .chain()
            .setNodeSelection(pos)
            .updateAttributes(name, { width: Math.round(width), height: null })
            .run();
        },
        onUpdate: (updated) => {
          sync(updated);
          return true;
        },
        options: {
          directions: [...RESIZE_DIRECTIONS],
          min: { width: 48, height: 32 },
          preserveAspectRatio: true,
          className: {
            container: 'gp-image-resize',
            wrapper: 'gp-image-resize-wrapper',
            handle: 'gp-image-resize-handle',
            resizing: 'gp-image-resizing',
          },
        },
      });

      return view;
    };
  },
}).configure({ inline: true, allowBase64: true });

/** Keeps image path resolution correct after rename/move without remounting. */
export function setRepoImageDocumentPath(
  editor:
    | {
        isDestroyed?: boolean;
        extensionManager:
          | { extensions: { name: string; options: Record<string, unknown> }[] }
          | null;
      }
    | null,
  documentPath: string,
): void {
  // `Editor.destroy()` clears `extensionManager`. A startup/double-mount can
  // leave a stale instance here for one commit, so a destroyed editor must be
  // ignored instead of throwing "Cannot read properties of null".
  if (!editor || editor.isDestroyed || !editor.extensionManager) return;
  const ext = editor.extensionManager.extensions.find((item) => item.name === 'image');
  if (ext) ext.options.documentPath = documentPath;
}
