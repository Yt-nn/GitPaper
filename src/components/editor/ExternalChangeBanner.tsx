import { AlertTriangle, RotateCw } from 'lucide-react';

interface ExternalChangeBannerProps {
  title: string;
  onReload: () => void;
  onOverwrite: () => void;
  onDismiss: () => void;
}

/**
 * Shown when the file on disk changed while the tab still has local edits.
 * The user picks which side wins — never silently.
 */
export function ExternalChangeBanner({
  title,
  onReload,
  onOverwrite,
  onDismiss,
}: ExternalChangeBannerProps) {
  return (
    <div
      className="flex flex-wrap items-center gap-2 border-b px-4 py-2 text-[12px]"
      style={{
        borderColor: 'var(--gp-border)',
        background: 'color-mix(in srgb, var(--gp-warning) 14%, var(--gp-paper))',
        color: 'var(--gp-text)',
      }}
    >
      <AlertTriangle size={14} style={{ color: 'var(--gp-warning)' }} />
      <span className="min-w-0 flex-1">
        「{title}」已在外部被修改。重新加载会丢弃本地未保存修改；覆盖磁盘会用当前编辑器内容写回。
      </span>
      <button
        type="button"
        className="rounded px-2 py-1 font-medium text-white"
        style={{ background: 'var(--gp-accent)' }}
        onClick={onReload}
      >
        重新加载
      </button>
      <button
        type="button"
        className="rounded border px-2 py-1"
        style={{ borderColor: 'var(--gp-border)', color: 'var(--gp-text)' }}
        onClick={onOverwrite}
      >
        覆盖磁盘
      </button>
      <button
        type="button"
        className="rounded px-2 py-1"
        style={{ color: 'var(--gp-text-muted)' }}
        onClick={onDismiss}
      >
        稍后
      </button>
    </div>
  );
}

interface SaveErrorBannerProps {
  title: string;
  message: string;
  onRetry: () => void;
}

/** Sticky failure strip — autosave skip must not look like a successful save. */
export function SaveErrorBanner({ title, message, onRetry }: SaveErrorBannerProps) {
  return (
    <div
      className="flex flex-wrap items-center gap-2 border-b px-4 py-2 text-[12px]"
      style={{
        borderColor: 'var(--gp-border)',
        background: 'color-mix(in srgb, var(--gp-danger) 12%, var(--gp-paper))',
        color: 'var(--gp-text)',
      }}
    >
      <AlertTriangle size={14} style={{ color: 'var(--gp-danger)' }} />
      <span className="min-w-0 flex-1">
        「{title}」保存失败：{message}
      </span>
      <button
        type="button"
        className="flex items-center gap-1 rounded px-2 py-1 font-medium text-white"
        style={{ background: 'var(--gp-accent)' }}
        onClick={onRetry}
      >
        <RotateCw size={12} />
        重试保存
      </button>
    </div>
  );
}
