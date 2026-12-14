/** Mirrors the Rust models in `src-tauri/src/models.rs`. */

export type ProviderId = 'github' | 'gitee';

export interface Account {
  provider: ProviderId;
  login: string;
  id: number;
  name: string | null;
  avatarUrl: string;
  htmlUrl: string;
  scopes: string[];
}

export interface AuthState {
  authenticated: boolean;
  activeProvider: ProviderId | null;
  account: Account | null;
  accounts: Account[];
  /** Cached accounts are kept when validation fails because of the network. */
  offline: boolean;
  error: string | null;
}

export interface ProviderCapability {
  provider: ProviderId;
  /** GitHub: GCM is installed. Gitee: personal tokens are always accepted. */
  clientIdConfigured: boolean;
  /** GitHub: GCM can open its own authorization dialog. */
  browserFlow: boolean;
  /** Unused; kept for wire compatibility. */
  deviceFlow: boolean;
}

export interface RepositorySummary {
  id: number;
  provider: ProviderId;
  name: string;
  fullName: string;
  owner: string;
  private: boolean;
  defaultBranch: string;
  description: string | null;
  updatedAt: string | null;
  cloneUrl: string;
  htmlUrl: string;
}

export interface RepositoryPage {
  items: RepositorySummary[];
  page: number;
  perPage: number;
  hasMore: boolean;
  totalCount: number | null;
}

export interface CreateRepositoryRequest {
  name: string;
  description?: string | null;
  private: boolean;
  autoInit: boolean;
  gitignoreTemplate?: string | null;
  licenseTemplate?: string | null;
}

export interface FileNode {
  name: string;
  path: string;
  isDir: boolean;
  size: number;
  children: FileNode[] | null;
}

export interface WorkspaceInfo {
  root: string;
  name: string;
  isGitRepo: boolean;
  currentBranch: string | null;
  remoteUrl: string | null;
  hasUncommittedChanges: boolean;
}

export interface MarkdownDocument {
  path: string;
  content: string;
  modifiedAt: number | null;
}

export interface RecentWorkspace {
  root: string;
  name: string;
  lastOpened: number;
}

export type GitFileStatusKind =
  | 'added'
  | 'modified'
  | 'deleted'
  | 'renamed'
  | 'untracked'
  | 'conflicted';

export interface GitFileStatus {
  path: string;
  oldPath: string | null;
  /** Every intermediate old path of a staged-then-worktree rename. */
  oldPaths?: string[];
  status: GitFileStatusKind;
  staged: boolean;
  /** Working tree changes not represented in the index yet. */
  unstaged: boolean;
}

export type GitSyncState =
  | 'clean'
  | 'modified'
  | 'ahead'
  | 'behind'
  | 'diverged'
  | 'conflict'
  | 'syncing'
  | 'error';

export interface GitStatus {
  branch: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  files: GitFileStatus[];
  state: GitSyncState;
  hasConflicts: boolean;
}

export interface CommitRequest {
  message: string;
  paths: string[];
  stageAll: boolean;
  /** Review issue keys the user explicitly judged as false positives. */
  ignoredReviewKeys?: string[];
}

export interface CommitResult {
  commitId: string;
  summary: string;
  filesCommitted: number;
}

export interface PushResult {
  pushed: boolean;
  message: string;
  ahead: number;
}

export interface PublishResult {
  commit: CommitResult | null;
  push: PushResult;
  message: string;
}

export interface PullResult {
  updated: boolean;
  fastForward: boolean;
  conflicts: string[];
  message: string;
}

export interface ConflictSides {
  path: string;
  ours: string;
  theirs: string;
  base: string;
  isMarkdown: boolean;
  isBinary: boolean;
}

export interface BranchInfo {
  name: string;
  isCurrent: boolean;
  isRemote: boolean;
  upstream: string | null;
}

export interface CloneRequest {
  url: string;
  targetDir: string;
  name: string;
}

export interface CloneProgress {
  receivedObjects: number;
  totalObjects: number;
  receivedBytes: number;
  indexedObjects: number;
  totalDeltas: number;
  indexedDeltas: number;
  phase: string;
}

export interface DiffLine {
  origin: string;
  content: string;
  oldLineno: number | null;
  newLineno: number | null;
}

export interface DiffHunk {
  header: string;
  lines: DiffLine[];
}

export interface FileDiff {
  path: string;
  oldPath: string | null;
  isBinary: boolean;
  hunks: DiffHunk[];
}

/** One file touched by a commit, shown when a history entry is expanded. */
export interface CommitFileChange {
  path: string;
  oldPath: string | null;
  status: GitFileStatusKind;
  additions: number;
  deletions: number;
}

export interface CommitEntry {
  id: string;
  shortId: string;
  summary: string;
  author: string;
  timestamp: number;
  /** True when this commit exists locally but not on the upstream branch. */
  unpushed: boolean;
}

export interface CommitHistory {
  entries: CommitEntry[];
  unpushedCount: number;
}

export interface GitOperationRecord {
  id: string;
  kind: string;
  success: boolean;
  message: string;
  detail: string | null;
  timestamp: number;
}

export type EditorLayoutPreset = 'default' | 'magazine' | 'tech' | 'compact';

export interface AppSettings {
  theme: 'light' | 'dark' | 'system';
  showAllFiles: boolean;
  autoSaveDelayMs: number;
  lastWorkspace: string | null;
  editorMaxWidth: number;
  /** WYSIWYG body font size in px. */
  editorFontSize: number;
  /** Enable the browser spellchecker in the editor. */
  editorSpellCheck: boolean;
  /** Hide chrome for immersive writing. */
  focusMode: boolean;
  /** Close button hides to the system tray instead of quitting. */
  closeToTray: boolean;
  /** Typography density preset for the writing canvas. */
  editorLayout: EditorLayoutPreset;
  /** Pasted images: `repo` → assets/images, `alongside` → next to the doc. */
  assetPlacement: 'repo' | 'alongside';
  /** Last open markdown/text tabs per workspace root. */
  sessionTabs: Record<string, { paths: string[]; activePath: string | null }>;
  /** Recently edited document paths (workspace-relative), newest first. */
  recentDocuments: { root: string; path: string; title: string; at: number }[];
  /** AI stays off until the user opts in, since text leaves the machine. */
  aiEnabled: boolean;
  /** Managed by the `ai_profile_*` commands, not by `settingsSave`. */
  aiProfiles: AiProfile[];
  aiActiveProfile: string | null;
  aiActiveModel: string | null;
}


// AI


/** Wire format a profile speaks. */
export type AiFormat = 'openai' | 'anthropic' | 'ollama';

export interface AiProfile {
  id: string;
  name: string;
  format: string;
  baseUrl: string;
  models: string[];
  enabled: boolean;
}

/** A profile plus its credential state. The key itself never reaches the UI. */
export interface AiProfileView extends AiProfile {
  requiresKey: boolean;
  hasKey: boolean;
  /** Masked key, e.g. `••••3f2a`. */
  keyHint: string | null;
}

export interface AiConfigState {
  enabled: boolean;
  profiles: AiProfileView[];
  activeProfileId: string | null;
  activeModel: string | null;
}

export interface AiFormatInfo {
  id: string;
  label: string;
  defaultBaseUrl: string;
  requiresKey: boolean;
}

export type AiScene =
  | 'polish'
  | 'rewrite'
  | 'continue'
  | 'translate'
  | 'summarize'
  | 'custom';

export interface AiSelectionRequest {
  requestId: string;
  scene: AiScene;
  selection: string;
  contextBefore: string;
  contextAfter: string;
  documentTitle: string;
  headings: string[];
  instruction?: string | null;
}

export interface AiCommitMessageRequest {
  paths: string[];
}

/** Events pushed over the `Channel` while a request runs. */
export type AiStreamEvent =
  | { type: 'delta'; text: string }
  | { type: 'done'; inputTokens: number | null; outputTokens: number | null }
  | { type: 'error'; code: string; message: string };

export interface AppErrorShape {
  code: string;
  message: string;
}


// Repository index


export interface IndexSection {
  level: number;
  title: string;
  line: number;
  anchor: string;
}

export interface IndexLink {
  target: string;
  kind: 'link' | 'image';
  /** Link label, or the alt text for an image. */
  text: string;
  line: number;
}

export interface RepoIndexStatus {
  docs: number;
  sections: number;
  links: number;
  builtAt: number;
}

export interface IndexHit {
  path: string;
  title: string | null;
  section: string | null;
  line: number | null;
  snippet: string;
  score: number;
}


// Publish review


export type SectionChangeStatus = 'added' | 'removed' | 'modified' | 'unchanged';

export interface SectionChange {
  key: string;
  label: string;
  status: SectionChangeStatus;
  additions: number;
  deletions: number;
  preview: string | null;
}

export interface FileReview {
  path: string;
  status: GitFileStatusKind;
  sections: SectionChange[];
  additions: number;
  deletions: number;
  isMarkdown: boolean;
}

export type ReviewSeverity = 'error' | 'warning' | 'info';

export interface ReviewIssue {
  id: string;
  severity: ReviewSeverity;
  kind: string;
  path: string;
  line: number | null;
  message: string;
  detail: string | null;
}

export interface ReviewSummary {
  files: number;
  additions: number;
  deletions: number;
  sectionsAdded: number;
  sectionsRemoved: number;
  sectionsModified: number;
  errors: number;
  warnings: number;
}

export interface PublishReview {
  files: FileReview[];
  issues: ReviewIssue[];
  summary: ReviewSummary;
}


// Document health


export interface DocHealth {
  path: string;
  title: string | null;
  /** 0–100. */
  score: number;
  errors: number;
  warnings: number;
  words: number;
  readingMinutes: number;
}

export interface HealthReport {
  docs: DocHealth[];
  issues: ReviewIssue[];
  score: number;
  errors: number;
  warnings: number;
  docsCount: number;
  builtAt: number;
  /** False while the Markdown index is still being built. */
  indexReady: boolean;
}

export interface HealthFix {
  id: string;
  path: string;
  kind: string;
  label: string;
  /** Full file content after the fix. */
  content: string;
  changedLines: number;
  /** File mtime when the fix was generated, used as an optimistic lock. */
  modifiedAt: number | null;
}


// Repository Q&A


export interface QaSource {
  path: string;
  title: string | null;
  section: string | null;
  line: number;
  excerpt: string;
}

export interface RepoQuestionRequest {
  requestId: string;
  question: string;
}


// Document reminders


export type ReminderStatus = 'upcoming' | 'due' | 'snoozed' | 'dismissed';

/** Mirrors `ReminderView` in `src-tauri/src/models.rs`. */
export interface ReminderView {
  id: string;
  repoRoot: string;
  path: string;
  line: number;
  text: string;
  /** Unix seconds. */
  dueAt: number;
  /** Normalized `YYYY-MM-DD HH:mm` in local time. */
  dueText: string;
  status: ReminderStatus;
  notifiedAt: number | null;
  snoozedUntil: number | null;
  dismissedAt: number | null;
  /** Archived automatically because it stayed overdue after a notification. */
  autoDismissed: boolean;
}
