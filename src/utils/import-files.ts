/**
 * Imports files dragged in from the operating system.
 *
 * Shared by the file tree drop zones and the window-level drop target so a
 * dropped file is handled the same way wherever it lands.
 */

import * as api from '../services/api';
import { bytesToBase64, pasteFileName } from '../editor/image-insert';
import { MAX_ASSET_BYTES } from '../editor/pending-images';
import { fileKind, type FileKind } from './file-kind';

export interface ImportedFile {
  /** File name on disk (images may be timestamped). */
  name: string;
  /** Repository-relative path that was written. */
  path: string;
  kind: FileKind;
}

export interface RejectedFile {
  name: string;
  reason: string;
}

export interface ImportOutcome {
  imported: ImportedFile[];
  /** Files intentionally not imported (unsupported type). */
  skipped: RejectedFile[];
  /** Files that should have been imported but failed. */
  failed: RejectedFile[];
}

const MAX_ASSET_MB = Math.round(MAX_ASSET_BYTES / (1024 * 1024));

export async function importExternalFiles(
  files: FileList | File[],
  toDir: string,
  allowText = false,
): Promise<ImportOutcome> {
  const outcome: ImportOutcome = { imported: [], skipped: [], failed: [] };

  for (const file of Array.from(files)) {
    const kind = fileKind(file.name);
    const isImage = kind === 'image' || file.type.startsWith('image/');
    // Office documents and PDFs are part of the repository tree in every mode,
    // so dropping one on purpose always imports it verbatim. Plain text stays
    // behind the "show all files" switch to keep the tree focused.
    const allowed =
      isImage ||
      kind === 'markdown' ||
      kind === 'office' ||
      kind === 'pdf' ||
      (allowText && kind === 'text');
    if (!allowed) {
      outcome.skipped.push({
        name: file.name,
        reason: allowText
          ? '仅导入图片、文档与文本'
          : '仅导入图片、Markdown 与 Office 文档',
      });
      continue;
    }
    if (file.size > MAX_ASSET_BYTES) {
      outcome.failed.push({ name: file.name, reason: `超过 ${MAX_ASSET_MB}MB` });
      continue;
    }
    try {
      const buffer = await file.arrayBuffer();
      const name = isImage ? pasteFileName(file) : file.name || 'file.bin';
      const savedPath = await api.workspaceSaveAsset(
        name,
        bytesToBase64(new Uint8Array(buffer)),
        toDir,
      );
      outcome.imported.push({ name, path: savedPath, kind });
    } catch (error) {
      outcome.failed.push({ name: file.name, reason: (error as Error).message });
    }
  }

  return outcome;
}
