use crate::{
    study::project,
    workspace::{Action, List, Route, Row},
};
use lexdistill_runtime::{OWNER, curriculum};
use lexdistill_storage::desktop::cards::Language;
use serde::Deserialize;
use serde_json::json;
use std::path::Path;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Passage {
    pub id: String,
    pub title: String,
    pub body: String,
    pub source_label: String,
    pub questions: Vec<Question>,
    pub last_attempt: Option<Attempt>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Question {
    pub prompt: String,
    pub options: Vec<Choice>,
    pub correct_answer: String,
    pub explanation: String,
}
#[derive(Deserialize)]
pub struct Choice {
    pub text: String,
    pub key: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Attempt {
    set_id: String,
    pub round: u32,
    pub score: u32,
    pub answers: Vec<String>,
}

fn passages(path: &Path, lang: Language) -> Result<Vec<Passage>, String> {
    let mut response = curriculum::reading_sets(path, Some(lang), None)?;
    if response["userId"] != OWNER || response["language"] != json!(lang) {
        return Err("篇目与档案不符。".into());
    }
    let mut items: Vec<Passage> = serde_json::from_value(response["data"].take())
        .map_err(|e| format!("篇目读取失败：{e}"))?;
    // The service also lists plain imported documents. The shelf owns those.
    items.retain(|p| !p.questions.is_empty() || p.last_attempt.is_some());
    for p in &items {
        if p.questions.is_empty()
            || p.last_attempt
                .as_ref()
                .is_some_and(|a| a.set_id != p.id || a.answers.len() != p.questions.len())
        {
            return Err("阅读题与作答记录不匹配。".into());
        }
    }
    Ok(items)
}

pub fn list(path: &Path, lang: Language) -> Result<List, String> {
    let rows = passages(path, lang)?
        .into_iter()
        .map(|p| {
            let n = p.questions.len();
            let attempted = p.last_attempt.is_some();
            let note = match p.last_attempt {
                Some(attempt) => {
                    format!("第 {} 轮   ·   答对 {} / {n}", attempt.round, attempt.score)
                }
                None => format!("{n} 道题"),
            };
            Row::new(p.title, p.source_label)
                .with_data(crate::workspace::RowData::Passage { attempted })
                .note(note)
                .action("阅读", Action::Open(Route::Passage(p.id)))
        })
        .collect();
    Ok(List::new(
        "独立作答后可查看本轮成绩和解析",
        "当前语种还没有可用篇目。",
        rows,
    ))
}

pub fn open(path: &Path, lang: Language, id: &str) -> Result<Passage, String> {
    passages(path, lang)?
        .into_iter()
        .find(|p| p.id == id)
        .ok_or_else(|| "文章已变化，请返回列表。".into())
}

pub struct Submission {
    id: String,
    round: u32,
    answers: Vec<String>,
}
impl Passage {
    pub fn submission(&self, answers: &[String]) -> Result<Submission, String> {
        if self.questions.len() != answers.len()
            || self
                .questions
                .iter()
                .zip(answers)
                .any(|(q, a)| !q.options.iter().any(|opt| &opt.key == a))
        {
            return Err("请完成全部题目再提交。".into());
        }
        let round = self
            .last_attempt
            .as_ref()
            .map_or(0, |a| a.round)
            .checked_add(1)
            .ok_or("轮次已超出范围。")?;
        Ok(Submission {
            id: self.id.clone(),
            round,
            answers: answers.to_vec(),
        })
    }
}
impl Submission {
    pub fn submit(self, path: &Path, lang: Language) -> Result<Attempt, String> {
        let receipt: serde_json::Value = project(curriculum::submit_reading(
            path,
            lang,
            json!({"setId":self.id,"round":self.round,"answers":self.answers}),
        )?)?;
        let a: Attempt = project(&receipt["data"])?;
        if receipt["userId"] != OWNER
            || receipt["language"] != json!(lang)
            || a.set_id != self.id
            || a.round != self.round
            || a.answers != self.answers
            || a.score as usize > self.answers.len()
        {
            return Err("阅读回执不匹配，请重新打开篇目核对。".into());
        }
        Ok(a)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::profile;
    #[test]
    fn reading_persists_once_and_separates_zero_from_unassessed() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("reading.db");
        for lang in [Language::En, Language::Ja, Language::Ko] {
            profile::load(&db, Some(lang)).unwrap();
            let Some(p) = passages(&db, lang).unwrap().into_iter().next() else {
                assert_ne!(lang, Language::En);
                continue;
            };
            assert!(
                crate::activity::skills(&db, lang)
                    .unwrap()
                    .description
                    .contains("待练习")
            );
            let answers: Vec<_> = p
                .questions
                .iter()
                .map(|q| {
                    q.options
                        .iter()
                        .find(|o| o.key != q.correct_answer)
                        .unwrap()
                        .key
                        .clone()
                })
                .collect();
            assert!(p.submission(&[]).is_err());
            for _ in 0..2 {
                p.submission(&answers).unwrap().submit(&db, lang).unwrap();
            }
            let a = open(&db, lang, &p.id).unwrap().last_attempt.unwrap();
            assert_eq!((a.round, a.score), (1, 0));
            assert!(
                crate::activity::skills(&db, lang)
                    .unwrap()
                    .description
                    .contains("正确率 0%")
            );
            let records = crate::assessment::suggestions::evidence::Page::Records(0)
                .load(&db, lang)
                .unwrap();
            assert!(
                records
                    .rows
                    .iter()
                    .any(|row| row.title.contains("答对 0 /"))
            );
            assert_eq!(
                profile::load(&db, Some(lang))
                    .unwrap()
                    .daily_task
                    .reading_count,
                1
            );
        }
    }
}
