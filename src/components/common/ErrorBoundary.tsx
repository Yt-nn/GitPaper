import { Component, Fragment, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, RotateCw } from 'lucide-react';

interface ErrorBoundaryProps {
  children: ReactNode;
  /** Shown in the fallback header, e.g. "编辑器". */
  label?: string;
  /** Called when the user clicks retry. */
  onReset?: () => void;
}

interface ErrorBoundaryState {
  error: Error | null;
  /** Bumped on retry so the children remount with a clean instance. */
  attempt: number;
}

/**
 * Catches render/effect errors in a subtree so a single failing component
 * cannot unmount the whole app (which previously produced a white screen).
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null, attempt: 0 };

  static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    // Keep the details in the console for diagnostics; never surface a blank page.
    console.error('[GitPaper] 组件渲染失败', error, info.componentStack);
  }

  private reset = () => {
    // Bumping `attempt` remounts the subtree: merely clearing the error would
    // immediately re-throw if the failure is deterministic and leave the user
    // staring at the same message with no way forward.
    this.setState((prev) => ({ error: null, attempt: prev.attempt + 1 }));
    this.props.onReset?.();
  };

  render() {
    const { error } = this.state;
    if (!error) {
      return <Fragment key={this.state.attempt}>{this.props.children}</Fragment>;
    }

    return (
      <div
        className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center"
        style={{ background: 'var(--gp-bg)', color: 'var(--gp-text)' }}
      >
        <AlertTriangle size={30} strokeWidth={1.4} style={{ color: 'var(--gp-danger)' }} />
        <div className="text-sm font-medium">
          {this.props.label ?? '此区域'}加载失败
        </div>
        <div
          className="max-w-lg break-words rounded border px-3 py-2 text-left font-mono text-[11px] leading-relaxed"
          style={{
            borderColor: 'var(--gp-border)',
            background: 'var(--gp-bg-muted)',
            color: 'var(--gp-text-muted)',
          }}
        >
          {error.message}
        </div>
        <button
          className="mt-1 flex items-center gap-1.5 rounded px-3 py-1.5 text-xs text-white"
          style={{ background: 'var(--gp-accent)' }}
          onClick={this.reset}
        >
          <RotateCw size={12} />
          重试
        </button>
        <div className="text-[11px]" style={{ color: 'var(--gp-text-muted)' }}>
          你的文件内容未受影响，可切换到其他标签页继续工作
        </div>
      </div>
    );
  }
}
