use crate::{
    study::project,
    workspace::{Action, List, Route, Row},
};
use lexdistill_runtime::curriculum;
mod focus;
mod follow_up;
pub use focus::{Focus, focus, personal_bank};
use follow_up::Level;
use lexdistill_storage::desktop::cards::Language;
use lexdistill_storage::desktop::skills;
use serde::Deserialize;
use serde_json::json;
use std::path::Path;
use std::time::Instant;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Report<T> {
    user_id: String,
    language: Language,
    data: T,
}

pub(crate) fn checked<T: serde::de::DeserializeOwned>(
    result: impl serde::Serialize,
    lang: Language,
) -> Result<T, String> {
    let report: Report<T> = project(result)?;
    if report.user_id != lexdistill_runtime::OWNER || report.language != lang {
        return Err("题目与当前学习档案不符，请重新打开。".into());
    }
    Ok(report.data)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct QuizReceipt {
    question_id: String,
    submission_id: String,
    persisted_to_db: bool,
    is_correct: bool,
    correct_answer: String,
    explanation: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RetryReceipt {
    mistake_id: String,
    recorded_at: String,
    retry_count: u32,
    is_correct: bool,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Choice {
    Text(String),
    Keyed { key: String, text: String },
}

#[derive(Deserialize)]
struct Reading {
    title: String,
    body: String,
}

#[derive(Deserialize)]
struct Question {
    id: String,
    category: String,
    #[serde(rename = "testedSkill")]
    tested_skill: String,
    #[serde(flatten)]
    body: Prompt,
}

#[derive(Deserialize)]
pub struct Prompt {
    pub prompt: String,
    pub content: String,
    reading: Option<Reading>,
    options: Option<Vec<Choice>>,
    chunks: Option<Vec<String>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Mistake {
    id: String,
    recorded_at: String,
    retry_count: u32,
    prompt: String,
    sentence: String,
    user_wrong_answer: String,
    correct_answer: String,
    review_note: String,
    is_resolved: bool,
}

#[derive(Clone)]
enum Attempt {
    Plan(crate::plan::Answer),
    Quiz {
        id: String,
        started: Instant,
        levels: Vec<Level>,
    },
    Retry {
        id: String,
        recorded: String,
        count: u32,
        solution: String,
    },
}

#[derive(Clone)]
pub struct Exercise {
    pub prompt: String,
    pub text: String,
    pub choices: Vec<(String, String)>,
    lang: Language,
    attempt: Attempt,
}

fn questions(path: &Path, lang: Language) -> Result<Vec<Question>, String> {
    checked(curriculum::questions(path, lang)?, lang)
}
fn mistakes(path: &Path, lang: Language) -> Result<Vec<Mistake>, String> {
    checked(curriculum::mistakes(path, lang)?, lang)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Weak {
    skill_id: String,
    attempts: u32,
    correct: u32,
}

fn weaknesses(path: &Path, lang: Language) -> Result<(skills::Radar, Vec<Weak>), String> {
    let error = "无法读取本机技能记录，请重试或自行选题。";
    let radar = skills::read(path, lexdistill_runtime::OWNER, lang).map_err(|_| error)?;
    let weak: Vec<Weak> = project(radar.weak_skill_counts().map_err(|_| error)?)?;
    if weak
        .iter()
        .any(|row| row.attempts == 0 || row.correct > row.attempts)
    {
        return Err(error.into());
    }
    Ok((radar, weak))
}

#[derive(Deserialize)]
struct Metrics {
    #[serde(rename = "allMetrics")]
    all_metrics: Vec<Metric>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Metric {
    id: String,
    dimension: String,
    status: String,
    total_attempts: u32,
    last_practiced_at: Option<String>,
}

// Match the radar's existing classification, then apply the learner's filters.
// The three-skill cap on tutor tool responses does not apply to local drills.
pub fn drill_skills(
    path: &Path,
    lang: Language,
    vocabulary: bool,
    recent: bool,
) -> Result<Vec<String>, String> {
    let radar = skills::read(path, lexdistill_runtime::OWNER, lang)
        .map_err(|_| "无法读取本机技能记录。")?;
    let metrics: Metrics = project(radar)?;
    let prefix = crate::assessment::syllabus::skill_prefix(lang);
    let now = lexdistill_runtime::now()?;
    Ok(metrics
        .all_metrics
        .into_iter()
        .filter(|m| {
            m.status == "WEAKNESS"
                && m.total_attempts > 0
                && m.id.starts_with(prefix)
                && (!vocabulary || m.dimension == "VOCABULARY")
                && (!recent
                    || m.last_practiced_at
                        .as_deref()
                        .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
                        .is_some_and(|t| {
                            (now - 30 * 86_400_000..=now).contains(&t.timestamp_millis())
                        }))
        })
        .map(|m| m.id)
        .collect())
}

pub fn weak_skills(path: &Path, lang: Language) -> Result<Vec<String>, String> {
    Ok(weaknesses(path, lang)?
        .1
        .into_iter()
        .map(|row| row.skill_id)
        .collect())
}

/// Apply the same evidence threshold as the skill radar. No question text,
/// attempt history or identifiers are sent to the tutor.
pub fn select_question(
    path: &Path,
    lang: Language,
    candidates: &[(String, String)],
    index: usize,
) -> Result<(String, bool), String> {
    let weak = weak_skills(path, lang)?;
    let matched: Vec<_> = candidates
        .iter()
        .filter(|(_, skill)| weak.contains(skill))
        .collect();
    if !matched.is_empty() {
        return Ok((matched[index % matched.len()].0.clone(), true));
    }
    if candidates.is_empty() {
        return Err("没有可用的本地题目，请刷新。".into());
    }
    Ok((candidates[index % candidates.len()].0.clone(), false))
}

pub fn bank(path: &Path, lang: Language) -> Result<List, String> {
    Ok(question_list(questions(path, lang)?))
}
fn question_list(questions: Vec<Question>) -> List {
    let rows = questions
        .into_iter()
        .map(|q| {
            Row::new(q.body.prompt, q.body.content)
                .with_data(crate::workspace::RowData::Question(q.tested_skill))
                .note(q.category)
                .action("作答", Action::Open(Route::Question(q.id)))
        })
        .collect();
    List::new(
        "当前档案可作答的本地题目",
        "当前语种暂无可作答的题目。",
        rows,
    )
}

pub fn notebook(path: &Path, lang: Language) -> Result<List, String> {
    let rows = mistakes(path, lang)?
        .into_iter()
        .map(|m| {
            let row = Row::new(
                m.prompt,
                format!("{}\n上次作答   {}", m.sentence, m.user_wrong_answer),
            );
            if m.is_resolved {
                row.note(format!(
                    "已掌握   ·   {}   {}",
                    m.correct_answer, m.review_note
                ))
            } else {
                row.note(format!("已重练 {} 次", m.retry_count))
                    .action("重练", Action::Open(Route::Mistake(m.id)))
            }
        })
        .collect();
    Ok(List::new(
        "重练后查看正解和复习建议",
        "当前语种还没有错题。",
        rows,
    ))
}

pub fn question(path: &Path, lang: Language, id: &str) -> Result<Exercise, String> {
    // Keep the level information from the same gated snapshot as the prompt.
    let rows = lexdistill_runtime::catalog()?
        .questions(path, lexdistill_runtime::OWNER, lang)
        .map_err(|_| "读取题库失败，请检查本机学习库。")?;
    let row = rows
        .iter()
        .find(|q| q.drill_key().0 == id)
        .ok_or("题目已变化，请重新打开。")?;
    let q: Question = project(row)?;
    let levels = rows
        .iter()
        .filter_map(|row| {
            let (key, skill, tier) = row.drill_key();
            if skill.trim().is_empty() || skill != q.tested_skill {
                return None;
            }
            Some(Level {
                id: key.to_owned(),
                tier: tier?,
            })
        })
        .collect();
    build(
        lang,
        q.body,
        Attempt::Quiz {
            id: q.id,
            started: Instant::now(),
            levels,
        },
    )
}

fn build(lang: Language, q: Prompt, attempt: Attempt) -> Result<Exercise, String> {
    let mut text = vec![];
    if let Some(r) = q.reading {
        text.extend([r.title, r.body]);
    }
    if q.content != q.prompt && !matches!(&attempt,Attempt::Plan(a) if a.dictation.is_some()) {
        text.push(q.content);
    }
    if let Some(parts) = q.chunks {
        text.push(parts.join("   /   "));
    }
    let mut choices = Vec::new();
    if let Some(options) = q.options {
        for (i, option) in options.into_iter().enumerate() {
            let pair = match option {
                Choice::Keyed { key, text } => (key, text),
                Choice::Text(text) => {
                    let pos = u8::try_from(i)
                        .ok()
                        .filter(|i| *i < 26)
                        .ok_or("选项数量异常。")?;
                    (char::from(b'A' + pos).to_string(), text)
                }
            };
            choices.push(pair);
        }
    }
    Ok(Exercise {
        lang,
        prompt: q.prompt,
        text: text.join("\n\n"),
        choices,
        attempt,
    })
}

pub fn retry(path: &Path, lang: Language, id: &str) -> Result<Exercise, String> {
    let m = mistakes(path, lang)?
        .into_iter()
        .find(|m| m.id == id && !m.is_resolved)
        .ok_or("错题已变化，请重新打开。")?;
    let solution = format!("参考答案  {}   {}", m.correct_answer, m.review_note);
    Ok(Exercise {
        lang,
        prompt: m.prompt,
        text: m.sentence,
        choices: Vec::new(),
        attempt: Attempt::Retry {
            id: m.id,
            recorded: m.recorded_at,
            count: m.retry_count,
            solution,
        },
    })
}

pub struct AnswerReport {
    pub message: String,
    pub correct: Option<bool>,
}
impl Exercise {
    pub fn plan(lang: Language, q: Prompt, answer: crate::plan::Answer) -> Result<Self, String> {
        build(lang, q, Attempt::Plan(answer))
    }
    pub fn planned(&self) -> Option<&crate::plan::Answer> {
        if let Attempt::Plan(p) = &self.attempt {
            Some(p)
        } else {
            None
        }
    }
    pub fn save_draft(&self, path: &Path, lang: Language, text: &str) -> Result<String, String> {
        self.planned()
            .filter(|_| self.lang == lang)
            .ok_or("不能为该题保存草稿。")?
            .submit(path, lang, text, true)
    }
    pub fn submit(
        &self,
        path: &Path,
        lang: Language,
        submission: &str,
        answer: &str,
    ) -> Result<AnswerReport, String> {
        if self.lang != lang {
            return Err("作答与当前语种不符，请重新打开。".into());
        }
        let (correct, solution) = match &self.attempt {
            Attempt::Plan(a) => {
                return a
                    .submit(path, lang, answer, false)
                    .map(|message| AnswerReport {
                        message,
                        correct: None,
                    });
            }
            Attempt::Quiz { id, started, .. } => {
                let request = project(
                    json!({"questionId":id,"submissionId":submission,"userAnswer":answer,
                    "timeSpentMs":started.elapsed().as_millis() as u64}),
                )?;
                let data: QuizReceipt =
                    checked(curriculum::submit_quiz_answer(path, lang, request)?, lang)?;
                if !data.persisted_to_db
                    || data.submission_id != submission
                    || data.question_id != *id
                {
                    return Err("作答回执与题目不符，请核对练习记录。".into());
                }
                (
                    data.is_correct,
                    format!("参考答案  {}   {}", data.correct_answer, data.explanation),
                )
            }
            Attempt::Retry {
                id,
                recorded,
                count,
                solution,
            } => {
                let request = project(
                    json!({"mistakeId":id,"recordedAt":recorded,"retryCount":count,"answer":answer}),
                )?;
                let data: RetryReceipt =
                    checked(curriculum::retry_mistake(path, lang, request)?, lang)?;
                if data.mistake_id != *id
                    || data.recorded_at != *recorded
                    || Some(data.retry_count) != count.checked_add(1)
                {
                    return Err("重练记录已变化，请刷新错题本。".into());
                }
                (data.is_correct, solution.clone())
            }
        };
        let result = if correct {
            "回答正确"
        } else {
            "本次未答对"
        };
        Ok(AnswerReport {
            message: format!("{result}   ·   {solution}"),
            correct: Some(correct),
        })
    }
}
