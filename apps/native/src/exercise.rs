use crate::{
    study::project,
    workspace::{Action, List, Route, Row},
};
use lexdistill_runtime::curriculum;
use lexdistill_storage::desktop::cards::Language;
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

pub fn bank(path: &Path, lang: Language) -> Result<List, String> {
    let rows = questions(path, lang)?
        .into_iter()
        .map(|q| {
            Row::new(q.body.prompt, q.body.content)
                .note(q.category)
                .action("作答", Action::Open(Route::Question(q.id)))
        })
        .collect();
    Ok(List::new(
        "当前档案可作答的本地题目",
        "当前语种暂无可作答的题目。",
        rows,
    ))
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
    let q = questions(path, lang)?
        .into_iter()
        .find(|q| q.id == id)
        .ok_or("题目已变化，请重新打开。")?;
    build(
        lang,
        q.body,
        Attempt::Quiz {
            id: q.id,
            started: Instant::now(),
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
    ) -> Result<String, String> {
        if self.lang != lang {
            return Err("作答与当前语种不符，请重新打开。".into());
        }
        let (correct, solution) = match &self.attempt {
            Attempt::Plan(a) => return a.submit(path, lang, answer, false),
            Attempt::Quiz { id, started } => {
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
        Ok(format!("{result}   ·   {solution}"))
    }
}
