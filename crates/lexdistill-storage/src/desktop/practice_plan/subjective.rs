//! Match LearningAssessTool's default rule mode. No model or client-supplied grade.
use super::{
    Catalog, Error, Language, PrepareError,
    objective::{Kind, Submission, text},
    timestamp,
};
use crate::desktop::vocabulary_card::trimmed;
use serde::Deserialize;
use serde_json::{Value, json};
use std::{collections::HashSet, path::Path};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SubjectiveAnswers {
    run_id: String,
    items: Vec<Answer>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Answer {
    item_id: String,
    user_answer: String,
    previous: Option<Previous>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Previous {
    pub id: String,
    pub user_answer: Option<String>,
}

impl Catalog {
    pub(super) fn rule_grade(&self, q: &Value, lang: Language, raw: &str) -> Result<Value, Error> {
        let answer = trimmed(raw);
        let key = trimmed(text(q, "correctAnswer")?);
        if answer.is_empty() || key.is_empty() || raw.encode_utf16().count() > 10000 {
            return Err(Error::Invalid);
        }
        let (rule, score) = if answer == key {
            ("exact", 100u8)
        } else if lang == Language::Ja && answer.contains('で') && key.contains('に') {
            ("de", 55)
        } else if lang == Language::Ja && answer.contains('に') && key.contains('で') {
            ("ni", 60)
        } else {
            // String.length in the original rule counts UTF-16 code units.
            let ratio = answer.encode_utf16().count() as f64 / key.encode_utf16().count() as f64;
            ("general", (ratio * 80.).round().clamp(50., 90.) as u8)
        };
        let feedback = &self.evidence.practice_rule_feedback;
        let mut grade = feedback["general"].clone();
        grade
            .as_object_mut()
            .ok_or(Error::Invalid)?
            .extend(feedback[rule].as_object().ok_or(Error::Invalid)?.clone());
        grade["score"] = json!(score);
        grade["isCorrect"] = json!(score >= 80);
        grade["mistakeDetected"] = json!(score < 80);
        grade["accuracyRate"] = if score == 100 {
            json!(1)
        } else {
            json!(f64::from(score) / 100.)
        };
        grade["refinementSuggestion"] = json!(key);
        grade["source"] = json!("rule");
        Ok(grade)
    }

    pub fn submit_practice_subjective(
        &self,
        path: &Path,
        user: &str,
        lang: Language,
        request: SubjectiveAnswers,
        ms: i64,
    ) -> Result<Vec<Value>, PrepareError> {
        let now = timestamp(ms)?;
        let SubjectiveAnswers { run_id, items } = request;
        self.checked_write(path, user, |db| {
            let run = self.open_practice_run(db, user, lang, &run_id)?;
            let mut seen = HashSet::new();
            if items.is_empty() || items.iter().any(|a| !seen.insert(&a.item_id)) {
                return Err(Error::Invalid);
            }
            items
                .into_iter()
                .map(|a| {
                    self.save_graded(
                        db,
                        &run,
                        lang,
                        Submission {
                            kind: Kind::Rule,
                            item_id: a.item_id,
                            user_answer: a.user_answer,
                            time_spent_ms: None,
                            previous: a.previous,
                        },
                        &now,
                    )
                })
                .collect()
        })
    }
}
