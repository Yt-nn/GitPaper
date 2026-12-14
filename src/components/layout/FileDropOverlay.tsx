import { useEffect, useRef, useState } from 'react';
import { FileDown } from 'lucide-react';

import { useAppStore } from '../../stores/app-store';
import { useDocumentStore } from '../../stores/document-store';
import { importExternalFiles } from '../../utils/import-files';
import { assetDirFor } from '../../editor/image-insert';
import { fileKind } from '../../utils/file-kind';

function hasFiles(event: DragEvent): boolean {
  return event.dataTransfer?.types?.includes('Files') ?? false;
}

/**
 * The file tree and the editor draw their own drop feedback, so the full-window
 * hint must stay out of the way there.
 */
function overInnerDropZone(event: DragEvent): boolean {
  const target = event.target instanceof HTMLElement ? event.target : null;
  return Boolean(target?.closest('.gp-sidebar, .ProseMirror'));
}

/**
 * Window-level drop target for files dragged in from the operating system.
 *
 * The file tree and the editor have their own drop handlers (and call
 * `preventDefault`, which this component respects). Everything else — the tab
 * strip, the empty stage, previews, dialogs — previously swallowed the drop,
 * which made dragging a file into the app feel broken.
 */
export function FileDropOverlay() {
  const pushToast = useAppStore((s) => s.pushToast);
  const [active, setActive] = useState(false);
  const depthRef = useRef(0);

  useEffect(() => {
    const hide = () => {
      depthRef.current = 0;
      setActive(false);
    };

    const onDragEnter = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      depthRef.current += 1;
      if (!overInnerDropZone(event)) setActive(true);
    };

    const onDragOver = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      // Required for the webview to accept the drop at all.
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
      // Hide the overlay over the editor / file tree so their own drop cursor
      // and highlight stay visible.
      setActive(!overInnerDropZone(event));
    };

    const onDragLeave = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      if (event.relatedTarget === null) {
        hide();
        return;
      }
      depthRef.current = Math.max(0, depthRef.current - 1);
      if (depthRef.current === 0) setActive(false);
    };

    const onDrop = async (event: DragEvent) => {
      const files = event.dataTransfer?.files;
      if (!files || files.length === 0) return;
      hide();
      // The editor / file tree already imported what they handled.
      if (event.defaultPrevented) return;
      event.preventDefault();

      const app = useAppStore.getState();
      if (!app.workspace) {
        pushToast({ kind: 'info', message: '请先打开一个仓库，再拖入文件' });
        return;
      }

      const list = Array.from(files);
      const images = list.filter(
        (file) => fileKind(file.name) === 'image' || file.type.startsWith('image/'),
      );
      const others = list.filter((file) => !images.includes(file));

      // Images from anywhere join the document's asset folder; Markdown and
      // other files land in the repository root.
      const documentPath = useDocumentStore.getState().activePath;
      const placement = (app.settings.assetPlacement ?? 'repo') as 'repo' | 'alongside';
      const imageDir = documentPath ? assetDirFor(documentPath, placement) : 'assets/images';

      const outcomes = await Promise.all([
        images.length > 0
          ? importExternalFiles(images, imageDir, app.showAllFiles)
          : Promise.resolve({ imported: [], skipped: [], failed: [] }),
        others.length > 0
          ? importExternalFiles(others, '', app.showAllFiles)
          : Promise.resolve({ imported: [], skipped: [], failed: [] }),
      ]);

      const imported = outcomes.flatMap((outcome) => outcome.imported);
      for (const outcome of outcomes) {
        for (const skipped of outcome.skipped) {
          pushToast({ kind: 'info', message: `已跳过 ${skipped.name}（${skipped.reason}）` });
        }
        for (const failed of outcome.failed) {
          pushToast({ kind: 'error', message: `导入 ${failed.name} 失败：${failed.reason}` });
        }
      }
      if (imported.length === 0) return;

      window.dispatchEvent(new CustomEvent('gp-refresh-tree'));
      pushToast({ kind: 'success', message: `已导入 ${imported.length} 个文件` });

      // Dropping a single document should open it, not just copy it in.
      const first = imported[0];
      if (imported.length === 1 && first.kind !== 'image') {
        void useDocumentStore
          .getState()
          .openDocument(first.path)
          .catch(() => undefined);
      }
    };

    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
    };
  }, [pushToast]);

  if (!active) return null;

  return (
    <div className="pointer-events-none fixed inset-0 z-[95] flex items-center justify-center bg-black/25">
      <div
        className="flex flex-col items-center gap-2 rounded-xl border-2 border-dashed px-10 py-8"
        style={{
          borderColor: 'var(--gp-accent)',
          background: 'var(--gp-bg)',
          boxShadow: '0 12px 40px rgba(0, 0, 0, 0.25)',
        }}
      >
        <FileDown size={28} strokeWidth={1.4} style={{ color: 'var(--gp-accent)' }} />
        <div className="text-sm font-medium" style={{ color: 'var(--gp-text)' }}>
          松开以导入文件
        </div>
        <div className="text-[11px]" style={{ color: 'var(--gp-text-muted)' }}>
          图片放入素材目录，文档放入仓库根目录
        </div>
      </div>
    </div>
  );
}
