import Image from '@tiptap/extension-image';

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
}

export const RepoImage = Image.extend<RepoImageOptions>({
  addOptions() {
    return {
      ...this.parent?.(),
      documentPath: '',
      inline: true,
      allowBase64: true,
    };
  },

  addAttributes() {
    return {
      ...this.parent?.(),
      src: {
        default: null,
        parseHTML: (element) => element.getAttribute('src'),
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
