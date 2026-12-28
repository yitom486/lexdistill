//! Drafts for the desktop review workbench.
mod accept;
mod actions;
use super::{
    Error,
    cards::Language,
    catalog::{Catalog, PrepareError},
};
pub use actions::{Change, DraftChange, Proposal};
use rusqlite::params;
use serde::Serialize;
use serde_json::Value;
use std::path::Path;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    user_id: String,
    language: Language,
    pub(super) drafts: Vec<Draft>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Draft {
    id: String,
    user_id: String,
    language: Language,
    term_key: String,
    headword: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    reading: Option<String>,
    meanings: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    part_of_speech: Option<String>,
    source: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    source_ref: Option<String>,
    kind: &'static str,
    card_type: String,
    status: String,
    edited_fields: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    flashcard_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    selection_context_id: Option<String>,
    created_at: String,
    updated_at: String,
}

// Match the Gateway's tolerant array decoder for legacy records.
fn strings(raw: String) -> Vec<String> {
    serde_json::from_str::<Vec<Value>>(&raw)
        .unwrap_or_default()
        .into_iter()
        .filter_map(|v| match v {
            Value::String(s) => Some(s),
            _ => None,
        })
        .collect()
}

impl Catalog {
    pub fn card_drafts(
        &self,
        path: &Path,
        user: &str,
        language: Language,
    ) -> Result<Report, PrepareError> {
        self.drafts_by_status(path, user, language, "pending", 50)
    }

    pub(super) fn drafts_by_status(
        &self,
        path: &Path,
        user: &str,
        language: Language,
        status: &str,
        limit: u8,
    ) -> Result<Report, PrepareError> {
        if !(1..=100).contains(&limit) || !matches!(status, "pending" | "accepted" | "dismissed") {
            return Err(Error::Invalid.into());
        }
        let user = user.trim();
        if user.is_empty() {
            return Err(Error::Invalid.into());
        }
        let db = self.checked_reader(path)?;
        let mut stmt = db.prepare(
            "SELECT id,status,term_key,headword,reading,meanings_json,part_of_speech,source,source_ref,
                    kind,card_type,edited_fields_json,flashcard_id,selection_context_id,created_at,updated_at
             FROM card_drafts WHERE user_id=?1 AND language=?2 AND status=?3
             ORDER BY updated_at DESC,rowid DESC LIMIT ?4",
        )?;
        let mut rows = stmt.query(params![user, language.code(), status, limit])?;
        let mut drafts = Vec::new();
        while let Some(row) = rows.next()? {
            drafts.push(decode(row, user, language)?);
        }
        Ok(Report {
            user_id: user.into(),
            language,
            drafts,
        })
    }
}

fn decode(row: &rusqlite::Row<'_>, user: &str, language: Language) -> rusqlite::Result<Draft> {
    let optional = |name: &str| {
        row.get::<_, Option<String>>(name)
            .map(|v| v.filter(|s| !s.is_empty()))
    };
    let sentence = optional("kind")?.as_deref() == Some("sentence");
    let card_type = match optional("card_type")?.as_deref() {
        Some(t @ ("VOCABULARY" | "SENTENCE" | "GRAMMAR" | "CONFUSION_PAIR")) => t.to_owned(),
        _ if sentence => "SENTENCE".into(),
        _ => "VOCABULARY".into(),
    };
    Ok(Draft {
        id: row.get("id")?,
        user_id: user.into(),
        language,
        term_key: row.get("term_key")?,
        headword: row.get("headword")?,
        reading: optional("reading")?,
        meanings: strings(row.get("meanings_json")?),
        part_of_speech: optional("part_of_speech")?,
        source: row.get("source")?,
        source_ref: optional("source_ref")?,
        kind: if sentence { "sentence" } else { "word" },
        card_type,
        status: row.get("status")?,
        edited_fields: strings(row.get("edited_fields_json")?),
        flashcard_id: optional("flashcard_id")?,
        selection_context_id: optional("selection_context_id")?,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
    })
}
