import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUp, Loader2, Sparkles, X } from 'lucide-react';
import type { Editor } from '@tiptap/react';
import { useAiStore } from '../../stores/ai-store';
import { extractSelection } from '../../editor/ai-selection';
import type { PMDoc } from '../../editor/types';

interface AiPromptBarProps {
  editor: Editor | null;
  open: boolean;
  onClose: () => void;
  documentTitle: string;
  /** Current document model, used for heading context. */
  doc?: PMDoc;
  /** Tab path recorded on the suggestion so other editors ignore it. */
  ownerPath?: string;
}

/** Characters of surrounding text sent with each request. */
const CONTEXT_CHARS = 500;

const SUGGESTIONS = [
  '把这段写得更简洁',
  '补充一个具体的例子',
  '改成更正式的语气',
  '列出这一节的要点',
];

/**
 * Free-form AI input anchored above the status bar.
 *
 * The selection menu covers the common one-click actions; this bar exists for
 * everything else, so the user is not limited to a fixed list of verbs.
 */
export function AiPromptBar({
  editor,
  open,
  onClose,
  documentTitle,
  doc,
  ownerPath,
}: AiPromptBarProps) {
  const config = useAiStore((s) => s.config);
  const runSelection = useAiStore((s) => s.runSelection);
  const activeRequestId = useAiStore((s) => s.activeRequestId);

  const [instruction, setInstruction] = useState('');
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const headings = useMemo(() => {
    if (!doc) return [] as string[];
    const result: string[] = [];
    for (const node of doc.content) {
      if (node.type === 'heading' && node.content) {
        const text = node.content.map((child) => child.text ?? '').join('').trim();
        if (text) result.push(text);
      }
    }
    return result;
  }, [doc]);

  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  if (!open || !editor || !config?.enabled) return null;

  const busy = activeRequestId !== null;

  const submit = () => {
    const text = instruction.trim();
    if (!text) return;

    const { from, to } = editor.state.selection;
    const payload =
      from === to
        ? { text: '', isBlock: false, startIndex: 0, endIndex: 0 }
        : extractSelection(editor, from, to);

    const fullText = editor.state.doc.textBetween(0, editor.state.doc.content.size, '\n', '\n');
    const plainFrom = editor.state.doc.textBetween(0, from, '\n', '\n').length;
    const plainTo = plainFrom + (from === to ? 0 : editor.state.doc.textBetween(from, to, '\n', '\n').length);

    setInstruction('');
    void runSelection({
      scene: 'custom',
      selection: payload.text,
      contextBefore: fullText.slice(Math.max(0, plainFrom - CONTEXT_CHARS), plainFrom),
      contextAfter: fullText.slice(plainTo, plainTo + CONTEXT_CHARS),
      documentTitle,
      headings,
      from,
      to,
      instruction: text,
      blockRange: payload.isBlock
        ? { startIndex: payload.startIndex, endIndex: payload.endIndex }
        : null,
      ownerPath: ownerPath ?? null,
      documentSignature: JSON.stringify(editor.getJSON()),
    });
  };

  return (
    <div
      className="gp-fade-in shrink-0 border-t px-3 py-2"
      style={{ borderColor: 'var(--gp-border)', background: 'var(--gp-bg-muted)' }}
    >
      <div className="mb-1.5 flex items-center justify-between">
        <span
          className="flex items-center gap-1 text-[11px] font-medium"
          style={{ color: 'var(--gp-accent)' }}
        >
          <Sparkles size={11} />
          AI 写作助手
        </span>
        <button
          type="button"
          className="rounded p-0.5"
          style={{ color: 'var(--gp-text-muted)' }}
          title="关闭"
          onClick={onClose}
        >
          <X size={12} />
        </button>
      </div>

      <div className="flex items-end gap-1.5">
        <textarea
          ref={inputRef}
          rows={2}
          className="min-w-0 flex-1 resize-none rounded-md border px-2.5 py-1.5 text-xs outline-none"
          style={{
            background: 'var(--gp-bg)',
            borderColor: 'var(--gp-border)',
            color: 'var(--gp-text)',
          }}
          placeholder="描述你想怎么改，例如「把这段改写成三个要点」"
          value={instruction}
          onChange={(event) => setInstruction(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault();
              submit();
            }
            if (event.key === 'Escape') onClose();
          }}
        />
        <button
          type="button"
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-white disabled:opacity-40"
          style={{ background: 'var(--gp-accent)' }}
          disabled={busy || !instruction.trim()}
          title="发送（Enter）"
          onClick={submit}
        >
          {busy ? <Loader2 size={14} className="animate-spin" /> : <ArrowUp size={14} />}
        </button>
      </div>

      <div className="mt-1.5 flex flex-wrap gap-1">
        {SUGGESTIONS.map((item) => (
          <button
            key={item}
            type="button"
            className="rounded-full border px-2 py-0.5 text-[10px]"
            style={{ borderColor: 'var(--gp-border)', color: 'var(--gp-text-muted)' }}
            onClick={() => {
              setInstruction(item);
              inputRef.current?.focus();
            }}
          >
            {item}
          </button>
        ))}
      </div>

      <div className="mt-1 text-[10px]" style={{ color: 'var(--gp-text-muted)' }}>
        {editor.state.selection.from === editor.state.selection.to
          ? '未选中文字时，AI 会参考光标附近的上下文'
          : '将基于选中的文字生成结果'}
      </div>
    </div>
  );
}
