import { lazy, Suspense } from 'react';
import { Loader2 } from 'lucide-react';
import type { PMDoc } from '../../editor/types';
import type { DocumentTab } from '../../stores/document-store';

/**
 * The editor (TipTap + ProseMirror + KaTeX) is by far the heaviest part of the
 * app. Loading it lazily keeps cold start fast and the initial bundle small.
 */
const MarkdownEditorImpl = lazy(() =>
  import('./MarkdownEditor').then((module) => ({ default: module.MarkdownEditor })),
);

interface MarkdownEditorProps {
  tab: DocumentTab;
  active?: boolean;
  onChange: (doc: PMDoc) => void;
  onSourceChange: (source: string) => void;
  onToggleSource: () => void;
  onSave: () => void;
  onImageInserted: () => void;
}

export function LazyMarkdownEditor(props: MarkdownEditorProps) {
  return (
    <Suspense
      fallback={
        <div
          className="flex h-full items-center justify-center"
          style={{ color: 'var(--gp-text-muted)' }}
        >
          <Loader2 size={18} className="animate-spin" />
        </div>
      }
    >
      <MarkdownEditorImpl {...props} />
    </Suspense>
  );
}
