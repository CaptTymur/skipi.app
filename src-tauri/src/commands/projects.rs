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

/// The section Skipi Projects (owner 21.12.2026): `{enabled, projects: [{id, name, website, category, tags, summary, audience,
/// company: {name, country, kind}}]}`; `enabled: false` — the account does not see the section yet.
#[tauri::command]
pub async fn projects_section(state: State<'_, AppState>) -> Result<Value, String> {
    let token = session_token(&state).ok_or_else(|| "sign_in".to_string())?;
    run(format!("{PATH}/section"), Call::Get, Some(token)).await
}

// The tools of a Company account in Skipi (owner 21.12.2026, answer company-shell = 1: «the interface inherits the Skipi
// family; web and mobile go through the same app; the difference is the set of tools»): «Projects» and «Company profile».
// The page sends the fields as typed; the accounts server checks them and answers with the whole state.
const COMPANY: &str = "/api/app/company";

/// `{profile, contact_email, projects, categories, ranks, vessels}`.
#[tauri::command]
pub async fn company_get(state: State<'_, AppState>) -> Result<Value, String> {
    let token = session_token(&state).ok_or_else(|| "sign_in".to_string())?;
    run(COMPANY.to_string(), Call::Get, Some(token)).await
}

/// The company profile; refusals `fill`, `website`, `email`, `phone`.
#[tauri::command]
pub async fn company_profile_save(state: State<'_, AppState>, body: Value) -> Result<Value, String> {
    let token = session_token(&state).ok_or_else(|| "sign_in".to_string())?;
    run(format!("{COMPANY}/profile"), Call::Post(body), Some(token)).await
}

/// A project for review; refusals `profile` (no company profile yet), `fill`, `website`, `terms`, `rate`.
#[tauri::command]
pub async fn company_project_submit(state: State<'_, AppState>, body: Value) -> Result<Value, String> {
    let token = session_token(&state).ok_or_else(|| "sign_in".to_string())?;
    run(format!("{COMPANY}/projects"), Call::Post(body), Some(token)).await
}

/// An offer in the showcase of the company's own approved project (owner 21.12.2026, answer release-company = 1): title,
/// description, a link if any, whom it is for. It is shown at once; Skipi gets a letter with «Remove». No prices, no purchase.
/// Refusals `not_found`, `not_approved`, `fill`, `link`, `rate`; the answer is the whole state, like the other tools.
#[tauri::command]
pub async fn company_offer_add(state: State<'_, AppState>, project_id: i64, body: Value) -> Result<Value, String> {
    let token = session_token(&state).ok_or_else(|| "sign_in".to_string())?;
    run(format!("{COMPANY}/projects/{project_id}/offers"), Call::Post(body), Some(token)).await
}

/// The company takes its own offer off the showcase.
#[tauri::command]
pub async fn company_offer_remove(state: State<'_, AppState>, offer_id: i64) -> Result<Value, String> {
    let token = session_token(&state).ok_or_else(|| "sign_in".to_string())?;
    run(format!("{COMPANY}/offers/{offer_id}/remove"), Call::Post(serde_json::json!({})), Some(token)).await
}
