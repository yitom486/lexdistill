//! Standalone quizzes and dictation use the same submission identity as the Gateway.
use super::{
    Catalog, DateTime, Deserialize, Error, Language, Path, PrepareError, params, questions,
    timestamp,
};
use crate::desktop::objective::{Attempt, Progress, attempt_id, grade};
use rusqlite::{OptionalExtension, Transaction};
use serde_json::{Value, json};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct QuizSubmission {
    submission_id: String,
    question_id: String,
    user_answer: String,
    time_spent_ms: i64,
}

fn question(tx: &Transaction<'_>, user: &str, lang: Language, id: &str) -> Result<Value, Error> {
    let mut query = tx.prepare(
        "SELECT * FROM quiz_questions WHERE id=? AND user_id IN (?,'default_user') AND language=?",
    )?;
    let mut rows = query.query(params![id, user, lang.code()])?;
    let r = rows.next()?.ok_or(Error::Stale)?;
    let skill: String = r.get("tested_skill_id")?;
    if skill.trim().is_empty() || questions::language(&skill) != lang {
        return Err(Error::Invalid);
    }
    let kind: String = r.get("type")?;
    let kind = match kind.as_str() {
        "DICTATION" | "LISTENING_DICTATION" => "LISTENING_DICTATION",
        other => questions::ui_type(other).ok_or(Error::Invalid)?,
    };
    let mut q = json!({
        "id":id, "type":kind, "prompt":"自适应客观题", "content":r.get::<_,String>("content")?,
        "correctAnswer":r.get::<_,String>("correct_answer")?, "explanation":r.get::<_,String>("explanation")?,
        "testedSkillId":skill, "difficultyTier":3
    });
    if kind == "MULTIPLE_CHOICE" {
        q["options"] = questions::parse(r.get("options")?)?.ok_or(Error::Invalid)?;
    }
    if let Some(extra) = questions::parse::<Value>(r.get("extras_json")?)? {
        q["acceptableVariants"] = extra["acceptableVariants"].clone();
    }
    Ok(q)
}

impl Catalog {
    pub fn submit_quiz_answer(
        &self,
        path: &Path,
        user: &str,
        lang: Language,
        input: QuizSubmission,
        ms: i64,
    ) -> Result<Value, PrepareError> {
        let answer = input
            .user_answer
            .trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}');
        if input.question_id.trim().is_empty()
            || input.submission_id.trim().is_empty()
            || input.submission_id.encode_utf16().count() > 120
            || answer.is_empty()
            || answer.encode_utf16().count() > 10000
            || !(0..=9_007_199_254_740_991).contains(&input.time_spent_ms)
        {
            return Err(Error::Invalid.into());
        }
        let now = timestamp(ms)?;
        let day = DateTime::from_timestamp_millis(ms)
            .ok_or(Error::Invalid)?
            .date_naive();
        let id = attempt_id(user, &input.submission_id);
        self.checked_write(path, user, |tx| {
            // A validated bank question or a reserved paper submission cannot be
            // graded or replayed through the independent question pool.
            if tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM bank_questions WHERE id=? AND status='VALIDATED')
                  OR EXISTS(SELECT 1 FROM bank_submissions WHERE attempt_id=? OR (user_id=? AND submission_id=?))",
                params![input.question_id, id, user, input.submission_id], |r| r.get::<_,bool>(0),
            )? {
                return Err(Error::Stale);
            }
            let mut q = question(tx, user, lang, &input.question_id)?;
            let correct = grade(&q, lang, answer)?;
            let score = u8::from(correct);
            // A lost receipt may be retried later. Preserve the original timing.
            let existing = tx.query_row(
                "SELECT user_id=? AND language=? AND question_id=? AND user_answer=? AND tested_skill_id=?
                  AND is_correct=? AND score=? AND source_attempt_id IS NULL
                 FROM quiz_attempts WHERE id=?",
                params![user,lang.code(),input.question_id,answer,q["testedSkillId"].as_str(),correct,score,id],
                |r|r.get::<_,bool>(0),
            ).optional()?;
            match existing {
                Some(false) => return Err(Error::Stale),
                Some(true) => (),
                None => {
                    let fields = q.as_object_mut().ok_or(Error::Invalid)?;
                    fields.shift_remove("options");
                    fields.shift_remove("acceptableVariants");
                    Progress { user, language:lang, day, now:&now }.record(tx,&q, Attempt {
                        id:&id,source:None,answer,duration:input.time_spent_ms,correct,score:f64::from(score)
                    })?;
                }
            }
            Ok(json!({
                "submissionId":input.submission_id, "questionId":input.question_id, "isCorrect":correct,
                "score":score, "correctAnswer":q["correctAnswer"],"explanation":q["explanation"],"persistedToDb":true
            }))
        })
    }
}
