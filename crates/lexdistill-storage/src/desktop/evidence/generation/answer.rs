//! Owned, frozen paper answers share one submission identity across both grading paths.
use super::*;
use crate::desktop::{
    changed,
    objective::{Attempt, Progress, attempt_id, grade},
    timestamp,
};
use rusqlite::Transaction;
mod grade;
pub use grade::BankGrade;
mod objective;
mod subjective;

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GenerationAnswer {
    task_id: String,
    paper_id: String,
    question_id: String,
    submission_id: String,
    user_answer: String,
    #[serde(default)]
    time_spent_ms: u32,
}

struct Submission<'a> {
    input: &'a GenerationAnswer,
    progress: Progress<'a>,
    item: &'a Value,
    answer: &'a str,
    id: &'a str,
}

impl Submission<'_> {
    fn receipt(&self, status: &str) -> Value {
        json!({
            "submissionId": self.input.submission_id, "questionId": self.input.question_id,
            "status": status, "persistedToDb": true
        })
    }

    fn attempt(&self, correct: bool) -> Attempt<'_> {
        Attempt {
            id: self.id,
            source: None,
            answer: self.answer,
            duration: i64::from(self.input.time_spent_ms),
            correct,
            score: f64::from(correct),
        }
    }

    // A retained answer reserves an attempt ID. Only a graded receipt has an actual attempt.
    fn replay(&self, tx: &Transaction<'_>) -> Result<Option<Value>, Error> {
        let user = self.progress.user;
        let input = self.input;
        let mut statement = tx.prepare(
            "SELECT s.attempt_id, s.time_spent_ms, a.time_spent_ms AS actual, s.status,
               s.is_correct, s.score, s.grading_error, s.grading_json,
               s.task_id=?3 AND s.paper_id=?4 AND s.question_id=?5 AND s.answer_type=?6
               AND s.user_answer=?7 AND CASE WHEN s.status='GRADED' THEN
                 a.user_id=s.user_id AND a.language=?8 AND a.question_id=s.question_id
                 AND a.tested_skill_id=?9 AND a.user_answer=s.user_answer AND a.is_correct=s.is_correct
                 AND a.score=s.score AND a.source_attempt_id IS NULL AND s.grading_error IS NULL
               ELSE s.status IN ('SUBMITTED','GRADING_FAILED') AND a.id IS NULL
                 AND s.is_correct IS NULL AND s.score IS NULL END AS matches_receipt
             FROM bank_submissions s LEFT JOIN quiz_attempts a ON a.id=?10
             WHERE s.user_id=?1 AND s.submission_id=?2"
        )?;
        let mut rows = statement.query(params![
            user,
            input.submission_id,
            input.task_id,
            input.paper_id,
            input.question_id,
            text(&self.item["answer"]["type"])?,
            self.answer,
            self.progress.language.code(),
            text(&self.item["skillIds"][0])?,
            self.id
        ])?;
        let Some(row) = rows.next()? else {
            if tx
                .prepare("SELECT 1 FROM quiz_attempts WHERE id=?")?
                .exists([self.id])?
            {
                return Err(Error::Stale);
            }
            return Ok(None);
        };
        if row.get::<_, Option<bool>>("matches_receipt")? != Some(true) {
            return Err(Error::Stale);
        }
        let duration: u32 = row.get("time_spent_ms")?;
        let actual: Option<u32> = row.get("actual")?;
        if let Some(link) = row.get::<_, Option<String>>("attempt_id")? {
            if link != self.id
                || actual.is_some_and(|ms| ms != duration)
                || input.time_spent_ms != duration
            {
                return Err(Error::Stale);
            }
        } else {
            // Old receipts lack a link. The saved quiz time, when present, takes precedence.
            let elapsed = actual.unwrap_or(input.time_spent_ms);
            if input.time_spent_ms != elapsed && input.time_spent_ms != duration {
                return Err(Error::Stale);
            }
            changed(tx.execute(
                "UPDATE bank_submissions SET attempt_id=?,time_spent_ms=?,updated_at=?
                 WHERE user_id=? AND submission_id=? AND attempt_id IS NULL",
                params![
                    self.id,
                    elapsed,
                    self.progress.now,
                    user,
                    input.submission_id
                ],
            )?)?;
        }
        let status: String = row.get("status")?;
        let mut receipt = self.receipt(&status);
        if status == "GRADED" {
            receipt["isCorrect"] = json!(row.get::<_, bool>("is_correct")?);
            let score: f64 = row.get("score")?;
            receipt["score"] = if score == 0.0 || score == 1.0 {
                json!(score as u8)
            } else {
                json!(score)
            };
            if let Some(raw) = row.get::<_, Option<String>>("grading_json")? {
                receipt["grading"] = serde_json::from_str(&raw).map_err(|_| Error::Invalid)?;
            }
        } else if status == "GRADING_FAILED"
            && let Some(code) = row.get::<_, Option<String>>("grading_error")?
        {
            receipt["gradingError"] = json!(code);
        }
        Ok(Some(receipt))
    }

    fn insert(&self, tx: &Transaction<'_>, result: Option<bool>) -> Result<(), Error> {
        let input = self.input;
        let status = if result.is_some() {
            "GRADED"
        } else {
            "SUBMITTED"
        };
        changed(tx.execute(
            "INSERT INTO bank_submissions(user_id,submission_id,task_id,paper_id,question_id,answer_type,
             user_answer,status,is_correct,score,created_at,updated_at,time_spent_ms,attempt_id)
             VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?9,?10,?10,?11,?12)",
            params![
                self.progress.user, input.submission_id, input.task_id, input.paper_id, input.question_id,
                text(&self.item["answer"]["type"])?, self.answer, status, result, self.progress.now,
                input.time_spent_ms, self.id
            ],
        )?)
    }
}

impl Catalog {
    pub fn submit_generation_objective(
        &self,
        path: &Path,
        user: &str,
        lang: Language,
        input: GenerationAnswer,
        ms: i64,
    ) -> Result<Value, PrepareError> {
        self.submit_answer(path, user, lang, input, ms, objective::submit)
    }

    pub fn submit_generation_subjective(
        &self,
        path: &Path,
        user: &str,
        lang: Language,
        input: GenerationAnswer,
        ms: i64,
    ) -> Result<Value, PrepareError> {
        self.submit_answer(path, user, lang, input, ms, |tx, submission| {
            let result = subjective::submit(tx, submission)?;
            self.evidence.validate("bankSubjectiveResult", &result)?;
            Ok(result)
        })
    }

    fn submit_answer(
        &self,
        path: &Path,
        user: &str,
        lang: Language,
        input: GenerationAnswer,
        ms: i64,
        submit: impl FnOnce(&Transaction<'_>, &Submission<'_>) -> Result<Value, Error>,
    ) -> Result<Value, PrepareError> {
        let answer = input
            .user_answer
            .trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}');
        check(
            valid_id(&input.question_id)
                && valid_id(&input.submission_id)
                && !answer.is_empty()
                && answer.encode_utf16().count() <= 10000
                && input.time_spent_ms <= 3600000,
        )?;
        let now = timestamp(ms)?;
        let day = DateTime::from_timestamp_millis(ms)
            .ok_or(Error::Invalid)?
            .date_naive();
        let id = attempt_id(user, &input.submission_id);
        self.checked_write(path, user, |tx| {
            let history = History {
                db: tx,
                rules: &self.evidence,
                user,
                lang,
                now: ms,
            };
            let item = history.answer_item(&input.task_id, &input.paper_id, &input.question_id)?;
            let submission = Submission {
                input: &input,
                progress: Progress {
                    user,
                    language: lang,
                    day,
                    now: &now,
                },
                item: &item,
                answer,
                id: &id,
            };
            submit(tx, &submission)
        })
    }
}
