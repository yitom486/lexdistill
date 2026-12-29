//! Desktop review command. The host supplies the database path and UTC clock.
//! The request cannot supply a new schedule, profile, language or activity totals.
mod activity;
pub mod agent;
pub mod backfill;
pub mod batch;
pub mod card_drafts;
pub mod card_formats;
pub mod cards;
pub mod catalog;
pub mod coach_cards;
pub mod coach_dictionary;
mod collected_term;
pub mod curriculum;
pub mod dictionary_collection;
pub mod dictionary_history;
pub mod dictionary_lookup;
pub mod dictionary_packages;
mod due;
pub mod encounters;
pub mod evidence;
pub mod notebook;
mod objective;
pub mod pitch;
pub mod planning;
pub mod practice;
pub mod practice_plan;
pub mod progress;
pub mod skills;
pub mod studied;
pub mod textbooks;
pub mod vocabulary;
mod vocabulary_card;
pub mod wordlists;
use chrono::{DateTime, SecondsFormat, Utc};
use lexdistill_core::fsrs::{self, Card, Rating, State};
use rusqlite::{Connection, OpenFlags, OptionalExtension, Transaction, params};
use serde::Deserialize;
use std::{path::Path, time::Duration};

#[derive(Debug, Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Schedule {
    state: State,
    stability: f64,
    difficulty: f64,
    reps: u32,
    lapses: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    learning_steps: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    scheduled_days: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    last_reviewed_at: Option<String>,
    due_at: String,
}

pub(super) fn normalized(s: &str, lower: bool) -> String {
    use unicode_normalization::UnicodeNormalization;
    let s = s
        .nfkc()
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    if lower { s.to_lowercase() } else { s }
}
pub(crate) fn millis(text: &str) -> Option<i64> {
    chrono::DateTime::parse_from_rfc3339(text)
        .ok()
        .map(|t| t.timestamp_millis())
}

impl Schedule {
    fn from_card(next: Card) -> Result<Self, Error> {
        Ok(Self {
            state: next.state,
            due_at: timestamp(next.due_at_ms)?,
            last_reviewed_at: next.last_reviewed_at_ms.map(timestamp).transpose()?,
            stability: next.stability,
            difficulty: next.difficulty,
            reps: next.reps,
            lapses: next.lapses,
            learning_steps: next.learning_steps,
            scheduled_days: next.scheduled_days,
        })
    }

    pub(crate) fn as_card(&self) -> Option<Card> {
        Some(Card {
            state: self.state,
            stability: self.stability,
            difficulty: self.difficulty,
            reps: self.reps,
            lapses: self.lapses,
            learning_steps: self.learning_steps,
            scheduled_days: self.scheduled_days,
            last_reviewed_at_ms: match &self.last_reviewed_at {
                Some(t) => Some(millis(t)?),
                None => None,
            },
            due_at_ms: millis(&self.due_at)?,
        })
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Review {
    pub user_id: String,
    pub card_id: String,
    pub rating: Rating,
    pub expected_due_at: String,
    pub expected_reps: u32,
}

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("card not found")]
    NotFound,
    #[error("stale review")]
    Stale,
    #[error("invalid review data")]
    Invalid,
    #[error("review transaction failed")]
    Database(#[from] rusqlite::Error),
}

fn changed(n: usize) -> Result<(), Error> {
    if n == 1 { Ok(()) } else { Err(Error::Invalid) }
}

fn timestamp(ms: i64) -> Result<String, Error> {
    Ok(DateTime::from_timestamp_millis(ms)
        .ok_or(Error::Invalid)?
        .to_rfc3339_opts(SecondsFormat::Millis, true))
}

fn writer(path: &Path) -> Result<Connection, Error> {
    let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
    db.busy_timeout(Duration::from_millis(1500))?;
    db.pragma_update(None, "foreign_keys", true)?;
    Ok(db)
}

/// Atomically grade an existing card. A stale request never advances its state.
pub fn commit(path: &Path, review: &Review, now_ms: i64) -> Result<Schedule, Error> {
    if review.user_id.trim().is_empty()
        || review.card_id.trim().is_empty()
        || review.expected_due_at.is_empty()
    {
        return Err(Error::Invalid);
    }
    let mut db = writer(path)?;
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let output = grade(&tx, review, now_ms)?;
    due::install(&tx)?;
    tx.commit()?;
    Ok(output)
}

impl catalog::Catalog {
    /// Atomically grade an existing card. A stale request never advances its state.
    pub fn review_grade(
        &self,
        path: &Path,
        owner: &str,
        review: &Review,
        now_ms: i64,
    ) -> Result<Schedule, catalog::PrepareError> {
        if review.user_id != owner {
            return Err(Error::Invalid.into());
        }
        self.checked_write(path, owner, |tx| {
            let schedule = grade(tx, review, now_ms)?;
            due::install(tx)?;
            Ok(schedule)
        })
    }
}

fn grade(tx: &Transaction<'_>, review: &Review, now_ms: i64) -> Result<Schedule, Error> {
    let Review {
        user_id,
        card_id,
        rating,
        expected_due_at,
        expected_reps,
    } = review;
    if card_id.trim().is_empty() || expected_due_at.is_empty() {
        return Err(Error::Invalid);
    }
    let now = DateTime::<Utc>::from_timestamp_millis(now_ms).ok_or(Error::Invalid)?;
    let iso = timestamp(now_ms)?;
    let (language, raw, valid): (String, String, bool) = tx
        .query_row(
            "SELECT c.language, c.fsrs, c.vocabulary_id IS NULL OR
             (c.type='VOCABULARY' AND EXISTS (
               SELECT 1 FROM global_vocabulary v
               WHERE v.id=c.vocabulary_id AND v.user_id=c.user_id AND v.language=c.language))
             FROM flashcards c WHERE c.user_id=?1 AND c.id=?2",
            params![user_id, card_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?
        .ok_or(Error::NotFound)?;
    if !valid {
        return Err(Error::Invalid);
    }
    let stored: Schedule = serde_json::from_str(&raw).map_err(|_| Error::Invalid)?;
    let input = stored.as_card().ok_or(Error::Invalid)?;
    if stored.due_at != *expected_due_at || input.reps != *expected_reps {
        return Err(Error::Stale);
    }
    let trace = fsrs::schedule(fsrs::ID, fsrs::VERSION, input, *rating, now_ms)
        .map_err(|_| Error::Invalid)?;
    let next = trace.output_state;
    let output = Schedule::from_card(next)?;
    let encoded = serde_json::to_string(&output).map_err(|_| Error::Invalid)?;
    let grade = serde_json::to_value(rating).map_err(|_| Error::Invalid)?;
    changed(tx.execute(
        "UPDATE flashcards SET fsrs=?1 WHERE user_id=?2 AND id=?3 AND fsrs=?4",
        params![encoded, user_id, card_id, raw],
    )?)?;
    changed(tx.execute(
       "INSERT INTO review_schedule_events
       (id,user_id,card_id,language,algorithm_id,algorithm_version,rating,input_state_json,output_state_json,evaluated_at,created_at)
       VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?10)",
       params![
           format!("rse_{card_id}_{iso}"), user_id, card_id, language, trace.algorithm_id, trace.algorithm_version,
           grade.as_str().ok_or(Error::Invalid)?, raw, encoded, iso,
       ],
    )?)?;
    activity::record(
        tx,
        user_id,
        &language,
        now.date_naive(),
        &iso,
        activity::Kind::Cards,
        None,
    )?;
    Ok(output)
}
