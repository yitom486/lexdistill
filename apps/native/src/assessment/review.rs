//! Human decisions always refer to a specific version. The service checks
//! conflicts and blind-check receipts again inside the write transaction.
use super::{Read, Write, api, checked};
use crate::workspace::{Action, List, Route, Row, new_id};
use lexdistill_storage::desktop::cards::Language;
use serde::Deserialize;
use serde_json::json;
use std::{collections::HashSet, path::Path, sync::Arc};

#[derive(Deserialize)]
struct Pending {
    items: Vec<Draft>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Draft {
    version_id: String,
    content: Content,
    provenance: Source,
    conflict: Option<String>,
    blind: Option<Blind>,
}
#[derive(Deserialize)]
struct Blind {
    #[serde(rename = "modelId")]
    model: Option<String>,
    verdict: String,
    answer: Option<String>,
}
#[derive(Deserialize)]
struct Source {
    label: String,
    model: Option<String>,
    evidence: Option<Evidence>,
}
#[derive(Deserialize)]
struct Evidence {
    kind: String,
    quote: Option<String>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Content {
    skill_id: String,
    level: Option<String>,
    passage: Option<String>,
    prompt: String,
    options: Option<Vec<String>>,
    answer: Option<String>,
    answers: Option<Vec<String>>,
    explanation: String,
}

fn pending(path: &Path, lang: Language) -> Result<Vec<Draft>, String> {
    let result: Pending = checked(api::assessment(path, lang, Read::Pending)?, lang)?;
    Ok(result.items)
}

pub fn library(path: &Path, lang: Language) -> Result<List, String> {
    let mut seen = HashSet::new();
    let rows = pending(path, lang)?
        .into_iter()
        .filter(|q| seen.insert(q.version_id.clone()))
        .map(|q| {
            Row::new(
                q.content.prompt,
                format!("{}   ·   {}", q.content.skill_id, q.provenance.label),
            )
            .note(q.conflict.unwrap_or_default())
            .action("查看并审核", Action::Open(Route::Inspect(q.version_id)))
        })
        .collect();
    Ok(List::new(
        "待人工审核的 AI 题目。审核通过后才可选入试卷。",
        "当前语种没有待审核的题目。",
        rows,
    ))
}

impl Draft {
    fn rows(self, lang: Language) -> Result<List, String> {
        let content = self.content;
        let source = self.provenance;
        let mut rows = vec![
            Row::new(
                format!(
                    "{}   ·   {}",
                    content.skill_id,
                    content.level.as_deref().unwrap_or("未标注等级")
                ),
                source.label,
            )
            .note(source.model.unwrap_or_default()),
        ];
        if let Some(text) = content.passage {
            rows.push(Row::new("原文", text));
        }
        let choice = content.options.is_some();
        let options = content
            .options
            .unwrap_or_default()
            .into_iter()
            .enumerate()
            .map(|(i, t)| format!("{}   {t}", char::from(b'A' + i as u8)))
            .collect::<Vec<_>>()
            .join("\n");
        let answer = content
            .answer
            .or_else(|| content.answers.map(|a| a.join(" / ")))
            .ok_or("缺少参考答案。")?;
        rows.push(Row::new(content.prompt, options));
        rows.push(Row::new(
            format!("参考答案   {answer}"),
            content.explanation,
        ));
        let Some(evidence) = source.evidence else {
            return Ok(List::new("缺少题目依据，暂时不能审核。", "", rows));
        };
        let label = match evidence.kind.as_str() {
            "quote" => "原文引用",
            "gap" => "填空依据",
            "rule" => "规则判断",
            _ => "推断",
        };
        rows.push(Row::new(label, evidence.quote.unwrap_or_default()));
        let verdict = self.blind.as_ref().map(|b| b.verdict.as_str());
        let status = match verdict {
            None => "未做盲答",
            Some("agree") => "盲答一致",
            Some("cancelled") => "盲答已取消",
            Some("running") => "盲答进行中，请稍后刷新",
            Some("disagree") => "盲答不一致",
            Some("failed") => "盲答失败",
            Some("ambiguous") => "题意有歧义",
            Some("unsupported") => "缺少依据",
            Some("mismatch") => "考点不匹配",
            _ => "盲答结果未确认",
        };
        if choice
            && self.conflict.is_none()
            && matches!(verdict, None | Some("failed" | "cancelled"))
        {
            rows.push(
                Row::new("独立盲答", "仅发送原文、题干、选项和语种。").action(
                    "核对并盲答",
                    Action::Open(Route::Blind(self.version_id.clone())),
                ),
            );
        }
        let mut row = Row::new(status, self.conflict.clone().unwrap_or_default()).note(
            self.blind
                .as_ref()
                .map(|b| {
                    [
                        b.model.clone(),
                        b.answer.as_ref().map(|s| format!("盲答选项   {s}")),
                    ]
                    .into_iter()
                    .flatten()
                    .collect::<Vec<_>>()
                    .join("   ·   ")
                })
                .unwrap_or_default(),
        );
        let action = |approve: bool| {
            Action::Decide(Arc::new(Decision {
                lang,
                version: self.version_id.clone(),
                request: new_id(),
                target: Target::Pending { approve },
            }))
        };
        if self.conflict.is_none() && matches!(verdict, None | Some("agree" | "cancelled")) {
            row = row.action("审核通过", action(true));
        }
        if verdict != Some("running") {
            row = row.action("弃用此题", action(false));
        }
        rows.push(row);
        Ok(List::new(
            "核对原文、题目和答案。弃用后无法从待审列表恢复。",
            "",
            rows,
        ))
    }
}

pub fn inspect(path: &Path, lang: Language, id: &str) -> Result<List, String> {
    pending(path, lang)?
        .into_iter()
        .find(|d| d.version_id == id)
        .ok_or("题目状态已改变，请返回待审核列表。")?
        .rows(lang)
}

enum Target {
    Pending {
        approve: bool,
    },
    Submitted {
        paper: String,
        index: usize,
        restore: bool,
    },
}
pub struct Decision {
    lang: Language,
    version: String,
    request: String,
    target: Target,
}

impl super::Paper {
    pub fn evidence(&self, index: usize, key: &str) -> Result<Decision, String> {
        let q = self
            .items
            .get(index)
            .filter(|_| self.review.is_some())
            .ok_or("请先交卷。")?;
        let restore = match q.state.as_str() {
            "approved" => false,
            "excluded" => true,
            _ => return Err("当前题目状态不支持更改。".into()),
        };
        Ok(Decision {
            lang: self.language,
            version: q.version_id.clone(),
            request: format!("{key}-{index}"),
            target: Target::Submitted {
                paper: self.id.clone(),
                index,
                restore,
            },
        })
    }
}

impl Decision {
    pub fn commit(&self, path: &Path, lang: Language) -> Result<(String, Option<Route>), String> {
        if self.lang != lang {
            return Err("题目与当前语种不符。".into());
        }
        let mut input = json!({"requestId":self.request,"versionId":self.version});
        let (write, route, state, notice) = match &self.target {
            Target::Pending { approve } => {
                input["action"] = json!(if *approve { "approve" } else { "reject" });
                (
                    Write::Review { input },
                    Some(Route::Pending),
                    if *approve { "approved" } else { "excluded" },
                    if *approve {
                        "题目已通过审核。"
                    } else {
                        "已弃用此题。"
                    },
                )
            }
            Target::Submitted {
                paper,
                index,
                restore,
            } => {
                input["ordinal"] = json!(index);
                input["action"] = json!(if *restore { "restore" } else { "dispute" });
                (
                    Write::Evidence {
                        id: paper.clone(),
                        input,
                    },
                    // Preserve the source page and current question for a nested review.
                    None,
                    if *restore { "approved" } else { "excluded" },
                    if *restore {
                        "已恢复此题。"
                    } else {
                        "此版本已排除，保留原卷成绩。"
                    },
                )
            }
        };
        let r: serde_json::Value = checked(api::assessment_write(path, lang, write)?, lang)?;
        if r["versionId"] != self.version || r["requestId"] != self.request || r["state"] != state {
            return Err("审核回执不匹配，请刷新后核对。".into());
        }
        Ok((notice.into(), route))
    }
}
