import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import {
  ArrowUp,
  BookOpen,
  FileText,
  Loader2,
  Search,
  Sparkles,
  Square,
  X,
} from 'lucide-react';
import type { QaSource } from '../../types';
import * as api from '../../services/api';
import { useAiStore } from '../../stores/ai-store';

interface RepoAskPanelProps {
  onClose: () => void;
  /** Opens a document and jumps to the cited heading. */
  onOpenCitation: (path: string, section: string | null) => void;
}

interface Turn {
  id: string;
  question: string;
  answer: string;
  sources: QaSource[];
  streaming: boolean;
  error: string | null;
}

const SUGGESTIONS = [
  '这个项目的部署流程是什么？',
  '哪些文档提到了配置项？',
  '新人应该先读哪几篇文档？',
];

let turnSeq = 0;

/**
 * Ask the repository a question.
 *
 * Answers must cite `path#section`, and every citation is clickable. When the
 * index has nothing relevant the backend answers honestly without calling a
 * model, so this panel never invents documentation.
 */
export function RepoAskPanel({ onClose, onOpenCitation }: RepoAskPanelProps) {
  const aiConfig = useAiStore((s) => s.config);
  const loadAiConfig = useAiStore((s) => s.loadConfig);

  const [question, setQuestion] = useState('');
  const [turns, setTurns] = useState<Turn[]>([]);
  const [busy, setBusy] = useState(false);
  const [indexStatus, setIndexStatus] = useState<{ docs: number } | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const activeRequestRef = useRef<string | null>(null);

  useEffect(() => {
    void loadAiConfig();
  }, [loadAiConfig]);

  // The index is built in the background after the workspace opens; refresh
  // the document count when it becomes ready instead of showing 0 forever.
  useEffect(() => {
    const refreshStatus = () => {
      void api
        .repoIndexStatus()
        .then((status) => setIndexStatus({ docs: status.docs }))
        .catch(() => setIndexStatus(null));
    };
    refreshStatus();
    const unlistenReady = listen('repo-index-ready', refreshStatus).catch(() => null);
    const unlistenFailed = listen('repo-index-failed', refreshStatus).catch(() => null);
    return () => {
      void unlistenReady.then((fn) => fn?.());
      void unlistenFailed.then((fn) => fn?.());
    };
  }, []);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  // Keep the newest answer in view while it streams.
  useEffect(() => {
    const container = scrollRef.current;
    if (!container) return;
    container.scrollTop = container.scrollHeight;
  }, [turns]);

  const ask = useCallback(
    async (text: string) => {
      const trimmed = text.trim();
      if (!trimmed || busy) return;

      turnSeq += 1;
      const id = `qa-${Date.now()}-${turnSeq}`;
      activeRequestRef.current = id;
      setBusy(true);
      setQuestion('');
      setTurns((prev) => [
        ...prev,
        { id, question: trimmed, answer: '', sources: [], streaming: true, error: null },
      ]);

      const patch = (update: (turn: Turn) => Turn) => {
        setTurns((prev) => prev.map((turn) => (turn.id === id ? update(turn) : turn)));
      };

      try {
        // Sources first: they are local and instant, so the user sees what the
        // answer will be based on before the first token arrives.
        const sources = await api.repoAskSources(trimmed).catch(() => [] as QaSource[]);
        patch((turn) => ({ ...turn, sources }));

        await api.repoAsk({ requestId: id, question: trimmed }, (event) => {
          if (event.type === 'delta') {
            patch((turn) => ({ ...turn, answer: turn.answer + event.text }));
          } else if (event.type === 'error') {
            patch((turn) => ({ ...turn, streaming: false, error: event.message }));
          } else {
            patch((turn) => ({ ...turn, streaming: false }));
          }
        });
        patch((turn) => ({ ...turn, streaming: false }));
      } catch (error) {
        const cancelled = (error as { code?: string }).code === 'AI_CANCELLED';
        patch((turn) => ({
          ...turn,
          streaming: false,
          error: cancelled ? null : (error as Error).message,
        }));
      } finally {
        activeRequestRef.current = null;
        setBusy(false);
      }
    },
    [busy],
  );

  const stop = () => {
    const id = activeRequestRef.current;
    if (!id) return;
    void api.aiCancel(id).catch(() => undefined);
  };

  const disabled = !aiConfig?.enabled;

  return (
    <div
      className="fixed inset-x-0 bottom-0 top-12 z-[70] flex items-center justify-center bg-black/35"
      onClick={onClose}
    >
      <div
        className="gp-dialog flex h-[620px] w-[720px] max-w-[94vw] flex-col rounded-lg border shadow-2xl"
        style={{ background: 'var(--gp-bg)', borderColor: 'var(--gp-border)' }}
        onClick={(event) => event.stopPropagation()}
      >
        <header
          className="flex shrink-0 items-center gap-2 border-b px-4 py-3"
          style={{ borderColor: 'var(--gp-border)' }}
        >
          <BookOpen size={16} style={{ color: 'var(--gp-accent)' }} />
          <div className="min-w-0 flex-1">
            <div className="text-[13px] font-semibold" style={{ color: 'var(--gp-text)' }}>
              问仓库
            </div>
            <div className="text-[11px]" style={{ color: 'var(--gp-text-muted)' }}>
              {indexStatus
                ? `已索引 ${indexStatus.docs} 篇文档 · 回答会标注来源`
                : '正在读取索引…'}
            </div>
          </div>
          <button
            type="button"
            className="rounded p-1.5"
            style={{ color: 'var(--gp-text-muted)' }}
            title="关闭"
            onClick={onClose}
          >
            <X size={14} />
          </button>
        </header>

        {disabled && (
          <div
            className="mx-4 mt-3 rounded border px-3 py-2 text-[11px]"
            style={{
              borderColor: 'var(--gp-border)',
              background: 'var(--gp-bg-muted)',
              color: 'var(--gp-text-muted)',
            }}
          >
            需要先在设置中启用 AI 并配置模型。检索本身在本地完成，只有命中的章节会发送给模型。
          </div>
        )}

        <div ref={scrollRef} className="min-h-0 flex-1 overflow-auto px-4 py-3">
          {turns.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center gap-3">
              <Search size={26} strokeWidth={1.3} style={{ color: 'var(--gp-text-muted)' }} />
              <div className="text-[12px]" style={{ color: 'var(--gp-text-muted)' }}>
                就当前仓库的文档提问，回答会引用具体章节
              </div>
              <div className="flex flex-wrap justify-center gap-1.5">
                {SUGGESTIONS.map((item) => (
                  <button
                    key={item}
                    type="button"
                    className="rounded-full border px-2.5 py-1 text-[11px]"
                    style={{
                      borderColor: 'var(--gp-border)',
                      color: 'var(--gp-text-muted)',
                    }}
                    disabled={disabled}
                    onClick={() => void ask(item)}
                  >
                    {item}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            turns.map((turn) => (
              <TurnView
                key={turn.id}
                turn={turn}
                onOpenCitation={onOpenCitation}
              />
            ))
          )}
        </div>

        <div
          className="shrink-0 border-t px-3 py-2"
          style={{ borderColor: 'var(--gp-border)' }}
        >
          <div className="flex items-end gap-1.5">
            <textarea
              ref={inputRef}
              rows={2}
              className="min-w-0 flex-1 resize-none rounded-md border px-2.5 py-1.5 text-xs outline-none"
              style={{
                background: 'var(--gp-bg-muted)',
                borderColor: 'var(--gp-border)',
                color: 'var(--gp-text)',
              }}
              placeholder="例如：这个项目的部署流程是什么？"
              value={question}
              disabled={disabled}
              onChange={(event) => setQuestion(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault();
                  void ask(question);
                }
                if (event.key === 'Escape') onClose();
              }}
            />
            {busy ? (
              <button
                type="button"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border"
                style={{ borderColor: 'var(--gp-border)', color: 'var(--gp-text)' }}
                title="停止生成"
                onClick={stop}
              >
                <Square size={12} />
              </button>
            ) : (
              <button
                type="button"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-white disabled:opacity-40"
                style={{ background: 'var(--gp-accent)' }}
                disabled={disabled || !question.trim()}
                title="提问（Enter）"
                onClick={() => void ask(question)}
              >
                <ArrowUp size={14} />
              </button>
            )}
          </div>
          <div className="mt-1 text-[10px]" style={{ color: 'var(--gp-text-muted)' }}>
            检索在本地完成；只有命中的章节会发送给模型。
          </div>
        </div>
      </div>
    </div>
  );
}

function TurnView({
  turn,
  onOpenCitation,
}: {
  turn: Turn;
  onOpenCitation: (path: string, section: string | null) => void;
}) {
  const segments = useMemo(() => splitCitations(turn.answer), [turn.answer]);

  return (
    <div className="mb-4">
      <div className="mb-1.5 flex items-start gap-1.5">
        <span
          className="mt-[3px] shrink-0 rounded px-1 text-[10px] font-medium"
          style={{ background: 'var(--gp-bg-sunken)', color: 'var(--gp-text-muted)' }}
        >
          问
        </span>
        <div className="text-[12px] font-medium" style={{ color: 'var(--gp-text)' }}>
          {turn.question}
        </div>
      </div>

      <div className="pl-6">
        {turn.answer ? (
          <div
            className="whitespace-pre-wrap text-[12px] leading-relaxed"
            style={{ color: 'var(--gp-text)' }}
          >
            {segments.map((segment, index) =>
              segment.citation ? (
                <button
                  key={index}
                  type="button"
                  className="mx-0.5 rounded px-1 text-[11px] underline"
                  style={{
                    background: 'var(--gp-accent-soft)',
                    color: 'var(--gp-accent)',
                  }}
                  title={`打开 ${segment.text}`}
                  onClick={() => {
                    const [path, section] = segment.text.split('#');
                    onOpenCitation(path, section ?? null);
                  }}
                >
                  {segment.text}
                </button>
              ) : (
                <span key={index}>{segment.text}</span>
              ),
            )}
          </div>
        ) : turn.streaming ? (
          <div
            className="flex items-center gap-1.5 text-[11px]"
            style={{ color: 'var(--gp-text-muted)' }}
          >
            <Loader2 size={11} className="animate-spin" />
            正在检索并生成…
          </div>
        ) : null}

        {turn.error && (
          <div className="mt-1 text-[11px]" style={{ color: 'var(--gp-danger)' }}>
            {turn.error}
          </div>
        )}

        {turn.sources.length > 0 && (
          <div className="mt-2">
            <div
              className="mb-1 flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide"
              style={{ color: 'var(--gp-text-muted)' }}
            >
              <Sparkles size={10} />
              参考的章节
            </div>
            {turn.sources.map((source) => (
              <button
                key={`${source.path}:${source.section ?? ''}`}
                type="button"
                className="mb-1 flex w-full items-start gap-1.5 rounded border px-2 py-1 text-left"
                style={{
                  borderColor: 'var(--gp-border)',
                  background: 'var(--gp-bg-muted)',
                }}
                onClick={() => onOpenCitation(source.path, source.section)}
                title={source.path}
              >
                <FileText
                  size={11}
                  style={{ color: 'var(--gp-text-muted)', marginTop: 2, flexShrink: 0 }}
                />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[11px]" style={{ color: 'var(--gp-text)' }}>
                    {source.section ?? source.title ?? source.path}
                  </div>
                  <div
                    className="truncate text-[10px]"
                    style={{ color: 'var(--gp-text-muted)' }}
                  >
                    {source.path}
                    {source.section ? ` · ${source.section}` : ''}
                  </div>
                </div>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

interface Segment {
  text: string;
  citation: boolean;
}

/**
 * Splits an answer into plain text and `[path#section]` citations.
 *
 * Only repository-looking paths become links; ordinary bracketed prose stays
 * as text so the answer never renders a dead link.
 */
export function splitCitations(answer: string): Segment[] {
  const segments: Segment[] = [];
  const pattern = /\[([^\]\s]+)\]/g;
  let last = 0;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(answer)) !== null) {
    const inner = match[1];
    if (!looksLikeCitation(inner)) continue;
    if (match.index > last) {
      segments.push({ text: answer.slice(last, match.index), citation: false });
    }
    segments.push({ text: inner, citation: true });
    last = match.index + match[0].length;
  }

  if (last < answer.length) {
    segments.push({ text: answer.slice(last), citation: false });
  }
  return segments;
}

function looksLikeCitation(text: string): boolean {
  const path = text.split('#')[0].toLowerCase();
  return (
    path.endsWith('.md') ||
    path.endsWith('.markdown') ||
    path.endsWith('.mdx') ||
    path.endsWith('.txt') ||
    path.endsWith('.yml') ||
    path.endsWith('.yaml') ||
    path.endsWith('.json') ||
    path.endsWith('.toml')
  );
}
