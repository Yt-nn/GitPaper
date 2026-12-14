import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FileMinus2,
  FilePen,
  FilePlus2,
  FileQuestion,
  Loader2,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  XCircle,
  EyeOff,
  Undo2,
} from 'lucide-react';
import type {
  FileReview,
  GitFileStatusKind,
  PublishReview,
  ReviewIssue,
  ReviewSeverity,
  SectionChange,
} from '../../types';
import * as api from '../../services/api';
import { useAppStore } from '../../stores/app-store';
import { useAiStore } from '../../stores/ai-store';
import {
  loadIgnoredReviewKeys,
  reviewIssueKey,
  saveIgnoredReviewKeys,
} from '../../utils/review-ignore';

interface PublishReviewPanelProps {
  /** Called when the user clicks a file or section to inspect it. */
  onOpenFile: (path: string) => void;
  /** Called after the user accepts the review and wants to publish. */
  onPublish: (opts?: {
    message?: string;
    summary?: { errors: number; warnings: number };
  }) => void;
  onSummary?: (summary: { errors: number; warnings: number }) => void;
}

const STATUS_META: Record<
  GitFileStatusKind,
  { label: string; color: string; icon: typeof FilePen }
> = {
  added: { label: '新增', color: 'var(--gp-success)', icon: FilePlus2 },
  modified: { label: '修改', color: 'var(--gp-warning)', icon: FilePen },
  deleted: { label: '删除', color: 'var(--gp-danger)', icon: FileMinus2 },
  renamed: { label: '重命名', color: 'var(--gp-accent)', icon: FilePen },
  untracked: { label: '未跟踪', color: 'var(--gp-text-muted)', icon: FileQuestion },
  conflicted: { label: '冲突', color: 'var(--gp-danger)', icon: AlertTriangle },
};

const SEVERITY_META: Record<
  ReviewSeverity,
  { label: string; color: string; icon: typeof XCircle }
> = {
  error: { label: '必须处理', color: 'var(--gp-danger)', icon: XCircle },
  warning: { label: '建议检查', color: 'var(--gp-warning)', icon: AlertTriangle },
  info: { label: '提示', color: 'var(--gp-text-muted)', icon: CheckCircle2 },
};

/**
 * Pre-publish review: what changed, section by section, plus the checks that
 * catch the mistakes a line diff cannot show (broken links, pasted tokens,
 * accidental mass deletion).
 */
export function PublishReviewPanel({
  onOpenFile,
  onPublish,
  onSummary,
}: PublishReviewPanelProps) {
  const pushToast = useAppStore((s) => s.pushToast);
  const workspaceRoot = useAppStore((s) => s.workspace?.root ?? null);
  const aiConfig = useAiStore((s) => s.config);
  const loadAiConfig = useAiStore((s) => s.loadConfig);

  const [review, setReview] = useState<PublishReview | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [issuesOpen, setIssuesOpen] = useState(true);
  const [summary, setSummary] = useState<string | null>(null);
  const [summarizing, setSummarizing] = useState(false);
  const [ignoredKeys, setIgnoredKeys] = useState<Set<string>>(new Set());

  // The parent passes an inline callback, so depending on it directly makes
  // `load` change every render; the load effect would then call the backend in
  // a loop and freeze the publish panel. Keep it behind a ref instead.
  const onSummaryRef = useRef(onSummary);
  onSummaryRef.current = onSummary;
  const ignoredKeysRef = useRef(ignoredKeys);
  ignoredKeysRef.current = ignoredKeys;
  const reviewRef = useRef<PublishReview | null>(review);
  reviewRef.current = review;

  const reportSummary = useCallback(
    (result: PublishReview | null, ignored: Set<string>) => {
      const visible = (result?.issues ?? []).filter(
        (issue) => !ignored.has(reviewIssueKey(issue)),
      );
      onSummaryRef.current?.({
        errors: visible.filter((issue) => issue.severity === 'error').length,
        warnings: visible.filter((issue) => issue.severity === 'warning').length,
      });
    },
    [],
  );

  useEffect(() => {
    let cancelled = false;
    setIgnoredKeys(new Set());
    ignoredKeysRef.current = new Set();
    void loadIgnoredReviewKeys(workspaceRoot).then((keys) => {
      if (cancelled) return;
      ignoredKeysRef.current = keys;
      setIgnoredKeys(keys);
      // The review may already be loaded; refresh the gate with the real keys.
      reportSummary(reviewRef.current, keys);
    });
    return () => {
      cancelled = true;
    };
  }, [workspaceRoot, reportSummary]);

  useEffect(() => {
    void loadAiConfig();
  }, [loadAiConfig]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await api.publishReview();
      setReview(result);
      reviewRef.current = result;
      reportSummary(result, ignoredKeysRef.current);
      // Expand the first few files so the panel is useful without a click.
      setExpanded(new Set(result.files.slice(0, 3).map((f) => f.path)));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Re-run the checks when files change on disk.
  //
  // The panel stays open while the user edits, so without this the report goes
  // stale: a link to an image that was just added would still be reported as
  // missing. The debounce keeps a bulk paste from triggering a scan per file.
  const reloadTimer = useRef<number | null>(null);
  useEffect(() => {
    const schedule = () => {
      if (reloadTimer.current) window.clearTimeout(reloadTimer.current);
      reloadTimer.current = window.setTimeout(() => void load(), 700);
    };

    const unlistenFiles = listen('workspace-files-changed', schedule).catch(() => null);
    const unlistenSaved = listen('file-saved', schedule).catch(() => null);
    const onRefresh = () => schedule();
    window.addEventListener('gp-refresh-tree', onRefresh);

    return () => {
      if (reloadTimer.current) window.clearTimeout(reloadTimer.current);
      void unlistenFiles.then((fn) => fn?.());
      void unlistenSaved.then((fn) => fn?.());
      window.removeEventListener('gp-refresh-tree', onRefresh);
    };
  }, [load]);

  const toggleFile = (path: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const visibleReview = useMemo(() => {
    if (!review) return null;
    const issues = review.issues.filter((issue) => !ignoredKeys.has(reviewIssueKey(issue)));
    return {
      ...review,
      issues,
      summary: {
        ...review.summary,
        errors: issues.filter((issue) => issue.severity === 'error').length,
        warnings: issues.filter((issue) => issue.severity === 'warning').length,
      },
    };
  }, [review, ignoredKeys]);

  const issuesByPath = useMemo(() => {
    const map = new Map<string, ReviewIssue[]>();
    for (const issue of visibleReview?.issues ?? []) {
      const list = map.get(issue.path) ?? [];
      list.push(issue);
      map.set(issue.path, list);
    }
    return map;
  }, [visibleReview]);

  const ignoredCount = (review?.issues.length ?? 0) - (visibleReview?.issues.length ?? 0);

  const ignoreIssue = (issue: ReviewIssue) => {
    if (!workspaceRoot) return;
    // Use the ref so two quick clicks cannot overwrite each other with a stale
    // state snapshot.
    const next = new Set(ignoredKeysRef.current).add(reviewIssueKey(issue));
    ignoredKeysRef.current = next;
    setIgnoredKeys(next);
    void saveIgnoredReviewKeys(workspaceRoot, next);
    reportSummary(reviewRef.current, next);
    pushToast({
      kind: 'info',
      message: '已忽略这项检查，可在「发布检查」上方恢复',
    });
  };

  const restoreIgnored = () => {
    if (!workspaceRoot) return;
    const empty = new Set<string>();
    ignoredKeysRef.current = empty;
    setIgnoredKeys(empty);
    void saveIgnoredReviewKeys(workspaceRoot, empty);
    onSummaryRef.current?.({
      errors: reviewRef.current?.summary.errors ?? 0,
      warnings: reviewRef.current?.summary.warnings ?? 0,
    });
  };

  const openIssue = (issue: ReviewIssue) => {
    onOpenFile(issue.path);
    if (issue.line == null) return;

    // The editor mounts lazily after the tab opens, so retry briefly. Each
    // listener marks `handled` once it has located the line.
    const detail = {
      path: issue.path,
      line: issue.line,
      kind: issue.kind,
      message: issue.message,
      detail: issue.detail,
      handled: false,
    };
    const dispatch = () => {
      if (detail.handled) return;
      window.dispatchEvent(new CustomEvent('gp-jump-source-line', { detail }));
    };
    window.setTimeout(dispatch, 80);
    window.setTimeout(dispatch, 350);
    window.setTimeout(dispatch, 900);
  };

  const generateSummary = async () => {
    if (!review || review.files.length === 0) return;
    setSummarizing(true);
    try {
      // Reuse the commit-message pipeline: it already reads the diff on the
      // backend and enforces Chinese output.
      const text = await api.aiCommitMessage({ paths: review.files.map((f) => f.path) });
      setSummary(text.trim());
    } catch (err) {
      pushToast({ kind: 'error', message: `生成变更摘要失败：${(err as Error).message}` });
    } finally {
      setSummarizing(false);
    }
  };

  const blocking = (visibleReview?.summary.errors ?? 0) > 0;

  return (
    <div className="flex h-full flex-col" style={{ background: 'var(--gp-bg-muted)' }}>
      <div
        className="flex shrink-0 items-center gap-2 border-b px-3 py-2"
        style={{ borderColor: 'var(--gp-border)' }}
      >
        <ShieldAlert size={14} style={{ color: 'var(--gp-accent)' }} />
        <div className="min-w-0 flex-1">
          <div className="text-[12px] font-semibold" style={{ color: 'var(--gp-text)' }}>
            发布审阅
          </div>
          <div className="text-[10px]" style={{ color: 'var(--gp-text-muted)' }}>
            按章节查看改动，发布前检查链接与敏感信息
          </div>
        </div>
        <button
          type="button"
          className="rounded p-1"
          style={{ color: 'var(--gp-text-muted)' }}
          title="重新检查"
          disabled={loading}
          onClick={() => void load()}
        >
          <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
        </button>
      </div>

      {loading && !review && (
        <div
          className="flex items-center gap-2 px-3 py-4 text-[11px]"
          style={{ color: 'var(--gp-text-muted)' }}
        >
          <Loader2 size={12} className="animate-spin" />
          正在分析改动…
        </div>
      )}

      {error && (
        <div className="px-3 py-3 text-[11px]" style={{ color: 'var(--gp-danger)' }}>
          {error}
        </div>
      )}

      {visibleReview && (
        <div className="min-h-0 flex-1 overflow-auto">
          <SummaryBar review={visibleReview} />

          {/* Issues */}
          <div className="border-b" style={{ borderColor: 'var(--gp-border)' }}>
            <button
              type="button"
              className="flex w-full items-center gap-1 px-3 py-1.5 text-[11px] font-semibold uppercase tracking-wide"
              style={{ color: 'var(--gp-text-muted)' }}
              onClick={() => setIssuesOpen(!issuesOpen)}
            >
              {issuesOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
              发布检查
              {visibleReview.issues.length > 0 && (
                <span
                  className="ml-1 rounded px-1 text-[10px]"
                  style={{
                    background: blocking
                      ? 'color-mix(in srgb, var(--gp-danger) 16%, transparent)'
                      : 'color-mix(in srgb, var(--gp-warning) 16%, transparent)',
                    color: blocking ? 'var(--gp-danger)' : 'var(--gp-warning)',
                  }}
                >
                  {visibleReview.issues.length}
                </span>
              )}
            </button>

            {issuesOpen && (
              <div className="pb-1">
                {ignoredCount > 0 && (
                  <div
                    className="flex items-center gap-1 px-3 pb-1 text-[10px]"
                    style={{ color: 'var(--gp-text-muted)' }}
                  >
                    <EyeOff size={10} />
                    已忽略 {ignoredCount} 项
                    <button
                      type="button"
                      className="ml-1 flex items-center gap-0.5 underline"
                      style={{ color: 'var(--gp-accent)' }}
                      onClick={restoreIgnored}
                    >
                      <Undo2 size={10} />
                      恢复
                    </button>
                  </div>
                )}
                {visibleReview.issues.length === 0 ? (
                  <div
                    className="flex items-center gap-1.5 px-3 py-2 text-[11px]"
                    style={{ color: 'var(--gp-success)' }}
                  >
                    <CheckCircle2 size={12} />
                    没有发现问题
                  </div>
                ) : (
                  visibleReview.issues.map((issue) => (
                    <IssueRow
                      key={issue.id}
                      issue={issue}
                      onOpen={() => openIssue(issue)}
                      onIgnore={() => ignoreIssue(issue)}
                    />
                  ))
                )}
              </div>
            )}
          </div>

          {/* Files */}
          <div className="px-3 py-1.5 text-[11px] font-semibold uppercase tracking-wide"
            style={{ color: 'var(--gp-text-muted)' }}
          >
            改动文件 · {visibleReview.files.length}
          </div>

          {visibleReview.files.length === 0 ? (
            <div className="px-3 py-2 text-[11px]" style={{ color: 'var(--gp-text-muted)' }}>
              没有未提交的修改
            </div>
          ) : (
            visibleReview.files.map((file) => (
              <FileRow
                key={file.path}
                file={file}
                issues={issuesByPath.get(file.path) ?? []}
                expanded={expanded.has(file.path)}
                onToggle={() => toggleFile(file.path)}
                onOpen={() => onOpenFile(file.path)}
              />
            ))
          )}

          {/* AI summary */}
          {aiConfig?.enabled && visibleReview.files.length > 0 && (
            <div className="border-t px-3 py-2" style={{ borderColor: 'var(--gp-border)' }}>
              <div className="mb-1 flex items-center justify-between">
                <span className="text-[11px]" style={{ color: 'var(--gp-text-muted)' }}>
                  变更摘要
                </span>
                <button
                  type="button"
                  className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] disabled:opacity-40"
                  style={{ color: 'var(--gp-accent)' }}
                  disabled={summarizing}
                  onClick={() => void generateSummary()}
                >
                  {summarizing ? (
                    <Loader2 size={11} className="animate-spin" />
                  ) : (
                    <Sparkles size={11} />
                  )}
                  {summarizing ? '生成中' : summary ? '重新生成' : 'AI 生成'}
                </button>
              </div>
              {summary ? (
                <div className="space-y-1.5">
                  <pre
                    className="whitespace-pre-wrap rounded border px-2 py-1.5 text-[11px] leading-relaxed"
                    style={{
                      background: 'var(--gp-bg)',
                      borderColor: 'var(--gp-border)',
                      color: 'var(--gp-text)',
                      fontFamily: 'inherit',
                    }}
                  >
                    {summary}
                  </pre>
                  <button
                    type="button"
                    className="text-[11px] font-medium underline"
                    style={{ color: 'var(--gp-accent)' }}
                    onClick={() =>
                      onPublish({
                        message: summary,
                        summary: visibleReview
                          ? {
                              errors: visibleReview.summary.errors,
                              warnings: visibleReview.summary.warnings,
                            }
                          : undefined,
                      })
                    }
                  >
                    写入提交说明并继续
                  </button>
                </div>
              ) : (
                <div className="text-[10px]" style={{ color: 'var(--gp-text-muted)' }}>
                  用几句话说明这次发布改了什么，可直接作为提交说明。
                </div>
              )}
            </div>
          )}
        </div>
      )}

      <div className="shrink-0 border-t px-3 py-2" style={{ borderColor: 'var(--gp-border)' }}>
        <button
          type="button"
          className="w-full rounded-md px-2 py-2 text-xs font-medium text-white disabled:opacity-50"
          style={{ background: blocking ? 'var(--gp-text-muted)' : 'var(--gp-accent)' }}
          disabled={blocking || (visibleReview?.files.length ?? 0) === 0}
          title={blocking ? '请先处理发布检查中的错误（误报可忽略）' : '进入同步说明'}
          onClick={() =>
            onPublish({
              message: summary ?? undefined,
              summary: visibleReview
                ? {
                    errors: visibleReview.summary.errors,
                    warnings: visibleReview.summary.warnings,
                  }
                : undefined,
            })
          }
        >
          {blocking ? '先处理检查错误' : '继续同步'}
        </button>
      </div>
    </div>
  );
}

function SummaryBar({ review }: { review: PublishReview }) {
  const { summary } = review;
  return (
    <div
      className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b px-3 py-2 text-[11px]"
      style={{ borderColor: 'var(--gp-border)', color: 'var(--gp-text-muted)' }}
    >
      <span>
        <span style={{ color: 'var(--gp-success)' }}>+{summary.additions}</span>{' '}
        <span style={{ color: 'var(--gp-danger)' }}>-{summary.deletions}</span>
      </span>
      {summary.sectionsModified > 0 && <span>{summary.sectionsModified} 节修改</span>}
      {summary.sectionsAdded > 0 && <span>{summary.sectionsAdded} 节新增</span>}
      {summary.sectionsRemoved > 0 && <span>{summary.sectionsRemoved} 节删除</span>}
      {summary.errors > 0 && (
        <span style={{ color: 'var(--gp-danger)' }}>{summary.errors} 个错误</span>
      )}
      {summary.warnings > 0 && (
        <span style={{ color: 'var(--gp-warning)' }}>{summary.warnings} 个提醒</span>
      )}
    </div>
  );
}

function IssueRow({
  issue,
  onOpen,
  onIgnore,
}: {
  issue: ReviewIssue;
  onOpen: () => void;
  onIgnore: () => void;
}) {
  const meta = SEVERITY_META[issue.severity];
  const Icon = meta.icon;
  return (
    <div className="group flex w-full items-start gap-1.5 px-3 py-1">
      <button
        type="button"
        className="flex min-w-0 flex-1 items-start gap-1.5 text-left"
        onClick={onOpen}
        title={issue.detail ?? issue.message}
      >
        <Icon size={11} style={{ color: meta.color, marginTop: 2, flexShrink: 0 }} />
        <div className="min-w-0 flex-1">
          <div className="text-[11px]" style={{ color: 'var(--gp-text)' }}>
            {issue.message}
          </div>
          <div className="truncate text-[10px]" style={{ color: 'var(--gp-text-muted)' }}>
            {issue.path}
            {issue.line ? `:${issue.line}` : ''}
          </div>
        </div>
      </button>
      <button
        type="button"
        className="shrink-0 rounded p-0.5 opacity-50 transition-opacity group-hover:opacity-100"
        style={{ color: 'var(--gp-text-muted)' }}
        title="忽略此项（仅记在本机，不修改仓库；误报可随时恢复）"
        onClick={onIgnore}
      >
        <EyeOff size={11} />
      </button>
    </div>
  );
}

function FileRow({
  file,
  issues,
  expanded,
  onToggle,
  onOpen,
}: {
  file: FileReview;
  issues: ReviewIssue[];
  expanded: boolean;
  onToggle: () => void;
  onOpen: () => void;
}) {
  const meta = STATUS_META[file.status];
  const Icon = meta.icon;
  const name = file.path.split('/').pop() ?? file.path;
  const dir = file.path.includes('/') ? file.path.slice(0, file.path.lastIndexOf('/')) : '';
  const hasError = issues.some((i) => i.severity === 'error');

  return (
    <div>
      <div className="group flex items-center gap-1.5 px-2 py-[3px] text-[11px]">
        <button
          type="button"
          className="shrink-0 rounded p-0.5"
          style={{ color: 'var(--gp-text-muted)' }}
          onClick={onToggle}
          title={expanded ? '收起章节' : '展开章节'}
        >
          {expanded ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
        </button>
        <Icon size={11} style={{ color: meta.color, flexShrink: 0 }} />
        <button
          type="button"
          className="min-w-0 flex-1 truncate text-left hover:underline"
          style={{ color: 'var(--gp-text)' }}
          onClick={onOpen}
          title={file.path}
        >
          {name}
          {dir && <span style={{ color: 'var(--gp-text-muted)', opacity: 0.7 }}> {dir}</span>}
        </button>
        {hasError && <AlertTriangle size={10} style={{ color: 'var(--gp-danger)' }} />}
        {file.additions > 0 && (
          <span className="shrink-0 text-[10px]" style={{ color: 'var(--gp-success)' }}>
            +{file.additions}
          </span>
        )}
        {file.deletions > 0 && (
          <span className="shrink-0 text-[10px]" style={{ color: 'var(--gp-danger)' }}>
            -{file.deletions}
          </span>
        )}
      </div>

      {expanded && file.sections.length > 0 && (
        <div className="pb-1 pl-8 pr-2">
          {file.sections.map((section) => (
            <SectionRow key={`${section.key}:${section.status}`} section={section} />
          ))}
        </div>
      )}
    </div>
  );
}

function SectionRow({ section }: { section: SectionChange }) {
  const color =
    section.status === 'added'
      ? 'var(--gp-success)'
      : section.status === 'removed'
        ? 'var(--gp-danger)'
        : 'var(--gp-warning)';
  const label =
    section.status === 'added' ? '新增' : section.status === 'removed' ? '删除' : '修改';

  return (
    <div className="flex items-start gap-1.5 py-[2px] text-[10px]">
      <span className="shrink-0 rounded px-1" style={{ color, background: `color-mix(in srgb, ${color} 14%, transparent)` }}>
        {label}
      </span>
      <div className="min-w-0 flex-1">
        <div className="truncate" style={{ color: 'var(--gp-text)' }}>
          {section.label}
        </div>
        {section.preview && (
          <div className="truncate" style={{ color: 'var(--gp-text-muted)' }}>
            {section.preview}
          </div>
        )}
      </div>
      <span className="shrink-0" style={{ color: 'var(--gp-text-muted)' }}>
        {section.additions > 0 && <span style={{ color: 'var(--gp-success)' }}>+{section.additions}</span>}
        {section.additions > 0 && section.deletions > 0 && ' '}
        {section.deletions > 0 && <span style={{ color: 'var(--gp-danger)' }}>-{section.deletions}</span>}
      </span>
    </div>
  );
}
