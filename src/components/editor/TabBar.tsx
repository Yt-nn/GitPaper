import { X, Circle } from 'lucide-react';
import { useDocumentStore } from '../../stores/document-store';

interface TabBarProps {
  onClose: (path: string) => void;
}

export function TabBar({ onClose }: TabBarProps) {
  const tabs = useDocumentStore((s) => s.tabs);
  const activePath = useDocumentStore((s) => s.activePath);
  const setActive = useDocumentStore((s) => s.setActive);

  if (tabs.length === 0) return null;

  return (
    <div
      className="flex items-stretch overflow-x-auto border-b"
      style={{ borderColor: 'var(--gp-border)', background: 'var(--gp-bg-muted)' }}
    >
      {tabs.map((tab) => {
        const isActive = tab.path === activePath;
        return (
          <div
            key={tab.path}
            className="gp-tab group flex min-w-0 max-w-[220px] cursor-pointer items-center gap-1.5 border-r px-3 py-1.5 text-[13px]"
            style={{
              borderColor: 'var(--gp-border)',
              background: isActive ? 'var(--gp-bg)' : 'transparent',
              color: isActive ? 'var(--gp-text)' : 'var(--gp-text-muted)',
              borderTop: isActive ? '2px solid var(--gp-accent)' : '2px solid transparent',
            }}
            onClick={() => setActive(tab.path)}
            onMouseDown={(event) => {
              // Middle-click closes, matching browser tab muscle memory.
              if (event.button === 1) {
                event.preventDefault();
                onClose(tab.path);
              }
            }}
            title={tab.path}
          >
            {tab.dirty && (
              <Circle size={7} fill="currentColor" style={{ color: 'var(--gp-accent)' }} />
            )}
            <span className="truncate">{tab.title}</span>
            {tab.saveError && (
              <span
                className="flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full text-[9px] font-bold text-white"
                style={{ background: 'var(--gp-danger)' }}
                title={`保存失败：${tab.saveError}`}
              >
                !
              </span>
            )}
            <button
              className="ml-auto rounded p-0.5 opacity-0 transition-opacity hover:bg-black/10 group-hover:opacity-100"
              onClick={(event) => {
                event.stopPropagation();
                onClose(tab.path);
              }}
              title="关闭 (Ctrl+W)"
              aria-label={`关闭 ${tab.title}`}
            >
              <X size={12} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
