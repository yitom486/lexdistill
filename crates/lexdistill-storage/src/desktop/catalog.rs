//! Bootstrap only new desktop stores from the trusted build-time catalog.
//! Migration of existing databases remains owned by the gateway.
use super::{
    Error, Schedule,
    cards::{Language, reader},
    changed, timestamp,
};
use lexdistill_core::fsrs::Card;
use rusqlite::{Connection, OpenFlags, TransactionBehavior, params};
use serde::Deserialize;
use std::{fs, io, path::Path, time::Duration};

#[derive(Debug, thiserror::Error)]
pub enum PrepareError {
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
    starters: Starters,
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
    fn check(&self, db: &Connection) -> Result<(), PrepareError> {
        let mut q = db
            .prepare("SELECT version,name FROM schema_migrations ORDER BY version")
            .map_err(|_| PrepareError::Version)?;
        let mut rows = q.query([])?;
        for m in &self.migrations {
            let row = rows.next()?.ok_or(PrepareError::Version)?;
            if row.get::<_, u32>(0)? != m.version || row.get::<_, String>(1)? != m.name {
                return Err(PrepareError::Version);
            }
        }
        if rows.next()?.is_some() {
            return Err(PrepareError::Version);
        }
        Ok(())
    }
    fn seed(
        &self,
        db: &Connection,
        user: &str,
        language: Language,
        now: i64,
    ) -> Result<(), PrepareError> {
        let seeds = match language {
            Language::Ja => &self.starters.ja,
            Language::En => &self.starters.en,
            Language::Ko => return Ok(()),
        };
        if !matches!(user, "student_web_01" | "default_user") || !empty(db, user, language)? {
            return Ok(());
        }
        let state = serde_json::to_string(&Schedule::from_card(Card::new(now))?)
            .map_err(|_| PrepareError::Catalog)?;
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
            changed(db.execute("INSERT INTO flashcards
                (id,user_id,language,type,front,back,phonetic,audio_url,tags,fsrs,part_of_speech,examples_json)
                VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)",
                params![id,user,language.code(),seed.kind,seed.front,seed.back,seed.phonetic,seed.audio_url,
                    serde_json::json!(seed.tags).to_string(),state,seed.tags.get(1),serde_json::json!(examples).to_string()])?)?;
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
        for m in &self.migrations {
            for sql in &m.statements {
                tx.execute_batch(sql)?;
            }
            tx.execute(
                "INSERT INTO schema_migrations(version,name,applied_at) VALUES(?1,?2,?3)",
                params![m.version, m.name, applied],
            )?;
        }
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

    fn checked_reader(&self, path: &Path) -> Result<Connection, PrepareError> {
        if !fs::symlink_metadata(path)?.is_file() {
            return Err(PrepareError::Version);
        }
        let db = reader(path)?;
        self.check(&db)?;
        Ok(db)
    }

    pub fn verify(&self, path: &Path) -> Result<(), PrepareError> {
        self.checked_reader(path).map(drop)
    }

    fn open_store(&self, path: &Path, user: &str, now: i64) -> Result<Connection, PrepareError> {
        if !path.try_exists()? {
            self.create(path, user, now)?;
        }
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
        let db = self.open_store(path, user, now)?;
        if lang == Language::Ko
            || !matches!(user, "student_web_01" | "default_user")
            || !empty(&db, user, lang)?
        {
            return Ok(());
        }
        drop(db);
        let mut db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        db.busy_timeout(Duration::from_millis(1500))?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        self.check(&tx)?;
        self.seed(&tx, user, lang, now)?;
        tx.commit()?;
        Ok(())
    }
}

fn empty(db: &Connection, user: &str, lang: Language) -> rusqlite::Result<bool> {
    Ok(!db
        .prepare("SELECT 1 FROM flashcards WHERE user_id=?1 AND language=?2 LIMIT 1")?
        .exists(params![user, lang.code()])?)
}
