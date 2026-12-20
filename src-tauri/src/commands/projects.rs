//! Skipi Projects (case 916, owner 20.12.2026, answer 131-card): the approved projects the accounts server addresses
//! to this seafarer. The company named the ranks and the vessel types; the server matched them with the profile, the
//! sea service and the preferences (`webapp/company_projects.py`). The app only asks; the page shows the cards.

use serde_json::Value;
use tauri::State;

use crate::commands::plugin_reviews::{run, session_token, Call};
use crate::AppState;

const PATH: &str = "/api/app/projects";

/// `{projects: [{id, name, website, category, tags, summary}]}`; `sign_in` without a signed-in account.
#[tauri::command]
pub async fn projects_for_me(state: State<'_, AppState>) -> Result<Value, String> {
    let token = session_token(&state).ok_or_else(|| "sign_in".to_string())?;
    run(PATH.to_string(), Call::Get, Some(token)).await
}
