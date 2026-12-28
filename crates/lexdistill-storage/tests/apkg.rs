#![cfg(feature = "apkg")]
use lexdistill_storage::desktop::{
    card_formats::apkg::{Export, Import},
    catalog::Catalog,
};
use rusqlite::Connection;
use serde_json::{Value, json};
use std::{fs, path::Path, process::Command};

const USER: &str = "student_web_01";
const NOW: i64 = 1800000000000;
fn bun(args: &[&str]) {
    assert!(Command::new("bun").args(args).status().unwrap().success());
}
fn setup(root: &Path) -> Catalog {
    let file = root.join("catalog.json");
    bun(&[
        "../../apps/desktop/scripts/review-catalog.ts",
        file.to_str().unwrap(),
    ]);
    bun(&["tests/apkg_reference.ts", root.to_str().unwrap(), "write"]);
    Catalog::decode(&fs::read(file).unwrap()).unwrap()
}

#[test]
#[ignore = "compares desktop APKG against the Gateway reader and legacy zero-CRC writer"]
fn legacy_and_roundtrip() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let c = setup(root);
    let file = root.join("legacy.apkg");
    let mut report = json!(c.analyze_apkg(&file).unwrap());
    let digest = report.as_object_mut().unwrap().remove("digest").unwrap();
    assert_eq!(
        report,
        serde_json::from_slice::<Value>(&fs::read(root.join("expected.json")).unwrap()).unwrap()
    );
    let db = root.join("study.db");
    let media = root.join("media");
    c.ensure_store(&db, USER, NOW).unwrap();
    let sql = Connection::open(&db).unwrap();
    sql.execute("DELETE FROM flashcards", []).unwrap();
    let import = |decks: Vec<&str>, hash: &Value| {
        let req: Import = serde_json::from_value(
            json!({"filePath":file,"digest":hash,"deckNames":decks,"language":"ko"}),
        )
        .unwrap();
        c.import_apkg(&db, USER, &media, req, NOW)
    };
    assert!(import(vec![], &digest).is_err());
    assert!(import(vec!["A"], &json!("0".repeat(64))).is_err());
    assert!(import(vec!["unknown"], &digest).is_err());
    sql.execute_batch("CREATE TRIGGER stop_write BEFORE INSERT ON flashcards WHEN NEW.front='rain' BEGIN SELECT RAISE(ABORT,'stop'); END;").unwrap();
    assert!(import(vec!["A", "B"], &digest).is_err());
    let count = |table: &str| {
        sql.query_row(&format!("SELECT count(*) FROM {table}"), [], |r| {
            r.get::<_, i64>(0)
        })
        .unwrap()
    };
    assert_eq!(count("dictionary_media"), 0);
    assert_eq!(count("flashcards"), 0);
    if media.exists() {
        for folder in fs::read_dir(&media).unwrap() {
            assert_eq!(fs::read_dir(folder.unwrap().path()).unwrap().count(), 0);
        }
    }
    sql.execute_batch("DROP TRIGGER stop_write").unwrap();
    let result = json!(import(vec!["A"], &digest).unwrap());
    assert_eq!(result["created"], 1);
    assert_eq!(result["skippedEmpty"], 1);
    assert_eq!(result["skippedDuplicate"], 1);
    assert_eq!(result["mediaStored"], 1);
    assert_eq!(result["mediaSkipped"], 1);
    assert_eq!(count("dictionary_media"), 1);
    assert_eq!(json!(import(vec!["A"], &digest).unwrap())["created"], 0);
    let (front, fsrs): (String, String) = sql
        .query_row(
            "SELECT front,fsrs FROM flashcards WHERE language='ko' AND user_id=?1",
            [USER],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(front, "water");
    assert_eq!(
        serde_json::from_str::<Value>(&fsrs).unwrap()["state"],
        "NEW"
    );
    sql.execute_batch("INSERT INTO flashcards(id,user_id,language,type,front,back,tags,fsrs) VALUES('other','other','ko','VOCABULARY','private','x','[]','{}'),('en','student_web_01','en','VOCABULARY','wrong','x','[]','{}')").unwrap();
    let output = root.join("output.apkg");
    let export = || {
        let req: Export =
            serde_json::from_value(json!({"language":"ko","deckName":"练习"})).unwrap();
        c.export_apkg(&db, USER, &output, req, NOW)
    };
    assert_eq!(json!(export().unwrap())["noteCount"], 1);
    assert!(export().is_err());
    bun(&["tests/apkg_reference.ts", root.to_str().unwrap(), "read"]);
    let check = json!(c.analyze_apkg(&output).unwrap());
    let req = serde_json::from_value(
        json!({"filePath":output,"digest":check["digest"],"language":"ko","deckNames":["练习"]}),
    )
    .unwrap();
    assert_eq!(
        json!(c.import_apkg(&db, "second", &media, req, NOW).unwrap())["created"],
        1
    );
    assert_eq!(count("review_schedule_events"), 0);
    let req = serde_json::from_value(json!({
        "filePath":file,"digest":digest,"language":"ja","deckNames":["A","B"],"maxNotes":1
    }))
    .unwrap();
    let limited = json!(c.import_apkg(&db, "third", &media, req, NOW).unwrap());
    assert_eq!(limited["created"], 1);
    assert_eq!(limited["truncated"], true);
    assert_eq!(json!(import(vec!["B"], &digest).unwrap())["created"], 1);
    let req = serde_json::from_value(json!({"language":"ko","maxCards":1})).unwrap();
    let output = root.join("limited.apkg");
    let limited = json!(c.export_apkg(&db, USER, &output, req, NOW).unwrap());
    assert_eq!(limited["truncated"], true);
    assert_eq!(json!(c.analyze_apkg(&output).unwrap())["noteCount"], 1);
}

#[test]
#[ignore = "uses the desktop catalog and a Gateway-generated collection"]
fn compressed_and_ambiguous_archives() {
    use lexdistill_storage::desktop::card_formats::apkg::Error;
    use std::io::{Read, Write};
    use zip::{CompressionMethod, ZipArchive, ZipWriter, write::SimpleFileOptions};

    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let c = setup(root);
    let mut legacy = ZipArchive::new(fs::File::open(root.join("legacy.apkg")).unwrap()).unwrap();
    let mut collection = Vec::new();
    legacy
        .by_index_raw(0)
        .unwrap()
        .read_to_end(&mut collection)
        .unwrap();
    let file = root.join("compressed.zip");
    let analyze = |extra: Option<&str>| {
        let mut zip = ZipWriter::new(fs::File::create(&file).unwrap());
        let opt = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        zip.start_file("collection.anki2", opt).unwrap();
        zip.write_all(&collection).unwrap();
        if let Some(name) = extra {
            zip.start_file(name, opt).unwrap();
            zip.write_all(b"extra").unwrap();
        }
        zip.finish().unwrap();
        c.analyze_apkg(&file)
    };
    assert_eq!(json!(analyze(None).unwrap())["noteCount"], 4);
    for name in ["../x", r"..\x", "/x", "C:/x", "other.anki2"] {
        assert!(matches!(analyze(Some(name)), Err(Error::Archive)), "{name}");
    }
    assert!(matches!(
        analyze(Some("collection.anki21b")),
        Err(Error::Unsupported)
    ));
    // Anki's compatibility export uses .anki21 for notes and .anki2 for an upgrade notice.
    for placeholder_first in [true, false] {
        let mut zip = ZipWriter::new(fs::File::create(&file).unwrap());
        let opt = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        for stub in [placeholder_first, !placeholder_first] {
            if stub {
                zip.start_file("collection.anki2", opt).unwrap();
                zip.write_all(b"placeholder").unwrap();
            } else {
                zip.start_file("collection.anki21", opt).unwrap();
                zip.write_all(&collection).unwrap();
            }
        }
        zip.finish().unwrap();
        assert_eq!(json!(c.analyze_apkg(&file).unwrap())["noteCount"], 4);
    }
    // Never fall back to the placeholder when the real collection is corrupt.
    assert!(analyze(Some("collection.anki21")).is_err());
}
