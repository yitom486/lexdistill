//! A read-only view of existing activity. No transcript, prompt or second
//! learning database. Today's counts always come from the visible workspace.
use crate::{
    exercise::{self, Focus},
    profile::{self, Daily},
    study,
    workspace::{Panel, Route},
};
use lexdistill_storage::desktop::cards::Language;
use std::path::Path;

#[derive(Default, Clone, Copy)]
struct Stats {
    days: u32,
    cards: u64,
    quizzes: u64,
    readings: u64,
}
impl Stats {
    fn add(&mut self, d: &Daily) {
        self.days +=
            u32::from(d.cards_reviewed_count > 0 || d.quizzes_count > 0 || d.reading_count > 0);
        self.cards += u64::from(d.cards_reviewed_count);
        self.quizzes += u64::from(d.quizzes_count);
        self.readings += u64::from(d.reading_count);
    }
    fn summary(self) -> String {
        if self.days == 0 {
            return "近 30 天还没有复习、答题或阅读记录".into();
        }
        format!(
            "近 30 天有 {} 天练习记录  ·  复习 {} 次  ·  答题 {} 道  ·  阅读 {} 篇",
            self.days, self.cards, self.quizzes, self.readings
        )
    }
}

/// Reuse the home summary and skill comparison. Never persist a second copy.
pub fn tutor_summary(path: &Path, lang: Language) -> Result<String, String> {
    let mut stats = Stats::default();
    for day in profile::history(path, lang)? {
        stats.add(&day);
    }
    let mut summary = stats.summary();
    let lessons = lexdistill_runtime::catalog()?
        .lesson_summary(
            path,
            lexdistill_runtime::OWNER,
            lang,
            lexdistill_runtime::now()?,
        )
        .map_err(|_| "无法读取本机随堂记录，请重试。")?;
    if lessons.answered > 0 {
        summary.push_str(&format!(
            "\n近 30 天记录随堂练习 {} 组，首答正确 {} / {} 题，重练答对 {} 题。",
            lessons.sets, lessons.first_right, lessons.answered, lessons.corrected
        ));
    }
    if let Some(focus) = exercise::focus(path, lang)? {
        summary.push('\n');
        summary.push_str(&focus.reason);
    }
    Ok(summary)
}

pub struct Memory {
    past: Stats,
    focus: Option<Focus>,
    pub date: String,
    pub reviewed: u32,
    pub lesson_label: &'static str,
}

pub struct Advice {
    pub reason: String,
    pub summary: String,
    pub action: Option<(&'static str, Route)>,
}

impl Memory {
    pub fn read(path: &Path, lang: Language, date: String) -> Result<Self, String> {
        let days = profile::history(path, lang)?;
        if days.first().map(|d| &d.activity_date) != Some(&date) {
            return Err("学习日期已变化，请刷新首页。".into());
        }
        let mut past = Stats::default();
        for day in days.iter().skip(1) {
            past.add(day);
        }
        let focus = exercise::focus(path, lang)?;
        let today = &days[0];
        let signals = crate::pick::today::read(path, lang)?;
        Ok(Self {
            past,
            focus,
            date,
            reviewed: today.cards_reviewed_count,
            lesson_label: crate::pick::today::headline(today, &signals),
        })
    }

    // A saved rating updates the recommendation, not the previous days or quiz history.
    pub fn after_rating(mut self, path: &Path, today: &Daily) -> Result<Self, String> {
        let signals = crate::pick::today::read(path, today.language)?;
        self.reviewed = today.cards_reviewed_count;
        self.lesson_label = crate::pick::today::headline(today, &signals);
        Ok(self)
    }

    pub fn can_drill(&self) -> bool {
        self.focus.as_ref().is_some_and(|f| f.can_drill)
    }

    pub fn advice(&self, today: &Daily, queue: &study::Queue) -> Advice {
        let mut stats = self.past;
        stats.add(today);
        let summary = stats.summary();
        let (reason, action) = if let Some(focus) = &self.focus {
            let reason = focus.reason.clone();
            match &focus.question {
                Some(id) => (reason, Some(("练一道", Route::Question(id.clone())))),
                None => (reason, Some(("查看技能", Route::Main(Panel::Skills)))),
            }
        } else if queue.due > 0 {
            let reason = if stats.days == 0 {
                format!("先从 {} 张待复习卡片开始，翻面前试着回忆词义", queue.due)
            } else {
                format!("还有 {} 张待复习，先回忆再翻卡", queue.due)
            };
            (
                reason,
                (stats.days > 0).then_some(("查看记录", Route::Main(Panel::History))),
            )
        } else if today.is_goal_completed {
            (
                "已达到今日目标，可以回顾最近的学习记录".into(),
                Some(("查看历史", Route::Main(Panel::History))),
            )
        } else if stats.readings == 0 {
            (
                "近 30 天还没练过阅读，试一篇短文".into(),
                Some(("选篇阅读", Route::Main(Panel::Reading))),
            )
        } else if today.quizzes_count < today.daily_goal_quizzes {
            (
                format!(
                    "离今天的答题目标还差 {} 道",
                    today.daily_goal_quizzes - today.quizzes_count
                ),
                Some(("打开题库", Route::Main(Panel::Questions))),
            )
        } else {
            (
                "本轮没有到期卡片，可以挑几个新词".into(),
                Some(("挑选新词", Route::Main(Panel::Words))),
            )
        };
        Advice {
            reason,
            summary,
            action,
        }
    }
}
