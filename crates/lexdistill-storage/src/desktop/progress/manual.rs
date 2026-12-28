//! Daily counter corrections and completed playback never change card schedules.
use super::{DailyTask, Language, activity_days, profile};
use crate::desktop::{
    Error,
    activity::{self, Kind},
    timestamp, writer,
};
use chrono::DateTime;
use rusqlite::TransactionBehavior;
use serde::Deserialize;
use std::path::Path;

#[derive(Deserialize)]
pub struct Entry {
    language: Language,
    date: String,
    #[serde(flatten)]
    change: Change,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "lowercase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Change {
    Cards {
        expected_count: u32,
    },
    Quizzes {
        expected_count: u32,
    },
    Listening {
        expected_minutes: f64,
        duration_ms: i64,
    },
}

pub fn record(path: &Path, user: &str, entry: &Entry, now_ms: i64) -> Result<DailyTask, Error> {
    if user.trim().is_empty() {
        return Err(Error::Invalid);
    }
    let date = DateTime::from_timestamp_millis(now_ms)
        .ok_or(Error::Invalid)?
        .date_naive();
    if entry.date != date.to_string() {
        return Err(Error::Stale);
    }
    let (kind, expected) = match entry.change {
        Change::Cards { expected_count } => (Kind::Cards, Some(expected_count)),
        Change::Quizzes { expected_count } => (Kind::Quizzes, Some(expected_count)),
        Change::Listening {
            expected_minutes,
            duration_ms,
        } => {
            if !(0.0..=f64::from(u32::MAX)).contains(&expected_minutes)
                || !(1..=86_400_000).contains(&duration_ms)
            {
                return Err(Error::Invalid);
            }
            (Kind::Listening(duration_ms as f64 / 60_000.0), None)
        }
    };
    let mut db = writer(path)?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    activity::record(
        &tx,
        user,
        entry.language.code(),
        date,
        &timestamp(now_ms)?,
        kind,
        expected,
    )?;
    let track = profile(&tx, user, entry.language)?.ok_or(Error::Invalid)?;
    let receipt = activity_days(&tx, &track, date, 1)?
        .pop()
        .ok_or(Error::Invalid)?;
    let valid = match entry.change {
        Change::Cards { expected_count } => {
            expected_count.checked_add(1) == Some(receipt.activity.cards_reviewed_count)
        }
        Change::Quizzes { expected_count } => {
            expected_count.checked_add(1) == Some(receipt.activity.quizzes_count)
        }
        Change::Listening {
            expected_minutes,
            duration_ms,
        } => {
            // The day total is monotonic. A replay or a competing window rolls back.
            let expected = expected_minutes + duration_ms as f64 / 60_000.0;
            if (receipt.activity.listening_minutes.0 - expected).abs() > 1e-9 {
                return Err(Error::Stale);
            }
            true
        }
    };
    if !valid {
        return Err(Error::Invalid);
    }
    tx.commit()?;
    Ok(receipt)
}
