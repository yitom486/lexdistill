//! Collect only a stored word and, if supplied, the learner's matching textbook context.
use super::{
    super::{
        Error,
        cards::{Example, Language},
        catalog::{Catalog, PrepareError},
        vocabulary_card::{Saved, VocabularyCard},
        writer,
    },
    Scope,
};
use rusqlite::{TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Request {
    vocabulary_id: String,
    language: Language,
    scope: Scope,
}

#[derive(Serialize)]
pub struct Collection {
    scope: Scope,
    #[serde(flatten)]
    saved: Saved,
}

impl Catalog {
    pub fn collect_vocabulary(
        &self,
        path: &Path,
        user: &str,
        request: Request,
        now_ms: i64,
    ) -> Result<Collection, PrepareError> {
        let Request {
            vocabulary_id,
            language,
            scope,
        } = request;
        self.collect_owned_vocabulary(path, user, vocabulary_id, scope, Some(language), now_ms)
    }

    // The HTTP request only names a saved vocabulary ID. Resolve its language
    // in the same transaction, retaining the desktop command's explicit check.
    pub(in crate::desktop) fn collect_owned_vocabulary(
        &self,
        path: &Path,
        user: &str,
        vocabulary_id: String,
        scope: Scope,
        expected: Option<Language>,
        now_ms: i64,
    ) -> Result<Collection, PrepareError> {
        scope.validate()?;
        if user.trim().is_empty() || vocabulary_id.trim().is_empty() {
            return Err(Error::Invalid.into());
        }
        if !std::fs::symlink_metadata(path)?.is_file() {
            return Err(PrepareError::Version);
        }
        let mut db = writer(path)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        self.check(&tx)?;
        // Check the scope even if a card already exists. Only SQLite supplies the card content.
        let saved = {
            let mut stmt = tx.prepare(
                "SELECT v.word, v.reading, coalesce(t.meaning,v.meaning), t.part_of_speech, t.examples_json, v.language
                 FROM global_vocabulary v
                 LEFT JOIN documents d ON d.id=?4 AND d.user_id=v.user_id AND d.language=v.language
                 LEFT JOIN textbook_vocabulary t ON t.document_id=d.id AND t.vocabulary_id=v.id
                     AND (?5 IS NULL OR t.chapter_id=?5)
                 WHERE v.id=?1 AND v.user_id=?2 AND (?3 IS NULL OR v.language=?3) AND (?4 IS NULL OR t.id IS NOT NULL)
                 ORDER BY t.chapter_id,t.ord LIMIT 1",
            )?;
            let mut rows = stmt.query(params![
                vocabulary_id,
                user,
                expected.map(Language::code),
                scope.document_id,
                scope.chapter_id
            ])?;
            let row = rows.next()?.ok_or(Error::NotFound)?;
            let lang = Language::parse(&row.get::<_, String>(5)?)?.code();
            let raw: Option<String> = row.get(4)?;
            let tag = if scope.document_id.is_some() {
                "教材生词"
            } else {
                "词汇收藏"
            };
            VocabularyCard {
                user,
                language: lang,
                vocab: &vocabulary_id,
                entry: None,
                front: &row.get::<_, String>(0)?,
                reading: &row.get::<_, String>(1)?,
                meaning: &row.get::<_, String>(2)?,
                pos: row.get::<_, Option<String>>(3)?.as_deref(),
                examples: serde_json::from_str::<Vec<Example>>(raw.as_deref().unwrap_or("[]"))
                    .unwrap_or_default(),
                tags: vec![tag.into()],
            }
            .save(&tx, now_ms)?
        };
        tx.commit()?;
        Ok(Collection { scope, saved })
    }
}
