import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { EditorContent, useEditor, type Editor } from '@tiptap/react';
import { TextSelection } from '@tiptap/pm/state';
import { DOMParser as PMDOMParser } from '@tiptap/pm/model';
import StarterKit from '@tiptap/starter-kit';
import Link from '@tiptap/extension-link';
import { Placeholder } from '@tiptap/extensions';
import { TableRow } from '@tiptap/extension-table/row';
import { TableHeader } from '@tiptap/extension-table/header';
import { TableCell } from '@tiptap/extension-table/cell';
import { TaskList } from '@tiptap/extension-task-list';
import { TaskItem } from '@tiptap/extension-task-item';

import { RawBlock, RawInline } from '../../editor/extensions/raw-block';
import { MathBlock, InlineMath, type MathEditRequest } from '../../editor/extensions/math';
import { CodeBlock } from '../../editor/extensions/code-block';
import { GpTable } from '../../editor/extensions/table';
import { RepoImage, setRepoImageDocumentPath } from '../../editor/extensions/repo-image';
import { Highlight } from '../../editor/extensions/highlight';
import { FindExtension, findPluginKey } from '../../editor/extensions/find';
import { ReminderExtension } from '../../editor/extensions/reminder';
import { SlashCommand } from '../../editor/extensions/slash-command';
import { isWordHtml, normalizeWordHtml } from '../../editor/word-paste';
import { MarkdownInputRules } from '../../editor/extensions/input-rules';
import { TabKeymap } from '../../editor/extensions/tab-keymap';
import { ClipboardMarkdown, readInternalCopy } from '../../editor/extensions/clipboard';
import { ClipboardImageCache } from '../../editor/extensions/clipboard-images';
import { Callout } from '../../editor/extensions/callout';
import { Details, DetailsSummary } from '../../editor/extensions/details';
import { AiGhost, setAiGhost } from '../../editor/extensions/ai-ghost';
import type { PMDoc, PMNode } from '../../editor/types';
import type { AiScene } from '../../types';
import { parseMarkdown } from '../../editor/markdown-parser';
import { serializeMarkdown } from '../../editor/markdown-serializer';
import { toDocumentRelative } from '../../editor/asset-path';
import {
  GP_REPO_PATH_MIME,
  assetDirFor,
  bytesToBase64,
  insertRepoImage,
  pasteFileName,
  patchDocImageSrc,
  removeDocImageSrc,
  removeImageBySrc,
  replaceImageSrc,
  type AssetPlacement,
} from '../../editor/image-insert';
import {
  MAX_ASSET_BYTES,
  beginPendingImage,
  endPendingImage,
} from '../../editor/pending-images';
import { fileKind } from '../../utils/file-kind';
import { stripRepeatedPrefix } from '../../editor/ai-continue';
import {
  blockNodes,
  blockRange,
  extractSelection,
  restoreBlockStructure,
  unwrapMarkdownFence,
} from '../../editor/ai-selection';
import type { DocumentTab } from '../../stores/document-store';
import { useDocumentStore } from '../../stores/document-store';
import { EditorToolbar } from './EditorToolbar';
import { OutlinePanel } from './OutlinePanel';
import { TableToolbar } from './TableToolbar';
import { CodeBlockToolbar } from './CodeBlockToolbar';
import { ImageToolbar } from './ImageToolbar';
import { SelectionBubbleMenu } from './SelectionBubbleMenu';
import { AiSuggestionDialog } from './AiSuggestionDialog';
import { AiPromptBar } from './AiPromptBar';
import { EditorStatusBar } from './EditorStatusBar';
import { FindBar } from './FindBar';
import { ReminderDialog } from './ReminderDialog';
import { MathEditDialog } from './MathEditDialog';
import { LinkPopover } from './LinkPopover';
import { FrontMatterPanel } from './FrontMatterPanel';
import { ExternalChangeBanner, SaveErrorBanner } from './ExternalChangeBanner';
import { SlashMenu } from './SlashMenu';
import { TextEditor } from './TextEditor';
import { useAppStore } from '../../stores/app-store';
import { useAiStore } from '../../stores/ai-store';
import * as api from '../../services/api';

interface MarkdownEditorProps {
  tab: DocumentTab;
  /** False while the tab is keep-alive-hidden; shortcuts must not fire. */
  active?: boolean;
  onChange: (doc: PMDoc) => void;
  onSourceChange: (source: string) => void;
  onToggleSource: () => void;
  onSave: () => void;
  onImageInserted: () => void;
}

/**
 * Scenes that must keep the selection's block structure. Summarize is excluded
 * on purpose: compressing a list into fewer bullets is the task. Custom is
 * excluded too, because the instruction may ask for a structural change.
 */
const STRUCTURE_SCENES = new Set<AiScene>(['polish', 'rewrite', 'translate']);

/** Open reminder dialog state: new marker or editing an existing one. */
type ReminderDraft =
  | { mode: 'create'; convert: boolean; anchor: { top: number; left: number } }
  | {
      mode: 'edit';
      from: number;
      to: number;
      value: string;
      anchor: { top: number; left: number };
    };

function caretAnchor(editor: Editor | null): { top: number; left: number } {
  if (!editor || editor.isDestroyed) {
    return { top: window.innerHeight / 3, left: window.innerWidth / 2 - 160 };
  }
  const { from } = editor.state.selection;
  const coords = editor.view.coordsAtPos(from);
  return { top: coords.bottom, left: coords.left };
}

interface SourceJump {
  path: string;
  line: number;
  kind: string;
  message: string;
  detail: string | null;
  handled?: boolean;
}

interface SourceJumpTarget {
  /** ProseMirror position of the block to scroll to. */
  nodePos: number;
  /** Position to place the caret at. */
  selection: number;
}

/** Strips Markdown markers so a source line can be matched against PM text. */
function normalizeJumpText(text: string): string {
  return text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_~`]/g, '')
    .replace(/^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/**
 * Maps a 1-based source line (as reported by publish review) onto the editor.
 *
 * The editor has no source-line map, so three passes are used:
 *  1. match the line's text in a text block (the exact line is highlighted),
 *  2. match a broken link/anchor by its target URL,
 *  3. fall back to the top-level block whose serialized line range contains it.
 */
function findSourceJumpTarget(
  editor: Editor,
  tab: DocumentTab,
  jump: SourceJump,
): SourceJumpTarget | null {
  const { state } = editor;
  const sourceLines = (tab.savedContent || '').split('\n');
  const rawLine = jump.line > 0 ? (sourceLines[jump.line - 1] ?? '') : '';
  const needle = normalizeJumpText(rawLine);

  if (needle.length >= 2) {
    let occurrence = 0;
    for (let index = 0; index < jump.line - 1; index += 1) {
      if (normalizeJumpText(sourceLines[index] ?? '') === needle) occurrence += 1;
    }

    let seen = 0;
    let found: SourceJumpTarget | null = null;
    state.doc.descendants((node, pos) => {
      if (found) return false;
      if (!node.isTextblock) return;
      if (!normalizeJumpText(node.textContent).includes(needle)) return;
      if (seen === occurrence) {
        // Place the caret on the matched text when the normalized needle also
        // exists verbatim (plain lines, headings, code); otherwise block start.
        const rawIndex = node.textContent.toLowerCase().indexOf(needle);
        found = {
          nodePos: pos,
          selection: pos + 1 + Math.max(0, rawIndex),
        };
        return false;
      }
      seen += 1;
    });
    if (found) return found;
  }

  // A source line rendered as a link loses the URL in `textContent`, so match
  // the href from the issue message instead.
  const target = jump.message.split(/[：:]/).pop()?.trim() ?? '';
  if (target) {
    const normalizedTarget = normalizeJumpText(target);
    let found: SourceJumpTarget | null = null;
    state.doc.descendants((node, pos) => {
      if (found) return false;
      const link = node.marks.find((mark) => mark.type.name === 'link');
      if (!link) return;
      const href = String(link.attrs.href ?? '');
      if (
        href.includes(target) ||
        (normalizedTarget && normalizeJumpText(href).includes(normalizedTarget))
      ) {
        found = { nodePos: pos, selection: pos };
        return false;
      }
    });
    if (found) return found;
  }

  // Last resort: count serialized lines per top-level block. Front matter is
  // not part of the ProseMirror document but is included in file line numbers.
  const frontMatterLines = tab.frontMatter ? tab.frontMatter.split('\n').length + 4 : 1;
  let cursor = frontMatterLines;
  let block: SourceJumpTarget | null = null;
  state.doc.forEach((node, offset) => {
    if (block) return;
    let lineCount = 1;
    try {
      const text = serializeMarkdown(
        { type: 'doc', content: [node.toJSON()] } as PMDoc,
        { trailingNewline: false },
      );
      lineCount = text ? text.split('\n').length : 1;
    } catch {
      // An unknown node should never break navigation.
    }
    if (jump.line >= cursor && jump.line < cursor + lineCount) {
      block = { nodePos: offset, selection: node.isTextblock ? offset + 1 : offset };
    }
    cursor += lineCount + 1;
  });
  return block;
}

export function MarkdownEditor({
  tab,
  active = true,
  onChange,
  onSourceChange,
  onToggleSource,
  onSave,
  onImageInserted,
}: MarkdownEditorProps) {
  const pushToast = useAppStore((s) => s.pushToast);
  const editorMaxWidth = useAppStore((s) => s.settings.editorMaxWidth);
  const editorFontSize = useAppStore((s) => s.settings.editorFontSize ?? 16);
  const editorSpellCheck = useAppStore((s) => s.settings.editorSpellCheck ?? false);
  const assetPlacement = (useAppStore((s) => s.settings.assetPlacement) ??
    'repo') as AssetPlacement;
  const outlineVisible = useAppStore((s) => s.outlineVisible);
  const toggleOutline = useAppStore((s) => s.toggleOutline);
  const updateFrontMatter = useDocumentStore((s) => s.updateFrontMatter);
  const updateDoc = useDocumentStore((s) => s.updateDoc);
  const reloadDocument = useDocumentStore((s) => s.reloadDocument);
  const saveDocument = useDocumentStore((s) => s.saveDocument);
  const clearExternalConflict = useDocumentStore((s) => s.clearExternalConflict);
  const [linkPromptOpen, setLinkPromptOpen] = useState(false);
  const [linkValue, setLinkValue] = useState('');
  const [linkAnchor, setLinkAnchor] = useState({ top: 0, left: 0 });
  const [activeHeadingPos, setActiveHeadingPos] = useState<number | null>(null);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [findReplace, setFindReplace] = useState('');
  const [findReplaceVisible, setFindReplaceVisible] = useState(false);
  const [findState, setFindState] = useState({ count: 0, activeIndex: 0 });
  const [aiPromptOpen, setAiPromptOpen] = useState(false);
  const [hasSelection, setHasSelection] = useState(false);
  const [reminderDraft, setReminderDraft] = useState<ReminderDraft | null>(null);
  const [mathDraft, setMathDraft] = useState<
    | { mode: 'create'; displayMode: boolean }
    | { mode: 'edit'; pos: number; displayMode: boolean; value: string }
    | null
  >(null);
  const aiConfig = useAiStore((s) => s.config);
  const loadAiConfig = useAiStore((s) => s.loadConfig);
  const aiBusy = useAiStore((s) => s.activeRequestId !== null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const lastEmittedRef = useRef<string>('');
  // Holds the current image-insert handler so `editorProps` callbacks (created
  // once, before the handler exists) can reach it without a circular dependency.
  const insertImageRef = useRef<
    ((file: File, at?: number | null) => void) | null
  >(null);
  const insertRepoPathRef = useRef<
    ((repoPath: string, at?: number | null) => void) | null
  >(null);
  const pendingImageCountRef = useRef(0);
  // Keep blob URLs alive for the editor lifetime so Ctrl+Z can restore a
  // pre-upload preview without a broken image. Revoke only on unmount / failure.
  const blobUrlsRef = useRef<Set<string>>(new Set());
  // The editor is created once, so its callbacks must read the latest props
  // through refs instead of capturing them.
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  // Same reason as `onChangeRef`: `editorProps` is created once.
  const pushToastRef = useRef(pushToast);
  pushToastRef.current = pushToast;
  // The reminder decoration plugin is created once, so it reaches the current
  // React state through a ref instead of capturing a stale setter.
  const reminderEditRef = useRef<(from: number, to: number, value: string) => void>(
    () => undefined,
  );
  const editorInstanceRef = useRef<Editor | null>(null);
  reminderEditRef.current = (from, to, value) => {
    let anchor = { top: window.innerHeight / 3, left: window.innerWidth / 2 - 160 };
    const live = editorInstanceRef.current;
    if (live && !live.isDestroyed) {
      const coords = live.view.coordsAtPos(from);
      anchor = { top: coords.bottom, left: coords.left };
    }
    setReminderDraft({ mode: 'edit', from, to, value, anchor });
  };
  const activeRef = useRef(active);
  activeRef.current = active;
  const pathRef = useRef(tab.path);
  pathRef.current = tab.path;
  const assetPlacementRef = useRef(assetPlacement);
  assetPlacementRef.current = assetPlacement;
  const ghostAcceptRef = useRef<() => void>(() => undefined);
  const mathEditRef = useRef<(request: MathEditRequest) => void>(() => undefined);
  mathEditRef.current = (request) => {
    setMathDraft({
      mode: 'edit',
      pos: request.pos,
      displayMode: request.displayMode,
      value: request.value,
    });
  };

  useEffect(() => {
    void loadAiConfig();
  }, [loadAiConfig]);

  const editor = useEditor(
    {
      extensions: [
        StarterKit.configure({
          codeBlock: false,
          heading: { levels: [1, 2, 3, 4, 5, 6] },
          link: false,
          // Keep undo history generous for long writing sessions.
          undoRedo: { depth: 200 },
        }),
        CodeBlock,
        Link.configure({
          openOnClick: false,
          autolink: true,
          linkOnPaste: true,
          HTMLAttributes: { rel: 'noopener noreferrer', target: '_blank' },
        }),
        Placeholder.configure({
          placeholder: '开始写作。输入 # 标题、- 列表，或 / 打开命令…',
        }),
        GpTable.configure({ resizable: true, allowTableNodeSelection: true }),
        TableRow,
        TableHeader,
        TableCell,
        TaskList,
        TaskItem.configure({ nested: true }),
        RepoImage.configure({ documentPath: tab.path }),
        Highlight,
        RawBlock,
        RawInline,
        MathBlock.configure({
          onEdit: (request) => mathEditRef.current(request),
        }),
        InlineMath.configure({
          onEdit: (request) => mathEditRef.current(request),
        }),
        FindExtension,
        Callout,
        DetailsSummary,
        Details,
        AiGhost,
        SlashCommand,
        ReminderExtension.configure({
          onEdit: (from, to, value) => reminderEditRef.current(from, to, value),
        }),
        MarkdownInputRules,
        TabKeymap,
        ClipboardMarkdown,
    ClipboardImageCache.configure({ documentPath: tab.path }),
      ],
      content: tab.doc,
      editorProps: {
        attributes: {
          class: 'gp-prose',
          spellcheck: editorSpellCheck ? 'true' : 'false',
        },
        handlePaste: (view, event) => {
          // A code block accepts text only. Parsing rich/Markdown content here
          // would dispatch nodes the schema rejects; let the default paste put
          // the plain text in instead.
          if (view.state.selection.$from.parent.type.name === 'codeBlock') return false;

          const items = event.clipboardData?.items;
          if (items) {
            const images: File[] = [];
            for (const item of items) {
              if (item.type.startsWith('image/')) {
                const file = item.getAsFile();
                if (file) images.push(file);
              }
            }
            if (images.length > 0) {
              const hasText = Boolean(
                (event.clipboardData?.getData('text/html') ?? '').trim() ||
                  (event.clipboardData?.getData('text/plain') ?? '').trim(),
              );
              if (hasText) {
                // Word puts the document text and its pictures on the
                // clipboard separately. Append the pictures after the text has
                // been inserted; replacing everything with images would
                // silently discard the document body.
                window.setTimeout(() => {
                  for (const file of images) insertImageRef.current?.(file);
                }, 0);
                // Fall through to the normal text/HTML handling below.
              } else {
                event.preventDefault();
                for (const file of images) insertImageRef.current?.(file);
                return true;
              }
            }
          }

          // Prefer the exact slice this window copied: clipboard MIME types are
          // unreliable in WebViews, and this keeps every mark/image intact.
          const insertParsed = (parsed: PMNode[]) => {
            if (parsed.length === 0) return false;
            const { from, to } = view.state.selection;
            try {
              // A single paragraph is pasted inline; inserting it as a block
              // would split the paragraph the caret is currently in.
              if (parsed.length === 1 && parsed[0].type === 'paragraph') {
                const inline = (parsed[0].content ?? []).map((node) =>
                  view.state.schema.nodeFromJSON(node),
                );
                view.dispatch(view.state.tr.replaceWith(from, to, inline));
                return true;
              }
              const pmNodes = parsed.map((node) => view.state.schema.nodeFromJSON(node));
              view.dispatch(view.state.tr.replaceWith(from, to, pmNodes));
              return true;
            } catch {
              // The caret may sit in a context that cannot hold this content
              // (for example a table cell receiving a list). Let the browser's
              // default paste try instead of swallowing the event.
              return false;
            }
          };

          const markdown = event.clipboardData?.getData('text/markdown') ?? '';
          const plainText = event.clipboardData?.getData('text/plain') ?? '';
          const internal = readInternalCopy(plainText, markdown);
          if (internal && insertParsed(internal.doc.content)) {
            event.preventDefault();
            return true;
          }

          const insertMarkdown = (source: string) =>
            insertParsed(parseMarkdown(source).doc.content);

          if (markdown && insertMarkdown(markdown)) {
            event.preventDefault();
            return true;
          }

          // Rich HTML from another app (or the default browser copy) keeps
          // marks and images. Word needs its Office pseudo-lists converted
          // first; otherwise the body pastes but list structure is lost.
          const html = event.clipboardData?.getData('text/html');
          if (html && html.trim()) {
            if (isWordHtml(html)) {
              try {
                const normalized = normalizeWordHtml(html);
                const dom = new DOMParser().parseFromString(normalized, 'text/html');
                const parsedDoc = PMDOMParser.fromSchema(view.state.schema).parse(dom.body);
                const blocks = parsedDoc.content.toJSON() as PMNode[];
                if (
                  (parsedDoc.textContent.trim() || parsedDoc.content.childCount > 0) &&
                  insertParsed(blocks)
                ) {
                  event.preventDefault();
                  return true;
                }
              } catch {
                // Any odd Office markup falls back to the default rich paste.
              }
            }
            return false;
          }

          // Plain text still goes through our Markdown parser so pasted
          // Markdown source keeps its structure.
          const raw = event.clipboardData?.getData('text/plain') || '';
          if (!raw) return false;
          if (!/[#*_`>\-|\[\]!]/.test(raw) && !raw.includes('\n\n')) {
            return false;
          }
          if (insertMarkdown(raw)) {
            event.preventDefault();
            return true;
          }
          return false;
        },
        handleDrop: (view, event) => {
          const coords = view.posAtCoords({ left: event.clientX, top: event.clientY });
          const at = coords?.pos ?? null;

          const repoPath = event.dataTransfer?.getData(GP_REPO_PATH_MIME);
          if (repoPath) {
            event.preventDefault();
            insertRepoPathRef.current?.(repoPath, at);
            return true;
          }

          const files = event.dataTransfer?.files;
          if (!files || files.length === 0) return false;
          const images = Array.from(files).filter((f) => f.type.startsWith('image/'));
          if (images.length === 0) return false;
          event.preventDefault();
          for (const file of images) insertImageRef.current?.(file, at);
          return true;
        },
        // Links are not clickable while editing (that would fight text
        // selection), so Ctrl/Cmd+click opens them in the system browser.
        handleClick: (_view, _pos, event) => {
          if (!event.ctrlKey && !event.metaKey) return false;
          const anchor = (event.target as HTMLElement | null)?.closest('a');
          const href = anchor?.getAttribute('href');
          if (!href) return false;
          event.preventDefault();
          void api
            .openInBrowser(href)
            .catch((error: Error) =>
              pushToastRef.current({ kind: 'error', message: `打开链接失败：${error.message}` }),
            );
          return true;
        },
        handleKeyDown: (_view, event) => {
          const ghost = useAiStore.getState().suggestion;
          if (!ghost?.ghost || ghost.ownerPath !== pathRef.current || !activeRef.current) {
            return false;
          }
          if (event.key === 'Escape') {
            if (ghost.streaming) void useAiStore.getState().cancel();
            useAiStore.getState().dismiss();
            return true;
          }
          if (event.key === 'Tab' && !event.shiftKey) {
            ghostAcceptRef.current();
            return true;
          }
          return false;
        },
      },
      onUpdate: ({ editor: instance }) => {
        const json = instance.getJSON() as PMDoc;
        const signature = JSON.stringify(json);
        if (signature === lastEmittedRef.current) return;
        lastEmittedRef.current = signature;
        onChangeRef.current(json);
      },
    },
    // No deps: the component is remounted per tab via `key` in App, so the
    // editor instance must live for the whole component lifetime. Recreating it
    // here would leave effects holding a destroyed instance.
    [],
  );

  // Keep the editor in sync when the document is reloaded from disk.
  // Comparing against the last emitted signature avoids re-serializing the
  // whole document on every keystroke.
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const incoming = JSON.stringify(tab.doc);
    if (incoming === lastEmittedRef.current) return;
    lastEmittedRef.current = incoming;
    editor.commands.setContent(tab.doc, { emitUpdate: false });
  }, [editor, tab.doc]);

  // The toolbar's AI actions need to know whether anything is selected, and
  // ProseMirror does not re-render React on selection changes by itself.
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const sync = () => {
      const { from, to } = editor.state.selection;
      setHasSelection(from !== to);
    };
    // selectionUpdate only: a ghost decoration transaction must not cancel itself.
    const dropGhost = () => {
      sync();
      const { from } = editor.state.selection;
      const ghost = useAiStore.getState().suggestion;
      if (
        ghost?.ghost &&
        ghost.ownerPath === pathRef.current &&
        activeRef.current &&
        from !== ghost.from
      ) {
        if (ghost.streaming) void useAiStore.getState().cancel();
        useAiStore.getState().dismiss();
      }
    };
    sync();
    editor.on('selectionUpdate', dropGhost);
    editor.on('transaction', sync);
    return () => {
      editor.off('selectionUpdate', dropGhost);
      editor.off('transaction', sync);
    };
  }, [editor]);

  const suggestion = useAiStore((s) => s.suggestion);
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const mine = !!suggestion?.ghost && suggestion.ownerPath === tab.path;
    if (!mine || !active) {
      setAiGhost(editor.view, null);
      return;
    }
    if (suggestion.error) {
      pushToast({ kind: 'error', message: suggestion.error });
      useAiStore.getState().dismiss();
      return;
    }
    const size = editor.state.doc.content.size;
    const pos = Math.max(0, Math.min(suggestion.from, size));
    setAiGhost(editor.view, {
      text: suggestion.text,
      pos,
      streaming: suggestion.streaming,
    });
  }, [editor, suggestion, active, tab.path, pushToast]);

  const insertImageFile = useCallback(
    async (file: File, at?: number | null) => {
      if (!editor || editor.isDestroyed) return;
      if (file.size > MAX_ASSET_BYTES) {
        pushToast({ kind: 'error', message: '图片超过 64MB，无法导入' });
        return;
      }

      const blobUrl = URL.createObjectURL(file);
      blobUrlsRef.current.add(blobUrl);
      const alt = file.name || 'image';
      const docPath = tab.path;
      const chain = editor.chain().focus();
      if (typeof at === 'number') chain.setTextSelection(at);
      chain.setImage({ src: blobUrl, alt }).run();

      pendingImageCountRef.current += 1;
      beginPendingImage(docPath);

      try {
        const buffer = await file.arrayBuffer();
        const dataBase64 = bytesToBase64(new Uint8Array(buffer));
        const fileName = pasteFileName(file);
        const dir = assetDirFor(docPath, assetPlacementRef.current);
        const savedPath = await api.workspaceSaveAsset(fileName, dataBase64, dir);
        // `savedPath` is root-relative; Markdown resolves against the document dir.
        const src = toDocumentRelative(docPath, savedPath);
        if (editor.isDestroyed) {
          // Tab may have been closed/remounted while the upload finished — still
          // rewrite the store doc so a later save cannot see a stuck blob: URL.
          const live = useDocumentStore.getState().tabs.find((t) => t.path === docPath);
          if (live?.doc) updateDoc(docPath, patchDocImageSrc(live.doc, blobUrl, src));
        } else if (!replaceImageSrc(editor, blobUrl, src)) {
          insertRepoImage(editor, docPath, savedPath, alt);
        }
        onImageInserted();
        const remaining = pendingImageCountRef.current - 1;
        pushToast({
          kind: 'success',
          message:
            remaining > 0
              ? `图片已保存（还剩 ${remaining} 张）`
              : `图片已保存到 ${savedPath}`,
        });
        // Do not revoke here: undo history may still reference the blob URL.
      } catch (error) {
        if (!editor.isDestroyed) removeImageBySrc(editor, blobUrl);
        else {
          const live = useDocumentStore.getState().tabs.find((t) => t.path === docPath);
          if (live?.doc) {
            // Drop the failed preview from the store so save isn't blocked forever.
            updateDoc(docPath, removeDocImageSrc(live.doc, blobUrl));
          }
        }
        URL.revokeObjectURL(blobUrl);
        blobUrlsRef.current.delete(blobUrl);
        pushToast({ kind: 'error', message: `插入图片失败：${(error as Error).message}` });
      } finally {
        pendingImageCountRef.current = Math.max(0, pendingImageCountRef.current - 1);
        endPendingImage(docPath);
      }
    },
    [editor, onImageInserted, pushToast, tab.path, updateDoc],
  );

  useEffect(() => {
    const blobs = blobUrlsRef.current;
    return () => {
      for (const url of blobs) URL.revokeObjectURL(url);
      blobs.clear();
    };
  }, []);

  const insertExistingRepoImage = useCallback(
    (repoPath: string, at?: number | null) => {
      if (!editor || editor.isDestroyed) return;
      if (fileKind(repoPath) !== 'image') {
        pushToast({ kind: 'info', message: '只能把图片拖进编辑器' });
        return;
      }
      insertRepoImage(
        editor,
        tab.path,
        repoPath,
        repoPath.split('/').pop() ?? 'image',
        at,
      );
    },
    [editor, pushToast, tab.path],
  );

  // Keep the ref in sync so paste/drop handlers always use the latest closure.
  useEffect(() => {
    insertImageRef.current = (file, at) => void insertImageFile(file, at);
    insertRepoPathRef.current = (repoPath, at) => insertExistingRepoImage(repoPath, at);
  }, [insertImageFile, insertExistingRepoImage]);

  useEffect(() => {
    editorInstanceRef.current = editor;
  }, [editor]);

  // Rename/move updates `tab.path` without remounting; keep image resolution in sync.
  useEffect(() => {
    setRepoImageDocumentPath(editor, tab.path);
    pathRef.current = tab.path;
  }, [editor, tab.path]);

  const handlePickImage = useCallback(async () => {
    if (!editor || editor.isDestroyed) return;
    try {
      const picked = await api.dialogPickFile('选择图片');
      if (!picked) return;
      const fileName = picked.split(/[\\/]/).pop() ?? 'image.png';
      const dir = assetDirFor(tab.path, assetPlacementRef.current);
      const relative = await api.workspaceImportAsset(picked, dir, fileName);
      insertRepoImage(editor, tab.path, relative, fileName);
      onImageInserted();
      pushToast({ kind: 'success', message: `图片已保存到 ${relative}` });
    } catch (error) {
      pushToast({ kind: 'error', message: `插入图片失败：${(error as Error).message}` });
    }
  }, [editor, onImageInserted, pushToast, tab.path]);

  // Keep spellcheck in sync when settings change (editorProps are one-shot).
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    editor.view.dom.setAttribute('spellcheck', editorSpellCheck ? 'true' : 'false');
  }, [editor, editorSpellCheck]);

  const openLinkPrompt = useCallback(() => {
    if (!editor) return;
    const previous = editor.getAttributes('link').href as string | undefined;
    setLinkValue(previous ?? '');
    try {
      const { from, to } = editor.state.selection;
      const start = editor.view.coordsAtPos(from);
      const end = editor.view.coordsAtPos(to);
      setLinkAnchor({
        top: Math.max(start.bottom, end.bottom),
        left: Math.min(start.left, end.left),
      });
    } catch {
      setLinkAnchor({ top: window.innerHeight / 3, left: window.innerWidth / 2 - 160 });
    }
    setLinkPromptOpen(true);
  }, [editor]);

  const openMathDialog = useCallback((displayMode: boolean) => {
    setMathDraft({ mode: 'create', displayMode });
  }, []);

  const confirmMath = useCallback(
    (value: string) => {
      if (!editor || !mathDraft) return;
      if (!value) {
        setMathDraft(null);
        return;
      }
      if (mathDraft.mode === 'edit') {
        const nodeType = mathDraft.displayMode ? 'mathBlock' : 'inlineMath';
        const node = editor.state.doc.nodeAt(mathDraft.pos);
        if (node && node.type.name === nodeType) {
          editor
            .chain()
            .focus()
            .command(({ tr }) => {
              tr.setNodeMarkup(mathDraft.pos, undefined, { value });
              return true;
            })
            .run();
        }
      } else if (mathDraft.displayMode) {
        editor
          .chain()
          .focus()
          .insertContent({ type: 'mathBlock', attrs: { value } })
          .run();
      } else {
        editor
          .chain()
          .focus()
          .insertContent({ type: 'inlineMath', attrs: { value } })
          .run();
      }
      setMathDraft(null);
    },
    [editor, mathDraft],
  );

  const removeMath = useCallback(() => {
    if (!editor || !mathDraft || mathDraft.mode !== 'edit') return;
    const node = editor.state.doc.nodeAt(mathDraft.pos);
    if (!node) {
      setMathDraft(null);
      return;
    }
    editor
      .chain()
      .focus()
      .deleteRange({ from: mathDraft.pos, to: mathDraft.pos + node.nodeSize })
      .run();
    setMathDraft(null);
  }, [editor, mathDraft]);

  // Heading texts double as the outline shown to the model, so it knows where
  // the selection sits without receiving the whole document.
  const headings = useMemo(() => {
    const result: string[] = [];
    for (const node of tab.doc.content) {
      if (node.type === 'heading' && node.content) {
        const text = node.content.map((child) => child.text ?? '').join('').trim();
        if (text) result.push(text);
      }
    }
    return result;
  }, [tab.doc]);

  /** Characters of surrounding text sent with each request. */
  const CONTEXT_CHARS = 500;

  const runAiAction = useCallback(
    (scene: AiScene) => {
      if (!editor) return;
      const { from, to } = editor.state.selection;

      // No selection: continue from the caret as ghost text. Tab accepts it.
      if (scene === 'continue' && from === to) {
        const $pos = editor.state.doc.resolve(from);
        const blockStart = $pos.start();
        const beforeCaret = editor.state.doc.textBetween(blockStart, from, '\n', '\n');
        const beforeBlock = editor.state.doc.textBetween(0, blockStart, '\n', '\n');
        const after = editor.state.doc.textBetween(from, editor.state.doc.content.size, '\n', '\n');
        let selectionText = beforeCaret.trim();
        let contextBefore = beforeBlock.slice(Math.max(0, beforeBlock.length - CONTEXT_CHARS));
        if (!selectionText) {
          const tail = beforeBlock.trimEnd();
          selectionText = tail.slice(Math.max(0, tail.length - 800));
          const cut = Math.max(0, tail.length - selectionText.length);
          contextBefore = tail.slice(Math.max(0, cut - CONTEXT_CHARS), cut);
        }
        if (!selectionText.trim()) {
          pushToast({ kind: 'info', message: '光标前没有可续写的内容' });
          return;
        }
        void useAiStore.getState().runSelection({
          scene,
          selection: selectionText,
          contextBefore,
          contextAfter: after.slice(0, CONTEXT_CHARS),
          documentTitle: tab.title,
          headings,
          from,
          to,
          ghost: true,
          ownerPath: tab.path,
          blockRange: null,
          documentSignature: JSON.stringify(editor.getJSON()),
        });
        // The toolbar click blurs the editor; put focus back so Tab / Esc land here.
        editor.chain().setTextSelection({ from, to }).focus().run();
        return;
      }

      const payload = extractSelection(editor, from, to);
      if (!payload.text.trim()) {
        pushToast({ kind: 'info', message: '请先选中一段文字' });
        return;
      }

      // Context comes from the plain-text projection of the document: those
      // offsets are what the model expects, and it keeps the prompt free of
      // editor-only node types.
      const fullText = editor.state.doc.textBetween(0, editor.state.doc.content.size, '\n', '\n');
      const plainFrom = editor.state.doc.textBetween(0, from, '\n', '\n').length;
      const plainTo = plainFrom + editor.state.doc.textBetween(from, to, '\n', '\n').length;

      void useAiStore.getState().runSelection({
        scene,
        selection: payload.text,
        contextBefore: fullText.slice(Math.max(0, plainFrom - CONTEXT_CHARS), plainFrom),
        contextAfter: fullText.slice(plainTo, plainTo + CONTEXT_CHARS),
        documentTitle: tab.title,
        headings,
        from,
        to,
        blockRange: payload.isBlock
          ? { startIndex: payload.startIndex, endIndex: payload.endIndex }
          : null,
        ownerPath: tab.path,
        documentSignature: JSON.stringify(editor.getJSON()),
      });
    },
    [editor, tab.title, tab.path, headings, pushToast],
  );

  const applyAiSuggestion = useCallback(
    (text: string, from: number, to: number) => {
      if (!editor) return;
      const suggestion = useAiStore.getState().suggestion;
      const scene = suggestion?.scene;

      // Positions were captured when the request started. If the document has
      // changed since then, replacing that range would overwrite unrelated
      // text — refuse and let the user regenerate.
      if (
        suggestion?.documentSignature &&
        JSON.stringify(editor.getJSON()) !== suggestion.documentSignature
      ) {
        pushToast({
          kind: 'error',
          message: '文档在生成期间已修改，为避免覆盖新内容，本次结果未应用',
        });
        useAiStore.getState().dismiss();
        return;
      }

      // Models often restate the last sentence before continuing. The prompt
      // asks them not to, but a deterministic trim is the only way to guarantee
      // the user never sees duplicated text.
      let source = text;
      if (scene === 'continue' && suggestion?.original) {
        source = stripRepeatedPrefix(source, suggestion.original);
        if (!source.trim()) return;
      }

      // The model answers in Markdown, so the result goes through the same
      // parser the file loader uses. Inserting the raw string would collapse
      // newlines and drop list/heading structure.
      const parsed: PMNode[] = parseMarkdown(source).doc.content;
      // Models often wrap a whole document in a ```markdown fence; inserting
      // that literally would give the user one grey code block.
      const nodes = unwrapMarkdownFence(parsed);
      if (nodes.length === 0) return;

      const chain = editor.chain().focus();

      // Ghost text sits at the caret, so accepting it writes there rather than
      // after the whole top-level block.
      if (suggestion?.ghost) {
        if (nodes.length === 1 && nodes[0].type === 'paragraph' && nodes[0].content?.length) {
          chain.insertContentAt(to, nodes[0].content).run();
          return;
        }
        chain.insertContentAt(to, nodes).run();
        return;
      }

      if (scene === 'continue') {
        const $to = editor.state.doc.resolve(to);
        const insertAt = $to.depth >= 1 ? $to.after(1) : to;
        chain.insertContentAt(insertAt, nodes).run();
        return;
      }

      // Whole blocks were selected: replace exactly those blocks. Using the
      // block range instead of the raw text range is what keeps a translated
      // ordered list an ordered list — the raw range starts inside the first
      // item and ends inside the last one, so replacing it would leave the
      // list wrapper behind with a single merged item.
      if (suggestion?.blockRange) {
        const { startIndex, endIndex } = suggestion.blockRange;
        const range = blockRange(editor, startIndex, endIndex);
        // Models drop structural markers often enough that a polished task
        // list comes back as one item plus bare paragraphs, and a blockquote as
        // plain paragraphs. When the answer has one line per original text
        // block, the wording is mapped back onto the original tree so the
        // checkboxes, nesting and quote markers survive.
        const restored =
          scene && STRUCTURE_SCENES.has(scene)
            ? restoreBlockStructure(blockNodes(editor, startIndex, endIndex), nodes)
            : null;
        chain.insertContentAt(range, restored ?? nodes).run();
        return;
      }

      // Partial selection inside one block: if the model returned a single
      // paragraph, splice its inline content; otherwise fall back to blocks.
      if (nodes.length === 1 && nodes[0].type === 'paragraph' && nodes[0].content) {
        chain.insertContentAt({ from, to }, nodes[0].content).run();
        return;
      }
      if (nodes.length === 1 && nodes[0].type === 'text') {
        chain.insertContentAt({ from, to }, nodes).run();
        return;
      }
      chain.insertContentAt({ from, to }, nodes).run();
    },
    [editor],
  );

  ghostAcceptRef.current = () => {
    const current = useAiStore.getState().suggestion;
    if (!current?.ghost || !current.text.trim()) return;
    if (editor && !editor.isDestroyed) setAiGhost(editor.view, null);
    if (current.streaming) void useAiStore.getState().cancel();
    applyAiSuggestion(current.text, current.from, current.to);
    useAiStore.getState().dismiss();
  };

  const applyLink = useCallback(() => {
    if (!editor) return;
    const url = linkValue.trim();
    if (!url) {
      editor.chain().focus().extendMarkRange('link').unsetLink().run();
    } else {
      const href = /^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith('#') ? url : `https://${url}`;
      editor.chain().focus().extendMarkRange('link').setLink({ href }).run();
    }
    setLinkPromptOpen(false);
  }, [editor, linkValue]);

  // Reminders only work on task items. If the cursor sits in a plain paragraph,
  // convert that paragraph instead of silently inserting a marker the backend
  // would never see.
  const openReminderDialog = useCallback(() => {
    if (!editor) return;

    // A line supports one reminder. Adding a second marker would render a chip
    // the backend silently ignores, so send the user to the existing one.
    const { $from } = editor.state.selection;
    const currentBlock = editor.state.doc.textBetween(
      $from.start($from.depth),
      $from.end($from.depth),
      '\n',
      '\n',
    );
    if (/@(?:提醒|remind)\s*\(/i.test(currentBlock)) {
      pushToast({ kind: 'info', message: '这一行已经有提醒，点击时间胶囊即可修改' });
      return;
    }

    let convert = false;
    if (!editor.isActive('taskItem')) {
      const canConvert = editor.can().chain().focus().toggleTaskList().run();
      if (!canConvert) {
        pushToast({
          kind: 'info',
          message: '提醒需要放在任务项中，请把光标放在段落里再试',
        });
        return;
      }
      // Convert only after the user confirms; cancelling the dialog should not
      // silently turn their paragraph into a task item.
      convert = true;
    }
    setReminderDraft({ mode: 'create', convert, anchor: caretAnchor(editor) });
  }, [editor, pushToast]);

  const confirmReminder = useCallback(
    (value: string) => {
      if (!editor || !reminderDraft) return;
      const marker = `@提醒(${value.replace('T', ' ')})`;

      if (reminderDraft.mode === 'edit') {
        editor
          .chain()
          .focus()
          .insertContentAt({ from: reminderDraft.from, to: reminderDraft.to }, marker)
          .run();
      } else {
        if (reminderDraft.convert) {
          editor.chain().focus().toggleTaskList().run();
        }
        // Put the marker at the end of the current task text rather than at the
        // caret, which may sit before the text the user just typed.
        const { $from } = editor.state.selection;
        const end = $from.end($from.depth);
        editor
          .chain()
          .focus()
          .insertContentAt(end, ` ${marker}`)
          .run();
      }
      setReminderDraft(null);
    },
    [editor, reminderDraft],
  );

  const removeReminder = useCallback(() => {
    if (!editor || !reminderDraft || reminderDraft.mode !== 'edit') return;
    editor
      .chain()
      .focus()
      .deleteRange({ from: reminderDraft.from, to: reminderDraft.to })
      .run();
    setReminderDraft(null);
  }, [editor, reminderDraft]);

  // Keep the outline highlight in sync with what is actually on screen, so the
  // panel tracks scrolling instead of only reacting to clicks.
  useEffect(() => {
    const container = scrollRef.current;
    if (!editor || editor.isDestroyed || !container || !outlineVisible) return;

    let frame = 0;
    const update = () => {
      frame = 0;
      const headings: { pos: number; top: number }[] = [];
      editor.state.doc.descendants((node, pos) => {
        if (node.type.name !== 'heading') return;
        const dom = editor.view.nodeDOM(pos);
        if (!(dom instanceof HTMLElement)) return;
        headings.push({ pos, top: dom.getBoundingClientRect().top });
      });
      if (headings.length === 0) return;
      // The active section is the last heading whose top has passed the
      // container's top edge (plus a small reading offset).
      const threshold = container.getBoundingClientRect().top + 24;
      let current = headings[0].pos;
      for (const heading of headings) {
        if (heading.top <= threshold) current = heading.pos;
        else break;
      }
      setActiveHeadingPos((previous) => (previous === current ? previous : current));
    };

    const onScroll = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(update);
    };

    update();
    container.addEventListener('scroll', onScroll, { passive: true });
    // Editing shifts heading positions, so recompute after each transaction
    // instead of re-registering this effect on every keystroke.
    editor.on('update', onScroll);
    return () => {
      container.removeEventListener('scroll', onScroll);
      editor.off('update', onScroll);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [editor, outlineVisible]);

  // Ctrl+J opens the AI instruction bar, matching the toolbar button.
  useEffect(() => {
    if (!active || !aiConfig?.enabled) return;
    const handler = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'j') return;
      event.preventDefault();
      setAiPromptOpen((open) => !open);
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [active, aiConfig?.enabled]);

  // Jump to a heading requested from outside the editor (e.g. a citation in
  // the repository Q&A panel). The event carries the heading text because the
  // caller only knows the Markdown anchor, not the ProseMirror position.
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<{ path: string; section: string | null }>).detail;
      if (!detail || detail.path !== tab.path) return;
      const target = detail.section?.trim().toLowerCase();
      if (!target) return;

      let found: number | null = null;
      editor.state.doc.descendants((node, pos) => {
        if (found !== null || node.type.name !== 'heading') return;
        const text = node.textContent.trim().toLowerCase();
        if (text === target) found = pos;
      });
      if (found === null) return;

      editor.chain().focus().setTextSelection(found + 1).run();
      const dom = editor.view.nodeDOM(found);
      if (dom instanceof HTMLElement) {
        dom.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
      setActiveHeadingPos(found);
    };
    window.addEventListener('gp-jump-heading', handler);
    return () => window.removeEventListener('gp-jump-heading', handler);
  }, [editor, tab.path]);

  // Jump to a reminder requested from the reminder center. The backend gives us
  // a line number, but the editor has no source-line map; matching the task
  // text is both stable and what the user recognises.
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const handler = (event: Event) => {
      const detail = (
        event as CustomEvent<{ path: string; line: number; text?: string; handled?: boolean }>
      ).detail;
      if (!detail || detail.path !== tab.path) return;
      const target = detail.text?.trim().toLowerCase();
      if (!target) return;

      let found: number | null = null;
      editor.state.doc.descendants((node, pos) => {
        if (found !== null) return;
        if (node.type.name !== 'taskItem') return;
        if (node.textContent.trim().toLowerCase().includes(target)) found = pos;
      });
      if (found === null) {
        editor.state.doc.descendants((node, pos) => {
          if (found !== null) return;
          if (!node.isTextblock) return;
          if (node.textContent.trim().toLowerCase().includes(target)) found = pos;
        });
      }
      if (found === null) return;

      editor.chain().focus().setTextSelection(found + 1).run();
      const dom = editor.view.nodeDOM(found);
      if (dom instanceof HTMLElement) {
        dom.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
      // Tell the caller the jump succeeded so it stops retrying.
      detail.handled = true;
    };
    window.addEventListener('gp-jump-line', handler);
    return () => window.removeEventListener('gp-jump-line', handler);
  }, [editor, tab.path]);

  // Publish review clicked an issue: move the caret to the reported source
  // line and flash the block so it is obvious where the problem is.
  useEffect(() => {
    if (!editor || editor.isDestroyed || tab.sourceMode) return;
    const handler = (event: Event) => {
      const jump = (event as CustomEvent<SourceJump>).detail;
      if (!jump || jump.path !== tab.path || !activeRef.current || jump.handled) return;
      const target = findSourceJumpTarget(editor, tab, jump);
      if (!target) return;

      editor.chain().focus().setTextSelection(target.selection).run();
      const node = editor.view.nodeDOM(target.nodePos);
      const dom = node instanceof HTMLElement ? node : (node?.parentElement ?? null);
      if (dom) {
        dom.scrollIntoView({ behavior: 'smooth', block: 'center' });
        dom.classList.remove('gp-jump-flash');
        // Restart the animation when the same row is clicked twice.
        void dom.offsetWidth;
        dom.classList.add('gp-jump-flash');
        window.setTimeout(() => dom.classList.remove('gp-jump-flash'), 1600);
      }
      // Tell the caller the jump succeeded so it stops retrying.
      jump.handled = true;
    };
    window.addEventListener('gp-jump-source-line', handler);
    return () => window.removeEventListener('gp-jump-source-line', handler);
  }, [editor, tab.path, tab.savedContent, tab.frontMatter, tab.sourceMode]);


  // Find & replace


  // Mirror the plugin state into React so the bar can show "3/12".
  // The comparison guard matters: a transaction fires on every keystroke, and
  // storing a fresh object each time would re-render on every one of them.
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const sync = () => {
      const current = findPluginKey.getState(editor.state);
      const count = current?.matches.length ?? 0;
      const activeIndex = current?.activeIndex ?? 0;
      setFindState((previous) =>
        previous.count === count && previous.activeIndex === activeIndex
          ? previous
          : { count, activeIndex },
      );
    };
    sync();
    editor.on('transaction', sync);
    return () => {
      editor.off('transaction', sync);
    };
  }, [editor]);

  const applyFind = useCallback(
    (query: string, activeIndex = 0) => {
      if (!editor) return;
      editor.view.dispatch(
        editor.state.tr.setMeta(findPluginKey, { query, activeIndex }).setMeta('addToHistory', false),
      );
    },
    [editor],
  );

  const selectMatch = useCallback(
    (index: number) => {
      if (!editor) return;
      const current = findPluginKey.getState(editor.state);
      if (!current || current.matches.length === 0) return;
      const total = current.matches.length;
      const next = ((index % total) + total) % total;
      const match = current.matches[next];
      // Move the selection without focusing the editor: the find input must keep
      // focus so Enter can step through hits repeatedly.
      editor.view.dispatch(
        editor.state.tr
          .setMeta(findPluginKey, { activeIndex: next })
          .setMeta('addToHistory', false)
          .setSelection(TextSelection.create(editor.state.doc, match.from, match.to)),
      );
      const dom = editor.view.domAtPos(match.from).node;
      const element = dom instanceof HTMLElement ? dom : dom.parentElement;
      element?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    },
    [editor],
  );

  const stepMatch = useCallback(
    (delta: number) => {
      if (!editor) return;
      const current = findPluginKey.getState(editor.state);
      if (!current) return;
      selectMatch(current.activeIndex + delta);
    },
    [editor, selectMatch],
  );

  const replaceCurrent = useCallback(() => {
    if (!editor) return;
    const current = findPluginKey.getState(editor.state);
    if (!current || current.matches.length === 0) return;
    const match = current.matches[current.activeIndex];
    // Do not steal focus from the FindBar — continuous replace needs it.
    const { tr } = editor.state;
    tr.insertText(findReplace, match.from, match.to);
    editor.view.dispatch(tr);
    applyFind(findQuery, current.activeIndex);
  }, [editor, findReplace, findQuery, applyFind]);

  const replaceAll = useCallback(() => {
    if (!editor) return;
    const current = findPluginKey.getState(editor.state);
    if (!current || current.matches.length === 0) return;
    // Apply from the end so earlier positions stay valid. Keep FindBar focused.
    let tr = editor.state.tr;
    for (let index = current.matches.length - 1; index >= 0; index -= 1) {
      const match = current.matches[index];
      tr = tr.insertText(findReplace, match.from, match.to);
    }
    editor.view.dispatch(tr);
    applyFind(findQuery, 0);
  }, [editor, findReplace, findQuery, applyFind]);

  const closeFind = useCallback(() => {
    setFindOpen(false);
    applyFind('');
    editor?.commands.focus();
  }, [editor, applyFind]);

  // Escape must close the bar even after focus moved into the editor (e.g. after
  // "replace all"), so it is handled at the window level rather than on the bar.
  useEffect(() => {
    if (!active || !findOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      closeFind();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [active, findOpen, closeFind]);

  // Global shortcuts that must work even when focus is outside the editor.
  // Only the active keep-alive tab may register — otherwise Ctrl+S would save
  // every open document at once.
  useEffect(() => {
    if (!active) return;
    const handler = (event: KeyboardEvent) => {
      const mod = event.ctrlKey || event.metaKey;
      if (!mod) return;
      if (event.key.toLowerCase() === 's') {
        event.preventDefault();
        onSave();
      }
      if (event.key.toLowerCase() === 'k' && editor?.isFocused) {
        event.preventDefault();
        openLinkPrompt();
      }
      if (event.key.toLowerCase() === 'f' && !tab.sourceMode) {
        event.preventDefault();
        // Seed the query from the current selection when it is a single line.
        if (editor && !editor.state.selection.empty) {
          const { from, to } = editor.state.selection;
          const selected = editor.state.doc.textBetween(from, to, '\n', '\n');
          if (selected && !selected.includes('\n')) {
            setFindQuery(selected);
            applyFind(selected, 0);
          }
        }
        setFindOpen(true);
      }
      if (event.key.toLowerCase() === 'h' && !tab.sourceMode) {
        event.preventDefault();
        if (editor && !editor.state.selection.empty) {
          const { from, to } = editor.state.selection;
          const selected = editor.state.doc.textBetween(from, to, '\n', '\n');
          if (selected && !selected.includes('\n')) {
            setFindQuery(selected);
            applyFind(selected, 0);
          }
        }
        setFindReplaceVisible(true);
        setFindOpen(true);
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [active, editor, onSave, openLinkPrompt, tab.sourceMode, applyFind]);

  if (tab.sourceMode) {
    return (
      <div className="flex h-full flex-col">
        {tab.externalConflict && (
          <ExternalChangeBanner
            title={tab.title}
            onReload={() => void reloadDocument(tab.path)}
            onOverwrite={() =>
              void saveDocument(tab.path, { force: true }).catch((error: Error) =>
                pushToast({ kind: 'error', message: `覆盖失败：${error.message}` }),
              )
            }
            onDismiss={() => clearExternalConflict(tab.path)}
          />
        )}
        {!tab.externalConflict && tab.saveError && (
          <SaveErrorBanner title={tab.title} message={tab.saveError} onRetry={onSave} />
        )}
        <EditorToolbar
          editor={editor}
          sourceMode
          onToggleSource={onToggleSource}
          onPickImage={handlePickImage}
          onOpenLink={openLinkPrompt}
        />
        <div className="min-h-0 flex-1">
          <TextEditor
            path={tab.path}
            value={tab.sourceText}
            active={active}
            onChange={onSourceChange}
            onSave={onSave}
            languageLabel="Markdown 源码"
          />
        </div>
        <EditorStatusBar
          editor={editor}
          sourceMode
          sourceText={tab.sourceText}
          saving={tab.saving}
          dirty={tab.dirty}
          saveError={tab.saveError}
        />
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col" style={{ background: 'var(--gp-paper)' }}>
      {tab.externalConflict && (
        <ExternalChangeBanner
          title={tab.title}
          onReload={() => void reloadDocument(tab.path)}
          onOverwrite={() =>
            void saveDocument(tab.path, { force: true }).catch((error: Error) =>
              pushToast({ kind: 'error', message: `覆盖失败：${error.message}` }),
            )
          }
          onDismiss={() => clearExternalConflict(tab.path)}
        />
      )}
      {!tab.externalConflict && tab.saveError && (
        <SaveErrorBanner title={tab.title} message={tab.saveError} onRetry={onSave} />
      )}
      <EditorToolbar
        editor={editor}
        sourceMode={false}
        onToggleSource={onToggleSource}
        onPickImage={handlePickImage}
        onOpenLink={openLinkPrompt}
        onInsertReminder={openReminderDialog}
        onInsertMath={openMathDialog}
        outlineVisible={outlineVisible}
        onToggleOutline={toggleOutline}
        onAiAction={aiConfig?.enabled ? runAiAction : undefined}
        onOpenAi={aiConfig?.enabled ? () => setAiPromptOpen(true) : undefined}
        aiBusy={aiBusy}
        hasSelection={hasSelection}
      />
      {tab.hasUnsupportedContent && (
        <div
          className="flex items-center gap-2 border-b px-4 py-1.5 text-[11px]"
          style={{
            borderColor: 'var(--gp-border)',
            background: 'color-mix(in srgb, var(--gp-warning) 12%, var(--gp-paper))',
            color: 'var(--gp-warning)',
          }}
        >
          本文含暂不可可视化编辑的语法（如脚注 / 原始 HTML），已原样保留。建议用源码模式审阅相关段落。
          <button
            type="button"
            className="ml-auto underline"
            style={{ color: 'var(--gp-text)' }}
            onClick={onToggleSource}
          >
            打开源码
          </button>
        </div>
      )}
      <FrontMatterPanel
        path={tab.path}
        value={tab.frontMatter}
        onChange={(value) => updateFrontMatter(tab.path, value)}
      />
      <div className="flex min-h-0 flex-1">
        {outlineVisible && (
          <div
            className="gp-outline w-52 shrink-0 overflow-hidden border-r"
            style={{ borderColor: 'var(--gp-border)', background: 'var(--gp-bg-muted)' }}
          >
            <OutlinePanel
              doc={tab.doc}
              activePos={activeHeadingPos}
              onJump={(pos) => {
                if (!editor) return;
                // Place the caret inside the heading, then scroll its DOM node
                // into view. `scrollIntoView` is used instead of a manual
                // scrollTop calculation so it works regardless of nesting.
                editor.chain().focus().setTextSelection(pos + 1).run();
                const dom = editor.view.nodeDOM(pos);
                if (dom instanceof HTMLElement) {
                  dom.scrollIntoView({ behavior: 'smooth', block: 'start' });
                }
                setActiveHeadingPos(pos);
              }}
            />
          </div>
        )}

        <div className="relative min-w-0 flex-1">
          {/* The toolbars are anchored to the document, so they live inside the
              scroll container and move with the content they belong to. */}
          <div ref={scrollRef} className="gp-editor-scroll relative h-full overflow-auto px-8">
            <div
              className="mx-auto"
              style={{ maxWidth: editorMaxWidth, fontSize: `${editorFontSize}px` }}
            >
              <div className="gp-editor">
                <EditorContent editor={editor} />
              </div>
            </div>
            <TableToolbar editor={editor} />
            <CodeBlockToolbar editor={editor} />
            <ImageToolbar editor={editor} />
            {active && (
              <SlashMenu
                editor={editor}
                onInsertReminder={openReminderDialog}
                onInsertMath={openMathDialog}
                onInsertImage={() => void handlePickImage()}
              />
            )}
            <AiSuggestionDialog
              editor={editor}
              ownerPath={tab.path}
              onAccept={applyAiSuggestion}
            />
          </div>
          {findOpen && (
            <FindBar
              query={findQuery}
              onQueryChange={(value) => {
                setFindQuery(value);
                applyFind(value, 0);
              }}
              replaceValue={findReplace}
              onReplaceChange={setFindReplace}
              showReplace={findReplaceVisible}
              onToggleReplace={() => setFindReplaceVisible((visible) => !visible)}
              matchCount={findState.count}
              activeIndex={findState.activeIndex}
              onPrev={() => stepMatch(-1)}
              onNext={() => stepMatch(1)}
              onReplace={replaceCurrent}
              onReplaceAll={replaceAll}
              onClose={closeFind}
            />
          )}
        </div>
      </div>

      <SelectionBubbleMenu
        editor={editor}
        onOpenLink={openLinkPrompt}
        onAiAction={aiConfig?.enabled ? runAiAction : undefined}
        aiBusy={aiBusy}
      />
      <AiPromptBar
        editor={editor}
        open={aiPromptOpen}
        onClose={() => setAiPromptOpen(false)}
        documentTitle={tab.title}
        doc={tab.doc}
        ownerPath={tab.path}
      />

      <EditorStatusBar
        editor={editor}
        sourceMode={false}
        sourceText={tab.sourceText}
        saving={tab.saving}
        dirty={tab.dirty}
        saveError={tab.saveError}
      />

      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) void insertImageFile(file);
          event.target.value = '';
        }}
      />

      {reminderDraft && (
        <ReminderDialog
          mode={reminderDraft.mode}
          initialValue={reminderDraft.mode === 'edit' ? reminderDraft.value : undefined}
          anchor={reminderDraft.anchor}
          onCancel={() => setReminderDraft(null)}
          onConfirm={confirmReminder}
          onRemove={reminderDraft.mode === 'edit' ? removeReminder : undefined}
        />
      )}

      {mathDraft && (
        <MathEditDialog
          displayMode={mathDraft.displayMode}
          initialValue={mathDraft.mode === 'edit' ? mathDraft.value : ''}
          onCancel={() => setMathDraft(null)}
          onConfirm={confirmMath}
          onRemove={mathDraft.mode === 'edit' ? removeMath : undefined}
        />
      )}

      {linkPromptOpen && (
        <LinkPopover
          value={linkValue}
          onChange={setLinkValue}
          onApply={applyLink}
          onRemove={() => {
            editor?.chain().focus().extendMarkRange('link').unsetLink().run();
            setLinkPromptOpen(false);
          }}
          onClose={() => setLinkPromptOpen(false)}
          anchor={linkAnchor}
        />
      )}
    </div>
  );
}

export type { Editor };
