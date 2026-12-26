// CV module — derived view over vault_info + documents + work_history.
//
// Responsibilities:
//   1. build_cv_data(conn): reads the vault and returns a structured CvData
//      for the in-app CV view (serialized to JSON for the frontend).
//   2. render_cv_docx(data, path): writes a minimal valid .docx to the given
//      path, containing personal details, grouped certificates, and work
//      history as Word tables/paragraphs.
//
// The .docx is hand-crafted via the existing `zip` crate — no new dependency.
// A minimal docx only needs four files inside the zip:
//   [Content_Types].xml
//   _rels/.rels
//   word/document.xml
//   word/_rels/document.xml.rels
//
// Word opens this happily and shows our content with default formatting.

use crate::db;
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use std::fs::File;
use std::io::Write;
use std::path::Path;

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct CvPersonal {
    pub name: String,
    pub rank: Option<String>,
    pub stcw_level: Option<String>,
    pub vessel_type: Option<String>,
    // Extended personal details (stored in vault_info as `personal_*` keys).
    // Used by the generated PDF CV to fill in the employment-application style form.
    pub surname: Option<String>,
    pub first_name: Option<String>,
    pub date_of_birth: Option<String>,
    pub place_of_birth: Option<String>,
    pub nationality: Option<String>,
    pub home_address: Option<String>,
    pub phones: Option<String>,
    pub nearest_airport: Option<String>,
    pub nearest_intl_airport: Option<String>,
    pub available_from: Option<String>,
    pub email: Option<String>,
    /// Path (relative to the vault root) to the seafarer photo if uploaded.
    pub photo_path: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct CvCertificate {
    pub title: String,
    pub category: String,
    pub doc_number: Option<String>,
    pub issued_by: Option<String>,
    pub valid_from: Option<String>,
    pub valid_to: Option<String>,
    #[serde(default)]
    pub is_permanent: bool,
    pub regulatory_basis: Option<String>,
    pub status: String, // "valid" | "warning" | "expired" | "none"
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct CvWorkEntry {
    pub vessel_name: String,
    pub vessel_type: Option<String>,
    pub imo: Option<String>,
    pub flag: Option<String>,
    pub company: Option<String>,
    pub position: String,
    pub sign_on: Option<String>,
    pub sign_off: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct CvData {
    pub personal: CvPersonal,
    pub certificates: Vec<CvCertificate>,
    pub work_history: Vec<CvWorkEntry>,
    /// Days of sea time derived from work_history (rough: sum of sign_off - sign_on).
    pub total_sea_days: i64,
    /// Total recorded days served per position, sorted by descending duration.
    pub experience_by_position: Vec<(String, i64)>,
}

/// Format a day count as "Xy Ym · Zd" (years, months, days).
pub fn format_duration_days(days: i64) -> String {
    let d = days.max(0);
    let years = d / 365;
    let months = (d % 365) / 30;
    let mut parts: Vec<String> = Vec::new();
    if years > 0 {
        parts.push(format!("{}y", years));
    }
    if months > 0 {
        parts.push(format!("{}m", months));
    }
    let head = if parts.is_empty() {
        "0m".to_string()
    } else {
        parts.join(" ")
    };
    format!("{} · {}d", head, d)
}

/// Days between sign_on and sign_off for one entry (0 if missing/invalid).
fn work_entry_days(w: &CvWorkEntry) -> i64 {
    use chrono::NaiveDate;
    let on = w
        .sign_on
        .as_deref()
        .and_then(|s| NaiveDate::parse_from_str(s, "%Y-%m-%d").ok());
    let off = w
        .sign_off
        .as_deref()
        .and_then(|s| NaiveDate::parse_from_str(s, "%Y-%m-%d").ok());
    match (on, off) {
        (Some(a), Some(b)) if b > a => (b - a).num_days(),
        _ => 0,
    }
}

// -------- Build from DB ------------------------------------------------------

/// Classify a document by expiry relative to today:
///   - "none"     — no file and no valid_to set
///   - "expired"  — valid_to < today
///   - "warning"  — valid_to within 90 days
///   - "valid"    — valid_to > 90 days away, or a permanent document that is filled in
///   - "undated"  — filled in, not permanent, no expiry date entered: nothing is
///                  claimed about its validity (case 664, item 6)
fn classify_status(valid_to: Option<&str>, has_payload: bool, is_permanent: bool) -> String {
    use chrono::{Duration, NaiveDate, Utc};
    if is_permanent {
        return if has_payload { "valid" } else { "none" }.to_string();
    }
    if valid_to.is_none() && !has_payload {
        return "none".to_string();
    }
    let today = Utc::now().date_naive();
    match valid_to.and_then(|s| NaiveDate::parse_from_str(s, "%Y-%m-%d").ok()) {
        Some(d) => {
            if d < today {
                "expired".to_string()
            } else if d - today < Duration::days(90) {
                "warning".to_string()
            } else {
                "valid".to_string()
            }
        }
        None => "undated".to_string(),
    }
}

fn certificate_expiry_text(cert: &CvCertificate) -> String {
    if cert.is_permanent {
        return "Permanent".to_string();
    }
    cert.valid_to
        .as_deref()
        .filter(|s| !s.is_empty())
        .unwrap_or("—")
        .to_string()
}

fn cv_email(account: Option<String>, profile: Option<String>) -> Option<String> {
    [account, profile].into_iter().flatten().map(|s| s.trim().to_string()).find(|s| !s.is_empty())
}

/// Assemble the CV data structure from an open DB connection.
pub fn build_cv_data(conn: &Connection) -> Result<CvData, String> {
    let info = db::get_vault_info(conn).map_err(|e| e.to_string())?;

    let p = |k: &str| db::get_vault_info_value(conn, k);
    let personal = CvPersonal {
        name: if info.name.is_empty() {
            "Seafarer".to_string()
        } else {
            info.name
        },
        rank: p("personal_rank").or(info.rank),
        stcw_level: p("stcw_level").map(|s| match s.as_str() {
            "support" => "Support".to_string(),
            "operational" => "Operational".to_string(),
            "management" => "Management".to_string(),
            other => other.to_string(),
        }),
        vessel_type: info.vessel_type,
        surname: p("personal_surname"),
        first_name: p("personal_first_name"),
        date_of_birth: p("personal_dob"),
        place_of_birth: p("personal_place_of_birth"),
        nationality: p("personal_nationality"),
        home_address: p("personal_home_address"),
        phones: p("personal_phones"),
        nearest_airport: p("personal_nearest_airport"),
        nearest_intl_airport: p("personal_nearest_intl_airport"),
        available_from: p("personal_available_from"),
        // Case 708: the profile has no e-mail field; the CV carries the address of the Skipi account,
        // a vault that is not signed in — the one an older version kept in the profile.
        email: cv_email(p(crate::commands::app_login::USER_EMAIL_KEY), p("personal_email")),
        photo_path: p("personal_photo_path"),
    };

    let docs = db::get_all_docs(conn).map_err(|e| e.to_string())?;
    let has_certificate_payload = |d: &db::DocRecord| {
        d.file_name.is_some()
            || d.sha256.as_ref().map(|s| !s.trim().is_empty()).unwrap_or(false)
            || d.file_size.unwrap_or(0) > 0
            || d.doc_number
                .as_ref()
                .map(|s| !s.trim().is_empty())
                .unwrap_or(false)
            || d.issued_by
                .as_ref()
                .map(|s| !s.trim().is_empty())
                .unwrap_or(false)
            || d.valid_from
                .as_ref()
                .map(|s| !s.trim().is_empty())
                .unwrap_or(false)
    };
    let certificates: Vec<CvCertificate> = docs
        .iter()
        // A CV should only show documents the seafarer actually has or entered.
        // Some profile templates prefill expiry/permanent values for required
        // placeholders; expiry/permanent alone is not enough to claim a
        // certificate in the CV.
        .filter(|d| has_certificate_payload(d))
        .map(|d| CvCertificate {
            title: d.title.clone(),
            category: d.category.clone(),
            doc_number: d.doc_number.clone(),
            issued_by: d.issued_by.clone(),
            valid_from: d.valid_from.clone(),
            valid_to: d.valid_to.clone(),
            is_permanent: d.is_permanent,
            regulatory_basis: d.regulatory_basis.clone(),
            status: classify_status(
                d.valid_to.as_deref(),
                has_certificate_payload(d),
                d.is_permanent,
            ),
        })
        .collect();
    let certificates = in_cv_order(certificates);

    // get_work_history returns JSON values — unpack them into typed entries.
    let work_history: Vec<CvWorkEntry> = db::get_work_history(conn)
        .map_err(|e| e.to_string())?
        .into_iter()
        .map(|w| {
            let s = |k: &str| w.get(k).and_then(|v| v.as_str()).map(|s| s.to_string());
            let s_req = |k: &str| s(k).unwrap_or_default();
            CvWorkEntry {
                vessel_name: s_req("vessel_name"),
                vessel_type: s("vessel_type"),
                imo: s("imo"),
                flag: s("flag"),
                company: s("company"),
                position: s_req("position"),
                sign_on: s("sign_on"),
                sign_off: s("sign_off"),
            }
        })
        .collect();

    // Compute total sea days: rough sum of (sign_off - sign_on) across entries.
    let total_sea_days: i64 = work_history.iter().map(work_entry_days).sum();

    // Aggregate recorded days per position, sorted by descending duration.
    let experience_by_position: Vec<(String, i64)> = {
        let mut acc: Vec<(String, i64)> = Vec::new();
        for w in &work_history {
            let days = work_entry_days(w);
            let pos = if w.position.trim().is_empty() {
                "Unspecified".to_string()
            } else {
                w.position.trim().to_string()
            };
            if let Some(e) = acc.iter_mut().find(|(p, _)| *p == pos) {
                e.1 += days;
            } else {
                acc.push((pos, days));
            }
        }
        acc.sort_by(|a, b| b.1.cmp(&a.1));
        acc
    };

    Ok(CvData {
        personal,
        certificates,
        work_history,
        total_sea_days,
        experience_by_position,
    })
}

// -------- DOCX generation ----------------------------------------------------

/// XML-escape a text run before embedding in Word XML.
fn x(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

/// Build a Word paragraph with a single run. Optional bold + font size (half-points).
fn para(text: &str, bold: bool, size_half_pt: u32) -> String {
    let rpr = format!(
        "<w:rPr>{}{}</w:rPr>",
        if bold { "<w:b/>" } else { "" },
        if size_half_pt > 0 {
            format!(
                "<w:sz w:val=\"{}\"/><w:szCs w:val=\"{}\"/>",
                size_half_pt, size_half_pt
            )
        } else {
            String::new()
        },
    );
    format!(
        "<w:p><w:r>{}<w:t xml:space=\"preserve\">{}</w:t></w:r></w:p>",
        rpr,
        x(text)
    )
}

/// Empty spacer paragraph.
fn spacer() -> &'static str {
    "<w:p/>"
}

/// Section heading paragraph (bold, 14pt, pilcrow marker).
fn heading(text: &str) -> String {
    para(text, true, 28)
}

/// Case 1009 (owner 25.12.2026): «the CV is saved to DOCX as text without tables». The text width of the page in
/// twentieths of a point: the widths of the columns of every table add up to it.
const DOCX_TEXT_WIDTH: u32 = 9360;

/// One cell of a Word table: its lines, each a paragraph; the first may be bold; a head cell is shaded.
fn table_cell(width: u32, lines: &[&str], bold: bool, shaded: bool, span: usize) -> String {
    let mut out = format!(
        "<w:tc><w:tcPr><w:tcW w:w=\"{}\" w:type=\"dxa\"/>{}{}</w:tcPr>",
        width,
        if span > 1 { format!("<w:gridSpan w:val=\"{}\"/>", span) } else { String::new() },
        if shaded { "<w:shd w:val=\"clear\" w:color=\"auto\" w:fill=\"D9E0F0\"/>" } else { "" },
    );
    for (i, line) in lines.iter().enumerate() {
        out.push_str(&para(line, bold && i == 0, if i == 0 { 20 } else { 16 }));
    }
    if lines.is_empty() {
        out.push_str(spacer());
    }
    out.push_str("</w:tc>");
    out
}

/// A Word table with borders: an optional shaded head row, then the rows. A row is its cells; a cell is its lines.
/// A row of one cell in a table of several columns runs the whole width — the name of a group.
fn table(widths: &[u32], heads: &[&str], rows: &[Vec<Vec<String>>]) -> String {
    let border = |side: &str| format!("<w:{} w:val=\"single\" w:sz=\"4\" w:space=\"0\" w:color=\"9AA5BD\"/>", side);
    let mut out = format!(
        "<w:tbl><w:tblPr><w:tblW w:w=\"{}\" w:type=\"dxa\"/><w:tblBorders>{}</w:tblBorders><w:tblLayout w:type=\"fixed\"/></w:tblPr><w:tblGrid>{}</w:tblGrid>",
        widths.iter().sum::<u32>(),
        ["top", "left", "bottom", "right", "insideH", "insideV"].iter().map(|s| border(s)).collect::<String>(),
        widths.iter().map(|w| format!("<w:gridCol w:w=\"{}\"/>", w)).collect::<String>(),
    );
    if !heads.is_empty() {
        out.push_str("<w:tr><w:trPr><w:tblHeader/></w:trPr>");
        for (i, h) in heads.iter().enumerate() {
            out.push_str(&table_cell(widths[i], &[h], true, true, 1));
        }
        out.push_str("</w:tr>");
    }
    for row in rows {
        out.push_str("<w:tr>");
        if row.len() == 1 && widths.len() > 1 {
            let lines: Vec<&str> = row[0].iter().map(String::as_str).collect();
            out.push_str(&table_cell(widths.iter().sum(), &lines, true, true, widths.len()));
        } else {
            for (i, cell) in row.iter().enumerate() {
                let lines: Vec<&str> = cell.iter().map(String::as_str).collect();
                out.push_str(&table_cell(widths[i], &lines, false, false, 1));
            }
        }
        out.push_str("</w:tr>");
    }
    out.push_str("</w:tbl>");
    out
}

/// A table of labels and values: the label bold in the first column.
fn label_table(pairs: &[(&str, &str)]) -> String {
    let widths = [2800, DOCX_TEXT_WIDTH - 2800];
    let mut out = table(&widths, &[], &[]);
    out.truncate(out.len() - "</w:tbl>".len());
    for (label, value) in pairs {
        out.push_str("<w:tr>");
        out.push_str(&table_cell(widths[0], &[label], true, false, 1));
        out.push_str(&table_cell(widths[1], &[value], false, false, 1));
        out.push_str("</w:tr>");
    }
    out.push_str("</w:tbl>");
    out
}

/// Where a category of documents stands in the CV (case 1004, owner 26.12.2026): who the seafarer is, what the seafarer
/// is licensed for, the mandatory training, the training by department, by type of vessel, the medical papers, then any
/// other category by its name, and the documents the seafarer named himself last.
fn category_place(category: &str) -> usize {
    const ORDER: [&str; 18] = [
        "Passport", "Seaman's Book", "Flag Seaman's Book", "Visas",
        "Certificate of Competency", "Flag CoC Endorsement", "Ratings Certificate",
        "STCW Mandatory", "STCW Specific",
        "Deck Training", "Engine Training", "Catering",
        "Tanker Training", "Tanker Specific", "Bulk Carrier Specific", "Passenger Ship Training", "Passenger Ship Specific",
        "Medical",
    ];
    match category {
        "Custom" => ORDER.len() + 1,
        c => ORDER.iter().position(|o| *o == c).unwrap_or(ORDER.len()),
    }
}

/// The documents in the order of the CV; inside a category the order they came in is kept.
fn in_cv_order(mut certificates: Vec<CvCertificate>) -> Vec<CvCertificate> {
    certificates.sort_by(|a, b| {
        category_place(&a.category).cmp(&category_place(&b.category)).then_with(|| a.category.cmp(&b.category))
    });
    certificates
}

/// The contracts as a table with the heads and the cells of the PDF.
fn contracts_table(contracts: &[&CvWorkEntry]) -> String {
    let rows: Vec<Vec<Vec<String>>> = contracts.iter().map(|w| contract_cells(w).into_iter().map(|c| vec![c]).collect()).collect();
    table(&[1700, 2660, 1500, 1200, 1200, 1100], &CONTRACT_HEADS, &rows)
}

/// Generate the word/document.xml body XML from CvData.
fn build_document_xml(data: &CvData) -> String {
    let mut body = String::new();
    let p = &data.personal;

    // Title
    body.push_str(&para(&p.name, true, 40));
    body.push_str(&para("Seafarer CV", false, 22));
    body.push_str(spacer());

    // Personal details — the fields of the form of the PDF, label and value.
    body.push_str(&heading("Personal details"));
    let sea_time = if data.total_sea_days > 0 { format!("{} days", data.total_sea_days) } else { "—".to_string() };
    let mut personal: Vec<(&str, &str)> = vec![
        ("Rank", blank(&p.rank)),
        ("Available from", blank(&p.available_from)),
        ("Surname", blank(&p.surname)),
        ("First name", blank(&p.first_name)),
        ("Date of birth", blank(&p.date_of_birth)),
        ("Place of birth", blank(&p.place_of_birth)),
        ("Citizenship", blank(&p.nationality)),
        ("Phones", blank(&p.phones)),
        ("Email", blank(&p.email)),
        ("Nearest airport", blank(&p.nearest_airport)),
        ("Nearest intl airport", blank(&p.nearest_intl_airport)),
        ("Home address", blank(&p.home_address)),
    ];
    if p.stcw_level.as_deref().is_some_and(|v| !v.is_empty()) {
        personal.push(("STCW level", blank(&p.stcw_level)));
    }
    if p.vessel_type.as_deref().is_some_and(|v| !v.is_empty()) {
        personal.push(("Vessel experience", blank(&p.vessel_type)));
    }
    personal.push(("Total recorded sea time", &sea_time));
    body.push_str(&label_table(&personal));
    body.push_str(spacer());

    // Certificates — one table; the name of a category runs the whole width above its rows.
    body.push_str(&heading("Certificates & qualifications"));
    let mut by_cat: Vec<(&str, Vec<&CvCertificate>)> = Vec::new();
    for c in &data.certificates {
        match by_cat.iter_mut().find(|(cat, _)| *cat == c.category.as_str()) {
            Some((_, certs)) => certs.push(c),
            None => by_cat.push((c.category.as_str(), vec![c])),
        }
    }
    if data.certificates.is_empty() {
        body.push_str(&para("(no certificates on file)", false, 22));
    } else {
        let mut rows: Vec<Vec<Vec<String>>> = Vec::new();
        for (cat, certs) in &by_cat {
            rows.push(vec![vec![cat.to_string()]]);
            for c in certs {
                let mut title = vec![c.title.clone()];
                if let Some(reg) = c.regulatory_basis.as_deref().filter(|r| !r.is_empty()) {
                    title.push(reg.to_string());
                }
                let expiry = format!(
                    "{}{}",
                    certificate_expiry_text(c),
                    match c.status.as_str() {
                        "expired" => " [EXPIRED]",
                        "warning" => " [EXPIRING SOON]",
                        _ => "",
                    }
                );
                rows.push(vec![title, vec![blank(&c.doc_number).to_string()], vec![blank(&c.valid_from).to_string()], vec![expiry]]);
            }
        }
        body.push_str(&table(&[4560, 1700, 1400, 1700], &["TITLE", "DOC NO", "ISSUED", "EXPIRY"], &rows));
    }
    body.push_str(spacer());

    // Experience by position — total time served in each rank.
    if !data.experience_by_position.is_empty() {
        body.push_str(&heading("Experience by position"));
        let rows: Vec<Vec<Vec<String>>> = data.experience_by_position.iter().map(|(pos, days)| vec![vec![pos.clone()], vec![format_duration_days(*days)]]).collect();
        body.push_str(&table(&[2800, DOCX_TEXT_WIDTH - 2800], &["POSITION", "TIME SERVED"], &rows));
        body.push_str(spacer());
    }

    // Work history
    body.push_str(&heading("Sea-going experience"));
    if data.work_history.is_empty() {
        body.push_str(&para("(no work history recorded)", false, 22));
    } else {
        let rows: Vec<Vec<Vec<String>>> = data.work_history.iter().map(|w| {
            let mut vessel = vec![w.vessel_name.clone()];
            let about: Vec<String> = [
                w.vessel_type.as_deref().filter(|t| !t.is_empty()).map(str::to_string),
                w.flag.as_deref().filter(|f| !f.is_empty()).map(|f| format!("flag {}", f)),
            ].into_iter().flatten().collect();
            if !about.is_empty() {
                vessel.push(about.join(" · "));
            }
            if let Some(c) = w.company.as_deref().filter(|c| !c.is_empty()) {
                vessel.push(c.to_string());
            }
            let cells = contract_cells(w);
            vec![vessel, vec![blank(&w.imo).to_string()], vec![w.position.clone()], vec![cells[3].clone()], vec![cells[4].clone()], vec![cells[5].clone()]]
        }).collect();
        body.push_str(&table(&[2900, 1100, 1800, 1230, 1230, 1100], &["VESSEL", "IMO", "POSITION", "FROM", "TO", "SERVED"], &rows));
    }
    body.push_str(spacer());

    // Footer
    body.push_str(&para(
        "Generated by Skipi — local-first maritime document management.",
        false,
        16,
    ));

    format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:body>{}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body>
</w:document>"#,
        body
    )
}

/// Render the full CV as a .docx file at the given path.
/// Creates a minimal valid Word document containing all four required parts
/// inside a zip container.
pub fn render_cv_docx(data: &CvData, path: &Path) -> Result<(), String> {
    write_docx(path, &build_document_xml(data))
}

/// Write `document_xml` as the body of a minimal valid Word container.
fn write_docx(path: &Path, doc_xml: &str) -> Result<(), String> {
    let file = File::create(path).map_err(|e| format!("Cannot create file: {}", e))?;
    let mut zip = zip::ZipWriter::new(file);
    let options = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated);

    // 1. [Content_Types].xml — tells Word what MIME types are inside
    let content_types = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>"#;
    zip.start_file("[Content_Types].xml", options)
        .map_err(|e| e.to_string())?;
    zip.write_all(content_types.as_bytes())
        .map_err(|e| e.to_string())?;

    // 2. _rels/.rels — package root relationships
    let root_rels = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>"#;
    zip.start_file("_rels/.rels", options)
        .map_err(|e| e.to_string())?;
    zip.write_all(root_rels.as_bytes())
        .map_err(|e| e.to_string())?;

    // 3. word/_rels/document.xml.rels — document-level relationships (empty is fine)
    let doc_rels = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
</Relationships>"#;
    zip.start_file("word/_rels/document.xml.rels", options)
        .map_err(|e| e.to_string())?;
    zip.write_all(doc_rels.as_bytes())
        .map_err(|e| e.to_string())?;

    // 4. word/document.xml — the actual body
    zip.start_file("word/document.xml", options)
        .map_err(|e| e.to_string())?;
    zip.write_all(doc_xml.as_bytes())
        .map_err(|e| e.to_string())?;

    zip.finish().map_err(|e| e.to_string())?;
    Ok(())
}

// -------- PDF generation (printpdf) ------------------------------------------
//
// The PDF is modelled on a seafarer employment-application form. A4, portrait,
// built-in Helvetica font (no external fonts — keeps the binary tiny and avoids
// a font-file asset bundle). Layout is grid-based with labels in a lighter
// weight and values in regular. Sections: header strip, Personal Details,
// Documents summary, Certificates table, Sea Service table.

// Note: printpdf 0.7 uses `Mm(pub f32)`, so we cast at the wrapping sites.
// Helper signatures stay `f64` to minimise churn in call sites throughout
// this module. Drawing primitives in 0.7 are `Line` (stroke-only, via
// `add_line`) and `Polygon { rings, mode, winding_order }` (fill or
// stroke, via `add_polygon`).
use printpdf::{
    BuiltinFont, Color, Image, ImageTransform, IndirectFontRef, Line, Mm, PdfDocument, PdfDocumentReference,
    PdfLayerReference, Point, Polygon, Rgb,
};
// PaintMode + WindingOrder live under the `path` module in printpdf 0.7.
use printpdf::path::{PaintMode, WindingOrder};

/// Build a closed quadrilateral ring in mm for rectangular shapes.
fn rect_ring(x: f64, y: f64, w: f64, h: f64) -> Vec<(Point, bool)> {
    vec![
        (Point::new(Mm(x as f32), Mm(y as f32)), false),
        (Point::new(Mm((x + w) as f32), Mm(y as f32)), false),
        (Point::new(Mm((x + w) as f32), Mm((y + h) as f32)), false),
        (Point::new(Mm(x as f32), Mm((y + h) as f32)), false),
    ]
}

/// Draw a filled rectangle at (x, y) with width `w` and height `h` (all in mm).
fn pdf_fill_rect(layer: &PdfLayerReference, x: f64, y: f64, w: f64, h: f64, color: Color) {
    layer.set_fill_color(color);
    let poly = Polygon {
        rings: vec![rect_ring(x, y, w, h)],
        mode: PaintMode::Fill,
        winding_order: WindingOrder::NonZero,
    };
    layer.add_polygon(poly);
}

/// Draw a stroked rectangle (outline only).
fn pdf_stroke_rect(layer: &PdfLayerReference, x: f64, y: f64, w: f64, h: f64) {
    layer.set_outline_color(Color::Rgb(Rgb::new(0.55, 0.55, 0.6, None)));
    layer.set_outline_thickness(0.3);
    // In printpdf 0.7 `Line` is stroke-only and drawn with `add_line`.
    let line = Line {
        points: rect_ring(x, y, w, h),
        is_closed: true,
    };
    layer.add_line(line);
}

/// Write text at (x, y) in mm with the given size, font and color.
fn pdf_text(
    layer: &PdfLayerReference,
    text: &str,
    x: f64,
    y: f64,
    size: f64,
    font: &IndirectFontRef,
    color: Color,
) {
    layer.set_fill_color(color);
    // `use_text` takes `font_size: f32` in printpdf 0.7.
    layer.use_text(text, size as f32, Mm(x as f32), Mm(y as f32), font);
}

/// Truncate a string to approx `max_chars` characters, appending `…` if cut.
fn truncate(s: &str, max_chars: usize) -> String {
    if s.chars().count() <= max_chars {
        s.to_string()
    } else {
        let mut out: String = s.chars().take(max_chars.saturating_sub(1)).collect();
        out.push('…');
        out
    }
}

/// Render a small two-line labelled cell: `label` in grey on top, `value` bold
/// on the second line. Draws the outline border too.
fn pdf_field(
    layer: &PdfLayerReference,
    label: &str,
    value: &str,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    bold: &IndirectFontRef,
    reg: &IndirectFontRef,
) {
    pdf_stroke_rect(layer, x, y, w, h);
    let label_color = Color::Rgb(Rgb::new(0.45, 0.45, 0.5, None));
    let value_color = Color::Rgb(Rgb::new(0.10, 0.10, 0.12, None));
    pdf_text(layer, label, x + 1.5, y + h - 3.2, 7.0, reg, label_color);
    // Rough character budget based on width. Helvetica @9pt ≈ 1.8mm/char.
    let budget = ((w - 3.0) / 1.8).max(4.0) as usize;
    let v = truncate(value, budget);
    pdf_text(layer, &v, x + 1.5, y + 1.6, 9.0, bold, value_color);
}

fn blank(s: &Option<String>) -> &str {
    s.as_deref().filter(|v| !v.is_empty()).unwrap_or("—")
}

/// Attempt to load a JPEG/PNG photo from disk and embed it into the given
/// layer so it fits inside the box defined by (`x`, `y`, `w`, `h`) in mm.
/// Silent no-op on any failure — the outlined placeholder rectangle will then
/// remain visible on the page. We use the `image` crate to decode and scale
/// detection, then hand the DynamicImage to printpdf.
fn try_embed_photo(
    layer: &PdfLayerReference,
    photo_path: &Path,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
) -> Result<(), String> {
    // Load and decode the photo. Format is inferred from the file header.
    // `image` 0.24 places the reader at `image::io::Reader` (the top-level
    // alias `image::ImageReader` only exists in 0.25+, which we cannot use
    // because printpdf 0.7 pins `image` at 0.24.x).
    let dyn_img = image::io::Reader::open(photo_path)
        .map_err(|e| format!("open photo: {}", e))?
        .with_guessed_format()
        .map_err(|e| format!("guess photo format: {}", e))?
        .decode()
        .map_err(|e| format!("decode photo: {}", e))?;

    let (px_w, px_h) = (dyn_img.width() as f64, dyn_img.height() as f64);
    if px_w <= 0.0 || px_h <= 0.0 {
        return Err("photo has zero pixel dimensions".into());
    }

    // DPI inside printpdf is 300 by default. 1 mm = 300/25.4 ≈ 11.811 px.
    // For our target box in mm we compute the scale factor that lets the
    // image fit entirely, letterboxing if the aspect ratio differs.
    let dpi = 300.0_f64;
    let mm_per_px = 25.4 / dpi;
    let native_w_mm = px_w * mm_per_px;
    let native_h_mm = px_h * mm_per_px;
    let scale = (w / native_w_mm).min(h / native_h_mm);
    let final_w_mm = native_w_mm * scale;
    let final_h_mm = native_h_mm * scale;
    // Centre the image inside the box
    let tx = x + (w - final_w_mm) / 2.0;
    let ty = y + (h - final_h_mm) / 2.0;

    let image = Image::from_dynamic_image(&dyn_img);
    image.add_to_layer(
        layer.clone(),
        ImageTransform {
            translate_x: Some(Mm(tx as f32)),
            translate_y: Some(Mm(ty as f32)),
            scale_x: Some(scale as f32),
            scale_y: Some(scale as f32),
            dpi: Some(dpi as f32),
            ..Default::default()
        },
    );
    Ok(())
}

/// Render the CV to a PDF file using printpdf. Built-in Helvetica is used to
/// keep this dependency-light. The layout mimics the seafarer
/// employment-application form used by crewing agencies. `photo_abs_path` is
/// the resolved absolute path to the seafarer photo (JPEG or PNG) — if set and
/// the file exists, it is embedded inside the photo placeholder.
pub fn render_cv_pdf(
    data: &CvData,
    path: &Path,
    photo_abs_path: Option<&Path>,
) -> Result<(), String> {
    // A4 portrait: 210 x 297 mm. Explicit `f64` annotations keep every
    // derived dimension (`margin`, `content_w`, `cursor_y`, column widths…)
    // in `f64` so the helper call sites don't need per-argument casts.
    let page_w: f64 = 210.0;
    let page_h: f64 = 297.0;
    let (doc, page1, layer1) = PdfDocument::new(
        "Seafarer CV",
        Mm(page_w as f32),
        Mm(page_h as f32),
        "Page 1",
    );
    let reg = doc
        .add_builtin_font(BuiltinFont::Helvetica)
        .map_err(|e| e.to_string())?;
    let bold = doc
        .add_builtin_font(BuiltinFont::HelveticaBold)
        .map_err(|e| e.to_string())?;
    let layer = doc.get_page(page1).get_layer(layer1);

    let accent = Color::Rgb(Rgb::new(0.12, 0.25, 0.55, None));
    let grey_bg = Color::Rgb(Rgb::new(0.93, 0.94, 0.97, None));
    let white = Color::Rgb(Rgb::new(1.0, 1.0, 1.0, None));
    let dark = Color::Rgb(Rgb::new(0.10, 0.10, 0.12, None));
    let subtle = Color::Rgb(Rgb::new(0.45, 0.45, 0.5, None));

    let margin = 15.0;
    let content_w = page_w - 2.0 * margin;

    // -------- Header strip --------
    let mut cursor_y = page_h - margin - 12.0;
    pdf_fill_rect(&layer, margin, cursor_y, content_w, 12.0, accent.clone());
    pdf_text(
        &layer,
        "EMPLOYMENT APPLICATION — SEAFARER CV",
        margin + 4.0,
        cursor_y + 4.0,
        12.0,
        &bold,
        white.clone(),
    );
    cursor_y -= 2.0;

    // -------- Rank / Available / Vessel row --------
    let row_h = 10.0;
    cursor_y -= row_h;
    let col_w = content_w / 3.0;
    pdf_field(
        &layer,
        "RANK",
        blank(&data.personal.rank),
        margin,
        cursor_y,
        col_w,
        row_h,
        &bold,
        &reg,
    );
    pdf_field(
        &layer,
        "DATE AVAILABLE",
        blank(&data.personal.available_from),
        margin + col_w,
        cursor_y,
        col_w,
        row_h,
        &bold,
        &reg,
    );
    pdf_field(
        &layer,
        "VESSEL TYPE",
        blank(&data.personal.vessel_type),
        margin + col_w * 2.0,
        cursor_y,
        col_w,
        row_h,
        &bold,
        &reg,
    );
    cursor_y -= 3.0;

    // -------- Section heading: Personal details --------
    let section_h = 7.0;
    cursor_y -= section_h;
    pdf_fill_rect(
        &layer,
        margin,
        cursor_y,
        content_w,
        section_h,
        grey_bg.clone(),
    );
    pdf_text(
        &layer,
        "PERSONAL DETAILS",
        margin + 3.0,
        cursor_y + 2.0,
        9.0,
        &bold,
        accent.clone(),
    );
    cursor_y -= 1.0;

    // -------- Personal details grid (photo placeholder on the right) --------
    let photo_w = 30.0;
    let photo_h = 40.0;
    let photo_x = page_w - margin - photo_w;
    let photo_y_top = cursor_y;
    let photo_y_bottom = photo_y_top - photo_h;
    // Try to embed the real photo. On failure, draw the "PHOTO" placeholder
    // so the layout still reads as an application form.
    let mut photo_drawn = false;
    if let Some(p) = photo_abs_path {
        if p.exists() {
            if try_embed_photo(&layer, p, photo_x, photo_y_bottom, photo_w, photo_h).is_ok() {
                photo_drawn = true;
            }
        }
    }
    pdf_stroke_rect(&layer, photo_x, photo_y_bottom, photo_w, photo_h);
    if !photo_drawn {
        pdf_text(
            &layer,
            "PHOTO",
            photo_x + photo_w / 2.0 - 6.0,
            photo_y_top - photo_h / 2.0,
            8.0,
            &reg,
            subtle.clone(),
        );
    }

    let info_w = content_w - photo_w - 3.0;
    // 4 rows x 2 cols of fields for personal details
    let field_h = 9.5;
    let col_a_w = info_w * 0.5;
    let col_b_w = info_w - col_a_w;
    let col_a_x = margin;
    let col_b_x = margin + col_a_w;
    let rows: Vec<(&str, &str, &str, &str)> = vec![
        (
            "SURNAME",
            blank(&data.personal.surname),
            "FIRST NAME",
            blank(&data.personal.first_name),
        ),
        (
            "DATE OF BIRTH",
            blank(&data.personal.date_of_birth),
            "PLACE OF BIRTH",
            blank(&data.personal.place_of_birth),
        ),
        (
            "CITIZENSHIP",
            blank(&data.personal.nationality),
            "PHONES",
            blank(&data.personal.phones),
        ),
        (
            "NEAREST AIRPORT",
            blank(&data.personal.nearest_airport),
            "NEAREST INTL AIRPORT",
            blank(&data.personal.nearest_intl_airport),
        ),
    ];
    let mut row_y = cursor_y - field_h;
    for (la, va, lb, vb) in rows {
        pdf_field(
            &layer, la, va, col_a_x, row_y, col_a_w, field_h, &bold, &reg,
        );
        pdf_field(
            &layer, lb, vb, col_b_x, row_y, col_b_w, field_h, &bold, &reg,
        );
        row_y -= field_h;
    }
    // Address row — single column spanning the full info width
    pdf_field(
        &layer,
        "HOME ADDRESS",
        blank(&data.personal.home_address),
        col_a_x,
        row_y,
        info_w,
        field_h,
        &bold,
        &reg,
    );
    row_y -= field_h;
    // Email row below address
    pdf_field(
        &layer,
        "EMAIL",
        blank(&data.personal.email),
        col_a_x,
        row_y,
        info_w,
        field_h,
        &bold,
        &reg,
    );
    row_y -= field_h;

    // Advance cursor_y below whichever is lower: the personal grid or the photo.
    let photo_bottom = photo_y_top - photo_h;
    cursor_y = row_y.min(photo_bottom) - 4.0;

    // -------- Section heading: Certificates --------
    cursor_y -= section_h;
    pdf_fill_rect(
        &layer,
        margin,
        cursor_y,
        content_w,
        section_h,
        grey_bg.clone(),
    );
    pdf_text(
        &layer,
        "CERTIFICATES",
        margin + 3.0,
        cursor_y + 2.0,
        9.0,
        &bold,
        accent.clone(),
    );
    cursor_y -= 1.0;

    // -------- Certificates table --------
    // Columns: Title (flex) | Doc No | Issued | Expiry
    let cert_row_h = 6.5;
    let col_title = content_w * 0.52;
    let col_no = content_w * 0.15;
    let col_issued = content_w * 0.16;
    let _col_expiry = content_w - col_title - col_no - col_issued;
    // Header row
    cursor_y -= cert_row_h;
    pdf_fill_rect(
        &layer,
        margin,
        cursor_y,
        content_w,
        cert_row_h,
        Color::Rgb(Rgb::new(0.85, 0.88, 0.94, None)),
    );
    pdf_text(
        &layer,
        "TITLE",
        margin + 2.0,
        cursor_y + 2.0,
        7.5,
        &bold,
        dark.clone(),
    );
    pdf_text(
        &layer,
        "DOC NO",
        margin + col_title + 2.0,
        cursor_y + 2.0,
        7.5,
        &bold,
        dark.clone(),
    );
    pdf_text(
        &layer,
        "ISSUED",
        margin + col_title + col_no + 2.0,
        cursor_y + 2.0,
        7.5,
        &bold,
        dark.clone(),
    );
    pdf_text(
        &layer,
        "EXPIRY",
        margin + col_title + col_no + col_issued + 2.0,
        cursor_y + 2.0,
        7.5,
        &bold,
        dark.clone(),
    );

    for cert in &data.certificates {
        if cursor_y < margin + 30.0 {
            break; // Page 1 budget — v1 is single page
        }
        cursor_y -= cert_row_h;
        pdf_stroke_rect(&layer, margin, cursor_y, content_w, cert_row_h);
        pdf_text(
            &layer,
            &truncate(&cert.title, 55),
            margin + 2.0,
            cursor_y + 2.0,
            8.0,
            &reg,
            dark.clone(),
        );
        pdf_text(
            &layer,
            &truncate(cert.doc_number.as_deref().unwrap_or("—"), 16),
            margin + col_title + 2.0,
            cursor_y + 2.0,
            8.0,
            &reg,
            dark.clone(),
        );
        pdf_text(
            &layer,
            cert.valid_from.as_deref().unwrap_or("—"),
            margin + col_title + col_no + 2.0,
            cursor_y + 2.0,
            8.0,
            &reg,
            dark.clone(),
        );
        let expiry_text = certificate_expiry_text(cert);
        let expiry_color = match cert.status.as_str() {
            "expired" => Color::Rgb(Rgb::new(0.80, 0.20, 0.20, None)),
            "warning" => Color::Rgb(Rgb::new(0.85, 0.55, 0.10, None)),
            _ => dark.clone(),
        };
        pdf_text(
            &layer,
            &expiry_text,
            margin + col_title + col_no + col_issued + 2.0,
            cursor_y + 2.0,
            8.0,
            &reg,
            expiry_color,
        );
    }

    cursor_y -= 4.0;

    // -------- Section heading: Sea Service --------
    let sea_layer = if cursor_y <= margin + 40.0 {
        let (page, page_layer) = doc.add_page(Mm(page_w as f32), Mm(page_h as f32), "Sea Service");
        cursor_y = page_h - margin;
        doc.get_page(page).get_layer(page_layer)
    } else {
        layer.clone()
    };

    cursor_y -= section_h;
    pdf_fill_rect(
        &sea_layer,
        margin,
        cursor_y,
        content_w,
        section_h,
        grey_bg.clone(),
    );
    pdf_text(
        &sea_layer,
        "SEA SERVICE RECORD",
        margin + 3.0,
        cursor_y + 2.0,
        9.0,
        &bold,
        accent.clone(),
    );
    cursor_y -= 1.0;

    // Columns: Vessel | IMO | Position | From | To
    let col_vessel = content_w * 0.32;
    let col_imo = content_w * 0.12;
    let col_pos = content_w * 0.26;
    let col_from = content_w * 0.15;
    let _col_to = content_w - col_vessel - col_imo - col_pos - col_from;

    cursor_y -= cert_row_h;
    pdf_fill_rect(
        &sea_layer,
        margin,
        cursor_y,
        content_w,
        cert_row_h,
        Color::Rgb(Rgb::new(0.85, 0.88, 0.94, None)),
    );
    pdf_text(
        &sea_layer,
        "VESSEL",
        margin + 2.0,
        cursor_y + 2.0,
        7.5,
        &bold,
        dark.clone(),
    );
    pdf_text(
        &sea_layer,
        "IMO",
        margin + col_vessel + 2.0,
        cursor_y + 2.0,
        7.5,
        &bold,
        dark.clone(),
    );
    pdf_text(
        &sea_layer,
        "POSITION",
        margin + col_vessel + col_imo + 2.0,
        cursor_y + 2.0,
        7.5,
        &bold,
        dark.clone(),
    );
    pdf_text(
        &sea_layer,
        "SIGN ON",
        margin + col_vessel + col_imo + col_pos + 2.0,
        cursor_y + 2.0,
        7.5,
        &bold,
        dark.clone(),
    );
    pdf_text(
        &sea_layer,
        "SIGN OFF",
        margin + col_vessel + col_imo + col_pos + col_from + 2.0,
        cursor_y + 2.0,
        7.5,
        &bold,
        dark.clone(),
    );

    if data.work_history.is_empty() {
        cursor_y -= cert_row_h;
        pdf_stroke_rect(&sea_layer, margin, cursor_y, content_w, cert_row_h);
        pdf_text(
            &sea_layer,
            "(no work history recorded)",
            margin + 2.0,
            cursor_y + 2.0,
            8.0,
            &reg,
            subtle.clone(),
        );
    }
    for w in &data.work_history {
        if cursor_y < margin + 10.0 {
            break;
        }
        cursor_y -= cert_row_h;
        pdf_stroke_rect(&sea_layer, margin, cursor_y, content_w, cert_row_h);
        pdf_text(
            &sea_layer,
            &truncate(&w.vessel_name, 28),
            margin + 2.0,
            cursor_y + 2.0,
            8.0,
            &reg,
            dark.clone(),
        );
        pdf_text(
            &sea_layer,
            w.imo.as_deref().unwrap_or("—"),
            margin + col_vessel + 2.0,
            cursor_y + 2.0,
            8.0,
            &reg,
            dark.clone(),
        );
        pdf_text(
            &sea_layer,
            &truncate(&w.position, 22),
            margin + col_vessel + col_imo + 2.0,
            cursor_y + 2.0,
            8.0,
            &reg,
            dark.clone(),
        );
        pdf_text(
            &sea_layer,
            w.sign_on.as_deref().unwrap_or("—"),
            margin + col_vessel + col_imo + col_pos + 2.0,
            cursor_y + 2.0,
            8.0,
            &reg,
            dark.clone(),
        );
        pdf_text(
            &sea_layer,
            w.sign_off.as_deref().unwrap_or("present"),
            margin + col_vessel + col_imo + col_pos + col_from + 2.0,
            cursor_y + 2.0,
            8.0,
            &reg,
            dark.clone(),
        );
    }

    // -------- Experience by position --------
    if !data.experience_by_position.is_empty() && cursor_y > margin + 28.0 {
        cursor_y -= section_h + 2.0;
        pdf_fill_rect(
            &sea_layer,
            margin,
            cursor_y,
            content_w,
            section_h,
            grey_bg.clone(),
        );
        pdf_text(
            &sea_layer,
            "EXPERIENCE BY POSITION",
            margin + 3.0,
            cursor_y + 2.0,
            9.0,
            &bold,
            accent.clone(),
        );
        for (pos, days) in &data.experience_by_position {
            if cursor_y < margin + 10.0 {
                break;
            }
            cursor_y -= cert_row_h;
            pdf_stroke_rect(&sea_layer, margin, cursor_y, content_w, cert_row_h);
            pdf_text(
                &sea_layer,
                &truncate(pos, 40),
                margin + 2.0,
                cursor_y + 2.0,
                8.0,
                &reg,
                dark.clone(),
            );
            pdf_text(
                &sea_layer,
                &format_duration_days(*days),
                margin + content_w * 0.6 + 2.0,
                cursor_y + 2.0,
                8.0,
                &reg,
                dark.clone(),
            );
        }
    }

    // -------- Footer --------
    pdf_text(
        &layer,
        &format!("Total sea time (tracked): {} days", data.total_sea_days),
        margin,
        margin + 5.0,
        8.0,
        &reg,
        subtle.clone(),
    );
    pdf_text(
        &layer,
        "Generated by Skipi — Maritime Document Management",
        margin,
        margin + 1.5,
        7.0,
        &reg,
        subtle.clone(),
    );

    // -------- Save --------
    let file = File::create(path).map_err(|e| e.to_string())?;
    let mut writer = std::io::BufWriter::new(file);
    save_pdf(doc, &mut writer)?;
    Ok(())
}

/// Persist the document. printpdf wants a BufWriter<File>, not a generic Write.
fn save_pdf(
    doc: PdfDocumentReference,
    writer: &mut std::io::BufWriter<File>,
) -> Result<(), String> {
    doc.save(writer).map_err(|e| e.to_string())
}

// -------- CV layouts (case 882) ----------------------------------------------
//
// One profile, three layouts. `Full` is the Seafarer's Application Form above and stays the
// default. `Brief` is a one-page sheet for the first contact: position, contacts, readiness
// and the last contracts. `SeaService` is the list of contracts from the latest to the first.
// The order of the sections in each file is the order of the preview on the phone
// (`renderMobileCv` in dist/index.html); `layout_sections` is that order, held by the tests
// here and by the page harness.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CvLayout {
    Brief,
    Full,
    SeaService,
}

/// How many contracts the brief layout carries. With the header block they fit one page.
pub const BRIEF_CONTRACTS: usize = 6;

impl CvLayout {
    /// `brief` / `sea`; anything else, and nothing at all, is the full Application Form.
    pub fn parse(value: Option<&str>) -> CvLayout {
        match value.map(str::trim) {
            Some("brief") => CvLayout::Brief,
            Some("sea") => CvLayout::SeaService,
            _ => CvLayout::Full,
        }
    }

    /// Tail of the file name: `<Name>_CV`, `<Name>_CV_Brief`, `<Name>_Sea_Service`.
    pub fn file_tail(self) -> &'static str {
        match self {
            CvLayout::Brief => "CV_Brief",
            CvLayout::Full => "CV",
            CvLayout::SeaService => "Sea_Service",
        }
    }
}

/// Section titles of a layout in the order they are written to the file.
pub fn layout_sections(layout: CvLayout) -> &'static [&'static str] {
    match layout {
        CvLayout::Brief => &["Contacts", "Last contracts"],
        CvLayout::SeaService => &["Sea service"],
        // The full Application Form keeps its own, older set of sections (render_cv_pdf).
        CvLayout::Full => &[],
    }
}

/// Contracts from the latest to the first. A contract without a sign-on date goes to the
/// bottom in the order it arrived — the same rule as `sortWorkEntries` on the page.
pub fn contracts_latest_first(work: &[CvWorkEntry]) -> Vec<&CvWorkEntry> {
    fn sign_on(w: &CvWorkEntry) -> &str {
        w.sign_on.as_deref().map(str::trim).unwrap_or("")
    }
    let mut dated: Vec<&CvWorkEntry> = work.iter().filter(|w| !sign_on(w).is_empty()).collect();
    dated.sort_by(|a, b| sign_on(b).cmp(sign_on(a)));
    dated.extend(work.iter().filter(|w| sign_on(w).is_empty()));
    dated
}

/// Length of one contract as the layouts print it: `5m 2d`. Without both dates — a dash.
pub fn served_text(w: &CvWorkEntry) -> String {
    let days = work_entry_days(w);
    if days <= 0 {
        return "—".to_string();
    }
    format!("{}m {}d", days / 30, days % 30)
}

/// Total sea time the way the form on the screen says it: `30 months (2y 6m)`.
pub fn sea_time_text(days: i64) -> String {
    let months = days.max(0) / 30;
    if months == 0 {
        return "—".to_string();
    }
    let (years, rest) = (months / 12, months % 12);
    match (years, rest) {
        (0, _) => format!("{} months", months),
        (_, 0) => format!("{} months ({}y)", months, years),
        _ => format!("{} months ({}y {}m)", months, years, rest),
    }
}

fn person_name(p: &CvPersonal) -> String {
    let parts: Vec<&str> = [p.surname.as_deref(), p.first_name.as_deref()]
        .into_iter()
        .flatten()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect();
    if parts.is_empty() {
        p.name.clone()
    } else {
        parts.join(" ")
    }
}

/// The cells of one contract row, shared by the PDF and the DOCX of both new layouts:
/// rank, vessel, vessel type, from, till, served.
fn contract_cells(w: &CvWorkEntry) -> [String; 6] {
    [
        w.position.clone(),
        w.vessel_name.clone(),
        blank(&w.vessel_type).to_string(),
        blank(&w.sign_on).to_string(),
        w.sign_off.as_deref().filter(|v| !v.is_empty()).unwrap_or("present").to_string(),
        served_text(w),
    ]
}

const CONTRACT_HEADS: [&str; 6] = ["RANK", "VESSEL", "TYPE", "FROM", "TILL", "SERVED"];
/// Column widths of the contract table in mm (content width 180) and the characters each holds.
const CONTRACT_COLS: [(f64, usize); 6] = [(34.0, 20), (50.0, 30), (34.0, 20), (22.0, 10), (22.0, 10), (18.0, 9)];

struct LayoutPage {
    doc: PdfDocumentReference,
    layer: PdfLayerReference,
    reg: IndirectFontRef,
    bold: IndirectFontRef,
    y: f64,
    pages: usize,
}

const L_PAGE_W: f64 = 210.0;
const L_PAGE_H: f64 = 297.0;
const L_MARGIN: f64 = 15.0;
const L_ROW_H: f64 = 6.5;

impl LayoutPage {
    fn new(title: &str) -> Result<LayoutPage, String> {
        let (doc, page, layer) = PdfDocument::new(title, Mm(L_PAGE_W as f32), Mm(L_PAGE_H as f32), "Page 1");
        let reg = doc.add_builtin_font(BuiltinFont::Helvetica).map_err(|e| e.to_string())?;
        let bold = doc.add_builtin_font(BuiltinFont::HelveticaBold).map_err(|e| e.to_string())?;
        let layer = doc.get_page(page).get_layer(layer);
        Ok(LayoutPage { doc, layer, reg, bold, y: L_PAGE_H - L_MARGIN, pages: 1 })
    }

    fn accent() -> Color { Color::Rgb(Rgb::new(0.12, 0.25, 0.55, None)) }
    fn dark() -> Color { Color::Rgb(Rgb::new(0.10, 0.10, 0.12, None)) }
    fn subtle() -> Color { Color::Rgb(Rgb::new(0.45, 0.45, 0.5, None)) }

    fn content_w() -> f64 { L_PAGE_W - 2.0 * L_MARGIN }

    /// Header strip, then the name and the rank under it.
    fn head(&mut self, strip: &str, data: &CvData) {
        self.y -= 12.0;
        pdf_fill_rect(&self.layer, L_MARGIN, self.y, Self::content_w(), 12.0, Self::accent());
        pdf_text(&self.layer, strip, L_MARGIN + 4.0, self.y + 4.0, 12.0, &self.bold, Color::Rgb(Rgb::new(1.0, 1.0, 1.0, None)));
        self.y -= 10.0;
        pdf_text(&self.layer, &truncate(&person_name(&data.personal), 48), L_MARGIN, self.y, 17.0, &self.bold, Self::dark());
        self.y -= 6.5;
        pdf_text(&self.layer, &truncate(blank(&data.personal.rank), 60), L_MARGIN, self.y, 11.0, &self.reg, Self::subtle());
        self.y -= 5.0;
    }

    fn section(&mut self, title: &str) {
        self.y -= 7.0;
        pdf_fill_rect(&self.layer, L_MARGIN, self.y, Self::content_w(), 7.0, Color::Rgb(Rgb::new(0.93, 0.94, 0.97, None)));
        pdf_text(&self.layer, &title.to_uppercase(), L_MARGIN + 3.0, self.y + 2.0, 9.0, &self.bold, Self::accent());
        self.y -= 1.0;
    }

    fn contract_head(&mut self) {
        self.y -= L_ROW_H;
        pdf_fill_rect(&self.layer, L_MARGIN, self.y, Self::content_w(), L_ROW_H, Color::Rgb(Rgb::new(0.85, 0.88, 0.94, None)));
        let mut x = L_MARGIN;
        for (head, (w, _)) in CONTRACT_HEADS.iter().zip(CONTRACT_COLS.iter()) {
            pdf_text(&self.layer, head, x + 2.0, self.y + 2.0, 7.5, &self.bold, Self::dark());
            x += w;
        }
    }

    fn contract_row(&mut self, w: &CvWorkEntry) {
        self.y -= L_ROW_H;
        pdf_stroke_rect(&self.layer, L_MARGIN, self.y, Self::content_w(), L_ROW_H);
        let mut x = L_MARGIN;
        for (cell, (width, chars)) in contract_cells(w).iter().zip(CONTRACT_COLS.iter()) {
            pdf_text(&self.layer, &truncate(cell, *chars), x + 2.0, self.y + 2.0, 8.0, &self.reg, Self::dark());
            x += width;
        }
    }

    fn note(&mut self, text: &str) {
        self.y -= L_ROW_H;
        pdf_text(&self.layer, text, L_MARGIN + 2.0, self.y + 2.0, 8.0, &self.reg, Self::subtle());
    }

    fn footer(&self) {
        pdf_text(&self.layer, "Generated by Skipi — Maritime Document Management", L_MARGIN, L_MARGIN - 6.0, 7.0, &self.reg, Self::subtle());
    }

    /// Start the next page when the next row would run into the footer.
    fn room_for_row(&mut self) {
        if self.y - L_ROW_H >= L_MARGIN + 2.0 {
            return;
        }
        self.footer();
        self.pages += 1;
        let (page, layer) = self.doc.add_page(Mm(L_PAGE_W as f32), Mm(L_PAGE_H as f32), format!("Page {}", self.pages));
        self.layer = self.doc.get_page(page).get_layer(layer);
        self.y = L_PAGE_H - L_MARGIN;
        self.contract_head();
    }

    fn save(self, path: &Path) -> Result<usize, String> {
        self.footer();
        let file = File::create(path).map_err(|e| e.to_string())?;
        let mut writer = std::io::BufWriter::new(file);
        save_pdf(self.doc, &mut writer)?;
        Ok(self.pages)
    }
}

/// Brief layout: one page for the first contact. Returns the number of pages (always 1).
pub fn render_cv_brief_pdf(data: &CvData, path: &Path) -> Result<usize, String> {
    let mut page = LayoutPage::new("Seafarer CV — brief")?;
    page.head("SEAFARER CV", data);

    page.section(layout_sections(CvLayout::Brief)[0]);
    let half = LayoutPage::content_w() / 2.0;
    let rows: [(&str, &str, &str, &str); 2] = [
        ("POSITION", blank(&data.personal.rank), "READINESS", blank(&data.personal.available_from)),
        ("PHONE", blank(&data.personal.phones), "EMAIL", blank(&data.personal.email)),
    ];
    for (la, va, lb, vb) in rows {
        page.y -= 9.5;
        pdf_field(&page.layer, la, va, L_MARGIN, page.y, half, 9.5, &page.bold, &page.reg);
        pdf_field(&page.layer, lb, vb, L_MARGIN + half, page.y, half, 9.5, &page.bold, &page.reg);
    }
    page.y -= 3.0;

    page.section(layout_sections(CvLayout::Brief)[1]);
    let contracts = contracts_latest_first(&data.work_history);
    if contracts.is_empty() {
        page.note("(no work history recorded)");
    } else {
        page.contract_head();
        for w in contracts.iter().take(BRIEF_CONTRACTS) {
            page.contract_row(w);
        }
        page.note(&brief_total_line(data, contracts.len()));
    }
    page.save(path)
}

/// The line under the last contracts of the brief layout: how much stands behind them.
pub fn brief_total_line(data: &CvData, contracts: usize) -> String {
    format!("Contracts in total: {} · Sea service: {}", contracts, sea_time_text(data.total_sea_days))
}

/// Sea-service layout: every contract from the latest to the first, as many pages as it takes.
/// Returns the number of pages.
pub fn render_cv_sea_service_pdf(data: &CvData, path: &Path) -> Result<usize, String> {
    let mut page = LayoutPage::new("Seafarer CV — sea service")?;
    page.head("SEA SERVICE", data);
    page.section(layout_sections(CvLayout::SeaService)[0]);
    let contracts = contracts_latest_first(&data.work_history);
    page.note(&brief_total_line(data, contracts.len()));
    if contracts.is_empty() {
        page.note("(no work history recorded)");
    } else {
        page.contract_head();
        for w in contracts {
            page.room_for_row();
            page.contract_row(w);
        }
    }
    page.save(path)
}

/// Render the chosen layout as a PDF.
pub fn render_cv_pdf_layout(data: &CvData, path: &Path, photo_abs_path: Option<&Path>, layout: CvLayout) -> Result<(), String> {
    match layout {
        CvLayout::Full => render_cv_pdf(data, path, photo_abs_path),
        CvLayout::Brief => render_cv_brief_pdf(data, path).map(|_| ()),
        CvLayout::SeaService => render_cv_sea_service_pdf(data, path).map(|_| ()),
    }
}

/// Body of the brief and the sea-service layouts for Word, in the order of the PDF; the contacts and the contracts are tables.
fn build_layout_document_xml(data: &CvData, layout: CvLayout) -> String {
    let mut body = String::new();
    body.push_str(&para(&person_name(&data.personal), true, 40));
    body.push_str(&para(blank(&data.personal.rank), false, 22));
    body.push_str(spacer());
    let contracts = contracts_latest_first(&data.work_history);
    let sections = layout_sections(layout);
    if layout == CvLayout::Brief {
        body.push_str(&heading(sections[0]));
        body.push_str(&label_table(&[
            ("Position", blank(&data.personal.rank)),
            ("Readiness", blank(&data.personal.available_from)),
            ("Phone", blank(&data.personal.phones)),
            ("Email", blank(&data.personal.email)),
        ]));
        body.push_str(spacer());
        body.push_str(&heading(sections[1]));
    } else {
        body.push_str(&heading(sections[0]));
        body.push_str(&para(&brief_total_line(data, contracts.len()), false, 20));
    }
    if contracts.is_empty() {
        body.push_str(&para("(no work history recorded)", false, 22));
    }
    let shown = if layout == CvLayout::Brief { BRIEF_CONTRACTS } else { contracts.len() };
    if !contracts.is_empty() {
        body.push_str(&contracts_table(&contracts[..shown.min(contracts.len())]));
        body.push_str(spacer());
    }
    if layout == CvLayout::Brief && !contracts.is_empty() {
        body.push_str(&para(&brief_total_line(data, contracts.len()), false, 20));
    }
    body.push_str(spacer());
    body.push_str(&para("Generated by Skipi — Maritime Document Management", false, 16));
    format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:body>{}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body>
</w:document>"#,
        body
    )
}

/// Render the chosen layout as a .docx file.
pub fn render_cv_docx_layout(data: &CvData, path: &Path, layout: CvLayout) -> Result<(), String> {
    match layout {
        CvLayout::Full => render_cv_docx(data, path),
        _ => write_docx(path, &build_layout_document_xml(data, layout)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{env, fs};
    use uuid::Uuid;

    fn test_doc(id: &str, title: &str) -> db::DocRecord {
        db::DocRecord {
            id: id.to_string(),
            category: "Certificate of Competency".to_string(),
            title: title.to_string(),
            file_name: None,
            has_expiry: true,
            is_permanent: false,
            valid_from: None,
            valid_to: None,
            issued_by: None,
            doc_number: None,
            notes: None,
            field_statuses: None,
            regulatory_basis: None,
            template_id: None,
            sha256: None,
            file_size: None,
            content_type: None,
            visibility: "private".to_string(),
            is_national: false,
        }
    }

    #[test]
    fn cv_ignores_template_expiry_without_user_payload() {
        let vault_path = env::temp_dir().join(format!("skipi-cv-payload-{}", Uuid::new_v4()));
        fs::create_dir_all(&vault_path).unwrap();
        let conn = db::open_db(&vault_path).unwrap();
        db::set_vault_info(&conn, "account_type", "seafarer").unwrap();
        db::set_vault_info(&conn, "name", "Test Seafarer").unwrap();

        let mut seeded = test_doc("seeded", "Seeded expiry only");
        seeded.valid_to = Some("2031-06-15".to_string());
        db::insert_doc(&conn, &seeded).unwrap();

        let mut permanent_placeholder = test_doc("permanent", "Permanent placeholder only");
        permanent_placeholder.is_permanent = true;
        db::insert_doc(&conn, &permanent_placeholder).unwrap();

        let mut entered = test_doc("entered", "Entered certificate");
        entered.doc_number = Some("ABC-123".to_string());
        entered.valid_to = Some("2031-06-15".to_string());
        db::insert_doc(&conn, &entered).unwrap();

        let data = build_cv_data(&conn).unwrap();
        let titles: Vec<&str> = data.certificates.iter().map(|c| c.title.as_str()).collect();
        assert_eq!(titles, vec!["Entered certificate"]);

        drop(conn);
        let _ = fs::remove_dir_all(&vault_path);
    }

    /// Case 664, item 6: every certificate of the CV read «Valid» while no expiry date stood
    /// behind it. A filled document without a date claims nothing; a dated or permanent one does.
    #[test]
    fn a_document_without_an_expiry_date_is_not_called_valid() {
        assert_eq!(classify_status(None, true, false), "undated");
        assert_eq!(classify_status(None, true, true), "valid");
        assert_eq!(classify_status(Some("2099-01-01"), true, false), "valid");
        assert_eq!(classify_status(Some("2000-01-01"), true, false), "expired");
        assert_eq!(classify_status(None, false, false), "none");
    }

    // ---- Case 882: layouts of one CV ----

    fn contract(vessel: &str, rank: &str, on: Option<&str>, off: Option<&str>) -> CvWorkEntry {
        CvWorkEntry {
            vessel_name: vessel.to_string(),
            vessel_type: Some("Bulk".to_string()),
            imo: None,
            flag: None,
            company: None,
            position: rank.to_string(),
            sign_on: on.map(str::to_string),
            sign_off: off.map(str::to_string),
        }
    }

    fn layout_data(contracts: Vec<CvWorkEntry>) -> CvData {
        let total = contracts.iter().map(work_entry_days).sum();
        CvData {
            personal: CvPersonal {
                name: "Test Seafarer".to_string(),
                rank: Some("2nd Officer".to_string()),
                stcw_level: None,
                vessel_type: None,
                surname: Some("Seafarer".to_string()),
                first_name: Some("Test".to_string()),
                date_of_birth: None,
                place_of_birth: None,
                nationality: None,
                home_address: None,
                phones: Some("+380 00 000 0000".to_string()),
                nearest_airport: None,
                nearest_intl_airport: None,
                available_from: Some("2026-10-01".to_string()),
                email: Some("test.seafarer@example.com".to_string()),
                photo_path: None,
            },
            certificates: Vec::new(),
            work_history: contracts,
            total_sea_days: total,
            experience_by_position: Vec::new(),
        }
    }

    fn many_contracts(n: usize) -> Vec<CvWorkEntry> {
        (0..n)
            .map(|i| {
                let year = 1990 + i;
                contract(&format!("VESSEL {:03}", i), "2/O", Some(&format!("{}-01-01", year)), Some(&format!("{}-06-01", year)))
            })
            .collect()
    }

    fn layout_dir(tag: &str) -> std::path::PathBuf {
        let dir = env::temp_dir().join(format!("skipi-cv-layout-{}-{}", tag, Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn docx_text(path: &Path) -> String {
        use std::io::Read;
        let mut zip = zip::ZipArchive::new(File::open(path).unwrap()).unwrap();
        let mut xml = String::new();
        zip.by_name("word/document.xml").unwrap().read_to_string(&mut xml).unwrap();
        xml
    }

    #[test]
    fn layout_names_fall_back_to_the_full_form() {
        assert_eq!(CvLayout::parse(Some("brief")), CvLayout::Brief);
        assert_eq!(CvLayout::parse(Some(" sea ")), CvLayout::SeaService);
        assert_eq!(CvLayout::parse(Some("full")), CvLayout::Full);
        assert_eq!(CvLayout::parse(Some("anything")), CvLayout::Full);
        assert_eq!(CvLayout::parse(None), CvLayout::Full);
        assert_eq!(CvLayout::Full.file_tail(), "CV");
        assert_eq!(CvLayout::Brief.file_tail(), "CV_Brief");
        assert_eq!(CvLayout::SeaService.file_tail(), "Sea_Service");
    }

    #[test]
    fn contracts_read_from_the_latest_to_the_first_and_undated_go_last() {
        let work = vec![
            contract("OLD", "3/O", Some("2019-03-01"), Some("2019-09-01")),
            contract("UNDATED A", "2/O", None, None),
            contract("NEW", "2/O", Some("2025-01-10"), None),
            contract("MID", "2/O", Some("2022-05-05"), Some("2022-11-05")),
            contract("UNDATED B", "2/O", Some("  "), None),
        ];
        let names: Vec<&str> = contracts_latest_first(&work).iter().map(|w| w.vessel_name.as_str()).collect();
        assert_eq!(names, vec!["NEW", "MID", "OLD", "UNDATED A", "UNDATED B"]);
    }

    #[test]
    fn a_contract_says_how_long_it_lasted_only_with_both_dates() {
        assert_eq!(served_text(&contract("A", "2/O", Some("2024-01-01"), Some("2024-06-01"))), "5m 2d");
        assert_eq!(served_text(&contract("A", "2/O", Some("2024-01-01"), None)), "—");
        assert_eq!(served_text(&contract("A", "2/O", None, Some("2024-06-01"))), "—");
        assert_eq!(sea_time_text(900), "30 months (2y 6m)");
        assert_eq!(sea_time_text(720), "24 months (2y)");
        assert_eq!(sea_time_text(150), "5 months");
        assert_eq!(sea_time_text(10), "—");
    }

    #[test]
    fn the_brief_layout_is_one_page_whatever_the_career() {
        let dir = layout_dir("brief");
        for n in [0usize, 3, 40] {
            let out = dir.join(format!("brief-{}.pdf", n));
            assert_eq!(render_cv_brief_pdf(&layout_data(many_contracts(n)), &out).unwrap(), 1, "{} contracts", n);
            assert!(fs::metadata(&out).unwrap().len() > 500);
        }
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_sea_service_layout_takes_as_many_pages_as_the_career() {
        let dir = layout_dir("sea");
        let one = dir.join("sea-10.pdf");
        assert_eq!(render_cv_sea_service_pdf(&layout_data(many_contracts(10)), &one).unwrap(), 1);
        let many = dir.join("sea-90.pdf");
        assert!(render_cv_sea_service_pdf(&layout_data(many_contracts(90)), &many).unwrap() >= 3);
        let _ = fs::remove_dir_all(&dir);
    }

    /// Each needle is looked for after the one before it: the order of the file.
    fn in_order(xml: &str, needles: &[&str]) {
        let mut from = 0;
        for n in needles {
            match xml[from..].find(n) {
                Some(i) => from += i + n.len(),
                None => panic!("missing after byte {}: {}", from, n),
            }
        }
    }

    fn cells(xml: &str) -> Vec<String> {
        xml.split("<w:tc>").skip(1).map(|c| {
            let cell = c.split("</w:tc>").next().unwrap();
            cell.split("<w:t xml:space=\"preserve\">").skip(1).map(|t| t.split("</w:t>").next().unwrap()).collect::<Vec<_>>().join(" / ")
        }).collect()
    }

    #[test]
    fn the_brief_file_follows_the_order_of_the_preview() {
        let dir = layout_dir("brief-docx");
        let out = dir.join("brief.docx");
        render_cv_docx_layout(&layout_data(many_contracts(9)), &out, CvLayout::Brief).unwrap();
        let xml = docx_text(&out);
        // name, rank, Contacts (Position, Readiness, Phone, Email), Last contracts (latest first), total
        in_order(&xml, &[
            "Seafarer Test", "Contacts", "Position", "2nd Officer", "Readiness", "2026-10-01", "Phone", "+380 00 000 0000",
            "Email", "test.seafarer@example.com", "Last contracts", "VESSEL 008", "VESSEL 007", "VESSEL 003",
            "Contracts in total: 9",
        ]);
        assert!(!xml.contains("VESSEL 002"), "the brief layout carries the last {} contracts only", BRIEF_CONTRACTS);
        assert!(!xml.contains("Certificates"), "the brief layout has no certificates");
        // Case 1009 (owner 25.12.2026): the contacts and the contracts are tables, as in the preview and the PDF.
        assert_eq!(xml.matches("<w:tbl>").count(), 2, "contacts and contracts are two tables");
        let c = cells(&xml);
        assert_eq!(&c[..2], ["Position", "2nd Officer"]);
        assert!(c.windows(6).any(|w| w == ["RANK", "VESSEL", "TYPE", "FROM", "TILL", "SERVED"]), "the contract table has the heads of the PDF: {:?}", c);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_sea_service_file_lists_every_contract_from_the_latest() {
        let dir = layout_dir("sea-docx");
        let out = dir.join("sea.docx");
        render_cv_docx_layout(&layout_data(many_contracts(9)), &out, CvLayout::SeaService).unwrap();
        let xml = docx_text(&out);
        in_order(&xml, &["Sea service", "Contracts in total: 9", "VESSEL 008"]);
        let names: Vec<String> = (0..9).rev().map(|i| format!("VESSEL {:03}", i)).collect();
        in_order(&xml, &names.iter().map(String::as_str).collect::<Vec<_>>());
        let c = cells(&xml);
        assert!(c.windows(6).any(|w| w == ["2/O", "VESSEL 008", "Bulk", "1998-01-01", "1998-06-01", "5m 1d"]), "rank, vessel, type, period, length — one cell each: {:?}", c);
        assert_eq!(xml.matches("<w:tbl>").count(), 1, "the contracts are one table");
        assert!(!xml.contains("Phone") && !xml.contains("Contacts"), "the sea-service layout carries no contacts block");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_documents_of_a_cv_stand_in_the_order_a_seafarer_reads_them() {
        // Case 1004 (owner 26.12.2026): the categories went by the alphabet — Bulk Carrier Specific, Custom, Medical, Passport, …
        let cert = |title: &str, category: &str| CvCertificate { title: title.to_string(), category: category.to_string(), doc_number: Some("1".to_string()), issued_by: None, valid_from: None, valid_to: None, is_permanent: false, regulatory_basis: None, status: "valid".to_string() };
        let got = in_cv_order(vec![
            cert("Bulk loading", "Bulk Carrier Specific"), cert("My paper", "Custom"), cert("Medical fitness", "Medical"), cert("Passport", "Passport"),
            cert("AB Deck", "Ratings Certificate"), cert("BST", "STCW Mandatory"), cert("Yellow fever", "Vaccination"), cert("US visa", "Visas"),
            cert("Seaman's Book", "Seaman's Book"), cert("CoC", "Certificate of Competency"), cert("ECDIS", "Deck Training"), cert("Advanced oil", "Tanker Training"),
            cert("Second medical", "Medical"), cert("Class paper", "Class Certificates"),
        ]);
        let categories: Vec<&str> = got.iter().map(|c| c.category.as_str()).collect();
        assert_eq!(categories, vec!["Passport", "Seaman's Book", "Visas", "Certificate of Competency", "Ratings Certificate", "STCW Mandatory", "Deck Training",
            "Tanker Training", "Bulk Carrier Specific", "Medical", "Medical", "Class Certificates", "Vaccination", "Custom"]);
        let medical: Vec<&str> = got.iter().filter(|c| c.category == "Medical").map(|c| c.title.as_str()).collect();
        assert_eq!(medical, vec!["Medical fitness", "Second medical"], "inside a category the documents keep their order");
    }

    /// Case 1009 (owner 25.12.2026): «the CV is saved to DOCX as text without tables». The Application Form in Word is the
    /// form of the preview and of the PDF: the personal details, the certificates and the sea service are tables.
    #[test]
    fn the_application_form_in_word_is_made_of_tables() {
        let dir = layout_dir("full-tables");
        let mut data = layout_data(many_contracts(2));
        data.personal.date_of_birth = Some("1990-01-01".to_string());
        data.personal.nationality = Some("Ukrainian".to_string());
        data.certificates = vec![
            CvCertificate { title: "Basic Safety Training <BST>".to_string(), category: "STCW Mandatory".to_string(), doc_number: Some("BST-1".to_string()), issued_by: Some("Academy".to_string()), valid_from: Some("2024-01-01".to_string()), valid_to: Some("2029-01-01".to_string()), is_permanent: false, regulatory_basis: Some("STCW VI/1".to_string()), status: "valid".to_string() },
            CvCertificate { title: "Medical fitness".to_string(), category: "Medical".to_string(), doc_number: None, issued_by: None, valid_from: None, valid_to: Some("2025-01-01".to_string()), is_permanent: false, regulatory_basis: None, status: "expired".to_string() },
            CvCertificate { title: "Seaman's Book".to_string(), category: "Passport".to_string(), doc_number: Some("AB1".to_string()), issued_by: None, valid_from: Some("2020-05-05".to_string()), valid_to: None, is_permanent: true, regulatory_basis: None, status: "valid".to_string() },
        ];
        data.experience_by_position = vec![("2/O".to_string(), 302)];
        let out = dir.join("full.docx");
        render_cv_docx(&data, &out).unwrap();
        let xml = docx_text(&out);
        assert_eq!(xml.matches("<w:tbl>").count(), 4, "personal details, certificates, experience by position, sea service");
        assert_eq!(xml.matches("<w:tbl>").count(), xml.matches("</w:tbl>").count());
        assert!(xml.contains("<w:tblBorders>") && xml.contains("<w:tblGrid>"), "the tables have borders and a grid of columns");
        let c = cells(&xml);
        let pair = |label: &str, value: &str| c.windows(2).any(|w| w[0] == label && w[1] == value);
        assert!(pair("Rank", "2nd Officer") && pair("Surname", "Seafarer") && pair("First name", "Test") && pair("Date of birth", "1990-01-01")
            && pair("Citizenship", "Ukrainian") && pair("Place of birth", "—") && pair("Phones", "+380 00 000 0000")
            && pair("Email", "test.seafarer@example.com") && pair("Available from", "2026-10-01"), "the personal details are label and value, an empty one is a dash: {:?}", c);
        assert!(c.windows(4).any(|w| w == ["TITLE", "DOC NO", "ISSUED", "EXPIRY"]), "the heads of the certificates table");
        assert!(c.windows(4).any(|w| w == ["Basic Safety Training &lt;BST&gt; / STCW VI/1", "BST-1", "2024-01-01", "2029-01-01"]), "a certificate is one row, its basis under the title: {:?}", c);
        assert!(c.windows(4).any(|w| w == ["Medical fitness", "—", "—", "2025-01-01 [EXPIRED]"]) && c.windows(4).any(|w| w == ["Seaman&apos;s Book", "AB1", "2020-05-05", "Permanent"]));
        in_order(&xml, &["Personal details", "Certificates &amp; qualifications", "STCW Mandatory", "Medical", "Medical fitness", "Passport", "Experience by position", "Sea-going experience", "VESSEL 000", "VESSEL 001"]);
        assert!(c.windows(6).any(|w| w == ["VESSEL", "IMO", "POSITION", "FROM", "TO", "SERVED"]) && c.windows(6).any(|w| w == ["VESSEL 000 / Bulk", "—", "2/O", "1990-01-01", "1990-06-01", "5m 1d"]), "the sea service is a table: {:?}", c);
        assert!(c.windows(2).any(|w| w == ["2/O", format_duration_days(302).as_str()]));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_full_layout_is_the_application_form_unchanged() {
        let dir = layout_dir("full");
        let data = layout_data(many_contracts(4));
        let (a, b) = (dir.join("a.docx"), dir.join("b.docx"));
        render_cv_docx(&data, &a).unwrap();
        render_cv_docx_layout(&data, &b, CvLayout::Full).unwrap();
        assert_eq!(docx_text(&a), docx_text(&b));
        assert!(docx_text(&a).contains("Certificates &amp; qualifications"));
        let (pa, pb) = (dir.join("a.pdf"), dir.join("b.pdf"));
        render_cv_pdf(&data, &pa, None).unwrap();
        render_cv_pdf_layout(&data, &pb, None, CvLayout::Full).unwrap();
        assert_eq!(fs::metadata(&pa).unwrap().len(), fs::metadata(&pb).unwrap().len());
        let _ = fs::remove_dir_all(&dir);
    }

}
