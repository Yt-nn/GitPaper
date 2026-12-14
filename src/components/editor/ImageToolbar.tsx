import { useEffect, useState } from 'react';
import type { Editor } from '@tiptap/react';
import { NodeSelection } from '@tiptap/pm/state';
import type { Node as PMNode } from '@tiptap/pm/model';
import { Columns2, Copy, FolderOpen, Image as ImageIcon, Rows3, Trash2 } from 'lucide-react';
import { toRepoRelative } from '../../editor/asset-path';
import * as api from '../../services/api';
import { useAppStore } from '../../stores/app-store';
import { useDocumentStore } from '../../stores/document-store';

interface ImageToolbarProps {
  editor: Editor | null;
}

interface Position {
  top: number;
  left: number;
}

interface ImageContext {
  /** Rendered width in px; null means the natural size. */
  width: number | null;
  /** Images sharing the paragraph with the selected one. */
  rowCount: number;
  /** The next block is a paragraph made only of images. */
  canMergeNext: boolean;
}

const PRESETS = [25, 50, 75];

function isImageOnlyParagraph(node: PMNode | null): boolean {
  if (!node || node.type.name !== 'paragraph') return false;
  let hasImage = false;
  let clean = true;
  node.forEach((child) => {
    if (child.type.name === 'image') hasImage = true;
    else if (!(child.isText && !child.text?.trim())) clean = false;
  });
  return hasImage && clean;
}

function collectImages(node: PMNode): PMNode[] {
  const images: PMNode[] = [];
  node.forEach((child) => {
    if (child.type.name === 'image') images.push(child);
  });
  return images;
}

/**
 * Floating controls for a selected image: free resize (via the corner handles),
 * column width presets, alt text and delete.
 *
 * Resizing stores a pixel width on the node, which the serializer writes into
 * `<img width="…">` so GitHub renders the same size. Several resized images in
 * one paragraph flow side by side, which is how「分栏」is expressed in Markdown.
 */
export function ImageToolbar({ editor }: ImageToolbarProps) {
  const [position, setPosition] = useState<Position | null>(null);
  const [context, setContext] = useState<ImageContext | null>(null);
  const [alt, setAlt] = useState('');
  const [src, setSrc] = useState('');
  const pushToast = useAppStore((s) => s.pushToast);
  const activePath = useDocumentStore((s) => s.activePath);

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;

    const update = () => {
      const selection = editor.state.selection;
      if (!(selection instanceof NodeSelection) || selection.node.type.name !== 'image') {
        setPosition(null);
        return;
      }
      const dom = editor.view.nodeDOM(selection.from);
      if (!(dom instanceof HTMLElement)) {
        setPosition(null);
        return;
      }
      const rect = dom.getBoundingClientRect();
      const host = editor.view.dom.getBoundingClientRect();
      const next = {
        top: rect.top - host.top - 36,
        left: Math.max(0, rect.left - host.left),
      };
      setPosition((previous) =>
        previous && previous.top === next.top && previous.left === next.left ? previous : next,
      );
      setAlt(String(selection.node.attrs.alt ?? ''));
      setSrc(String(selection.node.attrs.src ?? ''));

      const $from = editor.state.doc.resolve(selection.from);
      const rowCount =
        $from.depth >= 1 && $from.parent.type.name === 'paragraph'
          ? collectImages($from.parent).length || 1
          : 1;
      let canMergeNext = false;
      if ($from.depth === 1) {
        const nextBlock = editor.state.doc.nodeAt($from.after(1));
        canMergeNext = isImageOnlyParagraph(nextBlock);
      }
      const width = Number(selection.node.attrs.width);
      const nextContext: ImageContext = {
        width: Number.isFinite(width) && width > 0 ? width : null,
        rowCount,
        canMergeNext,
      };
      setContext((previous) =>
        previous &&
        previous.width === nextContext.width &&
        previous.rowCount === nextContext.rowCount &&
        previous.canMergeNext === nextContext.canMergeNext
          ? previous
          : nextContext,
      );
    };

    update();
    editor.on('selectionUpdate', update);
    editor.on('transaction', update);
    return () => {
      editor.off('selectionUpdate', update);
      editor.off('transaction', update);
    };
  }, [editor]);

  if (!editor || !position) return null;

  const contentWidth = () => editor.view.dom.clientWidth;

  /** Applies a percentage of the content width; null restores natural size. */
  const applyWidth = (percent: number | null) => {
    const width =
      percent === null
        ? null
        : Math.max(48, Math.round((contentWidth() * percent) / 100) - 2);
    editor.chain().focus().updateAttributes('image', { width, height: null }).run();
  };

  /**
   * Merges the next image paragraph into this one so both render as columns.
   * Each image gets an equal share of the content width.
   */
  const mergeNextImageParagraph = () => {
    const selection = editor.state.selection;
    if (!(selection instanceof NodeSelection) || selection.node.type.name !== 'image') return;
    const from = selection.from;
    const $from = editor.state.doc.resolve(from);
    if ($from.depth !== 1 || $from.parent.type.name !== 'paragraph') {
      pushToast({ kind: 'info', message: '只有正文中的图片可以并排' });
      return;
    }
    const after = $from.after(1);
    const nextBlock = editor.state.doc.nodeAt(after);
    if (!isImageOnlyParagraph(nextBlock) || !nextBlock) {
      pushToast({ kind: 'info', message: '下一段没有可并排的图片' });
      return;
    }

    const nextImages = collectImages(nextBlock);
    const count = collectImages($from.parent).length + nextImages.length;
    const columnWidth = Math.max(48, Math.floor((contentWidth() - (count - 1) * 8) / count));

    const tr = editor.state.tr;
    const start = $from.start(1);
    $from.parent.forEach((child, offset) => {
      if (child.type.name !== 'image') return;
      tr.setNodeMarkup(start + offset, undefined, {
        ...child.attrs,
        width: columnWidth,
        height: null,
      });
    });
    tr.delete(after, after + nextBlock.nodeSize);
    tr.insert(
      $from.end(1),
      nextImages.map((image) =>
        image.type.create({ ...image.attrs, width: columnWidth, height: null }),
      ),
    );
    tr.setSelection(NodeSelection.create(tr.doc, from));
    editor.view.dispatch(tr);
    editor.chain().focus().run();
  };

  /** Moves the selected image into its own paragraph at natural size. */
  const splitToOwnParagraph = () => {
    const selection = editor.state.selection;
    if (!(selection instanceof NodeSelection) || selection.node.type.name !== 'image') return;
    const from = selection.from;
    const $from = editor.state.doc.resolve(from);
    const paragraphType = editor.schema.nodes.paragraph;
    if ($from.depth !== 1 || !paragraphType) return;

    const image = selection.node;
    const tr = editor.state.tr;
    tr.delete(from, from + image.nodeSize);
    const insertAt = tr.mapping.map($from.after(1));
    tr.insert(
      insertAt,
      paragraphType.create(null, image.type.create({ ...image.attrs, width: null, height: null })),
    );
    tr.setSelection(NodeSelection.create(tr.doc, insertAt + 1));
    editor.view.dispatch(tr);
    editor.chain().focus().run();
  };

  return (
    <div
      className="gp-image-toolbar absolute z-20 flex items-center gap-1 rounded-md border px-1.5 py-1 shadow-md"
      style={{
        top: position.top,
        left: position.left,
        background: 'var(--gp-bg)',
        borderColor: 'var(--gp-border)',
      }}
      onMouseDown={(event) => event.preventDefault()}
    >
      <ImageIcon size={12} style={{ color: 'var(--gp-text-muted)' }} />
      <input
        className="w-32 rounded border px-1.5 py-0.5 text-[11px] outline-none"
        style={{
          background: 'var(--gp-bg-muted)',
          borderColor: 'var(--gp-border)',
          color: 'var(--gp-text)',
        }}
        placeholder="替代文本 (alt)"
        value={alt}
        onChange={(event) => {
          const value = event.target.value;
          setAlt(value);
          editor.chain().focus().updateAttributes('image', { alt: value || null }).run();
        }}
      />

      <div className="mx-0.5 h-3.5 w-px" style={{ background: 'var(--gp-border)' }} />
      {PRESETS.map((percent) => (
        <button
          key={percent}
          type="button"
          className="rounded px-1 py-0.5 text-[10px]"
          style={{
            color:
              context?.width && Math.abs(context.width - contentWidth() * (percent / 100)) < 12
                ? 'var(--gp-accent)'
                : 'var(--gp-text-muted)',
          }}
          title={`宽度设为内容区 ${percent}%`}
          onClick={() => applyWidth(percent)}
        >
          {percent}%
        </button>
      ))}
      <button
        type="button"
        className="rounded px-1 py-0.5 text-[10px]"
        style={{ color: context?.width ? 'var(--gp-text-muted)' : 'var(--gp-accent)' }}
        title="恢复图片原始尺寸"
        onClick={() => applyWidth(null)}
      >
        原图
      </button>

      {context?.canMergeNext && (
        <button
          type="button"
          className="flex items-center gap-1 rounded px-1 py-0.5 text-[10px]"
          style={{ color: 'var(--gp-accent)' }}
          title="与下一段图片左右并排（分栏）"
          onClick={mergeNextImageParagraph}
        >
          <Columns2 size={11} />
          并排
        </button>
      )}
      {(context?.rowCount ?? 1) > 1 && (
        <button
          type="button"
          className="flex items-center gap-1 rounded px-1 py-0.5 text-[10px]"
          style={{ color: 'var(--gp-text-muted)' }}
          title="把这张图片拆到单独一段"
          onClick={splitToOwnParagraph}
        >
          <Rows3 size={11} />
          拆分
        </button>
      )}

      <div className="mx-0.5 h-3.5 w-px" style={{ background: 'var(--gp-border)' }} />
      <button
        type="button"
        className="rounded p-1"
        style={{ color: 'var(--gp-text-muted)' }}
        title="复制相对路径"
        onClick={() => {
          void navigator.clipboard.writeText(src).then(
            () => pushToast({ kind: 'success', message: '已复制路径' }),
            () => pushToast({ kind: 'error', message: '复制失败' }),
          );
        }}
      >
        <Copy size={12} />
      </button>
      <button
        type="button"
        className="rounded p-1"
        style={{ color: 'var(--gp-text-muted)' }}
        title="在资源管理器中显示"
        onClick={() => {
          if (!activePath || /^(https?:|data:|blob:)/i.test(src)) {
            pushToast({ kind: 'info', message: '远程或临时图片无法在仓库中定位' });
            return;
          }
          const repoPath = toRepoRelative(activePath, src);
          void api.revealInExplorer(repoPath).catch((error: Error) =>
            pushToast({ kind: 'error', message: error.message }),
          );
        }}
      >
        <FolderOpen size={12} />
      </button>
      <button
        type="button"
        className="flex items-center gap-1 rounded px-1.5 py-1 text-[11px]"
        style={{ color: 'var(--gp-danger)' }}
        title="删除图片（若无其它引用则清理磁盘文件）"
        onClick={() => {
          const currentSrc = src;
          editor.chain().focus().deleteSelection().run();
          if (!activePath || /^(https?:|data:|blob:)/i.test(currentSrc)) return;

          // Another image node in this doc may still share the file (hash dedup).
          let remaining = 0;
          editor.state.doc.descendants((node) => {
            if (node.type.name === 'image' && node.attrs.src === currentSrc) {
              remaining += 1;
            }
          });
          if (remaining > 0) return;

          const repoPath = toRepoRelative(activePath, currentSrc);
          // Other open (possibly unsaved) tabs are invisible to the disk index.
          const heldElsewhere = useDocumentStore
            .getState()
            .openTabImageRefs(activePath)
            .includes(repoPath);
          if (heldElsewhere) return;

          const protectedPaths = useDocumentStore
            .getState()
            .openTabImageRefs(activePath);
          void api
            .workspaceDeleteAssetIfOrphan(repoPath, activePath, protectedPaths)
            .then((deleted) => {
              if (deleted) {
                pushToast({ kind: 'info', message: `已清理未引用文件 ${repoPath}` });
                window.dispatchEvent(new CustomEvent('gp-refresh-tree'));
              }
            })
            .catch(() => {
              // Disk cleanup is best-effort; the node is already gone.
            });
        }}
      >
        <Trash2 size={12} />
        删除
      </button>
    </div>
  );
}
