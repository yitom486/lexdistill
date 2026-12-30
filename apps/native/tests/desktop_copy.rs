//! Exercise the real CLI against a disposable Tauri data directory.
#![cfg(target_os = "linux")]

use lexdistill_runtime::{OWNER, review};
use lexdistill_storage::desktop::cards::Language;
use rusqlite::Connection;
use std::{
    fs,
    path::Path,
    process::{Command, Output},
};

const DESKTOP: &str = "com.lexdistill.desktop";
const NATIVE: &str = "com.lexdistill.native";

fn command(root: &Path) -> Command {
    let mut cmd = Command::new("timeout");
    cmd.args([
        "--kill-after=2",
        "20",
        env!("CARGO_BIN_EXE_lexdistill-native"),
    ]);
    cmd.env("HOME", root)
        .env("XDG_DATA_HOME", root)
        .env_remove("DISPLAY")
        .env_remove("WAYLAND_DISPLAY");
    cmd
}

fn prepare(root: &Path) -> Output {
    command(root).arg("--prepare-desktop").output().unwrap()
}

fn fixture(root: &Path) -> Connection {
    let path = root.join(DESKTOP).join("lexdistill.db");
    review::learning_progress(&path, Some(Language::Ja)).unwrap();
    let db = Connection::open(path).unwrap();
    db.execute(
        "UPDATE learner_profiles SET target_language='ja' WHERE user_id=?1",
        [OWNER],
    )
    .unwrap();
    db
}

fn version(db: &Connection) -> u32 {
    db.query_row("SELECT MAX(version) FROM schema_migrations", [], |r| {
        r.get(0)
    })
    .unwrap()
}

#[test]
fn prepare_copies_committed_wal_and_upgrades_only_the_trial() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let source = fixture(root);
    let latest = version(&source);
    source
        .execute_batch(
            "DROP TABLE alphabet_practice_receipts;
        DROP TABLE coach_progress_receipts;
        DELETE FROM schema_migrations WHERE version>15;
        DROP INDEX idx_flashcards_review_due_v1;
        PRAGMA journal_mode=WAL;
        PRAGMA wal_autocheckpoint=0;
        UPDATE learner_profiles SET display_name='Committed';
        BEGIN IMMEDIATE;
        UPDATE learner_profiles SET display_name='Uncommitted';",
        )
        .unwrap();
    let dir = root.join(DESKTOP);
    let file = dir.join("lexdistill.db");
    let before = fs::read(&file).unwrap();
    let wal = fs::read(dir.join("lexdistill.db-wal")).unwrap();
    let result = prepare(root);
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
    assert_eq!(before, fs::read(&file).unwrap());
    assert_eq!(wal, fs::read(dir.join("lexdistill.db-wal")).unwrap());
    source.execute_batch("ROLLBACK").unwrap();
    assert_eq!(version(&source), 15);
    let trial = root.join(NATIVE);
    let path = trial.join("lexdistill.db");
    let db = Connection::open(&path).unwrap();
    assert_eq!(version(&db), latest);
    assert!(db.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='index' AND name='idx_flashcards_review_due_v1')", [], |row|row.get::<_,bool>(0)).unwrap());
    let progress = serde_json::to_value(review::learning_progress(&path, None).unwrap()).unwrap();
    assert_eq!(progress["profile"]["displayName"], "Committed");
    let prefs: serde_json::Value =
        serde_json::from_slice(&fs::read(trial.join("native-ui.json")).unwrap()).unwrap();
    assert_eq!(prefs["lang"], "ja");
    db.execute_batch("UPDATE learner_profiles SET display_name='Trial only'")
        .unwrap();
    assert!(!prepare(root).status.success());
    let name = |db: &Connection| {
        db.query_row(
            "SELECT display_name FROM learner_profiles WHERE user_id=?1",
            [OWNER],
            |row| row.get::<_, String>(0),
        )
        .unwrap()
    };
    assert_eq!(name(&source), "Committed");
    assert_eq!(name(&db), "Trial only");
}

#[test]
fn preflight_is_disposable_and_only_learning_data_is_imported() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let old = root.join(DESKTOP);
    drop(fixture(root));
    let file = old.join("lexdistill.db");
    let before = fs::read(&file).unwrap();
    for f in [
        "tutor-ja.json",
        "tutor-ja.lock",
        "native-ui.json",
        "other-token",
    ] {
        fs::write(old.join(f), b"private").unwrap();
    }
    let check = command(root)
        .arg("--check-desktop")
        .env("TMPDIR", root)
        .output()
        .unwrap();
    assert!(check.status.success());
    assert_eq!(fs::read_dir(root).unwrap().count(), 1);
    let target = root.join("独立试用");
    let result = command(root)
        .args(["--prepare-desktop", "--data-dir"])
        .arg(&target)
        .output()
        .unwrap();
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
    assert!(!root.join(NATIVE).exists());
    assert!(target.join("lexdistill.db").is_file());
    assert_ne!(fs::read(target.join("native-ui.json")).unwrap(), b"private");
    assert_eq!(fs::read_dir(&target).unwrap().count(), 2);
    assert_eq!(before, fs::read(file).unwrap());
}

#[test]
fn malformed_version_and_interrupted_upgrade_publish_nothing() {
    for sql in [
        "UPDATE schema_migrations SET name='unknown' WHERE version=3",
        "DELETE FROM schema_migrations WHERE version=4",
        "INSERT INTO schema_migrations(version,name,applied_at) VALUES(999,'new','later')",
        // The first missing migration succeeds, then the next finds a duplicate table.
        "DELETE FROM schema_migrations WHERE version>15; DROP TABLE alphabet_practice_receipts",
    ] {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let db = fixture(root);
        db.execute_batch(sql).unwrap();
        drop(db);
        let path = root.join(DESKTOP).join("lexdistill.db");
        let before = fs::read(&path).unwrap();
        assert!(!prepare(root).status.success(), "{sql}");
        assert_eq!(fs::read_dir(root).unwrap().count(), 1);
        assert_eq!(before, fs::read(path).unwrap());
    }
}

#[test]
fn refuses_to_open_the_original_or_its_alias_as_a_trial() {
    use std::os::unix::fs::symlink;
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    drop(fixture(root));
    let old = root.join(DESKTOP);
    let alias = root.join("alias");
    symlink(&old, &alias).unwrap();
    let other = root.join("other");
    fs::create_dir(&other).unwrap();
    fs::hard_link(old.join("lexdistill.db"), other.join("lexdistill.db")).unwrap();
    for dir in [old.clone(), alias.clone(), other, alias.join("nested")] {
        let result = command(root).arg("--data-dir").arg(&dir).output().unwrap();
        assert!(!result.status.success());
        assert!(
            String::from_utf8_lossy(&result.stderr).contains("原桌面档案"),
            "{dir:?}"
        );
    }
    assert!(!old.join("nested").exists());
    symlink(root.join("absent"), root.join(NATIVE)).unwrap();
    assert!(!prepare(root).status.success());
    assert!(root.join(NATIVE).is_symlink());
}

#[test]
fn concurrent_preparations_cannot_replace_a_trial() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    drop(fixture(root));
    let start = || {
        command(root)
            .arg("--prepare-desktop")
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .unwrap()
    };
    let (mut a, mut b) = (start(), start());
    assert_ne!(a.wait().unwrap().success(), b.wait().unwrap().success());
    assert_eq!(fs::read_dir(root).unwrap().count(), 2);
    review::learning_progress(&root.join(NATIVE).join("lexdistill.db"), None).unwrap();
}
