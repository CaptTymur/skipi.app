//! Seafarer profile: a download link to the documents (tasks/100, owner 13.12.2026).
//!
//! The seafarer makes a link to all documents or to a chosen set and gives it to whoever needs it; the documents
//! are downloaded as one archive without signing in to Skipi. The link works until the seafarer switches it off
//! here; it has no term. Links live on the accounts server (`webapp/document_links.py`): the address is returned
//! once, by `document_link_create`, and is not stored anywhere after that. The app only asks and sends.

use serde_json::{json, Value};
use tauri::State;

use crate::commands::plugin_reviews::{run, session_token, Call};
use crate::AppState;

const PATH: &str = "/api/app/document-links";

fn link_id_ok(id: &str) -> bool {
    !id.is_empty() && id.len() <= 80 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// `{links: [{id, scope, label, documents, active, created_at, revoked_at, opens, opened_at}]}`.
#[tauri::command]
pub async fn document_links_list(state: State<'_, AppState>) -> Result<Value, String> {
    let token = session_token(&state).ok_or_else(|| "sign_in".to_string())?;
    run(PATH.to_string(), Call::Get, Some(token)).await
}

/// `scope` is `all` or `package`; `documents` are the documents of a package. Answers `{link, url}`.
#[tauri::command]
pub async fn document_link_create(
    state: State<'_, AppState>,
    scope: String,
    label: Option<String>,
    documents: Option<Vec<String>>,
) -> Result<Value, String> {
    let token = session_token(&state).ok_or_else(|| "sign_in".to_string())?;
    let mut body = json!({ "scope": scope, "label": label.unwrap_or_default() });
    if let Some(documents) = documents {
        body["documents"] = json!(documents);
    }
    run(PATH.to_string(), Call::Post(body), Some(token)).await
}

/// Switches the link off for good. Answers `{link}`.
#[tauri::command]
pub async fn document_link_revoke(state: State<'_, AppState>, id: String) -> Result<Value, String> {
    if !link_id_ok(&id) {
        return Err("not_found".to_string());
    }
    let token = session_token(&state).ok_or_else(|| "sign_in".to_string())?;
    run(format!("{PATH}/{id}"), Call::Delete, Some(token)).await
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_link_id_cannot_leave_its_path() {
        assert!(super::link_id_ok("a1b2c3d4e5f60718"));
        for bad in ["", "../notifications", "a/b", "a?b", "a b", &"x".repeat(81)] {
            assert!(!super::link_id_ok(bad), "{bad}");
        }
    }
}
