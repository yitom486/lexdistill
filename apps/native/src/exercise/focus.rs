//! Compare equal samples of saved attempts, never inferred session boundaries.
use super::{Language, List, Metrics, Path, Question, project, questions, skills, weaknesses};
use skills::QuizOutcome;

pub struct Focus {
    pub reason: String,
    pub question: Option<String>,
    pub can_drill: bool,
}

struct Selection {
    reason: String,
    items: Vec<Question>,
    recent: bool,
}

pub fn focus(path: &Path, lang: Language) -> Result<Option<Focus>, String> {
    Ok(select(path, lang)?.map(|s| Focus {
        reason: s.reason,
        question: s.items.first().map(|q| q.id.clone()),
        can_drill: s.recent && s.items.len() > 1,
    }))
}

pub fn personal_bank(path: &Path, lang: Language) -> Result<List, String> {
    let selected = select(path, lang)?
        .filter(|s| s.recent && !s.items.is_empty())
        .ok_or("近 30 天还没有同一技能的 3 次可用作答。可先从题库连练开始。")?;
    let mut list = super::question_list(selected.items);
    list.description = selected.reason;
    Ok(list)
}

fn area(dimension: &str) -> &'static str {
    match dimension {
        "READING" => "阅读",
        "VOCABULARY" => "词汇",
        "GRAMMAR" => "语法",
        "NUANCE_PRAGMATIC" => "语用",
        "LISTENING" => "听力",
        _ => "技能",
    }
}

fn select(path: &Path, lang: Language) -> Result<Option<Selection>, String> {
    let (radar, weak) = weaknesses(path, lang)?;
    let metrics: Metrics = project(radar)?;
    if metrics.all_metrics.is_empty() {
        return Ok(None);
    }
    let outcomes = skills::recent_quizzes(
        path,
        lexdistill_runtime::OWNER,
        lang,
        lexdistill_runtime::now()?,
    )
    .map_err(|_| "无法读取最近的题库记录，请重试。")?;
    if weak.is_empty() && outcomes.len() < 3 {
        return Ok(None);
    }
    let mut bank = questions(path, lang)?;
    let mut by_skill = std::collections::HashMap::<&str, Vec<&QuizOutcome>>::new();
    for outcome in &outcomes {
        by_skill.entry(&outcome.skill).or_default().push(outcome);
    }
    // Among playable skills with enough evidence, prefer more recent errors.
    // Break ties by recency. Keep the radar fallback for sparse histories.
    let best = metrics
        .all_metrics
        .iter()
        .filter_map(|metric| {
            let history = by_skill.get(metric.id.as_str())?;
            let recent = history.get(..3)?;
            if !metric
                .id
                .starts_with(crate::assessment::syllabus::skill_prefix(lang))
                || !bank.iter().any(|q| q.tested_skill == metric.id)
            {
                return None;
            }
            let right = recent.iter().filter(|a| a.correct).count();
            let position = outcomes.iter().position(|a| a.skill == metric.id)?;
            Some((right, position, metric, history))
        })
        .min_by_key(|(right, position, ..)| (*right, *position));
    if let Some((right, _, metric, history)) = best {
        bank.retain(|q| q.tested_skill == metric.id);
        // The most recent result supersedes older misses for the same item.
        bank.sort_by_key(|q| {
            let last = history.iter().position(|a| a.question == q.id);
            match last {
                None => (u8::from(right < 2), 0),
                Some(i) if !history[i].correct => (u8::from(right >= 2), i),
                Some(i) => (2, usize::MAX - i),
            }
        });
        let previous = history
            .get(3..6)
            .map(|older| {
                let n = older.iter().filter(|a| a.correct).count();
                format!("此前 3 次答对 {n} 次，")
            })
            .unwrap_or_default();
        let activity = if right < 2 {
            "先巩固"
        } else if bank.len() > 1 {
            "换题检验"
        } else {
            "再练习"
        };
        let label = area(&metric.dimension);
        let reason =
            format!("{activity}{label} · 近 30 天该技能{previous}最近 3 次答对 {right} 次");
        return Ok(Some(Selection {
            reason,
            items: bank,
            recent: true,
        }));
    }
    let Some(first) = weak.first() else {
        return Ok(None);
    };
    let metric = metrics
        .all_metrics
        .iter()
        .find(|m| m.id == first.skill_id)
        .ok_or("技能记录不完整，请刷新。")?;
    bank.retain(|q| q.tested_skill == first.skill_id);
    let reason = format!(
        "先巩固{}，这项技能累计答对 {} / {} 道",
        area(&metric.dimension),
        first.correct,
        first.attempts
    );
    Ok(Some(Selection {
        reason,
        items: bank,
        recent: false,
    }))
}
