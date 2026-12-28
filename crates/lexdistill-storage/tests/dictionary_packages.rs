use lexdistill_storage::desktop::{cards::Language, catalog::Catalog};
use rusqlite::Connection;
use serde_json::{Value, json};
use std::process::Command;

fn test_catalog(dir: &std::path::Path) -> Catalog {
    let manifest = dir.join("catalog.json");
    assert!(
        Command::new("bun")
            .arg("../../apps/desktop/scripts/review-catalog.ts")
            .arg(&manifest)
            .status()
            .unwrap()
            .success()
    );
    Catalog::decode(&std::fs::read(manifest).unwrap()).unwrap()
}

#[test]
#[ignore = "compares the embedded catalog with Gateway on temporary stores"]
fn packages_match_gateway_and_only_read_committed_installations() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("study.db");
    let output = dir.path().join("packages.json");
    let catalog = test_catalog(dir.path());
    assert!(
        Command::new("bun")
            .arg("tests/dictionary_packages_reference.ts")
            .arg(&path)
            .arg(&output)
            .status()
            .unwrap()
            .success()
    );
    let expected: Value = serde_json::from_slice(&std::fs::read(output).unwrap()).unwrap();
    let fresh = dir.path().join("fresh.db");
    assert!(catalog.dictionary_packages(&fresh).is_err());
    assert!(!fresh.exists());
    catalog
        .ensure_store(&fresh, "student_web_01", 1700000000000)
        .unwrap();
    let read = |p| serde_json::to_value(catalog.dictionary_packages(p).unwrap()).unwrap();
    assert_eq!(read(&fresh), expected["empty"]);
    assert_eq!(read(&path), expected["installed"]);
    let apply = |edit: Value| {
        let edit = serde_json::from_value(edit).unwrap();
        catalog.update_dictionary_source(&path, edit)
    };
    for step in expected["edits"].as_array().unwrap() {
        let saved = apply(step["edit"].clone()).unwrap();
        assert_eq!(serde_json::to_value(saved).unwrap(), step["saved"]);
        // Reopen on every call, including a replay after a lost acknowledgement.
        assert_eq!(
            serde_json::to_value(apply(step["edit"].clone()).unwrap()).unwrap(),
            step["saved"]
        );
        let entries = catalog
            .dictionary_lookup(&path, Language::En, "orchard", 20)
            .unwrap()
            .entries;
        let order: Vec<_> = entries
            .iter()
            .map(|entry| serde_json::to_value(entry).unwrap()["id"].clone())
            .collect();
        assert_eq!(json!(order), step["order"]);
    }
    let reset =
        json!({"id":"oewn-2025", "expected":{"enabled":false,"priority":0}, "priority":999});
    apply(reset).unwrap();
    assert_eq!(read(&path), expected["installed"]);
    let mut db = Connection::open(&path).unwrap();
    let tx = db.transaction().unwrap();
    tx.execute(
        "UPDATE dictionary_sources SET entry_count=-1 WHERE id='oewn-2025'",
        [],
    )
    .unwrap();
    assert_eq!(read(&path), expected["installed"]);
    tx.commit().unwrap();
    assert!(catalog.dictionary_packages(&path).is_err());
    for (flag, priority, imported_at) in [
        (2, 0, "2026-01-01T00:00:00Z"),
        (1, 1000, "2026-01-01T00:00:00Z"),
        (1, 0, "invalid"),
    ] {
        db.execute(
            "UPDATE dictionary_sources SET entry_count=0,enabled=?1,priority=?2,imported_at=?3 WHERE id='oewn-2025'",
            (flag, priority, imported_at),
        ).unwrap();
        assert!(catalog.dictionary_packages(&path).is_err());
    }
}

#[test]
#[ignore = "uses the desktop migration catalog"]
fn edits_are_strict_atomic_and_preserve_unrelated_changes() {
    use lexdistill_storage::desktop::{Error, catalog::PrepareError, dictionary_packages::Edit};
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("study.db");
    let catalog = test_catalog(dir.path());
    let edit = |patch: Value| {
        let mut request = json!({"id":"sample","expected":{"enabled":true,"priority":0}});
        request
            .as_object_mut()
            .unwrap()
            .extend(patch.as_object().unwrap().clone());
        request
    };
    let apply = |patch: Value| {
        let request = serde_json::from_value(edit(patch)).unwrap();
        catalog.update_dictionary_source(&path, request)
    };
    assert!(apply(json!({"enabled":false})).is_err());
    assert!(!path.exists());
    catalog
        .ensure_store(&path, "student_web_01", 1700000000000)
        .unwrap();
    let db = Connection::open(&path).unwrap();
    assert!(matches!(
        apply(json!({"enabled":false})),
        Err(PrepareError::Storage(Error::NotFound))
    ));
    db.execute_batch(
        "INSERT INTO dictionary_sources
        (id,language,provider,version,source_url,license_name,license_url,attribution,imported_at)
        VALUES ('sample','en','Test','1','','','','','2026-12-20T00:00:00.000Z');
        CREATE TRIGGER prevent_priority BEFORE UPDATE OF priority ON dictionary_sources
        BEGIN SELECT RAISE(ABORT, 'priority locked'); END;",
    )
    .unwrap();
    let state = || {
        db.query_row(
            "SELECT enabled, priority FROM dictionary_sources WHERE id='sample'",
            [],
            |row| Ok((row.get::<_, bool>(0)?, row.get::<_, u16>(1)?)),
        )
        .unwrap()
    };
    for bad in [
        json!({"enabled":1}),
        json!({"priority":1.5}),
        json!({"priority":-1}),
        json!({"priority":null,"enabled":false}),
        json!({"provider":"other","enabled":false}),
    ] {
        assert!(serde_json::from_value::<Edit>(edit(bad)).is_err());
    }
    for bad in [
        json!({}),
        json!({"enabled":false,"priority":1000}),
        json!({"id":" ","enabled":false}),
    ] {
        assert!(matches!(
            apply(bad),
            Err(PrepareError::Storage(Error::Invalid))
        ));
    }
    assert!(apply(json!({"enabled":false,"priority":1})).is_err());
    assert_eq!(state(), (true, 0));
    apply(json!({"enabled":false})).unwrap();
    db.execute_batch("DROP TRIGGER prevent_priority").unwrap();
    apply(json!({"priority":3})).unwrap();
    assert_eq!(state(), (false, 3));
    assert!(matches!(
        apply(json!({"priority":4})),
        Err(PrepareError::Storage(Error::Stale))
    ));
    assert_eq!(state(), (false, 3));
    db.execute_batch(
        "CREATE TRIGGER alter_after AFTER UPDATE OF enabled ON dictionary_sources
        BEGIN UPDATE dictionary_sources SET priority=11 WHERE id=NEW.id; END;",
    )
    .unwrap();
    assert!(apply(json!({"expected":{"enabled":false,"priority":3},"enabled":true})).is_err());
    assert_eq!(state(), (false, 3));
    db.execute_batch("DROP TRIGGER alter_after; DELETE FROM schema_migrations WHERE version=1")
        .unwrap();
    assert!(matches!(
        apply(json!({"expected":{"enabled":false,"priority":3},"enabled":true})),
        Err(PrepareError::Version)
    ));
    assert_eq!(state(), (false, 3));
}

#[test]
#[ignore = "tests atomic installation against the desktop schema"]
fn replacement_restores_previous_entries_and_metadata_on_write_failure() {
    use lexdistill_storage::desktop::dictionary_packages::{
        Manifest,
        install::{Content, Entry, Metadata},
    };
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("study.db");
    let catalog = test_catalog(dir.path());
    catalog
        .ensure_store(&path, "student_web_01", 1_800_000_000_000)
        .unwrap();
    let install = |word: &str| {
        let mut content = Content::default();
        content.entries.push(Entry {
            id: "yt-t0-0".into(),
            word: word.into(),
            meanings: vec!["sample".into()],
            ..Default::default()
        });
        content.meta.insert(
            (word.into(), String::new()),
            Metadata {
                pitch: None,
                frequency: Some(51.0),
            },
        );
        let source = Manifest::custom(Language::En, "Demo", "1", "local-file").unwrap();
        catalog.install_dictionary(&path, &source, content, 1_800_000_000_000)
    };
    install("firstword").unwrap();
    let db = Connection::open(&path).unwrap();
    let version = || {
        db.query_row("PRAGMA data_version", [], |r| r.get::<_, i64>(0))
            .unwrap()
    };
    for table in [
        "local_dictionary_entries",
        "dictionary_term_meta",
        "dictionary_sources",
    ] {
        db.execute_batch(&format!(
            "CREATE TRIGGER reject BEFORE INSERT ON {table} BEGIN SELECT RAISE(IGNORE); END;"
        ))
        .unwrap();
        let before = version();
        assert!(install("secondword").is_err());
        assert_eq!(version(), before);
        db.execute_batch("DROP TRIGGER reject").unwrap();
    }
    let get = |word| {
        json!(
            catalog
                .dictionary_lookup(&path, Language::En, word, 20)
                .unwrap()
        )["entries"]
            .clone()
    };
    assert_eq!(get("firstword")[0]["frequency"], 51.0);
    assert_eq!(get("secondword"), json!([]));
    assert_eq!(
        db.query_row("PRAGMA integrity_check", [], |row| row.get::<_, String>(0))
            .unwrap(),
        "ok"
    );
}
