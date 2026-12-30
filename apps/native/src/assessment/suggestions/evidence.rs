//! The local service owns all scoring and material exposure rules. A review link
//! points at an exact submitted item, never at a newly selected question.
use super::{Action, List, Route, Row, Score, Task, api};
use lexdistill_runtime::OWNER;
use lexdistill_storage::desktop::{
    cards::Language, evidence::PRACTICE_PAGE_SIZE, vocabulary::page::Counts,
};
use serde::Deserialize;
use std::path::Path;

pub mod focus;
mod records;
mod stages;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Page {
    Stages,
    Attempts(usize),
    Records(usize),
    Totals,
}

impl Page {
    pub fn title(self) -> &'static str {
        match self {
            Self::Stages => "分项进度",
            Self::Attempts(_) => "逐条作答依据",
            Self::Records(_) => "练习记录",
            Self::Totals => "来源与考点汇总",
        }
    }

    pub fn load(self, path: &Path, lang: Language) -> Result<List, String> {
        match self {
            Self::Stages => stages::load(path, lang),
            Self::Attempts(index) | Self::Records(index) => {
                records::attempts(path, lang, index, self)
            }
            Self::Totals => records::totals(path, lang),
        }
    }

    pub fn at(self, index: usize) -> Option<Self> {
        match self {
            Self::Attempts(_) => Some(Self::Attempts(index)),
            Self::Records(_) => Some(Self::Records(index)),
            _ => None,
        }
    }

    pub fn link(self) -> Action {
        Action::Open(Route::Evidence(self))
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Position {
    pub paper_id: String,
    pub ordinal: usize,
}
impl Position {
    fn link(self, page: Page) -> Action {
        Action::Open(Route::ReviewAnswer(self, page))
    }
}

fn source(key: &str, task: Option<&Task>) -> Result<String, String> {
    if let Some(task) = task {
        return task.label();
    }
    Ok(match key {
        "quiz" => "普通练习",
        "review" => "复习",
        "exam" => "考试专项",
        "reading" => "阅读",
        "generated" => "AI 出题",
        "writing" => "写作与翻译",
        _ => return Err("无法核对作答来源，请刷新。".into()),
    }
    .into())
}

fn skill(id: &str) -> &str {
    match id {
        "en.reading.contradiction_vs_missing" => "区分原文反驳与未提及",
        "en.reading.detail" | "jp.reading.detail" | "ko.reading.detail" => "阅读细节",
        "en.reading.comprehension" | "jp.reading.comprehension" | "ko.reading.comprehension" => {
            "阅读理解"
        }
        _ => id,
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Conditions {
    solo_new: Score,
    solo_known: Score,
    assisted: Score,
    unknown: Score,
}
impl Conditions {
    fn parts(&self) -> [(&'static str, &Score); 4] {
        [
            ("独立新材料", &self.solo_new),
            ("独立旧材料", &self.solo_known),
            ("使用帮助", &self.assisted),
            ("未声明", &self.unknown),
        ]
    }
}

fn scores<'a>(
    parts: impl IntoIterator<Item = (&'static str, &'a Score)>,
) -> Result<Vec<String>, String> {
    parts
        .into_iter()
        .filter(|(_, s)| s.total > 0 || s.correct > 0)
        .map(|(name, s)| {
            if s.correct > s.total {
                return Err("答题统计不一致，请刷新。".into());
            }
            Ok(format!("{name}{}", s.label()))
        })
        .collect()
}
