//! «Information»: the yearly survey of salaries on board by vessel type (agents-cases #7, owner 09.12.2026).
//!
//! The seafarer names the vessel type and the monthly salary on board and gets the summary of the answers of
//! seafarers on vessels of the same type; the access lasts 12 months from the last answer. The answer and the
//! summary live on the accounts server (`webapp/salary_survey.py`): without a valid answer the server does not
//! send the values at all. The app only asks and sends; the page keeps the last answer of the server.

use serde_json::{json, Value};
use tauri::State;

use crate::commands::plugin_reviews::{run, session_token, Call};
use crate::AppState;

const PATH: &str = "/api/app/salary-survey";

/// `{answer, open, summary, vessel_types, currencies}`; `sign_in` without a signed-in account.
#[tauri::command]
pub async fn salary_survey_state(state: State<'_, AppState>) -> Result<Value, String> {
    let token = session_token(&state).ok_or_else(|| "sign_in".to_string())?;
    run(PATH.to_string(), Call::Get, Some(token)).await
}

/// The answer of the account: the new one replaces the previous. Answers like `salary_survey_state`.
#[tauri::command]
pub async fn salary_survey_answer(
    state: State<'_, AppState>,
    vessel_type: String,
    amount: i64,
    currency: String,
) -> Result<Value, String> {
    let token = session_token(&state).ok_or_else(|| "sign_in".to_string())?;
    run(
        PATH.to_string(),
        Call::Put(json!({ "vessel_type": vessel_type, "amount": amount, "currency": currency })),
        Some(token),
    )
    .await
}
