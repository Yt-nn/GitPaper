import { Extension } from '@tiptap/core';
import { Plugin } from '@tiptap/pm/state';
import { DOMSerializer } from '@tiptap/pm/model';
import type { EditorView } from '@tiptap/pm/view';
import { serializeMarkdown } from '../markdown-serializer';
import { cachedImageData } from './clipboard-images';
import type { PMDoc } from '../types';

interface InternalCopy {
  /** Plain text written to the clipboard, used to recognise our own copy. */
  text: string;
  markdown: string;
  /** Block JSON, wrapped back into paragraph/heading/code when needed. */
  doc: PMDoc;
}

let lastInternalCopy: InternalCopy | null = null;

/**
 * Returns the slice JSON when the clipboard still holds what this window just
 * copied. Pasting inside GitPaper then bypasses MIME type quirks entirely and
 * restores marks/images exactly.
 */
export function readInternalCopy(
  plainText: string,
  markdown: string,
): InternalCopy | null {
  if (!lastInternalCopy) return null;
  const normalize = (value: string) => value.replace(/\r\n/g, '\n').trimEnd();
  const plain = normalize(plainText);
  const md = normalize(markdown);
  if (plain && plain === normalize(lastInternalCopy.text)) return lastInternalCopy;
  if (md && md === normalize(lastInternalCopy.markdown)) return lastInternalCopy;
  return null;
}

/**
 * Called when text is copied outside the rich editor (plain-text/source mode),
 * so a later paste cannot resurrect an older rich clipboard payload.
 */
export function clearInternalCopy(): void {
  lastInternalCopy = null;
}

/**
 * Writes Markdown alongside HTML when copying.
 *
 * The default clipboard only contains HTML and plain text. GitPaper's paste
 * handler prefers Markdown, so without this copy step pasting inside the app
 * fell back to plain text and lost marks and image paths. `text/markdown` keeps
 * the exact structure; `text/html` is still written so external editors get
 * formatting.
 */
/**
 * Best-effort data URL for an image already loaded in the editor. The cached
 * copy (read through the backend) wins; a canvas is a synchronous fallback so
 * copying immediately after opening a document also works.
 */
function imageDataUrl(image: HTMLImageElement): string | null {
  const src = image.getAttribute('src') ?? '';
  const cached = cachedImageData(src);
  if (cached) return cached;
  if (!src || src.startsWith('data:')) return null;
  // Keep GIF animation and SVG vector data; canvas would flatten them.
  if (/\.(gif|svg)(\?|#|$)/i.test(src)) return null;
  const width = image.naturalWidth;
  const height = image.naturalHeight;
  if (!image.complete || !width || !height || width * height > 16_000_000) return null;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) return null;
    context.drawImage(image, 0, 0);
    const mime = /\.jpe?g(\?|#|$)/i.test(src)
      ? 'image/jpeg'
      : /\.webp(\?|#|$)/i.test(src)
        ? 'image/webp'
        : 'image/png';
    return canvas.toDataURL(mime, 0.92);
  } catch {
    // A tainted canvas or an unsupported format keeps the original URL.
    return null;
  }
}

function writeSelection(view: EditorView, event: ClipboardEvent, cut: boolean): boolean {
  const clipboard = event.clipboardData;
  const { from, to } = view.state.selection;
  if (!clipboard || from === to) return false;

  const slice = view.state.doc.slice(from, to);
  const json = slice.content.toJSON() as { type: string; attrs?: Record<string, unknown> }[];
  const schema = view.state.schema;

  // A selection inside one textblock yields an inline-only fragment. Markdown
  // serialization works on block nodes, so wrap it back into its parent block
  // (paragraph/heading/code) and any list/quote ancestors. Without this,
  // copying one formatted line or list item produced no Markdown and the paste
  // path fell back to plain text.
  const inlineOnly =
    json.length > 0 &&
    json.every((node) => {
      if (node.type === 'text') return true;
      return schema.nodes[node.type]?.isInline ?? false;
    });
  const doc = {
    type: 'doc',
    content: inlineOnly
      ? buildClipboardBlocks(view, json, true, from)
      : wrapBlockSelection(view, json, from, to),
  } as PMDoc;

  let markdown = '';
  try {
    markdown = serializeMarkdown(doc, { trailingNewline: false });
  } catch {
    // A partial selection can contain nodes the serializer does not know;
    // HTML/plain text below still make the copy usable.
  }

  const serializer = DOMSerializer.fromSchema(schema);
  const container = view.dom.ownerDocument.createElement('div');
  try {
    // Serialize from the wrapped document so bare inline selections get a
    // real <p>/<h*>/<li>/<ul> structure instead of naked marks.
    const docNode = schema.nodeFromJSON(doc);
    container.appendChild(
      serializer.serializeFragment(docNode.content, { document: view.dom.ownerDocument }),
    );
  } catch {
    container.appendChild(
      serializer.serializeFragment(slice.content, { document: view.dom.ownerDocument }),
    );
  }

  // Some targets (chat apps, older web editors) drop semantic tags such as
  // <strong>/<em>. Mirror the common marks as inline styles so the formatting
  // survives even when only styles are honoured.
  container.querySelectorAll<HTMLElement>('strong, b').forEach((element) => {
    element.style.fontWeight = '600';
  });
  container.querySelectorAll<HTMLElement>('em, i').forEach((element) => {
    element.style.fontStyle = 'italic';
  });
  container.querySelectorAll<HTMLElement>('s, del, strike').forEach((element) => {
    element.style.textDecoration = 'line-through';
  });
  container.querySelectorAll<HTMLElement>('mark').forEach((element) => {
    element.style.backgroundColor = '#fff3a3';
  });
  container.querySelectorAll<HTMLElement>('code').forEach((element) => {
    if (element.closest('pre')) return;
    element.style.fontFamily = 'monospace';
    element.style.backgroundColor = '#f2f2f2';
    element.style.padding = '0 2px';
    element.style.borderRadius = '3px';
  });

  // External editors cannot read `asset://` URLs. Swap in cached data URLs so
  // copied images survive outside GitPaper. The serialized <img> is detached,
  // so pair each one with the live image in the editor for the canvas fallback.
  const liveImages = new Map<string, HTMLImageElement>();
  view.dom.querySelectorAll<HTMLImageElement>('img[data-gp-src]').forEach((image) => {
    const src = image.getAttribute('src');
    if (src) liveImages.set(src, image);
  });
  container.querySelectorAll<HTMLImageElement>('img').forEach((image) => {
    const src = image.getAttribute('src') ?? '';
    const live = liveImages.get(src);
    const data = (live ? imageDataUrl(live) : null) ?? cachedImageData(src);
    if (!data) return;
    image.setAttribute('src', data);
    image.removeAttribute('data-gp-src');
  });

  const plainText = slice.content.textBetween(0, slice.content.size, '\n', '\n');
  clipboard.setData('text/html', container.innerHTML);
  clipboard.setData('text/plain', plainText);
  if (markdown) {
    try {
      clipboard.setData('text/markdown', markdown);
    } catch {
      // Some WebView versions reject custom MIME types; HTML still works.
    }
  }
  // Only stop the browser's native copy after our data is in place. If a
  // setData call ever throws, the default copy still produces something.
  event.preventDefault();
  lastInternalCopy = { text: plainText, markdown, doc };

  if (cut) {
    view.dispatch(view.state.tr.deleteSelection().scrollIntoView());
  }
  return true;
}

/**
 * Multi-block selections are cut *inside* their shared ancestor (NB: a slice
 * spanning two list items contains bare listItem nodes). Wrap the JS-built
 * content back into that list/quote so the clipboard keeps its structure.
 */
function wrapBlockSelection(
  view: EditorView,
  content: unknown[],
  from: number,
  to: number,
): unknown[] {
  const $from = view.state.doc.resolve(from);
  const depth = $from.sharedDepth(to);
  if (depth < 1) return content;

  const ancestor = $from.node(depth);
  const name = ancestor.type.name;
  const listTypes = ['bulletList', 'orderedList', 'taskList'];

  if (listTypes.includes(name)) {
    return [{ type: name, attrs: ancestor.attrs, content }];
  }

  if (name === 'listItem' || name === 'taskItem') {
    const parent = depth > 0 ? $from.node(depth - 1) : null;
    if (parent && listTypes.includes(parent.type.name)) {
      return [
        {
          type: parent.type.name,
          attrs: parent.attrs,
          content: [{ type: name, attrs: ancestor.attrs, content }],
        },
      ];
    }
    return content;
  }

  if (name === 'blockquote' || name === 'callout') {
    return [{ type: name, attrs: ancestor.attrs, content }];
  }

  return content;
}

interface ClipboardBlockJson {
  type: string;
  attrs?: Record<string, unknown>;
  content?: unknown[];
}

/**
 * Builds block JSON for an inline-only selection, preserving the list or quote
 * the text belonged to so copied bullets keep their markers.
 */
function buildClipboardBlocks(
  view: EditorView,
  inline: { type: string; attrs?: Record<string, unknown> }[],
  inlineOnly: boolean,
  from: number,
): unknown[] {
  if (!inlineOnly) return inline;

  const $from = view.state.doc.resolve(from);
  const textblock = $from.parent;
  const blockType =
    textblock.type.name === 'heading'
      ? 'heading'
      : textblock.type.name === 'codeBlock'
        ? 'codeBlock'
        : 'paragraph';

  let block: ClipboardBlockJson = {
    type: blockType,
    attrs: textblock.attrs as Record<string, unknown>,
    content: inline,
  };

  for (let depth = $from.depth - 1; depth >= 1; depth -= 1) {
    const ancestor = $from.node(depth);
    const name = ancestor.type.name;
    if (name === 'listItem' || name === 'taskItem') {
      block = { type: name, attrs: ancestor.attrs, content: [block] };
      continue;
    }
    if (name === 'bulletList' || name === 'orderedList' || name === 'taskList') {
      block = { type: name, attrs: ancestor.attrs, content: [block] };
      break;
    }
    if (name === 'blockquote' || name === 'callout') {
      block = { type: name, attrs: ancestor.attrs, content: [block] };
      break;
    }
    break;
  }

  return [block];
}

export const ClipboardMarkdown = Extension.create({
  name: 'gpClipboardMarkdown',

  addProseMirrorPlugins() {
    return [
      new Plugin({
        props: {
          handleDOMEvents: {
            copy: (view, event) => writeSelection(view, event, false),
            cut: (view, event) => writeSelection(view, event, true),
          },
        },
      }),
    ];
  },
});
