//! Read-only verification of desktop scheduling events, scoped to a single learner.
use lexdistill_core::fsrs::{self, Card, State};
use rusqlite::{Connection, OpenFlags};
use serde::Deserialize;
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

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Stored {
    state: State,
    stability: f64,
    difficulty: f64,
    reps: u32,
    lapses: u32,
    learning_steps: Option<u32>,
    scheduled_days: Option<u32>,
    last_reviewed_at: Option<String>,
    due_at: String,
}

fn millis(text: &str) -> Option<i64> {
    chrono::DateTime::parse_from_rfc3339(text)
        .ok()
        .map(|t| t.timestamp_millis())
}

fn parse(text: &str) -> Option<Card> {
    let s: Stored = serde_json::from_str(text).ok()?;
    Some(Card {
        state: s.state,
        stability: s.stability,
        difficulty: s.difficulty,
        reps: s.reps,
        lapses: s.lapses,
        learning_steps: s.learning_steps,
        scheduled_days: s.scheduled_days,
        last_reviewed_at_ms: match s.last_reviewed_at {
            Some(t) => Some(millis(&t)?),
            None => None,
        },
        due_at_ms: millis(&s.due_at)?,
    })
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
