use lexdistill_storage::desktop::{
    cards::Language, catalog::Catalog, dictionary_lookup::MatchKind,
};
use rusqlite::Connection;
use serde::Deserialize;
use serde_json::Value;
use std::process::Command;

#[derive(Deserialize)]
struct Case {
    language: Language,
    query: String,
    limit: i64,
    entries: Value,
    kind: String,
}

#[test]
#[ignore = "replays Gateway dictionary searches on a temporary store"]
fn lookup_matches_gateway_including_full_text_search() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("study.db");
    let output = dir.path().join("cases.json");
    assert!(
        Command::new("bun")
            .arg("tests/dictionary_lookup_reference.ts")
            .arg(&path)
            .arg(&output)
            .status()
            .unwrap()
            .success()
    );
    let manifest = dir.path().join("catalog.json");
    assert!(
        Command::new("bun")
            .arg("../../apps/desktop/scripts/review-catalog.ts")
            .arg(&manifest)
            .status()
            .unwrap()
            .success()
    );
    let catalog = Catalog::decode(&std::fs::read(manifest).unwrap()).unwrap();
    let cases: Vec<Case> = serde_json::from_slice(&std::fs::read(output).unwrap()).unwrap();
    assert!(!cases.is_empty());
    for case in cases {
        let result = catalog
            .dictionary_lookup(&path, case.language, &case.query, case.limit)
            .unwrap();
        assert_eq!(
            serde_json::to_value(result.kind).unwrap(),
            case.kind,
            "{:?}",
            case.query
        );
        let mut expected = case.entries;
        // Bun serializes integral JS numbers without a decimal point, even for fractional ranks.
        for entry in expected.as_array_mut().unwrap() {
            if let Some(value) = entry.get_mut("frequency") {
                *value = Value::from(value.as_f64().unwrap());
            }
            if let Some(rows) = entry.get_mut("frequencies") {
                for row in rows.as_array_mut().unwrap() {
                    row["value"] = Value::from(row["value"].as_f64().unwrap());
                }
            }
        }
        assert_eq!(
            serde_json::to_value(result.entries).unwrap(),
            expected,
            "{:?}",
            case.query
        );
    }

    let read = |q| {
        catalog
            .dictionary_lookup(&path, Language::Ja, q, 20)
            .unwrap()
    };
    for q in ["한국어", "読んだ", "' OR 1=1 --"] {
        assert_eq!(read(q).kind, MatchKind::None);
    }
    let mut db = Connection::open(&path).unwrap();
    let tx = db.transaction().unwrap();
    tx.execute("UPDATE dictionary_sources SET enabled=1 WHERE id='off'", [])
        .unwrap();
    assert!(read("日没").entries.is_empty());
    tx.commit().unwrap();
    assert_eq!(read("日没").entries.len(), 1);
    assert_eq!(
        db.query_row(
            "SELECT count(*) FROM dictionary_search_history",
            [],
            |row| row.get::<_, i64>(0)
        )
        .unwrap(),
        0
    );
    let missing = dir.path().join("missing.db");
    assert!(
        catalog
            .dictionary_lookup(&missing, Language::En, "read", 20)
            .is_err()
    );
    assert!(!missing.exists());
    // An index failure must be visible, and must not break earlier stages.
    db.execute("DROP TABLE local_dictionary_fts", []).unwrap();
    assert!(
        catalog
            .dictionary_lookup(&path, Language::Ja, "秋天", 20)
            .is_err()
    );
    assert_eq!(read("食べた").kind, MatchKind::Inflection);
    assert_eq!(read("日").kind, MatchKind::Direct);
    db.execute("DROP TABLE dictionary_sources", []).unwrap();
    assert!(
        catalog
            .dictionary_lookup(&path, Language::Ja, "日", 20)
            .is_err()
    );
}
