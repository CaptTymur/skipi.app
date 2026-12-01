use crate::db::DocRecord;
use crate::profiles;
use uuid::Uuid;

struct DocTemplate {
    category: &'static str,
    title: &'static str,
    has_expiry: bool,
    // Reference data only: it is never turned into a date on a slot (дело № 212).
    #[allow(dead_code)]
    typical_years: Option<u32>,
    notes: &'static str,
}

fn make_record(t: &DocTemplate) -> DocRecord {
    DocRecord {
        id: Uuid::new_v4().to_string(),
        category: t.category.to_string(),
        valid_from: None,
        issued_by: None,
        doc_number: None,
        title: t.title.to_string(),
        file_name: None,
        has_expiry: t.has_expiry,
        is_permanent: false,
        // The expiry date is the seafarer's to enter (дело № 212).
        valid_to: None,
        notes: if t.notes.is_empty() {
            None
        } else {
            Some(t.notes.to_string())
        },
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

/// Convert a profiles::DocTemplate into a DocRecord with regulatory basis populated.
pub fn record_from_profile_template(t: &profiles::DocTemplate) -> DocRecord {
    DocRecord {
        id: Uuid::new_v4().to_string(),
        category: t.category.to_string(),
        title: t.title.to_string(),
        file_name: None,
        has_expiry: t.has_expiry,
        is_permanent: profiles::default_is_permanent_doc(t.id),
        valid_from: None,
        // The expiry date is the seafarer's to enter (дело № 212).
        valid_to: None,
        issued_by: None,
        doc_number: None,
        notes: if t.notes.is_empty() {
            None
        } else {
            Some(t.notes.to_string())
        },
        field_statuses: None,
        regulatory_basis: Some(t.regulatory_basis.to_string()),
        template_id: Some(t.id.to_string()),
        // Phase-2 readiness — empty until a file is actually attached.
        // See docs/ARCHITECTURE_PHASE2.md I-4, I-5.
        sha256: None,
        file_size: None,
        content_type: None,
        visibility: "private".to_string(),
        is_national: false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn yellow_fever_template_defaults_to_permanent_certificate() {
        let template = profiles::doc_template_by_title_or_id("yellow_fever").unwrap();
        let record = record_from_profile_template(&template);
        assert!(record.is_permanent);
        assert!(!record.has_expiry);
        assert!(record.valid_to.is_none());
    }

    // Дело № 212: an empty slot showed «Valid, N days» and went to crewing with a date nobody entered.
    #[test]
    fn new_slot_has_no_expiry_date_until_the_seafarer_enters_one() {
        let template = profiles::doc_template_by_title_or_id("passport").unwrap();
        assert!(template.typical_years.is_some());
        assert!(record_from_profile_template(&template).valid_to.is_none());
    }

    // Дело № 212, приёмка 01.12.2026: a new account's three starter slots (the path that does
    // not go through a rank profile) still got «today + typical years» as their expiry.
    #[test]
    fn starter_slots_have_no_expiry_date_until_the_seafarer_enters_one() {
        assert!(SEAFARER_BASE.iter().all(|t| t.typical_years.is_some()));
        let slots = get_seafarer_framework(None);
        assert_eq!(slots.len(), 3);
        assert!(slots.iter().all(|slot| slot.valid_to.is_none()));
        assert!(get_vessel_framework(Some("Bulk Carrier")).iter().all(|slot| slot.valid_to.is_none()));
    }
}

const SOLAS_BASE: &[DocTemplate] = &[
    // Statutory Certificates
    DocTemplate {
        category: "Statutory Certificates",
        title: "Certificate of Registry",
        has_expiry: false,
        typical_years: None,
        notes: "Flag State",
    },
    DocTemplate {
        category: "Statutory Certificates",
        title: "International Tonnage Certificate (ITC 1969)",
        has_expiry: false,
        typical_years: None,
        notes: "",
    },
    DocTemplate {
        category: "Statutory Certificates",
        title: "International Load Line Certificate (ILLC)",
        has_expiry: true,
        typical_years: Some(5),
        notes: "Annual/renewal survey",
    },
    DocTemplate {
        category: "Statutory Certificates",
        title: "Safety Management Certificate (SMC)",
        has_expiry: true,
        typical_years: Some(5),
        notes: "ISM Code",
    },
    DocTemplate {
        category: "Statutory Certificates",
        title: "Document of Compliance (DOC)",
        has_expiry: true,
        typical_years: Some(5),
        notes: "ISM Code, company",
    },
    DocTemplate {
        category: "Statutory Certificates",
        title: "International Ship Security Certificate (ISSC)",
        has_expiry: true,
        typical_years: Some(5),
        notes: "ISPS Code",
    },
    DocTemplate {
        category: "Statutory Certificates",
        title: "Minimum Safe Manning Certificate",
        has_expiry: false,
        typical_years: None,
        notes: "Flag State",
    },
    DocTemplate {
        category: "Statutory Certificates",
        title: "IOPP Certificate",
        has_expiry: true,
        typical_years: Some(5),
        notes: "MARPOL Annex I",
    },
    DocTemplate {
        category: "Statutory Certificates",
        title: "ISPP Certificate",
        has_expiry: true,
        typical_years: Some(5),
        notes: "MARPOL Annex IV",
    },
    DocTemplate {
        category: "Statutory Certificates",
        title: "IAPP Certificate",
        has_expiry: true,
        typical_years: Some(5),
        notes: "MARPOL Annex VI",
    },
    DocTemplate {
        category: "Statutory Certificates",
        title: "IEE Certificate",
        has_expiry: false,
        typical_years: None,
        notes: "MARPOL Annex VI",
    },
    DocTemplate {
        category: "Statutory Certificates",
        title: "CLC Certificate",
        has_expiry: true,
        typical_years: Some(1),
        notes: "Oil pollution liability",
    },
    DocTemplate {
        category: "Statutory Certificates",
        title: "Bunker Convention Certificate",
        has_expiry: true,
        typical_years: Some(1),
        notes: "",
    },
    DocTemplate {
        category: "Statutory Certificates",
        title: "Wreck Removal Convention Certificate",
        has_expiry: true,
        typical_years: Some(1),
        notes: "",
    },
    DocTemplate {
        category: "Statutory Certificates",
        title: "Maritime Labour Certificate (MLC)",
        has_expiry: true,
        typical_years: Some(5),
        notes: "MLC 2006",
    },
    DocTemplate {
        category: "Statutory Certificates",
        title: "DMLC Part I",
        has_expiry: false,
        typical_years: None,
        notes: "Flag State",
    },
    DocTemplate {
        category: "Statutory Certificates",
        title: "DMLC Part II",
        has_expiry: false,
        typical_years: None,
        notes: "Shipowner",
    },
    // Class Certificates
    DocTemplate {
        category: "Class Certificates",
        title: "Classification Certificate",
        has_expiry: true,
        typical_years: Some(5),
        notes: "Class society",
    },
    DocTemplate {
        category: "Class Certificates",
        title: "Safety Equipment Certificate (SEC)",
        has_expiry: true,
        typical_years: Some(5),
        notes: "SOLAS Ch. III",
    },
    DocTemplate {
        category: "Class Certificates",
        title: "Safety Radio Certificate (SRC)",
        has_expiry: true,
        typical_years: Some(5),
        notes: "SOLAS Ch. IV",
    },
    DocTemplate {
        category: "Class Certificates",
        title: "Safety Construction Certificate (SCC)",
        has_expiry: true,
        typical_years: Some(5),
        notes: "SOLAS Ch. II",
    },
    // Safety Equipment
    DocTemplate {
        category: "Safety Equipment",
        title: "Liferaft Service Certificates",
        has_expiry: true,
        typical_years: Some(1),
        notes: "Annual service",
    },
    DocTemplate {
        category: "Safety Equipment",
        title: "Fire Extinguisher Inspection",
        has_expiry: true,
        typical_years: Some(1),
        notes: "",
    },
    DocTemplate {
        category: "Safety Equipment",
        title: "EPIRB Test Certificate",
        has_expiry: true,
        typical_years: Some(1),
        notes: "",
    },
    DocTemplate {
        category: "Safety Equipment",
        title: "Mooring Lines Certificates",
        has_expiry: true,
        typical_years: Some(1),
        notes: "OCIMF",
    },
    // Insurance
    DocTemplate {
        category: "Insurance & P&I",
        title: "P&I Club Certificate of Entry",
        has_expiry: true,
        typical_years: Some(1),
        notes: "Renewed annually",
    },
    DocTemplate {
        category: "Insurance & P&I",
        title: "Hull & Machinery Insurance",
        has_expiry: true,
        typical_years: Some(1),
        notes: "",
    },
    DocTemplate {
        category: "Insurance & P&I",
        title: "War Risk Insurance",
        has_expiry: true,
        typical_years: Some(1),
        notes: "",
    },
    // Operations
    DocTemplate {
        category: "Operations & Logs",
        title: "Ship Security Plan (SSP)",
        has_expiry: false,
        typical_years: None,
        notes: "ISPS Code",
    },
    DocTemplate {
        category: "Operations & Logs",
        title: "SOPEP",
        has_expiry: false,
        typical_years: None,
        notes: "MARPOL Annex I",
    },
    DocTemplate {
        category: "Operations & Logs",
        title: "SEEMP",
        has_expiry: false,
        typical_years: None,
        notes: "MARPOL Annex VI",
    },
    DocTemplate {
        category: "Operations & Logs",
        title: "Stability Booklet (Approved)",
        has_expiry: false,
        typical_years: None,
        notes: "",
    },
    DocTemplate {
        category: "Operations & Logs",
        title: "Continuous Synopsis Record (CSR)",
        has_expiry: false,
        typical_years: None,
        notes: "SOLAS Ch. XI-1",
    },
];

const BULK_EXTRAS: &[DocTemplate] = &[
    DocTemplate {
        category: "Bulk Carrier Specific",
        title: "Document of Authorization (Grain)",
        has_expiry: false,
        typical_years: None,
        notes: "Grain Code",
    },
    DocTemplate {
        category: "Bulk Carrier Specific",
        title: "Cargo Securing Manual (CSM)",
        has_expiry: false,
        typical_years: None,
        notes: "",
    },
    DocTemplate {
        category: "Bulk Carrier Specific",
        title: "Hatch Cover Tightness Test",
        has_expiry: true,
        typical_years: Some(1),
        notes: "Ultrasonic/hose",
    },
    DocTemplate {
        category: "Bulk Carrier Specific",
        title: "Enhanced Survey Report (ESP)",
        has_expiry: true,
        typical_years: Some(1),
        notes: "",
    },
];

const TANKER_EXTRAS: &[DocTemplate] = &[
    DocTemplate {
        category: "Tanker Specific",
        title: "Certificate of Fitness",
        has_expiry: true,
        typical_years: Some(5),
        notes: "IBC/IGC Code",
    },
    DocTemplate {
        category: "Tanker Specific",
        title: "Inert Gas System Certificate",
        has_expiry: true,
        typical_years: Some(1),
        notes: "",
    },
    DocTemplate {
        category: "Tanker Specific",
        title: "SIRE/CDI Inspection Report",
        has_expiry: true,
        typical_years: Some(1),
        notes: "OCIMF/CDI",
    },
    DocTemplate {
        category: "Tanker Specific",
        title: "P&A Manual (Tanker)",
        has_expiry: false,
        typical_years: None,
        notes: "MARPOL Annex I",
    },
];

// Seafarer base: minimum to be a seafarer
const SEAFARER_BASE: &[DocTemplate] = &[
    DocTemplate {
        category: "Passport",
        title: "Passport (Travel)",
        has_expiry: true,
        typical_years: Some(10),
        notes: "National travel passport",
    },
    DocTemplate {
        category: "Seaman's Book",
        title: "Seafarer's Identity Document / Seaman's Book",
        has_expiry: true,
        typical_years: Some(5),
        notes: "Primary seafarer identity/seaman book document",
    },
    DocTemplate {
        category: "Safety",
        title: "Basic Safety Training (BST / STCW VI/1)",
        has_expiry: true,
        typical_years: Some(5),
        notes: "PST, FPFF, EFA, PSSR",
    },
];

pub fn get_vessel_framework(vessel_type: Option<&str>) -> Vec<DocRecord> {
    let mut docs: Vec<DocRecord> = SOLAS_BASE.iter().map(make_record).collect();
    match vessel_type.unwrap_or("") {
        "Bulk Carrier" => docs.extend(BULK_EXTRAS.iter().map(make_record)),
        "Oil Tanker" | "Chemical Tanker" | "Gas Carrier" => {
            docs.extend(TANKER_EXTRAS.iter().map(make_record))
        }
        _ => {}
    }
    docs
}

pub fn get_seafarer_framework(_rank: Option<&str>) -> Vec<DocRecord> {
    // Start with 3 base documents. Rank-specific extensions will be added later.
    SEAFARER_BASE.iter().map(make_record).collect()
}

pub fn vessel_types() -> Vec<&'static str> {
    vec![
        "Bulk Carrier",
        "Oil Tanker",
        "Chemical Tanker",
        "Gas Carrier",
        "Container Ship",
        "General Cargo",
        "Passenger Ship",
    ]
}

pub fn seafarer_ranks() -> Vec<&'static str> {
    vec![
        "Master",
        "Chief Officer",
        "2nd Officer",
        "3rd Officer",
        "Junior Officer",
        "Chief Engineer",
        "2nd Engineer",
        "3rd Engineer",
        "4th Engineer",
        "Junior Engineer",
        "Electro-Technical Officer (ETO)",
        "Electro-Technical Rating",
        "Deck Cadet",
        "Engine Cadet",
        "Cadet",
        "Bosun",
        "AB",
        "OS",
        "Pumpman",
        "Fitter",
        "Motorman",
        "Wiper",
        "Cook",
        "Messman / Steward",
    ]
}
