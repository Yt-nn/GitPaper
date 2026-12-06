import { CheckCircle2, AlertCircle, Info, X } from 'lucide-react';
import { useAppStore } from '../../stores/app-store';

export function Toasts() {
  const toasts = useAppStore((s) => s.toasts);
  const dismiss = useAppStore((s) => s.dismissToast);

  if (toasts.length === 0) return null;

  return (
    <div className="pointer-events-none fixed bottom-4 right-4 z-[100] flex w-[360px] flex-col gap-2">
      {toasts.map((toast) => {
        const color =
          toast.kind === 'success'
            ? 'var(--gp-success)'
            : toast.kind === 'error'
              ? 'var(--gp-danger)'
              : 'var(--gp-accent)';
        const Icon =
          toast.kind === 'success' ? CheckCircle2 : toast.kind === 'error' ? AlertCircle : Info;

        return (
          <div
            key={toast.id}
            className="gp-fade-in pointer-events-auto flex items-start gap-2 rounded-md border px-3 py-2.5 shadow-lg"
            style={{
              background: 'var(--gp-bg)',
              borderColor: 'var(--gp-border)',
              borderLeft: `3px solid ${color}`,
            }}
          >
            <Icon size={15} style={{ color, marginTop: 1, flexShrink: 0 }} />
            <div className="flex-1 text-xs leading-relaxed" style={{ color: 'var(--gp-text)' }}>
              {toast.message}
            </div>
            <button
              className="shrink-0 rounded p-0.5"
              style={{ color: 'var(--gp-text-muted)' }}
              onClick={() => dismiss(toast.id)}
            >
              <X size={12} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
