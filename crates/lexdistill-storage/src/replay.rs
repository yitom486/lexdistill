//! Read-only verification of desktop scheduling events, scoped to a single learner.
use crate::desktop::{Schedule, millis};
use lexdistill_core::fsrs::{self, Card};
use rusqlite::{Connection, OpenFlags};
use std::path::Path;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("cannot read review events")]
    Database(#[from] rusqlite::Error),
    #[error("invalid or unsupported review event {0}")]
    Invalid(String),
    #[error("schedule mismatch for event {0}")]
    Mismatch(String),
}

fn parse(text: &str) -> Option<Card> {
    serde_json::from_str::<Schedule>(text).ok()?.as_card()
}

/// Recompute each stored trace independently. Never repair or migrate the database.
pub fn verify_reviews(path: &Path, user_id: &str) -> Result<usize, Error> {
    let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    let mut stmt = db.prepare(
        "SELECT id, algorithm_id, algorithm_version, rating,
        input_state_json, output_state_json, evaluated_at
        FROM review_schedule_events WHERE user_id=?1",
    )?;
    let mut rows = stmt.query([user_id])?;
    let mut count = 0;
    while let Some(row) = rows.next()? {
        let id: String = row.get(0)?;
        let invalid = || Error::Invalid(id.clone());
        let text = |n| row.get::<_, String>(n);
        let rating =
            serde_json::from_value(serde_json::Value::String(text(3)?)).map_err(|_| invalid())?;
        let trace = fsrs::schedule(
            &text(1)?,
            &text(2)?,
            parse(&text(4)?).ok_or_else(invalid)?,
            rating,
            millis(&text(6)?).ok_or_else(invalid)?,
        )
        .map_err(|_| invalid())?;
        if trace.output_state != parse(&text(5)?).ok_or_else(invalid)? {
            return Err(Error::Mismatch(id));
        }
        count += 1;
    }
    Ok(count)
}
