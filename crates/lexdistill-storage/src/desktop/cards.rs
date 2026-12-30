//! Desktop card reads. A page and its counts share one SQLite snapshot.
use super::{
    Error, Schedule,
    catalog::{Catalog, PrepareError},
    due::{self, MissingDate},
    timestamp,
};
use rusqlite::{Connection, OpenFlags, OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};
use std::{path::Path, time::Duration};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Language {
    En,
    Ja,
    Ko,
}
impl Language {
    pub(super) fn parse(code: &str) -> Result<Self, Error> {
        match code {
            "en" => Ok(Self::En),
            "ja" => Ok(Self::Ja),
            "ko" => Ok(Self::Ko),
            _ => Err(Error::Invalid),
        }
    }
    pub(super) fn code(self) -> &'static str {
        match self {
            Self::En => "en",
            Self::Ja => "ja",
            Self::Ko => "ko",
        }
    }
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PageRequest {
    pub language: Language,
    pub due_only: bool,
    pub limit: u32,
    pub offset: u32,
}

impl PageRequest {
    // Validate before bootstrap or starter seeding can change the store.
    pub(super) fn validate(&self, user: &str, now_ms: i64) -> Result<String, Error> {
        if !(1..=500).contains(&self.limit) || user.trim().is_empty() {
            return Err(Error::Invalid);
        }
        timestamp(now_ms)
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    pub cards: Vec<Card>,
    pub total: u32,
    pub due_count: u32,
    pub next_due_at_ms: Option<i64>,
}

#[derive(Deserialize, Serialize)]
pub(super) struct Example {
    pub(super) text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) translation: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Card {
    pub id: String,
    user_id: String,
    language: String,
    #[serde(rename = "type")]
    kind: String,
    front: String,
    back: String,
    tags: Vec<String>,
    fsrs: Schedule,
    examples: Vec<Example>,
    #[serde(skip_serializing_if = "Option::is_none")]
    phonetic: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    audio_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    source_entry_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    vocabulary_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    part_of_speech: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    studied_at: Option<String>,
}

pub(super) fn decode(row: &Row<'_>) -> Result<Card, Error> {
    let optional = |field: &str| {
        row.get::<_, Option<String>>(field)
            .map(|s| s.filter(|v| !v.is_empty()))
    };
    let text = |field: &str| row.get_ref(field)?.as_str().map_err(|_| Error::Invalid);
    let kind: String = row.get("type")?;
    let kind = match kind.as_str() {
        "GRAMMAR" | "SENTENCE" | "CONFUSION_PAIR" => kind,
        _ => "VOCABULARY".into(),
    };
    let fsrs: Schedule = serde_json::from_str(text("fsrs")?).map_err(|_| Error::Invalid)?;
    fsrs.as_card().ok_or(Error::Invalid)?;
    Ok(Card {
        id: row.get("id")?,
        user_id: row.get("user_id")?,
        language: row.get("language")?,
        kind,
        front: row.get("front")?,
        back: row.get("back")?,
        tags: serde_json::from_str(text("tags")?).map_err(|_| Error::Invalid)?,
        fsrs,
        examples: serde_json::from_str(text("examples_json")?).unwrap_or_default(),
        phonetic: optional("phonetic")?,
        audio_url: optional("audio_url")?,
        source_entry_id: optional("source_entry_id")?,
        vocabulary_id: optional("vocabulary_id")?,
        part_of_speech: optional("part_of_speech")?,
        studied_at: optional("studied_at")?,
    })
}

pub(super) fn reader(path: &Path) -> Result<Connection, Error> {
    let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    db.busy_timeout(Duration::from_millis(1500))?;
    Ok(db)
}

pub fn get(path: &Path, user: &str, id: &str) -> Result<Card, Error> {
    get_in(&reader(path)?, user, id)
}

pub(super) fn get_in(db: &Connection, user: &str, id: &str) -> Result<Card, Error> {
    db.query_row(
        "SELECT * FROM flashcards WHERE user_id=?1 AND id=?2",
        params![user, id],
        |r| Ok(decode(r)),
    )
    .optional()?
    .ok_or(Error::NotFound)?
}

pub fn count_due(path: &Path, user: &str, language: Language, now_ms: i64) -> Result<u32, Error> {
    count_in(&reader(path)?, user, language, now_ms)
}

pub(super) fn count_in(
    db: &Connection,
    user: &str,
    language: Language,
    now_ms: i64,
) -> Result<u32, Error> {
    due::count(
        db,
        user,
        language,
        &timestamp(now_ms)?,
        MissingDate::Invalid,
    )
}

impl Catalog {
    pub fn review_page(
        &self,
        path: &Path,
        user: &str,
        request: PageRequest,
        now_ms: i64,
    ) -> Result<Page, PrepareError> {
        let now = request.validate(user, now_ms)?;
        self.read_prepared(path, user, request.language, now_ms, |tx| {
            page_in(tx, user, request, &now)
        })
    }
}

pub fn page(path: &Path, user: &str, request: PageRequest, now_ms: i64) -> Result<Page, Error> {
    let now = request.validate(user, now_ms)?;
    let mut db = reader(path)?;
    page_in(&db.transaction()?, user, request, &now)
}

fn first_due(
    tx: &rusqlite::Transaction<'_>,
    user: &str,
    language: Language,
    now: &str,
) -> Result<Page, Error> {
    let summary = due::page_summary(tx, user, language, true)?;
    let sql = format!("{summary} SELECT total,due_count,invalid,next_ms,first_id FROM summary");
    let (total, due_count, invalid, next_due_at_ms, first_id): (u32, u32, bool, _, Option<String>) =
        tx.query_row(&sql, params![user, language.code(), now], |row| {
            Ok((
                row.get(0)?,
                row.get(1)?,
                row.get(2)?,
                row.get(3)?,
                row.get(4)?,
            ))
        })?;
    if invalid {
        return Err(Error::Invalid);
    }
    let cards = match first_id {
        Some(id) => vec![get_in(tx, user, &id)?],
        None => vec![],
    };
    Ok(Page {
        total,
        due_count,
        next_due_at_ms,
        cards,
    })
}

pub(super) fn page_in(
    tx: &rusqlite::Transaction<'_>,
    user: &str,
    request: PageRequest,
    now: &str,
) -> Result<Page, Error> {
    if request.due_only && request.limit == 1 && request.offset == 0 {
        return first_due(tx, user, request.language, now);
    }
    // Sort keys only. Preserve the summary when the requested page is empty.
    let summary = due::page_summary(tx, user, request.language, false)?;
    let filter = if request.due_only {
        "WHERE due<=julianday(?3)"
    } else {
        ""
    };
    let mut stmt = tx.prepare(&format!(
        "{summary}, picked AS (
            SELECT rid,id,due<=julianday(?3) AS is_due FROM scoped
            {filter} ORDER BY is_due DESC,id LIMIT ?4 OFFSET ?5
         )
         SELECT summary.*,picked.rid,c.* FROM summary
         LEFT JOIN picked ON true LEFT JOIN flashcards c ON c.rowid=picked.rid
         ORDER BY picked.is_due DESC,picked.id"
    ))?;
    let mut rows = stmt.query(params![
        user,
        request.language.code(),
        now,
        request.limit,
        request.offset
    ])?;
    let first = rows.next()?.ok_or(Error::Invalid)?;
    if first.get::<_, bool>("invalid")? {
        return Err(Error::Invalid);
    }
    let total: u32 = first.get("total")?;
    let due_count = first.get("due_count")?;
    let next_due_at_ms = first.get("next_ms")?;
    let mut cards = Vec::new();
    if first.get::<_, Option<i64>>("rid")?.is_some() {
        cards.reserve(
            request.limit.min(
                (if request.due_only { due_count } else { total }).saturating_sub(request.offset),
            ) as usize,
        );
        cards.push(decode(first)?);
        while let Some(row) = rows.next()? {
            cards.push(decode(row)?);
        }
    }
    Ok(Page {
        cards,
        total,
        due_count,
        next_due_at_ms,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn review_queries_limit_work_on_future_cards_and_reject_null_ids() {
        let mut db = Connection::open_in_memory().unwrap();
        let tx = db.transaction().unwrap();
        tx.execute_batch(
            "CREATE TABLE flashcards(id TEXT PRIMARY KEY, user_id TEXT, language TEXT, fsrs TEXT);
             CREATE INDEX idx_flashcards_user_lang ON flashcards(user_id,language);
             WITH RECURSIVE ids(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM ids WHERE n<5000)
             INSERT INTO flashcards SELECT n,'u','en',json_object('dueAt','2030-01-01') FROM ids;
             INSERT INTO flashcards VALUES ('first','u','en',json_object('dueAt','2027-01-01T00:00:00.001Z')),
                                           (NULL,'other','en','{}');"
        ).unwrap();
        due::install(&tx).unwrap();
        tx.commit().unwrap();
        // Allow counting the deck, but not decoding and aggregating every future date.
        db.progress_handler(60_000, Some(|| true)).unwrap();
        let tx = db.transaction().unwrap();
        let read = || first_due(&tx, "u", Language::En, "2026-01-01");
        let page = read().unwrap();
        assert_eq!(
            (page.total, page.due_count, page.next_due_at_ms),
            (5001, 0, Some(1798761600001))
        );
        assert!(page.cards.is_empty());
        let request = PageRequest {
            language: Language::En,
            due_only: true,
            limit: 500,
            offset: 20,
        };
        let past_end = page_in(&tx, "u", request, "2026-01-01").unwrap();
        assert!(past_end.cards.is_empty());
        assert_eq!(
            (past_end.total, past_end.due_count, past_end.next_due_at_ms),
            (page.total, 0, page.next_due_at_ms)
        );
        tx.execute("UPDATE flashcards SET id=NULL WHERE id='first'", [])
            .unwrap();
        assert!(matches!(read(), Err(Error::Invalid)));
    }
}
