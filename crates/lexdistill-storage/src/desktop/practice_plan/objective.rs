//! The caller supplies the answer, never the key, skill, score or owner.
pub(super) use super::assembly::field as text;
use super::{
    Catalog, Error, Language, PrepareError, runs::is_placement, subjective::Previous, timestamp,
};
use crate::desktop::{changed, evidence::prefix, millis, objective::grade};
use rusqlite::{Connection, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::path::Path;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ObjectiveAnswer {
    run_id: String,
    item_id: String,
    user_answer: String,
    time_spent_ms: Option<u32>,
}

#[derive(Clone, Copy, PartialEq)]
pub(super) enum Kind {
    Objective,
    Rule,
}

pub(super) struct Submission {
    pub kind: Kind,
    pub item_id: String,
    pub user_answer: String,
    pub time_spent_ms: Option<u32>,
    pub previous: Option<Previous>,
}

pub(super) fn check_item(
    db: &Connection,
    run: &Value,
    item: &Value,
    lang: Language,
) -> Result<Kind, Error> {
    let block = run["blocks"]
        .as_array()
        .ok_or(Error::Invalid)?
        .iter()
        .find(|b| b["id"] == item["blockId"])
        .ok_or(Error::Invalid)?;
    let q = &item["question"];
    let skill = text(q, "testedSkillId")?;
    let scoped = skill.split_once('.').map(|v| v.0);
    let kind = match text(q, "type")? {
        "MULTIPLE_CHOICE" | "SENTENCE_REORDER" | "FILL_IN_BLANK" => Kind::Objective,
        "LISTENING_DICTATION" if item["gradingMode"] == "AUTO_IMMEDIATE" => {
            text(&q["dictation"], "fullJapanese")?;
            Kind::Objective
        }
        "TRANSLATION" | "LISTENING_DICTATION"
            if matches!(
                item["gradingMode"].as_str(),
                Some("AI_IMMEDIATE" | "AI_BATCH")
            ) =>
        {
            Kind::Rule
        }
        _ => return Err(Error::Invalid),
    };
    if item["gradingMode"] != block["gradingMode"]
        || scoped.is_some_and(|s| matches!(s, "en" | "ko" | "jp") && s != prefix(lang))
    {
        return Err(Error::Invalid);
    }
    // Validated bank questions require a dedicated paper submission receipt.
    if db.query_row(
        "SELECT EXISTS(SELECT 1 FROM bank_questions WHERE id=? AND status='VALIDATED')",
        [text(q, "id")?],
        |r| r.get::<_, bool>(0),
    )? {
        return Err(Error::Invalid);
    }
    Ok(kind)
}

impl Catalog {
    fn practice_grade(
        &self,
        kind: Kind,
        q: &Value,
        lang: Language,
        raw: &str,
    ) -> Result<Value, Error> {
        if kind == Kind::Rule {
            return self.rule_grade(q, lang, raw);
        }
        let correct = grade(q, lang, raw)?;
        Ok(json!({
            "isCorrect": correct,
            "score": u8::from(correct),
            "testedSkillId": q["testedSkillId"],
            "correctAnswer": q["correctAnswer"],
            "explanation": q["explanation"],
            "source": "AUTO_IMMEDIATE",
            "gradedBy": "rust"
        }))
    }

    pub(super) fn verified_grade(
        &self,
        item: &Value,
        attempt: &Value,
        lang: Language,
        kind: Kind,
    ) -> Result<(bool, u8), Error> {
        let saved = &attempt["gradingResult"];
        let expected =
            self.practice_grade(kind, &item["question"], lang, text(attempt, "userAnswer")?)?;
        let correct = expected["isCorrect"].as_bool().ok_or(Error::Invalid)?;
        let score = expected["score"].as_u64().ok_or(Error::Invalid)? as u8;
        let matches = match kind {
            Kind::Rule => saved == &expected,
            Kind::Objective => {
                saved["isCorrect"] == correct
                    && saved["score"].as_f64() == Some(f64::from(score))
                    && saved["source"] == "AUTO_IMMEDIATE"
                    && saved["testedSkillId"] == expected["testedSkillId"]
                    && saved["correctAnswer"] == expected["correctAnswer"]
                    && matches!(saved["gradedBy"].as_str(), Some("rust" | "gateway"))
            }
        };
        if !matches
            || attempt["status"] != "GRADED"
            || attempt["itemId"] != item["itemId"]
            || (attempt["blockId"] != "" && attempt["blockId"] != item["blockId"])
            || attempt["submittedAt"].as_str().and_then(millis).is_none()
            || attempt["gradedAt"].as_str().and_then(millis).is_none()
        {
            return Err(Error::Invalid);
        }
        Ok((correct, score))
    }

    pub(super) fn open_practice_run(
        &self,
        db: &Connection,
        user: &str,
        lang: Language,
        id: &str,
    ) -> Result<Value, Error> {
        let run = self.frozen_run(db, user, lang, id)?;
        if run["status"] != "IN_PROGRESS"
            || run.get("completedAt").is_some()
            || is_placement(db, id)?
        {
            return Err(Error::Stale);
        }
        self.validate_blocks(&run)?;
        Ok(run)
    }

    pub fn submit_placement_answer(
        &self,
        path: &Path,
        user: &str,
        lang: Language,
        request: ObjectiveAnswer,
        ms: i64,
    ) -> Result<Value, PrepareError> {
        let now = timestamp(ms)?;
        self.checked_write(path, user, |db| {
            let run = self.open_exam_run(db, user, lang, &request.run_id)?;
            self.record_objective(db, &run, lang, request, &now)
        })
    }

    pub fn submit_practice_objective(
        &self,
        path: &Path,
        user: &str,
        lang: Language,
        request: ObjectiveAnswer,
        ms: i64,
    ) -> Result<Value, PrepareError> {
        let now = timestamp(ms)?;
        self.checked_write(path, user, |db| {
            let run = self.open_practice_run(db, user, lang, &request.run_id)?;
            self.record_objective(db, &run, lang, request, &now)
        })
    }

    fn record_objective(
        &self,
        db: &Connection,
        run: &Value,
        lang: Language,
        request: ObjectiveAnswer,
        now: &str,
    ) -> Result<Value, Error> {
        self.save_graded(
            db,
            run,
            lang,
            Submission {
                kind: Kind::Objective,
                item_id: request.item_id,
                user_answer: request.user_answer,
                time_spent_ms: request.time_spent_ms,
                previous: None,
            },
            now,
        )
    }

    pub(super) fn save_graded(
        &self,
        db: &Connection,
        run: &Value,
        lang: Language,
        submission: Submission,
        now: &str,
    ) -> Result<Value, Error> {
        let Submission {
            kind,
            item_id,
            user_answer,
            time_spent_ms,
            previous: observed,
        } = submission;
        let run_id = text(run, "id")?;
        let item = self
            .run_items(db, text(run, "userId")?, lang, run_id, Some(&item_id))?
            .pop()
            .ok_or(Error::Stale)?;
        if check_item(db, run, &item, lang)? != kind {
            return Err(Error::Invalid);
        }
        let score = self.practice_grade(kind, &item["question"], lang, &user_answer)?;
        let latest = || -> Result<Option<Value>, Error> {
            Ok(self.latest_attempts(db, run_id, Some(&item_id))?.pop())
        };
        let block = text(&item, "blockId")?;
        if let Some(previous) = latest()? {
            if observed.as_ref().is_some_and(|p| previous["id"] != p.id) {
                return Err(Error::Stale);
            }
            if previous["status"] == "GRADED" && previous["userAnswer"] == user_answer {
                self.verified_grade(&item, &previous, lang, kind)?;
                return Ok(previous);
            }

            // A blur save may already have stored this exact answer. Otherwise
            // only replace the draft the editor actually saw.
            let same = previous["userAnswer"] == user_answer;
            let current = observed
                .as_ref()
                .is_some_and(|p| previous["userAnswer"].as_str() == p.user_answer.as_deref());
            let writable = match previous["status"].as_str() {
                Some("DRAFT" | "PENDING") => {
                    previous.get("submittedAt").is_none()
                        && (same
                            || current
                            || (observed.is_none() && previous.get("userAnswer").is_none()))
                }
                Some("SUBMITTED") => {
                    kind == Kind::Rule
                        && same
                        && current
                        && previous["submittedAt"].as_str().and_then(millis).is_some()
                }
                _ => false,
            };
            if !writable
                || (previous["blockId"] != "" && previous["blockId"] != block)
                || previous.get("gradedAt").is_some()
                || previous.get("gradingResult").is_some()
            {
                return Err(Error::Stale);
            }
            changed(db.execute(
                "UPDATE practice_item_attempts SET block_id=?2,status='GRADED',user_answer=?3,
                     grading_result_json=?4,time_spent_ms=coalesce(?5,time_spent_ms),
                     submitted_at=coalesce(submitted_at,?6),graded_at=?6
                     WHERE id=?1 AND status IN ('PENDING','DRAFT','SUBMITTED')",
                params![
                    text(&previous, "id")?,
                    block,
                    user_answer,
                    score.to_string(),
                    time_spent_ms,
                    now
                ],
            )?)?;
        } else {
            if observed.is_some() {
                return Err(Error::Stale);
            }
            let id = format!("patt_{:032x}", fastrand::u128(..));
            changed(db.execute(
                "INSERT INTO practice_item_attempts(
                    id,run_id,block_id,item_id,status,user_answer,grading_result_json,
                    time_spent_ms,submitted_at,graded_at,attempt_no,submission_kind)
                    VALUES (?1,?2,?3,?4,'GRADED',?5,?6,?7,?8,?8,1,'INDEPENDENT')",
                params![
                    id,
                    run_id,
                    block,
                    item_id,
                    user_answer,
                    score.to_string(),
                    time_spent_ms,
                    now
                ],
            )?)?;
        }
        let saved = latest()?.ok_or(Error::Invalid)?;
        if saved["userAnswer"] != user_answer || saved["gradingResult"] != score {
            return Err(Error::Invalid);
        }
        self.verified_grade(&item, &saved, lang, kind)?;
        Ok(saved)
    }
}
