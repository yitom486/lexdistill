//! Small next steps use local daily targets. The tutor never supplies a count,
//! a destination, or a grade.
use super::{Choice, Drill, Kind, Language, Panel, Path, Route, Target, exercise, study};
use crate::profile::{self, Daily};

pub const MINUTES: u8 = 5;
pub const LIMIT: u32 = 5;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Task {
    Reviews(u32),
    Quiz,
}

#[derive(Clone)]
pub struct Goal {
    pub task: Task,
    lang: Language,
    date: String,
    completed: u32,
    target: u32,
}

pub fn review_count(day: &Daily, due: u32) -> u32 {
    day.daily_goal_cards
        .saturating_sub(day.cards_reviewed_count)
        .min(due)
        .min(LIMIT)
}

impl Goal {
    fn new(day: &Daily, task: Task) -> Self {
        let (completed, target) = match task {
            Task::Reviews(_) => (day.cards_reviewed_count, day.daily_goal_cards),
            Task::Quiz => (day.quizzes_count, day.daily_goal_quizzes),
        };
        Self {
            task,
            lang: day.language,
            date: day.activity_date.clone(),
            completed,
            target,
        }
    }
    pub fn matches(&self, day: &Daily, due: Option<u32>) -> bool {
        let now = Self::new(day, self.task);
        self.lang == day.language
            && self.date == day.activity_date
            && lexdistill_runtime::now()
                .ok()
                .and_then(chrono::DateTime::from_timestamp_millis)
                .is_some_and(|date| self.date == date.date_naive().to_string())
            && self.completed == now.completed
            && self.target == now.target
            && match self.task {
                Task::Reviews(n) => due.is_none_or(|d| review_count(day, d) == n),
                Task::Quiz => true,
            }
    }
}

pub(super) fn suggest(path: &Path, lang: Language) -> Result<Vec<Choice>, String> {
    let day = profile::load(path, Some(lang))?.daily_task;
    let due = study::queue(path, lang)?.due;
    let count = review_count(&day, due);
    if count > 0 {
        let goal = Goal::new(&day, Task::Reviews(count));
        return Ok(vec![Choice {
            title: format!("复习 {count} 次，先回忆再翻面"),
            reason: format!(
                "今日已复习 {} / {} 次，当前有 {due} 张到期。",
                goal.completed, goal.target
            ),
            target: Target::Daily(goal, Route::Main(Panel::Review)),
        }]);
    }
    let goal = Goal::new(&day, Task::Quiz);
    let left = goal.target.saturating_sub(goal.completed);
    if left == 0 {
        return Err(if day.cards_reviewed_count >= day.daily_goal_cards {
            "今日复习和答题目标已完成，可以休息了。"
        } else {
            "今日答题目标已完成，暂时没有到期卡片。稍后再来吧。"
        }
        .into());
    }
    let spec = if exercise::focus(path, lang)?.is_some_and(|f| f.can_drill) {
        Drill::personal(MINUTES)
    } else {
        Drill::general(MINUTES)
    };
    let mut items = Kind::Drill(spec).choices(path, lang)?;
    items.truncate(left.min(LIMIT) as usize);
    let n = items.len();
    for item in &mut items {
        let Target::Page(Route::Question(id)) = &item.target else {
            return Err("题目已变化，请重新预览。".into());
        };
        item.target = Target::Daily(goal.clone(), Route::Question(id.clone()));
        item.reason = format!("今日还差 {left} 题，先练 {n} 题。{}", item.reason);
    }
    Ok(items)
}
