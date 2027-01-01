//! The desktop host supplies the owner and clock. Recheck the snapshot inside the write transaction.
use super::{
    Error, activity,
    cards::Language,
    catalog::{Catalog, PrepareError},
    changed, timestamp,
};
use chrono::DateTime;
use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use std::path::Path;

pub mod lessons;
#[cfg(feature = "native-dictionary")]
mod today;
#[cfg(feature = "native-dictionary")]
pub use today::PracticeSignals;
mod answer;
mod coach;
pub use coach::CoachEvent;
mod collection;
pub(super) use collection::{Collection, Pool};
mod questions;
pub use answer::QuizSubmission;
pub(super) use questions::Gate;
pub use questions::Question;

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Snapshot {
    category: Option<String>,
    prompt: Option<String>,
    content: String,
    #[serde(alias = "testedSkill")]
    tested_skill_id: String,
    correct_answer: String,
    explanation: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Mistake {
    id: String,
    recorded_at: String,
    category_tag: String,
    prompt: String,
    sentence: String,
    user_wrong_answer: String,
    correct_answer: String,
    tested_skill_id: String,
    review_note: String,
    consecutive_correct: u32,
    is_resolved: bool,
    retry_count: u32,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Retry {
    mistake_id: String,
    recorded_at: String,
    retry_count: u32,
    answer: String,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Receipt {
    mistake_id: String,
    recorded_at: String,
    retry_count: u32,
    is_correct: bool,
    consecutive_correct: u32,
    is_resolved: bool,
}

fn mistakes(
    db: &Connection,
    user: &str,
    lang: Language,
    id: Option<&str>,
) -> Result<Vec<Mistake>, Error> {
    let mut query = db.prepare(
        "SELECT id,recorded_at,question,last_grading,last_user_submission,consecutive_correct,is_resolved,retry_count
         FROM mistakes WHERE user_id=?1 AND language=?2 AND (?3 IS NULL OR id=?3)",
    )?;
    let mut rows = query.query(params![user, lang.code(), id])?;
    let mut items = Vec::new();
    while let Some(row) = rows.next()? {
        let q: Snapshot =
            serde_json::from_str(&row.get::<_, String>(2)?).map_err(|_| Error::Invalid)?;
        let grade: Snapshot =
            serde_json::from_str(&row.get::<_, String>(3)?).map_err(|_| Error::Invalid)?;
        items.push(Mistake {
            id: row.get(0)?,
            recorded_at: row.get(1)?,
            category_tag: q.category.unwrap_or_else(|| "薄弱项攻坚".into()),
            prompt: q.prompt.unwrap_or_else(|| "请根据要求作答".into()),
            sentence: q.content,
            tested_skill_id: q.tested_skill_id,
            user_wrong_answer: row.get(4)?,
            correct_answer: if grade.correct_answer.is_empty() {
                q.correct_answer
            } else {
                grade.correct_answer
            },
            review_note: if grade.explanation.is_empty() {
                q.explanation
            } else {
                grade.explanation
            },
            consecutive_correct: row.get(5)?,
            is_resolved: row.get(6)?,
            retry_count: row.get(7)?,
        });
    }
    Ok(items)
}
impl Catalog {
    pub fn mistakes(
        &self,
        path: &Path,
        user: &str,
        lang: Language,
    ) -> Result<Vec<Mistake>, PrepareError> {
        Ok(mistakes(&self.checked_reader(path)?, user, lang, None)?)
    }

    pub fn retry_mistake(
        &self,
        path: &Path,
        user: &str,
        lang: Language,
        input: &Retry,
        now: i64,
    ) -> Result<Receipt, PrepareError> {
        self.checked_write(path, user, |tx| {
            let item = mistakes(tx, user, lang, Some(&input.mistake_id))?
                .pop()
                .ok_or(Error::Stale)?;
            if item.recorded_at != input.recorded_at
                || item.retry_count != input.retry_count
                || item.is_resolved
            {
                return Err(Error::Stale);
            }
            let answer = input.answer.trim();
            if answer.is_empty()
                || answer.encode_utf16().count() > 10000
                || item.correct_answer.trim().is_empty()
            {
                return Err(Error::Invalid);
            }
            let is_correct = answer.to_lowercase() == item.correct_answer.to_lowercase();
            let consecutive_correct = if is_correct {
                item.consecutive_correct.checked_add(1).ok_or(Error::Invalid)?
            } else {
                0
            };
            let is_resolved = consecutive_correct >= 2;
            let retry_count = item.retry_count.checked_add(1).ok_or(Error::Invalid)?;
            let iso = timestamp(now)?;
            changed(tx.execute(
                "UPDATE mistakes SET retry_count=?1,consecutive_correct=?2,is_resolved=?3,last_retried_at=?4
                 WHERE id=?5 AND user_id=?6 AND language=?7",
                params![retry_count, consecutive_correct, is_resolved, iso, item.id, user, lang.code()],
            )?)?;
            if is_resolved {
                let date = DateTime::from_timestamp_millis(now).ok_or(Error::Invalid)?.date_naive();
                activity::record(tx, user, lang.code(), date, &iso, activity::Kind::Resolved, None)?;
            }
            Ok(Receipt {
                mistake_id: item.id, recorded_at: item.recorded_at, retry_count,
                is_correct, consecutive_correct, is_resolved,
            })
        })
    }
}
