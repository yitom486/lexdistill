use super::{Deserialize, Error, Language, Transaction, params};
use lexdistill_core::skills::{Practice, Status};
use regex::Regex;
use rusqlite::OptionalExtension;
use std::collections::{HashMap, HashSet};
use std::sync::LazyLock;

pub(super) struct Signals {
    pub level: String,
    pub goal: String,
    pub conversation: bool,
    pub quizzes: u32,
    pub cards: u32,
    pub mistakes: u32,
    pub practice: Option<(u32, u32)>,
    pub weakness: Option<(String, String)>,
    pub book: Option<(String, Option<String>)>,
    pub activity: Activity,
    pub attempts: HashMap<String, u32>,
}
#[derive(Default)]
pub(super) struct Activity {
    pub quizzes: u32,
    pub cards: u32,
    pub reading: u32,
    pub mistakes: u32,
    pub alphabet: u32,
}
impl Signals {
    pub fn read(
        tx: &Transaction<'_>,
        user: &str,
        lang: Language,
        date: &str,
        now: &str,
        starter_due: u32,
    ) -> Result<Self, Error> {
        let code = lang.code();
        let (level, goal, conversation, quizzes, cards): (String, String, bool, u32, u32) = tx
            .query_row(
                "SELECT learner_level,study_goal,conversation_goal,daily_goal_quizzes,
             daily_goal_cards
             FROM learner_language_profiles
             WHERE user_id=?1 AND language=?2
             UNION ALL
             SELECT learner_level,study_goal,study_goal='DAILY_CONVERSATION',daily_goal_quizzes,daily_goal_cards
             FROM learner_profiles WHERE user_id=?1 AND target_language=?2
             LIMIT 1",
                params![user, code],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
            ).optional()?
            // Mirror ensure_profiles and SQLite defaults without creating either profile on preview.
            .unwrap_or(("NOVICE".into(),super::super::activity::default_goal(code)?.into(),false,5,10));
        let due: u32 = tx.query_row(
            "SELECT count(*)
             FROM (SELECT 1
             FROM flashcards
             WHERE user_id=?1
             AND language=?2
             AND julianday(coalesce(nullif(json_extract(fsrs,'$.dueAt'),''),?3))<=julianday(?3)
             LIMIT 200)",
            params![user, code, now],
            |r| r.get(0),
        )?;
        let mistakes = tx.query_row(
            "SELECT count(*)
             FROM mistakes
             WHERE user_id=?
             AND language=?
             AND is_resolved=0",
            params![user, code],
            |r| r.get(0),
        )?;
        let activity = tx
            .query_row(
                "SELECT quizzes_count,cards_reviewed_count,reading_count,
             mistakes_resolved_count,
             CASE WHEN language='ko' THEN hangul_count ELSE kana_count END
             FROM study_activity_logs
             WHERE user_id=?
             AND language=?
             AND activity_date=?",
                params![user, code, date],
                |r| {
                    Ok(Activity {
                        quizzes: r.get(0)?,
                        cards: r.get(1)?,
                        reading: r.get(2)?,
                        mistakes: r.get(3)?,
                        alphabet: r.get(4)?,
                    })
                },
            )
            .optional()?
            .unwrap_or_default();
        let mut attempts: HashMap<String, u32> = tx
            .prepare(
                "SELECT tested_skill_id,count(*)
             FROM quiz_attempts
             WHERE user_id=?
             AND language=?
             AND substr(created_at,1,10)=?
             GROUP BY tested_skill_id",
            )?
            .query_map(params![user, code, date], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<Result<_, _>>()?;
        let mut weakness = None;
        let mut stmt = tx.prepare(
            "SELECT skill_id,name,total_attempts,correct_attempts,consecutive_errors,
             proficiency,last_practiced_at
             FROM skill_metrics
             WHERE user_id=?
             AND language=?",
        )?;
        let mut rows = stmt.query(params![user, code])?;
        while let Some(row) = rows.next()? {
            let id: String = row.get(0)?;
            if alphabet(&id)
                && row
                    .get::<_, Option<String>>(6)?
                    .is_some_and(|at| at.starts_with(date))
            {
                attempts.entry(id.clone()).or_insert(1);
            }
            let metric = Practice {
                total_attempts: row.get(2)?,
                correct_attempts: row.get(3)?,
                consecutive_errors: row.get(4)?,
                proficiency: row.get(5)?,
            };
            if weakness.is_none() && metric.status().ok_or(Error::Invalid)? == Status::Weakness {
                weakness = Some((id, row.get(1)?));
            }
        }
        Ok(Self {
            book: if level == "NOVICE" {
                None
            } else {
                book(tx, user, code)?
            },
            practice: practice(tx, user, code, date)?,
            level,
            goal,
            conversation,
            quizzes: quizzes.max(1),
            cards: cards.max(1).min(due.max(starter_due)),
            mistakes,
            weakness,
            activity,
            attempts,
        })
    }
}

pub(super) fn alphabet(id: &str) -> bool {
    id.starts_with("jp.kana.") || id.starts_with("ko.hangul.")
}

fn practice(
    tx: &Transaction<'_>,
    user: &str,
    lang: &str,
    date: &str,
) -> Result<Option<(u32, u32)>, Error> {
    let active = tx
        .query_row(
            "SELECT id,blocks_json
             FROM practice_plan_runs
             WHERE user_id=?
             AND language=?
             AND NOT EXISTS (SELECT 1 FROM placement_exams p WHERE p.run_id=practice_plan_runs.id)
             AND status IN ('IN_PROGRESS','GRADING')
             ORDER BY started_at DESC
             LIMIT 1",
            params![user, lang],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
        )
        .optional()?;
    if let Some((id, raw)) = active {
        #[derive(Deserialize)]
        struct Block {
            count: u32,
        }
        let blocks: Vec<Block> = serde_json::from_str(&raw).map_err(|_| Error::Invalid)?;
        let total = blocks
            .iter()
            .try_fold(0u32, |sum, b| sum.checked_add(b.count))
            .ok_or(Error::Invalid)?;
        let submitted = tx.query_row(
            "SELECT count(DISTINCT item_id)
             FROM practice_item_attempts
             WHERE run_id=?
             AND status IN ('SUBMITTED','GRADED')",
            [id],
            |r| r.get(0),
        )?;
        return Ok(Some((submitted, total.max(1))));
    }
    let done: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1
             FROM practice_plan_runs
             WHERE user_id=?
             AND language=?
             AND NOT EXISTS (SELECT 1 FROM placement_exams p WHERE p.run_id=practice_plan_runs.id)
             AND status='COMPLETED'
             AND substr(completed_at,1,10)=?)",
        params![user, lang, date],
        |r| r.get(0),
    )?;
    Ok(done.then_some((1, 1)))
}

fn display(title: &str) -> Option<String> {
    static TOKEN: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"第\s*[0-9一二三四五六七八九十百]+\s*[課课]|(?:復習|复习)\s*[A-Z]|(?i-u:\b(?:lesson|unit)\s*\d+\b)").unwrap()
    });
    let title = title.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut tokens = TOKEN
        .find_iter(&title)
        .map(|m| m.as_str())
        .filter(|s| !s.contains('百'));
    let first = tokens.next()?;
    tokens.all(|s| s == first).then(|| first.to_owned())
}

// Only consume the stored locator and the matching lesson heading. Never infer a number from position.
fn book(
    tx: &Transaction<'_>,
    user: &str,
    lang: &str,
) -> Result<Option<(String, Option<String>)>, Error> {
    #[derive(Deserialize)]
    struct Locator {
        #[serde(rename = "lessonId")]
        id: String,
    }
    #[derive(Deserialize)]
    struct Lesson {
        id: String,
        title: String,
        #[serde(rename = "lessonNumber")]
        number: u32,
    }
    #[derive(Deserialize)]
    struct Book {
        lessons: Vec<Lesson>,
        #[serde(rename = "id")]
        _id: String,
        #[serde(rename = "title")]
        _title: String,
        #[serde(rename = "shortTitle")]
        _short: String,
    }
    let mut stmt = tx.prepare(
        "SELECT language,locator,title,ast_json
             FROM reading_positions p
             JOIN documents d ON d.id=p.document_id
             WHERE p.user_id=?1
             AND (d.user_id=?1 OR d.source_kind='curriculum_textbook')
             AND d.ast_json IS NOT NULL
             ORDER BY p.updated_at DESC
             LIMIT 10",
    )?;
    let mut rows = stmt.query([user])?;
    while let Some(row) = rows.next()? {
        if !row.get::<_, String>(0)?.eq_ignore_ascii_case(lang) {
            continue;
        }
        let Ok(loc) =
            serde_json::from_str::<Locator>(row.get_ref(1)?.as_str().map_err(|_| Error::Invalid)?)
        else {
            continue;
        };
        let Ok(ast) =
            serde_json::from_str::<Book>(row.get_ref(3)?.as_str().map_err(|_| Error::Invalid)?)
        else {
            continue;
        };
        let mut ids = HashSet::new();
        if loc.id.is_empty()
            || ast
                .lessons
                .iter()
                .any(|l| l.number == 0 || !ids.insert(&l.id))
        {
            continue;
        }
        if let Some(lesson) = ast.lessons.iter().find(|l| l.id == loc.id) {
            return Ok(Some((row.get(2)?, display(&lesson.title))));
        }
    }
    Ok(None)
}
