//! Seafarer profile ⇄ Skipi account (assistant.skipi.app, NOT api.skipi.app —
//! that host serves the public identity claim and must not be touched here).
//!
//! History: №96(б) Фаза 2 added device pairing + explicit import/export; tasks/004
//! (OWNER 2026-11-20) removed that manual transfer. The profile now travels only
//! through the one-account sync in `vault_sync` (№192/707: consent → restore,
//! background sync, conflicts), behind the app login session.
//!
//! Wire contract (byte-exact with webapp/seafarer_profile.py VAULT_KEYS): the
//! 38 long keys in `PROFILE_WIRE_KEYS` equal the app's own vault_info keys 1:1.
//! `personal_photo_path` is a machine-local file path and is NEVER synced.

use rusqlite::Connection;
use serde_json::{json, Map, Value};
use tauri::State;

use crate::db;
use crate::identity;
use crate::AppState;

/// Profile host. Separate from api::PRIMARY_API on purpose: the profile
/// endpoints do not exist on api.skipi.app and the existing api.rs fallback
/// chain must keep its behavior untouched.
pub(crate) const ASSISTANT_API: &str = "https://assistant.skipi.app";

/// The canonical 38-key wire contract, order = contract
/// (handoff №96(б) §1; source of truth webapp/seafarer_profile.py).
pub(crate) const PROFILE_WIRE_KEYS: [&str; 38] = [
    "personal_rank",
    "personal_available_from",
    "personal_surname",
    "personal_first_name",
    "personal_middle_name",
    "personal_dob",
    "personal_place_of_birth",
    "personal_nationality",
    "personal_nationality_code",
    "personal_home_address",
    "personal_phones",
    "personal_email",
    "personal_nearest_airport",
    "personal_nearest_intl_airport",
    "personal_passport_no",
    "personal_passport_issue",
    "personal_passport_expiry",
    "personal_seaman_book_no",
    "personal_seaman_book_issue",
    "personal_seaman_book_expiry",
    "personal_height_cm",
    "personal_weight_kg",
    "personal_coverall_size",
    "personal_shoe_size_eu",
    "personal_blood_type",
    "personal_marital_status",
    "personal_children_count",
    "personal_next_of_kin_name",
    "personal_next_of_kin_relation",
    "personal_next_of_kin_phone",
    "personal_visa_countries",
    "personal_min_salary",
    "personal_currency",
    "personal_languages",
    "personal_english_level",
    "preferred_vessel_types",
    "personal_ready_for_offers",
    "personal_preferred_messenger",
];

/// tasks/097: sections of the single seafarer profile (webapp/seafarer_profile.py `DEPTH_KEYS`).
/// Outside the 38-key contract: the account server shows them only to a client that says
/// `profile2` in `x-skipi-sync-fields`, and each is present in the entity only when filled.
pub(crate) const PROFILE_DEPTH_KEYS: [&str; 11] = [
    "personal_location",
    "personal_next_of_kin_address",
    "personal_status",
    "personal_summary",
    "profile_show_rank",
    "profile_avatar_kind",
    "profile_avatar_stripes",
    "profile_avatar_loop",
    "personal_language_levels",
    "shore_jobs",
    "education",
];

/// Base URL for assistant.skipi.app with a test/dev override, mirroring the
/// SKIPI_API_BASE pattern of api.rs (single base — no fallback chain here:
/// the profile lives on exactly one host).
pub(crate) fn assistant_api_base() -> String {
    #[cfg(debug_assertions)]
    {
        let candidate = std::env::var("SKIPI_ASSISTANT_API_BASE")
            .ok()
            .or_else(|| option_env!("SKIPI_SYNC_TEST_BASE").map(str::to_string));
        if let Some(base) = candidate {
            if let Ok(url) = reqwest::Url::parse(base.trim()) {
                if url.scheme() == "http"
                    && matches!(url.host_str(), Some("127.0.0.1" | "10.0.2.2"))
                    && url.port().is_some()
                    && url.username().is_empty()
                    && url.password().is_none()
                    && url.path() == "/"
                    && url.query().is_none()
                    && url.fragment().is_none()
                {
                    return base.trim().trim_end_matches('/').to_string();
                }
            }
        }
    }
    ASSISTANT_API.to_string()
}

/// Account sync is seafarer-vault-only (same gate as other seafarer cmds).
pub(crate) fn require_seafarer_vault(conn: &Connection) -> Result<(), String> {
    if db::get_vault_info_value(conn, "account_type").as_deref() != Some("seafarer") {
        return Err("Account sync is available only for seafarer vaults".to_string());
    }
    Ok(())
}

fn truthy_flag(s: &str) -> bool {
    s.eq_ignore_ascii_case("true") || s == "1" || s.eq_ignore_ascii_case("yes")
}

// Complete account-vault synchronization (№192/707) — the only path for the
// profile since tasks/004; this protocol has explicit clears and server CAS.
pub mod vault_sync {
    use super::*;
    use rusqlite::params;
    use sha2::{Digest, Sha256};
    use std::{
        collections::{BTreeMap, BTreeSet, HashMap},
        fs,
        io::Read,
        path::{Path, PathBuf},
        sync::{atomic::Ordering, Mutex, OnceLock},
    };
    use tauri::Manager;

    const MAX_BLOB: usize = 25 * 1024 * 1024;
    const MAX_JSON: usize = 35 * 1024 * 1024;
    const EXTRA_PROFILE: [&str; 8] = [
        "rank_dept_code",
        "rank_code",
        "rank_dept_free",
        "rank_free_text",
        "stcw_level",
        "vessel_category",
        "position",
        "position_custom",
    ];
    const KINDS: [&str; 5] = [
        "profile",
        "photo",
        "experience",
        "experience_file",
        "document",
    ];
    fn err(e: impl std::fmt::Display) -> String {
        e.to_string()
    }
    fn digest(bytes: &[u8]) -> String {
        hex::encode(Sha256::digest(bytes))
    }
    fn value_hash(v: &Value) -> String {
        digest(v.to_string().as_bytes())
    }
    fn uid() -> String {
        uuid::Uuid::new_v4().to_string()
    }
    pub fn edit_revision(conn: &Connection, kind: &str, id: &str) -> Result<String, String> {
        let value = match kind {
            "document" => db::get_all_docs(conn)
                .map_err(err)?
                .iter()
                .find(|d| d.id == id)
                .map(serde_json::to_value)
                .transpose()
                .map_err(err)?
                .unwrap_or(Value::Null),
            "experience" => {
                json!({"entry":db::get_work_history(conn).map_err(err)?.into_iter().find(|e|text(e,"id")==id),"files":db::get_work_files(conn,id).map_err(err)?})
            }
            "experience_file" => {
                serde_json::to_value(db::get_work_file(conn, id).map_err(err)?).map_err(err)?
            }
            "profile" | "photo" => {
                let mut m = Map::new();
                for k in PROFILE_WIRE_KEYS
                    .iter()
                    .chain(EXTRA_PROFILE.iter())
                    .chain(PROFILE_DEPTH_KEYS.iter())
                    .chain(["personal_photo_path", "sync_photo_edit_counter"].iter())
                {
                    // A value that was never written and an empty one are the same to the person;
                    // `personal_ready_for_offers` is derived by every finished sync ("false" unless
                    // switched on). Neither may read as «someone edited the profile».
                    let v = db::get_vault_info_value(conn, k).unwrap_or_default();
                    let v = if *k == "personal_ready_for_offers" {
                        (if truthy_flag(&v) { "true" } else { "false" }).to_string()
                    } else {
                        v
                    };
                    m.insert((*k).into(), Value::String(v));
                }
                Value::Object(m)
            }
            _ => return Err("Unknown edited entity".into()),
        };
        Ok(value_hash(&value))
    }
    pub fn require_edit_revision(
        conn: &Connection,
        kind: &str,
        id: &str,
        expected: Option<&Value>,
    ) -> Result<(), String> {
        if expected.is_none()
            && db::get_vault_info_value(conn, "sync_enabled").as_deref() != Some("1")
        {
            return Ok(());
        }
        if expected.and_then(Value::as_str) != Some(edit_revision(conn, kind, id)?.as_str()) {
            return Err("This item changed since you opened it. Your form is retained; reload and compare before saving.".into());
        }
        Ok(())
    }
    pub fn edit_result(conn: &Connection, kind: &str, id: &str) -> Result<Value, String> {
        Ok(json!({"sync_revision":edit_revision(conn,kind,id)?}))
    }
    pub fn photo_changed(conn: &Connection) -> Result<(), String> {
        let n = db::get_vault_info_value(conn, "sync_photo_edit_counter")
            .and_then(|s| s.parse::<u64>().ok())
            .unwrap_or(0);
        db::set_vault_info(
            conn,
            "sync_photo_edit_counter",
            &n.saturating_add(1).to_string(),
        )
        .map_err(err)
    }
    fn key(kind: &str, id: &str) -> String {
        format!("{kind}:{id}")
    }
    fn text<'a>(v: &'a Value, k: &str) -> &'a str {
        v.get(k).and_then(Value::as_str).unwrap_or("")
    }
    fn valid_id(s: &str) -> bool {
        !s.is_empty()
            && s.len() <= 80
            && s.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    }
    fn content(e: &Value) -> Value {
        json!({"deleted":e["deleted"],"data":e["data"],"blob":e["blob"]})
    }
    fn content_hash(e: &Value) -> String {
        value_hash(&content(e))
    }
    fn entity(kind: &str, id: &str, data: Value, blob: Value) -> Value {
        json!({"kind":kind,"id":id,"revision":0,"deleted":false,"data":data,"blob":blob})
    }
    fn deleted(kind: &str, id: &str) -> Value {
        json!({"kind":kind,"id":id,"revision":0,"deleted":true,"data":null,"blob":null})
    }
    // Case 222 (02.12.2026): text v2 — «Skipi is not used without this consent». Receipts issued
    // under v1 stay valid; a new consent is always given under the current text.
    const CONSENT_VERSION: &str = "seafarer-sync-2026-12-02-v2";
    const CONSENT_VERSION_V1: &str = "seafarer-sync-2026-09-15-v1";
    const CONSENT_SCOPE: &str = "profile-photo-sea-service-documents";
    fn consent_hash(version: &str, language: &str) -> Option<&'static str> {
        match (version, language) {
            (CONSENT_VERSION, "ru") => Some("51bd1314359a05a657afca736ba5abe1c8342cdee3897906ae5bff797131b3e9"),
            (CONSENT_VERSION, "en") => Some("74a987eac0c1dbc6f3399d950f04f2126f73c3106949cb1ff505cfdc8a829800"),
            (CONSENT_VERSION_V1, "ru") => Some("a23f120d81b360ca11717893e48997d56ca86c42a5e6665a241005772d87551b"),
            (CONSENT_VERSION_V1, "en") => Some("7dad3c8d6f3472b4fe8f8b712eeb722e055f1b2334c6d3b8631f067df028b1b8"),
            _ => None,
        }
    }
    fn validate_consent(notice: Option<&Value>) -> Result<&Value, String> {
        let n = notice.ok_or("Current sync and health consent is required")?;
        if text(n,"scope") != CONSENT_SCOPE
            || n["sync"] != true || n["health"] != true
            || consent_hash(text(n,"notice_version"), text(n,"language")) != Some(text(n,"notice_sha256")) {
            return Err("Current sync and health consent is required".into());
        }
        Ok(n)
    }
    fn validate_receipt(receipt: &Value, account: &str, device: &str, notice: Option<&Value>) -> Result<(),String> {
        validate_consent(Some(receipt))?;
        if !valid_id(text(receipt,"id")) || account.is_empty() || device.is_empty()
            || text(receipt,"account_id") != account || text(receipt,"device_id") != device
            || chrono::DateTime::parse_from_rfc3339(text(receipt,"accepted_at")).map(|t|t.offset().local_minus_utc()!=0).unwrap_or(true)
            || notice.is_some_and(|n| ["notice_version","notice_sha256","language","scope","sync","health"].iter().any(|key| n[*key] != receipt[*key])) {
            return Err("Invalid account consent receipt; synchronization remains off".into());
        }
        Ok(())
    }
    /// Owner 24.11: consent is given once per account, not per device. With `notice` the user has
    /// just accepted it on this device; without it the device asks to join under the account's
    /// existing consent (`consent_account`) — the server answers `current_consent_required` when
    /// the account never consented, and only then is the notice shown.
    fn grant_body(device: &str, notice: Option<&Value>) -> Value {
        match notice {
            Some(n) => json!({"device_id":device,"consent_vault":true,"consent":n,"consent_versions":[CONSENT_VERSION,CONSENT_VERSION_V1]}),
            None => json!({"device_id":device,"consent_vault":true,"consent_account":true,"consent_versions":[CONSENT_VERSION,CONSENT_VERSION_V1]}),
        }
    }
    fn has_current_consent(conn: &Connection) -> bool {
        let receipt = db::get_vault_info_value(conn,"sync_consent_receipt")
            .and_then(|s| serde_json::from_str::<Value>(&s).ok()).unwrap_or(Value::Null);
        validate_receipt(&receipt,
            &db::get_vault_info_value(conn,"sync_account_id").unwrap_or_default(),
            &db::get_vault_info_value(conn,"sync_device_id").unwrap_or_default(), None).is_ok()
    }
    fn consent_response_error(code: u16, body: &Value) -> String {
        match text(body,"error") {
            "sync_withdrawn" => "Sync consent was withdrawn. Resume it in your account before enabling this device.".into(),
            "consent_required" | "current_consent_required" => "Current sync and health consent is required. Review the notice and try again.".into(),
            _ => status_error(code),
        }
    }
    fn require_bound(conn: &Connection) -> Result<(String, String, String), String> {
        if db::get_vault_info_value(conn, "sync_enabled").as_deref() != Some("1") {
            return Err("Synchronization is disabled".into());
        }
        let a = db::get_vault_info_value(conn, "sync_account_id").unwrap_or_default();
        let t = db::get_vault_info_value(conn, "sync_token").unwrap_or_default();
        let p = super::super::app_login::stored_user_token(conn).unwrap_or_default();
        if a.is_empty() || t.is_empty() || p.is_empty() {
            return Err("Sign in to your linked account again".into());
        }
        if db::get_vault_info_value(conn, "sync_parent_hash").as_deref()
            != Some(digest(p.as_bytes()).as_str())
        {
            return Err("Account session changed. Enable synchronization again.".into());
        }
        if !has_current_consent(conn) { return Err("Current sync and health consent is required".into()); }
        Ok((a, t, p))
    }
    pub fn invalidate(state: &AppState) {
        state.sync_epoch.fetch_add(1, Ordering::SeqCst);
    }
    fn vault_uuid(conn: &Connection) -> Result<String, String> {
        if let Some(v) = db::get_vault_info_value(conn, "sync_vault_uuid") {
            if valid_id(&v) {
                return Ok(v);
            }
        }
        let v = uid();
        db::set_vault_info(conn, "sync_vault_uuid", &v).map_err(err)?;
        Ok(v)
    }
    #[derive(Clone)]
    struct Pin {
        path: PathBuf,
        vault: String,
        account: String,
        token: String,
        parent: String,
        epoch: u64,
    }
    fn pinned<T>(
        state: &AppState,
        pin: &Pin,
        f: impl FnOnce(&Connection, &Path) -> Result<T, String>,
    ) -> Result<T, String> {
        let path = state.vault_path.lock().unwrap_or_else(|e| e.into_inner());
        let conn = state.conn.lock().unwrap_or_else(|e| e.into_inner());
        let conn = conn.as_ref().ok_or("Vault closed")?;
        if path.as_ref() != Some(&pin.path)
            || state.sync_epoch.load(Ordering::SeqCst) != pin.epoch
            || db::get_vault_info_value(conn, "sync_vault_uuid").as_deref() != Some(&pin.vault)
        {
            return Err("Vault or account changed; synchronization stopped".into());
        }
        let (a, t, p) = require_bound(conn)?;
        if a != pin.account || t != pin.token || p != pin.parent {
            return Err("Account session changed; synchronization stopped".into());
        }
        f(conn, &pin.path)
    }
    fn pin(state: &AppState) -> Result<Pin, String> {
        let path = state.vault_path.lock().unwrap_or_else(|e| e.into_inner());
        let conn = state.conn.lock().unwrap_or_else(|e| e.into_inner());
        let conn = conn.as_ref().ok_or("No vault open")?;
        require_seafarer_vault(conn)?;
        let (account, token, parent) = require_bound(conn)?;
        Ok(Pin {
            path: path.as_ref().ok_or("No vault open")?.clone(),
            vault: vault_uuid(conn)?,
            account,
            token,
            parent,
            epoch: state.sync_epoch.load(Ordering::SeqCst),
        })
    }
    // Case 516: tells the account server this version knows the per-contract role keys.
    const ROLE_FIELDS_HEADER: &str = "x-skipi-sync-fields";
    fn client() -> Result<reqwest::blocking::Client, String> {
        reqwest::blocking::Client::builder()
            .timeout(std::time::Duration::from_secs(60))
            .connect_timeout(std::time::Duration::from_secs(5))
            .redirect(reqwest::redirect::Policy::none())
            .default_headers(
                [(
                    reqwest::header::HeaderName::from_static(ROLE_FIELDS_HEADER),
                    reqwest::header::HeaderValue::from_static("roles, profile2"),
                )]
                .into_iter()
                .collect(),
            )
            .build()
            .map_err(err)
    }
    fn read_response(
        mut resp: reqwest::blocking::Response,
        limit: usize,
    ) -> Result<(u16, Vec<u8>), String> {
        let status = resp.status().as_u16();
        if resp.content_length().unwrap_or(0) > limit as u64 {
            return Err("Server response exceeds supported limit".into());
        }
        let mut bytes = Vec::new();
        resp.by_ref()
            .take((limit + 1) as u64)
            .read_to_end(&mut bytes)
            .map_err(err)?;
        if bytes.len() > limit {
            return Err("Server response exceeds supported limit".into());
        }
        // Consent may be revoked between manifest and attachment download.
        // Classify only the explicit server consent errors, for JSON and blobs.
        if status == 403 {
            if let Ok(body) = serde_json::from_slice::<Value>(&bytes) {
                if ["consent_required","current_consent_required","sync_withdrawn"].contains(&text(&body,"error")) {
                    return Err(consent_response_error(status,&body));
                }
            }
        }
        Ok((status, bytes))
    }
    fn http_json(req: reqwest::blocking::RequestBuilder) -> Result<(u16, Value), String> {
        let (s, b) = read_response(
            req.send()
                .map_err(|_| "Network unavailable. Local changes are retained.")?,
            MAX_JSON,
        )?;
        let v: Value = serde_json::from_slice(&b).map_err(|_| "Invalid server response")?;
        Ok((s, v))
    }
    fn status_error(s: u16) -> String {
        match s {
            401 => "Account session expired or revoked. Sign in again.",
            403 => "Account does not permit vault synchronization.",
            413 => "File exceeds synchronization limit; local file retained.",
            503 => "Synchronization is temporarily unavailable.",
            _ => "Synchronization failed; local changes are retained.",
        }
        .into()
    }
    fn api(path: &str) -> String {
        format!("{}{}", assistant_api_base(), path)
    }
    fn endpoint(e: &Value) -> String {
        api(&format!(
            "/api/vault/sync/entities/{}/{}",
            text(e, "kind"),
            text(e, "id")
        ))
    }
    fn safe_path(root: &Path, relative: &Path) -> Result<PathBuf, String> {
        if relative.is_absolute()
            || relative
                .components()
                .any(|c| !matches!(c, std::path::Component::Normal(_)))
        {
            return Err("Unsafe local attachment path".into());
        }
        let path = root.join(relative);
        let canonical_root = root.canonicalize().map_err(err)?;
        let mut cursor = path.as_path();
        while !cursor.exists() {
            cursor = cursor.parent().ok_or("Invalid attachment path")?;
        }
        if !cursor
            .canonicalize()
            .map_err(err)?
            .starts_with(&canonical_root)
        {
            return Err("Attachment resolves outside this vault".into());
        }
        Ok(path)
    }
    fn shareable_relative(kind: &str, relative: &Path) -> bool {
        let mut parts = Vec::new();
        for component in relative.components() {
            match component {
                std::path::Component::Normal(s) => parts.push(s.to_string_lossy().to_string()),
                _ => return false,
            }
        }
        if parts.iter().any(|s| {
            matches!(
                s.as_str(),
                "_identity" | "_sync" | "_conflicts" | "_keys" | "_secrets"
            )
        }) {
            return false;
        }
        match kind {
            "photo" => parts.len() == 2 && parts[0] == "_profile",
            "experience_file" => {
                parts.len() == 3 && matches!(parts[0].as_str(), "Sea Service" | "_work_history")
            }
            "document" => parts.len() >= 2 && !parts[0].starts_with('_'),
            _ => false,
        }
    }
    /// Domain policy is checked both on the logical name and the resolved
    /// target; an inward symlink to a private sibling is still forbidden.
    pub fn shareable_path(root: &Path, kind: &str, relative: &Path) -> Result<PathBuf, String> {
        if !shareable_relative(kind, relative) {
            return Err(
                "Private or invalid attachment location; file was not read or shared".into(),
            );
        }
        let path = safe_path(root, relative)?;
        let canonical_root = root.canonicalize().map_err(err)?;
        let mut existing = path.as_path();
        let mut remaining = Vec::new();
        while !existing.exists() {
            remaining.push(
                existing
                    .file_name()
                    .ok_or("Invalid attachment path")?
                    .to_os_string(),
            );
            existing = existing.parent().ok_or("Invalid attachment parent")?;
        }
        let canonical = existing.canonicalize().map_err(err)?;
        let mut resolved = canonical
            .strip_prefix(&canonical_root)
            .map_err(|_| "Attachment points outside this vault")?
            .to_path_buf();
        for part in remaining.iter().rev() {
            resolved.push(part);
        }
        if !shareable_relative(kind, &resolved) {
            return Err(
                "Attachment resolves into private storage; file was not read or shared".into(),
            );
        }
        Ok(path)
    }
    fn mime(filename: &str) -> &'static str {
        match Path::new(filename)
            .extension()
            .and_then(|x| x.to_str())
            .unwrap_or("")
            .to_ascii_lowercase()
            .as_str()
        {
            "pdf" => "application/pdf",
            "jpg" | "jpeg" => "image/jpeg",
            "png" => "image/png",
            "webp" => "image/webp",
            "gif" => "image/gif",
            "bmp" => "image/bmp",
            "doc" => "application/msword",
            "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            "txt" => "text/plain",
            _ => "application/octet-stream",
        }
    }
    fn file_bytes(path: &Path, limit: usize) -> Result<Vec<u8>, String> {
        let meta = fs::metadata(path).map_err(|_| {
            "A registered file is missing or unavailable; synchronization is incomplete"
        })?;
        if !meta.is_file() || meta.len() > limit as u64 {
            return Err(format!(
                "File exceeds supported {} MiB limit; it remains local",
                limit / 1024 / 1024
            ));
        }
        let mut b = Vec::new();
        fs::File::open(path)
            .map_err(err)?
            .take((limit + 1) as u64)
            .read_to_end(&mut b)
            .map_err(err)?;
        if b.len() > limit {
            return Err("File grew beyond synchronization limit".into());
        }
        Ok(b)
    }
    // Case 535: one synchronization pass inventories the vault once per entity, and every inventory used
    // to read and hash every document file again while holding the database lock — so the screens that
    // read the local cache (sea service, documents) waited behind it on every launch. A file that has
    // not changed (same size, same modification and status-change time) is hashed once, and the answer
    // is kept in `_sync/blob-seen.json` (paths relative to the vault), so the next launch does not read
    // the documents again either.
    type BlobStamp = (u64, i128, i128);
    type BlobSeen = HashMap<PathBuf, (BlobStamp, Value)>;
    static BLOB_SEEN: OnceLock<Mutex<BlobSeen>> = OnceLock::new();
    // Vaults whose kept answers are loaded, and the files hashed since their vault's answers were last
    // written. The second used to be one flag for the whole process (case 1010): a pass over another
    // vault cleared it, and this vault's answers were never written.
    static BLOB_KEPT: OnceLock<Mutex<(BTreeSet<PathBuf>, BTreeSet<PathBuf>)>> = OnceLock::new();
    // How many times this thread really read a file: what the tests of the rule above count.
    thread_local! { static BLOB_READS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) }; }
    fn blob_stamp(path: &Path, limit: usize) -> Option<BlobStamp> {
        let m = fs::metadata(path).ok().filter(|m| m.is_file() && m.len() <= limit as u64)?;
        let modified = m.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?.as_nanos() as i128;
        // The status-change time moves on every write, even when the modification time is put back.
        #[cfg(unix)]
        let changed = {
            use std::os::unix::fs::MetadataExt;
            m.ctime() as i128 * 1_000_000_000 + m.ctime_nsec() as i128
        };
        #[cfg(not(unix))]
        let changed = 0;
        Some((m.len(), modified, changed))
    }
    fn blob_value(name: &str, sha256: &str, size: u64) -> Value {
        json!({"sha256":sha256,"size":size,"mime":mime(name),"filename":name})
    }
    fn blob(path: &Path, limit: usize) -> Result<Value, String> {
        let stamp = blob_stamp(path, limit);
        let seen = BLOB_SEEN.get_or_init(|| Mutex::new(HashMap::new()));
        if let Some(stamp) = stamp {
            let known = seen.lock().unwrap_or_else(|e| e.into_inner());
            if let Some((s, v)) = known.get(path) {
                if *s == stamp {
                    return Ok(v.clone());
                }
            }
        }
        let b = file_bytes(path, limit)?;
        BLOB_READS.with(|n| n.set(n.get() + 1));
        let name = path
            .file_name()
            .and_then(|s| s.to_str())
            .ok_or("Invalid attachment filename")?;
        let v = blob_value(name, &digest(&b), b.len() as u64);
        if let Some(stamp) = stamp.filter(|(len, _, _)| *len == b.len() as u64) {
            seen.lock()
                .unwrap_or_else(|e| e.into_inner())
                .insert(path.to_path_buf(), (stamp, v.clone()));
            BLOB_KEPT.get_or_init(Default::default).lock().unwrap_or_else(|e| e.into_inner()).1.insert(path.to_path_buf());
        }
        Ok(v)
    }
    fn blob_kept_file(root: &Path) -> Option<PathBuf> {
        let dir = safe_path(root, Path::new("_sync")).ok()?;
        fs::create_dir_all(&dir).ok()?;
        Some(dir.join("blob-seen.json"))
    }
    // Both are best effort: without the kept answers the files are simply read again.
    fn blob_kept_load(root: &Path) {
        {
            let mut kept = BLOB_KEPT.get_or_init(Default::default).lock().unwrap_or_else(|e| e.into_inner());
            if !kept.0.insert(root.to_path_buf()) {
                return;
            }
        }
        let rows: Map<String, Value> = match blob_kept_file(root)
            .and_then(|f| fs::read(f).ok())
            .and_then(|b| serde_json::from_slice(&b).ok())
        {
            Some(rows) => rows,
            None => return,
        };
        let mut seen = BLOB_SEEN.get_or_init(|| Mutex::new(HashMap::new())).lock().unwrap_or_else(|e| e.into_inner());
        for (rel, row) in rows {
            let path = match safe_path(root, Path::new(&rel)) {
                Ok(path) => path,
                Err(_) => continue,
            };
            let name = path.file_name().and_then(|s| s.to_str()).map(str::to_owned);
            let stamp = (
                row[0].as_u64(),
                row[1].as_str().and_then(|s| s.parse::<i128>().ok()),
                row[2].as_str().and_then(|s| s.parse::<i128>().ok()),
            );
            if let (Some(name), (Some(len), Some(modified), Some(changed)), Some(sha)) = (name, stamp, row[3].as_str()) {
                seen.entry(path).or_insert(((len, modified, changed), blob_value(&name, sha, len)));
            }
        }
    }
    fn blob_kept_save(root: &Path) {
        {
            let mut kept = BLOB_KEPT.get_or_init(Default::default).lock().unwrap_or_else(|e| e.into_inner());
            let before = kept.1.len();
            kept.1.retain(|path| !path.starts_with(root));
            if kept.1.len() == before {
                return;
            }
        }
        let mut rows = Map::new();
        {
            let seen = BLOB_SEEN.get_or_init(|| Mutex::new(HashMap::new())).lock().unwrap_or_else(|e| e.into_inner());
            for (path, ((len, modified, changed), v)) in seen.iter() {
                if let (Ok(rel), true) = (path.strip_prefix(root), path.exists()) {
                    if let Some(rel) = rel.to_str() {
                        rows.insert(rel.into(), json!([len, modified.to_string(), changed.to_string(), v["sha256"]]));
                    }
                }
            }
        }
        if let Some(file) = blob_kept_file(root) {
            let tmp = file.with_extension("tmp");
            if fs::write(&tmp, Value::Object(rows).to_string()).is_ok() {
                let _ = fs::rename(&tmp, &file);
            }
        }
    }

    // Save recoverable copies before every destructive writer, even offline.
    // Names are generated locally; source paths never become remote metadata.
    fn recovery_dir(root: &Path) -> Result<PathBuf, String> {
        let mut path = root.to_path_buf();
        for component in ["_sync", "recovery"] {
            path.push(component);
            if fs::symlink_metadata(&path)
                .map(|m| m.file_type().is_symlink())
                .unwrap_or(false)
            {
                return Err("Recovery path is a symlink; original retained".into());
            }
        }
        let path = safe_path(root, Path::new("_sync/recovery"))?;
        fs::create_dir_all(&path).map_err(err)?;
        Ok(path)
    }
    pub fn preserve_file(root: &Path, path: &Path) -> Result<(), String> {
        if !path.exists() {
            return Ok(());
        }
        let rel = path
            .strip_prefix(root)
            .map_err(|_| "Recovery source outside vault")?;
        if rel.components().any(|c|matches!(c,std::path::Component::Normal(s) if matches!(s.to_str(),Some("_identity"|"_sync"|"_conflicts"|"_keys"|"_secrets")))){return Err("Private recovery source rejected".into())}
        let path = safe_path(root, rel)?;
        let resolved = path.canonicalize().map_err(err)?;
        let canonical_root = root.canonicalize().map_err(err)?;
        if resolved.strip_prefix(canonical_root).map_err(err)?.components().any(|c|matches!(c,std::path::Component::Normal(s) if matches!(s.to_str(),Some("_identity"|"_sync"|"_conflicts"|"_keys"|"_secrets")))){return Err("Recovery source resolves to private storage".into())}
        let dir = recovery_dir(root)?;
        let target = dir.join(uid());
        fs::copy(&path, &target).map_err(err)?;
        let metadata = json!({"original_relative_path":rel.to_string_lossy(),"copy":target.file_name().unwrap().to_string_lossy()});
        fs::write(target.with_extension("json"), metadata.to_string()).map_err(err)?;
        Ok(())
    }
    pub fn preserve_tree(root: &Path, path: &Path) -> Result<(), String> {
        if !path.exists() {
            return Ok(());
        }
        if fs::symlink_metadata(path)
            .map_err(err)?
            .file_type()
            .is_symlink()
        {
            return Err("Evidence contains a symlink; deletion stopped".into());
        }
        let relative = path
            .strip_prefix(root)
            .map_err(|_| "Evidence outside vault")?;
        if path.is_dir() {
            shareable_path(root, "experience_file", &relative.join("attachment"))?;
        } else {
            shareable_path(root, "experience_file", relative)?;
        }
        if path.is_dir() {
            for child in fs::read_dir(path).map_err(err)? {
                let child = child.map_err(err)?;
                if child.file_type().map_err(err)?.is_symlink() {
                    return Err("Evidence contains a symlink; deletion stopped".into());
                }
                preserve_tree(root, &child.path())?;
            }
        } else {
            preserve_file(root, path)?;
        }
        Ok(())
    }
    pub fn preserve_doc(conn: &Connection, root: &Path, id: &str) -> Result<(), String> {
        if let Some(d) = db::get_all_docs(conn)
            .map_err(err)?
            .into_iter()
            .find(|d| d.id == id)
        {
            if let Some(f) = &d.file_name {
                preserve_file(
                    root,
                    &shareable_path(root, "document", &Path::new(&d.category).join(f))?,
                )?;
            }
            recovery_metadata(
                root,
                "document",
                id,
                &serde_json::to_value(&d).map_err(err)?,
            )?;
        }
        Ok(())
    }
    fn recovery_metadata(root: &Path, kind: &str, id: &str, v: &Value) -> Result<(), String> {
        let dir = recovery_dir(root)?;
        fs::write(
            dir.join(format!("{}.json", uid())),
            json!({"kind":kind,"id":id,"entity":v}).to_string(),
        )
        .map_err(err)
    }
    fn ledger(conn: &Connection, account: &str) -> Result<BTreeMap<String, Value>, String> {
        let mut st=conn.prepare("SELECT kind,entity_id,baseline,local_hash,queued,conflict FROM account_sync_entities WHERE account_id=?1").map_err(err)?;
        let rows = st
            .query_map([account], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, Option<String>>(4)?,
                    r.get::<_, Option<String>>(5)?,
                ))
            })
            .map_err(err)?;
        let mut out = BTreeMap::new();
        for r in rows {
            let (k, id, b, h, q, c) = r.map_err(err)?;
            out.insert(key(&k,&id),json!({"baseline":serde_json::from_str::<Value>(&b).map_err(err)?,"local_hash":h,"queued":q.map(|x|serde_json::from_str::<Value>(&x)).transpose().map_err(err)?,"conflict":c.map(|x|serde_json::from_str::<Value>(&x)).transpose().map_err(err)?}));
        }
        Ok(out)
    }
    fn write_ledger(
        conn: &Connection,
        a: &str,
        e: &Value,
        hash: &str,
        q: Option<&Value>,
        conflict: Option<&Value>,
    ) -> Result<(), String> {
        conn.execute("INSERT INTO account_sync_entities(account_id,kind,entity_id,baseline,local_hash,queued,conflict) VALUES(?1,?2,?3,?4,?5,?6,?7) ON CONFLICT(account_id,kind,entity_id) DO UPDATE SET baseline=excluded.baseline,local_hash=excluded.local_hash,queued=excluded.queued,conflict=excluded.conflict",params![a,text(e,"kind"),text(e,"id"),e.to_string(),hash,q.map(Value::to_string),conflict.map(Value::to_string)]).map_err(err)?;
        Ok(())
    }
    fn extras(mut data: Value, confirmed: Option<&Value>) -> Value {
        if data["created_at"].is_null() {
            data["created_at"] = confirmed
                .map(|e| e["data"]["created_at"].clone())
                .unwrap_or(Value::Null);
        }
        data
    }
    fn scan(
        conn: &Connection,
        root: &Path,
        account: &str,
    ) -> Result<BTreeMap<String, Value>, String> {
        blob_kept_load(root);
        let known = ledger(conn, account)?;
        let mut out = BTreeMap::new();
        let mut profile = Map::new();
        for k in PROFILE_WIRE_KEYS.iter().chain(EXTRA_PROFILE.iter()) {
            profile.insert(
                (*k).into(),
                (if *k == "personal_ready_for_offers" {
                    db::get_vault_info_value(conn, "sync_ready_preference")
                        .or_else(|| db::get_vault_info_value(conn, k))
                } else {
                    db::get_vault_info_value(conn, k)
                })
                .filter(|s| !s.is_empty())
                .map(Value::String)
                .unwrap_or(Value::Null),
            );
        }
        for k in PROFILE_DEPTH_KEYS {
            if let Some(v) = db::get_vault_info_value(conn, k).filter(|s| !s.is_empty()) {
                profile.insert(k.into(), Value::String(v));
            }
        }
        let p = entity("profile", "main", Value::Object(profile), Value::Null);
        out.insert(key("profile", "main"), p);
        if let Some(rel) =
            db::get_vault_info_value(conn, "personal_photo_path").filter(|s| !s.is_empty())
        {
            let path = shareable_path(root, "photo", Path::new(&rel))?;
            out.insert(
                key("photo", "main"),
                entity("photo", "main", json!({}), blob(&path, 5 * 1024 * 1024)?),
            );
        }
        for d in db::get_all_docs(conn).map_err(err)? {
            if !valid_id(&d.id) {
                return Err("Document has an unsupported identifier".into());
            }
            let mut data = serde_json::to_value(&d).map_err(err)?;
            for k in ["id", "file_name", "sha256", "file_size", "content_type"] {
                data.as_object_mut().unwrap().remove(k);
            }
            let k = key("document", &d.id);
            data = extras(data, known.get(&k).map(|v| &v["baseline"]));
            let b = match &d.file_name {
                Some(f) if !f.is_empty() => blob(
                    &shareable_path(root, "document", &Path::new(&d.category).join(f))?,
                    MAX_BLOB,
                )?,
                _ => Value::Null,
            };
            out.insert(k, entity("document", &d.id, data, b));
        }
        for w in db::get_work_history(conn).map_err(err)? {
            let id = text(&w, "id");
            if !valid_id(id) {
                return Err("Experience has an unsupported identifier".into());
            }
            let mut data = Map::new();
            for k in [
                "vessel_name",
                "imo",
                "vessel_type",
                "flag",
                "company",
                "position",
                "sign_on",
                "sign_off",
                "dwt",
                "teu",
                "notes",
                "created_at",
            ] {
                data.insert(k.into(), w[k].clone());
            }
            // Present only when filled: a record without roles keeps the shape it always had.
            for k in db::WORK_ROLE_KEYS.iter().chain(db::WORK_DEPTH_KEYS.iter()).copied() {
                if w[k].as_str().is_some_and(|v| !v.is_empty()) {
                    data.insert(k.into(), w[k].clone());
                }
            }
            out.insert(
                key("experience", id),
                entity("experience", id, Value::Object(data), Value::Null),
            );
            for f in db::get_work_files(conn, id).map_err(err)? {
                let fid = text(&f, "id");
                if !valid_id(fid) {
                    return Err("Evidence has an unsupported identifier".into());
                }
                let filename = text(&f, "file_name");
                let path =
                    super::super::work_history::resolve_work_file_path(root, conn, id, filename);
                let path = shareable_path(
                    root,
                    "experience_file",
                    path.strip_prefix(root).map_err(err)?,
                )?;
                let k = key("experience_file", fid);
                let data = extras(
                    json!({"entry_id":id,"kind":f["kind"],"created_at":null}),
                    known.get(&k).map(|v| &v["baseline"]),
                );
                out.insert(
                    k,
                    entity("experience_file", fid, data, blob(&path, MAX_BLOB)?),
                );
            }
        }
        for (k, e) in out.iter_mut() {
            if !e["blob"].is_null() {
                if let Some(b) = known.get(k) {
                    if e["blob"]["sha256"] == b["baseline"]["blob"]["sha256"]
                        && e["blob"]["size"] == b["baseline"]["blob"]["size"]
                    {
                        e["blob"] = b["baseline"]["blob"].clone();
                    }
                }
            }
        }
        blob_kept_save(root);
        Ok(out)
    }
    fn validate_entity(e: &Value) -> Result<(), String> {
        let kind = text(e, "kind");
        let id = text(e, "id");
        if !KINDS.contains(&kind)
            || !valid_id(id)
            || (["profile", "photo"].contains(&kind) && id != "main")
            || e["revision"].as_u64().unwrap_or(0) == 0
            || !e["deleted"].is_boolean()
        {
            return Err("Invalid sync entity".into());
        }
        if e["deleted"] == true {
            if !e["data"].is_null() || !e["blob"].is_null() {
                return Err("Invalid tombstone".into());
            }
            return Ok(());
        }
        let data = e["data"].as_object().ok_or("Invalid entity data")?;
        let fields: &[&str] = match kind {
            "profile" => &[],
            "photo" => &[],
            "experience" => &[
                "vessel_name",
                "imo",
                "vessel_type",
                "flag",
                "company",
                "position",
                "sign_on",
                "sign_off",
                "dwt",
                "teu",
                "notes",
                "created_at",
                // Case 516. A version that does not list these rejects the whole manifest, so the
                // server shows them only to a client that sends ROLE_FIELDS_HEADER.
                "technical_manager",
                "technical_manager_imo",
                "commercial_manager",
                "crewing_agency",
                // tasks/097, the same rule under the word `profile2`.
                "gt",
                "engine",
                "power_kw",
            ],
            "experience_file" => &["entry_id", "kind", "created_at"],
            _ => &[
                "category",
                "title",
                "valid_from",
                "valid_to",
                "issued_by",
                "doc_number",
                "notes",
                "field_statuses",
                "regulatory_basis",
                "template_id",
                "has_expiry",
                "is_permanent",
                "is_national",
                "visibility",
                "created_at",
            ],
        };
        for (k, v) in data {
            let allowed = if kind == "profile" {
                PROFILE_WIRE_KEYS.contains(&k.as_str())
                    || EXTRA_PROFILE.contains(&k.as_str())
                    || PROFILE_DEPTH_KEYS.contains(&k.as_str())
            } else {
                fields.contains(&k.as_str())
            };
            if !allowed {
                return Err("Unknown sync field".into());
            }
            if ["has_expiry", "is_permanent", "is_national"].contains(&k.as_str()) {
                if !v.is_boolean() {
                    return Err("Invalid document flag".into());
                }
            } else if !v.is_string() && !v.is_null() {
                return Err("Invalid sync field value".into());
            }
        }
        if e["data"].to_string().len() > 65536 {
            return Err("Entity metadata exceeds limit".into());
        }
        if kind == "document" {
            let cat = text(&e["data"], "category");
            if cat.is_empty() || !shareable_relative("document", &Path::new(cat).join("attachment"))
            {
                return Err("Unsafe document category".into());
            }
        }
        // Historical entries retain unknown IMO and empty fields; new-entry UI validation is separate.
        let b = &e["blob"];
        if kind == "photo" && !matches!(text(b, "mime"), "image/jpeg" | "image/png" | "image/webp")
        {
            return Err("Unsupported profile photo type".into());
        }
        if !b.is_null() {
            let h = text(b, "sha256");
            let f = text(b, "filename");
            if h.len() != 64
                || !h
                    .bytes()
                    .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
                || b["size"].as_u64().unwrap_or(u64::MAX)
                    > (if kind == "photo" {
                        5 * 1024 * 1024
                    } else {
                        MAX_BLOB
                    }) as u64
                || f.is_empty()
                || f.contains('/')
                || f.contains('\\')
                || f == "."
                || f == ".."
            {
                return Err("Invalid blob descriptor".into());
            }
        }
        if ["photo", "experience_file"].contains(&kind) && b.is_null() {
            return Err("Missing attachment descriptor".into());
        }
        Ok(())
    }
    fn manifest(
        client: &reqwest::blocking::Client,
        pin: &Pin,
    ) -> Result<(u64, BTreeMap<String, Value>), String> {
        let (s, v) = http_json(
            client
                .get(api("/api/vault/sync/manifest"))
                .bearer_auth(&pin.token),
        )?;
        if s != 200 {
            return Err(status_error(s));
        }
        validate_manifest(&v, &pin.account)
    }
    fn validate_manifest(
        v: &Value,
        account: &str,
    ) -> Result<(u64, BTreeMap<String, Value>), String> {
        if v["schema"] != 1 || text(v, "account_id") != account || v["complete"] != true {
            return Err("Incomplete or foreign account manifest".into());
        }
        let gen = v["generation"].as_u64().ok_or("Invalid generation")?;
        let list = v["entities"].as_array().ok_or("Missing entity inventory")?;
        let mut out = BTreeMap::new();
        for e in list {
            validate_entity(e)?;
            if out
                .insert(key(text(e, "kind"), text(e, "id")), e.clone())
                .is_some()
            {
                return Err("Duplicate entity identity".into());
            }
        }
        for e in out
            .values()
            .filter(|e| text(e, "kind") == "experience_file" && e["deleted"] == false)
        {
            let id = text(&e["data"], "entry_id");
            if !valid_id(id)
                || out
                    .get(&key("experience", id))
                    .map(|p| p["deleted"] != false)
                    .unwrap_or(true)
            {
                return Err("Evidence parent missing".into());
            }
        }
        Ok((gen, out))
    }
    fn local_file(conn: &Connection, root: &Path, e: &Value) -> Result<PathBuf, String> {
        match text(e, "kind") {
            "photo" => shareable_path(
                root,
                "photo",
                Path::new(
                    &db::get_vault_info_value(conn, "personal_photo_path")
                        .ok_or("Missing photo")?,
                ),
            ),
            "document" => {
                let d = db::get_all_docs(conn)
                    .map_err(err)?
                    .into_iter()
                    .find(|d| d.id == text(e, "id"))
                    .ok_or("Missing document")?;
                shareable_path(
                    root,
                    "document",
                    &Path::new(&d.category).join(d.file_name.ok_or("Missing attachment")?),
                )
            }
            "experience_file" => {
                let (entry, name) = db::get_work_file(conn, text(e, "id"))
                    .map_err(err)?
                    .ok_or("Missing evidence")?;
                let p =
                    super::super::work_history::resolve_work_file_path(root, conn, &entry, &name);
                shareable_path(root, "experience_file", p.strip_prefix(root).map_err(err)?)
            }
            _ => Err("Entity has no blob".into()),
        }
    }
    fn download(
        client: &reqwest::blocking::Client,
        pin: &Pin,
        e: &Value,
    ) -> Result<Option<Vec<u8>>, String> {
        download_url(client,pin,e,format!("{}/blob?revision={}",endpoint(e),e["revision"]))
    }
    fn download_url(client:&reqwest::blocking::Client,pin:&Pin,e:&Value,url:String)->Result<Option<Vec<u8>>,String>{
        if e["blob"].is_null() {
            return Ok(None);
        }
        let (s, b) = read_response(
            client
                .get(url)
                .bearer_auth(&pin.token)
                .send()
                .map_err(|_| "Attachment download interrupted")?,
            MAX_BLOB,
        )?;
        if s != 200 {
            return Err(status_error(s));
        }
        if b.len() as u64 != e["blob"]["size"].as_u64().unwrap_or(u64::MAX)
            || digest(&b) != text(&e["blob"], "sha256")
        {
            return Err("Attachment content check failed; original retained".into());
        }
        Ok(Some(b))
    }
    fn technical_name(name: &str) -> bool {
        name.strip_prefix("sync-")
            .and_then(|rest| rest.get(..36))
            .is_some_and(|id| uuid::Uuid::parse_str(id).is_ok())
    }
    /// Case 1025 (30.12.2026): an attachment that came from the account is kept on the device under
    /// the name it had where it was added («14.jpg»), made safe for a file system. None when that
    /// name cannot be a file name here — the caller then falls back to a technical one.
    fn device_file_name(original: &str) -> Option<String> {
        let cleaned: String = original
            .chars()
            .map(|c| if c.is_control() || "<>:\"/\\|?*".contains(c) { '_' } else { c })
            .collect();
        let mut name = cleaned.trim().trim_start_matches('.').trim_end_matches(['.', ' ']).to_string();
        while name.len() > 120 {
            // Shorten the stem, keep the extension.
            let cut = name.rfind('.').filter(|i| name.len() - i <= 13).unwrap_or(name.len());
            let Some((i, _)) = name[..cut].char_indices().last() else { return None };
            name.replace_range(i..cut, "");
        }
        let stem = name.split('.').next().unwrap_or("").to_ascii_uppercase();
        let reserved = matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
            || stem.len() == 4 && (stem.starts_with("COM") || stem.starts_with("LPT")) && stem.as_bytes()[3].is_ascii_digit();
        (!name.is_empty() && !stem.is_empty() && !reserved && !technical_name(&name)).then_some(name)
    }
    /// «scan.doc», «scan (2).doc», «scan (3).doc»…
    fn numbered_name(name: &str, n: usize) -> String {
        if n < 2 {
            return name.to_string();
        }
        match name.rfind('.').filter(|i| *i > 0) {
            Some(i) => format!("{} ({}){}", &name[..i], n, &name[i..]),
            None => format!("{name} ({n})"),
        }
    }
    /// The first of the numbered names that no file in `dir` (relative to the vault) holds.
    fn free_device_name(root: &Path, kind: &str, dir: &Path, original: &str) -> Option<String> {
        let base = device_file_name(original)?;
        (1..=50).map(|n| numbered_name(&base, n)).find(|candidate| {
            shareable_path(root, kind, &dir.join(candidate))
                .is_ok_and(|dest| fs::symlink_metadata(dest).is_err())
        })
    }
    /// Files that an earlier build stored as «sync-<id>.jpg» get the name the account knows them by.
    /// Only the name on the device changes: the record's blob is taken from the confirmed baseline
    /// while the bytes are the same (`scan`), so nothing is sent. Never stops a synchronization.
    fn restore_synced_names(conn: &Connection, root: &Path, account: &str) {
        let (Ok(known), Ok(docs)) = (ledger(conn, account), db::get_all_docs(conn)) else { return };
        for d in docs {
            let Some(current) = d.file_name.as_deref().filter(|f| technical_name(f)) else { continue };
            let Some(blob) = known.get(&key("document", &d.id)).map(|v| &v["baseline"]["blob"]) else { continue };
            if d.sha256.as_deref() != blob["sha256"].as_str() || blob["sha256"].is_null() {
                continue;
            }
            let dir = PathBuf::from(&d.category);
            let Ok(from) = shareable_path(root, "document", &dir.join(current)) else { continue };
            if !fs::symlink_metadata(&from).is_ok_and(|m| m.is_file()) {
                continue;
            }
            let Some(name) = free_device_name(root, "document", &dir, text(blob, "filename")) else { continue };
            let Ok(to) = shareable_path(root, "document", &dir.join(&name)) else { continue };
            if fs::rename(&from, &to).is_ok() && db::update_doc_file(conn, &d.id, &name).is_err() {
                let _ = fs::rename(&to, &from);
            }
        }
    }
    fn staged_file(
        conn: &Connection,
        root: &Path,
        e: &Value,
        bytes: Option<&[u8]>,
    ) -> Result<Option<String>, String> {
        let Some(b) = bytes else { return Ok(None) };
        let dir = match text(e, "kind") {
            "photo" => PathBuf::from("_profile"),
            "experience_file" => super::super::work_history::work_entry_storage_dir(
                root,
                conn,
                text(&e["data"], "entry_id"),
            )?
            .strip_prefix(root)
            .map_err(err)?
            .to_path_buf(),
            _ => PathBuf::from(text(&e["data"], "category")),
        };
        let ext = Path::new(text(&e["blob"], "filename"))
            .extension()
            .and_then(|s| s.to_str())
            .filter(|s| s.len() <= 12 && s.bytes().all(|b| b.is_ascii_alphanumeric()))
            .unwrap_or("bin");
        let kind = text(e, "kind");
        let mut name = format!("sync-{}.{}", uid(), ext);
        if kind != "photo" {
            // Case 1025: the name the file had where it was added, not a technical one.
            let original = text(&e["blob"], "filename");
            let own = device_file_name(original).and_then(|base| {
                // The same file arriving again for the same record keeps its place.
                let held = local_file(conn, root, e).ok()?;
                let same = held.file_name()?.to_str()?.to_string();
                ((same == base || (2..=50).any(|n| numbered_name(&base, n) == same))
                    && held.parent()? == safe_path(root, &dir).ok()?
                    && fs::read(&held).ok().as_deref() == Some(b))
                .then_some(same)
            });
            if let Some(same) = own {
                return Ok(Some(same));
            }
            if let Some(free) = free_device_name(root, kind, &dir, original) {
                name = free;
            }
        }
        let dest = shareable_path(root, kind, &dir.join(&name))?;
        fs::create_dir_all(dest.parent().ok_or("Invalid attachment parent")?).map_err(err)?;
        let mut f = fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&dest)
            .map_err(err)?;
        use std::io::Write;
        f.write_all(b).map_err(err)?;
        f.sync_all().map_err(err)?;
        Ok(Some(if text(e, "kind") == "photo" {
            dir.join(name).to_string_lossy().into_owned()
        } else {
            name
        }))
    }
    fn apply_entity(
        conn: &Connection,
        root: &Path,
        e: &Value,
        bytes: Option<&[u8]>,
    ) -> Result<(), String> {
        let kind = text(e, "kind");
        let id = text(e, "id");
        if kind == "photo" {
            photo_changed(conn)?;
        }
        let d = &e["data"];
        recovery_metadata(root, kind, id, e)?;
        if let Ok(p) = local_file(conn, root, e) {
            preserve_file(root, &p)?;
        }
        let file = staged_file(conn, root, e, bytes)?;
        if e["deleted"] == true {
            match kind {
                "profile" => {
                    for k in PROFILE_WIRE_KEYS.iter().chain(EXTRA_PROFILE.iter()).chain(PROFILE_DEPTH_KEYS.iter()) {
                        db::set_vault_info(conn, k, "").map_err(err)?;
                    }
                }
                "photo" => db::set_vault_info(conn, "personal_photo_path", "").map_err(err)?,
                "document" => {
                    conn.execute("DELETE FROM documents WHERE id=?1", [id])
                        .map_err(err)?;
                }
                "experience_file" => db::delete_work_file(conn, id).map_err(err)?,
                "experience" => {
                    db::delete_work_entry(conn, id).map_err(err)?;
                }
                _ => {}
            }
            return Ok(());
        }
        match kind {
            "profile" => {
                db::set_vault_info(
                    conn,
                    "sync_ready_preference",
                    text(d, "personal_ready_for_offers"),
                )
                .map_err(err)?;
                for k in PROFILE_WIRE_KEYS.iter().chain(EXTRA_PROFILE.iter()).chain(PROFILE_DEPTH_KEYS.iter()) {
                    db::set_vault_info(conn, k, text(d, k)).map_err(err)?;
                }
                super::super::profile::sync_seafarer_document_framework(conn, root, &json!({}))?;
                db::set_vault_info(conn, "personal_ready_for_offers", "false").map_err(err)?;
                let _ = identity::sync_identity_fingerprint(conn);
            }
            "photo" => db::set_vault_info(
                conn,
                "personal_photo_path",
                file.as_deref().ok_or("Missing staged photo")?,
            )
            .map_err(err)?,
            "document" => {
                let record = db::DocRecord {
                    id: id.into(),
                    category: text(d, "category").into(),
                    title: text(d, "title").into(),
                    file_name: file,
                    has_expiry: d["has_expiry"].as_bool().unwrap_or(false),
                    is_permanent: d["is_permanent"].as_bool().unwrap_or(false),
                    valid_from: d["valid_from"].as_str().map(str::to_string),
                    valid_to: d["valid_to"].as_str().map(str::to_string),
                    issued_by: d["issued_by"].as_str().map(str::to_string),
                    doc_number: d["doc_number"].as_str().map(str::to_string),
                    notes: d["notes"].as_str().map(str::to_string),
                    field_statuses: d["field_statuses"].as_str().map(str::to_string),
                    regulatory_basis: d["regulatory_basis"].as_str().map(str::to_string),
                    template_id: d["template_id"].as_str().map(str::to_string),
                    sha256: e["blob"]["sha256"].as_str().map(str::to_string),
                    file_size: e["blob"]["size"].as_i64(),
                    content_type: e["blob"]["mime"].as_str().map(str::to_string),
                    visibility: text(d, "visibility").into(),
                    is_national: d["is_national"].as_bool().unwrap_or(false),
                };
                db::insert_doc(conn, &record).map_err(err)?;
            }
            "experience" => {
                let exists: bool = conn
                    .query_row(
                        "SELECT EXISTS(SELECT 1 FROM work_history WHERE id=?1)",
                        [id],
                        |r| r.get(0),
                    )
                    .map_err(err)?;
                if exists {
                    super::super::work_history::work_entry_storage_dir(root, conn, id)?;
                }
                conn.execute("INSERT INTO work_history(id,vessel_name,imo,vessel_type,flag,company,position,sign_on,sign_off,dwt,teu,notes,created_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13) ON CONFLICT(id) DO UPDATE SET vessel_name=excluded.vessel_name,imo=excluded.imo,vessel_type=excluded.vessel_type,flag=excluded.flag,company=excluded.company,position=excluded.position,sign_on=excluded.sign_on,sign_off=excluded.sign_off,dwt=excluded.dwt,teu=excluded.teu,notes=excluded.notes",params![id,text(d,"vessel_name"),d["imo"].as_str(),d["vessel_type"].as_str(),d["flag"].as_str(),d["company"].as_str(),text(d,"position"),d["sign_on"].as_str(),d["sign_off"].as_str(),d["dwt"].as_str(),d["teu"].as_str(),d["notes"].as_str(),d["created_at"].as_str().unwrap_or("1970-01-01T00:00:00Z")]).map_err(err)?;
                db::set_work_entry_roles(conn, id, db::WORK_ROLE_KEYS.map(|k| Some(d[k].as_str().unwrap_or("")))).map_err(err)?;
                db::set_work_entry_particulars(conn, id, db::WORK_DEPTH_KEYS.map(|k| Some(d[k].as_str().unwrap_or("")))).map_err(err)?;
            }
            "experience_file" => {
                conn.execute("INSERT INTO work_history_files(id,entry_id,file_name,kind) VALUES(?1,?2,?3,?4) ON CONFLICT(id) DO UPDATE SET entry_id=excluded.entry_id,file_name=excluded.file_name,kind=excluded.kind",params![id,text(d,"entry_id"),file.ok_or("Missing staged evidence")?,d["kind"].as_str()]).map_err(err)?;
            }
            _ => return Err("Unknown sync kind".into()),
        }
        Ok(())
    }
    fn transaction<T>(
        conn: &Connection,
        f: impl FnOnce() -> Result<T, String>,
    ) -> Result<T, String> {
        conn.execute_batch("SAVEPOINT account_sync_apply")
            .map_err(err)?;
        match f() {
            Ok(v) => {
                conn.execute_batch("RELEASE account_sync_apply")
                    .map_err(err)?;
                Ok(v)
            }
            Err(e) => {
                let _ = conn
                    .execute_batch("ROLLBACK TO account_sync_apply; RELEASE account_sync_apply");
                Err(e)
            }
        }
    }
    fn current_entity(all: &BTreeMap<String, Value>, kind: &str, id: &str) -> Value {
        all.get(&key(kind, id))
            .cloned()
            .unwrap_or_else(|| deleted(kind, id))
    }
    fn empty_profile(e: &Value) -> bool {
        e["data"]
            .as_object()
            .map(|o| o.values().all(|v| v.is_null() || v.as_str() == Some("")))
            .unwrap_or(true)
    }
    /// The first meeting of this device's record with the account's — the device keeps no ledger
    /// entry for it yet: does the account's version simply replace the local one?
    /// Owner 30.12 (case 1024, answer 152-1024): a device that still held an old local profile was
    /// signed in to an account whose profile had been filled elsewhere, and the old profile went
    /// over the account's. On the first link the account's filled profile and its photo win; the
    /// device's are set aside in `_sync/recovery` (`apply_remote`). A profile nobody gave a name
    /// to — a new account, or one that holds only the first-run answers — is not «filled»: the
    /// device's profile goes up as before. Every later difference stays with `settle_conflict`.
    fn first_link_takes_account(local: &Value, remote: &Value) -> bool {
        let kind = text(local, "kind");
        let differs = || content_hash(local) != content_hash(remote);
        local["deleted"] == true
            || kind == "document" && local["blob"].is_null() && untouched_slot(&local["data"])
            || kind == "profile" && (empty_profile(local) || named_profile(remote) && differs())
            || kind == "photo" && remote["deleted"] != true && !remote["blob"].is_null() && differs()
    }
    fn named_profile(e: &Value) -> bool {
        e["deleted"] != true
            && ["personal_first_name", "personal_surname"]
                .iter()
                .any(|k| !text(&e["data"], k).trim().is_empty())
    }
    fn record_conflict(
        conn: &Connection,
        a: &str,
        base: &Value,
        hash: &str,
        queue: Option<&Value>,
        local: &Value,
        remote: &Value,
    ) -> Result<(), String> {
        write_ledger(
            conn,
            a,
            base,
            hash,
            queue,
            Some(&json!({"local":local,"remote":remote})),
        )
    }
    fn apply_remote(
        state: &AppState,
        pin: &Pin,
        client: &reqwest::blocking::Client,
        remote: &Value,
        before: &str,
    ) -> Result<(), String> {
        let bytes = download(client, pin, remote)?;
        apply_remote_bytes(state,pin,remote,before,bytes)
    }
    fn apply_remote_bytes(state:&AppState,pin:&Pin,remote:&Value,before:&str,bytes:Option<Vec<u8>>)->Result<(),String>{
        pinned(state, pin, |conn, root| {
            let all = scan(conn, root, &pin.account)?;
            let local = current_entity(&all, text(remote, "kind"), text(remote, "id"));
            if content_hash(&local) != before {
                return Err("Local data changed during download; retry synchronization".into());
            }
            if text(remote, "kind") == "experience" && remote["deleted"] == true {
                let known = ledger(conn, &pin.account)?;
                for (k, e) in all.iter().filter(|(_, e)| {
                    text(e, "kind") == "experience_file"
                        && text(&e["data"], "entry_id") == text(remote, "id")
                }) {
                    if known
                        .get(k)
                        .map(|b| text(b, "local_hash") != content_hash(e))
                        .unwrap_or(true)
                    {
                        return Err(
                            "Experience deletion conflicts with local evidence edits".into()
                        );
                    }
                    if let Ok(p) = local_file(conn, root, e) {
                        preserve_file(root, &p)?;
                    }
                    recovery_metadata(root, "experience_file", text(e, "id"), e)?;
                }
            }
            recovery_metadata(root, text(&local, "kind"), text(&local, "id"), &local)?;
            transaction(conn, || {
                apply_entity(conn, root, remote, bytes.as_deref())?;
                // Baseline must be available while scanning server-only metadata.
                write_ledger(conn, &pin.account, remote, "", None, None)?;
                let after = scan(conn, root, &pin.account)?;
                let value = current_entity(&after, text(remote, "kind"), text(remote, "id"));
                write_ledger(
                    conn,
                    &pin.account,
                    remote,
                    &content_hash(&value),
                    None,
                    None,
                )
            })
        })
    }
    fn queue_entity(
        conn: &Connection,
        root: &Path,
        pin: &Pin,
        local: &Value,
        baseline: &Value,
    ) -> Result<Value, String> {
        let mut request = json!({"schema":1,"account_id":pin.account,"expected_revision":baseline["revision"].as_u64().unwrap_or(0),"mutation_id":uid()});
        if local["deleted"] != true {
            request["data"] = local["data"].clone();
            request["blob"] = local["blob"].clone();
            if !local["blob"].is_null() && local["blob"] != baseline["blob"] {
                let bytes = file_bytes(&local_file(conn, root, local)?, MAX_BLOB)?;
                if digest(&bytes) != text(&local["blob"], "sha256") {
                    return Err("Attachment changed while queuing; retry".into());
                }
                request["blob_base64"] = Value::String(data_encoding::BASE64.encode(&bytes));
            }
        }
        let q = json!({"request":request,"entity":local,"local_hash":content_hash(local)});
        let previous = ledger(conn, &pin.account)?
            .get(&key(text(local, "kind"), text(local, "id")))
            .cloned();
        write_ledger(
            conn,
            &pin.account,
            baseline,
            previous
                .as_ref()
                .map(|v| text(v, "local_hash"))
                .unwrap_or(""),
            Some(&q),
            None,
        )?;
        Ok(q)
    }
    fn acknowledged_hash(q: &Value, remote: &Value) -> Result<String, String> {
        // Mirror only scan's server-only metadata fallback on the exact queued
        // snapshot. Never hash today's local record: an edit during HTTP stays dirty.
        let mut acknowledged = q["entity"].clone();
        if acknowledged["deleted"] != true {
            if ["document", "experience_file"].contains(&text(&acknowledged, "kind")) {
                let before = &acknowledged["data"]["created_at"];
                let after = &remote["data"]["created_at"];
                if before.is_null() {
                    if after.as_str().is_some_and(|s| !s.is_empty()) {
                        acknowledged["data"]["created_at"] = after.clone();
                    }
                } else if before != after {
                    return Err("Mutation response changed original creation metadata".into());
                }
            }
            if !acknowledged["blob"].is_null()
                && acknowledged["blob"]["sha256"] == remote["blob"]["sha256"]
                && acknowledged["blob"]["size"] == remote["blob"]["size"]
            {
                acknowledged["blob"] = remote["blob"].clone();
            }
        }
        Ok(content_hash(&acknowledged))
    }
    fn keep_local_choice(state: &AppState, pin: &Pin, remote: &Value, selected: &Value, revision: u64) -> Result<(), String> {
        pinned(state, pin, |conn, root| {
            let kind = text(selected, "kind"); let id = text(selected, "id");
            let known = ledger(conn, &pin.account)?;
            let entry = known.get(&key(kind, id)).ok_or("Conflict no longer exists")?;
            if revision == 0 || entry["conflict"].is_null()
                || entry["conflict"]["remote"]["revision"].as_u64() != Some(revision)
                || remote["revision"].as_u64() != Some(revision)
                || text(remote, "kind") != kind || text(remote, "id") != id
            { return Err("Conflict changed. Refresh before choosing a version.".into()); }
            let current = current_entity(&scan(conn, root, &pin.account)?, kind, id);
            if content_hash(&current) != content_hash(selected) {
                return Err("Local item changed. Refresh before choosing a version.".into());
            }
            recovery_metadata(root, kind, id, remote)?;
            // One transaction preserves the exact selected metadata and remote
            // CAS revision, and clears the conflict only after the queue is durable.
            transaction(conn, || queue_entity(conn, root, pin, &current, remote).map(|_| ()))
        })
    }
    // Case 631 (found 09.12.2026 on the live server): a record the account refuses as written (400 — a date
    // that is no date, an unknown field) used to stay queued as the snapshot that was refused. It was sent
    // again on every pass, a later correction never replaced it, and the refusal ended the whole pass — so
    // nothing after it was synchronized on that device at all. The refused snapshot is dropped: the record
    // counts as changed again, the next pass sends it as it is THEN (corrected or not), and this pass goes
    // on with the other records. Local data is not touched. The reason is kept for the status.
    fn refused_queue(conn: &Connection, account: &str, q: &Value, code: &str) -> Result<(), String> {
        let e = &q["entity"];
        let known = ledger(conn, account)?;
        let Some(old) = known.get(&key(text(e, "kind"), text(e, "id"))) else { return Ok(()) };
        if old["queued"]["request"]["mutation_id"] != q["request"]["mutation_id"] {
            return Ok(());
        }
        write_ledger(conn, account, &old["baseline"], text(old, "local_hash"), None, None)?;
        let reason: String = code.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '_').take(40).collect();
        db::set_vault_info(
            conn,
            "sync_last_refusal",
            &json!({"kind":text(e, "kind"),"id":text(e, "id"),"reason":reason}).to_string(),
        )
        .map_err(err)
    }
    fn send_queue(
        state: &AppState,
        pin: &Pin,
        client: &reqwest::blocking::Client,
        q: &Value,
    ) -> Result<bool, String> {
        pinned(state, pin, |_, _| Ok(()))?;
        let e = &q["entity"];
        let req = if e["deleted"] == true {
            client.delete(endpoint(e))
        } else {
            client.put(endpoint(e))
        };
        let (s, v) = http_json(req.bearer_auth(&pin.token).json(&q["request"]))?;
        if s == 409 {
            pinned(state, pin, |conn, root| {
                let known = ledger(conn, &pin.account)?;
                let k = key(text(e, "kind"), text(e, "id"));
                let old = known.get(&k).ok_or("Queued entity disappeared")?;
                let remote = &v["entity"];
                if !remote.is_null() {
                    validate_entity(remote)?;
                }
                let all = scan(conn, root, &pin.account)?;
                record_conflict(
                    conn,
                    &pin.account,
                    &old["baseline"],
                    text(old, "local_hash"),
                    Some(q),
                    &current_entity(&all, text(e, "kind"), text(e, "id")),
                    remote,
                )
            })?;
            return Ok(false);
        }
        if s == 400 {
            // The account refused this record as written (case 631).
            pinned(state, pin, |conn, _| refused_queue(conn, &pin.account, q, text(&v, "error")))?;
            return Ok(false);
        }
        if s != 200 {
            return Err(status_error(s));
        }
        if v["schema"] != 1 || text(&v, "account_id") != pin.account {
            return Err("Foreign mutation response".into());
        }
        validate_entity(&v["entity"])?;
        if text(&v["entity"], "kind") != text(e, "kind")
            || text(&v["entity"], "id") != text(e, "id")
        {
            return Err("Mutation response identity mismatch".into());
        }
        pinned(state, pin, |conn, _| {
            let known = ledger(conn, &pin.account)?;
            let old = known
                .get(&key(text(e, "kind"), text(e, "id")))
                .ok_or("Queued entity disappeared")?;
            if old["queued"]["request"]["mutation_id"] != q["request"]["mutation_id"] {
                return Err("Queued version changed; acknowledgement rejected".into());
            }
            // Hash is the exact queued local version, never whatever is now on disk.
            write_ledger(
                conn,
                &pin.account,
                &v["entity"],
                &acknowledged_hash(q, &v["entity"] )?,
                None,
                None,
            )
        })?;
        Ok(true)
    }
    /// A template slot nobody has filled yet. Builds up to 0.4.202 wrote «today + typical term» into
    /// `valid_to` of every new slot and the template's note into `notes`, so neither is the user's data
    /// (дело № 212). A date the user entered or confirmed is marked in `field_statuses`.
    fn untouched_slot(data: &Value) -> bool {
        let Some(id) = data["template_id"].as_str() else {
            return false;
        };
        let template = crate::profiles::doc_template_by_title_or_id(id);
        let blank = |k: &str| data[k].is_null() || data[k] == "";
        ["valid_from", "issued_by", "doc_number"].iter().all(|k| blank(k))
            && (blank("valid_to") || template.as_ref().is_some_and(|t| t.typical_years.is_some()))
            && (blank("notes") || template.as_ref().is_some_and(|t| data["notes"] == t.notes))
            && matches!(data["field_statuses"].as_str(), None | Some("") | Some("{}"))
    }
    fn map_empty_framework_rows(
        conn: &Connection,
        account: &str,
        remote: &BTreeMap<String, Value>,
    ) -> Result<(), String> {
        let docs = db::get_all_docs(conn).map_err(err)?;
        let known = ledger(conn, account)?;
        for doc in &docs {
            let Some(template) = doc.template_id.as_deref() else {
                continue;
            };
            if doc.file_name.is_some()
                || !untouched_slot(&json!({"template_id": doc.template_id, "valid_from": doc.valid_from, "valid_to": doc.valid_to, "issued_by": doc.issued_by, "doc_number": doc.doc_number, "notes": doc.notes, "field_statuses": doc.field_statuses}))
                || known.contains_key(&key("document", &doc.id))
            {
                continue;
            }
            if docs
                .iter()
                .filter(|d| d.template_id.as_deref() == Some(template))
                .count()
                != 1
            {
                continue;
            }
            let matches: Vec<&Value> = remote
                .values()
                .filter(|e| {
                    text(e, "kind") == "document"
                        && e["deleted"] == false
                        && text(&e["data"], "template_id") == template
                        && text(&e["data"], "title") == doc.title
                        && text(&e["data"], "category") == doc.category
                })
                .collect();
            // Several devices may each have uploaded the same empty scaffold already; join the first
            // of them (stable order) instead of uploading one more copy of it.
            if matches.iter().any(|e| text(e, "id") == doc.id) {
                continue;
            }
            let Some(id) = matches
                .iter()
                .map(|e| text(e, "id"))
                .filter(|id| !docs.iter().any(|d| d.id == *id))
                .min()
            else {
                continue;
            };
            // This is a generated scaffold, not a user's independently filled record.
            conn.execute(
                "UPDATE documents SET id=?1 WHERE id=?2",
                params![id, doc.id],
            )
            .map_err(err)?;
        }
        Ok(())
    }
    /// Owner 24.11 («оно должно быть под капотом и никак незаметно для пользователя»): sync never
    /// asks which version to keep. A difference between this device and the account is settled at
    /// once: the version being synchronized now — this device's — wins (the later sync wins), and
    /// the account's version stays in local recovery (`recovery_metadata`) and in the server history.
    /// One exception keeps data: a local deletion never removes a remote edit — the remote version
    /// is restored instead. Returns the queued mutation, or None when the remote side is taken.
    fn settle_conflict_queue(
        conn: &Connection,
        root: &Path,
        pin: &Pin,
        kind: &str,
        id: &str,
        remote: &Value,
    ) -> Result<Option<Value>, String> {
        let local = current_entity(&scan(conn, root, &pin.account)?, kind, id);
        if local["deleted"] == true {
            if remote["deleted"] == true {
                write_ledger(conn, &pin.account, remote, &content_hash(&local), None, None)?;
            }
            return Ok(None);
        }
        recovery_metadata(root, kind, id, remote)?;
        transaction(conn, || queue_entity(conn, root, pin, &local, remote)).map(Some)
    }
    /// Settles one difference (see `settle_conflict_queue`). Returns true when the remote state
    /// changed, so the caller refreshes the manifest.
    fn settle_conflict(
        state: &AppState,
        pin: &Pin,
        client: &reqwest::blocking::Client,
        k: &str,
        remote: &Value,
    ) -> Result<bool, String> {
        let mut parts = k.splitn(2, ':');
        let kind = parts.next().unwrap_or("");
        let id = parts.next().unwrap_or("");
        let (queued, local_hash) = pinned(state, pin, |conn, root| {
            let q = settle_conflict_queue(conn, root, pin, kind, id, remote)?;
            let local = current_entity(&scan(conn, root, &pin.account)?, kind, id);
            Ok((q, content_hash(&local)))
        })?;
        match queued {
            Some(q) => send_queue(state, pin, client, &q),
            None if remote["deleted"] == true => Ok(false),
            None => apply_remote(state, pin, client, remote, &local_hash).map(|_| false),
        }
    }
    fn record_sync_error(state: &AppState, pin: &Pin, message: &str) -> Result<(),String> {
        pinned(state,pin,|conn,_| {
            db::set_vault_info(conn,"sync_state","error").map_err(err)?;
            db::set_vault_info(conn,"sync_error",message).map_err(err)?;
            if message.starts_with("Current sync and health consent is required") || message.starts_with("Sync consent was withdrawn.") {
                db::set_vault_info(conn,"sync_consent_receipt","").map_err(err)?;
            }
            Ok(())
        })
    }
    fn run_sync(state: &AppState) -> Result<Value, String> {
        let _single = state.sync_worker.lock().unwrap_or_else(|e| e.into_inner());
        let pin = pin(state)?;
        let client = client()?;
        pinned(state, &pin, |conn, _| {
            db::set_vault_info(conn, "sync_state", "syncing").map_err(err)
        })?;
        let result: Result<Value, String> = (|| {
            let (generation, mut remote) = manifest(&client, &pin)?;
            pinned(state, &pin, |conn, _| {
                let previous = db::get_vault_info_value(conn, "sync_generation")
                    .and_then(|s| s.parse::<u64>().ok())
                    .unwrap_or(0);
                if generation < previous {
                    return Err("Server generation moved backwards; local data retained".into());
                }
                Ok(())
            })?;
            let (local, known) = pinned(state, &pin, |conn, root| {
                map_empty_framework_rows(conn, &pin.account, &remote)?;
                restore_synced_names(conn, root, &pin.account);
                Ok((scan(conn, root, &pin.account)?, ledger(conn, &pin.account)?))
            })?;
            let mut keys: BTreeSet<String> = local
                .keys()
                .chain(remote.keys())
                .chain(known.keys())
                .cloned()
                .collect();
            // Parents precede attachments; deletions with changed children are
            // checked again in the local transaction and by server parent CAS.
            let mut ordered: Vec<String> = keys.iter().cloned().collect();
            ordered.sort_by_key(|k| {
                if k.starts_with("experience:") {
                    0
                } else if k.starts_with("experience_file:") {
                    2
                } else {
                    1
                }
            });
            for k in ordered.drain(..) {
                let (local, old) = pinned(state, &pin, |conn, root| {
                    let all = scan(conn, root, &pin.account)?;
                    let mut parts = k.splitn(2, ':');
                    let kind = parts.next().unwrap();
                    let id = parts.next().unwrap();
                    Ok((
                        current_entity(&all, kind, id),
                        ledger(conn, &pin.account)?.get(&k).cloned(),
                    ))
                })?;
                if let Some(old) = &old {
                    if !old["conflict"].is_null() {
                        // Owner 24.11: no version choice — a difference recorded earlier (or by a
                        // 409 below) is settled here, on the next pass.
                        if let Some(r) = remote.get(&k).cloned() {
                            if settle_conflict(state, &pin, &client, &k, &r)? {
                                remote = manifest(&client, &pin)?.1;
                            }
                        }
                        continue;
                    }
                    if !old["queued"].is_null() {
                        if send_queue(state, &pin, &client, &old["queued"])? {
                            remote = manifest(&client, &pin)?.1;
                        }
                        continue;
                    }
                }
                let r = remote.get(&k);
                let local_hash = content_hash(&local);
                let baseline = old.as_ref().map(|v| &v["baseline"]);
                let changed = old
                    .as_ref()
                    .map(|v| text(v, "local_hash") != local_hash)
                    .unwrap_or(local["deleted"] != true);
                match r {
                    None => {
                        if baseline.is_some_and(|b| b["revision"].as_u64().unwrap_or(0) > 0) {
                            return Err(
                                "Confirmed entity missing from complete manifest; nothing deleted"
                                    .into(),
                            );
                        }
                        if local["deleted"] == true {
                            continue;
                        }
                        let base = entity(
                            text(&local, "kind"),
                            text(&local, "id"),
                            Value::Null,
                            Value::Null,
                        );
                        let q = pinned(state, &pin, |conn, root| {
                            queue_entity(conn, root, &pin, &local, &base)
                        })?;
                        if send_queue(state, &pin, &client, &q)? {
                            remote = manifest(&client, &pin)?.1;
                        }
                    }
                    Some(r) => {
                        if let Some(old) = &old {
                            let b = &old["baseline"];
                            if r["revision"].as_u64() < b["revision"].as_u64() {
                                return Err(
                                    "Server revision moved backwards; local data retained".into()
                                );
                            }
                            let remote_changed = r["revision"] != b["revision"];
                            if !changed {
                                if remote_changed {
                                    apply_remote(state, &pin, &client, r, &local_hash)?;
                                }
                                continue;
                            }
                            if remote_changed {
                                let r = r.clone();
                                if settle_conflict(state, &pin, &client, &k, &r)? {
                                    remote = manifest(&client, &pin)?.1;
                                }
                                continue;
                            }
                            if local["deleted"] == true && r["deleted"] == true {
                                pinned(state, &pin, |conn, _| {
                                    write_ledger(conn, &pin.account, r, &local_hash, None, None)
                                })?;
                                continue;
                            }
                            let q = pinned(state, &pin, |conn, root| {
                                queue_entity(conn, root, &pin, &local, r)
                            })?;
                            if send_queue(state, &pin, &client, &q)? {
                                remote = manifest(&client, &pin)?.1;
                            }
                        } else if first_link_takes_account(&local, r) {
                            apply_remote(state, &pin, &client, r, &local_hash)?;
                        } else if content_hash(&local) == content_hash(r) {
                            pinned(state, &pin, |conn, _| {
                                write_ledger(conn, &pin.account, r, &local_hash, None, None)
                            })?;
                        } else {
                            let r = r.clone();
                            if settle_conflict(state, &pin, &client, &k, &r)? {
                                remote = manifest(&client, &pin)?.1;
                            }
                        }
                    }
                }
            }
            let (generation, final_remote) = manifest(&client, &pin)?;
            keys.extend(final_remote.keys().cloned());
            let result = pinned(state, &pin, |conn, root| {
                let all = scan(conn, root, &pin.account)?;
                let known = ledger(conn, &pin.account)?;
                for (k, b) in &known {
                    if b["queued"].is_null() && b["conflict"].is_null() {
                        if let (Some(local), Some(remote)) = (all.get(k), final_remote.get(k)) {
                            if text(b, "local_hash") == content_hash(local)
                                && content_hash(&b["baseline"]) == content_hash(remote)
                            {
                                write_ledger(
                                    conn,
                                    &pin.account,
                                    remote,
                                    text(b, "local_hash"),
                                    None,
                                    None,
                                )?;
                            }
                        }
                    }
                }
                let known = ledger(conn, &pin.account)?;
                let pending = keys
                    .iter()
                    .filter(|k| {
                        let Some(b) = known.get(*k) else { return true };
                        if !b["queued"].is_null() || !b["conflict"].is_null() {
                            return true;
                        }
                        let mut parts = k.splitn(2, ':');
                        let e = current_entity(&all, parts.next().unwrap(), parts.next().unwrap());
                        text(b, "local_hash") != content_hash(&e)
                            || final_remote
                                .get(*k)
                                .map(|r| r["revision"] != b["baseline"]["revision"])
                                .unwrap_or(true)
                    })
                    .count();
                db::set_vault_info(
                    conn,
                    "sync_state",
                    if pending == 0 { "current" } else { "pending" },
                )
                .map_err(err)?;
                db::set_vault_info(conn, "sync_generation", &generation.to_string())
                    .map_err(err)?;
                db::set_vault_info(conn, "sync_error", "").map_err(err)?;
                let preference = db::get_vault_info_value(conn, "sync_ready_preference")
                    .or_else(|| db::get_vault_info_value(conn, "personal_ready_for_offers"))
                    .unwrap_or_default();
                db::set_vault_info(conn, "sync_ready_preference", &preference).map_err(err)?;
                let ready =
                    super::super::profile::seafarer_jobs_readiness_status(conn, &json!({}))?;
                db::set_vault_info(
                    conn,
                    "personal_ready_for_offers",
                    if pending == 0 && truthy_flag(&preference) && ready["ok"] == true {
                        "true"
                    } else {
                        "false"
                    },
                )
                .map_err(err)?;
                if pending == 0 {
                    db::set_vault_info(
                        conn,
                        "sync_last_completed",
                        &chrono::Utc::now().to_rfc3339(),
                    )
                    .map_err(err)?;
                }
                status(conn)
            })?;
            Ok(result)
        })();
        if let Err(e) = &result {
            let _ = record_sync_error(state,&pin,e);
        }
        result
    }
    fn status(conn: &Connection) -> Result<Value, String> {
        let account = db::get_vault_info_value(conn, "sync_account_id").unwrap_or_default();
        let known = ledger(conn, &account)?;
        let conflicts:Vec<Value>=known.values().filter(|b|!b["conflict"].is_null()).map(|b|json!({"kind":b["baseline"]["kind"],"id":b["baseline"]["id"],"revision":b["conflict"]["remote"]["revision"],"local":b["conflict"]["local"]["data"],"remote":b["conflict"]["remote"]["data"]})).collect();
        let enabled = require_bound(conn).is_ok();
        Ok(
            json!({"enabled":enabled,"account_id":account,"account_email":db::get_vault_info_value(conn,"skipi_user_email").unwrap_or_default(),"state":if !enabled{"disabled".into()}else if conflicts.is_empty(){db::get_vault_info_value(conn,"sync_state").unwrap_or_else(||"disabled".into())}else{"conflict".into()},"conflicts":conflicts,"pending":known.values().filter(|b|!b["queued"].is_null()).count(),"error":db::get_vault_info_value(conn,"sync_error").unwrap_or_default(),"last_completed":db::get_vault_info_value(conn,"sync_last_completed").unwrap_or_default()}),
        )
    }
    // Freshness binding only: never expose a path or bearer token, and never
    // create a vault UUID while reading status. Lengths preserve exact OS bytes.
    fn consent_context(path: &Path, epoch: u64, parent: &str) -> String {
        let mut hash = Sha256::new();
        hash.update(b"skipi.native.sync-consent.v1\0");
        hash.update(CONSENT_VERSION.as_bytes());
        hash.update(CONSENT_SCOPE.as_bytes());
        let path = path.as_os_str().as_encoded_bytes();
        hash.update((path.len() as u64).to_le_bytes());
        hash.update(path);
        hash.update(epoch.to_le_bytes());
        hash.update((parent.len() as u64).to_le_bytes());
        hash.update(parent.as_bytes());
        format!("{:x}", hash.finalize())
    }
    fn restore_context(p: &super::super::app_login::PendingLogin, epoch: u64) -> String {
        value_hash(&json!([
            "skipi.restore-consent.v1", CONSENT_VERSION, CONSENT_SCOPE,
            p.token,
            p.email,
            p.account_id,
            epoch
        ]))
    }
    fn restore_session(
        state: &AppState,
        context: &str,
    ) -> Result<(super::super::app_login::PendingLogin, u64), String> {
        let path = state.vault_path.lock().unwrap_or_else(|e| e.into_inner());
        let conn = state.conn.lock().unwrap_or_else(|e| e.into_inner());
        let pending = state
            .login_pending
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if path.is_some() || conn.is_some() {
            return Err("Close the current profile before restoring another account profile".into());
        }
        let pending = pending.as_ref().ok_or("Sign in first")?;
        let epoch = state.sync_epoch.load(Ordering::SeqCst);
        if context.is_empty() || restore_context(pending, epoch) != context {
            return Err("Account changed. Confirm restoration again.".into());
        }
        Ok((pending.clone(), epoch))
    }
    // Case 582 (owner 06.12.2026): «если на устройстве уже есть его кэш и получены необходимые
    // согласия, сразу открывать профиль… затем в фоне проверить изменения». A sign-in that finds no
    // open cache (another account had been on this device in between) used to download the whole
    // account into a new directory although this account's cache lay beside it. The cache is
    // recognised by the account id the SERVER confirmed at sign-in, never by e-mail; a cache of
    // another account, of another role, the demo, or one without this account's valid consent is
    // never opened here — the download below stays the only way in for those. Nothing is sent:
    // the opened cache is brought up to date by the ordinary synchronization.
    fn open_cached_account_profile(
        state: &AppState,
        parent_dir: &Path,
        pending: &super::super::app_login::PendingLogin,
        epoch: u64,
    ) -> Result<Option<Value>, String> {
        let account = match pending.account_id.as_deref() {
            Some(a) if !a.is_empty() && pending.role == "seafarer" => a,
            _ => return Ok(None),
        };
        let value = |c: &Connection, k: &str| db::get_vault_info_value(c, k).unwrap_or_default();
        let mut found: Option<(std::time::SystemTime, PathBuf)> = None;
        for entry in fs::read_dir(parent_dir).into_iter().flatten().flatten() {
            let root = entry.path();
            let file = root.join("skipi.db");
            if !root.is_dir() || !file.is_file() {
                continue;
            }
            let Ok(conn) = db::open_db(&root) else { continue };
            if value(&conn, "sync_account_id") != account
                || value(&conn, "account_type") != "seafarer"
                || value(&conn, "is_demo") == "1"
                || !has_current_consent(&conn)
            {
                continue;
            }
            let at = fs::metadata(&file)
                .and_then(|m| m.modified())
                .unwrap_or(std::time::UNIX_EPOCH);
            if found.as_ref().map_or(true, |(best, _)| at > *best) {
                found = Some((at, root));
            }
        }
        let Some((_, root)) = found else { return Ok(None) };
        let conn = db::open_db(&root).map_err(err)?;
        let _ = crate::commands::profile::ensure_profile_templates(&conn, &root);
        transaction(&conn, || {
            // The cache is entered the way a sign-out left it: the session of this sign-in, and
            // no device link — the ordinary link under the account's consent makes a new one.
            for k in ["sync_token", "sync_enabled", "sync_parent_hash"] {
                db::set_vault_info(&conn, k, "").map_err(err)?;
            }
            super::super::app_login::write_login(
                &conn, &pending.token, &pending.email, &pending.login_at, pending.role,
            )?;
            Ok(())
        })?;
        let info = db::get_vault_info(&conn).map_err(err)?;
        let mut path = state.vault_path.lock().unwrap_or_else(|e| e.into_inner());
        let mut open = state.conn.lock().unwrap_or_else(|e| e.into_inner());
        let mut slot = state.login_pending.lock().unwrap_or_else(|e| e.into_inner());
        if path.is_some()
            || open.is_some()
            || state.sync_epoch.load(Ordering::SeqCst) != epoch
            || slot.as_ref() != Some(pending)
        {
            return Err(
                "Account or profile changed during restoration; retry with the current account".into(),
            );
        }
        *open = Some(conn);
        *path = Some(root.clone());
        *slot = None;
        state.sync_epoch.fetch_add(1, Ordering::SeqCst);
        Ok(Some(json!({"outcome":"restored","cached":true,"vault":info,"path":root.to_string_lossy()})))
    }
    // Only POST the explicit consent grant and GET account data. This path never
    // queues or uploads a local entity. The real AppState stays untouched until
    // every download and local application succeeds in a private staging state.
    fn restore_from_account(
        state: &AppState,
        parent_dir: &Path,
        consent: bool,
        consent_notice: Option<&Value>,
        context: &str,
        base: &str,
    ) -> Result<Value, String> {
        if !consent {
            return Err("Explicit consent is required to restore account data".into());
        }
        let notice = validate_consent(consent_notice)?;
        restore_with_grant(state, parent_dir, Some(notice), context, base)
    }
    // notice = None: join under the account's existing consent (see grant_body).
    fn restore_with_grant(
        state: &AppState,
        parent_dir: &Path,
        notice: Option<&Value>,
        context: &str,
        base: &str,
    ) -> Result<Value, String> {
        let _single = state.sync_worker.lock().unwrap_or_else(|e| e.into_inner());
        let (pending, epoch) = restore_session(state, context)?;
        if let Some(opened) = open_cached_account_profile(state, parent_dir, &pending, epoch)? {
            return Ok(opened);
        }
        let client = client()?;
        let device = uid();
        let (code, grant) = http_json(
            client
                .post(format!("{base}/api/app/vault-token"))
                .bearer_auth(&pending.token)
                .json(&grant_body(&device, notice)),
        )?;
        if code != 200 {
            return Err(consent_response_error(code, &grant));
        }
        let account = text(&grant, "account_id").to_string();
        let token = text(&grant, "token").to_string();
        if grant["schema"] != 1
            || text(&grant, "scope") != "seafarer-profile+vault"
            || text(&grant, "device_id") != device
            || account.is_empty()
            || token.is_empty()
            || pending.account_id.as_deref().is_some_and(|a| a != account)
        {
            return Err("Invalid account binding response".into());
        }
        validate_receipt(&grant["consent_receipt"], &account, &device, notice)?;
        restore_session(state, context)?;
        let (code, body) = http_json(
            client
                .get(format!("{base}/api/vault/sync/manifest"))
                .bearer_auth(&token),
        )?;
        if code != 200 {
            return Err(status_error(code));
        }
        let (generation, remote) = validate_manifest(&body, &account)?;
        restore_session(state, context)?;
        if !remote
            .values()
            .any(|e| e["deleted"] != true && (text(e, "kind") != "profile" || !empty_profile(e)))
        {
            return Ok(json!({"outcome":"empty"}));
        }
        fs::create_dir_all(parent_dir).map_err(err)?;
        let root = parent_dir.join(format!("account-{}", uid()));
        fs::create_dir(&root).map_err(err)?; // exclusive ownership; never reuse a profile directory
        let result = (|| {
            let conn = db::open_db(&root).map_err(err)?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(&root, fs::Permissions::from_mode(0o700)).map_err(err)?;
            }
            identity::ensure_vault_identity(&conn, &root)?;
            let vault = uid();
            transaction(&conn, || {
                for (k, v) in [
                    ("account_type", "seafarer"),
                    ("name", "Account profile"),
                    ("skipi_user_token", pending.token.as_str()),
                    ("skipi_user_email", pending.email.as_str()),
                    ("skipi_user_login_at", pending.login_at.as_str()),
                    ("sync_account_id", account.as_str()),
                    ("sync_token", token.as_str()),
                    ("sync_consent_receipt", grant["consent_receipt"].to_string().as_str()),
                    (
                        "sync_parent_hash",
                        digest(pending.token.as_bytes()).as_str(),
                    ),
                    ("sync_vault_uuid", vault.as_str()),
                    ("sync_device_id", device.as_str()),
                    ("sync_enabled", "1"),
                    ("sync_state", "syncing"),
                ] {
                    db::set_vault_info(&conn, k, v).map_err(err)?;
                }
                Ok(())
            })?;
            let staged = AppState {
                conn: std::sync::Mutex::new(Some(conn)),
                vault_path: std::sync::Mutex::new(Some(root.clone())),
                login_pending: std::sync::Mutex::new(None),
                sync_epoch: std::sync::atomic::AtomicU64::new(0),
                sync_worker: std::sync::Mutex::new(()),
            };
            let pin = pin(&staged)?;
            let mut entities: Vec<&Value> = remote.values().collect();
            // Real account documents precede profile/framework reconciliation, so
            // matching templates reuse remote IDs; parents precede evidence files.
            entities.sort_by_key(|e| match text(e, "kind") {
                "experience" => 0,
                "experience_file" => 2,
                "profile" => 3,
                _ => 1,
            });
            for e in entities {
                restore_session(state, context)?;
                let before = pinned(&staged, &pin, |c, r| {
                    Ok(content_hash(&current_entity(
                        &scan(c, r, &account)?,
                        text(e, "kind"),
                        text(e, "id"),
                    )))
                })?;
                let url = format!(
                    "{base}/api/vault/sync/entities/{}/{}/blob?revision={}",
                    text(e, "kind"),
                    text(e, "id"),
                    e["revision"]
                );
                let bytes = download_url(&client, &pin, e, url)?;
                apply_remote_bytes(&staged, &pin, e, &before, bytes)?;
            }
            pinned(&staged, &pin, |c, _| {
                let name = ["personal_first_name", "personal_surname"]
                    .iter()
                    .filter_map(|k| db::get_vault_info_value(c, k))
                    .filter(|s| !s.is_empty())
                    .collect::<Vec<_>>()
                    .join(" ");
                if !name.is_empty() {
                    db::set_vault_info(c, "name", &name).map_err(err)?;
                }
                db::set_vault_info(c, "sync_generation", &generation.to_string()).map_err(err)?;
                // Normal later synchronization may offer/upload legitimate local
                // requirements. Initial restoration itself performed no uploads.
                db::set_vault_info(c, "sync_state", "pending").map_err(err)
            })?;
            let info = {
                let c = staged.conn.lock().unwrap();
                db::get_vault_info(c.as_ref().unwrap()).map_err(err)?
            };
            let mut path = state.vault_path.lock().unwrap_or_else(|e| e.into_inner());
            let mut conn = state.conn.lock().unwrap_or_else(|e| e.into_inner());
            let mut slot = state
                .login_pending
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            if path.is_some()
                || conn.is_some()
                || state.sync_epoch.load(Ordering::SeqCst) != epoch
                || slot.as_ref() != Some(&pending)
            {
                return Err(
                    "Account or profile changed during restoration; retry with the current account"
                        .into(),
                );
            }
            *conn = staged.conn.lock().unwrap().take();
            *path = Some(root.clone());
            *slot = None;
            state.sync_epoch.fetch_add(1, Ordering::SeqCst);
            Ok(json!({"outcome":"restored","vault":info,"path":root.to_string_lossy()}))
        })();
        if result.is_err() {
            let _ = fs::remove_dir_all(&root);
        }
        result
    }
    #[tauri::command]
    pub async fn restore_account_profile(
        app: tauri::AppHandle,
        consent: bool,
        restore_context: String,
        consent_notice: Option<Value>,
        account_consent: Option<bool>,
    ) -> Result<Value, String> {
        tauri::async_runtime::spawn_blocking(move || {
            let parent = app.path().app_data_dir().map_err(err)?.join("vaults");
            let state = app.state::<AppState>();
            let mut result = if !consent && account_consent == Some(true) {
                restore_with_grant(&state, &parent, None, &restore_context, &assistant_api_base())?
            } else {
                restore_from_account(
                    &state,
                    &parent,
                    consent,
                    consent_notice.as_ref(),
                    &restore_context,
                    &assistant_api_base(),
                )?
            };
            if let Some(path) = result["path"].as_str() {
                crate::save_last_vault(path);
            }
            result.as_object_mut().unwrap().remove("path");
            Ok(result)
        })
        .await
        .map_err(err)?
    }
    fn consent_status(state: &AppState) -> Result<Value, String> {
        let path = state.vault_path.lock().unwrap_or_else(|e| e.into_inner());
        let conn = state.conn.lock().unwrap_or_else(|e| e.into_inner());
        match conn.as_ref() {
            Some(conn) => {
                let mut result = status(conn)?;
                result["consent_notice_version"] = json!(CONSENT_VERSION);
                result["consent_required"] = json!(db::get_vault_info_value(conn,"sync_enabled").as_deref()==Some("1") && !has_current_consent(conn));
                result["profile_open"] = json!(path.is_some());
                result["logged_in"] = json!(super::super::app_login::stored_user_token(conn).is_some());
                if let (Some(path), Some(parent)) =
                    (path.as_ref(), super::super::app_login::stored_user_token(conn))
                {
                    result["consent_context"] = json!(consent_context(
                        path, state.sync_epoch.load(Ordering::SeqCst), &parent,
                    ));
                }
                Ok(result)
            }
            None => {
                let pending = state.login_pending.lock().unwrap_or_else(|e| e.into_inner());
                Ok(json!({"enabled":false,"state":"disabled","conflicts":[],
                    "profile_open":false,"logged_in":pending.is_some(),"consent_notice_version":CONSENT_VERSION,
                    "account_email":pending.as_ref().map(|p|p.email.as_str()).unwrap_or(""),
                    "restore_context":pending.as_ref().map(|p|restore_context(p,state.sync_epoch.load(Ordering::SeqCst)))}))
            },
        }
    }
    #[tauri::command]
    pub fn get_account_sync_status(state: State<AppState>) -> Result<Value, String> {
        consent_status(&state)
    }
    // Caller holds sync_worker. The context check and preparation share the
    // same path -> connection lock scope; rejection precedes every side effect.
    fn prepare_enable(
        state: &AppState,
        supplied: Option<&str>,
    ) -> Result<(PathBuf, String, u64, String, String), String> {
        let path = state.vault_path.lock().unwrap_or_else(|e| e.into_inner());
        let conn = state.conn.lock().unwrap_or_else(|e| e.into_inner());
        let conn = conn.as_ref().ok_or("Open a profile first")?;
        let path = path.as_ref().ok_or("No vault open")?;
        require_seafarer_vault(conn)?;
        if db::get_vault_info_value(conn, "is_demo").as_deref() == Some("1") {
            return Err("Open your own profile to enable synchronization".into());
        }
        let parent = super::super::app_login::stored_user_token(conn).ok_or("Sign in first")?;
        let epoch = state.sync_epoch.load(Ordering::SeqCst);
        let expected = consent_context(path, epoch, &parent);
        if supplied.filter(|v| !v.is_empty()) != Some(expected.as_str()) {
            return Err("Vault or login changed during consent. Confirm synchronization again.".into());
        }
        let device = db::get_vault_info_value(conn, "sync_device_id")
            .filter(|v| valid_id(v)).unwrap_or_else(uid);
        db::set_vault_info(conn, "sync_device_id", &device).map_err(err)?;
        Ok((path.clone(), vault_uuid(conn)?, epoch, parent, device))
    }
    #[tauri::command]
    pub async fn enable_account_sync(
        app: tauri::AppHandle,
        consent: bool,
        consent_context: Option<String>,
        consent_notice: Option<Value>,
        account_consent: Option<bool>,
    ) -> Result<Value, String> {
        let by_account = !consent && account_consent == Some(true);
        if !consent && !by_account {
            return Err("Explicit consent is required to synchronize profile, sea service and all attached files".into());
        }
        if !by_account {
            validate_consent(consent_notice.as_ref())?;
        }
        tauri::async_runtime::spawn_blocking(move||{
            let state=app.state::<AppState>();let _single=state.sync_worker.lock().unwrap_or_else(|e|e.into_inner());
            let(path,vault,epoch,parent,device)=prepare_enable(&state,consent_context.as_deref())?;
            let notice=if by_account{None}else{Some(validate_consent(consent_notice.as_ref())?)};
            let(s,v)=http_json(client()?.post(api("/api/app/vault-token")).bearer_auth(&parent).json(&grant_body(&device,notice)))?;
            if s!=200{return Err(consent_response_error(s,&v))}
            let account=text(&v,"account_id");let token=text(&v,"token");
            if v["schema"]!=1||text(&v,"scope")!="seafarer-profile+vault"||text(&v,"device_id")!=device||account.is_empty()||token.is_empty(){return Err("Invalid account binding response".into())}
            validate_receipt(&v["consent_receipt"],account,&device,notice)?;
            let path_lock=state.vault_path.lock().unwrap_or_else(|e|e.into_inner());let conn=state.conn.lock().unwrap_or_else(|e|e.into_inner());let conn=conn.as_ref().ok_or("Vault closed")?;
            if path_lock.as_ref()!=Some(&path)||state.sync_epoch.load(Ordering::SeqCst)!=epoch||db::get_vault_info_value(conn,"sync_vault_uuid").as_deref()!=Some(&vault)||super::super::app_login::stored_user_token(conn).as_deref()!=Some(&parent){return Err("Vault or login changed during consent".into())}
            if let Some(bound)=db::get_vault_info_value(conn,"sync_account_id").filter(|s|!s.is_empty()){if bound!=account{return Err("This local profile belongs to another sync account. Open or create a separate profile.".into())}}
            let parent_hash=digest(parent.as_bytes());transaction(conn,||{for(k,val)in [("sync_account_id",account),("sync_token",token),("sync_consent_receipt",v["consent_receipt"].to_string().as_str()),("sync_enabled","1"),("sync_parent_hash",parent_hash.as_str()),("sync_state","pending")]{db::set_vault_info(conn,k,val).map_err(err)?;}status(conn)})
        }).await.map_err(err)?
    }
    #[tauri::command]
    pub fn disable_account_sync(state: State<AppState>) -> Result<Value, String> {
        invalidate(&state);
        let conn = state.conn.lock().unwrap_or_else(|e| e.into_inner());
        let conn = conn.as_ref().ok_or("No vault open")?;
        db::set_vault_info(conn, "sync_enabled", "0").map_err(err)?;
        db::set_vault_info(conn, "sync_token", "").map_err(err)?;
        db::set_vault_info(conn, "sync_state", "disabled").map_err(err)?;
        status(conn)
    }
    #[tauri::command]
    pub async fn sync_account_now(app: tauri::AppHandle) -> Result<Value, String> {
        tauri::async_runtime::spawn_blocking(move || run_sync(&app.state::<AppState>()))
            .await
            .map_err(err)?
    }
    #[tauri::command]
    pub async fn resolve_account_sync_conflict(
        app: tauri::AppHandle,
        kind: String,
        id: String,
        choice: String,
        revision: u64,
    ) -> Result<Value, String> {
        if !KINDS.contains(&kind.as_str())
            || !valid_id(&id)
            || !["local", "remote"].contains(&choice.as_str())
        {
            return Err("Invalid conflict resolution".into());
        }
        tauri::async_runtime::spawn_blocking(move || {
            let state = app.state::<AppState>();
            let _single = state.sync_worker.lock().unwrap_or_else(|e| e.into_inner());
            let pin = pin(&state)?;
            let client = client()?;
            let (_, manifest) = manifest(&client, &pin)?;
            let remote = manifest
                .get(&key(&kind, &id))
                .ok_or("Remote entity disappeared")?;
            let local = pinned(&state, &pin, |conn, root| {
                let known = ledger(conn, &pin.account)?;
                let entry = known
                    .get(&key(&kind, &id))
                    .ok_or("Conflict no longer exists")?;
                if entry["conflict"].is_null()
                    || entry["conflict"]["remote"]["revision"].as_u64() != Some(revision)
                    || remote["revision"].as_u64() != Some(revision)
                {
                    return Err("Conflict changed. Refresh before choosing a version.".into());
                }
                Ok(current_entity(&scan(conn, root, &pin.account)?, &kind, &id))
            })?;
            if choice == "remote" {
                apply_remote(&state, &pin, &client, remote, &content_hash(&local))?;
            } else {
                keep_local_choice(&state, &pin, remote, &local, revision)?;
            }
            pinned(&state, &pin, |conn, _| status(conn))
        })
        .await
        .map_err(err)?
    }

    #[cfg(test)]
    mod sync_tests {
        use super::*;
        fn fixture() -> (PathBuf, Connection) {
            let path = std::env::current_dir()
                .unwrap()
                .join("../scratchpad/one-account-sync-20260913")
                .join(uid());
            fs::create_dir_all(&path).unwrap();
            let conn = db::open_db(&path).unwrap();
            db::set_vault_info(&conn, "account_type", "seafarer").unwrap();
            (path, conn)
        }
        fn consent_fixture() -> (PathBuf, AppState) {
            let (root, conn) = fixture();
            db::set_vault_info(&conn, "skipi_user_token", "synthetic-parent-consent").unwrap();
            let state = AppState {
                conn: std::sync::Mutex::new(Some(conn)),
                vault_path: std::sync::Mutex::new(Some(root.clone())),
                login_pending: std::sync::Mutex::new(None),
                sync_epoch: std::sync::atomic::AtomicU64::new(0),
                sync_worker: std::sync::Mutex::new(()),
            };
            (root, state)
        }
        fn restore_fixture() -> (PathBuf, std::sync::Arc<AppState>, String) {
            let (root, conn) = fixture();
            drop(conn);
            let pending = super::super::super::app_login::PendingLogin {
                token: "synthetic-parent".into(),
                email: "synthetic@example.invalid".into(),
                login_at: "synthetic".into(),
                account_id: Some("synthetic-account".into()),
                role: "seafarer",
            };
            let context = restore_context(&pending, 0);
            (
                root,
                std::sync::Arc::new(AppState {
                    conn: std::sync::Mutex::new(None),
                    vault_path: std::sync::Mutex::new(None),
                    login_pending: std::sync::Mutex::new(Some(pending)),
                    sync_epoch: std::sync::atomic::AtomicU64::new(0),
                    sync_worker: std::sync::Mutex::new(()),
                }),
                context,
            )
        }
        fn restore_server(
            state: std::sync::Arc<AppState>,
            scenario: &'static str,
        ) -> (
            String,
            std::sync::Arc<std::sync::Mutex<Vec<String>>>,
            std::sync::Arc<std::sync::atomic::AtomicBool>,
            std::thread::JoinHandle<()>,
        ) {
            use std::io::Write;
            use std::net::TcpListener;
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            listener.set_nonblocking(true).unwrap();
            let base = format!("http://{}", listener.local_addr().unwrap());
            let requests = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
            let seen = requests.clone();
            let stop = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
            let stopped = stop.clone();
            let task = std::thread::spawn(move || {
                let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
                while !stopped.load(Ordering::SeqCst) && std::time::Instant::now() < deadline {
                    let Ok((mut stream, _)) = listener.accept() else {
                        std::thread::sleep(std::time::Duration::from_millis(5));
                        continue;
                    };
                    stream
                        .set_read_timeout(Some(std::time::Duration::from_secs(2)))
                        .unwrap();
                    let mut input = Vec::new();
                    let mut chunk = [0u8; 4096];
                    loop {
                        let n = stream.read(&mut chunk).unwrap();
                        if n == 0 {
                            break;
                        }
                        input.extend_from_slice(&chunk[..n]);
                        if let Some(end) = input.windows(4).position(|w| w == b"\r\n\r\n") {
                            let header = String::from_utf8_lossy(&input[..end]);
                            let length = header
                                .lines()
                                .find_map(|l| {
                                    l.to_ascii_lowercase()
                                        .strip_prefix("content-length:")
                                        .and_then(|n| n.trim().parse::<usize>().ok())
                                })
                                .unwrap_or(0);
                            if input.len() >= end + 4 + length {
                                break;
                            }
                        }
                    }
                    let header = String::from_utf8_lossy(&input);
                    let first = header.lines().next().unwrap().to_string();
                    seen.lock().unwrap().push(first.clone());
                    // Any accidental entity PUT/DELETE is a hard test tripwire.
                    assert!(
                        first.starts_with("GET ") || first.starts_with("POST /api/app/vault-token "),
                        "unexpected upload {first}"
                    );
                    let mut code = "200 OK";
                    let bytes = if first.starts_with("POST ") {
                        let start = input.windows(4).position(|w| w == b"\r\n\r\n").unwrap() + 4;
                        let body: Value = serde_json::from_slice(&input[start..]).unwrap();
                        if scenario == "account" {
                            assert_eq!(body["consent_account"], true, "joins under the account's consent");
                            assert!(body["consent"].is_null(), "no notice is claimed for a device that did not show it");
                        } else {
                            assert_eq!(body["consent"],current_notice());
                        }
                        json!({"consent_receipt":if scenario=="missing-receipt"{Value::Null}else{test_receipt("synthetic-account",body["device_id"].as_str().unwrap())},"schema":1,"scope":"seafarer-profile+vault","device_id":body["device_id"],"account_id":if scenario=="foreign"{"foreign-account"}else{"synthetic-account"},"token":"synthetic-child"}).to_string().into_bytes()
                    } else if first.contains("/manifest ") {
                        if scenario == "race" {
                            state.sync_epoch.fetch_add(1, Ordering::SeqCst);
                        }
                        let mut p = entity(
                            "profile",
                            "main",
                            if scenario == "empty" {
                                json!({})
                            } else {
                                json!({"personal_first_name":"Cloud193","personal_surname":"Preserve","stcw_level":"management","vessel_category":"oil_tanker","position":"master"})
                            },
                            Value::Null,
                        );
                        p["revision"] = json!(2);
                        let mut d = wire_doc("original-doc", Some(b"synthetic-pdf-bytes"));
                        let templates = crate::profiles::required_docs_for_profile(
                            crate::profiles::StcwLevel::from_id("management").unwrap(),
                            "oil_tanker",
                            "master",
                        );
                        d["data"]["template_id"] = json!(templates[0].id);
                        assert!(templates[0].has_expiry, "fixture must differ from canonical expiry");
                        let entities = if scenario == "empty" {
                            vec![p]
                        } else if scenario == "partial" {
                            vec![p, d, wire_doc("second-doc", Some(b"synthetic-pdf-bytes"))]
                        } else {
                            vec![p, d]
                        };
                        if scenario == "offline" {
                            code = "503 Service Unavailable";
                        }
                        json!({"schema":1,"account_id":"synthetic-account","complete":scenario!="incomplete","generation":3,"entities":entities}).to_string().into_bytes()
                    } else {
                        if scenario == "late-race" {
                            state.sync_epoch.fetch_add(1, Ordering::SeqCst);
                        }
                        if scenario == "corrupt" || (scenario == "partial" && first.contains("second-doc"))
                        {
                            b"wrong-blob".to_vec()
                        } else {
                            b"synthetic-pdf-bytes".to_vec()
                        }
                    };
                    let response=format!("HTTP/1.1 {code}\r\nContent-Length: {}\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n",bytes.len());
                    stream.write_all(response.as_bytes()).unwrap();
                    stream.write_all(&bytes).unwrap();
                }
            });
            (base, requests, stop, task)
        }
        #[test]
        fn restore_http_is_pull_only_atomic_and_preserves_parked_login_on_failures() {
            for scenario in [
                "success",
                "empty",
                "incomplete",
                "offline",
                "foreign",
                "missing-receipt",
                "corrupt",
                "partial",
                "race",
                "late-race",
            ] {
                let (root, state, context) = restore_fixture();
                let original = state.login_pending.lock().unwrap().clone();
                let (base, requests, stop, task) = restore_server(state.clone(), scenario);
                let result = restore_from_account(&state, &root.join("restores"), true, Some(&current_notice()), &context, &base);
                stop.store(true, Ordering::SeqCst);
                task.join().unwrap();
                let seen = requests.lock().unwrap();
                assert!(seen
                    .iter()
                    .all(|r| r.starts_with("GET ") || r.starts_with("POST /api/app/vault-token ")));
                if scenario == "missing-receipt" { assert_eq!(seen.len(),1,"no protected GET before valid receipt"); }
                if scenario == "success" {
                    assert_eq!(result.as_ref().unwrap()["outcome"], "restored");
                    assert!(state.login_pending.lock().unwrap().is_none());
                    let path = state.vault_path.lock().unwrap().clone().unwrap();
                    assert!(path.starts_with(root.join("restores")));
                    let lock = state.conn.lock().unwrap();
                    let c = lock.as_ref().unwrap();
                    let docs = db::get_all_docs(c).unwrap();
                    let imported = docs.iter().find(|d| d.id == "original-doc").unwrap();
                    let template = imported.template_id.clone().unwrap();
                    assert_eq!(imported.notes.as_deref(),Some("preserved notes"),"profile reconciliation must preserve authoritative imported notes");
                    assert_eq!(imported.title,"Same title");
                    assert!(!imported.has_expiry, "imported expiry policy differs from canonical template");
                    assert_eq!(imported.regulatory_basis.as_deref(),Some("custom basis"));
                    assert_eq!(
                        docs.iter()
                            .filter(|d| d.template_id.as_deref() == Some(&template))
                            .count(),
                        1,
                        "profile-last does not duplicate imported template"
                    );
                    let before = ledger(c, "synthetic-account").unwrap();
                    assert_eq!(before["document:original-doc"]["baseline"]["revision"], 1);
                    let e = scan(c, &path, "synthetic-account").unwrap()["document:original-doc"].clone();
                    assert_eq!(
                        fs::read(local_file(c, &path, &e).unwrap()).unwrap(),
                        b"synthetic-pdf-bytes"
                    );
                    drop(lock);
                    drop(state.conn.lock().unwrap().take());
                    let reopened = db::open_db(&path).unwrap();
                    let c = &reopened;
                    super::super::super::profile::ensure_profile_templates(c, &path).unwrap();
                    let after_docs=db::get_all_docs(c).unwrap();let after_import=after_docs.iter().find(|d|d.id=="original-doc").unwrap();
                    assert_eq!(after_import.notes.as_deref(),Some("preserved notes"),"normal reopen must preserve imported notes");
                    assert_eq!(after_import.title,"Same title");
                    assert!(!after_import.has_expiry, "SQL reopen + template reconciliation preserves imported expiry policy");
                    assert_eq!(after_import.regulatory_basis.as_deref(),Some("custom basis"));
                    assert_eq!(
                        ledger(c, "synthetic-account").unwrap(),
                        before,
                        "normal reopen reconciliation retains imported revisions"
                    );
                    assert_eq!(
                        db::get_all_docs(c)
                            .unwrap()
                            .iter()
                            .filter(|d| d.template_id.as_deref() == Some(&template))
                            .count(),
                        1
                    );
                } else {
                    if scenario == "empty" {
                        assert_eq!(result.unwrap()["outcome"], "empty");
                    } else {
                        assert!(result.is_err(), "{scenario} is an error, never empty");
                    }
                    assert!(state.conn.lock().unwrap().is_none());
                    assert!(state.vault_path.lock().unwrap().is_none());
                    assert_eq!(*state.login_pending.lock().unwrap(), original);
                    assert!(
                        !root.join("restores").exists()
                            || fs::read_dir(root.join("restores"))
                                .unwrap()
                                .next()
                                .is_none(),
                        "failed staging is removed"
                    );
                }
                drop(seen);
                drop(state);
                fs::remove_dir_all(root).unwrap();
            }
        }
        // Owner 24.11: a second device of an account that already consented downloads it without a
        // consent window — the request carries no notice claim, only `consent_account`.
        #[test]
        fn restore_under_account_consent_shows_no_notice_and_downloads() {
            let (root, state, context) = restore_fixture();
            let (base, requests, stop, task) = restore_server(state.clone(), "account");
            let result = restore_with_grant(&state, &root.join("restores"), None, &context, &base);
            stop.store(true, Ordering::SeqCst);
            task.join().unwrap();
            assert_eq!(result.unwrap()["outcome"], "restored");
            assert!(requests.lock().unwrap().iter().any(|r| r.starts_with("POST /api/app/vault-token ")));
            assert!(state.login_pending.lock().unwrap().is_none());
            drop(state);
            fs::remove_dir_all(root).unwrap();
        }
        // Owner 02.12.2026: a brand-new account filled in its first profile and got «This item changed
        // since you opened it». Nobody had edited it: the first completed sync wrote the derived
        // `personal_ready_for_offers = "false"` (and a pulled empty profile writes "" into every key)
        // into a cache where those keys did not exist yet — and that alone moved the revision.
        #[test]
        fn a_sync_that_changes_nothing_does_not_move_the_profile_revision() {
            let conn = Connection::open_in_memory().unwrap();
            conn.execute_batch("CREATE TABLE vault_info(key TEXT PRIMARY KEY,value TEXT)").unwrap();
            let opened = edit_revision(&conn, "profile", "main").unwrap();
            db::set_vault_info(&conn, "personal_ready_for_offers", "false").unwrap();
            assert_eq!(edit_revision(&conn, "profile", "main").unwrap(), opened, "the derived flag written by a finished sync is not an edit");
            for k in PROFILE_WIRE_KEYS.iter().chain(EXTRA_PROFILE.iter()) {
                if *k != "personal_ready_for_offers" {
                    db::set_vault_info(&conn, k, "").unwrap();
                }
            }
            assert_eq!(edit_revision(&conn, "profile", "main").unwrap(), opened, "an empty value is the same as no value");
            assert!(require_edit_revision(&conn, "profile", "main", Some(&json!(opened))).is_ok());
            db::set_vault_info(&conn, "personal_surname", "Other Device").unwrap();
            assert_ne!(edit_revision(&conn, "profile", "main").unwrap(), opened, "a real edit still moves it");
            let edited = edit_revision(&conn, "profile", "main").unwrap();
            db::set_vault_info(&conn, "personal_ready_for_offers", "true").unwrap();
            assert_ne!(edit_revision(&conn, "profile", "main").unwrap(), edited, "switching «ready for offers» on is a change");
        }
        #[test]
        fn grant_body_claims_a_notice_only_when_it_was_shown() {
            let shown = grant_body("dev-1", Some(&current_notice()));
            assert_eq!(shown["consent"], current_notice());
            assert!(shown["consent_account"].is_null());
            let joined = grant_body("dev-1", None);
            assert_eq!(joined["consent_account"], true);
            assert!(joined["consent"].is_null());
            assert_eq!(joined["consent_vault"], true);
            assert_eq!(joined["device_id"], "dev-1");
        }
        // Case 222: the text changed to v2; a device that consented under v1 keeps synchronizing,
        // a new consent is given under v2, and the server is told this app knows both texts.
        #[test]
        fn receipts_of_both_notice_texts_are_valid_and_the_server_is_told_so() {
            assert_eq!(current_notice()["notice_version"], "seafarer-sync-2026-12-02-v2");
            assert!(validate_receipt(&test_receipt("acc", "dev"), "acc", "dev", None).is_ok());
            let mut old = test_receipt("acc", "dev");
            old["notice_version"] = json!(CONSENT_VERSION_V1);
            old["notice_sha256"] = json!(consent_hash(CONSENT_VERSION_V1, "en").unwrap());
            assert!(validate_receipt(&old, "acc", "dev", None).is_ok());
            let mut mixed = old.clone();
            mixed["notice_sha256"] = json!(consent_hash(CONSENT_VERSION, "en").unwrap());
            assert!(validate_receipt(&mixed, "acc", "dev", None).is_err(), "a hash of another text is not a consent");
            let mut unknown = old.clone();
            unknown["notice_version"] = json!("seafarer-sync-2099-v9");
            assert!(validate_receipt(&unknown, "acc", "dev", None).is_err());
            for body in [grant_body("dev", None), grant_body("dev", Some(&current_notice()))] {
                assert_eq!(body["consent_versions"], json!([CONSENT_VERSION, CONSENT_VERSION_V1]));
            }
        }
        #[test]
        fn restore_cancel_stale_context_and_existing_profile_do_not_start_http() {
            let (root, state, context) = restore_fixture();
            assert!(restore_from_account(
                &state,
                &root.join("restores"),
                false,
                Some(&current_notice()),
                &context,
                "http://127.0.0.1:1"
            )
            .is_err());
            assert!(restore_from_account(
                &state,
                &root.join("restores"),
                true,
                Some(&current_notice()),
                "stale",
                "http://127.0.0.1:1"
            )
            .unwrap_err()
            .contains("Account changed"));
            *state.vault_path.lock().unwrap() = Some(root.clone());
            assert!(restore_from_account(
                &state,
                &root.join("restores"),
                true,
                Some(&current_notice()),
                &context,
                "http://127.0.0.1:1"
            )
            .unwrap_err()
            .contains("Close the current profile"));
            assert!(!root.join("restores").exists());
            assert!(state.login_pending.lock().unwrap().is_some());
            drop(state);
            fs::remove_dir_all(root).unwrap();
        }
        #[test]
        fn sign_in_opens_this_accounts_cache_from_the_device_and_never_anothers() {
            // Case 582: no server behind the address — whatever opens, opens from the device.
            let dead = "http://127.0.0.1:1";
            let (root, state, context) = restore_fixture();
            let parent = root.join("vaults");
            let cache = |name: &str, account: &str, consent: bool, demo: bool| {
                let dir = parent.join(name);
                fs::create_dir_all(&dir).unwrap();
                let c = db::open_db(&dir).unwrap();
                db::set_vault_info(&c, "account_type", "seafarer").unwrap();
                db::set_vault_info(&c, "sync_account_id", account).unwrap();
                db::set_vault_info(&c, "personal_surname", name).unwrap();
                if consent { grant_fixture_consent(&c, account); }
                if demo { db::set_vault_info(&c, "is_demo", "1").unwrap(); }
                dir
            };
            cache("another-account", "foreign-account", true, false);
            cache("own-without-consent", "synthetic-account", false, false);
            cache("own-demo", "synthetic-account", true, true);
            let dirs = || fs::read_dir(&parent).unwrap().count();
            assert!(restore_with_grant(&state, &parent, None, &context, dead).is_err(),
                "nothing of this account with consent on the device: the download is the only way in");
            assert!(state.conn.lock().unwrap().is_none() && state.vault_path.lock().unwrap().is_none());
            assert!(state.login_pending.lock().unwrap().is_some());
            assert_eq!(dirs(), 3);
            let own = cache("own", "synthetic-account", true, false);
            {
                let c = db::open_db(&own).unwrap();
                for (k, v) in [("sync_token", "stale-child"), ("sync_enabled", "1"), ("skipi_user_token", "stale-parent")] {
                    db::set_vault_info(&c, k, v).unwrap();
                }
            }
            let opened = restore_with_grant(&state, &parent, None, &context, dead).unwrap();
            assert_eq!(opened["outcome"], "restored");
            assert_eq!(opened["cached"], true);
            assert_eq!(state.vault_path.lock().unwrap().as_deref(), Some(own.as_path()));
            assert!(state.login_pending.lock().unwrap().is_none());
            assert_eq!(state.sync_epoch.load(Ordering::SeqCst), 1);
            assert_eq!(dirs(), 4, "no new directory is made for an account already on the device");
            {
                let guard = state.conn.lock().unwrap();
                let c = guard.as_ref().unwrap();
                let v = |k: &str| db::get_vault_info_value(c, k).unwrap_or_default();
                assert_eq!(v("personal_surname"), "own");
                assert_eq!(v("skipi_user_token"), "synthetic-parent");
                assert_eq!(v("skipi_user_email"), "synthetic@example.invalid");
                assert_eq!(v("sync_account_id"), "synthetic-account");
                assert_eq!((v("sync_token"), v("sync_enabled")), (String::new(), String::new()),
                    "the device link of an earlier session is not carried into this one");
            }
            drop(state);
            fs::remove_dir_all(root).unwrap();
        }
        #[test]
        fn consent_status_is_read_only_and_requires_vault_and_login() {
            let (root, state) = consent_fixture();
            let changes = || state.conn.lock().unwrap().as_ref().unwrap().total_changes();
            let before = changes();
            let first = consent_status(&state).unwrap();
            assert_eq!(first, consent_status(&state).unwrap());
            assert_eq!(first["profile_open"], true);
            assert_eq!(first["logged_in"], true);
            let context = first["consent_context"].as_str().unwrap();
            assert_eq!(context.len(), 64);
            assert!(context.bytes().all(|b| b.is_ascii_hexdigit()));
            assert_eq!(before, changes(), "GET cannot create device ID or vault UUID");
            *state.vault_path.lock().unwrap() = None;
            assert!(consent_status(&state).unwrap()["consent_context"].is_null());
            assert!(prepare_enable(&state, Some(context)).is_err());
            *state.vault_path.lock().unwrap() = Some(root.clone());
            db::set_vault_info(state.conn.lock().unwrap().as_ref().unwrap(), "skipi_user_token", "").unwrap();
            let before = changes();
            assert!(consent_status(&state).unwrap()["consent_context"].is_null());
            assert!(prepare_enable(&state, Some(context)).is_err());
            assert_eq!(before, changes());
            assert_eq!(consent_status(&state).unwrap()["logged_in"], false);
            *state.conn.lock().unwrap() = None;
            *state.login_pending.lock().unwrap() = Some(super::super::super::app_login::PendingLogin {
                token: "synthetic-parked-secret".into(), email: "synthetic@example.invalid".into(),
                login_at: "synthetic".into(), account_id: Some("synthetic-account".into()),
                role: "seafarer",
            });
            let no_vault = consent_status(&state).unwrap();
            assert_eq!(no_vault["profile_open"], false);
            assert_eq!(no_vault["logged_in"], true, "parked login is still a signed-in account");
            assert!(no_vault["restore_context"].as_str().is_some_and(|s|s.len()==64));
            assert!(!no_vault.to_string().contains("synthetic-parked-secret"));
            assert!(consent_status(&state).unwrap()["consent_context"].is_null());
            assert!(prepare_enable(&state, Some(context)).is_err());
            drop(state);
            fs::remove_dir_all(root).unwrap();
        }
        #[test]
        fn consent_context_race_rejects_before_writes_or_http() {
            for change in ["path", "epoch", "parent", "missing", "empty"] {
                let (root, state) = consent_fixture();
                let first = consent_status(&state).unwrap();
                let second = consent_status(&state).unwrap();
                assert_eq!(first["consent_context"], second["consent_context"]);
                let captured = first["consent_context"].as_str().unwrap();
                // The UI has just reread the context. Change it before the real
                // enable preparation; the HTTP continuation is an inert stub.
                match change {
                    "path" => *state.vault_path.lock().unwrap() = Some(root.join("other")),
                    "epoch" => { invalidate(&state); },
                    "parent" => db::set_vault_info(state.conn.lock().unwrap().as_ref().unwrap(), "skipi_user_token", "synthetic-other-parent").unwrap(),
                    _ => {},
                }
                let supplied = match change { "missing" => None, "empty" => Some(""), _ => Some(captured) };
                let before = state.conn.lock().unwrap().as_ref().unwrap().total_changes();
                let mut http_calls = 0;
                let result = prepare_enable(&state, supplied).map(|_| { http_calls += 1; });
                assert!(result.is_err(), "{change}");
                assert_eq!(http_calls, 0, "{change}: rejected preparation never reaches HTTP");
                {
                let conn = state.conn.lock().unwrap();
                let conn = conn.as_ref().unwrap();
                assert_eq!(before, conn.total_changes(), "{change}: no DB writes");
                assert!(db::get_vault_info_value(conn, "sync_device_id").is_none());
                assert!(db::get_vault_info_value(conn, "sync_vault_uuid").is_none());
                }
                drop(state);
                fs::remove_dir_all(root).unwrap();
            }
        }
        #[test]
        fn consent_context_accepts_only_current_exact_path_epoch_and_parent() {
            let (root, state) = consent_fixture();
            let current = consent_status(&state).unwrap();
            let captured = current["consent_context"].as_str().unwrap();
            let prepared = prepare_enable(&state, Some(captured)).unwrap();
            assert_eq!(prepared.0, root);
            assert_eq!(prepared.2, 0);
            assert_eq!(prepared.3, "synthetic-parent-consent");
            assert!(valid_id(&prepared.1) && valid_id(&prepared.4));
            assert_eq!(consent_status(&state).unwrap()["consent_context"], captured);
            assert_ne!(consent_context(Path::new("ab"), 0, "c"), consent_context(Path::new("a"), 0, "bc"));
            #[cfg(unix)] {
                use std::os::unix::ffi::OsStrExt;
                let a = Path::new(std::ffi::OsStr::from_bytes(b"path-\xff"));
                let b = Path::new(std::ffi::OsStr::from_bytes(b"path-\xfe"));
                assert_eq!(a.to_string_lossy(), b.to_string_lossy());
                assert_ne!(consent_context(a, 0, "parent"), consent_context(b, 0, "parent"));
            }
            drop(state);
            fs::remove_dir_all(root).unwrap();
        }
        fn wire_doc(id: &str, bytes: Option<&[u8]>) -> Value {
            let mut e=entity("document",id,json!({"category":"Other","title":"Same title","valid_from":null,"valid_to":null,"issued_by":null,"doc_number":null,"notes":"preserved notes","field_statuses":"{\"doc_number\":\"verified\"}","regulatory_basis":"custom basis","template_id":null,"has_expiry":false,"is_permanent":true,"is_national":false,"visibility":"private","created_at":null}),bytes.map(|b|json!({"sha256":digest(b),"size":b.len(),"mime":"application/msword","filename":"scan.doc"})).unwrap_or(Value::Null));
            e["revision"] = json!(1);
            e
        }
        fn test_pin(root: &Path) -> Pin {
            Pin { path: root.to_path_buf(), vault: uid(), account: "public-A".into(), token: "synthetic".into(), parent: "synthetic".into(), epoch: 0 }
        }
        // Owner 24.11 («ненужное пользовательское действие… должно быть под капотом»): the photo on the
        // phone met the account's old photo on first link and waited for a version choice in Settings.
        #[test]
        fn difference_is_settled_for_this_device_without_a_version_choice() {
            let (root, conn) = fixture();
            let pin = test_pin(&root);
            db::set_vault_info(&conn, "personal_first_name", "Device").unwrap();
            let mut remote = entity("profile", "main", json!({"personal_first_name":"QA"}), Value::Null);
            remote["revision"] = json!(1);
            // A difference recorded by an older build is settled too, not left waiting.
            let local = scan(&conn, &root, &pin.account).unwrap()["profile:main"].clone();
            record_conflict(&conn, &pin.account, &remote, "", None, &local, &remote).unwrap();
            let q = settle_conflict_queue(&conn, &root, &pin, "profile", "main", &remote).unwrap().expect("this device's version is queued");
            assert_eq!(q["request"]["expected_revision"], 1, "replaces exactly the account version it saw (CAS)");
            assert_eq!(q["request"]["data"]["personal_first_name"], "Device");
            let entry = ledger(&conn, &pin.account).unwrap()["profile:main"].clone();
            assert!(entry["conflict"].is_null(), "no version choice is left for the user");
            assert!(!entry["queued"].is_null());
            assert!(root.join("_sync").join("recovery").exists(), "the account version is kept for recovery");
            drop(conn);
            fs::remove_dir_all(root).unwrap();
        }
        // Owner 30.12 (case 1024, answer 152-1024): a phone that still held an old local profile was
        // signed in to an account whose profile had been filled in Skipi web the day before — and the
        // old profile went over the account's, nineteen fields of it, without a question.
        #[test]
        fn first_link_takes_the_accounts_filled_profile_and_photo_and_sets_the_devices_aside() {
            let (root, state, pin) = bound_fixture();
            pinned(&state, &pin, |conn, _| {
                for (k, v) in [("personal_first_name", "Device"), ("personal_surname", "Old"), ("personal_nationality", "Ukraine")] {
                    db::set_vault_info(conn, k, v).map_err(err)?;
                }
                Ok(())
            })
            .unwrap();
            let local = pinned(&state, &pin, |conn, root| scan(conn, root, &pin.account)).unwrap()["profile:main"].clone();
            let mut remote = entity("profile", "main", json!({"personal_first_name":"Account","personal_surname":"Fresh"}), Value::Null);
            remote["revision"] = json!(10);
            assert!(first_link_takes_account(&local, &remote), "the profile filled in the account wins on the first link");
            // What the first link then does: the account's profile is on the device whole, nothing is
            // queued for the server, and the device's old profile stays in recovery.
            apply_remote_bytes(&state, &pin, &remote, &content_hash(&local), None).unwrap();
            pinned(&state, &pin, |conn, root| {
                let now = scan(conn, root, &pin.account)?["profile:main"].clone();
                assert_eq!(now["data"]["personal_first_name"], "Account");
                assert_eq!(now["data"]["personal_surname"], "Fresh");
                assert_eq!(text(&now["data"], "personal_nationality"), "", "the two profiles are not mixed field by field");
                let entry = ledger(conn, &pin.account)?["profile:main"].clone();
                assert!(entry["queued"].is_null(), "nothing of the device's profile is sent to the account");
                assert_eq!(entry["baseline"]["revision"], 10);
                let kept = fs::read_dir(root.join("_sync").join("recovery")).map_err(err)?
                    .filter_map(|f| fs::read_to_string(f.ok()?.path()).ok())
                    .any(|t| t.contains("\"personal_first_name\":\"Device\"") && t.contains("\"personal_nationality\":\"Ukraine\""));
                assert!(kept, "the device's profile is set aside, not lost");
                Ok(())
            })
            .unwrap();
            // The photo follows the profile.
            let photo = |deleted: bool| {
                let mut e = entity("photo", "main", json!({}), json!({"sha256":"aa","size":3,"mime":"image/jpeg"}));
                e["deleted"] = json!(deleted);
                e["revision"] = json!(2);
                e
            };
            let device_photo = entity("photo", "main", json!({}), json!({"sha256":"bb","size":4,"mime":"image/jpeg"}));
            assert!(first_link_takes_account(&device_photo, &photo(false)), "the account's photo wins too");
            let mut no_photo = photo(true);
            no_photo["blob"] = Value::Null;
            assert!(!first_link_takes_account(&device_photo, &no_photo), "an account without a photo takes the device's");
            // Where the account has nothing of its own, the device's profile goes up as before: a new
            // account, or one that holds only the first-run answers (rank, nationality, vessel types).
            for data in [json!({}), json!({"personal_rank":"Master","personal_nationality":"Ukraine","preferred_vessel_types":"Bulk Carrier"})] {
                let mut unnamed = entity("profile", "main", data, Value::Null);
                unnamed["revision"] = json!(1);
                assert!(!first_link_takes_account(&local, &unnamed), "a profile nobody gave a name to is not «filled»");
            }
            let mut gone = deleted("profile", "main");
            gone["revision"] = json!(3);
            assert!(!first_link_takes_account(&local, &gone));
            // Documents and sea service keep the rule of 24.11.
            let mut account_doc = wire_doc("doc", None);
            account_doc["data"]["doc_number"] = json!("A-1");
            let mut device_doc = wire_doc("doc", None);
            device_doc["data"]["doc_number"] = json!("B-2");
            assert!(!first_link_takes_account(&device_doc, &account_doc));
            drop(state);
            fs::remove_dir_all(root).unwrap();
        }
        #[test]
        fn local_deletion_never_removes_a_remote_edit() {
            let (root, conn) = fixture();
            let pin = test_pin(&root);
            let mut remote = wire_doc("edited-elsewhere", None);
            remote["revision"] = json!(2);
            assert!(settle_conflict_queue(&conn, &root, &pin, "document", "edited-elsewhere", &remote).unwrap().is_none(), "the remote edit is taken, nothing is deleted on the server");
            assert!(ledger(&conn, &pin.account).unwrap().get("document:edited-elsewhere").map(|e| e["queued"].is_null()).unwrap_or(true));
            let mut gone = deleted("document", "edited-elsewhere");
            gone["revision"] = json!(3);
            assert!(settle_conflict_queue(&conn, &root, &pin, "document", "edited-elsewhere", &gone).unwrap().is_none());
            assert!(ledger(&conn, &pin.account).unwrap()["document:edited-elsewhere"]["conflict"].is_null(), "both deleted: settled");
            drop(conn);
            fs::remove_dir_all(root).unwrap();
        }
        #[test]
        fn empty_scaffold_joins_the_first_of_duplicated_account_slots() {
            let (root, conn) = fixture();
            let mut local = wire_doc("local-scaffold", None);
            for (k, v) in [("template_id", json!("passport")), ("title", json!("Passport (Travel)")), ("category", json!("Passport")), ("notes", Value::Null), ("field_statuses", Value::Null)] {
                local["data"][k] = v;
            }
            apply_entity(&conn, &root, &local, None).unwrap();
            let mut remote = BTreeMap::new();
            for id in ["dup-b", "dup-a"] {
                let mut d = local.clone();
                d["id"] = json!(id);
                remote.insert(key("document", id), d);
            }
            map_empty_framework_rows(&conn, "public-A", &remote).unwrap();
            let ids: Vec<String> = db::get_all_docs(&conn).unwrap().into_iter().map(|d| d.id).collect();
            assert_eq!(ids, vec!["dup-a".to_string()], "joined the first duplicate instead of uploading a third copy");
            drop(conn);
            fs::remove_dir_all(root).unwrap();
        }
        // Дело № 212: every new slot used to get «today + typical term» as its expiry and the
        // template's note, so it never counted as empty and each device uploaded its own copy.
        #[test]
        fn slot_seeded_by_the_app_joins_the_account_slot() {
            let (root, conn) = fixture();
            let tpl = crate::profiles::doc_template_by_title_or_id("passport").unwrap();
            let mut slot = crate::frameworks::record_from_profile_template(&tpl);
            slot.valid_to = Some("2036-11-20".into()); // what builds up to 0.4.202 wrote
            db::insert_doc(&conn, &slot).unwrap();
            let mut other = wire_doc("other-device", None);
            for (k, v) in [("template_id", json!("passport")), ("title", json!(tpl.title)), ("category", json!(tpl.category)), ("notes", json!(tpl.notes)), ("valid_to", json!("2036-11-24")), ("field_statuses", Value::Null)] {
                other["data"][k] = v;
            }
            let remote = BTreeMap::from([(key("document", "other-device"), other)]);
            map_empty_framework_rows(&conn, "public-A", &remote).unwrap();
            let ids: Vec<String> = db::get_all_docs(&conn).unwrap().into_iter().map(|d| d.id).collect();
            assert_eq!(ids, vec!["other-device".to_string()], "joined the account's slot instead of uploading a second copy");
            drop(conn);
            fs::remove_dir_all(root).unwrap();
        }
        #[test]
        fn only_a_slot_nobody_filled_counts_as_untouched() {
            let seeded = json!({"template_id":"passport","valid_from":null,"valid_to":"2036-11-20","issued_by":null,"doc_number":null,"notes":"National travel passport","field_statuses":"{}"});
            assert!(untouched_slot(&seeded), "the app's own expiry and template note are not the user's data");
            let with = |k: &str, v: Value| { let mut d = seeded.clone(); d[k] = v; d };
            assert!(!untouched_slot(&with("doc_number", json!("AB123"))));
            assert!(!untouched_slot(&with("notes", json!("my own note"))));
            assert!(!untouched_slot(&with("field_statuses", json!("{\"valid_to\":\"verified\"}"))), "a date the user confirmed");
            assert!(!untouched_slot(&with("field_statuses", json!("{\"not_applicable\":{\"reason\":\"\"}}"))));
            assert!(!untouched_slot(&with("template_id", Value::Null)), "a custom certificate is never a scaffold");
            // Yellow fever has no typical term: a date there can only come from the user.
            assert!(!untouched_slot(&json!({"template_id":"yellow_fever","valid_to":"2030-01-01"})));
        }
        #[test]
        fn an_unchanged_file_is_read_and_hashed_once_however_often_the_vault_is_inventoried() {
            // Case 535: the screens that read the local cache waited behind a sync that re-hashed
            // every document on every inventory.
            let dir = std::env::temp_dir().join(format!("skipi-535-{}", uuid::Uuid::new_v4()));
            fs::create_dir_all(&dir).unwrap();
            let file = dir.join("coc.pdf");
            fs::write(&file, b"first content").unwrap();
            let reads = || BLOB_READS.with(|n| n.get());
            let before = reads();
            let first = blob(&file, MAX_BLOB).unwrap();
            for _ in 0..25 {
                assert_eq!(blob(&file, MAX_BLOB).unwrap(), first);
            }
            assert_eq!(reads() - before, 1, "an unchanged file is read once");
            // a changed file is read again, and its new content is what is reported
            fs::write(&file, b"second content, longer").unwrap();
            let second = blob(&file, MAX_BLOB).unwrap();
            assert_ne!(second["sha256"], first["sha256"]);
            assert_eq!(second["size"], 22);
            assert_eq!(reads() - before, 2);
            // same size, later modification time: still read again
            fs::write(&file, b"SECOND content, longer").unwrap();
            let later = std::time::SystemTime::now() + std::time::Duration::from_secs(5);
            fs::File::options().write(true).open(&file).unwrap().set_modified(later).unwrap();
            let third = blob(&file, MAX_BLOB).unwrap();
            assert_ne!(third["sha256"], second["sha256"]);
            assert_eq!(reads() - before, 3);
            // a missing file is still an error, never a remembered answer
            fs::remove_file(&file).unwrap();
            assert!(blob(&file, MAX_BLOB).is_err());
            fs::remove_dir_all(dir).unwrap();
        }
        #[test]
        fn another_vault_finishing_first_does_not_lose_this_vaults_kept_answers() {
            // Case 1010: «there is something new to keep» was one flag for the process. A pass over
            // another vault that ended first cleared it, and this vault's hashes were never written —
            // so the next launch read every document again.
            let (mine, _conn) = fixture();
            let (other, _other_conn) = fixture();
            blob_kept_load(&mine);
            blob_kept_load(&other);
            fs::create_dir_all(mine.join("docs")).unwrap();
            let file = mine.join("docs/coc.pdf");
            fs::write(&file, b"content").unwrap();
            blob(&file, MAX_BLOB).unwrap();
            blob_kept_save(&other); // the other vault's pass ends first
            blob_kept_save(&mine);
            let kept = fs::read_to_string(mine.join("_sync/blob-seen.json")).expect("this vault's answers are written");
            assert!(kept.contains("docs/coc.pdf"), "{kept}");
        }
        #[test]
        fn a_new_launch_does_not_read_unchanged_documents_again() {
            // Case 535, the owner's path: close the application, open it again. What was hashed in
            // the previous run is kept in the vault and trusted while the file has not changed.
            let (root, conn) = fixture();
            let forget = |root: &Path| {
                BLOB_SEEN.get_or_init(|| Mutex::new(HashMap::new())).lock().unwrap().retain(|p, _| !p.starts_with(root));
                BLOB_KEPT.get_or_init(Default::default).lock().unwrap().0.remove(root);
            };
            fs::create_dir_all(root.join("docs")).unwrap();
            let file = root.join("docs/coc.pdf");
            fs::write(&file, b"first content").unwrap();
            let reads = || BLOB_READS.with(|n| n.get());
            let before = reads();
            let first = blob(&file, MAX_BLOB).unwrap();
            scan(&conn, &root, "a").unwrap();
            assert_eq!(reads() - before, 1);
            forget(&root); // the process ended
            scan(&conn, &root, "a").unwrap(); // the next launch inventories the vault
            assert_eq!(blob(&file, MAX_BLOB).unwrap(), first);
            assert_eq!(reads() - before, 1, "the next launch trusts what the previous one hashed");
            // new content of the same size with the modification time put back is still read again
            forget(&root);
            let modified = fs::metadata(&file).unwrap().modified().unwrap();
            std::thread::sleep(std::time::Duration::from_millis(20));
            fs::write(&file, b"OTHER content").unwrap();
            fs::File::options().write(true).open(&file).unwrap().set_modified(modified).unwrap();
            scan(&conn, &root, "a").unwrap();
            let second = blob(&file, MAX_BLOB).unwrap();
            if cfg!(unix) {
                assert_ne!(second["sha256"], first["sha256"], "kept answers never hide new content");
                assert_eq!(reads() - before, 2);
            }
            // the vault folder moved (an iPhone update moves the container): paths are kept relative
            scan(&conn, &root, "a").unwrap();
            forget(&root);
            let moved = root.with_extension("moved");
            drop(conn);
            fs::rename(&root, &moved).unwrap();
            let seen = reads();
            blob_kept_load(&moved);
            assert_eq!(blob(&moved.join("docs/coc.pdf"), MAX_BLOB).unwrap(), second);
            assert_eq!(reads(), seen);
            // a damaged file of kept answers is ignored
            forget(&moved);
            fs::write(moved.join("_sync/blob-seen.json"), b"{not json").unwrap();
            blob_kept_load(&moved);
            assert_eq!(blob(&moved.join("docs/coc.pdf"), MAX_BLOB).unwrap(), second);
            assert_eq!(reads(), seen + 1);
            fs::remove_dir_all(moved).unwrap();
        }
        #[test]
        fn legacy_sea_service_with_unknown_imo_and_empty_fields_round_trips() {
            let (root, conn) = fixture();
            let mut legacy = entity(
                "experience",
                "legacy",
                json!({"vessel_name":"","position":"","imo":null,"notes":"historic entry"}),
                Value::Null,
            );
            legacy["revision"] = json!(1);
            validate_entity(&legacy).unwrap();
            apply_entity(&conn, &root, &legacy, None).unwrap();
            let all = scan(&conn, &root, "A").unwrap();
            assert_eq!(all["experience:legacy"]["data"]["imo"], Value::Null);
            assert_eq!(all["experience:legacy"]["data"]["notes"], "historic entry");
            drop(conn);
            fs::remove_dir_all(root).unwrap();
        }
        #[test]
        fn profile_sections_and_vessel_particulars_round_trip_and_stay_out_of_an_empty_entity() {
            // tasks/097: the single seafarer profile keeps its sections in the account.
            let (root, conn) = fixture();
            let before = scan(&conn, &root, "A").unwrap();
            let empty = before["profile:main"]["data"].as_object().unwrap();
            assert!(PROFILE_DEPTH_KEYS.iter().all(|k| !empty.contains_key(*k)), "an unfilled section is not sent");
            let opened = edit_revision(&conn, "profile", "main").unwrap();
            let shore = r#"[{"company":"Demo Maritime Academy","position":"Training Coordinator"}]"#;
            let mut profile = entity(
                "profile",
                "main",
                json!({"personal_first_name":"Tymur","personal_location":"London","profile_avatar_kind":"officer",
                       "profile_avatar_stripes":"4","shore_jobs":shore}),
                Value::Null,
            );
            profile["revision"] = json!(1);
            validate_entity(&profile).unwrap();
            apply_entity(&conn, &root, &profile, None).unwrap();
            let all = scan(&conn, &root, "A").unwrap();
            let seen = all["profile:main"]["data"].as_object().unwrap();
            assert_eq!(seen["personal_location"], "London");
            assert_eq!(seen["shore_jobs"], shore);
            assert!(!seen.contains_key("education"));
            assert_ne!(edit_revision(&conn, "profile", "main").unwrap(), opened, "a section is part of the edited profile");
            let mut ship = entity(
                "experience",
                "ship",
                json!({"vessel_name":"MV Demo","position":"Master","imo":"9876543","gt":"30000","power_kw":"9480"}),
                Value::Null,
            );
            ship["revision"] = json!(1);
            validate_entity(&ship).unwrap();
            apply_entity(&conn, &root, &ship, None).unwrap();
            let all = scan(&conn, &root, "A").unwrap();
            let seen = all["experience:ship"]["data"].as_object().unwrap();
            assert_eq!((seen["gt"].as_str(), seen["power_kw"].as_str()), (Some("30000"), Some("9480")));
            assert!(!seen.contains_key("engine"));
            ship["data"].as_object_mut().unwrap().remove("gt");
            apply_entity(&conn, &root, &ship, None).unwrap();
            let listed = db::get_work_history(&conn).unwrap();
            let row = listed.iter().find(|w| w["id"] == "ship").unwrap();
            assert_eq!((row["gt"].as_str(), row["power_kw"].as_str()), (None, Some("9480")));
            drop(conn);
            fs::remove_dir_all(root).unwrap();
        }
        #[test]
        fn contract_roles_round_trip_and_a_record_without_them_keeps_its_old_shape() {
            // Case 516: technical manager (with its own IMO company number), commercial manager and
            // crewing agency belong to one contract.
            let (root, conn) = fixture();
            let mut plain = entity(
                "experience",
                "plain",
                json!({"vessel_name":"MV Plain","position":"Master","imo":"9876543"}),
                Value::Null,
            );
            plain["revision"] = json!(1);
            apply_entity(&conn, &root, &plain, None).unwrap();
            let mut roles = entity(
                "experience",
                "roles",
                json!({"vessel_name":"MV Roles","position":"Master","imo":"9876543","company":"Old Field Ltd",
                       "technical_manager":"Tech Ship Management","technical_manager_imo":"1234567",
                       "crewing_agency":"Crew Agency"}),
                Value::Null,
            );
            roles["revision"] = json!(1);
            validate_entity(&roles).unwrap();
            apply_entity(&conn, &root, &roles, None).unwrap();
            let all = scan(&conn, &root, "A").unwrap();
            let seen = &all["experience:roles"]["data"];
            assert_eq!(seen["technical_manager"], "Tech Ship Management");
            assert_eq!(seen["technical_manager_imo"], "1234567");
            assert_eq!(seen["crewing_agency"], "Crew Agency");
            assert_eq!(seen["company"], "Old Field Ltd");
            assert!(seen.get("commercial_manager").is_none(), "an empty role is not sent");
            let plain_seen = all["experience:plain"]["data"].as_object().unwrap();
            assert!(db::WORK_ROLE_KEYS.iter().all(|k| !plain_seen.contains_key(*k)));
            assert_eq!(plain_seen.len(), 12);
            // the other device cleared a role: it is cleared here
            roles["data"].as_object_mut().unwrap().remove("crewing_agency");
            apply_entity(&conn, &root, &roles, None).unwrap();
            let all = scan(&conn, &root, "A").unwrap();
            assert!(all["experience:roles"]["data"].get("crewing_agency").is_none());
            let listed = db::get_work_history(&conn).unwrap();
            let row = listed.iter().find(|w| w["id"] == "roles").unwrap();
            assert_eq!(row["technical_manager_imo"], "1234567");
            assert_eq!(row["imo"], "9876543", "the company number is kept apart from the vessel number");
            drop(conn);
            fs::remove_dir_all(root).unwrap();
        }
        #[test]
        fn private_registered_paths_never_enter_inventory_or_incoming_storage() {
            let (root, conn) = fixture();
            fs::create_dir_all(root.join("_identity")).unwrap();
            fs::write(root.join("_identity/key.doc"), b"synthetic_private_key").unwrap();
            let doc = wire_doc("malicious", None);
            apply_entity(&conn, &root, &doc, None).unwrap();
            conn.execute("UPDATE documents SET category='_identity',file_name='key.doc' WHERE id='malicious'",[]).unwrap();
            assert!(
                scan(&conn, &root, "A").is_err(),
                "private document must be rejected before reading"
            );
            conn.execute("DELETE FROM documents WHERE id='malicious'", [])
                .unwrap();
            db::set_vault_info(&conn, "personal_photo_path", "_identity/key.doc").unwrap();
            assert!(scan(&conn, &root, "A").is_err());
            db::set_vault_info(&conn, "personal_photo_path", "").unwrap();
            let mut incoming = wire_doc("new", Some(b"public"));
            incoming["data"]["category"] = json!("_identity/new-folder");
            assert!(validate_entity(&incoming).is_err());
            assert!(staged_file(&conn, &root, &incoming, Some(b"public")).is_err());
            assert!(!root.join("_identity/new-folder").exists());
            assert_eq!(
                fs::read(root.join("_identity/key.doc")).unwrap(),
                b"synthetic_private_key"
            );
            assert!(ledger(&conn, "A").unwrap().is_empty());
            drop(conn);
            fs::remove_dir_all(root).unwrap();
        }
        #[cfg(unix)]
        #[test]
        fn inward_symlinks_cannot_share_private_files_or_create_private_targets() {
            use std::os::unix::fs::symlink;
            let (root, conn) = fixture();
            fs::create_dir_all(root.join("_identity")).unwrap();
            fs::write(root.join("_identity/key.doc"), b"synthetic_private_key").unwrap();
            symlink(root.join("_identity"), root.join("Other")).unwrap();
            assert!(shareable_path(&root, "document", Path::new("Other/key.doc")).is_err());
            assert!(shareable_path(&root, "document", Path::new("Other/new/file.doc")).is_err());
            let mut incoming = wire_doc("new", Some(b"public"));
            incoming["data"]["category"] = json!("Other/new");
            assert!(staged_file(&conn, &root, &incoming, Some(b"public")).is_err());
            assert!(!root.join("_identity/new").exists());
            symlink(root.join("_identity"), root.join("_sync")).unwrap();
            assert!(recovery_metadata(&root, "document", "new", &incoming).is_err());
            assert!(!root.join("_identity/recovery").exists());
            drop(conn);
            fs::remove_dir_all(root).unwrap();
        }
        #[test]
        fn local_parent_delete_conflicts_with_remote_child_revision_without_upgrading_cas() {
            let (root, conn) = fixture();
            let mut baseline = entity(
                "experience",
                "work",
                json!({"vessel_name":"Vessel","position":"Master"}),
                Value::Null,
            );
            baseline["revision"] = json!(1);
            let mut remote = baseline.clone();
            remote["revision"] = json!(2);
            let mut local = baseline.clone();
            local["deleted"] = json!(true);
            local["data"] = Value::Null;
            // Owner 24.11: no version choice any more — a local parent deletion against a changed
            // remote revision takes the remote version (restored by apply_remote in run_sync); it
            // never queues the deletion and never upgrades the CAS revision.
            write_ledger(&conn, "A", &baseline, &content_hash(&baseline), None, None).unwrap();
            assert_eq!(local["deleted"], true, "the parent is gone locally (not in the vault)");
            let pin = Pin { path: root.clone(), vault: uid(), account: "A".into(), token: "synthetic".into(), parent: "synthetic".into(), epoch: 0 };
            assert!(
                settle_conflict_queue(&conn, &root, &pin, "experience", "work", &remote).unwrap().is_none(),
                "child revision protects unseen evidence even if parent metadata matches"
            );
            let rows = ledger(&conn, "A").unwrap();
            assert!(rows["experience:work"]["queued"].is_null(), "the deletion is not sent");
            assert_eq!(rows["experience:work"]["baseline"]["revision"], 1, "CAS revision is not upgraded");
            drop(conn);
            fs::remove_dir_all(root).unwrap();
        }
        #[test]
        fn native_apply_preserves_metadata_all_rows_word_bytes_and_replacement_recovery() {
            let (root, conn) = fixture();
            let a = wire_doc("document-A", Some(b"old DOC scan"));
            let b = wire_doc("document-B", Some(b"second DOC scan"));
            let empty = wire_doc("metadata-only", None);
            for (e, bytes) in [
                (&a, Some(b"old DOC scan".as_slice())),
                (&b, Some(b"second DOC scan".as_slice())),
                (&empty, None),
            ] {
                validate_entity(e).unwrap();
                apply_entity(&conn, &root, e, bytes).unwrap();
                write_ledger(&conn, "A", e, "", None, None).unwrap();
            }
            let all = scan(&conn, &root, "A").unwrap();
            assert_eq!(all.values().filter(|e| e["kind"] == "document").count(), 3);
            assert_eq!(
                all["document:document-A"]["data"]["notes"],
                "preserved notes"
            );
            assert_eq!(all["document:document-A"]["blob"], a["blob"]);
            let changed = wire_doc("document-A", Some(b"replacement"));
            apply_entity(&conn, &root, &changed, Some(b"replacement")).unwrap();
            assert!(fs::read_dir(root.join("_sync/recovery"))
                .unwrap()
                .any(|e| fs::read(e.unwrap().path()).ok().as_deref() == Some(b"old DOC scan")));
            let mut tombstone = deleted("document", "document-A");
            tombstone["revision"] = json!(3);
            apply_entity(&conn, &root, &tombstone, None).unwrap();
            assert!(db::get_all_docs(&conn)
                .unwrap()
                .iter()
                .all(|d| d.id != "document-A"));
            assert!(fs::read_dir(root.join("_sync/recovery"))
                .unwrap()
                .any(|e| fs::read(e.unwrap().path()).ok().as_deref() == Some(b"replacement")));
            drop(conn);
            fs::remove_dir_all(root).unwrap();
        }
        // Case 1025 (30.12.2026): documents added in Skipi web as «14.jpg» were shown on the phone as
        // «Medical · sync-0b350b6a-4546-446a-b07e-e9ac5df5f01d.jpg».
        #[test]
        fn an_attachment_from_the_account_keeps_its_name_on_the_device() {
            let (root, conn) = fixture();
            let name_of = |conn: &Connection, id: &str| db::get_all_docs(conn).unwrap().into_iter().find(|d| d.id == id).unwrap().file_name.unwrap();
            let a = wire_doc("document-A", Some(b"first scan"));
            apply_entity(&conn, &root, &a, Some(b"first scan")).unwrap();
            assert_eq!(name_of(&conn, "document-A"), "scan.doc", "the name the file had where it was added");
            // Another document with a file of the same name does not take the first one's place.
            let b = wire_doc("document-B", Some(b"second scan"));
            apply_entity(&conn, &root, &b, Some(b"second scan")).unwrap();
            assert_eq!(name_of(&conn, "document-B"), "scan (2).doc");
            assert_eq!(fs::read(root.join("Other").join("scan.doc")).unwrap(), b"first scan");
            // The same file arriving again (only the card was edited elsewhere) keeps its name.
            let mut edited = a.clone();
            edited["data"]["notes"] = json!("edited on another device");
            apply_entity(&conn, &root, &edited, Some(b"first scan")).unwrap();
            assert_eq!(name_of(&conn, "document-A"), "scan.doc");
            // A name that cannot be a file name here is made safe; one that cannot be saved at all falls back.
            for (given, kept) in [("report: final?.pdf", "report_ final_.pdf"), (".hidden.pdf", "hidden.pdf"), ("NUL.pdf", "")] {
                let mut e = wire_doc("document-C", Some(b"x"));
                e["blob"]["filename"] = json!(given);
                let stored = staged_file(&conn, &root, &e, Some(b"x")).unwrap().unwrap();
                if kept.is_empty() { assert!(technical_name(&stored), "{given} → {stored}"); } else { assert_eq!(stored, kept); }
            }
            drop(conn);
            fs::remove_dir_all(root).unwrap();
        }
        #[test]
        fn names_stored_by_an_earlier_build_are_restored_without_anything_to_send() {
            let (root, conn) = fixture();
            let mut e = wire_doc("document-A", Some(b"medical scan"));
            e["blob"]["filename"] = json!("14.jpg");
            e["blob"]["mime"] = json!("image/jpeg");
            apply_entity(&conn, &root, &e, Some(b"medical scan")).unwrap();
            // What 0.4.236 and earlier left on the device.
            let old = format!("sync-{}.jpg", uid());
            let stored = db::get_all_docs(&conn).unwrap()[0].file_name.clone().unwrap();
            fs::rename(root.join("Other").join(&stored), root.join("Other").join(&old)).unwrap();
            db::update_doc_file(&conn, "document-A", &old).unwrap();
            write_ledger(&conn, "A", &e, "", None, None).unwrap();
            let before = content_hash(&scan(&conn, &root, "A").unwrap()["document:document-A"]);
            write_ledger(&conn, "A", &e, &before, None, None).unwrap();
            restore_synced_names(&conn, &root, "A");
            assert_eq!(db::get_all_docs(&conn).unwrap()[0].file_name.as_deref(), Some("14.jpg"));
            assert_eq!(fs::read(root.join("Other").join("14.jpg")).unwrap(), b"medical scan");
            assert!(!root.join("Other").join(&old).exists());
            assert_eq!(content_hash(&scan(&conn, &root, "A").unwrap()["document:document-A"]), before, "the record itself did not change: nothing goes to the account");
            // A file the seafarer attached here under such a name, unknown to the account, is left alone.
            db::update_doc_file(&conn, "document-A", &old).unwrap();
            fs::rename(root.join("Other").join("14.jpg"), root.join("Other").join(&old)).unwrap();
            restore_synced_names(&conn, &root, "another-account");
            assert_eq!(db::get_all_docs(&conn).unwrap()[0].file_name.as_deref(), Some(old.as_str()));
            drop(conn);
            fs::remove_dir_all(root).unwrap();
        }
        #[test]
        fn opened_native_form_cannot_overwrite_background_sync() {
            let (root, conn) = fixture();
            let original = wire_doc("doc", None);
            apply_entity(&conn, &root, &original, None).unwrap();
            let displayed = Value::String(edit_revision(&conn, "document", "doc").unwrap());
            let mut incoming = original.clone();
            incoming["data"]["notes"] = json!("new value from another device");
            apply_entity(&conn, &root, &incoming, None).unwrap();
            assert!(require_edit_revision(&conn, "document", "doc", Some(&displayed)).is_err());
            assert_eq!(
                db::get_all_docs(&conn).unwrap()[0].notes.as_deref(),
                Some("new value from another device")
            );
            let fresh = Value::String(edit_revision(&conn, "document", "doc").unwrap());
            assert!(require_edit_revision(&conn, "document", "doc", Some(&fresh)).is_ok());
            drop(conn);
            fs::remove_dir_all(root).unwrap();
        }
        #[test]
        fn legacy_enabled_boolean_cannot_pin_cloud_transfer() {
            let (root, state) = consent_fixture();
            { let lock=state.conn.lock().unwrap();let c=lock.as_ref().unwrap();
              for(k,v)in[("sync_enabled","1"),("sync_account_id","public-A"),("sync_token","legacy-child")]{db::set_vault_info(c,k,v).unwrap();}
              db::set_vault_info(c,"sync_parent_hash",&digest(b"synthetic-parent-consent")).unwrap(); }
            // pin is the real run_sync entry gate; no client/socket is created.
            assert!(pin(&state).is_err(), "oldboolean must not authorize any protected HTTP");
            assert_eq!(consent_status(&state).unwrap()["enabled"],false);
            drop(state);fs::remove_dir_all(root).unwrap();
        }
        fn current_notice() -> Value {
            json!({"notice_version":CONSENT_VERSION,"notice_sha256":consent_hash(CONSENT_VERSION,"en").unwrap(),"language":"en","scope":CONSENT_SCOPE,"sync":true,"health":true})
        }
        fn test_receipt(account: &str, device: &str) -> Value {
            let mut v=current_notice();v["id"]=json!("receipt193");v["account_id"]=json!(account);v["device_id"]=json!(device);v["accepted_at"]=json!("2026-09-15T00:00:00Z");v
        }
        fn grant_fixture_consent(c: &Connection, account: &str) {
            db::set_vault_info(c,"sync_device_id","synthetic-device").unwrap();
            db::set_vault_info(c,"sync_consent_receipt",&test_receipt(account,"synthetic-device").to_string()).unwrap();
        }
        #[test]
        fn current_consent_receipt_rejects_every_binding_mutation_before_http() {
            let (root,state,_) = bound_fixture();
            for (key,value) in [("notice_version",json!("old")),("notice_sha256",json!("bad")),("scope",json!("other")),("account_id",json!("foreign")),("device_id",json!("foreign")),("health",json!(false)),("sync",json!(false)),("accepted_at",json!("bad")),("id",json!(""))] {
                {let c=state.conn.lock().unwrap();let c=c.as_ref().unwrap();let mut receipt=test_receipt("public-A","synthetic-device");receipt[key]=value;db::set_vault_info(c,"sync_consent_receipt",&receipt.to_string()).unwrap();}
                assert!(pin(&state).is_err(),"background gate rejects {key}");
                assert_eq!(consent_status(&state).unwrap()["consent_required"],true);
            }
            drop(state);fs::remove_dir_all(root).unwrap();
        }
        #[test]
        fn consent_missing_or_partial_cannot_start_restore_http() {
            let (root,state,context)=restore_fixture();
            let mut partial=current_notice();partial["health"]=json!(false);
            for notice in [None,Some(&partial)] {
                assert!(restore_from_account(&state,&root.join("restores"),true,notice,&context,"http://127.0.0.1:1").unwrap_err().contains("Current sync and health consent"));
            }
            assert!(!root.join("restores").exists());assert!(state.login_pending.lock().unwrap().is_some());
            drop(state);fs::remove_dir_all(root).unwrap();
        }
        fn bound_fixture() -> (PathBuf, AppState, Pin) {
            let (root, state) = consent_fixture();
            { let lock = state.conn.lock().unwrap(); let conn = lock.as_ref().unwrap();
              for (k, v) in [("sync_enabled", "1"), ("sync_account_id", "public-A"), ("sync_token", "synthetic-child")] { db::set_vault_info(conn, k, v).unwrap(); }
              db::set_vault_info(conn, "sync_parent_hash", &digest(b"synthetic-parent-consent")).unwrap(); grant_fixture_consent(conn,"public-A"); }
            let pin = pin(&state).unwrap();
            (root, state, pin)
        }
        #[test]
        fn restoration_keeps_selected_created_at_and_exact_tombstone_cas() {
            let (root, state, pin) = bound_fixture();
            let mut original = wire_doc("restore-doc", None);
            original["data"]["created_at"] = json!("2026-01-01T00:00:00Z");
            let mut remote = deleted("document", "restore-doc"); remote["revision"] = json!(2);
            let selected = pinned(&state, &pin, |conn, root| {
                apply_entity(conn, root, &original, None)?;
                write_ledger(conn, &pin.account, &original, "old", None, None)?;
                let selected = scan(conn, root, &pin.account)?["document:restore-doc"].clone();
                record_conflict(conn, &pin.account, &original, "old", None, &selected, &remote)?;
                Ok(selected)
            }).unwrap();
            keep_local_choice(&state, &pin, &remote, &selected, 2).unwrap();
            pinned(&state, &pin, |conn, root| {
                let entry = ledger(conn, &pin.account)?["document:restore-doc"].clone();
                let q = &entry["queued"];
                assert_eq!(entry["baseline"], remote, "retain exact tombstone independently of selected snapshot");
                assert_eq!(q["request"]["expected_revision"], 2);
                assert_eq!(q["entity"], selected);
                assert_eq!(q["request"]["data"]["created_at"], original["data"]["created_at"]);
                let mut acknowledged = selected.clone(); acknowledged["revision"] = json!(3);
                write_ledger(conn, &pin.account, &acknowledged, &acknowledged_hash(q, &acknowledged)?, None, None)?;
                let repeated = scan(conn, root, &pin.account)?;
                assert_eq!(content_hash(&repeated["document:restore-doc"]), text(&ledger(conn, &pin.account)?["document:restore-doc"], "local_hash"), "one restoration then stable repeat, no echo upload");
                Ok(())
            }).unwrap();
            drop(state); fs::remove_dir_all(root).unwrap();
        }
        #[test]
        fn acknowledgement_metadata_is_from_queued_snapshot_not_later_edit() {
            for kind in ["document", "experience_file"] {
                let mut queued = entity(kind, "new-record", json!({"created_at":null,"notes":"queued"}), Value::Null);
                let q = json!({"entity":queued,"local_hash":content_hash(&queued)});
                let mut response = queued.clone();response["revision"] = json!(1);response["data"]["created_at"] = json!("2026-01-01T00:00:00Z");
                queued["data"]["created_at"] = response["data"]["created_at"].clone();
                assert_eq!(acknowledged_hash(&q, &response).unwrap(), content_hash(&queued), "normalize only server-only created_at for {kind}");
                queued["data"]["notes"] = json!("later edit during HTTP");
                assert_ne!(acknowledged_hash(&q, &response).unwrap(), content_hash(&queued), "later edits remain dirty");
            }
        }
        #[test]
        fn restoration_rejects_stale_zero_revision_and_local_race_without_writes() {
            for change in ["zero", "stale", "local"] {
                let (root, state, pin) = bound_fixture();
                let original = wire_doc("race-doc", None);
                let mut remote = deleted("document", "race-doc"); remote["revision"] = json!(2);
                let selected = pinned(&state, &pin, |conn, root| {
                    apply_entity(conn, root, &original, None)?;
                    write_ledger(conn, &pin.account, &original, "old", None, None)?;
                    let local = scan(conn, root, &pin.account)?["document:race-doc"].clone();
                    record_conflict(conn, &pin.account, &original, "old", None, &local, &remote)?;
                    if change == "local" { conn.execute("UPDATE documents SET notes='later edit' WHERE id='race-doc'", []).map_err(err)?; }
                    Ok(local)
                }).unwrap();
                let before = state.conn.lock().unwrap().as_ref().unwrap().total_changes();
                assert!(keep_local_choice(&state, &pin, &remote, &selected, if change=="zero"{0}else if change=="stale"{1}else{2}).is_err());
                assert_eq!(before, state.conn.lock().unwrap().as_ref().unwrap().total_changes());
                assert!(!ledger(state.conn.lock().unwrap().as_ref().unwrap(), &pin.account).unwrap()["document:race-doc"]["conflict"].is_null());
                drop(state);fs::remove_dir_all(root).unwrap();
            }
        }
        #[test]
        fn inactive_binding_status_is_disabled_without_erasing_sync_history() {
            for stored in ["current", "error", "conflict"] {
                for change in ["disable", "logout", "missing_parent", "changed_parent", "missing_child"] {
                    let (root, state, pin) = bound_fixture();
                    {let lock = state.conn.lock().unwrap();let conn=lock.as_ref().unwrap();
                        db::set_vault_info(conn,"sync_state",stored).unwrap();
                        db::set_vault_info(conn,"sync_last_completed","preserved-time").unwrap();
                        db::set_vault_info(conn,"sync_error","preserved-error").unwrap();
                        let e=wire_doc("retained-doc",None);let q=json!({"request":{"mutation_id":"retained"}});
                        let conflict=json!({"remote":{"revision":2},"local":{"data":{"notes":"preserved"}}});
                        write_ledger(conn,&pin.account,&e,"hash",Some(&q),if stored=="conflict"{Some(&conflict)}else{None}).unwrap();
                        assert_eq!(status(conn).unwrap()["state"],stored,"enabled normal status unchanged");
                        match change {
                            "disable"=>db::set_vault_info(conn,"sync_enabled","0").unwrap(),
                            "logout"=>{for key in ["skipi_user_token","sync_token","sync_enabled","sync_parent_hash"]{db::set_vault_info(conn,key,"").unwrap();}},
                            "missing_parent"=>db::set_vault_info(conn,"skipi_user_token","").unwrap(),
                            "changed_parent"=>db::set_vault_info(conn,"skipi_user_token","synthetic-new-parent").unwrap(),
                            _=>db::set_vault_info(conn,"sync_token","").unwrap(),
                        }
                        let before=ledger(conn,&pin.account).unwrap();let writes=conn.total_changes();
                        let output=status(conn).unwrap();assert_eq!(output["enabled"],false);assert_eq!(output["state"],"disabled","{stored}/{change}");
                        assert_eq!(output["pending"],1);assert_eq!(output["last_completed"],"preserved-time");assert_eq!(output["error"],"preserved-error");
                        assert_eq!(output["conflicts"].as_array().unwrap().len(),if stored=="conflict"{1}else{0});
                        assert_eq!(before,ledger(conn,&pin.account).unwrap());assert_eq!(writes,conn.total_changes());
                    }
                    drop(state);fs::remove_dir_all(root).unwrap();
                }
            }
        }
        #[test]
        fn each_binding_dimension_rejects_delayed_apply_without_epoch_change() {
            for change in ["path", "vault", "account", "child", "parent", "parent_binding"] {
                let (root, state, pin) = bound_fixture();
                match change {
                    "path" => *state.vault_path.lock().unwrap() = Some(root.join("another")),
                    _ => { let lock=state.conn.lock().unwrap();let conn=lock.as_ref().unwrap();
                        let key=match change {"vault"=>"sync_vault_uuid","account"=>"sync_account_id","child"=>"sync_token","parent"=>"skipi_user_token",_=>"sync_parent_hash"};
                        db::set_vault_info(conn,key,"synthetic-changed").unwrap();
                    }
                }
                assert_eq!(state.sync_epoch.load(Ordering::SeqCst),pin.epoch);
                let before=state.conn.lock().unwrap().as_ref().unwrap().total_changes();
                assert!(pinned::<()>(&state,&pin,|_,_|panic!("{change}: stale callback must not execute")).is_err());
                assert_eq!(before,state.conn.lock().unwrap().as_ref().unwrap().total_changes());
                drop(state);fs::remove_dir_all(root).unwrap();
            }
        }
        #[test]
        fn vault_epoch_and_account_switch_reject_delayed_completion() {
            let (root, conn) = fixture();
            for (k, v) in [
                ("sync_enabled", "1"),
                ("sync_account_id", "public-A"),
                ("sync_token", "synthetic-child"),
                ("skipi_user_token", "synthetic-parent"),
            ] {
                db::set_vault_info(&conn, k, v).unwrap();
            }
            db::set_vault_info(&conn, "sync_parent_hash", &digest(b"synthetic-parent")).unwrap();
            grant_fixture_consent(&conn,"public-A");
            let state = AppState {
                conn: std::sync::Mutex::new(Some(conn)),
                vault_path: std::sync::Mutex::new(Some(root.clone())),
                login_pending: std::sync::Mutex::new(None),
                sync_epoch: std::sync::atomic::AtomicU64::new(0),
                sync_worker: std::sync::Mutex::new(()),
            };
            let original = pin(&state).unwrap();
            assert!(pinned(&state, &original, |_, _| Ok(())).is_ok());
            invalidate(&state);
            assert!(
                pinned::<()>(&state, &original, |_, _| panic!("late apply must not run")).is_err()
            );
            drop(state);
            fs::remove_dir_all(root).unwrap();
        }
        #[test]
        fn sea_service_keeps_two_evidence_files_across_imo_and_date_edits() {
            let (root, conn) = fixture();
            let mut work = entity(
                "experience",
                "work-A",
                json!({"vessel_name":"Vessel","position":"Master","imo":"1234567","sign_on":"2026-01-01","created_at":"2026-01-01T00:00:00Z"}),
                Value::Null,
            );
            work["revision"] = json!(1);
            apply_entity(&conn, &root, &work, None).unwrap();
            for (id, bytes) in [
                ("file-A", b"scan one".as_slice()),
                ("file-B", b"scan two".as_slice()),
            ] {
                let mut e = entity(
                    "experience_file",
                    id,
                    json!({"entry_id":"work-A","kind":"<manual>","created_at":null}),
                    json!({"sha256":digest(bytes),"size":bytes.len(),"mime":"application/pdf","filename":"proof.pdf"}),
                );
                e["revision"] = json!(1);
                apply_entity(&conn, &root, &e, Some(bytes)).unwrap();
                write_ledger(&conn, "A", &e, "", None, None).unwrap();
            }
            work["data"]["imo"] = json!("7654321");
            work["data"]["sign_on"] = json!("2026-06-01");
            apply_entity(&conn, &root, &work, None).unwrap();
            let all = scan(&conn, &root, "A").unwrap();
            assert_eq!(
                all.values()
                    .filter(|e| e["kind"] == "experience_file")
                    .count(),
                2
            );
            assert_eq!(
                all["experience_file:file-A"]["blob"]["sha256"],
                digest(b"scan one")
            );
            assert_eq!(
                all["experience_file:file-B"]["blob"]["sha256"],
                digest(b"scan two")
            );
            drop(conn);
            fs::remove_dir_all(root).unwrap();
        }
        #[test]
        fn profile_explicit_clear_and_ready_preference_do_not_grant_eligibility() {
            let (root, conn) = fixture();
            db::set_vault_info(&conn, "personal_first_name", "previous").unwrap();
            let mut e = entity(
                "profile",
                "main",
                json!({"personal_first_name":null,"personal_ready_for_offers":"true"}),
                Value::Null,
            );
            e["revision"] = json!(1);
            apply_entity(&conn, &root, &e, None).unwrap();
            assert_eq!(
                conn.query_row(
                    "SELECT value FROM vault_info WHERE key='personal_first_name'",
                    [],
                    |r| r.get::<_, String>(0)
                )
                .unwrap(),
                ""
            );
            assert_eq!(
                db::get_vault_info_value(&conn, "personal_ready_for_offers").as_deref(),
                Some("false")
            );
            assert_eq!(
                scan(&conn, &root, "A").unwrap()["profile:main"]["data"]
                    ["personal_ready_for_offers"],
                "true"
            );
            drop(conn);
            fs::remove_dir_all(root).unwrap();
        }
        #[test]
        fn manifest_is_all_or_nothing_and_identity_is_kind_plus_id() {
            let p = entity("profile", "main", json!({}), Value::Null);
            let mut p = p;
            p["revision"] = json!(1);
            let v = json!({"schema":1,"account_id":"public-A","generation":1,"complete":true,"entities":[p]});
            assert!(validate_manifest(&v, "public-A").is_ok());
            assert!(validate_manifest(&v, "public-B").is_err());
            let mut bad = v.clone();
            bad["complete"] = json!(false);
            assert!(validate_manifest(&bad, "public-A").is_err());
            bad = v.clone();
            let duplicate = bad["entities"][0].clone();
            bad["entities"].as_array_mut().unwrap().push(duplicate);
            assert!(validate_manifest(&bad, "public-A").is_err());
        }
        #[test]
        fn recovery_preserves_original_bytes_and_rejects_parent_traversal() {
            let (root, _conn) = fixture();
            let file = root.join("scan.pdf");
            fs::write(&file, b"original").unwrap();
            preserve_file(&root, &file).unwrap();
            fs::write(&file, b"replacement").unwrap();
            assert!(fs::read_dir(root.join("_sync/recovery"))
                .unwrap()
                .any(|e| fs::read(e.unwrap().path()).ok().as_deref() == Some(b"original")));
            assert!(safe_path(&root, Path::new("../outside")).is_err());
            fs::remove_dir_all(root).unwrap();
        }
        #[test]
        fn a_record_the_account_refuses_is_not_sent_again_as_the_refused_snapshot() {
            let (root, conn) = fixture();
            let pin = test_pin(&root);
            let bad = entity("document", "doc-1", json!({"title":"Passport","valid_from":"1003-20-24"}), Value::Null);
            let base = entity("document", "doc-1", Value::Null, Value::Null);
            let q = queue_entity(&conn, &root, &pin, &bad, &base).unwrap();
            let row = |c: &Connection| ledger(c, &pin.account).unwrap()["document:doc-1"].clone();
            assert!(!row(&conn)["queued"].is_null());
            // an answer to a snapshot that is no longer the queued one changes nothing
            let mut stale = q.clone();
            stale["request"]["mutation_id"] = json!("another");
            refused_queue(&conn, &pin.account, &stale, "bad_valid_from").unwrap();
            assert_eq!(row(&conn)["queued"]["request"]["mutation_id"], q["request"]["mutation_id"]);
            refused_queue(&conn, &pin.account, &q, "bad_valid_from\"}<x>").unwrap();
            let after = row(&conn);
            assert!(after["queued"].is_null(), "the refused snapshot is dropped");
            assert_eq!(after["baseline"], base, "what the account holds is unchanged");
            let corrected = entity("document", "doc-1", json!({"title":"Passport","valid_from":"2024-03-10"}), Value::Null);
            assert_ne!(text(&after, "local_hash"), content_hash(&corrected), "the corrected record counts as changed and is sent");
            assert_ne!(text(&after, "local_hash"), content_hash(&bad), "the record as it was counts as changed too — it is asked again, as it is then");
            let kept: Value = serde_json::from_str(&db::get_vault_info_value(&conn, "sync_last_refusal").unwrap()).unwrap();
            assert_eq!(kept, json!({"kind":"document","id":"doc-1","reason":"bad_valid_fromx"}));
            drop(conn);
            fs::remove_dir_all(root).unwrap();
        }
        #[test]
        fn queue_survives_restart_and_ack_does_not_ack_later_edit() {
            let (root, conn) = fixture();
            let local = entity(
                "profile",
                "main",
                json!({"personal_first_name":"one"}),
                Value::Null,
            );
            let base = entity("profile", "main", Value::Null, Value::Null);
            let pin = Pin {
                path: root.clone(),
                vault: uid(),
                account: "public-A".into(),
                token: "synthetic".into(),
                parent: "synthetic".into(),
                epoch: 0,
            };
            let q = queue_entity(&conn, &root, &pin, &local, &base).unwrap();
            drop(conn);
            let conn = db::open_db(&root).unwrap();
            let persisted = ledger(&conn, "public-A").unwrap();
            assert_eq!(
                persisted["profile:main"]["queued"]["request"]["mutation_id"],
                q["request"]["mutation_id"]
            );
            let mut later = local.clone();
            later["data"]["personal_first_name"] = json!("two");
            assert_ne!(text(&q, "local_hash"), content_hash(&later));
            assert!(ledger(&conn, "public-B").unwrap().is_empty());
            drop(conn);
            fs::remove_dir_all(root).unwrap();
        }

        // ── tests (failing-first RED harness for Фаза 2) ─────────────────────────

        mod tests {
            use super::super::super::*;
            use crate::db;
            use std::fs;
            use std::io::{Read, Write};
            use std::net::TcpListener;
            use std::path::PathBuf;
            use std::sync::mpsc;

            fn test_vault(name: &str) -> (PathBuf, Connection) {
                let dir = std::env::temp_dir().join(format!(
                    "skipi-accsync-test-{}-{}",
                    name,
                    uuid::Uuid::new_v4()
                ));
                fs::create_dir_all(&dir).unwrap();
                let conn = db::open_db(&dir).unwrap();
                db::set_vault_info(&conn, "account_type", "seafarer").unwrap();
                (dir, conn)
            }

            fn cleanup(dir: PathBuf, conn: Connection) {
                drop(conn);
                let _ = fs::remove_dir_all(dir);
            }

            #[test]
            fn authoritative_consent_rejection_stops_retry_and_exposes_next_step() {
                for error in ["consent_required","current_consent_required","sync_withdrawn"] { for blob in [false,true] {
                    let (root,state,pin)=super::bound_fixture();
                    let body: &'static str = match error {"consent_required"=>r#"{"error":"consent_required"}"#,"current_consent_required"=>r#"{"error":"current_consent_required"}"#,_=>r#"{"error":"sync_withdrawn"}"#};
                    let (base,received)=mock_server("HTTP/1.1 403 Forbidden",body);
                    let client=client();
                    let message=if blob {
                        super::super::download_url(&client,&pin,&super::wire_doc("consent-blob",Some(b"synthetic")),base).unwrap_err()
                    } else {super::super::http_json(client.get(&base)).unwrap_err()};
                    received.recv_timeout(std::time::Duration::from_secs(2)).unwrap();
                    super::super::record_sync_error(&state,&pin,&message).unwrap();
                    let status=super::super::consent_status(&state).unwrap();
                    assert_eq!(status["enabled"],false);assert_eq!(status["consent_required"],true);
                    assert!(super::super::pin(&state).is_err(),"next automatic attempt stops before HTTP");
                    assert!(message.contains(if error=="sync_withdrawn"{"Resume it in your account"}else{"Review the notice"}));
                    drop(state);fs::remove_dir_all(root).unwrap();
                }}
            }

            /// One-shot local HTTP mock: answers a single request with the given
            /// status line + JSON body and hands the raw request text back through
            /// the channel, so tests can assert method, path, headers and body.
            fn mock_server(
                status_line: &'static str,
                body: &'static str,
            ) -> (String, mpsc::Receiver<String>) {
                let listener = TcpListener::bind("127.0.0.1:0").unwrap();
                let addr = listener.local_addr().unwrap();
                let (tx, rx) = mpsc::channel();
                std::thread::spawn(move || {
                    let (mut stream, _) = listener.accept().unwrap();
                    let mut raw: Vec<u8> = Vec::new();
                    let mut buf = [0u8; 4096];
                    // Read headers first…
                    let header_end = loop {
                        let n = stream.read(&mut buf).unwrap_or(0);
                        if n == 0 {
                            break raw.len();
                        }
                        raw.extend_from_slice(&buf[..n]);
                        if let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
                            break pos + 4;
                        }
                    };
                    // …then the Content-Length body, if any.
                    let head = String::from_utf8_lossy(&raw[..header_end]).to_string();
                    let content_length: usize = head
                        .lines()
                        .find_map(|l| {
                            let l = l.to_ascii_lowercase();
                            l.strip_prefix("content-length:")
                                .map(|v| v.trim().parse().unwrap_or(0))
                        })
                        .unwrap_or(0);
                    while raw.len() < header_end + content_length {
                        let n = stream.read(&mut buf).unwrap_or(0);
                        if n == 0 {
                            break;
                        }
                        raw.extend_from_slice(&buf[..n]);
                    }
                    let request_text = String::from_utf8_lossy(&raw).to_string();
                    let response = format!(
                        "{status_line}\r\nContent-Type: application/json\r\n\
                         Content-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    );
                    let _ = stream.write_all(response.as_bytes());
                    let _ = tx.send(request_text);
                });
                (format!("http://{addr}"), rx)
            }

            fn client() -> reqwest::blocking::Client {
                reqwest::blocking::Client::builder()
                    .timeout(std::time::Duration::from_secs(5))
                    .build()
                    .unwrap()
            }
        }

    }
}
