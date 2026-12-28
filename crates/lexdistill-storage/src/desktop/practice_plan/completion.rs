//! Ordinary practice and placement verify frozen attempts and update progress under one lock.
use super::{
    Catalog, Error, Language, PrepareError,
    objective::{check_item, text},
    runs::is_placement,
    timestamp,
};
use crate::desktop::{
    changed, millis,
    objective::{Attempt, Progress},
};
use chrono::DateTime;
use rusqlite::{Transaction, params};
use serde_json::Value;
use std::{collections::HashMap, path::Path};

impl Catalog {
    pub fn finalize_practice_run(
        &self,
        path: &Path,
        user: &str,
        lang: Language,
        id: &str,
        ms: i64,
    ) -> Result<Value, PrepareError> {
        let now = timestamp(ms)?;

        self.checked_write(path, user, |db| {
            let run = self.frozen_run(db, user, lang, id)?;
            if is_placement(db, id)? {
                return Err(Error::Stale);
            }
            if run["status"] == "COMPLETED"
                && run["completedAt"].as_str().and_then(millis).is_some()
            {
                return Ok(run);
            }
            if run["status"] != "IN_PROGRESS" || run.get("completedAt").is_some() {
                return Err(Error::Stale);
            }
            self.validate_blocks(&run)?;
            let items = self.run_items(db, user, lang, id, None)?;
            let attempts = self.latest_attempts(db, id, None)?;
            self.complete_graded(db, &run, lang, &items, &attempts, &now)
        })
    }

    pub(super) fn complete_graded(
        &self,
        db: &Transaction<'_>,
        run: &Value,
        lang: Language,
        items: &[Value],
        attempts: &[Value],
        now: &str,
    ) -> Result<Value, Error> {
        if items.is_empty() || attempts.len() != items.len() {
            return Err(Error::Stale);
        }
        let user = text(run, "userId")?;
        let id = text(run, "id")?;
        let day = DateTime::from_timestamp_millis(millis(now).ok_or(Error::Invalid)?)
            .ok_or(Error::Invalid)?
            .date_naive();
        let mut by_id = HashMap::new();
        for item in items {
            let kind = check_item(db, run, item, lang)?;
            if by_id.insert(text(item, "itemId")?, (item, kind)).is_some() {
                return Err(Error::Invalid);
            }
        }
        let ctx = Progress {
            user,
            language: lang,
            day,
            now,
        };
        // Apply consecutive-error updates in submission order, not question order.
        let mut ordered: Vec<_> = attempts.iter().collect();
        ordered.sort_by_key(|a| a["submittedAt"].as_str().and_then(millis));
        for attempt in ordered {
            let (item, kind) = by_id
                .remove(text(attempt, "itemId")?)
                .ok_or(Error::Invalid)?;
            let (correct, score) = self.verified_grade(item, attempt, lang, kind)?;
            ctx.record(
                db,
                &item["question"],
                Attempt {
                    id: &format!("att_{:032x}", fastrand::u128(..)),
                    source: Some(text(attempt, "id")?),
                    answer: text(attempt, "userAnswer")?,
                    duration: attempt["timeSpentMs"].as_i64().unwrap_or(0),
                    correct,
                    score: f64::from(score),
                },
            )?;
        }
        changed(db.execute(
            "UPDATE practice_plan_runs SET status='COMPLETED',completed_at=?1
              WHERE id=?2 AND user_id=?3 AND language=?4 AND status='IN_PROGRESS'",
            params![now, id, user, lang.code()],
        )?)?;
        let saved = self.frozen_run(db, user, lang, id)?;
        if saved["status"] != "COMPLETED" || saved["completedAt"] != now {
            return Err(Error::Invalid);
        }
        Ok(saved)
    }
}
