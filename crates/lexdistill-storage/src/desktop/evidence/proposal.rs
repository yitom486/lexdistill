//! Build a plan preview from the same catalog used by the browser. No template is saved.
use super::*;
use crate::desktop::skills::Radar;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Rules {
    suggested_name: String,
    weakness_limit: usize,
    quiz: Value,
    review: Value,
    translation: Value,
    vocabulary: Value,
    review_range: [u32; 2],
    mistake_range: [u32; 2],
    mistakes_per_item: std::num::NonZeroU32,
}

impl Resources {
    pub(in crate::desktop) fn practice_proposal(
        &self,
        user: &str,
        language: Language,
        radar: &Radar,
        due: u32,
        mistakes: u32,
    ) -> Result<Value, Error> {
        let rules = self
            .proposal_rules
            .get(language.code())
            .ok_or(Error::Invalid)?;
        let mut blocks = vec![];
        for (id, _, _) in radar.weaknesses().take(rules.weakness_limit) {
            let mut block = rules.quiz.clone();
            block["skillIds"] = json!([id]);
            blocks.push(block);
        }
        let count = |n: u32, [min, max]: [u32; 2]| -> Result<Value, Error> {
            check(min <= max)?;
            Ok(json!(n.clamp(min, max)))
        };
        if due > 0 {
            let mut block = rules.review.clone();
            block["count"] = count(due, rules.review_range)?;
            blocks.push(block);
        }
        if mistakes > 0 {
            let mut block = rules.translation.clone();
            block["count"] = count(
                mistakes.div_ceil(rules.mistakes_per_item.get()),
                rules.mistake_range,
            )?;
            blocks.push(block);
        }
        blocks.push(rules.vocabulary.clone());
        for (i, block) in blocks.iter_mut().enumerate() {
            block["id"] = json!(format!("blk-{}", i + 1));
        }
        let result = json!({"operation":"studyProposal","userId":user,"language":language,
                          "suggestedName":rules.suggested_name,"blocks":blocks});
        self.validate("practiceProposal", &result)?;
        Ok(result)
    }
}
