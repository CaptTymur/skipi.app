mod api;
mod commands;
// Account deletion (App Store Guideline 5.1.1(v)). The file lives beside the
// other command modules, but is declared HERE rather than in commands/mod.rs:
// the guard route authorised for 0.4.189 (`mobile-189-native`) covers lib.rs
// and the new file, not commands/mod.rs. Path is `crate::account_delete`.
#[path = "commands/account_delete.rs"]
mod account_delete;
mod cv;
mod db;
mod feedback;
mod frameworks;
mod identity;
mod profiles;
mod templates;

use rusqlite::Connection;
use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;

pub(crate) struct AppState {
    pub sync_epoch: std::sync::atomic::AtomicU64,
    pub sync_worker: Mutex<()>,
    pub conn: Mutex<Option<Connection>>,
    pub vault_path: Mutex<Option<PathBuf>>,
    /// Login accepted before the first vault exists (№162b): parked here until
    /// the first vault opens, then persisted into that vault's `vault_info`.
    pub login_pending: Mutex<Option<commands::app_login::PendingLogin>>,
}

pub(crate) fn config_path() -> PathBuf {
    #[cfg(target_os = "android")]
    {
        // `dirs::config_dir()` is not reliable under Android WebView/Tauri:
        // on the test Pixel it resolved outside the app sandbox, so writes to
        // last_vault silently failed. Keep Skipi config inside the app-private
        // data directory used by this package.
        let dir = PathBuf::from("/data/user/0/app.skipi.seafarer").join("skipi");
        let _ = fs::create_dir_all(&dir);
        return dir.join("config.json");
    }

    let dir = dirs::config_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("skipi");
    let _ = fs::create_dir_all(&dir);
    dir.join("config.json")
}

pub(crate) fn save_last_vault(path: &str) {
    let cfg = config_path();
    // Preserve existing recent_vaults list and prepend (most-recent-first).
    // Capped at 10 entries; duplicates removed.
    let mut recent: Vec<String> = load_recent_vaults();
    recent.retain(|p| p != path);
    recent.insert(0, path.to_string());
    recent.truncate(10);
    let data = serde_json::json!({ "last_vault": path, "recent_vaults": recent });
    let _ = fs::write(cfg, data.to_string());
}

pub(crate) fn load_last_vault() -> Option<String> {
    let cfg = config_path();
    let text = fs::read_to_string(cfg).ok()?;
    let val: serde_json::Value = serde_json::from_str(&text).ok()?;
    val["last_vault"].as_str().map(|s| s.to_string())
}

pub(crate) fn load_recent_vaults() -> Vec<String> {
    let cfg = config_path();
    let Ok(text) = fs::read_to_string(cfg) else {
        return vec![];
    };
    let Ok(val) = serde_json::from_str::<serde_json::Value>(&text) else {
        return vec![];
    };
    val["recent_vaults"]
        .as_array()
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(|s| s.to_string()))
                .collect()
        })
        .unwrap_or_default()
}

/// Wipe all user-facing content from an opened vault DB, preserving the
/// schema_migrations table.
pub(crate) fn reset_vault_content(conn: &Connection) {
    let tables = [
        "documents",
        "vault_info",
        "packages",
        "package_files",
        "ai_corrections",
        "work_history",
        "work_history_files",
        "dispatches",
    ];
    for t in &tables {
        let _ = conn.execute(&format!("DELETE FROM {}", t), []);
    }
}

pub(crate) fn base64_encode(data: &[u8]) -> String {
    data_encoding::BASE64.encode(data)
}

/// Case 1003 (owner 25.12.2026): the commands outside `commands/jobs.rs` that can reach the network and are written
/// without `async` - the messages and the claim of the seafarer's identity.
const NETWORK_COMMANDS_ELSEWHERE: &[&str] = &[
    "messaging_proof",
    "register_my_pubkey",
    "register_my_identity_pubkey",
    "send_encrypted_message",
    "apply_via_e2e",
    "fetch_messages",
    "upload_encrypted_attachment",
    "download_encrypted_attachment",
    "claim_seafarer_identity",
];

/// Case 1003 (owner 25.12.2026, canon 4): a command written without `async` runs where it was received - on the main
/// thread, the one that draws the screen. A named command, one that waits for the server, runs on a thread that may
/// wait instead, and answers the page from there; any other command runs as before.
fn network_off_main_thread<F>(handler: F) -> impl Fn(tauri::ipc::Invoke<tauri::Wry>) -> bool + Send + Sync + 'static
where
    F: Fn(tauri::ipc::Invoke<tauri::Wry>) -> bool + Send + Sync + 'static,
{
    let handler = std::sync::Arc::new(handler);
    move |invoke| {
        let command = invoke.message.command().to_string();
        let command = command.as_str();
        if commands::jobs::NETWORK_COMMANDS.contains(&command) || NETWORK_COMMANDS_ELSEWHERE.contains(&command) {
            let handler = handler.clone();
            tauri::async_runtime::spawn_blocking(move || {
                handler(invoke);
            });
            true
        } else {
            handler(invoke)
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    use commands::{
        academy, account_sync, agency_mailing, ai, app_login, assistant, chartering, crewing, cv_commands, documents, email,
        cv_import, document_links, folder_documents, jobs, mail_intent, messaging, motion, notifications, packages, plugin_device, plugin_reviews, port_reviews, profile, projects, review, salary_survey, store, support, vault, vessel_space,
        work_history,
    };

    tauri::Builder::default()
        .manage(AppState {
            sync_epoch: std::sync::atomic::AtomicU64::new(0),
            sync_worker: Mutex::new(()),
            conn: Mutex::new(None),
            vault_path: Mutex::new(None),
            login_pending: Mutex::new(None),
        })
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_process::init())
        .setup(|app| {
            #[cfg(desktop)]
            app.handle()
                .plugin(tauri_plugin_updater::Builder::new().build())?;
            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .build(),
                )?;
            }
            Ok(())
        })
        .invoke_handler(network_off_main_thread(tauri::generate_handler![
            // Vault lifecycle
            vault::get_vault_types,
            vault::get_last_vault,
            vault::get_app_version,
            vault::get_build_info,
            vault::get_platform,
            vault::get_default_vault_parent,
            vault::get_linux_install_type,
            vault::open_external_url,
            // Motion sensors + keep-awake for plugins (host-runtime 1.2)
            motion::plugin_motion_start,
            motion::plugin_motion_drain,
            motion::plugin_motion_stop,
            motion::plugin_keep_awake,
            // Speech and vibration for plugins (host-runtime 1.3)
            plugin_device::plugin_speak,
            plugin_device::plugin_speech_stop,
            plugin_device::plugin_vibrate,
            // Ratings and reviews of plugins (assistant.skipi.app)
            plugin_reviews::plugin_ratings,
            plugin_reviews::plugin_reviews_list,
            plugin_reviews::plugin_review_save,
            plugin_reviews::plugin_review_delete,
            plugin_reviews::plugin_review_report,
            port_reviews::port_ratings,
            port_reviews::port_reviews_list,
            port_reviews::port_reviews_recent,
            port_reviews::port_review_save,
            port_reviews::port_review_delete,
            port_reviews::port_review_report,
            port_reviews::port_survey_save,
            // Notifications of the account (case 536)
            notifications::notifications_list,
            notifications::notifications_seen,
            notifications::intro_seen,
            notifications::notifications_own_review,
            notifications::document_access_list,
            notifications::document_access_answer,
            notifications::vessel_review_via_account,
            notifications::ai_connections_list,
            notifications::ai_connection_revoke,
            support::support_report,
            vessel_space::vessel_space_me,
            vessel_space::vessel_space_lookup,
            vessel_space::vessel_space_checkin,
            vessel_space::vessel_space_leave,
            vessel_space::vessel_crew_absent,
            vessel_space::vessel_notices_list,
            vessel_space::vessel_notice_post,
            vessel_space::vessel_notice_delete,
            vessel_space::vessel_notice_report,
            vessel_space::vessel_cases_list,
            vessel_space::vessel_case_get,
            vessel_space::vessel_case_open,
            vessel_space::vessel_case_add,
            vessel_space::vessel_case_status,
            vessel_space::vessel_case_delete,
            vessel_space::vessel_case_report,
            vessel_space::vessel_files_list,
            vessel_space::vessel_file_upload,
            vessel_space::vessel_file_publish,
            vessel_space::vessel_file_remove,
            vessel_space::vessel_file_content,
            vessel_space::vessel_file_text,
            vessel_space::vessel_file_rate,
            vessel_space::vessel_file_report,
            vessel_space::vessel_file_open,
            academy::academy_status,
            academy::academy_code,
            academy::academy_device_key,
            academy::academy_unseal,
            cv_import::cv_import_recognize,
            document_links::document_links_list,
            document_links::document_link_create,
            document_links::document_link_revoke,
            document_links::pilot_package_document_ids,
            document_links::pilot_documents_zip,
            salary_survey::salary_survey_state,
            salary_survey::salary_survey_answer,
            projects::projects_for_me,
            projects::projects_section,
            projects::company_get,
            projects::company_profile_save,
            projects::company_project_submit,
            projects::company_offer_add,
            projects::company_offer_remove,
            projects::company_project_checkin,
            projects::project_checkin_get,
            projects::project_checkin_save,
            projects::project_checkin_dates,
            projects::project_checkin_remove,
            chartering::chartering_access,
            chartering::chartering_market,
            chartering::chartering_pulse,
            chartering::chartering_market_seen,
            chartering::chartering_market_contact,
            chartering::chartering_circulation_stats,
            chartering::chartering_counterparts,
            chartering::chartering_counterpart,
            store::store_offer,
            store::store_purchase,
            store::store_restore,
            chartering::chartering_cargoes,
            chartering::chartering_cargo,
            chartering::chartering_cargo_save,
            chartering::chartering_cargo_remove,
            chartering::chartering_pair_save,
            chartering::chartering_pair_remove,
            chartering::chartering_event_add,
            chartering::chartering_positions,
            chartering::chartering_position_save,
            chartering::chartering_position_remove,
            chartering::chartering_items,
            chartering::chartering_item_save,
            chartering::chartering_item_remove,
            chartering::chartering_open_mail,
            vault::install_deb_update,
            vault::set_window_title,
            vault::create_vault,
            vault::open_vault,
            vault::close_vault,
            vault::get_current_vault_path,
            vault::get_vault_path,
            vault::get_vault_identity_key,
            vault::get_identity_trust_status,
            vault::delete_vault,
            vault::export_vault_backup,
            vault::import_vault_backup,
            // Documents
            documents::get_documents,
            documents::update_expiry,
            documents::update_doc_field,
            documents::attach_file,
            folder_documents::list_folder_documents,
            documents::attach_file_bytes,
            documents::attach_pdf_pages,
            documents::read_file_base64,
            documents::render_document_thumbnail,
            documents::render_document_pdf_preview,
            documents::get_document_file_path,
            documents::open_document_file,
            documents::export_documents_bundle,
            documents::add_custom_doc,
            documents::add_catalog_doc,
            documents::delete_doc,
            // AI assistant (server-proxied chat)
            assistant::assistant_chat,
            // AI recognition
            ai::ai_preview_recognize,
            ai::ai_classify_file,
            ai::ai_recognize,
            ai::save_api_key,
            ai::get_api_key,
            ai::get_effective_api_key,
            ai::save_ai_correction,
            ai::save_ocr_label,
            ai::get_ai_corrections,
            ai::category_has_template,
            ai::update_field_statuses,
            // Packages & dispatch
            packages::create_package,
            packages::ensure_all_documents_package,
            packages::get_packages,
            packages::export_package,
            packages::dispatch_package,
            packages::get_dispatches,
            packages::delete_package,
            packages::open_file_in_default,
            packages::open_email_with_attachment,
            packages::list_mail_clients,
            packages::prepare_dispatch_attachments,
            packages::record_dispatch_history,
            packages::get_dispatch_dir,
            agency_mailing::agency_mailing_database_path,
            agency_mailing::fetch_agency_mailing_database,
            // Profile
            profile::get_profile_taxonomy,
            profile::get_optional_categories,
            profile::get_active_template_ids,
            profile::get_conditional_template_ids,
            profile::get_required_docs,
            profile::get_document_catalog,
            profile::create_profile_vault,
            profile::get_profile_status,
            profile::get_seafarer_frameworks,
            profile::get_vessel_frameworks,
            profile::get_vessel_required_docs,
            profile::get_vessel_taxonomy,
            profile::create_vessel_profile_vault,
            vault::get_recent_vaults,
            vault::forget_recent_vault,
            profile::get_matchable_profile,
            profile::claim_seafarer_identity,
            profile::get_jobs_readiness_status,
            profile::get_seafarer_personal,
            profile::set_seafarer_personal,
            profile::upload_profile_photo,
            profile::upload_profile_photo_bytes,
            profile::clear_profile_photo,
            profile::get_profile_photo_abs_path,
            profile::get_profile_photo_data_url,
            // Skipi account profile sync (№192/707 one-account sync; manual transfer removed in tasks/004)
            account_sync::vault_sync::enable_account_sync,
            account_sync::vault_sync::restore_account_profile,
            account_sync::vault_sync::disable_account_sync,
            account_sync::vault_sync::get_account_sync_status,
            account_sync::vault_sync::sync_account_now,
            account_sync::vault_sync::resolve_account_sync_conflict,
            // App login hard gate (№117): login/logout/status
            app_login::app_login,
            app_login::app_logout,
            app_login::app_login_status,
            app_login::app_social_start,
            app_login::app_social_claim,
            crewing::crewing_connection,
            commands::crewing_intake::crewing_intake_alias_list,
            commands::crewing_intake::crewing_intake_alias_reveal,
            commands::crewing_intake::crewing_intake_alias_create,
            commands::crewing_intake::crewing_intake_alias_rotate,
            commands::crewing_intake::crewing_intake_alias_pause,
            commands::crewing_intake::crewing_intake_alias_resume,
            commands::crewing_intake::crewing_intake_alias_revoke,
            commands::crewing_intake::crewing_intake_candidate_submit,
            commands::crewing_intake::crewing_intake_candidate_list,
            commands::crewing_intake::crewing_intake_candidate_get,
            commands::crewing_intake::crewing_intake_fact_list,
            commands::crewing_intake::crewing_intake_fact_record,
            commands::crewing_intake::crewing_intake_fact_correct,
            commands::crewing_intake::crewing_intake_candidate_rank,
            commands::crewing_intake::crewing_intake_rank_list,
            commands::crewing_intake::crewing_intake_response_contact,
            commands::crewing_intake::crewing_intake_response_messages,
            commands::crewing_intake::crewing_intake_response_message_send,
            commands::crewing_intake::crewing_intake_document_access_request,
            commands::crewing_intake::crewing_seafarer_documents,
            commands::crewing_intake::crewing_seafarer_document_save,
            commands::crewing_intake::crewing_seafarers_list,
            commands::crewing_intake::crewing_seafarers_save,
            commands::crewing_intake::crewing_seafarers_update,
            commands::crewing_intake::crewing_seafarers_remove,
            commands::crewing_intake::crewing_intake_shortlist_confirm,
            commands::crewing_intake::crewing_intake_shortlist_withdraw,
            commands::crewing_intake::crewing_intake_shortlist_hold,
            commands::crewing_intake::crewing_intake_shortlist_release,
            commands::crewing_intake::crewing_intake_profile_shortlist,
            commands::crewing_intake::crewing_intake_matching_profile_list,
            commands::crewing_intake::crewing_intake_matching_profile_publication,
            commands::crewing_intake::crewing_intake_object_download,
            commands::crewing_intake::crewing_intake_attachment_download,
            commands::crewing_intake::crewing_intake_attachment_page,
            commands::crewing_intake::crewing_intake_open_saved,
            commands::crewing_intake::crewing_customer_letter_prepare,
            commands::crewing_contact::open_mailto,
            commands::crewing_compliance::fetch_compliance_profiles,
            commands::crewing_compliance::fetch_crewing_organisation,
            commands::crewing_compliance::save_crewing_organisation,
            commands::crewing_compliance::create_compliance_profile,
            commands::crewing_compliance::update_compliance_profile,
            commands::crewing_compliance::archive_compliance_profile,
            // In-app account deletion (App Store 5.1.1(v))
            account_delete::delete_account,
            account_delete::delete_account_options,
            account_delete::delete_account_social_start,
            account_delete::delete_account_social_finish,
            // CV
            cv_commands::get_cv_data,
            cv_commands::export_cv_docx,
            cv_commands::export_cv_pdf,
            // Work history
            work_history::add_work_history,
            work_history::update_work_history,
            work_history::get_work_history,
            work_history::delete_work_entry,
            work_history::attach_work_file,
            work_history::get_work_files,
            work_history::delete_work_file,
            work_history::open_work_file,
            work_history::set_work_evidence_folder,
            work_history::open_work_evidence_folder,
            work_history::auto_create_work_evidence_folder,
            // SMTP outgoing mail
            email::suggest_smtp_from_email,
            email::get_smtp_config,
            email::save_smtp_config,
            email::clear_smtp_config,
            email::test_smtp_connection,
            email::send_email_smtp,
            // Public jobs board
            jobs::fetch_jobs,
            jobs::fetch_published_profiles,
            jobs::jobs_step,
            jobs::jobs_response_endpoint,
            jobs::ensure_profile_response_id,
            jobs::jobs_response_receipts,
            jobs::jobs_my_responses,
            jobs::sign_self_session_challenge,
            jobs::seafarer_identity_entry_state,
            jobs::seafarer_identity_of_account,
            jobs::ensure_seafarer_identity,
            jobs::submit_profile_response,
            jobs::fetch_vessel_projection,
            jobs::fetch_recent_vessel_reviews,
            jobs::fetch_skipi_info_index,
            jobs::job_apply_click,
            jobs::job_hide,
            jobs::open_mail_with_attachment,
            jobs::get_downloads_dir,
            mail_intent::create_email_file,
            mail_intent::mobile_share_dispatch,
            feedback::init_app_diagnostics,
            feedback::app_heartbeat,
            feedback::mark_app_shutdown,
            feedback::record_app_diagnostic,
            feedback::get_feedback_prompt_state,
            feedback::postpone_app_feedback,
            feedback::submit_app_feedback,
            feedback::list_app_feedback,
            // E2E messaging
            messaging::get_api_base_override,
            messaging::get_my_identity,
            messaging::register_my_pubkey,
            messaging::messaging_proof,
            messaging::onboard_crew_sign_accept,
            messaging::register_my_identity_pubkey,
            messaging::send_encrypted_message,
            messaging::fetch_messages,
            messaging::apply_via_e2e,
            messaging::upload_encrypted_attachment,
            messaging::download_encrypted_attachment,
            messaging::open_path_with_default,
            // Vessel review identity (separate from crewing-facing identity)
            review::get_or_create_review_pubkey,
            review::compute_local_experience_hash,
            review::record_local_vessel_review,
        ]))
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
