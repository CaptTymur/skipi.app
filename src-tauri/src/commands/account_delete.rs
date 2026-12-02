//! Account deletion from INSIDE the app — App Store Guideline 5.1.1(v).
//!
//! An app that lets a user create an account must let the same user delete it
//! without leaving the app. Skipi Seafarer has a Register door on its first
//! screen, so the requirement applies to the shipping build. The whole path is
//! native: Settings → Account → Delete → confirm with the account password.
//! Nothing here opens a browser, and nothing here is a link — a reviewer who
//! is handed a URL reports «the account cannot be deleted in the app».
//!
//! Server contract (assistant.skipi.app, same host and same bearer token as
//! `/api/app/login`; checks run in this order: token → password present →
//! rate-limit → password → delete):
//!
//! ```text
//! POST /api/app/account/delete
//! Authorization: Bearer <token from /api/app/login>
//! {"password": "<the user's current password>"}
//!
//! 200 {"deleted": true, "completes_at": null}   completes_at may be null
//! 400 {"error": "bad_request"}                  no password sent
//! 401 {"error": "invalid_token"}                unknown/revoked/foreign token
//!                                               (a repeat call after deletion
//!                                               lands here too)
//! 403 {"error": "invalid_password"}
//! 429 {"error": "too_many_attempts"}            5 per account / 20 per IP, 900s
//! ```
//!
//! WHAT THIS COMMAND DOES NOT DO — and it is a contract, not an oversight:
//! it never touches the local vault DATA or any document file on the device.
//! Deleting the Skipi account and wiping the phone are different acts; the
//! user is told so on the confirmation screen in words, and the drill
//! DEL2 (`tests/bundled_plugin_isolation_harness.mjs`) fails this build if a
//! file-removal / vault-closing call ever appears in this file. The only
//! local write on success is clearing the three login keys (token, email,
//! login time) — the token is dead server-side the instant the account is
//! gone, and leaving it behind would keep the shell unlocked against an
//! account that no longer exists. That is session state, not user data, and
//! is exactly what `app_logout` already clears.
//!
//! Timing: the response may carry `completes_at`. When the server does not
//! name a moment (null/absent), the app promises no deadline of its own —
//! rule (324). The value is passed to the UI untouched.

use serde_json::{json, Value};
use tauri::State;

use crate::commands::account_sync::assistant_api_base;
use crate::commands::app_login::stored_user_token;
use crate::AppState;

/// The three vault_info keys that make up a signed-in session. Cleared on a
/// successful deletion — the same keys `app_logout` clears, and nothing else.
const SESSION_KEYS: [&str; 3] = [
    crate::commands::app_login::USER_TOKEN_KEY,
    crate::commands::app_login::USER_EMAIL_KEY,
    crate::commands::app_login::USER_LOGIN_AT_KEY,
];

fn delete_url(base: &str) -> String {
    format!("{}/api/app/account/delete", base.trim_end_matches('/'))
}

/// Blocking HTTP client with the login-family timeouts. A local copy on
/// purpose: `app_login::http_client` and `account_sync::http_client` are both
/// private to their modules, and the gate route authorised for this change
/// (`mobile-189-native`) does not include either file, so widening one of them
/// is not available here. Same 15s/4s budget, same rule — build and use it
/// only inside `spawn_blocking`: a `reqwest::blocking` client on the async
/// runtime blocks or panics (bug class №140/№162).
fn http_client() -> Result<reqwest::blocking::Client, String> {
    reqwest::blocking::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(15))
        .connect_timeout(std::time::Duration::from_secs(4))
        .build()
        .map_err(|e| e.to_string())
}

/// Every documented status code gets ONE honest bilingual sentence (EN then
/// RU) the user can act on. Two of them say, in as many words, that the
/// account is still there — a failed deletion that reads like a success is
/// worse than an error.
pub(crate) fn delete_error_message(status: u16, body: &str) -> String {
    match status {
        400 => "Enter your current password to confirm deletion.\n\
                Введите текущий пароль, чтобы подтвердить удаление."
            .to_string(),
        401 => "Your sign-in has expired or was revoked. Sign in again, then repeat the deletion.\n\
                Вход истёк или был отозван. Войдите заново и повторите удаление."
            .to_string(),
        403 => "Wrong password — the account was NOT deleted. Check the password you use to sign in to Skipi.\n\
                Неверный пароль — аккаунт НЕ удалён. Проверьте пароль, которым вы входите в Skipi."
            .to_string(),
        429 => "Too many attempts — the account was NOT deleted. Wait 15 minutes and try again.\n\
                Слишком много попыток — аккаунт НЕ удалён. Подождите 15 минут и попробуйте снова."
            .to_string(),
        _ => format!(
            "assistant.skipi.app returned {status} — the account was NOT deleted. \
             Try again later.\nassistant.skipi.app ответил {status} — аккаунт НЕ удалён. \
             Попробуйте позже.{}",
            if body.trim().is_empty() {
                String::new()
            } else {
                format!("\n{}", body.trim())
            }
        ),
    }
}

/// POST the deletion. Returns the parsed success payload: `deleted` plus the
/// server's own `completes_at` (kept as-is, including `null`).
fn post_account_delete(
    base: &str,
    client: &reqwest::blocking::Client,
    token: &str,
    password: &str,
) -> Result<Value, String> {
    let resp = client
        .post(delete_url(base))
        .bearer_auth(token)
        .json(&json!({ "password": password }))
        .send()
        .map_err(|e| format!("assistant.skipi.app network: {e}"))?;
    let status = resp.status();
    let body = resp.text().unwrap_or_default();
    if !status.is_success() {
        return Err(delete_error_message(status.as_u16(), &body));
    }
    Ok(parse_delete_ok(&body)?)
}

/// A 2xx is only a deletion when the body says so. A body that parses but
/// does not claim `deleted: true` is treated as a failure — the user must
/// never be told the account is gone on the strength of a status code alone.
pub(crate) fn parse_delete_ok(body: &str) -> Result<Value, String> {
    let parsed: Value = serde_json::from_str(body)
        .map_err(|e| format!("assistant.skipi.app sent an unreadable answer: {e}"))?;
    if parsed.get("deleted").and_then(|d| d.as_bool()) != Some(true) {
        return Err(
            "assistant.skipi.app did not confirm the deletion — the account may still exist.\n\
             assistant.skipi.app не подтвердил удаление — аккаунт может быть на месте."
                .to_string(),
        );
    }
    // `completes_at` is the server's word, never ours: absent or null means
    // the app names no deadline at all (rule (324)).
    let completes_at = parsed.get("completes_at").cloned().unwrap_or(Value::Null);
    Ok(json!({ "deleted": true, "completes_at": completes_at }))
}

/// Clear the local session ONLY when the server actually deleted the account.
///
/// This exists as a function, not as two statements in the right order, because
/// the order IS the invariant and line order is what an edit silently inverts.
/// Supervisor's mutation (г) of 2026-09-07 moved the clearing block above the
/// `?` on the request result: a `403 invalid_password` then signed the seafarer
/// out of an account that is still there — he cannot get back in without the
/// password he just got wrong, and the app told him nothing was deleted while
/// behaving as if it had been. Every test in the repo stayed green, because the
/// «a failure does not sign you out» invariant was only ever asserted on the JS
/// half (DEL5, through a stubbed `invoke`); the Rust half had no coverage at all.
/// It does now: `a_failed_deletion_never_clears_the_local_session` below drives
/// this function with an `Err` and fails the build if `clear` is ever reached.
fn finish_deletion<F>(outcome: Result<Value, String>, clear: F) -> Result<Value, String>
where
    F: FnOnce() -> Result<(), String>,
{
    // `?` first, and nothing before it: a failed deletion leaves the session alone.
    let deleted = outcome?;
    clear()?;
    Ok(deleted)
}

// ── Tauri command ────────────────────────────────────────────────────────

/// The session token of the signed-in account: from the open vault, or from a
/// login parked before the first vault exists (№162b). The vault lock is held
/// only for the read and is released before any network call.
fn session_token(state: &State<'_, AppState>) -> Option<String> {
    let lock = state.conn.lock().unwrap_or_else(|e| e.into_inner());
    match lock.as_ref() {
        Some(conn) => stored_user_token(conn),
        None => state
            .login_pending
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .as_ref()
            .map(|p| p.token.clone()),
    }
}

/// The account is gone; the token it belonged to is dead. Clear the session so
/// the app cannot keep pretending to be signed in. Vault DATA untouched. The
/// ONLY place in this file that writes the session keys — both deletion paths
/// (password, provider confirmation) reach it through `finish_deletion`.
fn clear_session(state: &State<'_, AppState>, epoch: u64) -> Result<(), String> {
    let lock = state.conn.lock().unwrap_or_else(|e| e.into_inner());
    if state.sync_epoch.load(std::sync::atomic::Ordering::SeqCst) != epoch { return Ok(()); }
    crate::commands::account_sync::vault_sync::invalidate(state);
    if let Some(conn) = lock.as_ref() {
        for key in SESSION_KEYS.iter().copied().chain(["sync_token", "sync_enabled", "sync_parent_hash"]) {
            crate::db::set_vault_info(conn, key, "").map_err(|e| e.to_string())?;
        }
    }
    *state.login_pending.lock().unwrap_or_else(|e| e.into_inner()) = None;
    Ok(())
}

/// Delete the signed-in Skipi account on the server, confirming with the
/// account password. Async for the same reason `app_login` is (№162): the
/// vault mutex is only held in short-lived scopes, never across the network
/// round-trip.
///
/// On success the local session keys are cleared so the shell falls back to
/// the login gate. The vault file, its documents and every file on disk are
/// left exactly as they were.
#[tauri::command]
pub async fn delete_account(state: State<'_, AppState>, password: String) -> Result<Value, String> {
    if password.trim().is_empty() {
        return Err(delete_error_message(400, ""));
    }
    crate::commands::account_sync::vault_sync::invalidate(&state);
    let epoch = state.sync_epoch.load(std::sync::atomic::Ordering::SeqCst);
    let token = match session_token(&state) {
        Some(t) => t,
        None => return Err(delete_error_message(401, "")),
    };
    let outcome: Result<Value, String> = tauri::async_runtime::spawn_blocking(
        move || -> Result<Value, String> {
            let client = http_client()?;
            post_account_delete(&assistant_api_base(), &client, &token, &password)
        },
    )
    .await
    .map_err(|e| format!("account delete task failed: {e}"))?;

    // Handed to finish_deletion rather than written after the `?` so that «only
    // on success» is a tested property of a function and not an accident of where
    // the lines happen to sit — see the doc comment on finish_deletion.
    finish_deletion(outcome, || clear_session(&state, epoch))
}

// ── An account with NO password (created through Google / Apple) ──────────────
//
// Such an account has nothing to type into the password field, so the password
// path above is a dead end for it. It confirms the deletion the way it signs in:
// the app asks the server for a provider address (`…/social/start`), the person
// signs in at the same provider and says «yes, delete» on the account page, and
// the app finishes the deletion with its own key (`…/social/finish`). The
// address comes from the server; this file names no web address of its own.
//
// ```text
// GET  /api/app/account/delete/options        → {"password": bool, "providers": ["google"|"apple"]}
// POST /api/app/account/delete/social/start   {"provider","label"} → {"url","handoff","claim","expires_in"}
// POST /api/app/account/delete/social/finish  {"handoff","claim"}  → {"status":"pending"} | {"deleted": true, …}
// 401 invalid_token · 404 provider_off · 409 password_required · 410 expired · 429 too_many_attempts
// ```

fn delete_api_url(base: &str, tail: &str) -> String {
    format!("{}/{}", delete_url(base), tail)
}

/// One honest bilingual sentence per answer of the provider-confirmation path.
pub(crate) fn social_delete_error_message(status: u16, body: &str) -> String {
    match status {
        404 => "This sign-in method is not linked to your account — the account was NOT deleted.\n\
                Этот способ входа не привязан к вашему аккаунту — аккаунт НЕ удалён."
            .to_string(),
        409 => "This account has a password — confirm the deletion with the password.\n\
                У этого аккаунта есть пароль — подтвердите удаление паролем."
            .to_string(),
        410 => "The confirmation expired or was not completed — the account was NOT deleted. Start again.\n\
                Подтверждение устарело или не было завершено — аккаунт НЕ удалён. Начните заново."
            .to_string(),
        _ => delete_error_message(status, body),
    }
}

/// One call of the provider-confirmation path: status and body, nothing decided here.
fn call_delete_api(
    client: &reqwest::blocking::Client,
    token: &str,
    url: String,
    body: Option<Value>,
) -> Result<(u16, String), String> {
    let request = match body {
        Some(b) => client.post(url).json(&b),
        None => client.get(url),
    };
    let resp = request
        .bearer_auth(token)
        .send()
        .map_err(|e| format!("assistant.skipi.app network: {e}"))?;
    let status = resp.status().as_u16();
    Ok((status, resp.text().unwrap_or_default()))
}

fn parse_json_ok(status: u16, body: &str) -> Result<Value, String> {
    if !(200..300).contains(&status) {
        return Err(social_delete_error_message(status, body));
    }
    serde_json::from_str(body).map_err(|e| format!("assistant.skipi.app sent an unreadable answer: {e}"))
}

/// The answer of `…/social/finish`: still waiting for the person in the browser,
/// or a deletion the server itself confirmed (same rule as the password path).
pub(crate) fn parse_social_finish(status: u16, body: &str) -> Result<Option<Value>, String> {
    let parsed = parse_json_ok(status, body)?;
    if parsed.get("status").and_then(|s| s.as_str()) == Some("pending") {
        return Ok(None);
    }
    parse_delete_ok(body).map(Some)
}

async fn delete_api(
    state: &State<'_, AppState>,
    tail: &'static str,
    body: Option<Value>,
) -> Result<(u16, String), String> {
    let token = match session_token(state) {
        Some(t) => t,
        None => return Err(delete_error_message(401, "")),
    };
    let joined = tauri::async_runtime::spawn_blocking(move || -> Result<(u16, String), String> {
        let client = http_client()?;
        call_delete_api(&client, &token, delete_api_url(&assistant_api_base(), tail), body)
    })
    .await
    .map_err(|e| format!("account delete task failed: {e}"))?;
    joined
}

/// How this account can confirm its deletion: `{"password": bool, "providers": [...]}`.
#[tauri::command]
pub async fn delete_account_options(state: State<'_, AppState>) -> Result<Value, String> {
    let (status, body) = delete_api(&state, "options", None).await?;
    parse_json_ok(status, &body)
}

/// Step 1 for an account without a password: the provider address for the browser.
#[tauri::command]
pub async fn delete_account_social_start(state: State<'_, AppState>, provider: String) -> Result<Value, String> {
    let label = format!("Skipi app ({})", std::env::consts::OS);
    let (status, body) =
        delete_api(&state, "social/start", Some(json!({"provider": provider, "label": label}))).await?;
    parse_json_ok(status, &body)
}

/// Step 2: `{"waiting": true}` until the person has confirmed in the browser; then
/// the deletion, and — only then — the local session is cleared.
#[tauri::command]
pub async fn delete_account_social_finish(
    state: State<'_, AppState>,
    handoff: String,
    claim: String,
) -> Result<Value, String> {
    crate::commands::account_sync::vault_sync::invalidate(&state);
    let epoch = state.sync_epoch.load(std::sync::atomic::Ordering::SeqCst);
    let (status, body) =
        delete_api(&state, "social/finish", Some(json!({"handoff": handoff, "claim": claim}))).await?;
    let outcome = match parse_social_finish(status, &body) {
        Ok(None) => return Ok(json!({"waiting": true})),
        Ok(Some(deleted)) => Ok(deleted),
        Err(e) => Err(e),
    };
    finish_deletion(outcome, || clear_session(&state, epoch))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_account_without_a_password_waits_then_deletes_only_on_the_servers_word() {
        assert_eq!(
            delete_api_url("https://assistant.skipi.app/", "social/finish"),
            "https://assistant.skipi.app/api/app/account/delete/social/finish"
        );
        // still waiting for the person in the browser: not a deletion, nothing to clear
        assert_eq!(parse_social_finish(200, "{\"status\": \"pending\"}").unwrap(), None);
        // the server's own word is needed, exactly as on the password path
        let done = parse_social_finish(200, "{\"deleted\": true, \"completes_at\": null}").unwrap().unwrap();
        assert_eq!(done["deleted"], true);
        assert!(parse_social_finish(200, "{\"ok\": true}").is_err());
        // every refusal says the account is still there
        for code in [404u16, 410, 429, 500] {
            let msg = parse_social_finish(code, "{\"error\":\"x\"}").unwrap_err();
            assert!(msg.contains("NOT deleted") && msg.contains("НЕ удалён"), "{code}: {msg}");
        }
        assert!(social_delete_error_message(409, "").contains("confirm the deletion with the password"));
        // an expired confirmation never clears the session
        let mut cleared = false;
        let out = finish_deletion(parse_social_finish(410, "").map(|v| v.unwrap_or(Value::Null)), || {
            cleared = true;
            Ok(())
        });
        assert!(out.is_err() && !cleared);
    }

    #[test]
    fn url_is_the_agreed_endpoint_on_whatever_base_is_configured() {
        assert_eq!(
            delete_url("https://assistant.skipi.app"),
            "https://assistant.skipi.app/api/app/account/delete"
        );
        assert_eq!(
            delete_url("https://assistant.skipi.app/"),
            "https://assistant.skipi.app/api/app/account/delete",
            "a trailing slash must not produce a double slash"
        );
    }

    #[test]
    fn every_documented_status_gets_its_own_bilingual_message() {
        for (code, en_marker, ru_marker) in [
            (400u16, "Enter your current password", "Введите текущий пароль"),
            (401, "Sign in again", "Войдите заново"),
            (403, "Wrong password", "Неверный пароль"),
            (429, "Too many attempts", "Слишком много попыток"),
        ] {
            let msg = delete_error_message(code, "{\"error\":\"x\"}");
            assert!(msg.contains(en_marker), "{code} EN: {msg}");
            assert!(msg.contains(ru_marker), "{code} RU: {msg}");
        }
        let other = delete_error_message(500, "boom");
        assert!(other.contains("500") && other.contains("NOT deleted"));
    }

    #[test]
    fn a_failed_deletion_says_the_account_is_still_there() {
        // The three codes that mean "nothing was deleted" must say so, or the
        // user closes the screen believing the account is gone.
        for code in [403u16, 429, 500] {
            let msg = delete_error_message(code, "");
            assert!(
                msg.contains("NOT deleted") && msg.contains("НЕ удалён"),
                "{code} must state the account survived: {msg}"
            );
        }
    }

    #[test]
    fn success_passes_the_servers_completes_at_through_untouched() {
        let null_case = parse_delete_ok("{\"deleted\": true, \"completes_at\": null}").unwrap();
        assert_eq!(null_case["deleted"], true);
        assert!(null_case["completes_at"].is_null(), "no server deadline → none invented");

        let dated = parse_delete_ok("{\"deleted\": true, \"completes_at\": \"2026-10-06T00:00:00Z\"}")
            .unwrap();
        assert_eq!(dated["completes_at"], "2026-10-06T00:00:00Z");

        let absent = parse_delete_ok("{\"deleted\": true}").unwrap();
        assert!(absent["completes_at"].is_null(), "absent field is null, not an error");
    }

    /// Supervisor's mutation (г), 2026-09-07: clearing the session before the
    /// server's answer is unwrapped. Green everywhere at the time — the Rust half
    /// of «a failure does not sign you out» had no test. This is that test.
    #[test]
    fn a_failed_deletion_never_clears_the_local_session() {
        for failure in [
            delete_error_message(403, ""),
            delete_error_message(429, ""),
            delete_error_message(401, ""),
            "assistant.skipi.app network: connection reset".to_string(),
        ] {
            let cleared = std::cell::Cell::new(false);
            let err = finish_deletion(Err(failure.clone()), || {
                cleared.set(true);
                Ok(())
            })
            .unwrap_err();
            assert_eq!(err, failure, "the reason must reach the user unchanged");
            assert!(
                !cleared.get(),
                "the account still exists after «{failure}» — signing the user out of it \
                 would strand him: wrong password now, and no session to retry from"
            );
        }
    }

    #[test]
    fn a_successful_deletion_clears_the_local_session_exactly_once() {
        let clears = std::cell::Cell::new(0u32);
        let out = finish_deletion(
            parse_delete_ok("{\"deleted\": true, \"completes_at\": null}"),
            || {
                clears.set(clears.get() + 1);
                Ok(())
            },
        )
        .unwrap();
        assert_eq!(out["deleted"], true);
        assert!(out["completes_at"].is_null());
        assert_eq!(clears.get(), 1, "cleared once, on success, and only then");
    }

    #[test]
    fn a_two_hundred_that_does_not_confirm_deletion_is_not_a_success() {
        for body in ["{\"deleted\": false}", "{}", "{\"deleted\": \"true\"}"] {
            let err = parse_delete_ok(body).unwrap_err();
            assert!(
                err.contains("did not confirm") && err.contains("не подтвердил"),
                "body {body} must not read as a deletion: {err}"
            );
        }
        assert!(parse_delete_ok("not json").unwrap_err().contains("unreadable"));
    }
}
