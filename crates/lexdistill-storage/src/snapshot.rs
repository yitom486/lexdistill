//! Online SQLite snapshots. Only the host chooses the file paths.
use rusqlite::{
    Connection, ErrorCode, OpenFlags,
    backup::{Backup, StepResult},
};
use std::{
    fs, io,
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("unsafe backup destination")]
    UnsafeDestination,
    #[error("database busy or snapshot deadline reached")]
    Busy,
    #[error("snapshot verification failed")]
    InvalidSnapshot,
    #[error("SQLite snapshot failed")]
    Sql(#[source] rusqlite::Error),
    #[error("snapshot file operation failed")]
    Io(#[from] io::Error),
}

impl From<rusqlite::Error> for Error {
    fn from(e: rusqlite::Error) -> Self {
        match e.sqlite_error_code() {
            Some(
                ErrorCode::DatabaseBusy
                | ErrorCode::DatabaseLocked
                | ErrorCode::OperationInterrupted,
            ) => Self::Busy,
            _ => Self::Sql(e),
        }
    }
}

const LIMIT: Duration = Duration::from_secs(120);
const JOURNALS: [&str; 3] = ["-wal", "-shm", "-journal"];

fn side_file(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push(suffix);
    name.into()
}

// A dangling link also occupies a path. Never follow a user-selected link.
fn entry(path: &Path) -> Result<Option<fs::Metadata>, Error> {
    match fs::symlink_metadata(path) {
        Ok(m) => Ok(Some(m)),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.into()),
    }
}

// On Unix, opening and closing another descriptor for a live SQLite file
// can release the process's advisory locks. Compare metadata instead.
#[cfg(unix)]
type Identity = (u64, u64);
#[cfg(not(unix))]
type Identity = same_file::Handle;

#[cfg(unix)]
fn identity(_: &Path, meta: fs::Metadata) -> io::Result<Identity> {
    use std::os::unix::fs::MetadataExt;
    Ok((meta.dev(), meta.ino()))
}

#[cfg(not(unix))]
fn identity(path: &Path, _: fs::Metadata) -> io::Result<Identity> {
    same_file::Handle::from_path(path)
}

fn destination(source: &Path, target: &Path) -> Result<Option<Identity>, Error> {
    let current = entry(target)?;
    if current.as_ref().is_some_and(|m| !m.is_file()) {
        return Err(Error::UnsafeDestination);
    }
    let existing = current.map(|m| identity(target, m)).transpose()?;
    let aliases = |path: &Path| -> Result<bool, Error> {
        let Some(ref id) = existing else {
            return Ok(false);
        };
        let Some(meta) = entry(path)? else {
            return Ok(false);
        };
        Ok(*id == identity(path, meta)?)
    };
    let name = target
        .to_str()
        .ok_or(Error::UnsafeDestination)?
        .to_lowercase();
    for suffix in JOURNALS {
        let journal = side_file(source, suffix);
        if name == journal.to_string_lossy().to_lowercase()
            || entry(&side_file(target, suffix))?.is_some()
            || aliases(&journal)?
        {
            return Err(Error::UnsafeDestination);
        }
    }
    if aliases(source)? {
        return Err(Error::UnsafeDestination);
    }
    Ok(existing)
}

fn check_time(deadline: Instant) -> Result<(), Error> {
    if Instant::now() >= deadline {
        Err(Error::Busy)
    } else {
        Ok(())
    }
}

fn copy(source: &Path, path: &Path, deadline: Instant) -> Result<(), Error> {
    let db = Connection::open_with_flags(source, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    db.busy_timeout(Duration::from_millis(1500))?;
    let mut tmp = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
    tmp.busy_timeout(Duration::from_millis(1500))?;
    {
        // Pin the read snapshot. Concurrent commits must not keep restarting the copy.
        let read = db.unchecked_transaction()?;
        read.query_row("SELECT version FROM schema_migrations LIMIT 1", [], |_| {
            Ok(())
        })?;
        let job = Backup::new(&read, &mut tmp)?;
        loop {
            check_time(deadline)?;
            match job.step(256)? {
                StepResult::Done => break,
                StepResult::More => continue,
                _ => return Err(Error::Busy),
            }
        }
    }
    tmp.progress_handler(10_000, Some(move || Instant::now() >= deadline))?;
    // Convert only the private copy to a standalone file, never checkpoint the live source.
    let mode: String = tmp.query_row("PRAGMA journal_mode=DELETE", [], |r| r.get(0))?;
    if mode != "delete" {
        return Err(Error::InvalidSnapshot);
    }
    tmp.close().map_err(|(_, e)| e)?;
    let mut verify = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    verify.progress_handler(10_000, Some(move || Instant::now() >= deadline))?;
    let status: String = verify.query_row("PRAGMA integrity_check", [], |r| r.get(0))?;
    if status != "ok" {
        return Err(Error::InvalidSnapshot);
    }
    verify.query_row("SELECT version FROM schema_migrations LIMIT 1", [], |_| {
        Ok(())
    })?;
    Ok(())
}

fn publish(src: &Path, dest: &Path, replace: bool) -> Result<(), Error> {
    let deadline = Instant::now() + LIMIT;
    if !src.is_absolute() || !dest.is_absolute() || !fs::metadata(src)?.is_file() {
        return Err(Error::UnsafeDestination);
    }
    let source = src.canonicalize()?;
    let parent = dest
        .parent()
        .ok_or(Error::UnsafeDestination)?
        .canonicalize()?;
    let target = parent.join(dest.file_name().ok_or(Error::UnsafeDestination)?);
    let previous = destination(&source, &target)?;
    if !replace && previous.is_some() {
        return Err(Error::UnsafeDestination);
    }
    // A private same-volume directory owns any auxiliary SQLite files on failure.
    let dir = tempfile::Builder::new()
        .prefix(".lexdistill-")
        .tempdir_in(&parent)?;
    let path = tempfile::NamedTempFile::new_in(dir.path())?.into_temp_path();
    copy(&source, &path, deadline)?;
    let file = fs::OpenOptions::new().write(true).open(&path)?;
    file.sync_all()?;
    drop(file);
    if previous != destination(&source, &target)? {
        return Err(Error::UnsafeDestination);
    }
    check_time(deadline)?;
    if previous.is_some() {
        #[cfg(not(unix))]
        drop(previous);
        path.persist(target).map_err(|e| e.error)?;
    } else {
        path.persist_noclobber(target).map_err(|e| e.error)?;
    }
    Ok(())
}

/// The host must have obtained permission to replace the selected destination.
pub fn backup(source: &Path, target: &Path) -> Result<(), Error> {
    publish(source, target, true)
}

/// Restore only to a fresh path. Never migrate or replace the selected backup.
pub fn restore_to_new(snapshot: &Path, new_path: &Path) -> Result<(), Error> {
    publish(snapshot, new_path, false)
}
