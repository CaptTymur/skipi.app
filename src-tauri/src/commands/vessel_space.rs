//! The vessel as the crew's shared space (My Vessel → `@skipi/vessel`).
//!
//! Owner, 27.11.2026 (case 265): «моряк может зачекиниться на судне. и судно становится
//! общим пространством для тех кто на нем зачекинен»; «судно будет только одно по имо
//! номеру. и один моряк будет зарегистрирован на одном судне»; «базовую функцию можно
//! сделать — доска объявлений».
//!
//! Check-ins and notices live with the Skipi account on assistant.skipi.app
//! (`webapp/vessel_space.py`); every call needs the signed-in account. The page never
//! holds the account token: these commands take it from the app's own session.

use serde_json::{json, Value};
use tauri::State;

use crate::commands::account_sync::assistant_api_base;
use crate::commands::plugin_reviews::{
    cap, run, session_token, Call, MAX_REASON_CHARS, MAX_TEXT_CHARS,
};
use crate::AppState;

const MAX_NAME_CHARS: usize = 80;

/// An IMO number: seven digits, the last one a check digit
/// (`d1*7 + d2*6 + … + d6*2`, mod 10). Anything else never reaches a URL.
fn valid_imo(imo: &str) -> bool {
    let b = imo.as_bytes();
    if b.len() != 7 || !b.iter().all(u8::is_ascii_digit) {
        return false;
    }
    let sum: u32 = b[..6]
        .iter()
        .zip((2..=7).rev())
        .map(|(d, w)| u32::from(d - b'0') * w)
        .sum();
    sum % 10 == u32::from(b[6] - b'0')
}

fn imo_or_err(imo: &str) -> Result<&str, String> {
    if valid_imo(imo) {
        Ok(imo)
    } else {
        Err("bad_imo".to_string())
    }
}

fn token_or_err(state: &State<'_, AppState>) -> Result<String, String> {
    session_token(state).ok_or_else(|| "sign_in".to_string())
}

/// `{vessel: null}` or `{vessel: {imo, name}, since, crew, notices, more}`.
#[tauri::command]
pub async fn vessel_space_me(state: State<'_, AppState>) -> Result<Value, String> {
    let token = token_or_err(&state)?;
    run("/api/app/vessel/me".to_string(), Call::Get, Some(token)).await
}

/// What is known about a vessel before checking in: `{imo, name | null, source, crew_count}`.
#[tauri::command]
pub async fn vessel_space_lookup(state: State<'_, AppState>, imo: String) -> Result<Value, String> {
    let imo = imo_or_err(&imo)?.to_string();
    let token = token_or_err(&state)?;
    run(
        format!("/api/app/vessel/lookup/{}", imo),
        Call::Get,
        Some(token),
    )
    .await
}

/// Check in on a vessel; `name` names a vessel nobody has checked in on before.
#[tauri::command]
pub async fn vessel_space_checkin(
    state: State<'_, AppState>,
    imo: String,
    name: Option<String>,
) -> Result<Value, String> {
    let imo = imo_or_err(&imo)?.to_string();
    let token = token_or_err(&state)?;
    run(
        "/api/app/vessel/checkin".to_string(),
        Call::Post(json!({ "imo": imo, "name": cap(name, MAX_NAME_CHARS) })),
        Some(token),
    )
    .await
}

#[tauri::command]
pub async fn vessel_space_leave(state: State<'_, AppState>) -> Result<Value, String> {
    let token = token_or_err(&state)?;
    run(
        "/api/app/vessel/leave".to_string(),
        Call::Post(json!({})),
        Some(token),
    )
    .await
}

/// The key of a crew member in the list: 16 hex digits. Anything else never reaches a URL.
fn valid_crew_key(key: &str) -> bool {
    key.len() == 16 && key.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// «Not on board» (the owner's assignment, agents-cases issue 24): a mark that another crew member of the same
/// vessel is not on board. The server counts: the mark of a second seafarer removes that check-in. The answer is
/// the vessel as it stands after the mark.
#[tauri::command]
pub async fn vessel_crew_absent(state: State<'_, AppState>, member: String) -> Result<Value, String> {
    let token = token_or_err(&state)?;
    if !valid_crew_key(&member) {
        return Err("not_found".to_string());
    }
    run(
        format!("/api/app/vessel/crew/{}/absent", member),
        Call::Post(json!({})),
        Some(token),
    )
    .await
}

/// A further page of the notice board: `{notices, more}`.
#[tauri::command]
pub async fn vessel_notices_list(
    state: State<'_, AppState>,
    offset: Option<u32>,
) -> Result<Value, String> {
    let token = token_or_err(&state)?;
    run(
        format!("/api/app/vessel/notices?offset={}", offset.unwrap_or(0)),
        Call::Get,
        Some(token),
    )
    .await
}

#[tauri::command]
pub async fn vessel_notice_post(state: State<'_, AppState>, text: String) -> Result<Value, String> {
    let token = token_or_err(&state)?;
    run(
        "/api/app/vessel/notices".to_string(),
        Call::Post(json!({ "text": cap(Some(text), MAX_TEXT_CHARS) })),
        Some(token),
    )
    .await
}

#[tauri::command]
pub async fn vessel_notice_delete(
    state: State<'_, AppState>,
    notice_id: u64,
) -> Result<Value, String> {
    let token = token_or_err(&state)?;
    run(
        format!("/api/app/vessel/notices/{}", notice_id),
        Call::Delete,
        Some(token),
    )
    .await
}

/// Report someone else's notice to the owner.
#[tauri::command]
pub async fn vessel_notice_report(
    state: State<'_, AppState>,
    notice_id: u64,
    reason: Option<String>,
) -> Result<Value, String> {
    let token = token_or_err(&state)?;
    run(
        format!("/api/app/vessel/notices/{}/report", notice_id),
        Call::Post(json!({ "reason": cap(reason, MAX_REASON_CHARS) })),
        Some(token),
    )
    .await
}

// ── 0.2.0 (tasks/105): cases, handover notes and files of the vessel ─────────────────────────────
//
// Owner, 14.12.2026: «кейсы, которые заводит один моряк на судне, ведёт его, и другие видят, и кейс остаётся в
// истории»; «загрузить ship particulars … не об одном файле»; «кейс может содержать файлы как приложения»; case 743 —
// a handover note with files for the next crews, the uploader anonymous to everyone, a handshake −3…+3 on every file.
// The accounts server keeps them (`webapp/vessel_materials.py`); every call needs the signed-in account.

const MAX_CASE_TEXT_CHARS: usize = 4000;
const MAX_TITLE_CHARS: usize = 120;
const MAX_SECTION_CHARS: usize = 40;
/// A file travels as base64 inside JSON; the server takes up to 11 MB of file.
const MAX_FILE_BASE64: usize = 11 * 1024 * 1024 * 4 / 3 + 8;

fn case_path(case_id: u64, tail: &str) -> String {
    format!("/api/app/vessel/cases/{}{}", case_id, tail)
}

fn file_path(file_id: u64, tail: &str) -> String {
    format!("/api/app/vessel/files/{}{}", file_id, tail)
}

/// An upload is read on the server before it answers (a PDF or a photo — by the recognition service, up to about three
/// minutes) and a download may be 11 MB over a ship's link: these two go with a long wait, the rest as usual.
fn send_long(path: String, body: Option<Value>, token: String) -> Result<Value, String> {
    let client = reqwest::blocking::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(200))
        .connect_timeout(std::time::Duration::from_secs(6))
        .build()
        .map_err(|_| "offline".to_string())?;
    let url = format!("{}{}", assistant_api_base(), path);
    let request = match body {
        Some(body) => client.post(&url).json(&body),
        None => client.get(&url),
    };
    let response = request
        .bearer_auth(token)
        .send()
        .map_err(|_| "offline".to_string())?;
    let status = response.status().as_u16();
    let body: Value = response.json().unwrap_or(Value::Null);
    match status {
        200..=299 => Ok(body),
        401 | 403 => Err("sign_in".to_string()),
        404 => Err("not_found".to_string()),
        413 => Err("file_too_large".to_string()),
        _ => Err(body
            .get("error")
            .and_then(Value::as_str)
            .unwrap_or("failed")
            .to_string()),
    }
}

async fn run_long(path: String, body: Option<Value>, token: String) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || send_long(path, body, token))
        .await
        .map_err(|_| "failed".to_string())?
}

/// `{cases: [...]}` — open cases first, then closed ones and handover notes: the vessel's history.
#[tauri::command]
pub async fn vessel_cases_list(state: State<'_, AppState>) -> Result<Value, String> {
    let token = token_or_err(&state)?;
    run("/api/app/vessel/cases".to_string(), Call::Get, Some(token)).await
}

/// `{case}` with its dated updates and their files.
#[tauri::command]
pub async fn vessel_case_get(state: State<'_, AppState>, case_id: u64) -> Result<Value, String> {
    let token = token_or_err(&state)?;
    run(case_path(case_id, ""), Call::Get, Some(token)).await
}

/// Open a case (`kind` = case) or leave a handover note (`kind` = handover). `{id, case}`.
#[tauri::command]
pub async fn vessel_case_open(
    state: State<'_, AppState>,
    kind: String,
    title: Option<String>,
    text: String,
) -> Result<Value, String> {
    let token = token_or_err(&state)?;
    let kind = if kind == "handover" { "handover" } else { "case" };
    run(
        "/api/app/vessel/cases".to_string(),
        Call::Post(json!({
            "kind": kind,
            "title": cap(title, MAX_TITLE_CHARS),
            "text": cap(Some(text), MAX_CASE_TEXT_CHARS),
        })),
        Some(token),
    )
    .await
}

/// An update of the seafarer's own case. `{case}`.
#[tauri::command]
pub async fn vessel_case_add(
    state: State<'_, AppState>,
    case_id: u64,
    text: String,
) -> Result<Value, String> {
    let token = token_or_err(&state)?;
    run(
        case_path(case_id, "/entries"),
        Call::Post(json!({ "text": cap(Some(text), MAX_CASE_TEXT_CHARS) })),
        Some(token),
    )
    .await
}

/// Close or reopen the seafarer's own case. `{case}`.
#[tauri::command]
pub async fn vessel_case_status(
    state: State<'_, AppState>,
    case_id: u64,
    status: String,
) -> Result<Value, String> {
    let token = token_or_err(&state)?;
    let status = if status == "closed" { "closed" } else { "open" };
    run(
        case_path(case_id, "/status"),
        Call::Post(json!({ "status": status })),
        Some(token),
    )
    .await
}

/// Take back one's own case on its first day.
#[tauri::command]
pub async fn vessel_case_delete(state: State<'_, AppState>, case_id: u64) -> Result<Value, String> {
    let token = token_or_err(&state)?;
    run(case_path(case_id, ""), Call::Delete, Some(token)).await
}

#[tauri::command]
pub async fn vessel_case_report(
    state: State<'_, AppState>,
    case_id: u64,
    reason: Option<String>,
) -> Result<Value, String> {
    let token = token_or_err(&state)?;
    run(
        case_path(case_id, "/report"),
        Call::Post(json!({ "reason": cap(reason, MAX_REASON_CHARS) })),
        Some(token),
    )
    .await
}

/// `{files, sections}` — the vessel's files (not those of cases), the latest revision of each.
#[tauri::command]
pub async fn vessel_files_list(state: State<'_, AppState>) -> Result<Value, String> {
    let token = token_or_err(&state)?;
    run("/api/app/vessel/files".to_string(), Call::Get, Some(token)).await
}

/// One file picked by the seafarer: `{name, title, section, docDate, dataBase64, rights, caseId?, entryId?,
/// revisionOf?}`. The page reads the file; this command only carries it to the server. `{file}`.
#[tauri::command]
pub async fn vessel_file_upload(state: State<'_, AppState>, body: Value) -> Result<Value, String> {
    let token = token_or_err(&state)?;
    let text = |key: &str, limit: usize| {
        cap(
            body.get(key).and_then(Value::as_str).map(str::to_string),
            limit,
        )
    };
    let data = body
        .get("dataBase64")
        .and_then(Value::as_str)
        .unwrap_or_default();
    if data.is_empty() {
        return Err("bad_request".to_string());
    }
    if data.len() > MAX_FILE_BASE64 {
        return Err("file_too_large".to_string());
    }
    let id = |key: &str| body.get(key).and_then(Value::as_u64);
    let mut out = json!({
        "name": text("name", 200),
        "title": text("title", MAX_TITLE_CHARS),
        "section": text("section", MAX_SECTION_CHARS),
        "doc_date": body.get("docDate").and_then(Value::as_str),
        "data_base64": data,
        "rights": body.get("rights").and_then(Value::as_bool) == Some(true),
    });
    for (from, to) in [
        ("caseId", "case_id"),
        ("entryId", "entry_id"),
        ("revisionOf", "revision_of"),
    ] {
        if let Some(value) = id(from) {
            out[to] = json!(value);
        }
    }
    run_long("/api/app/vessel/files".to_string(), Some(out), token).await
}

/// The uploader saw his surname in the file and passes it to the crew all the same. `{file}`.
#[tauri::command]
pub async fn vessel_file_publish(state: State<'_, AppState>, file_id: u64) -> Result<Value, String> {
    let token = token_or_err(&state)?;
    run(file_path(file_id, "/publish"), Call::Post(json!({})), Some(token)).await
}

/// Remove one's own file.
#[tauri::command]
pub async fn vessel_file_remove(state: State<'_, AppState>, file_id: u64) -> Result<Value, String> {
    let token = token_or_err(&state)?;
    run(file_path(file_id, ""), Call::Delete, Some(token)).await
}

// Case 928 (owner 21.12.2026): a file opened once opens again without downloading. A file never changes under its
// number — a new revision is a new file with a new number — so the number is the key, and an update is picked up by
// itself. The cache belongs to the account's vault: another account on this device does not open it from here.
fn vessel_cache(app: &tauri::AppHandle, state: &State<'_, AppState>, file_id: u64) -> Option<std::path::PathBuf> {
    use std::hash::{Hash, Hasher};
    use tauri::Manager;
    let vault = state.vault_path.lock().unwrap_or_else(|e| e.into_inner()).clone()?;
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    vault.hash(&mut hasher);
    let base = app.path().app_cache_dir().ok()?;
    Some(cache_dir_for(&base, hasher.finish(), file_id))
}

fn cache_dir_for(base: &std::path::Path, account: u64, file_id: u64) -> std::path::PathBuf {
    base.join("skipi-vessel")
        .join(format!("{account:016x}"))
        .join(file_id.to_string())
}

fn read_cached(dir: Option<&std::path::Path>, key: &str) -> Option<Value> {
    let raw = std::fs::read(dir?.join(key)).ok()?;
    serde_json::from_slice(&raw).ok()
}

fn write_cached(dir: Option<&std::path::Path>, key: &str, value: &Value) {
    if let Some(dir) = dir {
        if std::fs::create_dir_all(dir).is_ok() {
            let _ = std::fs::write(dir.join(key), value.to_string());
        }
    }
}

async fn cached_or_fetch(
    dir: Option<&std::path::Path>,
    key: &str,
    fetch: impl std::future::Future<Output = Result<Value, String>>,
) -> Result<Value, String> {
    if let Some(kept) = read_cached(dir, key) {
        return Ok(kept);
    }
    let fresh = fetch.await?;
    write_cached(dir, key, &fresh);
    Ok(fresh)
}

/// `{name, mime, data_base64}` — the file itself, named by its title; from the device's cache after the first time.
#[tauri::command]
pub async fn vessel_file_content(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    file_id: u64,
) -> Result<Value, String> {
    let token = token_or_err(&state)?;
    let dir = vessel_cache(&app, &state, file_id);
    cached_or_fetch(
        dir.as_deref(),
        "content.json",
        run_long(file_path(file_id, "/content"), None, token),
    )
    .await
}

/// `{title, section, doc_date, part, parts, text, ...}` — the text Skipi read from the file; cached like the file.
#[tauri::command]
pub async fn vessel_file_text(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    file_id: u64,
    part: Option<u32>,
) -> Result<Value, String> {
    let token = token_or_err(&state)?;
    let part = part.unwrap_or(1).max(1);
    let dir = vessel_cache(&app, &state, file_id);
    cached_or_fetch(
        dir.as_deref(),
        &format!("text-{part}.json"),
        run(file_path(file_id, &format!("/text/{part}")), Call::Get, Some(token)),
    )
    .await
}

/// The seafarer's handshake on one file: −3…+3, 0 takes it back. `{trust}`.
#[tauri::command]
pub async fn vessel_file_rate(
    state: State<'_, AppState>,
    file_id: u64,
    score: i8,
    comment: Option<String>,
) -> Result<Value, String> {
    if !(-3..=3).contains(&score) {
        return Err("bad_score".to_string());
    }
    let token = token_or_err(&state)?;
    run(
        file_path(file_id, "/rating"),
        Call::Put(json!({ "score": score, "comment": cap(comment, MAX_REASON_CHARS) })),
        Some(token),
    )
    .await
}

#[tauri::command]
pub async fn vessel_file_report(
    state: State<'_, AppState>,
    file_id: u64,
    reason: Option<String>,
) -> Result<Value, String> {
    let token = token_or_err(&state)?;
    run(
        file_path(file_id, "/report"),
        Call::Post(json!({ "reason": cap(reason, MAX_REASON_CHARS) })),
        Some(token),
    )
    .await
}

/// A name that is safe as a file name in the app's cache: the title the server gave, without path characters.
fn cache_file_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| if "\\/:*?\"<>|".contains(c) || c.is_control() { ' ' } else { c })
        .collect();
    let cleaned = cleaned
        .trim_start_matches(|c: char| c == '.' || c.is_whitespace())
        .trim_end()
        .to_string();
    if cleaned.is_empty() {
        "file".to_string()
    } else {
        cleaned.chars().take(120).collect()
    }
}

/// On a computer the file opens in the system's own program: it is fetched, written to the app's cache and handed to
/// the system. The phone apps cannot hand a file to another app yet — the page shows it there (`not_supported` here).
#[tauri::command]
pub async fn vessel_file_open(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    file_id: u64,
) -> Result<(), String> {
    use base64::Engine;
    use tauri::Manager;
    let token = token_or_err(&state)?;
    if cfg!(any(target_os = "android", target_os = "ios")) {
        return Err("not_supported".to_string());
    }
    let cached = vessel_cache(&app, &state, file_id);
    let file = cached_or_fetch(
        cached.as_deref(),
        "content.json",
        run_long(file_path(file_id, "/content"), None, token),
    )
    .await?;
    let name = cache_file_name(file.get("name").and_then(Value::as_str).unwrap_or("file"));
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(
            file.get("data_base64")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .as_bytes(),
        )
        .map_err(|_| "file_unreadable".to_string())?;
    let dir = match cached {
        Some(dir) => dir,
        None => app
            .path()
            .app_cache_dir()
            .map_err(|_| "failed".to_string())?
            .join("skipi-vessel"),
    };
    std::fs::create_dir_all(&dir).map_err(|_| "failed".to_string())?;
    let path = dir.join(name);
    std::fs::write(&path, bytes).map_err(|_| "failed".to_string())?;
    open_in_system(&path)
}

#[cfg(any(target_os = "android", target_os = "ios"))]
fn open_in_system(_path: &std::path::Path) -> Result<(), String> {
    Err("not_supported".to_string())
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn open_in_system(path: &std::path::Path) -> Result<(), String> {
    let path = path.to_string_lossy().to_string();
    #[cfg(target_os = "linux")]
    let opener = std::process::Command::new("xdg-open").arg(&path).spawn();
    #[cfg(target_os = "macos")]
    let opener = std::process::Command::new("open").arg(&path).spawn();
    #[cfg(target_os = "windows")]
    let opener = {
        use std::os::windows::process::CommandExt;
        std::process::Command::new("cmd")
            .creation_flags(0x08000000)
            .args(["/C", "start", "", &path])
            .spawn()
    };
    opener.map(|_| ()).map_err(|_| "failed".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_crew_key_is_sixteen_hex_digits_and_nothing_else() {
        assert!(valid_crew_key("0123456789abcdef"));
        for bad in ["", "0123456789abcde", "0123456789abcdef0", "0123456789ABCDEF", "../../leave/abcd", "0123456789abcde/", "0123456789abcdeg"] {
            assert!(!valid_crew_key(bad), "{bad}");
        }
    }

    #[test]
    fn a_file_is_cached_by_account_and_number_and_read_back_without_the_network() {
        let base = std::env::temp_dir().join(format!("skipi-vessel-cache-{}", std::process::id()));
        let one = cache_dir_for(&base, 7, 17);
        let other_account = cache_dir_for(&base, 8, 17);
        let new_revision = cache_dir_for(&base, 7, 18);
        assert_ne!(one, other_account);
        assert_ne!(one, new_revision);
        assert!(one.ends_with("17") && one.starts_with(base.join("skipi-vessel")));
        assert!(read_cached(Some(&one), "content.json").is_none());
        let file = json!({"name": "CAPACITY DATA.pdf", "mime": "application/pdf", "data_base64": "JVBERi0="});
        write_cached(Some(&one), "content.json", &file);
        assert_eq!(read_cached(Some(&one), "content.json"), Some(file));
        assert!(read_cached(Some(&other_account), "content.json").is_none());
        assert!(read_cached(None, "content.json").is_none());
        let fetched = tauri::async_runtime::block_on(cached_or_fetch(Some(&one), "content.json", async {
            Err::<Value, String>("the network is not asked for a cached file".to_string())
        }));
        assert!(fetched.is_ok());
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn a_cached_file_keeps_its_title_and_loses_path_characters() {
        assert_eq!(cache_file_name("Ship particulars.pdf"), "Ship particulars.pdf");
        assert_eq!(cache_file_name("../../etc/passwd"), "etc passwd");
        assert_eq!(cache_file_name("..\\x:y.xlsx"), "x y.xlsx");
        assert_eq!(cache_file_name("   "), "file");
        assert!(!cache_file_name("a/b\\c").contains(['/', '\\']));
    }

    #[test]
    fn only_an_imo_number_reaches_a_url() {
        for ok in ["9074729", "9319466", "9176187"] {
            assert!(valid_imo(ok), "{ok}");
        }
        for bad in [
            "", "9074728", "907472", "90747291", "IMO9074729", "907472９", "90747/9", "../etc", "9074 29",
        ] {
            assert!(!valid_imo(bad), "{bad}");
        }
        assert_eq!(imo_or_err("../etc"), Err("bad_imo".to_string()));
    }
}
