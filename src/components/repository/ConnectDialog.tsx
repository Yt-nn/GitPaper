import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  KeyRound,
  Loader2,
  ShieldCheck,
  X,
} from 'lucide-react';
import * as api from '../../services/api';
import { useAppStore } from '../../stores/app-store';

interface ConnectDialogProps {
  open: boolean;
  /** Why the dialog was opened, e.g. a push that needs credentials. */
  reason?: string | null;
  onClose: () => void;
  onConnected: () => void;
}

type Status = 'idle' | 'github' | 'gitee' | 'error';

const GITEE_TOKEN_URL = 'https://gitee.com/profile/personal_access_tokens';
const GIT_FOR_WINDOWS_URL = 'https://git-scm.com/download/win';

/**
 * On-demand account connection. There is no login gate any more: the app is
 * fully usable locally, and credentials are only requested when a remote
 * operation (browsing repos, private clone, push) actually needs them.
 */
export function ConnectDialog({
  open,
  reason = null,
  onClose,
  onConnected,
}: ConnectDialogProps) {
  const auth = useAppStore((s) => s.auth);
  const pushToast = useAppStore((s) => s.pushToast);
  const refreshAuth = useAppStore((s) => s.refreshAuth);

  const [status, setStatus] = useState<Status>('idle');
  const [error, setError] = useState<string | null>(null);
  /** Null while the backend checks whether GCM is installed. */
  const [gcmAvailable, setGcmAvailable] = useState<boolean | null>(null);
  const [giteeFormOpen, setGiteeFormOpen] = useState(false);
  const [giteeToken, setGiteeToken] = useState('');
  // Invalidates in-flight authorization when the user cancels or reconnects.
  const attemptRef = useRef(0);

  const busy = status === 'github' || status === 'gitee';
  const githubAccount = auth.accounts.find((item) => item.provider === 'github') ?? null;
  const giteeAccount = auth.accounts.find((item) => item.provider === 'gitee') ?? null;

  useEffect(() => {
    if (!open) return;
    setStatus('idle');
    setError(null);
    setGiteeToken('');
    // A push failure for Gitee should land on the token form directly.
    setGiteeFormOpen(reason?.includes('Gitee') ?? false);
    void api
      .gcmStatus()
      .then(setGcmAvailable)
      .catch(() => setGcmAvailable(false));
  }, [open, reason]);

  const finishConnect = useCallback(async (attempt: number) => {
    const next = await refreshAuth();
    if (attempt !== attemptRef.current) return;
    if (!next.authenticated) {
      throw new Error('连接未完成，请重试');
    }
    pushToast({
      kind: 'success',
      message: `已连接 ${next.account?.login ?? ''}`,
    });
    onConnected();
  }, [refreshAuth, pushToast, onConnected]);

  const connectGithub = useCallback(async () => {
    if (busy) return;
    const attempt = attemptRef.current + 1;
    attemptRef.current = attempt;
    setStatus('github');
    setError(null);
    try {
      await api.githubLoginGcm();
      if (attempt !== attemptRef.current) return;
      await finishConnect(attempt);
    } catch (connectError) {
      if (attempt !== attemptRef.current) return;
      setStatus('error');
      setError((connectError as Error).message);
    }
  }, [busy, finishConnect]);

  const connectGitee = useCallback(async () => {
    if (busy) return;
    if (!giteeToken.trim()) {
      setStatus('error');
      setError('请粘贴 Gitee 私人令牌');
      return;
    }
    const attempt = attemptRef.current + 1;
    attemptRef.current = attempt;
    setStatus('gitee');
    setError(null);
    try {
      await api.giteeLoginToken(giteeToken.trim());
      if (attempt !== attemptRef.current) return;
      setGiteeToken('');
      setGiteeFormOpen(false);
      await finishConnect(attempt);
    } catch (connectError) {
      if (attempt !== attemptRef.current) return;
      setStatus('error');
      setError((connectError as Error).message);
    }
  }, [busy, finishConnect, giteeToken]);

  const cancelConnect = useCallback(() => {
    // The external authorization may still finish, but its result is ignored.
    attemptRef.current += 1;
    setStatus('idle');
    onClose();
  }, [onClose]);

  const requestClose = useCallback(() => {
    if (status === 'github' || status === 'gitee') return;
    onClose();
  }, [status, onClose]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') requestClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, requestClose]);

  if (!open) return null;

  const gcmHint =
    gcmAvailable === null
      ? '正在检查 Git Credential Manager…'
      : gcmAvailable
        ? '使用系统 Git 凭据，无需填写 OAuth'
        : '未检测到 Git Credential Manager';

  return (
    <div
      className="fixed inset-x-0 bottom-0 top-12 z-[70] flex items-center justify-center bg-black/35 px-6"
      onClick={requestClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="连接账号"
        className="gp-dialog max-h-[92vh] w-full max-w-md overflow-y-auto rounded-xl border shadow-2xl"
        style={{ background: 'var(--gp-bg)', borderColor: 'var(--gp-border)' }}
        data-no-drag
        onClick={(event) => event.stopPropagation()}
      >
        <div
          className="flex items-start justify-between gap-3 border-b px-5 py-4"
          style={{ borderColor: 'var(--gp-border)' }}
        >
          <div className="min-w-0">
            <div className="text-base font-semibold" style={{ color: 'var(--gp-text)' }}>
              连接账号
            </div>
            <p
              className="mt-1 text-[11px] leading-relaxed"
              style={{ color: 'var(--gp-text-muted)' }}
            >
              连接后可浏览远端文稿集、推送私有仓库。不连接也可以继续在本地编辑。
            </p>
          </div>
          <button
            className="shrink-0 rounded-md p-1"
            style={{ color: 'var(--gp-text-muted)' }}
            onClick={requestClose}
            disabled={busy}
            title="关闭"
          >
            <X size={15} />
          </button>
        </div>

        <div className="space-y-3 px-5 py-4">
          {reason && (
            <div
              className="flex items-start gap-2 rounded-lg border px-3 py-2 text-[11px] leading-relaxed"
              style={{
                borderColor: 'color-mix(in srgb, var(--gp-warning) 40%, transparent)',
                background: 'color-mix(in srgb, var(--gp-warning) 8%, transparent)',
                color: 'var(--gp-text)',
              }}
            >
              <AlertCircle size={13} className="mt-0.5 shrink-0" />
              <span>{reason}</span>
            </div>
          )}

          {/* GitHub — credentials are owned by Git Credential Manager. */}
          <div
            className="flex items-center gap-3 rounded-lg border px-3 py-3"
            style={{ borderColor: 'var(--gp-border)', background: 'var(--gp-paper)' }}
          >
            <span
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-white"
              style={{ background: '#181717' }}
            >
              <svg viewBox="0 0 16 16" width="15" height="15" fill="currentColor" aria-hidden>
                <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8z" />
              </svg>
            </span>
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium" style={{ color: 'var(--gp-text)' }}>
                GitHub
              </div>
              <div className="text-[11px]" style={{ color: 'var(--gp-text-muted)' }}>
                {githubAccount ? `已连接 ${githubAccount.login}` : gcmHint}
              </div>
            </div>
            {githubAccount ? (
              <div className="flex shrink-0 items-center gap-1.5">
                <CheckCircle2 size={16} style={{ color: 'var(--gp-success)' }} />
                <button
                  className="text-[11px] underline"
                  style={{ color: 'var(--gp-text-muted)' }}
                  disabled={busy || gcmAvailable !== true}
                  onClick={() => void connectGithub()}
                >
                  重新授权
                </button>
              </div>
            ) : (
              <button
                className="shrink-0 rounded-md px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
                style={{ background: 'var(--gp-accent)' }}
                disabled={busy || gcmAvailable !== true}
                onClick={() => void connectGithub()}
              >
                {status === 'github' ? <Loader2 size={13} className="animate-spin" /> : '连接'}
              </button>
            )}
          </div>

          {gcmAvailable === false && (
            <div
              className="flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-[11px]"
              style={{ borderColor: 'var(--gp-border)', color: 'var(--gp-text-muted)' }}
            >
              <span>需安装 Git for Windows（含 GCM）后才能连接 GitHub。</span>
              <button
                className="shrink-0 rounded border px-2 py-1"
                style={{ borderColor: 'var(--gp-border)', color: 'var(--gp-text)' }}
                onClick={() => void api.openInBrowser(GIT_FOR_WINDOWS_URL)}
              >
                下载
              </button>
            </div>
          )}

          {status === 'github' && (
            <p className="text-[11px] leading-relaxed" style={{ color: 'var(--gp-text-muted)' }}>
              若弹出独立窗口，请在其中完成授权。
            </p>
          )}

          {/* Gitee — personal access token, stored in Windows Credential Manager. */}
          <div
            className="rounded-lg border px-3 py-3"
            style={{ borderColor: 'var(--gp-border)', background: 'var(--gp-paper)' }}
          >
            <div className="flex items-center gap-3">
              <span
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-bold text-white"
                style={{ background: '#c71d23' }}
              >
                G
              </span>
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium" style={{ color: 'var(--gp-text)' }}>
                  Gitee
                </div>
                <div className="text-[11px]" style={{ color: 'var(--gp-text-muted)' }}>
                  {giteeAccount ? `已连接 ${giteeAccount.login}` : '粘贴一次私人令牌，存入系统凭据管理器'}
                </div>
              </div>
              {giteeAccount ? (
                <div className="flex shrink-0 items-center gap-1.5">
                  <CheckCircle2 size={16} style={{ color: 'var(--gp-success)' }} />
                  <button
                    className="text-[11px] underline"
                    style={{ color: 'var(--gp-text-muted)' }}
                    disabled={busy}
                    onClick={() => setGiteeFormOpen(true)}
                  >
                    更换令牌
                  </button>
                </div>
              ) : (
                !giteeFormOpen && (
                  <button
                    className="flex shrink-0 items-center gap-1 rounded-md border px-3 py-1.5 text-xs"
                    style={{ borderColor: 'var(--gp-border)', color: 'var(--gp-text)' }}
                    disabled={busy}
                    onClick={() => setGiteeFormOpen(true)}
                  >
                    <KeyRound size={12} />
                    连接
                  </button>
                )
              )}
            </div>

            {giteeFormOpen && (
              <div className="mt-3">
                <div className="flex gap-2">
                  <input
                    type="password"
                    className="min-w-0 flex-1 rounded border px-2.5 py-1.5 text-xs outline-none"
                    style={{
                      background: 'var(--gp-bg)',
                      borderColor: 'var(--gp-border)',
                      color: 'var(--gp-text)',
                    }}
                    placeholder="粘贴私人令牌"
                    value={giteeToken}
                    onChange={(event) => setGiteeToken(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' && status !== 'gitee') void connectGitee();
                    }}
                  />
                  <button
                    className="shrink-0 rounded px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
                    style={{ background: 'var(--gp-accent)' }}
                    disabled={busy}
                    onClick={() => void connectGitee()}
                  >
                    {status === 'gitee' ? <Loader2 size={13} className="animate-spin" /> : '连接'}
                  </button>
                </div>
                <div className="mt-1.5 flex items-center justify-between gap-2">
                  <span className="text-[10px]" style={{ color: 'var(--gp-text-muted)' }}>
                    需 projects、user_info
                  </span>
                  <button
                    className="flex items-center gap-0.5 text-[10px] underline"
                    style={{ color: 'var(--gp-accent)' }}
                    onClick={() => void api.openInBrowser(GITEE_TOKEN_URL)}
                  >
                    生成令牌
                    <ExternalLink size={10} />
                  </button>
                </div>
              </div>
            )}
          </div>

          {status === 'error' && error && (
            <div
              aria-live="polite"
              className="rounded-lg border p-3 text-xs"
              style={{
                borderColor: 'color-mix(in srgb, var(--gp-danger) 40%, transparent)',
                background: 'color-mix(in srgb, var(--gp-danger) 8%, transparent)',
                color: 'var(--gp-danger)',
              }}
            >
              <div className="mb-1 flex items-center gap-1.5 font-medium">
                <AlertCircle size={13} />
                连接未完成
              </div>
              <p className="leading-relaxed">{error}</p>
            </div>
          )}

          <p
            className="flex items-start gap-1.5 text-[11px] leading-relaxed"
            style={{ color: 'var(--gp-text-muted)' }}
          >
            <ShieldCheck size={12} className="mt-0.5 shrink-0" />
            凭据只进系统安全存储，不写配置、不打日志、不回传前端。
          </p>
        </div>

        <div
          className="flex items-center justify-between gap-2 border-t px-5 py-3"
          style={{ borderColor: 'var(--gp-border)' }}
        >
          <span className="text-[11px]" style={{ color: 'var(--gp-text-muted)' }}>
            未连接时仍可编辑、提交到本地仓库
          </span>
          <button
            className="rounded border px-3 py-1.5 text-xs"
            style={{ borderColor: 'var(--gp-border)', color: 'var(--gp-text)' }}
            onClick={busy ? cancelConnect : requestClose}
          >
            {busy ? '取消连接' : '稍后'}
          </button>
        </div>
      </div>
    </div>
  );
}
