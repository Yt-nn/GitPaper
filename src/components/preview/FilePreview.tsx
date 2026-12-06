import { useEffect, useState } from 'react';
import { convertFileSrc } from '@tauri-apps/api/core';
import {
  FileWarning,
  FolderSearch,
  Loader2,
  ExternalLink,
  FileText,
  FileSpreadsheet,
  Presentation,
} from 'lucide-react';
import * as api from '../../services/api';
import { useAppStore } from '../../stores/app-store';
import { extensionOf, fileNameOf, kindLabel, type FileKind } from '../../utils/file-kind';

interface FilePreviewProps {
  path: string;
  kind: FileKind;
}

/**
 * Read-only viewer for files the app cannot edit: images, PDFs, Office
 * documents and unknown binaries.
 */
export function FilePreview({ path, kind }: FilePreviewProps) {
  const pushToast = useAppStore((s) => s.pushToast);
  const [src, setSrc] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setSrc(null);
    setError(null);

    void (async () => {
      try {
        const absolute = await api.workspaceAbsolutePath(path);
        if (cancelled) return;
        setSrc(convertFileSrc(absolute));
      } catch (err) {
        if (!cancelled) setError((err as Error).message);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [path]);

  const reveal = () => {
    void api.revealInExplorer(path).catch((err: Error) =>
      pushToast({ kind: 'error', message: err.message }),
    );
  };

  const openExternal = () => {
    void (async () => {
      try {
        // Pass the repository-relative path: the backend resolves it against
        // the workspace root and rejects absolute paths by design.
        await api.openPathExternal(path);
      } catch (err) {
        pushToast({ kind: 'error', message: (err as Error).message });
      }
    })();
  };

  return (
    <div className="flex h-full flex-col" style={{ background: 'var(--gp-bg)' }}>
      <div
        className="flex shrink-0 items-center gap-2 border-b px-4 py-2 text-xs"
        style={{ borderColor: 'var(--gp-border)', color: 'var(--gp-text-muted)' }}
      >
        <span className="truncate font-mono" title={path}>
          {path}
        </span>
        <span
          className="shrink-0 rounded px-1.5 py-0.5 text-[10px]"
          style={{ background: 'var(--gp-bg-sunken)' }}
        >
          {kindLabel(kind)} · 只读预览
        </span>
        <span className="ml-auto flex shrink-0 items-center gap-1">
          <button
            className="flex items-center gap-1 rounded px-2 py-1 hover:bg-black/5"
            onClick={reveal}
            title="在资源管理器中定位"
          >
            <FolderSearch size={12} />
            定位
          </button>
          <button
            className="flex items-center gap-1 rounded px-2 py-1 hover:bg-black/5"
            onClick={openExternal}
            title="用系统默认程序打开"
          >
            <ExternalLink size={12} />
            外部打开
          </button>
        </span>
      </div>

      <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-4">
        {error ? (
          <div className="flex flex-col items-center gap-2 text-xs" style={{ color: 'var(--gp-danger)' }}>
            <FileWarning size={26} />
            {error}
          </div>
        ) : !src ? (
          <Loader2 size={20} className="animate-spin" style={{ color: 'var(--gp-text-muted)' }} />
        ) : kind === 'image' ? (
          <img
            src={src}
            alt={fileNameOf(path)}
            className="max-h-full max-w-full rounded object-contain"
            onError={() => setError('无法加载图片，文件可能已被移动或删除')}
          />
        ) : kind === 'pdf' ? (
          <iframe
            src={src}
            title={path}
            className="h-full w-full rounded border"
            style={{ borderColor: 'var(--gp-border)', minHeight: 480 }}
          />
        ) : (
          <OfficePlaceholder path={path} kind={kind} onOpenExternal={openExternal} />
        )}
      </div>
    </div>
  );
}

function OfficePlaceholder({
  path,
  kind,
  onOpenExternal,
}: {
  path: string;
  kind: FileKind;
  onOpenExternal: () => void;
}) {
  const ext = extensionOf(path);
  const Icon =
    ext.startsWith('xls') || ext === 'ods'
      ? FileSpreadsheet
      : ext.startsWith('ppt') || ext === 'odp'
        ? Presentation
        : FileText;

  return (
    <div className="flex max-w-md flex-col items-center gap-3 text-center">
      <Icon size={40} strokeWidth={1.2} style={{ color: 'var(--gp-text-muted)' }} />
      <div className="text-sm" style={{ color: 'var(--gp-text)' }}>
        {kindLabel(kind)}不支持内嵌预览
      </div>
      <div className="text-xs leading-relaxed" style={{ color: 'var(--gp-text-muted)' }}>
        GitPaper 第一版仅对图片和 PDF 提供内嵌预览。
        <br />
        该文件仍会正常参与 Git 提交与推送。
      </div>
      <button
        className="mt-1 flex items-center gap-1.5 rounded px-3 py-1.5 text-xs text-white"
        style={{ background: 'var(--gp-accent)' }}
        onClick={onOpenExternal}
      >
        <ExternalLink size={12} />
        用系统默认程序打开
      </button>
    </div>
  );
}
