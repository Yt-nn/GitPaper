use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use tauri::ipc::Channel;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::error::{AppError, AppResult};
use crate::models::*;
use crate::services::accounts::AccountService;
use crate::services::ai::context;
use crate::services::ai::prompt::{self, AiScene};
use crate::services::ai::provider::AiProviderKind;
use crate::services::ai::{AiService, AiStreamEvent, ChatMessage, StreamSink};
use crate::services::config::ConfigService;
use crate::services::credentials::CredentialService;
use crate::services::gcm::{GcmCredential, GcmService};
use crate::services::git::{GitCredentials, GitService};
use crate::services::index::RepoIndex;
use crate::services::provider::{is_ssh_remote, provider_from_git_url, ProviderApi};
use crate::services::reminders::ReminderStore;
use crate::services::token::TokenSet;
use crate::services::workspace::WorkspaceService;

pub struct AppState {
    pub config: ConfigService,
    pub provider: ProviderApi,
    pub ai: AiService,
    pub active_workspace: Mutex<Option<PathBuf>>,
    pub clone_cancel: Mutex<Arc<AtomicBool>>,
    /// Cancellation flags for in-flight AI requests, keyed by request id.
    pub ai_cancels: Mutex<HashMap<String, Arc<AtomicBool>>>,
    /// In-session log of Git operations, newest first.
    pub git_operations: Mutex<Vec<GitOperationRecord>>,
    /// Serializes mutating Git operations against the active repository.
    pub git_lock: Arc<Mutex<()>>,
    /// Signals the active watcher thread to exit when the workspace changes.
    /// The watcher itself is owned by its thread, so closing the workspace can
    /// never block on a thread that is waiting for filesystem events.
    pub watcher_stop: Mutex<Arc<AtomicBool>>,
    /// Shared Markdown index for publish review, document health and Q&A.
    pub repo_index: Mutex<RepoIndex>,
    /// Monotonic token that invalidates in-flight index builds. A build may
    /// only publish if it started before the latest workspace switch/rebuild.
    pub index_generation: AtomicU64,
    /// Reminder queue derived from task items in the active workspace.
    pub reminders: Mutex<ReminderStore>,
    /// Last batch shown in the desktop reminder card.
    pub reminder_card: Mutex<Option<Vec<ReminderView>>>,
    /// Serializes `fire_due_reminders` so save/watcher/tick cannot all claim the
    /// same pending items between `pending_due` and `mark_notified`.
    pub reminder_fire_lock: Mutex<()>,
    /// Absolute paths returned by the native file picker. `workspace_import_asset`
    /// / `read_picked_file` only accept these, so a compromised webview cannot
    /// read arbitrary disk paths through IPC.
    pub picked_paths: Mutex<HashMap<String, std::time::Instant>>,
}

/// Set once the tray icon exists. If tray creation fails, closing the window
/// must exit instead of hiding, otherwise the app would become unreachable.
static TRAY_READY: AtomicBool = AtomicBool::new(false);

pub fn tray_ready() -> bool {
    TRAY_READY.load(Ordering::Relaxed)
}

impl AppState {
    pub fn workspace_root(&self) -> AppResult<PathBuf> {
        self.active_workspace
            .lock()
            .unwrap()
            .clone()
            .ok_or_else(|| AppError::new("NO_WORKSPACE", "尚未打开任何仓库"))
    }

    /// Loads (and if needed refreshes) the access token for one provider.
    async fn access_token(&self, provider: ProviderId) -> AppResult<(String, Account)> {
        let stored = AccountService::account(&self.config, provider).ok_or_else(|| {
            AppError::new(
                "AUTH_REQUIRED",
                format!(
                    "尚未连接 {}，请先连接账号后再执行此操作",
                    provider.display_name()
                ),
            )
        })?;
        self.access_token_for(provider, &stored.login).await
    }

    /// Same as `access_token`, but for a specific account.
    async fn access_token_for(
        &self,
        provider: ProviderId,
        login: &str,
    ) -> AppResult<(String, Account)> {
        let stored = self.config.account(provider, login).ok_or_else(|| {
            AppError::new(
                "AUTH_REQUIRED",
                format!(
                    "尚未连接 {}，请先连接账号后再执行此操作",
                    provider.display_name()
                ),
            )
        })?;

        // GCM refreshes GitHub tokens itself; Gitee tokens do not auto-refresh.
        let token = AccountService::token(provider, &stored.login)?.ok_or_else(|| {
            AppError::new(
                "AUTH_REQUIRED",
                format!("{} 的连接凭据已丢失，请重新连接账号", provider.display_name()),
            )
        })?;
        Ok((token, stored.to_account()))
    }

    fn allow_picked_path(&self, path: &str) {
        let mut map = self.picked_paths.lock().unwrap();
        let cutoff = std::time::Duration::from_secs(5 * 60);
        map.retain(|_, at| at.elapsed() < cutoff);
        map.insert(path.to_string(), std::time::Instant::now());
    }

    /// One-shot so a stolen path string cannot be reused later.
    fn take_picked_path(&self, path: &str) -> bool {
        let mut map = self.picked_paths.lock().unwrap();
        let cutoff = std::time::Duration::from_secs(5 * 60);
        map.retain(|_, at| at.elapsed() < cutoff);
        map.remove(path).is_some()
    }

    /// Best-effort credentials; public repositories work without an account.
    /// The provider is derived from the remote host, never from the active account.
    async fn git_credentials(&self, url: &str) -> GitCredentials {
        // SSH remotes authenticate through ssh-agent, not an OAuth token.
        if is_ssh_remote(url) {
            return GitCredentials::anonymous();
        }
        let Some(provider) = provider_from_git_url(url) else {
            return GitCredentials::anonymous();
        };
        if provider == ProviderId::GitHub {
            if let Some(credential) = gcm_github_credential().await {
                return GitCredentials::for_account(
                    ProviderId::GitHub,
                    &credential.username,
                    credential.password,
                );
            }
        }
        match self.access_token(provider).await {
            Ok((token, account)) => GitCredentials::for_account(provider, &account.login, token),
            Err(_) => GitCredentials::anonymous(),
        }
    }

    async fn git_credentials_required(&self, root: &std::path::Path) -> AppResult<GitCredentials> {
        let url = GitService::remote_url(root).unwrap_or_default();
        if is_ssh_remote(&url) {
            return Ok(GitCredentials::anonymous());
        }
        let Some(provider) = provider_from_git_url(&url) else {
            return Err(AppError::new(
                "UNSUPPORTED_REMOTE",
                "无法识别远程仓库所属平台。为避免把登录凭据发送到未知主机，请改用 SSH 访问该仓库",
            ));
        };
        if provider == ProviderId::GitHub {
            if let Some(credential) = gcm_github_credential().await {
                return Ok(GitCredentials::for_account(
                    ProviderId::GitHub,
                    &credential.username,
                    credential.password,
                ));
            }
        }
        if AccountService::account(&self.config, provider).is_none() {
            return Err(AppError::new(
                "AUTH_REQUIRED",
                format!(
                    "请先连接 {} 后再推送。不连接也可以继续编辑，本地提交不会丢失",
                    provider.display_name()
                ),
            ));
        }
        let (token, account) = self.access_token(provider).await?;
        Ok(GitCredentials::for_account(provider, &account.login, token))
    }

    /// Records a Git operation for the activity log shown in the UI.
    pub fn record_operation(
        &self,
        kind: &str,
        success: bool,
        message: impl Into<String>,
        detail: Option<String>,
    ) {
        let record = GitOperationRecord {
            id: format!("{}-{}", chrono::Utc::now().timestamp_millis(), kind),
            kind: kind.to_string(),
            success,
            message: message.into(),
            detail,
            timestamp: chrono::Utc::now().timestamp(),
        };
        let mut log = self.git_operations.lock().unwrap();
        log.insert(0, record);
        log.truncate(100);
    }

    /// Starts watching the workspace so external file changes refresh the tree.
    pub fn start_watcher(&self, app: AppHandle, root: &PathBuf) {
        // Stop any previous watcher thread.
        self.stop_watcher();

        let stop = Arc::new(AtomicBool::new(false));
        let watcher = match crate::services::watcher::WorkspaceWatcher::start(root, stop.clone()) {
            Ok(w) => w,
            Err(error) => {
                // Saves still sync reminders directly; this only affects external
                // edits. Surface the failure so it is not a silent dead end.
                eprintln!("[gitpaper] workspace watcher failed to start: {error}");
                let _ = app.emit(
                    "workspace-watcher-failed",
                    format!("文件监视未能启动：{error}"),
                );
                return;
            }
        };
        *self.watcher_stop.lock().unwrap() = stop;

        let app_handle = app.clone();
        let root_for_index = root.clone();
        // The watcher lives on its own thread so no mutex is held while waiting
        // for filesystem events. That keeps `workspace_close` responsive.
        std::thread::spawn(move || {
            while let Some(paths) = watcher.wait_for_change() {
                // Keep the index in step with external edits. Only Markdown
                // paths matter, and a failed refresh must not stop the watcher.
                let relative: Vec<String> = paths
                    .iter()
                    .filter_map(|path| {
                        crate::services::workspace::WorkspaceService::to_relative(
                            &root_for_index,
                            path,
                        )
                        .ok()
                    })
                    .collect();
                if !relative.is_empty() {
                    if let Some(state) = app_handle.try_state::<AppState>() {
                        // A pending event can arrive just after the user switched
                        // repositories; never let the old workspace overwrite
                        // the new one's index or reminder queue.
                        let still_active = state
                            .active_workspace
                            .lock()
                            .unwrap()
                            .as_ref()
                            .map(|current| current == &root_for_index)
                            .unwrap_or(false);
                        if still_active {
                            sync_reminders_for_paths(
                                &app_handle,
                                &state,
                                &root_for_index,
                                &relative,
                            );
                        }
                    }
                }
                // Frontend uses the path list to reload clean tabs / surface
                // conflict banners for dirty ones. Empty means "refresh tree only".
                let _ = app_handle.emit("workspace-files-changed", &relative);
            }
        });
    }

    /// Signals the current watcher thread to exit; it drops its own handle.
    pub fn stop_watcher(&self) {
        self.watcher_stop
            .lock()
            .unwrap()
            .store(true, std::sync::atomic::Ordering::Relaxed);
    }
}

/// Starts the reminder tick loop.
///
/// This runs in the backend, not in the webview, so reminders still fire while
/// the window is hidden in the tray.
pub fn start_reminder_loop(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let mut interval = tokio::time::interval(std::time::Duration::from_secs(15));
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);

        loop {
            interval.tick().await;
            fire_due_reminders(&app);
        }
    });
}

/// Refreshes the Markdown index for `paths`, rebuilds the reminder queue, then
/// fires any reminders that are already due.
///
/// No-ops against an unbuilt index so a partial path list cannot wipe the queue
/// that a background full build has not published yet.
fn sync_reminders_for_paths(
    app: &AppHandle,
    state: &AppState,
    root: &std::path::Path,
    paths: &[String],
) {
    let reminders = {
        let mut index = state.repo_index.lock().unwrap();
        if !index.is_built() {
            return;
        }
        let _ = index.refresh(root, paths);
        index
            .docs()
            .flat_map(|doc| doc.reminders.clone())
            .collect::<Vec<_>>()
    };
    let _ = state.reminders.lock().unwrap().sync(root, &reminders);
    let _ = app.emit("reminders-changed", ());
    fire_due_reminders(app);
}

/// Replaces the queue from a full set of parsed reminders and fires due ones.
fn sync_reminders_all(
    app: &AppHandle,
    state: &AppState,
    root: &std::path::Path,
    reminders: &[crate::models::DocReminder],
) {
    let _ = state.reminders.lock().unwrap().sync(root, reminders);
    let _ = app.emit("reminders-changed", ());
    fire_due_reminders(app);
}

/// Collects due reminders and shows the desktop card.
///
/// `notified_at` is written only after a visible notification succeeds: either
/// the desktop card is shown, or the main window is visible so the in-app toast
/// fallback can be seen. A fully invisible failure leaves items pending for the
/// next tick instead of silently consuming them.
pub fn fire_due_reminders(app: &AppHandle) {
    let Some(state) = app.try_state::<AppState>() else {
        return;
    };
    // save / watcher / 15s tick can all enter here; without this lock two
    // callers would both observe the same pending ids before either marks them.
    let Ok(_guard) = state.reminder_fire_lock.lock() else {
        return;
    };

    let now = chrono::Utc::now().timestamp();
    let (due, expired) = {
        let mut store = state.reminders.lock().unwrap();
        // Reminders the user already saw and left untouched for a day are
        // archived so the inbox stops showing stale entries on every open.
        let expired = store.expire_stale(now);
        (store.pending_due(now), expired)
    };
    if expired {
        let _ = app.emit("reminders-changed", ());
    }
    if due.is_empty() {
        return;
    }

    // Refresh inbox status (e.g. cleared snoozes) even if the card fails.
    let _ = app.emit("reminders-changed", ());

    let card_shown = show_reminder_card(app, &due);
    let main_visible = app
        .get_webview_window("main")
        .and_then(|window| window.is_visible().ok())
        .unwrap_or(false);

    if !card_shown && !main_visible {
        return;
    }

    let ids: Vec<String> = due.iter().map(|item| item.id.clone()).collect();
    {
        let mut store = state.reminders.lock().unwrap();
        store.mark_notified(&ids, now);
    }
    // The desktop card is the visible notification. Only fall back to the
    // in-app toast when the card could not be shown, otherwise the user sees
    // the same reminder twice.
    if !card_shown {
        let _ = app.emit("reminder-due", &due);
    }
    let _ = app.emit("reminders-changed", ());
}

/// Creates the tray icon and its menu.
pub fn setup_tray(app: &AppHandle) -> tauri::Result<()> {
    let show = MenuItem::with_id(app, "show", "打开 GitPaper", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show, &quit])?;

    let mut builder = TrayIconBuilder::with_id("main-tray")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .tooltip("GitPaper · 文档提醒");

    // The bundle's default window icon is also the tray icon. On Windows the
    // executable's embedded icon is a reliable fallback; without any icon the
    // tray would be invisible, so keep `TRAY_READY` false and let the window
    // close normally instead of hiding into an unreachable tray.
    let icon = app.default_window_icon().cloned().or_else(|| {
        #[cfg(windows)]
        {
            tauri::image::Image::from_app_icon_resource(32).ok()
        }
        #[cfg(not(windows))]
        {
            None
        }
    });
    let Some(icon) = icon else {
        return Ok(());
    };
    builder = builder.icon(icon);

    builder
        .on_menu_event(|app, event| match event.id.as_ref() {
            "show" => show_main_window(app),
            "quit" => request_exit(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        })
        .build(app)?;

    TRAY_READY.store(true, Ordering::Relaxed);
    Ok(())
}

/// Brings the main window back from the tray or from a minimized state.
pub fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

fn request_exit(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
        // The frontend saves unsaved documents and then calls `app_exit`.
        let _ = window.emit("app-close-requested", ());
    } else {
        app.exit(0);
    }
}

/// Shows (or reuses) the small always-on-top reminder card in the bottom-right
/// corner of the monitor.
///
/// New due items are merged into the currently visible batch so a later tick
/// cannot erase reminders the user has not acted on yet. Returns whether the
/// window was shown; callers use that to decide whether to mark notified.
pub fn show_reminder_card(app: &AppHandle, items: &[ReminderView]) -> bool {
    if items.is_empty() {
        return false;
    }

    let Some(state) = app.try_state::<AppState>() else {
        return false;
    };

    let (merged, previous) = {
        let mut card = state.reminder_card.lock().unwrap();
        let previous = card.clone();
        let mut merged = previous.clone().unwrap_or_default();
        for item in items {
            if let Some(existing) = merged.iter_mut().find(|entry| entry.id == item.id) {
                *existing = item.clone();
            } else {
                merged.push(item.clone());
            }
        }
        merged.sort_by_key(|item| (item.due_at, item.path.clone(), item.line));
        *card = Some(merged.clone());
        (merged, previous)
    };

    let window = app
        .get_webview_window("reminder-card")
        .or_else(|| create_reminder_card(app).ok());
    let Some(window) = window else {
        *state.reminder_card.lock().unwrap() = previous;
        return false;
    };

    let _ = window.emit("reminder-card-show", &merged);
    // Positioning is best-effort: showing the card is more important than
    // placing it perfectly if a monitor query fails.
    let _ = position_reminder_card(&window);
    if window.show().is_ok() {
        true
    } else {
        *state.reminder_card.lock().unwrap() = previous;
        false
    }
}

fn clear_reminder_card_batch(app: &AppHandle) {
    if let Some(state) = app.try_state::<AppState>() {
        *state.reminder_card.lock().unwrap() = None;
    }
}

/// Drops the visible batch and hides the desktop card.
///
/// Used when the active repository changes: a card pointing at the previous
/// repository's file must not stay on screen (clicking it would fail).
fn close_reminder_card(app: &AppHandle) {
    clear_reminder_card_batch(app);
    if let Some(card) = app.get_webview_window("reminder-card") {
        let _ = card.hide();
    }
}

fn create_reminder_card(app: &AppHandle) -> tauri::Result<tauri::WebviewWindow> {
    tauri::WebviewWindowBuilder::new(
        app,
        "reminder-card",
        tauri::WebviewUrl::App("reminder.html".into()),
    )
    .title("GitPaper 提醒")
    .inner_size(380.0, 164.0)
    .resizable(false)
    .decorations(false)
    .transparent(true)
    .always_on_top(true)
    .skip_taskbar(true)
    .focused(false)
    .visible(false)
    .shadow(false)
    .build()
}

fn position_reminder_card(window: &tauri::WebviewWindow) -> tauri::Result<()> {
    let monitor = window
        .current_monitor()?
        .or_else(|| window.primary_monitor().ok().flatten());
    let Some(monitor) = monitor else {
        return Ok(());
    };

    let scale = monitor.scale_factor();
    let size = monitor.size();
    let origin = monitor.position();
    let card = window.outer_size()?;
    let margin_right = (24.0 * scale).round() as i32;
    let margin_bottom = (56.0 * scale).round() as i32;

    let x = origin.x + size.width as i32 - card.width as i32 - margin_right;
    let y = origin.y + size.height as i32 - card.height as i32 - margin_bottom;
    window.set_position(tauri::PhysicalPosition::new(x, y))?;
    Ok(())
}

/// Non-interactive GCM lookup for Git transport. Never opens a dialog, so
/// background fetch/pull cannot surprise the user with a login window.
async fn gcm_github_credential() -> Option<GcmCredential> {
    tauri::async_runtime::spawn_blocking(|| GcmService::github_credential(false))
        .await
        .ok()
        .and_then(|result| result.ok())
}


// Settings


#[tauri::command]
pub fn settings_get(state: State<'_, AppState>) -> AppSettings {
    state.config.load_settings()
}

#[tauri::command]
pub fn settings_save(state: State<'_, AppState>, mut settings: AppSettings) -> AppResult<()> {
    // AI profiles are owned by the `ai_profile_*` commands. The settings page
    // holds a snapshot taken at startup, so writing it back verbatim would
    // silently drop profiles added since then.
    let stored = state.config.load_settings();
    settings.ai_profiles = stored.ai_profiles;
    settings.ai_active_profile = stored.ai_active_profile;
    settings.ai_active_model = stored.ai_active_model;
    state.config.save_settings(&settings)
}

#[tauri::command]
pub fn review_ignored_load(state: State<'_, AppState>, root: String) -> AppResult<Vec<String>> {
    Ok(state.config.load_review_ignored(&root))
}

#[tauri::command]
pub fn review_ignored_save(
    state: State<'_, AppState>,
    root: String,
    keys: Vec<String>,
) -> AppResult<()> {
    state.config.save_review_ignored(&root, &keys)
}

/// Read by the window close handler before deciding hide-to-tray vs quit.
pub fn close_to_tray_enabled(app: &tauri::AppHandle) -> bool {
    app.state::<AppState>().config.load_settings().close_to_tray
}

#[tauri::command]
pub fn recent_workspaces_list(state: State<'_, AppState>) -> Vec<RecentWorkspace> {
    state.config.recent_workspaces()
}

#[tauri::command]
pub fn recent_workspaces_remove(state: State<'_, AppState>, root: String) -> AppResult<()> {
    state.config.remove_recent_workspace(&root)
}


// Accounts & OAuth


fn build_auth_state(config: &ConfigService, offline: bool, error: Option<String>) -> AuthState {
    let accounts = AccountService::load_all(config);
    let active_provider = AccountService::active_provider(config);
    let account = active_provider
        .and_then(|provider| {
            accounts
                .iter()
                .find(|item| item.provider == provider)
                .cloned()
        })
        .or_else(|| accounts.first().cloned());

    AuthState {
        authenticated: account.is_some(),
        active_provider: account
            .as_ref()
            .map(|item| item.provider)
            .or(active_provider),
        account,
        accounts,
        offline,
        error,
    }
}

/// Returns cached accounts without touching the network, so startup and
/// offline editing never block on connectivity.
#[tauri::command]
pub fn auth_state(state: State<'_, AppState>) -> AuthState {
    build_auth_state(&state.config, false, None)
}

/// Reports which login flows this build can actually complete. The login UI
/// uses it to hide capabilities that would only fail.
#[tauri::command]
pub fn auth_capabilities() -> Vec<ProviderCapability> {
    vec![
        ProviderCapability {
            provider: ProviderId::GitHub,
            client_id_configured: true,
            browser_flow: true,
            device_flow: false,
        },
        ProviderCapability {
            provider: ProviderId::Gitee,
            client_id_configured: true,
            browser_flow: false,
            device_flow: false,
        },
    ]
}

/// Validates every cached token. Network failures keep the cached account and
/// report `offline` instead of pretending the user is signed out.
#[tauri::command]
pub async fn auth_validate(state: State<'_, AppState>) -> AppResult<AuthState> {
    // Upgrade a token saved by the GitHub-only version.
    if state.config.accounts().is_empty() {
        if let Some(token) = CredentialService::legacy_github_token() {
            if let Ok(mut account) = state
                .provider
                .fetch_account(ProviderId::GitHub, &token)
                .await
            {
                account.scopes = state.provider.fetch_github_scopes(&token).await;
                let tokens = TokenSet {
                    access_token: token.clone(),
                    refresh_token: None,
                    expires_in: None,
                    scope: None,
                    token_type: None,
                };
                let _ =
                    AccountService::save_session(&state.config, account, &tokens, "read:user repo");
                let _ = CredentialService::delete_legacy_github_token();
            }
        }
    }

    let mut offline = false;
    let mut error = None;

    for stored in state.config.accounts() {
        let provider = stored.provider;

        // GCM is the source of truth for GitHub. It may have refreshed the
        // token in the background, so adopt a valid one before treating the
        // cached copy as expired.
        if provider == ProviderId::GitHub {
            if let Some(credential) = gcm_github_credential().await {
                if let Ok(account) = state
                    .provider
                    .fetch_account(provider, &credential.password)
                    .await
                {
                    if account.login.eq_ignore_ascii_case(&stored.login) {
                        let _ = CredentialService::save(
                            &CredentialService::token_key(provider.as_str(), &stored.login),
                            &credential.password,
                        );
                        continue;
                    }
                }
            }
        }

        let (token, _) = match state.access_token_for(provider, &stored.login).await {
            Ok(value) => value,
            Err(e) => {
                if e.code() == "TOKEN_INVALID" || e.code() == "AUTH_REQUIRED" {
                    let _ = AccountService::remove(&state.config, provider, &stored.login);
                } else {
                    offline = true;
                    error = Some(e.to_string());
                }
                continue;
            }
        };

        match state.provider.fetch_account(provider, &token).await {
            Ok(_) => {}
            Err(e) if e.code() == "TOKEN_INVALID" => {
                let _ = AccountService::remove(&state.config, provider, &stored.login);
            }
            Err(e) => {
                offline = true;
                error = Some(e.to_string());
            }
        }
    }

    Ok(build_auth_state(&state.config, offline, error))
}


// GitHub (Git Credential Manager) & Gitee (personal access token)


/// GitHub login is delegated entirely to Git Credential Manager. It owns the
/// OAuth app, browser/device-code authorization and secure system storage.
#[tauri::command]
pub async fn github_login_gcm(app: AppHandle, state: State<'_, AppState>) -> AppResult<AuthState> {
    let mut credential =
        tauri::async_runtime::spawn_blocking(|| GcmService::github_credential(true))
            .await
            .map_err(|e| AppError::new("GCM_FAILED", format!("GitHub 授权任务异常: {e}")))??;

    // A cached credential may be expired or revoked. Erase it and let GCM
    // authorize again instead of surfacing a dead end.
    let mut account = match state
        .provider
        .fetch_account(ProviderId::GitHub, &credential.password)
        .await
    {
        Ok(account) => account,
        Err(error) if error.code() == "TOKEN_INVALID" => {
            let stale = credential.clone();
            let _ = tauri::async_runtime::spawn_blocking(move || GcmService::reject(&stale)).await;
            credential =
                tauri::async_runtime::spawn_blocking(|| GcmService::github_credential(true))
                    .await
                    .map_err(|e| {
                        AppError::new("GCM_FAILED", format!("GitHub 授权任务异常: {e}"))
                    })??;
            state
                .provider
                .fetch_account(ProviderId::GitHub, &credential.password)
                .await?
        }
        Err(error) => return Err(error),
    };

    account.scopes = state
        .provider
        .fetch_github_scopes(&credential.password)
        .await;

    let tokens = TokenSet {
        access_token: credential.password,
        refresh_token: None,
        expires_in: None,
        scope: None,
        token_type: None,
    };
    AccountService::save_session(&state.config, account, &tokens, "repo read:user")?;

    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
    Ok(build_auth_state(&state.config, false, None))
}

#[tauri::command]
pub fn gcm_status() -> bool {
    GcmService::is_available()
}

/// Gitee has no GCM integration. Validate a user-supplied personal access
/// token against the real API before storing it in Windows Credential Manager.
#[tauri::command]
pub async fn gitee_login_token(state: State<'_, AppState>, token: String) -> AppResult<AuthState> {
    let token = token.trim();
    if token.is_empty() {
        return Err(AppError::new("TOKEN_REQUIRED", "请粘贴 Gitee 私人令牌"));
    }
    if token.chars().any(|c| c.is_whitespace()) {
        return Err(AppError::new(
            "TOKEN_INVALID",
            "私人令牌不能包含空格，请重新复制",
        ));
    }

    let account = state
        .provider
        .fetch_account(ProviderId::Gitee, token)
        .await?;
    let tokens = TokenSet {
        access_token: token.to_string(),
        refresh_token: None,
        expires_in: None,
        scope: None,
        token_type: None,
    };
    AccountService::save_session(&state.config, account, &tokens, "user_info projects")?;
    Ok(build_auth_state(&state.config, false, None))
}

#[tauri::command]
pub fn auth_set_active_provider(
    state: State<'_, AppState>,
    provider: Option<ProviderId>,
) -> AppResult<AuthState> {
    state.config.set_active_provider(provider)?;
    Ok(build_auth_state(&state.config, false, None))
}

#[tauri::command]
pub async fn auth_logout(
    state: State<'_, AppState>,
    provider: Option<ProviderId>,
    login: Option<String>,
) -> AppResult<AuthState> {
    let targets: Vec<(ProviderId, String)> = state
        .config
        .accounts()
        .into_iter()
        .filter(|account| provider.map(|p| p == account.provider).unwrap_or(true))
        .filter(|account| {
            login
                .as_deref()
                .map(|name| account.login.eq_ignore_ascii_case(name))
                .unwrap_or(true)
        })
        .map(|account| (account.provider, account.login))
        .collect();

    for (target, name) in targets {
        AccountService::remove(&state.config, target, &name)?;
        // GitHub credentials live in GCM, not only in our own store. Without
        // this, the next login would silently reuse the account just removed.
        if target == ProviderId::GitHub {
            if let Some(credential) = gcm_github_credential().await {
                let _ =
                    tauri::async_runtime::spawn_blocking(move || GcmService::reject(&credential))
                        .await;
            }
        }
    }

    Ok(build_auth_state(&state.config, false, None))
}


// Repositories (provider-agnostic)


#[tauri::command]
pub async fn repository_list(
    state: State<'_, AppState>,
    provider: ProviderId,
    page: Option<u32>,
    per_page: Option<u32>,
    query: Option<String>,
) -> AppResult<RepositoryPage> {
    let (token, account) = state.access_token(provider).await?;
    state
        .provider
        .list_repositories(
            provider,
            &token,
            &account.login,
            page.unwrap_or(1),
            per_page.unwrap_or(30),
            query.as_deref(),
        )
        .await
}

#[tauri::command]
pub async fn repository_create(
    state: State<'_, AppState>,
    provider: ProviderId,
    request: CreateRepositoryRequest,
) -> AppResult<RepositorySummary> {
    let (token, _) = state.access_token(provider).await?;
    state
        .provider
        .create_repository(provider, &token, &request)
        .await
}

#[tauri::command]
pub async fn repository_branches(
    state: State<'_, AppState>,
    provider: ProviderId,
    owner: String,
    repo: String,
) -> AppResult<Vec<String>> {
    let (token, _) = state.access_token(provider).await?;
    state
        .provider
        .list_branches(provider, &token, &owner, &repo)
        .await
}


// Workspace


#[tauri::command]
pub fn workspace_open(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
) -> AppResult<WorkspaceInfo> {
    let root = PathBuf::from(&path);
    let info = WorkspaceService::info(&root)?;

    if !info.is_git_repo {
        return Err(AppError::new(
            "NOT_A_GIT_REPO",
            "所选目录不是 Git 仓库。GitPaper 不会自动初始化仓库，请选择包含 .git 的目录",
        ));
    }

    *state.active_workspace.lock().unwrap() = Some(root.clone());
    // Drop the previous repository's queue immediately; it is rebuilt from the
    // new index below, and showing stale reminders in the meantime would be
    // confusing (and clicking one would open a file from another repository).
    state.reminders.lock().unwrap().clear_active();
    let _ = app.emit("reminders-changed", ());
    close_reminder_card(&app);
    state.config.touch_recent_workspace(&root)?;

    let mut settings = state.config.load_settings();
    settings.last_workspace = Some(root.to_string_lossy().to_string());
    let _ = state.config.save_settings(&settings);

    state.start_watcher(app.clone(), &root);

    // Clear immediately so a review opened before the build finishes cannot
    // read the previous repository's documents.
    *state.repo_index.lock().unwrap() = RepoIndex::new();

    // Build the index in the background: opening a repository must not wait for
    // a full scan, and the publish panel can show "索引中" until it finishes.
    start_background_index_build(&app, root.clone());

    let _ = app.emit("workspace-changed", &info);
    Ok(info)
}

/// Builds the Markdown index off the UI thread and publishes it only if the
/// same repository is still active. Shared by `workspace_open` and
/// `workspace_clone` so both entry points end up with reminders, health and
/// repository Q&A working.
fn start_background_index_build(app: &AppHandle, root: PathBuf) {
    let Some(state) = app.try_state::<AppState>() else {
        return;
    };
    // Invalidate any build that is already running; only the newest build for
    // the newest workspace may publish its result.
    let generation = state.index_generation.fetch_add(1, Ordering::SeqCst) + 1;
    drop(state);

    let app_handle = app.clone();
    let root_for_index = root.clone();
    std::thread::spawn(move || {
        let mut index = RepoIndex::new();
        if let Err(error) = index.build(&root_for_index) {
            if let Some(state) = app_handle.try_state::<AppState>() {
                if state.index_generation.load(Ordering::SeqCst) != generation {
                    return;
                }
                let still_active = state
                    .active_workspace
                    .lock()
                    .unwrap()
                    .as_ref()
                    .map(|current| current == &root_for_index)
                    .unwrap_or(false);
                if still_active {
                    let _ = app_handle.emit("repo-index-failed", error.to_string());
                }
            }
            return;
        }
        // Switching repositories quickly can leave two builds in flight.
        // Only publish the result if this workspace is still the active one
        // and no newer build/rebuild has started, otherwise the slower build
        // would overwrite the newer index.
        if let Some(state) = app_handle.try_state::<AppState>() {
            if state.index_generation.load(Ordering::SeqCst) != generation {
                return;
            }
            let still_active = state
                .active_workspace
                .lock()
                .unwrap()
                .as_ref()
                .map(|current| current == &root_for_index)
                .unwrap_or(false);
            if !still_active {
                return;
            }
            let reminders: Vec<crate::models::DocReminder> =
                index.docs().flat_map(|doc| doc.reminders.clone()).collect();
            *state.repo_index.lock().unwrap() = index;
            sync_reminders_all(&app_handle, &state, &root_for_index, &reminders);
        }
        let _ = app_handle.emit("repo-index-ready", ());
    });
}

#[tauri::command]
pub fn workspace_close(app: AppHandle, state: State<'_, AppState>) -> AppResult<()> {
    state.stop_watcher();
    // Invalidate any in-flight index build before dropping the index.
    state.index_generation.fetch_add(1, Ordering::SeqCst);
    *state.active_workspace.lock().unwrap() = None;
    // Drop the index with the workspace. Leaving it behind would let the next
    // repository's review and Q&A answer from the previous repository's files.
    *state.repo_index.lock().unwrap() = RepoIndex::new();
    // Keep `reminder-state.json` so reopening the repository restores snoozed
    // and dismissed reminders, but stop showing the closed repository's queue.
    state.reminders.lock().unwrap().clear_active();
    let _ = app.emit("reminders-changed", ());
    close_reminder_card(&app);
    Ok(())
}

#[tauri::command]
pub fn workspace_info(state: State<'_, AppState>) -> AppResult<WorkspaceInfo> {
    let root = state.workspace_root()?;
    WorkspaceService::info(&root)
}


// Repository index


/// Rebuilds the Markdown index for the active workspace.
///
/// Called when a workspace opens and when the user explicitly refreshes. The
/// scan runs on a blocking thread so a large repository cannot stall the UI.
#[tauri::command]
pub async fn repo_index_build(
    app: AppHandle,
    state: State<'_, AppState>,
) -> AppResult<RepoIndexStatus> {
    let root = state.workspace_root()?;
    let root_for_sync = root.clone();
    // A manual rebuild supersedes any background build that is still running.
    let generation = state.index_generation.fetch_add(1, Ordering::SeqCst) + 1;
    let (index, status) = tauri::async_runtime::spawn_blocking(move || {
        let mut index = RepoIndex::new();
        let status = index.build(&root)?;
        Ok::<_, AppError>((index, status))
    })
    .await
    .map_err(|e| AppError::new("INDEX_FAILED", format!("建立索引失败: {e}")))??;

    let reminders: Vec<crate::models::DocReminder> =
        index.docs().flat_map(|doc| doc.reminders.clone()).collect();
    // A manual rebuild can finish after the user switched repositories or
    // started another rebuild; never publish a stale index over the newer one.
    {
        if state.index_generation.load(Ordering::SeqCst) != generation {
            return Err(AppError::new(
                "INDEX_SUPERSEDED",
                "已有更新的索引构建，本次结果已丢弃",
            ));
        }
        let still_active = state
            .active_workspace
            .lock()
            .unwrap()
            .as_ref()
            .map(|current| current == &root_for_sync)
            .unwrap_or(false);
        if !still_active {
            return Err(AppError::new(
                "WORKSPACE_CHANGED",
                "仓库已切换，索引结果已丢弃",
            ));
        }
    }
    *state.repo_index.lock().unwrap() = index;
    sync_reminders_all(&app, &state, &root_for_sync, &reminders);
    Ok(status)
}

/// Re-parses only the given paths after a filesystem change.
#[tauri::command]
pub async fn repo_index_refresh(
    app: AppHandle,
    state: State<'_, AppState>,
    paths: Vec<String>,
) -> AppResult<RepoIndexStatus> {
    let root = state.workspace_root()?;
    let (status, reminders) = {
        let mut index = state.repo_index.lock().unwrap();
        // Refreshing an unbuilt index would mark it as complete with only a
        // handful of documents, which is worse than waiting for the build.
        if !index.is_built() {
            return Err(AppError::new(
                "INDEX_NOT_READY",
                "文档索引尚未构建完成，请稍后再试",
            ));
        }
        let status = index.refresh(&root, &paths)?;
        let reminders: Vec<crate::models::DocReminder> =
            index.docs().flat_map(|doc| doc.reminders.clone()).collect();
        (status, reminders)
    };
    sync_reminders_all(&app, &state, &root, &reminders);
    Ok(status)
}

#[tauri::command]
pub fn repo_index_status(state: State<'_, AppState>) -> RepoIndexStatus {
    state.repo_index.lock().unwrap().status()
}

/// Keyword search over the repository index.
#[tauri::command]
pub fn repo_index_search(
    state: State<'_, AppState>,
    query: String,
    limit: Option<usize>,
) -> Vec<IndexHit> {
    state
        .repo_index
        .lock()
        .unwrap()
        .search(&query, limit.unwrap_or(20))
}

/// Builds the publish review: section-level changes plus pre-flight checks.
#[tauri::command]
pub async fn publish_review(state: State<'_, AppState>) -> AppResult<PublishReview> {
    let root = state.workspace_root()?;
    // Snapshot the link data and release the index lock before doing any file
    // IO: holding it across the whole review would block the watcher thread.
    let snapshot = state.repo_index.lock().unwrap().link_snapshot();

    tauri::async_runtime::spawn_blocking(move || crate::services::review::build(&root, &snapshot))
        .await
        .map_err(|e| AppError::new("REVIEW_FAILED", format!("发布检查失败: {e}")))?
}


// Document health


/// Scans the whole repository for documentation problems.
#[tauri::command]
pub async fn docs_health(state: State<'_, AppState>) -> AppResult<HealthReport> {
    let root = state.workspace_root()?;
    // Clone the snapshot and drop the guard before awaiting: a MutexGuard is
    // not Send, so holding it across the spawn_blocking await would make the
    // whole command future non-Send.
    let (docs, links, index_ready) = {
        let index = state.repo_index.lock().unwrap();
        let docs: Vec<crate::models::DocIndex> = index.docs().cloned().collect();
        (docs, index.link_snapshot(), index.is_built())
    };

    tauri::async_runtime::spawn_blocking(move || {
        let mut report = crate::services::health::build_from(&root, &docs, &links)?;
        report.index_ready = index_ready;
        Ok::<_, AppError>(report)
    })
    .await
    .map_err(|e| AppError::new("HEALTH_FAILED", format!("文档体检失败: {e}")))?
}

/// Lists mechanical fixes the user can apply without reviewing prose.
#[tauri::command]
pub async fn docs_health_fixes(state: State<'_, AppState>) -> AppResult<Vec<HealthFix>> {
    let root = state.workspace_root()?;
    let docs: Vec<crate::models::DocIndex> = {
        let index = state.repo_index.lock().unwrap();
        index.docs().cloned().collect()
    };

    tauri::async_runtime::spawn_blocking(move || crate::services::health::fixes_from(&root, &docs))
        .await
        .map_err(|e| AppError::new("HEALTH_FAILED", format!("生成修复建议失败: {e}")))?
}


// Document reminders


#[tauri::command]
pub fn reminders_list(state: State<'_, AppState>) -> Vec<ReminderView> {
    state.reminders.lock().unwrap().list()
}

/// Re-syncs the queue from the current index.
///
/// The index is built in the background when a workspace opens, so an unbuilt
/// index must not wipe an existing queue.
#[tauri::command]
pub fn reminders_refresh(
    app: AppHandle,
    state: State<'_, AppState>,
) -> AppResult<Vec<ReminderView>> {
    let root = state.workspace_root()?;
    let (built, reminders) = {
        let index = state.repo_index.lock().unwrap();
        let built = index.is_built();
        let reminders: Vec<DocReminder> =
            index.docs().flat_map(|doc| doc.reminders.clone()).collect();
        (built, reminders)
    };
    if !built {
        return Ok(state.reminders.lock().unwrap().list());
    }
    let list = state.reminders.lock().unwrap().sync(&root, &reminders)?;
    let _ = app.emit("reminders-changed", ());
    fire_due_reminders(&app);
    Ok(list)
}

#[tauri::command]
pub fn reminder_snooze(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    minutes: u32,
) -> AppResult<Vec<ReminderView>> {
    let list = state.reminders.lock().unwrap().snooze(&id, minutes)?;
    remove_from_reminder_card(&state, &id);
    let _ = app.emit("reminders-changed", ());
    Ok(list)
}

#[tauri::command]
pub fn reminder_dismiss(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> AppResult<Vec<ReminderView>> {
    let list = state.reminders.lock().unwrap().dismiss(&id)?;
    remove_from_reminder_card(&state, &id);
    let _ = app.emit("reminders-changed", ());
    Ok(list)
}

fn remove_from_reminder_card(state: &AppState, id: &str) {
    let mut card = state.reminder_card.lock().unwrap();
    if let Some(items) = card.as_mut() {
        items.retain(|item| item.id != id);
        if items.is_empty() {
            *card = None;
        }
    }
}

/// Undoes an ignore or a snooze, returning the reminder to the inbox.
#[tauri::command]
pub fn reminder_restore(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> AppResult<Vec<ReminderView>> {
    let list = state.reminders.lock().unwrap().restore(&id)?;
    let _ = app.emit("reminders-changed", ());
    Ok(list)
}

/// Hides the main window into the tray. Called by the frontend after it has
/// saved any dirty documents.
#[tauri::command]
pub fn app_hide_to_tray(window: tauri::WebviewWindow) -> AppResult<()> {
    window
        .hide()
        .map_err(|e| AppError::new("WINDOW_HIDE_FAILED", format!("最小化到托盘失败: {e}")))
}

#[tauri::command]
pub fn reminder_card_current(state: State<'_, AppState>) -> Vec<ReminderView> {
    state
        .reminder_card
        .lock()
        .unwrap()
        .clone()
        .unwrap_or_default()
}

#[tauri::command]
pub fn reminder_card_hide(app: AppHandle, window: tauri::WebviewWindow) -> AppResult<()> {
    // Drop the visible batch so the next popup starts fresh instead of
    // resurrecting items the user already dismissed by closing the card.
    clear_reminder_card_batch(&app);
    window
        .hide()
        .map_err(|e| AppError::new("WINDOW_HIDE_FAILED", format!("隐藏提醒卡片失败: {e}")))
}

/// Opens the reminder's document in the main window and closes the desktop card.
#[tauri::command]
pub fn reminder_card_open(app: AppHandle, state: State<'_, AppState>, id: String) -> AppResult<()> {
    let reminder = state.reminders.lock().unwrap().get(&id);
    show_main_window(&app);
    if let Some(reminder) = reminder {
        let _ = app.emit("reminder-open", &reminder);
    }
    clear_reminder_card_batch(&app);
    if let Some(card) = app.get_webview_window("reminder-card") {
        let _ = card.hide();
    }
    Ok(())
}

/// Opens the full reminder center in the main window.
#[tauri::command]
pub fn reminder_card_open_center(app: AppHandle) -> AppResult<()> {
    show_main_window(&app);
    let _ = app.emit("reminders-open-center", ());
    clear_reminder_card_batch(&app);
    if let Some(card) = app.get_webview_window("reminder-card") {
        let _ = card.hide();
    }
    Ok(())
}


// Repository Q&A


/// Answers a question about the repository, streaming the reply.
///
/// Retrieval runs locally against the index; only the retrieved sections are
/// sent to the model. When nothing matches, the model is never called — an
/// answer without context is exactly how documentation gets invented.
#[tauri::command]
pub async fn repo_ask(
    state: State<'_, AppState>,
    request: RepoQuestionRequest,
    on_event: Channel<AiStreamEvent>,
) -> AppResult<()> {
    let question = request.question.trim();
    if question.is_empty() {
        return Err(AppError::new("AI_EMPTY_INSTRUCTION", "请先输入问题"));
    }

    // Retrieve first: this is local and needs no model. If nothing matches, the
    // honest "not found" answer is returned even when AI is disabled — telling
    // the user to configure a model would be misleading when no model could
    // have answered anyway.
    let chunks = {
        let index = state.repo_index.lock().unwrap();
        index.retrieve(question, crate::services::ai::repo_qa::MAX_CHUNKS)
    };

    let mut sink = StreamSink::new(&on_event);

    if chunks.is_empty() {
        let answer = crate::services::ai::repo_qa::no_context_answer(question);
        sink.delta(&answer)?;
        return sink.finish();
    }

    let settings = state.config.load_settings();
    if !settings.ai_enabled {
        return Err(AppError::new(
            "AI_DISABLED",
            "AI 功能尚未启用，请先在设置中开启",
        ));
    }

    let config = AiService::resolve(&settings)?;
    let messages = crate::services::ai::repo_qa::question_messages(question, &chunks);

    let cancel = register_cancel(&state, &request.request_id);
    let result = state
        .ai
        .stream(&config, &messages, &cancel, &mut sink)
        .await;
    unregister_cancel(&state, &request.request_id);

    match result {
        Ok(()) => sink.finish(),
        Err(error) => {
            sink.fail(&error);
            Err(error)
        }
    }
}

/// Returns the sections that would be used to answer a question.
///
/// The UI calls this first so sources appear while the answer is still
/// streaming, and so the user can see what the model was given.
#[tauri::command]
pub fn repo_ask_sources(state: State<'_, AppState>, question: String) -> Vec<QaSource> {
    let index = state.repo_index.lock().unwrap();
    index
        .retrieve(&question, crate::services::ai::repo_qa::MAX_CHUNKS)
        .into_iter()
        .map(|chunk| QaSource {
            path: chunk.path,
            title: chunk.title,
            section: chunk.section,
            line: chunk.line,
            excerpt: chunk
                .text
                .lines()
                .map(str::trim)
                .find(|line| !line.is_empty() && !line.starts_with('#'))
                .unwrap_or("")
                .chars()
                .take(160)
                .collect(),
        })
        .collect()
}

#[tauri::command]
pub async fn workspace_get_tree(
    state: State<'_, AppState>,
    show_all: Option<bool>,
) -> AppResult<Vec<FileNode>> {
    let root = state.workspace_root()?;
    let show_all = show_all.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || WorkspaceService::tree(&root, show_all))
        .await
        .map_err(|e| AppError::new("TREE_FAILED", format!("读取文件树失败: {e}")))?
}

#[tauri::command]
pub fn workspace_create_file(
    state: State<'_, AppState>,
    path: String,
    content: Option<String>,
) -> AppResult<String> {
    let root = state.workspace_root()?;
    WorkspaceService::create_file(&root, &path, content.as_deref().unwrap_or(""))
}

#[tauri::command]
pub fn workspace_create_folder(state: State<'_, AppState>, path: String) -> AppResult<String> {
    let root = state.workspace_root()?;
    WorkspaceService::create_folder(&root, &path)
}

#[tauri::command]
pub fn workspace_rename_file(
    state: State<'_, AppState>,
    from: String,
    to: String,
) -> AppResult<String> {
    let root = state.workspace_root()?;
    WorkspaceService::rename(&root, &from, &to)
}

#[tauri::command]
pub fn workspace_delete_file(state: State<'_, AppState>, path: String) -> AppResult<()> {
    let root = state.workspace_root()?;
    WorkspaceService::delete(&root, &path)
}

/// Saves pasted/dropped bytes. Prefer `data_base64` — JSON number arrays choke IPC.
#[tauri::command]
pub fn workspace_save_asset(
    state: State<'_, AppState>,
    dir: Option<String>,
    file_name: String,
    data: Option<Vec<u8>>,
    data_base64: Option<String>,
) -> AppResult<String> {
    let root = state.workspace_root()?;
    let dir = dir.unwrap_or_else(|| "assets/images".to_string());
    let bytes = decode_asset_bytes(data, data_base64)?;
    WorkspaceService::save_asset(&root, &dir, &file_name, &bytes)
}

/// Imports a file previously chosen through `dialog_pick_file` into the repo.
///
/// Arbitrary absolute paths are rejected — the path must still be on the
/// short-lived picker allowlist.
#[tauri::command]
pub fn workspace_import_asset(
    state: State<'_, AppState>,
    source_path: String,
    dir: Option<String>,
    file_name: Option<String>,
) -> AppResult<String> {
    if !state.take_picked_path(&source_path) {
        return Err(AppError::new(
            "PATH_NOT_ALLOWED",
            "只能导入通过系统文件选择框选出的文件",
        ));
    }
    let root = state.workspace_root()?;
    let dir = dir.unwrap_or_else(|| "assets/images".to_string());
    WorkspaceService::import_asset(
        &root,
        std::path::Path::new(&source_path),
        &dir,
        file_name.as_deref(),
    )
}

/// Moves a file or folder under `to_dir`, auto-renaming when the name conflicts.
#[tauri::command]
pub fn workspace_move_path(
    state: State<'_, AppState>,
    from: String,
    to_dir: String,
) -> AppResult<String> {
    let root = state.workspace_root()?;
    WorkspaceService::move_path(&root, &from, &to_dir)
}

#[tauri::command]
pub fn workspace_read_asset(state: State<'_, AppState>, path: String) -> AppResult<Vec<u8>> {
    let root = state.workspace_root()?;
    WorkspaceService::read_binary(&root, &path)
}

/// Deletes unreferenced managed images. Paths that are still linked (on disk
/// or listed in `protected_paths` from open editors) are skipped.
#[tauri::command]
pub fn workspace_delete_orphan_assets(
    state: State<'_, AppState>,
    paths: Vec<String>,
    protected_paths: Option<Vec<String>>,
) -> AppResult<usize> {
    let root = state.workspace_root()?;
    let links = {
        let index = state.repo_index.lock().unwrap();
        // An unbuilt index would mark every asset as unreferenced and turn a
        // one-click cleanup into repository-wide image deletion.
        if !index.is_built() {
            return Err(AppError::new(
                "INDEX_NOT_READY",
                "文档索引尚未构建完成，暂时无法判断哪些图片未被引用。请先重建索引后再清理",
            ));
        }
        index.link_snapshot()
    };
    let mut referenced = crate::services::links::referenced_assets(&links);
    if let Some(extra) = protected_paths {
        referenced.extend(extra);
    }
    let victims: Vec<String> = paths
        .into_iter()
        .filter(|p| !referenced.contains(p))
        .collect();
    WorkspaceService::delete_assets(&root, &victims)
}

/// Deletes one asset when nothing outside `ignore_document` still references it.
#[tauri::command]
pub fn workspace_delete_asset_if_orphan(
    state: State<'_, AppState>,
    path: String,
    ignore_document: Option<String>,
    protected_paths: Option<Vec<String>>,
) -> AppResult<bool> {
    let root = state.workspace_root()?;
    let links = {
        let index = state.repo_index.lock().unwrap();
        if !index.is_built() {
            return Err(AppError::new(
                "INDEX_NOT_READY",
                "文档索引尚未构建完成，暂时无法安全判断图片是否仍被引用",
            ));
        }
        index.link_snapshot()
    };
    let normalized = path.replace('\\', "/");
    if protected_paths
        .as_ref()
        .is_some_and(|list| list.iter().any(|p| p == &normalized))
    {
        return Ok(false);
    }
    crate::services::links::delete_asset_if_orphan(
        &root,
        &path,
        &links,
        ignore_document.as_deref(),
    )
}

/// Reads a file the user explicitly picked through the native dialog.
///
/// This is intentionally separate from `workspace_read_asset` because the file
/// lives outside the repository. The path must still be on the picker allowlist.
#[tauri::command]
pub fn read_picked_file(state: State<'_, AppState>, path: String) -> AppResult<Vec<u8>> {
    if !state.take_picked_path(&path) {
        return Err(AppError::new(
            "PATH_NOT_ALLOWED",
            "只能读取通过系统文件选择框选出的文件",
        ));
    }
    let p = std::path::PathBuf::from(&path);
    if !p.is_file() {
        return Err(AppError::new("FILE_NOT_FOUND", "所选文件不存在"));
    }
    let metadata = std::fs::metadata(&p)?;
    if metadata.len() > 64 * 1024 * 1024 {
        return Err(AppError::new("FILE_TOO_LARGE", "图片超过 64MB，无法导入"));
    }
    std::fs::read(&p).map_err(|e| AppError::new("FILE_READ_FAILED", format!("读取文件失败: {e}")))
}

const MAX_ASSET_BYTES: usize = 64 * 1024 * 1024;

fn decode_asset_bytes(
    data: Option<Vec<u8>>,
    data_base64: Option<String>,
) -> AppResult<Vec<u8>> {
    if let Some(bytes) = data {
        if bytes.len() > MAX_ASSET_BYTES {
            return Err(AppError::new("FILE_TOO_LARGE", "图片超过 64MB，无法导入"));
        }
        return Ok(bytes);
    }
    let encoded = data_base64.ok_or_else(|| {
        AppError::new("ASSET_SAVE_FAILED", "缺少图片数据")
    })?;
    // Reject before allocating the decoded buffer. Base64 expands ~4/3.
    let encoded = encoded.trim();
    if encoded.len() > (MAX_ASSET_BYTES / 3) * 4 + 8 {
        return Err(AppError::new("FILE_TOO_LARGE", "图片超过 64MB，无法导入"));
    }
    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(encoded)
        .map_err(|e| AppError::new("ASSET_SAVE_FAILED", format!("图片数据解码失败: {e}")))?;
    if bytes.len() > MAX_ASSET_BYTES {
        return Err(AppError::new("FILE_TOO_LARGE", "图片超过 64MB，无法导入"));
    }
    Ok(bytes)
}


// Markdown


#[tauri::command]
pub fn markdown_read(state: State<'_, AppState>, path: String) -> AppResult<MarkdownDocument> {
    let root = state.workspace_root()?;
    WorkspaceService::read_markdown(&root, &path)
}

#[tauri::command]
pub fn text_read(state: State<'_, AppState>, path: String) -> AppResult<MarkdownDocument> {
    let root = state.workspace_root()?;
    WorkspaceService::read_text(&root, &path)
}

#[tauri::command]
pub fn text_write(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
    content: String,
    expected_modified_at: Option<i64>,
) -> AppResult<Option<i64>> {
    let root = state.workspace_root()?;
    ensure_unchanged(&root, &path, expected_modified_at)?;

    let modified_at = WorkspaceService::write_text_with_mtime(&root, &path, &content)?;
    let _ = app.emit("file-saved", &path);
    Ok(modified_at)
}

/// Lightweight mtime probe used to detect external edits without re-reading content.
#[tauri::command]
pub fn workspace_file_mtime(
    state: State<'_, AppState>,
    path: String,
) -> AppResult<Option<i64>> {
    let root = state.workspace_root()?;
    WorkspaceService::modified_at(&root, &path)
}

/// Returns the absolute path of a repository file, for use with `convertFileSrc`.
#[tauri::command]
pub fn workspace_absolute_path(state: State<'_, AppState>, path: String) -> AppResult<String> {
    let root = state.workspace_root()?;
    let abs = WorkspaceService::resolve(&root, &path)?;
    if !abs.exists() {
        return Err(AppError::new("FILE_NOT_FOUND", "文件不存在"));
    }
    Ok(abs.to_string_lossy().to_string())
}

#[tauri::command]
pub fn markdown_write(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
    content: String,
    expected_modified_at: Option<i64>,
) -> AppResult<Option<i64>> {
    let root = state.workspace_root()?;
    ensure_unchanged(&root, &path, expected_modified_at)?;

    let modified_at = WorkspaceService::write_text_with_mtime(&root, &path, &content)?;
    // Do not wait for the filesystem watcher: a reminder typed and saved must
    // enter the queue immediately, and overdue ones should fire without the
    // next 15s tick.
    if crate::services::index::is_markdown_path(&path) {
        sync_reminders_for_paths(&app, &state, &root, &[path.clone()]);
    }
    let _ = app.emit("file-saved", &path);
    Ok(modified_at)
}

/// Refuses to overwrite a file that changed on disk since it was read.
///
/// mtimes are compared with a tolerance of one second because NTFS timestamp
/// resolution and the atomic-write swap can make two writes in the same second
/// report slightly different values — a strict comparison would spuriously
/// abort the app's own auto-save.
fn ensure_unchanged(
    root: &std::path::Path,
    path: &str,
    expected_modified_at: Option<i64>,
) -> AppResult<()> {
    let Some(expected) = expected_modified_at else {
        return Ok(());
    };
    let actual = WorkspaceService::modified_at(root, path)?;
    let Some(actual) = actual else {
        return Err(AppError::new(
            "FILE_MISSING_EXTERNALLY",
            "文件已在其他程序中被删除或移动。为避免静默重建文件，本次保存已取消",
        ));
    };
    if (actual - expected).abs() > 1000 {
        return Err(AppError::new(
            "FILE_CHANGED_EXTERNALLY",
            "文件已被其他程序修改。为避免覆盖外部改动，本次保存已取消。请重新打开该文件后再编辑",
        ));
    }
    Ok(())
}


// Git


#[tauri::command]
pub async fn git_status(state: State<'_, AppState>) -> AppResult<GitStatus> {
    let root = state.workspace_root()?;
    tauri::async_runtime::spawn_blocking(move || GitService::status(&root))
        .await
        .map_err(|e| AppError::new("GIT_STATUS_FAILED", format!("读取 Git 状态失败: {e}")))?
}

/// Falls back to the connected account's identity for commits when the
/// repository has no Git user configured. Explicit Git config always wins
/// because `GitService::commit` prefers `repo.signature()`.
fn account_commit_author(
    state: &AppState,
    root: &std::path::Path,
) -> Option<(String, String)> {
    let remote = GitService::remote_url(root).unwrap_or_default();
    let provider = provider_from_git_url(&remote)?;
    let account = AccountService::account(&state.config, provider)?;
    let name = account
        .name
        .clone()
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| account.login.clone());
    let email = match provider {
        ProviderId::GitHub => format!("{}@users.noreply.github.com", account.login),
        ProviderId::Gitee => format!("{}@noreply.gitee.com", account.login),
    };
    Some((name, email))
}

#[tauri::command]
pub async fn git_commit(
    state: State<'_, AppState>,
    mut request: CommitRequest,
) -> AppResult<CommitResult> {
    let root = state.workspace_root()?;
    if let Some((name, email)) = account_commit_author(&state, &root) {
        if request.author_name.is_none() {
            request.author_name = Some(name);
        }
        if request.author_email.is_none() {
            request.author_email = Some(email);
        }
    }
    let lock = Arc::clone(&state.git_lock);
    let result = tauri::async_runtime::spawn_blocking(move || {
        let _guard = lock.lock().unwrap();
        GitService::commit(&root, &request)
    })
    .await
    .map_err(|e| AppError::new("GIT_COMMIT_FAILED", format!("提交任务异常: {e}")))?;

    match &result {
        Ok(r) => state.record_operation(
            "commit",
            true,
            format!("提交 {}", &r.commit_id[..7.min(r.commit_id.len())]),
            Some(format!("{} 个文件 · {}", r.files_committed, r.summary)),
        ),
        Err(e) => state.record_operation("commit", false, "提交失败", Some(e.to_string())),
    }
    result
}

#[tauri::command]
pub async fn git_publish(
    app: AppHandle,
    state: State<'_, AppState>,
    mut request: CommitRequest,
) -> AppResult<PublishResult> {
    let root = state.workspace_root()?;
    if let Some((name, email)) = account_commit_author(&state, &root) {
        if request.author_name.is_none() {
            request.author_name = Some(name);
        }
        if request.author_email.is_none() {
            request.author_email = Some(email);
        }
    }
    let creds = state.git_credentials_required(&root).await?;
    let ignored_review_keys: std::collections::HashSet<String> =
        request.ignored_review_keys.iter().cloned().collect();
    let _ = app.emit("git-operation", "publish-started");

    // Hard gate: blocking review issues cannot be bypassed by skipping the UI tab.
    let snapshot = state.repo_index.lock().unwrap().link_snapshot();
    let review_root = root.clone();
    let review = tauri::async_runtime::spawn_blocking(move || {
        crate::services::review::build(&review_root, &snapshot)
    })
    .await
    .map_err(|e| AppError::new("PUBLISH_REVIEW_FAILED", format!("发布审阅异常: {e}")))??;

    let blocking: Vec<_> = review
        .issues
        .iter()
        .filter(|issue| issue.severity == "error")
        // Issues the user explicitly dismissed in the review panel must not
        // block the publish: some checks (secret prefixes in examples) are
        // heuristics, and the user is the final judge.
        .filter(|issue| {
            !ignored_review_keys.contains(&crate::services::review::issue_key(issue))
        })
        .collect();
    if !blocking.is_empty() {
        let preview = blocking
            .iter()
            .take(3)
            .map(|issue| format!("{}: {}", issue.path, issue.message))
            .collect::<Vec<_>>()
            .join("；");
        let more = if blocking.len() > 3 {
            format!(" 等 {} 项", blocking.len())
        } else {
            String::new()
        };
        let _ = app.emit("git-operation", "publish-finished");
        return Err(AppError::new(
            "COMMIT_BLOCKED",
            format!("发布被门禁拦截：{preview}{more}"),
        ));
    }

    let lock = Arc::clone(&state.git_lock);
    let result = tauri::async_runtime::spawn_blocking(move || {
        let _guard = lock.lock().unwrap();
        GitService::publish(&root, &request, &creds)
    })
    .await
    .map_err(|e| AppError::new("GIT_PUBLISH_FAILED", format!("发布任务异常: {e}")))?;

    match &result {
        Ok(r) => state.record_operation("publish", true, r.message.clone(), None),
        Err(e) => state.record_operation("publish", false, "发布失败", Some(e.to_string())),
    }

    let _ = app.emit("git-operation", "publish-finished");
    result
}

#[tauri::command]
pub async fn git_conflict_list(state: State<'_, AppState>) -> AppResult<Vec<String>> {
    let root = state.workspace_root()?;
    tauri::async_runtime::spawn_blocking(move || GitService::conflict_list(&root))
        .await
        .map_err(|e| AppError::new("GIT_CONFLICT_LIST_FAILED", format!("读取冲突失败: {e}")))?
}

#[tauri::command]
pub async fn git_conflict_sides(
    state: State<'_, AppState>,
    path: String,
) -> AppResult<ConflictSides> {
    let root = state.workspace_root()?;
    tauri::async_runtime::spawn_blocking(move || GitService::conflict_sides(&root, &path))
        .await
        .map_err(|e| {
            AppError::new(
                "GIT_CONFLICT_SIDES_FAILED",
                format!("读取冲突三方内容失败: {e}"),
            )
        })?
}

#[tauri::command]
pub async fn git_conflict_apply(
    state: State<'_, AppState>,
    path: String,
    content: String,
) -> AppResult<()> {
    let root = state.workspace_root()?;
    let lock = Arc::clone(&state.git_lock);
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = lock.lock().unwrap();
        GitService::conflict_apply(&root, &path, &content)
    })
    .await
    .map_err(|e| {
        AppError::new(
            "GIT_CONFLICT_APPLY_FAILED",
            format!("写入冲突结果失败: {e}"),
        )
    })?
}

#[tauri::command]
pub async fn git_resolve_conflict(
    state: State<'_, AppState>,
    path: String,
    side: String,
) -> AppResult<()> {
    let root = state.workspace_root()?;
    let lock = Arc::clone(&state.git_lock);
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = lock.lock().unwrap();
        GitService::resolve_conflict(&root, &path, &side)
    })
    .await
    .map_err(|e| AppError::new("GIT_RESOLVE_FAILED", format!("解决冲突任务异常: {e}")))?
}

#[tauri::command]
pub async fn git_continue_merge(
    state: State<'_, AppState>,
    message: Option<String>,
) -> AppResult<CommitResult> {
    let root = state.workspace_root()?;
    let lock = Arc::clone(&state.git_lock);
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = lock.lock().unwrap();
        GitService::continue_merge(&root, message.as_deref())
    })
    .await
    .map_err(|e| {
        AppError::new(
            "GIT_CONTINUE_MERGE_FAILED",
            format!("完成合并任务异常: {e}"),
        )
    })?
}

/// Explicit user action equivalent to `git merge --abort`.
#[tauri::command]
pub async fn git_abort_merge(state: State<'_, AppState>) -> AppResult<()> {
    let root = state.workspace_root()?;
    let lock = Arc::clone(&state.git_lock);
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = lock.lock().unwrap();
        GitService::abort_merge(&root)
    })
    .await
    .map_err(|e| AppError::new("GIT_ABORT_FAILED", format!("取消合并任务异常: {e}")))?
}

/// Restores tracked paths from HEAD and deletes untracked paths.
#[tauri::command]
pub async fn git_discard_paths(
    state: State<'_, AppState>,
    paths: Vec<String>,
) -> AppResult<()> {
    let root = state.workspace_root()?;
    let lock = Arc::clone(&state.git_lock);
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = lock.lock().unwrap();
        GitService::discard_paths(&root, &paths)
    })
    .await
    .map_err(|e| AppError::new("GIT_DISCARD_FAILED", format!("丢弃更改任务异常: {e}")))?
}

#[tauri::command]
pub async fn git_push(app: AppHandle, state: State<'_, AppState>) -> AppResult<PushResult> {
    let root = state.workspace_root()?;
    let creds = state.git_credentials_required(&root).await?;
    let _ = app.emit("git-operation", "push-started");

    let lock = Arc::clone(&state.git_lock);
    let result = tauri::async_runtime::spawn_blocking(move || {
        let _guard = lock.lock().unwrap();
        GitService::push(&root, &creds)
    })
    .await
    .map_err(|e| AppError::new("GIT_PUSH_FAILED", format!("推送任务异常: {e}")))?;

    match &result {
        Ok(r) => state.record_operation("push", true, r.message.clone(), None),
        Err(e) => state.record_operation("push", false, "推送失败", Some(e.to_string())),
    }

    let _ = app.emit("git-operation", "push-finished");
    result
}

/// Turns a raw auth failure into the same code the UI already uses to open the
/// connect dialog. SSH remotes are excluded: connecting an account cannot fix
/// an SSH key problem.
fn auth_hint_for_remote(url: &str) -> Option<&'static str> {
    if is_ssh_remote(url) {
        return None;
    }
    provider_from_git_url(url).map(|provider| provider.display_name())
}

fn auth_required_for(error: AppError, provider: &str) -> AppError {
    if error.code() == "GIT_AUTH_FAILED" {
        return AppError::new(
            "AUTH_REQUIRED",
            format!(
                "访问私有仓库需要先连接 {provider}，或当前连接已失效，请重新连接后再试"
            ),
        );
    }
    error
}

#[tauri::command]
pub async fn git_fetch(app: AppHandle, state: State<'_, AppState>) -> AppResult<()> {
    let root = state.workspace_root()?;
    let remote = GitService::remote_url(&root).unwrap_or_default();
    let creds = state.git_credentials(&remote).await;
    let _ = app.emit("git-operation", "fetch-started");
    let git_lock = Arc::clone(&state.git_lock);

    let result = tauri::async_runtime::spawn_blocking(move || {
        let _guard = git_lock.lock().unwrap();
        GitService::fetch(&root, &creds)
    })
    .await
    .map_err(|e| AppError::new("GIT_FETCH_FAILED", format!("获取远程状态异常: {e}")))?;
    let result = match auth_hint_for_remote(&remote) {
        Some(name) => result.map_err(|error| auth_required_for(error, name)),
        None => result,
    };

    match &result {
        Ok(()) => state.record_operation("fetch", true, "已获取远程状态", None),
        Err(e) => state.record_operation("fetch", false, "获取远程状态失败", Some(e.to_string())),
    }

    let _ = app.emit("git-operation", "fetch-finished");
    result
}

#[tauri::command]
pub async fn git_pull(app: AppHandle, state: State<'_, AppState>) -> AppResult<PullResult> {
    let root = state.workspace_root()?;
    let remote = GitService::remote_url(&root).unwrap_or_default();
    let creds = state.git_credentials(&remote).await;
    let _ = app.emit("git-operation", "pull-started");

    let lock = Arc::clone(&state.git_lock);
    let result = tauri::async_runtime::spawn_blocking(move || {
        let _guard = lock.lock().unwrap();
        GitService::pull(&root, &creds)
    })
    .await
    .map_err(|e| AppError::new("GIT_PULL_FAILED", format!("拉取任务异常: {e}")))?;
    let result = match auth_hint_for_remote(&remote) {
        Some(name) => result.map_err(|error| auth_required_for(error, name)),
        None => result,
    };

    match &result {
        Ok(r) => state.record_operation("pull", true, r.message.clone(), None),
        Err(e) => state.record_operation("pull", false, "拉取失败", Some(e.to_string())),
    }

    let _ = app.emit("git-operation", "pull-finished");
    result
}

#[tauri::command]
pub async fn git_get_branches(state: State<'_, AppState>) -> AppResult<Vec<BranchInfo>> {
    let root = state.workspace_root()?;
    tauri::async_runtime::spawn_blocking(move || GitService::branches(&root))
        .await
        .map_err(|e| AppError::new("GIT_BRANCHES_FAILED", format!("读取分支失败: {e}")))?
}

#[tauri::command]
pub async fn git_checkout_branch(state: State<'_, AppState>, name: String) -> AppResult<()> {
    let root = state.workspace_root()?;
    let git_lock = Arc::clone(&state.git_lock);
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = git_lock.lock().unwrap();
        GitService::checkout_branch(&root, &name)
    })
    .await
    .map_err(|e| AppError::new("GIT_CHECKOUT_FAILED", format!("切换分支任务异常: {e}")))?
}

#[tauri::command]
pub async fn git_create_branch(
    state: State<'_, AppState>,
    name: String,
    checkout: bool,
) -> AppResult<()> {
    let root = state.workspace_root()?;
    let git_lock = Arc::clone(&state.git_lock);
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = git_lock.lock().unwrap();
        GitService::create_branch(&root, &name, checkout)
    })
    .await
    .map_err(|e| AppError::new("GIT_BRANCH_FAILED", format!("创建分支任务异常: {e}")))?
}

#[tauri::command]
pub async fn git_diff_file(state: State<'_, AppState>, path: String) -> AppResult<FileDiff> {
    let root = state.workspace_root()?;
    tauri::async_runtime::spawn_blocking(move || GitService::diff_file(&root, &path))
        .await
        .map_err(|e| AppError::new("GIT_DIFF_FAILED", format!("读取差异失败: {e}")))?
}

#[tauri::command]
pub async fn git_commit_files(
    state: State<'_, AppState>,
    commit_id: String,
) -> AppResult<Vec<CommitFileChange>> {
    let root = state.workspace_root()?;
    tauri::async_runtime::spawn_blocking(move || GitService::commit_files(&root, &commit_id))
        .await
        .map_err(|e| AppError::new("GIT_DIFF_FAILED", format!("读取提交文件失败: {e}")))?
}

#[tauri::command]
pub async fn git_commit_diff(
    state: State<'_, AppState>,
    commit_id: String,
    path: String,
) -> AppResult<FileDiff> {
    let root = state.workspace_root()?;
    tauri::async_runtime::spawn_blocking(move || GitService::commit_diff(&root, &commit_id, &path))
        .await
        .map_err(|e| AppError::new("GIT_DIFF_FAILED", format!("读取差异失败: {e}")))?
}

#[tauri::command]
pub async fn git_history(
    state: State<'_, AppState>,
    limit: Option<usize>,
) -> AppResult<CommitHistory> {
    let root = state.workspace_root()?;
    let limit = limit.unwrap_or(50);
    tauri::async_runtime::spawn_blocking(move || GitService::history(&root, limit))
        .await
        .map_err(|e| AppError::new("GIT_HISTORY_FAILED", format!("读取提交历史失败: {e}")))?
}

#[tauri::command]
pub fn git_operations_list(state: State<'_, AppState>) -> Vec<GitOperationRecord> {
    state.git_operations.lock().unwrap().clone()
}

#[tauri::command]
pub fn git_operations_clear(state: State<'_, AppState>) -> AppResult<()> {
    state.git_operations.lock().unwrap().clear();
    Ok(())
}


// Shell integration


/// Opens the repository root (or the folder containing `path`) in Explorer.
#[tauri::command]
pub fn reveal_in_explorer(state: State<'_, AppState>, path: Option<String>) -> AppResult<()> {
    let root = state.workspace_root()?;

    let target = match path {
        Some(relative) if !relative.trim().is_empty() => {
            let abs = WorkspaceService::resolve(&root, &relative)?;
            if abs.is_dir() {
                abs
            } else {
                // Reveal the file itself, with it selected in Explorer.
                return tauri_plugin_opener::reveal_item_in_dir(&abs).map_err(|e| {
                    AppError::new("REVEAL_FAILED", format!("无法在资源管理器中定位文件: {e}"))
                });
            }
        }
        _ => root,
    };

    tauri_plugin_opener::open_path(&target, None::<&str>)
        .map_err(|e| AppError::new("REVEAL_FAILED", format!("无法打开资源管理器: {e}")))
}


// Clone


#[tauri::command]
pub async fn workspace_clone(
    app: AppHandle,
    state: State<'_, AppState>,
    request: CloneRequest,
) -> AppResult<WorkspaceInfo> {
    let url = crate::services::git::normalize_clone_url(&request.url);
    let name = request.name.trim();
    // `PathBuf::join` replaces the base for absolute paths and lets `..`
    // escape the chosen directory; both must be rejected at the IPC boundary.
    if name.is_empty()
        || name == "."
        || name == ".."
        || name.contains(['/', '\\', ':', '\0'])
    {
        return Err(AppError::new("INVALID_REPO_NAME", "仓库目录名不合法"));
    }
    if PathBuf::from(name).is_absolute() {
        return Err(AppError::new("INVALID_REPO_NAME", "仓库目录名不合法"));
    }
    let target = PathBuf::from(&request.target_dir).join(name);
    let target_preexisted = target.exists();

    if target.exists() {
        let non_empty = std::fs::read_dir(&target)
            .map(|mut d| d.next().is_some())
            .unwrap_or(false);
        if non_empty {
            return Err(AppError::new(
                "TARGET_NOT_EMPTY",
                format!("目录 {} 已存在且不为空", target.display()),
            ));
        }
    }

    let cancel = Arc::new(AtomicBool::new(false));
    *state.clone_cancel.lock().unwrap() = cancel.clone();

    let creds = state.git_credentials(&url).await;
    let app_for_progress = app.clone();
    let target_for_task = target.clone();
    let url_for_task = url.clone();

    let result = tauri::async_runtime::spawn_blocking(move || {
        GitService::clone(
            &url_for_task,
            &target_for_task,
            &creds,
            cancel,
            move |progress| {
                let _ = app_for_progress.emit("clone-progress", &progress);
            },
        )
    })
    .await
    .map_err(|e| AppError::new("CLONE_FAILED", format!("克隆任务异常: {e}")))?;

    match result {
        Ok(()) => {}
        Err(err) => {
            // A freshly created repository without `auto_init` has no commits,
            // so cloning it yields an empty repo. Initialise locally instead of
            // failing, and keep the remote configured.
            let is_empty_remote = err.to_string().contains("empty")
                || err.to_string().contains("no commits")
                || err.to_string().contains("reference 'refs/heads");
            if is_empty_remote {
                let _ = std::fs::remove_dir_all(&target);
                GitService::init_repo(&target)?;
                GitService::set_remote(&target, &url)?;
            } else {
                // A cancelled or failed clone leaves a partial repository that
                // would make every retry fail with "target not empty".
                if !target_preexisted {
                    let _ = std::fs::remove_dir_all(&target);
                }
                return Err(err);
            }
        }
    }

    let info = WorkspaceService::info(&target)?;
    *state.active_workspace.lock().unwrap() = Some(target.clone());
    // Cloning opens a new workspace just like `workspace_open`; reset the
    // previous repository's derived state or health/Q&A/reminders would keep
    // answering from the old repository (or from an empty index).
    state.reminders.lock().unwrap().clear_active();
    let _ = app.emit("reminders-changed", ());
    *state.repo_index.lock().unwrap() = RepoIndex::new();
    close_reminder_card(&app);
    state.config.touch_recent_workspace(&target)?;

    let mut settings = state.config.load_settings();
    settings.last_workspace = Some(target.to_string_lossy().to_string());
    let _ = state.config.save_settings(&settings);

    state.start_watcher(app.clone(), &target);
    start_background_index_build(&app, target.clone());

    let _ = app.emit("workspace-changed", &info);
    Ok(info)
}

#[tauri::command]
pub fn workspace_cancel_clone(state: State<'_, AppState>) -> AppResult<()> {
    state
        .clone_cancel
        .lock()
        .unwrap()
        .store(true, std::sync::atomic::Ordering::Relaxed);
    Ok(())
}


// App lifecycle


/// Set once the frontend has finished bootstrapping, so an early close (during
/// startup) is not blocked by a listener that does not exist yet.
static APP_READY: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

pub fn is_app_ready() -> bool {
    APP_READY.load(Ordering::Relaxed)
}

#[tauri::command]
pub fn app_ready() {
    APP_READY.store(true, Ordering::Relaxed);
}

#[tauri::command]
pub fn app_exit(app: AppHandle) {
    APP_READY.store(false, Ordering::Relaxed);
    app.exit(0);
}


// Misc


#[tauri::command]
pub fn app_data_dir(app: AppHandle) -> AppResult<String> {
    app.path()
        .app_data_dir()
        .map(|p| p.to_string_lossy().to_string())
        .map_err(|e| AppError::new("PATH_ERROR", format!("无法获取应用数据目录: {e}")))
}

#[tauri::command]
pub fn open_in_browser(url: String) -> AppResult<()> {
    if !url.starts_with("https://") && !url.starts_with("http://") {
        return Err(AppError::new("INVALID_URL", "只允许打开 http/https 链接"));
    }
    tauri_plugin_opener::open_url(&url, None::<&str>)
        .map_err(|e| AppError::new("OPEN_FAILED", format!("打开浏览器失败: {e}")))
}

/// Opens a repository file with the system default application.
///
/// Accepts either a repository-relative path or an absolute path that lives
/// inside the active workspace, so the frontend cannot launch arbitrary
/// executables.
#[tauri::command]
pub fn open_path_external(state: State<'_, AppState>, path: String) -> AppResult<()> {
    let root = state.workspace_root()?;
    let candidate = PathBuf::from(&path);
    let abs = if candidate.is_absolute() {
        let normalized = normalize_for_check(&candidate);
        let normalized_root = normalize_for_check(&root);
        if !normalized.starts_with(&normalized_root) {
            return Err(AppError::new(
                "PATH_OUTSIDE_WORKSPACE",
                "路径超出仓库范围，操作已被拒绝",
            ));
        }
        normalized
    } else {
        WorkspaceService::resolve(&root, &path)?
    };

    if !abs.exists() {
        return Err(AppError::new("FILE_NOT_FOUND", "文件不存在"));
    }
    tauri_plugin_opener::open_path(&abs, None::<&str>)
        .map_err(|e| AppError::new("OPEN_FAILED", format!("无法打开文件: {e}")))
}

/// Lexically normalises `.`/`..` without touching the filesystem, so the
/// comparison works even for paths that do not exist yet.
fn normalize_for_check(path: &std::path::Path) -> PathBuf {
    let mut out = PathBuf::new();
    for component in path.components() {
        match component {
            std::path::Component::CurDir => {}
            std::path::Component::ParentDir => {
                out.pop();
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}


// Native dialogs (rfd, runs on a blocking thread)


#[tauri::command]
pub async fn dialog_pick_folder(title: Option<String>) -> AppResult<Option<String>> {
    let title = title.unwrap_or_else(|| "选择目录".into());
    let picked = tauri::async_runtime::spawn_blocking(move || {
        rfd::FileDialog::new().set_title(title).pick_folder()
    })
    .await
    .map_err(|e| AppError::new("DIALOG_FAILED", format!("打开目录选择框失败: {e}")))?;

    Ok(picked.map(|p| p.to_string_lossy().to_string()))
}

#[tauri::command]
pub async fn dialog_pick_file(
    state: State<'_, AppState>,
    title: Option<String>,
) -> AppResult<Option<String>> {
    let title = title.unwrap_or_else(|| "选择文件".into());
    let picked = tauri::async_runtime::spawn_blocking(move || {
        rfd::FileDialog::new()
            .set_title(title)
            .add_filter("Markdown", &["md", "markdown"])
            .add_filter("图片", &["png", "jpg", "jpeg", "gif", "webp", "svg"])
            .pick_file()
    })
    .await
    .map_err(|e| AppError::new("DIALOG_FAILED", format!("打开文件选择框失败: {e}")))?;

    Ok(picked.map(|p| {
        let path = p.to_string_lossy().to_string();
        state.allow_picked_path(&path);
        path
    }))
}

#[tauri::command]
pub async fn dialog_confirm(title: String, message: String) -> AppResult<bool> {
    let confirmed = tauri::async_runtime::spawn_blocking(move || {
        rfd::MessageDialog::new()
            .set_title(title)
            .set_description(message)
            .set_buttons(rfd::MessageButtons::YesNo)
            .set_level(rfd::MessageLevel::Warning)
            .show()
    })
    .await
    .map_err(|e| AppError::new("DIALOG_FAILED", format!("打开确认框失败: {e}")))?;

    Ok(matches!(confirmed, rfd::MessageDialogResult::Yes))
}


// AI


#[tauri::command]
pub fn ai_config(state: State<'_, AppState>) -> AiConfigState {
    AiService::config_state(&state.config)
}

/// Wire formats offered in the "API 格式" dropdown.
#[tauri::command]
pub fn ai_formats() -> Vec<AiFormatInfo> {
    [
        AiProviderKind::OpenAi,
        AiProviderKind::Anthropic,
        AiProviderKind::Ollama,
    ]
    .into_iter()
    .map(|kind| AiFormatInfo {
        id: kind.as_str().to_string(),
        label: match kind {
            AiProviderKind::OpenAi => "OpenAI 兼容（Chat Completions）",
            AiProviderKind::Anthropic => "Anthropic 兼容（Messages）",
            AiProviderKind::Ollama => "Ollama（本地）",
        }
        .to_string(),
        default_base_url: kind.default_base_url().to_string(),
        requires_key: kind.requires_key(),
    })
    .collect()
}

#[tauri::command]
pub fn ai_profile_save(state: State<'_, AppState>, profile: AiProfile) -> AppResult<AiConfigState> {
    AiService::upsert_profile(&state.config, profile)
}

#[tauri::command]
pub fn ai_profile_delete(
    state: State<'_, AppState>,
    profile_id: String,
) -> AppResult<AiConfigState> {
    AiService::delete_profile(&state.config, &profile_id)
}

#[tauri::command]
pub fn ai_set_active(
    state: State<'_, AppState>,
    profile_id: String,
    model: Option<String>,
) -> AppResult<AiConfigState> {
    AiService::set_active(&state.config, &profile_id, model)
}

/// Stores the API key in the credential manager. The key is never echoed back,
/// only a masked hint.
#[tauri::command]
pub fn ai_set_key(
    state: State<'_, AppState>,
    profile_id: String,
    key: String,
) -> AppResult<AiConfigState> {
    AiService::save_key(&state.config, &profile_id, &key)
}

#[tauri::command]
pub fn ai_clear_key(state: State<'_, AppState>, profile_id: String) -> AppResult<AiConfigState> {
    AiService::clear_key(&state.config, &profile_id)
}

/// Fetches the model list a profile exposes, so the user does not have to type
/// model ids by hand.
#[tauri::command]
pub async fn ai_list_models(
    state: State<'_, AppState>,
    profile_id: String,
) -> AppResult<Vec<String>> {
    let settings = state.config.load_settings();
    let profile = settings
        .ai_profiles
        .iter()
        .find(|p| p.id == profile_id)
        .ok_or_else(|| AppError::new("AI_PROFILE_NOT_FOUND", "模型配置不存在"))?
        .clone();

    state.ai.list_models(&profile).await
}

/// Verifies one profile end to end without spending tokens on a real task.
#[tauri::command]
pub async fn ai_test_profile(state: State<'_, AppState>, profile_id: String) -> AppResult<String> {
    let settings = state.config.load_settings();
    let profile = settings
        .ai_profiles
        .iter()
        .find(|p| p.id == profile_id)
        .ok_or_else(|| AppError::new("AI_PROFILE_NOT_FOUND", "模型配置不存在"))?
        .clone();

    state.ai.test_profile(&profile).await
}

/// Registers a cancellation flag for `request_id` and returns it.
fn register_cancel(state: &AppState, request_id: &str) -> Arc<AtomicBool> {
    let flag = Arc::new(AtomicBool::new(false));
    state
        .ai_cancels
        .lock()
        .unwrap()
        .insert(request_id.to_string(), flag.clone());
    flag
}

fn unregister_cancel(state: &AppState, request_id: &str) {
    state.ai_cancels.lock().unwrap().remove(request_id);
}

/// Runs a selection action and streams the result back over `on_event`.
///
/// The command returns as soon as the stream ends; every chunk arrives through
/// the channel, so the frontend can render tokens as they are produced.
#[tauri::command]
pub async fn ai_selection_stream(
    state: State<'_, AppState>,
    request: AiSelectionRequest,
    on_event: Channel<AiStreamEvent>,
) -> AppResult<()> {
    let settings = state.config.load_settings();
    if !settings.ai_enabled {
        return Err(AppError::new(
            "AI_DISABLED",
            "AI 功能尚未启用，请先在设置中开启",
        ));
    }

    let scene = AiScene::parse(&request.scene)?;
    let config = AiService::resolve(&settings)?;

    let messages = prompt::selection_messages(
        scene,
        &request.selection,
        &request.context_before,
        &request.context_after,
        &request.document_title,
        &request.headings,
        request.instruction.as_deref(),
    );

    if messages.is_empty() {
        return Err(AppError::new("AI_EMPTY_INSTRUCTION", "请先输入你的要求"));
    }

    let cancel = register_cancel(&state, &request.request_id);
    let mut sink = StreamSink::new(&on_event);

    let result = state
        .ai
        .stream(&config, &messages, &cancel, &mut sink)
        .await;
    unregister_cancel(&state, &request.request_id);

    match result {
        Ok(()) => sink.finish(),
        Err(error) => {
            sink.fail(&error);
            Err(error)
        }
    }
}

/// Generates a commit message from the working-tree diff.
///
/// Non-streaming: the output is one short paragraph, so the extra round trip of
/// a stream would only add latency without improving perceived speed.
#[tauri::command]
pub async fn ai_commit_message(
    state: State<'_, AppState>,
    request: AiCommitMessageRequest,
) -> AppResult<String> {
    let settings = state.config.load_settings();
    if !settings.ai_enabled {
        return Err(AppError::new(
            "AI_DISABLED",
            "AI 功能尚未启用，请先在设置中开启",
        ));
    }

    let root = state.workspace_root()?;
    let config = AiService::resolve(&settings)?;

    // Read the diff on the backend: the frontend should not have to fetch every
    // changed file just to build a prompt.
    let status = GitService::status(&root)?;
    let paths = if request.paths.is_empty() {
        status
            .files
            .iter()
            .map(|f| f.path.clone())
            .collect::<Vec<_>>()
    } else {
        request.paths.clone()
    };

    if paths.is_empty() {
        return Err(AppError::new("AI_NO_CHANGES", "没有可提交的改动"));
    }

    let mut diffs = Vec::new();
    for path in &paths {
        // A single unreadable file (binary, deleted, permission) must not abort
        // the whole request; the remaining files still describe the change.
        if let Ok(diff) = GitService::diff_file(&root, path) {
            diffs.push(diff);
        }
    }

    let diff_text = context::diff_for_prompt(&diffs);
    if diff_text.trim().is_empty() {
        return Err(AppError::new("AI_NO_CHANGES", "没有可提交的文本改动"));
    }

    let messages = prompt::commit_messages(&diff_text, status.branch.as_deref());

    let raw = state.ai.complete(&config, &messages).await?;
    let cleaned = clean_commit_message(&raw);

    // The prompt asks for Chinese, but models trained mostly on English commit
    // history still drift. One retry with an explicit correction is cheaper and
    // more reliable than trying to translate the result afterwards.
    if !contains_cjk(&cleaned) {
        let retry = prompt::commit_messages_retry(&diff_text, status.branch.as_deref());
        if let Ok(second) = state.ai.complete(&config, &retry).await {
            let second = clean_commit_message(&second);
            if contains_cjk(&second) {
                return Ok(second);
            }
        }
    }

    Ok(cleaned)
}

/// True when the text contains at least one CJK character.
fn contains_cjk(text: &str) -> bool {
    text.chars().any(|c| {
        matches!(c as u32,
            0x4E00..=0x9FFF     // CJK Unified Ideographs
            | 0x3400..=0x4DBF   // Extension A
            | 0xF900..=0xFAFF   // Compatibility Ideographs
        )
    })
}

/// Strips the wrappers models add despite being told not to: code fences,
/// surrounding quotes, a leading "提交说明：" label, and any preamble before the
/// first line that looks like a Conventional Commits header.
fn clean_commit_message(raw: &str) -> String {
    let mut text = raw.trim().to_string();

    // Remove a fenced block, keeping only its contents.
    if text.starts_with("```") {
        let body: Vec<&str> = text.lines().skip(1).collect();
        text = body.join("\n");
        if let Some(index) = text.rfind("```") {
            text.truncate(index);
        }
        text = text.trim().to_string();
    }

    for prefix in [
        "提交说明：",
        "提交信息：",
        "Commit message:",
        "commit message:",
        "提交说明:",
    ] {
        if let Some(rest) = text.strip_prefix(prefix) {
            text = rest.trim().to_string();
        }
    }

    // Drop any preamble: the real message starts at the first line that begins
    // with a known Conventional Commits type.
    const TYPES: &[&str] = &[
        "feat", "fix", "docs", "style", "refactor", "perf", "test", "build", "ci", "chore",
        "revert",
    ];
    let lines: Vec<&str> = text.lines().collect();
    if let Some(start) = lines.iter().position(|line| {
        let head = line.trim_start();
        TYPES.iter().any(|t| {
            head.strip_prefix(t)
                .map(|rest| rest.starts_with(':') || rest.starts_with('('))
                .unwrap_or(false)
        })
    }) {
        if start > 0 {
            text = lines[start..].join("\n");
        }
    }

    // Collapse runs of blank lines and trim trailing whitespace per line.
    let cleaned: Vec<String> = text
        .lines()
        .map(|line| line.trim_end().to_string())
        .collect();
    let mut out: Vec<String> = Vec::new();
    for line in cleaned {
        if line.is_empty() && out.last().map(|l| l.is_empty()).unwrap_or(true) {
            continue;
        }
        out.push(line);
    }

    out.join("\n")
        .trim_matches('"')
        .trim_matches('“')
        .trim_matches('”')
        .trim()
        .to_string()
}

/// Signals an in-flight AI request to stop. The stream then ends with
/// `AI_CANCELLED` instead of a partial result.
#[tauri::command]
pub fn ai_cancel(state: State<'_, AppState>, request_id: String) -> AppResult<()> {
    let cancels = state.ai_cancels.lock().unwrap();
    match cancels.get(&request_id) {
        Some(flag) => {
            flag.store(true, Ordering::Relaxed);
            Ok(())
        }
        // Already finished: cancelling is a no-op, not an error.
        None => Ok(()),
    }
}
