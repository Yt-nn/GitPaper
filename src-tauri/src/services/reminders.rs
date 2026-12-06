use std::collections::HashMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};
use crate::models::{DocReminder, ReminderView};

/// Local-only state for one reminder, keyed by its stable id.
///
/// The document stays the source of truth. This file only remembers what the
/// app already did (notified / snoozed / dismissed), so editing the document
/// always wins over stale local state.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredReminderState {
    #[serde(default)]
    pub notified_at: Option<i64>,
    #[serde(default)]
    pub snoozed_until: Option<i64>,
    #[serde(default)]
    pub dismissed_at: Option<i64>,
    /// Last time the reminder was seen in a document, used to prune stale ids.
    #[serde(default)]
    pub last_seen_at: i64,
    /// Last due time observed for this identity. When the user edits
    /// `@提醒(...)`, the id stays stable but we clear notify/snooze/dismiss so
    /// the new schedule can fire again.
    #[serde(default)]
    pub last_due_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReminderStateFile {
    #[serde(default)]
    version: u32,
    #[serde(default)]
    items: HashMap<String, StoredReminderState>,
}

impl Default for ReminderStateFile {
    fn default() -> Self {
        Self {
            version: 1,
            items: HashMap::new(),
        }
    }
}

/// In-memory queue of document reminders plus their local notification state.
pub struct ReminderStore {
    base: PathBuf,
    items: Vec<ReminderView>,
    state: ReminderStateFile,
}

impl ReminderStore {
    pub fn new(base: PathBuf) -> Self {
        let state = Self::load_state(&base);
        Self {
            base,
            items: Vec::new(),
            state,
        }
    }

    pub fn list(&self) -> Vec<ReminderView> {
        self.items.clone()
    }

    pub fn get(&self, id: &str) -> Option<ReminderView> {
        self.items.iter().find(|item| item.id == id).cloned()
    }

    pub fn clear_active(&mut self) {
        self.items.clear();
    }

    /// Replaces the queue from the current Markdown index.
    ///
    /// Called after a workspace opens and after the watcher refreshes a file,
    /// so checking a task or deleting its marker removes it immediately.
    pub fn sync(&mut self, root: &Path, reminders: &[DocReminder]) -> AppResult<Vec<ReminderView>> {
        let now = chrono::Utc::now().timestamp();
        let root_str = root.to_string_lossy().to_string();

        // Identity is path + task text + occurrence — not due time — so editing
        // `@提醒(...)` keeps snooze/dismiss continuity while still re-arming.
        let mut occurrences: HashMap<(String, String), usize> = HashMap::new();
        let mut items = Vec::with_capacity(reminders.len());
        let mut changed = false;

        for reminder in reminders {
            let normalized = normalize_text(&reminder.text);
            let key = (reminder.path.clone(), normalized.clone());
            let occurrence = occurrences
                .entry(key)
                .and_modify(|count| *count += 1)
                .or_insert(0);

            let id = reminder_id(&root_str, &reminder.path, &normalized, *occurrence);
            let state = self.state.items.entry(id.clone()).or_insert_with(|| {
                changed = true;
                StoredReminderState::default()
            });

            if state.last_due_at != Some(reminder.due_at) {
                if state.last_due_at.is_some() {
                    // Schedule changed in the document: let the new time notify.
                    state.notified_at = None;
                    state.snoozed_until = None;
                    state.dismissed_at = None;
                }
                state.last_due_at = Some(reminder.due_at);
                changed = true;
            }

            // Refreshing this on every keystroke would rewrite the state file
            // constantly; once an hour is enough for pruning stale ids.
            if now - state.last_seen_at >= 3600 {
                state.last_seen_at = now;
                changed = true;
            }

            items.push(ReminderView {
                id,
                repo_root: root_str.clone(),
                path: reminder.path.clone(),
                line: reminder.line,
                text: reminder.text.clone(),
                due_at: reminder.due_at,
                due_text: reminder.due_text.clone(),
                status: status_for(state, reminder.due_at, now),
                notified_at: state.notified_at,
                snoozed_until: state.snoozed_until,
                dismissed_at: state.dismissed_at,
            });
        }

        // Drop state for reminders that have not appeared in 30 days.
        let cutoff = now - 30 * 24 * 3600;
        let before = self.state.items.len();
        self.state
            .items
            .retain(|_, state| state.last_seen_at >= cutoff);
        if self.state.items.len() != before {
            changed = true;
        }

        items.sort_by_key(|item| (item.due_at, item.path.clone(), item.line));
        self.items = items;

        if changed {
            self.save_state()?;
        }
        Ok(self.list())
    }

    /// Returns reminders that should fire now, without marking them notified.
    ///
    /// Expired snoozes are cleared here so the inbox status is accurate even if
    /// the desktop card fails to open; `mark_notified` is called only after a
    /// successful notification so a failed popup can retry on the next tick.
    pub fn pending_due(&mut self, now: i64) -> Vec<ReminderView> {
        let mut pending = Vec::new();
        let mut changed = false;

        for item in &mut self.items {
            if item.dismissed_at.is_some() {
                item.status = "dismissed".to_string();
                continue;
            }

            let mut snooze_expired = false;
            if let Some(until) = item.snoozed_until {
                if now < until {
                    item.status = "snoozed".to_string();
                    continue;
                }
                item.snoozed_until = None;
                snooze_expired = true;
                changed = true;
                if let Some(state) = self.state.items.get_mut(&item.id) {
                    state.snoozed_until = None;
                }
            }

            if item.due_at > now {
                item.status = "upcoming".to_string();
                continue;
            }

            item.status = "due".to_string();
            if snooze_expired || item.notified_at.is_none() {
                pending.push(item.clone());
            }
        }

        if changed {
            let _ = self.save_state();
        }
        pending
    }

    /// Persists that the given reminders were successfully shown to the user.
    pub fn mark_notified(&mut self, ids: &[String], now: i64) {
        if ids.is_empty() {
            return;
        }
        let mut changed = false;
        for id in ids {
            if let Some(item) = self.items.iter_mut().find(|item| item.id == *id) {
                item.notified_at = Some(now);
                item.status = "due".to_string();
            }
            if let Some(state) = self.state.items.get_mut(id) {
                state.notified_at = Some(now);
                state.last_seen_at = now;
                changed = true;
            }
        }
        if changed {
            let _ = self.save_state();
        }
    }

    /// Test / convenience helper: pending due items marked as notified in one step.
    #[cfg(test)]
    pub fn collect_due(&mut self, now: i64) -> Vec<ReminderView> {
        let pending = self.pending_due(now);
        if pending.is_empty() {
            return pending;
        }
        let ids: Vec<String> = pending.iter().map(|item| item.id.clone()).collect();
        self.mark_notified(&ids, now);
        pending
    }

    pub fn snooze(&mut self, id: &str, minutes: u32) -> AppResult<Vec<ReminderView>> {
        let now = chrono::Utc::now().timestamp();
        let minutes = minutes.clamp(1, 7 * 24 * 60);
        let state = self
            .state
            .items
            .get_mut(id)
            .ok_or_else(|| AppError::new("REMINDER_NOT_FOUND", "提醒不存在或已被删除"))?;
        state.snoozed_until = Some(now + minutes as i64 * 60);
        state.dismissed_at = None;
        state.last_seen_at = now;
        self.save_state()?;
        self.refresh_statuses(now);
        Ok(self.list())
    }

    pub fn dismiss(&mut self, id: &str) -> AppResult<Vec<ReminderView>> {
        let now = chrono::Utc::now().timestamp();
        let state = self
            .state
            .items
            .get_mut(id)
            .ok_or_else(|| AppError::new("REMINDER_NOT_FOUND", "提醒不存在或已被删除"))?;
        state.dismissed_at = Some(now);
        state.snoozed_until = None;
        state.last_seen_at = now;
        self.save_state()?;
        self.refresh_statuses(now);
        Ok(self.list())
    }

    /// Returns an ignored or snoozed reminder to the inbox.
    ///
    /// `notified_at` is intentionally kept: un-ignoring an overdue reminder
    /// should put it back in the due list without re-popping the desktop card
    /// for something the user has already seen. Editing the reminder time in
    /// the document keeps the same id but clears notify state so it can fire again.
    pub fn restore(&mut self, id: &str) -> AppResult<Vec<ReminderView>> {
        let now = chrono::Utc::now().timestamp();
        let state = self
            .state
            .items
            .get_mut(id)
            .ok_or_else(|| AppError::new("REMINDER_NOT_FOUND", "提醒不存在或已被删除"))?;
        state.dismissed_at = None;
        state.snoozed_until = None;
        state.last_seen_at = now;
        self.save_state()?;
        self.refresh_statuses(now);
        Ok(self.list())
    }

    fn refresh_statuses(&mut self, now: i64) {
        for item in &mut self.items {
            if let Some(state) = self.state.items.get(&item.id) {
                item.notified_at = state.notified_at;
                item.snoozed_until = state.snoozed_until;
                item.dismissed_at = state.dismissed_at;
                item.status = status_for(state, item.due_at, now);
            }
        }
    }

    fn load_state(base: &Path) -> ReminderStateFile {
        crate::services::config::read_json(&state_path(base)).unwrap_or_default()
    }

    fn save_state(&self) -> AppResult<()> {
        crate::services::config::write_json(&state_path(&self.base), &self.state)
    }
}

fn state_path(base: &Path) -> PathBuf {
    base.join("config").join("reminder-state.json")
}

fn status_for(state: &StoredReminderState, due_at: i64, now: i64) -> String {
    if state.dismissed_at.is_some() {
        "dismissed".to_string()
    } else if state
        .snoozed_until
        .map(|until| until > now)
        .unwrap_or(false)
    {
        "snoozed".to_string()
    } else if due_at <= now {
        "due".to_string()
    } else {
        "upcoming".to_string()
    }
}

/// Normalized text is part of the id, so whitespace edits do not reset the
/// reminder's notified / snoozed state on every keystroke.
fn normalize_text(text: &str) -> String {
    text.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

/// Stable id derived from path + task text + occurrence — not due time.
///
/// Due time is excluded so editing `@提醒(...)` does not orphan snooze/dismiss
/// state. The occurrence counter keeps duplicate task lines distinct without
/// depending on a line number that shifts when text is inserted above.
fn reminder_id(repo_root: &str, path: &str, normalized_text: &str, occurrence: usize) -> String {
    let occurrence = occurrence.to_string();

    // FNV-1a, chosen because it is stable across runs and needs no dependency.
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for part in [repo_root, path, normalized_text, occurrence.as_str()] {
        for byte in part.as_bytes() {
            hash ^= u64::from(*byte);
            hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
        }
        // Separator so `ab` + `c` and `a` + `bc` do not produce the same hash.
        hash ^= 0xff;
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    format!("rem_{hash:016x}")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_base() -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        std::env::temp_dir().join(format!("gitpaper-reminders-{}-{nanos}", std::process::id()))
    }

    fn reminder(text: &str, due_at: i64) -> DocReminder {
        DocReminder {
            path: "notes/todo.md".into(),
            line: 3,
            text: text.into(),
            due_at,
            due_text: "2026-12-05 09:00".into(),
        }
    }

    #[test]
    fn duplicate_reminders_get_distinct_stable_ids() {
        let base = temp_base();
        let mut store = ReminderStore::new(base.clone());
        let reminders = vec![reminder("交稿", 100), reminder("交稿", 100)];

        let first = store.sync(Path::new("D:/repo"), &reminders).unwrap();
        let second = store.sync(Path::new("D:/repo"), &reminders).unwrap();

        assert_eq!(first.len(), 2);
        assert_ne!(first[0].id, first[1].id);
        assert_eq!(first[0].id, second[0].id);
        assert_eq!(first[1].id, second[1].id);

        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn editing_due_time_keeps_id_but_rearms_notification() {
        let base = temp_base();
        let mut store = ReminderStore::new(base.clone());
        let now = chrono::Utc::now().timestamp();
        let first = store
            .sync(Path::new("D:/repo"), &[reminder("交稿", now - 60)])
            .unwrap();
        let id = first[0].id.clone();
        store.collect_due(now);
        store.dismiss(&id).unwrap();

        let updated = store
            .sync(Path::new("D:/repo"), &[reminder("交稿", now + 3600)])
            .unwrap();
        assert_eq!(updated[0].id, id);
        assert_eq!(updated[0].status, "upcoming");
        assert!(updated[0].dismissed_at.is_none());
        assert!(updated[0].notified_at.is_none());

        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn due_reminder_fires_once() {
        let base = temp_base();
        let mut store = ReminderStore::new(base.clone());
        let now = chrono::Utc::now().timestamp();
        store
            .sync(Path::new("D:/repo"), &[reminder("交稿", now - 60)])
            .unwrap();

        assert_eq!(store.collect_due(now).len(), 1);
        assert!(store.collect_due(now).is_empty());

        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn pending_due_can_retry_until_marked() {
        let base = temp_base();
        let mut store = ReminderStore::new(base.clone());
        let now = chrono::Utc::now().timestamp();
        store
            .sync(Path::new("D:/repo"), &[reminder("交稿", now - 60)])
            .unwrap();

        let first = store.pending_due(now);
        assert_eq!(first.len(), 1);
        // A failed popup must not consume the reminder.
        assert_eq!(store.pending_due(now).len(), 1);

        store.mark_notified(&[first[0].id.clone()], now);
        assert!(store.pending_due(now).is_empty());

        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn snooze_delays_the_next_notification() {
        let base = temp_base();
        let mut store = ReminderStore::new(base.clone());
        let now = chrono::Utc::now().timestamp();
        let list = store
            .sync(Path::new("D:/repo"), &[reminder("交稿", now - 60)])
            .unwrap();
        let id = list[0].id.clone();

        store.collect_due(now);
        store.snooze(&id, 10).unwrap();

        assert!(store.collect_due(now + 60).is_empty());
        assert_eq!(store.collect_due(now + 11 * 60).len(), 1);

        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn dismissed_reminder_never_fires() {
        let base = temp_base();
        let mut store = ReminderStore::new(base.clone());
        let now = chrono::Utc::now().timestamp();
        let list = store
            .sync(Path::new("D:/repo"), &[reminder("交稿", now - 60)])
            .unwrap();
        let id = list[0].id.clone();

        store.dismiss(&id).unwrap();
        assert!(store.collect_due(now).is_empty());

        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn dismissed_reminder_can_be_restored_without_repeating_the_popup() {
        let base = temp_base();
        let mut store = ReminderStore::new(base.clone());
        let now = chrono::Utc::now().timestamp();
        let list = store
            .sync(Path::new("D:/repo"), &[reminder("交稿", now - 60)])
            .unwrap();
        let id = list[0].id.clone();

        store.collect_due(now);
        store.dismiss(&id).unwrap();

        let restored = store.restore(&id).unwrap();
        assert_eq!(restored[0].status, "due");
        assert!(restored[0].dismissed_at.is_none());
        // The user already saw this occurrence; restoring only returns it to
        // the inbox.
        assert!(store.collect_due(now).is_empty());

        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn snoozed_reminder_can_be_restored_to_upcoming() {
        let base = temp_base();
        let mut store = ReminderStore::new(base.clone());
        let now = chrono::Utc::now().timestamp();
        let list = store
            .sync(Path::new("D:/repo"), &[reminder("交稿", now + 3600)])
            .unwrap();
        let id = list[0].id.clone();

        let snoozed = store.snooze(&id, 10).unwrap();
        assert_eq!(snoozed[0].status, "snoozed");

        let restored = store.restore(&id).unwrap();
        assert_eq!(restored[0].status, "upcoming");
        assert!(restored[0].snoozed_until.is_none());

        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn parsed_document_reaches_the_queue() {
        let base = temp_base();
        let mut store = ReminderStore::new(base.clone());
        let doc = crate::services::index::parse_document(
            "notes/todo.md".into(),
            "- [ ] 交稿 @提醒(2026-12-05 09:00)\n- [x] 已完成 @提醒(2026-12-04 09:00)\n".into(),
            0,
            0,
        );
        assert_eq!(doc.reminders.len(), 1);

        let list = store.sync(Path::new("D:/repo"), &doc.reminders).unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].path, "notes/todo.md");
        assert_eq!(list[0].text, "交稿");

        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn removing_the_task_clears_the_queue() {
        let base = temp_base();
        let mut store = ReminderStore::new(base.clone());
        let now = chrono::Utc::now().timestamp();
        store
            .sync(Path::new("D:/repo"), &[reminder("交稿", now + 3600)])
            .unwrap();
        assert_eq!(store.list().len(), 1);

        store.sync(Path::new("D:/repo"), &[]).unwrap();
        assert!(store.list().is_empty());

        let _ = std::fs::remove_dir_all(base);
    }
}
