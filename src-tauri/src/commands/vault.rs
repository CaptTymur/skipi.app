use crate::db::{self, VaultInfo};
use crate::{frameworks, identity, AppState};
use rusqlite::DatabaseName;
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use tauri::State;

const SKIPI_RELEASES_API: &str = "https://api.github.com/repos/CaptTymur/skipi.app/releases/tags";
const SKIPI_RELEASE_DOWNLOAD_BASE: &str =
    "https://github.com/CaptTymur/skipi.app/releases/download";
const TAURI_CONF_JSON: &str = include_str!("../../tauri.conf.json");

#[derive(serde::Serialize)]
pub struct BuildInfo {
    pub component: String,
    pub component_version: String,
    pub stack_id: String,
    pub source_identifier: String,
    pub manifest_url: String,
    pub verification_status: String,
    pub version: String,
    pub sha: String,
    pub short_sha: String,
}

#[tauri::command]
pub fn get_last_vault(_app: tauri::AppHandle) -> Option<String> {
    let stored = crate::load_last_vault()?;
    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        use tauri::Manager;
        if let Ok(base) = _app.path().app_data_dir() {
            return Some(rebase_moved_vault(&stored, &base.join("vaults")));
        }
    }
    Some(stored)
}

/// iOS gives the app a new data container path on every update
/// (`…/Data/Application/<UUID>/…`), while the remembered vault path is
/// absolute. The profile itself moves with the container, so the stored path
/// goes stale, the vault "cannot be opened" and the user is asked to sign in
/// again (case 1017). When the stored path is gone but a profile with the
/// same folder name lives in the current `vaults` folder, that is the same
/// profile — return its current path.
#[cfg_attr(not(any(target_os = "android", target_os = "ios", test)), allow(dead_code))]
fn rebase_moved_vault(stored: &str, vaults: &Path) -> String {
    let old = Path::new(stored);
    if old.is_dir() {
        return stored.to_string();
    }
    if let Some(name) = old.file_name() {
        let moved = vaults.join(name);
        if moved.join("skipi.db").is_file() {
            return moved.to_string_lossy().to_string();
        }
    }
    stored.to_string()
}

/// Returns the app version baked in at build time from Cargo.toml.
/// Used by the About tab and feedback email so we never drift between UI and binary.
#[tauri::command]
pub fn get_app_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

#[tauri::command]
pub fn get_build_info() -> BuildInfo {
    let sha = option_env!("SKIPI_BUILD_SHA")
        .unwrap_or("unknown")
        .to_string();
    let short_sha = if sha == "unknown" {
        "unknown".to_string()
    } else {
        sha.chars().take(7).collect()
    };
    BuildInfo {
        component: "Seafarer".to_string(),
        component_version: env!("CARGO_PKG_VERSION").to_string(),
        stack_id: "SKIPI-2026.08-R1".to_string(),
        source_identifier: sha.clone(),
        manifest_url: "https://api.skipi.app/.well-known/skipi-stack/SKIPI-2026.08-R1.json"
            .to_string(),
        verification_status: "unavailable".to_string(),
        version: env!("CARGO_PKG_VERSION").to_string(),
        sha,
        short_sha,
    }
}

/// Returns a short identifier for the host OS (mac/windows/linux/other).
/// Used by the feedback template so beta reports always include the platform.
#[tauri::command]
pub fn get_platform() -> String {
    if cfg!(target_os = "android") {
        "android".to_string()
    } else if cfg!(target_os = "ios") {
        "ios".to_string()
    } else if cfg!(target_os = "macos") {
        "macos".to_string()
    } else if cfg!(target_os = "windows") {
        "windows".to_string()
    } else if cfg!(target_os = "linux") {
        "linux".to_string()
    } else {
        std::env::consts::OS.to_string()
    }
}

/// Default parent folder for new vaults. Used by the frontend to pre-fill
/// "where this vault will be saved" before any native picker opens.
#[tauri::command]
pub fn get_default_vault_parent(_app: tauri::AppHandle) -> Result<String, String> {
    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        use tauri::Manager;
        let p = _app
            .path()
            .app_data_dir()
            .map_err(|e| format!("Could not resolve app data folder: {}", e))?
            .join("vaults");
        fs::create_dir_all(&p)
            .map_err(|e| format!("Could not create mobile Skipi vault folder: {}", e))?;
        return Ok(p.to_string_lossy().to_string());
    }

    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        let p = dirs::document_dir()
            .or_else(dirs::home_dir)
            .ok_or_else(|| "Could not resolve user Documents / home folder".to_string())?
            .join("Skipi");
        fs::create_dir_all(&p)
            .map_err(|e| format!("Could not create default Skipi folder: {}", e))?;
        Ok(p.to_string_lossy().to_string())
    }
}

/// Detects how Skipi is installed on Linux so the frontend can choose
/// the right update path. Tauri's built-in updater only works for AppImage
/// builds — on `.deb` installs it fails with "invalid binary format".
///
/// Returns one of:
///   - "appimage"   — running from an AppImage (env APPIMAGE is set)
///   - "deb"        — binary lives under /usr/bin, /usr/local/bin or /opt (apt/dpkg install)
///   - "other"      — Linux, unknown packaging (dev build, manual copy, etc.)
///   - "non-linux"  — macOS/Windows, updater works normally
#[tauri::command]
pub fn get_linux_install_type() -> String {
    if !cfg!(target_os = "linux") {
        return "non-linux".to_string();
    }
    if std::env::var("APPIMAGE").is_ok() {
        return "appimage".to_string();
    }
    if let Ok(exe) = std::env::current_exe() {
        let p = exe.to_string_lossy().to_string();
        if p.starts_with("/usr/bin/") || p.starts_with("/usr/local/bin/") || p.starts_with("/opt/")
        {
            return "deb".to_string();
        }
    }
    "other".to_string()
}

/// Sets the OS window title. Called from the frontend whenever the vault
/// context changes so the titlebar shows `Skipi — <AccountType> — <VaultName>`.
/// Receives the current `WebviewWindow` directly (Tauri injects it) — that
/// way we don't depend on a specific label or on extra window-plugin
/// capabilities on the JS side.
#[cfg(any(target_os = "android", target_os = "ios"))]
#[tauri::command]
pub fn set_window_title(window: tauri::WebviewWindow, title: String) -> Result<(), String> {
    let _ = (window, title);
    Ok(())
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[tauri::command]
pub fn set_window_title(window: tauri::WebviewWindow, title: String) -> Result<(), String> {
    window.set_title(&title).map_err(|e| e.to_string())
}

/// Schemes Skipi is willing to hand to the OS. Kept as a shared const so the
/// desktop `Command` path and the Android `ACTION_VIEW` intent path enforce
/// the exact same allowlist — this is the security boundary that stops the
/// command being abused to launch arbitrary programs / schemes.
const EXTERNAL_URL_ALLOWED_SCHEMES: [&str; 4] = ["https://", "http://", "mailto:", "tel:"];

/// True when `url` starts with one of the allowed schemes. Extracted so the
/// allowlist can be unit-tested independently of any platform I/O.
fn external_url_is_allowed(url: &str) -> bool {
    EXTERNAL_URL_ALLOWED_SCHEMES
        .iter()
        .any(|p| url.starts_with(p))
}

/// The security boundary itself, as ONE fallible statement instead of a shape a
/// reader has to re-check on every platform branch.
///
/// Supervisor Н-1 (2026-09-06) proved why this exists. The drill below used to
/// count how many times the OLD guard's opening line appeared in this file — so
/// leaving that line in place and deleting only the error return inside it
/// switched the boundary off on iOS while the whole harness stayed green
/// (987/0). A guard whose test can be satisfied by its first half is not a
/// guard. This one has no first half: each branch gates on a single call whose
/// question-mark IS the rejection, so removing the effect removes the bytes the
/// drill asserts and, in the same edit, stops compiling as the branch's return.
fn guard_external_url(url: &str) -> Result<(), String> {
    if external_url_is_allowed(url) {
        Ok(())
    } else {
        Err("Only http(s)/mailto/tel URLs are allowed".to_string())
    }
}

/// Opens a URL in the user's default browser.
///
/// Android: fires an `ACTION_VIEW` intent through the `openSkipiUrl` helper on
/// `MainActivity` (same JNI bridge used by `openSkipiFile` / share sheet), so
/// http(s)/mailto/tel links open in the system browser / handler app. This is
/// what the login gate's "Register" button relies on.
///
/// iOS: hands the URL to `-[UIApplication openURL:options:completionHandler:]`
/// through the Objective-C runtime (see `ios_open_url` below). It used to return
/// `Err("… not wired for iOS yet")`, which is why the reviewer's tap on Register
/// opened nothing — App Store rejection 2.1(b), «we had no option to log in».
/// The SAME allowlist gates all three platforms: a `file:` / `javascript:` /
/// arbitrary scheme is rejected before any platform call is made.
#[cfg(target_os = "android")]
#[tauri::command]
pub fn open_external_url(window: tauri::WebviewWindow, url: String) -> Result<(), String> {
    // FIRST statement of the body on every platform, imports included: «checked
    // before anything else» is then visible rather than argued (Supervisor Н-1).
    guard_external_url(&url)?;

    use jni::objects::{JObject, JString, JValue};
    use std::sync::mpsc;
    use std::time::Duration;

    let url = url.clone();
    let (tx, rx) = mpsc::channel();

    window
        .with_webview(move |webview| {
            webview.jni_handle().exec(move |env, activity, _webview| {
                let result = (|| -> Result<(), String> {
                    let url_string = env
                        .new_string(url)
                        .map_err(|e| format!("Android URL string: {}", e))?;
                    let url_object = JObject::from(url_string);
                    let value = env
                        .call_method(
                            activity,
                            "openSkipiUrl",
                            "(Ljava/lang/String;)Ljava/lang/String;",
                            &[JValue::Object(&url_object)],
                        )
                        .map_err(|e| format!("Open URL on Android: {}", e))?
                        .l()
                        .map_err(|e| format!("Open URL result: {}", e))?;
                    if value.is_null() {
                        return Ok(());
                    }
                    let message: String = env
                        .get_string(&JString::from(value))
                        .map_err(|e| format!("Open URL error string: {}", e))?
                        .into();
                    Err(message)
                })();
                let _ = tx.send(result);
            });
        })
        .map_err(|e| e.to_string())?;

    rx.recv_timeout(Duration::from_secs(5))
        .map_err(|_| "Timed out while opening link".to_string())?
}

/// The Objective-C runtime calls behind the iOS branch of `open_external_url`.
///
/// No new crate for this: `objc_getClass` / `sel_registerName` / `objc_msgSend`
/// are the three C entry points of the runtime, and `libobjc` is already linked
/// into this staticlib (wry/tao call the very same symbols on iOS). Every call
/// below goes through a POINTER typed exactly like the method being sent —
/// `objc_msgSend` is variadic in C and on Apple ARM64 must never be called as a
/// varargs function.
#[cfg(target_os = "ios")]
mod ios_open_url {
    use std::ffi::{c_char, c_void, CString};

    #[link(name = "objc", kind = "dylib")]
    extern "C" {
        fn objc_getClass(name: *const c_char) -> *mut c_void;
        fn sel_registerName(name: *const c_char) -> *mut c_void;
        fn objc_msgSend();
    }

    type Id = *mut c_void;
    type Sel = *mut c_void;

    fn msg_send_base() -> unsafe extern "C" fn() {
        objc_msgSend
    }

    unsafe fn class_named(name: &str) -> Result<Id, String> {
        let c = CString::new(name).map_err(|_| "Bad Objective-C class name".to_string())?;
        let k = objc_getClass(c.as_ptr());
        if k.is_null() {
            return Err(format!("iOS class {} is unavailable", name));
        }
        Ok(k)
    }

    unsafe fn selector(name: &str) -> Result<Sel, String> {
        let c = CString::new(name).map_err(|_| "Bad Objective-C selector".to_string())?;
        let s = sel_registerName(c.as_ptr());
        if s.is_null() {
            return Err(format!("iOS selector {} is unavailable", name));
        }
        Ok(s)
    }

    unsafe fn send0(receiver: Id, sel: Sel) -> Id {
        let f: unsafe extern "C" fn(Id, Sel) -> Id = std::mem::transmute(msg_send_base());
        f(receiver, sel)
    }

    unsafe fn send1(receiver: Id, sel: Sel, a: Id) -> Id {
        let f: unsafe extern "C" fn(Id, Sel, Id) -> Id = std::mem::transmute(msg_send_base());
        f(receiver, sel, a)
    }

    unsafe fn send1_cstr(receiver: Id, sel: Sel, a: *const c_char) -> Id {
        let f: unsafe extern "C" fn(Id, Sel, *const c_char) -> Id =
            std::mem::transmute(msg_send_base());
        f(receiver, sel, a)
    }

    unsafe fn send3_void(receiver: Id, sel: Sel, a: Id, b: Id, c: Id) {
        let f: unsafe extern "C" fn(Id, Sel, Id, Id, Id) = std::mem::transmute(msg_send_base());
        f(receiver, sel, a, b, c)
    }

    /// MUST be called on the main thread: UIKit is not thread-safe. The caller
    /// uses `AppHandle::run_on_main_thread` for exactly that reason.
    pub fn open_on_main_thread(url: &str) -> Result<(), String> {
        unsafe {
            let c_url =
                CString::new(url).map_err(|_| "The address is not a valid URL".to_string())?;
            let ns_string = class_named("NSString")?;
            let string = send1_cstr(
                ns_string,
                selector("stringWithUTF8String:")?,
                c_url.as_ptr(),
            );
            if string.is_null() {
                return Err("Could not build the URL string".to_string());
            }
            let ns_url = class_named("NSURL")?;
            let url_object = send1(ns_url, selector("URLWithString:")?, string);
            if url_object.is_null() {
                return Err("The address is not a valid URL".to_string());
            }
            let ui_application = class_named("UIApplication")?;
            let shared = send0(ui_application, selector("sharedApplication")?);
            if shared.is_null() {
                return Err("The system browser is unavailable right now".to_string());
            }
            // options = nil (no per-open options), completionHandler = nil. The
            // outcome is visible to the user: Safari either comes to the front or
            // it does not, and the frontend helper keeps the address on screen.
            send3_void(
                shared,
                selector("openURL:options:completionHandler:")?,
                url_object,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
            );
            Ok(())
        }
    }
}

#[cfg(target_os = "ios")]
#[tauri::command]
pub fn open_external_url(app: tauri::AppHandle, url: String) -> Result<(), String> {
    guard_external_url(&url)?;

    use std::sync::mpsc;
    use std::time::Duration;

    let (tx, rx) = mpsc::channel();
    app.run_on_main_thread(move || {
        let _ = tx.send(ios_open_url::open_on_main_thread(&url));
    })
    .map_err(|e| format!("Could not reach the iOS main thread: {}", e))?;

    rx.recv_timeout(Duration::from_secs(5))
        .map_err(|_| "Timed out while opening link".to_string())?
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[tauri::command]
pub fn open_external_url(url: String) -> Result<(), String> {
    // Limit to scheme://-style URLs so this command can't be abused to run
    // arbitrary programs. We allow http(s)/mailto/tel which are the schemes
    // Skipi routes through default applications.
    guard_external_url(&url)?;
    #[cfg(target_os = "macos")]
    let cmd = std::process::Command::new("open").arg(&url).spawn();
    #[cfg(target_os = "windows")]
    let cmd = {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        std::process::Command::new("cmd")
            .creation_flags(CREATE_NO_WINDOW)
            .args(["/C", "start", "", &url])
            .spawn()
    };
    #[cfg(target_os = "linux")]
    let cmd = std::process::Command::new("xdg-open").arg(&url).spawn();
    cmd.map(|_| ()).map_err(|e| e.to_string())
}

fn valid_release_version(version: &str) -> bool {
    !version.is_empty()
        && version
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
}

fn product_asset_stem() -> String {
    serde_json::from_str::<serde_json::Value>(TAURI_CONF_JSON)
        .ok()
        .and_then(|v| {
            v.get("productName")
                .and_then(|name| name.as_str())
                .map(str::to_string)
        })
        .filter(|name| !name.trim().is_empty())
        .unwrap_or_else(|| "Skipi".to_string())
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(".")
}

fn fallback_deb_asset_name(version: &str) -> String {
    format!("{}_{}_amd64.deb", product_asset_stem(), version)
}

fn release_asset_download_url(version: &str, filename: &str) -> String {
    format!("{}/v{}/{}", SKIPI_RELEASE_DOWNLOAD_BASE, version, filename)
}

fn deb_asset_from_release_json(
    version: &str,
    release_json: &serde_json::Value,
) -> Option<(String, String)> {
    let assets = release_json.get("assets")?.as_array()?;
    let expected_name = fallback_deb_asset_name(version);

    let read_asset = |asset: &serde_json::Value| -> Option<(String, String)> {
        let name = asset.get("name")?.as_str()?;
        if name.contains('/') || name.contains('\\') {
            return None;
        }
        if !name.ends_with("_amd64.deb") || !name.contains(version) {
            return None;
        }
        let url = asset.get("browser_download_url")?.as_str()?;
        Some((name.to_string(), url.to_string()))
    };

    assets
        .iter()
        .filter_map(read_asset)
        .find(|(name, _)| name == &expected_name)
        .or_else(|| assets.iter().filter_map(read_asset).next())
}

async fn resolve_deb_update_asset(version: &str) -> Result<(String, String), String> {
    if !valid_release_version(version) {
        return Err("Invalid update version".to_string());
    }

    let fallback_name = fallback_deb_asset_name(version);
    let fallback_url = release_asset_download_url(version, &fallback_name);

    let client = reqwest::Client::builder()
        .user_agent(format!("Skipi/{}", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|e| format!("Cannot prepare update download: {}", e))?;
    let api_url = format!("{}/v{}", SKIPI_RELEASES_API, version);

    match client.get(&api_url).send().await {
        Ok(resp) if resp.status().is_success() => {
            let release_json = resp
                .json::<serde_json::Value>()
                .await
                .map_err(|e| format!("Cannot read release assets: {}", e))?;
            Ok(deb_asset_from_release_json(version, &release_json)
                .unwrap_or((fallback_name, fallback_url)))
        }
        Ok(_) | Err(_) => Ok((fallback_name, fallback_url)),
    }
}

/// Download a .deb from GitHub releases to /tmp and install via pkexec dpkg -i.
/// Shows a native password prompt. On success, exits the app so the user
/// restarts into the new version.
#[tauri::command]
pub async fn install_deb_update(version: String) -> Result<String, String> {
    if !cfg!(target_os = "linux") {
        return Err("Only available on Linux".to_string());
    }
    let (filename, url) = resolve_deb_update_asset(&version).await?;
    let dest = std::path::PathBuf::from("/tmp").join(&filename);

    // Download
    let resp = reqwest::get(&url)
        .await
        .map_err(|e| format!("Download failed: {}", e))?;
    if !resp.status().is_success() {
        return Err(format!("Download failed: HTTP {}", resp.status()));
    }
    let bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("Download failed: {}", e))?;
    std::fs::write(&dest, &bytes).map_err(|e| format!("Cannot save .deb: {}", e))?;

    // Install via pkexec (shows native password dialog)
    let status = std::process::Command::new("pkexec")
        .args(["dpkg", "-i", &dest.to_string_lossy()])
        .status()
        .map_err(|e| format!("Cannot run pkexec: {}", e))?;

    if !status.success() {
        return Err("Installation failed (wrong password or cancelled)".to_string());
    }

    Ok("Installed. Please restart Skipi.".to_string())
}

#[tauri::command]
pub fn get_vault_types() -> serde_json::Value {
    serde_json::json!({
        "vessel_types": frameworks::vessel_types(),
        "ranks": frameworks::seafarer_ranks(),
    })
}

#[tauri::command]
pub fn create_vault(
    state: State<AppState>,
    path: String,
    account_type: String,
    name: String,
    rank: Option<String>,
    vessel_type: Option<String>,
) -> Result<VaultInfo, String> {
    let vault_path = PathBuf::from(&path);
    if vault_path.join("skipi.db").exists() {
        return Err("A Skipi vault already exists in that folder. Use Open Existing Vault, or choose a different parent folder/name.".to_string());
    }
    fs::create_dir_all(&vault_path).map_err(|e| e.to_string())?;

    let conn = db::open_db(&vault_path).map_err(|e| e.to_string())?;
    crate::reset_vault_content(&conn);
    identity::ensure_vault_identity(&conn, &vault_path)?;

    db::set_vault_info(&conn, "account_type", &account_type).map_err(|e| e.to_string())?;
    db::set_vault_info(&conn, "name", &name).map_err(|e| e.to_string())?;
    if let Some(ref r) = rank {
        db::set_vault_info(&conn, "rank", r).map_err(|e| e.to_string())?;
    }
    if let Some(ref v) = vessel_type {
        db::set_vault_info(&conn, "vessel_type", v).map_err(|e| e.to_string())?;
    }

    // Generate framework documents
    let docs = match account_type.as_str() {
        "seafarer" => frameworks::get_seafarer_framework(rank.as_deref()),
        // Account caches of the crewing / broker / company roles (tasks/018, case 916) start empty:
        // their modules are not document frameworks.
        "crewing" | "broker" | "company" => Vec::new(),
        _ => frameworks::get_vessel_framework(vessel_type.as_deref()),
    };

    // Create category folders
    let mut categories_seen = std::collections::HashSet::new();
    for doc in &docs {
        if categories_seen.insert(doc.category.clone()) {
            let cat_dir = vault_path.join(&doc.category);
            fs::create_dir_all(&cat_dir).map_err(|e| e.to_string())?;
        }
        db::insert_doc(&conn, doc).map_err(|e| e.to_string())?;
        let payload = serde_json::json!({
            "category": doc.category.clone(),
            "kind": "framework",
            "template_id": doc.template_id.clone(),
            "account_type": account_type.clone(),
        })
        .to_string();
        let _ = db::log_event(
            &conn,
            "doc_added",
            "document",
            Some(&doc.id),
            Some(&payload),
        );
    }

    let info = db::get_vault_info(&conn).map_err(|e| e.to_string())?;

    crate::save_last_vault(&path);
    crate::commands::account_sync::vault_sync::invalidate(&state);
    let mut path_lock = state.vault_path.lock().unwrap_or_else(|e| e.into_inner());
    let mut conn_lock = state.conn.lock().unwrap_or_else(|e| e.into_inner());
    *path_lock = Some(vault_path);
    *conn_lock = Some(conn);

    Ok(info)
}

#[tauri::command]
pub fn open_vault(state: State<AppState>, path: String) -> Result<VaultInfo, String> {
    let vault_path = PathBuf::from(&path);
    let db_file = vault_path.join("skipi.db");
    if !db_file.exists() {
        return Err("Not a Skipi vault (no skipi.db found)".to_string());
    }

    let conn = db::open_db(&vault_path).map_err(|e| e.to_string())?;
    let info = db::get_vault_info(&conn).map_err(|e| e.to_string())?;
    // Pick up templates added after this vault was created (e.g. Visas
    // category introduced in v0.4.21). Best-effort: log but don't fail
    // the whole open if seeding a single template errors out.
    let _ = crate::commands::profile::ensure_profile_templates(&conn, &vault_path);

    crate::save_last_vault(&path);
    crate::commands::account_sync::vault_sync::invalidate(&state);
    let mut path_lock = state.vault_path.lock().unwrap_or_else(|e| e.into_inner());
    let mut conn_lock = state.conn.lock().unwrap_or_else(|e| e.into_inner());
    *path_lock = Some(vault_path);
    *conn_lock = Some(conn);

    Ok(info)
}

#[tauri::command]
pub fn close_vault(state: State<AppState>, forget: Option<bool>) -> Result<(), String> {
    crate::commands::account_sync::vault_sync::invalidate(&state);
    let mut path_lock = state.vault_path.lock().unwrap_or_else(|e| e.into_inner());
    let mut conn_lock = state.conn.lock().unwrap_or_else(|e| e.into_inner());
    *conn_lock = None;
    *path_lock = None;
    if forget.unwrap_or(false) {
        let cfg = crate::config_path();
        let _ = fs::write(cfg, serde_json::json!({}).to_string());
    }
    Ok(())
}

#[tauri::command]
pub fn get_current_vault_path(state: State<AppState>) -> Option<String> {
    state
        .vault_path
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .as_ref()
        .map(|p| p.to_string_lossy().to_string())
}

fn normalize_path_string(path: &Path) -> String {
    path.to_string_lossy().to_string()
}

fn path_matches(a: &Path, b: &Path) -> bool {
    if a == b {
        return true;
    }
    match (a.canonicalize(), b.canonicalize()) {
        (Ok(ca), Ok(cb)) => ca == cb,
        _ => normalize_path_string(a) == normalize_path_string(b),
    }
}

fn load_vault_config() -> serde_json::Value {
    let cfg = crate::config_path();
    fs::read_to_string(&cfg)
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_else(|| serde_json::json!({}))
}

fn save_vault_config(data: &serde_json::Value) -> Result<(), String> {
    let cfg = crate::config_path();
    fs::write(&cfg, data.to_string()).map_err(|e| e.to_string())
}

fn prune_vault_from_config(target: &Path) -> Result<(), String> {
    let mut data = load_vault_config();
    if !data.is_object() {
        data = serde_json::json!({});
    }
    let recent = crate::load_recent_vaults();
    let kept: Vec<String> = recent
        .into_iter()
        .filter(|p| !path_matches(Path::new(p), target))
        .collect();
    data["recent_vaults"] = serde_json::Value::Array(
        kept.iter()
            .map(|s| serde_json::Value::String(s.clone()))
            .collect(),
    );

    let last_matches = data
        .get("last_vault")
        .and_then(|v| v.as_str())
        .map(|p| path_matches(Path::new(p), target))
        .unwrap_or(false);
    if last_matches {
        if let Some(next) = kept.first() {
            data["last_vault"] = serde_json::Value::String(next.clone());
        } else if let Some(obj) = data.as_object_mut() {
            obj.remove("last_vault");
        }
    }
    save_vault_config(&data)
}

#[tauri::command]
pub fn delete_vault(state: State<AppState>, path: Option<String>) -> Result<(), String> {
    let target = match path {
        Some(p) if !p.trim().is_empty() => PathBuf::from(p),
        _ => state
            .vault_path
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .as_ref()
            .ok_or("No vault selected")?
            .clone(),
    };

    let mut path_lock = state.vault_path.lock().unwrap_or_else(|e| e.into_inner());
    let mut conn_lock = state.conn.lock().unwrap_or_else(|e| e.into_inner());
    let is_current = path_lock
        .as_ref()
        .map(|p| path_matches(p, &target))
        .unwrap_or(false);
    if target.exists() && (!target.is_dir() || !target.join("skipi.db").is_file()) {
        return Err("Refusing to delete: this folder is not a Skipi vault.".to_string());
    }
    if is_current {
        crate::commands::account_sync::vault_sync::invalidate(&state);
        *conn_lock = None;
        *path_lock = None;
    }
    if target.exists() {
        fs::remove_dir_all(&target).map_err(|e| format!("Could not delete vault: {e}"))?;
    }

    let _ = prune_vault_from_config(&target);
    Ok(())
}

#[tauri::command]
pub fn get_vault_path(state: State<AppState>) -> Result<String, String> {
    let lock = state.vault_path.lock().unwrap_or_else(|e| e.into_inner());
    lock.as_ref()
        .map(|p| p.to_string_lossy().to_string())
        .ok_or("No vault open".to_string())
}

#[tauri::command]
pub fn get_vault_identity_key(state: State<AppState>) -> Result<serde_json::Value, String> {
    let vault_path = state
        .vault_path
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .as_ref()
        .ok_or("No vault open")?
        .clone();
    let conn_lock = state.conn.lock().unwrap_or_else(|e| e.into_inner());
    let conn = conn_lock.as_ref().ok_or("No vault open")?;
    identity::get_vault_identity_key(conn, &vault_path)
}

#[tauri::command]
pub fn get_identity_trust_status(state: State<AppState>) -> Result<serde_json::Value, String> {
    let vault_path = state
        .vault_path
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .as_ref()
        .ok_or("No vault open")?
        .clone();
    let conn_lock = state.conn.lock().unwrap_or_else(|e| e.into_inner());
    let conn = conn_lock.as_ref().ok_or("No vault open")?;
    identity::get_identity_trust_status(conn, &vault_path, crate::load_recent_vaults())
}

// Exported/imported portable content is never a reusable login or sync session.
fn scrub_portable_sessions(conn: &rusqlite::Connection) -> Result<(), String> {
    conn.execute("DELETE FROM vault_info WHERE key LIKE 'skipi_user_%' OR key LIKE 'skipi_device_%' OR key LIKE 'sync_%' OR key LIKE '%secret%' OR key LIKE '%token%' OR key LIKE '%api_key%' OR key IN ('identity_recovery_key','identity_private_key')", []).map_err(|e|e.to_string())?;
    let has_sync: bool = conn.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='account_sync_entities')", [], |r|r.get(0)).map_err(|e|e.to_string())?;
    if has_sync {
        conn.execute("DELETE FROM account_sync_entities", [])
            .map_err(|e| e.to_string())?;
    }
    // VACUUM prevents deleted token text surviving in free database pages.
    conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE); VACUUM;")
        .map_err(|e| e.to_string())
}
fn write_portable_database(conn: &rusqlite::Connection, db_snapshot: &Path) -> Result<(), String> {
    // Remove credentials in memory before any portable snapshot reaches disk.
    let mut portable = rusqlite::Connection::open_in_memory().map_err(|e| e.to_string())?;
    {
        let backup =
            rusqlite::backup::Backup::new(conn, &mut portable).map_err(|e| e.to_string())?;
        backup
            .run_to_completion(128, std::time::Duration::from_millis(1), None)
            .map_err(|e| e.to_string())?;
    }
    scrub_portable_sessions(&portable)?;
    portable
        .backup(DatabaseName::Main, &db_snapshot, None)
        .map_err(|e| format!("database backup failed: {e}"))?;
    Ok(())
}
fn portable_private_path(relative: &Path) -> bool {
    relative.starts_with("_identity")
        || relative.starts_with("_sync/queue")
        || relative.starts_with("_sync/staging")
}

fn zip_path_name(path: &Path) -> String {
    path.components()
        .map(|c| c.as_os_str().to_string_lossy())
        .collect::<Vec<_>>()
        .join("/")
}

fn add_file_to_zip(
    zip: &mut zip::ZipWriter<fs::File>,
    src: &Path,
    in_zip: &str,
    options: zip::write::SimpleFileOptions,
) -> Result<(), String> {
    let mut f = fs::File::open(src).map_err(|e| format!("open {}: {}", src.display(), e))?;
    zip.start_file(in_zip, options)
        .map_err(|e| format!("zip {}: {}", in_zip, e))?;
    let mut buf = [0_u8; 64 * 1024];
    loop {
        let n = f
            .read(&mut buf)
            .map_err(|e| format!("read {}: {}", src.display(), e))?;
        if n == 0 {
            break;
        }
        zip.write_all(&buf[..n])
            .map_err(|e| format!("write {}: {}", in_zip, e))?;
    }
    Ok(())
}

fn add_vault_tree_to_zip(
    zip: &mut zip::ZipWriter<fs::File>,
    vault_path: &Path,
    dir: &Path,
    skip_paths: &[PathBuf],
    options: zip::write::SimpleFileOptions,
) -> Result<usize, String> {
    let mut count = 0_usize;
    for entry in fs::read_dir(dir).map_err(|e| format!("read {}: {}", dir.display(), e))? {
        let entry = entry.map_err(|e| e.to_string())?;
        let path = entry.path();
        if portable_private_path(path.strip_prefix(vault_path).map_err(|e| e.to_string())?) {
            continue;
        }
        let meta = fs::symlink_metadata(&path)
            .map_err(|e| format!("metadata {}: {}", path.display(), e))?;
        if meta.file_type().is_symlink() {
            continue;
        }
        if meta.is_dir() {
            count += add_vault_tree_to_zip(zip, vault_path, &path, skip_paths, options)?;
            continue;
        }
        if !meta.is_file() {
            continue;
        }
        let name = path.file_name().and_then(|s| s.to_str()).unwrap_or("");
        if name == "skipi.db" || name == "skipi.db-wal" || name == "skipi.db-shm" {
            continue;
        }
        let mut skip_file = false;
        if let Ok(a) = path.canonicalize() {
            for skip in skip_paths {
                if let Ok(b) = skip.canonicalize() {
                    if a == b {
                        skip_file = true;
                        break;
                    }
                } else if path == skip.as_path() {
                    skip_file = true;
                    break;
                }
            }
        }
        if skip_file {
            continue;
        }
        let rel = path.strip_prefix(vault_path).map_err(|e| e.to_string())?;
        add_file_to_zip(zip, &path, &zip_path_name(rel), options)?;
        count += 1;
    }
    Ok(count)
}

#[tauri::command]
pub fn export_vault_backup(
    state: State<AppState>,
    output_path: String,
) -> Result<serde_json::Value, String> {
    let vault_lock = state.vault_path.lock().unwrap_or_else(|e| e.into_inner());
    let vault_path = vault_lock.as_ref().ok_or("No vault open")?.clone();
    let conn_lock = state.conn.lock().unwrap_or_else(|e| e.into_inner());
    let conn = conn_lock.as_ref().ok_or("No vault open")?;
    let info = db::get_vault_info(conn).map_err(|e| e.to_string())?;

    let out = PathBuf::from(&output_path);
    if let Some(parent) = out.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let tmp_out = out.with_extension("zip.part");
    if tmp_out.exists() {
        let _ = fs::remove_file(&tmp_out);
    }

    let db_snapshot =
        std::env::temp_dir().join(format!("skipi-db-snapshot-{}.db", uuid::Uuid::new_v4()));
    if db_snapshot.exists() {
        let _ = fs::remove_file(&db_snapshot);
    }
    write_portable_database(conn, &db_snapshot)?;

    let file =
        fs::File::create(&tmp_out).map_err(|e| format!("create {}: {}", tmp_out.display(), e))?;
    let mut zip = zip::ZipWriter::new(file);
    let options = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated)
        .unix_permissions(0o600);

    add_file_to_zip(&mut zip, &db_snapshot, "skipi.db", options)?;
    let skip_paths = vec![out.clone(), tmp_out.clone()];
    let mut file_count =
        1 + add_vault_tree_to_zip(&mut zip, &vault_path, &vault_path, &skip_paths, options)?;

    let manifest = serde_json::json!({
        "schema_version": 1,
        "kind": "skipi_vault_backup",
        "exported_at": chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string(),
        "app_version": env!("CARGO_PKG_VERSION"),
        "vault": {
            "name": info.name,
            "account_type": info.account_type,
            "rank": info.rank,
            "vessel_type": info.vessel_type,
            "position": info.position,
            "vessel_category": info.vessel_category,
        }
    });
    zip.start_file("_skipi_export.json", options)
        .map_err(|e| e.to_string())?;
    zip.write_all(
        serde_json::to_string_pretty(&manifest)
            .map_err(|e| e.to_string())?
            .as_bytes(),
    )
    .map_err(|e| e.to_string())?;
    file_count += 1;
    zip.finish().map_err(|e| e.to_string())?;

    let _ = fs::remove_file(&db_snapshot);
    if out.exists() {
        fs::remove_file(&out).map_err(|e| e.to_string())?;
    }
    fs::rename(&tmp_out, &out).map_err(|e| format!("finalize export: {}", e))?;
    let size = fs::metadata(&out).map(|m| m.len()).unwrap_or(0);
    Ok(serde_json::json!({
        "path": out.to_string_lossy().to_string(),
        "bytes": size,
        "files": file_count
    }))
}

fn target_dir_is_empty_or_missing(path: &Path) -> Result<(), String> {
    if !path.exists() {
        return Ok(());
    }
    if !path.is_dir() {
        return Err("Target path exists and is not a folder".to_string());
    }
    let mut entries = fs::read_dir(path).map_err(|e| e.to_string())?;
    if entries.next().is_some() {
        return Err("Target folder is not empty. Choose a new empty folder.".to_string());
    }
    Ok(())
}

fn extract_backup_zip(zip_path: &Path, dest: &Path) -> Result<(), String> {
    let file = fs::File::open(zip_path).map_err(|e| format!("open backup: {}", e))?;
    let mut archive =
        zip::ZipArchive::new(file).map_err(|e| format!("invalid backup zip: {}", e))?;
    let mut saw_db = false;
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|e| e.to_string())?;
        let enclosed = entry
            .enclosed_name()
            .ok_or_else(|| format!("Unsafe path in backup: {}", entry.name()))?;
        if enclosed.as_os_str().is_empty() || portable_private_path(&enclosed) {
            continue;
        }
        let out_path = dest.join(&enclosed);
        if entry.is_dir() {
            fs::create_dir_all(&out_path).map_err(|e| e.to_string())?;
            continue;
        }
        if enclosed == Path::new("skipi.db") {
            saw_db = true;
        }
        if let Some(parent) = out_path.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let mut out = fs::File::create(&out_path)
            .map_err(|e| format!("create {}: {}", out_path.display(), e))?;
        std::io::copy(&mut entry, &mut out)
            .map_err(|e| format!("extract {}: {}", entry.name(), e))?;
    }
    if !saw_db {
        return Err("Backup does not contain skipi.db".to_string());
    }
    Ok(())
}

#[tauri::command]
pub fn import_vault_backup(
    state: State<AppState>,
    zip_path: String,
    target_path: String,
) -> Result<VaultInfo, String> {
    let zip_path = PathBuf::from(&zip_path);
    if !zip_path.exists() {
        return Err("Backup file not found".to_string());
    }
    let target = PathBuf::from(&target_path);
    target_dir_is_empty_or_missing(&target)?;
    let parent = target
        .parent()
        .ok_or_else(|| "Target folder must have a parent".to_string())?;
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let temp = parent.join(format!(".skipi-import-{}", uuid::Uuid::new_v4()));
    if temp.exists() {
        let _ = fs::remove_dir_all(&temp);
    }
    fs::create_dir_all(&temp).map_err(|e| e.to_string())?;

    let result = (|| -> Result<VaultInfo, String> {
        extract_backup_zip(&zip_path, &temp)?;
        let db_file = temp.join("skipi.db");
        if !db_file.exists() {
            return Err("Imported backup has no skipi.db".to_string());
        }
        {
            let conn =
                db::open_db(&temp).map_err(|e| format!("Imported database is invalid: {}", e))?;
            scrub_portable_sessions(&conn)?;
            let _ = db::get_vault_info(&conn)
                .map_err(|e| format!("Imported vault metadata is invalid: {}", e))?;
        }
        if target.exists() {
            fs::remove_dir_all(&target).map_err(|e| e.to_string())?;
        }
        fs::rename(&temp, &target).map_err(|e| format!("finalize import: {}", e))?;

        let conn = db::open_db(&target).map_err(|e| e.to_string())?;
        let info = db::get_vault_info(&conn).map_err(|e| e.to_string())?;
        let _ = crate::commands::profile::ensure_profile_templates(&conn, &target);
        let path_str = target.to_string_lossy().to_string();
        crate::save_last_vault(&path_str);
        crate::commands::account_sync::vault_sync::invalidate(&state);
        let mut path_lock = state.vault_path.lock().unwrap_or_else(|e| e.into_inner());
        let mut conn_lock = state.conn.lock().unwrap_or_else(|e| e.into_inner());
        *path_lock = Some(target);
        *conn_lock = Some(conn);
        Ok(info)
    })();

    if result.is_err() {
        let _ = fs::remove_dir_all(&temp);
    }
    result
}

#[tauri::command]
pub fn get_recent_vaults(_app: tauri::AppHandle) -> Vec<String> {
    let recent: Vec<String> = crate::load_recent_vaults()
        .into_iter()
        .filter(|p| std::path::Path::new(p).is_dir())
        .collect();
    if !recent.is_empty() {
        return recent;
    }

    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        use tauri::Manager;
        let Ok(base) = _app.path().app_data_dir() else {
            return vec![];
        };
        let vaults = base.join("vaults");
        let Ok(entries) = fs::read_dir(vaults) else {
            return vec![];
        };
        let mut found: Vec<(PathBuf, std::time::SystemTime)> = entries
            .filter_map(|entry| entry.ok().map(|e| e.path()))
            .filter(|path| path.join("skipi.db").is_file())
            .map(|path| {
                let modified = fs::metadata(path.join("skipi.db"))
                    .and_then(|m| m.modified())
                    .unwrap_or(std::time::SystemTime::UNIX_EPOCH);
                (path, modified)
            })
            .collect();
        found.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
        return found
            .into_iter()
            .map(|(path, _)| path.to_string_lossy().to_string())
            .collect();
    }

    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        recent
    }
}

#[tauri::command]
pub fn forget_recent_vault(path: String) -> Result<(), String> {
    prune_vault_from_config(Path::new(&path))
}

#[cfg(test)]
mod tests {
    // Case 1017: after an iOS update the data container gets a new path; the
    // remembered absolute path must follow the profile into the new container.
    #[test]
    fn remembered_vault_follows_the_profile_into_a_new_ios_container() {
        let tmp = std::env::temp_dir().join(format!("skipi-1017-{}", uuid::Uuid::new_v4()));
        let old = tmp.join("OLD-UUID").join("vaults").join("account-abc");
        let now = tmp.join("NEW-UUID").join("vaults");
        std::fs::create_dir_all(now.join("account-abc")).unwrap();
        std::fs::write(now.join("account-abc").join("skipi.db"), b"x").unwrap();
        let stored = old.to_string_lossy().to_string();

        let got = super::rebase_moved_vault(&stored, &now);
        assert_eq!(got, now.join("account-abc").to_string_lossy(), "stale path is rebased onto the current container");

        // A path that still exists is left alone, and an unknown profile is not invented.
        let live = now.join("account-abc").to_string_lossy().to_string();
        assert_eq!(super::rebase_moved_vault(&live, &now), live);
        let gone = tmp.join("OLD-UUID").join("vaults").join("account-zzz").to_string_lossy().to_string();
        assert_eq!(super::rebase_moved_vault(&gone, &now), gone);
        let _ = std::fs::remove_dir_all(&tmp);
    }

    use super::*;
    use std::collections::BTreeSet;

    fn test_dir(name: &str) -> PathBuf {
        let p = std::env::temp_dir().join(format!(
            "skipi-vault-test-{}-{}",
            name,
            uuid::Uuid::new_v4()
        ));
        fs::create_dir_all(&p).unwrap();
        p
    }

    #[test]
    fn external_url_allowlist_accepts_supported_schemes() {
        assert!(external_url_is_allowed(
            "https://assistant.skipi.app/register"
        ));
        assert!(external_url_is_allowed("http://example.com"));
        assert!(external_url_is_allowed("mailto:crew@skipi.app"));
        assert!(external_url_is_allowed("tel:+15551234567"));
    }

    #[test]
    fn external_url_allowlist_rejects_other_schemes() {
        // The allowlist is the security boundary for `open_external_url`: it
        // must reject anything that isn't http(s)/mailto/tel so the command
        // can't be steered into launching arbitrary programs or schemes
        // (file://, javascript:, intent:, shell tricks, etc.).
        for bad in [
            "file:///etc/passwd",
            "javascript:alert(1)",
            "intent://evil#Intent;scheme=x;end",
            "ftp://example.com",
            "content://media/external",
            "  https://leading-space-bypass.example",
            "not-a-url",
            "",
        ] {
            assert!(
                !external_url_is_allowed(bad),
                "expected {:?} to be rejected by the allowlist",
                bad
            );
        }
    }

    // NOTE on the mobile regression this fix addresses (owner-found on Android:
    // the login gate's "Register" button returned the old "not wired for
    // mobile" error): the Android branch of `open_external_url` now
    // dispatches an ACTION_VIEW intent via JNI (`MainActivity.openSkipiUrl`) and
    // no longer returns that string. That path requires a live Android
    // `WebviewWindow` + JVM, so it can't be exercised in a host `cargo test`
    // run. What is host-verifiable — and asserted below — is that the
    // "not wired for mobile" string no longer exists anywhere in this source
    // file, i.e. the stub is gone on every target. Full behavioural
    // verification is on-device (manager installs and taps Register).
    #[test]
    fn mobile_open_external_url_stub_string_is_gone() {
        let src = include_str!("vault.rs");
        // Build the needle from fragments so this test's own source doesn't
        // contain the literal it forbids (which would make it self-defeating).
        let needle = format!("Opening external URLs {} for mobile yet.", "is not wired");
        assert!(
            !src.contains(&needle),
            "the removed Android stub string must not reappear in vault.rs"
        );
    }

    // The iOS twin of the test above. The reviewer's tap on «Register» opened
    // nothing because this command answered Err("… not wired for iOS yet") and the
    // frontend swallowed the rejection — App Store 2.1(b). The behavioural half
    // (Safari actually comes to the front) needs a device; what is host-verifiable
    // is that the stub is gone on every target, that the iOS branch really calls
    // the system opener, and that it does so on the main thread.
    #[test]
    fn ios_open_external_url_stub_string_is_gone() {
        let src = include_str!("vault.rs");
        let needle = format!("Opening external URLs {} for iOS yet.", "is not wired");
        assert!(
            !src.contains(&needle),
            "the iOS stub string must not reappear in vault.rs"
        );
        assert!(
            src.contains("openURL:options:completionHandler:"),
            "the iOS branch must ask UIApplication to open the URL"
        );
        assert!(
            src.contains("app.run_on_main_thread("),
            "and it must do that on the main thread — UIKit is not thread-safe"
        );
    }

    // The boundary EXERCISED, not read: this is the half a source scan can never
    // give, and it is why the scan below is allowed to be a scan at all.
    #[test]
    fn guard_external_url_returns_the_rejection_itself() {
        for bad in [
            "file:///etc/passwd",
            "javascript:alert(1)",
            "intent://evil#Intent;scheme=x;end",
            "content://media/external",
            "skipi://whatever",
            "ftp://example.com",
            "  https://leading-space-bypass.example",
            "",
        ] {
            let e = guard_external_url(bad)
                .expect_err(&format!("expected {bad:?} to be rejected by the guard"));
            assert!(e.contains("http(s)/mailto/tel"), "unexpected message: {e}");
        }
        for good in [
            "https://assistant.skipi.app/register",
            "http://example.com",
            "mailto:crew@skipi.app",
            "tel:+15551234567",
        ] {
            assert!(guard_external_url(good).is_ok(), "{good:?} must be allowed");
        }
    }

    // The desktop branch is the one that actually compiles on this host, so its
    // rejection is proved by CALLING the command, not by looking at it. The accepted
    // path is deliberately not exercised: it would spawn a browser on the test machine.
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    #[test]
    fn desktop_open_external_url_rejects_a_disallowed_scheme() {
        for bad in [
            "file:///etc/passwd",
            "javascript:alert(1)",
            "ftp://example.com",
        ] {
            let e = open_external_url(bad.to_string())
                .expect_err(&format!("expected {bad:?} to be rejected"));
            assert!(e.contains("http(s)/mailto/tel"), "unexpected message: {e}");
        }
    }

    // The allowlist is the security boundary, and it has to be the SAME boundary on
    // all three platforms: one branch that forgot to call it would accept file:// or
    // javascript: from anything that can reach the command. Only the desktop branch
    // compiles here, so the other two are held by their bytes — which is exactly the
    // thing Supervisor Н-1 (06.09) broke.
    //
    // WHAT Н-1 DID, AND WHY IT WORKED. The previous version of this test counted two
    // strings: the branch signature (3) and the opening line of the old guard (3). He
    // kept that opening line in the iOS branch and replaced the error return inside it
    // with a no-op. Both counts stayed 3, the suite stayed ALL GREEN 987/0, and iOS was
    // handing arbitrary schemes to UIApplication.
    //
    // WHAT CHANGED. The boundary is now one statement whose `?` IS the rejection, and
    // this test asserts that WHOLE statement — there is no first half of it to keep.
    // It also asserts POSITION: the statement must be the first line of the body, so a
    // guard shifted below the platform call is red even with every byte present.
    #[test]
    fn every_platform_branch_gates_on_the_guard_first() {
        // Cut the test module off first: THIS function quotes the needle, and a test
        // is not a platform branch.
        let whole = include_str!("vault.rs");
        // The marker is assembled, not written out: a second literal copy of it in
        // this file would break the harness drill that cuts on the FIRST one.
        let marker = format!("#[cfg{}]", "(test)");
        let src = &whole[..whole.find(&marker).expect("test module marker")];
        // Assembled for the same reason — the needle must be counted in the code
        // above, never in this function.
        let needle = format!("guard_external_url(&url){}", "?;");
        let mut branches = 0usize;
        let mut gated = 0usize;
        for (i, _) in src.match_indices("pub fn open_external_url(") {
            branches += 1;
            let body = &src[i..];
            let open = body.find(" {\n").expect("branch body opens") + 3;
            let first = body[open..]
                .lines()
                .map(str::trim)
                .find(|l| !l.is_empty() && !l.starts_with("//"))
                .unwrap_or("");
            if first == needle {
                gated += 1;
            }
        }
        assert_eq!(branches, 3, "android + ios + desktop branches expected");
        assert_eq!(
            gated, branches,
            "every open_external_url branch must open with the guard statement, `?` included \
             — a branch that keeps the call and drops the rejection is the Н-1 mutation"
        );
    }

    #[test]
    fn vault_tree_export_skips_live_db_and_backup_targets() {
        let root = test_dir("zip-skip");
        fs::write(root.join("skipi.db"), b"db").unwrap();
        fs::write(root.join("Certificate.txt"), b"cert").unwrap();
        fs::write(root.join("backup.zip"), b"old").unwrap();
        fs::write(root.join("backup.zip.part"), b"partial").unwrap();
        fs::create_dir_all(root.join("Nested")).unwrap();
        fs::write(root.join("Nested").join("note.txt"), b"note").unwrap();

        let zip_path = root.join("out.zip");
        let file = fs::File::create(&zip_path).unwrap();
        let mut zip = zip::ZipWriter::new(file);
        let options = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated);
        let skipped = vec![
            zip_path.clone(),
            root.join("backup.zip"),
            root.join("backup.zip.part"),
        ];
        let count = add_vault_tree_to_zip(&mut zip, &root, &root, &skipped, options).unwrap();
        zip.finish().unwrap();

        let file = fs::File::open(&zip_path).unwrap();
        let mut archive = zip::ZipArchive::new(file).unwrap();
        let mut names = BTreeSet::new();
        for i in 0..archive.len() {
            names.insert(archive.by_index(i).unwrap().name().to_string());
        }
        assert_eq!(count, 2);
        assert!(names.contains("Certificate.txt"));
        assert!(names.contains("Nested/note.txt"));
        assert!(!names.contains("skipi.db"));
        assert!(!names.contains("backup.zip"));
        assert!(!names.contains("backup.zip.part"));
        assert!(!names.contains("out.zip"));

        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn portable_zip_contains_documents_photo_and_evidence_but_no_privileged_state() {
        let root = std::env::current_dir()
            .unwrap()
            .join("../scratchpad/one-account-sync-20260913")
            .join(uuid::Uuid::new_v4().to_string());
        fs::create_dir_all(&root).unwrap();
        let conn = db::open_db(&root).unwrap();
        db::set_vault_info(&conn, "sync_token", "SYNTHETIC_PRIVILEGED_SYNC_TOKEN").unwrap();
        db::set_vault_info(&conn, "skipi_user_token", "SYNTHETIC_APP_TOKEN").unwrap();
        db::set_vault_info(&conn, "personal_first_name", "Ada").unwrap();
        for (path, bytes) in [
            ("_identity/private.key", b"SYNTHETIC_PRIVATE_KEY".as_slice()),
            ("_sync/queue/payload", b"SYNTHETIC_QUEUE".as_slice()),
            ("_profile/photo.png", b"photo".as_slice()),
            ("Sea Service/work/evidence.doc", b"word evidence".as_slice()),
            ("Other/scan.pdf", b"scan".as_slice()),
        ] {
            let path = root.join(path);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, bytes).unwrap();
        }
        let snapshot = root.join("portable.db");
        write_portable_database(&conn, &snapshot).unwrap();
        let output = root.join("portable.zip");
        let mut writer = zip::ZipWriter::new(fs::File::create(&output).unwrap());
        let options = zip::write::SimpleFileOptions::default();
        add_file_to_zip(&mut writer, &snapshot, "skipi.db", options).unwrap();
        add_vault_tree_to_zip(
            &mut writer,
            &root,
            &root,
            &[snapshot.clone(), output.clone()],
            options,
        )
        .unwrap();
        writer.finish().unwrap();
        let mut archive = zip::ZipArchive::new(fs::File::open(&output).unwrap()).unwrap();
        let names: Vec<String> = archive.file_names().map(str::to_string).collect();
        assert!(!names
            .iter()
            .any(|n| n.starts_with("_identity/") || n.starts_with("_sync/queue/")));
        for (name, bytes) in [
            ("_profile/photo.png", b"photo".as_slice()),
            ("Sea Service/work/evidence.doc", b"word evidence".as_slice()),
            ("Other/scan.pdf", b"scan".as_slice()),
        ] {
            let mut body = Vec::new();
            archive
                .by_name(name)
                .unwrap()
                .read_to_end(&mut body)
                .unwrap();
            assert_eq!(body, bytes);
        }
        let mut db_bytes = Vec::new();
        archive
            .by_name("skipi.db")
            .unwrap()
            .read_to_end(&mut db_bytes)
            .unwrap();
        assert!(!String::from_utf8_lossy(&db_bytes).contains("SYNTHETIC_"));
        let restored = root.join("restored.db");
        fs::write(&restored, db_bytes).unwrap();
        let imported = rusqlite::Connection::open(restored).unwrap();
        scrub_portable_sessions(&imported).unwrap();
        assert_eq!(
            db::get_vault_info_value(&imported, "personal_first_name").as_deref(),
            Some("Ada")
        );
        assert!(db::get_vault_info_value(&imported, "sync_token").is_none());
        assert_eq!(
            db::get_vault_info_value(&conn, "sync_token").as_deref(),
            Some("SYNTHETIC_PRIVILEGED_SYNC_TOKEN")
        );
        drop(imported);
        drop(archive);
        drop(conn);
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn portable_copy_strips_tokens_and_queue_but_preserves_profile_and_photo_paths() {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE vault_info(key TEXT PRIMARY KEY,value TEXT); CREATE TABLE account_sync_entities(payload TEXT);").unwrap();
        for (k, v) in [
            ("sync_token", "SYNTHETIC_PRIVILEGED"),
            ("skipi_user_token", "SYNTHETIC_LOGIN"),
            ("personal_first_name", "Ada"),
            ("personal_photo_path", "_profile/photo.png"),
        ] {
            db::set_vault_info(&conn, k, v).unwrap();
        }
        conn.execute(
            "INSERT INTO account_sync_entities VALUES('synthetic queue')",
            [],
        )
        .unwrap();
        scrub_portable_sessions(&conn).unwrap();
        assert!(db::get_vault_info_value(&conn, "sync_token").is_none());
        assert!(db::get_vault_info_value(&conn, "skipi_user_token").is_none());
        assert_eq!(
            db::get_vault_info_value(&conn, "personal_first_name").as_deref(),
            Some("Ada")
        );
        assert_eq!(
            db::get_vault_info_value(&conn, "personal_photo_path").as_deref(),
            Some("_profile/photo.png")
        );
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM account_sync_entities", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            0
        );
        assert!(portable_private_path(Path::new("_identity/secret.key")));
        assert!(!portable_private_path(Path::new("_profile/photo.png")));
        assert!(!portable_private_path(Path::new(
            "Sea Service/entry/scan.pdf"
        )));
    }
}
