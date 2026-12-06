import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { listen } from '@tauri-apps/api/event';
import {
  ChevronRight,
  ChevronDown,
  FileText,
  Image as ImageIcon,
  Folder,
  FolderOpen,
  Plus,
  FolderPlus,
  RefreshCw,
  Search,
  Trash2,
  Pencil,
  Eye,
  EyeOff,
  FolderSearch,
  FileCode2,
  FileType2,
  FileSpreadsheet,
  Copy,
  ExternalLink,
} from 'lucide-react';
import type { FileNode } from '../../types';
import * as api from '../../services/api';
import { CommandError } from '../../services/api';
import { useAppStore } from '../../stores/app-store';
import { useDocumentStore } from '../../stores/document-store';
import { fileKind, extensionOf } from '../../utils/file-kind';
import { GP_REPO_PATH_MIME, bytesToBase64, pasteFileName } from '../../editor/image-insert';
import { MAX_ASSET_BYTES } from '../../editor/pending-images';

interface FileExplorerProps {
  onOpenFile: (path: string) => void;
}

/** Picks an icon that reflects the file type. */
function FileIcon({ path }: { path: string }) {
  const kind = fileKind(path);
  const ext = extensionOf(path);
  const style = { color: 'var(--gp-text-muted)', flexShrink: 0 } as const;

  if (kind === 'image') return <ImageIcon size={14} style={style} />;
  if (kind === 'pdf') return <FileType2 size={14} style={style} />;
  if (kind === 'office') {
    return ext.startsWith('xls') ? (
      <FileSpreadsheet size={14} style={style} />
    ) : (
      <FileType2 size={14} style={style} />
    );
  }
  if (kind === 'text') return <FileCode2 size={14} style={style} />;
  return <FileText size={14} style={style} />;
}

export function FileExplorer({ onOpenFile }: FileExplorerProps) {
  const workspace = useAppStore((s) => s.workspace);
  const showAllFiles = useAppStore((s) => s.showAllFiles);
  const setShowAllFiles = useAppStore((s) => s.setShowAllFiles);
  const pushToast = useAppStore((s) => s.pushToast);
  const activePath = useDocumentStore((s) => s.activePath);
  const renameTab = useDocumentStore((s) => s.renameTab);
  const dropTabsUnder = useDocumentStore((s) => s.dropTabsUnder);

  const [tree, setTree] = useState<FileNode[]>([]);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState('');
  const [creating, setCreating] = useState<{ parent: string; kind: 'file' | 'folder' } | null>(
    null,
  );
  const [newName, setNewName] = useState('');
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    node: FileNode | null;
  } | null>(null);

  const refresh = useCallback(async () => {
    if (!workspace) {
      setTree([]);
      return;
    }
    setLoading(true);
    try {
      const nodes = await api.workspaceGetTree(showAllFiles);
      setTree(nodes);
    } catch (error) {
      pushToast({ kind: 'error', message: `读取文件树失败：${(error as Error).message}` });
    } finally {
      setLoading(false);
    }
  }, [workspace, showAllFiles, pushToast]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Refresh when files change on disk (e.g. the user copies images in from
  // Explorer, or an external editor saves a file).
  useEffect(() => {
    const unlisten = listen('workspace-files-changed', () => {
      void refresh();
    }).catch(() => null);
    return () => {
      void unlisten.then((fn) => fn?.());
    };
  }, [refresh]);

  // Refresh after the editor writes an image into the repository.
  useEffect(() => {
    const handler = () => void refresh();
    window.addEventListener('gp-refresh-tree', handler);
    return () => window.removeEventListener('gp-refresh-tree', handler);
  }, [refresh]);

  useEffect(() => {
    const handler = () => {
      setCreating({ parent: '', kind: 'file' });
      setNewName('');
    };
    window.addEventListener('gp-new-document', handler);
    return () => window.removeEventListener('gp-new-document', handler);
  }, []);

  useEffect(() => {
    const handler = () => {
      const input = document.querySelector<HTMLInputElement>('[data-gp-library-search]');
      input?.focus();
      input?.select();
    };
    window.addEventListener('gp-focus-library-search', handler);
    return () => window.removeEventListener('gp-focus-library-search', handler);
  }, []);

  const toggleDir = (path: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const handleCreate = async () => {
    if (!creating) return;
    const name = newName.trim();
    if (!name) {
      setCreating(null);
      return;
    }
    const path = creating.parent ? `${creating.parent}/${name}` : name;
    try {
      if (creating.kind === 'file') {
        const finalPath = await api.workspaceCreateFile(path, '');
        await refresh();
        onOpenFile(finalPath);
      } else {
        await api.workspaceCreateFolder(path);
        await refresh();
        setExpanded((prev) => new Set(prev).add(path));
      }
      setCreating(null);
      setNewName('');
    } catch (error) {
      pushToast({ kind: 'error', message: `创建失败：${(error as Error).message}` });
    }
  };

  const handleRename = async (node: FileNode) => {
    const name = renameValue.trim();
    if (!name || name === node.name) {
      setRenaming(null);
      return;
    }
    const parent = node.path.includes('/')
      ? node.path.slice(0, node.path.lastIndexOf('/'))
      : '';
    const target = parent ? `${parent}/${name}` : name;
    try {
      const finalPath = await api.workspaceRenameFile(node.path, target);
      renameTab(node.path, finalPath);
      await refresh();
      window.dispatchEvent(new CustomEvent('gp-reload-clean-tabs'));
      setRenaming(null);
    } catch (error) {
      if (error instanceof CommandError && error.code === 'LINK_REWRITE_FAILED') {
        const newPath = error.message.split('\n')[0]?.trim() || target;
        renameTab(node.path, newPath);
        await refresh();
        window.dispatchEvent(new CustomEvent('gp-reload-clean-tabs'));
        setRenaming(null);
        pushToast({
          kind: 'info',
          message: error.message.split('\n').slice(1).join('\n') || error.message,
        });
        return;
      }
      pushToast({ kind: 'error', message: `重命名失败：${(error as Error).message}` });
    }
  };

  const handleDelete = async (node: FileNode) => {
    const confirmed = await api.dialogConfirm(
      '删除确认',
      `确定要删除「${node.path}」吗？此操作不会自动提交到 Git。`,
    );
    if (!confirmed) return;
    try {
      await api.workspaceDeleteFile(node.path);
      // Close any tab pointing at the deleted file, otherwise a later save
      // would silently recreate it.
      dropTabsUnder(node.path);
      await refresh();
      pushToast({ kind: 'success', message: `已删除 ${node.path}` });
    } catch (error) {
      pushToast({ kind: 'error', message: `删除失败：${(error as Error).message}` });
    }
  };

  const parentDirOf = (path: string) => {
    const index = path.lastIndexOf('/');
    return index === -1 ? '' : path.slice(0, index);
  };

  const handleMoveTo = async (from: string, toDir: string) => {
    if (from === toDir || parentDirOf(from) === toDir) return;
    if (toDir === from || toDir.startsWith(`${from}/`)) {
      pushToast({ kind: 'info', message: '不能把文件夹移进它自己' });
      return;
    }
    try {
      const next = await api.workspaceMovePath(from, toDir);
      renameTab(from, next);
      await refresh();
      if (toDir) setExpanded((prev) => new Set(prev).add(toDir));
      window.dispatchEvent(new CustomEvent('gp-reload-clean-tabs'));
      pushToast({ kind: 'success', message: `已移动到 ${next}` });
    } catch (error) {
      if (error instanceof CommandError && error.code === 'LINK_REWRITE_FAILED') {
        const next = error.message.split('\n')[0]?.trim();
        if (next) {
          renameTab(from, next);
          await refresh();
          if (toDir) setExpanded((prev) => new Set(prev).add(toDir));
          window.dispatchEvent(new CustomEvent('gp-reload-clean-tabs'));
        }
        pushToast({
          kind: 'info',
          message: error.message.split('\n').slice(1).join('\n') || error.message,
        });
        return;
      }
      pushToast({ kind: 'error', message: `移动失败：${(error as Error).message}` });
    }
  };

  const importExternalFiles = async (files: FileList | File[], toDir: string) => {
    const list = Array.from(files);
    if (list.length === 0) return;
    let ok = 0;
    for (const file of list) {
      const kind = fileKind(file.name);
      const allowed =
        kind === 'image' ||
        kind === 'markdown' ||
        file.type.startsWith('image/') ||
        (showAllFiles && (kind === 'text' || kind === 'pdf'));
      if (!allowed) {
        pushToast({
          kind: 'info',
          message: `已跳过 ${file.name}（仅导入图片/Markdown${showAllFiles ? '/文本' : ''}）`,
        });
        continue;
      }
      if (file.size > MAX_ASSET_BYTES) {
        pushToast({ kind: 'error', message: `${file.name} 超过 64MB，已跳过` });
        continue;
      }
      try {
        const buffer = await file.arrayBuffer();
        const name =
          kind === 'image' || file.type.startsWith('image/')
            ? pasteFileName(file)
            : file.name || 'file.bin';
        await api.workspaceSaveAsset(name, bytesToBase64(new Uint8Array(buffer)), toDir);
        ok += 1;
      } catch (error) {
        pushToast({
          kind: 'error',
          message: `导入 ${file.name} 失败：${(error as Error).message}`,
        });
      }
    }
    if (ok > 0) {
      await refresh();
      if (toDir) setExpanded((prev) => new Set(prev).add(toDir));
      pushToast({
        kind: 'success',
        message: toDir ? `已导入 ${ok} 个文件到 ${toDir}` : `已导入 ${ok} 个文件到仓库根目录`,
      });
    }
  };

  useEffect(() => {
    if (!contextMenu) return;
    const close = () => setContextMenu(null);
    window.addEventListener('click', close);
    window.addEventListener('blur', close);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('blur', close);
    };
  }, [contextMenu]);

  const filtered = useMemo(() => {
    const query = filter.trim().toLowerCase();
    if (!query) return tree;

    const prune = (nodes: FileNode[]): FileNode[] => {
      const result: FileNode[] = [];
      for (const node of nodes) {
        if (node.isDir) {
          const children = prune(node.children ?? []);
          if (children.length > 0 || node.name.toLowerCase().includes(query)) {
            result.push({ ...node, children });
          }
        } else if (node.name.toLowerCase().includes(query) || node.path.toLowerCase().includes(query)) {
          result.push(node);
        }
      }
      return result;
    };
    return prune(tree);
  }, [tree, filter]);

  // Auto-expand directories when filtering.
  useEffect(() => {
    if (!filter.trim()) return;
    const paths: string[] = [];
    const walk = (nodes: FileNode[]) => {
      for (const node of nodes) {
        if (node.isDir) {
          paths.push(node.path);
          walk(node.children ?? []);
        }
      }
    };
    walk(filtered);
    // Skip the state update when nothing new needs expanding: replacing the Set
    // unconditionally would re-render on every keystroke for free.
    setExpanded((prev) => {
      const missing = paths.filter((path) => !prev.has(path));
      if (missing.length === 0) return prev;
      return new Set([...prev, ...missing]);
    });
  }, [filter, filtered]);

  if (!workspace) {
    return (
      <div
        className="flex h-full flex-col items-center justify-center gap-2 px-4 text-center text-xs"
        style={{ color: 'var(--gp-text-muted)' }}
      >
        <Folder size={22} strokeWidth={1.5} />
        <span>尚未打开文稿集</span>
      </div>
    );
  }

  const renderNode = (node: FileNode, depth: number) => {
    const isExpanded = expanded.has(node.path);
    const isActive = activePath === node.path;
    const isDrop = dropTarget === node.path;
    const paddingLeft = 8 + depth * 12;

    if (renaming === node.path) {
      return (
        <div key={node.path} className="px-2 py-0.5" style={{ paddingLeft }}>
          <input
            autoFocus
            className="w-full rounded border px-1.5 py-0.5 text-xs outline-none"
            style={{
              background: 'var(--gp-bg)',
              borderColor: 'var(--gp-accent)',
              color: 'var(--gp-text)',
            }}
            value={renameValue}
            onChange={(event) => setRenameValue(event.target.value)}
            onBlur={() => setRenaming(null)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') void handleRename(node);
              if (event.key === 'Escape') setRenaming(null);
            }}
          />
        </div>
      );
    }

    return (
      <div key={node.path}>
        <div
          className="gp-doc-library-item group flex cursor-pointer items-center gap-1 rounded-md px-2 py-[5px] text-[13px]"
          draggable
          style={{
            paddingLeft,
            background: isDrop
              ? 'var(--gp-accent-soft)'
              : isActive
                ? 'var(--gp-paper)'
                : 'transparent',
            color: 'var(--gp-text)',
            boxShadow: isActive ? 'inset 2px 0 0 var(--gp-accent)' : undefined,
            outline: isDrop ? '1px dashed var(--gp-accent)' : undefined,
          }}
          onClick={() => {
            if (node.isDir) toggleDir(node.path);
            else onOpenFile(node.path);
          }}
          onContextMenu={(event) => {
            event.preventDefault();
            setContextMenu({ x: event.clientX, y: event.clientY, node });
          }}
          onDragStart={(event) => {
            event.dataTransfer.setData(GP_REPO_PATH_MIME, node.path);
            event.dataTransfer.setData('text/plain', node.path);
            event.dataTransfer.effectAllowed = 'copyMove';
          }}
          onDragOver={(event) => {
            const hasRepo = event.dataTransfer.types.includes(GP_REPO_PATH_MIME);
            const hasFiles = event.dataTransfer.types.includes('Files');
            if (!hasRepo && !hasFiles) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = hasFiles ? 'copy' : 'move';
            const target = node.isDir ? node.path : parentDirOf(node.path);
            setDropTarget(target);
          }}
          onDragLeave={() => {
            setDropTarget((prev) => (prev === node.path ? null : prev));
          }}
          onDrop={(event) => {
            event.preventDefault();
            event.stopPropagation();
            setDropTarget(null);
            const targetDir = node.isDir ? node.path : parentDirOf(node.path);
            const repoPath = event.dataTransfer.getData(GP_REPO_PATH_MIME);
            if (repoPath) {
              void handleMoveTo(repoPath, targetDir);
              return;
            }
            if (event.dataTransfer.files?.length) {
              void importExternalFiles(event.dataTransfer.files, targetDir);
            }
          }}
          onMouseEnter={(event) => {
            if (!isActive && !isDrop) event.currentTarget.style.background = 'var(--gp-bg-sunken)';
          }}
          onMouseLeave={(event) => {
            if (!isActive && !isDrop) event.currentTarget.style.background = 'transparent';
          }}
          title={node.path}
        >
          {node.isDir ? (
            <>
              {isExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
              {isExpanded ? (
                <FolderOpen size={14} style={{ color: 'var(--gp-text-muted)' }} />
              ) : (
                <Folder size={14} style={{ color: 'var(--gp-text-muted)' }} />
              )}
            </>
          ) : (
            <>
              <span className="w-[13px]" />
              <FileIcon path={node.path} />
            </>
          )}
          <span className="flex-1 truncate">{node.name}</span>

          <span className="hidden items-center gap-0.5 group-hover:flex">
            {node.isDir && (
              <>
                <button
                  className="rounded p-0.5 hover:bg-black/10"
                  title="新建文件"
                  onClick={(event) => {
                    event.stopPropagation();
                    setCreating({ parent: node.path, kind: 'file' });
                    setNewName('');
                    setExpanded((prev) => new Set(prev).add(node.path));
                  }}
                >
                  <Plus size={12} />
                </button>
                <button
                  className="rounded p-0.5 hover:bg-black/10"
                  title="新建目录"
                  onClick={(event) => {
                    event.stopPropagation();
                    setCreating({ parent: node.path, kind: 'folder' });
                    setNewName('');
                    setExpanded((prev) => new Set(prev).add(node.path));
                  }}
                >
                  <FolderPlus size={12} />
                </button>
              </>
            )}
            <button
              className="rounded p-0.5 hover:bg-black/10"
              title="重命名"
              onClick={(event) => {
                event.stopPropagation();
                setRenaming(node.path);
                setRenameValue(node.name);
              }}
            >
              <Pencil size={12} />
            </button>
            <button
              className="rounded p-0.5 hover:bg-black/10"
              title="删除"
              onClick={(event) => {
                event.stopPropagation();
                void handleDelete(node);
              }}
            >
              <Trash2 size={12} />
            </button>
          </span>
        </div>

        {node.isDir && isExpanded && (
          <div>
            {(node.children ?? []).map((child) => renderNode(child, depth + 1))}
            {creating?.parent === node.path && (
              <div className="px-2 py-0.5" style={{ paddingLeft: 8 + (depth + 1) * 12 }}>
                <input
                  autoFocus
                  className="w-full rounded border px-1.5 py-0.5 text-xs outline-none"
                  style={{
                    background: 'var(--gp-bg)',
                    borderColor: 'var(--gp-accent)',
                    color: 'var(--gp-text)',
                  }}
                  placeholder={creating.kind === 'file' ? '文件名.md' : '目录名'}
                  value={newName}
                  onChange={(event) => setNewName(event.target.value)}
                  onBlur={() => setCreating(null)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') void handleCreate();
                    if (event.key === 'Escape') setCreating(null);
                  }}
                />
              </div>
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="flex h-full flex-col" style={{ background: 'var(--gp-bg-muted)' }}>
      <div className="px-3 pb-1 pt-3">
        <div className="text-[13px] font-semibold" style={{ color: 'var(--gp-text)' }}>
          文稿库
        </div>
        <div className="mt-0.5 text-[11px]" style={{ color: 'var(--gp-text-muted)' }}>
          本地优先，同步到远端
        </div>
      </div>
      <div className="flex items-center gap-1 px-2 py-1.5">
        <div className="relative flex-1">
          <Search
            size={12}
            className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2"
            style={{ color: 'var(--gp-text-muted)' }}
          />
          <input
            className="w-full rounded-md border py-1.5 pl-6 pr-2 text-xs outline-none"
            style={{
              background: 'var(--gp-paper)',
              borderColor: 'var(--gp-border)',
              color: 'var(--gp-text)',
            }}
            data-gp-library-search
            placeholder="搜索文稿"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
          />
        </div>
        <button
          className="rounded p-1"
          title="新建文件"
          style={{ color: 'var(--gp-text-muted)' }}
          onClick={() => {
            setCreating({ parent: '', kind: 'file' });
            setNewName('');
          }}
        >
          <Plus size={14} />
        </button>
        <button
          className="rounded p-1"
          title="新建目录"
          style={{ color: 'var(--gp-text-muted)' }}
          onClick={() => {
            setCreating({ parent: '', kind: 'folder' });
            setNewName('');
          }}
        >
          <FolderPlus size={14} />
        </button>
        <button
          className="rounded p-1"
          title="刷新"
          style={{ color: 'var(--gp-text-muted)' }}
          onClick={() => void refresh()}
        >
          <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
        </button>
      </div>

      <div
        className="flex-1 overflow-auto pb-2"
        style={{
          outline: dropTarget === '' ? '1px dashed var(--gp-accent)' : undefined,
          background: dropTarget === '' ? 'var(--gp-accent-soft)' : undefined,
        }}
        onContextMenu={(event) => {
          if ((event.target as HTMLElement).closest('.gp-doc-library-item')) return;
          event.preventDefault();
          setContextMenu({ x: event.clientX, y: event.clientY, node: null });
        }}
        onDragOver={(event) => {
          const hasRepo = event.dataTransfer.types.includes(GP_REPO_PATH_MIME);
          const hasFiles = event.dataTransfer.types.includes('Files');
          if (!hasRepo && !hasFiles) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = hasFiles ? 'copy' : 'move';
          setDropTarget('');
        }}
        onDragLeave={(event) => {
          if (event.currentTarget === event.target) setDropTarget(null);
        }}
        onDrop={(event) => {
          event.preventDefault();
          setDropTarget(null);
          const repoPath = event.dataTransfer.getData(GP_REPO_PATH_MIME);
          if (repoPath) {
            void handleMoveTo(repoPath, '');
            return;
          }
          if (event.dataTransfer.files?.length) {
            void importExternalFiles(event.dataTransfer.files, '');
          }
        }}
      >
        {creating?.parent === '' && (
          <div className="px-2 py-0.5" style={{ paddingLeft: 8 }}>
            <input
              autoFocus
              className="w-full rounded border px-1.5 py-0.5 text-xs outline-none"
              style={{
                background: 'var(--gp-bg)',
                borderColor: 'var(--gp-accent)',
                color: 'var(--gp-text)',
              }}
              placeholder={creating.kind === 'file' ? '文件名.md' : '目录名'}
              value={newName}
              onChange={(event) => setNewName(event.target.value)}
              onBlur={() => setCreating(null)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') void handleCreate();
                if (event.key === 'Escape') setCreating(null);
              }}
            />
          </div>
        )}

        {filtered.length === 0 && !loading && (
          <div
            className="px-3 py-6 text-center text-xs"
            style={{ color: 'var(--gp-text-muted)' }}
          >
            {filter ? '没有匹配的文件' : '这个仓库还没有可显示的文件'}
          </div>
        )}

        {filtered.map((node) => renderNode(node, 0))}
      </div>

      {contextMenu && (
        <div
          className="fixed z-[70] min-w-[160px] rounded-md border py-1 shadow-lg"
          style={{
            top: Math.min(contextMenu.y, window.innerHeight - 220),
            left: Math.min(contextMenu.x, window.innerWidth - 180),
            background: 'var(--gp-bg)',
            borderColor: 'var(--gp-border)',
          }}
          onClick={(event) => event.stopPropagation()}
        >
          {contextMenu.node?.isDir && (
            <>
              <ContextItem
                label="新建文件"
                onClick={() => {
                  setCreating({ parent: contextMenu.node!.path, kind: 'file' });
                  setNewName('');
                  setExpanded((prev) => new Set(prev).add(contextMenu.node!.path));
                  setContextMenu(null);
                }}
              />
              <ContextItem
                label="新建目录"
                onClick={() => {
                  setCreating({ parent: contextMenu.node!.path, kind: 'folder' });
                  setNewName('');
                  setExpanded((prev) => new Set(prev).add(contextMenu.node!.path));
                  setContextMenu(null);
                }}
              />
            </>
          )}
          {!contextMenu.node && (
            <>
              <ContextItem
                label="新建文件"
                onClick={() => {
                  setCreating({ parent: '', kind: 'file' });
                  setNewName('');
                  setContextMenu(null);
                }}
              />
              <ContextItem
                label="新建目录"
                onClick={() => {
                  setCreating({ parent: '', kind: 'folder' });
                  setNewName('');
                  setContextMenu(null);
                }}
              />
            </>
          )}
          {contextMenu.node && (
            <>
              <ContextItem
                icon={<Pencil size={12} />}
                label="重命名"
                onClick={() => {
                  setRenaming(contextMenu.node!.path);
                  setRenameValue(contextMenu.node!.name);
                  setContextMenu(null);
                }}
              />
              <ContextItem
                icon={<Copy size={12} />}
                label="复制路径"
                onClick={() => {
                  void navigator.clipboard.writeText(contextMenu.node!.path).then(
                    () => pushToast({ kind: 'success', message: '已复制路径' }),
                    () => pushToast({ kind: 'error', message: '复制失败' }),
                  );
                  setContextMenu(null);
                }}
              />
              <ContextItem
                icon={<ExternalLink size={12} />}
                label="在资源管理器中显示"
                onClick={() => {
                  void api.revealInExplorer(contextMenu.node!.path).catch((error: Error) =>
                    pushToast({ kind: 'error', message: error.message }),
                  );
                  setContextMenu(null);
                }}
              />
              <ContextItem
                icon={<Trash2 size={12} />}
                label="删除"
                danger
                onClick={() => {
                  const node = contextMenu.node!;
                  setContextMenu(null);
                  void handleDelete(node);
                }}
              />
            </>
          )}
        </div>
      )}

      <div
        className="flex items-center justify-between border-t px-2 py-1.5 text-[11px]"
        style={{ borderColor: 'var(--gp-border)', color: 'var(--gp-text-muted)' }}
      >
        <span className="truncate" title={workspace.root}>
          {workspace.name}
        </span>
        <span className="flex items-center gap-0.5">
          <button
            className="flex items-center gap-1 rounded px-1 py-0.5"
            title="在资源管理器中打开仓库目录"
            onClick={() => {
              void api.revealInExplorer().catch((error: Error) =>
                pushToast({ kind: 'error', message: error.message }),
              );
            }}
          >
            <FolderSearch size={12} />
          </button>
          <button
            className="flex items-center gap-1 rounded px-1 py-0.5"
            title={showAllFiles ? '只显示常用文件' : '显示所有文件'}
            onClick={() => setShowAllFiles(!showAllFiles)}
          >
            {showAllFiles ? <Eye size={12} /> : <EyeOff size={12} />}
            <span>{showAllFiles ? '全部' : '常用'}</span>
          </button>
        </span>
      </div>
    </div>
  );
}

function ContextItem({
  label,
  onClick,
  icon,
  danger,
}: {
  label: string;
  onClick: () => void;
  icon?: ReactNode;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs"
      style={{ color: danger ? 'var(--gp-danger)' : 'var(--gp-text)' }}
      onClick={onClick}
      onMouseEnter={(event) => {
        event.currentTarget.style.background = 'var(--gp-bg-sunken)';
      }}
      onMouseLeave={(event) => {
        event.currentTarget.style.background = 'transparent';
      }}
    >
      {icon}
      {label}
    </button>
  );
}
