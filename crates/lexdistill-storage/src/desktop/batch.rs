//! Textbook and reading card content. The host owns identity, language and scheduling.
use super::{
    Error, Schedule,
    cards::{Example, Language},
    catalog::{Catalog, PrepareError},
    changed,
    vocabulary_card::trimmed,
};
use lexdistill_core::fsrs::Card;
use rusqlite::{Transaction, params};
use serde::{Deserialize, Serialize};
use std::{collections::HashSet, path::Path};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Content {
    id: String,
    #[serde(rename = "type")]
    kind: String,
    front: String,
    back: String,
    phonetic: Option<String>,
    part_of_speech: Option<String>,
    source_entry_id: Option<String>,
    vocabulary_id: Option<String>,
    tags: Vec<String>,
    examples: Vec<Example>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Receipt {
    user_id: String,
    language: Language,
    ids: Vec<String>,
}

pub(super) fn initial_schedule(now_ms: i64) -> Result<String, Error> {
    serde_json::to_string(&Schedule::from_card(Card::new(now_ms))?).map_err(|_| Error::Invalid)
}

impl Content {
    pub(super) fn vocabulary(id: String, front: String, back: String, tags: Vec<String>) -> Self {
        Self {
            id,
            kind: "VOCABULARY".into(),
            front,
            back,
            tags,
            examples: Vec::new(),
            phonetic: None,
            part_of_speech: None,
            source_entry_id: None,
            vocabulary_id: None,
        }
    }

    pub(super) fn save(
        &self,
        tx: &Transaction<'_>,
        user: &str,
        lang: &str,
        schedule: &str,
    ) -> Result<(), Error> {
        if trimmed(&self.id).is_empty()
            || trimmed(&self.front).is_empty()
            || !matches!(
                self.kind.as_str(),
                "VOCABULARY" | "GRAMMAR" | "SENTENCE" | "CONFUSION_PAIR"
            )
        {
            return Err(Error::Invalid);
        }
        if let Some(id) = &self.vocabulary_id
            && (self.kind != "VOCABULARY"
                || !tx.prepare_cached("SELECT 1 FROM global_vocabulary WHERE id=?1 AND user_id=?2 AND language=?3")?
                    .exists(params![id, user, lang])?)
        {
            return Err(Error::Invalid);
        }
        if let Some(id) = &self.source_entry_id
            && !tx
                .prepare_cached(
                    "SELECT 1 FROM local_dictionary_entries WHERE id=?1 AND language=?2",
                )?
                .exists(params![id, lang])?
        {
            return Err(Error::Invalid);
        }
        // Refresh the content of the same card only. Never move a card or replace a link on retry.
        let sql = "INSERT INTO flashcards
            (id,user_id,language,type,front,back,phonetic,part_of_speech,source_entry_id,
             vocabulary_id,tags,examples_json,fsrs)
            VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13)
            ON CONFLICT(id) DO UPDATE SET
              front=excluded.front,back=excluded.back,phonetic=excluded.phonetic,
              part_of_speech=COALESCE(excluded.part_of_speech,flashcards.part_of_speech),
              source_entry_id=COALESCE(excluded.source_entry_id,flashcards.source_entry_id),
              vocabulary_id=COALESCE(excluded.vocabulary_id,flashcards.vocabulary_id),
              tags=excluded.tags,examples_json=excluded.examples_json
            WHERE flashcards.user_id=excluded.user_id AND flashcards.language=excluded.language
              AND flashcards.type=excluded.type
              AND (excluded.vocabulary_id IS NULL OR flashcards.vocabulary_id IS NULL
                   OR flashcards.vocabulary_id=excluded.vocabulary_id)
              AND (excluded.source_entry_id IS NULL OR flashcards.source_entry_id IS NULL
                   OR flashcards.source_entry_id=excluded.source_entry_id)";
        changed(tx.prepare_cached(sql)?.execute(params![
            self.id,
            user,
            lang,
            self.kind,
            self.front,
            self.back,
            self.phonetic,
            self.part_of_speech,
            self.source_entry_id,
            self.vocabulary_id,
            serde_json::to_string(&self.tags).map_err(|_| Error::Invalid)?,
            serde_json::to_string(&self.examples).map_err(|_| Error::Invalid)?,
            schedule
        ])?)
    }
}

impl Catalog {
    pub fn add_cards(
        &self,
        path: &Path,
        user: &str,
        language: Language,
        cards: Vec<Content>,
        now_ms: i64,
    ) -> Result<Receipt, PrepareError> {
        let mut ids = HashSet::with_capacity(cards.len());
        if cards.is_empty() || cards.iter().any(|card| !ids.insert(&card.id)) {
            return Err(Error::Invalid.into());
        }
        let schedule = initial_schedule(now_ms)?;
        self.checked_write(path, user, |tx| {
            for card in &cards {
                card.save(tx, user, language.code(), &schedule)?;
            }
            super::due::install(tx)?;
            Ok(Receipt {
                user_id: user.into(),
                language,
                ids: cards.into_iter().map(|c| c.id).collect(),
            })
        })
    }
}
