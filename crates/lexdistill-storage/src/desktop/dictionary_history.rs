//! Recent dictionary searches. Learner lookups own inserts and retention.
use super::{
    Error,
    cards::Language,
    catalog::{Catalog, PrepareError},
    millis,
};
use rusqlite::{Connection, params};
use serde::Serialize;
use std::{collections::HashSet, path::Path};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct History {
    user_id: String,
    language: Language,
    items: Vec<Search>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Search {
    query: String,
    hit_count: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    top_entry_id: Option<String>,
    created_at: String,
}

impl Catalog {
    pub fn dictionary_history(
        &self,
        path: &Path,
        user: &str,
        language: Language,
        limit: i64,
    ) -> Result<History, PrepareError> {
        Ok(read(&self.checked_reader(path)?, user, language, limit)?)
    }
}

fn read(db: &Connection, user: &str, language: Language, limit: i64) -> Result<History, Error> {
    if user.trim().is_empty() {
        return Err(Error::Invalid);
    }
    let take = limit.clamp(1, 20);
    // Match getDictionarySearchHistory: bound the input before exact, case-sensitive
    // deduplication. Insertion order remains authoritative when clocks move back.
    let mut stmt = db.prepare(
        "SELECT query, hit_count, NULLIF(top_entry_id,''), created_at
         FROM dictionary_search_history WHERE user_id=?1 AND language=?2
         ORDER BY rowid DESC LIMIT ?3",
    )?;
    let mut rows = stmt.query(params![user, language.code(), take * 3])?;
    let mut seen = HashSet::new();
    let mut items = Vec::new();
    while let Some(row) = rows.next()? {
        let query: String = row.get(0)?;
        if !seen.insert(query.clone()) {
            continue;
        }
        let created_at: String = row.get(3)?;
        if query.trim().is_empty() || millis(&created_at).is_none() {
            return Err(Error::Invalid);
        }
        items.push(Search {
            query,
            hit_count: row.get(1)?,
            top_entry_id: row.get(2)?,
            created_at,
        });
        if items.len() == take as usize {
            break;
        }
    }
    Ok(History {
        user_id: user.into(),
        language,
        items,
    })
}
