use crate::{
    profile::Daily,
    study::project,
    workspace::{Action, List, Panel, Route, Row, RowData},
};
use lexdistill_runtime::{curriculum, practice, review};
use lexdistill_storage::desktop::cards::Language;
use serde::Deserialize;
use std::path::Path;

pub fn plan(path: &Path, lang: Language) -> Result<List, String> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Plan {
        id: String,
        plan_date: String,
        completed_count: u32,
        steps: Vec<Step>,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Step {
        id: String,
        title: String,
        summary: String,
        course_unit_id: Option<String>,
        kind: String,
        navigate_to: String,
        target_count: Option<u32>,
        current_count: u32,
        progress_text: Option<String>,
        done: bool,
    }
    let plan: Plan = project(curriculum::daily_plan(path, lang, None)?)?;
    let summary = format!(
        "{}   ·   已完成 {} / {} 项",
        plan.plan_date,
        plan.completed_count,
        plan.steps.len()
    );
    let rows = plan
        .steps
        .into_iter()
        .map(|step| {
            let row = Row::new(step.title, step.summary);
            if step.done {
                return row.note("已完成");
            }
            let row = row.note(step.progress_text.unwrap_or_else(|| {
                format!(
                    "{} / {}",
                    step.current_count,
                    step.target_count.unwrap_or(1)
                )
            }));
            let row = if let Some(goal) = step.target_count.filter(|n| *n > 0) {
                row.with_data(RowData::Step {
                    current: step.current_count,
                    goal,
                })
            } else {
                row
            };
            let dest = match (step.kind.as_str(), step.navigate_to.as_str()) {
                ("NEW_WORDS", _) => match &step.course_unit_id {
                    Some(unit) => Route::Unit(unit.clone(), step.target_count.unwrap_or(1)),
                    None => Route::Main(Panel::Words),
                },
                (_, "KANA" | "HANGUL") => Route::Alphabet,
                (_, "CARDS") => Route::Main(Panel::Review),
                (_, "READING") => Route::Main(Panel::Reading),
                (_, "TEXTBOOK") => Route::Main(Panel::Books),
                (_, "MISTAKES") => Route::Main(Panel::Mistakes),
                (_, "RADAR") => Route::Main(Panel::Skills),
                (_, "PRACTICE_PLAN") => Route::Main(Panel::Plans),
                ("GRAMMAR", "QUIZ") => Route::Main(Panel::Lessons),
                (_, "QUIZ") => Route::Main(Panel::Questions),
                _ => return row.note("此活动需在原桌面版中完成。"),
            };
            let row = row.action("去学习", Action::Open(dest));
            if step.course_unit_id.is_some() {
                row
            } else {
                row.action(
                    "手动记为完成",
                    Action::FinishStep {
                        plan: plan.id.clone(),
                        date: plan.plan_date.clone(),
                        step: step.id,
                    },
                )
            }
        })
        .collect();
    Ok(List::new(summary, "今天没有待办事项。", rows))
}

pub fn skills(path: &Path, lang: Language) -> Result<List, String> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Radar {
        user_id: String,
        target_language: Language,
        all_metrics: Vec<Metric>,
        evidence: Evidence,
    }
    #[derive(Deserialize)]
    struct Evidence {
        attempts: u64,
        correct: u64,
        accuracy: Option<f64>,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Metric {
        name: String,
        total_attempts: u32,
        correct_attempts: u32,
        dimension: String,
    }
    let r: Radar = project(review::skill_radar(path, lang)?)?;
    let e = r.evidence;
    if r.user_id != lexdistill_runtime::OWNER
        || r.target_language != lang
        || e.correct > e.attempts
        || e.accuracy.is_some_and(|a| !(0.0..=1.0).contains(&a))
        || r.all_metrics
            .iter()
            .any(|m| m.correct_attempts > m.total_attempts)
        || e.accuracy.is_some() != (e.attempts != 0)
    {
        return Err("技能报告不完整，请刷新。".into());
    }
    let summary = match e.accuracy {
        Some(ratio) => format!(
            "正确率 {:.0}%   ·   答对 {} / {} 题",
            ratio * 100.,
            e.correct,
            e.attempts
        ),
        None => "待练习 · 尚无作答记录".into(),
    };
    let rows = r
        .all_metrics
        .into_iter()
        .map(|m| {
            let score = if m.total_attempts == 0 {
                "待练习".into()
            } else {
                format!(
                    "答对 {} / {} 题   ·   {:.0}%",
                    m.correct_attempts,
                    m.total_attempts,
                    100. * f64::from(m.correct_attempts) / f64::from(m.total_attempts)
                )
            };
            Row::new(m.name, score)
                .note(m.dimension)
                .with_data(RowData::Skill {
                    correct: m.correct_attempts,
                    attempts: m.total_attempts,
                })
        })
        .collect();
    Ok(List::new(summary, "完成阅读练习后可查看技能明细。", rows))
}

pub fn analysis(path: &Path, lang: Language) -> Result<List, String> {
    #[derive(Deserialize)]
    struct Report {
        summary: String,
        suggestions: Vec<Suggestion>,
    }
    #[derive(Deserialize)]
    struct Suggestion {
        title: String,
        detail: String,
    }
    let report: Report = project(review::learning_analysis(path, lang)?)?;
    let rows = report
        .suggestions
        .into_iter()
        .map(|s| Row::new(s.title, s.detail))
        .collect();
    Ok(List::new(report.summary, "还没有学习建议。", rows))
}

pub fn history(path: &Path, lang: Language) -> Result<List, String> {
    let mut days: Vec<Daily> = project(review::activity_history(path, lang, 30)?)?;
    days.sort_by(|a, b| b.activity_date.cmp(&a.activity_date));
    let rows = days
        .into_iter()
        .map(|d| {
            Row::new(
                d.activity_date,
                format!(
                    "复习 {} / {} 张    ·    答题 {} / {} 道    ·    阅读 {} 篇",
                    d.cards_reviewed_count,
                    d.daily_goal_cards,
                    d.quizzes_count,
                    d.daily_goal_quizzes,
                    d.reading_count
                ),
            )
            .note(if d.is_goal_completed { "已达标" } else { "" })
        })
        .collect();
    Ok(List::new("最近 30 天   ·   UTC", "还没有学习记录。", rows))
}

pub fn collections(path: &Path, lang: Language) -> Result<List, String> {
    #[derive(Deserialize)]
    struct Collections {
        collections: Vec<Set>,
    }
    #[derive(Deserialize)]
    struct Set {
        title: String,
        intent: String,
        id: String,
    }
    let report: Collections = project(practice::practice_collections(path, lang)?)?;
    let rows = report
        .collections
        .into_iter()
        .map(|s| Row::new(s.title, s.intent).action("打开", Action::Open(Route::Collection(s.id))))
        .collect();
    Ok(List::new(
        "从练习中挑选要复习的题目",
        "当前语种还没有练习队列。",
        rows,
    ))
}

pub fn items(path: &Path, lang: Language, id: &str) -> Result<List, String> {
    #[derive(Deserialize)]
    struct Items {
        items: Vec<Item>,
    }
    #[derive(Deserialize)]
    struct Item {
        id: String,
        question: Question,
    }
    let report: Items = project(practice::practice_items(path, lang, id.to_owned())?)?;
    let rows = report
        .items
        .into_iter()
        .map(|i| {
            Row::new(i.question.prompt, i.question.content)
                .action("转为卡片", Action::ToCard(id.to_owned(), i.id))
        })
        .collect();
    Ok(List::new("练习明细", "当前队列没有题目。", rows))
}

#[derive(Deserialize)]
struct Question {
    prompt: String,
    content: String,
}

pub fn records(path: &Path, lang: Language) -> Result<List, String> {
    #[derive(Deserialize)]
    struct History {
        observations: usize,
        entries: Vec<Entry>,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Entry {
        day: String,
        skill_id: String,
        total: u64,
        correct: Option<u64>,
    }
    let history: History = project(&curriculum::practice_history(path, lang, 0)?["data"])?;
    let rows = history
        .entries
        .into_iter()
        .map(|e| {
            Row::new(e.day, e.skill_id).note(e.correct.map_or_else(
                || format!("{} 题", e.total),
                |c| format!("答对 {c} / {}", e.total),
            ))
        })
        .collect();
    Ok(List::new(
        format!("最近 10 条   ·   共 {} 条练习记录", history.observations),
        "还没有练习记录。",
        rows,
    ))
}
