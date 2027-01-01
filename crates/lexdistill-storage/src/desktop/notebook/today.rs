//! Only the excerpts needed for today's lesson leave the read transaction.
//! Never read submissions, answer keys, card backs or conversation history.
use super::{Catalog, Error, Language, Path, PrepareError, Snapshot, params, timestamp};
use crate::desktop::dictionary_lookup;
use rusqlite::OptionalExtension;

pub struct CompletedSet {
    pub topic: String,
    pub first_right: u8,
    pub corrected: u8,
}

pub struct PracticeSignals {
    pub recent: Vec<CompletedSet>,
    pub lessons: super::lessons::Summary,
    pub missed: Option<String>,
    pub again: Option<String>,
    pub repeated: Option<(String, String, u32)>,
}

impl Catalog {
    pub fn practice_signals(
        &self,
        path: &Path,
        user: &str,
        language: Language,
        now_ms: i64,
    ) -> Result<PracticeSignals, PrepareError> {
        let now = timestamp(now_ms)?;
        let since = |days: i64| {
            timestamp(
                now_ms
                    .checked_sub(days * 86_400_000)
                    .ok_or(Error::Invalid)?,
            )
        };
        self.checked_read(path, |tx| {
            let missed = tx.query_row(
                "SELECT question FROM mistakes
                 WHERE user_id=?1 AND language=?2 AND is_resolved=0
                 AND recorded_at BETWEEN ?3 AND ?4
                 ORDER BY recorded_at DESC, rowid DESC LIMIT 1",
                params![user, language.code(), since(30)?, now],
                |row| row.get::<_, String>(0),
            ).optional()?.map(|raw| {
                let q: Snapshot = serde_json::from_str(&raw).map_err(|_| Error::Invalid)?;
                Ok::<_,Error>(if q.content.trim().is_empty() { q.prompt.unwrap_or_default() } else { q.content })
            }).transpose()?;
            // A later rating supersedes Again, including a second rating on the same day.
            let again = tx.query_row(
                "WITH ranked AS (
                    SELECT card_id, rating, evaluated_at, rowid AS seq,
                           row_number() OVER (PARTITION BY card_id ORDER BY evaluated_at DESC,rowid DESC) AS rn
                    FROM review_schedule_events
                    WHERE user_id=?1 AND language=?2 AND evaluated_at BETWEEN ?3 AND ?4
                )
                SELECT substr(c.front,1,240) FROM ranked r JOIN flashcards c ON c.id=r.card_id
                WHERE r.rn=1 AND r.rating='AGAIN' AND c.user_id=?1 AND c.language=?2
                  AND trim(c.front)<>''
                ORDER BY r.evaluated_at DESC, r.seq DESC LIMIT 1",
                params![user,language.code(),since(7)?,now],
                |row| row.get(0),
            ).optional()?;
            let repeated = dictionary_lookup::practice::repeated(tx,user,language)?;
            let lessons = super::lessons::summary(tx,user,language,now_ms)?;
            let recent = if lessons.answered >= 3 {
                completed_sets(tx, user, language, now_ms)?
            } else {
                Vec::new()
            };
            Ok(PracticeSignals { missed, again, repeated, lessons, recent })
        })
    }
}

// The third insert completes a set. A retry updates an existing row, so it
// cannot move an older set ahead of newer completions or count as a new set.
fn completed_sets(
    db: &rusqlite::Connection,
    user: &str,
    language: Language,
    now: i64,
) -> rusqlite::Result<Vec<CompletedSet>> {
    let from = now.saturating_sub(super::lessons::WINDOW_MS);
    let mut query = db.prepare(
        "SELECT topic, sum(first_correct), sum(correct-first_correct)
         FROM native_lesson_steps_v1
         WHERE user_id=?1 AND language=?2 AND updated_ms BETWEEN ?3 AND ?4
         GROUP BY turn, topic HAVING count(*)=3
         ORDER BY max(rowid) DESC LIMIT 2",
    )?;
    query
        .query_map(params![user, language.code(), from, now], |r| {
            Ok(CompletedSet {
                topic: r.get(0)?,
                first_right: r.get(1)?,
                corrected: r.get(2)?,
            })
        })?
        .collect()
}
