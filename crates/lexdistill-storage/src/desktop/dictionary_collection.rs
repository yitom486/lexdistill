//! Dictionary collection. The desktop owns the profile, clock and database.
//! Each distinct action records an encounter, including explicit repeat collections.
use super::{
    Error,
    cards::{Example, Language},
    catalog::{Catalog, PrepareError},
    collected_term::CollectedTerm,
    timestamp,
    vocabulary_card::{Saved, VocabularyCard, trimmed},
    writer,
};

use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Request {
    entry_id: String,
    language: Language,
    request_id: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Collection {
    entry_id: String,
    #[serde(flatten)]
    saved: Saved,
}

struct Word<'a> {
    user: &'a str,
    language: &'static str,
    entry: &'a str,
    front: String,
    reading: String,
    meaning: String,
    pos: Option<String>,
    source: String,
}

impl<'a> Word<'a> {
    fn load(db: &Connection, user: &'a str, request: &'a Request) -> Result<Self, Error> {
        let language = request.language.code();
        let mut stmt = db.prepare(
            "SELECT headword,coalesce(reading,romanization,''),meanings_json,
            part_of_speech,source_label FROM local_dictionary_entries WHERE id=?1 AND language=?2",
        )?;
        let mut rows = stmt.query(params![request.entry_id, language])?;
        let row = rows.next()?.ok_or(Error::NotFound)?;
        let front = trimmed(row.get::<_, String>(0)?.as_str()).to_owned();
        let reading = trimmed(row.get::<_, String>(1)?.as_str()).to_owned();
        let meanings: Vec<String> =
            serde_json::from_str(&row.get::<_, String>(2)?).map_err(|_| Error::Invalid)?;
        if front.is_empty() || front.contains('\u{1}') || reading.contains('\u{1}') {
            return Err(Error::Invalid);
        }
        Ok(Self {
            user,
            language,
            entry: &request.entry_id,
            front,
            reading,
            meaning: meanings.join("；"),
            pos: row.get(3)?,
            source: row.get(4)?,
        })
    }

    fn collect(
        &self,
        db: &rusqlite::Transaction<'_>,
        vocab: &str,
        now_ms: i64,
    ) -> Result<Saved, Error> {
        let examples: Vec<_> = db
            .query_row(
                "SELECT sentence, NULLIF(translation,'') FROM term_examples
            WHERE language=?1 AND term_key=?2 ORDER BY rowid LIMIT 1",
                params![
                    self.language,
                    format!("{}\u{1}{}", self.front, self.reading)
                ],
                |r| {
                    Ok(Example {
                        text: r.get(0)?,
                        translation: r.get(1)?,
                    })
                },
            )
            .optional()?
            .filter(|e| !e.text.is_empty())
            .into_iter()
            .collect();
        VocabularyCard {
            user: self.user,
            language: self.language,
            vocab,
            entry: Some(self.entry),
            front: &self.front,
            reading: &self.reading,
            meaning: &self.meaning,
            pos: self.pos.as_deref(),
            examples,
            tags: vec!["词典生词".into(), format!("词典：{}", self.source)],
        }
        .save(db, now_ms)
    }
}

impl Catalog {
    /// Read the same direct and vocabulary-backed links as wordlists, scoped
    /// to a single page of dictionary results. Never record an encounter here.
    #[cfg(feature = "core-words")]
    pub fn collected_dictionary_ids(
        &self,
        path: &Path,
        user: &str,
        language: Language,
        ids: &[&str],
    ) -> Result<std::collections::HashSet<String>, PrepareError> {
        if ids.is_empty() {
            return Ok(Default::default());
        }
        if user.trim().is_empty() || ids.len() > 50 {
            return Err(Error::Invalid.into());
        }
        let keys = serde_json::to_string(ids).map_err(|_| Error::Invalid)?;
        self.checked_read(path,|tx|{
            let mut query=tx.prepare(
                "WITH hits AS (
                    SELECT id,headword,coalesce(reading,romanization,'') AS reading
                    FROM local_dictionary_entries WHERE language=?2 AND id IN (SELECT value FROM json_each(?3))
                 ), cards AS (
                    SELECT source_entry_id,vocabulary_id FROM flashcards
                    WHERE user_id=?1 AND language=?2 AND type='VOCABULARY'
                 )
                 SELECT h.id FROM hits h JOIN cards c ON c.source_entry_id=h.id
                 UNION
                 SELECT h.id FROM hits h JOIN global_vocabulary v
                   ON v.word=h.headword AND v.reading=h.reading AND v.user_id=?1 AND v.language=?2
                 JOIN cards c ON c.vocabulary_id=v.id"
            )?;
            let rows=query.query_map(params![user,language.code(),keys],|r|r.get(0))?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        })
    }

    pub(super) fn coach_collect(
        &self,
        path: &Path,
        user: &str,
        entry_id: String,
        request_id: String,
        now_ms: i64,
    ) -> Result<Collection, PrepareError> {
        let code = self
            .checked_reader(path)?
            .query_row(
                "SELECT language FROM local_dictionary_entries WHERE id=?1",
                [&entry_id],
                |r| r.get::<_, String>(0),
            )
            .optional()?
            .ok_or(Error::NotFound)?;
        self.collect_dictionary_entry(
            path,
            user,
            Request {
                entry_id,
                request_id,
                language: Language::parse(&code)?,
            },
            now_ms,
        )
    }

    pub fn collect_dictionary_entry(
        &self,
        path: &Path,
        user: &str,
        request: Request,
        now_ms: i64,
    ) -> Result<Collection, PrepareError> {
        if user.trim().is_empty()
            || user.encode_utf16().count() > 64
            || request.entry_id.trim().is_empty()
            || request.request_id.is_empty()
            || request.request_id.len() > 96
            || !request
                .request_id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
        {
            return Err(Error::Invalid.into());
        }
        if !std::fs::symlink_metadata(path)?.is_file() {
            return Err(PrepareError::Version);
        }
        let mut db = writer(path)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        self.check(&tx)?;
        let now = timestamp(now_ms)?;
        let word = Word::load(&tx, user, &request)?;
        let term = CollectedTerm {
            user,
            language: word.language,
            front: &word.front,
            reading: &word.reading,
            meaning: &word.meaning,
        };
        let vocab = term.vocabulary(&tx, &now)?;
        let saved = word.collect(&tx, &vocab, now_ms)?;
        term.record(
            &tx,
            &saved.card.id,
            &format!("tocc_collect_{}", request.request_id),
            &now,
            "collect",
        )?;
        tx.commit()?;
        Ok(Collection {
            entry_id: request.entry_id,
            saved,
        })
    }
}
