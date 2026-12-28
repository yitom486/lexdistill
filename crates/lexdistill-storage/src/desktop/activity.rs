use super::{Error, changed};
use chrono::NaiveDate;
use rusqlite::{OptionalExtension, Transaction, params};

struct Progress {
    quizzes: i64,
    cards: i64,
    streak: i64,
    max: i64,
    last: Option<String>,
}

pub(super) fn default_goal(lang: &str) -> Result<&'static str, Error> {
    match lang {
        "ja" => Ok("JLPT_N2"),
        "en" => Ok("CET6"),
        "ko" => Ok("TOPIK_I"),
        _ => Err(Error::Invalid),
    }
}

// An inactive language starts from its own defaults. Only the active language
// may inherit or update the main profile's totals and goals.
pub(super) fn ensure_profiles(
    tx: &Transaction<'_>,
    user: &str,
    lang: &str,
    iso: &str,
) -> Result<bool, Error> {
    let goal = default_goal(lang)?;
    let suffix = &user[user.char_indices().rev().nth(3).map_or(0, |(i, _)| i)..];
    tx.execute("INSERT INTO learner_profiles(user_id,display_name,target_language,study_goal,learner_level,overall_level,retention_rate,updated_at)
      VALUES (?1,?2,'en','CET6','NOVICE','待评测',1,?3) ON CONFLICT(user_id) DO NOTHING",
      params![user,format!("学员 {suffix}"),iso])?;
    let active: String = tx.query_row(
        "SELECT target_language FROM learner_profiles WHERE user_id=?1",
        [user],
        |r| r.get(0),
    )?;
    tx.execute("INSERT INTO learner_language_profiles (user_id,language,study_goal,learner_level,overall_level,
        overall_proficiency,streak_days,max_streak_days,last_active_date,retention_rate,daily_goal_quizzes,daily_goal_cards,
        daily_goal_new_words,word_level_filter_json,total_study_minutes,total_cards_reviewed,total_quizzes_answered,updated_at,conversation_goal)
      SELECT user_id,target_language,study_goal,learner_level,overall_level,overall_proficiency,streak_days,max_streak_days,
        last_active_date,retention_rate,daily_goal_quizzes,daily_goal_cards,daily_goal_new_words,word_level_filter_json,
        total_study_minutes,total_cards_reviewed,total_quizzes_answered,?2,study_goal='DAILY_CONVERSATION'
      FROM learner_profiles WHERE user_id=?1 ON CONFLICT(user_id,language) DO NOTHING",params![user,iso])?;
    if active != lang {
        tx.execute("INSERT INTO learner_language_profiles(user_id,language,study_goal,learner_level,overall_level,updated_at)
            VALUES(?1,?2,?3,'NOVICE','待评测',?4) ON CONFLICT(user_id,language) DO NOTHING",params![user,lang,goal,iso])?;
    }
    Ok(active == lang)
}

#[derive(Clone, Copy)]
pub(super) enum Kind {
    Cards,
    Quizzes,
    Resolved,
    Reading(u32),
    Assessment(u32),
    Listening(f64),
}

pub(super) fn record(
    tx: &Transaction<'_>,
    user: &str,
    lang: &str,
    date: NaiveDate,
    iso: &str,
    kind: Kind,
    expected: Option<u32>,
) -> Result<(), Error> {
    let active = ensure_profiles(tx, user, lang, iso)?;
    let today = date.to_string();
    let yesterday = date.pred_opt().ok_or(Error::Invalid)?.to_string();
    let mut profile = tx.query_row(
        "SELECT daily_goal_quizzes,daily_goal_cards,streak_days,max_streak_days,last_active_date
        FROM learner_language_profiles WHERE user_id=?1 AND language=?2",
        params![user, lang],
        |r| {
            Ok(Progress {
                quizzes: r.get(0)?,
                cards: r.get(1)?,
                streak: r.get(2)?,
                max: r.get(3)?,
                last: r.get(4)?,
            })
        },
    )?;
    let (quizzes, cards, was_complete): (u32, u32, bool) = tx
        .query_row(
            "SELECT quizzes_count,cards_reviewed_count,is_goal_completed FROM study_activity_logs
        WHERE user_id=?1 AND language=?2 AND activity_date=?3",
            params![user, lang, today],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?
        .unwrap_or_default();
    // A manual retry carries the original count for just the selected counter.
    // Real ratings have already checked the card revision in this transaction.
    let (add_cards, add_quizzes, original) = match kind {
        Kind::Cards => (1, 0, cards),
        Kind::Quizzes => (0, 1, quizzes),
        Kind::Resolved | Kind::Listening(_) => (0, 0, 0),
        Kind::Reading(n) | Kind::Assessment(n) => (0, n, quizzes),
    };
    if expected.is_some_and(|count| count != original) {
        return Err(Error::Stale);
    }
    let cards = cards.checked_add(add_cards).ok_or(Error::Invalid)?;
    let quizzes = quizzes.checked_add(add_quizzes).ok_or(Error::Invalid)?;
    let complete = i64::from(quizzes) >= profile.quizzes && i64::from(cards) >= profile.cards;
    let first = complete && !was_complete;
    let ratio = (quizzes as f64 / profile.quizzes.max(1) as f64
        + cards as f64 / profile.cards.max(1) as f64)
        / 2.;
    let intensity = if ratio >= 1.5 {
        4
    } else if ratio >= 1. {
        3
    } else if ratio >= 0.5 {
        2
    } else if ratio == 0.0 && matches!(kind, Kind::Listening(_)) {
        0
    } else {
        1
    };
    if first {
        if profile.last.as_ref() == Some(&yesterday) {
            profile.streak = profile.streak.checked_add(1).ok_or(Error::Invalid)?;
        } else if profile.last.as_ref() != Some(&today) {
            profile.streak = 1;
        }
        profile.max = profile.max.max(profile.streak);
        profile.last = Some(today.clone());
    }
    let minutes = if let Kind::Listening(value) = kind {
        value
    } else {
        0.0
    };
    changed(tx.execute("UPDATE learner_language_profiles SET total_cards_reviewed=total_cards_reviewed+?7,
        total_study_minutes=total_study_minutes+?9,
        total_quizzes_answered=total_quizzes_answered+?8,
        streak_days=?3,max_streak_days=?4,last_active_date=?5,updated_at=?6 WHERE user_id=?1 AND language=?2",
        params![user,lang,profile.streak,profile.max,profile.last,iso,add_cards,add_quizzes,minutes])?)?;
    if active {
        mirror_profile(tx, user, lang, None)?;
    }
    // The published schema has a non-unique lookup index. Fail closed on duplicate logs.
    tx.execute(
        "INSERT INTO study_activity_logs(id,user_id,language,activity_date)
        SELECT 'act_'||lower(hex(randomblob(16))),?1,?2,?3 WHERE NOT EXISTS
        (SELECT 1 FROM study_activity_logs WHERE user_id=?1 AND language=?2 AND activity_date=?3)",
        params![user, lang, today],
    )?;
    changed(tx.execute("UPDATE study_activity_logs SET mistakes_resolved_count=mistakes_resolved_count+?11,
        reading_count=reading_count+?12,listening_minutes=listening_minutes+?13,
        cards_reviewed_count=?4,quizzes_count=?10,is_goal_completed=?5,
        intensity_level=?6,is_overtime_burst=?7,completed_at=CASE WHEN ?8 THEN ?9 ELSE completed_at END
        WHERE user_id=?1 AND language=?2 AND activity_date=?3",
        params![user,lang,today,cards,complete,intensity,ratio>=1.5,first,iso,quizzes,matches!(kind,Kind::Resolved),matches!(kind,Kind::Reading(_)),minutes])?)
}

pub(super) fn mirror_profile(
    tx: &Transaction<'_>,
    user: &str,
    lang: &str,
    name: Option<&str>,
) -> Result<(), Error> {
    changed(tx.execute("UPDATE learner_profiles AS p SET target_language=l.language,display_name=COALESCE(?3,p.display_name),
          study_goal=l.study_goal,learner_level=l.learner_level,overall_level=l.overall_level,overall_proficiency=l.overall_proficiency,
          streak_days=l.streak_days,max_streak_days=l.max_streak_days,last_active_date=l.last_active_date,retention_rate=l.retention_rate,
          daily_goal_quizzes=l.daily_goal_quizzes,daily_goal_cards=l.daily_goal_cards,daily_goal_new_words=l.daily_goal_new_words,
          word_level_filter_json=l.word_level_filter_json,total_study_minutes=l.total_study_minutes,
          total_cards_reviewed=l.total_cards_reviewed,total_quizzes_answered=l.total_quizzes_answered,updated_at=l.updated_at
          FROM learner_language_profiles AS l WHERE p.user_id=?1 AND l.user_id=p.user_id AND l.language=?2",
          params![user,lang,name])?)
}
