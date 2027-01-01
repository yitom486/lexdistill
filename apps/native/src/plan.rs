//! Commands carry the displayed run or template. The shared curriculum owns
//! assembly, eligibility, grading, and the single transaction that awards credit.
pub mod templates;
use crate::{
    exercise::{Exercise, Prompt, checked},
    study::project,
    workspace::{Action, List, Route, Row, new_id},
};
use lexdistill_runtime::{OWNER, curriculum as api};
use lexdistill_storage::desktop::cards::Language;
use serde::Deserialize;
use serde_json::{Value, json};
use std::{collections::HashMap, path::Path, sync::Arc, time::Instant};

#[derive(Clone)]
pub enum Command {
    Start {
        lang: Language,
        id: String,
        template: Option<Arc<Value>>,
    },
    Assemble(String),
    Finish(String),
}

impl Command {
    fn start(lang: Language, template: Option<Value>) -> Self {
        Self::Start {
            lang,
            id: format!("prun_{}", new_id()),
            template: template.map(Arc::new),
        }
    }

    pub fn execute(self, path: &Path, lang: Language) -> Result<(String, Route), String> {
        let (id, message) = match self {
            Self::Start {
                lang: owner,
                id,
                template,
            } => {
                if owner != lang {
                    return Err("练习语种已切换，请重新选择。".into());
                }
                let request = if let Some(t) = template {
                    json!({"id":id,"template":&*t})
                } else {
                    json!({"id":id,"blocks":[{"id":"quick","kind":"QUIZ","count":3,"gradingMode":"AUTO_IMMEDIATE"}]})
                };
                let saved: Run = checked(
                    api::start_practice_run(path, lang, project(request)?)?,
                    lang,
                )?;
                saved.verify(&id, lang, Some(Status::InProgress))?;
                (id, "练习已创建，可在本机组题。".into())
            }
            Self::Assemble(id) => {
                #[derive(Deserialize)]
                #[serde(rename_all = "camelCase")]
                struct Assembly {
                    run: Run,
                    total_items: usize,
                    skipped_blocks: Vec<Skipped>,
                }
                let reply: Assembly =
                    checked(api::assemble_practice_run(path, lang, id.clone())?, lang)?;
                reply.run.verify(&id, lang, Some(Status::InProgress))?;
                let mut message = format!("已组题 {} 道", reply.total_items);
                let mut reasons = Vec::new();
                for block in reply.skipped_blocks {
                    let reason = match block.reason.as_deref() {
                        Some("NEED_STUDY") => "请先学习新词",
                        Some("NEED_LESSON") => "请先完成对应课程解锁题目",
                        Some("LEVEL_GATE") => "题目超出当前等级",
                        _ => "当前语种缺少可用题目",
                    };
                    if !reasons.contains(&reason) {
                        reasons.push(reason);
                    }
                }
                if !reasons.is_empty() {
                    message.push_str("   ·   ");
                    message.push_str(&reasons.join("，"));
                }
                (id, message)
            }
            Self::Finish(id) => {
                let saved: Run =
                    checked(api::finalize_practice_run(path, lang, id.clone())?, lang)?;
                saved.verify(&id, lang, Some(Status::Completed))?;
                (id, "已完成练习，学习记录已更新。".into())
            }
        };
        Ok((message, Route::Run(id)))
    }
}

#[derive(Deserialize)]
struct Skipped {
    reason: Option<String>,
}

#[derive(Deserialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
enum Status {
    InProgress,
    Grading,
    Completed,
    Abandoned,
}

#[derive(Deserialize, serde::Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Block {
    id: String,
    pub count: usize,
    kind: String,
    grading_mode: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub difficulty: Option<usize>,
    #[serde(flatten)]
    other: serde_json::Map<String, Value>,
}
impl Block {
    pub fn label(&self) -> &str {
        self.title
            .as_deref()
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| {
                templates::KINDS
                    .iter()
                    .find(|(key, _)| *key == self.kind)
                    .map_or(self.kind.as_str(), |(_, label)| label)
            })
    }
}

pub(crate) fn describe(blocks: &[Block]) -> String {
    blocks
        .iter()
        .map(|b| format!("{} × {}", b.label(), b.count))
        .collect::<Vec<_>>()
        .join("  ·  ")
}
impl Status {
    fn labels(self) -> (&'static str, &'static str) {
        match self {
            Status::InProgress => ("进行中", "继续练习"),
            Status::Completed => ("已完成", "查看复盘"),
            Status::Grading => ("批改中", "查看进度"),
            Status::Abandoned => ("已放弃", "查看记录"),
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Header {
    id: String,
    status: Status,
    started_at: String,
    template_id: Option<String>,
    template_revision: Option<u64>,
}
#[derive(Deserialize, Clone)]
pub struct Template {
    id: String,
    revision: u64,
    pub name: String,
    pub enabled: bool,
    pub blocks: Vec<Block>,
    #[serde(default)]
    pub schedule: templates::Schedule,
}

pub(crate) fn named_template(
    path: &Path,
    lang: Language,
    name: &str,
) -> Result<Option<(Template, Command)>, String> {
    let list: Vec<Value> = checked(api::practice_templates(path, lang)?, lang)?;
    let mut found = None;
    for raw in list {
        let t: Template = project(&raw)?;
        if t.name.trim() == name {
            if found.is_some() {
                return Err("有多个同名模板，请在练习计划中选择。".into());
            }
            found = Some((t, Command::start(lang, Some(raw))));
        }
    }
    Ok(found)
}

pub(crate) fn latest_active(path: &Path, lang: Language) -> Result<(String, String), String> {
    let runs: Vec<Header> = checked(api::practice_runs(path, lang)?, lang)?;
    let run = runs
        .into_iter()
        .find(|r| r.status == Status::InProgress)
        .ok_or("当前语种没有进行中的练习。")?;
    Ok((run.id, run.started_at))
}

pub fn plans(path: &Path, lang: Language) -> Result<List, String> {
    let templates: Vec<Value> = checked(api::practice_templates(path, lang)?, lang)?;
    let runs: Vec<Header> = checked(api::practice_runs(path, lang)?, lang)?;
    let desc = format!(
        "{} 个模板   ·   {} 次练习   ·   结算后计入学情",
        templates.len(),
        runs.len()
    );
    let mut rows = vec![
        Row::new("快速练习", "综合题 × 3   ·   从本机可用题目中选取")
            .action("开始练习", Action::Run(Command::start(lang, None))),
    ];
    let mut names = HashMap::new();
    for raw in templates {
        let t: Template = project(&raw)?;
        let row = Row::new(&t.name, describe(&t.blocks)).note(t.schedule.label());
        names.insert(t.id, t.name);
        rows.push(if t.enabled {
            row.action("按模板开始", Action::Run(Command::start(lang, Some(raw))))
        } else {
            row.note("模板已停用")
        });
    }
    for run in runs {
        let name = run.template_id.as_ref().map_or("单次练习", |id| {
            names.get(id).map_or("历史模板", String::as_str)
        });
        let (status, action) = run.status.labels();
        rows.push(
            Row::new(name, status)
                .note(run.started_at)
                .action(action, Action::Open(Route::Run(run.id))),
        );
    }
    Ok(List::new(desc, "暂无练习。", rows))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Run {
    id: String,
    user_id: String,
    language: Language,
    status: Status,
    blocks: Vec<Block>,
}
impl Run {
    fn verify(&self, id: &str, lang: Language, status: Option<Status>) -> Result<(), String> {
        if self.id != id
            || self.language != lang
            || self.user_id != OWNER
            || status.is_some_and(|s| s != self.status)
        {
            return Err("练习与当前档案或状态不符。".into());
        }
        Ok(())
    }
}

#[derive(Deserialize)]
struct Progress {
    run: Run,
    attempts: Vec<Value>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Items {
    run_id: String,
    items: Vec<Item>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Item {
    item_id: String,
    grading_mode: String,
    question: Question,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Question {
    #[serde(flatten)]
    body: Prompt,
    #[serde(rename = "type")]
    kind: String,
    correct_answer: String,
    explanation: String,
    dictation: Option<Dictation>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Dictation {
    full_japanese: String,
}

struct Session {
    run: Run,
    items: Vec<Item>,
    attempts: HashMap<String, Value>,
}
fn session(path: &Path, lang: Language, id: &str) -> Result<Session, String> {
    let Progress { run, attempts }: Progress =
        checked(api::practice_run(path, lang, id.into())?, lang)?;
    run.verify(id, lang, None)?;
    let data: Items = checked(api::practice_run_items(path, lang, id.into())?, lang)?;
    if data.run_id != id {
        return Err("练习题目与当前记录不符。".into());
    }
    let mut by_id = HashMap::new();
    for a in attempts {
        let key = a["itemId"].as_str().ok_or("练习记录缺少题号。")?.to_owned();
        if a["runId"] != id || by_id.insert(key, a).is_some() {
            return Err("练习作答记录不匹配。".into());
        }
    }
    Ok(Session {
        run,
        items: data.items,
        attempts: by_id,
    })
}

pub fn detail(path: &Path, lang: Language, id: &str) -> Result<List, String> {
    let Session {
        run,
        items,
        attempts,
    } = session(path, lang, id)?;
    let active = run.status == Status::InProgress;
    let mut rows = vec![];
    let mut done = 0;
    for (index, item) in items.iter().enumerate() {
        let q = &item.question;
        let a = attempts.get(&item.item_id).unwrap_or(&Value::Null);
        let mut title = format!("{}. {}", index + 1, q.body.prompt);
        if q.kind != "LISTENING_DICTATION"
            && q.body.content != q.body.prompt
            && !q.body.content.is_empty()
        {
            title.push_str("   ");
            title.push_str(&q.body.content);
        }
        let row = match a["status"].as_str() {
            Some("GRADED") => {
                done += 1;
                let correct = a["gradingResult"]["isCorrect"]
                    .as_bool()
                    .ok_or("缺少判分结果。")?;
                let mark = if correct { "答对" } else { "未答对" };
                let answer = a["userAnswer"].as_str().ok_or("缺少已提交答案。")?;
                Row::new(
                    title,
                    format!(
                        "{mark}   ·   你的答案  {answer}   ·   参考答案  {}",
                        q.correct_answer
                    ),
                )
                .note(&q.explanation)
            }
            Some("PENDING" | "DRAFT") | None if active => {
                let state = if a["status"] == "DRAFT" {
                    "草稿已保存"
                } else {
                    "待作答"
                };
                Row::new(title, state).action(
                    "作答",
                    Action::Open(Route::RunItem(id.into(), item.item_id.clone())),
                )
            }
            _ => Row::new(title, "本题当前不可作答"),
        };
        rows.push(row);
    }
    let target: usize = run.blocks.iter().map(|b| b.count).sum();
    let requested = describe(&run.blocks);
    let mut desc = format!(
        "{requested}   ·   已组 {} / {target} 题   ·   已批改 {done} 题",
        items.len()
    );
    if active && items.is_empty() {
        rows.push(
            Row::new(
                "本机组题",
                "只使用当前语种的可用内容。题量不足时按实际题数练习。",
            )
            .action("本地组题", Action::Run(Command::Assemble(id.into()))),
        );
    } else if active && done == items.len() {
        rows.insert(
            0,
            Row::new("本次作答已完成", "结算后更新学习进度与错题本。")
                .action("完成练习", Action::Run(Command::Finish(id.into()))),
        );
    } else if run.status == Status::Completed {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Summary {
            run_id: String,
            summary: String,
        }
        let report: Summary = checked(api::practice_summary(path, lang, id.into())?, lang)?;
        if report.run_id != id {
            return Err("练习汇总不匹配。".into());
        }
        desc = report.summary;
    }
    Ok(List::new(desc, "本次练习没有题目。", rows))
}

pub fn open_item(path: &Path, lang: Language, id: &str, item_id: &str) -> Result<Exercise, String> {
    let mut s = session(path, lang, id)?;
    let previous = s.attempts.remove(item_id);
    if s.run.status != Status::InProgress
        || previous
            .as_ref()
            .is_some_and(|p| p["status"] != "DRAFT" && p["status"] != "PENDING")
    {
        return Err("本题已提交或练习已结束，请返回查看记录。".into());
    }
    let item = s
        .items
        .into_iter()
        .find(|i| i.item_id == item_id)
        .ok_or("当前练习中没有这道题。")?;
    let q = item.question;
    let dictation = if q.kind == "LISTENING_DICTATION" {
        Some(q.dictation.ok_or("缺少听写材料。")?.full_japanese)
    } else {
        None
    };
    let subjective = matches!(q.kind.as_str(), "TRANSLATION" | "LISTENING_DICTATION")
        && item.grading_mode != "AUTO_IMMEDIATE";
    let attempt = Answer {
        run: id.into(),
        item: item_id.into(),
        previous,
        subjective,
        started: Instant::now(),
        dictation,
    };
    Exercise::plan(lang, q.body, attempt)
}

#[derive(Clone)]
pub struct Answer {
    run: String,
    item: String,
    previous: Option<Value>,
    pub subjective: bool,
    started: Instant,
    pub dictation: Option<String>,
}
impl Answer {
    pub fn draft(&self) -> Option<&str> {
        self.previous.as_ref()?.get("userAnswer")?.as_str()
    }
    pub fn submit(
        &self,
        path: &Path,
        lang: Language,
        text: &str,
        draft: bool,
    ) -> Result<String, String> {
        if text.trim().is_empty() {
            return Err("请先填写答案。".into());
        }
        let mut entry = json!({"itemId":self.item,"userAnswer":text});
        let reply: Value = if draft {
            if !self.subjective {
                return Err("客观题无需保存草稿。".into());
            }
            entry["runId"] = json!(self.run);
            entry["previous"] = json!(self.previous);
            checked(api::save_practice_draft(path, lang, project(entry)?)?, lang)?
        } else if self.subjective {
            if let Some(p) = &self.previous {
                entry["previous"] = json!({"id":p["id"],"userAnswer":p["userAnswer"]});
            }
            let request = project(json!({"runId":self.run,"items":[entry]}))?;
            let [reply]: [Value; 1] =
                checked(api::submit_practice_subjective(path, lang, request)?, lang)?;
            reply
        } else {
            entry["runId"] = json!(self.run);
            entry["timeSpentMs"] =
                json!(u32::try_from(self.started.elapsed().as_millis()).unwrap_or(u32::MAX));
            checked(
                api::submit_practice_objective(path, lang, project(entry)?)?,
                lang,
            )?
        };
        if reply["runId"] != self.run || reply["itemId"] != self.item || reply["userAnswer"] != text
        {
            return Err("回执与当前作答不符，请重新读取练习。".into());
        }
        match (
            draft,
            reply["status"].as_str(),
            reply["gradingResult"]["isCorrect"].as_bool(),
        ) {
            (true, Some("DRAFT"), _) => Ok("本题草稿已保存".into()),
            (false, Some("GRADED"), Some(correct)) => Ok(if correct {
                "回答正确"
            } else {
                "本次未答对"
            }
            .into()),
            _ => Err("未收到有效的作答回执，请在练习记录中核对。".into()),
        }
    }
}
