//! Read-only views of the practice and exam catalogues; never start a generator on open.
use crate::{
    study::project,
    workspace::{Action, List, Route, Row},
};
use lexdistill_runtime::curriculum;
use lexdistill_storage::desktop::{cards::Language, evidence::GenerationRead};
use serde::Deserialize;
use std::path::Path;

#[derive(Deserialize)]
struct Items<T> {
    data: Vec<T>,
}

pub fn history(path: &Path, lang: Language) -> Result<List, String> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Task {
        task_id: String,
        target_level: String,
        paper_count: u32,
        used_questions: u32,
        status: String,
    }
    let report: Items<Task> =
        project(curriculum::generation(path, lang, GenerationRead::List {})?)?;
    let rows = report
        .data
        .into_iter()
        .map(|task| {
            Row::new(
                task.target_level,
                format!(
                    "{} 道题   ·   {} 份试卷",
                    task.used_questions, task.paper_count
                ),
            )
            .note(task.status)
            .action("查看试卷", Action::Open(Route::Papers(task.task_id)))
        })
        .collect();
    Ok(List::new(
        "最近 50 次本地出题任务",
        "当前语种没有已保存的出题任务。",
        rows,
    ))
}

pub fn papers(path: &Path, lang: Language, id: &str) -> Result<List, String> {
    #[derive(Deserialize)]
    struct Detail {
        papers: Vec<Paper>,
        objective: Option<String>,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Paper {
        title: String,
        question_ids: Vec<String>,
    }
    let mut response =
        curriculum::generation(path, lang, GenerationRead::Task { task_id: id.into() })?;
    let data: Detail = project(response["data"].take())?;
    let rows = data
        .papers
        .into_iter()
        .map(|p| Row::new(p.title, format!("{} 道题", p.question_ids.len())))
        .collect();
    Ok(List::new(
        data.objective.unwrap_or_else(|| "试卷目录".into()),
        "本次任务没有已保存的试卷。",
        rows,
    ))
}
