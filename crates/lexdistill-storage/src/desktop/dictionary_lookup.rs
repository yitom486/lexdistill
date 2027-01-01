//! Read all three dictionary search stages in one snapshot without recording history.
pub mod full;
mod inflections;
#[cfg(feature = "native-dictionary")]
pub(super) mod practice;
#[cfg(feature = "native-dictionary")]
mod reverse;
use super::{
    cards::Language,
    catalog::{Catalog, PrepareError},
};
use rusqlite::{Connection, Row, params, params_from_iter};
use serde::Serialize;
use serde_json::Value;
use std::{collections::HashMap, path::Path};

#[derive(Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum MatchKind {
    Direct,
    Inflection,
    FullText,
    #[cfg(feature = "native-dictionary")]
    Meaning,
    #[default]
    None,
}

#[derive(Default, Serialize)]
pub struct Lookup {
    pub kind: MatchKind,
    pub entries: Vec<Entry>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    id: String,
    language: Language,
    headword: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    reading: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    romanization: Option<String>,
    meanings: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pronunciation: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    part_of_speech: Option<String>,
    source_label: String,
    license_note: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    inflection_note: Option<String>,
    #[serde(skip)]
    direct_rank: u8,
    #[serde(skip)]
    morph_rank: (u8, u8),
    #[serde(skip_serializing_if = "Option::is_none")]
    frequency: Option<f64>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    frequencies: Vec<Frequency>,
}

#[derive(Clone, Serialize)]
struct Frequency {
    source: String,
    value: f64,
}

struct Source {
    enabled: bool,
    priority: i64,
    provider: String,
}

fn meanings(raw: &str) -> Vec<String> {
    // Legacy rows can contain broken JSON or mixed arrays. Keep readable glosses.
    serde_json::from_str::<Vec<Value>>(raw)
        .unwrap_or_default()
        .into_iter()
        .filter_map(|v| match v {
            Value::String(s) => Some(s),
            _ => None,
        })
        .collect()
}

fn decode(row: &Row<'_>, language: Language) -> rusqlite::Result<Entry> {
    let meanings = meanings(&row.get::<_, String>(4)?);
    let pronunciation = row
        .get::<_, Option<String>>(5)?
        .and_then(|s| serde_json::from_str(&s).ok());
    Ok(Entry {
        id: row.get(0)?,
        language,
        headword: row.get(1)?,
        reading: row.get(2)?,
        romanization: row.get(3)?,
        meanings,
        pronunciation,
        part_of_speech: row.get(6)?,
        source_label: row.get(7)?,
        license_note: row.get(8)?,
        inflection_note: None,
        direct_rank: 0,
        morph_rank: (1, 0),
        frequency: None,
        frequencies: Vec::new(),
    })
}

fn sources(db: &Connection) -> rusqlite::Result<HashMap<String, Source>> {
    db.prepare("SELECT id,enabled,priority,provider FROM dictionary_sources")?
        .query_map([], |row| {
            Ok((
                row.get(0)?,
                Source {
                    enabled: row.get(1)?,
                    priority: row.get(2)?,
                    provider: row.get(3)?,
                },
            ))
        })?
        .collect()
}

type ByReading = HashMap<String, Vec<Frequency>>;

fn frequencies(
    db: &Connection,
    entries: &[(i64, Entry)],
    sources: &HashMap<String, Source>,
) -> rusqlite::Result<HashMap<String, ByReading>> {
    // A dictionary query has one language. A homograph in another language
    // must not supply a more frequent reading or change this result's rank.
    let Some((_, first)) = entries.first() else {
        return Ok(HashMap::new());
    };
    let slots = vec!["?"; entries.len()].join(",");
    let mut stmt = db.prepare(&format!(
        "SELECT term,reading,source_id,freq_value FROM dictionary_term_meta
         WHERE language=? AND term IN ({slots}) AND typeof(freq_value) IN ('integer','real')"
    ))?;
    let terms = entries.iter().map(|(_, e)| e.headword.as_str());
    let mut rows = stmt.query(params_from_iter(
        std::iter::once(first.language.code()).chain(terms),
    ))?;
    let mut result = HashMap::<String, ByReading>::new();
    while let Some(row) = rows.next()? {
        let id: String = row.get(2)?;
        let source = sources
            .get(&id)
            .map(|s| &s.provider)
            .filter(|p| !p.is_empty() && p.encode_utf16().count() <= 16)
            .cloned()
            .unwrap_or(id);
        let value: f64 = row.get(3)?;
        if value.is_finite() {
            result
                .entry(row.get(0)?)
                .or_default()
                .entry(row.get(1)?)
                .or_default()
                .push(Frequency { source, value });
        }
    }
    for list in result
        .values_mut()
        .flat_map(|readings| readings.values_mut())
    {
        list.sort_by(|a, b| a.value.total_cmp(&b.value));
        list.truncate(4);
    }
    Ok(result)
}

fn rank(db: &Connection, entries: Vec<Entry>) -> rusqlite::Result<Vec<Entry>> {
    let sources = sources(db)?;
    let mut ranked = Vec::new();
    for entry in entries {
        // Gateway identifies the source by entry ID, even on legacy rows
        // whose source_id column is stale or absent.
        let source = entry
            .id
            .split_once(':')
            .filter(|(id, _)| !id.is_empty())
            .and_then(|(id, _)| sources.get(id));
        if source.is_some_and(|s| !s.enabled) {
            continue;
        }
        ranked.push((source.map_or(0, |s| s.priority), entry));
    }
    let by_term = frequencies(db, &ranked, &sources)?;
    for (_, entry) in &mut ranked {
        if let Some(readings) = by_term.get(&entry.headword) {
            let reading = entry.reading.as_deref().unwrap_or_default();
            if let Some(list) = readings.get(reading).or_else(|| readings.get("")) {
                entry.frequency = list.first().map(|f| f.value);
                entry.frequencies.clone_from(list);
            }
        }
    }
    // Stable sort preserves SQLite's candidate order for ties.
    ranked.sort_by(|(pa, a), (pb, b)| {
        a.direct_rank
            .cmp(&b.direct_rank)
            .then_with(|| pb.cmp(pa))
            .then_with(|| a.morph_rank.cmp(&b.morph_rank))
            .then_with(|| {
                let fa = a.frequency.unwrap_or(f64::INFINITY);
                let fb = b.frequency.unwrap_or(f64::INFINITY);
                fa.total_cmp(&fb)
            })
    });
    Ok(ranked.into_iter().map(|(_, entry)| entry).collect())
}

const COLUMNS: &str =
    "e.id,e.headword,NULLIF(e.reading,''),NULLIF(e.romanization,''),e.meanings_json,
    e.pronunciation_json,NULLIF(e.part_of_speech,''),e.source_label,e.license_note";

// ECMAScript whitespace includes the BOM and excludes NEXT LINE.
fn whitespace(c: char) -> bool {
    c == '\u{feff}' || (c.is_whitespace() && c != '\u{85}')
}

fn full_text(
    db: &Connection,
    language: Language,
    query: &str,
    limit: i64,
) -> rusqlite::Result<Vec<Entry>> {
    // Match Gateway's literal phrases, including its five-term cap. Never
    // interpret user input as an FTS operator or column selector.
    let expression = query
        .split(whitespace)
        .map(|word| word.replace(['"', '*', ':', '(', ')', '^', '+', '-'], ""))
        .filter(|word| !word.is_empty())
        .take(5)
        .map(|word| format!("\"{word}\""))
        .collect::<Vec<_>>()
        .join(" AND ");
    if expression.is_empty() {
        return Ok(Vec::new());
    }
    db.prepare(&format!(
        "SELECT {COLUMNS} FROM local_dictionary_entries e
         JOIN local_dictionary_fts f ON f.entry_id = e.id
         WHERE e.language = ?1 AND local_dictionary_fts MATCH ?2
         ORDER BY bm25(local_dictionary_fts) LIMIT ?3"
    ))?
    .query_map(params![language.code(), expression, limit], |row| {
        decode(row, language)
    })?
    .collect()
}

impl Catalog {
    // Dictation samples raw entries, independent of ranked search and history.
    pub(super) fn sample_dictionary(
        &self,
        path: &Path,
        language: Language,
        limit: i64,
    ) -> Result<Vec<Entry>, PrepareError> {
        let db = self.checked_reader(path)?;
        let mut stmt=db.prepare(&format!("SELECT {COLUMNS} FROM local_dictionary_entries e WHERE language=?1 ORDER BY RANDOM() LIMIT ?2"))?;
        Ok(stmt
            .query_map(params![language.code(), limit.clamp(1, 50)], |row| {
                decode(row, language)
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?)
    }

    pub fn dictionary_lookup(
        &self,
        path: &Path,
        language: Language,
        query: &str,
        limit: i64,
    ) -> Result<Lookup, PrepareError> {
        let query = query.trim_matches(whitespace);
        if query.is_empty() {
            return Ok(Lookup::default());
        }
        let mut db = self.checked_reader(path)?;
        let tx = db.transaction()?;
        Ok(self.search_entries(&tx, language, query, limit)?)
    }

    fn search_entries(
        &self,
        tx: &Connection,
        language: Language,
        query: &str,
        limit: i64,
    ) -> rusqlite::Result<Lookup> {
        let limit = limit.clamp(1, 50);
        #[cfg(feature = "native-dictionary")]
        if let Some(text) = reverse::explicit(query) {
            return reverse::search(tx, language, text, limit);
        }
        // Rank before LIMIT on native so broad substring searches cannot
        // crowd an exact term out of the candidate set.
        #[cfg(feature = "native-dictionary")]
        let sql = format!(
            "WITH candidates(rid) AS (
               SELECT rowid FROM local_dictionary_entries WHERE language=?1 AND headword LIKE ?2
               UNION
               SELECT rowid FROM local_dictionary_entries WHERE language=?1 AND reading IS NOT NULL AND reading LIKE ?2
               UNION
               SELECT rowid FROM local_dictionary_entries WHERE language=?1 AND romanization IS NOT NULL AND romanization LIKE ?2
             ), hits AS MATERIALIZED (
               SELECT rowid AS rid,
                 CASE WHEN substr(id,1,instr(id,':')-1) IN (SELECT id FROM dictionary_sources WHERE enabled=0) THEN 4
                      WHEN headword = ?4 COLLATE BINARY THEN 0
                      WHEN headword = ?4 COLLATE NOCASE THEN 1
                      WHEN reading = ?4 COLLATE NOCASE OR romanization = ?4 COLLATE NOCASE THEN 2
                      ELSE 3 END AS match_rank
               FROM local_dictionary_entries WHERE rowid IN candidates
               ORDER BY match_rank, rowid LIMIT ?3
             )
             SELECT {COLUMNS}, h.match_rank FROM hits h
             JOIN local_dictionary_entries e ON e.rowid=h.rid ORDER BY h.match_rank,h.rid"
        );
        #[cfg(not(feature = "native-dictionary"))]
        let sql = format!(
            "SELECT {COLUMNS} FROM local_dictionary_entries e WHERE language=?1
             AND (headword LIKE ?2 OR reading LIKE ?2 OR romanization LIKE ?2) LIMIT ?3"
        );
        let pattern = format!("%{query}%");
        #[cfg(feature = "native-dictionary")]
        let args = params![language.code(), pattern, limit, query];
        #[cfg(not(feature = "native-dictionary"))]
        let args = params![language.code(), pattern, limit];
        let mut entries = tx
            .prepare(&sql)?
            .query_map(args, |row| {
                let entry = decode(row, language)?;
                #[cfg(feature = "native-dictionary")]
                let entry = Entry {
                    direct_rank: row.get(9)?,
                    ..entry
                };
                Ok(entry)
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let mut kind = MatchKind::Direct;
        if entries.is_empty() {
            kind = MatchKind::Inflection;
            entries = inflections::matches(tx, &self.morphology, language, query, limit)?;
        }
        // Japanese conjugations can contain Han characters. Give them the same
        // priority as before, unless the user explicitly asked for Chinese.
        #[cfg(feature = "native-dictionary")]
        if entries.is_empty() && reverse::has_han(query) {
            let translated = reverse::search(tx, language, query, limit)?;
            if !translated.entries.is_empty() {
                return Ok(translated);
            }
        }
        if entries.is_empty() {
            kind = MatchKind::FullText;
            entries = full_text(tx, language, query, limit)?;
        }
        // Filtering disabled sources must never reopen a later search stage.
        if entries.is_empty() {
            return Ok(Lookup::default());
        }
        let entries = rank(tx, entries)?;
        if entries.is_empty() {
            kind = MatchKind::None;
        }
        Ok(Lookup { kind, entries })
    }
}
