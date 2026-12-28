//! Independent rule grading uses exactly the same rubric as a saved practice run.
//! This request has no authority to persist a score or start a model.
use super::{Catalog, Error, Language};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashSet;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AssessmentItem {
    item_id: String,
    language: Language,
    standard_answer: String,
    user_submission: String,
}

impl Catalog {
    pub(in crate::desktop) fn assess_practice(
        &self,
        user: &str,
        items: Vec<AssessmentItem>,
    ) -> Result<Value, Error> {
        if items.is_empty() {
            return Err(Error::Invalid);
        }
        let mut seen = HashSet::new();
        let mut languages = Vec::with_capacity(items.len());
        let mut sum = 0;
        let mut correct = 0;
        let mut issues = Vec::<String>::new();
        let mut results = Vec::with_capacity(items.len());
        for item in items {
            if item.item_id.trim().is_empty() || !seen.insert(item.item_id.clone()) {
                return Err(Error::Invalid);
            }
            languages.push(item.language);
            let grade = self.rule_grade(
                &json!({"correctAnswer":item.standard_answer}),
                item.language,
                &item.user_submission,
            )?;
            sum += grade["score"].as_u64().ok_or(Error::Invalid)?;
            correct += usize::from(grade["isCorrect"] == true);
            if let Some(tag) = grade["negativeTransferTag"].as_str()
                && !issues.iter().any(|s| s == tag)
            {
                issues.push(tag.into());
            }
            results.push(json!({"itemId":item.item_id,"grading":grade}));
        }
        let total = results.len() as u64;
        Ok(
            json!({"operation":"studyAssess","userId":user,"languages":languages,
                "data":{"results":results,"summary":{"total":total,"correct":correct,
                "averageScore":(sum + total / 2) / total, "commonIssues":issues}}}),
        )
    }
}
