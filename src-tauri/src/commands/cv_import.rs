//! Seafarer profile: «Upload CV» fills the profile from the seafarer's own CV (tasks/104, owner 14.12.2026).
//!
//! The seafarer chooses the CV he already has (PDF or a photo). The file goes to the same recognition service
//! that reads his documents, with a prompt that asks for the profile sections as one JSON object. Nothing is
//! written here: the screen puts the answer into the review forms, section by section, and the seafarer
//! confirms each one. The file is not stored on the server by this call.

use std::time::Duration;

use serde_json::{json, Value};
use tauri::Manager;

use crate::AppState;

/// The recognition service refuses a longer base64 body (about 6.7 MB of file).
const MAX_BASE64: usize = 9_000_000;
/// A CV with a long sea service does not fit the answer of a document page.
const MAX_TOKENS: u32 = 6000;

pub(crate) const PROMPT: &str = r#"The attached file is a seafarer's CV (application form). Read it and return ONE JSON object and nothing else - no markdown, no comments.

Shape (every key is optional; leave out whatever the CV does not state):
{
 "person": {"first_name","surname","middle_name","date_of_birth","place_of_birth","nationality","marital_status","home_address","location","phones","email","rank","summary","height_cm","weight_kg","shoe_size_eu","coverall_size","next_of_kin_name","next_of_kin_relation","next_of_kin_phone","kin_address"},
 "language": [{"language","level"}],
 "education": [{"degree","institution","field","start","end"}],
 "sea": [{"company","position","sign_on","sign_off","vessel_name","imo","vessel_type","flag","dwt","gt","engine","power"}],
 "shore": [{"company","position","sign_on","sign_off","notes"}]
}

Rules:
- Copy only what is written in the CV. Never guess, never fill a gap, never translate a name.
- All values are strings, never lists: several phone numbers are one string, separated by commas. Dates are YYYY-MM-DD (education: YYYY-MM); a date with no day keeps what is known (YYYY-MM).
- "rank" is the current or last rank. "position" is the rank held on that vessel.
- "marital_status" is one of Single, Married, Divorced, Widowed - or left out.
- "level" is one of A1, A2, B1, B2, C1, C2, Native when the CV says it that way; otherwise the CV's own word.
- "sea" lists every sea-going contract, newest first, one object per contract. "dwt", "gt", "power" are digits only (power in kW).
- "shore" is work ashore only. Certificates and documents are not part of this object.
"#;

/// The media type the recognition service is told, by the file's extension; `None` = a kind it cannot read.
pub(crate) fn media_type(file_name: &str) -> Option<&'static str> {
    let ext = file_name.rsplit('.').next().unwrap_or("").to_lowercase();
    match ext.as_str() {
        "pdf" => Some("application/pdf"),
        "png" => Some("image/png"),
        "webp" => Some("image/webp"),
        "gif" => Some("image/gif"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        _ => None,
    }
}

/// The model's text as the JSON object it was asked for. A code fence or a sentence around the object is
/// tolerated; anything that is not an object - including an answer cut off before its end - is `cv_not_read`.
pub(crate) fn parse_answer(text: &str) -> Result<Value, String> {
    let start = text.find('{').ok_or_else(|| "cv_not_read".to_string())?;
    let end = text.rfind('}').ok_or_else(|| "cv_not_read".to_string())?;
    if end <= start {
        return Err("cv_not_read".to_string());
    }
    match serde_json::from_str::<Value>(&text[start..=end]) {
        Ok(value) if value.is_object() => Ok(value),
        _ => Err("cv_not_read".to_string()),
    }
}

/// Answers `{person, language, education, sea, shore}` as read from the file. Refusals are words the screen
/// knows: `unsupported_file`, `empty_file`, `file_too_large`, `cv_not_read`; anything else is the transport's.
#[tauri::command]
pub async fn cv_import_recognize(app: tauri::AppHandle, file_name: String, data_base64: String) -> Result<Value, String> {
    let media = media_type(&file_name).ok_or_else(|| "unsupported_file".to_string())?;
    if data_base64.trim().len() < 64 {
        return Err("empty_file".to_string());
    }
    if data_base64.len() > MAX_BASE64 {
        return Err("file_too_large".to_string());
    }
    // Every blocking HTTP client lives inside spawn_blocking (see ai.rs).
    tauri::async_runtime::spawn_blocking(move || -> Result<Value, String> {
        let client = reqwest::blocking::Client::builder()
            .timeout(Duration::from_secs(200))
            .build()
            .map_err(|e| e.to_string())?;
        let key = {
            let state = app.state::<AppState>();
            let lock = state.conn.lock().unwrap_or_else(|e| e.into_inner());
            let conn = lock.as_ref().ok_or("No vault open")?;
            crate::commands::assistant::ensure_key(conn, &client)?
        };
        let body = json!({ "image_base64": data_base64, "media_type": media, "prompt": PROMPT, "max_tokens": MAX_TOKENS });
        let mut last = String::from("recognition server unavailable");
        for base in crate::api::api_bases() {
            let url = format!("{}/api/assistant/recognize", base.trim_end_matches('/'));
            match client.post(&url).bearer_auth(&key).json(&body).send() {
                Ok(resp) => {
                    let status = resp.status();
                    let text = resp.text().unwrap_or_default();
                    if status.is_success() {
                        let answer: Value = serde_json::from_str(&text).map_err(|_| "cv_not_read".to_string())?;
                        return parse_answer(answer.get("text").and_then(Value::as_str).unwrap_or(""));
                    }
                    last = format!("HTTP {}: {}", status.as_u16(), text.chars().take(200).collect::<String>());
                    if matches!(status.as_u16(), 401 | 413 | 422 | 429 | 503) {
                        return Err(last);
                    }
                }
                Err(e) => last = e.to_string(),
            }
        }
        Err(last)
    })
    .await
    .map_err(|e| format!("CV task failed: {}", e))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_answer_is_an_object_even_inside_a_fence_or_a_sentence() {
        let plain = parse_answer(r#"{"person":{"surname":"Demo"},"sea":[]}"#).unwrap();
        assert_eq!(plain["person"]["surname"], "Demo");
        let fenced = parse_answer("```json\n{\"sea\":[{\"position\":\"Master\"}]}\n```").unwrap();
        assert_eq!(fenced["sea"][0]["position"], "Master");
        assert!(parse_answer("Here it is: {\"person\":{}} - done").unwrap().is_object());
    }

    #[test]
    fn a_cut_off_or_empty_answer_is_not_read() {
        for text in ["", "I cannot read this file.", "{\"person\":{\"surname\":\"De", "[1,2]", "} {"] {
            assert_eq!(parse_answer(text).unwrap_err(), "cv_not_read", "{text}");
        }
    }

    #[test]
    fn only_a_pdf_or_a_photo_is_sent() {
        assert_eq!(media_type("My CV.PDF"), Some("application/pdf"));
        assert_eq!(media_type("scan.jpeg"), Some("image/jpeg"));
        assert_eq!(media_type("scan.png"), Some("image/png"));
        for name in ["cv.docx", "cv.txt", "cv", ""] {
            assert_eq!(media_type(name), None, "{name}");
        }
    }

    #[test]
    fn the_prompt_asks_for_the_sections_of_the_profile_and_forbids_guessing() {
        for key in ["\"person\"", "\"language\"", "\"education\"", "\"sea\"", "\"shore\""] {
            assert!(PROMPT.contains(key), "{key}");
        }
        assert!(PROMPT.contains("Never guess"));
    }
}
