use lexdistill_storage::snapshot::{Error, backup, restore_to_new};
use rusqlite::Connection;
use std::{fs, path::Path};

fn seed(path: &Path) -> Connection {
    let db = Connection::open(path).unwrap();
    db.execute_batch(
        "PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;
        CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY);
        INSERT INTO schema_migrations VALUES(42);
        CREATE TABLE demo(id INTEGER PRIMARY KEY); INSERT INTO demo VALUES(1);",
    )
    .unwrap();
    db
}

fn count(db: &Connection) -> i64 {
    db.query_row("SELECT COUNT(*) FROM demo", [], |r| r.get(0))
        .unwrap()
}

#[test]
fn online_backup_restores_committed_wal_without_copying_uncommitted_writes() {
    let dir = tempfile::tempdir().unwrap();
    let src = dir.path().join("学习.db");
    let dst = dir.path().join("快照.db");
    let new = dir.path().join("恢复.db");
    let writer = seed(&src);
    let reader = Connection::open(&src).unwrap();
    reader.execute_batch("BEGIN").unwrap();
    assert_eq!(count(&reader), 1);
    writer
        .execute_batch("INSERT INTO demo VALUES(2); BEGIN IMMEDIATE; INSERT INTO demo VALUES(3);")
        .unwrap();
    assert!(dir.path().join("学习.db-wal").metadata().unwrap().len() > 0);
    fs::write(&dst, b"old").unwrap();
    backup(&src, &dst).unwrap();
    assert_eq!(count(&reader), 1);
    assert_eq!(count(&writer), 3);
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 4);
    restore_to_new(&dst, &new).unwrap();
    let restored = Connection::open(&new).unwrap();
    assert_eq!(count(&restored), 2);
    assert_eq!(
        restored
            .query_row("SELECT version FROM schema_migrations", [], |r| r
                .get::<_, i64>(0))
            .unwrap(),
        42
    );
    assert!(matches!(
        restore_to_new(&dst, &new),
        Err(Error::UnsafeDestination)
    ));
}

#[test]
fn missing_invalid_or_foreign_source_never_overwrites_target() {
    let dir = tempfile::tempdir().unwrap();
    let src = dir.path().join("missing");
    let dst = dir.path().join("old");
    fs::write(&dst, b"previous").unwrap();
    assert!(backup(&src, &dst).is_err());
    assert!(!src.exists());
    Connection::open(&src)
        .unwrap()
        .execute_batch("CREATE TABLE foreign_table(id)")
        .unwrap();
    assert!(backup(&src, &dst).is_err());
    fs::write(&src, b"corrupt").unwrap();
    assert!(backup(&src, &dst).is_err());
    assert_eq!(fs::read(&dst).unwrap(), b"previous");
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 2);
}

#[test]
fn rejects_original_aliases_logs_and_stale_destination_logs() {
    let dir = tempfile::tempdir().unwrap();
    let src = dir.path().join("source");
    let db = seed(&src);
    fs::hard_link(&src, dir.path().join("alias")).unwrap();
    let unsafe_path = |name: &str| {
        assert!(
            matches!(
                backup(&src, &dir.path().join(name)),
                Err(Error::UnsafeDestination)
            ),
            "{name}"
        )
    };
    for path in [
        "source",
        "alias",
        "source-shm",
        "source-wal",
        "source-journal",
        "source-WAL",
    ] {
        unsafe_path(path);
    }
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(&src, dir.path().join("link")).unwrap();
        unsafe_path("link");
    }
    for suffix in ["-wal", "-shm", "-journal"] {
        let p = dir.path().join(format!("copy{suffix}"));
        fs::write(&p, b"stale").unwrap();
        unsafe_path("copy");
        assert_eq!(fs::read(&p).unwrap(), b"stale");
        fs::remove_file(&p).unwrap();
    }
    assert_eq!(count(&db), 1);
}
