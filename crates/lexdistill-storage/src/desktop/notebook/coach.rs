//! Coach tools use full question and grading snapshots. The ordinary notebook
//! keeps its compact projection and checks answers independently.
use super::{
    Catalog, DateTime, Deserialize, Error, Language, Path, PrepareError, Serialize, activity,
    changed, params, questions, timestamp,
};
use crate::desktop::{
    evidence,
    objective::{Attempt, Progress, field},
    progress::active,
    skills,
};
use rusqlite::{OptionalExtension, Transaction};
use serde_json::{Value, json};

#[derive(Deserialize, Serialize)]
#[serde(
    tag = "action",
    rename_all = "snake_case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum CoachEvent {
    RecordMistake {
        question: Value,
        grading: Value,
        user_answer: String,
    },
    UpsertSkill {
        skill_id: String,
        skill_name: Option<String>,
        is_correct: bool,
    },
    RecordQuizAttempt {
        question_id: String,
        tested_skill_id: String,
        user_answer: String,
        is_correct: bool,
        score: f64,
    },
}

fn track(tx: &Transaction<'_>, user: &str) -> Result<Language, Error> {
    Ok(active(tx, user)?.unwrap_or(Language::En))
}

fn checked_id(id: &str) -> Result<(), Error> {
    if id.trim().is_empty() || id.encode_utf16().count() > 512 {
        return Err(Error::Invalid);
    }
    Ok(())
}

// Some coach questions are generated in the conversation. If an id already
// belongs to a stored question it must match its owner, track and skill.
fn check_source(
    tx: &Transaction<'_>,
    user: &str,
    lang: Language,
    id: &str,
    skill: &str,
) -> Result<(), PrepareError> {
    checked_id(id)?;
    checked_id(skill)?;
    if tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM bank_questions WHERE id=?1 AND status='VALIDATED')",
        [id],
        |r| r.get::<_, bool>(0),
    )? {
        return Err(PrepareError::BankAnswer);
    }
    let matches = tx
        .query_row(
            "SELECT user_id IN (?1,'default_user') AND language=?2 AND tested_skill_id=?3
        FROM quiz_questions WHERE id=?4",
            params![user, lang.code(), skill, id],
            |r| r.get::<_, bool>(0),
        )
        .optional()?;
    if matches == Some(false) {
        return Err(Error::NotFound.into());
    }
    Ok(())
}

impl Catalog {
    pub(in crate::desktop) fn coach_mistakes(
        &self,
        path: &Path,
        user: &str,
        requested: Option<Language>,
        resolved: Option<bool>,
        limit: u8,
    ) -> Result<Value, PrepareError> {
        if !(1..=50).contains(&limit) {
            return Err(Error::Invalid.into());
        }
        self.checked_read(path, |tx| {
            let language = match requested {
                Some(lang) => lang,
                None => track(tx, user)?,
            };
            let mut stmt = tx.prepare(
                "SELECT id,question_id,question,last_user_submission,last_grading,recorded_at,
                        last_retried_at,retry_count,consecutive_correct,is_resolved
                 FROM mistakes
                 WHERE user_id=?1 AND language=?2 AND (?3 IS NULL OR is_resolved=?3)
                 LIMIT ?4",
            )?;
            let mut rows = stmt.query(params![user, language.code(), resolved, limit])?;
            let mut items = Vec::new();
            let mut size = 0;
            while let Some(r) = rows.next()? {
                let question: String = r.get(2)?;
                let grade: String = r.get(4)?;
                let answer: String = r.get(3)?;
                size += question.len() + grade.len() + answer.len();
                if size > 2 * 1024 * 1024 {
                    return Err(Error::Invalid.into());
                }
                let mut item = json!({
                    "id":r.get::<_,String>(0)?,"userId":user,"questionId":r.get::<_,String>(1)?,
                    "question":self.evidence.parse("coachQuestion",question)?,
                    "lastUserSubmission":answer,"lastGrading":self.evidence.parse("grade",grade)?,
                    "recordedAt":r.get::<_,String>(5)?,"retryCount":r.get::<_,u32>(7)?,
                    "consecutiveCorrect":r.get::<_,u32>(8)?,"isResolved":r.get::<_,bool>(9)?
                });
                if let Some(at) = r.get::<_, Option<String>>(6)? {
                    item["lastRetriedAt"] = json!(at);
                }
                if item["question"]["id"] != item["questionId"]
                    || item["lastGrading"]["questionId"] != item["questionId"]
                    || item["lastGrading"]["userSubmission"] != item["lastUserSubmission"]
                {
                    return Err(Error::Invalid.into());
                }
                items.push(item);
            }
            Ok(
                json!({"operation":"studyMistakes","userId":user,"language":language,"resolved":resolved,"limit":limit,"items":items}),
            )
        })
    }

    pub(in crate::desktop) fn coach_resolve(
        &self,
        path: &Path,
        user: &str,
        id: &str,
        ms: i64,
    ) -> Result<Value, PrepareError> {
        checked_id(id)?;
        self.checked_write(path, user, |tx| {
            let lang = track(tx, user)?.code();
            let (done, streak) = tx
                .query_row(
                    "SELECT is_resolved,consecutive_correct FROM mistakes
                WHERE user_id=?1 AND language=?2 AND id=?3",
                    params![user, lang, id],
                    |r| Ok((r.get::<_, bool>(0)?, r.get::<_, u32>(1)?)),
                )
                .optional()?
                .ok_or(Error::NotFound)?;
            if !done {
                let iso = timestamp(ms)?;
                let day = DateTime::from_timestamp_millis(ms)
                    .ok_or(Error::Invalid)?
                    .date_naive();
                let next = streak.checked_add(1).ok_or(Error::Invalid)?.max(2);
                changed(tx.execute(
                    "UPDATE mistakes SET is_resolved=1,consecutive_correct=?1,last_retried_at=?2
                    WHERE id=?3 AND user_id=?4 AND language=?5 AND is_resolved=0",
                    params![next, iso, id, user, lang],
                )?)?;
                activity::record(tx, user, lang, day, &iso, activity::Kind::Resolved, None)?;
            }
            Ok(json!({"operation":"studyResolve","userId":user,"mistakeId":id,"resolved":true}))
        })
    }

    pub(in crate::desktop) fn coach_record(
        &self,
        path: &Path,
        user: &str,
        key: &str,
        event: &CoachEvent,
        ms: i64,
    ) -> Result<Value, PrepareError> {
        if key.trim().is_empty() || key.len() > 128 {
            return Err(Error::Invalid.into());
        }
        let hash = evidence::hash(event)?;
        let iso = timestamp(ms)?;
        let day = DateTime::from_timestamp_millis(ms)
            .ok_or(Error::Invalid)?
            .date_naive();
        let action = match event {
            CoachEvent::RecordMistake { .. } => "record_mistake",
            CoachEvent::UpsertSkill { .. } => "upsert_skill",
            CoachEvent::RecordQuizAttempt { .. } => "record_quiz_attempt",
        };
        let receipt =
            json!({"operation":"studyRecord","userId":user,"requestId":key,"action":action});
        self.checked_transaction(path, user, |tx| {
            let saved = tx
                .query_row(
                    "SELECT event_hash FROM coach_progress_receipts
                 WHERE user_id=? AND request_id=?",
                    params![user, key],
                    |r| r.get::<_, String>(0),
                )
                .optional()?;
            if let Some(previous) = saved {
                return if previous == hash {
                    Ok(receipt)
                } else {
                    Err(Error::Stale.into())
                };
            }
            self.apply_event(tx, user, event, day, &iso)?;
            changed(tx.execute(
                "INSERT INTO coach_progress_receipts(user_id,request_id,event_hash,created_at)
                 VALUES(?1,?2,?3,?4)",
                params![user, key, hash, iso],
            )?)?;
            Ok(receipt)
        })
    }

    fn apply_event(
        &self,
        tx: &Transaction<'_>,
        user: &str,
        event: &CoachEvent,
        day: chrono::NaiveDate,
        now: &str,
    ) -> Result<(), PrepareError> {
        let progress = |language| Progress {
            user,
            language,
            day,
            now,
        };
        match event {
            CoachEvent::UpsertSkill {
                skill_id,
                skill_name,
                is_correct,
            } => {
                checked_id(skill_id)?;
                let name = skill_name.as_deref().filter(|s| !s.trim().is_empty());
                skills::record_coach(
                    tx,
                    user,
                    questions::language(skill_id),
                    skill_id,
                    name,
                    *is_correct,
                    now,
                )?;
            }
            CoachEvent::RecordMistake {
                question,
                grading,
                user_answer,
            } => {
                self.evidence.validate("coachQuestion", question)?;
                self.evidence.validate("grade", grading)?;
                let id = field(question, "id")?;
                let skill = field(question, "testedSkillId")?;
                let lang = track(tx, user)?;
                if grading["questionId"] != id
                    || grading["isCorrect"] != false
                    || grading["userSubmission"] != *user_answer
                    || user_answer.encode_utf16().count() > 10000
                    || questions::language(skill) != lang
                {
                    return Err(Error::Invalid.into());
                }
                check_source(tx, user, lang, id, skill)?;
                progress(lang).record_mistake(tx, question, user_answer, grading)?;
            }
            CoachEvent::RecordQuizAttempt {
                question_id,
                tested_skill_id,
                user_answer,
                is_correct,
                score,
            } => {
                let lang = questions::language(tested_skill_id);
                check_source(tx, user, lang, question_id, tested_skill_id)?;
                if !(0.0..=100.0).contains(score) || user_answer.encode_utf16().count() > 10000 {
                    return Err(Error::Invalid.into());
                }
                // The other two events independently own skills and mistakes.
                progress(lang).record_attempt(
                    tx,
                    question_id,
                    tested_skill_id,
                    &Attempt {
                        id: &format!("att_{:032x}", fastrand::u128(..)),
                        source: None,
                        answer: user_answer,
                        duration: 0,
                        correct: *is_correct,
                        score: *score,
                    },
                )?;
            }
        }
        Ok(())
    }
}
