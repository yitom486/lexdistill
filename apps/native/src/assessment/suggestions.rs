//! Recommendations come from the same local evidence as the other desktop host.
//! The only write is a confirmed, token-bound open of the exact listed origins.
use super::{Assistance, Mode, Open, Read, api, checked, open_request};
use crate::workspace::{Action, List, Route, Row, new_id};
use lexdistill_runtime::OWNER;
use lexdistill_storage::desktop::cards::Language;
use serde::{Deserialize, de::DeserializeOwned};
use serde_json::json;
use std::{path::Path, sync::Arc};

pub mod evidence;
mod reading;
pub use reading::report;

fn read<T: DeserializeOwned>(path: &Path, lang: Language, kind: Read) -> Result<T, String> {
    let report = api::assessment(path, lang, kind)?;
    if report["data"]["userId"] != OWNER || report["data"]["language"] != json!(lang) {
        return Err("练习建议与当前档案不符，请刷新。".into());
    }
    checked(report, lang)
}

#[derive(Deserialize)]
struct Today {
    day: String,
    result: Daily,
}

#[derive(Deserialize)]
#[serde(
    tag = "state",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum Daily {
    None,
    Suggested {
        plan: Box<Plan>,
    },
    Resume {
        paper_id: String,
    },
    Submitted {
        paper_id: String,
        assistance: Assistance,
        correct: u32,
        total: u32,
    },
}

#[derive(Deserialize)]
struct Next {
    plan: Option<Plan>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Plan {
    skill_id: String,
    #[serde(flatten)]
    task: Task,
    reason: String,
    recent: Score,
    #[serde(flatten)]
    status: Status,
}

#[derive(Deserialize)]
#[serde(
    tag = "status",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum Status {
    Short {
        available: u32,
    },
    Waiting {
        eligible_at: String,
    },
    Ready {
        token: String,
        items: Box<[Source; 3]>,
    },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Source {
    origin_id: String,
    external_id: String,
    label: String,
    revision: u32,
}

#[derive(Deserialize)]
struct Score {
    correct: u32,
    total: u32,
}
impl Score {
    fn label(&self) -> String {
        if self.total == 0 {
            "暂无记录".into()
        } else {
            format!("答对 {} / {}", self.correct, self.total)
        }
    }
}

fn utc(s: &str) -> Result<String, String> {
    chrono::DateTime::parse_from_rfc3339(s)
        .map(|d| d.to_utc().format("%Y-%m-%d %H:%M:%S UTC").to_string())
        .map_err(|_| "无法核对复测时间，请刷新。".to_string())
}

pub enum Start {
    Practice {
        lang: Language,
        day: Option<String>,
        token: String,
        origins: [String; 3],
        request: String,
    },
    Retry {
        lang: Language,
        mode: Mode,
        input: serde_json::Value,
    },
    Reading(String),
}

impl Start {
    pub fn execute(&self, path: &Path, lang: Language) -> Result<String, String> {
        match self {
            Self::Retry {
                lang: owner,
                mode,
                input,
            } => {
                if *owner != lang {
                    return Err("已切换语种，请重新核对错题。".into());
                }
                super::commit_open(
                    path,
                    lang,
                    *mode,
                    input,
                    super::Write::Retry {
                        input: input.clone(),
                    },
                )
            }
            Self::Reading(request) => Open {
                lang: Language::En,
                mode: Mode::Check,
                origins: vec![],
                request: request.clone(),
            }
            .execute(path, lang),
            Self::Practice {
                lang: owner,
                day,
                token,
                origins,
                request,
            } => {
                if *owner != lang {
                    return Err("已切换语种，请刷新练习建议。".into());
                }
                let mut input = json!({"requestId":request,"mode":Mode::Practice,"origins":origins,"practiceToken":token});
                if let Some(date) = day {
                    input["practiceDay"] = json!(date);
                }
                open_request(path, lang, Mode::Practice, input)
            }
        }
    }
}

#[derive(Deserialize)]
struct Task {
    kind: String,
    #[serde(rename = "type")]
    question: String,
    level: Option<String>,
}
impl Task {
    fn label(&self) -> Result<String, String> {
        let origin = match self.kind.as_str() {
            "bundled" => "内置小测",
            "file" => "导入题",
            "ai" => "已审核 AI 题",
            _ => return Err("无法识别题目来源。".into()),
        };
        let kind = match self.question.as_str() {
            "choice" => "选择题",
            "fill" => "填空题",
            _ => return Err("无法识别题型。".into()),
        };
        Ok(format!(
            "{origin} · {kind} · {}",
            self.level.as_deref().unwrap_or("未标注等级")
        ))
    }
}

impl Plan {
    fn offer(self, lang: Language, day: Option<String>, heading: &str) -> Result<Row, String> {
        let reason = match self.reason.as_str() {
            "practice" => "巩固薄弱项",
            "retest" => "换材料复测",
            "recheck" => "隔日重做仍错，换材料巩固",
            "transfer" => "原题重做正确，换材料验证",
            "transfer-practice" => "换材料后仍需巩固",
            "collect" => "补充独立作答样本",
            "unknown" => "尝试独立作答",
            _ => return Err("无法识别推荐理由，请刷新。".into()),
        };
        if self.task.kind == "bundled" {
            return Err("无法识别练习来源。".into());
        }
        let mut detail = format!("{}   ·   {}", self.skill_id, self.task.label()?);
        if self.recent.total > 0 {
            detail.push_str(&format!("   ·   最近{}", self.recent.label()));
        }
        let row = Row::new(format!("{heading}   ·   {reason}"), detail);
        Ok(match self.status {
            Status::Short { available } => {
                let note = if self.reason.starts_with("transfer") {
                    "未开卷、未存入原文库"
                } else {
                    "未开卷"
                };
                let row = row.note(format!(
                    "符合要求的{note}材料有 {available} / 3 篇。请补充同来源、考点、题型和等级的材料。"
                ));
                if self.task.kind == "file" {
                    row.action("导入题库", Action::Open(Route::QuestionImport))
                } else {
                    row.action("查看待审题", Action::Open(Route::Pending))
                }
            }
            Status::Waiting { eligible_at } => {
                row.note(format!("请在 {} 后刷新，再开卷复测。", utc(&eligible_at)?))
            }
            Status::Ready { token, items } => {
                let sources = items
                    .iter()
                    .enumerate()
                    .map(|(i, q)| {
                        format!(
                            "{}. {} · {} · 第 {} 版",
                            i + 1,
                            q.label,
                            super::question_label(&self.task.kind, &q.origin_id, &q.external_id),
                            q.revision
                        )
                    })
                    .collect::<Vec<_>>()
                    .join("\n");
                let open = Start::Practice {
                    lang,
                    day,
                    token,
                    origins: (*items).map(|q| q.origin_id),
                    request: new_id(),
                };
                row.note(sources)
                    .action("确认练习 3 题", Action::Recommended(Arc::new(open)))
            }
        })
    }
}

pub fn suggestions(path: &Path, lang: Language) -> Result<List, String> {
    let primary = crate::profile::load(path, None)?
        .profile
        .goals
        .target_language;
    let daily = if primary != lang {
        Row::new(
            "今日加练",
            "只为主语种提供今日加练。当前语种仍可查看下一组。",
        )
    } else {
        let Today { day, result } = read(path, lang, Read::Today)?;
        let heading = format!("今日加练   ·   {day} UTC");
        match result {
            Daily::None => Row::new(
                heading,
                "暂无加练任务。先从题库选择新材料，独立作答后交卷。",
            ),
            Daily::Suggested { plan } => plan.offer(lang, Some(day), &heading)?,
            Daily::Resume { paper_id } => Row::new(heading, "有一份尚未提交的加练试卷。")
                .action("继续作答", Action::Open(Route::Paper(paper_id))),
            Daily::Submitted {
                paper_id,
                assistance,
                correct,
                total,
            } => {
                let score = if total == 0 {
                    "本次没有可计入的题目".into()
                } else {
                    format!("有效题答对 {correct} / {total}")
                };
                Row::new(
                    heading,
                    format!("已交卷   ·   {}   ·   {score}", assistance.title()),
                )
                .action("查看复盘", Action::Open(Route::Paper(paper_id)))
            }
        }
    };
    let mut rows = vec![
        daily,
        Row::new(
            "推荐下一组",
            "从导入题或已审核 AI 题中挑选同类的 3 篇未开卷材料。",
        )
        .action("查看推荐", Action::Open(Route::NextPractice)),
    ];
    if lang == Language::En {
        rows.push(
            Row::new(
                "英语阅读检测",
                "查看独立首答、重做和复测时间，区分原文反驳与信息不足。",
            )
            .action("阅读报告", Action::Open(Route::ReadingReport)),
        );
    }
    rows.push(
        Row::new("分项进度", "按考点查看独立首答、跨日重练和换材料验证。")
            .action("查看进度", evidence::Page::Stages.link()),
    );
    rows.push(
        Row::new("作答依据", "按记录核对原题，或按来源与考点查看汇总。")
            .action("逐条查看", evidence::Page::Attempts(0).link())
            .action("按来源汇总", evidence::Page::Totals.link()),
    );
    Ok(List::new("仅使用本机记录，确认练习后才开卷。", "", rows))
}

pub fn next(path: &Path, lang: Language) -> Result<List, String> {
    let Next { plan } = read(path, lang, Read::Next)?;
    let rows = plan
        .map(|p| p.offer(lang, None, "下一组"))
        .transpose()?
        .into_iter()
        .collect();
    Ok(List::new(
        "优先巩固跨日重做仍错的考点。确认后才开卷。",
        "暂无需要推荐的分项，可以从题库自由选题。",
        rows,
    ))
}
