//! The Academy modules («My courses», «Course author») in the phone app.
//!
//! Owner, 06.12.2026 (tasks/065, tasks/066): «когда мы выложим следующий релиз, в их
//! приложениях уже появятся модули»; «Академия открывается как модуль, так же как
//! открываются остальные модули»; «тебе не надо второй раз входить».
//!
//! The module is the academy's own page in a frame. In the app that frame has no Skipi web
//! session and keeps no cookies, so the app asks the accounts server (`webapp/academy.py`)
//! with its own session: what the academy knows of the account, and a one-time sign-in
//! code of the site `academy` (60 seconds, single use) that the page in the frame trades
//! with the academy for its own session. The account token never reaches the frame.

use serde_json::{json, Value};
use tauri::State;

use crate::commands::plugin_reviews::{run, session_token, Call};
use crate::AppState;

const BASE: &str = "/api/app/academy";

fn token_or_err(state: &State<'_, AppState>) -> Result<String, String> {
    session_token(state).ok_or_else(|| "sign_in".to_string())
}

/// `{available, author: none | registered | active | suspended, courses: [{key, title}]}`.
#[tauri::command]
pub async fn academy_status(state: State<'_, AppState>) -> Result<Value, String> {
    let token = token_or_err(&state)?;
    run(format!("{}/status", BASE), Call::Get, Some(token)).await
}

/// `{code}` — a one-time sign-in code for the academy page in the frame.
#[tauri::command]
pub async fn academy_code(state: State<'_, AppState>) -> Result<Value, String> {
    let token = token_or_err(&state)?;
    run(format!("{}/code", BASE), Call::Post(json!({})), Some(token)).await
}
