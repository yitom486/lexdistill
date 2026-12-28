//! Mark a card as studied without grading it or recording a new encounter.
use super::{
    Error,
    cards::Language,
    catalog::{Catalog, PrepareError},
    millis, timestamp, writer,
};
use rusqlite::{OptionalExtension, TransactionBehavior, params};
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
        if user.trim().is_empty() || card_id.trim().is_empty() {
            return Err(Error::Invalid.into());
        }
        if !std::fs::symlink_metadata(path)?.is_file() {
            return Err(PrepareError::Version);
        }
        let mut db = writer(path)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        self.check(&tx)?;
        let now = timestamp(now_ms)?;
        let written = tx.execute(
            "UPDATE flashcards SET studied_at=?4
             WHERE id=?1 AND user_id=?2 AND language=?3 AND studied_at IS NULL",
            params![card_id, user, language.code(), now],
        )?;
        // A replay must return the first persisted time, including after a lost response.
        let studied_at = tx
            .query_row(
                "SELECT studied_at FROM flashcards WHERE id=?1 AND user_id=?2 AND language=?3",
                params![card_id, user, language.code()],
                |row| row.get::<_, Option<String>>(0),
            )
            .optional()?
            .ok_or(Error::NotFound)?
            .ok_or(Error::Invalid)?;
        if millis(&studied_at).is_none() || (written > 0 && studied_at != now) {
            return Err(Error::Invalid.into());
        }
        tx.commit()?;
        Ok(StudyReceipt {
            user_id: user.into(),
            language,
            card_id: card_id.into(),
            studied_at,
        })
    }
}
