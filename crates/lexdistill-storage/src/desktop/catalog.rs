//! Bootstrap new stores and upgrade isolated snapshots from the trusted build-time catalog.
use super::{
    Error, Schedule,
    cards::{Language, reader},
    changed, timestamp, writer,
};
use lexdistill_core::fsrs::Card;
use rusqlite::{Connection, OpenFlags, Transaction, TransactionBehavior, params};
use serde::Deserialize;
use std::{fs, io, path::Path};

#[derive(Debug, thiserror::Error)]
pub enum PrepareError {
    #[error("{0}")]
    Lesson(&'static str),
    #[error("{0}")]
    Checkpoint(&'static str),
    #[error("{0}")]
    Outline(&'static str),
    #[error("{0}")]
    Placement(String),
    #[error("{0}")]
    TextImport(&'static str),
    #[error("lesson has no eligible questions")]
    EmptyLesson,
    #[error("invalid question file")]
    QuestionFormat,
    #[error("invalid question CSV headers")]
    QuestionHeader,
    #[error("invalid number of questions")]
    QuestionCount,
    #[error("duplicate excerpt")]
    DuplicateExcerpt,
    #[error("material already used")]
    KnownMaterial,
    #[error("submission does not match the saved paper or receipt")]
    BankAnswer,
    #[error("saved audio unavailable or invalid")]
    SavedAudio,
    #[error("unexpected migration history")]
    Version,
    #[error("invalid catalog")]
    Catalog,
    #[error("cannot prepare the learning database")]
    Storage(#[from] Error),
    #[error("database operation failed")]
    Sql(#[from] rusqlite::Error),
    #[error("database file operation failed")]
    Io(#[from] io::Error),
}

#[derive(Deserialize)]
pub struct Catalog {
    migrations: Vec<Migration>,
    pub(super) evidence: super::evidence::Resources,
    pub(super) assembly: serde_json::Value,
    pub(super) gates: std::collections::HashMap<String, super::notebook::Gate>,
    pub(super) planning: super::planning::Resources,
    pub(super) wordlists: super::wordlists::Wordlists,
    starters: Starters,
    pub(super) curriculum: super::curriculum::Curriculum,
    pub(super) morphology: lexdistill_core::morphology::Rules,
    #[serde(default, rename = "cardFormats")]
    pub(super) card_formats: Vec<super::card_formats::Format>,
    #[cfg(feature = "apkg")]
    #[serde(default, rename = "apkgMarkers")]
    pub(super) apkg_markers: std::collections::HashMap<String, String>,
    pub(super) pitch: Vec<super::pitch::Entry>,
    #[serde(default, rename = "dictionaryLabels")]
    pub(super) dictionary_labels:
        std::collections::HashMap<String, std::collections::HashMap<String, String>>,
    pub(super) dictionaries: Vec<super::dictionary_packages::Manifest>,
}
#[derive(Deserialize)]
struct Migration {
    version: u32,
    name: String,
    statements: Vec<String>,
}
#[derive(Deserialize)]
struct Starters {
    ja: Vec<Seed>,
    en: Vec<Seed>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Seed {
    id: String,
    #[serde(rename = "type")]
    kind: String,
    front: String,
    back: String,
    tags: Vec<String>,
    phonetic: Option<String>,
    audio_url: Option<String>,
    example_jp: Option<String>,
    example_zh: Option<String>,
}

impl Catalog {
    pub(super) fn checked_write<T>(
        &self,
        path: &Path,
        user: &str,
        op: impl FnOnce(&Transaction<'_>) -> Result<T, Error>,
    ) -> Result<T, PrepareError> {
        self.checked_transaction(path, user, |tx| Ok(op(tx)?))
    }

    pub(super) fn checked_transaction<T>(
        &self,
        path: &Path,
        user: &str,
        op: impl FnOnce(&Transaction<'_>) -> Result<T, PrepareError>,
    ) -> Result<T, PrepareError> {
        if user.trim().is_empty() || user.encode_utf16().count() > 64 {
            return Err(Error::Invalid.into());
        }
        if !std::fs::symlink_metadata(path)?.is_file() {
            return Err(PrepareError::Version);
        }
        let mut db = writer(path)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        self.check(&tx)?;
        let result = op(&tx)?;
        tx.commit()?;
        Ok(result)
    }

    /// Only pass embedded build output. Never accept SQL from the UI.
    pub fn decode(bytes: &[u8]) -> Result<Self, PrepareError> {
        let catalog: Self = serde_json::from_slice(bytes).map_err(|_| PrepareError::Catalog)?;
        if catalog.migrations.is_empty()
            || catalog
                .migrations
                .iter()
                .enumerate()
                .any(|(i, m)| m.version as usize != i + 1 || m.statements.is_empty())
        {
            return Err(PrepareError::Catalog);
        }
        Ok(catalog)
    }
    fn applied_migrations(&self, db: &Connection) -> Result<usize, PrepareError> {
        let mut q = db
            .prepare("SELECT version,name FROM schema_migrations ORDER BY version")
            .map_err(|_| PrepareError::Version)?;
        let mut rows = q.query([])?;
        let mut count = 0;
        while let Some(row) = rows.next()? {
            let m = self.migrations.get(count).ok_or(PrepareError::Version)?;
            if row.get::<_, u32>(0)? != m.version || row.get::<_, String>(1)? != m.name {
                return Err(PrepareError::Version);
            }
            count += 1;
        }
        Ok(count)
    }

    pub(super) fn check(&self, db: &Connection) -> Result<(), PrepareError> {
        if self.applied_migrations(db)? != self.migrations.len() {
            return Err(PrepareError::Version);
        }
        Ok(())
    }

    fn apply_migrations(
        &self,
        tx: &Transaction<'_>,
        start: usize,
        applied: &str,
    ) -> Result<(), PrepareError> {
        for m in &self.migrations[start..] {
            for sql in &m.statements {
                tx.execute_batch(sql)?;
            }
            tx.execute(
                "INSERT INTO schema_migrations(version,name,applied_at) VALUES(?1,?2,?3)",
                params![m.version, m.name, applied],
            )?;
        }
        Ok(())
    }

    /// Only for a private, unpublished SQLite snapshot. Ordinary reads and
    /// writes still require the exact migration history of the running app.
    pub fn upgrade_snapshot(
        &self,
        path: &Path,
        owner: &str,
        now: i64,
    ) -> Result<(usize, usize), PrepareError> {
        if !fs::symlink_metadata(path)?.is_file() || owner.trim().is_empty() {
            return Err(PrepareError::Version);
        }
        let mut db = writer(path)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let previous = self.applied_migrations(&tx)?;
        if previous == 0 {
            return Err(PrepareError::Version);
        }
        let applied = timestamp(now)?;
        self.apply_migrations(&tx, previous, &applied)?;
        self.check(&tx)?;
        let active = super::progress::active(&tx, owner)?;
        // A card-only library can predate the first opening of the profile.
        if active.is_none()
            && !tx
                .prepare("SELECT 1 FROM flashcards WHERE user_id=?1 LIMIT 1")?
                .exists([owner])?
        {
            return Err(Error::Invalid.into());
        }
        if tx.prepare("PRAGMA foreign_key_check")?.exists([])? {
            return Err(Error::Invalid.into());
        }
        super::due::install(&tx)?;
        tx.commit()?;
        Ok((previous, self.migrations.len()))
    }

    fn missing_starters(
        &self,
        db: &Connection,
        user: &str,
        language: Language,
    ) -> rusqlite::Result<&[Seed]> {
        let seeds = match language {
            Language::Ja => &self.starters.ja,
            Language::En => &self.starters.en,
            Language::Ko => return Ok(&[]),
        };
        if matches!(user, "student_web_01" | "default_user") && empty(db, user, language)? {
            Ok(seeds)
        } else {
            Ok(&[])
        }
    }

    pub(super) fn starter_due(
        &self,
        db: &Connection,
        user: &str,
        language: Language,
    ) -> rusqlite::Result<u32> {
        Ok(self.missing_starters(db, user, language)?.len().min(200) as u32)
    }

    pub(super) fn seed(
        &self,
        db: &Connection,
        user: &str,
        language: Language,
        now: i64,
    ) -> Result<(), PrepareError> {
        let seeds = self.missing_starters(db, user, language)?;
        if seeds.is_empty() {
            return Ok(());
        }
        let state = serde_json::to_string(&Schedule::from_card(Card::new(now))?)
            .map_err(|_| PrepareError::Catalog)?;
        let mut insert = db.prepare("INSERT INTO flashcards
                (id,user_id,language,type,front,back,phonetic,audio_url,tags,fsrs,part_of_speech,examples_json)
                VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)")?;
        for seed in seeds {
            let id = if user == "student_web_01" {
                seed.id.clone()
            } else {
                format!("{user}_{}", seed.id)
            };
            let examples = seed
                .example_jp
                .iter()
                .map(|text| super::cards::Example {
                    text: text.clone(),
                    translation: seed.example_zh.clone(),
                })
                .collect::<Vec<_>>();
            changed(insert.execute(params![
                id,
                user,
                language.code(),
                seed.kind,
                seed.front,
                seed.back,
                seed.phonetic,
                seed.audio_url,
                serde_json::to_string(&seed.tags).map_err(|_| PrepareError::Catalog)?,
                state,
                seed.tags.get(1),
                serde_json::to_string(&examples).map_err(|_| PrepareError::Catalog)?
            ])?)?;
        }
        Ok(())
    }

    fn create(&self, path: &Path, user: &str, now: i64) -> Result<(), PrepareError> {
        let parent = path.parent().ok_or(PrepareError::Catalog)?;
        fs::create_dir_all(parent)?;
        for suffix in ["-wal", "-shm", "-journal"] {
            let mut side = path.as_os_str().to_owned();
            side.push(suffix);
            if Path::new(&side).try_exists()? {
                return Err(PrepareError::Version);
            }
        }
        let file = tempfile::NamedTempFile::new_in(parent)?.into_temp_path();
        let mut db = Connection::open_with_flags(&file, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        db.pragma_update(None, "foreign_keys", true)?;
        let tx = db.transaction()?;
        let applied = timestamp(now)?;
        self.apply_migrations(&tx, 0, &applied)?;
        super::due::install(&tx)?;
        self.wordlists.seed(&tx, &applied)?;
        self.seed_readings(&tx, &applied)?;
        for language in [Language::En, Language::Ja] {
            self.seed(&tx, user, language, now)?;
        }
        self.check(&tx)?;
        tx.commit()?;
        db.close().map_err(|(_, e)| e)?;
        match file.persist_noclobber(path) {
            Ok(()) => Ok(()),
            Err(e) if e.error.kind() == io::ErrorKind::AlreadyExists => Ok(()),
            Err(e) => Err(e.error.into()),
        }
    }

    fn open_reader(path: &Path) -> Result<Connection, PrepareError> {
        if !fs::symlink_metadata(path)?.is_file() {
            return Err(PrepareError::Version);
        }
        Ok(reader(path)?)
    }

    /// Check migrations in the same read snapshot as the operation.
    pub(super) fn checked_read<T>(
        &self,
        path: &Path,
        op: impl FnOnce(&Transaction<'_>) -> Result<T, PrepareError>,
    ) -> Result<T, PrepareError> {
        let mut db = Self::open_reader(path)?;
        let tx = db.transaction()?;
        self.check(&tx)?;
        let result = op(&tx)?;
        tx.commit()?;
        Ok(result)
    }

    pub(super) fn checked_reader(&self, path: &Path) -> Result<Connection, PrepareError> {
        let db = Self::open_reader(path)?;
        self.check(&db)?;
        Ok(db)
    }

    pub(super) fn ensure_exists(
        &self,
        path: &Path,
        user: &str,
        now: i64,
    ) -> Result<(), PrepareError> {
        if !path.try_exists()? {
            self.create(path, user, now)?;
        }
        Ok(())
    }

    pub(super) fn open_store(
        &self,
        path: &Path,
        user: &str,
        now: i64,
    ) -> Result<Connection, PrepareError> {
        self.ensure_exists(path, user, now)?;
        self.checked_reader(path)
    }

    pub fn ensure_store(&self, path: &Path, user: &str, now: i64) -> Result<(), PrepareError> {
        self.open_store(path, user, now).map(drop)
    }

    pub fn prepare(
        &self,
        path: &Path,
        user: &str,
        lang: Language,
        now: i64,
    ) -> Result<(), PrepareError> {
        self.read_prepared(path, user, lang, now, |_| Ok(()))
    }

    pub(super) fn read_prepared<T>(
        &self,
        path: &Path,
        user: &str,
        lang: Language,
        now: i64,
        read: impl Fn(&Transaction<'_>) -> Result<T, Error>,
    ) -> Result<T, PrepareError> {
        self.ensure_exists(path, user, now)?;
        let result = self.checked_read(path, |tx| {
            if self.missing_starters(tx, user, lang)?.is_empty() {
                return Ok(Some(read(tx)?));
            }
            Ok(None)
        })?;
        if let Some(result) = result {
            return Ok(result);
        }
        // End the read snapshot before acquiring the writer and rechecking emptiness.
        self.checked_transaction(path, user, |tx| self.seed(tx, user, lang, now))?;
        self.checked_read(path, |tx| Ok(read(tx)?))
    }
}

fn empty(db: &Connection, user: &str, lang: Language) -> rusqlite::Result<bool> {
    Ok(!db
        .prepare("SELECT 1 FROM flashcards WHERE user_id=?1 AND language=?2 LIMIT 1")?
        .exists(params![user, lang.code()])?)
}
