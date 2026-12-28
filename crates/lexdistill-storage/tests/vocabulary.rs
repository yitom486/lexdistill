use lexdistill_storage::desktop::catalog::{Catalog, PrepareError};
use rusqlite::Connection;
use serde_json::{Value, json};
use std::process::Command;

#[test]
#[ignore = "compares desktop vocabulary with the Gateway on the same database"]
fn vocabulary_matches_gateway_without_writes() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("vocabulary.db");
    let manifest = dir.path().join("catalog.json");
    let output = dir.path().join("expected.json");
    assert!(
        Command::new("bun")
            .arg("../../apps/desktop/scripts/review-catalog.ts")
            .arg(&manifest)
            .status()
            .unwrap()
            .success()
    );
    let catalog = Catalog::decode(&std::fs::read(manifest).unwrap()).unwrap();
    let read = |owner: &str, language: Value, scope: Value| {
        catalog.vocabulary(
            &path,
            owner,
            serde_json::from_value(language).unwrap(),
            serde_json::from_value(scope).unwrap(),
        )
    };
    let user = "student_web_01";
    assert!(read(user, json!("ja"), json!({})).is_err());
    assert!(!path.exists());
    assert!(
        Command::new("bun")
            .arg("tests/vocabulary_reference.ts")
            .arg(&path)
            .arg(&output)
            .status()
            .unwrap()
            .success()
    );
    let expected: Vec<Value> = serde_json::from_slice(&std::fs::read(output).unwrap()).unwrap();
    assert_eq!(expected.len(), 9);
    let db = Connection::open(&path).unwrap();
    let version = || {
        db.query_row("PRAGMA data_version", [], |r| r.get::<_, i64>(0))
            .unwrap()
    };
    let before = version();
    for report in expected {
        let result = read(
            report["userId"].as_str().unwrap(),
            report["language"].clone(),
            report["scope"].clone(),
        )
        .unwrap();
        assert_eq!(serde_json::to_value(result).unwrap(), report);
    }
    for scope in [
        json!({"chapterId":"a"}),
        json!({"documentId":""}),
        json!({"documentId":"one","chapterId":""}),
    ] {
        assert!(read(user, json!("ja"), scope).is_err());
    }
    assert_eq!(version(), before);
    // An unrelated corrupt identifier must not be decoded while reading a lesson.
    db.execute(
        "INSERT INTO global_vocabulary(id,user_id,language,word,meaning,created_at)
        VALUES (X'FF',?1,'ja','無関係','unrelated','now')",
        [user],
    )
    .unwrap();
    let chapter = read(
        user,
        json!("ja"),
        json!({"documentId":"one","chapterId":"b"}),
    )
    .unwrap();
    let entries = serde_json::to_value(chapter).unwrap();
    assert_eq!(entries["entries"].as_array().unwrap().len(), 1);
    assert_eq!(entries["entries"][0]["id"], "raw");
    assert!(read(user, json!("ja"), json!({})).is_err());
    db.execute("DELETE FROM schema_migrations WHERE version=1", [])
        .unwrap();
    assert!(matches!(
        read(user, json!("ja"), json!({})),
        Err(PrepareError::Version)
    ));
}
