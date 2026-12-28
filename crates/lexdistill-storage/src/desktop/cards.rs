//! Desktop card reads. A page and its counts share one SQLite snapshot.
use super::{Error, Schedule, timestamp};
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
    let kind: String = row.get("type")?;
    let kind = match kind.as_str() {
        "GRAMMAR" | "SENTENCE" | "CONFUSION_PAIR" => kind,
        _ => "VOCABULARY".into(),
    };
    let fsrs: Schedule =
        serde_json::from_str(&row.get::<_, String>("fsrs")?).map_err(|_| Error::Invalid)?;
    fsrs.as_card().ok_or(Error::Invalid)?;
    Ok(Card {
        id: row.get("id")?,
        user_id: row.get("user_id")?,
        language: row.get("language")?,
        kind,
        front: row.get("front")?,
        back: row.get("back")?,
        tags: serde_json::from_str(&row.get::<_, String>("tags")?).map_err(|_| Error::Invalid)?,
        fsrs,
        examples: serde_json::from_str(&row.get::<_, String>("examples_json")?).unwrap_or_default(),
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

fn counts(
    db: &Connection,
    user: &str,
    language: Language,
    now: &str,
) -> Result<(u32, u32, Option<i64>), Error> {
    let (total, due, invalid, next): (u32, u32, u32, Option<i64>) = db.query_row(
        "WITH scoped AS (SELECT julianday(json_extract(fsrs,'$.dueAt')) AS due
         FROM flashcards WHERE user_id=?1 AND language=?2)
         SELECT count(*),count(*) FILTER (WHERE due<=julianday(?3)),count(*) FILTER (WHERE due IS NULL),
         CAST(round((min(due) FILTER (WHERE due>julianday(?3))-2440587.5)*86400000) AS INTEGER)
         FROM scoped",
        params![user, language.code(), now],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
    )?;
    if invalid > 0 {
        return Err(Error::Invalid);
    }
    Ok((total, due, next))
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
    Ok(counts(db, user, language, &timestamp(now_ms)?)?.1)
}

pub fn page(path: &Path, user: &str, request: PageRequest, now_ms: i64) -> Result<Page, Error> {
    let mut db = reader(path)?;
    page_in(&db.transaction()?, user, request, now_ms)
}

pub(super) fn page_in(
    tx: &rusqlite::Transaction<'_>,
    user: &str,
    request: PageRequest,
    now_ms: i64,
) -> Result<Page, Error> {
    if !(1..=500).contains(&request.limit) || user.trim().is_empty() {
        return Err(Error::Invalid);
    }
    let now = timestamp(now_ms)?;
    let (total, due_count, next_due_at_ms) = counts(tx, user, request.language, &now)?;
    let mut stmt = tx.prepare(
        "WITH scoped AS (
        SELECT *,julianday(json_extract(fsrs,'$.dueAt'))<=julianday(?3) AS is_due
        FROM flashcards WHERE user_id=?1 AND language=?2)
        SELECT * FROM scoped WHERE NOT ?4 OR is_due ORDER BY is_due DESC,id LIMIT ?5 OFFSET ?6",
    )?;
    let mut rows = stmt.query(params![
        user,
        request.language.code(),
        now,
        request.due_only,
        request.limit,
        request.offset
    ])?;
    let mut cards = Vec::new();
    while let Some(row) = rows.next()? {
        cards.push(decode(row)?)
    }
    Ok(Page {
        cards,
        total,
        due_count,
        next_due_at_ms,
    })
}
