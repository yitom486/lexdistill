//! A practice preview is read-only. Retrieve the actual saved hits instead
//! of replaying query text, which could now resolve to a different sense.
use super::{COLUMNS, Catalog, Entry, Language, PrepareError, decode, params};
use std::path::Path;

impl Catalog {
    pub fn recent_dictionary_practice(
        &self,
        path: &Path,
        user: &str,
        language: Language,
    ) -> Result<Vec<Entry>, PrepareError> {
        self.checked_read(path, |tx| {
            Ok(hits(tx, user, language)?
                .into_iter()
                .map(|(entry, _)| entry)
                .collect())
        })
    }
}

pub(in crate::desktop) fn repeated(
    tx: &rusqlite::Transaction<'_>,
    user: &str,
    language: Language,
) -> Result<Option<(String, String, u32)>, PrepareError> {
    Ok(hits(tx, user, language)?
        .into_iter()
        .next()
        .filter(|(_, count)| *count >= 2)
        .and_then(|(entry, count)| {
            let meaning = entry.meanings.into_iter().find(|m| !m.trim().is_empty())?;
            Some((entry.headword, meaning, count))
        }))
}

fn hits(
    tx: &rusqlite::Transaction<'_>,
    user: &str,
    language: Language,
) -> Result<Vec<(Entry, u32)>, PrepareError> {
    let sql = format!(
                "WITH recent AS (
                    SELECT rowid AS seq, query, top_entry_id AS hit
                    FROM dictionary_search_history WHERE user_id=?1 AND language=?2
                    ORDER BY rowid DESC LIMIT 20
                )
                SELECT {COLUMNS}, count(*) AS lookups FROM recent r JOIN local_dictionary_entries e ON e.id=r.hit
                WHERE e.language=?2 AND (
                    e.headword=r.query COLLATE NOCASE OR e.reading=r.query COLLATE NOCASE
                    OR e.romanization=r.query COLLATE NOCASE
                ) AND substr(e.id,1,instr(e.id,':')-1) NOT IN
                    (SELECT id FROM dictionary_sources WHERE enabled=0)
                GROUP BY e.id ORDER BY count(*) DESC,max(r.seq) DESC"
            );
    let mut query = tx.prepare(&sql)?;
    let mut result = Vec::new();
    let mut seen = std::collections::HashSet::new();
    let hits = query.query_map(params![user, language.code()], |row| {
        Ok((decode(row, language)?, row.get("lookups")?))
    })?;
    for hit in hits {
        let (hit, count) = hit?;
        if hit.headword.trim().is_empty()
            || hit.headword.encode_utf16().count() > 64
            || !hit.meanings.iter().any(|m| !m.trim().is_empty())
            || !seen.insert(hit.headword.clone())
        {
            continue;
        }
        result.push((hit, count));
        if result.len() == 3 {
            break;
        }
    }
    Ok(result)
}
