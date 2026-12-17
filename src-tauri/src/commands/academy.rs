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

// ── Sealed course videos (case 851, stage B) ────────────────────────────────────────────
//
// Owner, 17.12.2026: «важнее шифрование: чтобы видео воспроизводилось только в приложении
// Skipi у этого пользователя, и то без подозрительных активностей».
//
// The academy gives a video encrypted, and its key sealed for one device: the device makes
// an X25519 key pair here, the secret half stays in the app's own data folder (not in the
// vault, which travels with the account) and never reaches the page. The academy seals the
// video key with a one-time sender key: `sender public key (32) | nonce (24) | ciphertext`
// (crypto_box, the same primitive as the messaging). Without a connection nothing is asked:
// the sealed key kept next to the video is opened again by the same device.

use base64::Engine;
use crypto_box::{
    aead::{Aead, OsRng},
    Nonce, PublicKey, SalsaBox, SecretKey,
};
use std::path::{Path, PathBuf};
use tauri::Manager;

fn device_key_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| format!("app data dir: {e}"))?;
    Ok(dir.join("academy").join("device_sk.bin"))
}

fn device_secret(path: &Path) -> Result<SecretKey, String> {
    if let Ok(bytes) = std::fs::read(path) {
        let arr: [u8; 32] = bytes.as_slice().try_into().map_err(|_| "malformed device key".to_string())?;
        return Ok(SecretKey::from_bytes(arr));
    }
    let fresh = SecretKey::generate(&mut OsRng);
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("device key dir: {e}"))?;
    }
    std::fs::write(path, fresh.to_bytes()).map_err(|e| format!("write device key: {e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
    }
    Ok(fresh)
}

fn unseal(secret: &SecretKey, sealed_b64: &str) -> Result<Value, String> {
    let sealed = base64::engine::general_purpose::STANDARD
        .decode(sealed_b64.trim())
        .map_err(|_| "bad_sealed".to_string())?;
    if sealed.len() < 32 + 24 + 16 {
        return Err("bad_sealed".into());
    }
    let sender: [u8; 32] = sealed[..32].try_into().map_err(|_| "bad_sealed".to_string())?;
    let plain = SalsaBox::new(&PublicKey::from(sender), secret)
        .decrypt(Nonce::from_slice(&sealed[32..56]), &sealed[56..])
        .map_err(|_| "not_for_this_device".to_string())?;
    serde_json::from_slice(&plain).map_err(|_| "bad_sealed".to_string())
}

/// `{key}` — the public half of this device's key (base64), which the page sends to the academy.
#[tauri::command]
pub fn academy_device_key(app: tauri::AppHandle) -> Result<Value, String> {
    let secret = device_secret(&device_key_path(&app)?)?;
    Ok(json!({ "key": base64::engine::general_purpose::STANDARD.encode(secret.public_key().as_bytes()) }))
}

/// Opens a video key sealed for this device: `{v, id, key, prefix, chunk, size, type}`.
/// The answer stays in the app's own page (it decrypts the video); the academy frame gets pictures, not keys.
#[tauri::command]
pub fn academy_unseal(app: tauri::AppHandle, sealed: String) -> Result<Value, String> {
    unseal(&device_secret(&device_key_path(&app)?)?, &sealed)
}

#[cfg(test)]
mod tests {
    use super::*;

    // Made by the academy's own library (PyNaCl): device secret = bytes 1..=32, one-time sender secret = bytes 101..=132.
    const DEVICE_PUBLIC: &str = "B6N8vBQgk8i3VdwbEOhstCY3StFqqFPtC9/AsrhtHHw=";
    const SEALED: &str = "VxR2nRFr92Q2rnS8eT0sMK0ZA8WaxSc4BcfiaYtBDDYAAQIDBAUGBwgJCgsMDQ4PEBESExQVFheW2XXycKF8MIjWa9CLQsrOcXN3VH/IpbuMnDQvlmYZtnIWfubf+9aiDWJ/jdFIMiZngU8rg9osWg5aRzWKbrI4XjpXmh6dWIZ66izrUVLkqrHezATqQCMRXSVLv/z/R7pEGpnMO8LvZDkvFbx6mtc0lPJ8Tm9fTKGiWh/izH3ouMtclxmdFO12oE3dr7OQWcSGceyuFWI2u8iwD5P94ZpLAhfnYMZ1I5ZTPutyN8wLItzaesHk2hc=";

    fn fixed() -> SecretKey {
        let mut bytes = [0u8; 32];
        for (i, b) in bytes.iter_mut().enumerate() {
            *b = i as u8 + 1;
        }
        SecretKey::from_bytes(bytes)
    }

    #[test]
    fn a_key_sealed_by_the_academy_opens_on_the_device_it_was_sealed_for() {
        let secret = fixed();
        assert_eq!(base64::engine::general_purpose::STANDARD.encode(secret.public_key().as_bytes()), DEVICE_PUBLIC);
        let note = unseal(&secret, SEALED).unwrap();
        assert_eq!(note["id"], "v0123456789abcdef");
        assert_eq!(note["chunk"], 1048576);
        assert_eq!(note["type"], "video/mp4");
    }

    #[test]
    fn another_device_and_a_spoiled_key_open_nothing() {
        let stranger = SecretKey::generate(&mut OsRng);
        assert_eq!(unseal(&stranger, SEALED).unwrap_err(), "not_for_this_device");
        let mut spoiled = SEALED.to_string();
        spoiled.replace_range(100..101, if &SEALED[100..101] == "A" { "B" } else { "A" });
        assert_eq!(unseal(&fixed(), &spoiled).unwrap_err(), "not_for_this_device");
        assert_eq!(unseal(&fixed(), "AAAA").unwrap_err(), "bad_sealed");
        assert_eq!(unseal(&fixed(), "not base64!").unwrap_err(), "bad_sealed");
    }

    #[test]
    fn the_device_key_is_made_once_and_kept() {
        let dir = std::env::temp_dir().join(format!("skipi-academy-key-{}", uuid::Uuid::new_v4()));
        let path = dir.join("academy").join("device_sk.bin");
        let first = device_secret(&path).unwrap();
        let again = device_secret(&path).unwrap();
        assert_eq!(first.to_bytes(), again.to_bytes());
        assert_eq!(std::fs::read(&path).unwrap().len(), 32);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
