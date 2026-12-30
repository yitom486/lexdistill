#![cfg(feature = "apkg")]
mod common;

use common::{NOW, OWNER, store};
use lexdistill_storage::desktop::card_formats::apkg::{Error, Import, ImportControl};
use rusqlite::Connection;
use serde_json::json;
use std::{fs, io::Write, path::Path};
use zip::{CompressionMethod, ZipWriter, write::SimpleFileOptions};

fn package(dir: &Path, method: CompressionMethod) -> std::path::PathBuf {
    let source = dir.join("source.db");
    let db = Connection::open(&source).unwrap();
    db.execute_batch(
        r#"
      CREATE TABLE col(models TEXT,decks TEXT);
      INSERT INTO col VALUES ('{}','{"1":{"name":"A"}}');
      CREATE TABLE cards(nid INTEGER,did INTEGER);
      CREATE TABLE notes(id INTEGER PRIMARY KEY,mid INTEGER,tags TEXT,flds TEXT);
      INSERT INTO notes VALUES (1,1,'','word'||char(31)||'first [sound:a.mp3]'),
                               (2,1,'','word'||char(31)||'second'),
                               (3,1,'','other'||char(31)||'test'),
                               (4,1,'','foreign'||char(31)||'test');
      INSERT INTO cards SELECT id,1 FROM notes;"#,
    )
    .unwrap();
    drop(db);
    let path = dir.join("deck.apkg");
    let mut zip = ZipWriter::new(fs::File::create(&path).unwrap());
    let opts = SimpleFileOptions::default().compression_method(method);
    zip.start_file("collection.anki2", opts).unwrap();
    std::io::copy(&mut fs::File::open(source).unwrap(), &mut zip).unwrap();
    zip.start_file("media", opts).unwrap();
    zip.write_all(br#"{"0":"a.mp3"}"#).unwrap();
    zip.start_file("0", opts).unwrap();
    zip.write_all(b"ID3sample").unwrap();
    zip.finish().unwrap();
    path
}

fn request(path: &Path, digest: &str) -> Import {
    serde_json::from_value(
        json!({"filePath":path,"digest":digest,"language":"en","deckNames":["A"]}),
    )
    .unwrap()
}

#[test]
fn import_deduplicates_by_owner_and_front_and_verifies_the_snapshot() {
    for compression in [CompressionMethod::Deflated, CompressionMethod::Stored] {
        let dir = tempfile::tempdir().unwrap();
        let base = dir.path();
        let p = base.join("learning.db");
        let c = store(&p);
        let file = package(base, compression);
        let info = json!(c.analyze_apkg(&file).unwrap());
        let digest = info["digest"].as_str().unwrap();
        let db = Connection::open(&p).unwrap();
        db.execute_batch(
            "INSERT INTO flashcards(id,user_id,language,type,front,back,tags,fsrs,examples_json)
        VALUES ('ja','student_web_01','ja','VOCABULARY','other','old','[]','{}','[]'),
               ('them','other','en','VOCABULARY','foreign','old','[]','{}','[]');",
        )
        .unwrap();
        let media = base.join("media");
        let run = || c.import_apkg(&p, OWNER, &media, request(&file, digest), NOW);
        let result = json!(run().unwrap());
        assert_eq!(result["created"], 2);
        assert_eq!(result["skippedDuplicate"], 2);
        assert_eq!(result["mediaStored"], 1);
        assert_eq!(json!(run().unwrap())["skippedDuplicate"], 4);
        assert_eq!(
            db.query_row("SELECT back FROM flashcards WHERE front='word'", [], |r| {
                r.get::<_, String>(0)
            })
            .unwrap(),
            "first [sound:a.mp3]"
        );
        fs::OpenOptions::new()
            .append(true)
            .open(&file)
            .unwrap()
            .write_all(b"changed")
            .unwrap();
        assert!(matches!(run(), Err(Error::Changed)));
    }
}

#[test]
fn failed_import_removes_only_new_media_and_all_new_rows() {
    let dir = tempfile::tempdir().unwrap();
    let base = dir.path();
    let p = base.join("learning.db");
    let c = store(&p);
    let file = package(base, CompressionMethod::Stored);
    let info = json!(c.analyze_apkg(&file).unwrap());
    let db = Connection::open(&p).unwrap();
    db.execute_batch("CREATE TRIGGER fail_import BEFORE INSERT ON flashcards WHEN NEW.front='other' BEGIN SELECT RAISE(ABORT,'reject'); END;").unwrap();
    let media = base.join("media");
    fs::create_dir(&media).unwrap();
    fs::write(media.join("keep"), "keep").unwrap();
    assert!(
        c.import_apkg(
            &p,
            OWNER,
            &media,
            request(&file, info["digest"].as_str().unwrap()),
            NOW
        )
        .is_err()
    );
    assert_eq!(
        db.query_row(
            "SELECT count(*) FROM flashcards WHERE front='word'",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        0
    );
    assert_eq!(
        db.query_row("SELECT count(*) FROM dictionary_media", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
    assert_eq!(fs::read(media.join("keep")).unwrap(), b"keep");
    for path in fs::read_dir(media)
        .unwrap()
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.is_dir())
    {
        assert_eq!(fs::read_dir(path).unwrap().count(), 0);
    }
}

#[test]
fn stopped_import_never_starts_and_completed_import_cannot_be_cancelled() {
    let dir = tempfile::tempdir().unwrap();
    let p = dir.path().join("learning.db");
    let c = store(&p);
    let file = package(dir.path(), CompressionMethod::Stored);
    let info = json!(c.analyze_apkg(&file).unwrap());
    let run = |control: &ImportControl| {
        c.import_apkg_controlled(
            &p,
            OWNER,
            &dir.path().join("media"),
            request(&file, info["digest"].as_str().unwrap()),
            NOW,
            control,
        )
    };
    let stopped = ImportControl::default();
    assert!(stopped.cancel());
    assert!(matches!(run(&stopped), Err(Error::Cancelled)));
    let finished = ImportControl::default();
    assert_eq!(json!(run(&finished).unwrap())["created"], 3);
    assert!(!finished.cancel());
}

#[test]
fn damaged_collection_is_rejected_before_analysis() {
    let dir = tempfile::tempdir().unwrap();
    let store = store(&dir.path().join("learning.db"));
    let file = package(dir.path(), CompressionMethod::Stored);
    let mut bytes = fs::read(&file).unwrap();
    let last = {
        let mut archive = zip::ZipArchive::new(std::io::Cursor::new(&bytes)).unwrap();
        let collection = archive.by_name("collection.anki2").unwrap();
        assert_ne!(collection.crc32(), 0);
        (collection.data_start() + collection.size() - 1) as usize
    };
    bytes[last] ^= 1;
    fs::write(&file, bytes).unwrap();
    assert!(matches!(store.analyze_apkg(&file), Err(Error::Archive)));
}

#[test]
fn media_preflight_does_not_wait_for_the_writer_and_skips_existing_cards() {
    let dir = tempfile::tempdir().unwrap();
    let p = dir.path().join("learning.db");
    let c = store(&p);
    let file = package(dir.path(), CompressionMethod::Stored);
    let info = json!(c.analyze_apkg(&file).unwrap());
    let root = dir.path().join("not-a-directory");
    fs::write(&root, "keep").unwrap();
    let run = || {
        c.import_apkg(
            &p,
            OWNER,
            &root,
            request(&file, info["digest"].as_str().unwrap()),
            NOW,
        )
    };
    let db = Connection::open(&p).unwrap();
    db.execute_batch("BEGIN IMMEDIATE").unwrap();
    // A bad media path must be detected while the other writer still owns the lock.
    let failure = run().err().unwrap();
    assert!(
        matches!(failure, Error::Io(_) | Error::Invalid),
        "{failure:?}"
    );
    db.execute_batch(
        "INSERT INTO flashcards(id,user_id,language,type,front,back,tags,fsrs,examples_json)
      VALUES ('existing','student_web_01','en','VOCABULARY','word','old','[]','{}','[]'); COMMIT",
    )
    .unwrap();
    let report = json!(run().unwrap());
    assert_eq!(report["created"], 2);
    assert_eq!(report["mediaStored"], 0);
    assert_eq!(fs::read(root).unwrap(), b"keep");
}

#[test]
fn concurrent_card_insert_during_staging_skips_its_media() {
    let dir = tempfile::tempdir().unwrap();
    let p = dir.path().join("learning.db");
    let media = dir.path().join("media");
    let c = store(&p);
    let file = package(dir.path(), CompressionMethod::Stored);
    let info = json!(c.analyze_apkg(&file).unwrap());
    let db = Connection::open(&p).unwrap();
    db.execute_batch("BEGIN IMMEDIATE;
        INSERT INTO flashcards(id,user_id,language,type,front,back,tags,fsrs,examples_json)
        VALUES ('parallel','student_web_01','en','VOCABULARY','word','other writer','[]','{}','[]');").unwrap();
    let has_file = || {
        media.exists()
            && fs::read_dir(&media)
                .unwrap()
                .flatten()
                .any(|bucket| fs::read_dir(bucket.path()).unwrap().next().is_some())
    };
    let report = std::thread::scope(|scope| {
        let job = scope.spawn(|| {
            c.import_apkg(
                &p,
                OWNER,
                &media,
                request(&file, info["digest"].as_str().unwrap()),
                NOW,
            )
        });
        // Hold the second writer until a temporary file proves the optimistic read completed.
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        while !has_file() && !job.is_finished() && std::time::Instant::now() < deadline {
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
        assert!(has_file());
        db.execute_batch("COMMIT").unwrap();
        json!(job.join().unwrap().unwrap())
    });
    assert_eq!(report["created"], 2);
    assert_eq!(report["skippedDuplicate"], 2);
    assert_eq!(report["mediaStored"], 0);
    assert!(!has_file());
    assert_eq!(
        db.query_row("SELECT count(*) FROM dictionary_media", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
    assert_eq!(
        db.query_row(
            "SELECT count(*) FROM flashcards WHERE front='word'",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        1
    );
}

#[test]
fn existing_media_is_verified_and_never_overwritten() {
    let dir = tempfile::tempdir().unwrap();
    let p = dir.path().join("learning.db");
    let c = store(&p);
    let file = package(dir.path(), CompressionMethod::Stored);
    let info = json!(c.analyze_apkg(&file).unwrap());
    let root = dir.path().join("media");
    let run = || {
        c.import_apkg(
            &p,
            OWNER,
            &root,
            request(&file, info["digest"].as_str().unwrap()),
            NOW,
        )
    };
    run().unwrap();
    let db = Connection::open(&p).unwrap();
    let rel: String = db
        .query_row("SELECT path FROM dictionary_media", [], |r| r.get(0))
        .unwrap();
    let path = root.join(rel);
    let bytes = fs::read(&path).unwrap();
    db.execute("DELETE FROM flashcards WHERE front='word'", [])
        .unwrap();
    fs::write(&path, vec![0; bytes.len()]).unwrap();
    assert!(matches!(run(), Err(Error::Invalid)));
    assert_eq!(fs::read(&path).unwrap(), vec![0; bytes.len()]);
    fs::write(&path, bytes).unwrap();
    assert_eq!(json!(run().unwrap())["created"], 1);
    assert_eq!(
        db.query_row("SELECT count(*) FROM dictionary_media", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        1
    );
}
