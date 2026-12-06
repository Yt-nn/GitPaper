import { useEffect, useRef } from 'react';
import type { Editor } from '@tiptap/react';
import { Check, Loader2, X } from 'lucide-react';
import { useAiStore } from '../../stores/ai-store';

interface AiSuggestionDialogProps {
  editor: Editor | null;
  /** Only the tab that started the request shows the panel. */
  ownerPath: string;
  /** Applies the accepted text to the editor. */
  onAccept: (text: string, from: number, to: number) => void;
}

const SCENE_LABEL: Record<string, string> = {
  polish: '润色',
  rewrite: '改写',
  continue: '续写',
  translate: '翻译',
  summarize: '摘要',
  custom: '生成',
};

/**
 * Narrow comparison panel beside the selection.
 *
 * AI output never touches the document directly: the user sees the original and
 * the suggestion and has to accept explicitly. Ghost continuations (no
 * selection) are drawn in the editor instead of here.
 */
export function AiSuggestionDialog({ editor, ownerPath, onAccept }: AiSuggestionDialogProps) {
  const suggestion = useAiStore((s) => s.suggestion);
  const cancel = useAiStore((s) => s.cancel);
  const dismiss = useAiStore((s) => s.dismiss);
  const outputRef = useRef<HTMLDivElement>(null);

  const visible =
    !!suggestion &&
    !suggestion.ghost &&
    (!suggestion.ownerPath || suggestion.ownerPath === ownerPath);

  useEffect(() => {
    if (!visible || !suggestion?.streaming) return;
    const node = outputRef.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [suggestion?.text, suggestion?.streaming, visible]);

  useEffect(() => {
    if (!visible) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      if (suggestion?.streaming) void cancel();
      dismiss();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [visible, suggestion?.streaming, cancel, dismiss]);

  if (!visible || !suggestion) return null;

  const { streaming, error, text, original, scene } = suggestion;
  const canAccept = !streaming && !error && text.trim().length > 0;
  const inserts = scene === 'continue' || suggestion.from === suggestion.to;

  let top = 12;
  let left = 12;
  try {
    if (editor) {
      const scroll = editor.view.dom.closest('.gp-editor-scroll');
      if (scroll instanceof HTMLElement) {
        const coords = editor.view.coordsAtPos(
          Math.min(suggestion.to, editor.state.doc.content.size),
        );
        const box = scroll.getBoundingClientRect();
        const width = 288;
        top = coords.bottom - box.top + scroll.scrollTop + 8;
        left = coords.right - box.left + scroll.scrollLeft + 12;
        const maxLeft = Math.max(12, scroll.clientWidth - width - 16);
        if (left > maxLeft) left = maxLeft;
        if (left < 12) left = 12;
        if (top < 8) top = 8;
      }
    }
  } catch {
    top = 12;
    left = 12;
  }

  const reject = () => {
    if (streaming) void cancel();
    dismiss();
  };

  return (
    <div
      role="dialog"
      aria-label="AI 结果预览"
      className="gp-ai-inline absolute z-40 flex max-h-96 w-72 flex-col overflow-hidden"
      style={{ top, left }}
      onMouseDown={(event) => event.preventDefault()}
    >
      <div
        className="flex shrink-0 items-center justify-between border-b px-2.5 py-1.5"
        style={{ borderColor: 'var(--gp-border)' }}
      >
        <div className="flex items-center gap-1.5">
          <span className="text-xs font-semibold" style={{ color: 'var(--gp-text)' }}>
            AI {SCENE_LABEL[scene] ?? '结果'}
          </span>
          {streaming && (
            <span className="flex items-center gap-1 text-[10px]" style={{ color: 'var(--gp-text-muted)' }}>
              <Loader2 size={10} className="animate-spin" />
              生成中
            </span>
          )}
        </div>
        <button
          className="rounded p-0.5"
          style={{ color: 'var(--gp-text-muted)' }}
          title="关闭"
          onClick={reject}
        >
          <X size={13} />
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-auto px-2.5 py-2">
        {original && (
          <section className="mb-2">
            <div className="mb-1 text-[10px] font-medium" style={{ color: 'var(--gp-text-muted)' }}>
              原文
            </div>
            <div
              className="max-h-24 overflow-auto whitespace-pre-wrap rounded border px-2 py-1.5 text-[11px] leading-relaxed"
              style={{
                borderColor: 'var(--gp-border)',
                background: 'var(--gp-bg-muted)',
                color: 'var(--gp-text-muted)',
              }}
            >
              {original}
            </div>
          </section>
        )}

        <section>
          <div className="mb-1 text-[10px] font-medium" style={{ color: 'var(--gp-text-muted)' }}>
            {scene === 'continue' ? '续写内容' : '建议'}
          </div>
          <div
            ref={outputRef}
            className="max-h-36 overflow-auto whitespace-pre-wrap rounded border px-2 py-1.5 text-[11px] leading-relaxed"
            style={{
              borderColor: error ? 'var(--gp-danger)' : 'var(--gp-border)',
              background: 'var(--gp-bg)',
              color: 'var(--gp-text)',
            }}
          >
            {text || (streaming ? '…' : '（无内容）')}
          </div>
          {error && (
            <div className="mt-1 text-[10px]" style={{ color: 'var(--gp-danger)' }}>
              {error}
            </div>
          )}
        </section>
      </div>

      <div
        className="flex shrink-0 items-center justify-end gap-1.5 border-t px-2.5 py-1.5"
        style={{ borderColor: 'var(--gp-border)' }}
      >
        <span className="mr-auto text-[10px]" style={{ color: 'var(--gp-text-muted)' }}>
          {inserts ? '接受后插入' : '接受后替换'}
        </span>
        <button
          className="rounded px-2 py-1 text-[11px]"
          style={{ color: 'var(--gp-text-muted)' }}
          onClick={reject}
        >
          {streaming ? '停止' : '拒绝'}
        </button>
        <button
          className="flex items-center gap-1 rounded px-2 py-1 text-[11px] text-white disabled:opacity-40"
          style={{ background: 'var(--gp-accent)' }}
          disabled={!canAccept}
          onClick={() => {
            onAccept(text, suggestion.from, suggestion.to);
            dismiss();
          }}
        >
          <Check size={12} />
          接受
        </button>
      </div>
    </div>
  );
}
