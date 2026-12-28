use lexdistill_storage::desktop::{
    cards::Language,
    catalog::{Catalog, PrepareError},
};
use rusqlite::Connection;
use serde_json::Value;
use std::process::Command;

#[test]
#[ignore = "compare pending card drafts with Gateway on the same SQLite store"]
fn pending_drafts_are_scoped_ordered_and_read_only() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("local.db");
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
    let owner = "student_web_01";
    let english = || catalog.card_drafts(&path, owner, Language::En);
    assert!(english().is_err());
    assert!(!path.exists());
    assert!(
        Command::new("bun")
            .arg("tests/card_drafts_reference.ts")
            .arg(&path)
            .arg(&output)
            .status()
            .unwrap()
            .success()
    );
    let expected: Vec<Value> = serde_json::from_slice(&std::fs::read(output).unwrap()).unwrap();
    assert_eq!(expected.len(), 5);
    let db = Connection::open(&path).unwrap();
    let version = || {
        db.query_row("PRAGMA data_version", [], |r| r.get::<_, i64>(0))
            .unwrap()
    };
    let before = version();
    for report in expected {
        let user = report["userId"].as_str().unwrap();
        let language = serde_json::from_value(report["language"].clone()).unwrap();
        let result = catalog.card_drafts(&path, user, language).unwrap();
        assert_eq!(serde_json::to_value(result).unwrap(), report);
    }
    assert!(catalog.card_drafts(&path, " ", Language::En).is_err());
    assert_eq!(version(), before);
    db.execute(
        "UPDATE card_drafts SET status='dismissed' WHERE user_id=?1 AND language='en'",
        [owner],
    )
    .unwrap();
    assert_eq!(
        serde_json::to_value(english().unwrap()).unwrap()["drafts"],
        serde_json::json!([])
    );
    db.execute("DELETE FROM schema_migrations WHERE version=1", [])
        .unwrap();
    assert!(matches!(english(), Err(PrepareError::Version)));
}
