mod commands;
mod error;
mod models;
mod services;

use std::sync::Mutex;

use tauri::{Emitter, Manager};

use services::ai::AiService;
use services::config::ConfigService;
use services::provider::ProviderApi;
use services::reminders::ReminderStore;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // Must be registered before other plugins: a second launch should
        // focus the hidden tray window instead of starting a duplicate app.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            commands::show_main_window(app);
        }))
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let data_dir = app
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| std::path::PathBuf::from("."));
            let config = ConfigService::new(data_dir)?;
            let provider = ProviderApi::new()?;
            let ai = AiService::new()?;
            let reminders = ReminderStore::new(config.data_dir().to_path_buf());

            app.manage(commands::AppState {
                config,
                provider,
                ai,
                active_workspace: Mutex::new(None),
                clone_cancel: Mutex::new(std::sync::Arc::new(std::sync::atomic::AtomicBool::new(
                    false,
                ))),
                ai_cancels: Mutex::new(std::collections::HashMap::new()),
                git_operations: Mutex::new(Vec::new()),
                git_lock: std::sync::Arc::new(Mutex::new(())),
                watcher_stop: Mutex::new(std::sync::Arc::new(std::sync::atomic::AtomicBool::new(
                    false,
                ))),
                repo_index: Mutex::new(services::index::RepoIndex::new()),
                index_generation: std::sync::atomic::AtomicU64::new(0),
                reminders: Mutex::new(reminders),
                reminder_card: Mutex::new(None),
                reminder_fire_lock: Mutex::new(()),
                picked_paths: Mutex::new(std::collections::HashMap::new()),
            });

            // The reminder loop lives in the backend so it keeps running while
            // the window is hidden in the tray.
            commands::start_reminder_loop(app.handle().clone());

            // A tray failure must not prevent the app from starting; the close
            // handler checks `tray_ready()` before hiding the window.
            let _ = commands::setup_tray(app.handle());

            Ok(())
        })
        // Closing the window must never silently discard unsaved documents.
        // The frontend saves first and then calls `app_exit`.
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                // Only the main window hides to the tray. The reminder card is
                // disposable and must close normally.
                if window.label() != "main" {
                    return;
                }
                if commands::is_app_ready() {
                    api.prevent_close();
                    // Closing means "hide" only when the user kept the tray
                    // behavior; otherwise the frontend saves and exits.
                    let hide =
                        commands::tray_ready() && commands::close_to_tray_enabled(window.app_handle());
                    let event = if hide {
                        "app-hide-requested"
                    } else {
                        "app-close-requested"
                    };
                    let _ = window.emit(event, ());
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::app_ready,
            commands::app_exit,
            commands::settings_get,
            commands::settings_save,
            commands::review_ignored_load,
            commands::review_ignored_save,
            commands::recent_workspaces_list,
            commands::recent_workspaces_remove,
            commands::auth_state,
            commands::auth_capabilities,
            commands::auth_validate,
            commands::github_login_gcm,
            commands::gcm_status,
            commands::gitee_login_token,
            commands::auth_set_active_provider,
            commands::auth_logout,
            commands::repository_list,
            commands::repository_create,
            commands::repository_branches,
            commands::workspace_open,
            commands::workspace_close,
            commands::workspace_info,
            commands::repo_index_build,
            commands::repo_index_refresh,
            commands::repo_index_status,
            commands::repo_index_search,
            commands::publish_review,
            commands::docs_health,
            commands::docs_health_fixes,
            commands::reminders_list,
            commands::reminders_refresh,
            commands::reminder_snooze,
            commands::reminder_dismiss,
            commands::reminder_restore,
            commands::reminder_card_current,
            commands::reminder_card_hide,
            commands::reminder_card_open,
            commands::reminder_card_open_center,
            commands::app_hide_to_tray,
            commands::repo_ask,
            commands::repo_ask_sources,
            commands::workspace_get_tree,
            commands::workspace_create_file,
            commands::workspace_create_folder,
            commands::workspace_rename_file,
            commands::workspace_delete_file,
            commands::workspace_save_asset,
            commands::workspace_import_asset,
            commands::workspace_delete_orphan_assets,
            commands::workspace_delete_asset_if_orphan,
            commands::workspace_move_path,
            commands::workspace_read_asset,
            commands::read_picked_file,
            commands::workspace_clone,
            commands::workspace_cancel_clone,
            commands::markdown_read,
            commands::markdown_write,
            commands::text_read,
            commands::text_write,
            commands::workspace_absolute_path,
            commands::workspace_file_mtime,
            commands::git_status,
            commands::git_commit,
            commands::git_publish,
            commands::git_push,
            commands::git_fetch,
            commands::git_pull,
            commands::git_get_branches,
            commands::git_checkout_branch,
            commands::git_create_branch,
            commands::git_diff_file,
            commands::git_commit_files,
            commands::git_commit_diff,
            commands::git_history,
            commands::git_conflict_list,
            commands::git_conflict_sides,
            commands::git_conflict_apply,
            commands::git_resolve_conflict,
            commands::git_continue_merge,
            commands::git_abort_merge,
            commands::git_discard_paths,
            commands::git_operations_list,
            commands::git_operations_clear,
            commands::reveal_in_explorer,
            commands::app_data_dir,
            commands::open_in_browser,
            commands::open_path_external,
            commands::dialog_pick_folder,
            commands::dialog_pick_file,
            commands::dialog_confirm,
            commands::ai_config,
            commands::ai_formats,
            commands::ai_profile_save,
            commands::ai_profile_delete,
            commands::ai_set_active,
            commands::ai_set_key,
            commands::ai_clear_key,
            commands::ai_list_models,
            commands::ai_test_profile,
            commands::ai_selection_stream,
            commands::ai_commit_message,
            commands::ai_cancel,
        ])
        .run(tauri::generate_context!())
        .expect("error while running GitPaper");
}
