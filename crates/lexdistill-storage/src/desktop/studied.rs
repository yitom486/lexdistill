//! Mark a card as studied without grading it or recording a new encounter.
use super::{
    Error,
    cards::Language,
    catalog::{Catalog, PrepareError},
    millis, timestamp,
};
use rusqlite::{OptionalExtension, params};
use serde::Serialize;
use std::path::Path;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StudyReceipt {
    user_id: String,
    language: Language,
    card_id: String,
    studied_at: String,
}

impl Catalog {
    pub fn mark_card_studied(
        &self,
        path: &Path,
        user: &str,
        language: Language,
        card_id: &str,
        now_ms: i64,
    ) -> Result<StudyReceipt, PrepareError> {
        self.mark_studied(path, user, Some(language), card_id, now_ms)
    }

    // Coach requests identify a card by ID. Resolve its language under the same
    // lock as the update, while desktop requests must also match the given track.
    pub(super) fn mark_studied(
        &self,
        path: &Path,
        user: &str,
        expected: Option<Language>,
        card_id: &str,
        now_ms: i64,
    ) -> Result<StudyReceipt, PrepareError> {
        if card_id.trim().is_empty() {
            return Err(Error::Invalid.into());
        }
        let now = timestamp(now_ms)?;
        self.checked_write(path, user, |tx| {
            let written = tx.execute(
                "UPDATE flashcards SET studied_at=?4
                 WHERE id=?1 AND user_id=?2 AND (?3 IS NULL OR language=?3) AND studied_at IS NULL",
                params![card_id, user, expected.map(Language::code), now],
            )?;
            // A replay must return the first persisted time, including after a lost response.
            let (code, studied_at): (String, Option<String>) = tx
                .query_row(
                    "SELECT language,studied_at FROM flashcards WHERE id=?1 AND user_id=?2",
                    params![card_id, user],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()?
                .ok_or(Error::NotFound)?;
            if expected.is_some_and(|lang| lang.code() != code) {
                return Err(Error::NotFound);
            }
            let studied_at = studied_at.ok_or(Error::Invalid)?;
            if millis(&studied_at).is_none() || (written > 0 && studied_at != now) {
                return Err(Error::Invalid);
            }
            Ok(StudyReceipt {
                user_id: user.into(),
                language: Language::parse(&code)?,
                card_id: card_id.into(),
                studied_at,
            })
        })
    }
}
