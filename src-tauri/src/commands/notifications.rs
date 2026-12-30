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

/// Kinds added after the first releases are sent only to a page that names them (case 339): an older
/// page does not draw the row, yet would count it in the bell.
const KINDS: &str = "?kinds=vessel_added,document_access,shortlisted,vessel_notice,vessel_check,checkin_removed";

/// `{items: [{id, kind, at, ...}], unread, seen_at}`; `sign_in` without a signed-in account.
#[tauri::command]
pub async fn notifications_list(state: State<'_, AppState>) -> Result<Value, String> {
    let token = session_token(&state).ok_or_else(|| "sign_in".to_string())?;
    run(format!("/api/app/notifications{KINDS}"), Call::Get, Some(token)).await
}

/// The list has been opened: everything up to now is read. Answers like `notifications_list`.
#[tauri::command]
pub async fn notifications_seen(state: State<'_, AppState>) -> Result<Value, String> {
    let token = session_token(&state).ok_or_else(|| "sign_in".to_string())?;
    run(
        format!("/api/app/notifications/seen{KINDS}"),
        Call::Post(json!({})),
        Some(token),
    )
    .await
}

/// agents-cases #9 (owner 15.12.2026): the introduction of the first sign-in was shown (gone through or skipped) — the
/// accounts server stops offering it to this account on every device. `{intro: false}`.
#[tauri::command]
pub async fn intro_seen(state: State<'_, AppState>) -> Result<Value, String> {
    let token = session_token(&state).ok_or_else(|| "sign_in".to_string())?;
    run("/api/app/intro/seen".to_string(), Call::Post(json!({})), Some(token)).await
}

/// tasks/084 (owner 10.12.2026): who asked this seafarer for access to his documents and to whom it is open.
/// `{items: [{crewing_id, crewing_name, state, requested_at, decided_at}]}`.
#[tauri::command]
pub async fn document_access_list(state: State<'_, AppState>) -> Result<Value, String> {
    let token = session_token(&state).ok_or_else(|| "sign_in".to_string())?;
    run("/api/app/document-access".to_string(), Call::Get, Some(token)).await
}

/// The seafarer's own answer to an agency: allow, decline, or close an access he gave. `{state}`.
#[tauri::command]
pub async fn document_access_answer(
    state: State<'_, AppState>,
    crewing_id: String,
    allow: bool,
) -> Result<Value, String> {
    let token = session_token(&state).ok_or_else(|| "sign_in".to_string())?;
    run(
        "/api/app/document-access/answer".to_string(),
        Call::Post(json!({ "crewing_id": crewing_id, "allow": allow })),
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

/// Case 315 (owner 09.12.2026: «один аккаунт может иметь только один активный отзыв о судне»), case 505: a vessel review
/// goes through the account, as from the web - the accounts server gives it the account's review key (one author on every
/// phone and on the web), keeps its receipt (the rating counts in the trust level) and forwards it. `{ok, feed_mark}`;
/// `not_synced` when the record has not reached the server yet - the page then sends it straight to the base as before.
#[tauri::command]
pub async fn vessel_review_via_account(
    state: State<'_, AppState>,
    review: Value,
    entry: Value,
) -> Result<Value, String> {
    let token = session_token(&state).ok_or_else(|| "sign_in".to_string())?;
    run(
        "/api/app/reviews".to_string(),
        Call::Post(json!({ "review": review, "entry": entry })),
        Some(token),
    )
    .await
}

/// tasks/105 (owner 14.12.2026: «в пункте настроек будут способы подключить и переподключить коннекторы»; case 742):
/// Settings → AI assistants. Which AI assistants this account connected to Skipi, read or read-and-act, when last used.
/// `{email, connector_url, available, items: [{id, service, name, access, connected_at, last_used_at}]}`.
#[tauri::command]
pub async fn ai_connections_list(state: State<'_, AppState>) -> Result<Value, String> {
    let token = session_token(&state).ok_or_else(|| "sign_in".to_string())?;
    run("/api/app/ai-connections".to_string(), Call::Get, Some(token)).await
}

/// Disconnect one assistant: its key stops working at once. Answers like `ai_connections_list`. The app's own key is
/// not an assistant and the server refuses it here (`not_found`).
#[tauri::command]
pub async fn ai_connection_revoke(state: State<'_, AppState>, id: u64) -> Result<Value, String> {
    let token = session_token(&state).ok_or_else(|| "sign_in".to_string())?;
    run(
        format!("/api/app/ai-connections/{}/revoke", id),
        Call::Post(json!({})),
        Some(token),
    )
    .await
}
