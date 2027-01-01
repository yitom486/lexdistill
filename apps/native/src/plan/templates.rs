//! Keep the exact snapshot as the optimistic lock. Editing the schedule or
//! order leaves existing block IDs, filters, and prior runs intact.
mod adjust;
use super::{Block, Header, Status, Template, describe};
use crate::{
    exercise::checked,
    study::project,
    workspace::{Action, List, Route, Row, new_id},
};
pub(crate) use adjust::adjustments;
use chrono::{Datelike, NaiveDate};
use lexdistill_runtime::{OWNER, curriculum as api};
use lexdistill_storage::desktop::{cards::Language, practice_plan::TemplateChange};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{path::Path, sync::Arc};

pub const DAYS: [&str; 7] = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
pub const KINDS: [(&str, &str); 8] = [
    ("QUIZ", "综合题"),
    ("VOCAB_REVIEW", "词汇复习"),
    ("VOCAB_NEW", "新词"),
    ("READING", "阅读"),
    ("CLOZE", "完形填空"),
    ("DICTATION", "听写"),
    ("TRANSLATION", "翻译"),
    ("WRITING", "写作"),
];

#[derive(Debug, PartialEq, Eq, Default, Clone, Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Schedule {
    #[default]
    Daily,
    Weekly {
        weekdays: Vec<usize>,
    },
}

impl Schedule {
    pub fn due(&self, date: NaiveDate) -> bool {
        match self {
            Self::Daily => true,
            Self::Weekly { weekdays } => {
                weekdays.contains(&(date.weekday().num_days_from_sunday() as usize))
            }
        }
    }
    pub fn label(&self) -> String {
        match self {
            Self::Daily => "每日".into(),
            Self::Weekly { weekdays } => [1, 2, 3, 4, 5, 6, 0]
                .into_iter()
                .filter(|n| weekdays.contains(n))
                .map(|n| DAYS[n])
                .collect::<Vec<_>>()
                .join("、"),
        }
    }
}

impl Block {
    fn default_grading(kind: &str) -> &'static str {
        if matches!(kind, "TRANSLATION" | "WRITING") {
            "AI_BATCH"
        } else {
            "AUTO_IMMEDIATE"
        }
    }
    pub fn new(kind: &str) -> Self {
        let grading = Self::default_grading(kind);
        Self {
            id: format!("blk_{}", new_id()),
            kind: kind.into(),
            count: 3,
            title: None,
            grading_mode: grading.into(),
            difficulty: None,
            other: Default::default(),
        }
    }
    pub fn limit(&self) -> usize {
        if self.grading_mode == "AI_BATCH" {
            20
        } else {
            30
        }
    }
}

#[derive(Clone)]
pub struct Draft {
    lang: Language,
    previous: Option<Arc<Value>>,
    pub body: Template,
}

pub fn open(path: &Path, lang: Language, id: Option<&str>) -> Result<Draft, String> {
    let Some(id) = id else {
        return Ok(Draft {
            lang,
            previous: None,
            body: Template {
                id: format!("ppt_{}", new_id()),
                revision: 0,
                name: String::new(),
                enabled: true,
                blocks: vec![Block::new("QUIZ")],
                schedule: Schedule::Daily,
            },
        });
    };
    let list: Vec<Value> = checked(api::practice_templates(path, lang)?, lang)?;
    let raw = list
        .into_iter()
        .find(|v| v["id"] == id)
        .ok_or("模板已移除，请返回模板管理。")?;
    Ok(Draft {
        lang,
        body: project(&raw)?,
        previous: Some(Arc::new(raw)),
    })
}

impl Draft {
    fn check_name(&self, path: &Path, lang: Language) -> Result<(), String> {
        if self.previous.is_some() || super::named_template(path, lang, &self.body.name)?.is_some()
        {
            return Err("已有同名练习计划，请修改名称或打开练习计划查看。".into());
        }
        Ok(())
    }
    fn validate(&self, lang: Language) -> Result<(), String> {
        let t = &self.body;
        if self.lang != lang {
            return Err("语种已切换，请重新打开模板。".into());
        }
        if t.name.trim().is_empty() {
            return Err("请填写模板名称。".into());
        }
        if let Schedule::Weekly { weekdays } = &t.schedule
            && weekdays.is_empty()
        {
            return Err("按周排程至少要选择一天。".into());
        }
        if t.blocks.is_empty()
            || t.blocks.len() > 8
            || t.blocks.iter().any(|b| !(1..=b.limit()).contains(&b.count))
        {
            return Err("请核对练习组数与题量。".into());
        }
        Ok(())
    }
    fn change(&self, lang: Language) -> Result<TemplateChange, String> {
        self.validate(lang)?;
        let t = &self.body;
        let previous = self.previous.as_deref().cloned();
        let mut template = if let Some(old) = &previous {
            old.clone()
        } else {
            let now = chrono::DateTime::from_timestamp_millis(lexdistill_runtime::now()?)
                .ok_or("请检查系统时间。")?
                .to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
            json!({"id":t.id,"language":lang,"userId":OWNER,"revision":0,"createdAt":now,"updatedAt":now})
        };
        template["name"] = json!(t.name.trim());
        template["blocks"] = json!(t.blocks);
        template["schedule"] = json!(t.schedule);
        template["enabled"] = json!(t.enabled);
        Ok(TemplateChange::Save { template, previous })
    }
}

pub enum Edit {
    Save(Draft),
    CreateNamed(Draft),
    Copy(Arc<Value>, String),
    Toggle(Arc<Value>, bool),
    Delete(Arc<Value>),
}

impl Edit {
    fn action(self) -> Action {
        Action::Template(Arc::new(self))
    }
    pub(crate) fn create_named(
        draft: Draft,
        path: &Path,
        lang: Language,
    ) -> Result<Action, String> {
        draft.validate(lang)?;
        draft.check_name(path, lang)?;
        Ok(Self::CreateNamed(draft).action())
    }
    pub fn save(draft: Draft) -> Action {
        Self::Save(draft).action()
    }
    pub fn commit(&self, path: &Path, lang: Language) -> Result<String, String> {
        let (change, message) = match self {
            Self::Save(d) | Self::CreateNamed(d) => {
                if matches!(self, Self::CreateNamed(_)) {
                    d.check_name(path, lang)?;
                }
                (d.change(lang)?, "模板与排程已保存。")
            }
            Self::Copy(t, id) => (
                TemplateChange::Copy {
                    previous: (**t).clone(),
                    id: id.clone(),
                },
                "已创建停用的副本。",
            ),
            Self::Toggle(t, enabled) => (
                TemplateChange::Toggle {
                    previous: (**t).clone(),
                    enabled: *enabled,
                },
                if *enabled {
                    "模板已启用。"
                } else {
                    "模板已停用。"
                },
            ),
            Self::Delete(t) => (
                TemplateChange::Delete {
                    previous: (**t).clone(),
                },
                "模板已删除，已有练习记录仍可查看。",
            ),
        };
        let (id, enabled) = match &change {
            TemplateChange::Save { template, .. } => {
                (template["id"].clone(), template["enabled"].as_bool())
            }
            TemplateChange::Copy { id, .. } => (json!(id), Some(false)),
            TemplateChange::Toggle { previous, enabled } => {
                (previous["id"].clone(), Some(*enabled))
            }
            TemplateChange::Delete { previous } => (previous["id"].clone(), None),
        };
        let result: Value = checked(api::change_practice_template(path, lang, change)?, lang)?;
        let valid = match enabled {
            Some(on) => {
                result["enabled"] == on
                    && result["language"] == json!(lang)
                    && result["userId"] == OWNER
            }
            None => result["deleted"] == true,
        };
        if result["id"] != id || !valid {
            return Err("模板回执不匹配，请刷新后核对。".into());
        }
        Ok(message.into())
    }
}

pub fn manage(path: &Path, lang: Language) -> Result<List, String> {
    let mut rows = Vec::new();
    let list: Vec<Value> = checked(api::practice_templates(path, lang)?, lang)?;
    for raw in list {
        let t: Template = project(&raw)?;
        let prev = Arc::new(raw);
        let state = if t.enabled { "已启用" } else { "已停用" };
        rows.push(
            Row::new(t.name, describe(&t.blocks))
                .note(format!("{state}   ·   {}", t.schedule.label()))
                .action("编辑", Action::Open(Route::Template(Some(t.id))))
                .action(
                    if t.enabled { "停用" } else { "启用" },
                    Edit::Toggle(prev.clone(), !t.enabled).action(),
                )
                .action(
                    "复制",
                    Edit::Copy(prev.clone(), format!("ppt_{}", new_id())).action(),
                )
                .action("删除…", Action::Open(Route::DeleteTemplate(prev))),
        );
    }
    Ok(List::new(
        "修改模板只影响以后的练习。副本默认停用。",
        "还没有模板。",
        rows,
    ))
}

pub fn deletion(raw: &Arc<Value>) -> Result<List, String> {
    let t: Template = project(&**raw)?;
    Ok(List::new(
        "删除后不能恢复模板，历史练习与作答会保留。",
        "",
        vec![
            Row::new(format!("删除「{}」？", t.name), describe(&t.blocks))
                .action("返回管理", Action::Open(Route::Templates))
                .action("确认删除", Edit::Delete(raw.clone()).action()),
        ],
    ))
}

pub fn scheduled(path: &Path, lang: Language, date: &str) -> Result<Vec<Row>, String> {
    let day = NaiveDate::parse_from_str(date, "%Y-%m-%d").map_err(|_| "计划日期不正确。")?;
    let templates: Vec<Value> = checked(api::practice_templates(path, lang)?, lang)?;
    let mut due = Vec::new();
    for raw in templates {
        let t: Template = project(&raw)?;
        if t.enabled && t.schedule.due(day) {
            due.push((t, raw));
        }
    }
    if due.is_empty() {
        return Ok(vec![]);
    }
    let runs: Vec<Header> = checked(api::practice_runs(path, lang)?, lang)?;
    let mut rows = Vec::new();
    for (t, raw) in due {
        let run = runs.iter().find(|r| {
            r.template_id.as_ref() == Some(&t.id)
                && r.status != Status::Abandoned
                && r.started_at.split_once('T').is_some_and(|(d, _)| d == date)
        });
        // A later template edit may change counts or reorder blocks. Only read
        // the frozen run on a revision mismatch, not for every scheduled entry.
        let detail = if let Some(r) = run.filter(|r| r.template_revision != Some(t.revision)) {
            let saved: super::Progress =
                checked(api::practice_run(path, lang, r.id.clone())?, lang)?;
            saved.run.verify(&r.id, lang, None)?;
            describe(&saved.run.blocks)
        } else {
            describe(&t.blocks)
        };
        let row = Row::new(t.name, detail);
        rows.push(if let Some(run) = run {
            let (note, label) = run.status.labels();
            row.note(note)
                .action(label, Action::Open(Route::Run(run.id.clone())))
        } else {
            row.note(t.schedule.label()).action(
                "按模板开始",
                Action::Run(super::Command::start(lang, Some(raw))),
            )
        });
    }
    Ok(rows)
}
