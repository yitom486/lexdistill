use lexdistill_storage::desktop::{cards::Language, catalog::Catalog};
use rusqlite::Connection;
use serde_json::{Value, json};
use std::process::Command;
const OWNER: &str = "student_web_01";

#[test]
#[ignore = "checks full dictionary against the Gateway tool without external services"]
fn full_dictionary() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("store.db");
    let output = dir.path().join("result.json");
    let manifest = dir.path().join("catalog.json");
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
            .arg("tests/full_dictionary_reference.ts")
            .arg(&path)
            .arg(&output)
            .status()
            .unwrap()
            .success()
    );
    let expected: Value = serde_json::from_slice(&std::fs::read(output).unwrap()).unwrap();
    let catalog = Catalog::decode(&std::fs::read(manifest).unwrap()).unwrap();
    let db = Connection::open(&path).unwrap();
    let rows = |sql| {
        db.prepare(sql)
            .unwrap()
            .query_map([], |row| row.get::<_, String>(0))
            .unwrap()
            .map(|r| serde_json::from_str::<Value>(&r.unwrap()).unwrap())
            .collect::<Vec<_>>()
    };
    let version = || {
        db.query_row("PRAGMA data_version", [], |r| r.get::<_, i64>(0))
            .unwrap()
    };
    let before = version();
    for c in expected["examples"].as_array().unwrap() {
        let request =
            json!({"language":c["language"],"headword":c["headword"],"reading":c["reading"]});
        assert_eq!(
            json!(
                catalog
                    .term_examples(&path, serde_json::from_value(request).unwrap())
                    .unwrap()
            ),
            *c
        );
    }
    let missing =
        serde_json::from_value(json!({"language":"ja","headword":"食べる","reading":"べつ"}))
            .unwrap();
    assert_eq!(
        json!(catalog.term_examples(&path, missing).unwrap())["examples"],
        json!([])
    );
    assert_eq!(before, version());
    let lookup = |c: &Value, i| {
        catalog.full_lookup(&path,OWNER,serde_json::from_value(json!({
        "language":c["language"],"query":c["query"],"documentId":c["documentId"],"actionId":format!("look_{i}")
    })).unwrap(),1_800_000_000_000)
    };
    for (i, c) in expected["cases"].as_array().unwrap().iter().enumerate() {
        let result = json!(lookup(c, i).unwrap());
        assert_eq!(result["entries"], c["entries"]);
        assert_eq!(result["externalLookup"], c["externalLookup"]);
        let before = version();
        assert_eq!(json!(lookup(c, i).unwrap()), result);
        assert_eq!(before, version());
    }
    assert_eq!(
        json!(rows(
            "SELECT json_object('language',language,'query',query,'hit_count',hit_count,'top_entry_id',top_entry_id) FROM dictionary_search_history ORDER BY rowid"
        )),
        expected["history"]
    );
    assert_eq!(
        json!(rows(
            "SELECT json_object('language',language,'term_key',term_key,'document_id',document_id,'quote',quote) FROM term_occurrences ORDER BY rowid"
        )),
        expected["audit"]
    );
    let first = &expected["cases"][0];
    assert!(lookup(&expected["cases"][4], 0).is_err());
    // The same word in a different document is a distinct lookup.
    assert!(lookup(&expected["cases"][1], 0).is_err());
    assert!(lookup(&json!({"language":"en","query":"x".repeat(65)}), 83).is_err());
    db.execute_batch("CREATE TRIGGER no_audit BEFORE INSERT ON term_occurrences BEGIN SELECT RAISE(IGNORE); END;").unwrap();
    let before = version();
    assert!(lookup(first, 9).is_err());
    assert_eq!(before, version());
    db.execute_batch("DROP TRIGGER no_audit; UPDATE encountered_terms SET status='mastered' WHERE language='ja';").unwrap();
    for i in 10..211 {
        lookup(first, i).unwrap();
    }
    assert_eq!(
        db.query_row(
            "SELECT count(*) FROM dictionary_search_history WHERE language='ja'",
            [],
            |r| r.get::<_, i32>(0)
        )
        .unwrap(),
        200
    );
    assert_eq!(
        db.query_row(
            "SELECT count(*) FROM dictionary_search_history WHERE language='en'",
            [],
            |r| r.get::<_, i32>(0)
        )
        .unwrap(),
        2
    );
    assert_eq!(
        db.query_row(
            "SELECT lookup_count FROM encountered_terms WHERE language='ja' AND status='mastered'",
            [],
            |r| r.get::<_, i32>(0)
        )
        .unwrap(),
        203
    );
    assert!(
        catalog
            .dictionary_lookup(&path, Language::Ja, "食べる", 20)
            .is_ok()
    );
}
