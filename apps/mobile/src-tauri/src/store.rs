use rusqlite::{params, Connection, OptionalExtension, Result, TransactionBehavior};
use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Card {
    pub id: String,
    front: String,
    back: String,
    language: Option<String>,
    reading: Option<String>,
    example: Option<String>,
    translation: Option<String>,
}

#[derive(Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "UPPERCASE")]
enum Rating {
    Again,
    Hard,
    Good,
    Easy,
}

#[derive(Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Review {
    card_id: String,
    revision: u32,
    rating: Rating,
    at: i64,
}

#[derive(Serialize)]
pub struct Deck {
    pub cards: Vec<Card>,
    reviews: Vec<Review>,
}

pub fn open(path: &Path) -> Result<Connection> {
    let db = Connection::open(path)?;
    db.pragma_update(None, "foreign_keys", true)?;
    match db.pragma_query_value(None, "user_version", |r| r.get::<_, i32>(0))? {
        0 => db.execute_batch(
            "BEGIN IMMEDIATE;
          CREATE TABLE cards(id TEXT PRIMARY KEY NOT NULL, payload TEXT NOT NULL);
          CREATE TABLE reviews(
            card_id TEXT NOT NULL REFERENCES cards(id),
            revision INTEGER NOT NULL CHECK(revision > 0),
            at INTEGER NOT NULL CHECK(at > 0),
            payload TEXT NOT NULL,
            PRIMARY KEY(card_id, revision)
          );
          PRAGMA user_version = 1;
          COMMIT;",
        )?,
        1 => (),
        _ => return Err(rusqlite::Error::InvalidQuery),
    }
    Ok(db)
}

fn encode(value: &impl Serialize) -> Result<String> {
    serde_json::to_string(value).map_err(|e| rusqlite::Error::ToSqlConversionFailure(Box::new(e)))
}

fn rows<T: serde::de::DeserializeOwned>(db: &Connection, query: &str) -> Result<Vec<T>> {
    let mut stmt = db.prepare(query)?;
    let values = stmt.query_map([], |row| {
        serde_json::from_str(&row.get::<_, String>(0)?).map_err(|e| {
            rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, Box::new(e))
        })
    })?;
    values.collect()
}

pub fn read(db: &Connection) -> Result<Deck> {
    Ok(Deck {
        cards: rows(db, "SELECT payload FROM cards ORDER BY rowid")?,
        reviews: rows(db, "SELECT payload FROM reviews ORDER BY rowid")?,
    })
}

pub fn insert(db: &mut Connection, cards: &[Card]) -> Result<()> {
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    for card in cards {
        let payload = encode(card)?;
        if card.id.trim().is_empty()
            || card.id.len() > 96
            || card.front.trim().is_empty()
            || card.back.trim().is_empty()
            || card.front.chars().count() > 120
            || card.back.chars().count() > 500
            || payload.len() > 8192
            || !matches!(card.language.as_deref(), None | Some("ja" | "en"))
        {
            return Err(rusqlite::Error::InvalidQuery);
        }
        let old: Option<String> = tx
            .query_row("SELECT payload FROM cards WHERE id=?1", [&card.id], |row| {
                row.get(0)
            })
            .optional()?;
        match old {
            Some(value) if value == payload => continue,
            Some(_) => return Err(rusqlite::Error::InvalidQuery),
            None => tx.execute(
                "INSERT INTO cards VALUES (?1,?2)",
                params![card.id, payload],
            )?,
        };
    }
    tx.commit()
}

// One immutable rating per card revision. An exact retry is safe even after a restart.
pub fn record(db: &mut Connection, review: &Review) -> Result<()> {
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let payload = encode(review)?;
    let old: Option<String> = tx
        .query_row(
            "SELECT payload FROM reviews WHERE card_id=?1 AND revision=?2",
            params![review.card_id, review.revision],
            |row| row.get(0),
        )
        .optional()?;
    if let Some(existing) = old {
        return if existing == payload {
            Ok(())
        } else {
            Err(rusqlite::Error::InvalidQuery)
        };
    }
    let changed = tx.execute(
        "INSERT INTO reviews(card_id, revision, at, payload)
         SELECT ?1, ?2, ?3, ?4 WHERE ?2 = 1 + COALESCE((SELECT MAX(revision) FROM reviews WHERE card_id=?1), 0)
         AND ?3 > COALESCE((SELECT at FROM reviews WHERE card_id=?1 ORDER BY revision DESC LIMIT 1), 0)
         AND ?3 <= (unixepoch() + 1) * 1000",
        params![review.card_id, review.revision, review.at, payload])?;
    if changed != 1 {
        return Err(rusqlite::Error::InvalidQuery);
    }
    tx.commit()
}

#[cfg(test)]
#[path = "tests.rs"]
mod tests;
