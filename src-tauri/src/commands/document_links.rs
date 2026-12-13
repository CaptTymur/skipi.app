//! Seafarer profile: a download link to the documents (tasks/100, owner 13.12.2026).
//!
//! The seafarer makes a link to all documents or to a chosen set and gives it to whoever needs it; the documents
//! are downloaded as one archive without signing in to Skipi. The link works until the seafarer switches it off
//! here; it has no term. Links live on the accounts server (`webapp/document_links.py`): the address is returned
//! once, by `document_link_create`, and is not stored anywhere after that. The app only asks and sends.
//! The two `pilot_*` commands serve the link form: the documents of a package, and the session archive of the example.

use serde_json::{json, Value};
use tauri::State;

use crate::commands::plugin_reviews::{run, session_token, Call};
use crate::AppState;

const PATH: &str = "/api/app/document-links";

fn link_id_ok(id: &str) -> bool {
    !id.is_empty() && id.len() <= 80 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// `{links: [{id, scope, label, documents, active, created_at, revoked_at, opens, opened_at}]}`.
#[tauri::command]
pub async fn document_links_list(state: State<'_, AppState>) -> Result<Value, String> {
    let token = session_token(&state).ok_or_else(|| "sign_in".to_string())?;
    run(PATH.to_string(), Call::Get, Some(token)).await
}

/// `scope` is `all` or `package`; `documents` are the documents of a package. Answers `{link, url}`.
#[tauri::command]
pub async fn document_link_create(
    state: State<'_, AppState>,
    scope: String,
    label: Option<String>,
    documents: Option<Vec<String>>,
) -> Result<Value, String> {
    let token = session_token(&state).ok_or_else(|| "sign_in".to_string())?;
    let mut body = json!({ "scope": scope, "label": label.unwrap_or_default() });
    if let Some(documents) = documents {
        body["documents"] = json!(documents);
    }
    run(PATH.to_string(), Call::Post(body), Some(token)).await
}

/// Switches the link off for good. Answers `{link}`.
#[tauri::command]
pub async fn document_link_revoke(state: State<'_, AppState>, id: String) -> Result<Value, String> {
    if !link_id_ok(&id) {
        return Err("not_found".to_string());
    }
    let token = session_token(&state).ok_or_else(|| "sign_in".to_string())?;
    run(format!("{PATH}/{id}"), Call::Delete, Some(token)).await
}

/// The documents of a package, for a link to that package.
#[tauri::command]
pub fn pilot_package_document_ids(state: State<AppState>, package_id: String) -> Result<Vec<String>, String> {
    let lock = state.conn.lock().unwrap_or_else(|e| e.into_inner());
    let conn = lock.as_ref().ok_or("No vault open")?;
    let files = crate::db::get_package_files(conn, &package_id).map_err(|e| e.to_string())?;
    Ok(files.into_iter().map(|file| file.doc_id).collect())
}

/// A name that is only a name: no directory part ever becomes a ZIP entry.
fn entry_name(raw: &str) -> Option<String> {
    let portable = raw.replace(['\\', ':'], "_");
    let name = std::path::Path::new(&portable).file_name()?.to_str()?.to_string();
    (!name.is_empty() && name != "." && name != "..").then_some(name)
}

/// The example source of the profile: an archive of the chosen files, built on the device for this session.
#[tauri::command]
pub fn pilot_documents_zip(files: Vec<(String, String)>) -> Result<String, String> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    use std::io::{Cursor, Write};

    if files.is_empty() {
        return Err("No attachments selected".into());
    }
    let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
    let mut used = std::collections::HashSet::new();
    for (name, encoded) in files {
        let base = entry_name(&name).ok_or("Invalid attachment name")?;
        let (stem, ext) = match base.rfind('.') {
            Some(i) if i > 0 => (&base[..i], &base[i..]),
            _ => (base.as_str(), ""),
        };
        let mut unique = base.clone();
        let mut n = 2u32;
        while !used.insert(unique.clone()) {
            unique = format!("{stem}-{n}{ext}");
            n += 1;
        }
        let bytes = STANDARD.decode(encoded).map_err(|e| e.to_string())?;
        zip.start_file(unique, zip::write::SimpleFileOptions::default()).map_err(|e| e.to_string())?;
        zip.write_all(&bytes).map_err(|e| e.to_string())?;
    }
    let archive = zip.finish().map_err(|e| e.to_string())?;
    Ok(STANDARD.encode(archive.into_inner()))
}

#[cfg(test)]
mod tests {
    #[test]
    fn an_archive_keeps_every_file_under_a_plain_name() {
        use base64::{engine::general_purpose::STANDARD, Engine};
        let one = STANDARD.encode(b"one");
        let packed = super::pilot_documents_zip(vec![
            ("passport.pdf".into(), one.clone()),
            ("../../passport.pdf".into(), one.clone()),
            ("C:\\docs\\goc.pdf".into(), one),
        ])
        .unwrap();
        let mut archive = zip::ZipArchive::new(std::io::Cursor::new(STANDARD.decode(packed).unwrap())).unwrap();
        let names: Vec<String> = (0..archive.len()).map(|i| archive.by_index(i).unwrap().name().to_string()).collect();
        assert_eq!(names, ["passport.pdf", "passport-2.pdf", "C__docs_goc.pdf"]);
        assert!(super::pilot_documents_zip(vec![]).is_err());
        assert!(super::pilot_documents_zip(vec![("..".into(), String::new())]).is_err());
    }

    #[test]
    fn a_link_id_cannot_leave_its_path() {
        assert!(super::link_id_ok("a1b2c3d4e5f60718"));
        for bad in ["", "../notifications", "a/b", "a?b", "a b", &"x".repeat(81)] {
            assert!(!super::link_id_ok(bad), "{bad}");
        }
    }
}
