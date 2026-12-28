use lexdistill_storage::desktop::catalog::{Catalog, PrepareError};
use rusqlite::Connection;
use serde_json::{Value, json};
use std::process::Command;

#[test]
#[ignore = "compares vocabulary collection with Gateway on an isolated store"]
fn collection_matches_gateway_and_preserves_reviews() {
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
    let user = "student_web_01";
    let now = 1_800_000_000_000;
    let save = |id: &str, language: &str, scope: Value| {
        let request =
            serde_json::from_value(json!({"vocabularyId":id,"language":language,"scope":scope}))
                .unwrap();
        catalog.collect_vocabulary(&path, user, request, now)
    };
    assert!(save("raw", "ja", json!({})).is_err());
    assert!(!path.exists());
    assert!(
        Command::new("bun")
            .arg("tests/vocabulary_collection_reference.ts")
            .arg(&path)
            .arg(&output)
            .status()
            .unwrap()
            .success()
    );
    let steps: Vec<Value> = serde_json::from_slice(&std::fs::read(output).unwrap()).unwrap();
    assert_eq!(steps.len(), 6);
    let db = Connection::open(&path).unwrap();
    for step in steps {
        let request = &step["request"];
        let collect = |time| {
            serde_json::to_value(
                catalog
                    .collect_vocabulary(
                        &path,
                        step["owner"].as_str().unwrap(),
                        serde_json::from_value(request.clone()).unwrap(),
                        time,
                    )
                    .unwrap(),
            )
            .unwrap()
        };
        let response = collect(now);
        let mut expected = step["card"].clone();
        if expected["fsrs"]["state"] == "NEW" {
            expected["id"] = response["card"]["id"].clone();
            expected["fsrs"]["dueAt"] = json!("2027-01-15T08:00:00.000Z");
        }
        for field in ["difficulty", "stability"] {
            expected["fsrs"][field] = json!(expected["fsrs"][field].as_f64().unwrap());
        }
        assert_eq!(
            response,
            json!({"scope":request["scope"],"card":expected,"created":step["created"]})
        );
        assert_eq!(
            collect(now + 5000),
            json!({"scope":request["scope"],"card":expected,"created":false})
        );
    }
    let version = || {
        db.query_row("PRAGMA data_version", [], |r| r.get::<_, i64>(0))
            .unwrap()
    };
    let before = version();
    for (id, language, scope) in [
        ("raw", "ja", json!({"chapterId":"a"})),
        ("raw", "ja", json!({"documentId":""})),
        (
            "raw",
            "ja",
            json!({"documentId":"book","chapterId":"missing"}),
        ),
        ("raw", "ja", json!({"documentId":"foreign"})),
        ("raw", "ja", json!({"documentId":"english"})),
        ("life", "ja", json!({"documentId":"book"})),
        ("other", "ja", json!({})),
        ("water", "ko", json!({})),
        ("wrong", "en", json!({})),
        ("bad", "en", json!({})),
    ] {
        assert!(save(id, language, scope).is_err(), "{id}");
    }
    assert_eq!(version(), before);
    assert_eq!(
        db.query_row(
            "SELECT count(*) FROM flashcards WHERE id='bad' AND vocabulary_id IS NULL",
            [],
            |r| r.get::<_, i32>(0)
        )
        .unwrap(),
        1
    );
    db.execute_batch("CREATE TRIGGER block_link AFTER UPDATE OF vocabulary_id ON flashcards BEGIN SELECT RAISE(ABORT,'stop'); END;
        CREATE TRIGGER block_insert AFTER INSERT ON flashcards BEGIN SELECT RAISE(ABORT,'stop'); END;").unwrap();
    assert!(save("legacy", "en", json!({})).is_err());
    assert!(save("new", "en", json!({})).is_err());
    assert_eq!(
        db.query_row(
            "SELECT count(*) FROM flashcards WHERE vocabulary_id IN ('legacy','new')",
            [],
            |r| r.get::<_, i32>(0)
        )
        .unwrap(),
        0
    );
    db.execute_batch("DROP TRIGGER block_insert; DROP TRIGGER block_link;")
        .unwrap();
    std::thread::scope(|s| {
        let run = || serde_json::to_value(save("new", "en", json!({})).unwrap()).unwrap();
        let first = s.spawn(run);
        let second = s.spawn(run);
        let a = first.join().unwrap();
        let b = second.join().unwrap();
        assert_ne!(a["created"], b["created"]);
        assert_eq!(a["card"], b["card"]);
    });
    for table in [
        "encountered_terms",
        "term_occurrences",
        "review_schedule_events",
    ] {
        let count = db
            .query_row(&format!("SELECT count(*) FROM {table}"), [], |r| {
                r.get::<_, i32>(0)
            })
            .unwrap();
        assert_eq!(count, 0, "{table}");
    }
    db.execute("DELETE FROM schema_migrations WHERE version=1", [])
        .unwrap();
    assert!(matches!(
        save("legacy", "en", json!({})),
        Err(PrepareError::Version)
    ));
}
