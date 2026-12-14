import { useEffect, useRef, useState } from 'react';
import { ChevronDown, CloudUpload, ShieldCheck, Stethoscope, X } from 'lucide-react';
import { SourceControlPanel } from './SourceControlPanel';
import { PublishReviewPanel } from './PublishReviewPanel';
import { DocsHealthPanel } from './DocsHealthPanel';

interface PublishSheetProps {
  open: boolean;
  onClose: () => void;
  onOpenFile: (path: string) => void;
  width: number;
  onResize: (width: number) => void;
  /** When true (focus mode), keep closed visually even if open flag races. */
  suppressed?: boolean;
}

type PublishTab = 'review' | 'commit';

/**
 * Docked right publish rail. Default tab is review — writers see section
 * changes and gates before writing a sync message.
 */
export function PublishSheet({
  open,
  onClose,
  onOpenFile,
  width,
  onResize,
  suppressed = false,
}: PublishSheetProps) {
  const resizingRef = useRef(false);
  const [tab, setTab] = useState<PublishTab>('review');
  const [draftMessage, setDraftMessage] = useState<string | null>(null);
  const [reviewSummary, setReviewSummary] = useState<{
    errors: number;
    warnings: number;
  } | null>(null);
  const [healthOpen, setHealthOpen] = useState(false);
  // App passes an inline close callback, so it changes identity on every
  // render. Keeping it in a ref means the Escape listener can stay stable
  // without re-running the "reset to review" effect on unrelated renders.
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  // Reset to the review tab only when the sheet is (re)opened. Depending on
  // `onClose` here would also fire on every keystroke/autosave — App re-renders
  // — and would throw away a commit message the user is typing.
  useEffect(() => {
    if (open) setTab('review');
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onCloseRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  useEffect(() => {
    const onMove = (event: MouseEvent) => {
      if (!resizingRef.current) return;
      const next = window.innerWidth - event.clientX;
      onResize(next);
    };
    const onUp = () => {
      resizingRef.current = false;
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [onResize]);

  if (!open || suppressed) return null;

  return (
    <>
      <div
        className="w-1 shrink-0 cursor-col-resize"
        style={{ background: 'transparent' }}
        title="拖动调整发布面板宽度"
        onMouseDown={() => {
          resizingRef.current = true;
          document.body.style.cursor = 'col-resize';
          document.body.style.userSelect = 'none';
        }}
      />
      <aside
        className="gp-publish-sheet-panel flex h-full shrink-0 flex-col border-l"
        style={{
          width,
          background: 'var(--gp-bg-muted)',
          borderColor: 'var(--gp-border)',
        }}
        aria-label="同步到远端"
      >
        <header
          className="flex items-center gap-2 border-b px-3 py-2.5"
          style={{ borderColor: 'var(--gp-border)' }}
        >
          <CloudUpload size={15} style={{ color: 'var(--gp-accent)' }} />
          <div className="min-w-0 flex-1">
            <div className="text-[13px] font-semibold" style={{ color: 'var(--gp-text)' }}>
              同步到远端
            </div>
            <div className="text-[11px]" style={{ color: 'var(--gp-text-muted)' }}>
              变更审阅 → 说明 → 同步
            </div>
          </div>
          <button
            type="button"
            className="rounded p-1.5"
            style={{ color: 'var(--gp-text-muted)' }}
            title="关闭 (Esc)"
            onClick={onClose}
          >
            <X size={15} />
          </button>
        </header>

        <div
          className="flex shrink-0 items-center gap-1 border-b px-2 py-1"
          style={{ borderColor: 'var(--gp-border)' }}
        >
          <TabButton
            active={tab === 'review'}
            step="1"
            icon={<ShieldCheck size={12} />}
            label="审阅"
            onClick={() => setTab('review')}
          />
          <span className="text-[10px]" style={{ color: 'var(--gp-text-muted)' }}>
            →
          </span>
          <TabButton
            active={tab === 'commit'}
            step="2"
            icon={<CloudUpload size={12} />}
            label="同步"
            onClick={() => setTab('commit')}
          />
          {reviewSummary && (reviewSummary.errors > 0 || reviewSummary.warnings > 0) && (
            <span
              className="ml-auto rounded-full px-2 py-0.5 text-[10px] font-medium"
              style={{
                background:
                  reviewSummary.errors > 0
                    ? 'color-mix(in srgb, var(--gp-danger) 14%, transparent)'
                    : 'color-mix(in srgb, var(--gp-warning) 14%, transparent)',
                color:
                  reviewSummary.errors > 0 ? 'var(--gp-danger)' : 'var(--gp-warning)',
              }}
            >
              {reviewSummary.errors > 0
                ? `${reviewSummary.errors} 项必须处理`
                : `${reviewSummary.warnings} 项建议检查`}
            </span>
          )}
        </div>

        <div className="flex min-h-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 overflow-hidden">
            {tab === 'review' ? (
              <PublishReviewPanel
                onOpenFile={onOpenFile}
                onPublish={(opts) => {
                  if (opts?.message) setDraftMessage(opts.message);
                  if (opts?.summary) setReviewSummary(opts.summary);
                  setTab('commit');
                }}
                onSummary={(summary) => setReviewSummary(summary)}
              />
            ) : (
              <SourceControlPanel
                onOpenFile={onOpenFile}
                publishMode
                initialMessage={draftMessage}
                onInitialMessageConsumed={() => setDraftMessage(null)}
                reviewSummary={reviewSummary}
              />
            )}
          </div>

          <div className="shrink-0 border-t" style={{ borderColor: 'var(--gp-border)' }}>
            <button
              type="button"
              className="flex w-full items-center gap-2 px-3 py-2 text-left text-[11px]"
              style={{ color: 'var(--gp-text-muted)' }}
              onClick={() => setHealthOpen((v) => !v)}
            >
              <Stethoscope size={12} />
              <span className="flex-1">全库健康（维护任务，非每次同步）</span>
              <ChevronDown
                size={12}
                style={{
                  transform: healthOpen ? 'rotate(180deg)' : undefined,
                  transition: 'transform 0.12s ease',
                }}
              />
            </button>
            {healthOpen && (
              <div className="h-[280px] border-t" style={{ borderColor: 'var(--gp-border)' }}>
                <DocsHealthPanel
                  embedded
                  onClose={() => setHealthOpen(false)}
                  onOpenFile={onOpenFile}
                />
              </div>
            )}
          </div>
        </div>
      </aside>
    </>
  );
}

function TabButton({
  active,
  step,
  icon,
  label,
  onClick,
}: {
  active: boolean;
  step: string;
  icon: React.ReactNode;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className="flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium"
      style={{
        background: active ? 'var(--gp-accent-soft)' : 'transparent',
        color: active ? 'var(--gp-accent)' : 'var(--gp-text-muted)',
      }}
      onClick={onClick}
    >
      <span className="opacity-60">{step}</span>
      {icon}
      {label}
    </button>
  );
}

/** Clamp publish rail width for small windows. */
export function clampPublishWidth(width: number): number {
  return Math.min(480, Math.max(280, width));
}
