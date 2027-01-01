//! Read the embedded wordlists and the learner's card state in one snapshot.
pub mod daily_pick;
#[cfg(feature = "core-words")]
pub mod everyday;
use super::{
    Error,
    cards::Language,
    catalog::{Catalog, PrepareError},
    changed,
};
use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Deserialize)]
pub(super) struct Wordlists {
    sql: String,
    rules: daily_pick::Rules,
    groups: Vec<GroupSpec>,
    sources: Vec<Source>,
}

#[derive(Deserialize)]
struct GroupSpec {
    language: Language,
    prefix: String,
    id: String,
    title: String,
    subtitle: String,
    jlpt: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Source {
    row_id: String,
    language: Language,
    provider: String,
    version: String,
    source_url: String,
    license_name: String,
    license_url: String,
    attribution: String,
    label: String,
    words: Vec<Seed>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Seed {
    id: String,
    headword: String,
    reading: Option<String>,
    meanings: Vec<String>,
    part_of_speech: Option<String>,
}

impl Wordlists {
    // Only in the new-store transaction. Never backfill or overwrite an existing dictionary.
    pub(super) fn seed(&self, db: &Connection, now: &str) -> Result<(), PrepareError> {
        Self::insert_sources(db, now, &self.sources)
    }

    fn insert_sources(db: &Connection, now: &str, sources: &[Source]) -> Result<(), PrepareError> {
        let mut insert = db.prepare("INSERT INTO local_dictionary_entries
          (id,language,headword,reading,meanings_json,part_of_speech,source_id,source_label,license_note,created_at)
          VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)")?;
        for s in sources {
            let count = i64::try_from(s.words.len()).map_err(|_| PrepareError::Catalog)?;
            changed(db.execute("INSERT INTO dictionary_sources
              (id,language,provider,version,source_url,license_name,license_url,attribution,entry_count,imported_at)
              VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",
              params![s.row_id,s.language.code(),s.provider,s.version,s.source_url,s.license_name,
                s.license_url,s.attribution,count,now])?)?;
            for w in &s.words {
                changed(insert.execute(params![
                    w.id,
                    s.language.code(),
                    w.headword,
                    w.reading,
                    serde_json::json!(w.meanings).to_string(),
                    w.part_of_speech,
                    s.row_id,
                    s.label,
                    s.license_name,
                    now
                ])?)?;
            }
        }
        Ok(())
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    user_id: String,
    language: Language,
    groups: Vec<Group>,
}

#[derive(Serialize)]
struct Group {
    #[serde(skip)]
    jlpt: Option<String>,
    id: String,
    title: String,
    subtitle: String,
    words: Vec<Word>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Word {
    entry_id: String,
    headword: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    reading: Option<String>,
    meanings: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    part_of_speech: Option<String>,
    source_label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    jlpt: Option<String>,
    collected: bool,
    studied: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    card_id: Option<String>,
}

impl Catalog {
    pub fn wordlists(
        &self,
        path: &Path,
        user: &str,
        language: Language,
    ) -> Result<Report, PrepareError> {
        if user.trim().is_empty() {
            return Err(Error::Invalid.into());
        }
        let mut db = self.checked_reader(path)?;
        let tx = db.transaction()?;
        let groups = self.read_groups(&tx, user, language)?;
        Ok(Report {
            user_id: user.into(),
            language,
            groups,
        })
    }

    fn read_groups(
        &self,
        tx: &Connection,
        user: &str,
        language: Language,
    ) -> Result<Vec<Group>, PrepareError> {
        self.read_specs(tx, user, language, &self.wordlists.groups)
    }
    fn read_specs(
        &self,
        tx: &Connection,
        user: &str,
        language: Language,
        specs: &[GroupSpec],
    ) -> Result<Vec<Group>, PrepareError> {
        let mut query = tx.prepare(&self.wordlists.sql)?;
        let mut groups = Vec::new();
        for spec in specs.iter().filter(|g| g.language == language) {
            let mut rows =
                query.query(params![user, language.code(), format!("{}*", spec.prefix)])?;
            let mut words = Vec::new();
            while let Some(row) = rows.next()? {
                let card_id: Option<String> = row.get("card_id")?;
                let raw: String = row.get("meanings_json")?;
                let meanings = serde_json::from_str(&raw).unwrap_or_default();
                words.push(Word {
                    entry_id: row.get("id")?,
                    headword: row.get("headword")?,
                    reading: row.get("reading")?,
                    meanings,
                    part_of_speech: row.get("part_of_speech")?,
                    source_label: row.get("source_label")?,
                    jlpt: spec.jlpt.clone(),
                    collected: card_id.is_some(),
                    studied: row.get::<_, Option<bool>>("studied")?.unwrap_or(false),
                    card_id,
                });
            }
            groups.push(Group {
                jlpt: spec.jlpt.clone(),
                id: spec.id.clone(),
                title: spec.title.clone(),
                subtitle: spec.subtitle.clone(),
                words,
            });
        }
        Ok(groups)
    }
}
