//! Cold-start only. Replaying history must never increment a live term or its audit trail.
use super::{
    Error,
    cards::Language,
    catalog::{Catalog, PrepareError},
    changed,
    collected_term::limited,
    millis,
    vocabulary_card::trimmed,
};
use rusqlite::{Transaction, params};
use serde::Serialize;
use std::{collections::HashMap, path::Path};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Counts {
    user_id: String,
    language: Language,
    terms: usize,
    occurrences: usize,
}

struct Group {
    key: String,
    word: String,
    reading: String,
    count: i64,
    first: String,
    last: String,
}

fn grouped(tx: &Transaction<'_>, user: &str, lang: &str) -> Result<Vec<Group>, Error> {
    let mut stmt = tx.prepare(
        "SELECT coalesce(e.headword,h.query),coalesce(e.reading,''),h.created_at
         FROM dictionary_search_history h
         LEFT JOIN local_dictionary_entries e ON e.id=h.top_entry_id AND e.language=h.language
         WHERE h.user_id=?1 AND h.language=?2 ORDER BY h.created_at,h.rowid",
    )?;
    let mut rows = stmt.query(params![user, lang])?;
    // Preserve first occurrence order for terms tied on last_seen_at.
    let mut indices = HashMap::new();
    let mut groups = Vec::<Group>::new();
    while let Some(row) = rows.next()? {
        let word = limited(trimmed(&row.get::<_, String>(0)?), 64);
        if word.is_empty() {
            continue;
        }
        let reading = limited(trimmed(&row.get::<_, String>(1)?), 64);
        let time: String = row.get(2)?;
        if millis(&time).is_none() || word.contains('\u{1}') || reading.contains('\u{1}') {
            return Err(Error::Invalid);
        }
        let key = format!("{}\u{1}{}", trimmed(&word), trimmed(&reading));
        let index = *indices.entry(key.clone()).or_insert_with(|| {
            groups.push(Group {
                key,
                word,
                reading,
                count: 0,
                first: time.clone(),
                last: String::new(),
            });
            groups.len() - 1
        });
        groups[index].count += 1;
        groups[index].last = time;
    }
    Ok(groups)
}

impl Catalog {
    pub fn backfill_encounters(
        &self,
        path: &Path,
        user: &str,
        language: Language,
    ) -> Result<Counts, PrepareError> {
        self.checked_write(path,user,|tx|{
            let lang=language.code();
            let mut terms=0;
            let mut exists=tx.prepare("SELECT 1 FROM encountered_terms WHERE user_id=?1 AND language=?2 AND term_key=?3")?;
            for group in grouped(tx,user,lang)? {
                if exists.exists(params![user,lang,group.key])? {continue;}
                changed(tx.execute(
                    "INSERT INTO encountered_terms (user_id,language,term_key,headword,reading,status,
                     exposure_count,lookup_count,read_count,first_seen_at,last_seen_at)
                     VALUES(?1,?2,?3,?4,nullif(?5,''),'new',?6,1,0,?7,?8)",
                    params![user,lang,group.key,group.word,group.reading,group.count,group.first,group.last],
                )?)?;
                changed(tx.execute(
                    "INSERT INTO term_occurrences(id,user_id,language,term_key,source,created_at)
                     VALUES('tocc_'||lower(hex(randomblob(16))),?1,?2,?3,'lookup',?4)",
                    params![user,lang,group.key,group.last],
                )?)?;
                terms+=1;
            }
            Ok(Counts{user_id:user.into(),language,terms,occurrences:terms})
        })
    }
}
