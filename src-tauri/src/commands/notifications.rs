//! Notifications of the account (case 536, owner 05.12.2026): the bell next to Settings.
//!
//! The list is built by the accounts server (`webapp/notifications.py`): a new app release, a new
//! review of a vessel the seafarer served on, and whatever is added there later. The app only reads
//! it and tells the server when the list has been opened; the last list is kept by the page, so the
//! bell still shows it without a network.

use serde_json::{json, Value};
use tauri::State;

use crate::commands::plugin_reviews::{run, session_token, Call};
use crate::AppState;

/// `{items: [{id, kind, at, ...}], unread, seen_at}`; `sign_in` without a signed-in account.
#[tauri::command]
pub async fn notifications_list(state: State<'_, AppState>) -> Result<Value, String> {
    let token = session_token(&state).ok_or_else(|| "sign_in".to_string())?;
    run("/api/app/notifications".to_string(), Call::Get, Some(token)).await
}

/// The list has been opened: everything up to now is read. Answers like `notifications_list`.
#[tauri::command]
pub async fn notifications_seen(state: State<'_, AppState>) -> Result<Value, String> {
    let token = session_token(&state).ok_or_else(|| "sign_in".to_string())?;
    run(
        "/api/app/notifications/seen".to_string(),
        Call::Post(json!({})),
        Some(token),
    )
    .await
}

/// Case 579: the mark of a vessel review this account sent. The accounts server keeps it so that the
/// bell on every device of the account leaves that one review out - and nobody else's.
#[tauri::command]
pub async fn notifications_own_review(
    state: State<'_, AppState>,
    mark: String,
) -> Result<Value, String> {
    let token = session_token(&state).ok_or_else(|| "sign_in".to_string())?;
    run(
        "/api/app/notifications/own-review".to_string(),
        Call::Post(json!({ "mark": mark })),
        Some(token),
    )
    .await
}
