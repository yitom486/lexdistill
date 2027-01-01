//! Native Chinese gloss lookup. Match literals only in individual meanings,
//! preserving the text of the source and the language of the current profile.
use super::{COLUMNS, Connection, Entry, Language, Lookup, MatchKind, decode, params, rank};
use simplecc::dicts::{S2T, T2S};

pub(super) fn explicit(query: &str) -> Option<&str> {
    query
        .strip_prefix("中：")
        .or_else(|| query.strip_prefix("中:"))
        .map(str::trim)
}

pub(super) fn has_han(query: &str) -> bool {
    query.chars().any(|c| matches!(c,'㐀'..='鿿'|'𠀀'..='𲎯'))
}

// A literal gloss, an equivalent translation before a definition, and
// incidental mentions carry different information. Never match across
// meanings or treat punctuation in the user input as query syntax.
fn relevance(gloss: &str, query: &str, variants: &[&str]) -> Option<(u8, usize)> {
    let text = gloss.trim();
    let (translations, definition) = text.split_once(['：', ':']).unwrap_or((text, ""));
    let exact = |s: &str| variants.contains(&s.trim());
    let score = if text == query {
        0
    } else if exact(text) {
        1
    } else if translations
        .split(['、', '，', ',', '；', ';', '。'])
        .any(exact)
    {
        if definition.is_empty() { 3 } else { 2 }
    } else if variants.iter().any(|v| text.starts_with(v)) {
        4
    } else if variants.iter().any(|v| text.contains(v)) {
        5
    } else {
        return None;
    };
    Some((score, text.len()))
}

pub(super) fn search(
    db: &Connection,
    lang: Language,
    query: &str,
    limit: i64,
) -> rusqlite::Result<Lookup> {
    if !has_han(query) || query.encode_utf16().count() > 64 {
        return Ok(Lookup {
            kind: MatchKind::Meaning,
            entries: Vec::new(),
        });
    }
    let simple = T2S.replace_all(query);
    let traditional = S2T.replace_all(query);
    let variants = [query, simple.as_str(), traditional.as_str()];
    // Scan only the glossary column. Keep at most the requested number of
    // row IDs, then fetch the rest of each card in this same snapshot.
    let mut best = std::collections::BinaryHeap::new();
    // A substring cannot use a prefix index. Avoid random table reads in ID order.
    let mut candidates = db.prepare(
        "SELECT d.rowid,d.meanings_json FROM local_dictionary_entries d NOT INDEXED
         WHERE d.language=?1 AND (instr(d.meanings_json,?2)>0
            OR (?3<>?2 AND instr(d.meanings_json,?3)>0)
            OR (?4<>?2 AND instr(d.meanings_json,?4)>0))
            AND substr(d.id,1,instr(d.id,':')-1) NOT IN (SELECT id FROM dictionary_sources WHERE enabled=0)",
    )?;
    let mut rows = candidates.query(params![lang.code(), query, simple, traditional])?;
    while let Some(row) = rows.next()? {
        let glosses = super::meanings(&row.get::<_, String>(1)?);
        if let Some((score, len)) = glosses
            .iter()
            .filter_map(|g| relevance(g, query, &variants))
            .min()
        {
            best.push((score, len, row.get::<_, i64>(0)?));
            if best.len() > limit as usize {
                best.pop();
            }
        }
    }
    let mut stmt = db.prepare(&format!(
        "SELECT {COLUMNS} FROM local_dictionary_entries e WHERE e.rowid=?1"
    ))?;
    let entries = best
        .into_sorted_vec()
        .into_iter()
        .map(|(direct_rank, _, id)| {
            stmt.query_row([id], |row| {
                Ok(Entry {
                    direct_rank,
                    ..decode(row, lang)?
                })
            })
        })
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(Lookup {
        kind: MatchKind::Meaning,
        entries: rank(db, entries)?,
    })
}
