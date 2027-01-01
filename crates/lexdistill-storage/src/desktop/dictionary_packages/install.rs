//! Replace one source atomically, including its metadata. The catalog supplies built-in trust data.
use super::{
    Catalog, Error, INSTALLATION, Installation, Language, Manifest, Package, PrepareError,
};
use crate::desktop::{changed, timestamp, writer};
use rusqlite::{Transaction, TransactionBehavior, params};
use std::{collections::BTreeMap, path::Path};

#[derive(Default)]
pub struct Entry {
    pub id: String,
    pub word: String,
    pub reading: String,
    pub pos: String,
    pub ipa: String,
    pub meanings: Vec<String>,
}

#[derive(Default)]
pub struct Metadata {
    pub pitch: Option<String>,
    pub frequency: Option<f64>,
}

#[derive(Default)]
pub struct Content {
    pub entries: Vec<Entry>,
    pub meta: BTreeMap<(String, String), Metadata>,
}

impl Manifest {
    pub fn parser(&self) -> &str {
        &self.parser
    }
    pub fn url(&self) -> &str {
        &self.source_url
    }

    pub fn custom(
        language: Language,
        title: &str,
        revision: &str,
        origin: &str,
    ) -> Result<Self, Error> {
        if title.trim().is_empty()
            || revision.trim().is_empty()
            || title.len() > 1024
            || revision.len() > 1024
        {
            return Err(Error::Invalid);
        }
        let slug: String = title
            .to_lowercase()
            .split(|c: char| {
                !c.is_ascii_alphanumeric()
                    && !matches!(c,'一'..='鿿'|'\u{3040}'..='\u{30ff}'|'\u{ac00}'..='\u{d7af}')
            })
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join("-")
            .chars()
            .take(40)
            .collect();
        let slug = if slug.is_empty() { "dict" } else { &slug };
        Ok(Self {
            id: format!("yomitan-custom-{slug}"),
            language,
            provider: title.into(),
            version: revision.into(),
            source_url: origin.into(),
            license_name: "用户自备（未验证）".into(),
            license_url: String::new(),
            attribution: format!("用户自备词典「{title}」，许可证未验证，请确认有权使用。"),
            description: format!("Yomitan bank v3 词典（{title}）。"),
            installer_ready: true,
            parser: "yomitan-zip".into(),
            min_entry_count: 1,
        })
    }

    pub(super) fn replace(
        &self,
        tx: &Transaction<'_>,
        data: &Content,
        now: &str,
        count: u32,
    ) -> Result<(), Error> {
        // A colliding title slug must not erase another language or a different source.
        if tx
            .prepare(
                "SELECT 1 FROM dictionary_sources WHERE id=?1 AND
            (language<>?2 OR (?3 AND provider<>?4))",
            )?
            .exists(params![
                self.id,
                self.language.code(),
                self.id.starts_with("yomitan-custom-"),
                self.provider
            ])?
        {
            return Err(Error::Stale);
        }
        // Remove only pitch values derived from the outgoing layer. Never clear IPA.
        tx.execute("UPDATE local_dictionary_entries AS e SET pronunciation_json=NULL
            WHERE language=?1 AND pronunciation_json IS NOT NULL AND EXISTS (
                SELECT 1 FROM dictionary_term_meta m WHERE m.term=e.headword AND m.language=e.language
                AND m.reading=coalesce(nullif(e.reading,''),e.headword) AND m.source_id=?2
                AND m.pitch_json=e.pronunciation_json)",params![self.language.code(),self.id])?;
        tx.execute(
            "DELETE FROM local_dictionary_entries WHERE source_id=?1",
            [&self.id],
        )?;
        tx.execute(
            "DELETE FROM dictionary_term_meta WHERE source_id=?1",
            [&self.id],
        )?;
        let label = format!("{} {}", self.provider, self.version);
        let license = format!("{}. {}", self.license_name, self.attribution);
        let mut entry=tx.prepare("INSERT INTO local_dictionary_entries(id,language,headword,reading,
            meanings_json,pronunciation_json,part_of_speech,source_id,source_label,license_note,created_at)
            VALUES(?1,?2,?3,nullif(?4,''),?5,?6,nullif(?7,''),?8,?9,?10,?11)")?;
        for e in &data.entries {
            if e.id.is_empty() || e.word.trim().is_empty() || e.meanings.is_empty() {
                return Err(Error::Invalid);
            }
            let ipa = (!e.ipa.is_empty()).then(|| serde_json::json!({"ipa":e.ipa}).to_string());
            changed(entry.execute(params![
                format!("{}:{}", self.id, e.id),
                self.language.code(),
                e.word,
                e.reading,
                serde_json::to_string(&e.meanings).map_err(|_| Error::Invalid)?,
                ipa,
                e.pos,
                self.id,
                label,
                license,
                now
            ])?)?;
        }
        let mut metadata = tx.prepare(
            "INSERT INTO dictionary_term_meta(term,reading,language,pitch_json,
            freq_json,freq_value,source_id,updated_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",
        )?;
        for ((word, reading), row) in &data.meta {
            let freq = row
                .frequency
                .map(|v| serde_json::json!({"reading":reading,"frequency":v}).to_string());
            changed(metadata.execute(params![
                word,
                reading,
                self.language.code(),
                row.pitch,
                freq,
                row.frequency,
                self.id,
                now
            ])?)?;
        }
        changed(tx.execute("INSERT INTO dictionary_sources(id,language,provider,version,source_url,license_name,
             license_url,attribution,entry_count,imported_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)
             ON CONFLICT(id) DO UPDATE SET provider=excluded.provider,version=excluded.version,
             source_url=excluded.source_url,license_name=excluded.license_name,license_url=excluded.license_url,
             attribution=excluded.attribution,entry_count=excluded.entry_count,imported_at=excluded.imported_at",
             params![self.id,self.language.code(),self.provider,self.version,self.source_url,self.license_name,
                 self.license_url,self.attribution,count,now])?)?;
        tx.execute("UPDATE local_dictionary_entries AS e SET pronunciation_json=(
             SELECT m.pitch_json FROM dictionary_term_meta m WHERE m.term=e.headword AND m.language=e.language
             AND m.reading=coalesce(nullif(e.reading,''),e.headword) AND m.pitch_json IS NOT NULL LIMIT 1)
             WHERE e.language=?1 AND coalesce(e.pronunciation_json,'')='' AND EXISTS (
             SELECT 1 FROM dictionary_term_meta m WHERE m.term=e.headword AND m.language=e.language
             AND m.reading=coalesce(nullif(e.reading,''),e.headword) AND m.pitch_json IS NOT NULL)",
             [self.language.code()])?;
        Ok(())
    }
}

// The catalog already indexes headwords. Only index actual readings and
// romanizations, keeping empty fields out of the two extra indexes.
#[cfg(feature = "native-dictionary")]
pub(super) fn index_terms(tx: &Transaction<'_>) -> Result<(), Error> {
    tx.execute_batch(
        "CREATE INDEX IF NOT EXISTS idx_native_reading_v1
        ON local_dictionary_entries(language,reading) WHERE reading IS NOT NULL;
        CREATE INDEX IF NOT EXISTS idx_native_romanization_v1
        ON local_dictionary_entries(language,romanization) WHERE romanization IS NOT NULL",
    )?;
    Ok(())
}

enum Replace<'a> {
    Any,
    IfCurrent(Option<&'a str>),
}

impl Catalog {
    pub fn dictionary_manifest(&self, id: &str) -> Option<&Manifest> {
        self.dictionaries
            .iter()
            .find(|m| m.id == id && m.installer_ready)
    }
    pub fn dictionary_pos(&self, parser: &str, value: &str) -> String {
        self.dictionary_labels
            .get(parser)
            .and_then(|labels| labels.get(value))
            .cloned()
            .unwrap_or_else(|| value.into())
    }
    pub fn install_dictionary(
        &self,
        path: &Path,
        manifest: &Manifest,
        content: Content,
        now_ms: i64,
    ) -> Result<Package, PrepareError> {
        self.install_checked(path, manifest, content, now_ms, Replace::Any)
    }

    /// Reject a late install if another writer has installed a different revision.
    /// None means the source must still be absent.
    pub fn install_dictionary_if_current(
        &self,
        path: &Path,
        manifest: &Manifest,
        content: Content,
        now_ms: i64,
        expected: Option<&str>,
    ) -> Result<Package, PrepareError> {
        self.install_checked(
            path,
            manifest,
            content,
            now_ms,
            Replace::IfCurrent(expected),
        )
    }

    fn install_checked(
        &self,
        path: &Path,
        manifest: &Manifest,
        content: Content,
        now_ms: i64,
        replace: Replace<'_>,
    ) -> Result<Package, PrepareError> {
        let count = if content.entries.is_empty() {
            content.meta.len()
        } else {
            content.entries.len()
        };
        let count = u32::try_from(count).map_err(|_| Error::Invalid)?;
        if count < manifest.min_entry_count.max(1) || !std::fs::symlink_metadata(path)?.is_file() {
            return Err(Error::Invalid.into());
        }
        let now = timestamp(now_ms)?;
        let mut db = writer(path)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        self.check(&tx)?;
        if let Replace::IfCurrent(expected) = replace {
            let installed = Installation::read(&mut tx.prepare(INSTALLATION)?, &manifest.id)?;
            if installed.as_ref().map(|i| i.installed_at.as_str()) != expected {
                return Err(Error::Stale.into());
            }
        }
        manifest.replace(&tx, &content, &now, count)?;
        #[cfg(feature = "native-dictionary")]
        index_terms(&tx)?;
        let installed = Installation::read(&mut tx.prepare(INSTALLATION)?, &manifest.id)?
            .filter(|i| i.entry_count == count && i.installed_at == now)
            .ok_or(Error::Invalid)?;
        tx.commit()?;
        Ok(Package {
            manifest: manifest.clone(),
            install_mode: "on_demand",
            installed: true,
            installation: Some(installed),
        })
    }
}
