import { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  ChevronDown,
  ExternalLink,
  FolderOpen,
  KeyRound,
  Loader2,
  ShieldCheck,
} from 'lucide-react';
import type { ProviderId } from '../../types';
import * as api from '../../services/api';
import { useAppStore } from '../../stores/app-store';
import logoUrl from '../../assets/logo.png';

interface LoginScreenProps {
  onLoggedIn: () => void;
  onOpened: () => void;
}

type Status = 'idle' | 'github' | 'gitee' | 'error';

const GITEE_TOKEN_URL = 'https://gitee.com/profile/personal_access_tokens';
const GIT_FOR_WINDOWS_URL = 'https://git-scm.com/download/win';

export function LoginScreen({ onLoggedIn, onOpened }: LoginScreenProps) {
  const pushToast = useAppStore((s) => s.pushToast);
  const refreshAuth = useAppStore((s) => s.refreshAuth);
  const openWorkspace = useAppStore((s) => s.openWorkspace);

  const [status, setStatus] = useState<Status>('idle');
  const [error, setError] = useState<string | null>(null);
  const [activeProvider, setActiveProvider] = useState<ProviderId | null>(null);
  /** Null while the backend checks whether GCM is installed. */
  const [gcmAvailable, setGcmAvailable] = useState<boolean | null>(null);
  const [otherOpen, setOtherOpen] = useState(false);
  const [giteeFormOpen, setGiteeFormOpen] = useState(false);
  const [giteeToken, setGiteeToken] = useState('');

  useEffect(() => {
    void api
      .gcmStatus()
      .then(setGcmAvailable)
      .catch(() => setGcmAvailable(false));
  }, []);

  const finishLogin = useCallback(async () => {
    const auth = await refreshAuth();
    if (!auth.authenticated) {
      throw new Error('登录未完成，请重试');
    }
    pushToast({
      kind: 'success',
      message: `欢迎回来，${auth.account?.login ?? ''}`,
    });
    onLoggedIn();
  }, [refreshAuth, pushToast, onLoggedIn]);

  const loginGithub = useCallback(async () => {
    setActiveProvider('github');
    setError(null);
    setStatus('github');
    try {
      await api.githubLoginGcm();
      await finishLogin();
    } catch (loginError) {
      setStatus('error');
      setError((loginError as Error).message);
    }
  }, [finishLogin]);

  const loginGitee = useCallback(async () => {
    if (!giteeToken.trim()) {
      setStatus('error');
      setActiveProvider('gitee');
      setError('请粘贴 Gitee 私人令牌');
      return;
    }
    setActiveProvider('gitee');
    setError(null);
    setStatus('gitee');
    try {
      await api.giteeLoginToken(giteeToken.trim());
      setGiteeToken('');
      setGiteeFormOpen(false);
      await finishLogin();
    } catch (loginError) {
      setStatus('error');
      setError((loginError as Error).message);
    }
  }, [finishLogin, giteeToken]);

  const handleOpenLocal = useCallback(async () => {
    try {
      const picked = await api.dialogPickFolder('选择本地文稿集（Git 仓库）');
      if (!picked) return;
      await openWorkspace(picked);
      onOpened();
    } catch (openError) {
      pushToast({ kind: 'error', message: (openError as Error).message });
    }
  }, [openWorkspace, onOpened, pushToast]);

  const gcmHint =
    gcmAvailable === null
      ? '正在检查 Git Credential Manager…'
      : gcmAvailable
        ? '使用系统 Git 凭据，无需填写 OAuth'
        : '未检测到 Git Credential Manager';

  return (
    <div className="gp-login-hero flex h-full items-center justify-center overflow-auto px-6 py-10">
      <div className="relative z-[1] w-full max-w-3xl">
        <div className="mb-8 text-center">
          <img src={logoUrl} alt="GitPaper" className="mx-auto mb-4 h-14 w-14 object-contain" />
          <h1
            className="gp-brand-mark text-3xl font-semibold tracking-tight"
            style={{ color: 'var(--gp-text)' }}
          >
            GitPaper
          </h1>
          <p
            className="mx-auto mt-2 max-w-sm text-[12px] leading-relaxed"
            style={{ color: 'var(--gp-text-muted)' }}
          >
            本地飞书式编辑 Markdown，一键同步到你自己的 GitHub / Gitee 文稿集。
          </p>
          <p className="mt-1 text-[11px]" style={{ color: 'var(--gp-text-muted)' }}>
            Write like Feishu. Store like GitHub.
          </p>
        </div>

        <div className="mx-auto grid max-w-lg gap-3">
          <button
            className="flex w-full items-center justify-center gap-2 rounded-xl py-3 text-sm font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-60"
            style={{ background: 'var(--gp-accent)' }}
            disabled={status === 'github' || gcmAvailable !== true}
            onClick={() => void loginGithub()}
          >
            {status === 'github' ? (
              <>
                <Loader2 size={15} className="animate-spin" />
                等待授权完成…
              </>
            ) : (
              <>
                <svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden>
                  <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8z" />
                </svg>
                用 GitHub 开始
              </>
            )}
          </button>

          {gcmAvailable === false && (
            <div
              className="flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-[11px]"
              style={{ borderColor: 'var(--gp-border)', color: 'var(--gp-text-muted)' }}
            >
              <span>需安装 Git for Windows（含 GCM）后才能用 GitHub 登录。</span>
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
              {gcmHint}。若弹出独立窗口，请在其中完成授权。
            </p>
          )}

          <button
            className="flex w-full items-center justify-center gap-2 rounded-xl border py-3 text-sm font-semibold transition-opacity hover:opacity-90"
            style={{
              borderColor: 'var(--gp-border)',
              background: 'var(--gp-paper)',
              color: 'var(--gp-text)',
            }}
            onClick={() => void handleOpenLocal()}
          >
            <FolderOpen size={15} />
            打开本地文稿集
          </button>

          <button
            type="button"
            className="flex w-full items-center justify-center gap-1 py-1.5 text-[12px]"
            style={{ color: 'var(--gp-text-muted)' }}
            onClick={() => setOtherOpen((v) => !v)}
          >
            其他方式
            <ChevronDown
              size={13}
              style={{
                transform: otherOpen ? 'rotate(180deg)' : undefined,
                transition: 'transform 0.12s ease',
              }}
            />
          </button>

          {otherOpen && (
            <div
              className="rounded-xl border p-3"
              style={{ borderColor: 'var(--gp-border)', background: 'var(--gp-bg)' }}
            >
              <div className="mb-2 flex items-center gap-2">
                <span
                  className="flex h-7 w-7 items-center justify-center rounded-full text-xs font-bold text-white"
                  style={{ background: '#c71d23' }}
                >
                  G
                </span>
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-medium" style={{ color: 'var(--gp-text)' }}>
                    Gitee 私人令牌
                  </div>
                  <div className="text-[11px]" style={{ color: 'var(--gp-text-muted)' }}>
                    粘贴一次，存入 Windows 凭据管理器
                  </div>
                </div>
              </div>

              {!giteeFormOpen ? (
                <button
                  className="flex w-full items-center justify-center gap-2 rounded-lg border py-2 text-sm"
                  style={{ borderColor: 'var(--gp-border)', color: 'var(--gp-text)' }}
                  disabled={status === 'gitee'}
                  onClick={() => setGiteeFormOpen(true)}
                >
                  {status === 'gitee' ? (
                    <>
                      <Loader2 size={14} className="animate-spin" />
                      验证中…
                    </>
                  ) : (
                    '使用 Gitee 登录'
                  )}
                </button>
              ) : (
                <div>
                  <div className="flex gap-2">
                    <input
                      type="password"
                      className="min-w-0 flex-1 rounded border px-2.5 py-1.5 text-xs outline-none"
                      style={{
                        background: 'var(--gp-paper)',
                        borderColor: 'var(--gp-border)',
                        color: 'var(--gp-text)',
                      }}
                      placeholder="粘贴私人令牌"
                      value={giteeToken}
                      onChange={(event) => setGiteeToken(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' && status !== 'gitee') void loginGitee();
                      }}
                    />
                    <button
                      className="shrink-0 rounded px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
                      style={{ background: 'var(--gp-accent)' }}
                      disabled={status === 'gitee'}
                      onClick={() => void loginGitee()}
                    >
                      登录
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

              <p
                className="mt-3 flex items-start gap-1.5 text-[11px] leading-relaxed"
                style={{ color: 'var(--gp-text-muted)' }}
              >
                <ShieldCheck size={12} className="mt-0.5 shrink-0" />
                凭据只进系统安全存储，不写配置、不打日志、不回传前端。
              </p>
            </div>
          )}

          {status === 'error' && (
            <div
              aria-live="polite"
              className="rounded-lg border p-3.5 text-xs"
              style={{
                borderColor: 'color-mix(in srgb, var(--gp-danger) 40%, transparent)',
                background: 'color-mix(in srgb, var(--gp-danger) 8%, transparent)',
                color: 'var(--gp-danger)',
              }}
            >
              <div className="mb-1.5 flex items-center gap-1.5 font-medium">
                <AlertCircle size={13} />
                登录未完成
              </div>
              <p className="mb-2.5 leading-relaxed">{error}</p>
              <div className="flex gap-2">
                {activeProvider === 'github' && (
                  <button
                    className="rounded px-2.5 py-1 text-xs text-white"
                    style={{ background: 'var(--gp-accent)' }}
                    onClick={() => void loginGithub()}
                  >
                    重试
                  </button>
                )}
                {activeProvider === 'gitee' && (
                  <button
                    className="flex items-center gap-1 rounded px-2.5 py-1 text-xs text-white"
                    style={{ background: 'var(--gp-accent)' }}
                    onClick={() => {
                      setOtherOpen(true);
                      setGiteeFormOpen(true);
                    }}
                  >
                    <KeyRound size={11} />
                    重新填写令牌
                  </button>
                )}
                <button
                  className="rounded px-2.5 py-1 text-xs"
                  style={{ color: 'var(--gp-text)' }}
                  onClick={() => {
                    setStatus('idle');
                    setError(null);
                  }}
                >
                  返回
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
