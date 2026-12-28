//! Passive reports use one UTC instant and one SQLite snapshot, with no model or card seeding.
use super::{DailyTask, Error, Language, timestamp, with_activity, with_profile};
use crate::desktop::skills;
use rusqlite::{Transaction, params};
use serde::Serialize;
use std::path::Path;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    user_id: String,
    language: Language,
    source: &'static str,
    suggestions: Vec<Suggestion>,
    summary: String,
    generated_at: String,
}

#[derive(Serialize)]
#[serde(
    tag = "kind",
    rename_all = "SCREAMING_SNAKE_CASE",
    rename_all_fields = "camelCase"
)]
enum Suggestion {
    Weakness {
        skill_id: String,
        title: String,
        detail: String,
    },
    Plan {
        title: &'static str,
        detail: String,
    },
    Tip {
        title: &'static str,
        detail: String,
    },
    Encouragement {
        title: String,
        detail: &'static str,
    },
}

impl Suggestion {
    fn title(&self) -> &str {
        match self {
            Self::Weakness { title, .. } | Self::Encouragement { title, .. } => title,
            Self::Plan { title, .. } | Self::Tip { title, .. } => title,
        }
    }
}

// Analysis counts all schedules, including legacy cards with no due date. An invalid
// nonempty date or an unreadable unresolved mistake must never look like a zero.
pub(super) fn counts(
    tx: &Transaction<'_>,
    user: &str,
    lang: Language,
    now: &str,
) -> Result<(u32, u32), Error> {
    let (due, invalid): (u32, u32) = tx.query_row(
        "WITH cards AS (SELECT json_extract(fsrs,'$.dueAt') AS due
         FROM flashcards WHERE user_id=?1 AND language=?2)
         SELECT count(*) FILTER (WHERE due IS NULL OR due='' OR julianday(due)<=julianday(?3)),
                count(*) FILTER (WHERE due IS NOT NULL AND due!='' AND julianday(due) IS NULL)
         FROM cards",
        params![user, lang.code(), now],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    if invalid != 0 {
        return Err(Error::Invalid);
    }
    let (mistakes, invalid): (u32,u32) = tx.query_row(
        "SELECT count(*),count(*) FILTER (WHERE NOT json_valid(question) OR NOT json_valid(last_grading))
         FROM mistakes WHERE user_id=?1 AND language=?2 AND is_resolved=0",
        params![user,lang.code()], |r| Ok((r.get(0)?,r.get(1)?)),
    )?;
    if invalid != 0 {
        return Err(Error::Invalid);
    }
    Ok((due, mistakes))
}

fn suggestions(radar: &skills::Radar, day: &DailyTask, due: u32, mistakes: u32) -> Vec<Suggestion> {
    let mut items = Vec::new();
    for (id, name, metric) in radar.weaknesses().take(2) {
        let percent = (metric.proficiency * 100.).round() as u32;
        let errors = metric.consecutive_errors;
        items.push(Suggestion::Weakness {
            skill_id: id.into(),
            title: format!("攻克薄弱项 · {name}"),
            detail: format!("该技能熟练度 {percent}%，连续出错 {errors} 次。建议先看一句规则与例句，再做靶向练习，把结果写回学情雷达。"),
        });
    }
    if due > 0 {
        items.push(Suggestion::Plan {
            title: "复习到期闪卡",
            detail: format!("今日有 {due} 张到期卡片待复习，按 FSRS 处理可巩固已学词汇。"),
        });
    }
    if mistakes > 0 {
        items.push(Suggestion::Plan {
            title: "错题回炉",
            detail: format!("待攻克 {mistakes} 道错题；两连对即可出库，优先处理高频错因。"),
        });
    }
    let done = day.activity.quizzes_count;
    let goal = day.daily_goal_quizzes;
    if done < goal {
        items.push(Suggestion::Tip {
            title: "今日练习进度",
            detail: format!("今日已完成 {done}/{goal} 道练习，继续做题可写回技能雷达。"),
        });
    }
    if day.streak_days > 0 {
        items.push(Suggestion::Encouragement {
            title: format!("连续学习 {} 天", day.streak_days),
            detail: "保持节奏，每日小步推进比突击更有效。",
        });
    }
    items.truncate(5);
    items
}

pub fn analysis(path: &Path, user: &str, language: Language, ms: i64) -> Result<Report, Error> {
    let generated_at = timestamp(ms)?;
    with_profile(path, user, Some(language), ms, |tx, profile, date| {
        let day = with_activity(tx, profile, date)?.daily_task;
        let radar = skills::read_in(tx, user, language)?;
        let (due, mistakes) = counts(tx, user, language, &generated_at)?;
        let suggestions = suggestions(&radar, &day, due, mistakes);
        let summary = suggestions
            .first()
            .map(Suggestion::title)
            .unwrap_or("暂无紧急任务，可探索新内容或查词学新词。")
            .to_owned();
        Ok(Report {
            user_id: user.into(),
            language,
            source: "local-rules",
            suggestions,
            summary,
            generated_at,
        })
    })
}
