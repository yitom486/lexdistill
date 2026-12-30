//! The assessment service owns frozen papers, revisions and answer disclosure.
pub mod materials;
pub mod review;
pub mod suggestions;
pub mod syllabus;
use crate::{
    exercise::checked,
    workspace::{Action, List, Route, Row},
};
use lexdistill_runtime::{OWNER, curriculum as api};
use lexdistill_storage::desktop::{
    cards::Language,
    evidence::{AssessmentRead as Read, AssessmentWrite as Write},
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::path::Path;

#[derive(Deserialize)]
struct Library {
    items: Vec<Entry>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    skill_id: String,
    level: Option<String>,
    state: String,
    practice_count: u32,
    #[serde(rename = "type")]
    kind: String,
    origins: Vec<Origin>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Origin {
    id: String,
    external_id: String,
    provenance: Source,
}
#[derive(Deserialize)]
struct Source {
    label: String,
    kind: String,
}

// Match the web host's short AI label. All writes still use full origin IDs.
fn question_label(kind: &str, origin: &str, external: &str) -> String {
    if kind == "ai" {
        format!("AI 题 {}", origin.chars().take(8).collect::<String>())
    } else {
        external.to_owned()
    }
}

pub const LIMIT: usize = 50;

pub fn library(path: &Path, lang: Language) -> Result<List, String> {
    let lib: Library = checked(api::assessment(path, lang, Read::Library)?, lang)?;
    let mut rows = Vec::new();
    for item in lib.items {
        let source = item
            .origins
            .into_iter()
            .next()
            .ok_or("题目缺少来源，请刷新题库。")?;
        let kind = match item.kind.as_str() {
            "fill" => "填空题",
            "choice" => "选择题",
            _ => return Err("题型无法识别。".into()),
        };
        let state = match item.state.as_str() {
            "approved" => "已通过",
            "pending" => "待审核",
            "excluded" => "已排除",
            _ => return Err("题目审核状态无法识别。".into()),
        };
        let row = Row::new(
            format!("{}   ·   {kind}", item.level.as_deref().unwrap_or("未标级")),
            format!(
                "{}   ·   {}",
                source.provenance.label,
                question_label(&source.provenance.kind, &source.id, &source.external_id)
            ),
        )
        .note(format!(
            "{}   ·   {state}   ·   练习 {} 次",
            item.skill_id, item.practice_count
        ));
        rows.push(if item.state == "approved" {
            row.action("选入", Action::Pick(source.id))
        } else {
            row
        });
    }
    Ok(List::new(
        "可跨页选题，交卷后查看答案和解析。",
        "暂无自选题目，可导入 CSV 或 JSON 题库。",
        rows,
    ))
}

#[derive(Deserialize, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    Practice,
    Exam,
    Check,
}
impl Mode {
    pub fn title(self) -> &'static str {
        match self {
            Self::Practice => "自选练习",
            Self::Exam => "模拟考试",
            Self::Check => "英语阅读检测",
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Header {
    id: String,
    mode: Mode,
    count: usize,
    opened_at: String,
    submitted_at: Option<String>,
}
fn headers(path: &Path, lang: Language) -> Result<Vec<Header>, String> {
    checked(api::assessment(path, lang, Read::Papers)?, lang)
}

pub fn history(path: &Path, lang: Language) -> Result<List, String> {
    let rows = headers(path, lang)?
        .into_iter()
        .map(|p| {
            let (status, action) = if p.submitted_at.is_some() {
                ("已交卷", "查看复盘")
            } else {
                ("未交卷", "继续作答")
            };
            Row::new(p.mode.title(), format!("{} 道题   ·   {status}", p.count))
                .note(p.opened_at)
                .action(action, Action::Open(Route::Paper(p.id)))
        })
        .collect();
    Ok(List::new("当前语种的练习与考试记录", "还没有试卷。", rows))
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Question {
    pub version_id: String,
    pub state: String,
    pub source: String,
    pub prompt: String,
    pub passage: Option<String>,
    pub options: Option<Vec<String>>,
}
#[derive(Deserialize)]
pub struct Score {
    pub earned: u32,
    pub possible: u32,
}
#[derive(Deserialize)]
pub struct Review {
    pub correct: bool,
    pub explanation: String,
    pub answer: String,
    #[serde(default)]
    pub variants: Vec<String>,
}
#[derive(Clone, Copy, Deserialize, Serialize, PartialEq, Eq, Default)]
#[serde(rename_all = "kebab-case")]
pub enum Assistance {
    #[default]
    Unknown,
    DeclaredSolo,
    Assisted,
}
impl Assistance {
    pub fn title(self) -> &'static str {
        match self {
            Self::Unknown => "未声明",
            Self::DeclaredSolo => "独立作答",
            Self::Assisted => "使用了帮助",
        }
    }
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Paper {
    pub id: String,
    language: Language,
    user_id: String,
    pub mode: Mode,
    pub syllabus: Option<syllabus::Spec>,
    count: usize,
    status: String,
    revision: u64,
    pub assistance: Assistance,
    pub items: Vec<Question>,
    pub answers: Vec<String>,
    pub review: Option<Vec<Review>>,
    pub score: Option<Score>,
}

impl Paper {
    fn verify(&self, lang: Language, id: &str) -> Result<(), String> {
        let consistent = match self.status.as_str() {
            "open" => self.review.is_none() && self.score.is_none(),
            "submitted" => {
                self.review.as_ref().is_some_and(|r| r.len() == self.count) && self.score.is_some()
            }
            _ => false,
        };
        if id.is_empty()
            || self.id != id
            || self.language != lang
            || self.user_id != OWNER
            || !consistent
            || !(1..=LIMIT).contains(&self.count)
            || self.items.len() != self.count
            || self.answers.len() != self.count
        {
            return Err("试卷与当前档案不符或试卷信息不完整。".into());
        }
        Ok(())
    }
    pub fn submission(
        &self,
        answers: Vec<String>,
        assistance: Assistance,
        submit: bool,
    ) -> Result<Submission, String> {
        if self.review.is_some() || answers.len() != self.count {
            return Err("试卷已变化，请重新读取。".into());
        }
        if self.assistance == Assistance::Assisted && assistance != self.assistance {
            return Err("不能撤回已记录的辅助作答声明。".into());
        }
        for (i, (answer, item)) in answers.iter().zip(&self.items).enumerate() {
            if submit && answer.trim().is_empty() {
                return Err(format!("第 {} 题尚未作答，请作答后交卷。", i + 1));
            }
            if answer.encode_utf16().count() > 500 {
                return Err(format!("第 {} 题的答案过长。", i + 1));
            }
            if !answer.is_empty()
                && let Some(opts) = &item.options
                && !matches!(answer.as_bytes(), [k] if k.is_ascii_uppercase() && usize::from(*k-b'A')<opts.len())
            {
                return Err(format!("第 {} 题的选项无效。", i + 1));
            }
        }
        Ok(Submission {
            id: self.id.clone(),
            lang: self.language,
            revision: self.revision,
            answers,
            assistance,
            submit,
        })
    }
}

pub fn read(path: &Path, lang: Language, id: &str) -> Result<Paper, String> {
    let paper: Paper = checked(
        api::assessment(path, lang, Read::Paper { id: id.into() })?,
        lang,
    )?;
    paper.verify(lang, id)?;
    Ok(paper)
}

pub struct Open {
    pub lang: Language,
    pub mode: Mode,
    pub origins: Vec<String>,
    pub request: String,
}
impl Open {
    pub fn execute(self, path: &Path, lang: Language) -> Result<String, String> {
        if self.lang != lang {
            return Err("已切换语种，请重新选题。".into());
        }
        let mut input = json!({"requestId":self.request,"mode":self.mode});
        if self.mode == Mode::Check {
            if lang != Language::En || !self.origins.is_empty() {
                return Err("请在英语档案中开始阅读检测。".into());
            }
            // Only one unfinished reading check is permitted per learner.
            if let Some(open) = headers(path, lang)?
                .into_iter()
                .find(|p| p.mode == Mode::Check && p.submitted_at.is_none())
            {
                return Ok(open.id);
            }
        } else {
            if !(1..=LIMIT).contains(&self.origins.len()) {
                return Err("请选择 1 到 50 道题。".into());
            }
            input["origins"] = json!(self.origins);
        }
        open_request(path, lang, self.mode, input)
    }
}

fn open_request(
    path: &Path,
    lang: Language,
    mode: Mode,
    input: serde_json::Value,
) -> Result<String, String> {
    commit_open(
        path,
        lang,
        mode,
        &input,
        Write::Open {
            input: input.clone(),
        },
    )
}

fn commit_open(
    path: &Path,
    lang: Language,
    mode: Mode,
    input: &serde_json::Value,
    write: Write,
) -> Result<String, String> {
    #[derive(Deserialize)]
    struct Receipt {
        paper: Paper,
        request: serde_json::Value,
    }
    let r: Receipt = checked(api::assessment_write(path, lang, write)?, lang)?;
    r.paper.verify(lang, &r.paper.id)?;
    if &r.request != input || r.paper.mode != mode || json!(r.paper.syllabus) != input["syllabus"] {
        return Err("组卷回执与请求不符，请查看试卷记录。".into());
    }
    Ok(r.paper.id)
}

pub struct Submission {
    id: String,
    lang: Language,
    revision: u64,
    answers: Vec<String>,
    assistance: Assistance,
    submit: bool,
}
impl Submission {
    pub fn commit(self, path: &Path, lang: Language) -> Result<String, String> {
        if lang != self.lang {
            return Err("已切换语种，请重新打开试卷。".into());
        }
        let input =
            json!({"revision":self.revision,"answers":self.answers,"assistance":self.assistance});
        let id = self.id.clone();
        let request = if self.submit {
            Write::Submit { id, input }
        } else {
            Write::Draft { id, input }
        };
        let p: Paper = checked(api::assessment_write(path, lang, request)?, lang)?;
        p.verify(lang, &self.id)?;
        if p.review.is_some() != self.submit
            || p.answers != self.answers
            || p.assistance != self.assistance
            || p.revision.checked_sub(1) != Some(self.revision)
        {
            return Err("作答回执不匹配，请打开试卷记录核对。".into());
        }
        Ok(if self.submit {
            "已交卷，可逐题查看解析。"
        } else {
            "草稿已保存，可从试卷记录继续作答。"
        }
        .into())
    }
}
