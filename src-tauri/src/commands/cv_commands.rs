use crate::cv;
use crate::AppState;
use std::path::PathBuf;
use tauri::State;

/// Return the CV data as a structured JSON payload for the in-app view.
#[tauri::command]
pub fn get_cv_data(state: State<AppState>) -> Result<cv::CvData, String> {
    let lock = state.conn.lock().unwrap_or_else(|e| e.into_inner());
    let conn = lock.as_ref().ok_or("No vault open")?;
    cv::build_cv_data(conn)
}

/// Render the CV to a .docx file at the given path. `layout` — `brief` / `sea`; nothing is the
/// full Application Form (case 882).
#[tauri::command]
pub fn export_cv_docx(state: State<AppState>, output_path: String, layout: Option<String>) -> Result<String, String> {
    let lock = state.conn.lock().unwrap_or_else(|e| e.into_inner());
    let conn = lock.as_ref().ok_or("No vault open")?;
    let data = cv::build_cv_data(conn)?;
    let out = PathBuf::from(&output_path);
    cv::render_cv_docx_layout(&data, &out, cv::CvLayout::parse(layout.as_deref()))?;
    Ok(output_path)
}

/// Render the CV to a .pdf file at the given path using printpdf. `layout` — as in `export_cv_docx`.
#[tauri::command]
pub fn export_cv_pdf(state: State<AppState>, output_path: String, layout: Option<String>) -> Result<String, String> {
    let vault_lock = state.vault_path.lock().unwrap_or_else(|e| e.into_inner());
    let vault_path = vault_lock.as_ref().ok_or("No vault open")?;
    let conn_lock = state.conn.lock().unwrap_or_else(|e| e.into_inner());
    let conn = conn_lock.as_ref().ok_or("No vault open")?;
    let data = cv::build_cv_data(conn)?;
    let photo_abs = data
        .personal
        .photo_path
        .as_ref()
        .map(|rel| vault_path.join(rel))
        .filter(|p| p.exists());
    let out = PathBuf::from(&output_path);
    cv::render_cv_pdf_layout(&data, &out, photo_abs.as_deref(), cv::CvLayout::parse(layout.as_deref()))?;
    Ok(output_path)
}
