//! One link/adopt/create rule for dictionary and saved vocabulary collections.
use super::{
    Error, Schedule,
    cards::{self, Example},
};
use lexdistill_core::fsrs::Card;
use rusqlite::{Connection, OptionalExtension, Transaction, params};
use serde::Serialize;

#[derive(Serialize)]
pub(super) struct Saved {
    pub(super) card: cards::Card,
    created: bool,
}

pub(super) fn trimmed(s: &str) -> &str {
    s.trim_matches(|c: char| c == '\u{feff}' || (c.is_whitespace() && c != '\u{85}'))
}

pub(super) struct VocabularyCard<'a> {
    pub user: &'a str,
    pub language: &'a str,
    pub vocab: &'a str,
    pub entry: Option<&'a str>,
    pub front: &'a str,
    pub reading: &'a str,
    pub meaning: &'a str,
    pub pos: Option<&'a str>,
    pub examples: Vec<Example>,
    pub tags: Vec<String>,
}

impl VocabularyCard<'_> {
    fn existing(&self, db: &Connection) -> Result<Option<String>, Error> {
        let linked = db
            .query_row(
                "SELECT id, language FROM flashcards WHERE user_id=?1
             AND type='VOCABULARY' AND vocabulary_id=?2",
                params![self.user, self.vocab],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
            )
            .optional()?;
        if let Some((id, lang)) = linked {
            if lang != self.language {
                return Err(Error::Invalid);
            }
            return Ok(Some(id));
        }
        // An edited dictionary card can still have its source ID. Never guess between two candidates.
        let mut stmt = db.prepare(
            "SELECT id FROM flashcards WHERE user_id=?1 AND language=?2
            AND type='VOCABULARY' AND coalesce(vocabulary_id,'')=''
            AND (source_entry_id=?3 OR (front=?4 AND coalesce(phonetic,'')=?5)) LIMIT 2",
        )?;
        let mut rows = stmt.query(params![
            self.user,
            self.language,
            self.entry,
            trimmed(self.front),
            trimmed(self.reading)
        ])?;
        let Some(row) = rows.next()? else {
            return Ok(None);
        };
        let id = row.get(0)?;
        Ok(rows.next()?.is_none().then_some(id))
    }

    fn insert(&self, db: &Connection, now_ms: i64) -> Result<String, Error> {
        let schedule = Schedule::from_card(Card::new(now_ms))?;
        let sql = "INSERT INTO flashcards
            (id,user_id,language,type,vocabulary_id,front,back,phonetic,source_entry_id,
             part_of_speech,examples_json,tags,fsrs)
            VALUES('card_vocab_'||lower(hex(randomblob(16))),?1,?2,'VOCABULARY',
                   ?3,?4,?5,NULLIF(?6,''),?7,?8,?9,?10,?11) RETURNING id";
        Ok(db.query_row(
            sql,
            params![
                self.user,
                self.language,
                self.vocab,
                self.front,
                self.meaning,
                self.reading,
                self.entry,
                self.pos,
                serde_json::to_string(&self.examples).map_err(|_| Error::Invalid)?,
                serde_json::to_string(&self.tags).map_err(|_| Error::Invalid)?,
                serde_json::to_string(&schedule).map_err(|_| Error::Invalid)?
            ],
            |r| r.get(0),
        )?)
    }

    pub(super) fn save(&self, tx: &Transaction<'_>, now_ms: i64) -> Result<Saved, Error> {
        if trimmed(self.front).is_empty() || self.vocab.trim().is_empty() {
            return Err(Error::Invalid);
        }
        let (id, created) = if let Some(id) = self.existing(tx)? {
            tx.execute(
                "UPDATE flashcards SET vocabulary_id=?1,
                    source_entry_id=CASE WHEN ?2 IS NOT NULL THEN coalesce(NULLIF(source_entry_id,''),?2)
                                         ELSE source_entry_id END
                WHERE id=?3 AND user_id=?4 AND language=?5
                  AND (vocabulary_id IS NOT ?1 OR (?2 IS NOT NULL AND coalesce(source_entry_id,'')=''))",
                params![self.vocab,self.entry,id,self.user,self.language],
            )?;
            (id, false)
        } else {
            (self.insert(tx, now_ms)?, true)
        };
        if id.trim().is_empty() {
            return Err(Error::Invalid);
        }
        let card = tx.query_row(
            "SELECT * FROM flashcards WHERE id=?1 AND user_id=?2 AND language=?3
             AND type='VOCABULARY' AND vocabulary_id=?4
             AND (?5 IS NULL OR coalesce(source_entry_id,'')<>'')",
            params![id, self.user, self.language, self.vocab, self.entry],
            |r| Ok(cards::decode(r)),
        )??;
        Ok(Saved { card, created })
    }
}
