import { useCallback, useEffect, useState } from 'react';
import { Copy, Minus, Square, X } from 'lucide-react';
import { isTauri } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';

/** Elements that must keep their own click behaviour instead of dragging. */
const INTERACTIVE = 'button, a, input, select, textarea, label, [role="button"], [data-no-drag]';

/**
 * Mouse handler that turns an element into a window drag handle.
 *
 * The `data-tauri-drag-region` attribute only works when the injected Tauri
 * script recognises its value, which differs between versions — with an
 * undecorated window that left the title bar impossible to drag. Calling
 * `startDragging` directly is version-independent.
 *
 * The OS move loop must start inside `mousedown` itself. Deferring it to
 * `mousemove` (after an async IPC round-trip) left the window stuck in place,
 * because the webview had already swallowed the press. A second press
 * (`detail === 2`) maximizes instead, like a native title bar.
 */
export function useWindowDrag() {
  return useCallback((event: React.MouseEvent) => {
    if (!isTauri() || event.button !== 0) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest(INTERACTIVE)) return;

    const win = getCurrentWindow();
    if (event.detail === 2) {
      void win.toggleMaximize().catch((error: Error) => console.error(error));
      return;
    }

    event.preventDefault();
    void win.startDragging().catch((error: Error) => console.error(error));
  }, []);
}

/**
 * Minimize / maximize / close for the custom title bar.
 *
 * The window is undecorated, so these replace the native buttons. Close calls
 * `window.close()` instead of exiting directly: that fires `CloseRequested`,
 * which the backend turns into `app-close-requested` so unsaved documents are
 * saved before the app quits.
 */
export function WindowControls() {
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    if (!isTauri()) return;
    const win = getCurrentWindow();
    let unlisten: (() => void) | null = null;
    const sync = () => {
      void win.isMaximized().then(setMaximized).catch(() => undefined);
    };
    sync();
    void win
      .onResized(sync)
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => null);
    return () => unlisten?.();
  }, []);

  // The browser preview has no window to control.
  if (!isTauri()) return null;

  const win = getCurrentWindow();

  return (
    <div className="flex h-full shrink-0 items-stretch">
      <button
        type="button"
        className="gp-window-btn flex w-11 items-center justify-center"
        style={{ color: 'var(--gp-text-muted)' }}
        title="最小化"
        aria-label="最小化"
        onClick={() => void win.minimize()}
      >
        <Minus size={14} />
      </button>
      <button
        type="button"
        className="gp-window-btn flex w-11 items-center justify-center"
        style={{ color: 'var(--gp-text-muted)' }}
        title={maximized ? '还原' : '最大化'}
        aria-label={maximized ? '还原' : '最大化'}
        onClick={() => void win.toggleMaximize()}
      >
        {maximized ? <Copy size={12} /> : <Square size={12} />}
      </button>
      <button
        type="button"
        className="gp-window-close flex w-11 items-center justify-center"
        title="关闭"
        aria-label="关闭"
        onClick={() => void win.close()}
      >
        <X size={15} />
      </button>
    </div>
  );
}

/**
 * Floating window controls for screens without a top bar (login, startup).
 *
 * The window is undecorated, so without this the user could not move or close
 * it from those screens. It overlays the top edge instead of taking layout
 * space, so the login hero keeps its full-bleed background.
 */
export function TitleBarOverlay() {
  const onMouseDown = useWindowDrag();
  if (!isTauri()) return null;
  return (
    <div
      className="fixed inset-x-0 top-0 z-[60] flex h-10 items-stretch"
      onMouseDown={onMouseDown}
    >
      <div className="flex-1" />
      <WindowControls />
    </div>
  );
}
