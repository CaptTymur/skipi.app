//! «I have a problem» (cases 943 and 697; owner 30.12.2026, answer 152b-problem).
//!
//! The owner's word in case 943: «нам нужно внедрить подобную обратную связь что в веб что в мобильном что в
//! десктопе». The report goes straight from the app: the accounts server (`webapp/support_report.py`) puts it in
//! the mail queue to the support address, with the account's e-mail for the answer. Only a signed-in account can
//! send this way; without one the page prepares an ordinary letter instead, and this command answers `sign_in`.

use serde_json::{json, Value};
use tauri::State;

use crate::commands::plugin_reviews::{run, session_token, Call};
use crate::AppState;

/// The four kinds of the dialog; the server knows the same four.
const KINDS: [&str; 4] = ["broken", "wrong", "signin", "other"];
/// The same bounds as the server: a shorter text says nothing, a longer one is not a report.
const TEXT_MIN: usize = 10;
const TEXT_MAX: usize = 4000;
/// What the page attaches by itself, each a short single line.
const CONTEXT: [&str; 6] = ["version", "platform", "view", "screen", "lang", "role"];
const CONTEXT_MAX: usize = 120;

/// The text as it is sent: trimmed; `None` when it is too short or too long (counted in characters, as the server does).
fn report_text(text: &str) -> Option<String> {
    let text = text.trim();
    let n = text.chars().count();
    (TEXT_MIN..=TEXT_MAX).contains(&n).then(|| text.to_string())
}

/// Only the known keys, only strings, each one short line - nothing else of what the page passed leaves the device.
fn report_context(context: &Value) -> Value {
    let mut out = serde_json::Map::new();
    for key in CONTEXT {
        if let Some(value) = context.get(key).and_then(Value::as_str) {
            let line: String = value.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(CONTEXT_MAX).collect();
            if !line.is_empty() {
                out.insert(key.to_string(), json!(line));
            }
        }
    }
    Value::Object(out)
}

/// Send the report. `{ok: true}`; `sign_in` without a signed-in account, `bad_kind` / `bad_text` for a report the
/// server would refuse anyway, `too_many` after ten in a day, `offline` without a connection.
#[tauri::command]
pub async fn support_report(
    state: State<'_, AppState>,
    kind: String,
    text: String,
    context: Option<Value>,
) -> Result<Value, String> {
    let token = session_token(&state).ok_or_else(|| "sign_in".to_string())?;
    if !KINDS.contains(&kind.as_str()) {
        return Err("bad_kind".to_string());
    }
    let text = report_text(&text).ok_or_else(|| "bad_text".to_string())?;
    let context = report_context(&context.unwrap_or(Value::Null));
    run(
        "/api/app/support/report".to_string(),
        Call::Post(json!({ "kind": kind, "text": text, "context": context })),
        Some(token),
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_text_is_trimmed_and_bounded_in_characters() {
        assert_eq!(report_text("  The CV is empty.  ").as_deref(), Some("The CV is empty."));
        assert_eq!(report_text("short"), None);
        assert_eq!(report_text("          "), None);
        assert!(report_text(&"я".repeat(TEXT_MAX)).is_some());
        assert!(report_text(&"я".repeat(TEXT_MAX + 1)).is_none());
    }

    #[test]
    fn only_known_short_single_lines_are_attached() {
        let context = json!({
            "version": "0.4.237\nBcc: x@evil.test", "platform": "p".repeat(500), "view": {"a": 1}, "lang": 5,
            "role": "  ", "screen": "390x844", "token": "secret", "path": "/home/someone"
        });
        let out = report_context(&context);
        assert_eq!(out["version"], "0.4.237 Bcc: x@evil.test");
        assert_eq!(out["platform"].as_str().unwrap().len(), CONTEXT_MAX);
        assert_eq!(out["screen"], "390x844");
        assert_eq!(out.as_object().unwrap().len(), 3);
        assert_eq!(report_context(&Value::Null), json!({}));
        assert_eq!(report_context(&json!("nonsense")), json!({}));
    }

    #[test]
    fn the_four_kinds_of_the_dialog() {
        for kind in ["broken", "wrong", "signin", "other"] {
            assert!(KINDS.contains(&kind));
        }
        assert!(!KINDS.contains(&"bug"));
    }
}
