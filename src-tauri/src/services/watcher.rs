use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{channel, Receiver};
use std::sync::Arc;
use std::time::Duration;

use notify::{Config, Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};

/// Watches the active workspace and reports filesystem changes.
///
/// This keeps the file tree in sync when the user copies files in from
/// Explorer, or when an external editor modifies a document. Events are
/// debounced so a bulk copy produces a single refresh.
pub struct WorkspaceWatcher {
    _watcher: RecommendedWatcher,
    receiver: Receiver<Vec<PathBuf>>,
    stop: Arc<AtomicBool>,
}

impl WorkspaceWatcher {
    pub fn start(root: &Path, stop: Arc<AtomicBool>) -> notify::Result<Self> {
        let (tx, rx) = channel::<Vec<PathBuf>>();
        let root = root.to_path_buf();

        let mut watcher = RecommendedWatcher::new(
            move |result: notify::Result<Event>| {
                let Ok(event) = result else { return };
                if !is_relevant(&event) {
                    return;
                }
                // Ignore our own atomic-write temp files.
                if event.paths.iter().any(|p| is_temp_file(p)) {
                    return;
                }
                let _ = tx.send(event.paths);
            },
            Config::default().with_poll_interval(Duration::from_millis(500)),
        )?;

        watcher.watch(&root, RecursiveMode::Recursive)?;

        Ok(Self {
            _watcher: watcher,
            receiver: rx,
            stop,
        })
    }

    /// Blocks until a change is observed (or the watcher is stopped), then
    /// drains queued events so a burst of writes results in one notification.
    /// Returns the changed paths, or `None` when the watcher should shut down.
    pub fn wait_for_change(&self) -> Option<Vec<PathBuf>> {
        let mut paths: Vec<PathBuf> = Vec::new();
        loop {
            if self.stop.load(Ordering::Relaxed) {
                return None;
            }
            match self.receiver.recv_timeout(Duration::from_millis(200)) {
                Ok(changed) => {
                    paths.extend(changed);
                    break;
                }
                Err(std::sync::mpsc::RecvTimeoutError::Timeout) => continue,
                Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => return None,
            }
        }
        // Debounce: keep draining for a short window.
        while let Ok(changed) = self.receiver.recv_timeout(Duration::from_millis(250)) {
            paths.extend(changed);
        }
        if self.stop.load(Ordering::Relaxed) {
            return None;
        }
        paths.sort();
        paths.dedup();
        Some(paths)
    }
}

fn is_relevant(event: &Event) -> bool {
    if !matches!(
        event.kind,
        EventKind::Create(_) | EventKind::Remove(_) | EventKind::Modify(_) | EventKind::Any
    ) {
        return false;
    }
    // Skip noisy dependency / VCS directories at the path level so large
    // monorepos do not flood the UI with refresh events.
    !event.paths.iter().any(|p| is_ignored_path(p))
}

fn is_temp_file(path: &PathBuf) -> bool {
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default();
    // Atomic writes briefly create `.gitpaper-tmp` / `.gitpaper-bak` siblings;
    // ignore both so a save does not refresh the index against a half-swapped file.
    name.contains(".gitpaper-tmp")
        || name.contains(".gitpaper-bak")
        || name.ends_with(".tmp")
        || name.ends_with(".swp")
}

fn is_ignored_path(path: &Path) -> bool {
    path.components().any(|component| {
        let name = component.as_os_str().to_string_lossy();
        matches!(
            name.as_ref(),
            "node_modules"
                | ".git"
                | "target"
                | "dist"
                | "build"
                | ".next"
                | ".venv"
                | "venv"
                | "__pycache__"
                | ".cache"
        )
    })
}
