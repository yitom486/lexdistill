//! One read-only query per language. Skill history is independent of check-ins.
use super::{
    Error,
    cards::{Language, reader},
    catalog::{Catalog, PrepareError},
};
use lexdistill_core::skills::{self, Evidence, Practice, Status};
use rusqlite::{Connection, params};
use serde::Serialize;
use std::path::Path;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Radar {
    user_id: String,
    target_language: Language,
    all_metrics: Vec<Metric>,
    evidence: Evidence,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Metric {
    id: String,
    name: String,
    dimension: String,
    #[serde(flatten)]
    practice: Practice,
    status: Status,
    #[serde(skip_serializing_if = "Option::is_none")]
    last_practiced_at: Option<String>,
}

impl Catalog {
    pub fn skill_radar(
        &self,
        path: &Path,
        user: &str,
        language: Language,
        now: i64,
    ) -> Result<Radar, PrepareError> {
        Ok(read_in(&self.open_store(path, user, now)?, user, language)?)
    }
}

pub fn read(path: &Path, user: &str, language: Language) -> Result<Radar, Error> {
    read_in(&reader(path)?, user, language)
}

/// A bounded, local-only history for choosing the next native practice item.
/// No answer text, prompts, or learner-provided labels leave the database.
pub struct QuizOutcome {
    pub skill: String,
    pub question: String,
    pub correct: bool,
}

pub fn recent_quizzes(
    path: &Path,
    user: &str,
    lang: Language,
    now: i64,
) -> Result<Vec<QuizOutcome>, Error> {
    recent_in(&reader(path)?, user, lang, now)
}

fn window_start(now: i64) -> Result<chrono::NaiveDate, Error> {
    chrono::DateTime::from_timestamp_millis(now)
        .ok_or(Error::Invalid)?
        .date_naive()
        .checked_sub_days(chrono::Days::new(29))
        .ok_or(Error::Invalid)
}

fn recent_in(
    db: &Connection,
    user: &str,
    lang: Language,
    now: i64,
) -> Result<Vec<QuizOutcome>, Error> {
    if user.trim().is_empty() {
        return Err(Error::Invalid);
    }
    let start = window_start(now)?;
    let mut query = db.prepare(
        "SELECT a.tested_skill_id,a.question_id,a.is_correct,a.created_at
         FROM quiz_attempts a
         JOIN quiz_questions q ON q.id=a.question_id AND q.language=a.language
            AND q.user_id IN (?1,'default_user') AND q.tested_skill_id=a.tested_skill_id
         WHERE a.user_id=?1 AND a.language=?2 AND a.created_at>=?3 AND a.created_at<=?4
         ORDER BY a.created_at DESC,a.rowid DESC LIMIT 200",
    )?;
    let mut rows = query.query(params![
        user,
        lang.code(),
        start.to_string(),
        super::timestamp(now)?
    ])?;
    let mut result = Vec::new();
    while let Some(row) = rows.next()? {
        let at = chrono::DateTime::parse_from_rfc3339(&row.get::<_, String>(3)?)
            .map_err(|_| Error::Invalid)?
            .to_utc();
        if at.date_naive() < start || at.timestamp_millis() > now {
            continue;
        }
        let correct = match row.get::<_, i64>(2)? {
            0 => false,
            1 => true,
            _ => return Err(Error::Invalid),
        };
        result.push(QuizOutcome {
            skill: row.get(0)?,
            question: row.get(1)?,
            correct,
        });
    }
    Ok(result)
}

/// Counts only. A question contributes one unresolved miss if its latest
/// linked attempt in the sample is wrong, even if it was answered many times.
pub fn practice_progress(
    path: &Path,
    user: &str,
    lang: Language,
    now: i64,
) -> Result<serde_json::Value, Error> {
    let db = reader(path)?;
    let tx = db.unchecked_transaction()?;
    let outcomes = recent_in(&tx, user, lang, now)?;
    let mut seen = std::collections::HashSet::new();
    let mut unresolved = 0;
    let mut correct = 0;
    for outcome in &outcomes {
        correct += usize::from(outcome.correct);
        if seen.insert(&outcome.question) && !outcome.correct {
            unresolved += 1;
        }
    }
    let start = window_start(now)?;
    let mut stmt = tx.prepare(
        "SELECT r.status,COUNT(*) FROM practice_plan_runs r
         WHERE r.user_id=?1 AND r.language=?2 AND r.created_at>=?3 AND r.created_at<=?4
         AND NOT EXISTS (SELECT 1 FROM placement_exams p WHERE p.run_id=r.id)
         GROUP BY r.status",
    )?;
    let mut runs = serde_json::json!({"completed":0,"inProgress":0,"grading":0,"abandoned":0});
    let mut rows = stmt.query(params![
        user,
        lang.code(),
        start.to_string(),
        super::timestamp(now)?
    ])?;
    while let Some(row) = rows.next()? {
        let key = match row.get::<_, String>(0)?.as_str() {
            "COMPLETED" => "completed",
            "IN_PROGRESS" => "inProgress",
            "GRADING" => "grading",
            "ABANDONED" => "abandoned",
            _ => return Err(Error::Invalid),
        };
        runs[key] = row.get::<_, i64>(1)?.into();
    }
    Ok(serde_json::json!({"days":30,"runsStarted":runs,
        "quiz":{"attempts":outcomes.len(),"correct":correct,"distinctQuestions":seen.len(),"latestWrong":unresolved}}))
}

impl Radar {
    pub fn totals(&self) -> &Evidence {
        &self.evidence
    }

    /// Share only canonical skill keys and counts, never local names or timestamps.
    pub fn weak_skill_counts(&self) -> Result<Vec<serde_json::Value>, Error> {
        let (_, rows) = self.observed_weaknesses()?;
        rows.into_iter().map(|row| {
            let key = row["skillId"].as_str().ok_or(Error::Invalid)?;
            if key.len()>128 || !key.bytes().all(|c|c.is_ascii_alphanumeric() || b"._-".contains(&c)) {
                return Err(Error::Invalid);
            }
            Ok(serde_json::json!({"skillId": key, "attempts":row["attempts"], "correct":row["correct"]}))
        }).collect()
    }

    pub(super) fn observed_weaknesses(&self) -> Result<(u64, Vec<serde_json::Value>), Error> {
        let collator = super::evidence::collator()?;
        let prefix = format!("{}.", super::evidence::prefix(self.target_language));
        let mut candidates: Vec<_> = self
            .all_metrics
            .iter()
            .filter(|m| {
                m.status == Status::Weakness
                    && m.id.starts_with(&prefix)
                    && m.practice.total_attempts > 0
            })
            .collect();
        let accuracy = |m: &Metric| {
            f64::from(m.practice.correct_attempts) / f64::from(m.practice.total_attempts)
        };
        candidates.sort_by(|a, b| {
            accuracy(a)
                .total_cmp(&accuracy(b))
                .then(b.practice.total_attempts.cmp(&a.practice.total_attempts))
                .then_with(|| collator.compare(&a.id, &b.id))
        });
        let observed = candidates
            .into_iter()
            .take(3)
            .map(|m| {
                use serde_json::json;
                let ratio = accuracy(m);
                // JSON.stringify emits integral ratios as integers.
                let value = if ratio.fract() == 0. {
                    json!(ratio as u32)
                } else {
                    json!(ratio)
                };
                let mut row = json!({
                    "skillId": m.id, "name": m.name, "attempts": m.practice.total_attempts,
                    "correct": m.practice.correct_attempts, "accuracy": value
                });
                if let Some(last) = m.last_practiced_at.as_ref().filter(|v| !v.is_empty()) {
                    row["lastPracticedAt"] = json!(last);
                }
                row
            })
            .collect();
        Ok((self.evidence.attempts, observed))
    }

    pub(super) fn weaknesses(&self) -> impl Iterator<Item = (&str, &str, Practice)> {
        self.all_metrics
            .iter()
            .filter(|m| m.status == Status::Weakness)
            .map(|m| (m.id.as_str(), m.name.as_str(), m.practice))
    }
}

pub(super) fn read_in(db: &Connection, user: &str, language: Language) -> Result<Radar, Error> {
    if user.trim().is_empty() {
        return Err(Error::Invalid);
    }
    let prefix = match language {
        Language::Ja => "jp.",
        Language::En => "en.",
        Language::Ko => "ko.",
    };
    let mut stmt = db.prepare(
        "SELECT skill_id,name,dimension,proficiency,total_attempts,correct_attempts,
        consecutive_errors,last_practiced_at FROM skill_metrics
        WHERE user_id=?1 AND language=?2 ORDER BY skill_id",
    )?;
    let mut rows = stmt.query(params![user, language.code()])?;
    let mut all_metrics = Vec::new();
    while let Some(row) = rows.next()? {
        let id: String = row.get(0)?;
        if !id.starts_with(prefix) && ["jp.", "en.", "ko."].iter().any(|p| id.starts_with(p)) {
            continue;
        }
        let name: String = row.get(1)?;
        if id.trim().is_empty() || name.trim().is_empty() {
            return Err(Error::Invalid);
        }
        let dimension: String = row.get(2)?;
        // Preserve the Gateway's legacy dimension fallback.
        let dimension = match dimension.as_str() {
            "GRAMMAR" | "LISTENING" | "NUANCE_PRAGMATIC" | "READING" => dimension,
            _ => "VOCABULARY".into(),
        };
        let practice = Practice {
            proficiency: row.get(3)?,
            total_attempts: row.get(4)?,
            correct_attempts: row.get(5)?,
            consecutive_errors: row.get(6)?,
        };
        all_metrics.push(Metric {
            id,
            name,
            dimension,
            practice,
            status: practice.status().ok_or(Error::Invalid)?,
            last_practiced_at: row.get(7)?,
        });
    }
    // As in learner-core, unscoped legacy skills can be inspected but don't count towards accuracy.
    let evidence = skills::summarize(
        all_metrics
            .iter()
            .filter(|m| m.id.starts_with(prefix))
            .map(|m| m.practice),
    )
    .ok_or(Error::Invalid)?;
    Ok(Radar {
        user_id: user.into(),
        target_language: language,
        all_metrics,
        evidence,
    })
}

pub(super) fn record_practice(
    db: &rusqlite::Transaction<'_>,
    user: &str,
    lang: Language,
    skill: &str,
    correct: bool,
    now: &str,
) -> Result<(), Error> {
    record_metric(db, user, lang, skill, Label::Practice, now, |p| {
        p.record(correct)
    })
    .map(|_| ())
}

pub(super) fn record_coach(
    db: &rusqlite::Transaction<'_>,
    user: &str,
    lang: Language,
    skill: &str,
    name: Option<&str>,
    correct: bool,
    now: &str,
) -> Result<(), Error> {
    record_metric(db, user, lang, skill, Label::Coach(name), now, |p| {
        p.record(correct)
    })
    .map(|_| ())
}

enum Label<'a> {
    Practice,
    Coach(Option<&'a str>),
    Reading(&'a str),
}

pub(super) fn record_reading(
    db: &rusqlite::Transaction<'_>,
    user: &str,
    lang: Language,
    count: u32,
    score: u32,
    now: &str,
) -> Result<f64, Error> {
    let skill = format!("{}.reading.comprehension", super::evidence::prefix(lang));
    let name = match lang {
        Language::En => "英语篇章精读与理解",
        Language::Ja => "日语长文阅读与理解",
        Language::Ko => "韩语阅读理解（扩展预留）",
    };
    record_metric(db, user, lang, &skill, Label::Reading(name), now, |p| {
        p.reading(count, score)
    })
}

fn record_metric(
    db: &rusqlite::Transaction<'_>,
    user: &str,
    lang: Language,
    skill: &str,
    label: Label<'_>,
    now: &str,
    update: impl FnOnce(Practice) -> Option<Practice>,
) -> Result<f64, Error> {
    use rusqlite::OptionalExtension;
    let previous = db
        .query_row(
            "SELECT total_attempts,correct_attempts,consecutive_errors,proficiency
        FROM skill_metrics WHERE user_id=? AND skill_id=? AND language=?",
            params![user, skill, lang.code()],
            |r| {
                Ok(Practice {
                    total_attempts: r.get(0)?,
                    correct_attempts: r.get(1)?,
                    consecutive_errors: r.get(2)?,
                    proficiency: r.get(3)?,
                })
            },
        )
        .optional()?
        .unwrap_or_default();
    let next = update(previous).ok_or(Error::Invalid)?;
    let status = match next.status().ok_or(Error::Invalid)? {
        Status::Normal => "NORMAL",
        Status::Strength => "STRENGTH",
        Status::Weakness => "WEAKNESS",
    };
    let (name, rename, coach) = match label {
        Label::Practice => (None, false, false),
        Label::Coach(name) => (name, false, true),
        Label::Reading(name) => (Some(name), true, false),
    };
    let dimension = if coach {
        "GRAMMAR"
    } else if skill.contains(".listening") {
        "LISTENING"
    } else if skill.contains(".reading") {
        "READING"
    } else if skill.contains(".vocab") {
        "VOCABULARY"
    } else if skill.contains(".writing") {
        "NUANCE_PRAGMATIC"
    } else {
        "GRAMMAR"
    };
    super::changed(db.execute("INSERT INTO skill_metrics(user_id,skill_id,language,dimension,name,proficiency,total_attempts,
         correct_attempts,consecutive_errors,status,last_practiced_at)
         VALUES(?1,?2,?3,?4,coalesce(?11,?2),?5,?6,?7,?8,?9,?10)
         ON CONFLICT(user_id,skill_id) DO UPDATE SET name=CASE WHEN ?12 THEN excluded.name ELSE skill_metrics.name END,
         dimension=CASE WHEN ?12 THEN excluded.dimension ELSE skill_metrics.dimension END,
         proficiency=excluded.proficiency,total_attempts=excluded.total_attempts,
         correct_attempts=excluded.correct_attempts,consecutive_errors=excluded.consecutive_errors,
         status=excluded.status,last_practiced_at=excluded.last_practiced_at WHERE skill_metrics.language=excluded.language",
         params![user,skill,lang.code(),dimension,next.proficiency,next.total_attempts,next.correct_attempts,next.consecutive_errors,status,now,name,rename])?)?;
    Ok(next.proficiency)
}
