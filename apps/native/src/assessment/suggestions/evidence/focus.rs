//! Display only the fields in the frozen, local consent preview.
use super::{Position, Score, Task, skill};
use lexdistill_runtime::assessment;
use lexdistill_storage::desktop::{
    cards::Language,
    evidence::{QuestionPreview, QuestionSource},
};
use serde_json::Value;
use std::path::Path;

pub fn preview(path: &Path, lang: Language, target: &Position) -> Result<QuestionPreview, String> {
    assessment::preview(
        path,
        lang,
        QuestionSource::Focus {
            paper_id: target.paper_id.clone(),
            ordinal: target.ordinal,
        },
    )
}

const SCORES: [(&str, &str); 6] = [
    ("independent", "独立首答"),
    ("recent", "最近一组"),
    ("earlier", "早前一组"),
    ("corrected", "首错后重做"),
    ("retained", "首对后复测"),
    ("transfer", "换材料验证"),
];

fn score(profile: &Value, key: &str) -> Option<String> {
    if profile[key].is_null() {
        return Some("暂无记录".into());
    }
    let score: Score = serde_json::from_value(profile[key].clone()).ok()?;
    (score.correct <= score.total).then(|| score.label())
}

fn priority(profile: &Value) -> Option<(&'static str, &'static str)> {
    SCORES.into_iter().find(|(key, _)| {
        profile["priority"] == *key && profile[*key]["total"].as_u64().is_some_and(|n| n > 0)
    })
}

pub struct Summary {
    pub heading: String,
    pub emphasis: String,
    pub scores: Vec<String>,
}

pub fn summary(data: &Value) -> Option<Summary> {
    let slot = &data["slots"][0];
    let profile = &data["profile"];
    let name = skill(slot["skillId"].as_str()?);
    let task = Task {
        kind: profile["kind"].as_str()?.into(),
        question: slot["type"].as_str()?.into(),
        level: slot["level"].as_str().map(str::to_string),
    };
    let stage = super::stages::stage_name(profile["stage"].as_str()?)?;
    let (key, label) = priority(profile)?;
    let scores = SCORES
        .into_iter()
        .map(|(key, title)| Some(format!("{title}   {}", score(profile, key)?)))
        .collect::<Option<_>>()?;
    Some(Summary {
        heading: format!("{name}   ·   {}", task.label().ok()?),
        emphasis: format!(
            "{stage}   ·   本轮重点   {label}   {}",
            score(profile, key)?
        ),
        scores,
    })
}

pub fn advice(profile: &Value, guidance: &Value) -> Option<String> {
    let (key, label) = priority(profile)?;
    if guidance["basis"] != key {
        return None;
    }
    let method = guidance["method"].as_str()?;
    let next = guidance["next"].as_str()?;
    Some(format!(
        "AI 定向练习   ·   {label}   {}\n练习方法   {method}\n下一步   {next}\n新题已进入待审核列表，批准后才能组卷。",
        score(profile, key)?
    ))
}
