use lexdistill_core::fsrs::{self, Rating};
use rusqlite::Error::InvalidQuery;
use rusqlite::{Connection, OptionalExtension, Result, TransactionBehavior, params};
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
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Review {
    card_id: String,
    revision: u32,
    rating: Rating,
    at: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScheduledCard {
    #[serde(flatten)]
    pub card: Card,
    pub revision: u32,
    pub due_at_ms: Option<i64>,
    #[serde(skip)]
    state: Option<fsrs::Card>,
}

impl ScheduledCard {
    fn apply(&mut self, event: &Review) -> Result<()> {
        if self.card.id != event.card_id
            || self.revision.checked_add(1) != Some(event.revision)
            || event.at <= 0
            || self
                .state
                .and_then(|s| s.last_reviewed_at_ms)
                .is_some_and(|t| t >= event.at)
        {
            return Err(InvalidQuery);
        }
        let next = self.schedule(event.rating, event.at)?;
        self.revision = event.revision;
        self.due_at_ms = Some(next.due_at_ms);
        self.state = Some(next);
        Ok(())
    }

    fn schedule(&self, rating: Rating, at: i64) -> Result<fsrs::Card> {
        let input = self.state.unwrap_or_else(|| fsrs::Card::new(at));
        // The v1 log has no version field. Never reinterpret it using a new default.
        fsrs::schedule("fsrs", "6.0.1", input, rating, at)
            .map(|trace| trace.output_state)
            .map_err(|_| InvalidQuery)
    }
}

#[derive(Serialize)]
pub struct Deck {
    pub cards: Vec<ScheduledCard>,
}

pub type Database = Connection;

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

fn decode<T: serde::de::DeserializeOwned>(text: &str) -> Result<T> {
    serde_json::from_str(text).map_err(|_| InvalidQuery)
}

// Use the v1 log unchanged. A single-card read uses its (card_id, revision) index.
fn project(db: &Connection, id: &str, payload: String) -> Result<ScheduledCard> {
    let card: Card = decode(&payload)?;
    if card.id != id {
        return Err(InvalidQuery);
    }
    validate(&card, payload.len())?;
    let mut current = ScheduledCard {
        card,
        revision: 0,
        due_at_ms: None,
        state: None,
    };
    let mut events = db.prepare_cached(
        "SELECT revision, at, payload FROM reviews WHERE card_id=?1 ORDER BY revision",
    )?;
    let mut rows = events.query([id])?;
    while let Some(row) = rows.next()? {
        let event: Review = decode(&row.get::<_, String>(2)?)?;
        if event.revision != row.get::<_, u32>(0)? || event.at != row.get::<_, i64>(1)? {
            return Err(InvalidQuery);
        }
        current.apply(&event)?;
    }
    Ok(current)
}

fn one(db: &Connection, id: &str) -> Result<ScheduledCard> {
    let payload = db.query_row("SELECT payload FROM cards WHERE id=?1", [id], |row| {
        row.get(0)
    })?;
    project(db, id, payload)
}

pub fn read(db: &Connection) -> Result<Deck> {
    let tx = db.unchecked_transaction()?;
    if tx
        .prepare("PRAGMA foreign_key_check(reviews)")?
        .exists([])?
    {
        return Err(InvalidQuery);
    }
    let mut stmt = tx.prepare("SELECT id,payload FROM cards ORDER BY rowid")?;
    let cards = stmt
        .query_map([], |row| {
            project(&tx, &row.get::<_, String>(0)?, row.get(1)?)
        })?
        .collect::<Result<Vec<_>>>()?;
    Ok(Deck { cards })
}

pub type Intervals = std::collections::HashMap<Rating, i64>;
pub fn preview(db: &Connection, id: &str, revision: u32, at: i64) -> Result<Intervals> {
    let tx = db.unchecked_transaction()?;
    let card = one(&tx, id)?;
    if card.revision != revision || at <= 0 || card.due_at_ms.is_some_and(|due| at < due) {
        return Err(InvalidQuery);
    }
    [Rating::Again, Rating::Hard, Rating::Good, Rating::Easy]
        .into_iter()
        .map(|rating| Ok((rating, card.schedule(rating, at)?.due_at_ms - at)))
        .collect()
}

fn validate(card: &Card, bytes: usize) -> Result<()> {
    if card.id.trim().is_empty()
        || card.id.trim() != card.id
        || card.id.len() > 96
        || card.front.trim().is_empty()
        || card.back.trim().is_empty()
        || card.front.chars().count() > 120
        || card.back.chars().count() > 500
        || bytes > 8192
        || !matches!(card.language.as_deref(), None | Some("ja" | "en"))
    {
        return Err(rusqlite::Error::InvalidQuery);
    }
    Ok(())
}

pub fn open_deck(db: &mut Connection, starters: &[Card]) -> Result<Deck> {
    if !db.prepare("SELECT 1 FROM cards LIMIT 1")?.exists([])? {
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        if !tx.prepare("SELECT 1 FROM cards LIMIT 1")?.exists([])? {
            if tx.prepare("SELECT 1 FROM reviews LIMIT 1")?.exists([])? {
                return Err(InvalidQuery);
            }
            insert_cards(&tx, starters)?;
        }
        tx.commit()?;
    }
    read(db)
}

fn insert_cards(tx: &Connection, cards: &[Card]) -> Result<()> {
    for card in cards {
        let payload = encode(card)?;
        validate(card, payload.len())?;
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
    Ok(())
}

pub fn add(db: &mut Connection, card: &Card) -> Result<ScheduledCard> {
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    insert_cards(&tx, std::slice::from_ref(card))?;
    let projected = one(&tx, &card.id)?;
    tx.commit()?;
    Ok(projected)
}

// Check the immutable request before due time so a lost response can be retried.
pub fn record(db: &mut Connection, review: &Review) -> Result<ScheduledCard> {
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let mut card = one(&tx, &review.card_id)?;
    if review.revision <= card.revision {
        let payload: String = tx.query_row(
            "SELECT payload FROM reviews WHERE card_id=?1 AND revision=?2",
            params![review.card_id, review.revision],
            |row| row.get(0),
        )?;
        if decode::<Review>(&payload)? != *review {
            return Err(InvalidQuery);
        }
    } else {
        if card.due_at_ms.is_some_and(|due| review.at < due) {
            return Err(InvalidQuery);
        }
        card.apply(review)?;
        let changed = tx.execute(
            "INSERT INTO reviews(card_id,revision,at,payload)
           SELECT ?1,?2,?3,?4 WHERE ?3 <= (unixepoch() + 1) * 1000",
            params![review.card_id, review.revision, review.at, encode(review)?],
        )?;
        if changed != 1 {
            return Err(InvalidQuery);
        }
    }
    tx.commit()?;
    Ok(card)
}

#[cfg(test)]
mod tests;
