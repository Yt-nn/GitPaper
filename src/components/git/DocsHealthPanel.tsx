import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FileText,
  Loader2,
  RefreshCw,
  Stethoscope,
  Wrench,
  XCircle,
} from 'lucide-react';
import type { DocHealth, HealthFix, HealthReport, ReviewIssue, ReviewSeverity } from '../../types';
import * as api from '../../services/api';
import { useAppStore } from '../../stores/app-store';
import { useDocumentStore } from '../../stores/document-store';

interface DocsHealthPanelProps {
  onOpenFile: (path: string) => void;
  onClose: () => void;
  /** Render as an inline panel (e.g. inside the publish rail) instead of a modal. */
  embedded?: boolean;
}

const SEVERITY_META: Record<
  ReviewSeverity,
  { label: string; color: string; icon: typeof XCircle }
> = {
  error: { label: '错误', color: 'var(--gp-danger)', icon: XCircle },
  warning: { label: '提醒', color: 'var(--gp-warning)', icon: AlertTriangle },
  info: { label: '建议', color: 'var(--gp-text-muted)', icon: CheckCircle2 },
};

/** Score colour: green above 90, amber above 70, red below. */
function scoreColor(score: number): string {
  if (score >= 90) return 'var(--gp-success)';
  if (score >= 70) return 'var(--gp-warning)';
  return 'var(--gp-danger)';
}

/**
 * Repository-wide documentation health.
 *
 * The report is deterministic and offline, so it can be trusted as a
 * pre-publish gate. Fixes are mechanical only — anything that rewrites prose
 * stays in the AI layer where the user reviews a diff.
 */
export function DocsHealthPanel({
  onOpenFile,
  onClose,
  embedded = false,
}: DocsHealthPanelProps) {
  const pushToast = useAppStore((s) => s.pushToast);

  const [report, setReport] = useState<HealthReport | null>(null);
  const [fixes, setFixes] = useState<HealthFix[]>([]);
  const [loading, setLoading] = useState(false);
  const [fixing, setFixing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<'issues' | 'docs' | 'fixes'>('issues');
  const [expandedDoc, setExpandedDoc] = useState<string | null>(null);
  const [cleaningOrphans, setCleaningOrphans] = useState(false);
  const [rebuilding, setRebuilding] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await api.docsHealth();
      setReport(result);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // The index is built in the background after a workspace opens. Refresh the
  // report when it completes (or when the build fails) so the panel does not
  // keep showing "0 篇文档 / 100 分" forever.
  useEffect(() => {
    const unlistenReady = listen('repo-index-ready', () => void load()).catch(() => null);
    const unlistenFailed = listen<string>('repo-index-failed', (event) => {
      setError(`索引构建失败：${event.payload}`);
      void load();
    }).catch(() => null);
    return () => {
      void unlistenReady.then((fn) => fn?.());
      void unlistenFailed.then((fn) => fn?.());
    };
  }, [load]);

  const rebuildIndex = async () => {
    setRebuilding(true);
    setError(null);
    try {
      await api.repoIndexBuild();
      setFixes([]);
      await load();
      if (tab === 'fixes') await loadFixes();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setRebuilding(false);
    }
  };

  // Re-scan when files change on disk. The panel stays open while the user
  // fixes issues, so a one-shot report would keep showing problems that are
  // already gone — and hide new ones introduced by the fix.
  const reloadTimer = useRef<number | null>(null);
  useEffect(() => {
    const schedule = () => {
      if (reloadTimer.current) window.clearTimeout(reloadTimer.current);
      reloadTimer.current = window.setTimeout(() => void load(), 800);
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

  const loadFixes = useCallback(async () => {
    setFixing(true);
    try {
      setFixes(await api.docsHealthFixes());
    } catch (err) {
      pushToast({ kind: 'error', message: `生成修复建议失败：${(err as Error).message}` });
    } finally {
      setFixing(false);
    }
  }, [pushToast]);

  const issuesByPath = useMemo(() => {
    const map = new Map<string, ReviewIssue[]>();
    for (const issue of report?.issues ?? []) {
      const list = map.get(issue.path) ?? [];
      list.push(issue);
      map.set(issue.path, list);
    }
    return map;
  }, [report]);

  // Orphan-asset results are meaningless until every document is indexed.
  const issuesForDisplay = useMemo(() => {
    if (!report) return [];
    return report.indexReady
      ? report.issues
      : report.issues.filter((issue) => issue.kind !== 'orphan_asset');
  }, [report]);

  const orphanPaths = useMemo(
    () =>
      (report?.issues ?? [])
        .filter((issue) => issue.kind === 'orphan_asset')
        .map((issue) => issue.path),
    [report],
  );

  const cleanOrphans = async () => {
    if (!report?.indexReady) {
      pushToast({
        kind: 'error',
        message: '文档索引尚未就绪，为避免误删仍被引用的图片，清理已暂缓',
      });
      return;
    }
    if (orphanPaths.length === 0) return;
    setCleaningOrphans(true);
    try {
      // Index is disk-only: open (possibly unsaved) tabs may still reference
      // assets that look orphaned. Never delete those.
      const liveRefs = new Set(useDocumentStore.getState().openTabImageRefs());
      const safe = orphanPaths.filter((path) => !liveRefs.has(path));
      if (safe.length === 0) {
        pushToast({
          kind: 'info',
          message: '这些图片仍被未保存的文档引用，请先保存或删除引用后再清理',
        });
        return;
      }
      const confirmed = await api.dialogConfirm(
        '清理未引用图片',
        `将删除 ${safe.length} 个没有在 Markdown 文档中找到引用的图片文件。\n\n` +
          '注意：静态站点 HTML、脚本或其他工具中的引用不会被识别。删除会直接作用于磁盘，未提交时可通过 Git 恢复。确定继续吗？',
      );
      if (!confirmed) return;
      const deleted = await api.workspaceDeleteOrphanAssets(safe, [...liveRefs]);
      const skipped = orphanPaths.length - safe.length;
      pushToast({
        kind: 'success',
        message:
          deleted > 0
            ? `已清理 ${deleted} 个未引用图片${skipped > 0 ? `（跳过 ${skipped} 个仍被打开文档引用）` : ''}`
            : '没有可清理的图片',
      });
      window.dispatchEvent(new CustomEvent('gp-refresh-tree'));
      await load();
    } catch (err) {
      pushToast({ kind: 'error', message: `清理失败：${(err as Error).message}` });
    } finally {
      setCleaningOrphans(false);
    }
  };

  const applyFix = async (fix: HealthFix) => {
    try {
      let target = fix;
      // An open tab with unsaved edits would be silently overwritten: the fix
      // is a whole-file snapshot, so save first and regenerate it from the new
      // disk state before writing.
      const tab = useDocumentStore.getState().tabs.find((t) => t.path === fix.path);
      if (tab?.dirty) {
        await useDocumentStore.getState().saveDocument(fix.path);
        const refreshed = await api.docsHealthFixes();
        setFixes(refreshed);
        const match = refreshed.find((item) => item.id === fix.id);
        if (!match) {
          pushToast({
            kind: 'info',
            message: '文档已更新，这项修复不再需要',
          });
          await load();
          return;
        }
        target = match;
      }

      // The mtime acts as an optimistic lock: if the file changed after this
      // fix snapshot was generated, the backend refuses instead of clobbering
      // the newer content.
      await api.markdownWrite(target.path, target.content, target.modifiedAt);
      // Reload rather than open: `openDocument` returns early for an existing
      // tab, so the editor would keep showing the pre-fix content.
      await useDocumentStore.getState().reloadDocument(target.path);
      pushToast({ kind: 'success', message: `已应用：${target.label}` });
      // Fixes are whole-file snapshots. Regenerate them after every apply so a
      // second fix for the same file cannot roll the first one back.
      setFixes([]);
      await load();
      await loadFixes();
    } catch (err) {
      pushToast({ kind: 'error', message: `应用修复失败：${(err as Error).message}` });
    }
  };

  const panel = (
      <div
        className={
          embedded
            ? 'flex h-full w-full flex-col'
            : 'gp-dialog flex h-[600px] w-[760px] max-w-[94vw] flex-col rounded-lg border shadow-2xl'
        }
        style={{ background: 'var(--gp-bg)', borderColor: 'var(--gp-border)' }}
        onClick={(event) => event.stopPropagation()}
      >
        <header
          className="flex shrink-0 items-center gap-2 border-b px-3 py-2"
          style={{ borderColor: 'var(--gp-border)' }}
        >
          {!embedded && <Stethoscope size={16} style={{ color: 'var(--gp-accent)' }} />}
          <div className="min-w-0 flex-1">
            <div className="text-[12px] font-semibold" style={{ color: 'var(--gp-text)' }}>
              {embedded ? '全库健康评分' : '文档体检'}
            </div>
            {!embedded && (
              <div className="text-[11px]" style={{ color: 'var(--gp-text-muted)' }}>
                链接、结构、Front Matter 与可读性检查，全部在本地完成
              </div>
            )}
          </div>
          <button
            type="button"
            className="rounded px-2 py-1 text-[10px]"
            style={{ color: 'var(--gp-text-muted)', border: '1px solid var(--gp-border)' }}
            title="重新扫描整个仓库并建立文档索引"
            disabled={loading || rebuilding}
            onClick={() => void rebuildIndex()}
          >
            {rebuilding ? '索引中…' : '重建索引'}
          </button>
          <button
            type="button"
            className="rounded p-1.5"
            style={{ color: 'var(--gp-text-muted)' }}
            title="重新检查"
            disabled={loading}
            onClick={() => void load()}
          >
            <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
          </button>
          {!embedded && (
            <button
              type="button"
              className="rounded p-1.5"
              style={{ color: 'var(--gp-text-muted)' }}
              title="关闭"
              onClick={onClose}
            >
              <XCircle size={14} />
            </button>
          )}
        </header>

        {loading && !report && (
          <div
            className="flex flex-1 items-center justify-center gap-2 text-[12px]"
            style={{ color: 'var(--gp-text-muted)' }}
          >
            <Loader2 size={14} className="animate-spin" />
            正在检查整个仓库…
          </div>
        )}

        {error && (
          <div className="px-4 py-4 text-[12px]" style={{ color: 'var(--gp-danger)' }}>
            {error}
          </div>
        )}

        {report && (
          <>
            <div
              className="flex shrink-0 items-center gap-4 border-b px-4 py-3"
              style={{ borderColor: 'var(--gp-border)' }}
            >
              <div className="flex items-baseline gap-1">
                <span
                  className="text-2xl font-semibold"
                  style={{ color: scoreColor(report.score) }}
                >
                  {report.indexReady ? report.score : '—'}
                </span>
                <span className="text-[11px]" style={{ color: 'var(--gp-text-muted)' }}>
                  / 100
                </span>
              </div>
              <div className="min-w-0 flex-1 text-[11px]" style={{ color: 'var(--gp-text-muted)' }}>
                {!report.indexReady ? (
                  <span style={{ color: 'var(--gp-warning)' }}>
                    正在建立文档索引，统计与清理暂不可用…
                  </span>
                ) : (
                  <>
                    {report.docsCount} 篇文档
                    {report.errors > 0 && (
                      <span style={{ color: 'var(--gp-danger)' }}> · {report.errors} 个错误</span>
                    )}
                    {report.warnings > 0 && (
                      <span style={{ color: 'var(--gp-warning)' }}> · {report.warnings} 个提醒</span>
                    )}
                    {orphanPaths.length > 0 && (
                      <span> · {orphanPaths.length} 个未引用图片</span>
                    )}
                    {report.errors === 0 && report.warnings === 0 && orphanPaths.length === 0 && (
                      <span style={{ color: 'var(--gp-success)' }}> · 没有发现问题</span>
                    )}
                  </>
                )}
              </div>
              {report.indexReady && orphanPaths.length > 0 && (
                <button
                  type="button"
                  className="shrink-0 rounded px-2 py-1 text-[11px]"
                  style={{
                    background: 'var(--gp-accent-soft)',
                    color: 'var(--gp-accent)',
                  }}
                  disabled={cleaningOrphans}
                  onClick={() => void cleanOrphans()}
                >
                  {cleaningOrphans ? '清理中…' : `清理 ${orphanPaths.length} 个孤儿图`}
                </button>
              )}
            </div>

            <div
              className="flex shrink-0 items-center gap-1 border-b px-3 py-1.5"
              style={{ borderColor: 'var(--gp-border)' }}
            >
              <TabButton
                active={tab === 'issues'}
                label={`问题 ${issuesForDisplay.length}`}
                onClick={() => setTab('issues')}
              />
              <TabButton
                active={tab === 'docs'}
                label={`文档 ${report.docs.length}`}
                onClick={() => setTab('docs')}
              />
              <TabButton
                active={tab === 'fixes'}
                label={fixes.length > 0 ? `可修复 ${fixes.length}` : '可修复'}
                onClick={() => {
                  setTab('fixes');
                  if (fixes.length === 0) void loadFixes();
                }}
              />
            </div>

            <div className="min-h-0 flex-1 overflow-auto">
              {tab === 'issues' && (
                <IssueList
                  issues={issuesForDisplay}
                  onOpenFile={onOpenFile}
                />
              )}

              {tab === 'docs' && (
                <DocList
                  docs={report.docs}
                  issuesByPath={issuesByPath}
                  expandedDoc={expandedDoc}
                  onToggle={(path) => setExpandedDoc(expandedDoc === path ? null : path)}
                  onOpenFile={onOpenFile}
                />
              )}

              {tab === 'fixes' && (
                <FixList
                  fixes={fixes}
                  loading={fixing}
                  onApply={(fix) => void applyFix(fix)}
                  onOpenFile={onOpenFile}
                />
              )}
            </div>
          </>
        )}
      </div>
  );

  if (embedded) return panel;

  return (
    <div
      className="fixed inset-x-0 bottom-0 top-12 z-[70] flex items-center justify-center bg-black/35"
      onClick={onClose}
    >
      {panel}
    </div>
  );
}

function TabButton({
  active,
  label,
  onClick,
}: {
  active: boolean;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className="rounded px-2 py-1 text-[11px] font-medium"
      style={{
        background: active ? 'var(--gp-accent-soft)' : 'transparent',
        color: active ? 'var(--gp-accent)' : 'var(--gp-text-muted)',
      }}
      onClick={onClick}
    >
      {label}
    </button>
  );
}

function IssueList({
  issues,
  onOpenFile,
}: {
  issues: ReviewIssue[];
  onOpenFile: (path: string) => void;
}) {
  if (issues.length === 0) {
    return (
      <div
        className="flex items-center gap-2 px-4 py-6 text-[12px]"
        style={{ color: 'var(--gp-success)' }}
      >
        <CheckCircle2 size={14} />
        没有发现问题
      </div>
    );
  }

  // Errors first: a broken link matters more than a long paragraph.
  const order: Record<ReviewSeverity, number> = { error: 0, warning: 1, info: 2 };
  const sorted = [...issues].sort((a, b) => order[a.severity] - order[b.severity]);

  return (
    <div className="py-1">
      {sorted.map((issue) => {
        const meta = SEVERITY_META[issue.severity];
        const Icon = meta.icon;
        return (
          <button
            key={issue.id}
            type="button"
            className="flex w-full items-start gap-2 px-4 py-1.5 text-left hover:bg-black/5"
            onClick={() => {
              // Orphan assets are binary files — reveal in explorer instead of
              // opening them as Markdown tabs.
              if (issue.kind === 'orphan_asset') {
                void api.revealInExplorer(issue.path).catch(() => onOpenFile(issue.path));
                return;
              }
              onOpenFile(issue.path);
            }}
            title={issue.detail ?? issue.message}
          >
            <Icon size={12} style={{ color: meta.color, marginTop: 2, flexShrink: 0 }} />
            <div className="min-w-0 flex-1">
              <div className="text-[12px]" style={{ color: 'var(--gp-text)' }}>
                {issue.message}
              </div>
              <div className="truncate text-[10px]" style={{ color: 'var(--gp-text-muted)' }}>
                {issue.path}
                {issue.line ? `:${issue.line}` : ''}
                {issue.detail ? ` · ${issue.detail}` : ''}
              </div>
            </div>
          </button>
        );
      })}
    </div>
  );
}

function DocList({
  docs,
  issuesByPath,
  expandedDoc,
  onToggle,
  onOpenFile,
}: {
  docs: DocHealth[];
  issuesByPath: Map<string, ReviewIssue[]>;
  expandedDoc: string | null;
  onToggle: (path: string) => void;
  onOpenFile: (path: string) => void;
}) {
  if (docs.length === 0) {
    return (
      <div className="px-4 py-6 text-[12px]" style={{ color: 'var(--gp-text-muted)' }}>
        仓库里还没有 Markdown 文档
      </div>
    );
  }

  return (
    <div className="py-1">
      {docs.map((doc) => {
        const issues = issuesByPath.get(doc.path) ?? [];
        const expanded = expandedDoc === doc.path;
        return (
          <div key={doc.path}>
            <div className="flex items-center gap-2 px-4 py-1.5">
              <button
                type="button"
                className="shrink-0 rounded p-0.5"
                style={{ color: 'var(--gp-text-muted)' }}
                onClick={() => onToggle(doc.path)}
                disabled={issues.length === 0}
                title={issues.length === 0 ? '没有发现问题' : '展开问题'}
              >
                {issues.length === 0 ? (
                  <span style={{ display: 'inline-block', width: 11 }} />
                ) : expanded ? (
                  <ChevronDown size={11} />
                ) : (
                  <ChevronRight size={11} />
                )}
              </button>
              <FileText size={12} style={{ color: 'var(--gp-text-muted)', flexShrink: 0 }} />
              <button
                type="button"
                className="min-w-0 flex-1 truncate text-left text-[12px] hover:underline"
                style={{ color: 'var(--gp-text)' }}
                onClick={() => onOpenFile(doc.path)}
                title={doc.path}
              >
                {doc.title ?? doc.path.split('/').pop()}
                <span className="ml-1.5 text-[10px]" style={{ color: 'var(--gp-text-muted)' }}>
                  {doc.path}
                </span>
              </button>
              <span className="shrink-0 text-[10px]" style={{ color: 'var(--gp-text-muted)' }}>
                {doc.readingMinutes} 分钟
              </span>
              <span
                className="w-8 shrink-0 text-right text-[11px] font-semibold"
                style={{ color: scoreColor(doc.score) }}
              >
                {doc.score}
              </span>
            </div>

            {expanded && (
              <div className="pb-1 pl-12 pr-4">
                {issues.map((issue) => {
                  const meta = SEVERITY_META[issue.severity];
                  return (
                    <div
                      key={issue.id}
                      className="flex items-start gap-1.5 py-[2px] text-[10px]"
                    >
                      <span style={{ color: meta.color, flexShrink: 0 }}>{meta.label}</span>
                      <span className="min-w-0 flex-1" style={{ color: 'var(--gp-text)' }}>
                        {issue.message}
                        {issue.line ? (
                          <span style={{ color: 'var(--gp-text-muted)' }}> · 第 {issue.line} 行</span>
                        ) : null}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

function FixList({
  fixes,
  loading,
  onApply,
  onOpenFile,
}: {
  fixes: HealthFix[];
  loading: boolean;
  onApply: (fix: HealthFix) => void;
  onOpenFile: (path: string) => void;
}) {
  if (loading) {
    return (
      <div
        className="flex items-center gap-2 px-4 py-6 text-[12px]"
        style={{ color: 'var(--gp-text-muted)' }}
      >
        <Loader2 size={13} className="animate-spin" />
        正在生成修复建议…
      </div>
    );
  }

  if (fixes.length === 0) {
    return (
      <div
        className="flex items-center gap-2 px-4 py-6 text-[12px]"
        style={{ color: 'var(--gp-success)' }}
      >
        <CheckCircle2 size={14} />
        没有可以自动修复的问题
      </div>
    );
  }

  return (
    <div className="py-1">
      <div className="px-4 py-1 text-[10px]" style={{ color: 'var(--gp-text-muted)' }}>
        只包含不会改变语义的机械修复。应用前可先打开文件确认。
      </div>
      {fixes.map((fix) => (
        <div key={fix.id} className="flex items-center gap-2 px-4 py-1.5">
          <Wrench size={12} style={{ color: 'var(--gp-accent)', flexShrink: 0 }} />
          <button
            type="button"
            className="min-w-0 flex-1 truncate text-left text-[12px] hover:underline"
            style={{ color: 'var(--gp-text)' }}
            onClick={() => onOpenFile(fix.path)}
            title={fix.path}
          >
            {fix.label}
            <span className="ml-1.5 text-[10px]" style={{ color: 'var(--gp-text-muted)' }}>
              {fix.path} · {fix.changedLines} 行
            </span>
          </button>
          <button
            type="button"
            className="shrink-0 rounded px-2 py-0.5 text-[11px] text-white"
            style={{ background: 'var(--gp-accent)' }}
            onClick={() => onApply(fix)}
          >
            应用
          </button>
        </div>
      ))}
    </div>
  );
}
