//! Optional native lesson progress. The transcript is never a foreign key.
//! v1 stores labels, a plan fingerprint and answer indices, not messages or question text.
use super::{Catalog, Error, Language, Path, PrepareError, params};
use rusqlite::Connection;

const INSTALL: &str = "
CREATE TABLE IF NOT EXISTS native_lesson_steps_v1 (
    user_id TEXT NOT NULL, language TEXT NOT NULL,
    turn BLOB NOT NULL CHECK(length(turn)=16), step INTEGER NOT NULL CHECK(step BETWEEN 0 AND 2),
    signature BLOB NOT NULL CHECK(length(signature)=32), topic TEXT NOT NULL, focus TEXT NOT NULL,
    choice INTEGER NOT NULL CHECK(choice BETWEEN 0 AND 2),
    first_correct INTEGER NOT NULL CHECK(first_correct IN (0,1)),
    correct INTEGER NOT NULL CHECK(correct IN (0,1)),
    attempts INTEGER NOT NULL CHECK(attempts>0), updated_ms INTEGER NOT NULL,
    PRIMARY KEY(user_id,language,turn,step)
);
CREATE INDEX IF NOT EXISTS idx_native_lesson_recent_v1
ON native_lesson_steps_v1(user_id,language,updated_ms);";

pub struct Lesson {
    pub turn: [u8; 16],
    pub signature: [u8; 32],
    pub topic: String,
    pub focuses: [String; 3],
    pub solutions: [usize; 3],
}

pub struct Check {
    pub step: usize,
    pub choice: usize,
    pub expected_attempts: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Mark {
    pub choice: usize,
    pub attempts: u32,
    pub first_correct: bool,
}

pub type Marks = [Option<Mark>; 3];

fn installed(db: &Connection) -> rusqlite::Result<bool> {
    db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='native_lesson_steps_v1'")?
        .exists([])
}

impl Lesson {
    fn marks(&self, db: &Connection, user: &str, lang: Language) -> Result<Marks, Error> {
        let valid = |s: &str, max| {
            !s.trim().is_empty() && s.chars().count() <= max && !s.chars().any(char::is_control)
        };
        if self.turn == [0; 16]
            || !valid(&self.topic, 32)
            || self.focuses.iter().any(|f| !valid(f, 16))
            || self.solutions.iter().any(|s| *s >= 3)
        {
            return Err(Error::Invalid);
        }
        let mut marks = [None; 3];
        if !installed(db)? {
            return Ok(marks);
        }
        let mut q = db.prepare(
            "SELECT step,signature,topic,focus,choice,attempts,first_correct,correct
            FROM native_lesson_steps_v1 WHERE user_id=?1 AND language=?2 AND turn=?3 ORDER BY step",
        )?;
        let mut rows = q.query(params![user, lang.code(), self.turn])?;
        let mut i = 0;
        while let Some(row) = rows.next()? {
            if i >= 3
                || usize::from(row.get::<_, u8>(0)?) != i
                || row.get::<_, Vec<u8>>(1)? != self.signature
                || row.get::<_, String>(2)? != self.topic
                || row.get::<_, String>(3)? != self.focuses[i]
            {
                return Err(Error::Stale);
            }
            let mark = Mark {
                choice: usize::from(row.get::<_, u8>(4)?),
                attempts: row.get(5)?,
                first_correct: row.get(6)?,
            };
            let correct = mark.choice == self.solutions[i];
            if mark.attempts == 0
                || mark.choice >= 3
                || row.get::<_, bool>(7)? != correct
                || mark.first_correct != (mark.attempts == 1 && correct)
            {
                return Err(Error::Invalid);
            }
            marks[i] = Some(mark);
            i += 1;
        }
        Ok(marks)
    }
}

impl Catalog {
    pub fn lesson_summary(
        &self,
        path: &Path,
        user: &str,
        lang: Language,
        now: i64,
    ) -> Result<Summary, PrepareError> {
        self.checked_read(path, |tx| Ok(summary(tx, user, lang, now)?))
    }

    pub fn lesson_marks(
        &self,
        path: &Path,
        user: &str,
        lang: Language,
        lesson: &Lesson,
    ) -> Result<Marks, PrepareError> {
        self.checked_read(path, |tx| Ok(lesson.marks(tx, user, lang)?))
    }

    pub fn check_lesson(
        &self,
        path: &Path,
        user: &str,
        lang: Language,
        lesson: &Lesson,
        check: Check,
        now_ms: i64,
    ) -> Result<Mark, PrepareError> {
        self.checked_write(path, user, |tx| {
            let Check {
                step,
                choice,
                expected_attempts,
            } = check;
            if step >= 3 || choice >= 3 || chrono::DateTime::from_timestamp_millis(now_ms).is_none()
            {
                return Err(Error::Invalid);
            }
            let marks = lesson.marks(tx, user, lang)?;
            let attempts = expected_attempts.checked_add(1).ok_or(Error::Invalid)?;
            let correct = choice == lesson.solutions[step];
            let mut mark = Mark {
                choice,
                attempts,
                first_correct: correct,
            };
            if let Some(old) = marks[step] {
                // The previous check might have committed before its receipt arrived.
                if old.attempts == attempts && old.choice == choice {
                    return Ok(old);
                }
                if old.attempts != expected_attempts
                    || old.choice == lesson.solutions[step]
                    || marks.contains(&None)
                {
                    return Err(Error::Stale);
                }
                mark.first_correct = old.first_correct;
                let updated = tx.execute(
                    "UPDATE native_lesson_steps_v1
                     SET choice=?5, correct=?6, attempts=?7, updated_ms=?8
                     WHERE user_id=?1 AND language=?2 AND turn=?3 AND step=?4",
                    params![
                        user,
                        lang.code(),
                        lesson.turn,
                        step as u8,
                        choice as u8,
                        correct,
                        attempts,
                        now_ms
                    ],
                )?;
                super::changed(updated)?;
            } else {
                if expected_attempts != 0 || marks.iter().position(Option::is_none) != Some(step) {
                    return Err(Error::Stale);
                }
                if step == 0 {
                    tx.execute_batch(INSTALL)?;
                }
                let inserted = tx.execute(
                    "INSERT INTO native_lesson_steps_v1
                     (user_id,language,turn,step,signature,topic,focus,choice,
                      first_correct,correct,attempts,updated_ms)
                     VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?9,1,?10)",
                    params![
                        user,
                        lang.code(),
                        lesson.turn,
                        step as u8,
                        lesson.signature,
                        lesson.topic,
                        lesson.focuses[step],
                        choice as u8,
                        correct,
                        now_ms
                    ],
                )?;
                super::changed(inserted)?;
            }
            Ok(mark)
        })
    }
}

pub(super) const WINDOW_MS: i64 = 30 * 86_400_000;

pub struct WeakPoint {
    pub topic: String,
    pub focus: String,
    pub missed_sets: u32,
}

#[derive(Default)]
pub struct Summary {
    pub sets: u32,
    pub answered: u32,
    pub first_right: u32,
    pub corrected: u32,
    pub weak: Option<WeakPoint>,
}

pub(super) fn summary(
    db: &Connection,
    user: &str,
    lang: Language,
    now: i64,
) -> Result<Summary, Error> {
    use rusqlite::OptionalExtension;
    if !installed(db)? {
        return Ok(Summary::default());
    }
    let from = now.saturating_sub(WINDOW_MS);
    let args = params![user, lang.code(), from, now];
    let mut result = db.query_row(
        "SELECT count(DISTINCT turn), count(*), coalesce(sum(first_correct),0),
                coalesce(sum(correct-first_correct),0)
         FROM native_lesson_steps_v1
         WHERE user_id=?1 AND language=?2 AND updated_ms BETWEEN ?3 AND ?4",
        args,
        |r| {
            Ok(Summary {
                sets: r.get(0)?,
                answered: r.get(1)?,
                first_right: r.get(2)?,
                corrected: r.get(3)?,
                weak: None,
            })
        },
    )?;
    // Count distinct lessons, not repeated checks. A newer successful lesson
    // on the same topic and focus retires the older suggestion.
    let priority = "WITH by_turn AS (
            SELECT topic,focus,turn,min(correct) AS solved, min(first_correct) AS first_try,
                max(updated_ms) AS updated, max(rowid) AS seq
            FROM native_lesson_steps_v1
            WHERE user_id=?1 AND language=?2 AND updated_ms BETWEEN ?3 AND ?4
            GROUP BY topic,focus,turn
        ), ranked AS (
            SELECT *, row_number() OVER (PARTITION BY topic,focus ORDER BY updated DESC,seq DESC) AS pos,
            sum(1-first_try) OVER (PARTITION BY topic,focus) AS missed
            FROM by_turn
        )
        SELECT topic,focus,missed FROM ranked WHERE pos=1 AND solved=0
        ORDER BY missed DESC,updated DESC,seq DESC LIMIT 1";
    result.weak = db
        .query_row(priority, args, |r| {
            Ok(WeakPoint {
                topic: r.get(0)?,
                focus: r.get(1)?,
                missed_sets: r.get(2)?,
            })
        })
        .optional()?;
    Ok(result)
}
