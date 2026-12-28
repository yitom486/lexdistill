//! Shared objective grading and transactional practice history.
use super::{Error, activity, cards::Language, changed, normalized, skills};
use chrono::NaiveDate;
use rusqlite::{Transaction, params};
use serde_json::{Value, json};

pub(super) fn field<'a>(value: &'a Value, key: &str) -> Result<&'a str, Error> {
    value[key]
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .ok_or(Error::Invalid)
}

pub(super) fn grade(q: &Value, lang: Language, raw: &str) -> Result<bool, Error> {
    let kind = field(q, "type")?;
    let choice = kind == "MULTIPLE_CHOICE";
    let norm = |s: &str| normalized(s, lang == Language::En && !choice);
    let answer = norm(raw);
    let key = norm(field(q, "correctAnswer")?);
    if answer.is_empty() || key.is_empty() || raw.encode_utf16().count() > 10000 {
        return Err(Error::Invalid);
    }
    if choice {
        let options = q["options"].as_array().ok_or(Error::Invalid)?;
        if !(2..=26).contains(&options.len()) {
            return Err(Error::Invalid);
        }
        let texts = options
            .iter()
            .map(|o| {
                o.as_str()
                    .or_else(|| o["text"].as_str())
                    .map(norm)
                    .filter(|v| !v.is_empty())
                    .ok_or(Error::Invalid)
            })
            .collect::<Result<Vec<_>, _>>()?;
        let by_key = |v: &str| {
            options.iter().enumerate().find_map(|(i, option)| {
                let matches = if let Some(k) = option["key"].as_str() {
                    k == v
                } else {
                    option.is_string() && v.as_bytes() == [b'A' + i as u8]
                };
                matches.then(|| &texts[i])
            })
        };
        // Stored keys resolve as text first. UI selections resolve as option keys first.
        let expected = texts
            .iter()
            .find(|v| **v == key)
            .or_else(|| by_key(&key))
            .ok_or(Error::Invalid)?;
        return Ok(by_key(&answer).unwrap_or(&answer) == expected);
    }
    Ok(answer == key
        || (matches!(kind, "FILL_IN_BLANK" | "LISTENING_DICTATION")
            && q["acceptableVariants"].as_array().is_some_and(|variants| {
                variants
                    .iter()
                    .any(|v| v.as_str().is_some_and(|v| norm(v) == answer))
            })))
}

pub(super) fn attempt_id(user: &str, submission: &str) -> String {
    format!("att_{}:{user}:{submission}", user.encode_utf16().count())
}

pub(super) struct Attempt<'a> {
    pub id: &'a str,
    pub source: Option<&'a str>,
    pub answer: &'a str,
    pub duration: i64,
    pub correct: bool,
    pub score: f64,
}

pub(super) struct Progress<'a> {
    pub user: &'a str,
    pub language: Language,
    pub day: NaiveDate,
    pub now: &'a str,
}

impl Progress<'_> {
    pub fn record_attempt(
        &self,
        tx: &Transaction<'_>,
        question: &str,
        skill: &str,
        attempt: &Attempt<'_>,
    ) -> Result<(), Error> {
        let user = self.user;
        let lang = self.language.code();
        let Attempt {
            id,
            source,
            answer,
            duration,
            correct,
            score,
        } = attempt;
        changed(tx.execute("INSERT INTO quiz_attempts(id,source_attempt_id,user_id,language,question_id,user_answer,
             is_correct,score,time_spent_ms,tested_skill_id,created_at)
             VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)",
             params![id,source,user,lang,question,answer,correct,score,duration,skill,self.now])?)?;
        activity::record(
            tx,
            user,
            lang,
            self.day,
            self.now,
            activity::Kind::Quizzes,
            None,
        )
    }

    pub fn record_mistake(
        &self,
        tx: &Transaction<'_>,
        q: &Value,
        answer: &str,
        grading: &Value,
    ) -> Result<(), Error> {
        let user = self.user;
        let lang = self.language.code();
        let question = field(q, "id")?;
        let id = format!("mst_{:032x}", fastrand::u128(..));
        changed(tx.execute(
            "INSERT INTO mistakes(id,user_id,language,question_id,question,last_user_submission,
                last_grading,recorded_at,retry_count,consecutive_correct,is_resolved)
                VALUES(?1,?2,?3,?4,?5,?6,?7,?8,0,0,0)",
            params![
                id,
                user,
                lang,
                question,
                q.to_string(),
                answer,
                grading.to_string(),
                self.now
            ],
        )?)
    }

    pub fn record(
        &self,
        tx: &Transaction<'_>,
        q: &Value,
        attempt: Attempt<'_>,
    ) -> Result<(), Error> {
        let user = self.user;
        let skill = field(q, "testedSkillId")?;
        let question = field(q, "id")?;
        self.record_attempt(tx, question, skill, &attempt)?;
        let Attempt {
            correct, answer, ..
        } = attempt;
        skills::record_practice(tx, user, self.language, skill, correct, self.now)?;
        if !correct {
            let grading = json!({"questionId":question,"isCorrect":false,"score":0,
                "correctAnswer":q["correctAnswer"],"userSubmission":answer,
                "explanation":q["explanation"],"mistakeRecorded":true});
            self.record_mistake(tx, q, answer, &grading)?;
        }
        Ok(())
    }
}
