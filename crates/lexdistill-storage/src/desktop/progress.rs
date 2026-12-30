//! Profile and daily counters are read from one SQLite snapshot. The host owns the clock.
mod analysis;
mod study_plan;
pub use analysis::Report;
pub use study_plan::StudyRequest;
pub mod manual;
pub mod settings;
use super::{
    Error,
    activity::ensure_profiles,
    cards::Language,
    catalog::{Catalog, PrepareError},
    timestamp,
};
use chrono::{DateTime, Days, NaiveDate};
use rusqlite::{OptionalExtension, Transaction, params};
use serde::Serialize;
use settings::Settings;
use std::path::Path;

// SQLite stores whole minutes as INTEGER and shorter sessions as REAL.
#[derive(Default)]
struct Minutes(f64);

impl rusqlite::types::FromSql for Minutes {
    fn column_result(value: rusqlite::types::ValueRef<'_>) -> rusqlite::types::FromSqlResult<Self> {
        let minutes = f64::column_result(value)?;
        if !(0.0..=f64::from(u32::MAX)).contains(&minutes) {
            return Err(rusqlite::types::FromSqlError::InvalidType);
        }
        Ok(Self(minutes))
    }
}

impl Serialize for Minutes {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        if self.0.fract() == 0.0 {
            serializer.serialize_u32(self.0 as u32)
        } else {
            serializer.serialize_f64(self.0)
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub profile: Profile,
    pub daily_task: DailyTask,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    user_id: String,
    overall_level: String,
    overall_proficiency: f64,
    streak_days: u32,
    max_streak_days: u32,
    last_active_date: Option<String>,
    retention_rate: f64,
    total_study_minutes: Minutes,
    total_cards_reviewed: u32,
    total_quizzes_answered: u32,
    updated_at: String,
    #[serde(flatten)]
    settings: Settings,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DailyTask {
    user_id: String,
    activity_date: String,
    language: Language,
    daily_goal_quizzes: u32,
    daily_goal_cards: u32,
    streak_days: u32,
    #[serde(flatten)]
    activity: Activity,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Activity {
    quizzes_count: u32,
    cards_reviewed_count: u32,
    listening_minutes: Minutes,
    mistakes_resolved_count: u32,
    reading_count: u32,
    is_goal_completed: bool,
    intensity_level: u8,
    is_overtime_burst: bool,
    completed_at: Option<String>,
}

// Match the Gateway's automatic placement for an absent or malformed JLPT filter.
pub(super) fn levels(json: Option<String>) -> Option<Vec<String>> {
    let values: Vec<String> = serde_json::from_str(&json?).ok()?;
    checked_levels(values)
}

fn checked_levels(values: Vec<String>) -> Option<Vec<String>> {
    if values.len() > 5 {
        return None;
    }
    let mut distinct = Vec::new();
    for level in values {
        if !matches!(level.as_str(), "N1" | "N2" | "N3" | "N4" | "N5") {
            return None;
        }
        if !distinct.contains(&level) {
            distinct.push(level);
        }
    }
    Some(distinct)
}

pub(super) fn active(tx: &Transaction<'_>, user: &str) -> Result<Option<Language>, Error> {
    let code: Option<String> = tx
        .query_row(
            "SELECT target_language FROM learner_profiles WHERE user_id=?1",
            [user],
            |r| r.get(0),
        )
        .optional()?;
    code.as_deref().map(Language::parse).transpose()
}

fn profile(tx: &Transaction<'_>, user: &str, lang: Language) -> Result<Option<Profile>, Error> {
    Ok(tx
        .query_row(
            "SELECT l.*, COALESCE(NULLIF(p.display_name,''),'学习者') AS display_name,
                COALESCE(NULLIF(l.updated_at,''),p.updated_at) AS modified
         FROM learner_language_profiles l JOIN learner_profiles p USING(user_id)
         WHERE l.user_id=?1 AND l.language=?2",
            params![user, lang.code()],
            |r| {
                let goal: String = r.get("study_goal")?;
                let level: String = r.get("learner_level")?;
                Ok(Profile {
                    user_id: user.into(),
                    settings: Settings {
                        display_name: r.get("display_name")?,
                        target_language: lang,
                        conversation_goal: goal == "DAILY_CONVERSATION"
                            || r.get("conversation_goal")?,
                        study_goal: goal,
                        exam_target_score: r.get("exam_target_score")?,
                        exam_date: r.get("exam_date")?,
                        learner_level: if level.is_empty() {
                            "BEGINNER".into()
                        } else {
                            level
                        },
                        daily_goal_quizzes: r.get("daily_goal_quizzes")?,
                        daily_goal_cards: r.get("daily_goal_cards")?,
                        daily_goal_new_words: r.get("daily_goal_new_words")?,
                        word_level_filter: levels(r.get("word_level_filter_json")?),
                    },
                    overall_level: r.get("overall_level")?,
                    overall_proficiency: r.get("overall_proficiency")?,
                    streak_days: r.get("streak_days")?,
                    max_streak_days: r.get("max_streak_days")?,
                    last_active_date: r.get("last_active_date")?,
                    retention_rate: r.get("retention_rate")?,
                    total_study_minutes: r.get("total_study_minutes")?,
                    total_cards_reviewed: r.get("total_cards_reviewed")?,
                    total_quizzes_answered: r.get("total_quizzes_answered")?,
                    updated_at: r.get("modified")?,
                })
            },
        )
        .optional()?)
}

fn activity_days(
    tx: &Transaction<'_>,
    profile: &Profile,
    end: NaiveDate,
    days: u32,
) -> Result<Vec<DailyTask>, Error> {
    let start = end
        .checked_sub_days(Days::new(u64::from(days - 1)))
        .ok_or(Error::Invalid)?;
    let mut tasks: Vec<_> = start
        .iter_days()
        .take(days as usize)
        .map(|date| DailyTask {
            user_id: profile.user_id.clone(),
            language: profile.settings.target_language,
            daily_goal_cards: profile.settings.daily_goal_cards,
            daily_goal_quizzes: profile.settings.daily_goal_quizzes,
            streak_days: profile.streak_days,
            activity_date: date.to_string(),
            activity: Activity::default(),
        })
        .collect();
    let mut stmt = tx.prepare(
        "SELECT * FROM study_activity_logs WHERE user_id=?1 AND language=?2
         AND activity_date BETWEEN ?3 AND ?4 ORDER BY activity_date LIMIT ?5",
    )?;
    let mut rows = stmt.query(params![
        profile.user_id,
        profile.settings.target_language.code(),
        start.to_string(),
        end.to_string(),
        days + 1
    ])?;
    // The lookup index is not unique. Match each row to one canonical UTC date.
    let mut remaining = tasks.iter_mut();
    while let Some(r) = rows.next()? {
        let date: String = r.get("activity_date")?;
        let task = remaining
            .find(|t| t.activity_date == date)
            .ok_or(Error::Invalid)?;
        task.activity = Activity {
            quizzes_count: r.get("quizzes_count")?,
            cards_reviewed_count: r.get("cards_reviewed_count")?,
            listening_minutes: r.get("listening_minutes")?,
            mistakes_resolved_count: r.get("mistakes_resolved_count")?,
            reading_count: r.get("reading_count")?,
            is_goal_completed: r.get("is_goal_completed")?,
            intensity_level: r.get("intensity_level")?,
            is_overtime_burst: r.get("is_overtime_burst")?,
            completed_at: r.get("completed_at")?,
        };
        if task.activity.intensity_level > 4 {
            return Err(Error::Invalid);
        }
    }
    Ok(tasks)
}

fn with_activity(
    tx: &Transaction<'_>,
    profile: Profile,
    date: NaiveDate,
) -> Result<Snapshot, Error> {
    let mut daily_task = activity_days(tx, &profile, date, 1)?
        .pop()
        .ok_or(Error::Invalid)?;
    // Only today's live feedback considers the current goal. History keeps the logged flag.
    let activity = &mut daily_task.activity;
    activity.is_overtime_burst |= u64::from(activity.quizzes_count) * 2
        >= u64::from(daily_task.daily_goal_quizzes) * 3
        || (activity.quizzes_count > daily_task.daily_goal_quizzes
            && activity.cards_reviewed_count > daily_task.daily_goal_cards);
    Ok(Snapshot {
        profile,
        daily_task,
    })
}

impl Catalog {
    pub fn activity_history(
        &self,
        path: &Path,
        user: &str,
        language: Language,
        days: u32,
        now_ms: i64,
    ) -> Result<Vec<DailyTask>, PrepareError> {
        if !(1..=366).contains(&days) {
            return Err(Error::Invalid.into());
        }
        self.with_profile(path, user, Some(language), now_ms, |tx, profile, date| {
            activity_days(tx, &profile, date, days)
        })
    }

    pub fn learning_progress(
        &self,
        path: &Path,
        user: &str,
        requested: Option<Language>,
        now_ms: i64,
    ) -> Result<Snapshot, PrepareError> {
        self.ensure_exists(path, user, now_ms)?;
        self.with_profile(path, user, requested, now_ms, with_activity)
    }

    /// Viewing another language does not switch the active profile. Only a missing
    /// profile requires a write, using the same first-run defaults as a rating.
    fn with_profile<T>(
        &self,
        path: &Path,
        user: &str,
        requested: Option<Language>,
        now_ms: i64,
        read: impl Fn(&Transaction<'_>, Profile, NaiveDate) -> Result<T, Error>,
    ) -> Result<T, PrepareError> {
        if user.trim().is_empty() {
            return Err(Error::Invalid.into());
        }
        let date = DateTime::from_timestamp_millis(now_ms)
            .ok_or(Error::Invalid)?
            .date_naive();
        let existing = self.checked_read(path, |tx| {
            if let Some(current) = active(tx, user)?
                && let Some(p) = profile(tx, user, requested.unwrap_or(current))?
            {
                return Ok(Some(read(tx, p, date)?));
            }
            Ok(None)
        })?;
        if let Some(result) = existing {
            return Ok(result);
        }
        self.checked_write(path, user, |tx| {
            // Recheck after acquiring the writer lock in case another window switched tracks.
            let language = requested.or(active(tx, user)?).unwrap_or(Language::En);
            ensure_profiles(tx, user, language.code(), &timestamp(now_ms)?)?;
            let p = profile(tx, user, language)?.ok_or(Error::Invalid)?;
            read(tx, p, date)
        })
    }
}
