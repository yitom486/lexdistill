use lexdistill_storage::desktop::catalog::Catalog;
use rusqlite::Connection;
use serde_json::{Value, json};
use std::process::Command;

#[test]
#[ignore = "compares template writes, validation and preview HTML with the Gateway"]
fn card_formats() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("study.db");
    let manifest = tmp.path().join("catalog.json");
    let output = tmp.path().join("expected.json");
    assert!(
        Command::new("bun")
            .arg("../../apps/desktop/scripts/review-catalog.ts")
            .arg(&manifest)
            .status()
            .unwrap()
            .success()
    );
    assert!(
        Command::new("bun")
            .arg("tests/card_formats_reference.ts")
            .arg(&path)
            .arg(&output)
            .status()
            .unwrap()
            .success()
    );
    let expected: Value = serde_json::from_slice(&std::fs::read(output).unwrap()).unwrap();
    let c = Catalog::decode(&std::fs::read(manifest).unwrap()).unwrap();
    let db = Connection::open(&path).unwrap();
    let version = || {
        db.query_row("PRAGMA data_version", [], |r| r.get::<_, i64>(0))
            .unwrap()
    };
    let now = 1_800_000_000_000;
    let list = || json!(c.card_formats(&path, now).unwrap());
    let save =
        |v: &Value| c.save_card_format(&path, serde_json::from_value(v.clone()).unwrap(), now);
    let preview = |v: &Value| c.preview_card(&path, serde_json::from_value(v.clone()).unwrap());
    let before = version();
    for (i, pair) in expected["previews"].as_array().unwrap().iter().enumerate() {
        assert_eq!(
            json!(preview(&pair["request"]).unwrap()),
            pair["expected"],
            "preview {i}"
        );
    }
    assert!(
        preview(&json!({"formatId":"missing","entry":{"headword":"x","meanings":[]}})).is_err()
    );
    let mut repeated = expected["draft"].clone();
    repeated["fields"] = json!({"Word":"{glossary}".repeat(500)});
    assert!(preview(&json!({"inlineFormat":repeated,"entry":{"headword":"x","meanings":vec!["a".repeat(2000);24]}})).is_err());
    assert_eq!(version(), before);
    assert_eq!(list(), expected["initial"]);
    db.execute_batch("UPDATE anki_card_formats SET name='old',template_version=1")
        .unwrap();
    assert_eq!(list(), expected["initial"]);
    let before = version();
    for (k, v) in [
        ("id", json!("BAD")),
        ("name", json!(" ")),
        ("fields", json!({"A":"{unknown}"})),
        ("frontTemplate", json!("{{Missing}}")),
        ("backTemplate", json!("{{#Word}}")),
        ("frontTemplate", json!("{{type:Word}}")),
        ("css", json!("😀".repeat(10001))),
    ] {
        let mut bad = expected["edit"].clone();
        bad[k] = v;
        assert!(save(&bad).is_err(), "{k}");
    }
    assert_eq!(version(), before);
    assert_eq!(json!(save(&expected["edit"]).unwrap()), expected["saved"]);
    let before = version();
    assert_eq!(json!(save(&expected["edit"]).unwrap()), expected["saved"]);
    let mut stale = expected["edit"].clone();
    stale["name"] = json!("stale");
    assert!(save(&stale).is_err());
    assert_eq!(version(), before);
    assert_eq!(json!(save(&expected["draft"]).unwrap()), expected["added"]);
    let before = version();
    let stored =
        preview(&json!({"formatId":"my-card","entry":{"headword":"test","meanings":[]}})).unwrap();
    assert_eq!(json!(stored)["format"], expected["added"]);
    assert!(c.reset_card_format(&path, "my-card", 1, now).is_err());
    let version_before_save = expected["edit"]["templateVersion"].as_u64().unwrap() as u32;
    assert!(
        c.reset_card_format(&path, "study-basic", version_before_save, now)
            .is_err()
    );
    assert_eq!(version(), before);
    let reset = c
        .reset_card_format(&path, "study-basic", version_before_save + 1, now)
        .unwrap();
    assert_eq!(json!(reset), expected["reset"]);
    assert_eq!(list(), expected["final"]);
    db.execute_batch("UPDATE anki_card_formats SET name='keep',template_version=1,user_modified=1 WHERE id='study-basic'").unwrap();
    assert!(
        list()
            .as_array()
            .unwrap()
            .iter()
            .any(|f| f["name"] == "keep")
    );
    db.execute_batch("CREATE TRIGGER ignore_change BEFORE UPDATE ON anki_card_formats BEGIN SELECT RAISE(IGNORE); END;").unwrap();
    assert!(c.reset_card_format(&path, "study-basic", 1, now).is_err());
    assert!(
        list()
            .as_array()
            .unwrap()
            .iter()
            .any(|f| f["name"] == "keep")
    );
}
