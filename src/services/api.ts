import { invoke, Channel } from '@tauri-apps/api/core';
import type {
  AiCommitMessageRequest,
  AiConfigState,
  AiFormatInfo,
  AiProfile,
  AiSelectionRequest,
  AiStreamEvent,
  AppSettings,
  AuthState,
  BranchInfo,
  CloneProgress,
  CloneRequest,
  CommitHistory,
  CommitFileChange,
  CommitRequest,
  CommitResult,
  CreateRepositoryRequest,
  FileDiff,
  FileNode,
  GitOperationRecord,
  GitStatus,
  HealthFix,
  HealthReport,
  IndexHit,
  MarkdownDocument,
  ProviderCapability,
  ProviderId,
  ConflictSides,
  PublishResult,
  PublishReview,
  PullResult,
  PushResult,
  QaSource,
  RecentWorkspace,
  ReminderView,
  RepoIndexStatus,
  RepoQuestionRequest,
  RepositoryPage,
  RepositorySummary,
  WorkspaceInfo,
} from '../types';

export class CommandError extends Error {
  code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'CommandError';
    this.code = code;
  }
}

async function call<T>(
  command: string,
  args?: Record<string, unknown>,
  timeoutMs?: number,
): Promise<T> {
  try {
    if (!timeoutMs) return await invoke<T>(command, args);
    // `invoke` cannot be aborted; the timeout only stops the UI from waiting
    // forever if the backend never answers.
    let timer: number | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = window.setTimeout(
        () => reject({ code: 'TIMEOUT', message: '操作超时，请重试' }),
        timeoutMs,
      );
    });
    try {
      return await Promise.race([invoke<T>(command, args), timeout]);
    } finally {
      if (timer) window.clearTimeout(timer);
    }
  } catch (raw) {
    if (raw && typeof raw === 'object' && 'message' in raw) {
      const shape = raw as { code?: string; message?: string };
      throw new CommandError(shape.code ?? 'ERROR', shape.message ?? '未知错误');
    }
    throw new CommandError('ERROR', String(raw));
  }
}


// Settings


export const settingsGet = () => call<AppSettings>('settings_get');
export const settingsSave = (settings: AppSettings) =>
  call<void>('settings_save', { settings });
export const reviewIgnoredLoad = (root: string) =>
  call<string[]>('review_ignored_load', { root });
export const reviewIgnoredSave = (root: string, keys: string[]) =>
  call<void>('review_ignored_save', { root, keys });
export const recentWorkspacesList = () => call<RecentWorkspace[]>('recent_workspaces_list');
export const recentWorkspacesRemove = (root: string) =>
  call<void>('recent_workspaces_remove', { root });


// Accounts & OAuth


/** Cached accounts, no network request. */
export const authState = () => call<AuthState>('auth_state');
/** Which login flows this build supports (used to avoid dead-end buttons). */
export const authCapabilities = () => call<ProviderCapability[]>('auth_capabilities');
/** True when Git Credential Manager is installed and usable. */
export const gcmStatus = () => call<boolean>('gcm_status');
/** GitHub login through GCM (it owns the OAuth app and the browser dialog). */
export const githubLoginGcm = () => call<AuthState>('github_login_gcm', undefined, 320_000);
/** Validates and stores a Gitee personal access token. */
export const giteeLoginToken = (token: string) =>
  call<AuthState>('gitee_login_token', { token }, 60_000);
/** Validates tokens in the background; reports `offline` instead of logging out. */
export const authValidate = () => call<AuthState>('auth_validate');
export const authSetActiveProvider = (provider: ProviderId | null) =>
  call<AuthState>('auth_set_active_provider', { provider });
export const authLogout = (provider?: ProviderId, login?: string) =>
  call<AuthState>('auth_logout', { provider: provider ?? null, login: login ?? null });


// Repositories


export const repositoryList = (
  provider: ProviderId,
  page = 1,
  perPage = 30,
  query?: string,
) => call<RepositoryPage>('repository_list', { provider, page, perPage, query });
export const repositoryCreate = (provider: ProviderId, request: CreateRepositoryRequest) =>
  call<RepositorySummary>('repository_create', { provider, request });
export const repositoryBranches = (provider: ProviderId, owner: string, repo: string) =>
  call<string[]>('repository_branches', { provider, owner, repo });


// Workspace


export const workspaceOpen = (path: string) =>
  call<WorkspaceInfo>('workspace_open', { path });
export const workspaceClose = () => call<void>('workspace_close');
export const workspaceInfo = () => call<WorkspaceInfo>('workspace_info');
export const workspaceGetTree = (showAll = false) =>
  call<FileNode[]>('workspace_get_tree', { showAll });
export const workspaceCreateFile = (path: string, content = '') =>
  call<string>('workspace_create_file', { path, content });
export const workspaceCreateFolder = (path: string) =>
  call<string>('workspace_create_folder', { path });
export const workspaceRenameFile = (from: string, to: string) =>
  call<string>('workspace_rename_file', { from, to });
export const workspaceDeleteFile = (path: string) =>
  call<void>('workspace_delete_file', { path });
/** Saves pasted/dropped bytes. Prefer base64 — number[] IPC is painfully slow. */
export const workspaceSaveAsset = (
  fileName: string,
  dataBase64: string,
  dir?: string,
) =>
  call<string>('workspace_save_asset', {
    fileName,
    dataBase64,
    data: null,
    dir: dir ?? null,
  });
/** Copies an absolute-path file (native picker) into the repository. */
export const workspaceImportAsset = (
  sourcePath: string,
  dir?: string,
  fileName?: string,
) =>
  call<string>('workspace_import_asset', {
    sourcePath,
    dir: dir ?? null,
    fileName: fileName ?? null,
  });
/** Moves a repo path into `toDir`, auto-renaming on conflict. */
export const workspaceMovePath = (from: string, toDir: string) =>
  call<string>('workspace_move_path', { from, toDir });
export const workspaceReadAsset = (path: string) =>
  call<number[]>('workspace_read_asset', { path });
/** Deletes managed images that are still unreferenced. Returns how many went. */
export const workspaceDeleteOrphanAssets = (
  paths: string[],
  protectedPaths: string[] = [],
) =>
  call<number>('workspace_delete_orphan_assets', { paths, protectedPaths });
/** Deletes one asset when nothing outside `ignoreDocument` still points at it. */
export const workspaceDeleteAssetIfOrphan = (
  path: string,
  ignoreDocument?: string | null,
  protectedPaths: string[] = [],
) =>
  call<boolean>('workspace_delete_asset_if_orphan', {
    path,
    ignoreDocument: ignoreDocument ?? null,
    protectedPaths,
  });
export const readPickedFile = (path: string) => call<number[]>('read_picked_file', { path });
export const workspaceClone = (request: CloneRequest) =>
  call<WorkspaceInfo>('workspace_clone', { request });
export const workspaceCancelClone = () => call<void>('workspace_cancel_clone');


// Markdown


export const markdownRead = (path: string) =>
  call<MarkdownDocument>('markdown_read', { path });
export const markdownWrite = (path: string, content: string, expectedModifiedAt?: number | null) =>
  call<number | null>('markdown_write', {
    path,
    content,
    expectedModifiedAt: expectedModifiedAt ?? null,
  });

export const textRead = (path: string) => call<MarkdownDocument>('text_read', { path });
export const textWrite = (path: string, content: string, expectedModifiedAt?: number | null) =>
  call<number | null>('text_write', {
    path,
    content,
    expectedModifiedAt: expectedModifiedAt ?? null,
  });

/** Absolute path of a repository file, for `convertFileSrc`. */
export const workspaceAbsolutePath = (path: string) =>
  call<string>('workspace_absolute_path', { path });

/** Disk mtime in ms; used to detect external edits without reading content. */
export const workspaceFileMtime = (path: string) =>
  call<number | null>('workspace_file_mtime', { path });


// Repository index


export const repoIndexBuild = () => call<RepoIndexStatus>('repo_index_build', undefined, 120_000);
export const repoIndexRefresh = (paths: string[]) =>
  call<RepoIndexStatus>('repo_index_refresh', { paths });
export const repoIndexStatus = () => call<RepoIndexStatus>('repo_index_status');
export const repoIndexSearch = (query: string, limit = 20) =>
  call<IndexHit[]>('repo_index_search', { query, limit });


// Publish review


export const publishReview = () => call<PublishReview>('publish_review', undefined, 60_000);


// Document health


export const docsHealth = () => call<HealthReport>('docs_health', undefined, 120_000);
export const docsHealthFixes = () =>
  call<HealthFix[]>('docs_health_fixes', undefined, 120_000);


// Document reminders


export const remindersList = () => call<ReminderView[]>('reminders_list');

/** Re-syncs the queue from the current Markdown index. */
export const remindersRefresh = () =>
  call<ReminderView[]>('reminders_refresh', undefined, 30_000);

export const reminderSnooze = (id: string, minutes: number) =>
  call<ReminderView[]>('reminder_snooze', { id, minutes });

export const reminderDismiss = (id: string) =>
  call<ReminderView[]>('reminder_dismiss', { id });

/** Undoes an ignore or snooze and returns the reminder to the inbox. */
export const reminderRestore = (id: string) =>
  call<ReminderView[]>('reminder_restore', { id });

/** Payload currently shown in the bottom-right desktop card. */
export const reminderCardCurrent = () => call<ReminderView[]>('reminder_card_current');
export const reminderCardHide = () => call<void>('reminder_card_hide');
/** Opens the reminder's document in the main window. */
export const reminderCardOpen = (id: string) =>
  call<void>('reminder_card_open', { id });
export const reminderCardOpenCenter = () => call<void>('reminder_card_open_center');


// Repository Q&A


/** Sections that would be used to answer a question, without calling a model. */
export const repoAskSources = (question: string) =>
  call<QaSource[]>('repo_ask_sources', { question });

/**
 * Asks a question about the repository and streams the answer.
 *
 * Sources are fetched separately so the UI can show them while the answer is
 * still arriving.
 */
export async function repoAsk(
  request: RepoQuestionRequest,
  onEvent: (event: AiStreamEvent) => void,
): Promise<void> {
  const channel = new Channel<AiStreamEvent>();
  channel.onmessage = onEvent;
  try {
    await invoke('repo_ask', { request, onEvent: channel });
  } catch (raw) {
    if (raw && typeof raw === 'object' && 'message' in raw) {
      const shape = raw as { code?: string; message?: string };
      throw new CommandError(shape.code ?? 'ERROR', shape.message ?? '未知错误');
    }
    throw new CommandError('ERROR', String(raw));
  }
}


// Git


export const gitStatus = () => call<GitStatus>('git_status');
export const gitCommit = (request: CommitRequest) =>
  call<CommitResult>('git_commit', { request });
export const gitPublish = (request: CommitRequest) =>
  call<PublishResult>('git_publish', { request });
export const gitPush = () => call<PushResult>('git_push');
export const gitFetch = () => call<void>('git_fetch');
export const gitPull = () => call<PullResult>('git_pull');
export const gitGetBranches = () => call<BranchInfo[]>('git_get_branches');
export const gitCheckoutBranch = (name: string) =>
  call<void>('git_checkout_branch', { name });
export const gitCreateBranch = (name: string, checkout = true) =>
  call<void>('git_create_branch', { name, checkout });
export const gitDiffFile = (path: string) => call<FileDiff>('git_diff_file', { path });
export const gitCommitFiles = (commitId: string) =>
  call<CommitFileChange[]>('git_commit_files', { commitId });
export const gitCommitDiff = (commitId: string, path: string) =>
  call<FileDiff>('git_commit_diff', { commitId, path });
export const gitHistory = (limit = 50) => call<CommitHistory>('git_history', { limit });
export const gitConflictList = () => call<string[]>('git_conflict_list');
export const gitConflictSides = (path: string) =>
  call<ConflictSides>('git_conflict_sides', { path });
export const gitConflictApply = (path: string, content: string) =>
  call<void>('git_conflict_apply', { path, content });
export const gitResolveConflict = (path: string, side: 'ours' | 'theirs') =>
  call<void>('git_resolve_conflict', { path, side });
export const gitContinueMerge = (message?: string) =>
  call<CommitResult>('git_continue_merge', { message: message ?? null });
export const gitAbortMerge = () => call<void>('git_abort_merge');
export const gitDiscardPaths = (paths: string[]) =>
  call<void>('git_discard_paths', { paths });
export const gitOperationsList = () => call<GitOperationRecord[]>('git_operations_list');
export const gitOperationsClear = () => call<void>('git_operations_clear');


// Shell integration


/** Opens the repository root, or reveals `path` inside Explorer. */
export const revealInExplorer = (path?: string) =>
  call<void>('reveal_in_explorer', { path: path ?? null });


// Dialogs & misc


export const dialogPickFolder = (title?: string) =>
  call<string | null>('dialog_pick_folder', { title });
export const dialogPickFile = (title?: string) =>
  call<string | null>('dialog_pick_file', { title });
export const dialogConfirm = (title: string, message: string) =>
  call<boolean>('dialog_confirm', { title, message });
export const openInBrowser = (url: string) => call<void>('open_in_browser', { url });
/** Opens a repository file with the system default application. */
export const openPathExternal = (path: string) =>
  call<void>('open_path_external', { path });
export const appDataDir = () => call<string>('app_data_dir');

/** Enables close protection once the frontend can handle it. */
export const appReady = () => call<void>('app_ready');
export const appExit = () => call<void>('app_exit');
/** Hides the main window into the tray instead of quitting. */
export const appHideToTray = () => call<void>('app_hide_to_tray');


// AI


export const aiConfig = () => call<AiConfigState>('ai_config');
export const aiFormats = () => call<AiFormatInfo[]>('ai_formats');
export const aiProfileSave = (profile: AiProfile) =>
  call<AiConfigState>('ai_profile_save', { profile });
export const aiProfileDelete = (profileId: string) =>
  call<AiConfigState>('ai_profile_delete', { profileId });
export const aiSetActive = (profileId: string, model?: string | null) =>
  call<AiConfigState>('ai_set_active', { profileId, model: model ?? null });
export const aiSetKey = (profileId: string, key: string) =>
  call<AiConfigState>('ai_set_key', { profileId, key });
export const aiClearKey = (profileId: string) =>
  call<AiConfigState>('ai_clear_key', { profileId });
export const aiListModels = (profileId: string) =>
  call<string[]>('ai_list_models', { profileId }, 30_000);
export const aiTestProfile = (profileId: string) =>
  call<string>('ai_test_profile', { profileId }, 60_000);
export const aiCancel = (requestId: string) => call<void>('ai_cancel', { requestId });

/**
 * Runs a selection action and forwards every streamed chunk to `onEvent`.
 *
 * The channel is created here so callers never touch Tauri IPC directly. The
 * promise resolves when the backend finishes; a mid-stream failure rejects with
 * a `CommandError` carrying the backend's code.
 */
export async function aiSelectionStream(
  request: AiSelectionRequest,
  onEvent: (event: AiStreamEvent) => void,
): Promise<void> {
  const channel = new Channel<AiStreamEvent>();
  channel.onmessage = onEvent;
  try {
    await invoke('ai_selection_stream', { request, onEvent: channel });
  } catch (raw) {
    if (raw && typeof raw === 'object' && 'message' in raw) {
      const shape = raw as { code?: string; message?: string };
      throw new CommandError(shape.code ?? 'ERROR', shape.message ?? '未知错误');
    }
    throw new CommandError('ERROR', String(raw));
  }
}

export const aiCommitMessage = (request: AiCommitMessageRequest) =>
  call<string>('ai_commit_message', { request }, 120_000);

export type { CloneProgress };
