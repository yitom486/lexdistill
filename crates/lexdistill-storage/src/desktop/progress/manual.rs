//! A manual entry increments one daily counter. It never touches a card or its schedule.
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
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Entry {
    language: Language,
    date: String,
    kind: Kind,
    expected_count: u32,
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
    let mut db = writer(path)?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    activity::record(
        &tx,
        user,
        entry.language.code(),
        date,
        &timestamp(now_ms)?,
        entry.kind,
        Some(entry.expected_count),
    )?;
    let track = profile(&tx, user, entry.language)?.ok_or(Error::Invalid)?;
    let receipt = activity_days(&tx, &track, date, 1)?
        .pop()
        .ok_or(Error::Invalid)?;
    let count = match entry.kind {
        Kind::Cards => receipt.activity.cards_reviewed_count,
        Kind::Quizzes => receipt.activity.quizzes_count,
    };
    if entry.expected_count.checked_add(1) != Some(count) {
        return Err(Error::Invalid);
    }
    tx.commit()?;
    Ok(receipt)
}
