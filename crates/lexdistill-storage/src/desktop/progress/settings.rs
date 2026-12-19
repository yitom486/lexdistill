//! Settings edits never carry activity totals. Compare the original editable
//! fields under the writer lock so a simultaneous review can still be retained.
use super::{Language, Snapshot, active, profile, with_activity};
use crate::desktop::{Error, activity::mirror_profile, changed, timestamp};
use chrono::{DateTime, NaiveDate};
use rusqlite::{Connection, OpenFlags, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::{path::Path, time::Duration};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Edit {
    active_language: Language,
    expected: Settings,
    changes: Map<String, Value>,
}

#[derive(Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Settings {
    pub(super) target_language: Language,
    pub(super) display_name: String,
    pub(super) study_goal: String,
    pub(super) conversation_goal: bool,
    pub(super) exam_target_score: Option<f64>,
    pub(super) exam_date: Option<String>,
    pub(super) learner_level: String,
    pub(super) daily_goal_quizzes: u32,
    pub(super) daily_goal_cards: u32,
    pub(super) daily_goal_new_words: u32,
    pub(super) word_level_filter: Option<Vec<String>>,
}

impl Edit {
    fn apply(&self) -> Result<Settings, Error> {
        // Overlay only on the editable subset. Missing keeps the old value,
        // whereas an explicit null clears an optional field.
        if self.changes.contains_key("targetLanguage") {
            return Err(Error::Invalid);
        }
        let mut value = serde_json::to_value(&self.expected).map_err(|_| Error::Invalid)?;
        let fields = value.as_object_mut().ok_or(Error::Invalid)?;
        if let Some(goal) = self.changes.get("studyGoal")
            && goal != &self.expected.study_goal
        {
            fields.remove("examTargetScore");
            fields.remove("examDate");
        }
        fields.extend(self.changes.clone());
        let mut next: Settings = serde_json::from_value(value).map_err(|_| Error::Invalid)?;
        if next.study_goal == "DAILY_CONVERSATION" {
            next.conversation_goal = true;
        }
        if let Some(levels) = next.word_level_filter.take() {
            next.word_level_filter = Some(super::checked_levels(levels).ok_or(Error::Invalid)?);
        }
        next.validate()?;
        Ok(next)
    }
}

impl Settings {
    fn validate(&self) -> Result<(), Error> {
        let goal = self.study_goal.as_str();
        let allowed = match goal {
            "DAILY_CONVERSATION" => true,
            "JLPT_N1" | "JLPT_N2" | "JLPT_N3" | "JLPT_N4" | "JLPT_N5" | "INTEREST_BASIC" => {
                self.target_language == Language::Ja
            }
            "TOPIK_I" | "TOPIK_II" => self.target_language == Language::Ko,
            "CET4" | "CET6" | "IELTS" | "KAOYAN_EN" => self.target_language == Language::En,
            _ => false,
        };
        if !allowed
            || !matches!(
                self.learner_level.as_str(),
                "NOVICE" | "BEGINNER" | "INTERMEDIATE" | "ADVANCED"
            )
            || self.display_name.trim().is_empty()
            || self.display_name.encode_utf16().count() > 50
            || !(1..=100).contains(&self.daily_goal_quizzes)
            || !(1..=200).contains(&self.daily_goal_cards)
            || self.daily_goal_new_words > 50
        {
            return Err(Error::Invalid);
        }
        if matches!(goal, "DAILY_CONVERSATION" | "INTEREST_BASIC")
            && (self.exam_target_score.is_some() || self.exam_date.is_some())
        {
            return Err(Error::Invalid);
        }
        if let Some(date) = &self.exam_date {
            let parsed = date.parse::<NaiveDate>().map_err(|_| Error::Invalid)?;
            if date.len() != 10 || parsed.to_string() != *date {
                return Err(Error::Invalid);
            }
        }
        if let Some(score) = self.exam_target_score {
            let valid = if goal == "IELTS" {
                score <= 9. && (score * 2.).fract() == 0.
            } else {
                score.fract() == 0. && (!goal.starts_with("JLPT_") || score <= 180.)
            };
            if !valid || score < 0. {
                return Err(Error::Invalid);
            }
        }
        Ok(())
    }
}

pub fn save(path: &Path, user: &str, edit: &Edit, now_ms: i64) -> Result<Snapshot, Error> {
    if user.trim().is_empty() {
        return Err(Error::Invalid);
    }
    let next = edit.apply()?;
    let lang = next.target_language;
    let iso = timestamp(now_ms)?;
    let date = DateTime::from_timestamp_millis(now_ms)
        .ok_or(Error::Invalid)?
        .date_naive()
        .to_string();
    let mut db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
    db.busy_timeout(Duration::from_millis(1500))?;
    db.pragma_update(None, "foreign_keys", true)?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let current = active(&tx, user)?.ok_or(Error::Stale)?;
    let original = profile(&tx, user, lang)?.ok_or(Error::Stale)?;
    if current == lang && original.settings == next {
        return with_activity(&tx, original, date);
    }
    if current != edit.active_language || original.settings != edit.expected {
        return Err(Error::Stale);
    }
    let filter = next
        .word_level_filter
        .as_ref()
        .map(|levels| serde_json::json!(levels).to_string());
    changed(tx.execute(
        "UPDATE learner_language_profiles SET study_goal=?3,conversation_goal=?4,
          exam_target_score=?5,exam_date=?6,learner_level=?7,daily_goal_quizzes=?8,
          daily_goal_cards=?9,daily_goal_new_words=?10,word_level_filter_json=?11,updated_at=?12
         WHERE user_id=?1 AND language=?2",
        params![
            user,
            lang.code(),
            next.study_goal,
            next.conversation_goal,
            next.exam_target_score,
            next.exam_date,
            next.learner_level,
            next.daily_goal_quizzes,
            next.daily_goal_cards,
            next.daily_goal_new_words,
            filter,
            iso
        ],
    )?)?;
    mirror_profile(&tx, user, lang.code(), Some(&next.display_name))?;
    let saved = profile(&tx, user, lang)?.ok_or(Error::Invalid)?;
    if saved.settings != next || active(&tx, user)? != Some(lang) {
        return Err(Error::Invalid);
    }
    let receipt = with_activity(&tx, saved, date)?;
    tx.commit()?;
    Ok(receipt)
}
