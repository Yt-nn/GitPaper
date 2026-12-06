import { useEffect, useState } from 'react';
import type { Editor } from '@tiptap/react';
import { NodeSelection } from '@tiptap/pm/state';
import { Copy, FolderOpen, Image as ImageIcon, Trash2 } from 'lucide-react';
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

/**
 * Floating controls for a selected image: alt text + delete.
 * Width stays content-driven; Markdown has no portable width attribute.
 */
export function ImageToolbar({ editor }: ImageToolbarProps) {
  const [position, setPosition] = useState<Position | null>(null);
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
        className="w-40 rounded border px-1.5 py-0.5 text-[11px] outline-none"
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
