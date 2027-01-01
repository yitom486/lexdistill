use crate::study::project;
use lexdistill_runtime::{OWNER, review};
use lexdistill_storage::desktop::cards::Language;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::path::Path;

pub fn history(path: &Path, lang: Language) -> Result<Vec<Daily>, String> {
    let mut days: Vec<Daily> = project(review::activity_history(path, lang, 30)?)?;
    days.sort_by(|a, b| b.activity_date.cmp(&a.activity_date));
    let error = "学习历史不完整，请刷新。";
    let latest = days
        .first()
        .and_then(|d| d.activity_date.parse::<chrono::NaiveDate>().ok())
        .ok_or(error)?;
    if days.len() != 30
        || days.iter().enumerate().any(|(i, d)| {
            d.user_id != OWNER
                || d.language != lang
                || latest
                    .checked_sub_days(chrono::Days::new(i as u64))
                    .is_none_or(|date| date.to_string() != d.activity_date)
        })
    {
        return Err(error.into());
    }
    Ok(days)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    pub profile: Profile,
    pub daily_task: Daily,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    user_id: String,
    pub total_cards_reviewed: u32,
    pub total_quizzes_answered: u32,
    pub max_streak_days: u32,
    #[serde(flatten)]
    pub goals: Goals,
}

// The compare-and-set baseline intentionally excludes activity and totals.
#[derive(Deserialize, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Goals {
    pub display_name: String,
    pub target_language: Language,
    pub daily_goal_cards: u32,
    pub daily_goal_quizzes: u32,
    pub daily_goal_new_words: u32,
    pub study_goal: String,
    learner_level: String,
    conversation_goal: bool,
    exam_target_score: Option<f64>,
    exam_date: Option<String>,
    word_level_filter: Option<Vec<String>>,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Daily {
    user_id: String,
    pub(crate) language: Language,
    pub activity_date: String,
    pub cards_reviewed_count: u32,
    pub quizzes_count: u32,
    pub streak_days: u32,
    pub daily_goal_cards: u32,
    pub daily_goal_quizzes: u32,
    pub reading_count: u32,
    pub is_goal_completed: bool,
}

pub fn load(path: &Path, lang: Option<Language>) -> Result<Progress, String> {
    let p: Progress = project(review::learning_progress(path, lang)?)?;
    let g = &p.profile.goals;
    let d = &p.daily_task;
    if d.user_id != OWNER
        || p.profile.user_id != OWNER
        || d.language != g.target_language
        || lang.is_some_and(|l| l != d.language)
        || d.daily_goal_cards != g.daily_goal_cards
        || d.daily_goal_quizzes != g.daily_goal_quizzes
    {
        return Err("档案与今日进度不匹配，请重新读取。".into());
    }
    Ok(p)
}

#[derive(Clone)]
pub struct Settings {
    pub active: Language,
    pub expected: Goals,
}

impl Settings {
    pub fn open(path: &Path, expected: &Goals) -> Result<Self, String> {
        let active = load(path, None)?.profile.goals;
        if active.display_name != expected.display_name {
            return Err("档案已更新，请重新打开设置。".into());
        }
        Ok(Self {
            active: active.target_language,
            expected: expected.clone(),
        })
    }

    pub fn save(
        &self,
        path: &Path,
        lang: Language,
        name: &str,
        goals: [u32; 3],
    ) -> Result<(), String> {
        if self.expected.target_language != lang {
            return Err("档案已切换，请重新打开设置。".into());
        }
        let [cards, quizzes, words] = goals;
        let edit = project(json!({
            "activeLanguage":self.active, "expected":self.expected,
            "changes":{"displayName":name.trim(),"dailyGoalCards":cards,
                       "dailyGoalQuizzes":quizzes,"dailyGoalNewWords":words}
        }))?;
        review::save_profile(path, edit)?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn separate_goals_and_stale_edit() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("profile.db");
        let read = |l| load(&db, Some(l)).unwrap().profile.goals;
        let en = read(Language::En);
        let ja = read(Language::Ja);
        let expected = Settings::open(&db, &ja).unwrap();
        expected
            .save(&db, Language::Ja, "学员", [17, 6, 4])
            .unwrap();
        assert_eq!(read(Language::Ja).daily_goal_cards, 17);
        assert_eq!(read(Language::En).daily_goal_cards, en.daily_goal_cards);
        assert!(expected.save(&db, Language::Ja, "旧值", [2, 2, 2]).is_err());
        assert_eq!(read(Language::Ja).display_name, "学员");
    }
}
