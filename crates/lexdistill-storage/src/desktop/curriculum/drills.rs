//! One request covers the skill, per-character schedule, daily counters and receipt.
use super::{Catalog, PrepareError, words::valid_word};
use crate::desktop::{Error, Schedule, activity, cards::Language, changed, timestamp};
use chrono::DateTime;
use lexdistill_core::fsrs::{self, Card, Rating};
use rusqlite::{OptionalExtension, Transaction, params};
use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "UPPERCASE")]
enum Script {
    Hiragana,
    Katakana,
    Romaji,
    Consonant,
    Vowel,
    Yvowel,
    Compound,
    Coda,
    Romanization,
}

impl Script {
    fn skill(self) -> (Language, &'static str, &'static str) {
        match self {
            Self::Hiragana | Self::Romaji => (Language::Ja, "jp.kana.hiragana", "平假名认读与听写"),
            Self::Katakana => (Language::Ja, "jp.kana.katakana", "片假名认读与听写"),
            Self::Consonant | Self::Romanization => {
                (Language::Ko, "ko.hangul.consonant", "谚文子音认读与听写")
            }
            Self::Vowel => (Language::Ko, "ko.hangul.vowel", "谚文母音认读与听写"),
            Self::Compound | Self::Coda | Self::Yvowel => {
                (Language::Ko, "ko.hangul.compound", "谚文复音与收音认读")
            }
        }
    }
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Answer {
    request_id: String,
    item_id: String,
    script_type: Script,
    is_correct: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Receipt {
    user_id: String,
    language: Language,
    answer: Answer,
    proficiency: f64,
    success: bool,
}

impl Answer {
    pub(super) fn language(&self) -> Language {
        self.script_type.skill().0
    }
}

impl Catalog {
    fn accepts(
        &self,
        tx: &Transaction<'_>,
        answer: &Answer,
        lang: Language,
        script: &str,
    ) -> Result<bool, Error> {
        let id = &answer.item_id;
        let (table, builtin) = match lang {
            Language::Ja => (
                "curriculum_kana",
                self.curriculum
                    .kana
                    .iter()
                    .find(|k| &k.id == id)
                    .map(|k| k.kind.as_str()),
            ),
            Language::Ko => (
                "curriculum_hangul",
                self.curriculum
                    .hangul
                    .iter()
                    .find(|h| &h.id == id)
                    .map(|h| h.kind.as_str()),
            ),
            Language::En => return Ok(false),
        };
        let stored: Option<String> = tx
            .query_row(
                &format!("SELECT type FROM {table} WHERE id=?1"),
                [id],
                |r| r.get(0),
            )
            .optional()?;
        let kind = if stored.is_none()
            && !tx.query_row(&format!("SELECT EXISTS(SELECT 1 FROM {table})"), [], |r| {
                r.get::<_, bool>(0)
            })? {
            builtin
        } else {
            stored.as_deref()
        };
        if let Some(kind) = kind {
            return Ok(lang == Language::Ja
                || script == kind
                || script == "ROMANIZATION"
                || (script == "COMPOUND" && matches!(kind, "YVOWEL" | "CODA")));
        }
        // Word recall uses the dictionary entry id, not the random display id.
        if lang == Language::Ko && answer.script_type != Script::Compound {
            return Ok(false);
        }
        valid_word(tx, lang, id)
    }

    pub fn record_drill(
        &self,
        path: &Path,
        user: &str,
        answer: Answer,
        now: i64,
    ) -> Result<Receipt, PrepareError> {
        if !(1..=128).contains(&answer.request_id.len())
            || !answer
                .request_id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
            || answer.item_id.trim().is_empty()
            || answer.item_id.len() > 4096
        {
            return Err(Error::Invalid.into());
        }
        let (lang, skill, name) = answer.script_type.skill();
        let script = serde_json::to_value(answer.script_type).map_err(|_| Error::Invalid)?;
        let script = script.as_str().ok_or(Error::Invalid)?;
        let proficiency = self.checked_write(path, user, |tx| {
            let saved = tx
                .query_row(
                    "SELECT item_id,script_type,is_correct,proficiency
                 FROM alphabet_practice_receipts WHERE user_id=?1 AND request_id=?2",
                    params![user, answer.request_id],
                    |row| {
                        Ok((
                            row.get::<_, String>(0)?,
                            row.get::<_, String>(1)?,
                            row.get::<_, bool>(2)?,
                            row.get::<_, f64>(3)?,
                        ))
                    },
                )
                .optional()?;
            if let Some((item, kind, correct, previous)) = saved {
                if item != answer.item_id || kind != script || correct != answer.is_correct {
                    return Err(Error::Stale);
                }
                return Ok(previous);
            }
            if !self.accepts(tx, &answer, lang, script)? {
                return Err(Error::Invalid);
            }
            let iso = timestamp(now)?;
            let date = DateTime::from_timestamp_millis(now)
                .ok_or(Error::Invalid)?
                .date_naive();
            let p = record_metric(tx, user, skill, name, &answer, &iso)?;
            if lang == Language::Ja {
                record_schedule(tx, user, &answer, script, now, &iso)?;
            }
            activity::record(
                tx,
                user,
                lang.code(),
                date,
                &iso,
                activity::Kind::Quizzes,
                None,
            )?;
            changed(tx.execute(
                "UPDATE study_activity_logs SET kana_count=kana_count+(language='ja'),
                 hangul_count=hangul_count+(language='ko')
                 WHERE user_id=?1 AND language=?2 AND activity_date=?3",
                params![user, lang.code(), date.to_string()],
            )?)?;
            changed(tx.execute(
                "INSERT INTO alphabet_practice_receipts
                 (user_id,request_id,item_id,script_type,is_correct,proficiency,created_at)
                 VALUES(?1,?2,?3,?4,?5,?6,?7)",
                params![
                    user,
                    answer.request_id,
                    answer.item_id,
                    script,
                    answer.is_correct,
                    p,
                    iso
                ],
            )?)?;
            Ok(p)
        })?;
        Ok(Receipt {
            user_id: user.into(),
            language: lang,
            answer,
            proficiency,
            success: true,
        })
    }
}

fn record_metric(
    tx: &Transaction<'_>,
    user: &str,
    skill: &str,
    name: &str,
    answer: &Answer,
    iso: &str,
) -> Result<f64, Error> {
    let (total, correct, errors): (u32, u32, u32) = tx
        .query_row(
            "SELECT total_attempts,correct_attempts,consecutive_errors
         FROM skill_metrics WHERE user_id=?1 AND skill_id=?2",
            params![user, skill],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()?
        .unwrap_or_default();
    if correct > total || errors > total - correct {
        return Err(Error::Invalid);
    }
    let total = total.checked_add(1).ok_or(Error::Invalid)?;
    let correct = correct + u32::from(answer.is_correct);
    let errors = if answer.is_correct { 0 } else { errors + 1 };
    // Match Number((correct / total).toFixed(2)), including exact half cents.
    let ratio = f64::from(correct) / f64::from(total);
    let lower = (ratio * 100.).floor();
    let p = ((lower
        + if ratio.mul_add(100., -lower) >= 0.5 {
            1.
        } else {
            0.
        })
        / 100.)
        .max(0.05);
    let status = if errors >= 2 {
        "WEAKNESS"
    } else if p >= 0.85 && total >= 5 {
        "STRENGTH"
    } else {
        "NORMAL"
    };
    changed(tx.execute("INSERT INTO skill_metrics(user_id,skill_id,language,dimension,name,proficiency,total_attempts,
        correct_attempts,consecutive_errors,status,last_practiced_at)
        VALUES(?1,?2,?3,'VOCABULARY',?4,?5,?6,?7,?8,?9,?10)
        ON CONFLICT(user_id,skill_id) DO UPDATE SET dimension=excluded.dimension,name=excluded.name,
        proficiency=excluded.proficiency,total_attempts=excluded.total_attempts,correct_attempts=excluded.correct_attempts,
        consecutive_errors=excluded.consecutive_errors,status=excluded.status,last_practiced_at=excluded.last_practiced_at
        WHERE skill_metrics.language=excluded.language",
        params![user,skill,answer.script_type.skill().0.code(),name,p,total,correct,errors,status,iso])?)?;
    Ok(p)
}

fn record_schedule(
    tx: &Transaction<'_>,
    user: &str,
    answer: &Answer,
    script: &str,
    now: i64,
    iso: &str,
) -> Result<(), Error> {
    let memory = tx
        .query_row(
            "SELECT fsrs_json,consecutive_errors FROM kana_practice_states
        WHERE user_id=?1 AND kana_id=?2 AND script_type=?3",
            params![user, answer.item_id, script],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, u32>(1)?)),
        )
        .optional()?;
    let (card, errors) = if let Some((raw, n)) = memory {
        let stored: Schedule = serde_json::from_str(&raw).map_err(|_| Error::Invalid)?;
        (stored.as_card().ok_or(Error::Invalid)?, n)
    } else {
        (Card::new(now), 0)
    };
    let rating = if answer.is_correct {
        Rating::Good
    } else {
        Rating::Again
    };
    let errors = if answer.is_correct {
        0
    } else {
        errors.checked_add(1).ok_or(Error::Invalid)?
    };
    let next = fsrs::schedule(fsrs::ID, fsrs::VERSION, card, rating, now)
        .map_err(|_| Error::Invalid)?
        .output_state;
    let data = serde_json::to_string(&Schedule::from_card(next)?).map_err(|_| Error::Invalid)?;
    changed(tx.execute("INSERT INTO kana_practice_states(user_id,kana_id,script_type,fsrs_json,consecutive_errors,updated_at)
        VALUES(?1,?2,?3,?4,?5,?6) ON CONFLICT(user_id,kana_id,script_type) DO UPDATE SET
        fsrs_json=excluded.fsrs_json,consecutive_errors=excluded.consecutive_errors,updated_at=excluded.updated_at",
        params![user,answer.item_id,script,data,errors,iso])?)
}
